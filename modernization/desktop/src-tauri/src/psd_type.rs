// SPDX-License-Identifier: GPL-3.0-or-later
//! Horizontal Photoshop type with bounded character styles. Unsupported runs keep their cached pixels.
use crate::adobe_assets::{psd_descriptor, AdbValue};
use crate::psd_placed::Descriptor;
use serde_json::{json, Value};

fn engine_string(data: &mut Vec<u8>, s: &str) {
    data.extend_from_slice(b"(\xfe\xff");
    for ch in s.encode_utf16().flat_map(u16::to_be_bytes) {
        if matches!(ch, b'(' | b')' | b'\\') {
            data.push(b'\\');
        }
        data.push(ch);
    }
    data.push(b')');
}

pub(crate) fn encode(text: &Value, x: i32, y: i32, w: u32, h: u32) -> Option<Vec<u8>> {
    let content = text["content"].as_str()?.replace('\n', "\r");
    if content.is_empty()
        || content.len() > 8192
        || (text["hasMarkup"] == true && !text["styleRuns"].is_array())
    {
        return None;
    }
    let size = text["fontSize"].as_f64()?.clamp(4., 1000.);
    let font = text["font"].as_str().unwrap_or("Arial");
    let hex = text["colorHex"].as_str()?.strip_prefix('#')?;
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let rgb = u32::from_str_radix(hex, 16).ok()?;
    let justify = match text["justify"].as_str() {
        Some("right") => 1,
        Some("center") => 2,
        Some("fill") => 3,
        _ => 0,
    };
    let tracking = (text["letterSpacing"].as_f64().unwrap_or(0.) * 1000. / size).round();
    let leading = size * 1.2 + text["lineSpacing"].as_f64().unwrap_or(0.);
    let mut engine = b"\n\n<< /EngineDict << /Editor << /Text ".to_vec();
    engine_string(&mut engine, &format!("{content}\r"));
    let properties=format!("<< /Justification {justify} /FirstLineIndent 0.0 /StartIndent 0.0 /EndIndent 0.0 /SpaceBefore 0.0 /SpaceAfter 0.0 /AutoHyphenate false /WordSpacing [ .8 1.0 1.33 ] /LetterSpacing [ 0.0 0.0 0.0 ] /GlyphSpacing [ 1.0 1.0 1.0 ] /AutoLeading 1.2 /EveryLineComposer false >>");
    let paragraph=format!("<< /ParagraphSheet << /DefaultStyleSheet 0 /Properties {properties} >> /Adjustments << /Axis [ 1.0 0.0 1.0 ] /XY [ 0.0 0.0 ] >> >>");
    let spans = content
        .split('\r')
        .map(|line| (line.encode_utf16().count() + 1).to_string())
        .collect::<Vec<_>>();
    let paragraphs = format!("{paragraph} ").repeat(spans.len());
    let fixed = text["boxMode"] == "fixed";
    let kind = u8::from(fixed);
    let shape = if fixed {
        format!("/BoxBounds [ 0.0 0.0 {w}.0 {h}.0 ]")
    } else {
        "/PointBase [ 0.0 0.0 ]".into()
    };
    let font = match font {
        "Sans" | "Sans-serif" | "sans-serif" => "ArialMT",
        "Serif" => "TimesNewRomanPSMT",
        "Monospace" => "CourierNewPSMT",
        _ => font,
    };
    let make_style = |index: usize, size: f64, rgb: u32, run: &Value| {
        let channel = |shift: u32| ((rgb >> shift) & 255) as f64 / 255.;
        let (r, g, b) = (channel(16), channel(8), channel(0));
        let [bold, italic, underline, strike] =
            ["bold", "italic", "underline", "strike"].map(|key| run[key] == true);
        format!("<< /Font {index} /FontSize {size:.4} /FauxBold {bold} /FauxItalic {italic} /Underline {underline} /Strikethrough {strike} /AutoLeading false /Leading {leading:.4} /HorizontalScale 1.0 /VerticalScale 1.0 /Tracking {tracking} /AutoKerning true /Kerning 0 /BaselineShift 0.0 /Ligatures true /Language 0 /FillColor << /Type 1 /Values [ 1.0 {r:.7} {g:.7} {b:.7} ] >> /StrokeColor << /Type 1 /Values [ 1.0 0.0 0.0 0.0 ] >> >>")
    };
    let style = make_style(1, size, rgb, &Value::Null);
    let mut fonts = vec!["AdobeInvisFont", font];
    let mut offsets = vec![0usize];
    for ch in content.chars() {
        offsets.push(offsets.last()? + ch.len_utf16());
    }
    let chars = offsets.len() - 1;
    let mut at = 0;
    let mut styles = Vec::new();
    let mut lengths: Vec<usize> = Vec::new();
    for run in text["styleRuns"].as_array().into_iter().flatten() {
        let a = run["start"].as_u64()? as usize;
        let b = run["end"].as_u64()? as usize;
        if a < at || a >= b || b > chars {
            return None;
        }
        if a > at {
            styles.push(style.clone());
            lengths.push(offsets[a] - offsets[at]);
        }
        let name = run["font"].as_str().unwrap_or(font);
        let index = if let Some(i) = fonts.iter().position(|f| *f == name) {
            i
        } else {
            fonts.push(name);
            fonts.len() - 1
        };
        let run_size = run["fontSize"].as_f64().unwrap_or(size);
        let ink = run["colorHex"]
            .as_str()
            .and_then(|s| s.strip_prefix('#'))
            .and_then(|s| u32::from_str_radix(s, 16).ok())
            .unwrap_or(rgb);
        styles.push(make_style(index, run_size, ink, run));
        lengths.push(offsets[b] - offsets[a]);
        at = b;
    }
    if at < chars {
        styles.push(style.clone());
        lengths.push(offsets[chars] - offsets[at]);
    }
    if styles.len() > 513 || fonts.len() > 256 {
        return None;
    }
    *lengths.last_mut()? += 1; // terminal paragraph marker
    let runs = styles
        .iter()
        .map(|st| format!("<< /StyleSheet << /StyleSheetData {st} >> >>"))
        .collect::<Vec<_>>()
        .join(" ");
    let sizes = lengths
        .iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(" ");
    engine.extend_from_slice(format!(" >> /ParagraphRun << /DefaultRunData {paragraph} /RunArray [ {paragraphs}] /RunLengthArray [ {} ] /IsJoinable 1 >>
        /StyleRun << /DefaultRunData << /StyleSheet << /StyleSheetData << >> >> >> /RunArray [ {runs} ] /RunLengthArray [ {sizes} ] /IsJoinable 2 >>
        /AntiAlias 4 /UseFractionalGlyphWidths true /Rendered << /Version 1 /Shapes << /WritingDirection 0 /Children [ << /ShapeType {kind} /Procession 0 /Lines << /WritingDirection 0 /Children [ ] >> /Cookie << /Photoshop << /ShapeType {kind} {shape} /Base << /ShapeType {kind} /TransformPoint0 [ 1.0 0.0 ] /TransformPoint1 [ 0.0 1.0 ] /TransformPoint2 [ 0.0 0.0 ] >> >> >> >> ] >> >> >> ",spans.join(" ")).as_bytes());
    for dict in ["/ResourceDict", "/DocumentResources"] {
        engine.extend_from_slice(format!("{dict} << /KinsokuSet [ ] /MojiKumiSet [ ] /TheNormalStyleSheet 0 /TheNormalParagraphSheet 0 /ParagraphSheetSet [ << /Name ").as_bytes());
        engine_string(&mut engine, "Normal RGB");
        engine.extend_from_slice(
            format!(
                " /DefaultStyleSheet 0 /Properties {properties} >> ] /StyleSheetSet [ << /Name "
            )
            .as_bytes(),
        );
        engine_string(&mut engine, "Normal RGB");
        engine.extend_from_slice(format!(" /StyleSheetData {style} >> ] /FontSet [ ").as_bytes());
        for name in &fonts {
            engine.extend_from_slice(b"<< /Name ");
            engine_string(&mut engine, name);
            engine.extend_from_slice(b" /Script 0 /FontType 0 /Synthetic 0 >> ");
        }
        engine.extend_from_slice(b"] /SuperscriptSize .583 /SuperscriptPosition .333 /SubscriptSize .583 /SubscriptPosition .333 /SmallCapSize .7 >> ");
    }
    engine.extend_from_slice(b">>");
    let (s, c) = text["rotation"]
        .as_f64()
        .unwrap_or(0.)
        .to_radians()
        .sin_cos();
    let mut out = Descriptor::default();
    out.bytes(&1u16.to_be_bytes());
    for n in [c, s, -s, c, x as f64, y as f64 + size] {
        out.double(n);
    }
    out.bytes(&50u16.to_be_bytes());
    out.u32(16);
    out.begin("TxLr", 9);
    out.field("Txt ", b"TEXT");
    out.unicode(&content);
    out.enumeration("Ornt", "Ornt", "Hrzn");
    out.enumeration("AntA", "Annt", "AnSm");
    out.enumeration("textGridding", "textGridding", "None");
    out.field("TxMP", b"bool");
    out.bytes(&[0]);
    for key in ["bounds", "boundingBox"] {
        out.field(key, b"Objc");
        out.begin(key, 4);
        for (edge, value) in [
            ("Left", 0.),
            ("Top ", -size),
            ("Rght", w as f64),
            ("Btom", h as f64 - size),
        ] {
            out.field(edge, b"UntF");
            out.bytes(b"#Pnt");
            out.double(value);
        }
    }
    out.field("TextIndex", b"long");
    out.u32(0);
    out.field("EngineData", b"tdta");
    out.u32(engine.len() as u32);
    out.bytes(&engine);
    out.bytes(&1u16.to_be_bytes());
    out.u32(16);
    out.warp();
    for n in [0., 0., w as f32, h as f32] {
        out.bytes(&n.to_be_bytes());
    }
    Some(out.finish())
}

fn after<'a>(buf: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    let pos = buf.windows(key.len()).position(|v| v == key)?;
    Some(buf[pos + key.len()..].trim_ascii_start())
}

fn number(bytes: &[u8], key: &[u8]) -> Option<f64> {
    let token = after(bytes, key)?
        .split(|b| b.is_ascii_whitespace() || *b == b']')
        .next()?;
    let v = std::str::from_utf8(token).ok()?.parse::<f64>().ok()?;
    v.is_finite().then_some(v)
}

fn read_string(data: &[u8]) -> Option<String> {
    let mut bytes = data.strip_prefix(b"(\xfe\xff")?.iter().copied();
    let mut raw = vec![];
    while raw.len() <= 16386 {
        match bytes.next()? {
            b')' if raw.len() % 2 == 0 => {
                return String::from_utf16(
                    &raw.chunks_exact(2)
                        .map(|c| u16::from_be_bytes([c[0], c[1]]))
                        .collect::<Vec<_>>(),
                )
                .ok()
            }
            b'\\' => raw.push(bytes.next()?),
            b => raw.push(b),
        }
    }
    None
}

fn read_style(engine: &[u8], style: &[u8]) -> Option<(String, f64, String)> {
    let mut fonts = after(engine, b"/FontSet")?;
    let index = number(style, b"/Font ").unwrap_or(0.);
    if !(0.0..=255.).contains(&index) {
        return None;
    }
    for _ in 0..=index as usize {
        fonts = after(fonts, b"/Name")?;
    }
    let font = read_string(fonts)?;
    let size = number(style, b"/FontSize")?;
    if !(4.0..=1000.0).contains(&size) || font.len() > 240 {
        return None;
    }
    let values = after(after(style, b"/FillColor")?, b"/Values")?.strip_prefix(b"[")?;
    let rgb = std::str::from_utf8(values.split(|c| *c == b']').next()?)
        .ok()?
        .split_whitespace()
        .map(|s| {
            s.parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .map(|v| (v.clamp(0., 1.) * 255.).round() as u8)
        })
        .collect::<Option<Vec<_>>>()?;
    if rgb.len() != 4 || rgb[0] != 255 {
        return None;
    }
    let color = format!("#{:02x}{:02x}{:02x}", rgb[1], rgb[2], rgb[3]);
    Some((font, size, color))
}

pub(crate) fn decode(bytes: &[u8]) -> Option<Value> {
    if bytes.get(..2)? != [0, 1] || bytes.get(50..52)? != [0, 50] {
        return None;
    }
    let (d, used) = psd_descriptor(&bytes[52..])?;
    let AdbValue::String(content) = d.field("Txt ")? else {
        return None;
    };
    if content.len() > 8192
        || d.field("TxPT").is_some()
        || matches!(d.field("Ornt"),Some(AdbValue::Enum{value,..}) if value!="Hrzn")
    {
        return None;
    }
    let warp = &bytes[52 + used..];
    if warp.get(..2)? != [0, 1] {
        return None;
    }
    let (warp, _) = psd_descriptor(&warp[2..])?;
    if matches!(warp.field("warpStyle"),Some(AdbValue::Enum{value,..}) if value!="warpNone") {
        return None;
    }
    let AdbValue::Raw(engine) = d.field("EngineData")? else {
        return None;
    };
    // EngineData preserves leading and trailing spaces trimmed from descriptor strings.
    let editor = after(engine, b"/Editor")
        .and_then(|e| after(e, b"/Text"))
        .and_then(read_string);
    let content = editor
        .as_deref()
        .map(|s| s.strip_suffix('\r').unwrap_or(s))
        .unwrap_or(content);
    if content.is_empty() || content.len() > 8192 {
        return None;
    }
    let runs = after(engine, b"/StyleRun")?;
    let lengths = after(runs, b"/RunLengthArray")?
        .strip_prefix(b"[")?
        .split(|b| *b == b']')
        .next()?;
    let lengths = std::str::from_utf8(lengths)
        .ok()?
        .split_whitespace()
        .take(514)
        .map(|s| s.parse::<usize>().ok())
        .collect::<Option<Vec<_>>>()?;
    if lengths.is_empty() || lengths.len() > 513 {
        return None;
    }
    let style = after(runs, b"/RunArray")?;
    let style = &style[..style.windows(15).position(|v| v == b"/RunLengthArray")?];
    let parsed = read_style(engine, style)?;
    let (font, size, color) = parsed;
    let justify =
        match number(after(engine, b"/ParagraphRun")?, b"/Justification").unwrap_or(0.) as i32 {
            1 => "right",
            2 => "center",
            3..=6 => "fill",
            _ => "left",
        };
    let a = f64::from_be_bytes(bytes[2..10].try_into().ok()?);
    let b = f64::from_be_bytes(bytes[10..18].try_into().ok()?);
    let scale = a.hypot(b);
    if !scale.is_finite() || !(0.01..=100.).contains(&scale) {
        return None;
    }
    let rotation = b.atan2(a).to_degrees();
    let spacing = number(style, b"/Tracking").unwrap_or(0.) * size / 1000.;
    let line = number(style, b"/Leading")
        .filter(|v| *v > 0.)
        .map_or(0., |v| v - size * 1.2);
    let mut result = json!({"content":content.replace('\r',"\n"),"font":font,"fontSize":size*scale,"colorHex":color,
        "rotation":rotation,"justify":justify,"lineSpacing":line,"letterSpacing":spacing,
        "boxMode":if number(engine,b"/ShapeType")==Some(1.){"fixed"}else{"dynamic"}});
    let mut offsets = vec![0usize];
    for c in content.chars() {
        offsets.push(offsets.last()? + c.len_utf16());
    }
    let n = *offsets.last()?;
    let mut start = 0usize;
    let mut rest = style;
    let mut inline = vec![];
    for (i, &len) in lengths.iter().enumerate() {
        let sheet = after(rest, b"/StyleSheetData")?;
        let end = sheet
            .windows(15)
            .position(|w| w == b"/StyleSheetData")
            .unwrap_or(sheet.len());
        let body = &sheet[..end];
        rest = &sheet[end..];
        let next = start.checked_add(len)?;
        if next > n + 1 || (next > n && i + 1 != lengths.len()) {
            return None;
        }
        let (f, sz, ink) = read_style(engine, body)?;
        let mut run = json!({});
        if f != font {
            run["font"] = json!(f);
        }
        if (sz - size).abs() > 0.0001 {
            run["fontSize"] = json!(sz * scale);
        }
        if ink != color {
            run["colorHex"] = json!(ink);
        }
        for (key, prop) in [
            ("/FauxBold", "bold"),
            ("/FauxItalic", "italic"),
            ("/Underline", "underline"),
            ("/Strikethrough", "strike"),
        ] {
            if after(body, key.as_bytes()).is_some_and(|v| v.starts_with(b"true")) {
                run[prop] = json!(true);
            }
        }
        if !run.as_object()?.is_empty() && start < n && len > 0 {
            run["start"] = json!(offsets.binary_search(&start).ok()?);
            run["end"] = json!(offsets.binary_search(&next.min(n)).ok()?);
            inline.push(run);
        }
        start = next;
    }
    if start < n || inline.len() > 256 {
        return None;
    }
    if !inline.is_empty() {
        result["styleRuns"] = json!(inline);
    }
    Some(result)
}

#[test]
fn psd_type_retains_unicode_color_and_spacing() {
    let input = json!({"content":"  Café (夜)\\\nLine 2  ","font":"Helvetica","fontSize":25,"colorHex":"#ad6219","letterSpacing":1.5});
    let bytes = encode(&input, 20, 55, 140, 60).unwrap();
    let output = decode(&bytes).unwrap();
    for key in ["content", "font", "colorHex", "letterSpacing"] {
        assert_eq!(output[key], input[key], "{key}");
    }
    assert!(decode(&bytes[..bytes.len() / 2]).is_none());
}

#[test]
fn inline_style_lengths_are_utf16() {
    let text = json!({"content":"a😀b猫","font":"Helvetica","fontSize":25.0,"colorHex":"#123456",
        "styleRuns":[{"start":1,"end":3,"font":"Courier","italic":true,"fontSize":29.0,"colorHex":"#fe3300"}]});
    let ty = encode(&text, 0, 0, 120, 40).unwrap();
    let value = decode(&ty).unwrap();
    assert_eq!(value["styleRuns"], text["styleRuns"]);
}
