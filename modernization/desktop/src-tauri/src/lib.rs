#![recursion_limit = "256"]

mod adobe_assets;
mod agent_server;
mod assist;
mod automation;
mod command_schemas;
mod mcp_catalog;
mod commands;
mod formats;
mod psd_edit;
mod psd_paths;
mod delivery;
mod press;
mod plugin_pack;
mod movie;
mod movie_process;
mod psd_effects;
mod psd_adjust;
mod psd_placed;
mod psd_type;
mod llm;
#[cfg(target_os = "macos")]
mod macos_clipboard;
mod vision;
mod retarget;
mod local_retarget;
mod mcp;
mod local_mcp_rpc;
use local_mcp_rpc::handle_neuralchroma_mcp_rpc;
mod mcp_auth;
mod prefs;
mod recipes;
mod recovery;
mod project;
mod svg_import;
mod updates;
mod worker;

fn cli_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let command = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    let command = {
        use std::os::windows::process::CommandExt;
        let mut command = command;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        command
    };
    command
}

use agent_server::AgentSessionBinding;
use assist::{
    load_assist_config, save_assist_config, test_connection, AssistConfig, AssistJob,
    AssistJobManager, CapturedBounds, ConnectionTestResult,
};
use automation::{
    resolve_batch_targets, BatchConfig, BatchCoordinator, BatchItemReport, BatchSummary,
};
use commands::registry::{self, AliasEffect, PluginCapability};
use formats::{
    convert_png_to_external_format, convert_rgb_to_cmyk_format, prepare_external_import_checked,
    write_psd_multilayer_with_metadata, PsdMetadata, ExternalImportResult, PsdExportLayer, PsdExportMask,
    PsdLayerKind, PsdWriteOptions,
};
use mcp::{
    connect_and_list_tools, delete_mcp_server, fit_image_to_png_dimensions, load_mcp_servers,
    parse_mcp_servers_json, query_mcp_tool, upsert_mcp_server, McpCapturedRegion,
    McpConnectResult, McpDeferredUpload, McpManager, McpRunJob, McpServerConfig,
};
use mcp_auth::{
    import_local_mcp_servers, open_external_url as open_url_in_browser, parse_quick_connect_input,
    scan_local_mcp_apps, sign_out_oauth, DiscoveredLocalMcp, LocalMcpImportPick, McpOAuthManager,
    McpOAuthSession,
};
use prefs::{
    evaluate_startup_safe_mode, load_prefs, mark_startup_healthy_on_disk,
    save_prefs, SafeModeStatus, WorkspacePrefs,
};
use recipes::{delete_recipe, load_recipes, portable_recipe_json, upsert_recipe, ExportRecipe};
use recovery::{
    begin_checkpoint_write, list_recoverable, record_checkpoint, RecoveryEntry,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::ipc::Response;
mod studio_menu;
use studio_menu::build_studio_menu;
use tauri::{AppHandle, Emitter, Manager, State};
use worker::{
    default_fixtures, is_allowed_json_command, pack_tile_response, validate_command_arguments,
    validate_thumbnail_request, validate_tile_rect, DefaultFixtures, HostError, WorkerHost,
    WorkerStatus,
};

type DocumentKey = (String, String, u64);
type UncertainDocs = Arc<Mutex<NativeDocumentGuard>>;

enum RestartKind {
    Full(Arc<WorkerRestart>),
    InterruptedExchange(Arc<WorkerRestart>),
}

impl RestartKind {
    fn owner(&self) -> &Arc<WorkerRestart> {
        match self { Self::Full(owner) | Self::InterruptedExchange(owner) => owner }
    }
}

// Only retire this attempt. An interrupted exchange may already have been
// restarted by a queued caller, and a later attempt may own the slot.
struct RestartWait<'a> {
    docs: &'a UncertainDocs,
    owner: &'a Arc<WorkerRestart>,
}

impl Drop for RestartWait<'_> {
    fn drop(&mut self) {
        let mut guard = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        if guard.restart.as_ref().is_some_and(|r| Arc::ptr_eq(r.owner(), self.owner)) {
            guard.restart = None;
        }
    }
}

// A queued request may win the worker mutex after an interrupted exchange.
// Whichever thread gets it first performs the same authorized restart once.
// Nobody waits for another mutex owner while holding the worker lock.
struct WorkerRestart {
    agent: Arc<agent_server::AgentServerManager>,
    force: bool,
    acknowledged_session: Option<String>,
    result: std::sync::OnceLock<Result<WorkerStatus, String>>,
}

impl WorkerRestart {
    // Compete for the same slot as finish(). Either the timeout wins and
    // prevents a later swap, or we wait for the handshake already underway.
    fn timeout(&self, cancel_active_only: bool) -> Result<WorkerStatus, String> {
        self.result.get_or_init(|| Err(if cancel_active_only {
            "CANCEL_IN_PROGRESS: Engine is still busy cleaning up. Retry shortly."
        } else {
            "Engine is still busy. Retry the restart shortly."
        }.into())).clone()
    }

    fn finish(&self, host: &mut WorkerHost) -> Result<WorkerStatus, String> {
        self.result.get_or_init(|| {
            {
                let mut guard = host.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner());
                if !guard.restart.as_ref().is_some_and(|r| std::ptr::eq(r.owner().as_ref(), self)) {
                    return Err("Engine restart timed out. Please retry.".into());
                }
                guard.restart = None;
                guard.check_restart(self.force, self.acknowledged_session.as_deref(), false)?;
                guard.enter(None);
            }
            self.agent.invalidate_worker_session();
            host.restart().map_err(host_error)
        }).clone()
    }
}

// Record replies in worker order, before releasing the worker mutex. A delayed
// event must not re-arm a saved, closed or retired document.
#[derive(Default)]
struct NativeDocumentGuard {
    // Shared with WorkerHost even between exchanges of a compound command.
    restart: Option<RestartKind>,
    operations: worker::Operations,
    allow_exit: std::sync::atomic::AtomicBool,
    exit_revoked: bool,
    session: Option<String>,
    pending: std::collections::HashMap<DocumentKey, u64>,
    settled: std::collections::HashMap<DocumentKey, u64>,
}

impl NativeDocumentGuard {
    fn enter(&mut self, session: Option<String>) {
        // Cancelled commands may still be doing host-side work. Their tokens
        // must outlive the session reset until the enclosing command returns.
        let operations = std::mem::take(&mut self.operations);
        *self = Self { session, operations, restart: self.restart.take(), ..Self::default() };
    }

    fn uncertain(&mut self, session: &str, doc: &str, inc: u64, seq: Option<u64>) {
        if self.session.as_deref() != Some(session) { return; }
        let key = (session.to_owned(), doc.to_owned(), inc);
        if let Some(saved) = self.settled.get(&key) {
            if *saved == u64::MAX || seq.is_some_and(|n| *saved > n) { return; }
        }
        // An in-flight quit must be confirmed again even if a save settles
        // this uncertainty before the final OS exit callback runs.
        self.exit_revoked |= self.allow_exit.load(std::sync::atomic::Ordering::SeqCst);
        self.allow_exit.store(false, std::sync::atomic::Ordering::SeqCst);
        let previous = self.pending.entry(key).or_default();
        *previous = (*previous).max(seq.unwrap_or(0));
    }

    fn exit_veto(&self, dirty: usize) -> bool {
        !self.pending.is_empty() || self.exit_revoked || should_terminate_reply_for_state(
            dirty, self.allow_exit.load(std::sync::atomic::Ordering::SeqCst),
        ) == NS_TERMINATE_CANCEL
    }

    fn pending_documents(&self) -> Vec<Value> {
        self.pending.iter().map(|((session, document, incarnation), seq)| json!({
            "session":session, "document":document, "incarnation":incarnation, "exchangeSeq":seq
        })).collect()
    }

    fn check_restart(&self, force: bool, acknowledged: Option<&str>, busy: bool) -> Result<(), String> {
        if (force && self.session.as_deref() != acknowledged) ||
            (!force && (busy || !self.pending.is_empty())) {
            return Err(format!("PENDING_UNCERTAINTY: {}", json!({
                "session":self.session, "pending":self.pending_documents(), "busy":busy
            })));
        }
        Ok(())
    }

    fn authorize_exit(&mut self) -> bool {
        if !self.pending.is_empty() { return false; }
        self.exit_revoked = false;
        self.allow_exit.store(true, std::sync::atomic::Ordering::SeqCst);
        true
    }

    fn discard(&mut self, key: DocumentKey) {
        self.pending.remove(&key);
        self.settled.insert(key, u64::MAX);
    }

    fn observe(&mut self, command: &str, session: &str, doc: &str, inc: u64, env: &Value) {
        if worker_outcome_uncertain(env) && command != "document.snapshot" {
            self.uncertain(session, doc, inc, env["exchangeSeq"].as_u64());
        } else if env["ok"] == true && matches!(command, "document.save" | "document.close") {
            let key = (session.to_owned(), doc.to_owned(), inc);
            let through = if command == "document.close" { u64::MAX } else { env["exchangeSeq"].as_u64().unwrap_or(0) };
            if self.pending.get(&key).is_some_and(|seq| *seq < through) {
                self.pending.remove(&key);
            }
            self.settled.insert(key, through);
        }
    }
}

struct AppState {
    worker: Arc<Mutex<WorkerHost>>,
    uncertain_docs: UncertainDocs,
    assist: AssistJobManager,
    mcp: McpManager,
    mcp_oauth: McpOAuthManager,
    batch: BatchCoordinator,
    safe_mode: Mutex<Option<SafeModeStatus>>,
    agent: Arc<agent_server::AgentServerManager>,
    startup_open_paths: Mutex<Vec<String>>,
    dirty_docs_count: Arc<std::sync::atomic::AtomicUsize>,
    _instance_lock: Mutex<Option<recovery::AppInstanceLock>>,
}

#[tauri::command]
fn worker_active_request(state: State<'_, AppState>) -> Option<worker::ActiveRequestInfo> {
    state.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner()).operations.active()
}

#[tauri::command]
fn cancel_worker_request(state: State<'_, AppState>) -> bool {
    worker::cancel_active_request(&state.uncertain_docs)
}

#[tauri::command]
fn set_dirty_docs_count(state: State<'_, AppState>, count: usize) {
    state
        .dirty_docs_count
        .store(count, std::sync::atomic::Ordering::SeqCst);
}

const NS_TERMINATE_CANCEL: usize = 0;
const NS_TERMINATE_NOW: usize = 1;

pub(crate) fn should_terminate_reply_for_state(dirty_docs: usize, allow_exit: bool) -> usize {
    if dirty_docs > 0 && !allow_exit {
        NS_TERMINATE_CANCEL
    } else {
        NS_TERMINATE_NOW
    }
}

#[cfg(target_os = "macos")]
mod macos_terminate_guard {
    use super::{AppState, NS_TERMINATE_CANCEL, NS_TERMINATE_NOW};
    use std::ffi::{c_char, c_void, CString};
    use std::sync::OnceLock;
    use tauri::{AppHandle, Manager};

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> *mut c_void;
        fn sel_registerName(name: *const c_char) -> *mut c_void;
        fn object_getClass(obj: *mut c_void) -> *mut c_void;
        fn class_replaceMethod(
            cls: *mut c_void,
            name: *mut c_void,
            imp: *const c_void,
            types: *const c_char,
        ) -> *const c_void;
        fn objc_retain(obj: *mut c_void) -> *mut c_void;
        fn objc_release(obj: *mut c_void);
        fn objc_msgSend();
    }

    extern "C" fn application_should_terminate(
        _this: *mut c_void,
        _cmd: *mut c_void,
        _sender: *mut c_void,
    ) -> usize {
        if let Some(app) = APP_HANDLE.get() {
            if let Some(state) = app.try_state::<AppState>() {
                if state.exit_veto() {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                    state.request_close(&app);
                    return NS_TERMINATE_CANCEL;
                }
            }
        }
        NS_TERMINATE_NOW
    }

    /// Registers `-applicationShouldTerminate:` on Tao's active `NSApplicationDelegate` and
    /// re-sets `[NSApp setDelegate:]` so AppKit refreshes its cached `_delegateFlags` bitmask.
    /// Ensures Dock → Quit, AppleEvent `quit`, and macOS Logout/Shutdown show the unsaved prompt.
    pub fn install(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
        unsafe {
            let ns_app_cls_name = CString::new("NSApplication").unwrap();
            let shared_app_sel_name = CString::new("sharedApplication").unwrap();
            let delegate_sel_name = CString::new("delegate").unwrap();
            let set_delegate_sel_name = CString::new("setDelegate:").unwrap();
            let should_term_sel_name = CString::new("applicationShouldTerminate:").unwrap();
            let types = CString::new("Q@:@").unwrap();

            let ns_app_cls = objc_getClass(ns_app_cls_name.as_ptr());
            if ns_app_cls.is_null() {
                return;
            }
            let msg_send_0: unsafe extern "C" fn(*mut c_void, *mut c_void) -> *mut c_void =
                std::mem::transmute(objc_msgSend as *const ());
            let msg_send_1_void: unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void) =
                std::mem::transmute(objc_msgSend as *const ());

            let shared_sel = sel_registerName(shared_app_sel_name.as_ptr());
            let ns_app = msg_send_0(ns_app_cls, shared_sel);
            if ns_app.is_null() {
                return;
            }
            let delegate_sel = sel_registerName(delegate_sel_name.as_ptr());
            let delegate = msg_send_0(ns_app, delegate_sel);
            if delegate.is_null() {
                return;
            }
            let delegate_cls = object_getClass(delegate);
            if delegate_cls.is_null() {
                return;
            }

            let should_term_sel = sel_registerName(should_term_sel_name.as_ptr());
            let imp = application_should_terminate as *const c_void;
            let _ = class_replaceMethod(delegate_cls, should_term_sel, imp, types.as_ptr());

            let set_delegate_sel = sel_registerName(set_delegate_sel_name.as_ptr());
            objc_retain(delegate);
            msg_send_1_void(ns_app, set_delegate_sel, std::ptr::null_mut());
            msg_send_1_void(ns_app, set_delegate_sel, delegate);
            objc_release(delegate);
        }
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_name: String,
    pub release_url: String,
    pub download_url: String,
    pub download_asset_name: Option<String>,
    pub automatic_asset_name: Option<String>,
    pub previous_install_failed: bool,
    pub published_at: Option<String>,
    pub release_notes: String,
    pub os: String,
}

pub(crate) fn parse_semver_tuple(raw: &str) -> Option<(u32, u32, u32)> {
    let cleaned = raw.trim().trim_start_matches('v').trim_start_matches('V');
    let core = cleaned.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next().unwrap_or("0").parse().ok()?;
    let patch: u32 = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

pub(crate) fn is_newer_version(current: &str, latest: &str) -> bool {
    match (parse_semver_tuple(current), parse_semver_tuple(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

pub(crate) fn select_platform_download_asset(
    assets: &[Value],
    os: &str,
) -> Option<(String, String)> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    let patterns: &[&str] = match (os, bundle_type()) {
        ("macos", _) => &[".dmg", "-macos-arm64.tar.gz"],
        ("linux", Some(BundleType::Deb)) => &[".deb", ".AppImage"],
        ("linux", _) => &[".AppImage", ".deb"],
        ("windows", Some(BundleType::Msi)) => &[".msi", "-setup.exe"],
        ("windows", _) => &["-setup.exe", ".msi"],
        _ => &[".dmg", ".AppImage", ".exe"],
    };
    for suffix in patterns {
        for asset in assets {
            let name = asset.get("name").and_then(Value::as_str).unwrap_or("");
            let url = asset
                .get("browser_download_url")
                .and_then(Value::as_str)
                .unwrap_or("");
            if !name.is_empty() && url.starts_with("https://") && name.ends_with(suffix) {
                return Some((name.to_string(), url.to_string()));
            }
        }
    }
    None
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateCheckResult, String> {
    if cfg!(neural_hub) {
        return Err("In Neural Hub, open Apps and choose Check for Updates.".into());
    }
    if cfg!(feature = "workday") {
        return Err("Workday is updated manually and does not check public releases.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let current = env!("NC_APP_VERSION").to_string();
        let os = std::env::consts::OS.to_string();
        let url = "https://api.github.com/repos/TheMarco/NeuralChroma/releases/latest";
        let agent = ureq::AgentBuilder::new()
            .https_only(true)
            .timeout_connect(std::time::Duration::from_secs(8))
            .timeout_read(std::time::Duration::from_secs(12))
            .build();
        let resp = agent
            .get(url)
            .set("User-Agent", &format!("NeuralChroma/{current}"))
            .set("Accept", "application/vnd.github+json")
            .call()
            .map_err(|e| format!("Could not check GitHub Releases for updates: {e}"))?;
        let raw = resp
            .into_string()
            .map_err(|e| format!("Failed reading update check response: {e}"))?;
        let json: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("Invalid update check JSON: {e}"))?;

        let tag = json
            .get("tag_name")
            .and_then(Value::as_str)
            .unwrap_or(&current);
        let latest = tag.trim().trim_start_matches(['v', 'V']).to_string();
        let release_name = json
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("NeuralChroma v{latest}"));
        let release_url = json
            .get("html_url")
            .and_then(Value::as_str)
            .filter(|u| u.starts_with("https://"))
            .unwrap_or("https://github.com/TheMarco/NeuralChroma/releases/latest")
            .to_string();
        let published_at = json
            .get("published_at")
            .and_then(Value::as_str)
            .map(String::from);
        let release_notes = json
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(6000)
            .collect::<String>();
        let assets = json
            .get("assets")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let automatic_asset_name = updates::offer(&app, tag, &assets);
        let previous_install_failed = updates::previous_failure(&app, &latest);
        let (download_asset_name, download_url) =
            match select_platform_download_asset(&assets, &os) {
                Some((name, dl)) => (Some(name), dl),
                None => (None, release_url.clone()),
            };

        Ok(UpdateCheckResult {
            update_available: is_newer_version(&current, &latest),
            current_version: current,
            latest_version: latest,
            release_name,
            release_url,
            download_url,
            download_asset_name,
            automatic_asset_name,
            previous_install_failed,
            published_at,
            release_notes,
            os,
        })
    })
    .await
    .map_err(|e| format!("Update check task failed: {e}"))?
}

#[tauri::command]
fn settle_discarded_document(state: State<'_, AppState>, worker_session: String, document: String, incarnation: u64) {
    state.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner())
        .discard((worker_session, document, incarnation));
}

#[tauri::command]
fn confirm_app_exit(app: AppHandle, state: State<'_, AppState>) {
    if !state.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner()).authorize_exit() {
        state.request_close(&app);
        return;
    }
    state
        .dirty_docs_count
        .store(0, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}

#[allow(dead_code)]
fn percent_decode_file_url(raw: &str) -> Option<String> {
    let rest = raw.strip_prefix("file://")?;
    let path_part = if let Some(after_host) = rest.strip_prefix("localhost") {
        after_host
    } else {
        rest
    };
    percent_decode_path(path_part)
}

fn percent_decode_path(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).ok()
}

fn default_plugin_sdk_version() -> u32 {
    2
}
fn default_plugin_kind() -> String {
    "pixel-kernel".to_string()
}
fn default_plugin_version() -> String {
    "1.0.0".to_string()
}
fn default_plugin_category() -> String {
    "Effects".to_string()
}
fn default_plugin_param_type() -> String {
    "slider".to_string()
}
fn default_param_label() -> String {
    "Intensity".to_string()
}
fn default_param_max() -> f64 {
    1.0
}
fn default_param_default() -> f64 {
    0.5
}

#[derive(Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginParamSpec {
    pub id: String,
    pub label: String,
    #[serde(default = "default_plugin_param_type")]
    pub param_type: String,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub step: Option<f64>,
    #[serde(default)]
    pub default_value: serde_json::Value,
    #[serde(default)]
    pub options: Vec<String>,
}

#[derive(Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UserPluginSpec {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub author: String,
    #[serde(default = "default_plugin_sdk_version")]
    pub sdk_version: u32,
    #[serde(default = "default_plugin_kind")]
    pub kind: String,
    #[serde(default = "default_plugin_version")]
    pub version: String,
    #[serde(default = "default_plugin_category")]
    pub category: String,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub params: Vec<PluginParamSpec>,
    #[serde(default = "default_param_label")]
    pub param_label: String,
    #[serde(default)]
    pub param_min: f64,
    #[serde(default = "default_param_max")]
    pub param_max: f64,
    #[serde(default = "default_param_default")]
    pub param_default: f64,
    #[serde(default)]
    pub kernel_js: String,
    #[serde(default)]
    pub steps: Vec<agent_server::RecordedSkillStep>,
    #[serde(default)]
    pub presets: serde_json::Value,
}

fn sanitize_plugin_id(raw: &str) -> String {
    let cleaned: String = raw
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
    let trimmed = cleaned.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "custom-plugin".to_string()
    } else {
        trimmed
    }
}

pub(crate) fn validate_and_normalize_plugin(mut plugin: UserPluginSpec) -> Result<UserPluginSpec, String> {
    plugin.name = plugin.name.trim().to_string();
    if plugin.name.is_empty() {
        return Err("Plugin manifest must have a non-empty 'name'".into());
    }
    if plugin.id.trim().is_empty() {
        plugin.id = sanitize_plugin_id(&plugin.name);
    } else {
        plugin.id = sanitize_plugin_id(&plugin.id);
    }
    if plugin.sdk_version == 0 || plugin.sdk_version > 2 {
        return Err(format!(
            "Unsupported NeuralChroma Plugin SDK version {} (supported: 1 or 2)",
            plugin.sdk_version
        ));
    }
    match plugin.kind.as_str() {
        "pixel-kernel" | "action-pipeline" | "preset-pack" => {}
        other => {
            return Err(format!(
                "Unsupported plugin kind '{other}' (expected 'pixel-kernel', 'action-pipeline', or 'preset-pack')"
            ));
        }
    }
    if plugin.kind == "pixel-kernel" && plugin.kernel_js.trim().is_empty() {
        return Err("Pixel-kernel plugin must include non-empty 'kernelJs'".into());
    }
    if plugin.kind == "action-pipeline" {
        if plugin.steps.is_empty() {
            return Err("Action-pipeline plugin must include at least one step in 'steps'".into());
        }
        for (i, step) in plugin.steps.iter().enumerate() {
            enforce_plugin_pipeline_policy(&plugin.permissions, &step.command, &step.arguments)
                .map_err(|e| format!("Step {} ('{}') denied by plugin sandbox: {e}", i + 1, step.command))?;
        }
    }
    for param in &plugin.params {
        let pid = param.id.trim();
        if pid.is_empty()
            || matches!(
                pid,
                "__proto__" | "constructor" | "prototype" | "toString" | "valueOf"
            )
        {
            return Err(format!("Invalid plugin parameter id '{}'", param.id));
        }
    }
    Ok(plugin)
}

#[derive(Clone)]
struct AsyncHandles {
    uncertain_docs: UncertainDocs,
    worker: Arc<Mutex<WorkerHost>>,
    agent: Arc<agent_server::AgentServerManager>,
}

impl AppState {
    fn exit_veto(&self) -> bool {
        self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner())
            .exit_veto(self.dirty_docs_count.load(std::sync::atomic::Ordering::SeqCst))
    }

    fn request_close(&self, app: &AppHandle) {
        let pending = self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner()).pending_documents();
        let _ = app.emit("app-close-requested", pending);
    }

    fn async_handles(&self) -> AsyncHandles {
        AsyncHandles {
            uncertain_docs: self.uncertain_docs.clone(),
            worker: Arc::clone(&self.worker),
            agent: Arc::clone(&self.agent),
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_generative_expand(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "local_generative_expand").map_err(host_error)?;
        local_generative_expand_sync(
            app,
            state,
            document,
            incarnation,
            expected_session,
            layer_id,
            x,
            y,
            width,
            height,
        )
    })
    .await
    .map_err(|e| format!("Generative expand task failed: {e}"))?
}

const MAX_OUTPAINT_PIXELS: usize = 128 * 1024 * 1024;

fn outpaint_border(
    check: vision::Check<'_>,
    src: &[u8], (sw, sh): (usize, usize), (cw, ch): (usize, usize),
    (nw, nh): (usize, usize), (cx, cy): (i32, i32), (lx, ly): (i32, i32),
) -> Result<(Vec<u8>, Vec<bool>), String> {
    check()?;
    let pixels = nw
        .checked_mul(nh)
        .ok_or_else(|| "Expanded canvas pixel count overflows".to_string())?;
    if pixels == 0 || pixels > MAX_OUTPAINT_PIXELS {
        return Err(format!(
            "Expanded canvas ({nw}x{nh}) exceeds outpaint memory limit ({MAX_OUTPAINT_PIXELS} pixels)"
        ));
    }
    let byte_len = pixels
        .checked_mul(4)
        .ok_or_else(|| "Expanded canvas byte size overflows".to_string())?;
    let mut expanded = vec![0; byte_len];
    let mut mask = vec![false; pixels];
    for y in 0..nh {
        check()?;
        for x in 0..nw {
            let sx = x as i64 - i64::from(lx);
            let sy = y as i64 - i64::from(ly);
            let inside = (0..sw as i64).contains(&sx) && (0..sh as i64).contains(&sy);
            let i = y * nw + x;
            if !inside {
                // Preserve transparent gaps within the old canvas, including offset layers.
                if (0..cw as i64).contains(&(x as i64 - i64::from(cx)))
                    && (0..ch as i64).contains(&(y as i64 - i64::from(cy))) {
                    continue;
                }
                mask[i] = true;
            }
            let j = sy.clamp(0, sh as i64 - 1) as usize * sw + sx.clamp(0, sw as i64 - 1) as usize;
            expanded[i*4..i*4+4].copy_from_slice(&src[j*4..j*4+4]);
            if mask[i] {
                expanded[i*4+3] = 255;
            }
        }
    }
    Ok((expanded, mask))
}

#[allow(clippy::too_many_arguments)]
fn local_generative_expand_sync(
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<Value, String> {
    if !(8..=32768).contains(&width) || !(8..=32768).contains(&height) {
        return Err("Expanded canvas dimensions must be between 8 and 32768".into());
    }
    let work_dir = resolve_config_dir(&app).join("gen-expand-tmp");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let in_png = temps.path(&work_dir, "exp-in", "png");
    let out_png = temps.path(&work_dir, "exp-out", "png");
    let export = LayerExport::capture(
        &state.worker,
        &expected_session,
        &document,
        incarnation,
        None,
        &layer_id,
        &in_png,
        false,
    )?;
    let (_, _, src_rgba) = formats::decode_image_checked(&in_png, &|| export.operation.check_active())?;
    let (nw, nh) = (width as usize, height as usize);
    let off_x = x.checked_neg().ok_or("Invalid canvas X offset")?;
    let off_y = y.checked_neg().ok_or("Invalid canvas Y offset")?;
    let layer_x = off_x.checked_add(export.x).ok_or("Invalid layer X offset")?;
    let layer_y = off_y.checked_add(export.y).ok_or("Invalid layer Y offset")?;
    if !(-32768..=32768).contains(&layer_x) || !(-32768..=32768).contains(&layer_y) {
        return Err("Expanded layer offset out of range".into());
    }
    let (mut expanded, mask) = outpaint_border(&|| export.operation.check_active(), &src_rgba, (export.width, export.height),
        (export.canvas_width, export.canvas_height), (nw, nh), (off_x, off_y), (layer_x, layer_y))?;
    vision::patchmatch_inpaint_rgba(&|| export.operation.check_active(), &mut expanded, &mask, nw, nh)?;

    let png_bytes = formats::encode_rgba_png_checked(&|| export.operation.check_active(), nw as u32, nh as u32, &expanded)?;
    std::fs::write(&out_png, &png_bytes).map_err(|e| format!("Failed writing expanded PNG: {e}"))?;

    // Resize and align the expanded layer at the canvas origin.
    let final_env = export.begin_batch()?.transaction_emitting(&app, "local-vision", |batch| {
        batch.commit("image.resizeCanvas", json!({
            "width": width, "height": height, "offsetX": off_x, "offsetY": off_y, "fill": "transparent",
        }))?;
        let mut env = batch.commit("layer.replacePixels", json!({ "layerId": layer_id, "path": out_png }))?;
        if layer_x != 0 || layer_y != 0 {
            env = batch.commit("layer.translate", json!({ "layerId": layer_id, "dx": -layer_x, "dy": -layer_y }))?;
        }
        Ok(env)
    })?;
    Ok(json!({
        "engine": "Pure-Rust Multi-Scale Border-Diffusion Outpaint",
        "width": width,
        "height": height,
        "envelope": final_env
    }))
}

#[tauri::command]
async fn export_animated_gif(
    state: State<'_, AppState>,
    dest_path: String,
    width: u16,
    height: u16,
    delay_cs: u16,
    frames_rgba: Vec<Vec<u8>>,
) -> Result<Value, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "export_animated_gif").map_err(host_error)?;
        let dest = Path::new(&dest_path);
        let staged = ExportStage::new(dest.parent().unwrap_or(Path::new(".")), "gif")?;
        let bytes = formats::write_animated_gif89a(
            &|| op.check_active(), &staged.path,
            width,
            height,
            delay_cs,
            &frames_rgba,
        )?;
        op.publish(staged.verified_path()?, dest)?;
        Ok(json!({
            "path": dest_path,
            "bytes": bytes,
            "frameCount": frames_rgba.len()
        }))
    })
    .await
    .map_err(|e| format!("GIF export task failed: {e}"))?
}

#[tauri::command]
async fn photo_merge_files(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: String,
    paths: Vec<String>,
    output_name: Option<String>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "photo_merge_files").map_err(host_error)?;
        photo_merge_files_sync(&op, app, state, mode, paths, output_name)
    })
    .await
    .map_err(|e| format!("Photo merge task failed: {e}"))?
}

fn decode_oriented_photo(path: &Path) -> Result<(u32, u32, Vec<u8>), String> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::open(path).map_err(|e| e.to_string())?
        .with_guessed_format().map_err(|e| e.to_string())?
        .into_decoder().map_err(|e| format!("Decode photo: {e}"))?;
    let orientation = decoder.orientation().map_err(|e| format!("Read EXIF orientation: {e}"))?;
    let mut photo = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    photo.apply_orientation(orientation);
    Ok((photo.width(), photo.height(), photo.into_rgba8().into_raw()))
}

fn photo_merge_files_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    mode: String,
    paths: Vec<String>,
    output_name: Option<String>,
) -> Result<Value, String> {
    if paths.len() < 2 {
        return Err("Pick at least 2 photos to merge.".into());
    }
    let work_dir = resolve_config_dir(&app).join("photo-merge-tmp");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir failed: {e}"))?;

    let mut decoded_frames: Vec<(usize, usize, Vec<u8>)> = Vec::with_capacity(paths.len());
    for p in &paths {
        op.check_active()?;
        let pb = PathBuf::from(p);
        let ext = pb
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let (w, h, rgba) = if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp" | "gif") {
            decode_oriented_photo(&pb)?
        } else if matches!(ext.as_str(), "psd" | "psb") {
            let tmp_comp = work_dir.join(unique_work_stem("pm-psd")).with_extension("png");
            formats::decode_psd_composite_to_png(&pb, &tmp_comp)?;
            let res = formats::decode_image_checked(&tmp_comp, &|| op.check_active());
            let _ = std::fs::remove_file(&tmp_comp);
            res?
        } else {
            let imp = prepare_external_import_checked(&pb, &work_dir, &|| op.check_active())?;
            let rpath = imp
                .raster_path
                .or_else(|| imp.layers.first().map(|l| l.png_path.clone()))
                .ok_or_else(|| format!("Failed decoding '{p}'"))?;
            let res = decode_oriented_photo(Path::new(&rpath))?;
            if Path::new(&rpath) != pb {
                let _ = std::fs::remove_file(&rpath);
            }
            for l in &imp.layers {
                let _ = std::fs::remove_file(&l.png_path);
                if let Some(ref mp) = l.mask_png_path {
                    let _ = std::fs::remove_file(mp);
                }
            }
            res
        };
        decoded_frames.push((w as usize, h as usize, rgba));
    }

    let (out_w, out_h, out_rgba, mode_label) = match mode.as_str() {
        "focus-stack" => {
            let (bw, bh, _) = decoded_frames[0];
            let aligned: Vec<Vec<u8>> = decoded_frames
                .into_iter()
                .map(|(w, h, b)| {
                    op.check_active()?;
                    if w == bw && h == bh {
                        Ok(b)
                    } else {
                        let (_, _, scaled) = vision::fallback_super_res_rgba(&|| op.check_active(), &b, w, h, bw as f32 / w.max(1) as f32)?;
                        let mut cropped = vec![255u8; bw * bh * 4];
                        let sw = (w as f32 * (bw as f32 / w.max(1) as f32)).round().max(1.0) as usize;
                        for y in 0..bh {
                            op.check_active()?;
                            for x in 0..bw {
                                let sy = y.min(scaled.len() / (sw.max(1) * 4) - 1);
                                let sx = x.min(sw - 1);
                                let si = (sy * sw + sx) * 4;
                                let di = (y * bw + x) * 4;
                                if si + 4 <= scaled.len() {
                                    cropped[di..di + 4].copy_from_slice(&scaled[si..si + 4]);
                                }
                            }
                        }
                        Ok(cropped)
                    }
                })
                .collect::<Result<_, String>>()?;
            let merged = vision::photo_merge_focus_stack_rgba(&|| op.check_active(), &aligned, bw, bh)?;
            (bw, bh, merged, "Macro Focus Stack")
        }
        "panorama" => {
            let (pw, ph, merged) = vision::photo_merge_panorama_stitch_rgba(&|| op.check_active(), &decoded_frames)?;
            (pw, ph, merged, "Auto Panorama Stitch")
        }
        _ => {
            let (bw, bh, _) = decoded_frames[0];
            let aligned: Vec<Vec<u8>> = decoded_frames
                .into_iter()
                .filter(|(w, h, _)| *w == bw && *h == bh)
                .map(|(_, _, b)| b)
                .collect();
            if aligned.len() < 2 {
                return Err("HDR Exposure Bracket frames must share the same dimensions.".into());
            }
            let merged = vision::photo_merge_hdr_exposure_rgba(&|| op.check_active(), &aligned, bw, bh)?;
            (bw, bh, merged, "32-Bit HDR Exposure Bracket Fusion")
        }
    };

    op.check_active()?;
    let name = output_name.unwrap_or_else(|| format!("neuralchroma-merge-{mode}"));
    let mut temps = TempFileGuard::default();
    let png = formats::encode_rgba_png_checked(&|| op.check_active(), out_w as u32, out_h as u32, &out_rgba)?;
    op.check_active()?;
    let out_png = save_photo_merge(&mut temps, &work_dir, &name, &png)?;

    // Import merged PNG as a new document (document.open is XCF-only) and upgrade HDR Merge to float-linear!
    let mut host = state.worker.lock().map_err(|_| "Worker lock poisoned".to_string())?;
    op.check_active()?;
    let open_env = open_photo_merge(&mut host, &out_png, mode == "hdr-bracket")?;
    drop(host);
    temps.keep(&out_png);

    Ok(json!({
        "mode": mode_label,
        "width": out_w,
        "height": out_h,
        "path": out_png.to_string_lossy(),
        "envelope": open_env
    }))
}

fn save_photo_merge(temps: &mut TempFileGuard, dir: &Path, name: &str, png: &[u8]) -> Result<PathBuf, String> {
    use std::io::Write;
    let base = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let stem: String = base.split('.').next().unwrap_or_default().chars().take(96)
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let stem = stem.trim_matches('-');
    let path = dir.join(format!("{}.png", unique_work_stem(if stem.is_empty() { "merge" } else { stem })));
    // Register only files we created, even if a stale name happens to collide.
    let mut file = std::fs::File::create_new(&path).map_err(|e| format!("Failed creating merged PNG: {e}"))?;
    temps.0.push(path.clone());
    file.write_all(png).map_err(|e| format!("Failed saving merged PNG: {e}"))?;
    Ok(path)
}

fn open_photo_merge(host: &mut WorkerHost, out_png: &Path, hdr: bool) -> Result<Value, String> {
    let (opened, _, _) = host.request_session("document.importImage",
        json!({"path": out_png})).map_err(|e| e.message)?;
    if opened["ok"] != true {
        return Err(worker_step_error(&opened));
    }
    let opened_doc = opened.pointer("/data/snapshot").unwrap_or(&opened["data"]["state"]);
    let id = opened_doc["document"].as_str().ok_or("Missing merge document")?;
    let inc = opened_doc["incarnation"].as_u64().ok_or("Missing merge incarnation")?;
    let session = opened["session"].as_str().ok_or("Missing merge session")?;
    let mut run = |cmd, args| {
        let (env, _, _) = host.request_bound(cmd, Some(session), Some(id), Some(inc), None, args).map_err(|e| e.message)?;
        if env["ok"] != true { return Err(worker_step_error(&env)); }
        Ok(env)
    };
    let result = (|| {
        if hdr {
            run("image.convertPrecision", json!({"precision":"f32"}))?;
        }
        let detached = run("document.finalizeImport", json!({"sourcePath":""}))?;
        let snap = &detached["data"]["snapshot"];
        if snap["dirty"] != true || snap["importedPath"] != "" || snap["path"] != "" {
            return Err("Could not detach the unsaved photo merge".to_owned());
        }
        Ok(detached)
    })();
    if result.is_err() {
        let _ = host.close_temporary(session, id, inc);
    }
    result
}

#[tauri::command]
async fn tether_poll_folder(state: State<'_, AppState>, folder_path: String, known_files: Vec<String>) -> Result<Vec<String>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "tether_poll_folder").map_err(host_error)?;
        op.finish(tether_poll_folder_sync(&op, folder_path, known_files)?)
    })
        .await
        .map_err(|e| format!("Background task failed: {e}"))?
}

fn tether_poll_folder_sync(op: &worker::Operation, folder_path: String, known_files: Vec<String>) -> Result<Vec<String>, String> {
    let dir = PathBuf::from(&folder_path);
    if !dir.is_dir() {
        return Err(format!("Tether folder not found: {folder_path}"));
    }
    let known: std::collections::HashSet<String> = known_files.into_iter().collect();
    let mut arrived: Vec<String> = std::fs::read_dir(&dir)
        .map_err(|e| format!("Failed reading tether folder: {e}"))?
        .take_while(|_| op.check_active().is_ok())
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            if !p.is_file() {
                return false;
            }
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
            matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "tif" | "tiff" | "heic" | "psd" | "psb" | "xcf")
        })
        .map(|p| p.to_string_lossy().to_string())
        .filter(|s| !known.contains(s))
        .collect();
    op.check_active()?;
    arrived.sort();
    Ok(arrived)
}

#[tauri::command]
fn plugins_list(app: AppHandle) -> Vec<UserPluginSpec> {
    installed_plugins(&resolve_config_dir(&app).join("plugins"))
}

fn installed_plugins(dir: &Path) -> Vec<UserPluginSpec> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in rd.filter_map(Result::ok) {
        let p = entry.path();
        if p.extension().and_then(|s| s.to_str()) != Some("json")
            || !entry.file_type().is_ok_and(|ty| ty.is_file())
        {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&p) else { continue };
        let Ok(spec) = serde_json::from_str::<UserPluginSpec>(&raw) else { continue };
        if let Ok(plugin) = validate_and_normalize_plugin(spec) {
            out.push(plugin);
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[tauri::command]
fn plugins_save(app: AppHandle, plugin: UserPluginSpec) -> Result<Vec<UserPluginSpec>, String> {
    let plugin = validate_and_normalize_plugin(plugin)?;
    let dir = resolve_config_dir(&app).join("plugins");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir plugins failed: {e}"))?;
    let safe_id = sanitize_plugin_id(&plugin.id);
    let dest = dir.join(format!("{safe_id}.ncplugin.json"));
    let legacy = dir.join(format!("{safe_id}.neuralchroma-plugin.json"));
    let body = serde_json::to_string_pretty(&plugin).map_err(|e| e.to_string())?;
    std::fs::write(&dest, body).map_err(|e| format!("Failed saving plugin: {e}"))?;
    if legacy.exists() {
        let _ = std::fs::remove_file(&legacy);
    }
    Ok(plugins_list(app))
}

#[tauri::command]
fn plugins_import_file(app: AppHandle, path: String) -> Result<Vec<UserPluginSpec>, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("Cannot read plugin file: {e}"))?;
    if meta.len() > 2 * 1024 * 1024 {
        return Err("Plugin manifest exceeds maximum size of 2 MB".into());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("Failed reading plugin JSON: {e}"))?;
    let spec: UserPluginSpec =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid NeuralChroma plugin JSON: {e}"))?;
    plugins_save(app, spec)
}

#[tauri::command]
fn plugins_export_file(dest_path: String, plugin: UserPluginSpec) -> Result<String, String> {
    let plugin = validate_and_normalize_plugin(plugin)?;
    let body = serde_json::to_string_pretty(&plugin).map_err(|e| e.to_string())?;
    std::fs::write(&dest_path, body).map_err(|e| format!("Failed exporting plugin: {e}"))?;
    Ok(dest_path)
}

#[tauri::command]
fn plugins_delete(app: AppHandle, id: String) -> Vec<UserPluginSpec> {
    let dir = resolve_config_dir(&app).join("plugins");
    let safe_id = sanitize_plugin_id(&id);
    let _ = std::fs::remove_file(dir.join(format!("{safe_id}.neuralchroma-plugin.json")));
    let _ = std::fs::remove_file(dir.join(format!("{safe_id}.ncplugin.json")));
    plugins_list(app)
}

struct ResolvedPipeline {
    steps: Vec<Value>,
    permissions: Vec<String>,
}

fn substitute_plugin_args(
    value: &mut Value,
    bindings: &serde_json::Map<String, Value>,
) -> Result<(), String> {
    match value {
        Value::Array(items) => {
            for item in items {
                substitute_plugin_args(item, bindings)?;
            }
        }
        Value::Object(fields) => {
            for item in fields.values_mut() {
                substitute_plugin_args(item, bindings)?;
            }
        }
        Value::String(text) if text == "$activeLayer" && bindings.contains_key("layerId") => {
            *value = bindings["layerId"].clone();
        }
        Value::String(text) if text.contains("{{") => {
            // Expand only the manifest template, never the substituted values.
            let mut rest = text.as_str();
            let mut expanded = String::new();
            while let Some((prefix, tail)) = rest.split_once("{{") {
                let (key, suffix) = tail.split_once("}}").ok_or("Unclosed plugin placeholder")?;
                let param = bindings.get(key).ok_or_else(|| format!("Missing plugin binding '{key}'"))?;
                if rest == text && prefix.is_empty() && suffix.is_empty() {
                    *value = param.clone();
                    return Ok(());
                }
                expanded.push_str(prefix);
                if let Some(s) = param.as_str() {
                    expanded.push_str(s);
                } else {
                    expanded.push_str(&param.to_string());
                }
                rest = suffix;
            }
            expanded.push_str(rest);
            *text = expanded;
        }
        _ => {}
    }
    Ok(())
}

fn resolve_installed_pipeline(
    dir: &Path,
    plugin_id: &str,
    param_values: Option<serde_json::Map<String, Value>>,
    target_layer_id: Option<String>,
) -> Result<ResolvedPipeline, String> {
    let mut matches = installed_plugins(dir).into_iter().filter(|p| p.id == plugin_id);
    let plugin = matches.next().ok_or("Installed plugin is missing or invalid")?;
    if matches.next().is_some() || plugin.kind != "action-pipeline" {
        return Err("Expected a unique installed action pipeline".into());
    }

    let mut supplied = param_values.unwrap_or_default();
    let mut bindings = serde_json::Map::new();
    for param in plugin.params {
        let id = param.id;
        if id == "layerId" || bindings.contains_key(&id) {
            return Err(format!("Reserved or duplicate plugin parameter '{id}'"));
        }
        let value = supplied.remove(&id).unwrap_or(param.default_value);
        let valid = match param.param_type.as_str() {
            "slider" => value.as_f64().is_some_and(|n| {
                n.is_finite() && param.min.is_none_or(|min| n >= min) && param.max.is_none_or(|max| n <= max)
            }),
            "toggle" => value.is_boolean(),
            "select" => value.as_str().is_some_and(|v| param.options.iter().any(|opt| opt == v)),
            "color" => value.as_str().is_some_and(valid_rgb_hex),
            _ => false,
        };
        if !valid {
            return Err(format!("Invalid value for plugin parameter '{id}'"));
        }
        bindings.insert(id, value);
    }
    if let Some(key) = supplied.keys().next() {
        return Err(format!("Undeclared plugin parameter '{key}'"));
    }
    if let Some(layer) = target_layer_id.filter(|s| !s.trim().is_empty()) {
        bindings.insert("layerId".into(), Value::String(layer));
    }
    let mut resolved = Vec::with_capacity(plugin.steps.len());
    for mut step in plugin.steps {
        substitute_plugin_args(&mut step.arguments, &bindings)?;
        resolved.push(serde_json::to_value(step).map_err(|e| e.to_string())?);
    }
    Ok(ResolvedPipeline { steps: resolved, permissions: plugin.permissions })
}

fn run_resolved_pipeline(
    app: &AppHandle,
    state: &AsyncHandles,
    document: &str,
    incarnation: u64,
    name: String,
    expected_session: &str,
    resolved: ResolvedPipeline,
    actor: &str,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(app);
    state.agent.set_config_dir(cfg_dir.clone());
    let ResolvedPipeline { steps, permissions: effective_permissions } = resolved;
    if steps.is_empty() {
        return Err("Pipeline must include at least one step".into());
    }
    // Pipelines with local vision helpers cannot hold the worker lock
    // across external ML inference; preflight-validate all steps first and
    // run non-atomically, while keeping pure native pipelines atomic.
    let has_vision_step = steps.iter().any(|s| {
        s.get("command")
            .and_then(Value::as_str)
            .and_then(registry::lookup)
            .is_some_and(|meta| meta.vision_action.is_some())
    });
    if has_vision_step {
        for (idx, step) in steps.iter().enumerate() {
            validate_agent_step(step, "plugin-pipeline", Some(&effective_permissions), false)
                .map_err(|err| format!("Pipeline preflight step {}: {err}", idx + 1))?;
        }
    }
    let mut out = execute_agent_steps_core(
        &state.worker,
        &state.agent,
        &cfg_dir.join("agent-work"),
        document,
        incarnation,
        &steps,
        "plugin-pipeline",
        !has_vision_step,
        Some(&effective_permissions),
        Some(expected_session),
        None,
        |event| emit_agent_event(app, actor, event),
    )?;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("atomic".into(), Value::Bool(!has_vision_step));
        obj.insert("pipelineName".to_string(), Value::String(name));
    }
    Ok(out)
}

/// Strictly executes an installed `.ncplugin.json` action-pipeline loaded and
/// re-validated from disk. Caller-supplied steps and permissions are never accepted.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn plugins_run_pipeline(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    name: String,
    plugin_id: String,
    worker_session: String,
    param_values: Option<serde_json::Map<String, Value>>,
    target_layer_id: Option<String>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "plugins_run_pipeline").map_err(host_error)?;
        let cfg_dir = resolve_config_dir(&app);
        let resolved = resolve_installed_pipeline(
            &cfg_dir.join("plugins"),
            &plugin_id,
            param_values,
            target_layer_id,
        )?;
        run_resolved_pipeline(
            &app,
            &state,
            &document,
            incarnation,
            name,
            &worker_session,
            resolved,
            "plugin-pipeline",
        )
    })
    .await
    .map_err(|e| format!("Plugin pipeline task failed: {e}"))?
}

/// Executes an explicit interactive unsaved pipeline or compiled Photoshop `.atn`
/// action sequence, strictly separated from installed plugin execution.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn run_interactive_action_pipeline(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    name: String,
    permissions: Vec<String>,
    steps: Vec<Value>,
    expected_session: String,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "run_interactive_action_pipeline").map_err(host_error)?;
        if steps.is_empty() {
            return Err("Interactive pipeline must include at least one step".into());
        }
        run_resolved_pipeline(
            &app,
            &state,
            &document,
            incarnation,
            name,
            &expected_session,
            ResolvedPipeline { steps, permissions },
            "interactive-pipeline",
        )
    })
    .await
    .map_err(|e| format!("Interactive pipeline task failed: {e}"))?
}

#[tauri::command]
fn get_startup_open_paths(state: State<'_, AppState>) -> Vec<String> {
    state
        .startup_open_paths
        .lock()
        .map(|mut guard| std::mem::take(&mut *guard))
        .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiBatchItemResult {
    file: String,
    status: String,
    output_path: Option<String>,
    detail: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiBatchFolderReport {
    total: usize,
    succeeded: usize,
    failed: usize,
    output_dir: String,
    engine: String,
    items: Vec<AiBatchItemResult>,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn ai_batch_folder_run(
    app: AppHandle,
    state: State<'_, AppState>,
    input_dir: String,
    output_dir: String,
    preset: String,
    skill_id: Option<String>,
    output_format: String,
    quality: Option<u32>,
) -> Result<AiBatchFolderReport, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        ai_batch_folder_run_sync(app, state, input_dir, output_dir, preset, skill_id, output_format, quality)
    })
    .await
    .map_err(|e| format!("AI batch task failed: {e}"))?
}

fn batch_path_key(p: &Path) -> String {
    let path = p.to_string_lossy();
    if cfg!(any(windows, target_os = "macos")) { path.to_lowercase() } else { path.into_owned() }
}

fn batch_output_candidates<'a>(input: &'a Path, dir: &'a Path, ext: &'a str) -> impl Iterator<Item = PathBuf> + 'a {
    let stem = input.file_stem().and_then(|s| s.to_str()).unwrap_or("image");
    (0usize..).map(move |n| dir.join(match n {
        0 => format!("{stem}.{ext}"),
        1 => format!("{stem}-edited.{ext}"),
        _ => format!("{stem}-edited-{n}.{ext}"),
    }))
}

fn publish_numbered(
    op: &worker::Operation,
    staged: &ExportStage,
    candidates: impl Iterator<Item = PathBuf>,
) -> Result<PathBuf, String> {
    for dest in candidates {
        if op.publish_new(staged, &dest)? { return Ok(dest); }
    }
    Err("No available export filename".into())
}

fn artboard_candidates<'a>(
    dir: &'a Path, base: &'a str, ext: &'a str, used: &'a std::collections::HashSet<String>,
) -> impl Iterator<Item = PathBuf> + 'a {
    (1usize..).map(move |n| {
        if n == 1 { format!("{base}.{ext}") } else { format!("{base}_{n}.{ext}") }
    }).filter(move |name| !used.contains(&name.to_lowercase())).map(move |name| dir.join(name))
}

fn plan_batch_outputs(inputs: &[PathBuf], dir: &Path, ext: &str) -> Result<Vec<PathBuf>, String> {
    let mut reserved: std::collections::HashSet<_> = inputs.iter().map(|p| batch_path_key(p)).collect();
    let mut outputs = Vec::with_capacity(inputs.len());
    for input in inputs {
        for path in batch_output_candidates(input, dir, ext) {
            if reserved.contains(&batch_path_key(&path)) {
                continue;
            }
            // Also protect existing files, path aliases and dangling symlinks.
            match std::fs::symlink_metadata(&path) {
                Ok(_) => continue,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(format!("Cannot check batch output {}: {e}", path.display())),
            }
            reserved.insert(batch_path_key(&path));
            outputs.push(path);
            break;
        }
    }
    Ok(outputs)
}

// Export and cleanup share exactly the identity returned by open/import.
struct FolderBatchDocument<'a> {
    session: &'a str,
    document: &'a str,
    incarnation: u64,
}

impl FolderBatchDocument<'_> {
    fn request(&self, worker: &Mutex<WorkerHost>, command: &str, args: Value) -> Result<(), String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let env = if command == "document.close" {
            host.close_temporary(self.session, self.document, self.incarnation)
        } else {
            host.request_bound(command, Some(self.session), Some(self.document), Some(self.incarnation), None, args)
                .map(|(env, _, _)| env)
        }.map_err(host_error)?;
        if env["ok"] != true {
            return Err(worker_step_error(&env));
        }
        Ok(())
    }
}

#[allow(clippy::too_many_arguments)]
fn ai_batch_folder_run_sync(
    app: AppHandle,
    state: AsyncHandles,
    input_dir: String,
    output_dir: String,
    preset: String,
    skill_id: Option<String>,
    output_format: String,
    quality: Option<u32>,
) -> Result<AiBatchFolderReport, String> {
    let operation = worker::Operation::begin(&state.uncertain_docs, "ai_batch_folder_run").map_err(host_error)?;
    let in_path = PathBuf::from(&input_dir);
    if !in_path.is_dir() {
        return Err(format!("Input folder does not exist: {input_dir}"));
    }
    let out_path = PathBuf::from(&output_dir);
    std::fs::create_dir_all(&out_path)
        .map_err(|e| format!("Failed creating output folder: {e}"))?;

    let mut files: Vec<PathBuf> = std::fs::read_dir(&in_path)
        .map_err(|e| format!("Failed reading input folder: {e}"))?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            if !p.is_file() {
                return false;
            }
            let ext = p
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            matches!(
                ext.as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "tif" | "tiff" | "bmp" | "xcf" | "psd" | "psb" | "heic"
            )
        })
        .collect();
    files.sort();
    if files.is_empty() {
        return Err("No supported image files found in input folder.".into());
    }
    let (ext_out, is_cmyk_tiff) = match output_format.to_ascii_lowercase().as_str() {
        "jpeg" | "jpg" => ("jpg", false),
        "webp" => ("webp", false),
        "cmyk-tiff" => ("tif", true),
        _ => ("png", false),
    };
    let outputs = plan_batch_outputs(&files, &out_path, ext_out)?;
    let mut reserved: std::collections::HashSet<_> = files.iter().chain(&outputs)
        .map(|p| batch_path_key(p)).collect();

    let skill_steps = if let Some(ref sid) = skill_id {
        if sid.trim().is_empty() {
            None
        } else {
            let skills = state.agent.list_skills();
            let found = skills
                .into_iter()
                .find(|s| s.id == *sid)
                .ok_or_else(|| format!("Macro skill '{sid}' not found"))?;
            Some(
                found
                    .steps
                    .into_iter()
                    .map(|st| json!({ "command": st.command, "arguments": st.arguments, "label": st.label }))
                    .collect::<Vec<Value>>(),
            )
        }
    } else {
        None
    };

    let caps = vision::detect_platform_capabilities(&|| operation.check_active());
    operation.check_active()?;
    let work_dir = resolve_config_dir(&app).join("ai-batch-tmp");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir failed: {e}"))?;

    let mut items = Vec::with_capacity(files.len());
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let q = quality.unwrap_or(92).clamp(10, 100);

    let mut stage_output = ExportStage::batch(&out_path);
    for (file_path, dest_file) in files.into_iter().zip(outputs) {
        operation.check_active()?;
        let fname = file_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("image")
            .to_string();
        let ext_in = file_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        // Open image in worker (use composite PNG for PSD/PSB, external import for HEIC,
        // document.open for XCF, and document.importImage for all raster formats)
        let mut temp_converted: Option<PathBuf> = None;
        let open_target = if matches!(ext_in.as_str(), "psd" | "psb") {
            let tmp_comp = work_dir.join(unique_work_stem("batch-psd")).with_extension("png");
            match formats::decode_psd_composite_to_png(&file_path, &tmp_comp) {
                Ok(_) => {
                    temp_converted = Some(tmp_comp.clone());
                    tmp_comp
                }
                Err(err) => {
                    failed += 1;
                    items.push(AiBatchItemResult {
                        file: fname,
                        status: "failed".into(),
                        output_path: None,
                        detail: err,
                    });
                    continue;
                }
            }
        } else if matches!(ext_in.as_str(), "heic" | "heif" | "avif") {
            match prepare_external_import_checked(&file_path, &work_dir, &|| operation.check_active()) {
                Ok(imp) => {
                    if let Some(rp) = imp.raster_path {
                        let pb = PathBuf::from(&rp);
                        temp_converted = Some(pb.clone());
                        pb
                    } else {
                        failed += 1;
                        items.push(AiBatchItemResult {
                            file: fname,
                            status: "failed".into(),
                            output_path: None,
                            detail: "Converter produced no raster image".into(),
                        });
                        continue;
                    }
                }
                Err(err) => {
                    failed += 1;
                    items.push(AiBatchItemResult {
                        file: fname,
                        status: "failed".into(),
                        output_path: None,
                        detail: err,
                    });
                    continue;
                }
            }
        } else {
            file_path.clone()
        };

        let open_cmd = if ext_in == "xcf" {
            "document.open"
        } else {
            "document.importImage"
        };
        let open_res = {
            let mut host = state
                .worker
                .lock()
                .map_err(|_| "Worker host lock poisoned".to_string())?;
            host.request_session(
                open_cmd,
                json!({ "path": open_target.to_string_lossy() }),
            )
            .map_err(|e| e.message)
        };
        if let Some(tc) = temp_converted {
            let _ = std::fs::remove_file(tc);
        }

        let (doc_id, inc, active_lid, worker_session) = match open_res {
            Ok((env, _, _)) if env.get("ok").and_then(Value::as_bool) == Some(true) => {
                let snap = env.pointer("/data/snapshot").unwrap_or(&env["data"]["state"]);
                let did = snap["document"].as_str().filter(|s| !s.is_empty())
                    .ok_or("Missing batch document ID")?.to_owned();
                let inc_n = snap["incarnation"].as_u64().ok_or("Missing batch document incarnation")?;
                let lid = snap
                    .get("activeLayerId")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string())
                    .or_else(|| {
                        snap.get("layers")
                            .and_then(Value::as_array)
                            .and_then(|arr| arr.first())
                            .and_then(|l| l.get("id"))
                            .and_then(Value::as_str)
                            .map(|s| s.to_string())
                    })
                    .unwrap_or_default();
                let session = snap["session"].as_str().or_else(|| env["session"].as_str())
                    .filter(|s| !s.is_empty()).ok_or("Missing batch worker session")?;
                (did, inc_n, lid, session.to_owned())
            }
            Ok((env, _, _)) => {
                failed += 1;
                items.push(AiBatchItemResult {
                    file: fname,
                    status: "failed".into(),
                    output_path: None,
                    detail: env
                        .pointer("/error/message")
                        .and_then(Value::as_str)
                        .unwrap_or("Worker failed opening image")
                        .to_string(),
                });
                continue;
            }
            Err(err) => {
                failed += 1;
                items.push(AiBatchItemResult {
                    file: fname,
                    status: "failed".into(),
                    output_path: None,
                    detail: err,
                });
                continue;
            }
        };

        let batch_doc = FolderBatchDocument { session: &worker_session, document: &doc_id, incarnation: inc };
        let mut step_err: Option<String> = None;
        let mut detail_note = String::new();

        if active_lid.is_empty() && skill_steps.is_none() &&
            matches!(preset.as_str(), "auto-enhance" | "remove-bg" | "super-res-2x" | "enhance-and-upscale")
        {
            step_err = Some("Cannot resolve a target layer without layer metadata".into());
        } else if let Some(ref steps) = skill_steps {
            match execute_agent_steps_impl(
                &app,
                &state.worker,
                &state.agent,
                &work_dir,
                &doc_id,
                inc,
                steps,
                "ai-batch-skill",
                &worker_session,
            ) {
                Ok(res) => {
                    let failed_step = res
                        .get("results")
                        .and_then(Value::as_array)
                        .and_then(|arr| {
                            arr.iter()
                                .find(|r| r.get("ok").and_then(Value::as_bool) != Some(true))
                        });
                    if let Some(fs) = failed_step {
                        let cmd_name = fs.get("command").and_then(Value::as_str).unwrap_or("step");
                        let msg = fs
                            .pointer("/error/message")
                            .and_then(Value::as_str)
                            .unwrap_or("Macro step failed");
                        step_err = Some(format!("{cmd_name}: {msg}"));
                    } else {
                        detail_note = format!("Applied macro skill ({} steps)", steps.len());
                    }
                }
                Err(err) => step_err = Some(err),
            }
        } else if !active_lid.is_empty() {
            let run_local = |act: &str, sc: Option<f32>| -> Result<(), String> {
                let mut temps = TempFileGuard::default();
                let in_p = temps.path(&work_dir, "b-in", "png");
                let out_p = temps.path(&work_dir, "b-out", "png");
                let export = LayerExport::capture(&state.worker, &worker_session, &doc_id, inc, None,
                    &active_lid, &in_p, false)?;
                let in_s = in_p.to_string_lossy().to_string();
                let out_s = out_p.to_string_lossy().to_string();
                let helper_ok = match act {
                    "lift-subject" => vision::run_macos_helper(&|| operation.check_active(), &["lift-subject", &in_s, &out_s]).is_ok(),
                    "auto-enhance" => vision::run_macos_helper(&|| operation.check_active(), &["auto-enhance", &in_s, &out_s]).is_ok(),
                    "super-res" => {
                        let sc_s = format!("{:.2}", sc.unwrap_or(2.0));
                        vision::run_macos_helper(&|| operation.check_active(), &["super-res", &in_s, &out_s, &sc_s, "0.35"]).is_ok()
                    }
                    _ => false,
                };
                if !helper_ok {
                    let (w, h, mut rgba) = formats::decode_image_checked(&in_p, &|| operation.check_active())?;
                    let (ow, oh, out_rgba) = match act {
                        "lift-subject" => (w, h, vision::fallback_lift_subject_matte(&|| operation.check_active(), &rgba, w as usize, h as usize)?),
                        "auto-enhance" => {
                            vision::fallback_auto_enhance_rgba(&|| operation.check_active(), &mut rgba)?;
                            (w, h, rgba)
                        }
                        "super-res" => {
                            let (sw, sh, sbytes) = vision::fallback_super_res_rgba(&|| operation.check_active(), &rgba, w as usize, h as usize, sc.unwrap_or(2.0))?;
                            (sw as u32, sh as u32, sbytes)
                        }
                        _ => (w, h, rgba),
                    };
                    let png = formats::encode_rgba_png_checked(&|| operation.check_active(), ow, oh, &out_rgba)?;
                    std::fs::write(&out_p, png).map_err(|e| format!("write fallback png: {e}"))?;
                }
                if act == "lift-subject" {
                    export.commit(&app, "mask.fromPng", json!({
                        "layerId": active_lid, "path": out_p, "cropToLayer": false, "invert": false
                    }))?;
                } else {
                    export.commit(&app, "layer.replacePixels", json!({
                        "layerId": active_lid, "path": out_p,
                        "resizeCanvas": export.should_resize_canvas(act, &out_p)
                    }))?;
                }
                Ok(())
            };

            match preset.as_str() {
                "auto-enhance" => match run_local("auto-enhance", None) {
                    Ok(()) => detail_note = "ML Auto-Enhanced".into(),
                    Err(e) => step_err = Some(e),
                },
                "remove-bg" => match run_local("lift-subject", None) {
                    Ok(()) => detail_note = "Background removed (subject masked)".into(),
                    Err(e) => step_err = Some(e),
                },
                "super-res-2x" => match run_local("super-res", Some(2.0)) {
                    Ok(()) => detail_note = "Upscaled 2x Super-Res".into(),
                    Err(e) => step_err = Some(e),
                },
                "enhance-and-upscale" => match run_local("auto-enhance", None).and_then(|_| run_local("super-res", Some(2.0))) {
                    Ok(()) => detail_note = "Auto-Enhanced + 2x Super-Res".into(),
                    Err(e) => step_err = Some(e),
                },
                _ => {
                    detail_note = "Converted cleanly".into();
                }
            }
        }

        if let Some(err) = step_err {
            let _ = batch_doc.request(&state.worker, "document.close", json!({}));
            failed += 1;
            items.push(AiBatchItemResult {
                file: fname,
                status: "failed".into(),
                output_path: None,
                detail: err,
            });
            continue;
        }

        let exp_res = stage_output(ext_out).and_then(|staged| {
            let output = &staged.path;
            if is_cmyk_tiff {
                let tmp_flat = work_dir.join(unique_work_stem("b-cmyk")).with_extension("png");
                let flat_ok = batch_doc.request(&state.worker, "document.exportImage", json!({
                    "destPath": tmp_flat.to_string_lossy(),
                    "format": "png",
                    "quality": 100,
                    "bitDepth": 8,
                    "matteHex": "#ffffff"
                }));
                let res = flat_ok.and_then(|_| {
                    convert_rgb_to_cmyk_format(&|| operation.check_active(), &tmp_flat, output, "tiff", q, None).map(|_| ())
                });
                let _ = std::fs::remove_file(&tmp_flat);
                res
            } else {
                batch_doc.request(&state.worker, "document.exportImage", json!({
                    "destPath": output.to_string_lossy(),
                    "format": if ext_out == "jpg" { "jpeg" } else { ext_out },
                    "quality": q,
                    "bitDepth": 8
                }))
            }?;
            let alternatives = batch_output_candidates(&file_path, &out_path, ext_out)
                .filter(|path| !reserved.contains(&batch_path_key(path)));
            publish_numbered(&operation, &staged, std::iter::once(dest_file).chain(alternatives))
        });

        let _ = batch_doc.request(&state.worker, "document.close", json!({}));

        match exp_res {
            Ok(dest_file) => {
                reserved.insert(batch_path_key(&dest_file));
                succeeded += 1;
                items.push(AiBatchItemResult {
                    file: fname,
                    status: "ok".into(),
                    output_path: Some(dest_file.to_string_lossy().to_string()),
                    detail: detail_note,
                });
            }
            Err(err) => {
                failed += 1;
                items.push(AiBatchItemResult {
                    file: fname,
                    status: "failed".into(),
                    output_path: None,
                    detail: err,
                });
            }
        }
    }

    operation.check_active()?;
    Ok(AiBatchFolderReport {
        total: items.len(),
        succeeded,
        failed,
        output_dir,
        engine: caps.engine_label,
        items,
    })
}

fn resolve_config_and_channel(app: &AppHandle) -> (PathBuf, String) {
    let base = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("gimp-next-config"));
    let channel_env = std::env::var("GIMP_NEXT_CHANNEL").ok();
    let dir_env = std::env::var("GIMP_NEXT_CONFIG_DIR").ok();
    prefs::build_config_dir(base, channel_env.as_deref(), dir_env.as_deref())
}

fn resolve_config_dir(app: &AppHandle) -> PathBuf {
    resolve_config_and_channel(app).0
}

fn ensure_safe_mode_evaluated(app: &AppHandle, state: &AppState) -> SafeModeStatus {
    let mut guard = match state.safe_mode.lock() {
        Ok(g) => g,
        Err(_) => return SafeModeStatus::default(),
    };
    if let Some(ref existing) = *guard {
        return existing.clone();
    }
    let (config_dir, channel) = resolve_config_and_channel(app);
    let explicit = std::env::args().any(|a| a == "--safe-mode")
        || std::env::var("GIMP_NEXT_SAFE_MODE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
    let status = evaluate_startup_safe_mode(&config_dir, &channel, explicit);
    *guard = Some(status.clone());
    status
}

#[tauri::command]
fn get_safe_mode_status(app: AppHandle, state: State<'_, AppState>) -> SafeModeStatus {
    ensure_safe_mode_evaluated(&app, &state)
}

#[tauri::command]
fn mark_startup_healthy(app: AppHandle, state: State<'_, AppState>) -> SafeModeStatus {
    let (config_dir, _) = resolve_config_and_channel(&app);
    mark_startup_healthy_on_disk(&config_dir);
    let mut status = ensure_safe_mode_evaluated(&app, &state);
    status.consecutive_unclean_startups = 0;
    if let Ok(mut guard) = state.safe_mode.lock() {
        *guard = Some(status.clone());
    }
    status
}

#[tauri::command]
fn reset_safe_mode(app: AppHandle, state: State<'_, AppState>) -> SafeModeStatus {
    let (config_dir, channel) = resolve_config_and_channel(&app);
    mark_startup_healthy_on_disk(&config_dir);
    let clean = SafeModeStatus {
        active: false,
        reason: None,
        consecutive_unclean_startups: 0,
        channel,
        managed_by_hub: cfg!(neural_hub),
        assist_suppressed: false,
    };
    if let Ok(mut guard) = state.safe_mode.lock() {
        *guard = Some(clean.clone());
    }
    clean
}

#[tauri::command]
fn get_workspace_prefs(app: AppHandle, state: State<'_, AppState>) -> WorkspacePrefs {
    let safe = ensure_safe_mode_evaluated(&app, &state);
    if safe.active {
        return WorkspacePrefs::default();
    }
    load_prefs(&resolve_config_dir(&app))
}

#[tauri::command]
fn save_workspace_prefs(
    app: AppHandle,
    state: State<'_, AppState>,
    prefs: WorkspacePrefs,
) -> Result<WorkspacePrefs, String> {
    // D11 fix: Safe Mode returns default prefs on load; NEVER overwrite real user prefs on disk while in Safe Mode!
    if ensure_safe_mode_evaluated(&app, &state).active {
        return Ok(prefs);
    }
    save_prefs(&resolve_config_dir(&app), prefs)
}

#[tauri::command]
fn recipes_list(app: AppHandle) -> Vec<ExportRecipe> {
    load_recipes(&resolve_config_dir(&app))
}

#[tauri::command]
fn recipes_upsert(app: AppHandle, recipe: ExportRecipe) -> Result<Vec<ExportRecipe>, String> {
    upsert_recipe(&resolve_config_dir(&app), recipe)
}

#[tauri::command]
fn recipes_delete(app: AppHandle, recipe_id: String) -> Result<Vec<ExportRecipe>, String> {
    delete_recipe(&resolve_config_dir(&app), &recipe_id)
}

#[tauri::command]
fn recipes_portable_json(recipe: ExportRecipe) -> Value {
    portable_recipe_json(&recipe)
}

#[tauri::command]
fn assist_get_config(app: AppHandle, state: State<'_, AppState>) -> AssistConfig {
    let mut cfg = load_assist_config(&resolve_config_dir(&app));
    if ensure_safe_mode_evaluated(&app, &state).active {
        cfg.enabled = false;
    }
    cfg
}

#[tauri::command]
fn assist_save_config(app: AppHandle, config: AssistConfig) -> Result<AssistConfig, String> {
    save_assist_config(&resolve_config_dir(&app), config)
}

#[tauri::command]
async fn assist_test_connection(config: AssistConfig) -> ConnectionTestResult {
    let endpoint = config.endpoint_url.clone();
    tauri::async_runtime::spawn_blocking(move || test_connection(&config))
        .await
        .unwrap_or_else(|e| ConnectionTestResult {
            reachable: false,
            endpoint,
            status_code: None,
            server_info: String::new(),
            missing_nodes: Vec::new(),
            trust_boundary_notice: String::new(),
            error: Some(format!("Connection test task failed: {e}")),
        })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn assist_start_repair(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    scope: String,
    layer_id: Option<String>,
    padding: i32,
    prompt: String,
    seed: u64,
) -> Result<AssistJob, String> {
    if ensure_safe_mode_evaluated(&app, &state).active {
        return Err("SAFE_MODE_ACTIVE: Local assistance is disabled during Safe Mode".to_string());
    }
    let config_dir = resolve_config_dir(&app);
    let cfg = load_assist_config(&config_dir);
    if !cfg.enabled {
        return Err("ASSIST_DISABLED: Enable local assistance in settings first".to_string());
    }
    let (job_id, crop_path, mask_path) = state.assist.prepare_capture_paths(&config_dir)?;

    let capture_args = if scope == "layer" {
        json!({
            "cropPath": crop_path.display().to_string(),
            "maskPath": mask_path.display().to_string(),
            "scope": "layer",
            "layerId": layer_id,
            "padding": padding.clamp(0, 256)
        })
    } else {
        json!({
            "cropPath": crop_path.display().to_string(),
            "maskPath": mask_path.display().to_string(),
            "scope": "merged",
            "padding": padding.clamp(0, 256)
        })
    };

    let worker = state.worker.clone();
    let job_session = expected_session.clone();
    let job_document = document.clone();
    let (cap_resp, _, _) = tauri::async_runtime::spawn_blocking(move || {
        let mut host = worker
            .lock()
            .map_err(|_| "Worker host lock poisoned".to_string())?;
        host.request_bound(
            "assist.capturePatch",
            Some(&expected_session),
            Some(&document),
            Some(incarnation),
            None,
            capture_args,
        ).map_err(host_error)
    }).await.map_err(|e| format!("Assist capture task failed: {e}"))??;

    if cap_resp.get("ok").and_then(Value::as_bool) != Some(true) {
        let msg = cap_resp
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Capture failed")
            .to_string();
        return Err(msg);
    }

    let data = &cap_resp["data"];
    let bounds = CapturedBounds {
        x: data["bounds"]["x"].as_i64().unwrap_or(0) as i32,
        y: data["bounds"]["y"].as_i64().unwrap_or(0) as i32,
        width: data["bounds"]["width"].as_i64().unwrap_or(1) as i32,
        height: data["bounds"]["height"].as_i64().unwrap_or(1) as i32,
    };
    let src_rev = data["revision"].as_u64().unwrap_or(0);
    let patch_sha = data["patchSha256"].as_str().unwrap_or("").to_string();
    let converted = data["convertedTo8BitSrgb"].as_bool().unwrap_or(false);

    state.assist.start_job(
        &config_dir,
        &cfg,
        job_id,
        job_session,
        job_document,
        incarnation,
        src_rev,
        layer_id,
        bounds,
        crop_path,
        mask_path,
        patch_sha,
        converted,
        prompt,
        seed,
    )
}

#[tauri::command]
fn assist_list_jobs(state: State<'_, AppState>) -> Vec<AssistJob> {
    state.assist.list_jobs()
}

#[tauri::command]
fn assist_cancel_job(state: State<'_, AppState>, job_id: String) -> Result<AssistJob, String> {
    state.assist.cancel_job(&job_id)
}

#[tauri::command]
fn assist_discard_job(app: AppHandle, state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.assist.discard_job(&resolve_config_dir(&app), &job_id)
}

#[tauri::command]
fn assist_read_image(app: AppHandle, path: String) -> Result<Response, String> {
    let root = AssistJobManager::jobs_root(&resolve_config_dir(&app));
    let canon_root = std::fs::canonicalize(&root).map_err(|_| "Assist jobs directory missing".to_string())?;
    let canon_file = std::fs::canonicalize(&path).map_err(|_| "Invalid image path".to_string())?;
    if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
        return Err("Refused read outside assist-jobs directory".to_string());
    }
    let bytes = std::fs::read(&canon_file).map_err(|e| format!("Cannot read image: {e}"))?;
    Ok(Response::new(bytes))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpCanvasBinding {
    source: String, // "full-canvas" | "active-layer" | "selection-crop" | "selection-mask" | "disk-file"
    format: String, // McpImageFormat in protocol.ts
    disk_path: Option<String>,
}

#[tauri::command]
fn mcp_list_servers(app: AppHandle) -> Vec<McpServerConfig> {
    load_mcp_servers(&resolve_config_dir(&app))
        .into_iter()
        .map(|s| s.redacted_for_ui())
        .collect()
}

#[tauri::command]
fn mcp_upsert_server(
    app: AppHandle,
    server: McpServerConfig,
) -> Result<Vec<McpServerConfig>, String> {
    upsert_mcp_server(&resolve_config_dir(&app), server)
        .map(|list| list.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
fn mcp_delete_server(app: AppHandle, server_id: String) -> Result<Vec<McpServerConfig>, String> {
    delete_mcp_server(&resolve_config_dir(&app), &server_id)
        .map(|list| list.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
fn mcp_import_json(app: AppHandle, raw_json: String) -> Result<Vec<McpServerConfig>, String> {
    let parsed = parse_mcp_servers_json(&raw_json)?;
    let dir = resolve_config_dir(&app);
    let mut latest = load_mcp_servers(&dir);
    for srv in parsed {
        latest = upsert_mcp_server(&dir, srv)?;
    }
    Ok(latest.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
async fn mcp_connect_server(app: AppHandle, server_id: String) -> Result<McpConnectResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_config_dir(&app);
        let servers = load_mcp_servers(&dir);
        let target = servers
            .into_iter()
            .find(|s| s.id == server_id)
            .ok_or_else(|| format!("MCP server '{server_id}' not found"))?;
        let mut res = connect_and_list_tools(&dir, target);
        res.server = res.server.redacted_for_ui();
        Ok(res)
    })
    .await
    .map_err(|e| format!("MCP connect task failed: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn mcp_run_tool(
    app: AppHandle,
    server_id: String,
    tool_name: String,
    arguments: Value,
    bindings: Option<std::collections::HashMap<String, McpCanvasBinding>>,
    document: Option<String>,
    worker_session: Option<String>,
    incarnation: Option<u64>,
    active_layer_id: Option<String>,
    scope: Option<String>,
) -> Result<McpRunJob, String> {
    tauri::async_runtime::spawn_blocking(move || {
        mcp_run_tool_sync(
            &app,
            server_id,
            tool_name,
            arguments,
            bindings,
            document,
            worker_session,
            incarnation,
            active_layer_id,
            scope,
        )
    })
    .await
    .map_err(|e| format!("MCP tool launch failed: {e}"))?
}

fn mcp_region_from_snapshot(
    snapshot: &Value, active_layer_id: Option<&str>, layer_only: bool,
) -> Result<McpCapturedRegion, String> {
    let (x, y, width, height) = if layer_only {
        let id = active_layer_id.ok_or("Missing active layer")?;
        let (x, y, w, h) = find_layer_bounds(snapshot, id).ok_or("Active layer no longer exists")?;
        (x as i32, y as i32, w as i32, h as i32)
    } else {
        (0, 0, snapshot["width"].as_i64().ok_or("Missing canvas width")? as i32,
            snapshot["height"].as_i64().ok_or("Missing canvas height")? as i32)
    };
    Ok(McpCapturedRegion {
        x, y, width, height, mask_path: None,
        source_revision: Some(snapshot["revision"].as_u64().ok_or("Missing document revision")?),
        source_layer_id: active_layer_id.map(str::to_owned),
    })
}

#[allow(clippy::too_many_arguments)]
fn mcp_run_tool_sync(
    app: &AppHandle,
    server_id: String,
    tool_name: String,
    mut arguments: Value,
    bindings: Option<std::collections::HashMap<String, McpCanvasBinding>>,
    document: Option<String>,
    worker_session: Option<String>,
    incarnation: Option<u64>,
    active_layer_id: Option<String>,
    scope: Option<String>,
) -> Result<McpRunJob, String> {
    let state = app.state::<AppState>();
    let dir = resolve_config_dir(app);
    let server = load_mcp_servers(&dir)
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or_else(|| format!("MCP server '{server_id}' not found"))?;

    let op = worker::Operation::begin(&state.uncertain_docs, "mcp_run_tool").map_err(host_error)?;
    let context = McpBindingContext {
        worker: &state.worker,
        session: worker_session.as_deref(),
        document: document.as_deref(),
        incarnation: incarnation.unwrap_or(0),
        active_layer_id: active_layer_id.as_deref(),
        scope: scope.as_deref(),
    };
    let (captured_region, deferred_uploads, staging) = resolve_mcp_bindings(context, &dir, bindings, &mut arguments)?;

    // If inline edit requested aspect-matched dimensions (e.g. GPT Image 2 width/height in multiples of 16),
    // automatically match the captured selection's exact aspect ratio so there is zero stretching!
    if let (Some(region), Some(params_obj)) = (
        captured_region.as_ref(),
        arguments
            .get_mut("parameters")
            .and_then(Value::as_object_mut),
    ) {
        if params_obj.remove("__nc_match_aspect__").is_some() {
            let rw = (region.width.max(1)) as f64;
            let rh = (region.height.max(1)) as f64;
            let min_side = rw.min(rh);
            let max_side = rw.max(rh);
            let scale = if min_side < 512.0 {
                (512.0 / min_side).min(1536.0 / max_side)
            } else if max_side > 1536.0 {
                1536.0 / max_side
            } else {
                1.0
            };
            let w16 = ((((rw * scale) / 16.0).round() as u32) * 16).clamp(64, 2048);
            let h16 = ((((rh * scale) / 16.0).round() as u32) * 16).clamp(64, 2048);
            params_obj.insert("width".to_string(), json!(w16));
            params_obj.insert("height".to_string(), json!(h16));
        }
    }

    op.admit(|| state.mcp.start_tool_call(
        &dir,
        server,
        tool_name,
        arguments,
        deferred_uploads,
        staging,
        document,
        worker_session,
        incarnation,
        captured_region,
    ))
}

struct McpBindingContext<'a> {
    worker: &'a Mutex<WorkerHost>,
    session: Option<&'a str>,
    document: Option<&'a str>,
    incarnation: u64,
    active_layer_id: Option<&'a str>,
    scope: Option<&'a str>,
}

fn resolve_mcp_bindings(
    context: McpBindingContext<'_>,
    dir: &Path,
    bindings: Option<std::collections::HashMap<String, McpCanvasBinding>>,
    arguments: &mut Value,
) -> Result<(Option<McpCapturedRegion>, Vec<McpDeferredUpload>, Option<Arc<mcp::InputStage>>), String> {
    let McpBindingContext { worker, session, document, incarnation: inc, active_layer_id, scope } = context;
    // History always needs a complete origin. Only live captures depend on
    // the current worker, and each export rechecks it under the worker lock.
    let needs_canvas = bindings.as_ref().is_some_and(|b| b.values().any(|v| v.source != "disk-file"));
    if document.is_some() {
        let expected = session.filter(|s| !s.trim().is_empty()).ok_or("STALE_SESSION: Missing originating worker")?;
        if inc == 0 { return Err("STALE_INCARNATION: Missing document incarnation".into()); }
        if needs_canvas && worker.lock().map_err(|_| "Worker lock poisoned")?.session_id() != Some(expected) {
            return Err("STALE_SESSION: Worker session has changed".into());
        }
    } else if needs_canvas {
        return Err("Open a document before binding a canvas input".into());
    }
    let mut captured_region: Option<McpCapturedRegion> = None;
    let mut deferred_uploads: Vec<McpDeferredUpload> = Vec::new();

    let mut staging = None;
    if let Some(bind_map) = bindings {
        if !bind_map.is_empty() {
            let stage = Arc::new(mcp::InputStage::create(dir)?);
            staging = Some(stage.clone());
            let stage_dir = &stage.0;

            let mut cached_full: Option<PathBuf> = None;
            let mut cached_layer: Option<PathBuf> = None;
            let mut cached_sel_crop: Option<PathBuf> = None;
            let mut cached_sel_mask: Option<PathBuf> = None;

            let args_obj = arguments
                .as_object_mut()
                .ok_or_else(|| "MCP tool arguments must be a JSON object".to_string())?;

            // Parameter order controls staging and uploads, never placement.
            // A selection wins over the active layer, which wins over canvas.
            let has_selection = bind_map.values().any(|b| matches!(b.source.as_str(), "selection-crop" | "selection-mask"));
            let has_layer = bind_map.values().any(|b| b.source == "active-layer");
            let mut ordered: Vec<_> = bind_map.into_iter().collect();
            ordered.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            for (param_name, binding) in ordered {
                let png_path: PathBuf = match binding.source.as_str() {
                    "disk-file" => {
                        let p = binding
                            .disk_path
                            .as_deref()
                            .filter(|s| !s.trim().is_empty())
                            .ok_or_else(|| format!("Choose a file for '{param_name}'"))?;
                        PathBuf::from(p)
                    }
                    "canvas" | "full-canvas" => {
                        if let Some(ref p) = cached_full {
                            p.clone()
                        } else {
                            let doc_id = document
                                .ok_or_else(|| "Open a document before binding Full Canvas".to_string())?;
                            let dest = stage_dir.join("canvas.png");
                            let mut host = worker.lock()
                                .map_err(|_| "Worker host lock poisoned".to_string())?;
                            if !has_selection && !has_layer {
                                let state = dispatch_native_step(&mut host, doc_id, inc, session, None, "document.state", &json!({}))?;
                                if state["ok"] != true { return Err(worker_step_error(&state)); }
                                captured_region = Some(mcp_region_from_snapshot(&state["data"], active_layer_id, false)?);
                            }
                            let (resp, _, _) = host
                                .request_bound(
                                    "document.exportImage",
                                    session,
                                    Some(doc_id),
                                    Some(inc),
                                    None,
                                    json!({
                                        "destPath": dest.display().to_string(),
                                        "stripMetadata": true,
                                        "format": "png",
                                        "bitDepth": 8
                                    }),
                                )
                                .map_err(|e| format!("{}: {}", e.code, e.message))?;
                            if resp.get("ok").and_then(Value::as_bool) != Some(true) {
                                return Err(resp
                                    .pointer("/error/message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Failed to export canvas PNG")
                                    .to_string());
                            }
                            cached_full = Some(dest.clone());
                            dest
                        }
                    }
                    "active-layer" => {
                        if let Some(ref p) = cached_layer {
                            p.clone()
                        } else {
                            let doc_id = document
                                .ok_or_else(|| "Open a document before binding Active Layer".to_string())?;
                            let lid = active_layer_id
                                .ok_or_else(|| "Select a layer before binding Active Layer".to_string())?;
                            let dest = stage_dir.join("layer.png");
                            let mut host = worker.lock()
                                .map_err(|_| "Worker host lock poisoned".to_string())?;
                            let snap = fetch_snapshot_locked(&mut host, session, doc_id, inc)?;
                            let layer = find_layer_in_snapshot(&snap, lid).ok_or("Active layer no longer exists")?;
                            let kind = if layer["kind"] == "group" { "group" } else { "layer" };
                            if !has_selection {
                                captured_region = Some(mcp_region_from_snapshot(&snap, Some(lid), true)?);
                            }
                            let (resp, _, _) = host
                                .request_bound(
                                    "export.recipeRun",
                                    session,
                                    Some(doc_id),
                                    Some(inc),
                                    None,
                                    json!({
                                        "stripMetadata": true,
                                        "source": { "kind": kind, "layerId": lid },
                                        "bounds": { "mode": "layer" },
                                        "sampling": "linear",
                                        "trim": false,
                                        "outputs": [{
                                            "scale": 1.0,
                                            "destPath": dest.display().to_string(),
                                            "format": "png",
                                            "bitDepth": 8
                                        }]
                                    }),
                                )
                                .map_err(|e| format!("{}: {}", e.code, e.message))?;
                            if resp.get("ok").and_then(Value::as_bool) != Some(true) {
                                return Err(resp
                                    .pointer("/error/message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Failed to export active layer PNG")
                                    .to_string());
                            }
                            cached_layer = Some(dest.clone());
                            dest
                        }
                    }
                    "selection-crop" | "selection-mask" => {
                        if cached_sel_crop.is_none() {
                            let doc_id = document
                                .ok_or_else(|| "Open a document with a selection first".to_string())?;
                            let crop_dest = stage_dir.join("selection_crop.png");
                            let mask_dest = stage_dir.join("selection_mask.png");
                            let mut host = worker.lock()
                                .map_err(|_| "Worker host lock poisoned".to_string())?;
                            let (resp, _, _) = host
                                .request_bound(
                                    "assist.capturePatch",
                                    session,
                                    Some(doc_id),
                                    Some(inc),
                                    None,
                                    json!({
                                        "cropPath": crop_dest.display().to_string(),
                                        "maskPath": mask_dest.display().to_string(),
                                        "scope": "merged",
                                        "padding": 32
                                    }),
                                )
                                .map_err(|e| format!("{}: {}", e.code, e.message))?;
                            if resp.get("ok").and_then(Value::as_bool) != Some(true) {
                                return Err(resp
                                    .pointer("/error/message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Make a selection before binding Selection Crop / Mask")
                                    .to_string());
                            }
                            let data = &resp["data"];
                            captured_region = Some(McpCapturedRegion {
                                x: data["bounds"]["x"].as_i64().unwrap_or(0) as i32,
                                y: data["bounds"]["y"].as_i64().unwrap_or(0) as i32,
                                width: data["bounds"]["width"].as_i64().unwrap_or(1) as i32,
                                height: data["bounds"]["height"].as_i64().unwrap_or(1) as i32,
                                mask_path: Some(mask_dest.display().to_string()),
                                source_revision: data["revision"].as_u64(),
                                source_layer_id: active_layer_id.map(str::to_owned),
                            });
                            cached_sel_crop = Some(crop_dest);
                            cached_sel_mask = Some(mask_dest);
                        }
                        if binding.source == "selection-mask" {
                            cached_sel_mask.clone().unwrap()
                        } else {
                            cached_sel_crop.clone().unwrap()
                        }
                    }
                    other => {
                        return Err(format!("Unsupported canvas binding source '{other}'"));
                    }
                };

                match binding.format.as_str() {
                    "scenario-asset" | "scenario-asset-array" | "scenario-alpha-mask"
                    | "prepared-upload-url" | "prepared-upload-url-array" => {
                        // Queue upload to execute inside background thread so UI gets instant shimmer feedback!
                        deferred_uploads.push(McpDeferredUpload {
                            param_name,
                            file_path: png_path,
                            format: binding.format.clone(),
                            stage_dir: stage_dir.clone(),
                        });
                    }
                    other_fmt => {
                        let is_mask_binding = binding.source == "selection-mask";
                        let format = other_fmt.strip_suffix("-array").unwrap_or(other_fmt);
                        let image = match format {
                            "file-path" => png_path.display().to_string(),
                            "base64" | "data-uri" => mcp::encode_bound_image_for_mcp(
                                &png_path, is_mask_binding, format == "data-uri",
                            )?,
                            _ => return Err(format!("Unsupported MCP image format '{other_fmt}'")),
                        };
                        let encoded_val = if format != other_fmt { json!([image]) } else { Value::String(image) };
                        if let Some((parent_key, child_key)) = param_name.split_once('.') {
                            let entry = args_obj
                                .entry(parent_key.to_string())
                                .or_insert_with(|| json!({}));
                            if let Some(nested) = entry.as_object_mut() {
                                nested.insert(child_key.to_string(), encoded_val);
                            }
                        } else {
                            args_obj.insert(param_name, encoded_val);
                        }
                    }
                }
            }
        }
    }

    // Prompt-only tools may have no input images to establish placement.
    if captured_region.is_none() && scope == Some("layer") {
        if let (Some(doc_id), Some(lid)) = (document, active_layer_id) {
            let mut host = worker.lock().map_err(|_| "Worker host lock poisoned")?;
            let snap = fetch_snapshot_locked(&mut host, session, doc_id, inc)?;
            captured_region = Some(mcp_region_from_snapshot(&snap, Some(lid), true)?);
        }
    }
    Ok((captured_region, deferred_uploads, staging))
}

#[tauri::command]
fn mcp_cancel_job(state: State<'_, AppState>, job_id: String) -> Result<Option<McpRunJob>, String> {
    state.mcp.cancel_job(&job_id)
}

#[tauri::command]
async fn mcp_fit_candidate(
    state: State<'_, AppState>,
    app: AppHandle,
    asset_path: String,
    width: u32,
    height: u32,
    mode: Option<String>,
) -> Result<String, String> {
    let info = mcp_fit_candidate_info(state, app, asset_path, width, height, mode).await?;
    info["path"].as_str().map(str::to_owned).ok_or_else(|| "Invalid fitted path".into())
}

#[tauri::command]
async fn mcp_fit_candidate_info(
    state: State<'_, AppState>,
    app: AppHandle,
    asset_path: String,
    width: u32,
    height: u32,
    mode: Option<String>,
) -> Result<Value, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "mcp_fit_candidate_info").map_err(host_error)?;
        let root = McpManager::jobs_root(&resolve_config_dir(&app));
        fit_candidate_in_jobs(Some(&op), &root, &asset_path, width, height, mode.as_deref())
    })
    .await
    .map_err(|e| format!("MCP image fitting task failed: {e}"))?
}

fn fit_candidate_in_jobs(
    op: Option<&worker::Operation>, root: &Path, asset_path: &str, width: u32, height: u32, mode: Option<&str>,
) -> Result<Value, String> {
    let canon_root = std::fs::canonicalize(root)
        .map_err(|_| "MCP jobs root not initialized".to_string())?;
    let canon_src = std::fs::canonicalize(asset_path)
        .map_err(|e| format!("Candidate asset not found: {e}"))?;
    if !canon_src.starts_with(&canon_root) {
        return Err("Refused to process image outside mcp-jobs directory".to_string());
    }
    let parent = canon_src
        .parent()
        .ok_or_else(|| "Invalid asset parent directory".to_string())?;
    let stem = canon_src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    let mut temps = TempFileGuard::default();
    let tmp = temps.path(parent, "fit", "png");
    let check = || op.map_or(Ok(()), worker::Operation::check_active);
    let fit = match mode {
        Some("contain") => Some((mcp::ImageFit::Contain, "contain")),
        Some("cover") => Some((mcp::ImageFit::Cover, "cover")),
        Some("smart-mask") => Some((mcp::ImageFit::SmartMask, "smart-mask")),
        _ => None,
    };
    let (dst, w, h) = if let Some((fit, label)) = fit {
        let (w, h) = mcp::fit_image_to_png_dimensions_with_mode(&check, &canon_src, &tmp, width, height, fit)?;
        (parent.join(format!("{stem}_{label}_{w}x{h}.png")), w, h)
    } else {
        fit_image_to_png_dimensions(&check, &canon_src, &tmp, width, height)?;
        (parent.join(format!("{stem}_fit_{width}x{height}.png")), width.clamp(1, 16384), height.clamp(1, 16384))
    };
    if let Some(op) = op {
        op.publish(&tmp, &dst)?;
    } else {
        std::fs::rename(tmp, &dst).map_err(|e| format!("Saving fitted image: {e}"))?;
    }
    Ok(json!({"path":dst, "width":w, "height":h}))
}

#[tauri::command]
async fn mcp_query_tool(
    app: AppHandle,
    server_id: String,
    tool_name: String,
    arguments: Value,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_config_dir(&app);
        let server = load_mcp_servers(&dir)
            .into_iter()
            .find(|s| s.id == server_id)
            .ok_or_else(|| format!("MCP server '{server_id}' not found"))?;
        query_mcp_tool(&dir, server, &tool_name, arguments)
    })
    .await
    .map_err(|e| format!("MCP query task failed: {e}"))?
}

#[tauri::command]
fn mcp_list_jobs(state: State<'_, AppState>) -> Vec<McpRunJob> {
    state.mcp.list_jobs()
}

#[tauri::command]
fn mcp_discard_job(app: AppHandle, state: State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.mcp.discard_job(&resolve_config_dir(&app), &job_id)
}

#[tauri::command]
fn mcp_read_asset(app: AppHandle, path: String) -> Result<Response, String> {
    let root = McpManager::jobs_root(&resolve_config_dir(&app));
    let canon_root =
        std::fs::canonicalize(&root).map_err(|_| "MCP jobs directory missing".to_string())?;
    let canon_file = std::fs::canonicalize(&path).map_err(|_| "Invalid MCP asset path".to_string())?;
    if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
        return Err("Refused read outside mcp-jobs directory".to_string());
    }
    let bytes = std::fs::read(&canon_file).map_err(|e| format!("Cannot read MCP asset: {e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
fn mcp_start_oauth(
    app: AppHandle,
    state: State<'_, AppState>,
    server_id: String,
) -> Result<McpOAuthSession, String> {
    let config_dir = resolve_config_dir(&app);
    let server = load_mcp_servers(&config_dir)
        .into_iter()
        .find(|s| s.id == server_id)
        .ok_or_else(|| format!("MCP server '{server_id}' not found"))?;
    state.mcp_oauth.start_sign_in(config_dir, server, true)
}

#[tauri::command]
fn mcp_oauth_status(state: State<'_, AppState>) -> Option<McpOAuthSession> {
    state.mcp_oauth.current_session().map(|mut s| {
        if let Some(ref mut conn) = s.connect_result {
            conn.server = conn.server.redacted_for_ui();
        }
        s
    })
}

#[tauri::command]
fn mcp_cancel_oauth(state: State<'_, AppState>) {
    state.mcp_oauth.cancel();
}

#[tauri::command]
fn mcp_sign_out_oauth(
    app: AppHandle,
    server_id: String,
) -> Result<Vec<McpServerConfig>, String> {
    let config_dir = resolve_config_dir(&app);
    sign_out_oauth(&config_dir, &server_id)
        .map(|list| list.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
fn mcp_scan_local_apps(app: AppHandle) -> Vec<DiscoveredLocalMcp> {
    let config_dir = resolve_config_dir(&app);
    scan_local_mcp_apps(&config_dir)
}

#[tauri::command]
fn mcp_import_local_apps(
    app: AppHandle,
    picks: Vec<LocalMcpImportPick>,
) -> Result<Vec<McpServerConfig>, String> {
    let config_dir = resolve_config_dir(&app);
    import_local_mcp_servers(&config_dir, &picks)
        .map(|list| list.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
fn mcp_quick_add(app: AppHandle, raw_input: String) -> Result<Vec<McpServerConfig>, String> {
    let config_dir = resolve_config_dir(&app);
    let parsed = parse_quick_connect_input(&raw_input)?;
    let mut updated = Vec::new();
    for srv in parsed {
        updated = upsert_mcp_server(&config_dir, srv)?;
    }
    Ok(updated.into_iter().map(|s| s.redacted_for_ui()).collect())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open_url_in_browser(&url)
}

struct BatchRunGuard<'a>(&'a BatchCoordinator);

impl Drop for BatchRunGuard<'_> {
    fn drop(&mut self) {
        self.0.finish();
    }
}

fn execute_batch_internal(
    state: &AppState,
    cfg: &BatchConfig,
    dry_run: bool,
) -> Result<BatchSummary, String> {
    let operation = worker::Operation::begin(&state.uncertain_docs, "batch.resizeExport").map_err(host_error)?;
    let targets = resolve_batch_targets(cfg)?;
    let (cancel_flag, _guard) = if dry_run {
        (None, None)
    } else {
        let flag = state.batch.begin()?;
        (Some(flag), Some(BatchRunGuard(&state.batch)))
    };

    let mut items = Vec::with_capacity(targets.len());
    let mut ready_or_completed = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut collisions = 0usize;
    let mut overwrite_blocked = 0usize;
    let mut canceled = false;

    let mut stage_output = ExportStage::batch(Path::new(&cfg.output_dir));
    for (input_path, dest_path, filename, collides, exists) in targets {
        operation.check_active()?;
        if let Some(ref flag) = cancel_flag {
            if flag.load(std::sync::atomic::Ordering::SeqCst) {
                canceled = true;
                skipped += 1;
                items.push(BatchItemReport {
                    input_path,
                    dest_path: dest_path.display().to_string(),
                    filename,
                    status: "canceled".to_string(),
                    orig_width: None,
                    orig_height: None,
                    out_width: None,
                    out_height: None,
                    resized: false,
                    had_alpha: false,
                    matte_applied: cfg.format == "jpeg",
                    bytes: None,
                    warnings: Vec::new(),
                    error: Some("Canceled before processing".to_string()),
                });
                continue;
            }
        }

        if collides {
            collisions += 1;
            skipped += 1;
            items.push(BatchItemReport {
                input_path,
                dest_path: dest_path.display().to_string(),
                filename,
                status: "collision".to_string(),
                orig_width: None,
                orig_height: None,
                out_width: None,
                out_height: None,
                resized: false,
                had_alpha: false,
                matte_applied: cfg.format == "jpeg",
                bytes: None,
                warnings: Vec::new(),
                error: Some("Case-insensitive output filename collision".to_string()),
            });
            continue;
        }

        let mut blocked = |input_path, filename| {
            overwrite_blocked += 1;
            skipped += 1;
            items.push(BatchItemReport {
                input_path,
                dest_path: dest_path.display().to_string(),
                filename,
                status: "overwrite_blocked".to_string(),
                orig_width: None,
                orig_height: None,
                out_width: None,
                out_height: None,
                resized: false,
                had_alpha: false,
                matte_applied: cfg.format == "jpeg",
                bytes: None,
                warnings: Vec::new(),
                error: Some("Destination file exists (enable overwrite explicitly)".to_string()),
            });
        };
        if exists && !cfg.allow_overwrite {
            blocked(input_path, filename);
            continue;
        }

        let stage = (!dry_run && !cfg.allow_overwrite).then(|| {
            stage_output(dest_path.extension().and_then(|s| s.to_str()).unwrap_or("png"))
        }).transpose()?;
        let resp_res = {
            let mut host = state
                .worker
                .lock()
                .map_err(|_| "Worker host lock poisoned".to_string())?;
            host.request_session(
                "batch.resizeExport",
                json!({
                    "inputPath": input_path,
                    "destPath": stage.as_ref().map_or(&dest_path, |s| &s.path).display().to_string(),
                    "maxLongEdge": cfg.max_long_edge.clamp(16, 16384),
                    "format": cfg.format,
                    "quality": cfg.quality.clamp(1, 100),
                    "matteHex": cfg.matte_hex,
                    "dryRun": dry_run
                }),
            )
        };

        // A filesystem failure belongs to this item. Only cancellation
        // should interrupt the rest of the resize batch.
        let resp_res = match (stage, resp_res) {
            (Some(staged), Ok(result)) if result.0["ok"] == true => {
                match operation.publish_new(&staged, &dest_path) {
                    Ok(true) => Ok(result),
                    Ok(false) => {
                        blocked(input_path, filename);
                        continue;
                    }
                    Err(message) => {
                        operation.check_active()?;
                        Err(HostError::new("EXPORT_FAILED", message))
                    }
                }
            }
            (_, result) => result,
        };
        match resp_res {
            Ok((resp, _, _)) if resp.get("ok").and_then(Value::as_bool) == Some(true) => {
                let d = &resp["data"];
                let warnings = d["warnings"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(ToString::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                ready_or_completed += 1;
                items.push(BatchItemReport {
                    input_path,
                    dest_path: dest_path.display().to_string(),
                    filename,
                    status: if dry_run { "ready" } else { "completed" }.to_string(),
                    orig_width: d["origWidth"].as_u64().map(|v| v as u32),
                    orig_height: d["origHeight"].as_u64().map(|v| v as u32),
                    out_width: d["outWidth"].as_u64().map(|v| v as u32),
                    out_height: d["outHeight"].as_u64().map(|v| v as u32),
                    resized: d["resized"].as_bool().unwrap_or(false),
                    had_alpha: d["hadAlpha"].as_bool().unwrap_or(false),
                    matte_applied: d["matteApplied"].as_bool().unwrap_or(false),
                    bytes: d["bytes"].as_u64(),
                    warnings,
                    error: None,
                });
            }
            Ok((resp, _, _)) => {
                failed += 1;
                let msg = resp
                    .pointer("/error/message")
                    .and_then(Value::as_str)
                    .unwrap_or("Batch item failed")
                    .to_string();
                items.push(BatchItemReport {
                    input_path,
                    dest_path: dest_path.display().to_string(),
                    filename,
                    status: "failed".to_string(),
                    orig_width: None,
                    orig_height: None,
                    out_width: None,
                    out_height: None,
                    resized: false,
                    had_alpha: false,
                    matte_applied: cfg.format == "jpeg",
                    bytes: None,
                    warnings: Vec::new(),
                    error: Some(msg),
                });
            }
            Err(err) => {
                failed += 1;
                items.push(BatchItemReport {
                    input_path,
                    dest_path: dest_path.display().to_string(),
                    filename,
                    status: "failed".to_string(),
                    orig_width: None,
                    orig_height: None,
                    out_width: None,
                    out_height: None,
                    resized: false,
                    had_alpha: false,
                    matte_applied: cfg.format == "jpeg",
                    bytes: None,
                    warnings: Vec::new(),
                    error: Some(format!("{}: {}", err.code, err.message)),
                });
            }
        }
    }

    Ok(BatchSummary {
        dry_run,
        canceled,
        total: items.len(),
        ready_or_completed,
        failed,
        skipped,
        collisions,
        overwrite_blocked,
        items,
    })
}

#[tauri::command]
async fn automation_plan_batch(state: State<'_, AppState>, config: BatchConfig) -> Result<BatchSummary, String> {
    execute_batch_internal(&state, &config, true)
}

#[tauri::command]
async fn automation_run_batch(state: State<'_, AppState>, config: BatchConfig) -> Result<BatchSummary, String> {
    execute_batch_internal(&state, &config, false)
}

#[tauri::command]
fn automation_cancel_batch(state: State<'_, AppState>) {
    state.batch.cancel();
}

#[tauri::command]
async fn recovery_list(app: AppHandle) -> Result<Vec<RecoveryEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || recovery::try_list_recoverable(&resolve_config_dir(&app)))
        .await
        .map_err(|e| format!("Recovery discovery failed: {e}"))?
}

#[tauri::command]
async fn recovery_discard(app: AppHandle, doc_key: String, expected: RecoveryEntry) -> Result<recovery::DiscardStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_config_dir(&app);
        recovery::discard_if_current(&dir, &doc_key, Some(&expected))
    })
    .await
    .map_err(|e| format!("Discarding recovery data failed: {e}"))?
}

fn busy_worker_status_snapshot() -> WorkerStatus {
    let pid = worker::active_worker_pid();
    let worker_path = worker::locate_worker_binary()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    WorkerStatus {
        running: pid.is_some(),
        crashed: false,
        pid,
        session: None,
        gimp_version: Some("3.2.8".to_string()),
        worker_path,
        spawn_count: if pid.is_some() { 1 } else { 0 },
        last_exit_note: Some("Engine busy executing a command — click Restart Engine to interrupt".to_string()),
        recent_stderr: Vec::new(),
    }
}

fn checkpoint_metadata(
    resp: &Value,
    session: &str,
    revision: u64,
    width: u32,
    height: u32,
) -> Result<(u64, u32, u32), String> {
    if resp.get("session").and_then(Value::as_str) != Some(session) {
        return Err("STALE_SESSION: Recovery response came from a different worker".into());
    }
    let snapshot = resp.pointer("/data/state").or_else(|| resp.pointer("/data/snapshot"));
    let revision = snapshot.and_then(|s| s["revision"].as_u64()).unwrap_or(revision);
    let dimension = |key: &str, fallback| {
        snapshot.and_then(|s| s[key].as_u64()).and_then(|v| u32::try_from(v).ok()).unwrap_or(fallback)
    };
    let width = dimension("width", width);
    let height = dimension("height", height);
    Ok((revision, width, height))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn recovery_checkpoint(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    doc_key: String,
    expected_previous: Option<RecoveryEntry>,
    display_name: String,
    source_path: String,
    current_path: Option<String>,
    revision: u64,
    width: u32,
    height: u32,
) -> Result<RecoveryEntry, String> {
    let config_dir = resolve_config_dir(&app);
    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || {
        let cur_p = current_path.unwrap_or_default();
        let avoid: Vec<&str> = [cur_p.as_str(), source_path.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect();
        let lease = begin_checkpoint_write(&config_dir, &doc_key, &avoid, expected_previous.as_ref())?;
        let cp_path = lease.path().to_path_buf();

        let mut host = worker
            .lock()
            .map_err(|_| "Worker host lock poisoned".to_string())?;
        let session = expected_session;
        let (resp, _, _) = host
            .request_bound(
                "document.saveCopy",
                Some(&session),
                Some(&document),
                Some(incarnation),
                None,
                json!({ "destPath": cp_path.display().to_string(), "expectedRevision": revision, "compact": true }),
            )
            .map_err(|e| format!("{}: {}", e.code, e.message))?;

        if resp["ok"] != true {
            return Err(worker_step_error(&resp));
        }

        drop(host);
        let (saved_revision, width, height) = checkpoint_metadata(&resp, &session, revision, width, height)?;
        if saved_revision != revision {
            return Err("STALE_REVISION: Recovery copy does not match the requested revision".into());
        }
        let entry = record_checkpoint(
            &config_dir,
            doc_key,
            display_name,
            source_path,
            revision,
            width,
            height,
            &cp_path,
            expected_previous.as_ref(),
        )?;
        drop(lease);
        Ok(entry)
    })
    .await
    .map_err(|e| format!("Recovery checkpoint task failed: {e}"))?
}

#[tauri::command]
async fn worker_status(state: State<'_, AppState>) -> Result<WorkerStatus, String> {
    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || match worker.try_lock() {
        Ok(mut host) => Ok(host.status()),
        Err(std::sync::TryLockError::WouldBlock) => Ok(busy_worker_status_snapshot()),
        Err(std::sync::TryLockError::Poisoned(_)) => Err("Worker host lock poisoned".to_string()),
    })
    .await
    .map_err(|e| format!("Worker status task failed: {e}"))?
}

fn restart_worker(
    handles: AsyncHandles, force: bool, acknowledged_session: Option<&str>, cancel_active_only: bool,
    operation_id: Option<u64>,
) -> Result<WorkerStatus, String> {
    restart_worker_with_kill(handles, force, acknowledged_session, cancel_active_only, operation_id,
        worker::kill_worker_pid)
}

fn restart_worker_with_kill(
    handles: AsyncHandles, force: bool, acknowledged_session: Option<&str>, cancel_active_only: bool,
    operation_id: Option<u64>, kill: impl FnOnce(u32) -> bool,
) -> Result<WorkerStatus, String> {
    use std::sync::TryLockError;

    let AsyncHandles { worker, agent, uncertain_docs } = handles;
    let mut guard = uncertain_docs.lock().unwrap_or_else(|e| e.into_inner());
    if guard.restart.is_some() { return Err("Engine restart already in progress".into()); }
    let active = match (cancel_active_only, operation_id) {
        (true, Some(id)) => guard.operations.target(id),
        _ => guard.operations.active(),
    };
    if cancel_active_only {
        let target = active.as_ref().ok_or("NO_ACTIVE_REQUEST")?;
        if target.pid.is_none() {
            // No exchange to interrupt. Retain the session, document guards
            // and all other commands, even if the host lock is still held.
            if force { guard.check_restart(true, acknowledged_session, false)?; }
            guard.operations.cancel(target.operation_id);
            return Err("OPERATION_CANCELLED".into());
        }
    }
    let locked = match worker.try_lock() {
        Ok(host) => Some(host),
        Err(TryLockError::WouldBlock) => None,
        Err(TryLockError::Poisoned(_)) => return Err("Worker host lock poisoned".into()),
    };
    guard.check_restart(force, acknowledged_session, active.is_some() || locked.is_none())?;
    // No exchange can start or finish publication under this guard. Never
    // kill a PID inferred from a busy mutex or a process-global snapshot.
    if let Some(pid) = active.as_ref().and_then(|op| op.pid) {
        if !kill(pid) && worker::process_is_alive(pid) {
            return Err(format!("CANCEL_FAILED: Could not terminate engine process {pid}"));
        }
    }
    let restart = Arc::new(WorkerRestart {
        agent, force, acknowledged_session: acknowledged_session.map(str::to_owned),
        result: Default::default(),
    });
    guard.restart = Some(if let Some(target) = active.filter(|_| cancel_active_only) {
        guard.operations.cancel(target.operation_id);
        RestartKind::InterruptedExchange(restart.clone())
    } else {
        guard.operations.cancel_all();
        RestartKind::Full(restart.clone())
    });
    drop(guard);
    let _wait = RestartWait { docs: &uncertain_docs, owner: &restart };
    // Allow normal post-kill cleanup (including slow document rollback), but
    // never leave the UI waiting on a wedged non-exchange lock holder.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut host = match locked {
        Some(host) => host,
        None => loop {
            if let Some(result) = restart.result.get() { return result.clone(); }
            match worker.try_lock() {
                Ok(host) => break host,
                Err(TryLockError::Poisoned(_)) => return Err("Worker host lock poisoned".into()),
                Err(TryLockError::WouldBlock) if std::time::Instant::now() >= deadline => {
                    return restart.timeout(cancel_active_only);
                }
                Err(TryLockError::WouldBlock) => std::thread::sleep(std::time::Duration::from_millis(10)),
            }
        },
    };
    restart.finish(&mut host)
}

#[tauri::command]
async fn worker_restart(
    state: State<'_, AppState>,
    force: Option<bool>,
    acknowledged_session: Option<String>,
    cancel_active_only: Option<bool>,
    operation_id: Option<u64>,
) -> Result<WorkerStatus, String> {
    let handles = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        restart_worker(
            handles,
            force.unwrap_or(false),
            acknowledged_session.as_deref(),
            cancel_active_only.unwrap_or(false),
            operation_id,
        )
    })
    .await
    .map_err(|e| format!("Restart task failed: {e}"))?
}

#[tauri::command]
fn get_default_fixtures() -> DefaultFixtures {
    default_fixtures()
}

#[tauri::command]
async fn get_diagnostics_report(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let (config_dir, channel) = resolve_config_and_channel(&app);
    let safe_mode = ensure_safe_mode_evaluated(&app, &state);
    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || {
        let recoverable = list_recoverable(&config_dir);
        let status = match worker.try_lock() {
            Ok(mut host) => host.status(),
            Err(std::sync::TryLockError::WouldBlock) => busy_worker_status_snapshot(),
            Err(std::sync::TryLockError::Poisoned(_)) => {
                return Err("Worker host lock poisoned".to_string())
            }
        };
        Ok(json!({
            "appName": "NeuralChroma",
            "appVersion": app.package_info().version.to_string(),
            "channel": channel,
            "frozenSchemaVersion": 1,
            "safeMode": safe_mode,
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "configDir": config_dir.display().to_string(),
            "recoverableCount": recoverable.len(),
            "worker": status,
        }))
    })
    .await
    .map_err(|e| format!("Diagnostics task failed: {e}"))?
}

// Only worker responses are ambiguous. A host-side frame size rejection
// happened before dispatch and cannot have changed the document.
fn worker_outcome_uncertain(env: &Value) -> bool {
    env.pointer("/error/code").and_then(Value::as_str) == Some("FRAME_TOO_LARGE")
}

fn validate_doc_session(document: Option<&str>, expected_session: Option<&str>) -> Result<(), HostError> {
    if document.is_some() && expected_session.is_none_or(|s| s.trim().is_empty()) {
        return Err(HostError::new("INVALID_ARGUMENT", "Document commands require expectedSession"));
    }
    Ok(())
}

#[tauri::command]
async fn doc_command(
    app: AppHandle,
    state: State<'_, AppState>,
    command: String,
    expected_session: Option<String>,
    document: Option<String>,
    incarnation: Option<u64>,
    base_revision: Option<i64>,
    arguments: Option<Value>,
) -> Result<Value, String> {
    if let Err(err) = validate_doc_session(document.as_deref(), expected_session.as_deref()) {
        return Ok(err.to_envelope_json("host"));
    }
    if !is_allowed_json_command(&command) {
        return Ok(HostError::new(
            "UNSUPPORTED_OPERATION",
            format!("Disallowed command '{command}'"),
        )
        .to_envelope_json("host"));
    }

    let args = arguments.unwrap_or_else(|| json!({}));
    if let Err(err) = validate_command_arguments(&command, &args) {
        return Ok(err.to_envelope_json("host"));
    }

    let handles = state.async_handles();
    match tauri::async_runtime::spawn_blocking(move || {
        let result = {
            let mut host = match handles.worker.lock() {
                Ok(guard) => guard,
                Err(_) => {
                    return HostError::new("FAILED", "Worker host lock poisoned")
                        .to_envelope_json("host");
                }
            };

            match host.request_bound(
                &command,
                expected_session.as_deref(),
                document.as_deref(),
                incarnation,
                base_revision,
                args.clone(),
            ) {
                Ok((mut resp, _bin, _host_ms)) => {
                    if let Some(worker) = host.session_id() {
                        handles.agent.enter_worker(worker);
                    }
                    if worker_outcome_uncertain(&resp) && command != "document.snapshot" {
                        if let (Some(session), Some(doc), Some(inc)) = (host.session_id(), document.as_deref(), incarnation) {
                            report_vision_uncertainty(&mut resp, session, doc, inc,
                                |event| emit_agent_event(&app, "desktop", event));
                        }
                    }
                    resp
                }
                Err(err) => err.to_envelope_json("host"),
            }
        };

        if result.get("ok").and_then(Value::as_bool) == Some(true) {
            let worker_session = result["session"].as_str().unwrap_or_default();
            if command == "document.close" {
                if let (Some(doc), Some(inc)) = (document.as_deref(), incarnation) {
                    handles.agent.forget_document(worker_session, doc, inc);
                }
            } else if let Some(snap) = result.pointer("/data/snapshot").or_else(|| {
                result.pointer("/data/state").filter(|_| result["data"]["compact"] == true)
            }) {
                if let (Some(d), Some(inc)) = (
                    snap.get("document").and_then(Value::as_str),
                    snap.get("incarnation").and_then(Value::as_u64),
                ) {
                    let is_bg_cleanup = matches!(
                        command.as_str(),
                        "paint.cancel"
                            | "opacity.cancel"
                            | "filter.previewAbort"
                            | "document.snapshot"
                    ) || (command == "layer.setMode"
                        && args.get("preview").and_then(Value::as_bool) == Some(true));
                    if !is_bg_cleanup {
                        let force_activate = matches!(
                            command.as_str(),
                            "document.create" | "document.open" | "document.importImage" | "document.duplicate" | "document.openSmart" | "document.openFilterMask"
                        );
                        let keep_lid = handles
                            .agent
                            .active_layer(snap)
                            .or_else(|| {
                                snap.pointer("/layers/0/id")
                                    .and_then(Value::as_str)
                                    .map(String::from)
                            });
                        handles
                            .agent
                            .sync_active_doc(worker_session, d.to_string(), inc, keep_lid, force_activate);
                    }
                    let quiet = matches!(
                        command.as_str(),
                        "session.ping"
                            | "session.inventory"
                            | "session.commands"
                            | "document.snapshot"
                            | "image.histogram"
                            | "color.sample"
                            | "layer.pickAt"
                            | "text.listFonts"
                            | "export.estimateSize"
                            | "history.list"
                            | "paint.append"
                            | "opacity.update"
                            | "filter.previewUpdate"
                    );
                    if !quiet {
                        let layer_id = args
                            .get("layerId")
                            .and_then(Value::as_str)
                            .map(|s| s.to_string());
                        let detail = args
                            .get("name")
                            .or_else(|| args.get("operation"))
                            .or_else(|| args.get("preset"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        handles.agent.record_provenance(agent_server::ProvenanceEntry {
                            worker_session: worker_session.to_owned(), incarnation: inc,
                            timestamp_ms: now_millis(),
                            document_id: d.to_string(),
                            actor: "human".to_string(),
                            action: command.clone(),
                            detail,
                            layer_id,
                        });
                    }
                }
            }
        }

        result
    })
    .await
    {
        Ok(val) => Ok(val),
        Err(err) => Ok(HostError::new("FAILED", format!("Worker command task failed: {err}"))
            .to_envelope_json("host")),
    }
}

// The instance map is only a preview. A click commits the chosen mask through
// select.edge with the originating document, incarnation and base revision.
#[tauri::command]
async fn object_labels(
    state: State<'_, AppState>, document: String, incarnation: u64, expected_session: String,
    revision: i64, width: i32, height: i32, scale: f64,
) -> Result<Response, String> {
    validate_tile_rect(width, height, scale).map_err(host_error)?;
    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let input = files.path(&dir, "nc-objects", "png");
        let output = files.path(&dir, "nc-labels", "bin");
        let (env, rgba, _) = worker.lock().map_err(|_| "Worker lock poisoned")?
            .request_bound("projection.readRect", Some(&expected_session), Some(&document),
                           Some(incarnation), Some(revision), json!({
                               "x":0, "y":0, "width":width, "height":height, "scale":scale
                           })).map_err(host_error)?;
        if env["ok"] != true || rgba.len() != width as usize * height as usize * 4 ||
           env["data"]["revision"].as_i64() != Some(revision) {
            return Err("The document changed during object detection".to_owned());
        }
        image::save_buffer_with_format(&input, &rgba, width as u32, height as u32,
            image::ExtendedColorType::Rgba8, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        let meta = vision::run_macos_helper(&|| Ok(()),
            &["object-labels", &input.to_string_lossy(), &output.to_string_lossy()])?;
        let w = meta["width"].as_u64().unwrap_or(0);
        let h = meta["height"].as_u64().unwrap_or(0);
        let mut bytes = std::fs::read(output).map_err(|e| e.to_string())?;
        if !(1..=1536).contains(&w) || !(1..=1536).contains(&h) || bytes.len() != (w*h) as usize {
            return Err("Invalid object map".to_owned());
        }
        bytes.extend_from_slice(&(w as u16).to_le_bytes());
        bytes.extend_from_slice(&(h as u16).to_le_bytes());
        Ok(Response::new(bytes))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn projection_tile(
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: Option<f64>,
    mask_view: Option<serde_json::Value>,
) -> Result<Response, String> {
    let resolved_scale = scale.unwrap_or(1.0);
    validate_tile_rect(width, height, resolved_scale)
        .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || {
        let mut host = worker
            .lock()
            .map_err(|_| "Worker host lock poisoned".to_string())?;

        let (resp, pixels, host_ms) = host
            .request_bound(
                "projection.readRect",
                Some(&expected_session),
                Some(&document),
                Some(incarnation),
                None,
                json!({
                    "x": x,
                    "y": y,
                    "width": width,
                    "height": height,
                    "scale": resolved_scale,
                    "maskView": mask_view
                }),
            )
            .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

        drop(host);
        if resp.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(serde_json::to_string(&resp)
                .unwrap_or_else(|_| "Worker projection.readRect failed".to_string()));
        }

        let worker_ms = resp.get("workerMs").and_then(Value::as_f64).unwrap_or(0.0);
        let data = resp.get("data").cloned().unwrap_or_else(|| json!({}));

        let host_ms = resp["hostMs"].as_f64().unwrap_or(host_ms as f64);
        let packed = pack_tile_response(data, worker_ms, host_ms, &pixels)
            .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

        Ok(Response::new(packed))
    })
    .await
    .map_err(|e| format!("Projection tile task failed: {e}"))?
}

#[tauri::command]
async fn layer_thumbnail(
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    component: String,
    max_size: Option<i32>,
) -> Result<Response, String> {
    let size = max_size.unwrap_or(56);
    validate_thumbnail_request(&component, size)
        .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

    let worker = Arc::clone(&state.worker);
    tauri::async_runtime::spawn_blocking(move || {
        let mut host = worker
            .lock()
            .map_err(|_| "Worker host lock poisoned".to_string())?;

        let (resp, pixels, host_ms) = host
            .request_bound(
                "layer.thumbnail",
                Some(&expected_session),
                Some(&document),
                Some(incarnation),
                None,
                json!({
                    "layerId": layer_id,
                    "component": component,
                    "maxSize": size
                }),
            )
            .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

        drop(host);
        if resp.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(serde_json::to_string(&resp)
                .unwrap_or_else(|_| "Worker layer.thumbnail failed".to_string()));
        }

        let worker_ms = resp.get("workerMs").and_then(Value::as_f64).unwrap_or(0.0);
        let data = resp.get("data").cloned().unwrap_or_else(|| json!({}));

        let host_ms = resp["hostMs"].as_f64().unwrap_or(host_ms as f64);
        let packed = pack_tile_response(data, worker_ms, host_ms, &pixels)
            .map_err(|e| serde_json::to_string(&e.to_envelope_json("host")).unwrap_or(e.message))?;

        Ok(Response::new(packed))
    })
    .await
    .map_err(|e| format!("Layer thumbnail task failed: {e}"))?
}

#[tauri::command]
async fn import_external_image(state: State<'_, AppState>, app: AppHandle, path: String) -> Result<ExternalImportResult, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_external_image").map_err(host_error)?;
        let work_root = resolve_config_dir(&app).join("external-imports");
        std::fs::create_dir_all(&work_root)
            .map_err(|e| format!("Failed creating external import directory: {e}"))?;
        prepare_external_import_checked(std::path::Path::new(&path), &work_root, &|| op.check_active())
    })
    .await
    .map_err(|e| format!("External import task failed: {e}"))?
}

#[tauri::command]
async fn stage_smart_source(
    state: State<'_, AppState>, app: AppHandle, session: String, document: String,
    incarnation: u64, revision: i64, layer_id: String,
) -> Result<String, String> {
    let worker = state.worker.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (env, bytes, _) = worker.lock().map_err(|_| "Worker lock poisoned")?
            .request_bound("smart.bytes", Some(&session), Some(&document), Some(incarnation),
                Some(revision), json!({"layerId":layer_id})).map_err(host_error)?;
        if env["ok"] != true { return Err(worker_step_error(&env)); }
        let ext = match env["data"]["format"].as_str() {
            Some(ext @ ("psd" | "psb" | "png" | "jpg")) => ext,
            _ => return Err("Unsupported embedded format".into()),
        };
        let dir = resolve_config_dir(&app).join("external-imports");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut file = tempfile::Builder::new().prefix("embedded-").suffix(&format!(".{ext}"))
            .tempfile_in(&dir).map_err(|e| e.to_string())?;
        std::io::Write::write_all(&mut file, &bytes).map_err(|e| e.to_string())?;
        let (_, path) = file.keep().map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn cleanup_external_import_files(app: AppHandle, paths: Vec<String>) {
    let work_root = resolve_config_dir(&app).join("external-imports");
    let Ok(canon_root) = std::fs::canonicalize(&work_root) else {
        return;
    };
    let mut parent_dirs = std::collections::HashSet::new();
    for p in paths {
        if let Ok(canon) = std::fs::canonicalize(&p) {
            if canon.starts_with(&canon_root) && canon.is_file() {
                if let Some(parent) = canon.parent() {
                    if parent != canon_root && parent.starts_with(&canon_root) {
                        parent_dirs.insert(parent.to_path_buf());
                    }
                }
                let _ = std::fs::remove_file(&canon);
            }
        }
    }
    for dir in parent_dirs {
        let _ = std::fs::remove_dir(&dir);
    }
}

fn bytes_to_u16_ne(bytes: &[u8]) -> Vec<u16> {
    bytes
        .chunks_exact(2)
        .map(|c| u16::from_ne_bytes([c[0], c[1]]))
        .collect()
}

// Bind every layer, mask and projection tile to the same snapshot while
// allowing other commands to use the worker during file reads and encoding.
struct PsdSource<'a> {
    worker: &'a Mutex<WorkerHost>,
    document: &'a str,
    incarnation: u64,
    session: &'a str,
    revision: i64,
}

impl PsdSource<'_> {
    fn read(&self, command: &str, args: Value) -> Result<(Value, Vec<u8>, u64), String> {
        let mut host = self.worker.lock().map_err(|_| "Worker lock poisoned")?;
        self.read_locked(&mut host, command, args)
    }

    fn read_locked(&self, host: &mut WorkerHost, command: &str, args: Value) -> Result<(Value, Vec<u8>, u64), String> {
        host.request_bound(command, Some(self.session), Some(self.document), Some(self.incarnation),
            Some(self.revision), args).map_err(host_error)
    }
}

fn export_layer_mask_for_psd(
    source: &PsdSource<'_>,
    layer_id: &str,
    bit_depth: u16,
    work_dir: &Path,
    stem: &str,
    seq: usize,
) -> Option<PsdExportMask> {
    let mask_path = work_dir.join(format!("psd-m-{stem}-{seq}.gray"));
    let res = source.read("layer.exportPng",
        json!({
            "layerId": layer_id,
            "path": mask_path.to_string_lossy(),
            "raw": true,
            "mask": true,
            "bitDepth": bit_depth
        }),
    );
    let Ok((env, _, _)) = res else {
        let _ = std::fs::remove_file(&mask_path);
        return None;
    };
    if env.get("ok").and_then(Value::as_bool) != Some(true) {
        let _ = std::fs::remove_file(&mask_path);
        return None;
    }
    let d = env.get("data").unwrap_or(&Value::Null);
    let mx = d.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
    let my = d.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
    let mw = d.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
    let mh = d.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
    let disabled = d.get("disabled").and_then(Value::as_bool).unwrap_or(false);
    let raw = std::fs::read(&mask_path).unwrap_or_default();
    let _ = std::fs::remove_file(&mask_path);
    let npix = (mw as usize) * (mh as usize);
    if mw == 0 || mh == 0 {
        return None;
    }
    if bit_depth == 16 && raw.len() == npix * 2 {
        Some(PsdExportMask {
            x: mx,
            y: my,
            width: mw,
            height: mh,
            disabled,
            gray: Vec::new(),
            gray16: Some(bytes_to_u16_ne(&raw[..npix * 2])),
        })
    } else if bit_depth == 8 && raw.len() == npix {
        Some(PsdExportMask {
            x: mx,
            y: my,
            width: mw,
            height: mh,
            disabled,
            gray: raw,
            gray16: None,
        })
    } else {
        None
    }
}

fn export_psd_nodes_bottom_up(
    source: &PsdSource<'_>,
    nodes: &[Value],
    bit_depth: u16,
    work_dir: &Path,
    stem: &str,
    seq: &mut usize,
    out: &mut Vec<PsdExportLayer>,
) -> Result<(), String> {
    // GIMP snapshot lists layers top-to-bottom; Photoshop PSD/PSB stores them bottom-to-top:
    // GroupEnd (</Layer group>) -> children bottom-to-top -> GroupStart (folder header).
    for node in nodes.iter().rev() {
        if node["styleCompanion"] == true { continue; }
        let lid = node.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = node.get("kind").and_then(Value::as_str).unwrap_or("layer");
        let name = node.get("name").and_then(Value::as_str).unwrap_or("Layer").to_string();
        let opacity = node.get("opacity").and_then(Value::as_f64).unwrap_or(1.0);
        let visible = node.get("visible").and_then(Value::as_bool).unwrap_or(true);
        let mode = node.get("mode").and_then(Value::as_str).unwrap_or("normal").to_string();
        let clipped = node.get("clipped").and_then(Value::as_bool).unwrap_or(false);
        let has_mask = node.get("hasMask").and_then(Value::as_bool).unwrap_or(false);

        if lid.is_empty() {
            return Err(format!("Cannot export PSD layer '{name}' without an ID"));
        }
        if kind == "group" {
            out.push(PsdExportLayer {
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
            });
            if let Some(children) = node.get("children").and_then(Value::as_array) {
                export_psd_nodes_bottom_up(source, children, bit_depth, work_dir, stem, seq, out)?;
            }
            let mask = if has_mask {
                *seq += 1;
                Some(export_layer_mask_for_psd(source, lid, bit_depth.min(16), work_dir, stem, *seq)
                .ok_or_else(|| format!("Failed exporting PSD mask for '{name}' ({lid})"))?)
            } else {
                None
            };
            out.push(PsdExportLayer {
                kind: PsdLayerKind::GroupStart,
                name,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                opacity,
                visible,
                mode,
                clipped,
                rgba: Vec::new(),
                rgba16: None,
                mask,
            });
            continue;
        }

        *seq += 1;
        let idx = *seq;
        let raw_path = work_dir.join(format!("psd-l-{stem}-{idx}.rgba"));
        let (exp_env, _, _) = source.read("layer.exportPng", json!({
            "layerId": lid, "path": raw_path.to_string_lossy(),
            "raw": true, "psd": true, "bitDepth": bit_depth
        }))?;
        if exp_env.get("ok").and_then(Value::as_bool) != Some(true) {
            let _ = std::fs::remove_file(&raw_path);
            return Err(format!("Failed exporting PSD layer '{name}' ({lid}): {}", worker_step_error(&exp_env)));
        }
        let d = exp_env.get("data").unwrap_or(&Value::Null);
        let lx = d.get("x").and_then(Value::as_i64).unwrap_or(0) as i32;
        let ly = d.get("y").and_then(Value::as_i64).unwrap_or(0) as i32;
        let lw = d.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
        let lh = d.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
        let raw = std::fs::read(&raw_path).unwrap_or_default();
        let _ = std::fs::remove_file(&raw_path);
        let mask = if has_mask {
            Some(export_layer_mask_for_psd(source, lid, bit_depth.min(16), work_dir, stem, idx)
                .ok_or_else(|| format!("Failed exporting PSD mask for '{name}' ({lid})"))?)
        } else {
            None
        };
        let expected = (lw as usize).checked_mul(lh as usize)
            .and_then(|n| n.checked_mul(bit_depth as usize/2));
        if raw.is_empty() || expected != Some(raw.len()) {
            return Err(format!("Missing or incomplete pixels for PSD layer '{name}' ({lid})"));
        }
        let (rgba, rgba16) = if bit_depth == 16 {
            (Vec::new(), Some(bytes_to_u16_ne(&raw)))
        } else {
            (raw, None)
        };
        out.push(PsdExportLayer {
            kind: PsdLayerKind::Pixel,
            name,
            x: lx,
            y: ly,
            width: lw,
            height: lh,
            opacity,
            visible,
            mode,
            clipped,
            rgba,
            rgba16,
            mask,
        });
    }
    Ok(())
}

fn export_document_psd_internal(
    worker: &Mutex<WorkerHost>,
    document: &str,
    incarnation: u64,
    expected_session: &str,
    dest: &Path,
    is_psb: bool,
    requested_bit_depth: Option<u32>,
    work_dir: &Path,
    stem: &str,
) -> Result<Value, String> {
    export_psd_at_depth(worker, document, incarnation, expected_session, dest, is_psb,
                        requested_bit_depth, work_dir, stem, 0)
}

fn export_psd_at_depth(
    worker: &Mutex<WorkerHost>,
    document: &str,
    incarnation: u64,
    expected_session: &str,
    dest: &Path,
    is_psb: bool,
    requested_bit_depth: Option<u32>,
    work_dir: &Path,
    stem: &str,
    depth: usize,
) -> Result<Value, String> {
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    let operation = worker::Operation::begin(&host.uncertain_docs, "document.exportPsd").map_err(host_error)?;
    let (snap_env, metadata, _) = host
        .request_bound("document.snapshot", Some(expected_session), Some(document), Some(incarnation), None, json!({"psdMetadata":true,"psdLinear":requested_bit_depth==Some(32)}))
        .map_err(host_error)?;
    drop(host);
    if snap_env.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(format!("Cannot read PSD/PSB export snapshot: {}", worker_step_error(&snap_env)));
    }
    let length = |key: &str| snap_env["data"][key].as_u64()
        .and_then(|n| usize::try_from(n).ok()).ok_or("Missing PSD metadata length");
    let icc_len = length("iccLength")?;
    let exif_len = length("exifLength")?;
    if icc_len == 0 || icc_len > metadata.len() || exif_len > metadata.len() - icc_len {
        return Err("Incomplete PSD metadata payload".into());
    }
    let (icc, rest) = metadata.split_at(icc_len);
    let (exif, xmp) = rest.split_at(exif_len);
    let snap = snap_env
        .get("data")
        .and_then(|d| d.get("snapshot"))
        .ok_or("Missing snapshot")?;
    let doc_w = snap.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
    let doc_h = snap.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
    let dpi_x = snap.get("resolutionX").and_then(Value::as_f64).unwrap_or(72.0);
    let dpi_y = snap.get("resolutionY").and_then(Value::as_f64).unwrap_or(72.0);
    let doc_precision = snap.get("precision").and_then(Value::as_str).unwrap_or("u8-non-linear");
    if doc_w == 0 || doc_h == 0 {
        return Err("Document has zero dimensions".into());
    }

    let bit_depth: u16 = match requested_bit_depth {
        Some(32) => 32,
        Some(16) => 16,
        Some(8) => 8,
        _ => {
            if doc_precision.starts_with("u16")
                || doc_precision.starts_with("half")
                || doc_precision.starts_with("float")
            {
                16
            } else {
                8
            }
        }
    };

    let mut psd_layers = Vec::new();
    let mut seq = 0usize;
    let nodes = snap["layers"].as_array().ok_or("Missing PSD layer list")?;
    let source = PsdSource { worker, document, incarnation, session: expected_session, revision: snapshot_revision(snap)? };
    export_psd_nodes_bottom_up(
        &source, nodes, bit_depth, work_dir, stem, &mut seq, &mut psd_layers,
    )?;

    let mut edits = psd_edit::export_blocks(&source, nodes, &psd_layers, work_dir, depth, (doc_w,doc_h))?;
    for (index,tags) in &edits.tags {
        if tags.iter().any(|(key,_)|key==b"vmsk") {
            psd_layers[*index].mask=None;
        }
    }
    let channels = snap["alphaChannels"].as_array().map(Vec::as_slice).unwrap_or_default();
    let plane_len = doc_w as usize * doc_h as usize * (bit_depth as usize / 8);
    formats::check_alpha_budget(channels.len(), plane_len)?;
    if !channels.is_empty() {
        edits.display_info.extend(1u32.to_be_bytes());
        // Transparency is the first composite channel after RGB.
        edits.display_info.extend([0,0,255,255,0,0,0,0,0,0,0,100,1]);
    }
    for channel in channels {
        let plate=&channel["plate"];
        let spot=plate["mode"]=="spot";
        let color=if spot {plate["colorHex"].as_str().and_then(|s|u32::from_str_radix(s.trim_start_matches('#'),16).ok()).unwrap_or(0)}else{0xff0000};
        edits.display_info.extend(0u16.to_be_bytes());
        for shift in [16,8,0] { edits.display_info.extend((((color>>shift)&255) as u16*257).to_be_bytes()); }
        edits.display_info.extend(0u16.to_be_bytes());
        edits.display_info.extend((plate["solidity"].as_u64().unwrap_or(if spot{100}else{50}).min(100) as u16).to_be_bytes());
        edits.display_info.push(if spot{2}else{1});
        let name = channel["name"].as_str().ok_or("Missing alpha channel name")?;
        edits.alphas.push((name.to_owned(), vec![0; if bit_depth==32{plane_len/2}else{plane_len}]));
    }

    // Read composite projection RGBA in tiled chunks at 8-bit or 16-bit
    let mut composite8 = if bit_depth != 16 {
        vec![0u8; plane_len * 4]
    } else {
        Vec::new()
    };
    let mut composite16 = if bit_depth == 16 {
        vec![0u16; (doc_w as usize) * (doc_h as usize) * 4]
    } else {
        Vec::new()
    };
    // A live opacity gesture can change the projection without a revision bump.
    // Keep it from interleaving with any tile in this capture.
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    let tile = 1024u32;
    let mut ty = 0u32;
    while ty < doc_h {
        let th = tile.min(doc_h - ty);
        let mut tx = 0u32;
        while tx < doc_w {
            let tw = tile.min(doc_w - tx);
            operation.check_active()?;
            let (tile_env, bin, _) = source.read_locked(&mut host, "projection.readRect", json!({
                "x": tx, "y": ty, "width": tw, "height": th, "scale": 1.0, "bitDepth": bit_depth, "psd": true
            }))?;
            if tile_env["ok"] != true {
                return Err(format!("Failed exporting PSD composite at ({tx}, {ty}): {}", worker_step_error(&tile_env)));
            }
            let row_len = tw as usize * 4;
            if bin.len() != row_len * th as usize * (bit_depth as usize / 8) {
                return Err(format!("Incomplete PSD composite tile at ({tx}, {ty})"));
            }
            for row in 0..th as usize {
                let dst = ((ty as usize + row) * doc_w as usize + tx as usize) * 4;
                let src = row * row_len;
                if bit_depth == 16 {
                    for (out, pair) in composite16[dst..dst + row_len].iter_mut()
                        .zip(bin[src * 2..(src + row_len) * 2].chunks_exact(2))
                    {
                        *out = u16::from_ne_bytes([pair[0], pair[1]]);
                    }
                } else {
                    let stride=bit_depth as usize/8;
                    composite8[dst*stride..(dst + row_len)*stride].copy_from_slice(&bin[src*stride..(src + row_len)*stride]);
                }
            }
            // Read from the same locked revision as the merged image. Keep
            // coverage separate from the fourth (transparency) plane.
            for (channel, (_, plane)) in channels.iter().zip(&mut edits.alphas) {
                operation.check_active()?;
                let (env, bytes, _) = source.read_locked(&mut host, "projection.readRect", json!({
                    "x": tx, "y": ty, "width": tw, "height": th, "bitDepth": bit_depth.min(16),
                    "maskView": {"channelId":channel["id"], "grayscale":true, "opacity":1.0}
                }))?;
                let bps = bit_depth.min(16) as usize / 8;
                if env["ok"] != true || bytes.len() != row_len * th as usize * bps {
                    return Err(format!("Failed reading alpha channel at ({tx}, {ty})"));
                }
                for (y, src) in bytes.chunks_exact(row_len * bps).enumerate() {
                    let offset = ((ty as usize + y) * doc_w as usize + tx as usize) * bps;
                    for (dst, rgba) in plane[offset..].chunks_exact_mut(bps).zip(src.chunks_exact(4 * bps)) {
                        if bps == 2 {
                            dst.copy_from_slice(&u16::from_ne_bytes([rgba[0], rgba[1]]).to_be_bytes());
                        } else {
                            dst[0] = rgba[0];
                        }
                    }
                }
            }
            tx += tw;
        }
        ty += th;
    }
    drop(host);

    operation.check_active()?;
    let exported_count = psd_layers
        .iter()
        .filter(|l| l.kind != PsdLayerKind::GroupEnd)
        .count();
    let group_count = psd_layers
        .iter()
        .filter(|l| l.kind == PsdLayerKind::GroupStart)
        .count();
    // Photoshop spot plates use black for full ink. Native channels use white.
    for (channel,(_,plane)) in channels.iter().zip(&mut edits.alphas) {
        if channel["plate"]["mode"]=="spot" { for byte in plane.iter_mut() { *byte=!*byte; } }
        if bit_depth==32 {
            *plane=plane.chunks_exact(2).flat_map(|v|(u16::from_be_bytes([v[0],v[1]]) as f32 / 65535.).to_be_bytes()).collect();
        }
    }
    let mask_count = psd_layers.iter().filter(|l| l.mask.is_some()).count();

    let staged = ExportStage::new(dest.parent().unwrap_or(Path::new(".")), if is_psb { "psb" } else { "psd" })?;
    write_psd_multilayer_with_metadata(
        &staged.path,
        doc_w,
        doc_h,
        PsdWriteOptions {
            is_psb,
            bit_depth,
            dpi_x,
            dpi_y,
        },
        &psd_layers,
        &composite8,
        if bit_depth == 16 { Some(&composite16) } else { None },
        PsdMetadata { icc, exif, xmp, edits: Some(&edits) }, &|| operation.check_active(),
    )?;
    operation.publish(staged.verified_path()?, dest)?;
    let bytes = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    Ok(json!({
        "path": dest.to_string_lossy(),
        "format": if is_psb { "psb" } else { "psd" },
        "bitDepth": bit_depth,
        "bytes": bytes,
        "layerCount": exported_count,
        "groupCount": group_count,
        "maskCount": mask_count,
        "width": doc_w,
        "height": doc_h,
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn export_external_format(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    dest_path: String,
    format: String,
    quality: Option<u32>,
    bit_depth: Option<u32>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "export_external_format").map_err(host_error)?;
        export_external_format_sync(app, state, document, incarnation, expected_session, dest_path, format, quality, bit_depth)
    })
    .await
    .map_err(|e| format!("External export task failed: {e}"))?
}

fn validate_external_destination(dest: &Path, format: &str) -> Result<(), String> {
    let extensions: &[&str] = match format {
        "psd" | "psb" | "pdf" | "svg" | "gif" | "bmp" | "avif" | "exr" => &[format],
        "heic" => &["heic", "heif"],
        "cmyk-tiff" | "cmyk" => &["tif", "tiff"],
        "cmyk-jpeg" => &["jpg", "jpeg"],
        _ => return Err(format!("Unsupported external export format: {format}")),
    };
    if dest.extension().and_then(|e| e.to_str())
        .is_some_and(|ext| extensions.iter().any(|want| ext.eq_ignore_ascii_case(want))) {
        Ok(())
    } else {
        Err(format!("A {format} destination must end in .{}", extensions.join(" or .")))
    }
}

#[allow(clippy::too_many_arguments)]
fn export_external_format_sync(
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    expected_session: String,
    dest_path: String,
    format: String,
    quality: Option<u32>,
    bit_depth: Option<u32>,
) -> Result<Value, String> {
    let fmt = format.to_ascii_lowercase();
    validate_external_destination(Path::new(&dest_path), &fmt)?;
    let work_dir = resolve_config_dir(&app).join("external-exports");
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("Failed creating export scratch dir: {e}"))?;
    let stem = unique_work_stem("work");

    if fmt == "psd" || fmt == "psb" {
        let dest = std::path::Path::new(&dest_path);
        return export_document_psd_internal(
            &state.worker,
            &document,
            incarnation,
            &expected_session,
            dest,
            fmt == "psb",
            bit_depth,
            &work_dir,
            &stem,
        );
    }

    let operation = worker::Operation::begin(&state.uncertain_docs, "document.exportImage").map_err(host_error)?;
    let dest = Path::new(&dest_path);
    let mut temps = TempFileGuard::default();
    let staged = ExportStage::new(dest.parent().unwrap_or(Path::new(".")),
        dest.extension().and_then(|ext| ext.to_str()).unwrap_or(&fmt))?;
    if matches!(fmt.as_str(), "cmyk-tiff" | "cmyk" | "cmyk-jpeg") {
        // Export opaque matte-flattened RGB first (lossless BMP/high-Q JPEG), then match to CMYK ICC via Apple ColorSync
        let tmp_rgb = temps.path(&work_dir, "export-cmyk-src", "jpg");
        {
            let mut host = state.worker.lock().map_err(|_| "Worker lock poisoned".to_string())?;
            let env = export_intermediate(&mut host, &expected_session, &document, incarnation, json!({
                "destPath": tmp_rgb.to_string_lossy(),
                "format": "jpeg",
                "quality": 100,
                "matteHex": "#ffffff",
                "bitDepth": 8
            }))?;
            if env.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err("GIMP worker failed exporting intermediate RGB for CMYK conversion".into());
            }
        }
        let target_fmt = if fmt == "cmyk-jpeg" { "jpeg" } else { "tiff" };
        let bytes = convert_rgb_to_cmyk_format(&|| operation.check_active(), &tmp_rgb, &staged.path, target_fmt, quality.unwrap_or(95), None)?;
        operation.publish(staged.verified_path()?, dest)?;
        return Ok(json!({
            "path": dest_path,
            "format": fmt,
            "colorSpace": "CMYK",
            "bytes": bytes,
        }));
    }

    if fmt == "heic" || fmt == "pdf" {
        let tmp_png = temps.path(&work_dir, "export", "png");
        {
            let mut host = state.worker.lock().map_err(|_| "Worker lock poisoned".to_string())?;
            let env = export_intermediate(&mut host, &expected_session, &document, incarnation, json!({
                "destPath": tmp_png.to_string_lossy(),
                "format": "png",
                "quality": 100,
                "bitDepth": 8
            }))?;
            if env.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err("GIMP worker failed exporting intermediate PNG".into());
            }
        }
        let bytes = convert_png_to_external_format(&|| operation.check_active(), &tmp_png, &staged.path, &fmt, quality.unwrap_or(92))?;
        operation.publish(staged.verified_path()?, dest)?;
        return Ok(json!({
            "path": dest_path,
            "format": fmt,
            "bytes": bytes,
        }));
    }

    Err(format!("Unsupported external export format: {format}"))
}

fn export_intermediate(
    host: &mut WorkerHost, expected_session: &str, document: &str, incarnation: u64, args: Value,
) -> Result<Value, String> {
    host.request_bound("document.exportImage", Some(expected_session), Some(document), Some(incarnation), None, args)
        .map(|(env, _, _)| env).map_err(host_error)
}

#[tauri::command]
async fn prepare_print_png(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
) -> Result<Vec<u8>, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "prepare_print_png").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("print");
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed creating print dir: {e}"))?;
        let stem = unique_work_stem("work");
        let tmp_png = dir.join(format!("print-{stem}.png"));
        {
            let mut host = state.worker.lock().map_err(|_| "Worker lock poisoned".to_string())?;
            let env = export_intermediate(&mut host, &expected_session, &document, incarnation, json!({
                "destPath": tmp_png.to_string_lossy(),
                "format": "png",
                "quality": 100,
                "bitDepth": 8
            }))?;
            if env.get("ok").and_then(Value::as_bool) != Some(true) {
                return Err("Failed preparing document image for printing".into());
            }
        }
        let bytes = std::fs::read(&tmp_png).map_err(|e| format!("Failed reading print PNG: {e}"))?;
        let _ = std::fs::remove_file(&tmp_png);
        op.finish(bytes)
    })
    .await
    .map_err(|e| format!("Print task failed: {e}"))?
}

// --- Pillars 2, 4, 5, 6 Native macOS Vision / Metal / LAB / Refine Edge / .abr / Capture Commands ---

#[tauri::command]
async fn get_platform_capabilities(state: State<'_, AppState>) -> Result<vision::PlatformCapabilities, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "get_platform_capabilities").map_err(host_error)?;
        op.finish(vision::detect_platform_capabilities(&|| op.check_active()))
    }).await.map_err(|e| format!("Platform capability check failed: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_vision_action(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    action: String,
    scale: Option<f32>,
    denoise: Option<f32>,
    invert_mask: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "local_vision_action").map_err(host_error)?;
        local_vision_action_sync(
            &op,
            app,
            state,
            document,
            incarnation,
            expected_session,
            layer_id,
            action,
            scale,
            denoise,
            invert_mask,
        )
    })
    .await
    .map_err(|e| format!("Local vision task failed: {e}"))?
}

struct DepthMap {
    meta: Value,
    depth: Vec<u8>,
    source: Vec<u8>,
}

impl DepthMap {
    fn frame(self) -> Result<Vec<u8>, String> {
        let header = json!({"meta":self.meta, "depthLen":self.depth.len(), "srcLen":self.source.len()});
        let mut frame = worker::pack_binary_frame(&header, &self.depth).map_err(host_error)?;
        frame.extend_from_slice(&self.source);
        Ok(frame)
    }
}

fn capture_depth_map(
    dir: &Path, worker: &Mutex<WorkerHost>, document: &str, incarnation: u64,
    expected_session: &str, layer_id: &str,
) -> Result<DepthMap, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Create depth map directory: {e}"))?;
    let mut temps = TempFileGuard::default();
    let native = vision::find_macos_helper().is_some();
    let src = temps.path(dir, "depth-src", if native { "png" } else { "rgba" });
    let export = LayerExport::capture(worker, expected_session, document, incarnation, None,
        layer_id, &src, !native)?;
    let bytes = std::fs::read(&src).map_err(|e| format!("Read depth source: {e}"))?;
    let mut map = if native {
        let out = temps.path(dir, "depth", "png");
        let meta = vision::run_macos_helper(&|| export.operation.check_active(), &["depth-map", &src.to_string_lossy(), &out.to_string_lossy()])?;
        let depth = std::fs::read(out).map_err(|e| format!("Read depth PNG: {e}"))?;
        DepthMap {meta, depth, source: bytes}
    } else {
        let (w, h) = (export.width, export.height);
        let d = vision::fallback_depth_map_rgba(&|| export.operation.check_active(), &bytes, w, h)?;
        DepthMap {
            meta: json!({"ok":true,"engine":"Offline Cross-Platform Engine"}),
            depth: formats::encode_rgba_png_checked(&|| export.operation.check_active(), w as u32, h as u32, &d)?,
            source: formats::encode_rgba_png_checked(&|| export.operation.check_active(), w as u32, h as u32, &bytes)?,
        }
    };
    // Use the source export's identity, even if the worker changed during inference.
    let meta = map.meta.as_object_mut().ok_or("Invalid depth map metadata")?;
    meta.insert("revision".into(), export.revision.into());
    meta.insert("session".into(), export.session.into());
    Ok(map)
}

#[tauri::command]
async fn local_depth_map_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
) -> Result<Response, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "local_depth_map_bytes").map_err(host_error)?;
        let frame = capture_depth_map(&resolve_config_dir(&app).join("vision-work"), &state.worker, &document,
            incarnation, &expected_session, &layer_id)?.frame()?;
        op.finish(Response::new(frame))
    })
    .await
    .map_err(|e| format!("Depth map task failed: {e}"))?
}

#[allow(clippy::too_many_arguments)]
fn local_vision_action_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    action: String,
    scale: Option<f32>,
    denoise: Option<f32>,
    invert_mask: Option<bool>,
) -> Result<Value, String> {
    let dir = resolve_config_dir(&app).join("vision-work");
    if action == "depth-map" {
        let map = capture_depth_map(&dir, &state.worker, &document, incarnation,
            &expected_session, &layer_id)?;
        return op.finish(json!({"meta":map.meta,"depthPng":map.depth,"sourcePng":map.source}));
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed creating vision work dir: {e}"))?;
    let mut temps = TempFileGuard::default();
    let in_png = temps.path(&dir, "in", "png");
    let in_raw = temps.path(&dir, "in", "rgba");
    let out_png = temps.path(&dir, "out", "png");
    let has_apple = vision::find_macos_helper().is_some();
    let export = LayerExport::capture(
        &state.worker,
        &expected_session,
        &document,
        incarnation,
        None,
        &layer_id,
        if has_apple { &in_png } else { &in_raw },
        !has_apple,
    )?;
    let (lw, lh) = (export.width, export.height);

    let in_s = in_png.to_string_lossy().to_string();
    let out_s = out_png.to_string_lossy().to_string();

    // Run the native helper or the cross-platform Rust fallback outside the worker lock.
    let meta = if has_apple {
        match action.as_str() {
            "lift-subject" => vision::run_macos_helper(&|| export.operation.check_active(), &["lift-subject", &in_s, &out_s])?,
            "select-sky" => vision::run_macos_helper(&|| export.operation.check_active(), &["select-sky", &in_s, &out_s])?,
            "auto-enhance" => vision::run_macos_helper(&|| export.operation.check_active(), &["auto-enhance", &in_s, &out_s])?,
            "super-res" => {
                let sc = format!("{:.2}", scale.unwrap_or(2.0));
                let dn = format!("{:.2}", denoise.unwrap_or(0.35));
                vision::run_macos_helper(&|| export.operation.check_active(), &["super-res", &in_s, &out_s, &sc, &dn])?
            }
            _ => return Err(format!("Unsupported local Vision action: {action}")),
        }
    } else {
        let mut rgba = std::fs::read(&in_raw).map_err(|e| format!("Failed reading raw layer: {e}"))?;
        match action.as_str() {
            "lift-subject" => {
                let m = vision::fallback_lift_subject_matte(&|| export.operation.check_active(), &rgba, lw, lh)?;
                std::fs::write(&out_png, formats::encode_rgba_png_checked(&|| export.operation.check_active(), lw as u32, lh as u32, &m)?)
                    .map_err(|e| format!("write matte: {e}"))?;
                json!({ "ok": true, "engine": "cross-platform-rust", "note": "Offline saliency matte" })
            }
            "select-sky" => {
                let m = vision::fallback_select_sky_matte(&|| export.operation.check_active(), &rgba, lw, lh)?;
                std::fs::write(&out_png, formats::encode_rgba_png_checked(&|| export.operation.check_active(), lw as u32, lh as u32, &m)?)
                    .map_err(|e| format!("write sky matte: {e}"))?;
                json!({ "ok": true, "engine": "cross-platform-rust" })
            }
            "auto-enhance" => {
                vision::fallback_auto_enhance_rgba(&|| export.operation.check_active(), &mut rgba)?;
                std::fs::write(&out_png, formats::encode_rgba_png_checked(&|| export.operation.check_active(), lw as u32, lh as u32, &rgba)?)
                    .map_err(|e| format!("write enhanced: {e}"))?;
                json!({ "ok": true, "engine": "cross-platform-rust" })
            }
            "super-res" => {
                let (sw, sh, up) = vision::fallback_super_res_rgba(&|| export.operation.check_active(), &rgba, lw, lh, scale.unwrap_or(2.0))?;
                std::fs::write(&out_png, formats::encode_rgba_png_checked(&|| export.operation.check_active(), sw as u32, sh as u32, &up)?)
                    .map_err(|e| format!("write upscaled: {e}"))?;
                json!({ "ok": true, "engine": "cross-platform-rust", "width": sw, "height": sh })
            }
            _ => return Err(format!("Unsupported local Vision action: {action}")),
        }
    };

    commit_local_vision(
        &export,
        &dir.join("conflicts"),
        &out_png,
        meta,
        &layer_id,
        &action,
        invert_mask.unwrap_or(false),
        scale,
        denoise,
        |event| emit_agent_event(&app, "local-vision", event),
    )
}

// Serialize pruning and resolution so two simultaneous clicks cannot place the same PNG twice.
static VISION_CONFLICTS: Mutex<()> = Mutex::new(());

fn prune_vision_conflicts(dir: &Path, newest: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if path == newest || !name.starts_with("conflict-") || !name.ends_with(".png") {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_file() {
            if let Ok(modified) = meta.modified() {
                files.push((modified, path));
            }
        }
    }
    files.sort_unstable_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    for (i, (modified, path)) in files.into_iter().enumerate() {
        if i >= 19 || modified.elapsed().is_ok_and(|age| age > std::time::Duration::from_secs(3600)) {
            let _ = std::fs::remove_file(path);
        }
    }
}

// Only call on a worker reply. A host rejection never got as far as dispatch.
fn report_vision_uncertainty(
    env: &mut Value, session: &str, document: &str, incarnation: u64,
    emit: impl FnOnce(AgentDocumentEvent<'_>),
) {
    env["uncertainOutcome"] = json!(true);
    env["error"]["uncertainOutcome"] = json!(true);
    env["requestDocument"] = json!({ "session": session, "document": document, "incarnation": incarnation });
    emit(AgentDocumentEvent::Uncertain {
        document, incarnation, session, code: "FRAME_TOO_LARGE",
        message: "The local edit may have committed. Inspect the document before continuing.",
        exchange_seq: env["exchangeSeq"].as_u64(), restored_at: restoration_stamp(env),
    });
}

fn vision_commit_result(
    mut env: Value, session: &str, document: &str, incarnation: u64,
    emit: impl FnOnce(AgentDocumentEvent<'_>),
) -> Value {
    if worker_outcome_uncertain(&env) {
        report_vision_uncertainty(&mut env, session, document, incarnation, emit);
    }
    env
}

// Success-only IPC commands preserve the complete bound failure on rejection.
fn require_vision_commit(
    env: Value, session: &str, document: &str, incarnation: u64,
    emit: impl FnOnce(AgentDocumentEvent<'_>),
) -> Result<Value, String> {
    let env = vision_commit_result(env, session, document, incarnation, emit);
    if env["uncertainOutcome"] == true { return Err(env.to_string()); }
    if env["ok"] != true {
        return Err(worker_step_error(&env));
    }
    Ok(env)
}

#[allow(clippy::too_many_arguments)]
fn commit_local_vision(
    export: &LayerExport<'_>,
    conflicts_dir: &Path,
    out_png: &Path,
    meta: Value,
    layer_id: &str,
    action: &str,
    invert_mask: bool,
    scale: Option<f32>,
    denoise: Option<f32>,
    emit: impl FnOnce(AgentDocumentEvent<'_>),
) -> Result<Value, String> {
    let is_mask = matches!(action, "lift-subject" | "select-sky");
    let mut env = if is_mask {
        export
            .request("mask.fromPng", json!({ "layerId": layer_id, "path": out_png, "cropToLayer": false, "invert": invert_mask }))?
    } else {
        let resize = export.should_resize_canvas(action, out_png);
        export.request("layer.replacePixels", json!({
            "layerId": layer_id, "path": out_png, "resizeCanvas": resize
        }))?
    };
    if worker_outcome_uncertain(&env) {
        report_vision_uncertainty(&mut env, &export.session, export.document, export.incarnation, emit);
        return Ok(json!({ "meta": meta, "envelope": env }));
    }
    if env["ok"] == true {
        return Ok(json!({ "meta": meta, "envelope": env }));
    }
    if env["error"]["code"] != "STALE_REVISION" {
        return Err(worker_step_error(&env));
    }

    let current_revision = export.worker.lock().ok().and_then(|mut host| {
        fetch_snapshot_locked(&mut host, Some(&export.session), export.document, export.incarnation)
            .ok()
            .and_then(|snap| snapshot_revision(&snap).ok())
    });
    let _lock = VISION_CONFLICTS.lock().map_err(|_| "Conflict lock poisoned")?;
    std::fs::create_dir_all(conflicts_dir).map_err(|e| format!("Create vision conflicts directory: {e}"))?;
    if conflicts_dir.is_symlink() {
        return Err("Invalid vision conflicts directory".into());
    }
    let mut temps = TempFileGuard::default();
    let candidate = temps.path(conflicts_dir, "conflict", "png");
    export.operation.publish(out_png, &candidate)?;
    temps.keep(&candidate);
    prune_vision_conflicts(conflicts_dir, &candidate);
    Ok(json!({
        "meta": meta, "envelope": env,
        "staleConflict": {
            "code": "STALE_REVISION", "document": export.document, "incarnation": export.incarnation,
            "session": export.session, "layerId": layer_id, "action": action,
            "baseRevision": export.revision, "currentRevision": current_revision,
            "candidatePath": candidate, "isMask": is_mask, "invertMask": invert_mask,
            "scale": scale, "denoise": denoise,
            "message": "The document changed while local AI was running. Choose how to handle the AI result."
        }
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_vision_resolve_conflict(
    app: AppHandle,
    state: State<'_, AppState>,
    resolution: String,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    action: String,
    candidate_path: String,
    invert_mask: Option<bool>,
) -> Result<Value, String> {
    let worker = state.worker.clone();
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&docs, "local_vision_resolve_conflict").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work").join("conflicts");
        resolve_vision_conflict_core(
            |event| emit_agent_event(&app, "local-vision", event),
            &worker,
            &dir,
            &resolution,
            &document,
            incarnation,
            &expected_session,
            &layer_id,
            &action,
            Path::new(&candidate_path),
            invert_mask.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("Resolve vision conflict task failed: {e}"))?
}

fn reject_vision_duplicate(
    mut batch: ProtectedBatch<'_>, duplicate: Value, emit: impl Fn(AgentDocumentEvent<'_>),
) -> Result<Value, String> {
    if worker_outcome_uncertain(&duplicate) {
        let (session, document, incarnation) = (batch.session.clone(), batch.document.to_owned(), batch.incarnation);
        drop(batch);
        return require_vision_commit(duplicate, &session, &document, incarnation, emit);
    }
    if let Some(stamp) = restoration_stamp(&duplicate) {
        let snapshot = batch.snapshot()?;
        drop(batch);
        emit(AgentDocumentEvent::Updated { snapshot: &snapshot, dirty: None, count: 0, restored_at: Some(stamp) });
    }
    Err(worker_step_error(&duplicate))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn resolve_vision_conflict_core(
    emit: impl Fn(AgentDocumentEvent<'_>),
    worker: &Mutex<WorkerHost>,
    conflicts_dir: &Path,
    resolution: &str,
    document: &str,
    incarnation: u64,
    expected_session: &str,
    layer_id: &str,
    action: &str,
    candidate_path: &Path,
    invert_mask: bool,
) -> Result<Value, String> {
    let _lock = VISION_CONFLICTS.lock().map_err(|_| "Conflict lock poisoned")?;
    let invalid = "Invalid vision conflict candidate path";
    if conflicts_dir.is_symlink()
        || !candidate_path.is_absolute()
        || candidate_path.is_symlink()
        || candidate_path.components().any(|c| c == std::path::Component::ParentDir)
    {
        return Err(invalid.into());
    }
    let dir = conflicts_dir.canonicalize().map_err(|_| invalid)?;
    let path = candidate_path.canonicalize().map_err(|_| invalid)?;
    if path.parent() != Some(dir.as_path()) || !path.is_file() {
        return Err(invalid.into());
    }
    let remove = || std::fs::remove_file(&path).map_err(|e| format!("Remove vision conflict: {e}"));
    match resolution {
        "discard" => {
            remove()?;
            return Ok(json!({ "ok": true, "discarded": true }));
        }
        "open-as-document" => {
            let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
            let (mut env, _, _) = host
                .request_bound(
                    "document.importImage",
                    Some(expected_session),
                    None,
                    None,
                    None,
                    json!({ "path": path }),
                )
                .map_err(|e| format!("{}: {}", e.code, e.message))?;
            if env["ok"] != true {
                return Err(worker_step_error(&env));
            }
            // Detach the internal vision-work/conflicts staging path so Overwrite Source / Restart
            // never points at the deleted staging file.
            let opened = env.pointer("/data/state").unwrap_or(&env["data"]);
            let new_doc = opened["document"].as_str().ok_or("Missing conflict document")?.to_owned();
            let new_inc = opened["incarnation"].as_u64().ok_or("Missing conflict incarnation")?;
            let finalized = host.request_bound(
                "document.finalizeImport", Some(expected_session), Some(&new_doc), Some(new_inc),
                None, json!({ "sourcePath": "" }),
            ).map_err(host_error).and_then(|(fin, _, _)| {
                let snap = &fin["data"]["snapshot"];
                if fin["ok"] != true {
                    Err(worker_step_error(&fin))
                } else if snap["dirty"] != true || snap["importedPath"] != "" {
                    Err("Could not detach and protect the unsaved AI result".into())
                } else {
                    Ok(snap.clone())
                }
            });
            env["data"]["snapshot"] = match finalized {
                Ok(snap) => snap,
                Err(error) => {
                    // Keep the staged candidate available for retry.
                    let _ = host.close_temporary(expected_session, &new_doc, new_inc);
                    return Err(error);
                }
            };
            let cleanup_warning = std::fs::remove_file(&path)
                .err()
                .map(|e| format!("Failed removing conflict file: {e}"));
            return Ok(json!({ "ok": true, "envelope": env, "cleanupWarning": cleanup_warning }));
        }
        "place-as-layer" => {}
        _ => return Err(format!("Unknown vision conflict resolution '{resolution}'")),
    }
    let is_mask = match action {
        "lift-subject" | "select-sky" => true,
        "auto-enhance" | "super-res" => false,
        _ => return Err(format!("Unsupported local Vision action: {action}")),
    };
    let (mut batch, _) = ProtectedBatch::begin_bound(worker, Some(expected_session), document, incarnation, None)?;
    let rollback = |mut batch: ProtectedBatch<'_>, error: String, restored_at| {
        let rollback = batch.rollback();
        let seq = batch.host.exchange_seq();
        drop(batch);
        match rollback {
            Ok((_, snapshot)) => {
                emit(AgentDocumentEvent::Updated { snapshot: &snapshot, dirty: None, count: 0, restored_at });
                Err(error)
            }
            Err(reason) => {
                let message = incomplete_rollback(&error, &reason);
                emit(AgentDocumentEvent::Uncertain {
                    document, incarnation, session: expected_session, message: &message,
                    code: "INCOMPLETE_ROLLBACK", exchange_seq: Some(seq), restored_at,
                });
                Err(message)
            }
        }
    };
    let env = if is_mask {
        let duplicate = batch.dispatch("layer.duplicate", &json!({ "layerId": layer_id }))?;
        if duplicate["ok"] == true {
            // A cancelled second request returns a host error, before the
            // worker can supply a rejection envelope for the rollback below.
            let masked = duplicate["data"]["layerId"].as_str()
                .ok_or_else(|| "Missing duplicate layer ID".to_owned())
                .and_then(|id| batch.dispatch("mask.fromPng", &json!({
                    "layerId": id, "path": path, "cropToLayer": false, "invert": invert_mask,
                })));
            match masked {
                Ok(env) => merge_shortcut_damage(env, &[&duplicate]),
                Err(error) => return rollback(batch, error, restoration_stamp(&duplicate)),
            }
        } else if duplicate["error"]["code"] == "INVALID_TARGET" {
            // The original layer has been deleted. The matte is still usable on its own.
            merge_shortcut_damage(batch.dispatch("layer.pastePng", &json!({ "path": path, "name": "AI Matte Result" }))?, &[&duplicate])
        } else {
            return reject_vision_duplicate(batch, duplicate, emit);
        }
    } else {
        batch.dispatch("layer.pastePng", &json!({ "path": path, "name": format!("AI {action} Result") }))?
    };
    if env["ok"] != true && !worker_outcome_uncertain(&env) {
        return rollback(batch, worker_step_error(&env), restoration_stamp(&env));
    }
    let env = require_vision_commit(env, &batch.session, document, incarnation, emit)?;
    drop(batch);
    let cleanup_warning = std::fs::remove_file(&path)
        .err()
        .map(|e| format!("Failed removing conflict file: {e}"));
    Ok(json!({ "ok": true, "envelope": env, "cleanupWarning": cleanup_warning }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_content_aware_fill(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "local_content_aware_fill").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let src_raw = temps.path(&dir, "caf-src", "rgba");
        let out_raw = temps.path(&dir, "caf-out", "rgba");
        let export = LayerExport::capture(
            &state.worker,
            &expected_session,
            &document,
            incarnation,
            None,
            &layer_id,
            &src_raw,
            true,
        )?;
        let (w, h, ox, oy) = (export.width, export.height, export.x, export.y);

        let mut rgba = std::fs::read(&src_raw).map_err(|e| format!("read raw failed: {e}"))?;
        let mut mask = vec![false; w * h];
        let lx0 = x.saturating_sub(ox).clamp(0, w as i32) as usize;
        let ly0 = y.saturating_sub(oy).clamp(0, h as i32) as usize;
        let lx1 = x.saturating_add(width).saturating_sub(ox).clamp(0, w as i32) as usize;
        let ly1 = y.saturating_add(height).saturating_sub(oy).clamp(0, h as i32) as usize;
        for y in ly0..ly1 {
            export.operation.check_active()?;
            for x in lx0..lx1 {
                mask[y * w + x] = true;
            }
        }
        vision::patchmatch_inpaint_rgba(&|| export.operation.check_active(), &mut rgba, &mask, w, h)?;
        std::fs::write(&out_raw, &rgba).map_err(|e| format!("write raw failed: {e}"))?;

        let env = export.commit(&app,
            "layer.replacePixels",
            json!({
                "layerId": layer_id, "path": out_raw, "raw": true, "width": w, "height": h,
            }),
        )?;
        state.agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: export.session.clone(), incarnation,
            timestamp_ms: now_millis(),
            document_id: document,
            actor: "patchmatch-rust".into(),
            action: "content-aware-fill".into(),
            detail: format!(
                "Offline multi-scale border-diffusion inpaint [{x},{y},{width}x{height}]"
            ),
            layer_id: Some(layer_id),
        });
        Ok(json!({ "engine": "patchmatch-rust", "envelope": env }))
    })
    .await
    .map_err(|e| format!("Content-aware fill task failed: {e}"))?
}

fn is_loopback_llm_endpoint(cfg: &llm::LlmConfig) -> bool {
    if cfg.provider != "ollama" {
        return false;
    }
    let endpoint = cfg.effective_endpoint();
    let after = endpoint.strip_prefix("http://").or_else(|| endpoint.strip_prefix("https://")).unwrap_or("");
    let authority = after.split(['/', '?', '#']).next().unwrap_or("");
    mcp::is_loopback_authority(authority)
}

fn valid_rgb_hex(color: &str) -> bool {
    color.strip_prefix('#').is_some_and(|hex| hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn ocr_text_layer(
    block: &Value,
    index: usize,
    ox: i32,
    oy: i32,
    prefix: &str,
    limit: usize,
) -> Option<(String, Value)> {
    let text = block["text"].as_str()?.trim();
    if text.is_empty() || text.len() > 8192 || text.contains('\0') {
        return None;
    }
    let x = i32::try_from(block["x"].as_i64()?).ok()?.checked_add(ox)?;
    let y = i32::try_from(block["y"].as_i64()?).ok()?.checked_add(oy)?;
    let size = block.get("fontSizePx").or_else(|| block.get("fontSize")).map_or(Some(32.0), Value::as_f64)?;
    let color = block["colorHex"].as_str().unwrap_or("#FFFFFF");
    if !(4.0..=1000.0).contains(&size) || !valid_rgb_hex(color) {
        return None;
    }
    let short: String = text.chars().take(limit).collect();
    let args = json!({
        "name": format!("{prefix} {} · {short}", index + 1),
        "content": text,
        "font": "Sans-serif",
        "fontSize": size,
        "colorHex": color,
        "x": x,
        "y": y,
    });
    Some((short, args))
}

// Use the same bounded, validated list for masking, creation and the IPC result.
fn prepare_ocr_layers(ocr: &Value, w: usize, h: usize, ox: i32, oy: i32) -> Vec<(Value, Value)> {
    let mut layers = Vec::new();
    for block in ocr["blocks"].as_array().into_iter().flatten() {
        let Some((_, args)) = ocr_text_layer(block, layers.len(), ox, oy, "OCR", 22) else { continue };
        let valid = [("x", "width", w), ("y", "height", h)].iter().all(|&(pos, size, limit)| {
            block[pos].as_u64().is_some_and(|n| n < limit as u64)
                && block[size].as_u64().is_some_and(|n| n > 0 && n <= limit as u64)
        });
        if !valid {
            continue;
        }
        let mut meta = block.clone();
        meta["fontSize"] = args["fontSize"].clone();
        layers.push((meta, args));
        if layers.len() == 24 {
            break;
        }
    }
    layers
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_ocr_derasterize_text(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    inpaint_background: Option<bool>,
    allow_cloud_fallback: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "local_ocr_derasterize_text").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let in_png = temps.path(&dir, "ocr-in", "png");
        let out_raw = temps.path(&dir, "ocr-clean", "rgba");
        let export = LayerExport::capture(
            &state.worker, &expected_session, &document, incarnation, None,
            &layer_id, &in_png, false,
        )?;
        let (w, h, ox, oy) = (export.width, export.height, export.x, export.y);

        // Cross-platform OCR pipeline: Apple Vision (macOS) -> Tesseract CLI (Linux/Windows) -> Vision-LLM fallback
        let (engine_label, ocr_res) = if vision::find_macos_helper().is_some() {
            ("apple-vision", vision::run_macos_helper(&|| export.operation.check_active(), &["ocr-text", &in_png.to_string_lossy()])?)
        } else if let Ok(out) = vision::command_output(&|| op.check_active(), crate::cli_command("tesseract")
            .args([in_png.to_string_lossy().as_ref(), "stdout", "tsv"]))
        {
            if out.status.success() {
                let tsv = String::from_utf8_lossy(&out.stdout);
                let mut parsed_blocks = Vec::new();
                for line in tsv.lines().skip(1) {
                    op.check_active()?;
                    let cols: Vec<&str> = line.split('\t').collect();
                    if cols.len() >= 12 {
                        let txt = cols[11].trim();
                        let conf: f64 = cols[10].parse().unwrap_or(-1.0);
                        if !txt.is_empty() && conf >= 45.0 {
                            let x: i64 = cols[6].parse().unwrap_or(0);
                            let y: i64 = cols[7].parse().unwrap_or(0);
                            let bw: i64 = cols[8].parse().unwrap_or(24);
                            let bh: i64 = cols[9].parse().unwrap_or(24);
                            parsed_blocks.push(json!({
                                "text": txt, "x": x, "y": y, "width": bw, "height": bh,
                                "fontSizePx": ((bh as f64 * 0.82).round() as i64).clamp(12, 240),
                                "colorHex": "#FFFFFF", "confidence": conf / 100.0
                            }));
                        }
                    }
                }
                ("tesseract", json!({ "blocks": parsed_blocks }))
            } else {
                return Err("OCR De-Rasterize uses Apple Vision on macOS, Tesseract CLI on Linux/Windows, or a configured Vision-LLM.".into());
            }
        } else {
            op.check_active()?;
            let cfg = llm::load_llm_config(&resolve_config_dir(&app));
            let allow_cloud = allow_cloud_fallback.unwrap_or(false);
            let can_use_local_ollama = is_loopback_llm_endpoint(&cfg);
            let can_use_cloud_llm = allow_cloud && !cfg.api_key.trim().is_empty();
            if can_use_local_ollama || can_use_cloud_llm {
                let png_bytes = std::fs::read(&in_png).map_err(|e| format!("read ocr png: {e}"))?;
                let b64 = agent_server::encode_base64_str(&png_bytes);
                let raw = llm::call_vision_llm(
                    Some(&op), &cfg,
                    "Extract every visible text block in this image. Return ONLY JSON: {\"blocks\":[{\"text\":\"...\",\"x\":int,\"y\":int,\"width\":int,\"height\":int,\"fontSizePx\":int,\"colorHex\":\"#RRGGBB\"}]} in pixel coordinates.",
                    &format!("Image dimensions: {w}x{h}. Extract all text blocks accurately."),
                    &[b64.as_str()],
                )?;
                let engine = if can_use_local_ollama { "local-ollama" } else { "vision-llm" };
                (engine, llm::extract_json_value(&raw)?)
            } else {
                return Err("Offline OCR De-Rasterize uses Apple Vision on macOS, local `tesseract` CLI, or loopback Ollama. Install `tesseract` locally (cloud Vision-LLM upload is disabled by default for offline privacy).".into());
            }
        };
        op.check_active()?;
        let layers = prepare_ocr_layers(&ocr_res, w, h, ox, oy);
        if layers.is_empty() {
            return Ok(json!({
                "engine": engine_label, "createdLayers": 0, "detectedCount": 0, "blocks": [], "snapshot": null,
            }));
        }

        let inpaint = inpaint_background.unwrap_or(true);
        if inpaint {
            let (dw, dh, mut rgba) = formats::decode_image_checked(&in_png, &|| export.operation.check_active())?;
            if (dw as usize, dh as usize) != (w, h) {
                return Err("OCR layer dimensions changed".into());
            }
            let mut mask = vec![false; w * h];
            for (block, _) in &layers {
                op.check_active()?;
                let x = block["x"].as_u64().unwrap() as usize;
                let y = block["y"].as_u64().unwrap() as usize;
                let x1 = (x + block["width"].as_u64().unwrap() as usize + 3).min(w);
                let y1 = (y + block["height"].as_u64().unwrap() as usize + 3).min(h);
                for row in y.saturating_sub(3)..y1 {
                    mask[row * w + x.saturating_sub(3)..row * w + x1].fill(true);
                }
            }
            vision::patchmatch_inpaint_rgba(&|| export.operation.check_active(), &mut rgba, &mask, w, h)?;
            std::fs::write(&out_raw, &rgba).map_err(|e| format!("write clean raw: {e}"))?;
        }

        let mut blocks_meta = Vec::with_capacity(layers.len());
        let latest_snap = export.begin_batch()?.transaction_emitting(&app, "local-ocr", |batch| {
            if inpaint {
                batch.commit("layer.replacePixels", json!({
                    "layerId": layer_id, "path": out_raw, "raw": true, "width": w, "height": h,
                }))?;
            }
            let mut latest = None;
            for (meta, args) in layers {
                let env = batch.commit("text.create", args)?;
                latest = env.pointer("/data/snapshot").cloned();
                blocks_meta.push(meta);
            }
            Ok(latest)
        })?;

        let created_layers = blocks_meta.len();
        state.agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: export.session.clone(), incarnation,
            timestamp_ms: now_millis(),
            document_id: document,
            actor: engine_label.into(),
            action: "ocr-derasterize-text".into(),
            detail: format!("Extracted {created_layers} editable text layer(s) via {engine_label}"),
            layer_id: Some(layer_id),
        });
        Ok(json!({
            "engine": engine_label,
            "createdLayers": created_layers,
            "detectedCount": created_layers,
            "blocks": blocks_meta,
            "snapshot": latest_snap,
        }))
    })
    .await
    .map_err(|e| format!("OCR task failed: {e}"))?
}

#[tauri::command]
async fn local_explode_to_layers(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    include_ocr: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "local_explode_to_layers").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let src_png = temps.path(&dir, "exp-src", "png");
        let fg_matte_png = temps.path(&dir, "exp-fg", "png");
        let sky_matte_png = temps.path(&dir, "exp-sky", "png");
        let bg_clean_png = temps.path(&dir, "exp-bgclean", "png");
        let export = LayerExport::capture(
            &state.worker,
            &expected_session,
            &document,
            incarnation,
            None,
            &layer_id,
            &src_png,
            false,
        )?;
        let (w, h, ox, oy) = (export.width, export.height, export.x, export.y);

        let src_s = src_png.to_string_lossy().to_string();
        let fg_s = fg_matte_png.to_string_lossy().to_string();
        let sky_s = sky_matte_png.to_string_lossy().to_string();

        let has_apple = vision::find_macos_helper().is_some();
        let has_fg = if has_apple {
            vision::run_macos_helper(&|| export.operation.check_active(), &["lift-subject", &src_s, &fg_s]).is_ok() && fg_matte_png.is_file()
        } else {
            // Use the same exported pixels for both mattes, including on non-Apple hosts.
            let (_, _, rgba) = formats::decode_image_checked(&src_png, &|| export.operation.check_active())?;
            let fg = vision::fallback_lift_subject_matte(&|| export.operation.check_active(), &rgba, w, h)?;
            formats::write_rgba_png_checked(&|| export.operation.check_active(), &fg_matte_png, w as u32, h as u32, &fg)?;
            let sky = vision::fallback_select_sky_matte(&|| export.operation.check_active(), &rgba, w, h)?;
            formats::write_rgba_png_checked(&|| export.operation.check_active(), &sky_matte_png, w as u32, h as u32, &sky)?;
            fg_matte_png.is_file()
        };
        export.operation.check_active()?;
        let has_sky = if has_apple {
            vision::run_macos_helper(&|| export.operation.check_active(), &["select-sky", &src_s, &sky_s]).is_ok() && sky_matte_png.is_file()
        } else {
            sky_matte_png.is_file()
        };

        export.operation.check_active()?;
        // Finish all image processing and OCR before taking the worker lock for the edits.
        let mut layers = Vec::new();
        // Inpaint the background when the foreground mask leaves enough context.
        if has_fg {
            if let (Ok((sw, sh, mut bg_rgba)), Ok((mw, mh, fg_rgba))) =
                (formats::decode_image_checked(&src_png, &|| export.operation.check_active()), formats::decode_image_checked(&fg_matte_png, &|| export.operation.check_active()))
            {
                if sw == mw && sh == mh && sw as usize == w && sh as usize == h {
                    let mask: Vec<bool> = fg_rgba.chunks_exact(4).map(|px| px[3] > 64).collect();
                    let fg_pix = mask.iter().filter(|&&b| b).count();
                    if fg_pix > 32 && fg_pix < (w * h * 9 / 10) {
                        vision::patchmatch_inpaint_rgba(&|| export.operation.check_active(), &mut bg_rgba, &mask, w, h)?;
                        formats::write_rgba_png_checked(&|| export.operation.check_active(), &bg_clean_png, sw, sh, &bg_rgba)?;
                        layers.push(("Clean Background (Inpainted)", &bg_clean_png, None));
                    }
                }
            }
        }

        if has_sky {
            if let Ok((_, _, sky_rgba)) = formats::decode_image_checked(&sky_matte_png, &|| export.operation.check_active()) {
                let sky_pix = sky_rgba.chunks_exact(4).filter(|px| px[3] > 128).count();
                if sky_pix > w * h / 40 {
                    layers.push(("Sky Layer", &src_png, Some(&sky_matte_png)));
                }
            }
        }
        if has_fg {
            layers.push(("Foreground Subject", &src_png, Some(&fg_matte_png)));
        }
        let ocr = include_ocr
            .unwrap_or(true)
            .then(|| vision::run_macos_helper(&|| export.operation.check_active(), &["ocr-text", &src_s]).ok())
            .flatten();

        export.operation.check_active()?;
        let mut created_layers = Vec::new();
        let mut latest_snap = None;
        export.begin_batch()?.transaction_emitting(&app, "local-explode", |batch| {
            for (name, path, matte) in layers {
                let mut env = batch.commit(
                    "layer.pastePng",
                    json!({
                        "path": path, "name": name, "x": ox, "y": oy,
                    }),
                )?;
                if let Some(matte) = matte {
                    let id = env["data"]["layerId"].as_str().ok_or("Missing pasted layer ID")?;
                    env = batch.commit(
                        "mask.fromPng",
                        json!({
                            "layerId": id, "path": matte, "cropToLayer": false, "invert": false,
                        }),
                    )?;
                }
                created_layers.push(name.to_owned());
                latest_snap = env.pointer("/data/snapshot").cloned();
            }
            if let Some(blocks) = ocr.as_ref().and_then(|v| v["blocks"].as_array()) {
                for (i, block) in blocks.iter().take(12).enumerate() {
                    if let Some((short, args)) = ocr_text_layer(block, i, ox, oy, "Text", 18) {
                        let env = batch.commit("text.create", args)?;
                        created_layers.push(format!("Text: {short}"));
                        latest_snap = env.pointer("/data/snapshot").cloned();
                    }
                }
            }
            Ok(())
        })?;
        let engine = if has_apple { "apple-vision" } else { "cross-platform-rust" };
        state.agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: export.session.clone(), incarnation,
            timestamp_ms: now_millis(),
            document_id: document,
            actor: engine.into(),
            action: "explode-to-layers".into(),
            detail: format!("Decomposed flat layer into {} semantic layers", created_layers.len()),
            layer_id: Some(layer_id),
        });
        Ok(json!({
            "engine": engine,
            "createdLayers": created_layers,
            "snapshot": latest_snap,
        }))
    })
    .await
    .map_err(|e| format!("Explode layers task failed: {e}"))?
}

#[tauri::command]
async fn portrait_landmarks(
    app: AppHandle, state: State<'_, AppState>, document: String, incarnation: u64,
    expected_session: String, layer_id: String,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut temps = TempFileGuard::default();
        let png = temps.path(&dir, "landmarks", "png");
        let export = LayerExport::capture(&state.worker, &expected_session, &document,
            incarnation, None, &layer_id, &png, false)?;
        vision::run_macos_helper(&|| export.operation.check_active(), &["face-landmarks", &png.to_string_lossy()])
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_portrait_retouch(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    skin_smooth: f32,
    eye_brighten: f32,
    lip_vibrance: f32,
    allow_cloud_fallback: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "local_portrait_retouch").map_err(host_error)?;
    let dir = resolve_config_dir(&app).join("vision-work");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let in_png = temps.path(&dir, "port-in", "png");
    let out_png = temps.path(&dir, "port-out", "png");
    let export = LayerExport::capture(
        &state.worker, &expected_session, &document, incarnation, None,
        &layer_id, &in_png, false,
    )?;
    let (w, h, ox, oy) = (export.width, export.height, export.x, export.y);

    let (faces, portrait_engine, portrait_detail) = if vision::find_macos_helper().is_some() {
        let lm = vision::run_macos_helper(&|| export.operation.check_active(), &["face-landmarks", &in_png.to_string_lossy()])?;
        let detected = lm.get("faces").and_then(Value::as_array).cloned().unwrap_or_default();
        let detail = format!("Detected {} face(s) via Apple Vision VNDetectFaceLandmarksRequest", detected.len());
        (detected, "apple-vision".to_string(), detail)
    } else {
        // Offline-first fallback: use loopback Ollama or explicit cloud opt-in if enabled;
        // never assume the center of an image contains a face.
        let cfg = llm::load_llm_config(&resolve_config_dir(&app));
        let allow_cloud = allow_cloud_fallback.unwrap_or(false);
        let can_use_local_ollama = is_loopback_llm_endpoint(&cfg);
        let can_use_cloud_llm = allow_cloud && !cfg.api_key.trim().is_empty();
        let mut fallback_faces = Vec::new();
        let engine = if can_use_local_ollama { "local-ollama" } else { "vision-llm" };
        if can_use_local_ollama || can_use_cloud_llm {
            if let Ok(png_bytes) = std::fs::read(&in_png) {
                let b64 = agent_server::encode_base64_str(&png_bytes);
                if let Ok(raw) = llm::call_vision_llm(
                    Some(&op), &cfg,
                    "Detect human faces in pixel coords. Return ONLY JSON: {\"faces\":[{\"faceBox\":[x,y,w,h]}]}",
                    &format!("Image {w}x{h}."),
                    &[b64.as_str()],
                ) {
                    if let Ok(v) = llm::extract_json_value(&raw) {
                        if let Some(arr) = v.get("faces").and_then(Value::as_array) {
                            if !arr.is_empty() {
                                fallback_faces = arr.clone();
                            }
                        }
                    }
                }
            }
        }
        op.check_active()?;
        if fallback_faces.is_empty() {
            return Ok(json!({
                "faceCount": 0, "facesDetected": 0, "faces": [],
                "engine": "Offline Cross-Platform Engine",
                "note": "No face detector returned a face. Retouch skipped and the layer is unchanged."
            }));
        }
        let detail = format!("Detected {} face(s) via {engine}", fallback_faces.len());
        (fallback_faces, engine.to_string(), detail)
    };
    if faces.is_empty() {
        return Err("No faces detected in this layer.".into());
    }

    let (_, _, mut rgba) = formats::decode_image_checked(&in_png, &|| export.operation.check_active())?;
    vision::apply_portrait_retouch_rgba(&|| export.operation.check_active(), &mut rgba, w, h, &faces, skin_smooth, eye_brighten, lip_vibrance)?;
    let png_bytes = formats::encode_rgba_png_checked(&|| export.operation.check_active(), w as u32, h as u32, &rgba)?;
    std::fs::write(&out_png, &png_bytes).map_err(|e| format!("write portrait PNG: {e}"))?;

    let env = export.commit(&app, "layer.pastePng", json!({
        "path": out_png, "name": "Smart Portrait Retouch", "x": ox, "y": oy,
    }))?;
    state.agent.record_provenance(agent_server::ProvenanceEntry {
        worker_session: export.session.clone(), incarnation,
        timestamp_ms: now_millis(),
        document_id: document,
        actor: portrait_engine.clone(),
        action: "portrait-retouch".into(),
        detail: portrait_detail,
        layer_id: Some(layer_id),
    });
    Ok(json!({
        "faceCount": faces.len(),
        "facesDetected": faces.len(),
        "faces": faces,
        "engine": portrait_engine,
        "envelope": env,
    }))
    })
    .await
    .map_err(|e| format!("Portrait retouch task failed: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_match_color(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    reference_path: String,
    strength: f32,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "local_match_color").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let src_raw = temps.path(&dir, "mc-src", "rgba");
        let out_raw = temps.path(&dir, "mc-out", "rgba");
        let export = LayerExport::capture(
            &state.worker,
            &expected_session,
            &document,
            incarnation,
            None,
            &layer_id,
            &src_raw,
            true,
        )?;
        let (w, h) = (export.width, export.height);

        let mut src_rgba = std::fs::read(&src_raw).map_err(|e| format!("Failed reading src raw: {e}"))?;
        let ref_rgba = formats::decode_image_checked(std::path::Path::new(&reference_path), &|| export.operation.check_active())?;
        vision::reinhard_match_color_rgba(&|| export.operation.check_active(), &mut src_rgba, &ref_rgba.2, strength)?;
        std::fs::write(&out_raw, &src_rgba).map_err(|e| format!("Failed writing matched pixels: {e}"))?;

        export.commit(&app,
            "layer.replacePixels",
            json!({
                "layerId": layer_id, "path": out_raw, "raw": true, "width": w, "height": h,
            }),
        )
    })
    .await
    .map_err(|e| format!("Match color task failed: {e}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn local_refine_mask(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    expected_revision: Option<i64>,
    selection: Option<bool>,
    preview: Option<bool>,
    as_copy: Option<bool>,
    smooth: f32,
    feather: f32,
    contrast: f32,
    shift_edge: f32,
    decontaminate: f32,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "local_refine_mask").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let src_png = temps.path(&dir, "ref-src", "png");
        let raw_matte = temps.path(&dir, "ref-matte", "png");
        let final_matte = temps.path(&dir, "ref-final-matte", "png");
        let decon_raw = temps.path(&dir, "ref-decon", "rgba");
        let export = LayerExport::capture(
            &state.worker,
            &expected_session,
            &document,
            incarnation,
            expected_revision,
            &layer_id,
            &src_png,
            false,
        )?;
        let (w, h) = (export.width, export.height);

        let (_, _, mut src_rgba) = formats::decode_image_checked(&src_png, &|| export.operation.check_active())?;
        let matte_gray = if selection.unwrap_or(false) {
            let mask = temps.path(&dir, "selection", "gray");
            let env = export.request("layer.exportPng", json!({
                "layerId": layer_id, "raw": true, "selection": true, "path": mask,
            }))?;
            if env["ok"] != true { return Err(worker_step_error(&env)); }
            let gray = std::fs::read(mask).map_err(|e| e.to_string())?;
            if gray.len() != w * h { return Err("Incomplete selection coverage".into()); }
            if !gray.iter().any(|&x| x != 0) { return Err("Selection is outside this layer".into()); }
            gray
        } else {
            let matte_rgba = vision::run_macos_helper(&|| export.operation.check_active(), &[
                "lift-subject",
                &src_png.to_string_lossy(),
                &raw_matte.to_string_lossy(),
            ]).and_then(|_| formats::decode_image_checked(&raw_matte, &|| export.operation.check_active()))
                .ok()
                .filter(|(mw, mh, _)| *mw as usize == w && *mh as usize == h)
                .map(|(_, _, bytes)| bytes)
                .map_or_else(|| vision::fallback_lift_subject_matte(&|| export.operation.check_active(), &src_rgba, w, h), Ok)?;
            matte_rgba.chunks_exact(4).map(|px| px[3]).collect()
        };
        let refined = vision::refine_matte_and_decontaminate(&|| export.operation.check_active(),
            &mut src_rgba,
            &matte_gray,
            w,
            h,
            smooth,
            feather,
            contrast,
            shift_edge,
            decontaminate,
        )?;
        drop(matte_gray);
        if preview.unwrap_or(false) {
            for (px, coverage) in src_rgba.chunks_exact_mut(4).zip(refined) {
                px[3] = ((px[3] as u16 * coverage as u16 + 127) / 255) as u8;
            }
            let image = image::RgbaImage::from_raw(w as u32, h as u32, src_rgba).ok_or("Invalid layer bounds")?;
            let thumb = image::DynamicImage::ImageRgba8(image).thumbnail(680, 500).to_rgba8();
            let png = formats::encode_rgba_png_checked(&|| export.operation.check_active(),
                thumb.width(), thumb.height(), thumb.as_raw())?;
            return export.operation.finish(json!({"png":agent_server::encode_base64_str(&png)}));
        }
        image::save_buffer(&final_matte, &refined, w as u32, h as u32, image::ColorType::L8)
            .map_err(|e| format!("Write matte failed: {e}"))?;

        if decontaminate > 0.01 {
            std::fs::write(&decon_raw, &src_rgba).map_err(|e| format!("write decon failed: {e}"))?;
        }
        export.begin_batch()?.transaction_emitting(&app, "local-refine-mask", |batch| {
            let layer_id = if as_copy.unwrap_or(false) {
                let copy = batch.commit("layer.duplicate", json!({"layerId":layer_id}))?;
                copy["data"]["layerId"].as_str().ok_or("Missing duplicate layer")?.to_string()
            } else { layer_id };
            if decontaminate > 0.01 {
                batch.commit(
                    "layer.replacePixels",
                    json!({
                        "layerId": layer_id, "path": decon_raw, "raw": true, "width": w, "height": h,
                    }),
                )?;
            }
            batch.commit(
                "mask.fromPng",
                json!({
                    "layerId": layer_id, "path": final_matte, "cropToLayer": false, "invert": false,
                }),
            )
        })
    })
    .await
    .map_err(|e| format!("Refine mask task failed: {e}"))?
}

#[tauri::command]
async fn layer_export_png_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
) -> Result<Response, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "layer_export_png_bytes").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        let mut temps = TempFileGuard::default();
        let tmp = temps.path(&dir, "lbytes", "png");
        let layer = LayerExport::capture(&state.worker, &expected_session, &document, incarnation, None,
            &layer_id, &tmp, false)?;
        let meta = json!({"width":layer.width, "height":layer.height, "offsetX":layer.x, "offsetY":layer.y});
        let bytes = std::fs::read(tmp).map_err(|e| format!("Failed reading layer PNG: {e}"))?;
        layer.operation.finish(Response::new(worker::pack_binary_frame(&meta, &bytes).map_err(host_error)?))
    })
    .await
    .map_err(|e| format!("Layer export PNG task failed: {e}"))?
}

fn parse_studio_component(component: Option<&str>) -> Result<bool, String> {
    match component {
        None | Some("layer") => Ok(false),
        Some("mask") => Ok(true),
        Some(other) => Err(format!("Invalid component '{other}': expected 'layer' or 'mask'")),
    }
}

#[tauri::command]
async fn layer_export_studio_buffer(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    component: Option<String>,
) -> Result<Response, String> {
    let target_mask = parse_studio_component(component.as_deref())?;
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "layer_export_studio_buffer").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        op.finish(Response::new(export_studio_frame_component(&state.worker, &dir, &expected_session, &document, incarnation, &layer_id, target_mask)?))
    })
    .await
    .map_err(|e| format!("Studio export failed: {e}"))?
}

fn export_studio_frame_component(
    worker: &Mutex<WorkerHost>, dir: &Path, session: &str, document: &str, incarnation: u64, layer_id: &str,
    target_mask: bool,
) -> Result<Vec<u8>, String> {
    let mut temps = TempFileGuard::default();
    let path = temps.path(dir, "studio", "rgba");
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    let export_args = if target_mask {
        json!({"layerId":layer_id, "path":path, "raw":true, "preserveDepth":true, "mask":true, "asRgba":true})
    } else {
        json!({"layerId":layer_id, "path":path, "raw":true, "preserveDepth":true})
    };
    let (env, _, _) = host
        .request_bound("layer.exportPng", Some(session), Some(document), Some(incarnation), None, export_args)
        .map_err(host_error)?;
    if env["ok"] != true {
        return Err(worker_step_error(&env));
    }
    let data = &env["data"];
    let revision = export_revision_locked(&mut host, data, session, document, incarnation)?;
    drop(host);
    let meta = json!({"width":data["width"], "height":data["height"],
        "offsetX":data["x"], "offsetY":data["y"], "bitDepth":data["bitDepth"],
        "revision":revision, "session":session, "linear":data["linear"],
        "component": if target_mask { "mask" } else { "layer" }});
    let bytes = std::fs::read(path).map_err(|e| format!("Reading studio pixels: {e}"))?;
    worker::pack_binary_frame(&meta, &bytes).map_err(host_error)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StudioCommit {
    document: String,
    incarnation: u64,
    expected_session: String,
    #[serde(default)]
    base_revision: Option<u64>,
    layer_id: Option<String>,
    #[serde(default)]
    component: Option<String>,
    width: u32,
    height: u32,
    #[serde(default)]
    bit_depth: Option<u8>,
    as_new_layer_name: Option<String>,
    offset_x: Option<i32>,
    offset_y: Option<i32>,
    place_at_origin: Option<bool>,
    warp_rig: Option<Value>,
}

fn unpack_studio_frame(bytes: &[u8]) -> Result<(StudioCommit, Vec<u8>), String> {
    let (prefix, rest) = bytes.split_first_chunk::<4>().ok_or("Missing frame length")?;
    let (header, data) = rest.split_at_checked(u32::from_le_bytes(*prefix) as usize)
        .ok_or("Truncated frame metadata")?;
    let meta = serde_json::from_slice(header).map_err(|e| format!("Invalid frame metadata: {e}"))?;
    Ok((meta, data.to_vec()))
}

fn unpack_studio_commit(body: &tauri::ipc::InvokeBody) -> Result<(StudioCommit, Vec<u8>), String> {
    use tauri::ipc::InvokeBody;
    let (meta, rgba): (StudioCommit, Vec<u8>) = match body {
        InvokeBody::Raw(bytes) => unpack_studio_frame(bytes)?,
        // Tauri's postMessage fallback serializes the entire packed frame as JSON bytes.
        InvokeBody::Json(val @ Value::Array(_)) => {
            let bytes: Vec<u8> = serde::Deserialize::deserialize(val)
                .map_err(|e| format!("Invalid frame byte array: {e}"))?;
            unpack_studio_frame(&bytes)?
        }
        InvokeBody::Json(val) => (
            serde::Deserialize::deserialize(val).map_err(|e| format!("Invalid commit metadata: {e}"))?,
            serde::Deserialize::deserialize(&val["rgba"]).map_err(|e| format!("Invalid RGBA array: {e}"))?,
        ),
    };
    if meta.as_new_layer_name.is_none() && meta.layer_id.as_deref().unwrap_or("").trim().is_empty() {
        return Err("Replacing pixels requires a layerId".into());
    }
    validate_studio_pixels(&meta, &rgba)?;
    Ok((meta, rgba))
}

fn validate_studio_pixels(meta: &StudioCommit, rgba: &[u8]) -> Result<u8, String> {
    let depth = meta.bit_depth.unwrap_or(8);
    if !matches!(depth, 8 | 16 | 32) {
        return Err("Studio bitDepth must be 8, 16 or 32".into());
    }
    if !(1..=32768).contains(&meta.width) || !(1..=32768).contains(&meta.height)
        || u64::from(meta.width) * u64::from(meta.height) * 4 * u64::from(depth / 8) != rgba.len() as u64 {
        return Err("Invalid dimensions or RGBA byte count".into());
    }
    Ok(depth)
}

#[tauri::command]
async fn layer_commit_rgba_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Value, String> {
    let (meta, rgba) = unpack_studio_commit(request.body())?;
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "studio.commit").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("vision-work");
        std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir failed: {e}"))?;
        commit_studio_pixels(&state.worker, &dir, meta, rgba,
            |event| emit_agent_event(&app, "studio", event))
    })
    .await
    .map_err(|e| format!("Layer commit RGBA task failed: {e}"))?
}

fn commit_studio_pixels(
    worker: &Mutex<WorkerHost>, dir: &Path, meta: StudioCommit, rgba: Vec<u8>,
    emit: impl FnOnce(AgentDocumentEvent<'_>),
) -> Result<Value, String> {
    let depth = validate_studio_pixels(&meta, &rgba)?;
    let StudioCommit {document, incarnation, layer_id, component, width, height, as_new_layer_name,
        offset_x, offset_y, place_at_origin, expected_session, base_revision, warp_rig, ..} = meta;
    // The protocol uses signed revisions, with -1 reserved for an unbound edit.
    let base_revision = base_revision.map(i64::try_from).transpose()
        .map_err(|_| "Studio baseRevision exceeds the worker's revision range")?;
    let mut temps = TempFileGuard::default();
    let layer_id = layer_id.unwrap_or_default();
    let path = temps.path(dir, "commit", "rgba");
    std::fs::write(&path, rgba).map_err(|e| format!("Writing studio pixels: {e}"))?;
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    let target_mask = parse_studio_component(component.as_deref())?;
    let (cmd, args) = if let Some(name) = as_new_layer_name {
        let (x, y) = if place_at_origin == Some(true) || offset_x.is_some() || offset_y.is_some()
            || layer_id.is_empty() {
            (offset_x.unwrap_or(0), offset_y.unwrap_or(0))
        } else {
            let snap = fetch_snapshot_locked(&mut host, Some(&expected_session), &document, incarnation)?;
            find_layer_bounds(&snap, &layer_id).map(|(x, y, _, _)| (x as i32, y as i32)).unwrap_or_default()
        };
        ("layer.pastePng", json!({"path":path, "name":name, "x":x, "y":y, "raw":true,"warpRig":warp_rig,
            "bitDepth":depth, "width":width, "height":height}))
    } else {
        let mut replace = json!({"layerId":layer_id, "path":path, "raw":true, "bitDepth":depth,
            "width":width, "height":height});
        if target_mask {
            replace["component"] = json!("mask");
        }
        ("layer.replacePixels", replace)
    };
    let (env, _, _) = host.request_bound(cmd, Some(&expected_session), Some(&document), Some(incarnation), base_revision, args)
        .map_err(host_error)?;
    drop(host);
    Ok(vision_commit_result(env, &expected_session, &document, incarnation, emit))
}

#[tauri::command]
async fn import_abr_brushes(state: State<'_, AppState>, path: String) -> Result<adobe_assets::ImportedBrushSet, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_abr_brushes").map_err(host_error)?;
        op.finish(adobe_assets::parse_abr_presets_with_report(std::path::Path::new(&path))?)
    })
    .await
    .map_err(|e| format!("ABR import task failed: {e}"))?
}

#[tauri::command]
async fn import_adobe_swatches(state: State<'_, AppState>, path: String) -> Result<adobe_assets::ImportedSwatchPalette, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_adobe_swatches").map_err(host_error)?;
        op.finish(adobe_assets::import_swatches_from_path(std::path::Path::new(&path))?)
    })
    .await
    .map_err(|e| format!("Swatch import task failed: {e}"))?
}

#[tauri::command]
async fn export_adobe_swatches(
    state: State<'_, AppState>,
    dest_path: String,
    name: String,
    format: String,
    swatches: Vec<adobe_assets::ImportedSwatch>,
) -> Result<u64, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "export_adobe_swatches").map_err(host_error)?;
        let dest = Path::new(&dest_path);
        if !dest.is_absolute() {
            return Err("Export destination path must be absolute".into());
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        let bytes = match format.to_ascii_lowercase().as_str() {
            "ase" => adobe_assets::encode_ase_bytes(&name, &swatches),
            "gpl" => adobe_assets::encode_gpl_text(&name, &swatches).into_bytes(),
            _ => adobe_assets::encode_aco_bytes(&swatches),
        };
        op.check_active()?;
        std::fs::write(dest, &bytes).map_err(|e| format!("Failed writing swatches: {e}"))?;
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(|e| format!("Swatch export task failed: {e}"))?
}

#[tauri::command]
async fn import_xmp_presets(state: State<'_, AppState>, path: String) -> Result<Vec<adobe_assets::ImportedXmpPreset>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_xmp_presets").map_err(host_error)?;
        op.finish(adobe_assets::import_xmp_presets_from_path(std::path::Path::new(&path))?)
    })
    .await
    .map_err(|e| format!("XMP import task failed: {e}"))?
}

#[tauri::command]
async fn export_xmp_preset(state: State<'_, AppState>, dest_path: String, preset: adobe_assets::ImportedXmpPreset) -> Result<u64, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "export_xmp_preset").map_err(host_error)?;
        let dest = Path::new(&dest_path);
        if !dest.is_absolute() {
            return Err("Export destination path must be absolute".into());
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
        }
        let xml = adobe_assets::encode_xmp_preset(&preset);
        op.check_active()?;
        std::fs::write(dest, xml.as_bytes()).map_err(|e| format!("Failed writing .xmp preset: {e}"))?;
        Ok(xml.len() as u64)
    })
    .await
    .map_err(|e| format!("XMP export task failed: {e}"))?
}

#[tauri::command]
async fn import_adobe_gradients(state: State<'_, AppState>, path: String) -> Result<Vec<adobe_assets::ImportedGradient>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_adobe_gradients").map_err(host_error)?;
        let p = Path::new(&path);
        let data = std::fs::read(p).map_err(|e| format!("Failed reading .grd file: {e}"))?;
        op.check_active()?;
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Gradient");
        op.finish(adobe_assets::parse_grd_bytes(&data, stem)?)
    })
    .await
    .map_err(|e| format!("Gradient import task failed: {e}"))?
}

#[tauri::command]
async fn import_adobe_patterns(state: State<'_, AppState>, path: String) -> Result<adobe_assets::ImportedPatternSet, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_adobe_patterns").map_err(host_error)?;
        let p = Path::new(&path);
        let data = std::fs::read(p).map_err(|e| format!("Failed reading .pat file: {e}"))?;
        op.check_active()?;
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Pattern");
        op.finish(adobe_assets::parse_pat_bytes_with_report(&data, stem)?)
    })
    .await
    .map_err(|e| format!("Pattern import task failed: {e}"))?
}

#[tauri::command]
async fn import_adobe_styles(state: State<'_, AppState>, path: String) -> Result<Vec<adobe_assets::ImportedLayerStyle>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_adobe_styles").map_err(host_error)?;
        let p = Path::new(&path);
        let data = std::fs::read(p).map_err(|e| format!("Failed reading .asl file: {e}"))?;
        op.check_active()?;
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Layer Style");
        op.finish(adobe_assets::parse_asl_bytes(&data, stem)?)
    })
    .await
    .map_err(|e| format!("Layer style import task failed: {e}"))?
}

#[tauri::command]
async fn import_adobe_actions(state: State<'_, AppState>, path: String) -> Result<Vec<adobe_assets::CompiledPhotoshopAction>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "import_adobe_actions").map_err(host_error)?;
        let p = Path::new(&path);
        let data = std::fs::read(p).map_err(|e| format!("Failed reading .atn file: {e}"))?;
        op.check_active()?;
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("Action Set");
        op.finish(adobe_assets::parse_atn_bytes(&data, stem)?)
    })
    .await
    .map_err(|e| format!("Action import task failed: {e}"))?
}

#[tauri::command]
async fn capture_macos_layered_windows(app: AppHandle, state: State<'_, AppState>) -> Result<vision::CapturedDesktopResult, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "capture_macos_layered_windows").map_err(host_error)?;
        op.finish(capture_macos_layered_windows_sync(app, &op)?)
    })
        .await
        .map_err(|e| format!("Background task failed: {e}"))?
}

fn capture_macos_layered_windows_sync(app: AppHandle, op: &worker::Operation) -> Result<vision::CapturedDesktopResult, String> {
    if vision::find_macos_helper().is_none() {
        return Err("Layered Desktop Window Capture requires macOS ScreenCapture integration. On Linux/Windows, paste screenshots from clipboard (⌘V / Ctrl+V) or drag images directly onto the canvas.".into());
    }
    let stem = unique_work_stem("work");
    let out_dir = resolve_config_dir(&app).join(format!("capture-{stem}"));
    std::fs::create_dir(&out_dir).map_err(|e| format!("mkdir capture dir: {e}"))?;
    let val = vision::run_macos_helper(&|| op.check_active(), &["capture-windows", &out_dir.to_string_lossy()])
        .inspect_err(|_| { let _ = std::fs::remove_dir_all(&out_dir); })?;
    serde_json::from_value::<vision::CapturedDesktopResult>(val)
        .map_err(|e| format!("Failed parsing captured windows manifest: {e}"))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArtboardExportSpec {
    name: String,
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[tauri::command]
async fn export_artboards_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    dest_dir: String,
    format: String,
    artboards: Vec<ArtboardExportSpec>,
) -> Result<Vec<String>, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let operation = worker::Operation::begin(&state.uncertain_docs, "export_artboards_batch").map_err(host_error)?;
    for ab in &artboards {
        if !(1..=8192).contains(&ab.width) || !(1..=8192).contains(&ab.height)
            || ab.x.checked_add_unsigned(ab.width).is_none() || ab.y.checked_add_unsigned(ab.height).is_none() {
            return Err(format!("Invalid artboard bounds for {}.", ab.name));
        }
    }
    let work_dir = resolve_config_dir(&app).join("vision-work");
    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    std::fs::create_dir_all(&dest_dir).map_err(|e| format!("mkdir dest failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let full_png = temps.path(&work_dir, "ab-full", "png");
    {
        let mut host = state.worker.lock().map_err(|_| "Worker lock poisoned".to_string())?;
        let env = export_intermediate(&mut host, &expected_session, &document, incarnation, json!({
            "destPath": full_png.to_string_lossy(),
            "format": "png",
            "quality": 100,
            "bitDepth": 8
        }))?;
        if env.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err("Failed exporting canvas for artboards batch".into());
        }
    }
    let (img_w, img_h, rgba) = formats::decode_image_checked(&full_png, &|| operation.check_active())?;
    drop(temps);
    for ab in &artboards {
        if ab.x >= img_w as i32 || ab.y >= img_h as i32
            || ab.x + ab.width as i32 <= 0 || ab.y + ab.height as i32 <= 0 {
            return Err(format!("Artboard {} is outside the canvas. Expand the canvas before exporting.", ab.name));
        }
    }

    let ext = match format.to_lowercase().as_str() {
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        _ => "png",
    };
    let mut written = Vec::new();
    let mut used_names: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut stage_output = ExportStage::batch(Path::new(&dest_dir));
    for (idx, ab) in artboards.iter().enumerate() {
        operation.check_active()?;
        let aw = ab.width as usize;
        let ah = ab.height as usize;
        let mut crop = vec![0u8; aw * ah * 4];
        for row in 0..ah {
            operation.check_active()?;
            let sy = ab.y + row as i32;
            if sy < 0 || sy >= img_h as i32 {
                continue;
            }
            for col in 0..aw {
                let sx = ab.x + col as i32;
                if sx < 0 || sx >= img_w as i32 {
                    continue;
                }
                let src_i = (sy as usize * img_w as usize + sx as usize) * 4;
                let dst_i = (row * aw + col) * 4;
                crop[dst_i..dst_i + 4].copy_from_slice(&rgba[src_i..src_i + 4]);
            }
        }
        let safe: String = ab
            .name
            .chars()
            .take(55)
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let raw_base = if safe.trim_matches('_').is_empty() {
            format!("artboard_{}", idx + 1)
        } else {
            safe.trim_matches('_').to_string()
        };
        use std::io::Write;
        let mut staged = stage_output(ext)?;
        let output = staged.create_file()?;
        if ext == "png" {
            let bytes = formats::encode_rgba_png_checked(&|| operation.check_active(), ab.width, ab.height, &crop)?;
            output.write_all(&bytes).map_err(|e| format!("write artboard failed: {e}"))?;
        } else {
            let img_buf = image::RgbaImage::from_raw(ab.width, ab.height, crop)
                .ok_or_else(|| "Invalid artboard crop buffer".to_string())?;
            let dyn_img = if ext == "jpg" {
                delivery::artboard_jpeg_image(img_buf)
            } else {
                image::DynamicImage::ImageRgba8(img_buf)
            };
            let format = if ext == "jpg" { image::ImageFormat::Jpeg } else { image::ImageFormat::WebP };
            dyn_img.write_to(output, format)
                .map_err(|e| format!("Failed saving artboard {} to {ext}: {e}", ab.name))?;
        }
        let out_path = publish_numbered(&operation, &staged,
            artboard_candidates(Path::new(&dest_dir), &raw_base, ext, &used_names))?;
        used_names.insert(out_path.file_name().unwrap().to_string_lossy().to_lowercase());
        written.push(out_path.to_string_lossy().to_string());
    }
    Ok(written)
    })
    .await
    .map_err(|e| format!("Export artboards task failed: {e}"))?
}

// Own only clipboard files allocated by this process. Release one-shot
// reads after use, and the last local copy on replacement or shutdown.
#[derive(Default)]
struct ClipboardFiles(Mutex<TempFileGuard>);

impl ClipboardFiles {
    fn track(&self, path: &Path) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).0.push(path.to_owned());
    }

    fn release(&self, path: &Path) {
        let mut files = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if files.0.iter().any(|p| p == path) {
            match std::fs::remove_file(path) {
                Ok(()) => files.keep(path),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => files.keep(path),
                Err(_) => {} // The guard will retry on shutdown.
            }
        }
    }

    fn matches_copy(&self, previous: &Path, png: &Path) -> bool {
        if !self.0.lock().unwrap_or_else(|e| e.into_inner()).0.iter().any(|p| p == previous) {
            return false;
        }
        same_png_bytes(previous, png).unwrap_or(false)
    }
}

fn same_png_bytes(a: &Path, b: &Path) -> std::io::Result<bool> {
    use std::io::Read;
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut x, mut y) = ([0u8; 16384], [0u8; 16384]);
    loop {
        let n = a.read(&mut x)?;
        if n == 0 {
            return Ok(b.read(&mut y)? == 0);
        }
        b.read_exact(&mut y[..n])?;
        if x[..n] != y[..n] {
            return Ok(false);
        }
    }
}

#[tauri::command]
fn clipboard_release_png(files: State<'_, ClipboardFiles>, path: String) {
    files.release(Path::new(&path));
}

#[tauri::command]
fn clipboard_temp_png_path(app: AppHandle) -> Result<String, String> {
    let dir = resolve_config_dir(&app).join("clipboard");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create clipboard dir: {e}"))?;
    let stem = unique_work_stem("work");
    let path = dir.join(format!("clip-{stem}.png"));
    app.state::<ClipboardFiles>().track(&path);
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
async fn clipboard_write_png(state: State<'_, AppState>, app: AppHandle, path: String) -> Result<bool, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "clipboard_write_png").map_err(host_error)?;
        clipboard_write_png_sync(&op, app, path)
    })
        .await.map_err(|e| format!("Clipboard write task failed: {e}"))?
}

fn clipboard_write_png_sync(op: &worker::Operation, app: AppHandle, path: String) -> Result<bool, String> {
    let dir = resolve_config_dir(&app).join("clipboard");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create clipboard dir: {e}"))?;
    let canon_dir = std::fs::canonicalize(&dir).unwrap_or(dir);
    let canon_path = std::fs::canonicalize(&path)
        .map_err(|e| format!("Clipboard PNG not found: {e}"))?;
    if !canon_path.starts_with(&canon_dir) {
        return Err("Clipboard PNG path outside app clipboard directory".into());
    }
    if !canon_path.is_file() {
        return Err("Clipboard PNG must be a file".into());
    }
    transfer_clipboard_png(op, &canon_path, true)
}

#[derive(serde::Serialize)]
struct ClipboardImageSize {
    width: u32,
    height: u32,
}

// Probe the same representation Paste uses. Only Paste can retain the staged file.
fn stage_clipboard_image(
    dir: &Path,
    temps: &mut TempFileGuard,
    read: impl FnOnce(&Path) -> Result<bool, String>,
) -> Result<Option<(PathBuf, ClipboardImageSize)>, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create clipboard dir: {e}"))?;
    let png = temps.path(dir, "paste", "png");
    if !read(&png)? {
        return Ok(None);
    }
    let (width, height) = image::image_dimensions(&png).map_err(|e| format!("Invalid clipboard PNG: {e}"))?;
    Ok(Some((png, ClipboardImageSize { width, height })))
}

#[tauri::command]
async fn clipboard_image_size(state: State<'_, AppState>, app: AppHandle) -> Result<Option<ClipboardImageSize>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "clipboard_image_size").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("clipboard");
        let image = stage_clipboard_image(&dir, &mut TempFileGuard::default(), |png| {
            transfer_clipboard_png(&op, png, false)
        })?;
        op.finish(image.map(|(_, size)| size))
    }).await.map_err(|e| format!("Clipboard size task failed: {e}"))?
}

#[tauri::command]
async fn clipboard_read_png(state: State<'_, AppState>, app: AppHandle, previous_path: Option<String>) -> Result<Option<String>, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "clipboard_read_png").map_err(host_error)?;
        let dir = resolve_config_dir(&app).join("clipboard");
        let mut temps = TempFileGuard::default();
        let Some((png, _)) = stage_clipboard_image(&dir, &mut temps, |png| {
            transfer_clipboard_png(&op, png, false)
        })? else {
            return Ok(None);
        };
        let files = app.state::<ClipboardFiles>();
        if let Some(previous) = previous_path {
            if files.matches_copy(Path::new(&previous), &png) {
                op.check_active()?;
                return Ok(Some(previous));
            }
        }
        op.check_active()?;
        files.track(&png);
        temps.keep(&png);
        Ok(Some(png.to_string_lossy().into_owned()))
    }).await.map_err(|e| format!("Clipboard read task failed: {e}"))?
}

#[cfg(target_os = "windows")]
fn transfer_clipboard_png(op: &worker::Operation, path: &Path, write: bool) -> Result<bool, String> {
    let script = r#"
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Windows.Forms
        Add-Type -AssemblyName System.Drawing
        if ($env:NC_COPY -eq '1') {
            $image = [System.Drawing.Image]::FromFile($env:NC_CLIPBOARD_PNG)
            try { [System.Windows.Forms.Clipboard]::SetImage($image) } finally { $image.Dispose() }
        } else {
            if (-not [System.Windows.Forms.Clipboard]::ContainsImage()) { exit 3 }
            $image = [System.Windows.Forms.Clipboard]::GetImage()
            try { $image.Save($env:NC_CLIPBOARD_PNG, [System.Drawing.Imaging.ImageFormat]::Png) }
            finally { $image.Dispose() }
        }
    "#;
    let output = vision::command_output(&|| op.check_active(), crate::cli_command("powershell")
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
        .env("NC_CLIPBOARD_PNG", path)
        .env("NC_COPY", if write { "1" } else { "0" })).map_err(|e| format!("Cannot launch PowerShell for clipboard access: {e}"))?;
    if !write && output.status.code() == Some(3) {
        return Ok(false);
    }
    if !output.status.success() {
        return Err(format!("PowerShell clipboard operation failed: {}", String::from_utf8_lossy(&output.stderr)));
    }
    Ok(true)
}

#[cfg(target_os = "linux")]
fn transfer_clipboard_png(op: &worker::Operation, path: &Path, write: bool) -> Result<bool, String> {
    use std::process::Stdio;
    let mut commands: Vec<(&str, &[&str])> = Vec::new();
    if std::env::var_os("WAYLAND_DISPLAY").is_some_and(|s| !s.is_empty()) {
        if write {
            commands.push(("wl-copy", &["--type", "image/png"]));
        } else {
            commands.push(("wl-paste", &["--no-newline", "--type", "image/png"]));
        }
    }
    let xclip_args = ["-selection", "clipboard", "-t", "image/png", if write { "-i" } else { "-o" }];
    commands.push(("xclip", &xclip_args));
    let mut errors = Vec::new();
    for (utility, args) in commands {
        op.check_active()?;
        let mut cmd = crate::cli_command(utility);
        cmd.args(args);
        // Direct file redirection avoids waiting on pipes held by the X11 clipboard owner.
        if write {
            cmd.stdin(std::fs::File::open(path).map_err(|e| format!("Open clipboard PNG: {e}"))?)
                .stdout(Stdio::null());
        } else {
            cmd.stdin(Stdio::null())
                .stdout(std::fs::File::create(path).map_err(|e| format!("Create clipboard PNG: {e}"))?);
        }
        let result = vision::command_status(&|| op.check_active(), &mut cmd);
        op.check_active()?;
        match result {
            Ok(status) if status.success() && (write || image::image_dimensions(path).is_ok()) => return Ok(true),
            Ok(status) => errors.push(format!("{utility} returned {status} without a usable image")),
            Err(e) => errors.push(format!("{utility}: {e}")),
        }
    }
    Err(format!("PNG clipboard unavailable. Install wl-clipboard or xclip. {}", errors.join(", ")))
}

#[cfg(target_os = "macos")]
fn transfer_clipboard_png(op: &worker::Operation, path: &Path, write: bool) -> Result<bool, String> {
    op.check_active()?;
    macos_clipboard::transfer(path, write)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn transfer_clipboard_png(_: &worker::Operation, _: &Path, _: bool) -> Result<bool, String> {
    Err("Image clipboard is unavailable on this platform".into())
}

// --- Agent-Native Local MCP Server, Macro Skills, Edit Provenance Ledger & Multimodal Vision-LLM ---

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn unique_work_stem(prefix: &str) -> String {
    unique_work_stem_at(prefix, now_millis())
}

fn unique_work_stem_at(prefix: &str, millis: u64) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!("{prefix}-{}-{millis}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

// Some encoders require a pathname and replace it themselves. Give each
// export a private directory on the destination filesystem, never a shared
// temporary filename in the user's output folder.
struct ExportStage {
    path: PathBuf,
    file: Option<std::fs::File>,
    owns_path: bool,
}

impl ExportStage {
    const MARKER: &'static str = ".neuralchroma-export-stage";

    // Only reclaim old, private staging directories with the exact names and
    // contents we create. Never recurse, follow links or touch a live owner.
    fn sweep(parent: &Path) {
        let Ok(entries) = std::fs::read_dir(parent) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(stem) = name.to_str().and_then(|s| s.strip_prefix(".export-")) else { continue };
            let nonce = match stem.split_once('-') {
                Some((pid, nonce)) => {
                    let Ok(pid) = pid.parse::<u32>() else { continue };
                    if pid == 0 || worker::process_is_alive(pid) { continue; }
                    nonce
                }
                None => stem, // pre-PID staging directory
            };
            if nonce.len() != 32 || !nonce.bytes().all(|b| b.is_ascii_hexdigit()) { continue; }
            let dir = entry.path();
            let Ok(meta) = dir.symlink_metadata() else { continue };
            if !meta.is_dir() || !meta.modified().ok().and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age.as_secs() >= 3600) { continue; }
            let Ok(mut files) = std::fs::read_dir(&dir) else { continue };
            let mut marked = false;
            let mut outputs = Vec::new();
            // Inspect the entire directory before removing even one entry.
            let recognized = files.all(|entry| {
                let Ok(item) = entry else { return false };
                if !item.file_type().is_ok_and(|kind| kind.is_file()) { return false; }
                if item.file_name() == Self::MARKER {
                    marked = true;
                    return true;
                }
                let path = item.path();
                if path.file_stem().is_none_or(|stem| stem != "output")
                    || !matches!(path.extension().and_then(|ext| ext.to_str()),
                        Some("png" | "jpg" | "jpeg" | "webp" | "tif" | "tiff" | "psd" | "psb"
                            | "pdf" | "gif" | "heic" | "avif" | "xcf" | "mp4"))
                {
                    return false;
                }
                outputs.push(path);
                true
            });
            if !marked || !recognized { continue; }
            if outputs.iter().any(|path| std::fs::remove_file(path).is_err()) { continue; }
            let _ = std::fs::remove_file(dir.join(Self::MARKER));
            let _ = std::fs::remove_dir(dir);
        }
    }

    // Sweep lazily once per destination, including for large network
    // batches. Dry runs and batches without any writes leave it untouched.
    fn batch(parent: &Path) -> impl FnMut(&str) -> Result<Self, String> + '_ {
        let mut swept = false;
        move |ext| {
            if !swept {
                Self::sweep(parent);
                swept = true;
            }
            Self::create(parent, ext)
        }
    }

    fn new(parent: &Path, ext: &str) -> Result<Self, String> {
        Self::sweep(parent);
        Self::create(parent, ext)
    }

    fn create(parent: &Path, ext: &str) -> Result<Self, String> {
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(|e| format!("Export staging: {e}"))?;
        let dir = parent.join(format!(".export-{}-{:032x}", std::process::id(), u128::from_ne_bytes(nonce)));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&dir).map_err(|e| format!("Create export staging directory: {e}"))?;
        if let Err(error) = std::fs::File::create_new(dir.join(Self::MARKER)) {
            let _ = std::fs::remove_dir(&dir);
            return Err(format!("Mark export staging directory: {error}"));
        }
        Ok(Self { path: dir.join("output").with_extension(ext), file: None, owns_path: true })
    }

    fn create_file(&mut self) -> Result<&mut std::fs::File, String> {
        // Register the path for cleanup only after exclusive creation succeeds.
        let file = std::fs::File::create_new(&self.path).map_err(|e| {
            self.owns_path = false;
            format!("Create export file: {e}")
        })?;
        Ok(self.file.insert(file))
    }

    fn matches_file(&self, meta: &std::fs::Metadata) -> bool {
        if !meta.is_file() { return false; }
        #[cfg(unix)]
        if let Some(file) = &self.file {
            use std::os::unix::fs::MetadataExt;
            return file.metadata().is_ok_and(|m| (m.dev(), m.ino()) == (meta.dev(), meta.ino()));
        }
        true
    }

    fn verified_path(&self) -> Result<&Path, String> {
        let meta = self.path.symlink_metadata().map_err(|e| format!("Check export file: {e}"))?;
        if !self.matches_file(&meta) { return Err("Export staging file was replaced".into()); }
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
            return Err("Unexpected link to export staging file".into());
        }
        Ok(&self.path)
    }
}

impl Drop for ExportStage {
    fn drop(&mut self) {
        // A successful hard-link publication leaves two links to our own file.
        if self.owns_path && self.path.symlink_metadata().is_ok_and(|m| self.matches_file(&m)) {
            let _ = std::fs::remove_file(&self.path);
        }
        let dir = self.path.parent().unwrap();
        let _ = std::fs::remove_file(dir.join(Self::MARKER));
        let _ = std::fs::remove_dir(dir);
    }
}

#[derive(Default)]
struct TempFileGuard(Vec<PathBuf>);

impl TempFileGuard {
    fn path(&mut self, dir: &Path, prefix: &str, extension: &str) -> PathBuf {
        let path = dir.join(unique_work_stem(prefix)).with_extension(extension);
        self.0.push(path.clone());
        path
    }

    fn keep(&mut self, path: &Path) {
        self.0.retain(|p| p != path);
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn host_error(e: HostError) -> String {
    format!("{}: {}", e.code, e.message)
}

// Older v1 workers omit revision on export. Read it before releasing the lock.
fn export_revision_locked(
    host: &mut WorkerHost,
    data: &Value,
    session: &str,
    document: &str,
    incarnation: u64,
) -> Result<i64, String> {
    match data["revision"].as_i64().filter(|r| *r >= 0) {
        Some(revision) => Ok(revision),
        None => snapshot_revision(&fetch_snapshot_locked(host, Some(session), document, incarnation)?),
    }
}

// Keep the session and revision together while computation runs without the worker lock.
struct LayerExport<'a> {
    operation: worker::Operation,
    worker: &'a Mutex<WorkerHost>,
    document: &'a str,
    incarnation: u64,
    session: String,
    revision: i64,
    canvas_width: usize,
    canvas_height: usize,
    width: usize,
    height: usize,
    x: i32,
    y: i32,
}

impl<'a> LayerExport<'a> {
    #[allow(clippy::too_many_arguments)]
    fn capture(
        worker: &'a Mutex<WorkerHost>,
        expected_session: &str,
        document: &'a str,
        incarnation: u64,
        expected_revision: Option<i64>,
        layer_id: &str,
        path: &Path,
        raw: bool,
    ) -> Result<Self, String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let operation = worker::Operation::begin(&host.uncertain_docs, "layer.exportPng").map_err(host_error)?;
        let (env, _, _) = host
            .request_bound(
                "layer.exportPng",
                Some(expected_session),
                Some(document),
                Some(incarnation),
                expected_revision,
                json!({ "layerId": layer_id, "path": path, "raw": raw }),
            )
            .map_err(host_error)?;
        if env["ok"] != true {
            return Err(worker_step_error(&env));
        }
        let data = &env["data"];
        let session = host.session_id().ok_or("Missing worker session")?.to_owned();
        let revision = export_revision_locked(&mut host, data, &session, document, incarnation)?;
        Ok(Self {
            operation,
            worker,
            document,
            incarnation,
            session,
            revision,
            canvas_width: data["canvasWidth"].as_u64().unwrap_or(0) as usize,
            canvas_height: data["canvasHeight"].as_u64().unwrap_or(0) as usize,
            width: data["width"].as_u64().ok_or("Missing layer width")? as usize,
            height: data["height"].as_u64().ok_or("Missing layer height")? as usize,
            x: data["x"].as_i64().unwrap_or(0) as i32,
            y: data["y"].as_i64().unwrap_or(0) as i32,
        })
    }

    fn should_resize_canvas(&self, action: &str, output: &Path) -> bool {
        action == "super-res" && self.x == 0 && self.y == 0
            && (self.width, self.height) == (self.canvas_width, self.canvas_height)
            && image::image_dimensions(output).is_ok_and(|(w, h)| {
                w as usize >= self.width && h as usize >= self.height
                    && (w as usize > self.width || h as usize > self.height)
            })
    }

    fn request(&self, cmd: &str, args: Value) -> Result<Value, String> {
        self.operation.check_active()?;
        self.worker
            .lock()
            .map_err(|_| "Worker lock poisoned")?
            .request_bound(
                cmd,
                Some(&self.session),
                Some(self.document),
                Some(self.incarnation),
                Some(self.revision),
                args,
            )
            .map(|(env, _, _)| env)
            .map_err(host_error)
    }

    fn commit(&self, app: &AppHandle, cmd: &str, args: Value) -> Result<Value, String> {
        require_vision_commit(self.request(cmd, args)?, &self.session, self.document, self.incarnation,
            |event| emit_agent_event(app, "local-vision", event))
    }

    fn begin_batch(&self) -> Result<ProtectedBatch<'a>, String> {
        ProtectedBatch::begin_bound(
            self.worker,
            Some(&self.session),
            self.document,
            self.incarnation,
            Some(self.revision),
        )
        .map(|(batch, _)| batch)
    }
}

fn fetch_bound_snapshot(
    worker: &Mutex<WorkerHost>, session: &str, document: &str, incarnation: u64,
) -> Result<Value, String> {
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    fetch_snapshot_locked(&mut host, Some(session), document, incarnation)
}

fn fetch_snapshot_locked(
    host: &mut WorkerHost,
    session: Option<&str>,
    document: &str,
    incarnation: u64,
) -> Result<Value, String> {
    let (env, _, _) = host
        .request_bound("document.snapshot", session, Some(document), Some(incarnation), None, json!({}))
        .map_err(host_error)?;
    if env.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(worker_step_error(&env));
    }
    env.pointer("/data/snapshot").cloned().ok_or_else(|| "Snapshot missing from worker response".into())
}

fn capture_document_rgba_bound(
    worker: &Mutex<WorkerHost>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    expected_session: Option<&str>,
    expected_revision: Option<i64>,
) -> Result<(u32, u32, Vec<u8>), String> {
    std::fs::create_dir_all(work_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let tmp_png = temps.path(work_dir, "agent-cap", "png");
    let op = {
        let mut host = worker.lock().map_err(|_| "Worker host lock poisoned".to_string())?;
        let op = worker::Operation::begin(&host.uncertain_docs, "document.exportImage").map_err(host_error)?;
        let (env, _, _) = host
            .request_bound(
                "document.exportImage",
                expected_session,
                Some(document),
                Some(incarnation),
                expected_revision,
                json!({
                    "destPath": tmp_png.to_string_lossy(),
                    "stripMetadata": true,
                    "format": "png",
                    "quality": 100,
                    "bitDepth": 8
                }),
            )
            .map_err(host_error)?;
        if env["ok"] != true {
            return Err(worker_step_error(&env));
        }
        op
    };
    formats::decode_image_checked(&tmp_png, &|| op.check_active())
}

#[allow(clippy::too_many_arguments)]
fn run_vision_action_impl(
    worker: &Arc<Mutex<WorkerHost>>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    expected_session: &str,
    layer_id: &str,
    action: &str,
    scale: Option<f32>,
    denoise: Option<f32>,
    invert_mask: Option<bool>,
) -> Result<Value, String> {
    std::fs::create_dir_all(work_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let in_png = temps.path(work_dir, "av-in", "png");
    let out_png = temps.path(work_dir, "av-out", "png");
    let export = LayerExport::capture(worker, expected_session, document, incarnation, None,
        layer_id, &in_png, false)?;
    let in_s = in_png.to_string_lossy().to_string();
    let out_s = out_png.to_string_lossy().to_string();
    let _meta = match action {
        "lift-subject" | "select-sky" => match vision::run_macos_helper(&|| export.operation.check_active(), &[action, &in_s, &out_s]) {
            Ok(meta) => meta,
            Err(_) => {
                let (w, h, src) = formats::decode_image_checked(&in_png, &|| export.operation.check_active())?;
                let matte = if action == "lift-subject" {
                    vision::fallback_lift_subject_matte(&|| export.operation.check_active(), &src, w as usize, h as usize)?
                } else {
                    vision::fallback_select_sky_matte(&|| export.operation.check_active(), &src, w as usize, h as usize)?
                };
                std::fs::write(&out_png, formats::encode_rgba_png_checked(&|| export.operation.check_active(), w, h, &matte)?).map_err(|e| e.to_string())?;
                Value::Null
            }
        },
        "auto-enhance" => vision::run_macos_helper(&|| export.operation.check_active(), &["auto-enhance", &in_s, &out_s])?,
        "super-res" => {
            let sc = format!("{:.2}", scale.unwrap_or(2.0));
            let dn = format!("{:.2}", denoise.unwrap_or(0.35));
            vision::run_macos_helper(&|| export.operation.check_active(), &["super-res", &in_s, &out_s, &sc, &dn])?
        }
        _ => return Err(format!("Unsupported Vision action '{action}'")),
    };
    if matches!(action, "lift-subject" | "select-sky") {
        export.request("mask.fromPng", json!({
            "layerId": layer_id, "path": out_png, "cropToLayer": false, "invert": invert_mask.unwrap_or(false)
        }))
    } else {
        export.request("layer.replacePixels", json!({
            "layerId": layer_id, "path": out_png,
            "resizeCanvas": export.should_resize_canvas(action, &out_png)
        }))
    }
}

#[allow(clippy::too_many_arguments)]
fn run_semantic_mask_impl(
    worker: &Arc<Mutex<WorkerHost>>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    expected_session: &str,
    expected_revision: Option<i64>,
    layer_id: &str,
    box_norm: [f32; 4],
    feather: f32,
) -> Result<Value, String> {
    std::fs::create_dir_all(work_dir).map_err(|e| format!("mkdir failed: {e}"))?;
    let mut temps = TempFileGuard::default();
    let in_png = temps.path(work_dir, "sem-in", "png");
    let raw_matte = temps.path(work_dir, "sem-matte", "png");
    let final_matte = temps.path(work_dir, "sem-final", "png");
    let export = LayerExport::capture(
        worker,
        expected_session,
        document,
        incarnation,
        expected_revision,
        layer_id,
        &in_png,
        false,
    )?;
    let (w, h) = (export.width, export.height);

    // Intersect Apple Vision Neural foreground matte with the Vision-LLM object box;
    // if neural foreground matte is unavailable or empty inside box, fall back cleanly to feathered box mask.
    let base_matte = match vision::run_macos_helper(&|| export.operation.check_active(), &[
        "lift-subject",
        &in_png.to_string_lossy(),
        &raw_matte.to_string_lossy(),
    ]) {
        Ok(_) => match formats::decode_image_checked(&raw_matte, &|| export.operation.check_active()) {
            Ok((mw, mh, bytes)) if mw as usize == w && mh as usize == h => bytes,
            _ => vec![255u8; w * h * 4],
        },
        Err(_) => vec![255u8; w * h * 4],
    };

    export.operation.check_active()?;
    let mut masked = agent_server::apply_semantic_box_to_matte(&|| export.operation.check_active(), &base_matte, w, h, box_norm, feather)?;
    // If foreground matte happened to be empty inside the grounded box (e.g. background object), use pure feathered box
    let non_zero = masked.iter().skip(3).step_by(4).filter(|&&a| a > 16).count();
    if non_zero < 16 {
        let solid = vec![255u8; w * h * 4];
        masked = agent_server::apply_semantic_box_to_matte(&|| export.operation.check_active(), &solid, w, h, box_norm, feather)?;
    }

    let png_bytes = formats::encode_rgba_png_checked(&|| export.operation.check_active(), w as u32, h as u32, &masked)?;
    std::fs::write(&final_matte, &png_bytes).map_err(|e| format!("Failed writing semantic matte: {e}"))?;

    export.request(
        "mask.fromPng",
        json!({
            "layerId": layer_id, "path": final_matte, "cropToLayer": false, "invert": false,
        }),
    )
}

fn scan_value_for_disallowed_agent_paths(
    cmd: &str,
    val: &Value,
    key_hint: Option<&str>,
) -> Result<(), String> {
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                scan_value_for_disallowed_agent_paths(cmd, v, Some(k.as_str()))?;
            }
        }
        Value::Array(arr) => {
            for item in arr {
                scan_value_for_disallowed_agent_paths(cmd, item, key_hint)?;
            }
        }
        Value::String(s) => {
            if let Some(k) = key_hint {
                let kl = k.to_ascii_lowercase();
                // `svgPath` on shape.create / shape.update is an SVG geometry `d`-string, never a filesystem path.
                if kl == "svgpath" && registry::lookup(cmd).is_some_and(|meta| meta.svg_geometry) {
                    return Ok(());
                }
                let is_path_key = kl == "path"
                    || kl.ends_with("path")
                    || kl == "file"
                    || kl.ends_with("file")
                    || kl == "dir"
                    || kl.ends_with("dir")
                    || kl == "dest"
                    || kl.ends_with("dest");
                if is_path_key && !s.trim().is_empty() {
                    return Err(format!(
                        "External MCP agents cannot pass host filesystem path argument '{k}' directly; use interactive NeuralChroma file operations."
                    ));
                }
            }
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn enforce_external_agent_command_policy(cmd: &str, args: &Value) -> Result<(), String> {
    if registry::lookup(cmd).is_some_and(|meta| meta.external_file_blocked) {
        return Err(format!(
            "External MCP agents cannot directly invoke '{cmd}' on arbitrary filesystem paths; use interactive NeuralChroma Save/Export."
        ));
    }
    scan_value_for_disallowed_agent_paths(cmd, args, None)
}

pub(crate) fn enforce_vision_llm_command_policy(cmd: &str, args: &Value) -> Result<(), String> {
    enforce_external_agent_command_policy(cmd, args)
        .map_err(|e| format!("Vision-LLM plan step '{cmd}' blocked by filesystem sandbox: {e}"))?;
    if !registry::lookup(cmd).is_some_and(|meta| meta.vision_llm_allowed) {
        return Err(format!(
            "Vision-LLM plan step '{cmd}' is not permitted; only sandboxed in-document editing commands are allowed."
        ));
    }
    Ok(())
}

pub(crate) fn enforce_plugin_pipeline_policy(
    permissions: &[String],
    cmd: &str,
    args: &Value,
) -> Result<(), String> {
    // Filesystem restrictions apply regardless of declared capabilities.
    enforce_external_agent_command_policy(cmd, args).map_err(|e| {
        format!("Sandboxed plugin pipeline cannot access the filesystem or invoke '{cmd}': {e}")
    })?;

    let has_perm = |p: &str| permissions.iter().any(|declared| declared == p);
    let capability =
        registry::lookup(cmd).map(|meta| meta.plugin_capability).unwrap_or(PluginCapability::Denied);
    let required: Option<(&[&str], &str)> = match capability {
        PluginCapability::ReadOnly => None,
        PluginCapability::Filter => Some((&["document:filter"], "document:filter")),
        PluginCapability::LayerWrite => Some((&["layer:write"], "layer:write")),
        PluginCapability::DocumentWrite => Some((&["document:write", "image:write"], "document:write")),
        PluginCapability::VisionAndLayerWrite => {
            if !has_perm("vision:local") || !has_perm("layer:write") {
                return Err(format!(
                    "Plugin pipeline requires 'vision:local' and 'layer:write' to invoke '{cmd}'"
                ));
            }
            None
        }
        PluginCapability::Denied => {
            return Err(format!("Sandboxed plugin pipeline rejected unknown or disallowed command '{cmd}'"));
        }
    };

    if let Some((accepted, label)) = required {
        if !accepted.iter().any(|perm| has_perm(perm)) {
            return Err(format!(
                "Plugin pipeline requires permission '{label}' to invoke '{cmd}' (declared: {:?})",
                permissions
            ));
        }
    }
    Ok(())
}

fn emit_agent_document(app: &AppHandle, event: &str, snap: &Value, mut payload: Value) {
    if !snap.is_object() {
        return;
    }
    payload["document"] = snap["document"].clone();
    payload["incarnation"] = snap["incarnation"].clone();
    payload["session"] = snap["session"].clone();
    payload["exchangeSeq"] = snap["exchangeSeq"].clone();
    payload["snapshot"] = snap.clone();
    let _ = app.emit(event, payload);
}

fn execute_agent_steps_impl(
    app: &AppHandle,
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    steps: &[Value],
    actor: &str,
    expected_session: &str,
) -> Result<Value, String> {
    execute_agent_steps_core(worker, agent, work_dir, document, incarnation, steps, actor,
        false, None, Some(expected_session), None, |event| emit_agent_event(app, actor, event))
}

fn snapshot_undo_top_id(snapshot: &Value) -> Result<u64, String> {
    snapshot
        .pointer("/history/undoTopId")
        .and_then(Value::as_u64)
        .ok_or_else(|| "Snapshot missing undoTopId".into())
}

fn snapshot_revision(snapshot: &Value) -> Result<i64, String> {
    snapshot["revision"]
        .as_i64()
        .filter(|r| *r >= 0)
        .ok_or_else(|| "Snapshot missing document revision".into())
}

fn worker_step_error(env: &Value) -> String {
    let code = env.pointer("/error/code").and_then(Value::as_str).unwrap_or("FAILED");
    let msg = env.pointer("/error/message").and_then(Value::as_str).unwrap_or("Worker rejected step");
    format!("{code}: {msg}")
}

// The guard lives from the baseline read through the last successful step or
// the last undo. No helper below this boundary acquires the worker mutex.
struct ProtectedBatch<'a> {
    _operation: worker::Operation,
    host: std::sync::MutexGuard<'a, WorkerHost>,
    document: &'a str,
    incarnation: u64,
    session: String,
    expected_revision: i64,
    baseline_top_id: u64,
    current_top_id: u64,
    pushed_undo_ids: Vec<u64>,
    uncertain_commit: Option<Value>,
}

impl<'a> ProtectedBatch<'a> {
    fn begin_bound(
        worker: &'a Mutex<WorkerHost>,
        expected_session: Option<&str>,
        document: &'a str,
        incarnation: u64,
        expected_revision: Option<i64>,
    ) -> Result<(Self, Value), String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let operation = worker::Operation::begin(&host.uncertain_docs, "document.batch").map_err(host_error)?;
        let snapshot = fetch_snapshot_locked(&mut host, expected_session, document, incarnation)?;
        let session = host.session_id().ok_or("Missing worker session")?.to_owned();
        let revision = snapshot_revision(&snapshot)?;
        if expected_revision.is_some_and(|expected| revision != expected) {
            return Err("STALE_REVISION: Document changed while background operation was running".into());
        }
        let baseline_top_id = snapshot_undo_top_id(&snapshot)?;
        let batch = Self {
            _operation: operation,
            host,
            document,
            incarnation,
            session,
            expected_revision: revision,
            baseline_top_id,
            current_top_id: baseline_top_id,
            pushed_undo_ids: Vec::new(),
            uncertain_commit: None,
        };
        Ok((batch, snapshot))
    }

    fn snapshot(&mut self) -> Result<Value, String> {
        fetch_snapshot_locked(&mut self.host, Some(&self.session), self.document, self.incarnation)
    }

    fn dispatch(&mut self, cmd: &str, args: &Value) -> Result<Value, String> {
        let mut env = dispatch_native_step(
            &mut self.host,
            self.document,
            self.incarnation,
            Some(&self.session),
            Some(self.expected_revision),
            cmd,
            args,
        )?;
        if env["ok"] == true {
            // Query responses need not carry a snapshot. Never guess a revision
            // from the number of steps (in particular for native no-ops).
            if env.pointer("/data/snapshot").is_none() {
                env["data"]["snapshot"] = self.snapshot()?;
            }
            self.expected_revision = snapshot_revision(&env["data"]["snapshot"])?;
            let after_top_id = snapshot_undo_top_id(&env["data"]["snapshot"])?;
            if after_top_id != self.current_top_id && after_top_id != 0 {
                self.pushed_undo_ids.push(after_top_id);
                self.current_top_id = after_top_id;
            }
        }
        Ok(env)
    }

    fn commit(&mut self, cmd: &str, args: Value) -> Result<Value, String> {
        let env = self.dispatch(cmd, &args)?;
        if env["ok"] != true {
            let error = worker_step_error(&env);
            if worker_outcome_uncertain(&env) {
                self.uncertain_commit = Some(env);
            }
            return Err(error);
        }
        Ok(env)
    }

    fn transaction_emitting<T>(
        mut self,
        app: &AppHandle,
        actor: &str,
        run: impl FnOnce(&mut Self) -> Result<T, String>,
    ) -> Result<T, String> {
        match run(&mut self) {
            Ok(val) => Ok(val),
            Err(error) => {
                let doc = self.document.to_string();
                let inc = self.incarnation;
                let sess = self.session.clone();
                if let Some(mut env) = self.uncertain_commit.take() {
                    // An unobserved undo entry must never be rolled back speculatively.
                    drop(self);
                    report_vision_uncertainty(&mut env, &sess, &doc, inc,
                        |event| emit_agent_event(app, actor, event));
                    return Err(env.to_string());
                }
                let rollback_res = self.rollback();
                let rollback_seq = self.host.exchange_seq();
                let fallback_snap = if rollback_res.is_err() { self.snapshot().ok() } else { None };
                drop(self);
                match rollback_res {
                    Ok((count, snapshot)) => {
                        emit_agent_event(
                            app,
                            actor,
                            AgentDocumentEvent::Updated {
                                snapshot: &snapshot,
                                dirty: None,
                                count: 0,
                                restored_at: None,
                            },
                        );
                        Err(format!("{error} (rolled back {count} undo entries)"))
                    }
                    Err(reason) => {
                        let msg = incomplete_rollback(&error, &reason);
                        if let Some(snapshot) = fallback_snap.as_ref() {
                            emit_agent_event(
                                app,
                                actor,
                                AgentDocumentEvent::Updated {
                                    snapshot,
                                    dirty: None,
                                    count: 0,
                                    restored_at: None,
                                },
                            );
                        }
                        emit_agent_event(
                            app,
                            actor,
                            AgentDocumentEvent::Uncertain {
                                document: &doc,
                                incarnation: inc,
                                session: &sess,
                                code: "INCOMPLETE_ROLLBACK", exchange_seq: Some(rollback_seq), restored_at: None,
                                message: &msg,
                            },
                        );
                        Err(msg)
                    }
                }
            }
        }
    }

    fn rollback(&mut self) -> Result<(u64, Value), String> {
        let _cleanup = worker::Operation::cleanup(&self.host.uncertain_docs);
        let result = self.rollback_entries();
        if result.is_err() {
            // Save and close cannot overtake registration while the host is locked.
            self.host.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner())
                .uncertain(&self.session, self.document, self.incarnation, Some(self.host.exchange_seq()));
        }
        result
    }

    fn rollback_entries(&mut self) -> Result<(u64, Value), String> {
        let mut snapshot = self.snapshot()?;
        let mut current_top_id = snapshot_undo_top_id(&snapshot)?;
        let count = self.pushed_undo_ids.len() as u64;
        while let Some(expected_id) = self.pushed_undo_ids.pop() {
            if current_top_id != expected_id {
                return Err("Undo entry evicted during atomic rollback".into());
            }
            let (env, _, _) = self
                .host
                .request_bound(
                    "history.undo",
                    Some(&self.session),
                    Some(self.document),
                    Some(self.incarnation),
                    Some(snapshot_revision(&snapshot)?),
                    json!({}),
                )
                .map_err(|e| e.message)?;
            if env["ok"] != true {
                return Err(worker_step_error(&env));
            }
            snapshot = env["data"]["snapshot"].clone();
            current_top_id = snapshot_undo_top_id(&snapshot)?;
        }
        if current_top_id != self.baseline_top_id {
            return Err("Baseline undo boundary evicted; rollback cannot be verified".into());
        }
        Ok((count, snapshot))
    }
}

fn incomplete_rollback(error: &str, reason: &str) -> String {
    json!({
        "message": error, "rollbackStatus": "incomplete",
        "uncertainOutcome": true, "rollbackError": reason,
    })
    .to_string()
}

fn resolve_layer_ref_with_aliases(
    raw_target: &str,
    snapshot: Option<&Value>,
    active_layer_id: Option<&str>,
    last_layer_id: Option<&str>,
    saved_layers: &std::collections::HashMap<String, String>,
) -> Result<String, String> {
    let trimmed = raw_target.trim();
    if trimmed == "$lastLayer" {
        if let Some(lid) = last_layer_id {
            return Ok(lid.to_string());
        }
        return Err("No layer has been created yet in this batch for '$lastLayer'.".into());
    }
    if let Some(saved) = saved_layers.get(trimmed) {
        return Ok(saved.clone());
    }
    if let Some(snap) = snapshot {
        agent_server::resolve_target_layer_id(snap, Some(trimmed), active_layer_id)
    } else {
        Ok(trimmed.to_string())
    }
}

fn resolve_step_layer_args(
    args: &Value,
    snapshot: Option<&Value>,
    active_layer_id: Option<&str>,
    last_layer_id: Option<&str>,
    last_path_id: Option<&str>,
    saved_layers: &std::collections::HashMap<String, String>,
) -> Result<Value, String> {
    let Some(map) = args.as_object() else {
        return Ok(args.clone());
    };
    let mut cloned = map.clone();
    // Support friendly aliases (`layer` -> `layerId`, `parentGroup` -> `parentId`, `afterLayer` -> `afterLayerId`)
    if !cloned.contains_key("layerId") {
        if let Some(layer_val) = cloned.remove("layer") {
            cloned.insert("layerId".to_string(), layer_val);
        }
    }
    if !cloned.contains_key("parentId") {
        if let Some(parent_val) = cloned.remove("parentGroup") {
            cloned.insert("parentId".to_string(), parent_val);
        }
    }
    if !cloned.contains_key("afterLayerId") {
        if let Some(after_val) = cloned.remove("afterLayer") {
            cloned.insert("afterLayerId".to_string(), after_val);
        }
    }
    for key in ["layerId", "parentId", "afterLayerId", "relativeTo", "sourceLayerId"] {
        if let Some(raw_target) = cloned.get(key).and_then(Value::as_str).map(String::from) {
            if !raw_target.trim().is_empty() {
                let resolved = resolve_layer_ref_with_aliases(
                    &raw_target,
                    snapshot,
                    active_layer_id,
                    last_layer_id,
                    saved_layers,
                )?;
                cloned.insert(key.to_string(), Value::String(resolved));
            }
        }
    }
    if let Some(arr) = cloned.get("layerIds").and_then(Value::as_array).cloned() {
        let mut resolved_arr = Vec::with_capacity(arr.len());
        for item in arr {
            if let Some(s) = item.as_str() {
                let resolved = resolve_layer_ref_with_aliases(
                    s,
                    snapshot,
                    active_layer_id,
                    last_layer_id,
                    saved_layers,
                )?;
                resolved_arr.push(Value::String(resolved));
            } else {
                resolved_arr.push(item);
            }
        }
        cloned.insert("layerIds".to_string(), Value::Array(resolved_arr));
    }
    if let Some(raw_path) = cloned.get("pathId").and_then(Value::as_str).map(String::from) {
        if raw_path.trim() == "$lastPath" {
            let pid = last_path_id.ok_or_else(|| {
                "No path has been created yet in this batch for '$lastPath'.".to_string()
            })?;
            cloned.insert("pathId".to_string(), Value::String(pid.to_string()));
        }
    }
    Ok(Value::Object(cloned))
}

fn find_layer_position_in_tree(
    nodes: &[Value],
    target_id: &str,
    parent_id: Option<&str>,
) -> Option<(Option<String>, usize)> {
    for (idx, n) in nodes.iter().enumerate() {
        let nid = n.get("id").and_then(Value::as_str).unwrap_or("");
        if nid == target_id {
            return Some((parent_id.map(String::from), idx));
        }
        if let Some(children) = n.get("children").and_then(Value::as_array) {
            if let Some(found) = find_layer_position_in_tree(children, target_id, Some(nid)) {
                return Some(found);
            }
        }
    }
    None
}

fn find_layer_position(snapshot: &Value, target_id: &str) -> Option<(Option<String>, usize)> {
    let layers = snapshot.get("layers").and_then(Value::as_array)?;
    find_layer_position_in_tree(layers, target_id, None)
}

fn find_layer_in_snapshot<'a>(snapshot: &'a Value, target_id: &str) -> Option<&'a Value> {
    fn visit<'a>(nodes: &'a [Value], target_id: &str) -> Option<&'a Value> {
        for node in nodes {
            if node["id"] == target_id {
                return Some(node);
            }
            if let Some(children) = node["children"].as_array() {
                if let Some(found) = visit(children, target_id) {
                    return Some(found);
                }
            }
        }
        None
    }
    visit(snapshot["layers"].as_array()?, target_id)
}

fn find_layer_bounds(snapshot: &Value, target_id: &str) -> Option<(f64, f64, f64, f64)> {
    let layer = find_layer_in_snapshot(snapshot, target_id)?;
    Some((
        layer["offsetX"].as_f64().unwrap_or(0.0),
        layer["offsetY"].as_f64().unwrap_or(0.0),
        layer["width"].as_f64().unwrap_or(0.0),
        layer["height"].as_f64().unwrap_or(0.0),
    ))
}

fn strip_snapshot_from_step_data(data: &Value) -> Value {
    match data.as_object() {
        Some(obj) => {
            let mut trimmed = serde_json::Map::new();
            for (k, v) in obj {
                if matches!(k.as_str(), "snapshot" | "dirtyRegions" | "createdUndoId") {
                    continue;
                }
                trimmed.insert(k.clone(), v.clone());
            }
            Value::Object(trimmed)
        }
        None => data.clone(),
    }
}

fn worker_documents_in_session(host: &mut WorkerHost) -> Result<(String, Vec<Value>), String> {
    let (session, env) = host.request_in_live_session("session.documents", json!({})).map_err(host_error)?;
    if env.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(env
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("Failed listing open documents")
            .to_string());
    }
    let docs = env.pointer("/data/documents").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok((session, docs))
}

fn refresh_active_doc_fallback(
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    expected_session: &str,
) -> Option<(String, u64)> {
    let mut host = worker.lock().ok()?;
    if host.session_id() != Some(expected_session) { return None }
    let (session, docs) = worker_documents_in_session(&mut host).ok()?;
    agent.enter_worker(&session);
    let current = agent.active_doc.lock().ok().and_then(|g| g.clone());
    if let Some(ref ptr) = current {
        if ptr.worker_session == session && docs.iter().any(|d| {
            d.get("document").and_then(Value::as_str) == Some(ptr.document.as_str())
                && d.get("incarnation").and_then(Value::as_u64) == Some(ptr.incarnation)
        }) {
            return Some((ptr.document.clone(), ptr.incarnation));
        }
    }
    if let Some(first) = docs.first() {
        let doc_id = first.get("document").and_then(Value::as_str)?.to_string();
        let inc = first.get("incarnation").and_then(Value::as_u64).unwrap_or(1);
        agent.set_active_doc(&session, Some(doc_id.clone()), Some(inc), None);
        Some((doc_id, inc))
    } else {
        agent.set_active_doc(&session, None, None, None);
        None
    }
}

const MAX_ATOMIC_STEPS: usize = 64;

fn validate_document_scope(cmd: &str) -> Result<(), String> {
    if matches!(cmd, "document.create" | "document.open" | "document.importImage") {
        return Err(format!("'{cmd}' cannot run in a document-bound batch. Use neuralchroma_create_document separately and target the returned document ID."));
    }
    Ok(())
}

fn validate_agent_step(
    step: &Value,
    actor: &str,
    plugin_permissions: Option<&[String]>,
    atomic: bool,
) -> Result<(), String> {
    let cmd = step.get("command").and_then(Value::as_str).ok_or("Missing 'command'")?;
    let empty = json!({});
    let args = step.get("arguments").unwrap_or(&empty);
    validate_document_scope(cmd)?;
    match actor {
        "plugin-pipeline" => enforce_plugin_pipeline_policy(plugin_permissions.unwrap_or(&[]), cmd, args)?,
        "vision-llm" => enforce_vision_llm_command_policy(cmd, args)?,
        _ => enforce_external_agent_command_policy(cmd, args)?,
    }
    let Some(meta) = registry::lookup(cmd).filter(|meta| meta.json_allowed || meta.vision_action.is_some())
    else {
        let hint = agent_server::suggest_closest_match(cmd, worker::allowed_json_commands())
            .map(|s| format!(" Did you mean '{s}'?"))
            .unwrap_or_default();
        return Err(format!("Disallowed or unknown command '{cmd}'.{hint} Call neuralchroma_describe_command to inspect supported commands."));
    };
    if atomic && !meta.allows_atomic(args) {
        return Err(format!("'{cmd}' cannot be safely rolled back in an atomic batch"));
    }
    if actor != "interactive-ui" && cmd == "layer.setMode"
        && (args["preview"] == true || args.get("baselineMode").is_some())
    {
        return Err("Transient blend previews are reserved for the interactive UI".into());
    }
    validate_command_arguments(cmd, args)
        .map_err(|err| format!("Invalid arguments for '{cmd}': {}", err.message))
}

// A later commit, refresh or batch step may have a different exchange order.
fn restoration_stamp(env: &Value) -> Option<(u64, u64)> {
    let data = if env["ok"] == true { &env["data"] } else { &env["error"]["details"] };
    if data["restoredPreview"] != true {
        return None;
    }
    let stamp = &data["restoredPreviewAt"];
    let revision = stamp["revision"].as_u64().or_else(|| data["revision"].as_u64())
        .or_else(|| data["snapshot"]["revision"].as_u64())?;
    let seq = stamp["exchangeSeq"].as_u64().or_else(|| env["exchangeSeq"].as_u64())
        .or_else(|| data["snapshot"]["exchangeSeq"].as_u64())?;
    Some((revision, seq))
}

fn restoration_json((revision, seq): (u64, u64)) -> Value {
    json!({ "revision": revision, "exchangeSeq": seq })
}

// A shortcut is one logical edit. The projection may already have changed
// during begin (hover restoration) or update, even for a no-op commit.
fn merge_shortcut_damage(mut result: Value, prior: &[&Value]) -> Value {
    let restored_at = restoration_stamp(&result)
        .or_else(|| prior.iter().rev().find_map(|env| restoration_stamp(env)));
    let dest = if result["ok"] == true {
        &mut result["data"]
    } else if restored_at.is_some() {
        let details = &mut result["error"]["details"];
        if details["restoredPreview"] != true {
            if let Some(begin) = prior.iter().rev().find(|env| env["data"]["restoredPreview"] == true) {
                for key in ["document", "incarnation", "revision"] {
                    details[key] = begin["data"][key].clone();
                }
            }
        }
        details
    } else {
        return result;
    };
    if let Some(stamp) = restored_at {
        dest["restoredPreview"] = json!(true);
        dest["restoredPreviewAt"] = restoration_json(stamp);
    }
    for step in prior {
        if let Some(rects) = step["data"]["dirtyRegions"].as_array().filter(|r| !r.is_empty()) {
            if !dest["dirtyRegions"].is_array() {
                dest["dirtyRegions"] = json!([]);
            }
            dest["dirtyRegions"].as_array_mut().unwrap().extend(rects.iter().cloned());
        }
    }
    result
}

fn dispatch_native_step(
    host: &mut WorkerHost,
    document: &str,
    incarnation: u64,
    session: Option<&str>,
    revision: Option<i64>,
    cmd: &str,
    args: &Value,
) -> Result<Value, String> {
    let docs = host.uncertain_docs.clone();
    let mut request = |command: &str, arguments: Value| {
        host.request_bound(command, session, Some(document), Some(incarnation), revision, arguments)
            .map(|(env, _, _)| env)
            .map_err(host_error)
    };
    let (begin, token, opacity, abort) = match cmd {
        "filter.commitLive" if args.get("previewId").is_none() => {
            let preview = request("filter.previewBegin", args.clone())?;
            if preview["ok"] != true {
                return Ok(preview);
            }
            let id = preview["data"]["previewId"].as_str().ok_or("Missing preview ID")?;
            let token = json!({ "previewId": id });
            (preview, token, None, "filter.previewAbort")
        }
        "opacity.commit" if args.get("gestureId").is_none() => {
            let opacity = args["opacity"].as_f64().filter(|n| n.is_finite())
                .ok_or("opacity.commit requires a finite numeric opacity")?.clamp(0.0, 1.0);
            let mut begin_args = json!({});
            if let Some(layer_id) = args.get("layerId").filter(|v| !v.is_null()) {
                begin_args["layerId"] = layer_id.clone();
            }
            if let Some(layer_ids) = args.get("layerIds").filter(|v| !v.is_null()) {
                begin_args["layerIds"] = layer_ids.clone();
            }
            let begin = request("opacity.begin", begin_args)?;
            if begin["ok"] != true {
                return Ok(begin);
            }
            let id = begin["data"]["gestureId"].as_str().ok_or("Missing gesture ID")?;
            let token = json!({ "gestureId": id });
            (begin, token, Some(opacity), "opacity.cancel")
        }
        _ => return request(cmd, args.clone()),
    };

    // Only abort an interaction begun here. Preserve the original transport
    // error or uncertain outcome even if the worker already consumed the ID.
    let mut update = None;
    let result = (|| {
        if let Some(opacity) = opacity {
            let mut args = token.clone();
            args["opacity"] = json!(opacity);
            let env = request("opacity.update", args)?;
            if env["ok"] != true { return Ok(env); }
            update = Some(env);
        }
        request(cmd, token.clone())
    })();
    let mut prior = vec![&begin];
    if let Some(env) = &update { prior.push(env); }
    let cancel;
    if !matches!(&result, Ok(env) if env["ok"] == true) {
        let _cleanup = worker::Operation::cleanup(&docs);
        cancel = request(abort, token);
        if let Ok(env) = &cancel {
            if env["ok"] == true {
                prior.push(env);
            } else if matches!(&result, Ok(failed) if !worker_outcome_uncertain(failed)) {
                return Ok(merge_shortcut_damage(env.clone(), &prior));
            }
        }
    }
    result.map(|env| merge_shortcut_damage(env, &prior))
}

pub(crate) enum AgentDocumentEvent<'a> {
    Opened { snapshot: &'a Value },
    Updated { snapshot: &'a Value, dirty: Option<&'a [Value]>, count: usize, restored_at: Option<(u64, u64)> },
    Closed { document: &'a str, incarnation: u64, session: &'a str },
    Uncertain {
        document: &'a str,
        incarnation: u64,
        session: &'a str,
        code: &'a str,
        message: &'a str,
        exchange_seq: Option<u64>,
        restored_at: Option<(u64, u64)>,
    },
}

fn record_uncertain_event(docs: &UncertainDocs, event: &AgentDocumentEvent<'_>) {
    if let AgentDocumentEvent::Uncertain { session, document, incarnation, exchange_seq, .. } = event {
        docs.lock().unwrap_or_else(|e| e.into_inner()).uncertain(session, document, *incarnation, *exchange_seq);
    }
}

fn emit_agent_event(app: &AppHandle, actor: &str, event: AgentDocumentEvent<'_>) {
    record_uncertain_event(&app.state::<AppState>().uncertain_docs, &event);
    match event {
        AgentDocumentEvent::Opened { snapshot } => emit_agent_document(
            app, "agent-doc-opened", snapshot, json!({ "actor": actor }),
        ),
        AgentDocumentEvent::Updated { snapshot, dirty, count, restored_at } => emit_agent_document(
            app,
            "agent-doc-updated",
            snapshot,
            json!({ "dirtyRegions": dirty, "actor": actor, "stepCount": count,
                "restoredPreview": restored_at.is_some(), "restoredPreviewAt": restored_at.map(restoration_json) }),
        ),
        AgentDocumentEvent::Closed { document, incarnation, session } => {
            let _ = app.emit(
                "agent-doc-closed",
                json!({
                    "document": document, "incarnation": incarnation, "session": session, "actor": actor,
                }),
            );
        }
        AgentDocumentEvent::Uncertain { document, incarnation, session, code, message, exchange_seq, restored_at } => {
            let _ = app.emit(
                "agent-doc-uncertain",
                json!({
                    "document": document, "incarnation": incarnation, "session": session,
                    "actor": actor, "code": code, "message": message, "exchangeSeq": exchange_seq,
                    "restoredPreview": restored_at.is_some(), "restoredPreviewAt": restored_at.map(restoration_json),
                }),
            );
        }
    }
}

fn all_bounded_reads(steps: &[Value]) -> bool {
    !steps.is_empty() && steps.iter().all(|step| {
        let cmd = step["command"].as_str().unwrap_or_default();
        matches!(cmd, "document.state" | "history.list" | "text.listFonts" |
            "color.sample" | "image.histogram" | "layer.pickAt" | "export.estimateSize" |
            "session.ping" | "session.commands" | "session.documents" | "session.inventory")
            && !command_schemas::mutates_document(cmd)
            && step["arguments"].as_object().is_none_or(|args| args.iter().all(|(key, value)| {
                match key.as_str() {
                    "layerId" | "layer" => value.as_str().and_then(|id| id.strip_prefix("layer-"))
                        .is_some_and(|id| id.parse::<u64>().is_ok()),
                    "parentId" | "parentGroup" | "afterLayerId" | "afterLayer" | "relativeTo" |
                    "sourceLayerId" | "layerIds" | "pathId" => false,
                    _ => true,
                }
            }))
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn execute_agent_steps_core<F>(
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    steps: &[Value],
    actor: &str,
    atomic: bool,
    plugin_permissions: Option<&[String]>,
    expected_session: Option<&str>,
    mcp_session: Option<&str>,
    emit_event: F,
) -> Result<Value, String>
where
    F: FnMut(AgentDocumentEvent<'_>),
{
    let initial = if atomic {
        if steps.len() > MAX_ATOMIC_STEPS {
            return Err(format!("Atomic batches support at most {MAX_ATOMIC_STEPS} steps"));
        }
        for (idx, step) in steps.iter().enumerate() {
            validate_agent_step(step, actor, plugin_permissions, true)
                .map_err(|err| format!("Atomic preflight step {}: {err}", idx + 1))?;
        }
        if all_bounded_reads(steps) { None } else {
            Some(ProtectedBatch::begin_bound(worker, expected_session, document, incarnation, None)?)
        }
    } else {
        // Reject scope changes even if an earlier step could have succeeded.
        for (idx, step) in steps.iter().enumerate() {
            if let Some(cmd) = step["command"].as_str() {
                validate_document_scope(cmd).map_err(|err| format!("Step {}: {err}", idx + 1))?;
            }
        }
        None
    };
    execute_agent_steps_in_batch(
        worker,
        agent,
        work_dir,
        document,
        incarnation,
        steps,
        actor,
        atomic,
        initial,
        plugin_permissions,
        expected_session,
        mcp_session,
        emit_event,
    )
}

#[allow(clippy::too_many_arguments)]
fn execute_agent_steps_in_batch<F>(
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    work_dir: &Path,
    document: &str,
    incarnation: u64,
    steps: &[Value],
    actor: &str,
    atomic: bool,
    initial: Option<(ProtectedBatch<'_>, Value)>,
    plugin_permissions: Option<&[String]>,
    expected_session: Option<&str>,
    mcp_session: Option<&str>,
    mut emit_event: F,
) -> Result<Value, String>
where
    F: FnMut(AgentDocumentEvent<'_>),
{
    let inspection = initial.is_none() && all_bounded_reads(steps);
    // Keep one lock from session selection through the last read. Atomic
    // inspection needs no undo baseline or full snapshot on either side.
    let mut reader = if inspection {
        Some(worker.lock().map_err(|_| "Worker lock poisoned")?)
    } else { None };
    let (mut protected, mut latest_snapshot) = match initial {
        Some((batch, snapshot)) => (Some(batch), Some(snapshot)),
        None if inspection => (None, None),
        None => {
            let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
            let snapshot = fetch_snapshot_locked(&mut host, expected_session, document, incarnation)?;
            (None, Some(snapshot))
        }
    };
    let active_layer_hint = latest_snapshot.as_ref().and_then(|snap| agent.active_layer(snap));
    let session = if let Some(host) = reader.as_ref() {
        expected_session.or_else(|| host.session_id()).ok_or("Missing worker session")?.to_owned()
    } else {
        latest_snapshot.as_ref().and_then(|s| s["session"].as_str())
            .ok_or("Missing worker session")?.to_owned()
    };
    let mut results = Vec::new();
    let mut restored_at = None;
    let mut all_steps_reported_dirty = true;
    let mut all_dirty: Vec<Value> = Vec::new();
    let mut last_created_layer: Option<String> = None;
    let mut last_created_path: Option<String> = None;
    let mut saved_layers: std::collections::HashMap<String, String> = std::collections::HashMap::new();

    for (idx, step) in steps.iter().enumerate() {
        let cmd = step["command"].as_str().unwrap_or("<missing>");
        let label = step.get("label").and_then(Value::as_str).unwrap_or(cmd);
        let empty = json!({});
        let raw_args = step.get("arguments").unwrap_or(&empty);
        let step_result = (|| -> Result<(Value, Value), String> {
            if !atomic {
                validate_agent_step(step, actor, plugin_permissions, false)?;
                if !inspection && latest_snapshot.is_none() {
                    return Err("Document already closed".into());
                }
            }
            let args = resolve_step_layer_args(
                raw_args,
                latest_snapshot.as_ref(),
                active_layer_hint.as_deref(),
                last_created_layer.as_deref(),
                last_created_path.as_deref(),
                &saved_layers,
            )?;
            let mut env = if let Some(host) = reader.as_mut() {
                // These commands ignore document fields in the native worker.
                if cmd.starts_with("session.") || cmd == "text.listFonts" {
                    let state = dispatch_native_step(host, document, incarnation, Some(&session),
                        None, "document.state", &json!({}))?;
                    if state["ok"] != true { return Err(worker_step_error(&state)); }
                }
                dispatch_native_step(host, document, incarnation, Some(&session), None, cmd, &args)?
            } else if let Some(batch) = protected.as_mut() {
                batch.dispatch(cmd, &args)?
            } else if let Some(action) = registry::lookup(cmd).and_then(|meta| meta.vision_action) {
                let lid = args["layerId"].as_str().ok_or("Missing layerId")?;
                run_vision_action_impl(
                    worker,
                    work_dir,
                    document,
                    incarnation,
                    &session,
                    lid,
                    action,
                    args["scale"].as_f64().map(|v| v as f32),
                    None,
                    args["invertMask"].as_bool(),
                )?
            } else {
                let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                let mut effective_args = args.clone();
                // Keep preflight and the history operation under the same worker
                // lock. A UI edit cannot slip between checking and popping the stack.
                if actor == "external-agent"
                    && (cmd == "history.undo" || (cmd == "history.jump" && args["direction"] == "undo"))
                {
                    let count = if cmd == "history.undo" { 1 } else {
                        args["steps"].as_u64().ok_or("Missing history step count")? as usize
                    };
                    let history = dispatch_native_step(&mut host, document, incarnation,
                        Some(&session), None, "history.list", &json!({}))?;
                    let entries = history["data"]["undo"].as_array()
                        .and_then(|stack| stack.get(..count))
                        .ok_or("Cannot verify all requested undo entries")?;
                    agent.check_undo(mcp_session, &session, document, incarnation, entries)?;
                }
                if cmd == "document.close" && actor != "interactive-ui" {
                    let snap = fetch_snapshot_locked(&mut host, Some(&session), document, incarnation)?;
                    let undo_depth = snap.pointer("/history/undoDepth").and_then(Value::as_u64).unwrap_or(0);
                    let redo_depth = snap.pointer("/history/redoDepth").and_then(Value::as_u64).unwrap_or(0);
                    if snap["dirty"] != false || undo_depth > 0 || redo_depth > 0 {
                        return Err("UNSAVED_DOCUMENT: External agents cannot close a document that has unsaved changes or undo/redo history. Ask the user to save or close it manually.".into());
                    }
                    if let Some(obj) = effective_args.as_object_mut() {
                        obj.insert("rejectIfBusy".into(), Value::Bool(true));
                    }
                }
                dispatch_native_step(&mut host, document, incarnation, Some(&session), None, cmd, &effective_args)?
            };
            // Keep snapshot failures on the same fail-fast path as worker
            // rejections, including the notification for earlier successes.
            if !atomic && !inspection
                && env["ok"] == true
                && cmd != "document.close"
                && env.pointer("/data/snapshot").is_none()
            {
                let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                env["data"]["snapshot"] =
                    fetch_snapshot_locked(&mut host, Some(&session), document, incarnation)?;
            }
            Ok((args, env))
        })();

        let (args, env) = match step_result {
            Ok((args, env)) if env["ok"] == true => (args, env),
            failure => {
                drop(reader.take());
                let restoration = failure.as_ref().ok()
                    .and_then(|(_, env)| restoration_details(env));
                restored_at = failure.as_ref().ok()
                    .and_then(|(_, env)| restoration_stamp(env)).or(restored_at);
                let (reason, uncertain) = match &failure {
                    Err(err) => (err.clone(), false),
                    Ok((_, env)) if worker_outcome_uncertain(env) => (
                        "The worker response was too large. Inspect the document before continuing.".into(),
                        true,
                    ),
                    Ok((_, env)) => (worker_step_error(env), false),
                };
                let mut error = format!("Step {} ({cmd}) failed: {reason}", idx + 1);
                let count = results.len();
                if !atomic {
                    error.push_str(&format!(" ({count} of {} steps completed before failure)", steps.len()));
                }
                if uncertain {
                    drop(protected.take());
                    emit_event(AgentDocumentEvent::Uncertain {
                        document, incarnation, session: &session, code: "FRAME_TOO_LARGE", message: &error,
                        exchange_seq: failure.as_ref().ok().and_then(|(_, env)| env["exchangeSeq"].as_u64()),
                        restored_at,
                    });
                }
                if !atomic {
                    if let Some(details) = restoration {
                        // A second oversized response must neither suppress uncertainty
                        // nor pair restoration damage with the pre-step snapshot.
                        latest_snapshot = worker.lock().ok().and_then(|mut host|
                            fetch_snapshot_locked(&mut host, Some(&session), document, incarnation).ok());
                        if let Some(rects) = details["dirtyRegions"].as_array()
                            .filter(|_| latest_snapshot.as_ref().is_some_and(|s| s["revision"] == details["revision"]))
                        {
                            all_dirty.extend(rects.iter().cloned());
                        } else {
                            all_steps_reported_dirty = false;
                        }
                    }
                    if let Some(snapshot) = latest_snapshot.as_ref().filter(|_| count > 0 || restored_at.is_some()) {
                        emit_event(AgentDocumentEvent::Updated {
                            snapshot,
                            dirty: (all_steps_reported_dirty && !uncertain).then_some(&all_dirty),
                            count,
                            restored_at,
                        });
                    }
                }
                if uncertain {
                    // The edit may have committed. Never guess which entry to undo.
                    return Err(json!({
                        "code": "FRAME_TOO_LARGE", "uncertainOutcome": true,
                        "step": idx + 1, "command": cmd, "rollbackStatus": "notAttempted",
                        "message": error,
                    })
                    .to_string());
                }
                let Some(mut batch) = protected.take() else { return Err(error) };
                let rollback = batch.rollback();
                let rollback_seq = batch.host.exchange_seq();
                let (latest, error, rollback_uncertain) = match rollback {
                    Ok((count, snapshot)) => (
                        Some(snapshot),
                        format!("{error} (atomic rollback undid {count} undo entry/entries)"),
                        false,
                    ),
                    Err(reason) => (
                        batch.snapshot().ok(),
                        incomplete_rollback(&error, &reason),
                        true,
                    ),
                };
                drop(batch);
                if let Some(snapshot) = latest.as_ref() {
                    // An actual rollback requires a full refresh; a first-step rejection
                    // can reuse the worker's exact restoration damage.
                    let dirty = restoration.filter(|_| results.is_empty() && !rollback_uncertain)
                        .and_then(|d| d["dirtyRegions"].as_array()).map(Vec::as_slice);
                    emit_event(AgentDocumentEvent::Updated { snapshot, dirty, count: 0, restored_at });
                }
                if rollback_uncertain {
                    emit_event(AgentDocumentEvent::Uncertain {
                        document,
                        incarnation,
                        session: &session,
                        code: "INCOMPLETE_ROLLBACK", exchange_seq: Some(rollback_seq), restored_at,
                        message: &error,
                    });
                }
                return Err(error);
            }
        };
        restored_at = restoration_stamp(&env).or(restored_at);
        let step_data = env.get("data").map(strip_snapshot_from_step_data).unwrap_or_else(|| json!({}));

        if let Some(new_lid) = step_data.get("layerId").and_then(Value::as_str) {
            if registry::lookup(cmd).is_some_and(|m| m.sets_last_layer(&args)) {
                last_created_layer = Some(new_lid.to_string());
            }
            if let Some(save_as) = step.get("saveAs").and_then(Value::as_str) {
                saved_layers.insert(save_as.to_string(), new_lid.to_string());
            }
        }
        if registry::lookup(cmd).is_some_and(|m| m.alias_effect == AliasEffect::SetsLastPath) {
            if let Some(new_pid) = step_data.get("pathId").and_then(Value::as_str) {
                last_created_path = Some(new_pid.to_string());
            }
        }

        if actor == "external-agent" {
            agent.record_undo(mcp_session, &env);
        }
        if cmd == "document.close" {
            agent.forget_document(&session, document, incarnation);
            latest_snapshot = None;
            let _ = refresh_active_doc_fallback(worker, agent, &session);
            if actor != "interactive-ui" {
                emit_event(AgentDocumentEvent::Closed { document, incarnation, session: &session });
            }
        } else if let Some(snap) = env.pointer("/data/snapshot") {
            latest_snapshot = Some(snap.clone());
        }
        if let Some(dirty) = env.pointer("/data/dirtyRegions").and_then(Value::as_array) {
            all_dirty.extend(dirty.iter().cloned());
        } else if command_schemas::mutates_document(cmd) {
            all_steps_reported_dirty = false;
        }
        agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: session.clone(), incarnation,
            timestamp_ms: now_millis(),
            document_id: document.to_string(),
            actor: actor.to_string(),
            action: cmd.to_string(),
            detail: label.to_string(),
            layer_id: args
                .get("layerId")
                .and_then(Value::as_str)
                .map(String::from)
                .or_else(|| step_data.get("layerId").and_then(Value::as_str).map(String::from)),
        });
        results.push(json!({
            "step": idx + 1,
            "command": cmd,
            "label": label,
            "ok": true,
            "data": step_data,
            "error": env.get("error").cloned().unwrap_or(Value::Null),
        }));
    }

    drop(reader);
    drop(protected);
    if let Some(snapshot) = latest_snapshot.as_ref() {
        emit_event(AgentDocumentEvent::Updated {
            snapshot,
            dirty: all_steps_reported_dirty.then_some(&all_dirty),
            count: results.len(),
            restored_at,
        });
    }

    Ok(json!({
        "executed": results.len(),
        "results": results,
        "snapshot": latest_snapshot,
        "sceneGraph": latest_snapshot.as_ref().map(agent_server::compact_scene_graph),
    }))
}

fn restoration_details(env: &Value) -> Option<&Value> {
    env.pointer("/error/details").filter(|details| details["restoredPreview"] == true)
}

// Direct requests have no batch accumulator. Refresh before converting the
// rejection to an MCP error, using the worker that actually returned it.
fn check_mcp_response(
    worker: &Mutex<WorkerHost>,
    binding: &AgentSessionBinding,
    env: &Value,
    emit: &dyn Fn(AgentDocumentEvent<'_>),
) -> Result<(), String> {
    if env["ok"] == true {
        return Ok(());
    }
    if worker_outcome_uncertain(env) {
        emit(AgentDocumentEvent::Uncertain {
            document: &binding.document, incarnation: binding.incarnation,
            session: &binding.worker_session, code: "FRAME_TOO_LARGE",
            exchange_seq: env["exchangeSeq"].as_u64(), restored_at: restoration_stamp(env),
            message: "The edit may have committed. Inspect the document before continuing.",
        });
        if let Ok(snapshot) = binding.snapshot(worker) {
            emit(AgentDocumentEvent::Updated { snapshot: &snapshot, dirty: None, count: 0, restored_at: restoration_stamp(env) });
        }
    } else if let Some(details) = restoration_details(env) {
        let snapshot = binding.snapshot(worker)?;
        let dirty = details["dirtyRegions"].as_array()
            .filter(|_| snapshot["revision"] == details["revision"]).map(Vec::as_slice);
        emit(AgentDocumentEvent::Updated { snapshot: &snapshot, dirty, count: 0, restored_at: restoration_stamp(env) });
    }
    Err(worker_step_error(env))
}

impl AgentSessionBinding {
    fn snapshot(&self, worker: &Mutex<WorkerHost>) -> Result<Value, String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        fetch_snapshot_locked(&mut host, Some(&self.worker_session), &self.document, self.incarnation)
    }

    fn capture(&self, worker: &Mutex<WorkerHost>, work_dir: &Path) -> Result<(u32, u32, Vec<u8>), String> {
        capture_document_rgba_bound(worker, work_dir, &self.document, self.incarnation,
            Some(&self.worker_session), None)
    }

    fn request(&self, host: &mut WorkerHost, command: &str, args: Value) -> Result<Value, String> {
        host.request_bound(command, Some(&self.worker_session), Some(&self.document),
            Some(self.incarnation), None, args).map(|(env, _, _)| env).map_err(host_error)
    }
}

fn attach_optional_preview(
    mut content: Vec<Value>,
    args: &Value,
    worker: &Arc<Mutex<WorkerHost>>,
    work_dir: &Path,
    binding: &AgentSessionBinding,
) -> Vec<Value> {
    if args.get("returnPreview").and_then(Value::as_bool) != Some(true) {
        return content;
    }
    if let Ok((w, h, rgba)) = binding.capture(worker, work_dir) {
        let Ok((_ow, _oh, png, _legend)) =
            agent_server::render_annotated_som_png(&|| Ok(()), w, h, &rgba, &[], 768, false) else { return content };
        let b64 = agent_server::encode_base64_str(&png);
        content.insert(
            0,
            json!({ "type": "image", "mimeType": "image/png", "data": b64 }),
        );
    }
    content
}

fn check_mcp_incarnation(args: &Value, actual: u64) -> Result<(), String> {
    if let Some(expected) = args.get("incarnation") {
        if expected.as_u64() != Some(actual) {
            return Err("Stale or invalid document incarnation. List open documents and retry.".into());
        }
    }
    Ok(())
}

fn default_mcp_document(
    worker_session: &str,
    agent: &agent_server::AgentServerManager,
    docs: &[Value],
    bound: Option<AgentSessionBinding>,
) -> Option<(String, u64)> {
    let live = |(doc, inc): &(String, u64)| docs.iter()
        .any(|d| d["document"] == *doc && d["incarnation"] == *inc);
    let bound = bound.map(|b| (b.document, b.incarnation)).filter(live);
    bound.or_else(|| agent.active_doc.lock().ok()?.as_ref()
        .filter(|p| p.worker_session == worker_session)
        .map(|p| (p.document.clone(), p.incarnation)).filter(live))
        .or_else(|| Some((docs.first()?["document"].as_str()?.to_owned(),
                          docs.first()?["incarnation"].as_u64()?)))
}

fn document_query(value: Option<&Value>) -> Result<&str, String> {
    value.and_then(Value::as_str).map(str::trim).filter(|q| !q.is_empty())
        .ok_or_else(|| "Expected a nonempty document ID or name".into())
}

fn match_document(docs: &[Value], query: &str, allow_partial_name: bool) -> Result<(String, u64), String> {
    let describe = |d: &Value| format!("'{}' ({})", d["name"].as_str().unwrap_or("Untitled"),
        d["document"].as_str().unwrap_or_default());
    let query_lower = query.to_lowercase();
    // IDs always win. Only use a partial name if no exact name exists.
    let doc = if let Some(doc) = docs.iter().find(|d| d["document"] == query) {
        doc
    } else {
        if query.strip_prefix("doc-").is_some_and(|rest|
            !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(format!("Document '{query}' not found"));
        }
        let mut matches: Vec<_> = docs.iter().filter(|d|
            d["name"].as_str().is_some_and(|n| n.to_lowercase() == query_lower)).collect();
        if allow_partial_name && matches.is_empty() {
            matches = docs.iter().filter(|d|
                d["name"].as_str().is_some_and(|n| n.to_lowercase().contains(&query_lower))).collect();
        }
        match matches.as_slice() {
            [] => return Err(format!("Document '{query}' not found. Open documents: {}",
                docs.iter().map(describe).collect::<Vec<_>>().join(", "))),
            [one] => *one,
            _ => return Err(format!("Ambiguous document '{query}'. Use a document ID: {}",
                matches.into_iter().map(describe).collect::<Vec<_>>().join(", "))),
        }
    };
    Ok((doc["document"].as_str().ok_or("Missing document ID")?.to_owned(),
        doc["incarnation"].as_u64().ok_or("Missing document incarnation")?))
}

fn resolve_mcp_document(
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    session: Option<&str>,
    args: &Value,
    mutating: bool,
) -> Result<AgentSessionBinding, String> {
    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
    let (worker_session, docs) = worker_documents_in_session(&mut host)?;
    let bound = agent.observe_worker(session, &worker_session, false)?;
    let selected = if let Some(target) = args.get("document") {
        match_document(&docs, document_query(Some(target))?, false)?
    } else {
        if session.is_none() && mutating && docs.len() > 1 {
            return Err(
                "Multiple documents are open and no Mcp-Session-Id or explicit 'document' argument was supplied. \
                 Pass 'document' explicitly or initialize an MCP session first so you do not edit the wrong tab."
                    .to_string(),
            );
        }
        default_mcp_document(&worker_session, agent, &docs, bound)
            .ok_or("No open document in NeuralChroma. Call neuralchroma_create_document first.")?
    };
    check_mcp_incarnation(args, selected.1)?;
    Ok(AgentSessionBinding { worker_session, document: selected.0, incarnation: selected.1 })
}

#[tauri::command]
fn agent_server_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<agent_server::AgentServerStatus, agent_server::AgentStartError> {
    let cfg_dir = resolve_config_dir(&app);
    state.agent.set_config_dir(cfg_dir.clone());
    let listen_port = port.unwrap_or(47321).max(1024);
    let app_clone = app.clone();
    let worker_clone = Arc::clone(&state.worker);
    let agent_clone = Arc::clone(&state.agent);
    let cfg_for_handler = cfg_dir.clone();
    let handler = Arc::new(move |method: &str, path: &str, body: &str, session: Option<&str>| {
        handle_neuralchroma_mcp_rpc(
            &|event| emit_agent_event(&app_clone, "external-agent", event),
            &worker_clone, &agent_clone, &cfg_for_handler,
            method, path, body, session)
    });
    state.agent.start_http(&cfg_dir, listen_port, handler)?;
    Ok(state.agent.status())
}

#[tauri::command]
fn agent_server_stop(app: AppHandle, state: State<'_, AppState>) -> agent_server::AgentServerStatus {
    state.agent.stop_http(&resolve_config_dir(&app));
    state.agent.status()
}

#[tauri::command]
fn agent_server_rotate_token(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<agent_server::AgentServerStatus, String> {
    let cfg_dir = resolve_config_dir(&app);
    state.agent.set_config_dir(cfg_dir.clone());
    state.agent.rotate_token(&cfg_dir)?;
    Ok(state.agent.status())
}

#[tauri::command]
fn agent_install_mcp_client(
    app: AppHandle,
    state: State<'_, AppState>,
    client: String,
    transport: Option<String>,
) -> Result<agent_server::McpClientInstallResult, String> {
    let cfg_dir = resolve_config_dir(&app);
    state.agent.set_config_dir(cfg_dir.clone());
    if transport.as_deref() == Some("http") {
        state.agent.ensure_persistent_token(&cfg_dir)?;
    }
    let mut st = state.agent.status();
    if !st.running && transport.as_deref() == Some("http") {
        let port = load_prefs(&cfg_dir).agent_mcp_port;
        st.endpoint = format!("http://127.0.0.1:{port}/mcp");
    }
    let target_path = agent_server::resolve_mcp_client_config_path(&client)?;
    let mode = transport.unwrap_or_else(|| "stdio".to_string());
    agent_server::install_mcp_client_config_at(
        &target_path,
        &client,
        &mode,
        &st.binary_path,
        &st.endpoint,
        &st.auth_token,
    )
}

#[tauri::command]
fn agent_server_status(app: AppHandle, state: State<'_, AppState>) -> agent_server::AgentServerStatus {
    state.agent.set_config_dir(resolve_config_dir(&app));
    state.agent.status()
}

#[tauri::command]
fn agent_set_active_doc(
    state: State<'_, AppState>,
    worker_session: String,
    document: Option<String>,
    incarnation: Option<u64>,
    layer_id: Option<String>,
) {
    state.agent.set_active_doc(&worker_session, document, incarnation, layer_id);
}

#[tauri::command]
fn agent_list_skills(app: AppHandle, state: State<'_, AppState>) -> Vec<agent_server::SavedAgentSkill> {
    state.agent.set_config_dir(resolve_config_dir(&app));
    state.agent.list_skills()
}

#[tauri::command]
fn agent_save_skill(
    app: AppHandle,
    state: State<'_, AppState>,
    skill: agent_server::SavedAgentSkill,
) -> Result<agent_server::SavedAgentSkill, String> {
    for step in &skill.steps {
        enforce_external_agent_command_policy(&step.command, &step.arguments).map_err(|e| {
            format!("Saved skill step '{}' blocked by filesystem sandbox: {e}", step.command)
        })?;
    }
    state.agent.set_config_dir(resolve_config_dir(&app));
    state.agent.save_skill(skill)
}

#[tauri::command]
fn agent_delete_skill(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    state.agent.set_config_dir(resolve_config_dir(&app));
    state.agent.delete_skill(&id)
}

#[tauri::command]
async fn agent_run_skill(
    app: AppHandle,
    state: State<'_, AppState>,
    worker_session: String,
    document: String,
    incarnation: u64,
    id: String,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "agent_run_skill").map_err(host_error)?;
        let cfg_dir = resolve_config_dir(&app);
        state.agent.set_config_dir(cfg_dir.clone());
        let skill = state
            .agent
            .list_skills()
            .into_iter()
            .find(|s| s.id == id)
            .ok_or_else(|| format!("Skill '{id}' not found"))?;
        let step_vals: Vec<Value> = skill
            .steps
            .iter()
            .map(|st| {
                json!({
                    "command": st.command,
                    "arguments": st.arguments,
                    "label": st.label.clone().unwrap_or_else(|| st.command.clone())
                })
            })
            .collect();
        execute_agent_steps_impl(
            &app,
            &state.worker,
            &state.agent,
            &cfg_dir.join("agent-work"),
            &document,
            incarnation,
            &step_vals,
            "skill-macro",
            &worker_session,
        )
    })
    .await
    .map_err(|e| format!("Skill macro task failed: {e}"))?
}

#[tauri::command]
fn agent_list_provenance(
    state: State<'_, AppState>,
    document_id: Option<String>,
    worker_session: String,
    incarnation: Option<u64>,
) -> Vec<agent_server::ProvenanceEntry> {
    if document_id.is_some() != incarnation.is_some() { return Vec::new() }
    state.agent.list_provenance(&worker_session, document_id.as_deref().zip(incarnation))
}

#[tauri::command]
fn agent_record_provenance(state: State<'_, AppState>, entry: agent_server::ProvenanceEntry) {
    state.agent.record_provenance(entry);
}

#[tauri::command]
fn agent_export_provenance(
    state: State<'_, AppState>,
    worker_session: String,
    incarnation: Option<u64>,
    document_id: Option<String>,
    dest_path: String,
) -> Result<String, String> {
    if document_id.is_some() != incarnation.is_some() { return Err("Incomplete document identity".into()) }
    let entries = state.agent.list_provenance(&worker_session, document_id.as_deref().zip(incarnation));
    let manifest = json!({
        "schema": "org.neuralchroma.c2pa-provenance/v1",
        "generator": concat!("NeuralChroma ", env!("NC_APP_VERSION"), " (GNU GIMP 3.2.8 Engine)"),
        "exportedAtMs": now_millis(),
        "documentId": document_id,
        "summary": {
            "totalActions": entries.len(),
            "humanActions": entries.iter().filter(|e| e.actor == "human").count(),
            "aiAndAgentActions": entries.iter().filter(|e| e.actor != "human").count(),
        },
        "entries": entries
    });
    agent_server::save_json_file(Path::new(&dest_path), &manifest)?;
    Ok(dest_path)
}

#[tauri::command]
async fn agent_semantic_mask(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    layer_id: String,
    box_norm: [f32; 4],
    feather: Option<f32>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = worker::Operation::begin(&state.uncertain_docs, "agent_semantic_mask").map_err(host_error)?;
        let work_dir = resolve_config_dir(&app).join("agent-work");
        let snap = fetch_bound_snapshot(&state.worker, &expected_session, &document, incarnation)?;
        let env = run_semantic_mask_impl(
            &state.worker,
            &work_dir,
            &document,
            incarnation,
            &expected_session,
            Some(snapshot_revision(&snap)?),
            &layer_id,
            box_norm,
            feather.unwrap_or(2.0),
        )?;
        let env = require_vision_commit(env, snap["session"].as_str().ok_or("Missing worker session")?, &document, incarnation,
            |event| emit_agent_event(&app, "local-vision", event))?;
        state.agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: snap["session"].as_str().ok_or("Missing worker session")?.to_owned(), incarnation,
            timestamp_ms: now_millis(),
            document_id: document,
            actor: "local-vision".into(),
            action: "semantic-mask".into(),
            detail: format!("Grounded box [{:.2},{:.2},{:.2},{:.2}]", box_norm[0], box_norm[1], box_norm[2], box_norm[3]),
            layer_id: Some(layer_id),
        });
        Ok(env)
    })
    .await
    .map_err(|e| format!("Semantic mask task failed: {e}"))?
}

#[tauri::command]
async fn agent_render_annotated_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    expected_session: String,
    max_edge: Option<u32>,
    annotate: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "agent_render_annotated_preview").map_err(host_error)?;
        let work_dir = resolve_config_dir(&app).join("agent-work");
        let snap = fetch_bound_snapshot(&state.worker, &expected_session, &document, incarnation)?;
        let layers = snap.get("layers").and_then(Value::as_array).cloned().unwrap_or_default();
        let (w, h, rgba) = capture_document_rgba_bound(&state.worker, &work_dir, &document, incarnation, Some(&expected_session), Some(snapshot_revision(&snap)?))?;
        let (ow, oh, png, legend) = agent_server::render_annotated_som_png(
            &|| op.check_active(), w,
            h,
            &rgba,
            &layers,
            max_edge.unwrap_or(1024),
            annotate.unwrap_or(true),
        )?;
        op.finish(json!({
            "width": ow,
            "height": oh,
            "pngBase64": agent_server::encode_base64_str(&png),
            "legend": legend,
            "sceneGraph": agent_server::compact_scene_graph(&snap),
        }))
    })
    .await
    .map_err(|e| format!("Render annotated preview task failed: {e}"))?
}

#[tauri::command]
fn llm_get_config(app: AppHandle) -> llm::LlmConfigPublic {
    llm::load_llm_config(&resolve_config_dir(&app)).to_public()
}

#[tauri::command]
fn llm_save_config(
    app: AppHandle,
    input: llm::LlmConfigSaveInput,
) -> Result<llm::LlmConfigPublic, String> {
    llm::save_llm_config(&resolve_config_dir(&app), input)
}

#[tauri::command]
async fn llm_test_connection(app: AppHandle, state: State<'_, AppState>) -> Result<Value, String> {
    let docs = state.uncertain_docs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&docs, "llm_test_connection").map_err(host_error)?;
        let cfg = llm::load_llm_config(&resolve_config_dir(&app));
        let reply = llm::call_vision_llm(
            Some(&op), &cfg,
            "Respond strictly with JSON: {\"ok\": true, \"model\": \"ready\"}",
            "Ping from NeuralChroma Vision-LLM Studio",
            &[],
        )?;
        Ok(json!({
            "ok": true,
            "provider": cfg.provider,
            "model": cfg.effective_model(),
            "reply": reply.chars().take(180).collect::<String>()
        }))
    })
    .await
    .map_err(|e| format!("LLM connection test failed: {e}"))?
}

#[tauri::command]
async fn llm_art_director_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    worker_session: String,
    prompt: String,
    include_image: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "llm_art_director_plan").map_err(host_error)?;
        let result = llm_art_director_plan_sync(&op, app, state, document, incarnation, worker_session, prompt, include_image);
        op.check_active()?;
        result
    })
    .await
    .map_err(|e| format!("LLM Art Director task failed: {e}"))?
}

fn llm_art_director_plan_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    worker_session: String,
    prompt: String,
    include_image: Option<bool>,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(&app);
    let cfg = llm::load_llm_config(&cfg_dir);
    let work_dir = cfg_dir.join("agent-work");
    let snap = fetch_bound_snapshot(&state.worker, &worker_session, &document, incarnation)?;
    let graph = agent_server::compact_scene_graph(&snap);

    let mut img_holder: Vec<String> = Vec::new();
    if include_image.unwrap_or(true) {
        let layers = snap.get("layers").and_then(Value::as_array).cloned().unwrap_or_default();
        let (w, h, rgba) = capture_document_rgba_bound(
            &state.worker, &work_dir, &document, incarnation, Some(&worker_session), Some(snapshot_revision(&snap)?),
        )?;
        let (_ow, _oh, png, _legend) =
            agent_server::render_annotated_som_png(&|| op.check_active(), w, h, &rgba, &layers, 1024, true)?;
        img_holder.push(agent_server::encode_base64_str(&png));
    }
    let img_refs: Vec<&str> = img_holder.iter().map(String::as_str).collect();
    let user_msg = format!(
        "User request: {prompt}\n\nActive NeuralChroma Scene Graph:\n{}",
        serde_json::to_string_pretty(&graph).unwrap_or_default()
    );
    let raw = llm::call_vision_llm(Some(op), &cfg, llm::ART_DIRECTOR_SYSTEM_PROMPT, &user_msg, &img_refs)?;
    let parsed = llm::extract_json_value(&raw)?;
    Ok(json!({
        "provider": cfg.provider,
        "model": cfg.effective_model(),
        "plan": parsed,
    }))
}

#[tauri::command]
async fn llm_execute_and_verify(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    worker_session: String,
    goal: String,
    steps: Vec<Value>,
    run_verify: bool,
    see_canvas: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "llm_execute_and_verify").map_err(host_error)?;
        let result = llm_execute_and_verify_sync(&op, app, state, document, incarnation, worker_session, goal, steps, run_verify, see_canvas);
        op.check_active()?;
        result
    })
    .await
    .map_err(|e| format!("LLM execute/verify task failed: {e}"))?
}

fn llm_execute_and_verify_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    worker_session: String,
    goal: String,
    steps: Vec<Value>,
    run_verify: bool,
    see_canvas: Option<bool>,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(&app);
    let work_dir = cfg_dir.join("agent-work");
    let before = see_canvas.unwrap_or(run_verify)
        .then(|| capture_document_rgba_bound(&state.worker, &work_dir, &document, incarnation, Some(&worker_session), None))
        .transpose()?;
    let exec = execute_agent_steps_impl(
        &app,
        &state.worker,
        &state.agent,
        &work_dir,
        &document,
        incarnation,
        &steps,
        "vision-llm",
        &worker_session,
    )?;

    let mut verify_out = Value::Null;
    let mut diff_preview_b64: Option<String> = None;
    let mut changed_pct = 0.0f64;

    if let Some((bw, bh, before_rgba)) = before {
        let (aw, ah, after_rgba) = capture_document_rgba_bound(
            &state.worker, &work_dir, &document, incarnation, Some(&worker_session), None,
        )?;
        if (bw, bh) == (aw, ah) {
            let (pct, delta, bbox, diff_png) = agent_server::compute_visual_diff(&|| op.check_active(), bw, bh, &before_rgba, &after_rgba)?;
            changed_pct = (pct * 100.0).round() / 100.0;
            let b64 = agent_server::encode_base64_str(&diff_png);
            diff_preview_b64 = Some(b64.clone());
            if run_verify {
                let cfg = llm::load_llm_config(&cfg_dir);
                let msg = format!(
                    "Goal: {goal}\nChanged pixels: {changed_pct}% (mean delta {delta:.2}, bbox {bbox:?})\nExecuted steps: {}",
                    serde_json::to_string(&steps).unwrap_or_default()
                );
                if let Ok(raw) = llm::call_vision_llm(Some(op), &cfg, llm::VISUAL_VERIFY_SYSTEM_PROMPT, &msg, &[b64.as_str()]) {
                    if let Ok(parsed) = llm::extract_json_value(&raw) {
                        verify_out = parsed;
                    }
                }
            }
        }
    }

    Ok(json!({
        "execution": exec,
        "changedPercent": changed_pct,
        "diffPreviewBase64": diff_preview_b64,
        "verification": verify_out,
    }))
}

#[tauri::command]
async fn llm_semantic_select(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    worker_session: String,
    layer_id: String,
    description: String,
    feather: Option<f32>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "llm_semantic_select").map_err(host_error)?;
        let result = llm_semantic_select_sync(&op, app, state, document, incarnation, worker_session, layer_id, description, feather);
        op.check_active()?;
        result
    })
    .await
    .map_err(|e| format!("LLM semantic select task failed: {e}"))?
}

fn llm_semantic_select_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    worker_session: String,
    layer_id: String,
    description: String,
    feather: Option<f32>,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(&app);
    let cfg = llm::load_llm_config(&cfg_dir);
    let work_dir = cfg_dir.join("agent-work");
    let snap = fetch_bound_snapshot(&state.worker, &worker_session, &document, incarnation)?;
    let session = worker_session.as_str();
    let base_revision = snapshot_revision(&snap)?;
    let (w, h, rgba) = capture_document_rgba_bound(
        &state.worker,
        &work_dir,
        &document,
        incarnation,
        Some(session),
        Some(base_revision),
    )?;
    let (_ow, _oh, png, _) = agent_server::render_annotated_som_png(&|| op.check_active(), w, h, &rgba, &[], 1024, false)?;
    let b64 = agent_server::encode_base64_str(&png);

    let msg = format!("Find the exact object: \"{description}\"");
    let raw = llm::call_vision_llm(Some(op), &cfg, llm::SEMANTIC_GROUNDING_SYSTEM_PROMPT, &msg, &[b64.as_str()])?;
    let grounded = llm::extract_json_value(&raw)?;
    if grounded.get("found").and_then(Value::as_bool) != Some(true) {
        return Err(format!("Vision-LLM could not locate \"{description}\" in the image."));
    }
    let arr =
        grounded.get("box").and_then(Value::as_array).ok_or("Vision-LLM response missing [x,y,w,h] box")?;
    if arr.len() != 4 {
        return Err("Vision-LLM returned invalid bounding box".into());
    }
    let box_norm = [
        arr[0].as_f64().unwrap_or(0.0) as f32,
        arr[1].as_f64().unwrap_or(0.0) as f32,
        arr[2].as_f64().unwrap_or(1.0) as f32,
        arr[3].as_f64().unwrap_or(1.0) as f32,
    ];
    let env = run_semantic_mask_impl(
        &state.worker,
        &work_dir,
        &document,
        incarnation,
        session,
        Some(base_revision),
        &layer_id,
        box_norm,
        feather.unwrap_or(2.0),
    )?;
    let env = require_vision_commit(env, session, &document, incarnation,
        |event| emit_agent_event(&app, "vision-llm", event))?;
    if let Some(snapshot) = env.pointer("/data/snapshot") {
        emit_agent_event(&app, "vision-llm", AgentDocumentEvent::Updated {
            snapshot, dirty: env.pointer("/data/dirtyRegions").and_then(Value::as_array).map(Vec::as_slice), count: 1,
            restored_at: restoration_stamp(&env),
        });
    }
    state.agent.record_provenance(agent_server::ProvenanceEntry {
        worker_session: session.to_owned(), incarnation,
        timestamp_ms: now_millis(),
        document_id: document,
        actor: "vision-llm".into(),
        action: "semantic-object-mask".into(),
        detail: format!(
            "\"{description}\" -> box [{:.2},{:.2},{:.2},{:.2}]",
            box_norm[0], box_norm[1], box_norm[2], box_norm[3]
        ),
        layer_id: Some(layer_id),
    });
    Ok(json!({
        "grounded": grounded,
        "box": box_norm,
        "envelope": env,
    }))
}

#[tauri::command]
async fn llm_auto_name_layers(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    worker_session: String,
    rename_all: Option<bool>,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "llm_auto_name_layers").map_err(host_error)?;
        let result = llm_auto_name_layers_sync(&op, app, state, document, incarnation, worker_session, rename_all);
        op.check_active()?;
        result
    })
    .await
    .map_err(|e| format!("LLM auto-name layers task failed: {e}"))?
}

fn llm_auto_name_layers_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    worker_session: String,
    rename_all: Option<bool>,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(&app);
    let cfg = llm::load_llm_config(&cfg_dir);
    let work_dir = cfg_dir.join("agent-work");
    let snap = fetch_bound_snapshot(&state.worker, &worker_session, &document, incarnation)?;
    let session = worker_session.as_str();
    let base_revision = snapshot_revision(&snap)?;
    let (w, h, rgba) = capture_document_rgba_bound(
        &state.worker,
        &work_dir,
        &document,
        incarnation,
        Some(session),
        Some(base_revision),
    )?;
    let layers = snap.get("layers").and_then(Value::as_array).cloned().unwrap_or_default();
    let (_ow, _oh, png, legend) = agent_server::render_annotated_som_png(&|| op.check_active(), w, h, &rgba, &layers, 1024, true)?;
    let b64 = agent_server::encode_base64_str(&png);

    let msg = format!(
        "Rename all layers: {}\nLayer legend:\n{}",
        rename_all.unwrap_or(false),
        serde_json::to_string_pretty(&legend).unwrap_or_default()
    );
    let raw = llm::call_vision_llm(Some(op), &cfg, llm::AUTO_NAME_LAYERS_SYSTEM_PROMPT, &msg, &[b64.as_str()])?;
    let parsed = llm::extract_json_value(&raw)?;
    let renames = parsed.get("renames").and_then(Value::as_array).cloned().unwrap_or_default();

    let steps: Vec<Value> = renames
        .iter()
        .filter_map(|r: &Value| {
            let lid = r.get("layerId").and_then(Value::as_str)?;
            let nm = r.get("name").and_then(Value::as_str)?;
            Some(json!({
                "command": "layer.rename",
                "arguments": { "layerId": lid, "name": nm },
                "label": format!("Rename layer -> {nm}")
            }))
        })
        .collect();

    for step in &steps {
        validate_agent_step(step, "vision-llm", None, true)?;
    }
    let initial = ProtectedBatch::begin_bound(
        &state.worker,
        Some(session),
        &document,
        incarnation,
        Some(base_revision),
    )?;
    let exec = execute_agent_steps_in_batch(
        &state.worker,
        &state.agent,
        &work_dir,
        &document,
        incarnation,
        &steps,
        "vision-llm",
        true,
        Some(initial),
        None,
        None,
        None,
        |event| emit_agent_event(&app, "vision-llm", event),
    )?;

    Ok(json!({
        "renames": renames,
        "execution": exec,
    }))
}

#[tauri::command]
async fn llm_reverse_engineer_look(
    app: AppHandle,
    state: State<'_, AppState>,
    document: String,
    incarnation: u64,
    worker_session: String,
    layer_id: String,
    reference_path: String,
) -> Result<Value, String> {
    let state = state.async_handles();
    tauri::async_runtime::spawn_blocking(move || {
        let op = worker::Operation::begin(&state.uncertain_docs, "llm_reverse_engineer_look").map_err(host_error)?;
        let result = llm_reverse_engineer_look_sync(&op, app, state, document, incarnation, worker_session, layer_id, reference_path);
        op.check_active()?;
        result
    })
    .await
    .map_err(|e| format!("LLM look transfer task failed: {e}"))?
}

fn llm_reverse_engineer_look_sync(
    op: &worker::Operation,
    app: AppHandle,
    state: AsyncHandles,
    document: String,
    incarnation: u64,
    worker_session: String,
    layer_id: String,
    reference_path: String,
) -> Result<Value, String> {
    let cfg_dir = resolve_config_dir(&app);
    let cfg = llm::load_llm_config(&cfg_dir);
    let work_dir = cfg_dir.join("agent-work");

    let (cw, ch, cur_rgba) = capture_document_rgba_bound(
        &state.worker, &work_dir, &document, incarnation, Some(&worker_session), None,
    )?;
    let (_ow, _oh, cur_png, _) = agent_server::render_annotated_som_png(&|| op.check_active(), cw, ch, &cur_rgba, &[], 768, false)?;
    let cur_b64 = agent_server::encode_base64_str(&cur_png);

    let (rw, rh, ref_rgba) = formats::decode_image_checked(Path::new(&reference_path), &|| op.check_active())?;
    let (_row, _roh, ref_png, _) = agent_server::render_annotated_som_png(&|| op.check_active(), rw, rh, &ref_rgba, &[], 768, false)?;
    let ref_b64 = agent_server::encode_base64_str(&ref_png);

    let msg = format!(
        "Target active layerId: \"{layer_id}\". Analyze Image 1 (current) vs Image 2 (reference look) and output non-destructive NeuralChroma steps to recreate the reference look on layer \"{layer_id}\"."
    );
    let raw = llm::call_vision_llm(
        Some(op), &cfg,
        llm::REFERENCE_LOOK_SYSTEM_PROMPT,
        &msg,
        &[cur_b64.as_str(), ref_b64.as_str()],
    )?;
    let parsed = llm::extract_json_value(&raw)?;
    Ok(json!({
        "provider": cfg.provider,
        "model": cfg.effective_model(),
        "look": parsed,
    }))
}

pub fn run_mcp_stdio_bridge() {
    agent_server::run_stdio_mcp_bridge();
}

#[tauri::command]
fn refresh_shortcut_menu(
    app: tauri::AppHandle,
    overrides: std::collections::HashMap<String, String>,
) -> Result<(), String> {
    if overrides
        .values()
        .any(|v| v.len() > 12 || v.contains(char::is_control))
    {
        return Err("Invalid shortcut label".into());
    }
    let menu = build_studio_menu(&app, &overrides).map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

// Reserve a fresh directory atomically. A repeated export cannot silently replace
// files in an existing batch, even when two windows choose the same parent.
#[tauri::command]
async fn create_layer_export_folder(parent: String) -> Result<String, String> {
    let parent = std::path::Path::new(&parent);
    if !parent.is_absolute() || !parent.is_dir() {
        return Err("Choose an existing output folder.".into());
    }
    for index in 1..=10000 {
        let folder = parent.join(if index == 1 {
            "Layers".into()
        } else {
            format!("Layers {index}")
        });
        match std::fs::create_dir(&folder) {
            Ok(()) => return Ok(folder.to_string_lossy().into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Choose another output folder.".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    neural_hub::check_connection_argument();
    let cli_paths: Vec<String> = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-'))
        .map(|arg| {
            if arg.starts_with("file://") {
                percent_decode_file_url(&arg).unwrap_or(arg)
            } else {
                arg
            }
        })
        .filter(|p| Path::new(p).is_file())
        .collect();

    let worker = WorkerHost::new();
    let uncertain_docs = worker.uncertain_docs.clone();
    let context = tauri::generate_context!();
    #[cfg(feature = "workday")]
    assert_eq!(context.config().identifier, "org.neuralchroma.studio.workday",
        "Refusing to launch Workday with a shared desktop identifier");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Ok(res_dir) = app.path().resource_dir() {
                worker::set_resource_dir(res_dir);
            }
            if let Ok(menu) = build_studio_menu(app.handle(), &Default::default()) {
                let _ = app.set_menu(menu);
            }
            let state: State<'_, AppState> = app.state();
            let config_dir = resolve_config_dir(app.handle());
            state.agent.set_config_dir(config_dir.clone());
            if let Ok(lock) = recovery::AppInstanceLock::try_acquire(&config_dir) {
                if let Ok(mut guard) = state._instance_lock.lock() {
                    *guard = lock;
                }
            }
            if !recovery::is_secondary_instance() {
                let sweep_dir = config_dir.clone();
                std::thread::spawn(move || {
                    worker::sweep_stale_temp_dirs(&sweep_dir);
                });
            }
            #[cfg(target_os = "macos")]
            macos_terminate_guard::install(app.handle().clone());
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == "app.quit" {
                if let Some(state) = app.try_state::<AppState>() {
                    if state.exit_veto() {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.unminimize();
                            let _ = win.set_focus();
                        }
                        state.request_close(&app);
                        return;
                    }
                }
                app.exit(0);
                return;
            }
            let _ = app.emit("menu-action", id);
        })
        .on_window_event(|window, event| {
            // D1 fix: intercept window close when unsaved documents exist and ask UI to prompt user!
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(state) = window.app_handle().try_state::<AppState>() {
                    if state.exit_veto() {
                        api.prevent_close();
                        state.request_close(window.app_handle());
                    }
                }
            }
        })
        .manage(updates::Updater::default())
        .manage(ClipboardFiles::default())
        .manage(AppState {
            uncertain_docs,
            worker: Arc::new(Mutex::new(worker)),
            assist: AssistJobManager::new(),
            mcp: McpManager::new(),
            mcp_oauth: McpOAuthManager::new(),
            batch: BatchCoordinator::new(),
            safe_mode: Mutex::new(None),
            agent: Arc::new(agent_server::AgentServerManager::new()),
            startup_open_paths: Mutex::new(cli_paths),
            dirty_docs_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            _instance_lock: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            guide_commands::guide_query,
            guide_commands::hub_help,
            create_layer_export_folder,
            refresh_shortcut_menu,
            worker_active_request,
            cancel_worker_request,
            set_dirty_docs_count,
            confirm_app_exit,
            settle_discarded_document,
            check_for_updates,
            updates::prepare_update,
            updates::cancel_update,
            get_safe_mode_status,
            mark_startup_healthy,
            reset_safe_mode,
            get_startup_open_paths,
            ai_batch_folder_run,
            local_generative_expand,
            export_animated_gif,
            photo_merge_files,
            tether_poll_folder,
            plugins_list,
            plugins_save,
            plugins_import_file,
            plugin_pack::review_plugin_pack,
            plugin_pack::install_plugin_pack,
            plugin_pack::export_plugin_pack,
            plugins_export_file,
            plugins_delete,
            plugins_run_pipeline,
            run_interactive_action_pipeline,
            get_workspace_prefs,
            save_workspace_prefs,
            recipes_list,
            recipes_upsert,
            recipes_delete,
            recipes_portable_json,
            assist_get_config,
            assist_save_config,
            assist_test_connection,
            assist_start_repair,
            assist_list_jobs,
            assist_cancel_job,
            assist_discard_job,
            assist_read_image,
            neural_hub::hub_connections,
            hub_palette,
            hub_inventory,
            mcp_list_servers,
            mcp_upsert_server,
            mcp_delete_server,
            mcp_import_json,
            mcp_connect_server,
            mcp_run_tool,
            mcp_query_tool,
            mcp_cancel_job,
            mcp_fit_candidate,
            mcp_fit_candidate_info,
            mcp_list_jobs,
            mcp_discard_job,
            mcp_read_asset,
            mcp_start_oauth,
            mcp_oauth_status,
            mcp_cancel_oauth,
            mcp_sign_out_oauth,
            mcp_scan_local_apps,
            mcp_import_local_apps,
            mcp_quick_add,
            open_external_url,
            import_external_image,
            stage_smart_source,
            cleanup_external_import_files,
            export_external_format,
            prepare_print_png,
            get_platform_capabilities,
            local_vision_action,
            local_depth_map_bytes,
            local_vision_resolve_conflict,
            local_content_aware_fill,
            local_retarget::local_retarget,
            local_ocr_derasterize_text,
            local_explode_to_layers,
            portrait_landmarks,
            local_portrait_retouch,
            local_match_color,
            local_refine_mask,
            layer_export_png_bytes,
            layer_export_studio_buffer,
            layer_commit_rgba_bytes,
            import_abr_brushes,
            import_adobe_swatches,
            export_adobe_swatches,
            import_xmp_presets,
            export_xmp_preset,
            import_adobe_gradients,
            import_adobe_patterns,
            import_adobe_styles,
            import_adobe_actions,
            capture_macos_layered_windows,
            movie::movie_probe,
            movie::movie_render,
            movie::movie_cancel,
            delivery::web_regions,
            press::process_psd,
            delivery::photoshop_handoff,
            export_artboards_batch,
            #[cfg(target_os = "macos")]
            macos_clipboard::clipboard_text_action,
            clipboard_temp_png_path,
            clipboard_release_png,
            clipboard_write_png,
            clipboard_read_png,
            clipboard_image_size,
            automation_plan_batch,
            automation_run_batch,
            automation_cancel_batch,
            recovery_list,
            recovery_discard,
            recovery_checkpoint,
            project::project_versions,
            project::project_capture,
            project::project_assets,
            worker_status,
            worker_restart,
            get_default_fixtures,
            get_diagnostics_report,
            doc_command,
            object_labels,
            projection_tile,
            layer_thumbnail,
            agent_server_start,
            agent_server_stop,
            agent_server_rotate_token,
            agent_install_mcp_client,
            agent_server_status,
            agent_set_active_doc,
            agent_list_skills,
            agent_save_skill,
            agent_delete_skill,
            agent_run_skill,
            agent_list_provenance,
            agent_record_provenance,
            agent_export_provenance,
            agent_semantic_mask,
            agent_render_annotated_preview,
            llm_get_config,
            llm_save_config,
            llm_test_connection,
            llm_art_director_plan,
            llm_execute_and_verify,
            llm_semantic_select,
            llm_auto_name_layers,
            llm_reverse_engineer_look
        ])
        .build(context)
        .expect("error while building NeuralChroma Tauri application");

    app.run(|app_handle, event| {
        // ExitRequested may still be vetoed by the document guards below.
        if let tauri::RunEvent::Exit = &event {
            movie_process::cancel(None);
            updates::install_on_exit(app_handle);
        }
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            // D1 fix: intercept Cmd+Q / app quit when dirty tabs exist!
            if let Some(state) = app_handle.try_state::<AppState>() {
                if state.exit_veto() {
                    api.prevent_exit();
                    state.request_close(app_handle);
                }
            }
        }
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let tauri::RunEvent::Opened { urls } = event {
            let paths: Vec<String> = urls
                .iter()
                .filter_map(|u| percent_decode_file_url(u.as_str()))
                .filter(|p| Path::new(p).is_file())
                .collect();
            if !paths.is_empty() {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    if let Ok(mut guard) = state.startup_open_paths.lock() {
                        guard.extend(paths.clone());
                    }
                }
                let _ = app_handle.emit("open-file-paths", paths);
            }
        }
    });
}

#[cfg(test)]
mod m3_recovery_rehearsal;

#[cfg(test)]
mod unit_tests;

#[cfg(test)]
mod real_worker_tests;

mod guide_commands;
mod neural_hub;

#[tauri::command]
async fn hub_palette(window: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    neural_hub::check(&window)?;
    if cfg!(feature = "workday") { return Err("A managed Hub profile is required.".into()); }
    let delivery = neural_hub::compose("paletteRoles.v1,image.png.v1", false).await?;
    let output = &delivery["output"];
    if output["kind"] == "image.png.v1" {
        let path = delivery["path"].as_str().ok_or("Missing Hub image")?;
        if std::path::Path::new(path).extension().and_then(|s|s.to_str()) != Some("png") {
            return Err("Unsupported Hub image.".into());
        }
        return Ok(serde_json::json!({"kind":"image.png.v1","path":path,
            "width":output["width"],"height":output["height"]}));
    }
    if output["kind"] != "paletteRoles.v1" { return Err("This result is not a palette.".into()) }
    Ok(serde_json::json!({"kind":"paletteRoles.v1","roles":output["roles"]}))
}

#[tauri::command]
async fn hub_inventory(window: tauri::WebviewWindow, app: AppHandle) -> Result<serde_json::Value, String> {
    neural_hub::check(&window)?;
    if cfg!(feature = "workday") || app.path().app_config_dir().is_err() {
        return Err("This profile is not eligible for migration.".into());
    }
    let file = resolve_config_dir(&app).join("mcp_servers.json");
    #[cfg(not(neural_hub))]
    { let _ = file; Err("A Neural Hub enabled build is required.".into()) }
    #[cfg(neural_hub)]
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Read;
        match file.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(serde_json::json!({"state":"missing"})),
            Ok(m) if m.is_file() && m.len() <= 8 << 20 => (),
            _ => return Err("Check the connection file and its permissions.".to_string()),
        }
        let mut bytes = Vec::new();
        std::fs::File::open(file).and_then(|f| f.take((8 << 20) + 1).read_to_end(&mut bytes))
            .map_err(|_| "Unable to read the connection file.".to_string())?;
        let summary = neural_hub::inventory(&bytes);
        bytes.fill(0);
        summary
    }).await.map_err(|_| "Inventory is unavailable.".to_string())?
}
