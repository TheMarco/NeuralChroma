//! Content-aware retargeting (seam carving) over RGBA8 importance.
//!
//! Pure `std`-only helper that maps each output pixel back to a source pixel
//! index, so the caller keeps native bit depth and layer masks. Energy uses
//! RGBA gradients (alpha included) plus a heavy per-pixel protection penalty,
//! so protected subjects (people selections) are preserved. Shrinking removes
//! low-cost connected seams; enlarging duplicates low-cost seams. Large deltas
//! are handled in batches (one energy + DP pass per batch, greedy seam
//! extraction per pass) instead of one DP pass per seam, keeping 4K-scale work
//! bounded. No IO, no allocation before validation, no `unsafe`.

const MAX_SIDE: usize = 32768;
const MAX_PIXELS: u64 = 32 * 1024 * 1024;
/// Base cost plus per-unit protection penalty (max 255 * penalty dominates any
/// gradient, whose ceiling is ~2040 for RGBA8 forward differences).
const PROTECT_PENALTY: f32 = 4096.0;
/// Cap removal per pass so gradients get refreshed during large changes.
const REMOVE_BATCH: usize = 128;

/// Retarget an image described by tightly packed straight RGBA8 row-major
/// pixels, returning `new_width * new_height` source indices in row-major
/// order, each in `0..width * height`.
///
/// `protect` is either empty (no protection) or one byte per source pixel
/// (`0..=255`). `check` is invoked periodically and aborts on `Err`.
pub(crate) fn retarget(
    check: &dyn Fn() -> Result<(), String>,
    rgba: &[u8],
    protect: &[u8],
    width: usize,
    height: usize,
    new_width: usize,
    new_height: usize,
) -> Result<Vec<u32>, String> {
    for (name, v) in [
        ("width", width),
        ("height", height),
        ("new_width", new_width),
        ("new_height", new_height),
    ] {
        if v == 0 || v > MAX_SIDE {
            return Err(format!("retarget: {name} out of range: {v}"));
        }
    }
    let in_px = width as u64 * height as u64;
    let out_px = new_width as u64 * new_height as u64;
    if in_px > MAX_PIXELS {
        return Err(format!("retarget: input too large: {in_px} pixels"));
    }
    if out_px > MAX_PIXELS {
        return Err(format!("retarget: output too large: {out_px} pixels"));
    }
    let in_px = in_px as usize;
    if rgba.len() != in_px * 4 {
        return Err(format!(
            "retarget: rgba length {} != {}",
            rgba.len(),
            in_px * 4
        ));
    }
    if !protect.is_empty() && protect.len() != in_px {
        return Err(format!(
            "retarget: protect length {} != {in_px}",
            protect.len()
        ));
    }
    check()?;

    let mut cur: Vec<u32> = (0..in_px as u32).collect();
    // Shrink height first when growing width, so the intermediate
    // buffer cannot exceed both the input and output pixel budgets.
    if new_width > width && new_height < height {
        let t = retarget_axis(
            check,
            transpose(&cur, width, height),
            height,
            width,
            new_height,
            rgba,
            protect,
        )?;
        return retarget_axis(
            check,
            transpose(&t, new_height, width),
            width,
            new_height,
            new_width,
            rgba,
            protect,
        );
    }
    let mut cw = width;
    let ch = height;
    if new_width != cw {
        cur = retarget_axis(check, cur, cw, ch, new_width, rgba, protect)?;
        cw = new_width;
    }
    if new_height != ch {
        check()?;
        // Reuse the vertical-seam machinery for height via transposition.
        let t = retarget_axis(
            check,
            transpose(&cur, cw, ch),
            ch,
            cw,
            new_height,
            rgba,
            protect,
        )?;
        cur = transpose(&t, new_height, cw);
    }
    debug_assert_eq!(cur.len(), new_width * new_height);
    Ok(cur)
}

/// Grow/shrink `cur` (a `w`x`h` index map) along its width to `target`.
fn retarget_axis(
    check: &dyn Fn() -> Result<(), String>,
    mut cur: Vec<u32>,
    w: usize,
    h: usize,
    target: usize,
    rgba: &[u8],
    protect: &[u8],
) -> Result<Vec<u32>, String> {
    let mut cw = w;
    let mut energy = Vec::new();
    while cw != target {
        check()?;
        if target < cw {
            let k = (cw - target).min(REMOVE_BATCH);
            energy.clear();
            energy.resize(cw * h, 0.0);
            compute_energy(&cur, cw, h, rgba, protect, &mut energy, check)?;
            let seams = plan_vertical_seams(&energy, cw, h, k, check)?;
            cur = remove_vertical_seams(&cur, cw, h, &seams);
            cw -= seams.len();
        } else {
            // Duplicate distinct paths and refresh costs when paths converge.
            let add = (target - cw).min(cw);
            energy.clear();
            energy.resize(cw * h, 0.0);
            compute_energy(&cur, cw, h, rgba, protect, &mut energy, check)?;
            let seams = plan_vertical_seams(&energy, cw, h, add, check)?;
            cur = insert_vertical_seams(&cur, cw, h, &seams);
            cw += seams.len();
        }
    }
    Ok(cur)
}

/// Energy of the current index map: RGBA forward-gradient magnitude plus a
/// heavy protection penalty. Colors resolve through `cur` into `rgba`.
fn compute_energy(
    cur: &[u32],
    w: usize,
    h: usize,
    rgba: &[u8],
    protect: &[u8],
    out: &mut [f32],
    check: &dyn Fn() -> Result<(), String>,
) -> Result<(), String> {
    let guarded = !protect.is_empty();
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if (i & 0x3FFF) == 0 {
                check()?;
            }
            let xr = if x + 1 < w { x + 1 } else { x };
            let yd = if y + 1 < h { y + 1 } else { y };
            let a = cur[i] as usize * 4;
            let b = cur[y * w + xr] as usize * 4;
            let c = cur[yd * w + x] as usize * 4;
            let mut e = 0i32;
            for k in 0..4 {
                e += (rgba[a + k] as i32 - rgba[b + k] as i32).abs();
                e += (rgba[a + k] as i32 - rgba[c + k] as i32).abs();
            }
            let mut f = e as f32 + 1.0;
            if guarded {
                f += protect[cur[i] as usize] as f32 * PROTECT_PENALTY;
            }
            out[i] = f;
        }
    }
    Ok(())
}

/// Find up to k disjoint minimum-cost paths. If a previous path has
/// taken the only optimal predecessor, skip that endpoint and recompute
/// after the batch. A forced detour could cut through a protected subject.
fn plan_vertical_seams(
    energy: &[f32],
    w: usize,
    h: usize,
    k: usize,
    check: &dyn Fn() -> Result<(), String>,
) -> Result<Vec<Vec<usize>>, String> {
    debug_assert!(k >= 1 && k <= w);
    let mut dp = energy.to_vec();
    let mut prev = vec![0.0f32; w];
    for y in 1..h {
        if (y & 0xFF) == 0 {
            check()?;
        }
        prev.copy_from_slice(&dp[(y - 1) * w..y * w]);
        for x in 0..w {
            let mut m = prev[x];
            if x > 0 {
                m = m.min(prev[x - 1]);
            }
            if x + 1 < w {
                m = m.min(prev[x + 1]);
            }
            dp[y * w + x] = energy[y * w + x] + m;
        }
    }
    let mut used = vec![false; w * h];
    let mut seams = Vec::with_capacity(k);
    let last = (h - 1) * w;
    let mut endpoints: Vec<_> = (0..w).collect();
    endpoints.sort_by(|&a, &b| dp[last + a].total_cmp(&dp[last + b]));
    let mut seam = vec![0usize; h];
    'endpoint: for mut x in endpoints {
        check()?;
        seam[h - 1] = x;
        for y in (0..h - 1).rev() {
            let row = y * w;
            let neighbors = [x, x.saturating_sub(1), (x + 1).min(w - 1)];
            let best = neighbors
                .iter()
                .map(|&i| dp[row + i])
                .fold(f32::INFINITY, f32::min);
            let Some(next) = neighbors
                .into_iter()
                .find(|&i| !used[row + i] && dp[row + i] == best)
            else {
                continue 'endpoint;
            };
            x = next;
            seam[y] = x;
        }
        for (y, &x) in seam.iter().enumerate() {
            used[y * w + x] = true;
        }
        seams.push(seam.clone());
        if seams.len() == k {
            break;
        }
    }
    debug_assert!(!seams.is_empty());
    Ok(seams)
}

fn remove_vertical_seams(cur: &[u32], w: usize, h: usize, seams: &[Vec<usize>]) -> Vec<u32> {
    let mut out = Vec::with_capacity((w - seams.len()) * h);
    let mut drop = vec![false; w];
    for y in 0..h {
        drop.fill(false);
        for s in seams {
            drop[s[y]] = true;
        }
        for x in 0..w {
            if !drop[x] {
                out.push(cur[y * w + x]);
            }
        }
    }
    out
}

fn insert_vertical_seams(cur: &[u32], w: usize, h: usize, seams: &[Vec<usize>]) -> Vec<u32> {
    let mut out = Vec::with_capacity((w + seams.len()) * h);
    let mut dup = vec![false; w];
    for y in 0..h {
        dup.fill(false);
        for s in seams {
            dup[s[y]] = true;
        }
        for x in 0..w {
            out.push(cur[y * w + x]);
            if dup[x] {
                out.push(cur[y * w + x]);
            }
        }
    }
    out
}

fn transpose(idx: &[u32], w: usize, h: usize) -> Vec<u32> {
    let mut out = vec![0u32; w * h];
    for y in 0..h {
        for x in 0..w {
            out[x * h + y] = idx[y * w + x];
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    /// 12x6 fixture: uniform gray background, protected textured subject in
    /// columns 4..8 (checker + max protection).
    fn fixture() -> (Vec<u8>, Vec<u8>, usize, usize) {
        let (w, h) = (12usize, 6usize);
        let mut rgba = vec![0u8; w * h * 4];
        let mut protect = vec![0u8; w * h];
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if (4..8).contains(&x) {
                    let c = if (x + y) % 2 == 0 {
                        [200, 30, 30, 255]
                    } else {
                        [30, 200, 30, 255]
                    };
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&c);
                    protect[i] = 255;
                } else {
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[128, 128, 128, 255]);
                }
            }
        }
        (rgba, protect, w, h)
    }

    fn protected_indices(w: usize, h: usize) -> Vec<u32> {
        let mut v = Vec::new();
        for y in 0..h {
            for x in 4..8 {
                v.push((y * w + x) as u32);
            }
        }
        v
    }

    #[test]
    fn shrink_keeps_protected_subject_width() {
        let (rgba, protect, w, h) = fixture();
        let out = retarget(&|| Ok(()), &rgba, &protect, w, h, 8, h).unwrap();
        assert_eq!(out.len(), 8 * h);
        assert!(out.iter().all(|&i| (i as usize) < w * h));
        // All 4 protected columns (24 pixels) survive; the 4 removed columns
        // all come from the flat background.
        let want = protected_indices(w, h);
        assert_eq!(want.len(), 24);
        for i in &want {
            assert!(out.contains(i), "lost protected pixel {i}");
        }
        assert_eq!(
            out.iter().filter(|i| protect[**i as usize] == 255).count(),
            24
        );
    }

    #[test]
    fn expand_keeps_protected_subject_intact() {
        let (rgba, protect, w, h) = fixture();
        let out = retarget(&|| Ok(()), &rgba, &protect, w, h, 16, h).unwrap();
        assert_eq!(out.len(), 16 * h);
        assert!(out.iter().all(|&i| (i as usize) < w * h));
        // Growth duplicates only cheap background seams: protected pixels
        // appear exactly once each.
        assert_eq!(
            out.iter().filter(|i| protect[**i as usize] == 255).count(),
            24
        );
    }

    #[test]
    fn index_map_valid_on_both_axes_with_odd_sizes() {
        let (rgba, protect, w, h) = fixture();
        for (nw, nh) in [(9, 5), (15, 9), (1, 3), (7, 1)] {
            let out = retarget(&|| Ok(()), &rgba, &protect, w, h, nw, nh).unwrap();
            assert_eq!(out.len(), nw * nh, "size {nw}x{nh}");
            assert!(out.iter().all(|&i| (i as usize) < w * h));
        }
        // Simultaneous shrink on both axes.
        let out = retarget(&|| Ok(()), &rgba, &protect, w, h, 9, 5).unwrap();
        assert_eq!(out.len(), 45);
    }

    #[test]
    fn one_pixel_grows_by_duplication() {
        let rgba = vec![10, 20, 30, 40];
        let out = retarget(&|| Ok(()), &rgba, &[], 1, 1, 3, 2).unwrap();
        assert_eq!(out, vec![0, 0, 0, 0, 0, 0]);
    }

    #[test]
    fn cancellation_aborts() {
        let (rgba, protect, w, h) = fixture();
        assert!(retarget(&|| Err("stop".to_string()), &rgba, &protect, w, h, 8, h).is_err());
        let n = Cell::new(0u32);
        let r = retarget(
            &|| {
                n.set(n.get() + 1);
                if n.get() > 2 {
                    Err("cancelled".to_string())
                } else {
                    Ok(())
                }
            },
            &rgba,
            &protect,
            w,
            h,
            8,
            h,
        );
        assert!(r.is_err());
    }

    #[test]
    fn validation_rejects_bad_sizes() {
        let rgba = vec![0u8; 4 * 4 * 4];
        let ok = &|| Ok(());
        assert!(retarget(ok, &rgba, &[], 0, 4, 4, 4).is_err());
        assert!(retarget(ok, &rgba, &[], 4, 4, 32769, 4).is_err());
        // Pixel caps trigger before any large allocation (empty buffers).
        assert!(retarget(ok, &[], &[], 8192, 5000, 4, 4).is_err());
        assert!(retarget(ok, &[], &[], 4, 4, 8192, 5000).is_err());
        assert!(retarget(ok, &[0u8; 10], &[], 4, 4, 4, 4).is_err());
        assert!(retarget(ok, &rgba, &[0u8; 5], 4, 4, 2, 2).is_err());
        // Empty protection is valid.
        assert!(retarget(ok, &rgba, &[], 4, 4, 2, 2).is_ok());
    }
}
