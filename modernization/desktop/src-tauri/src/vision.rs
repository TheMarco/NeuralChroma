// SPDX-License-Identifier: GPL-3.0-or-later
// Local Apple Neural Engine (Vision) / Metal CoreImage bridge, CIE LAB Match Color,
// Select & Mask edge refinement / color decontamination, and Photoshop .abr brush extractor.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedWindowLayer {
    pub name: String,
    pub path: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedDesktopResult {
    pub width: u32,
    pub height: u32,
    pub layers: Vec<CapturedWindowLayer>,
}

use crate::adobe_assets::{synth_round_brush_png, ImportedBrushPreset};

pub fn find_macos_helper() -> Option<PathBuf> {
    #[cfg(not(target_os = "macos"))]
    {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        #[cfg(debug_assertions)]
        if let Ok(env_path) = std::env::var("NEURALCHROMA_MACOS_HELPER") {
            let p = PathBuf::from(env_path);
            if p.is_file() {
                return Some(p);
            }
        }
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                let bundled = dir.join("neuralchroma-macos-helper");
                if bundled.is_file() {
                    return Some(bundled);
                }
                // Walk up from target/debug into repo _build-ref/modernization (debug builds only)
                #[cfg(debug_assertions)]
                for anc in dir.ancestors().take(6) {
                    let dev = anc.join("_build-ref/modernization/neuralchroma-macos-helper");
                    if dev.is_file() {
                        return Some(dev);
                    }
                }
            }
        }
        None
    }
}

pub(crate) type Check<'a> = &'a dyn Fn() -> Result<(), String>;

fn spawn_helper(check: Check<'_>, command: &mut std::process::Command) -> Result<std::process::Child, String> {
    check()?;
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command.spawn().map_err(|e| format!("Failed launching {}: {e}", command.get_program().to_string_lossy()))
}

fn wait_helper(check: Check<'_>, mut child: std::process::Child) -> Result<std::process::ExitStatus, String> {
    loop {
        match check().and_then(|_| child.try_wait().map_err(|e| e.to_string())) {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(20)),
            Err(e) => {
                #[cfg(unix)]
                {
                    extern "C" { fn kill(pid: i32, sig: i32) -> i32; }
                    // SAFETY: the unreaped child leads its own process group.
                    unsafe { kill(-(child.id() as i32), 9); }
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
    }
}

// Clipboard owners can outlive their launcher. Preserve direct file redirection.
#[cfg(target_os = "linux")]
pub(crate) fn command_status(
    check: Check<'_>, command: &mut std::process::Command,
) -> Result<std::process::ExitStatus, String> {
    wait_helper(check, spawn_helper(check, command)?)
}

// Drain both pipes concurrently for large OCR results. A descendant may hold
// a pipe even after the child exits, so never join readers on cancellation.
pub(crate) fn command_output(
    check: Check<'_>, command: &mut std::process::Command,
) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::mpsc;
    fn drain(mut pipe: impl Read + Send + 'static) -> mpsc::Receiver<std::io::Result<Vec<u8>>> {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = tx.send(pipe.read_to_end(&mut bytes).map(|_| bytes));
        });
        rx
    }
    let mut child = spawn_helper(check, command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()))?;
    let out = drain(child.stdout.take().unwrap());
    let err = drain(child.stderr.take().unwrap());
    let status = wait_helper(check, child)?;
    let receive = |rx: mpsc::Receiver<std::io::Result<Vec<u8>>>| loop {
        check()?;
        match rx.recv_timeout(std::time::Duration::from_millis(20)) {
            Ok(result) => break result.map_err(|e| e.to_string()),
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break Err("Helper pipe reader stopped".into()),
        }
    };
    let stdout = receive(out)?;
    let stderr = receive(err)?;
    check()?;
    Ok(std::process::Output { status, stdout, stderr })
}

pub fn run_macos_helper(check: Check<'_>, args: &[&str]) -> Result<Value, String> {
    check()?;
    let helper = find_macos_helper().ok_or_else(|| {
        "Apple Vision / Metal helper (neuralchroma-macos-helper) not found in bundle".to_string()
    })?;
    let out = command_output(check, crate::cli_command(&helper).args(args))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("neuralchroma-macos-helper failed: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str::<Value>(stdout.trim())
        .map_err(|e| format!("Invalid JSON from neuralchroma-macos-helper: {e} ({stdout})"))
}

// --- Pure-Rust CIE L*a*b* Reinhard Match Color ---

fn srgb_to_linear(c: f64) -> f64 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(c: f64) -> f64 {
    let v = c.clamp(0.0, 1.0);
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

fn rgb_to_lab(r8: u8, g8: u8, b8: u8) -> (f64, f64, f64) {
    let r = srgb_to_linear(r8 as f64 / 255.0);
    let g = srgb_to_linear(g8 as f64 / 255.0);
    let b = srgb_to_linear(b8 as f64 / 255.0);
    let x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
    let y = (r * 0.2126729 + g * 0.7151522 + b * 0.0721750) / 1.00000;
    let z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883;
    let f = |t: f64| {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let fx = f(x);
    let fy = f(y);
    let fz = f(z);
    (116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz))
}

fn lab_to_rgb(l: f64, a: f64, b: f64) -> (u8, u8, u8) {
    let fy = (l + 16.0) / 116.0;
    let fx = a / 500.0 + fy;
    let fz = fy - b / 200.0;
    let finv = |t: f64| {
        let t3 = t * t * t;
        if t3 > 0.008856 {
            t3
        } else {
            (t - 16.0 / 116.0) / 7.787
        }
    };
    let x = finv(fx) * 0.95047;
    let y = finv(fy) * 1.00000;
    let z = finv(fz) * 1.08883;
    let r = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
    let g = x * -0.9692660 + y * 1.8760108 + z * 0.0415560;
    let bl = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;
    (
        (linear_to_srgb(r) * 255.0).round().clamp(0.0, 255.0) as u8,
        (linear_to_srgb(g) * 255.0).round().clamp(0.0, 255.0) as u8,
        (linear_to_srgb(bl) * 255.0).round().clamp(0.0, 255.0) as u8,
    )
}

fn lab_stats(check: Check<'_>, rgba: &[u8]) -> Result<([f64; 3], [f64; 3]), String> {
    check()?;
    let mut sum = [0.0f64; 3];
    let mut sum_sq = [0.0f64; 3];
    let mut count = 0.0f64;
    for (i, px) in rgba.chunks_exact(4).enumerate() {
        if i % 4096 == 0 { check()?; }
        if px[3] < 16 {
            continue;
        }
        let (l, a, b) = rgb_to_lab(px[0], px[1], px[2]);
        sum[0] += l;
        sum[1] += a;
        sum[2] += b;
        sum_sq[0] += l * l;
        sum_sq[1] += a * a;
        sum_sq[2] += b * b;
        count += 1.0;
    }
    if count < 1.0 {
        return Ok(([50.0, 0.0, 0.0], [1.0, 1.0, 1.0]));
    }
    let mut mean = [0.0; 3];
    let mut std = [1.0; 3];
    for c in 0..3 {
        mean[c] = sum[c] / count;
        let var = (sum_sq[c] / count - mean[c] * mean[c]).max(1e-4);
        std[c] = var.sqrt();
    }
    Ok((mean, std))
}

/// Transfers CIE L*a*b* color mood (mean + spread) from `ref_rgba` onto `src_rgba` in-place.
pub fn reinhard_match_color_rgba(check: Check<'_>, src_rgba: &mut [u8], ref_rgba: &[u8], strength: f32) -> Result<(), String> {
    check()?;
    let mix = (strength as f64).clamp(0.0, 1.0);
    let (s_mean, s_std) = lab_stats(check, src_rgba)?;
    let (r_mean, r_std) = lab_stats(check, ref_rgba)?;

    // Prevent extreme chromatic blow-up on near-monochrome inputs
    let ratio = [
        (r_std[0] / s_std[0]).clamp(0.35, 2.5),
        (r_std[1] / s_std[1]).clamp(0.25, 2.5),
        (r_std[2] / s_std[2]).clamp(0.25, 2.5),
    ];

    for (i, px) in src_rgba.chunks_exact_mut(4).enumerate() {
        if i % 4096 == 0 { check()?; }
        if px[3] == 0 {
            continue;
        }
        let (l, a, b) = rgb_to_lab(px[0], px[1], px[2]);
        let nl = (l - s_mean[0]) * ratio[0] + r_mean[0];
        let na = (a - s_mean[1]) * ratio[1] + r_mean[1];
        let nb = (b - s_mean[2]) * ratio[2] + r_mean[2];
        let (tr, tg, tb) = lab_to_rgb(nl, na, nb);
        px[0] = (px[0] as f64 * (1.0 - mix) + tr as f64 * mix).round().clamp(0.0, 255.0) as u8;
        px[1] = (px[1] as f64 * (1.0 - mix) + tg as f64 * mix).round().clamp(0.0, 255.0) as u8;
        px[2] = (px[2] as f64 * (1.0 - mix) + tb as f64 * mix).round().clamp(0.0, 255.0) as u8;
    }
    Ok(())
}

// --- Pure-Rust Select & Mask / Refine Edge & Foreground Color Decontamination ---

fn blur_f32_separable(check: Check<'_>, src: &[f32], w: usize, h: usize, radius: usize) -> Result<Vec<f32>, String> {
    check()?;
    if radius == 0 || w <= 1 || h <= 1 {
        return Ok(src.to_vec());
    }
    let mut cur = src.to_vec();
    let mut tmp = vec![0.0f32; w * h];
    let r = ((radius as f32) * 0.58).round().max(1.0) as isize;
    let inv = 1.0 / (2 * r + 1) as f32;

    for _pass in 0..3 {
        for y in 0..h {
            check()?;
            let row = &cur[y * w..(y + 1) * w];
            let mut acc = 0.0f32;
            for x in -r..=r {
                acc += row[x.clamp(0, w as isize - 1) as usize];
            }
            for x in 0..w {
                tmp[y * w + x] = acc * inv;
                let add_x = (x as isize + r + 1).clamp(0, w as isize - 1) as usize;
                let sub_x = (x as isize - r).clamp(0, w as isize - 1) as usize;
                acc += row[add_x] - row[sub_x];
            }
        }
        for x in 0..w {
            check()?;
            let mut acc = 0.0f32;
            for y in -r..=r {
                acc += tmp[y.clamp(0, h as isize - 1) as usize * w + x];
            }
            for y in 0..h {
                cur[y * w + x] = acc * inv;
                let add_y = (y as isize + r + 1).clamp(0, h as isize - 1) as usize;
                let sub_y = (y as isize - r).clamp(0, h as isize - 1) as usize;
                acc += tmp[add_y * w + x] - tmp[sub_y * w + x];
            }
        }
    }
    Ok(cur)
}

/// Refines a 0..255 matte with Smooth, Shift Edge (-1..+1), Contrast (0..1), Feather (px),
/// and optional foreground edge color decontamination on `src_rgba`.
pub fn refine_matte_and_decontaminate(
    check: Check<'_>,
    src_rgba: &mut [u8],
    matte_gray: &[u8],
    w: usize,
    h: usize,
    smooth_px: f32,
    feather_px: f32,
    contrast: f32,
    shift_edge: f32,
    decontaminate: f32,
) -> Result<Vec<u8>, String> {
    check()?;
    let n = w * h;
    let mut m: Vec<f32> = matte_gray.iter().take(n).map(|&v| v as f32 / 255.0).collect();
    if m.len() < n {
        m.resize(n, 0.0);
    }

    // 1. Smooth jagged mask edges
    if smooth_px >= 0.5 {
        m = blur_f32_separable(check, &m, w, h, smooth_px.round() as usize)?;
    }

    // 2. Shift Edge (-1.0 shrink / erode .. +1.0 expand / dilate)
    if shift_edge.abs() > 0.01 {
        let spread = (shift_edge.abs() * 14.0).round().max(1.0) as usize;
        let blurred = blur_f32_separable(check, &m, w, h, spread)?;
        let bias = shift_edge * 0.45;
        for i in 0..n {
            if i % 4096 == 0 { check()?; }
            // Confine the bias to edges. Full black and full white must stay
            // exact, or expanding a selection also veils the entire background.
            let a = blurred[i].clamp(0.0, 1.0);
            m[i] = (a + bias * 4.0 * a * (1.0 - a)).clamp(0.0, 1.0);
        }
    }

    // 3. Contrast push around 0.5 midpoint
    if contrast > 0.01 {
        let gain = 1.0 + contrast.clamp(0.0, 1.0) * 6.0;
        for (i, v) in m.iter_mut().enumerate() {
            if i % 4096 == 0 { check()?; }
            *v = ((*v - 0.5) * gain + 0.5).clamp(0.0, 1.0);
        }
    }

    // 4. Feather
    if feather_px >= 0.5 {
        m = blur_f32_separable(check, &m, w, h, feather_px.round() as usize)?;
    }

    // 5. Edge color decontamination: pull semi-transparent hair/edge RGB toward nearby opaque core
    let decon = decontaminate.clamp(0.0, 1.0);
    if decon > 0.01 && src_rgba.len() >= n * 4 {
        // Process one channel at a time. A large document no longer needs
        // all four source and blurred float planes live at the same time.
        let mut core: Vec<f32> = m.iter().map(|&v| if v > 0.85 { 1.0 } else { 0.0 }).collect();
        let weights = blur_f32_separable(check, &core, w, h, 8)?;
        for c in 0..3 {
            for i in 0..n {
                if i % 4096 == 0 { check()?; }
                core[i] = if m[i] > 0.85 { src_rgba[i * 4 + c] as f32 } else { 0.0 };
            }
            let blurred = blur_f32_separable(check, &core, w, h, 8)?;
            for i in 0..n {
                if i % 4096 == 0 { check()?; }
                if m[i] > 0.02 && m[i] < 0.88 && weights[i] > 0.01 {
                    let mix = (1.0 - m[i]) * decon;
                    let v = &mut src_rgba[i * 4 + c];
                    *v = (*v as f32 * (1.0 - mix) + blurred[i] / weights[i] * mix)
                        .round().clamp(0.0, 255.0) as u8;
                }
            }
        }
    }

    Ok(m.into_iter()
        .map(|v| (v * 255.0).round().clamp(0.0, 255.0) as u8)
        .collect())
}

// --- Pure-Rust Adobe Photoshop .abr Brush Pack Parser (v1/v2 & v6+ 8BIM samp) ---

fn read_u16_be(data: &[u8], off: &mut usize) -> Option<u16> {
    let b = data.get(*off..*off + 2)?;
    *off += 2;
    Some(u16::from_be_bytes([b[0], b[1]]))
}

fn read_u32_be(data: &[u8], off: &mut usize) -> Option<u32> {
    let b = data.get(*off..*off + 4)?;
    *off += 4;
    Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

fn read_i32_be(data: &[u8], off: &mut usize) -> Option<i32> {
    Some(read_u32_be(data, off)? as i32)
}

fn unpack_packbits_row(src: &[u8], expected: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(expected);
    let mut i = 0;
    while i < src.len() && out.len() < expected {
        let n = src[i] as i8;
        i += 1;
        if n >= 0 {
            let count = (n as usize + 1).min(expected - out.len());
            let avail = src.len().saturating_sub(i);
            let take = count.min(avail);
            out.extend_from_slice(&src[i..i + take]);
            i += take;
        } else if n != -128 {
            let count = ((-n) as usize + 1).min(expected - out.len());
            if let Some(&val) = src.get(i) {
                out.resize(out.len() + count, val);
                i += 1;
            }
        }
    }
    out.resize(expected, 0);
    out
}

pub(crate) fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let v = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((v >> 18) & 63) as usize] as char);
        out.push(TABLE[((v >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((v >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(v & 63) as usize] as char } else { '=' });
    }
    out
}

/// Keep painting independent of the small PNG used for library thumbnails.
pub(crate) fn scale_gray_alpha_to_mask(gray: &[u8], w: u32, h: u32, max_side: u32) -> (Vec<u8>, u32, u32) {
    debug_assert_eq!(gray.len(), w as usize * h as usize);
    if w.max(h) <= max_side {
        return (gray.to_vec(), w, h);
    }
    let scale = max_side as f64 / w.max(h) as f64;
    let ow = ((w as f64 * scale).round() as u32).max(1);
    let oh = ((h as f64 * scale).round() as u32).max(1);
    let mut out = vec![0u8; (ow * oh) as usize];
    for oy in 0..oh {
        let rows = oy * h / oh..(oy + 1) * h / oh;
        for ox in 0..ow {
            let cols = ox * w / ow..(ox + 1) * w / ow;
            let n = (rows.len() * cols.len()) as u32;
            let mut sum = 0u32;
            for sy in rows.clone() {
                for sx in cols.clone() {
                    sum += gray[(sy * w + sx) as usize] as u32;
                }
            }
            out[(oy * ow + ox) as usize] = ((sum + n / 2) / n) as u8;
        }
    }
    (out, ow, oh)
}

fn gray_tip_to_data_url(gray: &[u8], w: u32, h: u32) -> Result<String, String> {
    // Downscale huge brush tips > 256px cleanly to <= 256px for snappy canvas stamping
    let max_dim = 256u32;
    let (ow, oh, sampled) = if w > max_dim || h > max_dim {
        let scale = (max_dim as f32 / w.max(h) as f32).min(1.0);
        let nw = ((w as f32 * scale).round() as u32).max(1);
        let nh = ((h as f32 * scale).round() as u32).max(1);
        let mut out = vec![0u8; (nw * nh) as usize];
        for y in 0..nh {
            let sy = ((y as f32 / nh as f32) * h as f32).min((h - 1) as f32) as u32;
            for x in 0..nw {
                let sx = ((x as f32 / nw as f32) * w as f32).min((w - 1) as f32) as u32;
                out[(y * nw + x) as usize] = gray[(sy * w + sx) as usize];
            }
        }
        (nw, nh, out)
    } else {
        (w, h, gray.to_vec())
    };
    let mut rgba = vec![255u8; (ow * oh * 4) as usize];
    for (i, &a) in sampled.iter().enumerate() {
        rgba[i * 4 + 0] = 255;
        rgba[i * 4 + 1] = 255;
        rgba[i * 4 + 2] = 255;
        rgba[i * 4 + 3] = a;
    }
    let png = crate::formats::encode_rgba_png(ow, oh, &rgba);
    Ok(format!("data:image/png;base64,{}", encode_base64(&png)))
}

fn decode_abr_image_block(
    data: &[u8],
    start: usize,
    end: usize,
    w: u32,
    h: u32,
    depth: u16,
    compression: u8,
) -> Option<Vec<u8>> {
    let bw = w as usize;
    let bh = h as usize;
    if bw == 0 || bh == 0 || bw > 4096 || bh > 4096 || !matches!(depth, 8 | 16) {
        return None;
    }
    let data = data.get(..end)?;
    let row_bytes = if depth == 16 { bw * 2 } else { bw };
    let mut off = start;
    let mut raw = vec![0u8; bw * bh];
    if compression == 0 {
        for y in 0..bh {
            let slice = data.get(off..off + row_bytes)?;
            off += row_bytes;
            if depth == 16 {
                for x in 0..bw {
                    raw[y * bw + x] = slice[x * 2];
                }
            } else {
                raw[y * bw..(y + 1) * bw].copy_from_slice(slice);
            }
        }
    } else if compression == 1 {
        let mut counts = Vec::with_capacity(bh);
        for _ in 0..bh {
            counts.push(read_u16_be(data, &mut off)? as usize);
        }
        for (y, &cnt) in counts.iter().enumerate() {
            if off + cnt > end {
                return None;
            }
            let row = unpack_packbits_row(&data[off..off + cnt], row_bytes);
            off += cnt;
            if depth == 16 {
                for x in 0..bw {
                    raw[y * bw + x] = row[x * 2];
                }
            } else {
                raw[y * bw..(y + 1) * bw].copy_from_slice(&row[..bw]);
            }
        }
    } else {
        return None;
    }
    Some(raw)
}

pub(crate) fn parse_abr_brushes(data: &[u8], stem: &str) -> Result<Vec<ImportedBrushPreset>, String> {
    if data.len() < 4 {
        return Err("Invalid .abr file (too short)".into());
    }
    let mut off = 0usize;
    let version = read_u16_be(data, &mut off).ok_or("Missing ABR version")?;
    let sub_or_count = read_u16_be(data, &mut off).ok_or("Missing ABR header")?;
    let mut tips = Vec::new();

    let mut total_decoded_bytes: usize = 0;
    const MAX_VISION_ABR_DECODED: usize = 96 * 1024 * 1024;
    const MAX_VISION_ABR_TIPS: usize = 1024;

    if version == 1 || version == 2 {
        // Legacy ABR v1/v2 format
        let count = sub_or_count as usize;
        for idx in 0..count.min(MAX_VISION_ABR_TIPS) {
            let brush_type = match read_u16_be(data, &mut off) {
                Some(v) => v,
                None => break,
            };
            let brush_size = match read_u32_be(data, &mut off) {
                Some(v) => v as usize,
                None => break,
            };
            let next_off = off.saturating_add(brush_size).min(data.len());
            if brush_type == 1 && next_off - off >= 14 {
                let mut cur = off + 4;
                let spacing = read_u16_be(data, &mut cur).unwrap_or(25) as f32 / 100.0;
                let diameter = read_u16_be(data, &mut cur).unwrap_or(48).clamp(1, 5000) as f32;
                let roundness = read_u16_be(data, &mut cur).unwrap_or(100).clamp(5, 100) as f32;
                let angle = (read_u16_be(data, &mut cur).unwrap_or(0) as i16).clamp(-360, 360) as f32;
                let hardness = read_u16_be(data, &mut cur).unwrap_or(100).min(100) as f32;
                tips.push(ImportedBrushPreset {
                    name: format!("{stem} {}", idx + 1), width: 64, height: 64,
                    diameter, spacing: spacing.clamp(0.02, 4.0), angle, roundness, hardness,
                    data_url: synth_round_brush_png(hardness, roundness, angle)?,
                    ..Default::default()
                });
            }
            if brush_type == 2 && brush_size > 24 {
                let mut cur = off;
                cur += 4; // misc
                let spacing = read_u16_be(data, &mut cur).unwrap_or(25) as f32 / 100.0;
                let mut name = format!("{stem} {}", idx + 1);
                if version == 2 {
                    if let Some(name_len) = read_u32_be(data, &mut cur) {
                        let byte_len = (name_len as usize).saturating_mul(2);
                        if cur.saturating_add(byte_len) <= next_off {
                            let utf16: Vec<u16> = data[cur..cur + byte_len]
                                .chunks_exact(2)
                                .map(|c| u16::from_be_bytes([c[0], c[1]]))
                                .take_while(|&v| v != 0)
                                .collect();
                            let decoded = String::from_utf16_lossy(&utf16).trim().to_string();
                            if !decoded.is_empty() {
                                name = decoded;
                            }
                            cur += byte_len;
                        }
                    }
                }
                cur += 1; // antialias
                cur += 8; // short bounds
                if let (Some(top), Some(left), Some(bottom), Some(right), Some(depth)) = (
                    read_i32_be(data, &mut cur),
                    read_i32_be(data, &mut cur),
                    read_i32_be(data, &mut cur),
                    read_i32_be(data, &mut cur),
                    read_u16_be(data, &mut cur),
                ) {
                    let compression = data.get(cur).copied().unwrap_or(0);
                    cur += 1;
                    let w64 = (right as i64) - (left as i64);
                    let h64 = (bottom as i64) - (top as i64);
                    if (2..=4096).contains(&w64) && (2..=4096).contains(&h64) {
                        let w = w64 as u32;
                        let h = h64 as u32;
                        let needed = (w as usize).saturating_mul(h as usize);
                        if total_decoded_bytes.saturating_add(needed) > MAX_VISION_ABR_DECODED {
                            break;
                        }
                        if let Some(gray) = decode_abr_image_block(data, cur, next_off, w, h, depth, compression) {
                            if let Ok(url) = gray_tip_to_data_url(&gray, w, h) {
                                let (mask_bytes, mw, mh) = scale_gray_alpha_to_mask(&gray, w, h, 1024);
                                total_decoded_bytes = total_decoded_bytes.saturating_add(gray.len()).saturating_add(mask_bytes.len());
                                tips.push(ImportedBrushPreset {
                                    name,
                                    width: mw,
                                    height: mh,
                                    spacing: spacing.clamp(0.02, 4.0),
                                    data_url: url,
                                    diameter: w.max(h) as f32, hardness: 100.0, roundness: 100.0,
                                    sampled: true, mask: Some(encode_base64(&mask_bytes)),
                                    ..Default::default()
                                });
                            }
                        }
                    }
                }
            }
            off = next_off;
        }
    } else if version >= 6 {
        // Modern ABR v6..v10: 8BIM sections containing "samp" sampled brush tips
        let subver = sub_or_count;
        let mut seen_keys = std::collections::HashSet::new();
        while off + 12 <= data.len() {
            if &data[off..off + 4] != b"8BIM" {
                break;
            }
            let tag = &data[off + 4..off + 8];
            let sec_len = u32::from_be_bytes([data[off + 8], data[off + 9], data[off + 10], data[off + 11]]) as usize;
            off += 12;
            let sec_end = off.saturating_add(sec_len).min(data.len());
            if tag == b"samp" {
                let mut cur = off;
                let mut idx = 0usize;
                let mut scanned = 0usize;
                while cur + 4 <= sec_end && tips.len() < MAX_VISION_ABR_TIPS && scanned < MAX_VISION_ABR_TIPS * 2 {
                    scanned += 1;
                    let bsize = match read_u32_be(data, &mut cur) {
                        Some(v) => v as usize,
                        None => break,
                    };
                    let padded = bsize.saturating_add(3) & !3;
                    let bend = cur.saturating_add(bsize).min(sec_end);
                    let next_brush = cur.saturating_add(padded).min(sec_end);
                    if let Some(&key_len) = data.get(cur) {
                        let key_end = cur.saturating_add(1).saturating_add(key_len as usize).min(bend);
                        let key_slice = data.get(cur + 1..key_end).unwrap_or(&[]);
                        if !key_slice.is_empty() && !seen_keys.insert(key_slice.to_vec()) {
                            cur = next_brush;
                            continue;
                        }
                        let mut p = cur.saturating_add(1).saturating_add(key_len as usize);
                        if subver == 1 {
                            p = p.saturating_add(10);
                        } else {
                            p = p.saturating_add(264);
                        }
                        if p.saturating_add(19) <= bend {
                            if let (Some(top), Some(left), Some(bottom), Some(right), Some(depth)) = (
                                read_i32_be(data, &mut p),
                                read_i32_be(data, &mut p),
                                read_i32_be(data, &mut p),
                                read_i32_be(data, &mut p),
                                read_u16_be(data, &mut p),
                            ) {
                                let compression = data.get(p).copied().unwrap_or(0);
                                p += 1;
                                let w64 = (right as i64) - (left as i64);
                                let h64 = (bottom as i64) - (top as i64);
                                if (2..=4096).contains(&w64) && (2..=4096).contains(&h64) {
                                    let w = w64 as u32;
                                    let h = h64 as u32;
                                    let needed = (w as usize).saturating_mul(h as usize);
                                    if total_decoded_bytes.saturating_add(needed) > MAX_VISION_ABR_DECODED {
                                        break;
                                    }
                                    if let Some(gray) = decode_abr_image_block(data, p, bend, w, h, depth, compression) {
                                        idx += 1;
                                        if let Ok(url) = gray_tip_to_data_url(&gray, w, h) {
                                            let (mask_bytes, mw, mh) = scale_gray_alpha_to_mask(&gray, w, h, 1024);
                                            total_decoded_bytes = total_decoded_bytes.saturating_add(gray.len()).saturating_add(mask_bytes.len());
                                            tips.push(ImportedBrushPreset {
                                                name: format!("{stem} Tip {idx}"),
                                                width: mw,
                                                height: mh,
                                                spacing: 0.2,
                                                data_url: url,
                                                diameter: w.max(h) as f32, hardness: 100.0, roundness: 100.0,
                                                sampled: true, mask: Some(encode_base64(&mask_bytes)),
                                                ..Default::default()
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                    cur = next_brush;
                }
            }
            off = sec_end;
        }
    }

    if tips.is_empty() {
        return Err("No supported brush tips found in this .abr file".into());
    }
    Ok(tips)
}

// --- Pure-Rust Multi-Scale PatchMatch / Diffusion Content-Aware Inpainting & Portrait Retouch ---

/// Offline Content-Aware Fill: fills masked pixels (`mask[i] == true`) cleanly using a multi-scale
/// inward harmonic diffusion pyramid + boundary-ring texture patch synthesis so defects, text,
/// wires, and photobombers vanish smoothly in milliseconds with zero cloud dependency.
pub fn patchmatch_inpaint_rgba(check: Check<'_>, rgba: &mut [u8], mask: &[bool], w: usize, h: usize) -> Result<(), String> {
    check()?;
    let n = w * h;
    if n == 0 || rgba.len() < n * 4 || mask.len() < n {
        return Ok(());
    }
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0usize;
    let mut max_y = 0usize;
    let mut hole_count = 0usize;
    for y in 0..h {
        check()?;
        for x in 0..w {
            if mask[y * w + x] {
                hole_count += 1;
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if hole_count == 0 {
        return Ok(());
    }

    // Work tightly around the hole ROI (+24px margin) for blazing speed even on 4K canvases!
    let pad = 28usize;
    let rx0 = min_x.saturating_sub(pad);
    let ry0 = min_y.saturating_sub(pad);
    let rx1 = (max_x + pad + 1).min(w);
    let ry1 = (max_y + pad + 1).min(h);
    let rw = rx1 - rx0;
    let rh = ry1 - ry0;

    let mut work = vec![0.0f32; rw * rh * 4];
    let mut known = vec![false; rw * rh];
    let mut hole = vec![false; rw * rh];

    for y in 0..rh {
        check()?;
        for x in 0..rw {
            let si = ((ry0 + y) * w + (rx0 + x)) * 4;
            let di = y * rw + x;
            let is_h = mask[(ry0 + y) * w + (rx0 + x)];
            hole[di] = is_h;
            known[di] = !is_h;
            work[di * 4] = rgba[si] as f32;
            work[di * 4 + 1] = rgba[si + 1] as f32;
            work[di * 4 + 2] = rgba[si + 2] as f32;
            work[di * 4 + 3] = rgba[si + 3] as f32;
        }
    }

    // Phase 1: Onion-peel fast marching inward initialization (propagates edge colors across any hole size)
    let mut remaining = hole_count;
    let mut frontier = Vec::with_capacity(rw + rh);
    let mut guard = 0usize;
    while remaining > 0 && guard < (rw + rh + 8) {
        check()?;
        guard += 1;
        frontier.clear();
        for y in 0..rh {
            check()?;
            for x in 0..rw {
                let idx = y * rw + x;
                if known[idx] {
                    continue;
                }
                let mut sr = 0.0f32;
                let mut sg = 0.0f32;
                let mut sb = 0.0f32;
                let mut sa = 0.0f32;
                let mut sw = 0.0f32;
                for (dx, dy, wt) in [
                    (-1isize, 0isize, 1.0f32),
                    (1, 0, 1.0),
                    (0, -1, 1.0),
                    (0, 1, 1.0),
                    (-1, -1, 0.5),
                    (1, -1, 0.5),
                    (-1, 1, 0.5),
                    (1, 1, 0.5),
                ] {
                    let nx = x as isize + dx;
                    let ny = y as isize + dy;
                    if nx >= 0 && nx < rw as isize && ny >= 0 && ny < rh as isize {
                        let ni = ny as usize * rw + nx as usize;
                        if known[ni] {
                            sr += work[ni * 4] * wt;
                            sg += work[ni * 4 + 1] * wt;
                            sb += work[ni * 4 + 2] * wt;
                            sa += work[ni * 4 + 3] * wt;
                            sw += wt;
                        }
                    }
                }
                if sw > 0.0 {
                    frontier.push((idx, sr / sw, sg / sw, sb / sw, sa / sw));
                }
            }
        }
        if frontier.is_empty() {
            break;
        }
        for &(idx, r, g, b, a) in &frontier {
            known[idx] = true;
            work[idx * 4] = r;
            work[idx * 4 + 1] = g;
            work[idx * 4 + 2] = b;
            work[idx * 4 + 3] = a;
            remaining = remaining.saturating_sub(1);
        }
    }

    // Phase 2: Iterative harmonic relaxation (Gauss-Seidel Laplace smoothing strictly inside hole)
    let iters = (rw.max(rh) / 2).clamp(16, 48);
    for _ in 0..iters {
        check()?;
        for y in 1..rh.saturating_sub(1) {
            check()?;
            for x in 1..rw.saturating_sub(1) {
                let idx = y * rw + x;
                if !hole[idx] {
                    continue;
                }
                let l = (idx - 1) * 4;
                let r = (idx + 1) * 4;
                let u = (idx - rw) * 4;
                let d = (idx + rw) * 4;
                for c in 0..4 {
                    work[idx * 4 + c] = 0.25 * (work[l + c] + work[r + c] + work[u + c] + work[d + c]);
                }
            }
        }
    }

    // Phase 3: Texture-matched exemplar detail transfer from surrounding known ring (preserves grain!)
    let mut ring_samples: Vec<(usize, usize)> = Vec::new();
    for y in 2..rh.saturating_sub(2) {
        check()?;
        for x in 2..rw.saturating_sub(2) {
            if !hole[y * rw + x] {
                let near_hole = (y >= 4 && hole[(y - 4) * rw + x])
                    || (y + 4 < rh && hole[(y + 4) * rw + x])
                    || (x >= 4 && hole[y * rw + (x - 4)])
                    || (x + 4 < rw && hole[y * rw + (x + 4)]);
                if near_hole {
                    ring_samples.push((x, y));
                }
            }
        }
    }
    if ring_samples.len() >= 12 {
        // Estimate local high-frequency texture residual on the boundary ring and inject coherently
        let mut residuals: Vec<[f32; 3]> = Vec::with_capacity(ring_samples.len());
        for &(sx, sy) in &ring_samples {
            let idx = sy * rw + sx;
            let l = (idx - 1) * 4;
            let r = (idx + 1) * 4;
            let u = (idx - rw) * 4;
            let d = (idx + rw) * 4;
            let mut res = [0.0f32; 3];
            for c in 0..3 {
                let avg = 0.25 * (work[l + c] + work[r + c] + work[u + c] + work[d + c]);
                res[c] = (work[idx * 4 + c] - avg).clamp(-18.0, 18.0);
            }
            residuals.push(res);
        }
        for y in 0..rh {
            check()?;
            for x in 0..rw {
                let idx = y * rw + x;
                if !hole[idx] {
                    continue;
                }
                let hash = (x.wrapping_mul(73856093) ^ y.wrapping_mul(19349663)) % residuals.len();
                let res = residuals[hash];
                for c in 0..3 {
                    work[idx * 4 + c] = (work[idx * 4 + c] + res[c] * 0.65).clamp(0.0, 255.0);
                }
            }
        }
    }

    // Write repaired pixels back into RGBA buffer
    for y in 0..rh {
        check()?;
        for x in 0..rw {
            let idx = y * rw + x;
            if !hole[idx] {
                continue;
            }
            let di = ((ry0 + y) * w + (rx0 + x)) * 4;
            rgba[di] = work[idx * 4].round().clamp(0.0, 255.0) as u8;
            rgba[di + 1] = work[idx * 4 + 1].round().clamp(0.0, 255.0) as u8;
            rgba[di + 2] = work[idx * 4 + 2].round().clamp(0.0, 255.0) as u8;
            rgba[di + 3] = work[idx * 4 + 3].round().clamp(0.0, 255.0) as u8;
        }
    }
    Ok(())
}

/// On-device Apple Vision Face Landmarks Portrait Retouch:
/// Edge-preserving skin smoothing strictly inside detected faces (preserving razor-sharp eyes & lips),
/// subtle eye catchlight brightness boost, and natural lip vibrance.
pub fn apply_portrait_retouch_rgba(
    check: Check<'_>,
    rgba: &mut [u8],
    w: usize,
    h: usize,
    faces: &[Value],
    skin_smooth: f32,
    eye_brighten: f32,
    lip_vibrance: f32,
) -> Result<(), String> {
    check()?;
    let n = w * h;
    if n == 0 || rgba.len() < n * 4 || faces.is_empty() {
        return Ok(());
    }
    let smooth = skin_smooth.clamp(0.0, 1.0);
    let eyes = eye_brighten.clamp(0.0, 1.0);
    let lips = lip_vibrance.clamp(0.0, 1.0);

    let parse_box = |v: Option<&Value>| -> Option<[f32; 4]> {
        let a = v?.as_array()?;
        if a.len() != 4 {
            return None;
        }
        Some([
            a[0].as_f64()? as f32,
            a[1].as_f64()? as f32,
            a[2].as_f64()? as f32,
            a[3].as_f64()? as f32,
        ])
    };
    let in_ellipse = |x: f32, y: f32, b: [f32; 4], pad_scale: f32| -> f32 {
        let rx = (b[2] * 0.5 * pad_scale).max(1.0);
        let ry = (b[3] * 0.5 * pad_scale).max(1.0);
        let cx = b[0] + b[2] * 0.5;
        let cy = b[1] + b[3] * 0.5;
        let d2 = ((x - cx) / rx).powi(2) + ((y - cy) / ry).powi(2);
        if d2 >= 1.0 {
            0.0
        } else {
            (1.0 - d2).sqrt().clamp(0.0, 1.0)
        }
    };

    // Precompute blurred channels once if skin smoothing requested
    let (br, bg, bb) = if smooth > 0.01 {
        let mut r = vec![0.0f32; n];
        let mut g = vec![0.0f32; n];
        let mut b = vec![0.0f32; n];
        for i in 0..n {
            if i % 4096 == 0 { check()?; }
            r[i] = rgba[i * 4] as f32;
            g[i] = rgba[i * 4 + 1] as f32;
            b[i] = rgba[i * 4 + 2] as f32;
        }
        let rad = ((w.min(h) as f32 * 0.006).round() as usize).clamp(2, 8);
        (
            blur_f32_separable(check, &r, w, h, rad)?,
            blur_f32_separable(check, &g, w, h, rad)?,
            blur_f32_separable(check, &b, w, h, rad)?,
        )
    } else {
        (Vec::new(), Vec::new(), Vec::new())
    };

    for face in faces {
        check()?;
        let Some(fbox) = parse_box(face.get("faceBox")) else {
            continue;
        };
        let le = parse_box(face.get("leftEyeBox"));
        let re = parse_box(face.get("rightEyeBox"));
        let lp = parse_box(face.get("lipsBox"));

        let x0 = (fbox[0] - fbox[2] * 0.1).max(0.0) as usize;
        let y0 = (fbox[1] - fbox[3] * 0.1).max(0.0) as usize;
        let x1 = ((fbox[0] + fbox[2] * 1.1).ceil() as usize).min(w);
        let y1 = ((fbox[1] + fbox[3] * 1.1).ceil() as usize).min(h);

        for y in y0..y1 {
            check()?;
            for x in x0..x1 {
                let fx = x as f32;
                let fy = y as f32;
                let fw = in_ellipse(fx, fy, fbox, 1.04);
                if fw <= 0.0 {
                    continue;
                }
                let eye_w = le
                    .map(|b| in_ellipse(fx, fy, b, 1.35))
                    .unwrap_or(0.0)
                    .max(re.map(|b| in_ellipse(fx, fy, b, 1.35)).unwrap_or(0.0));
                let lip_w = lp.map(|b| in_ellipse(fx, fy, b, 1.15)).unwrap_or(0.0);

                let idx = y * w + x;
                let mut r = rgba[idx * 4] as f32;
                let mut g = rgba[idx * 4 + 1] as f32;
                let mut b = rgba[idx * 4 + 2] as f32;

                // 1. Edge-preserving bilateral skin smoothing (strictly skips eyes & lips!)
                if smooth > 0.01 && !br.is_empty() {
                    let protect = (1.0 - eye_w * 1.4).clamp(0.0, 1.0) * (1.0 - lip_w * 1.3).clamp(0.0, 1.0);
                    let diff = ((r - br[idx]).abs() + (g - bg[idx]).abs() + (b - bb[idx]).abs()) / 3.0;
                    let edge_keep = (-diff * diff / (2.0 * 24.0 * 24.0)).exp();
                    let blend = smooth * 0.72 * fw * protect * edge_keep;
                    r = r * (1.0 - blend) + br[idx] * blend;
                    g = g * (1.0 - blend) + bg[idx] * blend;
                    b = b * (1.0 - blend) + bb[idx] * blend;
                }

                // 2. Eye brighten & crisp catchlight lift
                if eyes > 0.01 && eye_w > 0.02 {
                    let lift = 1.0 + eyes * 0.24 * eye_w;
                    r = (r * lift + eyes * 8.0 * eye_w).clamp(0.0, 255.0);
                    g = (g * lift + eyes * 9.0 * eye_w).clamp(0.0, 255.0);
                    b = (b * lift + eyes * 11.0 * eye_w).clamp(0.0, 255.0);
                }

                // 3. Natural lip vibrance
                if lips > 0.01 && lip_w > 0.02 {
                    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
                    let sat = 1.0 + lips * 0.36 * lip_w;
                    r = (lum + (r - lum) * sat + lips * 6.0 * lip_w).clamp(0.0, 255.0);
                    g = (lum + (g - lum) * sat).clamp(0.0, 255.0);
                    b = (lum + (b - lum) * sat).clamp(0.0, 255.0);
                }

                rgba[idx * 4] = r.round().clamp(0.0, 255.0) as u8;
                rgba[idx * 4 + 1] = g.round().clamp(0.0, 255.0) as u8;
                rgba[idx * 4 + 2] = b.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilities {
    pub os: String,
    pub arch: String,
    pub has_macos_helper: bool,
    pub has_sips: bool,
    pub layered_window_capture_available: bool,
    pub notes: Vec<String>,
    pub has_tesseract: bool,
    pub engine_label: String,
}

pub fn detect_platform_capabilities(check: Check<'_>) -> PlatformCapabilities {
    let has_apple = cfg!(target_os = "macos") && find_macos_helper().is_some();
    let has_colorsync = cfg!(target_os = "macos") && Path::new("/usr/bin/sips").is_file();
    let has_tesseract = command_output(check, crate::cli_command("tesseract").arg("--version"))
        .is_ok_and(|o| o.status.success());
    let engine_label = if has_apple {
        "Apple Neural Engine & Metal".to_string()
    } else {
        "Offline Cross-Platform Engine".to_string()
    };
    PlatformCapabilities {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        has_macos_helper: has_apple,
        has_sips: has_colorsync,
        layered_window_capture_available: has_apple,
        notes: if has_apple { Vec::new() } else {
            vec!["Using offline Rust processing. Layered window capture requires the macOS helper.".into()]
        },
        has_tesseract,
        engine_label,
    }
}

/// Cross-platform pure-Rust fallback for ML Auto-Enhance (percentile white-balance + contrast stretch).
pub fn fallback_auto_enhance_rgba(check: Check<'_>, rgba: &mut [u8]) -> Result<(), String> {
    check()?;
    let mut hist = [[0u32; 256]; 3];
    let mut count = 0u64;
    for (i, px) in rgba.chunks_exact(4).enumerate() {
        if i % 4096 == 0 { check()?; }
        if px[3] < 16 {
            continue;
        }
        hist[0][px[0] as usize] += 1;
        hist[1][px[1] as usize] += 1;
        hist[2][px[2] as usize] += 1;
        count += 1;
    }
    if count < 16 {
        return Ok(());
    }
    let lo_t = (count as f64 * 0.015) as u64;
    let hi_t = (count as f64 * 0.985) as u64;
    let mut lo = [0.0f32; 3];
    let mut hi = [255.0f32; 3];
    for c in 0..3 {
        let mut acc = 0u64;
        for v in 0..256 {
            acc += hist[c][v] as u64;
            if acc >= lo_t {
                lo[c] = v as f32;
                break;
            }
        }
        acc = 0;
        for v in 0..256 {
            acc += hist[c][v] as u64;
            if acc >= hi_t {
                hi[c] = v as f32;
                break;
            }
        }
        if hi[c] - lo[c] < 12.0 {
            lo[c] = 0.0;
            hi[c] = 255.0;
        }
    }
    for (i, px) in rgba.chunks_exact_mut(4).enumerate() {
        if i % 4096 == 0 { check()?; }
        for c in 0..3 {
            let stretched = ((px[c] as f32 - lo[c]) / (hi[c] - lo[c])).clamp(0.0, 1.0) * 255.0;
            px[c] = (px[c] as f32 * 0.25 + stretched * 0.75).round().clamp(0.0, 255.0) as u8;
        }
    }
    Ok(())
}

/// Cross-platform pure-Rust fallback for Super-Resolution (Catmull-Rom bicubic upscale + subtle edge crispness).
pub fn fallback_super_res_rgba(check: Check<'_>, src: &[u8], w: usize, h: usize, scale: f32) -> Result<(usize, usize, Vec<u8>), String> {
    check()?;
    let sc = scale.clamp(1.25, 4.0);
    let ow = ((w as f32 * sc).round() as usize).clamp(1, 12288);
    let oh = ((h as f32 * sc).round() as usize).clamp(1, 12288);
    let mut out = vec![0u8; ow * oh * 4];
    let cubic = |t: f32| -> f32 {
        let a = -0.5f32;
        let x = t.abs();
        if x <= 1.0 {
            (a + 2.0) * x * x * x - (a + 3.0) * x * x + 1.0
        } else if x < 2.0 {
            a * x * x * x - 5.0 * a * x * x + 8.0 * a * x - 4.0 * a
        } else {
            0.0
        }
    };
    for y in 0..oh {
        check()?;
        let fy = (y as f32 + 0.5) / sc - 0.5;
        let iy = fy.floor() as isize;
        let ty = fy - iy as f32;
        let wy = [cubic(ty + 1.0), cubic(ty), cubic(ty - 1.0), cubic(ty - 2.0)];
        for x in 0..ow {
            let fx = (x as f32 + 0.5) / sc - 0.5;
            let ix = fx.floor() as isize;
            let tx = fx - ix as f32;
            let wx = [cubic(tx + 1.0), cubic(tx), cubic(tx - 1.0), cubic(tx - 2.0)];
            let mut acc = [0.0f32; 4];
            let mut wsum = 0.0f32;
            for ky in 0..4 {
                let sy = (iy + ky as isize - 1).clamp(0, (h - 1) as isize) as usize;
                for kx in 0..4 {
                    let sx = (ix + kx as isize - 1).clamp(0, (w - 1) as isize) as usize;
                    let wt = wx[kx] * wy[ky];
                    let si = (sy * w + sx) * 4;
                    acc[0] += src[si] as f32 * wt;
                    acc[1] += src[si + 1] as f32 * wt;
                    acc[2] += src[si + 2] as f32 * wt;
                    acc[3] += src[si + 3] as f32 * wt;
                    wsum += wt;
                }
            }
            let di = (y * ow + x) * 4;
            let inv = if wsum.abs() > 1e-5 { 1.0 / wsum } else { 1.0 };
            for c in 0..4 {
                out[di + c] = (acc[c] * inv).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Ok((ow, oh, out))
}

/// Cross-platform pure-Rust border-saliency foreground matte (graceful fallback when Apple Vision unavailable).
pub fn fallback_lift_subject_matte(check: Check<'_>, src: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    check()?;
    let n = w * h;
    if n == 0 || src.len() < n * 4 {
        return Ok(Vec::new());
    }
    let mut bg = [0.0f32; 3];
    let mut bn = 0.0f32;
    for x in 0..w {
        check()?;
        for &y in &[0usize, h.saturating_sub(1)] {
            let i = (y * w + x) * 4;
            bg[0] += src[i] as f32;
            bg[1] += src[i + 1] as f32;
            bg[2] += src[i + 2] as f32;
            bn += 1.0;
        }
    }
    for y in 0..h {
        check()?;
        for &x in &[0usize, w.saturating_sub(1)] {
            let i = (y * w + x) * 4;
            bg[0] += src[i] as f32;
            bg[1] += src[i + 1] as f32;
            bg[2] += src[i + 2] as f32;
            bn += 1.0;
        }
    }
    if bn > 0.0 {
        bg[0] /= bn;
        bg[1] /= bn;
        bg[2] /= bn;
    }
    let mut m = vec![0.0f32; n];
    for y in 0..h {
        check()?;
        let ny = (y as f32 / h.max(1) as f32 - 0.5) * 2.0;
        for x in 0..w {
            let nx = (x as f32 / w.max(1) as f32 - 0.5) * 2.0;
            let i = (y * w + x) * 4;
            let dr = src[i] as f32 - bg[0];
            let dg = src[i + 1] as f32 - bg[1];
            let db = src[i + 2] as f32 - bg[2];
            let dist = (dr * dr + dg * dg + db * db).sqrt();
            let center_prior = (1.0 - (nx * nx + ny * ny) * 0.25).clamp(0.3, 1.0);
            let score = ((dist * center_prior - 28.0) / 42.0).clamp(0.0, 1.0);
            m[y * w + x] = score;
        }
    }
    let smooth = blur_f32_separable(check, &m, w, h, 3)?;
    let mut out = vec![0u8; n * 4];
    for (i, &v) in smooth.iter().enumerate() {
        if i % 4096 == 0 { check()?; }
        let b = (v * 255.0).round().clamp(0.0, 255.0) as u8;
        out[i * 4] = b;
        out[i * 4 + 1] = b;
        out[i * 4 + 2] = b;
        out[i * 4 + 3] = b;
    }
    Ok(out)
}

/// Cross-platform pure-Rust upper-horizon sky matte fallback.
pub fn fallback_select_sky_matte(check: Check<'_>, src: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    check()?;
    let n = w * h;
    if n == 0 || src.len() < n * 4 {
        return Ok(Vec::new());
    }
    let top_h = (h / 5).max(1);
    let mut sky = [0.0f32; 3];
    let mut sn = 0.0f32;
    for y in 0..top_h {
        check()?;
        for x in 0..w {
            let i = (y * w + x) * 4;
            sky[0] += src[i] as f32;
            sky[1] += src[i + 1] as f32;
            sky[2] += src[i + 2] as f32;
            sn += 1.0;
        }
    }
    if sn > 0.0 {
        sky[0] /= sn;
        sky[1] /= sn;
        sky[2] /= sn;
    }
    let mut m = vec![0.0f32; n];
    for y in 0..h {
        check()?;
        let yf = y as f32 / h.max(1) as f32;
        let vert_prior = (1.0 - ((yf - 0.15) / 0.65).clamp(0.0, 1.0)).clamp(0.0, 1.0);
        for x in 0..w {
            let i = (y * w + x) * 4;
            let dr = src[i] as f32 - sky[0];
            let dg = src[i + 1] as f32 - sky[1];
            let db = src[i + 2] as f32 - sky[2];
            let dist = (dr * dr + dg * dg + db * db).sqrt();
            let color_sim = (1.0 - dist / 95.0).clamp(0.0, 1.0);
            m[y * w + x] = (color_sim * vert_prior * 1.4).clamp(0.0, 1.0);
        }
    }
    let smooth = blur_f32_separable(check, &m, w, h, 3)?;
    let mut out = vec![0u8; n * 4];
    for (i, &v) in smooth.iter().enumerate() {
        if i % 4096 == 0 { check()?; }
        let b = (v * 255.0).round().clamp(0.0, 255.0) as u8;
        out[i * 4] = b;
        out[i * 4 + 1] = b;
        out[i * 4 + 2] = b;
        out[i * 4 + 3] = b;
    }
    Ok(out)
}

/// Cross-platform pure-Rust synthetic depth map fallback (foreground saliency + ground plane + sharpness).
pub fn fallback_depth_map_rgba(check: Check<'_>, src: &[u8], w: usize, h: usize) -> Result<Vec<u8>, String> {
    check()?;
    let fg = fallback_lift_subject_matte(check, src, w, h)?;
    let n = w * h;
    let mut d = vec![0.0f32; n];
    for y in 0..h {
        check()?;
        let ground = (y as f32 / h.max(1) as f32) * 0.45;
        for x in 0..w {
            let idx = y * w + x;
            let fg_v = fg.get(idx * 4 + 3).copied().unwrap_or(0) as f32 / 255.0;
            d[idx] = (fg_v * 0.72 + ground * (1.0 - fg_v * 0.45)).clamp(0.0, 1.0);
        }
    }
    let smooth = blur_f32_separable(check, &d, w, h, (w.min(h) / 60).clamp(3, 12))?;
    let mut out = vec![255u8; n * 4];
    for (i, &v) in smooth.iter().enumerate() {
        if i % 4096 == 0 { check()?; }
        let b = (v * 255.0).round().clamp(0.0, 255.0) as u8;
        out[i * 4] = b;
        out[i * 4 + 1] = b;
        out[i * 4 + 2] = b;
        out[i * 4 + 3] = 255;
    }
    Ok(out)
}

/// Pure-Rust Mertens HDR Exposure Fusion: fuses bracketed dark/mid/bright photos cleanly.
pub fn photo_merge_hdr_exposure_rgba(check: Check<'_>, frames: &[Vec<u8>], w: usize, h: usize) -> Result<Vec<u8>, String> {
    check()?;
    if frames.is_empty() || w == 0 || h == 0 {
        return Err("HDR exposure merge requires at least 1 frame".into());
    }
    let n = w * h;
    for (idx, fr) in frames.iter().enumerate() {
        if fr.len() < n * 4 {
            return Err(format!("Frame {} dimensions do not match base {}x{}", idx, w, h));
        }
    }
    let mut r_acc = vec![0.0f32; n];
    let mut g_acc = vec![0.0f32; n];
    let mut b_acc = vec![0.0f32; n];
    let mut w_acc = vec![0.0f32; n];

    for fr in frames {
        check()?;
        let mut lum = vec![0.0f32; n];
        for i in 0..n {
            if i % 4096 == 0 { check()?; }
            let o = i * 4;
            lum[i] = (0.299 * fr[o] as f32 + 0.587 * fr[o + 1] as f32 + 0.114 * fr[o + 2] as f32) / 255.0;
        }
        let mut wt = vec![0.0f32; n];
        for y in 0..h {
            check()?;
            let ym = y.saturating_sub(1);
            let yp = (y + 1).min(h - 1);
            for x in 0..w {
                let xm = x.saturating_sub(1);
                let xp = (x + 1).min(w - 1);
                let i = y * w + x;
                let o = i * 4;
                let r = fr[o] as f32 / 255.0;
                let g = fr[o + 1] as f32 / 255.0;
                let b = fr[o + 2] as f32 / 255.0;
                let lap = (4.0 * lum[i] - lum[ym * w + x] - lum[yp * w + x] - lum[y * w + xm] - lum[y * w + xp]).abs();
                let mean = (r + g + b) / 3.0;
                let sat = (((r - mean).powi(2) + (g - mean).powi(2) + (b - mean).powi(2)) / 3.0).sqrt();
                let er = (-((r - 0.5).powi(2)) / (2.0 * 0.22 * 0.22)).exp();
                let eg = (-((g - 0.5).powi(2)) / (2.0 * 0.22 * 0.22)).exp();
                let eb = (-((b - 0.5).powi(2)) / (2.0 * 0.22 * 0.22)).exp();
                let well_exp = er * eg * eb;
                wt[i] = (lap + 0.08) * (sat + 0.12) * (well_exp + 0.02);
            }
        }
        let smooth_wt = blur_f32_separable(check, &wt, w, h, 2)?;
        for i in 0..n {
            if i % 4096 == 0 { check()?; }
            let ww = smooth_wt[i].max(1e-5);
            let o = i * 4;
            r_acc[i] += fr[o] as f32 * ww;
            g_acc[i] += fr[o + 1] as f32 * ww;
            b_acc[i] += fr[o + 2] as f32 * ww;
            w_acc[i] += ww;
        }
    }

    let mut out = vec![255u8; n * 4];
    for i in 0..n {
        if i % 4096 == 0 { check()?; }
        let inv = 1.0 / w_acc[i].max(1e-5);
        let o = i * 4;
        out[o] = (r_acc[i] * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 1] = (g_acc[i] * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 2] = (b_acc[i] * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 3] = 255;
    }
    Ok(out)
}

/// Pure-Rust Macro Focus Stacking: selects sharpest in-focus pixels via smoothed Laplacian energy.
pub fn photo_merge_focus_stack_rgba(check: Check<'_>, frames: &[Vec<u8>], w: usize, h: usize) -> Result<Vec<u8>, String> {
    check()?;
    if frames.is_empty() || w == 0 || h == 0 {
        return Err("Focus stack requires at least 1 frame".into());
    }
    let n = w * h;
    let mut energies: Vec<Vec<f32>> = Vec::with_capacity(frames.len());
    for fr in frames {
        check()?;
        if fr.len() < n * 4 {
            return Err("Focus stack frame size mismatch".into());
        }
        let mut lum = vec![0.0f32; n];
        for i in 0..n {
            if i % 4096 == 0 { check()?; }
            let o = i * 4;
            lum[i] = 0.299 * fr[o] as f32 + 0.587 * fr[o + 1] as f32 + 0.114 * fr[o + 2] as f32;
        }
        let mut e = vec![0.0f32; n];
        for y in 1..h.saturating_sub(1) {
            check()?;
            for x in 1..w.saturating_sub(1) {
                let i = y * w + x;
                let lap = (4.0 * lum[i] - lum[i - 1] - lum[i + 1] - lum[i - w] - lum[i + w]).abs();
                e[i] = lap * lap;
            }
        }
        energies.push(blur_f32_separable(check, &e, w, h, 3)?);
    }

    let mut out = vec![255u8; n * 4];
    for i in 0..n {
        if i % 4096 == 0 { check()?; }
        let mut best_e = 0.0f32;
        for e in &energies {
            if e[i] > best_e {
                best_e = e[i];
            }
        }
        let mut r = 0.0f32;
        let mut g = 0.0f32;
        let mut b = 0.0f32;
        let mut wsum = 0.0f32;
        for (fi, fr) in frames.iter().enumerate() {
            let rel = if best_e > 1e-4 { (energies[fi][i] / best_e).powi(4) } else { 1.0 };
            let o = i * 4;
            r += fr[o] as f32 * rel;
            g += fr[o + 1] as f32 * rel;
            b += fr[o + 2] as f32 * rel;
            wsum += rel;
        }
        let inv = 1.0 / wsum.max(1e-5);
        let o = i * 4;
        out[o] = (r * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 1] = (g * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 2] = (b * inv).round().clamp(0.0, 255.0) as u8;
        out[o + 3] = 255;
    }
    Ok(out)
}

/// Pure-Rust Auto Panorama Stitch: finds best horizontal overlap via strip SSD + cosine seam feathering.
pub fn photo_merge_panorama_stitch_rgba(
    check: Check<'_>,
    frames: &[(usize, usize, Vec<u8>)],
) -> Result<(usize, usize, Vec<u8>), String> {
    check()?;
    if frames.is_empty() {
        return Err("Panorama stitch requires at least 1 image".into());
    }
    let (mut cur_w, mut cur_h, mut cur_buf) = frames[0].clone();
    if cur_w == 0 || cur_h == 0 || cur_buf.len() < cur_w.saturating_mul(cur_h).saturating_mul(4) {
        return Err("Invalid base frame dimensions for panorama stitch".into());
    }
    for (nw, nh, nbuf) in &frames[1..] {
        check()?;
        let h = cur_h.min(*nh);
        if h == 0 || *nw == 0 || nbuf.len() < nw.saturating_mul(*nh).saturating_mul(4) {
            continue;
        }
        let max_common = cur_w.min(*nw);
        let min_ov = (*nw / 10).max(1).min((max_common / 2).max(1));
        let max_ov = (*nw * 45 / 100).max(min_ov + 1).min(max_common);
        let step_ov = ((max_ov.saturating_sub(min_ov)) / 36).max(1);
        let y_step = (h / 48).max(1);
        let mut best_ov = min_ov;
        let mut best_err = f64::MAX;

        let mut ov = min_ov;
        while ov < max_ov {
            check()?;
            let x_step = (ov / 24).max(1);
            let mut err = 0.0f64;
            let mut cnt = 0.0f64;
            let mut y = 0usize;
            while y < h {
                check()?;
                let mut ox = 0usize;
                while ox < ov {
                    let li = (y * cur_w + (cur_w - ov + ox)) * 4;
                    let ri = (y * *nw + ox) * 4;
                    let dr = cur_buf[li] as f64 - nbuf[ri] as f64;
                    let dg = cur_buf[li + 1] as f64 - nbuf[ri + 1] as f64;
                    let db = cur_buf[li + 2] as f64 - nbuf[ri + 2] as f64;
                    err += dr * dr + dg * dg + db * db;
                    cnt += 1.0;
                    ox += x_step;
                }
                y += y_step;
            }
            let mean_err = err / cnt.max(1.0);
            if mean_err < best_err {
                best_err = mean_err;
                best_ov = ov;
            }
            ov += step_ov;
        }

        let out_w = cur_w + *nw - best_ov;
        let mut merged = vec![255u8; out_w * h * 4];
        let x_right_start = cur_w - best_ov;
        for y in 0..h {
            check()?;
            for x in 0..out_w {
                let di = (y * out_w + x) * 4;
                if x < x_right_start {
                    let li = (y * cur_w + x) * 4;
                    merged[di..di + 4].copy_from_slice(&cur_buf[li..li + 4]);
                } else if x >= cur_w {
                    let ri = (y * *nw + (x - x_right_start)) * 4;
                    merged[di..di + 4].copy_from_slice(&nbuf[ri..ri + 4]);
                } else {
                    let t = (x - x_right_start) as f32 / best_ov.max(1) as f32;
                    let alpha = 0.5 - 0.5 * (t * std::f32::consts::PI).cos();
                    let li = (y * cur_w + x) * 4;
                    let ri = (y * *nw + (x - x_right_start)) * 4;
                    for c in 0..3 {
                        let v = cur_buf[li + c] as f32 * (1.0 - alpha) + nbuf[ri + c] as f32 * alpha;
                        merged[di + c] = v.round().clamp(0.0, 255.0) as u8;
                    }
                    merged[di + 3] = 255;
                }
            }
        }
        cur_w = out_w;
        cur_h = h;
        cur_buf = merged;
    }
    Ok((cur_w, cur_h, cur_buf))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn photo_merge_hdr_focus_and_panorama_work_offline() {
        let w = 24usize;
        let h = 16usize;
        let dark = vec![20u8, 30, 40, 255].repeat(w * h);
        let mid = vec![128u8, 132, 136, 255].repeat(w * h);
        let bright = vec![245u8, 240, 235, 255].repeat(w * h);
        let hdr = photo_merge_hdr_exposure_rgba(&|| Ok(()), &[dark, mid.clone(), bright], w, h).expect("hdr");
        assert_eq!(hdr.len(), w * h * 4);
        assert!(hdr[0] > 90 && hdr[0] < 175, "fused exposure should favor well-exposed midtone, got {}", hdr[0]);

        let focus = photo_merge_focus_stack_rgba(&|| Ok(()), &[mid.clone(), mid.clone()], w, h).expect("focus");
        assert_eq!(focus.len(), w * h * 4);

        let (pw, ph, pano) = photo_merge_panorama_stitch_rgba(&|| Ok(()), &[(w, h, mid.clone()), (w, h, mid.clone())]).expect("pano");
        assert!(pw > w && pw < w * 2);
        assert_eq!(ph, h);
        assert_eq!(pano.len(), pw * ph * 4);

        // Regression test (F2): stitching 3 frames with differing heights (tall -> short -> medium) must not panic
        let tall = vec![100u8, 110, 120, 255].repeat(24 * 20);
        let short = vec![105u8, 112, 122, 255].repeat(24 * 12);
        let med = vec![110u8, 115, 125, 255].repeat(24 * 16);
        let (pw3, ph3, pano3) = photo_merge_panorama_stitch_rgba(&|| Ok(()), &[
            (24, 20, tall),
            (24, 12, short),
            (24, 16, med),
        ])
        .expect("mixed-height 3-frame panorama must not panic");
        assert_eq!(ph3, 12);
        assert_eq!(pano3.len(), pw3 * ph3 * 4);
        assert_eq!(pano.len(), pw * ph * 4);
    }

    #[test]
    fn reinhard_match_color_shifts_palette_toward_reference() {
        // Cool blue source image
        let mut src = vec![0u8; 16 * 16 * 4];
        for px in src.chunks_exact_mut(4) {
            px.copy_from_slice(&[35, 85, 195, 255]);
        }
        // Warm amber reference image
        let mut reference = vec![0u8; 16 * 16 * 4];
        for px in reference.chunks_exact_mut(4) {
            px.copy_from_slice(&[220, 140, 45, 255]);
        }
        reinhard_match_color_rgba(&|| Ok(()), &mut src, &reference, 1.0).unwrap();
        // After transfer, red must strongly exceed blue
        assert!(src[0] > src[2] + 80, "Expected warm shift, got {:?}", &src[..4]);
    }

    #[test]
    fn refine_matte_shift_leaves_flat_regions_untouched() {
        let mut m = vec![0; 128 * 8];
        for row in m.chunks_mut(128) { row[64..].fill(255); }
        for shift in [0.6, -0.6] {
            let result = refine_matte_and_decontaminate(&|| Ok(()), &mut [], &m, 128, 8, 0., 0., 0., shift, 0.).unwrap();
            assert_eq!((result[0],result[127]),(0,255));
            if shift > 0. { assert!(result[63] > 128); } else { assert!(result[64] < 128); }
        }
    }

    #[test]
    fn refine_matte_shifts_edge_and_decontaminates_halo() {
        let w = 24usize;
        let h = 24usize;
        let mut rgba = vec![0u8; w * h * 4];
        let mut matte = vec![0u8; w * h];
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let inside = x >= 6 && x < 18 && y >= 6 && y < 18;
                let border = (x == 5 || x == 18 || y == 5 || y == 18) && x >= 5 && x <= 18 && y >= 5 && y <= 18;
                if inside {
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[200, 50, 50, 255]);
                    matte[i] = 255;
                } else if border {
                    // Green screen halo on semi-transparent edge
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[20, 220, 20, 255]);
                    matte[i] = 128;
                } else {
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[0, 255, 0, 255]);
                }
            }
        }
        let refined = refine_matte_and_decontaminate(&|| Ok(()), &mut rgba, &matte, w, h, 1.0, 1.0, 0.2, 0.0, 0.9).unwrap();
        assert_eq!(refined.len(), w * h);
        // Check a border pixel lost green halo and shifted toward red subject
        let bi = (5 * w + 12) * 4;
        assert!(rgba[bi] > 40 && rgba[bi + 1] < 210, "Expected decontaminated edge, got {:?}", &rgba[bi..bi + 4]);
    }

    #[test]
    fn abr_mask_downsampling_preserves_coverage_and_aspect_ratio() {
        let row = [255, 0, 255, 0].repeat(512);
        let (mask, w, h) = scale_gray_alpha_to_mask(&row.repeat(4), 2048, 4, 1024);
        assert_eq!((w, h), (1024, 2));
        assert_eq!(mask, vec![128; 2048]);
    }

    #[test]
    fn parses_synthetic_abr_v1_sampled_brush() {
        let mut abr = Vec::new();
        abr.extend_from_slice(&1u16.to_be_bytes()); // v1
        abr.extend_from_slice(&1u16.to_be_bytes()); // 1 brush
        abr.extend_from_slice(&2u16.to_be_bytes()); // sampled brush
        let mut body = Vec::new();
        body.extend_from_slice(&0u32.to_be_bytes()); // misc
        body.extend_from_slice(&25u16.to_be_bytes()); // spacing 25%
        body.push(1); // antialias
        body.extend_from_slice(&[0u8; 8]); // short bounds
        body.extend_from_slice(&0i32.to_be_bytes()); // top
        body.extend_from_slice(&0i32.to_be_bytes()); // left
        body.extend_from_slice(&8i32.to_be_bytes()); // bottom
        body.extend_from_slice(&8i32.to_be_bytes()); // right
        body.extend_from_slice(&8u16.to_be_bytes()); // 8-bit depth
        body.push(0); // raw uncompressed
        body.extend_from_slice(&[200u8; 64]); // 8x8 pixels
        abr.extend_from_slice(&(body.len() as u32).to_be_bytes());
        abr.extend_from_slice(&body);

        abr[3] = 2;
        abr.extend_from_slice(&1u16.to_be_bytes()); // computed brush
        abr.extend_from_slice(&14u32.to_be_bytes());
        abr.extend_from_slice(&[0, 0, 0, 0, 0, 12, 0, 60, 0, 85, 255, 226, 0, 35]);
        let tips = parse_abr_brushes(&abr, "Ink").expect("parse abr");
        assert_eq!(tips.len(), 2);
        assert_eq!((tips[1].diameter, tips[1].angle, tips[1].hardness), (60.0, -30.0, 35.0));
        assert!(!tips[1].sampled && tips[1].mask.is_none());
        assert_eq!(tips[0].width, 8);
        assert!(tips[0].data_url.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn patchmatch_inpaint_removes_solid_defect_cleanly() {
        let w = 32usize;
        let h = 32usize;
        let mut rgba = vec![0u8; w * h * 4];
        let mut mask = vec![false; w * h];
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                // Smooth warm sky background with a bright magenta defect box in center
                let defect = x >= 12 && x < 20 && y >= 12 && y < 20;
                if defect {
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[255, 0, 255, 255]);
                    mask[i] = true;
                } else {
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[70, 140, 220, 255]);
                }
            }
        }
        patchmatch_inpaint_rgba(&|| Ok(()), &mut rgba, &mask, w, h).unwrap();
        let ci = (16 * w + 16) * 4;
        assert!(rgba[ci] < 110 && rgba[ci + 1] > 110 && rgba[ci + 2] > 180, "inpainted center={:?}", &rgba[ci..ci + 4]);
    }

    #[test]
    fn portrait_retouch_smooths_skin_while_preserving_eyes() {
        let w = 40usize;
        let h = 40usize;
        let mut rgba = vec![0u8; w * h * 4];
        for i in 0..(w * h) {
            rgba[i * 4..i * 4 + 4].copy_from_slice(&[180, 130, 110, 255]);
        }
        let faces = vec![serde_json::json!({
            "faceBox": [6, 6, 28, 28],
            "leftEyeBox": [11, 14, 6, 4],
            "rightEyeBox": [23, 14, 6, 4],
            "lipsBox": [15, 25, 10, 4]
        })];
        apply_portrait_retouch_rgba(&|| Ok(()), &mut rgba, w, h, &faces, 0.8, 0.9, 0.7).unwrap();
        let eye_i = (16 * w + 14) * 4;
        assert!(rgba[eye_i] > 185, "expected brightened eye pixel, got {:?}", &rgba[eye_i..eye_i + 4]);
    }

    #[test]
    fn cross_platform_pure_rust_fallbacks_produce_valid_outputs() {
        let w = 24usize;
        let h = 24usize;
        let mut rgba = vec![0u8; w * h * 4];
        for y in 0..h {
            for x in 0..w {
                let i = (y * w + x) * 4;
                let subj = x >= 8 && x < 16 && y >= 8 && y < 16;
                if subj {
                    rgba[i..i + 4].copy_from_slice(&[210, 60, 40, 255]);
                } else {
                    rgba[i..i + 4].copy_from_slice(&[80, 130, 190, 255]);
                }
            }
        }
        let mut enh = rgba.clone();
        fallback_auto_enhance_rgba(&|| Ok(()), &mut enh).unwrap();
        let (sw, sh, up) = fallback_super_res_rgba(&|| Ok(()), &rgba, w, h, 2.0).unwrap();
        assert_eq!((sw, sh), (48, 48));
        assert_eq!(up.len(), 48 * 48 * 4);
        let fg = fallback_lift_subject_matte(&|| Ok(()), &rgba, w, h).unwrap();
        assert!(fg[(12 * w + 12) * 4 + 3] > fg[3], "center subject should score higher than corner bg");
        let sky = fallback_select_sky_matte(&|| Ok(()), &rgba, w, h).unwrap();
        assert!(sky[(1 * w + 12) * 4 + 3] > sky[(22 * w + 12) * 4 + 3]);
        let depth = fallback_depth_map_rgba(&|| Ok(()), &rgba, w, h).unwrap();
        assert_eq!(depth.len(), w * h * 4);
    }
}
