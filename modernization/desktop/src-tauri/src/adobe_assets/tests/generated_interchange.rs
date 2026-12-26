// SPDX-License-Identifier: GPL-3.0-or-later
//! Deterministic, valid Adobe-format examples with known editing results.
use super::*;
use crate::formats::{prepare_external_import, write_psd_multilayer, PsdExportLayer, PsdLayerKind};

#[test]
fn generated_brush_and_action_values() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("generated.abr");
    for i in 1..=24 {
        let diameter = (3 + (i * 37) % 250) as f64;
        std::fs::write(&path, example_abr(diameter)).unwrap();
        let brushes = parse_abr_presets_full(&path).unwrap();
        assert_eq!(brushes.len(), 1);
        assert_eq!(brushes[0].diameter as f64, diameter);
        let radius = ((13 * i) % 90 + 1) as f64 / 4.;
        let actions = parse_atn_bytes(&example_atn(radius), "Generated").unwrap();
        assert_eq!(actions[0].mapped_steps, 1);
        assert_eq!(actions[0].unsupported_steps, 1);
        assert_eq!(
            actions[0].skill.steps[0].arguments["properties"]["stdDevX"],
            json!(radius)
        );
    }
}

#[test]
fn generated_layered_psd_pixels_and_names() {
    for i in 1..=24u32 {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("generated.psd");
        let (width, height) = (1 + (i * 13) % 32, 1 + (i * 23) % 17);
        let name = format!("Art Ω {i}");
        let rgba: Vec<u8> = (0..width * height)
            .flat_map(|j| [j as u8, (j * i) as u8, (j + i) as u8, 255])
            .collect();
        let layer = PsdExportLayer {
            kind: PsdLayerKind::Pixel,
            name: name.clone(),
            x: 0,
            y: 0,
            width,
            height,
            opacity: 1.0,
            visible: true,
            mode: "normal".into(),
            clipped: false,
            rgba: rgba.clone(),
            rgba16: None,
            mask: None,
        };
        write_psd_multilayer(&path, width, height, &[layer], &rgba).unwrap();
        let back = prepare_external_import(&path, dir.path()).unwrap();
        assert_eq!(back.layers[0].name, name);
        let pixels = image::open(&back.layers[0].png_path).unwrap().into_rgba8();
        assert_eq!(pixels.dimensions(), (width, height));
        assert_eq!(pixels.into_raw(), rgba);
    }
}
