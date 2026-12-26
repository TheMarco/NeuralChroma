// SPDX-License-Identifier: GPL-3.0-or-later
//! A process master writes the plates themselves. The RGB proof is never sampled.
use super::*;
use std::io::Write;

fn resource(out: &mut Vec<u8>, id: u16, data: &[u8]) {
    out.extend(b"8BIM");
    out.extend(id.to_be_bytes());
    out.extend([0, 0]);
    out.extend((data.len() as u32).to_be_bytes());
    out.extend(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

pub(super) fn write_plates(
    source: &PsdSource<'_>,
    set: &str,
    depth: u16,
    mut out: impl Write,
    check: impl Fn() -> Result<(), String>,
) -> Result<(), String> {
    if !matches!(depth, 8 | 16) || set.is_empty() {
        return Err("Choose a process set and 8 or 16 bits.".into());
    }
    let (env, metadata, _) = source.read(
        "document.snapshot",
        json!({"psdMetadata":true,"psdProof":true}),
    )?;
    if env["ok"] != true {
        return Err(worker_step_error(&env));
    }
    let snap = &env["data"]["snapshot"];
    let channels = snap["alphaChannels"].as_array().ok_or("No plates")?;
    let mut planes: Vec<_> = channels
        .iter()
        .filter(|c| c["plate"]["setId"] == set)
        .collect();
    planes.sort_by_key(|c| c["plate"]["index"].as_u64());
    let first = &planes.first().ok_or("Select a plate set")?["plate"];
    let (mode, count) = match first["mode"].as_str() {
        Some("cmyk") => (4u16, 4usize),
        Some("lab") => (9, 3),
        _ => return Err("Choose CMYK or Lab.".into()),
    };
    if planes.len() != count + 1
        || planes.iter().enumerate().any(|(i, c)| {
            c["plate"]["index"] != i
                || c["plate"]["mode"] != first["mode"]
                || c["plate"]["profile"] != first["profile"]
        })
    {
        return Err("Incomplete or mismatched process plates.".into());
    }
    let w = snap["width"].as_u64().unwrap_or(0) as usize;
    let h = snap["height"].as_u64().unwrap_or(0) as usize;
    let mut resources = formats::build_resolution_resource(
        snap["resolutionX"].as_f64().unwrap_or(72.),
        snap["resolutionY"].as_f64().unwrap_or(72.),
    );
    if mode == 4 && first["profile"].is_string() {
        let n = env["data"]["iccLength"].as_u64().unwrap_or_default() as usize;
        let profile = metadata.get(..n).ok_or("Missing proof profile")?;
        if first["profile"] != snap["colorProfile"]["simulationName"]
            || profile.get(16..20) != Some(b"CMYK")
        {
            return Err("Restore the CMYK proof profile used to separate this set.".into());
        }
        resource(&mut resources, 1039, profile);
    }
    planes.extend(channels.iter().filter(|c| c["plate"]["mode"] == "spot"));
    let bps = (depth / 8) as usize;
    if !(1..=30000).contains(&w)
        || !(1..=30000).contains(&h)
        || planes.len() > 56
        || w * h * bps * planes.len() > 1_024_000_000
    {
        return Err("Process PSD exceeds the channel or size limit.".into());
    }
    // Opacity in a flattened document remains available as a saved channel.
    let mut names = Vec::new();
    let mut info = 1u32.to_be_bytes().to_vec();
    for (i, c) in planes.iter().enumerate().skip(count) {
        let name = if i == count {
            "Process opacity"
        } else {
            c["name"].as_str().unwrap_or("Ink")
        };
        let units: Vec<_> = name.encode_utf16().chain([0]).collect();
        names.extend((units.len() as u32).to_be_bytes());
        for u in units {
            names.extend(u.to_be_bytes());
        }
        let p = &c["plate"];
        let color = p["colorHex"]
            .as_str()
            .and_then(|s| u32::from_str_radix(s.trim_start_matches('#'), 16).ok())
            .unwrap_or(0xff0000);
        info.extend([0, 0]);
        for shift in [16, 8, 0] {
            info.extend((((color >> shift) & 255) as u16 * 257).to_be_bytes());
        }
        info.extend([0, 0]);
        info.extend((p["solidity"].as_u64().unwrap_or(100).min(100) as u16).to_be_bytes());
        info.push(if i == count { 1 } else { 2 });
    }
    resource(&mut resources, 1045, &names);
    resource(&mut resources, 1077, &info);
    let mut header = b"8BPS\0\x01\0\0\0\0\0\0".to_vec();
    header.extend((planes.len() as u16).to_be_bytes());
    header.extend((h as u32).to_be_bytes());
    header.extend((w as u32).to_be_bytes());
    header.extend(depth.to_be_bytes());
    header.extend(mode.to_be_bytes());
    header.extend([0; 4]);
    header.extend((resources.len() as u32).to_be_bytes());
    header.extend(resources);
    header.extend([0; 6]); // no layer records, uncompressed planar data
    out.write_all(&header).map_err(|e| e.to_string())?;
    let rows = (512 * 1024 / w).clamp(1, 512);
    for (i, c) in planes.iter().enumerate() {
        let invert = (i < count && mode == 4) || i > count;
        for y in (0..h).step_by(rows) {
            check()?;
            let th = rows.min(h - y);
            let mut strip = vec![0u8; w * th * bps];
            for x in (0..w).step_by(1024) {
                let tw = (w - x).min(1024);
                let (env, data, _) = source.read(
                    "projection.readRect",
                    json!({"x":x,"y":y,"width":tw,"height":th,"bitDepth":depth,
                    "maskView":{"channelId":c["id"],"grayscale":true,"opacity":1.0}}),
                )?;
                if env["ok"] != true || data.len() != tw * th * bps * 4 {
                    return Err(
                        "Could not read the complete plate. Try again after editing.".into(),
                    );
                }
                for (row, bytes) in data.chunks_exact(tw * bps * 4).enumerate() {
                    for (dst, px) in strip[(row * w + x) * bps..]
                        .chunks_exact_mut(bps)
                        .zip(bytes.chunks_exact(4 * bps))
                    {
                        if bps == 2 {
                            dst.copy_from_slice(&u16::from_ne_bytes([px[0], px[1]]).to_be_bytes());
                        } else {
                            dst[0] = px[0];
                        }
                    }
                }
            }
            if invert {
                for byte in &mut strip {
                    *byte = !*byte;
                }
            }
            out.write_all(&strip).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn process_psd(
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    base_revision: i64,
    set_id: String,
    bit_depth: u16,
    dest_path: String,
) -> Result<(), String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op =
            worker::Operation::begin(&state.uncertain_docs, "process_psd").map_err(host_error)?;
        let source = PsdSource {
            worker: &state.worker,
            document: &document,
            incarnation,
            session: &expected_session,
            revision: base_revision,
        };
        let path = Path::new(&dest_path);
        if !path.is_absolute()
            || !path
                .extension()
                .and_then(|x| x.to_str())
                .is_some_and(|x| x.eq_ignore_ascii_case("psd"))
        {
            return Err("Choose a new .psd file.".into());
        }
        let mut stage = ExportStage::new(path.parent().ok_or("Missing folder")?, "psd")?;
        write_plates(&source, &set_id, bit_depth, stage.create_file()?, || {
            op.check_active()
        })?;
        if !op.publish_new(&stage, path)? {
            return Err("That file already exists. Choose a new filename.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
