use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const TRUST_BOUNDARY_NOTICE: &str =
    "Local AI services run independently outside GIMP-next. A local workflow can run its own nodes; GIMP-next does not control the service's storage or retention. Prompts and captured crops are never included in diagnostics.";

fn default_assist_schema() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistConfig {
    #[serde(default = "default_assist_schema")]
    pub schema_version: u32,
    pub enabled: bool,
    pub endpoint_url: String,
    pub workflow_template: String,
    pub max_output_count: usize,
    pub timeout_seconds: u64,
    pub max_bytes: usize,
}

impl Default for AssistConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            enabled: false,
            endpoint_url: "http://127.0.0.1:8188".to_string(),
            workflow_template: "comfyui-inpaint-v1".to_string(),
            max_output_count: 2,
            timeout_seconds: 60,
            max_bytes: 16 * 1024 * 1024,
        }
    }
}

impl AssistConfig {
    pub fn sanitized(mut self) -> Self {
        self.max_output_count = self.max_output_count.clamp(1, 4);
        self.timeout_seconds = self.timeout_seconds.clamp(5, 300);
        self.max_bytes = self.max_bytes.clamp(256 * 1024, 64 * 1024 * 1024);
        if self.workflow_template.trim().is_empty() {
            self.workflow_template = "comfyui-inpaint-v1".to_string();
        }
        self
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub reachable: bool,
    pub endpoint: String,
    pub status_code: Option<u16>,
    pub server_info: String,
    pub missing_nodes: Vec<String>,
    pub trust_boundary_notice: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedBounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateFile {
    pub index: usize,
    pub path: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistJob {
    pub job_id: String,
    pub state: String, // "queued" | "running" | "completed" | "canceled" | "failed"
    pub endpoint: String,
    pub workflow_template: String,
    pub worker_session: String,
    pub document_id: String,
    pub incarnation: u64,
    pub source_revision: u64,
    pub source_layer_id: Option<String>,
    pub bounds: CapturedBounds,
    pub crop_path: String,
    pub mask_path: String,
    pub patch_sha256: String,
    pub converted_to_8bit_srgb: bool,
    pub prompt_preview: String,
    pub seed: u64,
    pub created_at_ms: u64,
    pub candidates: Vec<CandidateFile>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct LoopbackTarget {
    pub host_header: String,
    pub addr: SocketAddr,
}

/// Strictly validates an explicit loopback HTTP endpoint (127.0.0.1, localhost, or [::1]).
pub fn parse_loopback_endpoint(raw: &str) -> Result<LoopbackTarget, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| "Only explicit local http:// loopback endpoints are allowed".to_string())?;

    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return Err("Endpoint must be http://<loopback-host>:<port> with no path, query, or credentials".to_string());
    }

    let (host, port_str) = if let Some(v6) = rest.strip_prefix('[') {
        let end = v6
            .find("]:")
            .ok_or_else(|| "IPv6 loopback endpoint must be http://[::1]:<port>".to_string())?;
        (&v6[..end], &v6[end + 2..])
    } else {
        rest.rsplit_once(':')
            .ok_or_else(|| "Endpoint must specify an explicit port (e.g. http://127.0.0.1:8188)".to_string())?
    };

    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Invalid port '{port_str}'"))?;
    if port == 0 {
        return Err("Port must be between 1 and 65535".to_string());
    }

    let addr: SocketAddr = match host {
        "127.0.0.1" | "localhost" => format!("127.0.0.1:{port}").parse().unwrap(),
        "::1" => format!("[::1]:{port}").parse().unwrap(),
        _ => {
            return Err(format!(
                "Refused non-loopback host '{host}': only 127.0.0.1, localhost, or [::1] is permitted"
            ));
        }
    };

    let host_header = if host == "::1" {
        format!("[::1]:{port}")
    } else {
        format!("{host}:{port}")
    };

    Ok(LoopbackTarget { host_header, addr })
}

struct HttpResponse {
    status: u16,
    body: Vec<u8>,
}

fn loopback_http_request(
    target: &LoopbackTarget,
    method: &str,
    path: &str,
    content_type: Option<&str>,
    body: &[u8],
    timeout: Duration,
    max_bytes: usize,
) -> Result<HttpResponse, String> {
    let mut stream = TcpStream::connect_timeout(&target.addr, timeout)
        .map_err(|e| format!("Cannot connect to {}: {e}", target.host_header))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));

    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nContent-Length: {}\r\n",
        target.host_header,
        body.len()
    );
    if let Some(ct) = content_type {
        req.push_str(&format!("Content-Type: {ct}\r\n"));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .and_then(|_| stream.write_all(body))
        .and_then(|_| stream.flush())
        .map_err(|e| format!("HTTP write failed: {e}"))?;

    let mut raw = Vec::new();
    let mut chunk = [0u8; 8192];
    let limit = max_bytes.saturating_add(64 * 1024);
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if raw.len() + n > limit {
                    return Err(format!("Response exceeded {max_bytes} byte safety cap"));
                }
                raw.extend_from_slice(&chunk[..n]);
            }
            Err(e) => return Err(format!("HTTP read failed: {e}")),
        }
    }

    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response from local service".to_string())?;
    let header_text = String::from_utf8_lossy(&raw[..split]);
    let status_line = header_text.lines().next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| format!("Invalid HTTP status line: {status_line}"))?;

    if (300..400).contains(&status) {
        return Err(format!(
            "REDIRECT_REJECTED: local endpoint returned HTTP {status} redirect (redirects are forbidden)"
        ));
    }

    let resp_body = raw[split + 4..].to_vec();
    if resp_body.len() > max_bytes {
        return Err(format!("Response body exceeded {max_bytes} byte cap"));
    }

    Ok(HttpResponse {
        status,
        body: resp_body,
    })
}

fn config_path(config_dir: &Path) -> PathBuf {
    config_dir.join("assist-config.json")
}

pub fn load_assist_config(config_dir: &Path) -> AssistConfig {
    let Ok(bytes) = fs::read(config_path(config_dir)) else {
        return AssistConfig::default();
    };
    serde_json::from_slice::<AssistConfig>(&bytes)
        .map(AssistConfig::sanitized)
        .unwrap_or_default()
}

pub fn save_assist_config(config_dir: &Path, config: AssistConfig) -> Result<AssistConfig, String> {
    let clean = config.sanitized();
    if clean.enabled {
        parse_loopback_endpoint(&clean.endpoint_url)?;
    }
    fs::create_dir_all(config_dir).map_err(|e| format!("Cannot create config dir: {e}"))?;
    let bytes = serde_json::to_vec_pretty(&clean)
        .map_err(|e| format!("Cannot serialize assist config: {e}"))?;
    let tmp = config_dir.join("assist-config.json.tmp");
    let dst = config_path(config_dir);
    fs::write(&tmp, bytes).map_err(|e| format!("Cannot write assist config: {e}"))?;
    fs::rename(&tmp, &dst).map_err(|e| format!("Cannot commit assist config: {e}"))?;
    Ok(clean)
}

const LOAD_IMAGE: &str = "LoadImage";
const INPAINT_TEMPLATE: &str = "GimpNextInpaintTemplate";

fn missing_workflow_nodes(nodes: Option<&serde_json::Map<String, Value>>) -> Vec<String> {
    [LOAD_IMAGE, INPAINT_TEMPLATE].into_iter()
        .filter(|name| !nodes.is_some_and(|obj| obj.contains_key(*name)))
        .map(str::to_owned).collect()
}

pub fn test_connection(config: &AssistConfig) -> ConnectionTestResult {
    let target = match parse_loopback_endpoint(&config.endpoint_url) {
        Ok(t) => t,
        Err(err) => {
            return ConnectionTestResult {
                reachable: false,
                endpoint: config.endpoint_url.clone(),
                status_code: None,
                server_info: String::new(),
                missing_nodes: Vec::new(),
                trust_boundary_notice: TRUST_BOUNDARY_NOTICE.to_string(),
                error: Some(err),
            };
        }
    };

    let timeout = Duration::from_secs(config.timeout_seconds.min(10));
    match loopback_http_request(&target, "GET", "/system_stats", None, b"", timeout, 1024 * 1024) {
        Ok(resp) if (200..300).contains(&resp.status) => {
            let nodes = loopback_http_request(
                &target, "GET", "/object_info", None, b"", timeout, 4 * 1024 * 1024,
            ).and_then(|info| {
                if !(200..300).contains(&info.status) {
                    return Err(format!("GET /object_info failed with HTTP {}", info.status));
                }
                serde_json::from_slice::<serde_json::Map<String, Value>>(&info.body)
                    .map_err(|e| format!("Invalid /object_info response: {e}"))
            });
            let missing_nodes = missing_workflow_nodes(nodes.as_ref().ok());
            let summary = serde_json::from_slice::<Value>(&resp.body)
                .ok()
                .and_then(|v| {
                    v.pointer("/system/comfyui_version")
                        .and_then(Value::as_str)
                        .map(|ver| format!("ComfyUI {ver}"))
                })
                .unwrap_or_else(|| "Local HTTP service reachable".to_string());

            ConnectionTestResult {
                reachable: true,
                endpoint: config.endpoint_url.clone(),
                status_code: Some(resp.status),
                server_info: summary,
                missing_nodes,
                trust_boundary_notice: TRUST_BOUNDARY_NOTICE.to_string(),
                error: nodes.err(),
            }
        }
        Ok(resp) => ConnectionTestResult {
            reachable: false,
            endpoint: config.endpoint_url.clone(),
            status_code: Some(resp.status),
            server_info: String::new(),
            missing_nodes: Vec::new(),
            trust_boundary_notice: TRUST_BOUNDARY_NOTICE.to_string(),
            error: Some(format!("Service returned HTTP {}", resp.status)),
        },
        Err(err) => ConnectionTestResult {
            reachable: false,
            endpoint: config.endpoint_url.clone(),
            status_code: None,
            server_info: String::new(),
            missing_nodes: Vec::new(),
            trust_boundary_notice: TRUST_BOUNDARY_NOTICE.to_string(),
            error: Some(err),
        },
    }
}

pub struct AssistJobManager {
    jobs: Arc<Mutex<HashMap<String, AssistJob>>>,
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl AssistJobManager {
    pub fn new() -> Self {
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            cancels: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn jobs_root(config_dir: &Path) -> PathBuf {
        config_dir.join("assist-jobs")
    }

    pub fn prepare_capture_paths(&self, config_dir: &Path) -> Result<(String, PathBuf, PathBuf), String> {
        Self::reserve_capture(config_dir, || crate::unique_work_stem("assist"))
    }

    fn reserve_capture(config_dir: &Path, mut next: impl FnMut() -> String) -> Result<(String, PathBuf, PathBuf), String> {
        let root = Self::jobs_root(config_dir);
        fs::create_dir_all(&root).map_err(|e| format!("Cannot create assist root: {e}"))?;
        loop {
            let job_id = next();
            let dir = root.join(&job_id);
            match fs::create_dir(&dir) {
                Ok(()) => return Ok((job_id, dir.join("crop.png"), dir.join("mask.png"))),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("Cannot create assist job dir: {e}")),
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_job(
        &self,
        config_dir: &Path,
        config: &AssistConfig,
        job_id: String,
        worker_session: String,
        document_id: String,
        incarnation: u64,
        source_revision: u64,
        source_layer_id: Option<String>,
        bounds: CapturedBounds,
        crop_path: PathBuf,
        mask_path: PathBuf,
        patch_sha256: String,
        converted_to_8bit_srgb: bool,
        prompt: String,
        seed: u64,
    ) -> Result<AssistJob, String> {
        if !config.enabled {
            return Err("ASSIST_DISABLED: Enable local assistance in settings before running a repair job".to_string());
        }
        let target = parse_loopback_endpoint(&config.endpoint_url)?;
        if !crop_path.is_file() || !mask_path.is_file() {
            return Err("Captured crop/mask files are missing".to_string());
        }

        let created_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let job = AssistJob {
            job_id: job_id.clone(),
            state: "running".to_string(),
            endpoint: config.endpoint_url.clone(),
            workflow_template: config.workflow_template.clone(),
            worker_session,
            document_id,
            incarnation,
            source_revision,
            source_layer_id,
            bounds,
            crop_path: crop_path.display().to_string(),
            mask_path: mask_path.display().to_string(),
            patch_sha256,
            converted_to_8bit_srgb,
            prompt_preview: prompt.chars().take(60).collect(),
            seed,
            created_at_ms,
            candidates: Vec::new(),
            error: None,
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut map = self.jobs.lock().map_err(|_| "Jobs lock poisoned".to_string())?;
            map.insert(job_id.clone(), job.clone());
        }
        {
            let mut cmap = self.cancels.lock().map_err(|_| "Cancels lock poisoned".to_string())?;
            cmap.insert(job_id.clone(), Arc::clone(&cancel_flag));
        }

        let jobs_arc = Arc::clone(&self.jobs);
        let out_dir = Self::jobs_root(config_dir).join(&job_id);
        let cfg = config.clone();
        let jid = job_id.clone();

        thread::spawn(move || {
            let outcome = run_comfyui_job(
                &target,
                &cfg,
                &jid,
                &crop_path,
                &mask_path,
                &out_dir,
                &prompt,
                seed,
                &cancel_flag,
            );

            if let Ok(mut map) = jobs_arc.lock() {
                if let Some(entry) = map.get_mut(&jid) {
                    if cancel_flag.load(Ordering::SeqCst) {
                        entry.state = "canceled".to_string();
                        entry.error = Some("Job canceled by user".to_string());
                    } else {
                        match outcome {
                            Ok(cands) => {
                                entry.state = "completed".to_string();
                                entry.candidates = cands;
                            }
                            Err(err) => {
                                entry.state = "failed".to_string();
                                entry.error = Some(err);
                            }
                        }
                    }
                }
            }
        });

        Ok(job)
    }

    pub fn list_jobs(&self) -> Vec<AssistJob> {
        let Ok(map) = self.jobs.lock() else {
            return Vec::new();
        };
        let mut out: Vec<AssistJob> = map.values().cloned().collect();
        out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        out
    }

    #[allow(dead_code)]
    pub fn get_job(&self, job_id: &str) -> Option<AssistJob> {
        self.jobs.lock().ok()?.get(job_id).cloned()
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<AssistJob, String> {
        if let Ok(cmap) = self.cancels.lock() {
            if let Some(flag) = cmap.get(job_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
        let mut map = self.jobs.lock().map_err(|_| "Jobs lock poisoned".to_string())?;
        let job = map
            .get_mut(job_id)
            .ok_or_else(|| format!("Unknown job '{job_id}'"))?;
        if job.state == "queued" || job.state == "running" {
            job.state = "canceled".to_string();
            job.error = Some("Job canceled by user".to_string());
        }
        Ok(job.clone())
    }

    pub fn discard_job(&self, config_dir: &Path, job_id: &str) -> Result<(), String> {
        let clean: String = job_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if clean.is_empty() || clean != job_id {
            return Err("Invalid assist job_id".to_string());
        }
        let _ = self.cancel_job(&clean);
        if let Ok(mut map) = self.jobs.lock() {
            map.remove(&clean);
        }
        if let Ok(mut cmap) = self.cancels.lock() {
            cmap.remove(&clean);
        }
        let root = Self::jobs_root(config_dir);
        let dir = root.join(&clean);
        if dir.exists() {
            if let (Ok(canon_root), Ok(canon_dir)) = (fs::canonicalize(&root), fs::canonicalize(&dir)) {
                if canon_dir.starts_with(&canon_root) && canon_dir != canon_root {
                    let _ = fs::remove_dir_all(&canon_dir);
                }
            }
        }
        Ok(())
    }
}

fn upload_multipart_png(
    target: &LoopbackTarget,
    filename: &str,
    png_bytes: &[u8],
    timeout: Duration,
    max_bytes: usize,
) -> Result<String, String> {
    let boundary = "----GimpNextBoundary987654321";
    let mut body = Vec::with_capacity(png_bytes.len() + 512);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{filename}\"\r\nContent-Type: image/png\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(png_bytes);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    let ct = format!("multipart/form-data; boundary={boundary}");
    let resp = loopback_http_request(target, "POST", "/upload/image", Some(&ct), &body, timeout, max_bytes)?;
    if !(200..300).contains(&resp.status) {
        return Err(format!("Upload {filename} failed with HTTP {}", resp.status));
    }
    let val: Value = serde_json::from_slice(&resp.body)
        .map_err(|e| format!("Invalid /upload/image JSON: {e}"))?;
    Ok(val
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(filename)
        .to_string())
}

#[allow(clippy::too_many_arguments)]
fn run_comfyui_job(
    target: &LoopbackTarget,
    cfg: &AssistConfig,
    job_id: &str,
    crop_path: &Path,
    mask_path: &Path,
    out_dir: &Path,
    prompt: &str,
    seed: u64,
    cancel: &AtomicBool,
) -> Result<Vec<CandidateFile>, String> {
    let deadline = Instant::now() + Duration::from_secs(cfg.timeout_seconds);
    let step_timeout = Duration::from_secs(cfg.timeout_seconds.min(15));

    let crop_bytes = fs::read(crop_path).map_err(|e| format!("Read crop PNG: {e}"))?;
    let mask_bytes = fs::read(mask_path).map_err(|e| format!("Read mask PNG: {e}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Err("Canceled".to_string());
    }

    let uploaded_crop = upload_multipart_png(target, &format!("{job_id}-crop.png"), &crop_bytes, step_timeout, cfg.max_bytes)?;
    let uploaded_mask = upload_multipart_png(target, &format!("{job_id}-mask.png"), &mask_bytes, step_timeout, cfg.max_bytes)?;
    if cancel.load(Ordering::SeqCst) {
        return Err("Canceled".to_string());
    }

    // Reviewed ComfyUI workflow template payload (bounded inputs & outputs)
    let payload = json!({
        "client_id": format!("gimp-next-{job_id}"),
        "prompt": {
            "1": { "class_type": LOAD_IMAGE, "inputs": { "image": uploaded_crop } },
            "2": { "class_type": LOAD_IMAGE, "inputs": { "image": uploaded_mask } },
            "3": {
                "class_type": INPAINT_TEMPLATE,
                "inputs": {
                    "template": cfg.workflow_template,
                    "prompt": prompt,
                    "seed": seed,
                    "batch_size": cfg.max_output_count
                }
            }
        }
    });
    let payload_bytes = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    let submit = loopback_http_request(
        target,
        "POST",
        "/prompt",
        Some("application/json"),
        &payload_bytes,
        step_timeout,
        cfg.max_bytes,
    )?;
    if !(200..300).contains(&submit.status) {
        return Err(format!("POST /prompt failed with HTTP {}", submit.status));
    }
    let submit_json: Value = serde_json::from_slice(&submit.body)
        .map_err(|e| format!("Invalid /prompt response JSON: {e}"))?;
    let prompt_id = submit_json
        .get("prompt_id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Missing prompt_id from ComfyUI /prompt".to_string())?
        .to_string();

    // Poll job-specific /history/<prompt_id> without issuing global interrupts
    let history_path = format!("/history/{prompt_id}");
    let mut output_specs: Vec<(String, String, String)> = Vec::new();
    while Instant::now() < deadline {
        if cancel.load(Ordering::SeqCst) {
            return Err("Canceled".to_string());
        }
        let poll = loopback_http_request(
            target,
            "GET",
            &history_path,
            None,
            b"",
            step_timeout,
            cfg.max_bytes,
        )?;
        if (200..300).contains(&poll.status) {
            if let Ok(hist) = serde_json::from_slice::<Value>(&poll.body) {
                if let Some(outputs) = hist.pointer(&format!("/{prompt_id}/outputs")).and_then(Value::as_object) {
                    for node_out in outputs.values() {
                        if let Some(imgs) = node_out.get("images").and_then(Value::as_array) {
                            for img in imgs {
                                if let Some(fname) = img.get("filename").and_then(Value::as_str) {
                                    let sub = img.get("subfolder").and_then(Value::as_str).unwrap_or("");
                                    let kind = img.get("type").and_then(Value::as_str).unwrap_or("output");
                                    output_specs.push((fname.to_string(), sub.to_string(), kind.to_string()));
                                }
                            }
                        }
                    }
                    if !output_specs.is_empty() {
                        break;
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(80));
    }

    if output_specs.is_empty() {
        return Err("Timed out waiting for local model candidates".to_string());
    }

    // Only publish into the exclusive capture directory. Never recreate a discarded job.
    let mut candidates = Vec::new();
    for (idx, (fname, sub, kind)) in output_specs.into_iter().take(cfg.max_output_count).enumerate() {
        if cancel.load(Ordering::SeqCst) {
            return Err("Canceled".to_string());
        }
        let view_path = format!("/view?filename={fname}&subfolder={sub}&type={kind}");
        let dl = loopback_http_request(target, "GET", &view_path, None, b"", step_timeout, cfg.max_bytes)?;
        if !(200..300).contains(&dl.status) {
            return Err(format!("Candidate download failed with HTTP {}", dl.status));
        }
        if !dl.body.starts_with(PNG_MAGIC) {
            return Err("Provider returned non-PNG candidate payload".to_string());
        }
        let dst = out_dir.join(format!("candidate-{idx}.png"));
        fs::write(&dst, &dl.body).map_err(|e| format!("Cannot save candidate PNG: {e}"))?;
        candidates.push(CandidateFile {
            index: idx,
            path: dst.display().to_string(),
            bytes: dl.body.len(),
        });
    }

    Ok(candidates)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn wave2_assist_requires_the_submitted_template_class() {
        let generic = json!({"LoadImage":{}, "KSampler":{}, "SaveImage":{}});
        assert_eq!(missing_workflow_nodes(generic.as_object()), ["GimpNextInpaintTemplate"]);
        let actual = json!({"LoadImage":{}, "GimpNextInpaintTemplate":{}});
        assert!(missing_workflow_nodes(actual.as_object()).is_empty());
    }

    fn tiny_valid_png() -> Vec<u8> {
        // Minimal 1x1 valid RGBA PNG header + IEND
        let mut out = Vec::new();
        out.extend_from_slice(PNG_MAGIC);
        out.extend_from_slice(&[0, 0, 0, 13]);
        out.extend_from_slice(b"IHDR");
        out.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89]);
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(b"IEND");
        out.extend_from_slice(&[0xae, 0x42, 0x60, 0x82]);
        out
    }

    #[test]
    fn rejects_non_loopback_and_redirects() {
        assert!(parse_loopback_endpoint("http://127.0.0.1:8188").is_ok());
        assert!(parse_loopback_endpoint("http://localhost:8188").is_ok());
        assert!(parse_loopback_endpoint("http://[::1]:8188").is_ok());

        assert!(parse_loopback_endpoint("https://127.0.0.1:8188").is_err());
        assert!(parse_loopback_endpoint("http://example.com:8188").is_err());
        assert!(parse_loopback_endpoint("http://192.168.1.50:8188").is_err());
        assert!(parse_loopback_endpoint("http://user:pass@127.0.0.1:8188").is_err());
        assert!(parse_loopback_endpoint("http://127.0.0.1:8188/extra").is_err());

        // Spawn loopback server returning 302 redirect -> must be rejected!
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 512];
                let _ = s.read(&mut buf);
                let _ = s.write_all(
                    b"HTTP/1.1 302 Found\r\nLocation: http://evil.example/\r\nContent-Length: 0\r\n\r\n",
                );
            }
        });
        let cfg = AssistConfig {
            enabled: true,
            endpoint_url: format!("http://127.0.0.1:{port}"),
            ..AssistConfig::default()
        };
        let res = test_connection(&cfg);
        assert!(!res.reachable);
        assert!(
            res.error.as_deref().unwrap_or("").contains("REDIRECT_REJECTED"),
            "expected REDIRECT_REJECTED, got {:?}",
            res.error
        );
    }

    #[test]
    fn wave18_assist_reservation_retries_without_reusing_another_capture() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("assist-test"));
        let (_, crop, _) = AssistJobManager::reserve_capture(&dir, || "occupied".into()).unwrap();
        fs::write(&crop, "other process").unwrap();
        let mut ids = ["occupied", "fresh"].into_iter();
        let (id, fresh, mask) = AssistJobManager::reserve_capture(&dir, || ids.next().unwrap().into()).unwrap();
        assert_eq!(id, "fresh");
        assert_eq!(fresh.parent(), mask.parent());
        assert!(!fresh.exists());
        assert_eq!(fs::read_to_string(crop).unwrap(), "other process");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn default_config_is_disabled_and_offline() {
        let dir = std::env::temp_dir().join("gimp-next-assist-default");
        let _ = fs::remove_dir_all(&dir);
        let cfg = load_assist_config(&dir);
        assert!(!cfg.enabled);

        let mgr = AssistJobManager::new();
        let (jid, crop, mask) = mgr.prepare_capture_paths(&dir).expect("paths");
        fs::write(&crop, tiny_valid_png()).unwrap();
        fs::write(&mask, tiny_valid_png()).unwrap();
        let err = mgr
            .start_job(
                &dir,
                &cfg,
                jid,
                "W1".into(),
                "doc-1".into(),
                1,
                0,
                None,
                CapturedBounds { x: 0, y: 0, width: 1, height: 1 },
                crop,
                mask,
                "sha".into(),
                false,
                "repair".into(),
                42,
            )
            .unwrap_err();
        assert!(err.contains("ASSIST_DISABLED"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn loopback_comfyui_background_job_delivers_verified_candidates() {
        let dir = std::env::temp_dir().join("gimp-next-assist-loopback");
        let _ = fs::remove_dir_all(&dir);
        let png = tiny_valid_png();
        let png_srv = png.clone();

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock comfyui");
        let port = listener.local_addr().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_srv = Arc::clone(&stop);

        thread::spawn(move || {
            let _ = listener.set_nonblocking(true);
            while !stop_srv.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut s, _)) => {
                        let _ = s.set_nonblocking(false);
                        let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
                        let mut buf = vec![0u8; 65536];
                        let n = s.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]);
                        let first = req.lines().next().unwrap_or("");
                        let (ct, body): (&str, Vec<u8>) = if first.starts_with("GET /system_stats") {
                            ("application/json", br#"{"system":{"comfyui_version":"0.3.test"}}"#.to_vec())
                        } else if first.starts_with("GET /object_info") {
                            ("application/json", br#"{"LoadImage":{},"GimpNextInpaintTemplate":{}}"#.to_vec())
                        } else if first.starts_with("POST /upload/image") {
                            ("application/json", br#"{"name":"uploaded.png"}"#.to_vec())
                        } else if first.starts_with("POST /prompt") {
                            ("application/json", br#"{"prompt_id":"pid-42"}"#.to_vec())
                        } else if first.starts_with("GET /history/pid-42") {
                            (
                                "application/json",
                                br#"{"pid-42":{"outputs":{"9":{"images":[{"filename":"cand0.png","subfolder":"","type":"output"},{"filename":"cand1.png","subfolder":"","type":"output"}]}}}}"#.to_vec(),
                            )
                        } else if first.starts_with("GET /view?") {
                            ("image/png", png_srv.clone())
                        } else {
                            ("text/plain", b"not found".to_vec())
                        };
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        let _ = s.write_all(hdr.as_bytes());
                        let _ = s.write_all(&body);
                    }
                    Err(_) => thread::sleep(Duration::from_millis(10)),
                }
            }
        });

        let cfg = AssistConfig {
            enabled: true,
            endpoint_url: format!("http://127.0.0.1:{port}"),
            max_output_count: 2,
            timeout_seconds: 10,
            ..AssistConfig::default()
        };
        let conn = test_connection(&cfg);
        assert!(conn.reachable, "expected reachable: {:?}", conn.error);
        assert!(conn.missing_nodes.is_empty());

        let mgr = AssistJobManager::new();
        let (jid, crop, mask) = mgr.prepare_capture_paths(&dir).unwrap();
        fs::write(&crop, &png).unwrap();
        fs::write(&mask, &png).unwrap();

        mgr.start_job(
            &dir,
            &cfg,
            jid.clone(),
            "W1".into(),
            "doc-1".into(),
            1,
            3,
            Some("layer-2".into()),
            CapturedBounds { x: 10, y: 10, width: 32, height: 32 },
            crop,
            mask,
            "sha".into(),
            true,
            "clean scratch".into(),
            1234,
        )
        .expect("start job");

        let deadline = Instant::now() + Duration::from_secs(5);
        let completed = loop {
            let cur = mgr.get_job(&jid).unwrap();
            if cur.state == "completed" {
                break cur;
            }
            assert!(cur.state != "failed", "job failed: {:?}", cur.error);
            assert!(Instant::now() < deadline, "job timed out");
            thread::sleep(Duration::from_millis(20));
        };
        assert_eq!(completed.candidates.len(), 2);
        assert!(Path::new(&completed.candidates[0].path).is_file());

        stop.store(true, Ordering::SeqCst);
        mgr.discard_job(&dir, &jid).unwrap();
        assert!(mgr.get_job(&jid).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_m6_assist_config_and_tolerates_future_keys() {
        let dir = std::env::temp_dir().join("gimp-next-m8-assist-migration");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // Legacy M6 file without schemaVersion
        fs::write(
            config_path(&dir),
            r#"{"enabled":false,"endpointUrl":"http://127.0.0.1:8188","workflowTemplate":"comfyui-inpaint-v1"}"#,
        )
        .unwrap();
        let legacy = load_assist_config(&dir);
        assert_eq!(legacy.schema_version, 1);
        assert!(!legacy.enabled);
        assert_eq!(legacy.max_output_count, 2);

        // Future version with unknown keys
        fs::write(
            config_path(&dir),
            r#"{"schemaVersion":99,"enabled":false,"endpointUrl":"http://localhost:8189","futureModelPolicy":"strict"}"#,
        )
        .unwrap();
        let future = load_assist_config(&dir);
        assert_eq!(future.endpoint_url, "http://localhost:8189");
        assert!(!future.enabled);

        let _ = fs::remove_dir_all(&dir);
    }
}
