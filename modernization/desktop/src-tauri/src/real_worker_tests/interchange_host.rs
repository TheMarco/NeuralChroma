// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn wave18_compact_protected_open_keeps_warnings_and_save_guard() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "protected", "xcf");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/f0/f0-missing-op.xcf"),
        &path,
    )
    .unwrap();
    let opened = host
        .request(
            "document.open",
            None,
            None,
            None,
            json!({"path":path, "compact":true}),
        )
        .unwrap()
        .0;
    let state = &opened["data"]["state"];
    assert_eq!(state["protectedOpen"], true, "{opened}");
    assert_eq!(state["canDisplayFaithfully"], false);
    let summaries = state["compatibilitySummaries"].as_array().unwrap();
    assert!(!summaries.is_empty() && summaries.len() <= 3);
    assert!(summaries.iter().all(|s| s.as_str().unwrap().len() <= 200));
    assert!(state["compatibilityIssueCount"].as_u64().unwrap() >= summaries.len() as u64);
    assert!(opened.to_string().len() < 4096);
    let saved = host
        .request_bound(
            "document.save",
            state["session"].as_str(),
            state["document"].as_str(),
            state["incarnation"].as_u64(),
            None,
            json!({}),
        )
        .unwrap()
        .0;
    assert_eq!(saved["error"]["code"], "PROTECTED_DOCUMENT");
}

#[test]
fn wave18_deep_group_xcf_compacts_without_orphaning_documents() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let mut host = worker.lock().unwrap();
    let mut call = |cmd: &str, args| {
        host.request_bound(
            cmd,
            snap["session"].as_str(),
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap()
        .0
    };
    // Collect all IDs before the tree is too deep for full snapshots.
    let mut child = snap["layers"][0]["id"].clone();
    let parents: Vec<_> = (0..65)
        .map(|i| {
            let env = call(
                "layer.create",
                json!({"kind":"group", "name":format!("Group {i}")}),
            );
            assert_eq!(env["ok"], true, "{}", env["error"]);
            env["data"]["layerId"].clone()
        })
        .collect();
    for parent in parents {
        let env = call(
            "layer.reorder",
            json!({"layerId":child, "parentId":parent, "position":0}),
        );
        assert!(
            env["ok"] == true || worker_outcome_uncertain(&env),
            "{}",
            env["error"]
        );
        child = parent;
    }
    assert!(worker_outcome_uncertain(&call(
        "document.snapshot",
        json!({})
    )));
    let state = call("document.state", json!({}));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "deep-tree", "xcf");
    for cmd in ["document.saveCopy", "document.save"] {
        let saved = call(
            cmd,
            json!({"destPath":path, "expectedRevision":state["data"]["revision"]}),
        );
        assert!(saved["data"]["state"]["revision"].is_number(), "{saved}");
    }
    assert_eq!(call("document.close", json!({}))["ok"], true);
    let opened = host
        .request("document.open", None, None, None, json!({"path":path}))
        .unwrap()
        .0;
    assert_eq!(opened["data"]["compact"], true, "{}", opened["error"]);
    assert!(opened.to_string().len() < 4096);
    let state = &opened["data"]["state"];
    assert_eq!(state["protectedOpen"], false);
    assert_eq!(state["canDisplayFaithfully"], true);
    assert_eq!(state["compatibilityIssueCount"], 0);
    assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
    let closed = host
        .request_bound(
            "document.close",
            state["session"].as_str(),
            state["document"].as_str(),
            state["incarnation"].as_u64(),
            None,
            json!({}),
        )
        .unwrap()
        .0;
    assert_eq!(closed["ok"], true);
    assert!(worker_documents_in_session(&mut host).unwrap().1.is_empty());
}

#[test]
fn wave3_studio_deep_roundtrip_preserves_gradient_and_hdr() {
    use tauri::ipc::InvokeBody;
    let dir = std::env::temp_dir();
    for (precision, depth) in [("u16-non-linear", 16), ("float-linear", 32)] {
        let (worker, snap) = wave2_document(json!({"width":2000,"height":1,"precision":precision}));
        let id = &snap["layers"][0]["id"];
        let input: Vec<u8> = if depth == 16 {
            (0..2000)
                .flat_map(|x| [(x * 65535 / 1999) as u16, 0, 0, 65535])
                .flat_map(u16::to_ne_bytes)
                .collect()
        } else {
            [1.75_f32, 0.25, 0.0, 1.0]
                .repeat(2000)
                .into_iter()
                .flat_map(f32::to_ne_bytes)
                .collect()
        };
        let commit = |bits: u8, bytes: &[u8], name: Option<&str>| {
            let meta = json!({"expectedSession":snap["session"],"document":snap["document"], "incarnation":snap["incarnation"],
                    "layerId":id, "width":2000, "height":1, "bitDepth":bits, "asNewLayerName":name});
            let body = InvokeBody::Raw(worker::pack_binary_frame(&meta, bytes).unwrap());
            let (args, rgba) = unpack_studio_commit(&body).unwrap();
            let env = commit_studio_pixels(&worker, &dir, args, rgba, |_| unreachable!()).unwrap();
            assert_eq!(env["ok"], true, "{env}");
            env["data"].clone()
        };
        let export = |layer: &Value| {
            let frame = export_studio_frame(
                &worker,
                &dir,
                snap["session"].as_str().unwrap(),
                snap["document"].as_str().unwrap(),
                snap["incarnation"].as_u64().unwrap(),
                layer.as_str().unwrap(),
            )
            .unwrap();
            let end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
            let meta: Value = serde_json::from_slice(&frame[4..end]).unwrap();
            assert_eq!(
                end % 4,
                0,
                "studio frame pixels must permit a Float32Array view"
            );
            assert_eq!(meta["width"], 2000);
            assert_eq!(meta["height"], 1);
            assert_eq!(meta["offsetX"], 0);
            assert_eq!(meta["offsetY"], 0);
            assert_eq!(meta["bitDepth"], 32);
            assert_eq!(meta["linear"], precision == "float-linear");
            assert_eq!(meta["session"], snap["session"]);
            assert!(meta["revision"].is_u64());
            frame[end..].to_vec()
        };
        commit(depth, &input, None);
        let pixels = export(id);
        for name in [None, Some("Studio result")] {
            let before_paste = name.map(|_| export(id));
            let data = commit(32, &pixels, name);
            let layer = if name.is_some() { &data["layerId"] } else { id };
            if depth == 16 {
                let mut temps = TempFileGuard::default();
                let path = temps.path(&dir, "gradient", "rgba");
                protected_test_request(
                    &worker,
                    &snap,
                    "layer.exportPng",
                    json!({"layerId":layer,"path":path,"raw":true,"bitDepth":16}),
                );
                let levels: std::collections::HashSet<_> = std::fs::read(path)
                    .unwrap()
                    .chunks_exact(8)
                    .map(|p| u16::from_ne_bytes([p[0], p[1]]))
                    .collect();
                assert!(levels.len() > 1000, "only {} levels", levels.len());
            } else {
                let output = export(layer);
                let before = f32::from_ne_bytes(pixels[..4].try_into().unwrap());
                let after = f32::from_ne_bytes(output[..4].try_into().unwrap());
                assert!(
                    before > 1.5 && after > 1.4 && (after - before).abs() < 0.00001,
                    "{name:?}: {before} -> {after}"
                );
            }
            if let Some(before_paste) = before_paste {
                let undone = protected_test_request(&worker, &snap, "history.undo", json!({}));
                let layers = undone["snapshot"]["layers"].as_array().unwrap();
                assert_eq!(layers.len(), 1);
                assert_eq!(layers[0]["id"], *id);
                assert!(
                    export(id) == before_paste,
                    "undo must restore the exact pre-paste layer"
                );
            }
        }
    }
}

#[test]
fn wave3c_depth_frame_keeps_export_revision_and_session() {
    let (worker, snap) = wave2_document(json!({"width":64,"height":48,"background":"#112244"}));
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let edited = protected_test_request(
        &worker,
        &snap,
        "layer.fill",
        json!({"layerId":id,"colorHex":"#ff0000"}),
    );
    let frame = capture_depth_map(
        &std::env::temp_dir(),
        &worker,
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        snap["session"].as_str().unwrap(),
        id,
    )
    .unwrap()
    .frame()
    .unwrap();
    let n = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&frame[4..4 + n]).unwrap();
    assert_eq!(header["meta"]["session"], snap["session"]);
    assert_eq!(header["meta"]["revision"], edited["snapshot"]["revision"]);
    assert_ne!(header["meta"]["revision"], snap["revision"]);
}

#[test]
fn photo_merge_names_stay_private_and_cancel_preserves_existing_files() {
    let root = std::env::temp_dir().join(unique_work_stem("photo-merge"));
    let dir = root.join("photo-merge-tmp");
    std::fs::create_dir_all(&dir).unwrap();
    let existing = root.join("existing.png");
    let trip = dir.join("trip.png");
    for path in [&existing, &trip] {
        std::fs::write(path, b"original").unwrap();
    }
    let mut temps = TempFileGuard::default();
    for name in [
        "/tmp/existing.png",
        existing.to_str().unwrap(),
        r"C:\tmp\existing.png",
        "trip.v1",
        "trip.v2",
    ] {
        let path = save_photo_merge(&mut temps, &dir, name, b"merged").unwrap();
        assert_eq!(path.parent(), Some(dir.as_path()));
        assert_eq!(path.extension().unwrap(), "png");
        assert_eq!(std::fs::read(&path).unwrap(), b"merged");
    }
    assert_ne!(temps.0[3], temps.0[4]);
    drop(temps); // cancellation before import
    for path in [existing, trip] {
        assert_eq!(std::fs::read(path).unwrap(), b"original");
    }
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn wave2_photo_merge_applies_exif_orientation() {
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "nc-orientation", "jpg");
    image::RgbImage::new(6, 3).save(&path).unwrap();
    let jpg = std::fs::read(&path).unwrap();
    // EXIF APP1 with a little-endian TIFF directory, orientation 6 (90° CW).
    let exif =
        b"\xff\xe1\0\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
    std::fs::write(&path, [&jpg[..2], exif, &jpg[2..]].concat()).unwrap();
    let (w, h, _) = decode_oriented_photo(&path).unwrap();
    assert_eq!((w, h), (3, 6));
}

#[test]
fn wave2_hdr_passthrough_imports_linear_float() {
    let mut temps = TempFileGuard::default();
    let dir = std::env::temp_dir();
    let path = temps.path(&dir, "nc-float", "hdr");
    let mut hdr = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n".to_vec();
    hdr.extend([128, 64, 32, 130].repeat(8));
    std::fs::write(&path, hdr).unwrap();
    let import = formats::prepare_external_import(&path, &dir).unwrap();
    assert_eq!(import.bit_depth, 32);
    assert_eq!(import.raster_path.as_deref(), path.to_str());
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let env = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":path}),
        )
        .unwrap()
        .0;
    assert_eq!(
        env["data"]["snapshot"]["precision"], "float-linear",
        "{env}"
    );
}

#[test]
fn duplicate_lut_size_rejected_without_losing_worker() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "nc-duplicate-size", "cube");
    let cube = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    std::fs::write(&path, format!("LUT_3D_SIZE 2\n{cube}")).unwrap();
    let args = json!({"layerId":snap["layers"][0]["id"], "cubePath":path});
    let env = worker
        .lock()
        .unwrap()
        .request(
            "layer.applyLut",
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args.clone(),
        )
        .unwrap()
        .0;
    assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
    assert_eq!(
        env["error"]["message"], "Could not parse .cube 3D LUT file",
        "{env}"
    );
    let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["revision"], snap["revision"]);
    std::fs::write(&path, cube).unwrap();
    protected_test_request(&worker, &snap, "layer.applyLut", args);
}

#[test]
fn wave2_group_lut_rejected_without_losing_worker() {
    let (worker, snap) =
        wave2_document(json!({"width":1024,"height":768,"precision":"u16-linear"}));
    let group = protected_test_request(&worker, &snap, "layer.create", json!({"kind":"group"}));
    let env = worker
        .lock()
        .unwrap()
        .request(
            "layer.applyLut",
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            json!({"layerId":group["layerId"],
                "preset":"matte-film","asNewLayer":false}),
        )
        .unwrap()
        .0;
    assert_eq!(env["error"]["code"], "UNSUPPORTED_TARGET", "{env}");
    let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["revision"], group["snapshot"]["revision"]);
}

#[test]
fn wave1_all_psd_modes_are_native_worker_modes() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let group = protected_test_request(&worker, &snap, "layer.create", json!({"kind":"group"}));
    for (_, mode) in formats::PSD_MODES {
        let id = if *mode == "pass-through" {
            &group["layerId"]
        } else {
            &snap["layers"][0]["id"]
        };
        let data = protected_test_request(
            &worker,
            &snap,
            "layer.setMode",
            json!({"layerId":id, "mode":mode}),
        );
        let layer = data["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == *id)
            .unwrap();
        assert_eq!(layer["mode"], *mode, "worker changed {mode}");
    }
}

#[test]
fn wave1_editing_style_after_xcf_reopen_replaces_companion() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let path = std::env::temp_dir().join(format!(
        "nc-style-{}.xcf",
        snap["session"].as_str().unwrap()
    ));
    let style = |id: &Value, blur| json!({"layerId":id, "styles":{"dropShadow":{"enabled":true,"blur":blur}}});
    protected_test_request(
        &worker,
        &snap,
        "layer.applyStyle",
        style(&snap["layers"][0]["id"], 3),
    );
    protected_test_request(
        &worker,
        &snap,
        "document.saveCopy",
        json!({"destPath":path}),
    );
    protected_test_request(&worker, &snap, "document.close", json!({}));
    let reopened =
        protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
    std::fs::remove_file(path).unwrap();
    let next = &reopened["snapshot"];
    let layers = next["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 2);
    let owner = layers
        .iter()
        .find(|l| l["name"] == "Unsaved user edit")
        .unwrap();
    assert_ne!(owner["id"], snap["layers"][0]["id"]);
    let edited = protected_test_request(&worker, next, "layer.applyStyle", style(&owner["id"], 8));
    let layers = edited["snapshot"]["layers"].as_array().unwrap();
    assert_eq!(
        layers
            .iter()
            .filter(|l| l["name"].as_str().unwrap().contains("· fx"))
            .count(),
        1
    );
    assert_eq!(layers[0]["id"], edited["fxLayerId"]);
}

#[test]
fn wave1_psd_export_rejects_missing_layer() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let bad = json!({"id":"layer-999999","name":"Lost layer"});
    let source = PsdSource {
        worker: &worker,
        document: snap["document"].as_str().unwrap(),
        incarnation: snap["incarnation"].as_u64().unwrap(),
        session: snap["session"].as_str().unwrap(),
        revision: snapshot_revision(&snap).unwrap(),
    };
    let err = export_psd_nodes_bottom_up(
        &source,
        &[bad],
        8,
        &std::env::temp_dir(),
        &unique_work_stem("test"),
        &mut 0,
        &mut Vec::new(),
    )
    .unwrap_err();
    assert!(err.contains("Lost layer"), "{err}");
}

#[test]
fn wave1_jpeg_trailing_video_is_allowed_but_truncation_is_not() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let path =
        std::env::temp_dir().join(format!("nc-tail-{}.jpg", snap["session"].as_str().unwrap()));
    protected_test_request(
        &worker,
        &snap,
        "document.exportImage",
        json!({"destPath":path, "format":"jpeg","quality":90}),
    );
    let mut jpeg = std::fs::read(&path).unwrap();
    assert!(jpeg.ends_with(&[0xff, 0xd9]));
    let end = jpeg.len();
    jpeg.extend_from_slice(b"\x00\x00\x00\x18ftypisom");
    std::fs::write(&path, &jpeg).unwrap();
    let opened = protected_test_request(
        &worker,
        &Value::Null,
        "document.importImage",
        json!({"path":path}),
    );
    assert_eq!(opened["snapshot"]["width"], 64);
    std::fs::write(&path, &jpeg[..end - 2]).unwrap();
    let env = worker
        .lock()
        .unwrap()
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":path}),
        )
        .unwrap()
        .0;
    assert_eq!(env["ok"], false);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn lut_alias_advances_only_for_new_layers() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let source = &snap["layers"][0]["id"];
    let rename =
        |name| json!({"command":"layer.rename","arguments":{"layerId":"$lastLayer","name":name}});
    let steps = [
        json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"matte-film"}}),
        rename("Default LUT"),
        json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"teal-orange","asNewLayer":true}}),
        json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"noir-bw","asNewLayer":false}}),
        rename("Explicit LUT"),
    ];
    let out = execute_agent_steps_core(
        &worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        &steps,
        "external-agent",
        true,
        None,
        snap["session"].as_str(),
        None,
        |_| {},
    )
    .unwrap();
    let layers = out["snapshot"]["layers"].as_array().unwrap();
    assert_eq!(layers.len(), 3);
    assert_eq!(&out["results"][3]["data"]["layerId"], source);
    for (idx, name) in [
        (0, "Default LUT"),
        (2, "Explicit LUT"),
        (3, "Unsaved user edit"),
    ] {
        let id = &out["results"][idx]["data"]["layerId"];
        assert_eq!(
            layers.iter().find(|l| &l["id"] == id).unwrap()["name"],
            name
        );
    }
}

#[test]
fn exchange_seq_advances_monotonically_across_same_revision_save() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"width":32,"height":32}),
        )
        .unwrap();
    assert_eq!(created["ok"], true, "{created}");
    let snap = &created["data"]["snapshot"];
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "nc-same-revision", "xcf");
    let (saved, _, _) = host
        .request_bound(
            "document.save",
            snap["session"].as_str(),
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            snap["revision"].as_i64(),
            json!({"destPath":path}),
        )
        .unwrap();
    assert_eq!(saved["ok"], true, "{saved}");
    assert!(path.is_file());
    assert_eq!(saved["data"]["snapshot"]["revision"], snap["revision"]);
    for env in [&created, &saved] {
        assert_eq!(env["data"]["snapshot"]["exchangeSeq"], env["exchangeSeq"]);
        assert_eq!(
            env["data"]["snapshot"]["session"],
            host.session_id().unwrap()
        );
    }
    assert!(saved["exchangeSeq"].as_u64().unwrap() > created["exchangeSeq"].as_u64().unwrap());
}

#[test]
fn external_close_rejects_unsaved_changes_and_notifies_on_clean_close() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let mut closed = Vec::new();
    let mut close = || {
        execute_agent_steps_core(
            &worker,
            &agent,
            &std::env::temp_dir(),
            doc,
            inc,
            &[json!({"command":"document.close"})],
            "external-agent",
            false,
            None,
            snap["session"].as_str(),
            None,
            |event| {
                assert!(worker.try_lock().is_ok());
                let AgentDocumentEvent::Closed {
                    document,
                    incarnation,
                    session,
                } = event
                else {
                    panic!("unexpected update after close");
                };
                closed.push((document.to_owned(), incarnation, session.to_owned()));
            },
        )
    };
    let error = close().unwrap_err();
    assert!(error.contains("UNSAVED_DOCUMENT:"), "{error}");
    let current = fetch_document_snapshot(&worker, doc, inc).unwrap();
    assert_eq!(current["dirty"], true);
    assert_eq!(current["revision"], snap["revision"]);
    let clean = protected_test_request(&worker, &snap, "history.undo", json!({}));
    assert_eq!(clean["snapshot"]["dirty"], false);
    assert_eq!(clean["snapshot"]["history"]["redoDepth"], 1);
    // Even after undoing back to dirty=false, redo history must still block external close!
    let redo_err = close().unwrap_err();
    assert!(redo_err.contains("UNSAVED_DOCUMENT:"), "{redo_err}");
    // A brand-new untouched scratch document (dirty=false, undoDepth=0, redoDepth=0) may close cleanly.
    let (scratch_env, _, _) = worker
        .lock()
        .unwrap()
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"width": 32, "height": 32}),
        )
        .unwrap();
    let scratch = &scratch_env["data"]["snapshot"];
    let s_doc = scratch["document"].as_str().unwrap();
    let s_inc = scratch["incarnation"].as_u64().unwrap();
    let out = execute_agent_steps_core(
        &worker,
        &agent,
        &std::env::temp_dir(),
        s_doc,
        s_inc,
        &[json!({"command":"document.close"})],
        "external-agent",
        false,
        None,
        scratch["session"].as_str(),
        None,
        |event| {
            assert!(worker.try_lock().is_ok());
            let AgentDocumentEvent::Closed {
                document,
                incarnation,
                session,
            } = event
            else {
                panic!("unexpected update after close");
            };
            closed.push((document.to_owned(), incarnation, session.to_owned()));
        },
    )
    .unwrap();
    assert_eq!(out["snapshot"], Value::Null);
    assert_eq!(
        closed,
        [(
            s_doc.to_owned(),
            s_inc,
            scratch["session"].as_str().unwrap().to_owned()
        )]
    );
    assert_eq!(list_worker_documents(&worker).unwrap().len(), 1);
}

#[test]
fn atomic_preflight_preserves_unsaved_pixels_history_and_layer_locks() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let missing = json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}});
    let lock = json!({"command":"layer.setLockContent","arguments":{
        "layerId":snap["layers"][0]["id"], "locked":true
    }});
    let create = json!({"command":"layer.create","arguments":{"name":"Temp"}});
    let mode = |extra: Value| {
        let mut args = json!({"layerId":snap["layers"][0]["id"], "mode":"multiply"});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({"command":"layer.setMode","arguments":args})
    };
    for steps in [
        vec![create.clone(), mode(json!({"preview":true}))],
        vec![create.clone(), mode(json!({"baselineMode":"normal"}))],
        vec![json!({"command":"document.close"}), missing.clone()],
        vec![
            json!({"command":"history.undo"}),
            create.clone(),
            missing.clone(),
        ],
        vec![lock, missing],
        // A late policy denial must prevent even an undoable first edit.
        vec![create, json!({"command":"document.save"})],
    ] {
        let err = rejected_atomic_batch(&worker, &snap, &steps);
        assert!(err.contains("preflight"), "{err}");
        let current = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        let after = &current["snapshot"];
        assert_eq!(after["revision"], snap["revision"]);
        assert_eq!(after["history"]["undoDepth"], 1);
        assert_eq!(after["layers"][0]["name"], "Unsaved user edit");
        assert_eq!(after["layers"][0]["lockContent"], false);
        let sample = protected_test_request(
            &worker,
            &snap,
            "color.sample",
            json!({"x":32,"y":32,"scope":"merged","radius":1}),
        );
        assert_eq!(sample["srgbHex"], "#2060c0");
    }
}

#[test]
fn wave16_normal_save_falls_back_when_the_layer_tree_alone_is_oversized() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let mut host = worker.lock().unwrap();
    let mut call = |cmd: &str, args| {
        host.request_bound(
            cmd,
            snap["session"].as_str(),
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap()
        .0
    };
    for _ in 0..2 {
        let begin = call(
            "filter.previewBegin",
            json!({"operation":"gegl:exposure",
                "layerId":snap["layers"][0]["id"], "properties":{"exposure":0.5},
                "name":"F".repeat(worker::MAX_JSON_BYTES / 2)}),
        );
        assert_eq!(begin["ok"], true, "{}", begin["error"]);
        let result = call(
            "filter.commitLive",
            json!({"previewId":begin["data"]["previewId"]}),
        );
        assert!(
            result["ok"] == true || worker_outcome_uncertain(&result),
            "{}",
            result["error"]
        );
    }
    assert!(worker_outcome_uncertain(&call(
        "document.snapshot",
        json!({})
    )));
    let state = call("document.state", json!({}));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "large-tree", "xcf");
    let save = call(
        "document.save",
        json!({"destPath":path, "expectedRevision":state["data"]["revision"]}),
    );
    assert_eq!(save["ok"], true, "{}", save["error"]);
    assert_eq!(save["data"]["state"]["dirty"], false);
    assert_eq!(save["data"]["savedRevision"], state["data"]["revision"]);
    assert!(path.is_file());
    assert!(host.uncertain_docs.lock().unwrap().pending.is_empty());

    host.restart().unwrap();
    let opened = host
        .request("document.open", None, None, None, json!({"path":path}))
        .unwrap()
        .0;
    assert_eq!(opened["ok"], true, "{}", opened["error"]);
    assert_eq!(
        opened["data"]["compact"],
        true,
        "open response bytes: {}",
        opened.to_string().len()
    );
    assert!(opened.to_string().len() < 4096);
    let state = &opened["data"]["state"];
    assert!(state["history"]["undoDepth"].is_number());
    assert_eq!(state["session"], opened["session"]);
    assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
    let mut bound = |cmd, args| {
        host.request_bound(
            cmd,
            state["session"].as_str(),
            state["document"].as_str(),
            state["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap()
    };
    assert!(worker_outcome_uncertain(
        &bound("document.snapshot", json!({})).0
    ));
    assert_eq!(bound("document.state", json!({})).0["data"], *state);
    let (tile, pixels, _) = bound(
        "projection.readRect",
        json!({"x":0,"y":0,"width":8,"height":8,"scale":1}),
    );
    assert_eq!(tile["ok"], true, "{tile}");
    assert_eq!(pixels.len(), 8 * 8 * 4);
    let export = temps.path(&std::env::temp_dir(), "large-export", "png");
    let exported = bound(
        "document.exportImage",
        json!({"destPath":export, "format":"png"}),
    )
    .0;
    assert_eq!(exported["ok"], true, "{}", exported["error"]);
    assert_eq!(image::image_dimensions(&export).unwrap(), (8, 8));
    let copy = temps.path(&std::env::temp_dir(), "large-copy", "xcf");
    for (cmd, dest, compact) in [
        ("document.save", &path, false),
        ("document.saveCopy", &copy, true),
    ] {
        let saved = bound(
            cmd,
            json!({"destPath":dest, "expectedRevision":state["revision"], "compact":compact}),
        )
        .0;
        assert_eq!(saved["ok"], true, "{}", saved["error"]);
        assert!(saved["data"]["state"]["history"].is_object() && dest.is_file());
    }
    for (cmd, source) in [("document.open", copy), ("document.importImage", export)] {
        let compact = host
            .request(
                cmd,
                None,
                None,
                None,
                json!({"path":source, "compact":true}),
            )
            .unwrap()
            .0;
        assert_eq!(compact["data"]["compact"], true, "{}", compact["error"]);
        assert!(compact.to_string().len() < 4096);
        let id = &compact["data"]["state"];
        if cmd == "document.importImage" {
            assert_eq!(id["imported"], true);
            assert_eq!(id["importedPath"], json!(source));
        }
        assert_eq!(
            host.request_bound(
                "document.close",
                id["session"].as_str(),
                id["document"].as_str(),
                id["incarnation"].as_u64(),
                None,
                json!({})
            )
            .unwrap()
            .0["ok"],
            true
        );
    }
    assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
    drop(host);
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    for atomic in [false, true] {
        let result = mcp_test_call(
            &worker,
            &agent,
            "inspect",
            "neuralchroma_batch_execute",
            json!({"atomic":atomic,"document":state["document"],"steps":[{"command":"document.state","arguments":{}}]}),
        );
        assert_eq!(result["isError"], false, "{result}");
        let response: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            response["results"][0]["data"]["document"],
            state["document"]
        );
        assert!(response["snapshot"].is_null());
    }
}

#[test]
fn exported_abr_recovers_name_spacing_and_mask() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let call = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("brush.abr");
    let sample = call("paint.captureTip", json!({}));
    let preset = json!({"width":sample["width"],"height":sample["height"],"mask":sample["mask"],
            "spacing":0.37,"roundness":100,"scatter":0,"angle":0,"sampled":true,
            "pressureSize":false,"sizeJitter":0,"opacityJitter":0});
    call(
        "paint.exportAbr",
        json!({"brushPreset":preset,"destPath":path,"name":"Tinta 雪"}),
    );
    let set = adobe_assets::parse_abr_presets_with_report(&path).unwrap();
    assert_eq!(set.brushes.len(), 1);
    let tip = &set.brushes[0];
    assert_eq!(tip.name, "Tinta 雪");
    assert!((tip.spacing - 0.37).abs() < 0.001);
    assert_eq!(tip.mask.as_deref(), sample["mask"].as_str());
}

#[test]
fn abr_import_paints_the_sampled_nib_and_undo_restores_the_layer() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/NeuralChroma Inks.abr");
    let set = adobe_assets::parse_abr_presets_with_report(&path).unwrap();
    assert_eq!(set.brushes.len(), 8);
    let nib = &set.brushes[0];
    assert_eq!(nib.name, "Flat Nib");
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let begin = request(
        "paint.begin",
        json!({
            "tool":"brush", "layerId":snap["layers"][0]["id"], "component":"layer",
            "brushSize":48, "hardness":1.0, "colorHex":"#ff0000", "pressureToOpacity":nib.pressure_opacity,
            "brushPreset":nib, "coords":{"x":32,"y":32,"pressure":1.0}
        }),
    );
    request("paint.commit", json!({"strokeId":begin["strokeId"]}));
    let pixel = |x, y| {
        request(
            "color.sample",
            json!({"x":x,"y":y,"scope":"merged","radius":1}),
        )["srgbHex"]
            .clone()
    };
    assert_eq!(pixel(22, 22), "#ff0000");
    assert_eq!(pixel(42, 22), "#2060c0");
    request("history.undo", json!({}));
    assert_eq!(pixel(22, 22), "#2060c0");
}

#[test]
fn real_worker_rejects_recipe_project_overwrite_and_compressed_xcf_names() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":8}));
    let dir = std::env::temp_dir().join(unique_work_stem("export-guards"));
    std::fs::create_dir_all(&dir).unwrap();
    let project = dir.join("unrelated.xcf");
    protected_test_request(
        &worker,
        &snap,
        "document.saveCopy",
        json!({"destPath":project}),
    );
    let original = std::fs::read(&project).unwrap();
    let reject = |cmd, args| {
        let env = worker
            .lock()
            .unwrap()
            .request(
                cmd,
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                None,
                args,
            )
            .unwrap()
            .0;
        assert_eq!(env["ok"], false, "{env}");
        assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
    };
    let first = dir.join("first.png");
    for path in [project.clone(), dir.join("unknown"), dir.join("wrong.jpg")] {
        reject(
            "export.recipeRun",
            json!({"source":{"kind":"document"}, "outputs":[
                {"destPath":first,"scale":1.0}, {"destPath":path,"format":"png","scale":1.0}
            ]}),
        );
        assert!(!first.exists());
        assert_eq!(std::fs::read(&project).unwrap(), original);
    }
    for ext in ["xcf.gz", "xcf.bz2", "xcf.xz", "xcfgz", "xcfbz2", "xcfxz"] {
        let path = dir.join(format!("wrong.{ext}"));
        for cmd in ["document.saveCopy", "document.save"] {
            reject(cmd, json!({"destPath":path}));
            assert!(!path.exists());
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn clipboard_size_probe_reports_pixels_and_discards_staged_files() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("clipboard");
    let (path, size) = stage_clipboard_image(&dir, &mut TempFileGuard::default(), |path| {
        image::RgbaImage::new(317, 29).save(path).unwrap();
        Ok(true)
    })
    .unwrap()
    .unwrap();
    assert_eq!(
        serde_json::to_value(size).unwrap(),
        json!({"width":317, "height":29})
    );
    assert!(!path.exists());
    assert!(
        stage_clipboard_image(&dir, &mut TempFileGuard::default(), |_| Ok(false))
            .unwrap()
            .is_none()
    );
    assert!(
        stage_clipboard_image(&dir, &mut TempFileGuard::default(), |path| {
            std::fs::write(path, b"truncated").unwrap();
            Ok(true)
        })
        .is_err()
    );
    assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
}

#[test]
fn clipboard_files_match_content_and_release_only_owned_paths() {
    let root = std::env::temp_dir().join(unique_work_stem("clipboard-files"));
    std::fs::create_dir_all(&root).unwrap();
    let copy = root.join("clip.png");
    let read = root.join("paste.png");
    let outside = root.join("unrelated.png");
    let mut data = vec![17u8; 65537];
    for p in [&copy, &read, &outside] {
        std::fs::write(p, &data).unwrap();
    }
    let files = ClipboardFiles::default();
    files.track(&copy);
    files.track(&read);
    assert!(files.matches_copy(&copy, &read));
    assert!(!files.matches_copy(&outside, &read));
    data[65536] = 18;
    std::fs::write(&read, data).unwrap();
    assert!(!files.matches_copy(&copy, &read));
    files.release(&outside);
    files.release(&read);
    assert!(outside.exists() && copy.exists() && !read.exists());
    drop(files);
    assert!(outside.exists() && !copy.exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn real_worker_clipboard_staging_is_protected_before_and_after_detach() {
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let root = std::env::temp_dir().join(unique_work_stem("clipboard-test"));
    let dir = root.join("clipboard");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("paste-1.png");
    image::RgbaImage::from_pixel(8, 8, image::Rgba([80, 120, 200, 255]))
        .save(&path)
        .unwrap();
    let original = std::fs::read(&path).unwrap();
    let opened = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":path}),
        )
        .unwrap()
        .0;
    let snap = &opened["data"]["snapshot"];
    let mut call = |cmd, args| {
        host.request(
            cmd,
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap()
        .0
    };
    assert_eq!(snap["importedPath"], json!(path));
    let overwrite = json!({"destPath":path,"format":"png","allowOverwriteSource":true});
    assert_eq!(
        call("document.exportImage", overwrite.clone())["error"]["code"],
        "INVALID_ARGUMENT"
    );
    let detached = call("document.finalizeImport", json!({"sourcePath":""}));
    let result = &detached["data"]["snapshot"];
    assert_eq!(result["dirty"], true);
    assert_eq!(result["imported"], false);
    assert_eq!(result["importedPath"], "");
    assert_eq!(result["path"], "");
    assert_eq!(
        call("document.exportImage", overwrite)["error"]["code"],
        "INVALID_ARGUMENT"
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
    let cp = root.join("checkpoint.xcf");
    assert_eq!(
        call("document.saveCopy", json!({"destPath":cp}))["ok"],
        true
    );
    assert!(cp.exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn real_worker_photo_merge_is_dirty_detached_and_checkpointable() {
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let dir = std::env::temp_dir()
        .join(format!("merge-{}", std::process::id()))
        .join("photo-merge-tmp");
    std::fs::create_dir_all(&dir).unwrap();
    let input = dir.join("merged.png");
    image::RgbaImage::new(8, 8).save(&input).unwrap();
    for hdr in [false, true] {
        let env = open_photo_merge(&mut host, &input, hdr).unwrap();
        let s = &env["data"]["snapshot"];
        assert_eq!(s["dirty"], true);
        assert_eq!(s["imported"], false);
        assert_eq!(s["importedPath"], "");
        assert_eq!(s["path"], "");
        if hdr {
            assert_eq!(s["precision"], "float-linear");
        }
        let original = std::fs::read(&input).unwrap();
        let overwrite = host
            .request(
                "document.exportImage",
                s["document"].as_str(),
                s["incarnation"].as_u64(),
                None,
                json!({
                    "destPath":input, "format":"png", "allowOverwriteSource":true
                }),
            )
            .unwrap()
            .0;
        assert_eq!(
            overwrite["error"]["code"], "INVALID_ARGUMENT",
            "{overwrite}"
        );
        assert_eq!(std::fs::read(&input).unwrap(), original);
        let dest = dir.join(format!("merged-{hdr}.xcf"));
        let cp = host
            .request(
                "document.saveCopy",
                s["document"].as_str(),
                s["incarnation"].as_u64(),
                None,
                json!({"destPath":dest}),
            )
            .unwrap()
            .0;
        assert_eq!(cp["ok"], true, "{cp}");
        assert!(dest.exists());
    }
    std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
}

#[test]
fn real_worker_late_hover_restore_after_undo_is_a_noop_and_save_succeeds() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let id = &snap["layers"][0]["id"];
    call("layer.setMode", json!({"layerId":id,"mode":"multiply"}));
    call(
        "layer.setMode",
        json!({"layerId":id,"mode":"screen","preview":true}),
    );
    let undone = call("history.undo", json!({}));
    assert_eq!(undone["snapshot"]["layers"][0]["mode"], "normal");
    let late = call("layer.setMode", json!({"restorePreview":true}));
    assert_eq!(late["snapshot"]["layers"][0]["mode"], "normal");
    assert_eq!(late["snapshot"]["revision"], undone["snapshot"]["revision"]);
    let mut temps = TempFileGuard::default();
    let dest = temps.path(&std::env::temp_dir(), "nc-after-undo", "xcf");
    call(
        "document.save",
        json!({"destPath":dest,"expectedRevision":undone["snapshot"]["revision"]}),
    );
    assert!(dest.exists());
}

#[test]
fn real_worker_rejected_resolution_reports_hover_restoration_damage() {
    assert_rejected_hover_restoration("image.setResolution", "INVALID_ARGUMENT");
}

#[test]
fn local_versions_and_link_package() {
    let (worker, snap) = wave2_document(json!({"width":50,"height":40,"background":"white"}));
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("icon.png");
    image::RgbaImage::from_pixel(10, 9, image::Rgba([31, 65, 102, 255]))
        .save(&file)
        .unwrap();
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let after = request("layer.placeLinked", json!({"path":file,"x":2,"y":1}));
    let revision = after["snapshot"]["revision"].as_i64().unwrap();
    let save = |folder: Value, assets: Value, rev: i64| {
        project::capture(
            &worker,
            dir.path(),
            serde_json::from_value(json!({
                "document":snap["document"],"session":session,"incarnation":snap["incarnation"],
                "revision":rev,"label":"Blue concept","folder":folder,"assets":assets
            }))
            .unwrap(),
        )
    };
    let first = save(Value::Null, json!([]), revision).unwrap();
    let versions = dir.path().join("project-versions");
    let list = project::versions(&versions).unwrap();
    assert_eq!(list[0]["label"], "Blue concept");
    assert_eq!(list[0]["path"], first["path"]);
    assert!(save(Value::Null, json!([]), revision - 1).is_err());
    assert_eq!(
        project::versions(&versions)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(save(json!(dir.path()), json!(["irrelevant.png"]), revision).is_err());
    let packed = save(json!(dir.path()), json!([file]), revision).unwrap();
    assert_eq!(packed["collected"], 1);
    let dest = PathBuf::from(packed["folder"].as_str().unwrap());
    let manifest = std::fs::read_to_string(dest.join("project.json")).unwrap();
    assert!(!manifest.contains(dir.path().to_str().unwrap()));
    let record: Value = serde_json::from_str(&manifest).unwrap();
    assert_eq!(record["links"][0]["copy"], "Links/001-icon.png");
    assert_eq!(record["links"][0]["layers"][0]["layerId"], after["layerId"]);
    assert_eq!(
        std::fs::read(dest.join("Links/001-icon.png")).unwrap(),
        std::fs::read(&file).unwrap()
    );
    assert!(dest.join("Read me.txt").is_file());
    assert_eq!(
        request("document.snapshot", json!({}))["snapshot"]["revision"],
        revision
    );
    let (env, _, _) = worker
        .lock()
        .unwrap()
        .request(
            "document.open",
            None,
            None,
            None,
            json!({"path":first["path"],"asCopy":true}),
        )
        .unwrap();
    assert_eq!(env["data"]["snapshot"]["path"], "", "{env}");
    assert_eq!(env["data"]["snapshot"]["dirty"], true);
    assert_eq!(
        env["data"]["snapshot"]["layers"].as_array().unwrap().len(),
        2
    );
}

#[test]
fn real_worker_layered_psd_psb_roundtrip_preserves_metadata() {
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let dir = std::env::temp_dir().join(unique_work_stem("psd-roundtrip"));
    std::fs::create_dir_all(&dir).unwrap();
    let seed = tagged_jpeg(&dir);
    let opened = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":seed}),
        )
        .unwrap()
        .0;
    let doc = opened["data"]["document"].as_str().unwrap();
    let inc = opened["data"]["incarnation"].as_u64().unwrap();
    let profile = host
        .request(
            "image.colorProfile",
            Some(doc),
            Some(inc),
            None,
            json!({"action":"assign","preset":"adobe-rgb"}),
        )
        .unwrap()
        .0;
    assert_eq!(profile["ok"], true, "{profile}");
    let added = host
        .request(
            "layer.create",
            Some(doc),
            Some(inc),
            None,
            json!({"name":"Top","fill":"white"}),
        )
        .unwrap()
        .0;
    assert_eq!(added["ok"], true, "{added}");

    for (ext, depth) in [("psd", 8), ("psb", 16)] {
        let path = dir.join(format!("original.{ext}"));
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        export_document_psd_internal(
            &worker,
            doc,
            inc,
            &session,
            &path,
            ext == "psb",
            Some(depth),
            &dir,
            &unique_work_stem("test"),
        )
        .unwrap();
        host = worker.into_inner().unwrap();
        let imported = formats::prepare_external_import(&path, &dir.join(ext)).unwrap();
        assert_eq!(imported.kind, "psd-layers");
        assert_eq!(imported.layers.len(), 2);
        let icc = std::fs::read(imported.icc_path.as_ref().unwrap()).unwrap();
        assert_eq!(&icc[36..40], b"acsp");
        let created = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({
                    "width":imported.width,"height":imported.height,"background":"transparent",
                    "precision":if depth == 16 { "u16-non-linear" } else { "u8-non-linear" },
                    "resolutionX":imported.dpi_x,"resolutionY":imported.dpi_y
                }),
            )
            .unwrap()
            .0;
        let id = created["data"]["document"].as_str().unwrap();
        let epoch = created["data"]["incarnation"].as_u64().unwrap();
        let mut apply = |cmd, args| {
            let env = host
                .request(cmd, Some(id), Some(epoch), None, args)
                .unwrap()
                .0;
            assert_eq!(env["ok"], true, "{cmd}: {env}");
            env["data"]["snapshot"].clone()
        };
        for layer in &imported.layers {
            apply(
                "layer.pastePng",
                json!({"path":layer.png_path,"name":layer.name,
                    "x":layer.x,"y":layer.y,"position":0}),
            );
        }
        apply(
            "layer.delete",
            json!({"layerId":created["data"]["snapshot"]["layers"][0]["id"]}),
        );
        apply(
            "image.colorProfile",
            json!({"action":"assign","iccPath":imported.icc_path}),
        );
        let ready = apply(
            "document.finalizeImport",
            json!({
                "sourcePath":path,"exifPath":imported.exif_path,"xmpPath":imported.xmp_path
            }),
        );
        assert_eq!(ready["dirty"], false);
        assert_eq!(ready["layers"].as_array().unwrap().len(), 2);
        // Re-export after cleanup to prove the worker retained the actual metadata.
        std::fs::remove_dir_all(dir.join(ext)).unwrap();
        let output = dir.join(format!("rebuilt.{ext}"));
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        export_document_psd_internal(
            &worker,
            id,
            epoch,
            &session,
            &output,
            ext == "psb",
            Some(depth),
            &dir,
            &unique_work_stem("test"),
        )
        .unwrap();
        host = worker.into_inner().unwrap();
        let result = formats::prepare_external_import(&output, &dir.join("verify")).unwrap();
        assert_eq!(result.layers.len(), 2);
        assert!((result.dpi_x.unwrap() - 144.0).abs() < 0.01);
        assert!((result.dpi_y.unwrap() - 72.0).abs() < 0.01);
        assert_eq!(std::fs::read(result.icc_path.unwrap()).unwrap(), icc);
        let exif = std::fs::read(result.exif_path.unwrap()).unwrap();
        assert!(exif.windows(9).any(|bytes| bytes == b"NeuralCam"));
        assert!(std::fs::read_to_string(result.xmp_path.unwrap())
            .unwrap()
            .contains("NeuralCreator"));
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wave14_native_srgb_png_jpeg_multipart_and_tiff_profiles() {
    use image::ImageEncoder;
    let (worker, doc) = wave2_document(json!({"width":4,"height":4,"background":"white"}));
    let mut temps = TempFileGuard::default();
    let (env, metadata, _) = worker
        .lock()
        .unwrap()
        .request(
            "document.snapshot",
            doc["document"].as_str(),
            doc["incarnation"].as_u64(),
            None,
            json!({"psdMetadata":true}),
        )
        .unwrap();
    let icc = &metadata[..env["data"]["iccLength"].as_u64().unwrap() as usize];
    assert_eq!(&icc[36..40], b"acsp");
    let import = |path: &Path| {
        protected_test_request(
            &worker,
            &Value::Null,
            "document.importImage",
            json!({"path":path}),
        )["snapshot"]["warnings"]
            .clone()
    };

    let path = temps.path(&std::env::temp_dir(), "valid-srgb", "png");
    let mut png = Vec::new();
    let mut encoder = image::codecs::png::PngEncoder::new(&mut png);
    encoder.set_icc_profile(icc.to_vec()).unwrap();
    encoder
        .write_image(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    assert!(png.windows(4).any(|w| w == b"iCCP"));
    std::fs::write(&path, png).unwrap();
    assert_eq!(import(&path), json!([]), "valid PNG");

    let path = temps.path(&std::env::temp_dir(), "valid-srgb", "tiff");
    protected_test_request(
        &worker,
        &doc,
        "document.exportImage",
        json!({"destPath":path,"format":"tiff","bitDepth":16}),
    );
    assert!(std::fs::read(&path)
        .unwrap()
        .windows(4)
        .any(|w| w == b"acsp"));
    assert_eq!(import(&path), json!([]), "valid TIFF");

    let path = temps.path(&std::env::temp_dir(), "embedded", "jpg");
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
        .write_image(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    // Keep the JPEG frame valid even for incomplete or corrupt ICC payloads.
    let tagged = |parts: &[&[u8]], count: u8| {
        let mut bytes = jpeg[..2].to_vec();
        for (i, part) in parts.iter().enumerate() {
            bytes.extend_from_slice(b"\xff\xe2");
            bytes.extend_from_slice(&((16 + part.len()) as u16).to_be_bytes());
            bytes.extend_from_slice(b"ICC_PROFILE\0");
            bytes.extend_from_slice(&[i as u8 + 1, count]);
            bytes.extend_from_slice(part);
        }
        bytes.extend_from_slice(&jpeg[2..]);
        std::fs::write(&path, bytes).unwrap();
        import(&path)
    };
    let (head, tail) = icc.split_at(icc.len() / 2);
    assert_eq!(tagged(&[icc], 1), json!([]), "valid JPEG");
    assert_eq!(tagged(&[head, tail], 2), json!([]), "two-part JPEG");
    for warnings in [
        tagged(&[b"junk"], 1),
        tagged(&[head], 2),
        tagged(&[&icc[..48]], 1),
    ] {
        assert!(warnings.to_string().contains("ICC profile"), "{warnings}");
    }
}

#[test]
fn real_worker_import_webp_warns_on_malformed_embedded_icc() {
    let worker = Mutex::new(require_worker_for_integration_test().expect("build gimp-next-worker"));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "bad-icc", "webp");
    // Wrap a valid 1x1 lossless frame in VP8X with the ICC flag set.
    let mut encoded = Vec::new();
    image::codecs::webp::WebPEncoder::new_lossless(&mut encoded)
        .encode(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    assert_eq!(&encoded[12..16], b"VP8L");
    for payload in [b"junk".as_slice(), b""] {
        let mut bytes = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0".to_vec();
        bytes.extend_from_slice(&[0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        bytes.extend_from_slice(b"ICCP");
        bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        bytes.extend_from_slice(payload);
        bytes.extend_from_slice(&encoded[12..]);
        let size = (bytes.len() - 8) as u32;
        bytes[4..8].copy_from_slice(&size.to_le_bytes());
        std::fs::write(&path, bytes).unwrap();
        let imported = protected_test_request(
            &worker,
            &Value::Null,
            "document.importImage",
            json!({"path":path}),
        );
        let snap = &imported["snapshot"];
        assert_eq!(snap["width"], 1);
        assert_eq!(snap["height"], 1);
        assert!(
            snap["warnings"]
                .as_array()
                .unwrap()
                .iter()
                .any(|w| w.as_str().is_some_and(|s| s.contains("ICC profile"))),
            "{snap}"
        );
        let sample = protected_test_request(
            &worker,
            snap,
            "color.sample",
            json!({"x":0,"y":0,"scope":"merged"}),
        );
        let rgba = &sample["documentRgba"];
        assert!(
            rgba[0].as_f64().unwrap() > 0.99
                && rgba[1].as_f64().unwrap() < 0.01
                && rgba[2].as_f64().unwrap() < 0.01
                && rgba[3].as_f64().unwrap() > 0.99,
            "{rgba}"
        );
    }
    let clean = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"width":16,"height":16}),
    );
    assert_eq!(clean["snapshot"]["warnings"], json!([]));
}

#[test]
fn fable_round7_psd_malformed_exif_xmp_preflight_warns_without_staging() {
    let dir = std::env::temp_dir().join(unique_work_stem("psd-bad-meta-preflight"));
    std::fs::create_dir_all(&dir).unwrap();
    let psd_path = dir.join("bad_meta.psd");
    // Build a minimal valid 2x2 RGB 8-bit PSD with hostile garbage in resources 1058 (EXIF) & 1060 (XMP).
    let mut psd = Vec::new();
    psd.extend_from_slice(b"8BPS");
    psd.extend_from_slice(&1u16.to_be_bytes()); // version 1
    psd.extend_from_slice(&[0u8; 6]); // reserved
    psd.extend_from_slice(&3u16.to_be_bytes()); // 3 channels (RGB)
    psd.extend_from_slice(&2u32.to_be_bytes()); // height = 2
    psd.extend_from_slice(&2u32.to_be_bytes()); // width = 2
    psd.extend_from_slice(&8u16.to_be_bytes()); // 8-bit
    psd.extend_from_slice(&3u16.to_be_bytes()); // RGB mode
    psd.extend_from_slice(&0u32.to_be_bytes()); // color mode data = 0
    let mut res = Vec::new();
    for (res_id, payload) in [
        (1058u16, b"NOT_A_TIFF_EXIF_PACKET!!" as &[u8]),
        (1060u16, b"\x00\xffbad xmp\x00"),
    ] {
        res.extend_from_slice(b"8BIM");
        res.extend_from_slice(&res_id.to_be_bytes());
        res.extend_from_slice(&[0u8, 0u8]); // empty pascal string (padded to even)
        res.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        res.extend_from_slice(payload);
        if payload.len() % 2 == 1 {
            res.push(0);
        }
    }
    psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
    psd.extend_from_slice(&res);
    psd.extend_from_slice(&0u32.to_be_bytes()); // layer & mask section = 0
    psd.extend_from_slice(&0u16.to_be_bytes()); // raw image data compression = 0
    psd.extend_from_slice(&[200u8; 12]); // 3 planes * 2x2 pixels
    std::fs::write(&psd_path, &psd).unwrap();

    let imported =
        formats::prepare_external_import(&psd_path, &dir).expect("PSD should import cleanly");
    assert!(
        imported.exif_path.is_none(),
        "malformed EXIF should not be staged"
    );
    assert!(
        imported.xmp_path.is_none(),
        "malformed XMP should not be staged"
    );
    assert!(
        imported.warnings.iter().any(|w| w.contains("EXIF")),
        "{:?}",
        imported.warnings
    );
    assert!(
        imported.warnings.iter().any(|w| w.contains("XMP")),
        "{:?}",
        imported.warnings
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn real_worker_fable_round7_exif_crash_idle_cancel_dup_undo_and_mask_targets() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let dir = std::env::temp_dir().join(unique_work_stem("r7-real-worker"));
    std::fs::create_dir_all(&dir).unwrap();

    // 1. Malformed EXIF & XMP packets in document.finalizeImport must return clean ok=false
    //    and NEVER crash/SIGABRT the worker (even with valid TIFF header + corrupt IFD!).
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "width": 32, "height": 32, "background": "white" }),
        )
        .expect("create doc");
    assert_eq!(created["ok"], true, "{created}");
    let doc = created["data"]["document"].as_str().unwrap().to_string();
    let inc = created["data"]["incarnation"].as_u64().unwrap();
    let bad_cases: [(&str, &str, &[u8]); 4] = [
        ("exifPath", "garbage.exif", b"NOT_EXIF_AT_ALL_0123456789"),
        (
            "exifPath",
            "corrupt_ifd.exif",
            b"II*\x00\x08\x00\x00\x00\xff\xff\xde\xad\xbe\xef",
        ),
        ("xmpPath", "garbage.xmp", b"\x00\x01not valid xml"),
        (
            "xmpPath",
            "broken_xml.xmp",
            b"<?xpacket begin=''?><x:xmpmeta><rdf:RDF><broken",
        ),
    ];
    for (arg_key, fname, payload) in bad_cases {
        let fpath = dir.join(fname);
        std::fs::write(&fpath, payload).unwrap();
        let (resp, _, _) = host
            .request(
                "document.finalizeImport",
                Some(&doc),
                Some(inc),
                None,
                json!({ arg_key: fpath }),
            )
            .unwrap_or_else(|e| panic!("worker crashed on {fname}: {e:?}"));
        assert_eq!(resp["ok"], false, "{fname} must fail cleanly: {resp}");
        assert_eq!(resp["error"]["target"], arg_key, "{fname}: {resp}");
    }
    // Worker MUST still be alive and healthy after all 4 hostile metadata packets!
    let (alive, _, _) = host
        .request("document.snapshot", Some(&doc), Some(inc), None, json!({}))
        .expect("worker survived");
    assert_eq!(alive["ok"], true);

    // 2. Cancel on an idle worker must return false and NEVER kill the worker.
    assert!(
        !worker::cancel_active_request(&host.uncertain_docs),
        "cancel_active_request must be false when idle"
    );
    let (still_alive, _, _) = host
        .request("document.snapshot", Some(&doc), Some(inc), None, json!({}))
        .expect("idle cancel kept worker alive");
    assert_eq!(still_alive["ok"], true);

    // 3. Duplicating a styled layer (including with dx/dy) must create exactly 1 undo step!
    let (styled_layer, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "name": "Styled", "fill": "white" }),
        )
        .expect("create styled layer");
    let styled_id = styled_layer["data"]["layerId"]
        .as_str()
        .unwrap()
        .to_string();
    let (fx, _, _) = host
            .request(
                "layer.applyStyle",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": styled_id, "styles": { "dropShadow": { "enabled": true, "blur": 4 } } }),
            )
            .expect("apply style");
    assert_eq!(fx["ok"], true, "{fx}");
    let undo_before = fx["data"]["snapshot"]["history"]["undoDepth"]
        .as_u64()
        .unwrap();
    let layers_before = fx["data"]["snapshot"]["layers"].as_array().unwrap().len();
    let (dup, _, _) = host
        .request(
            "layer.duplicate",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": styled_id, "dx": 5, "dy": 5 }),
        )
        .expect("duplicate styled layer");
    assert_eq!(dup["ok"], true, "{dup}");
    assert_eq!(
        dup["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1,
        "duplicating a styled layer must push exactly 1 undo step"
    );
    let (undone, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo dup");
    assert_eq!(
        undone["data"]["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .len(),
        layers_before,
        "single undo must remove duplicated styled layer cleanly"
    );

    // 4. LUT and Studio commits target ONLY the mask when component == "mask", leaving layer RGB untouched!
    let (ml, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "name": "Masked", "fill": "transparent" }),
        )
        .expect("create masked layer");
    let mid = ml["data"]["layerId"].as_str().unwrap().to_string();
    let (filled, _, _) = host
        .request(
            "layer.fill",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": mid, "colorHex": "#ff0000" }),
        )
        .expect("fill red");
    assert_eq!(filled["ok"], true);
    let (masked, _, _) = host
        .request(
            "mask.add",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": mid, "mode": "white" }),
        )
        .expect("add white mask");
    assert_eq!(masked["ok"], true);
    // Set mask to mid-gray (128) via replacePixels component:"mask"
    let gray_rgba = [128u8, 128, 128, 255].repeat(32 * 32);
    let gray_path = dir.join("mask_gray.rgba");
    std::fs::write(&gray_path, &gray_rgba).unwrap();
    let (set_mask, _, _) = host
            .request(
                "layer.replacePixels",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": mid, "component": "mask", "path": gray_path, "raw": true, "bitDepth": 8, "width": 32, "height": 32 }),
            )
            .expect("seed gray mask");
    assert_eq!(set_mask["ok"], true, "{set_mask}");

    let read_raw = |h: &mut WorkerHost, is_mask: bool, tag: &str| -> Vec<u8> {
        let out_p = dir.join(format!("{tag}.rgba"));
        let (exp, _, _) = h
                .request(
                    "layer.exportPng",
                    Some(&doc),
                    Some(inc),
                    None,
                    json!({ "layerId": mid, "path": out_p, "mask": is_mask, "asRgba": true, "raw": true, "bitDepth": 8 }),
                )
                .expect("export raw");
        assert_eq!(exp["ok"], true, "{exp}");
        std::fs::read(&out_p).unwrap()
    };
    let layer_before = read_raw(&mut host, false, "layer_before");
    let mask_before = read_raw(&mut host, true, "mask_before");
    assert_eq!(&layer_before[..4], &[255, 0, 0, 255]);
    assert!(
        (mask_before[0] as i32 - 128).abs() <= 1,
        "mask={:?}",
        &mask_before[..4]
    );

    // 4a. Apply 3D LUT in-place with component:"mask" -> layer stays red, mask changes!
    let (lut_res, _, _) = host
            .request(
                "layer.applyLut",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": mid, "component": "mask", "preset": "noir-bw", "strength": 1.0, "asNewLayer": false }),
            )
            .expect("mask lut");
    assert_eq!(lut_res["ok"], true, "{lut_res}");
    let layer_after_lut = read_raw(&mut host, false, "layer_after_lut");
    let mask_after_lut = read_raw(&mut host, true, "mask_after_lut");
    assert_eq!(
        layer_after_lut, layer_before,
        "mask LUT must NOT modify layer RGB pixels"
    );
    assert_ne!(
        mask_after_lut[0], mask_before[0],
        "mask LUT must modify mask pixels"
    );

    // 4b. Studio export/commit pipeline with component:"mask" -> layer stays red, mask becomes 64!
    let session = host.session_id().unwrap().to_owned();
    let worker_mutex = Mutex::new(host);
    let frame = export_studio_frame_component(&worker_mutex, &dir, &session, &doc, inc, &mid, true)
        .expect("export mask studio frame");
    let hdr_end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let meta: Value = serde_json::from_slice(&frame[4..hdr_end]).unwrap();
    assert_eq!(meta["component"], "mask");
    let new_mask = [64u8, 64, 64, 255].repeat(32 * 32);
    let commit_hdr = json!({
        "expectedSession": meta["session"],
        "baseRevision": meta["revision"],
        "document": doc,
        "incarnation": inc,
        "layerId": mid,
        "component": "mask",
        "width": 32,
        "height": 32,
        "bitDepth": 8
    });
    let packed = worker::pack_binary_frame(&commit_hdr, &new_mask).unwrap();
    let (args, px) = unpack_studio_frame(&packed).unwrap();
    let committed =
        commit_studio_pixels(&worker_mutex, &dir, args, px, |_| unreachable!()).unwrap();
    assert_eq!(committed["ok"], true, "{committed}");
    let mut host = worker_mutex.into_inner().unwrap();
    let layer_after_studio = read_raw(&mut host, false, "layer_after_studio");
    let mask_after_studio = read_raw(&mut host, true, "mask_after_studio");
    assert_eq!(
        layer_after_studio, layer_before,
        "mask studio commit must NOT modify layer RGB pixels"
    );
    assert!(
        (mask_after_studio[0] as i32 - 64).abs() <= 1,
        "mask should be ~64, got {:?}",
        &mask_after_studio[..4]
    );

    let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn round9_utf8_xmp_interior_nul_stages_and_reaches_worker() {
    let dir = std::env::temp_dir().join(unique_work_stem("r9-utf8-xmp"));
    std::fs::create_dir_all(&dir).unwrap();
    let packet = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round9WorkerUTF8</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta> \0 \0 <?xpacket end='w'?>";
    let psd = write_xmp_psd(&dir, packet.as_bytes());
    let imported = formats::prepare_external_import(&psd, &dir).unwrap();
    let staged = imported
        .xmp_path
        .expect("UTF-8 XMP with interior NULs must be staged");
    assert_eq!(
        std::fs::read(&staged).unwrap(),
        packet.replace('\0', "").as_bytes()
    );
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"width": 2, "height": 2, "background": "transparent"}),
        )
        .unwrap();
    let doc = created["data"]["document"].as_str().unwrap();
    let inc = created["data"]["incarnation"].as_u64().unwrap();
    let (fin, _, _) = host
        .request(
            "document.finalizeImport",
            Some(doc),
            Some(inc),
            None,
            json!({"xmpPath": staged, "sourcePath": psd}),
        )
        .unwrap();
    assert_eq!(fin["ok"], true, "{fin}");
    let jpg = dir.join("utf8.jpg");
    let (exp, _, _) = host
        .request(
            "document.exportImage",
            Some(doc),
            Some(inc),
            None,
            json!({"destPath": jpg, "format": "jpeg", "quality": 90}),
        )
        .unwrap();
    assert_eq!(exp["ok"], true, "{exp}");
    let creator = b"Round9WorkerUTF8";
    assert!(std::fs::read(jpg)
        .unwrap()
        .windows(creator.len())
        .any(|w| w == creator));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn fable_round8_utf16_xmp_and_studio_component_validation() {
    // 1. Strict component validation in host studio commands
    assert_eq!(parse_studio_component(None).unwrap(), false);
    assert_eq!(parse_studio_component(Some("layer")).unwrap(), false);
    assert_eq!(parse_studio_component(Some("mask")).unwrap(), true);
    for bad in ["Mask", "MASK", "channel", "pixels", ""] {
        assert!(
            parse_studio_component(Some(bad)).is_err(),
            "must reject invalid component '{bad}'"
        );
    }

    // 2. UTF-16LE and UTF-16BE XMP resources in PSD (with and without BOM) must be staged
    //    as clean UTF-8 so libgexiv2 imports them cleanly instead of dropping them as malformed.
    let xmp_str = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round8UTF16Author</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta><?xpacket end='w'?>";
    let mut utf16le_bom = vec![0xFFu8, 0xFE];
    for u in xmp_str.encode_utf16() {
        utf16le_bom.extend_from_slice(&u.to_le_bytes());
    }
    let mut utf16be_bom = vec![0xFEu8, 0xFF];
    for u in xmp_str.encode_utf16() {
        utf16be_bom.extend_from_slice(&u.to_be_bytes());
    }
    let mut utf16le_nobom = Vec::new();
    for u in xmp_str.encode_utf16() {
        utf16le_nobom.extend_from_slice(&u.to_le_bytes());
    }
    let mut utf16be_nobom = Vec::new();
    for u in xmp_str.encode_utf16() {
        utf16be_nobom.extend_from_slice(&u.to_be_bytes());
    }

    for (label, payload) in [
        ("utf16le-bom", utf16le_bom),
        ("utf16be-bom", utf16be_bom),
        ("utf16le-nobom", utf16le_nobom),
        ("utf16be-nobom", utf16be_nobom),
    ] {
        let dir = std::env::temp_dir().join(unique_work_stem(&format!("psd-xmp-{label}")));
        std::fs::create_dir_all(&dir).unwrap();
        let psd_path = write_xmp_psd(&dir, &payload);
        let imported = formats::prepare_external_import(&psd_path, &dir).expect("PSD import");
        let xmp_file = imported.xmp_path.as_ref().unwrap_or_else(|| {
            panic!(
                "{label} UTF-16 XMP should be staged, warnings={:?}",
                imported.warnings
            )
        });
        let staged_utf8 =
            std::fs::read_to_string(xmp_file).expect("staged XMP must be valid UTF-8");
        assert!(
            staged_utf8.contains("Round8UTF16Author"),
            "{label} staged XMP lost content"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[test]
fn round11_sweep_only_abandoned_export_stages() {
    use std::fs;
    let dir = std::env::temp_dir().join(unique_work_stem("sweep-export"));
    fs::create_dir(&dir).unwrap();
    let live = ExportStage::new(&dir, "png").unwrap();
    fs::write(&live.path, b"active").unwrap();
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
    let age = |path: &Path| fs::File::open(path).unwrap().set_modified(old).unwrap();
    let stage = |name: &str, file: &str| {
        let path = dir.join(name);
        fs::create_dir(&path).unwrap();
        fs::write(path.join(file), b"test").unwrap();
        fs::File::create_new(path.join(ExportStage::MARKER)).unwrap();
        path
    };
    assert!(live.path.with_file_name(ExportStage::MARKER).is_file());
    let stale = stage(".export-0123456789abcdef0123456789abcdef", "output.png");
    let fresh = stage(".export-1123456789abcdef0123456789abcdef", "output.jpg");
    let other = stage(".export-2123456789abcdef0123456789abcdef", "family.png");
    let unrelated = stage(".export-photos", "output.png");
    for path in [&stale, &other, &unrelated, live.path.parent().unwrap()] {
        age(path);
    }
    drop(ExportStage::new(&dir, "png").unwrap());
    assert!(!stale.exists());
    assert!(fresh.join("output.jpg").exists() && other.join("family.png").exists());
    assert!(unrelated.join("output.png").exists() && live.path.exists());
    drop(live);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn round12_export_sweep_preserves_unmarked_and_unexpected_files() {
    use std::fs;
    let parent = std::env::temp_dir().join(unique_work_stem("preserve-output"));
    fs::create_dir(&parent).unwrap();
    for (index, marked, text) in [(1, false, false), (2, false, true), (3, true, true)] {
        let dir = parent.join(format!(".export-{index:032x}"));
        fs::create_dir(&dir).unwrap();
        if marked {
            fs::File::create_new(dir.join(ExportStage::MARKER)).unwrap();
        }
        if text {
            fs::write(dir.join("output.txt"), b"user notes").unwrap();
        }
        fs::write(dir.join("output.png"), b"image").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        fs::File::open(&dir).unwrap().set_modified(old).unwrap();
        ExportStage::sweep(&parent);
        assert_eq!(fs::read(dir.join("output.png")).unwrap(), b"image");
        if text {
            assert_eq!(fs::read(dir.join("output.txt")).unwrap(), b"user notes");
        }
        assert_eq!(dir.join(ExportStage::MARKER).exists(), marked);
    }
    fs::remove_dir_all(parent).unwrap();
}

#[test]
fn round10_numbered_publication_never_replaces_intervening_files() {
    let dir = std::env::temp_dir().join(unique_work_stem("publish"));
    std::fs::create_dir_all(&dir).unwrap();
    let docs = UncertainDocs::default();
    let op = worker::Operation::begin(&docs, "export").unwrap();
    let input = dir.join("photo.jpg");
    let planned = plan_batch_outputs(std::slice::from_ref(&input), &dir, "png").unwrap();
    let staged = ExportStage::new(&dir, "png").unwrap();
    std::fs::write(&staged.path, b"encoded").unwrap();
    std::fs::write(&planned[0], b"intervening").unwrap();
    let path =
        publish_numbered(&op, &staged, batch_output_candidates(&input, &dir, "png")).unwrap();
    assert_eq!(path, dir.join("photo-edited.png"));
    assert_eq!(std::fs::read(&planned[0]).unwrap(), b"intervening");
    assert_eq!(std::fs::read(path).unwrap(), b"encoded");
    let staged = ExportStage::new(&dir, "png").unwrap();
    std::fs::write(&staged.path, b"encoded").unwrap();
    let used = std::collections::HashSet::new();
    let board = dir.join("Hero.png");
    std::fs::write(&board, b"concurrent").unwrap();
    let path = publish_numbered(
        &op,
        &staged,
        artboard_candidates(&dir, "Hero", "png", &used),
    )
    .unwrap();
    assert_eq!(path, dir.join("Hero_2.png"));
    assert_eq!(std::fs::read(&board).unwrap(), b"concurrent");
    assert_eq!(std::fs::read(&path).unwrap(), b"encoded");
    docs.lock().unwrap().operations.cancel_all();
    assert!(op
        .publish_new(&staged, &dir.join("cancelled.png"))
        .unwrap_err()
        .contains("CANCELLED"));
    assert!(!dir.join("cancelled.png").exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
#[cfg(unix)]
fn round11_artboard_replacement_is_neither_published_nor_unlinked() {
    use std::os::unix::fs::PermissionsExt;
    let dir = std::env::temp_dir().join(unique_work_stem("publish-swap"));
    std::fs::create_dir(&dir).unwrap();
    let mut staged = ExportStage::new(&dir, "png").unwrap();
    staged.create_file().unwrap();
    let path = staged.path.clone();
    assert_eq!(
        path.parent()
            .unwrap()
            .metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
    let dest = dir.join("board.png");
    let op = worker::Operation::begin(&UncertainDocs::default(), "export").unwrap();
    std::fs::hard_link(&path, dir.join("extra-link")).unwrap();
    assert!(op.publish_new(&staged, &dest).is_err());
    std::fs::remove_file(&path).unwrap();
    std::fs::write(&path, b"replacement").unwrap();
    assert!(op.publish_new(&staged, &dest).is_err());
    drop(staged);
    assert!(!dest.exists());
    assert_eq!(std::fs::read(path).unwrap(), b"replacement");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn round10_cancel_unlocked_vision_blocks_replace_and_export_publish() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let handles = cancellation_handles(worker.clone());
    let session = snap["session"].as_str().unwrap().to_owned();
    let layer = snap["layers"][0]["id"].as_str().unwrap();
    let mut temps = TempFileGuard::default();
    let dir = std::env::temp_dir();
    let source = temps.path(&dir, "round10-source", "png");
    let dest = temps.path(&dir, "round10-dest", "psd");
    let staged = temps.path(&dir, "round10-staged", "psd");
    std::fs::write(&dest, b"original").unwrap();
    std::fs::write(&staged, b"replacement").unwrap();
    let export = LayerExport::capture(
        &worker,
        &session,
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        None,
        layer,
        &source,
        false,
    )
    .unwrap();
    let info = handles
        .uncertain_docs
        .lock()
        .unwrap()
        .operations
        .active()
        .unwrap();
    assert!(info.pid.is_none() && worker.try_lock().is_ok());
    let outcome = std::thread::spawn(move || {
        restart_worker(handles, true, Some(&session), true, Some(info.operation_id))
    })
    .join()
    .unwrap()
    .unwrap_err();
    assert_eq!(outcome, "OPERATION_CANCELLED");
    assert_eq!(
        worker.lock().unwrap().status().session.as_deref(),
        snap["session"].as_str()
    );
    let seq = worker.lock().unwrap().exchange_seq();
    let err = export
        .request(
            "layer.replacePixels",
            json!({"layerId":layer,"path":source}),
        )
        .unwrap_err();
    assert!(err.contains("CANCELLED"), "{err}");
    assert_eq!(worker.lock().unwrap().exchange_seq(), seq);
    assert!(export
        .operation
        .publish(&staged, &dest)
        .unwrap_err()
        .contains("CANCELLED"));
    assert_eq!(std::fs::read(dest).unwrap(), b"original");
}

#[test]
fn real_worker_fable_round8_lut_as_new_layer_and_mask_dimension_guard() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let dir = std::env::temp_dir().join(unique_work_stem("r8-real-worker"));
    std::fs::create_dir_all(&dir).unwrap();

    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "width": 32, "height": 32, "background": "transparent" }),
        )
        .expect("create doc");
    let doc = created["data"]["document"].as_str().unwrap().to_string();
    let inc = created["data"]["incarnation"].as_u64().unwrap();
    let lid = created["data"]["snapshot"]["layers"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Fill photo layer bright red (#ff2010) and attach a dark gray mask
    assert_eq!(
        host.request(
            "layer.fill",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": lid, "colorHex": "#ff2010" })
        )
        .unwrap()
        .0["ok"],
        true
    );
    assert_eq!(
        host.request(
            "mask.add",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": lid, "mode": "white" })
        )
        .unwrap()
        .0["ok"],
        true
    );
    let dark_mask = [40u8, 40, 40, 255].repeat(32 * 32);
    let mask_file = dir.join("dark_mask.rgba");
    std::fs::write(&mask_file, &dark_mask).unwrap();
    assert_eq!(
            host.request(
                "layer.replacePixels", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "path": mask_file, "raw": true, "bitDepth": 8, "width": 32, "height": 32 }),
            ).unwrap().0["ok"],
            true
        );

    // Read back the committed mask pixels before testing the wrong-size guard
    let before_mask_p = dir.join("before_mask.rgba");
    assert_eq!(
            host.request(
                "layer.exportPng", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "path": before_mask_p, "mask": true, "asRgba": true, "raw": true, "bitDepth": 8 }),
            ).unwrap().0["ok"],
            true
        );
    let before_px = std::fs::read(&before_mask_p).unwrap();

    // 1. LUT with asNewLayer:true (even if component:"mask" is sent!) must grade the PHOTO layer,
    //    NOT create a gray layer from the mask!
    let (lut_new, _, _) = host
            .request(
                "layer.applyLut", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "preset": "fuji-velvia", "strength": 0.9, "asNewLayer": true }),
            )
            .expect("lut as new layer");
    assert_eq!(lut_new["ok"], true, "{lut_new}");
    let new_id = lut_new["data"]["layerId"].as_str().unwrap().to_string();
    let new_rgba_p = dir.join("new_lut_layer.rgba");
    assert_eq!(
        host.request(
            "layer.exportPng",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": new_id, "path": new_rgba_p, "raw": true, "bitDepth": 8 }),
        )
        .unwrap()
        .0["ok"],
        true
    );
    let new_px = std::fs::read(&new_rgba_p).unwrap();
    // Graded red photo has strong R > 180 and R >> B (not gray from the mask!)
    assert!(
        new_px[0] > 180 && new_px[0] > new_px[2] + 100,
        "expected graded red photo, got {:?}",
        &new_px[..4]
    );

    // 2. Mask replacePixels with mismatched buffer size (16x16 on 32x32 mask) must fail cleanly
    //    and leave the 32x32 mask completely unmodified (never overwrite a corner!).
    let wrong_size = [255u8, 255, 255, 255].repeat(16 * 16);
    let wrong_path = dir.join("wrong_mask.rgba");
    std::fs::write(&wrong_path, &wrong_size).unwrap();
    let (bad_rep, _, _) = host
            .request(
                "layer.replacePixels", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "path": wrong_path, "raw": true, "bitDepth": 8, "width": 16, "height": 16 }),
            )
            .expect("wrong-size mask replace");
    assert_eq!(
        bad_rep["ok"], false,
        "wrong-size mask replacePixels must fail: {bad_rep}"
    );
    assert_eq!(bad_rep["error"]["code"], "INVALID_ARGUMENT");
    let check_mask_p = dir.join("check_mask.rgba");
    assert_eq!(
            host.request(
                "layer.exportPng", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "path": check_mask_p, "mask": true, "asRgba": true, "raw": true, "bitDepth": 8 }),
            ).unwrap().0["ok"],
            true
        );
    let check_px = std::fs::read(&check_mask_p).unwrap();
    assert_eq!(
        check_px, before_px,
        "rejected wrong-size mask replacePixels must leave mask untouched"
    );

    // 3. UTF-16LE XMP staged from PSD actually loads through document.finalizeImport and survives JPEG export!
    let xmp_str = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round8WorkerUTF16</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta><?xpacket end='w'?>";
    let mut utf16le_nobom = Vec::new();
    for u in xmp_str.encode_utf16() {
        utf16le_nobom.extend_from_slice(&u.to_le_bytes());
    }
    let psd_path = dir.join("utf16_worker.psd");
    let mut psd = Vec::new();
    psd.extend_from_slice(b"8BPS");
    psd.extend_from_slice(&1u16.to_be_bytes());
    psd.extend_from_slice(&[0u8; 6]);
    psd.extend_from_slice(&3u16.to_be_bytes());
    psd.extend_from_slice(&2u32.to_be_bytes());
    psd.extend_from_slice(&2u32.to_be_bytes());
    psd.extend_from_slice(&8u16.to_be_bytes());
    psd.extend_from_slice(&3u16.to_be_bytes());
    psd.extend_from_slice(&0u32.to_be_bytes());
    let mut res = Vec::new();
    res.extend_from_slice(b"8BIM");
    res.extend_from_slice(&1060u16.to_be_bytes());
    res.extend_from_slice(&[0u8, 0u8]);
    res.extend_from_slice(&(utf16le_nobom.len() as u32).to_be_bytes());
    res.extend_from_slice(&utf16le_nobom);
    if utf16le_nobom.len() % 2 == 1 {
        res.push(0);
    }
    psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
    psd.extend_from_slice(&res);
    psd.extend_from_slice(&0u32.to_be_bytes());
    psd.extend_from_slice(&0u16.to_be_bytes());
    psd.extend_from_slice(&[180u8; 12]);
    std::fs::write(&psd_path, &psd).unwrap();
    let imported = formats::prepare_external_import(&psd_path, &dir).expect("PSD import");
    let xmp_path = imported.xmp_path.expect("UTF-16 XMP must be staged");
    let (fin, _, _) = host
        .request(
            "document.finalizeImport",
            Some(&doc),
            Some(inc),
            None,
            json!({ "xmpPath": xmp_path, "sourcePath": psd_path }),
        )
        .expect("finalizeImport UTF-16 XMP");
    assert_eq!(
        fin["ok"], true,
        "worker must accept normalized UTF-16 XMP: {fin}"
    );
    let jpg_out = dir.join("round8_utf16_out.jpg");
    let (exp, _, _) = host
        .request(
            "document.exportImage",
            Some(&doc),
            Some(inc),
            None,
            json!({ "destPath": jpg_out, "format": "jpeg", "quality": 90 }),
        )
        .expect("export JPEG with UTF-16 XMP");
    assert_eq!(exp["ok"], true, "export JPEG failed: {exp}");
    let jpg_bytes = std::fs::read(&jpg_out).unwrap();
    assert!(
        jpg_bytes
            .windows(b"Round8WorkerUTF16".len())
            .any(|w| w == b"Round8WorkerUTF16"),
        "UTF-16 XMP creator tag must reach exported JPEG"
    );

    let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
    let _ = std::fs::remove_dir_all(&dir);

    // 4. Cancel-pill restart path (`cancel_active_only: true`) must NOT kill or restart an idle worker!
    let pid_before = host.status().pid;
    let uncertain_docs = host.uncertain_docs.clone();
    let handles = AsyncHandles {
        worker: Arc::new(Mutex::new(host)),
        agent: Arc::new(agent_server::AgentServerManager::new()),
        uncertain_docs,
    };
    let idle_err = restart_worker(handles.clone(), true, None, true, None).unwrap_err();
    assert_eq!(idle_err, "NO_ACTIVE_REQUEST");
    assert_eq!(
        handles.worker.lock().unwrap().status().pid,
        pid_before,
        "idle worker must stay alive"
    );
}
