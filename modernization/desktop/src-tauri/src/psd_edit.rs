// SPDX-License-Identifier: GPL-3.0-or-later
//! Connect editable layer records to their stored pixels. Never resolve a path
//! from a Photoshop descriptor. An embedded source gets a fresh staging name.
use super::{formats, psd_adjust, psd_effects, psd_placed, psd_type, PsdExportLayer, PsdSource};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
};

const SOURCE_LIMIT: usize = 32 * 1024 * 1024;
const PACK_LIMIT: usize = 128 * 1024 * 1024;
type LayerTags = Vec<([u8; 4], Vec<u8>)>;

#[derive(Default)]
pub(crate) struct EditBlocks {
    pub display_info: Vec<u8>,
    pub alphas: Vec<(String, Vec<u8>)>, // PSD composite order, big-endian coverage
    pub tags: HashMap<usize, LayerTags>,
    pub links: Vec<u8>,
    pub ranges: HashMap<usize, [u8; 32]>,
}

fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    let s = format!("{:032x}", u128::from_be_bytes(bytes));
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &s[..8],
        &s[8..12],
        &s[12..16],
        &s[16..20],
        &s[20..]
    ))
}

fn contents(
    source: &PsdSource<'_>,
    node: &Value,
    work: &Path,
    depth: usize,
) -> Result<Vec<u8>, String> {
    let native = node["smartObject"]["format"] == "xcf";
    let command = if native {
        "document.openSmart"
    } else {
        "smart.bytes"
    };
    let (env, bytes, _) = source.read(command, json!({"layerId":node["id"]}))?;
    if env["ok"] != true {
        return Err(super::worker_step_error(&env));
    }
    if !native {
        return Ok(bytes);
    }
    let id = env["data"]["document"]
        .as_str()
        .ok_or("Missing Smart Object document")?;
    let inc = env["data"]["incarnation"]
        .as_u64()
        .ok_or("Missing embedded document incarnation")?;
    // The child is temporary. Close it on export failures and cancellation too.
    let result = (|| {
        let job = tempfile::tempdir_in(work).map_err(|e| e.to_string())?;
        let dest = job.path().join("contents.psd");
        let stem = super::unique_work_stem("embedded");
        super::export_psd_at_depth(
            source.worker,
            id,
            inc,
            source.session,
            &dest,
            false,
            None,
            job.path(),
            &stem,
            depth + 1,
        )?;
        if fs::metadata(&dest).map_err(|e| e.to_string())?.len() > SOURCE_LIMIT as u64 {
            return Err(
                "Embedded PSD exceeds 32 MiB. Keep the XCF master or use a smaller source.".into(),
            );
        }
        fs::read(&dest).map_err(|e| e.to_string())
    })();
    let closed = source
        .worker
        .lock()
        .map_err(|_| "Worker lock poisoned")?
        .close_temporary(source.session, id, inc)
        .map_err(super::host_error)?;
    if closed["ok"] != true {
        return Err(super::worker_step_error(&closed));
    }
    result
}

// Match the writer's bottom-up order, including both records per folder.
fn flatten<'a>(nodes: &'a [Value], flat: &mut Vec<Option<&'a Value>>) {
    for node in nodes.iter().rev() {
        if node["styleCompanion"] == true {
            continue;
        }
        if node["kind"] == "group" {
            flat.push(None);
            if let Some(children) = node["children"].as_array() {
                flatten(children, flat);
            }
            flat.push(Some(node));
        } else {
            flat.push(Some(node));
        }
    }
}

pub(crate) fn export_blocks(
    source: &PsdSource<'_>,
    nodes: &[Value],
    layers: &[PsdExportLayer],
    work: &Path,
    depth: usize,
    canvas: (u32, u32),
) -> Result<EditBlocks, String> {
    let mut edits = EditBlocks::default();
    let mut flat = Vec::new();
    flatten(nodes, &mut flat);
    if flat.len() != layers.len() {
        return Err("PSD layer record order changed during export".into());
    }
    let mut seen = HashMap::new();
    for (idx, (item, layer)) in flat.into_iter().zip(layers).enumerate() {
        let Some(node) = item else { continue };
        let (x, y, w, h) = (layer.x, layer.y, layer.width, layer.height);
        let tags = edits.tags.entry(idx).or_default();
        if let Some(id) = node["vectorPathId"].as_str() {
            let (result, _, _) = source.read("path.geometry", json!({"pathId":id}))?;
            if result["ok"] == true && result["data"]["closed"] == true {
                if let Some(mut data) = super::psd_paths::encode(
                    &result["data"]["points"],
                    canvas,
                    node["maskApplied"] == false,
                ) {
                    let mut complete = true;
                    for part in node["vectorParts"].as_array().into_iter().flatten() {
                        let Some(key) = part["pathId"].as_str() else {
                            complete = false;
                            break;
                        };
                        let (shape, _, _) = source.read("path.geometry", json!({"pathId":key}))?;
                        let Some(mut bytes) =
                            super::psd_paths::encode(&shape["data"]["points"], canvas, false)
                        else {
                            complete = false;
                            break;
                        };
                        let code = match part["op"].as_str() {
                            Some("add") => 1,
                            Some("subtract") => 2,
                            Some("intersect") => 3,
                            _ => {
                                complete = false;
                                break;
                            }
                        };
                        // Each following closed subpath starts with its own operation record.
                        bytes[65] = code;
                        data.extend_from_slice(&bytes[60..]);
                    }
                    if complete {
                        tags.push((*b"vmsk", data));
                    }
                }
            }
        }
        if node["fillSource"]["kind"] == "solid" {
            if let Some(hex) = node["fillSource"]["color"].as_str() {
                tags.push((*b"SoCo", psd_effects::solid_fill(hex)));
            }
        }
        if node["fillSource"]["kind"] == "gradient" {
            tags.push((*b"GdFl", psd_effects::gradient_fill(&node["fillSource"])));
        }
        if let Some(board) = psd_effects::artboard(&node["artboard"]) {
            tags.push((*b"artb", board));
        }
        let style = &node["styles"];
        if let Some(data) = psd_effects::styles(style) {
            tags.push((*b"lfx2", data));
        }
        if let Some(ranges) = psd_effects::blend_ranges(style) {
            edits.ranges.insert(idx, ranges);
        }
        let filters = node["filters"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if let Some(kind) = node["adjustment"]["kind"].as_str() {
            let props = if matches!(kind, "gradient-map" | "channel-mixer" | "selective-color") {
                &node["adjustment"]
            } else {
                filters
                    .iter()
                    .find(|f| f["operation"] == node["adjustment"]["operation"])
                    .map(|f| &f["properties"])
                    .unwrap_or(&Value::Null)
            };
            if let Some(record) = psd_adjust::encode(kind, props) {
                tags.push(record);
            }
            continue;
        }
        let has_mask = node["hasFilterMask"] == true;
        let smart_filters = psd_effects::filters(filters, has_mask);
        let instance = new_id()?;
        if smart_filters.is_some() && has_mask {
            let (env, pixels, _) =
                source.read("filter.maskBytes", json!({"layerId":node["id"]}))?;
            if env["ok"] != true || pixels.len() != w as usize * h as usize {
                return Err("Could not read Smart Filter mask".into());
            }
            tags.push((
                *b"FEid",
                psd_effects::mask_record(&instance, x, y, w, h, &pixels),
            ));
            tags.push((*b"FMsk", vec![0, 0, 255, 255, 0, 0, 0, 0, 0, 0, 0, 50]));
        }
        if let Some(meta) = node.get("smartObject") {
            if depth >= 6 {
                return Err(
                    "Smart Object nesting exceeds six levels. Keep the layered XCF master.".into(),
                );
            }
            let id = meta["id"]
                .as_str()
                .filter(|s| s.len() == 36 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
                .ok_or("Invalid embedded source ID")?;
            let version = meta["version"].as_str().ok_or("Missing source version")?;
            if let Some(previous) = seen.insert(id, version) {
                if previous != version {
                    return Err(
                        "Conflicting shared Smart Object sources. Make an independent copy first."
                            .into(),
                    );
                }
            } else {
                let data = contents(source, node, work, depth)?;
                if data.len() > SOURCE_LIMIT || edits.links.len() + data.len() > PACK_LIMIT {
                    return Err("Embedded PSD sources exceed the export budget. Keep the layered XCF master.".into());
                }
                let ext = match meta["format"].as_str() {
                    Some("psb") => "psb",
                    Some("png") => "png",
                    Some("jpg") => "jpg",
                    _ => "psd",
                };
                psd_placed::append_embedded(
                    &mut edits.links,
                    id,
                    &format!("{}.{ext}", layer.name),
                    &data,
                )?;
            }
            let sw = meta["sourceWidth"].as_u64().unwrap_or(w as u64) as u32;
            let sh = meta["sourceHeight"].as_u64().unwrap_or(h as u64) as u32;
            tags.extend(psd_placed::placement(
                id,
                &instance,
                x,
                y,
                w,
                h,
                sw,
                sh,
                meta.get("quad"),
                smart_filters.as_deref(),
            ));
        } else if smart_filters.is_some() {
            // Photoshop requires a placed source for editable filters. Retain the original
            // native-depth pixels as the embedded file and apply the stack to the instance.
            use image::ImageEncoder;
            let id = new_id()?;
            let mut data = Vec::new();
            let hdr = layer.rgba16.is_none() && layer.rgba.len() == w as usize * h as usize * 16;
            if hdr {
                let tmp = tempfile::tempdir_in(work).map_err(|e| e.to_string())?;
                let path = tmp.path().join("source.psd");
                let mut pixels = layer.clone();
                pixels.x = 0;
                pixels.y = 0;
                pixels.opacity = 1.;
                pixels.mode = "normal".into();
                pixels.visible = true;
                pixels.mask = None;
                pixels.clipped = false;
                formats::write_psd_or_psb_multilayer(
                    &path,
                    w,
                    h,
                    formats::PsdWriteOptions {
                        bit_depth: 32,
                        is_psb: false,
                        dpi_x: 72.,
                        dpi_y: 72.,
                    },
                    &[pixels],
                    &layer.rgba,
                    None,
                )?;
                data = fs::read(path).map_err(|e| e.to_string())?;
            } else {
                let encoder = image::codecs::png::PngEncoder::new(&mut data);
                if let Some(buf) = &layer.rgba16 {
                    let bytes: Vec<_> = buf.iter().flat_map(|v| v.to_ne_bytes()).collect();
                    encoder.write_image(&bytes, w, h, image::ExtendedColorType::Rgba16)
                } else {
                    encoder.write_image(&layer.rgba, w, h, image::ExtendedColorType::Rgba8)
                }
                .map_err(|e| e.to_string())?;
            }
            if data.len() > SOURCE_LIMIT || edits.links.len() + data.len() > PACK_LIMIT {
                return Err(
                    "Smart Filter source exceeds the embedded file limit. Keep the layered XCF."
                        .into(),
                );
            }
            psd_placed::append_embedded(
                &mut edits.links,
                &id,
                &format!("{}.{}", layer.name, if hdr { "psd" } else { "png" }),
                &data,
            )?;
            tags.extend(psd_placed::placement(
                &id,
                &instance,
                x,
                y,
                w,
                h,
                w,
                h,
                None,
                smart_filters.as_deref(),
            ));
        } else if let Some(text) = node.get("text") {
            if let Some(payload) = psd_type::encode(text, x, y, w, h) {
                tags.push((*b"TySh", payload));
            }
        }
    }
    Ok(edits)
}

#[derive(Default)]
pub(crate) struct ImportBlocks {
    pub artboards: HashMap<usize, Value>,
    pub vectors: HashMap<usize, Value>,
    pub fills: HashMap<usize, Value>,
    pub text: HashMap<usize, Value>,
    pub styles: HashMap<usize, Value>,
    pub adjustments: HashMap<usize, Value>,
    pub filters: HashMap<usize, Vec<Value>>,
    pub masks: HashMap<usize, (i32, i32, u32, u32, Vec<u8>)>,
    mask_bytes: usize,
    skipped: bool,
    pub objects: HashMap<usize, Value>,
    pub corners: HashMap<usize, [f64; 8]>,
    ids: HashMap<usize, String>,
    placed: HashSet<usize>,
    type_count: usize,
}

fn image_info(bytes: &[u8]) -> Option<(&'static str, u32, u32)> {
    if bytes.starts_with(b"8BPS") {
        let ext = match bytes.get(4..6)? {
            [0, 1] => "psd",
            [0, 2] => "psb",
            _ => return None,
        };
        let w = u32::from_be_bytes(bytes.get(18..22)?.try_into().ok()?);
        let h = u32::from_be_bytes(bytes.get(14..18)?.try_into().ok()?);
        Some((ext, w, h))
    } else {
        let ext = match image::guess_format(bytes).ok()? {
            image::ImageFormat::Png => "png",
            image::ImageFormat::Jpeg => "jpg",
            _ => return None,
        };
        let (w, h) = image::ImageReader::new(std::io::Cursor::new(bytes))
            .with_guessed_format()
            .ok()?
            .into_dimensions()
            .ok()?;
        Some((ext, w, h))
    }
}

impl ImportBlocks {
    pub fn ranges(&mut self, idx: usize, data: &[u8]) {
        if let Some(ranges) = psd_effects::parse_blend_ranges(data) {
            self.styles.entry(idx).or_insert_with(|| json!({}))["blendIf"] = ranges;
        }
    }
    pub fn read_layer(
        &mut self,
        idx: usize,
        key: &[u8],
        data: &[u8],
        psb: bool,
        canvas: (u32, u32),
    ) -> bool {
        if matches!(key, b"vmsk" | b"vsms") {
            if let Some(path) = super::psd_paths::decode(data, canvas) {
                self.vectors.insert(idx, path);
                return true;
            }
        }
        if matches!(key, b"artb" | b"artd") && data.len() <= 65536 {
            if let Some(board) = psd_effects::parse_artboard(data, canvas) {
                self.artboards.insert(idx, board);
                return true;
            }
        }
        if key == b"GdFl" && data.len() <= 65536 {
            if let Some(fill) = psd_effects::parse_gradient_fill(data) {
                self.fills.insert(idx, fill);
                return true;
            }
        }
        if key == b"SoCo" && data.len() <= 65536 {
            if let Some(fill) = psd_effects::parse_solid_fill(data) {
                self.fills.insert(idx, fill);
                return true;
            }
        }
        if key == b"lfx2" {
            if let Some(style) = psd_effects::parse_styles(data) {
                let entry = self.styles.entry(idx).or_insert_with(|| json!({}));
                if let (Some(target), Value::Object(fields)) = (entry.as_object_mut(), style) {
                    target.extend(fields);
                }
                return true;
            }
        }
        if matches!(key, b"FEid" | b"FXid" | b"FELS") {
            if self.mask_bytes < PACK_LIMIT {
                if let Some(mask) = psd_effects::parse_mask(data, psb) {
                    self.mask_bytes += mask.4.len();
                    if self.mask_bytes <= PACK_LIMIT {
                        self.masks.insert(idx, mask);
                        return true;
                    }
                }
            }
            self.skipped = true;
        }
        if matches!(key, b"SoLd" | b"SoLE") {
            if let Some(points) = psd_placed::corners(data) {
                self.corners.insert(idx, points);
            }
            if let Some(filters) = psd_effects::parse_filters(data) {
                self.filters.insert(idx, filters);
            }
        }
        if data.len() <= 2 * 1024 * 1024 {
            if let Some(adj) = psd_adjust::decode(key, data) {
                self.adjustments.insert(idx, adj);
                return true;
            }
        }
        if key == b"TySh" {
            self.type_count += 1;
            if data.len() <= 2 * 1024 * 1024 {
                if let Some(text) = psd_type::decode(data) {
                    self.text.insert(idx, text);
                }
            }
        } else if matches!(key, b"PlLd" | b"plLd" | b"SoLd" | b"SoLE") {
            self.placed.insert(idx);
            if let Some(id) = psd_placed::placement_id(key, data) {
                self.ids.entry(idx).or_insert(id);
            }
        }
        false
    }

    pub fn resolve(
        &mut self,
        lm: &[u8],
        psb: bool,
        dir: &Path,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        if self.skipped {
            warnings.push("Some Smart Filter masks could not be restored.".into());
        }
        if !self.filters.is_empty() || !self.adjustments.is_empty() || !self.styles.is_empty() {
            warnings.push("Check editable adjustments, effects and Smart Filters. Rendering and parameter ranges can differ between editors.".into());
        }
        if self.type_count > self.text.len() {
            warnings.push(
                "Some type layers use unsupported formatting. Their stored pixels were used."
                    .into(),
            );
        }
        if !self.text.is_empty() {
            warnings.push("Editable type was reconstructed. Check font availability, line breaks and spacing.".into());
        }
        if self.placed.is_empty() {
            return Ok(());
        }
        let mut pos = 0;
        let mut files = HashMap::new();
        let mut total = 0usize;
        let len = formats::read_len_ver(lm, &mut pos, psb)?;
        pos = pos.saturating_add(len);
        if lm.len().saturating_sub(pos) >= 4 {
            let mask = formats::read_u32_be(lm, &mut pos)? as usize;
            pos = pos.saturating_add(mask);
        }
        while lm.len().saturating_sub(pos) >= 12 && matches!(&lm[pos..pos + 4], b"8BIM" | b"8B64") {
            let key = &lm[pos + 4..pos + 8];
            pos += 8;
            let Ok(len) =
                formats::read_len_ver(lm, &mut pos, psb && formats::is_psb_long_block(key))
            else {
                break;
            };
            if len > lm.len() - pos {
                break;
            }
            if matches!(key, b"lnk2" | b"lnkD" | b"lnk3") {
                for (id, bytes) in psd_placed::embedded_files(&lm[pos..pos + len]) {
                    if bytes.len() > SOURCE_LIMIT
                        || total + bytes.len() > PACK_LIMIT
                        || files.len() >= 1024
                    {
                        continue;
                    }
                    if let Some((ext, w, h)) = image_info(bytes) {
                        if w == 0 || h == 0 || w > 300000 || h > 300000 {
                            continue;
                        }
                        total += bytes.len();
                        files.insert(id, (bytes, ext, w, h));
                    }
                }
            }
            pos += (len + 3) & !3;
        }
        let mut staged = HashMap::<String, Value>::new();
        let mut copies = 0usize;
        for (index, id) in &self.ids {
            let Some(&(bytes, ext, width, height)) = files.get(id) else {
                continue;
            };
            if copies + bytes.len() > PACK_LIMIT {
                continue;
            }
            copies += bytes.len();
            if !staged.contains_key(id) {
                let object_id = new_id()?;
                let path = dir.join(format!("source-{object_id}.{ext}"));
                fs::write(&path, bytes).map_err(|e| e.to_string())?;
                staged.insert(
                    id.clone(),
                    json!({"objectId":object_id,"version":new_id()?,
                    "sourceWidth":width,"sourceHeight":height,"format":ext,"path":path}),
                );
            }
            self.objects.insert(*index, staged[id].clone());
        }
        if self.placed.len() > self.objects.len() {
            warnings.push("Some placed files are external, unsupported or over the import limit. Only cached pixels are available.".into());
        }
        if !self.objects.is_empty() {
            warnings.push("Embedded artwork is editable. Check rotations, perspective and warps before updating contents.".into());
        }
        Ok(())
    }
}
