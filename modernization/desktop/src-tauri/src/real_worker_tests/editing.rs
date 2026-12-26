// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn wave18_duplicate_rejection_reports_restored_preview() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let layer = &snap["layers"][0]["id"];
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"layerId":layer,"mode":"multiply","preview":true}),
    );
    let (mut batch, _) = ProtectedBatch::begin_bound(
        &worker,
        snap["session"].as_str(),
        snap["document"].as_str().unwrap(),
        1,
        None,
    )
    .unwrap();
    // Force an ordinary native rejection after run_with_damage restores the preview.
    let duplicate = batch
        .dispatch("layer.duplicate", &json!({"layerId":layer, "dx":50000}))
        .unwrap();
    assert_eq!(
        duplicate["error"]["code"], "INVALID_ARGUMENT",
        "{duplicate}"
    );
    let stamp = restoration_stamp(&duplicate).unwrap();
    let sent = std::cell::Cell::new(false);
    let result = reject_vision_duplicate(batch, duplicate, |event| {
        assert!(worker.try_lock().is_ok());
        let AgentDocumentEvent::Updated {
            snapshot,
            dirty: None,
            count: 0,
            restored_at,
        } = event
        else {
            panic!("missing preview restoration")
        };
        assert_eq!(restored_at, Some(stamp));
        assert_eq!(snapshot["layers"][0]["mode"], snap["layers"][0]["mode"]);
        sent.set(true);
    });
    assert!(result.is_err() && sent.get());
}

#[test]
fn rfc_001_rename_preserves_last_layer_in_batch() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"width": 64, "height": 64}),
        )
        .expect("create fixture document");
    assert_eq!(created["ok"], true, "{created}");
    let doc = created["data"]["document"].as_str().unwrap();
    let inc = created["data"]["incarnation"].as_u64().unwrap();
    let steps = [
        json!({"command": "layer.create", "arguments": {"name": "Base"}}),
        json!({"command": "layer.create", "arguments": {"name": "Highlights"}}),
        json!({"command": "layer.rename", "arguments": {"layerId": "Base", "name": "Shadows"}}),
        json!({"command": "layer.setVisibility", "arguments": {"layerId": "$lastLayer", "visible": false}}),
    ];
    let worker = Arc::new(Mutex::new(host));
    let out = execute_agent_steps_core(
        &worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        doc,
        inc,
        &steps,
        "external-agent",
        true,
        None,
        created["session"].as_str(),
        None,
        |_| {},
    )
    .expect("execute rename fixture");
    let results = out["results"].as_array().unwrap();
    assert_eq!(results.len(), 4);
    assert!(results.iter().all(|step| step["ok"] == true), "{results:?}");
    let base = results[0]["data"]["layerId"].as_str().unwrap();
    let highlights = results[1]["data"]["layerId"].as_str().unwrap();
    assert_ne!(base, highlights);
    assert_eq!(results[2]["data"], json!({}));
    let snapshot = fetch_document_snapshot(&worker, doc, inc).unwrap();
    let layers = snapshot["layers"].as_array().unwrap();
    for (id, name, visible) in [(base, "Shadows", true), (highlights, "Highlights", false)] {
        let layer = layers
            .iter()
            .find(|l| l["id"] == id)
            .expect("created layer");
        assert_eq!(layer["name"], name);
        assert_eq!(layer["visible"], visible);
    }
}

#[test]
fn wave3_raw_paste_rejects_invalid_buffers_before_editing() {
    let (worker, snap) = wave2_document(json!({"width":4, "height":2}));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "bad-studio", "rgba");
    for (depth, len) in [(8, 31), (16, 65), (24, 96), (32, 127)] {
        std::fs::write(&path, vec![0; len]).unwrap();
        let args = json!({"raw":true,"bitDepth":depth,"path":path,"width":4,"height":2});
        let env = worker
            .lock()
            .unwrap()
            .request(
                "layer.pastePng",
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                None,
                args,
            )
            .unwrap()
            .0;
        assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
    }
    let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["revision"], snap["revision"]);
    assert_eq!(after["snapshot"]["history"], snap["history"]);
}

#[test]
fn wave2_raw_deep_rgba_and_mask_keep_fractional_samples() {
    let (worker, snap) = wave2_document(json!({"width":4,"height":2,"precision":"float-linear"}));
    let id = &snap["layers"][0]["id"];
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let mut temps = TempFileGuard::default();
    let raw = temps.path(&std::env::temp_dir(), "nc-deep", "rgba");
    let png = temps.path(&std::env::temp_dir(), "nc-deep", "png");
    let sample = || {
        request(
            "color.sample",
            json!({"scope":"layer","layerId":id,"x":0,"y":0}),
        )["documentRgba"][0]
            .as_f64()
            .unwrap()
    };
    let replace = |depth| {
        request(
            "layer.replacePixels",
            json!({"layerId":id,"path":raw,"width":4,"height":2,"bitDepth":depth,"raw":true}),
        )
    };
    std::fs::write(
        &raw,
        [1.25_f32, 0.25, 0.0, 1.0]
            .repeat(8)
            .into_iter()
            .flat_map(f32::to_ne_bytes)
            .collect::<Vec<_>>(),
    )
    .unwrap();
    replace(32);
    assert!((sample() - 1.25).abs() < 0.001);
    request(
        "layer.applyLut",
        json!({"layerId":id,"preset":"matte-film","asNewLayer":false,"strength":0.01}),
    );
    assert!(sample() > 1.2);
    std::fs::write(
        &raw,
        [30001_u16, 30001, 30001, 65535]
            .repeat(8)
            .into_iter()
            .flat_map(u16::to_ne_bytes)
            .collect::<Vec<_>>(),
    )
    .unwrap();
    replace(16);
    assert!((sample() - 30001.0 / 65535.0).abs() < 0.00002);
    request(
        "layer.exportPng",
        json!({"layerId":id,"path":png,"bitDepth":16}),
    );
    request("mask.fromPng", json!({"layerId":id, "path":png}));
    request(
        "layer.exportPng",
        json!({"layerId":id,"path":raw,"mask":true,"raw":true,"bitDepth":16}),
    );
    let mask = std::fs::read(raw).unwrap();
    assert!(u16::from_ne_bytes([mask[0], mask[1]]).abs_diff(30001) <= 1);
}

#[test]
fn wave2_invalid_layer_id_array_types() {
    let (worker, snap) = wave2_document(json!({"width":32,"height":32}));
    for command in ["layer.align", "layer.groupSelected", "layer.mergeSelected"] {
        let env = worker
            .lock()
            .unwrap()
            .request(
                command,
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                None,
                json!({"alignment":"left","layerIds":[{}]}),
            )
            .unwrap()
            .0;
        assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
    }
}

#[test]
fn wave2_gradient_keeps_u16_levels() {
    let (worker, snap) =
        wave2_document(json!({"width":2000,"height":16,"precision":"u16-non-linear"}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let id = &snap["layers"][0]["id"];
    let mut temps = TempFileGuard::default();
    let png = temps.path(&std::env::temp_dir(), "nc-gradient", "png");
    let input = image::ImageBuffer::from_fn(2000, 16, |x, _| {
        let v = (x * 65535 / 1999) as u16;
        image::Rgba([v, v, v, 65535])
    });
    input.save(&png).unwrap();
    request("layer.replacePixels", json!({"layerId":id,"path":png}));
    let levels = |layer: &Value, stage: &str| {
        request(
            "layer.exportPng",
            json!({"layerId":layer,"path":png,"preserveDepth":true}),
        );
        let img = image::open(&png).unwrap();
        assert_eq!(img.color(), image::ColorType::Rgba16);
        let distinct: std::collections::HashSet<_> = img
            .to_rgba16()
            .rows()
            .next()
            .unwrap()
            .map(|p| p[0])
            .collect();
        assert!(
            distinct.len() > 1000,
            "{stage}: only {} levels",
            distinct.len()
        );
    };
    levels(id, "before");
    let adj = request(
        "layer.addAdjustment",
        json!({"afterLayerId":id,
            "kind":"exposure","clipToBelow":true}),
    );
    levels(&adj["layerId"], "adjustment backdrop");
    let fx = request(
        "layer.applyStyle",
        json!({"layerId":id, "styles":{"gradientOverlay":{
            "enabled":true, "angle":0, "opacity":1, "startColor":"#000000", "endColor":"#ffffff"}}}),
    );
    levels(&fx["fxLayerId"], "FX gradient");
    let pasted = request("layer.pastePng", json!({"path":png}));
    levels(&pasted["layerId"], "paste");
    request("select.all", json!({}));
    let copy = request("layer.viaCopy", json!({"layerId":id}));
    levels(&copy["layerId"], "viaCopy");
    let freq = request(
        "image.frequencySeparation",
        json!({"layerId":copy["layerId"]}),
    );
    let low = &freq["lowLayerId"];
    levels(low, "frequency separation");
    request(
        "layer.applyLut",
        json!({"layerId":low,"preset":"matte-film","strength":0.01,"asNewLayer":false}),
    );
    levels(low, "LUT");
    let cut = request("layer.viaCopy", json!({"layerId":id, "cut":true}));
    levels(&cut["layerId"], "viaCut");
}

#[test]
fn wave2_atomic_opacity_requires_finite_number() {
    let mut host = WorkerHost::new();
    for value in [
        Value::Null,
        json!("0.8"),
        json!(false),
        json!(f64::NAN),
        json!(f64::INFINITY),
    ] {
        let err = dispatch_native_step(
            &mut host,
            "unused",
            1,
            None,
            None,
            "opacity.commit",
            &json!({"layerId":"layer-1","opacity":value}),
        )
        .unwrap_err();
        assert!(err.contains("finite"), "{err}");
    }
    assert!(dispatch_native_step(
        &mut host,
        "unused",
        1,
        None,
        None,
        "opacity.commit",
        &json!({"layerId":"layer-1"})
    )
    .unwrap_err()
    .contains("finite"));
}

#[test]
fn wave1_locks_and_text_rasterization_are_undo_safe() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let id = &snap["layers"][0]["id"];
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let locked = |cmd, args| {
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
        assert_eq!(env["error"]["code"], "TARGET_LOCKED", "{cmd}: {env}");
    };
    let lock = |component, value| {
        request(
            "layer.setLockContent",
            json!({"layerId":id,"component":component,"locked":value}),
        )
    };
    request("mask.add", json!({"layerId":id}));
    lock("mask", true);
    locked("mask.invert", json!({"layerId":id}));
    locked("mask.delete", json!({"layerId":id}));
    locked("mask.add", json!({"layerId":id,"replace":true}));
    locked(
        "mask.fromPng",
        json!({"layerId":id,"path":std::env::temp_dir()}),
    );
    lock("mask", false);
    lock("layer", true);
    locked("layer.delete", json!({"layerId":id}));
    locked(
        "layer.replacePixels",
        json!({"layerId":id,"path":std::env::temp_dir()}),
    );
    locked("mask.delete", json!({"layerId":id,"apply":true}));
    locked(
        "layer.applyLut",
        json!({"layerId":id,"preset":"matte-film","asNewLayer":false}),
    );
    let new = request(
        "layer.applyLut",
        json!({"layerId":id,"preset":"matte-film","asNewLayer":true}),
    );
    assert_eq!(new["snapshot"]["layers"][0]["lockContent"], false);
    let text = request(
        "text.create",
        json!({"content":"Wave","size":16,"x":1,"y":1}),
    );
    let tid = &text["layerId"];
    assert_eq!(text["snapshot"]["layers"][0]["kind"], "text");
    let lut = request(
        "layer.applyLut",
        json!({"layerId":tid,"preset":"matte-film","asNewLayer":false}),
    );
    assert_eq!(lut["snapshot"]["layers"][0]["kind"], "layer");
    let restored = request("history.undo", json!({}));
    assert_eq!(restored["snapshot"]["layers"][0]["kind"], "text");
    let path = std::env::temp_dir().join(format!(
        "nc-text-{}.rgba",
        snap["session"].as_str().unwrap()
    ));
    std::fs::write(&path, [255u8; 16]).unwrap();
    let replaced = request(
        "layer.replacePixels",
        json!({"layerId":tid,"path":path,"raw":true,"width":2,"height":2}),
    );
    std::fs::remove_file(path).unwrap();
    assert_eq!(replaced["snapshot"]["layers"][0]["kind"], "layer");
    assert_eq!(replaced["snapshot"]["layers"][0]["id"], *tid);
    assert_eq!(
        request("history.undo", json!({}))["snapshot"]["layers"][0]["kind"],
        "text"
    );
}

#[test]
fn wave1_group_mask_crops_document_at_child_offset() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let req = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let group = req("layer.create", json!({"kind":"group"}));
    let gid = &group["layerId"];
    let child = req("layer.create", json!({"parentId":gid,"position":0}));
    let lid = &child["layerId"];
    let path = std::env::temp_dir().join(format!(
        "nc-group-{}.png",
        snap["session"].as_str().unwrap()
    ));
    std::fs::write(&path, formats::encode_rgba_png(4, 3, &[255; 48])).unwrap();
    req("layer.replacePixels", json!({"layerId":lid, "path":path}));
    req("layer.translate", json!({"layerId":lid,"dx":13,"dy":19}));
    let mut rgba = vec![0u8; 64 * 64 * 4];
    for p in rgba.chunks_exact_mut(4) {
        p[3] = 255;
    }
    rgba[(19 * 64 + 13) * 4..(19 * 64 + 15) * 4].fill(255);
    std::fs::write(&path, formats::encode_rgba_png(64, 64, &rgba)).unwrap();
    req("mask.fromPng", json!({"layerId":gid,"path":path}));
    let out = req(
        "layer.exportPng",
        json!({"layerId":gid,"mask":true,"raw":true,"path":path}),
    );
    assert_eq!((out["x"].as_i64(), out["y"].as_i64()), (Some(13), Some(19)));
    assert_eq!(
        std::fs::read(&path).unwrap(),
        [255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    );
    std::fs::remove_file(path).unwrap();
}

#[test]
fn non_creating_layer_commands_preserve_last_layer_alias() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let original = &snap["layers"][0]["id"];
    let steps = [
        json!({"command":"layer.create","arguments":{"name":"Transparent"}}),
        json!({"command":"layer.pickAt","arguments":{"x":4,"y":4},"saveAs":"picked"}),
        json!({"command":"layer.rasterize","arguments":{"layerId":"picked"}}),
        json!({"command":"layer.rename","arguments":{"layerId":"$lastLayer","name":"Created layer"}}),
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
    let results = &out["results"];
    assert_eq!(&results[1]["data"]["layerId"], original);
    assert_eq!(&results[2]["data"]["layerId"], original);
    let layers = out["snapshot"]["layers"].as_array().unwrap();
    assert_eq!(
        layers
            .iter()
            .find(|l| l["id"] == results[0]["data"]["layerId"])
            .unwrap()["name"],
        "Created layer"
    );
    assert_eq!(
        layers.iter().find(|l| &l["id"] == original).unwrap()["name"],
        "Unsaved user edit"
    );
}

#[test]
fn vision_conflict_and_auto_name_guard_preserve_intervening_user_edits() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let session = snap["session"].as_str().unwrap();
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let dir = std::env::temp_dir().join(unique_work_stem("nc-vision"));
    let conflicts = dir.join("conflicts");
    std::fs::create_dir(&dir).unwrap();
    let mut temps = TempFileGuard::default();
    let source = temps.path(&dir, "source", "png");
    let export =
        LayerExport::capture(&worker, session, doc, inc, None, id, &source, false).unwrap();
    assert_eq!(export.revision, snapshot_revision(&snap).unwrap());
    let edited = protected_test_request(
        &worker,
        &snap,
        "layer.rename",
        json!({"layerId":id,"name":"Intervening edit"}),
    );
    let error =
        ProtectedBatch::begin_bound(&worker, Some(session), doc, inc, Some(export.revision))
            .err()
            .expect("must reject stale auto-name batch");
    assert_eq!(
        error,
        "STALE_REVISION: Document changed while background operation was running"
    );
    let result = temps.path(&dir, "processed", "png");
    formats::write_rgba_png(&result, 2, 2, &[255; 16]).unwrap();
    let stale = commit_local_vision(
        &export,
        &conflicts,
        &result,
        json!({"engine":"test"}),
        id,
        "auto-enhance",
        false,
        None,
        None,
        |_| unreachable!(),
    )
    .unwrap();
    let conflict = &stale["staleConflict"];
    assert_eq!(stale["envelope"]["error"]["code"], "STALE_REVISION");
    assert_eq!(conflict["session"], session);
    assert_eq!(conflict["baseRevision"], export.revision);
    assert_eq!(conflict["currentRevision"], edited["snapshot"]["revision"]);
    assert_eq!(conflict["isMask"], false);
    let path = Path::new(conflict["candidatePath"].as_str().unwrap());
    assert!(path.is_file() && !result.exists());
    let place = |expected: &str, layer: &str, action: &str| {
        resolve_vision_conflict_core(
            |_| unreachable!(),
            &worker,
            &conflicts,
            "place-as-layer",
            doc,
            inc,
            expected,
            layer,
            action,
            path,
            false,
        )
    };
    assert!(place("wrong-session", id, "auto-enhance")
        .unwrap_err()
        .starts_with("STALE_SESSION:"));
    assert!(path.is_file());
    let current = fetch_document_snapshot(&worker, doc, inc).unwrap();
    assert_eq!(current["revision"], edited["snapshot"]["revision"]);
    assert_eq!(current["layers"], edited["snapshot"]["layers"]);
    let placed = place(session, id, "auto-enhance").unwrap();
    assert!(!path.exists());
    let layers = placed["envelope"]["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap();
    assert_eq!(layers.len(), 2);
    assert!(layers
        .iter()
        .any(|l| l["name"] == "AI auto-enhance Result" && l["id"] != id));
    let original = layers.iter().find(|l| l["id"] == id).unwrap();
    assert_eq!(original["name"], "Intervening edit");
    assert_eq!(original["width"], snap["layers"][0]["width"]);

    std::fs::copy(&source, path).unwrap();
    let masked = place(session, id, "lift-subject").unwrap();
    let layers = masked["envelope"]["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap();
    assert_eq!(layers.len(), 3);
    assert!(layers.iter().any(|l| l["id"] != id && l["hasMask"] == true));
    assert!(layers
        .iter()
        .any(|l| l["id"] == id && l["hasMask"] == false));
    assert!(!path.exists());

    std::fs::copy(&source, path).unwrap();
    let matte = place(session, "layer-999999", "select-sky").unwrap();
    let layers = matte["envelope"]["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap();
    assert!(layers.iter().any(|l| l["name"] == "AI Matte Result"));
    assert!(!path.exists());
    drop(temps);
    assert!(!source.exists());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn atomic_filter_and_opacity_shortcuts_chain_revisions_and_undo_together() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let layer = &snap["layers"][0]["id"];
    let path = std::env::temp_dir().join(format!(
        "nc-layer-{}.png",
        snap["session"].as_str().unwrap()
    ));
    let export = protected_test_request(
        &worker,
        &snap,
        "layer.exportPng",
        json!({"layerId":layer, "path":path}),
    );
    std::fs::remove_file(path).unwrap();
    assert_eq!(export["revision"], snap["revision"]);
    let error = rejected_atomic_batch(
        &worker,
        &snap,
        &[
            json!({"command":"filter.commitLive","arguments":{
                "layerId":layer,"operation":"gegl:exposure","properties":{"exposure":0.5}
            }}),
            json!({"command":"opacity.commit","arguments":{"layerId":layer,"opacity":0.4}}),
            json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}),
        ],
    );
    assert!(
        error.contains("Step 3") && error.contains("undid 2"),
        "{error}"
    );
    let current = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    let after = &current["snapshot"];
    assert_eq!(after["history"]["undoDepth"], 1);
    assert_eq!(after["layers"][0]["opacity"], snap["layers"][0]["opacity"]);
    assert_eq!(after["layers"][0]["filters"], snap["layers"][0]["filters"]);
}

#[test]
fn wave16_conflict_mask_keeps_duplicate_restoration() {
    // The duplicate includes restoration details, so its ordinary frame
    // is larger than the mask's. Pad only the latter's echoed request ID.
    let (worker, snap) = near_limit_document(3000);
    worker.lock().unwrap().pad_request_id = Some(("mask.fromPng", 4096));
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}),
    );
    let dir = std::env::temp_dir().join(unique_work_stem("conflict"));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("matte.png");
    image::RgbaImage::new(8, 8).save(&path).unwrap();
    let stamp = std::cell::Cell::new(None);
    let result = resolve_vision_conflict_core(
        |event| {
            if let AgentDocumentEvent::Uncertain {
                restored_at,
                exchange_seq,
                ..
            } = event
            {
                stamp.set(Some((restored_at, exchange_seq)));
            }
        },
        &worker,
        &dir,
        "place-as-layer",
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        snap["session"].as_str().unwrap(),
        snap["layers"][0]["id"].as_str().unwrap(),
        "lift-subject",
        &path,
        false,
    );
    assert!(result.is_err_and(|err| err.contains("FRAME_TOO_LARGE")));
    let (restored, failed) = stamp.get().unwrap();
    assert_eq!(restored.unwrap().1 + 1, failed.unwrap());
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wave15_vision_mask_preserves_uncertain_commit() {
    let (worker, snap) = near_limit_document(24);
    assert_eq!(snap["dirty"], false);
    let mut temps = TempFileGuard::default();
    let dir = std::env::temp_dir();
    let path = temps.path(&dir, "wave15-matte", "png");
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let export = LayerExport::capture(
        &worker,
        snap["session"].as_str().unwrap(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        None,
        id,
        &path,
        false,
    )
    .unwrap();
    let mut notified = false;
    let result = commit_local_vision(
        &export,
        &dir,
        &path,
        json!({}),
        id,
        "lift-subject",
        false,
        None,
        None,
        |event| {
            let AgentDocumentEvent::Uncertain {
                document,
                incarnation,
                session,
                code,
                exchange_seq,
                ..
            } = event
            else {
                panic!("expected uncertain outcome")
            };
            assert_eq!(
                (document, incarnation, session),
                (export.document, export.incarnation, export.session.as_str())
            );
            assert_eq!(code, "FRAME_TOO_LARGE");
            assert!(exchange_seq.is_some());
            notified = true;
        },
    )
    .unwrap();
    assert!(notified);
    assert_eq!(result["envelope"]["uncertainOutcome"], true);
    assert_eq!(
        result["envelope"]["requestDocument"]["session"],
        snap["session"]
    );
    let history = protected_test_request(&worker, &snap, "history.list", json!({}));
    assert_eq!(history["undo"].as_array().unwrap().len(), 1);
}

#[test]
fn atomic_batch_rollback_uses_exact_undo_depth_and_preserves_user_edits_after_noops() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "AtomicRollbackTest", "width": 64, "height": 64, "fill": "white" }),
        )
        .expect("create doc");
    assert_eq!(created["ok"], true);
    let doc_id = created["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
    let layer_id = created["data"]["snapshot"]["layers"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // User performs an edit BEFORE any agent batch runs: rename layer -> undoDepth becomes 1
    let (renamed, _, _) = host
        .request(
            "layer.rename",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": layer_id, "name": "User Precious Name" }),
        )
        .expect("user rename");
    assert_eq!(renamed["ok"], true);
    assert_eq!(
        renamed["data"]["snapshot"]["history"]["undoDepth"],
        json!(1)
    );

    let worker_arc = Arc::new(Mutex::new(host));
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let work_dir = std::env::temp_dir().join("nc-atomic-rollback-test");

    // Case 1 (tester's exact sequence): no-op setVisibility(same value) + read-only export.estimateSize + failing step
    let steps_noop_then_fail = vec![
        json!({ "command": "layer.setVisibility", "arguments": { "layerId": layer_id, "visible": true } }),
        json!({ "command": "export.estimateSize", "arguments": { "format": "png" } }),
        json!({ "command": "layer.rename", "arguments": { "layerId": "does-not-exist", "name": "Fail" } }),
    ];
    let res1 = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_id,
        inc,
        &steps_noop_then_fail,
        "external-agent",
        true,
        None,
        created["session"].as_str(),
        None,
        |_| {},
    );
    assert!(res1.is_err(), "failing atomic batch must return Err");

    let snap1 = fetch_document_snapshot(&worker_arc, &doc_id, inc).expect("snap1");
    assert_eq!(
        snap1["history"]["undoDepth"],
        json!(1),
        "No-op steps must NOT cause rollback to undo the user's own edit!"
    );
    assert_eq!(
        snap1["layers"][0]["name"],
        json!("User Precious Name"),
        "User's layer rename must remain intact after no-op + fail rollback!"
    );

    // Case 2: no-op + real agent rename + failing step -> rollback undoes ONLY the 1 agent rename!
    let steps_mixed_then_fail = vec![
        json!({ "command": "layer.setVisibility", "arguments": { "layerId": layer_id, "visible": true } }),
        json!({ "command": "layer.rename", "arguments": { "layerId": layer_id, "name": "Temp Agent Name" } }),
        json!({ "command": "layer.delete", "arguments": { "layerId": "nonexistent-layer" } }),
    ];
    let res2 = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_id,
        inc,
        &steps_mixed_then_fail,
        "external-agent",
        true,
        None,
        created["session"].as_str(),
        None,
        |_| {},
    );
    assert!(res2.is_err());

    let snap2 = fetch_document_snapshot(&worker_arc, &doc_id, inc).expect("snap2");
    assert_eq!(snap2["history"]["undoDepth"], json!(1));
    assert_eq!(snap2["layers"][0]["name"], json!("User Precious Name"));

    // Case 3: plugin-pipeline sandbox blocks undeclared layer.rename and rolls back cleanly without saving skills
    let res3 = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_id,
        inc,
        &[
            json!({ "command": "layer.rename", "arguments": { "layerId": layer_id, "name": "Blocked" } }),
        ],
        "plugin-pipeline",
        true,
        Some(&["document:filter".to_string()]),
        None,
        None,
        |_| {},
    );
    assert!(res3.is_err());
    assert!(res3.unwrap_err().contains("layer:write"));
    assert!(
        agent.list_skills().is_empty(),
        "Running a plugin pipeline must NEVER create saved skills"
    );
}

#[test]
fn selection_booleans_emit_exact_multi_loop_contours_for_add_subtract_holes_and_islands() {
    let mut host = WorkerHost::new();
    host.restart()
        .expect("spawn worker for selection contour test");

    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "Selection Contours", "width": 400, "height": 400 }),
        )
        .expect("create doc");
    let doc_id = created["data"]["document"].as_str().unwrap().to_string();
    let inc = created["data"]["incarnation"].as_u64().unwrap();

    // 1. Base rectangle (40, 40, 200, 200) -> 1 loop with 4 vertices (8 ints)
    let (r1, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 40, "y": 40, "width": 200, "height": 200, "mode": "replace" }),
        )
        .expect("rect replace");
    let c1 = r1["data"]["snapshot"]["selection"]["contours"]
        .as_array()
        .expect("contours array");
    assert_eq!(c1.len(), 1, "single rect should have 1 loop");
    assert_eq!(
        c1[0].as_array().unwrap().len(),
        8,
        "rect loop should have 4 vertices"
    );

    // 2. Option-Subtract an interior hole (90, 90, 100, 100) -> outer bbox unchanged,
    //    but contours MUST have 2 closed loops (outer boundary + inner hole)!
    let (r2, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 90, "y": 90, "width": 100, "height": 100, "mode": "subtract" }),
        )
        .expect("rect subtract hole");
    let sel2 = &r2["data"]["snapshot"]["selection"];
    assert_eq!(sel2["x"], json!(40));
    assert_eq!(sel2["width"], json!(200));
    let c2 = sel2["contours"].as_array().expect("contours array");
    assert_eq!(
        c2.len(),
        2,
        "subtracting an interior hole must produce 2 contour loops (outer + hole), got {c2:?}"
    );

    // 3. Shift-Add an overlapping rectangle forming an L-shape -> 1 loop with 6 vertices (12 ints)
    let _ = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 40, "y": 40, "width": 120, "height": 120, "mode": "replace" }),
        )
        .expect("reset rect");
    let (r3, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 40, "y": 100, "width": 220, "height": 100, "mode": "add" }),
        )
        .expect("rect add L-shape");
    let c3 = r3["data"]["snapshot"]["selection"]["contours"]
        .as_array()
        .expect("contours array");
    assert_eq!(c3.len(), 1, "overlapping L-shape union should be 1 loop");
    assert_eq!(
        c3[0].as_array().unwrap().len(),
        12,
        "L-shape contour must have exactly 6 vertices (12 coords), got {:?}",
        c3[0]
    );

    // 4. Shift-Add a separate disjoint island -> 2 contour loops
    let (r4, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 300, "y": 300, "width": 60, "height": 60, "mode": "add" }),
        )
        .expect("rect add island");
    let c4 = r4["data"]["snapshot"]["selection"]["contours"]
        .as_array()
        .expect("contours array");
    assert_eq!(
        c4.len(),
        2,
        "adding a disjoint island must produce 2 contour loops"
    );

    // 5. Shift+Option Intersect with a box overlapping only the island -> 1 loop
    let (r5, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 280, "y": 280, "width": 100, "height": 100, "mode": "intersect" }),
        )
        .expect("rect intersect");
    let sel5 = &r5["data"]["snapshot"]["selection"];
    assert_eq!(sel5["x"], json!(300));
    assert_eq!(sel5["width"], json!(60));
    assert_eq!(sel5["contours"].as_array().unwrap().len(), 1);
}

#[test]
fn real_worker_stamp_visible_uses_committed_pixels_during_hover() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
    let sample =
        || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
    let committed = sample();
    call(
        "layer.setMode",
        json!({"layerId":top,"mode":"multiply","preview":true}),
    );
    assert_ne!(
        sample(),
        committed,
        "the preview must visibly change the composite"
    );
    let stamp = call("layer.stampVisible", json!({}));
    assert_eq!(stamp["snapshot"]["layers"][1]["mode"], "normal");
    let pixels = call(
        "color.sample",
        json!({"x":4,"y":4,"scope":"layer","layerId":stamp["layerId"]}),
    );
    assert_eq!(pixels["documentRgba"], committed);
}

#[test]
fn real_worker_rejected_fill_reports_hover_restoration_damage() {
    assert_rejected_hover_restoration("layer.fill", "TARGET_LOCKED");
}

#[test]
fn real_worker_hover_blocks_serialization_until_restore() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let id = &snap["layers"][0]["id"];
    let dir = std::env::temp_dir().join(format!("nc-hover-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let xcf = dir.join("saved.xcf");
    let png = dir.join("image.png");
    call(
        "layer.setMode",
        json!({"layerId":id,"mode":"multiply","preview":true}),
    );
    for (cmd, args) in [
        ("document.save", json!({"destPath":xcf})),
        ("document.saveCopy", json!({"destPath":xcf})),
        (
            "document.exportImage",
            json!({"destPath":png,"format":"png"}),
        ),
        (
            "export.recipeRun",
            json!({"source":{"kind":"document"},"outputs":[{"destPath":png,"scale":1.0}]}),
        ),
        ("document.snapshot", json!({"psdMetadata":true})),
    ] {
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
        assert_eq!(env["error"]["code"], "BUSY_INTERACTION", "{cmd}: {env}");
        assert!(!xcf.exists() && !png.exists());
    }
    let restored = call("layer.setMode", json!({"restorePreview":true}));
    call(
        "document.save",
        json!({"destPath":xcf,"expectedRevision":restored["snapshot"]["revision"]}),
    );
    let opened = worker
        .lock()
        .unwrap()
        .request("document.open", None, None, None, json!({"path":xcf}))
        .unwrap()
        .0;
    assert_eq!(
        opened["data"]["snapshot"]["layers"][0]["mode"], "normal",
        "{opened}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn real_worker_hover_restores_clipping_mixed_modes_and_rejected_group_commit() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let base = &snap["layers"][0]["id"];
    let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
    call("layer.setMode", json!({"layerId":top,"mode":"screen"}));
    let before = call("layer.setClipping", json!({"layerId":top,"clipped":true}));
    let undo = &before["snapshot"]["history"]["undoDepth"];
    for mode in ["overlay", "screen"] {
        let hovered = call(
            "layer.setMode",
            json!({"layerId":top,"mode":mode,"preview":true}),
        );
        assert_eq!(hovered["snapshot"]["layers"][0]["clipped"], true);
        assert_eq!(hovered["snapshot"]["history"]["undoDepth"], *undo);
    }
    call(
        "layer.setMode",
        json!({"layerIds":[base,top],"mode":"overlay","preview":true}),
    );
    let commit = call(
        "layer.setMode",
        json!({"layerIds":[base,top],"mode":"multiply","baselineMode":"normal"}),
    );
    assert_eq!(
        commit["snapshot"]["history"]["undoDepth"],
        undo.as_u64().unwrap() + 1
    );
    assert_eq!(commit["snapshot"]["layers"][0]["clipped"], true);
    let restored = call("history.undo", json!({}));
    let layers = &restored["snapshot"]["layers"];
    assert_eq!(layers[0]["mode"], "screen");
    assert_eq!(layers[0]["clipped"], true);
    assert_eq!(layers[1]["mode"], "normal");
    let group = call("layer.create", json!({"kind":"group","name":"Group"}))["layerId"].clone();
    call("layer.setMode", json!({"layerId":group,"mode":"normal"}));
    for preview in [None, Some(false)] {
        call(
            "layer.setMode",
            json!({"layerId":group,"mode":"multiply","preview":true}),
        );
        let mut args = json!({"layerId":group,"layerIds":[group,top],"mode":"pass-through"});
        if let Some(value) = preview {
            args["preview"] = json!(value);
        }
        let rejected = worker
            .lock()
            .unwrap()
            .request(
                "layer.setMode",
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                None,
                args,
            )
            .unwrap()
            .0;
        assert_eq!(rejected["error"]["code"], "INVALID_ARGUMENT", "{rejected}");
        let after = call("document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["layers"][0]["id"], group);
        assert_eq!(after["snapshot"]["layers"][0]["mode"], "normal");
    }
}

#[test]
fn wave6_outpaint_overflow_and_instance_lock_checks() {
    // 1. outpaint_border rejects integer overflow and >128 MP allocations cleanly without panicking!
    let src = vec![255u8; 4 * 4 * 4];
    assert!(outpaint_border(
        &|| Ok(()),
        &src,
        (4, 4),
        (4, 4),
        (usize::MAX, 2),
        (0, 0),
        (0, 0)
    )
    .is_err());
    assert!(outpaint_border(
        &|| Ok(()),
        &src,
        (4, 4),
        (4, 4),
        (20000, 20000),
        (0, 0),
        (0, 0)
    )
    .is_err());

    // 2. AppInstanceLock holds exclusive cross-process OS lock and detects secondary instance
    let dir = std::env::temp_dir().join(format!("nc-wave6-lock-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let first = recovery::AppInstanceLock::try_acquire(&dir).expect("acquire first lock");
    assert!(first.is_some());
    assert!(!recovery::is_secondary_instance());
    let second = recovery::AppInstanceLock::try_acquire(&dir).expect("attempt second lock");
    assert!(second.is_none());
    assert!(recovery::is_secondary_instance());
    drop(first);
    let third = recovery::AppInstanceLock::try_acquire(&dir).expect("reacquire after drop");
    assert!(third.is_some());
    assert!(!recovery::is_secondary_instance());
    drop(third);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn real_worker_wave7_multi_layer_single_undo_and_mask_filter() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "width": 64, "height": 64, "background": "transparent" }),
        )
        .expect("create doc");
    assert_eq!(created["ok"], true, "{created}");
    let doc = created["data"]["document"].as_str().unwrap().to_string();
    let inc = created["data"]["incarnation"].as_u64().unwrap();
    let l1 = created["data"]["snapshot"]["layers"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let (c2, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "name": "L2", "fill": "white" }),
        )
        .expect("create L2");
    assert_eq!(c2["ok"], true);
    let l2 = c2["data"]["layerId"].as_str().unwrap().to_string();
    let (c3, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "name": "L3", "fill": "white" }),
        )
        .expect("create L3");
    assert_eq!(c3["ok"], true);
    let l3 = c3["data"]["layerId"].as_str().unwrap().to_string();
    let undo_before = c3["data"]["snapshot"]["history"]["undoDepth"]
        .as_u64()
        .unwrap();

    // 1. Multi-layer translate -> 1 undo step, both moved, 1 undo reverts both
    let (tr, _, _) = host
        .request(
            "layer.translate",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l1, "layerIds": [l1, l2], "dx": 14, "dy": -9 }),
        )
        .expect("multi translate");
    assert_eq!(tr["ok"], true, "{tr}");
    assert_eq!(
        tr["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1
    );
    let find_layer = |snap: &Value, id: &str| -> Value {
        snap["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == id)
            .cloned()
            .unwrap()
    };
    assert_eq!(find_layer(&tr["data"]["snapshot"], &l1)["offsetX"], 14);
    assert_eq!(find_layer(&tr["data"]["snapshot"], &l2)["offsetX"], 14);
    let (u1, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo translate");
    assert_eq!(find_layer(&u1["data"]["snapshot"], &l1)["offsetX"], 0);
    assert_eq!(find_layer(&u1["data"]["snapshot"], &l2)["offsetX"], 0);

    // 2. Multi-layer Alt-drag duplicate+move -> 2 new layers, 1 undo step, 1 undo removes both
    let (dup, _, _) = host
        .request(
            "layer.duplicate",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l1, "layerIds": [l1, l2], "dx": 7, "dy": 5 }),
        )
        .expect("multi duplicate");
    assert_eq!(dup["ok"], true, "{dup}");
    let dup_ids = dup["data"]["layerIds"].as_array().unwrap();
    assert_eq!(dup_ids.len(), 2);
    assert_eq!(
        dup["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1
    );
    assert_eq!(
        dup["data"]["snapshot"]["layers"].as_array().unwrap().len(),
        5
    );
    for did in dup_ids {
        assert_eq!(
            find_layer(&dup["data"]["snapshot"], did.as_str().unwrap())["offsetX"],
            7
        );
    }
    let (u2, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo dup");
    assert_eq!(
        u2["data"]["snapshot"]["layers"].as_array().unwrap().len(),
        3
    );

    // 3. Multi-layer setMode -> 1 undo step
    let (sm, _, _) = host
        .request(
            "layer.setMode",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l1, "layerIds": [l1, l2], "mode": "multiply" }),
        )
        .expect("multi setMode");
    assert_eq!(sm["ok"], true, "{sm}");
    assert_eq!(
        sm["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1
    );
    assert_eq!(find_layer(&sm["data"]["snapshot"], &l1)["mode"], "multiply");
    assert_eq!(find_layer(&sm["data"]["snapshot"], &l2)["mode"], "multiply");
    let (u3, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo setMode");
    assert_eq!(find_layer(&u3["data"]["snapshot"], &l1)["mode"], "normal");
    assert_eq!(find_layer(&u3["data"]["snapshot"], &l2)["mode"], "normal");

    // 4. Multi-layer opacity gesture -> 1 undo step
    let (ob, _, _) = host
        .request(
            "opacity.begin",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l1, "layerIds": [l1, l2] }),
        )
        .expect("multi opacity begin");
    assert_eq!(ob["ok"], true, "{ob}");
    let gid = ob["data"]["gestureId"].as_str().unwrap().to_string();
    let (ou, _, _) = host
        .request(
            "opacity.update",
            Some(&doc),
            Some(inc),
            None,
            json!({ "gestureId": gid, "opacity": 0.4 }),
        )
        .expect("multi opacity update");
    assert_eq!(ou["ok"], true);
    let (oc, _, _) = host
        .request(
            "opacity.commit",
            Some(&doc),
            Some(inc),
            None,
            json!({ "gestureId": gid }),
        )
        .expect("multi opacity commit");
    assert_eq!(oc["ok"], true, "{oc}");
    assert_eq!(
        oc["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1
    );
    assert!(
        (find_layer(&oc["data"]["snapshot"], &l1)["opacity"]
            .as_f64()
            .unwrap()
            - 0.4)
            .abs()
            < 0.02
    );
    assert!(
        (find_layer(&oc["data"]["snapshot"], &l2)["opacity"]
            .as_f64()
            .unwrap()
            - 0.4)
            .abs()
            < 0.02
    );
    let (u4, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo opacity");
    assert!(
        (find_layer(&u4["data"]["snapshot"], &l1)["opacity"]
            .as_f64()
            .unwrap()
            - 1.0)
            .abs()
            < 0.02
    );
    assert!(
        (find_layer(&u4["data"]["snapshot"], &l2)["opacity"]
            .as_f64()
            .unwrap()
            - 1.0)
            .abs()
            < 0.02
    );

    // 5. Multi-layer delete -> 1 undo step
    let (dl, _, _) = host
        .request(
            "layer.delete",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l2, "layerIds": [l2, l3] }),
        )
        .expect("multi delete");
    assert_eq!(dl["ok"], true, "{dl}");
    assert_eq!(
        dl["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap(),
        undo_before + 1
    );
    assert_eq!(
        dl["data"]["snapshot"]["layers"].as_array().unwrap().len(),
        1
    );
    let (u5, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .expect("undo delete");
    assert_eq!(
        u5["data"]["snapshot"]["layers"].as_array().unwrap().len(),
        3
    );

    // 6. Mask-targeted filter preview & commit merges into mask buffer without altering layer RGB
    let (no_mask, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 4.0, "stdDevY": 4.0 } }),
            )
            .expect("mask filter without mask");
    assert_eq!(no_mask["ok"], false);
    assert_eq!(no_mask["error"]["code"], "INVALID_TARGET");

    // Paint a sharp half-white / half-black mask on L2 (white layer)
    let dir = std::env::temp_dir().join(format!("nc-wave7-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mask_png = dir.join("half_mask.png");
    let mut mask_img = image::RgbaImage::new(64, 64);
    for y in 0..64 {
        for x in 0..64 {
            let v = if x < 32 { 255 } else { 0 };
            mask_img.put_pixel(x, y, image::Rgba([v, v, v, 255]));
        }
    }
    mask_img.save(&mask_png).unwrap();
    let (ma, _, _) = host
        .request(
            "mask.fromPng",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l2, "path": mask_png.to_string_lossy() }),
        )
        .expect("apply half mask");
    assert_eq!(ma["ok"], true, "{ma}");
    let undo_pre_mask_filter = ma["data"]["snapshot"]["history"]["undoDepth"]
        .as_u64()
        .unwrap();

    // Hide L3 and L1 so document projection equals L2 with its mask
    let _ = host.request(
        "layer.setVisibility",
        Some(&doc),
        Some(inc),
        None,
        json!({ "layerId": l3, "visible": false }),
    );
    let _ = host.request(
        "layer.setVisibility",
        Some(&doc),
        Some(inc),
        None,
        json!({ "layerId": l1, "visible": false }),
    );

    // Sample boundary pixel (32, 32): before blur it is fully masked (alpha ~ 0)
    let (s_before, _, _) = host
        .request(
            "color.sample",
            Some(&doc),
            Some(inc),
            None,
            json!({ "x": 32, "y": 32 }),
        )
        .expect("sample before mask blur");
    let alpha_before = s_before["data"]["documentRgba"][3].as_f64().unwrap();
    assert!(
        alpha_before < 0.05,
        "expected sharp unblurred mask edge alpha ~ 0, got {alpha_before}"
    );

    let (pb, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 5.0, "stdDevY": 5.0 } }),
            )
            .expect("mask blur begin");
    assert_eq!(pb["ok"], true, "{pb}");
    let pid = pb["data"]["previewId"].as_str().unwrap().to_string();
    let (pc, _, _) = host
        .request(
            "filter.commitLive",
            Some(&doc),
            Some(inc),
            None,
            json!({ "previewId": pid }),
        )
        .expect("mask blur commit");
    assert_eq!(pc["ok"], true, "{pc}");
    assert!(
        pc["data"]["snapshot"]["history"]["undoDepth"]
            .as_u64()
            .unwrap()
            > undo_pre_mask_filter
    );
    // Layer's NDE filter stack stays empty (mask filter merged into mask buffer for XCF/PSD safety)
    assert_eq!(
        find_layer(&pc["data"]["snapshot"], &l2)["filters"]
            .as_array()
            .unwrap()
            .len(),
        0
    );

    // After blurring the mask, pixel (32, 32) now has soft intermediate alpha!
    let (s_after, _, _) = host
        .request(
            "color.sample",
            Some(&doc),
            Some(inc),
            None,
            json!({ "x": 32, "y": 32 }),
        )
        .expect("sample after mask blur");
    let alpha_after = s_after["data"]["documentRgba"][3].as_f64().unwrap();
    assert!(
        alpha_after > 0.25 && alpha_after < 0.75,
        "expected blurred mask boundary alpha ~0.5, got {alpha_after}"
    );

    for locked in [true, false] {
        let changed = host
            .request(
                "layer.setLockContent",
                Some(&doc),
                Some(inc),
                None,
                json!({"layerId":l2,"component":"layer","locked":locked}),
            )
            .unwrap()
            .0;
        assert_eq!(changed["ok"], true, "{changed}");
        if locked {
            let blocked = host
                .request(
                    "filter.previewBegin",
                    Some(&doc),
                    Some(inc),
                    None,
                    json!({"component":"mask","layerId":l2,"operation":"gegl:gaussian-blur",
                           "properties":{"stdDevX":2.0,"stdDevY":2.0}}),
                )
                .unwrap()
                .0;
            assert_eq!(blocked["error"]["code"], "TARGET_LOCKED", "{blocked}");
        }
    }

    // Locked mask rejects filter.previewBegin with TARGET_LOCKED
    let _ = host.request(
        "layer.setLockContent",
        Some(&doc),
        Some(inc),
        None,
        json!({ "layerId": l2, "component": "mask", "locked": true }),
    );
    let (locked_res, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 2.0, "stdDevY": 2.0 } }),
            )
            .expect("locked mask blur");
    assert_eq!(locked_res["ok"], false);
    assert_eq!(locked_res["error"]["code"], "TARGET_LOCKED");

    // 7. Wave 7b adversarial regressions:
    // 7a. document.save refuses non-.xcf destination so recovered rasters can never overwrite a JPEG with XCF bytes!
    let bad_jpg = dir.join("original.jpg");
    let (bad_save, _, _) = host
        .request(
            "document.save",
            Some(&doc),
            Some(inc),
            None,
            json!({ "destPath": bad_jpg.to_string_lossy() }),
        )
        .expect("save non-xcf");
    assert_eq!(
        bad_save["ok"], false,
        "document.save must refuse .jpg path: {bad_save}"
    );
    assert_eq!(bad_save["error"]["code"], "INVALID_ARGUMENT");

    // 7b. Single-step dispatch_native_step opacity.commit works with layerIds ONLY (no layerId)
    let res_op_only_ids = dispatch_native_step(
        &mut host,
        &doc,
        inc,
        created["session"].as_str(),
        None,
        "opacity.commit",
        &json!({ "layerIds": [l1, l2], "opacity": 0.5 }),
    )
    .expect("opacity.commit layerIds-only");
    assert_eq!(res_op_only_ids["ok"], true, "{res_op_only_ids}");
    assert!(
        (find_layer(&res_op_only_ids["data"]["snapshot"], &l1)["opacity"]
            .as_f64()
            .unwrap()
            - 0.5)
            .abs()
            < 0.02
    );
    assert!(
        (find_layer(&res_op_only_ids["data"]["snapshot"], &l2)["opacity"]
            .as_f64()
            .unwrap()
            - 0.5)
            .abs()
            < 0.02
    );

    // 7c. Zero-drag multi-layer opacity click-release does NOT overwrite mismatched sibling layer
    let _ = dispatch_native_step(
        &mut host,
        &doc,
        inc,
        created["session"].as_str(),
        None,
        "opacity.commit",
        &json!({ "layerId": l2, "opacity": 1.0 }),
    )
    .unwrap();
    let (zb, _, _) = host
        .request(
            "opacity.begin",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l1, "layerIds": [l1, l2] }),
        )
        .unwrap();
    let zgid = zb["data"]["gestureId"].as_str().unwrap().to_string();
    let (zc, _, _) = host
        .request(
            "opacity.commit",
            Some(&doc),
            Some(inc),
            None,
            json!({ "gestureId": zgid }),
        )
        .unwrap();
    assert_eq!(zc["ok"], true);
    assert_eq!(zc["data"]["committed"], false);
    assert!(
        (find_layer(&zc["data"]["snapshot"], &l2)["opacity"]
            .as_f64()
            .unwrap()
            - 1.0)
            .abs()
            < 0.02
    );

    // 7d. Multi-layer setMode preview + baselineMode commit undoes BOTH layers cleanly
    let (mp, _, _) = host
        .request(
            "layer.setMode",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerIds": [l1, l2], "mode": "multiply", "preview": true }),
        )
        .unwrap();
    assert_eq!(mp["ok"], true);
    let (mc, _, _) = host
        .request(
            "layer.setMode",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerIds": [l1, l2], "mode": "multiply", "baselineMode": "normal" }),
        )
        .unwrap();
    assert_eq!(mc["ok"], true);
    let (mu, _, _) = host
        .request("history.undo", Some(&doc), Some(inc), None, json!({}))
        .unwrap();
    assert_eq!(find_layer(&mu["data"]["snapshot"], &l1)["mode"], "normal");
    assert_eq!(find_layer(&mu["data"]["snapshot"], &l2)["mode"], "normal");

    // 8. Vision conflict "open-as-document" preserves candidate AND clears internal staging importedPath
    let conflicts_dir = dir.join("conflicts");
    std::fs::create_dir_all(&conflicts_dir).unwrap();
    let cand = conflicts_dir.join("cand-wave7.png");
    mask_img.save(&cand).unwrap();
    let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
    let origin = host.session_id().unwrap().to_owned();
    let worker_mutex = Mutex::new(host);
    let opened = resolve_vision_conflict_core(
        |_| unreachable!(),
        &worker_mutex,
        &conflicts_dir,
        "open-as-document",
        &doc,
        inc,
        &origin,
        &l2,
        "auto-enhance",
        &cand,
        false,
    )
    .expect("open-as-document conflict resolution");
    assert_eq!(opened["ok"], true);
    assert_eq!(opened["envelope"]["ok"], true);
    assert_eq!(opened["envelope"]["data"]["snapshot"]["dirty"], true);
    assert_eq!(opened["envelope"]["data"]["snapshot"]["imported"], false);
    assert_eq!(opened["envelope"]["data"]["snapshot"]["importedPath"], "");
    assert!(
        !cand.exists(),
        "conflict staging file should be removed after opening as document"
    );
    let new_doc = opened["envelope"]["data"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let new_inc = opened["envelope"]["data"]["incarnation"].as_u64().unwrap();
    let mut worker = worker_mutex.lock().unwrap();
    let checkpoint = dir.join("conflict-copy.xcf");
    let copy = worker
        .request(
            "document.saveCopy",
            Some(&new_doc),
            Some(new_inc),
            None,
            json!({"destPath": checkpoint}),
        )
        .unwrap()
        .0;
    assert_eq!(copy["ok"], true, "{copy}");
    assert_eq!(copy["data"]["snapshot"]["dirty"], true);
    assert!(checkpoint.is_file());
    let saved = worker
        .request(
            "document.save",
            Some(&new_doc),
            Some(new_inc),
            None,
            json!({"destPath": dir.join("vision.xcf")}),
        )
        .unwrap()
        .0;
    assert_eq!(saved["data"]["snapshot"]["dirty"], false, "{saved}");
    let _ = worker.request(
        "document.close",
        Some(&new_doc),
        Some(new_inc),
        None,
        json!({}),
    );
    let _ = std::fs::remove_dir_all(&dir);
}
