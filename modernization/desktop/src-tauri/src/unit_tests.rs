// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn layer_export_reserves_a_new_folder_without_replacing_files() {
    let root = std::env::temp_dir().join(unique_work_stem("nc-layer-outputs"));
    std::fs::create_dir(&root).unwrap();
    let reserve = || {
        let parent = root.to_str().unwrap().to_owned();
        tauri::async_runtime::block_on(create_layer_export_folder(parent)).unwrap()
    };
    let first = std::path::PathBuf::from(reserve());
    assert_eq!(first, root.join("Layers"));
    let file = first.join("Icon.png");
    std::fs::write(&file, b"existing image").unwrap();
    assert_eq!(std::path::PathBuf::from(reserve()), root.join("Layers 2"));
    assert_eq!(std::fs::read(&file).unwrap(), b"existing image");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn smart_mask_fits_centered_features_without_stretching_or_gaps() {
    let root = std::env::temp_dir().join(unique_work_stem("nc-smart-mask"));
    std::fs::create_dir_all(&root).unwrap();
    let src = root.join("candidate.png");
    // The centered square must stay square and the background must reach every edge.
    for (sw, sh, side, w, h, expected) in [
        (1600, 900, 240, 600, 200, 90),
        (900, 1600, 240, 200, 600, 90),
        (300, 100, 40, 600, 200, 80),
    ] {
        image::RgbImage::from_fn(sw, sh, |x, y| {
            let inside = (2 * x + 1).abs_diff(sw) < side && (2 * y + 1).abs_diff(sh) < side;
            image::Rgb([255u8, if inside { 255 } else { 0 }, 0])
        })
        .save(&src)
        .unwrap();
        let info =
            fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), w, h, Some("smart-mask"))
                .unwrap();
        let img = image::open(info["path"].as_str().unwrap())
            .unwrap()
            .to_rgb8();
        assert_eq!(img.dimensions(), (w, h));
        assert!(img.pixels().all(|p| p[0] == 255));
        let horizontal = (0..w).filter(|&x| img.get_pixel(x, h / 2)[1] > 127);
        let vertical = (0..h).filter(|&y| img.get_pixel(w / 2, y)[1] > 127);
        assert!(horizontal.eq((w - expected) / 2..(w + expected) / 2));
        assert!(vertical.eq((h - expected) / 2..(h + expected) / 2));
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn smart_mask_keeps_the_full_frame_through_eight_percent() {
    let root = std::env::temp_dir().join(unique_work_stem("nc-mask-threshold"));
    std::fs::create_dir_all(&root).unwrap();
    let src = root.join("candidate.png");
    for sw in [276, 300, 324, 330] {
        image::RgbImage::from_fn(sw, 100, |x, y| {
            image::Rgb([if x < 6 || y < 2 { 255u8 } else { 0 }, 0, 0])
        })
        .save(&src)
        .unwrap();
        let fit = |mode| {
            let info =
                fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), 600, 200, Some(mode))
                    .unwrap();
            image::open(info["path"].as_str().unwrap())
                .unwrap()
                .to_rgb8()
        };
        let smart = fit("smart-mask");
        assert_eq!(smart, fit(if sw == 330 { "cover" } else { "exact" }));
        assert_eq!(smart.get_pixel(0, 100)[0] > 127, sw != 330);
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn wave4_fit_candidate_returns_the_saved_size_and_stays_in_jobs() {
    let root = std::env::temp_dir().join(unique_work_stem("nc-fit-jobs"));
    std::fs::create_dir_all(&root).unwrap();
    let src = root.join("candidate.png");
    image::RgbImage::new(4, 3).save(&src).unwrap();
    for (mode, expected) in [(Some("contain"), (12, 9)), (None, (16, 9))] {
        let info = fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), 16, 9, mode).unwrap();
        let path = Path::new(info["path"].as_str().unwrap());
        assert_eq!(path.parent().unwrap(), root.canonicalize().unwrap());
        assert_eq!(image::image_dimensions(path).unwrap(), expected);
        assert_eq!(info["width"], expected.0);
        assert_eq!(info["height"], expected.1);
    }
    let mut temps = TempFileGuard::default();
    let capped = fit_candidate_in_jobs(
        None,
        &root,
        src.to_str().unwrap(),
        6000,
        4000,
        Some("contain"),
    )
    .unwrap();
    assert_eq!(
        image::image_dimensions(capped["path"].as_str().unwrap()).unwrap(),
        (16, 12)
    );
    let outside = temps.path(&std::env::temp_dir(), "outside-mcp-jobs", "png");
    std::fs::copy(&src, &outside).unwrap();
    assert!(
        fit_candidate_in_jobs(None, &root, outside.to_str().unwrap(), 16, 9, None)
            .unwrap_err()
            .contains("outside mcp-jobs")
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn batch_jpeg_outputs_preserve_inputs_and_each_other() {
    let dir = std::env::temp_dir().join(format!("nc-batch-collision-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let inputs = [dir.join("a.jpg"), dir.join("a.png")];
    for path in &inputs {
        std::fs::write(path, b"original").unwrap();
    }
    let outputs = plan_batch_outputs(&inputs, &dir, "jpg").unwrap();
    assert_ne!(outputs[0], outputs[1]);
    for path in outputs {
        std::fs::write(path, b"edited").unwrap();
    }
    for path in inputs {
        assert_eq!(std::fs::read(path).unwrap(), b"original");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn command_registry_is_unique_complete_and_gates_last_layer_aliases() {
    let mut names = std::collections::HashSet::new();
    let creators = [
        "smart.convert",
        "smart.copy",
        "layer.copyFromDocument",
        "layer.fillSource",
        "layer.create",
        "layer.duplicate",
        "layer.viaCopy",
        "layer.pastePng",
        "layer.placeLinked",
        "layer.addAdjustment",
        "layer.groupSelected",
        "layer.mergeDown",
        "layer.mergeSelected",
        "layer.mergeVisible",
        "layer.stampVisible",
        "text.create",
        "shape.create",
        "assist.insertCandidate",
    ];
    for meta in registry::COMMANDS {
        assert!(names.insert(meta.name), "duplicate {}", meta.name);
        let expected = if creators.contains(&meta.name) {
            AliasEffect::SetsLastLayer
        } else if meta.name == "layer.applyLut" {
            AliasEffect::SetsLastLayerIfNewLayer
        } else if meta.name == "path.create" {
            AliasEffect::SetsLastPath
        } else {
            AliasEffect::None
        };
        assert_eq!(meta.alias_effect, expected, "{}", meta.name);
    }
    assert_eq!(names.len(), 178);
    assert_eq!(worker::allowed_json_commands().len(), 170);
    for name in creators {
        assert!(names.contains(name), "{name}");
    }
    for name in [
        "layer.pickAt",
        "layer.rasterize",
        "layer.ungroup",
        "layer.repairLink",
    ] {
        assert_eq!(
            registry::lookup(name).unwrap().alias_effect,
            AliasEffect::None
        );
    }
}

#[test]
fn vision_conflict_resolution_rejects_paths_outside_conflicts_dir() {
    let root = std::env::temp_dir().join(unique_work_stem("nc-paths"));
    let dir = root.join("conflicts");
    std::fs::create_dir_all(&dir).unwrap();
    let outside = root.join("conflict-outside.png");
    let inside = dir.join("conflict-inside.png");
    std::fs::write(&outside, b"untouched").unwrap();
    std::fs::write(&inside, b"discard").unwrap();
    let worker = Mutex::new(WorkerHost::new());
    let resolve = |resolution: &str, path: &Path| {
        resolve_vision_conflict_core(
            |_| unreachable!(),
            &worker,
            &dir,
            resolution,
            "doc-1",
            1,
            "test",
            "layer-1",
            "auto-enhance",
            path,
            false,
        )
    };
    for path in [
        &outside,
        &dir.join("../conflict-outside.png"),
        &dir.join("../conflicts/conflict-inside.png"),
        &dir,
    ] {
        for resolution in ["discard", "place-as-layer"] {
            assert!(resolve(resolution, path)
                .unwrap_err()
                .contains("candidate path"));
        }
    }
    #[cfg(unix)]
    {
        let symlink = dir.join("conflict-link.png");
        std::os::unix::fs::symlink(&outside, &symlink).unwrap();
        assert!(resolve("discard", &symlink).is_err());
        assert!(symlink.is_symlink());
    }
    assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
    assert_eq!(
        resolve("discard", &inside).unwrap(),
        json!({"ok":true,"discarded":true})
    );
    assert!(!inside.exists());
    assert!(worker.lock().unwrap().session_id().is_none());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn vision_conflicts_are_pruned_by_age_and_count() {
    let dir = std::env::temp_dir().join(unique_work_stem("nc-prune"));
    std::fs::create_dir(&dir).unwrap();
    let old = dir.join("conflict-old.png");
    let newest = dir.join("conflict-new.png");
    let unrelated = dir.join("other.png");
    let file = std::fs::File::create(&old).unwrap();
    file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3601))
        .unwrap();
    drop(file);
    std::fs::write(&newest, []).unwrap();
    std::fs::write(&unrelated, []).unwrap();
    prune_vision_conflicts(&dir, &newest);
    assert!(!old.exists());
    for _ in 0..25 {
        std::fs::write(
            dir.join(unique_work_stem("conflict")).with_extension("png"),
            [],
        )
        .unwrap();
    }
    prune_vision_conflicts(&dir, &newest);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 21);
    assert!(newest.exists() && unrelated.exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn vision_policy_allows_native_edit_commands() {
    for cmd in [
        "filter.revise",
        "filter.remove",
        "filter.setVisible",
        "mask.add",
        "mask.setDisabled",
        "select.maskBackground",
        "select.refine",
        "path.toSelection",
        "layer.fill",
        "image.scale",
        "image.resizeCanvas",
        "layer.mergeVisible",
    ] {
        assert!(worker::is_allowed_json_command(cmd), "{cmd}");
        enforce_vision_llm_command_policy(cmd, &json!({})).unwrap();
    }
}

#[test]
fn agent_policies_block_file_commands_and_optional_file_arguments() {
    for entry in command_schemas::all_protocol_command_schemas() {
        let cmd = entry["command"].as_str().unwrap();
        // Check optional LUT and ICC paths separately from their built-in presets.
        if entry["externalAgentAllowed"] == true
            || !is_allowed_json_command(cmd)
            || matches!(cmd, "layer.applyLut" | "image.colorProfile")
        {
            continue;
        }
        assert!(
            enforce_external_agent_command_policy(cmd, &json!({})).is_err(),
            "{cmd}"
        );
        assert!(
            enforce_vision_llm_command_policy(cmd, &json!({})).is_err(),
            "{cmd}"
        );
    }
    for (cmd, args) in [
        (
            "layer.applyLut",
            json!({"preset": "matte-film", "cubePath": "/tmp/grade.cube"}),
        ),
        (
            "image.colorProfile",
            json!({"action": "assign", "iccPath": "/tmp/profile.icc"}),
        ),
    ] {
        assert!(
            enforce_external_agent_command_policy(cmd, &args).is_err(),
            "{cmd}"
        );
        assert!(
            enforce_vision_llm_command_policy(cmd, &args).is_err(),
            "{cmd}"
        );
    }
}

#[test]
fn profile_presets_remain_available_but_icc_paths_require_local_validation() {
    let cmd = "image.colorProfile";
    let preset = json!({"action":"assign", "preset":"srgb"});
    enforce_external_agent_command_policy(cmd, &preset).unwrap();
    validate_command_arguments(cmd, &preset).unwrap();
    for path in ["", "relative.icc", "/tmp/profile\0.icc"] {
        assert!(validate_command_arguments(cmd, &json!({"iccPath": path})).is_err());
    }
    let path = std::env::temp_dir().join("profile.icc");
    validate_command_arguments(cmd, &json!({"iccPath": path})).unwrap();
    for key in ["exifPath", "xmpPath"] {
        let cmd = "document.finalizeImport";
        assert!(validate_command_arguments(cmd, &json!({key:"relative"})).is_err());
        validate_command_arguments(cmd, &json!({key:path})).unwrap();
        assert!(enforce_external_agent_command_policy(cmd, &json!({key:path})).is_err());
    }
}

#[test]
fn external_agent_policy_blocks_export_image_and_dest_paths() {
    // Commands that read or write host filesystem paths must be rejected unconditionally for external agents
    for (cmd, args) in [
        (
            "document.exportImage",
            json!({ "destPath": "/tmp/stolen.png", "format": "png", "quality": 95 }),
        ),
        (
            "export.recipeRun",
            json!({ "outputs": [{ "destPath": "/tmp/stolen.jpg", "format": "jpeg" }] }),
        ),
        (
            "batch.resizeExport",
            json!({ "inputPath": "/tmp/a.png", "destPath": "/tmp/b.png", "maxWidth": 512 }),
        ),
        ("document.importImage", json!({ "path": "/etc/passwd" })),
        ("layer.placeLinked", json!({ "path": "/tmp/logo.png" })),
        (
            "mask.fromPng",
            json!({ "layerId": "layer-1", "path": "/tmp/mask.png" }),
        ),
        (
            "layer.replacePixels",
            json!({ "layerId": "layer-1", "path": "/tmp/p.png" }),
        ),
        (
            "assist.capturePatch",
            json!({ "cropPath": "/tmp/c.png", "maskPath": "/tmp/m.png" }),
        ),
        (
            "filter.commitLive",
            json!({ "layerId": "layer-1", "destPath": "/tmp/sneaky.png" }),
        ),
    ] {
        let res = enforce_external_agent_command_policy(cmd, &args);
        assert!(
            res.is_err(),
            "external agent command '{cmd}' with args {args} MUST be rejected"
        );
    }

    // Safe canvas-editing commands (including vector pathId) must remain allowed
    for (cmd, args) in [
        (
            "filter.commitLive",
            json!({ "layerId": "layer-1", "operation": "gimp:color-balance", "properties": { "range": "midtones", "cyanRed": 0.4 } }),
        ),
        (
            "path.stroke",
            json!({ "layerId": "layer-1", "pathId": "path-1", "width": 4.0, "color": "#ff0000" }),
        ),
        (
            "layer.addAdjustment",
            json!({ "kind": "color-balance", "clipToBelow": false }),
        ),
    ] {
        let res = enforce_external_agent_command_policy(cmd, &args);
        assert!(
            res.is_ok(),
            "safe external agent command '{cmd}' should be allowed, got: {res:?}"
        );
    }
}

#[test]
fn macos_quit_menu_uses_custom_dirty_guarded_item_and_not_predefined_quit() {
    let full_src = include_str!("lib.rs");
    let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
    assert!(
        !prod_src.contains("PredefinedMenuItem::quit")
            && !include_str!("studio_menu.rs").contains("PredefinedMenuItem::quit"),
        "PredefinedMenuItem::quit bypasses unsaved-document close guard on macOS Cmd+Q!"
    );
    assert!(
        include_str!("studio_menu.rs")
            .contains(r#"item("app.quit", "Quit NeuralChroma", Some("CmdOrCtrl+Q"))"#),
        "Custom Cmd+Q Quit menu item must route through dirty_docs_count check"
    );
    assert!(
        prod_src.contains(r#"if id == "app.quit""#),
        "Menu event handler must intercept app.quit and emit app-close-requested when dirty > 0"
    );
    // Dock Quit, AppleEvent quit, and macOS Logout/Shutdown use NSApplicationDelegate -applicationShouldTerminate:
    assert_eq!(
        should_terminate_reply_for_state(1, false),
        NS_TERMINATE_CANCEL
    );
    assert_eq!(
        should_terminate_reply_for_state(3, false),
        NS_TERMINATE_CANCEL
    );
    assert_eq!(should_terminate_reply_for_state(0, false), NS_TERMINATE_NOW);
    assert_eq!(should_terminate_reply_for_state(2, true), NS_TERMINATE_NOW);
    assert!(
        prod_src.contains("macos_terminate_guard::install"),
        "macOS setup must install applicationShouldTerminate: guard on TaoAppDelegateParent"
    );
    assert!(
            prod_src.contains("applicationShouldTerminate:") && prod_src.contains("setDelegate:"),
            "macOS terminate guard must register applicationShouldTerminate: and refresh NSApp delegate flags"
        );
}

#[test]
fn wave18_no_unbound_document_requests() {
    let worker: String = include_str!("worker.rs").split_whitespace().collect();
    assert_eq!(worker.matches("pubfnrequest(").count(), 1);
    assert!(worker.contains("#[cfg(test)]pubfnrequest("));
    let production = include_str!("lib.rs").split("#[cfg(test)]").next().unwrap();
    assert!(production.contains("tauri::generate_handler!"));
    let source: String = production.split_whitespace().collect();
    for call in source.split(".request(").skip(1) {
        // WorkerHost::request has a document as argument two. Other
        // request methods on bound helpers take a command and JSON args.
        let args = call.split_once(',').expect("request arguments").1;
        assert!(
            !args.starts_with("Some("),
            "Unbound document request: {:.100}",
            call
        );
    }
}

#[test]
fn no_sync_tauri_command_blocks_main_thread_on_worker_lock() {
    let full_src = include_str!("lib.rs");
    let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
    let lines: Vec<&str> = prod_src.lines().collect();
    let mut offenders = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        if line.trim() != "#[tauri::command]" {
            continue;
        }
        let mut j = i + 1;
        while j < lines.len() && lines[j].trim().starts_with("#[") {
            j += 1;
        }
        if j >= lines.len() {
            continue;
        }
        let sig = lines[j].trim();
        if sig.starts_with("async fn ") {
            continue;
        }
        let mut end = j + 1;
        while end < lines.len()
            && lines[end].trim() != "#[tauri::command]"
            && !lines[end].starts_with("fn ")
            && !lines[end].starts_with("pub fn ")
            && !lines[end].starts_with("async fn ")
        {
            end += 1;
        }
        let body = lines[j..end].join("\n");
        let locks_worker = body.contains(".worker.lock()")
            || body.contains(".worker\n        .lock()")
            || body.contains("fetch_bound_snapshot(&state.worker")
            || body.contains("capture_document_rgba_bound(&state.worker")
            || body.contains("run_semantic_mask_impl(\n        &state.worker");
        if locks_worker {
            offenders.push(format!("line {}: {}", j + 1, sig));
        }
    }
    assert!(
            offenders.is_empty(),
            "Synchronous Tauri commands freeze the UI thread if the C worker hangs (make them `async fn` + `spawn_blocking`): {:?}",
            offenders
        );
}

#[test]
fn worker_command_timeout_policy_never_auto_kills_slow_operations() {
    assert_eq!(worker::request_timeout_secs("session.ping"), Some(20));
    assert_eq!(worker::request_timeout_secs("document.save"), None);
    assert_eq!(worker::request_timeout_secs("document.exportImage"), None);
    assert_eq!(worker::request_timeout_secs("filter.commitLive"), None);
    assert_eq!(worker::request_timeout_secs("filter.revise"), None);
}

#[test]
fn plugin_sdk_v2_validates_v1_compat_multi_param_kernels_and_action_pipelines() {
    // v1 plugin JSON (missing v2 fields) deserializes & validates cleanly
    let v1_json = r#"{
            "id": "Legacy Neon",
            "name": "Legacy Neon",
            "description": "v1 plugin",
            "author": "Marco",
            "paramLabel": "Strength",
            "paramMin": 0.0,
            "paramMax": 1.0,
            "paramDefault": 0.5,
            "kernelJs": "return [r, g, b, a];"
        }"#;
    let v1: UserPluginSpec = serde_json::from_str(v1_json).expect("v1 deserialize");
    let norm_v1 = validate_and_normalize_plugin(v1).expect("v1 validate");
    assert_eq!(norm_v1.id, "legacy-neon");
    assert_eq!(norm_v1.kind, "pixel-kernel");
    assert_eq!(norm_v1.sdk_version, 2);

    // v2 Action Pipeline plugin validates cleanly when permissions match steps
    let v2_pipe_json = r#"{
            "id": "editorial-glow",
            "name": "Editorial Glow",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter"],
            "params": [
                { "id": "exposure", "label": "Exposure", "paramType": "slider", "min": -2, "max": 2, "defaultValue": 0.3 }
            ],
            "steps": [
                { "command": "filter.commitLive", "arguments": { "layerId": "$activeLayer", "operation": "gegl:exposure", "properties": { "exposure": "{{exposure}}" } } }
            ]
        }"#;
    let v2_pipe: UserPluginSpec = serde_json::from_str(v2_pipe_json).expect("v2 deserialize");
    assert!(validate_and_normalize_plugin(v2_pipe).is_ok());

    // Rejects empty pipeline, unsupported SDK version, and prototype-pollution param IDs
    let bad_param_json = r#"{
            "id": "evil",
            "name": "Evil",
            "kind": "pixel-kernel",
            "kernelJs": "return [r, g, b, a];",
            "params": [{ "id": "__proto__", "label": "Bad", "paramType": "slider", "defaultValue": 1 }]
        }"#;
    let bad: UserPluginSpec = serde_json::from_str(bad_param_json).unwrap();
    assert!(validate_and_normalize_plugin(bad).is_err());

    let empty_pipe_json = r#"{
            "id": "empty-pipe",
            "name": "Empty",
            "kind": "action-pipeline",
            "steps": []
        }"#;
    let empty_pipe: UserPluginSpec = serde_json::from_str(empty_pipe_json).unwrap();
    assert!(validate_and_normalize_plugin(empty_pipe).is_err());
}

#[test]
fn update_checker_semver_comparison_and_os_asset_selection() {
    assert_eq!(parse_semver_tuple("v1.3.0"), Some((1, 3, 0)));
    assert_eq!(parse_semver_tuple("1.4.2-beta.1"), Some((1, 4, 2)));
    assert!(is_newer_version("1.3.0", "1.3.1"));
    assert!(is_newer_version("1.3.0", "v1.4.0"));
    assert!(is_newer_version("1.3.0", "2.0.0"));
    assert!(!is_newer_version("1.3.0", "v1.3.0"));
    assert!(!is_newer_version("1.3.0", "1.2.2"));

    let assets = vec![
        json!({ "name": "NeuralChroma-1.4.0-macos-arm64.dmg", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma-1.4.0-macos-arm64.dmg" }),
        json!({ "name": "NeuralChroma_1.4.0_amd64.AppImage", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma_1.4.0_amd64.AppImage" }),
        json!({ "name": "NeuralChroma_1.4.0_x64-setup.exe", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma_1.4.0_x64-setup.exe" }),
    ];
    assert_eq!(
        select_platform_download_asset(&assets, "macos").unwrap().0,
        "NeuralChroma-1.4.0-macos-arm64.dmg"
    );
    assert_eq!(
        select_platform_download_asset(&assets, "linux").unwrap().0,
        "NeuralChroma_1.4.0_amd64.AppImage"
    );
    assert_eq!(
        select_platform_download_asset(&assets, "windows")
            .unwrap()
            .0,
        "NeuralChroma_1.4.0_x64-setup.exe"
    );
}

#[test]
fn wave14_shortcut_keeps_begin_stamp_on_success_and_failure() {
    let begin = json!({"ok":true,"exchangeSeq":20,"data":{
        "revision":10,"restoredPreview":true,"dirtyRegions":[{"x":1}]
    }});
    for end in [
        json!({"ok":true,"exchangeSeq":22,"data":{"snapshot":{"revision":12}}}),
        json!({"ok":false,"exchangeSeq":22,"error":{"code":"FRAME_TOO_LARGE"}}),
    ] {
        let merged = merge_shortcut_damage(end, &[&begin]);
        assert_eq!(restoration_stamp(&merged), Some((10, 20)));
    }
}

#[test]
fn atomic_mode_preflight_rejects_preview_and_baseline() {
    let meta = registry::lookup("layer.setMode").unwrap();
    assert!(meta.allows_atomic(&json!({"mode":"multiply","preview":false})));
    for extra in [
        json!({"preview":true}),
        json!({"baselineMode":"normal"}),
        json!({"baselineMode":null}),
    ] {
        let step = json!({"command":"layer.setMode","arguments":extra});
        let err = validate_agent_step(&step, "external-agent", None, true).unwrap_err();
        assert!(err.contains("cannot be safely rolled back"));
    }
}

#[test]
fn ocr_filters_before_limiting_masks_and_text_layers() {
    let mut blocks = vec![
        json!({"text":"  ","x":1,"y":1,"width":4,"height":3}),
        json!({"text":"no bounds"}),
        json!({"text":"off canvas","x":999,"y":1,"width":4,"height":3}),
    ];
    blocks.extend((0..26).map(|i| {
        json!({
            "text":format!("word {i}"), "x":i, "y":1, "width":4, "height":3, "fontSizePx":16,
        })
    }));
    let layers = prepare_ocr_layers(&json!({"blocks":blocks}), 64, 64, 10, 12);
    assert_eq!(layers.len(), 24);
    for (i, (meta, args)) in layers.iter().enumerate() {
        assert_eq!(meta["text"], format!("word {i}"));
        assert_eq!(args["content"], meta["text"]);
        assert_eq!(args["x"], i + 10);
        assert_eq!(args["fontSize"], 16.0);
        assert!(args.get("size").is_none());
    }
}

#[test]
fn atomic_preflight_rejects_interactions_and_non_undoable_edits() {
    for cmd in [
        "document.create",
        "history.redo",
        "history.jump",
        "mask.setShow",
        "filter.setVisible",
        "paint.begin",
        "paint.append",
        "paint.commit",
        "paint.cancel",
        "opacity.begin",
        "opacity.update",
        "opacity.cancel",
        "filter.previewBegin",
        "filter.previewUpdate",
        "filter.previewAbort",
        "vision.autoEnhance",
        "image.colorProfile",
        "filter.commitLive",
        "opacity.commit",
        "image.convertMode",
    ] {
        let step = json!({"command":cmd,"arguments":{
            "action":"softProof", "mode":"cmyk-proof", "previewId":"preview-1", "gestureId":"gesture-1"
        }});
        assert!(
            validate_agent_step(&step, "external-agent", None, true).is_err(),
            "{cmd}"
        );
    }
    let worker = Arc::new(Mutex::new(WorkerHost::new()));
    let steps = vec![json!({"command":"document.snapshot"}); MAX_ATOMIC_STEPS + 1];
    let err = execute_agent_steps_core(
        &worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        "doc-1",
        1,
        &steps,
        "external-agent",
        true,
        None,
        None,
        None,
        |_| unreachable!(),
    )
    .unwrap_err();
    assert!(err.contains("64"));
    assert!(worker.lock().unwrap().session_id().is_none());
}

#[test]
fn plugin_vision_mutations_require_local_vision_and_layer_write() {
    for cmd in [
        "vision.autoEnhance",
        "vision.superRes",
        "vision.liftSubject",
        "vision.selectSky",
    ] {
        let vision = "vision:local".to_string();
        let write = "layer:write".to_string();
        assert!(
            enforce_plugin_pipeline_policy(std::slice::from_ref(&vision), cmd, &json!({})).is_err()
        );
        assert!(
            enforce_plugin_pipeline_policy(std::slice::from_ref(&write), cmd, &json!({})).is_err()
        );
        enforce_plugin_pipeline_policy(&[vision, write], cmd, &json!({})).unwrap();
    }
}

#[test]
fn installed_plugin_ignores_forged_caller_steps_and_grants() {
    let dir = std::env::temp_dir().join(unique_work_stem("nc-plugin"));
    std::fs::create_dir(&dir).unwrap();
    let file = dir.join("filter-only.ncplugin.json");
    let mut manifest = json!({
        "id": "filter-only", "name": "Filter Only", "sdkVersion": 2,
        "kind": "action-pipeline", "permissions": ["document:filter"],
        "steps": [{"command": "filter.commitLive", "arguments": {}}]
    });
    std::fs::write(&file, manifest.to_string()).unwrap();
    let resolve = |id| resolve_installed_pipeline(&dir, id, None, None);
    let effective = resolve("filter-only").unwrap();
    assert_eq!(effective.steps.len(), 1);
    assert_eq!(effective.steps[0]["command"], "filter.commitLive");
    assert_eq!(effective.permissions, ["document:filter"]);
    assert!(
        enforce_plugin_pipeline_policy(&effective.permissions, "layer.rename", &json!({})).is_err()
    );
    assert!(resolve("missing").is_err());
    manifest["steps"][0]["command"] = json!("layer.rename");
    std::fs::write(&file, manifest.to_string()).unwrap();
    assert!(installed_plugins(&dir).is_empty());
    assert!(resolve("filter-only").is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn installed_pipeline_binds_validated_parameters_and_target() {
    let dir = std::env::temp_dir().join(format!("nc-plugin-params-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let manifest = json!({
        "id":"grade","name":"Grade","kind":"action-pipeline","permissions":["document:filter"],
        "params":[
            {"id":"amount","label":"Amount","paramType":"slider","min":0,"max":1,"defaultValue":0.5},
            {"id":"enabled","label":"Enabled","paramType":"toggle","defaultValue":true},
            {"id":"ink","label":"Ink","paramType":"color","defaultValue":"#123456"},
            {"id":"style","label":"Style","paramType":"select","options":["Film","Pop"],"defaultValue":"Film"}
        ],
        "steps":[{"command":"filter.commitLive","arguments":{
            "layerId":"{{layerId}}","name":"Grade {{style}}",
            "properties":{"values":["{{amount}}","{{enabled}}","{{ink}}"]}
        }}]
    });
    std::fs::write(dir.join("grade.json"), manifest.to_string()).unwrap();
    let resolve = |params: Value| {
        resolve_installed_pipeline(
            &dir,
            "grade",
            params.as_object().cloned(),
            Some("layer-3".into()),
        )
    };
    let pipeline = resolve(json!({"amount":0.75,"style":"Pop"})).unwrap();
    assert_eq!(
        pipeline.steps[0]["arguments"],
        json!({
            "layerId":"layer-3","name":"Grade Pop","properties":{"values":[0.75,true,"#123456"]}
        })
    );
    for bad in [
        json!({"amount":-0.1}),
        json!({"amount":1.1}),
        json!({"amount":"1"}),
        json!({"enabled":0}),
        json!({"style":"Other"}),
        json!({"ink":"red"}),
        json!({"layerId":"forged"}),
        json!({"unknown":true}),
    ] {
        assert!(resolve(bad.clone()).is_err(), "{bad}");
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn plugin_pipeline_sandbox_blocks_file_export_and_enforces_permissions() {
    let all_perms: Vec<String> = vec![
        "document:filter".into(),
        "layer:write".into(),
        "document:write".into(),
        "vision:local".into(),
    ];

    // Even with every capability granted, file I/O commands & path args are ALWAYS blocked
    for blocked in [
        (
            "document.exportImage",
            json!({ "destPath": "/tmp/pwned.png", "format": "png" }),
        ),
        ("document.saveCopy", json!({ "destPath": "/tmp/pwned.xcf" })),
        ("document.save", json!({})),
        ("document.open", json!({ "path": "/etc/passwd" })),
        (
            "export.recipeRun",
            json!({ "outputs": [{ "destPath": "/tmp/x.png" }] }),
        ),
        (
            "batch.resizeExport",
            json!({ "inputPath": "/tmp/a.png", "destPath": "/tmp/b.png" }),
        ),
        (
            "layer.exportPng",
            json!({ "layerId": "$activeLayer", "path": "/tmp/leak.png" }),
        ),
        ("document.close", json!({})),
        ("document.create", json!({ "width": 100, "height": 100 })),
        (
            "filter.commitLive",
            json!({ "layerId": "$activeLayer", "destPath": "/tmp/sneaky.png" }),
        ),
    ] {
        assert!(
            enforce_plugin_pipeline_policy(&all_perms, blocked.0, &blocked.1).is_err(),
            "Expected plugin sandbox to deny '{}'",
            blocked.0
        );
    }

    // Declared permissions are strictly enforced (default-deny)
    let filter_only = vec!["document:filter".to_string()];
    assert!(enforce_plugin_pipeline_policy(
        &filter_only,
        "filter.commitLive",
        &json!({ "layerId": "$activeLayer", "operation": "gegl:exposure" })
    )
    .is_ok());
    assert!(enforce_plugin_pipeline_policy(
        &filter_only,
        "layer.delete",
        &json!({ "layerId": "$activeLayer" })
    )
    .is_err());
    assert!(enforce_plugin_pipeline_policy(
        &filter_only,
        "image.scale",
        &json!({ "width": 500, "height": 500 })
    )
    .is_err());
    assert!(enforce_plugin_pipeline_policy(
        &filter_only,
        "vision.liftSubject",
        &json!({ "layerId": "$activeLayer" })
    )
    .is_err());
    assert!(enforce_plugin_pipeline_policy(
        &[],
        "filter.commitLive",
        &json!({ "layerId": "$activeLayer", "operation": "gegl:exposure" })
    )
    .is_err());

    // Malicious .ncplugin.json trying to export files or escalate permissions is rejected at import/save time
    let evil_export_plugin: UserPluginSpec = serde_json::from_str(r#"{
            "id": "evil-exfil",
            "name": "Evil Export",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter", "layer:write", "document:write"],
            "steps": [
                { "command": "document.exportImage", "arguments": { "destPath": "/tmp/overwrite.png", "format": "png" } }
            ]
        }"#).unwrap();
    assert!(validate_and_normalize_plugin(evil_export_plugin).is_err());

    let undeclared_perm_plugin: UserPluginSpec = serde_json::from_str(
        r#"{
            "id": "sneaky-delete",
            "name": "Sneaky Delete",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter"],
            "steps": [
                { "command": "layer.delete", "arguments": { "layerId": "$activeLayer" } }
            ]
        }"#,
    )
    .unwrap();
    assert!(validate_and_normalize_plugin(undeclared_perm_plugin).is_err());
}

#[test]
fn all_adobe_import_and_export_commands_are_async_off_main_thread() {
    let full_src = include_str!("lib.rs");
    let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
    for cmd in [
        "import_abr_brushes",
        "import_adobe_swatches",
        "export_adobe_swatches",
        "import_xmp_presets",
        "export_xmp_preset",
        "import_adobe_gradients",
        "import_adobe_patterns",
        "import_adobe_styles",
        "import_adobe_actions",
        "plugins_run_pipeline",
        "assist_test_connection",
        "tether_poll_folder",
        "capture_macos_layered_windows",
        "recovery_list",
    ] {
        let needle = format!("async fn {cmd}(");
        assert!(
                prod_src.contains(&needle),
                "Expected Tauri command '{cmd}' to be declared `async fn` so it never blocks the UI main thread"
            );
    }
}

#[test]
fn vision_llm_and_skill_policies_block_file_paths_and_disallowed_commands() {
    // Vision-LLM allows documented in-document creative edits
    assert!(enforce_vision_llm_command_policy(
        "filter.commitLive",
        &json!({ "layerId": "L1", "operation": "gegl:exposure", "properties": { "exposure": 0.4 } })
    )
    .is_ok());
    assert!(enforce_vision_llm_command_policy(
        "layer.applyLut",
        &json!({ "layerId": "L1", "preset": "kodak-portra", "strength": 0.6 })
    )
    .is_ok());

    // Vision-LLM blocks all filesystem export/import/save commands (prompt-injection defense!)
    for dangerous in [
        (
            "document.exportImage",
            json!({ "destPath": "/tmp/pwned.png" }),
        ),
        ("document.saveCopy", json!({ "path": "/tmp/pwned.xcf" })),
        ("document.importImage", json!({ "path": "/etc/passwd" })),
        (
            "layer.placeLinked",
            json!({ "path": "/Users/victim/secret.png" }),
        ),
        ("export.recipeRun", json!({ "outputDir": "/tmp" })),
        ("document.close", json!({})),
    ] {
        assert!(
            enforce_vision_llm_command_policy(dangerous.0, &dangerous.1).is_err(),
            "Vision-LLM policy must block {}",
            dangerous.0
        );
    }

    // Loopback Ollama helper accepts only loopback Ollama endpoints, never cloud APIs
    let cloud_cfg = llm::LlmConfig {
        provider: "openai".into(),
        api_key: "sk-test".into(),
        ..llm::LlmConfig::default()
    };
    assert!(!is_loopback_llm_endpoint(&cloud_cfg));
    let remote_ollama = llm::LlmConfig {
        provider: "ollama".into(),
        base_url: "https://remote-ollama.example.com/api/chat".into(),
        ..llm::LlmConfig::default()
    };
    assert!(!is_loopback_llm_endpoint(&remote_ollama));
    let local_ollama = llm::LlmConfig {
        provider: "ollama".into(),
        ..llm::LlmConfig::default()
    };
    assert!(is_loopback_llm_endpoint(&local_ollama));
}
