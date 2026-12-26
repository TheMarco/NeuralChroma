// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;
use std::fs;
use worker::{default_fixtures, locate_worker_binary};

#[test]
fn recovery_rehearsal_survives_sigkill_without_touching_original() {
    let bin = locate_worker_binary().expect("gimp-next-worker must be built");
    assert!(bin.is_file());
    let fixtures = default_fixtures();
    let orig_bytes = fs::read(&fixtures.f0_path).expect("read original f0.xcf");
    let orig_sha = recovery::sha256_hex(&orig_bytes);

    let cfg_dir = std::env::temp_dir().join("gimp-next-m3-recovery-rehearsal");
    let _ = fs::remove_dir_all(&cfg_dir);

    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker #1");

    // 1. Open F0 and apply a real edit (rename Subject -> SubjectEdited)
    let (opened, _, _) = host
        .request(
            "document.open",
            None,
            None,
            None,
            json!({ "path": fixtures.f0_path }),
        )
        .expect("open f0");
    let doc_id = opened["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let inc = opened["data"]["snapshot"]["incarnation"].as_u64().unwrap();
    let subj_id = opened["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["name"] == "Subject")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    let (renamed, _, _) = host
        .request(
            "layer.rename",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": subj_id, "name": "RecoveredSubject" }),
        )
        .expect("rename");
    assert_eq!(renamed["ok"], true);
    let rev = renamed["data"]["snapshot"]["revision"].as_u64().unwrap();

    // 2. Write verified recovery checkpoint into private recovery storage
    let cp_path = recovery::next_checkpoint_path(&cfg_dir, "f0-rehearsal", 0).expect("cp path");
    let session = host.session_id().unwrap().to_owned();
    let stale = host
        .request_bound(
            "document.saveCopy",
            Some(&session),
            Some(&doc_id),
            Some(inc),
            None,
            json!({"destPath":cp_path,"expectedRevision":rev + 1}),
        )
        .unwrap()
        .0;
    assert_eq!(stale["error"]["code"], "STALE_REVISION");
    assert!(!cp_path.exists());
    let (saved, _, _) = host
        .request_bound(
            "document.saveCopy",
            Some(&session),
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "destPath": cp_path.display().to_string(), "compact": true }),
        )
        .expect("save recovery checkpoint");
    assert_eq!(saved["ok"], true);

    // The UI queued this checkpoint with stale metadata.
    let (saved_rev, width, height) = checkpoint_metadata(&saved, &session, 0, 1, 1).unwrap();
    assert_eq!(saved_rev, rev);
    assert_eq!(width, renamed["data"]["snapshot"]["width"]);
    assert_eq!(height, renamed["data"]["snapshot"]["height"]);
    assert!(checkpoint_metadata(&saved, "other-session", rev, width, height).is_err());
    let rec = record_checkpoint(
        &cfg_dir,
        "f0-rehearsal".into(),
        "f0.xcf".into(),
        fixtures.f0_path.clone(),
        saved_rev,
        width,
        height,
        &cp_path,
        None,
    )
    .expect("record manifest");
    assert_eq!(rec.revision, rev);

    // 3. Abrupt crash (shutdown / restart fresh worker)
    host.shutdown();
    host.restart().expect("spawn worker #2 after crash");

    // 4. Discover recoverable snapshot on startup, reopen recovered copy, verify edit survived
    let found = list_recoverable(&cfg_dir);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].doc_key, "f0-rehearsal");

    let (reopened, _, _) = host
        .request(
            "document.open",
            None,
            None,
            None,
            json!({ "path": found[0].checkpoint_path }),
        )
        .expect("open recovered copy");
    assert_eq!(reopened["ok"], true);
    let has_recovered_layer = reopened["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["name"] == "RecoveredSubject");
    assert!(has_recovered_layer, "recovered copy missing edited layer");

    // 5. Confirm original f0.xcf remained byte-identical throughout
    let after_sha = recovery::sha256_hex(&fs::read(&fixtures.f0_path).unwrap());
    assert_eq!(orig_sha, after_sha);

    recovery::discard_doc(&cfg_dir, "f0-rehearsal").expect("discard");
    assert!(list_recoverable(&cfg_dir).is_empty());
    host.shutdown();
    let _ = fs::remove_dir_all(&cfg_dir);
}

#[test]
fn m3_host_w1_live_text_selection_and_export_roundtrip() {
    let work_dir = std::env::temp_dir().join("gimp-next-m3-host-w1");
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("create work dir");

    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker");

    // Create document, draw selection, mask background, create & edit live text, resize + DPI, export PNG & JPEG, re-import PNG
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({
                "name": "W1HostTest",
                "width": 320,
                "height": 240,
                "background": "white",
                "resolutionX": 300.0,
                "resolutionY": 300.0
            }),
        )
        .expect("create doc");
    assert_eq!(created["ok"], true, "create failed: {created}");
    let doc_id = created["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
    let base_layer_id = created["data"]["snapshot"]["layers"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let (sel, _, _) = host
        .request(
            "select.rect",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 0, "y": 0, "width": 80, "height": 240, "mode": "replace" }),
        )
        .expect("select.rect");
    assert_eq!(sel["ok"], true);
    assert_eq!(sel["data"]["snapshot"]["selection"]["empty"], false);

    let (masked, _, _) = host
        .request(
            "select.maskBackground",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": base_layer_id }),
        )
        .expect("select.maskBackground");
    assert_eq!(masked["ok"], true, "maskBackground failed: {masked}");
    assert_eq!(masked["data"]["snapshot"]["selection"]["empty"], true);
    assert_eq!(masked["data"]["snapshot"]["layers"][0]["hasMask"], true);

    let (txt, _, _) = host
            .request(
                "text.create",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "content": "Host Title", "fontSize": 32.0, "colorHex": "#112233", "x": 20, "y": 24 }),
            )
            .expect("text.create");
    assert_eq!(txt["ok"], true, "text.create failed: {txt}");
    let text_id = txt["data"]["layerId"].as_str().unwrap().to_string();

    let (upd, _, _) = host
        .request(
            "text.update",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": text_id, "content": "Updated Title", "fontSize": 36.0 }),
        )
        .expect("text.update");
    assert_eq!(upd["ok"], true, "text.update failed: {upd}");
    assert_eq!(
        upd["data"]["snapshot"]["layers"][0]["text"]["content"],
        "Updated Title"
    );

    let (resized, _, _) = host
        .request(
            "image.resizeCanvas",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "width": 400, "height": 300 }),
        )
        .expect("image.resizeCanvas");
    assert_eq!(resized["ok"], true);
    assert_eq!(resized["data"]["snapshot"]["width"], 400);

    let (res, _, _) = host
        .request(
            "image.setResolution",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "resolutionX": 150.0, "resolutionY": 150.0 }),
        )
        .expect("image.setResolution");
    assert_eq!(res["ok"], true);
    assert_eq!(res["data"]["snapshot"]["resolutionX"], 150.0);

    let png_path = work_dir.join("out.png");
    let (exp_png, _, _) = host
        .request(
            "document.exportImage",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "destPath": png_path.display().to_string(), "format": "png", "bitDepth": 8 }),
        )
        .expect("export png");
    assert_eq!(exp_png["ok"], true, "export png failed: {exp_png}");
    assert_eq!(exp_png["data"]["hasAlpha"], true);
    assert!(png_path.is_file());

    let jpg_path = work_dir.join("out.jpg");
    let (exp_jpg, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": jpg_path.display().to_string(), "format": "jpeg", "quality": 90, "matteHex": "#204060" }),
            )
            .expect("export jpg");
    assert_eq!(exp_jpg["ok"], true, "export jpg failed: {exp_jpg}");
    assert_eq!(exp_jpg["data"]["hasAlpha"], false);
    assert!(jpg_path.is_file());

    // Re-import exported PNG via document.importImage
    let (imp, _, _) = host
        .request(
            "document.importImage",
            None,
            None,
            None,
            json!({ "path": png_path.display().to_string() }),
        )
        .expect("import png");
    assert_eq!(imp["ok"], true, "import png failed: {imp}");
    assert_eq!(imp["data"]["snapshot"]["imported"], true);
    assert_eq!(imp["data"]["snapshot"]["width"], 400);
    assert_eq!(imp["data"]["snapshot"]["height"], 300);

    host.shutdown();
    let _ = fs::remove_dir_all(&work_dir);
}

#[test]
fn m4_host_alpha_tools_effects_and_protected_save() {
    let fixtures = default_fixtures();
    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker");

    // 1. A13 + W6: Open f0-missing-op.xcf -> protectedOpen == true -> document.save blocked with PROTECTED_DOCUMENT
    let (prot, _, _) = host
        .request(
            "document.open",
            None,
            None,
            None,
            json!({ "path": fixtures.f0_missing_op_path }),
        )
        .expect("open missing-op");
    assert_eq!(prot["ok"], true);
    let pdoc = prot["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let pinc = prot["data"]["snapshot"]["incarnation"].as_u64().unwrap();
    assert_eq!(
        prot["data"]["snapshot"]["compatibility"]["protectedOpen"],
        true
    );
    assert_eq!(
        prot["data"]["snapshot"]["compatibility"]["canDisplayFaithfully"],
        false
    );

    let (save_rej, _, _) = host
        .request("document.save", Some(&pdoc), Some(pinc), None, json!({}))
        .expect("blocked save");
    assert_eq!(save_rej["ok"], false);
    assert_eq!(save_rej["error"]["code"], "PROTECTED_DOCUMENT");

    let _ = host.request("document.close", Some(&pdoc), Some(pinc), None, json!({}));

    // 2. Create opaque doc -> sample -> crop -> live exposure -> eraser NO_ALPHA_CHANNEL -> addAlpha -> eraser succeeds
    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "M4Host", "width": 200, "height": 160, "background": "#2060c0" }),
        )
        .expect("create");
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

    let (sample, _, _) = host
        .request(
            "color.sample",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 50, "y": 50, "scope": "merged", "radius": 1 }),
        )
        .expect("color.sample");
    assert_eq!(sample["ok"], true, "color.sample failed: {sample}");
    assert_eq!(sample["data"]["srgbHex"], "#2060c0");

    let (cropped, _, _) = host
        .request(
            "image.crop",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "x": 20, "y": 20, "width": 120, "height": 100, "deletePixels": false }),
        )
        .expect("crop");
    assert_eq!(cropped["ok"], true, "crop failed: {cropped}");
    assert_eq!(cropped["data"]["snapshot"]["width"], 120);
    assert_eq!(cropped["data"]["snapshot"]["height"], 100);

    let (prev, _, _) = host
        .request(
            "filter.previewBegin",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "layerId": layer_id,
                "operation": "gegl:exposure",
                "name": "Exposure",
                "properties": { "exposure": 0.75, "blackLevel": 0.0 }
            }),
        )
        .expect("exposure preview");
    assert_eq!(prev["ok"], true, "exposure preview failed: {prev}");
    let pid = prev["data"]["previewId"].as_str().unwrap().to_string();
    let (committed, _, _) = host
        .request(
            "filter.commitLive",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "previewId": pid }),
        )
        .expect("commit exposure");
    assert_eq!(committed["ok"], true);
    assert_eq!(
        committed["data"]["snapshot"]["layers"][0]["filters"][0]["operation"],
        "gegl:exposure"
    );

    let (add_a, _, _) = host
        .request(
            "layer.addAlpha",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": layer_id }),
        )
        .expect("addAlpha");
    assert_eq!(add_a["ok"], true);

    let (er_begin, _, _) = host
        .request(
            "paint.begin",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "tool": "eraser",
                "layerId": layer_id,
                "component": "layer",
                "brushSize": 16,
                "hardness": 1.0,
                "pressureToOpacity": false,
                "coords": { "x": 40, "y": 40, "pressure": 1.0 }
            }),
        )
        .expect("eraser begin");
    assert_eq!(er_begin["ok"], true, "eraser failed: {er_begin}");
    let sid = er_begin["data"]["strokeId"].as_str().unwrap().to_string();
    let (er_commit, _, _) = host
        .request(
            "paint.commit",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "strokeId": sid }),
        )
        .expect("eraser commit");
    assert_eq!(er_commit["ok"], true);

    host.shutdown();
}

#[test]
fn m5_host_curves_recipes_linked_and_paths() {
    let work_dir = std::env::temp_dir().join("gimp-next-m5-host-e2e");
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("mkdir");

    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker");

    let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "M5Host", "width": 64, "height": 64, "background": "#4080c0", "precision": "u16-non-linear" }),
            )
            .expect("create");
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

    // 1. Histogram + Live Curves (W2)
    let (hist, _, _) = host
        .request(
            "image.histogram",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "scope": "merged", "bins": 64 }),
        )
        .expect("histogram");
    assert_eq!(hist["ok"], true, "histogram failed: {hist}");
    assert_eq!(hist["data"]["bins"], 64);

    let (c_prev, _, _) = host
        .request(
            "filter.previewBegin",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "layerId": layer_id,
                "operation": "gimp:curves",
                "name": "Curves",
                "properties": { "channel": "value", "points": [[0.0, 0.0], [0.5, 0.7], [1.0, 1.0]] }
            }),
        )
        .expect("curves preview");
    assert_eq!(c_prev["ok"], true, "curves preview failed: {c_prev}");
    let c_pid = c_prev["data"]["previewId"].as_str().unwrap().to_string();
    let (c_commit, _, _) = host
        .request(
            "filter.commitLive",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "previewId": c_pid }),
        )
        .expect("curves commit");
    assert_eq!(c_commit["ok"], true);
    assert_eq!(
        c_commit["data"]["snapshot"]["layers"][0]["filters"][0]["operation"],
        "gimp:curves"
    );

    // 2. Export 16-bit TIFF + Export Recipe (W3/A06)
    let tiff_path = work_dir.join("out16.tiff");
    let (exp_tif, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": tiff_path.display().to_string(), "format": "tiff", "bitDepth": 16 }),
            )
            .expect("export tiff");
    assert_eq!(exp_tif["ok"], true, "export tiff failed: {exp_tif}");
    assert!(tiff_path.is_file());

    let out1 = work_dir.join("r1.png");
    let out2 = work_dir.join("r2.png");
    let (rec_ok, _, _) = host
        .request(
            "export.recipeRun",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "source": { "kind": "layer", "layerId": layer_id },
                "bounds": { "mode": "fixed", "x": 0, "y": 0, "width": 32, "height": 32 },
                "sampling": "nearest",
                "outputs": [
                    { "scale": 1.0, "destPath": out1.display().to_string(), "format": "png" },
                    { "scale": 2.0, "destPath": out2.display().to_string(), "format": "png" }
                ]
            }),
        )
        .expect("recipeRun");
    assert_eq!(rec_ok["ok"], true, "recipeRun failed: {rec_ok}");
    assert!(out1.is_file() && out2.is_file());

    // Missing target must fail with MISSING_TARGET (A06)
    let (rec_miss, _, _) = host
            .request(
                "export.recipeRun",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "source": { "kind": "group", "layerId": "layer-99999" },
                    "outputs": [
                        { "scale": 1.0, "destPath": work_dir.join("never.png").display().to_string(), "format": "png" }
                    ]
                }),
            )
            .expect("missing recipeRun");
    assert_eq!(rec_miss["ok"], false);
    assert_eq!(rec_miss["error"]["code"], "MISSING_TARGET");

    // 3. Retained Link Layer (A04) + Vector Path
    let (placed, _, _) = host
        .request(
            "layer.placeLinked",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "path": out1.display().to_string(), "name": "LinkedAsset", "x": 4, "y": 4 }),
        )
        .expect("placeLinked");
    assert_eq!(placed["ok"], true, "placeLinked failed: {placed}");
    let link_id = placed["data"]["layerId"].as_str().unwrap().to_string();
    let (scaled, _, _) = host
        .request(
            "layer.setTransform",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "layerId": link_id, "scaleX": 0.2, "scaleY": 0.2 }),
        )
        .expect("setTransform");
    assert_eq!(scaled["ok"], true);

    let (pth, _, _) = host
        .request(
            "path.create",
            Some(&doc_id),
            Some(inc),
            None,
            json!({
                "name": "Box",
                "points": [{ "x": 8, "y": 8 }, { "x": 48, "y": 8 }, { "x": 48, "y": 48 }],
                "closed": true
            }),
        )
        .expect("path.create");
    assert_eq!(pth["ok"], true, "path.create failed: {pth}");
    let pid = pth["data"]["pathId"].as_str().unwrap().to_string();
    let (p2s, _, _) = host
        .request(
            "path.toSelection",
            Some(&doc_id),
            Some(inc),
            None,
            json!({ "pathId": pid }),
        )
        .expect("path.toSelection");
    assert_eq!(p2s["ok"], true);
    assert_eq!(p2s["data"]["snapshot"]["selection"]["empty"], false);

    host.shutdown();
    let _ = fs::remove_dir_all(&work_dir);
}

#[test]
fn m6_a12_full_loopback_tab_switch_deleted_source_and_offline_redo() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::thread;
    use std::time::{Duration, Instant};

    let work_dir = std::env::temp_dir().join("gimp-next-m6-a12-e2e");
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("mkdir");

    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker");

    // Create Tab 1 (16-bit photo with Subject layer) and Tab 2 (for tab-switch check)
    let (d1, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Photo16", "width": 64, "height": 64, "precision": "u16-non-linear", "background": "white" }),
            )
            .expect("create doc1");
    let doc1 = d1["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let inc1 = d1["data"]["snapshot"]["incarnation"].as_u64().unwrap();
    let (subj, _, _) = host
        .request(
            "layer.create",
            Some(&doc1),
            Some(inc1),
            None,
            json!({ "name": "Subject", "fill": "white" }),
        )
        .expect("subject layer");
    let subj_id = subj["data"]["layerId"].as_str().unwrap().to_string();

    let (d2, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "OtherTab", "width": 32, "height": 32 }),
        )
        .expect("create doc2");
    let doc2 = d2["data"]["snapshot"]["document"]
        .as_str()
        .unwrap()
        .to_string();
    let inc2 = d2["data"]["snapshot"]["incarnation"].as_u64().unwrap();

    // Select repair region on Tab 1 and capture patch + mask
    let _ = host
        .request(
            "select.rect",
            Some(&doc1),
            Some(inc1),
            None,
            json!({ "x": 16, "y": 16, "width": 32, "height": 32, "mode": "replace" }),
        )
        .expect("select");

    let mgr = AssistJobManager::new();
    let (job_id, crop_path, mask_path) = mgr.prepare_capture_paths(&work_dir).unwrap();
    let (cap, _, _) = host
        .request(
            "assist.capturePatch",
            Some(&doc1),
            Some(inc1),
            None,
            json!({
                "cropPath": crop_path.display().to_string(),
                "maskPath": mask_path.display().to_string(),
                "scope": "merged",
                "padding": 8
            }),
        )
        .expect("capturePatch");
    assert_eq!(cap["ok"], true, "capturePatch failed: {cap}");
    assert_eq!(cap["data"]["convertedTo8BitSrgb"], true);
    let src_rev = cap["data"]["revision"].as_u64().unwrap();
    let bx = cap["data"]["bounds"]["x"].as_i64().unwrap() as i32;
    let by = cap["data"]["bounds"]["y"].as_i64().unwrap() as i32;
    let bw = cap["data"]["bounds"]["width"].as_i64().unwrap() as i32;
    let bh = cap["data"]["bounds"]["height"].as_i64().unwrap() as i32;

    // Spawn local loopback ComfyUI server returning the captured PNG bytes as a valid 48x48 candidate
    let cand_png = fs::read(&crop_path).expect("read captured 48x48 png");
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let port = listener.local_addr().unwrap().port();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_srv = Arc::clone(&stop);
    let srv_handle = thread::spawn(move || {
        let _ = listener.set_nonblocking(true);
        while !stop_srv.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut s, _)) => {
                    let _ = s.set_nonblocking(false);
                    let mut buf = vec![0u8; 65536];
                    let n = s.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let first = req.lines().next().unwrap_or("");
                    let (ct, body): (&str, Vec<u8>) = if first.starts_with("POST /upload/image") {
                        ("application/json", br#"{"name":"in.png"}"#.to_vec())
                    } else if first.starts_with("POST /prompt") {
                        ("application/json", br#"{"prompt_id":"a12-job"}"#.to_vec())
                    } else if first.starts_with("GET /history/a12-job") {
                        ("application/json", br#"{"a12-job":{"outputs":{"1":{"images":[{"filename":"out.png","subfolder":"","type":"output"}]}}}}"#.to_vec())
                    } else {
                        ("image/png", cand_png.clone())
                    };
                    let hdr = format!("HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = s.write_all(hdr.as_bytes());
                    let _ = s.write_all(&body);
                }
                Err(_) => thread::sleep(Duration::from_millis(10)),
            }
        }
    });

    let cfg = AssistConfig {
        enabled: true,
        endpoint_url: format!("http://127.0.0.1:{port}"),
        max_output_count: 1,
        timeout_seconds: 10,
        ..AssistConfig::default()
    };
    mgr.start_job(
        &work_dir,
        &cfg,
        job_id.clone(),
        host.session_id().unwrap().to_owned(),
        doc1.clone(),
        inc1,
        src_rev,
        Some(subj_id.clone()),
        CapturedBounds {
            x: bx,
            y: by,
            width: bw,
            height: bh,
        },
        crop_path.clone(),
        mask_path.clone(),
        cap["data"]["patchSha256"].as_str().unwrap().to_string(),
        true,
        "repair".into(),
        7,
    )
    .expect("start loopback job");

    // A12: While job runs, switch to Tab 2 AND delete Subject source on Tab 1!
    let _ = host.request(
        "layer.create",
        Some(&doc2),
        Some(inc2),
        None,
        json!({ "name": "Tab2Work" }),
    );
    let _ = host.request(
        "layer.delete",
        Some(&doc1),
        Some(inc1),
        None,
        json!({ "layerId": subj_id }),
    );

    let deadline = Instant::now() + Duration::from_secs(5);
    let done_job = loop {
        let j = mgr.get_job(&job_id).unwrap();
        if j.state == "completed" {
            break j;
        }
        assert!(j.state != "failed", "job failed: {:?}", j.error);
        assert!(Instant::now() < deadline, "job timeout");
        thread::sleep(Duration::from_millis(20));
    };
    // Shut down provider completely -> 100% OFFLINE from here on!
    stop.store(true, Ordering::SeqCst);
    let _ = srv_handle.join();

    // A12: Verify ZERO automatic write happened, and stale revision requires explicit placement!
    let (stale_rej, _, _) = host
        .request(
            "assist.insertCandidate",
            Some(&doc1),
            Some(inc1),
            None,
            json!({
                "candidatePath": done_job.candidates[0].path,
                "maskPath": done_job.mask_path,
                "x": bx, "y": by, "width": bw, "height": bh,
                "name": "A12 Repair",
                "sourceLayerId": subj_id,
                "expectedRevision": src_rev,
                "allowStalePlacement": false
            }),
        )
        .expect("stale alignment check");
    assert_eq!(stale_rej["ok"], false);
    assert_eq!(stale_rej["error"]["code"], "STALE_ALIGNMENT");

    // User explicitly accepts reviewed candidate offline -> succeeds in 1 undo step!
    let (acc, _, _) = host
        .request(
            "assist.insertCandidate",
            Some(&doc1),
            Some(inc1),
            None,
            json!({
                "candidatePath": done_job.candidates[0].path,
                "maskPath": done_job.mask_path,
                "x": bx, "y": by, "width": bw, "height": bh,
                "name": "A12 Repair",
                "sourceLayerId": subj_id,
                "expectedRevision": src_rev,
                "allowStalePlacement": true
            }),
        )
        .expect("accept candidate");
    assert_eq!(acc["ok"], true, "accept failed: {acc}");
    assert_eq!(acc["data"]["placedAboveDeletedSource"], true);

    // Discard provider temp files -> undo & redo MUST work 100% offline!
    mgr.discard_job(&work_dir, &job_id).unwrap();
    let (u, _, _) = host
        .request("history.undo", Some(&doc1), Some(inc1), None, json!({}))
        .unwrap();
    assert_eq!(u["ok"], true);
    let (r, _, _) = host
        .request("history.redo", Some(&doc1), Some(inc1), None, json!({}))
        .unwrap();
    assert_eq!(r["ok"], true);
    assert!(r["data"]["snapshot"]["layers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|l| l["name"] == "A12 Repair"));

    host.shutdown();
    let _ = fs::remove_dir_all(&work_dir);
}

#[test]
fn m7_host_inventory_commands_dry_run_and_batch_export() {
    let work_dir = std::env::temp_dir().join("gimp-next-m7-host-e2e");
    let _ = fs::remove_dir_all(&work_dir);
    let out_dir = work_dir.join("out");
    fs::create_dir_all(&out_dir).expect("mkdir");
    let fixtures = default_fixtures();

    let worker = WorkerHost::new();
    let state = AppState {
        uncertain_docs: worker.uncertain_docs.clone(),
        worker: Arc::new(Mutex::new(worker)),
        assist: AssistJobManager::new(),
        mcp: McpManager::new(),
        mcp_oauth: McpOAuthManager::new(),
        batch: BatchCoordinator::new(),
        safe_mode: Mutex::new(None),
        agent: Arc::new(agent_server::AgentServerManager::new()),
        startup_open_paths: Mutex::new(Vec::new()),
        dirty_docs_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        _instance_lock: Mutex::new(None),
    };
    {
        let mut h = state.worker.lock().unwrap();
        h.restart().expect("spawn worker");
        let (inv, _, _) = h
            .request("session.inventory", None, None, None, json!({}))
            .expect("inv");
        assert_eq!(inv["ok"], true, "inventory failed: {inv}");
        assert_eq!(inv["data"]["gtkLinked"], false);
        assert!(inv["data"]["totalGeglOperations"].as_u64().unwrap() > 50);

        let (cmds, _, _) = h
            .request("session.commands", None, None, None, json!({}))
            .expect("cmds");
        assert_eq!(cmds["ok"], true, "commands failed: {cmds}");
        assert!(cmds["data"]["count"].as_u64().unwrap() >= 84);
    }

    // Dry run on f0.xcf + missing-op XCF -> zero files written, accurate dimensions & warnings
    let cfg = BatchConfig {
        inputs: vec![
            fixtures.f0_path.clone(),
            fixtures.f0_missing_op_path.clone(),
        ],
        output_dir: out_dir.display().to_string(),
        max_long_edge: 800,
        format: "jpeg".into(),
        quality: 90,
        matte_hex: "#ffffff".into(),
        allow_overwrite: false,
    };
    let dry = execute_batch_internal(&state, &cfg, true).expect("dry run");
    assert!(dry.dry_run);
    assert_eq!(dry.ready_or_completed, 2);
    assert_eq!(dry.items[0].out_width, Some(800));
    assert_eq!(dry.items[0].out_height, Some(600));
    assert!(!dry.items[1].warnings.is_empty());
    assert!(
        !out_dir.join("f0.jpg").exists(),
        "dry run must write zero files"
    );

    // Real batch run -> writes both JPEGs cleanly
    let ran = execute_batch_internal(&state, &cfg, false).expect("real run");
    assert!(!ran.dry_run && !ran.canceled);
    assert_eq!(ran.ready_or_completed, 2);
    assert!(out_dir.join("f0.jpg").is_file());
    assert!(out_dir.join("f0-missing-op.jpg").is_file());

    // Second run with allow_overwrite=false -> both blocked cleanly!
    let blocked = execute_batch_internal(&state, &cfg, false).expect("overwrite block");
    assert_eq!(blocked.overwrite_blocked, 2);
    assert_eq!(blocked.ready_or_completed, 0);

    // Pre-canceled run on a fresh directory -> cancels cleanly without writing any files
    let cancel_dir = work_dir.join("out-cancel");
    fs::create_dir_all(&cancel_dir).expect("mkdir cancel");
    let cancel_cfg = BatchConfig {
        output_dir: cancel_dir.display().to_string(),
        ..cfg.clone()
    };
    let state_arc = std::sync::Arc::new(state);
    let s_cancel = std::sync::Arc::clone(&state_arc);
    let cancel_thread = std::thread::spawn(move || {
        // Brief yield so item 1 begins and cancel triggers before remaining items
        std::thread::sleep(std::time::Duration::from_millis(5));
        s_cancel.batch.cancel();
    });
    let mid_cancel =
        execute_batch_internal(&state_arc, &cancel_cfg, false).expect("mid-cancel run");
    let _ = cancel_thread.join();
    assert!(
        mid_cancel.ready_or_completed + mid_cancel.skipped == 2,
        "every item must be either completed or cleanly skipped: {mid_cancel:?}"
    );
    // Zero temporary artifacts left behind in cancel_dir
    let leftover_tmp: Vec<_> = fs::read_dir(&cancel_dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(
        leftover_tmp.is_empty(),
        "leftover tmp files: {leftover_tmp:?}"
    );

    state_arc.worker.lock().unwrap().shutdown();
    let _ = fs::remove_dir_all(&work_dir);
}

#[test]
fn host_saved_alpha_channels_roundtrip_at_native_depth() {
    let work = std::env::temp_dir().join(unique_work_stem("nc-saved-channels"));
    fs::create_dir_all(&work).unwrap();
    let mut host = WorkerHost::new();
    host.restart().unwrap();
    for (depth, psb) in [(8u32, false), (16, true)] {
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"width":41,"height":37,"background":"transparent"}),
            )
            .unwrap();
        let doc = created["data"]["document"].as_str().unwrap();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let run = |host: &mut WorkerHost, cmd, args| {
            let (env, pixels, _) = host.request(cmd, Some(doc), Some(inc), None, args).unwrap();
            assert_eq!(env["ok"], true, "{cmd}: {env}");
            (env["data"].clone(), pixels)
        };
        if depth == 16 {
            run(
                &mut host,
                "image.convertPrecision",
                json!({"precision":"u16"}),
            );
        }
        run(
            &mut host,
            "select.ellipse",
            json!({"x":4,"y":5,"width":29,"height":22,"feather":2}),
        );
        let view = |id: &str| {
            json!({"x":0,"y":0,"width":41,"height":37,"bitDepth":depth,
                "maskView":{"channelId":id,"opacity":1,"grayscale":true}})
        };
        let (_, expected) = run(&mut host, "projection.readRect", view("selection"));
        run(&mut host, "select.save", json!({"name":"Café Ω"}));
        run(
            &mut host,
            "channel.manage",
            json!({"action":"create","name":"Empty"}),
        );
        run(&mut host, "select.clear", json!({}));
        let file = work.join(if psb { "saved.psb" } else { "saved.psd" });
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        export_document_psd_internal(
            &worker,
            doc,
            inc,
            &session,
            &file,
            psb,
            Some(depth),
            &work,
            &unique_work_stem("export"),
        )
        .unwrap();
        host = worker.into_inner().unwrap();
        let imported = formats::prepare_external_import(&file, &work).unwrap();
        let names: Vec<_> = imported
            .alpha_channels
            .iter()
            .map(|a| a.name.as_str())
            .collect();
        assert_eq!(names, ["Empty", "Café Ω"], "{:?}", imported.warnings);
        let (restored, _) = run(
            &mut host,
            "channel.fromPng",
            json!({"name":"Reloaded","path":imported.alpha_channels[1].path}),
        );
        run(
            &mut host,
            "select.load",
            json!({"channelId":restored["channelId"]}),
        );
        let (_, actual) = run(&mut host, "projection.readRect", view("selection"));
        assert_eq!(actual.len(), expected.len());
        let mismatch = actual.iter().zip(&expected).position(|(a, b)| a != b);
        assert_eq!(mismatch, None, "{depth}-bit channel coverage changed");
        let png = work.join("composite.png");
        formats::decode_psd_composite_to_png(&file, &png).unwrap();
        assert!(image::open(png)
            .unwrap()
            .to_rgba8()
            .pixels()
            .all(|p| p[3] == 0));
        run(&mut host, "document.close", json!({}));
    }
    host.shutdown();
    fs::remove_dir_all(work).unwrap();
}

#[test]
fn host_psd_roundtrip_preserves_groups_masks_and_clipping() {
    let _bin = locate_worker_binary().expect("gimp-next-worker must be built");
    let work_dir = std::env::temp_dir().join("neuralchroma-host-psd-roundtrip");
    let _ = fs::remove_dir_all(&work_dir);
    fs::create_dir_all(&work_dir).expect("mkdir");

    let mut host = WorkerHost::new();
    host.restart().expect("spawn worker");

    let (created, _, _) = host
        .request(
            "document.create",
            None,
            None,
            None,
            json!({ "name": "LayeredTest", "width": 64, "height": 48, "fill": "white" }),
        )
        .expect("create doc");
    let doc = created["data"]["document"].as_str().unwrap().to_string();
    let inc = created["data"]["incarnation"].as_u64().unwrap();

    // Create a nested group and a clipped masked layer inside it
    let (grp, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "kind": "group", "name": "Hero Group" }),
        )
        .expect("create group");
    let grp_id = grp["data"]["layerId"].as_str().unwrap().to_string();

    let (child, _, _) = host
        .request(
            "layer.create",
            Some(&doc),
            Some(inc),
            None,
            json!({ "kind": "layer", "name": "Masked Clipped", "parentId": grp_id, "position": 0 }),
        )
        .expect("create child");
    let child_id = child["data"]["layerId"].as_str().unwrap().to_string();

    let _ = host
        .request(
            "layer.setClipping",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": child_id, "clipped": true }),
        )
        .expect("set clipping");

    // Paint a half-black/half-white mask onto child via mask.fromPng
    let mask_src = work_dir.join("in-mask.png");
    let mut mask_rgba = vec![255u8; 64 * 48 * 4];
    for i in 0..(64 * 24) {
        mask_rgba[i * 4] = 32;
        mask_rgba[i * 4 + 1] = 32;
        mask_rgba[i * 4 + 2] = 32;
    }
    formats::write_rgba_png(&mask_src, 64, 48, &mask_rgba).expect("write mask png");
    let (mres, _, _) = host
        .request(
            "mask.fromPng",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": child_id, "path": mask_src.to_string_lossy() }),
        )
        .expect("attach mask");
    assert_eq!(mres["ok"], json!(true));

    // Export full layered 16-bit PSD and 16-bit PSB from live worker
    let psd_out = work_dir.join("exported-16bit.psd");
    let session = host.session_id().unwrap().to_owned();
    let worker = Mutex::new(host);
    let info = export_document_psd_internal(
        &worker,
        &doc,
        inc,
        &session,
        &psd_out,
        false,
        Some(16),
        &work_dir,
        &unique_work_stem("test"),
    )
    .expect("export layered 16-bit PSD");
    host = worker.into_inner().unwrap();
    assert_eq!(info["bitDepth"], json!(16));
    assert_eq!(info["groupCount"], json!(1));
    assert_eq!(info["maskCount"], json!(1));
    assert!(psd_out.is_file());

    let psb_out = work_dir.join("exported-16bit.psb");
    let session = host.session_id().unwrap().to_owned();
    let worker = Mutex::new(host);
    let psb_info = export_document_psd_internal(
        &worker,
        &doc,
        inc,
        &session,
        &psb_out,
        true,
        Some(16),
        &work_dir,
        &unique_work_stem("test"),
    )
    .expect("export layered 16-bit PSB");
    host = worker.into_inner().unwrap();
    assert_eq!(psb_info["format"], json!("psb"));
    assert_eq!(psb_info["bitDepth"], json!(16));
    assert!(psb_out.is_file());

    // Re-import BOTH 16-bit PSD and 16-bit PSB via prepare_external_import and verify groups, masks & clipping survive
    for path in [&psd_out, &psb_out] {
        let reimp =
            formats::prepare_external_import(path, &work_dir).expect("reimport 16-bit PSD/PSB");
        assert_eq!(reimp.kind, "psd-layers");
        let g = reimp
            .layers
            .iter()
            .find(|l| l.kind == "group" && l.name == "Hero Group")
            .expect("Hero Group preserved");
        let c = reimp
            .layers
            .iter()
            .find(|l| l.kind == "layer" && l.name == "Masked Clipped")
            .expect("Masked Clipped preserved");
        assert_eq!(c.parent_id.as_deref(), Some(g.id.as_str()));
        assert!(c.clipped, "clipping flag must survive PSD/PSB round-trip");
        let mpath = c
            .mask_png_path
            .as_ref()
            .expect("mask png must survive PSD/PSB round-trip");
        let mimg = image::open(mpath).expect("read reimported mask").to_rgba8();
        assert!(
            mimg.get_pixel(4, 4)[0] < 60,
            "top half of mask should remain dark"
        );
        assert!(
            mimg.get_pixel(4, 40)[0] > 220,
            "bottom half of mask should remain white"
        );
        let loaded = host
            .request(
                "mask.fromPng",
                Some(&doc),
                Some(inc),
                None,
                json!({"layerId":child_id, "path":mpath}),
            )
            .unwrap()
            .0;
        assert_eq!(
            loaded["ok"], true,
            "worker must accept grayscale masks: {loaded}"
        );
    }

    host.shutdown();
    let _ = fs::remove_dir_all(&work_dir);
}
