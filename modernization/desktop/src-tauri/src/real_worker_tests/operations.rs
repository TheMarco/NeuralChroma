// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn studio_commit_post_message_decodes_packed_bytes() {
    use tauri::ipc::InvokeBody;
    let header = json!({"expectedSession":"worker", "document":"doc-1", "incarnation":7, "layerId":"layer-2",
            "width":1, "height":1});
    let pixels = [0, 127, 128, 255];
    let frame = worker::pack_binary_frame(&header, &pixels).unwrap();
    let mut bytes = json!(frame);
    let (meta, rgba) = unpack_studio_commit(&InvokeBody::Json(bytes.clone())).unwrap();
    assert_eq!(meta.layer_id.as_deref(), Some("layer-2"));
    assert_eq!(meta.incarnation, 7);
    assert_eq!(rgba, pixels);
    for (depth, size) in [(24, 12), (16, 4), (32, 15), (32, 17)] {
        let mut invalid = header.clone();
        invalid["bitDepth"] = json!(depth);
        let frame = worker::pack_binary_frame(&invalid, &vec![0; size]).unwrap();
        assert!(unpack_studio_commit(&InvokeBody::Raw(frame)).is_err());
    }
    for invalid in [json!(-1), json!(256), json!(0.5), json!("0")] {
        bytes[frame.len() - 1] = invalid;
        assert!(unpack_studio_commit(&InvokeBody::Json(bytes.clone())).is_err());
    }
}

#[test]
fn wave3_duplicated_group_has_independent_fx_companion() {
    let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let group = request("layer.create", json!({"kind":"group","name":"Original"}));
    let child = request(
        "layer.create",
        json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}),
    );
    let style = |id: &Value, blur| {
        request(
            "layer.applyStyle",
            json!({"layerId":id,"styles":{"dropShadow":{"enabled":true,"blur":blur}}}),
        )
    };
    let original = style(&child["layerId"], 2);
    let copy = request("layer.duplicate", json!({"layerId":group["layerId"]}));
    let children = |data: &Value, id: &Value| {
        data["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == *id)
            .unwrap()["children"]
            .as_array()
            .unwrap()
            .clone()
    };
    let copied = children(&copy, &copy["layerId"]);
    assert_eq!(copied.len(), 2);
    let edited = style(&copied[1]["id"], 7);
    for (id, fx) in [
        (&group["layerId"], &original["fxLayerId"]),
        (&copy["layerId"], &edited["fxLayerId"]),
    ] {
        let layers = children(&edited, id);
        assert_eq!(layers.len(), 2, "{layers:?}");
        assert_eq!(layers[0]["id"], *fx);
        assert!(layers[0]["name"].as_str().unwrap().contains("· fx"));
    }
    assert_ne!(edited["fxLayerId"], original["fxLayerId"]);
    assert_ne!(edited["fxLayerId"], copied[0]["id"]);
}

#[test]
fn wave3c_same_parent_colliding_uid_never_steals_or_deletes_original_fx() {
    let mut temps = TempFileGuard::default();
    // Original's FX comes first, so a UID-only search would always steal it.
    let (worker, path) = same_parent_fx_fixture(&mut temps, ["Duplicate", "Original"]);

    // Reopen for every edit so even a direct disable sees the collision.
    for (position, missing, restyle) in [
        (3, false, true),
        (3, false, false),
        (0, true, false),
        (1, true, true),
        (1, true, false),
        (1, false, true),
        (1, false, false),
    ] {
        let opened =
            protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
        let snap = &opened["snapshot"];
        let request = |cmd, args| protected_test_request(&worker, snap, cmd, args);
        let group = &snap["layers"][0];
        let before = group["children"].as_array().unwrap();
        assert_eq!(before.len(), 4);
        assert_eq!(before[1]["name"], "Original");
        assert_eq!(before[3]["name"], "Duplicate");
        let id = &before[3]["id"];
        if missing {
            request("layer.delete", json!({"layerId":before[2]["id"]}));
        } else if position == 1 {
            request(
                "layer.reorder",
                json!({"layerId":before[2]["id"],"parentId":group["id"],"position":1}),
            );
        }
        if position != 3 {
            let moved = request(
                "layer.reorder",
                json!({"layerId":id,"parentId":group["id"],"position":position}),
            );
            let order = moved["snapshot"]["layers"][0]["children"]
                .as_array()
                .unwrap();
            assert_eq!(order[position]["id"], *id);
            if position == 1 {
                // [Original FX, Duplicate, (Duplicate FX), Original]
                assert_eq!(order[0], before[0]);
                assert_eq!(order.last().unwrap(), &before[1]);
            }
        }
        let styles = if restyle {
            json!({"dropShadow":{"enabled":true,"blur":7}})
        } else {
            json!({})
        };
        let edited = request("layer.applyStyle", json!({"layerId":id,"styles":styles}));
        let after = edited["snapshot"]["layers"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(after.len(), 3 + usize::from(restyle));
        assert!(after.contains(&before[0]) && after.contains(&before[1]));
        assert!(after.iter().all(|item| item["id"] != before[2]["id"]));
        let duplicate_at = after.iter().position(|item| item["id"] == *id).unwrap();
        if restyle {
            assert_eq!(after[duplicate_at - 1]["id"], edited["fxLayerId"]);
            assert_ne!(edited["fxLayerId"], before[0]["id"]);
        }
        let disabled = request(
            "layer.applyStyle",
            json!({"layerId":before[1]["id"],"styles":{}}),
        );
        let remaining = disabled["snapshot"]["layers"][0]["children"]
            .as_array()
            .unwrap();
        if position == 3 {
            // Only the intact stack had an unambiguous adjacent pair for Original.
            assert_eq!(remaining.len(), after.len() - 1);
            assert!(!remaining.iter().any(|item| item["id"] == before[0]["id"]));
        } else {
            assert_eq!(remaining.len(), after.len());
            assert!(remaining.contains(&before[0]));
        }
        request("document.close", json!({}));
    }
}

#[test]
fn wave4b_colliding_fx_survives_both_duplicate_first_and_original_first_disable() {
    let mut temps = TempFileGuard::default();
    let (worker, path) = same_parent_fx_fixture(&mut temps, ["Original", "Duplicate"]);
    for (missing, original_first) in [(true, false), (true, true), (false, true)] {
        let opened =
            protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
        let snap = &opened["snapshot"];
        let request = |cmd, args| protected_test_request(&worker, snap, cmd, args);
        let group = &snap["layers"][0];
        let before = group["children"].as_array().unwrap();
        let [duplicate_fx, duplicate, original_fx, original] = before.as_slice() else {
            panic!("unexpected FX stack: {before:?}");
        };
        assert_eq!(duplicate["name"], "Duplicate");
        assert_eq!(original["name"], "Original");
        if missing {
            request("layer.delete", json!({"layerId":duplicate_fx["id"]}));
            let moved = request(
                "layer.reorder",
                json!({"layerId":duplicate["id"],
                    "parentId":group["id"],"position":1}),
            );
            assert_eq!(
                moved["snapshot"]["layers"][0]["children"],
                json!([original_fx, duplicate, original])
            );
        }
        let (first, second) = if original_first {
            (original, duplicate)
        } else {
            (duplicate, original)
        };
        let disable = |owner: &Value| {
            request(
                "layer.applyStyle",
                json!({"layerId":owner["id"],"styles":{}}),
            )
        };
        let edited = disable(first);
        let after = edited["snapshot"]["layers"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(after.len(), 3);
        assert_eq!(&after[0], if missing { original_fx } else { duplicate_fx });
        assert_eq!(after[1]["id"], duplicate["id"]);
        assert_eq!(after[2]["id"], original["id"]);

        let disabled = disable(second);
        let remaining = disabled["snapshot"]["layers"][0]["children"]
            .as_array()
            .unwrap();
        assert_eq!(remaining.len(), 2 + usize::from(missing));
        if missing {
            assert_eq!(&remaining[0], original_fx);
        }
        assert_eq!(remaining[remaining.len() - 2]["id"], duplicate["id"]);
        assert_eq!(remaining.last().unwrap()["id"], original["id"]);
        request("document.close", json!({}));
    }
}

#[test]
fn wave3b_legacy_colliding_uid_retags_sibling_fx_without_stacking_or_touching_original() {
    let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let group = request("layer.create", json!({"kind":"group","name":"Original"}));
    let child = request(
        "layer.create",
        json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}),
    );
    request(
        "layer.applyStyle",
        json!({"layerId":child["layerId"],
            "styles":{"dropShadow":{"enabled":true,"blur":2}}}),
    );
    let copy = request("layer.duplicate", json!({"layerId":group["layerId"]}));
    request(
        "layer.rename",
        json!({"layerId":copy["layerId"],"name":"Duplicate"}),
    );
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "legacy-fx", "xcf");
    request("document.saveCopy", json!({"destPath":path}));
    request("document.close", json!({}));
    force_legacy_fx_collision(&path);
    let reopened =
        protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
    let next = &reopened["snapshot"];
    let children = |snapshot: &Value, name: &str| {
        snapshot["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == name)
            .unwrap()["children"]
            .as_array()
            .unwrap()
            .clone()
    };
    let original = children(next, "Original");
    let duplicate = children(next, "Duplicate");
    assert_eq!((original.len(), duplicate.len()), (2, 2));
    let id = &duplicate[1]["id"];
    let restyle = |styles| {
        protected_test_request(
            &worker,
            next,
            "layer.applyStyle",
            json!({"layerId":id, "styles":styles}),
        )
    };
    let edited = restyle(json!({"dropShadow":{"enabled":true,"blur":7}}));
    let updated = children(&edited["snapshot"], "Duplicate");
    assert_eq!(updated.len(), 2);
    assert_eq!(updated[0]["id"], edited["fxLayerId"]);
    assert_ne!(updated[0]["id"], duplicate[0]["id"]);
    assert_eq!(updated[1]["id"], *id);
    assert_eq!(children(&edited["snapshot"], "Original"), original);
    let disabled = restyle(json!({}));
    let remaining = children(&disabled["snapshot"], "Duplicate");
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0]["id"], *id);
    assert_eq!(children(&disabled["snapshot"], "Original"), original);

    // With the duplicate's sibling missing, the original is the only
    // matching FX in the document. Disabling must leave it alone.
    let reopened =
        protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
    let next = &reopened["snapshot"];
    let original = children(next, "Original");
    let duplicate = children(next, "Duplicate");
    protected_test_request(
        &worker,
        next,
        "layer.delete",
        json!({"layerId":duplicate[0]["id"]}),
    );
    let disabled = protected_test_request(
        &worker,
        next,
        "layer.applyStyle",
        json!({"layerId":duplicate[1]["id"],"styles":{}}),
    );
    assert_eq!(children(&disabled["snapshot"], "Original"), original);
    assert_eq!(children(&disabled["snapshot"], "Duplicate").len(), 1);
}

#[test]
fn wave2_studio_frames_legacy_and_generator_offsets() {
    use tauri::ipc::InvokeBody;
    let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
    let mut meta = json!({"expectedSession":snap["session"],"document":snap["document"], "incarnation":snap["incarnation"],
            "width":2, "height":1, "asNewLayerName":"Warp ✓"});
    let pixels = [1, 2, 3, 255, 4, 5, 6, 255];
    let raw = |header: &Value| InvokeBody::Raw(worker::pack_binary_frame(header, &pixels).unwrap());
    let commit = |body: InvokeBody| {
        let (args, rgba) = unpack_studio_commit(&body).unwrap();
        assert_eq!(rgba, pixels);
        let env = commit_studio_pixels(
            &worker,
            &std::env::temp_dir(),
            args,
            rgba,
            |_| unreachable!(),
        )
        .unwrap();
        assert_eq!(env["ok"], true, "{env}");
        env["data"]["snapshot"]["layers"][0].clone()
    };
    let generated = commit(raw(&meta));
    assert_eq!(generated["offsetX"], 0);
    assert_eq!(generated["name"], "Warp ✓");
    meta["layerId"] = generated["id"].clone();
    protected_test_request(
        &worker,
        &snap,
        "layer.translate",
        json!({"layerId":meta["layerId"], "dx":7, "dy":9}),
    );
    assert_eq!(commit(raw(&meta))["offsetY"], 9);
    meta["placeAtOrigin"] = json!(true);
    assert_eq!(commit(raw(&meta))["offsetY"], 0);
    meta["placeAtOrigin"] = json!(false);
    meta["offsetX"] = json!(-2);
    meta["rgba"] = json!(pixels);
    let legacy = commit(InvokeBody::Json(meta));
    assert_eq!(legacy["offsetX"], -2);
    assert_eq!(legacy["offsetY"], 0);
    assert!(unpack_studio_commit(&InvokeBody::Raw(vec![255; 5])).is_err());
}

#[test]
fn wave2_depth_frame_splits_png_payloads() {
    let depth = formats::encode_rgba_png(1, 1, &[11, 11, 11, 255]);
    let source = formats::encode_rgba_png(1, 1, &[100, 6, 18, 255]);
    let frame = DepthMap {
        meta: json!({"ok":true}),
        depth: depth.clone(),
        source: source.clone(),
    }
    .frame()
    .unwrap();
    let n = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
    let header: Value = serde_json::from_slice(&frame[4..4 + n]).unwrap();
    assert_eq!(
        header,
        json!({"meta":{"ok":true}, "depthLen":depth.len(), "srcLen":source.len()})
    );
    assert_eq!(frame[4 + n..], [depth, source].concat());
}

#[test]
fn wave2_expand_protects_offset_transparency_and_gaps() {
    let src = [1, 2, 3, 0, 10, 20, 30, 255];
    let (mut data, mask) =
        outpaint_border(&|| Ok(()), &src, (2, 1), (6, 4), (10, 8), (2, 2), (4, 3)).unwrap();
    assert_eq!(mask.iter().filter(|&&m| m).count(), 80 - 24);
    vision::patchmatch_inpaint_rgba(&|| Ok(()), &mut data, &mask, 10, 8).unwrap();
    assert_eq!(data[34 * 4..36 * 4], src);
    assert_eq!(data[32 * 4 + 3], 0);
}

#[test]
fn wave13_duplicate_names_require_an_id_even_without_session() {
    let args = json!({"name":"Untitled.xcf","width":8,"height":8});
    let (worker, a) = wave2_document(args.clone());
    let worker = Arc::new(worker);
    protected_test_request(&worker, &Value::Null, "document.create", args);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    for tool in [
        "neuralchroma_activate_document",
        "neuralchroma_visual_diff",
        "aimp_visual_diff",
        "neuralchroma_batch_execute",
    ] {
        for query in ["Untitled.xcf", "TITLED", "doc-2"] {
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,
                    "arguments":{"document":query,"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]}}});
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
            assert_eq!(result["isError"], query != "doc-2", "{tool}: {result}");
            if query == "TITLED" && tool != "neuralchroma_activate_document" {
                assert!(response.contains("not found"), "{response}");
            } else if query != "doc-2" {
                for hint in ["Ambiguous", "doc-1", "doc-2", "Untitled.xcf"] {
                    assert!(response.contains(hint), "{response}");
                }
            }
        }
    }
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"],
        a["revision"]
    );
}

#[test]
fn wave13_provenance_is_scoped_to_the_observed_document_generation() {
    let (worker, _) = wave2_document(json!({"width":8,"height":8}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |tool, args| mcp_test_call(&worker, &agent, "ledger", tool, args);
    let report = || call("neuralchroma_provenance_report", json!({}));
    let resource = || {
        let body = json!({"jsonrpc":"2.0","id":1,"method":"resources/read",
                "params":{"uri":"neuralchroma://provenance.json"}});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(
            &|_| {},
            &worker,
            &agent,
            &std::env::temp_dir(),
            "POST",
            "/mcp",
            &body.to_string(),
            Some("ledger"),
        );
        let value: Value = serde_json::from_str(&response).unwrap();
        assert!(value.get("error").is_none(), "{response}");
        response
    };
    assert_eq!(
        call(
            "neuralchroma_batch_execute",
            json!({"steps":[{"command":"layer.create",
            "label":"private A","arguments":{"name":"A"}}]})
        )["isError"],
        false
    );
    assert!(report().to_string().contains("private A") && resource().contains("private A"));
    let late = agent.provenance.lock().unwrap()[0].clone();
    worker.lock().unwrap().restart().unwrap();
    let b = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"width":8,"height":8}),
    );
    assert_eq!(b["snapshot"]["document"], "doc-1");
    assert_eq!(
        call("neuralchroma_documents_list", json!({}))["isError"],
        false
    );
    agent.record_provenance(late.clone());
    assert!(agent.provenance.lock().unwrap().is_empty());
    agent.record_provenance(agent_server::ProvenanceEntry {
        worker_session: b["snapshot"]["session"].as_str().unwrap().into(),
        incarnation: 99,
        ..late
    });
    assert_eq!(report()["content"][0]["text"], "[]");
    assert!(!resource().contains("private A"));
}

#[test]
fn non_atomic_worker_failure_stops_and_emits_only_applied_steps() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let layer = &snap["layers"][0]["id"];
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let steps = [
        json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Applied"}}),
        json!({"command":"layer.setMode","arguments":{"layerId":layer,"mode":"not-a-mode"}}),
        json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Should never run"}}),
    ];
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let mut updates = Vec::new();
    let err = execute_agent_steps_core(
        &worker,
        &agent,
        &std::env::temp_dir(),
        doc,
        inc,
        &steps,
        "external-agent",
        false,
        None,
        snap["session"].as_str(),
        None,
        |event| {
            if let AgentDocumentEvent::Updated {
                snapshot, count, ..
            } = event
            {
                updates.push((snapshot["layers"][0]["name"].clone(), count));
            }
        },
    )
    .unwrap_err();
    assert!(err.starts_with("Step 2 (layer.setMode) failed:"), "{err}");
    assert!(
        err.contains("1 of 3 steps completed before failure"),
        "{err}"
    );
    assert_eq!(updates, [(json!("Applied"), 1)]);
    assert_eq!(
        fetch_document_snapshot(&worker, doc, inc).unwrap()["layers"][0]["name"],
        "Applied"
    );

    // A query has no damage. setResolution omits damage, so even a
    // mixed batch with an explicit damage report needs a full refresh.
    let mut damage = Vec::new();
    let mixed = [
        json!({"command":"layer.setVisibility","arguments":{"layerId":layer,"visible":false}}),
        json!({"command":"image.setResolution","arguments":{"resolutionX":144,"resolutionY":144}}),
    ];
    for (batch, success) in [
        (&[json!({"command":"document.snapshot"})][..], true),
        (&mixed[..], true),
        (&steps[..2], false),
    ] {
        let result = execute_agent_steps_core(
            &worker,
            &agent,
            &std::env::temp_dir(),
            doc,
            inc,
            batch,
            "external-agent",
            true,
            None,
            snap["session"].as_str(),
            None,
            |event| {
                if let AgentDocumentEvent::Updated { dirty, .. } = event {
                    damage.push(json!(dirty));
                }
            },
        );
        assert_eq!(result.is_ok(), success, "{result:?}");
    }
    assert_eq!(damage, [json!([]), Value::Null, Value::Null]);
}

#[test]
fn wave17_deferred_uploads_keep_their_original_canvas() {
    let (worker, first) = wave2_document(json!({"width":8,"height":8}));
    let second = protected_test_request(
        &worker,
        &Value::Null,
        "document.create",
        json!({"width":16,"height":16}),
    )["snapshot"]
        .clone();
    let root = std::env::temp_dir().join(unique_work_stem("wave17-canvases"));
    let stage = |doc: &Value| {
        let context = McpBindingContext {
            worker: &worker,
            session: doc["session"].as_str(),
            document: doc["document"].as_str(),
            incarnation: doc["incarnation"].as_u64().unwrap(),
            active_layer_id: None,
            scope: Some("canvas"),
        };
        let binding = McpCanvasBinding {
            source: "full-canvas".into(),
            format: "scenario-asset".into(),
            disk_path: None,
        };
        resolve_mcp_bindings(
            context,
            &root,
            Some([("input".into(), binding)].into()),
            &mut json!({}),
        )
        .unwrap()
    };
    let (_, a, owner_a) = stage(&first);
    let (_, b, owner_b) = stage(&second);
    assert_ne!(a[0].file_path, b[0].file_path);
    assert_eq!(image::image_dimensions(&b[0].file_path).unwrap(), (16, 16));
    drop(owner_b);
    assert!(!b[0].file_path.exists());
    assert_eq!(image::image_dimensions(&a[0].file_path).unwrap(), (8, 8));
    drop(owner_a);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn wave17_doc_command_requires_a_bound_session_before_dispatch() {
    for session in [None, Some(""), Some("  ")] {
        assert_eq!(
            validate_doc_session(Some("doc-1"), session)
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT"
        );
    }
    assert!(validate_doc_session(None, None).is_ok());
    assert!(validate_doc_session(Some("doc-1"), Some("W1")).is_ok());
}

#[test]
fn wave17_uncertainty_revokes_exit_until_explicit_discard() {
    let session = "W1";
    let mut guard = NativeDocumentGuard::default();
    guard.enter(Some(session.into()));
    assert!(guard.authorize_exit());
    guard.uncertain(session, "doc-1", 1, Some(21));
    assert!(!guard.allow_exit.load(std::sync::atomic::Ordering::SeqCst));
    guard
        .allow_exit
        .store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(guard.exit_veto(0));
    assert!(!guard.authorize_exit());
    guard.discard((session.into(), "doc-1".into(), 2));
    assert!(guard.exit_veto(0));
    guard.discard((session.into(), "doc-1".into(), 1));
    guard.uncertain(session, "doc-1", 1, Some(21));
    assert!(guard.exit_veto(0));
    assert!(guard.authorize_exit());
    assert!(!guard.exit_veto(0));
}

#[test]
fn wave17_corrupt_matte_rollback_publishes_duplicate_restoration() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}),
    );
    let dir = std::env::temp_dir().join(unique_work_stem("conflict"));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("matte.png");
    std::fs::write(&path, b"bad PNG").unwrap();
    let seq = worker.lock().unwrap().exchange_seq();
    let notified = std::cell::Cell::new(false);
    let result = resolve_vision_conflict_core(
        |event| {
            assert!(worker.try_lock().is_ok());
            let AgentDocumentEvent::Updated {
                snapshot,
                dirty: None,
                count: 0,
                restored_at: Some(stamp),
            } = event
            else {
                panic!("missing rollback update")
            };
            assert_eq!(stamp.1, seq + 2);
            assert_eq!(snapshot["layers"].as_array().unwrap().len(), 1);
            assert_eq!(snapshot["layers"][0]["mode"], snap["layers"][0]["mode"]);
            notified.set(true);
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
    assert!(result.is_err() && notified.get(), "{result:?}");
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn wave16_native_quit_is_guarded_before_ui_sync() {
    let docs = UncertainDocs::default();
    docs.lock().unwrap().enter(Some("W1".into()));
    let notify = || {
        record_uncertain_event(
            &docs,
            &AgentDocumentEvent::Uncertain {
                document: "doc-1",
                incarnation: 1,
                session: "W1",
                code: "FRAME_TOO_LARGE",
                message: "uncertain",
                exchange_seq: Some(21),
                restored_at: None,
            },
        )
    };
    let reply = || should_terminate_reply_for_state(docs.lock().unwrap().pending.len(), false);
    let observe = |cmd, inc, seq| {
        docs.lock().unwrap().observe(
            cmd,
            "W1",
            "doc-1",
            inc,
            &json!({"ok":true,"exchangeSeq":seq}),
        )
    };
    notify();
    assert_eq!(reply(), NS_TERMINATE_CANCEL);
    observe("document.save", 1, 21);
    observe("document.save", 2, 22);
    observe("document.saveCopy", 1, 23);
    assert_eq!(reply(), NS_TERMINATE_CANCEL);
    observe("document.save", 1, 24);
    notify(); // delayed delivery
    assert_eq!(reply(), NS_TERMINATE_NOW);
    docs.lock().unwrap().uncertain("W1", "doc-1", 1, Some(25));
    assert_eq!(reply(), NS_TERMINATE_CANCEL);
    observe("document.close", 1, 26);
    assert_eq!(reply(), NS_TERMINATE_NOW);
    docs.lock().unwrap().enter(Some("W2".into()));
    notify();
    assert_eq!(reply(), NS_TERMINATE_NOW);
}

#[test]
fn wave16_studio_and_graph_uncertainty_are_bound_before_return() {
    for studio in [true, false] {
        let (worker, snap) = near_limit_document(400);
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let session = snap["session"].as_str().unwrap();
        let id = &snap["layers"][0]["id"];
        let docs = worker.lock().unwrap().uncertain_docs.clone();
        let mut notified = false;
        let emit = |event: AgentDocumentEvent<'_>| {
            assert_eq!(docs.lock().unwrap().pending.len(), 1);
            let AgentDocumentEvent::Uncertain {
                document,
                incarnation,
                session: origin,
                ..
            } = event
            else {
                panic!("missing uncertainty")
            };
            assert_eq!((document, incarnation, origin), (doc, inc, session));
            notified = true;
        };
        let env = if studio {
            let meta = serde_json::from_value(json!({
                "document":doc, "incarnation":inc, "expectedSession":session, "layerId":id,
                "width":8, "height":8, "asNewLayerName":"Color Wheels".repeat(15),
            }))
            .unwrap();
            commit_studio_pixels(&worker, &std::env::temp_dir(), meta, vec![255; 256], emit)
                .unwrap()
        } else {
            let begin = protected_test_request(
                &worker,
                &snap,
                "filter.previewBegin",
                json!({"operation":"gegl:exposure","layerId":id,"name":"F".repeat(1024),
                           "properties":{"exposure":0.5}}),
            );
            let mut env = worker
                .lock()
                .unwrap()
                .request_bound(
                    "filter.commitLive",
                    Some(session),
                    Some(doc),
                    Some(inc),
                    None,
                    json!({"previewId":begin["previewId"]}),
                )
                .unwrap()
                .0;
            assert!(worker_outcome_uncertain(&env));
            report_vision_uncertainty(&mut env, session, doc, inc, emit);
            env
        };
        assert!(notified);
        assert_eq!(env["uncertainOutcome"], true);
        assert_eq!(env["requestDocument"]["session"], session);
    }
}

#[test]
fn wave15_oversized_direct_mutation_preserves_restoration_details() {
    let (worker, snap) = near_limit_document(320);
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}),
    );
    let env = worker
        .lock()
        .unwrap()
        .request(
            "layer.create",
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            json!({"name":"A".repeat(220)}),
        )
        .unwrap()
        .0;
    assert!(worker_outcome_uncertain(&env), "{}", env["error"]);
    let details = &env["error"]["details"];
    assert_eq!(details["document"], snap["document"]);
    assert_eq!(details["incarnation"], snap["incarnation"]);
    assert_eq!(details["restoredPreview"], true);
    let stamp = (
        details["revision"].as_u64().unwrap(),
        env["exchangeSeq"].as_u64().unwrap(),
    );
    assert_eq!(restoration_stamp(&env), Some(stamp));
    let binding = AgentSessionBinding {
        worker_session: snap["session"].as_str().unwrap().to_owned(),
        document: snap["document"].as_str().unwrap().to_owned(),
        incarnation: snap["incarnation"].as_u64().unwrap(),
    };
    let notified = std::cell::Cell::new(false);
    let error = check_mcp_response(&worker, &binding, &env, &|event| {
        if let AgentDocumentEvent::Uncertain {
            restored_at,
            exchange_seq,
            ..
        } = event
        {
            assert_eq!(restored_at, Some(stamp));
            assert_eq!(exchange_seq, Some(stamp.1));
            notified.set(true);
        }
    })
    .unwrap_err();
    assert!(error.starts_with("FRAME_TOO_LARGE:"));
    assert!(notified.get());
}

#[test]
fn wave14_filter_uncertainty_survives_oversized_restoration_refresh() {
    for atomic in [false, true] {
        check_oversized_filter_restoration(atomic);
    }
}

#[test]
fn wave13_direct_paste_reports_uncertain_commit_and_cleans_staging_files() {
    let (worker, snap) = wave2_document(json!({
        "name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8
    }));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let dir = std::env::temp_dir().join(unique_work_stem("paste"));
    let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
    let uncertain = std::cell::Cell::new(false);
    let paste = |args: Value| {
        let mut args = args;
        args["imageBase64"] = json!(agent_server::encode_base64_str(&png));
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                "params":{"name":"neuralchroma_add_image_layer","arguments":args}});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(
            &|event| {
                if let AgentDocumentEvent::Uncertain {
                    document,
                    incarnation,
                    session,
                    code,
                    ..
                } = event
                {
                    assert_eq!(
                        (document, incarnation, code),
                        ("doc-1", 1, "FRAME_TOO_LARGE")
                    );
                    assert_eq!(snap["session"], session);
                    uncertain.set(true);
                }
            },
            &worker,
            &agent,
            &dir,
            "POST",
            "/mcp",
            &body.to_string(),
            Some("paste"),
        );
        serde_json::from_str::<Value>(&response).unwrap()["result"].clone()
    };
    assert_eq!(paste(json!({"parentGroup":"missing"}))["isError"], true);
    let work = dir.join("agent-work");
    assert_eq!(std::fs::read_dir(&work).unwrap().count(), 0);
    {
        let mut temps = TempFileGuard::default();
        assert_ne!(
            temps.path(&work, "agent-img", "png"),
            temps.path(&work, "agent-img", "png")
        );
    }
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({
            "layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true
        }),
    );
    for i in 1..=16 {
        let result = paste(json!({"name":format!("{i}-{}", "z".repeat(220))}));
        if result["isError"] == true {
            assert!(
                result.to_string().contains("FRAME_TOO_LARGE"),
                "{}",
                result.to_string().chars().take(300).collect::<String>()
            );
            let history = protected_test_request(&worker, &snap, "history.list", json!({}));
            assert_eq!(history["undo"].as_array().unwrap().len(), i);
            break;
        }
    }
    assert!(uncertain.get());
    assert_eq!(std::fs::read_dir(&work).unwrap().count(), 0);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn external_destinations_require_matching_extensions() {
    for (fmt, exts) in [
        ("psd", "psd"),
        ("psb", "psb"),
        ("heic", "heic heif"),
        ("pdf", "pdf"),
        ("cmyk-tiff", "tif tiff"),
        ("cmyk", "tif tiff"),
        ("cmyk-jpeg", "jpg jpeg"),
        ("svg", "svg"),
        ("gif", "gif"),
        ("bmp", "bmp"),
        ("avif", "avif"),
        ("exr", "exr"),
    ] {
        for ext in exts.split_whitespace() {
            validate_external_destination(Path::new(&format!("image.{}", ext.to_uppercase())), fmt)
                .unwrap();
        }
        for path in [
            "project.xcf",
            "missing",
            "image.",
            "image.png",
            "image.psd.xcf",
        ] {
            assert!(
                validate_external_destination(Path::new(path), fmt).is_err(),
                "{fmt}: {path}"
            );
        }
    }
    assert!(validate_external_destination(Path::new("project.psb"), "psd").is_err());
    assert!(validate_external_destination(Path::new("project.xcf"), "xcf").is_err());
}

#[test]
fn real_worker_pass_through_and_clipping_are_mutually_exclusive() {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let reject = |cmd, args, code| {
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
        assert_eq!(env["error"]["code"], code, "{env}");
    };
    let group = call("layer.create", json!({"kind":"group","name":"Group"}))["layerId"].clone();
    call(
        "layer.setMode",
        json!({"layerId":group,"mode":"pass-through"}),
    );
    reject(
        "layer.setClipping",
        json!({"layerId":group,"clipped":true}),
        "INVALID_TARGET",
    );
    call("layer.setMode", json!({"layerId":group,"mode":"normal"}));
    let before = call("layer.setClipping", json!({"layerId":group,"clipped":true}));
    call(
        "layer.setMode",
        json!({"layerId":group,"mode":"multiply","preview":true}),
    );
    reject(
        "layer.setMode",
        json!({"layerId":group,"mode":"pass-through"}),
        "INVALID_ARGUMENT",
    );
    let after = call("document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["layers"][0]["mode"], "normal");
    assert_eq!(after["snapshot"]["layers"][0]["clipped"], true);
    assert_eq!(
        after["snapshot"]["history"]["undoDepth"],
        before["snapshot"]["history"]["undoDepth"]
    );

    let other = call("layer.create", json!({"kind":"group","name":"Other"}))["layerId"].clone();
    call("layer.setMode", json!({"layerId":other,"mode":"screen"}));
    reject(
        "layer.setMode",
        json!({"layerIds":[other,group],"mode":"pass-through"}),
        "INVALID_ARGUMENT",
    );
    let after = call("document.snapshot", json!({}));
    assert_eq!(after["snapshot"]["layers"][0]["mode"], "screen");
    assert_eq!(after["snapshot"]["layers"][1]["clipped"], true);
}

#[test]
fn wave13_native_png_warns_when_decoder_drops_bad_iccp() {
    let worker = Mutex::new(require_worker_for_integration_test().expect("build gimp-next-worker"));
    let mut temps = TempFileGuard::default();
    let path = temps.path(&std::env::temp_dir(), "bad-icc", "png");
    let mut png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
    // Valid chunk framing and CRC, invalid compressed profile after IHDR.
    let mut chunk = b"\0\0\0\x09iCCPbad\0\0junk".to_vec();
    chunk.extend_from_slice(&[1, 195, 40, 70]);
    png.splice(33..33, chunk);
    std::fs::write(&path, png).unwrap();
    let data = protected_test_request(
        &worker,
        &Value::Null,
        "document.importImage",
        json!({"path":path}),
    );
    assert_eq!(data["snapshot"]["width"], 1);
    assert!(
        data["snapshot"]["warnings"]
            .to_string()
            .contains("ICC profile"),
        "{data}"
    );
    for len in 0..8 {
        std::fs::write(&path, &b"\x89PNG\r\n\x1a\n"[..len]).unwrap();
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
        assert!(
            env["error"]
                .to_string()
                .contains("Invalid or incomplete png"),
            "{env}"
        );
    }
}

#[test]
fn real_worker_wave5_metadata_icc_dpi_overwrite_float_and_finalize() {
    let mut host = WorkerHost::new();
    if host.restart().is_err() {
        if std::env::var_os("GIMP_NEXT_REQUIRE_WORKER").is_some() {
            panic!("GIMP_NEXT_REQUIRE_WORKER set but worker failed to spawn");
        }
        return;
    }
    let dir = std::env::temp_dir().join(format!("nc-wave5-formats-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("mkdir wave5");

    let base_jpg = tagged_jpeg(&dir);

    // 2. Import seed JPEG -> verify DPI=144, imported=true, path="", importedPath=base_jpg
    let (imp, _, _) = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({ "path": base_jpg.to_string_lossy() }),
        )
        .expect("import seed jpg");
    assert_eq!(imp["ok"], true, "import failed: {imp}");
    let doc_id = imp["data"]["document"].as_str().unwrap().to_string();
    let inc = imp["data"]["incarnation"].as_u64().unwrap();
    let snap = &imp["data"]["snapshot"];
    assert_eq!(snap["imported"], json!(true));
    assert_eq!(snap["path"], json!(""));
    assert_eq!(snap["importedPath"], json!(base_jpg.to_string_lossy()));
    assert!(
        (snap["resolutionX"].as_f64().unwrap() - 144.0).abs() < 0.5,
        "DPI lost on import: {snap}"
    );
    assert!((snap["resolutionY"].as_f64().unwrap() - 72.0).abs() < 0.5);
    assert_eq!((&snap["width"], &snap["height"]), (&json!(24), &json!(32)));

    // Exercise the actual remote binding path, including the recipe used for a layer.
    let worker = Mutex::new(host);
    let bindings = ["canvas", "active-layer"]
        .into_iter()
        .map(|source| {
            (
                source.to_string(),
                McpCanvasBinding {
                    source: source.to_string(),
                    format: "scenario-asset".into(),
                    disk_path: None,
                },
            )
        })
        .collect();
    let (_, uploads, _stage) = resolve_mcp_bindings(
        McpBindingContext {
            worker: &worker,
            session: snap["session"].as_str(),
            document: Some(&doc_id),
            incarnation: inc,
            active_layer_id: snap["layers"][0]["id"].as_str(),
            scope: None,
        },
        &dir,
        Some(bindings),
        &mut json!({}),
    )
    .unwrap();
    assert_eq!(uploads.len(), 2);
    for upload in uploads {
        let bytes = std::fs::read(upload.file_path).unwrap();
        assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 24);
        for tag in ["NeuralCam", "NeuralCreator"] {
            assert!(
                !bytes.windows(tag.len()).any(|w| w == tag.as_bytes()),
                "leaked {tag}"
            );
        }
    }
    let mut host = worker.into_inner().unwrap();

    // Assign Adobe RGB ICC profile so we verify ICC + EXIF + XMP + DPI all survive export!
    let (cp, _, _) = host
        .request(
            "image.colorProfile",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "action": "assign", "preset": "adobe-rgb" }),
        )
        .expect("assign adobe rgb");
    assert_eq!(cp["ok"], true, "assign adobe-rgb failed: {cp}");

    // Exercise the production writer and re-import the files without patching any resources.
    let mut layered_profiles = Vec::new();
    for (ext, depth) in [("psd", 8), ("psb", 16)] {
        let dest = dir.join(format!("tagged.{ext}"));
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        export_document_psd_internal(
            &worker,
            &doc_id,
            inc,
            &session,
            &dest,
            ext == "psb",
            Some(depth),
            &dir,
            &unique_work_stem("test"),
        )
        .unwrap();
        host = worker.into_inner().unwrap();
        let imported = formats::prepare_external_import(&dest, &dir.join(ext)).unwrap();
        assert!((imported.dpi_x.unwrap() - 144.0).abs() < 0.5);
        assert!((imported.dpi_y.unwrap() - 72.0).abs() < 0.5);
        let icc = std::fs::read(imported.icc_path.unwrap()).unwrap();
        assert_eq!(&icc[36..40], b"acsp");
        let bytes = std::fs::read(dest).unwrap();
        let mut section =
            &bytes[34..34 + u32::from_be_bytes(bytes[30..34].try_into().unwrap()) as usize];
        for id in [1005u16, 1039, 1058, 1060] {
            assert_eq!(&section[..4], b"8BIM");
            assert_eq!(&section[4..6], &id.to_be_bytes());
            let len = u32::from_be_bytes(section[8..12].try_into().unwrap()) as usize;
            let data = &section[12..12 + len];
            match id {
                1039 => assert_eq!(data, icc),
                1058 => {
                    assert!(data.starts_with(b"II*\0") || data.starts_with(b"MM\0*"));
                    assert!(data.windows(9).any(|w| w == b"NeuralCam"));
                }
                1060 => assert!(std::str::from_utf8(data).unwrap().contains("NeuralCreator")),
                _ => {}
            }
            section = &section[12 + len + len % 2..];
        }
        assert!(section.is_empty());
        layered_profiles.push((ext, icc));
    }

    // 3. Export to JPEG, PNG, TIFF, and WebP -> verify EXIF, XMP, DPI, and ICC survive across ALL FOUR!
    for (fmt, fname) in [
        ("jpeg", "out.jpg"),
        ("png", "out.png"),
        ("tiff", "out.tif"),
        ("webp", "out.webp"),
    ] {
        let out_path = dir.join(fname);
        let (exp, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": out_path.to_string_lossy(), "format": fmt, "quality": 95 }),
            )
            .expect("export");
        assert_eq!(exp["ok"], true, "export {fmt} failed: {exp}");
        let bytes = std::fs::read(&out_path).expect("read exported file");
        assert!(
            bytes.windows(b"NeuralCam".len()).any(|w| w == b"NeuralCam"),
            "{fmt} export dropped EXIF Make=NeuralCam!"
        );
        assert!(
            bytes
                .windows(b"NeuralCreator".len())
                .any(|w| w == b"NeuralCreator"),
            "{fmt} export dropped XMP dc:creator=NeuralCreator!"
        );
        if fmt == "webp" {
            assert!(
                bytes.windows(4).any(|w| w == b"ICCP"),
                "WebP export did not embed ICCP chunk!"
            );
        }
        // Re-import exported file and verify DPI=144 AND non-sRGB ICC profile survived!
        let (reimp, _, _) = host
            .request(
                "document.importImage",
                None,
                None,
                None,
                json!({ "path": out_path.to_string_lossy() }),
            )
            .expect("reimport");
        assert_eq!(reimp["ok"], true, "reimport {fmt} failed: {reimp}");
        let rs = &reimp["data"]["snapshot"];
        assert!(
            (rs["resolutionX"].as_f64().unwrap() - 144.0).abs() < 1.0,
            "{fmt} round-trip lost DPI 144: got {}",
            rs["resolutionX"]
        );
        assert_eq!(
            rs["colorProfile"]["isBuiltin"],
            json!(false),
            "{fmt} round-trip lost embedded ICC profile: {}",
            rs["colorProfile"]
        );
        let rid = reimp["data"]["document"].as_str().unwrap().to_string();
        let rinc = reimp["data"]["incarnation"].as_u64().unwrap();
        let _ = host.request("document.close", Some(&rid), Some(rinc), None, json!({}));
    }

    // Extract the worker-exported Adobe RGB profile, then paste identical
    // untagged PNG samples with and without that profile into an sRGB image.
    {
        use image::ImageDecoder;
        let mut decoder = image::ImageReader::open(dir.join("out.jpg"))
            .unwrap()
            .into_decoder()
            .unwrap();
        let profile = dir.join("adobe.icc");
        let adobe_rgb = decoder.icc_profile().unwrap().unwrap();
        for (ext, icc) in layered_profiles {
            assert_eq!(
                icc, adobe_rgb,
                "{ext} profile differs from the assigned Adobe RGB profile"
            );
        }
        std::fs::write(&profile, adobe_rgb).unwrap();
        let png = dir.join("layer.png");
        image::RgbaImage::from_pixel(8, 8, image::Rgba([160, 80, 50, 255]))
            .save(&png)
            .unwrap();
        let target = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"width":8,"height":8}),
            )
            .unwrap()
            .0;
        let id = target["data"]["document"].as_str();
        let epoch = target["data"]["incarnation"].as_u64();
        let mut sample = |args| {
            let paste = host
                .request("layer.pastePng", id, epoch, None, args)
                .unwrap()
                .0;
            assert_eq!(paste["ok"], true, "{paste}");
            let pixel = host
                .request("color.sample", id, epoch, None, json!({"x":3,"y":3}))
                .unwrap()
                .0;
            pixel["data"]["documentRgba"][0].as_f64().unwrap()
        };
        let plain = sample(json!({"path":png}));
        let converted = sample(json!({"path":png,"iccPath":profile}));
        assert!(
            converted > plain + 0.04,
            "expected Adobe RGB conversion, {plain} -> {converted}"
        );
        let _ = host.request("document.close", id, epoch, None, json!({}));
    }

    // 4. Extension vs encoder mismatch MUST fail with INVALID_ARGUMENT
    let mismatch = dir.join("wrong.png");
    let (bad_ext, _, _) = host
        .request(
            "document.exportImage",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "destPath": mismatch.to_string_lossy(), "format": "jpeg" }),
        )
        .expect("mismatch request");
    assert_eq!(bad_ext["ok"], false);
    assert_eq!(bad_ext["error"]["code"], json!("INVALID_ARGUMENT"));
    assert!(!mismatch.exists());

    // 5. Overwrite Source: default MUST fail; explicit allowOverwriteSource=true MUST succeed!
    let (blocked_ow, _, _) = host
        .request(
            "document.exportImage",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "destPath": base_jpg.to_string_lossy(), "format": "jpeg", "quality": 90 }),
        )
        .expect("default overwrite blocked");
    assert_eq!(blocked_ow["ok"], false);
    let (allowed_ow, _, _) = host
        .request(
            "document.exportImage",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "destPath": base_jpg.to_string_lossy(),
                "format": "jpeg",
                "quality": 90,
                "allowOverwriteSource": true
            }),
        )
        .expect("explicit overwrite allowed");
    assert_eq!(
        allowed_ow["ok"], true,
        "allowOverwriteSource failed: {allowed_ow}"
    );

    // 6. document.finalizeImport clears undo stack + dirty state
    let (fin, _, _) = host
        .request(
            "document.finalizeImport",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "sourcePath": base_jpg.to_string_lossy() }),
        )
        .expect("finalizeImport");
    assert_eq!(fin["ok"], true, "finalizeImport failed: {fin}");
    assert_eq!(fin["data"]["snapshot"]["dirty"], json!(false));
    assert_eq!(fin["data"]["snapshot"]["history"]["undoCount"], json!(0));
    let _ = host.request("document.close", Some(&doc_id), Some(inc), None, json!({}));

    // 7. 32-bit float linear HDR document -> export 32-bit float TIFF + .hdr -> re-import preserves HDR > 2.0!
    let (fdoc, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "hdr-export.xcf", "width": 16, "height": 16, "precision": "float-linear" }),
            )
            .expect("create float doc");
    let fdid = fdoc["data"]["document"].as_str().unwrap().to_string();
    let finc = fdoc["data"]["incarnation"].as_u64().unwrap();
    let flid = fdoc["data"]["snapshot"]["layers"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let raw_hdr = dir.join("hdr_2_5.raw");
    let mut floats = Vec::with_capacity(16 * 16 * 4 * 4);
    for _ in 0..(16 * 16) {
        for v in [2.5f32, 1.5f32, 0.5f32, 1.0f32] {
            floats.extend_from_slice(&v.to_le_bytes());
        }
    }
    std::fs::write(&raw_hdr, &floats).expect("write raw hdr");
    let (rep, _, _) = host
            .request(
                "layer.replacePixels",
                Some(&fdid),
                Some(finc),
                None,
                json!({ "layerId": flid, "path": raw_hdr.to_string_lossy(), "raw": true, "bitDepth": 32, "width": 16, "height": 16 }),
            )
            .expect("replacePixels hdr");
    assert_eq!(rep["ok"], true);
    for (fmt, fname) in [("tiff", "hdr32.tif"), ("hdr", "hdr32.hdr")] {
        let p = dir.join(fname);
        let (exp, _, _) = host
            .request(
                "document.exportImage",
                Some(&fdid),
                Some(finc),
                None,
                json!({ "destPath": p.to_string_lossy(), "format": fmt, "bitDepth": 32 }),
            )
            .expect("export hdr");
        assert_eq!(exp["ok"], true, "export {fmt} 32-bit failed: {exp}");
        let (reimp, _, _) = host
            .request(
                "document.importImage",
                None,
                None,
                None,
                json!({ "path": p.to_string_lossy() }),
            )
            .expect("reimport hdr");
        assert_eq!(reimp["ok"], true);
        let rprec = reimp["data"]["snapshot"]["precision"]
            .as_str()
            .unwrap_or("");
        assert!(
            rprec.starts_with("float-"),
            "{fmt} lost 32-bit float precision: got {rprec}"
        );
        let rid = reimp["data"]["document"].as_str().unwrap().to_string();
        let rinc = reimp["data"]["incarnation"].as_u64().unwrap();
        let (smp, _, _) = host
            .request(
                "color.sample",
                Some(&rid),
                Some(rinc),
                None,
                json!({ "x": 8, "y": 8 }),
            )
            .expect("sample hdr");
        let r_val = smp["data"]["documentRgba"][0].as_f64().unwrap();
        eprintln!("HDR round-trip {fmt}: precision={rprec}, r={r_val}");
        assert!(r_val > 2.0, "{fmt} clipped HDR value 2.5 down to {r_val}");
        if fmt == "hdr" {
            let (linked, _, _) = host
                .request(
                    "layer.placeLinked",
                    Some(&fdid),
                    Some(finc),
                    None,
                    json!({ "path": p.to_string_lossy(), "x": 0, "y": 0 }),
                )
                .expect("placeLinked hdr");
            assert_eq!(
                linked["ok"], true,
                "layer.placeLinked must decode .hdr via register_raster_loader: {linked}"
            );
        }
        let _ = host.request("document.close", Some(&rid), Some(rinc), None, json!({}));
    }

    // 8. Fast export.estimateSize on large canvas (>1MP)
    let (est, _, _) = host
        .request(
            "export.estimateSize",
            Some(&fdid),
            Some(finc),
            None,
            json!({ "format": "png", "bitDepth": 16 }),
        )
        .expect("estimateSize");
    assert_eq!(est["ok"], true);
    assert!(est["data"]["bytes"].as_u64().unwrap_or(0) > 0);
    let _ = host.request("document.close", Some(&fdid), Some(finc), None, json!({}));
    let _ = std::fs::remove_dir_all(&dir);
}
