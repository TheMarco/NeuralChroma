use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const MAX_PSD_DIM: u32 = 30_000;
const MAX_PSB_DIM: u32 = 300_000;
const MAX_PSD_CHANNELS: usize = 56;
const MAX_PSD_LAYERS: usize = 4096;
const MAX_PSD_GROUP_DEPTH: usize = 64;
const MAX_PSD_PIXEL_BUDGET: usize = 256_000_000; // 256 MP safety cap against malformed DoS files

const MAX_PSD_TOTAL_PIXELS: usize = 1_536_000_000;
const MAX_PSD_NO_PAYLOAD_PIXELS: usize = 16_000_000;
const MAX_PSD_SYNTHESIZED_MASK_PIXELS: usize = 64_000_000;
const PSD_MASK_LIMIT: &str = "PSD synthesized mask projection without payload exceeds pixel budget";
const PSD_EMPTY_LAYER_LIMIT: &str = "PSD layer without pixel data exceeds pixel budget";
const MAX_PSD_PADDED_CHANNEL_BYTES: usize = 1_048_576;
const PSD_TINY_FILE_BYTES: usize = 4096;
const MAX_PSD_TINY_FILE_PIXELS: usize = 32_000_000;
static IMPORT_SEQ: AtomicU64 = AtomicU64::new(0);

// Only hostile allocations forbid a bounded merged preview.
#[derive(Debug)]
enum PsdLayerError {
    Decode(String),
    HostileLimit(&'static str),
    CumulativeLimit(&'static str),
}

impl PsdLayerError {
    fn into_message(self) -> String {
        match self {
            Self::HostileLimit(reason) | Self::CumulativeLimit(reason) => reason.to_owned(),
            Self::Decode(reason) => reason,
        }
    }
}

impl From<String> for PsdLayerError {
    fn from(message: String) -> Self {
        Self::Decode(message)
    }
}

impl From<&str> for PsdLayerError {
    fn from(message: &str) -> Self {
        Self::Decode(message.to_owned())
    }
}

fn checked_psd_pixels(w: usize, h: usize) -> Result<usize, PsdLayerError> {
    w.checked_mul(h).filter(|&n| n <= MAX_PSD_PIXEL_BUDGET)
        .ok_or(PsdLayerError::HostileLimit("PSD pixel budget exceeded"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPsdLayer {
    pub id: String,
    pub kind: String, // "layer" | "group"
    pub parent_id: Option<String>,
    pub name: String,
    pub png_path: String,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub artboard:Option<serde_json::Value>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub float_path: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub opacity: f64,
    pub visible: bool,
    pub mode: String,
    pub clipped: bool,
    pub mask_png_path: Option<String>,
    pub mask_disabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector_path: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_source: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_object: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adjustment: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub styles: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub smart_filters: Option<Vec<serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter_mask_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportResult {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alpha_channels: Vec<ImportedAlphaChannel>,
    pub bit_depth: u16,
    pub kind: String, // "raster" | "psd-layers"
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub raster_path: Option<String>,
    pub layers: Vec<ImportedPsdLayer>,
    pub format_label: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dpi_x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dpi_y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icc_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exif_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xmp_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PsdLayerKind {
    Pixel,
    GroupStart, // Photoshop folder header (top of group, lsct type 1)
    GroupEnd,   // Photoshop </Layer group> bounding divider (bottom of group, lsct type 3)
}

#[derive(Debug, Clone)]
pub struct PsdExportMask {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub disabled: bool,
    pub gray: Vec<u8>,
    pub gray16: Option<Vec<u16>>,
}

#[derive(Debug, Clone)]
pub struct PsdExportLayer {
    pub kind: PsdLayerKind,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub opacity: f64,
    pub visible: bool,
    pub mode: String,
    pub clipped: bool,
    /// Interleaved RGBA8, or native-endian linear RGBA float bytes for Lr32.
    pub rgba: Vec<u8>,
    pub rgba16: Option<Vec<u16>>,
    pub mask: Option<PsdExportMask>,
}

#[derive(Debug, Clone, Copy)]
pub struct PsdWriteOptions {
    pub is_psb: bool,
    pub bit_depth: u16, // 8, 16 or 32
    pub dpi_x: f64,
    pub dpi_y: f64,
}

fn crc32(check: crate::vision::Check<'_>, data: &[u8]) -> Result<u32, String> {
    let mut crc: u32 = 0xFFFF_FFFF;
    for (i, &b) in data.iter().enumerate() {
        if i % 65536 == 0 { check()?; }
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    Ok(!crc)
}

fn push_png_chunk(check: crate::vision::Check<'_>, out: &mut Vec<u8>, kind: &[u8; 4], payload: &[u8]) -> Result<(), String> {
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(payload);
    let c = crc32(check, &out[start..])?;
    out.extend_from_slice(&c.to_be_bytes());
    Ok(())
}

/// Compressed standard RGBA8 PNG encoder using fast zlib deflate (reduces PNG payloads 5x-20x).
pub fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    encode_rgba_png_checked(&|| Ok(()), width, height, rgba).expect("in-memory PNG encoding")
}

pub(crate) fn encode_rgba_png_checked(
    check: crate::vision::Check<'_>, width: u32, height: u32, rgba: &[u8],
) -> Result<Vec<u8>, String> {
    check()?;
    let row_bytes = (width as usize).saturating_mul(4);
    let mut raw = Vec::with_capacity((row_bytes + 1).saturating_mul(height as usize));
    for y in 0..(height as usize) {
        check()?;
        raw.push(0u8);
        let row_start = y * row_bytes;
        let row_end = (row_start + row_bytes).min(rgba.len());
        if row_start < row_end {
            raw.extend_from_slice(&rgba[row_start..row_end]);
        }
        if row_end - row_start < row_bytes {
            raw.resize(raw.len() + (row_bytes - (row_end - row_start)), 0);
        }
    }

    let mut enc = ZlibEncoder::new(Vec::with_capacity(raw.len() / 2 + 64), Compression::fast());
    for chunk in raw.chunks(256 * 1024) {
        check()?;
        enc.write_all(chunk).map_err(|e| e.to_string())?;
    }
    let zlib = enc.finish().map_err(|e| e.to_string())?;

    let mut png = Vec::with_capacity(zlib.len() + 64);
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.push(8);
    ihdr.push(6);
    ihdr.push(0);
    ihdr.push(0);
    ihdr.push(0);
    push_png_chunk(check, &mut png, b"IHDR", &ihdr)?;
    push_png_chunk(check, &mut png, b"IDAT", &zlib)?;
    push_png_chunk(check, &mut png, b"IEND", &[])?;
    Ok(png)
}

/// Decodes standard images (PNG, JPEG, WebP, GIF, BMP) in pure Rust across all platforms,
/// with automatic fallback to Apple ImageIO (`neuralchroma-macos-helper`) on macOS for HEIC/RAW/TIFF.
#[cfg(test)]
fn decode_png_to_rgba(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
    decode_image_checked(path, &|| Ok(()))
}

pub(crate) fn decode_image_checked(path: &Path, check: crate::vision::Check<'_>) -> Result<(u32, u32, Vec<u8>), String> {
    check()?;
    if let Ok(img) = image::open(path) {
        check()?;
        let rgba = img.to_rgba8();
        let (w, h) = rgba.dimensions();
        return Ok((w, h, rgba.into_raw()));
    }
    #[cfg(target_os = "macos")]
    {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = std::env::temp_dir().join(format!("neuralchroma-dec-{ts}.rgba"));
        let _cleanup = crate::TempFileGuard(vec![tmp.clone()]);
        let meta = crate::vision::run_macos_helper(check, &[
            "decode-rgba",
            &path.to_string_lossy(),
            &tmp.to_string_lossy(),
        ])?;
        let w = meta.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let h = meta.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let bytes = std::fs::read(&tmp).map_err(|e| format!("Failed reading decoded RGBA: {e}"))?;
        return Ok((w, h, bytes));
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(format!("Failed decoding image at {}", path.display()))
    }
}

/// Zero-dependency standard RGBA8 PNG writer using valid zlib stored blocks.
pub fn write_rgba_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    write_rgba_png_checked(&|| Ok(()), path, width, height, rgba)
}

pub(crate) fn write_rgba_png_checked(
    check: crate::vision::Check<'_>, path: &Path, width: u32, height: u32, rgba: &[u8],
) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("PNG dimensions must be positive".into());
    }
    let expected = (width as usize) * (height as usize) * 4;
    if rgba.len() < expected {
        return Err(format!(
            "RGBA buffer too small: got {}, expected {}",
            rgba.len(),
            expected
        ));
    }
    let png = encode_rgba_png_checked(check, width, height, &rgba[..expected])?;

    fs::write(path, &png).map_err(|e| format!("Failed to write PNG: {e}"))
}

fn packbits_encode(row: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(row.len() + row.len() / 64 + 2);
    let n = row.len();
    let mut i = 0;
    while i < n {
        // Check for run of >= 3 identical bytes
        let mut run_len = 1;
        while i + run_len < n && run_len < 128 && row[i + run_len] == row[i] {
            run_len += 1;
        }
        if run_len >= 3 {
            out.push((257 - run_len) as u8);
            out.push(row[i]);
            i += run_len;
        } else {
            let lit_start = i;
            let mut lit_len = 0;
            while i + lit_len < n && lit_len < 128 {
                if i + lit_len + 2 < n
                    && row[i + lit_len] == row[i + lit_len + 1]
                    && row[i + lit_len] == row[i + lit_len + 2]
                {
                    break;
                }
                lit_len += 1;
            }
            if lit_len == 0 {
                lit_len = 1;
            }
            out.push((lit_len - 1) as u8);
            out.extend_from_slice(&row[lit_start..lit_start + lit_len]);
            i += lit_len;
        }
    }
    out
}

fn packbits_decode(src: &[u8], expected: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < src.len() && out.len() < expected {
        let header = src[i] as i8;
        i += 1;
        if header >= 0 {
            let count = (header as usize) + 1;
            let end = (i + count).min(src.len());
            let take = (expected - out.len()).min(end - i);
            out.extend_from_slice(&src[i..i + take]);
            i = end;
        } else if header != -128 {
            let count = (1 - (header as i32)) as usize;
            if i >= src.len() {
                break;
            }
            let val = src[i];
            i += 1;
            out.resize((out.len() + count).min(expected), val);
        }
    }
    out
}

// Canonical GimpLayerMode nicknames, shared by both directions and the live worker test.
pub(crate) const PSD_MODES: &[([u8; 4], &str)] = &[
    (*b"norm", "normal"),
    (*b"pass", "pass-through"),
    (*b"mul ", "multiply"),
    (*b"scrn", "screen"),
    (*b"over", "overlay"),
    (*b"dark", "darken-only"),
    (*b"lite", "lighten-only"),
    (*b"diff", "difference"),
    (*b"smud", "exclusion"),
    (*b"sLit", "softlight"),
    (*b"hLit", "hardlight"),
    (*b"vLit", "vivid-light"),
    (*b"lLit", "linear-light"),
    (*b"pLit", "pin-light"),
    (*b"div ", "dodge"),
    (*b"idiv", "burn"),
    (*b"lbrn", "linear-burn"),
    (*b"hue ", "hsv-hue"),
    (*b"sat ", "hsv-saturation"),
    (*b"colr", "hsl-color"),
    (*b"lum ", "lch-lightness"),
    (*b"diss", "dissolve"),
    (*b"lddg", "addition"),
    (*b"dkCl", "luma-darken-only"),
    (*b"lgCl", "luma-lighten-only"),
    (*b"hMix", "hard-mix"),
    (*b"fsub", "subtract"),
    (*b"fdiv", "divide"),
];

fn gimp_mode_to_psd_key(mode: &str) -> [u8; 4] {
    let mode = match mode.strip_suffix("-legacy").unwrap_or(mode) {
        "hsl-hue" | "lch-hue" => "hsv-hue",
        "hsl-saturation" | "lch-chroma" => "hsv-saturation",
        "lch-color" => "hsl-color",
        "hsv-value" | "luminance" => "lch-lightness",
        nick => nick,
    };
    PSD_MODES.iter().find(|(_, nick)| *nick == mode).map_or(*b"norm", |(key, _)| *key)
}

fn psd_key_to_gimp_mode(key: &[u8]) -> &'static str {
    PSD_MODES.iter().find(|(k, _)| k == key).map_or("normal", |(_, nick)| *nick)
}

fn push_len_ver(dst: &mut Vec<u8>, val: usize, is_psb: bool) {
    if is_psb {
        dst.extend_from_slice(&(val as u64).to_be_bytes());
    } else {
        dst.extend_from_slice(&(val as u32).to_be_bytes());
    }
}

fn encode_plane_bytes(check: crate::vision::Check<'_>, plane: &[u8], row_bytes: usize, height: usize, is_psb: bool) -> Result<Vec<u8>, String> {
    if row_bytes == 0 || height == 0 {
        return Ok(vec![0u8, 0u8]); // Raw compression, 0 bytes
    }
    let mut row_lens: Vec<usize> = Vec::with_capacity(height);
    let mut encoded_rows = Vec::with_capacity(plane.len() / 2 + 64);
    let mut fits_rle = true;
    for y in 0..height {
        check()?;
        let row = &plane[y * row_bytes..(y + 1) * row_bytes];
        let enc = packbits_encode(row);
        if !is_psb && enc.len() > u16::MAX as usize {
            fits_rle = false;
            break;
        }
        row_lens.push(enc.len());
        encoded_rows.extend_from_slice(&enc);
    }
    if !fits_rle {
        let mut raw = Vec::with_capacity(2 + plane.len());
        raw.extend_from_slice(&0u16.to_be_bytes()); // Compression = 0 (Raw)
        raw.extend_from_slice(plane);
        return Ok(raw);
    }
    let table_entry = if is_psb { 4 } else { 2 };
    let mut out = Vec::with_capacity(2 + height * table_entry + encoded_rows.len());
    out.extend_from_slice(&1u16.to_be_bytes()); // Compression = 1 (PackBits RLE)
    for l in row_lens {
        if is_psb {
            out.extend_from_slice(&(l as u32).to_be_bytes());
        } else {
            out.extend_from_slice(&(l as u16).to_be_bytes());
        }
    }
    out.extend_from_slice(&encoded_rows);
    Ok(out)
}

fn append_tagged_block(dst: &mut Vec<u8>, key: &[u8; 4], payload: &[u8]) {
    dst.extend_from_slice(b"8BIM");
    dst.extend_from_slice(key);
    let padded_len = (payload.len() + 3) & !3;
    dst.extend_from_slice(&(padded_len as u32).to_be_bytes());
    dst.extend_from_slice(payload);
    for _ in payload.len()..padded_len {
        dst.push(0);
    }
}

fn build_luni_payload(name: &str) -> Vec<u8> {
    let utf16: Vec<u16> = name.encode_utf16().collect();
    let mut buf = Vec::with_capacity(4 + utf16.len() * 2);
    buf.extend_from_slice(&(utf16.len() as u32).to_be_bytes());
    for unit in utf16 {
        buf.extend_from_slice(&unit.to_be_bytes());
    }
    buf
}

pub(crate) fn build_resolution_resource(dpi_x: f64, dpi_y: f64) -> Vec<u8> {
    let h_res = ((dpi_x.clamp(1.0, 2400.0)) * 65536.0).round() as u32;
    let v_res = ((dpi_y.clamp(1.0, 2400.0)) * 65536.0).round() as u32;
    let mut res = Vec::with_capacity(32);
    res.extend_from_slice(b"8BIM");
    res.extend_from_slice(&1005u16.to_be_bytes()); // ResolutionInfo
    res.extend_from_slice(&[0u8, 0u8]); // Empty Pascal name (2 bytes padded)
    res.extend_from_slice(&16u32.to_be_bytes()); // Payload length
    res.extend_from_slice(&h_res.to_be_bytes());
    res.extend_from_slice(&1u16.to_be_bytes()); // hResUnit = pixels per inch
    res.extend_from_slice(&1u16.to_be_bytes()); // widthUnit = inches
    res.extend_from_slice(&v_res.to_be_bytes());
    res.extend_from_slice(&1u16.to_be_bytes()); // vResUnit = pixels per inch
    res.extend_from_slice(&1u16.to_be_bytes()); // heightUnit = inches
    res
}

/// Write a spec-compliant Adobe Photoshop `.psd` file (8-bit RGB) with individual layers,
/// nested layer groups (`8BIMlsct`), layer masks (channel `-2`), clipping masks,
/// UTF-16BE Unicode names (`8BIMluni`), DPI resource (`1005`), and merged composite preview.
#[allow(dead_code)]
pub fn write_psd_multilayer(
    dest: &Path,
    width: u32,
    height: u32,
    layers: &[PsdExportLayer],
    composite_rgba: &[u8],
) -> Result<(), String> {
    write_psd_or_psb_multilayer(
        dest,
        width,
        height,
        PsdWriteOptions {
            is_psb: false,
            bit_depth: 8,
            dpi_x: 72.0,
            dpi_y: 72.0,
        },
        layers,
        composite_rgba,
        None,
    )
}

#[allow(dead_code)]
pub fn write_psd_multilayer_with_dpi(
    dest: &Path,
    width: u32,
    height: u32,
    dpi_x: f64,
    dpi_y: f64,
    layers: &[PsdExportLayer],
    composite_rgba: &[u8],
) -> Result<(), String> {
    write_psd_or_psb_multilayer(
        dest,
        width,
        height,
        PsdWriteOptions {
            is_psb: false,
            bit_depth: 8,
            dpi_x,
            dpi_y,
        },
        layers,
        composite_rgba,
        None,
    )
}

/// Write a spec-compliant Adobe Photoshop `.psd` (v1) or Large Document `.psb` (v2)
/// at 8, 16 or 32 bits per channel with full layers, nested groups (`8BIMlsct`),
/// layer masks (channel `-2`), clipping masks, UTF-16BE Unicode names (`8BIMluni`),
/// `8BIMLr16` for 16-bit layers, DPI (`1005`), and merged composite preview.
/// Layers must be passed in Photoshop bottom-to-top order (index 0 = bottommost layer).
pub fn write_psd_or_psb_multilayer(
    dest: &Path,
    width: u32,
    height: u32,
    opts: PsdWriteOptions,
    layers: &[PsdExportLayer],
    composite_rgba8: &[u8],
    composite_rgba16: Option<&[u16]>,
) -> Result<(), String> {
    write_psd_multilayer_with_metadata(dest, width, height, opts, layers,
        composite_rgba8, composite_rgba16, PsdMetadata::default(), &|| Ok(()))
}

#[derive(Default)]
pub struct PsdMetadata<'a> {
    pub icc: &'a [u8],
    pub exif: &'a [u8],
    pub xmp: &'a [u8],
    pub edits: Option<&'a crate::psd_edit::EditBlocks>,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn check_alpha_budget(count: usize, plane_len: usize) -> Result<(), String> {
    if count > MAX_PSD_CHANNELS - 4 || count.saturating_mul(plane_len) > MAX_PSD_PIXEL_BUDGET * 2 {
        return Err("Saved channels exceed the PSD/PSB export limit. Save as XCF to keep them all.".into());
    }
    Ok(())
}

pub fn write_psd_multilayer_with_metadata(
    dest: &Path,
    width: u32,
    height: u32,
    opts: PsdWriteOptions,
    layers: &[PsdExportLayer],
    composite_rgba8: &[u8],
    composite_rgba16: Option<&[u16]>,
    metadata: PsdMetadata<'_>,
    check: crate::vision::Check<'_>,
) -> Result<(), String> {
    let max_dim = if opts.is_psb { 300_000 } else { 30_000 };
    if width == 0 || height == 0 || width > max_dim || height > max_dim {
        return Err(format!(
            "{} dimensions must be between 1 and {max_dim} px",
            if opts.is_psb { "PSB" } else { "PSD" }
        ));
    }
    let bit_depth=opts.bit_depth;
    if !matches!(bit_depth,8|16|32){return Err("Unsupported PSD channel depth".into());}
    let is_psb = opts.is_psb;
    let total = (width as usize) * (height as usize);
    if bit_depth==32 && composite_rgba8.len()!=total*16{return Err("Expected linear float composite pixels".into());}
    if bit_depth == 8 && composite_rgba8.len() < total * 4 {
        return Err("Composite RGBA8 buffer is too small for PSD/PSB export".into());
    }
    if bit_depth == 16 {
        let ok16 = composite_rgba16.map(|b| b.len() >= total * 4).unwrap_or(false);
        if !ok16 && composite_rgba8.len() < total * 4 {
            return Err("Composite RGBA16/RGBA8 buffer is too small for 16-bit PSD/PSB export".into());
        }
    }

    let mut psd = Vec::new();
    // 1. File Header (26 bytes)
    psd.extend_from_slice(b"8BPS");
    psd.extend_from_slice(&(if is_psb { 2u16 } else { 1u16 }).to_be_bytes());
    psd.extend_from_slice(&[0u8; 6]); // Reserved
    let alphas = metadata.edits.map(|e| e.alphas.as_slice()).unwrap_or_default();
    let plane_len = total * (bit_depth as usize / 8);
    check_alpha_budget(alphas.len(), plane_len)?;
    if alphas.iter().any(|(_, plane)| plane.len() != plane_len) {
        return Err("Incomplete PSD alpha channel".into());
    }
    psd.extend_from_slice(&(4 + alphas.len() as u16).to_be_bytes());
    psd.extend_from_slice(&height.to_be_bytes());
    psd.extend_from_slice(&width.to_be_bytes());
    psd.extend_from_slice(&bit_depth.to_be_bytes()); // 8 or 16 bits per channel
    psd.extend_from_slice(&3u16.to_be_bytes()); // Color mode: RGB (3)

    // 32-bit RGB uses a linear HDR toning curve and default exposure settings.
    // Integer RGB documents have an empty Color Mode Data section.
    if bit_depth==32 {
        let mut mode=b"hdrt".to_vec();
        mode.extend(3u32.to_be_bytes());
        mode.extend(0.23f32.to_be_bytes());
        mode.extend(2u32.to_be_bytes());
        mode.extend(build_luni_payload("Linear\0"));
        for v in [2u16,2,0,0,255,255,0x0101] {mode.extend(v.to_be_bytes());}
        for v in [0u32,0,16f32.to_bits(),1,0,1f32.to_bits()] {mode.extend(v.to_be_bytes());}
        mode.extend(b"hdra");
        mode.extend(6u32.to_be_bytes());
        for v in [0f32,20.,30.,0.,0.,1.,0.] {mode.extend(v.to_be_bytes());}
        mode.extend(0u16.to_be_bytes());
        psd.extend((mode.len() as u32).to_be_bytes());
        psd.extend(mode);
    }else{
        psd.extend_from_slice(&0u32.to_be_bytes());
    }

    // 3. PSB also uses 32-bit resource lengths. The even-byte padding is
    // included in the section length but excluded from each payload length.
    let mut res_block = build_resolution_resource(opts.dpi_x, opts.dpi_y);
    let mut pascal = Vec::new();
    let mut unicode = Vec::new();
    if !alphas.is_empty() {
        for name in std::iter::once("Transparency").chain(alphas.iter().map(|(s, _)| s.as_str())) {
            let ascii: Vec<u8> = name.chars().take(255)
                .map(|c| if c.is_ascii() { c as u8 } else { b'?' }).collect();
            pascal.push(ascii.len() as u8);
            pascal.extend(ascii);
            unicode.extend(build_luni_payload(&format!("{name}\0")));
        }
    }
    let display = metadata.edits.map(|e| e.display_info.as_slice()).unwrap_or_default();
    for (id, payload) in [(1077u16,display),(1006u16, pascal.as_slice()), (1045, unicode.as_slice()),
                          (1039, metadata.icc), (1058, metadata.exif), (1060, metadata.xmp)] {
        if payload.is_empty() {
            continue;
        }
        let len = u32::try_from(payload.len()).map_err(|_| "PSD resource too large")?;
        res_block.extend_from_slice(b"8BIM");
        res_block.extend_from_slice(&id.to_be_bytes());
        res_block.extend_from_slice(&[0, 0]); // Empty padded Pascal name
        res_block.extend_from_slice(&len.to_be_bytes());
        res_block.extend_from_slice(payload);
        if len % 2 != 0 {
            res_block.push(0);
        }
    }
    let resource_len = u32::try_from(res_block.len()).map_err(|_| "PSD resource section too large")?;
    psd.extend_from_slice(&resource_len.to_be_bytes());
    psd.extend_from_slice(&res_block);

    // 4. Layer and Mask Information Section
    let mut layer_info = Vec::new();
    let layer_count = layers.len() as i16;
    // Negative layer count indicates first alpha channel in merged data contains transparency
    layer_info.extend_from_slice(&(-layer_count).to_be_bytes());

    let mut all_channel_blobs: Vec<Vec<u8>> = Vec::with_capacity(layers.len() * 5);
    for (index, layer) in layers.iter().enumerate() {
        check()?;
        let is_divider = layer.kind != PsdLayerKind::Pixel;
        let (lw, lh, top, left, bottom, right) = if is_divider {
            (0usize, 0usize, 0i32, 0i32, 0i32, 0i32)
        } else {
            (
                layer.width as usize,
                layer.height as usize,
                layer.y,
                layer.x,
                layer.y + (layer.height as i32),
                layer.x + (layer.width as i32),
            )
        };

        let (a_blob, r_blob, g_blob, b_blob) = if is_divider || lw == 0 || lh == 0 {
            (vec![0u8, 0u8], vec![0u8, 0u8], vec![0u8, 0u8], vec![0u8, 0u8])
        } else if bit_depth==32 {
            if layer.rgba.len()!=lw*lh*16{return Err("Incomplete linear float layer".into());}
            let encode=|c:usize|->Result<Vec<u8>,String>{
                let mut out=Vec::with_capacity(2+lw*lh*4);
                out.extend(0u16.to_be_bytes());
                for (i,pixel) in layer.rgba.chunks_exact(16).enumerate(){
                    if i%16384==0{check()?;}
                    out.extend(f32::from_ne_bytes(pixel[c*4..c*4+4].try_into().unwrap()).to_be_bytes());
                }
                Ok(out)
            };
            (encode(3)?,encode(0)?,encode(1)?,encode(2)?)
        } else if bit_depth == 16 {
            let npix = lw * lh;
            let row_bytes = lw * 2;
            let mut r_plane = vec![0u8; npix * 2];
            let mut g_plane = vec![0u8; npix * 2];
            let mut b_plane = vec![0u8; npix * 2];
            let mut a_plane = vec![0xFFu8; npix * 2];
            if let Some(ref src16) = layer.rgba16 {
                for i in 0..npix {
                    if i % 16384 == 0 { check()?; }
                    let base = i * 4;
                    if base + 3 < src16.len() {
                        r_plane[i * 2..i * 2 + 2].copy_from_slice(&src16[base].to_be_bytes());
                        g_plane[i * 2..i * 2 + 2].copy_from_slice(&src16[base + 1].to_be_bytes());
                        b_plane[i * 2..i * 2 + 2].copy_from_slice(&src16[base + 2].to_be_bytes());
                        a_plane[i * 2..i * 2 + 2].copy_from_slice(&src16[base + 3].to_be_bytes());
                    }
                }
            } else {
                for i in 0..npix {
                    if i % 16384 == 0 { check()?; }
                    let base = i * 4;
                    if base + 3 < layer.rgba.len() {
                        let r16 = (layer.rgba[base] as u16) * 257;
                        let g16 = (layer.rgba[base + 1] as u16) * 257;
                        let b16 = (layer.rgba[base + 2] as u16) * 257;
                        let a16 = (layer.rgba[base + 3] as u16) * 257;
                        r_plane[i * 2..i * 2 + 2].copy_from_slice(&r16.to_be_bytes());
                        g_plane[i * 2..i * 2 + 2].copy_from_slice(&g16.to_be_bytes());
                        b_plane[i * 2..i * 2 + 2].copy_from_slice(&b16.to_be_bytes());
                        a_plane[i * 2..i * 2 + 2].copy_from_slice(&a16.to_be_bytes());
                    }
                }
            }
            (
                encode_plane_bytes(check, &a_plane, row_bytes, lh, is_psb)?,
                encode_plane_bytes(check, &r_plane, row_bytes, lh, is_psb)?,
                encode_plane_bytes(check, &g_plane, row_bytes, lh, is_psb)?,
                encode_plane_bytes(check, &b_plane, row_bytes, lh, is_psb)?,
            )
        } else {
            let npix = lw * lh;
            let mut r_plane = vec![0u8; npix];
            let mut g_plane = vec![0u8; npix];
            let mut b_plane = vec![0u8; npix];
            let mut a_plane = vec![255u8; npix];
            for i in 0..npix {
                if i % 16384 == 0 { check()?; }
                let base = i * 4;
                if base + 3 < layer.rgba.len() {
                    r_plane[i] = layer.rgba[base];
                    g_plane[i] = layer.rgba[base + 1];
                    b_plane[i] = layer.rgba[base + 2];
                    a_plane[i] = layer.rgba[base + 3];
                }
            }
            (
                encode_plane_bytes(check, &a_plane, lw, lh, is_psb)?,
                encode_plane_bytes(check, &r_plane, lw, lh, is_psb)?,
                encode_plane_bytes(check, &g_plane, lw, lh, is_psb)?,
                encode_plane_bytes(check, &b_plane, lw, lh, is_psb)?,
            )
        };

        let mask_blob = layer.mask.as_ref().map(|m| -> Result<_, String> {
            let mw = m.width as usize;
            let mh = m.height as usize;
            if mw == 0 || mh == 0 {
                return Ok(None);
            }
            if bit_depth==32 {
                let samples=m.gray16.as_ref().filter(|s|s.len()==mw*mh).ok_or("Expected 16-bit coverage for a float mask")?;
                let mut out=vec![0,0];
                for value in samples {out.extend((*value as f32/65535.).to_be_bytes());}
                Ok(Some((m,out)))
            } else if bit_depth == 16 {
                let mut m16_bytes = vec![0u8; mw * mh * 2];
                if let Some(ref g16) = m.gray16 {
                    if g16.len() < mw * mh {
                        return Ok(None);
                    }
                    for i in 0..(mw * mh) {
                        if i % 16384 == 0 { check()?; }
                        m16_bytes[i * 2..i * 2 + 2].copy_from_slice(&g16[i].to_be_bytes());
                    }
                } else {
                    if m.gray.len() < mw * mh {
                        return Ok(None);
                    }
                    for i in 0..(mw * mh) {
                        if i % 16384 == 0 { check()?; }
                        let v16 = (m.gray[i] as u16) * 257;
                        m16_bytes[i * 2..i * 2 + 2].copy_from_slice(&v16.to_be_bytes());
                    }
                }
                Ok(Some((m, encode_plane_bytes(check, &m16_bytes, mw * 2, mh, is_psb)?)))
            } else if m.gray.len() >= mw * mh {
                Ok(Some((m, encode_plane_bytes(check, &m.gray[..mw * mh], mw, mh, is_psb)?)))
            } else {
                Ok(None)
            }
        }).transpose()?.flatten();

        layer_info.extend_from_slice(&top.to_be_bytes());
        layer_info.extend_from_slice(&left.to_be_bytes());
        layer_info.extend_from_slice(&bottom.to_be_bytes());
        layer_info.extend_from_slice(&right.to_be_bytes());

        let ch_count: u16 = if mask_blob.is_some() { 5 } else { 4 };
        layer_info.extend_from_slice(&ch_count.to_be_bytes());
        // Photoshop & GIMP psd-export.c standard channel order: -1 (A), 0 (R), 1 (G), 2 (B), -2 (Mask LAST)
        for (cid, blob) in [(-1i16, &a_blob), (0i16, &r_blob), (1i16, &g_blob), (2i16, &b_blob)] {
            layer_info.extend_from_slice(&cid.to_be_bytes());
            push_len_ver(&mut layer_info, blob.len(), is_psb);
        }
        if let Some((_, ref mb)) = mask_blob {
            layer_info.extend_from_slice(&(-2i16).to_be_bytes());
            push_len_ver(&mut layer_info, mb.len(), is_psb);
        }

        layer_info.extend_from_slice(b"8BIM");
        let base_mode_key = if layer.kind == PsdLayerKind::GroupStart && layer.mode == "pass-through" {
            *b"norm"
        } else {
            gimp_mode_to_psd_key(&layer.mode)
        };
        layer_info.extend_from_slice(&base_mode_key);
        let op_byte = (layer.opacity.clamp(0.0, 1.0) * 255.0).round() as u8;
        layer_info.push(op_byte);
        layer_info.push(if layer.clipped { 1 } else { 0 });
        let mut flags: u8 = if layer.visible { 0 } else { 2 };
        if is_divider {
            flags |= 0x18;
        }
        layer_info.push(flags);
        layer_info.push(0); // Filler

        let mut extra = Vec::new();
        if let Some((m, _)) = mask_blob {
            extra.extend_from_slice(&20u32.to_be_bytes());
            extra.extend_from_slice(&m.y.to_be_bytes());
            extra.extend_from_slice(&m.x.to_be_bytes());
            extra.extend_from_slice(&(m.y + m.height as i32).to_be_bytes());
            extra.extend_from_slice(&(m.x + m.width as i32).to_be_bytes());
            extra.push(0u8); // Default color outside mask rect
            extra.push(if m.disabled { 2u8 } else { 0u8 });
            extra.extend_from_slice(&0u16.to_be_bytes());
        } else {
            extra.extend_from_slice(&0u32.to_be_bytes());
        }
        if let Some(ranges) = metadata.edits.and_then(|e| e.ranges.get(&index)) {
            extra.extend_from_slice(&(ranges.len() as u32).to_be_bytes());
            extra.extend_from_slice(ranges);
        } else {
            extra.extend_from_slice(&0u32.to_be_bytes());
        }

        let ascii_name: Vec<u8> = layer
            .name
            .chars()
            .map(|c| if c.is_ascii() { c as u8 } else { b'_' })
            .take(255)
            .collect();
        let mut pascal = Vec::with_capacity(ascii_name.len() + 4);
        pascal.push(ascii_name.len() as u8);
        pascal.extend_from_slice(&ascii_name);
        while pascal.len() % 4 != 0 {
            pascal.push(0);
        }
        extra.extend_from_slice(&pascal);

        let luni = build_luni_payload(&layer.name);
        append_tagged_block(&mut extra, b"luni", &luni);
        if let Some(blocks) = metadata.edits.and_then(|edits| edits.tags.get(&index)) {
            for (key, payload) in blocks {
                if is_psb && is_psb_long_block(key) {
                    extra.extend_from_slice(b"8BIM");extra.extend_from_slice(key);
                    let len=(payload.len()+3)&!3;
                    extra.extend_from_slice(&(len as u64).to_be_bytes());
                    extra.extend_from_slice(payload);
                    extra.resize(extra.len()+len-payload.len(),0);
                } else {append_tagged_block(&mut extra, key, payload);}
            }
        }

        match layer.kind {
            PsdLayerKind::GroupStart => {
                let mut lsct = Vec::with_capacity(12);
                lsct.extend_from_slice(&1u32.to_be_bytes());
                lsct.extend_from_slice(b"8BIM");
                lsct.extend_from_slice(&gimp_mode_to_psd_key(&layer.mode));
                append_tagged_block(&mut extra, b"lsct", &lsct);
            }
            PsdLayerKind::GroupEnd => {
                let mut lsct = Vec::with_capacity(12);
                lsct.extend_from_slice(&3u32.to_be_bytes());
                lsct.extend_from_slice(b"8BIM");
                lsct.extend_from_slice(b"norm");
                append_tagged_block(&mut extra, b"lsct", &lsct);
            }
            PsdLayerKind::Pixel => {}
        }

        layer_info.extend_from_slice(&(extra.len() as u32).to_be_bytes());
        layer_info.extend_from_slice(&extra);

        all_channel_blobs.push(a_blob);
        all_channel_blobs.push(r_blob);
        all_channel_blobs.push(g_blob);
        all_channel_blobs.push(b_blob);
        if let Some((_, mb)) = mask_blob {
            all_channel_blobs.push(mb);
        }
    }

    for blob in all_channel_blobs {
        layer_info.extend_from_slice(&blob);
    }
    // Adobe PSD spec: 8-bit PSD v1 layer_info is padded to 2-byte multiple; 16-bit Lr16 / PSB to 4-byte multiple
    let align = if bit_depth > 8 || is_psb { 4 } else { 2 };
    while layer_info.len() % align != 0 {
        layer_info.push(0);
    }

    if !is_psb && (layer_info.len() as u64 > u32::MAX as u64) {
        return Err("Layered document exceeds the 4 GB PSD limit — export as 64-bit PSB instead.".into());
    }
    let mut lm_section = Vec::with_capacity(layer_info.len() + 32);
    if bit_depth > 8 {
        // Deep-color layer records have a separate Lr16 or Lr32 block. Layer Info len = 0, Global Mask len = 0,
        // followed by Global Additional Layer Info block `8BIMLr16` (u32 len in PSD, u64 len in PSB)
        push_len_ver(&mut lm_section, 0, is_psb);
        lm_section.extend_from_slice(&0u32.to_be_bytes());
        lm_section.extend_from_slice(b"8BIM");
        lm_section.extend_from_slice(if bit_depth==32{b"Lr32"}else{b"Lr16"});
        push_len_ver(&mut lm_section, layer_info.len(), is_psb);
        lm_section.extend_from_slice(&layer_info);
    } else {
        push_len_ver(&mut lm_section, layer_info.len(), is_psb);
        lm_section.extend_from_slice(&layer_info);
        lm_section.extend_from_slice(&0u32.to_be_bytes());
    }
    if let Some(links) = metadata.edits.map(|e| &e.links).filter(|l| !l.is_empty()) {
        lm_section.extend_from_slice(b"8BIMlnk2");
        push_len_ver(&mut lm_section, links.len(), is_psb);
        lm_section.extend_from_slice(links);
        while lm_section.len() % 4 != 0 { lm_section.push(0); }
    }
    if !is_psb && (lm_section.len() as u64 > u32::MAX as u64) {
        return Err("Document exceeds the 4 GB PSD limit — export as 64-bit PSB instead.".into());
    }

    push_len_ver(&mut psd, lm_section.len(), is_psb);
    psd.extend_from_slice(&lm_section);

    // 5. Merged Composite Image Data (planar R, G, B, A at 8-bit or 16-bit)
    let w = width as usize;
    let h = height as usize;
    let row_bytes = w*(bit_depth as usize/8);
    let mut comp_planes = [
        vec![0u8; row_bytes * h],
        vec![0u8; row_bytes * h],
        vec![0u8; row_bytes * h],
        vec![0xFFu8; row_bytes * h],
    ];
    if bit_depth==32 {
        for (idx,px) in composite_rgba8.chunks_exact(16).enumerate(){
            if idx%16384==0{check()?;}
            for (channel,p) in comp_planes.iter_mut().zip(px.chunks_exact(4)){
                channel[idx*4..idx*4+4].copy_from_slice(&f32::from_ne_bytes(p.try_into().unwrap()).to_be_bytes());
            }
        }
    } else if bit_depth == 16 {
        if let Some(src16) = composite_rgba16 {
            for i in 0..total {
                if i % 16384 == 0 { check()?; }
                let base = i * 4;
                comp_planes[0][i * 2..i * 2 + 2].copy_from_slice(&src16[base].to_be_bytes());
                comp_planes[1][i * 2..i * 2 + 2].copy_from_slice(&src16[base + 1].to_be_bytes());
                comp_planes[2][i * 2..i * 2 + 2].copy_from_slice(&src16[base + 2].to_be_bytes());
                comp_planes[3][i * 2..i * 2 + 2].copy_from_slice(&src16[base + 3].to_be_bytes());
            }
        } else {
            for i in 0..total {
                if i % 16384 == 0 { check()?; }
                let base = i * 4;
                comp_planes[0][i * 2..i * 2 + 2].copy_from_slice(&((composite_rgba8[base] as u16) * 257).to_be_bytes());
                comp_planes[1][i * 2..i * 2 + 2].copy_from_slice(&((composite_rgba8[base + 1] as u16) * 257).to_be_bytes());
                comp_planes[2][i * 2..i * 2 + 2].copy_from_slice(&((composite_rgba8[base + 2] as u16) * 257).to_be_bytes());
                comp_planes[3][i * 2..i * 2 + 2].copy_from_slice(&((composite_rgba8[base + 3] as u16) * 257).to_be_bytes());
            }
        }
    } else {
        for i in 0..total {
            if i % 16384 == 0 { check()?; }
            let base = i * 4;
            comp_planes[0][i] = composite_rgba8[base];
            comp_planes[1][i] = composite_rgba8[base + 1];
            comp_planes[2][i] = composite_rgba8[base + 2];
            comp_planes[3][i] = composite_rgba8[base + 3];
        }
    }

    let all_planes = || comp_planes.iter().chain(alphas.iter().map(|(_, plane)| plane));
    let mut comp_row_lens: Vec<usize> = Vec::with_capacity(h * (4 + alphas.len()));
    let mut comp_data: Vec<u8> = Vec::with_capacity(row_bytes * h * 2);
    let mut comp_fits_rle = bit_depth!=32;
    'outer: for plane in all_planes() {
        if !comp_fits_rle{break;}
        for y in 0..h {
            check()?;
            let enc = packbits_encode(&plane[y * row_bytes..(y + 1) * row_bytes]);
            if !is_psb && enc.len() > u16::MAX as usize {
                comp_fits_rle = false;
                break 'outer;
            }
            comp_row_lens.push(enc.len());
            comp_data.extend_from_slice(&enc);
        }
    }
    if comp_fits_rle {
        psd.extend_from_slice(&1u16.to_be_bytes()); // RLE compression
        for l in comp_row_lens {
            if is_psb {
                psd.extend_from_slice(&(l as u32).to_be_bytes());
            } else {
                psd.extend_from_slice(&(l as u16).to_be_bytes());
            }
        }
        psd.extend_from_slice(&comp_data);
    } else {
        psd.extend_from_slice(&0u16.to_be_bytes()); // Raw fallback
        for plane in all_planes() {
            psd.extend_from_slice(plane);
        }
    }

    check()?;
    // Atomic write via sibling temp file
    let tmp = dest.with_extension(if is_psb { "psb.tmp" } else { "psd.tmp" });
    fs::write(&tmp, &psd).map_err(|e| format!("Failed writing PSD/PSB: {e}"))?;
    fs::rename(&tmp, dest).map_err(|e| format!("Failed finalizing PSD/PSB: {e}"))?;
    Ok(())
}

fn read_u16_be(data: &[u8], pos: &mut usize) -> Result<u16, String> {
    if *pos + 2 > data.len() {
        return Err("Unexpected EOF reading PSD u16".into());
    }
    let v = u16::from_be_bytes([data[*pos], data[*pos + 1]]);
    *pos += 2;
    Ok(v)
}

fn read_i16_be(data: &[u8], pos: &mut usize) -> Result<i16, String> {
    Ok(read_u16_be(data, pos)? as i16)
}

pub(crate) fn read_u32_be(data: &[u8], pos: &mut usize) -> Result<u32, String> {
    if *pos + 4 > data.len() {
        return Err("Unexpected EOF reading PSD u32".into());
    }
    let v = u32::from_be_bytes([data[*pos], data[*pos + 1], data[*pos + 2], data[*pos + 3]]);
    *pos += 4;
    Ok(v)
}

fn read_i32_be(data: &[u8], pos: &mut usize) -> Result<i32, String> {
    Ok(read_u32_be(data, pos)? as i32)
}

fn read_u64_be(data: &[u8], pos: &mut usize) -> Result<u64, String> {
    if *pos + 8 > data.len() {
        return Err("Unexpected EOF reading PSB u64".into());
    }
    let v = u64::from_be_bytes([
        data[*pos],
        data[*pos + 1],
        data[*pos + 2],
        data[*pos + 3],
        data[*pos + 4],
        data[*pos + 5],
        data[*pos + 6],
        data[*pos + 7],
    ]);
    *pos += 8;
    Ok(v)
}

pub(crate) fn read_len_ver(data: &[u8], pos: &mut usize, is_psb: bool) -> Result<usize, String> {
    if is_psb {
        Ok(read_u64_be(data, pos)? as usize)
    } else {
        Ok(read_u32_be(data, pos)? as usize)
    }
}

pub(crate) fn is_psb_long_block(key: &[u8]) -> bool {
    matches!(
        key,
        b"LMsk"
            | b"Lr16"
            | b"Lr32"
            | b"Layr"
            | b"Mt16"
            | b"Mt32"
            | b"Mtrn"
            | b"Alph"
            | b"FMsk"
            | b"lnk2"
            | b"FEid"
            | b"FXid"
            | b"PxSD"
            | b"cinf"
    )
}

// Check the compression word and byte counts without expanding any samples.
fn psd_payload(
    channel: &[u8], rows: usize, is_psb: bool, expected: usize,
) -> Result<(u16, &[u8]), PsdLayerError> {
    let strict = expected > MAX_PSD_PADDED_CHANNEL_BYTES;
    let (word, payload) = channel.split_first_chunk::<2>().ok_or("Missing PSD channel compression")?;
    let comp = u16::from_be_bytes(*word);
    let bytes = match comp {
        0 => {
            if strict && payload.len() < expected {
                return Err("Truncated raw PSD channel payload".into());
            }
            payload
        }
        1 => {
            let table = rows.checked_mul(if is_psb { 4 } else { 2 }).ok_or("PSD RLE table overflow")?;
            let runs = payload.get(table..).unwrap_or_default();
            // The longest PackBits run emits 128 bytes from a two-byte pair.
            if strict && runs.len().saturating_mul(64) < expected {
                return Err("Insufficient RLE PSD channel payload".into());
            }
            runs
        }
        2 | 3 => {
            // A DEFLATE match emits at most 258 bytes from at least two bits.
            if strict && payload.len().saturating_mul(1032) < expected {
                return Err("Insufficient ZIP PSD channel payload".into());
            }
            payload
        }
        _ => return Err(format!("Unsupported PSD channel compression {comp}").into()),
    };
    Ok((comp, bytes))
}

// Even a truncated PackBits stream can clear the 64x size bound. Check
// the row byte counts before allocating a large color or alpha plane.
fn psd_rle_truncated(table: &[u8], is_psb: bool, available: usize) -> bool {
    let declared: u64 = if is_psb {
        table.as_chunks::<4>().0.iter().map(|&n| u64::from(u32::from_be_bytes(n))).sum()
    } else {
        table.as_chunks::<2>().0.iter().map(|&n| u64::from(u16::from_be_bytes(n))).sum()
    };
    declared > available as u64
}

#[cfg(test)]
thread_local! {
    static PSD_PAYLOAD_DECODES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn read_psd_payload(
    channel: &[u8], rows: usize, is_psb: bool, expected: usize,
) -> Result<(u16, Vec<u8>), PsdLayerError> {
    let (comp, bytes) = psd_payload(channel, rows, is_psb, expected)?;
    #[cfg(test)]
    PSD_PAYLOAD_DECODES.set(PSD_PAYLOAD_DECODES.get() + 1);
    // Grow with actual decoded data. Never reserve or pad a large plane on
    // the strength of its dimensions alone.
    let mut out = match comp {
        0 => bytes[..bytes.len().min(expected)].to_vec(),
        1 => packbits_decode(bytes, expected),
        2 | 3 => {
            let mut out = Vec::new();
            let mut decoder = ZlibDecoder::new(bytes).take(expected as u64);
            std::io::copy(&mut decoder, &mut out)
                .map_err(|e| format!("Failed inflating ZIP PSD channel: {e}"))?;
            out
        }
        _ => unreachable!("compression validated by psd_payload"),
    };
    if out.len() < expected && expected > MAX_PSD_PADDED_CHANNEL_BYTES {
        return Err(if comp == 1 {
            "Insufficient RLE PSD channel payload".into()
        } else {
            "Insufficient ZIP PSD channel payload".into()
        });
    }
    out.resize(expected, 0);
    Ok((comp, out))
}

pub(crate) fn filter_coverage(payload:&[u8],w:usize,h:usize,depth:u16,psb:bool)->Option<Vec<u8>> {
    let samples=decode_psd_channel(payload,w,h,depth,psb,-2).ok()?;
    if samples.len()!=w*h*(depth as usize/8){return None}
    if depth==16 {Some(samples.into_iter().step_by(2).collect())} else {Some(samples)}
}

fn decode_psd_channel(
    ch_slice: &[u8],
    width: usize,
    height: usize,
    depth: u16,
    is_psb: bool,
    channel_id: i16,
) -> Result<Vec<u8>, PsdLayerError> {
    decode_layer_channel(ch_slice,width,height,depth,is_psb,channel_id,None)
}

fn decode_layer_channel(
    ch_slice:&[u8],width:usize,height:usize,depth:u16,is_psb:bool,channel_id:i16,
    linear:Option<&mut Vec<f32>>,
)->Result<Vec<u8>,PsdLayerError>{
    let max_dim = if is_psb { MAX_PSB_DIM } else { MAX_PSD_DIM } as usize;
    if width > max_dim || height > max_dim {
        return Err(PsdLayerError::HostileLimit("PSD channel dimensions exceed format limit"));
    }
    let npix = checked_psd_pixels(width, height)?;
    if npix == 0 {
        return Ok(Vec::new());
    }
    let bps = match depth {
        8 => 1usize,
        16 => 2usize,
        32 => 4usize,
        _ => return Err(format!("Unsupported PSD bit depth {depth}").into()),
    };
    let row_bytes = width
        .checked_mul(bps)
        .ok_or(PsdLayerError::HostileLimit("PSD row byte overflow"))?;
    let total_bytes = row_bytes
        .checked_mul(height)
        .ok_or(PsdLayerError::HostileLimit("PSD total byte overflow"))?;
    let (comp, raw) = read_psd_payload(ch_slice, height, is_psb, total_bytes)?;
    decode_psd_samples(raw, width, height, depth, channel_id, comp,linear)
}

fn decode_psd_samples(
    mut raw: Vec<u8>, width: usize, height: usize, depth: u16, channel_id: i16, comp: u16, mut linear:Option<&mut Vec<f32>>,
) -> Result<Vec<u8>, PsdLayerError> {
    let row_bytes = width * (depth as usize / 8);
    let npix = width * height;

    // Undo Adobe horizontal delta prediction for compression = 3 (ZIP with prediction)
    if comp == 3 {
        match depth {
            8 => {
                for y in 0..height {
                    let row = &mut raw[y * row_bytes..(y + 1) * row_bytes];
                    for x in 1..row_bytes {
                        row[x] = row[x].wrapping_add(row[x - 1]);
                    }
                }
            }
            16 => {
                for y in 0..height {
                    let row = &mut raw[y * row_bytes..(y + 1) * row_bytes];
                    let mut prev = if row.len() >= 2 {
                        u16::from_be_bytes([row[0], row[1]])
                    } else {
                        0
                    };
                    for x in 1..width {
                        let o = x * 2;
                        let cur = u16::from_be_bytes([row[o], row[o + 1]]).wrapping_add(prev);
                        let b = cur.to_be_bytes();
                        row[o] = b[0];
                        row[o + 1] = b[1];
                        prev = cur;
                    }
                }
            }
            32 => {
                // 32-bit ZIP prediction: byte-level delta across row, then un-shuffle 4 planar byte quarters
                let mut unshuffled = vec![0u8; row_bytes];
                for y in 0..height {
                    let row = &mut raw[y * row_bytes..(y + 1) * row_bytes];
                    for x in 1..row_bytes {
                        row[x] = row[x].wrapping_add(row[x - 1]);
                    }
                    let dst = &mut unshuffled[..];
                    for x in 0..width {
                        dst[x * 4] = row[x];
                        dst[x * 4 + 1] = row[width + x];
                        dst[x * 4 + 2] = row[width * 2 + x];
                        dst[x * 4 + 3] = row[width * 3 + x];
                    }
                    row.copy_from_slice(dst);
                }
            }
            _ => {}
        }
    }

    // Keep 16-bit planes in PSD big-endian byte order until interleaving.
    match depth {
        8 | 16 => Ok(raw),
        32 => {
            // Transparency and both kinds of layer mask store linear coverage.
            let coverage = matches!(channel_id, -3..=-1);
            let mut out = Vec::with_capacity(npix);
            for chunk in raw.chunks_exact(4).take(npix) {
                let f = f32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                let clamped = if f.is_finite() { f.clamp(0.0, 1.0) } else { 0.0 };
                if let Some(plane)=linear.as_deref_mut(){
                    plane.push(if coverage {clamped} else if f.is_finite(){f}else{0.0});
                }
                let sample = if coverage { clamped } else { clamped.powf(1.0 / 2.2) };
                out.push((sample * 255.0).round() as u8);
            }
            Ok(out)
        }
        _ => Err(format!("Unsupported PSD bit depth {depth}").into()),
    }
}

// Photoshop Lab uses D50, L in [0,100] and offset a and b. Adapt
// the display copy to D65 sRGB. Keep the source planes independently.
fn lab_preview(l:f32,a:f32,b:f32)->[f32;3] {
    let fy=(100.*l+16.)/116.;
    let f=|v:f32| if v>6./29. {v*v*v} else {(116.*v-16.)/903.2963};
    let x=0.96422*f(fy+(255.*a-128.)/500.);
    let y=f(fy);
    let z=0.82521*f(fy-(255.*b-128.)/200.);
    [3.133856*x-1.616867*y-0.490615*z,-0.978769*x+1.916142*y+0.033454*z,
        0.071945*x-0.228991*y+1.405243*z].map(|t| {
            if t<=0.0031308 {12.92*t.max(0.)} else {1.055*t.min(1.).powf(1./2.4)-0.055}
        })
}

fn write_psd_pixels(
    path: &Path, width: u32, height: u32, depth: u16, mode: u16,
    planes: [Option<&[u8]>; 5],
) -> Result<(), String> {
    let n = width as usize * height as usize;
    if depth != 16 {
        let [r, g, b, k, a] = planes;
        return write_rgba_png(path, width, height, &channels_to_rgba(n, mode, r, g, b, k, a));
    }
    let mut pixels = Vec::with_capacity(n * 8);
    for i in 0..n {
        let sample = |channel: usize, default: u16| {
            planes[channel].map_or(default, |p| u16::from_be_bytes([p[2 * i], p[2 * i + 1]]))
        };
        let rgb = match mode {
            1 => [sample(0, 0); 3],
            9 => lab_preview(sample(0,0) as f32/65535.,sample(1,32896) as f32/65535.,
                          sample(2,32896) as f32/65535.).map(|v|(v*65535.).round() as u16),
            4 => {
                // PSD stores inverted ink coverage, including the black plane.
                let black = u32::from(sample(3, 65535));
                [0, 1, 2].map(|c| ((u32::from(sample(c, 65535)) * black + 32767) / 65535) as u16)
            }
            _ => [0, 1, 2].map(|c| sample(c, 0)),
        };
        for v in rgb.into_iter().chain([sample(4, 65535)]) {
            pixels.extend_from_slice(&v.to_ne_bytes());
        }
    }
    image::save_buffer_with_format(path, &pixels, width, height,
        image::ExtendedColorType::Rgba16, image::ImageFormat::Png).map_err(|e| e.to_string())
}

fn channels_to_rgba(
    npix: usize,
    color_mode: u16,
    ch0: Option<&[u8]>,
    ch1: Option<&[u8]>,
    ch2: Option<&[u8]>,
    ch3: Option<&[u8]>,
    alpha: Option<&[u8]>,
) -> Vec<u8> {
    let mut rgba = vec![0u8; npix * 4];
    match color_mode {
        1 => {
            // Grayscale
            for i in 0..npix {
                let g = ch0.map(|v| v[i]).unwrap_or(0);
                let a = alpha.map(|v| v[i]).unwrap_or(255);
                let o = i * 4;
                rgba[o] = g;
                rgba[o + 1] = g;
                rgba[o + 2] = g;
                rgba[o + 3] = a;
            }
        }
        9 => {
            for (i,out) in rgba.chunks_exact_mut(4).enumerate() {
                let sample=|c:Option<&[u8]>,default:u8| c.map_or(default,|v|v[i]) as f32/255.;
                let rgb=lab_preview(sample(ch0,0),sample(ch1,128),sample(ch2,128));
                out[..3].copy_from_slice(&rgb.map(|v|(v*255.).round() as u8));
                out[3]=alpha.map_or(255,|v|v[i]);
            }
        }
        4 => {
            // CMYK (Adobe stores CMYK channels inverted: 255 = 0% ink, 0 = 100% ink)
            for i in 0..npix {
                let c = 1.0 - (ch0.map(|v| v[i]).unwrap_or(255) as f32 / 255.0);
                let m = 1.0 - (ch1.map(|v| v[i]).unwrap_or(255) as f32 / 255.0);
                let y = 1.0 - (ch2.map(|v| v[i]).unwrap_or(255) as f32 / 255.0);
                let k = 1.0 - (ch3.map(|v| v[i]).unwrap_or(255) as f32 / 255.0);
                let o = i * 4;
                rgba[o] = ((1.0 - c) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                rgba[o + 1] = ((1.0 - m) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                rgba[o + 2] = ((1.0 - y) * (1.0 - k) * 255.0).round().clamp(0.0, 255.0) as u8;
                rgba[o + 3] = alpha.map(|v| v[i]).unwrap_or(255);
            }
        }
        _ => {
            // RGB (mode 3)
            for i in 0..npix {
                let o = i * 4;
                rgba[o] = ch0.map(|v| v[i]).unwrap_or(0);
                rgba[o + 1] = ch1.map(|v| v[i]).unwrap_or(0);
                rgba[o + 2] = ch2.map(|v| v[i]).unwrap_or(0);
                rgba[o + 3] = alpha.map(|v| v[i]).unwrap_or(255);
            }
        }
    }
    rgba
}

// The signed layer count also indicates whether the merged image has transparency.
// High-depth Photoshop documents can put that count in a tagged layer-info block.
fn psd_layer_info(
    lm: &[u8], is_psb: bool, depth: u16,
) -> Result<Option<(std::ops::Range<usize>, u16)>, String> {
    if lm.is_empty() {
        return Ok(None);
    }
    let mut pos = 0;
    let len = read_len_ver(lm, &mut pos, is_psb)?;
    if len != 0 {
        if len < 2 || len > lm.len() - pos {
            return Err("Invalid PSD layer info length".into());
        }
        return Ok(Some((pos..pos + len, depth)));
    }
    if pos == lm.len() {
        return Ok(None);
    }
    let mask_len = read_u32_be(lm, &mut pos)? as usize;
    pos = pos.saturating_add(mask_len);
    while pos.saturating_add(12) <= lm.len() && matches!(&lm[pos..pos + 4], b"8BIM" | b"8B64") {
        let key = &lm[pos + 4..pos + 8];
        pos += 8;
        let len = read_len_ver(lm, &mut pos, is_psb && is_psb_long_block(key))?;
        if len > lm.len() - pos {
            return Err("Truncated PSD global layer block".into());
        }
        let bits = match key {
            b"Lr16" => 16,
            b"Lr32" => 32,
            b"Layr" => 8,
            _ => 0,
        };
        if bits != 0 && len >= 2 {
            return Ok(Some((pos..pos + len, bits)));
        }
        pos += (len + 3) & !3;
    }
    Ok(None)
}

#[derive(Default)]
struct PsdResourceMeta {
    alpha_names: Vec<String>,
    channel_display: Vec<Option<(String,u16)>>,
    alpha_channels: Vec<ImportedAlphaChannel>,
    dpi_x: Option<f64>,
    dpi_y: Option<f64>,
    icc_path: Option<String>,
    exif_path: Option<String>,
    xmp_path: Option<String>,
    warnings: Vec<String>,
}

fn is_plausible_psd_exif(payload: &[u8]) -> bool {
    let raw = payload.strip_prefix(b"Exif\0\0").unwrap_or(payload);
    if raw.len() < 8 {
        return false;
    }
    let ifd_offset = match &raw[0..4] {
        b"II\x2a\x00" => u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize,
        b"MM\x00\x2a" => u32::from_be_bytes([raw[4], raw[5], raw[6], raw[7]]) as usize,
        _ => return false,
    };
    ifd_offset >= 8 && ifd_offset + 2 <= raw.len()
}

fn rewrite_xml_decl_to_utf8(xml: &str) -> String {
    let trimmed_start = xml.trim_start_matches(|c: char| c == '\u{feff}' || c.is_ascii_whitespace());
    if !trimmed_start.starts_with("<?xml") {
        return xml.to_string();
    }
    let Some(end_rel) = trimmed_start.find("?>") else {
        return xml.to_string();
    };
    let decl = &trimmed_start[..end_rel + 2];
    let lower = decl.to_ascii_lowercase();
    let Some(enc_pos) = lower.find("encoding") else {
        return xml.to_string();
    };
    let after_enc = &decl[enc_pos + 8..];
    let eq_offset = match after_enc.find('=') {
        Some(o) => o,
        None => return xml.to_string(),
    };
    let after_eq = &after_enc[eq_offset + 1..];
    let trimmed_eq = after_eq.trim_start();
    let quote = match trimmed_eq.as_bytes().first().copied() {
        Some(b'"') => '"',
        Some(b'\'') => '\'',
        _ => return xml.to_string(),
    };
    let rest = &trimmed_eq[1..];
    let Some(close_q) = rest.find(quote) else {
        return xml.to_string();
    };
    let quote_start_in_decl = (trimmed_eq.as_ptr() as usize) - (decl.as_ptr() as usize);
    let val_start = quote_start_in_decl + 1;
    let val_end = val_start + close_q;
    let mut new_decl = String::with_capacity(decl.len());
    new_decl.push_str(&decl[..val_start]);
    new_decl.push_str("UTF-8");
    new_decl.push_str(&decl[val_end..]);
    let prefix_len = xml.len() - trimmed_start.len();
    let mut out = String::with_capacity(xml.len());
    out.push_str(&xml[..prefix_len]);
    out.push_str(&new_decl);
    out.push_str(&trimmed_start[end_rel + 2..]);
    out
}

// Let the XML reader handle quoted attributes, comments, whitespace and
// matching names. XMP's packet processing instructions are a separate pair.
fn valid_xmp_envelope(text: &str) -> bool {
    use quick_xml::{events::Event, Reader};
    let mut reader = Reader::from_str(text);
    reader.config_mut().expand_empty_elements = true;
    let mut depth = 0usize;
    let mut root = false;
    let mut packet = false;
    let mut ended = false;
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => {
                if depth == 0 {
                    if root || ended || !matches!(tag.local_name().as_ref(), "xmpmeta" | "xapmeta" | "RDF") {
                        return false;
                    }
                    root = true;
                }
                depth += 1;
            }
            Ok(Event::End(_)) => {
                if depth == 0 { return false; }
                depth -= 1;
            }
            Ok(Event::PI(pi)) if pi.target() == "xpacket" => {
                if depth != 0 { return false; }
                let mut marker = false;
                for attr in pi.attributes() {
                    let Ok(attr) = attr else { return false };
                    match attr.key.0 {
                        "begin" if !root && !packet => packet = true,
                        "end" if root && packet && !ended => ended = true,
                        "begin" | "end" => return false,
                        _ => continue,
                    }
                    marker = true;
                }
                if !marker { return false; }
            }
            Ok(Event::CData(_)) if depth == 0 => return false,
            Ok(Event::Text(t)) if depth == 0 && !t.trim().is_empty() => return false,
            Ok(Event::Eof) => return root && depth == 0 && packet == ended,
            Err(_) => return false,
            _ => {}
        }
    }
}

fn normalize_psd_xmp(payload: &[u8]) -> Option<Vec<u8>> {
    fn normalize_wide(decoded: String) -> Option<Vec<u8>> {
        let trimmed = decoded.trim_end_matches('\0').trim_start_matches('\u{feff}');
        (!trimmed.contains('\0') && valid_xmp_envelope(trimmed))
            .then(|| rewrite_xml_decl_to_utf8(trimmed).into_bytes())
    }
    // 1. Check UTF-32 BOM / no-BOM before UTF-16 (since UTF-32LE BOM FF FE 00 00 shares FF FE).
    let utf32_spec = if payload.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        Some((false, &payload[4..]))
    } else if payload.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        Some((true, &payload[4..]))
    } else if payload.len() >= 8
        && payload.len() % 4 == 0
        && payload[0] == 0
        && payload[1] == 0
        && payload[2] == 0
        && (payload[3] == b'<' || payload[3].is_ascii_whitespace())
    {
        Some((false, payload))
    } else if payload.len() >= 8
        && payload.len() % 4 == 0
        && (payload[0] == b'<' || payload[0].is_ascii_whitespace())
        && payload[1] == 0
        && payload[2] == 0
        && payload[3] == 0
    {
        Some((true, payload))
    } else {
        None
    };
    if let Some((is_le, body)) = utf32_spec {
        if body.len() < 4 || body.len() % 4 != 0 {
            return None;
        }
        let decoded: Option<String> = body.chunks_exact(4).map(|c| {
            let bytes = [c[0], c[1], c[2], c[3]];
            char::from_u32(if is_le { u32::from_le_bytes(bytes) } else { u32::from_be_bytes(bytes) })
        }).collect();
        let packet = decoded.and_then(normalize_wide);
        if packet.is_some() || body.len() != payload.len() { return packet; }
    }

    // 2. Check UTF-16 BOM or no-BOM (must precede UTF-8 check because ASCII UTF-16 bytes are valid UTF-8 with NULs).
    let utf16_spec = if payload.starts_with(&[0xFF, 0xFE]) {
        Some((true, &payload[2..]))
    } else if payload.starts_with(&[0xFE, 0xFF]) {
        Some((false, &payload[2..]))
    } else if payload.len() >= 4
        && payload.len() % 2 == 0
        && (payload[0] == b'<' || payload[0].is_ascii_whitespace())
        && payload[1] == 0
        && payload[3] == 0
    {
        Some((true, payload))
    } else if payload.len() >= 4
        && payload.len() % 2 == 0
        && payload[0] == 0
        && (payload[1] == b'<' || payload[1].is_ascii_whitespace())
        && payload[2] == 0
    {
        Some((false, payload))
    } else {
        None
    };
    if let Some((is_le, body)) = utf16_spec {
        if body.len() < 4 || body.len() % 2 != 0 {
            return None;
        }
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|c| {
                if is_le {
                    u16::from_le_bytes([c[0], c[1]])
                } else {
                    u16::from_be_bytes([c[0], c[1]])
                }
            })
            .collect();
        let packet = String::from_utf16(&units).ok().and_then(normalize_wide);
        // A no-BOM match may just be padded UTF-8. Only a BOM is authoritative.
        if packet.is_some() || body.len() != payload.len() { return packet; }
    }

    // 3. UTF-8 (with or without UTF-8 BOM).
    let text = std::str::from_utf8(payload).ok()?;
    let trimmed = text.trim_end_matches('\0');
    let no_bom = trimmed.strip_prefix('\u{feff}').unwrap_or(trimmed);
    // Photoshop packets may contain NUL padding inside the UTF-8 resource.
    // XML parsers reject NULs, so remove padding without truncating later tags.
    let clean = no_bom.replace('\0', "");
    valid_xmp_envelope(&clean).then(|| clean.into_bytes())
}

/// Parse resolution and stage binary Photoshop resources in the private import directory.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportedAlphaChannel {
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub process: Option<serde_json::Value>,
    #[serde(default,rename="spotColor",skip_serializing_if="Option::is_none")]
    pub spot_color: Option<String>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub solidity: Option<u16>,
    pub name: String,
    pub path: String,
}

fn alpha_names(mut data: &[u8], unicode: bool) -> Vec<String> {
    let mut names = Vec::new();
    while !data.is_empty() && names.len() < MAX_PSD_CHANNELS {
        let (prefix, bytes) = if unicode {
            let Some(len) = data.get(..4) else { break };
            (4, u32::from_be_bytes(len.try_into().unwrap()) as usize * 2)
        } else {
            (1, data[0] as usize)
        };
        let Some(raw) = data.get(prefix..prefix + bytes) else { break };
        data = &data[prefix + bytes..];
        let mut name = if unicode {
            let units: Vec<_> = raw.chunks_exact(2).take(256)
                .map(|s| u16::from_be_bytes([s[0], s[1]])).collect();
            String::from_utf16_lossy(&units)
        } else {
            String::from_utf8_lossy(raw).into_owned()
        };
        name.retain(|c| c != '\0');
        name.truncate(name.floor_char_boundary(240));
        names.push(name);
    }
    names
}

fn stage_alpha_channels(
    payload: &[u8], dir: &Path, names: &[String], display:&[Option<(String,u16)>], (width, height): (u32, u32),
    depth: u16, psb: bool, channels: usize, first: usize, mode: u16, check: crate::vision::Check<'_>,
) -> Result<Vec<ImportedAlphaChannel>, String> {
    let plane = width as usize * height as usize * (depth as usize / 8);
    let bytes = plane.checked_mul(channels).filter(|&n| n <= MAX_PSD_PIXEL_BUDGET * 4)
        .ok_or("PSD alpha channel data exceeds the import budget")?;
    if plane == 0 { return Err("Invalid PSD alpha channel dimensions".into()); }
    let (comp, raw) = read_psd_payload(payload, height as usize * channels, psb, bytes)
        .map_err(PsdLayerError::into_message)?;
    let count = channels - first;
    let offset = usize::from(names.len() > count && names.first().is_some_and(|s| s == "Transparency"));
    let mut saved: Vec<ImportedAlphaChannel> = Vec::with_capacity(count);
    if matches!(mode,4|9) && matches!(depth,8|16) {
        let labels:&[&str]=if mode==4 {&["Cyan","Magenta","Yellow","Black"]}else{&["Lightness","a","b"]};
        let kind=if mode==4 {"cmyk"}else{"lab"};
        let nc=labels.len();
        let merged=first>nc;
        let saved_opacity=!merged && names.first().is_some_and(|n|n=="Process opacity") && count>0;
        for k in 0..=nc {
            check()?;
            let mut pixels=if k<nc || merged || saved_opacity {
                let samples=raw.get(k*plane..(k+1)*plane).ok_or("Missing process plane")?;
                decode_psd_samples(samples.to_vec(),width as usize,height as usize,depth,-2,comp,None)
                    .map_err(PsdLayerError::into_message)?
            } else {vec![255;plane]};
            if k<nc && mode==4 {for b in &mut pixels{*b=!*b;}}
            if depth==16 && cfg!(target_endian="little") {for pair in pixels.chunks_exact_mut(2){pair.swap(0,1);}}
            let path=dir.join(format!("process-{k}.png"));
            let color=if depth==16{image::ExtendedColorType::L16}else{image::ExtendedColorType::L8};
            image::save_buffer_with_format(&path,&pixels,width,height,color,image::ImageFormat::Png).map_err(|e|e.to_string())?;
            saved.push(ImportedAlphaChannel{
                name:format!("{} · {}",if mode==4{"CMYK"}else{"Lab"},labels.get(k).copied().unwrap_or("Alpha")),
                process:Some(serde_json::json!({"mode":kind,"index":k})),spot_color:None,solidity:None,path:path.to_string_lossy().into_owned(),
            });
        }
    }
    for (i, samples) in raw.chunks_exact(plane).skip(first).enumerate() {
        if i==0 && !saved.is_empty() && first==saved.len()-1 && names.first().is_some_and(|n|n=="Process opacity"){continue;}
        check()?;
        let mut pixels = decode_psd_samples(samples.to_vec(), width as usize, height as usize, depth, -2, comp,None)
            .map_err(PsdLayerError::into_message)?;
        let spot=display.get(i+display.len().saturating_sub(count)).and_then(Option::as_ref);
        if spot.is_some() { for byte in &mut pixels { *byte=!*byte; } }
        let color = if depth == 16 {
            if cfg!(target_endian = "little") {
                for sample in pixels.chunks_exact_mut(2) { sample.swap(0, 1); }
            }
            image::ExtendedColorType::L16
        } else {
            image::ExtendedColorType::L8
        };
        let path = dir.join(format!("alpha-{i}.png"));
        image::save_buffer_with_format(&path, &pixels, width, height, color, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        let base = names.get(offset + i).filter(|s| !s.trim().is_empty() && *s != "Qmask")
            .cloned().unwrap_or_else(|| format!("Alpha {}", i + 1));
        let mut name = base.clone();
        let mut n = 1;
        while saved.iter().any(|c| c.name == name) {
            n += 1;
            name = format!("{base} {n}");
        }
        saved.push(ImportedAlphaChannel { process:None, name, spot_color:spot.map(|v|v.0.clone()), solidity:spot.map(|v|v.1), path: path.to_string_lossy().into_owned() });
    }
    Ok(saved)
}

fn parse_psd_image_resources(res: &[u8], out_dir: &Path) -> PsdResourceMeta {
    let mut meta = PsdResourceMeta::default();
    let mut pos = 0usize;
    const MAX_ICC_BYTES: usize = 16 * 1024 * 1024;
    const MAX_METADATA_BYTES: usize = 32 * 1024 * 1024;

    while pos + 12 <= res.len() {
        if &res[pos..pos + 4] != b"8BIM" {
            break;
        }
        pos += 4;
        let res_id = u16::from_be_bytes([res[pos], res[pos + 1]]);
        pos += 2;
        if pos >= res.len() {
            break;
        }
        let name_len = res[pos] as usize;
        // Pascal string padded to even total length (including the 1-byte length prefix).
        let name_total = (1 + name_len + 1) & !1;
        pos = match pos.checked_add(name_total) {
            Some(p) if p + 4 <= res.len() => p,
            _ => break,
        };
        let data_len = u32::from_be_bytes([res[pos], res[pos + 1], res[pos + 2], res[pos + 3]]) as usize;
        pos += 4;
        let data_end = match pos.checked_add(data_len) {
            Some(end) if end <= res.len() => end,
            _ => break,
        };
        let payload = &res[pos..data_end];
        if res_id==1077 && payload.starts_with(&1u32.to_be_bytes()) && (payload.len()-4)%13==0 {
            meta.channel_display=payload[4..].chunks_exact(13).take(MAX_PSD_CHANNELS).map(|d|{
                if d[12]!=2 || d[..2]!=[0,0]{return None;}
                let rgb=|i:usize| (u16::from_be_bytes([d[i],d[i+1]]) as u32+128)/257;
                Some((format!("#{:02x}{:02x}{:02x}",rgb(2),rgb(4),rgb(6)),u16::from_be_bytes([d[10],d[11]]).min(100)))
            }).collect();
        }
        if res_id == 1045 || (res_id == 1006 && meta.alpha_names.is_empty()) {
            let names = alpha_names(payload, res_id == 1045);
            if !names.is_empty() {
                meta.alpha_names = names;
            }
        } else if res_id == 0x03ED && payload.len() >= 16 {
            // Per Adobe PSD spec & GIMP's psd-image-res-load.c, hRes/vRes in 0x03ED are ALWAYS
            // stored in pixels/inch (16.16 fixed point); hResUnit/vResUnit (1=ppi, 2=ppcm) only
            // indicate the UI display unit and must NOT be multiplied by 2.54.
            let dx = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]) as f64 / 65536.0;
            let dy = u32::from_be_bytes([payload[8], payload[9], payload[10], payload[11]]) as f64 / 65536.0;
            if dx.is_finite() && dy.is_finite() && (1.0..=2400.0).contains(&dx) && (1.0..=2400.0).contains(&dy) {
                meta.dpi_x = Some(dx);
                meta.dpi_y = Some(dy);
            }
        } else if !payload.is_empty() {
            let resource = match res_id {
                1039 => Some(("icc", &mut meta.icc_path)),
                1058 => Some(("exif", &mut meta.exif_path)),
                1060 => Some(("xmp", &mut meta.xmp_path)),
                _ => None,
            };
            if let Some((kind, slot)) = resource.filter(|(_, slot)| slot.is_none()) {
                let path = out_dir.join(format!("psd-embedded.{kind}"));
                let limit = if res_id == 1039 { MAX_ICC_BYTES } else { MAX_METADATA_BYTES };
                if payload.len() > limit {
                    meta.warnings.push(format!("Embedded {kind} exceeds the resource limit."));
                } else if res_id == 1058 && !is_plausible_psd_exif(payload) {
                    meta.warnings.push("Embedded Photoshop EXIF resource is malformed and was skipped.".into());
                } else if res_id == 1060 {
                    match normalize_psd_xmp(payload) {
                        Some(utf8_xmp) => {
                            if let Err(err) = fs::write(&path, &utf8_xmp) {
                                meta.warnings.push(format!("Could not stage embedded {kind}: {err}"));
                            } else {
                                *slot = Some(path.to_string_lossy().into_owned());
                            }
                        }
                        None => {
                            meta.warnings.push("Embedded Photoshop XMP resource is malformed and was skipped.".into());
                        }
                    }
                } else if let Err(err) = fs::write(&path, payload) {
                    meta.warnings.push(format!("Could not stage embedded {kind}: {err}"));
                } else {
                    *slot = Some(path.to_string_lossy().into_owned());
                }
            }
        }
        let padded = (data_len + 1) & !1;
        pos = match pos.checked_add(padded) {
            Some(next) => next,
            None => break,
        };
    }
    meta
}

fn extract_psd_resource_meta(data: &[u8], out_dir: &Path) -> PsdResourceMeta {
    if data.len() < 34 || &data[0..4] != b"8BPS" {
        return PsdResourceMeta::default();
    }
    let mut pos = 26usize;
    let Ok(color_len) = read_u32_be(&data, &mut pos) else {
        return PsdResourceMeta::default();
    };
    let Some(res_len_pos) = pos.checked_add(color_len as usize) else {
        return PsdResourceMeta::default();
    };
    pos = res_len_pos;
    let Ok(res_len) = read_u32_be(&data, &mut pos) else {
        return PsdResourceMeta::default();
    };
    let Some(res_end) = pos.checked_add(res_len as usize) else {
        return PsdResourceMeta::default();
    };
    let Some(slice) = data.get(pos..res_end) else {
        return PsdResourceMeta::default();
    };
    parse_psd_image_resources(slice, out_dir)
}

#[cfg(test)]
fn read_psd_multilayer(path: &Path, dir: &Path) -> Result<(u32, u32, Vec<ImportedPsdLayer>), String> {
    read_psd_layers(path, dir, &mut Vec::new()).map(|(w, h, _, layers, _)| (w, h, layers))
        .map_err(PsdLayerError::into_message)
}

/// Pure-Rust Adobe PSD v1 + PSB v2 multi-layer parser.
/// Supports:
/// - 8-bit, 16-bit, and 32-bit float depths
/// - RGB, Grayscale, and CMYK color modes
/// - Raw (0), PackBits RLE (1), ZIP (2), and ZIP with horizontal prediction (3)
/// - Nested layer groups (`lsct` / `lsdk`), layer masks (channels `-2` / `-3`), clipping masks,
///   and UTF-16BE Unicode layer names (`luni`)
/// Returns nodes in creation order (groups emitted before children, siblings bottom-to-top).
#[cfg(test)]
fn read_psd_layers(
    psd_path: &Path, out_dir: &Path, warnings: &mut Vec<String>,
) -> Result<(u32, u32, u16, Vec<ImportedPsdLayer>, PsdResourceMeta), PsdLayerError> {
    read_psd_layers_checked(&fs::read(psd_path).map_err(|e| e.to_string())?, out_dir, warnings, &|| Ok(()))
}

fn read_psd_layers_checked(
    data: &[u8],
    out_dir: &Path,
    warnings: &mut Vec<String>,
    check: crate::vision::Check<'_>,
) -> Result<(u32, u32, u16, Vec<ImportedPsdLayer>, PsdResourceMeta), PsdLayerError> {
    if data.len() < 26 || &data[0..4] != b"8BPS" {
        return Err("Not a valid PSD/PSB file (missing 8BPS header)".into());
    }
    let mut pos = 4;
    let version = read_u16_be(&data, &mut pos)?;
    let is_psb = match version {
        1 => false,
        2 => true,
        _ => return Err(format!("Unsupported PSD/PSB version {version}").into()),
    };
    pos += 6; // reserved
    let channels = read_u16_be(&data, &mut pos)?;
    let doc_height = read_u32_be(&data, &mut pos)?;
    let doc_width = read_u32_be(&data, &mut pos)?;
    let depth = read_u16_be(&data, &mut pos)?;
    let color_mode = read_u16_be(&data, &mut pos)?;
    let max_dim = if is_psb { MAX_PSB_DIM } else { MAX_PSD_DIM };
    if doc_width == 0 || doc_height == 0 || doc_width > max_dim || doc_height > max_dim {
        return Err(PsdLayerError::HostileLimit("Invalid PSD/PSB document dimensions"));
    }
    checked_psd_pixels(doc_width as usize, doc_height as usize)?;
    if depth == 32 {
        warnings.push(if color_mode==4{"32-bit CMYK uses an 8-bit RGB conversion.".into()}
            else{"RGB and grayscale pixel layers retain float samples. Masks and merged previews use 8-bit coverage.".into()});
    }
    if channels == 0 || (channels as usize) > MAX_PSD_CHANNELS {
        return Err(format!(
            "Invalid PSD/PSB channel count {channels} (limit {MAX_PSD_CHANNELS})"
        ).into());
    }
    if !matches!(depth, 8 | 16 | 32) || (!matches!(color_mode, 1 | 3 | 4 | 9) || (color_mode == 9 && depth == 32)) {
        return Err(format!(
            "PSD uses depth={depth}, color_mode={color_mode}; using composite fallback"
        ).into());
    }

    // Skip Color Mode Data
    let color_len = read_u32_be(&data, &mut pos)? as usize;
    pos = pos.checked_add(color_len).ok_or("PSD color mode overflow")?;
    // Parse Image Resources (DPI, ICC, EXIF and XMP)
    let res_len = read_u32_be(&data, &mut pos)? as usize;
    let res_end = pos.checked_add(res_len).ok_or("PSD resource overflow")?;
    let mut res_meta = data
        .get(pos..res_end)
        .map(|slice| parse_psd_image_resources(slice, out_dir))
        .unwrap_or_default();
    pos = res_end;
    // Layer and Mask Information Section
    let lm_len = read_len_ver(&data, &mut pos, is_psb)?;
    let lm_end = pos.checked_add(lm_len).ok_or("PSD layer section overflow")?;
    let lm = data.get(pos..lm_end).ok_or("PSD layer section truncated")?;
    let stage = |meta: &mut PsdResourceMeta, transparency: bool| -> Result<(), PsdLayerError> {
        let colors = match color_mode { 1 => 1, 3 | 9 => 3, _ => 4 };
        let first = colors + usize::from(transparency);
        let process=matches!(color_mode,4|9) && matches!(depth,8|16);
        if first <= channels as usize && (first < channels as usize || process) {
            let result = stage_alpha_channels(&data[lm_end..], out_dir, &meta.alpha_names, &meta.channel_display,
                (doc_width, doc_height), depth, is_psb, channels as usize, first, color_mode, check);
            check()?;
            match result {
                Ok(saved) => {
                    meta.alpha_channels = saved;
                    if process {
                        meta.warnings.push("Original process plates are available under Color Separations. Layers are RGB previews. Use Export plates PSD for the original channel values.".into());
                    }
                },
                Err(e) => meta.warnings.push(format!("Could not restore saved alpha channels. {e}")),
            }
        }
        Ok(())
    };
    let Some((info, effective_depth)) = psd_layer_info(lm, is_psb, depth)? else {
        stage(&mut res_meta, false)?;
        return Ok((doc_width, doc_height, depth, Vec::new(), res_meta));
    };
    let info_end = pos + info.end;
    pos += info.start;
    let raw_count = read_i16_be(&data, &mut pos)?;
    let count = raw_count.unsigned_abs() as usize;
    if count > MAX_PSD_LAYERS {
        return Err(format!("PSD layer count ({count}) exceeds safety limit ({MAX_PSD_LAYERS})").into());
    }

    #[derive(Clone, Copy)]
    struct RawMaskInfo {
        channel_id: i16,
        top: i32,
        left: i32,
        bottom: i32,
        right: i32,
        default_color: u8,
        flags: u8,
    }

    impl RawMaskInfo {
        fn dimensions(self, max_dim: u32) -> Result<(usize, usize), PsdLayerError> {
            let w = self.right.saturating_sub(self.left).max(0) as usize;
            let h = self.bottom.saturating_sub(self.top).max(0) as usize;
            if w > max_dim as usize || h > max_dim as usize {
                return Err(PsdLayerError::HostileLimit("PSD mask dimensions exceed format limit"));
            }
            checked_psd_pixels(w, h)?;
            Ok((w, h))
        }
    }

    struct RawLayerRec {
        top: i32,
        left: i32,
        bottom: i32,
        right: i32,
        channels: Vec<(i16, usize)>,
        mode: String,
        opacity: f64,
        visible: bool,
        clipped: bool,
        name: String,
        divider_type: u32, // 0=normal, 1=open group, 2=closed group, 3=bounding divider
        mask_info: Option<RawMaskInfo>,
        secondary_mask: Option<RawMaskInfo>,
    }

    let mut edits = crate::psd_edit::ImportBlocks::default();
    let mut recs = Vec::with_capacity(count.min(256));
    for idx in 0..count {
        check()?;
        let top = read_i32_be(&data, &mut pos)?;
        let left = read_i32_be(&data, &mut pos)?;
        let bottom = read_i32_be(&data, &mut pos)?;
        let right = read_i32_be(&data, &mut pos)?;
        let ch_count = read_u16_be(&data, &mut pos)? as usize;
        if ch_count > MAX_PSD_CHANNELS {
            return Err(format!("PSD layer {idx} channel count ({ch_count}) exceeds limit ({MAX_PSD_CHANNELS})").into());
        }
        let mut channels = Vec::with_capacity(ch_count);
        for _ in 0..ch_count {
            let cid = read_i16_be(&data, &mut pos)?;
            let clen = read_len_ver(&data, &mut pos, is_psb)?;
            channels.push((cid, clen));
        }
        if pos + 16 > data.len() || &data[pos..pos + 4] != b"8BIM" {
            return Err("Malformed PSD layer signature".into());
        }
        pos += 4;
        let mut mode = psd_key_to_gimp_mode(&data[pos..pos + 4]).to_string();
        pos += 4;
        let opacity = (data[pos] as f64) / 255.0;
        let clipped = data[pos + 1] != 0;
        let flags = data[pos + 2];
        let visible = (flags & 2) == 0;
        pos += 4; // opacity, clipping, flags, filler

        let extra_len = read_u32_be(&data, &mut pos)? as usize;
        let extra_end = pos.checked_add(extra_len).ok_or("PSD extra overflow")?;
        if extra_end > data.len() {
            return Err("PSD extra data out of bounds".into());
        }

        // Layer Mask Data
        let mask_len = read_u32_be(&data, &mut pos)? as usize;
        let mask_end = pos.checked_add(mask_len).ok_or("PSD mask overflow")?;
        if mask_end > extra_end {
            return Err("PSD mask data truncated".into());
        }
        let (mask_info, secondary_mask) = if mask_len >= 20 {
            let mask = &data[pos..mask_end];
            let rendered = channels.iter().any(|&(id, _)| id == -2);
            // As in psd-load.c, the optional real mask immediately follows the
            // 18-byte header. Parameter data and padding are trailing bytes,
            // skipped at mask_end whether the header is 18 or 36 bytes long.
            let read_mask = |mut mp, channel_id, flags, default_color| -> Result<RawMaskInfo, String> {
                Ok(RawMaskInfo {
                    channel_id,
                    top: read_i32_be(mask, &mut mp)?,
                    left: read_i32_be(mask, &mut mp)?,
                    bottom: read_i32_be(mask, &mut mp)?,
                    right: read_i32_be(mask, &mut mp)?,
                    default_color,
                    flags,
                })
            };
            let primary = read_mask(0, if rendered { -2 } else { -3 }, mask[17], mask[16])?;
            let real = if channels.iter().any(|&(id, _)| id == -3) {
                Some(if mask_len >= 36 {
                    read_mask(20, -3, mask[18], mask[19])?
                } else {
                    RawMaskInfo { channel_id: -3, ..primary }
                })
            } else {
                None
            };
            // Import the rendered mask preferentially, but validate both payloads.
            if rendered { (Some(primary), real) } else { (Some(real.unwrap_or(primary)), None) }
        } else {
            (None, None)
        };
        pos = mask_end;

        // Layer Blending Ranges
        let blend_len = read_u32_be(&data, &mut pos)? as usize;
        let end = pos.checked_add(blend_len).filter(|end|*end<=extra_end).ok_or("PSD blend overflow")?;
        edits.ranges(idx, &data[pos..end]);
        pos=end;

        // Pascal String Name (padded to multiple of 4 bytes)
        let mut name = if pos < extra_end {
            let nlen = data[pos] as usize;
            let name_start = pos + 1;
            let name_end = (name_start + nlen).min(extra_end);
            let s = String::from_utf8_lossy(&data[name_start..name_end]).trim().to_string();
            let padded = (1 + nlen + 3) & !3;
            pos = (pos + padded).min(extra_end);
            if s.is_empty() {
                format!("Layer {}", idx + 1)
            } else {
                s
            }
        } else {
            format!("Layer {}", idx + 1)
        };

        // Parse Additional Layer Information tagged blocks (`luni`, `lsct`, `lsdk`)
        let mut divider_type: u32 = 0;
        let mut legacy_style = false;
        let mut restored_style = false;
        while pos + 12 <= extra_end {
            let sig = &data[pos..pos + 4];
            if sig != b"8BIM" && sig != b"8B64" {
                break;
            }
            let key = &data[pos + 4..pos + 8];
            pos += 8;
            let block_len = if is_psb && is_psb_long_block(key) {
                if pos + 8 > extra_end {
                    break;
                }
                read_u64_be(&data, &mut pos)? as usize
            } else {
                read_u32_be(&data, &mut pos)? as usize
            };
            let block_end = pos.saturating_add(block_len).min(extra_end);
            let block = &data[pos..block_end];

            let restored = edits.read_layer(idx, key, block, is_psb, (doc_width,doc_height));
            // Photoshop also stores a legacy compatibility copy ahead of lfx2.
            legacy_style |= key == b"lrFX";
            restored_style |= key == b"lfx2" && restored;
            let feature = match key {
                b"lfx2" | b"lmfx" => Some("layer style"),
                b"SoCo" | b"GdFl" | b"PtFl" => Some("fill"),
                b"vmsk" | b"vsms" | b"vscg" | b"vstk" | b"vogk" => Some("shape/vector"),
                b"brit" | b"levl" | b"curv" | b"expA" | b"vibA" | b"hue2" | b"hue "
                | b"blnc" | b"blwh" | b"phfl" | b"mixr" | b"clrL" | b"nvrt" | b"post"
                | b"thrs" | b"grdm" | b"selc" | b"CgEd" => Some("adjustment"),
                _ => None,
            };
            if let Some(feature) = feature.filter(|_| !restored) {
                let warning = format!("PSD {feature} layers lose editability and may be missing if no raster preview is stored.");
                if !warnings.contains(&warning) {
                    warnings.push(warning);
                }
            }
            if key == b"luni" && block.len() >= 4 {
                let mut bp = 0;
                if let Ok(char_cnt) = read_u32_be(block, &mut bp) {
                    let count_u16 = (char_cnt as usize).min((block.len() - 4) / 2);
                    let mut units = Vec::with_capacity(count_u16);
                    for _ in 0..count_u16 {
                        if let Ok(u) = read_u16_be(block, &mut bp) {
                            if u != 0 {
                                units.push(u);
                            }
                        }
                    }
                    let decoded = String::from_utf16_lossy(&units).trim().to_string();
                    if !decoded.is_empty() {
                        name = decoded;
                    }
                }
            } else if (key == b"lsct" || key == b"lsdk") && block.len() >= 4 {
                let mut bp = 0;
                if let Ok(dt) = read_u32_be(block, &mut bp) {
                    divider_type = dt;
                    if block.len() >= 12 && &block[4..8] == b"8BIM" {
                        mode = psd_key_to_gimp_mode(&block[8..12]).to_string();
                    }
                }
            }

            // Tagged blocks in layers are padded to even (or 4-byte) boundary; advance past padded end
            let padded = block_len.saturating_add(block_len % 2);
            pos = pos.saturating_add(padded).min(extra_end);
        }

        if legacy_style && !restored_style {
            let warning = "PSD layer style layers lose editability and may be missing if no raster preview is stored.".to_owned();
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
        }

        // Both Pascal and Unicode names must fit the worker's UTF-8 byte limit.
        name.truncate(name.floor_char_boundary(240));
        pos = extra_end;
        recs.push(RawLayerRec {
            top,
            left,
            bottom,
            right,
            channels,
            mode,
            opacity,
            visible,
            clipped,
            name,
            divider_type,
            mask_info,
            secondary_mask,
        });
    }

    fs::create_dir_all(out_dir).map_err(|e| format!("Failed creating PSD import dir: {e}"))?;

    // Decode all channel pixel/mask payloads in exact file order
    struct DecodedRec {
        idx: usize,
        divider_type: u32,
        name: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        opacity: f64,
        visible: bool,
        mode: String,
        clipped: bool,
        png_path: Option<String>,
        float_path: Option<String>,
        mask_png_path: Option<String>,
        mask_disabled: bool,
    }

    // Preflight every record before decoding even the first layer. A group with
    // empty bounds still needs a document-sized projection for its mask.
    let mut total = 0usize;
    let mut channel_pos = pos;
    let mut channel_error = None;
    let mut sizes = Vec::with_capacity(recs.len());
    let bytes_per_sample = usize::from(effective_depth / 8);
    let colors = match color_mode { 1 => 1, 3 | 9 => 3, _ => 4 };
    for rec in &recs {
        check()?;
        let lw = rec.right.saturating_sub(rec.left).max(0) as usize;
        let lh = rec.bottom.saturating_sub(rec.top).max(0) as usize;
        if lw > max_dim as usize || lh > max_dim as usize {
            return Err(PsdLayerError::HostileLimit("PSD layer dimensions exceed format limit"));
        }
        let npix = checked_psd_pixels(lw, lh)?;
        total = total.saturating_add(npix);
        let tw = if lw == 0 { doc_width as usize } else { lw };
        let th = if lh == 0 { doc_height as usize } else { lh };
        let mut projected = 0;
        let mask_size = rec.mask_info.map(|mi| mi.dimensions(max_dim)).transpose()?;
        let secondary_size = rec.secondary_mask.map(|mi| mi.dimensions(max_dim)).transpose()?;
        if let Some(mi) = rec.mask_info {
            if mi.default_color != 255 || rec.channels.iter().any(|&(cid, _)| cid == mi.channel_id) {
                projected = checked_psd_pixels(tw, th)?;
                total = total.saturating_add(projected);
            }
        }
        let mut has_substantial_payload = false;
        let mut has_mask_payload = false;
        for &(id, len) in &rec.channels {
            let start = channel_pos;
            channel_pos = channel_pos.saturating_add(len);
            let (w, h) = if matches!(id, -2 | -3) {
                let size = if rec.mask_info.is_some_and(|mi| mi.channel_id == id) {
                    mask_size
                } else {
                    secondary_size
                };
                let Some((mw, mh)) = size else { continue };
                total = total.saturating_add(mw * mh);
                (mw, mh)
            } else {
                (lw, lh)
            };
            // Pixel counts are bounded above, including each mask's own rect.
            // Never credit padding, the following channel or the merged preview.
            let expected = w * h * bytes_per_sample;
            if expected > MAX_PSD_PADDED_CHANNEL_BYTES {
                let channel = data.get(start..channel_pos.min(info_end)).unwrap_or_default();
                let pixel = (-1..colors).contains(&id);
                let payload = if channel.len() == len {
                    psd_payload(channel, h, is_psb, expected)
                } else {
                    Err(PsdLayerError::from("Truncated PSD channel data"))
                };
                if let Err(err) = payload {
                    // Use actual channel bytes for fallback, even if a cut-off
                    // stream just misses the minimum for a complete plane.
                    // A row table alone is not image data: require room for
                    // at least one two-byte PackBits packet per row as well.
                    let bytes = channel.len().saturating_sub(2);
                    let has_samples = !channel.starts_with(&[0, 1])
                        || bytes >= h * if is_psb { 4 + 2 } else { 2 + 2 };
                    has_substantial_payload |= pixel && data.len() >= PSD_TINY_FILE_BYTES
                        && has_samples && bytes.saturating_mul(64) >= expected;
                    channel_error.get_or_insert(err);
                    continue;
                }
                if let Ok((1, runs)) = payload {
                    if pixel && npix > MAX_PSD_NO_PAYLOAD_PIXELS
                        && psd_rle_truncated(&channel[2..channel.len() - runs.len()], is_psb, runs.len())
                    {
                        channel_error.get_or_insert_with(|| "Insufficient RLE PSD channel payload".into());
                    }
                }
                has_substantial_payload |= pixel;
                if rec.mask_info.is_some_and(|mi| mi.channel_id == id) {
                    has_mask_payload = len >= 64 && (w * h).saturating_mul(16) >= projected;
                }
            }
        }
        if npix > MAX_PSD_NO_PAYLOAD_PIXELS && !has_substantial_payload {
            return Err(PsdLayerError::HostileLimit(PSD_EMPTY_LAYER_LIMIT));
        }
        if projected > MAX_PSD_SYNTHESIZED_MASK_PIXELS && !has_mask_payload {
            return Err(PsdLayerError::HostileLimit(PSD_MASK_LIMIT));
        }
        if data.len() < PSD_TINY_FILE_BYTES && total > MAX_PSD_TINY_FILE_PIXELS {
            return Err(PsdLayerError::HostileLimit("Tiny PSD exceeds layer and mask pixel budget"));
        }
        sizes.push((lw, lh, npix, tw, th, projected));
    }

    // Finish all single-item checks first. A hostile late layer must never be
    // hidden by an earlier damaged channel or cumulative overrun.
    if let Some(err) = channel_error {
        return Err(err);
    }
    if channel_pos > info_end {
        return Err("PSD channel data extends beyond layer information".into());
    }
    if total > MAX_PSD_TOTAL_PIXELS {
        return Err(PsdLayerError::CumulativeLimit(
            "PSD exceeded layered import pixel budget; opened merged composite instead.",
        ));
    }

    let linear=effective_depth==32 && matches!(color_mode,1|3);
    let mut decoded_recs: Vec<DecodedRec> = Vec::with_capacity(recs.len());
    for (idx, rec) in recs.iter().enumerate() {
        check()?;
        let (lw, lh, npix, target_w, target_h, projected) = sizes[idx];
        let mut ch0: Option<Vec<u8>> = None;
        let mut ch1: Option<Vec<u8>> = None;
        let mut ch2: Option<Vec<u8>> = None;
        let mut ch3: Option<Vec<u8>> = None;
        let mut alpha: Option<Vec<u8>> = None;
        let mut mask_raw: Option<Vec<u8>> = None;
        let mut pixel_error = None;
        let mut decoded_pixels = false;
        let mut hdr:[Vec<f32>;4]=Default::default();

        for &(cid, clen) in &rec.channels {
            check()?;
            let end_pos = pos
                .checked_add(clen)
                .ok_or_else(|| "PSD channel length overflow".to_string())?;
            if end_pos > data.len() {
                return Err("PSD channel data truncated".into());
            }
            let ch_slice = &data[pos..end_pos];
            pos = end_pos;

            if matches!(cid, -2 | -3) {
                if let Some(mi) = rec.mask_info.filter(|mi| mi.channel_id == cid) {
                    let mw = mi.right.saturating_sub(mi.left).max(0) as usize;
                    let mh = mi.bottom.saturating_sub(mi.top).max(0) as usize;
                    if mw > 0 && mh > 0 && clen >= 2 {
                        let mask = decode_psd_channel(ch_slice, mw, mh, effective_depth, is_psb, cid);
                        if projected > MAX_PSD_SYNTHESIZED_MASK_PIXELS && mask.is_err() {
                            return Err(PsdLayerError::HostileLimit(PSD_MASK_LIMIT));
                        }
                        mask_raw = Some(mask?);
                    }
                }
                continue;
            }
            if npix == 0 || clen < 2 {
                continue;
            }
            let pixel = (-1..colors).contains(&cid);
            let target = if linear && (-1..=2).contains(&cid) {
                let slot=if cid == -1 {3}else{cid as usize};
                hdr[slot].clear();
                Some(&mut hdr[slot])
            } else {None};
            let plane = match decode_layer_channel(ch_slice, lw, lh, effective_depth, is_psb, cid,target) {
                // Compressed bytes can satisfy the size bound yet produce no
                // samples. A giant layer needs at least one real color/alpha plane.
                Err(err @ PsdLayerError::Decode(_)) if pixel && npix > MAX_PSD_NO_PAYLOAD_PIXELS => {
                    pixel_error.get_or_insert(err);
                    continue;
                }
                result => result?,
            };
            decoded_pixels |= pixel;
            match cid {
                0 => ch0 = Some(plane),
                1 => ch1 = Some(plane),
                2 => ch2 = Some(plane),
                3 => ch3 = Some(plane),
                -1 => alpha = Some(plane),
                _ => {}
            }
        }

        if let Some(err) = pixel_error {
            return Err(if decoded_pixels { err } else { PsdLayerError::HostileLimit(PSD_EMPTY_LAYER_LIMIT) });
        }

        let mut png_path = None;
        let mut float_path=None;
        if rec.divider_type == 0 && lw > 0 && lh > 0 {
            if linear {
                use std::io::Write;
                let path=out_dir.join(format!("psd-layer-{idx:03}.rgba32f"));
                let mut stream=std::io::BufWriter::new(fs::File::create(&path).map_err(|e|e.to_string())?);
                for j in 0..lh {
                    check()?;
                    for i in j*lw..(j+1)*lw {
                        for c in 0..4 {
                            let src=if color_mode==1 && c<3{0}else{c};
                            let value=hdr[src].get(i).copied().unwrap_or(if c==3{1.0}else{0.0});
                            stream.write_all(&value.to_ne_bytes()).map_err(|e|e.to_string())?;
                        }
                    }
                }
                stream.flush().map_err(|e|e.to_string())?;
                float_path=Some(path.to_string_lossy().into_owned());
            }
            let p = out_dir.join(format!("psd-layer-{idx:03}.png"));
            write_psd_pixels(&p, lw as u32, lh as u32, effective_depth, color_mode,
                [ch0.as_deref(), ch1.as_deref(), ch2.as_deref(), ch3.as_deref(), alpha.as_deref()])?;
            png_path = Some(p.to_string_lossy().to_string());
        }

        let mut mask_png_path = None;
        let mut mask_disabled = false;
        if let Some(mi) = rec.mask_info {
            mask_disabled = (mi.flags & 2) != 0;
            let mask_inverted = (mi.flags & 4) != 0;
            let relative = (mi.flags & 1) != 0;
            if target_w > 0 && target_h > 0 && (mask_raw.is_some() || mi.default_color != 255) {
                // Keep each mask sample in the same big-endian representation as its plane.
                let bytes = if effective_depth == 16 { 2 } else { 1 };
                let mut proj = vec![mi.default_color; projected * bytes];
                if let Some(ref mbytes) = mask_raw {
                    let mw = (mi.right - mi.left).max(0) as usize;
                    let mh = (mi.bottom - mi.top).max(0) as usize;
                    let base_x = if relative || lw == 0 { 0 } else { rec.left };
                    let base_y = if relative || lh == 0 { 0 } else { rec.top };
                    for my in 0..mh {
                        check()?;
                        let dy = i64::from(mi.top) - i64::from(base_y) + my as i64;
                        if dy < 0 || dy >= target_h as i64 {
                            continue;
                        }
                        for mx in 0..mw {
                            let dx = i64::from(mi.left) - i64::from(base_x) + mx as i64;
                            if dx < 0 || dx >= target_w as i64 {
                                continue;
                            }
                            let dst = (dy as usize * target_w + dx as usize) * bytes;
                            let src = (my * mw + mx) * bytes;
                            proj[dst..dst + bytes].copy_from_slice(&mbytes[src..src + bytes]);
                        }
                    }
                }
                if mask_inverted {
                    for v in &mut proj {
                        *v = 255u8.saturating_sub(*v);
                    }
                }
                let mp = out_dir.join(format!("psd-mask-{idx:03}.png"));
                // The PNG encoder takes native-endian samples. Keep masks
                // single-channel throughout, including deep PSD/PSB files.
                let color = if bytes == 2 {
                    if cfg!(target_endian = "little") {
                        for sample in proj.chunks_exact_mut(2) {
                            sample.swap(0, 1);
                        }
                    }
                    image::ExtendedColorType::L16
                } else {
                    image::ExtendedColorType::L8
                };
                image::save_buffer_with_format(&mp, &proj, target_w as u32, target_h as u32,
                    color, image::ImageFormat::Png).map_err(|e| e.to_string())?;
                mask_png_path = Some(mp.to_string_lossy().to_string());
            }
        }

        decoded_recs.push(DecodedRec {
            idx,
            divider_type: rec.divider_type,
            name: rec.name.clone(),
            x: rec.left,
            y: rec.top,
            width: lw as u32,
            height: lh as u32,
            opacity: rec.opacity,
            visible: rec.visible,
            mode: rec.mode.clone(),
            clipped: rec.clipped,
            png_path,
            float_path,
            mask_png_path,
            mask_disabled,
        });
    }

    edits.resolve(lm, is_psb, out_dir, warnings)?;
    // Reconstruct exact nested group tree by walking Photoshop records top-to-bottom
    struct TreeNode {
        layer: ImportedPsdLayer,
        children: Vec<TreeNode>,
    }

    fn insert_node(roots: &mut Vec<TreeNode>, stack: &[usize], node: TreeNode) {
        if stack.is_empty() {
            roots.push(node);
            return;
        }
        let mut cur = &mut roots[stack[0]];
        for &child_idx in &stack[1..] {
            cur = &mut cur.children[child_idx];
        }
        cur.children.push(node);
    }

    let mut roots: Vec<TreeNode> = Vec::new();
    let mut index_stack: Vec<usize> = Vec::new();
    let mut id_stack: Vec<String> = Vec::new();

    for rec in decoded_recs.into_iter().rev() {
        check()?;
        match rec.divider_type {
            1 | 2 => {
                // D9 fix: enforce group nesting depth limit to prevent stack overflow on malicious PSDs
                if index_stack.len() >= MAX_PSD_GROUP_DEPTH {
                    return Err(format!(
                        "PSD group nesting depth exceeds limit ({MAX_PSD_GROUP_DEPTH})"
                    ).into());
                }
                // Group header (open or closed folder)
                let gid = format!("psd-g-{}", rec.idx);
                let parent_id = id_stack.last().cloned();
                let node = TreeNode {
                    layer: ImportedPsdLayer {
                        artboard:edits.artboards.remove(&rec.idx),
                        float_path:None, vector_path: edits.vectors.remove(&rec.idx), fill_source: None,
                        text: None, smart_object: None, styles: None, adjustment: None, smart_filters: None, filter_mask_path: None,
                        id: gid.clone(),
                        kind: "group".into(),
                        parent_id,
                        name: rec.name,
                        png_path: String::new(),
                        x: 0,
                        y: 0,
                        width: 0,
                        height: 0,
                        opacity: rec.opacity,
                        visible: rec.visible,
                        mode: rec.mode,
                        clipped: rec.clipped,
                        mask_png_path: rec.mask_png_path,
                        mask_disabled: rec.mask_disabled,
                    },
                    children: Vec::new(),
                };
                let new_pos = if index_stack.is_empty() {
                    roots.len()
                } else {
                    let mut cur = &roots[index_stack[0]];
                    for &c in &index_stack[1..] {
                        cur = &cur.children[c];
                    }
                    cur.children.len()
                };
                insert_node(&mut roots, &index_stack, node);
                index_stack.push(new_pos);
                id_stack.push(gid);
            }
            3 => {
                // Bounding divider (</Layer group>): close current folder
                let _ = index_stack.pop();
                let _ = id_stack.pop();
            }
            _ => {
                // An adjustment can have a zero-sized preview and a full canvas mask.
                if let Some(png_path) = rec.png_path.or_else(|| {
                    (edits.adjustments.contains_key(&rec.idx)||edits.fills.contains_key(&rec.idx)).then(String::new)
                }) {
                    let mut filter_mask_path = None;
                    if let Some((x, y, w, h, mask)) = edits.masks.remove(&rec.idx) {
                        if w == rec.width && h == rec.height &&
                            ((x == rec.x && y == rec.y) || (x == 0 && y == 0)) {
                            let file = out_dir.join(format!("psd-filter-mask-{}.gray", rec.idx));
                            std::fs::write(&file, mask).map_err(|e| e.to_string())?;
                            filter_mask_path = Some(file.to_string_lossy().into_owned());
                        } else {
                            warnings.push("A Smart Filter mask has different bounds from its layer and was skipped.".into());
                        }
                    }
                    let lid = format!("psd-l-{}", rec.idx);
                    let parent_id = id_stack.last().cloned();
                    let node = TreeNode {
                        layer: ImportedPsdLayer {
                            artboard:None,float_path:rec.float_path, vector_path: edits.vectors.remove(&rec.idx), fill_source: edits.fills.remove(&rec.idx),
                            text: edits.text.remove(&rec.idx),
                            adjustment: edits.adjustments.remove(&rec.idx),
                            styles: edits.styles.remove(&rec.idx),
                            smart_filters: edits.filters.remove(&rec.idx),
                            filter_mask_path,
                            smart_object: edits.objects.remove(&rec.idx).map(|mut obj| {
                                if let Some(mut q)=edits.corners.remove(&rec.idx) {
                                    for (i,v) in q.iter_mut().enumerate() {
                                        *v=if i%2==0 {(*v-rec.x as f64)/rec.width as f64}
                                            else {(*v-rec.y as f64)/rec.height as f64};
                                    }
                                    if q.iter().all(|v|(0.0..=1.0).contains(v)) && q!=[0.,0.,1.,0.,1.,1.,0.,1.] {
                                        obj["quad"]=serde_json::json!(q);
                                    }
                                }
                                obj
                            }),
                            id: lid,
                            kind: "layer".into(),
                            parent_id,
                            name: rec.name,
                            png_path,
                            x: rec.x,
                            y: rec.y,
                            width: rec.width,
                            height: rec.height,
                            opacity: rec.opacity,
                            visible: rec.visible,
                            mode: rec.mode,
                            clipped: rec.clipped,
                            mask_png_path: rec.mask_png_path,
                            mask_disabled: rec.mask_disabled,
                        },
                        children: Vec::new(),
                    };
                    insert_node(&mut roots, &index_stack, node);
                }
            }
        }
    }

    // Iterative flattening into creation order (zero stack recursion -> immune to stack overflow!)
    let mut ordered = Vec::new();
    let mut stack: Vec<TreeNode> = roots.into_iter().collect();
    while let Some(node) = stack.pop() {
        ordered.push(node.layer);
        for child in node.children {
            stack.push(child);
        }
    }
    if count != 0 && ordered.is_empty() {
        return Err("PSD had no usable layer previews".into());
    }
    stage(&mut res_meta, raw_count < 0)?;
    Ok((doc_width, doc_height, if linear { 32 } else if effective_depth == 16 { 16 } else { 8 }, ordered, res_meta))
}

/// Pure-Rust decoder for Section 5 (Merged Composite Image Data) of flattened `.psd`/`.psb` files.
/// Works identically across macOS, Linux, and Windows without requiring macOS `sips`.
pub fn decode_psd_composite_to_png(psd_path: &Path, dst_png: &Path) -> Result<(u32, u32), String> {
    let data = fs::read(psd_path).map_err(|e| format!("Failed reading PSD: {e}"))?;
    decode_psd_composite(&data, dst_png)
}

fn decode_psd_composite(data: &[u8], dst_png: &Path) -> Result<(u32, u32), String> {
    use std::borrow::Cow;
    if data.len() < 26 || &data[0..4] != b"8BPS" {
        return Err("Not a valid PSD/PSB file".into());
    }
    let mut pos = 4;
    let version = read_u16_be(&data, &mut pos)?;
    let is_psb = match version {
        1 => false,
        2 => true,
        _ => return Err(format!("Unsupported PSD/PSB version {version}")),
    };
    pos += 6;
    let channels = read_u16_be(&data, &mut pos)? as usize;
    let height = read_u32_be(&data, &mut pos)?;
    let width = read_u32_be(&data, &mut pos)?;
    let depth = read_u16_be(&data, &mut pos)?;
    let color_mode = read_u16_be(&data, &mut pos)?;
    let max_dim = if is_psb { MAX_PSB_DIM } else { MAX_PSD_DIM };
    if width == 0
        || height == 0
        || width > max_dim
        || height > max_dim
        || channels == 0
        || channels > MAX_PSD_CHANNELS
        || !matches!(depth, 8 | 16 | 32)
        || (!matches!(color_mode, 1 | 3 | 4 | 9) || (color_mode == 9 && depth == 32))
    {
        return Err(format!(
            "Unsupported or invalid composite PSD format ({width}x{height} ch={channels} d={depth} m={color_mode})"
        ));
    }

    let color_len = read_u32_be(&data, &mut pos)? as usize;
    pos = pos.checked_add(color_len).ok_or("PSD color mode overflow")?;
    if pos > data.len() {
        return Err("PSD color mode section truncated".into());
    }
    let res_len = read_u32_be(&data, &mut pos)? as usize;
    pos = pos.checked_add(res_len).ok_or("PSD resource overflow")?;
    if pos > data.len() {
        return Err("PSD image resources truncated".into());
    }
    let lm_len = read_len_ver(&data, &mut pos, is_psb)?;
    let start = pos;
    pos = pos.checked_add(lm_len).ok_or("PSD layer section overflow")?;
    if pos.saturating_add(2) > data.len() {
        return Err("PSD missing composite image data".into());
    }
    let lm = &data[start..pos];
    let transparency = psd_layer_info(lm, is_psb, depth).ok().flatten()
        .is_some_and(|(info, _)| lm[info.start] & 0x80 != 0);
    let comp = read_u16_be(&data, &mut pos)?;
    let bps = (depth / 8) as usize;
    let w = width as usize;
    let h = height as usize;
    let npix = w
        .checked_mul(h)
        .ok_or_else(|| "PSD composite dimension overflow".to_string())?;
    if npix > MAX_PSD_PIXEL_BUDGET {
        return Err(format!("PSD composite pixel count ({npix}) exceeds safety budget"));
    }
    let plane_bytes = npix
        .checked_mul(bps)
        .ok_or_else(|| "PSD composite plane byte overflow".to_string())?;
    // Saved selection channels after the color planes are not merged alpha.
    let colors = match color_mode { 1 => 1, 3 | 9 => 3, _ => 4 };
    let needed = channels.min(colors + usize::from(transparency));
    let total_all = plane_bytes
        .checked_mul(needed)
        .filter(|&bytes| bytes <= MAX_PSD_PIXEL_BUDGET * 4)
        .ok_or_else(|| "PSD composite total byte overflow".to_string())?;

    let raw: Cow<'_, [u8]> = match comp {
        0 => Cow::Borrowed(data[pos..].get(..total_all).ok_or("PSD composite pixels truncated")?),
        1..=3 => {
            let rows = h * channels;
            if comp == 1 && data.len() - pos < rows * (if is_psb { 4 } else { 2 }) {
                return Err("PSD composite RLE table truncated".into());
            }
            Cow::Owned(read_psd_payload(&data[pos - 2..], rows, is_psb, total_all)
                .map_err(PsdLayerError::into_message)?.1)
        }
        _ => return Err(format!("Unsupported PSD composite compression {comp}")),
    };

    // The interleaver accepts big-endian 8/16-bit samples directly. Only
    // predicted and float planes need their own decoded storage.
    let mut planes: Vec<Cow<'_, [u8]>> = Vec::with_capacity(needed);
    for (c, samples) in raw.chunks_exact(plane_bytes).enumerate() {
        if comp != 3 && depth != 32 {
            planes.push(Cow::Borrowed(samples));
        } else {
            let cid = if c == colors { -1 } else { c as i16 };
            planes.push(Cow::Owned(decode_psd_samples(samples.to_vec(), w, h, depth, cid, comp, None)
                .map_err(PsdLayerError::into_message)?));
        }
    }
    let plane = |i: usize| planes.get(i).map(|p| p.as_ref());
    write_psd_pixels(dst_png, width, height, depth, color_mode, [
        plane(0), plane(1), plane(2), plane(3), plane(colors),
    ])?;
    Ok((width, height))
}

#[cfg(target_os = "macos")]
fn sips_to_png(check: crate::vision::Check<'_>, src: &Path, dst_png: &Path) -> Result<(), String> {
    let out = crate::vision::command_output(check, crate::cli_command("/usr/bin/sips")
        .args([
            "-s",
            "format",
            "png",
            src.to_string_lossy().as_ref(),
            "--out",
            dst_png.to_string_lossy().as_ref(),
        ]))?;
    if !out.status.success() || !dst_png.is_file() {
        return Err(format!(
            "macOS sips failed converting {}: {}",
            src.display(),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn sips_to_png(_check: crate::vision::Check<'_>, src: &Path, _dst_png: &Path) -> Result<(), String> {
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_ascii_uppercase();
    Err(format!(
        "Importing .{ext} requires macOS ImageIO/sips or a supported cross-platform decoder (PNG, JPEG, WebP, TIFF, GIF, BMP, PSD/PSB, XCF)."
    ))
}

fn png_depth(path: &Path) -> Result<u16, String> {
    let mut header = [0; 25];
    fs::File::open(path).and_then(|mut f| f.read_exact(&mut header)).map_err(|e| e.to_string())?;
    Ok(if header[24] == 16 { 16 } else { 8 })
}

fn decode_with_image_crate_to_png(check: crate::vision::Check<'_>, src: &Path, dst_png: &Path) -> Result<(), String> {
    let img = image::open(src)
        .map_err(|e| format!("Built-in decoder could not read {}: {e}", src.display()))?;
    if img.color().bytes_per_pixel() == img.color().channel_count() * 2 {
        return img.to_rgba16().save(dst_png).map_err(|e| e.to_string());
    }
    let rgba = img.to_rgba8();
    write_rgba_png_checked(check, dst_png, rgba.width(), rgba.height(), rgba.as_raw())
}

/// Convert any non-native external format (PSD, HEIC, AVIF, SVG, PDF, RAW, GIF, BMP)
/// into either multi-layer PSD descriptors or a crisp lossless RGBA PNG ready for GIMP import.
#[cfg(test)]
pub fn prepare_external_import(src: &Path, work_root: &Path) -> Result<ExternalImportResult, String> {
    prepare_external_import_checked(src, work_root, &|| Ok(()))
}

struct ImportStage {
    dir: PathBuf,
    keep: bool,
}

impl Drop for ImportStage {
    fn drop(&mut self) {
        if !self.keep { let _ = fs::remove_dir_all(&self.dir); }
    }
}

pub fn prepare_external_import_checked(
    src: &Path, work_root: &Path, check: crate::vision::Check<'_>,
) -> Result<ExternalImportResult, String> {
    check()?;
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported")
        .to_string();
    if ext == "hdr" {
        // The Radiance decoder in document.importImage returns linear float pixels.
        return Ok(ExternalImportResult {
            alpha_channels: Vec::new(),
            kind: "raster".into(), name: stem, width: 0, height: 0, bit_depth: 32,
            raster_path: Some(src.to_string_lossy().into_owned()), layers: Vec::new(),
            warnings: Vec::new(), format_label: "Radiance HDR".into(),
            dpi_x: None, dpi_y: None, icc_path: None, exif_path: None, xmp_path: None,
        });
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let seq = IMPORT_SEQ.fetch_add(1, Ordering::Relaxed);
    let job_dir = work_root.join(format!("import-{ts}-{}-{seq}", std::process::id()));
    fs::create_dir_all(work_root).map_err(|e| format!("Failed creating import root: {e}"))?;
    fs::create_dir(&job_dir).map_err(|e| format!("Failed creating import dir: {e}"))?;
    let mut stage = ImportStage { dir: job_dir, keep: false };
    let result = decode_external_import(src, &ext, stem, &stage.dir, check)?;
    check()?;
    stage.keep = true;
    Ok(result)
}

fn decode_external_import(
    src: &Path, ext: &str, stem: String, job_dir: &Path, check: crate::vision::Check<'_>,
) -> Result<ExternalImportResult, String> {
    let mut warnings = Vec::new();

    if ext == "psd" || ext == "psb" {
        let mut fallback_meta: Option<PsdResourceMeta> = None;
        // Use the same file contents for layers, metadata and any fallback. A second
        // full PSB read is costly and could silently mix two different revisions.
        let data = fs::read(src).map_err(|e| format!("Failed reading PSD: {e}"))?;
        check()?;
        let layers = read_psd_layers_checked(&data, job_dir, &mut warnings, check);
        check()?;
        match layers {
            Ok((w, h, bit_depth, layers, res_meta)) if !layers.is_empty() => {
                warnings.extend(res_meta.warnings);
                let label = if ext == "psb" {
                    "Photoshop PSB (Multi-Layer)"
                } else {
                    "Photoshop PSD (Multi-Layer)"
                };
                return Ok(ExternalImportResult {
                    alpha_channels: res_meta.alpha_channels,
                    bit_depth,
                    kind: "psd-layers".into(),
                    name: stem,
                    width: w,
                    height: h,
                    raster_path: None,
                    layers,
                    warnings,
                    format_label: label.into(),
                    dpi_x: res_meta.dpi_x,
                    dpi_y: res_meta.dpi_y,
                    icc_path: res_meta.icc_path,
                    exif_path: res_meta.exif_path,
                    xmp_path: res_meta.xmp_path,
                });
            }
            Ok((_, _, _, _, res_meta)) => {
                fallback_meta = Some(res_meta);
            }
            Err(PsdLayerError::HostileLimit(reason)) => return Err(reason.into()),
            Err(PsdLayerError::CumulativeLimit(warning)) => warnings.push(warning.into()),
            Err(PsdLayerError::Decode(err)) => warnings.push(format!("PSD layers could not be imported. Using the flat composite. {err}")),
        }
        let res_meta = fallback_meta.unwrap_or_else(|| extract_psd_resource_meta(&data, job_dir));
        warnings.extend(res_meta.warnings);
        // Pure-Rust merged composite fallback for flattened PSD/PSB (works on macOS, Linux, Windows!)
        let out_png = job_dir.join(format!("{stem}.png"));
        if decode_psd_composite(&data, &out_png).is_err() {
            drop(data);
            #[cfg(target_os = "macos")]
            sips_to_png(check, src, &out_png)?;
            #[cfg(not(target_os = "macos"))]
            return Err(format!("Could not decode PSD/PSB composite from {}", src.display()));
        }
        return Ok(ExternalImportResult {
            alpha_channels: res_meta.alpha_channels,
            bit_depth: png_depth(&out_png)?,
            kind: "raster".into(),
            name: stem,
            width: 0,
            height: 0,
            raster_path: Some(out_png.to_string_lossy().to_string()),
            layers: Vec::new(),
            warnings,
            format_label: if ext == "psb" {
                "Photoshop PSB (Composite)".into()
            } else {
                "Photoshop PSD (Composite)".into()
            },
            dpi_x: res_meta.dpi_x,
            dpi_y: res_meta.dpi_y,
            icc_path: res_meta.icc_path,
            exif_path: res_meta.exif_path,
            xmp_path: res_meta.xmp_path,
        });
    }

    if ext == "svg" {
        let out_png = job_dir.join(format!("{stem}.png"));
        #[cfg(target_os = "macos")]
        let rsvg_bin = if Path::new("/opt/homebrew/bin/rsvg-convert").is_file() {
            "/opt/homebrew/bin/rsvg-convert"
        } else {
            "rsvg-convert"
        };
        #[cfg(not(target_os = "macos"))]
        let rsvg_bin = "rsvg-convert";
        let status = crate::vision::command_output(check, crate::cli_command(rsvg_bin)
            .args([
                "-w",
                "2048",
                "--keep-aspect-ratio",
                "-o",
                out_png.to_string_lossy().as_ref(),
                src.to_string_lossy().as_ref(),
            ]));
        check()?;
        if let Ok(out) = status {
            if out.status.success() && out_png.is_file() {
                return Ok(ExternalImportResult {
                    alpha_channels: Vec::new(),
                    bit_depth: png_depth(&out_png)?,
                    kind: "raster".into(),
                    name: stem,
                    width: 0,
                    height: 0,
                    raster_path: Some(out_png.to_string_lossy().to_string()),
                    layers: Vec::new(),
                    warnings,
                    format_label: "SVG Vector (2048px)".into(),
                    dpi_x: None, dpi_y: None, icc_path: None, exif_path: None, xmp_path: None,
                });
            }
        }
        sips_to_png(check, src, &out_png)?;
        return Ok(ExternalImportResult {
            alpha_channels: Vec::new(),
            bit_depth: png_depth(&out_png)?,
            kind: "raster".into(),
            name: stem,
            width: 0,
            height: 0,
            raster_path: Some(out_png.to_string_lossy().to_string()),
            layers: Vec::new(),
            warnings,
            format_label: "SVG Vector".into(),
            dpi_x: None, dpi_y: None, icc_path: None, exif_path: None, xmp_path: None,
        });
    }

    if ext == "pdf" {
        let prefix = job_dir.join(&stem);
        let out_png = job_dir.join(format!("{stem}.png"));
        #[cfg(target_os = "macos")]
        let pdftoppm = if Path::new("/opt/homebrew/bin/pdftoppm").is_file() {
            "/opt/homebrew/bin/pdftoppm"
        } else {
            "pdftoppm"
        };
        #[cfg(not(target_os = "macos"))]
        let pdftoppm = "pdftoppm";
        let status = crate::vision::command_output(check, crate::cli_command(pdftoppm)
            .args([
                "-png",
                "-r",
                "300",
                "-f",
                "1",
                "-l",
                "1",
                "-singlefile",
                src.to_string_lossy().as_ref(),
                prefix.to_string_lossy().as_ref(),
            ]));
        check()?;
        if let Ok(out) = status {
            if out.status.success() && out_png.is_file() {
                return Ok(ExternalImportResult {
                    alpha_channels: Vec::new(),
                    bit_depth: png_depth(&out_png)?,
                    kind: "raster".into(),
                    name: stem,
                    width: 0,
                    height: 0,
                    raster_path: Some(out_png.to_string_lossy().to_string()),
                    layers: Vec::new(),
                    warnings,
                    format_label: "PDF Page 1 (300 DPI)".into(),
                    dpi_x: Some(300.0), dpi_y: Some(300.0), icc_path: None, exif_path: None, xmp_path: None,
                });
            }
        }
        sips_to_png(check, src, &out_png)?;
        return Ok(ExternalImportResult {
            alpha_channels: Vec::new(),
            bit_depth: png_depth(&out_png)?,
            kind: "raster".into(),
            name: stem,
            width: 0,
            height: 0,
            raster_path: Some(out_png.to_string_lossy().to_string()),
            layers: Vec::new(),
            warnings,
            format_label: "PDF Document".into(),
            dpi_x: None, dpi_y: None, icc_path: None, exif_path: None, xmp_path: None,
        });
    }

    // Cross-platform pure-Rust decode first for GIF, BMP, PNG, JPEG, WebP;
    // macOS sips handles HEIC, HEIF, AVIF, and Camera RAW (DNG, CR2, CR3, NEF, ARW, ORF, RAF).
    let out_png = job_dir.join(format!("{stem}.png"));
    if decode_with_image_crate_to_png(check, src, &out_png).is_err() {
        check()?;
        sips_to_png(check, src, &out_png)?;
    }
    Ok(ExternalImportResult {
        alpha_channels: Vec::new(),
        bit_depth: png_depth(&out_png)?,
        kind: "raster".into(),
        name: stem,
        width: 0,
        height: 0,
        raster_path: Some(out_png.to_string_lossy().to_string()),
        layers: Vec::new(),
        warnings,
        format_label: ext.to_uppercase(),
        dpi_x: None, dpi_y: None, icc_path: None, exif_path: None, xmp_path: None,
    })
}

/// Convert a lossless PNG exported by GIMP worker into HEIC or PDF via macOS sips.
pub fn convert_png_to_external_format(
    check: crate::vision::Check<'_>,
    src_png: &Path,
    dest: &Path,
    format: &str,
    quality: u32,
) -> Result<u64, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (src_png, dest, quality, check);
        return Err(format!(
            "Exporting .{format} via Apple sips is only available on macOS; use PNG, JPEG, WebP, TIFF, PSD/PSB, or XCF on this platform."
        ));
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = crate::cli_command("/usr/bin/sips");
        cmd.args(["-s", "format", format]);
        if format == "heic" {
            cmd.args(["-s", "formatOptions", &quality.clamp(10, 100).to_string()]);
        }
        let tmp = PathBuf::from(format!("{}.tmp.{}", dest.display(), format));
        cmd.args([
            src_png.to_string_lossy().as_ref(),
            "--out",
            tmp.to_string_lossy().as_ref(),
        ]);
        let out = crate::vision::command_output(check, &mut cmd).inspect_err(|_| {
            let _ = fs::remove_file(&tmp);
        })?;
        if !out.status.success() || !tmp.is_file() {
            let _ = fs::remove_file(&tmp);
            return Err(format!(
                "macOS sips failed exporting {format}: {}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        fs::rename(&tmp, dest).map_err(|e| format!("Failed finalizing {format}: {e}"))?;
        let bytes = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
        Ok(bytes)
    }
}

/// Pure-Rust baseline 4-channel 8-bit CMYK TIFF encoder (works on macOS, Linux, and Windows with zero dependencies!).
pub fn write_pure_rust_cmyk_tiff(
    dest: &Path,
    width: u32,
    height: u32,
    rgba: &[u8],
) -> Result<u64, String> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 || rgba.len() < w * h * 4 {
        return Err("Invalid RGBA buffer for CMYK TIFF".into());
    }
    let mut cmyk = Vec::with_capacity(w * h * 4);
    for px in rgba.chunks_exact(4).take(w * h) {
        let a = px[3] as f32 / 255.0;
        // Matte over pure white paper
        let r = (px[0] as f32 / 255.0) * a + (1.0 - a);
        let g = (px[1] as f32 / 255.0) * a + (1.0 - a);
        let b = (px[2] as f32 / 255.0) * a + (1.0 - a);
        let k = 1.0 - r.max(g).max(b);
        let (c, m, y) = if k >= 0.9999 {
            (0.0, 0.0, 0.0)
        } else {
            let inv = 1.0 / (1.0 - k);
            ((1.0 - r - k) * inv, (1.0 - g - k) * inv, (1.0 - b - k) * inv)
        };
        cmyk.push((c * 255.0).round().clamp(0.0, 255.0) as u8);
        cmyk.push((m * 255.0).round().clamp(0.0, 255.0) as u8);
        cmyk.push((y * 255.0).round().clamp(0.0, 255.0) as u8);
        cmyk.push((k * 255.0).round().clamp(0.0, 255.0) as u8);
    }

    // Little-endian Baseline TIFF with PhotometricInterpretation = 5 (Separated / CMYK), SamplesPerPixel = 4
    let mut tif: Vec<u8> = Vec::with_capacity(256 + cmyk.len());
    tif.extend_from_slice(b"II");
    tif.extend_from_slice(&42u16.to_le_bytes());
    let ifd_offset = 8u32;
    tif.extend_from_slice(&ifd_offset.to_le_bytes());

    let num_entries = 10u16;
    let bps_offset = ifd_offset + 2 + (num_entries as u32) * 12 + 4;
    let strip_offset = bps_offset + 8;

    let push_entry = |buf: &mut Vec<u8>, tag: u16, typ: u16, count: u32, val: u32| {
        buf.extend_from_slice(&tag.to_le_bytes());
        buf.extend_from_slice(&typ.to_le_bytes());
        buf.extend_from_slice(&count.to_le_bytes());
        buf.extend_from_slice(&val.to_le_bytes());
    };

    tif.extend_from_slice(&num_entries.to_le_bytes());
    push_entry(&mut tif, 256, 4, 1, width); // ImageWidth
    push_entry(&mut tif, 257, 4, 1, height); // ImageLength
    push_entry(&mut tif, 258, 3, 4, bps_offset); // BitsPerSample = [8,8,8,8]
    push_entry(&mut tif, 259, 3, 1, 1); // Compression = None
    push_entry(&mut tif, 262, 3, 1, 5); // PhotometricInterpretation = 5 (CMYK Separated)
    push_entry(&mut tif, 273, 4, 1, strip_offset); // StripOffsets
    push_entry(&mut tif, 277, 3, 1, 4); // SamplesPerPixel = 4
    push_entry(&mut tif, 278, 4, 1, height); // RowsPerStrip
    push_entry(&mut tif, 279, 4, 1, cmyk.len() as u32); // StripByteCounts
    push_entry(&mut tif, 284, 3, 1, 1); // PlanarConfiguration = Chunky
    tif.extend_from_slice(&0u32.to_le_bytes()); // Next IFD = 0
    for _ in 0..4 {
        tif.extend_from_slice(&8u16.to_le_bytes());
    }
    tif.extend_from_slice(&cmyk);

    let tmp = PathBuf::from(format!("{}.tmp.tif", dest.display()));
    fs::write(&tmp, &tif).map_err(|e| format!("Failed writing CMYK TIFF: {e}"))?;
    fs::rename(&tmp, dest).map_err(|e| format!("Failed finalizing CMYK TIFF: {e}"))?;
    Ok(tif.len() as u64)
}

/// Convert an opaque RGB image into a genuine 4-channel CMYK TIFF or JPEG via Apple ColorSync (`sips --matchTo`),
/// with automatic pure-Rust CMYK TIFF fallback on non-Apple platforms!
pub fn convert_rgb_to_cmyk_format(
    check: crate::vision::Check<'_>,
    src_rgb: &Path,
    dest: &Path,
    target_format: &str,
    quality: u32,
    icc_path: Option<&str>,
) -> Result<u64, String> {
    #[cfg(target_os = "macos")]
    {
        if Path::new("/usr/bin/sips").is_file() {
            let profile = icc_path
                .filter(|p| !p.trim().is_empty() && Path::new(p).is_file())
                .unwrap_or("/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc");
            let ext = if target_format == "jpeg" { "jpg" } else { "tif" };
            let tmp = PathBuf::from(format!("{}.tmp.{ext}", dest.display()));
            let mut cmd = crate::cli_command("/usr/bin/sips");
            cmd.args(["-s", "format", target_format]);
            if target_format == "jpeg" {
                cmd.args(["-s", "formatOptions", &quality.clamp(10, 100).to_string()]);
            }
            cmd.args([
                "--matchTo",
                profile,
                src_rgb.to_string_lossy().as_ref(),
                "--out",
                tmp.to_string_lossy().as_ref(),
            ]);
            if let Ok(out) = crate::vision::command_output(check, &mut cmd) {
                if out.status.success() && tmp.is_file() {
                    fs::rename(&tmp, dest)
                        .map_err(|e| format!("Failed finalizing CMYK {target_format}: {e}"))?;
                    return Ok(fs::metadata(dest).map(|m| m.len()).unwrap_or(0));
                }
            }
            let _ = fs::remove_file(&tmp);
        }
    }
    check()?;
    let _ = (quality, icc_path);
    if target_format == "tiff" {
        if let Ok((w, h, rgba)) = decode_image_checked(src_rgb, check) {
            check()?;
            return write_pure_rust_cmyk_tiff(dest, w, h, &rgba);
        }
    }
    Err(format!(
        "CMYK {target_format} export requires Apple ColorSync on macOS or ImageMagick on Linux/Windows"
    ))
}

/// Pure-Rust Animated GIF89a encoder (6x6x6 RGB cube + 40 gray ramp, NETSCAPE2.0 loop, valid LZW).
/// Works 100% offline on macOS, Linux, and Windows with zero external binaries or crates.
pub fn write_animated_gif89a(
    check: crate::vision::Check<'_>, dest_path: &Path,
    width: u16,
    height: u16,
    delay_cs: u16,
    frames_rgba: &[Vec<u8>],
) -> Result<u64, String> {
    if width == 0 || height == 0 || frames_rgba.is_empty() {
        return Err("Animated GIF requires non-empty dimensions and at least 1 frame".into());
    }
    let pixel_count = width as usize * height as usize;
    for (idx, fr) in frames_rgba.iter().enumerate() {
        if fr.len() < pixel_count * 4 {
            return Err(format!("GIF frame {} truncated ({} < {})", idx, fr.len(), pixel_count * 4));
        }
    }

    // Build 256-color Global Color Table: 216 RGB cube (6x6x6) + 40 fine grayscale steps
    let mut gct = Vec::with_capacity(256 * 3);
    for r in 0..6u8 {
        for g in 0..6u8 {
            for b in 0..6u8 {
                gct.push(r * 51);
                gct.push(g * 51);
                gct.push(b * 51);
            }
        }
    }
    for i in 0..40u8 {
        let v = ((i as u32 * 255) / 39) as u8;
        gct.push(v);
        gct.push(v);
        gct.push(v);
    }

    let quantize_frame = |rgba: &[u8]| -> Result<Vec<u8>, String> {
        let mut out = Vec::with_capacity(pixel_count);
        for i in 0..pixel_count {
            if i % 16384 == 0 { check()?; }
            let o = i * 4;
            let a = rgba[o + 3] as u32;
            // Matte semi-transparent pixels over deep studio dark
            let r = ((rgba[o] as u32 * a + 15 * (255 - a)) / 255) as u8;
            let g = ((rgba[o + 1] as u32 * a + 18 * (255 - a)) / 255) as u8;
            let b = ((rgba[o + 2] as u32 * a + 24 * (255 - a)) / 255) as u8;
            let max_c = r.max(g).max(b);
            let min_c = r.min(g).min(b);
            if max_c.saturating_sub(min_c) <= 8 {
                let gi = ((r as u32 + g as u32 + b as u32) * 39 / (3 * 255)).min(39) as u8;
                out.push(216 + gi);
            } else {
                let ri = ((r as u32 * 5 + 127) / 255).min(5) as u8;
                let gi = ((g as u32 * 5 + 127) / 255).min(5) as u8;
                let bi = ((b as u32 * 5 + 127) / 255).min(5) as u8;
                out.push(ri * 36 + gi * 6 + bi);
            }
        }
        Ok(out)
    };

    // Standard variable-width GIF LZW compressor (min_code_size = 8)
    let lzw_compress = |indices: &[u8]| -> Result<Vec<u8>, String> {
        let min_code_size: u8 = 8;
        let clear_code: u16 = 256;
        let eoi_code: u16 = 257;

        let mut bit_buf: u32 = 0;
        let mut bit_count: u8 = 0;
        let mut stream = Vec::with_capacity(indices.len() / 2 + 64);

        let mut emit = |code: u16, code_size: u8, s: &mut Vec<u8>| {
            bit_buf |= (code as u32) << bit_count;
            bit_count += code_size;
            while bit_count >= 8 {
                s.push((bit_buf & 0xFF) as u8);
                bit_buf >>= 8;
                bit_count -= 8;
            }
        };

        let mut dict: std::collections::HashMap<(u16, u8), u16> = std::collections::HashMap::with_capacity(4096);
        let mut next_code: u16 = 258;
        let mut code_size: u8 = 9;
        emit(clear_code, code_size, &mut stream);

        if let Some(&first) = indices.first() {
            let mut prefix = first as u16;
            for (i, &k) in indices[1..].iter().enumerate() {
                if i % 16384 == 0 { check()?; }
                if let Some(&existing) = dict.get(&(prefix, k)) {
                    prefix = existing;
                } else {
                    emit(prefix, code_size, &mut stream);
                    if next_code < 4096 {
                        dict.insert((prefix, k), next_code);
                        next_code += 1;
                        if next_code > (1u16 << code_size) && code_size < 12 {
                            code_size += 1;
                        }
                    } else {
                        emit(clear_code, code_size, &mut stream);
                        dict.clear();
                        next_code = 258;
                        code_size = 9;
                    }
                    prefix = k as u16;
                }
            }
            emit(prefix, code_size, &mut stream);
        }
        emit(eoi_code, code_size, &mut stream);
        if bit_count > 0 {
            stream.push((bit_buf & 0xFF) as u8);
        }

        // Pack into GIF sub-blocks (<= 255 bytes each)
        let mut blocks = Vec::with_capacity(stream.len() + stream.len() / 255 + 4);
        blocks.push(min_code_size);
        for chunk in stream.chunks(255) {
            blocks.push(chunk.len() as u8);
            blocks.extend_from_slice(chunk);
        }
        blocks.push(0); // block terminator
        Ok(blocks)
    };

    let mut gif = Vec::with_capacity(pixel_count * frames_rgba.len() / 2 + 1024);
    // Header + Logical Screen Descriptor
    gif.extend_from_slice(b"GIF89a");
    gif.extend_from_slice(&width.to_le_bytes());
    gif.extend_from_slice(&height.to_le_bytes());
    gif.push(0xF7); // GCT flag=1, color res=7, sort=0, GCT size=7 (256 entries)
    gif.push(0);    // background color index
    gif.push(0);    // pixel aspect ratio
    gif.extend_from_slice(&gct);

    // NETSCAPE2.0 Infinite Loop Extension
    gif.extend_from_slice(&[
        0x21, 0xFF, 0x0B,
        b'N', b'E', b'T', b'S', b'C', b'A', b'P', b'E', b'2', b'.', b'0',
        0x03, 0x01, 0x00, 0x00, 0x00,
    ]);

    let delay = delay_cs.max(2);
    for frame in frames_rgba {
        // Graphic Control Extension
        gif.extend_from_slice(&[0x21, 0xF9, 0x04, 0x04]);
        gif.extend_from_slice(&delay.to_le_bytes());
        gif.extend_from_slice(&[0x00, 0x00]);
        // Image Descriptor
        gif.push(0x2C);
        gif.extend_from_slice(&0u16.to_le_bytes());
        gif.extend_from_slice(&0u16.to_le_bytes());
        gif.extend_from_slice(&width.to_le_bytes());
        gif.extend_from_slice(&height.to_le_bytes());
        gif.push(0x00); // no local color table, non-interlaced
        let idx = quantize_frame(frame)?;
        gif.extend_from_slice(&lzw_compress(&idx)?);
    }
    gif.push(0x3B); // GIF Trailer

    check()?;
    fs::write(dest_path, &gif).map_err(|e| format!("Failed writing animated GIF: {e}"))?;
    Ok(gif.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_layer_mask_cannot_allocate_a_giant_document_projection() {
        let dir = std::env::temp_dir().join(format!("nc-mask-budget-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        for psb in [false, true] {
            let mut data = b"8BPS".to_vec();
            data.extend_from_slice(&(if psb { 2u16 } else { 1 }).to_be_bytes());
            data.extend_from_slice(&[0; 6]);
            data.extend_from_slice(&3u16.to_be_bytes());
            let dim = if psb { MAX_PSB_DIM } else { MAX_PSD_DIM };
            data.extend_from_slice(&dim.to_be_bytes());
            data.extend_from_slice(&dim.to_be_bytes());
            data.extend_from_slice(&[0, 8, 0, 3]);
            data.extend_from_slice(&[0; 8]);
            push_len_ver(&mut data, if psb { 76 } else { 72 }, psb);
            push_len_ver(&mut data, 68, psb);
            data.extend_from_slice(&1i16.to_be_bytes());
            data.extend_from_slice(&[0; 18]); // empty bounds, no channels
            data.extend_from_slice(b"8BIMnorm");
            data.extend_from_slice(&[255, 0, 0, 0]);
            data.extend_from_slice(&32u32.to_be_bytes());
            data.extend_from_slice(&20u32.to_be_bytes());
            data.extend_from_slice(&[0; 28]); // black mask, empty blend ranges and name
            assert_eq!(data.len(), if psb { 118 } else { 110 });
            let path = dir.join(if psb { "empty.psb" } else { "empty.psd" });
            fs::write(&path, &data).unwrap();
            let err = prepare_external_import(&path, &dir).unwrap_err();
            assert!(err.contains("pixel budget"), "{err}");
            data[14..22].copy_from_slice(&6000u32.to_be_bytes().repeat(2));
            fs::write(&path, &data).unwrap();
            let err = prepare_external_import(&path, &dir).unwrap_err();
            assert!(err.contains("layer and mask pixel budget"), "{err}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    // A grayscale PSD with identical PackBits-compressed layers and a real merged image.
    fn solid_psd(w: u32, h: u32, count: u16, mask: Option<(&[u8], &[u8])>) -> Vec<u8> {
        let row = packbits_encode(&vec![73; w as usize]);
        let mut plane = 1u16.to_be_bytes().to_vec();
        plane.extend_from_slice(&(row.len() as u16).to_be_bytes().repeat(h as usize));
        plane.extend_from_slice(&row.repeat(h as usize));
        let mut record = [0, 0, h, w].map(u32::to_be_bytes).concat();
        record.extend_from_slice(&(1 + u16::from(mask.is_some())).to_be_bytes());
        record.extend_from_slice(&0i16.to_be_bytes());
        push_len_ver(&mut record, plane.len(), false);
        if let Some((_, samples)) = mask {
            record.extend_from_slice(&(-3i16).to_be_bytes());
            push_len_ver(&mut record, samples.len() + 2, false);
        }
        record.extend_from_slice(b"8BIMnorm");
        record.extend_from_slice(&[255, 0, 0, 0]);
        let header = mask.map_or(&[][..], |m| m.0);
        push_len_ver(&mut record, header.len() + 12, false);
        push_len_ver(&mut record, header.len(), false);
        record.extend_from_slice(header);
        record.extend_from_slice(&[0; 8]);
        let mut info = count.to_be_bytes().to_vec();
        info.extend_from_slice(&record.repeat(count as usize));
        for _ in 0..count {
            info.extend_from_slice(&plane);
            if let Some((_, samples)) = mask {
                info.extend_from_slice(&[0, 0]);
                info.extend_from_slice(samples);
            }
        }
        if info.len() % 2 != 0 {
            info.push(0);
        }
        let mut data = b"8BPS".to_vec();
        data.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0, 0, 1]);
        data.extend_from_slice(&h.to_be_bytes());
        data.extend_from_slice(&w.to_be_bytes());
        data.extend_from_slice(&[0, 8, 0, 1]);
        data.extend_from_slice(&[0; 8]);
        push_len_ver(&mut data, info.len() + 8, false);
        push_len_ver(&mut data, info.len(), false);
        data.extend_from_slice(&info);
        data.extend_from_slice(&[0; 4]);
        data.extend_from_slice(&plane);
        data
    }

    // A valid one-pixel merged image would make an accidental fallback succeed.
    fn preflight_psd(side: u32, count: u16, channel: &[u8], mask: bool) -> Vec<u8> {
        let mut record = [0, 0, side, side].map(u32::to_be_bytes).concat();
        record.extend_from_slice(&u16::from(!channel.is_empty()).to_be_bytes());
        if !channel.is_empty() {
            record.extend_from_slice(&0i16.to_be_bytes());
            push_len_ver(&mut record, channel.len(), false);
        }
        record.extend_from_slice(b"8BIMnorm");
        record.extend_from_slice(&[255, 0, 0, 0]);
        let mask_len = if mask { 20 } else { 0 };
        let group = side == 0 && mask;
        push_len_ver(&mut record, 12 + mask_len + if group { 16 } else { 0 }, false);
        push_len_ver(&mut record, mask_len, false);
        record.resize(record.len() + mask_len + 8, 0);
        if group {
            record.extend_from_slice(b"8BIMlsct");
            record.extend_from_slice(&4u32.to_be_bytes());
            record.extend_from_slice(&1u32.to_be_bytes());
        }
        let mut info = count.to_be_bytes().to_vec();
        info.extend_from_slice(&record.repeat(count as usize));
        info.extend_from_slice(&channel.repeat(count as usize));
        if info.len() % 2 != 0 {
            info.push(0);
        }
        let mut data = solid_psd(1, 1, 1, None);
        data.truncate(34); // header, color mode data and resources
        push_len_ver(&mut data, info.len() + 8, false);
        push_len_ver(&mut data, info.len(), false);
        data.extend_from_slice(&info);
        data.extend_from_slice(&[0, 0, 0, 0, 0, 0, 73]);
        data
    }

    #[test]
    fn wave4_psd_empty_group_mask_budget_is_independent_of_file_padding() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-mask-projection"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("empty.psd");
        let mut data = preflight_psd(0, 1, &[], true);
        data[14..22].copy_from_slice(&16000u32.to_be_bytes().repeat(2));
        data.resize(4096, 0);
        let mut mask = [0i32, 0, 8, 8].map(i32::to_be_bytes).concat();
        mask.extend_from_slice(&[0; 4]);
        let mut tiny_mask = solid_psd(1, 1, 1, Some((&mask, &[73; 64])));
        tiny_mask[44..60].fill(0); // empty layer rect
        tiny_mask[14..22].copy_from_slice(&data[14..22]);
        tiny_mask.resize(4096, 0);
        for hostile in [&data, &tiny_mask] {
            fs::write(&path, hostile).unwrap();
            PSD_PAYLOAD_DECODES.set(0);
            assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
                Err(PsdLayerError::HostileLimit(PSD_MASK_LIMIT))));
            assert_eq!(prepare_external_import(&path, &dir).unwrap_err(), PSD_MASK_LIMIT);
            assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
            assert!(!dir.join("psd-mask-000.png").exists());
        }

        // Empty-bounds, black group masks remain valid on ordinary photos.
        data[14..18].copy_from_slice(&4000u32.to_be_bytes());
        data[18..22].copy_from_slice(&6000u32.to_be_bytes());
        fs::write(&path, data).unwrap();
        let result = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(result.layers[0].kind, "group");
        let mask = result.layers[0].mask_png_path.as_ref().unwrap();
        assert_eq!(image::image_dimensions(mask).unwrap(), (6000, 4000));
        assert_eq!(&fs::read(mask).unwrap()[24..26], &[8, 0]); // grayscale IHDR
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4_psd_damaged_large_channels_use_the_bounded_merged_image() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-damaged-layer"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("damaged.psd");
        let mut rle = vec![0, 1];
        rle.resize(2 + 1200 * 2 + 1200 * 1200 / 64, 0x80); // no-op runs
        let mut zip = ZlibEncoder::new(vec![0, 2], Compression::default());
        zip.write_all(&[73]).unwrap();
        let mut zip = zip.finish().unwrap();
        zip.resize(4096, 0); // plausible byte count, one decoded sample
        for (channel, message, decodes) in [
            (vec![0, 0, 73], "Truncated raw", 0),
            (vec![0, 99], "Unsupported PSD channel compression 99", 0),
            (vec![0, 1, 73], "Insufficient RLE", 0),
            (rle, "Insufficient RLE", 1),
            (zip, "Insufficient ZIP", 1),
        ] {
            fs::write(&path, preflight_psd(1200, 1, &channel, false)).unwrap();
            PSD_PAYLOAD_DECODES.set(0);
            assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
                Err(PsdLayerError::Decode(reason)) if reason.contains(message)));
            assert_eq!(PSD_PAYLOAD_DECODES.get(), decodes);
            assert!(!dir.join("psd-layer-000.png").exists());
            let result = prepare_external_import(&path, &dir).unwrap();
            assert_eq!(result.kind, "raster");
            assert!(result.warnings.iter().any(|w| w.contains("flat composite") && w.contains(message)));
            let png = image::open(result.raster_path.unwrap()).unwrap().into_rgba8();
            assert_eq!(png.dimensions(), (1, 1));
            assert_eq!(png.get_pixel(0, 0).0, [73, 73, 73, 255]);
        }

        // A real color plane plus a truncated alpha channel is recoverable
        // even above the no-payload threshold.
        let mut data = solid_psd(4100, 4100, 1, Some((&[], &[73])));
        data[68..70].copy_from_slice(&(-1i16).to_be_bytes());
        fs::write(&path, data).unwrap();
        PSD_PAYLOAD_DECODES.set(0);
        assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
            Err(PsdLayerError::Decode(reason)) if reason.contains("Truncated raw")));
        assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4b_slightly_truncated_large_grayscale_psd_falls_back_to_composite() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-short-grayscale"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("short.psd");
        let side = 4100u32;
        let pixels = (side * side) as usize;
        let mut channel = vec![0, 0]; // raw, missing just the last sample
        channel.resize(2 + pixels - 1, 19);
        let mut data = preflight_psd(side, 1, &channel, false);
        // Expand the fixture's one-pixel raw composite to the full canvas.
        data[14..22].copy_from_slice(&side.to_be_bytes().repeat(2));
        data.resize(data.len() + pixels - 1, 73);
        fs::write(&path, data).unwrap();

        PSD_PAYLOAD_DECODES.set(0);
        let reason = "Truncated raw PSD channel payload";
        assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
            Err(PsdLayerError::Decode(message)) if message == reason));
        assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
        let result = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(result.kind, "raster");
        assert!(result.layers.is_empty());
        assert!(result.warnings.iter().any(|w| w.contains("flat composite") && w.contains(reason)));
        let png = image::open(result.raster_path.unwrap()).unwrap().into_rgba8();
        assert_eq!(png.dimensions(), (side, side));
        assert_eq!(png.get_pixel(side - 1, side - 1).0, [73, 73, 73, 255]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4b_large_damaged_rle_and_unknown_compression_keep_the_merged_preview() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-damaged-rle"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("short.psd");
        for (side, comp, reason) in [
            (4096usize, 1, "Insufficient RLE"), // one byte below the 64x bound
            (4100, 1, "Insufficient RLE"),      // row lengths reveal the cut-off
            (4100, 99, "Unsupported PSD channel compression 99"),
        ] {
            let row = packbits_encode(&vec![19; side]);
            let mut channel = vec![0, comp];
            channel.extend_from_slice(&(row.len() as u16).to_be_bytes().repeat(side));
            channel.extend_from_slice(&row.repeat(side));
            channel.pop(); // incomplete final run
            fs::write(&path, preflight_psd(side as u32, 1, &channel, false)).unwrap();
            PSD_PAYLOAD_DECODES.set(0);
            assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
                Err(PsdLayerError::Decode(message)) if message.contains(reason)));
            assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
            let result = prepare_external_import(&path, &dir).unwrap();
            assert_eq!(result.kind, "raster");
            assert!(result.warnings.iter().any(|w| w.contains("flat composite") && w.contains(reason)));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3b_psd_nonempty_layers_preflight_before_allocating_or_flattening() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-psd-preflight"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("tiny.psd");
        let mut rle_table = vec![0, 1];
        rle_table.resize(2 + 4100 * 2, 0);
        for (side, count, channel, mask, expected) in [
            (16000u32, 1u16, vec![], false, "without pixel data"),
            (4100, 1, vec![0, 0], false, "without pixel data"),
            (4100, 1, rle_table, false, "without pixel data"),
            (4000, 3, vec![], false, "layer and mask"),
            (3000, 2, vec![], true, "layer and mask"),
        ] {
            let data = preflight_psd(side, count, &channel, mask);
            if side == 16000 {
                assert!(data.len() < 512);
            }
            fs::write(&path, data).unwrap();
            PSD_PAYLOAD_DECODES.set(0);
            assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
                Err(PsdLayerError::HostileLimit(reason)) if reason.contains(expected)));
            assert!(!dir.join("psd-layer-000.png").exists());
            assert!(prepare_external_import(&path, &dir).unwrap_err().contains(expected));
            assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4_psd_giant_layer_without_usable_channels_never_flattens() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-psd-coverage"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("padded.psd");
        let mut zip = ZlibEncoder::new(Vec::new(), Compression::default());
        zip.write_all(&[73]).unwrap();
        let compressed = zip.finish().unwrap();
        let mut rle = vec![0, 1];
        rle.resize(2 + 16_000 * 2, 0);
        rle.push(73);
        for (channel, reason) in [
            (vec![0, 0], "Truncated raw PSD channel payload"),
            (vec![0, 0, 73], "Truncated raw PSD channel payload"),
            (vec![0, 99, 73], "Unsupported PSD channel compression 99"),
            (vec![0, 1, 73], "Insufficient RLE PSD channel payload"),
            (rle, "Insufficient RLE PSD channel payload"),
            ([&[0, 2][..], &compressed].concat(), "Insufficient ZIP PSD channel payload"),
            ([&[0, 3][..], &compressed].concat(), "Insufficient ZIP PSD channel payload"),
        ] {
            let mut data = preflight_psd(16_000, 1, &channel, false);
            // Pad outside the channel so neither the tiny-file limit nor EOF protects us.
            data.resize(data.len().max(4096), 0);
            fs::write(&path, data).unwrap();
            PSD_PAYLOAD_DECODES.set(0);
            assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
                Err(PsdLayerError::HostileLimit(PSD_EMPTY_LAYER_LIMIT))));
            assert_eq!(PSD_PAYLOAD_DECODES.get(), 0);
            assert!(!dir.join("psd-layer-000.png").exists());
            assert_eq!(prepare_external_import(&path, &dir).unwrap_err(), PSD_EMPTY_LAYER_LIMIT);
            assert!(matches!(decode_psd_channel(&channel, 16_000, 16_000, 8, false, 0),
                Err(PsdLayerError::Decode(message)) if message == reason));
        }

        // A damaged mask with a valid color channel can use the composite.
        let mut mask = [0i32, 0, 2048, 1024].map(i32::to_be_bytes).concat();
        mask.extend_from_slice(&[255, 0, 0, 0]);
        fs::write(&path, solid_psd(1, 1, 1, Some((&mask, &[73])))).unwrap();
        assert!(matches!(read_psd_layers(&path, &dir, &mut Vec::new()),
            Err(PsdLayerError::Decode(reason)) if reason == "Truncated raw PSD channel payload"));
        assert!(!dir.join("psd-layer-000.png").exists());
        let result = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(result.kind, "raster");
        assert!(result.warnings[0].contains("Truncated raw"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3c_psd_checks_actual_rle_coverage_and_sample_depth() {
        // Exactly enough bytes at 64x expansion, but every run is a no-op.
        let mut channel = vec![0, 1];
        channel.resize(2 + 1024 * 4, 0);
        channel.resize(channel.len() + 2_097_152 / 64, 0x80);
        assert!(matches!(decode_psd_channel(&channel, 1024, 1024, 16, true, -2),
            Err(PsdLayerError::Decode(reason)) if reason == "Insufficient RLE PSD channel payload"));
        assert!(matches!(decode_psd_channel(&[0, 0, 1], 1024, 1024, 32, false, -3),
            Err(PsdLayerError::Decode(reason)) if reason == "Truncated raw PSD channel payload"));
        let padded = decode_psd_channel(&[0, 0, 1], 1024, 1024, 8, false, 0).unwrap();
        assert_eq!(padded.len(), MAX_PSD_PADDED_CHANNEL_BYTES);
        assert_eq!(padded[..2], [1, 0]);
    }

    #[test]
    fn cancelled_psd_import_removes_partially_decoded_layers() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-cancel-psd"));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("layers.psd");
        fs::write(&path, solid_psd(4, 1, 2, None)).unwrap();
        let check = || {
            if fs::read_dir(&dir).unwrap().flatten().any(|e| e.path().join("psd-layer-000.png").is_file()) {
                return Err("Operation cancelled".into());
            }
            Ok(())
        };
        assert_eq!(prepare_external_import_checked(&path, &dir, &check).unwrap_err(), "Operation cancelled");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert!(path.is_file());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3b_psd_short_mask_uses_enclosing_rect_with_padding_or_parameters() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-short-mask"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mask.psd");
        for params in [false, true] {
            let mut mask = [0i32, 1, 1, 3].map(i32::to_be_bytes).concat();
            mask.extend_from_slice(&[27, if params { 0x12 } else { 2 }]);
            if params {
                mask.extend_from_slice(&[3, 167]);
                mask.extend_from_slice(&1.5f64.to_be_bytes());
            } else {
                mask.extend_from_slice(&[0, 0]);
            }
            fs::write(&path, solid_psd(4, 1, 1, Some((&mask, &[37, 197])))).unwrap();
            let result = prepare_external_import(&path, &dir).unwrap();
            let layer = &result.layers[0];
            assert!(layer.mask_disabled);
            let pixels = image::open(layer.mask_png_path.as_ref().unwrap()).unwrap().into_luma8();
            assert_eq!(pixels.into_raw(), [27, 37, 197, 27]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3_psd_large_layers_and_cumulative_composite_fallback() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-psd-large"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("solid.psd");
        fs::write(&path, solid_psd(6000, 4000, 12, None)).unwrap();
        PSD_PAYLOAD_DECODES.set(0);
        let result = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(PSD_PAYLOAD_DECODES.get(), 12, "one RLE decode per layer");
        assert!(result.warnings.is_empty(), "{:?}", result.warnings);
        assert_eq!(result.layers.len(), 12);
        for layer in result.layers {
            assert_eq!(image::image_dimensions(&layer.png_path).unwrap(), (6000, 4000));
        }
        fs::write(&path, solid_psd(6000, 4000, 65, None)).unwrap();
        let result = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(result.kind, "raster");
        assert_eq!(result.warnings, ["PSD exceeded layered import pixel budget; opened merged composite instead."]);
        let merged = image::open(result.raster_path.unwrap()).unwrap().into_rgba8();
        assert_eq!(merged.dimensions(), (6000, 4000));
        assert_eq!(merged.get_pixel(5999, 3999).0, [73, 73, 73, 255]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3_psd_real_user_mask_uses_own_rect_flags_and_default() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-real-mask"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mask.psd");
        for params in [false, true] {
            let mut mask = [0i32, 0, 2, 4].map(i32::to_be_bytes).concat();
            mask.extend_from_slice(&[255, if params { 0x10 } else { 0 }, 2, 51]);
            mask.extend_from_slice(&[1i32, 1, 2, 3].map(i32::to_be_bytes).concat());
            assert_eq!(mask.len(), 36);
            if params {
                mask.extend_from_slice(&[0x0f, 145]);
                mask.extend_from_slice(&1.5f64.to_be_bytes());
                mask.push(220);
                mask.extend_from_slice(&2.5f64.to_be_bytes());
            }
            fs::write(&path, solid_psd(4, 2, 1, Some((&mask, &[37, 197])))).unwrap();
            let result = prepare_external_import(&path, &dir).unwrap();
            assert_eq!(result.kind, "psd-layers", "{:?}", result.warnings);
            let layer = &result.layers[0];
            assert!(layer.mask_disabled);
            let pixels = image::open(layer.mask_png_path.as_ref().unwrap()).unwrap().into_luma8();
            assert_eq!(pixels.into_raw(), [51, 51, 51, 51, 51, 37, 197, 51]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn flat_saved_alpha_is_not_transparency_and_failed_layers_warn() {
        let dir = std::env::temp_dir().join(format!("nc-flat-alpha-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("selection.psd");
        let mut data = b"8BPS".to_vec();
        data.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0, 0, 4]);
        data.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 0, 8, 0, 3]);
        data.extend_from_slice(&[0; 8]);
        for lm in [&[][..], &[0, 0, 0, 9][..]] {
            let mut flat = data.clone();
            push_len_ver(&mut flat, lm.len(), false);
            flat.extend_from_slice(lm);
            flat.extend_from_slice(&[0, 0, 10, 20, 30, 0]);
            fs::write(&path, flat).unwrap();
            let result = prepare_external_import(&path, &dir).unwrap();
            assert_eq!(result.warnings.is_empty(), lm.is_empty());
            let (_, _, pixels) = decode_png_to_rgba(Path::new(&result.raster_path.unwrap())).unwrap();
            assert_eq!(pixels, [10, 20, 30, 255]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn psd_import_warns_for_non_pixel_features_without_false_depth_loss() {
        let dir = std::env::temp_dir().join(format!("nc-features-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("features.psd");
        let mut data = b"8BPS".to_vec();
        data.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0, 0, 3]);
        data.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 0, 16, 0, 3]);
        data.extend_from_slice(&[0; 8]);
        let mut info = vec![0, 1]; // one 1x1 layer
        info.extend_from_slice(&[0; 8]);
        info.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 0, 0]);
        info.extend_from_slice(b"8BIMnorm");
        info.extend_from_slice(&[255, 0, 0, 0]);
        info.extend_from_slice(&48u32.to_be_bytes());
        info.extend_from_slice(&[0; 12]);
        for key in [b"curv", b"SoCo", b"vmsk"] {
            info.extend_from_slice(b"8BIM");
            info.extend_from_slice(key);
            info.extend_from_slice(&[0; 4]);
        }
        push_len_ver(&mut data, info.len() + 4, false);
        push_len_ver(&mut data, info.len(), false);
        data.extend_from_slice(&info);
        fs::write(&path, data).unwrap();
        let imported = prepare_external_import(&path, &dir).unwrap();
        assert_eq!(imported.bit_depth, 16);
        assert!(!imported.warnings.iter().any(|w| w.contains("converted to 8 bits")));
        for feature in ["adjustment", "fill", "shape"] {
            assert!(imported.warnings.iter().any(|w| w.contains(feature)), "{imported:?}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn psd_blend_modes_round_trip() {
        for (key, mode) in PSD_MODES {
            assert_eq!(psd_key_to_gimp_mode(key), *mode);
            assert_eq!(gimp_mode_to_psd_key(mode), *key);
        }
    }

    #[test]
    fn round10_xmp_falls_back_from_wide_guesses_and_requires_closure() {
        for prefix in [b" \0 \0", b" \0\0\0"] {
            let mut bytes = prefix.to_vec();
            bytes.extend_from_slice("<rdf:RDF>café</rdf:RDF>".as_bytes());
            while bytes.len() % 4 != 0 { bytes.push(b' '); }
            let packet = String::from_utf8(normalize_psd_xmp(&bytes).unwrap()).unwrap();
            assert_eq!(packet.trim(), "<rdf:RDF>café</rdf:RDF>");
        }
        for fragment in ["<rdf:RDF\0>", "<x:xmpmeta>", "<?xpacket begin=''?><rdf:RDF>"] {
            assert!(normalize_psd_xmp(fragment.as_bytes()).is_none(), "{fragment}");
        }
        for valid in ["<rdf:RDF/>", "<rdf:RDF xmlns:rdf='test' />"] {
            assert_eq!(normalize_psd_xmp(valid.as_bytes()).unwrap(), valid.as_bytes());
        }
    }

    #[test]
    fn round11_xmp_root_local_names_and_cdata_boundaries() {
        for xml in [
            "<a:xmpmeta xmlns:a='adobe:ns:meta/'/>", "<xmpmeta xmlns='adobe:ns:meta/'/>",
            "<x:xapmeta/>", "<r:RDF><![CDATA[inside]]></r:RDF>",
        ] {
            assert_eq!(normalize_psd_xmp(xml.as_bytes()).as_deref(), Some(xml.as_bytes()));
        }
        for xml in ["<rdf:RDF/><![CDATA[junk]]>", "<![CDATA[]]><rdf:RDF/>", "<a:Xmpmeta/>", "<rdf:rdf/>"] {
            assert!(normalize_psd_xmp(xml.as_bytes()).is_none(), "{xml}");
        }
    }

    #[test]
    fn round10_balanced_xmp_envelopes_and_xml_end_tag_whitespace() {
        for xml in [
            "<rdf:RDF></rdf:RDF >",
            "<x:xmpmeta><rdf:RDF /></x:xmpmeta\n>",
            "<?xpacket begin = ''?><x:xmpmeta><rdf:RDF></rdf:RDF\t></x:xmpmeta ><?xpacket end='r'?>",
        ] {
            assert_eq!(normalize_psd_xmp(xml.as_bytes()).as_deref(), Some(xml.as_bytes()));
        }
        for xml in [
            "<x:xmpmeta><rdf:RDF/>", "<x:xmpmeta><rdf:RDF></x:xmpmeta>",
            "<?xpacket begin=''?><rdf:RDF/>", "<?xpacket begin=''?><rdf:RDF/><?xpacket end='w'",
            "<x:xmpmeta><rdf:RDF/><!-- </x:xmpmeta> -->", "<rdf:RDF><rdf:RDF/>",
        ] {
            assert!(normalize_psd_xmp(xml.as_bytes()).is_none(), "{xml}");
        }
    }

    #[test]
    fn encodes_valid_animated_gif89a_frames() {
        let dir = std::env::temp_dir().join(format!("neuralchroma-gif-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let out = dir.join("anim.gif");
        let f1 = vec![40u8, 120, 240, 255].repeat(32 * 24);
        let f2 = vec![240u8, 80, 140, 255].repeat(32 * 24);
        let sz = write_animated_gif89a(&|| Ok(()), &out, 32, 24, 10, &[f1, f2]).expect("write gif");
        assert!(sz > 800);
        let bytes = fs::read(&out).unwrap();
        assert_eq!(&bytes[..6], b"GIF89a");
        assert_eq!(*bytes.last().unwrap(), 0x3B);
        let _ = fs::remove_dir_all(&dir);
    }

    // Without a LaunchServices extension mapping, sips -g aborts even on
    // valid PSDs (nil "format"). ImageIO can still decode the PSD. Require
    // that decode and probe its lossless output with the same assertions.
    #[cfg(target_os = "macos")]
    fn sips_psd_probe_source(path: &Path, width: u32, height: u32, depth: u16) -> PathBuf {
        let bytes = fs::read(path).unwrap();
        assert_eq!(&bytes[..4], b"8BPS");
        assert_eq!(&bytes[14..18], &height.to_be_bytes());
        assert_eq!(&bytes[18..22], &width.to_be_bytes());
        assert_eq!(&bytes[22..24], &depth.to_be_bytes());
        let formats = crate::cli_command("/usr/bin/sips").arg("--formats").output().unwrap();
        assert!(formats.status.success());
        let missing_extension = String::from_utf8_lossy(&formats.stdout).lines().any(|line| {
            let mut fields = line.split_whitespace();
            fields.next() == Some("com.adobe.photoshop-image") && fields.next() == Some("--")
        });
        if !missing_extension { return path.to_owned(); }
        let decoded = path.with_extension("imageio.png");
        let result = crate::cli_command("/usr/bin/sips").args(["-s", "format", "png"])
            .arg(path).arg("--out").arg(&decoded).output().unwrap();
        assert!(result.status.success(), "sips PSD decode: {}", String::from_utf8_lossy(&result.stderr));
        assert_eq!(image::image_dimensions(&decoded).unwrap(), (width, height));
        assert_eq!(fs::read(&decoded).unwrap()[24] as u16, depth, "ImageIO changed PNG sample depth");
        decoded
    }

    #[test]
    fn roundtrips_multilayer_psd_and_validates_with_macos_sips() {
        let dir = std::env::temp_dir().join("neuralchroma-psd-roundtrip-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let w = 64u32;
        let h = 48u32;
        let mut bg = vec![0u8; (w * h * 4) as usize];
        for px in bg.chunks_exact_mut(4) {
            px.copy_from_slice(&[30, 60, 120, 255]);
        }
        let mut fg = vec![0u8; (32 * 24 * 4) as usize];
        for px in fg.chunks_exact_mut(4) {
            px.copy_from_slice(&[240, 80, 50, 200]);
        }
        let mut mask_gray = vec![255u8; 32 * 24];
        for i in 0..(32 * 12) {
            mask_gray[i] = 40;
        }

        // Bottom-to-top Photoshop stack with:
        // - Background (root)
        // - Group "Effects ✨ Folder" containing:
        //   - "Accent Overlay — Café" (masked, clipped, multiply, 75%, hidden)
        let layers = vec![
            PsdExportLayer {
                kind: PsdLayerKind::Pixel,
                name: "Background".into(),
                x: 0,
                y: 0,
                width: w,
                height: h,
                opacity: 1.0,
                visible: true,
                mode: "normal".into(),
                clipped: false,
                rgba: bg.clone(),
                rgba16: None,
                mask: None,
            },
            PsdExportLayer {
                kind: PsdLayerKind::GroupEnd,
                name: "</Layer group>".into(),
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                opacity: 1.0,
                visible: true,
                mode: "normal".into(),
                clipped: false,
                rgba: Vec::new(),
                rgba16: None,
                mask: None,
            },
            PsdExportLayer {
                kind: PsdLayerKind::Pixel,
                name: "Accent Overlay — Café".into(),
                x: 16,
                y: 12,
                width: 32,
                height: 24,
                opacity: 0.75,
                visible: false,
                mode: "multiply".into(),
                clipped: true,
                rgba: fg,
                rgba16: None,
                mask: Some(PsdExportMask {
                    x: 16,
                    y: 12,
                    width: 32,
                    height: 24,
                    disabled: true,
                    gray: mask_gray,
                    gray16: None,
                }),
            },
            PsdExportLayer {
                kind: PsdLayerKind::GroupStart,
                name: "Effects ✨ Folder".into(),
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                opacity: 0.9,
                visible: true,
                mode: "pass-through".into(),
                clipped: false,
                rgba: Vec::new(),
                rgba16: None,
                mask: None,
            },
        ];

        let psd_path = dir.join("test-multi.psd");
        write_psd_multilayer_with_dpi(&psd_path, w, h, 300.0, 300.0, &layers, &bg).expect("write PSD");
        assert!(psd_path.is_file());

        // Read back with our pure-Rust multi-layer PSD reader
        let out_dir = dir.join("decoded");
        let (rw, rh, decoded) = read_psd_multilayer(&psd_path, &out_dir).expect("read PSD");
        assert_eq!((rw, rh), (64, 48));
        // Creation order: Background (root), Group "Effects ✨ Folder" (root), then its child "Accent Overlay — Café"
        assert_eq!(decoded.len(), 3);
        assert_eq!(decoded[0].kind, "layer");
        assert_eq!(decoded[0].name, "Background");
        assert_eq!(decoded[0].parent_id, None);
        assert_eq!(decoded[0].visible, true);

        assert_eq!(decoded[1].kind, "group");
        assert_eq!(decoded[1].name, "Effects ✨ Folder");
        assert_eq!(decoded[1].parent_id, None);
        assert_eq!(decoded[1].mode, "pass-through");
        assert!((decoded[1].opacity - 0.9).abs() < 0.02);

        assert_eq!(decoded[2].kind, "layer");
        assert_eq!(decoded[2].name, "Accent Overlay — Café");
        assert_eq!(decoded[2].parent_id.as_deref(), Some(decoded[1].id.as_str()));
        assert_eq!((decoded[2].x, decoded[2].y, decoded[2].width, decoded[2].height), (16, 12, 32, 24));
        assert_eq!(decoded[2].visible, false);
        assert_eq!(decoded[2].mode, "multiply");
        assert_eq!(decoded[2].clipped, true);
        assert!((decoded[2].opacity - 0.75).abs() < 0.02);
        assert!(decoded[2].mask_disabled);
        let mask_p = decoded[2].mask_png_path.as_ref().expect("mask png exported");
        assert!(Path::new(mask_p).is_file());
        let decoded_mask = image::open(mask_p).expect("decode exported mask").to_rgba8();
        assert_eq!(decoded_mask.dimensions(), (32, 24));
        assert_eq!(decoded_mask.get_pixel(0, 0)[0], 40);
        assert_eq!(decoded_mask.get_pixel(0, 20)[0], 255);

        // Verify pure-Rust composite fallback decoder works without macOS sips
        let comp_png = dir.join("composite-fallback.png");
        let (cw, ch) = decode_psd_composite_to_png(&psd_path, &comp_png).expect("decode composite");
        assert_eq!((cw, ch), (64, 48));
        assert!(comp_png.is_file());

        // Also validate our generated PSD parses cleanly in Apple macOS ImageIO (sips)!
        // Note: macOS 15 (Sequoia) ImageIO returns `<nil>` for multi-layer PSDs containing disabled masks/group dividers
        // while newer macOS releases parse full dimensions; verify when reported and always verify ColorSync CMYK TIFF.
        #[cfg(target_os = "macos")]
        {
            let probe_source = sips_psd_probe_source(&psd_path, w, h, 8);
            let out = crate::cli_command("/usr/bin/sips")
                .args(["-g", "pixelWidth", "-g", "pixelHeight"]).arg(&probe_source)
                .output()
                .expect("sips probe");
            let stdout = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success(), "sips failed: {stdout}");
            if !stdout.contains("pixelWidth: <nil>") {
                assert!(stdout.contains("pixelWidth: 64"), "unexpected sips width: {stdout}");
                assert!(stdout.contains("pixelHeight: 48"), "unexpected sips height: {stdout}");
            }

            // Also verify genuine 4-channel CMYK TIFF export via Apple ColorSync
            let rgb_jpg = dir.join("rgb-src.jpg");
            let cmyk_tif = dir.join("press-cmyk.tif");
            let s1 = crate::cli_command("/usr/bin/sips")
                .args(["-s", "format", "jpeg", comp_png.to_string_lossy().as_ref(), "--out", rgb_jpg.to_string_lossy().as_ref()])
                .output()
                .expect("rgb jpg");
            assert!(s1.status.success());
            let bytes = convert_rgb_to_cmyk_format(&|| Ok(()), &rgb_jpg, &cmyk_tif, "tiff", 95, None)
                .expect("CMYK TIFF export");
            assert!(bytes > 100);
            let probe = crate::cli_command("/usr/bin/sips")
                .args(["-g", "space", "-g", "samplesPerPixel", cmyk_tif.to_string_lossy().as_ref()])
                .output()
                .expect("probe cmyk");
            let p_out = String::from_utf8_lossy(&probe.stdout);
            assert!(p_out.contains("space: CMYK"), "expected CMYK: {p_out}");
            assert!(p_out.contains("samplesPerPixel: 4"), "expected 4 channels: {p_out}");
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn zipped_predicted_composite_resets_each_row_and_plane() {
        use std::io::Write;
        let mut psd = b"8BPS\0\x01".to_vec();
        psd.extend([0; 6]);
        psd.extend(3u16.to_be_bytes());
        psd.extend(2u32.to_be_bytes());
        psd.extend(2u32.to_be_bytes());
        psd.extend(8u16.to_be_bytes());
        psd.extend(3u16.to_be_bytes());
        psd.extend([0; 12]);
        psd.extend(3u16.to_be_bytes());
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(&[120,1, 2,255, 11,4, 30,2, 77,5, 80,2]).unwrap();
        psd.extend(enc.finish().unwrap());
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("flat.png");
        decode_psd_composite(&psd, &png).unwrap();
        let pic = image::open(png).unwrap().to_rgb8();
        assert_eq!(pic.as_raw(), &[120,11,77, 121,15,82, 2,30,80, 1,32,82]);
    }

    #[test]
    fn decodes_zip_predicted_16bit_and_cmyk_psd_channels() {
        use flate2::write::ZlibEncoder;
        use flate2::Compression;
        use std::io::Write;

        // 1. Test ZIP + Horizontal Prediction (comp=3) on 8-bit 4x2 plane
        let orig8: [u8; 8] = [10, 30, 60, 100, 200, 180, 150, 140];
        let mut delta8 = orig8;
        for row in 0..2 {
            for x in (1..4).rev() {
                delta8[row * 4 + x] = orig8[row * 4 + x].wrapping_sub(orig8[row * 4 + x - 1]);
            }
        }
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(&delta8).unwrap();
        let z8 = enc.finish().unwrap();
        let mut ch8 = Vec::with_capacity(2 + z8.len());
        ch8.extend_from_slice(&3u16.to_be_bytes());
        ch8.extend_from_slice(&z8);
        let dec8 = decode_psd_channel(&ch8, 4, 2, 8, false, 0).expect("decode comp=3 8-bit");
        assert_eq!(dec8, orig8);

        // 2. Raw 16-bit samples retain both bytes, in PSD byte order.
        let mut ch16 = vec![0u8, 0u8];
        for v in [0xFFFFu16, 0x8000u16, 0x0000u16, 0x4000u16] {
            ch16.extend_from_slice(&v.to_be_bytes());
        }
        let dec16 = decode_psd_channel(&ch16, 2, 2, 16, false, 0).expect("decode 16-bit");
        assert_eq!(dec16, ch16[2..]);

        // 3. Test CMYK inverted channel conversion (pure cyan C=100% -> ch0=0, ch1=255, ch2=255, ch3=255 -> RGB(0,255,255))
        let rgba = channels_to_rgba(1, 4, Some(&[0]), Some(&[255]), Some(&[255]), Some(&[255]), Some(&[255]));
        assert_eq!(rgba, vec![0, 255, 255, 255]);
    }

    #[test]
    fn float_psd_alpha_and_masks_keep_linear_coverage() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-psd-coverage"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("coverage.psd");
        let composite = dir.join("merged.png");
        let bounds = [0i32, 0, 1, 1].map(i32::to_be_bytes).concat();
        for mask in [-2i16, -3] {
            let mut info = (-1i16).to_be_bytes().to_vec(); // one layer, merged transparency
            info.extend_from_slice(&bounds);
            let channels = [0, 1, 2, -1, mask];
            info.extend_from_slice(&(channels.len() as u16).to_be_bytes());
            for id in channels {
                info.extend_from_slice(&id.to_be_bytes());
                info.extend_from_slice(&6u32.to_be_bytes()); // compression + one float
            }
            info.extend_from_slice(b"8BIMnorm");
            info.extend_from_slice(&[255, 0, 0, 0]);
            info.extend_from_slice(&32u32.to_be_bytes());
            info.extend_from_slice(&20u32.to_be_bytes());
            info.extend_from_slice(&bounds);
            info.extend_from_slice(&[255, 0, 0, 0]);
            info.extend_from_slice(&[0; 8]); // empty blend ranges and name
            for _ in channels {
                info.extend_from_slice(&[0, 0]);
                info.extend_from_slice(&0.5f32.to_be_bytes());
            }
            let mut data = b"8BPS".to_vec();
            data.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0, 0, 4]);
            data.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 0, 32, 0, 3]);
            data.extend_from_slice(&[0; 8]);
            push_len_ver(&mut data, info.len() + 8, false);
            push_len_ver(&mut data, info.len(), false);
            data.extend_from_slice(&info);
            data.extend_from_slice(&[0; 6]); // no global mask, uncompressed composite
            data.extend_from_slice(&0.5f32.to_be_bytes().repeat(4));
            fs::write(&path, data).unwrap();

            let (_, _, layers) = read_psd_multilayer(&path, &dir).unwrap();
            decode_psd_composite_to_png(&path, &composite).unwrap();
            let raw=fs::read(layers[0].float_path.as_ref().unwrap()).unwrap();
            assert_eq!(raw,0.5f32.to_ne_bytes().repeat(4));
            for png in [Path::new(&layers[0].png_path), &composite] {
                assert_eq!(decode_png_to_rgba(png).unwrap().2, [186, 186, 186, 128]);
            }
            let mask_path = layers[0].mask_png_path.as_deref().unwrap();
            assert_eq!(decode_png_to_rgba(Path::new(mask_path)).unwrap().2, [128, 128, 128, 255]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave2_deep_psd_and_psb_keep_low_bits_in_layer_and_composite() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nc-psd-depth"));
        fs::create_dir_all(&dir).unwrap();
        let pixels = [31000u16, 31001, 31002, 65535, 40000, 40001, 40002, 65535];
        let layers = [PsdExportLayer {
            kind: PsdLayerKind::Pixel, name: "Gradient".into(), x: 0, y: 0, width: 2, height: 1,
            opacity: 1.0, visible: true, mode: "normal".into(), clipped: false,
            rgba: Vec::new(), rgba16: Some(pixels.to_vec()), mask: Some(PsdExportMask {
                x: 0, y: 0, width: 2, height: 1, disabled: false,
                gray: Vec::new(), gray16: Some(vec![30000, 30001]),
            }),
        }];
        for is_psb in [false, true] {
            let path = dir.join(if is_psb { "test.psb" } else { "test.psd" });
            write_psd_or_psb_multilayer(&path, 2, 1, PsdWriteOptions {
                is_psb, bit_depth: 16, dpi_x: 72.0, dpi_y: 72.0,
            }, &layers, &[], Some(&pixels)).unwrap();
            let import = prepare_external_import(&path, &dir).unwrap();
            assert_eq!(serde_json::to_value(&import).unwrap()["bitDepth"], 16);
            let mask = image::open(import.layers[0].mask_png_path.as_ref().unwrap()).unwrap();
            assert_eq!(mask.into_luma16().into_raw(), [30000, 30001]);
            let comp = dir.join("composite.png");
            decode_psd_composite_to_png(&path, &comp).unwrap();
            for png in [Path::new(&import.layers[0].png_path), &comp] {
                let img = image::open(png).unwrap();
                assert_eq!(img.color(), image::ColorType::Rgba16);
                assert_eq!(img.into_rgba16().into_raw(), pixels);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn roundtrips_16bit_psd_and_psb_with_groups_masks_and_lr16() {
        let dir = std::env::temp_dir().join("neuralchroma-psd16-psb-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let w = 48u32;
        let h = 32u32;
        let npix = (w * h) as usize;
        let mut comp16 = Vec::with_capacity(npix * 4);
        for _ in 0..npix {
            comp16.extend_from_slice(&[12000u16, 32000u16, 58000u16, 65535u16]);
        }
        let mut fg16 = Vec::with_capacity(24 * 16 * 4);
        for _ in 0..(24 * 16) {
            fg16.extend_from_slice(&[61000u16, 20000u16, 10000u16, 65535u16]);
        }
        let mut mask16 = vec![65535u16; 24 * 16];
        for i in 0..(24 * 8) {
            mask16[i] = 8000u16;
        }

        let layers = vec![
            PsdExportLayer {
                kind: PsdLayerKind::Pixel,
                name: "16-Bit Base".into(),
                x: 0,
                y: 0,
                width: w,
                height: h,
                opacity: 1.0,
                visible: true,
                mode: "normal".into(),
                clipped: false,
                rgba: Vec::new(),
                rgba16: Some(comp16.clone()),
                mask: None,
            },
            PsdExportLayer {
                kind: PsdLayerKind::GroupEnd,
                name: "</Layer group>".into(),
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                opacity: 1.0,
                visible: true,
                mode: "normal".into(),
                clipped: false,
                rgba: Vec::new(),
                rgba16: None,
                mask: None,
            },
            PsdExportLayer {
                kind: PsdLayerKind::Pixel,
                name: "HDR Grade 16b".into(),
                x: 8,
                y: 6,
                width: 24,
                height: 16,
                opacity: 0.85,
                visible: true,
                mode: "screen".into(),
                clipped: true,
                rgba: Vec::new(),
                rgba16: Some(fg16),
                mask: Some(PsdExportMask {
                    x: 8,
                    y: 6,
                    width: 24,
                    height: 16,
                    disabled: false,
                    gray: Vec::new(),
                    gray16: Some(mask16),
                }),
            },
            PsdExportLayer {
                kind: PsdLayerKind::GroupStart,
                name: "Color Folder".into(),
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                opacity: 1.0,
                visible: true,
                mode: "pass-through".into(),
                clipped: false,
                rgba: Vec::new(),
                rgba16: None,
                mask: None,
            },
        ];

        for (is_psb, ext) in [(false, "psd"), (true, "psb")] {
            let out_path = dir.join(format!("layered-16bit.{ext}"));
            write_psd_or_psb_multilayer(
                &out_path,
                w,
                h,
                PsdWriteOptions {
                    is_psb,
                    bit_depth: 16,
                    dpi_x: 300.0,
                    dpi_y: 300.0,
                },
                &layers,
                &[],
                Some(&comp16),
            )
            .expect("write 16-bit PSD/PSB");

            let raw_bytes = fs::read(&out_path).unwrap();
            assert_eq!(&raw_bytes[0..4], b"8BPS");
            assert_eq!(u16::from_be_bytes([raw_bytes[4], raw_bytes[5]]), if is_psb { 2 } else { 1 });
            assert_eq!(u16::from_be_bytes([raw_bytes[22], raw_bytes[23]]), 16);
            // Verify Lr16 block is present
            assert!(raw_bytes.windows(8).any(|win| win == b"8BIMLr16"));

            // Round-trip read back via read_psd_multilayer (reads Lr16!)
            let dec_dir = dir.join(format!("dec-{ext}"));
            let (rw, rh, decoded) = read_psd_multilayer(&out_path, &dec_dir).expect("read 16-bit PSD/PSB");
            assert_eq!((rw, rh), (48, 32));
            assert_eq!(decoded.len(), 3);
            assert_eq!(decoded[0].name, "16-Bit Base");
            assert_eq!(decoded[1].kind, "group");
            assert_eq!(decoded[1].name, "Color Folder");
            assert_eq!(decoded[2].name, "HDR Grade 16b");
            assert_eq!(decoded[2].parent_id.as_deref(), Some(decoded[1].id.as_str()));
            assert!(decoded[2].clipped);
            let mpath = decoded[2].mask_png_path.as_ref().expect("16-bit mask extracted");
            let mimg = image::open(mpath).expect("decode 16-bit mask");
            let gray = mimg.as_luma16().expect("single-channel 16-bit mask");
            assert_eq!(gray.get_pixel(2, 2)[0], 8000);
            assert_eq!(gray.get_pixel(2, 14)[0], 65535);

            // Pure-Rust 16-bit composite fallback check
            let comp_png = dir.join(format!("comp16-{ext}.png"));
            let (cw, ch) = decode_psd_composite_to_png(&out_path, &comp_png).expect("decode 16-bit composite");
            assert_eq!((cw, ch), (48, 32));

            // Validate 16-bit PSD (v1) parses with bitsPerSample: 16 in Apple ImageIO (sips)
            #[cfg(target_os = "macos")]
            if !is_psb {
                let probe_source = sips_psd_probe_source(&out_path, w, h, 16);
                let probe = crate::cli_command("/usr/bin/sips")
                    .args(["-g", "pixelWidth", "-g", "pixelHeight", "-g", "bitsPerSample"]).arg(&probe_source)
                    .output()
                    .expect("sips probe 16-bit psd");
                let out = String::from_utf8_lossy(&probe.stdout);
                assert!(probe.status.success(), "sips 16-bit PSD failed: {out}");
                assert!(out.contains("bitsPerSample: 16"), "expected 16-bit PSD: {out}");
            }
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn d9_malformed_psd_and_psb_files_return_clean_errors_without_oom_or_stack_overflow() {
        let dir = std::env::temp_dir().join(format!("neuralchroma-psd-d9-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // 1. 102-byte PSD declaring absurd 0xFFFF_FFFF x 0xFFFF_FFFF dimensions
        let mut huge_psd = Vec::new();
        huge_psd.extend_from_slice(b"8BPS");
        huge_psd.extend_from_slice(&1u16.to_be_bytes());
        huge_psd.extend_from_slice(&[0u8; 6]);
        huge_psd.extend_from_slice(&4u16.to_be_bytes());
        huge_psd.extend_from_slice(&u32::MAX.to_be_bytes()); // height
        huge_psd.extend_from_slice(&u32::MAX.to_be_bytes()); // width
        huge_psd.extend_from_slice(&8u16.to_be_bytes());
        huge_psd.extend_from_slice(&3u16.to_be_bytes());
        huge_psd.extend_from_slice(&[0u8; 76]);
        let huge_path = dir.join("huge.psd");
        fs::write(&huge_path, &huge_psd).unwrap();
        assert!(decode_psd_composite_to_png(&huge_path, &dir.join("out.png")).is_err());
        assert!(read_psd_multilayer(&huge_path, &dir.join("dec1")).is_err());

        // 2. PSB with u64::MAX channel length
        let mut bad_psb = Vec::new();
        bad_psb.extend_from_slice(b"8BPS");
        bad_psb.extend_from_slice(&2u16.to_be_bytes()); // PSB
        bad_psb.extend_from_slice(&[0u8; 6]);
        bad_psb.extend_from_slice(&4u16.to_be_bytes());
        bad_psb.extend_from_slice(&16u32.to_be_bytes());
        bad_psb.extend_from_slice(&16u32.to_be_bytes());
        bad_psb.extend_from_slice(&8u16.to_be_bytes());
        bad_psb.extend_from_slice(&3u16.to_be_bytes());
        bad_psb.extend_from_slice(&0u32.to_be_bytes()); // color mode
        bad_psb.extend_from_slice(&0u32.to_be_bytes()); // resources
        let mut lm = Vec::new();
        let mut li = Vec::new();
        li.extend_from_slice(&1i16.to_be_bytes()); // 1 layer
        li.extend_from_slice(&0i32.to_be_bytes());
        li.extend_from_slice(&0i32.to_be_bytes());
        li.extend_from_slice(&16i32.to_be_bytes());
        li.extend_from_slice(&16i32.to_be_bytes());
        li.extend_from_slice(&1u16.to_be_bytes()); // 1 channel
        li.extend_from_slice(&0i16.to_be_bytes()); // Red
        li.extend_from_slice(&u64::MAX.to_be_bytes()); // max u64 channel length!
        lm.extend_from_slice(&(li.len() as u64).to_be_bytes());
        lm.extend_from_slice(&li);
        bad_psb.extend_from_slice(&(lm.len() as u64).to_be_bytes());
        bad_psb.extend_from_slice(&lm);
        let psb_path = dir.join("maxch.psb");
        fs::write(&psb_path, &bad_psb).unwrap();
        assert!(read_psd_multilayer(&psb_path, &dir.join("dec2")).is_err());

        // 3. Deeply nested groups (120 levels > MAX_PSD_GROUP_DEPTH 64) must fail cleanly, never stack overflow
        let mut deep_layers = Vec::new();
        for i in 0..120 {
            deep_layers.push(PsdExportLayer {
                kind: PsdLayerKind::GroupEnd,
                name: "</Layer group>".into(),
                x: 0, y: 0, width: 0, height: 0, opacity: 1.0, visible: true,
                mode: "normal".into(), clipped: false, rgba: Vec::new(), rgba16: None, mask: None,
            });
            let _ = i;
        }
        for i in 0..120 {
            deep_layers.push(PsdExportLayer {
                kind: PsdLayerKind::GroupStart,
                name: format!("G{i}"),
                x: 0, y: 0, width: 0, height: 0, opacity: 1.0, visible: true,
                mode: "normal".into(), clipped: false, rgba: Vec::new(), rgba16: None, mask: None,
            });
        }
        let deep_path = dir.join("deep.psd");
        let comp = vec![255u8; 4 * 4 * 4];
        write_psd_or_psb_multilayer(&deep_path, 4, 4, PsdWriteOptions { is_psb: false, bit_depth: 8, dpi_x: 72.0, dpi_y: 72.0 }, &deep_layers, &comp, None).unwrap();
        assert!(read_psd_multilayer(&deep_path, &dir.join("dec3")).is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn psd_pascal_and_unicode_layer_names_fit_worker_byte_limit() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("psd-names"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("names.psd");
        let pixels = vec![255; 16];
        let prefix = "a".repeat(239);
        let layer = PsdExportLayer {
            kind: PsdLayerKind::Pixel, name: format!("{prefix}🦊{}", "b".repeat(30)),
            x: 0, y: 0, width: 2, height: 2, opacity: 1.0, visible: true,
            mode: "normal".into(), clipped: false, rgba: pixels.clone(), rgba16: None, mask: None,
        };
        write_psd_multilayer_with_dpi(&path, 2, 2, 72.0, 72.0, &[layer], &pixels).unwrap();
        let (_, _, layers) = read_psd_multilayer(&path, &dir).unwrap();
        assert_eq!(layers[0].name, prefix);
        let mut raw = fs::read(&path).unwrap();
        let tag = raw.windows(8).position(|w| w == b"8BIMluni").unwrap();
        raw[tag + 4..tag + 8].copy_from_slice(b"skip");
        fs::write(&path, raw).unwrap();
        let (_, _, layers) = read_psd_multilayer(&path, &dir).unwrap();
        assert_eq!(layers[0].name, format!("{prefix}_"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave5_psd_resource_dpi_and_icc() {
        let dir = std::env::temp_dir().join(format!("nc-wave5-psd-meta-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let psd_path = dir.join("tagged.psd");
        let comp = vec![200u8; 4 * 4 * 4];
        let fake_icc = b"MOCK_ICC_PROFILE_BYTES_1234";
        let layers = vec![PsdExportLayer {
            kind: PsdLayerKind::Pixel,
            name: "Base".into(),
            x: 0, y: 0, width: 4, height: 4,
            opacity: 1.0, visible: true, mode: "normal".into(), clipped: false,
            rgba: comp.clone(), rgba16: None, mask: None,
        }];
        write_psd_multilayer_with_metadata(
            &psd_path,
            4,
            4,
            PsdWriteOptions { is_psb: false, bit_depth: 8, dpi_x: 144.0, dpi_y: 144.0 },
            &layers,
            &comp,
            None,
            PsdMetadata { icc: fake_icc, ..Default::default() }, &|| Ok(()),
        )
        .unwrap();
        let res = prepare_external_import(&psd_path, &dir.join("work")).unwrap();
        assert_eq!(res.kind, "psd-layers");
        assert!((res.dpi_x.expect("dpi_x") - 144.0).abs() < 0.01);
        assert!((res.dpi_y.expect("dpi_y") - 144.0).abs() < 0.01);
        let icc_path = res.icc_path.expect("icc_path");
        assert_eq!(fs::read(&icc_path).unwrap(), fake_icc);

        // Metric display unit (hResUnit=2, vResUnit=2) still stores hRes/vRes in pixels/inch per PSD spec (must NOT multiply by 2.54!)
        let mut metric_res = Vec::new();
        metric_res.extend_from_slice(b"8BIM");
        metric_res.extend_from_slice(&0x03EDu16.to_be_bytes());
        metric_res.extend_from_slice(&[0u8, 0u8]);
        metric_res.extend_from_slice(&16u32.to_be_bytes());
        metric_res.extend_from_slice(&((300u32) << 16).to_be_bytes());
        metric_res.extend_from_slice(&2u16.to_be_bytes()); // hResUnit = ppcm display flag
        metric_res.extend_from_slice(&2u16.to_be_bytes());
        metric_res.extend_from_slice(&((300u32) << 16).to_be_bytes());
        metric_res.extend_from_slice(&2u16.to_be_bytes()); // vResUnit = ppcm display flag
        metric_res.extend_from_slice(&2u16.to_be_bytes());
        let parsed_metric = parse_psd_image_resources(&metric_res, &dir);
        assert!((parsed_metric.dpi_x.expect("metric dpi_x") - 300.0).abs() < 0.01);
        assert!((parsed_metric.dpi_y.expect("metric dpi_y") - 300.0).abs() < 0.01);

        let _ = fs::remove_dir_all(&dir);
    }
}
