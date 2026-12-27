// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use std::io::Write;

pub(super) fn artboard_jpeg_image(pixels: image::RgbaImage) -> image::DynamicImage {
    // The regular JPEG exporter uses a white matte. Dropping the alpha byte
    // instead makes transparent areas black and leaves dark halos around type.
    let rgb = image::RgbImage::from_fn(pixels.width(), pixels.height(), |x, y| {
        let [r, g, b, a] = pixels.get_pixel(x, y).0;
        let alpha = u32::from(a);
        image::Rgb(
            [r, g, b].map(|v| ((u32::from(v) * alpha + 255 * (255 - alpha) + 127) / 255) as u8),
        )
    });
    image::DynamicImage::ImageRgb8(rgb)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artboard_jpeg_mattes_transparent_and_soft_edges_on_white() {
        let rgba = image::RgbaImage::from_fn(48, 16, |x, _| {
            image::Rgba([0, 0, 0, [0, 128, 255][x as usize / 16]])
        });
        let mut encoded = std::io::Cursor::new(Vec::new());
        artboard_jpeg_image(rgba)
            .write_to(&mut encoded, image::ImageFormat::Jpeg)
            .unwrap();
        let jpeg = image::load_from_memory(encoded.get_ref())
            .unwrap()
            .into_rgb8();
        for (x, expected) in [(8, 255), (24, 127), (40, 0)] {
            assert!(jpeg
                .get_pixel(x, 8)
                .0
                .iter()
                .all(|v| v.abs_diff(expected) <= 2));
        }
    }
}

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Region {
    name: String,
    format: String,
    quality: u8,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    layer_id: Option<String>,
}

fn encode(source: &PsdSource<'_>, dir: &Path, r: &Region) -> Result<Vec<u8>, String> {
    let mut temp = TempFileGuard::default();
    let path = temp.path(dir, "web", &r.format);
    let (env, _, _) = source.read(
        "document.exportRegion",
        json!({
            "destPath":path,"format":r.format,"quality":r.quality,"layerId":r.layer_id,
            "x":r.x,"y":r.y,"width":r.width,"height":r.height
        }),
    )?;
    if env["ok"] != true {
        return Err(env["error"]["message"]
            .as_str()
            .unwrap_or("Could not render region")
            .into());
    }
    std::fs::read(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn web_regions(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    base_revision: i64,
    dest_dir: Option<String>,
    mut regions: Vec<Region>,
) -> Result<Vec<Value>, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move||{
        let op=worker::Operation::begin(&state.uncertain_docs,"web_regions").map_err(host_error)?;
        let source=PsdSource { worker:&state.worker,document:&document,incarnation,session:&expected_session,revision:base_revision };
        let dir=resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
        if regions.is_empty() || regions.len()>64 {return Err("Choose between one and 64 slices.".into());}
        let mut results=Vec::new();
        if let Some(dest)=dest_dir {
            let dest=Path::new(&dest);
            if !dest.is_absolute() || !dest.is_dir(){return Err("Select a folder for export.".into());}
            let mut stage=ExportStage::batch(dest);
            let mut used=std::collections::HashSet::new();
            for r in regions {
                op.check_active()?;
                let ext=match r.format.as_str(){"jpeg"=>"jpg","webp"=>"webp","png"=>"png",_=>return Err("Unsupported image format".into())};
                let safe:String=r.name.chars().take(55).map(|c|if c.is_alphanumeric()||c=='-'{c}else{'_'}).collect();
                let name=match safe.trim_matches('_'){""=>"Slice",s=>s};
                let data=encode(&source,&dir,&r)?;
                let mut output=stage(ext)?;
                output.create_file()?.write_all(&data).map_err(|e|e.to_string())?;
                let path=publish_numbered(&op,&output,artboard_candidates(dest,name,ext,&used))?;
                used.insert(path.file_name().unwrap().to_string_lossy().to_lowercase());
                results.push(json!(path));
            }
        }else{
            let r=&mut regions[0];
            if r.width as u64*r.height as u64>4_000_000{return Err("Compare slices up to 4 megapixels.".into());}
            for fmt in ["png","jpeg","webp"]{
                op.check_active()?;
                r.format=fmt.into();
                let bytes=encode(&source,&dir,r)?;
                results.push(json!({"format":fmt,"bytes":bytes.len(),"url":format!("data:image/{fmt};base64,{}",vision::encode_base64(&bytes))}));
            }
        }
        Ok(results)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub(crate) async fn photoshop_handoff(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    dest_dir: String,
    large: bool,
    bit_depth: u32,
) -> Result<String, String> {
    if !matches!(bit_depth, 8 | 16 | 32) {
        return Err("Choose 8, 16 or 32 bits per channel.".into());
    }
    if !cfg!(target_os = "macos") {
        return Err("Use Export PSD and open the copy in Photoshop on this platform.".into());
    }
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "photoshop_handoff")
            .map_err(host_error)?;
        let dest = Path::new(&dest_dir);
        if !dest.is_absolute() || !dest.is_dir() {
            return Err("Select a folder for the copy.".into());
        }
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let work = tempfile::tempdir_in(dir).map_err(|e| e.to_string())?;
        let ext = if large { "psb" } else { "psd" };
        let file = work.path().join(format!("Exchange.{ext}"));
        export_document_psd_internal(
            &state.worker,
            &document,
            incarnation,
            &expected_session,
            &file,
            large,
            Some(bit_depth),
            work.path(),
            "exchange",
        )?;
        let mut out = ExportStage::new(dest, ext)?;
        std::io::copy(
            &mut std::fs::File::open(&file).map_err(|e| e.to_string())?,
            out.create_file()?,
        )
        .map_err(|e| e.to_string())?;
        let path = publish_numbered(
            &op,
            &out,
            artboard_candidates(dest, "NeuralChroma Exchange", ext, &Default::default()),
        )?;
        let status = std::process::Command::new("/usr/bin/open")
            .args(["-b", "com.adobe.Photoshop"])
            .arg(&path)
            .status();
        if !status.is_ok_and(|s| s.success()) {
            return Err(format!(
                "Saved {}. Open this copy manually in Photoshop.",
                path.display()
            ));
        }
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}
