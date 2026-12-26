// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

fn returned_examples() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/photoshop-returned")
}

// Opt in to retaining disposable samples for verification by another editor.
// The normal test run stays fully isolated in temporary directories.
fn keep_exchange_sample(path: &Path) {
    if let Some(dir) = std::env::var_os("NC_INTERCHANGE_DIR") {
        let target = PathBuf::from(dir).join(path.file_name().unwrap());
        if !target.exists() {
            let mut out = std::fs::File::create_new(target).unwrap();
            std::io::copy(&mut std::fs::File::open(path).unwrap(), &mut out).unwrap();
        }
    }
}

#[test]
fn verify_photoshop_resaved_examples() {
    let dir = returned_examples();
    for name in [
        "artwork-returned.psd",
        "from-large.psd",
        "effects-returned.psd",
        "hdr-returned.psd",
        "card-returned.psd",
    ] {
        let decode = tempfile::tempdir().unwrap();
        let result = formats::prepare_external_import(&dir.join(name), decode.path()).unwrap();
        let objects: Vec<_> = result
            .layers
            .iter()
            .filter(|l| l.smart_object.is_some())
            .collect();
        let fills = result
            .layers
            .iter()
            .filter(|l| l.fill_source.is_some())
            .count();
        let boards = result
            .layers
            .iter()
            .filter(|l| l.artboard.is_some())
            .count();
        let filters = objects
            .iter()
            .filter_map(|l| l.smart_filters.as_ref())
            .map(Vec::len)
            .sum::<usize>();
        let effects = objects.iter().filter(|l| l.styles.is_some()).count();
        let adjustments = result
            .layers
            .iter()
            .filter(|l| l.adjustment.is_some())
            .count();
        eprintln!("{name} objects {} filters {filters} styled {effects} adjustments {adjustments} boards {boards} fills {fills} warnings {:?}",objects.len(),result.warnings);
        match name {
            "artwork-returned.psd" | "from-large.psd" => {
                assert_eq!(objects.len(), 2);
                assert!(result.layers.iter().any(|l| l
                    .text
                    .as_ref()
                    .is_some_and(|t| t["content"] == "Edited in Photoshop")));
            }
            "effects-returned.psd" => {
                assert_eq!(objects.len(), 1);
                assert_eq!(effects, 1);
                assert_eq!(filters, 14);
                assert_eq!(adjustments, 14);
            }
            "hdr-returned.psd" => {
                assert_eq!(result.bit_depth, 32);
                assert!(result.layers.iter().all(|l| l.float_path.is_some()));
            }
            _ => {
                assert_eq!(fills, 1);
                assert_eq!(boards, 1);
            }
        }
    }
}

#[test]
fn gradient_and_artboard_psd_exchange() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let stops = json!([{"hex":"#aa1080","position":0},{"hex":"#cc7788","position":0.25},{"hex":"#123456","position":1}]);
    let board = request(
        "layer.artboard",
        json!({"name":"Card","x":2,"y":3,"width":41,"height":50}),
    );
    request(
        "layer.fillSource",
        json!({"action":"create","name":"Sunrise","parentId":board["layerId"],"position":0,"config":{
        "kind":"gradient","color":"#aa1080","color2":"#123456","style":"radial","angle":37,"scale":110,"pattern":"checker","stops":stops}}),
    );
    let file = tmp.path().join("card.psd");
    export_document_psd_internal(
        &worker,
        doc,
        inc,
        &session,
        &file,
        false,
        Some(16),
        tmp.path(),
        "card",
    )
    .unwrap();
    keep_exchange_sample(&file);
    let result = formats::prepare_external_import(&file, tmp.path()).unwrap();
    let board = result.layers.iter().find(|l| l.name == "Card").unwrap();
    assert_eq!(
        board.artboard,
        Some(json!({"x":2,"y":3,"width":41,"height":50}))
    );
    let layer = result.layers.iter().find(|l| l.name == "Sunrise").unwrap();
    assert_eq!(layer.parent_id.as_ref(), Some(&board.id));
    let gradient = layer.fill_source.as_ref().unwrap();
    assert_eq!(gradient["style"], "radial");
    assert_eq!(gradient["stops"][1], stops[1]);
    assert_eq!(gradient["angle"], 37.);
}

#[test]
fn float_interchange_preserves_hdr_rgb_and_transparency() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    request("image.convertPrecision", json!({"precision":"f32"}));
    let raw = tmp.path().join("hdr.raw");
    let samples = [2.75f32, -0.125, 0.1723, 0.75];
    let data = samples.map(f32::to_ne_bytes).concat().repeat(16);
    std::fs::write(&raw, &data).unwrap();
    request(
        "layer.pastePng",
        json!({"name":"HDR","path":raw,"raw":true,"linear":true,"width":4,"height":4,"bitDepth":32,"x":0,"y":0}),
    );
    request("select.rect", json!({"x":1,"y":1,"width":2,"height":2}));
    request("select.save", json!({"name":"Holdout"}));
    for ext in ["psd", "psb"] {
        let file = tmp.path().join(format!("hdr.{ext}"));
        export_document_psd_internal(
            &worker,
            doc,
            inc,
            &session,
            &file,
            ext == "psb",
            Some(32),
            tmp.path(),
            ext,
        )
        .unwrap();
        keep_exchange_sample(&file);
        let result = formats::prepare_external_import(&file, &tmp.path().join(ext)).unwrap();
        assert_eq!(result.bit_depth, 32, "{:?}", result.warnings);
        let hdr = result.layers.iter().find(|l| l.name == "HDR").unwrap();
        let bytes = std::fs::read(hdr.float_path.as_ref().unwrap()).unwrap();
        assert_eq!(bytes.len(), data.len());
        for (i, p) in bytes.chunks_exact(4).enumerate() {
            let x = f32::from_ne_bytes(p.try_into().unwrap());
            assert!(
                (x - samples[i % 4]).abs() < 0.0001,
                "{x} vs {}",
                samples[i % 4]
            );
        }
        assert_eq!(result.alpha_channels[0].name, "Holdout");
    }
}

#[test]
fn compound_psd_mask_parts() {
    let (worker, snap) = wave2_document(json!({"width":64,"height":56,"background":"#c84e20"}));
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let tmp = tempfile::tempdir().unwrap();
    let req = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    let rect = |name, l, r| {
        req(
            "path.create",
            json!({"name":name,"closed":true,"points":[
        {"x":l,"y":4},{"x":r,"y":4},{"x":r,"y":48},{"x":l,"y":48}]}),
        )
    };
    let first = rect("Outer", 4, 60);
    let second = rect("Cutout", 10, 18);
    let layer = &snap["layers"][0]["id"];
    req(
        "path.vectorMask",
        json!({"action":"link","layerId":layer,"pathId":first["pathId"]}),
    );
    req(
        "path.vectorMask",
        json!({"action":"combine","layerId":layer,"pathId":second["pathId"],"operation":"subtract"}),
    );
    let file = tmp.path().join("compound.psd");
    export_document_psd_internal(
        &worker,
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        &session,
        &file,
        false,
        Some(8),
        tmp.path(),
        "combo",
    )
    .unwrap();
    keep_exchange_sample(&file);
    for src in [file, returned_examples().join("compound-returned.psd")] {
        let out = tempfile::tempdir().unwrap();
        let decoded = formats::prepare_external_import(&src, out.path()).unwrap();
        let path = decoded
            .layers
            .iter()
            .find_map(|l| l.vector_path.as_ref())
            .expect("compound mask");
        assert_eq!(path["points"].as_array().unwrap().len(), 4);
        assert_eq!(path["parts"][0]["op"], "subtract");
        assert_eq!(path["parts"][0]["points"][0]["x"], 10.0);
    }
}

#[test]
fn mixed_type_native_psd() {
    let (worker, snap) = wave2_document(json!({"width":420,"height":160,"background":"white"}));
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let tmp = tempfile::tempdir().unwrap();
    let req = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
    req(
        "text.create",
        json!({"content":"Look across the sea","font":"Helvetica","fontSize":24,"colorHex":"#112233","x":12,"y":30,
        "styleRuns":[{"start":5,"end":11,"fontSize":36,"colorHex":"#cc3300","bold":true},{"start":16,"end":19,"italic":true,"underline":true}]}),
    );
    let file = tmp.path().join("inline.psd");
    export_document_psd_internal(
        &worker,
        snap["document"].as_str().unwrap(),
        snap["incarnation"].as_u64().unwrap(),
        &session,
        &file,
        false,
        Some(8),
        tmp.path(),
        "mixed",
    )
    .unwrap();
    keep_exchange_sample(&file);
    for src in [file, returned_examples().join("inline-returned.psd")] {
        let out = tempfile::tempdir().unwrap();
        let decoded = formats::prepare_external_import(&src, out.path()).unwrap();
        let text = decoded
            .layers
            .iter()
            .find_map(|l| l.text.as_ref())
            .expect("editable type");
        let runs = &text["styleRuns"];
        assert_eq!(runs[0]["start"], 5, "{text}");
        assert_eq!(runs[0]["end"], 11);
        assert_eq!(runs[0]["colorHex"], "#cc3300");
        assert_eq!(runs[0]["bold"], true);
        assert_eq!(runs[1]["italic"], true);
        assert_eq!(runs[1]["underline"], true);
    }
}

#[test]
fn process_plate_psd_keeps_original_channels() {
    for (mode, depth, n) in [
        ("cmyk", 8, 4),
        ("lab", 16, 3),
        ("cmyk", 16, 4),
        ("lab", 8, 3),
    ] {
        let (worker, doc) = wave2_document(
            json!({"width":36,"height":24,"background":"#bc3411","precision":"u16-non-linear"}),
        );
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let req = |cmd, args| protected_test_request(&worker, &doc, cmd, args);
        let separated = req("image.plates", json!({"mode":mode}));
        req(
            "image.plates",
            json!({"mode":"spot","name":"Copper","colorHex":"#ec7123","solidity":65}),
        );
        let snapshot = req("document.snapshot", json!({}));
        let source = PsdSource {
            worker: &worker,
            document: doc["document"].as_str().unwrap(),
            incarnation: doc["incarnation"].as_u64().unwrap(),
            session: &session,
            revision: snapshot_revision(&snapshot["snapshot"]).unwrap(),
        };
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join(format!("{mode}-{depth}.psd"));
        let mut data = Vec::new();
        press::write_plates(
            &source,
            separated["setId"].as_str().unwrap(),
            depth,
            &mut data,
            || Ok(()),
        )
        .unwrap();
        assert_eq!(data[25], if mode == "cmyk" { 4 } else { 9 });
        std::fs::write(&file, &data).unwrap();
        keep_exchange_sample(&file);
        let result = formats::prepare_external_import(&file, folder.path()).unwrap();
        assert_eq!(
            result.alpha_channels.len(),
            n + 2,
            "{mode} {depth}: {:?}",
            result.warnings
        );
        assert_eq!(
            result.alpha_channels[n + 1].spot_color.as_deref(),
            Some("#ec7123")
        );
        assert_eq!(result.alpha_channels[n + 1].solidity, Some(65));
        {
            let returned = returned_examples().join(format!("{mode}-{depth}-returned.psd"));
            {
                let other = tempfile::tempdir().unwrap();
                let back = formats::prepare_external_import(&returned, other.path()).unwrap();
                assert_eq!(
                    back.alpha_channels.len(),
                    n + 2,
                    "{mode} returned {:?}",
                    back.warnings
                );
                assert_eq!(back.alpha_channels[n + 1].name, "Copper");
                assert!(back.alpha_channels[n + 1].spot_color.is_some());
                for i in 0..n {
                    let before = image::open(&result.alpha_channels[i].path)
                        .unwrap()
                        .to_luma16();
                    let after = image::open(&back.alpha_channels[i].path)
                        .unwrap()
                        .to_luma16();
                    assert!(
                        before[(0, 0)][0].abs_diff(after[(0, 0)][0]) <= 3,
                        "{mode} {depth} {i}"
                    );
                }
            }
        }
        let step = depth as usize / 8;
        let pixel_start = data.len() - 36 * 24 * (n + 2) * step;
        for (i, plate) in result.alpha_channels.iter().take(n + 1).enumerate() {
            assert_eq!(plate.process.as_ref().unwrap()["index"], i);
            let plane = image::open(&plate.path).unwrap().into_luma16();
            let raw = &data[pixel_start + 36 * 24 * step * i..];
            let mut expected = if step == 1 {
                raw[0] as u16 * 257
            } else {
                u16::from_be_bytes([raw[0], raw[1]])
            };
            if mode == "cmyk" && i < n {
                expected = !expected;
            }
            assert_eq!(plane[(0, 0)][0], expected);
        }
        let proof = image::open(result.raster_path.unwrap())
            .unwrap()
            .into_rgb8();
        for (&a, b) in proof[(0, 0)].0.iter().zip([188, 52, 17]) {
            assert!(a.abs_diff(b) < 8, "{mode}: {:?}", proof[(0, 0)]);
        }
    }
}

#[test]
fn photoshop_interchange_vector_fill_and_spot() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let path = request(
        "path.create",
        json!({"name":"Outline","closed":true,"points":[
        {"x":6,"y":4},{"x":54,"y":4,"handleOutX":61,"handleOutY":24},{"x":42,"y":60},{"x":6,"y":60}]}),
    );
    request(
        "path.vectorMask",
        json!({"action":"link","layerId":snap["layers"][0]["id"],"pathId":path["pathId"]}),
    );
    let fill = request(
        "layer.fillSource",
        json!({"action":"create","name":"Ink backdrop","config":{
        "kind":"solid","color":"#e8853a","color2":"#ffffff","style":"linear","angle":0,"scale":100,"pattern":"checker"}}),
    );
    request(
        "layer.setVisibility",
        json!({"layerId":fill["layerId"],"visible":false}),
    );
    request("select.rect", json!({"x":8,"y":8,"width":28,"height":30}));
    request(
        "image.plates",
        json!({"mode":"spot","name":"Copper","colorHex":"#db8741"}),
    );
    request("select.clear", json!({}));
    let folder = returned_examples();
    let file = tmp.path().join("exchange.psd");
    export_document_psd_internal(
        &worker,
        doc,
        inc,
        &session,
        &file,
        false,
        Some(8),
        tmp.path(),
        "proof",
    )
    .unwrap();
    keep_exchange_sample(&file);
    for candidate in [file, folder.join("returned.psd")] {
        let decode = tempfile::tempdir().unwrap();
        let result = formats::prepare_external_import(&candidate, decode.path()).unwrap();
        assert!(
            result
                .layers
                .iter()
                .any(|l| l.vector_path.as_ref().is_some_and(|p| p["points"]
                    .as_array()
                    .unwrap()
                    .len()
                    == 4
                    && p["points"][1]["handleOutX"] == 61.0)),
            "no vector in {candidate:?}"
        );
        assert!(
            result.layers.iter().any(|l| l
                .fill_source
                .as_ref()
                .is_some_and(|f| f["color"] == "#e8853a")),
            "no solid in {candidate:?}"
        );
        let spot = result
            .alpha_channels
            .iter()
            .find(|c| c.name == "Copper")
            .expect("named spot");
        assert_eq!(spot.spot_color.as_deref(), Some("#db8741"));
        let mask = image::open(&spot.path).unwrap().to_luma8();
        assert_eq!(mask.get_pixel(12, 12)[0], 255);
        assert_eq!(mask.get_pixel(2, 2)[0], 0);
        let restored = request(
            "channel.fromPng",
            json!({"name":"Imported ink","path":spot.path,"spotColor":spot.spot_color,"solidity":spot.solidity}),
        );
        assert_eq!(
            restored["snapshot"]["alphaChannels"][0]["plate"]["mode"],
            "spot"
        );
        request("history.undo", json!({}));
    }
}

#[test]
fn live_effects_remain_editable_in_layered_psd_and_psb() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let obj = request(
        "smart.convert",
        json!({"layerIds":[snap["layers"][0]["id"]]}),
    );
    let id = &obj["layerId"];
    let quad = json!([0.25, 0.0, 0.75, 0.0, 1.0, 1.0, 0.0, 1.0]);
    request(
        "smart.resize",
        json!({"layerId":id,"width":64,"height":64,"quad":quad}),
    );
    let preview = request(
        "filter.previewBegin",
        json!({"layerId":id,"operation":"gegl:gaussian-blur",
        "properties":{"stdDevX":7,"stdDevY":7}}),
    );
    let fx = request(
        "filter.commitLive",
        json!({"previewId":preview["previewId"]}),
    );
    request(
        "filter.revise",
        json!({"layerId":id,"filterId":fx["filterId"],"blendMode":"multiply","opacity":0.45}),
    );
    for op in [
        "gimp:posterize",
        "gimp:threshold",
        "gegl:motion-blur-linear",
        "gegl:unsharp-mask",
        "gegl:median-blur",
        "gegl:high-pass",
        "gegl:invert-gamma",
    ] {
        let preview = request(
            "filter.previewBegin",
            json!({"layerId":id,"operation":op,"properties":{}}),
        );
        request(
            "filter.commitLive",
            json!({"previewId":preview["previewId"]}),
        );
    }
    let level_settings = json!({"inLow":0.2,"inHigh":0.8,"outLow":0.0,"outHigh":1.0,"gamma":1.35,
        "levelChannels":{"red":{"gamma":0.8},"green":{"outHigh":0.6},"blue":{"inLow":0.2,"gamma":1.5}}});
    for (op, properties) in [
        ("gimp:levels", level_settings.clone()),
        ("gegl:pixelize", json!({"sizeX":18,"sizeY":18})),
        ("gegl:median-blur", json!({"percentile":0,"radius":4})),
        ("gegl:median-blur", json!({"percentile":100,"radius":2})),
        (
            "gegl:brightness-contrast",
            json!({"brightness":-0.35,"contrast":1.1}),
        ),
        (
            "gimp:curves",
            json!({"channel":"red","points":[[0,0],[0.4,0.6],[1,1]],
            "channels":{"blue":[[0,0.2],[1,1]]}}),
        ),
    ] {
        let preview = request(
            "filter.previewBegin",
            json!({"layerId":id,"operation":op,"properties":properties}),
        );
        request(
            "filter.commitLive",
            json!({"previewId":preview["previewId"]}),
        );
    }
    request("select.rect", json!({"x":0,"y":0,"width":10,"height":12}));
    request("filter.mask", json!({"layerId":id,"action":"selection"}));
    request("select.clear", json!({}));
    request(
        "layer.applyStyle",
        json!({"layerId":id,"styles":{
            "dropShadow":{"enabled":true,"blur":4,"distance":3,"opacity":0.6,"color":"#234567"},
            "stroke":{"enabled":true,"size":3,"position":"outside","opacity":0.8,"color":"#f9154e"},
            "outerGlow":{"enabled":true,"radius":7,"opacity":0.5,"color":"#abbccd"},
            "innerGlow":{"enabled":true,"radius":4,"opacity":0.6,"color":"#ccbbaa"},
            "innerShadow":{"enabled":true,"blur":2,"distance":3,"opacity":0.3,"color":"#666666"},
            "bevel":{"enabled":true,"size":3,"opacity":0.4},
            "colorOverlay":{"enabled":true,"opacity":0.5,"color":"#982867"},
            "gradientOverlay":{"enabled":true,"angle":45,"startColor":"#8899aa","endColor":"#dd66cc","opacity":0.3},
            "blendIf":{"enabled":true,"thisLayer":[0,15,178,213],"underlying":[0,0,255,255],
                "channels":{"green":{"thisLayer":[12,26,191,234],"underlying":[8,24,255,255]}}}
        }}),
    );
    let adj = request("layer.addAdjustment", json!({"kind":"levels"}));
    request(
        "filter.revise",
        json!({"layerId":adj["layerId"],"filterId":adj["filterId"],
        "properties":level_settings}),
    );
    request(
        "layer.addAdjustment",
        json!({"kind":"gradient-map","startColor":"#FFEEDD","endColor":"#AACCEE"}),
    );
    let other_kinds = [
        "curves",
        "color-balance",
        "hue-saturation",
        "brightness-contrast",
        "exposure",
        "bw-mono",
        "vibrance",
        "posterize",
        "threshold",
        "invert",
    ];
    for kind in other_kinds {
        request("layer.addAdjustment", json!({"kind":kind}));
    }
    request(
        "layer.addAdjustment",
        json!({"kind":"channel-mixer","values":[110,-10,0,0,0,100,0,0,0,0,100,0]}),
    );
    request(
        "layer.addAdjustment",
        json!({"kind":"selective-color","values":vec![5;36],"relative":true}),
    );
    for (ext, bits) in [("psd", 8), ("psb", 16)] {
        let path = tmp.path().join(format!("effects.{ext}"));
        export_document_psd_internal(
            &worker,
            doc,
            inc,
            &session,
            &path,
            ext == "psb",
            Some(bits),
            tmp.path(),
            "effects",
        )
        .unwrap();
        keep_exchange_sample(&path);
        let result = formats::prepare_external_import(&path, &tmp.path().join(ext)).unwrap();
        assert_eq!(
            result.layers.len(),
            5 + other_kinds.len(),
            "{:?}",
            result.warnings
        );
        let object = result
            .layers
            .iter()
            .find(|l| l.smart_object.is_some())
            .unwrap();
        let styles = object.styles.as_ref().unwrap();
        for name in [
            "dropShadow",
            "stroke",
            "outerGlow",
            "innerGlow",
            "innerShadow",
            "bevel",
            "colorOverlay",
            "gradientOverlay",
        ] {
            assert_eq!(styles[name]["enabled"], true, "{name} {styles}");
        }
        assert_eq!(styles["blendIf"]["thisLayer"], json!([0, 15, 178, 213]));
        let filters = object.smart_filters.as_ref().unwrap();
        assert_eq!(
            styles["blendIf"]["channels"]["green"]["underlying"],
            json!([8, 24, 255, 255])
        );
        assert_eq!(filters.len(), 14);
        assert_eq!(object.smart_object.as_ref().unwrap()["quad"], quad);
        assert_eq!(filters[11]["operation"], "gimp:threshold");
        assert_eq!(filters[12]["operation"], "gimp:posterize");
        assert_eq!(filters[0]["operation"], "gimp:curves");
        assert_eq!(filters[0]["properties"]["channels"]["blue"][0][1], 0.2);
        assert_eq!(filters[1]["properties"]["brightness"], -0.35);
        assert_eq!(filters[2]["properties"]["percentile"], 100);
        assert_eq!(filters[3]["properties"]["percentile"], 0);
        assert_eq!(filters[4]["properties"]["sizeX"], 18.0);
        assert_eq!(
            filters[5]["properties"]["levelChannels"]["blue"]["gamma"],
            1.5
        );
        assert_eq!(filters[6]["operation"], "gegl:invert-gamma");
        let filter = &filters[13];
        assert_eq!(filter["operation"], "gegl:gaussian-blur");
        assert_eq!(filter["blendMode"], "multiply");
        assert!((filter["opacity"].as_f64().unwrap() - 0.45).abs() < 0.01);
        let pixels = std::fs::read(object.filter_mask_path.as_ref().unwrap()).unwrap();
        assert_eq!((pixels[0], pixels[15]), (255, 0));
        let adjustments: Vec<_> = result
            .layers
            .iter()
            .filter_map(|l| l.adjustment.as_ref())
            .collect();
        assert_eq!(adjustments[0]["properties"]["inLow"], 0.2);
        assert_eq!(adjustments[0]["properties"]["gamma"], 1.35);
        assert_eq!(
            adjustments[0]["properties"]["levelChannels"]["green"]["outHigh"],
            0.6
        );
        assert_eq!(
            adjustments[0]["properties"]["levelChannels"]["red"]["gamma"],
            0.8
        );
        assert_eq!(adjustments[1]["properties"]["startColor"], "#FFEEDD");
        assert_eq!(adjustments.len(), 4 + other_kinds.len());
        for (i, kind) in other_kinds.iter().enumerate() {
            assert_eq!(adjustments[i + 2]["kind"], *kind);
        }
        // Verify the decoded editor properties against the installed operations.
        if ext == "psb" {
            let (dest, blank) = wave2_document(json!({"width":64, "height":64}));
            let restore = |cmd: &str, args| protected_test_request(&dest, &blank, cmd, args);
            let pasted = restore(
                "layer.pastePng",
                json!({"path":object.png_path,"x":object.x,"y":object.y}),
            );
            let layer = &pasted["layerId"];
            let mut args = object.smart_object.clone().unwrap();
            args["layerId"] = layer.clone();
            restore("smart.attach", args);
            for filter in filters.iter().rev() {
                let start = restore(
                    "filter.previewBegin",
                    json!({"layerId":layer,"name":filter["name"],
                    "operation":filter["operation"],"properties":filter["properties"]}),
                );
                let end = restore("filter.commitLive", json!({"previewId":start["previewId"]}));
                restore(
                    "filter.revise",
                    json!({"layerId":layer, "filterId":end["filterId"],
                    "blendMode":filter["blendMode"], "opacity":filter["opacity"]}),
                );
            }
            restore(
                "filter.mask",
                json!({"layerId":layer,"action":"import","path":object.filter_mask_path}),
            );
            restore("layer.applyStyle", json!({"layerId":layer,"styles":styles}));
            for adj in adjustments {
                let props = &adj["properties"];
                let mut args = json!({"kind":adj["kind"]});
                if adj["kind"] == "gradient-map" {
                    args["startColor"] = props["startColor"].clone();
                    args["endColor"] = props["endColor"].clone();
                }
                if adj["kind"] == "channel-mixer" || adj["kind"] == "selective-color" {
                    args["values"] = props["values"].clone();
                    args["relative"] = props["relative"].clone();
                }
                let created = restore("layer.addAdjustment", args);
                if !created["filterId"].is_null() && props != &json!({}) {
                    restore(
                        "filter.revise",
                        json!({"layerId":created["layerId"],"filterId":created["filterId"],
                        "properties":props}),
                    );
                }
            }
        }
    }
}

#[test]
fn smart_object_export_preserves_shared_embedded_source_and_type() {
    let Some((worker, snap)) = protected_test_document() else {
        return;
    };
    let session = worker.lock().unwrap().session_id().unwrap().to_owned();
    let doc = snap["document"].as_str().unwrap();
    let inc = snap["incarnation"].as_u64().unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
    let text = request(
        "text.create",
        json!({"content":"Live Ω","fontSize":16,"x":3,"y":12,"colorHex":"#f31515"}),
    );
    let obj = request("smart.convert", json!({"layerIds":[text["layerId"]]}));
    request("layer.duplicate", json!({"layerId":obj["layerId"],"dy":22}));
    request(
        "text.create",
        json!({"content":"Title","fontSize":12,"x":5,"y":1,"colorHex":"#00ff00"}),
    );
    for (ext, bits) in [("psd", 8), ("psb", 16)] {
        let path = tmp.path().join(format!("artwork.{ext}"));
        export_document_psd_internal(
            &worker,
            doc,
            inc,
            &session,
            &path,
            ext == "psb",
            Some(bits),
            tmp.path(),
            "demo",
        )
        .unwrap();
        keep_exchange_sample(&path);
        let result = formats::prepare_external_import(&path, &tmp.path().join(ext)).unwrap();
        let placed: Vec<_> = result
            .layers
            .iter()
            .filter_map(|l| l.smart_object.as_ref())
            .collect();
        assert_eq!(placed.len(), 2, "{:?}", result.warnings);
        assert_eq!(placed[0], placed[1]);
        assert!(result
            .layers
            .iter()
            .any(|l| l.text.as_ref().is_some_and(|t| t["content"] == "Title")));
        let contents = Path::new(placed[0]["path"].as_str().unwrap());
        let inner = formats::prepare_external_import(contents, &tmp.path().join("inner")).unwrap();
        assert_eq!(inner.layers[0].text.as_ref().unwrap()["content"], "Live Ω");
        let preview = result
            .layers
            .iter()
            .find(|l| l.smart_object.is_some())
            .unwrap();
        let pasted = request(
            "layer.pastePng",
            json!({"path":preview.png_path,"x":preview.x,"y":preview.y}),
        );
        let mut args = placed[0].clone();
        args["layerId"] = pasted["layerId"].clone();
        let attached = request("smart.attach", args);
        assert_eq!(
            attached["snapshot"]["layers"][0]["smartObject"]["format"],
            "psd"
        );
        let (env, raw, _) = worker
            .lock()
            .unwrap()
            .request(
                "smart.bytes",
                Some(doc),
                Some(inc),
                None,
                json!({"layerId":pasted["layerId"]}),
            )
            .unwrap();
        assert_eq!(env["ok"], true);
        assert_eq!(raw, std::fs::read(contents).unwrap());
        request("layer.delete", json!({"layerId":pasted["layerId"]}));
    }
}
