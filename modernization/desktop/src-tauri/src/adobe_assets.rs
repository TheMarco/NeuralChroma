// SPDX-License-Identifier: GPL-3.0-or-later
// NeuralChroma v1.4.0 — Pure-Rust Adobe Ecosystem & Migration Parsers:
//   - Swatches: .aco (v1/v2 read+write), .ase (read+write), .gpl (read+write)
//   - Lightroom / Camera Raw Presets: .xmp (read+write mapped to Develop Studio)
//   - Shared Adobe Binary Action Descriptor (desc / Objc) engine
//   - Brushes: .abr v1/v2/v6+ (sampled tips + 8BIMdesc brush dynamics)
//   - Gradients: .grd (8BGR v5 descriptor + v3 legacy)
//   - Patterns: .pat (8BPT v1 virtual-memory-array tiles)
//   - Layer Styles: .asl (8BSL v2 -> NeuralChroma LayerStylesConfig)
//   - Actions: .atn (v16 -> NeuralChroma SavedAgentSkill compiler + honest report)

use crate::agent_server::{RecordedSkillStep, SavedAgentSkill};
use base64_inline::encode_b64;
use image::{ImageBuffer, Rgba};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;

const MAX_DESC_DEPTH: usize = 24;
const MAX_DESC_ITEMS: usize = 4096;
const MAX_ASSET_BYTES: usize = 128 * 1024 * 1024;
const MAX_PACKBITS_BYTES: usize = 32 * 1024 * 1024;
const MAX_DECODED_BYTES_PER_FILE: usize = 96 * 1024 * 1024;
const MAX_PATTERNS_IMPORT: usize = 512;
const MAX_BRUSHES_IMPORT: usize = 1024;

/// Strip Photoshop localization resource prefixes like `$$$/Presets/Gradients/Blue_01=Blue_01`.
pub(crate) fn clean_adobe_localized_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("$$$/") {
        if let Some((_, label)) = trimmed.split_once('=') {
            let cleaned = label.trim();
            if !cleaned.is_empty() {
                return cleaned.to_string();
            }
        }
    }
    trimmed.to_string()
}

fn finite_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

fn rgb_to_hue_deg(r: u8, g: u8, b: u8) -> f64 {
    let rf = r as f64 / 255.0;
    let gf = g as f64 / 255.0;
    let bf = b as f64 / 255.0;
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let delta = max - min;
    if delta < 1e-6 {
        return 0.0;
    }
    let h = if (max - rf).abs() < 1e-6 {
        60.0 * (((gf - bf) / delta) % 6.0)
    } else if (max - gf).abs() < 1e-6 {
        60.0 * (((bf - rf) / delta) + 2.0)
    } else {
        60.0 * (((rf - gf) / delta) + 4.0)
    };
    ((h % 360.0) + 360.0) % 360.0
}

pub(crate) fn unescape_xml_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let decoded: Option<char> = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

mod base64_inline {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    pub fn encode_b64(input: &[u8]) -> String {
        let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
        for chunk in input.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
            out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
        }
        out
    }
}

// ---------------------------------------------------------------------------
// Big-endian cursor + perceptual color helpers
// ---------------------------------------------------------------------------

struct BeReader<'a> {
    data: &'a [u8],
    pos: usize,
}

#[allow(dead_code)]
impl<'a> BeReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }
    fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }
    fn read_bytes(&mut self, n: usize) -> Option<&'a [u8]> {
        if self.pos.checked_add(n)? > self.data.len() {
            return None;
        }
        let s = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Some(s)
    }
    fn skip(&mut self, n: usize) -> Option<()> {
        self.read_bytes(n).map(|_| ())
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.read_bytes(1)?[0])
    }
    fn u16(&mut self) -> Option<u16> {
        let b = self.read_bytes(2)?;
        Some(u16::from_be_bytes([b[0], b[1]]))
    }
    fn i16(&mut self) -> Option<i16> {
        let b = self.read_bytes(2)?;
        Some(i16::from_be_bytes([b[0], b[1]]))
    }
    fn u32(&mut self) -> Option<u32> {
        let b = self.read_bytes(4)?;
        Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn i32(&mut self) -> Option<i32> {
        let b = self.read_bytes(4)?;
        Some(i32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn i64(&mut self) -> Option<i64> {
        let b = self.read_bytes(8)?;
        Some(i64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
    }
    fn f32(&mut self) -> Option<f32> {
        let b = self.read_bytes(4)?;
        Some(f32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }
    fn f64(&mut self) -> Option<f64> {
        let b = self.read_bytes(8)?;
        Some(f64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]))
    }
    fn fourcc(&mut self) -> Option<String> {
        let b = self.read_bytes(4)?;
        Some(String::from_utf8_lossy(b).into_owned())
    }
    /// Adobe Unicode string: u32 code-unit count (often including trailing NUL) + UTF-16BE units.
    fn unicode_string(&mut self) -> Option<String> {
        let len = self.u32()? as usize;
        if len > 65536 {
            return None;
        }
        let raw = self.read_bytes(len.checked_mul(2)?)?;
        let units: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .take_while(|&u| u != 0)
            .collect();
        Some(String::from_utf16_lossy(&units).trim().to_string())
    }
    /// Adobe Descriptor key/classID: u32 len; if len == 0 then 4-byte OSType, else `len` ASCII bytes.
    fn key_string(&mut self) -> Option<String> {
        let len = self.u32()? as usize;
        let actual = if len == 0 { 4 } else { len };
        if actual > 4096 {
            return None;
        }
        let b = self.read_bytes(actual)?;
        Some(String::from_utf8_lossy(b).into_owned())
    }
    /// Adobe Pascal string: 1-byte length + bytes (optionally padded).
    fn pascal_string(&mut self) -> Option<String> {
        let len = self.u8()? as usize;
        let b = self.read_bytes(len)?;
        Some(String::from_utf8_lossy(b).trim().to_string())
    }
}

pub fn rgb_to_hex(r: u8, g: u8, b: u8) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

pub fn hex_to_rgb(hex: &str) -> [u8; 3] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 3 {
        let bytes: Vec<u8> = clean
            .chars()
            .filter_map(|c| c.to_digit(16).map(|d| (d as u8) * 17))
            .collect();
        if bytes.len() == 3 {
            return [bytes[0], bytes[1], bytes[2]];
        }
    }
    if clean.len() >= 6 {
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(0);
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(0);
        return [r, g, b];
    }
    [0, 0, 0]
}

fn hsb_to_rgb(h_deg: f64, s: f64, v: f64) -> [u8; 3] {
    let h = ((h_deg % 360.0) + 360.0) % 360.0;
    let s = s.clamp(0.0, 1.0);
    let v = v.clamp(0.0, 1.0);
    let c = v * s;
    let x = c * (1.0 - (((h / 60.0) % 2.0) - 1.0).abs());
    let m = v - c;
    let (r1, g1, b1) = match (h / 60.0) as i32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    [
        ((r1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((g1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
        ((b1 + m) * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

fn cmyk_to_rgb(c: f64, m: f64, y: f64, k: f64) -> [u8; 3] {
    let c = c.clamp(0.0, 1.0);
    let m = m.clamp(0.0, 1.0);
    let y = y.clamp(0.0, 1.0);
    let k = k.clamp(0.0, 1.0);
    let r = (1.0 - c) * (1.0 - k);
    let g = (1.0 - m) * (1.0 - k);
    let b = (1.0 - y) * (1.0 - k);
    [
        (r * 255.0).round().clamp(0.0, 255.0) as u8,
        (g * 255.0).round().clamp(0.0, 255.0) as u8,
        (b * 255.0).round().clamp(0.0, 255.0) as u8,
    ]
}

fn lab_to_rgb(l: f64, a: f64, b: f64) -> [u8; 3] {
    let fy = (l + 16.0) / 116.0;
    let fx = a / 500.0 + fy;
    let fz = fy - b / 200.0;
    let inv = |t: f64| {
        if t > 6.0 / 29.0 {
            t * t * t
        } else {
            3.0 * (6.0 / 29.0) * (6.0 / 29.0) * (t - 4.0 / 29.0)
        }
    };
    // D65 reference white
    let x = 0.95047 * inv(fx);
    let y = 1.00000 * inv(fy);
    let z = 1.08883 * inv(fz);
    let rl = 3.2406 * x - 1.5372 * y - 0.4986 * z;
    let gl = -0.9689 * x + 1.8758 * y + 0.0415 * z;
    let bl = 0.0557 * x - 0.2040 * y + 1.0570 * z;
    let srgb = |u: f64| {
        let u = u.clamp(0.0, 1.0);
        let g = if u <= 0.0031308 {
            12.92 * u
        } else {
            1.055 * u.powf(1.0 / 2.4) - 0.055
        };
        (g * 255.0).round().clamp(0.0, 255.0) as u8
    };
    [srgb(rl), srgb(gl), srgb(bl)]
}

fn rgba_to_png_data_url(w: u32, h: u32, rgba: &[u8]) -> Result<String, String> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
        ImageBuffer::from_raw(w, h, rgba.to_vec()).ok_or("Invalid RGBA dimensions")?;
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png)
        .map_err(|e| format!("PNG encode failed: {e}"))?;
    Ok(format!("data:image/png;base64,{}", encode_b64(&buf.into_inner())))
}

fn decode_packbits_scanlines(data: &[u8], rows: usize, row_bytes: usize) -> Option<Vec<u8>> {
    if rows == 0 || row_bytes == 0 || rows > 8192 || row_bytes > 16384 {
        return None;
    }
    let total_out = rows.checked_mul(row_bytes)?;
    if total_out > MAX_PACKBITS_BYTES {
        return None;
    }
    let header_bytes = rows.checked_mul(2)?;
    if data.len() < header_bytes {
        return None;
    }
    let mut r = BeReader::new(data);
    let mut row_lens = Vec::new();
    row_lens.try_reserve_exact(rows).ok()?;
    for _ in 0..rows {
        row_lens.push(r.u16()? as usize);
    }
    let mut out = Vec::new();
    out.try_reserve_exact(total_out).ok()?;
    let mut row = Vec::new();
    row.try_reserve_exact(row_bytes).ok()?;
    for rlen in row_lens {
        let slice = r.read_bytes(rlen)?;
        row.clear();
        let mut i = 0;
        while i < slice.len() && row.len() < row_bytes {
            let n = slice[i] as i8;
            i += 1;
            if n >= 0 {
                let cnt = (n as usize) + 1;
                let end = (i + cnt).min(slice.len());
                let take = (end - i).min(row_bytes - row.len());
                row.extend_from_slice(&slice[i..i + take]);
                i = end;
            } else if n != -128 {
                let cnt = ((-n) as usize) + 1;
                if i < slice.len() {
                    let v = slice[i];
                    i += 1;
                    row.resize((row.len() + cnt).min(row_bytes), v);
                }
            }
        }
        row.resize(row_bytes, 0);
        out.extend_from_slice(&row);
    }
    Some(out)
}

// ===========================================================================
// 1. SWATCHES: .aco (Adobe Color Swatch), .ase (Adobe Swatch Exchange), .gpl
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSwatch {
    pub name: String,
    pub hex: String,
    pub group: Option<String>,
    pub space: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSwatchPalette {
    pub name: String,
    pub format: String,
    pub swatches: Vec<ImportedSwatch>,
}

fn decode_aco_color(space: u16, w: u16, x: u16, y: u16, z: u16) -> ([u8; 3], &'static str) {
    match space {
        0 => (
            [(w >> 8) as u8, (x >> 8) as u8, (y >> 8) as u8],
            "RGB",
        ),
        1 => (
            hsb_to_rgb(
                (w as f64 / 65535.0) * 360.0,
                x as f64 / 65535.0,
                y as f64 / 65535.0,
            ),
            "HSB",
        ),
        2 => (
            cmyk_to_rgb(
                1.0 - w as f64 / 65535.0,
                1.0 - x as f64 / 65535.0,
                1.0 - y as f64 / 65535.0,
                1.0 - z as f64 / 65535.0,
            ),
            "CMYK",
        ),
        7 => (
            lab_to_rgb(
                w as f64 / 100.0,
                (x as i16) as f64 / 100.0,
                (y as i16) as f64 / 100.0,
            ),
            "LAB",
        ),
        8 => {
            let g = (255.0 * (1.0 - (w as f64 / 10000.0).clamp(0.0, 1.0))).round() as u8;
            ([g, g, g], "GRAY")
        }
        _ => ([(w >> 8) as u8, (x >> 8) as u8, (y >> 8) as u8], "RGB"),
    }
}

pub fn parse_aco_bytes(data: &[u8], fallback_name: &str) -> Result<ImportedSwatchPalette, String> {
    let mut r = BeReader::new(data);
    let mut v1_swatches = Vec::new();
    let mut v2_swatches = Vec::new();

    let mut sections = 0usize;
    while r.remaining() >= 4 && sections < 16 {
        sections += 1;
        let ver = match r.u16() {
            Some(v) => v,
            None => break,
        };
        let count = match r.u16() {
            Some(c) => (c as usize).min(4096),
            None => break,
        };
        if ver == 1 {
            for idx in 0..count {
                let (Some(sp), Some(w), Some(x), Some(y), Some(z)) =
                    (r.u16(), r.u16(), r.u16(), r.u16(), r.u16())
                else {
                    break;
                };
                let (rgb, sp_name) = decode_aco_color(sp, w, x, y, z);
                v1_swatches.push(ImportedSwatch {
                    name: format!("Swatch {}", idx + 1),
                    hex: rgb_to_hex(rgb[0], rgb[1], rgb[2]),
                    group: None,
                    space: sp_name.into(),
                });
            }
        } else if ver == 2 {
            for idx in 0..count {
                let (Some(sp), Some(w), Some(x), Some(y), Some(z)) =
                    (r.u16(), r.u16(), r.u16(), r.u16(), r.u16())
                else {
                    break;
                };
                let name = r
                    .unicode_string()
                    .map(|s| clean_adobe_localized_name(&s))
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Swatch {}", idx + 1));
                let (rgb, sp_name) = decode_aco_color(sp, w, x, y, z);
                v2_swatches.push(ImportedSwatch {
                    name,
                    hex: rgb_to_hex(rgb[0], rgb[1], rgb[2]),
                    group: None,
                    space: sp_name.into(),
                });
            }
        } else {
            break;
        }
    }

    let swatches = if !v2_swatches.is_empty() {
        v2_swatches
    } else {
        v1_swatches
    };
    if swatches.is_empty() {
        return Err("No readable swatches found in .aco file".into());
    }
    Ok(ImportedSwatchPalette {
        name: fallback_name.to_string(),
        format: "aco".into(),
        swatches,
    })
}

pub fn encode_aco_bytes(swatches: &[ImportedSwatch]) -> Vec<u8> {
    let count = swatches.len().min(u16::MAX as usize);
    let mut out = Vec::new();
    // Write v1 section first for backward compatibility
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&(count as u16).to_be_bytes());
    for sw in &swatches[..count] {
        let [r, g, b] = hex_to_rgb(&sw.hex);
        out.extend_from_slice(&0u16.to_be_bytes()); // RGB
        out.extend_from_slice(&((r as u16) * 257).to_be_bytes());
        out.extend_from_slice(&((g as u16) * 257).to_be_bytes());
        out.extend_from_slice(&((b as u16) * 257).to_be_bytes());
        out.extend_from_slice(&0u16.to_be_bytes());
    }
    // Write v2 section with UTF-16BE names
    out.extend_from_slice(&2u16.to_be_bytes());
    out.extend_from_slice(&(count as u16).to_be_bytes());
    for sw in &swatches[..count] {
        let [r, g, b] = hex_to_rgb(&sw.hex);
        out.extend_from_slice(&0u16.to_be_bytes());
        out.extend_from_slice(&((r as u16) * 257).to_be_bytes());
        out.extend_from_slice(&((g as u16) * 257).to_be_bytes());
        out.extend_from_slice(&((b as u16) * 257).to_be_bytes());
        out.extend_from_slice(&0u16.to_be_bytes());
        let utf16: Vec<u16> = sw.name.encode_utf16().chain(std::iter::once(0u16)).collect();
        out.extend_from_slice(&(utf16.len() as u32).to_be_bytes());
        for u in utf16 {
            out.extend_from_slice(&u.to_be_bytes());
        }
    }
    out
}

pub fn parse_ase_bytes(data: &[u8], fallback_name: &str) -> Result<ImportedSwatchPalette, String> {
    let mut r = BeReader::new(data);
    let magic = r.read_bytes(4).ok_or("Invalid .ase file (too short)")?;
    if magic != b"ASEF" {
        return Err("Invalid .ase signature (expected ASEF)".into());
    }
    let _maj = r.u16().ok_or("Missing ASE major version")?;
    let _min = r.u16().ok_or("Missing ASE minor version")?;
    let blocks = (r.u32().ok_or("Missing ASE block count")? as usize).min(8192);

    let mut swatches = Vec::new();
    let mut current_group: Option<String> = None;

    for _ in 0..blocks {
        let Some(btype) = r.u16() else { break };
        let Some(blen) = r.u32() else { break };
        let Some(block_data) = r.read_bytes(blen as usize) else {
            break;
        };
        let mut br = BeReader::new(block_data);
        match btype {
            0xC001 => {
                // Group start
                if let Some(nlen) = br.u16() {
                    if let Some(raw) = br.read_bytes((nlen as usize).saturating_mul(2)) {
                        let u: Vec<u16> = raw
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .take_while(|&v| v != 0)
                            .collect();
                        let g = clean_adobe_localized_name(&String::from_utf16_lossy(&u));
                        current_group = if g.is_empty() { None } else { Some(g) };
                    }
                }
            }
            0xC002 => {
                current_group = None;
            }
            0x0001 => {
                // Color entry
                let nlen = match br.u16() {
                    Some(v) => v as usize,
                    None => continue,
                };
                let name = br
                    .read_bytes(nlen.saturating_mul(2))
                    .map(|raw| {
                        let u: Vec<u16> = raw
                            .chunks_exact(2)
                            .map(|c| u16::from_be_bytes([c[0], c[1]]))
                            .take_while(|&v| v != 0)
                            .collect();
                        clean_adobe_localized_name(&String::from_utf16_lossy(&u))
                    })
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("Color {}", swatches.len() + 1));
                let model = match br.fourcc() {
                    Some(m) => m,
                    None => continue,
                };
                let (rgb, sp) = match model.as_str() {
                    "RGB " => {
                        let (Some(rv), Some(gv), Some(bv)) = (br.f32(), br.f32(), br.f32()) else {
                            continue;
                        };
                        (
                            [
                                (rv.clamp(0.0, 1.0) * 255.0).round() as u8,
                                (gv.clamp(0.0, 1.0) * 255.0).round() as u8,
                                (bv.clamp(0.0, 1.0) * 255.0).round() as u8,
                            ],
                            "RGB",
                        )
                    }
                    "CMYK" => {
                        let (Some(c), Some(m), Some(y), Some(k)) =
                            (br.f32(), br.f32(), br.f32(), br.f32())
                        else {
                            continue;
                        };
                        (cmyk_to_rgb(c as f64, m as f64, y as f64, k as f64), "CMYK")
                    }
                    "LAB " => {
                        let (Some(l), Some(a), Some(b)) = (br.f32(), br.f32(), br.f32()) else {
                            continue;
                        };
                        // Adobe ASE stores L in 0..1 (multiply by 100 for CIE L*)
                        let l_star = if l <= 1.01 { l as f64 * 100.0 } else { l as f64 };
                        (lab_to_rgb(l_star, a as f64, b as f64), "LAB")
                    }
                    "GRAY" => {
                        let Some(g) = br.f32() else { continue };
                        let v = (g.clamp(0.0, 1.0) * 255.0).round() as u8;
                        ([v, v, v], "GRAY")
                    }
                    _ => continue,
                };
                swatches.push(ImportedSwatch {
                    name,
                    hex: rgb_to_hex(rgb[0], rgb[1], rgb[2]),
                    group: current_group.clone(),
                    space: sp.into(),
                });
            }
            _ => {}
        }
    }

    if swatches.is_empty() {
        return Err("No readable color entries found in .ase file".into());
    }
    Ok(ImportedSwatchPalette {
        name: fallback_name.to_string(),
        format: "ase".into(),
        swatches,
    })
}

pub fn encode_ase_bytes(palette_name: &str, swatches: &[ImportedSwatch]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"ASEF");
    out.extend_from_slice(&1u16.to_be_bytes());
    out.extend_from_slice(&0u16.to_be_bytes());
    // Group start + N colors + group end
    let total_blocks = (swatches.len() + 2) as u32;
    out.extend_from_slice(&total_blocks.to_be_bytes());

    let push_utf16_u16 = |buf: &mut Vec<u8>, s: &str| {
        let u: Vec<u16> = s.encode_utf16().chain(std::iter::once(0u16)).collect();
        buf.extend_from_slice(&(u.len() as u16).to_be_bytes());
        for ch in u {
            buf.extend_from_slice(&ch.to_be_bytes());
        }
    };

    // Group start
    let mut gstart = Vec::new();
    push_utf16_u16(&mut gstart, palette_name);
    out.extend_from_slice(&0xC001u16.to_be_bytes());
    out.extend_from_slice(&(gstart.len() as u32).to_be_bytes());
    out.extend_from_slice(&gstart);

    // Colors
    for sw in swatches {
        let mut blk = Vec::new();
        push_utf16_u16(&mut blk, &sw.name);
        let [r, g, b] = hex_to_rgb(&sw.hex);
        blk.extend_from_slice(b"RGB ");
        blk.extend_from_slice(&(r as f32 / 255.0).to_be_bytes());
        blk.extend_from_slice(&(g as f32 / 255.0).to_be_bytes());
        blk.extend_from_slice(&(b as f32 / 255.0).to_be_bytes());
        blk.extend_from_slice(&0u16.to_be_bytes()); // Global color type
        out.extend_from_slice(&0x0001u16.to_be_bytes());
        out.extend_from_slice(&(blk.len() as u32).to_be_bytes());
        out.extend_from_slice(&blk);
    }

    // Group end
    out.extend_from_slice(&0xC002u16.to_be_bytes());
    out.extend_from_slice(&0u32.to_be_bytes());
    out
}

pub fn parse_gpl_text(text: &str, fallback_name: &str) -> Result<ImportedSwatchPalette, String> {
    let mut name = fallback_name.to_string();
    let mut swatches = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("GIMP Palette") || trimmed.starts_with("Columns:") {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Name:") {
            let n = rest.trim();
            if !n.is_empty() {
                name = n.to_string();
            }
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let (Some(rs), Some(gs), Some(bs)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let (Ok(r), Ok(g), Ok(b)) = (rs.parse::<u8>(), gs.parse::<u8>(), bs.parse::<u8>()) else {
            continue;
        };
        let sw_name: String = parts.collect::<Vec<_>>().join(" ");
        swatches.push(ImportedSwatch {
            name: if sw_name.is_empty() {
                rgb_to_hex(r, g, b)
            } else {
                sw_name
            },
            hex: rgb_to_hex(r, g, b),
            group: None,
            space: "RGB".into(),
        });
    }
    if swatches.is_empty() {
        return Err("No readable RGB entries found in .gpl palette".into());
    }
    Ok(ImportedSwatchPalette {
        name,
        format: "gpl".into(),
        swatches,
    })
}

pub fn encode_gpl_text(name: &str, swatches: &[ImportedSwatch]) -> String {
    let mut out = format!("GIMP Palette\nName: {name}\nColumns: 8\n#\n");
    for sw in swatches {
        let [r, g, b] = hex_to_rgb(&sw.hex);
        out.push_str(&format!("{r:3} {g:3} {b:3}\t{}\n", sw.name));
    }
    out
}

pub fn import_swatches_from_path(path: &Path) -> Result<ImportedSwatchPalette, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot access swatch file: {e}"))?;
    if meta.len() as usize > MAX_ASSET_BYTES {
        return Err("Swatch file exceeds size limit".into());
    }
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Palette");
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let data = std::fs::read(path).map_err(|e| format!("Failed reading swatch file: {e}"))?;
    match ext.as_str() {
        "aco" => parse_aco_bytes(&data, stem),
        "ase" => parse_ase_bytes(&data, stem),
        "gpl" => parse_gpl_text(&String::from_utf8_lossy(&data), stem),
        _ => {
            if data.starts_with(b"ASEF") {
                parse_ase_bytes(&data, stem)
            } else if data.starts_with(b"GIMP Palette") {
                parse_gpl_text(&String::from_utf8_lossy(&data), stem)
            } else {
                parse_aco_bytes(&data, stem)
            }
        }
    }
}

// ===========================================================================
// 2. LIGHTROOM / CAMERA RAW PRESETS (.xmp)
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct XmpHslBand {
    pub h: f64,
    pub s: f64,
    pub l: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedXmpPreset {
    pub name: String,
    pub source_path: Option<String>,
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub whites: f64,
    pub blacks: f64,
    pub clarity: f64,
    pub dehaze: f64,
    pub vibrance: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
    pub hsl: HashMap<String, XmpHslBand>,
    pub split_shadow_hex: String,
    pub split_high_hex: String,
    pub split_strength: f64,
    pub tone_curve: Vec<[f64; 2]>,
    pub matched_fields: usize,
}

fn find_xmp_value(xml: &str, key: &str) -> Option<String> {
    // 1. Attribute form: crs:Exposure2012="+0.50" or '0.50'
    for quote in ['"', '\''] {
        let needle = format!("{key}={quote}");
        if let Some(pos) = xml.find(&needle) {
            let rest = &xml[pos + needle.len()..];
            if let Some(end) = rest.find(quote) {
                return Some(unescape_xml_entities(rest[..end].trim()));
            }
        }
    }
    // 2. Element form: <crs:Exposure2012>+0.50</crs:Exposure2012>
    let open = format!("<{key}>");
    let close = format!("</{key}>");
    if let Some(start) = xml.find(&open) {
        let rest = &xml[start + open.len()..];
        if let Some(end) = rest.find(&close) {
            return Some(unescape_xml_entities(rest[..end].trim()));
        }
    }
    None
}

fn find_xmp_f64(xml: &str, keys: &[&str], matched: &mut usize) -> Option<f64> {
    for k in keys {
        if let Some(s) = find_xmp_value(xml, k) {
            if let Ok(v) = s.trim_start_matches('+').parse::<f64>() {
                if v.is_finite() {
                    *matched += 1;
                    return Some(v);
                }
            }
        }
    }
    None
}

fn extract_xmp_seq_items(xml: &str, tag: &str) -> Vec<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let Some(start) = xml.find(&open) else {
        return Vec::new();
    };
    let rest = &xml[start + open.len()..];
    let Some(end) = rest.find(&close) else {
        return Vec::new();
    };
    let block = &rest[..end];
    let mut items = Vec::new();
    let mut cur = block;
    while let Some(li_pos) = cur.find("<rdf:li") {
        let after = &cur[li_pos + 7..];
        let Some(gt) = after.find('>') else { break };
        let body = &after[gt + 1..];
        let Some(end_li) = body.find("</rdf:li>") else { break };
        items.push(unescape_xml_entities(body[..end_li].trim()));
        cur = &body[end_li + 9..];
    }
    items
}

pub fn parse_xmp_text(xml: &str, fallback_name: &str) -> Result<ImportedXmpPreset, String> {
    let mut matched = 0usize;
    let name = extract_xmp_seq_items(xml, "crs:Name")
        .into_iter()
        .find(|s| !s.is_empty())
        .or_else(|| find_xmp_value(xml, "crs:LookName"))
        .or_else(|| find_xmp_value(xml, "dc:title"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_name.to_string());

    let exposure = find_xmp_f64(xml, &["crs:Exposure2012", "crs:Exposure"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-5.0, 5.0);
    let contrast = find_xmp_f64(xml, &["crs:Contrast2012", "crs:Contrast"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let highlights = find_xmp_f64(xml, &["crs:Highlights2012"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let shadows = find_xmp_f64(xml, &["crs:Shadows2012"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let whites = find_xmp_f64(xml, &["crs:Whites2012"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let blacks = find_xmp_f64(xml, &["crs:Blacks2012"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let clarity = find_xmp_f64(xml, &["crs:Clarity2012", "crs:Clarity"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let dehaze = find_xmp_f64(xml, &["crs:Dehaze"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let vibrance = find_xmp_f64(xml, &["crs:Vibrance"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);
    let saturation = find_xmp_f64(xml, &["crs:Saturation"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);

    let temperature = if let Some(inc) =
        find_xmp_f64(xml, &["crs:IncrementalTemperature"], &mut matched)
    {
        inc.clamp(-100.0, 100.0)
    } else if let Some(kelvin) = find_xmp_f64(xml, &["crs:Temperature"], &mut matched) {
        if kelvin > 500.0 {
            ((kelvin - 5500.0) / 45.0).clamp(-100.0, 100.0)
        } else {
            kelvin.clamp(-100.0, 100.0)
        }
    } else {
        0.0
    };
    let tint = find_xmp_f64(xml, &["crs:IncrementalTint", "crs:Tint"], &mut matched)
        .unwrap_or(0.0)
        .clamp(-100.0, 100.0);

    let mut hsl = HashMap::new();
    for (band, suffix) in [
        ("red", "Red"),
        ("orange", "Orange"),
        ("yellow", "Yellow"),
        ("green", "Green"),
        ("aqua", "Aqua"),
        ("blue", "Blue"),
        ("purple", "Purple"),
        ("magenta", "Magenta"),
    ] {
        let hk = format!("crs:HueAdjustment{suffix}");
        let sk = format!("crs:SaturationAdjustment{suffix}");
        let lk = format!("crs:LuminanceAdjustment{suffix}");
        let h = find_xmp_f64(xml, &[hk.as_str()], &mut matched).unwrap_or(0.0);
        let s = find_xmp_f64(xml, &[sk.as_str()], &mut matched).unwrap_or(0.0);
        let l = find_xmp_f64(xml, &[lk.as_str()], &mut matched).unwrap_or(0.0);
        hsl.insert(
            band.to_string(),
            XmpHslBand {
                h: h.clamp(-100.0, 100.0),
                s: s.clamp(-100.0, 100.0),
                l: l.clamp(-100.0, 100.0),
            },
        );
    }

    let sh_hue = find_xmp_f64(xml, &["crs:SplitToningShadowHue", "crs:ColorGradeShadowHue"], &mut matched).unwrap_or(220.0);
    let sh_sat = find_xmp_f64(xml, &["crs:SplitToningShadowSaturation", "crs:ColorGradeShadowSat"], &mut matched).unwrap_or(0.0);
    let hi_hue = find_xmp_f64(xml, &["crs:SplitToningHighlightHue", "crs:ColorGradeHighlightHue"], &mut matched).unwrap_or(38.0);
    let hi_sat = find_xmp_f64(xml, &["crs:SplitToningHighlightSaturation", "crs:ColorGradeHighlightSat"], &mut matched).unwrap_or(0.0);

    let sh_rgb = hsb_to_rgb(sh_hue, (sh_sat / 100.0).max(0.45).clamp(0.0, 1.0), 0.72);
    let hi_rgb = hsb_to_rgb(hi_hue, (hi_sat / 100.0).max(0.45).clamp(0.0, 1.0), 0.96);
    let split_strength = ((sh_sat.max(hi_sat)) / 100.0).clamp(0.0, 1.0);

    let mut tone_curve = Vec::new();
    for pair_str in extract_xmp_seq_items(xml, "crs:ToneCurvePV2012") {
        let mut parts = pair_str.split(',');
        if let (Some(xs), Some(ys)) = (parts.next(), parts.next()) {
            if let (Ok(x), Ok(y)) = (xs.trim().parse::<f64>(), ys.trim().parse::<f64>()) {
                tone_curve.push([(x / 255.0).clamp(0.0, 1.0), (y / 255.0).clamp(0.0, 1.0)]);
            }
        }
    }
    if !tone_curve.is_empty() {
        matched += 1;
    }

    if matched == 0 && !xml.contains("crs:") && !xml.contains("xmpmeta") {
        return Err("File does not appear to be an Adobe Lightroom / Camera Raw .xmp preset".into());
    }

    Ok(ImportedXmpPreset {
        name,
        source_path: None,
        exposure,
        contrast,
        highlights,
        shadows,
        whites,
        blacks,
        clarity,
        dehaze,
        vibrance,
        saturation,
        temperature,
        tint,
        hsl,
        split_shadow_hex: rgb_to_hex(sh_rgb[0], sh_rgb[1], sh_rgb[2]),
        split_high_hex: rgb_to_hex(hi_rgb[0], hi_rgb[1], hi_rgb[2]),
        split_strength,
        tone_curve,
        matched_fields: matched,
    })
}

pub fn encode_xmp_preset(p: &ImportedXmpPreset) -> String {
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let mut attrs = String::new();
    attrs.push_str(&format!(
        "   crs:PresetType=\"Normal\"\n   crs:Version=\"16.0\"\n   crs:ProcessVersion=\"15.4\"\n   crs:Exposure2012=\"{:+.2}\"\n   crs:Contrast2012=\"{:.0}\"\n   crs:Highlights2012=\"{:.0}\"\n   crs:Shadows2012=\"{:.0}\"\n   crs:Whites2012=\"{:.0}\"\n   crs:Blacks2012=\"{:.0}\"\n   crs:Clarity2012=\"{:.0}\"\n   crs:Dehaze=\"{:.0}\"\n   crs:Vibrance=\"{:.0}\"\n   crs:Saturation=\"{:.0}\"\n   crs:IncrementalTemperature=\"{:.0}\"\n   crs:IncrementalTint=\"{:.0}\"\n",
        p.exposure, p.contrast, p.highlights, p.shadows, p.whites, p.blacks, p.clarity, p.dehaze, p.vibrance, p.saturation, p.temperature, p.tint
    ));
    for (band, suffix) in [
        ("red", "Red"),
        ("orange", "Orange"),
        ("yellow", "Yellow"),
        ("green", "Green"),
        ("aqua", "Aqua"),
        ("blue", "Blue"),
        ("purple", "Purple"),
        ("magenta", "Magenta"),
    ] {
        let b = p.hsl.get(band).cloned().unwrap_or_default();
        attrs.push_str(&format!(
            "   crs:HueAdjustment{suffix}=\"{:.0}\"\n   crs:SaturationAdjustment{suffix}=\"{:.0}\"\n   crs:LuminanceAdjustment{suffix}=\"{:.0}\"\n",
            b.h, b.s, b.l
        ));
    }
    let split_sat = (p.split_strength * 100.0).round().clamp(0.0, 100.0);
    let [sr, sg, sb] = hex_to_rgb(&p.split_shadow_hex);
    let [hr, hg, hb] = hex_to_rgb(&p.split_high_hex);
    let sh_hue = rgb_to_hue_deg(sr, sg, sb).round();
    let hi_hue = rgb_to_hue_deg(hr, hg, hb).round();
    attrs.push_str(&format!(
        "   crs:SplitToningShadowHue=\"{sh_hue:.0}\"\n   crs:SplitToningShadowSaturation=\"{split_sat:.0}\"\n   crs:SplitToningHighlightHue=\"{hi_hue:.0}\"\n   crs:SplitToningHighlightSaturation=\"{split_sat:.0}\"\n"
    ));

    let mut curve_xml = String::new();
    if p.tone_curve.len() >= 2 {
        curve_xml.push_str("   <crs:ToneCurvePV2012><rdf:Seq>\n");
        for [x, y] in &p.tone_curve {
            curve_xml.push_str(&format!(
                "    <rdf:li>{}, {}</rdf:li>\n",
                (x * 255.0).round().clamp(0.0, 255.0) as i32,
                (y * 255.0).round().clamp(0.0, 255.0) as i32
            ));
        }
        curve_xml.push_str("   </rdf:Seq></crs:ToneCurvePV2012>\n");
    }

    format!(
        "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"NeuralChroma 1.4.0\">\n <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  <rdf:Description rdf:about=\"\"\n    xmlns:crs=\"http://ns.adobe.com/camera-raw-settings/1.0/\"\n{attrs}>\n   <crs:Name><rdf:Alt><rdf:li xml:lang=\"x-default\">{}</rdf:li></rdf:Alt></crs:Name>\n{curve_xml}  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n",
        esc(&p.name)
    )
}

pub fn import_xmp_presets_from_path(path: &Path) -> Result<Vec<ImportedXmpPreset>, String> {
    if path.is_dir() {
        let mut out = Vec::new();
        let rd = std::fs::read_dir(path).map_err(|e| format!("Cannot read preset folder: {e}"))?;
        for ent in rd.filter_map(Result::ok) {
            let p = ent.path();
            if p.is_file()
                && p.extension()
                    .and_then(|s| s.to_str())
                    .map(|e| e.eq_ignore_ascii_case("xmp"))
                    .unwrap_or(false)
            {
                if let Ok(text) = std::fs::read_to_string(&p) {
                    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Preset");
                    if let Ok(mut pr) = parse_xmp_text(&text, stem) {
                        pr.source_path = Some(p.to_string_lossy().to_string());
                        out.push(pr);
                    }
                }
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        if out.is_empty() {
            return Err("No valid Lightroom / Camera Raw .xmp presets found in folder".into());
        }
        return Ok(out);
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("Failed reading .xmp file: {e}"))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Preset");
    let mut pr = parse_xmp_text(&text, stem)?;
    pr.source_path = Some(path.to_string_lossy().to_string());
    Ok(vec![pr])
}

// ===========================================================================
// 3. SHARED ADOBE BINARY ACTION DESCRIPTOR (desc / Objc) ENGINE
// ===========================================================================

#[derive(Debug, Clone)]
#[allow(dead_code)]
pub enum AdbValue {
    Objc {
        class_name: String,
        class_id: String,
        fields: HashMap<String, AdbValue>,
    },
    List(Vec<AdbValue>),
    Property { class_id: String, key: String },
    Double(f64),
    UnitFloat {
        unit: String,
        value: f64,
    },
    String(String),
    Enum {
        type_id: String,
        value: String,
    },
    Long(i32),
    LargeInt(i64),
    Bool(bool),
    Raw(Vec<u8>),
}

impl AdbValue {
    pub(crate) fn as_f64(&self) -> Option<f64> {
        let v = match self {
            AdbValue::Double(v) => *v,
            AdbValue::UnitFloat { value, .. } => *value,
            AdbValue::Long(v) => *v as f64,
            AdbValue::LargeInt(v) => *v as f64,
            _ => return None,
        };
        if v.is_finite() { Some(v) } else { None }
    }
    fn as_pixel_f64(&self) -> Option<f64> {
        match self {
            AdbValue::UnitFloat { unit, value } if unit == "#Pxl" && value.is_finite() => Some(*value),
            AdbValue::Double(v) if v.is_finite() => Some(*v),
            AdbValue::Long(v) => Some(*v as f64),
            _ => None,
        }
    }
    fn unit_tag(&self) -> Option<&str> {
        match self {
            AdbValue::UnitFloat { unit, .. } => Some(unit.as_str()),
            _ => None,
        }
    }
    pub(crate) fn as_bool(&self) -> Option<bool> {
        match self {
            AdbValue::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub(crate) fn as_str(&self) -> Option<&str> {
        match self {
            AdbValue::String(s) => Some(s.as_str()),
            AdbValue::Enum { value, .. } => Some(value.as_str()),
            _ => None,
        }
    }
    pub(crate) fn field(&self, k: &str) -> Option<&AdbValue> {
        if let AdbValue::Objc { fields, .. } = self {
            fields.get(k).or_else(|| fields.get(k.trim()))
        } else {
            None
        }
    }
    pub(crate) fn as_list(&self) -> Option<&[AdbValue]> {
        if let AdbValue::List(v) = self {
            Some(v.as_slice())
        } else {
            None
        }
    }
}

pub(crate) fn psd_descriptor(data: &[u8]) -> Option<(AdbValue, usize)> {
    let mut r = BeReader::new(data);
    if r.u32()? != 16 { return None; }
    let descriptor = read_descriptor_object(&mut r, 0)?;
    Some((descriptor, r.pos))
}

fn read_descriptor_object(r: &mut BeReader, depth: usize) -> Option<AdbValue> {
    if depth > MAX_DESC_DEPTH {
        return None;
    }
    let class_name = r.unicode_string()?;
    let class_id = r.key_string()?;
    let count = r.u32()? as usize;
    if count > MAX_DESC_ITEMS {
        return None;
    }
    let mut fields = HashMap::with_capacity(count.min(64));
    for _ in 0..count {
        let key = r.key_string()?;
        let val = read_descriptor_value(r, depth + 1)?;
        fields.insert(key, val);
    }
    Some(AdbValue::Objc {
        class_name,
        class_id,
        fields,
    })
}

fn read_descriptor_value(r: &mut BeReader, depth: usize) -> Option<AdbValue> {
    if depth > MAX_DESC_DEPTH {
        return None;
    }
    let ostype = r.fourcc()?;
    match ostype.as_str() {
        "Objc" | "GlbO" => read_descriptor_object(r, depth + 1),
        "ObAr" => {
            // Photoshop ObjectArray: u32 items_count + descriptor object (class name, classID, field count, parallel arrays)
            let _items_count = r.u32()?;
            read_descriptor_object(r, depth + 1)
        }
        "VlLs" => {
            let count = r.u32()? as usize;
            if count > MAX_DESC_ITEMS {
                return None;
            }
            let mut items = Vec::with_capacity(count.min(64));
            for _ in 0..count {
                items.push(read_descriptor_value(r, depth + 1)?);
            }
            Some(AdbValue::List(items))
        }
        "doub" => Some(AdbValue::Double(r.f64()?)),
        "UntF" => {
            let unit = r.fourcc()?;
            let value = r.f64()?;
            Some(AdbValue::UnitFloat { unit, value })
        }
        "UnFl" => {
            // Photoshop UnitFloats array: fourcc unit + u32 count + count * f64
            let unit = r.fourcc()?;
            let count = r.u32()? as usize;
            if count > MAX_DESC_ITEMS || r.remaining() < count.saturating_mul(8) {
                return None;
            }
            let mut items = Vec::with_capacity(count.min(64));
            for _ in 0..count {
                items.push(AdbValue::UnitFloat {
                    unit: unit.clone(),
                    value: r.f64()?,
                });
            }
            Some(AdbValue::List(items))
        }
        "TEXT" => Some(AdbValue::String(r.unicode_string()?)),
        "enum" => {
            let type_id = r.key_string()?;
            let value = r.key_string()?;
            Some(AdbValue::Enum { type_id, value })
        }
        "long" => Some(AdbValue::Long(r.i32()?)),
        "comp" => Some(AdbValue::LargeInt(r.i64()?)),
        "bool" => Some(AdbValue::Bool(r.u8()? != 0)),
        "type" | "GlbC" => {
            let _name = r.unicode_string()?;
            let cid = r.key_string()?;
            Some(AdbValue::String(cid))
        }
        "alis" | "tdta" | "Pth " => {
            let len = r.u32()? as usize;
            if len > 4 * 1024 * 1024 {
                return None;
            }
            let bytes = r.read_bytes(len)?.to_vec();
            Some(AdbValue::Raw(bytes))
        }
        "obj " => {
            // Reference list: every item begins with unicode_string(name) + key_string(classID)
            let count = r.u32()? as usize;
            if count > 256 {
                return None;
            }
            let mut references = Vec::new();
            for _ in 0..count {
                let ref_type = r.fourcc()?;
                match ref_type.as_str() {
                    "prop" => {
                        let _ = r.unicode_string()?;
                        let class_id = r.key_string()?;
                        let key = r.key_string()?;
                        references.push(AdbValue::Property { class_id, key });
                    }
                    "Clss" => {
                        let _ = r.unicode_string()?;
                        let _ = r.key_string()?;
                    }
                    "Enmr" => {
                        let _ = r.unicode_string()?;
                        let _ = r.key_string()?;
                        let type_id = r.key_string()?;
                        let value = r.key_string()?;
                        references.push(AdbValue::Enum { type_id, value });
                    }
                    "rele" | "Idnt" | "indx" => {
                        let _ = r.unicode_string()?;
                        let _ = r.key_string()?;
                        let _ = r.i32()?;
                    }
                    "name" => {
                        let _ = r.unicode_string()?;
                        let _ = r.key_string()?;
                        let _ = r.unicode_string()?;
                    }
                    _ => return None,
                }
            }
            Some(AdbValue::List(references))
        }
        _ => None,
    }
}

fn descriptor_color_to_hex(val: &AdbValue) -> Option<String> {
    if let AdbValue::Objc { class_id, fields, .. } = val {
        let cid = class_id.as_str();
        if cid == "RGBC" || fields.contains_key("Rd  ") {
            let r = fields.get("Rd  ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            let g = fields.get("Grn ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            let b = fields.get("Bl  ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            return Some(rgb_to_hex(
                r.round().clamp(0.0, 255.0) as u8,
                g.round().clamp(0.0, 255.0) as u8,
                b.round().clamp(0.0, 255.0) as u8,
            ));
        }
        if cid == "HSBC" || fields.contains_key("H   ") {
            let h = fields.get("H   ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            let s = fields.get("Strt").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let b = fields.get("Brgh").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let [r, g, bv] = hsb_to_rgb(h, s, b);
            return Some(rgb_to_hex(r, g, bv));
        }
        if cid == "CMYC" || fields.contains_key("Cyn ") {
            let c = fields.get("Cyn ").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let m = fields.get("Mgnt").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let y = fields.get("Ylw ").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let k = fields.get("Blck").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let [r, g, b] = cmyk_to_rgb(c, m, y, k);
            return Some(rgb_to_hex(r, g, b));
        }
        if cid == "LbCl" || fields.contains_key("Lmnc") {
            let l = fields.get("Lmnc").and_then(AdbValue::as_f64).unwrap_or(50.0);
            let a = fields.get("A   ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            let b = fields.get("B   ").and_then(AdbValue::as_f64).unwrap_or(0.0);
            let [r, g, bv] = lab_to_rgb(l, a, b);
            return Some(rgb_to_hex(r, g, bv));
        }
        if cid == "Grsc" || fields.contains_key("Gry ") {
            let k = fields.get("Gry ").and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let v = ((1.0 - k.clamp(0.0, 1.0)) * 255.0).round() as u8;
            return Some(rgb_to_hex(v, v, v));
        }
    }
    None
}

// ===========================================================================
// 4. UPGRADED .ABR v6+ BRUSHES WITH 8BIMdesc DYNAMICS
// ===========================================================================

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedBrushPreset {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub diameter: f32,
    pub spacing: f32,
    pub hardness: f32,
    pub angle: f32,
    pub roundness: f32,
    pub scatter: f32,
    pub size_jitter: f32,
    pub opacity_jitter: f32,
    pub data_url: String,
    #[serde(default)]
    pub sampled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask: Option<String>,
    #[serde(default)]
    pub pressure_size: bool,
    #[serde(default)]
    pub pressure_opacity: bool,
}

/// Photoshop brush-variance control type: `bVTy == 2` (or the matching pressure
/// enum) means pen pressure drives that variance channel (`szVr`/`opVr`).
fn brush_variance_uses_pressure(variance: &AdbValue) -> bool {
    let Some(control) = variance.field("bVTy") else {
        return false;
    };
    match control {
        AdbValue::Long(n) => *n == 2,
        AdbValue::LargeInt(n) => *n == 2,
        AdbValue::Double(f) => *f == 2.0,
        AdbValue::UnitFloat { value, .. } => *value == 2.0,
        AdbValue::Enum { value, .. } | AdbValue::String(value) => {
            let v = value.trim().to_ascii_lowercase();
            matches!(v.as_str(), "2" | "pnpr" | "pnps" | "pprs" | "pressure" | "penpressure" | "styluspressure")
        }
        _ => false,
    }
}

pub(crate) fn synth_round_brush_png(hardness: f32, roundness: f32, angle_deg: f32) -> Result<String, String> {
    let sz = 64u32;
    let mut rgba = vec![0u8; (sz * sz * 4) as usize];
    let rad = angle_deg.to_radians();
    let (sin_a, cos_a) = (rad.sin(), rad.cos());
    let aspect = (roundness / 100.0).clamp(0.15, 1.0);
    let hard = (hardness / 100.0).clamp(0.0, 0.99);
    for y in 0..sz {
        for x in 0..sz {
            let nx = (x as f32 + 0.5) / (sz as f32 * 0.5) - 1.0;
            let ny = (y as f32 + 0.5) / (sz as f32 * 0.5) - 1.0;
            let rx = nx * cos_a - ny * sin_a;
            let ry = (nx * sin_a + ny * cos_a) / aspect;
            let d = (rx * rx + ry * ry).sqrt();
            let alpha = if d >= 1.0 {
                0.0
            } else if d <= hard {
                1.0
            } else {
                let t = (d - hard) / (1.0 - hard).max(0.01);
                (1.0 - t * t).clamp(0.0, 1.0)
            };
            let i = ((y * sz + x) * 4) as usize;
            rgba[i] = 255;
            rgba[i + 1] = 255;
            rgba[i + 2] = 255;
            rgba[i + 3] = (alpha * 255.0).round() as u8;
        }
    }
    rgba_to_png_data_url(sz, sz, &rgba)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedBrushSet {
    pub brushes: Vec<ImportedBrushPreset>,
    pub total_in_file: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[allow(dead_code)]
pub fn parse_abr_presets_full(path: &Path) -> Result<Vec<ImportedBrushPreset>, String> {
    parse_abr_presets_with_report(path).map(|s| s.brushes)
}

pub fn parse_abr_presets_with_report(path: &Path) -> Result<ImportedBrushSet, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Cannot read .abr file: {e}"))?;
    if meta.len() as usize > MAX_ASSET_BYTES {
        return Err("Brush pack exceeds 128 MB size limit".into());
    }
    let data = std::fs::read(path).map_err(|e| format!("Failed reading .abr file: {e}"))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Brush");
    if data.len() < 4 {
        return Err("Invalid .abr file".into());
    }
    let version = u16::from_be_bytes([data[0], data[1]]);
    let subver = u16::from_be_bytes([data[2], data[3]]);

    let mut sampled_by_key: HashMap<String, (u32, u32, String, String)> = HashMap::new();
    let mut missing_sampled = 0usize;
    let mut unsupported_shapes = 0usize;
    let mut presets: Vec<ImportedBrushPreset> = Vec::new();
    let mut total_in_file: usize = 0;
    let mut warning: Option<String> = None;
    let mut total_decoded_bytes: usize = 0;

    if version >= 6 {
        let mut r = BeReader::new(&data[4..]);
        let mut desc_root: Option<AdbValue> = None;

        while r.remaining() >= 12 {
            let Some(sig) = r.fourcc() else { break };
            if sig != "8BIM" {
                break;
            }
            let Some(tag) = r.fourcc() else { break };
            let Some(sec_len) = r.u32() else { break };
            let Some(sec) = r.read_bytes(sec_len as usize) else {
                break;
            };
            if sec_len % 2 == 1 {
                let _ = r.skip(1);
            }
            if tag == "samp" {
                let mut sr = BeReader::new(sec);
                let mut idx = 0usize;
                let mut scanned = 0usize;
                while sr.remaining() >= 4 && sampled_by_key.len() < MAX_BRUSHES_IMPORT && scanned < MAX_BRUSHES_IMPORT * 2 {
                    scanned += 1;
                    let Some(bsize) = sr.u32() else { break };
                    let bsize = bsize as usize;
                    let padded = bsize.saturating_add(3) & !3;
                    let Some(bdata) = sr.read_bytes(bsize.min(sr.remaining())) else {
                        break;
                    };
                    if padded > bsize {
                        let _ = sr.skip((padded - bsize).min(sr.remaining()));
                    }
                    let mut br = BeReader::new(bdata);
                    let key = br.pascal_string().unwrap_or_else(|| format!("tip-{idx}"));
                    // Deduplicate repeated keys before decoding RLE (defeats same-key amplification bombs)
                    if sampled_by_key.contains_key(&key) {
                        continue;
                    }
                    let header_skip = if subver == 1 { 10 } else { 264 };
                    if br.skip(header_skip).is_some() {
                        if let (Some(top), Some(left), Some(bottom), Some(right), Some(depth), Some(comp)) =
                            (br.i32(), br.i32(), br.i32(), br.i32(), br.u16(), br.u8())
                        {
                            let w64 = (right as i64) - (left as i64);
                            let h64 = (bottom as i64) - (top as i64);
                            if (2..=4096).contains(&w64) && (2..=4096).contains(&h64) && (depth == 8 || depth == 16) {
                                let w = w64 as u32;
                                let h = h64 as u32;
                                let bpp = if depth == 16 { 2 } else { 1 };
                                let row_bytes = (w as usize) * bpp;
                                let needed = (h as usize).saturating_mul(row_bytes);
                                if total_decoded_bytes.saturating_add(needed) > MAX_DECODED_BYTES_PER_FILE {
                                    warning.get_or_insert_with(|| {
                                        format!(
                                            "Stopped decoding sampled brush tips after reaching the {} MB memory safety budget.",
                                            MAX_DECODED_BYTES_PER_FILE / (1024 * 1024)
                                        )
                                    });
                                    break;
                                }
                                let raw_opt = if comp == 0 {
                                    br.read_bytes(needed).map(|s| s.to_vec())
                                } else if comp == 1 {
                                    decode_packbits_scanlines(&bdata[br.pos..], h as usize, row_bytes)
                                } else {
                                    None
                                };
                                if let Some(raw) = raw_opt {
                                    if raw.len() >= needed {
                                        let pixel_count = (w as usize).saturating_mul(h as usize);
                                        let mut gray = vec![0u8; pixel_count];
                                        if bpp == 1 {
                                            gray.copy_from_slice(&raw[..pixel_count]);
                                        } else {
                                            for (i, g) in gray.iter_mut().enumerate() {
                                                *g = raw[i * bpp];
                                            }
                                        }
                                        let (mask_bytes, mw, mh) =
                                            crate::vision::scale_gray_alpha_to_mask(&gray, w, h, 1024);
                                        total_decoded_bytes = total_decoded_bytes
                                            .saturating_add(raw.len())
                                            .saturating_add(mask_bytes.len());
                                        let scale = (w.max(h) as f32 / 128.0).max(1.0);
                                        let ow = ((w as f32 / scale).round() as u32).max(2);
                                        let oh = ((h as f32 / scale).round() as u32).max(2);
                                        let mut rgba = vec![0u8; (ow * oh * 4) as usize];
                                        for oy in 0..oh {
                                            let sy = ((oy as f32 * scale) as usize).min(h as usize - 1);
                                            for ox in 0..ow {
                                                let sx = ((ox as f32 * scale) as usize).min(w as usize - 1);
                                                let a = raw[sy * row_bytes + sx * bpp];
                                                let di = ((oy * ow + ox) * 4) as usize;
                                                rgba[di] = 255;
                                                rgba[di + 1] = 255;
                                                rgba[di + 2] = 255;
                                                rgba[di + 3] = a;
                                            }
                                        }
                                        if let Ok(url) = rgba_to_png_data_url(ow, oh, &rgba) {
                                            let mask_b64 = crate::vision::encode_base64(&mask_bytes);
                                            sampled_by_key.insert(key, (mw, mh, url, mask_b64));
                                            idx += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            } else if tag == "desc" && sec.len() >= 4 {
                let mut dr = BeReader::new(sec);
                let _desc_ver = dr.u32();
                desc_root = read_descriptor_object(&mut dr, 0);
            }
        }

        // Pair 8BIMdesc brush entries with their sampled tips + dynamics!
        if let Some(ref root) = desc_root {
            if let Some(list) = root.field("Brsh").and_then(AdbValue::as_list) {
                total_in_file = list.len();
                if list.len() > MAX_BRUSHES_IMPORT {
                    warning = Some(format!(
                        "Imported {} of {} brushes (capped at {} per file for memory safety).",
                        MAX_BRUSHES_IMPORT,
                        list.len(),
                        MAX_BRUSHES_IMPORT
                    ));
                }
                // Many presets may reference one tip. Bound serialized copies as well as decoding.
                let mut emitted_bytes = 0usize;
                for (i, item) in list.iter().take(MAX_BRUSHES_IMPORT).enumerate() {
                    let bname = item
                        .field("Nm  ")
                        .and_then(AdbValue::as_str)
                        .map(clean_adobe_localized_name)
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| format!("{stem} {}", i + 1));
                    let brsh = item.field("Brsh").unwrap_or(item);
                    // Bristle and erodible tips require a physical simulation.
                    if matches!(brsh, AdbValue::Objc { class_id, .. } if matches!(class_id.as_str(), "dTips" | "dBrush")) {
                        unsupported_shapes += 1;
                        continue;
                    }
                    let diameter = finite_or(brsh.field("Dmtr").and_then(AdbValue::as_f64).unwrap_or(48.0), 48.0).clamp(1.0, 5000.0) as f32;
                    let spacing = (finite_or(brsh.field("Spcn").or_else(|| item.field("Spcn")).and_then(AdbValue::as_f64).unwrap_or(25.0), 25.0) / 100.0).clamp(0.02, 4.0) as f32;
                    let hardness = finite_or(brsh.field("Hrdn").and_then(AdbValue::as_f64).unwrap_or(80.0), 80.0).clamp(0.0, 100.0) as f32;
                    let angle = finite_or(brsh.field("Angl").and_then(AdbValue::as_f64).unwrap_or(0.0), 0.0).clamp(-360.0, 360.0) as f32;
                    let roundness = finite_or(brsh.field("Rndn").and_then(AdbValue::as_f64).unwrap_or(100.0), 100.0).clamp(5.0, 100.0) as f32;
                    // A disabled section can still contain settings saved by Photoshop.
                    let enabled = |key| item.field(key).and_then(AdbValue::as_bool) != Some(false);
                    let variance = |key, toggle| {
                        if enabled(toggle) { item.field(key).or_else(|| brsh.field(key)) } else { None }
                    };
                    let jitter = |v: &AdbValue| v.field("jitter").or_else(|| v.field("Jttr")).and_then(AdbValue::as_f64);
                    let scatter = if enabled("useScatter") {
                        item.field("scatterDynamics").and_then(jitter)
                            .or_else(|| item.field("Sctr").or_else(|| brsh.field("Sctr")).and_then(AdbValue::as_f64))
                            .unwrap_or(0.0).clamp(0.0, 1000.0) as f32
                    } else { 0.0 };
                    let sampled_key = brsh.field("sampledData").and_then(AdbValue::as_str);
                    let sz_variance = variance("szVr", "useTipDynamics");
                    let op_variance = variance("opVr", "usePaintDynamics");
                    let size_jitter = sz_variance.and_then(jitter).unwrap_or(0.0).clamp(0.0, 100.0) as f32;
                    let opacity_jitter = op_variance.and_then(jitter).unwrap_or(0.0).clamp(0.0, 100.0) as f32;
                    let pressure_size = sz_variance.map(brush_variance_uses_pressure).unwrap_or(false);
                    let pressure_opacity = op_variance.map(brush_variance_uses_pressure).unwrap_or(false);
                    if let Some((mw, mh, url, mask)) = sampled_key.and_then(|k| sampled_by_key.get(k)) {
                        emitted_bytes = emitted_bytes.saturating_add(mask.len() + url.len());
                        if emitted_bytes > MAX_DECODED_BYTES_PER_FILE * 4 / 3 {
                            warning = Some(format!("Imported {} of {} presets before reaching the brush library memory limit.", presets.len(), list.len()));
                            break;
                        }
                        presets.push(ImportedBrushPreset {
                            name: bname,
                            width: *mw,
                            height: *mh,
                            diameter,
                            spacing,
                            hardness,
                            angle,
                            roundness,
                            scatter,
                            size_jitter,
                            opacity_jitter,
                            sampled: true,
                            mask: Some(mask.clone()),
                            pressure_size,
                            pressure_opacity,
                            data_url: url.clone(),
                        });
                    } else if sampled_key.is_none() && !matches!(
                        brsh, AdbValue::Objc { class_id, .. } if class_id == "sampledBrush"
                    ) {
                        if let Ok(url) = synth_round_brush_png(hardness, roundness, angle) {
                            presets.push(ImportedBrushPreset {
                                name: bname,
                                width: 64,
                                height: 64,
                                diameter,
                                spacing,
                                hardness,
                                angle,
                                roundness,
                                scatter,
                                size_jitter,
                                opacity_jitter,
                                sampled: false,
                                mask: None,
                                pressure_size,
                                pressure_opacity,
                                data_url: url,
                            });
                        }
                    } else {
                        // A referenced sampled tip that failed to decode must never
                        // fall back to a generated circle; skip it and warn.
                        missing_sampled += 1;
                    }
                }
            }
        }
    }

    if unsupported_shapes > 0 {
        let note = format!("Skipped {unsupported_shapes} unsupported bristle or erodible tips.");
        warning = Some(warning.map_or_else(|| note.clone(), |w| format!("{w} {note}")));
    }
    if missing_sampled > 0 {
        let note = format!(
            "{missing_sampled} brush(es) reference sampled tips that were missing or unsupported and were skipped (no substitute generated)."
        );
        warning = Some(match warning.take() {
            Some(w) => format!("{w} {note}"),
            None => note,
        });
    }

    if !presets.is_empty() {
        return Ok(ImportedBrushSet {
            total_in_file: total_in_file.max(presets.len()),
            brushes: presets,
            warning,
        });
    }

    // Fallback to v1/v2 or headless sampled tips from vision::parse_abr_brushes
    if unsupported_shapes > 0 && sampled_by_key.is_empty() {
        return Err(warning.unwrap_or_else(|| "This pack has no supported brush tips.".into()));
    }
    drop(sampled_by_key);
    let mut brushes = crate::vision::parse_abr_brushes(&data, stem)?;
    for brush in &mut brushes {
        brush.name = clean_adobe_localized_name(&brush.name);
    }
    let count = brushes.len();
    let declared = if version == 1 || version == 2 { subver as usize } else { total_in_file };
    let fallback_warn = if declared > count {
        Some(format!("Imported {count} of {declared} presets. Some were unsupported, incomplete or exceeded size limits."))
    } else if count >= MAX_BRUSHES_IMPORT {
        Some(format!(
            "Imported {count} brushes (capped at {MAX_BRUSHES_IMPORT} per file for memory safety)."
        ))
    } else {
        warning
    };
    Ok(ImportedBrushSet {
        total_in_file: declared.max(count),
        brushes,
        warning: fallback_warn,
    })
}

// ===========================================================================
// 5. PHOTOSHOP GRADIENTS (.grd)
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradientColorStop {
    pub hex: String,
    pub position: f64,
    pub midpoint: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GradientOpacityStop {
    pub opacity: f64,
    pub position: f64,
    pub midpoint: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedGradient {
    pub name: String,
    pub stops: Vec<GradientColorStop>,
    pub opacity_stops: Vec<GradientOpacityStop>,
}

fn parse_grd_descriptor(grad_obj: &AdbValue, fallback_name: &str) -> Option<ImportedGradient> {
    let g = grad_obj.field("Grad").unwrap_or(grad_obj);
    let name = g
        .field("Nm  ")
        .and_then(AdbValue::as_str)
        .map(clean_adobe_localized_name)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_name.to_string());
    let mut stops = Vec::new();
    if let Some(clrs) = g.field("Clrs").and_then(AdbValue::as_list) {
        for stop in clrs {
            let hex = stop
                .field("Clr ")
                .and_then(descriptor_color_to_hex)
                .unwrap_or_else(|| "#808080".into());
            let loc = finite_or(stop.field("Lctn").and_then(AdbValue::as_f64).unwrap_or(0.0), 0.0);
            let mdp = finite_or(stop.field("Mdpn").and_then(AdbValue::as_f64).unwrap_or(50.0), 50.0);
            stops.push(GradientColorStop {
                hex,
                position: (loc / 4096.0).clamp(0.0, 1.0),
                midpoint: (mdp / 100.0).clamp(0.05, 0.95),
            });
        }
    }
    stops.sort_by(|a, b| a.position.partial_cmp(&b.position).unwrap_or(std::cmp::Ordering::Equal));
    if stops.is_empty() {
        return None;
    }

    let mut opacity_stops = Vec::new();
    if let Some(trns) = g.field("Trns").and_then(AdbValue::as_list) {
        for stop in trns {
            let op = finite_or(stop.field("Opct").and_then(AdbValue::as_f64).unwrap_or(100.0), 100.0) / 100.0;
            let loc = finite_or(stop.field("Lctn").and_then(AdbValue::as_f64).unwrap_or(0.0), 0.0);
            let mdp = finite_or(stop.field("Mdpn").and_then(AdbValue::as_f64).unwrap_or(50.0), 50.0);
            opacity_stops.push(GradientOpacityStop {
                opacity: op.clamp(0.0, 1.0),
                position: (loc / 4096.0).clamp(0.0, 1.0),
                midpoint: (mdp / 100.0).clamp(0.05, 0.95),
            });
        }
    }
    if opacity_stops.is_empty() {
        opacity_stops.push(GradientOpacityStop { opacity: 1.0, position: 0.0, midpoint: 0.5 });
        opacity_stops.push(GradientOpacityStop { opacity: 1.0, position: 1.0, midpoint: 0.5 });
    }
    Some(ImportedGradient {
        name,
        stops,
        opacity_stops,
    })
}

pub fn parse_grd_bytes(data: &[u8], fallback_name: &str) -> Result<Vec<ImportedGradient>, String> {
    let mut r = BeReader::new(data);
    let sig = r.fourcc().ok_or("Invalid .grd file (too short)")?;
    if sig != "8BGR" {
        return Err("Invalid .grd signature (expected 8BGR)".into());
    }
    let ver = r.u16().ok_or("Missing .grd version")?;
    let mut out = Vec::new();
    if ver == 5 {
        let _desc_ver = r.u32().ok_or("Missing .grd descriptor version")?;
        let root = read_descriptor_object(&mut r, 0).ok_or("Failed parsing .grd descriptor")?;
        if let Some(list) = root.field("GrdL").and_then(AdbValue::as_list) {
            for (i, item) in list.iter().enumerate() {
                if let Some(g) = parse_grd_descriptor(item, &format!("{fallback_name} {}", i + 1)) {
                    out.push(g);
                }
            }
        }
    } else if ver == 3 {
        // Legacy v3 binary gradients
        let count = (r.u16().ok_or("Missing v3 gradient count")? as usize).min(256);
        for idx in 0..count {
            let name = r
                .pascal_string()
                .map(|s| clean_adobe_localized_name(&s))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("{fallback_name} {}", idx + 1));
            let c_stops = (r.u16().unwrap_or(0) as usize).min(64);
            let mut stops = Vec::new();
            for _ in 0..c_stops {
                let (Some(loc), Some(mdp), Some(sp), Some(c0), Some(c1), Some(c2), Some(c3), Some(_type)) =
                    (r.u32(), r.u32(), r.u16(), r.u16(), r.u16(), r.u16(), r.u16(), r.u16())
                else {
                    break;
                };
                let (rgb, _) = decode_aco_color(sp, c0, c1, c2, c3);
                stops.push(GradientColorStop {
                    hex: rgb_to_hex(rgb[0], rgb[1], rgb[2]),
                    position: (loc as f64 / 4096.0).clamp(0.0, 1.0),
                    midpoint: (mdp as f64 / 100.0).clamp(0.05, 0.95),
                });
            }
            let t_stops = (r.u16().unwrap_or(0) as usize).min(64);
            let mut opacity_stops = Vec::new();
            for _ in 0..t_stops {
                let (Some(loc), Some(mdp), Some(op)) = (r.u32(), r.u32(), r.u16()) else {
                    break;
                };
                opacity_stops.push(GradientOpacityStop {
                    opacity: (op as f64 / 255.0).clamp(0.0, 1.0),
                    position: (loc as f64 / 4096.0).clamp(0.0, 1.0),
                    midpoint: (mdp as f64 / 100.0).clamp(0.05, 0.95),
                });
            }
            let _ = r.skip(6); // expansion count + interpolation + mode + random seed
            if !stops.is_empty() {
                out.push(ImportedGradient {
                    name,
                    stops,
                    opacity_stops,
                });
            }
        }
    } else {
        return Err(format!("Unsupported .grd version {ver}"));
    }

    if out.is_empty() {
        return Err("No readable gradients found in .grd file".into());
    }
    Ok(out)
}

// ===========================================================================
// 6. PHOTOSHOP PATTERNS (.pat)
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPattern {
    pub name: String,
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPatternSet {
    pub patterns: Vec<ImportedPattern>,
    pub total_in_file: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[allow(dead_code)]
pub fn parse_pat_bytes(data: &[u8], fallback_name: &str) -> Result<Vec<ImportedPattern>, String> {
    parse_pat_bytes_with_report(data, fallback_name).map(|s| s.patterns)
}

pub fn parse_pat_bytes_with_report(data: &[u8], fallback_name: &str) -> Result<ImportedPatternSet, String> {
    let mut r = BeReader::new(data);
    let sig = r.fourcc().ok_or("Invalid .pat file (too short)")?;
    if sig != "8BPT" {
        return Err("Invalid .pat signature (expected 8BPT)".into());
    }
    let _ver = r.u16().ok_or("Missing .pat version")?;
    let declared_count = r.u32().ok_or("Missing .pat pattern count")? as usize;
    let limit = declared_count.min(MAX_PATTERNS_IMPORT);
    let mut warning: Option<String> = if declared_count > MAX_PATTERNS_IMPORT {
        Some(format!(
            "Pattern file declares {declared_count} entries; capped at {MAX_PATTERNS_IMPORT} for memory safety."
        ))
    } else {
        None
    };
    let mut patterns = Vec::new();
    let mut total_decoded_bytes: usize = 0;

    for idx in 0..limit {
        let Some(_pat_ver) = r.u32() else { break };
        let Some(mode) = r.u32() else { break }; // 1=Gray, 2=Indexed, 3=RGB, 4=CMYK
        let Some(h16) = r.u16() else { break };
        let Some(w16) = r.u16() else { break };
        let name = r
            .unicode_string()
            .map(|s| clean_adobe_localized_name(&s))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{fallback_name} {}", idx + 1));
        let id = r.pascal_string().unwrap_or_else(|| format!("pat-{idx}"));

        // Optional indexed color table (256 * 3 + 4 bytes)
        let mut palette: Option<Vec<[u8; 3]>> = None;
        if mode == 2 {
            let Some(pal_raw) = r.read_bytes(768) else { break };
            let _ = r.skip(4);
            let mut pal = Vec::with_capacity(256);
            for c in pal_raw.chunks_exact(3) {
                pal.push([c[0], c[1], c[2]]);
            }
            palette = Some(pal);
        }

        // Virtual Memory Array List header
        let Some(_vma_ver) = r.u32() else { break };
        let Some(vma_len) = r.u32() else { break };
        let vma_len = vma_len as usize;
        if vma_len > r.remaining() {
            break;
        }
        let Some(vma_bytes) = r.read_bytes(vma_len) else {
            break;
        };
        let mut vr = BeReader::new(vma_bytes);
        let (Some(top), Some(left), Some(bottom), Some(right)) = (vr.i32(), vr.i32(), vr.i32(), vr.i32()) else {
            continue;
        };
        let Some(n_channels_max) = vr.u32() else { continue };
        let vw64 = (right as i64) - (left as i64);
        let vh64 = (bottom as i64) - (top as i64);
        let w64 = if vw64 > 0 { vw64 } else { w16 as i64 };
        let h64 = if vh64 > 0 { vh64 } else { h16 as i64 };
        if !(1..=4096).contains(&w64) || !(1..=4096).contains(&h64) {
            continue;
        }
        let w = w64 as u32;
        let h = h64 as u32;
        let Some(npix) = (w as usize).checked_mul(h as usize) else {
            continue;
        };
        let rgba_needed = npix.saturating_mul(4);
        if total_decoded_bytes.saturating_add(rgba_needed) > MAX_DECODED_BYTES_PER_FILE {
            warning.get_or_insert_with(|| {
                format!(
                    "Imported {} pattern(s) before reaching the {} MB decoded memory safety budget.",
                    patterns.len(),
                    MAX_DECODED_BYTES_PER_FILE / (1024 * 1024)
                )
            });
            break;
        }

        let expected_color = match mode {
            1 | 2 => 1usize,
            4 => 4usize,
            _ => 3usize,
        };
        let n_color_slots = (n_channels_max as usize).min(24);
        let mut color_planes: Vec<Vec<u8>> = Vec::new();
        let mut alpha_plane: Option<Vec<u8>> = None;

        // Photoshop writes up to n_channels_max (24) color slots, followed by optional slot 24 (user mask)
        // and slot 25 (transparency/alpha channel — cf. GIMP's gimppattern-load.c).
        for slot in 0..(n_color_slots + 2) {
            if vr.remaining() < 4 {
                break;
            }
            let Some(is_written) = vr.u32() else { break };
            if is_written == 0 {
                continue;
            }
            let Some(ch_len) = vr.u32() else { break };
            let ch_len = ch_len as usize;
            if ch_len > vr.remaining() {
                break;
            }
            let Some(ch_data) = vr.read_bytes(ch_len) else {
                break;
            };
            let mut cr = BeReader::new(ch_data);
            let Some(pixel_depth) = cr.u32() else { continue };
            let (Some(ct), Some(cl), Some(cb), Some(crg)) = (cr.i32(), cr.i32(), cr.i32(), cr.i32()) else {
                continue;
            };
            let Some(depth16) = cr.u16() else { continue };
            let Some(comp) = cr.u8() else { continue };
            let cw64 = (crg as i64) - (cl as i64);
            let ch64 = (cb as i64) - (ct as i64);
            if !(1..=4096).contains(&cw64) || !(1..=4096).contains(&ch64) {
                continue;
            }
            let cw = cw64 as usize;
            let ch = ch64 as usize;
            let bpp = if depth16 == 16 || pixel_depth == 16 { 2usize } else { 1usize };
            let Some(row_bytes) = cw.checked_mul(bpp) else {
                continue;
            };
            let Some(chan_bytes) = ch.checked_mul(row_bytes) else {
                continue;
            };
            if chan_bytes > MAX_PACKBITS_BYTES || total_decoded_bytes.saturating_add(chan_bytes) > MAX_DECODED_BYTES_PER_FILE {
                continue;
            }
            let decoded = if comp == 0 {
                cr.read_bytes(chan_bytes).map(|s| s.to_vec())
            } else if comp == 1 {
                decode_packbits_scanlines(&ch_data[cr.pos..], ch, row_bytes)
            } else {
                None
            };
            if let Some(raw) = decoded {
                let plane_u8: Vec<u8> = if bpp == 2 {
                    raw.chunks_exact(2).map(|p| p[0]).collect()
                } else {
                    raw
                };
                if plane_u8.len() < npix {
                    continue;
                }
                total_decoded_bytes = total_decoded_bytes.saturating_add(plane_u8.len());
                if slot < n_color_slots {
                    if color_planes.len() < expected_color {
                        color_planes.push(plane_u8);
                    } else if alpha_plane.is_none() {
                        alpha_plane = Some(plane_u8);
                    }
                } else if slot == n_color_slots + 1 {
                    // Explicit Photoshop pattern transparency channel
                    alpha_plane = Some(plane_u8);
                } else if slot == n_color_slots && alpha_plane.is_none() {
                    // Fallback if user-mask slot carries alpha when no trailing transparency channel exists
                    alpha_plane = Some(plane_u8);
                }
            }
        }

        if color_planes.is_empty() || color_planes[0].len() < npix {
            continue;
        }
        if mode == 4 && (color_planes.len() < 4 || color_planes.iter().take(4).any(|p| p.len() < npix)) {
            continue;
        }
        let mut rgba = vec![255u8; npix * 4];
        for i in 0..npix {
            let av = alpha_plane
                .as_ref()
                .and_then(|p| p.get(i).copied())
                .unwrap_or(255);
            match mode {
                1 => {
                    let g = color_planes[0].get(i).copied().unwrap_or(0);
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[g, g, g, av]);
                }
                2 => {
                    let idx_val = color_planes[0].get(i).copied().unwrap_or(0) as usize;
                    let rgb = palette.as_ref().and_then(|p| p.get(idx_val)).copied().unwrap_or([idx_val as u8; 3]);
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], av]);
                }
                4 => {
                    let c = color_planes.first().and_then(|p| p.get(i).copied()).unwrap_or(255);
                    let m = color_planes.get(1).and_then(|p| p.get(i).copied()).unwrap_or(255);
                    let y = color_planes.get(2).and_then(|p| p.get(i).copied()).unwrap_or(255);
                    let k = color_planes.get(3).and_then(|p| p.get(i).copied()).unwrap_or(255);
                    let rgb = cmyk_to_rgb(
                        1.0 - c as f64 / 255.0,
                        1.0 - m as f64 / 255.0,
                        1.0 - y as f64 / 255.0,
                        1.0 - k as f64 / 255.0,
                    );
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], av]);
                }
                _ => {
                    let rv = color_planes.first().and_then(|p| p.get(i).copied()).unwrap_or(0);
                    let gv = color_planes.get(1).and_then(|p| p.get(i).copied()).unwrap_or(rv);
                    let bv = color_planes.get(2).and_then(|p| p.get(i).copied()).unwrap_or(rv);
                    rgba[i * 4..i * 4 + 4].copy_from_slice(&[rv, gv, bv, av]);
                }
            }
        }
        if let Ok(url) = rgba_to_png_data_url(w, h, &rgba) {
            patterns.push(ImportedPattern {
                name,
                id,
                width: w,
                height: h,
                data_url: url,
            });
        }
    }

    if patterns.is_empty() {
        return Err("No readable patterns found in .pat file".into());
    }
    Ok(ImportedPatternSet {
        total_in_file: declared_count.max(patterns.len()),
        patterns,
        warning,
    })
}

// ===========================================================================
// 7. PHOTOSHOP LAYER STYLES (.asl -> LayerStylesConfig)
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedLayerStyle {
    pub name: String,
    pub styles: Value,
    pub mapped_effects: Vec<String>,
}

pub(crate) fn compile_lefx_to_layer_styles(lefx: &AdbValue, fallback_name: &str) -> ImportedLayerStyle {
    let mut mapped = Vec::new();
    let mut global_angle = 135.0;

    let mut drop_shadow = json!({ "enabled": false, "blur": 18, "distance": 10, "opacity": 0.55, "color": "#000000" });
    if let Some(ds) = lefx.field("DrSh") {
        let enabled = ds.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Drop Shadow".into());
        }
        if let Some(ang) = ds.field("lagl").and_then(AdbValue::as_f64) {
            global_angle = ang;
        }
        drop_shadow = json!({
            "enabled": enabled,
            "blur": ds.field("blur").and_then(AdbValue::as_f64).unwrap_or(18.0).clamp(0.0, 120.0),
            "distance": ds.field("Dstn").and_then(AdbValue::as_f64).unwrap_or(10.0).clamp(0.0, 120.0),
            "opacity": (ds.field("Opct").and_then(AdbValue::as_f64).unwrap_or(55.0) / 100.0).clamp(0.0, 1.0),
            "color": ds.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#000000".into()),
        });
    }

    let mut outer_glow = json!({ "enabled": false, "radius": 16, "opacity": 0.7, "color": "#5ea3ff" });
    if let Some(og) = lefx.field("OrGl") {
        let enabled = og.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Outer Glow".into());
        }
        outer_glow = json!({
            "enabled": enabled,
            "radius": og.field("blur").and_then(AdbValue::as_f64).unwrap_or(16.0).clamp(0.0, 120.0),
            "opacity": (og.field("Opct").and_then(AdbValue::as_f64).unwrap_or(70.0) / 100.0).clamp(0.0, 1.0),
            "color": og.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#5ea3ff".into()),
        });
    }

    let mut stroke = json!({ "enabled": false, "size": 4, "position": "outside", "opacity": 1.0, "color": "#ffffff" });
    if let Some(st) = lefx.field("FrFX") {
        let enabled = st.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Stroke".into());
        }
        let pos = match st.field("Styl").and_then(AdbValue::as_str).unwrap_or("OutF") {
            "InsF" => "inside",
            "CtrF" => "center",
            _ => "outside",
        };
        stroke = json!({
            "enabled": enabled,
            "size": st.field("Sz  ").and_then(AdbValue::as_f64).unwrap_or(4.0).clamp(1.0, 64.0),
            "position": pos,
            "opacity": (st.field("Opct").and_then(AdbValue::as_f64).unwrap_or(100.0) / 100.0).clamp(0.0, 1.0),
            "color": st.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#ffffff".into()),
        });
    }

    let mut inner_shadow = json!({ "enabled": false, "blur": 10, "distance": 6, "opacity": 0.55, "color": "#000000" });
    if let Some(is) = lefx.field("IrSh") {
        let enabled = is.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Inner Shadow".into());
        }
        inner_shadow = json!({
            "enabled": enabled,
            "blur": is.field("blur").and_then(AdbValue::as_f64).unwrap_or(10.0).clamp(0.0, 120.0),
            "distance": is.field("Dstn").and_then(AdbValue::as_f64).unwrap_or(6.0).clamp(0.0, 120.0),
            "opacity": (is.field("Opct").and_then(AdbValue::as_f64).unwrap_or(55.0) / 100.0).clamp(0.0, 1.0),
            "color": is.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#000000".into()),
        });
    }

    let mut inner_glow = json!({ "enabled": false, "radius": 12, "opacity": 0.6, "color": "#ffffff" });
    if let Some(ig) = lefx.field("IrGl") {
        let enabled = ig.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Inner Glow".into());
        }
        inner_glow = json!({
            "enabled": enabled,
            "radius": ig.field("blur").and_then(AdbValue::as_f64).unwrap_or(12.0).clamp(0.0, 120.0),
            "opacity": (ig.field("Opct").and_then(AdbValue::as_f64).unwrap_or(60.0) / 100.0).clamp(0.0, 1.0),
            "color": ig.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#ffffff".into()),
        });
    }

    let mut bevel = json!({ "enabled": false, "size": 6, "opacity": 0.55 });
    if let Some(bv) = lefx.field("ebbl") {
        let enabled = bv.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Bevel & Emboss".into());
        }
        bevel = json!({
            "enabled": enabled,
            "size": bv.field("blur").and_then(AdbValue::as_f64).unwrap_or(6.0).clamp(1.0, 64.0),
            "opacity": (bv.field("hglO").and_then(AdbValue::as_f64).unwrap_or(55.0) / 100.0).clamp(0.0, 1.0),
        });
    }

    let mut color_overlay = json!({ "enabled": false, "opacity": 0.5, "color": "#3b82f6" });
    if let Some(co) = lefx.field("SoFi") {
        let enabled = co.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Color Overlay".into());
        }
        color_overlay = json!({
            "enabled": enabled,
            "opacity": (co.field("Opct").and_then(AdbValue::as_f64).unwrap_or(50.0) / 100.0).clamp(0.0, 1.0),
            "color": co.field("Clr ").and_then(descriptor_color_to_hex).unwrap_or_else(|| "#3b82f6".into()),
        });
    }

    let mut gradient_overlay = json!({ "enabled": false, "opacity": 0.65, "angle": 90, "startColor": "#3b82f6", "endColor": "#a855f7" });
    if let Some(go) = lefx.field("GrFl") {
        let enabled = go.field("enab").and_then(AdbValue::as_bool).unwrap_or(true);
        if enabled {
            mapped.push("Gradient Overlay".into());
        }
        let parsed_grad = go.field("Grad").and_then(|g| parse_grd_descriptor(g, "Overlay"));
        let start_col = parsed_grad
            .as_ref()
            .and_then(|g| g.stops.first())
            .map(|s| s.hex.clone())
            .unwrap_or_else(|| "#3b82f6".into());
        let end_col = parsed_grad
            .as_ref()
            .and_then(|g| g.stops.last())
            .map(|s| s.hex.clone())
            .unwrap_or_else(|| "#a855f7".into());
        gradient_overlay = json!({
            "enabled": enabled,
            "opacity": (go.field("Opct").and_then(AdbValue::as_f64).unwrap_or(65.0) / 100.0).clamp(0.0, 1.0),
            "angle": go.field("Angl").and_then(AdbValue::as_f64).unwrap_or(90.0),
            "startColor": start_col,
            "endColor": end_col,
        });
    }

    ImportedLayerStyle {
        name: fallback_name.to_string(),
        styles: json!({
            "globalLightAngle": global_angle,
            "dropShadow": drop_shadow,
            "outerGlow": outer_glow,
            "stroke": stroke,
            "innerShadow": inner_shadow,
            "innerGlow": inner_glow,
            "bevel": bevel,
            "colorOverlay": color_overlay,
            "gradientOverlay": gradient_overlay,
        }),
        mapped_effects: mapped,
    }
}

pub fn parse_asl_bytes(data: &[u8], fallback_name: &str) -> Result<Vec<ImportedLayerStyle>, String> {
    let mut r = BeReader::new(data);
    let ver = r.u16().ok_or("Invalid .asl file (too short)")?;
    if ver != 2 {
        return Err(format!("Unsupported .asl version {ver} (expected v2)"));
    }
    let sig = r.fourcc().ok_or("Missing .asl signature")?;
    if sig != "8BSL" {
        return Err("Invalid .asl signature (expected 8BSL)".into());
    }
    let _subver = r.u16().ok_or("Missing .asl sub-version")?;
    // Skip embedded patterns section
    let pat_len = r.u32().ok_or("Missing .asl pattern section length")? as usize;
    r.skip(pat_len).ok_or("Truncated .asl pattern section")?;
    if pat_len % 4 != 0 {
        let _ = r.skip(4 - (pat_len % 4));
    }
    let style_count = (r.u32().ok_or("Missing .asl style count")? as usize).min(128);
    let mut out = Vec::new();

    for idx in 0..style_count {
        let Some(slen) = r.u32() else { break };
        let Some(sdata) = r.read_bytes((slen as usize).min(r.remaining())) else {
            break;
        };
        if slen % 4 != 0 {
            let _ = r.skip((4 - (slen % 4) as usize).min(r.remaining()));
        }
        let mut sr = BeReader::new(sdata);
        let Some(_dver) = sr.u32() else { continue };
        let Some(meta_desc) = read_descriptor_object(&mut sr, 0) else { continue };
        let style_name = meta_desc
            .field("Nm  ")
            .and_then(AdbValue::as_str)
            .map(clean_adobe_localized_name)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{fallback_name} {}", idx + 1));

        // Second descriptor holds Styl -> Lefx (or first descriptor itself contains Lefx)
        let lefx_opt = if let Some(l) = meta_desc.field("Lefx") {
            Some(l.clone())
        } else if sr.remaining() >= 8 {
            let _dver2 = sr.u32();
            read_descriptor_object(&mut sr, 0).and_then(|d2| {
                d2.field("Lefx")
                    .cloned()
                    .or_else(|| d2.field("Styl").and_then(|s| s.field("Lefx")).cloned())
            })
        } else {
            None
        };

        if let Some(lefx) = lefx_opt {
            out.push(compile_lefx_to_layer_styles(&lefx, &style_name));
        }
    }

    if out.is_empty() {
        return Err("No readable Layer Styles found in .asl file".into());
    }
    Ok(out)
}

// ===========================================================================
// 8. PHOTOSHOP ACTIONS (.atn -> NeuralChroma Macro Skills Compiler)
// ===========================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledActionStepReport {
    pub index: usize,
    pub ps_event: String,
    pub ps_name: String,
    pub mapped: bool,
    pub command: Option<String>,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledPhotoshopAction {
    pub set_name: String,
    pub name: String,
    pub skill: SavedAgentSkill,
    pub total_steps: usize,
    pub mapped_steps: usize,
    pub unsupported_steps: usize,
    pub report: Vec<CompiledActionStepReport>,
}

fn map_ps_action_item(
    event_key: &str,
    display_name: &str,
    desc: Option<&AdbValue>,
) -> Result<(RecordedSkillStep, String), Option<String>> {
    let ev = event_key.trim();
    let mapped=|cmd:&str,args:serde_json::Value|Ok((RecordedSkillStep{
        command:cmd.into(),arguments:args,label:Some(display_name.to_owned())
    },format!("Mapped {display_name} to {cmd}")));
    match ev {
        "Expn"|"expand"|"Cntc"|"contract"|"Fthr"|"feather"|"Brdr"|"border"|"Smth"|"smooth"=>{
            let mode=match ev{
                "Expn"|"expand"=>"grow","Cntc"|"contract"=>"shrink","Fthr"|"feather"=>"feather",
                "Brdr"|"border"=>"border",_=>"smooth"
            };
            let radius=desc.and_then(|d|["By  ","Rds ","Wdth","SampleRadius","radius"].iter()
                .find_map(|key|d.field(key))).and_then(AdbValue::as_pixel_f64)
                .filter(|v|(1.0..=200.).contains(v))
                .ok_or_else(||Some(format!("Expected a 1–200 px selection radius for {display_name}")))?;
            mapped("select.refine",json!({"mode":mode,"radius":radius}))
        }
        "selectAll"=>mapped("select.all",json!({})),
        "deselect"=>mapped("select.clear",json!({})),
        "Resl"|"reselect"=>mapped("select.reselect",json!({})),
        "Crop"|"crop"=>{
            let d=desc.ok_or(None)?;
            if d.field("Angl").and_then(AdbValue::as_f64).unwrap_or(0.)!=0. ||
                ["Wdth","Hght","Rslt"].iter().any(|k|d.field(k).is_some()) {
                return Err(Some("Rotated or resampled crop requires manual review.".into()));
            }
            let rect=d.field("T   ").or_else(||d.field("Rctn")).ok_or(None)?;
            let edge=|k:&str|rect.field(k).and_then(AdbValue::as_pixel_f64)
                .filter(|v|(0.0..=300000.).contains(v)&&v.fract()==0.).map(|v|v as i64).ok_or(None);
            let (x,y,right,bottom)=(edge("Left")?,edge("Top " )?,edge("Rght")?,edge("Btom")?);
            if right<=x||bottom<=y{return Err(None);}
            mapped("image.crop",json!({"x":x,"y":y,"width":right-x,"height":bottom-y,"deletePixels":false}))
        }
        "MtnB" | "motionBlur" | "Mdn" | "median" | "HghP" | "highPass" | "Msc" | "mosaic" |
        "Mnm" | "minimum" | "Mxm" | "maximum" | "Pstr" | "posterize" | "Thrs" | "thresholdClassEvent" => {
            let number=|k:&str,default:f64| desc.and_then(|d|d.field(k)).and_then(AdbValue::as_f64).unwrap_or(default);
            let radius=number("Rds ",3.);
            let (op,props,name)=match ev {
                "MtnB"|"motionBlur" => ("gegl:motion-blur-linear",json!({"angle":number("Angl",0.).clamp(-180.,180.),
                    "length":number("Dstn",14.).clamp(0.,300.)}),"Motion Blur"),
                "Msc"|"mosaic" => {
                    let size=number("ClSz",12.).round().clamp(1.,256.);
                    ("gegl:pixelize",json!({"sizeX":size,"sizeY":size}),"Mosaic")
                },
                "HghP"|"highPass"=>("gegl:high-pass",json!({"stdDev":radius.clamp(0.1,100.),"contrast":1.}),"High Pass"),
                "Pstr"|"posterize"=>("gimp:posterize",json!({"levels":number("Lvls",8.).round().clamp(2.,64.)}),"Posterize"),
                "Thrs"|"thresholdClassEvent"=>("gimp:threshold",json!({"low":number("Lvl ",128.).clamp(0.,255.)/255.,"high":1.}),"Threshold"),
                _=>{
                    let (percentile,title)=match ev {
                        "Mnm"|"minimum"=>(0,"Minimum"),"Mxm"|"maximum"=>(100,"Maximum"),_=>(50,"Median")
                    };
                    ("gegl:median-blur",json!({"radius":radius.round().clamp(0.,50.),"percentile":percentile}),title)
                }
            };
            Ok((RecordedSkillStep{command:"filter.commitLive".into(),
                arguments:json!({"layerId":"$activeLayer","name":name,"operation":op,"properties":props}),
                label:Some(name.into())},format!("Mapped {name} to an editable filter")))
        }
        "GsnB" | "gaussianBlur" => {
            let r = desc
                .and_then(|d| d.field("Rds "))
                .and_then(AdbValue::as_f64)
                .unwrap_or(4.0)
                .clamp(0.1, 200.0);
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gegl:gaussian-blur",
                        "name": "Gaussian Blur (PS Action)",
                        "properties": { "stdDevX": r, "stdDevY": r }
                    }),
                    label: Some(format!("Gaussian Blur ({r:.1}px)")),
                },
                format!("Mapped Photoshop Gaussian Blur ({r:.1}px) -> non-destructive gegl:gaussian-blur"),
            ))
        }
        "UnsM" | "unsharpMask" => {
            let amt = desc.and_then(|d| d.field("Amnt")).and_then(AdbValue::as_f64).unwrap_or(80.0) / 100.0;
            let rad = desc.and_then(|d| d.field("Rds ")).and_then(AdbValue::as_f64).unwrap_or(2.0);
            let thr = desc.and_then(|d| d.field("Thsh")).and_then(AdbValue::as_f64).unwrap_or(0.0) / 255.0;
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gegl:unsharp-mask",
                        "name": "Unsharp Mask (PS Action)",
                        "properties": { "stdDev": rad.clamp(0.1, 40.0), "scale": amt.clamp(0.0, 5.0), "threshold": thr.clamp(0.0, 1.0) }
                    }),
                    label: Some("Unsharp Mask".into()),
                },
                "Mapped Photoshop Unsharp Mask -> non-destructive gegl:unsharp-mask".into(),
            ))
        }
        "BrgC" | "brightnessEvent" => {
            let b = desc.and_then(|d| d.field("Brgh")).and_then(AdbValue::as_f64).unwrap_or(0.0) / 150.0;
            let c = 1.0 + desc.and_then(|d| d.field("Cntr")).and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gegl:brightness-contrast",
                        "name": "Brightness / Contrast (PS Action)",
                        "properties": { "brightness": b.clamp(-1.0, 1.0), "contrast": c.clamp(0.0, 3.0) }
                    }),
                    label: Some("Brightness / Contrast".into()),
                },
                "Mapped Brightness/Contrast -> non-destructive gegl:brightness-contrast".into(),
            ))
        }
        "Exps" | "exposure" => {
            let e = desc.and_then(|d| d.field("Exps")).and_then(AdbValue::as_f64).unwrap_or(0.35);
            let o = desc.and_then(|d| d.field("Ofst")).and_then(AdbValue::as_f64).unwrap_or(0.0);
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gegl:exposure",
                        "name": "Exposure (PS Action)",
                        "properties": { "exposure": e.clamp(-5.0, 5.0), "blackLevel": o.clamp(-0.5, 0.5) }
                    }),
                    label: Some(format!("Exposure ({e:+.2} EV)")),
                },
                "Mapped Exposure -> non-destructive gegl:exposure".into(),
            ))
        }
        "HStr" | "hueSaturation" => {
            let adj = desc.and_then(|d| d.field("Adjs")).and_then(AdbValue::as_list).and_then(|l| l.first());
            let h = adj.and_then(|a| a.field("H   ")).and_then(AdbValue::as_f64).unwrap_or(0.0);
            let s = adj.and_then(|a| a.field("Strt")).and_then(AdbValue::as_f64).unwrap_or(0.0);
            let l = adj.and_then(|a| a.field("Lght")).and_then(AdbValue::as_f64).unwrap_or(0.0);
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gegl:hue-chroma",
                        "name": "Hue / Saturation (PS Action)",
                        "properties": { "hue": h.clamp(-180.0, 180.0), "chroma": s.clamp(-100.0, 100.0), "lightness": l.clamp(-100.0, 100.0) }
                    }),
                    label: Some("Hue / Saturation".into()),
                },
                "Mapped Hue/Saturation -> non-destructive gegl:hue-chroma".into(),
            ))
        }
        "ClrB" | "colorBalance" => {
            let mids = desc.and_then(|d| d.field("MdtL")).and_then(AdbValue::as_list);
            let cr = mids.and_then(|l| l.first()).and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let mg = mids.and_then(|l| l.get(1)).and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let yb = mids.and_then(|l| l.get(2)).and_then(AdbValue::as_f64).unwrap_or(0.0) / 100.0;
            let pl = desc.and_then(|d| d.field("PrsL")).and_then(AdbValue::as_bool).unwrap_or(true);
            Ok((
                RecordedSkillStep {
                    command: "filter.commitLive".into(),
                    arguments: json!({
                        "layerId": "$activeLayer",
                        "operation": "gimp:color-balance",
                        "name": "Color Balance (PS Action)",
                        "properties": {
                            "range": "midtones",
                            "cyanRed": cr.clamp(-1.0, 1.0),
                            "magentaGreen": mg.clamp(-1.0, 1.0),
                            "yellowBlue": yb.clamp(-1.0, 1.0),
                            "preserveLuminosity": pl
                        }
                    }),
                    label: Some("Color Balance".into()),
                },
                "Mapped Color Balance -> live gimp:color-balance".into(),
            ))
        }
        "Lvls" | "levels" => Ok((
            RecordedSkillStep {
                command: "layer.addAdjustment".into(),
                arguments: json!({ "kind": "levels", "clipToBelow": false }),
                label: Some("Levels Adjustment".into()),
            },
            "Mapped Levels -> live Levels adjustment layer".into(),
        )),
        "Crvs" | "curves" => Ok((
            RecordedSkillStep {
                command: "layer.addAdjustment".into(),
                arguments: json!({ "kind": "curves", "clipToBelow": false }),
                label: Some("Curves Adjustment".into()),
            },
            "Mapped Curves -> live Curves adjustment layer".into(),
        )),
        "Invr" | "invert" => Ok((
            RecordedSkillStep {
                command: "filter.commitLive".into(),
                arguments: json!({
                    "layerId": "$activeLayer",
                    "operation": "gegl:invert-gamma",
                    "name": "Invert Colors",
                    "properties": {}
                }),
                label: Some("Invert Colors".into()),
            },
            "Mapped Invert -> gegl:invert-gamma".into(),
        )),
        "Dstt" | "desaturate" => Ok((
            RecordedSkillStep {
                command: "filter.commitLive".into(),
                arguments: json!({
                    "layerId": "$activeLayer",
                    "operation": "gegl:saturation",
                    "name": "Desaturate",
                    "properties": { "scale": 0.0 }
                }),
                label: Some("Desaturate".into()),
            },
            "Mapped Desaturate -> gegl:saturation(0)".into(),
        )),
        "FltI" | "flattenImage" => Ok((
            RecordedSkillStep {
                command: "image.flatten".into(),
                arguments: json!({}),
                label: Some("Flatten Image".into()),
            },
            "Mapped Flatten Image -> image.flatten".into(),
        )),
        "MrgV" | "mergeVisible" => Ok((
            RecordedSkillStep {
                command: "layer.mergeVisible".into(),
                arguments: json!({}),
                label: Some("Merge Visible".into()),
            },
            "Mapped Merge Visible -> layer.mergeVisible".into(),
        )),
        "Mrg2" | "mergeLayersNew" => Ok((
            RecordedSkillStep {
                command: "layer.mergeDown".into(),
                arguments: json!({ "layerId": "$activeLayer" }),
                label: Some("Merge Down".into()),
            },
            "Mapped Merge Layers -> layer.mergeDown".into(),
        )),
        "Dplc" | "duplicate" => Ok((
            RecordedSkillStep {
                command: "layer.duplicate".into(),
                arguments: json!({ "layerId": "$activeLayer" }),
                label: Some("Duplicate Layer".into()),
            },
            "Mapped Duplicate -> layer.duplicate".into(),
        )),
        "Mk" | "make" => Ok((
            RecordedSkillStep {
                command: "layer.create".into(),
                arguments: json!({ "kind": "layer", "name": display_name, "position": 0 }),
                label: Some(format!("Create Layer ({display_name})")),
            },
            "Mapped Make -> layer.create".into(),
        )),
        "Fl" | "fill" => {
            let hex = desc
                .and_then(|d| d.field("Clr "))
                .and_then(descriptor_color_to_hex)
                .unwrap_or_else(|| "#808080".into());
            let op = desc.and_then(|d| d.field("Opct")).and_then(AdbValue::as_f64).unwrap_or(100.0) / 100.0;
            Ok((
                RecordedSkillStep {
                    command: "layer.fill".into(),
                    arguments: json!({ "layerId": "$activeLayer", "colorHex": hex, "opacity": op.clamp(0.0, 1.0) }),
                    label: Some(format!("Fill ({hex})")),
                },
                format!("Mapped Fill -> layer.fill ({hex})"),
            ))
        }
        "ImgS" | "imageSize" => {
            let wf = desc.and_then(|d| d.field("Wdth"));
            let hf = desc.and_then(|d| d.field("Hght"));
            match (wf.and_then(AdbValue::as_pixel_f64), hf.and_then(AdbValue::as_pixel_f64)) {
                (Some(w_raw), Some(h_raw)) if w_raw >= 1.0 && h_raw >= 1.0 => {
                    let w = w_raw.round() as i64;
                    let h = h_raw.round() as i64;
                    Ok((
                        RecordedSkillStep {
                            command: "image.scale".into(),
                            arguments: json!({ "width": w.clamp(16, 16384), "height": h.clamp(16, 16384) }),
                            label: Some(format!("Image Size ({w}×{h} px)")),
                        },
                        format!("Mapped Image Size -> image.scale ({w}×{h} px)"),
                    ))
                }
                _ => {
                    let unit_hint = wf
                        .and_then(AdbValue::unit_tag)
                        .or_else(|| hf.and_then(AdbValue::unit_tag))
                        .unwrap_or("relative");
                    Err(Some(format!(
                        "Image Size uses non-pixel/relative units ('{unit_hint}') or partial dimensions and cannot be mapped to fixed-pixel image.scale."
                    )))
                }
            }
        }
        "Flip" | "flip" => {
            let axis = match desc.and_then(|d| d.field("Axis")).and_then(AdbValue::as_str).unwrap_or("Hrzn") {
                "Vrtc" => "vertical",
                _ => "horizontal",
            };
            Ok((
                RecordedSkillStep {
                    command: "image.flip".into(),
                    arguments: json!({ "axis": axis }),
                    label: Some(format!("Flip Canvas ({axis})")),
                },
                format!("Mapped Flip -> image.flip ({axis})"),
            ))
        }
        "Rtte" | "rotateEventEnum" => {
            let Some(ang) = desc.and_then(|d| d.field("Angl")).and_then(AdbValue::as_f64) else {
                return Err(Some("Rotate step has no explicit angle value.".into()));
            };
            let norm = ((ang % 360.0) + 360.0) % 360.0;
            let deg = if (norm - 90.0).abs() <= 0.1 {
                Some(90)
            } else if (norm - 180.0).abs() <= 0.1 {
                Some(180)
            } else if (norm - 270.0).abs() <= 0.1 {
                Some(270)
            } else {
                None
            };
            match deg {
                Some(d) => Ok((
                    RecordedSkillStep {
                        command: "image.rotate90".into(),
                        arguments: json!({ "degrees": d }),
                        label: Some(format!("Rotate Canvas {d}°")),
                    },
                    format!("Mapped Rotate -> image.rotate90 ({d}°)"),
                )),
                None => Err(Some(format!(
                    "Arbitrary-angle rotation ({ang:.1}°) is not an exact 90°/180°/270° multiple and cannot be mapped to image.rotate90."
                ))),
            }
        }
        "Invs" | "inverse" => Ok((
            RecordedSkillStep {
                command: "select.invert".into(),
                arguments: json!({}),
                label: Some("Invert Selection".into()),
            },
            "Mapped Invert Selection -> select.invert".into(),
        )),
        "setd" | "set" => {
            if let Some(to) = desc.and_then(|d| d.field("T   ")) {
                if let AdbValue::Enum { type_id, value } = to {
                    // An ordinal alone does not identify the target of a Set action.
                    let target = desc.and_then(|d| d.field("null")).and_then(AdbValue::as_list);
                    let selection = matches!(target, Some([AdbValue::Property { class_id, key }])
                        if matches!(class_id.as_str(), "Chnl" | "channel")
                            && matches!(key.as_str(), "fsel" | "selection"));
                    if selection && matches!(type_id.trim(), "Ordn" | "ordinal") {
                        match value.trim() {
                            "Al" | "all" => return mapped("select.all", json!({})),
                            "None" | "none" => return mapped("select.clear", json!({})),
                            _ => {}
                        }
                    }
                }
                if let Some(op) = to.field("Opct").and_then(AdbValue::as_f64) {
                    return Ok((
                        RecordedSkillStep {
                            command: "opacity.commit".into(),
                            arguments: json!({ "layerId": "$activeLayer", "opacity": (op / 100.0).clamp(0.0, 1.0) }),
                            label: Some(format!("Set Opacity {:.0}%", op)),
                        },
                        format!("Mapped Set Layer Opacity -> opacity.commit ({op:.0}%)"),
                    ));
                }
                if let Some(mode) = to.field("Md  ").and_then(AdbValue::as_str) {
                    let nc_mode = match mode.trim() {
                        "Mltp" => "multiply",
                        "Scrn" => "screen",
                        "Ovrl" => "overlay",
                        "SftL" => "soft-light",
                        "HrdL" => "hard-light",
                        "Drkn" => "darken",
                        "Lghn" => "lighten",
                        "Dfrn" => "difference",
                        "Clr " => "color",
                        "Lmns" => "luminance",
                        _ => "normal",
                    };
                    return Ok((
                        RecordedSkillStep {
                            command: "layer.setMode".into(),
                            arguments: json!({ "layerId": "$activeLayer", "mode": nc_mode }),
                            label: Some(format!("Set Blend Mode ({nc_mode})")),
                        },
                        format!("Mapped Blend Mode -> layer.setMode ({nc_mode})"),
                    ));
                }
            }
            Err(None)
        }
        _ => Err(None),
    }
}

pub fn parse_atn_bytes(data: &[u8], fallback_name: &str) -> Result<Vec<CompiledPhotoshopAction>, String> {
    let mut r = BeReader::new(data);
    let ver = r.u32().ok_or("Invalid .atn file (too short)")?;
    if ver != 16 {
        return Err(format!("Unsupported .atn version {ver} (expected Photoshop v16)"));
    }
    let set_name = r
        .unicode_string()
        .map(|s| clean_adobe_localized_name(&s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_name.to_string());
    let _expanded = r.u8().ok_or("Missing .atn expanded flag")?;
    let raw_action_count = r.u32().ok_or("Missing .atn action count")? as usize;
    if raw_action_count == 0 || raw_action_count > 1024 {
        return Err(format!("Invalid .atn action count ({raw_action_count})"));
    }
    let action_count = raw_action_count.min(256);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let mut out = Vec::new();
    for a_idx in 0..action_count {
        let _fn_idx = r.u16().ok_or_else(|| format!("Truncated .atn at action {}", a_idx + 1))?;
        let _shift = r.u8().ok_or_else(|| format!("Truncated .atn at action {}", a_idx + 1))?;
        let _cmd_key = r.u8().ok_or_else(|| format!("Truncated .atn at action {}", a_idx + 1))?;
        let _color_idx = r.u16().ok_or_else(|| format!("Truncated .atn at action {}", a_idx + 1))?;
        let action_name = r
            .unicode_string()
            .ok_or_else(|| format!("Invalid action name at action {}", a_idx + 1))?;
        let action_name = {
            let c = clean_adobe_localized_name(&action_name);
            if c.is_empty() {
                format!("Action {}", a_idx + 1)
            } else {
                c
            }
        };
        let _act_expanded = r.u8().ok_or_else(|| format!("Truncated .atn at action '{action_name}'"))?;
        let raw_item_count = r.u32().ok_or_else(|| format!("Missing step count for action '{action_name}'"))? as usize;
        if raw_item_count > 2048 {
            return Err(format!("Corrupt .atn step count ({raw_item_count}) in action '{action_name}'"));
        }

        let mut steps = Vec::new();
        let mut report = Vec::new();
        let mut mapped_steps = 0usize;
        let mut unsupported_steps = 0usize;

        for i_idx in 0..raw_item_count {
            let _expanded_item = r.u8().ok_or_else(|| {
                format!("Truncated .atn inside action '{action_name}' step {}", i_idx + 1)
            })?;
            let enabled = r.u8().ok_or_else(|| {
                format!("Truncated .atn inside action '{action_name}' step {}", i_idx + 1)
            })?;
            let _with_dialog = r.u8().ok_or_else(|| {
                format!("Truncated .atn inside action '{action_name}' step {}", i_idx + 1)
            })?;
            let _dialog_opts = r.u8().ok_or_else(|| {
                format!("Truncated .atn inside action '{action_name}' step {}", i_idx + 1)
            })?;
            let ev_form = r.fourcc().ok_or_else(|| {
                format!("Truncated .atn event form in action '{action_name}' step {}", i_idx + 1)
            })?;
            let event_key = if ev_form == "TEXT" {
                let len = r.u32().ok_or_else(|| {
                    format!("Truncated TEXT event length in action '{action_name}' step {}", i_idx + 1)
                })? as usize;
                if len > 4096 {
                    return Err(format!(
                        "Corrupt .atn TEXT event length ({len}) in action '{action_name}' step {}",
                        i_idx + 1
                    ));
                }
                let raw = r.read_bytes(len).ok_or_else(|| {
                    format!("Truncated TEXT event payload in action '{action_name}' step {}", i_idx + 1)
                })?;
                String::from_utf8_lossy(raw).trim_matches('\0').to_string()
            } else if ev_form == "long" {
                r.fourcc().ok_or_else(|| {
                    format!("Truncated long event code in action '{action_name}' step {}", i_idx + 1)
                })?
            } else {
                return Err(format!(
                    "Unsupported or desynchronized .atn stream at action '{action_name}' step {}: invalid event form '{ev_form}'",
                    i_idx + 1
                ));
            };
            let display_len = r.u32().ok_or_else(|| {
                format!("Truncated step display name length in action '{action_name}' step {}", i_idx + 1)
            })? as usize;
            if display_len > 4096 {
                return Err(format!(
                    "Corrupt .atn display name length ({display_len}) in action '{action_name}' step {}",
                    i_idx + 1
                ));
            }
            let display_raw = r.read_bytes(display_len).ok_or_else(|| {
                format!("Truncated step display name in action '{action_name}' step {}", i_idx + 1)
            })?;
            let display_name = {
                let s = clean_adobe_localized_name(
                    String::from_utf8_lossy(display_raw).trim_matches('\0').trim(),
                );
                if s.is_empty() {
                    event_key.clone()
                } else {
                    s
                }
            };
            let has_desc = r.i32().ok_or_else(|| {
                format!("Truncated descriptor flag in action '{action_name}' step {}", i_idx + 1)
            })?;
            let desc = if has_desc == -1 {
                let parsed = read_descriptor_object(&mut r, 0).ok_or_else(|| {
                    format!(
                        "Failed parsing Action Descriptor in '{action_name}' step {} ('{display_name}' / '{event_key}'): unsupported or corrupt descriptor binary stream",
                        i_idx + 1
                    )
                })?;
                Some(parsed)
            } else if has_desc == 0 {
                None
            } else {
                return Err(format!(
                    "Corrupt .atn descriptor flag ({has_desc}) in action '{action_name}' step {}",
                    i_idx + 1
                ));
            };

            if enabled == 0 {
                report.push(CompiledActionStepReport {
                    index: i_idx + 1,
                    ps_event: event_key,
                    ps_name: display_name,
                    mapped: false,
                    command: None,
                    note: "Skipped (disabled in Photoshop action)".into(),
                });
                continue;
            }

            match map_ps_action_item(&event_key, &display_name, desc.as_ref()) {
                Ok((step, note)) => {
                    mapped_steps += 1;
                    report.push(CompiledActionStepReport {
                        index: i_idx + 1,
                        ps_event: event_key,
                        ps_name: display_name,
                        mapped: true,
                        command: Some(step.command.clone()),
                        note,
                    });
                    steps.push(step);
                }
                Err(custom_reason) => {
                    unsupported_steps += 1;
                    report.push(CompiledActionStepReport {
                        index: i_idx + 1,
                        ps_event: event_key.clone(),
                        ps_name: display_name,
                        mapped: false,
                        command: None,
                        note: custom_reason.unwrap_or_else(|| {
                            format!("Photoshop-specific step '{event_key}' has no 1:1 native mapping yet (can be adapted manually or via Vision-LLM Copilot).")
                        }),
                    });
                }
            }
        }

        let safe_id: String = format!("ps-atn-{}-{}", set_name, action_name)
            .to_ascii_lowercase()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
            .collect();

        let skill = SavedAgentSkill {
            id: safe_id,
            name: format!("{action_name} (PS Action)"),
            description: format!(
                "Imported from Photoshop Action Set '{set_name}' ({mapped_steps}/{} steps mapped natively).",
                mapped_steps + unsupported_steps
            ),
            created_at_ms: now_ms,
            steps,
        };
        out.push(CompiledPhotoshopAction {
            set_name: set_name.clone(),
            name: action_name,
            skill,
            total_steps: mapped_steps + unsupported_steps,
            mapped_steps,
            unsupported_steps,
            report,
        });
    }

    if out.is_empty() {
        return Err("No readable actions found in .atn file".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    mod generated_interchange;

    fn example_atn(radius: f64) -> Vec<u8> {
        let mut atn = Vec::new();
        atn.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut atn, "Editorial Retouch");
        atn.push(1);
        atn.extend_from_slice(&1u32.to_be_bytes()); // 1 action
        atn.extend_from_slice(&0u16.to_be_bytes());
        atn.push(0);
        atn.push(0);
        atn.extend_from_slice(&0u16.to_be_bytes());
        push_unicode_str(&mut atn, "Soft Glow Pass");
        atn.push(1);
        atn.extend_from_slice(&2u32.to_be_bytes()); // 2 items
        // Item 1: GsnB with Rds = 6.5
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"GsnB");
        atn.extend_from_slice(&13u32.to_be_bytes());
        atn.extend_from_slice(b"Gaussian Blur");
        atn.extend_from_slice(&(-1i32).to_be_bytes()); // has descriptor
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "GsnB");
        atn.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut atn, "Rds ");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Pxl");
        atn.extend_from_slice(&radius.to_be_bytes());
        // Item 2: unknown legacy PS op
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"ZpQx");
        atn.extend_from_slice(&10u32.to_be_bytes());
        atn.extend_from_slice(b"Weird Step");
        atn.extend_from_slice(&0i32.to_be_bytes()); // no descriptor
        atn
    }

    fn example_abr(diameter: f64) -> Vec<u8> {
        // Synthetic ABR v6.1 containing an 8BIMdesc block with brush name, diameter, spacing, hardness, scatter
        let mut desc = Vec::new();
        desc.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut desc, "");
        push_key(&mut desc, "null");
        desc.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut desc, "Brsh");
        desc.extend_from_slice(b"VlLs");
        desc.extend_from_slice(&1u32.to_be_bytes());
        desc.extend_from_slice(b"Objc");
        push_unicode_str(&mut desc, "");
        push_key(&mut desc, "brushPreset");
        desc.extend_from_slice(&5u32.to_be_bytes());
        push_test_variance(&mut desc, "szVr", 80.0, true);
        push_key(&mut desc, "useTipDynamics");
        desc.extend_from_slice(b"bool");
        desc.push(0);
        push_key(&mut desc, "Nm  ");
        desc.extend_from_slice(b"TEXT");
        push_unicode_str(&mut desc, "Dry Charcoal Pro");
        push_key(&mut desc, "Sctr");
        desc.extend_from_slice(b"UntF");
        desc.extend_from_slice(b"#Prc");
        desc.extend_from_slice(&42.0f64.to_be_bytes());
        push_key(&mut desc, "Brsh");
        desc.extend_from_slice(b"Objc");
        push_unicode_str(&mut desc, "");
        push_key(&mut desc, "computedBrush");
        desc.extend_from_slice(&3u32.to_be_bytes());
        push_key(&mut desc, "Dmtr");
        desc.extend_from_slice(b"UntF");
        desc.extend_from_slice(b"#Pxl");
        desc.extend_from_slice(&diameter.to_be_bytes());
        push_key(&mut desc, "Spcn");
        desc.extend_from_slice(b"UntF");
        desc.extend_from_slice(b"#Prc");
        desc.extend_from_slice(&15.0f64.to_be_bytes());
        push_key(&mut desc, "Hrdn");
        desc.extend_from_slice(b"UntF");
        desc.extend_from_slice(b"#Prc");
        desc.extend_from_slice(&35.0f64.to_be_bytes());

        let mut abr = Vec::new();
        abr.extend_from_slice(&6u16.to_be_bytes());
        abr.extend_from_slice(&1u16.to_be_bytes());
        abr.extend_from_slice(b"8BIMdesc");
        abr.extend_from_slice(&(desc.len() as u32).to_be_bytes());
        abr.extend_from_slice(&desc);
        abr
    }

    fn push_unicode_str(out: &mut Vec<u8>, s: &str) {
        let u: Vec<u16> = s.encode_utf16().chain(std::iter::once(0u16)).collect();
        out.extend_from_slice(&(u.len() as u32).to_be_bytes());
        for ch in u {
            out.extend_from_slice(&ch.to_be_bytes());
        }
    }

    fn push_key(out: &mut Vec<u8>, k: &str) {
        if k.len() == 4 {
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(k.as_bytes());
        } else {
            out.extend_from_slice(&(k.len() as u32).to_be_bytes());
            out.extend_from_slice(k.as_bytes());
        }
    }

    fn push_rgb_desc(out: &mut Vec<u8>, r: f64, g: f64, b: f64) {
        out.extend_from_slice(b"Objc");
        push_unicode_str(out, "");
        push_key(out, "RGBC");
        out.extend_from_slice(&3u32.to_be_bytes());
        push_key(out, "Rd  ");
        out.extend_from_slice(b"doub");
        out.extend_from_slice(&r.to_be_bytes());
        push_key(out, "Grn ");
        out.extend_from_slice(b"doub");
        out.extend_from_slice(&g.to_be_bytes());
        push_key(out, "Bl  ");
        out.extend_from_slice(b"doub");
        out.extend_from_slice(&b.to_be_bytes());
    }

    #[test]
    fn roundtrips_aco_ase_and_gpl_swatches() {
        let input = vec![
            ImportedSwatch { name: "Electric Cobalt".into(), hex: "#2a71e8".into(), group: Some("Brand".into()), space: "RGB".into() },
            ImportedSwatch { name: "Coral Signal".into(), hex: "#f06449".into(), group: Some("Brand".into()), space: "RGB".into() },
            ImportedSwatch { name: "Deep Obsidian".into(), hex: "#10141c".into(), group: Some("Brand".into()), space: "RGB".into() },
        ];

        let aco = encode_aco_bytes(&input);
        let aco_parsed = parse_aco_bytes(&aco, "TestACO").expect("parse aco");
        assert_eq!(aco_parsed.swatches.len(), 3);
        assert_eq!(aco_parsed.swatches[0].name, "Electric Cobalt");
        assert_eq!(aco_parsed.swatches[0].hex, "#2a71e8");
        assert_eq!(aco_parsed.swatches[1].hex, "#f06449");

        let ase = encode_ase_bytes("Studio Pack", &input);
        let ase_parsed = parse_ase_bytes(&ase, "TestASE").expect("parse ase");
        assert_eq!(ase_parsed.swatches.len(), 3);
        assert_eq!(ase_parsed.swatches[0].group.as_deref(), Some("Studio Pack"));
        assert_eq!(ase_parsed.swatches[2].hex, "#10141c");

        let gpl = encode_gpl_text("NeuralChroma", &input);
        let gpl_parsed = parse_gpl_text(&gpl, "Fallback").expect("parse gpl");
        assert_eq!(gpl_parsed.name, "NeuralChroma");
        assert_eq!(gpl_parsed.swatches.len(), 3);
        assert_eq!(gpl_parsed.swatches[1].name, "Coral Signal");
    }

    #[test]
    fn roundtrips_lightroom_xmp_preset_with_hsl_and_curve() {
        let sample_xmp = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
         <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
          <rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
            crs:Exposure2012="+0.65"
            crs:Contrast2012="+22"
            crs:Highlights2012="-35"
            crs:Shadows2012="+40"
            crs:Clarity2012="+18"
            crs:Dehaze="+14"
            crs:Vibrance="+25"
            crs:IncrementalTemperature="+12"
            crs:HueAdjustmentOrange="-8"
            crs:SaturationAdjustmentBlue="-30"
            crs:LuminanceAdjustmentAqua="+15"
            crs:SplitToningShadowHue="215"
            crs:SplitToningShadowSaturation="35"
            crs:SplitToningHighlightHue="42"
            crs:SplitToningHighlightSaturation="28">
           <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Kodak Portra Editorial</rdf:li></rdf:Alt></crs:Name>
           <crs:ToneCurvePV2012><rdf:Seq>
            <rdf:li>0, 12</rdf:li>
            <rdf:li>128, 138</rdf:li>
            <rdf:li>255, 245</rdf:li>
           </rdf:Seq></crs:ToneCurvePV2012>
          </rdf:Description>
         </rdf:RDF>
        </x:xmpmeta>"#;

        let parsed = parse_xmp_text(sample_xmp, "Fallback").expect("parse xmp");
        assert_eq!(parsed.name, "Kodak Portra Editorial");
        assert!((parsed.exposure - 0.65).abs() < 0.001);
        assert_eq!(parsed.contrast, 22.0);
        assert_eq!(parsed.dehaze, 14.0);
        assert_eq!(parsed.hsl["orange"].h, -8.0);
        assert_eq!(parsed.hsl["blue"].s, -30.0);
        assert_eq!(parsed.hsl["aqua"].l, 15.0);
        assert_eq!(parsed.tone_curve.len(), 3);
        assert!(parsed.split_strength > 0.3);

        let exported = encode_xmp_preset(&parsed);
        let reparsed = parse_xmp_text(&exported, "Fallback2").expect("reparse exported xmp");
        assert_eq!(reparsed.name, "Kodak Portra Editorial");
        assert!((reparsed.exposure - 0.65).abs() < 0.01);
        assert_eq!(reparsed.hsl["blue"].s, -30.0);
        assert_eq!(reparsed.tone_curve.len(), 3);
    }

    #[test]
    fn parses_grd_v5_asl_v2_pat_v1_and_atn_v16_cleanly() {
        // 1. Synthetic .grd v5 descriptor
        let mut grd = Vec::new();
        grd.extend_from_slice(b"8BGR");
        grd.extend_from_slice(&5u16.to_be_bytes());
        grd.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut grd, "");
        push_key(&mut grd, "null");
        grd.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut grd, "GrdL");
        grd.extend_from_slice(b"VlLs");
        grd.extend_from_slice(&1u32.to_be_bytes());
        // Single Grad object
        grd.extend_from_slice(b"Objc");
        push_unicode_str(&mut grd, "Gradient");
        push_key(&mut grd, "Grdn");
        grd.extend_from_slice(&2u32.to_be_bytes());
        push_key(&mut grd, "Nm  ");
        grd.extend_from_slice(b"TEXT");
        push_unicode_str(&mut grd, "Cyber Sunset");
        push_key(&mut grd, "Clrs");
        grd.extend_from_slice(b"VlLs");
        grd.extend_from_slice(&2u32.to_be_bytes());
        for (loc, (rv, gv, bv)) in [(0i32, (255.0, 0.0, 128.0)), (4096i32, (0.0, 220.0, 255.0))] {
            grd.extend_from_slice(b"Objc");
            push_unicode_str(&mut grd, "");
            push_key(&mut grd, "Clrt");
            grd.extend_from_slice(&2u32.to_be_bytes());
            push_key(&mut grd, "Clr ");
            push_rgb_desc(&mut grd, rv, gv, bv);
            push_key(&mut grd, "Lctn");
            grd.extend_from_slice(b"long");
            grd.extend_from_slice(&loc.to_be_bytes());
        }
        let grads = parse_grd_bytes(&grd, "Test").expect("parse grd");
        assert_eq!(grads.len(), 1);
        assert_eq!(grads[0].name, "Cyber Sunset");
        assert_eq!(grads[0].stops[0].hex, "#ff0080");
        assert_eq!(grads[0].stops[1].hex, "#00dcff");

        // 2. Synthetic .asl v2 with Drop Shadow + Stroke
        let mut asl = Vec::new();
        asl.extend_from_slice(&2u16.to_be_bytes());
        asl.extend_from_slice(b"8BSL");
        asl.extend_from_slice(&3u16.to_be_bytes());
        asl.extend_from_slice(&0u32.to_be_bytes()); // empty patterns
        asl.extend_from_slice(&1u32.to_be_bytes()); // 1 style
        let mut sblk = Vec::new();
        sblk.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut sblk, "");
        push_key(&mut sblk, "Styl");
        sblk.extend_from_slice(&2u32.to_be_bytes());
        push_key(&mut sblk, "Nm  ");
        sblk.extend_from_slice(b"TEXT");
        push_unicode_str(&mut sblk, "Neon Card Glow");
        push_key(&mut sblk, "Lefx");
        sblk.extend_from_slice(b"Objc");
        push_unicode_str(&mut sblk, "");
        push_key(&mut sblk, "Lefx");
        sblk.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut sblk, "DrSh");
        sblk.extend_from_slice(b"Objc");
        push_unicode_str(&mut sblk, "");
        push_key(&mut sblk, "DrSh");
        sblk.extend_from_slice(&3u32.to_be_bytes());
        push_key(&mut sblk, "enab");
        sblk.extend_from_slice(b"bool");
        sblk.push(1);
        push_key(&mut sblk, "blur");
        sblk.extend_from_slice(b"UntF");
        sblk.extend_from_slice(b"#Pxl");
        sblk.extend_from_slice(&24.0f64.to_be_bytes());
        push_key(&mut sblk, "Clr ");
        push_rgb_desc(&mut sblk, 16.0, 32.0, 64.0);
        asl.extend_from_slice(&(sblk.len() as u32).to_be_bytes());
        asl.extend_from_slice(&sblk);
        let styles = parse_asl_bytes(&asl, "TestASL").expect("parse asl");
        assert_eq!(styles.len(), 1);
        assert_eq!(styles[0].name, "Neon Card Glow");
        assert_eq!(styles[0].styles["dropShadow"]["enabled"], json!(true));
        assert_eq!(styles[0].styles["dropShadow"]["blur"], json!(24.0));
        assert_eq!(styles[0].styles["dropShadow"]["color"], json!("#102040"));

        // 3. Synthetic .pat v1 4x4 RGB tile
        let mut pat = Vec::new();
        pat.extend_from_slice(b"8BPT");
        pat.extend_from_slice(&1u16.to_be_bytes());
        pat.extend_from_slice(&1u32.to_be_bytes()); // count
        pat.extend_from_slice(&1u32.to_be_bytes()); // pat ver
        pat.extend_from_slice(&3u32.to_be_bytes()); // RGB
        pat.extend_from_slice(&4u16.to_be_bytes()); // h
        pat.extend_from_slice(&4u16.to_be_bytes()); // w
        push_unicode_str(&mut pat, "Checker Tile");
        pat.push(4);
        pat.extend_from_slice(b"pt01");
        let mut vma = Vec::new();
        vma.extend_from_slice(&0i32.to_be_bytes());
        vma.extend_from_slice(&0i32.to_be_bytes());
        vma.extend_from_slice(&4i32.to_be_bytes());
        vma.extend_from_slice(&4i32.to_be_bytes());
        vma.extend_from_slice(&3u32.to_be_bytes());
        for fill in [255u8, 128u8, 64u8] {
            vma.extend_from_slice(&1u32.to_be_bytes()); // written
            let mut ch = Vec::new();
            ch.extend_from_slice(&8u32.to_be_bytes());
            ch.extend_from_slice(&0i32.to_be_bytes());
            ch.extend_from_slice(&0i32.to_be_bytes());
            ch.extend_from_slice(&4i32.to_be_bytes());
            ch.extend_from_slice(&4i32.to_be_bytes());
            ch.extend_from_slice(&8u16.to_be_bytes());
            ch.push(0); // uncompressed
            ch.extend_from_slice(&vec![fill; 16]);
            vma.extend_from_slice(&(ch.len() as u32).to_be_bytes());
            vma.extend_from_slice(&ch);
        }
        pat.extend_from_slice(&3u32.to_be_bytes()); // vma ver
        pat.extend_from_slice(&(vma.len() as u32).to_be_bytes());
        pat.extend_from_slice(&vma);
        let pats = parse_pat_bytes(&pat, "TestPat").expect("parse pat");
        assert_eq!(pats.len(), 1);
        assert_eq!(pats[0].name, "Checker Tile");
        assert_eq!((pats[0].width, pats[0].height), (4, 4));
        assert!(pats[0].data_url.starts_with("data:image/png;base64,"));

        // 4. Synthetic .atn v16 action with 1 mapped step (Gaussian Blur) + 1 unmapped step
        let atn = example_atn(6.5);
        let actions = parse_atn_bytes(&atn, "TestATN").expect("parse atn");
        assert_eq!(actions.len(), 1);
        assert_eq!(actions[0].name, "Soft Glow Pass");
        assert_eq!(actions[0].mapped_steps, 1);
        assert_eq!(actions[0].unsupported_steps, 1);
        assert_eq!(actions[0].skill.steps[0].command, "filter.commitLive");
        assert_eq!(actions[0].skill.steps[0].arguments["properties"]["stdDevX"], json!(6.5));

        // 5. Malformed truncated bytes must NEVER panic!
        assert!(parse_aco_bytes(&[0, 2, 255, 255, 0], "bad").is_err());
        assert!(parse_ase_bytes(b"ASEF\x00\x01\x00\x00\xff\xff\xff\xff", "bad").is_err());
        assert!(parse_grd_bytes(b"8BGR\x00\x05\x00\x00", "bad").is_err());
        assert!(parse_asl_bytes(b"\x00\x028BSL\x00\x03\xff\xff\xff\xff", "bad").is_err());
        assert!(parse_atn_bytes(b"\x00\x00\x00\x10\x00\x00", "bad").is_err());
    }

    #[test]
    fn parses_abr_v6_with_desc_brush_dynamics() {
        let abr = example_abr(84.0);
        let dir = tempfile::tempdir().unwrap();
        let tmp = dir.path().join("test.abr");
        std::fs::write(&tmp, &abr).unwrap();
        let presets = parse_abr_presets_full(&tmp).expect("parse v6 abr");
        let _ = std::fs::remove_file(&tmp);
        assert_eq!(presets.len(), 1);
        assert_eq!(presets[0].name, "Dry Charcoal Pro");
        assert!(!presets[0].pressure_size);
        assert_eq!(presets[0].size_jitter, 0.0);
        assert!((presets[0].diameter - 84.0).abs() < 0.01);
        assert!((presets[0].spacing - 0.15).abs() < 0.01);
        assert!((presets[0].hardness - 35.0).abs() < 0.01);
        assert!((presets[0].scatter - 42.0).abs() < 0.01);
        assert!(presets[0].data_url.starts_with("data:image/png;base64,"));
        assert!(!presets[0].sampled);
        assert!(presets[0].mask.is_none());
    }

    fn push_test_variance(out: &mut Vec<u8>, key: &str, jitter: f64, pressure: bool) {
        push_key(out, key);
        out.extend_from_slice(b"Objc");
        push_unicode_str(out, "");
        push_key(out, "Vrnc");
        out.extend_from_slice(&2u32.to_be_bytes());
        push_key(out, "jitter");
        out.extend_from_slice(b"doub");
        out.extend_from_slice(&jitter.to_be_bytes());
        push_key(out, "bVTy");
        if pressure {
            out.extend_from_slice(b"long");
            out.extend_from_slice(&2i32.to_be_bytes());
        } else {
            out.extend_from_slice(b"bool");
            out.push(0);
        }
    }

    #[test]
    fn abr_v6_sampled_preset_carries_true_mask_and_pressure_flags() {
        // Non-circular 4x2 tip: opaque left half, transparent right half.
        let pixels: Vec<u8> = vec![255, 255, 0, 0, 255, 255, 0, 0];
        let mut tip = Vec::new();
        tip.push(36u8);
        tip.extend_from_slice(b"78901234-0123-4567-8901-123456789abc");
        tip.extend_from_slice(&[0u8; 10]); // subver-1 tip header
        tip.extend_from_slice(&0i32.to_be_bytes()); // top
        tip.extend_from_slice(&0i32.to_be_bytes()); // left
        tip.extend_from_slice(&2i32.to_be_bytes()); // bottom
        tip.extend_from_slice(&4i32.to_be_bytes()); // right
        tip.extend_from_slice(&8u16.to_be_bytes()); // 8-bit
        tip.push(0u8); // raw
        tip.extend_from_slice(&pixels);
        let mut samp_sec = Vec::new();
        samp_sec.extend_from_slice(&(tip.len() as u32).to_be_bytes());
        samp_sec.extend_from_slice(&tip);
        while samp_sec.len() % 4 != 0 {
            samp_sec.push(0);
        }

        let mut item = Vec::new();
        item.extend_from_slice(b"Objc");
        push_unicode_str(&mut item, "");
        push_key(&mut item, "brushPreset");
        item.extend_from_slice(&5u32.to_be_bytes());
        push_key(&mut item, "Nm  ");
        item.extend_from_slice(b"TEXT");
        push_unicode_str(&mut item, "Half Block");
        push_key(&mut item, "Brsh");
        item.extend_from_slice(b"Objc");
        push_unicode_str(&mut item, "");
        push_key(&mut item, "sampledBrush");
        item.extend_from_slice(&3u32.to_be_bytes());
        push_key(&mut item, "Dmtr");
        item.extend_from_slice(b"UntF");
        item.extend_from_slice(b"#Pxl");
        item.extend_from_slice(&48.0f64.to_be_bytes());
        push_key(&mut item, "Spcn");
        item.extend_from_slice(b"UntF");
        item.extend_from_slice(b"#Prc");
        item.extend_from_slice(&25.0f64.to_be_bytes());
        push_key(&mut item, "sampledData");
        item.extend_from_slice(b"TEXT");
        push_unicode_str(&mut item, "78901234-0123-4567-8901-123456789abc");
        push_test_variance(&mut item, "scatterDynamics", 150.0, false);
        push_test_variance(&mut item, "szVr", 30.0, true);
        push_test_variance(&mut item, "opVr", 40.0, true);

        let mut ghost = Vec::new();
        ghost.extend_from_slice(b"Objc");
        push_unicode_str(&mut ghost, "");
        push_key(&mut ghost, "brushPreset");
        ghost.extend_from_slice(&2u32.to_be_bytes());
        push_key(&mut ghost, "Nm  ");
        ghost.extend_from_slice(b"TEXT");
        push_unicode_str(&mut ghost, "Ghost Tip");
        push_key(&mut ghost, "Brsh");
        ghost.extend_from_slice(b"Objc");
        push_unicode_str(&mut ghost, "");
        push_key(&mut ghost, "sampledBrush");
        ghost.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut ghost, "sampledData");
        ghost.extend_from_slice(b"TEXT");
        push_unicode_str(&mut ghost, "missing-tip");

        let mut desc = Vec::new();
        desc.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut desc, "");
        push_key(&mut desc, "null");
        desc.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut desc, "Brsh");
        desc.extend_from_slice(b"VlLs");
        desc.extend_from_slice(&2u32.to_be_bytes());
        desc.extend_from_slice(&item);
        desc.extend_from_slice(&ghost);

        let mut abr = Vec::new();
        abr.extend_from_slice(&6u16.to_be_bytes());
        abr.extend_from_slice(&1u16.to_be_bytes());
        abr.extend_from_slice(b"8BIMsamp");
        abr.extend_from_slice(&(samp_sec.len() as u32).to_be_bytes());
        abr.extend_from_slice(&samp_sec);
        if samp_sec.len() % 2 == 1 {
            abr.push(0);
        }
        abr.extend_from_slice(b"8BIMdesc");
        abr.extend_from_slice(&(desc.len() as u32).to_be_bytes());
        abr.extend_from_slice(&desc);
        if desc.len() % 2 == 1 {
            abr.push(0);
        }

        let tmp = std::env::temp_dir().join("nc-test-v6-sampled-mask.abr");
        std::fs::write(&tmp, &abr).unwrap();
        let set = parse_abr_presets_with_report(&tmp).expect("parse v6 sampled abr");
        let _ = std::fs::remove_file(&tmp);
        // The ghost preset references a missing tip: skipped, never a circle.
        assert_eq!(set.total_in_file, 2);
        assert_eq!(set.brushes.len(), 1);
        assert!(set.warning.as_deref().unwrap_or("").contains("skipped"));
        let p = &set.brushes[0];
        assert_eq!(p.name, "Half Block");
        assert!(p.sampled);
        assert_eq!((p.width, p.height), (4, 2));
        assert!((p.diameter - 48.0).abs() < 0.01);
        assert!((p.spacing - 0.25).abs() < 0.01);
        assert_eq!(p.scatter, 150.0);
        assert_eq!((p.size_jitter, p.opacity_jitter), (30.0, 40.0));
        assert!(p.pressure_size);
        assert!(p.pressure_opacity);
        assert!(p.data_url.starts_with("data:image/png;base64,"));
        let mask = crate::agent_server::decode_base64_str(p.mask.as_deref().expect("sampled mask")).unwrap();
        assert_eq!(mask.len(), 8);
        assert_eq!(mask, pixels, "mask must carry the true non-circular tip bytes");
        assert_ne!(mask[0], mask[2]);
    }

    #[test]
    fn pat_parser_survives_malformed_cmyk_and_huge_alloc_and_preserves_alpha_and_warns_on_cap() {
        let build_chan = |w: i32, h: i32, comp: u8, payload: &[u8]| -> Vec<u8> {
            let mut ch = Vec::new();
            ch.extend_from_slice(&8u32.to_be_bytes()); // pixel depth
            ch.extend_from_slice(&0i32.to_be_bytes()); // top
            ch.extend_from_slice(&0i32.to_be_bytes()); // left
            ch.extend_from_slice(&h.to_be_bytes()); // bottom
            ch.extend_from_slice(&w.to_be_bytes()); // right
            ch.extend_from_slice(&8u16.to_be_bytes()); // depth16
            ch.push(comp);
            ch.extend_from_slice(payload);
            ch
        };

        // 1. Malformed CMYK .pat with short plane 1 (1x1 inside 4x3) must NEVER panic
        let mut vma_cmyk = Vec::new();
        vma_cmyk.extend_from_slice(&0i32.to_be_bytes());
        vma_cmyk.extend_from_slice(&0i32.to_be_bytes());
        vma_cmyk.extend_from_slice(&3i32.to_be_bytes());
        vma_cmyk.extend_from_slice(&4i32.to_be_bytes());
        vma_cmyk.extend_from_slice(&4u32.to_be_bytes());
        for (cw, ch_h, fill) in [(4, 3, vec![9u8; 12]), (1, 1, vec![9u8; 1]), (4, 3, vec![9u8; 12]), (4, 3, vec![9u8; 12])] {
            let chan = build_chan(cw, ch_h, 0, &fill);
            vma_cmyk.extend_from_slice(&1u32.to_be_bytes());
            vma_cmyk.extend_from_slice(&(chan.len() as u32).to_be_bytes());
            vma_cmyk.extend_from_slice(&chan);
        }
        let mut pat_cmyk = Vec::new();
        pat_cmyk.extend_from_slice(b"8BPT");
        pat_cmyk.extend_from_slice(&1u16.to_be_bytes());
        pat_cmyk.extend_from_slice(&1u32.to_be_bytes());
        pat_cmyk.extend_from_slice(&1u32.to_be_bytes());
        pat_cmyk.extend_from_slice(&4u32.to_be_bytes()); // CMYK
        pat_cmyk.extend_from_slice(&3u16.to_be_bytes());
        pat_cmyk.extend_from_slice(&4u16.to_be_bytes());
        push_unicode_str(&mut pat_cmyk, "bad-cmyk");
        pat_cmyk.push(3);
        pat_cmyk.extend_from_slice(b"id1");
        pat_cmyk.extend_from_slice(&3u32.to_be_bytes());
        pat_cmyk.extend_from_slice(&(vma_cmyk.len() as u32).to_be_bytes());
        pat_cmyk.extend_from_slice(&vma_cmyk);
        assert!(parse_pat_bytes(&pat_cmyk, "bad").is_err());

        // 2. Hostile 17 GB PackBits row-count request (cb = 0x7f000003) must reject instantly without OOM
        let mut vma_bomb = Vec::new();
        vma_bomb.extend_from_slice(&0i32.to_be_bytes());
        vma_bomb.extend_from_slice(&0i32.to_be_bytes());
        vma_bomb.extend_from_slice(&3i32.to_be_bytes());
        vma_bomb.extend_from_slice(&4i32.to_be_bytes());
        vma_bomb.extend_from_slice(&3u32.to_be_bytes());
        let huge_chan = build_chan(4, 0x7f00_0003, 1, &[0, 5, 0, 5]);
        vma_bomb.extend_from_slice(&1u32.to_be_bytes());
        vma_bomb.extend_from_slice(&(huge_chan.len() as u32).to_be_bytes());
        vma_bomb.extend_from_slice(&huge_chan);
        let mut pat_bomb = Vec::new();
        pat_bomb.extend_from_slice(b"8BPT");
        pat_bomb.extend_from_slice(&1u16.to_be_bytes());
        pat_bomb.extend_from_slice(&1u32.to_be_bytes());
        pat_bomb.extend_from_slice(&1u32.to_be_bytes());
        pat_bomb.extend_from_slice(&3u32.to_be_bytes());
        pat_bomb.extend_from_slice(&3u16.to_be_bytes());
        pat_bomb.extend_from_slice(&4u16.to_be_bytes());
        push_unicode_str(&mut pat_bomb, "oom-bomb");
        pat_bomb.push(3);
        pat_bomb.extend_from_slice(b"id2");
        pat_bomb.extend_from_slice(&3u32.to_be_bytes());
        pat_bomb.extend_from_slice(&(vma_bomb.len() as u32).to_be_bytes());
        pat_bomb.extend_from_slice(&vma_bomb);
        assert!(parse_pat_bytes(&pat_bomb, "bomb").is_err());

        // 3. Real Photoshop transparent RGB .pat (24 color slots + empty user mask slot 24 + alpha at slot 25)
        let mut vma_alpha = Vec::new();
        vma_alpha.extend_from_slice(&0i32.to_be_bytes());
        vma_alpha.extend_from_slice(&0i32.to_be_bytes());
        vma_alpha.extend_from_slice(&2i32.to_be_bytes());
        vma_alpha.extend_from_slice(&2i32.to_be_bytes());
        vma_alpha.extend_from_slice(&24u32.to_be_bytes()); // n_channels_max = 24
        for val in [200u8, 100u8, 50u8] {
            let chan = build_chan(2, 2, 0, &[val; 4]);
            vma_alpha.extend_from_slice(&1u32.to_be_bytes());
            vma_alpha.extend_from_slice(&(chan.len() as u32).to_be_bytes());
            vma_alpha.extend_from_slice(&chan);
        }
        // 21 empty color slots + 1 empty user mask slot = 88 zero bytes (matches GIMP gimppattern-load.c!)
        for _ in 0..22 {
            vma_alpha.extend_from_slice(&0u32.to_be_bytes());
        }
        // Slot 25: transparency/alpha channel with alpha = 64
        let alpha_ch = build_chan(2, 2, 0, &[64u8; 4]);
        vma_alpha.extend_from_slice(&1u32.to_be_bytes());
        vma_alpha.extend_from_slice(&(alpha_ch.len() as u32).to_be_bytes());
        vma_alpha.extend_from_slice(&alpha_ch);

        let mut pat_alpha = Vec::new();
        pat_alpha.extend_from_slice(b"8BPT");
        pat_alpha.extend_from_slice(&1u16.to_be_bytes());
        pat_alpha.extend_from_slice(&1u32.to_be_bytes());
        pat_alpha.extend_from_slice(&1u32.to_be_bytes());
        pat_alpha.extend_from_slice(&3u32.to_be_bytes()); // RGB
        pat_alpha.extend_from_slice(&2u16.to_be_bytes());
        pat_alpha.extend_from_slice(&2u16.to_be_bytes());
        push_unicode_str(&mut pat_alpha, "$$$/Presets/Patterns/GlassTile=Glass Tile");
        pat_alpha.push(4);
        pat_alpha.extend_from_slice(b"id-a");
        pat_alpha.extend_from_slice(&3u32.to_be_bytes());
        pat_alpha.extend_from_slice(&(vma_alpha.len() as u32).to_be_bytes());
        pat_alpha.extend_from_slice(&vma_alpha);

        let parsed_alpha = parse_pat_bytes_with_report(&pat_alpha, "fallback").expect("parse alpha pat");
        assert_eq!(parsed_alpha.patterns.len(), 1);
        assert_eq!(parsed_alpha.patterns[0].name, "Glass Tile"); // localization prefix stripped!
        let b64 = parsed_alpha.patterns[0].data_url.strip_prefix("data:image/png;base64,").unwrap();
        let png_bytes = crate::agent_server::decode_base64_str(b64).expect("decode b64");
        let img = image::load_from_memory(&png_bytes).expect("decode png").to_rgba8();
        assert_eq!(img.get_pixel(0, 0).0, [200, 100, 50, 64], "Pattern alpha channel must be preserved!");

        // 4. Cap raised above 64 (70 patterns all import) + explicit warning when declared > 512
        let mut pat_many = Vec::new();
        pat_many.extend_from_slice(b"8BPT");
        pat_many.extend_from_slice(&1u16.to_be_bytes());
        pat_many.extend_from_slice(&70u32.to_be_bytes());
        let pat_body_start = 10;
        let single_entry = &pat_alpha[pat_body_start..];
        for _ in 0..70 {
            pat_many.extend_from_slice(single_entry);
        }
        let many_report = parse_pat_bytes_with_report(&pat_many, "many").expect("parse 70 patterns");
        assert_eq!(many_report.patterns.len(), 70);
        assert!(many_report.warning.is_none());

        // Over-cap header emits non-empty warning
        pat_many[6..10].copy_from_slice(&600u32.to_be_bytes());
        let capped_report = parse_pat_bytes_with_report(&pat_many, "capped").expect("parse capped");
        assert!(capped_report.warning.is_some());
    }

    #[test]
    fn atn_selection_and_crop_steps() {
        let px=|n| AdbValue::UnitFloat{unit:"#Pxl".into(),value:n};
        let obj=|fields|AdbValue::Objc{class_name:String::new(),class_id:String::new(),fields};
        let reference = |class: &[u8; 4]| {
            let mut buf = b"obj \0\0\0\x01prop\0\0\0\0\0\0\0\0".to_vec();
            buf.extend(class);
            buf.extend(b"\0\0\0\0fsel");
            read_descriptor_value(&mut BeReader::new(&buf), 0).unwrap()
        };
        for (value, command) in [("Al  ", "select.all"), ("None", "select.clear")] {
            let ordinal = AdbValue::Enum { type_id: "Ordn".into(), value: value.into() };
            let set = |class| obj(HashMap::from([
                ("null".into(), reference(class)), ("T   ".into(), ordinal.clone())
            ]));
            assert_eq!(map_ps_action_item("setd", "Set", Some(&set(b"Chnl"))).unwrap().0.command, command);
            assert!(map_ps_action_item("setd", "Set", Some(&set(b"Lyr "))).is_err());
        }
        let rect=obj(HashMap::from([("Top ".into(),px(6.)),("Left".into(),px(8.)),("Rght".into(),px(28.)),("Btom".into(),px(60.))]));
        let crop=obj(HashMap::from([("T   ".into(),rect)]));
        assert_eq!(map_ps_action_item("Crop","Crop",Some(&crop)).unwrap().0.arguments,json!({"x":8,"y":6,"width":20,"height":54,"deletePixels":false}));
        for (key,mode) in [("Expn","grow"),("Cntc","shrink"),("Fthr","feather"),("Brdr","border"),("Smth","smooth")] {
            let param=obj(HashMap::from([("Rds ".into(),px(7.))]));
            let (step,_)=map_ps_action_item(key,key,Some(&param)).unwrap();
            assert_eq!(step.arguments["mode"],mode);
            assert!(map_ps_action_item(key,key,None).is_err());
        }
    }

    #[test]
    fn atn_extra_filter_mappings() {
        for (key,op) in [("MtnB","gegl:motion-blur-linear"),("Mdn ","gegl:median-blur"),
            ("Mnm ","gegl:median-blur"),("Mxm ","gegl:median-blur"),("Pstr","gimp:posterize"),
            ("Thrs","gimp:threshold"),("HghP","gegl:high-pass"),("Msc ","gegl:pixelize")] {
            let (step,_) = map_ps_action_item(key,key,None).unwrap();
            assert_eq!(step.arguments["operation"],op);
            assert_eq!(step.command,"filter.commitLive");
        }
    }

    #[test]
    fn atn_parser_handles_idnt_indx_unfl_obar_rejects_desync_and_fixes_imgs_rtte() {
        let mut atn = Vec::new();
        atn.extend_from_slice(&16u32.to_be_bytes());
        push_unicode_str(&mut atn, "$$$/Actions/Frames/SetName=Frames");
        atn.push(1);
        atn.extend_from_slice(&2u32.to_be_bytes()); // 2 actions

        // Action 1: 4 items — (1) Idnt+indx+UnFl+ObAr descriptor, (2) ImgS 50%, (3) Rtte 45 deg, (4) Rtte -90 deg
        atn.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        push_unicode_str(&mut atn, "$$$/Actions/Frames/WoodFrame=Wood Frame");
        atn.push(1);
        atn.extend_from_slice(&4u32.to_be_bytes());

        // Step 1: Select with obj (Idnt + indx) + UnFl + ObAr (no desync!)
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"slct");
        atn.extend_from_slice(&6u32.to_be_bytes());
        atn.extend_from_slice(b"Select");
        atn.extend_from_slice(&(-1i32).to_be_bytes());
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "slct");
        atn.extend_from_slice(&3u32.to_be_bytes()); // 3 fields: null(obj ), Pts(UnFl), Arr(ObAr)
        push_key(&mut atn, "null");
        atn.extend_from_slice(b"obj ");
        atn.extend_from_slice(&2u32.to_be_bytes()); // 2 refs: Idnt + indx
        atn.extend_from_slice(b"Idnt");
        push_unicode_str(&mut atn, "Layer");
        push_key(&mut atn, "Lyr ");
        atn.extend_from_slice(&42i32.to_be_bytes());
        atn.extend_from_slice(b"indx");
        push_unicode_str(&mut atn, "Channel");
        push_key(&mut atn, "Chnl");
        atn.extend_from_slice(&1i32.to_be_bytes());
        push_key(&mut atn, "Pts ");
        atn.extend_from_slice(b"UnFl");
        atn.extend_from_slice(b"#Pxl");
        atn.extend_from_slice(&2u32.to_be_bytes());
        atn.extend_from_slice(&10.0f64.to_be_bytes());
        atn.extend_from_slice(&20.0f64.to_be_bytes());
        push_key(&mut atn, "Arr ");
        atn.extend_from_slice(b"ObAr");
        atn.extend_from_slice(&1u32.to_be_bytes()); // items_count
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "Pnt ");
        atn.extend_from_slice(&1u32.to_be_bytes()); // 1 key inside ObAr
        push_key(&mut atn, "Hrzn");
        atn.extend_from_slice(b"UnFl");
        atn.extend_from_slice(b"#Prc");
        atn.extend_from_slice(&1u32.to_be_bytes());
        atn.extend_from_slice(&50.0f64.to_be_bytes());

        // Step 2: ImgS with 50% (#Prc) — MUST NOT map to 50x50 px!
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"ImgS");
        atn.extend_from_slice(&10u32.to_be_bytes());
        atn.extend_from_slice(b"Image Size");
        atn.extend_from_slice(&(-1i32).to_be_bytes());
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "ImgS");
        atn.extend_from_slice(&2u32.to_be_bytes());
        push_key(&mut atn, "Wdth");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Prc");
        atn.extend_from_slice(&50.0f64.to_be_bytes());
        push_key(&mut atn, "Hght");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Prc");
        atn.extend_from_slice(&50.0f64.to_be_bytes());

        // Step 3: Rtte with 45 deg — MUST NOT map to 90 deg!
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"Rtte");
        atn.extend_from_slice(&6u32.to_be_bytes());
        atn.extend_from_slice(b"Rotate");
        atn.extend_from_slice(&(-1i32).to_be_bytes());
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "Rtte");
        atn.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut atn, "Angl");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Ang");
        atn.extend_from_slice(&45.0f64.to_be_bytes());

        // Step 4: Rtte with -90 deg — MUST map to 270 deg!
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"Rtte");
        atn.extend_from_slice(&6u32.to_be_bytes());
        atn.extend_from_slice(b"Rotate");
        atn.extend_from_slice(&(-1i32).to_be_bytes());
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "Rtte");
        atn.extend_from_slice(&1u32.to_be_bytes());
        push_key(&mut atn, "Angl");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Ang");
        atn.extend_from_slice(&(-90.0f64).to_be_bytes());

        // Action 2: proves stream stayed 100% synchronized across Action 1! (ImgS pixel + Invert)
        atn.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
        push_unicode_str(&mut atn, "Second Action");
        atn.push(1);
        atn.extend_from_slice(&2u32.to_be_bytes());
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"ImgS");
        atn.extend_from_slice(&10u32.to_be_bytes());
        atn.extend_from_slice(b"Image Size");
        atn.extend_from_slice(&(-1i32).to_be_bytes());
        push_unicode_str(&mut atn, "");
        push_key(&mut atn, "ImgS");
        atn.extend_from_slice(&2u32.to_be_bytes());
        push_key(&mut atn, "Wdth");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Pxl");
        atn.extend_from_slice(&1200.0f64.to_be_bytes());
        push_key(&mut atn, "Hght");
        atn.extend_from_slice(b"UntF");
        atn.extend_from_slice(b"#Pxl");
        atn.extend_from_slice(&800.0f64.to_be_bytes());
        atn.extend_from_slice(&[0, 1, 0, 0]);
        atn.extend_from_slice(b"long");
        atn.extend_from_slice(b"Invr");
        atn.extend_from_slice(&6u32.to_be_bytes());
        atn.extend_from_slice(b"Invert");
        atn.extend_from_slice(&0i32.to_be_bytes());

        let actions = parse_atn_bytes(&atn, "Fallback").expect("parse multi-action atn");
        assert_eq!(actions.len(), 2, "Both actions must parse without desync");
        assert_eq!(actions[0].set_name, "Frames");
        assert_eq!(actions[0].name, "Wood Frame");
        assert_eq!(actions[0].total_steps, 4);
        assert_eq!(actions[0].mapped_steps, 1, "Only -90 deg rotation should map; 50% scale & 45 deg must be unmapped");
        assert!(!actions[0].report[1].mapped, "50% Image Size must NOT map to 50x50 px");
        assert!(!actions[0].report[2].mapped, "45 deg Rotate must NOT map to 90 deg");
        assert!(actions[0].report[3].mapped);
        assert_eq!(actions[0].skill.steps[0].arguments["degrees"], json!(270));

        assert_eq!(actions[1].name, "Second Action");
        assert_eq!(actions[1].mapped_steps, 2);
        assert_eq!(actions[1].skill.steps[0].arguments["width"], json!(1200));
        assert_eq!(actions[1].skill.steps[0].arguments["height"], json!(800));

        // Corrupt descriptor stream MUST return Err instead of silently emitting binary junk rows
        let mut corrupt = atn.clone();
        // Replace "UnFl" with bogus OSType "XXXX" to force descriptor failure
        let pos = corrupt.windows(4).position(|w| w == b"UnFl").unwrap();
        corrupt[pos..pos + 4].copy_from_slice(b"XXXX");
        assert!(
            parse_atn_bytes(&corrupt, "Corrupt").is_err(),
            "Corrupt descriptor stream must fail with Err instead of emitting garbage rows"
        );
    }

    #[test]
    fn xmp_unescapes_entities_roundtrips_split_tone_hues_and_strips_localization_prefixes() {
        assert_eq!(
            clean_adobe_localized_name("$$$/Presets/Gradients/Blue_01=Blue_01"),
            "Blue_01"
        );
        assert_eq!(clean_adobe_localized_name("Plain Name"), "Plain Name");
        assert_eq!(unescape_xml_entities("A &amp; B &lt;Warm&gt; &quot;Pro&quot; &#39;1&#39;"), "A & B <Warm> \"Pro\" '1'");

        let preset = ImportedXmpPreset {
            name: "Film A & B".into(),
            source_path: None,
            exposure: 0.4,
            contrast: 12.0,
            highlights: -15.0,
            shadows: 20.0,
            whites: 5.0,
            blacks: -8.0,
            clarity: 10.0,
            dehaze: 4.0,
            vibrance: 14.0,
            saturation: -4.0,
            temperature: 8.0,
            tint: -2.0,
            hsl: HashMap::new(),
            split_shadow_hex: "#1e40af".into(), // blue (~226 deg)
            split_high_hex: "#f59e0b".into(),   // amber (~38 deg)
            split_strength: 0.42,
            tone_curve: vec![[0.0, 0.0], [1.0, 1.0]],
            matched_fields: 10,
        };
        let xml = encode_xmp_preset(&preset);
        assert!(xml.contains("Film A &amp; B"));
        assert!(xml.contains("crs:SplitToningShadowHue="));
        assert!(xml.contains("crs:SplitToningHighlightHue="));

        let round = parse_xmp_text(&xml, "fallback").expect("roundtrip xmp");
        assert_eq!(round.name, "Film A & B", "XML entities must decode cleanly on read");
        assert!((round.split_strength - 0.42).abs() < 0.02);
        let orig_sh_hue = rgb_to_hue_deg(0x1e, 0x40, 0xaf);
        let [rs, gs, bs] = hex_to_rgb(&round.split_shadow_hex);
        let rt_sh_hue = rgb_to_hue_deg(rs, gs, bs);
        assert!(
            (orig_sh_hue - rt_sh_hue).abs() < 5.0,
            "Shadow split-tone hue should roundtrip: orig={orig_sh_hue}, got={rt_sh_hue}"
        );
        let orig_hi_hue = rgb_to_hue_deg(0xf5, 0x9e, 0x0b);
        let [rh, gh, bh] = hex_to_rgb(&round.split_high_hex);
        let rt_hi_hue = rgb_to_hue_deg(rh, gh, bh);
        assert!(
            (orig_hi_hue - rt_hi_hue).abs() < 5.0,
            "Highlight split-tone hue should roundtrip: orig={orig_hi_hue}, got={rt_hi_hue}"
        );
    }

    #[test]
    fn fuzz_corpus_dir_survives_all_hostile_inputs_if_env_set() {
        let Ok(dir) = std::env::var("NC_FUZZ_CORPUS_DIR") else {
            return;
        };
        let rd = std::fs::read_dir(&dir).expect("read NC_FUZZ_CORPUS_DIR");
        let mut count = 0usize;
        for entry in rd.filter_map(Result::ok) {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            let t0 = std::time::Instant::now();
            let res_summary = match ext.as_str() {
                "pat" => {
                    let data = std::fs::read(&p).unwrap();
                    format!("{:?}", parse_pat_bytes_with_report(&data, "fuzz").map(|s| (s.patterns.len(), s.warning)))
                }
                "atn" => {
                    let data = std::fs::read(&p).unwrap();
                    format!("{:?}", parse_atn_bytes(&data, "fuzz").map(|v| v.len()))
                }
                "abr" => {
                    format!("{:?}", parse_abr_presets_with_report(&p).map(|s| (s.brushes.len(), s.warning)))
                }
                "grd" => {
                    let data = std::fs::read(&p).unwrap();
                    format!("{:?}", parse_grd_bytes(&data, "fuzz").map(|v| v.len()))
                }
                "asl" => {
                    let data = std::fs::read(&p).unwrap();
                    format!("{:?}", parse_asl_bytes(&data, "fuzz").map(|v| v.len()))
                }
                "aco" | "ase" | "gpl" => {
                    format!("{:?}", import_swatches_from_path(&p).map(|s| s.swatches.len()))
                }
                "xmp" => {
                    format!("{:?}", import_xmp_presets_from_path(&p).map(|v| v.len()))
                }
                _ => continue,
            };
            let elapsed_ms = t0.elapsed().as_millis();
            println!(
                "FUZZ {} ({} B): {} ms -> {}",
                p.file_name().unwrap().to_string_lossy(),
                std::fs::metadata(&p).unwrap().len(),
                elapsed_ms,
                res_summary
            );
            assert!(
                elapsed_ms < 5000,
                "Hostile fuzz input {} took too long ({elapsed_ms} ms)",
                p.display()
            );
            count += 1;
        }
        assert!(count > 0, "Expected at least one fuzz file in NC_FUZZ_CORPUS_DIR");
    }
}
