// SPDX-License-Identifier: GPL-3.0-or-later
//! Closed Bézier contours with union, subtraction and intersection.
use serde_json::{json, Value};

const COORD: [&str; 6] = [
    "handleInY",
    "handleInX",
    "y",
    "x",
    "handleOutY",
    "handleOutX",
];
const SCALE: f64 = 16777216.;

pub(super) fn encode(points: &Value, (w, h): (u32, u32), disabled: bool) -> Option<Vec<u8>> {
    let points = points.as_array()?;
    if !(3..=500).contains(&points.len()) {
        return None;
    }
    let mut data = Vec::new();
    data.extend(3u32.to_be_bytes());
    data.extend((if disabled { 4u32 } else { 0 }).to_be_bytes());
    for kind in [6u16, 8, 0] {
        let mut record = [0u8; 26];
        record[..2].copy_from_slice(&kind.to_be_bytes());
        if kind == 0 {
            record[2..4].copy_from_slice(&(points.len() as u16).to_be_bytes());
            record[4..6].copy_from_slice(&1u16.to_be_bytes());
        }
        data.extend(record);
    }
    for pt in points {
        data.extend(2u16.to_be_bytes());
        for (i, key) in COORD.iter().enumerate() {
            let v = (pt[*key].as_f64()? * SCALE / [h, w][i % 2] as f64).round();
            if !(i32::MIN as f64..=i32::MAX as f64).contains(&v) {
                return None;
            }
            data.extend((v as i32).to_be_bytes());
        }
    }
    Some(data)
}

pub(super) fn decode(data: &[u8], (w, h): (u32, u32)) -> Option<Value> {
    if data.len() < 8 || data.len() > 8 + (16 * 501 + 2) * 26 || data[..4] != 3u32.to_be_bytes() {
        return None;
    }
    let padding = (data.len() - 8) % 26;
    if padding > 3 || data[data.len() - padding..].iter().any(|b| *b != 0) {
        return None;
    }
    let flags = u32::from_be_bytes(data[4..8].try_into().ok()?);
    if flags & 1 != 0 {
        return None;
    }
    let mut points = Vec::new();
    let mut count = None;
    let mut contours = Vec::new();
    let mut operation = "add";
    for record in data[8..].chunks_exact(26) {
        let n = u16::from_be_bytes([record[2], record[3]]) as usize;
        match u16::from_be_bytes([record[0], record[1]]) {
            0 if (3..=500).contains(&n) => {
                if let Some(before) = count {
                    if before != points.len() || contours.len() >= 15 {
                        return None;
                    }
                    contours.push(json!({"op":operation,"points":std::mem::take(&mut points)}));
                }
                operation = match u16::from_be_bytes([record[4], record[5]]) {
                    0 if contours.is_empty() => "add",
                    1 => "add",
                    2 => "subtract",
                    3 => "intersect",
                    _ => return None,
                };
                count = Some(n);
            }
            1 | 2 if points.len() < count? => {
                let mut point = json!({});
                for (i, bytes) in record[2..].chunks_exact(4).enumerate() {
                    let value = i32::from_be_bytes(bytes.try_into().ok()?) as f64
                        * [h, w][i % 2] as f64
                        / SCALE;
                    if value.abs() > 100000. {
                        return None;
                    }
                    point[COORD[i]] = json!(value);
                }
                points.push(point);
            }
            6 | 7 => {}
            8 if n == 0 => {}
            _ => return None,
        }
    }
    if count? != points.len() {
        return None;
    }
    contours.push(json!({"op":operation,"points":points}));
    let mut first = contours.remove(0);
    if first["op"] != "add" {
        return None;
    }
    let mut result = json!({"points":first["points"].take(),"disabled":flags&4!=0});
    if !contours.is_empty() {
        result["parts"] = json!(contours);
    }
    Some(result)
}
