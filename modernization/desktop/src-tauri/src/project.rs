// SPDX-License-Identifier: GPL-3.0-or-later
//! Named versions are user-owned XCF files. They do not rotate with recovery checkpoints.
use super::*;
use std::collections::BTreeSet;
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
            let ext = path.extension().unwrap().to_string_lossy();
            let rel = format!("Links/{:03}-Artwork.{ext}", i + 1);
            let mut input = fs::File::open(path).map_err(|e| format!("{name}: {e}"))?;
            let mut output =
                fs::File::create_new(staging.path().join(&rel)).map_err(|e| e.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
            output.sync_all().map_err(|e| e.to_string())?;
            Some(rel)
        } else {
            None
        };
        files.push(json!({"file":name, "copy":copied}));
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
                "{} → {}\n",
                f["file"],
                f["copy"].as_str().unwrap_or("Not collected")
            );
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
