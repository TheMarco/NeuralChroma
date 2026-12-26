// SPDX-License-Identifier: GPL-3.0-or-later
//! Local exchange of the existing validated NeuralChroma manifests. No code executes on install.
use super::*;
use std::collections::HashSet;
use std::io::{Read, Write};
const MAX_BYTES: u64 = 8 * 1024 * 1024;

#[derive(serde::Serialize, serde::Deserialize)]
struct Bundle {
    format: String,
    plugins: Vec<UserPluginSpec>,
}

fn validated(plugins: Vec<UserPluginSpec>) -> Result<Vec<UserPluginSpec>, String> {
    if !(1..=64).contains(&plugins.len()) {
        return Err("Choose between 1 and 64 plug-ins.".into());
    }
    let mut ids = HashSet::new();
    plugins
        .into_iter()
        .map(|p| {
            let p = validate_and_normalize_plugin(p)?;
            if !ids.insert(p.id.to_lowercase()) {
                return Err(format!("Duplicate plug-in ID {}", p.id));
            }
            if serde_json::to_vec(&p).map_err(|e| e.to_string())?.len() > 2 * 1024 * 1024 {
                return Err("Plug-in exceeds the 2 MB manifest limit.".into());
            }
            Ok(p)
        })
        .collect()
}

#[tauri::command]
pub(crate) fn review_plugin_pack(path: String) -> Result<Vec<UserPluginSpec>, String> {
    let path = Path::new(&path);
    if !path.is_file() {
        return Err("Choose a local pack file.".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Pack exceeds 8 MB.".into());
    }
    let bundle: Bundle =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid pack. {e}"))?;
    if bundle.format != "ncpack-v1" {
        return Err("Unknown plug-in pack format.".into());
    }
    validated(bundle.plugins)
}

fn stage_json(path: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    let mut f = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing folder")?)
        .map_err(|e| e.to_string())?;
    f.write_all(bytes).map_err(|e| e.to_string())?;
    Ok(f)
}

#[tauri::command]
pub(crate) fn export_plugin_pack(
    dest_path: String,
    plugins: Vec<UserPluginSpec>,
) -> Result<(), String> {
    let dest = Path::new(&dest_path);
    if !dest.is_absolute() || !dest_path.to_ascii_lowercase().ends_with(".json") {
        return Err("Use a new .ncpack.json file.".into());
    }
    let bundle = Bundle {
        format: "ncpack-v1".into(),
        plugins: validated(plugins)?,
    };
    let bytes = serde_json::to_vec(&bundle).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Pack exceeds 8 MB. Choose fewer plug-ins.".into());
    }
    stage_json(dest, &bytes)?
        .persist_noclobber(dest)
        .map_err(|e| format!("Choose an unused filename. {e}"))?;
    Ok(())
}

fn install(dir: &Path, plugins: Vec<UserPluginSpec>) -> Result<Vec<UserPluginSpec>, String> {
    let choices = validated(plugins)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let installed = installed_plugins(dir);
    let mut staged = Vec::new();
    for p in choices {
        let dest = dir.join(format!("{}.ncplugin.json", p.id));
        if dest.exists() || installed.iter().any(|q| q.id.eq_ignore_ascii_case(&p.id)) {
            return Err(format!(
                "{} is already installed. Deselect that plug-in.",
                p.name
            ));
        }
        let bytes = serde_json::to_vec(&p).map_err(|e| e.to_string())?;
        staged.push((stage_json(&dest, &bytes)?, dest));
    }
    for (count, (file, dest)) in staged.into_iter().enumerate() {
        file.persist_noclobber(dest)
            .map_err(|e| format!("Installed {count} plug-ins before a write failed. {e}"))?;
    }
    Ok(installed_plugins(dir))
}

#[tauri::command]
pub(crate) fn install_plugin_pack(
    app: AppHandle,
    plugins: Vec<UserPluginSpec>,
) -> Result<Vec<UserPluginSpec>, String> {
    install(&resolve_config_dir(&app).join("plugins"), plugins)
}

#[test]
fn review_shipped_ink_pack() {
    let file = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/Split Ink.ncpack.json"
    );
    let reviewed = review_plugin_pack(file.to_owned()).unwrap();
    assert_eq!(reviewed.len(), 1);
    assert_eq!(reviewed[0].id, "nc-split-ink");
}

#[test]
fn plugin_pack_review_install_and_preserve_existing() {
    let dir = tempfile::tempdir().unwrap();
    let pack = dir
        .path()
        .join("studio.ncpack.json")
        .to_string_lossy()
        .into_owned();
    let sample = |name: &str| {
        serde_json::from_value(json!({"id":name,"name":name,"kernelJs":"return [r,g,b,a];"}))
            .unwrap()
    };
    export_plugin_pack(pack.clone(), vec![sample("Warm"), sample("Cool")]).unwrap();
    assert!(export_plugin_pack(pack.clone(), vec![sample("Other")]).is_err());
    let checked = review_plugin_pack(pack).unwrap();
    assert_eq!(checked.len(), 2);
    let dest = dir.path().join("plugins");
    assert_eq!(install(&dest, checked).unwrap().len(), 2);
    assert!(install(&dest, vec![sample("Separate"), sample("Cool")]).is_err());
    assert_eq!(installed_plugins(&dest).len(), 2);
    assert!(validated(vec![sample("Contrast"), sample("contrast")]).is_err());
}
