// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn wave18_restart_requires_acknowledging_native_uncertainty() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let session = snap["session"].as_str().unwrap();
    let uncertain_docs = worker.lock().unwrap().uncertain_docs.clone();
    uncertain_docs
        .lock()
        .unwrap()
        .uncertain(session, "doc-1", 1, Some(17));
    let handles = AsyncHandles {
        worker: Arc::new(worker),
        uncertain_docs,
        agent: Arc::new(agent_server::AgentServerManager::new()),
    };
    let pid = handles.worker.lock().unwrap().status().pid;
    for (force, acknowledged) in [(false, None), (true, Some("retired"))] {
        let err = restart_worker(handles.clone(), force, acknowledged, false, None).unwrap_err();
        assert!(
            err.starts_with("PENDING_UNCERTAINTY: ") && err.contains("doc-1"),
            "{err}"
        );
        assert_eq!(handles.worker.lock().unwrap().status().pid, pid);
        assert_eq!(handles.uncertain_docs.lock().unwrap().pending.len(), 1);
    }
    let status = restart_worker(handles.clone(), true, Some(session), false, None).unwrap();
    assert!(status.running && status.session.as_deref() != Some(session));
    assert!(handles.uncertain_docs.lock().unwrap().pending.is_empty());
}

#[test]
fn request_bound_rejects_reused_document_after_restart() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let create = |host: &mut WorkerHost| {
        let (env, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"width": 32, "height": 32, "fill": "white"}),
            )
            .unwrap();
        assert_eq!(env["ok"], true, "{env}");
        let snapshot = &env["data"]["snapshot"];
        assert_eq!(snapshot["document"], "doc-1");
        assert_eq!(snapshot["incarnation"], 1);
        snapshot.clone()
    };
    let mut temps = TempFileGuard::default();
    let input = temps.path(&std::env::temp_dir(), "batch-input", "png");
    let output = temps.path(&std::env::temp_dir(), "batch-output", "png");
    image::RgbaImage::new(32, 32).save(&input).unwrap();
    let first = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":input}),
        )
        .unwrap()
        .0["data"]["snapshot"]
        .clone();
    assert_eq!(
        (&first["document"], &first["incarnation"]),
        (&json!("doc-1"), &json!(1))
    );
    let plan = [json!({"command":"layer.rename","arguments":{
        "layerId":first["layers"][0]["id"],"name":"Hijacked"
    }})];
    let session1 = first["session"].as_str().unwrap().to_owned();
    host.restart().unwrap();
    let second = create(&mut host);
    let second = host
        .request(
            "layer.rename",
            Some("doc-1"),
            Some(1),
            None,
            json!({"layerId":second["layers"][0]["id"],"name":"Unrelated dirty work"}),
        )
        .unwrap()
        .0["data"]["snapshot"]
        .clone();
    assert_eq!(second["dirty"], true);
    assert_ne!(host.session_id(), Some(session1.as_str()));
    assert!(second["exchangeSeq"].as_u64().unwrap() > first["exchangeSeq"].as_u64().unwrap());
    assert_eq!(first["layers"][0]["id"], second["layers"][0]["id"]);
    let err = host
        .request_bound(
            "layer.rename",
            Some(&session1),
            Some("doc-1"),
            Some(1),
            None,
            json!({"layerId": first["layers"][0]["id"], "name": "Hijacked"}),
        )
        .unwrap_err();
    assert_eq!(err.code, "STALE_SESSION");
    let worker = Arc::new(Mutex::new(host));
    // Printing, external conversion and artboards share this intermediate export.
    for format in ["png", "jpeg"] {
        let result = export_intermediate(
            &mut worker.lock().unwrap(),
            &session1,
            "doc-1",
            1,
            json!({"format":format,"destPath":output}),
        );
        assert!(result.unwrap_err().starts_with("STALE_SESSION"));
        assert!(!output.exists());
    }
    let psd = temps.path(&std::env::temp_dir(), "stale", "psd");
    let result = export_document_psd_internal(
        &worker,
        "doc-1",
        1,
        &session1,
        &psd,
        false,
        None,
        &std::env::temp_dir(),
        "unused",
    );
    assert!(result.unwrap_err().starts_with("STALE_SESSION"));
    assert!(!psd.exists());
    // A delayed live capture must stop before input staging.
    let stage = std::env::temp_dir().join(unique_work_stem("wave16-mcp"));
    for session in [None, Some(""), Some(session1.as_str())] {
        let context = McpBindingContext {
            worker: &worker,
            session,
            document: Some("doc-1"),
            incarnation: 1,
            active_layer_id: None,
            scope: Some("canvas"),
        };
        let binding = McpCanvasBinding {
            source: "full-canvas".into(),
            format: "scenario-asset".into(),
            disk_path: None,
        };
        let error = resolve_mcp_bindings(
            context,
            &stage,
            Some([("image".into(), binding)].into()),
            &mut json!({}),
        )
        .err()
        .unwrap();
        assert!(error.starts_with("STALE_SESSION:"), "{error}");
        assert!(!stage.exists());
    }
    // The same retired origin remains valid for the previous step's PNG.
    let context = McpBindingContext {
        worker: &worker,
        session: Some(&session1),
        document: Some("doc-1"),
        incarnation: 1,
        active_layer_id: None,
        scope: None,
    };
    let disk = McpCanvasBinding {
        source: "disk-file".into(),
        format: "data-uri".into(),
        disk_path: Some(input.display().to_string()),
    };
    let mut args = json!({});
    let (region, uploads, owner) = resolve_mcp_bindings(
        context,
        &stage,
        Some([("image".into(), disk)].into()),
        &mut args,
    )
    .unwrap();
    assert!(region.is_none() && uploads.is_empty());
    assert!(args["image"]
        .as_str()
        .unwrap()
        .starts_with("data:image/png;base64,"));
    drop(owner);
    std::fs::remove_dir_all(&stage).unwrap();
    let layer = first["layers"][0]["id"].as_str().unwrap();
    let error = run_vision_action_impl(
        &worker,
        &std::env::temp_dir(),
        "doc-1",
        1,
        &session1,
        layer,
        "lift-subject",
        None,
        None,
        None,
    )
    .unwrap_err();
    assert!(error.starts_with("STALE_SESSION:"), "{error}");
    for command in [
        "filter.previewBegin",
        "filter.commitLive",
        "filter.previewAbort",
    ] {
        let error = worker
            .lock()
            .unwrap()
            .request_bound(
                command,
                Some(&session1),
                Some("doc-1"),
                Some(1),
                None,
                json!({"layerId":layer,"operation":"gegl:exposure"}),
            )
            .unwrap_err();
        assert_eq!(error.code, "STALE_SESSION");
    }
    let batch = FolderBatchDocument {
        session: &session1,
        document: "doc-1",
        incarnation: 1,
    };
    for (cmd, args) in [
        (
            "document.exportImage",
            json!({"destPath":output,"format":"png"}),
        ),
        ("document.close", json!({})),
    ] {
        let error = batch.request(&worker, cmd, args).unwrap_err();
        assert!(error.starts_with("STALE_SESSION:"), "{error}");
    }
    assert!(!output.exists());
    let capture = capture_document_rgba_bound(
        &worker,
        &std::env::temp_dir(),
        "doc-1",
        1,
        Some(&session1),
        None,
    );
    assert!(capture.unwrap_err().starts_with("STALE_SESSION:"));
    let permissions = ["layer:write".to_owned()];
    for (actor, atomic, grants) in [
        ("plugin-pipeline", true, Some(permissions.as_slice())),
        ("plugin-pipeline", false, Some(permissions.as_slice())),
        ("skill-macro", false, None),
        ("ai-batch-skill", false, None),
        ("vision-llm", false, None),
    ] {
        let err = execute_agent_steps_core(
            &worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            "doc-1",
            1,
            &plan,
            actor,
            atomic,
            grants,
            Some(&session1),
            None,
            |_| unreachable!(),
        )
        .unwrap_err();
        assert!(err.contains("STALE_SESSION"), "{err}");
    }
    let mut host = worker.lock().unwrap();
    let (after, _, _) = host
        .request("document.snapshot", Some("doc-1"), Some(1), None, json!({}))
        .unwrap();
    assert_eq!(
        after["data"]["snapshot"]["layers"][0]["name"],
        second["layers"][0]["name"]
    );
    assert_eq!(after["data"]["snapshot"]["revision"], second["revision"]);
}

#[test]
fn retouch_offline_move_protected_scale_and_stale_result() {
    let (worker, doc) = wave2_document(json!({"width":64,"height":40,"background":"white"}));
    let call = |cmd, args| protected_test_request(&worker, &doc, cmd, args);
    let layer = doc["layers"][0]["id"].as_str().unwrap();
    let session = worker.lock().unwrap().session_id().unwrap().to_string();
    let mut temps = TempFileGuard::default();
    let raw = temps.path(&std::env::temp_dir(), "test-retarget", "rgba");
    let out = temps.path(&std::env::temp_dir(), "test-retarget", "bin");
    let capture = |snap: &Value| {
        LayerExport::capture(
            &worker,
            &session,
            doc["document"].as_str().unwrap(),
            doc["incarnation"].as_u64().unwrap(),
            snap["revision"].as_i64(),
            layer,
            &raw,
            true,
        )
        .unwrap()
    };
    let plan = |src: &LayerExport<'_>, edit| {
        local_retarget::prepare(
            src,
            layer,
            &raw,
            &out,
            serde_json::from_value(edit).unwrap(),
        )
        .unwrap()
    };
    call("select.rect", json!({"x":8,"y":12,"width":10,"height":10}));
    call("layer.fill", json!({"layerId":layer,"colorHex":"#ff0000"}));
    let saved = call("select.save", json!({"name":"Protect"}));
    let channel = &saved["snapshot"]["alphaChannels"][0]["id"];
    let src = capture(&saved["snapshot"]);
    let args = plan(&src, json!({"kind":"move","dx":25,"dy":0}));
    let moved = src.request("layer.applyRetarget", args.clone()).unwrap();
    assert_eq!(moved["ok"], true, "{moved}");
    assert_eq!(moved["data"]["snapshot"]["selection"]["x"], 33);
    assert_eq!(
        src.request("layer.applyRetarget", args).unwrap()["ok"],
        false
    );
    drop(src);
    let inspect = capture(&moved["data"]["snapshot"]);
    let rgba = std::fs::read(&raw).unwrap();
    assert!(rgba[4 * (16 * 64 + 12) + 1] > 235);
    assert_eq!(rgba[4 * (16 * 64 + 37) + 1], 0);
    drop(inspect);
    call("history.undo", json!({}));
    let cleared = call("select.clear", json!({}));
    let src = capture(&cleared["snapshot"]);
    let args = plan(
        &src,
        json!({"kind":"scale","width":48,"height":40,
            "protection":channel,"resizeCanvas":true}),
    );
    let scaled = src.request("layer.applyRetarget", args).unwrap();
    assert_eq!(scaled["ok"], true, "{scaled}");
    assert_eq!(scaled["data"]["snapshot"]["width"], 48);
    drop(src);
    let _inspect = capture(&scaled["data"]["snapshot"]);
    let rgba = std::fs::read(&raw).unwrap();
    assert_eq!(rgba.chunks_exact(4).filter(|p| p[1] == 0).count(), 100);
}

#[test]
fn wave3b_studio_commit_rejects_stale_revision_after_intervening_edit() {
    let (worker, snap) = wave2_document(json!({"width":4,"height":2,"background":"#000000"}));
    let dir = std::env::temp_dir();
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let export = || {
        export_studio_frame(
            &worker,
            &dir,
            snap["session"].as_str().unwrap(),
            snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(),
            id,
        )
        .unwrap()
    };
    let before = export();
    let end = 4 + u32::from_le_bytes(before[..4].try_into().unwrap()) as usize;
    let meta: Value = serde_json::from_slice(&before[4..end]).unwrap();
    assert_eq!(meta["session"], snap["session"]);
    assert_eq!(meta["revision"], snap["revision"]);
    assert_eq!(meta["linear"], false);
    let edit = protected_test_request(
        &worker,
        &snap,
        "layer.fill",
        json!({"layerId":id,"colorHex":"#ff0000"}),
    );
    let intervening = export();
    assert!(intervening.ends_with(&[255, 0, 0, 255].repeat(8)));
    assert_ne!(intervening, before);
    for name in [None, Some("Stale paste")] {
        let header = json!({"document":snap["document"], "incarnation":snap["incarnation"],
                "layerId":id, "width":meta["width"], "height":meta["height"], "bitDepth":meta["bitDepth"],
                "expectedSession":meta["session"], "baseRevision":meta["revision"], "asNewLayerName":name});
        let frame = worker::pack_binary_frame(&header, &before[end..]).unwrap();
        let (args, pixels) = unpack_studio_frame(&frame).unwrap();
        let env = commit_studio_pixels(&worker, &dir, args, pixels, |_| unreachable!()).unwrap();
        assert_eq!(env["ok"], false, "{env}");
        assert_eq!(env["error"]["code"], "STALE_REVISION");
        let (mut stale_session, pixels) = unpack_studio_frame(&frame).unwrap();
        stale_session.expected_session = "previous-worker".into();
        stale_session.base_revision = edit["snapshot"]["revision"].as_u64();
        let error = commit_studio_pixels(&worker, &dir, stale_session, pixels, |_| unreachable!())
            .unwrap_err();
        assert!(error.starts_with("STALE_SESSION"), "{error}");
        assert_eq!(export(), intervening);
    }
    let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["layers"], edit["snapshot"]["layers"]);
    assert_eq!(after["snapshot"]["history"], edit["snapshot"]["history"]);
}

#[test]
fn wave13_first_failed_activation_observes_ids_without_reviving_stale_clients() {
    let (worker, _) = wave2_document(json!({"width":16,"height":16}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |tool, args| mcp_test_call(&worker, &agent, "first", tool, args);
    let activate = "neuralchroma_activate_document";
    let failed = call(activate, json!({"document":"missing"}));
    assert_eq!(failed["isError"], true);
    assert!(failed.to_string().contains("doc-1"));
    worker.lock().unwrap().restart().unwrap();
    let new = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"width":8,"height":8}),
    );
    assert_eq!(new["snapshot"]["document"], "doc-1");
    let assert_stale = || {
        assert_eq!(
            call("neuralchroma_scene_graph", json!({"document":"doc-1"}))["content"][0]["text"],
            agent_server::STALE_SESSION
        )
    };
    assert_stale();
    for args in [
        json!({}),
        json!({"document":42}),
        json!({"name":false}),
        json!({"document":"  "}),
        json!({"name":"missing"}),
    ] {
        assert_eq!(call(activate, args)["isError"], true);
        assert_stale();
    }
    // Interleave an implicit edit with the create completion. Selection
    // must already be bound even when the UI immediately reactivates A.
    let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
            "name":"neuralchroma_create_document","arguments":{"width":8,"height":8}}});
    let (_, _, response) = handle_neuralchroma_mcp_rpc(
        &|event| {
            let AgentDocumentEvent::Opened { snapshot } = event else {
                panic!("expected open")
            };
            assert_eq!(snapshot["document"], "doc-2");
            agent.set_active_doc(
                snapshot["session"].as_str().unwrap(),
                Some("doc-1".into()),
                Some(1),
                None,
            );
            let edit = call(
                "neuralchroma_batch_execute",
                json!({
                    "steps":[{"command":"layer.create","arguments":{"name":"Bound"}}]
                }),
            );
            assert_eq!(edit["isError"], false, "{edit}");
        },
        &worker,
        &agent,
        &std::env::temp_dir(),
        "POST",
        "/mcp",
        &body.to_string(),
        Some("first"),
    );
    assert_eq!(
        serde_json::from_str::<Value>(&response).unwrap()["result"]["isError"],
        false
    );
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-2", 2).unwrap()["layers"][0]["name"],
        "Bound"
    );
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"],
        new["snapshot"]["revision"]
    );
    let (_, _, health) = handle_neuralchroma_mcp_rpc(
        &|_| {},
        &worker,
        &agent,
        &std::env::temp_dir(),
        "GET",
        "/health",
        "",
        None,
    );
    let health: Value = serde_json::from_str(&health).unwrap();
    assert_eq!(health["version"], env!("NC_APP_VERSION"));
    let (_, _, init) = handle_neuralchroma_mcp_rpc(
        &|_| {},
        &worker,
        &agent,
        &std::env::temp_dir(),
        "POST",
        "/mcp",
        r#"{"jsonrpc":"2.0","id":2,"method":"initialize"}"#,
        None,
    );
    let init: Value = serde_json::from_str(&init).unwrap();
    assert_eq!(
        init["result"]["serverInfo"]["version"],
        env!("NC_APP_VERSION")
    );
    assert!(health.get("activeDocument").is_none() && health.get("activeLayerId").is_none());
}

#[test]
fn wave14_stale_ids_and_partial_names_cannot_redirect_edits() {
    let (worker, a) = wave2_document(json!({"width":8,"height":8}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let b = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"name":"doc-10.xcf","width":8,"height":8}),
    )["snapshot"]
        .clone();
    assert_eq!(a["document"], "doc-1");
    protected_test_request(&worker, &a, "document.close", json!({}));
    let call = |tool, query| {
        mcp_test_call(
            &worker,
            &agent,
            "names",
            tool,
            json!({
                "document":query,"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]
            }),
        )
    };
    for (tool, query) in [
        ("neuralchroma_batch_execute", "doc-1"),
        ("neuralchroma_activate_document", "doc-1"),
        ("neuralchroma_batch_execute", "10.x"),
    ] {
        let result = call(tool, query);
        assert_eq!(result["isError"], true, "{result}");
        assert!(result.to_string().contains("not found"), "{result}");
    }
    assert_eq!(
        call("neuralchroma_activate_document", "10.x")["isError"],
        false
    );
    // A literal filename equal to a closed ID is reserved as well.
    protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"name":"doc-1","width":8,"height":8}),
    );
    assert_eq!(call("neuralchroma_batch_execute", "doc-1")["isError"], true);
    assert!(agent.provenance.lock().unwrap().is_empty());
    let current = || protected_test_request(&worker, &b, "document.snapshot", json!({}));
    assert_eq!(current()["snapshot"]["revision"], b["revision"]);
    assert_eq!(
        call("neuralchroma_batch_execute", "DOC-10.XCF")["isError"],
        false
    );
    assert_eq!(current()["snapshot"]["layers"][0]["name"], "Mark");
}

#[test]
fn atomic_busy_interaction_does_not_undo_or_cancel_human_stroke() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let layer = &snap["layers"][0]["id"];
    let begin = protected_test_request(
        &worker,
        &snap,
        "paint.begin",
        json!({
            "tool":"pencil", "layerId":layer, "component":"layer", "brushSize":12,
            "hardness":1.0, "colorHex":"#ff0000", "pressureToOpacity":false,
            "coords":{"x":10,"y":32,"pressure":1.0}
        }),
    );
    let stroke = &begin["strokeId"];
    protected_test_request(
        &worker,
        &snap,
        "paint.append",
        json!({
            "strokeId":stroke, "points":[{"x":54,"y":32,"pressure":1.0,"timeMs":16}]
        }),
    );
    let err = rejected_atomic_batch(
        &worker,
        &snap,
        &[json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Agent edit"}})],
    );
    assert!(
        err.contains("BUSY_INTERACTION") && err.contains("undid 0"),
        "{err}"
    );
    let commit = protected_test_request(&worker, &snap, "paint.commit", json!({"strokeId":stroke}));
    assert_eq!(commit["snapshot"]["layers"][0]["name"], "Unsaved user edit");
    assert_eq!(commit["snapshot"]["history"]["undoDepth"], 2);
    let sample = protected_test_request(
        &worker,
        &snap,
        "color.sample",
        json!({"x":32,"y":32,"scope":"merged","radius":1}),
    );
    assert_eq!(sample["srgbHex"], "#ff0000");
}

#[test]
fn round10_cancelled_look_never_dispatches_or_returns_provider_data() {
    let docs = UncertainDocs::default();
    let op = worker::Operation::begin(&docs, "llm_reverse_engineer_look").unwrap();
    let capture = worker::Operation::begin(&docs, "document.exportImage").unwrap();
    drop(capture);
    // The worker is unlocked during reference decode. Missing credentials
    // would give a distinct error if the provider path were reached.
    docs.lock().unwrap().operations.cancel_all();
    let err = llm::call_vision_llm(
        Some(&op),
        &llm::LlmConfig::default(),
        llm::REFERENCE_LOOK_SYSTEM_PROMPT,
        "look",
        &["current", "reference"],
    )
    .unwrap_err();
    assert!(err.contains("CANCELLED"), "{err}");
    assert!(op.check_active().is_err());
}

#[test]
fn round12_cancelled_shortcuts_release_only_their_own_worker_interactions() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let layer = &snap["layers"][0]["id"];
    for command in ["opacity.begin", "opacity.update", "filter.previewBegin"] {
        worker.lock().unwrap().cancel_after_reply = Some(command);
        let step = if command == "filter.previewBegin" {
            json!({"command":"filter.commitLive","arguments":{"layerId":layer,
                    "operation":"gegl:exposure","properties":{"exposure":0.5}}})
        } else {
            json!({"command":"opacity.commit","arguments":{"layerId":layer,"opacity":0.4}})
        };
        let err = rejected_atomic_batch(&worker, &snap, &[step]);
        assert!(
            err.contains("CANCELLED") && err.contains("undid 0"),
            "{err}"
        );
        let edited = protected_test_request(
            &worker,
            &snap,
            "layer.rename",
            json!({"layerId":layer,"name":command}),
        );
        assert_eq!(edited["snapshot"]["session"], snap["session"]);
        assert_eq!(
            edited["snapshot"]["layers"][0]["opacity"],
            snap["layers"][0]["opacity"]
        );
        assert_eq!(
            edited["snapshot"]["layers"][0]["filters"],
            snap["layers"][0]["filters"]
        );
    }
}

#[test]
fn round12_cancelled_ocr_rolls_back_pixels_to_verified_undo_boundary() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "ocr-inpaint", "raw");
    std::fs::write(&path, vec![255; 64 * 64 * 4]).unwrap();
    let handles = cancellation_handles(worker.clone());
    let op = worker::Operation::begin(&handles.uncertain_docs, "ocr").unwrap();
    let (batch, _) = ProtectedBatch::begin_bound(
        &worker,
        snap["session"].as_str(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        None,
    )
    .unwrap();
    let err = batch
        .transaction(|batch| {
            batch.commit(
                "layer.replacePixels",
                json!({"layerId":snap["layers"][0]["id"],
                "path":path,"raw":true,"width":64,"height":64}),
            )?;
            assert_eq!(
                restart_worker(handles.clone(), false, None, true, None).unwrap_err(),
                "OPERATION_CANCELLED"
            );
            batch.commit("text.create", json!({"text":"cancelled"}))
        })
        .unwrap_err();
    assert!(
        err.contains("CANCELLED") && err.contains("rolled back 1 undo"),
        "{err}"
    );
    assert!(handles.uncertain_docs.lock().unwrap().pending.is_empty());
    assert!(op.check_active().is_err());
    assert_eq!(
        worker
            .lock()
            .unwrap()
            .request_session("session.ping", json!({}))
            .unwrap_err()
            .code,
        "CANCELLED"
    );
    drop(op);
    let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(
        snapshot_undo_top_id(&after["snapshot"]).unwrap(),
        snapshot_undo_top_id(&snap).unwrap()
    );
    let sample = protected_test_request(
        &worker,
        &snap,
        "color.sample",
        json!({"x":32,"y":32,"scope":"merged","radius":1}),
    );
    assert_eq!(sample["srgbHex"], "#2060c0");
}

#[test]
fn round12_cancelled_vision_mask_rolls_back_the_duplicate() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    worker.lock().unwrap().cancel_after_reply = Some("layer.duplicate");
    let dir = std::env::temp_dir().join(unique_work_stem("cancel-matte"));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("matte.png");
    image::RgbaImage::new(8, 8).save(&path).unwrap();
    let restored = std::cell::Cell::new(false);
    let error = resolve_vision_conflict_core(
        |event| {
            let AgentDocumentEvent::Updated { snapshot, .. } = event else {
                panic!("rollback failed")
            };
            assert_eq!(snapshot["layers"], snap["layers"]);
            restored.set(true);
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
    )
    .unwrap_err();
    assert!(
        error.contains("CANCELLED") && restored.get() && path.exists(),
        "{error}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn round12_cancelled_folder_inference_closes_only_the_temporary_document() {
    let Some((worker, original)) = protected_test_document() else {
        return;
    };
    let handles = cancellation_handles(worker.clone());
    let mut temps = TempFileGuard::default();
    let file = temps.path(&std::env::temp_dir(), "folder-source", "png");
    let capture = temps.path(&std::env::temp_dir(), "super-res", "png");
    formats::write_rgba_png(&file, 8, 8, &[255; 256]).unwrap();
    let op = worker::Operation::begin(&handles.uncertain_docs, "ai_batch_folder_run").unwrap();
    let opened = worker
        .lock()
        .unwrap()
        .request_session("document.importImage", json!({"path":file}))
        .unwrap()
        .0;
    let snap = opened
        .pointer("/data/snapshot")
        .unwrap_or(&opened["data"]["state"]);
    let temp = FolderBatchDocument {
        session: opened["session"].as_str().unwrap(),
        document: snap["document"].as_str().unwrap(),
        incarnation: snap["incarnation"].as_u64().unwrap(),
    };
    let export = LayerExport::capture(
        &worker,
        temp.session,
        temp.document,
        temp.incarnation,
        None,
        snap["layers"][0]["id"].as_str().unwrap(),
        &capture,
        false,
    )
    .unwrap();
    assert_eq!(
        restart_worker(handles, false, None, true, None).unwrap_err(),
        "OPERATION_CANCELLED"
    );
    assert!(export
        .request("layer.replacePixels", json!({"path":capture}))
        .unwrap_err()
        .contains("CANCELLED"));
    drop(export);
    temp.request(&worker, "document.close", json!({})).unwrap();
    assert!(temp
        .request(&worker, "document.exportImage", json!({}))
        .unwrap_err()
        .contains("CANCELLED"));
    drop(op);
    let docs = list_worker_documents(&worker).unwrap();
    assert_eq!(docs.len(), 1);
    assert_eq!(docs[0]["document"], original["document"]);
    assert_eq!(
        worker.lock().unwrap().session_id(),
        original["session"].as_str()
    );
}

#[test]
fn round11_cancel_targets_only_host_operation_while_another_waits() {
    let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
    let host = handles.worker.lock().unwrap();
    let op = worker::Operation::begin(&handles.uncertain_docs, "vision").unwrap();
    let id = handles
        .uncertain_docs
        .lock()
        .unwrap()
        .operations
        .active()
        .unwrap()
        .operation_id;
    let queued = handles.clone();
    let (ready, wait) = std::sync::mpsc::channel();
    let second = std::thread::spawn(move || {
        let next = worker::Operation::begin(&queued.uncertain_docs, "queued").unwrap();
        ready.send(()).unwrap();
        let _host = queued.worker.lock().unwrap();
        next.finish(42)
    });
    wait.recv().unwrap();
    let result = restart_worker_with_kill(handles.clone(), false, None, true, Some(id), |_| {
        panic!("no exchange to kill")
    });
    assert_eq!(result.unwrap_err(), "OPERATION_CANCELLED");
    assert!(op.check_active().unwrap_err().contains("CANCELLED"));
    assert_eq!(
        handles
            .uncertain_docs
            .lock()
            .unwrap()
            .operations
            .active()
            .unwrap()
            .command,
        "queued"
    );
    drop(host);
    assert_eq!(second.join().unwrap().unwrap(), 42);
}

#[test]
fn round10_status_reader_and_new_command_reject_stale_cancel() {
    let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
    handles
        .uncertain_docs
        .lock()
        .unwrap()
        .enter(Some("W".into()));
    let active = || {
        handles
            .uncertain_docs
            .lock()
            .unwrap()
            .operations
            .active()
            .unwrap()
            .operation_id
    };
    let a = worker::Operation::begin(&handles.uncertain_docs, "first").unwrap();
    let id = active();
    drop(a);
    let mut reader = handles.worker.lock().unwrap();
    assert!(!reader.status().running);
    for expected in [Some(id), None] {
        assert_eq!(
            restart_worker(handles.clone(), true, Some("W"), true, expected).unwrap_err(),
            "NO_ACTIVE_REQUEST"
        );
    }
    let b = worker::Operation::begin(&handles.uncertain_docs, "second").unwrap();
    b.start_exchange(Some(std::process::id())).unwrap();
    assert_ne!(id, active());
    let err = restart_worker_with_kill(handles.clone(), true, Some("W"), true, Some(id), |_| {
        panic!("must not interrupt B")
    })
    .unwrap_err();
    assert_eq!(err, "NO_ACTIVE_REQUEST");
    assert!(handles.uncertain_docs.lock().unwrap().restart.is_none());
    assert_ne!(active(), id);
}

#[test]
#[cfg(unix)]
fn round12_queued_worker_request_shares_one_interrupted_exchange_restart() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let before = host.status();
    let session = before.session.clone().unwrap();
    let pid = before.pid.unwrap();
    let handles = cancellation_handles(Arc::new(Mutex::new(host)));
    // Stop just this test child so A remains in actual framed I/O while B queues.
    assert!(cli_command("kill")
        .args(["-STOP", &pid.to_string()])
        .status()
        .unwrap()
        .success());
    let first = handles.worker.clone();
    let a = std::thread::spawn(move || {
        first
            .lock()
            .unwrap()
            .request_session("session.ping", json!({}))
    });
    let start = std::time::Instant::now();
    let id = loop {
        let active = handles.uncertain_docs.lock().unwrap().operations.active();
        if let Some(op) = active.filter(|op| op.pid == Some(pid)) {
            break op.operation_id;
        }
        assert!(
            start.elapsed().as_secs() < 5,
            "A never entered the exchange"
        );
        std::thread::yield_now();
    };
    let (ready, wait) = std::sync::mpsc::channel();
    let queued = handles.clone();
    let old = session.clone();
    let b = std::thread::spawn(move || {
        let _operation = worker::Operation::begin(&queued.uncertain_docs, "queued").unwrap();
        assert!(queued.worker.try_lock().is_err());
        ready.send(()).unwrap();
        let mut host = queued.worker.lock().unwrap();
        let (live, env) = host
            .request_in_live_session("session.documents", json!({}))
            .unwrap();
        assert_eq!(env["ok"], true);
        let stale =
            host.request_bound("session.documents", Some(&old), None, None, None, json!({}));
        assert_eq!(stale.unwrap_err().code, "STALE_SESSION");
        live
    });
    wait.recv_timeout(std::time::Duration::from_secs(5))
        .unwrap();
    let after = restart_worker(handles.clone(), true, Some(&session), true, Some(id)).unwrap();
    assert_eq!(a.join().unwrap().unwrap_err().code, "ENGINE_EXITED");
    assert_eq!(Some(b.join().unwrap()), after.session);
    assert_ne!(after.session, before.session);
    assert_eq!(
        handles.worker.lock().unwrap().status().spawn_count,
        before.spawn_count + 1
    );
}

#[test]
fn round11_interrupted_exchange_waits_for_slow_cleanup() {
    let Some(host) = require_worker_for_integration_test() else {
        return;
    };
    let handles = cancellation_handles(Arc::new(Mutex::new(host)));
    let mut host = handles.worker.lock().unwrap();
    let before = host.status();
    let op = worker::Operation::begin(&handles.uncertain_docs, "slow-cleanup").unwrap();
    op.start_exchange(before.pid).unwrap();
    let id = handles
        .uncertain_docs
        .lock()
        .unwrap()
        .operations
        .active()
        .unwrap()
        .operation_id;
    let (killed, wait) = std::sync::mpsc::channel();
    let cancel = handles.clone();
    let session = before.session.clone();
    let restart = std::thread::spawn(move || {
        restart_worker_with_kill(cancel, true, session.as_deref(), true, Some(id), |pid| {
            killed.send(pid).unwrap();
            true
        })
    });
    assert_eq!(wait.recv().unwrap(), before.pid.unwrap());
    assert!(op.check_active().unwrap_err().contains("CANCELLED"));
    // Simulate cleanup after a successful interrupt beyond the old timeout.
    std::thread::sleep(std::time::Duration::from_millis(3100));
    assert!(!restart.is_finished());
    drop(host);
    let after = restart.join().unwrap().unwrap();
    assert_eq!(after.spawn_count, before.spawn_count + 1);
    assert_ne!(after.session, before.session);
    assert!(op.check_active().unwrap_err().contains("CANCELLED"));
    drop(op);
    let next = worker::Operation::begin(&handles.uncertain_docs, "next").unwrap();
    next.check_active().unwrap();
}

#[test]
fn host_inference_stops_mid_stage_on_operation_cancel() {
    use std::cell::Cell;
    for command in [
        "local_generative_expand",
        "local_content_aware_fill",
        "photo_merge_files",
    ] {
        let docs = UncertainDocs::default();
        let op = worker::Operation::begin(&docs, command).unwrap();
        let visits = Cell::new(0);
        // Reach the diffusion pass, after the mask and ROI scans.
        let stop_at = if command == "local_content_aware_fill" {
            150
        } else {
            10
        };
        let check = || {
            visits.set(visits.get() + 1);
            if visits.get() == stop_at {
                docs.lock().unwrap().operations.cancel_all();
            }
            op.check_active()
        };
        let mut pixels = vec![127; 64 * 64 * 4];
        let err = match command {
            "local_generative_expand" => outpaint_border(
                &check,
                &pixels,
                (64, 64),
                (64, 64),
                (96, 96),
                (16, 16),
                (16, 16),
            )
            .unwrap_err(),
            "local_content_aware_fill" => {
                vision::patchmatch_inpaint_rgba(&check, &mut pixels, &vec![true; 64 * 64], 64, 64)
                    .unwrap_err()
            }
            _ => vision::photo_merge_hdr_exposure_rgba(&check, &[pixels.clone(), pixels], 64, 64)
                .unwrap_err(),
        };
        assert!(err.contains("CANCELLED"), "{command}: {err}");
        assert_eq!(visits.get(), stop_at);
    }
}

#[cfg(unix)]
#[test]
fn cancelled_helper_does_not_wait_for_inherited_pipes() {
    let start = std::time::Instant::now();
    let check = || {
        if start.elapsed().as_millis() >= 80 {
            return Err("Operation cancelled".into());
        }
        Ok(())
    };
    let err = vision::command_output(
        &check,
        cli_command("/bin/sh").args(["-c", "sleep 30 & wait"]),
    )
    .unwrap_err();
    assert_eq!(err, "Operation cancelled");
    assert!(start.elapsed() < std::time::Duration::from_secs(1));
}

#[cfg(unix)]
#[test]
fn cancelled_helper_is_killed_and_reaped_while_pipes_are_open() {
    let docs = UncertainDocs::default();
    let op = worker::Operation::begin(&docs, "vision").unwrap();
    let started = std::time::Instant::now();
    let check = || {
        if started.elapsed().as_millis() >= 80 {
            docs.lock().unwrap().operations.cancel_all();
        }
        op.check_active()
    };
    let error = vision::command_output(&check, cli_command("/bin/sleep").arg("10")).unwrap_err();
    assert!(error.contains("CANCELLED"), "{error}");
    assert!(started.elapsed().as_secs() < 3);
}

#[test]
fn restart_deadline_joins_a_claimed_handshake_or_prevents_a_late_swap() {
    let restart = || {
        Arc::new(WorkerRestart {
            agent: Arc::new(agent_server::AgentServerManager::new()),
            force: true,
            acknowledged_session: None,
            result: Default::default(),
        })
    };
    let pending = restart();
    let queued = pending.clone();
    let (claimed, wait) = std::sync::mpsc::channel();
    let join = std::thread::spawn(move || {
        queued
            .result
            .get_or_init(|| {
                claimed.send(()).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(50));
                Ok(WorkerHost::new().status())
            })
            .clone()
    });
    wait.recv().unwrap();
    pending.timeout(true).unwrap();
    join.join().unwrap().unwrap();

    let late = restart();
    let err = late.timeout(true).unwrap_err();
    assert!(err.starts_with("CANCEL_IN_PROGRESS"));
    assert_eq!(late.finish(&mut WorkerHost::new()).unwrap_err(), err);
}

#[test]
fn restart_timeout_releases_its_reservation_for_retry() {
    let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
    let _held = handles.worker.lock().unwrap();
    let op = worker::Operation::begin(&handles.uncertain_docs, "busy").unwrap();
    op.start_exchange(Some(123)).unwrap();
    let start = std::time::Instant::now();
    let err =
        restart_worker_with_kill(handles.clone(), true, None, true, None, |_| true).unwrap_err();
    assert!(err.starts_with("CANCEL_IN_PROGRESS"), "{err}");
    assert!(start.elapsed().as_secs() < 8);
    assert!(handles.uncertain_docs.lock().unwrap().restart.is_none());
    assert!(op.check_active().is_err());
    assert!(restart_worker(handles.clone(), false, None, false, None)
        .unwrap_err()
        .starts_with("PENDING_UNCERTAINTY"));
}

#[test]
fn round10_failed_kill_returns_without_waiting_for_wedged_mutex() {
    let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
    let _wedged = handles.worker.lock().unwrap();
    let op = worker::Operation::begin(&handles.uncertain_docs, "document.save").unwrap();
    op.start_exchange(Some(std::process::id())).unwrap();
    let start = std::time::Instant::now();
    let err = restart_worker_with_kill(handles.clone(), true, None, true, None, |pid| {
        assert_eq!(pid, std::process::id());
        false
    })
    .unwrap_err();
    assert!(
        err.contains("CANCEL_FAILED") && start.elapsed().as_secs() < 2,
        "{err}"
    );
    let guard = handles.uncertain_docs.lock().unwrap();
    assert!(guard.restart.is_none());
    assert!(
        guard.operations.active().is_some(),
        "can retry cancellation"
    );
}

#[test]
fn round9_cancel_between_exchanges_stops_command_without_restart() {
    let Some(host) = require_worker_for_integration_test() else {
        return;
    };
    let handles = AsyncHandles {
        uncertain_docs: host.uncertain_docs.clone(),
        worker: Arc::new(Mutex::new(host)),
        agent: Arc::new(agent_server::AgentServerManager::new()),
    };
    let mut host = handles.worker.lock().unwrap();
    let _operation = worker::Operation::begin(&handles.uncertain_docs, "compound").unwrap();
    let (session, _) = host
        .request_in_live_session("session.ping", json!({}))
        .unwrap();
    let before = host.status();
    let seq = host.exchange_seq();
    let cancel_handles = handles.clone();
    let cancel = std::thread::spawn(move || {
        restart_worker(cancel_handles, true, Some(&session), true, None)
    });
    assert_eq!(cancel.join().unwrap().unwrap_err(), "OPERATION_CANCELLED");
    assert_eq!(
        host.request_session("session.ping", json!({}))
            .unwrap_err()
            .code,
        "CANCELLED"
    );
    assert_eq!(host.exchange_seq(), seq);
    assert_eq!(host.status().spawn_count, before.spawn_count);
    drop(host);
    let after = handles.worker.lock().unwrap().status();
    assert_eq!(after.spawn_count, before.spawn_count);
    assert_eq!(after.session, before.session);
    assert_eq!(after.pid, before.pid);
    assert_eq!(
        restart_worker(handles.clone(), true, after.session.as_deref(), true, None).unwrap_err(),
        "NO_ACTIVE_REQUEST"
    );
    assert_eq!(handles.worker.lock().unwrap().status().pid, after.pid);
}
