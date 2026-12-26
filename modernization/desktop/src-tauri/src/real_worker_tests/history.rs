// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

#[test]
fn wave2_super_res_full_canvas_resizes_and_undo_restores() {
    let (worker, snap) = wave2_document(json!({"width":20,"height":16}));
    let id = snap["layers"][0]["id"].as_str().unwrap();
    let mut temps = TempFileGuard::default();
    let dir = std::env::temp_dir();
    let source = temps.path(&dir, "nc-source", "png");
    let output = temps.path(&dir, "nc-upscale", "png");
    let export = LayerExport::capture(
        &worker,
        snap["session"].as_str().unwrap(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        None,
        id,
        &source,
        false,
    )
    .unwrap();
    image::RgbaImage::new(40, 32).save(&output).unwrap();
    let result = commit_local_vision(
        &export,
        &dir,
        &output,
        json!({}),
        id,
        "super-res",
        false,
        Some(2.0),
        None,
        |_| unreachable!(),
    )
    .unwrap();
    let after = &result["envelope"]["data"]["snapshot"];
    assert_eq!(after["width"], 40);
    assert_eq!(after["layers"][0]["height"], 32);
    let undo = protected_test_request(&worker, &snap, "history.undo", json!({}));
    assert_eq!(undo["snapshot"]["width"], 20);
    assert_eq!(undo["snapshot"]["layers"][0]["height"], 16);
}

#[test]
fn wave2_contours_survive_visibility_clear_and_undo() {
    let (worker, snap) = wave2_document(json!({"width":128,"height":96}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let rect = json!({"x":5,"y":7,"width":80,"height":70});
    let first = request("select.rect", rect.clone());
    let contours = &first["snapshot"]["selection"]["contours"];
    assert_eq!(contours[0].as_array().unwrap().len(), 8);
    let toggled = request(
        "layer.setVisibility",
        json!({"layerId":snap["layers"][0]["id"],"visible":false}),
    );
    assert_eq!(toggled["snapshot"]["selection"]["contours"], *contours);
    let cleared = request("select.clear", json!({}));
    assert_eq!(cleared["snapshot"]["selection"]["empty"], true);
    assert!(cleared["snapshot"]["selection"]["contours"].is_null());
    assert_eq!(
        request("history.undo", json!({}))["snapshot"]["selection"]["contours"],
        *contours
    );
    assert_ne!(
        request("select.ellipse", rect)["snapshot"]["selection"]["contours"],
        *contours
    );
}

#[test]
fn wave2_rotate_rgb_single_undo() {
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let mut temps = TempFileGuard::default();
    let png = temps.path(&std::env::temp_dir(), "nc-rotate", "png");
    image::RgbImage::new(40, 24).save(&png).unwrap();
    let env = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({"path":png}),
        )
        .unwrap()
        .0;
    let snap = &env["data"]["snapshot"];
    let worker = Mutex::new(host);
    assert_eq!(snap["layers"][0]["hasAlpha"], false, "{env}");
    let rotated = protected_test_request(
        &worker,
        snap,
        "layer.rotate",
        json!({"layerId":snap["layers"][0]["id"],"angleDeg":30}),
    );
    assert_eq!(rotated["snapshot"]["layers"][0]["hasAlpha"], true);
    assert_eq!(rotated["snapshot"]["history"]["undoDepth"], 1);
    let undo = protected_test_request(&worker, snap, "history.undo", json!({}));
    assert_eq!(undo["snapshot"]["layers"][0]["hasAlpha"], false);
    assert_eq!(undo["snapshot"]["layers"][0]["width"], 40);
}

#[test]
fn wave14_batches_cannot_change_document_scope_or_provenance() {
    let (worker, a) = wave2_document(json!({"width":8,"height":8}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    for cmd in ["document.create", "document.open", "document.importImage"] {
        for atomic in [false, true] {
            let mut steps = [
                json!({"command":cmd,"arguments":{"width":8,"height":8}}),
                json!({"command":"layer.create","arguments":{"name":"Wrong"}}),
            ];
            if cmd != "document.create" {
                steps.reverse();
            }
            let result = mcp_test_call(
                &worker,
                &agent,
                "scope",
                "neuralchroma_batch_execute",
                json!({"document":a["document"], "atomic":atomic, "steps":steps}),
            );
            assert_eq!(result["isError"], true, "{result}");
            assert!(
                result.to_string().contains("neuralchroma_create_document"),
                "{result}"
            );
        }
    }
    assert_eq!(list_worker_documents(&worker).unwrap().len(), 1);
    assert_eq!(
        fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"],
        a["revision"]
    );
    assert!(agent.provenance.lock().unwrap().is_empty());
}

#[test]
fn failed_local_transaction_restores_pixels_and_undo_boundary() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let mut temps = TempFileGuard::default();
    let raw = temps.path(&std::env::temp_dir(), "nc-rollback", "rgba");
    std::fs::write(&raw, [255u8; 64 * 64 * 4]).unwrap();
    let (batch, _) = ProtectedBatch::begin_bound(
        &worker,
        snap["session"].as_str(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        snap["revision"].as_i64(),
    )
    .unwrap();
    let err = batch
        .transaction(|batch| {
            batch.commit("layer.replacePixels", json!({
                "layerId":snap["layers"][0]["id"], "path":raw, "raw":true, "width":64, "height":64,
            }))?;
            batch.commit("text.create", json!({"content":"bad size", "fontSize":-1}))
        })
        .unwrap_err();
    assert!(err.contains("rolled back 1"), "{err}");
    let data = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
    assert_eq!(
        data["snapshot"]["history"]["undoTopId"],
        snap["history"]["undoTopId"]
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
fn atomic_rollback_survives_undo_stack_eviction_at_flat_depth() {
    let Some(mut host) = test_worker_with_undo_limit(Some(3)) else {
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
    let snap = &created["data"]["snapshot"];
    assert_eq!(snap["history"]["undoTopId"], 0);
    let worker = Arc::new(Mutex::new(host));
    let rename = |name| json!({"layerId":snap["layers"][0]["id"],"name":name});
    let mut ids = Vec::new();
    for name in ["First", "Second", "Third"] {
        let data = protected_test_request(&worker, snap, "layer.rename", rename(name));
        ids.push(snapshot_undo_top_id(&data["snapshot"]).unwrap());
        assert_eq!(data["snapshot"]["history"]["undoDepth"], ids.len());
    }
    assert!(ids[0] > 0 && ids[0] < ids[1] && ids[1] < ids[2]);
    let error = rejected_atomic_batch(
        &worker,
        snap,
        &[
            json!({"command":"layer.rename","arguments":rename("Transient")}),
            json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}),
        ],
    );
    assert!(error.contains("atomic rollback undid 1"), "{error}");
    // Depth was three at the baseline and after the push. Only two
    // user entries should now remain, with the same identities.
    let data = protected_test_request(&worker, snap, "document.snapshot", json!({}));
    assert_eq!(data["snapshot"]["history"]["undoDepth"], 2);
    assert_eq!(data["snapshot"]["history"]["undoCount"], 2);
    assert_eq!(data["snapshot"]["history"]["undoTopId"], ids[2]);
    assert_eq!(data["snapshot"]["layers"][0]["name"], "Third");
    for (name, id) in [("Second", ids[1]), ("First", 0)] {
        let data = protected_test_request(&worker, snap, "history.undo", json!({}));
        assert_eq!(data["snapshot"]["layers"][0]["name"], name);
        assert_eq!(data["snapshot"]["history"]["undoTopId"], id);
    }
}

#[test]
fn atomic_rollback_reports_evicted_boundary_or_batch_entry() {
    let Some(mut host) = test_worker_with_undo_limit(Some(2)) else {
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
    let snap = &created["data"]["snapshot"];
    let worker = Arc::new(Mutex::new(host));
    let rename = |name| json!({"layerId":snap["layers"][0]["id"],"name":name});
    for (count, reason, remaining) in [
        (
            2,
            "Baseline undo boundary evicted; rollback cannot be verified",
            "User",
        ),
        (3, "Undo entry evicted during atomic rollback", "Batch one"),
    ] {
        let _ = protected_test_request(&worker, snap, "layer.rename", rename("User"));
        let mut steps: Vec<_> = ["Batch one", "Batch two", "Batch three"]
            .into_iter()
            .take(count)
            .map(|name| json!({"command":"layer.rename","arguments":rename(name)}))
            .collect();
        steps.push(
            json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}),
        );
        let docs = worker.lock().unwrap().uncertain_docs.clone();
        let mut observed = false;
        let error = execute_agent_steps_core(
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
            |event| {
                if let AgentDocumentEvent::Uncertain {
                    code: "INCOMPLETE_ROLLBACK",
                    exchange_seq: Some(seq),
                    ..
                } = event
                {
                    assert_eq!(docs.lock().unwrap().pending.values().next(), Some(&seq));
                    let mut temps = TempFileGuard::default();
                    let path = temps.path(&std::env::temp_dir(), "rollback", "xcf");
                    let current =
                        protected_test_request(&worker, snap, "document.state", json!({}));
                    protected_test_request(
                        &worker,
                        snap,
                        "document.save",
                        json!({"destPath":path,"expectedRevision":current["revision"]}),
                    );
                    record_uncertain_event(&docs, &event);
                    assert!(docs.lock().unwrap().pending.is_empty());
                    observed = true;
                }
            },
        )
        .unwrap_err();
        assert!(observed);
        let report: Value = serde_json::from_str(&error).unwrap();
        assert_eq!(report["uncertainOutcome"], true);
        assert_eq!(report["rollbackStatus"], "incomplete");
        assert_eq!(report["rollbackError"], reason);
        let data = protected_test_request(&worker, snap, "document.snapshot", json!({}));
        assert_eq!(data["snapshot"]["layers"][0]["name"], remaining);
        assert_eq!(data["snapshot"]["history"]["undoTopId"], 0);
    }
}

#[test]
fn oversized_worker_response_stops_without_retry_or_speculative_undo() {
    let Some(mut host) = require_worker_for_integration_test() else {
        return;
    };
    // A long untitled name leaves a few KiB for layer metadata. The tiny
    // layer.create requests fit, but eventually the edited snapshot cannot.
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8}),
        )
        .unwrap();
    assert_eq!(created["ok"], true, "initial snapshot must fit");
    let worker = Arc::new(Mutex::new(host));
    let snap = &created["data"]["snapshot"];
    let steps: Vec<_> = (0..16)
        .map(|i| {
            json!({
                "command":"layer.create", "arguments":{"name":format!("{i}-{}", "z".repeat(220))}
            })
        })
        .collect();
    let error = rejected_atomic_batch(&worker, snap, &steps);
    let report: Value = serde_json::from_str(&error).expect("structured uncertain outcome");
    assert_eq!(report["code"], "FRAME_TOO_LARGE");
    assert_eq!(report["uncertainOutcome"], true);
    assert_eq!(report["rollbackStatus"], "notAttempted");
    let history = protected_test_request(&worker, snap, "history.list", json!({}));
    assert_eq!(history["undo"].as_array().unwrap().len(), report["step"]);
    assert!(history["redo"].as_array().unwrap().is_empty());
}

#[test]
fn wave14_explicit_restoration_keeps_its_own_exchange_in_batches() {
    let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let layer = &snap["layers"][0]["id"];
    let preview = |mode| {
        protected_test_request(
            &worker,
            &snap,
            "layer.setMode",
            json!({"layerId":layer,"mode":mode,"preview":true}),
        )
    };
    preview("multiply");
    for first in [true, false] {
        let events = std::cell::Cell::new(0);
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
            "name":"neuralchroma_batch_execute","arguments":{"steps":[
                {"command":"layer.setMode","arguments":{"restorePreview":true}},
                {"command":"document.snapshot"}
            ]}
        }});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(
            &|event| {
                let AgentDocumentEvent::Updated {
                    snapshot,
                    restored_at,
                    ..
                } = event
                else {
                    panic!("expected update")
                };
                let final_seq = snapshot["exchangeSeq"].as_u64().unwrap();
                assert_eq!(
                    restored_at,
                    first.then(|| (snapshot["revision"].as_u64().unwrap(), final_seq - 1))
                );
                events.set(events.get() + 1);
            },
            &worker,
            &agent,
            &std::env::temp_dir(),
            "POST",
            "/mcp",
            &body.to_string(),
            Some("restore"),
        );
        let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
        assert_eq!(result["isError"], false, "{result}");
        assert_eq!(events.get(), 1);
        let out: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(out["results"][0]["data"]["restoredPreview"] == true, first);
    }
    preview("multiply");
    assert_eq!(preview("normal")["restoredPreview"], true);
    assert_ne!(preview("normal")["restoredPreview"], true);
}
