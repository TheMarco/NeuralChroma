// SPDX-License-Identifier: GPL-3.0-or-later
// Multi-provider Multimodal Vision-LLM Engine for NeuralChroma
// Supports OpenAI (and OpenAI-compatible), Anthropic Claude, Google Gemini, and local Ollama / LM Studio.
// Zero extra Cargo dependencies — uses mcp::http_post_raw (curl --config - over stdin) so API keys never leak to ps.

use crate::mcp::{
    http_post_raw, os_keychain_delete, os_keychain_read, os_keychain_write, url_origin,
    KeychainRead, KEYCHAIN_SENTINEL,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    pub provider: String, // "openai" | "anthropic" | "gemini" | "ollama"
    pub model: String,
    pub base_url: String,
    pub api_key: String,
    pub temperature: f32,
    #[serde(default)]
    pub stored_in_keychain: bool,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            provider: "openai".to_string(),
            model: "gpt-4.1-mini".to_string(),
            base_url: String::new(),
            api_key: String::new(),
            temperature: 0.2,
            stored_in_keychain: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfigPublic {
    pub provider: String,
    pub model: String,
    pub base_url: String,
    pub has_api_key: bool,
    pub api_key_hint: String,
    pub temperature: f32,
    pub stored_in_keychain: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfigSaveInput {
    pub provider: String,
    pub model: String,
    pub base_url: String,
    pub api_key: Option<String>,
    pub keep_existing_key: Option<bool>,
    pub temperature: Option<f32>,
}

pub fn redact_key_hint(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.len() <= 8 {
        return "••••••••".to_string();
    }
    let start: String = trimmed.chars().take(4).collect();
    let end: String = trimmed.chars().rev().take(4).collect::<String>().chars().rev().collect();
    format!("{start}••••{end}")
}

impl LlmConfig {
    pub fn to_public(&self) -> LlmConfigPublic {
        LlmConfigPublic {
            provider: self.provider.clone(),
            model: self.model.clone(),
            base_url: self.base_url.clone(),
            has_api_key: !self.api_key.trim().is_empty(),
            api_key_hint: redact_key_hint(&self.api_key),
            temperature: self.temperature,
            stored_in_keychain: self.stored_in_keychain,
        }
    }

    pub fn key_scope(&self) -> String {
        let ep = self.effective_endpoint();
        let origin = url_origin(&ep).unwrap_or_else(|| self.provider.clone());
        format!("{}:{}", self.provider.to_ascii_lowercase(), origin.to_ascii_lowercase())
    }

    pub fn effective_endpoint(&self) -> String {
        let custom = self.base_url.trim();
        if !custom.is_empty() {
            return custom.to_string();
        }
        match self.provider.as_str() {
            "anthropic" => "https://api.anthropic.com/v1/messages".to_string(),
            "gemini" => format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
                self.effective_model()
            ),
            "ollama" => "http://127.0.0.1:11434/v1/chat/completions".to_string(),
            _ => "https://api.openai.com/v1/chat/completions".to_string(),
        }
    }

    pub fn effective_model(&self) -> String {
        let m = self.model.trim();
        if !m.is_empty() {
            return m.to_string();
        }
        match self.provider.as_str() {
            "anthropic" => "claude-sonnet-4-20250514".to_string(),
            "gemini" => "gemini-2.5-flash".to_string(),
            "ollama" => "qwen2.5vl".to_string(),
            _ => "gpt-4.1-mini".to_string(),
        }
    }
}

fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join("llm_vision_config.json")
}

fn llm_keychain_account(config_dir: &Path, scope: &str) -> String {
    #[cfg(test)]
    {
        return format!("nc-llm:{}:{scope}", config_dir.display());
    }
    #[cfg(not(test))]
    {
        let _ = config_dir;
        format!("nc-llm:{scope}")
    }
}

pub fn load_llm_config(config_dir: &Path) -> LlmConfig {
    let path = config_path(config_dir);
    let Ok(text) = fs::read_to_string(&path) else {
        return LlmConfig::default();
    };
    let mut cfg = serde_json::from_str::<LlmConfig>(&text).unwrap_or_default();
    let scope = cfg.key_scope();
    let account = llm_keychain_account(config_dir, &scope);
    if cfg.api_key == KEYCHAIN_SENTINEL {
        match os_keychain_read(&account) {
            KeychainRead::Found(secret) => {
                cfg.api_key = secret;
                cfg.stored_in_keychain = true;
            }
            KeychainRead::NotFound | KeychainRead::Unavailable(_) => {
                cfg.api_key.clear();
                cfg.stored_in_keychain = false;
            }
        }
    } else if !cfg.api_key.trim().is_empty() {
        cfg.api_key = crate::mcp::unprotect_fallback_secret(&cfg.api_key);
        // Migrate legacy plaintext/fallback key into per-provider/host OS Keychain automatically
        if os_keychain_write(&account, &cfg.api_key) {
            cfg.stored_in_keychain = true;
            let mut on_disk = cfg.clone();
            on_disk.api_key = KEYCHAIN_SENTINEL.to_string();
            if let Ok(scrubbed) = serde_json::to_string_pretty(&on_disk) {
                let _ = crate::mcp::write_restricted_file(&path, scrubbed.as_bytes());
            }
        }
    }
    cfg
}

pub fn save_llm_config(
    config_dir: &Path,
    input: LlmConfigSaveInput,
) -> Result<LlmConfigPublic, String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Cannot create config dir: {e}"))?;
    let existing = load_llm_config(config_dir);
    let provider = match input.provider.trim().to_ascii_lowercase().as_str() {
        "anthropic" => "anthropic",
        "gemini" => "gemini",
        "ollama" => "ollama",
        _ => "openai",
    }
    .to_string();

    let model = input.model.trim().to_string();
    let base_url = input.base_url.trim().to_string();
    let probe = LlmConfig {
        provider: provider.clone(),
        model: model.clone(),
        base_url: base_url.clone(),
        api_key: String::new(),
        temperature: 0.2,
        stored_in_keychain: false,
    };
    let new_scope = probe.key_scope();
    let new_account = llm_keychain_account(config_dir, &new_scope);

    // S7 fix: NEVER carry an API key from one provider/host over to a different provider/host!
    // Only reuse a saved key if it belongs to THIS exact `(provider, host)` scope!
    let api_key = match input.api_key {
        Some(k) if !k.trim().is_empty() => k.trim().to_string(),
        _ if input.keep_existing_key.unwrap_or(true) => {
            if existing.key_scope() == new_scope && !existing.api_key.trim().is_empty() {
                existing.api_key
            } else if let KeychainRead::Found(saved_for_scope) = os_keychain_read(&new_account) {
                saved_for_scope
            } else {
                String::new()
            }
        }
        _ => {
            os_keychain_delete(&new_account);
            String::new()
        }
    };

    // S5 fix: store API key in native OS Keychain (never plaintext in llm_vision_config.json when available)
    let stored_in_keychain = if api_key.is_empty() {
        os_keychain_delete(&new_account);
        false
    } else {
        os_keychain_write(&new_account, &api_key)
    };

    let cfg = LlmConfig {
        provider,
        model,
        base_url,
        api_key: api_key.clone(),
        temperature: input.temperature.unwrap_or(0.2).clamp(0.0, 1.0),
        stored_in_keychain,
    };
    let mut disk_cfg = cfg.clone();
    if stored_in_keychain {
        disk_cfg.api_key = KEYCHAIN_SENTINEL.to_string();
    } else if !disk_cfg.api_key.is_empty() {
        disk_cfg.api_key = crate::mcp::protect_fallback_secret(&disk_cfg.api_key);
    }
    let text = serde_json::to_string_pretty(&disk_cfg).map_err(|e| e.to_string())?;
    let dest = config_path(config_dir);
    crate::mcp::write_restricted_file(&dest, text.as_bytes())
        .map_err(|e| format!("Failed saving Vision-LLM config: {e}"))?;
    Ok(cfg.to_public())
}

pub fn build_provider_request(
    cfg: &LlmConfig,
    system_prompt: &str,
    user_text: &str,
    images_png_b64: &[&str],
) -> (String, HashMap<String, String>, Value) {
    let endpoint = cfg.effective_endpoint();
    let model = cfg.effective_model();
    let mut headers = HashMap::new();

    match cfg.provider.as_str() {
        "anthropic" => {
            headers.insert("x-api-key".to_string(), cfg.api_key.clone());
            headers.insert("anthropic-version".to_string(), "2023-06-01".to_string());
            let mut content: Vec<Value> = Vec::new();
            for img in images_png_b64 {
                content.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": "image/png",
                        "data": img
                    }
                }));
            }
            content.push(json!({ "type": "text", "text": user_text }));
            let body = json!({
                "model": model,
                "max_tokens": 2048,
                "temperature": cfg.temperature,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": content }]
            });
            (endpoint, headers, body)
        }
        "gemini" => {
            if !cfg.api_key.trim().is_empty() {
                headers.insert("x-goog-api-key".to_string(), cfg.api_key.clone());
            }
            let mut parts: Vec<Value> = vec![json!({ "text": user_text })];
            for img in images_png_b64 {
                parts.push(json!({
                    "inline_data": {
                        "mime_type": "image/png",
                        "data": img
                    }
                }));
            }
            let body = json!({
                "system_instruction": { "parts": [{ "text": system_prompt }] },
                "contents": [{ "role": "user", "parts": parts }],
                "generationConfig": {
                    "temperature": cfg.temperature,
                    "responseMimeType": "application/json"
                }
            });
            (endpoint, headers, body)
        }
        _ => {
            // OpenAI and Ollama / LM Studio OpenAI-compatible chat completions
            if !cfg.api_key.trim().is_empty() {
                headers.insert(
                    "Authorization".to_string(),
                    format!("Bearer {}", cfg.api_key.trim()),
                );
            }
            let mut user_content: Vec<Value> = vec![json!({ "type": "text", "text": user_text })];
            for img in images_png_b64 {
                user_content.push(json!({
                    "type": "image_url",
                    "image_url": {
                        "url": format!("data:image/png;base64,{img}")
                    }
                }));
            }
            let body = json!({
                "model": model,
                "temperature": cfg.temperature,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_content }
                ]
            });
            (endpoint, headers, body)
        }
    }
}

pub fn parse_provider_text(provider: &str, raw_body: &str) -> Result<String, String> {
    let val: Value = serde_json::from_str(raw_body)
        .map_err(|e| format!("Invalid JSON response from Vision-LLM: {e}"))?;

    if let Some(err) = val.get("error") {
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| err.as_str())
            .unwrap_or("Unknown Vision-LLM API error");
        return Err(format!("Vision-LLM error: {msg}"));
    }

    match provider {
        "anthropic" => {
            let blocks = val
                .get("content")
                .and_then(Value::as_array)
                .ok_or_else(|| "Anthropic response missing content blocks".to_string())?;
            let text: String = blocks
                .iter()
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            if text.trim().is_empty() {
                Err("Anthropic response contained no text".to_string())
            } else {
                Ok(text)
            }
        }
        "gemini" => {
            let parts = val
                .pointer("/candidates/0/content/parts")
                .and_then(Value::as_array)
                .ok_or_else(|| "Gemini response missing candidates[0].content.parts".to_string())?;
            let text: String = parts
                .iter()
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n");
            if text.trim().is_empty() {
                Err("Gemini response contained no text".to_string())
            } else {
                Ok(text)
            }
        }
        _ => {
            let content = val
                .pointer("/choices/0/message/content")
                .ok_or_else(|| "OpenAI response missing choices[0].message.content".to_string())?;
            if let Some(s) = content.as_str() {
                Ok(s.to_string())
            } else if let Some(arr) = content.as_array() {
                let joined: String = arr
                    .iter()
                    .filter_map(|p| p.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n");
                Ok(joined)
            } else {
                Err("Unsupported OpenAI content payload".to_string())
            }
        }
    }
}

pub fn call_vision_llm(
    operation: Option<&crate::worker::Operation>,
    cfg: &LlmConfig,
    system_prompt: &str,
    user_text: &str,
    images_png_b64: &[&str],
) -> Result<String, String> {
    if let Some(op) = operation { op.check_active()?; }
    if cfg.provider != "ollama" && cfg.api_key.trim().is_empty() {
        return Err(format!(
            "No API key configured for Vision-LLM provider '{}'. Open Copilot → Vision-LLM Setup to enter a key or switch to local Ollama.",
            cfg.provider
        ));
    }
    let (endpoint, headers, body) =
        build_provider_request(cfg, system_prompt, user_text, images_png_b64);
    let body_str = serde_json::to_string(&body).map_err(|e| e.to_string())?;
    // Encoding two full images can itself outlive cancellation. Recheck at
    // the transport boundary and discard any response from a cancelled call.
    if let Some(op) = operation { op.check_active()?; }
    let response = http_post_raw(&endpoint, &headers, None, &body_str, 75, operation);
    if let Some(op) = operation { op.check_active()?; }
    let (status, _hdrs, resp_body) = response?;
    if status >= 400 {
        let preview: String = resp_body.chars().take(320).collect();
        return Err(format!("Vision-LLM HTTP {status}: {preview}"));
    }
    let parsed = parse_provider_text(&cfg.provider, &resp_body);
    if let Some(op) = operation { op.check_active()?; }
    parsed
}

/// Robustly extracts a JSON object or array from model output (bare JSON, fenced ```json, or mixed prose).
pub fn extract_json_value(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if let Ok(v) = serde_json::from_str::<Value>(trimmed) {
        return Ok(v);
    }
    // Strip markdown code fences if present
    if let Some(start) = trimmed.find("```") {
        let after = &trimmed[start + 3..];
        let after = after
            .strip_prefix("json")
            .or_else(|| after.strip_prefix("JSON"))
            .unwrap_or(after);
        if let Some(end) = after.find("```") {
            let inner = after[..end].trim();
            if let Ok(v) = serde_json::from_str::<Value>(inner) {
                return Ok(v);
            }
        }
    }
    // Fallback: slice from first '{' to last '}'
    if let (Some(a), Some(b)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if b > a {
            if let Ok(v) = serde_json::from_str::<Value>(&trimmed[a..=b]) {
                return Ok(v);
            }
        }
    }
    Err(format!(
        "Could not parse JSON from Vision-LLM output: {}",
        trimmed.chars().take(240).collect::<String>()
    ))
}

pub const ART_DIRECTOR_SYSTEM_PROMPT: &str = r##"You are the built-in Multimodal Art Director inside NeuralChroma (The AI-Age Image Studio, powered by GNU GIMP 3.2.8).
You are given a Set-of-Mark annotated preview of the user's open canvas and a compact JSON scene graph with exact layer IDs, bounds, opacity, blend modes, and active filters.
Return ONLY valid JSON with this exact schema:
{
  "critique": "Concise 1-2 sentence visual critique of lighting, composition, color, or balance.",
  "summary": "Short title of the non-destructive edit plan",
  "steps": [
    {
      "label": "Human-readable step description",
      "command": "<valid NeuralChroma command>",
      "arguments": { ... }
    }
  ]
}
Prefer NON-DESTRUCTIVE edits using exact layer IDs from the scene graph. Valid commands you can emit:
- filter.commitLive: { "layerId": "...", "operation": "<op>", "name": "...", "properties": { ... } }
  Supported operations & keys (use exact camelCase property keys):
  * "gegl:brightness-contrast" -> { "brightness": -0.5..0.5, "contrast": 0.5..1.8 }
  * "gegl:exposure" -> { "blackLevel": -0.1..0.1, "exposure": -2.0..2.0 }
  * "gegl:saturation" -> { "scale": 0.0..2.0 }
  * "gegl:gaussian-blur" -> { "stdDevX": 0..40, "stdDevY": 0..40 }
  * "gegl:unsharp-mask" -> { "stdDev": 0.5..5.0, "scale": 0.2..2.5, "threshold": 0 }
  * "gegl:vignette" -> { "radius": 0.6..1.8, "softness": 0.3..1.0, "gamma": 2.0, "proportion": 1.0 }
  * "gegl:noise-rgb" -> { "red": 0..0.15, "green": 0..0.15, "blue": 0..0.15, "alpha": 0 }
  * "gegl:color-temperature" -> { "originalTemperature": 6500, "intendedTemperature": 3500..10000 }
  * "gegl:shadows-highlights" -> { "shadows": -50..80, "highlights": -80..50, "whitepoint": 0, "radius": 100 }
  * "gegl:dropshadow" -> { "x": -30..30, "y": -30..30, "radius": 0..40, "opacity": 0..1 }
- layer.applyLut: { "layerId": "...", "preset": "teal-orange"|"kodak-portra"|"fuji-velvia"|"matte-film"|"noir-bw"|"bleach-bypass", "strength": 0.1..1.0, "asNewLayer": true }
- layer.addAdjustment: { "kind": "curves"|"levels"|"hue-sat"|"bw", "name": "...", "clipToBelow": true|false }
- layer.setMode: { "layerId": "...", "mode": "normal"|"multiply"|"screen"|"overlay"|"soft-light" }
- opacity.commit: { "layerId": "...", "opacity": 0.0..1.0 }
- layer.translate: { "layerId": "...", "dx": int, "dy": int }
- layer.alignCenter: { "layerId": "..." }
- layer.rename: { "layerId": "...", "name": "..." }
- text.create: { "text": "...", "font": "Helvetica Neue", "sizePx": 24..160, "color": "#FFFFFF", "x": int, "y": int, "width": int, "height": int }
- image.crop: { "x": int, "y": int, "width": int, "height": int }
- image.frequencySeparation: { "layerId": "...", "radius": 3.0..8.0 }
- vision.liftSubject: { "layerId": "...", "invertMask": false }
- vision.selectSky: { "layerId": "...", "invertMask": false }
- vision.autoEnhance: { "layerId": "..." }
Keep plans focused (1 to 6 crisp, high-impact steps). Never invent nonexistent commands."##;

pub const VISUAL_VERIFY_SYSTEM_PROMPT: &str = r#"You are the Visual Self-Verification Critic inside NeuralChroma.
You are shown a side-by-side Before (left) | After (right) composite PNG separated by a cyan line, along with the user's goal and changed-pixel statistics.
Evaluate whether the edit achieved the user's visual goal cleanly without artifacts, clipping, or unintended damage.
Return ONLY valid JSON:
{
  "satisfied": true | false,
  "score": 1..10,
  "feedback": "1-2 concise sentences evaluating the visual change.",
  "refinementSteps": [
    { "label": "...", "command": "...", "arguments": { ... } }
  ]
}
If satisfied is true, return an empty refinementSteps array []. If false, provide 1-2 targeted corrective NeuralChroma steps."#;

pub const SEMANTIC_GROUNDING_SYSTEM_PROMPT: &str = r#"You are a precise object-grounding Vision model inside NeuralChroma.
Given an image and a natural-language object description (e.g. "the red coffee mug on the left"), locate the tight bounding box of ONLY that object.
Return ONLY valid JSON:
{
  "found": true | false,
  "label": "Short name of detected object",
  "box": [x, y, width, height],
  "confidence": 0.0..1.0
}
Coordinates x, y, width, height MUST be normalized floats in [0.0, 1.0] relative to image width and height, where (0,0) is top-left."#;

pub const AUTO_NAME_LAYERS_SYSTEM_PROMPT: &str = r#"You are a studio layer-organization assistant inside NeuralChroma.
You are given a Set-of-Mark annotated canvas (layers are marked with numbered colored bounding boxes) and the JSON layer list.
Propose clean, short, human-readable studio layer names (e.g. "Hero Portrait", "Sky Backdrop", "Headline Title", "Warm Vignette", "Soft Shadow").
Return ONLY valid JSON:
{
  "renames": [
    { "layerId": "<exact id from input>", "name": "<clean 2-4 word name>", "reason": "<short reason>" }
  ]
}
Only include layers whose current name is generic or unclear (like "Layer", "Layer 1", "Pasted Layer", "Background copy", etc.), or rename all if requested."#;

pub const REFERENCE_LOOK_SYSTEM_PROMPT: &str = r#"You are a Senior Colorist inside NeuralChroma.
You are given TWO images:
- Image 1: The user's CURRENT photo/canvas.
- Image 2: The TARGET REFERENCE look whose color grading, contrast, warmth, film grain, and mood the user wants to recreate non-destructively.
Return ONLY valid JSON:
{
  "analysis": "2-sentence colorist breakdown comparing exposure, temperature, saturation, contrast, and grain between current and reference.",
  "summary": "Name of this reverse-engineered look",
  "steps": [
    { "label": "...", "command": "...", "arguments": { ... } }
  ]
}
Use ONLY non-destructive commands targeting the supplied layerId: filter.commitLive (gegl:exposure, gegl:brightness-contrast, gegl:color-temperature, gegl:saturation, gegl:shadows-highlights, gegl:vignette, gegl:noise-rgb, gegl:unsharp-mask) using camelCase property keys (stdDevX, blackLevel, originalTemperature, intendedTemperature, stdDev) and layer.applyLut ("teal-orange", "kodak-portra", "fuji-velvia", "matte-film", "noir-bw", "bleach-bypass", with "asNewLayer": true). Return 2 to 5 steps."#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_json_from_bare_fenced_and_prose_responses() {
        let bare = r#"{"found":true,"box":[0.1,0.2,0.3,0.4]}"#;
        assert_eq!(extract_json_value(bare).unwrap()["found"], true);

        let fenced = "Here is the plan:\n```json\n{\"summary\":\"Warm Film\",\"steps\":[]}\n```\nEnjoy!";
        assert_eq!(extract_json_value(fenced).unwrap()["summary"], "Warm Film");

        let prose = "Sure! {\"satisfied\":true,\"score\":9,\"feedback\":\"Looks crisp\",\"refinementSteps\":[]} Done.";
        assert_eq!(extract_json_value(prose).unwrap()["score"], 9);
    }

    #[test]
    fn builds_provider_payloads_and_redacts_keys() {
        assert_eq!(redact_key_hint("sk-proj-1234567890abcd"), "sk-p••••abcd");
        assert_eq!(redact_key_hint(""), "");

        let anthropic = LlmConfig {
            provider: "anthropic".into(),
            model: "claude-sonnet-4-20250514".into(),
            base_url: String::new(),
            api_key: "sk-ant-test-9999".into(),
            temperature: 0.1,
            stored_in_keychain: true,
        };
        let (ep, hdrs, body) = build_provider_request(&anthropic, "sys", "hello", &["AAAA"]);
        assert!(ep.contains("anthropic.com"));
        assert_eq!(hdrs.get("x-api-key").map(String::as_str), Some("sk-ant-test-9999"));
        assert_eq!(body["messages"][0]["content"][0]["type"], "image");

        let gemini = LlmConfig {
            provider: "gemini".into(),
            model: "gemini-2.5-flash".into(),
            base_url: String::new(),
            api_key: "AIzaTestKey1234".into(),
            temperature: 0.2,
            stored_in_keychain: true,
        };
        let (ep_g, hdrs_g, body_g) = build_provider_request(&gemini, "sys", "hi", &["BBBB"]);
        assert!(ep_g.contains("gemini-2.5-flash:generateContent"));
        assert_eq!(hdrs_g.get("x-goog-api-key").map(String::as_str), Some("AIzaTestKey1234"));
        assert_eq!(body_g["contents"][0]["parts"][1]["inline_data"]["data"], "BBBB");
    }

    #[test]
    fn switching_llm_provider_never_leaks_previous_providers_api_key_and_uses_keychain() {
        let tmp = std::env::temp_dir().join(format!("neuralchroma-llm-s7-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // Save OpenAI key
        let saved_oai = save_llm_config(
            &tmp,
            LlmConfigSaveInput {
                provider: "openai".into(),
                model: "gpt-4.1-mini".into(),
                base_url: String::new(),
                api_key: Some("sk-openai-secret-1111".into()),
                keep_existing_key: Some(true),
                temperature: Some(0.2),
            },
        )
        .unwrap();
        assert!(saved_oai.has_api_key);
        assert!(saved_oai.stored_in_keychain);
        let disk = fs::read_to_string(config_path(&tmp)).unwrap();
        assert!(!disk.contains("sk-openai-secret-1111"), "LLM API key leaked to plaintext JSON!");

        // Switch to Gemini with keepExistingKey: true -> MUST NOT inherit OpenAI's key!
        let saved_gem = save_llm_config(
            &tmp,
            LlmConfigSaveInput {
                provider: "gemini".into(),
                model: "gemini-2.5-flash".into(),
                base_url: String::new(),
                api_key: None,
                keep_existing_key: Some(true),
                temperature: Some(0.2),
            },
        )
        .unwrap();
        assert!(!saved_gem.has_api_key, "OpenAI key leaked into Gemini config!");

        // Switch back to OpenAI -> recovers OpenAI's own scoped key from keychain cleanly!
        let back_oai = save_llm_config(
            &tmp,
            LlmConfigSaveInput {
                provider: "openai".into(),
                model: "gpt-4.1-mini".into(),
                base_url: String::new(),
                api_key: None,
                keep_existing_key: Some(true),
                temperature: Some(0.2),
            },
        )
        .unwrap();
        assert!(back_oai.has_api_key);

        let _ = fs::remove_dir_all(&tmp);
    }
}
