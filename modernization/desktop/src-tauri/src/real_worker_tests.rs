// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

fn export_studio_frame(
    worker: &Mutex<WorkerHost>,
    dir: &Path,
    session: &str,
    document: &str,
    incarnation: u64,
    layer_id: &str,
) -> Result<Vec<u8>, String> {
    export_studio_frame_component(worker, dir, session, document, incarnation, layer_id, false)
}

fn fetch_document_snapshot(
    worker: &Arc<Mutex<WorkerHost>>,
    document: &str,
    incarnation: u64,
) -> Result<Value, String> {
    let mut host = worker
        .lock()
        .map_err(|_| "Worker host lock poisoned".to_string())?;
    let session = host
        .session_id()
        .ok_or("Missing worker session")?
        .to_owned();
    fetch_snapshot_locked(&mut host, Some(&session), document, incarnation)
}

fn list_worker_documents(worker: &Arc<Mutex<WorkerHost>>) -> Result<Vec<Value>, String> {
    let mut host = worker
        .lock()
        .map_err(|_| "Worker lock poisoned".to_string())?;
    worker_documents_in_session(&mut host).map(|(_, docs)| docs)
}

impl ProtectedBatch<'_> {
    fn transaction<T>(
        mut self,
        run: impl FnOnce(&mut Self) -> Result<T, String>,
    ) -> Result<T, String> {
        run(&mut self).map_err(|error| match self.rollback() {
            Ok((count, _)) => format!("{error} (rolled back {count} undo entries)"),
            Err(reason) => incomplete_rollback(&error, &reason),
        })
    }
}

fn require_worker_for_integration_test() -> Option<WorkerHost> {
    test_worker_with_undo_limit(None)
}

fn test_worker_with_undo_limit(max_undo_levels: Option<u32>) -> Option<WorkerHost> {
    if let Err(err) = worker::locate_worker_binary() {
        assert!(
            std::env::var("GIMP_NEXT_REQUIRE_WORKER").as_deref() != Ok("1"),
            "GIMP_NEXT_REQUIRE_WORKER=1 but gimp-next-worker is unavailable: {err}"
        );
        eprintln!("Skipping optional worker integration test: {err}");
        return None;
    }
    let mut host = WorkerHost::new();
    host.max_undo_levels = max_undo_levels;
    let status = host
        .restart()
        .expect("gimp-next-worker session.ping handshake failed");
    assert!(
        status.running && status.session.is_some(),
        "missing live worker session"
    );
    Some(host)
}

fn protected_test_document() -> Option<(Arc<Mutex<WorkerHost>>, Value)> {
    let mut host = require_worker_for_integration_test()?;
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"width": 64, "height": 64, "background": "#2060c0"}),
        )
        .unwrap();
    assert_eq!(created["ok"], true, "{created}");
    let snap = &created["data"]["snapshot"];
    let (edit, _, _) = host
        .request(
            "layer.rename",
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            json!({"layerId": snap["layers"][0]["id"], "name": "Unsaved user edit"}),
        )
        .unwrap();
    assert_eq!(edit["ok"], true, "{edit}");
    Some((Arc::new(Mutex::new(host)), edit["data"]["snapshot"].clone()))
}

fn protected_test_request(
    worker: &Mutex<WorkerHost>,
    snap: &Value,
    cmd: &str,
    args: Value,
) -> Value {
    let (env, _, _) = worker
        .lock()
        .unwrap()
        .request(
            cmd,
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap();
    assert_eq!(env["ok"], true, "{cmd}: {env}");
    env["data"].clone()
}

fn wave2_document(args: Value) -> (Mutex<WorkerHost>, Value) {
    let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
    let env = host
        .request("document.create", None, None, None, args)
        .unwrap()
        .0;
    assert_eq!(env["ok"], true, "{env}");
    (Mutex::new(host), env["data"]["snapshot"].clone())
}

fn force_legacy_fx_collision(path: &Path) {
    // Reproduce an old duplicate without adding a test-only worker command.
    // XCF stores a NUL-terminated parasite name, flags, size, then payload.
    // Replace only the fixed-size UUIDs so all XCF offsets stay intact.
    let mut xcf = std::fs::read(path).unwrap();
    for key in [b"nc-layer-uid\0".as_slice(), b"nc-fx-owner-uid\0"] {
        let offsets: Vec<_> = xcf
            .windows(key.len())
            .enumerate()
            .filter_map(|(i, name)| (name == key).then_some(i + key.len() + 8))
            .collect();
        assert_eq!(offsets.len(), 2);
        for offset in offsets {
            assert_eq!(&xcf[offset - 4..offset], &37u32.to_be_bytes());
            xcf[offset..offset + 36].copy_from_slice(b"12345678-1234-4123-8123-123456789abc");
        }
    }
    std::fs::write(path, xcf).unwrap();
}

fn same_parent_fx_fixture(
    temps: &mut TempFileGuard,
    names: [&str; 2],
) -> (Mutex<WorkerHost>, PathBuf) {
    let (worker, snap) = wave2_document(json!({"width":64,"height":48}));
    let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let group = request("layer.create", json!({"kind":"group","name":"Owners"}));
    for name in names {
        let layer = request(
            "layer.create",
            json!({"parentId":group["layerId"],"name":name,"fill":"white"}),
        );
        request(
            "layer.applyStyle",
            json!({"layerId":layer["layerId"],
                "styles":{"dropShadow":{"enabled":true,"blur":2}}}),
        );
    }
    let path = temps.path(&std::env::temp_dir(), "same-parent-fx", "xcf");
    request("document.saveCopy", json!({"destPath":path}));
    request("document.close", json!({}));
    force_legacy_fx_collision(&path);
    (worker, path)
}

fn mcp_test_call(
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    session: &str,
    tool: &str,
    args: Value,
) -> Value {
    let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":tool,"arguments":args}});
    let (status, _, response) = handle_neuralchroma_mcp_rpc(
        &|_| {},
        worker,
        agent,
        &std::env::temp_dir(),
        "POST",
        "/mcp",
        &body.to_string(),
        Some(session),
    );
    assert_eq!(status, 200);
    serde_json::from_str::<Value>(&response).unwrap()["result"].clone()
}

fn rejected_atomic_batch(worker: &Arc<Mutex<WorkerHost>>, snap: &Value, steps: &[Value]) -> String {
    execute_agent_steps_core(
        worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        steps,
        "external-agent",
        true,
        None,
        snap["session"].as_str(),
        None,
        |_| {
            assert!(
                worker.try_lock().is_ok(),
                "UI callback must run outside the worker lock"
            );
        },
    )
    .unwrap_err()
}

fn near_limit_document(headroom: usize) -> (Mutex<WorkerHost>, Value) {
    // Size the name from an ordinary worker reply so metadata changes
    // don't move the clean create above (or the mask below) the limit.
    let mut host = require_worker_for_integration_test().unwrap();
    let mut probe = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"name":"X","width":8,"height":8}),
        )
        .unwrap()
        .0;
    for key in ["exchangeSeq", "hostMs"] {
        probe.as_object_mut().unwrap().remove(key);
    }
    for key in ["exchangeSeq", "session"] {
        probe["data"]["snapshot"]
            .as_object_mut()
            .unwrap()
            .remove(key);
    }
    let padding = worker::MAX_JSON_BYTES - probe.to_string().len() - headroom;
    let created = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({"name":"X".repeat(padding),"width":8,"height":8}),
        )
        .unwrap()
        .0;
    assert_eq!(created["ok"], true, "{}", created["error"]);
    (Mutex::new(host), created["data"]["snapshot"].clone())
}

fn check_oversized_filter_restoration(atomic: bool) {
    // The hover fits, but the extra filter metadata exceeds the remaining
    // space even in a plain document.snapshot response without damage.
    let (worker, snap) = wave2_document(json!({
        "name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8
    }));
    let worker = Arc::new(worker);
    let layer = &snap["layers"][0]["id"];
    protected_test_request(
        &worker,
        &snap,
        "layer.setMode",
        json!({"layerId":layer,"mode":"multiply","preview":true}),
    );
    let mut notifications = 0;
    let error = execute_agent_steps_core(
        &worker,
        &Arc::new(agent_server::AgentServerManager::new()),
        &std::env::temp_dir(),
        "doc-1",
        1,
        &[json!({"command":"filter.commitLive","arguments":{
            "layerId":layer,"operation":"gegl:exposure","properties":{"exposure":0.5},
            "name":"F".repeat(4096)
        }})],
        "external-agent",
        atomic,
        None,
        snap["session"].as_str(),
        Some("filter"),
        |event| {
            let AgentDocumentEvent::Uncertain {
                document,
                incarnation,
                session,
                code,
                restored_at,
                exchange_seq,
                ..
            } = event
            else {
                panic!("must not publish a stale snapshot")
            };
            assert_eq!(
                (document, incarnation, code),
                ("doc-1", 1, "FRAME_TOO_LARGE")
            );
            assert_eq!(session, snap["session"]);
            let (_, seq) = restored_at.expect("filter begin restored the hover");
            assert!(seq < exchange_seq.unwrap());
            notifications += 1;
        },
    )
    .unwrap_err();
    let report: Value = serde_json::from_str(&error).expect("structured uncertain error");
    assert_eq!(report["uncertainOutcome"], true);
    assert_eq!(report["code"], "FRAME_TOO_LARGE");
    assert_eq!(notifications, 1);
    assert!(fetch_document_snapshot(&worker, "doc-1", 1)
        .unwrap_err()
        .contains("FRAME_TOO_LARGE"));
    let state = protected_test_request(&worker, &snap, "document.state", json!({}));
    assert!(state.to_string().len() < 2048 && state.get("layers").is_none());
    assert_eq!(state["history"]["undoDepth"], 1);
    assert_eq!(state["session"], snap["session"]);
    let revision = state["revision"].as_u64().unwrap();
    assert!(revision > snap["revision"].as_u64().unwrap() && state["dirty"] == true);
    let mut temps = TempFileGuard::default();
    for (command, compact) in [
        ("document.saveCopy", true),
        ("document.saveCopy", false),
        ("document.save", atomic),
    ] {
        let dest = temps.path(&std::env::temp_dir(), "oversized", "xcf");
        let (env, _, _) = worker
            .lock()
            .unwrap()
            .request_bound(
                command,
                snap["session"].as_str(),
                Some("doc-1"),
                Some(1),
                None,
                json!({"destPath":dest, "expectedRevision":revision, "compact":compact}),
            )
            .unwrap();
        assert_eq!(env["ok"], true, "{}", env["error"]);
        assert!(dest.metadata().unwrap().len() > 0);
        assert_eq!(env["data"]["savedRevision"], revision);
        if compact || command == "document.saveCopy" {
            assert!(env["data"].get("snapshot").is_none());
            assert_eq!(
                checkpoint_metadata(&env, snap["session"].as_str().unwrap(), 0, 0, 0).unwrap(),
                (revision, 8, 8)
            );
        }
    }
    assert_eq!(
        protected_test_request(&worker, &snap, "document.state", json!({}))["dirty"],
        false
    );
    let history = protected_test_request(&worker, &snap, "history.list", json!({}));
    assert_eq!(history["undo"].as_array().unwrap().len(), 1);
}

fn assert_mcp_hover_update(tool: &str, rejected: bool, arguments: impl FnOnce(&Value) -> Value) {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
    let worker = Arc::new(worker);
    let agent = Arc::new(agent_server::AgentServerManager::new());
    let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let layer = call("layer.create", json!({"fill":"white"}))["snapshot"]["layers"][0].clone();
    let sample =
        || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
    let committed = sample();
    let hover = call(
        "layer.setMode",
        json!({"layerId":layer["id"],"mode":"multiply","preview":true}),
    );
    assert_ne!(sample(), committed);
    let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":tool,"arguments":arguments(&layer)}});
    let updates = std::cell::RefCell::new(Vec::new());
    let (_, _, response) = handle_neuralchroma_mcp_rpc(
        &|event| {
            let AgentDocumentEvent::Updated {
                snapshot,
                dirty,
                count,
                restored_at,
            } = event
            else {
                panic!("expected a document update")
            };
            updates.borrow_mut().push((
                snapshot.clone(),
                dirty.map(|r| r.to_vec()),
                count,
                restored_at.is_some(),
            ));
        },
        &worker,
        &agent,
        &std::env::temp_dir(),
        "POST",
        "/mcp",
        &body.to_string(),
        Some("hover"),
    );
    let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
    assert_eq!(result["isError"], rejected, "{result}");
    let mut updates = updates.into_inner();
    assert_eq!(updates.len(), 1, "{result}");
    let (fresh, dirty, count, restored) = updates.pop().unwrap();
    assert_eq!(count, usize::from(!rejected));
    assert_eq!(fresh["document"], snap["document"]);
    assert_eq!(fresh["session"], snap["session"]);
    assert_eq!(fresh["layers"][0]["mode"], "normal");
    assert!(restored);
    if rejected {
        assert!(response.contains("INVALID_ARGUMENT"), "{response}");
        assert_eq!(
            fresh["revision"],
            hover["snapshot"]["revision"].as_u64().unwrap() + 1
        );
    }
    assert!(
        dirty.unwrap().iter().any(|r| {
            let x = r["x"].as_i64().unwrap();
            let y = r["y"].as_i64().unwrap();
            x <= 4
                && y <= 4
                && x + r["width"].as_i64().unwrap() > 4
                && y + r["height"].as_i64().unwrap() > 4
        }),
        "missing restoration damage"
    );
    assert_eq!(sample(), committed);
}

fn assert_rejected_hover_restoration(command: &str, error_code: &str) {
    let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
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
    assert_ne!(
        sample(),
        committed,
        "the preview must visibly change the composite"
    );

    let args = match command {
        "layer.fill" => json!({"layerId":top,"colorHex":"#ff0000"}),
        "layer.setMode" => json!({"layerId":top,"mode":"pass-through"}),
        "image.setResolution" => json!({"resolutionX":0,"resolutionY":72}),
        _ => unreachable!(),
    };
    let env = worker
        .lock()
        .unwrap()
        .request(
            command,
            snap["document"].as_str(),
            snap["incarnation"].as_u64(),
            None,
            args,
        )
        .unwrap()
        .0;
    assert_eq!(env["ok"], false);
    assert!(env.get("data").is_none());
    assert_eq!(env["error"]["code"], error_code, "{env}");
    assert_eq!(sample(), committed);
    let details = &env["error"]["details"];
    assert_eq!(details["restoredPreview"], true, "{env}");
    assert_eq!(details["document"], snap["document"]);
    assert_eq!(details["incarnation"], snap["incarnation"]);
    assert_eq!(
        details["revision"],
        hover["snapshot"]["revision"].as_u64().unwrap() + 1
    );
    assert_eq!(
        details["revision"],
        call("document.snapshot", json!({}))["snapshot"]["revision"]
    );
    assert!(
        details["dirtyRegions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|rect| {
                let x = rect["x"].as_i64().unwrap();
                let y = rect["y"].as_i64().unwrap();
                x <= 4
                    && y <= 4
                    && x + rect["width"].as_i64().unwrap() > 4
                    && y + rect["height"].as_i64().unwrap() > 4
            }),
        "restoration must invalidate the sampled pixel: {env}"
    );
}

fn tagged_jpeg(dir: &Path) -> PathBuf {
    // 1. Build a real baseline JPEG carrying EXIF Make="NeuralCam", 144 DPI, and XMP creator="NeuralCreator"
    let base_jpg = dir.join("seed.jpg");
    {
        let img = image::RgbaImage::from_pixel(32, 24, image::Rgba([180, 90, 40, 255]));
        let mut raw = Vec::new();
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut raw, 95);
        enc.encode_image(&image::DynamicImage::ImageRgba8(img))
            .expect("encode jpeg");
        // Rotate 90 degrees and use unequal resolutions to verify the axes swap.
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"II");
        tiff.extend_from_slice(&42u16.to_le_bytes());
        tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset
        tiff.extend_from_slice(&5u16.to_le_bytes()); // 5 entries
        let make_bytes = b"NeuralCam\0";
        let make_off = 74u32;
        let xres_off = make_off + make_bytes.len() as u32;
        let yres_off = xres_off + 8;
        // Tag 0x010F Make (ASCII=2)
        tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&(make_bytes.len() as u32).to_le_bytes());
        tiff.extend_from_slice(&make_off.to_le_bytes());
        tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // Orientation
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&6u32.to_le_bytes());
        // Tag 0x011A XResolution (RATIONAL=5)
        tiff.extend_from_slice(&0x011Au16.to_le_bytes());
        tiff.extend_from_slice(&5u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&xres_off.to_le_bytes());
        // Tag 0x011B YResolution (RATIONAL=5)
        tiff.extend_from_slice(&0x011Bu16.to_le_bytes());
        tiff.extend_from_slice(&5u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&yres_off.to_le_bytes());
        // Tag 0x0128 ResolutionUnit (SHORT=3, value=2 inch)
        tiff.extend_from_slice(&0x0128u16.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&2u32.to_le_bytes());
        // Next IFD = 0
        tiff.extend_from_slice(&0u32.to_le_bytes());
        assert_eq!(tiff.len(), make_off as usize);
        tiff.extend_from_slice(make_bytes);
        tiff.extend_from_slice(&72u32.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&144u32.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());

        let mut exif_payload = b"Exif\0\0".to_vec();
        exif_payload.extend_from_slice(&tiff);
        let xmp_xml = concat!(
            "http://ns.adobe.com/xap/1.0/\0",
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">",
            "<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">",
            "<rdf:Description xmlns:dc=\"http://purl.org/dc/elements/1.1/\">",
            "<dc:creator><rdf:Seq><rdf:li>NeuralCreator</rdf:li></rdf:Seq></dc:creator>",
            "</rdf:Description></rdf:RDF></x:xmpmeta>"
        );
        let mut stitched = Vec::with_capacity(raw.len() + exif_payload.len() + xmp_xml.len() + 16);
        stitched.extend_from_slice(&raw[0..2]); // SOI
        stitched.extend_from_slice(&[0xFF, 0xE1]);
        stitched.extend_from_slice(&((exif_payload.len() + 2) as u16).to_be_bytes());
        stitched.extend_from_slice(&exif_payload);
        stitched.extend_from_slice(&[0xFF, 0xE1]);
        stitched.extend_from_slice(&((xmp_xml.len() + 2) as u16).to_be_bytes());
        stitched.extend_from_slice(xmp_xml.as_bytes());
        stitched.extend_from_slice(&raw[2..]);
        std::fs::write(&base_jpg, stitched).expect("write seed jpg");
    }

    base_jpg
}

mod interchange;

fn write_xmp_psd(dir: &Path, payload: &[u8]) -> PathBuf {
    let psd_path = dir.join("xmp.psd");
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
    res.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    res.extend_from_slice(payload);
    if payload.len() % 2 == 1 {
        res.push(0);
    }
    psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
    psd.extend_from_slice(&res);
    psd.extend_from_slice(&0u32.to_be_bytes());
    psd.extend_from_slice(&0u16.to_be_bytes());
    psd.extend_from_slice(&[200u8; 12]);
    std::fs::write(&psd_path, &psd).unwrap();
    psd_path
}

fn cancellation_handles(worker: Arc<Mutex<WorkerHost>>) -> AsyncHandles {
    let uncertain_docs = worker.lock().unwrap().uncertain_docs.clone();
    AsyncHandles {
        worker,
        uncertain_docs,
        agent: Arc::new(agent_server::AgentServerManager::new()),
    }
}

mod editing;
mod history;
mod interchange_host;
mod lifecycle;
mod local_mcp;
mod operations;
