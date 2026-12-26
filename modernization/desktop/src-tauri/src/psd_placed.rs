// SPDX-License-Identifier: GPL-3.0-or-later
//! Photoshop placed-layer and linked-file records. All paths in a PSD are
//! advisory. Only inline liFD bytes are accepted as an editable source.
use crate::adobe_assets::psd_descriptor;

#[derive(Default)]
pub(crate) struct Descriptor(Vec<u8>);
impl Descriptor {
    pub fn bytes(&mut self, bytes: &[u8]) {
        self.0.extend_from_slice(bytes);
    }
    pub fn u32(&mut self, n: u32) {
        self.bytes(&n.to_be_bytes());
    }
    pub fn double(&mut self, n: f64) {
        self.bytes(&n.to_be_bytes());
    }
    pub fn key(&mut self, id: &str) {
        self.u32(if id.len() == 4 { 0 } else { id.len() as u32 });
        self.bytes(id.as_bytes());
    }
    pub fn unicode(&mut self, s: &str) {
        self.u32(s.encode_utf16().count() as u32 + 1);
        for c in s.encode_utf16().chain([0]) {
            self.bytes(&c.to_be_bytes());
        }
    }
    pub fn begin(&mut self, class: &str, n: u32) {
        self.unicode("");
        self.key(class);
        self.u32(n);
    }
    pub fn field(&mut self, name: &str, kind: &[u8; 4]) {
        self.key(name);
        self.bytes(kind);
    }
    pub fn enumeration(&mut self, name: &str, class: &str, value: &str) {
        self.field(name, b"enum");
        self.key(class);
        self.key(value);
    }
    pub fn warp(&mut self) {
        self.begin("warp", 5);
        self.enumeration("warpStyle", "warpStyle", "warpNone");
        for key in ["warpValue", "warpPerspective", "warpPerspectiveOther"] {
            self.field(key, b"doub");
            self.double(0.);
        }
        self.enumeration("warpRotate", "Ornt", "Hrzn");
    }
    pub fn finish(self) -> Vec<u8> {
        self.0
    }
}

pub(crate) fn placement(
    id: &str,
    instance: &str,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
    sw: u32,
    sh: u32,
    quad: Option<&serde_json::Value>,
    filters: Option<&[u8]>,
) -> Vec<([u8; 4], Vec<u8>)> {
    let (l, t, r, b) = (x as f64, y as f64, x as f64 + w as f64, y as f64 + h as f64);
    let mut corners = [l, t, r, t, r, b, l, b];
    if let Some(values) = quad.and_then(|q| q.as_array()).filter(|q| q.len() == 8) {
        for (i, v) in values.iter().enumerate() {
            if let Some(value) = v.as_f64().filter(|v| (0.0..=1.0).contains(v)) {
                corners[i] = if i % 2 == 0 {
                    l + value * w as f64
                } else {
                    t + value * h as f64
                };
            }
        }
    }
    let mut legacy = Descriptor::default();
    legacy.bytes(b"plcL");
    legacy.u32(3);
    legacy.bytes(&[id.len() as u8]);
    legacy.bytes(id.as_bytes());
    for value in [1, 1, 16, 2] {
        legacy.u32(value);
    }
    for point in corners {
        legacy.double(point);
    }
    legacy.u32(0);
    legacy.u32(16);
    legacy.warp();

    let mut obj = Descriptor::default();
    obj.bytes(b"soLD");
    obj.u32(4);
    obj.u32(16);
    obj.begin("null", if filters.is_some() { 15 } else { 14 });
    if let Some(data) = filters {
        obj.bytes(data);
    }
    obj.field("Idnt", b"TEXT");
    obj.unicode(id);
    obj.field("placed", b"TEXT");
    obj.unicode(instance);
    for (name, n) in [
        ("PgNm", 1),
        ("totalPages", 1),
        ("Annt", 16),
        ("Type", 2),
        ("frameCount", 0),
    ] {
        obj.field(name, b"long");
        obj.u32(n);
    }
    for name in ["frameStep", "duration"] {
        obj.field(name, b"Objc");
        obj.begin("null", 2);
        obj.field("numerator", b"long");
        obj.u32(0);
        obj.field("denominator", b"long");
        obj.u32(600);
    }
    for name in ["Trnf", "nonAffineTransform"] {
        obj.field(name, b"VlLs");
        obj.u32(8);
        for point in corners {
            obj.bytes(b"doub");
            obj.double(point);
        }
    }
    obj.field("warp", b"Objc");
    obj.warp();
    obj.field("Sz  ", b"Objc");
    obj.begin("Pnt ", 2);
    obj.field("Wdth", b"doub");
    obj.double(sw as f64);
    obj.field("Hght", b"doub");
    obj.double(sh as f64);
    obj.field("Rslt", b"UntF");
    obj.bytes(b"#Rsl");
    obj.double(72.0);
    vec![(*b"PlLd", legacy.finish()), (*b"SoLd", obj.finish())]
}

fn pascal(input: &mut &[u8]) -> Option<String> {
    let (n, rest) = input.split_first()?;
    let (id, tail) = rest.split_at_checked(*n as usize)?;
    if id.is_empty() || !id.iter().all(u8::is_ascii_graphic) {
        return None;
    }
    *input = tail;
    Some(std::str::from_utf8(id).ok()?.to_string())
}

pub(crate) fn corners(data: &[u8]) -> Option<[f64; 8]> {
    if data.len() > 2 * 1024 * 1024 {
        return None;
    }
    let (desc, _) = psd_descriptor(data.get(8..)?)?;
    let list = desc
        .field("nonAffineTransform")
        .or_else(|| desc.field("Trnf"))?
        .as_list()?;
    if list.len() != 8 {
        return None;
    }
    let mut result = [0.; 8];
    for (point, v) in result.iter_mut().zip(list) {
        *point = v.as_f64()?;
    }
    Some(result)
}

pub(crate) fn placement_id(key: &[u8], data: &[u8]) -> Option<String> {
    match key {
        b"PlLd" | b"plLd" if data.starts_with(b"plcL\0\0\0\x03") => pascal(&mut &data[8..]),
        b"SoLd" | b"SoLE" if data.starts_with(b"soLD") && data.len() <= 4 * 1024 * 1024 => {
            let (desc, _) = psd_descriptor(data.get(8..)?)?;
            Some(desc.field("Idnt")?.as_str()?.to_string())
        }
        _ => None,
    }
}

pub(crate) fn append_embedded(
    out: &mut Vec<u8>,
    id: &str,
    name: &str,
    data: &[u8],
) -> Result<(), String> {
    if id.is_empty() || id.len() > 255 || !id.is_ascii() {
        return Err("Invalid embedded source ID".into());
    }
    let mut rec = Descriptor::default();
    rec.bytes(b"liFD");
    rec.u32(2);
    rec.bytes(&[id.len() as u8]);
    rec.bytes(id.as_bytes());
    rec.unicode(&name.replace(['/', '\\', ':'], "_"));
    rec.bytes(if data.starts_with(b"8BPS") {
        b"8BPS"
    } else if data.starts_with(b"\x89PNG") {
        b"PNG "
    } else {
        b"JPEG"
    });
    rec.bytes(b"8BIM");
    rec.bytes(&(data.len() as u64).to_be_bytes());
    rec.bytes(&[0]);
    let header = rec.finish();
    out.extend_from_slice(&((header.len() + data.len()) as u64).to_be_bytes());
    out.extend_from_slice(&header);
    out.extend_from_slice(data);
    while out.len() % 4 != 0 {
        out.push(0);
    }
    Ok(())
}

fn unpack(mut record: &[u8]) -> Option<(String, &[u8])> {
    if !record.starts_with(b"liFD") {
        return None;
    }
    let version = u32::from_be_bytes(record.get(4..8)?.try_into().ok()?);
    // Photoshop 28 writes liFD v8 with the same payload prefix and extra trailing metadata.
    if !(1..=8).contains(&version) {
        return None;
    }
    record = &record[8..];
    let id = pascal(&mut record)?;
    let n = u32::from_be_bytes(record.get(..4)?.try_into().ok()?) as usize;
    record = record.get(12usize.checked_add(n.checked_mul(2)?)?..)?;
    let size = usize::try_from(u64::from_be_bytes(record.get(..8)?.try_into().ok()?)).ok()?;
    let descriptor = *record.get(8)?;
    record = &record[9..];
    if descriptor != 0 {
        let (_, len) = psd_descriptor(record)?;
        record = &record[len..];
    }
    Some((id, record.get(..size)?))
}

pub(crate) fn embedded_files(mut data: &[u8]) -> Vec<(String, &[u8])> {
    let mut files = Vec::new();
    for _ in 0..4096 {
        let Some(size) = data
            .get(..8)
            .and_then(|s| s.try_into().ok())
            .map(u64::from_be_bytes)
            .and_then(|n| usize::try_from(n).ok())
        else {
            break;
        };
        data = &data[8..];
        let Some(record) = data.get(..size) else {
            break;
        };
        if let Some(pair) = unpack(record) {
            files.push(pair);
        }
        let Some(tail) = data.get(((size + 3) & !3)..) else {
            break;
        };
        data = tail;
    }
    files
}

#[test]
fn psd_placed_layers_use_pascal_ids_and_bounded_embedded_records() {
    let id = "e3190ccf-7f85-4216-a4bd-eec8d82ec153";
    for (key, payload) in placement(id, "instance", 3, 7, 18, 24, 40, 30, None, None) {
        assert_eq!(placement_id(&key, &payload).as_deref(), Some(id));
    }
    let mut links = Vec::new();
    append_embedded(&mut links, id, "Test.psd", b"8BPS0123").unwrap();
    assert_eq!(&links[8..12], b"liFD");
    assert_eq!(
        embedded_files(&links),
        vec![(id.to_string(), &b"8BPS0123"[..])]
    );
    assert!(embedded_files(&links[..15]).is_empty());
    links[11] = b'E';
    assert!(embedded_files(&links).is_empty());
}
