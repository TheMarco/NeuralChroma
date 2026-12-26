// SPDX-License-Identifier: GPL-3.0-or-later
use super::{
    host_error, retarget, vision, worker_step_error, AppHandle, AppState, LayerExport,
    TempFileGuard,
};
use serde_json::{json, Value};
use std::io::{BufWriter, Write};
use tauri::State;

// Read the selection or a saved alpha plane at the captured revision. The
// portions of an oversized/offset layer outside the canvas are unprotected.
fn read_mask(src: &LayerExport<'_>, channel: &str) -> Result<Vec<u8>, String> {
    let mut coverage = vec![0; src.width * src.height];
    let right = (src.x + src.width as i32).min(src.canvas_width as i32);
    let bottom = (src.y + src.height as i32).min(src.canvas_height as i32);
    for y in (src.y.max(0)..bottom).step_by(1024) {
        for x in (src.x.max(0)..right).step_by(1024) {
            src.operation.check_active()?;
            let w = (right - x).min(1024) as usize;
            let h = (bottom - y).min(1024) as usize;
            let (env, bytes, _) = src
                .worker
                .lock()
                .map_err(|_| "Worker lock poisoned")?
                .request_bound(
                    "projection.readRect",
                    Some(&src.session),
                    Some(src.document),
                    Some(src.incarnation),
                    Some(src.revision),
                    json!({
                        "x":x,"y":y,"width":w,"height":h,
                        "maskView":{"channelId":channel,"grayscale":true,"opacity":1.0}
                    }),
                )
                .map_err(host_error)?;
            if env["ok"] != true {
                return Err(worker_step_error(&env));
            }
            if bytes.len() != w * h * 4 {
                return Err("Incomplete selection tile".into());
            }
            for (j, row) in bytes.chunks_exact(4 * w).enumerate() {
                let offset = ((y - src.y) as usize + j) * src.width + (x - src.x) as usize;
                for (dst, pixel) in coverage[offset..offset + w]
                    .iter_mut()
                    .zip(row.chunks_exact(4))
                {
                    *dst = pixel[0];
                }
            }
        }
    }
    if coverage.iter().all(|&a| a == 0) {
        return Err("The selected area is empty on this layer".into());
    }
    Ok(coverage)
}

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum RetargetEdit {
    Move {
        dx: i32,
        dy: i32,
    },
    Scale {
        width: usize,
        height: usize,
        protection: String,
        #[serde(rename = "resizeCanvas")]
        resize_canvas: bool,
    },
}

pub(super) fn prepare(
    src: &LayerExport<'_>,
    layer_id: &str,
    raw: &std::path::Path,
    out: &std::path::Path,
    edit: RetargetEdit,
) -> Result<Value, String> {
    let (w, h) = (src.width, src.height);
    if w > 32768 || h > 32768 || w * h > 32 * 1024 * 1024 {
        return Err("Use a layer up to 32 megapixels and 32,768 px per side".into());
    }
    let mut rgba = std::fs::read(raw).map_err(|e| e.to_string())?;
    if rgba.len() != w * h * 4 {
        return Err("Incomplete layer export".into());
    }
    let check = || src.operation.check_active();
    let args = match edit {
        RetargetEdit::Move { dx, dy } => {
            if dx == 0 && dy == 0 {
                return Err("Drag the selection to a new location".into());
            }
            let mask: Vec<bool> = read_mask(src, "selection")?
                .into_iter()
                .map(|v| v > 0)
                .collect();
            if mask.iter().all(|&v| v) {
                return Err("Leave background around the selection for the repair".into());
            }
            vision::patchmatch_inpaint_rgba(&check, &mut rgba, &mask, w, h)?;
            std::fs::write(out, rgba).map_err(|e| e.to_string())?;
            json!({"layerId":layer_id,"kind":"move","path":out,"width":w,"height":h,"dx":dx,"dy":dy})
        }
        RetargetEdit::Scale {
            width: nw,
            height: nh,
            protection,
            resize_canvas,
        } => {
            if (nw, nh) == (w, h) {
                return Err("Change the width or height to scale".into());
            }
            let protect = match protection.as_str() {
                "none" => Vec::new(),
                channel => read_mask(src, channel)?,
            };
            let map = retarget::retarget(&check, &rgba, &protect, w, h, nw, nh)?;
            let mut file = BufWriter::new(std::fs::File::create(out).map_err(|e| e.to_string())?);
            for row in map.chunks(nw) {
                check()?;
                for i in row {
                    file.write_all(&i.to_le_bytes())
                        .map_err(|e| e.to_string())?;
                }
            }
            file.flush().map_err(|e| e.to_string())?;
            json!({"layerId":layer_id,"kind":"scale","path":out,"width":nw,"height":nh,
                    "resizeCanvas":resize_canvas})
        }
    };
    check()?;
    Ok(args)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(super) async fn local_retarget(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    revision: i64,
    layer_id: String,
    edit: RetargetEdit,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let mut temps = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let raw = temps.path(&dir, "nc-retouch-src", "rgba");
        let out = temps.path(&dir, "nc-retouch-out", "bin");
        let src = LayerExport::capture(
            &state.worker,
            &expected_session,
            &document,
            incarnation,
            Some(revision),
            &layer_id,
            &raw,
            true,
        )?;
        let args = prepare(&src, &layer_id, &raw, &out, edit)?;
        src.commit(&app, "layer.applyRetarget", args)
    })
    .await
    .map_err(|e| e.to_string())?
}
