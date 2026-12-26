// SPDX-License-Identifier: GPL-3.0-or-later
//! Photoshop adjustment layer blocks. Keep scaling at the file boundary,
//! where a channel endpoint is 0..255 and a balance value is -100..100.
use super::{adobe_assets::psd_descriptor, psd_placed::Descriptor};
use serde_json::{json, Value};
use std::io::Read;

const CHANNELS: [&str; 4] = ["value", "red", "green", "blue"];
const TONES: [&str; 3] = ["shadows", "midtones", "highlights"];
const AXES: [&str; 3] = ["cyanRed", "magentaGreen", "yellowBlue"];
const LEVELS: [&str; 4] = ["inLow", "inHigh", "outLow", "outHigh"];

fn words(b: &mut Vec<u8>, values: &[i32]) {
    for v in values {
        b.extend((*v as u16).to_be_bytes());
    }
}
fn scaled(v: &Value, unit: f64, default: f64) -> i32 {
    (v.as_f64().unwrap_or(default) * unit).round() as i32
}
fn read<const N: usize>(r: &mut &[u8]) -> Option<[u8; N]> {
    let mut bytes = [0; N];
    r.read_exact(&mut bytes).ok()?;
    Some(bytes)
}
fn word(r: &mut &[u8]) -> Option<i32> {
    Some(u16::from_be_bytes(read(r)?) as i32)
}
fn signed(r: &mut &[u8]) -> Option<f64> {
    Some(i16::from_be_bytes(read(r)?) as f64)
}
fn long(r: &mut &[u8]) -> Option<u32> {
    Some(u32::from_be_bytes(read(r)?))
}
fn gradient(p: &Value) -> Option<Vec<u8>> {
    let mut b = Vec::new();
    words(&mut b, &[1, 0, 0, 1, 0, 2]); // version, flags, empty Unicode name, stop count
    for (location, key) in [(0, "startColor"), (4096, "endColor")] {
        let color = p[key].as_str()?.strip_prefix('#')?;
        if color.len() != 6 {
            return None;
        }
        let rgb = u32::from_str_radix(color, 16).ok()?;
        words(&mut b, &[0, location, 0, 50, 0]);
        for shift in [16, 8, 0] {
            words(&mut b, &[((rgb >> shift) & 255) as i32 * 257]);
        }
        words(&mut b, &[0, 0]);
    }
    words(&mut b, &[2, 0, 0, 0, 50, 255, 0, 4096, 0, 50, 255]);
    words(&mut b, &[2, 4096, 32, 0, 0, 0, 0, 0, 0, 4096, 3]);
    b.extend([0; 20]);
    Some(b)
}
fn read_gradient(mut r: &[u8]) -> Option<Value> {
    if !matches!(word(&mut r)?, 1 | 3) {
        return None;
    }
    let reverse = read::<2>(&mut r)?[0] != 0;
    if *r.first()? != 0 {
        read::<4>(&mut r)?;
    }
    let len = long(&mut r)? as usize;
    r = r.get(len.checked_mul(2)?..)?;
    let stops = word(&mut r)?;
    if !(2..=256).contains(&stops) {
        return None;
    }
    let mut colors = Vec::new();
    for _ in 0..stops {
        let position = long(&mut r)?;
        long(&mut r)?;
        if word(&mut r)? != 0 {
            return None;
        }
        let mut color = String::from("#");
        for _ in 0..3 {
            color.push_str(&format!("{:02X}", (word(&mut r)? + 128) / 257));
        }
        read::<4>(&mut r)?;
        colors.push((position, color));
    }
    let opacity = word(&mut r)? as usize;
    r = r.get(opacity * 10..)?;
    if word(&mut r)? != 2 {
        return None;
    }
    colors.sort_by_key(|s| s.0);
    if reverse {
        colors.reverse();
    }
    Some(json!({"startColor":colors.first()?.1,"endColor":colors.last()?.1}))
}

pub(crate) fn encode(kind: &str, p: &Value) -> Option<([u8; 4], Vec<u8>)> {
    let mut b = Vec::new();
    let key = match kind {
        "curves" => {
            let mut mask = 0u32;
            let mut curves = Vec::new();
            for (i, name) in CHANNELS.iter().enumerate() {
                let points = if p["channels"].is_object() {
                    &p["channels"][*name]
                } else if p["channel"].as_str().unwrap_or("value") == *name {
                    &p["points"]
                } else {
                    continue;
                };
                let Some(points) = points.as_array() else {
                    continue;
                };
                if !(2..=17).contains(&points.len()) {
                    return None;
                }
                mask |= 1 << i;
                words(&mut curves, &[points.len() as i32]);
                for pair in points {
                    words(
                        &mut curves,
                        &[scaled(&pair[1], 255., 0.), scaled(&pair[0], 255., 0.)],
                    );
                }
            }
            if mask == 0 {
                return None;
            }
            b.extend([0, 0, 1]);
            b.extend(mask.to_be_bytes());
            b.extend(curves);
            b"curv"
        }
        "levels" => {
            words(&mut b, &[2]);
            for name in CHANNELS {
                let row = if name == "value" {
                    p
                } else {
                    &p["levelChannels"][name]
                };
                for (i, k) in LEVELS.iter().enumerate() {
                    words(&mut b, &[scaled(&row[*k], 255., (i % 2) as f64)]);
                }
                words(&mut b, &[scaled(&row["gamma"], 100., 1.)]);
            }
            for _ in 4..29 {
                words(&mut b, &[0, 255, 0, 255, 100]);
            }
            b"levl"
        }
        "hue-saturation" => {
            words(&mut b, &[2, 0, 0, 0, 0]);
            for k in ["hue", "chroma", "lightness"] {
                words(&mut b, &[scaled(&p[k], 1., 0.)]);
            }
            b.extend([0; 84]);
            b"hue2"
        }
        "color-balance" => {
            for name in TONES {
                let range = if p["ranges"].is_object() {
                    &p["ranges"][name]
                } else if p["range"].as_str().unwrap_or("midtones") == name {
                    p
                } else {
                    &Value::Null
                };
                for k in AXES {
                    words(&mut b, &[scaled(&range[k], 100., 0.)]);
                }
            }
            b.extend([p["preserveLuminosity"].as_bool().unwrap_or(true) as u8, 0]);
            b"blnc"
        }
        "brightness-contrast" => {
            words(
                &mut b,
                &[
                    scaled(&p["brightness"], 100., 0.),
                    scaled(&p["contrast"], 100., 1.) - 100,
                    127,
                    0,
                ],
            );
            b"brit"
        }
        "exposure" => {
            words(&mut b, &[1]);
            for f in [
                p["exposure"].as_f64().unwrap_or(0.),
                p["blackLevel"].as_f64().unwrap_or(0.),
                1.,
            ] {
                b.extend((f as f32).to_be_bytes());
            }
            words(&mut b, &[0]);
            b"expA"
        }
        "bw-mono" | "vibrance" => {
            let mut d = Descriptor::default();
            d.u32(16);
            if kind == "vibrance" {
                d.begin("null", 1);
                d.field("Strt", b"long");
                d.u32((scaled(&p["scale"], 100., 1.) - 100) as u32);
                return Some((*b"vibA", d.finish()));
            }
            let [r, g, blue] = ["red", "green", "blue"].map(|k| scaled(&p[k], 100., 0.333));
            d.begin("null", 7);
            for (k, v) in [
                ("Rd  ", r),
                ("Yllw", (r + g) / 2),
                ("Grn ", g),
                ("Cyn ", (g + blue) / 2),
                ("Bl  ", blue),
                ("Mgnt", (r + blue) / 2),
            ] {
                d.field(k, b"long");
                d.u32(v as u32);
            }
            d.field("useTint", b"bool");
            d.bytes(&[0]);
            return Some((*b"blwh", d.finish()));
        }
        "channel-mixer" => {
            let values = p["values"].as_array()?;
            if values.len() != 12 {
                return None;
            }
            words(&mut b, &[1, 0]);
            for row in values.chunks_exact(4) {
                for (i, value) in row.iter().enumerate() {
                    if i == 3 {
                        words(&mut b, &[0]);
                    }
                    words(&mut b, &[value.as_f64()?.round().clamp(-200., 200.) as i32]);
                }
            }
            words(&mut b, &[0; 5]);
            b"mixr"
        }
        "selective-color" => {
            let values = p["values"].as_array()?;
            if values.len() != 36 {
                return None;
            }
            words(
                &mut b,
                &[1, if p["relative"] == true { 0 } else { 1 }, 0, 0, 0, 0],
            );
            for v in values {
                words(&mut b, &[v.as_f64()?.round().clamp(-100., 100.) as i32]);
            }
            b"selc"
        }
        "gradient-map" => return Some((*b"grdm", gradient(p)?)),
        "invert" => b"nvrt",
        "posterize" => {
            words(&mut b, &[scaled(&p["levels"], 1., 8.)]);
            b"post"
        }
        "threshold" => {
            words(&mut b, &[scaled(&p["low"], 255., 0.5)]);
            b"thrs"
        }
        _ => return None,
    };
    Some((*key, b))
}
pub(crate) fn decode(key: &[u8], mut r: &[u8]) -> Option<Value> {
    let mut p = json!({});
    let kind = match key {
        b"curv" => {
            if read::<1>(&mut r)?[0] != 0 {
                return None;
            }
            let version = word(&mut r)?;
            let mask = match version {
                1 => long(&mut r)?,
                4 => (1u32.checked_shl(long(&mut r)?)?) - 1,
                _ => return None,
            };
            let mut channels = json!({});
            for (i, name) in CHANNELS.iter().enumerate() {
                if mask & (1 << i) == 0 {
                    continue;
                }
                let n = word(&mut r)?;
                if !(2..=17).contains(&n) {
                    return None;
                }
                let mut points = Vec::new();
                for _ in 0..n {
                    let y = word(&mut r)?;
                    let x = word(&mut r)?;
                    if x > 255 || y > 255 {
                        return None;
                    }
                    points.push([x as f64 / 255., y as f64 / 255.]);
                }
                if i == 0 || p["channel"].is_null() {
                    p = json!({"channel":name,"points":points});
                }
                channels[*name] = json!(points);
            }
            if mask == 0 {
                // Photoshop omits identity channels when re-saving a neutral Curves layer.
                p = json!({"channel":"value","points":[[0.0,0.0],[1.0,1.0]]});
            } else if p["channel"].is_null() {
                return None;
            }
            if channels.as_object()?.len() > 1 {
                p["channels"] = channels;
            }
            "curves"
        }
        b"levl" => {
            if word(&mut r)? != 2 {
                return None;
            }
            for name in CHANNELS {
                if name != "value" && r.is_empty() {
                    break;
                }
                let mut row = json!({});
                for k in LEVELS {
                    row[k] = json!(word(&mut r)?.min(255) as f64 / 255.);
                }
                let gamma = word(&mut r)?;
                if gamma != 100 {
                    row["gamma"] = json!(gamma.clamp(10, 1000) as f64 / 100.);
                }
                if name == "value" {
                    p = row;
                } else if row != json!({"inLow":0.0,"inHigh":1.0,"outLow":0.0,"outHigh":1.0}) {
                    p["levelChannels"][name] = row;
                }
            }
            "levels"
        }
        b"hue2" => {
            if word(&mut r)? != 2 {
                return None;
            }
            read::<8>(&mut r)?;
            for k in ["hue", "chroma", "lightness"] {
                p[k] = json!(signed(&mut r)?);
            }
            "hue-saturation"
        }
        b"blnc" => {
            for range in TONES {
                for k in AXES {
                    p["ranges"][range][k] = json!(signed(&mut r)? / 100.);
                }
            }
            p["preserveLuminosity"] = json!(read::<1>(&mut r)?[0] != 0);
            "color-balance"
        }
        b"brit" => {
            p["brightness"] = json!((signed(&mut r)? / 100.).clamp(-1., 1.));
            p["contrast"] = json!((1. + signed(&mut r)? / 100.).clamp(0., 2.));
            "brightness-contrast"
        }
        b"expA" => {
            if word(&mut r)? != 1 {
                return None;
            }
            for (k, limit) in [("exposure", 4.), ("blackLevel", 0.1)] {
                let v = f32::from_be_bytes(read(&mut r)?) as f64;
                if !v.is_finite() {
                    return None;
                }
                p[k] = json!(v.clamp(-limit, limit));
            }
            read::<4>(&mut r)?;
            "exposure"
        }
        b"blwh" | b"vibA" => {
            let (d, _) = psd_descriptor(r)?;
            if key == b"vibA" {
                let v = d.field("Strt").or_else(|| d.field("vibrance"))?.as_f64()?;
                p["scale"] = json!((1. + v / 100.).clamp(0., 2.));
                "vibrance"
            } else {
                for (k, tag) in [("red", "Rd  "), ("green", "Grn "), ("blue", "Bl  ")] {
                    p[k] = json!((d.field(tag)?.as_f64()? / 100.).clamp(-2., 2.));
                }
                "bw-mono"
            }
        }
        b"mixr" => {
            if word(&mut r)? != 1 {
                return None;
            }
            let mono = word(&mut r)? != 0;
            let mut values = Vec::with_capacity(12);
            for _ in 0..if mono { 1 } else { 3 } {
                for c in 0..5 {
                    let v = signed(&mut r)? as i32;
                    if c != 3 {
                        values.push(v.clamp(-200, 200));
                    }
                }
            }
            if mono {
                values = values.repeat(3);
            }
            p = json!({"values":values});
            "channel-mixer"
        }
        b"selc" => {
            if word(&mut r)? != 1 {
                return None;
            }
            let relative = word(&mut r)? == 0;
            read::<8>(&mut r)?;
            let mut values = Vec::with_capacity(36);
            for _ in 0..36 {
                values.push((signed(&mut r)? as i32).clamp(-100, 100));
            }
            p = json!({"values":values,"relative":relative});
            "selective-color"
        }
        b"grdm" => {
            p = read_gradient(r)?;
            "gradient-map"
        }
        b"nvrt" => "invert",
        b"post" => {
            p["levels"] = json!(word(&mut r)?.clamp(2, 64));
            "posterize"
        }
        b"thrs" => {
            p = json!({"low":word(&mut r)?.min(255) as f64/255.,"high":1.0});
            "threshold"
        }
        _ => return None,
    };
    Some(json!({"kind":kind,"properties":p}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn photoshop_omits_identity_curve_channels() {
        let value = decode(b"curv", b"\0\0\x01\0\0\0\0Crv \0\x04\0\0\0\0").unwrap();
        assert_eq!(
            value["properties"],
            json!({"channel":"value","points":[[0.0,0.0],[1.0,1.0]]})
        );
        assert!(decode(b"curv", b"\0\0\x01\0\0\0\x10").is_none());
    }

    #[test]
    fn adjustment_units_roundtrip() {
        for (kind, props) in [
            (
                "levels",
                json!({"inLow":0.2,"inHigh":0.8,"outLow":0.0,"outHigh":1.0}),
            ),
            (
                "hue-saturation",
                json!({"hue":-49.0,"chroma":31.0,"lightness":5.0}),
            ),
            (
                "gradient-map",
                json!({"startColor":"#223344","endColor":"#FEA729"}),
            ),
            (
                "channel-mixer",
                json!({"values":[123,5,-44,6,0,99,1,0,5,4,100,-2]}),
            ),
            (
                "selective-color",
                json!({"relative":false,"values":(-18..18).collect::<Vec<_>>()}),
            ),
            ("bw-mono", json!({"red":0.29,"green":0.61,"blue":0.1})),
            ("vibrance", json!({"scale":1.2})),
            (
                "curves",
                json!({"channel":"red","points":[[0.0,0.2],[0.8,1.0]]}),
            ),
        ] {
            let (key, data) = encode(kind, &props).unwrap();
            assert_eq!(
                decode(&key, &data).unwrap(),
                json!({"kind":kind,"properties":props})
            );
            assert!(decode(&key, &data[..1]).is_none());
        }
    }
}
