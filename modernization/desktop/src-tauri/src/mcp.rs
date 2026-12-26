use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::{hash_map::Entry, HashMap, HashSet};
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const JPEG_MAGIC: &[u8; 3] = b"\xff\xd8\xff";
const MAX_DOWNLOAD_BYTES: usize = 64 * 1024 * 1024;

/// Keep the whole reason for the tooltip, but never persist an echoed canvas
/// in a job error. Allow wrapped image data without swallowing trailing prose.
fn sanitize_mcp_error(raw: &str) -> String {
    static PAYLOAD: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"(?i)data:[a-z0-9/+.-]+;base64,(?:\s*[a-z0-9+/=]){24}[a-z0-9+/=]*",
            r"(?:\s+[a-z0-9+/=]{12,}|\s+[a-z0-9+/]+={1,2})*|[a-z0-9+/=]{120,}",
        )).unwrap()
    });
    let redacted = PAYLOAD.replace_all(raw, "[base64 image omitted]");
    let text = redacted.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() { "Generation failed.".into() } else { text }
}

fn default_mcp_schema() -> u32 {
    1
}

fn default_timeout() -> u64 {
    120
}

fn default_enabled() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpToolSpec {
    pub name: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_input_schema")]
    pub input_schema: Value,
}

fn default_input_schema() -> Value {
    json!({ "type": "object", "properties": {} })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpOAuthState {
    #[serde(default)]
    pub access_token: Option<String>,
    #[serde(default)]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub expires_at_ms: Option<u64>,
    #[serde(default)]
    pub token_endpoint: Option<String>,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    #[serde(default = "default_provider_hint")]
    pub provider_hint: String,
    #[serde(default = "default_transport")]
    pub transport: String, // "http" | "stdio"
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub oauth: Option<McpOAuthState>,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    #[serde(default)]
    pub cached_tools: Vec<McpToolSpec>,
    #[serde(default)]
    pub last_connected_ms: Option<u64>,
    #[serde(default)]
    pub last_server_info: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    /// Opt-in per-server allowance for private/corporate internal DNS (e.g. https://mcp.corp.example.com -> 10.x)
    /// and same-host LAN OAuth on another port. Off by default.
    #[serde(default)]
    pub allow_private_network: bool,
}

fn default_provider_hint() -> String {
    "custom".to_string()
}

fn default_transport() -> String {
    "http".to_string()
}

impl McpServerConfig {
    /// Returns a copy with all sensitive secrets replaced by the Keychain sentinel so raw tokens
    /// never leak across Tauri IPC into the Webview or DOM state.
    pub fn redacted_for_ui(&self) -> Self {
        let mut out = self.clone();
        for (k, v) in out.headers.iter_mut() {
            if is_sensitive_header_key(k) && !v.trim().is_empty() {
                *v = KEYCHAIN_SENTINEL.to_string();
            }
        }
        for (k, v) in out.env.iter_mut() {
            if is_sensitive_env_key(k) && !v.trim().is_empty() {
                *v = KEYCHAIN_SENTINEL.to_string();
            }
        }
        if let Some(ref mut oa) = out.oauth {
            if oa.access_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
                oa.access_token = Some(KEYCHAIN_SENTINEL.to_string());
            }
            if oa.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
                oa.refresh_token = Some(KEYCHAIN_SENTINEL.to_string());
            }
            if oa.client_secret.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
                oa.client_secret = Some(KEYCHAIN_SENTINEL.to_string());
            }
        }
        out
    }

    pub fn sanitized(mut self) -> Self {
        self.id = self
            .id
            .trim()
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        if self.id.is_empty() {
            self.id = crate::unique_work_stem("mcp");
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            self.name = self.id.clone();
        }
        self.transport = if self.transport.eq_ignore_ascii_case("stdio") {
            "stdio".to_string()
        } else {
            "http".to_string()
        };
        self.command = self.command.trim().to_string();
        self.url = self.url.trim().to_string();
        self.timeout_seconds = self.timeout_seconds.clamp(10, 600);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpStoreFile {
    #[serde(default = "default_mcp_schema")]
    schema_version: u32,
    #[serde(default)]
    servers: Vec<McpServerConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpConnectResult {
    pub ok: bool,
    pub server: McpServerConfig,
    pub server_info: String,
    pub tools: Vec<McpToolSpec>,
    pub error: Option<String>,
    #[serde(default)]
    pub auth_required: bool,
    #[serde(default)]
    pub oauth_supported: bool,
    #[serde(default)]
    pub auth_hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpOutputAsset {
    pub index: usize,
    pub path: String,
    pub mime_type: String,
    pub bytes: usize,
    pub source_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpCapturedRegion {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub mask_path: Option<String>,
    pub source_revision: Option<u64>,
    pub source_layer_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpRunJob {
    // Placement can still need a selection mask after generation completes.
    #[serde(skip)]
    _mask_stage: Option<Arc<InputStage>>,
    pub job_id: String,
    pub state: String, // "running" | "completed" | "failed" | "canceled"
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub stage_step: u8,
    #[serde(default)]
    pub stage_total: u8,
    pub server_id: String,
    pub server_name: String,
    pub tool_name: String,
    pub created_at_ms: u64,
    pub finished_at_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub document_id: Option<String>,
    #[serde(default)]
    pub session: Option<String>,
    pub incarnation: Option<u64>,
    pub captured_region: Option<McpCapturedRegion>,
    pub assets: Vec<McpOutputAsset>,
    pub text_output: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Default)]
struct McpToolOutput {
    assets: Vec<McpOutputAsset>,
    text_output: String,
    warnings: Vec<String>,
    image_expected: bool,
    mentioned_image: bool,
    #[cfg(test)]
    download_attempts: usize,
}

impl McpRunJob {
    fn finish_tool(&mut self, output: McpToolOutput) {
        self.assets = output.assets;
        self.text_output = output.text_output;
        self.warnings = output.warnings.iter().map(|s| sanitize_mcp_error(s)).collect();
        // Text tools can include incidental links. Only fail the whole job
        // when an expected image was lost and there is no usable alternative.
        if output.image_expected && self.assets.is_empty() && !self.warnings.is_empty() {
            self.state = "failed".into();
            self.stage = "Failed".into();
            self.error = Some(self.warnings[0].clone());
        } else {
            self.state = "completed".into();
            self.stage_step = self.stage_total;
            self.stage = "Done".into();
            self.error = None;
        }
    }
}

#[derive(Debug, Clone)]
pub struct McpDeferredUpload {
    pub param_name: String,
    pub file_path: PathBuf,
    pub format: String, // Deferred McpImageFormat from protocol.ts
    pub stage_dir: PathBuf,
}

fn allocate_job_dir(config_dir: &Path, prefix: &str) -> Result<(String, PathBuf), String> {
    reserve_job_dir(config_dir, prefix, crate::unique_work_stem)
}

fn reserve_job_dir(config_dir: &Path, prefix: &str, next: impl Fn(&str) -> String) -> Result<(String, PathBuf), String> {
    let root = McpManager::jobs_root(config_dir);
    fs::create_dir_all(&root).map_err(|e| format!("Cannot create MCP jobs root: {e}"))?;
    loop {
        let id = next(prefix);
        let path = root.join(&id);
        match fs::create_dir(&path) {
            Ok(()) => return Ok((id, path)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Cannot create MCP {prefix} directory: {e}")),
        }
    }
}

#[derive(Debug)]
pub struct InputStage(pub(super) PathBuf);

impl InputStage {
    pub(super) fn create(config_dir: &Path) -> Result<Self, String> {
        allocate_job_dir(config_dir, "inputs").map(|(_, path)| Self(path))
    }
}

impl Drop for InputStage {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub struct McpManager {
    jobs: Arc<Mutex<Vec<McpRunJob>>>,
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

// Keep the most recent finishes, including a long-running job which
// completed after many newer submissions. Never count active jobs.
fn prune_history(jobs: &mut Vec<McpRunJob>) {
    let mut terminal: Vec<_> = jobs.iter()
        .filter(|job| matches!(job.state.as_str(), "completed" | "failed" | "canceled"))
        .map(|job| (job.finished_at_ms.unwrap_or(job.created_at_ms), job.job_id.clone()))
        .collect();
    if terminal.len() <= 24 { return; }
    terminal.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
    let retired: HashSet<_> = terminal.into_iter().skip(24).map(|(_, id)| id).collect();
    jobs.retain(|job| !retired.contains(&job.job_id));
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            jobs: Arc::new(Mutex::new(Vec::new())),
            cancels: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn jobs_root(config_dir: &Path) -> PathBuf {
        config_dir.join("mcp-jobs")
    }

    pub fn list_jobs(&self) -> Vec<McpRunJob> {
        self.jobs
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<Option<McpRunJob>, String> {
        if let Ok(cmap) = self.cancels.lock() {
            if let Some(flag) = cmap.get(job_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Ok(mut guard) = self.jobs.lock() {
            if let Some(job) = guard.iter_mut().find(|j| j.job_id == job_id) {
                if job.state == "running" {
                    job.state = "canceled".to_string();
                    job.stage = "Canceled".to_string();
                    job.finished_at_ms = Some(now_ms());
                }
                let result = job.clone();
                prune_history(&mut guard);
                return Ok(Some(result));
            }
        }
        Ok(None)
    }

    pub fn discard_job(&self, config_dir: &Path, job_id: &str) -> Result<(), String> {
        // Cancel first so any in-flight upload or generation stops immediately instead of continuing!
        if let Ok(cmap) = self.cancels.lock() {
            if let Some(flag) = cmap.get(job_id) {
                flag.store(true, Ordering::SeqCst);
            }
        }
        if let Ok(mut guard) = self.jobs.lock() {
            guard.retain(|j| j.job_id != job_id);
        }
        let clean: String = job_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if clean.starts_with("mcp-") && clean == job_id {
            let root = Self::jobs_root(config_dir);
            let dir = root.join(&clean);
            if dir.exists() {
                if let (Ok(cr), Ok(cd)) = (fs::canonicalize(&root), fs::canonicalize(&dir)) {
                    if cd.starts_with(&cr) && cd != cr {
                        let _ = fs::remove_dir_all(cd);
                    }
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_tool_call(
        &self,
        config_dir: &Path,
        server: McpServerConfig,
        tool_name: String,
        arguments: Value,
        deferred_uploads: Vec<McpDeferredUpload>,
        staging: Option<Arc<InputStage>>,
        document_id: Option<String>,
        session: Option<String>,
        incarnation: Option<u64>,
        captured_region: Option<McpCapturedRegion>,
    ) -> Result<McpRunJob, String> {
        let now = now_ms();
        let (job_id, job_dir) = allocate_job_dir(config_dir, "mcp")?;
        let mask_stage = staging.clone().filter(|_| captured_region.as_ref().is_some_and(|r| r.mask_path.is_some()));

        let has_uploads = !deferred_uploads.is_empty();
        let stage_total: u8 = if has_uploads { 3 } else { 2 };
        let initial_stage = if has_uploads {
            format!("Uploading canvas to {}…", server.name)
        } else {
            format!("Generating with {}…", server.name)
        };

        let initial = McpRunJob {
            _mask_stage: mask_stage,
            job_id: job_id.clone(),
            state: "running".to_string(),
            stage: initial_stage,
            stage_step: 1,
            stage_total,
            server_id: server.id.clone(),
            server_name: server.name.clone(),
            tool_name: tool_name.clone(),
            created_at_ms: now,
            finished_at_ms: None,
            duration_ms: None,
            document_id,
            session,
            incarnation,
            captured_region,
            assets: Vec::new(),
            text_output: String::new(),
            warnings: Vec::new(),
            error: None,
        };

        if let Ok(mut guard) = self.jobs.lock() {
            guard.insert(0, initial.clone());
            prune_history(&mut guard);
        }

        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut cmap) = self.cancels.lock() {
            cmap.insert(job_id.clone(), Arc::clone(&cancel_flag));
        }

        let jobs_arc = Arc::clone(&self.jobs);
        let cancels_arc = Arc::clone(&self.cancels);
        let jid = job_id.clone();
        let cfg_dir_owned = config_dir.to_path_buf();
        thread::spawn(move || {
            let _staging = staging;
            let started = Instant::now();
            let set_stage = |step: u8, text: String| {
                if let Ok(mut guard) = jobs_arc.lock() {
                    if let Some(job) = guard.iter_mut().find(|j| j.job_id == jid) {
                        if job.state == "running" {
                            job.stage_step = step;
                            job.stage = text;
                        }
                    }
                }
            };
            let is_canceled = || -> bool {
                if cancel_flag.load(Ordering::SeqCst) {
                    return true;
                }
                jobs_arc
                    .lock()
                    .ok()
                    .and_then(|g| g.iter().find(|j| j.job_id == jid).map(|j| j.state == "canceled"))
                    .unwrap_or(true)
            };

            let mut active_server = server;

            let mut final_args = arguments;

            // Phase 1 (Background): Upload bound canvas/mask images without blocking UI!
            let mut upload_err: Option<String> = None;
            if !deferred_uploads.is_empty() {
                let team_id = final_args
                    .get("team_id")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string());
                let project_id = final_args
                    .get("project_id")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string());
                let total_u = deferred_uploads.len();

                for (idx, up) in deferred_uploads.iter().enumerate() {
                    if is_canceled() {
                        let _ = cancels_arc.lock().map(|mut m| m.remove(&jid));
                        return;
                    }
                    let label = if up.format == "scenario-alpha-mask" {
                        format!("Uploading selection mask ({}/{total_u})…", idx + 1)
                    } else {
                        format!("Uploading canvas image ({}/{total_u})…", idx + 1)
                    };
                    set_stage(1, label);

                    let src_path = if up.format == "scenario-alpha-mask" {
                        let alpha_dst = up.stage_dir.join("selection_alpha_mask.png");
                        if let Err(e) = convert_white_mask_to_alpha_png(&up.file_path, &alpha_dst) {
                            upload_err = Some(e);
                            break;
                        }
                        alpha_dst
                    } else {
                        up.file_path.clone()
                    };

                    let handle = match up.format.as_str() {
                        "prepared-upload-url" | "prepared-upload-url-array" => {
                            upload_prepared_mcp_file(&cfg_dir_owned, &mut active_server, &src_path, &cancel_flag)
                        }
                        _ => upload_scenario_asset(
                            &cfg_dir_owned, &mut active_server, &src_path,
                            team_id.as_deref(), project_id.as_deref(), &cancel_flag,
                        ),
                    };
                    match handle {
                        Ok(handle) => {
                            let val = if up.format.ends_with("-array") {
                                json!([handle])
                            } else {
                                Value::String(handle)
                            };
                            if let Some(args_obj) = final_args.as_object_mut() {
                                if let Some((parent_key, child_key)) = up.param_name.split_once('.') {
                                    let entry = args_obj
                                        .entry(parent_key.to_string())
                                        .or_insert_with(|| json!({}));
                                    if let Some(nested) = entry.as_object_mut() {
                                        nested.insert(child_key.to_string(), val);
                                    }
                                } else {
                                    args_obj.insert(up.param_name.clone(), val);
                                }
                            }
                        }
                        Err(e) => {
                            upload_err = Some(e);
                            break;
                        }
                    }
                }
            }

            if is_canceled() {
                let _ = cancels_arc.lock().map(|mut m| m.remove(&jid));
                return;
            }

            let outcome = if let Some(err) = upload_err {
                Err(err)
            } else {
                let gen_step = if has_uploads { 2 } else { 1 };
                let dl_step = stage_total;
                set_stage(gen_step, format!("Generating with {}…", active_server.name));
                invoke_mcp_tool_with_progress(
                    &cfg_dir_owned,
                    &mut active_server,
                    &tool_name,
                    final_args,
                    &job_dir,
                    &cancel_flag,
                    |msg| set_stage(dl_step, msg),
                )
            };

            let _ = cancels_arc.lock().map(|mut m| m.remove(&jid));
            if is_canceled() {
                return;
            }

            let elapsed = started.elapsed().as_millis() as u64;
            let done_ms = now_ms();

            if let Ok(mut guard) = jobs_arc.lock() {
                if let Some(job) = guard.iter_mut().find(|j| j.job_id == jid) {
                    if job.state == "canceled" {
                        return;
                    }
                    job.finished_at_ms = Some(done_ms);
                    job.duration_ms = Some(elapsed);
                    match outcome {
                        Ok(output) => job.finish_tool(output),
                        Err(err) => {
                            job.state = "failed".to_string();
                            job.stage = "Failed".to_string();
                            job.error = Some(sanitize_mcp_error(&err));
                        }
                    }
                }
                prune_history(&mut guard);
            }
        });

        Ok(initial)
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[allow(dead_code)]
pub(crate) const KEYCHAIN_SERVICE: &str = if cfg!(feature = "workday") {
    "org.neuralchroma.workday.mcp"
} else {
    "org.neuralchroma.mcp"
};
pub(crate) const KEYCHAIN_SENTINEL: &str = "__KEYCHAIN__";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpSecretBundle {
    #[serde(default)]
    origin: Option<String>,
    #[serde(default)]
    headers: HashMap<String, String>,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    client_secret: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum KeychainRead {
    Found(String),
    NotFound,
    Unavailable(String),
}

pub(crate) fn is_sensitive_header_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.contains("auth")
        || k.contains("key")
        || k.contains("token")
        || k.contains("secret")
        || k.contains("bearer")
        || k.contains("cookie")
}

pub(crate) fn is_sensitive_env_key(key: &str) -> bool {
    let k = key.to_ascii_lowercase();
    k.contains("key")
        || k.contains("token")
        || k.contains("secret")
        || k.contains("pass")
        || k.contains("auth")
        || k.contains("cred")
}

#[cfg(test)]
fn test_keychain_store() -> &'static Mutex<HashMap<String, String>> {
    static STORE: std::sync::OnceLock<Mutex<HashMap<String, String>>> = std::sync::OnceLock::new();
    STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
fn test_keychain_fail_accounts() -> &'static Mutex<std::collections::HashSet<String>> {
    static FAIL: std::sync::OnceLock<Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    FAIL.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

fn keychain_account_name(config_dir: &Path, server_id: &str) -> String {
    #[cfg(test)]
    {
        return format!("nc-mcp:{}:{}", config_dir.display(), server_id);
    }
    #[cfg(not(test))]
    {
        let _ = config_dir;
        format!("nc-mcp:{server_id}")
    }
}

const KEYCHAIN_CHUNK_PREFIX: &str = "__nc_chunks__:";
const KEYCHAIN_MAX_SINGLE_BYTES: usize = 1600;
const DPAPI_SECRET_PREFIX: &str = "__nc_dpapi_v1__:";

/// Writes a sensitive file with owner-only `0600` permissions atomically at file creation time on Unix
/// (eliminating the brief default-umask exposure window between `fs::write` and `set_permissions`).
pub(crate) fn write_restricted_file(path: &Path, data: &[u8]) -> Result<(), String> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts
        .open(path)
        .map_err(|e| format!("Failed opening {}: {e}", path.display()))?;
    f.write_all(data)
        .map_err(|e| format!("Failed writing {}: {e}", path.display()))?;
    f.flush()
        .map_err(|e| format!("Failed flushing {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
mod win_dpapi {
    use std::ptr;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut std::ffi::c_void,
            p_prompt_struct: *mut std::ffi::c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(hmem: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    pub fn protect(plain: &[u8]) -> Option<Vec<u8>> {
        if plain.len() > u32::MAX as usize {
            return None;
        }
        let mut input = plain.to_vec();
        let in_blob = DataBlob {
            cb_data: input.len() as u32,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return None;
        }
        let result = unsafe {
            std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec()
        };
        unsafe {
            LocalFree(out_blob.pb_data as *mut std::ffi::c_void);
        }
        Some(result)
    }

    pub fn unprotect(cipher: &[u8]) -> Option<Vec<u8>> {
        if cipher.len() > u32::MAX as usize {
            return None;
        }
        let mut input = cipher.to_vec();
        let in_blob = DataBlob {
            cb_data: input.len() as u32,
            pb_data: input.as_mut_ptr(),
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return None;
        }
        let result = unsafe {
            std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec()
        };
        unsafe {
            LocalFree(out_blob.pb_data as *mut std::ffi::c_void);
        }
        Some(result)
    }
}

/// On Windows, encrypts fallback disk secrets using per-user DPAPI (`CryptProtectData`) so fallback
/// storage never leaves plaintext keys on disk when Credential Manager is unavailable.
pub(crate) fn protect_fallback_secret(plain: &str) -> String {
    if plain.is_empty() || plain == KEYCHAIN_SENTINEL || plain.starts_with(DPAPI_SECRET_PREFIX) {
        return plain.to_string();
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(blob) = win_dpapi::protect(plain.as_bytes()) {
            let b64 = crate::agent_server::encode_base64_str(&blob);
            return format!("{DPAPI_SECRET_PREFIX}{b64}");
        }
    }
    plain.to_string()
}

pub(crate) fn unprotect_fallback_secret(stored: &str) -> String {
    if let Some(b64) = stored.strip_prefix(DPAPI_SECRET_PREFIX) {
        #[cfg(target_os = "windows")]
        {
            if let Ok(cipher) = base64_decode(b64) {
                if let Some(plain) = win_dpapi::unprotect(&cipher) {
                    if let Ok(s) = String::from_utf8(plain) {
                        return s;
                    }
                }
            }
        }
        let _ = b64;
    }
    stored.to_string()
}

fn os_keychain_write_raw(account: &str, secret: &str) -> bool {
    #[cfg(test)]
    {
        if let Ok(mut g) = test_keychain_store().lock() {
            g.insert(account.to_string(), secret.to_string());
            return true;
        }
        return false;
    }
    #[cfg(not(test))]
    {
        if std::env::var("NEURALCHROMA_NO_KEYCHAIN").ok().as_deref() == Some("1") {
            return false;
        }
        match keyring::Entry::new(KEYCHAIN_SERVICE, account) {
            Ok(entry) => entry.set_password(secret).is_ok(),
            Err(_) => false,
        }
    }
}

fn os_keychain_read_raw(account: &str) -> KeychainRead {
    #[cfg(test)]
    {
        if test_keychain_fail_accounts()
            .lock()
            .map(|g| g.contains(account))
            .unwrap_or(false)
        {
            return KeychainRead::Unavailable("simulated keychain locked".to_string());
        }
        return match test_keychain_store().lock().ok().and_then(|g| g.get(account).cloned()) {
            Some(v) => KeychainRead::Found(v),
            None => KeychainRead::NotFound,
        };
    }
    #[cfg(not(test))]
    {
        if std::env::var("NEURALCHROMA_NO_KEYCHAIN").ok().as_deref() == Some("1") {
            return KeychainRead::Unavailable("keychain disabled".to_string());
        }
        match keyring::Entry::new(KEYCHAIN_SERVICE, account) {
            Ok(entry) => match entry.get_password() {
                Ok(pw) if !pw.is_empty() => KeychainRead::Found(pw),
                Ok(_) => KeychainRead::NotFound,
                Err(keyring::Error::NoEntry) => KeychainRead::NotFound,
                Err(e) => KeychainRead::Unavailable(e.to_string()),
            },
            Err(e) => KeychainRead::Unavailable(e.to_string()),
        }
    }
}

fn os_keychain_delete_raw(account: &str) {
    #[cfg(test)]
    {
        if let Ok(mut g) = test_keychain_store().lock() {
            g.remove(account);
        }
    }
    #[cfg(not(test))]
    {
        if let Ok(entry) = keyring::Entry::new(KEYCHAIN_SERVICE, account) {
            let _ = entry.delete_credential();
        }
    }
}

/// Writes secrets to OS Keychain, automatically chunking blobs > 1,600 bytes so Windows
/// Credential Manager's 2,560-byte `CRED_MAX_CREDENTIAL_BLOB_SIZE` cap is never exceeded by OAuth JWTs.
pub(crate) fn os_keychain_write(account: &str, secret: &str) -> bool {
    if secret.len() <= KEYCHAIN_MAX_SINGLE_BYTES {
        let ok = os_keychain_write_raw(account, secret);
        if ok {
            for idx in 0..16 {
                os_keychain_delete_raw(&format!("{account}:chunk:{idx}"));
            }
        }
        return ok;
    }
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < secret.len() {
        let mut end = (start + KEYCHAIN_MAX_SINGLE_BYTES).min(secret.len());
        while end > start && !secret.is_char_boundary(end) {
            end -= 1;
        }
        chunks.push(&secret[start..end]);
        start = end;
    }
    for (idx, chunk) in chunks.iter().enumerate() {
        if !os_keychain_write_raw(&format!("{account}:chunk:{idx}"), chunk) {
            for prev in 0..idx {
                os_keychain_delete_raw(&format!("{account}:chunk:{prev}"));
            }
            return false;
        }
    }
    let manifest = format!("{KEYCHAIN_CHUNK_PREFIX}{}", chunks.len());
    if !os_keychain_write_raw(account, &manifest) {
        for idx in 0..chunks.len() {
            os_keychain_delete_raw(&format!("{account}:chunk:{idx}"));
        }
        return false;
    }
    for idx in chunks.len()..(chunks.len() + 4) {
        os_keychain_delete_raw(&format!("{account}:chunk:{idx}"));
    }
    true
}

pub(crate) fn os_keychain_read(account: &str) -> KeychainRead {
    match os_keychain_read_raw(account) {
        KeychainRead::Found(v) => {
            if let Some(rest) = v.strip_prefix(KEYCHAIN_CHUNK_PREFIX) {
                let Ok(count) = rest.trim().parse::<usize>() else {
                    return KeychainRead::NotFound;
                };
                if count == 0 || count > 64 {
                    return KeychainRead::NotFound;
                }
                let mut combined = String::new();
                for idx in 0..count {
                    match os_keychain_read_raw(&format!("{account}:chunk:{idx}")) {
                        KeychainRead::Found(part) => combined.push_str(&part),
                        KeychainRead::Unavailable(e) => return KeychainRead::Unavailable(e),
                        KeychainRead::NotFound => return KeychainRead::NotFound,
                    }
                }
                KeychainRead::Found(combined)
            } else {
                KeychainRead::Found(v)
            }
        }
        other => other,
    }
}

pub(crate) fn os_keychain_delete(account: &str) {
    if let KeychainRead::Found(v) = os_keychain_read_raw(account) {
        if let Some(rest) = v.strip_prefix(KEYCHAIN_CHUNK_PREFIX) {
            if let Ok(count) = rest.trim().parse::<usize>() {
                for idx in 0..count.min(64) {
                    os_keychain_delete_raw(&format!("{account}:chunk:{idx}"));
                }
            }
        }
    }
    os_keychain_delete_raw(account);
}

fn keychain_write_secret(config_dir: &Path, server_id: &str, secret_json: &str) -> bool {
    let account = keychain_account_name(config_dir, server_id);
    os_keychain_write(&account, secret_json)
}

fn keychain_read_secret(config_dir: &Path, server_id: &str) -> KeychainRead {
    let account = keychain_account_name(config_dir, server_id);
    os_keychain_read(&account)
}

pub(crate) fn keychain_delete_secret(config_dir: &Path, server_id: &str) {
    let account = keychain_account_name(config_dir, server_id);
    os_keychain_delete(&account);
}

fn strip_secrets_into_keychain(config_dir: &Path, srv: &McpServerConfig) -> McpServerConfig {
    let mut redacted = srv.clone();
    let mut bundle = McpSecretBundle {
        origin: if srv.transport == "http" {
            url_origin(&srv.url)
        } else {
            None
        },
        ..Default::default()
    };
    let mut has_any = false;
    let mut has_preserved_sentinels = false;

    for (k, v) in &srv.headers {
        if is_sensitive_header_key(k) && !v.trim().is_empty() {
            if v == KEYCHAIN_SENTINEL {
                has_preserved_sentinels = true;
            } else {
                bundle.headers.insert(k.clone(), v.clone());
                has_any = true;
            }
        }
    }
    for (k, v) in &srv.env {
        if is_sensitive_env_key(k) && !v.trim().is_empty() {
            if v == KEYCHAIN_SENTINEL {
                has_preserved_sentinels = true;
            } else {
                bundle.env.insert(k.clone(), v.clone());
                has_any = true;
            }
        }
    }
    if let Some(ref oa) = srv.oauth {
        if let Some(ref t) = oa.access_token {
            if !t.is_empty() {
                if t == KEYCHAIN_SENTINEL {
                    has_preserved_sentinels = true;
                } else {
                    bundle.access_token = Some(t.clone());
                    has_any = true;
                }
            }
        }
        if let Some(ref t) = oa.refresh_token {
            if !t.is_empty() {
                if t == KEYCHAIN_SENTINEL {
                    has_preserved_sentinels = true;
                } else {
                    bundle.refresh_token = Some(t.clone());
                    has_any = true;
                }
            }
        }
        if let Some(ref t) = oa.client_secret {
            if !t.is_empty() {
                if t == KEYCHAIN_SENTINEL {
                    has_preserved_sentinels = true;
                } else {
                    bundle.client_secret = Some(t.clone());
                    has_any = true;
                }
            }
        }
    }

    // S3 fix: if user removed ALL secrets (and none are intentionally preserved sentinels from a locked keychain),
    // delete the keychain entry so deleted keys/OAuth tokens can NEVER resurrect on next load!
    if !has_any {
        if !has_preserved_sentinels {
            keychain_delete_secret(config_dir, &srv.id);
        }
        return redacted;
    }

    let mut stored_in_keychain = false;
    if let Ok(json_str) = serde_json::to_string(&bundle) {
        if keychain_write_secret(config_dir, &srv.id, &json_str) {
            stored_in_keychain = true;
            for k in bundle.headers.keys() {
                redacted.headers.insert(k.clone(), KEYCHAIN_SENTINEL.to_string());
            }
            for k in bundle.env.keys() {
                redacted.env.insert(k.clone(), KEYCHAIN_SENTINEL.to_string());
            }
            if let Some(ref mut oa) = redacted.oauth {
                if bundle.access_token.is_some() {
                    oa.access_token = Some(KEYCHAIN_SENTINEL.to_string());
                }
                if bundle.refresh_token.is_some() {
                    oa.refresh_token = Some(KEYCHAIN_SENTINEL.to_string());
                }
                if bundle.client_secret.is_some() {
                    oa.client_secret = Some(KEYCHAIN_SENTINEL.to_string());
                }
            }
        }
    }
    if !stored_in_keychain {
        for k in bundle.headers.keys() {
            if let Some(v) = redacted.headers.get(k).cloned() {
                redacted.headers.insert(k.clone(), protect_fallback_secret(&v));
            }
        }
        for k in bundle.env.keys() {
            if let Some(v) = redacted.env.get(k).cloned() {
                redacted.env.insert(k.clone(), protect_fallback_secret(&v));
            }
        }
        if let Some(ref mut oa) = redacted.oauth {
            if let Some(ref t) = oa.access_token {
                oa.access_token = Some(protect_fallback_secret(t));
            }
            if let Some(ref t) = oa.refresh_token {
                oa.refresh_token = Some(protect_fallback_secret(t));
            }
            if let Some(ref t) = oa.client_secret {
                oa.client_secret = Some(protect_fallback_secret(t));
            }
        }
    }
    redacted
}

fn hydrate_secrets_from_keychain(config_dir: &Path, mut srv: McpServerConfig) -> (McpServerConfig, bool) {
    let mut had_plaintext = false;
    for (k, v) in srv.headers.iter_mut() {
        if is_sensitive_header_key(k) && !v.trim().is_empty() && v != KEYCHAIN_SENTINEL {
            *v = unprotect_fallback_secret(v);
            had_plaintext = true;
        }
    }
    for (k, v) in srv.env.iter_mut() {
        if is_sensitive_env_key(k) && !v.trim().is_empty() && v != KEYCHAIN_SENTINEL {
            *v = unprotect_fallback_secret(v);
            had_plaintext = true;
        }
    }
    if let Some(ref mut oa) = srv.oauth {
        for field in [&mut oa.access_token, &mut oa.refresh_token, &mut oa.client_secret] {
            if let Some(ref mut v) = field {
                if !v.is_empty() && v != KEYCHAIN_SENTINEL {
                    *v = unprotect_fallback_secret(v);
                    had_plaintext = true;
                }
            }
        }
    }

    match keychain_read_secret(config_dir, &srv.id) {
        KeychainRead::Found(raw) => {
            if let Ok(bundle) = serde_json::from_str::<McpSecretBundle>(&raw) {
                // S3 fix: verify origin matches when HTTP so a colliding ID can never receive another host's key!
                let origin_ok = if srv.transport == "http" {
                    match (&bundle.origin, url_origin(&srv.url)) {
                        (Some(bo), Some(so)) => bo.eq_ignore_ascii_case(&so),
                        (None, _) => true, // legacy bundle before origin binding
                        _ => false,
                    }
                } else {
                    true
                };
                if origin_ok {
                    // S3 fix: ONLY hydrate fields that explicitly hold KEYCHAIN_SENTINEL (never resurrect deleted headers!)
                    for (k, v) in bundle.headers {
                        if srv.headers.get(&k).map(String::as_str) == Some(KEYCHAIN_SENTINEL) {
                            srv.headers.insert(k, v);
                        }
                    }
                    for (k, v) in bundle.env {
                        if srv.env.get(&k).map(String::as_str) == Some(KEYCHAIN_SENTINEL) {
                            srv.env.insert(k, v);
                        }
                    }
                    if let Some(ref mut oa) = srv.oauth {
                        if oa.access_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                            oa.access_token = bundle.access_token;
                        }
                        if oa.refresh_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                            oa.refresh_token = bundle.refresh_token;
                        }
                        if oa.client_secret.as_deref() == Some(KEYCHAIN_SENTINEL) {
                            oa.client_secret = bundle.client_secret;
                        }
                    }
                }
            }
            // Any sentinel that wasn't in the bundle is stale — clear it.
            srv.headers.retain(|_, v| v != KEYCHAIN_SENTINEL);
            srv.env.retain(|_, v| v != KEYCHAIN_SENTINEL);
            if let Some(ref mut oa) = srv.oauth {
                if oa.access_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.access_token = None;
                }
                if oa.refresh_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.refresh_token = None;
                }
                if oa.client_secret.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.client_secret = None;
                }
            }
        }
        KeychainRead::NotFound => {
            // Entry genuinely absent — drop orphaned sentinels
            srv.headers.retain(|_, v| v != KEYCHAIN_SENTINEL);
            srv.env.retain(|_, v| v != KEYCHAIN_SENTINEL);
            if let Some(ref mut oa) = srv.oauth {
                if oa.access_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.access_token = None;
                }
                if oa.refresh_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.refresh_token = None;
                }
                if oa.client_secret.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    oa.client_secret = None;
                }
            }
        }
        KeychainRead::Unavailable(_) => {
            // S6 fix: temporary keychain outage/lock — PRESERVE sentinels so the next save NEVER wipes user logins!
        }
    }
    (srv, had_plaintext)
}

fn store_path(config_dir: &Path) -> PathBuf {
    config_dir.join("mcp_servers.json")
}

pub fn load_mcp_servers_checked(config_dir: &Path) -> Result<Vec<McpServerConfig>, String> {
    let path = store_path(config_dir);
    if !path.exists() {
        return Ok(Vec::new());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("Cannot read mcp_servers.json: {e}"))?;
    let file = serde_json::from_str::<McpStoreFile>(&text).map_err(|e| {
        // S6 fix: never silently replace a corrupted config file with an empty list!
        let backup = config_dir.join(format!("{}.json", crate::unique_work_stem("mcp_servers.corrupt")));
        let _ = fs::copy(&path, &backup);
        format!("Corrupted mcp_servers.json (backed up to {}): {e}", backup.display())
    })?;
    let mut needs_migration = false;
    let servers: Vec<McpServerConfig> = file
        .servers
        .into_iter()
        .map(|s| {
            let (hydrated, had_plaintext) = hydrate_secrets_from_keychain(config_dir, s.sanitized());
            if had_plaintext {
                needs_migration = true;
            }
            hydrated
        })
        .collect();
    if needs_migration {
        let _ = save_mcp_servers(config_dir, &servers);
    }
    Ok(servers)
}

pub fn load_mcp_servers(config_dir: &Path) -> Vec<McpServerConfig> {
    load_mcp_servers_checked(config_dir).unwrap_or_default()
}

pub fn save_mcp_servers(
    config_dir: &Path,
    servers: &[McpServerConfig],
) -> Result<Vec<McpServerConfig>, String> {
    fs::create_dir_all(config_dir).map_err(|e| format!("Cannot create config dir: {e}"))?;
    let clean: Vec<McpServerConfig> = servers.iter().cloned().map(|s| s.sanitized()).collect();
    let redacted_for_disk: Vec<McpServerConfig> = clean
        .iter()
        .map(|s| strip_secrets_into_keychain(config_dir, s))
        .collect();
    let payload = McpStoreFile {
        schema_version: 1,
        servers: redacted_for_disk,
    };
    let text = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Cannot serialize MCP config: {e}"))?;
    let dest = store_path(config_dir);
    let tmp = config_dir.join(format!("{}.tmp", crate::unique_work_stem("mcp_servers")));
    write_restricted_file(&tmp, text.as_bytes())
        .map_err(|e| format!("Cannot write MCP config: {e}"))?;
    fs::rename(&tmp, &dest).map_err(|e| format!("Cannot commit MCP config: {e}"))?;
    Ok(clean)
}

pub fn upsert_mcp_server(
    config_dir: &Path,
    server: McpServerConfig,
) -> Result<Vec<McpServerConfig>, String> {
    let mut incoming = server.sanitized();
    let mut list = load_mcp_servers_checked(config_dir)?;
    if let Some(existing) = list.iter().find(|s| s.id == incoming.id).cloned() {
        // S5: when UI sends back redacted KEYCHAIN_SENTINEL values on edit, preserve real stored secrets
        // ONLY if the origin didn't change (prevents cross-host secret leakage!)
        let same_origin = existing.transport == incoming.transport
            && (incoming.transport != "http"
                || url_origin(&existing.url)
                    .zip(url_origin(&incoming.url))
                    .map(|(a, b)| a.eq_ignore_ascii_case(&b))
                    .unwrap_or(false));
        if same_origin {
            for (k, v) in incoming.headers.iter_mut() {
                if v == KEYCHAIN_SENTINEL {
                    if let Some(real) = existing.headers.get(k) {
                        *v = real.clone();
                    }
                }
            }
            for (k, v) in incoming.env.iter_mut() {
                if v == KEYCHAIN_SENTINEL {
                    if let Some(real) = existing.env.get(k) {
                        *v = real.clone();
                    }
                }
            }
            if let (Some(ref mut in_oa), Some(ref ex_oa)) = (&mut incoming.oauth, &existing.oauth) {
                if in_oa.access_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    in_oa.access_token = ex_oa.access_token.clone();
                }
                if in_oa.refresh_token.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    in_oa.refresh_token = ex_oa.refresh_token.clone();
                }
                if in_oa.client_secret.as_deref() == Some(KEYCHAIN_SENTINEL) {
                    in_oa.client_secret = ex_oa.client_secret.clone();
                }
            }
        }
    }
    if let Some(slot) = list.iter_mut().find(|s| s.id == incoming.id) {
        *slot = incoming;
    } else {
        list.push(incoming);
    }
    save_mcp_servers(config_dir, &list)
}

pub fn delete_mcp_server(config_dir: &Path, server_id: &str) -> Result<Vec<McpServerConfig>, String> {
    keychain_delete_secret(config_dir, server_id);
    let mut list = load_mcp_servers_checked(config_dir)?;
    list.retain(|s| s.id != server_id);
    save_mcp_servers(config_dir, &list)
}

/// Auto-caps giant 4K/8K canvas uploads before base64 / data-URI encoding so remote cloud
/// MCP endpoints (fal.ai, Replicate, Magnific, Hedra, etc.) never reject oversized JSON bodies.
/// - Preserves full lossless PNG for masks (`is_mask = true`) and small images (`<= 2048px` & `<= 2.5 MB`).
/// - Downscales images > 2048px on the long edge (Lanczos3) and uses JPEG q90 when opaque or
///   optimized PNG when transparency is present.
pub fn encode_bound_image_for_mcp(
    path: &Path,
    is_mask: bool,
    as_data_uri: bool,
) -> Result<String, String> {
    const MAX_EDGE: u32 = 2048;
    const MAX_RAW_BYTES: usize = 2_500_000;

    let raw_bytes = fs::read(path).map_err(|e| format!("Failed to read bound image: {e}"))?;
    let mut mime = "image/png";
    let mut out_bytes = raw_bytes.clone();

    if let Ok(img) = image::load_from_memory(&raw_bytes) {
        let (w, h) = (img.width(), img.height());
        let needs_resize = w > MAX_EDGE || h > MAX_EDGE;
        let needs_compress = !is_mask && raw_bytes.len() > MAX_RAW_BYTES;
        if needs_resize || needs_compress {
            let resized = if needs_resize {
                let filter = if is_mask {
                    image::imageops::FilterType::Triangle
                } else {
                    image::imageops::FilterType::Lanczos3
                };
                img.resize(MAX_EDGE, MAX_EDGE, filter)
            } else {
                img
            };
            let rgba = resized.to_rgba8();
            let has_alpha = is_mask || rgba.pixels().any(|p| p.0[3] < 252);
            let mut buf = Vec::new();
            if has_alpha {
                let mut cursor = std::io::Cursor::new(&mut buf);
                if resized.write_to(&mut cursor, image::ImageFormat::Png).is_ok() && !buf.is_empty() {
                    mime = "image/png";
                    out_bytes = buf;
                }
            } else {
                let rgb = resized.to_rgb8();
                let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90);
                if enc.encode_image(&rgb).is_ok() && !buf.is_empty() {
                    mime = "image/jpeg";
                    out_bytes = buf;
                }
            }
        }
    }

    let b64 = base64_encode(&out_bytes);
    if as_data_uri {
        Ok(format!("data:{mime};base64,{b64}"))
    } else {
        Ok(b64)
    }
}

/// Parses standard Claude Desktop / Cursor / vendor `mcpServers` JSON snippets OR single server objects.
pub fn parse_mcp_servers_json(raw_json: &str) -> Result<Vec<McpServerConfig>, String> {
    let val: Value =
        serde_json::from_str(raw_json.trim()).map_err(|e| format!("Invalid JSON: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "Expected a JSON object containing mcpServers or a server definition".to_string())?;

    let mut out = Vec::new();
    if let Some(map) = obj
        .get("mcpServers")
        .or_else(|| obj.get("servers"))
        .and_then(Value::as_object)
    {
        for (key, entry) in map {
            if let Ok(parsed) = parse_single_mcp_entry(key, entry) {
                out.push(parsed);
            }
        }
    } else if obj.contains_key("command") || obj.contains_key("url") || obj.contains_key("serverUrl") {
        let name = obj
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Custom MCP");
        out.push(parse_single_mcp_entry(name, &val)?);
    } else {
        // Bare map of { "hedra": { ... }, "magnific": { ... } }
        for (key, entry) in obj {
            if entry.is_object() {
                out.push(parse_single_mcp_entry(key, entry)?);
            }
        }
    }

    if out.is_empty() {
        return Err("No valid MCP server entries found in JSON".to_string());
    }
    Ok(out)
}

fn parse_single_mcp_entry(key: &str, entry: &Value) -> Result<McpServerConfig, String> {
    let obj = entry
        .as_object()
        .ok_or_else(|| format!("Entry '{key}' must be a JSON object"))?;

    let mut url = obj
        .get("url")
        .or_else(|| obj.get("serverUrl"))
        .or_else(|| obj.get("endpoint"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut command = obj
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    if url.is_empty() && command.is_empty() {
        return Err(format!(
            "Server '{key}' must specify either 'url' (HTTP MCP) or 'command' (stdio MCP)"
        ));
    }

    let mut args: Vec<String> = obj
        .get("args")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    let env = extract_string_map(obj.get("env"));
    let headers = extract_string_map(obj.get("headers"));

    // Unwrap simple `npx -y mcp-remote https://...` bridges into native HTTP MCP with OAuth 2.1!
    if url.is_empty() && (command == "npx" || command.ends_with("/npx")) {
        let has_mcp_remote = args.iter().any(|a| a == "mcp-remote" || a.starts_with("mcp-remote@"));
        let remote_url = args
            .iter()
            .find(|a| a.starts_with("https://") || a.starts_with("http://"))
            .cloned();
        let has_extra_flags = args.iter().any(|a| a.starts_with("--header") || a.starts_with("--static"));
        if has_mcp_remote && !has_extra_flags {
            if let Some(u) = remote_url {
                url = u;
                command.clear();
                args.clear();
            }
        }
    }

    let transport = if !command.is_empty() { "stdio" } else { "http" }.to_string();

    let lower = format!("{key} {url} {command}").to_ascii_lowercase();
    let provider_hint = detect_provider_hint(&lower);

    let display_name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(|s| s.to_string())
        .unwrap_or_else(|| title_case(key));

    Ok(McpServerConfig {
        id: key.to_string(),
        name: display_name,
        provider_hint,
        transport,
        enabled: true,
        command,
        args,
        env,
        url,
        headers,
        oauth: None,
        timeout_seconds: obj
            .get("timeoutSeconds")
            .and_then(Value::as_u64)
            .unwrap_or(120),
        cached_tools: Vec::new(),
        last_connected_ms: None,
        last_server_info: None,
        last_error: None,
        allow_private_network: obj
            .get("allowPrivateNetwork")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
    .sanitized())
}

pub(crate) fn detect_provider_hint(lower: &str) -> String {
    if lower.contains("magnific") || lower.contains("freepik") {
        "magnific"
    } else if lower.contains("hedra") {
        "hedra"
    } else if lower.contains("higgsfield") {
        "higgsfield"
    } else if lower.contains("scenario") {
        "scenario"
    } else if lower.contains("fal.") || lower.contains("fal-") || lower == "fal" || lower.contains("fal.ai") {
        "fal"
    } else if lower.contains("replicate") {
        "replicate"
    } else if lower.contains("comfy") {
        "comfyui"
    } else {
        "custom"
    }
    .to_string()
}

fn extract_string_map(val: Option<&Value>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if let Some(obj) = val.and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                map.insert(k.clone(), s.to_string());
            } else if !v.is_null() {
                map.insert(k.clone(), v.to_string());
            }
        }
    }
    map
}

pub(crate) fn title_case(s: &str) -> String {
    s.split(|c: char| c == '-' || c == '_' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Connects to an MCP server, performs initialize + tools/list, and returns updated config.
/// Automatically refreshes expired OAuth tokens and detects whether 1-click Browser OAuth or API key auth is needed.
pub fn connect_and_list_tools(
    config_dir: &Path,
    server: McpServerConfig,
) -> McpConnectResult {
    let mut updated = server.sanitized();

    let final_attempt = if updated.transport == "stdio" {
        run_stdio_exchange(&updated, "tools/list", json!({}), None)
            .map_err(HttpExchangeError::Other)
    } else {
        run_http_exchange_with_oauth(config_dir, &mut updated, "tools/list", json!({}), None)
    };

    match final_attempt {
        Ok((server_info, payload)) => {
            let tools = parse_tools_list(&payload);
            updated.cached_tools = tools.clone();
            updated.last_connected_ms = Some(now_ms());
            updated.last_server_info = Some(server_info.clone());
            updated.last_error = None;
            let _ = upsert_mcp_server(config_dir, updated.clone());
            McpConnectResult {
                ok: true,
                server: updated,
                server_info,
                tools,
                error: None,
                auth_required: false,
                oauth_supported: false,
                auth_hint: None,
            }
        }
        Err(HttpExchangeError::Unauthorized {
            status,
            www_authenticate,
            preview,
        }) => {
            let meta = crate::mcp_auth::discover_oauth_metadata_ex(
                &updated.url,
                www_authenticate.as_deref(),
                updated.allow_private_network,
            );
            let oauth_supported = meta.is_ok();
            let friendly = if oauth_supported {
                format!("Sign in with {} in your browser to connect.", updated.name)
            } else if !preview.is_empty() {
                format!("Authentication required (HTTP {status}): {preview}")
            } else {
                format!("Authentication required (HTTP {status}). Enter an API key or sign in.")
            };
            let friendly = sanitize_mcp_error(&friendly);
            updated.last_error = Some(friendly.clone());
            let _ = upsert_mcp_server(config_dir, updated.clone());
            McpConnectResult {
                ok: false,
                server: updated,
                server_info: String::new(),
                tools: Vec::new(),
                error: Some(friendly),
                auth_required: true,
                oauth_supported,
                auth_hint: www_authenticate,
            }
        }
        Err(HttpExchangeError::Other(err)) => {
            let err = sanitize_mcp_error(&err);
            updated.last_error = Some(err.clone());
            let _ = upsert_mcp_server(config_dir, updated.clone());
            McpConnectResult {
                ok: false,
                server: updated,
                server_info: String::new(),
                tools: Vec::new(),
                error: Some(err),
                auth_required: false,
                oauth_supported: false,
                auth_hint: None,
            }
        }
    }
}

fn parse_tools_list(result: &Value) -> Vec<McpToolSpec> {
    let Some(arr) = result.get("tools").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let name = item.get("name")?.as_str()?.to_string();
            let title = item
                .get("title")
                .and_then(Value::as_str)
                .map(|s| s.to_string());
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let input_schema = item
                .get("inputSchema")
                .or_else(|| item.get("input_schema"))
                .cloned()
                .unwrap_or_else(default_input_schema);
            Some(McpToolSpec {
                name,
                title,
                description,
                input_schema,
            })
        })
        .collect()
}

/// Synchronously invokes a fast read/metadata MCP tool (e.g. teams_list, models_list, model_schema_get)
/// without polluting the image Results gallery.
pub fn query_mcp_tool(
    config_dir: &Path,
    mut server: McpServerConfig,
    tool_name: &str,
    arguments: Value,
) -> Result<Value, String> {
    query_mcp_tool_with_server(config_dir, &mut server, tool_name, arguments)
}

fn query_mcp_tool_with_server(
    config_dir: &Path,
    server: &mut McpServerConfig,
    tool_name: &str,
    arguments: Value,
) -> Result<Value, String> {
    let params = json!({"name": tool_name, "arguments": arguments});
    let res = if server.transport == "stdio" {
        run_stdio_exchange(server, "tools/call", params, None).map_err(HttpExchangeError::Other)
    } else {
        run_http_exchange_with_oauth(config_dir, server, "tools/call", params, None)
    };
    let (_, result) = res.map_err(|e| sanitize_mcp_error(&e.into_message()))?;
    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        let msg = extract_plain_text(&result);
        return Err(if msg.is_empty() {
            format!("Tool '{tool_name}' reported an error")
        } else {
            sanitize_mcp_error(&msg)
        });
    }
    let payloads = extract_json_payloads(&result);
    if matches!(tool_name, "upload_asset" | "upload_asset_complete") {
        let fields = upload_fields(&payloads)?;
        if fields != json!({}) { return Ok(fields); }
    }
    if let Some(payload) = payloads.into_iter().find(|v| !v.is_null()) {
        return Ok(payload);
    }
    Ok(json!({ "text": extract_plain_text(&result), "raw": result }))
}

// Providers split one transfer over structuredContent and independent
// JSON text blocks. Flatten only transfer wrappers, never a part's own ID.
fn upload_fields(payloads: &[Value]) -> Result<Value, String> {
    fn merge(fields: &mut Value, key: &str, value: &Value) -> Result<(), String> {
        if fields[key].is_null() || fields[key] == *value {
            fields[key] = value.clone();
        } else if key == "headers" && fields[key].is_object() && value.is_object() {
            for (name, header) in value.as_object().unwrap() {
                merge(&mut fields[key], name, header)?;
            }
        } else {
            return Err(format!("Conflicting upload metadata for {key}"));
        }
        Ok(())
    }
    fn check_failure(value: &Value) -> Result<(), String> {
        if let Some(items) = value.as_array() {
            for item in items { check_failure(item)?; }
        }
        if let Some(map) = value.as_object() {
            if ["status", "state"].iter().any(|key| value[*key].as_str().is_some_and(failed_status)) {
                return Err("Remote asset upload failed".into());
            }
            for child in map.values() { check_failure(child)?; }
        }
        Ok(())
    }
    fn visit(fields: &mut Value, value: &Value, upload: bool) -> Result<(), String> {
        if let Some(items) = value.as_array() {
            for item in items { visit(fields, item, upload)?; }
        }
        if let Some(map) = value.as_object() {
            if ["status", "state"].iter().any(|key| value[*key].as_str().is_some_and(failed_status)) {
                return Err("Remote asset upload failed".into());
            }
            for (name, child) in map {
                if child.is_null() { continue; }
                let key = match name.as_str() {
                    "asset" => {
                        // An asset can report failure or wrap an explicit `upload` transfer,
                        // but its own metadata (id, urls) is never transfer instructions.
                        check_failure(child)?;
                        if let Some(up) = child.get("upload") {
                            visit(fields, up, true)?;
                        }
                        continue;
                    }
                    "upload" | "data" | "result" | "structuredContent" => {
                        visit(fields, child, upload || name == "upload")?;
                        continue;
                    }
                    "id" if upload => "upload_id",
                    "upload_id" | "uploadId" => "upload_id",
                    "parts" | "urls" | "presigned_urls" | "presignedUrls" => "parts",
                    "upload_url" | "uploadUrl" | "presigned_url" | "presignedUrl" => "upload_url",
                    "partSize" | "part_size" => "part_size",
                    "headers" => "headers",
                    "asset_id" | "assetId" => "asset_id",
                    _ => continue,
                };
                merge(fields, key, child)?;
            }
        }
        Ok(())
    }
    let mut fields = json!({});
    for payload in payloads {
        if let Some(id) = find_asset_id_in_json(payload, AssetContext::Upload) {
            merge(&mut fields, "asset_id", &json!(id))?;
        }
        visit(&mut fields, payload, false)?;
    }
    Ok(fields)
}

fn transfer_headers(value: &Value) -> Result<HashMap<String, String>, String> {
    if value.is_null() { return Ok(HashMap::new()); }
    let headers: HashMap<String, String> = serde_json::from_value(value.clone())
        .map_err(|_| "Invalid upload headers")?;
    if headers.iter().any(|(name, value)| name.trim().is_empty() || name.chars().any(char::is_control)
        || value.chars().any(char::is_control) || matches!(name.to_ascii_lowercase().as_str(),
            "host" | "content-length" | "transfer-encoding")) {
        return Err("Invalid upload header".into());
    }
    Ok(headers)
}

/// Transfer credentials are issued by prepare_upload. They are independent of
/// the credentials used to call the MCP server, even on the same origin.
struct PreparedUpload {
    url: String,
    headers: HashMap<String, String>,
    put: bool,
    fields: HashMap<String, String>,
    file_field: String,
}

impl PreparedUpload {
    fn parse(reply: &Value, provider: &str) -> Result<Self, String> {
        // query_mcp_tool already decodes structuredContent and JSON text blocks.
        // Also accept simple key: value text and nested transfer/credential objects.
        let mut text_fields = json!({});
        if let Some(text) = reply["text"].as_str() {
            for line in text.lines() {
                if let Some((key, value)) = line.split_once([':', '=']) {
                    text_fields[key.trim()] = json!(value.trim());
                }
            }
        }
        if let Some(error) = error_detail(&reply["error"]) {
            return Err(format!("prepare_upload failed: {}", sanitize_mcp_error(&error).chars().take(240).collect::<String>()));
        }
        let layers = [&reply["upload"], &reply["data"], &reply["result"], reply, &text_fields];
        let get = |key: &str| {
            layers.iter().find_map(|layer| {
                layer.get(key).filter(|v| !v.is_null()).or_else(|| layer["credential"].get(key))
            })
        };
        let string = |keys: &[&str]| {
            keys.iter().find_map(|k| get(k)?.as_str().map(str::trim).filter(|s| !s.is_empty()))
        };
        let token = string(&["upload_token", "uploadToken", "token", "access_token", "credential", "api_key"]);
        let url = string(&["upload_url", "uploadUrl", "endpoint", "url"])
            .or_else(|| (provider == "hedra" && token.is_some()).then_some("https://api.hedra.com/v3/files"))
            .ok_or("prepare_upload returned no upload URL")?;
        let put = match string(&["method"]).unwrap_or("POST").to_ascii_uppercase().as_str() {
            "POST" => false,
            "PUT" => true,
            _ => return Err("prepare_upload returned an unsupported HTTP method".into()),
        };
        let mut headers = transfer_headers(get("headers").unwrap_or(&Value::Null))?;
        if let Some(token) = token {
            let name = string(&["auth_header", "header"]).unwrap_or("Authorization");
            if !headers.keys().any(|k| k.eq_ignore_ascii_case(name)) {
                let scheme = string(&["scheme", "token_type"]).unwrap_or_else(|| {
                    if name.eq_ignore_ascii_case("authorization") { "Bearer" } else { "" }
                });
                let value = if scheme.is_empty() { token.to_owned() } else { format!("{scheme} {token}") };
                headers.insert(name.into(), value);
            }
        }
        // Never let a credential or presigned header change HTTP framing or routing.
        if headers.iter().any(|(k, v)| k.is_empty() || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            || v.chars().any(char::is_control) || matches!(k.to_ascii_lowercase().as_str(),
                "host" | "transfer-encoding" | "content-length" | "connection"))
        {
            return Err("prepare_upload returned an invalid upload header".into());
        }
        let fields: HashMap<String, String> = match get("fields").or_else(|| get("form_fields")) {
            Some(v) => serde_json::from_value(v.clone()).map_err(|_| "Invalid prepare_upload form fields")?,
            None => HashMap::new(),
        };
        let file_field = string(&["file_field", "field_name"]).unwrap_or("file");
        if fields.keys().map(String::as_str).chain([file_field]).any(|k| {
            k.is_empty() || k.contains(['"', '\\']) || k.chars().any(char::is_control)
        }) {
            return Err("Invalid prepare_upload form name".into());
        }
        Ok(Self { url: url.into(), headers, put, fields, file_field: file_field.into() })
    }

    fn send(&self, server: &McpServerConfig, png: Vec<u8>, cancel: &AtomicBool) -> Result<String, String> {
        // outbound_agent_ex validates the URL and checks all DNS answers at
        // connect time. Redirects and inherited credentials are both disabled.
        let agent = outbound_agent_ex(&self.url,
            (server.transport != "stdio").then_some(server.url.as_str()), server.allow_private_network)
            .map_err(|_| "Upload blocked: unsafe or invalid destination")?
            .timeout(Duration::from_secs(server.timeout_seconds.clamp(10, 600))).build();
        let (request, body) = if self.put {
            (set_request_headers(agent.put(&self.url).set("Content-Type", "image/png"), &self.headers), png)
        } else {
            let mut nonce = [0u8; 16];
            getrandom::getrandom(&mut nonce).map_err(|_| "Cannot prepare upload boundary")?;
            let boundary = format!("NeuralChroma{:032x}", u128::from_le_bytes(nonce));
            let mut body = Vec::with_capacity(png.len() + 1024);
            for (name, value) in &self.fields {
                write!(body, "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").unwrap();
            }
            write!(body, "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"; filename=\"canvas.png\"\r\nContent-Type: image/png\r\n\r\n", self.file_field).unwrap();
            body.extend_from_slice(&png);
            write!(body, "\r\n--{boundary}--\r\n").unwrap();
            let request = set_request_headers(agent.post(&self.url), &self.headers)
                .set("Content-Type", &format!("multipart/form-data; boundary={boundary}"));
            (request, body)
        };
        if cancel.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
        let response = match request.send_bytes(&body) {
            Ok(r) if (200..300).contains(&r.status()) => r,
            Ok(r) | Err(ureq::Error::Status(_, r)) => return Err(format!("Image upload failed (HTTP {})", r.status())),
            // Transport errors may contain a presigned URL. Report only the kind.
            Err(ureq::Error::Transport(e)) => return Err(format!("Image upload failed ({:?})", e.kind())),
        };
        if cancel.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
        let text = read_ureq_response_string(response, 1024 * 1024)?;
        let result: Value = serde_json::from_str(&text).map_err(|_| "Image upload returned invalid JSON")?;
        let url = [&result, &result["data"], &result["result"]].into_iter().find_map(|item| {
            ["/url", "/file_url", "/file/url", "/download_url", "/public_url"].into_iter()
                .filter_map(|path| item.pointer(path)?.as_str())
                .find(|url| validate_http_url(url, true).is_ok())
        });
        url.map(str::to_owned).ok_or_else(|| "Image upload returned no temporary file URL".into())
    }
}

fn upload_prepared_mcp_file(
    config_dir: &Path, server: &mut McpServerConfig, path: &Path, cancel: &AtomicBool,
) -> Result<String, String> {
    if cancel.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
    let png = fs::read(path).map_err(|e| format!("Cannot read PNG for upload: {e}"))?;
    if !png.starts_with(PNG_MAGIC) { return Err("Prepared upload requires a PNG image".into()); }
    if cancel.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
    let reply = query_mcp_tool_with_server(config_dir, server, "prepare_upload", json!({}))
        .map_err(|e| format!("prepare_upload failed: {}", e.chars().take(240).collect::<String>()))?;
    if cancel.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
    PreparedUpload::parse(&reply, &server.provider_hint)?.send(server, png, cancel)
}

struct UploadPart<'a> {
    number: u64,
    url: &'a str,
    headers: HashMap<String, String>,
    bytes: &'a [u8],
}

// Validate the entire transfer before sending any bytes. Presigned URLs
// belong to part numbers, regardless of the provider's array order.
fn plan_multipart_transfers<'a>(
    resp: &'a Value, bytes: &'a [u8], inline: bool,
) -> Result<Vec<UploadPart<'a>>, String> {
    let parts = match (resp.get("parts"), resp.get("upload_url")) {
        (Some(Value::Array(parts)), None) => parts.as_slice(),
        (None, Some(url)) => std::slice::from_ref(url),
        _ => return Err("Missing or ambiguous presigned upload parts".into()),
    };
    // Only inline requests have already sent the file bytes. An explicit
    // empty list in that case can be an acknowledgement awaiting completion.
    if parts.is_empty() && !inline { return Err("Missing presigned upload parts".into()); }
    let part_size = match resp.get("part_size") {
        Some(value) => value.as_u64().and_then(|n| usize::try_from(n).ok()).filter(|n| *n > 0)
            .ok_or("Invalid upload part size")?,
        None => bytes.len().div_ceil(parts.len().max(1)).max(1),
    };
    if !parts.is_empty() && bytes.len().div_ceil(part_size) != parts.len() {
        return Err("Upload parts do not cover the file".into());
    }
    let common_headers = transfer_headers(&resp["headers"])?;
    let mut transfers = Vec::new();
    for (idx, part_entry) in parts.iter().enumerate() {
        let put_url = part_entry
            .as_str()
            .or_else(|| part_entry.get("upload_url").and_then(Value::as_str))
            .or_else(|| part_entry.get("uploadUrl").and_then(Value::as_str))
            .or_else(|| part_entry.get("url").and_then(Value::as_str))
            .or_else(|| part_entry.get("presignedUrl").and_then(Value::as_str))
            .or_else(|| part_entry.get("presigned_url").and_then(Value::as_str))
            .or_else(|| part_entry.get("signed_url").and_then(Value::as_str))
            .or_else(|| part_entry.get("signedUrl").and_then(Value::as_str))
            .filter(|url| !url.trim().is_empty())
            .ok_or_else(|| format!("Missing presigned URL for upload part {}", idx + 1))?;
        let part_num = match (part_entry.get("partNumber"), part_entry.get("part_number")) {
            (None, None) => (idx + 1) as u64,
            (Some(a), Some(b)) if a != b => return Err("Conflicting upload part numbers".into()),
            (Some(n), _) | (_, Some(n)) => n.as_u64()
                .filter(|&n| n > 0 && n <= parts.len() as u64)
                .ok_or("Invalid upload part number")?,
        };
        let zero_idx = (part_num - 1) as usize;
        let start = zero_idx.checked_mul(part_size).ok_or("Upload part offset overflow")?;
        if start >= bytes.len() { return Err("Upload part starts beyond the file".into()); }
        let end = start.saturating_add(part_size).min(bytes.len());
        let mut headers = common_headers.clone();
        headers.extend(transfer_headers(&part_entry["headers"])?);
        transfers.push(UploadPart { number: part_num, url: put_url, headers, bytes: &bytes[start..end] });
    }
    transfers.sort_unstable_by_key(|part| part.number);
    if transfers.iter().enumerate().any(|(idx, part)| part.number != (idx + 1) as u64) {
        return Err("Duplicate or missing upload part number".into());
    }
    Ok(transfers)
}

/// Uploads a local PNG image to Scenario via `upload_asset` (presigned multipart or inline base64)
/// and returns its `asset_xxx` ID for use in `model_run` / `workflow_run`.
pub fn upload_scenario_asset(
    config_dir: &Path,
    server: &mut McpServerConfig,
    file_path: &Path,
    team_id: Option<&str>,
    project_id: Option<&str>,
    cancel_flag: &AtomicBool,
) -> Result<String, String> {
    let origin = (server.transport != "stdio").then(|| server.url.clone());
    let allow_private = server.allow_private_network;
    upload_scenario_asset_with_put(config_dir, server, file_path, team_id, project_id, cancel_flag, |part| {
        let UploadPart { number: part_num, url: put_url, headers, bytes: chunk } = part;
        let agent = outbound_agent_ex(put_url, origin.as_deref(), allow_private)?
            .timeout(Duration::from_secs(120))
            .build();
        let request = agent.put(put_url).set("Content-Type", "application/octet-stream");
        let resp = set_request_headers(request, &headers).send_bytes(chunk);
        match resp {
            Ok(r) if (200..300).contains(&r.status()) => {}
            Ok(r) => {
                return Err(format!(
                    "Uploading canvas part {part_num} failed with HTTP {}",
                    r.status()
                ));
            }
            Err(ureq::Error::Status(code, r)) => {
                let preview = read_ureq_response_string(r, 1024 * 1024).unwrap_or_default();
                return Err(format!(
                    "Uploading canvas part {part_num} failed (HTTP {code}): {}",
                    preview.chars().take(200).collect::<String>()
                ));
            }
            Err(ureq::Error::Transport(e)) => {
                return Err(format!("Uploading canvas part {part_num} failed: {e}"));
            }
        }
        Ok(())
    })
}

fn upload_scenario_asset_with_put(
    config_dir: &Path,
    server: &mut McpServerConfig,
    file_path: &Path,
    team_id: Option<&str>,
    project_id: Option<&str>,
    cancel_flag: &AtomicBool,
    mut put: impl FnMut(UploadPart<'_>) -> Result<(), String>,
) -> Result<String, String> {
    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Upload canceled by user".to_string());
    }
    let bytes = fs::read(file_path).map_err(|e| format!("Cannot read image to upload: {e}"))?;
    let file_name = file_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("canvas.png")
        .to_string();

    let mut args = serde_json::Map::new();
    args.insert("file_name".to_string(), json!(file_name));
    args.insert("content_type".to_string(), json!("image/png"));
    args.insert("kind".to_string(), json!("image"));
    args.insert("response_format".to_string(), json!("json"));
    if let Some(tid) = team_id.filter(|s| !s.trim().is_empty()) {
        args.insert("team_id".to_string(), json!(tid));
    }
    if let Some(pid) = project_id.filter(|s| !s.trim().is_empty()) {
        args.insert("project_id".to_string(), json!(pid));
    }

    // Prefer multipart presigned upload for files >= 80 KB (inline base64 for tiny images)
    let inline = bytes.len() < 80 * 1024;
    if inline {
        args.insert("data".to_string(), json!(base64_encode(&bytes)));
    } else {
        args.insert("file_size".to_string(), json!(bytes.len()));
    }

    let resp = query_mcp_tool_with_server(config_dir, server, "upload_asset", Value::Object(args))?;
    let preallocated_asset_id = resp["asset_id"].as_str()
        .filter(|id| !id.trim().is_empty()).map(str::to_owned);
    let upload_id = resp["upload_id"].as_str().filter(|id| !id.trim().is_empty());
    let has_parts = resp["parts"].as_array().is_some_and(|parts| !parts.is_empty());
    let has_upload_url = resp["upload_url"].as_str().is_some_and(|url| !url.trim().is_empty());
    let transfer = upload_id.is_some() || has_parts || has_upload_url;
    if inline && !transfer {
        return preallocated_asset_id.ok_or_else(|| "upload_asset returned neither asset_id nor upload_id".into());
    }

    // Complete multipart presigned PUT upload
    let upload_id = upload_id.ok_or("Missing upload_id for presigned transfer")?;
    let transfers = plan_multipart_transfers(&resp, &bytes, inline)?;
    for part in &transfers {
        validate_outbound_fetch_url_ex(part.url, (server.transport != "stdio").then_some(server.url.as_str()),
            server.allow_private_network)?;
    }
    for part in transfers {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Upload canceled by user".to_string());
        }
        put(part)?;
    }

    if cancel_flag.load(Ordering::SeqCst) { return Err("Upload canceled by user".into()); }
    let mut comp_args = serde_json::Map::new();
    comp_args.insert("upload_id".to_string(), json!(upload_id));
    comp_args.insert("response_format".to_string(), json!("json"));
    if let Some(tid) = team_id.filter(|s| !s.trim().is_empty()) {
        comp_args.insert("team_id".to_string(), json!(tid));
    }
    if let Some(pid) = project_id.filter(|s| !s.trim().is_empty()) {
        comp_args.insert("project_id".to_string(), json!(pid));
    }

    let done = query_mcp_tool_with_server(
        config_dir,
        server,
        "upload_asset_complete",
        Value::Object(comp_args),
    )?;
    done["asset_id"].as_str().filter(|id| !id.trim().is_empty()).map(str::to_owned)
        .or(preallocated_asset_id).ok_or_else(|| {
            format!("upload_asset_complete returned no asset_id: {}",
                done.to_string().chars().take(260).collect::<String>())
        })
}

/// Validates an HTTP/HTTPS URL strictly (rejecting file://, ftp://, control chars, newlines, and
/// optionally non-loopback plain http://).
pub(crate) fn validate_http_url(url: &str, allow_plain_http: bool) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Empty URL".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL contains illegal control characters".to_string());
    }
    let is_https = trimmed.starts_with("https://");
    let is_http = trimmed.starts_with("http://");
    if !is_https && !is_http {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    let after = if is_https { &trimmed[8..] } else { &trimmed[7..] };
    let authority = after.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("Malformed URL authority".to_string());
    }
    if is_http && !allow_plain_http && !is_loopback_authority(authority) {
        return Err(format!("HTTPS is required for non-loopback URL: {trimmed}"));
    }
    Ok(())
}

pub(crate) fn is_loopback_authority(authority: &str) -> bool {
    let lower = authority.to_ascii_lowercase();
    let host = if let Some(rest) = lower.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        lower.split(':').next().unwrap_or("")
    };
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

pub(crate) fn is_loopback_url(url: &str) -> bool {
    let trimmed = url.trim();
    let after = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or("");
    let authority = after.split(['/', '?', '#']).next().unwrap_or("");
    is_loopback_authority(authority)
}

fn is_private_lan(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => v4.is_private() || matches!(v4.octets(), [100, 64..=127, _, _]),
        IpAddr::V6(v6) => v6.segments()[0] & 0xfe00 == 0xfc00,
    }
}

pub(crate) fn is_blocked_ssrf_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    let ip = ip.to_canonical();
    if ip.is_loopback() {
        return !allow_loopback;
    }
    if ip.is_unspecified() || ip.is_multicast() || is_private_lan(ip) {
        return true;
    }
    match ip {
        IpAddr::V4(v4) => v4.is_link_local() || matches!(v4.octets()[0], 0 | 224..=255),
        IpAddr::V6(v6) => {
            let seg = v6.segments();
            // Deny transition addresses outright, including any embedded metadata
            // or loopback targets. IPv4-mapped addresses were canonicalized above.
            seg[0] & 0xffc0 == 0xfe80
                || seg[..6] == [0x64, 0xff9b, 0, 0, 0, 0] // NAT64 well-known
                || seg[..3] == [0x64, 0xff9b, 1]          // NAT64 local use
                || seg[0] == 0x2002                        // 6to4
                || seg[..6] == [0; 6]                      // IPv4-compatible
        }
    }
}

fn normalized_authority(url: &tauri::Url) -> Result<String, String> {
    let host = url.host_str().ok_or("Missing outbound host")?;
    let port = url.port_or_known_default().ok_or("Missing outbound port")?;
    Ok(format!("{}:{port}", host.to_ascii_lowercase()))
}

#[derive(Default)]
pub(crate) struct McpResolver {
    allowed_server_authority: Option<String>,
    require_lan: bool,
}

impl McpResolver {
    fn check_ip(&self, netloc: &str, ip: IpAddr) -> io::Result<()> {
        let configured = self.allowed_server_authority.as_deref()
            .is_some_and(|a| a.eq_ignore_ascii_case(netloc));
        let ip = ip.to_canonical();
        let lan = is_private_lan(ip);
        if (is_blocked_ssrf_ip(ip, configured) && !(configured && lan))
            || (self.require_lan && !(configured && (lan || ip.is_loopback())))
            || (is_loopback_authority(netloc) && !ip.is_loopback())
        {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied,
                format!("Blocked SSRF destination {netloc} at {ip}")));
        }
        Ok(())
    }

    fn checked_addrs(&self, netloc: &str, addrs: Vec<SocketAddr>) -> io::Result<Vec<SocketAddr>> {
        if addrs.is_empty() {
            return Err(io::Error::new(io::ErrorKind::NotFound, "No destination addresses"));
        }
        for addr in &addrs {
            self.check_ip(netloc, addr.ip())?;
        }
        Ok(addrs)
    }
}

impl ureq::Resolver for McpResolver {
    fn resolve(&self, netloc: &str) -> io::Result<Vec<SocketAddr>> {
        self.checked_addrs(netloc, netloc.to_socket_addrs()?.collect())
    }
}

fn is_local_host(host: &str) -> bool {
    let host = host.trim_end_matches('.');
    host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok()
        || !host.contains('.')
        || [".local", ".lan", ".internal", ".home.arpa", ".ts.net", ".localdomain"]
            .iter().any(|suffix| host.ends_with(suffix))
}

fn same_origin(url: &tauri::Url, server: &str) -> bool {
    tauri::Url::parse(server.trim()).is_ok_and(|s| s.origin() == url.origin())
}

fn same_host_for_private_network(url: &tauri::Url, server: &str) -> bool {
    let Ok(s) = tauri::Url::parse(server.trim()) else {
        return false;
    };
    let (Some(uh), Some(sh)) = (url.host_str(), s.host_str()) else {
        return false;
    };
    if !uh.eq_ignore_ascii_case(sh) {
        return false;
    }
    // Never permit downgrading an HTTPS-configured private server to cleartext HTTP.
    if s.scheme() == "https" {
        url.scheme() == "https"
    } else {
        matches!(url.scheme(), "http" | "https")
    }
}

/// Check every address at connect time. Configuring a public HTTPS name
/// does not authorize that name to resolve to internal services unless
/// `allow_private_network` is explicitly enabled on that server.
pub(crate) fn validate_outbound_fetch_url(
    url: &str, server: Option<&str>,
) -> Result<(tauri::Url, McpResolver), String> {
    validate_outbound_fetch_url_ex(url, server, false)
}

pub(crate) fn validate_outbound_fetch_url_ex(
    url: &str, server: Option<&str>, allow_private_network: bool,
) -> Result<(tauri::Url, McpResolver), String> {
    validate_http_url(url, true)?;
    let parsed = tauri::Url::parse(url).map_err(|e| format!("Invalid outbound URL: {e}"))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Outbound URL must not contain credentials".into());
    }
    let host = parsed.host_str().ok_or("Missing outbound host")?;
    let authority = normalized_authority(&parsed)?;
    let configured = server.is_some_and(|s| {
        same_origin(&parsed, s) || (allow_private_network && same_host_for_private_network(&parsed, s))
    });
    let require_lan = parsed.scheme() == "http";
    if !configured && (require_lan || host == "localhost") {
        return Err("Only the configured local service may use HTTP or localhost".into());
    }
    let resolver = McpResolver {
        allowed_server_authority: (configured && (require_lan || is_local_host(host) || allow_private_network))
            .then(|| authority.clone()),
        require_lan,
    };
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        resolver.check_ip(&authority, ip).map_err(|e| e.to_string())?;
    }
    Ok((parsed, resolver))
}

#[cfg(test)]
fn outbound_agent(url: &str, server: Option<&str>) -> Result<ureq::AgentBuilder, String> {
    outbound_agent_ex(url, server, false)
}

fn outbound_agent_ex(
    url: &str,
    server: Option<&str>,
    allow_private_network: bool,
) -> Result<ureq::AgentBuilder, String> {
    let (_, resolver) = validate_outbound_fetch_url_ex(url, server, allow_private_network)?;
    Ok(ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .resolver(resolver)
        .redirects(0))
}

/// Both privileges are monotonic. An explicitly local image service can
/// receive a connection without ever receiving the MCP server's headers.
struct OutboundChain<'a> {
    target: tauri::Url,
    configured: Option<&'a str>,
    send_headers: bool,
    allow_private_network: bool,
    hops: u8,
}

impl<'a> OutboundChain<'a> {
    #[cfg(test)]
    fn new(url: &str, server: Option<&'a str>) -> Result<Self, String> {
        Self::new_ex(url, server, false)
    }

    fn new_ex(url: &str, server: Option<&'a str>, allow_private_network: bool) -> Result<Self, String> {
        validate_http_url(url, true)?;
        let target = tauri::Url::parse(url).map_err(|e| format!("Invalid outbound URL: {e}"))?;
        let configured = server.filter(|s| {
            same_origin(&target, s) || (allow_private_network && same_host_for_private_network(&target, s))
        });
        let send_headers = server.is_some_and(|s| same_origin(&target, s));
        Ok(Self {
            target,
            configured,
            send_headers,
            allow_private_network,
            hops: 0,
        })
    }

    fn image(url: &'a str, server: &'a McpServerConfig) -> Result<Self, String> {
        let stdio = server.transport == "stdio";
        let mut chain = Self::new_ex(
            url,
            (!stdio).then_some(server.url.as_str()),
            server.allow_private_network,
        )?;
        if (stdio || is_loopback_url(&server.url)) && is_loopback_url(chain.target.as_str()) {
            chain.configured = Some(url);
        }
        Ok(chain)
    }

    fn agent(&self) -> Result<ureq::AgentBuilder, String> {
        outbound_agent_ex(self.target.as_str(), self.configured, self.allow_private_network)
    }

    fn redirect(&mut self, location: &str, allow_cross_origin: bool) -> Result<(), String> {
        if self.hops >= 5 {
            return Err("Too many HTTP redirects".into());
        }
        let next = self.target.join(location.trim()).map_err(|e| format!("Invalid redirect URL: {e}"))?;
        if next.origin() != self.target.origin() {
            if !allow_cross_origin {
                return Err("Blocked cross-origin HTTP redirect".into());
            }
            self.configured = None;
            self.send_headers = false;
            self.allow_private_network = false;
        }
        self.target = next;
        self.hops += 1;
        Ok(())
    }
}

// The browser opens the authorization page itself, outside the HTTP agent.
#[cfg(test)]
pub(crate) fn validate_browser_destination(url: &str, server: &str) -> Result<(), String> {
    validate_browser_destination_ex(url, server, false)
}

pub(crate) fn validate_browser_destination_ex(
    url: &str,
    server: &str,
    allow_private_network: bool,
) -> Result<(), String> {
    use ureq::Resolver;
    let (parsed, resolver) = validate_outbound_fetch_url_ex(url, Some(server), allow_private_network)?;
    resolver.resolve(&normalized_authority(&parsed)?).map(|_| ()).map_err(|e| e.to_string())
}

/// Converts a white-on-black selection mask PNG (white = edit, black = preserve)
/// into an RGBA transparency mask PNG (alpha = 0 where white / edited, alpha = 255 where black / preserved)
/// required by OpenAI GPT Image 2 and similar alpha-mask inpainting models.
pub fn convert_white_mask_to_alpha_png(src_mask: &Path, dst_alpha_mask: &Path) -> Result<(), String> {
    let img = image::open(src_mask)
        .map_err(|e| format!("Failed decoding selection mask PNG: {e}"))?
        .to_rgba8();
    let (w, h) = img.dimensions();
    let mut out_rgba = vec![0u8; (w as usize) * (h as usize) * 4];
    for (idx, px) in img.pixels().enumerate() {
        let lum = ((px[0] as u16 + px[1] as u16 + px[2] as u16) / 3) as u8;
        let alpha = 255u8.saturating_sub(lum);
        let o = idx * 4;
        out_rgba[o] = 0;
        out_rgba[o + 1] = 0;
        out_rgba[o + 2] = 0;
        out_rgba[o + 3] = alpha;
    }
    crate::formats::write_rgba_png(dst_alpha_mask, w, h, &out_rgba)
}

// MCP responses may wrap JSON in structuredContent or return it directly.
// Never scan unparsed text/image content blocks as ordinary output fields.
fn structured_output(result: &Value) -> Option<&Value> {
    result.get("structuredContent").or_else(|| result.get("content").is_none().then_some(result))
}

fn pending_status(status: &str) -> bool {
    matches!(status.trim().to_ascii_lowercase().as_str(),
        "queued" | "pending" | "starting" | "processing" | "running" |
        "in_progress" | "in-progress" | "in_queue" | "in-queue" |
        "waiting" | "enqueued" | "submitted" | "created")
}

fn is_soft_submit_status(status: &str) -> bool {
    matches!(status.trim().to_ascii_lowercase().as_str(), "created" | "submitted")
}

#[derive(Default)]
struct JsonDepth {
    stack: Vec<u8>,
    in_string: bool,
    escape: bool,
    seen_open: bool,
    last_sig: u8,
}

impl JsonDepth {
    fn feed(&mut self, s: &str) -> bool {
        for b in s.bytes() {
            if self.in_string {
                if self.escape {
                    self.escape = false;
                } else if b == b'\\' {
                    self.escape = true;
                } else if b == b'"' {
                    self.in_string = false;
                    self.last_sig = b'"';
                }
                continue;
            }
            match b {
                b' ' | b'\t' | b'\r' | b'\n' => {}
                b'"' => self.in_string = true,
                b'{' | b'[' => {
                    self.stack.push(b);
                    self.seen_open = true;
                    self.last_sig = b;
                }
                b'}' => {
                    if self.stack.pop() != Some(b'{') { return false; }
                    self.last_sig = b;
                }
                b']' => {
                    if self.stack.pop() != Some(b'[') { return false; }
                    self.last_sig = b;
                }
                _ => self.last_sig = b,
            }
        }
        true
    }

    fn balanced(&self) -> bool {
        self.seen_open && self.stack.is_empty() && !self.in_string
    }

    fn open(&self) -> bool {
        self.seen_open && (!self.stack.is_empty() || self.in_string)
    }

    fn can_continue_in_string(&self, raw: &str) -> bool {
        // Synthesize a bounded valid JSON prefix matching the current container
        // stack and last significant token, then validate `prefix + raw` with
        // `serde_json` in O(raw.len() + depth) time and zero AST allocation.
        if !self.in_string { return false; }
        let depth = if self.stack.len() > 64 {
            &self.stack[self.stack.len() - 64..]
        } else {
            &self.stack[..]
        };
        let mut probe = String::with_capacity(depth.len() * 6 + raw.len() + 12);
        if let Some((&last, parents)) = depth.split_last() {
            for &container in parents {
                if container == b'{' {
                    probe.push_str("{\"k\":");
                } else {
                    probe.push('[');
                }
            }
            match last {
                b'{' if matches!(self.last_sig, b'{' | b',') => probe.push_str("{\"a"),
                b'{' if self.last_sig == b':' => probe.push_str("{\"k\":\"a"),
                b'[' if matches!(self.last_sig, b'[' | b',') => probe.push_str("[\"a"),
                _ => return false,
            }
        } else {
            probe.push_str("\"a");
        }
        if self.escape { probe.push('\\'); }
        probe.push_str(raw);
        match serde_json::from_str::<serde::de::IgnoredAny>(&probe) {
            Ok(_) => true,
            Err(err) => err.is_eof(),
        }
    }

    fn can_accept_standalone(&self, val: &Value, raw: &str, next_text_starts_colon: bool) -> bool {
        // Inside an open string literal, accept a standalone JSON block if and
        // only if appending its exact text remains a valid JSON prefix (keeping
        // `[1]`, `{}` and `":"` intact while isolating `"ok"` and `{"job_id":"X",...}`).
        if self.in_string { return self.can_continue_in_string(raw); }
        match self.stack.last().copied() {
            Some(b'{') => self.last_sig == b':'
                || (val.is_string() && matches!(self.last_sig, b'{' | b',') && next_text_starts_colon),
            Some(b'[') => matches!(self.last_sig, b'[' | b','),
            _ => false,
        }
    }
}

enum ContentTextSlot {
    NotText,
    Json(Value, bool),
    Prose,
    Incomplete,
    ConsumedFragment(usize),
}

fn submitted_marker(item: &Value, submitted_ids: &HashSet<String>) -> Option<(String, Value)> {
    ["id", "asset_id", "assetId", "image_asset_id", "imageAssetId"].into_iter().find_map(|key| {
        item.get(key)
            .filter(|v| v.as_str().is_some_and(|id| submitted_ids.contains(id)))
            .map(|v| (key.to_owned(), v.clone()))
    })
}

// Reconstruct split JSON fragments in O(N) time using structural depth tracking,
// preserving interleaved standalone JSON blocks (e.g. `{}`) and placing each
// reconstructed JSON value at its opening fragment position while propagating
// submitted-input markers across all consumed fragments.
fn parse_content_text_slots(blocks: &[Value], submitted_ids: &HashSet<String>) -> Vec<ContentTextSlot> {
    let mut slots: Vec<ContentTextSlot> = blocks.iter().map(|b| {
        if b.get("type").and_then(Value::as_str) == Some("text") {
            ContentTextSlot::Prose
        } else {
            ContentTextSlot::NotText
        }
    }).collect();
    let mut partial = String::new();
    let mut pdepth = JsonDepth::default();
    let mut frag_indices: Vec<usize> = Vec::new();
    for (idx, item) in blocks.iter().enumerate() {
        if item.get("type").and_then(Value::as_str) != Some("text") { continue; }
        let Some(text) = item.get("text").and_then(Value::as_str) else { continue };
        let trimmed = text.trim();
        let mut blk_depth = JsonDepth::default();
        let blk_ok = blk_depth.feed(text);
        let mut standalone = if blk_ok && (blk_depth.balanced()
            || (!blk_depth.open() && (trimmed.starts_with('"')
                || matches!(trimmed, "null" | "true" | "false"))))
        {
            serde_json::from_str::<Value>(trimmed).ok()
        } else {
            None
        };
        if !partial.is_empty() {
            // An interleaved complete JSON block (such as `{}` after a comma in an
            // open object, or a stray quoted scalar not followed by `:`) stands on
            // its own without aborting the surrounding split; fragments while inside
            // an open string (e.g. `":"`) or quoted property names before `:` stay
            // in the split.
            if let Some(val) = standalone.take() {
                let next_colon = !pdepth.in_string && val.is_string()
                    && blocks[(idx + 1)..].iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .find(|t| !t.trim().is_empty())
                        .is_some_and(|t| t.trim_start().starts_with(':'));
                if !pdepth.can_accept_standalone(&val, text, next_colon) {
                    slots[idx] = ContentTextSlot::Json(val, submitted_object(item, submitted_ids));
                    continue;
                }
            }
            // A syntactically nested value cannot safely stand alone if the outer
            // document is truncated. Its owner or input marker may be in another slot.
            slots[idx] = ContentTextSlot::Incomplete;
            if pdepth.feed(text) {
                partial.push_str(text);
                frag_indices.push(idx);
                if pdepth.balanced() {
                    if let Ok(val) = serde_json::from_str::<Value>(&partial) {
                        let start = frag_indices[0];
                        let any_submitted = frag_indices.iter()
                            .any(|&k| submitted_object(&blocks[k], submitted_ids));
                        slots[start] = ContentTextSlot::Json(val, any_submitted);
                        for &k in &frag_indices[1..] {
                            slots[k] = ContentTextSlot::ConsumedFragment(start);
                        }
                    }
                    partial.clear();
                    pdepth = JsonDepth::default();
                    frag_indices.clear();
                }
                continue;
            }
            partial.clear();
            pdepth = JsonDepth::default();
            frag_indices.clear();
        }
        if let Some(val) = standalone {
            slots[idx] = ContentTextSlot::Json(val, submitted_object(item, submitted_ids));
        } else if blk_ok && blk_depth.open() && trimmed.starts_with(['{', '[']) {
            slots[idx] = ContentTextSlot::Incomplete;
            partial.push_str(text);
            pdepth = blk_depth;
            frag_indices.push(idx);
        } else if trimmed.strip_prefix('{').is_some_and(|rest| rest.trim_start().starts_with('"')) {
            // Malformed object text must not expose its image fields as prose.
            slots[idx] = ContentTextSlot::Incomplete;
        }
    }
    slots
}

// Providers mix prose, individual JSON blocks and split JSON responses.
fn extract_json_payloads(reply: &Value) -> Vec<Value> {
    let mut payloads: Vec<Value> = structured_output(reply).cloned().into_iter().collect();
    if let Some(blocks) = reply["content"].as_array() {
        for slot in parse_content_text_slots(blocks, &HashSet::new()) {
            if let ContentTextSlot::Json(val, _) = slot {
                payloads.push(val);
            }
        }
    }
    payloads
}

fn json_id_value(value: &Value) -> Option<Cow<'_, str>> {
    if let Some(s) = value.as_str() {
        (!s.trim().is_empty()).then_some(Cow::Borrowed(s))
    } else if let Some(n) = value.as_u64() {
        Some(Cow::Owned(n.to_string()))
    } else if let Some(n) = value.as_i64() {
        Some(Cow::Owned(n.to_string()))
    } else {
        None
    }
}

fn explicit_job_id(value: &Value) -> Option<Cow<'_, str>> {
    [
        "job_id", "jobId",
        "prediction_id", "predictionId",
        "task_id", "taskId",
        "generation_id", "generationId",
        "inference_id", "inferenceId",
        "render_id", "renderId",
        "run_id", "runId",
    ]
    .into_iter()
    .find_map(|key| json_id_value(&value[key]))
}

fn is_explicit_job_type(value: &Value) -> bool {
    ["type", "kind", "object"].into_iter().any(|k| {
        value[k].as_str().is_some_and(|t| {
            matches!(
                t.trim().to_ascii_lowercase().as_str(),
                "job" | "task" | "prediction" | "run" | "generation" | "render" | "workflow_run" | "async_job"
            )
        })
    })
}

fn is_non_job_type(value: &Value) -> bool {
    ["type", "kind", "object"].into_iter().any(|k| {
        value[k].as_str().is_some_and(|t| {
            matches!(
                t.trim().to_ascii_lowercase().as_str(),
                "model" | "user" | "account" | "organization" | "team" | "project"
                    | "style" | "lora" | "checkpoint" | "provider" | "server"
            )
        })
    })
}

fn is_non_job_readiness_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "ready" | "active" | "available" | "enabled" | "ok" | "online" | "loaded" | "healthy" | "valid" | "published"
    )
}

fn job_owner(value: &Value, job_object: bool) -> Option<Cow<'_, str>> {
    explicit_job_id(value).or_else(|| {
        if let Some(id) = json_id_value(&value["id"]) {
            if is_explicit_job_type(value) { return Some(id); }
            if id.starts_with("asset_") { return None; }
            if job_object { return Some(id); }
            if is_non_job_type(value) { return None; }
            let has_job_status = ["status", "state"].iter().any(|k| {
                value[*k].as_str().is_some_and(|s| !s.trim().is_empty() && !is_non_job_readiness_status(s))
            });
            if has_job_status { return Some(id); }
        }
        // Queue providers (e.g. fal.ai) identify jobs with `request_id` alongside
        // an explicit lifecycle status (`{"status": "IN_QUEUE", "request_id": "..."}`).
        // Restrict to leaf lifecycle objects so trace `request_id` wrappers are unaffected.
        if !is_non_job_type(value)
            && lifecycle_status(value).is_some()
            && !value.as_object().is_some_and(|obj| obj.keys().any(|k| is_job_container(k)))
        {
            if let Some(id) = ["request_id", "requestId"].into_iter().find_map(|k| json_id_value(&value[k])) {
                return Some(id);
            }
        }
        None
    })
}

fn is_job_container(key: &str) -> bool {
    matches!(key, "job" | "jobs" | "generation" | "generations")
}

fn nested_job_owner(value: &Value) -> Option<Cow<'_, str>> {
    if value.get("jobs").is_some() || value.get("generations").is_some() { return None; }
    ["job", "generation"].into_iter().find_map(|key| job_owner(value.get(key)?, true))
}

#[derive(Default)]
struct PollOwners {
    requested: bool,
    foreign: bool,
    foreign_uncontained: bool,
}

// Record ownership while scoping, before foreign evidence disappears.
#[cfg(test)]
fn scope_polled_jobs(value: &mut Value, jid: &str) -> PollOwners {
    scope_polled_jobs_with_submitted(value, jid, &HashSet::new())
}

fn is_non_job_metadata_key(name: &str, value: &Value) -> bool {
    matches!(output_field(name, value), OutputField::Metadata)
        && !matches!(name, "error" | "errors")
}

fn scope_polled_jobs_with_submitted(value: &mut Value, jid: &str, submitted_ids: &HashSet<String>) -> PollOwners {
    fn keep(
        value: &mut Value,
        jid: &str,
        job_object: bool,
        submitted_ids: &HashSet<String>,
        owners: &mut PollOwners,
    ) -> bool {
        if let Some(items) = value.as_array_mut() {
            let mut item_requested = Vec::with_capacity(items.len());
            let mut any_foreign = false;
            items.retain_mut(|item| {
                let mut child = PollOwners::default();
                let keep_item = keep(item, jid, job_object, submitted_ids, &mut child);
                owners.foreign |= child.foreign;
                owners.foreign_uncontained |= child.foreign_uncontained;
                owners.requested |= child.requested;
                any_foreign |= child.foreign;
                if keep_item { item_requested.push(child.requested); }
                keep_item
            });
            if any_foreign {
                let mut req = item_requested.into_iter();
                items.retain_mut(|item| {
                    let ok = req.next().unwrap_or(false);
                    if ok { prune_unowned_for_job(item, jid, job_object, submitted_ids); }
                    ok
                });
            }
            return true;
        }
        // A single nested job also owns the wrapper's adjacent image fields,
        // unless a non-metadata peer (such as `errors: [B, X]`) drops a foreign job.
        let direct_owner = job_owner(value, job_object);
        let has_direct_owner = direct_owner.is_some();
        let owner = direct_owner.or_else(|| nested_job_owner(value));
        if let Some(id) = owner.as_deref() {
            if id != jid {
                owners.foreign = true;
                owners.foreign_uncontained = true;
                return false;
            }
            owners.requested = true;
        }
        let unowned = owner.is_none();
        drop(owner);
        let mut child_owners = PollOwners::default();
        if let Some(map) = value.as_object_mut() {
            map.retain(|key, child| {
                // Non-error metadata and input references (e.g. `input: {job_id: A}`,
                // `metadata: {job_id: A}`, `model: {id: "sdxl", status: "ready"}`)
                // are not sibling jobs: prune any foreign job objects inside them
                // without propagating foreign/requested flags onto the job envelope.
                let norm = normalized_output_key(key);
                if is_non_job_metadata_key(&norm, child) {
                    let mut ignored = PollOwners::default();
                    return keep(child, jid, false, submitted_ids, &mut ignored);
                }
                let mut entry = PollOwners::default();
                let keep_child = keep(child, jid, is_job_container(key.as_str()), submitted_ids, &mut entry);
                child_owners.foreign |= entry.foreign;
                child_owners.foreign_uncontained |= entry.foreign_uncontained;
                child_owners.requested |= entry.requested;
                keep_child
            });
            owners.foreign |= child_owners.foreign;
            owners.requested |= child_owners.requested;
            // Empty results carry no job evidence. Remove the placeholder on
            // scoped wrappers independently of whether metadata was pruned.
            // Empty jobs/data, in contrast, can be wait acknowledgements.
            if unowned && child_owners.requested
                && map.get("results").and_then(Value::as_array).is_some_and(Vec::is_empty)
            {
                map.remove("results");
            }
            // Foreign drops strictly inside an explicitly owned `jid` object stay
            // contained within that job and do not mark enclosing single-job wrappers
            // as multi-job aggregate envelopes.
            if !has_direct_owner {
                owners.foreign_uncontained |= child_owners.foreign_uncontained;
            }
        }
        // On an unowned envelope where a foreign job was dropped — or a wrapper
        // that only inherited ownership from a singular `job` while an uncontained
        // foreign peer (such as `errors: [B, X]`) was dropped — prune aggregate
        // status and unowned fields.
        if (unowned && child_owners.foreign) || (!has_direct_owner && child_owners.foreign_uncontained) {
            prune_unowned_for_job_ex(
                value,
                jid,
                job_object,
                submitted_ids,
                !child_owners.foreign_uncontained,
                false,
                !has_direct_owner && child_owners.foreign_uncontained,
            );
        }
        true
    }
    let mut owners = PollOwners::default();
    if !keep(value, jid, false, submitted_ids, &mut owners) { *value = Value::Null; }
    owners
}

// Text can be split even when other blocks contain complete JSON. Join
// fragments before classifying any unowned content as safe to publish.
#[cfg(test)]
fn scope_poll_reply(reply: &mut Value, jid: &str) {
    scope_poll_reply_with_submitted(reply, jid, &HashSet::new());
}

fn scope_poll_reply_with_submitted(reply: &mut Value, jid: &str, submitted_ids: &HashSet<String>) {
    // Never strip tool errors (`isError: true`) or their diagnostic text:
    // `inspect` must reject the poll immediately instead of accepting stale output.
    if reply["isError"] == true { return; }
    // Scope envelope fields (e.g. structuredContent) separately from content blocks
    // so raw content-array filtering never drops text blocks before JSON parsing.
    let content = reply.get_mut("content").filter(|v| v.is_array()).map(Value::take);
    let envelope_owners = scope_polled_jobs_with_submitted(reply, jid, submitted_ids);
    if reply.is_null() { return; }
    if let Some(content) = content {
        reply["content"] = content;
    }
    let Some(blocks) = reply.get_mut("content").and_then(Value::as_array_mut) else { return };
    let mut slots = parse_content_text_slots(blocks, submitted_ids);
    let mut explicit = vec![false; blocks.len()];
    let mut rejected = vec![false; blocks.len()];
    let mut incomplete = false;
    // Fold the block-level evidence into the opening slot *after* assembly.
    // Removing even one foreign fragment first could silently change a job ID.
    for (idx, slot) in slots.iter().enumerate() {
        let start = match slot {
            ContentTextSlot::NotText => continue,
            ContentTextSlot::ConsumedFragment(start) => *start,
            ContentTextSlot::Incomplete => {
                // Incomplete JSON leaves anonymous content ambiguous, but does
                // not by itself prove a second job or invalidate a running state.
                incomplete = true;
                idx
            }
            _ => idx,
        };
        if let Some(id) = job_owner(&blocks[idx], false) {
            explicit[start] |= id.as_ref() == jid;
            rejected[start] |= id.as_ref() != jid;
        }
        if start != idx && !submitted_object(&blocks[start], submitted_ids) {
            if let Some((key, marker)) = submitted_marker(&blocks[idx], submitted_ids) {
                blocks[start][key] = marker;
            }
        }
    }
    let mut foreign = envelope_owners.foreign || incomplete;
    let mut dropped_peer = false;
    let mut requested = vec![false; blocks.len()];
    for (idx, (item, slot)) in blocks.iter_mut().zip(&mut slots).enumerate() {
        if rejected[idx] {
            foreign = true;
            dropped_peer = true;
            *item = Value::Null;
            continue;
        }
        let owners = match slot {
            ContentTextSlot::NotText => scope_polled_jobs_with_submitted(item, jid, submitted_ids),
            ContentTextSlot::Json(payload, _) => {
                let owners = scope_polled_jobs_with_submitted(payload, jid, submitted_ids);
                if payload.is_null() { *item = Value::Null; }
                owners
            }
            ContentTextSlot::Prose => PollOwners::default(),
            ContentTextSlot::ConsumedFragment(_) | ContentTextSlot::Incomplete => {
                *item = Value::Null;
                continue;
            }
        };
        foreign |= owners.foreign;
        dropped_peer |= owners.foreign_uncontained && !explicit[idx];
        requested[idx] = explicit[idx] || owners.requested;
    }
    let mut any_content_requested = false;
    let mut slots = slots.into_iter().enumerate();
    blocks.retain_mut(|item| {
        let (idx, slot) = slots.next().unwrap();
        if item.is_null() || (foreign && !requested[idx]) { return false; }
        any_content_requested |= requested[idx];
        if let ContentTextSlot::Json(mut payload, _) = slot {
            if foreign && !explicit[idx] {
                prune_unowned_for_job(&mut payload, jid, false, submitted_ids);
            }
            item["text"] = Value::String(payload.to_string());
        }
        true
    });
    // A single block may contain both the requested job and a foreign peer.
    // Revisit the outer status even if the envelope had its own contained drops.
    if dropped_peer || (foreign && !envelope_owners.foreign) {
        let content = reply.get_mut("content").map(Value::take);
        let preserve_outer = any_content_requested && !dropped_peer;
        prune_unowned_for_job_ex(
            reply,
            jid,
            false,
            submitted_ids,
            !dropped_peer,
            preserve_outer,
            dropped_peer,
        );
        if let Some(content) = content {
            reply["content"] = content;
        }
    }
}

// Once a foreign job is seen anywhere in a poll reply, recursively prune unowned
// siblings inside retained unowned subtrees (including mixed arrays), while
// preserving lifecycle and failure fields on single-job wrappers around `jid` and
// submitted-input identity keys so `submitted_object` continues suppressing echoes.
fn prune_unowned_for_job(value: &mut Value, jid: &str, job_object: bool, submitted_ids: &HashSet<String>) {
    prune_unowned_for_job_ex(value, jid, job_object, submitted_ids, true, false, false);
}

#[allow(clippy::too_many_arguments)]
fn prune_unowned_for_job_ex(
    value: &mut Value,
    jid: &str,
    job_object: bool,
    submitted_ids: &HashSet<String>,
    allow_root_status: bool,
    root_has_external_owner: bool,
    ignore_root_inherited_job_owner: bool,
) {
    fn has_requested(value: &Value, jid: &str, job_object: bool) -> bool {
        if let Some(items) = value.as_array() {
            return items.iter().any(|item| has_requested(item, jid, job_object));
        }
        let owner = job_owner(value, job_object).or_else(|| nested_job_owner(value));
        if owner.as_deref() == Some(jid) { return true; }
        value.as_object().is_some_and(|map| {
            map.iter().any(|(k, v)| {
                !is_non_job_metadata_key(&normalized_output_key(k), v)
                    && has_requested(v, jid, is_job_container(k.as_str()))
            })
        })
    }
    fn contains_list(value: &Value, jid: &str, job_object: bool) -> bool {
        if let Some(items) = value.as_array() { return !items.is_empty(); }
        let owner = job_owner(value, job_object).or_else(|| nested_job_owner(value));
        if owner.as_deref() == Some(jid) { return false; }
        value.as_object().is_some_and(|map| {
            map.iter().any(|(k, v)| {
                (matches!(k.as_str(), "jobs" | "generations") && !v.as_array().is_some_and(Vec::is_empty))
                    || (JOB_CONTAINERS.contains(&k.as_str())
                        && contains_list(v, jid, is_job_container(k.as_str())))
            })
        })
    }
    #[allow(clippy::too_many_arguments)]
    fn prune(
        value: &mut Value,
        jid: &str,
        job_object: bool,
        submitted_ids: &HashSet<String>,
        allow_status: bool,
        external_owner: bool,
        ignore_inherited_owner: bool,
    ) {
        if let Some(items) = value.as_array_mut() {
            items.retain_mut(|item| {
                if !has_requested(item, jid, job_object) { return false; }
                prune(item, jid, job_object, submitted_ids, true, false, false);
                true
            });
            return;
        }
        let owner = if ignore_inherited_owner {
            job_owner(value, job_object)
        } else {
            job_owner(value, job_object).or_else(|| nested_job_owner(value))
        };
        let is_requested_owner = owner.as_deref() == Some(jid);
        drop(owner);
        if is_requested_owner { return; }
        let has_req = external_owner || has_requested(value, jid, job_object);
        let single_wrapper = allow_status && has_req && !contains_list(value, jid, job_object);
        if let Some(map) = value.as_object_mut() {
            map.retain(|key, child| {
                if single_wrapper && matches!(key.as_str(), "status" | "state" | "ok" | "success" | "error" | "errors") {
                    return true;
                }
                if has_req
                    && matches!(key.as_str(), "id" | "asset_id" | "assetId" | "image_asset_id" | "imageAssetId")
                    && child.as_str().is_some_and(|id| submitted_ids.contains(id))
                {
                    return true;
                }
                let child_job = is_job_container(key.as_str());
                if !has_requested(child, jid, child_job) { return false; }
                prune(child, jid, child_job, submitted_ids, true, false, false);
                true
            });
        }
    }
    prune(
        value,
        jid,
        job_object,
        submitted_ids,
        allow_root_status,
        root_has_external_owner,
        ignore_root_inherited_job_owner,
    );
}

const JOB_CONTAINERS: [&str; 10] = [
    "job", "jobs", "generation", "generations", "data", "result", "results", "payload", "response", "structuredContent",
];

// These containers can carry per-variant errors as well as images. Keep poll
// ownership rules separate: an array of images is not itself a list of jobs.
const OUTPUT_CONTAINERS: [&str; 9] = [
    "output", "outputs", "image", "images", "items", "files", "artifacts", "assets", "generated",
];

fn empty_job_list(value: &Value, job_object: bool, has_owner: bool) -> bool {
    if let Some(items) = value.as_array() {
        return items.iter().any(|item| empty_job_list(item, job_object, has_owner));
    }
    if ["jobs", "generations"].iter().any(|k| value[*k].as_array().is_some_and(Vec::is_empty)) { return true; }
    let owned = has_owner || job_owner(value, job_object).is_some();
    if value["data"].as_array().is_some_and(Vec::is_empty) {
        let explicit_terminal = owned
            && (completed_job_text(value).is_some()
                || ["status", "state"].iter().any(|key| value[*key].as_str().is_some_and(explicit_completion)));
        if !explicit_terminal { return true; }
    }
    ["job", "generation", "data", "result", "results", "structuredContent"].into_iter()
        .any(|key| value.get(key).is_some_and(|child| empty_job_list(child, is_job_container(key), owned)))
}

fn failed_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "failed" | "failure" | "error" | "canceled" | "cancelled"
            | "rejected" | "refused" | "blocked" | "denied"
            | "aborted" | "expired" | "timed_out" | "timed-out" | "timeout"
    )
}

fn explicit_bool_failure(value: &Value) -> bool {
    value.get("success").and_then(Value::as_bool) == Some(false)
        || value.get("ok").and_then(Value::as_bool) == Some(false)
}

fn error_text(s: &str) -> Option<&str> {
    let text = s.trim();
    (!matches!(text.to_ascii_lowercase().as_str(),
        "" | "none" | "null" | "nil" | "ok" | "false" | "0" | "no error" | "no errors" | "n/a"))
        .then_some(text)
}

// Ownership-only entries in errors[] occur in aggregate poll envelopes. They
// are not failures without a message, failure status, code or other detail.
fn error_detail(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => error_text(s).map(str::to_owned),
        Value::Array(items) => {
            let details: Vec<_> = items.iter().filter_map(error_detail).collect();
            (!details.is_empty()).then(|| details.join("; "))
        }
        Value::Object(map) => {
            const DETAILS: [&str; 8] = ["message", "detail", "reason", "error", "errors", "description", "title", "code"];
            for key in DETAILS {
                if let Some(detail) = map.get(key).and_then(error_detail) { return Some(detail); }
            }
            map.iter().find_map(|(key, v)| {
                if DETAILS.contains(&key.as_str()) { return None; }
                let name = normalized_output_key(key);
                if name.ends_with("id") || matches!(name.as_str(), "warning" | "warnings") { return None; }
                if matches!(name.as_str(), "status" | "state") && !v.as_str().is_some_and(failed_status) { return None; }
                error_detail(v)
            })
        }
        Value::Number(n) if n.as_f64() != Some(0.0) => Some(n.to_string()),
        Value::Bool(true) => Some("error".into()),
        _ => None,
    }
}

fn has_explicit_error_field(value: &Value) -> bool {
    value.get("error").and_then(error_detail).is_some()
        || value.get("errors").and_then(error_detail).is_some()
}

fn failed_variant_detail(value: &Value) -> Option<String> {
    if let Some(items) = value.as_array() {
        return items.iter().find_map(failed_variant_detail);
    }
    if lifecycle_status(value).is_some_and(failed_status) {
        if let Some(detail) = extract_error_detail(value) { return Some(detail); }
    }
    result_containers()
        .find_map(|key| value.get(key).and_then(failed_variant_detail))
}

fn extract_error_detail(value: &Value) -> Option<String> {
    ["error", "errors", "message", "detail", "reason"].into_iter()
        .filter_map(|key| value.get(key)).filter(|v| !v.is_boolean()).find_map(error_detail)
}

// Anonymous variants are separate outputs, not lifecycle updates for a
// single job. Only drop a failed member if a sibling offers a real result.
// Named jobs still go through owner-aware normalization and polling.
fn separate_failed_variants(
    value: &mut Value,
    submitted: &HashSet<String>,
    uris: &HashSet<String>,
    failures: &mut Vec<String>,
) {
    if submitted_object(value, submitted)
        || lifecycle_status(value).is_some_and(|s| failed_status(s) || pending_status(s))
    {
        return;
    }
    if let Some(items) = value.as_array_mut() {
        for item in items.iter_mut() {
            separate_failed_variants(item, submitted, uris, failures);
        }
        let failed = |item: &Value| lifecycle_status(item).is_some_and(failed_status);
        if items.iter().any(failed)
            && !items.iter().any(|v| job_owner(v, false).is_some() || lifecycle_status(v).is_some_and(pending_status))
            && items.iter().any(|v| !failed(v) && object_has_direct_output(v, submitted, uris))
        {
            items.retain(|v| {
                if !failed(v) { return true; }
                failures.push(extract_error_detail(v).unwrap_or_else(|| "Image variant failed".into()));
                false
            });
        }
    } else {
        for key in result_containers() {
            if let Some(child) = value.get_mut(key) {
                separate_failed_variants(child, submitted, uris, failures);
            }
        }
    }
}

// An independently completed sibling must not own or describe another
// job, including one nested inside a wrapper.
fn anonymous_variant(value: &Value, submitted: &HashSet<String>) -> bool {
    if submitted_object(value, submitted) || action_object(value) { return false; }
    let mut nested = RemoteJob::default();
    nested.inspect_with_submitted(value, false, submitted, false);
    nested.ids.is_empty() && nested.failed_jobs.is_empty() && nested.pending_jobs.is_empty()
}

// Select named records by identity, then visit them and anonymous siblings
// in the original array order. Never let a mixed reply reorder the image cap.
fn collect_mixed_variants(
    value: &Value,
    named: &HashSet<*const Value>,
    submitted: &HashSet<String>,
    uris: &HashSet<String>,
    allow_anonymous: bool,
    completed: &mut Vec<Value>,
) {
    if named.contains(&std::ptr::from_ref(value)) {
        completed.push(value.clone());
        return;
    }
    if action_object(value) || lifecycle_status(value).is_some_and(failed_status) { return; }
    // Descending to find named records must not turn pending previews or
    // derivatives of submitted inputs into free-standing anonymous successes.
    let allow_anonymous = allow_anonymous && !submitted_object(value, submitted)
        && job_owner(value, false).is_none() && !lifecycle_status(value).is_some_and(pending_status);
    // Root JSON arrays have no container key but follow the same selection order.
    let children = value.is_array().then_some(("", value)).into_iter()
        .chain(result_containers().filter_map(|key| value.get(key).map(|child| (key, child))));
    for (key, child) in children {
        if let Some(items) = child.as_array() {
            let mut variants = Vec::new();
            for item in items {
                if allow_anonymous && !matches!(key, "jobs" | "generations") && !named.contains(&std::ptr::from_ref(item))
                    && anonymous_variant(item, submitted)
                {
                    // Preserve the array's image and asset semantics without
                    // promoting a generic echo to an in-place result.
                    let mut fresh = false;
                    visit_json_outputs(item, Some((key, child)), submitted, uris, &mut |slot| {
                        fresh |= slot.is_output();
                    });
                    if fresh { variants.push(item.clone()); }
                    continue;
                }
                collect_mixed_variants(item, named, submitted, uris, allow_anonymous, &mut variants);
            }
            if variants.is_empty() { continue; }
            let array = Value::Array(variants);
            completed.push(if key.is_empty() {
                array
            } else {
                Value::Object([(key.to_owned(), array)].into_iter().collect())
            });
        } else if child.is_object() {
            collect_mixed_variants(child, named, submitted, uris, allow_anonymous, completed);
        }
    }
}

fn reply_caption(value: &Value) -> Option<&str> {
    ["caption", "description", "text", "summary", "answer", "output_text", "outputText",
        "response", "transcript", "translated_text", "alt_text"].into_iter()
        .filter_map(|k| value.get(k)?.as_str()).map(str::trim)
        .find(|s| !s.is_empty() && !http_uri(s) && !is_candidate_uri_str(s) && !s.starts_with("data:image/"))
        .or_else(|| ["result", "output", "data"].into_iter().find_map(|key| reply_caption(value.get(key)?)))
}

fn completed_status(status: &str) -> bool {
    matches!(status.trim().to_ascii_lowercase().as_str(), "success" | "succeeded" | "complete" | "completed" | "done" | "finished")
}

fn explicit_completion(status: &str) -> bool {
    completed_status(status) && !status.trim().eq_ignore_ascii_case("success")
}

fn lifecycle_status_priority(status: &str) -> u8 {
    if failed_status(status) {
        0
    } else if pending_status(status) {
        1
    } else if completed_status(status) {
        2
    } else {
        3
    }
}

fn status_label(value: &Value) -> Option<&str> {
    ["status", "state"].into_iter()
        .filter_map(|key| value[key].as_str())
        .filter(|s| !s.trim().is_empty())
        .min_by_key(|s| lifecycle_status_priority(s))
}

// Unknown provider labels (e.g. "ok") cannot override a known lifecycle.
fn lifecycle_status(value: &Value) -> Option<&str> {
    let explicit = status_label(value).filter(|s| lifecycle_status_priority(s) < 3);
    if explicit.is_some_and(failed_status) {
        return explicit;
    }
    if explicit_bool_failure(value) {
        return Some("error");
    }
    if has_explicit_error_field(value) {
        return Some("error");
    }
    explicit
}

fn completed_job_text(value: &Value) -> Option<&str> {
    let owner = job_owner(value, true);
    completed_job_text_for(value, owner.as_deref())
}

fn completed_job_text_for<'a>(value: &'a Value, owner: Option<&str>) -> Option<&'a str> {
    // A submitted wrapper may be the shared payload for several records. Only
    // descend into this record's job, preferring its explicit completion to
    // wrapper text and then to statusless acknowledgements. Visit each child
    // once, including completed subtrees that turn out to contain no text.
    let mut fallback = None;
    for key in ["job", "data", "result", "jobs", "generation", "generations", "results"] {
        let Some(child) = value.get(key) else { continue };
        let items = child.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(child));
        for item in items {
            if !item.is_object() { continue; }
            let id = job_owner(item, is_job_container(key));
            let id_ref = id.as_deref();
            if id_ref.is_some() && owner.is_some() && id_ref != owner { continue; }
            if child.is_array() && (owner.is_none() || id_ref != owner) { continue; }
            let status = lifecycle_status(item);
            if status.is_some_and(|s| pending_status(s) || failed_status(s)) { continue; }
            if id_ref.is_none() && key != "job" && (status.is_none() || is_non_job_type(item)) { continue; }
            let explicit = status.is_some() && (id_ref.is_some() || key == "job");
            if !explicit && fallback.is_some() { continue; }
            if let Some(text) = completed_job_text_for(item, id_ref.or(owner)) {
                if explicit { return Some(text); }
                fallback = Some(text);
            }
        }
    }
    ["text", "output_text", "outputText", "result", "output"].into_iter()
        .filter_map(|key| value[key].as_str()).map(str::trim)
        .find(|s| !s.is_empty() && !s.starts_with("asset_") && !s.starts_with("data:image/") &&
            !s.starts_with("https://") && !s.starts_with("http://") && !s.starts_with("file://"))
        .or(fallback)
}

// A jobs list can inherit a pending state, but aggregate success does
// not establish that any particular member has finished.
struct JobRecord<'a> {
    id: Option<Cow<'a, str>>,
    status: Option<&'a str>,
    payload: &'a Value,
    list_key: Option<&'static str>,
    status_from_preview: bool,
}

fn result_containers() -> impl Iterator<Item = &'static str> {
    JOB_CONTAINERS.into_iter().chain(OUTPUT_CONTAINERS)
}

fn normalize_jobs<'a>(
    value: &'a Value,
    job_object: bool,
    submitted_ids: &HashSet<String>,
    records: &mut Vec<JobRecord<'a>>,
    observe: &mut dyn FnMut(&Value, &[JobRecord<'a>]),
) {
    let start = records.len();
    if let Some(items) = value.as_array() {
        for item in items { normalize_jobs(item, job_object, submitted_ids, records, observe); }
    } else if value.is_object() {
        normalize_job_object(value, job_object, submitted_ids, records, observe);
    } else {
        return;
    }
    observe(value, &records[start..]);
}

fn normalize_job_object<'a>(
    value: &'a Value,
    job_object: bool,
    submitted_ids: &HashSet<String>,
    records: &mut Vec<JobRecord<'a>>,
    observe: &mut dyn FnMut(&Value, &[JobRecord<'a>]),
) {
    let Some(map) = value.as_object() else { return };
    let start = records.len();
    let is_submitted = submitted_object(value, submitted_ids);
    let owner = job_owner(value, job_object);
    let status = lifecycle_status(value).filter(|_| owner.is_some() || !is_non_job_type(value));
    // A terminal parent owns its entire subtree, even when the provider gives
    // each stale result a distinct job ID. Sibling jobs remain independent.
    if owner.is_some() && status.is_some_and(failed_status) {
        records.push(JobRecord { id: owner, status, payload: value, list_key: None, status_from_preview: false });
        return;
    }
    // A completed record below an action link must not be promoted out of
    // its excluded ancestor during mixed-job extraction.
    if action_object(value) { return; }
    let mut single_child_key: Option<&str> = None;
    for key in result_containers() {
        if let Some(child) = map.get(key) {
            let child_start = records.len();
            if OUTPUT_CONTAINERS.contains(&key) {
                // A statusless job reference in media metadata is not a new
                // polling obligation. Only import actual lifecycle evidence.
                let mut media = Vec::new();
                normalize_jobs(child, false, submitted_ids, &mut media, observe);
                records.extend(media.into_iter().filter(|r| r.status.is_some()));
            } else {
                normalize_jobs(child, is_job_container(key), submitted_ids, records, observe);
            }
            if records.len() > child_start && single_child_key.is_none() {
                single_child_key = Some(key);
            }
            if owner.is_none() && status.is_some_and(pending_status)
                && (OUTPUT_CONTAINERS.contains(&key) || matches!(key, "data" | "result" | "results" | "payload" | "response")
                    || (!matches!(key, "jobs" | "generations") && child.is_array()))
            {
                for child in &mut records[child_start..] {
                    // An explicit jobs batch tracks independent lifecycles.
                    // Media lists remain previews through enclosing wrappers.
                    if !matches!(child.list_key, Some("jobs" | "generations")) && !child.status.is_some_and(failed_status) {
                        child.status = status;
                        child.payload = value;
                        child.status_from_preview = false;
                    }
                }
            }
            if matches!(key, "jobs" | "generations") || child.is_array() {
                for rec in &mut records[child_start..] { rec.list_key = Some(key); }
            }
            // Preserve submitted-input ancestry for non-independent child jobs
            // inside `data`/`job` even when multiple jobs appear under the wrapper.
            if is_submitted && matches!(key, "data" | "job") && !empty_job_list(value, job_object, true) {
                for rec in &mut records[child_start..] { rec.payload = value; }
            }
        }
    }
    let nested = &mut records[start..];
    if nested.is_empty() {
        // Anonymous metadata such as data.status = "ready" is not a job.
        // It must not displace the actual record, including inside jobs[].
        if owner.is_some() || status.is_some() {
            // Preserve an unfamiliar label on a named leaf. Only genuinely
            // statusless jobs can be promoted by an asset in a mixed submit.
            let status = status.or_else(|| status_label(value));
            records.push(JobRecord { id: owner, status, payload: value, list_key: None, status_from_preview: false });
        }
        return;
    }
    // A differently named media result cannot settle the poll obligation
    // of its enclosing job. Retain explicit failures of that same job.
    if owner.is_some() && status.is_some_and(pending_status)
        && nested.iter().any(|r| r.id.is_some() && r.id != owner)
    {
        let status = nested.iter().find(|r| r.id == owner && !r.status_from_preview
            && r.status.is_some_and(failed_status)).and_then(|r| r.status).or(status);
        records.truncate(start);
        records.push(JobRecord { id: owner, status, payload: value, list_key: None, status_from_preview: false });
        return;
    }
    if owner.is_none() && status.is_some_and(failed_status) {
        // Anonymous failed envelopes may still supply a job ID in a nested
        // record. Keep that attribution, but never publish its stale preview.
        for child in nested {
            child.status = status;
            child.payload = value;
            child.status_from_preview = false;
        }
        return;
    }
    if nested.len() == 1 && (owner.is_none() || nested[0].id.is_none() || nested[0].id.as_deref() == owner.as_deref()) {
        let child = &mut nested[0];
        let anonymous = child.id.is_none();
        let from_list = child.list_key.is_some();
        if child.id.is_none() {
            child.id = owner.clone();
        }
        let owned = child.id.is_some();
        // Only a named owner adopting its own inner record clears the list key;
        // an anonymous `job` wrapping `jobs: [...]` stays list-derived so outer
        // aggregate `status: "success"` cannot settle an ID-only job.
        if owner.is_some() {
            child.list_key = None;
            if anonymous && from_list && status.is_none() && child.status.is_some() {
                child.status_from_preview = true;
            }
        }
        let override_by_anonymous = anonymous && status.is_some()
            && (owner.is_some()
                || status.is_some_and(|s| pending_status(s) || failed_status(s))
                || (!from_list && job_object))
            && (status.is_some_and(failed_status)
                || (status.is_some_and(pending_status) && owner.is_some() && from_list)
                || !child.status.is_some_and(|s| pending_status(s) || failed_status(s)));
        // A single-job wrapper (not a multi-job list container), or a same-owner
        // parent wrapping its own list child, with explicit running/failed status
        // governs its wrapped named job; explicit running also overrides a failed
        // status inherited only from an anonymous preview item in `data[]`.
        let override_by_wrapper = !anonymous && (!from_list || owner.is_some())
            && status.is_some_and(|s| pending_status(s) || failed_status(s))
            && (status.is_some_and(failed_status)
                || (status.is_some_and(pending_status) && owner.is_some() && child.status_from_preview)
                || !child.status.is_some_and(|s| pending_status(s) || failed_status(s)));
        if override_by_anonymous || override_by_wrapper {
            child.status = status;
            child.status_from_preview = false;
            if !empty_job_list(value, job_object, owned) { child.payload = value; }
        }
        if child.status.is_none() || (status.is_some() && child.status.is_some_and(|s| lifecycle_status_priority(s) == 3)) {
            if status.is_some_and(|s| pending_status(s) || failed_status(s)) || !from_list
                || (owner.is_some() && !anonymous && status.is_some_and(explicit_completion))
            {
                child.status = status;
                child.status_from_preview = false;
                child.payload = value;
            }
        } else if (value.get("job").is_some() || (owner.is_some() && status.is_some_and(completed_status)))
            && !empty_job_list(value, job_object, owned) && !status.is_some_and(pending_status)
            && !child.status.is_some_and(|s| pending_status(s) || failed_status(s)) {
            child.payload = value;
        }
        // Preserve submitted-input ancestry when a submitted wrapper holds a
        // completed job inside a non-independent container (such as `data`).
        if submitted_object(value, submitted_ids)
            && !matches!(single_child_key, Some("result" | "results"))
            && !empty_job_list(value, job_object, owned)
        {
            child.payload = value;
        }
        return;
    }
    // Multiple sub-objects belonging to the same owner (or all anonymous, e.g.
    // intermediate previews in `data: [...]`) collapse into this job record with
    // exact lifecycle precedence: parent failure > explicit non-preview child
    // failure > parent pending > preview failure > pending child > parent status
    // > explicit named-child completion.
    if (owner.is_some() || job_object || status.is_some_and(|s| pending_status(s) || failed_status(s)))
        && nested.len() > 1
        && nested.iter().all(|rec| rec.id.is_none() || (owner.is_some() && rec.id.as_deref() == owner.as_deref()))
    {
        let explicit_child_fail = nested.iter()
            .find(|r| r.status.is_some_and(failed_status)
                && !r.status_from_preview
                && (r.list_key.is_none() || (owner.is_some() && r.id.as_deref() == owner.as_deref())))
            .and_then(|r| r.status);
        let named_child_completed = owner.as_deref().and_then(|oid| {
            nested.iter()
                .find(|r| r.id.as_deref() == Some(oid) && !r.status_from_preview && r.status.is_some_and(completed_status))
                .and_then(|r| r.status)
        });
        let effective = status.filter(|s| failed_status(s))
            .or(explicit_child_fail)
            .or_else(|| status.filter(|s| pending_status(s)))
            .or_else(|| nested.iter().filter_map(|r| r.status).find(|s| failed_status(s)))
            .or_else(|| nested.iter().filter_map(|r| r.status).find(|s| pending_status(s)))
            .or(status)
            .or(named_child_completed);
        let preview_derived = owner.is_some() && status.is_none()
            && explicit_child_fail.is_none()
            && nested.iter().all(|rec| rec.id.is_none() && rec.list_key.is_some());
        records.truncate(start);
        records.push(JobRecord {
            id: owner,
            status: effective,
            payload: value,
            list_key: None,
            status_from_preview: preview_derived,
        });
        return;
    }
    if let Some(status) = status {
        if pending_status(status) || failed_status(status) {
            for child in nested {
                if child.status.is_none_or(|s| lifecycle_status_priority(s) == 3) {
                    child.status = Some(status);
                }
            }
        }
    }
}

#[derive(Default)]
struct RemoteJob<'a> {
    ids: Vec<Cow<'a, str>>,
    unsettled_jobs: Vec<(Cow<'a, str>, &'a Value)>,
    unsettled_orders: Vec<usize>,
    pending_jobs: Vec<(Option<Cow<'a, str>>, &'a str)>,
    completed_ids: Vec<Option<Cow<'a, str>>>,
    completed_payloads: Vec<&'a Value>,
    completed_payload_ids: Vec<Cow<'a, str>>,
    completed_payload_submitted: Vec<bool>,
    completed_orders: Vec<usize>,
    failed_jobs: Vec<(Option<Cow<'a, str>>, &'a str)>,
    failed_details: Vec<Option<String>>,
    next_order: usize,
}

impl<'a> RemoteJob<'a> {
    #[cfg(test)]
    fn inspect(&mut self, value: &'a Value, job_object: bool) {
        let empty = HashSet::new();
        self.inspect_with_submitted(value, job_object, &empty, false);
    }

    fn inspect_with_submitted(
        &mut self,
        value: &'a Value,
        job_object: bool,
        submitted: &HashSet<String>,
        block_submitted: bool,
    ) {
        let mut records = Vec::new();
        normalize_jobs(value, job_object, submitted, &mut records, &mut |_, _| {});
        for JobRecord { id, status, payload, .. } in records {
            let order = self.next_order;
            self.next_order += 1;
            if let Some(ref id) = id { self.ids.push(id.clone()); }
            let Some(status) = status else {
                if let Some(id) = id {
                    if !block_submitted {
                        self.unsettled_jobs.push((id, payload));
                        self.unsettled_orders.push(order);
                    }
                }
                continue;
            };
            if pending_status(status) {
                self.pending_jobs.push((id, status));
            } else if failed_status(status) {
                self.failed_jobs.push((id, status));
                self.failed_details.push(failed_variant_detail(payload).or_else(|| extract_error_detail(payload)));
            } else if completed_status(status) && !empty_job_list(payload, true, id.is_some()) {
                self.completed_ids.push(id.clone());
                if let Some(cid) = id {
                    self.completed_payloads.push(payload);
                    self.completed_payload_ids.push(cid);
                    self.completed_payload_submitted.push(block_submitted);
                    self.completed_orders.push(order);
                }
            }
        }
    }

    #[cfg(test)]
    fn submission_pending_ids(&mut self, submitted: &HashSet<String>, failures: &mut Vec<String>) -> Vec<String> {
        let empty = HashSet::new();
        self.submission_pending_ids_with_uris(submitted, &empty, failures)
    }

    fn submission_pending_ids_with_uris(
        &mut self,
        submitted: &HashSet<String>,
        submitted_uris: &HashSet<String>,
        failures: &mut Vec<String>,
    ) -> Vec<String> {
        let mut pending = Vec::new();
        let mut accounted: HashSet<String> = HashSet::new();
        for (id, _) in &self.pending_jobs {
            match id {
                Some(id) if accounted.insert(id.as_ref().to_owned()) => pending.push(id.as_ref().to_owned()),
                None => failures.push("MCP remote job is pending without a job ID".into()),
                _ => {}
            }
        }
        // Only a sole job can claim output from the entire envelope. Wait
        // for extraction to decide its fate, including native image blocks.
        let multiple = self.ids.windows(2).any(|ids| ids[0].as_ref() != ids[1].as_ref());
        if !multiple && self.pending_jobs.is_empty() && self.failed_jobs.is_empty() {
            return pending;
        }
        accounted.extend(self.completed_ids.iter().flatten().map(|id| id.as_ref().to_owned()));
        accounted.extend(self.failed_jobs.iter().filter_map(|(id, _)| id.as_ref().map(|s| s.as_ref().to_owned())));
        let mut promoted = false;
        for ((id, payload), &order) in self.unsettled_jobs.iter().zip(&self.unsettled_orders) {
            if accounted.contains(id.as_ref()) { continue; }
            let mut ids = Vec::new();
            collect_asset_ids_from_json(payload, submitted, &mut ids);
            let mut image = false;
            collect_urls_from_json_ex(payload, false, submitted, submitted_uris, &mut |_, is_image| image |= is_image);
            if image || !ids.is_empty() {
                accounted.insert(id.as_ref().to_owned());
                self.completed_ids.push(Some(id.clone()));
                self.completed_payloads.push(payload);
                self.completed_payload_ids.push(id.clone());
                self.completed_payload_submitted.push(false);
                self.completed_orders.push(order);
                promoted = true;
            }
        }
        if promoted {
            let mut paired: Vec<(usize, Cow<'a, str>, bool, &'a Value)> = self.completed_orders.drain(..)
                .zip(self.completed_payload_ids.drain(..))
                .zip(self.completed_payload_submitted.drain(..))
                .zip(self.completed_payloads.drain(..))
                .map(|(((ord, cid), sub), payload)| (ord, cid, sub, payload))
                .collect();
            paired.sort_by_key(|&(ord, _, _, _)| ord);
            for (ord, cid, sub, payload) in paired {
                self.completed_orders.push(ord);
                self.completed_payload_ids.push(cid);
                self.completed_payload_submitted.push(sub);
                self.completed_payloads.push(payload);
            }
        }
        for id in &self.ids {
            if accounted.insert(id.as_ref().to_owned()) { pending.push(id.as_ref().to_owned()); }
        }
        pending
    }

    fn pending(&self, polling: Option<&str>) -> Option<(Option<&str>, &'a str)> {
        self.pending_jobs
            .iter()
            .find(|(id, _)| id.is_some() && (polling.is_none() || id.as_deref() == polling))
            .or_else(|| self.pending_jobs.iter().find(|(id, _)| id.is_none()))
            .map(|(id, status)| (id.as_deref(), *status))
    }
}

fn object_has_direct_output(
    val: &Value,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
) -> bool {
    let mut found = false;
    visit_json_outputs(val, None, submitted_ids, submitted_uris, &mut |event| {
        found |= event.is_output();
    });
    found
}

// Only embedded resources can fall back to URI checks without an image MIME type.
fn resource_uri<'a>(kind: &str, res: &'a Value, mime: Option<&str>) -> Option<(&'a str, bool)> {
    let uri = res.get("uri").or_else(|| res.get("url")).and_then(Value::as_str)?;
    let image = match mime.map(str::trim) {
        None | Some("") if kind == "resource" && res.get("text").and_then(Value::as_str).is_none() => false,
        Some(m) if m.to_ascii_lowercase().starts_with("image/") => true,
        _ => return None,
    };
    Some((uri, image))
}

fn reply_has_direct_output(
    reply: &Value,
    blocks: &[Value],
    text_slots: &[ContentTextSlot],
    server: &McpServerConfig,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
) -> bool {
    if let Some(sc) = reply.get("structuredContent").filter(|v| !v.is_null()) {
        if object_has_direct_output(sc, submitted_ids, submitted_uris) {
            return true;
        }
    } else if reply.get("content").is_none() && object_has_direct_output(reply, submitted_ids, submitted_uris) {
        return true;
    }
    let mut checked_paths = HashSet::<&str>::new();
    for (item, slot) in blocks.iter().zip(text_slots) {
        if submitted_object(item, submitted_ids) || action_object(item) { continue; }
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "image" {
            if item.get("data").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
                return true;
            }
            if item.get("url").or_else(|| item.get("uri")).and_then(Value::as_str)
                .is_some_and(|u| !control_path(u, true) && !submitted_uri(submitted_uris, u))
            {
                return true;
            }
        } else if matches!(kind, "resource" | "resource_link") {
            let res = item.get("resource").unwrap_or(item);
            if submitted_object(res, submitted_ids) || action_object(res) { continue; }
            let mime = res.get("mimeType").or_else(|| item.get("mimeType")).and_then(Value::as_str);
            if let Some(blob) = res.get("blob").and_then(Value::as_str) {
                if base64_decode(blob).is_ok_and(|bytes| {
                    bytes.len() <= MAX_DOWNLOAD_BYTES && sniff_image_format(&bytes).is_some()
                }) {
                    return true;
                }
            } else if let Some((uri, image)) = resource_uri(kind, res, mime) {
                if control_path(uri, image) || submitted_uri(submitted_uris, uri) { continue; }
                if let Some(path) = local_output_path(uri) {
                    if server.transport == "stdio" && checked_paths.insert(path)
                        && local_image_header_matches(server, path)
                    {
                        return true;
                    }
                } else if http_uri(uri) || uri.starts_with("data:image/") {
                    return true;
                }
            }
        } else if let ContentTextSlot::Json(val, false) = slot {
            if object_has_direct_output(val, submitted_ids, submitted_uris) {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
fn contains_pending_or_failed_job(value: &Value) -> bool {
    let empty = HashSet::new();
    contains_pending_or_failed_job_ex(value, &empty, &empty)
}

#[derive(Clone, Copy, PartialEq)]
enum OutputGate { Open, SoftSubmit, Blocked }

// Cache child verdicts before wrapper adoption mutates their records. A field
// outside the lifecycle containers starts a new subtree on first encounter.
#[derive(Default)]
struct OutputGates(HashMap<*const Value, OutputGate>);

impl OutputGates {
    fn get(&mut self, value: &Value, submitted: &HashSet<String>) -> OutputGate {
        let key = std::ptr::from_ref(value);
        if let Some(&gate) = self.0.get(&key) { return gate; }
        normalize_jobs(value, false, submitted, &mut Vec::new(), &mut |node, records| {
            let mut soft = false;
            let mut named = false;
            let blocked = records.iter().any(|r| {
                named |= r.id.is_some();
                let Some(status) = r.status else { return false };
                soft |= is_soft_submit_status(status);
                failed_status(status) || (pending_status(status) && !is_soft_submit_status(status))
            });
            let gate = if blocked || (soft && named) { OutputGate::Blocked }
                else if soft { OutputGate::SoftSubmit } else { OutputGate::Open };
            self.0.insert(std::ptr::from_ref(node), gate);
        });
        self.0.get(&key).copied().unwrap_or(OutputGate::Open)
    }
}

#[cfg(test)]
fn contains_pending_or_failed_job_ex(
    value: &Value,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
) -> bool {
    match OutputGates::default().get(value, submitted_ids) {
        OutputGate::Open => false,
        OutputGate::Blocked => true,
        OutputGate::SoftSubmit => !object_has_direct_output(value, submitted_ids, submitted_uris),
    }
}

// A submitted representation owns all of its derivatives. An envelope
// with an independent output container can also carry the submitted ID.
fn submitted_object(value: &Value, ids: &HashSet<String>) -> bool {
    ["id", "asset_id", "assetId", "image_asset_id", "imageAssetId"].into_iter()
        .any(|key| value[key].as_str().is_some_and(|id| ids.contains(id)))
}

fn independent_outputs<'a>(value: &'a Value, ids: &'a HashSet<String>) -> impl Iterator<Item = &'a Value> {
    let outputs = ["output", "outputs", "result", "results", "items", "generated"].into_iter()
        .filter_map(|key| value.get(key));
    // Visit identified media even when it repeats the input ID. The next
    // visit suppresses the echo but can still discover generated children.
    let media = ["image", "images", "asset", "assets"].into_iter()
        .filter_map(|key| value.get(key))
        .flat_map(|v| v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v)))
        .filter(move |child| {
            if let Some(id) = child.as_str() { return id.starts_with("asset_") && !ids.contains(id); }
            ["id", "asset_id", "assetId", "image_asset_id", "imageAssetId"]
                .iter().any(|key| child[*key].as_str().is_some_and(|id| !id.trim().is_empty()))
        });
    outputs.chain(media)
}

// Deferred uploads have already been substituted into the final arguments.
// Input names are provider-specific and may include arrays and nested objects.
fn collect_submitted_ids(value: &Value, ids: &mut HashSet<String>) {
    match value {
        Value::String(s) if s.starts_with("asset_") => { ids.insert(s.clone()); }
        Value::Array(items) => items.iter().for_each(|v| collect_submitted_ids(v, ids)),
        Value::Object(map) => map.values().for_each(|v| collect_submitted_ids(v, ids)),
        _ => {}
    }
}

fn submitted_uri(uris: &HashSet<String>, uri: &str) -> bool {
    let uri = uri.trim();
    uris.contains(uri) || (!uris.is_empty() && http_uri(uri) && uris.contains(&download_identity(uri)))
}

fn collect_submitted_uris(value: &Value, uris: &mut HashSet<String>) {
    match value {
        Value::String(s) => {
            let trimmed = s.trim();
            if http_uri(trimmed) || trimmed.starts_with("data:image/") {
                uris.insert(trimmed.to_owned());
                if http_uri(trimmed) { uris.insert(download_identity(trimmed)); }
            } else if let Some(path) = trimmed.strip_prefix("file://") {
                uris.insert(trimmed.to_owned());
                if !path.is_empty() {
                    uris.insert(path.to_owned());
                }
            } else if (trimmed.starts_with('/') || is_windows_drive_path(trimmed))
                && has_image_extension(trimmed)
            {
                uris.insert(trimmed.to_owned());
                uris.insert(format!("file://{trimmed}"));
            }
        }
        Value::Array(items) => items.iter().for_each(|v| collect_submitted_uris(v, uris)),
        Value::Object(map) => map.values().for_each(|v| collect_submitted_uris(v, uris)),
        _ => {}
    }
}

// Scenario's completed job replies place generated output IDs at `job.metadata.assetIds`.
// Only extract explicit plural `assetIds` / `asset_ids` arrays (never singular `asset_id`
// or arbitrary URLs/logos inside `metadata`, and never on pending/failed/submitted objects).
fn visit_metadata_output_asset_ids<'a>(
    meta: &'a Value,
    submitted_ids: Option<&HashSet<String>>,
    visit: &mut impl FnMut(&'a str),
) {
    let Some(map) = meta.as_object() else { return };
    for key in [
        "assetIds", "asset_ids",
        "outputAssetIds", "output_asset_ids",
        "generatedAssetIds", "generated_asset_ids",
    ] {
        let Some(arr) = map.get(key).and_then(Value::as_array) else { continue };
        for item in arr {
            if let Some(s) = item.as_str() {
                if s.starts_with("asset_")
                    && s.len() > 8
                    && !s.contains(char::is_whitespace)
                    && !submitted_ids.is_some_and(|ids| ids.contains(s))
                {
                    visit(s);
                }
            }
        }
    }
}

enum AssetContext { Upload, Generation }

fn find_asset_id_in_json(val: &Value, context: AssetContext) -> Option<String> {
    let mut ids = Vec::new();
    collect_asset_ids(val, context, &HashSet::new(), &mut ids);
    ids.into_iter().next()
}

fn collect_asset_ids_from_json(val: &Value, submitted_ids: &HashSet<String>, out: &mut Vec<String>) {
    collect_asset_ids(val, AssetContext::Generation, submitted_ids, out);
}

// An output can be a single asset ID, an object with an id, or an array
// of either. Promotion and final extraction must recognize the same fields.
fn asset_field_context(name: &str, output_object: bool) -> (bool, bool) {
    let object = matches!(name, "output" | "outputs" | "image" | "images"
        | "asset" | "assets" | "result" | "results" | "items" | "generated")
        || (name == "data" && output_object);
    let scalar = object || (output_object && name == "id")
        || matches!(name, "imageassetid" | "imageassetids" | "assetid" | "assetids"
            | "outputassetid" | "outputassetids" | "resultassetid" | "resultassetids"
            | "generatedassetid" | "generatedassetids");
    (object, scalar)
}

fn collect_asset_ids(val: &Value, context: AssetContext, submitted_ids: &HashSet<String>, out: &mut Vec<String>) {
    let mut seen: HashSet<String> = out.iter().cloned().collect();
    let mut emit = |id: &str| {
        if seen.insert(id.to_owned()) { out.push(id.to_owned()); }
    };
    if matches!(context, AssetContext::Generation) {
        visit_json_outputs(val, None, submitted_ids, &HashSet::new(), &mut |event| {
            if let JsonSlot::AssetId(id) = event { emit(id); }
        });
        return;
    }

    // Upload replies can claim a bare id at the root of the raw wrapper.
    fn upload_ids(val: &Value, output: bool, scalar: bool, emit: &mut impl FnMut(&str)) {
        match val {
            Value::String(s) if scalar && s.starts_with("asset_") && s.len() > 8
                && !s.contains(char::is_whitespace) => emit(s),
            Value::Array(items) => {
                for item in items { upload_ids(item, output, scalar, emit); }
            }
            Value::Object(map) => {
                let output = output || matches!(val["type"].as_str(), Some("image" | "asset" | "output"))
                    || val["mimeType"].as_str().is_some_and(|mime| mime.starts_with("image/"));
                for (key, value) in map {
                    let name = normalized_output_key(key);
                    if name == "metadata" {
                        visit_metadata_output_asset_ids(value, None, emit);
                    } else if !matches!(output_field(&name, value), OutputField::Metadata | OutputField::Links)
                        && (name != "id" || !is_explicit_job_type(val))
                    {
                        let (object, scalar) = asset_field_context(&name, output);
                        upload_ids(value, object, scalar, emit);
                    }
                }
            }
            _ => {}
        }
    }
    let root = if val.get("text").is_some() { val.get("raw").unwrap_or(val) } else { val };
    upload_ids(root, true, false, &mut emit);
}

/// Converts and resizes any image (PNG/JPEG/WebP/GIF/BMP) into a guaranteed valid PNG at exact
/// `(target_w, target_h)` dimensions so masked selection placement (`assist.insertCandidate`) always succeeds.
pub fn fit_image_to_png_dimensions(
    check: crate::vision::Check<'_>,
    src: &Path,
    dst: &Path,
    target_w: u32,
    target_h: u32,
) -> Result<(), String> {
    fit_image_to_png_dimensions_with_mode(check, src, dst, target_w, target_h, ImageFit::Exact).map(|_| ())
}

#[derive(Clone, Copy, PartialEq)]
pub enum ImageFit {
    Exact,
    Contain,
    Cover,
    SmartMask,
}

pub fn fit_image_to_png_dimensions_with_mode(
    check: crate::vision::Check<'_>,
    src: &Path, dst: &Path, target_w: u32, target_h: u32, mode: ImageFit,
) -> Result<(u32, u32), String> {
    let mut w = target_w.clamp(1, 16384);
    let mut h = target_h.clamp(1, 16384);
    let img = match image::open(src) {
        Ok(img) => img,
        #[cfg(target_os = "macos")]
        Err(_) => {
            // Decode platform-only formats first so they follow the same fit rules.
            let mut temps = crate::TempFileGuard::default();
            let png = temps.path(&std::env::temp_dir(), "mcp-convert", "png");
            let out = crate::vision::command_output(check, crate::cli_command("/usr/bin/sips")
                .args(["-s", "format", "png"]).arg(src).arg("--out").arg(&png)).map_err(|e| format!("Failed converting generated image: {e}"))?;
            if !out.status.success() {
                return Err(format!("Image conversion failed: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            image::open(&png).map_err(|e| format!("Failed decoding converted image: {e}"))?
        }
        #[cfg(not(target_os = "macos"))]
        Err(e) => return Err(format!("Failed decoding image for resize: {e}")),
    };
    check()?;
    let (sw, sh) = (img.width(), img.height());
    if mode == ImageFit::Contain {
        // Cap automatic upscaling at 4.0x so standard 1024/1536 AI outputs still fill 6000x4000
        // canvases (~3.91x), while tiny 256x256 outputs never blow up 15x into blurred smears.
        const MAX_AI_UPSCALE: f64 = 4.0;
        let scale = (w as f64 / sw as f64).min(h as f64 / sh as f64).min(MAX_AI_UPSCALE);
        w = (sw as f64 * scale).round().max(1.0) as u32;
        h = (sh as f64 * scale).round().max(1.0) as u32;
    }
    // Cross multiplication keeps the 8% tolerance inclusive at both boundaries.
    let source = u64::from(sw) * u64::from(h);
    let target = u64::from(sh) * u64::from(w);
    let cover = mode == ImageFit::Cover
        || (mode == ImageFit::SmartMask && source.abs_diff(target) * 100 > target * 8);
    let pixels = if (sw, sh) == (w, h) {
        img.into_rgba8()
    } else if cover {
        // Uniform scale followed by a center crop to the captured mask bounds.
        img.resize_to_fill(w, h, image::imageops::FilterType::Lanczos3).into_rgba8()
    } else {
        img.resize_exact(w, h, image::imageops::FilterType::Lanczos3).into_rgba8()
    };
    check()?;
    crate::formats::write_rgba_png_checked(check, dst, w, h, pixels.as_raw())?;
    Ok((w, h))
}

#[cfg(test)]
fn invoke_mcp_tool(
    server: &McpServerConfig,
    tool_name: &str,
    arguments: Value,
    job_dir: &Path,
) -> Result<(Vec<McpOutputAsset>, String), String> {
    let cancel = AtomicBool::new(false);
    invoke_mcp_tool_with_progress(job_dir, &mut server.clone(), tool_name, arguments, job_dir, &cancel, |_| {})
        .map(|output| (output.assets, output.text_output))
}

/// A poll request is derived from the polling tool, independently of the
/// submission schema. Only the original Scenario pair has schema-less defaults.
struct PollTool {
    name: &'static str,
    id_key: &'static str,
    numeric: bool,
    wait: Option<(&'static str, Value)>,
    args: Value,
}

impl PollTool {
    fn discover(server: &McpServerConfig, submission: &Value) -> Vec<Self> {
        const NAMES: &[&str] = &[
            "jobs_wait", "job_get", "get_generations", "get_generation", "get_prediction",
            "predictions_get", "get_job", "poll_job", "check_job", "job_status", "get_status",
            "queue_status", "get_result", "get_task", "fetch_result",
        ];
        const IDS: &[&str] = &[
            "job_ids", "generation_ids", "prediction_ids", "ids", "job_id", "generation_id",
            "prediction_id", "request_id", "task_id", "id",
        ];
        let mut tools: Vec<_> = NAMES.iter().filter_map(|&name| {
            let tool = server.cached_tools.iter().find(|t| t.name == name)?;
            let props = &tool.input_schema["properties"];
            let legacy = props.as_object().is_none_or(|p| p.is_empty());
            let required = tool.input_schema["required"].as_array();
            let is_required = |k: &str| required.is_some_and(|keys| keys.iter().any(|v| v == k));
            let id_key = if legacy {
                match name {
                    "jobs_wait" => "job_ids",
                    "job_get" => "job_id",
                    _ => return None,
                }
            } else {
                IDS.iter().copied().filter(|k| props.get(*k).is_some())
                    .min_by_key(|k| !is_required(k))?
            };
            let id = &props[id_key];
            let id_type = if id_key.ends_with("ids") { &id["items"]["type"] } else { &id["type"] };
            let numeric = matches!(id_type.as_str(), Some("integer" | "number"))
                || id_type.as_array().is_some_and(|types| types.iter().any(|ty| ty == "integer" || ty == "number"));
            let wait = ["wait_seconds", "wait"].into_iter().find_map(|k| Some((k, props.get(k)?.clone())));
            let mut args = json!({});
            if legacy || props.get("response_format").is_some() {
                args["response_format"] = json!("json");
            }
            for key in ["team_id", "project_id"] {
                if props.get(key).is_some() || (legacy && (key == "team_id" || name == "jobs_wait")) {
                    if let Some(value) = submission[key].as_str().filter(|v| !v.trim().is_empty()) {
                        args[key] = json!(value);
                    }
                }
            }
            // Skip a tool requiring context we cannot supply (e.g. a queue name).
            if required.is_some_and(|keys| keys.iter().filter_map(Value::as_str).any(|k| {
                k != id_key && !wait.as_ref().is_some_and(|(key, _)| k == *key) && args.get(k).is_none()
            })) {
                return None;
            }
            Some(Self { name, id_key, numeric, wait, args })
        }).collect();
        tools.sort_by_key(|t| !(t.name == "jobs_wait" || t.wait.is_some()));
        tools
    }

    fn request(&self, jid: &str, remaining: Duration) -> Value {
        let mut args = self.args.clone();
        let id = if self.numeric {
            jid.parse::<i64>().map(Value::from).unwrap_or_else(|_| json!(jid))
        } else {
            json!(jid)
        };
        args[self.id_key] = if self.id_key.ends_with("ids") { json!([id]) } else { id };
        if let Some((key, ref schema)) = self.wait {
            let max = schema["maximum"].as_f64().unwrap_or(20.0);
            let seconds = remaining.as_secs_f64().min(max).max(1.0);
            args[key] = match schema["type"].as_str() {
                Some("boolean") => json!(true),
                Some("integer") => json!(seconds as u64),
                _ => json!(seconds),
            };
        }
        json!({"name": self.name, "arguments": args})
    }
}

// Inspect scoped JSON only. A neighboring job's retry hint must not delay this one.
fn poll_delay(value: &Value) -> Option<f64> {
    if let Some(items) = value.as_array() {
        return items.iter().find_map(poll_delay);
    }
    ["poll_after_seconds", "retry_after"].into_iter().find_map(|k| {
        let v = value.get(k)?;
        v.as_f64().or_else(|| v.as_str()?.trim().parse().ok())
            .filter(|seconds| seconds.is_finite() && *seconds >= 0.0)
    }).or_else(|| result_containers().find_map(|k| poll_delay(value.get(k)?)))
}

fn wait_for_next_poll(delay: Option<f64>, deadline: Instant, cancel: &AtomicBool) {
    let now = Instant::now();
    let seconds = delay.unwrap_or(2.0).min(deadline.saturating_duration_since(now).as_secs_f64());
    let wake = now + Duration::from_secs_f64(seconds);
    while !cancel.load(Ordering::SeqCst) {
        let remaining = wake.saturating_duration_since(Instant::now());
        if remaining.is_zero() { break; }
        thread::sleep(Duration::from_millis(100).min(remaining));
    }
}

fn invoke_mcp_tool_with_progress<F>(
    config_dir: &Path,
    server: &mut McpServerConfig,
    tool_name: &str,
    arguments: Value,
    job_dir: &Path,
    cancel_flag: &AtomicBool,
    on_stage: F,
) -> Result<McpToolOutput, String>
where
    F: FnMut(String),
{
    let timeout = Duration::from_secs(server.timeout_seconds.clamp(30, 600));
    invoke_mcp_tool_until(config_dir, server, tool_name, arguments, job_dir, cancel_flag, on_stage, timeout)
        .map_err(|err| sanitize_mcp_error(&err))
}

#[cfg(test)]
fn invoke_with_poll_timeout<F: FnMut(String)>(
    server: &McpServerConfig,
    tool_name: &str,
    arguments: Value,
    job_dir: &Path,
    cancel_flag: &AtomicBool,
    on_stage: F,
    poll_timeout: Duration,
) -> Result<McpToolOutput, String> {
    invoke_mcp_tool_until(job_dir, &mut server.clone(), tool_name, arguments, job_dir, cancel_flag, on_stage, poll_timeout)
}

fn invoke_mcp_tool_until<F>(
    config_dir: &Path,
    server: &mut McpServerConfig,
    tool_name: &str,
    arguments: Value,
    job_dir: &Path,
    cancel_flag: &AtomicBool,
    mut on_stage: F,
    poll_timeout: Duration,
) -> Result<McpToolOutput, String>
where
    F: FnMut(String),
{
    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Canceled by user".to_string());
    }
    let mut submitted_ids = HashSet::new();
    collect_submitted_ids(&arguments, &mut submitted_ids);
    let mut submitted_uris = HashSet::new();
    collect_submitted_uris(&arguments, &mut submitted_uris);
    // For local stdio tools, snapshot input file contents before invocation so an
    // in-place edit tool that genuinely overwrites its input file on disk is never
    // mistakenly dropped as an unmodified input echo.
    let mut pre_edit_local_files: Vec<(String, Vec<u8>)> = Vec::new();
    if server.transport == "stdio" {
        for uri in &submitted_uris {
            let local = uri.strip_prefix("file://").unwrap_or(uri.as_str());
            if (local.starts_with('/') || is_windows_drive_path(local))
                && !pre_edit_local_files.iter().any(|(p, _)| p == local)
            {
                if let Ok(meta) = fs::metadata(local) {
                    if meta.is_file() && meta.len() <= MAX_DOWNLOAD_BYTES as u64 {
                        if let Ok(bytes) = fs::read(local) {
                            pre_edit_local_files.push((local.to_owned(), bytes));
                        }
                    }
                }
            }
        }
    }
    // Keep the complete path spelling for prose, even after a changed file
    // stops being an input echo. Do not duplicate large submitted data URIs.
    let known_local_paths: HashSet<_> = submitted_uris.iter().filter(|s|
        s.starts_with('/') || s.starts_with("file://") || is_windows_drive_path(s)
    ).cloned().collect();
    let stdio_session: std::cell::RefCell<Option<StdioSession>> = std::cell::RefCell::new(None);
    let run_stdio = |server: &McpServerConfig, params: Value, timeout: Option<Duration>| -> Result<(String, Value), String> {
        let mut slot = stdio_session.borrow_mut();
        let was_reused = if let Some(sess) = slot.as_mut() {
            if sess.is_exited() {
                *slot = None;
                false
            } else {
                sess.calls_completed > 0
            }
        } else {
            false
        };
        if slot.is_none() {
            *slot = Some(StdioSession::spawn(server, timeout)?);
        }
        let res = slot.as_mut().unwrap().call("tools/call", params.clone(), timeout);
        match res {
            Ok(ok) => Ok(ok),
            Err(err) => {
                let transport_closed = slot.as_mut().is_some_and(StdioSession::is_exited)
                    || err.starts_with("MCP server exited before returning a response")
                    || err.starts_with("Failed writing MCP request:")
                    || err == "MCP stdio writer exited";
                if was_reused && transport_closed && !err.to_ascii_lowercase().contains("timed out") {
                    // One-shot stdio scripts that exit after handling a single call fall back
                    // cleanly to a fresh process, while long-lived servers keep in-memory state.
                    *slot = Some(StdioSession::spawn(server, timeout)?);
                    return slot.as_mut().unwrap().call("tools/call", params, timeout);
                }
                if transport_closed || err.to_ascii_lowercase().contains("timed out") {
                    *slot = None;
                }
                Err(err)
            }
        }
    };
    let params = json!({
        "name": tool_name,
        "arguments": arguments
    });
    let call = |server: &mut McpServerConfig, params, deadline: Option<Instant>| {
        if server.transport == "stdio" {
            run_stdio(server, params, deadline.map(|end| end.saturating_duration_since(Instant::now())))
        } else {
            run_http_exchange_with_oauth(config_dir, server, "tools/call", params, deadline)
                .map_err(HttpExchangeError::into_message)
        }
    };
    let (_, mut result) = call(server, params, None)?;

    if result.get("isError").and_then(Value::as_bool) == Some(true) {
        let msg = extract_plain_text(&result);
        return Err(if msg.is_empty() {
            format!("Tool '{tool_name}' reported an error")
        } else {
            sanitize_mcp_error(&msg)
        });
    }

    let mut output = McpToolOutput::default();
    let mut text_output = String::new();
    let mut asset_ids = Vec::new();
    let team_id = arguments.get("team_id").and_then(Value::as_str);
    let project_id = arguments.get("project_id").and_then(Value::as_str);
    let has_tool = |name: &str| server.cached_tools.iter().any(|tool| tool.name == name);
    let can_download = has_tool("asset_download");
    let can_cancel = has_tool("job_cancel");
    let poll_tools = PollTool::discover(server, &arguments);

    // Inspect all representations before extracting anything. A successful
    // transport wrapper may still contain a running job and its input image.
    let deadline = Instant::now() + poll_timeout;
    let mut failures = Vec::new();
    let mut completed_text = Vec::new();
    let mut seen_text = HashSet::new();
    let mut combine_captions = false;
    let mut seen_asset_ids = HashSet::new();
    let mut downloaded_asset_ids = HashSet::new();
    let mut next_file_idx = 0usize;
    let mut resolve_one_asset = |server: &mut McpServerConfig, aid: &str,
                                 existing_assets: usize,
                                 submitted_uris: &HashSet<String>,
                                 output: &mut McpToolOutput,
                                 failures: &mut Vec<String>,
                                 on_stage: &mut F,
                                 next_file_idx: &mut usize| -> Vec<McpOutputAsset> {
        if !can_download || existing_assets >= 4 || downloaded_asset_ids.len() >= 4
            || cancel_flag.load(Ordering::SeqCst)
        {
            return Vec::new();
        }
        if !downloaded_asset_ids.insert(aid.to_owned()) { return Vec::new(); }
        output.image_expected = true;
        on_stage("Downloading generated image…".to_string());
        if Instant::now() >= deadline {
            failures.push("MCP remote job timed out before asset download".into());
            return Vec::new();
        }
        let mut args = json!({"asset_id":aid, "format":"png", "response_format":"json"});
        if let Some(team) = team_id.filter(|s| !s.trim().is_empty()) { args["team_id"] = json!(team); }
        if let Some(project) = project_id.filter(|s| !s.trim().is_empty()) { args["project_id"] = json!(project); }
        let warn_before = output.warnings.len();
        let mut added = Vec::new();
        match call(server, json!({"name":"asset_download", "arguments":args}), Some(deadline)) {
            Ok((_, reply)) if reply["isError"] != true
                && !lifecycle_status(&reply).is_some_and(|s| failed_status(s) || pending_status(s)) => {
                if Instant::now() >= deadline {
                    failures.push("MCP remote job timed out during asset download".into());
                    return Vec::new();
                }
                // Two-pass source-ordered extraction: save inline/local PNGs first
                // so a trailing slow resource_link never discards a verified PNG,
                // while checking only PRECEDING slots against the 4-asset cap so a
                // trailing thumbnail never skips an earlier full-res URL.
                let dl_cap = 4usize.saturating_sub(existing_assets);
                let mut dl_slots = Vec::new();
                let mut dl_seen_urls = SeenUrls::new();
                let mut dl_seen_ids = HashSet::new();
                collect_ordered_slots_with_uris(&reply, None, &[], job_dir, server, &submitted_ids, submitted_uris, &known_local_paths,
                    &mut dl_seen_urls, &mut dl_seen_ids, false, output, &mut dl_slots, next_file_idx, dl_cap);
                let mut resolved: Vec<Option<McpOutputAsset>> = dl_slots.iter_mut().map(|slot| match slot {
                    OrderedSlot::Ready(asset) => asset.take(),
                    _ => None,
                }).collect();
                let mut dl_timed_out = false;
                let mut preceding = 0usize;
                for (slot_idx, slot) in dl_slots.into_iter().enumerate() {
                    if preceding >= dl_cap { break; }
                    if let OrderedSlot::RemoteUrl { url, structured_primary } = slot {
                        if Instant::now() >= deadline { dl_timed_out = true; break; }
                        if let Some(asset) = download_remote_slot(&url, structured_primary, job_dir, server, output, Some(deadline), next_file_idx) {
                            resolved[slot_idx] = Some(asset);
                        }
                        if Instant::now() >= deadline { dl_timed_out = true; break; }
                    }
                    if resolved[slot_idx].is_some() { preceding += 1; }
                }
                for asset in resolved.into_iter().flatten() {
                    if added.len() >= dl_cap {
                        let _ = fs::remove_file(&asset.path);
                        continue;
                    }
                    added.push(asset);
                }
                if dl_timed_out {
                    failures.push("MCP remote job timed out during asset download".into());
                } else if added.is_empty() && warn_before == output.warnings.len() {
                    output.warnings.push("Image download failed: asset_download returned no image".into());
                }
            }
            Ok(_) => output.warnings.push("Image download failed: asset_download reported an error".into()),
            Err(e) => {
                if Instant::now() >= deadline {
                    failures.push("MCP remote job timed out during asset download".into());
                } else {
                    output.warnings.push(format!("Image download failed: asset_download: {e}"));
                }
            }
        }
        added
    };

    let mut inspect = |server: &mut McpServerConfig, reply: &mut Value, polling: Option<&str>,
                       failures: &mut Vec<String>, on_stage: &mut F| -> Result<_, String> {
        if reply["isError"] == true {
            return Err(format!("Remote AI job query failed: {}", extract_plain_text(reply)));
        }
        // JSON text blocks belong to the envelope. Never inspect them as
        // independent successes after the provider rejected the whole reply.
        if let Some(status) = lifecycle_status(reply).filter(|s| failed_status(s)) {
            let id = job_owner(reply, false);
            let name = id.as_deref().or(polling).unwrap_or("unknown");
            let detail = extract_error_detail(reply).map(|s| format!(": {s}")).unwrap_or_default();
            return Err(format!("Remote AI job {name} ended with status '{status}'{detail}"));
        }
        // If a local stdio tool modified an input file in place on disk (either
        // synchronously or asynchronously before a poll completes), stop treating
        // that path as an unmodified input echo even under generic keys like `path`.
        for (local, before_bytes) in &pre_edit_local_files {
            if let Ok(after_bytes) = fs::read(local) {
                if after_bytes != *before_bytes {
                    submitted_uris.remove(local);
                    submitted_uris.remove(&format!("file://{local}"));
                }
            }
        }
        separate_failed_variants(reply, &submitted_ids, &submitted_uris, failures);
        let blocks = reply["content"].as_array().map(Vec::as_slice).unwrap_or_default();
        // A rejected block can name the owner of an earlier preview only
        // through a nested job. Normalize every block before selecting outputs.
        let text_slots = parse_content_text_slots(blocks, &submitted_ids);
        let mut job = RemoteJob::default();
        job.inspect_with_submitted(reply, false, &submitted_ids, false);
        let envelope_failures = job.failed_jobs.len();
        for slot in &text_slots {
            if let ContentTextSlot::Json(value, block_submitted) = slot {
                job.inspect_with_submitted(value, false, &submitted_ids, *block_submitted);
            }
        }
        for (index, ((id, status), detail)) in job.failed_jobs.iter().zip(&job.failed_details).enumerate() {
            let name = id.as_deref().or(polling).unwrap_or("unknown");
            let message = match detail {
                Some(d) if index >= envelope_failures && id.is_none() && polling.is_none() => d.clone(),
                Some(d) => format!("Remote AI job {name} ended with status '{status}': {d}"),
                None => format!("Remote AI job {name} ended with status '{status}'"),
            };
            if !failures.contains(&message) { failures.push(message); }
        }
        // An anonymous `created` / `submitted` reply (e.g. HTTP 201 Created) that already
        // attaches a non-echoed output image/asset is a synchronous completion, not an
        // unpollable pending job.
        if polling.is_none()
            && job.failed_jobs.is_empty()
            && job.ids.is_empty()
            && !job.pending_jobs.is_empty()
            && job.pending_jobs.iter().all(|(id, s)| id.is_none() && is_soft_submit_status(s))
            && reply_has_direct_output(reply, blocks, &text_slots, server, &submitted_ids, &submitted_uris)
        {
            job.pending_jobs.clear();
        }
        let pending = job.pending(polling).map(|(_, status)| status.to_owned());
        let delay = polling.and_then(|_| poll_delay(reply).or_else(|| {
            text_slots.iter().find_map(|slot| match slot {
                ContentTextSlot::Json(value, false) => poll_delay(value),
                _ => None,
            })
        }));
        if polling.is_some() && (pending.is_some() || !job.failed_jobs.is_empty()) {
            return Ok((Vec::new(), pending, !job.failed_jobs.is_empty(), delay));
        }
        let mut pending_ids = if polling.is_none() {
            job.submission_pending_ids_with_uris(&submitted_ids, &submitted_uris, failures)
        } else {
            Vec::new()
        };
        let non_terminal: HashSet<&str> = job.pending_jobs.iter().filter_map(|(id, _)| id.as_deref())
            .chain(job.failed_jobs.iter().filter_map(|(id, _)| id.as_deref()))
            .chain(pending_ids.iter().map(String::as_str))
            .collect();
        let mut completed = Vec::new();
        let mixed = pending.is_some() || !pending_ids.is_empty() || !job.failed_jobs.is_empty();
        if mixed {
            let named = job.completed_payload_ids.iter()
                .zip(&job.completed_payload_submitted)
                .zip(&job.completed_payloads)
                .filter_map(|((cid, &block_sub), &value)| {
                    (!block_sub && !non_terminal.contains(cid.as_ref())).then_some(std::ptr::from_ref(value))
                }).collect();
            collect_mixed_variants(reply, &named, &submitted_ids, &submitted_uris, true, &mut completed);
            let allow_anonymous = !lifecycle_status(reply).is_some_and(pending_status)
                && text_slots.iter().filter(|slot| matches!(slot, ContentTextSlot::Json(_, false))).count() > 1;
            for slot in &text_slots {
                if let ContentTextSlot::Json(value, false) = slot {
                    // A whole anonymous JSON block is also a sibling variant.
                    if allow_anonymous && anonymous_variant(value, &submitted_ids)
                        && object_has_direct_output(value, &submitted_ids, &submitted_uris)
                    {
                        completed.push(value.clone());
                    } else {
                        collect_mixed_variants(value, &named, &submitted_ids, &submitted_uris, true, &mut completed);
                    }
                }
            }
        }
        let terminal = job.completed_ids.iter().any(|id| id.as_deref() == polling)
            && !polling.is_some_and(|p| non_terminal.contains(p));
        let assets_before = output.assets.len();
        let (source, values): (&Value, &[Value]) = if mixed { (&Value::Null, &completed) } else { (reply, &[]) };
        let limit = (polling.is_some() || !pending_ids.is_empty()).then_some(deadline);
        // Phase 1 (zero network, exact source order): walk reply/completed records
        // in true source order (interleaving JSON text blocks, native blocks, URLs,
        // and asset IDs) and materialize every instant local/inline PNG immediately.
        let mut seen_urls = SeenUrls::new();
        let mut seen_ids = HashSet::new();
        let expired = || limit.is_some_and(|end| Instant::now() >= end);
        let timeout = "MCP remote job timed out during image retrieval";
        let mut slots: Vec<OrderedSlot> = Vec::new();
        let mut timed_out = expired();
        let cap = 8usize.saturating_sub(output.assets.len());
        if !timed_out {
            if !source.is_null() {
                collect_ordered_slots_with_uris(source, Some(&text_slots), &[], job_dir, server, &submitted_ids, &submitted_uris, &known_local_paths,
                    &mut seen_urls, &mut seen_ids, true, &mut output, &mut slots, &mut next_file_idx, cap);
            } else {
                collect_ordered_slots_with_uris(&Value::Null, None, values, job_dir, server, &submitted_ids, &submitted_uris, &known_local_paths,
                    &mut seen_urls, &mut seen_ids, true, &mut output, &mut slots, &mut next_file_idx, cap);
            }
            // Phase 2 (network, per-slot deadline guarded — preserves both local PNGs and source order;
            // only PRECEDING materialized slots count toward the output cap so earlier full-res URLs
            // are never skipped by trailing thumbnails and trailing URLs past cap are never fetched):
            let mut resolved: Vec<Vec<McpOutputAsset>> = slots.iter_mut().map(|slot| match slot {
                OrderedSlot::Ready(asset) => asset.take().into_iter().collect(),
                _ => Vec::new(),
            }).collect();
            let mut preceding = 0usize;
            for (slot_idx, slot) in slots.into_iter().enumerate() {
                match slot {
                    OrderedSlot::Ready(_) => {}
                    OrderedSlot::RemoteUrl { url, structured_primary } => {
                        if preceding < cap {
                            if expired() { timed_out = true; break; }
                            if let Some(asset) = download_remote_slot(&url, structured_primary, job_dir, server, &mut output, limit, &mut next_file_idx) {
                                resolved[slot_idx].push(asset);
                            }
                            if expired() { timed_out = true; break; }
                        }
                    }
                    OrderedSlot::AssetId(aid) => {
                        if expired() { timed_out = true; break; }
                        if seen_asset_ids.insert(aid.clone()) { asset_ids.push(aid.clone()); }
                        if preceding < cap {
                            let dl = resolve_one_asset(server, &aid, output.assets.len() + preceding, &submitted_uris, &mut output, failures, on_stage, &mut next_file_idx);
                            resolved[slot_idx] = dl;
                            if expired() { timed_out = true; break; }
                        }
                    }
                }
                preceding += resolved[slot_idx].len();
            }
            // Phase 3: emit materialized assets in exact original source order,
            // removing any displaced trailing local thumbnails from disk.
            for mut asset in resolved.into_iter().flatten() {
                if output.assets.len() >= 8 {
                    let _ = fs::remove_file(&asset.path);
                    continue;
                }
                asset.index = output.assets.len();
                output.assets.push(asset);
            }
        }
        if timed_out && !failures.iter().any(|f| f.contains("timed out")) {
            failures.push(timeout.into());
        }
        // Only explicit completed text is a surviving output. Transport
        // acknowledgements, error messages, and stale copies of pending/failed
        // jobs do not turn a failure into success.
        for (cid, &value) in job.completed_payload_ids.iter().zip(&job.completed_payloads) {
            if non_terminal.contains(cid.as_ref()) { continue; }
            if let Some(text) = completed_job_text_for(value, Some(cid.as_ref())) {
                if seen_text.insert(text.to_owned()) {
                    completed_text.push(text.to_owned());
                }
            }
        }
        // A per-reply ID can settle this job even if another job already
        // returned it. Deduplication only governs download and publication.
        let has_output = assets_before != output.assets.len() || !seen_ids.is_empty();
        if polling.is_none() && !mixed && !has_output {
            if let Some(id) = job.ids.first() {
                if !job.completed_ids.iter().any(|c| c.as_deref() == Some(id.as_ref())) {
                    pending_ids.push(id.as_ref().to_owned());
                }
            }
        }
        // Raw reply text is safe only when the entire reply survived inspection.
        // For a mixed submit, only the per-job captions and assets above qualify.
        let done = terminal || has_output;
        // Keep a complete text-JSON response intact when it already carries
        // the captions and IDs. Mixed records and structured captions instead
        // need assembly from their individually verified outputs.
        combine_captions |= !completed_text.is_empty()
            && (mixed || reply.get("structuredContent").is_some() || !text_output.is_empty());
        if !mixed && pending_ids.is_empty() && (polling.is_none() || done) {
            if !has_output && !submitted_object(reply, &submitted_ids) {
                if let Some(caption) = structured_output(reply)
                    .filter(|v| !submitted_object(v, &submitted_ids)).and_then(reply_caption)
                {
                    if seen_text.insert(caption.to_owned()) { completed_text.push(caption.to_owned()); }
                }
            }
            let split = text_slots.iter().any(|s| matches!(s, ContentTextSlot::ConsumedFragment(_)));
            let unresolved = !can_download && !seen_ids.is_empty();
            for (block, slot) in blocks.iter().zip(&text_slots) {
                let raw = block["text"].as_str().unwrap_or_default().trim();
                let text = match slot {
                    ContentTextSlot::Json(value, false) => {
                        let caption = (!has_output && !submitted_object(value, &submitted_ids))
                            .then(|| reply_caption(value)).flatten();
                        match caption {
                            Some(text) => text.to_owned(),
                            None if split => value.to_string(),
                            None => raw.to_owned(),
                        }
                    }
                    ContentTextSlot::Prose if !submitted_object(block, &submitted_ids) => {
                        if unresolved && !raw.is_empty() && seen_text.insert(raw.to_owned()) {
                            completed_text.push(raw.to_owned());
                        }
                        raw.to_owned()
                    }
                    _ => continue,
                };
                if !text.is_empty() {
                    if !text_output.is_empty() { text_output.push('\n'); }
                    text_output.push_str(&text);
                }
            }
        }
        Ok((pending_ids, pending, done, delay))
    };

    let (pending_ids, pending, _, _) = inspect(server, &mut result, None, &mut failures, &mut on_stage)?;
    for (index, jid) in pending_ids.iter().enumerate() {
        let Some(mut tool) = poll_tools.first() else {
            failures.push(format!("MCP remote job {jid} is pending without a polling tool"));
            continue;
        };
        let mut last_status = pending.clone().unwrap_or_else(|| "unknown".into());
        on_stage("Waiting for AI model to finish…".to_string());
        loop {
            if cancel_flag.load(Ordering::SeqCst) {
                if can_cancel {
                    let mut args = json!({});
                    if let Some(team) = team_id.filter(|s| !s.trim().is_empty()) {
                        args["team_id"] = json!(team);
                    }
                    for pending_id in &pending_ids[index..] {
                        if Instant::now() >= deadline { break; }
                        args["job_id"] = json!(pending_id);
                        let _ = call(server, json!({"name":"job_cancel", "arguments":args}), Some(deadline));
                    }
                }
                return Err("Canceled by user".into());
            }
            if Instant::now() >= deadline {
                failures.push(format!("MCP remote job timed out before completion (last status: {last_status})"));
                break;
            }
            let exchange = call(server, tool.request(jid, deadline.saturating_duration_since(Instant::now())), Some(deadline));
            let mut delay = None;
            if Instant::now() >= deadline {
                failures.push(format!("MCP remote job timed out before completion (last status: {last_status})"));
                break;
            }
            match exchange {
                Ok((_, mut reply)) => {
                    scope_poll_reply_with_submitted(&mut reply, jid, &submitted_ids);
                    let (_, pending, done, retry) = match inspect(server, &mut reply, Some(jid), &mut failures, &mut on_stage) {
                        Ok(result) => result,
                        Err(err) => { failures.push(format!("{err} (job {jid})")); break; }
                    };
                    if Instant::now() >= deadline {
                        failures.push(format!("MCP remote job timed out before completion ({jid})"));
                        break;
                    }
                    if done { break; }
                    delay = retry;
                    if let Some(status) = pending { last_status = status; }
                }
                Err(err) if server.transport != "stdio" => {
                    failures.push(format!("Remote AI job query failed: {err} (job {jid})"));
                    break;
                }
                Err(_) => {} // Preserve stdio fallback to job_get.
            }
            if tool.name == "jobs_wait" {
                if let Some(get) = poll_tools.iter().find(|t| t.name == "job_get") {
                    tool = get;
                    if delay.is_none() { continue; }
                }
            }
            wait_for_next_poll(delay, deadline, cancel_flag);
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        return Err("Canceled by user".to_string());
    }

    let unresolved_output = !asset_ids.is_empty() && !can_download;
    if !failures.is_empty() && output.assets.is_empty() && !unresolved_output && completed_text.is_empty() {
        return Err(failures.join("; "));
    }
    let append_missing_asset_ids = |text_out: &mut String, ids: &[String]| {
        // Tokenize once in O(|text_out| + |ids|) so prefix collisions (like
        // `asset_final_B_preview`) never mask `asset_final_B`, legitimate prose
        // is preserved, and large ID lists never incur quadratic scans.
        let tokens: HashSet<&str> = text_out
            .split(|c: char| {
                c.is_whitespace()
                    || matches!(c, '"' | '\'' | ',' | ';' | '(' | ')' | '[' | ']' | '{' | '}' | '<' | '>')
            })
            .map(|t| t.trim_end_matches(['.', ':', '!']))
            .filter(|t| !t.is_empty())
            .collect();
        let missing: Vec<&str> = ids.iter().map(String::as_str).filter(|id| !tokens.contains(id)).collect();
        if !missing.is_empty() {
            let joined = missing.join("\n");
            if text_out.trim().is_empty() {
                *text_out = joined;
            } else {
                text_out.push('\n');
                text_out.push_str(&joined);
            }
        }
    };
    if !completed_text.is_empty() && (!failures.is_empty() || text_output.is_empty()
        || (output.assets.is_empty() && (!unresolved_output || combine_captions)))
    {
        text_output = completed_text.join("\n");
        output.image_expected = false;
    }
    if unresolved_output {
        append_missing_asset_ids(&mut text_output, &asset_ids);
        output.image_expected = false;
    }
    output.warnings.extend(failures.into_iter().map(|error| format!("Partial failure: {error}")));
    let trimmed_text = text_output.trim();
    let has_plain_prose = !trimmed_text.is_empty() && serde_json::from_str::<Value>(trimmed_text).is_err();
    if output.assets.is_empty() && !unresolved_output && output.warnings.is_empty() && output.mentioned_image {
        output.warnings.push("The reply mentioned an image, but no new image could be imported.".into());
    }
    if output.assets.is_empty()
        && !unresolved_output
        && completed_text.is_empty()
        && output.warnings.is_empty()
        && !has_plain_prose
    {
        output.warnings.push("MCP tool completed without returning any recognizable image or text output".into());
    }
    output.text_output = text_output;
    Ok(output)
}

/// Builds an augmented PATH using platform-native separators (`;` on Windows, `:` on Unix)
/// so Finder-launched macOS .app bundles can resolve npx/node/uvx/python3.
fn augmented_path() -> std::ffi::OsString {
    let mut dirs: Vec<PathBuf> = Vec::new();
    #[cfg(unix)]
    {
        dirs.push(PathBuf::from("/opt/homebrew/bin"));
        dirs.push(PathBuf::from("/opt/homebrew/sbin"));
        dirs.push(PathBuf::from("/usr/local/bin"));
        if let Ok(home) = std::env::var("HOME") {
            if !home.is_empty() {
                dirs.push(PathBuf::from(format!("{home}/.local/bin")));
                dirs.push(PathBuf::from(format!("{home}/.cargo/bin")));
                dirs.push(PathBuf::from(format!("{home}/.bun/bin")));
                dirs.push(PathBuf::from(format!("{home}/.volta/bin")));
            }
        }
    }
    if let Some(existing) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

/// Minimal safe baseline environment allowlist passed to spawned stdio MCP servers so parent
/// shell secrets (`AWS_*`, `OPENAI_API_KEY`, `GITHUB_TOKEN`, etc.) are never leaked automatically.
const STDIO_SAFE_ENV_KEYS: &[&str] = &[
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "USER",
    "LOGNAME",
    "USERNAME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "XDG_DATA_HOME",
];

#[cfg(windows)]
fn resolve_stdio_program(command: &str, path: &std::ffi::OsStr) -> PathBuf {
    let cmd = Path::new(command);
    if cmd.extension().is_some() {
        return cmd.to_owned();
    }
    let pathext = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT".into());
    let dirs = if cmd.components().count() > 1 {
        vec![PathBuf::new()]
    } else {
        std::env::split_paths(path).filter(|dir| dir.is_absolute()).collect()
    };
    for dir in dirs {
        for ext in pathext.split(';').map(|s| s.trim().to_ascii_lowercase()) {
            if matches!(ext.as_str(), ".exe" | ".cmd" | ".bat" | ".com") {
                let candidate = dir.join(cmd).with_extension(&ext[1..]);
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }
    cmd.to_owned()
}

struct StdioSession {
    child: std::process::Child,
    req_tx: Option<std::sync::mpsc::SyncSender<(Value, Instant)>>,
    write_res_rx: std::sync::mpsc::Receiver<Result<(), String>>,
    stdout_rx: std::sync::mpsc::Receiver<String>,
    stderr_buf: Arc<Mutex<String>>,
    next_id: u64,
    server_info: String,
    configured_timeout: Duration,
    calls_completed: usize,
}

impl StdioSession {
    fn spawn(server: &McpServerConfig, timeout: Option<Duration>) -> Result<Self, String> {
        let configured = Duration::from_secs(server.timeout_seconds.clamp(10, 600));
        let deadline = Instant::now() + timeout.map_or(configured, |budget| budget.min(configured));
        if server.command.trim().is_empty() {
            return Err("stdio MCP server requires a non-empty command".to_string());
        }

        let path = augmented_path();
        #[cfg(windows)]
        let mut cmd = {
            let search = server.env.iter().find(|(k, _)| k.eq_ignore_ascii_case("PATH"))
                .map(|(_, v)| std::ffi::OsStr::new(v)).unwrap_or(path.as_os_str());
            // Give Command the actual extension so Rust handles batch argument escaping.
            crate::cli_command(resolve_stdio_program(&server.command, search))
        };
        #[cfg(not(windows))]
        let mut cmd = crate::cli_command(&server.command);
        cmd.env_clear();
        for key in STDIO_SAFE_ENV_KEYS {
            if let Some(val) = std::env::var_os(key) {
                cmd.env(key, val);
            }
        }
        cmd.args(&server.args)
            .env("PATH", path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (k, v) in &server.env {
            cmd.env(k, v);
        }

        if Instant::now() >= deadline { return Err("Timed out before MCP launch".into()); }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start '{}': {e}", server.command))?;

        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to open MCP server stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to open MCP server stdout".to_string())?;
        let stderr = child.stderr.take();

        // Drain stderr completely in background so long-lived stateful servers never deadlock on a full stderr pipe
        let stderr_buf = Arc::new(Mutex::new(String::new()));
        let stderr_arc = Arc::clone(&stderr_buf);
        if let Some(err_stream) = stderr {
            thread::spawn(move || {
                let reader = BufReader::new(err_stream);
                for line in reader.lines().flatten() {
                    if let Ok(mut g) = stderr_arc.lock() {
                        if g.len() < 4096 {
                            g.push_str(&line);
                            g.push('\n');
                        }
                    }
                }
            });
        }

        let (stdout_tx, stdout_rx) = std::sync::mpsc::channel::<String>();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().flatten() {
                if stdout_tx.send(line).is_err() {
                    break;
                }
            }
        });

        // Dedicated writer thread keeps pipe writes off the supervisor so a peer
        // that never drains stdin can still be killed and reaped on deadline.
        let (req_tx, req_rx) = std::sync::mpsc::sync_channel::<(Value, Instant)>(1);
        let (write_res_tx, write_res_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
        thread::spawn(move || {
            while let Ok((request, write_deadline)) = req_rx.recv() {
                let res = if Instant::now() >= write_deadline {
                    Err("Timed out writing MCP request".into())
                } else {
                    writeln!(stdin, "{request}")
                        .and_then(|_| stdin.flush())
                        .map_err(|err| format!("Failed writing MCP request: {err}"))
                };
                if write_res_tx.send(res).is_err() {
                    break;
                }
            }
        });

        let mut session = Self {
            child,
            req_tx: Some(req_tx),
            write_res_rx,
            stdout_rx,
            stderr_buf,
            next_id: 2,
            server_info: String::new(),
            configured_timeout: configured,
            calls_completed: 0,
        };

        let init_res = (|| -> Result<Value, String> {
            session.send_json(json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"protocolVersion":"2025-03-26", "capabilities":{},
                    "clientInfo":{"name":"NeuralChroma","version":env!("NC_APP_VERSION")}}
            }), deadline)?;
            let init = read_jsonrpc_response(&session.stdout_rx, 1, deadline)?;
            session.send_json(json!({"jsonrpc":"2.0","method":"notifications/initialized","params":{}}), deadline)?;
            Ok(init)
        })();
        match init_res {
            Ok(_) if Instant::now() >= deadline => {
                session.kill_and_reap();
                Err(session.with_stderr("Timed out waiting for MCP server response".into()))
            }
            Ok(init) => {
                session.server_info = format_server_info(&init);
                Ok(session)
            }
            Err(err) => {
                session.kill_and_reap();
                Err(session.with_stderr(err))
            }
        }
    }

    fn is_exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    fn send_json(&mut self, request: Value, deadline: Instant) -> Result<(), String> {
        let Some(tx) = self.req_tx.as_ref() else {
            return Err("MCP stdio session closed".into());
        };
        if Instant::now() >= deadline {
            return Err("Timed out writing MCP request".into());
        }
        tx.send((request, deadline)).map_err(|_| "MCP stdio writer exited".to_string())?;
        let rem = deadline.saturating_duration_since(Instant::now());
        match self.write_res_rx.recv_timeout(rem) {
            Ok(res) => res,
            Err(_) => Err("Timed out writing MCP request".into()),
        }
    }

    fn call(&mut self, method: &str, params: Value, timeout: Option<Duration>) -> Result<(String, Value), String> {
        let deadline = Instant::now() + timeout.map_or(self.configured_timeout, |b| b.min(self.configured_timeout));
        let id = self.next_id;
        self.next_id += 1;
        let call_res = (|| -> Result<Value, String> {
            self.send_json(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}), deadline)?;
            read_jsonrpc_response(&self.stdout_rx, id, deadline)
        })();
        match call_res {
            Ok(_) if Instant::now() >= deadline => {
                self.kill_and_reap();
                Err(self.with_stderr("Timed out waiting for MCP server response".into()))
            }
            Ok(response) => {
                self.calls_completed += 1;
                Ok((self.server_info.clone(), response))
            }
            Err(err) => {
                if err.to_ascii_lowercase().contains("timed out") {
                    self.kill_and_reap();
                }
                Err(self.with_stderr(err))
            }
        }
    }

    fn with_stderr(&self, err: String) -> String {
        let err_tail = self.stderr_buf
            .lock()
            .map(|g| g.trim().to_string())
            .unwrap_or_default();
        if err_tail.is_empty() {
            err
        } else {
            format!("{err} (stderr: {err_tail})")
        }
    }

    fn kill_and_reap(&mut self) {
        self.req_tx = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for StdioSession {
    fn drop(&mut self) {
        self.req_tx = None;
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn run_stdio_exchange(
    server: &McpServerConfig,
    method: &str,
    params: Value,
    timeout: Option<Duration>,
) -> Result<(String, Value), String> {
    let configured = Duration::from_secs(server.timeout_seconds.clamp(10, 600));
    let deadline = Instant::now() + timeout.map_or(configured, |budget| budget.min(configured));
    let mut session = StdioSession::spawn(server, timeout)?;
    let remaining = Some(deadline.saturating_duration_since(Instant::now()));
    session.call(method, params, remaining)
}

fn read_jsonrpc_response(
    rx: &std::sync::mpsc::Receiver<String>,
    expected_id: u64,
    deadline: Instant,
) -> Result<Value, String> {
    loop {
        let now = Instant::now();
        if now >= deadline {
            return Err("Timed out waiting for MCP server response".to_string());
        }
        let rem = deadline - now;
        match rx.recv_timeout(rem) {
            Ok(line) => {
                let trimmed = line.trim();
                if !trimmed.starts_with('{') {
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };
                if val.get("id").and_then(Value::as_u64) != Some(expected_id) {
                    continue;
                }
                if let Some(err) = val.get("error") {
                    let msg = err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("MCP JSON-RPC error");
                    return Err(msg.to_string());
                }
                return Ok(val.get("result").cloned().unwrap_or(Value::Null));
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                return Err("Timed out waiting for MCP server response".to_string());
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                return Err("MCP server exited before returning a response".to_string());
            }
        }
    }
}

#[derive(Debug)]
pub(crate) enum HttpExchangeError {
    Unauthorized {
        status: u16,
        www_authenticate: Option<String>,
        preview: String,
    },
    Other(String),
}

impl HttpExchangeError {
    fn into_message(self) -> String {
        match self {
            HttpExchangeError::Unauthorized { status, preview, .. } => {
                if preview.is_empty() {
                    format!("HTTP {status} Unauthorized — please sign in or update your API key.")
                } else {
                    format!("HTTP {status} Unauthorized: {preview}")
                }
            }
            HttpExchangeError::Other(m) => m,
        }
    }
}

pub(crate) fn effective_headers(server: &McpServerConfig) -> HashMap<String, String> {
    let mut map = server.headers.clone();
    let has_auth = map
        .keys()
        .any(|k| k.trim().eq_ignore_ascii_case("authorization"));
    if !has_auth {
        if let Some(tok) = server
            .oauth
            .as_ref()
            .and_then(|o| o.access_token.as_deref())
            .filter(|t| !t.trim().is_empty())
        {
            map.insert("Authorization".to_string(), format!("Bearer {}", tok.trim()));
        }
    }
    map
}

fn remaining_http(deadline: Instant) -> Result<Duration, String> {
    deadline.checked_duration_since(Instant::now()).filter(|d| !d.is_zero())
        .ok_or_else(|| "MCP HTTP deadline expired".to_owned())
}

// Each attempt initializes a new MCP session with the current credentials.
// Only an explicit 401 is safe to replay, including for paid submissions.
fn run_http_exchange_with_oauth(
    config_dir: &Path,
    server: &mut McpServerConfig,
    method: &str,
    params: Value,
    deadline: Option<Instant>,
) -> Result<(String, Value), HttpExchangeError> {
    use crate::mcp_auth::maybe_refresh_oauth_token;

    let attempt = |server: &McpServerConfig, params| {
        let configured = Duration::from_secs(server.timeout_seconds.clamp(10, 600));
        let end = Instant::now() + configured;
        let end = deadline.map_or(end, |limit| limit.min(end));
        let server = server.clone();
        let method = method.to_owned();
        http_with_deadline(end, move || http_exchange_until(&server, &method, params, end))
    };
    maybe_refresh_oauth_token(config_dir, server, false);
    let can_refresh = server.oauth.as_ref().and_then(|o| o.refresh_token.as_deref())
        .is_some_and(|token| !token.trim().is_empty());
    if !can_refresh {
        return attempt(server, params);
    }
    match attempt(server, params.clone()) {
        Err(HttpExchangeError::Unauthorized { status: 401, .. })
            if maybe_refresh_oauth_token(config_dir, server, true) =>
        {
            attempt(server, params)
        }
        result => result,
    }
}

// OS DNS resolution is synchronous and can outlive socket timeouts. Never
// join a blocked resolver on the polling thread or grant a fresh budget.
fn http_with_deadline<T: Send + 'static>(
    deadline: Instant,
    exchange: impl FnOnce() -> Result<T, HttpExchangeError> + Send + 'static,
) -> Result<T, HttpExchangeError> {
    remaining_http(deadline).map_err(HttpExchangeError::Other)?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || { let _ = tx.send(exchange()); });
    let result = rx.recv_timeout(remaining_http(deadline).map_err(HttpExchangeError::Other)?)
        .map_err(|_| HttpExchangeError::Other("MCP HTTP deadline expired".into()))?;
    remaining_http(deadline).map_err(HttpExchangeError::Other)?;
    result
}

fn http_exchange_until(
    server: &McpServerConfig,
    method: &str,
    params: Value,
    deadline: Instant,
) -> Result<(String, Value), HttpExchangeError> {
    let url = server.url.trim();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(HttpExchangeError::Other(
            "HTTP MCP server URL must start with https:// or http://".to_string(),
        ));
    }

    let headers = effective_headers(server);
    let allow_priv = server.allow_private_network;

    // Explicit legacy HTTP+SSE endpoints (e.g. https://mcp.replicate.com/sse)
    if url.trim_end_matches('/').ends_with("/sse") {
        return run_legacy_sse_exchange(url, &headers, method, params, deadline, allow_priv);
    }

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": { "name": "NeuralChroma", "version": env!("NC_APP_VERSION") }
        }
    });

    let init_res = http_post_jsonrpc_detailed(url, &headers, None, &init_req, 1, deadline, allow_priv);
    let (init_val, session_id) = match init_res {
        Ok(v) => v,
        Err(HttpExchangeError::Other(msg))
            if msg.starts_with("HTTP 405 ") || msg.starts_with("HTTP 404 ") =>
        {
            // Fallback to legacy HTTP+SSE GET stream if server rejects Streamable HTTP POST
            return run_legacy_sse_exchange(url, &headers, method, params, deadline, allow_priv);
        }
        Err(e) => return Err(e),
    };
    let server_info = format_server_info(&init_val);

    notify_http_initialized(url, url, &headers, session_id.as_deref(), deadline, allow_priv)?;

    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params
    });
    let (call_val, _) = http_post_jsonrpc_detailed(
        url,
        &headers,
        session_id.as_deref(),
        &call_req,
        2,
        deadline,
        allow_priv,
    )?;
    Ok((server_info, call_val))
}

/// Legacy MCP HTTP+SSE transport (`GET /sse` -> `event: endpoint` -> POST JSON-RPC messages).
fn run_legacy_sse_exchange(
    sse_url: &str,
    headers: &HashMap<String, String>,
    method: &str,
    params: Value,
    deadline: Instant,
    allow_private_network: bool,
) -> Result<(String, Value), HttpExchangeError> {
    let mut chain = OutboundChain::new_ex(sse_url, Some(sse_url), allow_private_network)
        .map_err(HttpExchangeError::Other)?;
    let stream = loop {
        let remaining = remaining_http(deadline).map_err(HttpExchangeError::Other)?;
        let agent = chain.agent().map_err(HttpExchangeError::Other)?
            .timeout(remaining)
            .timeout_connect(remaining)
            .timeout_read(remaining)
            .timeout_write(remaining)
            .build();
        let req = agent.get(chain.target.as_str()).set("Accept", "text/event-stream");
        match set_request_headers(req, headers).call() {
            Ok(r) if matches!(r.status(), 301 | 302 | 303 | 307 | 308) => {
                let location = r.header("location")
                    .ok_or_else(|| HttpExchangeError::Other("Missing SSE redirect location".into()))?;
                chain.redirect(location, false).map_err(HttpExchangeError::Other)?;
            }
            result => break result,
        }
    };
    let sse_url = chain.target.as_str();

    let response = match stream {
        Ok(r) if (300..400).contains(&r.status()) => {
            return Err(HttpExchangeError::Other("Refusing SSE stream redirect".into()));
        }
        Ok(r) => r,
        Err(ureq::Error::Status(status, r)) if status == 401 || status == 403 => {
            let www_auth = r.header("www-authenticate").map(|s| s.to_string());
            let body = read_ureq_response_string(r, 1024 * 1024).unwrap_or_default();
            return Err(HttpExchangeError::Unauthorized {
                status,
                www_authenticate: www_auth,
                preview: body.chars().take(240).collect(),
            });
        }
        Err(ureq::Error::Status(status, r)) => {
            let body = read_ureq_response_string(r, 1024 * 1024).unwrap_or_default();
            return Err(HttpExchangeError::Other(format!(
                "HTTP {status} opening SSE stream: {}",
                body.chars().take(240).collect::<String>()
            )));
        }
        Err(ureq::Error::Transport(e)) => {
            return Err(HttpExchangeError::Other(format!("Cannot open SSE stream: {e}")));
        }
    };

    enum SseEvent {
        Endpoint(String),
        Message(Value),
    }

    let stop_reader = Arc::new(AtomicBool::new(false));
    let stop_for_thread = Arc::clone(&stop_reader);
    let (tx, rx) = std::sync::mpsc::channel::<SseEvent>();
    thread::spawn(move || {
        let mut reader = BufReader::new(response.into_reader());
        let mut line = String::new();
        let mut cur_event = String::new();
        let mut cur_data: Vec<String> = Vec::new();
        while !stop_for_thread.load(Ordering::SeqCst) {
            line.clear();
            let Ok(n) = reader.read_line(&mut line) else {
                break;
            };
            if n == 0 {
                break;
            }
            let trimmed = line.trim_end_matches(['\r', '\n']);
            if trimmed.is_empty() {
                if !cur_data.is_empty() {
                    let payload = cur_data.join("\n");
                    if cur_event == "endpoint" {
                        let _ = tx.send(SseEvent::Endpoint(payload.trim().to_string()));
                    } else if let Ok(val) = serde_json::from_str::<Value>(payload.trim()) {
                        let _ = tx.send(SseEvent::Message(val));
                    }
                    cur_data.clear();
                }
                cur_event.clear();
                continue;
            }
            if let Some(ev) = trimmed.strip_prefix("event:") {
                cur_event = ev.trim().to_string();
            } else if let Some(d) = trimmed.strip_prefix("data:") {
                cur_data.push(d.trim_start().to_string());
            }
        }
    });

    let endpoint_deadline = deadline.min(Instant::now() + Duration::from_secs(15));

    let post_url = loop {
        let now = Instant::now();
        if now >= endpoint_deadline {
            stop_reader.store(true, Ordering::SeqCst);
            return Err(HttpExchangeError::Other(
                "Timed out waiting for SSE session endpoint".to_string(),
            ));
        }
        match rx.recv_timeout(endpoint_deadline - now) {
            Ok(SseEvent::Endpoint(ep)) => {
                let resolved = resolve_relative_url(sse_url, &ep);
                if let Err(err) = validate_sse_post_endpoint(sse_url, &resolved) {
                    stop_reader.store(true, Ordering::SeqCst);
                    return Err(HttpExchangeError::Other(err));
                }
                break resolved;
            }
            Ok(SseEvent::Message(_)) => continue,
            Err(_) => {
                stop_reader.store(true, Ordering::SeqCst);
                return Err(HttpExchangeError::Other(
                    "SSE stream closed before providing session endpoint".to_string(),
                ));
            }
        }
    };

    let wait_sse_rpc = |expected_id: u64| -> Result<Value, HttpExchangeError> {
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Err(HttpExchangeError::Other(
                    "Timed out waiting for SSE MCP response".to_string(),
                ));
            }
            match rx.recv_timeout(deadline - now) {
                Ok(SseEvent::Message(val)) => {
                    if val.get("id").and_then(Value::as_u64) == Some(expected_id) {
                        if let Some(err) = val.get("error") {
                            let msg = err
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("MCP JSON-RPC error");
                            return Err(HttpExchangeError::Other(msg.to_string()));
                        }
                        return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                    }
                }
                Ok(SseEvent::Endpoint(_)) => continue,
                Err(_) => {
                    return Err(HttpExchangeError::Other(
                        "SSE stream ended before response arrived".to_string(),
                    ));
                }
            }
        }
    };

    let send_and_read = |body: &Value, id: u64| -> Result<Value, HttpExchangeError> {
        let (status, resp_hdrs, resp_body) =
            http_post_until(&post_url, Some(sse_url), headers, None, &body.to_string(), deadline, allow_private_network)
                .map_err(HttpExchangeError::Other)?;
        if status == 401 || status == 403 {
            return Err(HttpExchangeError::Unauthorized {
                status,
                www_authenticate: extract_header(&resp_hdrs, "www-authenticate"),
                preview: resp_body.chars().take(240).collect(),
            });
        }
        if !(200..300).contains(&status) {
            return Err(HttpExchangeError::Other(format!(
                "HTTP {status} posting SSE message: {}",
                resp_body.chars().take(240).collect::<String>()
            )));
        }
        if !resp_body.trim().is_empty() && resp_body.trim().starts_with('{') {
            if let Ok(parsed) = parse_json_or_sse_response(&resp_body, id) {
                return Ok(parsed);
            }
        }
        wait_sse_rpc(id)
    };

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "NeuralChroma", "version": env!("NC_APP_VERSION") }
        }
    });
    let init_val = match send_and_read(&init_req, 1) {
        Ok(v) => v,
        Err(e) => {
            stop_reader.store(true, Ordering::SeqCst);
            return Err(e);
        }
    };
    let server_info = format_server_info(&init_val);

    if let Err(err) = notify_http_initialized(&post_url, sse_url, headers, None, deadline, allow_private_network) {
        stop_reader.store(true, Ordering::SeqCst);
        return Err(err);
    }

    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": method,
        "params": params
    });
    let call_val = send_and_read(&call_req, 2);
    stop_reader.store(true, Ordering::SeqCst);
    Ok((server_info, call_val?))
}

pub(crate) fn validate_sse_post_endpoint(sse_url: &str, resolved_post_url: &str) -> Result<(), String> {
    let (target, _) = validate_outbound_fetch_url(resolved_post_url, Some(sse_url))?;
    let source = tauri::Url::parse(sse_url).map_err(|e| format!("Invalid SSE URL: {e}"))?;
    if target.origin() != source.origin() {
        return Err("Blocked cross-origin legacy SSE endpoint".into());
    }
    Ok(())
}

pub(crate) fn url_origin(url: &str) -> Option<String> {
    let scheme_end = url.find("://")?;
    let after_scheme = &url[scheme_end + 3..];
    let host_len = after_scheme.find(['/', '?', '#']).unwrap_or(after_scheme.len());
    Some(url[..scheme_end + 3 + host_len].to_string())
}

fn resolve_relative_url(base_url: &str, relative: &str) -> String {
    tauri::Url::parse(base_url).and_then(|base| base.join(relative.trim()))
        .map(|url| url.to_string()).unwrap_or_default()
}

// Notifications are best effort, but a rejected token should be replaced before tools/call.
fn notify_http_initialized(
    url: &str, origin: &str, headers: &HashMap<String, String>, session: Option<&str>,
    deadline: Instant, allow_private: bool,
) -> Result<(), HttpExchangeError> {
    let body = r#"{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}"#;
    let end = deadline.min(Instant::now() + Duration::from_secs(15));
    if let Ok((401, headers, preview)) = http_post_until(url, Some(origin), headers, session, body, end, allow_private) {
        return Err(HttpExchangeError::Unauthorized {
            status: 401,
            www_authenticate: extract_header(&headers, "www-authenticate"),
            preview: preview.chars().take(280).collect(),
        });
    }
    Ok(())
}

fn http_post_jsonrpc_detailed(
    url: &str,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body: &Value,
    expected_id: u64,
    deadline: Instant,
    allow_private_network: bool,
) -> Result<(Value, Option<String>), HttpExchangeError> {
    let (status, resp_headers, resp_body) =
        http_post_until(url, Some(url), headers, session_id, &body.to_string(), deadline, allow_private_network)
            .map_err(HttpExchangeError::Other)?;
    if status == 401 || status == 403 {
        return Err(HttpExchangeError::Unauthorized {
            status,
            www_authenticate: extract_header(&resp_headers, "www-authenticate"),
            preview: resp_body.chars().take(280).collect(),
        });
    }
    if !(200..300).contains(&status) {
        let preview: String = resp_body.chars().take(280).collect();
        return Err(HttpExchangeError::Other(format!(
            "HTTP {status} from MCP server: {preview}"
        )));
    }
    let next_session = extract_header(&resp_headers, "mcp-session-id");
    let parsed = parse_json_or_sse_response(&resp_body, expected_id)
        .map_err(HttpExchangeError::Other)?;
    Ok((parsed, next_session))
}

/// The Vision client supplies its own explicitly configured endpoint.
pub(crate) fn http_post_raw(
    url: &str,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body_json: &str,
    timeout_secs: u64,
    operation: Option<&crate::worker::Operation>,
) -> Result<(u16, String, String), String> {
    http_request_until("POST", url, Some(url), headers, session_id,
        Some(("application/json", body_json.as_bytes())),
        Instant::now() + Duration::from_secs(timeout_secs.clamp(5, 600)), false, operation)
}

pub(crate) fn http_post_for_server_ex(
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body_json: &str,
    timeout_secs: u64,
    allow_private_network: bool,
) -> Result<(u16, String, String), String> {
    http_post_until(url, server, headers, session_id, body_json,
        Instant::now() + Duration::from_secs(timeout_secs.clamp(5, 600)), allow_private_network)
}

#[allow(clippy::too_many_arguments)]
fn http_post_until(
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body_json: &str,
    deadline: Instant,
    allow_private_network: bool,
) -> Result<(u16, String, String), String> {
    http_request_until(
        "POST",
        url,
        server,
        headers,
        session_id,
        Some(("application/json", body_json.as_bytes())),
        deadline,
        allow_private_network,
        None,
    )
}

pub(crate) fn http_get_raw_ex(
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    timeout_secs: u64,
    allow_private_network: bool,
) -> Result<(u16, String, String), String> {
    http_request_raw_ex("GET", url, server, headers, None, None, timeout_secs, allow_private_network)
}

pub(crate) fn http_post_form_raw_ex(
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    form_body: &str,
    timeout_secs: u64,
    allow_private_network: bool,
) -> Result<(u16, String, String), String> {
    http_request_raw_ex(
        "POST",
        url,
        server,
        headers,
        None,
        Some(("application/x-www-form-urlencoded", form_body.as_bytes())),
        timeout_secs,
        allow_private_network,
    )
}

#[cfg(test)]
fn http_request_raw(
    method: &str,
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body: Option<(&str, &[u8])>,
    timeout_secs: u64,
) -> Result<(u16, String, String), String> {
    http_request_raw_ex(method, url, server, headers, session_id, body, timeout_secs, false)
}

/// Validate each hop manually. POST bodies (including OAuth grants and
/// Vision prompts) may only be replayed within their original origin.
#[allow(clippy::too_many_arguments)]
fn http_request_raw_ex(
    method: &str,
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body: Option<(&str, &[u8])>,
    timeout_secs: u64,
    allow_private_network: bool,
) -> Result<(u16, String, String), String> {
    http_request_until(method, url, server, headers, session_id, body,
        Instant::now() + Duration::from_secs(timeout_secs.clamp(5, 600)), allow_private_network, None)
}

#[allow(clippy::too_many_arguments)]
fn http_request_until(
    method: &str,
    url: &str,
    server: Option<&str>,
    headers: &HashMap<String, String>,
    session_id: Option<&str>,
    body: Option<(&str, &[u8])>,
    deadline: Instant,
    allow_private_network: bool,
    operation: Option<&crate::worker::Operation>,
) -> Result<(u16, String, String), String> {
    if let Some(sid) = session_id {
        if sid.chars().any(|c| c.is_control()) {
            return Err("Invalid control characters in Mcp-Session-Id".to_string());
        }
    }
    let mut chain = OutboundChain::new_ex(url, server, allow_private_network)?;
    let format_headers = |resp: &ureq::Response| -> String {
        let mut raw = format!("HTTP/1.1 {} {}\r\n", resp.status(), resp.status_text());
        for name in resp.headers_names() {
            for val in resp.all(&name) {
                raw.push_str(&format!("{name}: {val}\r\n"));
            }
        }
        raw
    };

    loop {
        let remaining = remaining_http(deadline)?;
        let agent = chain.agent()?
            .timeout(remaining)
            .timeout_connect(remaining)
            .timeout_read(remaining)
            .timeout_write(remaining)
            .build();
        let mut req = agent
            .request(method, chain.target.as_str())
            .set("Accept", "application/json, text/event-stream");
        if let Some((content_type, _)) = body {
            req = req.set("Content-Type", content_type);
        }
        if chain.send_headers {
            if let Some(sid) = session_id {
                req = req.set("Mcp-Session-Id", sid);
            }
            req = set_request_headers(req, headers);
        }

        // Redirects can resend the full vision payload. Check every dispatch.
        if let Some(op) = operation { op.check_active()?; }
        let send = || match body {
            Some((_, bytes)) => req.send_bytes(bytes),
            None => req.call(),
        };
        #[cfg(test)]
        let send = || tests::NEXT_HTTP_HOP.take().map_or_else(send, |mock| Ok(mock()));
        let resp = match send() {
            Ok(resp) | Err(ureq::Error::Status(_, resp)) => resp,
            Err(ureq::Error::Transport(e)) => return Err(format!("MCP HTTP connection failed: {e}")),
        };
        let status = resp.status();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if let Some(location) = resp.header("location") {
                chain.redirect(location, method.eq_ignore_ascii_case("GET"))?;
                continue;
            }
        }
        let raw_headers = format_headers(&resp);
        let body_text = if status >= 400 {
            read_ureq_response_string(resp, 16 * 1024 * 1024).unwrap_or_default()
        } else {
            read_ureq_response_string(resp, MAX_MCP_HTTP_BODY_BYTES)?
        };
        return Ok((status, raw_headers, body_text));
    }
}

const MAX_MCP_HTTP_BODY_BYTES: usize = 128 * 1024 * 1024; // 128 MB so large 4K inline base64 AI results never vanish

/// Reads an HTTP response body up to `max_bytes` without hitting ureq::Response::into_string()'s
/// hardcoded 10 MB cap, and propagates read/size errors explicitly instead of silently returning "".
fn read_ureq_response_string(resp: ureq::Response, max_bytes: usize) -> Result<String, String> {
    let mut buf = Vec::new();
    resp.into_reader()
        .take((max_bytes + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading MCP HTTP response body: {e}"))?;
    if buf.len() > max_bytes {
        return Err(format!(
            "MCP HTTP response exceeded {} MB safety limit",
            max_bytes / (1024 * 1024)
        ));
    }
    String::from_utf8(buf).map_err(|e| format!("MCP HTTP response was not valid UTF-8: {e}"))
}

pub(crate) fn extract_header(raw_headers: &str, name_lower: &str) -> Option<String> {
    let mut found = None;
    for line in raw_headers.lines() {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case(name_lower) {
                found = Some(v.trim().to_string());
            }
        }
    }
    found
}

fn parse_json_or_sse_response(body: &str, expected_id: u64) -> Result<Value, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Ok(Value::Null);
    }
    // 1. Direct JSON-RPC object
    if trimmed.starts_with('{') {
        let val: Value =
            serde_json::from_str(trimmed).map_err(|e| format!("Invalid MCP JSON response: {e}"))?;
        if let Some(err) = val.get("error") {
            let msg = err
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("MCP JSON-RPC error");
            return Err(msg.to_string());
        }
        return Ok(val.get("result").cloned().unwrap_or(val));
    }

    // 2. Streamable HTTP SSE frames (`data: {...}`)
    let mut fallback_val: Option<Value> = None;
    for line in trimmed.lines() {
        let l = line.trim();
        if let Some(payload) = l.strip_prefix("data:") {
            let data = payload.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(data) {
                if val.get("id").and_then(Value::as_u64) == Some(expected_id) {
                    if let Some(err) = val.get("error") {
                        let msg = err
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("MCP JSON-RPC error");
                        return Err(msg.to_string());
                    }
                    return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                }
                if val.get("result").is_some() {
                    fallback_val = val.get("result").cloned();
                }
            }
        }
    }

    if let Some(v) = fallback_val {
        return Ok(v);
    }
    let snippet: String = trimmed.chars().take(240).collect();
    Err(format!("Unrecognized MCP response body: {snippet}"))
}

fn format_server_info(init_result: &Value) -> String {
    let name = init_result
        .pointer("/serverInfo/name")
        .and_then(Value::as_str)
        .unwrap_or("MCP Server");
    let ver = init_result
        .pointer("/serverInfo/version")
        .and_then(Value::as_str)
        .unwrap_or("");
    let proto = init_result
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or("2025-03-26");
    if ver.is_empty() {
        format!("{name} (MCP {proto})")
    } else {
        format!("{name} {ver} (MCP {proto})")
    }
}

fn extract_plain_text(result: &Value) -> String {
    let mut lines = Vec::new();
    if let Some(arr) = result.get("content").and_then(Value::as_array) {
        for item in arr {
            if item.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    if !t.trim().is_empty() {
                        lines.push(t.trim().to_string());
                    }
                }
            }
        }
    }
    lines.join("\n")
}

/// Extracts image outputs from MCP tool responses:
/// - Native MCP `image` content blocks (base64)
/// - MCP `resource` blocks with `blob` or image `uri`
/// - Data URIs, direct HTTPS image URLs, or local image paths inside text/JSON blocks
#[cfg(test)]
fn extract_result_assets(
    result: &Value,
    job_dir: &Path,
    server: &McpServerConfig,
    submitted_ids: &HashSet<String>,
    output: &mut McpToolOutput,
) {
    extract_payload_assets(result, &[], job_dir, server, submitted_ids, &mut SeenUrls::new(), output, None);
}

enum OrderedSlot {
    Ready(Option<McpOutputAsset>),
    RemoteUrl { url: String, structured_primary: bool },
    AssetId(String),
}

// Remote identities point into the append-only slot list. Other URIs only need deduplication.
type SeenUrls = HashMap<String, Option<usize>>;

#[cfg(test)]
fn extract_payload_assets(
    result: &Value,
    payloads: &[Value],
    job_dir: &Path,
    server: &McpServerConfig,
    submitted_ids: &HashSet<String>,
    seen_urls: &mut SeenUrls,
    output: &mut McpToolOutput,
    deadline: Option<Instant>,
) {
    let mut slots = Vec::new();
    let mut seen_ids = HashSet::new();
    let empty_uris = HashSet::new();
    let mut next_idx = output.assets.len();
    let cap = 8usize.saturating_sub(output.assets.len());
    collect_ordered_slots_with_uris(result, None, payloads, job_dir, server, submitted_ids, &empty_uris, &empty_uris, seen_urls, &mut seen_ids, false, output, &mut slots, &mut next_idx, cap);
    let mut resolved: Vec<Option<McpOutputAsset>> = slots.iter_mut().map(|slot| match slot {
        OrderedSlot::Ready(asset) => asset.take(),
        _ => None,
    }).collect();
    let mut preceding = 0usize;
    for (idx, slot) in slots.into_iter().enumerate() {
        if preceding >= cap { break; }
        if let OrderedSlot::RemoteUrl { url, structured_primary } = slot {
            resolved[idx] = download_remote_slot(&url, structured_primary, job_dir, server, output, deadline, &mut next_idx);
        }
        if resolved[idx].is_some() { preceding += 1; }
    }
    for mut asset in resolved.into_iter().flatten() {
        if output.assets.len() >= 8 {
            let _ = fs::remove_file(&asset.path);
            continue;
        }
        asset.index = output.assets.len();
        output.assets.push(asset);
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn collect_ordered_slots(
    result: &Value,
    payloads: &[Value],
    job_dir: &Path,
    server: &McpServerConfig,
    submitted_ids: &HashSet<String>,
    seen_urls: &mut SeenUrls,
    seen_ids: &mut HashSet<String>,
    include_ids: bool,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_cap: usize,
) {
    let empty_uris = HashSet::new();
    collect_ordered_slots_with_uris(result, None, payloads, job_dir, server, submitted_ids, &empty_uris, &empty_uris, seen_urls, seen_ids, include_ids, output, slots, next_file_idx, local_cap);
}

#[allow(clippy::too_many_arguments)]
fn collect_ordered_slots_with_uris(
    result: &Value,
    parsed: Option<&[ContentTextSlot]>,
    payloads: &[Value],
    job_dir: &Path,
    server: &McpServerConfig,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
    known_local_paths: &HashSet<String>,
    seen_urls: &mut SeenUrls,
    seen_ids: &mut HashSet<String>,
    include_ids: bool,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_cap: usize,
) {
    if result["isError"] == true || action_object(result) || lifecycle_status(result).is_some_and(failed_status) { return; }
    // Hold secondary URIs out of the download, deduplication and asset
    // budgets until every representation of this reply has been inspected.
    let mut secondary = Vec::new();
    let mut local_saved = slots.iter().filter(|s| matches!(s, OrderedSlot::Ready(_))).count();
    if let Some(sc) = result.get("structuredContent").filter(|v| !v.is_null()) {
        collect_json_slots_with_uris(sc, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, output, slots, next_file_idx, &mut local_saved, local_cap, Some(&mut secondary));
    }
    if let Some(arr) = result.get("content").and_then(Value::as_array) {
        // Reconstruct split JSON fragments even alongside complete JSON siblings
        // so fragments are never scanned as prose bypassing lifecycle/input checks.
        let owned;
        let text_slots = match parsed {
            Some(slots) => slots,
            None => {
                owned = parse_content_text_slots(arr, submitted_ids);
                &owned
            }
        };
        for (item, text_slot) in arr.iter().zip(text_slots) {
            if submitted_object(item, submitted_ids) || action_object(item) { continue; }
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
            if kind == "image" {
                if let Some(b64) = item.get("data").and_then(Value::as_str) {
                    if local_saved < local_cap {
                        let mime = item
                            .get("mimeType")
                            .and_then(Value::as_str)
                            .unwrap_or("image/png");
                        if let Ok(bytes) = base64_decode(b64) {
                            if let Some(asset) =
                                save_verified_image(&bytes, mime, "MCP image block", job_dir, *next_file_idx)
                            {
                                *next_file_idx += 1;
                                local_saved += 1;
                                slots.push(OrderedSlot::Ready(Some(asset)));
                            }
                        }
                    }
                } else if let Some(uri) = item.get("url").or_else(|| item.get("uri")).and_then(Value::as_str) {
                    collect_uri_slot(uri, true, true, false, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, &mut local_saved, local_cap);
                }
            } else if matches!(kind, "resource" | "resource_link") {
                let res = item.get("resource").unwrap_or(item);
                if submitted_object(res, submitted_ids) || action_object(res) { continue; }
                let mime = res.get("mimeType").or_else(|| item.get("mimeType")).and_then(Value::as_str);
                if let Some(b64) = res.get("blob").and_then(Value::as_str) {
                    if local_saved < local_cap {
                        if let Ok(bytes) = base64_decode(b64) {
                            if let Some(asset) = save_verified_image(&bytes, mime.unwrap_or("image/png"),
                                "MCP resource", job_dir, *next_file_idx)
                            {
                                *next_file_idx += 1;
                                local_saved += 1;
                                slots.push(OrderedSlot::Ready(Some(asset)));
                            }
                        }
                    }
                } else if let Some((uri, image)) = resource_uri(kind, res, mime) {
                    let image_expected = image || uri.starts_with("data:image/");
                    collect_uri_slot(uri, image_expected, image, false, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, &mut local_saved, local_cap);
                }
            } else if kind == "text" {
                match text_slot {
                    ContentTextSlot::Json(val, any_submitted) => {
                        if !*any_submitted {
                            collect_json_slots_with_uris(val, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, output, slots, next_file_idx, &mut local_saved, local_cap, Some(&mut secondary));
                        }
                    }
                    ContentTextSlot::Prose => {
                        if let Some(text) = item.get("text").and_then(Value::as_str) {
                            collect_text_slots(text, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, known_local_paths, output, slots, next_file_idx, &mut local_saved, local_cap);
                        }
                    }
                    ContentTextSlot::ConsumedFragment(_) | ContentTextSlot::Incomplete | ContentTextSlot::NotText => {}
                }
            }
        }
    } else if result.get("structuredContent").is_none() && !result.is_null() {
        collect_json_slots_with_uris(result, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, output, slots, next_file_idx, &mut local_saved, local_cap, Some(&mut secondary));
    }

    for payload in payloads {
        collect_json_slots_with_uris(payload, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, output, slots, next_file_idx, &mut local_saved, local_cap, Some(&mut secondary));
    }
    if slots.is_empty() && seen_urls.is_empty() && seen_ids.is_empty()
        && !lifecycle_status(result).is_some_and(pending_status)
    {
        // Among fallback images, prefer an edited background over a preview.
        let has_removal = secondary.iter().any(|(_, removal)| *removal);
        for (uri, removal) in secondary {
            if has_removal && !removal { continue; }
            collect_uri_slot(&uri, true, false, false, job_dir, server, submitted_uris, seen_urls, output,
                slots, next_file_idx, &mut local_saved, local_cap);
        }
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn collect_json_slots(
    val: &Value,
    job_dir: &Path,
    server: &McpServerConfig,
    seen_urls: &mut SeenUrls,
    seen_ids: &mut HashSet<String>,
    include_ids: bool,
    submitted_ids: &HashSet<String>,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_saved: &mut usize,
    local_cap: usize,
) {
    let empty_uris = HashSet::new();
    collect_json_slots_with_uris(val, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, &empty_uris, output, slots, next_file_idx, local_saved, local_cap, None);
}

enum JsonSlot<'a> {
    Secondary { uri: &'a str, removal: bool },
    Uri { uri: &'a str, image: bool, allow_same: bool, structured_primary: bool },
    Base64(&'a str),
    AssetId(&'a str),
}

impl JsonSlot<'_> {
    fn is_output(&self) -> bool {
        !matches!(self, Self::Uri { image: false, .. })
    }

    fn is_primary(&self) -> bool {
        self.is_output() && !matches!(self, Self::Secondary { .. })
    }
}

// Polling, soft-submit recognition and materialization must agree about which
// leaves are outputs. Soft submits are settled from the selected slots.
fn visit_json_outputs(
    val: &Value,
    container: Option<(&str, &Value)>,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
    visit: &mut impl FnMut(JsonSlot<'_>),
) {
    #[derive(Clone, Copy, Default)]
    struct Context {
        image: bool,
        primary_image: bool,
        in_job_record: bool,
        in_links: bool,
        allow_same: bool,
        output_object: bool,
        scalar_id: bool,
        include_ids: bool,
        emit_uri: bool,
    }

    struct Selection<'a> {
        gates: OutputGates,
        single: bool,
        submitted_ids: &'a HashSet<String>,
        submitted_uris: &'a HashSet<String>,
    }

    fn walk<'a>(
        val: &'a Value,
        ctx: Context,
        result_scope: bool,
        selection: &mut Selection<'a>,
        slots: &mut Vec<JsonSlot<'a>>,
    ) {
        let Context { image: image_context, primary_image, in_job_record, in_links, allow_same: allow_same_as_input,
            output_object, scalar_id, include_ids, emit_uri } = ctx;
        let Selection { submitted_ids, submitted_uris, .. } = *selection;
        match val {
            Value::String(s) => {
                if include_ids && scalar_id && s.starts_with("asset_") && s.len() > 8
                    && !s.contains(char::is_whitespace) && !submitted_ids.contains(s)
                {
                    slots.push(JsonSlot::AssetId(s));
                }
                if !allow_same_as_input && submitted_uri(submitted_uris, s) {
                    return;
                }
                let is_uri_like = candidate_uri(s, primary_image);
                let effective_image = image_context || (!in_links && (is_direct_image_string(s) || (result_scope && selection.single)));
                if emit_uri && ((effective_image && s.starts_with("data:image/")) || is_uri_like) {
                    slots.push(JsonSlot::Uri { uri: s, image: effective_image, allow_same: allow_same_as_input, structured_primary: primary_image });
                }
            }
            Value::Array(items) => {
                let start = slots.len();
                for item in items {
                    walk(item, ctx, result_scope, selection, slots);
                }
                // Decide freshness from admitted slots, including inline images and
                // asset IDs. Only a lone in-place result may reuse the input URI.
                if allow_same_as_input && !submitted_uris.is_empty() {
                    let echo = |slot: &JsonSlot<'_>| matches!(slot, JsonSlot::Uri { uri, .. } if submitted_uri(submitted_uris, uri));
                    if slots[start..].iter().any(|slot| !echo(slot) && slot.is_primary()) {
                        slots.extract_if(start.., |slot| echo(slot)).for_each(drop);
                    }
                }
            }
            Value::Object(map) => {
                if action_object(val) { return; }
                let gate = selection.gates.get(val, submitted_ids);
                if gate == OutputGate::Blocked { return; }
                let start = slots.len();
                if submitted_object(val, submitted_ids) {
                    for child in independent_outputs(val, submitted_ids) {
                        walk(child, Context { image: true, output_object: true, scalar_id: true,
                            include_ids, emit_uri, ..Context::default() }, false, selection, slots);
                    }
                    return;
                }
                if is_non_job_type(val) && !is_explicit_job_type(val) { return; }
                let in_job_record = in_job_record || (lifecycle_status(val).is_some() && job_owner(val, false).is_some());
                let typed_output = (in_links && result_relation(val))
                    || matches!(val["type"].as_str(), Some("image" | "asset" | "output"))
                    || val["mimeType"].as_str().is_some_and(|mime| mime.starts_with("image/"));
                let img_obj = image_context || typed_output;
                let out_obj = output_object || typed_output;
                let primary = map.len() > 1 && map.iter().any(|(k, v)| {
                    let name = normalized_output_key(k);
                    if action_key(k, &name) || !is_primary_output(&name) { return false; }
                    match output_field(&name, v) {
                        OutputField::Metadata => false,
                        OutputField::Base64Image => v.as_str().is_some_and(|s| !s.trim().is_empty()),
                        _ => candidate_count(v, submitted_uris, allow_same_as_input || is_explicit_output_key(&name),
                            primary_image_field(&name, primary_image)) > 0,
                    }
                });
                // Visit direct URLs before their download aliases. The shared
                // identity set drops ?dl=1 but keeps distinct signed candidates.
                let direct = |key: &str| matches!(key, "url" | "uri");
                for (k, v) in map.iter().filter(|(k, _)| direct(k))
                    .chain(map.iter().filter(|(k, _)| !direct(k)))
                {
                    let name = normalized_output_key(k);
                    if action_key(k, &name) { continue; }
                    let child_allow_same = allow_same_as_input || is_explicit_output_key(&name);
                    if v.as_str().is_some_and(|s| submitted_ids.contains(s) || (!child_allow_same && submitted_uri(submitted_uris, s))) {
                        continue;
                    }
                    if name == "metadata" {
                        if include_ids {
                            visit_metadata_output_asset_ids(v, Some(submitted_ids), &mut |id| {
                                slots.push(JsonSlot::AssetId(id));
                            });
                        }
                        continue;
                    }
                    // Defer every secondary candidate until primary outputs across
                    // the entire reply are known. Job previews are never final assets.
                    if is_secondary_image(&name) {
                        if result_scope && emit_uri && gate == OutputGate::Open
                            && !(in_job_record && matches!(name.as_str(), "preview" | "previewurl" | "previews"))
                        {
                            for item in v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v)) {
                                // Segmentation tools also return arrays of image descriptors.
                                // Keep their URLs secondary and apply the same object gates.
                                let uri = if v.is_array() && item.is_object() {
                                    if action_object(item) || is_non_job_type(item) || submitted_object(item, submitted_ids)
                                        || selection.gates.get(item, submitted_ids) != OutputGate::Open
                                    { continue; }
                                    ["url", "uri", "image_url", "imageUrl", "image", "src"].into_iter()
                                        .find_map(|key| item[key].as_str())
                                } else {
                                    item.as_str()
                                };
                                if let Some(uri) = uri.filter(|s| is_candidate_uri_str(s) || s.starts_with("data:image/")) {
                                    slots.push(JsonSlot::Secondary { uri, removal: is_removal_result(&name) });
                                }
                            }
                        }
                        continue;
                    }
                    let field = output_field(&name, v);
                    if matches!(field, OutputField::Links) && !image_context {
                        // Unscoped links are navigation unless a descriptor
                        // explicitly declares its target to be a result.
                        for link in v.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(v)) {
                            if !emit_uri || action_object(link) || submitted_object(link, submitted_ids)
                                || selection.gates.get(link, submitted_ids) != OutputGate::Open
                                || !result_relation(link)
                            { continue; }
                            if let Some(target) = link.get("href").or_else(|| link.get("url")).or_else(|| link.get("uri"))
                                .filter(|target| target.is_string())
                            {
                                walk(target, Context { image: true, emit_uri: true, ..Context::default() },
                                    false, selection, slots);
                            }
                        }
                        continue;
                    }
                    if matches!(field, OutputField::Metadata) { continue; }
                    if matches!(field, OutputField::Base64Image)
                        || (img_obj && matches!(name.as_str(), "b64" | "base64"))
                    {
                        if emit_uri {
                            if let Some(b64) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                                slots.push(JsonSlot::Base64(b64));
                            } else if let Some(arr) = v.as_array() {
                                for item in arr {
                                    if let Some(b64) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                                        slots.push(JsonSlot::Base64(b64));
                                    }
                                }
                            }
                        }
                        continue;
                    }
                    let child_in_links = in_links || matches!(field, OutputField::Links);
                    let child_image = match field {
                        OutputField::Metadata | OutputField::Base64Image => continue,
                        OutputField::Links => false,
                        OutputField::Other => !child_in_links && is_image_key(&name),
                        OutputField::Image => true,
                        OutputField::DirectUrl => !in_links || img_obj || v.as_str().is_some_and(is_direct_image_string),
                        OutputField::ImageUrlOnly => img_obj,
                        OutputField::Url => img_obj || v.as_str().is_some_and(is_direct_image_string),
                        OutputField::Container => img_obj || is_primary_output(&name),
                    };
                    let skip_uri = !emit_uri
                        || (primary && !is_primary_output(&name) && (v.is_string()
                            || matches!(field, OutputField::Links)
                            || matches!(name.as_str(), "download" | "downloadurl" | "downloadlink")))
                        || (matches!(field, OutputField::ImageUrlOnly) && !img_obj);
                    let skip_id = matches!(field, OutputField::Links) || (name == "id" && is_explicit_job_type(val));
                    if skip_uri && (!include_ids || skip_id) { continue; }
                    let (child_out_obj, child_scalar) = asset_field_context(&name, out_obj);
                    walk(v, Context {
                        image: child_image,
                        // The structured URLs array is an image field too. Do not
                        // pass this exception down into arbitrary nested fields.
                        primary_image: primary_image_field(&name, primary_image),
                        in_job_record,
                        in_links: child_in_links,
                        allow_same: child_allow_same,
                        output_object: child_out_obj,
                        scalar_id: child_scalar,
                        include_ids: include_ids && !skip_id,
                        emit_uri: !skip_uri,
                    }, result_scope && gate == OutputGate::Open && (matches!(field, OutputField::Container)
                        || matches!(name.as_str(), "output" | "outputs" | "job" | "jobs" | "generation" | "generations" | "response" | "images")), selection, slots);
                }
                if gate == OutputGate::SoftSubmit && !slots[start..].iter().any(JsonSlot::is_output) {
                    slots.truncate(start);
                }
            }
            _ => {}
        }
    }
    let mut selection = Selection {
        gates: OutputGates::default(),
        single: candidate_count(val, submitted_uris, false, false) == 1,
        submitted_ids,
        submitted_uris,
    };
    let mut slots = Vec::new();
    let mut ctx = Context { include_ids: true, emit_uri: true, ..Context::default() };
    if let Some((key, parent)) = container {
        ctx.primary_image = primary_image_field(key, false);
        ctx.image = is_primary_output(key) || matches!(output_field(key, parent), OutputField::Image);
        (ctx.output_object, ctx.scalar_id) = asset_field_context(key, false);
    }
    walk(val, ctx, container.is_none_or(|(key, _)| key != "image"), &mut selection, &mut slots);
    if slots.iter().any(JsonSlot::is_primary) {
        slots.retain(|s| !matches!(s, JsonSlot::Secondary { .. }));
    }
    slots.into_iter().for_each(visit);
}

#[allow(clippy::too_many_arguments)]
fn collect_json_slots_with_uris(
    val: &Value,
    job_dir: &Path,
    server: &McpServerConfig,
    seen_urls: &mut SeenUrls,
    seen_ids: &mut HashSet<String>,
    include_ids: bool,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_saved: &mut usize,
    local_cap: usize,
    mut secondary: Option<&mut Vec<(String, bool)>>,
) {
    visit_json_outputs(val, None, submitted_ids, submitted_uris,
        &mut |event| match event {
            JsonSlot::Secondary { uri, removal } => {
                if let Some(deferred) = secondary.as_mut() {
                    deferred.push((uri.to_owned(), removal));
                } else {
                    collect_uri_slot(uri, true, false, false, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, local_saved, local_cap);
                }
            }
            JsonSlot::Uri { uri, image, allow_same, structured_primary } => {
                if image {
                    collect_uri_slot(uri, true, structured_primary, allow_same, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, local_saved, local_cap);
                }
            }
            JsonSlot::Base64(b64) => {
                if *local_saved < local_cap {
                    if let Some(asset) = decode_raw_base64_image(b64, job_dir, *next_file_idx) {
                        *next_file_idx += 1;
                        *local_saved += 1;
                        slots.push(OrderedSlot::Ready(Some(asset)));
                    }
                }
            }
            JsonSlot::AssetId(id) => {
                if include_ids && seen_ids.insert(id.to_owned()) {
                    slots.push(OrderedSlot::AssetId(id.to_owned()));
                }
            }
        });
}

#[cfg(test)]
fn extract_assets_from_text(
    text: &str,
    job_dir: &Path,
    server: &McpServerConfig,
    seen_urls: &mut SeenUrls,
    submitted_ids: &HashSet<String>,
    output: &mut McpToolOutput,
    deadline: Option<Instant>,
) {
    let mut slots = Vec::new();
    let mut seen_ids = HashSet::new();
    let empty_uris = HashSet::new();
    let mut next_idx = output.assets.len();
    let mut local_saved = 0usize;
    let cap = 8usize.saturating_sub(output.assets.len());
    collect_text_slots(text, job_dir, server, seen_urls, &mut seen_ids, false, submitted_ids, &empty_uris, &empty_uris, output, &mut slots, &mut next_idx, &mut local_saved, cap);
    let mut resolved: Vec<Option<McpOutputAsset>> = slots.iter_mut().map(|slot| match slot {
        OrderedSlot::Ready(asset) => asset.take(),
        _ => None,
    }).collect();
    let mut preceding = 0usize;
    for (idx, slot) in slots.into_iter().enumerate() {
        if preceding >= cap { break; }
        if let OrderedSlot::RemoteUrl { url, structured_primary } = slot {
            resolved[idx] = download_remote_slot(&url, structured_primary, job_dir, server, output, deadline, &mut next_idx);
        }
        if resolved[idx].is_some() { preceding += 1; }
    }
    for mut asset in resolved.into_iter().flatten() {
        if output.assets.len() >= 8 {
            let _ = fs::remove_file(&asset.path);
            continue;
        }
        asset.index = output.assets.len();
        output.assets.push(asset);
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_text_slots(
    text: &str,
    job_dir: &Path,
    server: &McpServerConfig,
    seen_urls: &mut SeenUrls,
    seen_ids: &mut HashSet<String>,
    include_ids: bool,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
    known_local_paths: &HashSet<String>,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_saved: &mut usize,
    local_cap: usize,
) {
    // Parse first: a raw scan would also decode metadata such as a provider logo.
    if let Ok(val) = serde_json::from_str::<Value>(text.trim()) {
        collect_json_slots_with_uris(&val, job_dir, server, seen_urls, seen_ids, include_ids, submitted_ids, submitted_uris, output, slots, next_file_idx, local_saved, local_cap, None);
        return;
    }

    if *local_saved < local_cap {
        if let Some(pos) = text.find("data:image/") {
            let slice = &text[pos..];
            let end = slice.find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | '}' | '<' | '>'))
                .unwrap_or(slice.len());
            let data_uri = &slice[..end];
            output.mentioned_image = true;
            if !submitted_uris.contains(data_uri) {
                if let Some(asset) = decode_data_image(data_uri, job_dir, *next_file_idx) {
                    *next_file_idx += 1;
                    *local_saved += 1;
                    slots.push(OrderedSlot::Ready(Some(asset)));
                }
            }
        }
    }

    if server.transport == "stdio" {
        for path in known_local_paths {
            for (pos, _) in text.match_indices(path) {
                // Bound both scans even for many repeated paths in a single clause.
                let end = pos + path.len();
                let before = &text[text.ceil_char_boundary(pos.saturating_sub(64))..pos];
                if before.ends_with("file://") { continue; }
                let after = &text[end..text.floor_char_boundary(end + 64)];
                if after.starts_with(|c: char| c.is_alphanumeric() || matches!(c, '/' | '_' | '-')) { continue; }
                output.mentioned_image = true;
                let clause = before.rsplit(['.', ';', '!', '?', '\n']).next().unwrap_or("")
                    .trim_end_matches([' ', '"', '\'', '`']).to_ascii_lowercase().replace('’', "'");
                let verb = clause.split_whitespace().last().unwrap_or("");
                let negated = clause.split(|c: char| !c.is_alphabetic() && c != '\'').any(|w|
                    matches!(w, "no" | "not" | "never" | "failed" | "unable" | "cannot" | "without")
                        || w.ends_with("n't"));
                let suffix = after.trim_start_matches([' ', '"', '\'', '`']).to_ascii_lowercase();
                let confirmed = !negated && matches!(verb, "edited" | "updated" | "modified" | "saved" | "overwrote")
                    && (suffix.starts_with("in place") || suffix.starts_with("in-place"));
                if confirmed || !submitted_uris.contains(path) {
                    collect_uri_slot(path, false, false, true, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, local_saved, local_cap);
                    break;
                }
            }
        }
    }
    let mut action_label = false;
    for raw_tok in text.split(|c: char| {
        c.is_whitespace() || matches!(c, '"' | '\'' | '\x60' | '(' | ')' | '[' | ']' | '<' | '>' | ',')
    }) {
        let tok = raw_tok.trim_end_matches(['.', ';', '!']);
        if tok.is_empty() { continue; }
        if !is_candidate_uri_str(tok) {
            let label = tok.trim_end_matches([':', '=']).to_ascii_lowercase();
            if !label.is_empty() { action_label = control_word(&label) || label == "get"; }
            continue;
        }
        let skip = std::mem::take(&mut action_label);
        let remote = http_uri(tok);
        if submitted_uri(submitted_uris, tok) { output.mentioned_image = true; }
        if remote && skip { continue; }
        if remote && !has_image_extension(tok) {
            let lower = tok.to_ascii_lowercase();
            if !["image", "cdn", "storage", "asset"].iter().any(|p| lower.contains(p)) { continue; }
        }
        if remote || (server.transport == "stdio" && has_image_extension(tok)) {
            output.mentioned_image = true;
            collect_uri_slot(tok, false, false, false, job_dir, server, submitted_uris, seen_urls, output, slots, next_file_idx, local_saved, local_cap);
        }
    }
}

fn decode_data_image(uri: &str, job_dir: &Path, file_idx: usize) -> Option<McpOutputAsset> {
    let (mime, b64) = uri.strip_prefix("data:").and_then(|s| s.split_once(";base64,"))?;
    let end = b64.find(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '+' | '/' | '='))
        .unwrap_or(b64.len());
    let bytes = base64_decode(&b64[..end]).ok()?;
    save_verified_image(&bytes, mime, "Data URI", job_dir, file_idx)
}

fn decode_raw_base64_image(raw: &str, job_dir: &Path, file_idx: usize) -> Option<McpOutputAsset> {
    let trimmed = raw.trim();
    if trimmed.starts_with("data:image/") {
        return decode_data_image(trimmed, job_dir, file_idx);
    }
    let bytes = base64_decode(trimmed).ok()?;
    save_verified_image(&bytes, "", "Base64 image", job_dir, file_idx)
}

fn is_windows_drive_path(s: &str) -> bool {
    s.len() >= 3
        && s.as_bytes()[0].is_ascii_alphabetic()
        && s.as_bytes()[1] == b':'
        && matches!(s.as_bytes()[2], b'\\' | b'/')
}

fn has_image_extension(uri: &str) -> bool {
    let path = uri.split(['?', '#']).next().unwrap_or("").to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".webp"].iter().any(|ext| path.ends_with(ext))
}

fn is_direct_image_string(s: &str) -> bool {
    has_image_extension(s) || s.starts_with("data:image/")
}

fn http_uri(s: &str) -> bool {
    s.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://"))
        || s.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://"))
}

fn is_candidate_uri_str(s: &str) -> bool {
    candidate_uri(s, false)
}

fn candidate_uri(s: &str, primary_image: bool) -> bool {
    (http_uri(s) && !control_path(s, primary_image))
        || s.starts_with("file://")
        || ((s.starts_with('/') || is_windows_drive_path(s)) && has_image_extension(s))
}

/// Returns true for normalized keys that explicitly name a generated/edited output
/// (so an in-place edit tool that writes back to its input path/URL under `output_path`,
/// `output_url`, `save_path`, `written_to`, `dest`, `out`, `edited_image`, etc. is kept,
/// while generic echoed input fields like `url` or `images` still suppress input echoes).
fn is_explicit_output_key(name: &str) -> bool {
    name.starts_with("output")
        || name.starts_with("result")
        || name.starts_with("generated")
        || name.starts_with("edited")
        || name.starts_with("save")
        || name.starts_with("written")
        || name.starts_with("rendered")
        || name.starts_with("processed")
        || name.starts_with("final")
        || name.starts_with("dest")
        || matches!(
            name,
            "out" | "outpath" | "outurl" | "outfile" | "outimage"
                | "exportpath" | "exported" | "exporturl"
        )
}

enum OutputField {
    Metadata,
    Links,
    Image,
    Base64Image,
    DirectUrl,
    ImageUrlOnly,
    Url,
    Container,
    Other,
}

fn normalized_output_key(key: &str) -> String {
    key.to_ascii_lowercase().replace(['_', '-', ' ', '.'], "")
}

fn action_control_word(word: &str) -> bool {
    matches!(word, "cancel" | "delete" | "remove" | "abort" | "stop" | "revoke" | "retry"
        | "poll" | "status" | "stream" | "webhook" | "callback" | "share" | "report"
        | "upgrade" | "logout" | "unsubscribe" | "subscribe")
}

fn control_word(word: &str) -> bool {
    action_control_word(word) || matches!(word, "next" | "prev" | "previous" | "self"
        | "edit" | "web" | "docs" | "documentation" | "post" | "put" | "patch")
}

fn link_tokens(key: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut word = String::new();
    let mut prev_lower = false;
    let mut chars = key.chars().peekable();
    while let Some(c) = chars.next() {
        let boundary = c.is_ascii_uppercase()
            && (prev_lower || chars.peek().is_some_and(char::is_ascii_lowercase));
        if (!c.is_ascii_alphanumeric() || boundary) && !word.is_empty() {
            tokens.push(std::mem::take(&mut word));
        }
        if c.is_ascii_alphanumeric() { word.push(c.to_ascii_lowercase()); }
        prev_lower = c.is_ascii_lowercase() || c.is_ascii_digit();
    }
    if !word.is_empty() { tokens.push(word); }
    tokens
}

fn action_object(value: &Value) -> bool {
    let Some(map) = value.as_object() else { return false };
    let control = ["action", "rel", "method", "verb", "type"].iter().any(|key| {
        value[*key].as_str().is_some_and(|s| {
            let word = s.trim().to_ascii_lowercase();
            if *key == "rel" {
                return word.split_ascii_whitespace().any(|rel| control_word(rel)
                    || matches!(rel, "get" | "up" | "describedby" | "alternate" | "canonical" | "first" | "last"));
            }
            (word != "edit" && control_word(&word)) || (word == "get" && *key != "method")
        })
    });
    if !control || explicit_job_id(value).is_some() || status_label(value).is_some() {
        return false;
    }
    // A link descriptor can wrap its target under results. A job or a
    // concrete image payload can also carry operation metadata.
    if map.keys().any(|key| {
        let name = normalized_output_key(key);
        name != "results" && (is_primary_output(&name) || asset_field_context(&name, false).1)
    }) { return false; }
    ["url", "uri", "href", "link", "links", "resource", "results"].iter().any(|k| map.contains_key(*k))
}

fn result_relation(value: &Value) -> bool {
    value["rel"].as_str().is_some_and(|r|
        matches!(r.trim().to_ascii_lowercase().as_str(), "image" | "output" | "result"))
}

fn action_key(key: &str, name: &str) -> bool {
    if is_removal_result(name) { return false; }
    let tokens = link_tokens(key);
    tokens.iter().any(|t| matches!(t.as_str(), "url" | "urls" | "uri" | "uris" | "href" | "link" | "links"))
        && tokens.iter().any(|t| control_word(t) || t == "get")
}

fn control_path(uri: &str, structured_primary: bool) -> bool {
    http_uri(uri) && tauri::Url::parse(uri).is_ok_and(|url| {
        // Decode before splitting so escaped separators cannot hide a control segment.
        crate::percent_decode_path(url.path()).is_none_or(|path| {
            let path = path.to_ascii_lowercase();
            let mut segments = path.split(['/', '\\']).filter(|s| !s.is_empty());
            let Some(last) = segments.next_back() else { return false; };
            if control_word(last) { return true; }
            let ext = last.rsplit_once('.').map_or("", |(_, ext)| ext);
            if matches!(ext, "html" | "htm" | "xhtml" | "md" | "txt" | "pdf" | "json" | "xml" | "css" | "js") {
                return true;
            }
            let supported_image_ext = matches!(ext, "png" | "jpg" | "jpeg" | "webp");
            let image_ext = supported_image_ext || matches!(ext, "gif" | "bmp" | "tif" | "tiff" | "avif");
            // Only structured primary URLs can use the broader set of image extensions.
            match (structured_primary, image_ext) {
                (true, true) => false,
                (true, false) => segments.any(action_control_word),
                (false, _) if supported_image_ext => segments.any(action_control_word),
                (false, _) => segments.any(control_word),
            }
        })
    })
}

// Normalize identity only. Dispatch the original URL, preserving signed bytes.
fn download_identity(uri: &str) -> String {
    #[cfg(test)]
    tests::DOWNLOAD_IDENTITY_CALLS.set(tests::DOWNLOAD_IDENTITY_CALLS.get() + 1);
    if http_uri(uri) {
        if let Ok(mut url) = tauri::Url::parse(uri) {
            url.set_fragment(None);
            if matches!(url.query(), Some("dl=1" | "download=1")) { url.set_query(None); }
            return url.into();
        }
    }
    uri.to_owned()
}

fn is_secondary_image(name: &str) -> bool {
    matches!(name, "mask" | "depthmap" | "normalmap" | "preview" | "previewurl"
        | "thumbnail" | "thumbnailurl" | "before" | "watermarkedimage" | "cover"
        | "masks" | "thumbnails" | "previews" | "depthmaps" | "normalmaps"
        | "covers" | "watermarks" | "thumbs"
        | "removedbackground" | "backgrounddeletedimage")
}

// Inflected editing results are distinct from imperative control URLs.
// Match the whole normalized name so input, catalog and action keys stay excluded.
fn is_removal_result(name: &str) -> bool {
    let stem = name.strip_suffix("url").or_else(|| name.strip_suffix("uri")).unwrap_or(name);
    matches!(stem, "removedimage" | "deletedimage" | "removedbackground" | "deletedbackground"
        | "backgroundremoved" | "backgrounddeleted" | "backgroundremoval" | "backgroundremovalimage"
        | "backgroundremovedimage" | "backgrounddeletedimage" | "removedbackgroundimage"
        | "deletedbackgroundimage" | "removebackground" | "removebackgroundimage"
        | "imagewithoutbackground" | "imagebackgroundremoved" | "imagebackgrounddeleted")
}

fn is_primary_output(name: &str) -> bool {
    is_explicit_output_key(name) || (is_removal_result(name) && !is_secondary_image(name))
        || matches!(name, "after" | "afterimage" | "afterurl" | "images" | "image" | "imageurl"
            | "imageurls" | "imageuri" | "imagepath" | "imagefile" | "b64json" | "base64image"
            | "imagebase64" | "imageb64" | "b64image")
}

fn primary_image_field(name: &str, parent_is_image: bool) -> bool {
    // A generic result container (or e.g. result_details) can contain arbitrary
    // links. Only explicit image keys and the structured image URL array qualify.
    let stem = name.strip_suffix("urls").or_else(|| name.strip_suffix("url"))
        .or_else(|| name.strip_suffix("uri")).unwrap_or(name);
    name == "urls"
        || ((stem.ends_with("image") || stem.ends_with("picture")) && !is_secondary_image(stem))
        || (is_primary_output(name) && (stem.ends_with("images")
            || matches!(name, "after" | "afterurl" | "imagepath" | "imagefile") || is_removal_result(name)))
        || (parent_is_image && matches!(name, "url" | "uri" | "src"))
}

fn is_image_key(name: &str) -> bool {
    is_primary_output(name) || name.ends_with("image") || name.ends_with("picture")
        || matches!(name, "download" | "downloadlink" | "publicurl" | "render" | "artifact" | "photo")
}

// Count only enough leaves to distinguish a sole unlabelled output from
// several ambiguous links. Ignore input echoes and entire non-output trees.
fn candidate_count(value: &Value, submitted: &HashSet<String>, allow_same: bool, primary_image: bool) -> usize {
    fn capped(counts: impl Iterator<Item = usize>) -> usize {
        let mut total = 0;
        for count in counts {
            total += count;
            if total >= 2 { return 2; }
        }
        total
    }
    match value {
        Value::String(s) => usize::from((allow_same || !submitted_uri(submitted, s))
            && (candidate_uri(s, primary_image) || s.starts_with("data:image/"))),
        Value::Array(items) => capped(items.iter().map(|v| candidate_count(v, submitted, allow_same, primary_image))),
        Value::Object(_) if action_object(value) => 0,
        Value::Object(map) => capped(map.iter().map(|(key, v)| {
            let name = normalized_output_key(key);
            if action_key(key, &name) { return 0; }
            match output_field(&name, v) {
                OutputField::Metadata | OutputField::Links => 0,
                OutputField::Base64Image => 1,
                _ if matches!(name.as_str(), "base64" | "b64") => 1,
                _ => candidate_count(v, submitted, allow_same || is_explicit_output_key(&name), primary_image_field(&name, primary_image)),
            }
        })),
        _ => 0,
    }
}

// Apply exclusions before the image-extension and sole-candidate fallbacks.
// Keys are normalized so snake_case, kebab-case and camelCase share a policy.
fn is_non_result_key(name: &str) -> bool {
    const PREFIXES: &[&str] = &[
        "input", "source", "src", "orig", "refimage", "refurl", "refid", "refasset", "refpath",
        "init", "prompt", "request", "control", "baseimage", "baseurl", "basepath", "baseid",
        "baseasset", "parent", "template", "brand", "user", "account", "action", "navigation",
        "pagination", "endpoint", "model", "preset", "styles", "catalog", "nsfw", "safety",
        "moderation", "redirect", "subscribe", "get", "prev", "next", "webhook",
    ];
    const EXCLUDED_PARTS: &[&str] = &[
        "metadata", "mask", "preview", "watermark", "reference", "depthmap", "normalmap",
        "thumb", "avatar", "banner", "logo", "cover", "icon", "before", "callback", "cancel",
        "delete", "revoke", "retry", "upgrade", "report", "responseurl", "responseuri",
    ];
    let action = name.strip_prefix("job").or_else(|| name.strip_prefix("output"))
        .or_else(|| name.strip_prefix("result")).unwrap_or(name);
    matches!(name, "ref" | "base" | "style" | "web" | "weburi" | "self" | "first" | "last")
        || PREFIXES.iter().any(|p| name.starts_with(p))
        || EXCLUDED_PARTS.iter().any(|part| name.contains(part))
        || ["get", "remove", "abort", "stop", "poll", "status", "stream", "share", "webhook"]
            .iter().any(|p| action.starts_with(p))
}

fn output_field(name: &str, value: &Value) -> OutputField {
    // Recognize explicit base64 image keys BEFORE the metadata prefix check so
    // `base64_image` and nested `{"image":{"base64":...}}` are never eaten by `base*`.
    if matches!(name, "b64json" | "imagebase64" | "base64image" | "imageb64" | "b64image") {
        return OutputField::Base64Image;
    }
    if name == "base64" || name == "b64" {
        return OutputField::Other;
    }
    // Keep input echoes, documentation, control endpoints, and prose out of both
    // the asset and URI collectors. Reject containers before visiting any children.
    // A string "src" is valid inside an image object (e.g. {"image":{"src":...}}),
    // but must not treat top-level queued echoes {"job_id":...,"src":...} as outputs.
    if name == "src" && value.is_string() { return OutputField::ImageUrlOnly }
    if is_removal_result(name) { return OutputField::Image; }
    if is_non_result_key(name) || (name == "urls" && !value.is_array()) {
        return OutputField::Metadata;
    }
    match name {
        "meta" | "debug" | "info" | "stats" | "usage" | "billing" | "author" | "provider"
        | "model" | "server" | "error" | "errors" | "param" | "params" | "parameter"
        | "parameters" | "args" | "arguments" | "config" | "options" | "settings"
        | "description" | "caption" | "title" | "alt" | "note" | "notes"
        | "comment" | "comments" | "message" | "text" | "summary" | "answer" | "outputtext"
        | "log" | "logs" | "trace" | "warning" | "warnings" | "label" => OutputField::Metadata,
        "appurl" | "dashboardurl" | "weburl" | "docs" | "documentation" | "help"
        | "website" | "homepage" | "terms" | "privacy" | "errorurl" | "billingurl"
        | "webhookurl" | "statusurl" | "callbackurl" | "cancelurl" | "supporturl"
        | "portalurl" | "accounturl" | "profileurl" | "docsurl"
        | "responseurl" | "pollurl" | "joburl" | "logsurl" | "metricsurl"
        | "streamurl" | "eventsurl" | "healthurl" | "pingurl" | "selfurl" => OutputField::Metadata,
        "links" => OutputField::Links,
        "image" | "images" | "imagepath" | "asset" | "assets" | "output" | "outputs" | "generated"
        | "imageurl" | "asseturl" | "outputurl" | "fileurl" | "downloadurl"
        | "mediaurl" | "signedurl" | "presignedurl"
        | "cdnurl" | "fullurl" | "resulturl"
        | "imageurls" | "asseturls" | "outputurls" | "fileurls" | "downloadurls"
        | "path" | "paths" | "filepath" | "filepaths" | "outputpath" | "outputpaths"
        | "file" | "filename" | "filenames" | "savedto" | "savedpath" | "savedfile"
        | "localpath" | "outpath" | "imagefile" | "outputfile" | "resultpath" => OutputField::Image,
        "url" | "uri" => OutputField::DirectUrl,
        "urls" | "viewurl" | "viewuri" | "bloburl" => OutputField::Image,
        "href" | "link" => OutputField::Url,
        "files" | "artifacts" | "media" if value.is_array() => OutputField::Image,
        "data" | "result" | "results" | "items" | "files" | "artifacts" | "media"
        | "content" | "payload" => OutputField::Container,
        _ => OutputField::Other,
    }
}

#[cfg(test)]
fn collect_urls_from_json(
    val: &Value, image_context: bool, submitted_ids: &HashSet<String>,
    visit: &mut impl FnMut(&str, bool),
) {
    let empty_uris = HashSet::new();
    collect_urls_from_json_ex(val, image_context, submitted_ids, &empty_uris, visit);
}

fn collect_urls_from_json_ex(
    val: &Value,
    image_context: bool,
    submitted_ids: &HashSet<String>,
    submitted_uris: &HashSet<String>,
    visit: &mut impl FnMut(&str, bool),
) {
    visit_json_outputs(val, image_context.then_some(("image", val)), submitted_ids, submitted_uris,
        &mut |event| match event {
            JsonSlot::Uri { uri, image, .. } => visit(uri, image),
            JsonSlot::Base64(data) | JsonSlot::Secondary { uri: data, .. } => visit(data, true),
            JsonSlot::AssetId(_) => {}
        });
}

fn local_output_path(uri: &str) -> Option<&str> {
    uri.strip_prefix("file://").or_else(|| (uri.starts_with('/') || is_windows_drive_path(uri)).then_some(uri))
}

fn open_local_image(server: &McpServerConfig, path: &str) -> Option<(fs::File, u64)> {
    // Remote servers must never be able to probe even the metadata of local files.
    if server.transport != "stdio" { return None; }
    #[cfg(test)]
    tests::LOCAL_IMAGE_PROBES.set(tests::LOCAL_IMAGE_PROBES.get() + 1);
    // Avoid opening special files such as FIFOs, then validate the actual handle.
    if !fs::metadata(path).ok()?.is_file() { return None; }
    let file = fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || !(1..=MAX_DOWNLOAD_BYTES as u64).contains(&meta.len()) { return None; }
    Some((file, meta.len()))
}

fn local_image_header_matches(server: &McpServerConfig, path: &str) -> bool {
    let Some((mut file, len)) = open_local_image(server, path) else { return false; };
    let mut header = [0; 12];
    let n = header.len().min(len as usize);
    file.read_exact(&mut header[..n]).is_ok() && sniff_image_format(&header[..n]).is_some()
}

fn read_local_image(server: &McpServerConfig, path: &str) -> Option<Vec<u8>> {
    let (file, _) = open_local_image(server, path)?;
    // Bound the read even if the file grows after the metadata check.
    let mut bytes = Vec::new();
    file.take((MAX_DOWNLOAD_BYTES + 1) as u64).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= MAX_DOWNLOAD_BYTES && sniff_image_format(&bytes).is_some()).then_some(bytes)
}

#[allow(clippy::too_many_arguments)]
fn collect_uri_slot(
    uri: &str,
    image_expected: bool,
    structured_primary: bool,
    allow_same_as_input: bool,
    job_dir: &Path,
    server: &McpServerConfig,
    submitted_uris: &HashSet<String>,
    seen: &mut SeenUrls,
    output: &mut McpToolOutput,
    slots: &mut Vec<OrderedSlot>,
    next_file_idx: &mut usize,
    local_saved: &mut usize,
    local_cap: usize,
) {
    // A generic URL can be an expected image without being a structured primary.
    if control_path(uri, structured_primary) { return; }
    let is_http = http_uri(uri);
    if !(is_http || (image_expected && uri.starts_with("data:image/"))
        || (server.transport == "stdio" && local_output_path(uri).is_some())) { return; }
    // Only input suppression trims whitespace. Share its normalization when the URI is unchanged.
    let identity = if is_http && uri.trim().len() == uri.len() {
        let identity = download_identity(uri);
        if !allow_same_as_input && (submitted_uris.contains(uri) || submitted_uris.contains(&identity)) {
            return;
        }
        identity
    } else {
        if !allow_same_as_input && submitted_uri(submitted_uris, uri) { return; }
        download_identity(uri)
    };
    // A URL previously seen in prose may be identified as an image later.
    if image_expected && is_http {
        output.image_expected = true;
    }
    match seen.entry(identity) {
        Entry::Occupied(entry) => {
            // Keep the first URL and its position, but honor a later primary image's redirect policy.
            if is_http && structured_primary {
                if let Some(OrderedSlot::RemoteUrl { structured_primary, .. }) =
                    entry.get().and_then(|idx| slots.get_mut(idx))
                {
                    *structured_primary = true;
                }
            }
            return;
        }
        Entry::Vacant(entry) => {
            entry.insert(is_http.then_some(slots.len()));
        }
    }

    if image_expected && uri.starts_with("data:image/") {
        if *local_saved < local_cap {
            if let Some(asset) = decode_data_image(uri, job_dir, *next_file_idx) {
                *next_file_idx += 1;
                *local_saved += 1;
                slots.push(OrderedSlot::Ready(Some(asset)));
            }
        }
        return;
    }

    if let Some(local_path) = local_output_path(uri) {
        if *local_saved >= local_cap { return; }
        if let Some(bytes) = read_local_image(server, local_path) {
            if let Some(asset) =
                save_verified_image(&bytes, "", "Local file output", job_dir, *next_file_idx)
            {
                *next_file_idx += 1;
                *local_saved += 1;
                slots.push(OrderedSlot::Ready(Some(asset)));
            }
        }
        return;
    }

    if is_http {
        if has_image_extension(uri) {
            output.image_expected = true;
        }
        let mut url = uri.to_owned();
        if let Some(end) = url.find(':') { url[..end].make_ascii_lowercase(); }
        slots.push(OrderedSlot::RemoteUrl { url, structured_primary });
    }
}

fn download_remote_slot(
    uri: &str,
    structured_primary: bool,
    job_dir: &Path,
    server: &McpServerConfig,
    output: &mut McpToolOutput,
    deadline: Option<Instant>,
    next_file_idx: &mut usize,
) -> Option<McpOutputAsset> {
    #[cfg(test)]
    { output.download_attempts += 1; }
    let result = download_image_bytes(uri, structured_primary, server, deadline).and_then(|bytes| {
        if deadline.is_some_and(|end| Instant::now() >= end) {
            return Err("MCP HTTP deadline expired".into());
        }
        save_verified_image(&bytes, "", "Remote image URL", job_dir, *next_file_idx)
            .ok_or_else(|| "invalid, unsupported or unwritable image".to_owned())
    });
    match result {
        Ok(asset) => {
            *next_file_idx += 1;
            Some(asset)
        }
        Err(e) => {
            output.warnings.push(format!("Image download failed: {e}"));
            None
        }
    }
}

fn set_request_headers(mut request: ureq::Request, headers: &HashMap<String, String>) -> ureq::Request {
    for (name, value) in headers {
        let (name, value) = (name.trim(), value.trim());
        if !name.is_empty() && !name.chars().any(char::is_control) && !value.chars().any(char::is_control) {
            request = request.set(name, value);
        }
    }
    request
}

fn image_download_request(
    agent: &ureq::Agent,
    chain: &OutboundChain<'_>,
    server: &McpServerConfig,
) -> ureq::Request {
    let request = agent.get(chain.target.as_str());
    if chain.send_headers {
        set_request_headers(request, &effective_headers(server))
    } else {
        request
    }
}

fn download_image_bytes(url: &str, structured_primary: bool, server: &McpServerConfig, deadline: Option<Instant>) -> Result<Vec<u8>, String> {
    let configured = Instant::now() + Duration::from_secs(server.timeout_seconds.clamp(5, 60));
    let deadline = deadline.map_or(configured, |limit| limit.min(configured));
    let (url, server) = (url.to_owned(), server.clone());
    #[cfg(test)]
    let mock = tests::NEXT_IMAGE_DOWNLOAD.take();
    // Keep DNS and body reads off the polling thread. The watchdog only
    // returns bytes, so a late download cannot write into the job directory.
    http_with_deadline(deadline, move || {
        #[cfg(test)]
        if let Some(read) = mock { return read(&url, &server, deadline).map_err(HttpExchangeError::Other); }
        download_image_until(&url, structured_primary, &server, deadline).map_err(HttpExchangeError::Other)
    }).map_err(HttpExchangeError::into_message)
}

fn download_image_until(url: &str, structured_primary: bool, server: &McpServerConfig, deadline: Instant) -> Result<Vec<u8>, String> {
    let mut chain = OutboundChain::image(url, server)?;
    let resp = loop {
        let remaining = remaining_http(deadline)?;
        let agent = chain.agent()?.timeout(remaining).timeout_connect(remaining)
            .timeout_read(remaining).build();
        if control_path(chain.target.as_str(), structured_primary) {
            return Err("Refusing to download a control endpoint".into());
        }
        // A mocked redirect can supply a binary image for the validated next hop.
        #[cfg(test)]
        if let Some(read) = tests::NEXT_IMAGE_DOWNLOAD.take() {
            return read(chain.target.as_str(), server, deadline);
        }
        let request = image_download_request(&agent, &chain, server);
        // Do not put signed URLs, query parameters or response bodies into job warnings.
        let send = || request.call();
        #[cfg(test)]
        let send = || tests::NEXT_HTTP_HOP.take().map_or_else(send, |mock| Ok(mock()));
        let response = match send() {
            Ok(r) | Err(ureq::Error::Status(_, r)) => r,
            Err(ureq::Error::Transport(e)) => return Err(format!("Network error ({:?})", e.kind())),
        };
        match response.status() {
            200..=299 => break response,
            301 | 302 | 303 | 307 | 308 => {
                let location = response.header("location").ok_or("Redirect missing Location header")?;
                chain.redirect(location, true)?;
            }
            status => return Err(format!("HTTP {status}")),
        }
    };
    let mut out = Vec::new();
    let mut reader = resp.into_reader().take((MAX_DOWNLOAD_BYTES + 1) as u64);
    let mut chunk = [0; 16384];
    loop {
        remaining_http(deadline)?;
        let n = reader.read(&mut chunk).map_err(|e| format!("Download read failed: {e}"))?;
        if n == 0 { break; }
        out.extend_from_slice(&chunk[..n]);
    }
    remaining_http(deadline)?;
    if out.len() > MAX_DOWNLOAD_BYTES {
        return Err("Downloaded image exceeded 64 MB limit".to_string());
    }
    Ok(out)
}

fn sniff_image_format(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && &bytes[..8] == PNG_MAGIC {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && &bytes[..3] == JPEG_MAGIC {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    None
}

fn save_verified_image(
    bytes: &[u8],
    _declared_mime: &str,
    source_label: &str,
    job_dir: &Path,
    index: usize,
) -> Option<McpOutputAsset> {
    if bytes.is_empty() || bytes.len() > MAX_DOWNLOAD_BYTES {
        return None;
    }
    let (ext, mime) = sniff_image_format(bytes)?;
    let path = job_dir.join(format!("output_{index}.{ext}"));
    fs::write(&path, bytes).ok()?;
    Some(McpOutputAsset {
        index,
        path: path.display().to_string(),
        mime_type: mime.to_string(),
        bytes: bytes.len(),
        source_label: source_label.to_string(),
    })
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        if b.is_ascii_whitespace() || b == b'=' {
            continue;
        }
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return Err("Invalid base64 byte".to_string()),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    // Minimal valid 1x1 transparent PNG
    const SAMPLE_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

    #[test]
    fn parses_standard_mcp_servers_json_and_detects_providers() {
        let raw = r#"{
          "mcpServers": {
            "magnific": {
              "url": "https://api.magnific.ai/mcp",
              "headers": { "Authorization": "Bearer test-tok" }
            },
            "hedra-studio": {
              "command": "npx",
              "args": ["-y", "@hedra/mcp-server"],
              "env": { "HEDRA_API_KEY": "sk-test" }
            },
            "higgsfield": {
              "url": "https://mcp.higgsfield.ai/sse"
            }
          }
        }"#;
        let servers = parse_mcp_servers_json(raw).expect("parse mcpServers json");
        assert_eq!(servers.len(), 3);
        let mag = servers.iter().find(|s| s.id == "magnific").unwrap();
        assert_eq!(mag.transport, "http");
        assert_eq!(mag.provider_hint, "magnific");
        let hedra = servers.iter().find(|s| s.id == "hedra-studio").unwrap();
        assert_eq!(hedra.transport, "stdio");
        assert_eq!(hedra.provider_hint, "hedra");
        assert_eq!(hedra.args, vec!["-y", "@hedra/mcp-server"]);
        let higgs = servers.iter().find(|s| s.id == "higgsfield").unwrap();
        assert_eq!(higgs.provider_hint, "higgsfield");
    }

    #[test]
    fn end_to_end_stdio_mcp_discovers_tools_and_extracts_png_image() {
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-mcp-stdio-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let script_path = tmp.join("mock_mcp.py");
        let py = format!(
            r#"import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line: continue
    req = json.loads(line)
    m = req.get("method")
    rid = req.get("id")
    if m == "initialize":
        resp = {{"jsonrpc":"2.0","id":rid,"result":{{"protocolVersion":"2025-03-26","serverInfo":{{"name":"MockImageMCP","version":"2.1"}}}}}}
        print(json.dumps(resp), flush=True)
    elif m == "tools/list":
        resp = {{"jsonrpc":"2.0","id":rid,"result":{{"tools":[{{"name":"upscale_4x","description":"Upscale image 4x","inputSchema":{{"type":"object","properties":{{"image":{{"type":"string"}},"prompt":{{"type":"string"}}}}}}}}]}}}}
        print(json.dumps(resp), flush=True)
    elif m == "tools/call":
        resp = {{"jsonrpc":"2.0","id":rid,"result":{{"content":[{{"type":"text","text":"Upscaled OK"}},{{"type":"image","data":"{}","mimeType":"image/png"}}]}}}}
        print(json.dumps(resp), flush=True)
"#,
            SAMPLE_PNG_B64
        );
        fs::write(&script_path, py).unwrap();

        let cfg = McpServerConfig {
            id: "mock-stdio".to_string(),
            name: "Mock Stdio".to_string(),
            provider_hint: "magnific".to_string(),
            transport: "stdio".to_string(),
            enabled: true,
            command: "python3".to_string(),
            args: vec![script_path.display().to_string()],
            env: HashMap::new(),
            url: String::new(),
            headers: HashMap::new(),
            oauth: None,
            timeout_seconds: 20,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };

        let conn = connect_and_list_tools(&tmp, cfg);
        assert!(conn.ok, "connect failed: {:?}", conn.error);
        assert_eq!(conn.tools.len(), 1);
        assert_eq!(conn.tools[0].name, "upscale_4x");

        let out_dir = tmp.join("job-out");
        fs::create_dir_all(&out_dir).unwrap();
        let (assets, txt) = invoke_mcp_tool(
            &conn.server,
            "upscale_4x",
            json!({ "prompt": "ultra sharp" }),
            &out_dir,
        )
        .expect("invoke stdio tool");
        assert_eq!(txt, "Upscaled OK");
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].mime_type, "image/png");
        let saved = fs::read(&assets[0].path).unwrap();
        assert_eq!(&saved[..8], PNG_MAGIC);

        let _ = fs::remove_dir_all(&tmp);
    }

    fn read_full_http_req(stream: &mut std::net::TcpStream) -> String {
        String::from_utf8_lossy(&read_http_bytes(stream)).into_owned()
    }

    fn read_http_bytes(stream: &mut std::net::TcpStream) -> Vec<u8> {
        let mut raw = Vec::new();
        let mut chunk = [0u8; 4096];
        let mut header_end: Option<usize> = None;
        let mut content_len: usize = 0;
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    raw.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let hdr = String::from_utf8_lossy(&raw[..pos]);
                            for line in hdr.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if raw.len() >= end + content_len {
                            break;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        raw
    }

    fn respond(stream: &mut std::net::TcpStream, mime: &str, bytes: &[u8]) {
        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
        stream.write_all(bytes).unwrap();
    }

    // Serve an actual streamable HTTP MCP exchange including initialization.
    fn serve_tool(listener: &TcpListener, result: Value) -> (Value, String) {
        loop {
            let (mut stream, _) = listener.accept().unwrap();
            let req = read_full_http_req(&mut stream);
            let (headers, body) = req.split_once("\r\n\r\n").unwrap();
            let rpc: Value = serde_json::from_str(body).unwrap();
            let payload = match rpc["method"].as_str().unwrap() {
                "initialize" => json!({"serverInfo":{"name":"local-test","version":"1"}}),
                "notifications/initialized" => {
                    respond(&mut stream, "application/json", b"");
                    continue;
                }
                "tools/call" => result.clone(),
                other => panic!("Unexpected method {other}"),
            };
            let reply = json!({"jsonrpc":"2.0", "id":rpc["id"], "result":payload});
            respond(&mut stream, "application/json", reply.to_string().as_bytes());
            if rpc["method"] == "tools/call" {
                return (rpc["params"].clone(), headers.to_owned());
            }
        }
    }

    #[test]
    fn oauth_prepare_upload_refresh_reaches_first_generation_request() {
        let calls = exercise_oauth_job("prepare_upload", &[401], true, 3600, None);
        assert_eq!(calls, [
            "prepare_upload old", "refresh r0", "prepare_upload new1", "upload",
            "generate_image new1", "job_get new1",
        ]);
    }

    #[test]
    fn oauth_submit_retries_once_and_refreshes_short_lived_token_before_poll() {
        let calls = exercise_oauth_job("generate_image", &[401], false, 30, None);
        assert_eq!(calls, [
            "generate_image old", "refresh r0", "generate_image new1",
            "refresh r1", "job_get new2",
        ]);
    }

    #[test]
    fn oauth_mid_poll_401_only_replays_the_poll() {
        let calls = exercise_oauth_job("job_get", &[200, 401], false, 3600, None);
        assert_eq!(calls, [
            "generate_image old", "job_get old", "job_get old", "refresh r0", "job_get new1",
        ]);
    }

    #[test]
    fn oauth_does_not_retry_other_http_errors_or_a_second_401() {
        for name in ["generate_image", "job_get"] {
            let mut expected = vec!["generate_image old"];
            if name == "job_get" { expected.push("job_get old"); }
            for status in [402, 403, 500] {
                assert_eq!(exercise_oauth_job(name, &[status], false, 3600, Some(status)), expected);
            }
            expected.extend(["refresh r0", if name == "job_get" { "job_get new1" } else { "generate_image new1" }]);
            assert_eq!(exercise_oauth_job(name, &[401, 401], false, 3600, Some(401)), expected);
        }
    }

    // Record each actual tools/call and refresh grant. Unscripted calls succeed,
    // so an accidental extra attempt fails the trace instead of hanging a test.
    fn exercise_oauth_job(
        scripted_tool: &'static str, statuses: &[u16], upload: bool, first_ttl: u64, expected_error: Option<u16>,
    ) -> Vec<String> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let dir = std::env::temp_dir().join(crate::unique_work_stem("oauth-tool"));
        fs::create_dir_all(&dir).unwrap();
        let mut server: McpServerConfig = serde_json::from_value(json!({
            "id":"test", "name":"Test", "url":format!("http://{addr}/mcp"),
            "oauth":{"accessToken":"old","refreshToken":"r0","tokenEndpoint":format!("http://{addr}/token")},
            "cachedTools":[{"name":"prepare_upload"},{"name":"job_get"}]
        })).unwrap();
        let mut statuses = statuses.to_vec().into_iter();
        let worker = thread::spawn(move || {
            let mut calls = Vec::new();
            let mut refreshes = 0;
            loop {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_full_http_req(&mut stream);
                if req.is_empty() { return calls; }
                let (headers, body) = req.split_once("\r\n\r\n").unwrap();
                if headers.starts_with("POST /token ") {
                    assert!(body.contains("grant_type=refresh_token"));
                    let refresh = body.split('&').find_map(|p| p.strip_prefix("refresh_token=")).unwrap();
                    calls.push(format!("refresh {refresh}"));
                    refreshes += 1;
                    let token = json!({"access_token":format!("new{refreshes}"),
                        "refresh_token":format!("r{refreshes}"),
                        "expires_in":if refreshes == 1 { first_ttl } else { 3600 }});
                    respond(&mut stream, "application/json", token.to_string().as_bytes());
                    continue;
                }
                if headers.starts_with("PUT /upload ") {
                    assert!(!headers.contains("Bearer"));
                    calls.push("upload".into());
                    respond(&mut stream, "application/json", br#"{"url":"https://cdn.example/img.png"}"#);
                    continue;
                }
                let rpc: Value = serde_json::from_str(body).unwrap();
                let result = match rpc["method"].as_str().unwrap() {
                    "initialize" => json!({"serverInfo":{"name":"test","version":"1"}}),
                    "notifications/initialized" => {
                        respond(&mut stream, "application/json", b"");
                        continue;
                    }
                    "tools/call" => {
                        let name = rpc["params"]["name"].as_str().unwrap();
                        let token = headers.lines().find_map(|line| line.split_once("Bearer ")).unwrap().1;
                        calls.push(format!("{name} {token}"));
                        let status = (name == scripted_tool).then(|| statuses.next()).flatten();
                        if let Some(code) = status.filter(|code| *code != 200) {
                            write!(stream, "HTTP/1.1 {code} Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
                            continue;
                        }
                        match name {
                            "prepare_upload" => json!({"structuredContent":{
                                "upload_url":format!("http://{addr}/upload"),"method":"PUT"}}),
                            "generate_image" => {
                                if upload {
                                    assert_eq!(rpc["params"]["arguments"]["image_url"], "https://cdn.example/img.png");
                                }
                                json!({"job_id":"job_42","status":"queued"})
                            }
                            "job_get" if status == Some(200) => json!({"job_id":"job_42","status":"running"}),
                            "job_get" => json!({"content":[{"type":"image","mimeType":"image/png","data":SAMPLE_PNG_B64}]}),
                            _ => panic!("unexpected tool {name}"),
                        }
                    }
                    _ => panic!("unexpected method"),
                };
                let reply = json!({"jsonrpc":"2.0","id":rpc["id"],"result":result});
                respond(&mut stream, "application/json", reply.to_string().as_bytes());
            }
        });
        if upload {
            let path = dir.join("source.png");
            fs::write(&path, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
            let manager = McpManager::new();
            manager.start_tool_call(&dir, server, "generate_image".into(), json!({}),
                vec![McpDeferredUpload {param_name:"image_url".into(), format:"prepared-upload-url".into(),
                    file_path:path, stage_dir:dir.clone()}], None, None, None, None, None).unwrap();
            let deadline = Instant::now() + Duration::from_secs(8);
            loop {
                let job = manager.list_jobs().remove(0);
                if job.state != "running" {
                    assert_eq!(job.state, "completed", "{:?}", job.error);
                    assert_eq!(job.assets.len(), 1);
                    break;
                }
                assert!(Instant::now() < deadline, "upload did not finish");
                thread::sleep(Duration::from_millis(10));
            }
        } else {
            let result = invoke_mcp_tool_with_progress(&dir, &mut server, "generate_image",
                json!({}), &dir, &AtomicBool::new(false), |_| {});
            if let Some(status) = expected_error {
                let message = result.err().expect("HTTP failure must reach the caller");
                assert!(message.contains(&format!("HTTP {status}")), "{message}");
            } else {
                assert_eq!(result.unwrap().assets.len(), 1);
                assert_eq!(server.oauth, load_mcp_servers(&dir)[0].oauth);
            }
        }
        drop(std::net::TcpStream::connect(addr).unwrap());
        let calls = worker.join().unwrap();
        fs::remove_dir_all(dir).unwrap();
        calls
    }

    #[test]
    fn direct_mcp_deferred_upload_isolates_credentials_and_preserves_signed_url() {
        let mcp = TcpListener::bind("127.0.0.1:0").unwrap();
        let upload = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}/v3/files?upload=123", upload.local_addr().unwrap());
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"upload","name":"Upload","url":format!("http://{}/mcp",mcp.local_addr().unwrap()),
            "allowPrivateNetwork":true,"oauth":{"accessToken":"server-only"},
            "headers":{"X-Api-Key":"also-server-only"}, "cachedTools":[{"name":"prepare_upload"}]
        })).unwrap();
        let test_server = thread::spawn(move || {
            let prep = json!({"upload_url":endpoint,"token":"upload-only","token_type":"Key",
                              "field_name":"photo","form_fields":{"policy":"signed-value"}});
            let (params, headers) = serve_tool(&mcp, json!({"content":[{"type":"text","text":prep.to_string()}]}));
            assert_eq!(params, json!({"name":"prepare_upload","arguments":{}}));
            assert!(headers.contains("Bearer server-only") && headers.contains("also-server-only"));

            let (mut stream, _) = upload.accept().unwrap();
            let raw = read_http_bytes(&mut stream);
            let req = String::from_utf8_lossy(&raw);
            assert!(req.starts_with("POST /v3/files?upload=123 "));
            assert!(req.to_lowercase().contains("authorization: key upload-only\r\n"));
            assert!(!req.contains("server-only"));
            assert!(req.contains("multipart/form-data; boundary="));
            assert!(req.contains("name=\"policy\"\r\n\r\nsigned-value\r\n"));
            assert!(req.contains("name=\"photo\"; filename=\"canvas.png\"\r\nContent-Type: image/png"));
            let png = base64_decode(SAMPLE_PNG_B64).unwrap();
            assert!(raw.windows(png.len()).any(|w| w == png));
            let url = "https://cdn.example/file.png?sig=%2Babc%3D&x=1&x=2";
            respond(&mut stream, "application/json", json!({"file":{"url":url}}).to_string().as_bytes());

            let (call, _) = serve_tool(&mcp, json!({"content":[{"type":"image","mimeType":"image/png","data":SAMPLE_PNG_B64}]}));
            assert_eq!(call, json!({"name":"generate_image","arguments":{"prompt":"test","reference_image_urls":[url]}}));
        });
        let dir = std::env::temp_dir().join(crate::unique_work_stem("deferred-upload"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("source.png");
        fs::write(&path, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let manager = McpManager::new();
        let job = manager.start_tool_call(&dir, server, "generate_image".into(), json!({"prompt":"test"}),
            vec![McpDeferredUpload {param_name:"reference_image_urls".into(), format:"prepared-upload-url-array".into(),
                file_path:path, stage_dir:dir.clone()}], None, None, None, None, None).unwrap();
        assert_eq!(job.state, "running");
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            let job = manager.list_jobs().remove(0);
            if job.state != "running" {
                assert_eq!(job.state, "completed", "{:?}", job.error);
                assert_eq!(job.assets.len(), 1);
                break;
            }
            assert!(Instant::now() < deadline, "deferred upload did not finish");
            thread::sleep(Duration::from_millis(10));
        }
        test_server.join().unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn direct_mcp_upload_rejects_unsafe_targets_and_supports_put() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/put", listener.local_addr().unwrap());
        let config: McpServerConfig = serde_json::from_value(json!({
            "id":"test","name":"test","url":url,"headers":{"Authorization":"Bearer mcp-secret"}
        })).unwrap();
        let png = base64_decode(SAMPLE_PNG_B64).unwrap();
        let cancel = AtomicBool::new(false);
        for target in ["https://169.254.169.254/latest", "file:///tmp/image", "http://127.0.0.1:1"] {
            let blocked = PreparedUpload::parse(&json!({"endpoint":target}), "custom").unwrap();
            assert!(blocked.send(&config, png.clone(), &cancel).unwrap_err().contains("blocked"));
        }
        let token = json!({"credential":{"access_token":"temporary"}});
        assert!(PreparedUpload::parse(&token, "custom").is_err());
        let hedra = PreparedUpload::parse(&token, "hedra").unwrap();
        assert_eq!(hedra.url, "https://api.hedra.com/v3/files");
        assert_eq!(hedra.headers["Authorization"], "Bearer temporary");
        assert!(PreparedUpload::parse(&json!({}), "hedra").is_err());
        assert!(PreparedUpload::parse(&json!({"url":url,"headers":{"Host":"other"}}),"custom").is_err());
        let put = PreparedUpload::parse(&json!({"uploadUrl":url, "method":"PUT",
            "headers":{"X-Signed":"explicit"},"api_key":"key","auth_header":"X-Upload"}), "custom").unwrap();
        let worker = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let raw = read_http_bytes(&mut stream);
            let req = String::from_utf8_lossy(&raw).to_lowercase();
            assert!(req.starts_with("put /put "));
            assert!(req.contains("x-signed: explicit") && req.contains("x-upload: key"));
            assert!(!req.contains("mcp-secret"));
            assert!(raw.ends_with(&base64_decode(SAMPLE_PNG_B64).unwrap()));
            respond(&mut stream, "application/json", br#"{"url":"https://test.example/image?x=1"}"#);
        });
        assert_eq!(put.send(&config, png, &cancel).unwrap(), "https://test.example/image?x=1");
        worker.join().unwrap();
    }

    #[test]
    fn direct_mcp_redacts_payloads_in_returned_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let config: McpServerConfig = serde_json::from_value(json!({
            "id":"test","name":"test","url":format!("http://{}",listener.local_addr().unwrap())
        })).unwrap();
        let worker = thread::spawn(move || {
            let msg = format!("Invalid image:\n data:image/png;base64,{}\n input must be a URL", "Q".repeat(250*1024));
            serve_tool(&listener, json!({"isError":true,"content":[{"type":"text","text":msg}]}));
        });
        let error = query_mcp_tool(Path::new("."), config, "prepare_upload", json!({})).unwrap_err();
        assert_eq!(error, "Invalid image: [base64 image omitted] input must be a URL");
        worker.join().unwrap();
        assert_eq!(sanitize_mcp_error(&"X".repeat(120)), "[base64 image omitted]");
        assert_eq!(sanitize_mcp_error(" \n "), "Generation failed.");
        assert_eq!(sanitize_mcp_error("data:image/jpeg;base64,ABCDEFGHIJKLMNOP\nQRSTUVWXYZabcdef\ntry again"),
            "[base64 image omitted] try again");
    }

    #[test]
    fn direct_mcp_schema_limits_typed_polls_and_cancellation_interrupts_retries() {
        let config: McpServerConfig = serde_json::from_value(json!({
            "id":"test","name":"test","cachedTools":[
                {"name":"job_get"},
                {"name":"jobs_wait","inputSchema":{"properties":{
                    "job_ids":{"type":"array","items":{"type":"integer"}},
                    "wait_seconds":{"type":"integer","maximum":10},"project_id":{"type":"string"}
                }}},
                {"name":"get_result","inputSchema":{"properties":{"id":{}},"required":["id","queue"]}}
            ]
        })).unwrap();
        let tools = PollTool::discover(&config, &json!({"team_id":"t","project_id":"p"}));
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0].request("42", Duration::from_secs(7)), json!({
            "name":"jobs_wait","arguments":{"job_ids":[42],"project_id":"p","wait_seconds":7}
        }));
        assert_eq!(tools[1].request("42", Duration::from_secs(7)), json!({
            "name":"job_get","arguments":{"job_id":"42","team_id":"t","response_format":"json"}
        }));
        let delay = poll_delay(&json!({"data":{"jobs":[{"status":"pending","retry_after":"30"}]}}));
        assert_eq!(delay, Some(30.0));
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        let start = Instant::now();
        let waiter = thread::spawn(move || wait_for_next_poll(delay, start + Duration::from_secs(3), &flag));
        thread::sleep(Duration::from_millis(20));
        cancel.store(true, Ordering::SeqCst);
        waiter.join().unwrap();
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn direct_mcp_polls_hedra_and_replicate_and_imports_completed_images() {
        for hedra in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let image_url = format!("{base}/image.png?sig=a%2Fb");
            let getter = json!({"name":"get_prediction", "inputSchema": {
                "properties":{"prediction_id":{"type":"integer"}}, "additionalProperties":false
            }});
            let mut tools = vec![getter];
            if hedra {
                tools.push(json!({"name":"get_generations","inputSchema":{
                    "additionalProperties":false, "required":["job_ids"],
                    "properties":{"job_ids":{"type":"array","items":{"type":"string"}},
                                  "wait_seconds":{"type":"number","maximum":20}}
                }}));
            }
            let config: McpServerConfig = serde_json::from_value(json!({
                "id":"mock", "name":"Direct", "url":base, "cachedTools":tools
            })).unwrap();
            let server = thread::spawn(move || {
                let pending = if hedra { json!({"job_id":"gen1","status":"pending"}) }
                    else { json!({"prediction_id":42,"status":"starting"}) };
                let (submit, _) = serve_tool(&listener, json!({"structuredContent":pending}));
                assert_eq!(submit["name"], "generate_image");
                if hedra {
                    let processing = json!({"generations":[{"job_id":"gen1","status":"processing","poll_after_seconds":0.15}]});
                    let (first, _) = serve_tool(&listener, json!({"content":[{"type":"text","text":processing.to_string()}]}));
                    let start = Instant::now();
                    let expected = json!({"name":"get_generations","arguments":{"job_ids":["gen1"],"wait_seconds":20.0}});
                    assert_eq!(first, expected);
                    let (second, _) = serve_tool(&listener, json!({"structuredContent":{
                        "generations":[{"id":"gen1","status":"complete","asset":{"url":image_url}}]
                    }}));
                    assert_eq!(second, expected);
                    assert!(start.elapsed() >= Duration::from_millis(130));
                    assert!(start.elapsed() < Duration::from_millis(1900), "ignored provider delay");
                } else {
                    let (poll, _) = serve_tool(&listener, json!({"structuredContent":{
                        "jobs":[{"job_id":42,"status":"succeeded","output_url":image_url}]
                    }}));
                    assert_eq!(poll, json!({"name":"get_prediction","arguments":{"prediction_id":42}}));
                }
                let (mut stream, _) = listener.accept().unwrap();
                assert!(read_full_http_req(&mut stream).starts_with("GET /image.png?sig=a%2Fb "));
                respond(&mut stream, "image/png", &base64_decode(SAMPLE_PNG_B64).unwrap());
            });
            let dir = std::env::temp_dir().join(crate::unique_work_stem("direct-poll"));
            fs::create_dir_all(&dir).unwrap();
            let out = invoke_with_poll_timeout(&config, "generate_image",
                json!({"team_id":"hidden","project_id":"hidden"}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(25)).unwrap();
            assert_eq!(out.assets.len(), 1, "{out:?}");
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
            server.join().unwrap();
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn end_to_end_streamable_http_sse_mcp_forwards_session_and_downloads_image() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let png_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        let img_url = format!("http://{addr}/rendered.png");

        let server_thread = thread::spawn(move || {
            for _ in 0..7 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let req_str = read_full_http_req(&mut stream);
                let first_line = req_str.lines().next().unwrap_or("");

                if first_line.starts_with("GET /rendered.png") {
                    let headers = req_str.to_ascii_lowercase();
                    assert!(headers.contains("authorization: bearer secret\r\n"));
                    assert!(headers.contains("x-studio: project-a\r\n"));
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png_bytes.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(&png_bytes);
                    continue;
                }

                let body = req_str.split("\r\n\r\n").nth(1).unwrap_or("");
                let parsed: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
                let method = parsed.get("method").and_then(Value::as_str).unwrap_or("");
                let id = parsed.get("id").and_then(Value::as_u64).unwrap_or(0);

                if method == "initialize" {
                    let sse = format!(
                        "event: message\ndata: {}\n\n",
                        json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"MockHTTP","version":"1.0"}}})
                    );
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: sess-xyz\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        sse.len(),
                        sse
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "notifications/initialized" {
                    let _ = stream.write_all(
                        b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                } else if method == "tools/list" {
                    assert!(req_str.to_ascii_lowercase().contains("mcp-session-id: sess-xyz"));
                    let payload = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "tools": [{
                                "name": "generate_image",
                                "description": "Generate studio image",
                                "inputSchema": { "type": "object", "properties": { "prompt": { "type": "string" } } }
                            }]
                        }
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "tools/call" {
                    let sse = format!(
                        "data: {}\n\n",
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "content": [{
                                    "type": "text",
                                    "text": json!({ "status": "done", "image_url": img_url }).to_string()
                                }]
                            }
                        })
                    );
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        sse.len(),
                        sse
                    );
                    let _ = stream.write_all(resp.as_bytes());
                }
            }
        });

        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-mcp-http-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let cfg = McpServerConfig {
            id: "mock-http".to_string(),
            name: "Mock HTTP".to_string(),
            provider_hint: "higgsfield".to_string(),
            transport: "http".to_string(),
            enabled: true,
            command: String::new(),
            args: Vec::new(),
            env: HashMap::new(),
            url: format!("http://{addr}/mcp"),
            headers: HashMap::from([
                ("Authorization".to_string(), "Bearer secret".to_string()),
                ("X-Studio".to_string(), "project-a".to_string()),
            ]),
            oauth: None,
            timeout_seconds: 15,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };

        let conn = connect_and_list_tools(&tmp, cfg);
        assert!(conn.ok, "http connect failed: {:?}", conn.error);
        assert_eq!(conn.tools.len(), 1);
        assert_eq!(conn.tools[0].name, "generate_image");

        let out_dir = tmp.join("job-http");
        fs::create_dir_all(&out_dir).unwrap();
        let (assets, _) = invoke_mcp_tool(
            &conn.server,
            "generate_image",
            json!({ "prompt": "leica studio" }),
            &out_dir,
        )
        .expect("invoke http tool");
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].mime_type, "image/png");
        let saved = fs::read(&assets[0].path).unwrap();
        assert_eq!(&saved[..8], PNG_MAGIC);

        server_thread.join().unwrap();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn converts_white_on_black_mask_png_to_alpha_transparency_png() {
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-alpha-mask-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let src = tmp.join("mask.png");
        let dst = tmp.join("alpha_mask.png");
        // Write a 2x1 RGBA PNG (left pixel = white 255 -> edit/transparent; right pixel = black 0 -> keep/opaque)
        crate::formats::write_rgba_png(&src, 2, 1, &[255, 255, 255, 255, 0, 0, 0, 255])
            .expect("write test mask");

        convert_white_mask_to_alpha_png(&src, &dst).expect("convert alpha mask");
        let bytes = fs::read(&dst).unwrap();
        assert_eq!(&bytes[..8], PNG_MAGIC);

        // Verify left pixel alpha == 0 (transparent = edit), right pixel alpha == 255 (opaque = preserve)
        let decoded = image::open(&dst).expect("decode alpha mask").to_rgba8();
        assert_eq!(decoded.dimensions(), (2, 1));
        assert_eq!(decoded.get_pixel(0, 0)[3], 0);
        assert_eq!(decoded.get_pixel(1, 0)[3], 255);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wave19_multipart_numbers_control_byte_ranges_and_must_form_a_permutation() {
        let parts = json!({"parts":[{"partNumber":2,"url":"second"},{"part_number":1,"url":"first"}]});
        let plan = plan_multipart_transfers(&parts, b"abcdefg", false).unwrap();
        assert_eq!((plan[0].url, plan[0].bytes), ("first", &b"abcd"[..]));
        assert_eq!((plan[1].url, plan[1].bytes), ("second", &b"efg"[..]));
        let implicit = json!({"parts":["one",{"url":"two"}]});
        assert_eq!(plan_multipart_transfers(&implicit, b"ab", false).unwrap()[1].bytes, b"b");
        for bad in [json!(0), json!(1), json!(3), json!(-1), json!(1.5), json!("2"), Value::Null] {
            let invalid = json!({"parts":[{"partNumber":1,"url":"one"},{"part_number":bad,"url":"two"}]});
            assert!(plan_multipart_transfers(&invalid, b"ab", false).is_err(), "{invalid}");
        }
    }

    #[test]
    fn wave19_reserved_id_requires_transfer_and_successful_completion_unless_inline() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave19-upload"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        let mock = r#"import json,sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        args = req['params']['arguments']
        if req['params']['name'] == 'upload_asset':
            result = {'structuredContent':{'asset_id':'asset_reserved_123'}}
            if args.get('team_id'):
                assert args['file_size'] == 90 * 1024 and 'data' not in args
                result['structuredContent']['upload'] = {'id':'upload_123','parts':[
                    {'part_number':1,'upload_url':'https://example.test/upload'}]}
        else:
            assert req['params']['name'] == 'upload_asset_complete'
            assert args['upload_id'] == 'upload_123'
            assert open(sys.argv[1], 'rb').read() == bytes([1]) * (90 * 1024)
            result = {'structuredContent':{'asset_id':'asset_complete_456'}}
            if args['project_id'] == 'fallback': result = {'structuredContent':{'status':'ready'}}
            if args['project_id'] == 'failed': result = {'structuredContent':{'status':'failed'}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}),flush=True)
"#;
        let mut server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,dir.join("put")]})).unwrap();
        let upload = |server: &mut McpServerConfig| upload_scenario_asset(&dir, server, &src, None, None, &AtomicBool::new(false));
        fs::write(&src, vec![1; 90 * 1024]).unwrap();
        assert!(upload(&mut server).unwrap_err().contains("Missing upload_id"));
        for project in ["complete", "fallback", "failed"] {
            let result = upload_scenario_asset_with_put(&dir, &mut server, &src, Some("team"), Some(project),
                &AtomicBool::new(false), |part| {
                    assert_eq!(part.url, "https://example.test/upload");
                    fs::write(dir.join("put"), part.bytes).unwrap();
                    Ok(())
                });
            fs::remove_file(dir.join("put")).unwrap();
            match project {
                "failed" => assert!(result.unwrap_err().contains("upload failed")),
                "fallback" => assert_eq!(result.unwrap(), "asset_reserved_123"),
                _ => assert_eq!(result.unwrap(), "asset_complete_456"),
            }
        }
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        assert_eq!(upload(&mut server).unwrap(), "asset_reserved_123");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave20_upload_checks_nested_asset_failure_and_empty_inline_parts() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave20-upload"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        let mock = r#"import json,sys
initial, completion = map(json.loads, sys.argv[1:])
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name, args = req['params']['name'], req['params']['arguments']
        if name == 'upload_asset':
            assert args.get('data') or args['file_size'] == 80 * 1024
            result = {'structuredContent':initial}
        else:
            assert name == 'upload_asset_complete' and args['upload_id'] == initial['upload_id']
            result = {'structuredContent':completion}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let upload = |initial: Value, completion: Value| {
            let mut server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,initial.to_string(),completion.to_string()]})).unwrap();
            let mut puts = 0;
            let result = upload_scenario_asset_with_put(&dir, &mut server, &src, None, None, &AtomicBool::new(false),
                |part| {
                    assert_eq!(part.bytes, vec![1; 80 * 1024]);
                    puts += 1;
                    Ok(())
                });
            assert_eq!(puts, usize::from(initial["upload_url"].is_string()));
            result
        };
        fs::write(&src, vec![1; 80 * 1024]).unwrap();
        let reserved = json!({"asset_id":"asset_reserved_123","upload_id":"u1",
            "upload_url":"https://example.test/upload"});
        for failed in [json!({"asset":{"id":"asset_reserved_123","status":"failed"}}),
                       json!({"asset":{"status":"failed"}})] {
            assert_eq!(upload(reserved.clone(), failed).unwrap_err(), "Remote asset upload failed");
        }
        let ready = json!({"asset":{"id":"asset_ok_123","status":"ready"}});
        assert_eq!(upload(reserved, ready.clone()).unwrap(), "asset_ok_123");
        assert_eq!(upload_fields(&[json!({"upload":{"id":"u1","asset":ready["asset"]}})]).unwrap(),
            json!({"upload_id":"u1","asset_id":"asset_ok_123"}));
        assert_eq!(upload(json!({"asset_id":"asset_reserved_123","parts":[]}), Value::Null).unwrap_err(),
            "Missing upload_id for presigned transfer");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let inline = json!({"asset_id":"asset_uploaded_123","status":"ready","parts":[]});
        assert_eq!(upload(inline, Value::Null).unwrap(), "asset_uploaded_123");
        let inline_asset_urls = json!({"asset":{"id":"asset_uploaded_123","status":"ready",
            "urls":["https://cdn.example/image.png"]}});
        assert_eq!(upload(inline_asset_urls, Value::Null).unwrap(), "asset_uploaded_123");
        assert_eq!(upload(json!({"upload_id":"u1","parts":[]}), ready).unwrap(), "asset_ok_123");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn scenario_multipart_upload_uses_upload_url_and_completes_without_parts_key() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let stop_srv = Arc::clone(&stop);
        let put_received = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let put_srv = Arc::clone(&put_received);
        listener.set_nonblocking(true).unwrap();

        let srv_thread = thread::spawn(move || {
            while !stop_srv.load(std::sync::atomic::Ordering::SeqCst) {
                let mut stream = match listener.accept() {
                    Ok((s, _)) => s,
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(_) => break,
                };
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let req = read_full_http_req(&mut stream);
                let first = req.lines().next().unwrap_or("");

                if first.starts_with("PUT /s3-part-1") {
                    // Drain any remaining body bytes if split across packets
                    put_srv.store(true, std::sync::atomic::Ordering::SeqCst);
                    let _ = stream.write_all(
                        b"HTTP/1.1 200 OK\r\nETag: \"abc123\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    continue;
                }

                let body = req.split("\r\n\r\n").nth(1).unwrap_or("");
                let parsed: Value = serde_json::from_str(body.trim()).unwrap_or(Value::Null);
                let method = parsed.get("method").and_then(Value::as_str).unwrap_or("");
                let id = parsed.get("id").and_then(Value::as_u64).unwrap_or(0);

                if method == "notifications/initialized" {
                    let _ = stream.write_all(
                        b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                } else if method == "initialize" {
                    let payload = json!({
                        "jsonrpc": "2.0", "id": id,
                        "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "ScenarioMock", "version": "1.0" } }
                    })
                    .to_string();
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", payload.len(), payload);
                    let _ = stream.write_all(resp.as_bytes());
                } else if method == "tools/call" {
                    let tname = parsed.pointer("/params/name").and_then(Value::as_str).unwrap_or("");
                    let targs = parsed.pointer("/params/arguments").cloned().unwrap_or(Value::Null);
                    let reserved = targs["team_id"] == "reserved";
                    let res_text = if tname == "upload_asset" && reserved {
                        assert_eq!(targs["file_size"], 90 * 1024);
                        assert!(targs.get("data").is_none());
                        json!({"asset_id":"asset_reserved_123", "upload":{"id":"upload_123","parts":[
                            {"part_number":1,"upload_url":format!("http://{addr}/s3-part-1?sig=ok")}
                        ]}}).to_string()
                    } else if tname == "upload_asset" {
                        json!({
                            "upload_id": "upl_mock_123",
                            "parts": [{
                                "part_number": 1,
                                "upload_url": format!("http://{addr}/s3-part-1?sig=ok"),
                                "content_length": 90000
                            }],
                            "part_size": 6000000
                        })
                        .to_string()
                    } else if tname == "upload_asset_complete" {
                        assert!(put_srv.load(Ordering::SeqCst));
                        assert_eq!(targs["upload_id"], if reserved { "upload_123" } else { "upl_mock_123" });
                        assert!(targs.get("parts").is_none(), "upload_asset_complete must not send unknown 'parts' field");
                        if targs["project_id"] == "fallback" {
                            json!({"status":"ready"}).to_string()
                        } else {
                            json!({ "asset_id": "asset_uploaded_999", "status": "ready" }).to_string()
                        }
                    } else {
                        "{}".to_string()
                    };
                    let payload = json!({
                        "jsonrpc": "2.0", "id": id,
                        "result": { "content": [{ "type": "text", "text": res_text }] }
                    })
                    .to_string();
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", payload.len(), payload);
                    let _ = stream.write_all(resp.as_bytes());
                }
            }
        });

        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-scenario-up-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let big_png = tmp.join("canvas.png");
        let mut fake_png = PNG_MAGIC.to_vec();
        fake_png.resize(90 * 1024, 0x42);
        fs::write(&big_png, &fake_png).unwrap();

        let mut srv = McpServerConfig {
            id: "scenario".to_string(),
            name: "Scenario".to_string(),
            provider_hint: "scenario".to_string(),
            transport: "http".to_string(),
            enabled: true,
            command: String::new(),
            args: Vec::new(),
            env: HashMap::new(),
            url: format!("http://{addr}/mcp"),
            headers: HashMap::new(),
            oauth: None,
            timeout_seconds: 15,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };

        let asset_id = upload_scenario_asset(
            &tmp,
            &mut srv,
            &big_png,
            Some("team_1"),
            Some("proj_1"),
            &AtomicBool::new(false),
        )
            .expect("scenario multipart upload");
        assert_eq!(asset_id, "asset_uploaded_999");
        assert!(put_received.load(std::sync::atomic::Ordering::SeqCst));
        for (project, expected) in [("complete", "asset_uploaded_999"), ("fallback", "asset_reserved_123")] {
            put_received.store(false, Ordering::SeqCst);
            let id = upload_scenario_asset(&tmp, &mut srv, &big_png, Some("reserved"), Some(project),
                &AtomicBool::new(false)).unwrap();
            assert_eq!(id, expected);
            assert!(put_received.load(Ordering::SeqCst));
        }

        stop.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = srv_thread.join();
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wave4_contain_scales_both_ways_within_clamped_bounds() {
        let mut temps = crate::TempFileGuard::default();
        let src = temps.path(&std::env::temp_dir(), "contain-input", "jpg");
        let dst = temps.path(&std::env::temp_dir(), "contain-output", "png");
        for (w, h, tw, th, expected) in [
            (100, 100, 200, 100, (100, 100)),
            (301, 100, 200, 100, (200, 66)),
            (1200, 1200, 600, 300, (300, 300)),
            (1536, 1024, 6000, 4000, (6000, 4000)),
            (1024, 1024, 1920, 1080, (1080, 1080)),
            (4096, 1, u32::MAX, 10, (16384, 4)),
            (1, 1, 0, 100, (1, 1)),
        ] {
            image::RgbImage::new(w, h).save(&src).unwrap();
            let size = fit_image_to_png_dimensions_with_mode(&|| Ok(()), &src, &dst, tw, th, ImageFit::Contain).unwrap();
            assert_eq!(size, expected);
            assert_eq!(image::image_dimensions(&dst).unwrap(), expected);
        }
    }

    #[test]
    fn fits_generated_image_to_exact_selection_png_dimensions() {
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-fit-png-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("raw_1x1.png");
        let dst = tmp.join("fitted_64x48.png");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();

        fit_image_to_png_dimensions(&|| Ok(()), &src, &dst, 64, 48).expect("fit image to 64x48 PNG");
        let bytes = fs::read(&dst).unwrap();
        assert_eq!(&bytes[..8], PNG_MAGIC);
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        assert_eq!((w, h), (64, 48));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn keychain_scrubs_secrets_from_json_and_roundtrips_cleanly() {
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-keychain-test"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let mut headers = HashMap::new();
        headers.insert("Authorization".into(), "Key fal_super_secret_12345".into());
        headers.insert("X-Custom-Label".into(), "public-tag".into());

        let srv = McpServerConfig {
            id: "fal-kc".into(),
            name: "fal.ai".into(),
            provider_hint: "fal".into(),
            transport: "http".into(),
            enabled: true,
            command: String::new(),
            args: Vec::new(),
            env: HashMap::new(),
            url: "https://mcp.fal.ai/mcp-relay".into(),
            headers,
            oauth: Some(McpOAuthState {
                access_token: Some("oauth_access_xyz987".into()),
                refresh_token: Some("oauth_refresh_abc654".into()),
                expires_at_ms: Some(9_999_999_999_999),
                token_endpoint: Some("https://mcp.fal.ai/token".into()),
                client_id: Some("client_pub".into()),
                client_secret: Some("client_secret_999".into()),
                scope: Some("read write".into()),
            }),
            timeout_seconds: 120,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };

        save_mcp_servers(&tmp, &[srv]).expect("save with keychain");
        let on_disk = fs::read_to_string(store_path(&tmp)).expect("read json");
        assert!(!on_disk.contains("fal_super_secret_12345"), "API key leaked to disk!");
        assert!(!on_disk.contains("oauth_access_xyz987"), "OAuth access token leaked to disk!");
        assert!(!on_disk.contains("oauth_refresh_abc654"), "OAuth refresh token leaked to disk!");
        assert!(!on_disk.contains("client_secret_999"), "OAuth client secret leaked to disk!");
        assert!(on_disk.contains(KEYCHAIN_SENTINEL), "sentinel missing");
        assert!(on_disk.contains("public-tag"), "non-secret header lost");

        let loaded = load_mcp_servers(&tmp);
        assert_eq!(loaded.len(), 1);
        assert_eq!(
            loaded[0].headers.get("Authorization").map(String::as_str),
            Some("Key fal_super_secret_12345")
        );
        let oa = loaded[0].oauth.as_ref().expect("oauth hydrated");
        assert_eq!(oa.access_token.as_deref(), Some("oauth_access_xyz987"));
        assert_eq!(oa.refresh_token.as_deref(), Some("oauth_refresh_abc654"));
        assert_eq!(oa.client_secret.as_deref(), Some("client_secret_999"));

        delete_mcp_server(&tmp, "fal-kc").expect("delete server");
        assert_eq!(keychain_read_secret(&tmp, "fal-kc"), KeychainRead::NotFound);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn security_s1_s3_s5_s6_url_injection_resurrection_and_outage_hardening() {
        // S1: reject newline injection, control chars, file://, and non-loopback plain http when required
        assert!(validate_http_url("https://mcp.example.com/a\noutput = /tmp/pwn", true).is_err());
        assert!(validate_http_url("file:///etc/passwd", true).is_err());
        assert!(validate_http_url("http://evil.example/mcp", false).is_err());
        assert!(validate_http_url("http://127.0.0.1:47321/mcp", false).is_ok());
        assert!(validate_http_url("https://mcp.fal.ai/v1", false).is_ok());

        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-sec-s3s6"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let mut hdrs = HashMap::new();
        hdrs.insert("Authorization".to_string(), "Bearer secret-key-A".to_string());
        let mut env_map = HashMap::new();
        env_map.insert("REPLICATE_API_TOKEN".to_string(), "r8_stdio_secret_777".to_string());
        env_map.insert("PUBLIC_MODE".to_string(), "fast".to_string());

        let srv = McpServerConfig {
            id: "sec-test".to_string(),
            name: "SecTest".to_string(),
            provider_hint: "custom".to_string(),
            transport: "http".to_string(),
            enabled: true,
            command: String::new(),
            args: Vec::new(),
            env: env_map,
            url: "https://host-a.example/mcp".to_string(),
            headers: hdrs,
            oauth: None,
            timeout_seconds: 60,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };
        save_mcp_servers(&tmp, &[srv.clone()]).expect("save");
        let raw_json = fs::read_to_string(store_path(&tmp)).unwrap();
        // S5: stdio env token also scrubbed from disk!
        assert!(!raw_json.contains("r8_stdio_secret_777"));
        assert!(!raw_json.contains("secret-key-A"));
        assert!(raw_json.contains("PUBLIC_MODE"));

        // S5: UI redaction never exposes raw secrets to webview
        let redacted = srv.redacted_for_ui();
        assert_eq!(redacted.headers.get("Authorization").map(String::as_str), Some(KEYCHAIN_SENTINEL));
        assert_eq!(redacted.env.get("REPLICATE_API_TOKEN").map(String::as_str), Some(KEYCHAIN_SENTINEL));

        // S6: temporary keychain failure preserves sentinels instead of permanently wiping logins!
        let fail_acct = keychain_account_name(&tmp, "sec-test");
        test_keychain_fail_accounts().lock().unwrap().insert(fail_acct.clone());
        let during_outage = load_mcp_servers(&tmp);
        assert_eq!(during_outage[0].headers.get("Authorization").map(String::as_str), Some(KEYCHAIN_SENTINEL));
        save_mcp_servers(&tmp, &during_outage).expect("save during outage");
        test_keychain_fail_accounts().lock().unwrap().remove(&fail_acct);
        let after_outage = load_mcp_servers(&tmp);
        assert_eq!(after_outage[0].headers.get("Authorization").map(String::as_str), Some("Bearer secret-key-A"));

        // S3: removing Authorization header deletes it from keychain so it NEVER resurrects!
        let mut cleared = after_outage[0].clone();
        cleared.headers.remove("Authorization");
        cleared.env.remove("REPLICATE_API_TOKEN");
        save_mcp_servers(&tmp, &[cleared]).expect("save cleared");
        assert_eq!(keychain_read_secret(&tmp, "sec-test"), KeychainRead::NotFound);
        let reloaded = load_mcp_servers(&tmp);
        assert!(!reloaded[0].headers.contains_key("Authorization"), "deleted key resurrected!");

        // S6: corrupt mcp_servers.json backs up and returns Err instead of silently wiping!
        fs::write(store_path(&tmp), "{ broken json").unwrap();
        assert!(load_mcp_servers_checked(&tmp).is_err());

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn auto_caps_oversized_4k_canvas_upload_payload() {
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-cap-upload"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // Opaque 3200x1600 image -> auto-resized to <=2048px and encoded as compact JPEG data-URI
        let opaque_path = tmp.join("big_opaque.png");
        let img = image::RgbaImage::from_pixel(3200, 1600, image::Rgba([40, 120, 210, 255]));
        img.save(&opaque_path).expect("save 3200x1600 png");

        let uri = encode_bound_image_for_mcp(&opaque_path, false, true).expect("encode opaque");
        assert!(uri.starts_with("data:image/jpeg;base64,"), "expected jpeg data URI for oversized opaque image");
        let b64 = uri.strip_prefix("data:image/jpeg;base64,").unwrap();
        let decoded = image::load_from_memory(&base64_decode(b64).unwrap()).unwrap();
        assert!(decoded.width() <= 2048 && decoded.height() <= 2048);
        assert_eq!((decoded.width(), decoded.height()), (2048, 1024));

        // Transparent 2400x1200 image -> auto-resized to <=2048px and keeps lossless PNG alpha!
        let alpha_path = tmp.join("big_alpha.png");
        let mut aimg = image::RgbaImage::from_pixel(2400, 1200, image::Rgba([200, 50, 90, 255]));
        aimg.put_pixel(10, 10, image::Rgba([0, 0, 0, 0]));
        aimg.save(&alpha_path).expect("save alpha png");

        let auri = encode_bound_image_for_mcp(&alpha_path, false, true).expect("encode alpha");
        assert!(auri.starts_with("data:image/png;base64,"), "expected png data URI for transparent image");
        let ab64 = auri.strip_prefix("data:image/png;base64,").unwrap();
        let adec = image::load_from_memory(&base64_decode(ab64).unwrap()).unwrap();
        assert_eq!((adec.width(), adec.height()), (2048, 1024));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn mcp_http_preserves_responses_over_10mb_and_surfaces_read_errors() {
        use std::net::TcpListener;
        // 11 MB JSON body (exceeds ureq::Response::into_string()'s 10 MB limit!)
        let big_payload = "A".repeat(11 * 1024 * 1024);
        let body = format!(r#"{{"jsonrpc":"2.0","id":1,"result":{{"blob":"{big_payload}"}}}}"#);
        let body_len = body.len();

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().unwrap().port();
        let body_clone = body.clone();
        let server = thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = read_full_http_req(&mut stream);
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body_clone.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.write_all(body_clone.as_bytes());
                let _ = stream.flush();
            }
        });

        let url = format!("http://127.0.0.1:{port}/mcp");
        let empty_headers = HashMap::new();
        let (status, _hdrs, got_body) =
            http_request_raw("POST", &url, Some(&url), &empty_headers, None, Some(("application/json", b"{}")), 30)
                .expect("11 MB MCP HTTP response must succeed");
        server.join().unwrap();
        assert_eq!(status, 200);
        assert_eq!(got_body.len(), body_len, "11 MB response must arrive intact without silent truncation!");

        // Truncated Content-Length stream must return Err, NEVER silent empty string
        let bad_listener = TcpListener::bind("127.0.0.1:0").expect("bind bad");
        let bad_port = bad_listener.local_addr().unwrap().port();
        let bad_server = thread::spawn(move || {
            if let Ok((mut stream, _)) = bad_listener.accept() {
                let _ = read_full_http_req(&mut stream);
                let _ = stream.write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 50000\r\nConnection: close\r\n\r\n{\"partial\":",
                );
                let _ = stream.flush();
            }
        });
        let bad_url = format!("http://127.0.0.1:{bad_port}/mcp");
        let bad_res = http_request_raw("POST", &bad_url, Some(&bad_url), &empty_headers, None, Some(("application/json", b"{}")), 10);
        bad_server.join().unwrap();
        assert!(bad_res.is_err(), "truncated response must return Err, not empty string");
    }

    #[test]
    fn wave3_mcp_private_access_scoped_to_configured_authority() {
        use ureq::Resolver;
        for url in [
            "http://192.168.1.50:8188/mcp", "http://100.64.1.2:8080/mcp",
            "http://172.17.0.2:8000/mcp", "http://[fd00::5]:8188/mcp",
            "http://127.0.0.1:8188/mcp", "http://[::1]:8188/mcp",
        ] {
            let (parsed, resolver) = validate_outbound_fetch_url(url, Some(url)).unwrap();
            let authority = normalized_authority(&parsed).unwrap();
            assert_eq!(resolver.resolve(&authority).unwrap(), [authority.parse::<SocketAddr>().unwrap()]);
            let image = parsed.join("/image.png").unwrap();
            assert!(validate_outbound_fetch_url(image.as_str(), Some(url)).is_ok());
            assert!(validate_sse_post_endpoint(url, image.as_str()).is_ok());
            let mut chain = OutboundChain::new(url, Some(url)).unwrap();
            chain.redirect("/mcp/", false).unwrap();
            assert!(chain.agent().is_ok() && chain.send_headers);
            chain.redirect("https://cdn.example/image", true).unwrap();
            assert!(chain.agent().is_ok() && !chain.send_headers);
            chain.redirect(url, true).unwrap();
            assert!(chain.agent().is_err() && !chain.send_headers);
            let mut other = image;
            other.set_port(Some(9999)).unwrap();
            assert!(validate_outbound_fetch_url(other.as_str(), Some(url)).is_err());
        }
        let (_, dns) = validate_outbound_fetch_url("http://studio.lan:80/image", Some("http://STUDIO.LAN/mcp")).unwrap();
        let lan = "10.0.0.42:80".parse().unwrap();
        assert!(dns.checked_addrs("studio.lan:80", vec![lan]).is_ok());
        assert!(dns.checked_addrs("studio.lan:81", vec![lan]).is_err());
        assert!(dns.checked_addrs("other.lan:80", vec![lan]).is_err());
        assert!(dns.checked_addrs("studio.lan:80", vec![lan, "8.8.8.8:80".parse().unwrap()]).is_err());
        for host in ["0.0.0.0", "169.254.169.254", "224.0.0.1", "[::]", "[fe80::1]", "[ff02::1]"] {
            let url = format!("http://{host}/mcp");
            assert!(validate_outbound_fetch_url(&url, Some(&url)).is_err(), "{url}");
        }
    }

    #[test]
    fn wave4_mcp_private_dns_and_vision_lan_are_origin_scoped() {
        let llm = "http://192.168.1.50:11434/v1/chat/completions";
        let mut chain = OutboundChain::new(llm, Some(llm)).unwrap();
        assert!(chain.agent().is_ok());
        chain.redirect("/v1/chat/completions/", false).unwrap();
        assert!(chain.agent().is_ok() && chain.send_headers);
        for other in ["http://192.168.1.50:80/", "https://other.example/", "http://169.254.169.254/"] {
            assert!(chain.redirect(other, false).is_err());
        }
        let metadata = "http://169.254.169.254/latest/meta-data";
        assert!(http_post_raw(metadata, &HashMap::new(), None, "{}", 5, None)
            .unwrap_err().contains("Blocked SSRF destination"));

        for host in ["evil.example.com", "studio.ts.net.example", "notlocal.example.org."] {
            let url = format!("https://{host}/mcp");
            let (_, dns) = validate_outbound_fetch_url(&url, Some(&url)).unwrap();
            let authority = format!("{host}:443");
            for ip in ["10.0.0.1", "192.168.1.50", "127.0.0.1", "::1", "fd00::1", "169.254.169.254"] {
                let err = dns.check_ip(&authority, ip.parse().unwrap()).unwrap_err();
                assert!(err.to_string().contains("Blocked SSRF destination"));
            }
            assert!(dns.check_ip(&authority, "8.8.8.8".parse().unwrap()).is_ok());
        }
        for host in ["192.168.1.50", "studio", "studio.local", "studio.lan", "studio.internal",
            "studio.home.arpa", "studio.fleet.ts.net", "studio.localdomain"] {
            let url = format!("https://{host}:8443/mcp");
            let (_, dns) = validate_outbound_fetch_url(&url, Some(&url)).unwrap();
            let authority = format!("{host}:8443");
            for ip in ["192.168.1.50", "127.0.0.1", "::1"] {
                assert!(dns.check_ip(&authority, ip.parse().unwrap()).is_ok());
            }
            assert!(dns.check_ip(&authority, "169.254.169.254".parse().unwrap()).is_err());
        }
    }

    #[test]
    fn wave4_mcp_local_image_authority_never_grants_headers_or_lan_access() {
        for (transport, url, local) in [
            ("stdio", "", true), ("http", "http://localhost:8000/mcp", true),
            ("http", "https://api.example.com/mcp", false),
        ] {
            let server: McpServerConfig = serde_json::from_value(json!({
                "id":"studio", "name":"Studio", "transport":transport, "url":url,
                "headers":{"Authorization":"Bearer secret"}
            })).unwrap();
            for host in ["localhost", "127.0.0.1", "[::1]", "192.168.1.50", "10.0.0.1", "169.254.169.254"] {
                for scheme in ["http", "https"] {
                    let image = format!("{scheme}://{host}:8188/view?filename=out.png");
                    let mut chain = OutboundChain::image(&image, &server).unwrap();
                    assert!(!chain.send_headers);
                    assert_eq!(chain.agent().is_ok(), local && is_loopback_url(&image), "{image}");
                    chain.redirect("https://cdn.example/image", true).unwrap();
                    chain.redirect(&image, true).unwrap();
                    assert!(chain.agent().is_err());
                }
            }
        }
    }

    #[test]
    fn wave4_mcp_loopback_comfyui_download_uses_another_port_without_credentials() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/view?filename=out.png", listener.local_addr().unwrap());
        let mcp = TcpListener::bind("127.0.0.1:0").unwrap();
        let http = thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_full_http_req(&mut stream).to_ascii_lowercase();
                assert!(req.starts_with("get /view?filename=out.png "));
                assert!(!req.contains("authorization:") && !req.contains("x-token:"));
                let png = base64_decode(SAMPLE_PNG_B64).unwrap();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", png.len()).unwrap();
                stream.write_all(&png).unwrap();
            }
        });
        for transport in ["stdio", "http"] {
            let server = serde_json::from_value(json!({
                "id":"studio", "name":"Studio", "transport":transport,
                "url":format!("http://{}/mcp", mcp.local_addr().unwrap()),
                "headers":{"Authorization":"Bearer secret","X-Token":"secret"}
            })).unwrap();
            assert_eq!(download_image_bytes(&url, true, &server, None).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
        }
        http.join().unwrap();
    }

    #[test]
    fn wave4_mcp_post_redirect_keeps_session_only_on_same_origin() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mcp", listener.local_addr().unwrap());
        let http = thread::spawn(move || {
            for (path, location) in [("/mcp", "/mcp/"), ("/mcp/", "https://other.example/")] {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_full_http_req(&mut stream).to_ascii_lowercase();
                assert!(req.starts_with(&format!("post {path} ")));
                assert!(req.contains("authorization: bearer secret\r\n"));
                assert!(req.contains("mcp-session-id: session\r\n"));
                assert!(req.ends_with("{}"));
                write!(stream, "HTTP/1.1 307 Temporary Redirect\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
            }
        });
        let headers = HashMap::from([("Authorization".into(), "Bearer secret".into())]);
        let err = http_post_raw(&url, &headers, Some("session"), "{}", 5, None).unwrap_err();
        assert!(err.contains("Blocked cross-origin"), "{err}");
        http.join().unwrap();
    }

    #[test]
    fn wave3b_mcp_image_headers_follow_only_unbroken_same_origin_redirects() {
        let mut server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://STUDIO.example:443/mcp",
            "headers":{"X-Studio":"project-a"}, "oauth":{"accessToken":"private-token"}
        })).unwrap();
        let same = "https://studio.example/assets/42.png";
        let agent = ureq::AgentBuilder::new().redirects(0).build();
        let assert_uncredentialed = |request: ureq::Request| {
            assert_eq!(request.header("Authorization"), None);
            assert_eq!(request.header("X-Studio"), None);
        };
        for target in [
            "https://cdn.example/image.png",
            "https://studio.example.other.example/image.png",
            "http://studio.example/image.png",
            "https://studio.example:8443/image.png",
        ] {
            let mut chain = OutboundChain::image(same, &server).unwrap();
            for hop in [same, "https://studio.example:443/second"] {
                chain.redirect(hop, true).unwrap();
                let request = image_download_request(&agent, &chain, &server);
                assert_eq!(request.header("Authorization"), Some("Bearer private-token"));
                assert_eq!(request.header("X-Studio"), Some("project-a"));
            }
            chain.redirect(target, true).unwrap();
            assert_uncredentialed(image_download_request(&agent, &chain, &server));
            chain.redirect(same, true).unwrap();
            assert_uncredentialed(image_download_request(&agent, &chain, &server));
            let direct = OutboundChain::image(target, &server).unwrap();
            assert_uncredentialed(image_download_request(&agent, &direct, &server));
        }
        server.transport = "stdio".into();
        let direct = OutboundChain::image(same, &server).unwrap();
        assert_uncredentialed(image_download_request(&agent, &direct, &server));
    }

    fn running_image_job() -> McpRunJob {
        serde_json::from_value(json!({
            "jobId":"job", "serverId":"image", "serverName":"Image", "toolName":"generate",
            "state":"running", "createdAtMs":0, "assets":[], "textOutput":""
        })).unwrap()
    }

    #[test]
    fn wave20_mixed_poll_wrappers_discard_only_unowned_fields() {
        let jobs = json!([{"id":"X","status":"completed","asset_id":"asset_foreign_X"},{"id":"B"}]);
        let assets = json!([{"id":"asset_foreign_X"}]);
        let scoped = json!({"jobs":[{"id":"B"}]});
        for (mut reply, expected) in [
            (json!({"jobs":jobs,"assets":assets}), scoped.clone()),
            (json!({"status":"success","data":{"jobs":jobs},"assets":assets}), json!({"data":scoped})),
            (json!({"result":{"status":"success","data":{"jobs":jobs,"images":assets}},"url":"foreign"}),
             json!({"result":{"data":scoped}})),
        ] {
            let owners = scope_polled_jobs(&mut reply, "B");
            assert!(owners.requested && owners.foreign);
            assert_eq!(reply, expected);
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.completed_ids.is_empty());
            assert_eq!(job.unsettled_jobs, [(Cow::Borrowed("B"), &json!({"id":"B"}))]);
        }
        for original in [
            json!({"job":{"id":"B"},"asset_id":"asset_render_B"}),
            json!({"jobs":[{"id":"B"}],"status":"success","assets":[{"id":"asset_render_B"}]}),
        ] {
            let mut reply = original.clone();
            let owners = scope_polled_jobs(&mut reply, "B");
            assert!(owners.requested && !owners.foreign);
            assert_eq!(reply, original);
        }
        let mut owned = json!({"job_id":"B","jobs":jobs,"asset_id":"asset_render_B"});
        scope_polled_jobs(&mut owned, "B");
        assert_eq!(owned, json!({"job_id":"B","jobs":[{"id":"B"}],"asset_id":"asset_render_B"}));
    }

    #[test]
    fn wave20_anonymous_job_lifecycle_beats_nested_metadata() {
        for status in ["failed", "running"] {
            let child = json!({"status":status,"asset_id":"asset_bad_B","data":{"status":"ready"}});
            for reply in [
                json!({"job_id":"B","status":"success","job":child}),
                json!({"job_id":"B","status":"success","job":{"result":child}}),
                json!({"status":"success","jobs":[{"id":"B","job":child}]}),
                json!({"job_id":"B","status":"success","job":{"status":status,
                    "asset_id":"asset_bad_B","data":{"status":"completed"}}}),
            ] {
                let mut job = RemoteJob::default();
                job.inspect(&reply, false);
                if status == "failed" {
                    assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")], "{reply}");
                } else {
                    assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")], "{reply}");
                }
                assert!(job.completed_ids.is_empty());
                assert!(find_asset_id_in_json(&reply, AssetContext::Generation).is_none());
            }
        }
    }

    #[test]
    fn wave20_nested_jobs_inherit_pending_but_never_aggregate_success() {
        for status in ["success", "running"] {
            for single in [false, true] {
                let mut jobs = json!([{"id":"A","status":"completed","asset_id":"asset_render_A"},{"id":"B"}]);
                if single { jobs.as_array_mut().unwrap().remove(0); }
                for data in [json!({"jobs":jobs}), json!({"result":{"structuredContent":{"jobs":jobs}}})] {
                    let reply = json!({"status":status,"data":data});
                    let mut job = RemoteJob::default();
                    job.inspect(&reply, false);
                    assert!(!job.completed_ids.contains(&Some(Cow::Borrowed("B"))));
                    if status == "running" {
                        assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
                    } else {
                        assert_eq!(job.unsettled_jobs, [(Cow::Borrowed("B"), &json!({"id":"B"}))]);
                    }
                    if !single {
                        assert_eq!(job.completed_ids, [Some(Cow::Borrowed("A"))]);
                        let mut failures = Vec::new();
                        assert_eq!(job.submission_pending_ids(&HashSet::new(), &mut failures), ["B"]);
                        assert!(failures.is_empty());
                    }
                }
            }
        }
    }

    #[test]
    fn wave20_completed_text_job_distinguishes_empty_data_from_wait_ack() {
        let reply = json!({"status":"success","job":{"id":"B","status":"completed",
            "data":[],"output":"Generation complete"}});
        assert!(!empty_job_list(&reply, false, false));
        let mut job = RemoteJob::default();
        job.inspect(&reply, false);
        assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Generation complete"));
        for ack in [
            json!({"status":"success","data":[]}),
            json!({"id":"B","status":"success","data":[]}),
            json!({"status":"success","job":{"id":"B","result":{"jobs":[]}}}),
            json!({"job_id":"B","state":"completed","data":[],"results":[{"jobs":[]}]}),
        ] {
            assert!(empty_job_list(&ack, false, false));
            let mut job = RemoteJob::default();
            job.inspect(&ack, false);
            assert!(job.completed_ids.is_empty());
        }
        for done in [
            json!({"id":"B","status":"completed","data":[]}),
            json!({"id":"B","status":"success","data":[],"output":"Done"}),
        ] {
            let mut job = RemoteJob::default();
            job.inspect(&done, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        }
    }

    #[test]
    fn wave20_submitted_media_descends_only_through_identified_children() {
        let submitted = HashSet::from(["asset_source_123".to_owned()]);
        let collect = |value: Value| {
            let mut ids = Vec::new();
            let mut urls = Vec::new();
            collect_asset_ids_from_json(&value, &submitted, &mut ids);
            collect_urls_from_json(&value, false, &submitted, &mut |url, _| urls.push(url.to_owned()));
            (ids, urls)
        };
        for image in [json!({"url":"https://cdn.example/source.png"}),
                      json!({"id":"asset_source_123","url":"https://cdn.example/source.png"})] {
            let (ids, urls) = collect(json!({"asset_id":"asset_source_123","image":image}));
            assert!(ids.is_empty() && urls.is_empty());
        }
        let mut nested = json!({"asset_id":"asset_source_123","images":[{"id":"asset_source_123",
            "generated":[{"id":"asset_render_456"}]}]});
        assert_eq!(collect(nested.clone()).0, ["asset_render_456"]);
        nested["images"][0]["url"] = json!("https://cdn.example/source.png");
        nested["images"][0]["generated"][0]["url"] = json!("https://cdn.example/render.png");
        let (ids, urls) = collect(nested);
        assert_eq!(ids, ["asset_render_456"]);
        assert_eq!(urls, ["https://cdn.example/render.png"]);
    }

    #[test]
    fn wave19_poll_ownership_spans_split_json_and_native_content() {
        let image = json!({"type":"image","mimeType":"image/png","data":SAMPLE_PNG_B64});
        let native = json!([image, {"type":"resource","resource":{"blob":SAMPLE_PNG_B64}},
            {"type":"resource_link","uri":"https://cdn.example/source.png"}, {"type":"text","text":"prose"}]);
        let text = |value: Value| json!({"type":"text","text":value.to_string()});
        let foreign = json!({"id":"X","status":"completed"});
        let target = json!({"id":"B","status":"completed","asset_id":"asset_render_B"});
        let mut reply = json!({"content":[text(foreign.clone()), image]});
        scope_poll_reply(&mut reply, "B");
        assert_eq!(reply["content"], json!([]));
        let mut incomplete = json!({"content":[{"type":"text","text":"{\"job\":"}, text(foreign.clone()), image]});
        scope_poll_reply(&mut incomplete, "B");
        assert_eq!(incomplete["content"], json!([]));
        let mut split = json!({"content":[text(foreign.clone()), {"type":"text","text":"{\"job\":"},
            image, text(target.clone()), {"type":"text","text":"}"}]});
        scope_poll_reply(&mut split, "B");
        assert_eq!(split["content"], json!([text(json!({"job":target}))]));
        for structured in [true, false] {
            let mut reply = json!({"content":native});
            if structured {
                reply["structuredContent"] = json!({"data":{"jobs":[foreign]}});
            } else {
                reply["content"].as_array_mut().unwrap().extend([
                    json!({"type":"text","text":"{\"id\":\"X\",\"sta"}),
                    json!({"type":"text","text":"tus\":\"completed\"}"}),
                ]);
            }
            reply["content"].as_array_mut().unwrap().extend([
                text(json!({"asset_id":"asset_unowned"})),
                text(json!({"jobs":[foreign,target]})),
            ]);
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["content"], json!([text(json!({"jobs":[target]}))]));
        }
        for owner in [None, Some(target)] {
            let mut reply = json!({"content":native});
            if let Some(job) = owner { reply["structuredContent"] = job; }
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["content"], native);
        }
    }

    #[test]
    fn wave19_job_failure_and_empty_ack_survive_success_wrappers() {
        let failed = json!({"job_id":"B","status":"success","job":{"status":"failed",
            "error":"Generation failed","asset_id":"asset_bad_B"}});
        let mut job = RemoteJob::default();
        job.inspect(&failed, false);
        assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
        assert!(job.completed_payloads.is_empty());
        assert!(find_asset_id_in_json(&failed, AssetContext::Generation).is_none());
        let ack = json!({"status":"success","job":{"id":"B","result":{"jobs":[]}}});
        assert!(empty_job_list(&ack, false, false));
        let mut job = RemoteJob::default();
        job.inspect(&ack, false);
        assert!(job.completed_ids.is_empty());
        let terminal = json!({"job_id":"B","status":"success","result":{"jobs":[]},
            "job":{"id":"B","status":"completed"}});
        let mut job = RemoteJob::default();
        job.inspect(&terminal, false);
        assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        assert_eq!(job.completed_payloads, [&terminal["job"]]);
    }

    #[test]
    fn wave19_submitted_media_requires_independent_identity() {
        let submitted = HashSet::from(["asset_source_123".to_owned()]);
        let check = |value: Value| {
            let mut ids = Vec::new();
            let mut urls = Vec::new();
            collect_asset_ids_from_json(&value, &submitted, &mut ids);
            collect_urls_from_json(&value, false, &submitted, &mut |url, _| urls.push(url.to_owned()));
            assert_eq!(ids, ["asset_render_456"]);
            assert_eq!(urls, ["https://cdn.example/render.png"]);
        };
        let source = json!({"url":"https://cdn.example/source.png"});
        let render = json!({"id":"asset_render_456","url":"https://cdn.example/render.png"});
        check(json!({"images":[{"id":"asset_source_123","image":source},render]}));
        for key in ["image","images","asset","assets"] {
            check(json!({"asset_id":"asset_source_123",(key):[source,render,"asset_source_123"]}));
        }
        check(json!({"id":"asset_source_123","assets":["asset_render_456"],
            "output":{"url":"https://cdn.example/render.png"}}));
    }

    fn run_stdio_jobs(mode: &str, timeout: Duration, expected: &str) -> Result<McpToolOutput, String> {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("stdio-jobs"));
        fs::create_dir_all(&dir).unwrap();
        let log = dir.join("calls");
        let mock = r#"import json, sys, time
mode, log, png = sys.argv[1:]
def text(value): return {'type':'text','text':json.dumps(value)}
def record(msg):
    with open(log, 'a', newline='') as f: print(msg, file=f)
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name, args = req['params']['name'], req['params']['arguments']
        if name == 'generate':
            payload = {'jobs':[{'id':'A','status':'completed','asset_id':'asset_render_A'}, {'id':'B'}]}
            if mode == 'timeout': payload['jobs'][1]['status'] = 'running'
            if mode in ('foreign', 'mixed', 'nested-mixed', 'mixed-results', 'ack', 'text', 'inherited-text', 'native-slow', 'mixed-partial-results', 'dl-native-slow'):
                payload = {'id':'B','status':'running'}
            if mode == 'single-failed-result':
                payload = {'status':'failed','results':[{'job_id':'B','asset_id':'asset_bad_B'}]}
            if mode in ('success', 'running'): payload = {'status':mode,'data':payload}
            if mode == 'results-siblings':
                payload = {'status':'success','results':[
                    {'job_id':'A','status':'completed','asset_id':'asset_render_A'}, {'job_id':'B'}]}
            if mode == 'slow-dl-first':
                payload = {'jobs':[
                    {'id':'A','status':'completed','asset_id':'asset_slow_A'},
                    {'id':'B','status':'completed','image_url':'data:image/png;base64,' + png},
                    {'id':'C','status':'running'}]}
            if mode in ('slow', 'slow-only'):
                payload['jobs'][0]['image_url'] = 'data:image/png;base64,' + png
                payload['jobs'][1].update(status='completed', image_url='https://example.invalid/slow.png')
                payload['jobs'].append({'id':'C','status':'running'})
                if mode == 'slow-only': del payload['jobs'][0]
            if mode in ('failed', 'failed-metadata'):
                payload = {'job_id':'B','status':'success','job':{'status':'failed',
                    'error':'Generation failed','asset_id':'asset_bad_B'}}
                if mode == 'failed-metadata':
                    del payload['job']['error']
                    payload['job']['data'] = {'status':'ready'}
            if mode == 'echo':
                payload = {'asset_id':'asset_unowned','jobs':[{'id':'A','asset_id':'asset_render_A'},
                    {'id':'B','asset_id':'asset_source_123'},{'id':'B'}]}
            result = {'structuredContent':payload}
        elif name == 'jobs_wait':
            record('wait ' + args['job_ids'][0])
            if mode == 'timeout': time.sleep(6)
            if mode == 'foreign':
                result = {'content':[text({'id':'X','status':'completed'}),
                    {'type':'image','mimeType':'image/png','data':png}]}
            elif mode in ('mixed', 'nested-mixed', 'mixed-results', 'mixed-partial-results'):
                payload = {'jobs':[{'id':'X','status':'completed','asset_id':'asset_foreign_X'}, {'id':'B'}]}
                if mode == 'nested-mixed': payload = {'status':'success','data':payload}
                if mode == 'mixed-partial-results':
                    payload['results'] = [{'asset_id':'asset_foreign_X'}, {'job_id':'B'}]
                else:
                    key = 'results' if mode == 'mixed-results' else 'assets'
                    payload[key] = [{'asset_id':'asset_foreign_X'} if mode == 'mixed-results' else {'id':'asset_foreign_X'}]
                result = {'content':[text(payload)]}
            elif mode == 'dl-native-slow':
                result = {'structuredContent':{'id':'B','status':'completed','asset_id':'asset_dl_slow'}}
            elif mode == 'text':
                result = {'content':[text({'status':'success','job':{'id':'B','status':'completed',
                    'data':[],'output':'Generation complete'}})]}
            elif mode == 'inherited-text':
                result = {'content':[text({'job_id':'B','status':'success','job':{'status':'completed',
                    'data':[],'output':'Generation complete'}})]}
            elif mode == 'native-slow':
                result = {'content':[
                    {'type':'image','mimeType':'image/png','data':png},
                    {'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/slow.png'}]}
            else:
                result = {'structuredContent':{'status':'success','job':{'id':'B','result':{'jobs':[]}}}}
        elif name == 'job_get':
            record('get ' + args['job_id'])
            result = {'structuredContent':{'id':'B','status':'completed','asset_id':'asset_render_B'}}
        elif name == 'asset_download':
            record(args['asset_id'])
            if mode == 'slow-dl-first' and args['asset_id'] == 'asset_slow_A': time.sleep(6)
            if mode == 'dl-native-slow':
                result = {'content':[
                    {'type':'image','mimeType':'image/png','data':png},
                    {'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/slow.png'}]}
            else:
                result = {'content':[{'type':'image','mimeType':'image/png','data':png}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,mode,log,SAMPLE_PNG_B64],
            "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
        let result = invoke_with_poll_timeout(&server, "generate", json!({"input":"asset_source_123"}),
            &dir, &AtomicBool::new(false), |_| {}, timeout);
        assert_eq!(fs::read_to_string(log).unwrap_or_default(), expected, "{mode}");
        if let Ok(output) = &result {
            for asset in &output.assets {
                assert_eq!(fs::read(&asset.path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
            }
        }
        fs::remove_dir_all(dir).unwrap();
        result
    }

    #[test]
    fn wave30_empty_results_do_not_depend_on_foreign_metadata() {
        for metadata in [json!({}), json!({"job_id":"X"})] {
            let mut poll = json!({"state":"running","results":[],"data":{"job_id":"B","metadata":metadata}});
            let owners = scope_polled_jobs(&mut poll, "B");
            assert!(owners.requested && !owners.foreign);
            assert!(poll.get("results").is_none());
            assert_eq!(poll["state"], "running");
            assert_eq!(poll["data"]["job_id"], "B");
        }
        let mut ack = json!({"status":"success","data":{"job_id":"B"},"jobs":[]});
        scope_polled_jobs(&mut ack, "B");
        assert!(empty_job_list(&ack, false, false));
    }

    #[test]
    fn wave30_mixed_submit_and_polled_text_only_publish_surviving_outputs() {
        let mock = r#"import json, sys
replies = json.loads(sys.argv[1])
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        p = req['params']
        result = replies[p['arguments'].get('job_id', p['name'])]
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let run = |replies: Value| {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-publish"));
            fs::create_dir_all(&dir).unwrap();
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,replies.to_string()],"cachedTools":[{"name":"job_get"}]})).unwrap();
            let result = invoke_with_poll_timeout(&server, "generate", json!({"input":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5));
            fs::remove_dir_all(&dir).unwrap();
            result.unwrap()
        };
        let submit = json!({"content":[{"type":"text","text":json!({"jobs":[
            {"id":"A","status":"completed","output_text":"Caption A","asset_id":"asset_final_A"},
            {"id":"B","status":"running","asset_id":"asset_final_B_preview"}
        ]}).to_string()}]});
        let mut replies = json!({"generate":submit,
            "B":{"structuredContent":{"job_id":"B","status":"completed","asset_id":"asset_final_B"}}});
        assert_eq!(run(replies.clone()).text_output, "Caption A\nasset_final_A\nasset_final_B");
        replies["B"]["content"] = json!([{"type":"text","text":"Caption B"}]);
        assert_eq!(run(replies).text_output, "Caption A\nCaption B\nasset_final_A\nasset_final_B");

        // A statusless result still settles B when a provider shares an ID
        // between jobs. Deduplication must not cause an extra poll or timeout.
        let out = run(json!({"generate":submit, "B":{
            "structuredContent":{"job_id":"B","asset_id":"asset_final_A"},
            "content":[{"type":"text","text":"Caption B"}]
        }}));
        assert!(out.warnings.is_empty(), "{:?}", out.warnings);
        assert_eq!(out.text_output, "Caption A\nCaption B\nasset_final_A");

        // Exercise a failed primary download alongside an unresolved ID. The
        // thumbnail is secondary and must not be fetched, even as a fallback.
        NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
            assert_eq!(url, "https://example.invalid/primary.png");
            Err("thumbnail unavailable".into())
        }));
        let out = run(json!({"generate":{"structuredContent":{
            "job_id":"B","status":"completed","asset_id":"asset_final_B",
            "image_url":"https://example.invalid/primary.png",
            "thumbnail_url":"https://example.invalid/thumb.png"
        }}}));
        assert_eq!(out.text_output, "asset_final_B");
        assert!(!out.image_expected);
        assert!(out.warnings.iter().any(|w| w.contains("thumbnail unavailable")));
        assert_eq!(out.download_attempts, 1);

        let out = run(json!({"generate":{"structuredContent":{"asset_id":"asset_input_123","data":[
            {"job_id":"A","status":"completed","output_text":"Caption A"},
            {"job_id":"B","status":"completed","output_text":"Caption B"},
            {"job_id":"C","status":"failed","output_text":"Failed"}
        ]}}}));
        assert_eq!(out.text_output, "Caption A\nCaption B");
        assert!(out.warnings.iter().any(|w| w.contains("job C")));

        let out = run(json!({"generate":{"content":[
            {"type":"text","text":"{\"job_id\":\"B\",\"status\":\"completed\",\"output_text\":\"Final\",\"asset_ids\":[\"asset_fi"},
            {"type":"text","text":"nal_B\"]}"}
        ]}}));
        let parsed: Value = serde_json::from_str(&out.text_output).unwrap();
        assert_eq!(parsed["output_text"], "Final");
        assert_eq!(parsed["asset_ids"], json!(["asset_final_B"]));

        let out = run(json!({"generate":{"structuredContent":{"jobs":[
            {"id":"A","status":"completed","image_url":format!("data:image/png;base64,{SAMPLE_PNG_B64}")},
            {"id":"B","status":"running"}
        ]}}, "B":{"content":[{"type":"text","text":json!({
            "job_id":"B","status":"failed","asset_id":"asset_wrong_B"
        }).to_string()}]}}));
        assert_eq!(out.assets.len(), 1);
        assert!(out.text_output.is_empty());
        assert!(out.warnings.iter().any(|w| w.contains("job B")));
    }

    #[test]
    fn wave30_scalar_asset_ids_agree_with_statusless_promotion_and_ordered_extraction() {
        let submitted = HashSet::from(["asset_input_123".to_owned()]);
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio","command":"python3"})).unwrap();
        let mut ids: Vec<_> = (0..5001).map(|n| format!("asset_{n:05}")).collect();
        let mut repeated = ids.clone();
        repeated.extend(ids.iter().cloned());
        let reply = json!({"jobs":[
            {"id":"A","output":"asset_final_A","image":"asset_input_123"},
            {"id":"B","result":"asset_final_B","outputs":[{"type":"job","id":"asset_task_B"}]},
            {"id":"C","asset_ids":repeated},
            {"id":"D","status":"running","asset_id":"asset_preview_D"}
        ]});
        let mut job = RemoteJob::default();
        job.inspect(&reply, false);
        assert_eq!(job.submission_pending_ids(&submitted, &mut Vec::new()), ["D"]);
        let mut found = Vec::new();
        let mut slots = Vec::new();
        let mut seen = HashSet::new();
        for value in job.completed_payloads {
            collect_asset_ids_from_json(value, &submitted, &mut found);
            collect_json_slots(value, Path::new("."), &server, &mut SeenUrls::new(), &mut seen, true, &submitted,
                &mut McpToolOutput::default(), &mut slots, &mut 0, &mut 0, 8);
        }
        ids.splice(..0, ["asset_final_A".to_owned(), "asset_final_B".to_owned()]);
        assert_eq!(found, ids);
        assert_eq!(slots.len(), ids.len());
        for (slot, id) in slots.iter().zip(ids) {
            assert!(matches!(slot, OrderedSlot::AssetId(s) if *s == id));
        }
    }

    #[test]
    fn wave30_job_types_and_metadata_do_not_exchange_lifecycles() {
        let mut poll = json!({"structuredContent":{
            "kind":"task","id":"asset_task_X","status":"archived","asset_id":"asset_wrong_X"
        }});
        scope_poll_reply(&mut poll, "B");
        assert!(poll["structuredContent"].is_null());
        for data in [
            json!({"type":"model","id":"sdxl","status":"failed"}),
            json!({"type":"model","id":"sdxl","status":"completed","text":"Model loaded"}),
            json!({"status":"success","text":"Acknowledged"}),
        ] {
            let reply = json!({"job_id":"B","state":"completed","output_text":"Final","data":data});
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))], "{reply}");
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Final"));
        }
    }

    #[test]
    fn wave30_nested_lifecycle_keeps_explicit_completion() {
        for reply in [
            json!({"job_id":"B","status":"finished","data":[]}),
            json!({"job_id":"B","status":"ok","result":{"state":"completed","output_text":"Final"}}),
            json!({"job_id":"B","status":"completed","output_text":"Final","data":{"job_id":"B","status":"ok"}}),
            json!({"job_id":"B","state":"ok","jobs":[{"id":"B","status":"completed","output_text":"Final"}],
                   "result":{"status":"success"}}),
            json!({"job_id":"B","state":"completed","output_text":"Final","jobs":[{"id":"B","text":"Queued"}]}),
            json!({"job_id":"B","state":"completed","output_text":"Final","result":{"job_id":"B","status":"done"}}),
        ] {
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))], "{reply}");
            if reply.get("data") != Some(&json!([])) {
                assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Final"), "{reply}");
            }
        }
        for aggregate in [
            json!({"status":"completed","jobs":[{"id":"B","status":"ok"}]}),
            json!({"job_id":"B","status":"success","jobs":[{"id":"B"}]}),
        ] {
            let mut job = RemoteJob::default();
            job.inspect(&aggregate, false);
            assert!(job.completed_ids.is_empty());
        }
        let mixed = json!({"jobs":[
            {"id":"A","status":"running"},
            {"id":"B","status":"archived","asset_id":"asset_preview_B"}
        ]});
        let mut job = RemoteJob::default();
        job.inspect(&mixed, false);
        assert_eq!(job.submission_pending_ids(&HashSet::new(), &mut Vec::new()), ["A", "B"]);
        assert!(job.completed_payloads.is_empty());
    }

    #[test]
    fn wave30_caption_selection_is_owner_specific_and_visits_each_child_once() {
        let mut reply = json!({"id":"B","job":{"id":"B","text":"Queued"},
            "jobs":[{"id":"B","status":"done","output_text":"Final"}],"result":{"status":"success"}});
        let mut job = RemoteJob::default();
        job.inspect(&reply, true);
        assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Final"));
        reply["output_text"] = json!("Parent");
        reply["jobs"] = json!([{"id":"B","text":"Preview"}]);
        assert_eq!(completed_job_text(&reply), Some("Parent"));
        let mut leaf = json!({"id":"B","status":"done"});
        for _ in 0..32 {
            leaf = json!({"id":"B","status":"done","jobs":[leaf]});
        }
        assert_eq!(completed_job_text(&leaf), None);
    }

    #[test]
    fn wave30_fragment_ownership_and_incomplete_json_are_not_prose() {
        let mut poll = json!({"content":[
            {"type":"text","text":"{\"job_id\":\"B"},
            {"type":"text","job_id":"X","text":"[1]"},
            {"type":"text","text":"\",\"status\":\"completed\",\"asset_id\":\"asset_wrong_X\"}"}
        ]});
        scope_poll_reply(&mut poll, "B");
        assert_eq!(poll["content"], json!([]));

        for broken in ["{", r#"{"job_id":"X","image_url":"https://example.invalid/x.png",}"#] {
            let mut poll = json!({"state":"running","content":[
                {"type":"text","text":json!({"job_id":"B","asset_id":"asset_preview_B"}).to_string()},
                {"type":"text","text":broken},
                {"type":"image","data":SAMPLE_PNG_B64}
            ]});
            scope_poll_reply(&mut poll, "B");
            assert_eq!(poll["state"], "running");
            assert_eq!(poll["content"].as_array().unwrap().len(), 1);
            assert!(!poll.to_string().contains("x.png"));
        }

        for end in ["", "]"] {
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"X\",\"image_url\":"},
                {"type":"text","text":"\"https://example.invalid/foreign.png\""},
                {"type":"text","text":end}
            ]});
            let server: McpServerConfig = serde_json::from_value(json!({
                "id":"s","name":"Studio","transport":"stdio","command":"python3"
            })).unwrap();
            let mut slots = Vec::new();
            collect_ordered_slots(&reply, &[], Path::new("."), &server, &HashSet::new(),
                &mut SeenUrls::new(), &mut HashSet::new(), true, &mut McpToolOutput::default(),
                &mut slots, &mut 0, 8);
            assert!(slots.is_empty(), "{reply}");
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["content"], json!([]));
        }
    }

    #[test]
    fn wave30_mixed_text_ownership_strips_only_aggregate_lifecycle() {
        for mixed in [
            json!({"jobs":[{"id":"B","status":"completed"},{"id":"X"}]}),
            json!({"errors":[{"job_id":"B"},{"job_id":"X"}],"result":{"job_id":"B","state":"done"}}),
        ] {
            let mut poll = json!({"status":"failed","content":[{"type":"text","text":mixed.to_string()}]});
            scope_poll_reply(&mut poll, "B");
            assert!(poll.get("status").is_none(), "{poll}");
            let mut job = RemoteJob::default();
            let payloads = extract_json_payloads(&poll);
            job.inspect(&poll, false);
            for value in &payloads { job.inspect(value, false); }
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
            assert!(job.failed_jobs.is_empty());
        }
        let mut poll = json!({"status":"running","content":[{"type":"text",
            "text":json!({"job_id":"B","related":{"job_id":"X"}}).to_string()}]});
        scope_poll_reply(&mut poll, "B");
        assert_eq!(poll["status"], "running");
        poll["content"].as_array_mut().unwrap().push(json!({"type":"image","job_id":"X"}));
        poll["structuredContent"] = json!({"job_id":"B","related":{"job_id":"Y"}});
        scope_poll_reply(&mut poll, "B");
        assert!(poll.get("status").is_none(), "{poll}");
    }

    #[test]
    fn wave30_wave29_audit_regressions_typed_jobs_string_syntax_uncontained_errors_and_linear_ids() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([40, 210, 140, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let full_bytes = fullres_png();
        let full_b64 = base64_encode(&full_bytes);
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M29-01: typed jobs with unfamiliar statuses and untyped non-readiness statuses are scoped out
        for foreign_payload in [
            json!({"type":"job","id":"X","status":"finished","asset_id":"asset_wrong_X"}),
            json!({"type":"job","id":"X","status":"archived","asset_id":"asset_wrong_X"}),
            json!({"id":"X","status":"halted","asset_id":"asset_wrong_X"}),
        ] {
            let mut reply = json!({"structuredContent": foreign_payload});
            scope_poll_reply(&mut reply, "B");
            assert!(reply["structuredContent"].is_null(), "{reply}");
        }
        // Non-job readiness metadata (model/image ready) remains non-foreign
        assert_eq!(job_owner(&json!({"id":"sdxl","status":"ready"}), false), None);
        assert_eq!(job_owner(&json!({"id":"img_1","status":"ready","url":"https://cdn.example/a.png"}), false), None);

        // M29-02: valid mid-string JSON fragments `[1]` and `{}` stay in the string and never rewrite `B[1]` into `B`
        for mid in ["[1]", "{}"] {
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"B"},
                {"type":"text","text":mid},
                {"type":"text","text":"\",\"status\":\"completed\",\"asset_id\":\"asset_wrong_X\"}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            assert!(reply["content"].as_array().unwrap().is_empty(), "mid={mid} reply={reply}");
        }

        // M29-03: interleaved quoted scalar `"ok"` inside an open string is isolated so foreign job X's PNG is dropped
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m03"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
png_b64, full_b64 = sys.argv[1], sys.argv[2]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'jobs_wait':
            result = {'content':[
                {'type':'text','text':'{"job_id":"X","status":"comp'},
                {'type':'text','text':'"ok"'},
                {'type':'text','text':'leted","image_url":"data:image/png;base64,' + png_b64 + '"}'},
            ]}
        elif name == 'job_get':
            result = {'structuredContent':{'job_id':'B','status':'completed','asset_id':'asset_final_B'}}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_final_B'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full_b64}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64,full_b64],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M29-04: singular-job `metadata: {job_id: A}` prunes metadata without stripping `status: "running"`
        {
            let mut reply = json!({
                "structuredContent": {
                    "status": "running",
                    "metadata": {"job_id": "A", "role": "input"},
                    "job": {"id": "B", "asset_id": "asset_preview_B"}
                }
            });
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["structuredContent"]["status"], "running");
            assert!(reply["structuredContent"].get("metadata").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());
        }

        // M29-05: mixed `errors: [B, X]` next to `result: {job_id: B, status: completed}` strips aggregate `failed`
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m05"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'status':'failed',
                'errors':[{'job_id':'B','warning':'slow'},{'job_id':'X','status':'failed'}],
                'result':{'job_id':'B','status':'completed','asset_id':'asset_final_B'},
            }}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_final_B'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M29-06: unknown `status: "ok"` never masks explicit `state: "completed"`
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m06"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'structuredContent':{'job_id':'B','status':'ok','state':'completed','output_text':'Caption'}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.text_output, "Caption");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M29-07: prefix collision `asset_final_B_preview` in stale running submit never hides final `asset_final_B`
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m07"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({
                'job_id':'B','status':'running','asset_id':'asset_final_B_preview'
            })}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'job_id':'B','status':'completed','asset_ids':['asset_final_B']
            }}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[{"name":"job_get"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(out.assets.is_empty());
            assert_eq!(out.text_output, "asset_final_B");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M29-08: structured `asset_ids` without `asset_download` preserves legitimate `content` caption too
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m08"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {
            'structuredContent':{'job_id':'B','status':'completed','asset_ids':['asset_final_B']},
            'content':[{'type':'text','text':'A blue car'}],
        }
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(out.assets.is_empty());
            assert_eq!(out.text_output, "A blue car\nasset_final_B");
            fs::remove_dir_all(&dir).unwrap();
        }

        // L29-01: `completed_job_text` preserves `job_object` context for bare `id` inside `job`
        {
            let reply = json!({
                "job": {
                    "id": "B",
                    "jobs": [{"id": "B", "status": "completed", "output_text": "Caption"}],
                    "result": {"status": "success"}
                }
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Caption"));
        }

        // L29-02: `completed_job_text` prefers explicitly completed items & parent scalar over non-completed `jobs[]`
        {
            let reply = json!({
                "job_id": "B",
                "status": "completed",
                "output_text": "Final",
                "jobs": [
                    {"id": "B", "text": "Queued"},
                    {"id": "B", "status": "completed", "output_text": "Final"}
                ]
            });
            assert_eq!(completed_job_text(&reply), Some("Final"));
            let parent_wins = json!({
                "job_id": "B",
                "status": "completed",
                "output_text": "Final",
                "jobs": [{"id": "B", "text": "Queued"}]
            });
            assert_eq!(completed_job_text(&parent_wins), Some("Final"));
        }

        // L29-03: successful text-JSON reply with 5,001 distinct asset_ids completes in linear time without duplication
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-l03"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        ids = [f'asset_{i:05d}' for i in range(5001)]
        payload = {'job_id':'B','status':'completed','asset_ids':ids}
        result = {'content':[{'type':'text','text':json.dumps(payload)}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let started = Instant::now();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(started.elapsed() < Duration::from_secs(3), "linear scan took {:?}", started.elapsed());
            let parsed: Value = serde_json::from_str(&out.text_output).expect("text_output must stay clean JSON without duplicate appends");
            assert_eq!(parsed["asset_ids"].as_array().unwrap().len(), 5001);
            fs::remove_dir_all(&dir).unwrap();
        }

        // Section 5 M27-03 mixed-job branch: submitted caption+image block alongside failed sibling C
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave30-m27-03-mixed"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'content':[
            {
                'type':'text',
                'asset_id':'asset_input_123',
                'text':json.dumps({
                    'job_id':'B','status':'completed','output_text':'Caption B',
                    'image_url':'https://example.invalid/source.png',
                }),
            },
            {
                'type':'text',
                'text':json.dumps({'job_id':'C','status':'failed','error':'boom'}),
            },
        ]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "source.png inside submitted mixed block must not download");
            assert_eq!(out.text_output, "Caption B");
            assert!(out.warnings.iter().any(|w| w.contains("job C")));
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn wave29_wave28_audit_regressions_metadata_interleave_split_input_singular_job_and_structured_ids() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([180, 70, 255, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let full_bytes = fullres_png();
        let full_b64 = base64_encode(&full_bytes);
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M28-01: ordinary provider metadata (`model: {id: "sdxl", status: "ready"}`) never strips running status
        {
            let mut reply = json!({
                "structuredContent": {
                    "status": "running",
                    "model": {"id": "sdxl", "status": "ready"},
                    "data": {"job_id": "B", "asset_id": "asset_preview_B"}
                }
            });
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["structuredContent"]["status"], "running");
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());
        }

        // M28-02: complete foreign JSON object interleaved inside an open string is isolated and dropped
        {
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"B\",\"status\":\"run"},
                {"type":"text","text":"{\"job_id\":\"X\",\"status\":\"completed\",\"asset_id\":\"asset_wrong_X\"}"},
                {"type":"text","text":"ning\"}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            let blocks = reply["content"].as_array().unwrap();
            assert_eq!(blocks.len(), 1);
            let parsed: Value = serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed, json!({"job_id":"B","status":"running"}));
        }

        // M28-03: split chained-input reference keeps BOTH status:completed AND final output asset
        {
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"status\":\"completed\",\"input\":"},
                {"type":"text","text":"{\"job_id\":\"A\"}"},
                {"type":"text","text":",\"data\":{\"job_id\":\"B\"},\"output\":{\"asset_id\":\"asset_final_B\"}}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            let blocks = reply["content"].as_array().unwrap();
            assert_eq!(blocks.len(), 1);
            let parsed: Value = serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed["status"], "completed");
            assert_eq!(parsed["output"]["asset_id"], "asset_final_B");
            let mut job = RemoteJob::default();
            job.inspect(&parsed, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        }

        // M28-04: foreign `errors: [{job_id: X}]` strips aggregate failure even next to singular `job: {id: B}`
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave29-m04"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'status':'failed',
                'errors':[{'job_id':'X','status':'failed'}],
                'job':{'id':'B','status':'completed','asset_id':'asset_final_B'},
            }}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_final_B'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M28-05: successful structured-only asset_ids surface in text_output when no asset_download tool exists
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave29-m05"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'structuredContent':{
            'job_id':'B','status':'completed','asset_ids':['asset_final_B']
        }}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(out.assets.is_empty());
            assert_eq!(out.text_output, "asset_final_B");
            // Also verify polled structured-only asset_ids replace stale text submission JSON
            let mock_polled = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'job_id':'B','status':'completed','asset_ids':['asset_final_B']
            }}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server_polled = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock_polled],"cachedTools":[{"name":"job_get"}]})).unwrap();
            let out_polled = invoke_with_poll_timeout(&server_polled, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(out_polled.assets.is_empty());
            assert_eq!(out_polled.text_output, "asset_final_B");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M28-04b: mixed `errors: [B, X]` sibling alongside singular `job: {id: B}` also strips aggregate failure
        {
            let mut reply = json!({
                "structuredContent": {
                    "status": "failed",
                    "errors": [
                        {"job_id": "B", "warning": "slow"},
                        {"job_id": "X", "status": "failed"}
                    ],
                    "job": {"id": "B", "status": "completed", "asset_id": "asset_final_B"}
                }
            });
            scope_poll_reply(&mut reply, "B");
            assert!(reply["structuredContent"].get("status").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.failed_jobs.is_empty());
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
        }

        // L28-01: whitespace-only block between quoted property key and `:` still reconstructs split JSON
        // (tested on BOTH submission and poll paths!)
        {
            let blocks = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"B\","},
                {"type":"text","text":"\"status\""},
                {"type":"text","text":"   "},
                {"type":"text","text":":\"running\",\"image_url\":\"https://example.invalid/preview.png\"}"}
            ]});
            let payloads = extract_json_payloads(&blocks);
            assert_eq!(payloads.len(), 1);
            assert_eq!(payloads[0]["status"], "running");

            let mut polled = blocks.clone();
            scope_poll_reply(&mut polled, "B");
            let pblocks = polled["content"].as_array().unwrap();
            assert_eq!(pblocks.len(), 1);
            let parsed: Value = serde_json::from_str(pblocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed["status"], "running");
        }

        // L28-02 & L27-01 completion: same-owner `jobs[]` completion preserves both completed status AND caption
        {
            let reply = json!({
                "job_id":"B",
                "jobs":[{"id":"B","status":"completed","output_text":"Caption"}],
                "result":{"status":"success"}
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Caption"));
        }

        // L28-03 & M27-03 (with image candidate): mirrored submitted caption is deduplicated and source image stays blocked
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave29-l03"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {
            'structuredContent': {'job_id':'B','status':'completed','output_text':'A blue car'},
            'content': [{
                'type':'text',
                'asset_id':'asset_input_123',
                'text':json.dumps({
                    'job_id':'B','status':'completed','output_text':'A blue car',
                    'image_url':'https://example.invalid/source.png',
                }),
            }],
        }
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "source.png inside submitted block must not download");
            assert_eq!(out.text_output, "A blue car");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M27-05 on fragmented poll path: mid-string `":"` reconstructs running B during polling
        {
            let mut polled = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"B\",\"status"},
                {"type":"text","text":"\":\""},
                {"type":"text","text":"running\",\"image_url\":\"https://example.invalid/preview.png\"}"}
            ]});
            scope_poll_reply(&mut polled, "B");
            let pblocks = polled["content"].as_array().unwrap();
            assert_eq!(pblocks.len(), 1);
            let parsed: Value = serde_json::from_str(pblocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed["status"], "running");
        }

        // L28-04: direct Phase 1 per-reply dedup assertion on collect_json_slots (independent of Phase 2)
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave29-l04"));
            fs::create_dir_all(&dir).unwrap();
            let srv: McpServerConfig = serde_json::from_value(json!({
                "id":"s","name":"Studio","url":"https://studio.example/mcp"
            })).unwrap();
            let val = json!({"asset_ids":["asset_00002","asset_00000","asset_00002","asset_00001"]});
            let mut seen_urls = SeenUrls::new();
            let mut seen_ids = HashSet::new();
            let mut out = McpToolOutput::default();
            let mut slots = Vec::new();
            let mut next_idx = 0usize;
            let mut local_saved = 0usize;
            collect_json_slots(&val, &dir, &srv, &mut seen_urls, &mut seen_ids, true,
                &HashSet::new(), &mut out, &mut slots, &mut next_idx, &mut local_saved, 8);
            let extracted: Vec<String> = slots.into_iter().filter_map(|s| match s {
                OrderedSlot::AssetId(id) => Some(id),
                _ => None,
            }).collect();
            assert_eq!(extracted, ["asset_00002", "asset_00000", "asset_00001"]);
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn wave28_wave27_audit_regressions_chained_input_errors_captions_status_state_and_midstring() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([255, 160, 20, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let full_bytes = fullres_png();
        let full_b64 = base64_encode(&full_bytes);
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M27-01: chained-workflow completion with `input: {job_id: A}` keeps both status AND final `output` asset
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave28-m01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'status':'completed',
                'input':{'job_id':'A'},
                'data':{'job_id':'B'},
                'output':{'asset_id':'asset_final_B'},
            }}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_final_B'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M27-02: foreign `errors: [{job_id: X, status: failed}]` strips aggregate failure so completed B succeeds
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave28-m02"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'structuredContent':{
                'status':'failed',
                'errors':[{'job_id':'X','status':'failed'}],
                'result':{'job_id':'B','status':'completed','asset_id':'asset_final_B'},
            }}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_final_B'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M27-03: submitted-marked text block keeps legitimate completed caption while blocking source image
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave28-m03"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {
            'structuredContent': {'job_id':'C','status':'failed'},
            'content': [{
                'type':'text',
                'asset_id':'asset_input_123',
                'text':json.dumps({'job_id':'B','status':'completed','output_text':'A blue car'}),
            }],
        }
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.text_output, "A blue car");
            assert!(out.assets.is_empty());
            assert!(out.warnings.iter().any(|w| w.contains("job C ended with status 'failed'")));
            fs::remove_dir_all(&dir).unwrap();
        }

        // M27-04: conflicting status:success + state:failed fails job and suppresses asset_stale_B
        {
            let reply = json!({
                "structuredContent":{
                    "job_id":"B",
                    "status":"success",
                    "state":"failed",
                    "asset_id":"asset_stale_B"
                }
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            assert!(job.completed_ids.is_empty());
            assert!(find_asset_id_in_json(&reply, AssetContext::Generation).is_none());
        }

        // M27-05 & L27-03: split JSON at mid-string `":"` AND interleaved quoted scalar `"ok"` both reconstruct cleanly
        for mode in ["midstring", "interleaved-scalar"] {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave28-m05"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
mode, full = sys.argv[1], sys.argv[2]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            if mode == 'midstring':
                content = [
                    {'type':'text','text':'{"job_id":"B","status'},
                    {'type':'text','text':'":"'},
                    {'type':'text','text':'running","image_url":"https://example.invalid/preview.png"}'},
                ]
            else:
                content = [
                    {'type':'text','text':'{"job_id":"B",'},
                    {'type':'text','text':'"ok"'},
                    {'type':'text','text':'"status":"running","image_url":"https://example.invalid/preview.png"}'},
                ]
            result = {'content':content}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,mode,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "mode={mode} must not download preview");
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // L27-01: explicit named same-owner failure inside `jobs[]` beats parent running
        {
            let reply = json!({
                "job_id":"B",
                "status":"running",
                "jobs":[{"id":"B","status":"failed"}],
                "result":{"status":"success"}
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            assert!(job.pending_jobs.is_empty());
        }

        // L27-02: owned `result` child caption is read by completed_job_text
        {
            let reply = json!({
                "job_id":"B",
                "data":{"status":"success"},
                "result":{"job_id":"B","status":"completed","output_text":"Caption"}
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Caption"));
        }
    }

    #[test]
    fn wave27_wave26_audit_regressions_quoted_key_collapse_metadata_and_mixed_submitted() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([90, 210, 40, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let full_bytes = fullres_png();
        let full_b64 = base64_encode(&full_bytes);
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M26-01: valid JSON split at a quoted property name keeps lifecycle protection
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave27-m01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[
                {'type':'text','text':'{"job_id":"B",'},
                {'type':'text','text':'"status"'},
                {'type':'text','text':':"running","image_url":"https://example.invalid/preview.png"}'},
            ]}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M26-02: same-owner collapse preserves explicit terminal completion AND explicit named failure
        {
            let completed_reply = json!({
                "structuredContent":{
                    "job_id":"B",
                    "job":{"id":"B","status":"completed","output_text":"Generation complete"},
                    "result":{"status":"success"}
                }
            });
            let mut job = RemoteJob::default();
            job.inspect(&completed_reply, false);
            assert_eq!(job.completed_ids, [Some(Cow::Borrowed("B"))]);
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Generation complete"));

            let explicit_fail = json!({
                "job_id":"B",
                "status":"running",
                "job":{"id":"B","status":"failed"},
                "data":{"status":"completed"}
            });
            let mut job2 = RemoteJob::default();
            job2.inspect(&explicit_fail, false);
            assert_eq!(job2.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            assert!(job2.pending_jobs.is_empty());
            assert!(job2.completed_ids.is_empty());
        }

        // M26-03: single same-owner list child yields to explicit failed or running parent
        for parent_status in ["failed", "running"] {
            let reply = json!({
                "structuredContent":{
                    "job_id":"B",
                    "status":parent_status,
                    "data":[
                        {"job_id":"B","status":"completed","asset_id":"asset_stale_B"}
                    ]
                }
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.completed_ids.is_empty(), "{reply}");
            assert!(job.completed_payloads.is_empty(), "{reply}");
            if parent_status == "failed" {
                assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            } else {
                assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            }
        }

        // M26-04: foreign reference inside `input` metadata keeps legitimate outer running lifecycle
        {
            let mut reply = json!({
                "structuredContent":{
                    "status":"running",
                    "input":{"job_id":"A"},
                    "data":{"job_id":"B","asset_id":"asset_preview_B"}
                }
            });
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["structuredContent"]["status"], "running");
            assert!(reply["structuredContent"].get("input").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());
        }

        // M26-05: mixed submission suppresses submitted-marked split AND single text blocks
        for split in [true, false] {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave27-m05"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
split = sys.argv[1] == '1'
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        if split:
            content = [
                {'type':'text','text':'{"job_id":"B","status":"completed",'},
                {'type':'text','asset_id':'asset_input_123',
                 'text':'"image_url":"https://example.invalid/source.png"}'},
            ]
        else:
            content = [
                {'type':'text','asset_id':'asset_input_123',
                 'text':json.dumps({'job_id':'B','status':'completed','image_url':'https://example.invalid/source.png'})},
            ]
        result = {'structuredContent':{'job_id':'C','status':'failed'}, 'content':content}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,if split {"1"} else {"0"}],"cachedTools":[]})).unwrap();
            let err = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
                .err()
                .expect("submitted text block must not convert failed sibling C into partial success");
            assert!(err.contains("job C ended with status 'failed'"), "{err}");
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            fs::remove_dir_all(&dir).unwrap();
        }

        // L26-01: submitted marker on closing fragment overrides non-submitted asset_id on opening fragment
        {
            let submitted = HashSet::from(["asset_input_123".to_owned()]);
            let mut reply = json!({"content":[
                {"type":"text","asset_id":"asset_other_123","text":"{\"job_id\":\"B\","},
                {"type":"text","asset_id":"asset_input_123",
                 "text":"\"image_url\":\"https://example.invalid/source.png\"}"}
            ]});
            scope_poll_reply_with_submitted(&mut reply, "B", &submitted);
            assert_eq!(reply["content"][0]["asset_id"], "asset_input_123");
            assert!(submitted_object(&reply["content"][0], &submitted));
        }

        // L26-02: preliminary middle-fragment foreign metadata does not strip outer running status once split closes
        {
            let mut reply = json!({"status":"running","content":[
                {"type":"text","text":"{\"job_id\":\"B\",\"metadata\":"},
                {"type":"text","text":"{\"job_id\":\"X\"}"},
                {"type":"text","text":",\"asset_id\":\"asset_preview_B\"}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["status"], "running");
            assert_eq!(reply["content"].as_array().unwrap().len(), 1);
            assert!(!reply["content"][0]["text"].as_str().unwrap().contains("\"X\""));
        }

        // L26-03: completed_job_text prefers owned child data caption over submitted wrapper acknowledgement
        {
            let submitted = HashSet::from(["asset_input_123".to_owned()]);
            let payload = json!({
                "structuredContent":{
                    "jobs":[
                        {
                            "asset_id":"asset_input_123",
                            "text":"Input received",
                            "data":{"job_id":"B","status":"completed","output_text":"Caption"}
                        },
                        {"id":"C","status":"failed"}
                    ]
                }
            });
            let mut job = RemoteJob::default();
            job.inspect_with_submitted(&payload, false, &submitted, false);
            assert_eq!(job.completed_payloads.len(), 1);
            assert_eq!(completed_job_text(job.completed_payloads[0]), Some("Caption"));
        }
    }

    #[test]
    fn wave26_wave25_audit_regressions_split_ownership_lifecycle_conflicts_and_linear_parsing() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([40, 140, 255, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let full_bytes = fullres_png();
        let full_b64 = base64_encode(&full_bytes);
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M-01: split reconstruction preserves submitted-input identity on the closing fragment
        {
            let submitted = HashSet::from(["asset_input_123".to_owned()]);
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"job_id\":\"B\","},
                {"type":"text","asset_id":"asset_input_123",
                 "text":"\"image_url\":\"https://example.invalid/source.png\"}"}
            ]});
            scope_poll_reply_with_submitted(&mut reply, "B", &submitted);
            assert_eq!(reply["content"].as_array().unwrap().len(), 1);
            assert_eq!(reply["content"][0]["asset_id"], "asset_input_123");

            // End-to-end stdio poll: source derivative on closing submitted fragment is never downloaded
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave26-m01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'jobs_wait':
            result = {'content':[
                {'type':'text','text':'{"job_id":"B",'},
                {'type':'text','asset_id':'asset_input_123',
                 'text':'"image_url":"https://example.invalid/source.png"}'},
            ]}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-02: anonymous `job` wrapping `jobs: [{"id":"B"}]` does NOT allow outer aggregate success to settle B
        {
            let reply = json!({"status":"success","job":{"jobs":[{"id":"B"}]}});
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.completed_ids.is_empty(), "{reply}");
            assert_eq!(job.unsettled_jobs, [(Cow::Borrowed("B"), &json!({"id":"B"}))]);
        }

        // M-03: cross-block pruning preserves outer lifecycle on a text-only single-job reply
        {
            let mut reply = json!({"status":"running","content":[
                {"type":"text","text":"{\"job_id\":\"B\",\"asset_id\":\"asset_preview_B\",\"metadata\":{\"job_id\":\"X\"}}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["status"], "running");
            let payloads = extract_json_payloads(&reply);
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            for v in &payloads { job.inspect(v, false); }
            assert!(job.pending(Some("B")).is_some());
            assert!(job.completed_ids.is_empty());

            // Contrast: multi-job content blocks dropping a foreign sibling STILL drop outer status
            let mut multi = json!({"status":"completed","content":[
                {"type":"text","text":"{\"job_id\":\"X\"}"},
                {"type":"text","text":"{\"job_id\":\"B\"}"}
            ]});
            scope_poll_reply(&mut multi, "B");
            assert!(multi.get("status").is_none());
        }

        // M-04: unrelated empty `results: []` does not defeat single-job lifecycle preservation
        {
            let mut reply = json!({"structuredContent":{
                "state":"running",
                "results":[],
                "data":{
                    "job_id":"B",
                    "asset_id":"asset_preview_B",
                    "metadata":{"job_id":"X"}
                }
            }});
            scope_poll_reply(&mut reply, "B");
            assert_eq!(reply["structuredContent"]["state"], "running");
            assert!(reply["structuredContent"].get("results").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());

            // Contrast: non-empty sibling `results` that dropped a foreign job DOES strip outer status
            let mut sibling_foreign = json!({"structuredContent":{
                "status":"completed",
                "results":[{"job_id":"X"}],
                "data":{"job_id":"B"}
            }});
            scope_poll_reply(&mut sibling_foreign, "B");
            assert!(sibling_foreign["structuredContent"].get("status").is_none());
        }

        // M-05: adopted anonymous preview failure in inner B.data[] yields to outer explicit running B
        {
            let reply = json!({
                "job_id":"B",
                "status":"running",
                "data":{
                    "job_id":"B",
                    "data":[{"status":"failed","asset_id":"asset_preview_bad"}]
                }
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.failed_jobs.is_empty());
            assert!(job.completed_ids.is_empty());

            // Contrast: explicit failure directly on inner B STILL beats outer running
            let explicit_fail = json!({
                "job_id":"B",
                "status":"running",
                "data":{"job_id":"B","status":"failed"}
            });
            let mut job2 = RemoteJob::default();
            job2.inspect(&explicit_fail, false);
            assert_eq!(job2.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
        }

        // M-06: explicit failed parent collapses multiple same-owner/anonymous completed children
        {
            let reply = json!({
                "job_id":"B",
                "status":"failed",
                "job":{"id":"B","status":"completed","asset_id":"asset_stale_B"},
                "data":{"status":"completed"}
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            assert!(job.completed_ids.is_empty());
            assert!(job.completed_payloads.is_empty());
        }

        // M-07: interleaved complete JSON ({}) inside a split object preserves split lifecycle protection
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave26-m07"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[
                {'type':'text','text':'{"job_id":"B","status":"running",'},
                {'type':'text','text':'{}'},
                {'type':'text','text':'"image_url":"https://example.invalid/preview.png"}'},
            ]}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-08: mixed-job extraction retains submitted-input parent on `data` child so source.png is suppressed
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave26-m08"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'structuredContent':{'jobs':[
            {'asset_id':'asset_input_123','data':{
                'job_id':'B','status':'completed',
                'image_url':'https://example.invalid/source.png',
            }},
            {'id':'C','status':'failed'},
        ]}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[]})).unwrap();
            let err = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
                .err()
                .expect("submitted derivative must not turn failed sibling into partial success");
            assert!(err.contains("job C ended with status 'failed'"), "{err}");
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-09: intermediate `null` fragment retains explicit block ownership across foreign sibling
        {
            let mut reply = json!({"content":[
                {"type":"text","text":"{\"asset_id\":\"asset_final_B\",\"meta\":"},
                {"type":"text","job_id":"B","text":"null"},
                {"type":"text","text":"}"},
                {"type":"text","text":"{\"job_id\":\"X\"}"}
            ]});
            scope_poll_reply(&mut reply, "B");
            let blocks = reply["content"].as_array().unwrap();
            assert_eq!(blocks.len(), 1);
            let parsed: Value = serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed, json!({"asset_id":"asset_final_B","meta":null}));
        }

        // M-10: conflicting representations of the same job (running + stale completed) reject stale output
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave26-m10"));
            fs::create_dir_all(&dir).unwrap();
            let dl_log = dir.join("downloads.log");
            let mock = r#"import json, sys
full, dl_log = sys.argv[1], sys.argv[2]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {
                'structuredContent': {'job_id':'B','status':'running'},
                'content': [
                    {'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_stale_B'})},
                ],
            }
        elif name == 'job_get':
            result = {'isError': True, 'content': [{'type':'text','text':'Job failed'}]}
        elif name == 'asset_download':
            with open(dl_log, 'a', newline='') as f: print(req['params']['arguments']['asset_id'], file=f)
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64,dl_log],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let err = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
                .err()
                .expect("conflicting running+completed job failing on poll must return Err");
            assert!(err.contains("Remote AI job query failed"), "{err}");
            assert!(!dl_log.exists(), "asset_download must never be invoked for stale conflicting B");
            fs::remove_dir_all(&dir).unwrap();
        }

        // L-01 & L-02: linear O(N) split parsing (5,000 fragments) and linear O(N) asset_id dedup (5,000 IDs + duplicates)
        {
            let mut frag_blocks = vec![json!({"type":"text","text":"{\"data\":["})];
            for _ in 0..5000 {
                frag_blocks.push(json!({"type":"text","text":"0,"}));
            }
            frag_blocks.push(json!({"type":"text","text":"0]}"}));
            let started = Instant::now();
            let payloads = extract_json_payloads(&json!({"content":frag_blocks}));
            assert!(started.elapsed() < Duration::from_secs(1), "split parser must stay linear");
            assert_eq!(payloads.len(), 1);
            assert_eq!(payloads[0]["data"].as_array().unwrap().len(), 5001);

            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave26-l02"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            ids = ['asset_00002', 'asset_00000', 'asset_00002', 'asset_00001'] + [f'asset_{i:05d}' for i in range(3, 5000)]
            result = {'structuredContent':{'jobs':[
                {'id':'A','status':'completed','asset_ids':ids},
                {'id':'B','status':'running'},
                {'id':'C','status':'failed'},
            ]}}
        elif name == 'job_get':
            # Repeat already-seen IDs across a second reply to exercise Phase 2 global dedup
            result = {'structuredContent':{'job_id':'B','status':'completed','asset_ids':['asset_00000','asset_00002','asset_05000']}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],"cachedTools":[{"name":"job_get"}]})).unwrap();
            let started = Instant::now();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(started.elapsed() < Duration::from_secs(2), "5,000 asset IDs dedup must stay linear");
            assert!(out.assets.is_empty());
            let retained: Vec<&str> = out.text_output.lines().collect();
            let mut expected: Vec<String> = vec!["asset_00002".into(), "asset_00000".into(), "asset_00001".into()];
            expected.extend((3..5000).map(|i| format!("asset_{i:05}")));
            expected.push("asset_05000".into());
            assert_eq!(retained, expected.iter().map(String::as_str).collect::<Vec<_>>());
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn wave25_wave24_audit_regressions_errors_inputs_lifecycle_order_and_cleanup() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([220, 40, 200, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let thumb_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        let full_bytes = fullres_png();
        assert_ne!(full_bytes, thumb_bytes);
        let full_b64 = base64_encode(&full_bytes);

        let fetch_fullres = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            assert_eq!(url, "https://example.invalid/fullres.png");
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([220, 40, 200, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            Ok(png)
        };
        let fetch_thumb = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            assert_eq!(url, "https://example.invalid/thumb.png");
            base64_decode(SAMPLE_PNG_B64)
        };
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M-01: cross-block polling reply with isError: true must NEVER lose isError or accept stale output
        {
            let mut err_reply = json!({
                "isError": true,
                "content": [
                    {"type":"text","text":"{\"job_id\":\"X\"}"},
                    {"type":"text","text":"{\"job_id\":\"B\",\"status\":\"completed\",\"output\":\"Stale result\"}"}
                ]
            });
            scope_poll_reply(&mut err_reply, "B");
            assert_eq!(err_reply["isError"], true);

            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-m01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {
                'isError': True,
                'content': [
                    {'type':'text','text':json.dumps({'job_id':'X'})},
                    {'type':'text','text':json.dumps({'job_id':'B','status':'completed','output':'Stale result'})},
                ],
            }
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock],
                "cachedTools":[{"name":"job_get"}]})).unwrap();
            let err = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
                .err()
                .expect("isError poll must fail");
            assert!(err.contains("Remote AI job query failed"), "unexpected error: {err}");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-02: cross-block pruning preserves submitted-input asset_id so source derivatives remain suppressed
        {
            let submitted = HashSet::from(["asset_input_123".to_owned()]);
            let mut reply = json!({
                "structuredContent": {
                    "asset_id": "asset_input_123",
                    "data": {
                        "job_id": "B",
                        "image_url": "https://example.invalid/source.png"
                    }
                },
                "content": [{"type":"text","text":"{\"job_id\":\"X\"}"}]
            });
            scope_poll_reply_with_submitted(&mut reply, "B", &submitted);
            assert_eq!(reply["structuredContent"]["asset_id"], "asset_input_123");
            assert!(submitted_object(&reply["structuredContent"], &submitted));

            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-m02"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'jobs_wait':
            result = {
                'structuredContent': {
                    'asset_id': 'asset_input_123',
                    'data': {
                        'job_id': 'B',
                        'image_url': 'https://example.invalid/source.png',
                    },
                },
                'content': [{'type':'text','text':json.dumps({'job_id':'X'})}],
            }
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({"image_asset_id":"asset_input_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "submitted source derivative must not be downloaded");
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-03: explicit running named job beats failed anonymous previews in data[] (1 or 2 items)
        for data in [
            json!([
                {"status":"failed","asset_id":"asset_preview_bad"},
                {"status":"completed","asset_id":"asset_preview_good"}
            ]),
            json!([{"status":"failed","asset_id":"asset_preview_bad"}]),
        ] {
            let reply = json!({"job_id":"B","status":"running","data":data});
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")], "{reply}");
            assert!(job.failed_jobs.is_empty(), "{reply}");
            assert!(job.completed_ids.is_empty(), "{reply}");
        }

        // M-04: foreign evidence inside an owned descendant still preserves outer single-job wrapper status/state
        for key in ["status", "state"] {
            let mut reply = json!({
                (key): "running",
                "data": {
                    "job_id": "B",
                    "asset_id": "asset_preview_B",
                    "related": {"job_id": "X"}
                }
            });
            let owners = scope_polled_jobs(&mut reply, "B");
            assert!(owners.requested && owners.foreign && !owners.foreign_uncontained);
            assert_eq!(reply[key], "running");
            assert!(reply["data"].get("related").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());

            // And `metadata` inside an owned descendant is pruned cleanly as non-sibling metadata
            let mut meta_reply = json!({
                (key): "running",
                "data": {
                    "job_id": "B",
                    "asset_id": "asset_preview_B",
                    "metadata": {"job_id": "X"}
                }
            });
            let meta_owners = scope_polled_jobs(&mut meta_reply, "B");
            assert!(meta_owners.requested && !meta_owners.foreign);
            assert_eq!(meta_reply[key], "running");
            assert!(meta_reply["data"].get("metadata").is_none());
        }

        // M-05: preserved running wrapper beats an anonymous completed preview inside B.data[]
        {
            let mut reply = json!({
                "results": [
                    {
                        "state": "running",
                        "data": {
                            "job_id": "B",
                            "data": [
                                {"status": "completed", "asset_id": "asset_preview_B"}
                            ]
                        }
                    },
                    {"job_id": "X"}
                ]
            });
            let owners = scope_polled_jobs(&mut reply, "B");
            assert!(owners.requested && owners.foreign);
            assert_eq!(reply["results"][0]["state"], "running");
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());
            assert!(job.completed_payloads.is_empty());
        }

        // M-06: mixed-job normalization keeps source order when statusless job A precedes completed job B
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(fetch_thumb));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-m06"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            payload = {'jobs':[
                {'id':'A','asset_id':'asset_full_123'},
                {'id':'B','status':'completed','image_url':'https://example.invalid/thumb.png'},
                {'id':'C','status':'failed'},
            ]}
            result = {'content':[{'type':'text','text':json.dumps(payload)}]}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_full_123'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 2);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            assert_eq!(fs::read(&out.assets[1].path).unwrap(), thumb_bytes);
            assert!(out.warnings.iter().any(|w| w.contains("job C ended with status 'failed'")));
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-07: split JSON wrapped around a native image keeps opening-fragment order during polling
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(fetch_fullres));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-m07"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
thumb = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'job_get':
            result = {'content':[
                {'type':'text','text':'{"image_url":"https://example.invalid/fullres.png",'},
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'text','text':'"job_id":"B"}'},
            ]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],
                "cachedTools":[{"name":"job_get"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 2);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            assert_eq!(fs::read(&out.assets[1].path).unwrap(), thumb_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-08: complete JSON sibling ({}) must not disable split-JSON lifecycle protection
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-m08"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[
                {'type':'text','text':'{"job_id":"B","status":"running",'},
                {'type':'text','text':'"image_url":"https://example.invalid/preview.png"}'},
                {'type':'text','text':'{}'},
            ]}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "split-JSON running preview must not be downloaded");
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // L-01 & L-02: displaced trailing thumbnail is unlinked from disk, and 5,000 trailing URLs stay linear
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(fetch_fullres));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave25-l01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
thumb = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'text','text':json.dumps({'asset_id':'asset_fourth_123'})},
            ]}
        elif name == 'asset_download':
            result = {'content':[
                {'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/fullres.png'},
                {'type':'image','mimeType':'image/png','data':thumb},
            ]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],
                "cachedTools":[{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 4);
            assert_eq!(fs::read(&out.assets[3].path).unwrap(), full_bytes);
            let files_on_disk = fs::read_dir(&dir).unwrap().filter_map(Result::ok).count();
            assert_eq!(files_on_disk, 4, "displaced trailing thumbnail must be unlinked from job_dir");
            fs::remove_dir_all(&dir).unwrap();

            // L-02: linear cutoff with 5,000 trailing resource_links after 8 native PNGs
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir2 = std::env::temp_dir().join(crate::unique_work_stem("wave25-l02"));
            fs::create_dir_all(&dir2).unwrap();
            let mut blocks: Vec<Value> = (0..8).map(|_| json!({
                "type":"image","mimeType":"image/png","data":SAMPLE_PNG_B64
            })).collect();
            for i in 0..5000 {
                blocks.push(json!({
                    "type":"resource_link","mimeType":"image/png",
                    "uri":format!("https://example.invalid/trailing_{i}.png")
                }));
            }
            let srv_cfg: McpServerConfig = serde_json::from_value(json!({
                "id":"s","name":"Studio","url":"https://studio.example/mcp"
            })).unwrap();
            let mut out2 = McpToolOutput::default();
            let started = Instant::now();
            extract_result_assets(&json!({"content":blocks}), &dir2, &srv_cfg, &HashSet::new(), &mut out2);
            assert!(started.elapsed() < Duration::from_secs(2), "cutoff loop should be linear");
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
            assert_eq!(out2.assets.len(), 8);
            assert_eq!(out2.download_attempts, 0);
            fs::remove_dir_all(&dir2).unwrap();
        }
    }

    #[test]
    fn wave24_wave23_audit_regressions_mixed_order_pruning_nesting_and_caps() {
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([16, 200, 90, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let thumb_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        let full_bytes = fullres_png();
        assert_ne!(full_bytes, thumb_bytes);
        let full_b64 = base64_encode(&full_bytes);

        let fetch_fullres = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            assert_eq!(url, "https://example.invalid/fullres.png");
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([16, 200, 90, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            Ok(png)
        };
        let forbid_download = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            panic!("unexpected remote image download: {url}")
        };

        // M-01a: JSON text block URL BEFORE native base64 thumbnail preserves full-res first
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(fetch_fullres));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-m01a"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
png = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'content':[
            {'type':'text','text':json.dumps({'image_url':'https://example.invalid/fullres.png'})},
            {'type':'image','mimeType':'image/png','data':png}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 2);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            assert_eq!(fs::read(&out.assets[1].path).unwrap(), thumb_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-01b: interleaved asset_id BEFORE data-URI thumbnail preserves full-res first
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-m01b"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
thumb, full = sys.argv[1], sys.argv[2]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            payload = {'outputs':[
                {'asset_id':'asset_full_123'},
                {'image_url':'data:image/png;base64,' + thumb}]}
            result = {'content':[{'type':'text','text':json.dumps(payload)}]}
        elif name == 'asset_download':
            assert req['params']['arguments']['asset_id'] == 'asset_full_123'
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64,full_b64],
                "cachedTools":[{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 2);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            assert_eq!(fs::read(&out.assets[1].path).unwrap(), thumb_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-02: recursive pruning keeps scalar lifecycle on single-job wrapper around B
        for mut reply in [
            json!({
                "results":[
                    {"status":"running","data":{"job_id":"B","asset_id":"asset_preview_B"}},
                    {"job_id":"X"}
                ]
            }),
            json!({
                "results":[
                    {"status":"running","image_url":"https://example.invalid/unowned.png",
                     "data":{"job_id":"B","data":[{"asset_id":"asset_preview_B"}]}},
                    {"job_id":"X"}
                ]
            }),
        ] {
            let owners = scope_polled_jobs(&mut reply, "B");
            assert!(owners.requested && owners.foreign);
            assert_eq!(reply["results"].as_array().unwrap().len(), 1);
            assert_eq!(reply["results"][0]["status"], "running");
            assert!(reply["results"][0].get("image_url").is_none());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            assert!(job.completed_ids.is_empty());
        }
        // End-to-end M-02 stdio poll: running wrapper keeps polling and never downloads preview
        {
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-m02"));
            fs::create_dir_all(&dir).unwrap();
            let log = dir.join("calls");
            let mock = r#"import json, sys
log, full = sys.argv[1], sys.argv[2]
def record(m):
    with open(log, 'a', newline='') as f: print(m, file=f)
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name, args = req['params']['name'], req['params']['arguments']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'jobs_wait':
            record(f'wait {args["job_ids"][0]}')
            payload = {'results':[
                {'status':'running','data':{'job_id':'B','asset_id':'asset_preview_B'}},
                {'job_id':'X'}]}
            result = {'content':[{'type':'text','text':json.dumps(payload)}]}
        elif name == 'job_get':
            record(f'get {args["job_id"]}')
            payload = {'job_id':'B','status':'completed','asset_id':'asset_final_B'}
            result = {'content':[{'type':'text','text':json.dumps(payload)}]}
        elif name == 'asset_download':
            record(args['asset_id'])
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,log,full_b64],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            assert_eq!(fs::read_to_string(&log).unwrap(), "wait B\nget B\nasset_final_B\n");
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-03: cross-block foreign ownership prunes anonymous siblings in retained text & structuredContent
        {
            let mut cross = json!({"content":[
                {"type":"resource_link","job_id":"X","mimeType":"image/png","uri":"https://example.invalid/x.png"},
                {"type":"text","text":json!({"results":[
                    {"image_url":"https://example.invalid/x.png"},
                    {"job_id":"B"}
                ]}).to_string()}
            ]});
            scope_poll_reply(&mut cross, "B");
            let blocks = cross["content"].as_array().unwrap();
            assert_eq!(blocks.len(), 1);
            let parsed: Value = serde_json::from_str(blocks[0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(parsed, json!({"results":[{"job_id":"B"}]}));

            // Same cross-block guarantee when the mixed results live in structuredContent
            let mut sc_cross = json!({
                "structuredContent":{"results":[
                    {"image_url":"https://example.invalid/x.png"},
                    {"job_id":"B"}
                ]},
                "content":[
                    {"type":"resource_link","job_id":"X","mimeType":"image/png","uri":"https://example.invalid/x.png"}
                ]
            });
            scope_poll_reply(&mut sc_cross, "B");
            assert_eq!(sc_cross["structuredContent"], json!({"results":[{"job_id":"B"}]}));
            assert_eq!(sc_cross["content"], json!([]));

            // Explicitly owned text block keeps its own inner payload intact across foreign siblings
            let mut owned_block = json!({"content":[
                {"type":"resource_link","job_id":"X","mimeType":"image/png","uri":"https://example.invalid/x.png"},
                {"type":"text","job_id":"B","text":json!({"image_url":"https://example.invalid/b.png"}).to_string()}
            ]});
            scope_poll_reply(&mut owned_block, "B");
            assert_eq!(owned_block["content"].as_array().unwrap().len(), 1);
            assert!(owned_block["content"][0]["text"].as_str().unwrap().contains("b.png"));

            // End-to-end M-03 stdio poll: cross-block foreign image is never downloaded
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-m03"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
full = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'id':'B','status':'running'})}]}
        elif name == 'jobs_wait':
            result = {'content':[
                {'type':'resource_link','job_id':'X','mimeType':'image/png','uri':'https://example.invalid/x.png'},
                {'type':'text','text':json.dumps({'results':[
                    {'image_url':'https://example.invalid/x.png'},{'job_id':'B'}]})},
            ]}
        elif name == 'job_get':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'B','status':'completed','asset_id':'asset_final_B'})}]}
        elif name == 'asset_download':
            result = {'content':[{'type':'image','mimeType':'image/png','data':full}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,full_b64],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "foreign URL should never have been downloaded");
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // M-04: anonymous nested job/data failure or running overrides completed previews under outer success
        for status in ["failed", "running"] {
            for previews in [
                json!([{"status":"completed","asset_id":"asset_preview_1"}]),
                json!([
                    {"status":"completed","asset_id":"asset_preview_1"},
                    {"status":"completed","asset_id":"asset_preview_2"}
                ]),
            ] {
                for reply in [
                    json!({"jobs":[
                        {"id":"B","status":"success","job":{"status":status,"data":previews}},
                        {"id":"C","status":"running"}
                    ]}),
                    json!({"jobs":[
                        {"id":"B","status":"success","data":{"status":status,"results":previews}},
                        {"id":"C","status":"running"}
                    ]}),
                ] {
                    let mut job = RemoteJob::default();
                    job.inspect(&reply, false);
                    assert!(job.completed_ids.is_empty(), "{reply}");
                    assert!(job.completed_payloads.is_empty(), "{reply}");
                    if status == "failed" {
                        assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")], "{reply}");
                        assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("C")), "running")], "{reply}");
                    } else {
                        assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running"), (Some(Cow::Borrowed("C")), "running")], "{reply}");
                    }
                }
            }
        }

        // M-05: nested 4-image cutoff in asset_download keeps earlier full-res URL over trailing thumbnail
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(fetch_fullres));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-m05"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
thumb = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'image','mimeType':'image/png','data':thumb},
                {'type':'text','text':json.dumps({'asset_id':'asset_fourth_123'})},
            ]}
        elif name == 'asset_download':
            result = {'content':[
                {'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/fullres.png'},
                {'type':'image','mimeType':'image/png','data':thumb},
            ]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],
                "cachedTools":[{"name":"asset_download"}]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert_eq!(out.assets.len(), 4);
            assert_eq!(fs::read(&out.assets[3].path).unwrap(), full_bytes);
            fs::remove_dir_all(&dir).unwrap();
        }

        // L-01: eight preceding native PNGs stop trailing HTTP URL downloads completely
        {
            NEXT_IMAGE_DOWNLOAD.set(Some(forbid_download));
            let dir = std::env::temp_dir().join(crate::unique_work_stem("wave24-l01"));
            fs::create_dir_all(&dir).unwrap();
            let mock = r#"import json, sys
thumb = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        blocks = [{'type':'image','mimeType':'image/png','data':thumb} for _ in range(8)]
        blocks.append({'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/extra1.png'})
        blocks.append({'type':'text','text':json.dumps({'image_url':'https://example.invalid/extra2.png'})})
        result = {'content':blocks}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
                "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],"cachedTools":[]})).unwrap();
            let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "trailing URLs past 8-asset cap must not be fetched");
            assert_eq!(out.assets.len(), 8);
            assert_eq!(out.download_attempts, 0);
            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn wave23_wave22_audit_regressions_order_failure_pruning_and_nested_dl() {
        // M-01: preserve exact source order (full-res remote resource_link BEFORE base64 thumbnail)
        let fullres_png = || -> Vec<u8> {
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([255, 0, 128, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            png
        };
        let fetch_fullres = |url: &str, _: &McpServerConfig, _: Instant| -> Result<Vec<u8>, String> {
            assert_eq!(url, "https://example.invalid/fullres.png");
            let mut png = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([255, 0, 128, 255])))
                .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
            Ok(png)
        };
        NEXT_IMAGE_DOWNLOAD.set(Some(fetch_fullres));
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave23-order"));
        fs::create_dir_all(&dir).unwrap();
        let mock = r#"import json, sys
png = sys.argv[1]
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'content':[
            {'type':'resource_link','mimeType':'image/png','uri':'https://example.invalid/fullres.png'},
            {'type':'image','mimeType':'image/png','data':png}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],"cachedTools":[]})).unwrap();
        let ordered = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
            &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
        assert_eq!(ordered.assets.len(), 2);
        assert_eq!(ordered.assets[0].index, 0);
        assert_eq!(ordered.assets[1].index, 1);
        assert_eq!(fs::read(&ordered.assets[0].path).unwrap(), fullres_png());
        assert_eq!(fs::read(&ordered.assets[1].path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
        fs::remove_dir_all(&dir).unwrap();

        // M-02: single-item failed results[] wrapper propagates failure and never downloads asset_bad_B
        let failed = run_stdio_jobs("single-failed-result", Duration::from_secs(5), "");
        assert!(failed.is_err_and(|e| e.contains("job B ended with status 'failed'")));

        // M-03: mixed envelope with partially attributed `results` drops anonymous foreign asset
        let mut partial = json!({
            "jobs":[{"id":"X","status":"completed","asset_id":"asset_foreign_X"},{"id":"B"}],
            "results":[{"asset_id":"asset_foreign_X"},{"job_id":"B"}]
        });
        let owners = scope_polled_jobs(&mut partial, "B");
        assert!(owners.requested && owners.foreign);
        assert_eq!(partial, json!({"jobs":[{"id":"B"}],"results":[{"job_id":"B"}]}));
        let partial_out = run_stdio_jobs("mixed-partial-results", Duration::from_secs(5),
            "wait B\nget B\nasset_render_B\n").unwrap();
        assert_eq!(partial_out.assets.len(), 1);
        assert!(!partial_out.text_output.contains("asset_foreign_X"));

        // M-04: multiple anonymous data records inside a running/failed named job preserve job lifecycle
        for status in ["running", "failed"] {
            let reply = json!({"jobs":[{
                "id":"B","status":status,"data":[
                    {"status":"completed","asset_id":"asset_preview_1"},
                    {"status":"completed","asset_id":"asset_preview_2"}
                ]
            }]});
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.completed_ids.is_empty(), "{reply}");
            if status == "running" {
                assert_eq!(job.pending_jobs, [(Some(Cow::Borrowed("B")), "running")]);
            } else {
                assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            }
        }

        // M-05: nested asset_download preserves native base64 PNG when trailing resource_link stalls
        let stall = |url: &str, _: &McpServerConfig, deadline: Instant| {
            assert_eq!(url, "https://example.invalid/slow.png");
            thread::sleep(deadline.saturating_duration_since(Instant::now()) + Duration::from_millis(100));
            base64_decode(SAMPLE_PNG_B64)
        };
        NEXT_IMAGE_DOWNLOAD.set(Some(stall));
        let dl_out = run_stdio_jobs("dl-native-slow", Duration::from_millis(900),
            "wait B\nasset_dl_slow\n").unwrap();
        assert_eq!(dl_out.assets.len(), 1);
        assert!(dl_out.warnings.iter().any(|w| w.contains("timed out")));

        // L-01: foreign native block does NOT drop a sibling text JSON block reporting B
        let mut mixed_reply = json!({"content":[
            {"type":"image","job_id":"X","mimeType":"image/png","data":SAMPLE_PNG_B64},
            {"type":"text","text":json!({"id":"B","status":"completed","asset_id":"asset_render_B"}).to_string()}
        ]});
        scope_poll_reply(&mut mixed_reply, "B");
        let blocks = mixed_reply["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 1);
        assert!(blocks[0]["text"].as_str().unwrap().contains("asset_render_B"));

        // L-02: explicit upload wrapper beneath `asset` still extracts transfer fields while asset.urls does not
        let nested_up = json!({"asset":{"id":"asset_reserved_123",
            "upload":{"id":"u1","upload_url":"https://example.test/part"}}});
        let fields = upload_fields(&[nested_up]).unwrap();
        assert_eq!(fields["asset_id"], "asset_reserved_123");
        assert_eq!(fields["upload_id"], "u1");
        assert_eq!(fields["upload_url"], "https://example.test/part");
    }

    #[test]
    fn wave22_wave21_audit_regressions_ownership_lifecycle_and_two_phase_extraction() {
        // H-01: unowned `results` container on mixed multi-job envelope is stripped
        let mut mixed_results = json!({
            "jobs": [{"id":"X","status":"completed","asset_id":"asset_foreign_X"},{"id":"B"}],
            "results": [{"asset_id":"asset_foreign_X"}]
        });
        let owners = scope_polled_jobs(&mut mixed_results, "B");
        assert!(owners.requested && owners.foreign);
        assert_eq!(mixed_results, json!({"jobs":[{"id":"B"}]}));
        let out = run_stdio_jobs("mixed-results", Duration::from_secs(5), "wait B\nget B\nasset_render_B\n").unwrap();
        assert_eq!(out.assets.len(), 1);
        assert!(!out.text_output.contains("asset_foreign_X"));

        // M-01: explicit failed/running job inside jobs[] beats nested completed data
        for status in ["failed", "running"] {
            let reply = json!({
                "jobs": [
                    {"id":"B","status":status,"data":{"status":"completed","asset_id":"asset_bad_B"}},
                    {"id":"C","status":"running"}
                ]
            });
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert!(job.completed_ids.is_empty(), "{reply}");
            if status == "failed" {
                assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("B")), "failed")]);
            } else {
                assert!(job.pending_jobs.contains(&(Some(Cow::Borrowed("B")), "running")));
            }
        }

        // M-02: aggregate success over results[] does not settle ID-only sibling B
        let res_out = run_stdio_jobs("results-siblings", Duration::from_secs(5),
            "asset_render_A\nwait B\nget B\nasset_render_B\n").unwrap();
        assert_eq!(res_out.assets.len(), 2);
        assert!(res_out.warnings.is_empty());

        // M-07: inherited job_id on outer wrapper + completed child with empty data[] completes cleanly
        let text_out = run_stdio_jobs("inherited-text", Duration::from_secs(5), "wait B\n").unwrap();
        assert_eq!(text_out.text_output, "Generation complete");
        assert!(text_out.assets.is_empty() && text_out.warnings.is_empty());

        // M-03a: native base64 PNG survives a later slow resource_link in the same content array
        let stall = |url: &str, _: &McpServerConfig, deadline: Instant| {
            assert_eq!(url, "https://example.invalid/slow.png");
            thread::sleep(deadline.saturating_duration_since(Instant::now()) + Duration::from_millis(100));
            base64_decode(SAMPLE_PNG_B64)
        };
        NEXT_IMAGE_DOWNLOAD.set(Some(stall));
        let native_out = run_stdio_jobs("native-slow", Duration::from_millis(900), "wait B\n").unwrap();
        assert_eq!(native_out.assets.len(), 1);
        assert!(native_out.warnings.iter().any(|w| w.contains("timed out")));

        // M-03b: instant inline PNG in sibling B survives stalled asset_download in earlier sibling A
        let rev_out = run_stdio_jobs("slow-dl-first", Duration::from_millis(900), "asset_slow_A\n").unwrap();
        assert_eq!(rev_out.assets.len(), 1);
        assert!(rev_out.warnings.iter().any(|w| w.contains("timed out")));
    }

    #[test]
    fn wave20_stdio_mixed_poll_requires_b_own_result() {
        for mode in ["mixed", "nested-mixed"] {
            let output = run_stdio_jobs(mode, Duration::from_secs(5), "wait B\nget B\nasset_render_B\n").unwrap();
            assert_eq!(output.assets.len(), 1);
            assert!(output.warnings.is_empty());
            assert!(!output.text_output.contains("asset_foreign_X"));
        }
    }

    #[test]
    fn wave20_stdio_completed_job_with_empty_data_returns_text_without_retry() {
        let output = run_stdio_jobs("text", Duration::from_secs(5), "wait B\n").unwrap();
        assert_eq!(output.text_output, "Generation complete");
        assert!(output.assets.is_empty() && output.warnings.is_empty());
    }

    #[test]
    fn wave20_stdio_failed_metadata_never_downloads_and_nested_siblings_are_polled() {
        let failure = run_stdio_jobs("failed-metadata", Duration::from_secs(5), "");
        assert!(failure.is_err_and(|error| error.contains("job B ended with status 'failed'")));
        for mode in ["success", "running"] {
            let output = run_stdio_jobs(mode, Duration::from_secs(5),
                "asset_render_A\nwait B\nget B\nasset_render_B\n").unwrap();
            assert_eq!(output.assets.len(), 2);
            assert!(output.warnings.is_empty());
        }
    }

    // Substitute only the network read. The real HTTP watchdog, image
    // verification, stdio exchanges and shared polling deadline still run.
    type ImageDownload = fn(&str, &McpServerConfig, Instant) -> Result<Vec<u8>, String>;
    thread_local! {
        pub(super) static DOWNLOAD_IDENTITY_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        pub(super) static LOCAL_IMAGE_PROBES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
        pub(super) static NEXT_HTTP_HOP: std::cell::Cell<Option<Box<dyn FnOnce() -> ureq::Response>>> = const { std::cell::Cell::new(None) };
        pub(super) static NEXT_IMAGE_DOWNLOAD: std::cell::Cell<Option<ImageDownload>> = const { std::cell::Cell::new(None) };
    }

    #[test]
    fn wave20_stdio_slow_image_keeps_sibling_png_and_download() {
        let stall = |url: &str, _: &McpServerConfig, deadline: Instant| {
            assert_eq!(url, "https://example.invalid/slow.png");
            thread::sleep(deadline.saturating_duration_since(Instant::now()) + Duration::from_millis(100));
            base64_decode(SAMPLE_PNG_B64)
        };
        NEXT_IMAGE_DOWNLOAD.set(Some(stall));
        let output = run_stdio_jobs("slow", Duration::from_millis(1200), "asset_render_A\n").unwrap();
        assert_eq!(output.assets.len(), 2);
        assert_eq!(output.download_attempts, 1);
        assert!(output.warnings.iter().any(|w| w.contains("MCP HTTP deadline expired")));
        assert!(output.warnings.iter().any(|w| w == "Partial failure: MCP remote job timed out during image retrieval"),
            "{:?}", output.warnings);
        NEXT_IMAGE_DOWNLOAD.set(Some(stall));
        let failed = run_stdio_jobs("slow-only", Duration::from_millis(300), "");
        assert!(failed.is_err_and(|e| e.contains("MCP remote job timed out during image retrieval")));
    }

    #[test]
    fn wave19_stdio_foreign_image_and_nested_ack_cannot_settle_b() {
        for mode in ["foreign", "ack"] {
            let output = run_stdio_jobs(mode, Duration::from_secs(5), "wait B\nget B\nasset_render_B\n").unwrap();
            assert_eq!(output.assets.len(), 1);
            assert!(output.warnings.is_empty());
        }
    }

    #[test]
    fn wave19_stdio_failed_child_never_downloads_and_id_only_siblings_are_polled() {
        let failure = run_stdio_jobs("failed", Duration::from_secs(5), "");
        assert!(failure.is_err_and(|error| error.contains("job B ended with status 'failed'")));
        for mode in ["siblings", "echo"] {
            let output = run_stdio_jobs(mode, Duration::from_secs(5),
                "asset_render_A\nwait B\nget B\nasset_render_B\n").unwrap();
            assert_eq!(output.assets.len(), 2);
            assert!(output.warnings.is_empty());
        }
    }

    #[test]
    fn wave19_stdio_downloads_completed_sibling_before_poll_timeout() {
        let output = run_stdio_jobs("timeout", Duration::from_millis(1200), "asset_render_A\nwait B\n").unwrap();
        assert_eq!(output.assets.len(), 1);
        assert!(output.warnings.iter().any(|w| w.starts_with("Partial failure: MCP remote job timed out")));
    }

    #[test]
    fn wave18_scopes_status_owners_and_propagates_empty_acknowledgements() {
        for key in ["result", "data", "outputs"] {
            for status in ["status", "state"] {
                let foreign = json!({"id":"X",(status):"completed",(key):{"asset_id":"asset_foreign_X"}});
                let mut reply = json!({"content":[{"type":"text","text":foreign.to_string()}],
                    "structuredContent":foreign});
                scope_poll_reply(&mut reply, "B");
                assert!(!reply.to_string().contains("asset_foreign_X"));
                assert!(extract_plain_text(&reply).is_empty());
            }
        }
        let mut ordinary = json!({"result":{"id":"file-1","image_url":"render.png"}});
        scope_polled_jobs(&mut ordinary, "B");
        assert_eq!(ordinary["result"]["id"], "file-1");
        for key in ["result", "data", "structuredContent"] {
            let ack = json!({"job_id":"B","status":"success",(key):{"jobs":[]}});
            let mut job = RemoteJob::default();
            job.inspect(&ack, false);
            assert!(job.completed_ids.is_empty());
        }
        let terminal = json!({"job_id":"B","status":"success","result":{"jobs":[]},
            "job":{"id":"B","status":"completed"}});
        let mut job = RemoteJob::default();
        job.inspect(&terminal, false);
        assert!(job.completed_ids.contains(&Some(Cow::Borrowed("B"))));
    }

    #[test]
    fn wave18_stdio_normalizes_siblings_rejects_foreign_output_and_keeps_partial_success() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave18-jobs"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let mock = r#"import json, sys
def text(value): return {"type":"text","text":json.dumps(value)}
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name, args = req['params']['name'], req['params']['arguments']
        if name == 'generate':
            payload = {'results':[
                {'status':'completed','job':{'id':'A'},'asset_id':'asset_render_A'},
                {'status':'running','job':{'id':'B'}},
                {'status':'failed','job':{'id':'C'},'asset_id':'asset_bad_C'}]}
            if sys.argv[3] == 'aggregate':
                payload = {'status':'running','jobs':[{'id':'B'},{'id':'D'}]}
            if sys.argv[3] == 'failure':
                payload = {'job_id':'C','status':'failed','asset_id':'asset_bad_C'}
            if sys.argv[3] == 'text':
                payload = {'jobs':[{'id':'A','status':'completed','output':'verified text'},
                                   {'id':'C','status':'failed','text':'not an output'}]}
        elif name == 'jobs_wait':
            jid = args['job_ids'][0]
            if jid == 'B':
                payload = {'id':'X','status':'completed','result':{'asset_id':'asset_foreign_X'}}
            else:
                payload = {'job_id':jid,'status':'success','result':{'jobs':[]}}
        elif name == 'job_get':
            jid = args['job_id']
            with open(sys.argv[2], 'a', newline='') as log: print('polled',jid,file=log)
            payload = {'id':jid,'status':'completed','result':{'asset_id':'asset_render_'+jid}}
            if jid == 'D': payload = {'id':'D','state':'failed','result':{'asset_id':'asset_bad_D'}}
        elif name == 'asset_download':
            with open(sys.argv[2], 'a', newline='') as log: print(args['asset_id'],file=log)
            payload = {'image_url':sys.argv[1]}
        result = {'content':[text(payload)]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        for (mode, expected, failed) in [
            ("nested", "asset_render_A\npolled B\nasset_render_B\n", "C"),
            ("aggregate", "polled B\nasset_render_B\npolled D\n", "D"),
            ("failure", "", "C"),
            ("text", "", "C"),
        ] {
            let log = dir.join(mode);
            let server = serde_json::from_value(json!({
                "id":"studio","name":"Studio","transport":"stdio","command":"python3",
                "args":["-c",mock,format!("file://{}",src.display()),log,mode],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]
            })).unwrap();
            let result = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
                &AtomicBool::new(false), |_| {}, Duration::from_secs(5));
            if mode == "failure" {
                assert!(result.is_err_and(|e| e.contains("job C")));
                assert!(!log.exists());
                continue;
            }
            let output = result.unwrap();
            if mode == "text" {
                assert_eq!(output.text_output, "verified text");
                assert!(output.warnings[0].contains("job C"));
                continue;
            }
            assert_eq!(fs::read_to_string(log).unwrap(), expected);
            assert_eq!(output.assets.len(), if mode == "nested" { 2 } else { 1 });
            assert!(!output.text_output.contains("asset_foreign_X"));
            assert!(output.warnings.iter().any(|w| w.contains(&format!("job {failed}")) && w.contains("failed")));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave18_registry_caps_only_terminal_history() {
        let manager = McpManager::new();
        let mut jobs = manager.jobs.lock().unwrap();
        for i in 0..60 {
            let mut job = running_image_job();
            job.job_id = i.to_string();
            if i % 2 == 0 { job.state = "completed".into(); }
            jobs.insert(0, job);
        }
        prune_history(&mut jobs);
        assert_eq!(jobs.len(), 54);
        assert_eq!(jobs.iter().filter(|job| job.state == "running").count(), 30);
        assert!(jobs.iter().any(|job| job.job_id == "1"));
        assert!(!jobs.iter().any(|job| job.job_id == "0"));
        drop(jobs);
        assert_eq!(manager.cancel_job("1").unwrap().unwrap().state, "canceled");
        let jobs = manager.list_jobs();
        assert_eq!(jobs.len(), 53);
        assert!(jobs.iter().any(|job| job.job_id == "1" && job.state == "canceled"));
    }

    #[test]
    fn wave18_multipart_merges_nested_blocks_and_rejects_missing_transfers() {
        let id = json!({"upload":{"id":"u1","headers":{"x-key":"token"}}});
        let parts = json!({"upload":{"parts":[{"upload_url":"https://example.test/part"}]}});
        for pair in [[&id, &parts], [&parts, &id]] {
            let reply = json!({"content":pair.map(|v| json!({"type":"text","text":v.to_string()}))});
            let fields = upload_fields(&extract_json_payloads(&reply)).unwrap();
            assert_eq!(fields["upload_id"], "u1");
            assert_eq!(fields["headers"]["x-key"], "token");
            assert_eq!(fields["parts"][0]["upload_url"], "https://example.test/part");
        }
        assert!(upload_fields(&[id, json!({"upload_id":"other"})]).is_err());
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave18-multipart"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        let log = dir.join("calls");
        fs::write(&src, vec![1; 90000]).unwrap();
        let mock = r#"import json,sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        with open(sys.argv[1], 'a', newline='') as log: print(req['params']['name'],file=log)
        result = {'content':[{'type':'text','text':json.dumps({'upload':x})} for x in [{'parts':[]},{'id':'u1'}]]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}),flush=True)
"#;
        let mut server = serde_json::from_value(json!({"id":"studio","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,log]})).unwrap();
        let err = upload_scenario_asset(&dir, &mut server, &src, None, None, &AtomicBool::new(false)).unwrap_err();
        assert!(err.contains("Missing presigned upload parts"), "{err}");
        assert_eq!(fs::read_to_string(log).unwrap(), "upload_asset\n");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave18_only_independent_children_survive_submitted_parent() {
        let submitted = HashSet::from(["asset_source_123".to_owned()]);
        for key in ["output","outputs","image","images","asset","assets","result","results","items","generated"] {
            let child = json!({"id":"asset_render_456","image_url":"https://example.test/render.png"});
            let value = json!({"id":"asset_source_123","url":"https://example.test/input.png",
                "src":"https://example.test/source.png","asset_id":"asset_echo_123",
                "thumbnail":{"asset_id":"asset_thumb_123"},(key):if key == "items" { json!([child]) } else { child }});
            let mut ids = Vec::new();
            let mut urls = Vec::new();
            collect_asset_ids_from_json(&value, &submitted, &mut ids);
            collect_urls_from_json(&value, false, &submitted, &mut |url, _| urls.push(url.to_owned()));
            assert_eq!(ids, ["asset_render_456"]);
            assert_eq!(urls, ["https://example.test/render.png"]);
        }
    }

    #[test]
    fn wave18_expired_direct_download_never_restarts_the_budget() {
        let server = serde_json::from_value(json!({"id":"studio","name":"Studio","transport":"stdio"})).unwrap();
        let payload = json!({"id":"B","status":"completed","image_url":"https://example.invalid/out.png"});
        let mut output = McpToolOutput::default();
        extract_payload_assets(&Value::Null, &[payload], &std::env::temp_dir(), &server, &HashSet::new(),
            &mut SeenUrls::new(), &mut output, Some(Instant::now()));
        assert!(output.assets.is_empty());
        assert_eq!(output.download_attempts, 1);
        assert!(output.warnings[0].contains("deadline expired"));
    }

    #[test]
    fn wave17_exclusive_canvas_stages_and_job_ids() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave17-staging"));
        let same_millis = now_ms();
        let allocate = |prefix| reserve_job_dir(&dir, prefix, |name| crate::unique_work_stem_at(name, same_millis)).unwrap();
        let a = Arc::new(InputStage(allocate("inputs").1));
        let b = Arc::new(InputStage(allocate("inputs").1));
        let (id_a, job_a) = allocate("mcp");
        let (id_b, job_b) = allocate("mcp");
        assert_ne!(a.0, b.0);
        assert_ne!(id_a, id_b);
        for path in [&a.0, &b.0, &job_a, &job_b] {
            assert_eq!(fs::create_dir(path).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        }
        fs::write(a.0.join("canvas.png"), b"document A").unwrap();
        let upload = Arc::clone(&a);
        drop(a);
        fs::write(b.0.join("canvas.png"), b"document B").unwrap();
        McpManager::new().discard_job(&dir, upload.0.file_name().unwrap().to_str().unwrap()).unwrap();
        assert_eq!(fs::read(upload.0.join("canvas.png")).unwrap(), b"document A");
        let path = upload.0.clone();
        drop(upload);
        assert!(!path.exists());
        assert_eq!(fs::read(b.0.join("canvas.png")).unwrap(), b"document B");
        drop(b);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave17_job_ownership_wrapper_ack_and_submitted_children() {
        let wrapper = json!({"status":"running","job":{"id":"job_B"}});
        let mut job = RemoteJob::default();
        job.inspect(&wrapper, false);
        assert_eq!(job.pending(None), Some((Some("job_B"), "running")));
        for container in ["data", "jobs"] {
            let ack = json!({"id":"B","status":"success",(container):[]});
            let mut job = RemoteJob::default();
            job.inspect(&ack, false);
            assert!(job.completed_ids.is_empty());
        }
        let mut wrapper = json!({"job":{"id":"A","status":"completed"},"image_url":"https://example.invalid/a.png"});
        scope_polled_jobs(&mut wrapper, "B");
        assert!(wrapper.is_null());
        for key in ["job_id", "jobId", "prediction_id", "task_id"] {
            let mut foreign = json!({(key):"A","asset_id":"asset_other_123"});
            let mut mixed = json!({"data":[foreign,{"results":[foreign,{"job_id":"B","images":[
                {"id":"asset_input_123","url":"https://cdn.example/input.png","outputs":[]},
                {"id":"asset_input_123","src":"https://cdn.example/echo.png","asset_id":"asset_bad_123",
                 "thumbnail":{"asset_id":"asset_thumb_123"},"generated":[
                    {"id":"asset_render_456","url":"https://cdn.example/render.png"}]}
            ]}]}]});
            scope_polled_jobs(&mut foreign, "B");
            assert!(foreign.is_null());
            scope_polled_jobs(&mut mixed, "B");
            let submitted = HashSet::from(["asset_input_123".to_string()]);
            let mut urls = vec![];
            let mut ids = vec![];
            collect_urls_from_json(&mixed, false, &submitted, &mut |url, _| urls.push(url.to_owned()));
            collect_asset_ids_from_json(&mixed, &submitted, &mut ids);
            assert_eq!(urls, ["https://cdn.example/render.png"]);
            assert_eq!(ids, ["asset_render_456"]);
        }
    }

    #[test]
    fn wave17_stdio_settles_every_job_and_parses_independent_upload_blocks() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave17-jobs"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        let log = dir.join("calls");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let mock = r#"import json, sys
def text(value): return {"type":"text", "text":json.dumps(value)}
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        args = req['params']['arguments']
        blocks = [{"type":"text","text":"Upload complete"}]
        if name == 'upload_asset':
            if args.get('team_id'):
                blocks += [text({'upload_id':'u17'}),text({'parts':[], 'part_size':123})]
            else: blocks += [text({'asset_id':'asset_uploaded_123'})]
        elif name == 'upload_asset_complete':
            assert args['upload_id'] == 'u17'
            blocks += [text({'asset_id':'asset_multipart_123'})]
        elif name == 'generate':
            blocks = [text({'status':'running','jobs':[
                {'id':'A','status':'completed','asset_id':'asset_output_A'},
                {'id':'B','status':'queued','asset_id':'asset_echo_B'},
                {'id':'C','status':'running','asset_id':'asset_echo_C'}]})]
        elif name == 'jobs_wait':
            jid = args['job_ids'][0]
            blocks = [text({'id':jid,'status':'success','jobs':[]})]
        elif name == 'job_get':
            jid = args['job_id']
            blocks = [text({'job_id':'X','status':'completed','asset_id':'asset_foreign_X'}),
                      text({'job_id':jid,'status':'completed','asset_id':'asset_output_'+jid})]
            with open(sys.argv[2], 'a', newline='') as log: print('polled', jid, file=log)
        elif name == 'asset_download':
            with open(sys.argv[2], 'a', newline='') as log: print(args['asset_id'], file=log)
            blocks = [text({'image_url':sys.argv[1]})]
        result = {'content':blocks}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let mut server: McpServerConfig = serde_json::from_value(json!({
            "id":"studio","name":"Studio","transport":"stdio","command":"python3",
            "args":["-c",mock,format!("file://{}",src.display()),log],
            "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]
        })).unwrap();
        let cancel = AtomicBool::new(false);
        for (team, expected) in [(None, "asset_uploaded_123"), (Some("team"), "asset_multipart_123")] {
            assert_eq!(upload_scenario_asset(&dir, &mut server, &src, team, None, &cancel).unwrap(), expected);
        }
        let output = invoke_with_poll_timeout(&server, "generate", json!({}), &dir,
            &cancel, |_| {}, Duration::from_secs(5)).unwrap();
        assert_eq!(fs::read_to_string(log).unwrap(),
            "asset_output_A\npolled B\nasset_output_B\npolled C\nasset_output_C\n");
        assert_eq!(output.assets.len(), 3);
        assert!(!output.text_output.contains("asset_foreign_X"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave17_http_watchdog_returns_while_resolver_is_blocked() {
        let (release, block) = std::sync::mpsc::channel::<()>();
        let start = Instant::now();
        let result = http_with_deadline(start + Duration::from_millis(60), move || {
            let _ = block.recv_timeout(Duration::from_secs(3));
            Ok(())
        });
        drop(release);
        assert!(matches!(result, Err(HttpExchangeError::Other(_))));
        assert!(start.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn wave17_stdio_deadline_kills_and_reaps_stalled_read_and_write() {
        let log = std::env::temp_dir().join(crate::unique_work_stem("deadline"));
        let mock = r#"import json, sys, os, time
with open(sys.argv[1], 'w') as log: print(os.getpid(), file=log)
if sys.argv[2] == 'write':
    json.loads(sys.stdin.readline())
    print(json.dumps({'id':1,'result':{}}), flush=True)
time.sleep(5)
"#;
        for mode in ["write", "read"] {
            let server = serde_json::from_value(json!({"id":"stalled","name":"Stalled","transport":"stdio",
                "command":"python3","args":["-c",mock,log,mode]})).unwrap();
            let params = json!({"data":"x".repeat(2 * 1024 * 1024)});
            let start = Instant::now();
            let err = run_stdio_exchange(&server, "tools/call", params, Some(Duration::from_millis(500))).unwrap_err();
            assert!(err.contains("Timed out"), "{err}");
            assert!(start.elapsed() < Duration::from_secs(2));
            #[cfg(unix)]
            {
                let pid = fs::read_to_string(&log).unwrap().trim().parse().unwrap();
                assert!(!crate::worker::process_is_alive(pid), "child still alive after {mode} timeout");
            }
            fs::remove_file(&log).unwrap();
        }
    }

    #[test]
    fn wave16_jobs_blocks_and_submitted_ownership() {
        let reply = json!({
            "structuredContent":{"status":"success","jobs":[]},
            "content":[
                {"type":"text","text":"Model started"},
                {"type":"text","text":json!({"jobs":[{"id":"job_A","status":"completed"},
                    {"id":"job_B","status":"running"},{"id":"job_C","status":"failed"}]}).to_string()},
                {"type":"text","text":json!({"images":[{"id":"asset_render_456"}]}).to_string()}
            ]
        });
        let payloads = extract_json_payloads(&reply);
        assert_eq!(payloads.len(), 3);
        let mut job = RemoteJob::default();
        for payload in &payloads { job.inspect(payload, false); }
        assert_eq!(job.pending(None), Some((Some("job_B"), "running")));
        assert_eq!(job.completed_ids, [Some(Cow::Borrowed("job_A"))]);
        assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("job_C")), "failed")]);
        assert!(!job.completed_ids.contains(&Some(Cow::Borrowed("job_B"))));
        let mut mixed = json!({"jobs":[
            {"id":"job_A","status":"queued","asset_id":"asset_echo_123"},
            {"id":"job_B","status":"completed","asset_id":"asset_render_456"}
        ]});
        scope_polled_jobs(&mut mixed, "job_B");
        assert!(!contains_pending_or_failed_job(&mixed));
        let mut ids = Vec::new();
        collect_asset_ids_from_json(&mixed, &HashSet::new(), &mut ids);
        assert_eq!(ids, ["asset_render_456"]);
        let split = json!({"content":[
            {"type":"text","text":"{\"jobs\":"},
            {"type":"text","text":"[{}]}"}
        ]});
        assert_eq!(extract_json_payloads(&split), [json!({"jobs":[{}]})]);
        let pending = json!({"jobs":[{"id":"job_A","status":"completed"},{"status":"queued"}]});
        let mut missing = RemoteJob::default();
        missing.inspect(&pending, false);
        assert_eq!(missing.pending(None), Some((None, "queued")));
        let submitted = HashSet::from(["asset_uploaded_123".to_owned()]);
        for key in ["id", "asset_id", "assetId", "image_asset_id", "imageAssetId"] {
            let wrapper = json!({(key):"asset_uploaded_123", "images":[
                {(key):"asset_uploaded_123","src":"https://cdn.example/source.png",
                 "derivative":{"asset_id":"asset_derivative_789","url":"https://cdn.example/thumb.png"}},
                {"id":"asset_render_456","url":"https://cdn.example/render.png"}]});
            let mut ids = Vec::new();
            let mut urls = Vec::new();
            collect_asset_ids_from_json(&wrapper, &submitted, &mut ids);
            collect_urls_from_json(&wrapper, false, &submitted, &mut |uri, _| urls.push(uri.to_owned()));
            assert_eq!(ids, ["asset_render_456"]);
            assert_eq!(urls, ["https://cdn.example/render.png"]);
        }
    }

    #[test]
    fn wave16_stdio_mixed_jobs_acknowledgments_and_deadline() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("wave16-poll"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("render.png");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let mock = r#"import json, sys, time
def text(obj):
    return {"type":"text","text":json.dumps(obj)}
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        args = req['params']['arguments']
        with open(sys.argv[2], 'a', newline='') as log: print(name, file=log)
        if name == 'generate':
            result = {"content":[{"type":"text","text":"running model"}, text({"jobs":[
                {"id":"job_A","status":"completed"},{"id":"job_B","status":"queued"}]})]}
        elif name == 'jobs_wait':
            assert args['job_ids'] == ['job_B']
            if sys.argv[3] == 'late':
                time.sleep(2)
                result = {"structuredContent":{"id":"job_B","status":"completed","image_url":sys.argv[1]}}
            else:
                result = {"structuredContent":{"status":"success"}}
                if sys.argv[3] == 'empty':
                    result['structuredContent']['jobs'] = []
        elif name == 'job_get':
            assert args['job_id'] == 'job_B'
            result = {"content":[text({"status":"success"}),text({"image_asset_id":"asset_uploaded_123",
                "images":[{"id":"asset_uploaded_123","derivative":{"asset_id":"asset_bad_123"}},
                          {"id":"asset_render_456"}]})]}
            if sys.argv[3] == 'mixed':
                result = {"structuredContent":{"jobs":[{"id":"job_A","status":"running"},
                    {"id":"job_B","status":"completed","asset_id":"asset_render_456"}]}}
        elif name == 'asset_download':
            assert args['asset_id'] == 'asset_render_456'
            result = {"structuredContent":{"image_asset_id":"asset_uploaded_123","images":[{"id":"asset_render_456","url":sys.argv[1]}]}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        for mode in ["empty", "ack", "mixed", "late"] {
            let log = dir.join(mode);
            let server = serde_json::from_value(json!({
                "id":"studio","name":"Studio","transport":"stdio","command":"python3",
                "args":["-c",mock,format!("file://{}", src.display()),log,mode],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]
            })).unwrap();
            let start = Instant::now();
            let result = invoke_with_poll_timeout(&server, "generate", json!({"image":"asset_uploaded_123"}),
                &dir, &AtomicBool::new(false), |_| {}, Duration::from_millis(if mode == "late" { 500 } else { 4000 }));
            let calls = fs::read_to_string(log).unwrap();
            if mode == "late" {
                assert!(result.is_err_and(|e| e.starts_with("MCP remote job timed out")));
                assert!(start.elapsed() < Duration::from_secs(2));
                assert_eq!(calls, "generate\njobs_wait\n");
            } else {
                assert_eq!(calls, "generate\njobs_wait\njob_get\nasset_download\n");
                assert_eq!(result.unwrap().assets.len(), 1);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave14_pending_jobs_and_submitted_ids_are_not_outputs() {
        let mut submitted = HashSet::new();
        collect_submitted_ids(&json!({"params":{"images":["asset_uploaded_123"]}}), &mut submitted);
        let mut ids = Vec::new();
        for (key, state) in [("job_id","queued"), ("id","pending"), ("task_id","starting"),
            ("prediction_id","processing"), ("id","running"), ("job_id","in_progress"),
            ("id","in-progress"), ("job_id","submitted"), ("task_id","created")] {
            let job = json!({(key):"job_42","state":state,"mimeType":"image/png",
                "src":"https://example.invalid/input.png","image_asset_id":"asset_other_123"});
            let mut progress = RemoteJob::default();
            progress.inspect(&job, false);
            assert_eq!(progress.pending(None).unwrap().0, Some("job_42"));
            collect_urls_from_json(&job, false, &HashSet::new(), &mut |_, _| panic!("queued src"));
            collect_asset_ids_from_json(&job, &submitted, &mut ids);
            assert!(ids.is_empty());
        }
        collect_asset_ids_from_json(&json!({"status":"completed","image_asset_id":"asset_uploaded_123",
            "images":["asset_uploaded_123",{"id":"asset_uploaded_123"},"asset_render_456"]}),
            &submitted, &mut ids);
        assert_eq!(ids, ["asset_render_456"]);
    }

    #[test]
    fn wave15_nested_pending_beats_wrapper_and_excludes_submitted_urls() {
        for nested in [
            json!({"job":{"id":"job_42","status":"running"}}),
            json!({"data":{"state":"queued","job_id":"job_42"}}),
            json!({"result":{"job":{"id":"job_42","state":"processing"}}}),
            json!({"data":{"job":{"id":"job_42","status":"pending"}}}),
            json!({"result":{"status":"starting","task_id":"job_42"}}),
        ] {
            let mut reply = json!({"status":"success","id":"wrapper","type":"image",
                "src":"https://example.invalid/input.png"});
            reply.as_object_mut().unwrap().extend(nested.as_object().unwrap().clone());
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending(None).unwrap().0, Some("job_42"));
            collect_urls_from_json(&reply, false, &HashSet::new(), &mut |_, _| panic!("pending image"));
        }
        let submitted = HashSet::from(["asset_uploaded_123".to_owned()]);
        for field in ["id","asset_id","assetId","image_asset_id","imageAssetId"] {
            let reply = json!({"images":[{(field):"asset_uploaded_123","src":"https://example.invalid/input.png"},
                {"id":"asset_render_456","url":"https://example.invalid/render.png"}]});
            let mut urls = Vec::new();
            collect_urls_from_json(&reply, false, &submitted, &mut |url, _| urls.push(url.to_owned()));
            assert_eq!(urls, ["https://example.invalid/render.png"]);
        }
    }

    #[test]
    fn wave15_stdio_wait_falls_back_to_get_and_unfinished_job_times_out() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-pending"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("input.png");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        args = req['params']['arguments']
        with open(sys.argv[2], 'a', newline='') as log: print(name, file=log)
        result = {"status":"success","type":"image","src":sys.argv[1]}
        if name == 'generate':
            result['job'] = {"id":"job_42","status":"running"}
        elif name == 'jobs_wait':
            assert args['job_ids'] == ['job_42']
            result['data'] = {"job":{"state":"processing"}}
        elif name == 'job_get':
            assert args['job_id'] == 'job_42'
            if sys.argv[3] == 'pending':
                result['result'] = {"job":{"status":"running"}}
            else:
                result = {"status":"completed","images":[{"id":"asset_uploaded_123","src":sys.argv[1]},
                    {"id":"asset_render_456"}]}
        elif name == 'asset_download':
            assert args['asset_id'] == 'asset_render_456'
            result = {"image_url":sys.argv[1]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':{'structuredContent':result}}), flush=True)
"#;
        for mode in ["complete", "pending"] {
            let log = dir.join(mode);
            let server = serde_json::from_value(json!({
                "id":"studio","name":"Studio","transport":"stdio","command":"python3",
                "args":["-c",mock,format!("file://{}", src.display()),log,mode],
                "cachedTools":[{"name":"jobs_wait"},{"name":"job_get"},{"name":"asset_download"}]
            })).unwrap();
            let result = invoke_with_poll_timeout(&server, "generate",
                json!({"images":["asset_uploaded_123"]}), &dir, &AtomicBool::new(false), |_| {},
                Duration::from_secs(2));
            let calls = fs::read_to_string(log).unwrap();
            if mode == "pending" {
                assert_eq!(calls, "generate\njobs_wait\njob_get\n");
                assert_eq!(result.err().unwrap(), "MCP remote job timed out before completion (last status: running)");
            } else {
                assert_eq!(calls, "generate\njobs_wait\njob_get\nasset_download\n");
                assert_eq!(result.unwrap().assets.len(), 1);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave14_stdio_bare_upload_id_and_typed_queued_echo_reach_polling() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-echo"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("canvas.png");
        fs::write(&src, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        args = req['params']['arguments']
        if name == 'upload_asset':
            result = {"id":"asset_upload_123"}
        elif name == 'generate':
            assert args['inputs']['image'] == 'asset_uploaded_123'
            result = {"job_id":"job_42","status":"queued","type":"image","src":"https://example.invalid/input.png","image_asset_id":"asset_uploaded_123"}
        elif name == 'job_get':
            assert args['job_id'] == 'job_42'
            result = {"structuredContent":{"state":"completed","images":["asset_uploaded_123","asset_render_456"]}}
        elif name == 'asset_download':
            assert args['asset_id'] == 'asset_render_456'
            result = {"structuredContent":{"image_url":sys.argv[1]}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let mut server = serde_json::from_value(json!({
            "id":"studio","name":"Studio","transport":"stdio","command":"python3",
            "args":["-c",mock,format!("file://{}", src.display())],
            "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]
        })).unwrap();
        let cancel = AtomicBool::new(false);
        assert_eq!(upload_scenario_asset(&dir, &mut server, &src, None, None, &cancel).unwrap(), "asset_upload_123");
        let mut stages = Vec::new();
        let output = invoke_mcp_tool_with_progress(&dir, &mut server, "generate",
            json!({"inputs":{"image":"asset_uploaded_123"}}), &dir, &cancel, |stage| stages.push(stage)).unwrap();
        assert!(stages.first().is_some_and(|s| s.starts_with("Waiting")), "{stages:?}");
        assert_eq!(output.assets.len(), 1);
        assert_eq!(output.download_attempts, 0);
        assert!(output.warnings.is_empty(), "{:?}", output.warnings);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4_mcp_stdio_polling_extracts_direct_image_uris() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-stdio-poll"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("result.png");
        let png = base64_decode(SAMPLE_PNG_B64).unwrap();
        fs::write(&src, &png).unwrap();
        let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        name = req['params']['name']
        if name == 'generate':
            result = {'content':[{'type':'text','text':json.dumps({'job_id':'job_42','metadata':{'asset_id':'asset_logo_123'}})}]}
        elif name == 'generate_echo':
            result = {'structuredContent':{'job_id':'j1','status':'queued','input_asset_id':'asset_source_123','source_asset_id':'asset_src_456','mask_asset_id':'asset_mask_789','inputs':{'asset_id':'asset_source_123'}}}
        elif name == sys.argv[1]:
            result = {'structuredContent':{'status':'completed','images':[{'download_url':sys.argv[2]}]}}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        for poll in ["jobs_wait", "job_get"] {
            let server = serde_json::from_value(json!({
                "id":"studio","name":"Studio","transport":"stdio","command":"python3",
                "args":["-c",mock,poll,format!("file://{}", src.display())],
                "cachedTools":[{"name":poll}]
            })).unwrap();
            for tool in ["generate", "generate_echo"] {
                let (assets, _) = invoke_mcp_tool(&server, tool, json!({}), &dir).unwrap();
                assert_eq!(assets.len(), 1, "{poll} for {tool}");
                assert_eq!(fs::read(&assets[0].path).unwrap(), png);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave4_mcp_polling_downloads_direct_urls_without_asset_ids() {
        for poll in ["jobs_wait", "job_get"] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = serde_json::from_value(json!({
                "id":"studio", "name":"Studio", "url":format!("{origin}/mcp"),
                "cachedTools":[{"name":poll}]
            })).unwrap();
            let http = thread::spawn(move || {
                // Each exchange initializes a new session before tools/call.
                for expected in ["generate", poll] {
                    for method in ["initialize", "notifications/initialized", "tools/call"] {
                        let (mut stream, _) = listener.accept().unwrap();
                        let req = read_full_http_req(&mut stream);
                        let rpc: Value = serde_json::from_str(req.split_once("\r\n\r\n").unwrap().1).unwrap();
                        assert_eq!(rpc["method"], method);
                        let mut result = json!({});
                        if method == "tools/call" {
                            assert_eq!(rpc["params"]["name"], expected);
                            result = match expected {
                                "generate" => json!({"structuredContent":{"job_id":"job_abc"}}),
                                "job_get" => json!({"structuredContent":{"job":{"status":"completed"},
                                    "images":[{"download_url":format!("{origin}/result")}]}}),
                                _ => json!({"content":[{"type":"text","text":json!({
                                    "jobs":[{"status":"done","image_url":format!("{origin}/result")}]
                                }).to_string()}]}),
                            };
                        }
                        let body = json!({"jsonrpc":"2.0","id":rpc["id"],"result":result}).to_string();
                        write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                    }
                }
                let (mut stream, _) = listener.accept().unwrap();
                assert!(read_full_http_req(&mut stream).starts_with("GET /result "));
                let png = base64_decode(SAMPLE_PNG_B64).unwrap();
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", png.len()).unwrap();
                stream.write_all(&png).unwrap();
            });
            let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-poll"));
            fs::create_dir_all(&dir).unwrap();
            let (assets, _) = invoke_mcp_tool(&server, "generate", json!({}), &dir).unwrap();
            assert_eq!(assets.len(), 1, "{poll}");
            assert_eq!(fs::read(&assets[0].path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
            http.join().unwrap();
            fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn untyped_image_urls_are_collected_even_with_query_or_fragment() {
        for url in ["https://example.com/render.png", "https://example.com/render.JPEG?q=1#thumb",
                    "https://example.com/render.jpg#xyz", "https://example.com/render.webp"] {
            let result = json!({"structuredContent":{"url":url, "link":"https://example.com/info?ref=.png"}});
            let mut images = Vec::new();
            collect_urls_from_json(&result["structuredContent"], false, &HashSet::new(), &mut |uri, image| {
                if image { images.push(uri.to_owned()); }
            });
            assert_eq!(images, [url]);
        }
    }

    #[test]
    fn output_context_ignores_metadata_asset_ids_while_polling() {
        let result = json!({"structuredContent":{"job_id":"j1","metadata":{"asset_id":"asset_logo_123"}}});
        let mut ids = Vec::new();
        collect_asset_ids_from_json(&result["structuredContent"], &HashSet::new(), &mut ids);
        assert!(ids.is_empty());
        collect_asset_ids_from_json(&json!({"outputs":[{"asset_id":"asset_render_123"}],
            "_links":{"asset_id":"asset_logo_456"},"provider":{"assets":["asset_logo_789"]}}), &HashSet::new(), &mut ids);
        assert_eq!(ids, ["asset_render_123"]);
    }

    #[test]
    fn output_context_ignores_echoed_inputs_while_polling() {
        let result = json!({"structuredContent":{"job_id":"j1","status":"queued",
            "inputs":{"asset_id":"asset_source_123"}}});
        let mut ids = Vec::new();
        collect_asset_ids_from_json(&result["structuredContent"], &HashSet::new(), &mut ids);
        assert!(ids.is_empty());
        for field in ["input", "inputs", "param", "params", "parameter", "parameters",
                      "request", "requests", "source", "sources", "prompt", "prompts",
                      "args", "arguments", "config"] {
            let payload = json!({(field):{"asset_id":"asset_source_123","url":"https://cdn.example/source.png"}});
            collect_asset_ids_from_json(&payload, &HashSet::new(), &mut ids);
            assert!(ids.is_empty(), "{field}");
            collect_urls_from_json(&payload, false, &HashSet::new(), &mut |_, _| panic!("echoed URL in {field}"));
        }
    }

    #[test]
    fn wave13_asset_ids_distinguish_generation_outputs_from_uploads_and_echoes() {
        for key in ["image_asset_id", "imageAssetIds", "output_asset_id", "resultAssetId",
                    "generatedAssetId", "outputs", "assets", "images", "results", "items", "generated"] {
            let id = "asset_render_123";
            let value = if key.ends_with("id") || key.ends_with("Id") { json!(id) } else { json!([id]) };
            assert_eq!(find_asset_id_in_json(&json!({(key):value}), AssetContext::Generation).as_deref(),
                Some(id), "{key}");
        }
        let data = json!({"data":["asset_render_123"]});
        assert!(find_asset_id_in_json(&data, AssetContext::Generation).is_none());
        assert_eq!(find_asset_id_in_json(&json!({"output":data}), AssetContext::Generation).as_deref(),
            Some("asset_render_123"));
        let upload = json!({"id":"asset_upload_123"});
        assert_eq!(find_asset_id_in_json(&upload, AssetContext::Upload).as_deref(), Some("asset_upload_123"));
        assert!(find_asset_id_in_json(&upload, AssetContext::Generation).is_none());
        for key in ["input_asset_id", "source_asset_id", "mask_asset_id", "reference_asset_id"] {
            assert!(find_asset_id_in_json(&json!({(key):"asset_input_123"}), AssetContext::Generation).is_none());
        }
    }

    #[test]
    fn output_context_queued_input_ids_do_not_stop_polling() {
        let queued = json!({"job_id":"j1","status":"queued","input_asset_id":"asset_source_123",
            "source_asset_id":"asset_src_456","mask_asset_id":"asset_mask_789"});
        let mut ids = Vec::new();
        collect_asset_ids_from_json(&queued, &HashSet::new(), &mut ids);
        assert!(ids.is_empty(), "{ids:?}");
        for prefix in ["input", "source", "src", "original", "reference", "mask", "init", "prompt",
                       "control", "base", "parent", "template", "logo", "brand", "avatar", "icon",
                       "user", "account", "metadata"] {
            let key = format!("{prefix}_images");
            collect_asset_ids_from_json(&json!({(key):[{"asset_id":"asset_not_output"}]}), &HashSet::new(), &mut ids);
            assert!(ids.is_empty(), "{prefix}: {ids:?}");
        }
        collect_asset_ids_from_json(&json!({
            "id":"asset_job_123", "note":"asset_text_123", "referenceImages":[{"id":"asset_ref_123",
                "asset_id":"asset_ref_456"}], "original":{"assetId":"asset_original"},
            "outputs":[{"id":"asset_final_123","parent_asset_id":"asset_input_123"}],
            "generatedAssetIds":["asset_final_456"], "result_asset_id":"asset_final_789"
        }), &HashSet::new(), &mut ids);
        ids.sort();
        assert_eq!(ids, ["asset_final_123","asset_final_456","asset_final_789"]);
    }

    #[test]
    fn output_context_decodes_only_image_data_uris_in_json_text() {
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-data-uri"));
        fs::create_dir_all(&dir).unwrap();
        let uri = format!("data:image/png;base64,{SAMPLE_PNG_B64}");
        for (text, expected) in [
            (json!(uri).to_string(), 1),
            (json!([uri]).to_string(), 1),
            (json!([uri, {"metadata":{"logo":uri}}]).to_string(), 1),
            (json!({"job_id":"j1","metadata":{"logo":uri}}).to_string(), 0),
            (json!({"inputs":{"url":uri}}).to_string(), 0),
            (json!({"url":uri}).to_string(), 1),
            (json!({"outputs":[{"metadata":{"image_url":uri},"description":uri}]}).to_string(), 0),
            (json!({"images":[{"url":uri}]}).to_string(), 1),
            (format!("Rendered image ({uri})"), 1),
        ] {
            let mut output = McpToolOutput::default();
            extract_assets_from_text(&text, &dir, &server, &mut SeenUrls::new(), &HashSet::new(), &mut output, None);
            assert_eq!(output.assets.len(), expected, "{text}");
            assert!(output.warnings.is_empty());
            assert_eq!(output.download_attempts, 0);
        }
        for field in ["mask", "reference", "original", "input", "source", "src", "request", "prompt"] {
            let queued = json!({"job_id":"job_42","status":"queued",
                (field):{"url":uri,"asset_id":"asset_echo_123"}});
            let mut output = McpToolOutput::default();
            extract_result_assets(&json!({"structuredContent":queued}), &dir, &server, &HashSet::new(), &mut output);
            assert!(output.assets.is_empty() && !output.image_expected && output.download_attempts == 0);
            assert!(find_asset_id_in_json(&queued, AssetContext::Generation).is_none());
        }
        // Top-level string "src" echo on a queued job must not suppress polling,
        // while {"image":{"src":uri}} remains a valid output image.
        {
            let queued_src = json!({"job_id":"job_42","status":"queued","src":uri});
            let mut output = McpToolOutput::default();
            extract_result_assets(&json!({"structuredContent":queued_src}), &dir, &server, &HashSet::new(), &mut output);
            assert!(output.assets.is_empty() && !output.image_expected && output.download_attempts == 0);
        }
        for root in [json!(uri), json!([uri, {"metadata":{"logo":uri}}]), json!({"image":{"src":uri}}),
                     json!({"output":{"url":uri}}), json!({"images":[{"url":uri}]})] {
            let mut output = McpToolOutput::default();
            extract_result_assets(&json!({"structuredContent":root}), &dir, &server, &HashSet::new(), &mut output);
            assert_eq!(output.assets.len(), 1);
            assert!(output.warnings.is_empty());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn output_context_allows_download_links_without_promoting_info_links() {
        let url = "https://cdn.example/render.png";
        let result = json!({"structuredContent":{"outputs":[{"links":{"download_url":url}}]}});
        let mut downloads = Vec::new();
        collect_urls_from_json(&result["structuredContent"], false, &HashSet::new(), &mut |uri, image| {
            downloads.push((uri.to_owned(), image));
        });
        assert_eq!(downloads, [(url.to_owned(), true)]);
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        for info in [
            json!({"structuredContent":{"images":[{"links":{"href":"http://example.com/info"}}]}}),
            json!({"structuredContent":{"type":"image","links":{"download_url":"http://example.com/logo.png"}}}),
        ] {
            let mut output = McpToolOutput::default();
            extract_result_assets(&info, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
            assert_eq!(output.download_attempts, 0);
            assert!(output.warnings.is_empty() && output.assets.is_empty() && !output.image_expected);
        }
    }

    #[test]
    fn metadata_images_do_not_short_circuit_pending_job_polling() {
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        let logo = "https://cdn.example/logo.png";
        for result in [
            json!({"structuredContent":{"job_id":"j1","metadata":{"url":logo}}}),
            json!({"structuredContent":{"job_id":"j1","_links":[{"image_url":logo}],
                "provider":{"branding":{"images":[logo]}},"DEBUG":[{"type":"image","url":logo}]}}),
        ] {
            let mut output = McpToolOutput::default();
            extract_result_assets(&result, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
            assert_eq!(output.download_attempts, 0);
            assert!(output.assets.is_empty());
            assert!(!output.image_expected);
        }
    }

    #[test]
    fn metadata_links_in_structured_and_json_text_results_never_fetch_or_warn() {
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        // This destination fails validation without making a network connection.
        // Count calls at the download boundary, including rejected attempts.
        let uri = "http://example.com/meta.png";
        let meta = json!({"type":"image","custom_metadata_link":uri});
        for result in [
            json!({"structuredContent":{"images":[{"metadata":{"url":"http://example.com/info"},
                "debug":[{"href":"http://example.com/log"}], "links":{"href":"http://example.com/info"}}]}}),
            json!({"structuredContent":meta}),
            json!({"content":[{"type":"text","text":meta.to_string()}]}),
        ] {
            let mut output = McpToolOutput::default();
            extract_result_assets(&result, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
            assert_eq!(output.download_attempts, 0);
            assert!(output.warnings.is_empty() && output.assets.is_empty() && !output.image_expected);
        }
        let mut control = McpToolOutput::default();
        extract_result_assets(&json!({"structuredContent":{"image_url":uri}}),
                              &std::env::temp_dir(), &server, &HashSet::new(), &mut control);
        assert_eq!(control.download_attempts, 1);
        assert_eq!(control.warnings.len(), 1);
    }

    #[test]
    fn wave3c_mcp_extensionless_image_http_401_fails_job() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":format!("{origin}/mcp")
        })).unwrap();
        let http = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_full_http_req(&mut stream);
            assert!(request.starts_with("GET /asset/abc?signature=private "));
            stream.write_all(b"HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let result = json!({"structuredContent":{"images":[{"download_url":format!("{origin}/asset/abc?signature=private")}]}});
        let mut output = McpToolOutput::default();
        extract_result_assets(&result, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
        assert!(output.image_expected);
        let mut job = running_image_job();
        job.finish_tool(output);
        assert_eq!(job.state, "failed");
        assert_eq!(job.error.as_deref(), Some("Image download failed: HTTP 401"));
        http.join().unwrap();
    }

    #[test]
    fn wave3c_mcp_structured_image_intent_survives_arrays_text_and_deduplication() {
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        // Unconfigured HTTP destinations fail validation without opening a socket.
        let uri = "http://example.com/asset/abc?signature=private";
        for result in [
            json!({"image_url":uri}),
            json!({"structuredContent":{"image_url":uri}}),
            json!({"structuredContent":{"imageUrl":uri}}),
            json!({"structuredContent":{"output_url":uri}}),
            json!({"structuredContent":{"outputUrl":uri}}),
            json!({"structuredContent":{"file_url":uri}}),
            json!({"structuredContent":{"images":[uri]}}),
            json!({"structuredContent":{"images":[{"download_url":uri}]}}),
            json!({"structuredContent":{"images":[{"payload":{"href":uri}}]}}),
            json!({"structuredContent":{"outputs":[{"src":uri}]}}),
            json!({"structuredContent":{"outputs":[{"url":uri}]}}),
            json!({"content":[{"type":"resource","resource":{"uri":uri,"mimeType":"image/png"}}]}),
            json!({"content":[{"type":"resource_link","uri":uri,"mimeType":"image/png"}]}),
            json!({"content":[{"type":"text","text":json!({"image":{"url":uri}}).to_string()}]}),
            json!({"content":[{"type":"text","text":uri}],"structuredContent":{"asset_url":uri}}),
        ] {
            let mut output = McpToolOutput::default();
            extract_result_assets(&result, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
            assert!(output.image_expected, "{result}");
            assert_eq!(output.warnings.len(), 1);
            let mut job = running_image_job();
            job.finish_tool(output);
            assert_eq!(job.state, "failed");
            assert_eq!(job.error.as_ref(), job.warnings.first());
        }
        let mut output = McpToolOutput::default();
        let result = json!({"content":[{"type":"text","text":"See https://docs.example.com/guide"}],
            "structuredContent":{"images":[{"documentation":{"url":uri},"docs":uri,"help":uri,
                "website":uri,"homepage":uri,"terms":uri,"privacy":uri,"error_url":uri}]}});
        extract_result_assets(&result, &std::env::temp_dir(), &server, &HashSet::new(), &mut output);
        assert!(!output.image_expected);
        let mut job = running_image_job();
        job.finish_tool(output);
        assert_eq!(job.state, "completed");
        assert!(job.error.is_none());
    }

    #[test]
    fn wave3b_mcp_failed_download_reaches_job_and_preserves_partial_results() {
        let server: McpServerConfig = serde_json::from_value(json!({
            "id":"image", "name":"Image", "url":"https://studio.example/mcp"
        })).unwrap();
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-download-error"));
        fs::create_dir_all(&dir).unwrap();
        // This URL is rejected during outbound validation, before any socket is opened.
        let uri = "http://127.0.0.1:8111/missing.png?signature=private";
        for partial in [false, true] {
            let mut result = json!({"content":[{"type":"resource","resource":{"uri":uri,"mimeType":"image/png"}}],
                "structuredContent":{"image_url":uri}});
            if partial {
                result["content"].as_array_mut().unwrap().push(json!({
                    "type":"image", "data":SAMPLE_PNG_B64, "mimeType":"image/png"
                }));
            }
            let mut output = McpToolOutput::default();
            extract_result_assets(&result, &dir, &server, &HashSet::new(), &mut output);
            let mut job = running_image_job();
            assert!(job.warnings.is_empty());
            job.finish_tool(output);
            assert_eq!(job.warnings.len(), 1);
            assert!(job.warnings[0].contains("Image download failed"));
            assert!(job.warnings[0].contains("configured local service"));
            assert!(!job.warnings[0].contains("private"));
            assert_eq!(serde_json::to_value(&job).unwrap()["warnings"][0], job.warnings[0]);
            if partial {
                assert_eq!(job.state, "completed");
                assert_eq!(job.assets.len(), 1);
                assert!(job.error.is_none());
            } else {
                assert_eq!(job.state, "failed");
                assert_eq!(job.error.as_ref(), job.warnings.first());
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3_mcp_redirects_and_cross_host_urls_block_internal_ips() {
        use ureq::Resolver;
        for host in [
            "192.168.1.50", "100.64.1.2", "172.17.0.2", "169.254.169.254", "127.0.0.1",
            "[64:ff9b::10.0.0.1]", "[64:ff9b:1::1]", "[2002:0a00:0001::1]", "[::10.0.0.1]",
            "[::ffff:127.0.0.1]", "[::1]", "[fd00::1]", "[fe80::1]",
        ] {
            let url = format!("https://{host}/image");
            assert!(outbound_agent(&url, None).is_err());
            for server in [None, Some("https://studio.lan/mcp")] {
                assert!(validate_outbound_fetch_url(&url, server).is_err(), "{url}");
                let (_, dns) = validate_outbound_fetch_url("https://cdn.example/image", server).unwrap();
                assert!(dns.checked_addrs("cdn.example:443", vec![format!("{host}:443").parse().unwrap()]).is_err());
            }
            assert!(McpResolver::default().resolve(&format!("{host}:443")).is_err());
        }
        assert!(validate_outbound_fetch_url("http://cdn.example/image", Some("http://studio.lan")).is_err());
        assert!(validate_outbound_fetch_url("https://cdn.example/image", Some("http://studio.lan")).is_ok());
        assert!(validate_sse_post_endpoint("http://studio.lan/sse", "http://other.lan/messages").is_err());
    }

    #[test]
    fn mcp_resolver_rejects_private_and_mixed_answers_before_connecting() {
        use ureq::Resolver;
        let remote = McpResolver::default();
        let local = McpResolver { allowed_server_authority: Some("localhost:80".into()), require_lan: true };
        for target in ["10.0.0.1:443", "169.254.169.254:80", "[fe80::1]:443",
            "[fd00::1]:443", "[::ffff:192.168.1.1]:443"] {
            for resolver in [&remote, &local] {
                assert_eq!(resolver.resolve(target).unwrap_err().kind(), io::ErrorKind::PermissionDenied);
            }
        }
        for target in ["127.0.0.1:80", "[::1]:80"] {
            assert!(remote.resolve(target).is_err());
            assert!(local.resolve(target).is_err());
            let url = format!("http://{target}/mcp");
            let (_, direct) = validate_outbound_fetch_url(&url, Some(&url)).unwrap();
            assert_eq!(direct.resolve(target).unwrap(), [target.parse::<SocketAddr>().unwrap()]);
        }
        let loopbacks = vec!["[::1]:80".parse().unwrap(), "127.0.0.1:80".parse().unwrap()];
        assert!(remote.checked_addrs("localhost:80", loopbacks.clone()).is_err());
        assert_eq!(local.checked_addrs("localhost:80", loopbacks.clone()).unwrap(), loopbacks);
        let public = "8.8.8.8:443".parse().unwrap();
        assert_eq!(remote.resolve("8.8.8.8:443").unwrap(), [public]);
        for unsafe_addr in ["192.168.1.1:443", "127.0.0.1:443"] {
            let mixed = vec![public, unsafe_addr.parse().unwrap()];
            assert!(local.checked_addrs("public.example:443", mixed).is_err());
        }
        let err = outbound_agent("https://example.org", None).unwrap().build().get("http://127.0.0.1:80").call().unwrap_err();
        assert_eq!(err.kind(), ureq::ErrorKind::Dns);
    }

    #[test]
    fn mcp_security_blocks_cross_origin_sse_ssrf_ips_remote_file_reads_and_chunks_large_keychain_blobs() {
        // 1. Legacy SSE endpoint must enforce exact same origin + same scheme
        assert!(validate_sse_post_endpoint(
            "https://mcp.example.com/sse",
            "https://mcp.example.com/messages?session=1"
        )
        .is_ok());
        assert!(
            validate_sse_post_endpoint(
                "https://mcp.example.com/sse",
                "https://attacker.evil.com/steal"
            )
            .is_err(),
            "cross-origin SSE endpoint must be rejected"
        );
        assert!(
            validate_sse_post_endpoint(
                "https://mcp.example.com/sse",
                "http://mcp.example.com/messages"
            )
            .is_err(),
            "HTTPS->HTTP downgrade on SSE endpoint must be rejected"
        );

        // 2. SSRF guard blocks cloud metadata, RFC1918, CGNAT, IPv6 ULA/link-local, IPv4-mapped IPv6, and disallowed loopback
        for blocked in [
            "169.254.169.254",
            "10.0.0.1",
            "172.16.0.5",
            "192.168.1.1",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:169.254.169.254",
            "::ffff:127.0.0.1",
        ] {
            let ip: IpAddr = blocked.parse().unwrap();
            assert!(
                is_blocked_ssrf_ip(ip, false),
                "expected SSRF guard to block {blocked} when allow_loopback=false"
            );
        }
        assert!(!is_blocked_ssrf_ip("127.0.0.1".parse().unwrap(), true));
        assert!(!is_blocked_ssrf_ip("8.8.8.8".parse().unwrap(), false));
        assert!(validate_outbound_fetch_url("http://169.254.169.254/latest/meta-data/", None).is_err());
        assert!(validate_outbound_fetch_url("https://169.254.169.254/latest/meta-data/", None).is_err());
        assert!(validate_outbound_fetch_url("http://127.0.0.1:47321/mcp", None).is_err());
        assert!(validate_outbound_fetch_url("http://127.0.0.1:47321/mcp", Some("http://127.0.0.1:47321")).is_ok());

        // 3. Remote HTTP MCP server must NEVER be able to read local image files via file:// or /path
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-sec10"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let secret_png = tmp.join("private.png");
        let img = image::RgbaImage::from_pixel(4, 4, image::Rgba([255, 0, 0, 255]));
        img.save(&secret_png).unwrap();

        let job_remote = tmp.join("job-remote");
        let job_stdio = tmp.join("job-stdio");
        fs::create_dir_all(&job_remote).unwrap();
        fs::create_dir_all(&job_stdio).unwrap();

        let result_val = json!({
            "content": [
                {
                    "type": "resource",
                    "resource": { "uri": format!("file://{}", secret_png.display()) }
                },
                {
                    "type": "text",
                    "text": json!({ "image_path": secret_png.to_string_lossy() }).to_string()
                }
            ]
        });
        let mut server: McpServerConfig = serde_json::from_value(json!({
            "id":"test", "name":"Test", "url":"https://studio.example/mcp"
        })).unwrap();
        let mut remote = McpToolOutput::default();
        extract_result_assets(&result_val, &job_remote, &server, &HashSet::new(), &mut remote);
        assert!(
            remote.assets.is_empty(),
            "remote HTTP MCP server must not read local files, got {:?}", remote.assets
        );
        server.transport = "stdio".into();
        let mut stdio = McpToolOutput::default();
        extract_result_assets(&result_val, &job_stdio, &server, &HashSet::new(), &mut stdio);
        assert_eq!(stdio.assets.len(), 2, "local stdio MCP server should still read local image outputs");

        // 4. Chunked keychain roundtrip for >2,560-byte OAuth JWT bundles (Windows Credential Manager cap)
        let big_oauth_blob = format!("{{\"accessToken\":\"{}\",\"refreshToken\":\"{}\"}}", "x".repeat(2400), "y".repeat(2400));
        assert!(big_oauth_blob.len() > 4800);
        let acct = crate::unique_work_stem("nc-test-chunk");
        assert!(os_keychain_write(&acct, &big_oauth_blob));
        assert_eq!(os_keychain_read(&acct), KeychainRead::Found(big_oauth_blob.clone()));
        os_keychain_delete(&acct);
        assert_eq!(os_keychain_read(&acct), KeychainRead::NotFound);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn stdio_mcp_env_does_not_leak_parent_shell_secrets() {
        let secret_key = "NEURALCHROMA_TEST_PARENT_LEAK_GUARD";
        std::env::set_var(secret_key, "super-secret-shell-token");
        let tmp = std::env::temp_dir().join(crate::unique_work_stem("neuralchroma-stdio-env"));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let script = tmp.join("env_mcp.py");
        fs::write(
            &script,
            r#"import json, os, sys
for line in sys.stdin:
    req = json.loads(line)
    rid = req.get("id")
    m = req.get("method")
    if m == "initialize":
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"envcheck","version":"1.0"}}}))
        sys.stdout.flush()
    elif m == "tools/call":
        res = {
            "leakedParent": os.environ.get("NEURALCHROMA_TEST_PARENT_LEAK_GUARD"),
            "explicitEnv": os.environ.get("MCP_EXPLICIT_KEY"),
        }
        print(json.dumps({"jsonrpc":"2.0","id":rid,"result":{"content":[{"type":"text","text":json.dumps(res)}]}}))
        sys.stdout.flush()
        break
"#,
        )
        .unwrap();

        let mut env_map = HashMap::new();
        env_map.insert("MCP_EXPLICIT_KEY".to_string(), "allowed-explicit-val".to_string());
        let srv = McpServerConfig {
            id: "envcheck".to_string(),
            name: "Env Check".to_string(),
            provider_hint: "custom".to_string(),
            transport: "stdio".to_string(),
            enabled: true,
            command: "python3".to_string(),
            args: vec![script.to_string_lossy().to_string()],
            env: env_map,
            url: String::new(),
            headers: HashMap::new(),
            oauth: None,
            timeout_seconds: 30,
            cached_tools: Vec::new(),
            last_connected_ms: None,
            last_server_info: None,
            last_error: None,
            allow_private_network: false,
        };
        let (_info, val) = run_stdio_exchange(&srv, "tools/call", json!({"name":"check","arguments":{}}), None)
            .expect("stdio env check");
        std::env::remove_var(secret_key);
        let text = extract_plain_text(&val);
        let parsed: Value = serde_json::from_str(&text).unwrap();
        assert!(
            parsed["leakedParent"].is_null(),
            "parent shell secret leaked into stdio MCP subprocess: {parsed:?}"
        );
        assert_eq!(parsed["explicitEnv"], json!("allowed-explicit-val"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn wave6_private_network_opt_in_and_nested_url_allowlist() {
        // 1. Corporate internal DNS (https://mcp.corp.example.com/mcp -> 10.0.0.5) is blocked by default,
        //    allowed ONLY when allow_private_network = true on that server!
        let corp = "https://mcp.corp.example.com/mcp";
        let (_, default_res) = validate_outbound_fetch_url_ex(corp, Some(corp), false).unwrap();
        assert!(default_res.check_ip("mcp.corp.example.com:443", IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 0, 5))).is_err());
        let (_, opt_in_res) = validate_outbound_fetch_url_ex(corp, Some(corp), true).unwrap();
        assert!(opt_in_res.check_ip("mcp.corp.example.com:443", IpAddr::V4(std::net::Ipv4Addr::new(10, 0, 0, 5))).is_ok());
        // HTTPS private server MUST NOT downgrade to cleartext HTTP on the same host (e.g., OAuth token endpoint)!
        assert!(validate_outbound_fetch_url_ex("https://mcp.corp.example.com:8443/oauth/token", Some(corp), true).is_ok());
        assert!(validate_outbound_fetch_url_ex("http://mcp.corp.example.com:8080/oauth/token", Some(corp), true).is_err());

        // 2. Self-hosted OAuth on another port of the same LAN host is blocked by default,
        //    allowed when allow_private_network = true (still NEVER allows arbitrary other hosts!).
        let lan_srv = "http://192.168.1.50:8188/mcp";
        let lan_oauth = "http://192.168.1.50:8080/oauth/token";
        assert!(validate_outbound_fetch_url_ex(lan_oauth, Some(lan_srv), false).is_err());
        assert!(validate_outbound_fetch_url_ex(lan_oauth, Some(lan_srv), true).is_ok());
        assert!(validate_outbound_fetch_url_ex("http://192.168.1.99:8080/oauth/token", Some(lan_srv), true).is_err());

        // 3. Nested non-image metadata URLs (billing_url, webhook_url, status_url) inside image results
        //    MUST NOT be collected as expected images!
        let payload = json!({
            "type": "image",
            "download_url": "https://cdn.example.com/out/123",
            "billing_url": "https://billing.example.com/invoice/1",
            "webhook_url": "https://hooks.example.com/cb",
            "status_url": "https://api.example.com/jobs/1",
            "custom_metadata_link": "https://api.example.com/info"
        });
        let mut urls: Vec<(String, bool)> = Vec::new();
        collect_urls_from_json(&payload, false, &HashSet::new(), &mut |u, img| urls.push((u.to_string(), img)));
        assert!(urls.iter().any(|(u, img)| u == "https://cdn.example.com/out/123" && *img));
        assert!(!urls.iter().any(|(u, _)| u.contains("billing.example.com")));
        assert!(!urls.iter().any(|(u, _)| u.contains("hooks.example.com")));
        assert!(!urls.iter().any(|(u, _)| u.contains("api.example.com/jobs")));
        assert!(!urls.iter().any(|(u, img)| u.contains("api.example.com/info") && *img));
    }

    fn round9_url_cases(origin: &str) -> Vec<(Value, Vec<&'static str>)> {
        let one = format!("{origin}/one.png");
        let two = format!("{origin}/two.png");
        let side = format!("{origin}/side.png");
        let mut cases = vec![
            (json!({"output":[one],"urls":{"cancel":side,"get":side,"web":side,"stream":side}}), vec!["/one.png"]),
            (json!({"image_url":one,"delete_url":side,"share":side,"next":side,"webhook":side,
                "upgrade":side,"report_url":side}), vec!["/one.png"]),
            (json!({"image_url":one,"thumbnail":side,"preview":side,"download":format!("{one}?dl=1")}), vec!["/one.png"]),
            (json!({"image":one,"watermark":side,"depth_map":side,"nsfw_mask":side,"style_reference":side}), vec!["/one.png"]),
            (json!({"before":side,"after":one}), vec!["/one.png"]),
            (json!({"models":[{"image_url":side,"cover":side}]}), vec![]),
            (json!({"images":[one,two]}), vec!["/one.png","/two.png"]),
            (json!({"urls":[one,two]}), vec!["/one.png","/two.png"]),
            (json!({"thumbnail":{"url":side}}), vec![]),
            (json!({"image":{"thumbnail":side}}), vec![]),
            (json!({"image_url":one,"thumbnail":side}), vec!["/one.png"]),
            (json!({"results":[{"image_url":one},{"image_url":two}]}), vec!["/one.png","/two.png"]),
            (json!({"output":one,"other":side,"links":{"download_url":side}}), vec!["/one.png"]),
            (json!({"one":format!("{origin}/x"),"two":format!("{origin}/y")}), vec![]),
            (json!({"custom":format!("{origin}/x")}), vec![]),
            (json!({"custom":one,"two":format!("{origin}/y")}), vec!["/one.png"]),
        ];
        for key in ["cancel", "delete", "get", "stream", "web", "share", "next", "prev", "webhook",
            "callback", "upgrade", "report", "revoke", "retry", "poll", "status", "response_url",
            "reportUrl", "delete_url", "models", "presets", "styles", "templates", "before", "mask",
            "watermark", "nsfw_mask", "reference", "style_reference", "cover", "logo", "avatar",
            "icon", "banner", "preview", "thumbnail_url", "depth_map", "normal_map", "outputPreviewUrl"] {
            let expected = match key {
                "before" | "mask" | "cover" | "preview" | "thumbnail_url" | "depth_map" | "normal_map" => vec!["/side.png"],
                _ => vec![],
            };
            cases.push((json!({(key):side}), expected));
            cases.push((json!({"image":{"url":one,(key):{"url":side}}}), vec!["/one.png"]));
        }
        for key in ["result_image", "generated_image", "output_image", "edited_image", "refined_image",
            "download", "public_url", "image_uri", "result", "url", "view_url", "download_link",
            "blob_url", "custom_picture", "artifact", "render", "output_url"] {
            cases.push((json!({(key):format!("{origin}/render")}), vec!["/render"]));
        }
        cases
    }

    #[test]
    fn round9_selects_only_result_urls_before_download() {
        let origin = "https://example.invalid";
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","url":origin})).unwrap();
        for (value, paths) in round9_url_cases(origin) {
            let mut slots = Vec::new();
            collect_ordered_slots(&json!({"structuredContent":value}), &[], Path::new("."), &server,
                &HashSet::new(), &mut SeenUrls::new(), &mut HashSet::new(), true,
                &mut McpToolOutput::default(), &mut slots, &mut 0, 8);
            let selected: Vec<_> = slots.into_iter().map(|slot| match slot {
                OrderedSlot::RemoteUrl { url, .. } => url,
                _ => panic!("unexpected output for {value}"),
            }).collect();
            assert_eq!(selected, paths.iter().map(|p| format!("{origin}{p}")).collect::<Vec<_>>(), "{value}");
            assert_eq!(object_has_direct_output(&value, &HashSet::new(), &HashSet::new()), !paths.is_empty(), "{value}");
        }
    }

    fn round9_stdio(dir: &Path, args: Value, reply: Value) -> Result<McpToolOutput, String> {
        let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = json.loads(sys.argv[1]) if req['method'] == 'tools/call' else {}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,reply.to_string()]})).unwrap();
        invoke_with_poll_timeout(&server, "generate", args, dir, &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
    }

    #[test]
    fn round9_partial_variants_error_lists_sentinels_and_captions() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("round9-replies"));
        fs::create_dir_all(&dir).unwrap();
        let image = format!("data:image/png;base64,{SAMPLE_PNG_B64}");
        let variants = json!({"results":[{"image_url":image},{"error":"variant 2 failed",
            "image_url":"https://example.invalid/rejected.png"}]});
        for reply in [json!({"structuredContent":variants}), json!({"content":[{"type":"text","text":variants.to_string()}]})] {
            let out = round9_stdio(&dir, json!({}), reply).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(out.download_attempts, 0);
            assert_eq!(out.warnings, ["Partial failure: variant 2 failed"]);
        }
        NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
            assert_eq!(url, "https://example.invalid/success.png");
            base64_decode(SAMPLE_PNG_B64)
        }));
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{"results":[
            {"image_url":"https://example.invalid/success.png","download":"https://example.invalid/duplicate.png"},
            {"error":"variant 2 failed", "image_url":"https://example.invalid/rejected.png"}
        ]}})).unwrap();
        assert_eq!(out.assets.len(), 1);
        assert_eq!(out.download_attempts, 1);
        assert_eq!(out.warnings, ["Partial failure: variant 2 failed"]);
        for sentinel in ["none", " NULL ", "nil", "Ok", "false", "0", "no error", "n/a"] {
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{
                "error":sentinel,"errors":[],"image_url":image}})).unwrap();
            assert_eq!(out.assets.len(), 1, "{sentinel}");
            assert!(out.warnings.is_empty());
        }
        for errors in [json!(["bad prompt"]), json!([{"message":"bad prompt"}]), json!([{"error":{"detail":"bad prompt"}}])] {
            let err = round9_stdio(&dir, json!({}), json!({"structuredContent":{"errors":errors}})).unwrap_err();
            assert!(err.contains("bad prompt"), "{err}");
        }
        for field in ["caption", "description", "text", "summary", "answer", "output_text"] {
            let value = json!({(field):"An autumn sunset"});
            for reply in [json!({"structuredContent":value}), json!({"content":[{"type":"text","text":value.to_string()}]})] {
                let out = round9_stdio(&dir, json!({}), reply).unwrap();
                assert_eq!(out.text_output, "An autumn sunset");
                assert!(out.warnings.is_empty());
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round9_stdio_prose_in_place_and_suppressed_echo_warnings() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("round9-prose"));
        fs::create_dir_all(&dir).unwrap();
        for file in ["image.png", "my photo.png"] {
            let path = dir.join(file);
            let bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
            fs::write(&path, &bytes).unwrap();
            let reply = json!({"content":[{"type":"text","text":format!("Edited {} in place.",path.display())}]});
            let out = round9_stdio(&dir, json!({"image_path":path}), reply).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), bytes);
            assert!(out.warnings.is_empty());
        }
        for input in [dir.join("image.png").to_string_lossy().to_string(), "https://example.invalid/input.png".into()] {
            let out = round9_stdio(&dir, json!({"input":input}),
                json!({"content":[{"type":"text","text":format!("Received {input}")}]})).unwrap();
            assert!(out.assets.is_empty() && out.download_attempts == 0);
            assert!(out.warnings.iter().any(|w| w.contains("no new image")));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    fn round10_selected_urls(reply: Value, inputs: &[&str]) -> Vec<String> {
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","url":"https://example.invalid"})).unwrap();
        let mut slots = Vec::new();
        let mut submitted = HashSet::new();
        collect_submitted_uris(&json!(inputs), &mut submitted);
        collect_ordered_slots_with_uris(&reply, None, &[], Path::new("."), &server,
            &HashSet::new(), &submitted, &HashSet::new(), &mut SeenUrls::new(), &mut HashSet::new(),
            true, &mut McpToolOutput::default(), &mut slots, &mut 0, 8);
        slots.into_iter().filter_map(|slot| match slot {
            OrderedSlot::RemoteUrl { url, .. } => Some(url),
            _ => None,
        }).collect()
    }

    #[test]
    fn plural_secondaries_are_deferred_as_a_group() {
        let a = "https://cdn.example/a.png";
        let b = "https://cdn.example/b.png";
        let main = "https://cdn.example/main.png";
        for key in ["masks", "thumbnails", "previews", "depth_maps", "normal_maps", "covers", "watermarks", "thumbs"] {
            let side = json!({"status":"completed",(key):[a,b]});
            assert_eq!(round10_selected_urls(side.clone(), &[]), [a,b], "{key}");
            let descriptors = json!({(key):[{"url":a},{"image_url":b},
                {"rel":"cancel","url":"https://cdn.example/action.png"},{"type":"model","url":main}]});
            assert_eq!(round10_selected_urls(descriptors.clone(), &[]), [a,b], "{key}");
            assert_eq!(round10_selected_urls(json!({"results":[descriptors,{"image":main}]}), &[]), [main]);
            assert!(round10_selected_urls(json!({"models":[side]}), &[]).is_empty());
            assert_eq!(round10_selected_urls(json!({"results":[side,{"image_url":main}]}), &[]), [main]);
        }
    }

    #[test]
    fn plural_masks_download_all_or_none_when_a_primary_arrives_later() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("plural-masks"));
        fs::create_dir_all(&dir).unwrap();
        let masks = json!({"masks":["https://cdn.example/a.png",format!("data:image/png;base64,{SAMPLE_PNG_B64}")]});
        NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
            assert_eq!(url, "https://cdn.example/a.png");
            base64_decode(SAMPLE_PNG_B64)
        }));
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":masks})).unwrap();
        assert_eq!((out.assets.len(), out.download_attempts), (2, 1));
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| panic!("secondary GET")));
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":masks,
            "content":[{"type":"image","data":SAMPLE_PNG_B64,"mimeType":"image/png"}]})).unwrap();
        assert_eq!((out.assets.len(), out.download_attempts), (1, 0));
        assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn ordinary_image_directories_do_not_hide_outputs_or_terminal_controls() {
        let web = "https://cdn.example/web/out.png";
        let edit = "https://cdn.example/edit/out.png";
        let docs = "https://cdn.example/docs/out.png";
        let file = "https://api.example/web/files/abc123";
        let versioned = "https://api.example/v1/files/abc123";
        let object = "https://cdn.example/o/web%2Fout.png";
        for (reply, url) in [
            (json!({"result":{"url":web}}), web), (json!({"output":edit}), edit),
            (json!({"data":[{"url":docs}]}), docs), (json!({"image_url":file}), file),
            (json!({"image_url":versioned}), versioned), (json!({"result":{"url":object}}), object),
        ] {
            assert_eq!(round10_selected_urls(reply, &[]), [url]);
        }
        for path in ["api/abort/1.png", "api/cancel/1.png", "jobs/42/cancel"] {
            let prose = json!({"content":[{"type":"text","text":format!("https://cdn.example/{path}")}]});
            assert!(round10_selected_urls(prose, &[]).is_empty());
        }
        for path in ["jobs/42/cancel", "jobs/42/docs/", "edit", "web"] {
            assert!(round10_selected_urls(json!({"image_url":format!("https://cdn.example/{path}")}), &[]).is_empty());
        }
    }

    #[test]
    fn created_jobs_require_image_output_from_resources() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("created-resources"));
        fs::create_dir_all(&dir).unwrap();
        let run = |block: Value| round9_stdio(&dir, json!({}),
            json!({"structuredContent":{"status":"created"},"content":[block]}));
        let guide = "https://example.org/docs/guide";
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
        for block in [
            json!({"type":"resource_link","name":"Guide","mimeType":"text/html","uri":guide}),
            json!({"type":"resource","resource":{"uri":"resource://guide"}}),
            json!({"type":"resource","resource":{"uri":"https://example.org/docs/guide","text":"Guide"}}),
            json!({"type":"resource","resource":{"mimeType":"text/html","uri":guide}}),
            json!({"type":"resource","resource":{"mimeType":"text/html","uri":"https://example.org/docs/guide.png","text":"Guide"}}),
            json!({"type":"resource_link","mimeType":"text/html","url":"https://example.org/out.png"}),
            json!({"type":"resource","resource":{"mimeType":"application/json","blob":"e30="}}),
        ] {
            assert!(round10_selected_urls(json!({"content":[block]}), &[]).is_empty());
            let err = run(block).unwrap_err();
            assert!(err.contains("pending without a job ID"), "{err}");
        }
        let link = json!({"type":"resource_link","name":"output","uri":"resource://output","blob":SAMPLE_PNG_B64});
        assert_eq!(run(link).unwrap().assets.len(), 1);
        let data = format!("data:image/png;base64,{SAMPLE_PNG_B64}");
        for resource in [json!({"uri":data}), json!({"blob":SAMPLE_PNG_B64})] {
            assert_eq!(run(json!({"type":"resource","resource":resource})).unwrap().assets.len(), 1);
        }
        assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
        for block in [
            json!({"type":"resource_link","mimeType":"image/png","uri":"https://example.org/files/42"}),
            json!({"type":"resource","resource":{"uri":"https://cdn.example/files/42"}}),
            json!({"type":"resource","resource":{"url":"https://example.org/out.png"}}),
            json!({"type":"resource","resource":{"mimeType":"  ","uri":"https://example.org/docs/out.png"}}),
        ] {
            NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
            assert_eq!(run(block).unwrap().assets.len(), 1);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn direct_output_probes_each_local_path_once_and_only_over_stdio() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("local-image-probe"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("render");
        let file_uri = format!("file://{}", path.display());
        let blocks: Vec<_> = (0..1024).map(|i| {
            let uri = if i % 2 == 0 { &file_uri } else { path.to_str().unwrap() };
            json!({"type":"resource","resource":{"uri":uri}})
        }).collect();
        let reply = json!({"content":blocks});
        let blocks = reply["content"].as_array().unwrap();
        let empty = HashSet::new();
        let slots = parse_content_text_slots(blocks, &empty);
        let probe = |transport: &str| {
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":transport})).unwrap();
            LOCAL_IMAGE_PROBES.set(0);
            let found = reply_has_direct_output(&reply, blocks, &slots, &server, &empty, &empty);
            (found, LOCAL_IMAGE_PROBES.get())
        };

        fs::write(&path, b"not an image").unwrap();
        assert_eq!(probe("stdio"), (false, 1));
        fs::write(&path, b"").unwrap();
        assert_eq!(probe("stdio"), (false, 1));
        fs::write(&path, b"RIFF....WEBP").unwrap();
        assert_eq!(probe("stdio"), (true, 1));
        fs::write(&path, base64_decode(SAMPLE_PNG_B64).unwrap()).unwrap();
        assert_eq!(probe("http"), (false, 0));
        assert_eq!(probe("stdio"), (true, 1));
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_len(MAX_DOWNLOAD_BYTES as u64).unwrap();
        assert_eq!(probe("stdio"), (true, 1));
        file.set_len(MAX_DOWNLOAD_BYTES as u64 + 1).unwrap();
        assert_eq!(probe("stdio"), (false, 1));
        drop(file);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn created_jobs_accept_verified_local_resources_only_over_stdio() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("created-local-resource"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("render");
        let png = base64_decode(SAMPLE_PNG_B64).unwrap();
        fs::write(&path, &png).unwrap();
        let file_uri = format!("file://{}", path.display());
        let http = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"http"})).unwrap();
        let reply = |uri: &str| json!({"structuredContent":{"status":"created"},
            "content":[{"type":"resource","resource":{"uri":uri}}]});
        for uri in [&file_uri, path.to_str().unwrap()] {
            let result = reply(uri);
            let blocks = result["content"].as_array().unwrap();
            assert!(!reply_has_direct_output(&result, blocks, &[ContentTextSlot::NotText],
                &http, &HashSet::new(), &HashSet::new()));
            let mut remote = McpToolOutput::default();
            extract_result_assets(&result, &dir, &http, &HashSet::new(), &mut remote);
            assert!(remote.assets.is_empty());
            let out = round9_stdio(&dir, json!({}), result).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), png);
        }
        let err = round9_stdio(&dir, json!({"input":file_uri}), reply(&file_uri)).unwrap_err();
        assert!(err.contains("pending without a job ID"), "{err}");
        fs::File::options().write(true).open(&path).unwrap().set_len(MAX_DOWNLOAD_BYTES as u64 + 1).unwrap();
        let err = round9_stdio(&dir, json!({}), reply(&file_uri)).unwrap_err();
        assert!(err.contains("pending without a job ID"), "{err}");
        fs::write(&path, b"not an image").unwrap();
        let err = round9_stdio(&dir, json!({}), reply(&file_uri)).unwrap_err();
        assert!(err.contains("pending without a job ID"), "{err}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn declared_image_resources_allow_action_directories() {
        let uri = "https://cdn.example/share/out.png";
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"http"})).unwrap();
        for block in [
            json!({"type":"resource","resource":{"uri":uri,"mimeType":"image/png"}}),
            json!({"type":"resource_link","uri":uri,"mimeType":"image/png"}),
            json!({"type":"resource","resource":{"uri":uri,"mimeType":" Image/PNG "}}),
            json!({"type":"resource_link","uri":uri,"mimeType":" IMAGE/png "}),
        ] {
            let reply = json!({"content":[block]});
            assert!(reply_has_direct_output(&reply, reply["content"].as_array().unwrap(),
                &[ContentTextSlot::NotText], &server, &HashSet::new(), &HashSet::new()));
            assert_eq!(round10_selected_urls(reply, &[]), [uri]);
        }
        let plain = json!({"type":"resource","resource":{"uri":uri,"mimeType":"text/plain"}});
        assert!(round10_selected_urls(json!({"content":[plain]}), &[]).is_empty());
    }

    #[test]
    fn image_filename_exemption_requires_a_structured_primary() {
        let main = "https://cdn.example/out.png";
        for segment in ["cancel", "%63ancel", "delete", "abort", "remove", "stop", "retry", "unsubscribe", "subscribe", "revoke", "webhook",
            "callback", "report", "upgrade", "share", "status", "poll", "stream", "logout"] {
            let control = format!("https://cdn.example/api/{segment}/1.png");
            let prose = json!({"content":[{"type":"text","text":format!("{control} {main}")}]});
            assert_eq!(round10_selected_urls(prose, &[]), [main]);
            assert!(round10_selected_urls(json!({"result":{"url":control}}), &[]).is_empty());
            for key in ["url", "preview_url", "download_url", "result", "output_details"] {
                assert!(round10_selected_urls(json!({(key):control}), &[]).is_empty());
            }
            for key in ["image_url", "image", "output_image", "result_image"] {
                assert_eq!(round10_selected_urls(json!({(key):control}), &[]), [control.as_str()]);
            }
        }
    }

    #[test]
    fn structured_primary_image_aliases_allow_share_directories() {
        let image = "https://cdn.example/share/out.png";
        for key in ["image_url", "refined_image", "generated_image", "edited_image", "output_image",
            "result_image", "rendered_image", "processed_image", "final_image", "after_image", "custom_picture"] {
            assert_eq!(round10_selected_urls(json!({(key):image}), &[]), [image], "{key}");
        }
        for key in ["source_image", "input_image", "preview_url", "watermarked_image", "result_details"] {
            assert!(round10_selected_urls(json!({(key):image}), &[]).is_empty(), "{key}");
        }
    }

    #[test]
    fn completed_job_wrappers_skip_nested_previews_but_keep_masks() {
        let url = "https://cdn.example/p.png";
        for key in ["result", "data", "output", "payload", "response"] {
            let nested = json!({(key):{"preview_url":url}});
            assert_eq!(round10_selected_urls(nested, &[]), [url]);
            let job = json!({"job_id":"J","status":"completed",(key):{"preview_url":url}});
            assert!(round10_selected_urls(job, &[]).is_empty(), "{key}");
        }
        let mask = "https://cdn.example/m.png";
        let job = json!({"job":{"id":"J","status":"completed","masks":[mask],"result":{"preview_url":url}}});
        assert_eq!(round10_selected_urls(job, &[]), [mask]);
    }

    #[test]
    fn only_standalone_previews_are_final_images() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("job-preview"));
        fs::create_dir_all(&dir).unwrap();
        let url = "https://cdn.example/p.png";
        for key in ["preview", "preview_url"] {
            NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{(key):url}})).unwrap();
            assert_eq!((out.assets.len(), out.download_attempts), (1,1));
            NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| panic!("job preview fetched")));
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{
                "job_id":"J","status":"completed",(key):url
            }})).unwrap();
            assert_eq!((out.assets.len(), out.download_attempts), (0,0));
            assert!(!out.warnings.is_empty());
            NEXT_IMAGE_DOWNLOAD.take();
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_nested_rejection_retires_all_previews_for_that_owner() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nested-owner"));
        fs::create_dir_all(&dir).unwrap();
        let block = |v: Value| json!({"type":"text","text":v.to_string()});
        let preview = block(json!({"job_id":"J","preview_url":"https://cdn.example/stale.png"}));
        let rejected = block(json!({"status":"rejected","job":{"id":"J"}}));
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| panic!("stale preview downloaded")));
        let err = round9_stdio(&dir, json!({}), json!({"content":[preview,rejected]})).unwrap_err();
        assert!(err.contains("job J") && err.contains("rejected"), "{err}");
        let good = block(json!({"b64_json":SAMPLE_PNG_B64}));
        let out = round9_stdio(&dir, json!({}), json!({"content":[rejected,good,preview]})).unwrap();
        assert_eq!((out.assets.len(), out.download_attempts), (1, 0));
        assert!(out.warnings.iter().any(|w| w.contains("job J")));
        assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_nested_text_failure_preserves_anonymous_success_in_order() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("nested-variant"));
        fs::create_dir_all(&dir).unwrap();
        let block = |v: Value| json!({"type":"text","text":v.to_string()});
        let good = block(json!({"image_url":"https://cdn.example/good.png"}));
        let failed = block(json!({"output":{"error":"variant failed"}}));
        let named = block(json!({"job_id":"A","status":"completed","b64_json":SAMPLE_PNG_B64}));
        for blocks in [json!([good,failed]), json!([good,failed,named]), json!([named,failed,good])] {
            NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
                assert_eq!(url, "https://cdn.example/good.png");
                base64_decode(SAMPLE_PNG_B64)
            }));
            let out = round9_stdio(&dir, json!({}), json!({"content":blocks})).unwrap();
            assert_eq!((out.assets.len(), out.download_attempts), (blocks.as_array().unwrap().len() - 1, 1));
            assert_eq!(out.warnings, ["Partial failure: variant failed"]);
            let index = usize::from(blocks[0] == named);
            assert_eq!(out.assets[index].source_label, "Remote image URL");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_background_derivatives_yield_to_primary_outputs() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("secondary"));
        fs::create_dir_all(&dir).unwrap();
        let main = "https://cdn.example/main.png";
        let side = "https://cdn.example/side.png";
        for key in ["removed_background", "background_deleted_image"] {
            for primary in ["image_url", "url"] {
                NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
                    assert_eq!(url, "https://cdn.example/main.png");
                    base64_decode(SAMPLE_PNG_B64)
                }));
                let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{(primary):main,(key):side}})).unwrap();
                assert_eq!((out.assets.len(), out.download_attempts), (1, 1));
            }
            assert_eq!(round10_selected_urls(json!({(key):side}), &[]), [side]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_generic_documentation_urls_do_not_displace_removed_background() {
        let cutout = "https://cdn.example/cutout.png";
        for url in [
            "https://example.org/docs/image-generation.html",
            "https://example.org/docs/tutorial.gif",
            "https://example.org/docs/guide",
            "https://example.org/web/guide",
        ] {
            let reply = json!({"structuredContent": {"removed_background": cutout, "url": url}});
            assert_eq!(round10_selected_urls(reply, &[]), [cutout], "{url}");
        }
    }

    #[test]
    fn round12_prose_documentation_links_do_not_displace_removed_background() {
        let cutout = "https://cdn.example/cutout.png";
        let select = |text: &str| round10_selected_urls(json!({
            "structuredContent": {"removed_background": cutout},
            "content": [{"type": "text", "text": text}]
        }), &[]);
        for text in [
            "See https://example.org/docs/image-generation.html",
            "See https://example.org/docs/image-generation",
            "See https://example.org/%77eb%2Fimage-generation",
            "See https://example.org/image-generation.HTML?name=out.png",
        ] {
            assert_eq!(select(text), [cutout], "{text}");
        }
        for url in ["https://cdn.example/images/42", "https://cdn.example/docs/out.png"] {
            assert_eq!(select(&format!("See {url}")), [url]);
        }
    }

    #[test]
    fn round12_unsupported_resource_uri_does_not_displace_removed_background() {
        let cutout = "https://cdn.example/cutout.png";
        let reply = json!({
            "structuredContent": {"removed_background": cutout},
            "content": [{
                "type": "resource_link",
                "name": "Preview",
                "mimeType": "IMAGE/PNG",
                "uri": "resource://preview"
            }]
        });
        assert_eq!(round10_selected_urls(reply, &[]), [cutout]);
    }

    #[test]
    fn round12_preview_does_not_displace_in_place_output() {
        let input = "https://cdn.example/input.png";
        let preview = "https://cdn.example/preview.png";
        let fresh = "https://cdn.example/new.png";
        for key in ["output_url", "output_path"] {
            let result = json!({(key):input,"preview_url":preview});
            assert_eq!(round10_selected_urls(json!({"results":[result]}), &[input]), [input]);
            let reply = json!({"results":[result,{"image_url":fresh}]});
            assert_eq!(round10_selected_urls(reply, &[input]), [fresh]);
        }
    }

    #[test]
    fn round12_control_segments_block_trailing_ids_but_allow_image_paths() {
        let main = "https://cdn.example/out.png";
        assert!(round10_selected_urls(json!({"urls":["https://service.example/subscribe/abc123"]}), &[]).is_empty());
        for path in ["unsubscribe/abc123", "jobs/cancel/42", "delete/42", "jobs/42/%63ancel",
            "jobs/%63ancel%2F42", "revoke/42", "webhook/id", "callback/id", "report/id",
            "upgrade/id", "share/id", "status/id", "poll/id", "stream/id", "logout/id",
            "v1.2/guide%2EHTML/"] {
            let url = format!("https://service.example/{path}?name=out.png");
            assert_eq!(round10_selected_urls(json!({"urls":[main,url]}), &[]), [main], "{path}");
        }
        for path in ["share/out.png", "cancel/result.png", "webhook/img.png", "files/abc123",
            "share/out.JPG", "cancel/out.jpeg", "webhook/out.webp", "delete/out.gif", "report/out.bmp",
            "status/out.tif", "poll/out.tiff", "stream/out.avif", "v1.2/share/out%2EPNG/"] {
            let url = format!("https://cdn.example/{path}");
            assert_eq!(round10_selected_urls(json!({"urls":[url]}), &[]), [url]);
        }
    }

    #[test]
    fn round11_secondary_images_wait_for_all_primary_representations() {
        let side = "https://cdn.example/side.png";
        let main = "https://cdn.example/image.png";
        let block = |v: Value| json!({"type":"text","text":v.to_string()});
        for key in ["mask", "depth_map", "normal_map", "preview", "preview_url", "thumbnail",
            "thumbnail_url", "before", "watermarked_image", "cover"] {
            let value = json!({"status":"completed",(key):side});
            assert_eq!(round10_selected_urls(value.clone(), &[]), [side], "{key}");
            for primary in [json!({"image_url":main}), json!({"removed_background":main}),
                json!({"background_deleted_image":main}), json!({"download":main})] {
                for reply in [json!({"structuredContent":value,"content":[block(primary.clone())]}),
                    json!({"structuredContent":primary,"content":[block(value.clone())]}),
                    json!({"results":[value,primary]})] {
                    assert_eq!(round10_selected_urls(reply.clone(), &[]), [main], "{reply}");
                }
            }
            for status in ["failed", "rejected", "running", "pending", "submitted"] {
                assert!(round10_selected_urls(json!({"status":status,(key):side}), &[]).is_empty());
            }
            assert!(round10_selected_urls(json!({"models":[value]}), &[]).is_empty());
            assert!(round10_selected_urls(json!({"status":"pending","structuredContent":value}), &[]).is_empty());
            assert_eq!(round10_selected_urls(json!({"output":value}), &[]), [side]);
        }
    }

    #[test]
    fn round11_result_links_and_image_directories_exclude_terminal_controls() {
        let target = "https://cdn.example/out";
        for rel in ["result", "image", "output"] {
            let reply = json!({"links":[{"rel":"delete","href":"https://cdn.example/side.png"},
                {"rel":rel,"href":target}]});
            assert_eq!(round10_selected_urls(json!({"outputs":[reply]}), &[]), [target]);
            assert_eq!(round10_selected_urls(reply, &[]), [target]);
        }
        for part in ["share", "cancel", "webhook", "delete", "%44elete", "report", "upgrade",
            "revoke", "status", "poll", "stream", "%63ancel"] {
            let dir = format!("https://cdn.example/jobs/42/{part}");
            let image = format!("{dir}/image.png");
            assert_eq!(round10_selected_urls(json!({"image_url":image}), &[]), [image]);
            assert!(round10_selected_urls(json!({"image_url":format!("{dir}/out")}), &[]).is_empty());
            assert!(round10_selected_urls(json!({"image_url":format!("{dir}/?token=1")}), &[]).is_empty());
        }
        for key in ["review", "feedback", "details", "unlisted"] {
            assert!(round10_selected_urls(json!({(key):target}), &[]).is_empty());
        }
    }

    #[test]
    fn round11_json_text_sibling_failure_and_sole_image_downloads() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("text-siblings"));
        fs::create_dir_all(&dir).unwrap();
        let image = "https://cdn.example/share/a.png";
        let block = |v: Value| json!({"type":"text","text":v.to_string()});
        let good = block(json!({"image_url":image}));
        let bad = block(json!({"error":"v2 failed","image_url":"https://cdn.example/rejected.png"}));
        for blocks in [json!([good,bad]), json!([bad,good])] {
            NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
                assert_eq!(url, "https://cdn.example/share/a.png");
                base64_decode(SAMPLE_PNG_B64)
            }));
            let out = round9_stdio(&dir, json!({}), json!({"content":blocks})).unwrap();
            assert_eq!((out.assets.len(), out.download_attempts), (1, 1));
            assert_eq!(out.warnings, ["Partial failure: v2 failed"]);
            assert!(!out.text_output.contains("rejected.png"));
        }
        let failed_job = block(json!({"job_id":"B","status":"failed","error":"v2 failed"}));
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
        let out = round9_stdio(&dir, json!({}), json!({"content":[good,failed_job]})).unwrap();
        assert_eq!((out.assets.len(), out.download_attempts), (1, 1));
        assert!(out.warnings.iter().any(|w| w.contains("job B") && w.contains("v2 failed")));
        for key in ["mask", "depth_map", "normal_map", "preview", "preview_url", "thumbnail_url",
            "before", "watermarked_image", "cover", "removed_background", "background_deleted_image"] {
            // Secondary images remain eligible on ordinary paths. The share
            // directory exemption above applies only to explicit primary images.
            assert!(round10_selected_urls(json!({(key):image}), &[]).is_empty(), "{key}");
            NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{(key):"https://cdn.example/assets/a.png"}})).unwrap();
            assert_eq!((out.assets.len(), out.download_attempts), (1, 1), "{key}");
        }
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| panic!("must not fetch")));
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{"review":"https://example.com/review/42"}})).unwrap();
        assert!(out.assets.is_empty() && out.download_attempts == 0 && !out.warnings.is_empty());
        for reply in [json!({"success":false,"content":[good,bad]}),
            json!({"structuredContent":{"status":"rejected","preview_url":image}})] {
            assert!(round9_stdio(&dir, json!({}), reply).is_err());
        }
        assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round11_cancelled_vision_does_not_replay_a_redirect() {
        let endpoint = "http://127.0.0.1:11434/vision";
        let docs = crate::UncertainDocs::default();
        let op = crate::worker::Operation::begin(&docs, "vision").unwrap();
        NEXT_HTTP_HOP.set(Some(Box::new(move || {
            docs.lock().unwrap().operations.cancel_all();
            NEXT_HTTP_HOP.set(Some(Box::new(|| panic!("dispatched a cancelled request"))));
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: /vision/\r\n\r\n".parse().unwrap()
        })));
        let err = http_post_raw(endpoint, &HashMap::new(), None, "{}", 5, Some(&op)).unwrap_err();
        assert!(err.contains("CANCELLED"), "{err}");
        assert!(NEXT_HTTP_HOP.take().is_some());
    }

    #[test]
    fn duplicate_primary_urls_upgrade_indexed_slots_without_renormalizing() {
        const COUNT: usize = 10_000;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"http"})).unwrap();
        let submitted = HashSet::from(["https://cdn.example/input.png".to_owned()]);
        let mut seen = SeenUrls::new();
        let mut output = McpToolOutput::default();
        let mut slots = vec![OrderedSlot::AssetId("asset_first".into())];
        DOWNLOAD_IDENTITY_CALLS.set(0);
        for primary in [false, true] {
            for i in 0..COUNT {
                let suffix = if primary { "#primary" } else { "?dl=1" };
                let uri = format!("https://cdn.example/{i}.png{suffix}");
                collect_uri_slot(&uri, true, primary, false, Path::new("."), &server, &submitted,
                    &mut seen, &mut output, &mut slots, &mut 0, &mut 0, 8);
            }
        }
        assert_eq!(DOWNLOAD_IDENTITY_CALLS.get(), 2 * COUNT);
        assert_eq!(slots.len(), COUNT + 1);
        for (i, slot) in slots[1..].iter().enumerate() {
            let OrderedSlot::RemoteUrl { url, structured_primary } = slot else { panic!() };
            assert_eq!(url, &format!("https://cdn.example/{i}.png?dl=1"));
            assert!(*structured_primary);
        }
    }

    #[test]
    fn duplicate_image_resource_upgrades_generic_url_for_redirects() {
        let uri = "https://cdn.example/web/out.png";
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","url":uri})).unwrap();
        let reply = json!({
            "structuredContent":{"url":uri,"removed_background":"https://cdn.example/cutout.png"},
            "content":[{"type":"resource_link","mimeType":"image/png","uri":uri}]
        });
        let mut slots = Vec::new();
        collect_ordered_slots(&reply, &[], Path::new("."), &server,
            &HashSet::new(), &mut SeenUrls::new(), &mut HashSet::new(), true,
            &mut McpToolOutput::default(), &mut slots, &mut 0, 8);
        let [OrderedSlot::RemoteUrl { url, structured_primary }] = slots.as_slice() else {
            panic!("expected a single remote image");
        };
        assert_eq!(url, uri);
        assert!(*structured_primary);

        NEXT_HTTP_HOP.set(Some(Box::new(|| {
            NEXT_IMAGE_DOWNLOAD.set(Some(|target, _, _| {
                assert_eq!(target, "https://cdn.example/web/files/abc123");
                base64_decode(SAMPLE_PNG_B64)
            }));
            "HTTP/1.1 302 Found\r\nLocation: /web/files/abc123\r\n\r\n".parse().unwrap()
        })));
        let bytes = download_image_until(url, *structured_primary, &server, Instant::now() + Duration::from_secs(3)).unwrap();
        assert_eq!(bytes, base64_decode(SAMPLE_PNG_B64).unwrap());
    }

    #[test]
    fn image_redirects_keep_the_original_directory_policy() {
        let endpoint = "https://api.example/files/out.png";
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","url":endpoint})).unwrap();
        for (key, path, allowed) in [
            ("image_url", "share/out.png", true), ("image_url", "status/out.png", true),
            ("image_url", "web/assets/abc123", true), ("url", "web/assets/abc123", false),
            ("url", "share/out.png", false), ("image_url", "jobs/42/cancel", false),
            ("image_url", "jobs/42/%63ancel", false),
        ] {
            let mut slots = Vec::new();
            collect_ordered_slots(&json!({(key):endpoint}), &[], Path::new("."), &server,
                &HashSet::new(), &mut SeenUrls::new(), &mut HashSet::new(), true,
                &mut McpToolOutput::default(), &mut slots, &mut 0, 8);
            let OrderedSlot::RemoteUrl { url, structured_primary } = slots.pop().unwrap() else { panic!() };
            NEXT_HTTP_HOP.set(Some(Box::new(move || {
                NEXT_HTTP_HOP.set(Some(Box::new(|| "HTTP/1.1 200 OK\r\n\r\nimage".parse().unwrap())));
                format!("HTTP/1.1 302 Found\r\nLocation: https://cdn.example/{path}\r\n\r\n").parse().unwrap()
            })));
            let result = download_image_until(&url, structured_primary, &server, Instant::now() + Duration::from_secs(3));
            assert_eq!(NEXT_HTTP_HOP.take().is_none(), allowed, "{key} {path}");
            if allowed { assert_eq!(result.unwrap(), b"image"); }
            else { assert!(result.unwrap_err().contains("control endpoint")); }
        }
    }

    #[test]
    fn round11_encoded_control_redirect_is_blocked_before_dispatch() {
        let endpoint = "http://127.0.0.1:11434/image";
        let mut chain = OutboundChain::new(endpoint, Some(endpoint)).unwrap();
        for path in ["/jobs/%63ancel", "/jobs/%44elete/", "/jobs%2F%65dit"] {
            chain.redirect(path, true).unwrap();
            let uri = chain.target.as_str();
            assert!(round10_selected_urls(json!({"image_url":uri}), &[]).is_empty());
            let server = serde_json::from_value(json!({"id":"s","name":"Studio","url":endpoint})).unwrap();
            assert!(download_image_until(uri, true, &server, Instant::now() + Duration::from_secs(3))
                .unwrap_err().contains("control endpoint"));
        }
        assert!(control_path("https://cdn.example/%zz/%63ancel", false));
        assert!(!control_path("https://cdn.example/photos/100%/image.png", false));
    }

    #[test]
    fn round11_failed_envelopes_own_text_blocks_and_scoped_polls() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("failed-envelope"));
        fs::create_dir_all(&dir).unwrap();
        let child = json!({"job_id":"B","status":"completed","image_url":"https://cdn.example/stale.png",
            "related":{"job_id":"X"}});
        for mut reply in [json!({"ok":false}), json!({"success":false}), json!({"status":"failed"}),
            json!({"error":"rejected"}), json!({"errors":["rejected"]})] {
            let mut poll = reply.clone();
            poll["data"] = child.clone();
            scope_poll_reply(&mut poll, "B");
            assert!(poll["data"].get("related").is_none());
            assert!(lifecycle_status(&poll).is_some_and(failed_status), "{poll}");
            reply["content"] = json!([{"type":"text","text":child.to_string()}]);
            NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
            assert!(round9_stdio(&dir, json!({}), reply).unwrap_err().contains("status"));
            assert!(NEXT_IMAGE_DOWNLOAD.take().is_some());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round11_parent_status_crosses_wrappers_and_lists() {
        let child = json!({"job_id":"C","status":"completed","image_url":"https://cdn.example/stale.png"});
        for wrapper in ["data", "result", "payload", "response"] {
            for key in ["results", "images", "outputs"] {
                for status in ["running", "failed"] {
                    let reply = json!({"status":status,(wrapper):{(key):[child]}});
                    assert!(round10_selected_urls(reply.clone(), &[]).is_empty(), "{reply}");
                    let mut job = RemoteJob::default();
                    job.inspect(&reply, false);
                    assert!(job.completed_payloads.is_empty());
                    assert_eq!(job.pending(None).is_some(), status == "running");
                }
            }
        }
    }

    #[test]
    fn round11_mixed_root_arrays_and_anonymous_container_semantics() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mixed-arrays"));
        fs::create_dir_all(&dir).unwrap();
        let failed = json!({"job_id":"B","status":"failed"});
        let array = json!([{"job_id":"A","status":"completed","b64_json":SAMPLE_PNG_B64},failed]);
        for reply in [array.clone(), json!({"content":[{"type":"text","text":array.to_string()}]}),
            json!({"structuredContent":array}),
            json!({"structuredContent":{"images":[{"base64":SAMPLE_PNG_B64},failed]}})] {
            let out = round9_stdio(&dir, json!({}), reply).unwrap();
            assert_eq!(out.assets.len(), 1);
            assert!(out.warnings.iter().any(|w| w.contains("job B")));
        }
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{"assets":["asset_first",failed]}})).unwrap();
        assert_eq!(out.text_output, "asset_first");
        let input = "https://cdn.example/input.png";
        let mixed = json!({"results":[{"url":"https://cdn.example:443/input.png"},failed]});
        NEXT_IMAGE_DOWNLOAD.set(Some(|_, _, _| base64_decode(SAMPLE_PNG_B64)));
        let result = round9_stdio(&dir, json!({"input":input}), json!({"structuredContent":mixed}));
        assert!(NEXT_IMAGE_DOWNLOAD.take().is_some(), "input echo was downloaded");
        assert!(result.is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round11_failed_asset_download_never_writes_inline_png() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("failed-asset"));
        fs::create_dir_all(&dir).unwrap();
        let mock = r#"import json, sys
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        result = {'structuredContent':{'asset_id':'asset_first'}} if req['params']['name'] == 'generate' else {
            'success':False,'content':[{'type':'image','data':sys.argv[1]}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}), flush=True)
"#;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,SAMPLE_PNG_B64],"cachedTools":[{"name":"asset_download"}]})).unwrap();
        let out = invoke_with_poll_timeout(&server, "generate", json!({}), &dir, &AtomicBool::new(false),
            |_| {}, Duration::from_secs(5)).unwrap();
        assert!(out.assets.is_empty() && out.warnings.iter().any(|w| w.contains("asset_download")));
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn round11_url_selection_keeps_signed_alternatives_and_extensionless_media() {
        let a = "https://cdn.example/a";
        let b = "https://cdn.example/b";
        for key in ["files", "artifacts", "media"] {
            assert_eq!(round10_selected_urls(json!({(key):[a,b]}), &[]), [a,b]);
        }
        for rel in ["edit", "delete", "up", "describedby", "alternate", "canonical", "next", "prev", "self"] {
            assert!(round10_selected_urls(json!({"rel":rel,"url":a,"href":b}), &[]).is_empty(), "{rel}");
        }
        let alias = "https://CDN.example:443/a#input";
        assert_eq!(round10_selected_urls(json!({"results":[alias,b]}), &[a]), [b]);
        assert_eq!(round10_selected_urls(json!({"urls":[a,b]}), &[alias]), [b]);
        let old = "https://cdn.example/a.png?token=expired";
        let new = "https://cdn.example/a.png?token=fresh";
        assert_eq!(round10_selected_urls(json!({"url":old,"download_url":new}), &[]), [old,new]);
        assert_eq!(round10_selected_urls(json!({"url":a,"download_url":format!("{a}?dl=1")}), &[]), [a]);
    }

    #[test]
    fn round10_control_paths_excluded_before_admission() {
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"http"})).unwrap();
        let a = "https://studio.example/out.png";
        let b = "https://studio.example/files/abc123";
        let control = "https://studio.example/jobs/42/cancel";
        let value = json!({"urls":[a,control,b]});
        assert_eq!(round10_selected_urls(json!({"structuredContent":value}), &[]), [a,b]);
        assert!(round10_selected_urls(json!({"custom":b,"other":control}), &[]).is_empty());
        assert_eq!(round10_selected_urls(json!({"custom_picture":b,"other":control}), &[]), [b]);
        assert!(!object_has_direct_output(&json!({"image_url":control}), &HashSet::new(), &HashSet::new()));
        for item in [json!({"type":"image","url":control}),
            json!({"type":"resource","resource":{"uri":control}}),
            json!({"type":"resource_link","mimeType":"image/png","uri":control}),
            json!({"type":"text","text":json!({"download_url":control}).to_string()}),
            json!({"type":"text","text":format!("Image: {control}/")})]
        {
            let reply = json!({"content":[item]});
            let blocks = reply["content"].as_array().unwrap();
            let slots = parse_content_text_slots(blocks, &HashSet::new());
            assert!(!reply_has_direct_output(&reply, blocks, &slots, &server, &HashSet::new(), &HashSet::new()));
            assert!(round10_selected_urls(reply, &[]).is_empty());
        }
    }

    #[test]
    fn round10_parent_lifecycle_overrides_named_media() {
        let child = json!({"job_id":"C","status":"completed","url":"https://cdn.example/stale.png"});
        for key in ["results","images","output","generated","assets","data"] {
            assert!(round10_selected_urls(json!({"status":"running",(key):[child]}), &[]).is_empty());
            let reply = json!({"job_id":"P","status":"running",(key):[child]});
            let mut job = RemoteJob::default();
            job.inspect(&reply, false);
            assert_eq!(job.pending(None), Some((Some("P"),"running")));
            assert!(job.completed_payloads.is_empty());
            assert!(!object_has_direct_output(&reply, &HashSet::new(), &HashSet::new()));
            assert!(round10_selected_urls(reply, &[]).is_empty());
            for mut failed in [json!({"success":false}),json!({"ok":false}),
                json!({"error":"rejected"}),json!({"errors":["rejected"]})] {
                failed[key] = json!([child]);
                let mut job = RemoteJob::default();
                job.inspect(&failed, false);
                assert!(!job.failed_jobs.is_empty() && job.completed_payloads.is_empty(), "{failed}");
                assert!(round10_selected_urls(failed, &[]).is_empty());
            }
        }
    }

    #[test]
    fn round10_deep_soft_submit_bounded_walk() {
        let url = "https://cdn.example/a.png";
        let mut reply = json!({"status":"created","image_url":url});
        for _ in 0..32 { reply = json!({"output":reply}); }
        let start = Instant::now();
        assert!(!contains_pending_or_failed_job(&reply));
        assert_eq!(round10_selected_urls(reply, &[]), [url]);
        assert!(start.elapsed() < Duration::from_millis(250), "{:?}", start.elapsed());
    }

    #[test]
    fn round10_mixed_named_anonymous_source_order_and_cap() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mixed-order"));
        fs::create_dir_all(&dir).unwrap();
        let first = crate::formats::encode_rgba_png(1, 1, &[200, 21, 42, 255]);
        let a = json!({"job_id":"A","status":"completed","b64_json":crate::agent_server::encode_base64_str(&first)});
        for key in ["results","assets","generated"] {
            let mut items = vec![a.clone()];
            let count = if key == "results" { 8 } else { 1 };
            items.extend(vec![json!({"b64_json":SAMPLE_PNG_B64}); count]);
            items.push(json!({"job_id":"C","error":"bad"}));
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{(key):items}})).unwrap();
            assert_eq!(out.assets.len(), (1 + count).min(8), "{key}");
            assert_eq!(fs::read(&out.assets[0].path).unwrap(), first, "{key}");
            assert_eq!(fs::read(&out.assets[1].path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
            assert!(out.warnings.iter().any(|w| w.contains("job C")));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round10_image_actions_preserve_job_and_output() {
        let url = "https://cdn.example/out.png";
        for action in ["edit","remove_background","upscale","inpaint","generate","cancel"] {
            let value = json!({"structuredContent":{"action":action,"job_id":"J","status":"running"}});
            let mut job = RemoteJob::default();
            job.inspect(&value, false);
            assert_eq!(job.pending(None), Some((Some("J"),"running")));
            assert_eq!(round10_selected_urls(json!({"action":action,"image_url":url}), &[]), [url]);
            if action != "cancel" {
                assert_eq!(round10_selected_urls(json!({"action":action,"url":url}), &[]), [url]);
            }
        }
        for link in [json!({"action":"cancel","url":url}),json!({"rel":"delete","href":url})] {
            assert!(round10_selected_urls(link, &[]).is_empty());
        }
    }

    #[test]
    fn round10_inline_and_asset_siblings_suppress_url_echo() {
        let input = "https://studio.example/input.png";
        let submitted = HashSet::from([input.to_owned()]);
        let ids = HashSet::from(["asset_original".to_string()]);
        for fresh in [json!({"b64_json":SAMPLE_PNG_B64}),json!({"base64_image":SAMPLE_PNG_B64}),
            json!({"image":{"base64":SAMPLE_PNG_B64}}),json!({"asset_id":"asset_generated"})] {
            let value = json!({"results":[{"url":input},fresh]});
            let mut outputs = 0;
            visit_json_outputs(&value, None, &ids, &submitted, &mut |slot| {
                assert!(matches!(slot, JsonSlot::Base64(_) | JsonSlot::AssetId("asset_generated")));
                outputs += 1;
            });
            assert_eq!(outputs, 1);
        }
        let mut selected = Vec::new();
        let mixed = json!({"results":[{"url":input},
            {"job_id":"B","status":"completed","b64_json":SAMPLE_PNG_B64},{"job_id":"C","error":"bad"}]});
        let named = HashSet::from([std::ptr::from_ref(&mixed["results"][1])]);
        collect_mixed_variants(&mixed, &named, &ids, &submitted, true, &mut selected);
        assert_eq!(selected.len(), 1);
        let mut fresh = 0;
        visit_json_outputs(&selected[0], None, &ids, &submitted, &mut |slot| {
            assert!(matches!(slot, JsonSlot::Base64(_)));
            fresh += 1;
        });
        assert_eq!(fresh, 1);
        let value = json!({"results":[{"url":input},{"asset_id":"asset_original"},{"b64_json":""}]});
        visit_json_outputs(&value, None, &ids, &submitted, &mut |slot| {
            assert!(matches!(slot, JsonSlot::Uri { uri, image: true, allow_same: true, .. } if uri == input));
        });
        assert_eq!(round10_selected_urls(json!({"results":[{"url":input}]}), &[input]), [input]);
    }

    #[test]
    fn round10_canonical_download_aliases_keep_distinct_signatures() {
        assert_eq!(round10_selected_urls(json!({"urls":["HTTPS://cdn.example/a.png",
            "https://cdn.example:443/a.png#duplicate"]}), &[]), ["https://cdn.example/a.png"]);
        for (primary, alias) in [
            ("https://cdn.example/a.png","HTTPS://CDN.EXAMPLE:443/a.png#image"),
            ("http://cdn.example/a.png","http://cdn.example:80/a.png?dl=1"),
            ("https://cdn.example/a.png","https://cdn.example/a.png?download=1"),
        ] {
            let signed = format!("{primary}?token=1");
            let other = format!("{primary}?token=2");
            let reply = json!({"structuredContent":{"image_url":primary},"content":[
                {"type":"text","text":json!({"download_url":alias}).to_string()},
                {"type":"image","url":signed},{"type":"resource","uri":other}]});
            assert_eq!(round10_selected_urls(reply, &[]), [primary,&signed,&other]);
        }
    }

    #[test]
    fn round10_no_action_links_in_json_blocks_or_prose() {
        let url = "https://cdn.example/jobs/42";
        for (key, action) in [("action","cancel"), ("rel","delete"), ("method","POST"),
            ("type","webhook"), ("verb","PATCH"), ("rel","self"), ("type","docs")] {
            let obj = json!({(key):action,"url":url,"href":url,"nested":{"image_url":url}});
            assert!(round10_selected_urls(json!({"structuredContent":obj}), &[]).is_empty(), "{obj}");
            assert!(!object_has_direct_output(&obj, &HashSet::new(), &HashSet::new()));
        }
        let links = json!({"results":[
            {"action":"cancel","results":[{"job_id":"X","status":"completed","image_url":url}]},
            {"job_id":"B","status":"failed"}
        ]});
        let mut jobs = RemoteJob::default();
        jobs.inspect(&links, false);
        assert!(jobs.completed_payloads.is_empty());
        for key in ["job_get_url","jobgeturl","jobGetURL","job-cancel-link","predictionStatusUri","prediction_delete_href",
            "job_stop_url","jobRemoveUrl","job_abort_url","jobEditLink","jobDocsUrl"] {
            assert!(round10_selected_urls(json!({(key):url}), &[]).is_empty(), "{key}");
        }
        for action in ["Cancel","delete","revoke","webhook","callback","status","poll","stream","report",
            "upgrade","share","logout","unsubscribe","web","docs"] {
            for text in [format!("{action}: {url}"), format!("Result: {url}/{action}/")] {
                let reply = json!({"content":[{"type":"text","text":text}]});
                assert!(round10_selected_urls(reply, &[]).is_empty(), "{text}");
            }
        }
        assert_eq!(round10_selected_urls(json!({"content":[{"type":"text","text":format!("Image: {url}")}]}), &[]), [url]);
    }

    #[test]
    fn round10_extensionless_lists_and_aliases_across_representations() {
        let a = "https://cdn.example/a";
        let b = "https://cdn.example/b";
        for value in [json!({"urls":[a,b]}), json!({"results":[{"view_url":a},{"view_url":b}]})] {
            assert_eq!(round10_selected_urls(value, &[]), [a,b]);
        }
        for key in ["download","download_url","download_link"] {
            assert_eq!(round10_selected_urls(json!({"url":a,(key):format!("{a}?dl=1")}), &[]), [a]);
        }
        let thumb = json!({"thumbnail":b});
        for (sc, block) in [(json!({"image_url":a}),thumb.clone()), (thumb.clone(),json!({"image_url":a}))] {
            let reply = json!({"structuredContent":sc,"content":[{"type":"text","text":block.to_string()}]});
            assert_eq!(round10_selected_urls(reply, &[]), [a]);
        }
        assert_eq!(round10_selected_urls(thumb, &[]), [b]);
        assert!(round10_selected_urls(json!({"structuredContent":{"asset_id":"asset_outcome"},
            "content":[{"type":"text","text":json!({"thumbnail":b}).to_string()}]}), &[]).is_empty());
    }

    #[test]
    fn round10_primary_preserves_independent_inline_outputs() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("independent"));
        fs::create_dir_all(&dir).unwrap();
        for key in ["data","files","artifacts","items","images","outputs","results"] {
            NEXT_IMAGE_DOWNLOAD.set(Some(|url, _, _| {
                assert_eq!(url, "https://cdn.example/a.png");
                base64_decode(SAMPLE_PNG_B64)
            }));
            let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{
                "image_url":"https://cdn.example/a.png",(key):[{"b64_json":SAMPLE_PNG_B64}]
            }})).unwrap();
            assert_eq!(out.assets.len(), 2, "{key}");
            assert_eq!(out.download_attempts, 1);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round10_failed_parent_owns_stale_children_but_not_siblings() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("failed-parent"));
        fs::create_dir_all(&dir).unwrap();
        let child = json!({"job_id":"C","status":"completed","image_url":"https://cdn.example/stale.png"});
        for status in ["failed","error","rejected","canceled","timed_out"] {
            let value = json!({"job_id":"P","status":status,"results":[child]});
            let mut job = RemoteJob::default();
            job.inspect(&value, false);
            assert_eq!(job.failed_jobs, [(Some(Cow::Borrowed("P")),status)]);
            assert!(job.completed_payloads.is_empty());
            assert!(round10_selected_urls(value, &[]).is_empty());
            assert!(round10_selected_urls(json!({"status":status,"results":[child]}), &[]).is_empty());
        }
        let err = round9_stdio(&dir, json!({}), json!({"structuredContent":{
            "job_id":"P","status":"failed","results":[child]
        }})).unwrap_err();
        assert!(err.contains("job P") && err.contains("failed"), "{err}");
        let out = round9_stdio(&dir, json!({}), json!({"structuredContent":{"jobs":[
            {"job_id":"A","status":"failed"},
            {"job_id":"B","status":"completed","image_url":format!("data:image/png;base64,{SAMPLE_PNG_B64}")}
        ]}})).unwrap();
        assert_eq!(out.assets.len(), 1);
        assert!(out.warnings.iter().any(|w| w.contains("job A")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round10_nested_errors_and_mixed_anonymous_success() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mixed-errors"));
        fs::create_dir_all(&dir).unwrap();
        for value in [json!({"output":{"errors":["bad prompt"]}}), json!({"images":[{"error":"bad prompt"}]}),
            json!({"result":{"outputs":[{"images":[{"errors":["bad prompt"]}]}]}})] {
            let err = round9_stdio(&dir, json!({}), json!({"structuredContent":value})).unwrap_err();
            assert!(err.contains("bad prompt"), "{err}");
        }
        for key in ["results","items","outputs","images","data"] {
            for sibling in [
                json!({"job_id":"B","error":"variant 2 failed"}),
                json!({"job_id":"B","output":{"errors":["variant 2 failed"]}}),
                json!({"job_id":"B","status":"pending"}),
            ] {
                let value = json!({(key):[{"image_url":format!("data:image/png;base64,{SAMPLE_PNG_B64}")},sibling]});
                let out = round9_stdio(&dir, json!({}), json!({"structuredContent":value})).unwrap();
                assert_eq!(out.assets.len(), 1, "{value}");
                assert!(out.warnings.iter().any(|w| w.contains("job B")), "{:?}", out.warnings);
            }
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round10_modified_path_with_spaces_negation_and_nested_echo() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("in-place"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("my photo.png");
        fs::write(&path, b"original").unwrap();
        let mock = r#"import json,sys,base64
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    result = {}
    if req['method'] == 'tools/call':
        path = req['params']['arguments']['image_path']
        with open(path,'wb') as f: f.write(base64.b64decode(sys.argv[1]))
        result = {'content':[{'type':'text','text':'Edited '+path+' in place.'}]}
    print(json.dumps({'jsonrpc':'2.0','id':req['id'],'result':result}),flush=True)
"#;
        let server = serde_json::from_value(json!({"id":"s","name":"Studio","transport":"stdio",
            "command":"python3","args":["-c",mock,SAMPLE_PNG_B64]})).unwrap();
        let args = json!({"image_path":path});
        let out = invoke_with_poll_timeout(&server, "edit", args.clone(), &dir,
            &AtomicBool::new(false), |_| {}, Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1);
        assert_eq!(fs::read(&out.assets[0].path).unwrap(), base64_decode(SAMPLE_PNG_B64).unwrap());
        let repeated = format!("{} Received {} {}", "界".repeat(25), path.display(), "界".repeat(25)).repeat(160);
        let reply = json!({"content":[{"type":"text","text":format!("{repeated}. Edited {} in place. {}",path.display(),"界".repeat(25))}]});
        assert_eq!(round9_stdio(&dir, args.clone(), reply).unwrap().assets.len(), 1);
        for prefix in ["I have not", "I haven't", "I never", "I couldn't have", "I failed to get it"] {
            let reply = json!({"content":[{"type":"text","text":format!("{prefix} edited {} in place.", path.display())}]});
            assert!(round9_stdio(&dir, args.clone(), reply).unwrap().assets.is_empty(), "{prefix}");
        }
        let input = "https://cdn.example/input.png";
        let new = "https://cdn.example/new.png";
        let reply = json!({"results":[{"image":{"url":input}},{"image":{"url":new}}]});
        assert_eq!(round10_selected_urls(reply, &[input]), [new]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn fable_round7_real_world_mcp_probes() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-fable-r7"));
        fs::create_dir_all(&dir).unwrap();
        let png_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        let local_out = dir.join("stdio_out.png");
        fs::write(&local_out, &png_bytes).unwrap();

        // Single local HTTP server serving:
        //  - GET /a.png, /files/abc123, /out.png -> valid PNG
        //  - GET /blur.png, /input.png, /foreign.png -> valid PNG + tracked hit counter!
        //  - POST /mcp -> scripted JSON-RPC replies per probe
        use std::collections::VecDeque;
        let script: Arc<Mutex<VecDeque<Value>>> = Arc::new(Mutex::new(VecDeque::new()));
        let fetched_paths: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://{addr}");
        let stop = Arc::new(AtomicBool::new(false));
        let srv_script = Arc::clone(&script);
        let srv_fetched = Arc::clone(&fetched_paths);
        let srv_stop = Arc::clone(&stop);
        let srv_png = png_bytes.clone();
        let server_thread = thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !srv_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let req = read_full_http_req(&mut stream);
                        let first_line = req.lines().next().unwrap_or("");
                        let mut parts = first_line.split_whitespace();
                        let method = parts.next().unwrap_or("");
                        let path = parts.next().unwrap_or("/");
                        if method == "GET" {
                            srv_fetched.lock().unwrap().push(path.to_owned());
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                srv_png.len()
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.write_all(&srv_png);
                            continue;
                        }
                        let body = req.split("\r\n\r\n").nth(1).unwrap_or("{}");
                        let rpc: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
                        let rpc_id = rpc.get("id").cloned().unwrap_or(json!(1));
                        let rpc_method = rpc["method"].as_str().unwrap_or("");
                        let reply_val = if rpc_method == "initialize" {
                            json!({
                                "jsonrpc":"2.0", "id":rpc_id,
                                "result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"probe","version":"1.0"}}
                            })
                        } else if rpc_method == "notifications/initialized" {
                            let _ = stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                            continue;
                        } else {
                            let next = srv_script.lock().unwrap().pop_front()
                                .unwrap_or_else(|| json!({"content":[]}));
                            json!({"jsonrpc":"2.0", "id":rpc_id, "result":next})
                        };
                        let payload = reply_val.to_string();
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            payload.len(),
                            payload
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        let make_http_server = |tools: &[&str]| -> McpServerConfig {
            let cached: Vec<Value> = tools.iter().map(|name| json!({"name":name,"description":""})).collect();
            serde_json::from_value(json!({
                "id":"probe", "name":"Probe", "url":format!("{origin}/mcp"),
                "cachedTools": cached
            })).unwrap()
        };
        let run_http = |tools: &[&str], args: Value, replies: Vec<Value>, timeout: Duration| {
            {
                let mut q = script.lock().unwrap();
                q.clear();
                q.extend(replies);
            }
            fetched_paths.lock().unwrap().clear();
            let sub = dir.join(crate::unique_work_stem("case"));
            fs::create_dir_all(&sub).unwrap();
            let srv = make_http_server(tools);
            let cancel = AtomicBool::new(false);
            invoke_with_poll_timeout(&srv, "generate", args, &sub, &cancel, |_| {}, timeout)
        };

        // Round 9. Log every GET, including the query string, so aliases,
        // actions and rejected siblings cannot be hidden by asset deduplication.
        for (value, paths) in round9_url_cases(&origin) {
            let out = run_http(&[], json!({}), vec![json!({"structuredContent":value})], Duration::from_secs(5)).unwrap();
            assert_eq!(*fetched_paths.lock().unwrap(), paths, "{value}");
            assert_eq!(out.assets.len(), paths.len(), "{value}");
            assert!(!out.warnings.iter().any(|w| w.contains("download failed")), "{value}");
        }
        let out = run_http(&[], json!({}), vec![json!({"structuredContent":{"results":[
            {"image_url":format!("{origin}/good.png")},
            {"error":"variant 2 failed","image_url":format!("{origin}/bad.png")}
        ]}})], Duration::from_secs(5)).unwrap();
        assert_eq!(*fetched_paths.lock().unwrap(), ["/good.png"]);
        assert_eq!(out.assets.len(), 1);
        assert_eq!(out.warnings, ["Partial failure: variant 2 failed"]);

        // 1. {"result": "https://.../a.png"}
        let out = run_http(&[], json!({}), vec![json!({"content":[{"type":"text","text":json!({"result":format!("{origin}/a.png")}).to_string()}]})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "result URL must import 1 asset");

        // 2. {"url": "https://.../files/abc123"} (extensionless URL)
        let out = run_http(&[], json!({}), vec![json!({"content":[{"type":"text","text":json!({"url":format!("{origin}/files/abc123")}).to_string()}]})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "extensionless url must import 1 asset");

        // 3. stdio {"path": ".../out.png"} and file_path, output_path, file, filename, saved_to
        #[cfg(unix)]
        {
            let py = dir.join("stdio_probe.py");
            fs::write(&py, format!(r#"import json, sys
OUT = {out_path:?}
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    rid = req['id']
    if req.get('method') == 'initialize':
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":{{"protocolVersion":"2025-03-26","serverInfo":{{"name":"s","version":"1"}}}}}}))
        sys.stdout.flush()
    elif req.get('method') == 'tools/call':
        key = req['params']['arguments']['key']
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":{{"content":[{{"type":"text","text":json.dumps({{key: OUT}})}}]}}}}))
        sys.stdout.flush()
        break
"#, out_path = local_out.to_string_lossy())).unwrap();
            let srv: McpServerConfig = serde_json::from_value(json!({
                "id":"stdio-probe","name":"Stdio","transport":"stdio",
                "command":"python3","args":[py.to_string_lossy()]
            })).unwrap();
            for key in ["path", "file_path", "output_path", "file", "filename", "saved_to"] {
                let sub = dir.join(crate::unique_work_stem(&format!("stdio-{key}")));
                fs::create_dir_all(&sub).unwrap();
                let cancel = AtomicBool::new(false);
                let out = invoke_with_poll_timeout(&srv, "generate", json!({"key": key}), &sub, &cancel, |_| {}, Duration::from_secs(5))
                    .unwrap_or_else(|e| panic!("stdio key {key} failed: {e}"));
                assert_eq!(out.assets.len(), 1, "stdio key {key} must import 1 asset");
            }
        }

        // 4. status: "created" / "submitted" with image attached succeeds (JSON URL and native image block);
        //    bare status: "created" with no image still fails with "pending without a job ID".
        for st in ["created", "submitted"] {
            let out = run_http(&[], json!({}), vec![json!({"structuredContent":{"status":st,"url":format!("{origin}/a.png")}})], Duration::from_secs(5))
                .unwrap_or_else(|e| panic!("status {st} with image failed: {e}"));
            assert_eq!(out.assets.len(), 1, "{st} with URL");
        }
        let out = run_http(&[], json!({}), vec![json!({"content":[
            {"type":"text","text":json!({"status":"created"}).to_string()},
            {"type":"image","data":SAMPLE_PNG_B64,"mimeType":"image/png"}
        ]})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "created with sibling image block");
        let err = run_http(&[], json!({}), vec![json!({"structuredContent":{"status":"created"}})], Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("pending without a job ID"), "{err}");

        // 5. {"success": false, "error": "NSFW..."} fails and never imports attached URL
        let err = run_http(&[], json!({}), vec![json!({"content":[{"type":"text","text":json!({
            "success": false, "error": "NSFW content detected", "url": format!("{origin}/blur.png")
        }).to_string()}]})], Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("NSFW content detected"), "{err}");
        assert!(fetched_paths.lock().unwrap().is_empty(), "must not download URL on success:false");

        // 6. status: "rejected" with preview_url fails and NEVER downloads preview_url
        let err = run_http(&[], json!({}), vec![json!({"structuredContent":{
            "status":"rejected", "preview_url": format!("{origin}/blur.png")
        }})], Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("rejected"), "{err}");
        assert!(fetched_paths.lock().unwrap().is_empty(), "must not download preview_url on rejected");

        // 7. status: "timed_out" fails immediately instead of polling to the deadline
        let t0 = Instant::now();
        let err = run_http(&["job_get"], json!({}), vec![
            json!({"structuredContent":{"job_id":"j_to","status":"running"}}),
            json!({"structuredContent":{"job_id":"j_to","status":"timed_out"}}),
        ], Duration::from_secs(10)).unwrap_err();
        assert!(err.contains("timed_out"), "{err}");
        assert!(t0.elapsed() < Duration::from_secs(3), "timed_out polled instead of failing fast: {:?}", t0.elapsed());

        // 8. fal.ai IN_QUEUE: fails cleanly without polling tool (never empty Ok), and polls cleanly with job_get
        let err = run_http(&[], json!({}), vec![json!({"structuredContent":{
            "status":"IN_QUEUE", "request_id":"fal_req_1"
        }})], Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("fal_req_1") && err.contains("without a polling tool"), "{err}");
        let err = run_http(&[], json!({}), vec![json!({"structuredContent":{"status":"IN_QUEUE"}})], Duration::from_secs(5)).unwrap_err();
        assert!(err.contains("pending without a job ID"), "{err}");
        let out = run_http(&["job_get"], json!({}), vec![
            json!({"structuredContent":{"status":"IN_QUEUE","request_id":"fal_req_2"}}),
            json!({"structuredContent":{"status":"COMPLETED","request_id":"fal_req_2","images":[{"url":format!("{origin}/out.png")}]}}),
        ], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "fal IN_QUEUE -> COMPLETED must import 1 asset");

        // 9. Scenario job.metadata.assetIds imports via asset_download
        let out = run_http(&["job_get", "asset_download"], json!({}), vec![
            json!({"structuredContent":{"job":{"id":"scen_1","status":"queued"}}}),
            json!({"structuredContent":{"job":{"id":"scen_1","status":"success","metadata":{"assetIds":["asset_scen_out_1"]}}}}),
            json!({"content":[{"type":"image","data":SAMPLE_PNG_B64,"mimeType":"image/png"}]}),
        ], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "job.metadata.assetIds must download 1 asset");

        // 10. Echoed input image URL is NOT imported as output
        let input_url = format!("{origin}/input.png");
        let out = run_http(&[], json!({"image_url": input_url}), vec![json!({"structuredContent":{
            "status":"completed", "url": input_url
        }})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 0, "echoed input URL alone must produce 0 assets");
        assert!(fetched_paths.lock().unwrap().is_empty(), "must not even download echoed input URL");
        let out = run_http(&[], json!({"image_url": input_url}), vec![json!({"structuredContent":{
            "images": [input_url, format!("{origin}/out.png")]
        }})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "only the non-echoed output URL should be imported");
        assert_eq!(*fetched_paths.lock().unwrap(), vec!["/out.png".to_owned()]);

        // 11. Numeric job IDs (both job_id: 12345 and id: 42) poll and import cleanly
        let out = run_http(&["job_get"], json!({}), vec![
            json!({"structuredContent":{"job_id":12345,"status":"running"}}),
            json!({"structuredContent":{"job_id":12345,"status":"completed","url":format!("{origin}/out.png")}}),
        ], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "numeric job_id must complete");
        let out = run_http(&["job_get"], json!({}), vec![
            json!({"structuredContent":{"id":42,"status":"queued"}}),
            json!({"structuredContent":{"id":42,"status":"completed","url":format!("{origin}/out.png")}}),
        ], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "numeric id must complete");

        // 12. OpenAI b64_json is decoded and verified
        let out = run_http(&[], json!({}), vec![json!({"content":[{"type":"text","text":json!({
            "created": 1700000000,
            "data": [{"b64_json": SAMPLE_PNG_B64}]
        }).to_string()}]})], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "OpenAI b64_json must decode 1 verified PNG");

        // 13. Foreign job under generation_id is dropped during polling and never attributed to polled job
        let out = run_http(&["job_get"], json!({}), vec![
            json!({"structuredContent":{"job_id":"job_mine","status":"running"}}),
            json!({"structuredContent":{"jobs":[
                {"generation_id":"gen_foreign","status":"completed","url":format!("{origin}/foreign.png")},
                {"job_id":"job_mine","status":"completed","url":format!("{origin}/out.png")}
            ]}}),
        ], Duration::from_secs(5)).unwrap();
        assert_eq!(out.assets.len(), 1, "foreign generation_id must be excluded");
        assert_eq!(*fetched_paths.lock().unwrap(), vec!["/out.png".to_owned()]);

        stop.store(true, Ordering::SeqCst);
        let _ = server_thread.join();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fable_round8_open_keys_inplace_edit_error_warning_and_stateful_stdio() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-fable-r8"));
        fs::create_dir_all(&dir).unwrap();
        let png_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        use std::collections::VecDeque;
        let script: Arc<Mutex<VecDeque<Value>>> = Arc::new(Mutex::new(VecDeque::new()));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://{addr}");
        let stop = Arc::new(AtomicBool::new(false));
        let srv_script = Arc::clone(&script);
        let srv_stop = Arc::clone(&stop);
        let srv_png = png_bytes.clone();
        let server_thread = thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            while !srv_stop.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let req = read_full_http_req(&mut stream);
                        let method = req.lines().next().unwrap_or("").split_whitespace().next().unwrap_or("");
                        if method == "GET" {
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                srv_png.len()
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.write_all(&srv_png);
                            continue;
                        }
                        let body = req.split("\r\n\r\n").nth(1).unwrap_or("{}");
                        let rpc: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
                        let rpc_id = rpc.get("id").cloned().unwrap_or(json!(1));
                        let rpc_method = rpc["method"].as_str().unwrap_or("");
                        if rpc_method == "notifications/initialized" {
                            let _ = stream.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                            continue;
                        }
                        let reply_val = if rpc_method == "initialize" {
                            json!({"jsonrpc":"2.0","id":rpc_id,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"r8","version":"1"}}})
                        } else {
                            let next = srv_script.lock().unwrap().pop_front().unwrap_or_else(|| json!({"content":[]}));
                            json!({"jsonrpc":"2.0","id":rpc_id,"result":next})
                        };
                        let payload = reply_val.to_string();
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            payload.len(),
                            payload
                        );
                        let _ = stream.write_all(resp.as_bytes());
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(5)),
                    Err(_) => break,
                }
            }
        });

        let run_http = |args: Value, reply: Value| {
            {
                let mut q = script.lock().unwrap();
                q.clear();
                q.push_back(reply);
            }
            let sub = dir.join(crate::unique_work_stem("r8-http"));
            fs::create_dir_all(&sub).unwrap();
            let srv: McpServerConfig = serde_json::from_value(json!({
                "id":"r8","name":"R8","url":format!("{origin}/mcp")
            })).unwrap();
            invoke_with_poll_timeout(&srv, "generate", args, &sub, &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
        };

        // 1. Arbitrary unlisted URL keys ALL work (no brittle allow-list!), including refined_image & base64_image
        for key in [
            "result_image", "generated_image", "output_image", "edited_image", "refined_image",
            "download", "thumbnail", "public_url", "image_uri", "artifact",
            "render", "view_url", "download_link", "blob_url", "custom_picture",
        ] {
            let out = run_http(json!({}), json!({"structuredContent":{(key): format!("{origin}/img/{key}")}}))
                .unwrap_or_else(|e| panic!("URL key {key} failed: {e}"));
            assert_eq!(out.assets.len(), 1, "unlisted URL key '{key}' must import 1 asset");
        }
        let b64_top = run_http(json!({}), json!({"structuredContent":{"base64_image": SAMPLE_PNG_B64}})).unwrap();
        assert_eq!(b64_top.assets.len(), 1, "base64_image must not be shadowed by base* metadata prefix");
        let b64_nested = run_http(json!({}), json!({"structuredContent":{"image":{"base64": SAMPLE_PNG_B64}}})).unwrap();
        assert_eq!(b64_nested.assets.len(), 1, "image.base64 must not be shadowed by base* metadata prefix");

        // 2. {"error": "rate limited"}, structured error object, AND {"error": true} all fail cleanly
        let err = run_http(json!({}), json!({"structuredContent":{"error":"rate limited"}})).unwrap_err();
        assert!(err.contains("rate limited"), "{err}");
        let err = run_http(json!({}), json!({"structuredContent":{"error":{"code":429,"message":"quota exceeded"}}})).unwrap_err();
        assert!(err.contains("quota exceeded"), "{err}");
        let err = run_http(json!({}), json!({"structuredContent":{"error":true,"message":"service unavailable"}})).unwrap_err();
        assert!(err.contains("service unavailable"), "{err}");

        // 3. Successful empty/unrecognized JSON reply emits a warning; plain prose does not
        let empty_out = run_http(json!({}), json!({"structuredContent":{"ok":true,"count":0}})).unwrap();
        assert!(empty_out.assets.is_empty());
        assert!(!empty_out.warnings.is_empty(), "empty JSON reply must warn");
        let prose_out = run_http(json!({}), json!({"content":[{"type":"text","text":"Try cinematic rim lighting"}]})).unwrap();
        assert!(prose_out.warnings.is_empty(), "plain prose reply must not warn: {:?}", prose_out.warnings);

        // 4. In-place edit returning the same URL under an explicit output key (`output_url`) succeeds,
        //    while a generic echoed `url` still drops the echo (and warns).
        let same_url = format!("{origin}/same.png");
        let inplace_url = run_http(
            json!({"image_url": same_url}),
            json!({"structuredContent":{"output_url": same_url}}),
        ).unwrap();
        assert_eq!(inplace_url.assets.len(), 1, "in-place output_url must import 1 asset");
        let echoed_url = run_http(
            json!({"image_url": same_url}),
            json!({"structuredContent":{"status":"completed","url": same_url}}),
        ).unwrap();
        assert_eq!(echoed_url.assets.len(), 0, "generic url echo must still be suppressed");
        assert!(!echoed_url.warnings.is_empty(), "suppressed echo yielding 0 assets must warn");

        stop.store(true, Ordering::SeqCst);
        let _ = server_thread.join();
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn fable_round8_stdio_paths_inplace_edits_and_stateful_downloads() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("mcp-fable-r8-stdio"));
        fs::create_dir_all(&dir).unwrap();
        let png_bytes = base64_decode(SAMPLE_PNG_B64).unwrap();
        let edited_png = {
            let mut out = Vec::new();
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([20, 180, 90, 255])))
                .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
                .unwrap();
            out
        };
        let local_out = dir.join("out_r8.png");
        fs::write(&local_out, &png_bytes).unwrap();

        {
            // 5. Arbitrary unlisted stdio path keys + in-place output_path + modified-on-disk generic path
            let py_paths = dir.join("r8_paths.py");
            fs::write(&py_paths, format!(r#"import json, sys, base64
OUT = {out_path:?}
EDITED = base64.b64decode({edited_b64:?})
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    rid = req['id']
    if req.get('method') == 'initialize':
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":{{"protocolVersion":"2025-03-26","serverInfo":{{"name":"p","version":"1"}}}}}}), flush=True)
    elif req.get('method') == 'tools/call':
        args = req['params']['arguments']
        key = args['key']
        target = args.get('image_path', OUT)
        if args.get('overwrite_bytes'):
            with open(target, 'wb') as f:
                f.write(EDITED)
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":{{"content":[{{"type":"text","text":json.dumps({{key: target}})}}]}}}}), flush=True)
"#, out_path = local_out.to_string_lossy(), edited_b64 = base64_encode(&edited_png))).unwrap();
            let srv_paths: McpServerConfig = serde_json::from_value(json!({
                "id":"r8-paths","name":"R8 Paths","transport":"stdio",
                "command":"python3","args":[py_paths.to_string_lossy()]
            })).unwrap();
            for key in ["path", "file_path", "output_path", "file", "filename", "saved_to",
                "out", "dest", "destination", "save_path", "written_to", "target_file", "exported_to"] {
                let sub = dir.join(crate::unique_work_stem(&format!("r8-k-{key}")));
                fs::create_dir_all(&sub).unwrap();
                let out = invoke_with_poll_timeout(&srv_paths, "generate", json!({"key": key}), &sub, &AtomicBool::new(false), |_| {}, Duration::from_secs(5))
                    .unwrap_or_else(|e| panic!("stdio path key '{key}' failed: {e}"));
                assert_eq!(out.assets.len(), 1, "unlisted stdio path key '{key}' must import 1 asset");
            }
            // In-place edit: image_path in, SAME path under output_path out!
            let inplace_file = dir.join("inplace_same.png");
            fs::write(&inplace_file, &png_bytes).unwrap();
            let sub_ip = dir.join(crate::unique_work_stem("r8-inplace-out"));
            fs::create_dir_all(&sub_ip).unwrap();
            let out_ip = invoke_with_poll_timeout(
                &srv_paths, "generate",
                json!({"key": "output_path", "image_path": inplace_file.to_string_lossy()}),
                &sub_ip, &AtomicBool::new(false), |_| {}, Duration::from_secs(5),
            ).unwrap();
            assert_eq!(out_ip.assets.len(), 1, "image_path in -> same path under output_path out must import 1 asset");

            // In-place edit that actually modifies the file on disk and returns generic `path`!
            let mod_file = dir.join("inplace_modified.png");
            fs::write(&mod_file, &png_bytes).unwrap();
            let sub_mod = dir.join(crate::unique_work_stem("r8-inplace-mod"));
            fs::create_dir_all(&sub_mod).unwrap();
            let out_mod = invoke_with_poll_timeout(
                &srv_paths, "generate",
                json!({"key": "path", "image_path": mod_file.to_string_lossy(), "overwrite_bytes": true}),
                &sub_mod, &AtomicBool::new(false), |_| {}, Duration::from_secs(5),
            ).unwrap();
            assert_eq!(out_mod.assets.len(), 1, "modified-in-place file under generic `path` must import 1 asset");
            assert_eq!(fs::read(&out_mod.assets[0].path).unwrap(), edited_png);

            // 6. Stateful in-memory stdio server: jobs live ONLY in RAM across generate -> job_get -> asset_download!
            let py_stateful = dir.join("r8_stateful.py");
            fs::write(&py_stateful, format!(r#"import json, os, sys
JOBS = {{}}
ASSETS = {{}}
PID = os.getpid()
PNG_B64 = {png_b64:?}
for line in sys.stdin:
    req = json.loads(line)
    if 'id' not in req: continue
    rid = req['id']
    m = req.get('method')
    if m == 'initialize':
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":{{"protocolVersion":"2025-03-26","serverInfo":{{"name":"mem","version":"1"}}}}}}), flush=True)
    elif m == 'tools/call':
        name = req['params']['name']
        args = req['params']['arguments']
        if name == 'generate':
            jid = f'mem_job_{{PID}}'
            JOBS[jid] = {{'polls': 0}}
            res = {{'structuredContent': {{'job_id': jid, 'status': 'running'}}}}
        elif name == 'job_get':
            jid = args['job_id']
            if jid not in JOBS:
                res = {{'isError': True, 'content': [{{'type': 'text', 'text': f'Lost in-memory job {{jid}} in pid {{PID}}'}}]}}
            else:
                JOBS[jid]['polls'] += 1
                if JOBS[jid]['polls'] == 1:
                    res = {{'structuredContent': {{'job_id': jid, 'status': 'running'}}}}
                else:
                    aid = f'asset_mem_{{PID}}_1'
                    ASSETS[aid] = PNG_B64
                    res = {{'structuredContent': {{'job_id': jid, 'status': 'completed', 'asset_ids': [aid]}}}}
        elif name == 'asset_download':
            aid = args['asset_id']
            if aid not in ASSETS:
                res = {{'isError': True, 'content': [{{'type': 'text', 'text': f'Lost in-memory asset {{aid}}'}}]}}
            else:
                res = {{'content': [{{'type': 'image', 'data': ASSETS[aid], 'mimeType': 'image/png'}}]}}
        else:
            res = {{'isError': True, 'content': [{{'type': 'text', 'text': 'unknown tool'}}]}}
        print(json.dumps({{"jsonrpc":"2.0","id":rid,"result":res}}), flush=True)
"#, png_b64 = SAMPLE_PNG_B64)).unwrap();
            let srv_stateful: McpServerConfig = serde_json::from_value(json!({
                "id":"r8-mem","name":"Stateful Mem","transport":"stdio",
                "command":"python3","args":[py_stateful.to_string_lossy()],
                "cachedTools":[{"name":"job_get"},{"name":"asset_download"}]
            })).unwrap();
            let sub_mem = dir.join(crate::unique_work_stem("r8-stateful"));
            fs::create_dir_all(&sub_mem).unwrap();
            let out_mem = invoke_with_poll_timeout(
                &srv_stateful, "generate", json!({}), &sub_mem, &AtomicBool::new(false), |_| {}, Duration::from_secs(10),
            ).expect("stateful in-memory stdio server must retain job across generate -> poll -> asset_download");
            assert_eq!(out_mem.assets.len(), 1);
            assert_eq!(fs::read(&out_mem.assets[0].path).unwrap(), png_bytes);
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
