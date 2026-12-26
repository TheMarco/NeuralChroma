// SPDX-License-Identifier: GPL-3.0-or-later
//! Standard Photoshop layer effects, composite and per-channel blending ranges and Smart Filters.
use super::{
    adobe_assets::{compile_lefx_to_layer_styles, psd_descriptor, AdbValue},
    psd_placed::Descriptor,
};
use serde_json::{json, Value};

impl Descriptor {
    fn flag(&mut self, key: &str, value: bool) {
        self.field(key, b"bool");
        self.bytes(&[value as u8]);
    }
    fn unit(&mut self, key: &str, unit: &[u8; 4], n: f64) {
        self.field(key, b"UntF");
        self.bytes(unit);
        self.double(n);
    }
    fn integer(&mut self, key: &str, n: i32) {
        self.field(key, b"long");
        self.bytes(&n.to_be_bytes());
    }
    fn object(&mut self, key: &str, class: &str, n: u32) {
        self.field(key, b"Objc");
        self.begin(class, n);
    }
    fn color(&mut self, key: &str, hex: &str) {
        let c = u32::from_str_radix(hex.trim_start_matches('#'), 16).unwrap_or(0);
        self.object(key, "RGBC", 3);
        for (name, shift) in [("Rd  ", 16), ("Grn ", 8), ("Bl  ", 0)] {
            self.field(name, b"doub");
            self.double(((c >> shift) & 255) as f64);
        }
    }
    fn gradient(&mut self, v: &Value) {
        self.object("Grad", "Grdn", 5);
        self.field("Nm  ", b"TEXT");
        self.unicode("Custom");
        self.enumeration("GrdF", "GrdF", "CstS");
        self.field("Intr", b"doub");
        self.double(4096.);
        self.field("Clrs", b"VlLs");
        let stops = v["stops"]
            .as_array()
            .filter(|a| (2..=32).contains(&a.len()));
        let count = stops.map_or(2, Vec::len);
        self.u32(count as u32);
        for i in 0..count {
            let (hex, loc) = if let Some(stops) = stops {
                (
                    &stops[i]["hex"],
                    (stops[i]["position"].as_f64().unwrap_or(0.) * 4096.).round() as i32,
                )
            } else {
                (&v[["startColor", "endColor"][i]], i as i32 * 4096)
            };
            self.bytes(b"Objc");
            self.begin("Clrt", 4);
            self.color("Clr ", hex.as_str().unwrap_or("#000000"));
            self.enumeration("Type", "Clry", "UsrS");
            self.integer("Lctn", loc);
            self.integer("Mdpn", 50);
        }
        self.field("Trns", b"VlLs");
        self.u32(2);
        for loc in [0, 4096] {
            self.bytes(b"Objc");
            self.begin("TrnS", 3);
            self.unit("Opct", b"#Prc", 100.);
            self.integer("Lctn", loc);
            self.integer("Mdpn", 50);
        }
    }
}

const NEUTRAL_RANGE: [u8; 8] = [0, 0, 255, 255, 0, 0, 255, 255];
const RGB: [&str; 3] = ["red", "green", "blue"];

pub fn blend_ranges(style: &Value) -> Option<[u8; 32]> {
    let b = &style["blendIf"];
    if b["enabled"] != true {
        return None;
    }
    let mut out = [0; 32];
    for (i, pair) in out.chunks_exact_mut(8).enumerate() {
        let row = if i == 0 {
            b
        } else {
            &b["channels"][RGB[i - 1]]
        };
        if row.is_null() {
            pair.copy_from_slice(&NEUTRAL_RANGE);
            continue;
        }
        for (four, name) in pair.chunks_exact_mut(4).zip(["thisLayer", "underlying"]) {
            for (j, v) in four.iter_mut().enumerate() {
                *v = row[name][j].as_u64()?.try_into().ok()?;
            }
            if !four.is_sorted() {
                return None;
            }
        }
    }
    Some(out)
}

pub fn parse_blend_ranges(data: &[u8]) -> Option<Value> {
    let pair = |row: &[u8]| json!({"thisLayer": &row[..4], "underlying": &row[4..]});
    let mut result = pair(&NEUTRAL_RANGE);
    let mut active = false;
    // A neutral composite can still have active RGB ranges. Alpha and spot
    // records beyond the first three color components are independent.
    for (i, row) in data.chunks_exact(8).take(4).enumerate() {
        if row == NEUTRAL_RANGE || !row[..4].is_sorted() || !row[4..].is_sorted() {
            continue;
        }
        active = true;
        if i == 0 {
            result = pair(row);
        } else {
            result["channels"][RGB[i - 1]] = pair(row);
        }
    }
    result["enabled"] = json!(true);
    active.then_some(result)
}

pub fn styles(v: &Value) -> Option<Vec<u8>> {
    let enabled: Vec<_> = [
        ("dropShadow", "DrSh"),
        ("innerShadow", "IrSh"),
        ("outerGlow", "OrGl"),
        ("innerGlow", "IrGl"),
        ("stroke", "FrFX"),
        ("colorOverlay", "SoFi"),
        ("bevel", "ebbl"),
        ("gradientOverlay", "GrFl"),
    ]
    .into_iter()
    .filter(|(name, _)| v[*name]["enabled"] == true)
    .collect();
    if enabled.is_empty() {
        return None;
    }
    let mut d = Descriptor::default();
    d.u32(0);
    d.u32(16);
    d.begin("Lefx", 2 + enabled.len() as u32);
    d.unit("Scl ", b"#Prc", 100.);
    d.flag("masterFXSwitch", true);
    for (name, id) in enabled {
        let e = &v[name];
        let n = |key: &str, fallback: f64| e[key].as_f64().unwrap_or(fallback);
        let opacity = n("opacity", 1.) * 100.;
        let angle = n("angle", v["globalLightAngle"].as_f64().unwrap_or(135.));
        let color = e["color"].as_str().unwrap_or("#000000");
        match id {
            "DrSh" | "IrSh" => {
                d.object(id, id, 9);
                d.flag("enab", true);
                d.enumeration("Md  ", "BlnM", "Mltp");
                d.color("Clr ", color);
                d.unit("Opct", b"#Prc", opacity);
                d.flag("uglg", false);
                d.unit("lagl", b"#Ang", angle);
                d.unit("Dstn", b"#Pxl", n("distance", 8.));
                d.unit("Ckmt", b"#Pxl", 0.);
                d.unit("blur", b"#Pxl", n("blur", 8.));
            }
            "OrGl" | "IrGl" => {
                d.object(id, id, 6);
                d.flag("enab", true);
                d.enumeration("Md  ", "BlnM", "Scrn");
                d.color("Clr ", color);
                d.unit("Opct", b"#Prc", opacity);
                d.unit("blur", b"#Pxl", n("radius", 8.));
                d.unit("Ckmt", b"#Pxl", 0.);
            }
            "SoFi" => {
                d.object(id, id, 4);
                d.flag("enab", true);
                d.enumeration("Md  ", "BlnM", "Nrml");
                d.color("Clr ", color);
                d.unit("Opct", b"#Prc", opacity);
            }
            "FrFX" => {
                d.object(id, id, 7);
                d.flag("enab", true);
                d.enumeration("Md  ", "BlnM", "Nrml");
                d.enumeration(
                    "Styl",
                    "FStl",
                    match e["position"].as_str() {
                        Some("inside") => "InsF",
                        Some("center") => "CtrF",
                        _ => "OutF",
                    },
                );
                d.enumeration("PntT", "FrFl", "SClr");
                d.unit("Sz  ", b"#Pxl", n("size", 4.));
                d.color("Clr ", color);
                d.unit("Opct", b"#Prc", opacity);
            }
            "ebbl" => {
                d.object(id, id, 12);
                d.flag("enab", true);
                d.enumeration("bvlS", "BESl", "InrB");
                d.enumeration("hglM", "BlnM", "Scrn");
                d.color("hglC", "#ffffff");
                d.enumeration("sdwM", "BlnM", "Mltp");
                d.color("sdwC", "#000000");
                d.unit("hglO", b"#Prc", opacity);
                d.unit("sdwO", b"#Prc", opacity);
                d.unit("blur", b"#Pxl", n("size", 5.));
                d.unit("lagl", b"#Ang", angle);
                d.unit("Lald", b"#Ang", 30.);
                d.flag("uglg", false);
            }
            "GrFl" => {
                d.object(id, id, 7);
                d.flag("enab", true);
                d.enumeration("Md  ", "BlnM", "Nrml");
                d.unit("Opct", b"#Prc", opacity);
                d.unit("Angl", b"#Ang", angle);
                d.enumeration("Type", "GrdT", "Lnr ");
                d.unit("Scl ", b"#Prc", 100.);
                d.gradient(e);
            }
            _ => return None,
        }
    }
    Some(d.finish())
}

pub fn parse_styles(bytes: &[u8]) -> Option<Value> {
    if bytes.len() > 2 * 1024 * 1024 || bytes.get(..4)? != [0; 4] {
        return None;
    }
    let (d, _) = psd_descriptor(&bytes[4..])?;
    if d.field("masterFXSwitch").and_then(AdbValue::as_bool) == Some(false) {
        return None;
    }
    let mut v = compile_lefx_to_layer_styles(&d, "Layer");
    if v.mapped_effects.is_empty() {
        return None;
    }
    for (key, name) in [
        ("DrSh", "dropShadow"),
        ("IrSh", "innerShadow"),
        ("ebbl", "bevel"),
    ] {
        if let Some(angle) = d
            .field(key)
            .and_then(|o| o.field("lagl"))
            .and_then(AdbValue::as_f64)
        {
            v.styles[name]["angle"] = json!(angle);
            if key == "DrSh" {
                v.styles["globalLightAngle"] = json!(angle);
            }
        }
    }
    Some(v.styles)
}

const MODES: &[(&str, &str)] = &[
    ("normal", "Nrml"),
    ("multiply", "Mltp"),
    ("screen", "Scrn"),
    ("overlay", "Ovrl"),
    ("softlight", "SftL"),
    ("hardlight", "HrdL"),
    ("darken-only", "Drkn"),
    ("lighten-only", "Lghn"),
    ("difference", "Dfrn"),
    ("dodge", "CDdg"),
    ("burn", "CBrn"),
];

// Smart Filter Levels and Curves use channel references inside a descriptor,
// unlike the fixed-size adjustment layer records in psd_adjust.
const COMPONENTS: [(&str, &str); 4] = [
    ("value", "Cmps"),
    ("red", "Rd  "),
    ("green", "Grn "),
    ("blue", "Bl  "),
];

fn write_tonal_filter(d: &mut Descriptor, key: &str, props: &Value) {
    let mut entries = Vec::new();
    for (name, tag) in COMPONENTS {
        let data = if key == "Lvls" {
            if name == "value" {
                props
            } else {
                &props["levelChannels"][name]
            }
        } else if props["channels"].is_object() {
            &props["channels"][name]
        } else if props["channel"].as_str().unwrap_or("value") == name {
            &props["points"]
        } else {
            continue;
        };
        if !data.is_null() {
            entries.push((tag, data));
        }
    }
    d.object("Fltr", key, 1);
    d.field("Adjs", b"VlLs");
    d.u32(entries.len() as u32);
    for (tag, row) in entries {
        d.bytes(b"Objc");
        if key == "Lvls" {
            d.begin("LvlA", 4);
        } else {
            d.begin("CrvA", 2);
        }
        d.field("Chnl", b"obj ");
        d.u32(1);
        d.bytes(b"Enmr");
        d.unicode("");
        d.key("Chnl");
        d.key("Chnl");
        d.key(tag);
        if key == "Lvls" {
            for (field, low, high) in [("Inpt", "inLow", "inHigh"), ("Otpt", "outLow", "outHigh")] {
                d.field(field, b"VlLs");
                d.u32(2);
                for (k, default) in [(low, 0.), (high, 1.)] {
                    d.bytes(b"long");
                    d.u32((row[k].as_f64().unwrap_or(default) * 255.).round() as u32);
                }
            }
            d.field("Gmm ", b"doub");
            d.double(row["gamma"].as_f64().unwrap_or(1.));
        } else {
            let points = row.as_array().map(Vec::as_slice).unwrap_or_default();
            d.field("Crv ", b"VlLs");
            d.u32(points.len() as u32);
            for point in points {
                d.bytes(b"Objc");
                d.begin("Pnt ", 2);
                for (i, field) in ["Hrzn", "Vrtc"].iter().enumerate() {
                    d.field(field, b"doub");
                    d.double(255. * point[i].as_f64().unwrap_or(0.));
                }
            }
        }
    }
}

fn parse_tonal_filter(data: &AdbValue, levels: bool) -> Option<Value> {
    let mut props = json!({});
    let mut curves = json!({});
    let entries = data.field("Adjs")?.as_list()?;
    if entries.len() > 32 {
        return None;
    }
    for entry in entries {
        let row = if levels {
            let mut row = json!({"gamma":entry.field("Gmm ").and_then(AdbValue::as_f64).unwrap_or(1.).clamp(0.1,10.)});
            for (field, low, high) in [("Inpt", "inLow", "inHigh"), ("Otpt", "outLow", "outHigh")] {
                let pair = entry.field(field).and_then(AdbValue::as_list);
                for (i, k) in [low, high].iter().enumerate() {
                    let v = pair
                        .and_then(|p| p.get(i))
                        .and_then(AdbValue::as_f64)
                        .unwrap_or(i as f64 * 255.);
                    row[*k] = json!(v.clamp(0., 255.) / 255.);
                }
            }
            row
        } else {
            let Some(points) = entry.field("Crv ").and_then(AdbValue::as_list) else {
                continue;
            };
            if !(2..=17).contains(&points.len()) {
                continue;
            }
            let mut pairs = Vec::new();
            let mut prev = -1.;
            for point in points {
                let x = point.field("Hrzn")?.as_f64()? / 255.;
                let y = point.field("Vrtc")?.as_f64()? / 255.;
                if x <= prev || !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
                    return None;
                }
                pairs.push([x, y]);
                prev = x;
            }
            json!(pairs)
        };
        for channel in entry.field("Chnl")?.as_list()? {
            let tag = channel.as_str()?;
            let Some((name, _)) = COMPONENTS
                .into_iter()
                .find(|(_, id)| id.trim() == tag.trim())
            else {
                continue;
            };
            if levels {
                if name == "value" {
                    props.as_object_mut()?.extend(row.as_object()?.clone());
                } else {
                    props["levelChannels"][name] = row.clone();
                }
            } else {
                if props["points"].is_null() || name == "value" {
                    props = json!({"channel":name,"points":row});
                }
                curves[name] = row.clone();
            }
        }
    }
    if curves.as_object()?.len() > 1 {
        props["channels"] = curves;
    }
    (!props.as_object()?.is_empty()).then_some(props)
}

fn filter_key(f: &Value) -> Option<(&'static str, i32)> {
    let params = &f["properties"];
    Some(match f["operation"].as_str()? {
        "gimp:levels" | "gegl:levels" => ("Lvls", 1282829427),
        "gimp:curves" if params["channel"] != "alpha" && params["channels"]["alpha"].is_null() => {
            ("Crvs", 1131574899)
        }
        "gegl:brightness-contrast" => ("BrgC", 1114793795),
        "gimp:posterize" => ("Pstr", i32::from_be_bytes(*b"Pstr")),
        "gimp:threshold" if params["high"].as_f64().unwrap_or(1.) == 1. => {
            ("Thrs", i32::from_be_bytes(*b"Thrs"))
        }
        "gegl:pixelize" => ("Msc ", 1299407648),
        "gegl:median-blur" if params["percentile"].as_f64() == Some(0.) => ("Mnm ", 1299082528),
        "gegl:median-blur" if params["percentile"].as_f64() == Some(100.) => ("Mxm ", 1299737888),
        "gegl:gaussian-blur" => ("GsnB", 1198747202),
        "gegl:motion-blur-linear" => ("MtnB", 1299476034),
        "gegl:unsharp-mask" => ("UnsM", 1433301837),
        "gegl:median-blur" => ("Mdn ", 1298427424),
        "gegl:high-pass" => ("HghP", 1214736464),
        "gegl:invert-gamma" => ("", 1231976050),
        _ => return None,
    })
}
pub fn filters(layers: &[Value], mask: bool) -> Option<Vec<u8>> {
    let supported: Vec<_> = layers
        .iter()
        .filter_map(|f| Some((f, filter_key(f)?)))
        .collect();
    if supported.is_empty() {
        return None;
    }
    let mut d = Descriptor::default();
    d.object("filterFX", "filterFXStyle", 6);
    d.flag("enab", true);
    d.flag("validAtPosition", true);
    d.flag("filterMaskEnable", mask);
    d.flag("filterMaskLinked", true);
    d.flag("filterMaskExtendWithWhite", true);
    d.field("filterFXList", b"VlLs");
    d.u32(supported.len() as u32);
    for (f, (key, id)) in supported {
        let props = &f["properties"];
        let p = |k: &str, v: f64| props[k].as_f64().unwrap_or(v);
        d.bytes(b"Objc");
        d.begin("filterFX", if key.is_empty() { 7 } else { 8 });
        d.field("Nm  ", b"TEXT");
        d.unicode(f["name"].as_str().unwrap_or("Filter"));
        d.object("blendOptions", "blendOptions", 2);
        d.unit("Opct", b"#Prc", 100. * f["opacity"].as_f64().unwrap_or(1.));
        let mode = MODES
            .iter()
            .find(|(m, _)| f["blendMode"] == *m)
            .map_or("Nrml", |(_, k)| *k);
        d.enumeration("Md  ", "BlnM", mode);
        d.flag("enab", f["visible"] != false);
        d.flag("hasoptions", !key.is_empty());
        d.color("FrgC", "#000000");
        d.color("BckC", "#ffffff");
        d.integer("filterID", id);
        match key {
            "Lvls" | "Crvs" => write_tonal_filter(&mut d, key, props),
            "BrgC" => {
                d.object("Fltr", key, 3);
                d.integer("Brgh", (p("brightness", 0.) * 100.).round() as i32);
                d.integer("Cntr", ((p("contrast", 1.) - 1.) * 100.).round() as i32);
                d.flag("useLegacy", true);
            }
            "Pstr" | "Thrs" => {
                d.object("Fltr", key, 1);
                if key == "Pstr" {
                    d.integer("Lvls", p("levels", 8.).round() as i32);
                } else {
                    d.integer("Lvl ", (p("low", 0.5) * 255.).round() as i32);
                }
            }
            "Msc " => {
                d.object("Fltr", key, 1);
                d.unit("ClSz", b"#Pxl", p("sizeX", 12.));
            }
            "GsnB" => {
                d.object("Fltr", key, 1);
                d.unit("Rds ", b"#Pxl", p("stdDevX", 3.));
            }
            "MtnB" => {
                d.object("Fltr", key, 2);
                d.integer("Angl", p("angle", 0.).round() as i32);
                d.unit("Dstn", b"#Pxl", p("length", 14.));
            }
            "UnsM" => {
                d.object("Fltr", key, 3);
                d.unit("Amnt", b"#Prc", p("scale", 0.5) * 100.);
                d.unit("Rds ", b"#Pxl", p("stdDev", 3.));
                d.integer("Thsh", (p("threshold", 0.) * 255.).round() as i32);
            }
            "Mdn " | "Mnm " | "Mxm " | "HghP" => {
                d.object("Fltr", key, 1);
                d.unit(
                    "Rds ",
                    b"#Pxl",
                    p(if key == "HghP" { "stdDev" } else { "radius" }, 3.),
                );
            }
            _ => (),
        }
    }
    Some(d.finish())
}

pub fn parse_filters(bytes: &[u8]) -> Option<Vec<Value>> {
    if !bytes.starts_with(b"soLD") || bytes.len() > 4 * 1024 * 1024 {
        return None;
    }
    let (desc, _) = psd_descriptor(bytes.get(8..)?)?;
    let fx = desc.field("filterFX")?;
    let list = fx.field("filterFXList")?.as_list()?;
    if list.len() > 128 {
        return None;
    }
    let enabled = fx.field("enab").and_then(AdbValue::as_bool) != Some(false);
    Some(
        list.iter()
            .filter_map(|f| parse_filter(f, enabled))
            .collect(),
    )
}

fn parse_filter(f: &AdbValue, enabled: bool) -> Option<Value> {
    let id = f.field("filterID")?.as_f64()? as i32;
    let prop = |k: &str| f.field("Fltr")?.field(k)?.as_f64();
    let radius = || prop("Rds ");
    let (op, props) = match id {
        1282829427 => ("gimp:levels", parse_tonal_filter(f.field("Fltr")?, true)?),
        1131574899 => ("gimp:curves", parse_tonal_filter(f.field("Fltr")?, false)?),
        1114793795 => (
            "gegl:brightness-contrast",
            json!({
                "brightness":(prop("Brgh")?/100.).clamp(-1.,1.),
                "contrast":(1.+prop("Cntr")?/100.).clamp(0.,2.)}),
        ),
        n if n == i32::from_be_bytes(*b"Pstr") => (
            "gimp:posterize",
            json!({"levels":prop("Lvls")?.round().clamp(2.,64.)}),
        ),
        n if n == i32::from_be_bytes(*b"Thrs") => (
            "gimp:threshold",
            json!({"low":prop("Lvl ")?.clamp(0.,255.)/255.,"high":1.}),
        ),
        1299407648 => {
            let size = prop("ClSz")?.round().clamp(1., 256.);
            ("gegl:pixelize", json!({"sizeX":size,"sizeY":size}))
        }
        1299737888 | 1299082528 => {
            let percentile = if id == 1299737888 { 100 } else { 0 };
            (
                "gegl:median-blur",
                json!({"radius":radius()?.round().clamp(0.,50.),"percentile":percentile}),
            )
        }
        1198747202 => (
            "gegl:gaussian-blur",
            json!({"stdDevX":radius()?,"stdDevY":radius()?}),
        ),
        1299476034 => (
            "gegl:motion-blur-linear",
            json!({"length":prop("Dstn")?,"angle":prop("Angl")?}),
        ),
        1433301837 => (
            "gegl:unsharp-mask",
            json!({"stdDev":radius()?,"scale":prop("Amnt")?/100.,"threshold":prop("Thsh")?/255.}),
        ),
        1298427424 => (
            "gegl:median-blur",
            json!({"radius":radius()?,"percentile":50}),
        ),
        1214736464 => ("gegl:high-pass", json!({"stdDev":radius()?,"contrast":1.})),
        1231976050 => ("gegl:invert-gamma", json!({})),
        _ => return None,
    };
    let opts = f.field("blendOptions");
    let mode = opts
        .and_then(|b| b.field("Md  "))
        .and_then(AdbValue::as_str)
        .unwrap_or("Nrml");
    let blend = MODES
        .iter()
        .find(|(_, k)| *k == mode)
        .map_or("replace", |(m, _)| *m);
    let visible = enabled && f.field("enab").and_then(AdbValue::as_bool) != Some(false);
    Some(
        json!({"name":f.field("Nm  ").and_then(AdbValue::as_str).unwrap_or("Smart Filter"),
            "operation":op,"properties":props,"visible":visible,"blendMode":blend,
            "opacity":opts.and_then(|b|b.field("Opct")).and_then(AdbValue::as_f64).unwrap_or(100.).clamp(0.,100.)/100.}),
    )
}

pub fn mask_record(instance: &str, x: i32, y: i32, w: u32, h: u32, coverage: &[u8]) -> Vec<u8> {
    let mut effect = Descriptor::default();
    for n in [
        y,
        x,
        y.saturating_add(h as i32),
        x.saturating_add(w as i32),
        8,
        24,
    ] {
        effect.u32(n as u32);
    }
    // 24 component slots followed by user and sheet masks.
    for _ in 0..24 {
        effect.u32(0);
    }
    effect.u32(1);
    effect.bytes(&((coverage.len() + 2) as u64).to_be_bytes());
    effect.bytes(&[0, 0]);
    effect.bytes(coverage);
    effect.u32(0);
    let payload = effect.finish();
    let mut record = Descriptor::default();
    record.bytes(&[instance.len() as u8]);
    record.bytes(instance.as_bytes());
    record.u32(1);
    record.bytes(&(payload.len() as u64).to_be_bytes());
    record.bytes(&payload);
    record.bytes(&[0]);
    let bytes = record.finish();
    let mut out = Descriptor::default();
    out.u32(3);
    out.bytes(&(bytes.len() as u64).to_be_bytes());
    out.bytes(&bytes);
    out.finish()
}

pub fn parse_mask(data: &[u8], psb: bool) -> Option<(i32, i32, u32, u32, Vec<u8>)> {
    struct Reader<'a>(&'a [u8]);
    impl<'a> Reader<'a> {
        fn take(&mut self, n: usize) -> Option<&'a [u8]> {
            let (v, rest) = self.0.split_at_checked(n)?;
            self.0 = rest;
            Some(v)
        }
        fn u32(&mut self) -> Option<u32> {
            Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?))
        }
        fn section(&mut self) -> Option<Reader<'a>> {
            let n = usize::try_from(u64::from_be_bytes(self.take(8)?.try_into().ok()?)).ok()?;
            Some(Reader(self.take(n)?))
        }
    }
    let mut data = Reader(data);
    if !(1..=3).contains(&data.u32()?) {
        return None;
    }
    let mut record = data.section()?;
    let n = record.take(1)?[0] as usize;
    record.take(n)?;
    if record.u32()? != 1 {
        return None;
    }
    let mut effect = record.section()?;
    let y = effect.u32()? as i32;
    let x = effect.u32()? as i32;
    let h = (effect.u32()? as i32).checked_sub(y)?;
    let w = (effect.u32()? as i32).checked_sub(x)?;
    let depth = u16::try_from(effect.u32()?).ok()?;
    let max = effect.u32()?;
    if max > 64
        || w <= 0
        || h <= 0
        || i64::from(w) * i64::from(h) > 32 * 1024 * 1024 - 8
        || !matches!(depth, 8 | 16)
    {
        return None;
    }
    for idx in 0..max + 2 {
        if effect.u32()? == 0 {
            continue;
        }
        let channel = effect.section()?;
        if idx < max {
            continue;
        }
        let raw = super::formats::filter_coverage(channel.0, w as usize, h as usize, depth, psb)?;
        return Some((x, y, w as u32, h as u32, raw));
    }
    None
}

pub fn solid_fill(hex: &str) -> Vec<u8> {
    let mut d = Descriptor::default();
    d.u32(16);
    d.begin("solidColorLayer", 1);
    d.color("Clr ", hex);
    d.finish()
}

pub fn parse_solid_fill(bytes: &[u8]) -> Option<Value> {
    let (d, _) = psd_descriptor(bytes)?;
    let rgb = d.field("Clr ")?;
    let channel = |key: &str| Some(rgb.field(key)?.as_f64()?.round().clamp(0., 255.) as u8);
    let color = format!(
        "#{:02x}{:02x}{:02x}",
        channel("Rd  ")?,
        channel("Grn ")?,
        channel("Bl  ")?
    );
    Some(
        json!({"kind":"solid","color":color,"color2":"#ffffff","style":"linear","angle":0,"scale":100,"pattern":"checker"}),
    )
}

pub fn gradient_fill(fill: &Value) -> Vec<u8> {
    let mut d = Descriptor::default();
    d.u32(16);
    d.begin("gradientLayer", 6);
    d.unit("Angl", b"#Ang", -fill["angle"].as_f64().unwrap_or(0.));
    d.enumeration(
        "Type",
        "GrdT",
        if fill["style"] == "radial" {
            "Rdl "
        } else {
            "Lnr "
        },
    );
    d.flag("Algn", true);
    d.flag("Rvrs", false);
    d.unit("Scl ", b"#Prc", fill["scale"].as_f64().unwrap_or(100.));
    d.gradient(
        &json!({"startColor":fill["color"],"endColor":fill["color2"],"stops":fill["stops"]}),
    );
    d.finish()
}

pub fn parse_gradient_fill(bytes: &[u8]) -> Option<Value> {
    let (d, _) = psd_descriptor(bytes)?;
    let style = match d.field("Type").and_then(AdbValue::as_str).unwrap_or("Lnr ") {
        "Lnr " => "linear",
        "Rdl " => "radial",
        _ => return None,
    };
    let grad = d.field("Grad")?;
    let colors = grad.field("Clrs")?.as_list()?;
    if !(2..=32).contains(&colors.len()) {
        return None;
    }
    if let Some(transparency) = grad.field("Trns").and_then(AdbValue::as_list) {
        if transparency.iter().any(|s| {
            s.field("Opct")
                .and_then(AdbValue::as_f64)
                .is_some_and(|v| v < 99.999)
        }) {
            return None;
        }
    }
    let reversed = d.field("Rvrs").and_then(AdbValue::as_bool).unwrap_or(false);
    let mut stops = Vec::new();
    for stop in colors {
        let rgb = stop.field("Clr ")?;
        let channel = |key: &str| Some(rgb.field(key)?.as_f64()?.round().clamp(0., 255.) as u8);
        let hex = format!(
            "#{:02x}{:02x}{:02x}",
            channel("Rd  ")?,
            channel("Grn ")?,
            channel("Bl  ")?
        );
        let t = stop.field("Lctn")?.as_f64()? / 4096.;
        if !(0.0..=1.).contains(&t) {
            return None;
        }
        stops.push(json!({"position":if reversed{1.-t}else{t},"hex":hex}));
    }
    if reversed {
        stops.reverse();
    }
    let angle = -d.field("Angl").and_then(AdbValue::as_f64).unwrap_or(0.);
    let scale = d.field("Scl ").and_then(AdbValue::as_f64).unwrap_or(100.);
    Some(
        json!({"kind":"gradient","color":stops[0]["hex"],"color2":stops.last()?["hex"],"pattern":"checker",
        "style":style,"angle":(angle+180.).rem_euclid(360.)-180.,"scale":scale.clamp(1.,1000.),"stops":stops}),
    )
}

pub fn artboard(frame: &Value) -> Option<Vec<u8>> {
    let mut d = Descriptor::default();
    d.u32(16);
    d.begin("artboard", 3);
    d.object("artboardRect", "classFloatRect", 4);
    let x = frame["x"].as_f64()?;
    let y = frame["y"].as_f64()?;
    for (key, v) in [
        ("Top ", y),
        ("Left", x),
        ("Btom", y + frame["height"].as_f64()?),
        ("Rght", x + frame["width"].as_f64()?),
    ] {
        d.field(key, b"doub");
        d.double(v);
    }
    d.field("guideIndeces", b"VlLs");
    d.u32(0);
    d.integer("artboardBackgroundType", 3);
    Some(d.finish())
}

pub fn parse_artboard(bytes: &[u8], canvas: (u32, u32)) -> Option<Value> {
    let (d, _) = psd_descriptor(bytes)?;
    let r = d.field("artboardRect")?;
    let edge = |key: &str| Some(r.field(key)?.as_f64()?.round() as i32);
    let (x, y, right, bottom) = (edge("Left")?, edge("Top ")?, edge("Rght")?, edge("Btom")?);
    if x < 0
        || y < 0
        || right <= x
        || bottom <= y
        || right as u32 > canvas.0
        || bottom as u32 > canvas.1
    {
        return None;
    }
    Some(json!({"x":x,"y":y,"width":right-x,"height":bottom-y}))
}
