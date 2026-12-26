// SPDX-License-Identifier: GPL-3.0-or-later
//! Named versions are user-owned XCF files. They do not rotate with recovery checkpoints.
use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Write;

const VERSIONS: &str = "project-versions";
const PROJECT: &str = "Artwork.xcf";

fn dependencies(nodes: &Value, paths: &mut BTreeSet<String>, fonts: &mut BTreeSet<String>) {
    for node in nodes.as_array().into_iter().flatten() {
        for source in [&node["link"]["path"], &node["smartObject"]["linkedFile"]] {
            if let Some(p) = source.as_str().filter(|p| !p.is_empty()) {
                paths.insert(p.to_string());
            }
        }
        let ty = &node["text"];
        for face in std::iter::once(ty).chain(ty["styleRuns"].as_array().into_iter().flatten()) {
            if let Some(f) = face["font"].as_str() {
                fonts.insert(f.to_string());
            }
        }
        dependencies(&node["children"], paths, fonts);
    }
}

fn sanitize_file_part(raw: &str, max: usize, fallback: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if !out.is_empty() && !out.ends_with('_') {
            out.push('_');
        }
        if out.len() >= max {
            break;
        }
    }
    let trimmed = out.trim_matches(['_', '.']).to_owned();
    if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed
    }
}

fn stable_source_id(source: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in source.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn collected_name(index: usize, path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("artwork");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("dat");
    format!(
        "{:03}-{}.{}",
        index + 1,
        sanitize_file_part(stem, 48, "artwork"),
        sanitize_file_part(ext, 10, "dat")
    )
}

fn link_layers(nodes: &Value, ancestors: &mut Vec<String>, out: &mut BTreeMap<String, Vec<Value>>) {
    for node in nodes.as_array().into_iter().flatten() {
        let name = node["name"].as_str().unwrap_or("Untitled").to_string();
        let mut position = ancestors.clone();
        position.push(name.clone());
        let human_path = position.join(" / ");
        let smart = node["smartObject"]["id"].as_str();
        for kind in ["link", "smartObject"] {
            let source = if kind == "link" {
                &node["link"]["path"]
            } else {
                &node["smartObject"]["linkedFile"]
            };
            if let Some(p) = source.as_str().filter(|p| !p.is_empty()) {
                let entry = out.entry(p.to_string()).or_default();
                let mut reference = json!({"layer": name, "path": human_path, "kind": kind});
                if let Some(id) = node["id"].as_str() {
                    reference["layerId"] = json!(id);
                }
                if let Some(id) = smart {
                    reference["smartObject"] = json!(id);
                }
                if !entry.contains(&reference) {
                    entry.push(reference);
                }
            }
        }
        ancestors.push(name);
        link_layers(&node["children"], ancestors, out);
        ancestors.pop();
    }
}

fn local_art(path: &Path) -> bool {
    path.is_absolute()
        && path.extension().and_then(|s| s.to_str()).is_some_and(|s| {
            matches!(
                s.to_ascii_lowercase().as_str(),
                "png" | "webp" | "jpg" | "jpeg" | "tif" | "tiff" | "xcf" | "psd" | "psb"
            )
        })
}

#[tauri::command]
pub(crate) async fn project_assets(paths: Vec<String>) -> Result<Value, String> {
    if paths.len() > 512 {
        return Err("Inspect at most 512 assets at once".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        Value::Array(
            paths
                .iter()
                .map(|path| {
                    let file = Path::new(path);
                    let bytes = local_art(file)
                        .then(|| fs::metadata(file).ok())
                        .flatten()
                        .filter(|m| m.is_file())
                        .map(|m| m.len());
                    json!({"path":path, "bytes":bytes})
                })
                .collect(),
        )
    })
    .await
    .map_err(|e| e.to_string())
}

pub(super) fn versions(root: &Path) -> Result<Value, String> {
    if !root.exists() {
        return Ok(json!([]));
    }
    let mut items = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        if !entry.file_name().to_string_lossy().starts_with("Version-")
            || !entry.file_type().is_ok_and(|v| v.is_dir())
        {
            continue;
        }
        let dir = entry.path();
        let Ok(meta) = fs::symlink_metadata(dir.join("project.json")) else {
            continue;
        };
        if !meta.is_file() || meta.len() > 1_048_576 {
            continue;
        }
        let Ok(raw) = fs::read(dir.join("project.json")) else {
            continue;
        };
        let Ok(m) = serde_json::from_slice::<Value>(&raw) else {
            continue;
        };
        let file = dir.join(PROJECT);
        let Ok(copy) = file.symlink_metadata() else {
            continue;
        };
        if !copy.is_file() || m["format"] != "nc-version-1" || m["label"].as_str().is_none() {
            continue;
        }
        items.push(
            json!({"name": m["name"],"path":file,"source":m["source"],"label":m["label"],
            "created":m["created"],"revision":m["revision"],"bytes":copy.len()}),
        );
    }
    items.sort_by_key(|item| std::cmp::Reverse(item["created"].as_u64().unwrap_or(0)));
    Ok(Value::Array(items))
}

#[tauri::command]
pub(crate) async fn project_versions(app: AppHandle) -> Result<Value, String> {
    let base = resolve_config_dir(&app).join(VERSIONS);
    tauri::async_runtime::spawn_blocking(move || versions(&base))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capture {
    document: String,
    incarnation: u64,
    session: String,
    revision: i64,
    label: String,
    folder: Option<PathBuf>,
    #[serde(default)]
    assets: Vec<String>,
}

pub(super) fn capture(
    host: &Mutex<WorkerHost>,
    config: &Path,
    req: Capture,
) -> Result<Value, String> {
    let is_pack = req.folder.is_some();
    let label = req.label.trim();
    if label.is_empty() || label.chars().count() > 100 || label.chars().any(char::is_control) {
        return Err("Give this copy a name of 1–100 characters.".into());
    }
    let dest = match req.folder {
        Some(p) if p.is_absolute() && p.is_dir() => p,
        Some(_) => return Err("Choose an existing destination folder.".into()),
        None => {
            let root = config.join(VERSIONS);
            fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            root
        }
    };
    let staging = tempfile::Builder::new()
        .prefix(if is_pack { "NeuralChroma-" } else { "Version-" })
        .tempdir_in(dest)
        .map_err(|e| e.to_string())?;
    let project = staging.path().join(PROJECT);
    let mut worker = host.lock().map_err(|_| "Worker unavailable")?;
    // A named copy only needs the header. Avoid serializing the entire
    // layer tree for projects that exceed the interactive snapshot budget.
    let snap = if is_pack {
        fetch_snapshot_locked(
            &mut worker,
            Some(&req.session),
            &req.document,
            req.incarnation,
        )?
    } else {
        let (mut env, _, _) = worker
            .request_bound(
                "document.state",
                Some(&req.session),
                Some(&req.document),
                Some(req.incarnation),
                None,
                json!({}),
            )
            .map_err(host_error)?;
        if env["ok"] != true {
            return Err(worker_step_error(&env));
        }
        env["data"].take()
    };
    if snapshot_revision(&snap)? != req.revision {
        return Err("Artwork changed. Review the current revision and try again.".into());
    }
    if is_pack && snap["oversizedSnapshot"] == true {
        return Err(
            "This document cannot supply a complete asset list. Use Save Copy instead.".into(),
        );
    }
    let mut links = BTreeSet::new();
    let mut fonts = BTreeSet::new();
    if is_pack {
        dependencies(&snap["layers"], &mut links, &mut fonts);
    }
    let chosen: BTreeSet<String> = req.assets.into_iter().collect();
    if !chosen.is_subset(&links) {
        return Err("A selected link has changed. Review the links again.".into());
    }
    let (resp, _, _) = worker
        .request_bound(
            "document.saveCopy",
            Some(&req.session),
            Some(&req.document),
            Some(req.incarnation),
            Some(req.revision),
            json!({"destPath":project,"compact":true,"expectedRevision":req.revision}),
        )
        .map_err(host_error)?;
    if resp["ok"] != true {
        return Err(worker_step_error(&resp));
    }
    drop(worker);
    let mut files = vec![];
    if !chosen.is_empty() {
        fs::create_dir(staging.path().join("Links")).map_err(|e| e.to_string())?;
    }
    let mut layer_refs: BTreeMap<String, Vec<Value>> = BTreeMap::new();
    if is_pack {
        link_layers(&snap["layers"], &mut Vec::new(), &mut layer_refs);
    }
    for (i, source) in links.iter().enumerate() {
        let path = Path::new(source);
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("Invalid link name")?;
        let copied = if chosen.contains(source) {
            if !local_art(path) || !path.symlink_metadata().is_ok_and(|m| m.is_file()) {
                return Err(format!(
                    "Choose a regular local artwork file or deselect {name}."
                ));
            }
            let rel = format!("Links/{}", collected_name(i, path));
            let mut input = fs::File::open(path).map_err(|e| format!("{name}: {e}"))?;
            let mut output =
                fs::File::create_new(staging.path().join(&rel)).map_err(|e| e.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
            output.sync_all().map_err(|e| e.to_string())?;
            Some(rel)
        } else {
            None
        };
        files.push(json!({
            "file": name,
            "id": stable_source_id(source),
            "copy": copied,
            "layers": layer_refs.get(source).cloned().unwrap_or_default(),
        }));
    }
    let created = recovery::now_ms();
    let metadata = json!({"format":if is_pack {"nc-package-1"} else {"nc-version-1"},
        "name":snap["name"],"label":label,"created":created,"revision":req.revision,
        "source":if is_pack {Value::Null} else {snap["path"].clone()},
        "links":files,"fonts":fonts});
    if is_pack {
        let mut guide=String::from("Open Artwork.xcf in NeuralChroma. Keep Links next to it.\nThe XCF retains the original references. In File > Asset Library & Project Package, use Relink to choose a collected file when changing computers.\n\nLinked artwork\n");
        for f in &files {
            guide += &format!(
                "{} [{}] → {}\n",
                f["file"],
                f["id"].as_str().unwrap_or("?"),
                f["copy"].as_str().unwrap_or("Not collected")
            );
            for layer in f["layers"].as_array().into_iter().flatten() {
                guide += &format!(
                    "  - {} ({}) [{}]",
                    layer["layer"].as_str().unwrap_or("Untitled"),
                    layer["path"].as_str().unwrap_or(""),
                    layer["kind"].as_str().unwrap_or("link")
                );
                if let Some(smart) = layer["smartObject"].as_str() {
                    guide += &format!(" Smart Object {smart}");
                }
                guide.push('\n');
            }
        }
        guide += "\nInstall these typefaces separately if needed\n";
        for f in &fonts {
            guide += f;
            guide.push('\n');
        }
        fs::write(staging.path().join("Read me.txt"), guide).map_err(|e| e.to_string())?;
    }
    let mut manifest =
        fs::File::create_new(staging.path().join("project.json")).map_err(|e| e.to_string())?;
    manifest
        .write_all(&serde_json::to_vec_pretty(&metadata).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    manifest.sync_all().map_err(|e| e.to_string())?;
    let root = staging.keep();
    Ok(json!({"folder":root,"path":project,"collected":chosen.len(),"fonts":fonts.len()}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_basenames_stay_distinct_and_readable() {
        let first = Path::new("/a/logo.png");
        let second = Path::new("/b/logo.png");
        let a = collected_name(0, first);
        let b = collected_name(1, second);
        assert_ne!(a, b);
        for name in [&a, &b] {
            assert!(name.contains("logo"), "{name}");
            assert!(name.ends_with(".png"), "{name}");
        }
        assert!(a.starts_with("001-"));
        assert!(b.starts_with("002-"));
        assert_ne!(
            stable_source_id("/a/logo.png"),
            stable_source_id("/b/logo.png")
        );
    }

    #[test]
    fn duplicate_sources_share_identity_and_list_shared_layers() {
        let layers = json!([
            {"name": "Hero", "id": "l1", "link": {"path": "/a/tex.png"},
             "smartObject": {"linkedFile": "/a/tex.png", "id": "so-7"}},
            {"name": "Group", "children": [
                {"name": "Hero copy", "id": "l2", "link": {"path": "/a/tex.png"},
                 "smartObject": {"linkedFile": "", "id": "so-7"}},
            ]},
        ]);
        let mut refs = BTreeMap::new();
        link_layers(&layers, &mut Vec::new(), &mut refs);
        assert_eq!(refs.len(), 1);
        let entry = refs["/a/tex.png"].clone();
        assert_eq!(entry.len(), 3);
        assert!(entry.iter().any(|r| r["path"] == "Group / Hero copy"));
        assert!(entry.iter().all(|r| r["smartObject"] == "so-7"));
        assert_eq!(entry[2]["layerId"], "l2");
    }
}

#[tauri::command]
pub(crate) async fn project_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    request: Capture,
) -> Result<Value, String> {
    let config = resolve_config_dir(&app);
    let handles = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&handles.uncertain_docs, "project_capture")
            .map_err(host_error)?;
        op.check_active()?;
        capture(&handles.worker, &config, request)
    })
    .await
    .map_err(|e| e.to_string())?
}
