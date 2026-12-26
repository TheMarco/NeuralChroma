// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn wave19_mcp_history_origin_outlives_the_worker_for_disk_and_prompt_steps() {
    let worker = Mutex::new(WorkerHost::new());
    let dir = std::env::temp_dir().join(unique_work_stem("wave19-origin"));
    let resolve = |session, document, incarnation, source: Option<&str>| {
        let context = McpBindingContext {
            worker: &worker,
            session,
            document,
            incarnation,
            active_layer_id: None,
            scope: None,
        };
        let bindings = source.map(|source| {
            [(
                "image".into(),
                McpCanvasBinding {
                    source: source.into(),
                    format: "file-path".into(),
                    disk_path: Some("previous.png".into()),
                },
            )]
            .into()
        });
        let mut args = json!({});
        let (region, _, _stage) = resolve_mcp_bindings(context, &dir, bindings, &mut args)?;
        assert!(region.is_none());
        Ok::<_, String>(args)
    };
    let retired = Some("retired");
    let doc = Some("A");
    let disk = Some("disk-file");
    for source in [disk, None] {
        for missing in [None, Some(""), Some("  ")] {
            assert_eq!(
                resolve(missing, doc, 1, source).unwrap_err(),
                "STALE_SESSION: Missing originating worker"
            );
        }
        assert_eq!(
            resolve(retired, doc, 0, source).unwrap_err(),
            "STALE_INCARNATION: Missing document incarnation"
        );
    }
    assert_eq!(
        resolve(retired, doc, 1, Some("full-canvas")).unwrap_err(),
        "STALE_SESSION: Worker session has changed"
    );
    assert!(resolve(None, None, 0, Some("full-canvas"))
        .unwrap_err()
        .contains("Open a document"));
    assert!(!dir.exists());
    assert_eq!(
        resolve(retired, doc, 1, disk).unwrap(),
        json!({"image":"previous.png"})
    );
    assert_eq!(resolve(retired, doc, 1, None).unwrap(), json!({}));
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn live_registry_matches_routes_schemas_and_agent_policies() {
    use std::collections::{BTreeMap, BTreeSet};

    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    let (env, _, _) = host
        .request("session.commands", None, None, None, json!({}))
        .expect("read worker registry");
    assert_eq!(env["ok"], true, "{env}");
    let commands = env["data"]["commands"].as_array().unwrap();
    assert_eq!(env["data"]["count"], commands.len());
    let native: BTreeSet<_> = commands.iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(native.len(), commands.len(), "duplicate worker command");

    let binary = [
        "projection.readRect",
        "layer.thumbnail",
        "smart.bytes",
        "filter.maskBytes",
    ];
    let routes: BTreeSet<_> = worker::allowed_json_commands()
        .iter()
        .copied()
        .chain(binary)
        .collect();
    assert_eq!(
        routes.len(),
        worker::allowed_json_commands().len() + binary.len()
    );
    assert_eq!(native, routes);

    let mut supported = native;
    supported.extend([
        "vision.liftSubject",
        "vision.selectSky",
        "vision.autoEnhance",
        "vision.superRes",
    ]);
    let catalog = command_schemas::all_protocol_command_schemas();
    let schemas: BTreeMap<_, _> = catalog
        .iter()
        .map(|entry| (entry["command"].as_str().unwrap(), entry))
        .collect();
    assert_eq!(schemas.len(), catalog.len(), "duplicate schema");
    assert_eq!(schemas.keys().copied().collect::<BTreeSet<_>>(), supported);
    let registered: BTreeSet<_> = registry::COMMANDS.iter().map(|meta| meta.name).collect();
    assert_eq!(
        registered.len(),
        registry::COMMANDS.len(),
        "duplicate registry entry"
    );
    assert_eq!(registered, supported);
    for meta in registry::COMMANDS {
        assert_eq!(
            meta.vision_action.is_some(),
            meta.name.starts_with("vision."),
            "{}",
            meta.name
        );
        assert_eq!(
            meta.svg_geometry,
            matches!(meta.name, "shape.create" | "shape.update")
        );
    }

    for command in commands {
        let id = command["id"].as_str().unwrap();
        for key in ["mutatesDocument", "createsUndo"] {
            assert_eq!(
                schemas[id][key],
                command[key].as_bool().unwrap(),
                "{id}.{key}"
            );
        }
        let file_access = command["requiredGrants"]
            .as_array()
            .unwrap()
            .iter()
            .any(|grant| matches!(grant.as_str(), Some("read:file" | "write:destination")));
        // File-capable schemas conservatively advertise a restriction. The
        // runtime also accepts built-in presets with no cubePath or iccPath.
        assert_eq!(
            schemas[id]["externalAgentAllowed"],
            !file_access && !binary.contains(&id),
            "{id}.externalAgentAllowed"
        );
        assert_eq!(
            registry::lookup(id).unwrap().external_file_blocked,
            file_access && !matches!(id, "layer.applyLut" | "image.colorProfile"),
            "{id} file policy"
        );
    }
}

#[test]
fn wave3_mcp_active_layer_capture_records_translated_bounds_and_revision() {
    let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let moved = protected_test_request(
        &worker,
        &snap,
        "layer.translate",
        json!({"layerId":id, "dx":-7, "dy":12}),
    );
    let snapshot = fetch_snapshot_locked(
        &mut worker.lock().unwrap(),
        snap["session"].as_str(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
    )
    .unwrap();
    let layer = mcp_region_from_snapshot(&snapshot, Some(id), true).unwrap();
    assert_eq!(
        (layer.x, layer.y, layer.width, layer.height),
        (-7, 12, 64, 48)
    );
    assert_eq!(
        layer.source_revision,
        moved["snapshot"]["revision"].as_u64()
    );
    assert_eq!(layer.source_layer_id.as_deref(), Some(id));
    assert!(layer.mask_path.is_none());
    let canvas = mcp_region_from_snapshot(&snapshot, Some(id), false).unwrap();
    assert_eq!(
        (canvas.x, canvas.y, canvas.width, canvas.height),
        (0, 0, 64, 48)
    );
    assert_eq!(canvas.source_revision, layer.source_revision);
    assert_eq!(canvas.source_layer_id, layer.source_layer_id);
}

#[test]
fn direct_mcp_array_bindings_preserve_bytes_and_defer_uploads() {
    let dir = std::env::temp_dir().join(unique_work_stem("mcp-array"));
    std::fs::create_dir_all(&dir).unwrap();
    let png = dir.join("input.png");
    crate::formats::write_rgba_png(&png, 1, 1, &[1, 2, 3, 255]).unwrap();
    let path = png.display().to_string();
    let encoded = mcp::base64_encode(&std::fs::read(&png).unwrap());
    let worker = Mutex::new(WorkerHost::new());
    let context = McpBindingContext {
        worker: &worker,
        session: None,
        document: None,
        incarnation: 0,
        active_layer_id: None,
        scope: None,
    };
    let bindings = [
        ("urls", "data-uri-array"),
        ("pngs", "base64-array"),
        ("parameters.files", "file-path-array"),
        ("reference", "prepared-upload-url-array"),
        ("mask", "prepared-upload-url"),
    ]
    .into_iter()
    .map(|(name, format)| {
        (
            name.to_owned(),
            McpCanvasBinding {
                source: "disk-file".into(),
                format: format.into(),
                disk_path: Some(path.clone()),
            },
        )
    })
    .collect();
    let mut args = json!({});
    let (_, uploads, stage) =
        resolve_mcp_bindings(context, &dir, Some(bindings), &mut args).unwrap();
    assert_eq!(
        args,
        json!({
            "urls": [format!("data:image/png;base64,{encoded}")],
            "pngs": [encoded], "parameters": {"files": [path]},
        })
    );
    assert_eq!(uploads.len(), 2);
    assert_eq!(uploads[0].format, "prepared-upload-url");
    assert_eq!(uploads[1].format, "prepared-upload-url-array");
    assert!(uploads.iter().all(|upload| upload.file_path == png));
    drop(stage);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wave3b_mcp_binding_priority_group_export_and_prompt_only_layer_scope() {
    let (worker, snap) = wave2_document(json!({"width":160, "height":128}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let group = request("layer.create", json!({"kind":"group","name":"Group"}));
    let child = request(
        "layer.create",
        json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}),
    );
    request(
        "layer.translate",
        json!({"layerId":child["layerId"],"dx":-7,"dy":12}),
    );
    let selected = request(
        "select.rect",
        json!({"x":50,"y":40,"width":12,"height":16,"mode":"replace"}),
    );
    let dir = std::env::temp_dir().join(unique_work_stem("mcp-bindings"));
    let context = || McpBindingContext {
        worker: &worker,
        session: snap["session"].as_str(),
        document: snap["document"].as_str(),
        incarnation: snap["incarnation"].as_u64().unwrap(),
        active_layer_id: group["layerId"].as_str(),
        scope: Some("layer"),
    };
    let bindings = |pairs: &[(&str, &str)]| {
        pairs
            .iter()
            .map(|&(key, source)| {
                (
                    key.to_owned(),
                    McpCanvasBinding {
                        source: source.to_owned(),
                        format: "scenario-asset".into(),
                        disk_path: None,
                    },
                )
            })
            .collect::<std::collections::HashMap<_, _>>()
    };
    let resolve = |map| {
        let (region, uploads, _stage) =
            resolve_mcp_bindings(context(), &dir, map, &mut json!({})).unwrap();
        let region = region.unwrap();
        assert_eq!(
            region.source_revision,
            selected["snapshot"]["revision"].as_u64()
        );
        assert_eq!(region.source_layer_id.as_deref(), group["layerId"].as_str());
        assert!(uploads
            .windows(2)
            .all(|p| p[0].param_name < p[1].param_name));
        (
            (region.x, region.y, region.width, region.height),
            region.mask_path,
            uploads,
            _stage,
        )
    };
    for map in [None, Some(bindings(&[]))] {
        let (bounds, mask, uploads, _stage) = resolve(map);
        assert_eq!(bounds, (-7, 12, 160, 128));
        assert!(mask.is_none() && uploads.is_empty());
    }
    for pairs in [
        [("a", "canvas"), ("z", "active-layer")],
        [("z", "full-canvas"), ("a", "active-layer")],
    ] {
        let (bounds, mask, uploads, _stage) = resolve(Some(bindings(&pairs)));
        assert_eq!(bounds, (-7, 12, 160, 128));
        assert!(mask.is_none());
        assert_eq!(uploads.len(), 2);
        let group_png = uploads
            .iter()
            .find(|up| up.file_path.ends_with("layer.png"))
            .unwrap();
        let pixels = image::open(&group_png.file_path).unwrap().into_rgba8();
        assert_eq!(pixels.dimensions(), (160, 128));
        assert_eq!(pixels.get_pixel(0, 0).0, [255; 4]);
    }
    for (key, source) in [("a", "selection-crop"), ("z", "selection-mask")] {
        let map = bindings(&[("c", "canvas"), (key, source), ("b", "active-layer")]);
        let (bounds, mask, uploads, _stage) = resolve(Some(map));
        assert_eq!(bounds, (18, 8, 76, 80));
        assert_eq!(image::image_dimensions(mask.unwrap()).unwrap(), (76, 80));
        assert_eq!(uploads.len(), 3);
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wave15_non_atomic_mcp_cannot_leave_a_preview() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    for extra in [json!({"preview":true}), json!({"baselineMode":"normal"})] {
        let mut args = json!({"layerId":snap["layers"][0]["id"],"mode":"multiply"});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let result = mcp_test_call(
            &worker,
            &agent,
            "hover",
            "neuralchroma_batch_execute",
            json!({"document":"doc-1","atomic":false,"steps":[{"command":"layer.setMode","arguments":args}]}),
        );
        assert_eq!(result["isError"], true, "{result}");
        assert!(result.to_string().contains("interactive UI"), "{result}");
    }
    let after = fetch_document_snapshot(&worker, "doc-1", 1).unwrap();
    assert_eq!(after["revision"], snap["revision"]);
    assert_eq!(after["layers"], snap["layers"]);
    let restored = protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"restorePreview":true}),
    );
    assert_ne!(restored["restoredPreview"], true);
}

#[test]
fn real_worker_mcp_unbound_inspection_rejects_reused_explicit_id_until_rediscovery() {
    let (worker, _) = wave2_document(json!({"width":16,"height":16}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let create = |name| {
        protected_test_request(
            &worker,
            &Value::Null,
            "document.create",
            json!({"name":name,"width":16,"height":16}),
        )["snapshot"]
            .clone()
    };
    let original = create("A");
    let call = |client, tool, args| mcp_test_call(&worker, &agent, client, tool, args);
    let target = json!({"document":"doc-2","incarnation":2});
    let scene = "neuralchroma_scene_graph";
    let list = "neuralchroma_documents_list";
    assert_eq!(call("inspect", scene, target.clone())["isError"], false);
    assert_eq!(call("list", list, json!({}))["isError"], false);
    assert_eq!(
        call("commands", "neuralchroma_list_commands", json!({}))["isError"],
        false
    );
    worker.lock().unwrap().restart().unwrap();
    create("A");
    let other = create("B");
    assert_ne!(original["session"], other["session"]);
    assert_eq!(other["document"], "doc-2");
    assert_eq!(other["incarnation"], 2);
    let mut edit = target.clone();
    edit["steps"] = json!([{"command":"layer.create","arguments":{"name":"Mark"}}]);
    let batch = "neuralchroma_batch_execute";
    for client in ["inspect", "list", "commands"] {
        for (tool, args) in [
            (batch, edit.clone()),
            (scene, target.clone()),
            (scene, json!({})),
            ("neuralchroma_describe_command", json!({})),
        ] {
            let rejected = call(client, tool, args);
            assert_eq!(rejected["isError"], true, "{rejected}");
            assert_eq!(rejected["content"][0]["text"], agent_server::STALE_SESSION);
        }
    }
    let after = fetch_document_snapshot(&worker, "doc-2", 2).unwrap();
    for key in ["revision", "layers", "history", "dirty"] {
        assert_eq!(after[key], other[key], "B's {key} changed");
    }
    // Failed rediscovery/rebind calls must NOT clear a stale session's tombstone.
    assert_eq!(
        call(
            "list",
            "neuralchroma_document_activate",
            json!({"document":"doc-2","incarnation":999})
        )["isError"],
        true
    );
    assert_eq!(
        call("list", batch, edit.clone())["content"][0]["text"],
        agent_server::STALE_SESSION
    );
    assert_eq!(
        call(
            "commands",
            "neuralchroma_create_document",
            json!({"width":0,"height":0})
        )["isError"],
        true
    );
    assert_eq!(
        call("commands", batch, edit.clone())["content"][0]["text"],
        agent_server::STALE_SESSION
    );
    assert_eq!(call("inspect", list, json!({}))["isError"], false);
    assert_eq!(call("inspect", scene, target.clone())["isError"], false);
    assert_eq!(
        call("list", "neuralchroma_document_activate", target.clone())["isError"],
        false
    );
    assert_eq!(
        call("list", batch, json!({"steps":edit["steps"]}))["isError"],
        false
    );
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-2", 2).unwrap()["layers"][0]["name"],
        "Mark"
    );
    assert_eq!(
        call(
            "commands",
            "neuralchroma_create_document",
            json!({"width":16,"height":16})
        )["isError"],
        false
    );
    assert_eq!(call("commands", scene, json!({}))["isError"], false);
    agent.invalidate_worker_session();
    assert!(call("inspect", batch, edit)
        .to_string()
        .contains("STALE_SESSION"));
}

#[test]
fn real_worker_mcp_visual_diff_requires_unambiguous_target() {
    let (worker, a) = wave2_document(json!({"width":16,"height":16}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let b = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"width":16,"height":16}),
    )["snapshot"]
        .clone();
    for tool in ["neuralchroma_visual_diff", "aimp_visual_diff"] {
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
                "name":tool,"arguments":{"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]}}});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(
            &|_| {},
            &worker,
            &agent,
            &std::env::temp_dir(),
            "POST",
            "/mcp",
            &body.to_string(),
            None,
        );
        let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
        assert_eq!(result["isError"], true, "{result}");
        assert!(response.contains("Multiple documents"), "{response}");
    }
    for before in [a, b] {
        let after = protected_test_request(&worker, &before, "document.snapshot", json!({}));
        for key in ["revision", "layers", "history", "dirty"] {
            assert_eq!(after["snapshot"][key], before[key]);
        }
    }
}

#[test]
fn real_worker_mcp_restart_rejects_reused_document_until_rebound() {
    let worker = Arc::new(Mutex::new(
        require_worker_for_integration_test().expect("build gimp-next-worker"),
    ));
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |tool, args| mcp_test_call(&worker, &agent, "old-client", tool, args);
    let mut temps = TempFileGuard::default();
    let fixture = default_fixtures().f0_path;
    let [t, a, b] = ["T", "A", "B"].map(|name| {
        let path = temps.path(&std::env::temp_dir(), name, "xcf");
        std::fs::copy(&fixture, &path).unwrap();
        path
    });
    let open = |path: &Path| {
        protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}))
            ["snapshot"]
            .clone()
    };
    let temp = open(&t);
    let original = open(&a);
    open(&b);
    protected_test_request(&worker, &temp, "document.close", json!({}));
    assert_eq!(original["document"], "doc-2");
    assert_eq!(original["incarnation"], 2);
    let activate = "neuralchroma_document_activate";
    assert_eq!(
        call(activate, json!({"document":"doc-2"}))["isError"],
        false
    );
    let old = resolve_mcp_document(&worker, &agent, Some("old-client"), &json!({}), true).unwrap();
    assert_eq!(old.worker_session, original["session"]);

    // Restart directly to exercise UUID validation even without the desktop restart hook.
    worker.lock().unwrap().restart().unwrap();
    let reopened = open(&a);
    let other = open(&b);
    assert_eq!(reopened["document"], "doc-1");
    assert_eq!(other["document"], original["document"]);
    assert_eq!(other["incarnation"], original["incarnation"]);
    assert_ne!(other["session"], original["session"]);
    agent.enter_worker(other["session"].as_str().unwrap());
    agent.set_active_doc(
        other["session"].as_str().unwrap(),
        Some("doc-2".into()),
        Some(2),
        None,
    );
    let batch = "neuralchroma_batch_execute";
    let edit = json!({"steps":[{"command":"layer.create","arguments":{"name":"Agent mark"}}]});
    let rejected = call(batch, edit.clone());
    assert_eq!(rejected["isError"], true, "{rejected}");
    let message = rejected["content"][0]["text"].as_str().unwrap();
    for hint in [
        "STALE_SESSION",
        "neuralchroma_documents_list",
        "neuralchroma_document_activate",
    ] {
        assert!(message.contains(hint), "{message}");
    }
    // A previously resolved request cannot race the restart either.
    assert!(old
        .request(
            &mut worker.lock().unwrap(),
            "layer.create",
            json!({"name":"Late"})
        )
        .unwrap_err()
        .contains("STALE_SESSION"));
    let report = call("neuralchroma_provenance_report", json!({}));
    assert_eq!(report["isError"], true, "{report}");
    assert!(report.to_string().contains("STALE_SESSION"));
    let resource = json!({"jsonrpc":"2.0","id":2,"method":"resources/read",
            "params":{"uri":"neuralchroma://provenance.json"}});
    let (_, _, response) = handle_neuralchroma_mcp_rpc(
        &|_| {},
        &worker,
        &agent,
        &std::env::temp_dir(),
        "POST",
        "/mcp",
        &resource.to_string(),
        Some("old-client"),
    );
    let response: Value = serde_json::from_str(&response).unwrap();
    let error = response["error"]["message"].as_str().unwrap();
    assert!(
        error.contains("STALE_SESSION") && error.contains(activate),
        "{error}"
    );
    assert_eq!(call(batch, edit.clone())["isError"], true);
    assert_eq!(
        call(activate, json!({"document":"doc-1"}))["isError"],
        false
    );
    assert_eq!(call(batch, edit.clone())["isError"], false);
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["layers"][0]["name"],
        "Agent mark"
    );
    agent.invalidate_worker_session();
    assert_eq!(call(batch, edit)["isError"], true);
    let after = fetch_document_snapshot(&worker, "doc-2", 2).unwrap();
    for key in ["revision", "layers", "history", "dirty"] {
        assert_eq!(after[key], other[key], "B's {key} changed");
    }
}

#[test]
fn wave1_mcp_session_binding_and_undo_floor() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |session, tool, args| mcp_test_call(&worker, &agent, session, tool, args);
    let success = |value: Value| {
        assert_eq!(value["isError"], false, "{value}");
    };
    let doc = &snap["document"];
    success(call(
        "first",
        "neuralchroma_activate_document",
        json!({"document":doc}),
    ));
    success(call(
        "second",
        "neuralchroma_create_document",
        json!({"width":64,"height":64}),
    ));
    let other = agent
        .observe_worker(Some("second"), snap["session"].as_str().unwrap(), false)
        .unwrap()
        .unwrap();
    agent.set_active_doc(
        &other.worker_session,
        Some(other.document.clone()),
        Some(other.incarnation),
        None,
    );
    let undo = "neuralchroma_undo_redo";
    let rejected = call("first", undo, json!({"action":"undo"}));
    assert_eq!(rejected["isError"], true, "{rejected}");
    assert!(
        rejected
            .to_string()
            .contains("Refusing to undo a user edit"),
        "{rejected}"
    );
    let batch = "neuralchroma_batch_execute";
    let steps = json!([{"command":"layer.create","arguments":{"name":"Agent mark"}}]);
    success(call("first", batch, json!({"steps":steps, "atomic":true})));
    let snapshot = || {
        protected_test_request(&worker, &snap, "document.snapshot", json!({}))["snapshot"].clone()
    };
    assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
    let ui = other.snapshot(&worker).unwrap();
    assert_ne!(ui["layers"][0]["name"], "Agent mark");
    assert_eq!(
        call(
            "first",
            batch,
            json!({"document":doc,"incarnation":999,"steps":steps})
        )["isError"],
        true
    );
    assert_eq!(
        call("first", undo, json!({"action":"undo","steps":2}))["isError"],
        true
    );
    assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
    success(call("first", undo, json!({"action":"undo"})));
    assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
    assert_eq!(
        call("first", undo, json!({"action":"undo"}))["isError"],
        true
    );
    let bypass = call("first", undo, json!({"action":"undo","allowUserUndo":true}));
    assert_eq!(bypass["isError"], true, "{bypass}");
    let batch_bypass = call(
        "first",
        batch,
        json!({"steps":[
            {"command":"history.undo","allowUserUndo":true,"arguments":{}}
        ]}),
    );
    assert_eq!(batch_bypass["isError"], true, "{batch_bypass}");
    assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
    success(call(
        "second",
        batch,
        json!({"document":doc,"incarnation":snap["incarnation"],"steps":steps}),
    ));
    assert_eq!(
        call("first", undo, json!({"action":"undo"}))["isError"],
        true
    );
    assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
    success(call(
        "second",
        undo,
        json!({"document":doc,"action":"undo"}),
    ));
    assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
}

#[test]
fn v140_local_mcp_vector_gradients_styles_paths_masks_text_multidoc_and_svg_e2e() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };

    // 1. Multi-document tracking + close auto-fallback
    let (doc_a, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Primary Diagram", "width": 640, "height": 480, "background": "#0f172a" }),
            )
            .expect("create doc A");
    let doc_a_id = doc_a["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let doc_a_inc = doc_a["data"]["snapshot"]["incarnation"].as_u64().unwrap();

    let (doc_b, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "Scratch Temp", "width": 128, "height": 128, "background": "white" }),
        )
        .expect("create doc B");
    let doc_b_id = doc_b["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let doc_b_inc = doc_b["data"]["snapshot"]["incarnation"].as_u64().unwrap();

    let worker_arc = Arc::new(Mutex::new(host));
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let session = doc_b["session"].as_str().unwrap();
    agent.enter_worker(session);
    agent.set_active_doc(session, Some(doc_b_id.clone()), Some(doc_b_inc), None);
    let work_dir = std::env::temp_dir().join("nc-v140-e2e-test");

    let docs_before = list_worker_documents(&worker_arc).expect("list docs");
    assert_eq!(docs_before.len(), 2);

    // Close Scratch Temp via batch_execute -> active_doc MUST auto-fallback to Primary Diagram!
    let close_out = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_b_id,
        doc_b_inc,
        &[json!({ "command": "document.close", "arguments": {} })],
        "external-agent",
        false,
        None,
        Some(session),
        None,
        |_| {},
    )
    .expect("close scratch doc");
    assert_eq!(close_out["results"][0]["ok"], json!(true));
    let fallback =
        refresh_active_doc_fallback(&worker_arc, &agent, session).expect("fallback to Doc A");
    assert_eq!(fallback, (doc_a_id.clone(), doc_a_inc));

    // 2. batch_execute MUST return query payloads (text.listFonts returns non-empty fonts array!)
    let font_out = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_a_id,
        doc_a_inc,
        &[json!({ "command": "text.listFonts", "arguments": {} })],
        "external-agent",
        true,
        None,
        Some(session),
        None,
        |_| {},
    )
    .expect("list fonts in batch_execute");
    let fonts = font_out["results"][0]["data"]["fonts"]
        .as_array()
        .expect("fonts array preserved");
    assert!(
        !fonts.is_empty(),
        "text.listFonts returned empty fonts list"
    );

    // 3. Vector shapes (polygon + rotation + linear gradient + dashed stroke; SVG path + hatch pattern; reversed arrow x1/y1/x2/y2),
    //    multi-stop paint.gradient + mask gradient, layer.applyStyle, layer.addAdjustment + filter.revise,
    //    path.create + path.stroke + path.toSelection + mask.add(selection), layer.groupSelected, text.create(anchor/rotation/spacing), layer.align(relativeTo)!
    let rich_steps = vec![
        json!({
            "command": "shape.create",
            "saveAs": "$valve",
            "arguments": {
                "kind": "polygon",
                "name": "Intake Valve",
                "points": [[120, 80], [220, 80], [200, 180], [140, 180]],
                "rotation": 21.0,
                "fillGradient": {
                    "type": "linear",
                    "angle": 135,
                    "stops": [
                        { "offset": 0.0, "color": "#f8fafc", "opacity": 1.0 },
                        { "offset": 0.5, "color": "#94a3b8", "opacity": 1.0 },
                        { "offset": 1.0, "color": "#334155", "opacity": 1.0 }
                    ]
                },
                "strokeEnabled": true,
                "strokeHex": "#38bdf8",
                "strokeWidth": 2.5,
                "dashArray": [10.0, 5.0],
                "lineCap": "square",
                "lineJoin": "bevel"
            }
        }),
        json!({
            "command": "shape.create",
            "saveAs": "$cam",
            "arguments": {
                "kind": "path",
                "name": "Cam Lobe",
                "svgPath": "M 340 120 C 400 120 430 180 410 240 A 45 45 0 0 1 320 240 Z",
                "fillOpacity": 0.85,
                "fillPattern": {
                    "kind": "hatch",
                    "color": "#e2e8f0",
                    "backgroundHex": "#1e293b",
                    "spacing": 8.0,
                    "lineWidth": 1.5,
                    "angle": 45.0,
                    "opacity": 0.9
                },
                "strokeEnabled": true,
                "strokeHex": "#facc15",
                "strokeOpacity": 0.9,
                "strokeWidth": 2.0
            }
        }),
        json!({
            "command": "shape.create",
            "saveAs": "$arrow",
            "arguments": {
                "kind": "arrow",
                "name": "Flow Arrow",
                "x1": 520, "y1": 260, "x2": 360, "y2": 90,
                "strokeEnabled": true,
                "strokeHex": "#22c55e",
                "strokeWidth": 3.0
            }
        }),
        json!({
            "command": "layer.applyStyle",
            "arguments": {
                "layerId": "$valve",
                "styles": {
                    "globalLightAngle": 120,
                    "dropShadow": { "enabled": true, "color": "#000000", "blur": 8, "distance": 4, "opacity": 0.5 },
                    "bevel": { "enabled": true, "size": 4, "opacity": 0.6 }
                }
            }
        }),
        json!({
            "command": "layer.create",
            "saveAs": "$shade",
            "arguments": { "kind": "layer", "name": "Metallic Shading", "fill": "transparent" }
        }),
        json!({
            "command": "paint.gradient",
            "arguments": {
                "layerId": "$shade",
                "startX": 0, "startY": 0, "endX": 640, "endY": 480,
                "shape": "linear",
                "stops": [
                    { "offset": 0.0, "color": "#ffffff", "opacity": 0.8 },
                    { "offset": 0.5, "color": "#64748b", "opacity": 0.4 },
                    { "offset": 1.0, "color": "#020617", "opacity": 0.9 }
                ]
            }
        }),
        json!({
            "command": "paint.gradient",
            "arguments": {
                "layerId": "$shade",
                "target": "mask",
                "startX": 0, "startY": 0, "endX": 640, "endY": 0,
                "fgHex": "#ffffff",
                "bgHex": "#000000"
            }
        }),
        json!({
            "command": "layer.addAdjustment",
            "saveAs": "$adj",
            "arguments": { "kind": "exposure", "name": "Highlight Lift", "clipToBelow": true, "afterLayerId": "$shade" }
        }),
        json!({
            "command": "path.create",
            "arguments": {
                "name": "Runner Curve",
                "closed": true,
                "points": [
                    { "x": 60, "y": 300, "handleOutX": 140, "handleOutY": 260 },
                    { "x": 240, "y": 340, "handleInX": 180, "handleInY": 380 },
                    { "x": 120, "y": 420 }
                ]
            }
        }),
        json!({
            "command": "path.stroke",
            "arguments": { "pathId": "$lastPath", "layerId": "$shade", "colorHex": "#f43f5e", "lineWidth": 3.0 }
        }),
        json!({
            "command": "path.toSelection",
            "arguments": { "pathId": "$lastPath", "mode": "replace" }
        }),
        json!({
            "command": "mask.add",
            "arguments": { "layerId": "$valve", "init": "selection", "replace": true }
        }),
        json!({
            "command": "select.clear",
            "arguments": {}
        }),
        json!({
            "command": "layer.groupSelected",
            "saveAs": "$partsGroup",
            "arguments": { "layerIds": ["Intake Valve", "Cam Lobe"], "name": "Technical Parts" }
        }),
        json!({
            "command": "text.create",
            "saveAs": "$axisLabel",
            "arguments": {
                "content": "PRESSURE (BAR)",
                "name": "Axis Label",
                "x": 40, "y": 240,
                "fontSize": 22,
                "colorHex": "#f8fafc",
                "anchorX": "center",
                "anchorY": "middle",
                "letterSpacing": 2.5,
                "lineSpacing": 2.0,
                "rotation": -90.0,
                "parentId": "Technical Parts"
            }
        }),
        json!({
            "command": "layer.align",
            "arguments": { "layerId": "$arrow", "alignment": "centerH", "relativeTo": "Cam Lobe" }
        }),
    ];

    let rich_out = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_a_id,
        doc_a_inc,
        &rich_steps,
        "external-agent",
        true,
        None,
        Some(session),
        None,
        |_| {},
    )
    .expect("v1.4.0 native Photoshop/vector batch should succeed cleanly");
    assert_eq!(rich_out["executed"], json!(rich_steps.len()));
    assert!(rich_out["results"][3]["data"]["fxLayerId"]
        .as_str()
        .is_some());
    assert!(rich_out["results"][7]["data"]["filterId"]
        .as_str()
        .is_some());
    assert!(rich_out["results"][8]["data"]["pathId"].as_str().is_some());
    assert!(rich_out["results"][13]["data"]["layerId"]
        .as_str()
        .is_some());

    // 4. Native SVG-to-Layers end-to-end execution into real GIMP layers!
    let diagram_svg = r##"
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240">
          <defs>
            <linearGradient id="metal" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#e2e8f0"/>
              <stop offset="100%" stop-color="#475569"/>
            </linearGradient>
          </defs>
          <g id="SVG Engine Block" transform="translate(20, 20)">
            <rect id="Cylinder Wall" x="0" y="0" width="160" height="120" rx="10" fill="url(#metal)" stroke="#0f172a" stroke-width="2"/>
            <circle id="Piston Pin" cx="80" cy="60" r="22" fill="#38bdf8" stroke="#ffffff" stroke-width="2"/>
            <text id="Engine Callout" x="80" y="150" text-anchor="middle" font-size="18" fill="#f8fafc">BORE 86mm</text>
          </g>
        </svg>
        "##;
    let compiled = svg_import::compile_svg_to_layer_steps(
        diagram_svg,
        &svg_import::SvgImportOptions {
            canvas_width: 640.0,
            canvas_height: 480.0,
            parent_group: None,
            root_group_name: None,
            offset_x: 0.0,
            offset_y: 0.0,
            scale: None,
            fit_to_canvas: true,
        },
    )
    .expect("compile svg");
    let svg_out = execute_agent_steps_core(
        &worker_arc,
        &agent,
        &work_dir,
        &doc_a_id,
        doc_a_inc,
        &compiled.steps,
        "external-agent",
        true,
        None,
        Some(session),
        None,
        |_| {},
    )
    .expect("execute compiled SVG into native GIMP layers");
    let sg_str = svg_out["sceneGraph"].to_string();
    assert!(
        sg_str.contains("SVG Engine Block"),
        "Missing SVG group in sceneGraph: {sg_str}"
    );
    assert!(
        sg_str.contains("Cylinder Wall"),
        "Missing SVG rect in sceneGraph: {sg_str}"
    );
    assert!(
        sg_str.contains("Piston Pin"),
        "Missing SVG circle in sceneGraph: {sg_str}"
    );
    assert!(
        sg_str.contains("BORE 86mm"),
        "Missing live SVG text in sceneGraph: {sg_str}"
    );
}

#[test]
fn real_worker_mcp_rejected_first_step_emits_hover_restoration() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
    let worker = Arc::new(worker);
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
    call(
        "layer.setLockContent",
        json!({"layerId":top,"component":"layer","locked":true}),
    );
    let sample =
        || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
    let committed = sample();
    let hover = call(
        "layer.setMode",
        json!({"layerId":top,"mode":"multiply","preview":true}),
    );
    assert_ne!(sample(), committed);

    let mut updates = Vec::new();
    let error = execute_agent_steps_core(
        &worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        &[json!({"command":"layer.fill","arguments":{"layerId":top,"colorHex":"#ff0000"}})],
        "external-agent",
        false,
        None,
        snap["session"].as_str(),
        Some("mcp-client"),
        |event| {
            let AgentDocumentEvent::Updated {
                snapshot,
                dirty,
                count,
                restored_at,
            } = event
            else {
                panic!("expected a canvas refresh")
            };
            assert_eq!(
                restored_at,
                Some((
                    snapshot["revision"].as_u64().unwrap(),
                    snapshot["exchangeSeq"].as_u64().unwrap() - 1
                ))
            );
            assert_eq!(count, 0);
            assert!(!dirty.unwrap().is_empty());
            updates.push(snapshot.clone());
        },
    )
    .unwrap_err();
    assert!(error.contains("TARGET_LOCKED"), "{error}");
    assert_eq!(updates.len(), 1);
    assert_eq!(updates[0]["session"], snap["session"]);
    assert_eq!(updates[0]["document"], snap["document"]);
    assert_eq!(updates[0]["layers"][0]["mode"], "normal");
    assert_eq!(
        updates[0]["revision"],
        hover["snapshot"]["revision"].as_u64().unwrap() + 1
    );
    assert_eq!(sample(), committed);
}

#[test]
fn real_worker_mcp_rejected_mode_commit_reports_and_emits_restoration() {
    assert_rejected_hover_restoration("layer.setMode", "INVALID_ARGUMENT");
    assert_mcp_hover_update("neuralchroma_batch_execute", true, |layer| {
        json!({
            "atomic":false,"steps":[{"command":"layer.setMode",
                "arguments":{"layerId":layer["id"],"mode":"pass-through"}}]
        })
    });
}

#[test]
fn real_worker_mcp_rejected_image_layer_emits_restoration() {
    let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
    assert_mcp_hover_update("neuralchroma_add_image_layer", true, |_| {
        json!({
            "imageBase64":agent_server::encode_base64_str(&png),"position":-1
        })
    });
}

#[test]
fn wave13_mcp_paste_and_live_filter_report_successful_restoration() {
    let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
    assert_mcp_hover_update("neuralchroma_add_image_layer", false, |_| {
        json!({
            "imageBase64":agent_server::encode_base64_str(&png)
        })
    });
    assert_mcp_hover_update("neuralchroma_batch_execute", false, |layer| {
        json!({
            "steps":[{"command":"filter.commitLive","arguments":{
                "layerId":layer["id"],"operation":"gegl:exposure","properties":{"exposure":0.0}}}]
        })
    });
}

#[test]
fn real_worker_mcp_noop_opacity_shortcut_emits_begin_damage() {
    assert_mcp_hover_update("neuralchroma_batch_execute", false, |layer| {
        json!({
            "steps":[{"command":"opacity.commit","arguments":{"layerId":layer["id"],"opacity":layer["opacity"]}}]
        })
    });
}

#[test]
fn real_worker_mcp_filter_shortcut_preserves_begin_rejection() {
    assert_mcp_hover_update("neuralchroma_batch_execute", true, |layer| {
        json!({
            "steps":[{"command":"filter.commitLive","arguments":{
                "layerId":layer["id"],"operation":"gegl:exposure","properties":{"exposure":"bad"}}}]
        })
    });
}

#[test]
fn round10_mcp_binding_identity_and_cancelled_launch() {
    let docs = UncertainDocs::default();
    let op = worker::Operation::begin(&docs, "mcp_run_tool").unwrap();
    let active = || docs.lock().unwrap().operations.active().unwrap();
    let id = active().operation_id;
    for name in ["document.snapshot", "layer.exportPng", "document.recipe"] {
        let exchange = worker::Operation::begin(&docs, name).unwrap();
        assert_eq!(active().operation_id, id);
        drop(exchange);
        assert_eq!(active().operation_id, id);
        assert_eq!(active().command, "mcp_run_tool");
    }
    docs.lock().unwrap().operations.cancel_all();
    assert!(op
        .admit::<()>(|| panic!("cancelled bindings must never launch"))
        .unwrap_err()
        .contains("CANCELLED"));
    assert!(worker::Operation::begin(&docs, "layer.exportPng").is_err());
}

#[test]
fn real_worker_mcp_discovery_matches_access_and_edits_shared_artwork() {
    let (host, snap) = wave2_document(json!({"width":64,"height":48,"background":"white"}));
    let worker = Arc::new(host);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |tool, args| mcp_test_call(&worker, &agent, "studio", tool, args);
    let data = |tool, args| {
        let result = call(tool, args);
        assert_eq!(result["isError"], false, "{result}");
        serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    let listing = data("neuralchroma_list_commands", json!({"batchOnly":true}));
    let names: std::collections::BTreeSet<_> = listing["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap())
        .collect();
    assert_eq!(listing["count"], names.len());
    for meta in registry::COMMANDS
        .iter()
        .filter(|m| m.vision_action.is_none())
    {
        let allowed = meta.json_allowed
            && !meta.external_file_blocked
            && validate_document_scope(meta.name).is_ok();
        assert_eq!(names.contains(meta.name), allowed, "{}", meta.name);
    }
    let describe = |query: &str| {
        data(
            "neuralchroma_describe_command",
            json!({"query":query, "batchOnly":true}),
        )
    };
    let shared = describe("shared smart object");
    assert!(shared["commands"]
        .as_array()
        .unwrap()
        .iter()
        .any(|c| c["command"] == "layer.duplicate" && c["mcp"]["atomic"] == "supported"));
    assert_eq!(describe("smart.link")["matchCount"], 0);
    assert_eq!(
        describe("image.convertMode")["commands"][0]["mcp"]["atomic"],
        "conditional"
    );
    let target = json!({"document":snap["document"],"incarnation":snap["incarnation"]});
    let scene = || data("neuralchroma_scene_graph", target.clone());
    let root = scene()["layers"][0]["id"].clone();
    let batch = |steps: Value| {
        let mut args = target.clone();
        args["steps"] = steps;
        data("neuralchroma_batch_execute", args)
    };
    let example = |cmd: &str| {
        let info = describe(cmd);
        info["commands"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["command"] == cmd)
            .unwrap()["example"]
            .clone()
    };
    batch(
        json!([example("document.slices"),example("document.layerComp"),
        {"command":"smart.convert","arguments":{"layerIds":[root]}},
        {"command":"layer.duplicate","arguments":{"layerId":"$lastLayer"}},
        {"command":"smart.copy","arguments":{"layerId":"$lastLayer"}}]),
    );
    let graph = scene();
    assert_eq!(graph["webSlices"][0]["name"], "Hero");
    assert_eq!(graph["layerComps"][0]["name"], "Alternative");
    let ids: Vec<_> = graph["layers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["smartObject"]["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 3);
    assert_eq!(
        ids.iter().collect::<std::collections::BTreeSet<_>>().len(),
        2
    );
    for command in [
        "smart.link",
        "paint.exportAbr",
        "edit.copyToPng",
        "layer.pastePng",
        "document.exportRegion",
        "clipboard.read",
    ] {
        let mut args = target.clone();
        args["atomic"] = json!(true);
        args["steps"] = json!([{"command":command,"arguments":{}}]);
        let error = call("neuralchroma_batch_execute", args);
        assert_eq!(error["isError"], true, "{command}: {error}");
    }
    assert_eq!(scene()["revision"], graph["revision"]);
}

#[test]
fn compact_mcp_graph_omits_private_source_paths_and_tile_payloads() {
    let graph = agent_server::compact_scene_graph(&json!({
        "colorProfile":{"indexedColors":["#101010","#ffffff"]},
        "layers":[{"smartObject":{"linkedFile":"/private/source.psd","format":"psd","id":"logo"},
        "fillSource":{"kind":"pattern","tile":"private bytes"}}],
        "alphaChannels":[{"id":"spot","plate":{"mode":"spot","profile":"/private/p.icc"}}]
    }));
    assert!(!graph.to_string().contains("private"));
    assert_eq!(graph["layers"][0]["smartObject"]["linked"], true);
    assert_eq!(graph["alphaChannels"][0]["plate"]["mode"], "spot");
    assert_eq!(graph["indexedColors"][0], "#101010");
}

#[test]
fn real_worker_mcp_filter_and_palette_workflow_uses_discovered_examples() {
    let (host, snap) = wave2_document(json!({"width":32,"height":24,"background":"white"}));
    let worker = Arc::new(host);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |tool, args| {
        let response = mcp_test_call(&worker, &agent, "colors", tool, args);
        assert_eq!(response["isError"], false, "{response}");
        serde_json::from_str::<Value>(response["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    let target = json!({"document":snap["document"],"incarnation":snap["incarnation"]});
    let scene = || call("neuralchroma_scene_graph", target.clone());
    let active = scene()["layers"][0]["id"].clone();
    assert!(active.is_string());
    let examples = call("neuralchroma_describe_command", json!({"batchOnly":true}));
    let run = |cmd: &str, layer: &Value| {
        let mut example = examples["commands"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["command"] == cmd)
            .unwrap()["example"]
            .clone();
        if example["arguments"]["layerId"] == "$activeLayer" {
            example["arguments"]["layerId"] = layer.clone();
        }
        let mut args = target.clone();
        args["steps"] = json!([example]);
        call("neuralchroma_batch_execute", args)
    };
    run("filter.applyStack", &active);
    assert_eq!(
        scene()["layers"][0]["filters"][0]["op"],
        "gegl:invert-gamma"
    );
    run("image.previewIndexed", &active);
    run("image.convertMode", &active);
    let indexed = scene();
    assert_eq!(indexed["baseType"], "indexed");
    let colors = indexed["indexedColors"].as_array().unwrap();
    assert!(!colors.is_empty() && colors.len() <= 32);
}
