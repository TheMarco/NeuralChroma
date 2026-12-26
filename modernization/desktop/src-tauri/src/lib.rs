#![recursion_limit = "256"]

mod adobe_assets;
mod agent_server;
mod assist;
mod automation;
mod command_schemas;
mod commands;
mod formats;
mod psd_edit;
mod psd_paths;
mod delivery;
mod press;
mod plugin_pack;
mod movie;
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
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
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
    if cfg!(feature = "workday") {
        return Err("Workday is updated manually and does not check public releases.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let current = env!("CARGO_PKG_VERSION").to_string();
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
        let aw = ab.width.max(1) as usize;
        let ah = ab.height.max(1) as usize;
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
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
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
            let bytes = formats::encode_rgba_png_checked(&|| operation.check_active(), ab.width.max(1), ab.height.max(1), &crop)?;
            output.write_all(&bytes).map_err(|e| format!("write artboard failed: {e}"))?;
        } else {
            let img_buf = image::RgbaImage::from_raw(ab.width.max(1), ab.height.max(1), crop)
                .ok_or_else(|| "Invalid artboard crop buffer".to_string())?;
            let dyn_img = if ext == "jpg" {
                image::DynamicImage::ImageRgba8(img_buf).into_rgb8().into()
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
                            | "pdf" | "gif" | "heic" | "avif" | "xcf"))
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

#[allow(clippy::too_many_arguments)]
fn handle_neuralchroma_mcp_rpc(
    emit_event: &dyn Fn(AgentDocumentEvent<'_>),
    worker: &Arc<Mutex<WorkerHost>>,
    agent: &Arc<agent_server::AgentServerManager>,
    config_dir: &Path,
    method: &str,
    path: &str,
    body: &str,
    mcp_session: Option<&str>,
) -> (u16, String, String) {
    if method == "GET" && path == "/health" {
        return (
            200,
            "application/json".into(),
            json!({
                "ok": true,
                "server": "neuralchroma-mcp",
                "version": "1.5.3",
                "skillCount": agent.list_skills().len()
            })
            .to_string(),
        );
    }
    if method != "POST" {
        return (
            404,
            "application/json".into(),
            json!({ "error": "Use POST /mcp for Streamable HTTP MCP or GET /health" }).to_string(),
        );
    }

    if let Ok(mut c) = agent.request_count.lock() {
        *c += 1;
    }

    let req: Value = match serde_json::from_str(body) {
        Ok(v) => v,
        Err(e) => {
            return (
                400,
                "application/json".into(),
                json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": format!("Parse error: {e}") } }).to_string(),
            );
        }
    };
    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let rpc_method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
    let work_dir = config_dir.join("agent-work");

    let resolve_tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
    // Only pure queries may fall back to the active tab without an MCP session.
    // Both visual_diff aliases execute arbitrary steps, as do dynamic skills.
    let resolve_is_mutating = rpc_method == "tools/call"
        && !matches!(
            resolve_tool_name,
            "neuralchroma_scene_graph" | "aimp_scene_graph"
                | "neuralchroma_render_annotated" | "aimp_render_annotated"
                | "neuralchroma_export_preview"
                | "neuralchroma_sample_and_histogram"
                | "neuralchroma_list_commands" | "aimp_list_commands"
                | "neuralchroma_describe_command"
                | "neuralchroma_list_documents"
                | "neuralchroma_documents_list"
                | "neuralchroma_provenance_report"
                | "aimp_provenance_report"
                | "neuralchroma_list_fonts"
        );
    let resolve_doc = || {
        resolve_mcp_document(
            worker,
            agent,
            mcp_session,
            &params["arguments"],
            resolve_is_mutating,
        )
    };
    let session_request = |command: &str, args: Value| -> Result<(String, Value), String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let (session, env) = host.request_in_live_session(command, args).map_err(host_error)?;
        agent.observe_worker(mcp_session, &session, false)?;
        if env["ok"] != true { return Err(worker_step_error(&env)) }
        Ok((session, env))
    };
    let discover_documents = || -> Result<_, String> {
        let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
        let (session, docs) = worker_documents_in_session(&mut host)?;
        let bound = agent.observe_worker(mcp_session, &session, true)?;
        Ok((session, docs, bound))
    };
    let provenance = || {
        match resolve_doc() {
            Ok(binding) => Ok(agent.list_provenance(&binding.worker_session,
                Some((&binding.document, binding.incarnation)))),
            Err(msg) if msg.starts_with("No open document") => {
                let host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                let session = host.session_id().ok_or(agent_server::STALE_SESSION)?;
                agent.observe_worker(mcp_session, session, false)?;
                Ok(agent.list_provenance(session, None))
            }
            Err(msg) => Err(msg),
        }
    };
    let mcp_error = |message: String| {
        if message.contains("STALE_SESSION:") { agent_server::STALE_SESSION.to_owned() } else { message }
    };
    let execute_steps = |binding: &AgentSessionBinding, steps: &[Value], atomic: bool| {
        execute_agent_steps_core(worker, agent, &work_dir, &binding.document, binding.incarnation,
            steps, "external-agent", atomic, None, Some(&binding.worker_session), mcp_session, emit_event)
    };
    let direct_request = |binding: &AgentSessionBinding, command: &str, args: Value| {
        let env = {
            let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
            binding.request(&mut host, command, args)?
        };
        check_mcp_response(worker, binding, &env, emit_event)?;
        Ok::<_, String>(env)
    };
    let emit_edit = |snapshot: &Value, env: &Value| {
        let data = &env["data"];
        let dirty = data["dirtyRegions"].as_array()
            .filter(|_| data["snapshot"]["revision"] == snapshot["revision"]).map(Vec::as_slice);
        emit_event(AgentDocumentEvent::Updated {
            snapshot, dirty, count: 1, restored_at: restoration_stamp(env),
        });
    };

    let result_json = match rpc_method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2025-03-26",
                "serverInfo": { "name": "neuralchroma-local-mcp", "version": "1.5.3" },
                "instructions": agent_server::mcp_server_instructions(),
                "capabilities": {
                    "tools": { "listChanged": true },
                    "resources": {},
                    "prompts": {}
                }
            }
        }),
        "notifications/initialized" | "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
        "resources/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "resources": agent_server::build_mcp_resources_list() }
        }),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).unwrap_or("");
            let read_res: Result<Value, String> = match uri {
                "neuralchroma://canvas/scene-graph.json" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let graph = agent_server::compact_scene_graph(&snap);
                    Ok(json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "application/json",
                            "text": serde_json::to_string_pretty(&graph).unwrap_or_default()
                        }]
                    }))
                }),
                "neuralchroma://canvas/preview.png" => resolve_doc().and_then(|binding| {
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let (_ow, _oh, png, _legend) =
                        agent_server::render_annotated_som_png(&|| Ok(()), w, h, &rgba, &[], 1024, false)?;
                    Ok(json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "image/png",
                            "blob": agent_server::encode_base64_str(&png)
                        }]
                    }))
                }),
                "neuralchroma://reference/commands.json" => Ok(json!({
                    "contents": [{
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": serde_json::to_string_pretty(&agent_server::describe_protocol_commands(None)).unwrap_or_default()
                    }]
                })),
                "neuralchroma://provenance.json" => provenance().map(|log| {
                    json!({
                        "contents": [{
                            "uri": uri,
                            "mimeType": "application/json",
                            "text": serde_json::to_string_pretty(&log).unwrap_or_default()
                        }]
                    })
                }),
                _ => Err(format!("Unknown MCP resource URI '{uri}'")),
            };
            match read_res {
                Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                Err(msg) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32002, "message": mcp_error(msg) } }),
            }
        }
        "prompts/list" => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "prompts": agent_server::build_mcp_prompts_list() }
        }),
        "prompts/get" => {
            let pname = params.get("name").and_then(Value::as_str).unwrap_or("");
            let pargs = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match agent_server::get_mcp_prompt(pname, &pargs) {
                Ok(res) => json!({ "jsonrpc": "2.0", "id": id, "result": res }),
                Err(msg) => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": msg } }),
            }
        }
        "tools/list" => {
            let skills = agent.list_skills();
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": { "tools": agent_server::build_mcp_tools_list(&skills) }
            })
        }
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

            let resolve_layer_for_tool = |snap: &Value, args: &Value| -> Result<String, String> {
                let target = args
                    .get("layer")
                    .or_else(|| args.get("layerId"))
                    .and_then(Value::as_str);
                let active_lid = agent.active_layer(snap);
                agent_server::resolve_target_layer_id(snap, target, active_lid.as_deref())
            };

            let tool_res: Result<Vec<Value>, String> = match tool_name {
                // --- 11 New High-Level Typed Semantic Tools (Agent DX 2.0) ---
                "neuralchroma_create_document" => (|| -> Result<Vec<Value>, String> {
                    let width = args.get("width").and_then(Value::as_i64).ok_or("Missing integer 'width'")?;
                    let height = args.get("height").and_then(Value::as_i64).ok_or("Missing integer 'height'")?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Untitled.xcf");
                    let background = args.get("background").and_then(Value::as_str).unwrap_or("transparent");
                    let precision = args.get("precision").and_then(Value::as_str).unwrap_or("u8-non-linear");
                    let create_args = json!({
                        "name": name,
                        "width": width,
                        "height": height,
                        "background": background,
                        "precision": precision
                    });
                    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                    let (worker_session, env) = host.request_in_live_session("document.create", create_args)
                        .map_err(host_error)?;
                    if env["ok"] != true { return Err(worker_step_error(&env)) }
                    let snap = env["data"]["snapshot"].clone();
                    let doc_id = snap["document"].as_str().filter(|id| !id.is_empty())
                        .ok_or("Missing document ID")?.to_owned();
                    let inc = snap["incarnation"].as_u64().ok_or("Missing document incarnation")?;
                    let binding = AgentSessionBinding { worker_session, document: doc_id.clone(), incarnation: inc };
                    agent.observe_and_bind_document(mcp_session, &binding);
                    let top_lid = snap.pointer("/layers/0/id").and_then(Value::as_str).map(String::from);
                    agent.set_active_doc(&binding.worker_session, Some(doc_id.clone()), Some(inc), top_lid);
                    drop(host);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: doc_id.clone(),
                        actor: "external-agent".into(),
                        action: "document.create".into(),
                        detail: format!("Created {width}x{height} '{name}'"),
                        layer_id: None,
                    });
                    emit_event(AgentDocumentEvent::Opened { snapshot: &snap });
                    let graph = agent_server::compact_scene_graph(&snap);
                    let base = vec![json!({
                        "type": "text",
                        "text": serde_json::to_string_pretty(&json!({ "ok": true, "sceneGraph": graph })).unwrap_or_default()
                    })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                })(),
                "neuralchroma_list_documents" | "neuralchroma_documents_list" => (|| -> Result<Vec<Value>, String> {
                    let (worker_session, docs, bound) = discover_documents()?;
                    let active_id = default_mcp_document(&worker_session, agent, &docs, bound).map(|(id, _)| id);
                    let enriched: Vec<Value> = docs
                        .into_iter()
                        .map(|mut d| {
                            let is_active = active_id
                                .as_deref()
                                .map(|aid| d.get("document").and_then(Value::as_str) == Some(aid))
                                .unwrap_or(false);
                            if let Some(obj) = d.as_object_mut() {
                                obj.insert("active".to_string(), json!(is_active));
                            }
                            d
                        })
                        .collect();
                    let out = json!({
                        "count": enriched.len(),
                        "activeDocument": active_id,
                        "documents": enriched
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })])
                })(),
                "neuralchroma_activate_document" | "neuralchroma_document_activate" => (|| -> Result<Vec<Value>, String> {
                    let query = document_query(args.get("document").or_else(|| args.get("name")))?;
                    let mut host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                    let (worker_session, docs) = worker_documents_in_session(&mut host)?;
                    agent.observe_first_time(mcp_session, &worker_session);
                    let (doc_id, inc) = match_document(&docs, query, true)?;
                    check_mcp_incarnation(&args, inc)?;
                    let snap = fetch_snapshot_locked(&mut host, Some(&worker_session), &doc_id, inc)?;
                    let binding = AgentSessionBinding { worker_session, document: doc_id.clone(), incarnation: inc };
                    agent.observe_and_bind_document(mcp_session, &binding);
                    let top_lid = snap.pointer("/layers/0/id").and_then(Value::as_str).map(String::from);
                    agent.set_active_doc(&binding.worker_session, Some(doc_id.clone()), Some(inc), top_lid);
                    drop(host);
                    emit_event(AgentDocumentEvent::Opened { snapshot: &snap });
                    let compact = json!({
                        "ok": true,
                        "document": doc_id,
                        "incarnation": inc,
                        "sceneGraph": agent_server::compact_scene_graph(&snap)
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })])
                })(),
                // Only the three discovery/rebind operations above can cross a
                // restart. Recheck on actual dispatch to close the race with restart.
                _ if mcp_session.is_some_and(|id| {
                    let host = worker.lock().unwrap_or_else(|e| e.into_inner());
                    agent.is_stale_session(id, host.session_id())
                }) => Err(agent_server::STALE_SESSION.into()),
                "neuralchroma_list_fonts" => (|| -> Result<Vec<Value>, String> {
                    let filter = args
                        .get("filter")
                        .and_then(Value::as_str)
                        .map(|s| s.trim().to_ascii_lowercase())
                        .unwrap_or_default();
                    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(120).clamp(1, 500) as usize;
                    let env = session_request("text.listFonts", json!({}))?.1;
                    let all_fonts: Vec<String> = env
                        .pointer("/data/fonts")
                        .and_then(Value::as_array)
                        .map(|arr| arr.iter().filter_map(Value::as_str).map(String::from).collect())
                        .unwrap_or_default();
                    let total = all_fonts.len();
                    let filtered: Vec<String> = all_fonts
                        .into_iter()
                        .filter(|f| filter.is_empty() || f.to_ascii_lowercase().contains(&filter))
                        .take(limit)
                        .collect();
                    let out = json!({
                        "totalFonts": total,
                        "returnedCount": filtered.len(),
                        "filter": filter,
                        "fonts": filtered
                    });
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })])
                })(),
                "neuralchroma_add_text" => resolve_doc().and_then(|binding| {
                    let content = args
                        .get("text")
                        .or_else(|| args.get("content"))
                        .and_then(Value::as_str)
                        .ok_or("Missing required string 'text'")?;
                    let mut cmd_args = json!({
                        "content": content,
                        "x": args.get("x").and_then(Value::as_i64).unwrap_or(64),
                        "y": args.get("y").and_then(Value::as_i64).unwrap_or(64),
                        "fontSize": args.get("fontSize").and_then(Value::as_f64).unwrap_or(64.0),
                        "colorHex": args.get("colorHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                        "justify": args.get("justify").and_then(Value::as_str).unwrap_or("left")
                    });
                    for key in [
                        "font", "name", "letterSpacing", "lineSpacing", "boxMode",
                        "boxWidth", "boxHeight", "anchorX", "anchorY", "rotation",
                        "position"
                    ] {
                        if let Some(v) = args.get(key) {
                            if !v.is_null() {
                                cmd_args[key] = v.clone();
                            }
                        }
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            cmd_args["parentId"] = pg.clone();
                        }
                    }
                    let mut steps = vec![json!({ "command": "text.create", "arguments": cmd_args, "label": format!("Add Text: {content}") })];
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Text Opacity", "arguments": { "layerId": "$lastLayer", "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Text Blend Mode: {mode}"), "arguments": { "layerId": "$lastLayer", "mode": mode } }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let layer_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": layer_id, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_shape" => resolve_doc().and_then(|binding| {
                    let kind = args.get("kind").and_then(Value::as_str).ok_or("Missing required 'kind' (rect|rounded-rect|ellipse|line|arrow|polygon|polyline|path)")?;
                    let mut cmd_args = serde_json::Map::new();
                    cmd_args.insert("kind".into(), json!(kind));
                    for key in [
                        "x", "y", "width", "height", "x1", "y1", "x2", "y2",
                        "points", "closed", "svgPath", "fillRule",
                        "rotation", "pivotX", "pivotY",
                        "fillHex", "fillOpacity", "fillEnabled", "fillGradient", "fillPattern",
                        "strokeHex", "strokeOpacity", "strokeEnabled", "strokeWidth",
                        "dashArray", "dashOffset", "lineCap", "lineJoin", "miterLimit",
                        "cornerRadius", "name", "position"
                    ] {
                        if let Some(v) = args.get(key) {
                            if !v.is_null() {
                                cmd_args.insert(key.into(), v.clone());
                            }
                        }
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            cmd_args.insert("parentId".into(), pg.clone());
                        }
                    }
                    let mut steps = vec![json!({ "command": "shape.create", "arguments": Value::Object(cmd_args), "label": format!("Add Shape ({kind})") })];
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Shape Opacity", "arguments": { "layerId": "$lastLayer", "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Shape Blend Mode: {mode}"), "arguments": { "layerId": "$lastLayer", "mode": mode } }));
                    }
                    if let Some(clip) = args.get("clipToBelow").and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Shape Clipping Mask", "arguments": { "layerId": "$lastLayer", "clipped": clip } }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let layer_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": layer_id, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_fill_gradient" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let create_layer = args.get("createLayer").and_then(Value::as_bool).unwrap_or(false);
                    let clip_to_below = args.get("clipToBelow").and_then(Value::as_bool).unwrap_or(false);
                    let target_comp = args.get("target").and_then(Value::as_str).unwrap_or("layer");
                    let canvas_w = snap.get("width").and_then(Value::as_f64).unwrap_or(1024.0);
                    let canvas_h = snap.get("height").and_then(Value::as_f64).unwrap_or(1024.0);

                    let mut steps: Vec<Value> = Vec::new();
                    let anchor_lid = if args.get("layer").is_some() || args.get("layerId").is_some() || !create_layer {
                        Some(resolve_layer_for_tool(&snap, &args)?)
                    } else {
                        None
                    };

                    let grad_layer_ref = if create_layer {
                        let lname = args.get("name").and_then(Value::as_str).unwrap_or("Gradient Fill");
                        let mut create_args = json!({
                            "kind": "layer",
                            "name": lname,
                            "fill": "transparent"
                        });
                        if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                            if !pg.is_null() {
                                create_args["parentId"] = pg.clone();
                                create_args["position"] = json!(0);
                            }
                        } else if clip_to_below {
                            if let Some(ref alid) = anchor_lid {
                                if let Some((parent, idx)) = find_layer_position(&snap, alid) {
                                    if let Some(p) = parent {
                                        create_args["parentId"] = json!(p);
                                    }
                                    create_args["position"] = json!(idx);
                                }
                            }
                        }
                        steps.push(json!({ "command": "layer.create", "saveAs": "$gradLayer", "label": format!("Create Gradient Layer: {lname}"), "arguments": create_args }));
                        "$gradLayer".to_string()
                    } else {
                        anchor_lid.clone().ok_or("Missing target 'layer'")?
                    };

                    let (bx, by, bw, bh) = anchor_lid
                        .as_deref()
                        .and_then(|lid| find_layer_bounds(&snap, lid))
                        .filter(|&(_, _, w, h)| w > 1.0 && h > 1.0)
                        .unwrap_or((0.0, 0.0, canvas_w, canvas_h));

                    let (sx, sy, ex, ey) = if let (Some(x1), Some(y1), Some(x2), Some(y2)) = (
                        args.get("startX").and_then(Value::as_f64),
                        args.get("startY").and_then(Value::as_f64),
                        args.get("endX").and_then(Value::as_f64),
                        args.get("endY").and_then(Value::as_f64),
                    ) {
                        (x1, y1, x2, y2)
                    } else {
                        let ang = args.get("angle").and_then(Value::as_f64).unwrap_or(180.0);
                        let rad = (ang - 90.0).to_radians();
                        let dx = rad.cos() * 0.5;
                        let dy = rad.sin() * 0.5;
                        (
                            bx + (0.5 - dx) * bw,
                            by + (0.5 - dy) * bh,
                            bx + (0.5 + dx) * bw,
                            by + (0.5 + dy) * bh,
                        )
                    };

                    let layer_op = args.get("opacity").and_then(Value::as_f64).unwrap_or(1.0).clamp(0.0, 1.0);
                    let mut gargs = json!({
                        "layerId": grad_layer_ref,
                        "startX": sx,
                        "startY": sy,
                        "endX": ex,
                        "endY": ey,
                        "shape": args.get("shape").and_then(Value::as_str).unwrap_or("linear"),
                        "mode": args.get("mode").and_then(Value::as_str).unwrap_or("fg-bg"),
                        "fgHex": args.get("fgHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                        "bgHex": args.get("bgHex").and_then(Value::as_str).unwrap_or("#000000"),
                        "target": target_comp,
                        "opacity": if create_layer { 1.0 } else { layer_op },
                        "reverse": args.get("reverse").and_then(Value::as_bool).unwrap_or(false)
                    });
                    if let Some(stops) = args.get("stops") {
                        if stops.is_array() {
                            gargs["stops"] = stops.clone();
                        }
                    }
                    steps.push(json!({ "command": "paint.gradient", "label": "Fill Gradient", "arguments": gargs }));

                    if create_layer && layer_op < 0.999 {
                        steps.push(json!({ "command": "opacity.commit", "label": "Gradient Opacity", "arguments": { "layerId": "$gradLayer", "opacity": layer_op } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Blend Mode: {mode}"), "arguments": { "layerId": grad_layer_ref, "mode": mode } }));
                    }
                    if create_layer && clip_to_below {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Clip Gradient to Below", "arguments": { "layerId": "$gradLayer", "clipped": true } }));
                    }

                    let out = execute_steps(&binding, &steps, true)?;
                    let out_lid = if create_layer {
                        out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null)
                    } else {
                        json!(grad_layer_ref)
                    };
                    let compact = json!({ "ok": true, "layerId": out_lid, "target": target_comp, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_apply_layer_style" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let src_styles = args.get("styles").and_then(Value::as_object).or_else(|| args.as_object());
                    let mut styles_obj = serde_json::Map::new();
                    if let Some(src) = src_styles {
                        if let Some(gla) = src.get("globalLightAngle").and_then(Value::as_f64) {
                            styles_obj.insert("globalLightAngle".into(), json!(gla));
                        }
                        for fx_key in [
                            "dropShadow", "innerShadow", "outerGlow", "innerGlow",
                            "bevel", "stroke", "colorOverlay", "gradientOverlay"
                        ] {
                            if let Some(fx_val) = src.get(fx_key).and_then(Value::as_object) {
                                let mut fx_clone = fx_val.clone();
                                if !fx_clone.contains_key("enabled") {
                                    fx_clone.insert("enabled".into(), json!(true));
                                }
                                styles_obj.insert(fx_key.into(), Value::Object(fx_clone));
                            }
                        }
                    }
                    let steps = vec![json!({
                        "command": "layer.applyStyle",
                        "label": "Apply Layer Styles",
                        "arguments": { "layerId": lid, "styles": Value::Object(styles_obj) }
                    })];
                    let out = execute_steps(&binding, &steps, true)?;
                    let fx_lid = out.pointer("/results/0/data/fxLayerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "layerId": lid, "fxLayerId": fx_lid, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_adjustment_layer" | "neuralchroma_add_adjustment" => resolve_doc().and_then(|binding| {
                    let kind = args.get("kind").and_then(Value::as_str).ok_or("Missing required adjustment 'kind'")?;
                    let clip_to_below = args.get("clipToBelow").and_then(Value::as_bool).unwrap_or(false);
                    let mut adj_args = json!({ "kind": kind, "clipToBelow": clip_to_below });
                    if let Some(name) = args.get("name").and_then(Value::as_str) {
                        adj_args["name"] = json!(name);
                    }
                    if let Some(after) = args.get("afterLayer").or_else(|| args.get("afterLayerId")).and_then(Value::as_str) {
                        adj_args["afterLayerId"] = json!(after);
                    } else if clip_to_below && args.get("parentGroup").is_none() && args.get("parentId").is_none() {
                        adj_args["afterLayerId"] = json!("active");
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            adj_args["parentId"] = pg.clone();
                        }
                    }
                    if let Some(pos) = args.get("position").and_then(Value::as_i64) {
                        adj_args["position"] = json!(pos);
                    }

                    let step1 = vec![json!({ "command": "layer.addAdjustment", "label": format!("Add Adjustment ({kind})"), "arguments": adj_args })];
                    let out1 = execute_steps(&binding, &step1, true)?;
                    let new_lid = out1.pointer("/results/0/data/layerId").and_then(Value::as_str).unwrap_or("").to_string();
                    let new_fid = out1.pointer("/results/0/data/filterId").and_then(Value::as_str).unwrap_or("").to_string();

                    let mut follow_steps: Vec<Value> = Vec::new();
                    if let Some(props) = args.get("properties").and_then(Value::as_object) {
                        if !props.is_empty() && !new_lid.is_empty() && !new_fid.is_empty() {
                            follow_steps.push(json!({
                                "command": "filter.revise",
                                "label": format!("Configure {kind} Adjustment"),
                                "arguments": { "layerId": new_lid, "filterId": new_fid, "properties": Value::Object(props.clone()) }
                            }));
                        }
                    }
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        if !new_lid.is_empty() {
                            follow_steps.push(json!({ "command": "opacity.commit", "label": "Adjustment Opacity", "arguments": { "layerId": new_lid, "opacity": op.clamp(0.0, 1.0) } }));
                        }
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        if !new_lid.is_empty() {
                            follow_steps.push(json!({ "command": "layer.setMode", "label": format!("Adjustment Blend Mode: {mode}"), "arguments": { "layerId": new_lid, "mode": mode } }));
                        }
                    }
                    let final_out = if !follow_steps.is_empty() {
                        execute_steps(&binding, &follow_steps, true)?
                    } else {
                        out1
                    };
                    let compact = json!({
                        "ok": true,
                        "layerId": new_lid,
                        "filterId": new_fid,
                        "kind": kind,
                        "sceneGraph": final_out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_draw_path" => resolve_doc().and_then(|binding| {
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Vector Path");
                    let closed = args.get("closed").and_then(Value::as_bool).unwrap_or(false);
                    let points = args.get("points").and_then(Value::as_array);
                    let svg_path = args.get("svgPath").and_then(Value::as_str);
                    if points.is_none() && svg_path.is_none() {
                        return Err("Provide either 'points' (Bezier anchor array) or 'svgPath' (SVG d-string).".into());
                    }
                    let stroke_opt = args.get("stroke").and_then(Value::as_object);
                    let fill_opt = args.get("fill").and_then(Value::as_object);
                    let to_sel = args.get("toSelection").and_then(Value::as_str);
                    let mask_layer = args.get("applyAsMaskOnLayer").and_then(Value::as_str);
                    let invert_mask = args.get("invertMask").and_then(Value::as_bool).unwrap_or(false);

                    let mut steps: Vec<Value> = Vec::new();
                    let mut has_native_path = false;
                    let mut created_layer_var: Option<String> = None;

                    if let Some(pts) = points {
                        has_native_path = true;
                        steps.push(json!({
                            "command": "path.create",
                            "label": format!("Create Path: {name}"),
                            "arguments": { "name": name, "closed": closed, "points": pts }
                        }));
                        if let Some(fobj) = fill_opt {
                            let create_l = fobj.get("createLayer").and_then(Value::as_bool).unwrap_or(fobj.get("layer").is_none());
                            let target_l = if create_l {
                                let lname = fobj.get("name").and_then(Value::as_str).unwrap_or(name);
                                let mut cargs = json!({ "kind": "layer", "name": lname, "fill": "transparent" });
                                if let Some(pg) = fobj.get("parentGroup") {
                                    cargs["parentId"] = pg.clone();
                                    cargs["position"] = json!(0);
                                }
                                steps.push(json!({ "command": "layer.create", "saveAs": "$pathFillLayer", "label": format!("Create Fill Layer: {lname}"), "arguments": cargs }));
                                created_layer_var = Some("$pathFillLayer".to_string());
                                "$pathFillLayer".to_string()
                            } else {
                                fobj.get("layer").and_then(Value::as_str).unwrap_or("active").to_string()
                            };
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection (Fill)", "arguments": { "pathId": "$lastPath", "mode": "replace" } }));
                            steps.push(json!({
                                "command": "layer.fill",
                                "label": "Fill Path",
                                "arguments": {
                                    "layerId": target_l,
                                    "colorHex": fobj.get("fillHex").and_then(Value::as_str).unwrap_or("#5ea3ff"),
                                    "opacity": fobj.get("opacity").and_then(Value::as_f64).unwrap_or(1.0)
                                }
                            }));
                            if to_sel.is_none() && mask_layer.is_none() {
                                steps.push(json!({ "command": "select.clear", "label": "Clear Path Selection", "arguments": {} }));
                            }
                        }
                        if let Some(sobj) = stroke_opt {
                            let create_l = sobj.get("createLayer").and_then(Value::as_bool).unwrap_or(sobj.get("layer").is_none() && created_layer_var.is_none());
                            let target_l = if let Some(l) = sobj.get("layer").and_then(Value::as_str) {
                                l.to_string()
                            } else if create_l {
                                let lname = sobj.get("name").and_then(Value::as_str).unwrap_or(name);
                                let mut cargs = json!({ "kind": "layer", "name": lname, "fill": "transparent" });
                                if let Some(pg) = sobj.get("parentGroup") {
                                    cargs["parentId"] = pg.clone();
                                    cargs["position"] = json!(0);
                                }
                                steps.push(json!({ "command": "layer.create", "saveAs": "$pathStrokeLayer", "label": format!("Create Stroke Layer: {lname}"), "arguments": cargs }));
                                "$pathStrokeLayer".to_string()
                            } else {
                                created_layer_var.clone().unwrap_or_else(|| "active".to_string())
                            };
                            steps.push(json!({
                                "command": "path.stroke",
                                "label": format!("Stroke Path: {name}"),
                                "arguments": {
                                    "pathId": "$lastPath",
                                    "layerId": target_l,
                                    "colorHex": sobj.get("colorHex").and_then(Value::as_str).unwrap_or("#ffffff"),
                                    "lineWidth": sobj.get("lineWidth").and_then(Value::as_f64).unwrap_or(2.5)
                                }
                            }));
                        }
                        if let Some(ml) = mask_layer {
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection (Mask)", "arguments": { "pathId": "$lastPath", "mode": "replace" } }));
                            steps.push(json!({
                                "command": "mask.add",
                                "label": "Apply Path as Mask",
                                "arguments": { "layerId": ml, "init": if invert_mask { "selection-inverted" } else { "selection" }, "replace": true }
                            }));
                            if to_sel.is_none() {
                                steps.push(json!({ "command": "select.clear", "label": "Clear Mask Selection", "arguments": {} }));
                            }
                        }
                        if let Some(sel_mode) = to_sel {
                            steps.push(json!({ "command": "path.toSelection", "label": "Path to Selection", "arguments": { "pathId": "$lastPath", "mode": sel_mode } }));
                        }
                    } else if let Some(d_str) = svg_path {
                        if stroke_opt.is_some() || fill_opt.is_some() {
                            let mut sargs = json!({
                                "kind": "path",
                                "svgPath": d_str,
                                "name": name,
                                "fillEnabled": fill_opt.is_some(),
                                "strokeEnabled": stroke_opt.is_some()
                            });
                            if let Some(fobj) = fill_opt {
                                if let Some(h) = fobj.get("fillHex").and_then(Value::as_str) { sargs["fillHex"] = json!(h); }
                                if let Some(op) = fobj.get("opacity").and_then(Value::as_f64) { sargs["fillOpacity"] = json!(op); }
                                if let Some(fg) = fobj.get("fillGradient") { sargs["fillGradient"] = fg.clone(); }
                                if let Some(pg) = fobj.get("parentGroup") { sargs["parentId"] = pg.clone(); sargs["position"] = json!(0); }
                            }
                            if let Some(sobj) = stroke_opt {
                                if let Some(h) = sobj.get("colorHex").and_then(Value::as_str) { sargs["strokeHex"] = json!(h); }
                                if let Some(lw) = sobj.get("lineWidth").and_then(Value::as_f64) { sargs["strokeWidth"] = json!(lw); }
                                if let Some(da) = sobj.get("dashArray") { sargs["dashArray"] = da.clone(); }
                                if let Some(lc) = sobj.get("lineCap") { sargs["lineCap"] = lc.clone(); }
                                if let Some(lj) = sobj.get("lineJoin") { sargs["lineJoin"] = lj.clone(); }
                                if let Some(pg) = sobj.get("parentGroup") { sargs["parentId"] = pg.clone(); sargs["position"] = json!(0); }
                            }
                            steps.push(json!({ "command": "shape.create", "saveAs": "$svgPathLayer", "label": format!("Draw SVG Path: {name}"), "arguments": sargs }));
                        }
                        if to_sel.is_some() || mask_layer.is_some() {
                            steps.push(json!({
                                "command": "shape.create",
                                "saveAs": "$tmpPathSel",
                                "label": "Rasterize SVG Path Silhouette",
                                "arguments": { "kind": "path", "svgPath": d_str, "name": "__tmp_path_sel", "fillEnabled": true, "fillHex": "#ffffff", "strokeEnabled": false }
                            }));
                            steps.push(json!({
                                "command": "select.fromLayerAlpha",
                                "label": "Path Silhouette to Selection",
                                "arguments": { "layerId": "$tmpPathSel", "mode": to_sel.unwrap_or("replace") }
                            }));
                            steps.push(json!({ "command": "layer.delete", "label": "Cleanup Temp Silhouette", "arguments": { "layerId": "$tmpPathSel" } }));
                            if let Some(ml) = mask_layer {
                                steps.push(json!({
                                    "command": "mask.add",
                                    "label": "Apply SVG Path as Mask",
                                    "arguments": { "layerId": ml, "init": if invert_mask { "selection-inverted" } else { "selection" }, "replace": true }
                                }));
                                if to_sel.is_none() {
                                    steps.push(json!({ "command": "select.clear", "label": "Clear Mask Selection", "arguments": {} }));
                                }
                            }
                        }
                    }

                    if steps.is_empty() {
                        return Err("Specify at least one path action ('stroke', 'fill', 'toSelection', or 'applyAsMaskOnLayer') when using 'svgPath'.".into());
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let path_id = if has_native_path {
                        out.pointer("/results/0/data/pathId").cloned().unwrap_or(Value::Null)
                    } else {
                        Value::Null
                    };
                    let compact = json!({
                        "ok": true,
                        "pathId": path_id,
                        "executed": out.get("executed"),
                        "sceneGraph": out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_mask_from_selection" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let invert = args.get("invert").and_then(Value::as_bool).unwrap_or(false);
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(0.0);
                    let replace = args.get("replace").and_then(Value::as_bool).unwrap_or(true);
                    let clear_sel = args.get("clearSelection").and_then(Value::as_bool).unwrap_or(false);
                    let mut steps: Vec<Value> = Vec::new();
                    if feather > 0.0 {
                        steps.push(json!({
                            "command": "select.refine",
                            "label": format!("Feather Selection ({feather}px)"),
                            "arguments": { "operation": "feather", "radius": feather }
                        }));
                    }
                    steps.push(json!({
                        "command": "mask.add",
                        "label": "Mask from Selection",
                        "arguments": {
                            "layerId": lid,
                            "init": if invert { "selection-inverted" } else { "selection" },
                            "replace": replace
                        }
                    }));
                    if clear_sel {
                        steps.push(json!({ "command": "select.clear", "label": "Clear Selection", "arguments": {} }));
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "inverted": invert, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_group_layers" => resolve_doc().and_then(|binding| {
                    let raw_layers = args
                        .get("layers")
                        .or_else(|| args.get("layerIds"))
                        .and_then(Value::as_array)
                        .ok_or("Missing required array 'layers'")?;
                    if raw_layers.is_empty() {
                        return Err("'layers' must contain at least one layer name or layerId.".into());
                    }
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Group");
                    let mut steps = vec![json!({
                        "command": "layer.groupSelected",
                        "saveAs": "$newGroup",
                        "label": format!("Group Layers: {name}"),
                        "arguments": { "layerIds": raw_layers, "name": name }
                    })];
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                        if !pg.is_null() {
                            steps.push(json!({
                                "command": "layer.reorder",
                                "label": "Nest Group inside Parent",
                                "arguments": { "layerId": "$newGroup", "parentId": pg, "position": 0 }
                            }));
                        }
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let group_id = out.pointer("/results/0/data/layerId").cloned().unwrap_or(Value::Null);
                    let compact = json!({ "ok": true, "groupId": group_id, "name": name, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_import_svg_as_layers" => resolve_doc().and_then(|binding| {
                    let svg_text = if let Some(s) = args.get("svg").and_then(Value::as_str) {
                        s.to_string()
                    } else if let Some(b64) = args.get("svgBase64").and_then(Value::as_str) {
                        let bytes = agent_server::decode_base64_str(b64)?;
                        String::from_utf8(bytes).map_err(|e| format!("svgBase64 is not valid UTF-8: {e}"))?
                    } else {
                        return Err("Provide either 'svg' (XML string) or 'svgBase64'.".into());
                    };
                    let snap = binding.snapshot(worker)?;
                    let cw = snap.get("width").and_then(Value::as_f64).unwrap_or(1024.0);
                    let ch = snap.get("height").and_then(Value::as_f64).unwrap_or(1024.0);
                    let compiled = svg_import::compile_svg_to_layer_steps(
                        &svg_text,
                        &svg_import::SvgImportOptions {
                            canvas_width: cw,
                            canvas_height: ch,
                            parent_group: args.get("parentGroup").or_else(|| args.get("parentId")).and_then(Value::as_str).map(String::from),
                            root_group_name: args.get("rootGroupName").and_then(Value::as_str).map(String::from),
                            offset_x: args.get("offsetX").and_then(Value::as_f64).unwrap_or(0.0),
                            offset_y: args.get("offsetY").and_then(Value::as_f64).unwrap_or(0.0),
                            scale: args.get("scale").and_then(Value::as_f64),
                            fit_to_canvas: args.get("fitToCanvas").and_then(Value::as_bool).unwrap_or(false),
                        },
                    )?;
                    let svg_atomic = compiled.steps.len() <= MAX_ATOMIC_STEPS;
                    if !svg_atomic {
                        for (idx, step) in compiled.steps.iter().enumerate() {
                            validate_agent_step(step, "external-agent", None, false)
                                .map_err(|err| format!("SVG import preflight step {}: {err}", idx + 1))?;
                        }
                    }
                    let out = execute_steps(&binding, &compiled.steps, svg_atomic)?;
                    let compact = json!({
                        "ok": true,
                        "groupsCreated": compiled.group_count,
                        "shapesCreated": compiled.shape_count,
                        "textLayersCreated": compiled.text_count,
                        "gradientsParsed": compiled.gradient_count,
                        "viewBox": compiled.view_box,
                        "executedSteps": out.get("executed"),
                        "sceneGraph": out.get("sceneGraph")
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_add_image_layer" => resolve_doc().and_then(|binding| {
                    let b64 = args.get("imageBase64").and_then(Value::as_str).ok_or("Missing required string 'imageBase64'")?;
                    let raw_bytes = agent_server::decode_base64_str(b64)?;
                    if raw_bytes.len() > 25 * 1024 * 1024 {
                        return Err("imageBase64 payload exceeds 25 MB safety limit".into());
                    }
                    let decoded = image::load_from_memory(&raw_bytes)
                        .map_err(|e| format!("Invalid PNG/JPEG/WebP/GIF image bytes in imageBase64: {e}"))?;
                    let rgba = decoded.to_rgba8();
                    let (iw, ih) = rgba.dimensions();
                    let clean_png = formats::encode_rgba_png(iw, ih, rgba.as_raw());
                    std::fs::create_dir_all(&work_dir).map_err(|e| format!("mkdir work_dir failed: {e}"))?;
                    let mut temps = TempFileGuard::default();
                    let tmp_path = temps.path(&work_dir, "agent-img", "png");
                    std::fs::write(&tmp_path, &clean_png).map_err(|e| format!("Failed writing temp layer image: {e}"))?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or("Agent Image Layer");
                    let mut paste_args = json!({
                        "path": tmp_path.display().to_string(),
                        "name": name
                    });
                    if let Some(x) = args.get("x").and_then(Value::as_i64) {
                        paste_args["x"] = json!(x);
                    }
                    if let Some(y) = args.get("y").and_then(Value::as_i64) {
                        paste_args["y"] = json!(y);
                    }
                    if let Some(pg) = args.get("parentGroup").or_else(|| args.get("parentId")).and_then(Value::as_str) {
                        let snap_before = binding.snapshot(worker)?;
                        let resolved_pg = agent_server::resolve_target_layer_id(&snap_before, Some(pg), agent.active_layer(&snap_before).as_deref())?;
                        paste_args["parentId"] = json!(resolved_pg);
                    }
                    if let Some(pos) = args.get("position").and_then(Value::as_i64) {
                        paste_args["position"] = json!(pos);
                    }
                    let env = direct_request(&binding, "layer.pastePng", paste_args)?;
                    agent.record_undo(mcp_session, &env);
                    let new_lid = env.pointer("/data/layerId").and_then(Value::as_str).map(String::from);
                    let mut follow_steps: Vec<Value> = Vec::new();
                    if let Some(ref lid) = new_lid {
                        if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                            follow_steps.push(json!({ "command": "opacity.commit", "label": "Image Layer Opacity", "arguments": { "layerId": lid, "opacity": op.clamp(0.0, 1.0) } }));
                        }
                        if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                            follow_steps.push(json!({ "command": "layer.setMode", "label": format!("Image Blend Mode: {mode}"), "arguments": { "layerId": lid, "mode": mode } }));
                        }
                        if let Some(clip) = args.get("clipToBelow").and_then(Value::as_bool) {
                            follow_steps.push(json!({ "command": "layer.setClipping", "label": "Image Clipping Mask", "arguments": { "layerId": lid, "clipped": clip } }));
                        }
                    }
                    // The paste already committed outside the optional property
                    // batch. Refresh it even if those steps fail or do no damage.
                    let pasted = match env.pointer("/data/snapshot") {
                        Some(snapshot) => snapshot.clone(),
                        None => binding.snapshot(worker)?,
                    };
                    emit_edit(&pasted, &env);
                    let snap = if follow_steps.is_empty() {
                        pasted
                    } else {
                        let fout = execute_steps(&binding, &follow_steps, true)?;
                        fout.get("snapshot").cloned().unwrap_or(Value::Null)
                    };
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "external-agent".into(),
                        action: "neuralchroma_add_image_layer".into(),
                        detail: format!("Pasted {iw}x{ih} base64 image as '{name}'"),
                        layer_id: new_lid.clone(),
                    });
                    let compact = json!({
                        "ok": true,
                        "layerId": new_lid,
                        "imageDimensions": [iw, ih],
                        "sceneGraph": agent_server::compact_scene_graph(&snap)
                    });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_apply_filter" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let op = args.get("operation").and_then(Value::as_str).ok_or("Missing required 'operation'")?;
                    let name = args.get("name").and_then(Value::as_str).unwrap_or(op);
                    let props = args.get("properties").cloned().unwrap_or_else(|| json!({}));
                    let steps = vec![json!({
                        "command": "filter.commitLive",
                        "label": format!("Filter: {name}"),
                        "arguments": {
                            "layerId": lid,
                            "operation": op,
                            "name": name,
                            "properties": props
                        }
                    })];
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "operation": op, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_adjust_layer" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let mut steps: Vec<Value> = Vec::new();
                    if let Some(op) = args.get("opacity").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "opacity.commit", "label": "Set Opacity", "arguments": { "layerId": lid, "opacity": op.clamp(0.0, 1.0) } }));
                    }
                    if let Some(mode) = args.get("blendMode").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.setMode", "label": format!("Blend Mode: {mode}"), "arguments": { "layerId": lid, "mode": mode } }));
                    }
                    if let Some(vis) = args.get("visible").and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setVisibility", "label": "Set Visibility", "arguments": { "layerId": lid, "visible": vis } }));
                    }
                    if let Some(clipped) = args.get("clipped").or_else(|| args.get("clipToBelow")).and_then(Value::as_bool) {
                        steps.push(json!({ "command": "layer.setClipping", "label": "Set Clipping Mask", "arguments": { "layerId": lid, "clipped": clipped } }));
                    }
                    let dx = args.get("dx").and_then(Value::as_i64).unwrap_or(0);
                    let dy = args.get("dy").and_then(Value::as_i64).unwrap_or(0);
                    if dx != 0 || dy != 0 {
                        steps.push(json!({ "command": "layer.translate", "label": format!("Move ({dx}, {dy})"), "arguments": { "layerId": lid, "dx": dx, "dy": dy } }));
                    }
                    if args.get("alignCenter").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.alignCenter", "label": "Center Layer", "arguments": { "layerId": lid } }));
                    }
                    if let Some(align_mode) = args.get("align").and_then(Value::as_str) {
                        let mut aargs = json!({ "layerId": lid, "alignment": align_mode });
                        if let Some(rel) = args.get("relativeTo").and_then(Value::as_str) {
                            aargs["relativeTo"] = json!(rel);
                        }
                        steps.push(json!({ "command": "layer.align", "label": format!("Align ({align_mode})"), "arguments": aargs }));
                    }
                    if let Some(deg) = args.get("rotateDeg").and_then(Value::as_f64) {
                        steps.push(json!({ "command": "layer.rotate", "label": format!("Rotate {deg}°"), "arguments": { "layerId": lid, "angleDeg": deg } }));
                    }
                    if args.get("scaleX").is_some() || args.get("scaleY").is_some() {
                        let sx = args.get("scaleX").and_then(Value::as_f64).unwrap_or(1.0);
                        let sy = args.get("scaleY").and_then(Value::as_f64).unwrap_or(sx);
                        steps.push(json!({ "command": "layer.setTransform", "label": format!("Scale ({sx}x, {sy}x)"), "arguments": { "layerId": lid, "scaleX": sx, "scaleY": sy, "allowResample": true } }));
                    }
                    if let Some(target_above) = args.get("moveAbove").and_then(Value::as_str) {
                        let ref_id = agent_server::resolve_target_layer_id(&snap, Some(target_above), agent.active_layer(&snap).as_deref())?;
                        if let Some((parent, idx)) = find_layer_position(&snap, &ref_id) {
                            steps.push(json!({ "command": "layer.reorder", "label": format!("Move Above {target_above}"), "arguments": { "layerId": lid, "parentId": parent, "position": idx } }));
                        }
                    } else if let Some(target_below) = args.get("moveBelow").and_then(Value::as_str) {
                        let ref_id = agent_server::resolve_target_layer_id(&snap, Some(target_below), agent.active_layer(&snap).as_deref())?;
                        if let Some((parent, idx)) = find_layer_position(&snap, &ref_id) {
                            steps.push(json!({ "command": "layer.reorder", "label": format!("Move Below {target_below}"), "arguments": { "layerId": lid, "parentId": parent, "position": idx + 1 } }));
                        }
                    } else if args.get("parentGroup").is_some() || args.get("parentId").is_some() || args.get("moveToIndex").is_some() {
                        let (cur_parent, cur_idx) = find_layer_position(&snap, &lid).unwrap_or((None, 0));
                        let target_parent = if let Some(pg_val) = args.get("parentGroup").or_else(|| args.get("parentId")) {
                            pg_val.clone()
                        } else {
                            cur_parent.map(Value::String).unwrap_or(Value::Null)
                        };
                        let target_pos = args.get("moveToIndex").and_then(Value::as_u64).unwrap_or(cur_idx as u64);
                        steps.push(json!({
                            "command": "layer.reorder",
                            "label": "Reorder Layer",
                            "arguments": { "layerId": lid, "parentId": target_parent, "position": target_pos }
                        }));
                    }
                    if let Some(new_name) = args.get("rename").and_then(Value::as_str) {
                        steps.push(json!({ "command": "layer.rename", "label": format!("Rename to {new_name}"), "arguments": { "layerId": lid, "name": new_name } }));
                    }
                    if args.get("duplicate").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.duplicate", "label": "Duplicate Layer", "arguments": { "layerId": lid } }));
                    }
                    if args.get("mergeDown").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.mergeDown", "label": "Merge Down", "arguments": { "layerId": lid } }));
                    }
                    if args.get("delete").and_then(Value::as_bool) == Some(true) {
                        steps.push(json!({ "command": "layer.delete", "label": "Delete Layer", "arguments": { "layerId": lid } }));
                    }
                    if steps.is_empty() {
                        return Err("Specify at least one adjustment (opacity, blendMode, visible, clipped, dx/dy, align, alignCenter, rotateDeg, scaleX/scaleY, parentGroup, moveAbove, moveBelow, moveToIndex, rename, duplicate, mergeDown, delete).".into());
                    }
                    let out = execute_steps(&binding, &steps, true)?;
                    let compact = json!({ "ok": true, "layerId": lid, "executed": out.get("executed"), "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_select_and_mask" => resolve_doc().and_then(|binding| {
                    let mode = args.get("mode").and_then(Value::as_str).ok_or("Missing required 'mode'")?;
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(0.0);
                    let inv = args.get("invertMask").and_then(Value::as_bool).unwrap_or(false);
                    let steps: Vec<Value> = match mode {
                        "rect" => vec![json!({
                            "command": "select.rect",
                            "label": "Select Rectangle",
                            "arguments": {
                                "x": args.get("x").and_then(Value::as_i64).unwrap_or(0),
                                "y": args.get("y").and_then(Value::as_i64).unwrap_or(0),
                                "width": args.get("width").and_then(Value::as_i64).ok_or("rect mode requires 'width'")?,
                                "height": args.get("height").and_then(Value::as_i64).ok_or("rect mode requires 'height'")?,
                                "feather": feather
                            }
                        })],
                        "ellipse" => vec![json!({
                            "command": "select.ellipse",
                            "label": "Select Ellipse",
                            "arguments": {
                                "x": args.get("x").and_then(Value::as_i64).unwrap_or(0),
                                "y": args.get("y").and_then(Value::as_i64).unwrap_or(0),
                                "width": args.get("width").and_then(Value::as_i64).ok_or("ellipse mode requires 'width'")?,
                                "height": args.get("height").and_then(Value::as_i64).ok_or("ellipse mode requires 'height'")?,
                                "feather": feather
                            }
                        })],
                        "lasso" => {
                            let pts = args.get("points").and_then(Value::as_array).ok_or("lasso mode requires 'points' array")?;
                            vec![json!({
                                "command": "select.lasso",
                                "label": "Lasso Selection",
                                "arguments": { "points": pts, "feather": feather }
                            })]
                        }
                        "from-layer-alpha" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            vec![json!({
                                "command": "select.fromLayerAlpha",
                                "label": "Select Layer Alpha",
                                "arguments": { "layerId": lid, "mode": "replace" }
                            })]
                        }
                        "all" => vec![json!({ "command": "select.all", "label": "Select All", "arguments": {} })],
                        "clear" => vec![json!({ "command": "select.clear", "label": "Deselect", "arguments": {} })],
                        "invert" => vec![json!({ "command": "select.invert", "label": "Invert Selection", "arguments": {} })],
                        "subject" | "background" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            let invert_flag = if mode == "background" { !inv } else { inv };
                            vec![json!({
                                "command": "vision.liftSubject",
                                "label": if mode == "background" { "Mask Background" } else { "Lift Subject Mask" },
                                "arguments": { "layerId": lid, "invertMask": invert_flag }
                            })]
                        }
                        "sky" => {
                            let snap = binding.snapshot(worker)?;
                            let lid = resolve_layer_for_tool(&snap, &args)?;
                            vec![json!({
                                "command": "vision.selectSky",
                                "label": "Select Sky Mask",
                                "arguments": { "layerId": lid, "invertMask": inv }
                            })]
                        }
                        other => return Err(format!("Unsupported select/mask mode '{other}' (expected rect|ellipse|all|clear|invert|subject|sky|background)")),
                    };
                    let select_atomic = !matches!(mode, "subject" | "background" | "sky");
                    let out = execute_steps(&binding, &steps, select_atomic)?;
                    let compact = json!({ "ok": true, "mode": mode, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_undo_redo" => resolve_doc().and_then(|binding| {
                    let action = args.get("action").and_then(Value::as_str).ok_or("Missing 'action' ('undo' or 'redo')")?;
                    if !matches!(action, "undo" | "redo") {
                        return Err(format!("Invalid history action '{action}'"));
                    }
                    let count = args.get("steps").and_then(Value::as_u64).unwrap_or(1).clamp(1, 20);
                    let steps = [json!({
                        "command": "history.jump", "label": action,
                        "arguments": { "direction": action, "steps": count }
                    })];
                    let out = execute_steps(&binding, &steps, false)?;
                    let compact = json!({ "ok": true, "action": action, "steps": count, "sceneGraph": out.get("sceneGraph") });
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&compact).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_sample_and_histogram" => resolve_doc().and_then(|binding| {
                    let mut report = serde_json::Map::new();
                    if let (Some(x), Some(y)) = (args.get("x").and_then(Value::as_i64), args.get("y").and_then(Value::as_i64)) {
                        let radius = args.get("radius").and_then(Value::as_i64).unwrap_or(1).clamp(0, 64);
                        let env = direct_request(&binding, "color.sample", json!({ "x": x, "y": y, "radius": radius, "scope": "merged" }))?;
                        report.insert("sample".into(), env.get("data").cloned().unwrap_or(Value::Null));
                    }
                    if args.get("includeHistogram").and_then(Value::as_bool).unwrap_or(true) {
                        let bins = args.get("bins").and_then(Value::as_i64).unwrap_or(64).clamp(16, 256);
                        let env = direct_request(&binding, "image.histogram", json!({ "scope": "merged", "bins": bins }))?;
                        report.insert("histogram".into(), env.get("data").cloned().unwrap_or(Value::Null));
                    }
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&Value::Object(report)).unwrap_or_default() })])
                }),
                "neuralchroma_describe_command" => {
                    let query = args.get("query").and_then(Value::as_str);
                    let desc = agent_server::describe_protocol_commands(query);
                    Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&desc).unwrap_or_default() })])
                }
                "neuralchroma_export_preview" => resolve_doc().and_then(|binding| {
                    let fmt = args.get("format").and_then(Value::as_str).unwrap_or("png");
                    let max_edge = args.get("maxEdge").and_then(Value::as_u64).unwrap_or(1280).clamp(128, 2048) as u32;
                    let quality = args.get("quality").and_then(Value::as_u64).unwrap_or(90).clamp(40, 100) as u8;
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let scale = (max_edge as f32 / w.max(h).max(1) as f32).min(1.0);
                    let ow = ((w as f32 * scale).round() as u32).max(1);
                    let oh = ((h as f32 * scale).round() as u32).max(1);
                    let img = image::RgbaImage::from_raw(w, h, rgba)
                        .ok_or_else(|| "Failed building preview image buffer".to_string())?;
                    let resized = if (ow, oh) != (w, h) {
                        image::imageops::resize(&img, ow, oh, image::imageops::FilterType::Triangle)
                    } else {
                        img
                    };
                    let (mime, bytes) = if fmt.eq_ignore_ascii_case("jpeg") || fmt.eq_ignore_ascii_case("jpg") {
                        let rgb = image::DynamicImage::ImageRgba8(resized).to_rgb8();
                        let mut buf = Vec::new();
                        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, quality);
                        enc.encode_image(&rgb).map_err(|e| format!("JPEG encode failed: {e}"))?;
                        ("image/jpeg", buf)
                    } else {
                        ("image/png", formats::encode_rgba_png(ow, oh, resized.as_raw()))
                    };
                    let b64 = agent_server::encode_base64_str(&bytes);
                    Ok(vec![
                        json!({ "type": "image", "mimeType": mime, "data": b64 }),
                        json!({ "type": "text", "text": json!({ "format": fmt, "mimeType": mime, "width": ow, "height": oh, "sourceWidth": w, "sourceHeight": h, "byteLength": bytes.len() }).to_string() }),
                    ])
                }),
                // --- Core Inspection, Batch, Visual Diff & Vision Power Tools ---
                "neuralchroma_scene_graph" | "aimp_scene_graph" => {
                    resolve_doc().and_then(|binding| {
                        let snap = binding.snapshot(worker)?;
                        let graph = agent_server::compact_scene_graph(&snap);
                        Ok(vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&graph).unwrap_or_default() })])
                    })
                }
                "neuralchroma_render_annotated" | "aimp_render_annotated" => resolve_doc().and_then(|binding| {
                    let max_edge = args.get("maxEdge").and_then(Value::as_u64).unwrap_or(1024) as u32;
                    let annotate = args.get("annotateLayers").and_then(Value::as_bool).unwrap_or(true);
                    let snap = binding.snapshot(worker)?;
                    let layers = snap.get("layers").and_then(Value::as_array).cloned().unwrap_or_default();
                    let (w, h, rgba) = binding.capture(worker, &work_dir)?;
                    let (ow, oh, png, legend) = agent_server::render_annotated_som_png(&|| Ok(()), w, h, &rgba, &layers, max_edge, annotate)?;
                    let b64 = agent_server::encode_base64_str(&png);
                    Ok(vec![
                        json!({ "type": "image", "mimeType": "image/png", "data": b64 }),
                        json!({ "type": "text", "text": json!({ "width": ow, "height": oh, "sourceWidth": w, "sourceHeight": h, "legend": legend }).to_string() }),
                    ])
                }),
                "neuralchroma_batch_execute" | "aimp_batch_execute" => resolve_doc().and_then(|binding| {
                    let steps = args
                        .get("steps")
                        .and_then(Value::as_array)
                        .ok_or_else(|| "Missing 'steps' array".to_string())?;
                    let atomic = args.get("atomic").and_then(Value::as_bool).unwrap_or(false);
                    let out = execute_steps(&binding, steps, atomic)?;
                    let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_visual_diff" | "aimp_visual_diff" => resolve_doc().and_then(|binding| {
                    // Nested captures and batch execution inherit this thread's operation.
                    let op = {
                        let host = worker.lock().map_err(|_| "Worker lock poisoned")?;
                        worker::Operation::begin(&host.uncertain_docs, "neuralchroma_visual_diff").map_err(host_error)?
                    };
                    let steps = args
                        .get("steps")
                        .and_then(Value::as_array)
                        .ok_or_else(|| "Missing 'steps' array".to_string())?;
                    let (bw, bh, before_rgba) = binding.capture(worker, &work_dir)?;
                    op.check_active()?;
                    let exec_out = execute_steps(&binding, steps, false)?;
                    op.check_active()?;
                    let (aw, ah, after_rgba) = binding.capture(worker, &work_dir)?;
                    if (bw, bh) != (aw, ah) {
                        return op.finish(vec![json!({
                            "type": "text",
                            "text": json!({ "resized": true, "before": [bw, bh], "after": [aw, ah], "execution": exec_out }).to_string()
                        })]);
                    }
                    let (pct, delta, bbox, diff_png) = agent_server::compute_visual_diff(&|| op.check_active(), bw, bh, &before_rgba, &after_rgba)?;
                    let b64 = agent_server::encode_base64_str(&diff_png);
                    op.finish(vec![
                        json!({ "type": "image", "mimeType": "image/png", "data": b64 }),
                        json!({ "type": "text", "text": json!({
                            "changedPercent": (pct * 100.0).round() / 100.0,
                            "meanPixelDelta": (delta * 100.0).round() / 100.0,
                            "changedBounds": bbox,
                            "executed": exec_out.get("executed")
                        }).to_string() }),
                    ])
                }),
                "neuralchroma_list_commands" | "aimp_list_commands" => {
                    let res = session_request("session.commands", json!({}));
                    res.map(|(_, env)| {
                        vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&env["data"]).unwrap_or_default() })]
                    })
                }
                "neuralchroma_vision_action" | "aimp_vision_action" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let action = args.get("action").and_then(Value::as_str).ok_or("Missing action")?;
                    let scale = args.get("scale").and_then(Value::as_f64).map(|v| v as f32);
                    let inv = args.get("invertMask").and_then(Value::as_bool);
                    let env = run_vision_action_impl(worker, &work_dir, &binding.document, binding.incarnation, &binding.worker_session, &lid, action, scale, None, inv)?;
                    check_mcp_response(worker, &binding, &env, emit_event)?;
                    agent.record_undo(mcp_session, &env);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "local-vision".into(),
                        action: format!("vision.{action}"),
                        detail: format!("External agent triggered {action}"),
                        layer_id: Some(lid.clone()),
                    });
                    if let Some(snap2) = env.pointer("/data/snapshot") {
                        emit_edit(snap2, &env);
                    }
                    let base = vec![json!({ "type": "text", "text": json!({ "ok": env.get("ok"), "layerId": lid, "action": action }).to_string() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_semantic_mask" | "aimp_semantic_mask" => resolve_doc().and_then(|binding| {
                    let snap = binding.snapshot(worker)?;
                    let lid = resolve_layer_for_tool(&snap, &args)?;
                    let box_arr = args.get("box").and_then(Value::as_array).ok_or("Missing box [x,y,w,h]")?;
                    if box_arr.len() != 4 {
                        return Err("box must be [x, y, width, height] in 0..1 normalized coords".into());
                    }
                    let b = [
                        box_arr[0].as_f64().unwrap_or(0.0) as f32,
                        box_arr[1].as_f64().unwrap_or(0.0) as f32,
                        box_arr[2].as_f64().unwrap_or(1.0) as f32,
                        box_arr[3].as_f64().unwrap_or(1.0) as f32,
                    ];
                    let feather = args.get("feather").and_then(Value::as_f64).unwrap_or(2.0) as f32;
                    let env = run_semantic_mask_impl(
                        worker, &work_dir, &binding.document, binding.incarnation, &binding.worker_session,
                        Some(snapshot_revision(&snap)?), &lid, b, feather,
                    )?;
                    check_mcp_response(worker, &binding, &env, emit_event)?;
                    agent.record_undo(mcp_session, &env);
                    agent.record_provenance(agent_server::ProvenanceEntry {
                        worker_session: binding.worker_session.clone(), incarnation: binding.incarnation,
                        timestamp_ms: now_millis(),
                        document_id: binding.document.clone(),
                        actor: "external-agent".into(),
                        action: "neuralchroma_semantic_mask".into(),
                        detail: format!("Box [{:.2},{:.2},{:.2},{:.2}]", b[0], b[1], b[2], b[3]),
                        layer_id: Some(lid.clone()),
                    });
                    if let Some(snap2) = env.pointer("/data/snapshot") {
                        emit_edit(snap2, &env);
                    }
                    let base = vec![json!({ "type": "text", "text": json!({ "ok": env.get("ok"), "layerId": lid, "box": b }).to_string() })];
                    Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                }),
                "neuralchroma_provenance_report" | "aimp_provenance_report" => provenance().map(|log| {
                    vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&log).unwrap_or_default() })]
                }),
                other if other.starts_with("skill_") => {
                    let sid = other.trim_start_matches("skill_");
                    let skills = agent.list_skills();
                    skills
                        .into_iter()
                        .find(|s| s.id == sid)
                        .ok_or_else(|| format!("Skill '{sid}' not found"))
                        .and_then(|found| {
                            resolve_doc().and_then(|binding| {
                                let step_vals: Vec<Value> = found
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
                                let out = execute_steps(&binding, &step_vals, false)?;
                                let base = vec![json!({ "type": "text", "text": serde_json::to_string_pretty(&out).unwrap_or_default() })];
                                Ok(attach_optional_preview(base, &args, worker, &work_dir, &binding))
                            })
                        })
                }
                _ => {
                    let known: Vec<String> = agent_server::build_mcp_tools_list(&agent.list_skills())
                        .iter()
                        .filter_map(|t| t.get("name").and_then(Value::as_str).map(String::from))
                        .collect();
                    let refs: Vec<&str> = known.iter().map(String::as_str).collect();
                    let hint = agent_server::suggest_closest_match(tool_name, &refs)
                        .map(|s| format!(" Did you mean '{s}'?"))
                        .unwrap_or_default();
                    Err(format!("Unknown NeuralChroma MCP tool '{tool_name}'.{hint}"))
                }
            };

            match tool_res {
                Ok(content) => json!({ "jsonrpc": "2.0", "id": id, "result": { "content": content, "isError": false } }),
                Err(msg) => json!({ "jsonrpc": "2.0", "id": id, "result": {
                    "content": [{ "type": "text", "text": mcp_error(msg) }], "isError": true
                } }),
            }
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": format!("Method '{rpc_method}' not found") }
        }),
    };

    (200, "application/json".into(), result_json.to_string())
}

#[tauri::command]
fn agent_server_start(
    app: AppHandle,
    state: State<'_, AppState>,
    port: Option<u16>,
) -> Result<agent_server::AgentServerStatus, String> {
    let cfg_dir = resolve_config_dir(&app);
    state.agent.set_config_dir(cfg_dir.clone());
    if state.agent.running.load(std::sync::atomic::Ordering::SeqCst) {
        return Ok(state.agent.status());
    }
    state.agent.ensure_persistent_token(&cfg_dir)?;
    let listen_port = port.unwrap_or(47321).max(1024);
    if let Ok(mut p) = state.agent.port.lock() {
        *p = listen_port;
    }
    let app_clone = app.clone();
    let worker_clone = Arc::clone(&state.worker);
    let agent_clone = Arc::clone(&state.agent);
    let running_flag = Arc::clone(&state.agent.running);
    let token_arc = Arc::clone(&state.agent.token);
    let cfg_for_handler = cfg_dir.clone();
    let handler = Arc::new(move |method: &str, path: &str, body: &str, session: Option<&str>| {
        handle_neuralchroma_mcp_rpc(
            &|event| emit_agent_event(&app_clone, "external-agent", event),
            &worker_clone, &agent_clone, &cfg_for_handler,
            method, path, body, session)
    });
    agent_server::spawn_mcp_http_server(listen_port, running_flag, token_arc, handler)?;
    state.agent.write_connection_meta(&cfg_dir, listen_port, true);
    Ok(state.agent.status())
}

#[tauri::command]
fn agent_server_stop(app: AppHandle, state: State<'_, AppState>) -> agent_server::AgentServerStatus {
    state
        .agent
        .running
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let port = state.agent.port.lock().map(|g| *g).unwrap_or(47321);
    state.agent.write_connection_meta(&resolve_config_dir(&app), port, false);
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
    let st = state.agent.status();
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
        "generator": "NeuralChroma 1.5.3 (GNU GIMP 3.2.8 Engine)",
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

fn build_studio_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let item = |id: &str, title: &str, accel: Option<&str>| -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
        let mut b = MenuItemBuilder::with_id(id, title);
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        b.build(app)
    };

    let app_menu = SubmenuBuilder::new(app, "NeuralChroma")
        .item(&item("help.about", "About NeuralChroma", None)?)
        .item(&item("help.checkUpdates", "Check for Updates…", None)?)
        .item(&item("help.diagnostics", "Engine Diagnostics & Inventory…", None)?)
        .separator()
        .item(&PredefinedMenuItem::services(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&item("app.quit", "Quit NeuralChroma", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let mut file_builder = SubmenuBuilder::new(app, "File")
        .item(&item("file.new", "New Document…", Some("CmdOrCtrl+N"))?)
        .item(&item("file.newFromClipboard", "New Document from Clipboard", Some("CmdOrCtrl+Alt+V"))?)
        .item(&item("file.open", "Open Project or Image…", Some("CmdOrCtrl+O"))?)
        .item(&item("file.placeLinked", "Place Linked Asset…", None)?)
        .item(&item("paint.importAbr", "Import Photoshop Brushes (.abr)…", None)?)
        .item(&item("file.adobeAssets", "Import Adobe Assets (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)…", None)?)
        .separator()
        .item(&item("file.photoMerge", "Photo Merge Studio (HDR Bracket, Focus Stack, Panorama)…", None)?)
        .item(&item("file.tether", "Tethered Camera Watch Folder…", None)?)
        .item(&item("file.animation", "Animation & Motion Timeline (GIF / Onion Skin)…", None)?)
        .separator()
        .item(&item("file.save", "Save Project", Some("CmdOrCtrl+S"))?)
        .item(&item("file.saveCopy", "Save Copy…", Some("CmdOrCtrl+Shift+S"))?)
        .item(&item("file.revert", "Revert to Saved…", None)?)
        .item(&item("file.quickExport", "Quick Export…", None)?)
        .item(&item("file.saveWeb", "Save for Web…", None)?)
        .item(&item("file.export", "Export Image…", Some("CmdOrCtrl+Alt+Shift+W"))?)
        .separator()
        .item(&item("file.recipes", "Export Recipes…", None)?)
        .item(&item("file.batch", "Batch Automation…", None)?)
        .item(&item("file.aiBatch", "AI Batch Folder Studio…", None)?)
        .item(&item("file.versions", "Local Versions…", None)?)
        .item(&item("file.assets", "Asset Library & Project Package…", None)?)
        .item(&item("file.webSlices", "Web Slices…", None)?)
        .item(&item("file.photoshop", "Photoshop Handoff…", None)?)
        .item(&item("file.movie", "Video Timeline…", None)?)
        .item(&item("file.exportComps", "Export Layer Comps…", None)?)
        .item(&item("file.artboards", "Multi-Artboards & Batch Export…", None)?);
    #[cfg(target_os = "macos")]
    {
        file_builder = file_builder.item(&item(
            "file.captureWindows",
            "Capture Layered macOS Windows…",
            None,
        )?);
    }
    let file_menu = file_builder
        .separator()
        .item(&item("file.print", "Print…", Some("CmdOrCtrl+P"))?)
        .separator()
        .item(&item("file.close", "Close Document", Some("CmdOrCtrl+W"))?)
        .build()?;

    let paste_special = SubmenuBuilder::new(app, "Paste Special")
        .item(&item("edit.pasteInPlace", "Paste in Place", None)?)
        .item(&item("edit.pasteInside", "Paste Into Selection", None)?)
        .item(&item("edit.pasteOutside", "Paste Outside Selection", None)?)
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&item("edit.undo", "Undo", None)?)
        .item(&item("edit.redo", "Redo", None)?)
        .separator()
        .item(&item("edit.cut", "Cut", cfg!(target_os = "macos").then_some("CmdOrCtrl+X"))?)
        .item(&item("edit.copy", "Copy", cfg!(target_os = "macos").then_some("CmdOrCtrl+C"))?)
        .item(&item("edit.copyMerged", "Copy Merged", Some("CmdOrCtrl+Shift+C"))?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&paste_special)
        .item(&item("edit.clearPixels", "Clear Selected Pixels", None)?)
        .item(&item("tool.patch", "Patch Tool", None)?)
        .item(&item("tool.contentMove", "Content-Aware Move", None)?)
        .item(&item("edit.contentScale", "Content-Aware Scale…", None)?)
        .item(&item("history.capture", "New History Snapshot…", None)?)
        .item(&item("tool.historyBrush", "History Brush", None)?)
        .item(&item("edit.contentAwareFill", "Content-Aware Fill (Offline Inpaint)", Some("Shift+Backspace"))?)
        .separator()
        .item(&item("edit.fillFg", "Fill with Foreground Color", None)?)
        .item(&item("edit.fillBg", "Fill with Background Color", None)?)
        .item(&item("edit.freeTransform", "Free Transform", None)?)
        .separator()
        .item(&item("edit.palette", "Command Palette…", Some("CmdOrCtrl+K"))?)
        .build()?;

    let image_menu = SubmenuBuilder::new(app, "Image")
        .item(&item("image.duplicate", "Duplicate", None)?)
        .item(&item("image.plates", "Color Separations & Spot Channels…", None)?)
        .item(&item("image.applyImage", "Apply Image…", None)?)
        .item(&item("image.calculations", "Calculations…", None)?)
        .item(&item("image.trim", "Trim…", None)?)
        .item(&item("image.colorTable", "Color Table…", None)?)
        .separator()
        .item(&item("image.modeRgb", "Mode: RGB Color", None)?)
        .item(&item("image.modeCmyk", "Mode: CMYK Print (Live ICC Proof)", None)?)
        .item(&item("image.modeGray", "Mode: Grayscale", None)?)
        .item(&item("image.modeIndexed", "Mode: Indexed Color…", None)?)
        .separator()
        .item(&item("image.prec8", "Bit Depth: 8-bit/Channel", None)?)
        .item(&item("image.prec16", "Bit Depth: 16-bit/Channel", None)?)
        .item(&item("image.precF16", "Bit Depth: 16-bit Half-Float (HDR / EXR)", None)?)
        .item(&item("image.prec32", "Bit Depth: 32-bit Float Linear (HDR / VFX)", None)?)
        .separator()
        .item(&item("image.colorProfile", "Color Mode, HDR & CMYK Profiles…", None)?)
        .separator()
        .item(&item("image.imageSize", "Image Size…", Some("CmdOrCtrl+Alt+I"))?)
        .item(&item("image.canvasSize", "Canvas Size…", Some("CmdOrCtrl+Alt+C"))?)
        .item(&item("image.cropTool", "Crop Canvas", None)?)
        .separator()
        .item(&item("image.rotateCW", "Rotate 90° Clockwise", None)?)
        .item(&item("image.rotateCCW", "Rotate 90° Counter Clockwise", None)?)
        .item(&item("image.rotate180", "Rotate 180°", None)?)
        .separator()
        .item(&item("image.flipH", "Flip Canvas Horizontal", None)?)
        .item(&item("image.flipV", "Flip Canvas Vertical", None)?)
        .separator()
        .item(&item("image.alignCenter", "Center Active Layer", None)?)
        .build()?;

    let smart_objects = SubmenuBuilder::new(app, "Smart Objects")
        .item(&item("smart.convert", "Convert to Smart Object", None)?)
        .item(&item("layer.placement", "Smart Object Perspective…", None)?)
        .item(&item("layer.smartLink", "Linked Smart Object…", None)?)
        .item(&item("smart.edit", "Edit Contents", None)?)
        .separator()
        .item(&item("smart.shared", "Duplicate Shared Instance", None)?)
        .item(&item("smart.copy", "New Smart Object via Copy", None)?)
        .separator()
        .item(&item("smart.rasterize", "Rasterize Smart Object", None)?)
        .build()?;
    let adjustments = SubmenuBuilder::new(app, "New Adjustment Layer")
        .item(&item("layer.adjCurves", "Curves", None)?)
        .item(&item("layer.mixer", "Channel Mixer…", None)?)
        .item(&item("layer.selective", "Selective Color…", None)?)
        .item(&item("layer.adjLevels", "Levels", None)?)
        .item(&item("layer.adjBrightness", "Brightness / Contrast", None)?)
        .item(&item("layer.adjExposure", "Exposure", None)?)
        .item(&item("layer.adjHueSat", "Hue / Saturation", None)?)
        .item(&item("layer.adjColorBalance", "Color Balance", None)?)
        .item(&item("layer.adjTemperature", "White Balance", None)?)
        .item(&item("layer.adjVibrance", "Vibrance / Saturation", None)?)
        .item(&item("layer.adjBw", "Black & White", None)?)
        .item(&item("layer.adjGradient", "Gradient Map", None)?)
        .item(&item("layer.adjPosterize", "Posterize", None)?)
        .item(&item("layer.adjThreshold", "Threshold", None)?)
        .item(&item("layer.adjInvert", "Invert", None)?)
        .build()?;
    let fill_layers = SubmenuBuilder::new(app, "New Fill Layer")
        .item(&item("fill.solid", "Solid Color…", None)?)
        .item(&item("fill.gradient", "Gradient…", None)?)
        .item(&item("fill.pattern", "Pattern…", None)?)
        .build()?;
    let layer_menu = SubmenuBuilder::new(app, "Layer")
        .item(&smart_objects)
        .item(&item("layer.new", "New Layer", Some("CmdOrCtrl+Shift+N"))?)
        .item(&fill_layers)
        .item(&item("fill.edit", "Edit Fill Layer…", None)?)
        .item(&item("fill.rasterize", "Rasterize Fill Layer", None)?)
        .item(&item("layer.typeStyles", "Character & Paragraph Styles…", None)?)
        .item(&item("layer.unlinkVector", "Unlink Vector Mask", None)?)
        .item(&item("layer.autoAlign", "Auto-Align Layers…", None)?)
        .item(&item("layer.pathType", "Type on Path…", None)?)
        .item(&item("layer.rasterizePathType", "Rasterize Path Type", None)?)
        .item(&item("layer.board", "New Artboard Group…", None)?)
        .item(&item("layer.comps", "Layer Comps…", None)?)
        .item(&adjustments)
        .item(&item("filter.editMask", "Paint Smart Filter Mask…", None)?)
        .item(&item("filter.selectionMask", "Smart Filter Mask from Selection", None)?)
        .separator()
        .item(&item("layer.clippingMask", "Create / Release Clipping Mask", None)?)
        .item(&item("layer.styles", "Layer Styles (fx)…", None)?)
        .separator()
        .item(&item("layer.copyStyle", "Copy Layer Style", None)?)
        .item(&item("layer.pasteStyle", "Paste Layer Style", None)?)
        .item(&item("layer.copyToDocument", "Copy Layers to Document…", None)?)
        .item(&item("layer.group", "Group Layers", None)?)
        .item(&item("layer.ungroup", "Ungroup Layers", None)?)
        .item(&item("layer.duplicate", "Duplicate / Layer via Copy", None)?)
        .item(&item("layer.viaCut", "Layer via Cut", None)?)
        .separator()
        .item(&item("layer.mergeDown", "Merge Down / Selected", None)?)
        .item(&item("layer.mergeVisible", "Merge Visible", None)?)
        .item(&item("layer.stampVisible", "Stamp Visible to New Layer", None)?)
        .item(&item("layer.flatten", "Flatten Image", None)?)
        .separator()
        .item(&item("layer.rasterize", "Rasterize Layer", None)?)
        .item(&item("layer.flipH", "Flip Layer Horizontal", None)?)
        .item(&item("layer.flipV", "Flip Layer Vertical", None)?)
        .item(&item("layer.rotateCW", "Rotate Layer 90° CW", None)?)
        .item(&item("layer.rotateCCW", "Rotate Layer 90° CCW", None)?)
        .separator()
        .item(&item("layer.expandToCanvas", "Expand Layer to Canvas", None)?)
        .item(&item("layer.addMask", "Add Layer Mask", None)?)
        .item(&item("layer.applyMask", "Apply Layer Mask", None)?)
        .item(&item("layer.invertMask", "Invert Layer Mask", None)?)
        .item(&item("layer.addAlpha", "Enable Transparency", None)?)
        .separator()
        .item(&item("layer.delete", "Delete Layer", None)?)
        .build()?;

    let modify_selection = SubmenuBuilder::new(app, "Modify")
        .item(&item("select.grow", "Expand…", None)?)
        .item(&item("select.shrink", "Contract…", None)?)
        .item(&item("select.feather", "Feather…", None)?)
        .item(&item("select.smooth", "Smooth…", None)?)
        .item(&item("select.border", "Border…", None)?)
        .build()?;
    let select_menu = SubmenuBuilder::new(app, "Select")
        .item(&item("select.all", "Select All", None)?)
        .item(&item("select.clear", "Deselect", None)?)
        .item(&item("tool.quickSelection", "Quick Selection Tool", None)?)
        .item(&item("tool.objectSelection", "Object Selection Tool", None)?)
        .item(&item("tool.magneticLasso", "Magnetic Lasso Tool", None)?)
        .item(&item("tool.refineEdge", "Refine Edge Brush", None)?)
        .item(&item("select.refineHair", "Refine Hair", None)?)
        .item(&item("select.quickMask", "Quick Mask (Q)", None)?)
        .item(&item("select.save", "Save Selection…", None)?)
        .item(&item("select.load", "Load Selection…", None)?)
        .item(&item("channel.manage", "Alpha Channels…", None)?)
        .item(&item("select.reselect", "Reselect", Some("CmdOrCtrl+Shift+D"))?)
        .item(&modify_selection)
        .item(&item("select.transform", "Transform Selection…", None)?)
        .item(&item("select.invert", "Invert Selection", None)?)
        .item(&item("select.fromAlpha", "Select Layer Transparency", None)?)
        .separator()
        .item(&item("select.liftToLayer", "Lift Selected Pixels to Layer", None)?)
        .item(&item("select.outline", "Outline Selection", None)?)
        .item(&item("select.maskBackground", "Mask Background", None)?)
        .item(&item("select.subject", "Select Subject / Remove Background (Local Neural)", None)?)
        .item(&item("select.sky", "Select Sky", None)?)
        .item(&item("select.refineEdge", "Select & Mask / Refine Edge…", Some("CmdOrCtrl+Alt+R"))?)
        .item(&item("select.rangeMask", "Luminosity / Hue Range Mask…", None)?)
        .build()?;

    let effects_menu = SubmenuBuilder::new(app, "Filter")
        .item(&item("effect.describe", "Describe an Edit…", None)?)
        .item(&item("effect.stacks", "Filter Stacks…", None)?)
        .item(&item("effect.repeat", "Repeat Last Filter", Some("CmdOrCtrl+F"))?)
        .separator()
        .item(&item("effect.brightness", "Brightness & Contrast…", None)?)
        .item(&item("effect.exposure", "Exposure…", None)?)
        .item(&item("effect.levels", "Levels…", None)?)
        .item(&item("effect.curves", "Curves & Histogram…", None)?)
        .item(&item("effect.hueSat", "Hue & Saturation…", None)?)
        .item(&item("effect.bw", "Black & White…", None)?)
        .item(&item("effect.invert", "Invert Colors", None)?)
        .item(&item("effect.desaturate", "Desaturate", None)?)
        .separator()
        .item(&item("effect.blur", "Gaussian Blur…", None)?)
        .item(&item("effect.motionBlur", "Motion Blur…", None)?)
        .item(&item("effect.unsharp", "Unsharp Mask (Sharpen)…", None)?)
        .item(&item("effect.highPass", "High Pass…", None)?)
        .item(&item("effect.denoise", "Denoise / Median…", None)?)
        .item(&item("effect.minimum", "Minimum…", None)?)
        .item(&item("effect.maximum", "Maximum…", None)?)
        .separator()
        .item(&item("effect.dropshadow", "Drop Shadow…", None)?)
        .item(&item("effect.grain", "Film Grain / Noise…", None)?)
        .item(&item("effect.pixelate", "Pixelate / Mosaic…", None)?)
        .item(&item("effect.lut", "3D LUT Color Grade (.cube)…", None)?)
        .item(&item("effect.visualPresets", "Visual Look Presets Strip…", None)?)
        .item(&item("effect.colorWheels", "3-Way Color Grading Wheels…", None)?)
        .item(&item("effect.developStudio", "Camera RAW & Develop Studio (HSL, Dehaze, HDR)…", None)?)
        .item(&item("effect.channelsStudio", "Channels, CMYK Prepress & Blend-If Studio…", None)?)
        .item(&item("effect.autoEnhance", "ML Auto-Enhance (Cross-Platform)", None)?)
        .item(&item("effect.superRes", "Super Resolution (2×/4×) & Match Color…", None)?)
        .item(&item("effect.portraitRetouch", "Smart Portrait & Face Landmarks Retouch…", None)?)
        .item(&item("effect.ocrText", "OCR De-Rasterize Text → Editable Layers", None)?)
        .item(&item("effect.explodeLayers", "Explode Flat Image into Layers (BG + Sky + Subject + Text)", None)?)
        .item(&item("effect.proceduralStudio", "Mesh Gradient & Halftone / Risograph Print Studio…", None)?)
        .item(&item("effect.textWarp", "Text Warp & Curved Path Type Studio…", None)?)
        .item(&item("effect.relight3d", "Real-Time 3D WebGL2 Relighting Rig…", None)?)
        .item(&item("effect.nodeGraph", "Visual Node-Graph Compositor & AI Pipeline…", None)?)
        .item(&item("effect.vectorPathfinder", "Bézier Vector Boolean Pathfinder & SVG Studio…", None)?)
        .item(&item("effect.smartMockup", "Live Smart-Object Perspective Mockup Studio…", None)?)
        .item(&item("effect.brandKit", "Brand Kit, Design Tokens & AI Style-Lock…", None)?)
        .item(&item("effect.creativeFx", "Pro Creative FX Suite & Custom Plugin Sandbox…", None)?)
        .item(&item("effect.freqSep", "Frequency Separation (Portrait Retouch)", None)?)
        .item(&item("effect.face", "Face-Aware Liquify…", None)?)
        .item(&item("effect.liquify", "Liquify Persona (WebGL2)…", Some("CmdOrCtrl+Shift+X"))?)
        .item(&item("effect.pin", "Puppet Warp…", None)?)
        .item(&item("effect.plane", "Vanishing Point…", None)?)
        .item(&item("effect.meshWarp", "Perspective & Bézier Mesh Warp…", None)?)
        .item(&item("effect.depthStudio", "3D Depth Studio (Optical Bokeh, Fog & Relighting)…", None)?)
        .separator()
        .item(&item("effect.copilot", "NeuralChroma Vision-LLM Art Director & Copilot…", Some("CmdOrCtrl+Shift+P"))?)
        .item(&item("effect.autoPolish", "Autonomous Iterative Auto-Polish Loop…", None)?)
        .item(&item("effect.variants", "A/B Visual Variant Contact Sheet…", None)?)
        .item(&item("effect.agentHub", "Agent Hub, Local MCP Server & Skills…", None)?)
        .item(&item("effect.voiceStudio", "Push-to-Talk Voice Studio", Some("CmdOrCtrl+Shift+V"))?)
        .item(&item("effect.provenance", "Edit & AI Provenance Ledger (JSON)…", None)?)
        .separator()
        .item(&item("effect.liveSketch", "Live AI Sketch / ControlNet Layer", None)?)
        .item(&item("effect.inlineAi", "Inline Generative Fill…", None)?)
        .item(&item("effect.mcp", "AI & MCP Studio…", None)?)
        .item(&item("effect.assist", "Local ComfyUI Repair…", None)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&item("view.fit", "Zoom to Fit", Some("CmdOrCtrl+0"))?)
        .item(&item("view.actual", "Actual Size (100%)", Some("CmdOrCtrl+1"))?)
        .separator()
        .item(&item("view.rulers", "Show / Hide Rulers", Some("CmdOrCtrl+R"))?)
        .item(&item("view.clearGuides", "Clear All Guides", None)?)
        .separator()
        .item(&item("view.histogram", "Live RGB Histogram & Scopes", None)?)
        .item(&item("view.clipping", "Show Shadow / Highlight Clipping Warnings", None)?)
        .item(&item("view.gamutWarn", "Show CMYK Out-of-Gamut Neon Warning", None)?)
        .item(&item("view.layerBoundary", "Show Layer Boundary", None)?)
        .item(&item("view.hdrHud", "Toggle HDR Display EV Exposure Preview", None)?)
        .item(&item("view.splitCompare", "Split-Screen Before / After Wipe", None)?)
        .item(&item("view.rotateCW", "Rotate Canvas View +15° (⌥])", None)?)
        .item(&item("view.rotateCCW", "Rotate Canvas View -15° (⌥[)", None)?)
        .item(&item("view.mirror", "Mirror Canvas View Horizontally", None)?)
        .item(&item("view.wrapAround", "Seamless 3×3 Wrap-Around Tiling", None)?)
        .item(&item("paint.define", "Define Brush & Export ABR…", None)?)
        .item(&item("paint.mixer", "Mixer Brush", None)?)
        .item(&item("paint.brushLibrary", "Brush Library…", None)?)
        .item(&item("paint.radialPalette", "Krita Radial Brush Palette (Shift+Q)", None)?)
        .item(&item("paint.symmetryVertical", "Symmetry: Vertical Mirror", None)?)
        .item(&item("paint.symmetryQuad", "Symmetry: 4-Way Quad", None)?)
        .item(&item("paint.symmetryRadial8", "Symmetry: 8-Axis Mandala", None)?)
        .item(&item("paint.symmetryOff", "Symmetry: Off", None)?)
        .item(&item("view.resetRotation", "Reset View Rotation & Mirror (⌥0)", None)?)
        .separator()
        .item(&item("view.resetWorkspace", "Reset Workspace & Panels", None)?)
        .item(&item("view.agentMode", "Agent Computer-Use & Set-of-Mark Mode", Some("CmdOrCtrl+Shift+A"))?)
        .item(&item("view.toggleDensity", "Toggle Compact Pro Mode", None)?)
        .item(&item("view.focus", "Toggle Focus Mode", None)?)
        .item(&item("view.backdrop", "Cycle Inspection Backdrop", None)?)
        .item(&item("view.theme", "Cycle Appearance Theme", None)?)
        .item(&item("view.locale", "Cycle Language", None)?)
        .item(&item("view.metrics", "Toggle Live Telemetry", None)?)
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&item("help.manual", "NeuralChroma Complete Manual (18 Chapters & Index)…", Some("F1"))?)
        .separator()
        .item(&item("help.reportBug", "Report a Bug / Send Feedback…", None)?)
        .item(&item("help.checkUpdates", "Check for Updates…", None)?)
        .item(&item("help.about", "About NeuralChroma (GNU GPLv3)", None)?)
        .item(&item("help.shortcuts", "Keyboard Shortcuts & Accessibility", None)?)
        .item(&item("help.diagnostics", "Diagnostics & Engine Inventory", None)?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &image_menu,
            &layer_menu,
            &select_menu,
            &effects_menu,
            &view_menu,
            &help_menu,
        ])
        .build()
}

pub fn run_mcp_stdio_bridge() {
    agent_server::run_stdio_mcp_bridge();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Ok(res_dir) = app.path().resource_dir() {
                worker::set_resource_dir(res_dir);
            }
            if let Ok(menu) = build_studio_menu(app.handle()) {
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
        .build(tauri::generate_context!())
        .expect("error while building NeuralChroma Tauri application");

    app.run(|app_handle, event| {
        // ExitRequested may still be vetoed by the document guards below.
        if let tauri::RunEvent::Exit = &event {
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
mod m3_recovery_rehearsal {
    use super::*;
    use std::fs;
    use worker::{default_fixtures, locate_worker_binary};

    #[test]
    fn recovery_rehearsal_survives_sigkill_without_touching_original() {
        let bin = locate_worker_binary().expect("gimp-next-worker must be built");
        assert!(bin.is_file());
        let fixtures = default_fixtures();
        let orig_bytes = fs::read(&fixtures.f0_path).expect("read original f0.xcf");
        let orig_sha = recovery::sha256_hex(&orig_bytes);

        let cfg_dir = std::env::temp_dir().join("gimp-next-m3-recovery-rehearsal");
        let _ = fs::remove_dir_all(&cfg_dir);

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker #1");

        // 1. Open F0 and apply a real edit (rename Subject -> SubjectEdited)
        let (opened, _, _) = host
            .request(
                "document.open",
                None,
                None,
                None,
                json!({ "path": fixtures.f0_path }),
            )
            .expect("open f0");
        let doc_id = opened["data"]["snapshot"]["document"]
            .as_str()
            .unwrap()
            .to_string();
        let inc = opened["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let subj_id = opened["data"]["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == "Subject")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let (renamed, _, _) = host
            .request(
                "layer.rename",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": subj_id, "name": "RecoveredSubject" }),
            )
            .expect("rename");
        assert_eq!(renamed["ok"], true);
        let rev = renamed["data"]["snapshot"]["revision"].as_u64().unwrap();

        // 2. Write verified recovery checkpoint into private recovery storage
        let cp_path = recovery::next_checkpoint_path(&cfg_dir, "f0-rehearsal", 0).expect("cp path");
        let session = host.session_id().unwrap().to_owned();
        let stale = host.request_bound("document.saveCopy", Some(&session), Some(&doc_id), Some(inc),
            None, json!({"destPath":cp_path,"expectedRevision":rev + 1})).unwrap().0;
        assert_eq!(stale["error"]["code"], "STALE_REVISION");
        assert!(!cp_path.exists());
        let (saved, _, _) = host
            .request_bound(
                "document.saveCopy",
                Some(&session),
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": cp_path.display().to_string(), "compact": true }),
            )
            .expect("save recovery checkpoint");
        assert_eq!(saved["ok"], true);

        // The UI queued this checkpoint with stale metadata.
        let (saved_rev, width, height) = checkpoint_metadata(&saved, &session, 0, 1, 1).unwrap();
        assert_eq!(saved_rev, rev);
        assert_eq!(width, renamed["data"]["snapshot"]["width"]);
        assert_eq!(height, renamed["data"]["snapshot"]["height"]);
        assert!(checkpoint_metadata(&saved, "other-session", rev, width, height).is_err());
        let rec = record_checkpoint(
            &cfg_dir,
            "f0-rehearsal".into(),
            "f0.xcf".into(),
            fixtures.f0_path.clone(),
            saved_rev,
            width,
            height,
            &cp_path,
            None,
        )
        .expect("record manifest");
        assert_eq!(rec.revision, rev);

        // 3. Abrupt crash (shutdown / restart fresh worker)
        host.shutdown();
        host.restart().expect("spawn worker #2 after crash");

        // 4. Discover recoverable snapshot on startup, reopen recovered copy, verify edit survived
        let found = list_recoverable(&cfg_dir);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].doc_key, "f0-rehearsal");

        let (reopened, _, _) = host
            .request(
                "document.open",
                None,
                None,
                None,
                json!({ "path": found[0].checkpoint_path }),
            )
            .expect("open recovered copy");
        assert_eq!(reopened["ok"], true);
        let has_recovered_layer = reopened["data"]["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["name"] == "RecoveredSubject");
        assert!(has_recovered_layer, "recovered copy missing edited layer");

        // 5. Confirm original f0.xcf remained byte-identical throughout
        let after_sha = recovery::sha256_hex(&fs::read(&fixtures.f0_path).unwrap());
        assert_eq!(orig_sha, after_sha);

        recovery::discard_doc(&cfg_dir, "f0-rehearsal").expect("discard");
        assert!(list_recoverable(&cfg_dir).is_empty());
        host.shutdown();
        let _ = fs::remove_dir_all(&cfg_dir);
    }

    #[test]
    fn m3_host_w1_live_text_selection_and_export_roundtrip() {
        let work_dir = std::env::temp_dir().join("gimp-next-m3-host-w1");
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(&work_dir).expect("create work dir");

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        // Create document, draw selection, mask background, create & edit live text, resize + DPI, export PNG & JPEG, re-import PNG
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({
                    "name": "W1HostTest",
                    "width": 320,
                    "height": 240,
                    "background": "white",
                    "resolutionX": 300.0,
                    "resolutionY": 300.0
                }),
            )
            .expect("create doc");
        assert_eq!(created["ok"], true, "create failed: {created}");
        let doc_id = created["data"]["snapshot"]["document"]
            .as_str()
            .unwrap()
            .to_string();
        let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let base_layer_id = created["data"]["snapshot"]["layers"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();

        let (sel, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 0, "y": 0, "width": 80, "height": 240, "mode": "replace" }),
            )
            .expect("select.rect");
        assert_eq!(sel["ok"], true);
        assert_eq!(sel["data"]["snapshot"]["selection"]["empty"], false);

        let (masked, _, _) = host
            .request(
                "select.maskBackground",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": base_layer_id }),
            )
            .expect("select.maskBackground");
        assert_eq!(masked["ok"], true, "maskBackground failed: {masked}");
        assert_eq!(masked["data"]["snapshot"]["selection"]["empty"], true);
        assert_eq!(masked["data"]["snapshot"]["layers"][0]["hasMask"], true);

        let (txt, _, _) = host
            .request(
                "text.create",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "content": "Host Title", "fontSize": 32.0, "colorHex": "#112233", "x": 20, "y": 24 }),
            )
            .expect("text.create");
        assert_eq!(txt["ok"], true, "text.create failed: {txt}");
        let text_id = txt["data"]["layerId"].as_str().unwrap().to_string();

        let (upd, _, _) = host
            .request(
                "text.update",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": text_id, "content": "Updated Title", "fontSize": 36.0 }),
            )
            .expect("text.update");
        assert_eq!(upd["ok"], true, "text.update failed: {upd}");
        assert_eq!(upd["data"]["snapshot"]["layers"][0]["text"]["content"], "Updated Title");

        let (resized, _, _) = host
            .request(
                "image.resizeCanvas",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "width": 400, "height": 300 }),
            )
            .expect("image.resizeCanvas");
        assert_eq!(resized["ok"], true);
        assert_eq!(resized["data"]["snapshot"]["width"], 400);

        let (res, _, _) = host
            .request(
                "image.setResolution",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "resolutionX": 150.0, "resolutionY": 150.0 }),
            )
            .expect("image.setResolution");
        assert_eq!(res["ok"], true);
        assert_eq!(res["data"]["snapshot"]["resolutionX"], 150.0);

        let png_path = work_dir.join("out.png");
        let (exp_png, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": png_path.display().to_string(), "format": "png", "bitDepth": 8 }),
            )
            .expect("export png");
        assert_eq!(exp_png["ok"], true, "export png failed: {exp_png}");
        assert_eq!(exp_png["data"]["hasAlpha"], true);
        assert!(png_path.is_file());

        let jpg_path = work_dir.join("out.jpg");
        let (exp_jpg, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": jpg_path.display().to_string(), "format": "jpeg", "quality": 90, "matteHex": "#204060" }),
            )
            .expect("export jpg");
        assert_eq!(exp_jpg["ok"], true, "export jpg failed: {exp_jpg}");
        assert_eq!(exp_jpg["data"]["hasAlpha"], false);
        assert!(jpg_path.is_file());

        // Re-import exported PNG via document.importImage
        let (imp, _, _) = host
            .request(
                "document.importImage",
                None,
                None,
                None,
                json!({ "path": png_path.display().to_string() }),
            )
            .expect("import png");
        assert_eq!(imp["ok"], true, "import png failed: {imp}");
        assert_eq!(imp["data"]["snapshot"]["imported"], true);
        assert_eq!(imp["data"]["snapshot"]["width"], 400);
        assert_eq!(imp["data"]["snapshot"]["height"], 300);

        host.shutdown();
        let _ = fs::remove_dir_all(&work_dir);
    }

    #[test]
    fn m4_host_alpha_tools_effects_and_protected_save() {
        let fixtures = default_fixtures();
        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        // 1. A13 + W6: Open f0-missing-op.xcf -> protectedOpen == true -> document.save blocked with PROTECTED_DOCUMENT
        let (prot, _, _) = host
            .request(
                "document.open",
                None,
                None,
                None,
                json!({ "path": fixtures.f0_missing_op_path }),
            )
            .expect("open missing-op");
        assert_eq!(prot["ok"], true);
        let pdoc = prot["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let pinc = prot["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        assert_eq!(prot["data"]["snapshot"]["compatibility"]["protectedOpen"], true);
        assert_eq!(prot["data"]["snapshot"]["compatibility"]["canDisplayFaithfully"], false);

        let (save_rej, _, _) = host
            .request("document.save", Some(&pdoc), Some(pinc), None, json!({}))
            .expect("blocked save");
        assert_eq!(save_rej["ok"], false);
        assert_eq!(save_rej["error"]["code"], "PROTECTED_DOCUMENT");

        let _ = host.request("document.close", Some(&pdoc), Some(pinc), None, json!({}));

        // 2. Create opaque doc -> sample -> crop -> live exposure -> eraser NO_ALPHA_CHANNEL -> addAlpha -> eraser succeeds
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "M4Host", "width": 200, "height": 160, "background": "#2060c0" }),
            )
            .expect("create");
        assert_eq!(created["ok"], true);
        let doc_id = created["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let layer_id = created["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();

        let (sample, _, _) = host
            .request(
                "color.sample",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 50, "y": 50, "scope": "merged", "radius": 1 }),
            )
            .expect("color.sample");
        assert_eq!(sample["ok"], true, "color.sample failed: {sample}");
        assert_eq!(sample["data"]["srgbHex"], "#2060c0");

        let (cropped, _, _) = host
            .request(
                "image.crop",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 20, "y": 20, "width": 120, "height": 100, "deletePixels": false }),
            )
            .expect("crop");
        assert_eq!(cropped["ok"], true, "crop failed: {cropped}");
        assert_eq!(cropped["data"]["snapshot"]["width"], 120);
        assert_eq!(cropped["data"]["snapshot"]["height"], 100);

        let (prev, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "layerId": layer_id,
                    "operation": "gegl:exposure",
                    "name": "Exposure",
                    "properties": { "exposure": 0.75, "blackLevel": 0.0 }
                }),
            )
            .expect("exposure preview");
        assert_eq!(prev["ok"], true, "exposure preview failed: {prev}");
        let pid = prev["data"]["previewId"].as_str().unwrap().to_string();
        let (committed, _, _) = host
            .request(
                "filter.commitLive",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "previewId": pid }),
            )
            .expect("commit exposure");
        assert_eq!(committed["ok"], true);
        assert_eq!(
            committed["data"]["snapshot"]["layers"][0]["filters"][0]["operation"],
            "gegl:exposure"
        );

        let (add_a, _, _) = host
            .request(
                "layer.addAlpha",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id }),
            )
            .expect("addAlpha");
        assert_eq!(add_a["ok"], true);

        let (er_begin, _, _) = host
            .request(
                "paint.begin",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "tool": "eraser",
                    "layerId": layer_id,
                    "component": "layer",
                    "brushSize": 16,
                    "hardness": 1.0,
                    "pressureToOpacity": false,
                    "coords": { "x": 40, "y": 40, "pressure": 1.0 }
                }),
            )
            .expect("eraser begin");
        assert_eq!(er_begin["ok"], true, "eraser failed: {er_begin}");
        let sid = er_begin["data"]["strokeId"].as_str().unwrap().to_string();
        let (er_commit, _, _) = host
            .request("paint.commit", Some(&doc_id), Some(inc), None, json!({ "strokeId": sid }))
            .expect("eraser commit");
        assert_eq!(er_commit["ok"], true);

        host.shutdown();
    }

    #[test]
    fn m5_host_curves_recipes_linked_and_paths() {
        let work_dir = std::env::temp_dir().join("gimp-next-m5-host-e2e");
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(&work_dir).expect("mkdir");

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "M5Host", "width": 64, "height": 64, "background": "#4080c0", "precision": "u16-non-linear" }),
            )
            .expect("create");
        assert_eq!(created["ok"], true);
        let doc_id = created["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let layer_id = created["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();

        // 1. Histogram + Live Curves (W2)
        let (hist, _, _) = host
            .request(
                "image.histogram",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "scope": "merged", "bins": 64 }),
            )
            .expect("histogram");
        assert_eq!(hist["ok"], true, "histogram failed: {hist}");
        assert_eq!(hist["data"]["bins"], 64);

        let (c_prev, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "layerId": layer_id,
                    "operation": "gimp:curves",
                    "name": "Curves",
                    "properties": { "channel": "value", "points": [[0.0, 0.0], [0.5, 0.7], [1.0, 1.0]] }
                }),
            )
            .expect("curves preview");
        assert_eq!(c_prev["ok"], true, "curves preview failed: {c_prev}");
        let c_pid = c_prev["data"]["previewId"].as_str().unwrap().to_string();
        let (c_commit, _, _) = host
            .request("filter.commitLive", Some(&doc_id), Some(inc), None, json!({ "previewId": c_pid }))
            .expect("curves commit");
        assert_eq!(c_commit["ok"], true);
        assert_eq!(c_commit["data"]["snapshot"]["layers"][0]["filters"][0]["operation"], "gimp:curves");

        // 2. Export 16-bit TIFF + Export Recipe (W3/A06)
        let tiff_path = work_dir.join("out16.tiff");
        let (exp_tif, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": tiff_path.display().to_string(), "format": "tiff", "bitDepth": 16 }),
            )
            .expect("export tiff");
        assert_eq!(exp_tif["ok"], true, "export tiff failed: {exp_tif}");
        assert!(tiff_path.is_file());

        let out1 = work_dir.join("r1.png");
        let out2 = work_dir.join("r2.png");
        let (rec_ok, _, _) = host
            .request(
                "export.recipeRun",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "source": { "kind": "layer", "layerId": layer_id },
                    "bounds": { "mode": "fixed", "x": 0, "y": 0, "width": 32, "height": 32 },
                    "sampling": "nearest",
                    "outputs": [
                        { "scale": 1.0, "destPath": out1.display().to_string(), "format": "png" },
                        { "scale": 2.0, "destPath": out2.display().to_string(), "format": "png" }
                    ]
                }),
            )
            .expect("recipeRun");
        assert_eq!(rec_ok["ok"], true, "recipeRun failed: {rec_ok}");
        assert!(out1.is_file() && out2.is_file());

        // Missing target must fail with MISSING_TARGET (A06)
        let (rec_miss, _, _) = host
            .request(
                "export.recipeRun",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "source": { "kind": "group", "layerId": "layer-99999" },
                    "outputs": [
                        { "scale": 1.0, "destPath": work_dir.join("never.png").display().to_string(), "format": "png" }
                    ]
                }),
            )
            .expect("missing recipeRun");
        assert_eq!(rec_miss["ok"], false);
        assert_eq!(rec_miss["error"]["code"], "MISSING_TARGET");

        // 3. Retained Link Layer (A04) + Vector Path
        let (placed, _, _) = host
            .request(
                "layer.placeLinked",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "path": out1.display().to_string(), "name": "LinkedAsset", "x": 4, "y": 4 }),
            )
            .expect("placeLinked");
        assert_eq!(placed["ok"], true, "placeLinked failed: {placed}");
        let link_id = placed["data"]["layerId"].as_str().unwrap().to_string();
        let (scaled, _, _) = host
            .request(
                "layer.setTransform",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": link_id, "scaleX": 0.2, "scaleY": 0.2 }),
            )
            .expect("setTransform");
        assert_eq!(scaled["ok"], true);

        let (pth, _, _) = host
            .request(
                "path.create",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "name": "Box",
                    "points": [{ "x": 8, "y": 8 }, { "x": 48, "y": 8 }, { "x": 48, "y": 48 }],
                    "closed": true
                }),
            )
            .expect("path.create");
        assert_eq!(pth["ok"], true, "path.create failed: {pth}");
        let pid = pth["data"]["pathId"].as_str().unwrap().to_string();
        let (p2s, _, _) = host
            .request("path.toSelection", Some(&doc_id), Some(inc), None, json!({ "pathId": pid }))
            .expect("path.toSelection");
        assert_eq!(p2s["ok"], true);
        assert_eq!(p2s["data"]["snapshot"]["selection"]["empty"], false);

        host.shutdown();
        let _ = fs::remove_dir_all(&work_dir);
    }

    #[test]
    fn m6_a12_full_loopback_tab_switch_deleted_source_and_offline_redo() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::thread;
        use std::time::{Duration, Instant};

        let work_dir = std::env::temp_dir().join("gimp-next-m6-a12-e2e");
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(&work_dir).expect("mkdir");

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        // Create Tab 1 (16-bit photo with Subject layer) and Tab 2 (for tab-switch check)
        let (d1, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Photo16", "width": 64, "height": 64, "precision": "u16-non-linear", "background": "white" }),
            )
            .expect("create doc1");
        let doc1 = d1["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let inc1 = d1["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let (subj, _, _) = host
            .request("layer.create", Some(&doc1), Some(inc1), None, json!({ "name": "Subject", "fill": "white" }))
            .expect("subject layer");
        let subj_id = subj["data"]["layerId"].as_str().unwrap().to_string();

        let (d2, _, _) = host
            .request("document.create", None, None, None, json!({ "name": "OtherTab", "width": 32, "height": 32 }))
            .expect("create doc2");
        let doc2 = d2["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let inc2 = d2["data"]["snapshot"]["incarnation"].as_u64().unwrap();

        // Select repair region on Tab 1 and capture patch + mask
        let _ = host
            .request(
                "select.rect",
                Some(&doc1),
                Some(inc1),
                None,
                json!({ "x": 16, "y": 16, "width": 32, "height": 32, "mode": "replace" }),
            )
            .expect("select");

        let mgr = AssistJobManager::new();
        let (job_id, crop_path, mask_path) = mgr.prepare_capture_paths(&work_dir).unwrap();
        let (cap, _, _) = host
            .request(
                "assist.capturePatch",
                Some(&doc1),
                Some(inc1),
                None,
                json!({
                    "cropPath": crop_path.display().to_string(),
                    "maskPath": mask_path.display().to_string(),
                    "scope": "merged",
                    "padding": 8
                }),
            )
            .expect("capturePatch");
        assert_eq!(cap["ok"], true, "capturePatch failed: {cap}");
        assert_eq!(cap["data"]["convertedTo8BitSrgb"], true);
        let src_rev = cap["data"]["revision"].as_u64().unwrap();
        let bx = cap["data"]["bounds"]["x"].as_i64().unwrap() as i32;
        let by = cap["data"]["bounds"]["y"].as_i64().unwrap() as i32;
        let bw = cap["data"]["bounds"]["width"].as_i64().unwrap() as i32;
        let bh = cap["data"]["bounds"]["height"].as_i64().unwrap() as i32;

        // Spawn local loopback ComfyUI server returning the captured PNG bytes as a valid 48x48 candidate
        let cand_png = fs::read(&crop_path).expect("read captured 48x48 png");
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().unwrap().port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_srv = Arc::clone(&stop);
        let srv_handle = thread::spawn(move || {
            let _ = listener.set_nonblocking(true);
            while !stop_srv.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut s, _)) => {
                        let _ = s.set_nonblocking(false);
                        let mut buf = vec![0u8; 65536];
                        let n = s.read(&mut buf).unwrap_or(0);
                        let req = String::from_utf8_lossy(&buf[..n]);
                        let first = req.lines().next().unwrap_or("");
                        let (ct, body): (&str, Vec<u8>) = if first.starts_with("POST /upload/image") {
                            ("application/json", br#"{"name":"in.png"}"#.to_vec())
                        } else if first.starts_with("POST /prompt") {
                            ("application/json", br#"{"prompt_id":"a12-job"}"#.to_vec())
                        } else if first.starts_with("GET /history/a12-job") {
                            ("application/json", br#"{"a12-job":{"outputs":{"1":{"images":[{"filename":"out.png","subfolder":"","type":"output"}]}}}}"#.to_vec())
                        } else {
                            ("image/png", cand_png.clone())
                        };
                        let hdr = format!("HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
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
            max_output_count: 1,
            timeout_seconds: 10,
            ..AssistConfig::default()
        };
        mgr.start_job(
            &work_dir,
            &cfg,
            job_id.clone(),
            host.session_id().unwrap().to_owned(),
            doc1.clone(),
            inc1,
            src_rev,
            Some(subj_id.clone()),
            CapturedBounds { x: bx, y: by, width: bw, height: bh },
            crop_path.clone(),
            mask_path.clone(),
            cap["data"]["patchSha256"].as_str().unwrap().to_string(),
            true,
            "repair".into(),
            7,
        )
        .expect("start loopback job");

        // A12: While job runs, switch to Tab 2 AND delete Subject source on Tab 1!
        let _ = host.request("layer.create", Some(&doc2), Some(inc2), None, json!({ "name": "Tab2Work" }));
        let _ = host.request("layer.delete", Some(&doc1), Some(inc1), None, json!({ "layerId": subj_id }));

        let deadline = Instant::now() + Duration::from_secs(5);
        let done_job = loop {
            let j = mgr.get_job(&job_id).unwrap();
            if j.state == "completed" {
                break j;
            }
            assert!(j.state != "failed", "job failed: {:?}", j.error);
            assert!(Instant::now() < deadline, "job timeout");
            thread::sleep(Duration::from_millis(20));
        };
        // Shut down provider completely -> 100% OFFLINE from here on!
        stop.store(true, Ordering::SeqCst);
        let _ = srv_handle.join();

        // A12: Verify ZERO automatic write happened, and stale revision requires explicit placement!
        let (stale_rej, _, _) = host
            .request(
                "assist.insertCandidate",
                Some(&doc1),
                Some(inc1),
                None,
                json!({
                    "candidatePath": done_job.candidates[0].path,
                    "maskPath": done_job.mask_path,
                    "x": bx, "y": by, "width": bw, "height": bh,
                    "name": "A12 Repair",
                    "sourceLayerId": subj_id,
                    "expectedRevision": src_rev,
                    "allowStalePlacement": false
                }),
            )
            .expect("stale alignment check");
        assert_eq!(stale_rej["ok"], false);
        assert_eq!(stale_rej["error"]["code"], "STALE_ALIGNMENT");

        // User explicitly accepts reviewed candidate offline -> succeeds in 1 undo step!
        let (acc, _, _) = host
            .request(
                "assist.insertCandidate",
                Some(&doc1),
                Some(inc1),
                None,
                json!({
                    "candidatePath": done_job.candidates[0].path,
                    "maskPath": done_job.mask_path,
                    "x": bx, "y": by, "width": bw, "height": bh,
                    "name": "A12 Repair",
                    "sourceLayerId": subj_id,
                    "expectedRevision": src_rev,
                    "allowStalePlacement": true
                }),
            )
            .expect("accept candidate");
        assert_eq!(acc["ok"], true, "accept failed: {acc}");
        assert_eq!(acc["data"]["placedAboveDeletedSource"], true);

        // Discard provider temp files -> undo & redo MUST work 100% offline!
        mgr.discard_job(&work_dir, &job_id).unwrap();
        let (u, _, _) = host.request("history.undo", Some(&doc1), Some(inc1), None, json!({})).unwrap();
        assert_eq!(u["ok"], true);
        let (r, _, _) = host.request("history.redo", Some(&doc1), Some(inc1), None, json!({})).unwrap();
        assert_eq!(r["ok"], true);
        assert!(r["data"]["snapshot"]["layers"].as_array().unwrap().iter().any(|l| l["name"] == "A12 Repair"));

        host.shutdown();
        let _ = fs::remove_dir_all(&work_dir);
    }

    #[test]
    fn m7_host_inventory_commands_dry_run_and_batch_export() {
        let work_dir = std::env::temp_dir().join("gimp-next-m7-host-e2e");
        let _ = fs::remove_dir_all(&work_dir);
        let out_dir = work_dir.join("out");
        fs::create_dir_all(&out_dir).expect("mkdir");
        let fixtures = default_fixtures();

        let worker = WorkerHost::new();
        let state = AppState {
            uncertain_docs: worker.uncertain_docs.clone(),
            worker: Arc::new(Mutex::new(worker)),
            assist: AssistJobManager::new(),
            mcp: McpManager::new(),
            mcp_oauth: McpOAuthManager::new(),
            batch: BatchCoordinator::new(),
            safe_mode: Mutex::new(None),
            agent: Arc::new(agent_server::AgentServerManager::new()),
            startup_open_paths: Mutex::new(Vec::new()),
            dirty_docs_count: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            _instance_lock: Mutex::new(None),
        };
        {
            let mut h = state.worker.lock().unwrap();
            h.restart().expect("spawn worker");
            let (inv, _, _) = h.request("session.inventory", None, None, None, json!({})).expect("inv");
            assert_eq!(inv["ok"], true, "inventory failed: {inv}");
            assert_eq!(inv["data"]["gtkLinked"], false);
            assert!(inv["data"]["totalGeglOperations"].as_u64().unwrap() > 50);

            let (cmds, _, _) = h.request("session.commands", None, None, None, json!({})).expect("cmds");
            assert_eq!(cmds["ok"], true, "commands failed: {cmds}");
            assert!(cmds["data"]["count"].as_u64().unwrap() >= 84);
        }

        // Dry run on f0.xcf + missing-op XCF -> zero files written, accurate dimensions & warnings
        let cfg = BatchConfig {
            inputs: vec![fixtures.f0_path.clone(), fixtures.f0_missing_op_path.clone()],
            output_dir: out_dir.display().to_string(),
            max_long_edge: 800,
            format: "jpeg".into(),
            quality: 90,
            matte_hex: "#ffffff".into(),
            allow_overwrite: false,
        };
        let dry = execute_batch_internal(&state, &cfg, true).expect("dry run");
        assert!(dry.dry_run);
        assert_eq!(dry.ready_or_completed, 2);
        assert_eq!(dry.items[0].out_width, Some(800));
        assert_eq!(dry.items[0].out_height, Some(600));
        assert!(!dry.items[1].warnings.is_empty());
        assert!(!out_dir.join("f0.jpg").exists(), "dry run must write zero files");

        // Real batch run -> writes both JPEGs cleanly
        let ran = execute_batch_internal(&state, &cfg, false).expect("real run");
        assert!(!ran.dry_run && !ran.canceled);
        assert_eq!(ran.ready_or_completed, 2);
        assert!(out_dir.join("f0.jpg").is_file());
        assert!(out_dir.join("f0-missing-op.jpg").is_file());

        // Second run with allow_overwrite=false -> both blocked cleanly!
        let blocked = execute_batch_internal(&state, &cfg, false).expect("overwrite block");
        assert_eq!(blocked.overwrite_blocked, 2);
        assert_eq!(blocked.ready_or_completed, 0);

        // Pre-canceled run on a fresh directory -> cancels cleanly without writing any files
        let cancel_dir = work_dir.join("out-cancel");
        fs::create_dir_all(&cancel_dir).expect("mkdir cancel");
        let cancel_cfg = BatchConfig {
            output_dir: cancel_dir.display().to_string(),
            ..cfg.clone()
        };
        let state_arc = std::sync::Arc::new(state);
        let s_cancel = std::sync::Arc::clone(&state_arc);
        let cancel_thread = std::thread::spawn(move || {
            // Brief yield so item 1 begins and cancel triggers before remaining items
            std::thread::sleep(std::time::Duration::from_millis(5));
            s_cancel.batch.cancel();
        });
        let mid_cancel = execute_batch_internal(&state_arc, &cancel_cfg, false).expect("mid-cancel run");
        let _ = cancel_thread.join();
        assert!(
            mid_cancel.ready_or_completed + mid_cancel.skipped == 2,
            "every item must be either completed or cleanly skipped: {mid_cancel:?}"
        );
        // Zero temporary artifacts left behind in cancel_dir
        let leftover_tmp: Vec<_> = fs::read_dir(&cancel_dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmp.is_empty(), "leftover tmp files: {leftover_tmp:?}");

        state_arc.worker.lock().unwrap().shutdown();
        let _ = fs::remove_dir_all(&work_dir);
    }

    #[test]
    fn host_saved_alpha_channels_roundtrip_at_native_depth() {
        let work = std::env::temp_dir().join(unique_work_stem("nc-saved-channels"));
        fs::create_dir_all(&work).unwrap();
        let mut host = WorkerHost::new();
        host.restart().unwrap();
        for (depth, psb) in [(8u32, false), (16, true)] {
            let (created, _, _) = host.request("document.create", None, None, None,
                json!({"width":41,"height":37,"background":"transparent"})).unwrap();
            let doc = created["data"]["document"].as_str().unwrap();
            let inc = created["data"]["incarnation"].as_u64().unwrap();
            let run = |host: &mut WorkerHost, cmd, args| {
                let (env, pixels, _) = host.request(cmd, Some(doc), Some(inc), None, args).unwrap();
                assert_eq!(env["ok"], true, "{cmd}: {env}");
                (env["data"].clone(), pixels)
            };
            if depth == 16 {
                run(&mut host, "image.convertPrecision", json!({"precision":"u16"}));
            }
            run(&mut host, "select.ellipse", json!({"x":4,"y":5,"width":29,"height":22,"feather":2}));
            let view = |id: &str| json!({"x":0,"y":0,"width":41,"height":37,"bitDepth":depth,
                "maskView":{"channelId":id,"opacity":1,"grayscale":true}});
            let (_, expected) = run(&mut host, "projection.readRect", view("selection"));
            run(&mut host, "select.save", json!({"name":"Café Ω"}));
            run(&mut host, "channel.manage", json!({"action":"create","name":"Empty"}));
            run(&mut host, "select.clear", json!({}));
            let file = work.join(if psb { "saved.psb" } else { "saved.psd" });
            let session = host.session_id().unwrap().to_owned();
            let worker = Mutex::new(host);
            export_document_psd_internal(&worker, doc, inc, &session, &file, psb, Some(depth),
                &work, &unique_work_stem("export")).unwrap();
            host = worker.into_inner().unwrap();
            let imported = formats::prepare_external_import(&file, &work).unwrap();
            let names: Vec<_> = imported.alpha_channels.iter().map(|a| a.name.as_str()).collect();
            assert_eq!(names, ["Empty", "Café Ω"], "{:?}", imported.warnings);
            let (restored, _) = run(&mut host, "channel.fromPng",
                json!({"name":"Reloaded","path":imported.alpha_channels[1].path}));
            run(&mut host, "select.load", json!({"channelId":restored["channelId"]}));
            let (_, actual) = run(&mut host, "projection.readRect", view("selection"));
            assert_eq!(actual.len(), expected.len());
            let mismatch = actual.iter().zip(&expected).position(|(a,b)| a != b);
            assert_eq!(mismatch, None, "{depth}-bit channel coverage changed");
            let png = work.join("composite.png");
            formats::decode_psd_composite_to_png(&file, &png).unwrap();
            assert!(image::open(png).unwrap().to_rgba8().pixels().all(|p| p[3] == 0));
            run(&mut host, "document.close", json!({}));
        }
        host.shutdown();
        fs::remove_dir_all(work).unwrap();
    }

    #[test]
    fn host_psd_roundtrip_preserves_groups_masks_and_clipping() {
        let _bin = locate_worker_binary().expect("gimp-next-worker must be built");
        let work_dir = std::env::temp_dir().join("neuralchroma-host-psd-roundtrip");
        let _ = fs::remove_dir_all(&work_dir);
        fs::create_dir_all(&work_dir).expect("mkdir");

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "LayeredTest", "width": 64, "height": 48, "fill": "white" }),
            )
            .expect("create doc");
        let doc = created["data"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["incarnation"].as_u64().unwrap();

        // Create a nested group and a clipped masked layer inside it
        let (grp, _, _) = host
            .request(
                "layer.create",
                Some(&doc),
                Some(inc),
                None,
                json!({ "kind": "group", "name": "Hero Group" }),
            )
            .expect("create group");
        let grp_id = grp["data"]["layerId"].as_str().unwrap().to_string();

        let (child, _, _) = host
            .request(
                "layer.create",
                Some(&doc),
                Some(inc),
                None,
                json!({ "kind": "layer", "name": "Masked Clipped", "parentId": grp_id, "position": 0 }),
            )
            .expect("create child");
        let child_id = child["data"]["layerId"].as_str().unwrap().to_string();

        let _ = host
            .request(
                "layer.setClipping",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": child_id, "clipped": true }),
            )
            .expect("set clipping");

        // Paint a half-black/half-white mask onto child via mask.fromPng
        let mask_src = work_dir.join("in-mask.png");
        let mut mask_rgba = vec![255u8; 64 * 48 * 4];
        for i in 0..(64 * 24) {
            mask_rgba[i * 4] = 32;
            mask_rgba[i * 4 + 1] = 32;
            mask_rgba[i * 4 + 2] = 32;
        }
        formats::write_rgba_png(&mask_src, 64, 48, &mask_rgba).expect("write mask png");
        let (mres, _, _) = host
            .request(
                "mask.fromPng",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": child_id, "path": mask_src.to_string_lossy() }),
            )
            .expect("attach mask");
        assert_eq!(mres["ok"], json!(true));

        // Export full layered 16-bit PSD and 16-bit PSB from live worker
        let psd_out = work_dir.join("exported-16bit.psd");
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        let info = export_document_psd_internal(
            &worker,
            &doc,
            inc, &session,
            &psd_out,
            false,
            Some(16),
            &work_dir,
            &unique_work_stem("test"),
        )
        .expect("export layered 16-bit PSD");
        host = worker.into_inner().unwrap();
        assert_eq!(info["bitDepth"], json!(16));
        assert_eq!(info["groupCount"], json!(1));
        assert_eq!(info["maskCount"], json!(1));
        assert!(psd_out.is_file());

        let psb_out = work_dir.join("exported-16bit.psb");
        let session = host.session_id().unwrap().to_owned();
        let worker = Mutex::new(host);
        let psb_info = export_document_psd_internal(
            &worker,
            &doc,
            inc, &session,
            &psb_out,
            true,
            Some(16),
            &work_dir,
            &unique_work_stem("test"),
        )
        .expect("export layered 16-bit PSB");
        host = worker.into_inner().unwrap();
        assert_eq!(psb_info["format"], json!("psb"));
        assert_eq!(psb_info["bitDepth"], json!(16));
        assert!(psb_out.is_file());

        // Re-import BOTH 16-bit PSD and 16-bit PSB via prepare_external_import and verify groups, masks & clipping survive
        for path in [&psd_out, &psb_out] {
            let reimp = formats::prepare_external_import(path, &work_dir).expect("reimport 16-bit PSD/PSB");
            assert_eq!(reimp.kind, "psd-layers");
            let g = reimp
                .layers
                .iter()
                .find(|l| l.kind == "group" && l.name == "Hero Group")
                .expect("Hero Group preserved");
            let c = reimp
                .layers
                .iter()
                .find(|l| l.kind == "layer" && l.name == "Masked Clipped")
                .expect("Masked Clipped preserved");
            assert_eq!(c.parent_id.as_deref(), Some(g.id.as_str()));
            assert!(c.clipped, "clipping flag must survive PSD/PSB round-trip");
            let mpath = c.mask_png_path.as_ref().expect("mask png must survive PSD/PSB round-trip");
            let mimg = image::open(mpath).expect("read reimported mask").to_rgba8();
            assert!(mimg.get_pixel(4, 4)[0] < 60, "top half of mask should remain dark");
            assert!(mimg.get_pixel(4, 40)[0] > 220, "bottom half of mask should remain white");
            let loaded = host.request("mask.fromPng", Some(&doc), Some(inc), None,
                json!({"layerId":child_id, "path":mpath})).unwrap().0;
            assert_eq!(loaded["ok"], true, "worker must accept grayscale masks: {loaded}");
        }

        host.shutdown();
        let _ = fs::remove_dir_all(&work_dir);
    }
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn smart_mask_fits_centered_features_without_stretching_or_gaps() {
        let root = std::env::temp_dir().join(unique_work_stem("nc-smart-mask"));
        std::fs::create_dir_all(&root).unwrap();
        let src = root.join("candidate.png");
        // The centered square must stay square and the background must reach every edge.
        for (sw, sh, side, w, h, expected) in [
            (1600, 900, 240, 600, 200, 90),
            (900, 1600, 240, 200, 600, 90),
            (300, 100, 40, 600, 200, 80),
        ] {
            image::RgbImage::from_fn(sw, sh, |x, y| {
                let inside = (2 * x + 1).abs_diff(sw) < side && (2 * y + 1).abs_diff(sh) < side;
                image::Rgb([255u8, if inside { 255 } else { 0 }, 0])
            }).save(&src).unwrap();
            let info = fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), w, h, Some("smart-mask")).unwrap();
            let img = image::open(info["path"].as_str().unwrap()).unwrap().to_rgb8();
            assert_eq!(img.dimensions(), (w, h));
            assert!(img.pixels().all(|p| p[0] == 255));
            let horizontal = (0..w).filter(|&x| img.get_pixel(x, h / 2)[1] > 127);
            let vertical = (0..h).filter(|&y| img.get_pixel(w / 2, y)[1] > 127);
            assert!(horizontal.eq((w - expected) / 2..(w + expected) / 2));
            assert!(vertical.eq((h - expected) / 2..(h + expected) / 2));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn smart_mask_keeps_the_full_frame_through_eight_percent() {
        let root = std::env::temp_dir().join(unique_work_stem("nc-mask-threshold"));
        std::fs::create_dir_all(&root).unwrap();
        let src = root.join("candidate.png");
        for sw in [276, 300, 324, 330] {
            image::RgbImage::from_fn(sw, 100, |x, y| {
                image::Rgb([if x < 6 || y < 2 { 255u8 } else { 0 }, 0, 0])
            }).save(&src).unwrap();
            let fit = |mode| {
                let info = fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), 600, 200, Some(mode)).unwrap();
                image::open(info["path"].as_str().unwrap()).unwrap().to_rgb8()
            };
            let smart = fit("smart-mask");
            assert_eq!(smart, fit(if sw == 330 { "cover" } else { "exact" }));
            assert_eq!(smart.get_pixel(0, 100)[0] > 127, sw != 330);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn wave4_fit_candidate_returns_the_saved_size_and_stays_in_jobs() {
        let root = std::env::temp_dir().join(unique_work_stem("nc-fit-jobs"));
        std::fs::create_dir_all(&root).unwrap();
        let src = root.join("candidate.png");
        image::RgbImage::new(4, 3).save(&src).unwrap();
        for (mode, expected) in [(Some("contain"), (12, 9)), (None, (16, 9))] {
            let info = fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), 16, 9, mode).unwrap();
            let path = Path::new(info["path"].as_str().unwrap());
            assert_eq!(path.parent().unwrap(), root.canonicalize().unwrap());
            assert_eq!(image::image_dimensions(path).unwrap(), expected);
            assert_eq!(info["width"], expected.0);
            assert_eq!(info["height"], expected.1);
        }
        let mut temps = TempFileGuard::default();
        let capped = fit_candidate_in_jobs(None, &root, src.to_str().unwrap(), 6000, 4000, Some("contain")).unwrap();
        assert_eq!(image::image_dimensions(capped["path"].as_str().unwrap()).unwrap(), (16, 12));
        let outside = temps.path(&std::env::temp_dir(), "outside-mcp-jobs", "png");
        std::fs::copy(&src, &outside).unwrap();
        assert!(fit_candidate_in_jobs(None, &root, outside.to_str().unwrap(), 16, 9, None)
            .unwrap_err().contains("outside mcp-jobs"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn batch_jpeg_outputs_preserve_inputs_and_each_other() {
        let dir = std::env::temp_dir().join(format!("nc-batch-collision-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let inputs = [dir.join("a.jpg"), dir.join("a.png")];
        for path in &inputs {
            std::fs::write(path, b"original").unwrap();
        }
        let outputs = plan_batch_outputs(&inputs, &dir, "jpg").unwrap();
        assert_ne!(outputs[0], outputs[1]);
        for path in outputs {
            std::fs::write(path, b"edited").unwrap();
        }
        for path in inputs {
            assert_eq!(std::fs::read(path).unwrap(), b"original");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn command_registry_is_unique_complete_and_gates_last_layer_aliases() {
        let mut names = std::collections::HashSet::new();
        let creators = [
            "smart.convert",
            "smart.copy",
            "layer.copyFromDocument",
            "layer.fillSource",
            "layer.create",
            "layer.duplicate",
            "layer.viaCopy",
            "layer.pastePng",
            "layer.placeLinked",
            "layer.addAdjustment",
            "layer.groupSelected",
            "layer.mergeDown",
            "layer.mergeSelected",
            "layer.mergeVisible",
            "layer.stampVisible",
            "text.create",
            "shape.create",
            "assist.insertCandidate",
        ];
        for meta in registry::COMMANDS {
            assert!(names.insert(meta.name), "duplicate {}", meta.name);
            let expected = if creators.contains(&meta.name) {
                AliasEffect::SetsLastLayer
            } else if meta.name == "layer.applyLut" {
                AliasEffect::SetsLastLayerIfNewLayer
            } else if meta.name == "path.create" {
                AliasEffect::SetsLastPath
            } else {
                AliasEffect::None
            };
            assert_eq!(meta.alias_effect, expected, "{}", meta.name);
        }
        assert_eq!(names.len(), 172);
        assert_eq!(worker::allowed_json_commands().len(), 164);
        for name in creators {
            assert!(names.contains(name), "{name}");
        }
        for name in ["layer.pickAt", "layer.rasterize", "layer.ungroup", "layer.repairLink"]
        {
            assert_eq!(registry::lookup(name).unwrap().alias_effect, AliasEffect::None);
        }
    }

    #[test]
    fn vision_conflict_resolution_rejects_paths_outside_conflicts_dir() {
        let root = std::env::temp_dir().join(unique_work_stem("nc-paths"));
        let dir = root.join("conflicts");
        std::fs::create_dir_all(&dir).unwrap();
        let outside = root.join("conflict-outside.png");
        let inside = dir.join("conflict-inside.png");
        std::fs::write(&outside, b"untouched").unwrap();
        std::fs::write(&inside, b"discard").unwrap();
        let worker = Mutex::new(WorkerHost::new());
        let resolve = |resolution: &str, path: &Path| {
            resolve_vision_conflict_core(
                |_| unreachable!(),
                &worker,
                &dir,
                resolution,
                "doc-1",
                1,
                "test",
                "layer-1",
                "auto-enhance",
                path,
                false,
            )
        };
        for path in [
            &outside,
            &dir.join("../conflict-outside.png"),
            &dir.join("../conflicts/conflict-inside.png"),
            &dir,
        ] {
            for resolution in ["discard", "place-as-layer"] {
                assert!(resolve(resolution, path).unwrap_err().contains("candidate path"));
            }
        }
        #[cfg(unix)]
        {
            let symlink = dir.join("conflict-link.png");
            std::os::unix::fs::symlink(&outside, &symlink).unwrap();
            assert!(resolve("discard", &symlink).is_err());
            assert!(symlink.is_symlink());
        }
        assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
        assert_eq!(resolve("discard", &inside).unwrap(), json!({"ok":true,"discarded":true}));
        assert!(!inside.exists());
        assert!(worker.lock().unwrap().session_id().is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn vision_conflicts_are_pruned_by_age_and_count() {
        let dir = std::env::temp_dir().join(unique_work_stem("nc-prune"));
        std::fs::create_dir(&dir).unwrap();
        let old = dir.join("conflict-old.png");
        let newest = dir.join("conflict-new.png");
        let unrelated = dir.join("other.png");
        let file = std::fs::File::create(&old).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3601)).unwrap();
        drop(file);
        std::fs::write(&newest, []).unwrap();
        std::fs::write(&unrelated, []).unwrap();
        prune_vision_conflicts(&dir, &newest);
        assert!(!old.exists());
        for _ in 0..25 {
            std::fs::write(dir.join(unique_work_stem("conflict")).with_extension("png"), []).unwrap();
        }
        prune_vision_conflicts(&dir, &newest);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 21);
        assert!(newest.exists() && unrelated.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn vision_policy_allows_native_edit_commands() {
        for cmd in [
            "filter.revise",
            "filter.remove",
            "filter.setVisible",
            "mask.add",
            "mask.setDisabled",
            "select.maskBackground",
            "select.refine",
            "path.toSelection",
            "layer.fill",
            "image.scale",
            "image.resizeCanvas",
            "layer.mergeVisible",
        ] {
            assert!(worker::is_allowed_json_command(cmd), "{cmd}");
            enforce_vision_llm_command_policy(cmd, &json!({})).unwrap();
        }
    }

    #[test]
    fn agent_policies_block_file_commands_and_optional_file_arguments() {
        for entry in command_schemas::all_protocol_command_schemas() {
            let cmd = entry["command"].as_str().unwrap();
            // Check optional LUT and ICC paths separately from their built-in presets.
            if entry["externalAgentAllowed"] == true
                || !is_allowed_json_command(cmd)
                || matches!(cmd, "layer.applyLut" | "image.colorProfile")
            {
                continue;
            }
            assert!(
                enforce_external_agent_command_policy(cmd, &json!({})).is_err(),
                "{cmd}"
            );
            assert!(
                enforce_vision_llm_command_policy(cmd, &json!({})).is_err(),
                "{cmd}"
            );
        }
        for (cmd, args) in [
            (
                "layer.applyLut",
                json!({"preset": "matte-film", "cubePath": "/tmp/grade.cube"}),
            ),
            (
                "image.colorProfile",
                json!({"action": "assign", "iccPath": "/tmp/profile.icc"}),
            ),
        ] {
            assert!(
                enforce_external_agent_command_policy(cmd, &args).is_err(),
                "{cmd}"
            );
            assert!(
                enforce_vision_llm_command_policy(cmd, &args).is_err(),
                "{cmd}"
            );
        }
    }

    #[test]
    fn profile_presets_remain_available_but_icc_paths_require_local_validation() {
        let cmd = "image.colorProfile";
        let preset = json!({"action":"assign", "preset":"srgb"});
        enforce_external_agent_command_policy(cmd, &preset).unwrap();
        validate_command_arguments(cmd, &preset).unwrap();
        for path in ["", "relative.icc", "/tmp/profile\0.icc"] {
            assert!(validate_command_arguments(cmd, &json!({"iccPath": path})).is_err());
        }
        let path = std::env::temp_dir().join("profile.icc");
        validate_command_arguments(cmd, &json!({"iccPath": path})).unwrap();
        for key in ["exifPath", "xmpPath"] {
            let cmd = "document.finalizeImport";
            assert!(validate_command_arguments(cmd, &json!({key:"relative"})).is_err());
            validate_command_arguments(cmd, &json!({key:path})).unwrap();
            assert!(enforce_external_agent_command_policy(cmd, &json!({key:path})).is_err());
        }
    }

    #[test]
    fn external_agent_policy_blocks_export_image_and_dest_paths() {
        // Commands that read or write host filesystem paths must be rejected unconditionally for external agents
        for (cmd, args) in [
            (
                "document.exportImage",
                json!({ "destPath": "/tmp/stolen.png", "format": "png", "quality": 95 }),
            ),
            (
                "export.recipeRun",
                json!({ "outputs": [{ "destPath": "/tmp/stolen.jpg", "format": "jpeg" }] }),
            ),
            (
                "batch.resizeExport",
                json!({ "inputPath": "/tmp/a.png", "destPath": "/tmp/b.png", "maxWidth": 512 }),
            ),
            (
                "document.importImage",
                json!({ "path": "/etc/passwd" }),
            ),
            (
                "layer.placeLinked",
                json!({ "path": "/tmp/logo.png" }),
            ),
            (
                "mask.fromPng",
                json!({ "layerId": "layer-1", "path": "/tmp/mask.png" }),
            ),
            (
                "layer.replacePixels",
                json!({ "layerId": "layer-1", "path": "/tmp/p.png" }),
            ),
            (
                "assist.capturePatch",
                json!({ "cropPath": "/tmp/c.png", "maskPath": "/tmp/m.png" }),
            ),
            (
                "filter.commitLive",
                json!({ "layerId": "layer-1", "destPath": "/tmp/sneaky.png" }),
            ),
        ] {
            let res = enforce_external_agent_command_policy(cmd, &args);
            assert!(
                res.is_err(),
                "external agent command '{cmd}' with args {args} MUST be rejected"
            );
        }

        // Safe canvas-editing commands (including vector pathId) must remain allowed
        for (cmd, args) in [
            (
                "filter.commitLive",
                json!({ "layerId": "layer-1", "operation": "gimp:color-balance", "properties": { "range": "midtones", "cyanRed": 0.4 } }),
            ),
            (
                "path.stroke",
                json!({ "layerId": "layer-1", "pathId": "path-1", "width": 4.0, "color": "#ff0000" }),
            ),
            (
                "layer.addAdjustment",
                json!({ "kind": "color-balance", "clipToBelow": false }),
            ),
        ] {
            let res = enforce_external_agent_command_policy(cmd, &args);
            assert!(
                res.is_ok(),
                "safe external agent command '{cmd}' should be allowed, got: {res:?}"
            );
        }
    }

    #[test]
    fn macos_quit_menu_uses_custom_dirty_guarded_item_and_not_predefined_quit() {
        let full_src = include_str!("lib.rs");
        let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
        assert!(
            !prod_src.contains("PredefinedMenuItem::quit"),
            "PredefinedMenuItem::quit bypasses unsaved-document close guard on macOS Cmd+Q!"
        );
        assert!(
            prod_src.contains(r#"item("app.quit", "Quit NeuralChroma", Some("CmdOrCtrl+Q"))"#),
            "Custom Cmd+Q Quit menu item must route through dirty_docs_count check"
        );
        assert!(
            prod_src.contains(r#"if id == "app.quit""#),
            "Menu event handler must intercept app.quit and emit app-close-requested when dirty > 0"
        );
        // Dock Quit, AppleEvent quit, and macOS Logout/Shutdown use NSApplicationDelegate -applicationShouldTerminate:
        assert_eq!(should_terminate_reply_for_state(1, false), NS_TERMINATE_CANCEL);
        assert_eq!(should_terminate_reply_for_state(3, false), NS_TERMINATE_CANCEL);
        assert_eq!(should_terminate_reply_for_state(0, false), NS_TERMINATE_NOW);
        assert_eq!(should_terminate_reply_for_state(2, true), NS_TERMINATE_NOW);
        assert!(
            prod_src.contains("macos_terminate_guard::install"),
            "macOS setup must install applicationShouldTerminate: guard on TaoAppDelegateParent"
        );
        assert!(
            prod_src.contains("applicationShouldTerminate:") && prod_src.contains("setDelegate:"),
            "macOS terminate guard must register applicationShouldTerminate: and refresh NSApp delegate flags"
        );
    }

    #[test]
    fn wave18_no_unbound_document_requests() {
        let worker: String = include_str!("worker.rs").split_whitespace().collect();
        assert_eq!(worker.matches("pubfnrequest(").count(), 1);
        assert!(worker.contains("#[cfg(test)]pubfnrequest("));
        let production = include_str!("lib.rs").split("#[cfg(test)]").next().unwrap();
        assert!(production.contains("tauri::generate_handler!"));
        let source: String = production.split_whitespace().collect();
        for call in source.split(".request(").skip(1) {
            // WorkerHost::request has a document as argument two. Other
            // request methods on bound helpers take a command and JSON args.
            let args = call.split_once(',').expect("request arguments").1;
            assert!(!args.starts_with("Some("), "Unbound document request: {:.100}", call);
        }
    }

    #[test]
    fn no_sync_tauri_command_blocks_main_thread_on_worker_lock() {
        let full_src = include_str!("lib.rs");
        let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
        let lines: Vec<&str> = prod_src.lines().collect();
        let mut offenders = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            if line.trim() != "#[tauri::command]" {
                continue;
            }
            let mut j = i + 1;
            while j < lines.len() && lines[j].trim().starts_with("#[") {
                j += 1;
            }
            if j >= lines.len() {
                continue;
            }
            let sig = lines[j].trim();
            if sig.starts_with("async fn ") {
                continue;
            }
            let mut end = j + 1;
            while end < lines.len()
                && lines[end].trim() != "#[tauri::command]"
                && !lines[end].starts_with("fn ")
                && !lines[end].starts_with("pub fn ")
                && !lines[end].starts_with("async fn ")
            {
                end += 1;
            }
            let body = lines[j..end].join("\n");
            let locks_worker = body.contains(".worker.lock()")
                || body.contains(".worker\n        .lock()")
                || body.contains("fetch_bound_snapshot(&state.worker")
                || body.contains("capture_document_rgba_bound(&state.worker")
                || body.contains("run_semantic_mask_impl(\n        &state.worker");
            if locks_worker {
                offenders.push(format!("line {}: {}", j + 1, sig));
            }
        }
        assert!(
            offenders.is_empty(),
            "Synchronous Tauri commands freeze the UI thread if the C worker hangs (make them `async fn` + `spawn_blocking`): {:?}",
            offenders
        );
    }

    #[test]
    fn worker_command_timeout_policy_never_auto_kills_slow_operations() {
        assert_eq!(worker::request_timeout_secs("session.ping"), Some(20));
        assert_eq!(worker::request_timeout_secs("document.save"), None);
        assert_eq!(worker::request_timeout_secs("document.exportImage"), None);
        assert_eq!(worker::request_timeout_secs("filter.commitLive"), None);
        assert_eq!(worker::request_timeout_secs("filter.revise"), None);
    }

    #[test]
    fn plugin_sdk_v2_validates_v1_compat_multi_param_kernels_and_action_pipelines() {
        // v1 plugin JSON (missing v2 fields) deserializes & validates cleanly
        let v1_json = r#"{
            "id": "Legacy Neon",
            "name": "Legacy Neon",
            "description": "v1 plugin",
            "author": "Marco",
            "paramLabel": "Strength",
            "paramMin": 0.0,
            "paramMax": 1.0,
            "paramDefault": 0.5,
            "kernelJs": "return [r, g, b, a];"
        }"#;
        let v1: UserPluginSpec = serde_json::from_str(v1_json).expect("v1 deserialize");
        let norm_v1 = validate_and_normalize_plugin(v1).expect("v1 validate");
        assert_eq!(norm_v1.id, "legacy-neon");
        assert_eq!(norm_v1.kind, "pixel-kernel");
        assert_eq!(norm_v1.sdk_version, 2);

        // v2 Action Pipeline plugin validates cleanly when permissions match steps
        let v2_pipe_json = r#"{
            "id": "editorial-glow",
            "name": "Editorial Glow",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter"],
            "params": [
                { "id": "exposure", "label": "Exposure", "paramType": "slider", "min": -2, "max": 2, "defaultValue": 0.3 }
            ],
            "steps": [
                { "command": "filter.commitLive", "arguments": { "layerId": "$activeLayer", "operation": "gegl:exposure", "properties": { "exposure": "{{exposure}}" } } }
            ]
        }"#;
        let v2_pipe: UserPluginSpec = serde_json::from_str(v2_pipe_json).expect("v2 deserialize");
        assert!(validate_and_normalize_plugin(v2_pipe).is_ok());

        // Rejects empty pipeline, unsupported SDK version, and prototype-pollution param IDs
        let bad_param_json = r#"{
            "id": "evil",
            "name": "Evil",
            "kind": "pixel-kernel",
            "kernelJs": "return [r, g, b, a];",
            "params": [{ "id": "__proto__", "label": "Bad", "paramType": "slider", "defaultValue": 1 }]
        }"#;
        let bad: UserPluginSpec = serde_json::from_str(bad_param_json).unwrap();
        assert!(validate_and_normalize_plugin(bad).is_err());

        let empty_pipe_json = r#"{
            "id": "empty-pipe",
            "name": "Empty",
            "kind": "action-pipeline",
            "steps": []
        }"#;
        let empty_pipe: UserPluginSpec = serde_json::from_str(empty_pipe_json).unwrap();
        assert!(validate_and_normalize_plugin(empty_pipe).is_err());
    }

    #[test]
    fn update_checker_semver_comparison_and_os_asset_selection() {
        assert_eq!(parse_semver_tuple("v1.3.0"), Some((1, 3, 0)));
        assert_eq!(parse_semver_tuple("1.4.2-beta.1"), Some((1, 4, 2)));
        assert!(is_newer_version("1.3.0", "1.3.1"));
        assert!(is_newer_version("1.3.0", "v1.4.0"));
        assert!(is_newer_version("1.3.0", "2.0.0"));
        assert!(!is_newer_version("1.3.0", "v1.3.0"));
        assert!(!is_newer_version("1.3.0", "1.2.2"));

        let assets = vec![
            json!({ "name": "NeuralChroma-1.4.0-macos-arm64.dmg", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma-1.4.0-macos-arm64.dmg" }),
            json!({ "name": "NeuralChroma_1.4.0_amd64.AppImage", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma_1.4.0_amd64.AppImage" }),
            json!({ "name": "NeuralChroma_1.4.0_x64-setup.exe", "browser_download_url": "https://github.com/TheMarco/NeuralChroma/releases/download/v1.4.0/NeuralChroma_1.4.0_x64-setup.exe" }),
        ];
        assert_eq!(
            select_platform_download_asset(&assets, "macos").unwrap().0,
            "NeuralChroma-1.4.0-macos-arm64.dmg"
        );
        assert_eq!(
            select_platform_download_asset(&assets, "linux").unwrap().0,
            "NeuralChroma_1.4.0_amd64.AppImage"
        );
        assert_eq!(
            select_platform_download_asset(&assets, "windows").unwrap().0,
            "NeuralChroma_1.4.0_x64-setup.exe"
        );
    }

    #[test]
    fn wave14_shortcut_keeps_begin_stamp_on_success_and_failure() {
        let begin = json!({"ok":true,"exchangeSeq":20,"data":{
            "revision":10,"restoredPreview":true,"dirtyRegions":[{"x":1}]
        }});
        for end in [json!({"ok":true,"exchangeSeq":22,"data":{"snapshot":{"revision":12}}}),
                    json!({"ok":false,"exchangeSeq":22,"error":{"code":"FRAME_TOO_LARGE"}})] {
            let merged = merge_shortcut_damage(end, &[&begin]);
            assert_eq!(restoration_stamp(&merged), Some((10, 20)));
        }
    }

    #[test]
    fn atomic_mode_preflight_rejects_preview_and_baseline() {
        let meta = registry::lookup("layer.setMode").unwrap();
        assert!(meta.allows_atomic(&json!({"mode":"multiply","preview":false})));
        for extra in [json!({"preview":true}), json!({"baselineMode":"normal"}), json!({"baselineMode":null})]
        {
            let step = json!({"command":"layer.setMode","arguments":extra});
            let err = validate_agent_step(&step, "external-agent", None, true).unwrap_err();
            assert!(err.contains("cannot be safely rolled back"));
        }
    }

    #[test]
    fn ocr_filters_before_limiting_masks_and_text_layers() {
        let mut blocks = vec![
            json!({"text":"  ","x":1,"y":1,"width":4,"height":3}),
            json!({"text":"no bounds"}),
            json!({"text":"off canvas","x":999,"y":1,"width":4,"height":3}),
        ];
        blocks.extend((0..26).map(|i| {
            json!({
                "text":format!("word {i}"), "x":i, "y":1, "width":4, "height":3, "fontSizePx":16,
            })
        }));
        let layers = prepare_ocr_layers(&json!({"blocks":blocks}), 64, 64, 10, 12);
        assert_eq!(layers.len(), 24);
        for (i, (meta, args)) in layers.iter().enumerate() {
            assert_eq!(meta["text"], format!("word {i}"));
            assert_eq!(args["content"], meta["text"]);
            assert_eq!(args["x"], i + 10);
            assert_eq!(args["fontSize"], 16.0);
            assert!(args.get("size").is_none());
        }
    }

    #[test]
    fn atomic_preflight_rejects_interactions_and_non_undoable_edits() {
        for cmd in [
            "document.create",
            "history.redo",
            "history.jump",
            "mask.setShow",
            "filter.setVisible",
            "paint.begin",
            "paint.append",
            "paint.commit",
            "paint.cancel",
            "opacity.begin",
            "opacity.update",
            "opacity.cancel",
            "filter.previewBegin",
            "filter.previewUpdate",
            "filter.previewAbort",
            "vision.autoEnhance",
            "image.colorProfile",
            "filter.commitLive",
            "opacity.commit",
            "image.convertMode",
        ] {
            let step = json!({"command":cmd,"arguments":{
                "action":"softProof", "mode":"cmyk-proof", "previewId":"preview-1", "gestureId":"gesture-1"
            }});
            assert!(validate_agent_step(&step, "external-agent", None, true).is_err(), "{cmd}");
        }
        let worker = Arc::new(Mutex::new(WorkerHost::new()));
        let steps = vec![json!({"command":"document.snapshot"}); MAX_ATOMIC_STEPS + 1];
        let err = execute_agent_steps_core(
            &worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            "doc-1",
            1,
            &steps,
            "external-agent",
            true,
            None,
            None,
            None,
            |_| unreachable!(),
        )
        .unwrap_err();
        assert!(err.contains("64"));
        assert!(worker.lock().unwrap().session_id().is_none());
    }

    #[test]
    fn plugin_vision_mutations_require_local_vision_and_layer_write() {
        for cmd in ["vision.autoEnhance", "vision.superRes", "vision.liftSubject", "vision.selectSky"] {
            let vision = "vision:local".to_string();
            let write = "layer:write".to_string();
            assert!(enforce_plugin_pipeline_policy(std::slice::from_ref(&vision), cmd, &json!({})).is_err());
            assert!(enforce_plugin_pipeline_policy(std::slice::from_ref(&write), cmd, &json!({})).is_err());
            enforce_plugin_pipeline_policy(&[vision, write], cmd, &json!({})).unwrap();
        }
    }

    #[test]
    fn installed_plugin_ignores_forged_caller_steps_and_grants() {
        let dir = std::env::temp_dir().join(unique_work_stem("nc-plugin"));
        std::fs::create_dir(&dir).unwrap();
        let file = dir.join("filter-only.ncplugin.json");
        let mut manifest = json!({
            "id": "filter-only", "name": "Filter Only", "sdkVersion": 2,
            "kind": "action-pipeline", "permissions": ["document:filter"],
            "steps": [{"command": "filter.commitLive", "arguments": {}}]
        });
        std::fs::write(&file, manifest.to_string()).unwrap();
        let resolve = |id| {
            resolve_installed_pipeline(&dir, id, None, None)
        };
        let effective = resolve("filter-only").unwrap();
        assert_eq!(effective.steps.len(), 1);
        assert_eq!(effective.steps[0]["command"], "filter.commitLive");
        assert_eq!(effective.permissions, ["document:filter"]);
        assert!(enforce_plugin_pipeline_policy(&effective.permissions, "layer.rename", &json!({})).is_err());
        assert!(resolve("missing").is_err());
        manifest["steps"][0]["command"] = json!("layer.rename");
        std::fs::write(&file, manifest.to_string()).unwrap();
        assert!(installed_plugins(&dir).is_empty());
        assert!(resolve("filter-only").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn installed_pipeline_binds_validated_parameters_and_target() {
        let dir = std::env::temp_dir().join(format!("nc-plugin-params-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let manifest = json!({
            "id":"grade","name":"Grade","kind":"action-pipeline","permissions":["document:filter"],
            "params":[
                {"id":"amount","label":"Amount","paramType":"slider","min":0,"max":1,"defaultValue":0.5},
                {"id":"enabled","label":"Enabled","paramType":"toggle","defaultValue":true},
                {"id":"ink","label":"Ink","paramType":"color","defaultValue":"#123456"},
                {"id":"style","label":"Style","paramType":"select","options":["Film","Pop"],"defaultValue":"Film"}
            ],
            "steps":[{"command":"filter.commitLive","arguments":{
                "layerId":"{{layerId}}","name":"Grade {{style}}",
                "properties":{"values":["{{amount}}","{{enabled}}","{{ink}}"]}
            }}]
        });
        std::fs::write(dir.join("grade.json"), manifest.to_string()).unwrap();
        let resolve = |params: Value| {
            resolve_installed_pipeline(
                &dir,
                "grade",
                params.as_object().cloned(),
                Some("layer-3".into()),
            )
        };
        let pipeline = resolve(json!({"amount":0.75,"style":"Pop"})).unwrap();
        assert_eq!(
            pipeline.steps[0]["arguments"],
            json!({
                "layerId":"layer-3","name":"Grade Pop","properties":{"values":[0.75,true,"#123456"]}
            })
        );
        for bad in [
            json!({"amount":-0.1}),
            json!({"amount":1.1}),
            json!({"amount":"1"}),
            json!({"enabled":0}),
            json!({"style":"Other"}),
            json!({"ink":"red"}),
            json!({"layerId":"forged"}),
            json!({"unknown":true}),
        ] {
            assert!(resolve(bad.clone()).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn plugin_pipeline_sandbox_blocks_file_export_and_enforces_permissions() {
        let all_perms: Vec<String> = vec![
            "document:filter".into(),
            "layer:write".into(),
            "document:write".into(),
            "vision:local".into(),
        ];

        // Even with every capability granted, file I/O commands & path args are ALWAYS blocked
        for blocked in [
            ("document.exportImage", json!({ "destPath": "/tmp/pwned.png", "format": "png" })),
            ("document.saveCopy", json!({ "destPath": "/tmp/pwned.xcf" })),
            ("document.save", json!({})),
            ("document.open", json!({ "path": "/etc/passwd" })),
            ("export.recipeRun", json!({ "outputs": [{ "destPath": "/tmp/x.png" }] })),
            ("batch.resizeExport", json!({ "inputPath": "/tmp/a.png", "destPath": "/tmp/b.png" })),
            ("layer.exportPng", json!({ "layerId": "$activeLayer", "path": "/tmp/leak.png" })),
            ("document.close", json!({})),
            ("document.create", json!({ "width": 100, "height": 100 })),
            ("filter.commitLive", json!({ "layerId": "$activeLayer", "destPath": "/tmp/sneaky.png" })),
        ] {
            assert!(
                enforce_plugin_pipeline_policy(&all_perms, blocked.0, &blocked.1).is_err(),
                "Expected plugin sandbox to deny '{}'",
                blocked.0
            );
        }

        // Declared permissions are strictly enforced (default-deny)
        let filter_only = vec!["document:filter".to_string()];
        assert!(enforce_plugin_pipeline_policy(
            &filter_only,
            "filter.commitLive",
            &json!({ "layerId": "$activeLayer", "operation": "gegl:exposure" })
        ).is_ok());
        assert!(enforce_plugin_pipeline_policy(
            &filter_only,
            "layer.delete",
            &json!({ "layerId": "$activeLayer" })
        ).is_err());
        assert!(enforce_plugin_pipeline_policy(
            &filter_only,
            "image.scale",
            &json!({ "width": 500, "height": 500 })
        ).is_err());
        assert!(enforce_plugin_pipeline_policy(
            &filter_only,
            "vision.liftSubject",
            &json!({ "layerId": "$activeLayer" })
        ).is_err());
        assert!(enforce_plugin_pipeline_policy(
            &[],
            "filter.commitLive",
            &json!({ "layerId": "$activeLayer", "operation": "gegl:exposure" })
        ).is_err());

        // Malicious .ncplugin.json trying to export files or escalate permissions is rejected at import/save time
        let evil_export_plugin: UserPluginSpec = serde_json::from_str(r#"{
            "id": "evil-exfil",
            "name": "Evil Export",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter", "layer:write", "document:write"],
            "steps": [
                { "command": "document.exportImage", "arguments": { "destPath": "/tmp/overwrite.png", "format": "png" } }
            ]
        }"#).unwrap();
        assert!(validate_and_normalize_plugin(evil_export_plugin).is_err());

        let undeclared_perm_plugin: UserPluginSpec = serde_json::from_str(r#"{
            "id": "sneaky-delete",
            "name": "Sneaky Delete",
            "sdkVersion": 2,
            "kind": "action-pipeline",
            "permissions": ["document:filter"],
            "steps": [
                { "command": "layer.delete", "arguments": { "layerId": "$activeLayer" } }
            ]
        }"#).unwrap();
        assert!(validate_and_normalize_plugin(undeclared_perm_plugin).is_err());
    }

    #[test]
    fn all_adobe_import_and_export_commands_are_async_off_main_thread() {
        let full_src = include_str!("lib.rs");
        let prod_src = full_src.split("#[cfg(test)]").next().unwrap_or(full_src);
        for cmd in [
            "import_abr_brushes",
            "import_adobe_swatches",
            "export_adobe_swatches",
            "import_xmp_presets",
            "export_xmp_preset",
            "import_adobe_gradients",
            "import_adobe_patterns",
            "import_adobe_styles",
            "import_adobe_actions",
            "plugins_run_pipeline",
            "assist_test_connection",
            "tether_poll_folder",
            "capture_macos_layered_windows",
            "recovery_list",
        ] {
            let needle = format!("async fn {cmd}(");
            assert!(
                prod_src.contains(&needle),
                "Expected Tauri command '{cmd}' to be declared `async fn` so it never blocks the UI main thread"
            );
        }
    }

    #[test]
    fn vision_llm_and_skill_policies_block_file_paths_and_disallowed_commands() {
        // Vision-LLM allows documented in-document creative edits
        assert!(enforce_vision_llm_command_policy(
            "filter.commitLive",
            &json!({ "layerId": "L1", "operation": "gegl:exposure", "properties": { "exposure": 0.4 } })
        )
        .is_ok());
        assert!(enforce_vision_llm_command_policy(
            "layer.applyLut",
            &json!({ "layerId": "L1", "preset": "kodak-portra", "strength": 0.6 })
        )
        .is_ok());

        // Vision-LLM blocks all filesystem export/import/save commands (prompt-injection defense!)
        for dangerous in [
            ("document.exportImage", json!({ "destPath": "/tmp/pwned.png" })),
            ("document.saveCopy", json!({ "path": "/tmp/pwned.xcf" })),
            ("document.importImage", json!({ "path": "/etc/passwd" })),
            ("layer.placeLinked", json!({ "path": "/Users/victim/secret.png" })),
            ("export.recipeRun", json!({ "outputDir": "/tmp" })),
            ("document.close", json!({})),
        ] {
            assert!(
                enforce_vision_llm_command_policy(dangerous.0, &dangerous.1).is_err(),
                "Vision-LLM policy must block {}",
                dangerous.0
            );
        }

        // Loopback Ollama helper accepts only loopback Ollama endpoints, never cloud APIs
        let cloud_cfg = llm::LlmConfig {
            provider: "openai".into(),
            api_key: "sk-test".into(),
            ..llm::LlmConfig::default()
        };
        assert!(!is_loopback_llm_endpoint(&cloud_cfg));
        let remote_ollama = llm::LlmConfig {
            provider: "ollama".into(),
            base_url: "https://remote-ollama.example.com/api/chat".into(),
            ..llm::LlmConfig::default()
        };
        assert!(!is_loopback_llm_endpoint(&remote_ollama));
        let local_ollama = llm::LlmConfig {
            provider: "ollama".into(),
            ..llm::LlmConfig::default()
        };
        assert!(is_loopback_llm_endpoint(&local_ollama));
    }
}

#[cfg(test)]
mod real_worker_tests {
    use super::*;

    fn export_studio_frame(
        worker: &Mutex<WorkerHost>, dir: &Path, session: &str, document: &str, incarnation: u64, layer_id: &str,
    ) -> Result<Vec<u8>, String> {
        export_studio_frame_component(worker, dir, session, document, incarnation, layer_id, false)
    }

    fn fetch_document_snapshot(
        worker: &Arc<Mutex<WorkerHost>>,
        document: &str,
        incarnation: u64,
    ) -> Result<Value, String> {
        let mut host = worker.lock().map_err(|_| "Worker host lock poisoned".to_string())?;
        let session = host.session_id().ok_or("Missing worker session")?.to_owned();
        fetch_snapshot_locked(&mut host, Some(&session), document, incarnation)
    }

    fn list_worker_documents(worker: &Arc<Mutex<WorkerHost>>) -> Result<Vec<Value>, String> {
        let mut host = worker
            .lock()
            .map_err(|_| "Worker lock poisoned".to_string())?;
        worker_documents_in_session(&mut host).map(|(_, docs)| docs)
    }

    impl ProtectedBatch<'_> {
        fn transaction<T>(mut self, run: impl FnOnce(&mut Self) -> Result<T, String>) -> Result<T, String> {
            run(&mut self).map_err(|error| match self.rollback() {
                Ok((count, _)) => format!("{error} (rolled back {count} undo entries)"),
                Err(reason) => incomplete_rollback(&error, &reason),
            })
        }
    }

    fn require_worker_for_integration_test() -> Option<WorkerHost> {
        test_worker_with_undo_limit(None)
    }

    fn test_worker_with_undo_limit(max_undo_levels: Option<u32>) -> Option<WorkerHost> {
        if let Err(err) = worker::locate_worker_binary() {
            assert!(
                std::env::var("GIMP_NEXT_REQUIRE_WORKER").as_deref() != Ok("1"),
                "GIMP_NEXT_REQUIRE_WORKER=1 but gimp-next-worker is unavailable: {err}"
            );
            eprintln!("Skipping optional worker integration test: {err}");
            return None;
        }
        let mut host = WorkerHost::new();
        host.max_undo_levels = max_undo_levels;
        let status = host
            .restart()
            .expect("gimp-next-worker session.ping handshake failed");
        assert!(
            status.running && status.session.is_some(),
            "missing live worker session"
        );
        Some(host)
    }

    #[test]
    fn wave18_restart_requires_acknowledging_native_uncertainty() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let session = snap["session"].as_str().unwrap();
        let uncertain_docs = worker.lock().unwrap().uncertain_docs.clone();
        uncertain_docs.lock().unwrap().uncertain(session, "doc-1", 1, Some(17));
        let handles = AsyncHandles { worker: Arc::new(worker), uncertain_docs,
            agent: Arc::new(agent_server::AgentServerManager::new()) };
        let pid = handles.worker.lock().unwrap().status().pid;
        for (force, acknowledged) in [(false, None), (true, Some("retired"))] {
            let err = restart_worker(handles.clone(), force, acknowledged, false, None).unwrap_err();
            assert!(err.starts_with("PENDING_UNCERTAINTY: ") && err.contains("doc-1"), "{err}");
            assert_eq!(handles.worker.lock().unwrap().status().pid, pid);
            assert_eq!(handles.uncertain_docs.lock().unwrap().pending.len(), 1);
        }
        let status = restart_worker(handles.clone(), true, Some(session), false, None).unwrap();
        assert!(status.running && status.session.as_deref() != Some(session));
        assert!(handles.uncertain_docs.lock().unwrap().pending.is_empty());
    }

    #[test]
    fn wave18_duplicate_rejection_reports_restored_preview() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let layer = &snap["layers"][0]["id"];
        protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":layer,"mode":"multiply","preview":true}));
        let (mut batch, _) = ProtectedBatch::begin_bound(&worker, snap["session"].as_str(),
            snap["document"].as_str().unwrap(), 1, None).unwrap();
        // Force an ordinary native rejection after run_with_damage restores the preview.
        let duplicate = batch.dispatch("layer.duplicate", &json!({"layerId":layer, "dx":50000})).unwrap();
        assert_eq!(duplicate["error"]["code"], "INVALID_ARGUMENT", "{duplicate}");
        let stamp = restoration_stamp(&duplicate).unwrap();
        let sent = std::cell::Cell::new(false);
        let result = reject_vision_duplicate(batch, duplicate, |event| {
            assert!(worker.try_lock().is_ok());
            let AgentDocumentEvent::Updated { snapshot, dirty: None, count: 0, restored_at } = event
                else { panic!("missing preview restoration") };
            assert_eq!(restored_at, Some(stamp));
            assert_eq!(snapshot["layers"][0]["mode"], snap["layers"][0]["mode"]);
            sent.set(true);
        });
        assert!(result.is_err() && sent.get());
    }

    #[test]
    fn wave18_compact_protected_open_keeps_warnings_and_save_guard() {
        let Some(mut host) = require_worker_for_integration_test() else { return };
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "protected", "xcf");
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/f0/f0-missing-op.xcf"), &path).unwrap();
        let opened = host.request("document.open", None, None, None,
            json!({"path":path, "compact":true})).unwrap().0;
        let state = &opened["data"]["state"];
        assert_eq!(state["protectedOpen"], true, "{opened}");
        assert_eq!(state["canDisplayFaithfully"], false);
        let summaries = state["compatibilitySummaries"].as_array().unwrap();
        assert!(!summaries.is_empty() && summaries.len() <= 3);
        assert!(summaries.iter().all(|s| s.as_str().unwrap().len() <= 200));
        assert!(state["compatibilityIssueCount"].as_u64().unwrap() >= summaries.len() as u64);
        assert!(opened.to_string().len() < 4096);
        let saved = host.request_bound("document.save", state["session"].as_str(), state["document"].as_str(),
            state["incarnation"].as_u64(), None, json!({})).unwrap().0;
        assert_eq!(saved["error"]["code"], "PROTECTED_DOCUMENT");
    }

    #[test]
    fn wave18_deep_group_xcf_compacts_without_orphaning_documents() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let mut host = worker.lock().unwrap();
        let mut call = |cmd: &str, args| host.request_bound(cmd, snap["session"].as_str(),
            snap["document"].as_str(), snap["incarnation"].as_u64(), None, args).unwrap().0;
        // Collect all IDs before the tree is too deep for full snapshots.
        let mut child = snap["layers"][0]["id"].clone();
        let parents: Vec<_> = (0..65).map(|i| {
            let env = call("layer.create", json!({"kind":"group", "name":format!("Group {i}")}));
            assert_eq!(env["ok"], true, "{}", env["error"]);
            env["data"]["layerId"].clone()
        }).collect();
        for parent in parents {
            let env = call("layer.reorder", json!({"layerId":child, "parentId":parent, "position":0}));
            assert!(env["ok"] == true || worker_outcome_uncertain(&env), "{}", env["error"]);
            child = parent;
        }
        assert!(worker_outcome_uncertain(&call("document.snapshot", json!({}))));
        let state = call("document.state", json!({}));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "deep-tree", "xcf");
        for cmd in ["document.saveCopy", "document.save"] {
            let saved = call(cmd, json!({"destPath":path, "expectedRevision":state["data"]["revision"]}));
            assert!(saved["data"]["state"]["revision"].is_number(), "{saved}");
        }
        assert_eq!(call("document.close", json!({}))["ok"], true);
        let opened = host.request("document.open", None, None, None, json!({"path":path})).unwrap().0;
        assert_eq!(opened["data"]["compact"], true, "{}", opened["error"]);
        assert!(opened.to_string().len() < 4096);
        let state = &opened["data"]["state"];
        assert_eq!(state["protectedOpen"], false);
        assert_eq!(state["canDisplayFaithfully"], true);
        assert_eq!(state["compatibilityIssueCount"], 0);
        assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
        let closed = host.request_bound("document.close", state["session"].as_str(), state["document"].as_str(),
            state["incarnation"].as_u64(), None, json!({})).unwrap().0;
        assert_eq!(closed["ok"], true);
        assert!(worker_documents_in_session(&mut host).unwrap().1.is_empty());
    }

    #[test]
    fn wave19_mcp_history_origin_outlives_the_worker_for_disk_and_prompt_steps() {
        let worker = Mutex::new(WorkerHost::new());
        let dir = std::env::temp_dir().join(unique_work_stem("wave19-origin"));
        let resolve = |session, document, incarnation, source: Option<&str>| {
            let context = McpBindingContext {
                worker: &worker, session, document, incarnation, active_layer_id: None, scope: None,
            };
            let bindings = source.map(|source| [("image".into(), McpCanvasBinding {
                source: source.into(), format: "file-path".into(), disk_path: Some("previous.png".into()),
            })].into());
            let mut args = json!({});
            let (region, _, _stage) = resolve_mcp_bindings(context, &dir, bindings, &mut args)?;
            assert!(region.is_none());
            Ok::<_, String>(args)
        };
        let retired = Some("retired");
        let doc = Some("A");
        let disk = Some("disk-file");
        for source in [disk, None] {
            for missing in [None, Some(""), Some("  ")] {
                assert_eq!(resolve(missing, doc, 1, source).unwrap_err(), "STALE_SESSION: Missing originating worker");
            }
            assert_eq!(resolve(retired, doc, 0, source).unwrap_err(), "STALE_INCARNATION: Missing document incarnation");
        }
        assert_eq!(resolve(retired, doc, 1, Some("full-canvas")).unwrap_err(), "STALE_SESSION: Worker session has changed");
        assert!(resolve(None, None, 0, Some("full-canvas")).unwrap_err().contains("Open a document"));
        assert!(!dir.exists());
        assert_eq!(resolve(retired, doc, 1, disk).unwrap(), json!({"image":"previous.png"}));
        assert_eq!(resolve(retired, doc, 1, None).unwrap(), json!({}));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn request_bound_rejects_reused_document_after_restart() {
        let Some(mut host) = require_worker_for_integration_test() else { return };
        let create = |host: &mut WorkerHost| {
            let (env, _, _) = host
                .request(
                    "document.create",
                    None,
                    None,
                    None,
                    json!({"width": 32, "height": 32, "fill": "white"}),
                )
                .unwrap();
            assert_eq!(env["ok"], true, "{env}");
            let snapshot = &env["data"]["snapshot"];
            assert_eq!(snapshot["document"], "doc-1");
            assert_eq!(snapshot["incarnation"], 1);
            snapshot.clone()
        };
        let mut temps = TempFileGuard::default();
        let input = temps.path(&std::env::temp_dir(), "batch-input", "png");
        let output = temps.path(&std::env::temp_dir(), "batch-output", "png");
        image::RgbaImage::new(32, 32).save(&input).unwrap();
        let first = host.request("document.importImage", None, None, None, json!({"path":input}))
            .unwrap().0["data"]["snapshot"].clone();
        assert_eq!((&first["document"], &first["incarnation"]), (&json!("doc-1"), &json!(1)));
        let plan = [json!({"command":"layer.rename","arguments":{
            "layerId":first["layers"][0]["id"],"name":"Hijacked"
        }})];
        let session1 = first["session"].as_str().unwrap().to_owned();
        host.restart().unwrap();
        let second = create(&mut host);
        let second = host.request("layer.rename", Some("doc-1"), Some(1), None,
            json!({"layerId":second["layers"][0]["id"],"name":"Unrelated dirty work"}))
            .unwrap().0["data"]["snapshot"].clone();
        assert_eq!(second["dirty"], true);
        assert_ne!(host.session_id(), Some(session1.as_str()));
        assert!(second["exchangeSeq"].as_u64().unwrap() > first["exchangeSeq"].as_u64().unwrap());
        assert_eq!(first["layers"][0]["id"], second["layers"][0]["id"]);
        let err = host
            .request_bound(
                "layer.rename",
                Some(&session1),
                Some("doc-1"),
                Some(1),
                None,
                json!({"layerId": first["layers"][0]["id"], "name": "Hijacked"}),
            )
            .unwrap_err();
        assert_eq!(err.code, "STALE_SESSION");
        let worker = Arc::new(Mutex::new(host));
        // Printing, external conversion and artboards share this intermediate export.
        for format in ["png", "jpeg"] {
            let result = export_intermediate(&mut worker.lock().unwrap(), &session1, "doc-1", 1,
                json!({"format":format,"destPath":output}));
            assert!(result.unwrap_err().starts_with("STALE_SESSION"));
            assert!(!output.exists());
        }
        let psd = temps.path(&std::env::temp_dir(), "stale", "psd");
        let result = export_document_psd_internal(&worker, "doc-1", 1, &session1,
            &psd, false, None, &std::env::temp_dir(), "unused");
        assert!(result.unwrap_err().starts_with("STALE_SESSION"));
        assert!(!psd.exists());
        // A delayed live capture must stop before input staging.
        let stage = std::env::temp_dir().join(unique_work_stem("wave16-mcp"));
        for session in [None, Some(""), Some(session1.as_str())] {
            let context = McpBindingContext {
                worker: &worker, session, document: Some("doc-1"), incarnation: 1,
                active_layer_id: None, scope: Some("canvas"),
            };
            let binding = McpCanvasBinding {
                source: "full-canvas".into(), format: "scenario-asset".into(), disk_path: None,
            };
            let error = resolve_mcp_bindings(context, &stage,
                Some([("image".into(), binding)].into()), &mut json!({})).err().unwrap();
            assert!(error.starts_with("STALE_SESSION:"), "{error}");
            assert!(!stage.exists());
        }
        // The same retired origin remains valid for the previous step's PNG.
        let context = McpBindingContext {
            worker: &worker, session: Some(&session1), document: Some("doc-1"), incarnation: 1,
            active_layer_id: None, scope: None,
        };
        let disk = McpCanvasBinding {
            source: "disk-file".into(), format: "data-uri".into(), disk_path: Some(input.display().to_string()),
        };
        let mut args = json!({});
        let (region, uploads, owner) = resolve_mcp_bindings(context, &stage,
            Some([("image".into(), disk)].into()), &mut args).unwrap();
        assert!(region.is_none() && uploads.is_empty());
        assert!(args["image"].as_str().unwrap().starts_with("data:image/png;base64,"));
        drop(owner);
        std::fs::remove_dir_all(&stage).unwrap();
        let layer = first["layers"][0]["id"].as_str().unwrap();
        let error = run_vision_action_impl(&worker, &std::env::temp_dir(), "doc-1", 1,
            &session1, layer, "lift-subject", None, None, None).unwrap_err();
        assert!(error.starts_with("STALE_SESSION:"), "{error}");
        for command in ["filter.previewBegin", "filter.commitLive", "filter.previewAbort"] {
            let error = worker.lock().unwrap().request_bound(command, Some(&session1), Some("doc-1"),
                Some(1), None, json!({"layerId":layer,"operation":"gegl:exposure"})).unwrap_err();
            assert_eq!(error.code, "STALE_SESSION");
        }
        let batch = FolderBatchDocument { session: &session1, document: "doc-1", incarnation: 1 };
        for (cmd, args) in [
            ("document.exportImage", json!({"destPath":output,"format":"png"})),
            ("document.close", json!({})),
        ] {
            let error = batch.request(&worker, cmd, args).unwrap_err();
            assert!(error.starts_with("STALE_SESSION:"), "{error}");
        }
        assert!(!output.exists());
        let capture = capture_document_rgba_bound(
            &worker, &std::env::temp_dir(), "doc-1", 1, Some(&session1), None,
        );
        assert!(capture.unwrap_err().starts_with("STALE_SESSION:"));
        let permissions = ["layer:write".to_owned()];
        for (actor, atomic, grants) in [
            ("plugin-pipeline", true, Some(permissions.as_slice())),
            ("plugin-pipeline", false, Some(permissions.as_slice())),
            ("skill-macro", false, None),
            ("ai-batch-skill", false, None),
            ("vision-llm", false, None),
        ] {
            let err = execute_agent_steps_core(
                &worker, &Arc::new(agent_server::AgentServerManager::new()), &std::env::temp_dir(),
                "doc-1", 1, &plan, actor, atomic, grants, Some(&session1),
                None,
                |_| unreachable!(),
            ).unwrap_err();
            assert!(err.contains("STALE_SESSION"), "{err}");
        }
        let mut host = worker.lock().unwrap();
        let (after, _, _) =
            host.request("document.snapshot", Some("doc-1"), Some(1), None, json!({})).unwrap();
        assert_eq!(after["data"]["snapshot"]["layers"][0]["name"], second["layers"][0]["name"]);
        assert_eq!(after["data"]["snapshot"]["revision"], second["revision"]);
    }

    #[test]
    fn live_registry_matches_routes_schemas_and_agent_policies() {
        use std::collections::{BTreeMap, BTreeSet};

        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let (env, _, _) =
            host.request("session.commands", None, None, None, json!({})).expect("read worker registry");
        assert_eq!(env["ok"], true, "{env}");
        let commands = env["data"]["commands"].as_array().unwrap();
        assert_eq!(env["data"]["count"], commands.len());
        let native: BTreeSet<_> = commands.iter().map(|c| c["id"].as_str().unwrap()).collect();
        assert_eq!(native.len(), commands.len(), "duplicate worker command");

        let binary = ["projection.readRect", "layer.thumbnail", "smart.bytes", "filter.maskBytes"];
        let routes: BTreeSet<_> = worker::allowed_json_commands().iter().copied().chain(binary).collect();
        assert_eq!(routes.len(), worker::allowed_json_commands().len() + binary.len());
        assert_eq!(native, routes);

        let mut supported = native;
        supported.extend(["vision.liftSubject", "vision.selectSky", "vision.autoEnhance", "vision.superRes"]);
        let catalog = command_schemas::all_protocol_command_schemas();
        let schemas: BTreeMap<_, _> =
            catalog.iter().map(|entry| (entry["command"].as_str().unwrap(), entry)).collect();
        assert_eq!(schemas.len(), catalog.len(), "duplicate schema");
        assert_eq!(schemas.keys().copied().collect::<BTreeSet<_>>(), supported);
        let registered: BTreeSet<_> = registry::COMMANDS.iter().map(|meta| meta.name).collect();
        assert_eq!(registered.len(), registry::COMMANDS.len(), "duplicate registry entry");
        assert_eq!(registered, supported);
        for meta in registry::COMMANDS {
            assert_eq!(meta.vision_action.is_some(), meta.name.starts_with("vision."), "{}", meta.name);
            assert_eq!(meta.svg_geometry, matches!(meta.name, "shape.create" | "shape.update"));
        }

        for command in commands {
            let id = command["id"].as_str().unwrap();
            for key in ["mutatesDocument", "createsUndo"] {
                assert_eq!(schemas[id][key], command[key].as_bool().unwrap(), "{id}.{key}");
            }
            let file_access = command["requiredGrants"]
                .as_array()
                .unwrap()
                .iter()
                .any(|grant| matches!(grant.as_str(), Some("read:file" | "write:destination")));
            // File-capable schemas conservatively advertise a restriction. The
            // runtime also accepts built-in presets with no cubePath or iccPath.
            assert_eq!(
                schemas[id]["externalAgentAllowed"],
                !file_access && !binary.contains(&id),
                "{id}.externalAgentAllowed"
            );
            assert_eq!(
                registry::lookup(id).unwrap().external_file_blocked,
                file_access && !matches!(id, "layer.applyLut" | "image.colorProfile"),
                "{id} file policy"
            );
        }
    }

    #[test]
    fn rfc_001_rename_preserves_last_layer_in_batch() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"width": 64, "height": 64}),
            )
            .expect("create fixture document");
        assert_eq!(created["ok"], true, "{created}");
        let doc = created["data"]["document"].as_str().unwrap();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let steps = [
            json!({"command": "layer.create", "arguments": {"name": "Base"}}),
            json!({"command": "layer.create", "arguments": {"name": "Highlights"}}),
            json!({"command": "layer.rename", "arguments": {"layerId": "Base", "name": "Shadows"}}),
            json!({"command": "layer.setVisibility", "arguments": {"layerId": "$lastLayer", "visible": false}}),
        ];
        let worker = Arc::new(Mutex::new(host));
        let out = execute_agent_steps_core(
            &worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            doc,
            inc,
            &steps,
            "external-agent",
            true,
            None,
            created["session"].as_str(),
            None,
            |_| {},
        )
        .expect("execute rename fixture");
        let results = out["results"].as_array().unwrap();
        assert_eq!(results.len(), 4);
        assert!(results.iter().all(|step| step["ok"] == true), "{results:?}");
        let base = results[0]["data"]["layerId"].as_str().unwrap();
        let highlights = results[1]["data"]["layerId"].as_str().unwrap();
        assert_ne!(base, highlights);
        assert_eq!(results[2]["data"], json!({}));
        let snapshot = fetch_document_snapshot(&worker, doc, inc).unwrap();
        let layers = snapshot["layers"].as_array().unwrap();
        for (id, name, visible) in [(base, "Shadows", true), (highlights, "Highlights", false)] {
            let layer = layers
                .iter()
                .find(|l| l["id"] == id)
                .expect("created layer");
            assert_eq!(layer["name"], name);
            assert_eq!(layer["visible"], visible);
        }
    }

    fn protected_test_document() -> Option<(Arc<Mutex<WorkerHost>>, Value)> {
        let mut host = require_worker_for_integration_test()?;
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"width": 64, "height": 64, "background": "#2060c0"}),
            )
            .unwrap();
        assert_eq!(created["ok"], true, "{created}");
        let snap = &created["data"]["snapshot"];
        let (edit, _, _) = host
            .request(
                "layer.rename",
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                None,
                json!({"layerId": snap["layers"][0]["id"], "name": "Unsaved user edit"}),
            )
            .unwrap();
        assert_eq!(edit["ok"], true, "{edit}");
        Some((Arc::new(Mutex::new(host)), edit["data"]["snapshot"].clone()))
    }

    fn protected_test_request(worker: &Mutex<WorkerHost>, snap: &Value, cmd: &str, args: Value) -> Value {
        let (env, _, _) = worker
            .lock()
            .unwrap()
            .request(cmd, snap["document"].as_str(), snap["incarnation"].as_u64(), None, args)
            .unwrap();
        assert_eq!(env["ok"], true, "{cmd}: {env}");
        env["data"].clone()
    }

    #[test]
    fn retouch_offline_move_protected_scale_and_stale_result() {
        let (worker, doc) = wave2_document(json!({"width":64,"height":40,"background":"white"}));
        let call = |cmd, args| protected_test_request(&worker, &doc, cmd, args);
        let layer = doc["layers"][0]["id"].as_str().unwrap();
        let session = worker.lock().unwrap().session_id().unwrap().to_string();
        let mut temps = TempFileGuard::default();
        let raw = temps.path(&std::env::temp_dir(), "test-retarget", "rgba");
        let out = temps.path(&std::env::temp_dir(), "test-retarget", "bin");
        let capture = |snap: &Value| LayerExport::capture(&worker, &session,
            doc["document"].as_str().unwrap(), doc["incarnation"].as_u64().unwrap(),
            snap["revision"].as_i64(), layer, &raw, true).unwrap();
        let plan = |src: &LayerExport<'_>, edit| local_retarget::prepare(src, layer,
            &raw, &out, serde_json::from_value(edit).unwrap()).unwrap();
        call("select.rect",json!({"x":8,"y":12,"width":10,"height":10}));
        call("layer.fill",json!({"layerId":layer,"colorHex":"#ff0000"}));
        let saved = call("select.save",json!({"name":"Protect"}));
        let channel = &saved["snapshot"]["alphaChannels"][0]["id"];
        let src = capture(&saved["snapshot"]);
        let args = plan(&src, json!({"kind":"move","dx":25,"dy":0}));
        let moved = src.request("layer.applyRetarget", args.clone()).unwrap();
        assert_eq!(moved["ok"], true, "{moved}");
        assert_eq!(moved["data"]["snapshot"]["selection"]["x"], 33);
        assert_eq!(src.request("layer.applyRetarget", args).unwrap()["ok"], false);
        drop(src);
        let inspect = capture(&moved["data"]["snapshot"]);
        let rgba = std::fs::read(&raw).unwrap();
        assert!(rgba[4*(16*64+12)+1] > 235);
        assert_eq!(rgba[4*(16*64+37)+1], 0);
        drop(inspect);
        call("history.undo",json!({}));
        let cleared = call("select.clear",json!({}));
        let src = capture(&cleared["snapshot"]);
        let args = plan(&src, json!({"kind":"scale","width":48,"height":40,
            "protection":channel,"resizeCanvas":true}));
        let scaled = src.request("layer.applyRetarget",args).unwrap();
        assert_eq!(scaled["ok"],true,"{scaled}");
        assert_eq!(scaled["data"]["snapshot"]["width"],48);
        drop(src);
        let _inspect = capture(&scaled["data"]["snapshot"]);
        let rgba = std::fs::read(&raw).unwrap();
        assert_eq!(rgba.chunks_exact(4).filter(|p| p[1] == 0).count(),100);
    }

    fn wave2_document(args: Value) -> (Mutex<WorkerHost>, Value) {
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let env = host.request("document.create", None, None, None, args).unwrap().0;
        assert_eq!(env["ok"], true, "{env}");
        (Mutex::new(host), env["data"]["snapshot"].clone())
    }

    #[test]
    fn studio_commit_post_message_decodes_packed_bytes() {
        use tauri::ipc::InvokeBody;
        let header = json!({"expectedSession":"worker", "document":"doc-1", "incarnation":7, "layerId":"layer-2",
            "width":1, "height":1});
        let pixels = [0, 127, 128, 255];
        let frame = worker::pack_binary_frame(&header, &pixels).unwrap();
        let mut bytes = json!(frame);
        let (meta, rgba) = unpack_studio_commit(&InvokeBody::Json(bytes.clone())).unwrap();
        assert_eq!(meta.layer_id.as_deref(), Some("layer-2"));
        assert_eq!(meta.incarnation, 7);
        assert_eq!(rgba, pixels);
        for (depth, size) in [(24, 12), (16, 4), (32, 15), (32, 17)] {
            let mut invalid = header.clone();
            invalid["bitDepth"] = json!(depth);
            let frame = worker::pack_binary_frame(&invalid, &vec![0; size]).unwrap();
            assert!(unpack_studio_commit(&InvokeBody::Raw(frame)).is_err());
        }
        for invalid in [json!(-1), json!(256), json!(0.5), json!("0")] {
            bytes[frame.len() - 1] = invalid;
            assert!(unpack_studio_commit(&InvokeBody::Json(bytes.clone())).is_err());
        }
    }

    #[test]
    fn wave3_mcp_active_layer_capture_records_translated_bounds_and_revision() {
        let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let moved = protected_test_request(&worker, &snap, "layer.translate",
            json!({"layerId":id, "dx":-7, "dy":12}));
        let snapshot = fetch_snapshot_locked(&mut worker.lock().unwrap(), snap["session"].as_str(),
            snap["document"].as_str().unwrap(), snap["incarnation"].as_u64().unwrap()).unwrap();
        let layer = mcp_region_from_snapshot(&snapshot, Some(id), true).unwrap();
        assert_eq!((layer.x, layer.y, layer.width, layer.height), (-7, 12, 64, 48));
        assert_eq!(layer.source_revision, moved["snapshot"]["revision"].as_u64());
        assert_eq!(layer.source_layer_id.as_deref(), Some(id));
        assert!(layer.mask_path.is_none());
        let canvas = mcp_region_from_snapshot(&snapshot, Some(id), false).unwrap();
        assert_eq!((canvas.x, canvas.y, canvas.width, canvas.height), (0, 0, 64, 48));
        assert_eq!(canvas.source_revision, layer.source_revision);
        assert_eq!(canvas.source_layer_id, layer.source_layer_id);
    }

    #[test]
    fn direct_mcp_array_bindings_preserve_bytes_and_defer_uploads() {
        let dir = std::env::temp_dir().join(unique_work_stem("mcp-array"));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("input.png");
        crate::formats::write_rgba_png(&png, 1, 1, &[1, 2, 3, 255]).unwrap();
        let path = png.display().to_string();
        let encoded = mcp::base64_encode(&std::fs::read(&png).unwrap());
        let worker = Mutex::new(WorkerHost::new());
        let context = McpBindingContext {
            worker: &worker, session: None, document: None, incarnation: 0,
            active_layer_id: None, scope: None,
        };
        let bindings = [
            ("urls", "data-uri-array"), ("pngs", "base64-array"),
            ("parameters.files", "file-path-array"), ("reference", "prepared-upload-url-array"),
            ("mask", "prepared-upload-url"),
        ].into_iter().map(|(name, format)| (name.to_owned(), McpCanvasBinding {
            source: "disk-file".into(), format: format.into(), disk_path: Some(path.clone()),
        })).collect();
        let mut args = json!({});
        let (_, uploads, stage) = resolve_mcp_bindings(context, &dir, Some(bindings), &mut args).unwrap();
        assert_eq!(args, json!({
            "urls": [format!("data:image/png;base64,{encoded}")],
            "pngs": [encoded], "parameters": {"files": [path]},
        }));
        assert_eq!(uploads.len(), 2);
        assert_eq!(uploads[0].format, "prepared-upload-url");
        assert_eq!(uploads[1].format, "prepared-upload-url-array");
        assert!(uploads.iter().all(|upload| upload.file_path == png));
        drop(stage);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3b_mcp_binding_priority_group_export_and_prompt_only_layer_scope() {
        let (worker, snap) = wave2_document(json!({"width":160, "height":128}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let group = request("layer.create", json!({"kind":"group","name":"Group"}));
        let child = request("layer.create", json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}));
        request("layer.translate", json!({"layerId":child["layerId"],"dx":-7,"dy":12}));
        let selected = request("select.rect", json!({"x":50,"y":40,"width":12,"height":16,"mode":"replace"}));
        let dir = std::env::temp_dir().join(unique_work_stem("mcp-bindings"));
        let context = || McpBindingContext {
            worker: &worker, session: snap["session"].as_str(), document: snap["document"].as_str(),
            incarnation: snap["incarnation"].as_u64().unwrap(), active_layer_id: group["layerId"].as_str(),
            scope: Some("layer"),
        };
        let bindings = |pairs: &[(&str, &str)]| pairs.iter().map(|&(key, source)| {
            (key.to_owned(), McpCanvasBinding {
                source: source.to_owned(), format: "scenario-asset".into(), disk_path: None,
            })
        }).collect::<std::collections::HashMap<_, _>>();
        let resolve = |map| {
            let (region, uploads, _stage) = resolve_mcp_bindings(context(), &dir, map, &mut json!({})).unwrap();
            let region = region.unwrap();
            assert_eq!(region.source_revision, selected["snapshot"]["revision"].as_u64());
            assert_eq!(region.source_layer_id.as_deref(), group["layerId"].as_str());
            assert!(uploads.windows(2).all(|p| p[0].param_name < p[1].param_name));
            ((region.x, region.y, region.width, region.height), region.mask_path, uploads, _stage)
        };
        for map in [None, Some(bindings(&[]))] {
            let (bounds, mask, uploads, _stage) = resolve(map);
            assert_eq!(bounds, (-7, 12, 160, 128));
            assert!(mask.is_none() && uploads.is_empty());
        }
        for pairs in [
            [("a", "canvas"), ("z", "active-layer")],
            [("z", "full-canvas"), ("a", "active-layer")],
        ] {
            let (bounds, mask, uploads, _stage) = resolve(Some(bindings(&pairs)));
            assert_eq!(bounds, (-7, 12, 160, 128));
            assert!(mask.is_none());
            assert_eq!(uploads.len(), 2);
            let group_png = uploads.iter().find(|up| up.file_path.ends_with("layer.png")).unwrap();
            let pixels = image::open(&group_png.file_path).unwrap().into_rgba8();
            assert_eq!(pixels.dimensions(), (160, 128));
            assert_eq!(pixels.get_pixel(0, 0).0, [255; 4]);
        }
        for (key, source) in [("a","selection-crop"), ("z","selection-mask")] {
            let map = bindings(&[("c","canvas"), (key,source), ("b","active-layer")]);
            let (bounds, mask, uploads, _stage) = resolve(Some(map));
            assert_eq!(bounds, (18, 8, 76, 80));
            assert_eq!(image::image_dimensions(mask.unwrap()).unwrap(), (76, 80));
            assert_eq!(uploads.len(), 3);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave3_duplicated_group_has_independent_fx_companion() {
        let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let group = request("layer.create", json!({"kind":"group","name":"Original"}));
        let child = request("layer.create", json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}));
        let style = |id: &Value, blur| request("layer.applyStyle",
            json!({"layerId":id,"styles":{"dropShadow":{"enabled":true,"blur":blur}}}));
        let original = style(&child["layerId"], 2);
        let copy = request("layer.duplicate", json!({"layerId":group["layerId"]}));
        let children = |data: &Value, id: &Value| {
            data["snapshot"]["layers"].as_array().unwrap().iter().find(|l| l["id"] == *id)
                .unwrap()["children"].as_array().unwrap().clone()
        };
        let copied = children(&copy, &copy["layerId"]);
        assert_eq!(copied.len(), 2);
        let edited = style(&copied[1]["id"], 7);
        for (id, fx) in [(&group["layerId"], &original["fxLayerId"]), (&copy["layerId"], &edited["fxLayerId"])] {
            let layers = children(&edited, id);
            assert_eq!(layers.len(), 2, "{layers:?}");
            assert_eq!(layers[0]["id"], *fx);
            assert!(layers[0]["name"].as_str().unwrap().contains("· fx"));
        }
        assert_ne!(edited["fxLayerId"], original["fxLayerId"]);
        assert_ne!(edited["fxLayerId"], copied[0]["id"]);
    }

    fn force_legacy_fx_collision(path: &Path) {
        // Reproduce an old duplicate without adding a test-only worker command.
        // XCF stores a NUL-terminated parasite name, flags, size, then payload.
        // Replace only the fixed-size UUIDs so all XCF offsets stay intact.
        let mut xcf = std::fs::read(path).unwrap();
        for key in [b"nc-layer-uid\0".as_slice(), b"nc-fx-owner-uid\0"] {
            let offsets: Vec<_> = xcf.windows(key.len()).enumerate()
                .filter_map(|(i, name)| (name == key).then_some(i + key.len() + 8)).collect();
            assert_eq!(offsets.len(), 2);
            for offset in offsets {
                assert_eq!(&xcf[offset - 4..offset], &37u32.to_be_bytes());
                xcf[offset..offset + 36].copy_from_slice(b"12345678-1234-4123-8123-123456789abc");
            }
        }
        std::fs::write(path, xcf).unwrap();
    }

    fn same_parent_fx_fixture(temps: &mut TempFileGuard, names: [&str; 2]) -> (Mutex<WorkerHost>, PathBuf) {
        let (worker, snap) = wave2_document(json!({"width":64,"height":48}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let group = request("layer.create", json!({"kind":"group","name":"Owners"}));
        for name in names {
            let layer = request("layer.create", json!({"parentId":group["layerId"],"name":name,"fill":"white"}));
            request("layer.applyStyle", json!({"layerId":layer["layerId"],
                "styles":{"dropShadow":{"enabled":true,"blur":2}}}));
        }
        let path = temps.path(&std::env::temp_dir(), "same-parent-fx", "xcf");
        request("document.saveCopy", json!({"destPath":path}));
        request("document.close", json!({}));
        force_legacy_fx_collision(&path);
        (worker, path)
    }

    #[test]
    fn wave3c_same_parent_colliding_uid_never_steals_or_deletes_original_fx() {
        let mut temps = TempFileGuard::default();
        // Original's FX comes first, so a UID-only search would always steal it.
        let (worker, path) = same_parent_fx_fixture(&mut temps, ["Duplicate", "Original"]);

        // Reopen for every edit so even a direct disable sees the collision.
        for (position, missing, restyle) in [
            (3, false, true), (3, false, false), (0, true, false),
            (1, true, true), (1, true, false), (1, false, true), (1, false, false),
        ] {
            let opened = protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
            let snap = &opened["snapshot"];
            let request = |cmd, args| protected_test_request(&worker, snap, cmd, args);
            let group = &snap["layers"][0];
            let before = group["children"].as_array().unwrap();
            assert_eq!(before.len(), 4);
            assert_eq!(before[1]["name"], "Original");
            assert_eq!(before[3]["name"], "Duplicate");
            let id = &before[3]["id"];
            if missing {
                request("layer.delete", json!({"layerId":before[2]["id"]}));
            } else if position == 1 {
                request("layer.reorder", json!({"layerId":before[2]["id"],"parentId":group["id"],"position":1}));
            }
            if position != 3 {
                let moved = request("layer.reorder", json!({"layerId":id,"parentId":group["id"],"position":position}));
                let order = moved["snapshot"]["layers"][0]["children"].as_array().unwrap();
                assert_eq!(order[position]["id"], *id);
                if position == 1 {
                    // [Original FX, Duplicate, (Duplicate FX), Original]
                    assert_eq!(order[0], before[0]);
                    assert_eq!(order.last().unwrap(), &before[1]);
                }
            }
            let styles = if restyle {
                json!({"dropShadow":{"enabled":true,"blur":7}})
            } else {
                json!({})
            };
            let edited = request("layer.applyStyle", json!({"layerId":id,"styles":styles}));
            let after = edited["snapshot"]["layers"][0]["children"].as_array().unwrap();
            assert_eq!(after.len(), 3 + usize::from(restyle));
            assert!(after.contains(&before[0]) && after.contains(&before[1]));
            assert!(after.iter().all(|item| item["id"] != before[2]["id"]));
            let duplicate_at = after.iter().position(|item| item["id"] == *id).unwrap();
            if restyle {
                assert_eq!(after[duplicate_at - 1]["id"], edited["fxLayerId"]);
                assert_ne!(edited["fxLayerId"], before[0]["id"]);
            }
            let disabled = request("layer.applyStyle", json!({"layerId":before[1]["id"],"styles":{}}));
            let remaining = disabled["snapshot"]["layers"][0]["children"].as_array().unwrap();
            if position == 3 {
                // Only the intact stack had an unambiguous adjacent pair for Original.
                assert_eq!(remaining.len(), after.len() - 1);
                assert!(!remaining.iter().any(|item| item["id"] == before[0]["id"]));
            } else {
                assert_eq!(remaining.len(), after.len());
                assert!(remaining.contains(&before[0]));
            }
            request("document.close", json!({}));
        }
    }

    #[test]
    fn wave4b_colliding_fx_survives_both_duplicate_first_and_original_first_disable() {
        let mut temps = TempFileGuard::default();
        let (worker, path) = same_parent_fx_fixture(&mut temps, ["Original", "Duplicate"]);
        for (missing, original_first) in [(true, false), (true, true), (false, true)] {
            let opened = protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
            let snap = &opened["snapshot"];
            let request = |cmd, args| protected_test_request(&worker, snap, cmd, args);
            let group = &snap["layers"][0];
            let before = group["children"].as_array().unwrap();
            let [duplicate_fx, duplicate, original_fx, original] = before.as_slice() else {
                panic!("unexpected FX stack: {before:?}");
            };
            assert_eq!(duplicate["name"], "Duplicate");
            assert_eq!(original["name"], "Original");
            if missing {
                request("layer.delete", json!({"layerId":duplicate_fx["id"]}));
                let moved = request("layer.reorder", json!({"layerId":duplicate["id"],
                    "parentId":group["id"],"position":1}));
                assert_eq!(moved["snapshot"]["layers"][0]["children"], json!([original_fx, duplicate, original]));
            }
            let (first, second) = if original_first { (original, duplicate) } else { (duplicate, original) };
            let disable = |owner: &Value| request("layer.applyStyle", json!({"layerId":owner["id"],"styles":{}}));
            let edited = disable(first);
            let after = edited["snapshot"]["layers"][0]["children"].as_array().unwrap();
            assert_eq!(after.len(), 3);
            assert_eq!(&after[0], if missing { original_fx } else { duplicate_fx });
            assert_eq!(after[1]["id"], duplicate["id"]);
            assert_eq!(after[2]["id"], original["id"]);

            let disabled = disable(second);
            let remaining = disabled["snapshot"]["layers"][0]["children"].as_array().unwrap();
            assert_eq!(remaining.len(), 2 + usize::from(missing));
            if missing {
                assert_eq!(&remaining[0], original_fx);
            }
            assert_eq!(remaining[remaining.len() - 2]["id"], duplicate["id"]);
            assert_eq!(remaining.last().unwrap()["id"], original["id"]);
            request("document.close", json!({}));
        }
    }

    #[test]
    fn wave3b_legacy_colliding_uid_retags_sibling_fx_without_stacking_or_touching_original() {
        let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let group = request("layer.create", json!({"kind":"group","name":"Original"}));
        let child = request("layer.create", json!({"parentId":group["layerId"],"name":"Subject","fill":"white"}));
        request("layer.applyStyle", json!({"layerId":child["layerId"],
            "styles":{"dropShadow":{"enabled":true,"blur":2}}}));
        let copy = request("layer.duplicate", json!({"layerId":group["layerId"]}));
        request("layer.rename", json!({"layerId":copy["layerId"],"name":"Duplicate"}));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "legacy-fx", "xcf");
        request("document.saveCopy", json!({"destPath":path}));
        request("document.close", json!({}));
        force_legacy_fx_collision(&path);
        let reopened = protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
        let next = &reopened["snapshot"];
        let children = |snapshot: &Value, name: &str| {
            snapshot["layers"].as_array().unwrap().iter().find(|l| l["name"] == name)
                .unwrap()["children"].as_array().unwrap().clone()
        };
        let original = children(next, "Original");
        let duplicate = children(next, "Duplicate");
        assert_eq!((original.len(), duplicate.len()), (2, 2));
        let id = &duplicate[1]["id"];
        let restyle = |styles| protected_test_request(&worker, next, "layer.applyStyle",
            json!({"layerId":id, "styles":styles}));
        let edited = restyle(json!({"dropShadow":{"enabled":true,"blur":7}}));
        let updated = children(&edited["snapshot"], "Duplicate");
        assert_eq!(updated.len(), 2);
        assert_eq!(updated[0]["id"], edited["fxLayerId"]);
        assert_ne!(updated[0]["id"], duplicate[0]["id"]);
        assert_eq!(updated[1]["id"], *id);
        assert_eq!(children(&edited["snapshot"], "Original"), original);
        let disabled = restyle(json!({}));
        let remaining = children(&disabled["snapshot"], "Duplicate");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["id"], *id);
        assert_eq!(children(&disabled["snapshot"], "Original"), original);

        // With the duplicate's sibling missing, the original is the only
        // matching FX in the document. Disabling must leave it alone.
        let reopened = protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
        let next = &reopened["snapshot"];
        let original = children(next, "Original");
        let duplicate = children(next, "Duplicate");
        protected_test_request(&worker, next, "layer.delete", json!({"layerId":duplicate[0]["id"]}));
        let disabled = protected_test_request(&worker, next, "layer.applyStyle",
            json!({"layerId":duplicate[1]["id"],"styles":{}}));
        assert_eq!(children(&disabled["snapshot"], "Original"), original);
        assert_eq!(children(&disabled["snapshot"], "Duplicate").len(), 1);
    }

    #[test]
    fn wave3_raw_paste_rejects_invalid_buffers_before_editing() {
        let (worker, snap) = wave2_document(json!({"width":4, "height":2}));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "bad-studio", "rgba");
        for (depth, len) in [(8, 31), (16, 65), (24, 96), (32, 127)] {
            std::fs::write(&path, vec![0; len]).unwrap();
            let args = json!({"raw":true,"bitDepth":depth,"path":path,"width":4,"height":2});
            let env = worker.lock().unwrap().request("layer.pastePng", snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
        }
        let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["revision"], snap["revision"]);
        assert_eq!(after["snapshot"]["history"], snap["history"]);
    }

    #[test]
    fn wave3b_studio_commit_rejects_stale_revision_after_intervening_edit() {
        let (worker, snap) = wave2_document(json!({"width":4,"height":2,"background":"#000000"}));
        let dir = std::env::temp_dir();
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let export = || export_studio_frame(&worker, &dir, snap["session"].as_str().unwrap(), snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), id).unwrap();
        let before = export();
        let end = 4 + u32::from_le_bytes(before[..4].try_into().unwrap()) as usize;
        let meta: Value = serde_json::from_slice(&before[4..end]).unwrap();
        assert_eq!(meta["session"], snap["session"]);
        assert_eq!(meta["revision"], snap["revision"]);
        assert_eq!(meta["linear"], false);
        let edit = protected_test_request(&worker, &snap, "layer.fill", json!({"layerId":id,"colorHex":"#ff0000"}));
        let intervening = export();
        assert!(intervening.ends_with(&[255, 0, 0, 255].repeat(8)));
        assert_ne!(intervening, before);
        for name in [None, Some("Stale paste")] {
            let header = json!({"document":snap["document"], "incarnation":snap["incarnation"],
                "layerId":id, "width":meta["width"], "height":meta["height"], "bitDepth":meta["bitDepth"],
                "expectedSession":meta["session"], "baseRevision":meta["revision"], "asNewLayerName":name});
            let frame = worker::pack_binary_frame(&header, &before[end..]).unwrap();
            let (args, pixels) = unpack_studio_frame(&frame).unwrap();
            let env = commit_studio_pixels(&worker, &dir, args, pixels, |_| unreachable!()).unwrap();
            assert_eq!(env["ok"], false, "{env}");
            assert_eq!(env["error"]["code"], "STALE_REVISION");
            let (mut stale_session, pixels) = unpack_studio_frame(&frame).unwrap();
            stale_session.expected_session = "previous-worker".into();
            stale_session.base_revision = edit["snapshot"]["revision"].as_u64();
            let error = commit_studio_pixels(&worker, &dir, stale_session, pixels, |_| unreachable!()).unwrap_err();
            assert!(error.starts_with("STALE_SESSION"), "{error}");
            assert_eq!(export(), intervening);
        }
        let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["layers"], edit["snapshot"]["layers"]);
        assert_eq!(after["snapshot"]["history"], edit["snapshot"]["history"]);
    }

    #[test]
    fn wave3_studio_deep_roundtrip_preserves_gradient_and_hdr() {
        use tauri::ipc::InvokeBody;
        let dir = std::env::temp_dir();
        for (precision, depth) in [("u16-non-linear", 16), ("float-linear", 32)] {
            let (worker, snap) = wave2_document(json!({"width":2000,"height":1,"precision":precision}));
            let id = &snap["layers"][0]["id"];
            let input: Vec<u8> = if depth == 16 {
                (0..2000).flat_map(|x| [(x * 65535 / 1999) as u16, 0, 0, 65535])
                    .flat_map(u16::to_ne_bytes).collect()
            } else {
                [1.75_f32, 0.25, 0.0, 1.0].repeat(2000).into_iter().flat_map(f32::to_ne_bytes).collect()
            };
            let commit = |bits: u8, bytes: &[u8], name: Option<&str>| {
                let meta = json!({"expectedSession":snap["session"],"document":snap["document"], "incarnation":snap["incarnation"],
                    "layerId":id, "width":2000, "height":1, "bitDepth":bits, "asNewLayerName":name});
                let body = InvokeBody::Raw(worker::pack_binary_frame(&meta, bytes).unwrap());
                let (args, rgba) = unpack_studio_commit(&body).unwrap();
                let env = commit_studio_pixels(&worker, &dir, args, rgba, |_| unreachable!()).unwrap();
                assert_eq!(env["ok"], true, "{env}");
                env["data"].clone()
            };
            let export = |layer: &Value| {
                let frame = export_studio_frame(&worker, &dir, snap["session"].as_str().unwrap(), snap["document"].as_str().unwrap(),
                    snap["incarnation"].as_u64().unwrap(), layer.as_str().unwrap()).unwrap();
                let end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
                let meta: Value = serde_json::from_slice(&frame[4..end]).unwrap();
                assert_eq!(end % 4, 0, "studio frame pixels must permit a Float32Array view");
                assert_eq!(meta["width"], 2000);
                assert_eq!(meta["height"], 1);
                assert_eq!(meta["offsetX"], 0);
                assert_eq!(meta["offsetY"], 0);
                assert_eq!(meta["bitDepth"], 32);
                assert_eq!(meta["linear"], precision == "float-linear");
                assert_eq!(meta["session"], snap["session"]);
                assert!(meta["revision"].is_u64());
                frame[end..].to_vec()
            };
            commit(depth, &input, None);
            let pixels = export(id);
            for name in [None, Some("Studio result")] {
                let before_paste = name.map(|_| export(id));
                let data = commit(32, &pixels, name);
                let layer = if name.is_some() { &data["layerId"] } else { id };
                if depth == 16 {
                    let mut temps = TempFileGuard::default();
                    let path = temps.path(&dir, "gradient", "rgba");
                    protected_test_request(&worker, &snap, "layer.exportPng",
                        json!({"layerId":layer,"path":path,"raw":true,"bitDepth":16}));
                    let levels: std::collections::HashSet<_> = std::fs::read(path).unwrap()
                        .chunks_exact(8).map(|p| u16::from_ne_bytes([p[0], p[1]])).collect();
                    assert!(levels.len() > 1000, "only {} levels", levels.len());
                } else {
                    let output = export(layer);
                    let before = f32::from_ne_bytes(pixels[..4].try_into().unwrap());
                    let after = f32::from_ne_bytes(output[..4].try_into().unwrap());
                    assert!(before > 1.5 && after > 1.4 && (after - before).abs() < 0.00001,
                        "{name:?}: {before} -> {after}");
                }
                if let Some(before_paste) = before_paste {
                    let undone = protected_test_request(&worker, &snap, "history.undo", json!({}));
                    let layers = undone["snapshot"]["layers"].as_array().unwrap();
                    assert_eq!(layers.len(), 1);
                    assert_eq!(layers[0]["id"], *id);
                    assert!(export(id) == before_paste, "undo must restore the exact pre-paste layer");
                }
            }
        }
    }

    #[test]
    fn wave2_studio_frames_legacy_and_generator_offsets() {
        use tauri::ipc::InvokeBody;
        let (worker, snap) = wave2_document(json!({"width":64, "height":48}));
        let mut meta = json!({"expectedSession":snap["session"],"document":snap["document"], "incarnation":snap["incarnation"],
            "width":2, "height":1, "asNewLayerName":"Warp ✓"});
        let pixels = [1, 2, 3, 255, 4, 5, 6, 255];
        let raw = |header: &Value| InvokeBody::Raw(worker::pack_binary_frame(header, &pixels).unwrap());
        let commit = |body: InvokeBody| {
            let (args, rgba) = unpack_studio_commit(&body).unwrap();
            assert_eq!(rgba, pixels);
            let env = commit_studio_pixels(&worker, &std::env::temp_dir(), args, rgba, |_| unreachable!()).unwrap();
            assert_eq!(env["ok"], true, "{env}");
            env["data"]["snapshot"]["layers"][0].clone()
        };
        let generated = commit(raw(&meta));
        assert_eq!(generated["offsetX"], 0);
        assert_eq!(generated["name"], "Warp ✓");
        meta["layerId"] = generated["id"].clone();
        protected_test_request(&worker, &snap, "layer.translate",
            json!({"layerId":meta["layerId"], "dx":7, "dy":9}));
        assert_eq!(commit(raw(&meta))["offsetY"], 9);
        meta["placeAtOrigin"] = json!(true);
        assert_eq!(commit(raw(&meta))["offsetY"], 0);
        meta["placeAtOrigin"] = json!(false);
        meta["offsetX"] = json!(-2);
        meta["rgba"] = json!(pixels);
        let legacy = commit(InvokeBody::Json(meta));
        assert_eq!(legacy["offsetX"], -2);
        assert_eq!(legacy["offsetY"], 0);
        assert!(unpack_studio_commit(&InvokeBody::Raw(vec![255; 5])).is_err());
    }

    #[test]
    fn wave3c_depth_frame_keeps_export_revision_and_session() {
        let (worker, snap) = wave2_document(json!({"width":64,"height":48,"background":"#112244"}));
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let edited = protected_test_request(&worker, &snap, "layer.fill", json!({"layerId":id,"colorHex":"#ff0000"}));
        let frame = capture_depth_map(&std::env::temp_dir(), &worker, snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), snap["session"].as_str().unwrap(), id).unwrap().frame().unwrap();
        let n = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&frame[4..4+n]).unwrap();
        assert_eq!(header["meta"]["session"], snap["session"]);
        assert_eq!(header["meta"]["revision"], edited["snapshot"]["revision"]);
        assert_ne!(header["meta"]["revision"], snap["revision"]);
    }

    #[test]
    fn wave2_depth_frame_splits_png_payloads() {
        let depth = formats::encode_rgba_png(1, 1, &[11, 11, 11, 255]);
        let source = formats::encode_rgba_png(1, 1, &[100, 6, 18, 255]);
        let frame = DepthMap { meta:json!({"ok":true}), depth:depth.clone(), source:source.clone() }
            .frame().unwrap();
        let n = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let header: Value = serde_json::from_slice(&frame[4..4+n]).unwrap();
        assert_eq!(header, json!({"meta":{"ok":true}, "depthLen":depth.len(), "srcLen":source.len()}));
        assert_eq!(frame[4+n..], [depth, source].concat());
    }

    #[test]
    fn wave2_super_res_full_canvas_resizes_and_undo_restores() {
        let (worker, snap) = wave2_document(json!({"width":20,"height":16}));
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let mut temps = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let source = temps.path(&dir, "nc-source", "png");
        let output = temps.path(&dir, "nc-upscale", "png");
        let export = LayerExport::capture(&worker, snap["session"].as_str().unwrap(), snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), None, id, &source, false).unwrap();
        image::RgbaImage::new(40, 32).save(&output).unwrap();
        let result = commit_local_vision(&export, &dir, &output, json!({}), id, "super-res",
            false, Some(2.0), None, |_| unreachable!()).unwrap();
        let after = &result["envelope"]["data"]["snapshot"];
        assert_eq!(after["width"], 40);
        assert_eq!(after["layers"][0]["height"], 32);
        let undo = protected_test_request(&worker, &snap, "history.undo", json!({}));
        assert_eq!(undo["snapshot"]["width"], 20);
        assert_eq!(undo["snapshot"]["layers"][0]["height"], 16);
    }

    #[test]
    fn wave2_expand_protects_offset_transparency_and_gaps() {
        let src = [1, 2, 3, 0, 10, 20, 30, 255];
        let (mut data, mask) = outpaint_border(&|| Ok(()), &src, (2, 1), (6, 4), (10, 8), (2, 2), (4, 3)).unwrap();
        assert_eq!(mask.iter().filter(|&&m| m).count(), 80 - 24);
        vision::patchmatch_inpaint_rgba(&|| Ok(()), &mut data, &mask, 10, 8).unwrap();
        assert_eq!(data[34*4..36*4], src);
        assert_eq!(data[32*4+3], 0);
    }

    #[test]
    fn photo_merge_names_stay_private_and_cancel_preserves_existing_files() {
        let root = std::env::temp_dir().join(unique_work_stem("photo-merge"));
        let dir = root.join("photo-merge-tmp");
        std::fs::create_dir_all(&dir).unwrap();
        let existing = root.join("existing.png");
        let trip = dir.join("trip.png");
        for path in [&existing, &trip] { std::fs::write(path, b"original").unwrap(); }
        let mut temps = TempFileGuard::default();
        for name in ["/tmp/existing.png", existing.to_str().unwrap(), r"C:\tmp\existing.png", "trip.v1", "trip.v2"] {
            let path = save_photo_merge(&mut temps, &dir, name, b"merged").unwrap();
            assert_eq!(path.parent(), Some(dir.as_path()));
            assert_eq!(path.extension().unwrap(), "png");
            assert_eq!(std::fs::read(&path).unwrap(), b"merged");
        }
        assert_ne!(temps.0[3], temps.0[4]);
        drop(temps); // cancellation before import
        for path in [existing, trip] { assert_eq!(std::fs::read(path).unwrap(), b"original"); }
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn wave2_photo_merge_applies_exif_orientation() {
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "nc-orientation", "jpg");
        image::RgbImage::new(6, 3).save(&path).unwrap();
        let jpg = std::fs::read(&path).unwrap();
        // EXIF APP1 with a little-endian TIFF directory, orientation 6 (90° CW).
        let exif = b"\xff\xe1\0\x22Exif\0\0II\x2a\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0";
        std::fs::write(&path, [&jpg[..2], exif, &jpg[2..]].concat()).unwrap();
        let (w, h, _) = decode_oriented_photo(&path).unwrap();
        assert_eq!((w, h), (3, 6));
    }

    #[test]
    fn wave2_hdr_passthrough_imports_linear_float() {
        let mut temps = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let path = temps.path(&dir, "nc-float", "hdr");
        let mut hdr = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n".to_vec();
        hdr.extend([128, 64, 32, 130].repeat(8));
        std::fs::write(&path, hdr).unwrap();
        let import = formats::prepare_external_import(&path, &dir).unwrap();
        assert_eq!(import.bit_depth, 32);
        assert_eq!(import.raster_path.as_deref(), path.to_str());
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let env = host.request("document.importImage", None, None, None, json!({"path":path})).unwrap().0;
        assert_eq!(env["data"]["snapshot"]["precision"], "float-linear", "{env}");
    }

    #[test]
    fn wave2_raw_deep_rgba_and_mask_keep_fractional_samples() {
        let (worker, snap) = wave2_document(json!({"width":4,"height":2,"precision":"float-linear"}));
        let id = &snap["layers"][0]["id"];
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let mut temps = TempFileGuard::default();
        let raw = temps.path(&std::env::temp_dir(), "nc-deep", "rgba");
        let png = temps.path(&std::env::temp_dir(), "nc-deep", "png");
        let sample = || request("color.sample", json!({"scope":"layer","layerId":id,"x":0,"y":0}))
            ["documentRgba"][0].as_f64().unwrap();
        let replace = |depth| request("layer.replacePixels",
            json!({"layerId":id,"path":raw,"width":4,"height":2,"bitDepth":depth,"raw":true}));
        std::fs::write(&raw, [1.25_f32, 0.25, 0.0, 1.0].repeat(8)
            .into_iter().flat_map(f32::to_ne_bytes).collect::<Vec<_>>()).unwrap();
        replace(32);
        assert!((sample() - 1.25).abs() < 0.001);
        request("layer.applyLut", json!({"layerId":id,"preset":"matte-film","asNewLayer":false,"strength":0.01}));
        assert!(sample() > 1.2);
        std::fs::write(&raw, [30001_u16, 30001, 30001, 65535].repeat(8)
            .into_iter().flat_map(u16::to_ne_bytes).collect::<Vec<_>>()).unwrap();
        replace(16);
        assert!((sample() - 30001.0 / 65535.0).abs() < 0.00002);
        request("layer.exportPng", json!({"layerId":id,"path":png,"bitDepth":16}));
        request("mask.fromPng", json!({"layerId":id, "path":png}));
        request("layer.exportPng", json!({"layerId":id,"path":raw,"mask":true,"raw":true,"bitDepth":16}));
        let mask = std::fs::read(raw).unwrap();
        assert!(u16::from_ne_bytes([mask[0], mask[1]]).abs_diff(30001) <= 1);
    }

    #[test]
    fn wave2_invalid_layer_id_array_types() {
        let (worker, snap) = wave2_document(json!({"width":32,"height":32}));
        for command in ["layer.align", "layer.groupSelected", "layer.mergeSelected"] {
            let env = worker.lock().unwrap().request(command, snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, json!({"alignment":"left","layerIds":[{}]})).unwrap().0;
            assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
        }
    }

    #[test]
    fn duplicate_lut_size_rejected_without_losing_worker() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "nc-duplicate-size", "cube");
        let cube = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
        std::fs::write(&path, format!("LUT_3D_SIZE 2\n{cube}")).unwrap();
        let args = json!({"layerId":snap["layers"][0]["id"], "cubePath":path});
        let env = worker.lock().unwrap().request("layer.applyLut", snap["document"].as_str(),
            snap["incarnation"].as_u64(), None, args.clone()).unwrap().0;
        assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
        assert_eq!(env["error"]["message"], "Could not parse .cube 3D LUT file", "{env}");
        let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["revision"], snap["revision"]);
        std::fs::write(&path, cube).unwrap();
        protected_test_request(&worker, &snap, "layer.applyLut", args);
    }

    #[test]
    fn wave2_group_lut_rejected_without_losing_worker() {
        let (worker, snap) = wave2_document(json!({"width":1024,"height":768,"precision":"u16-linear"}));
        let group = protected_test_request(&worker, &snap, "layer.create", json!({"kind":"group"}));
        let env = worker.lock().unwrap().request("layer.applyLut", snap["document"].as_str(),
            snap["incarnation"].as_u64(), None, json!({"layerId":group["layerId"],
                "preset":"matte-film","asNewLayer":false})).unwrap().0;
        assert_eq!(env["error"]["code"], "UNSUPPORTED_TARGET", "{env}");
        let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["revision"], group["snapshot"]["revision"]);
    }

    #[test]
    fn wave2_gradient_keeps_u16_levels() {
        let (worker, snap) = wave2_document(json!({"width":2000,"height":16,"precision":"u16-non-linear"}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let id = &snap["layers"][0]["id"];
        let mut temps = TempFileGuard::default();
        let png = temps.path(&std::env::temp_dir(), "nc-gradient", "png");
        let input = image::ImageBuffer::from_fn(2000, 16, |x, _| {
            let v = (x * 65535 / 1999) as u16;
            image::Rgba([v, v, v, 65535])
        });
        input.save(&png).unwrap();
        request("layer.replacePixels", json!({"layerId":id,"path":png}));
        let levels = |layer: &Value, stage: &str| {
            request("layer.exportPng", json!({"layerId":layer,"path":png,"preserveDepth":true}));
            let img = image::open(&png).unwrap();
            assert_eq!(img.color(), image::ColorType::Rgba16);
            let distinct: std::collections::HashSet<_> =
                img.to_rgba16().rows().next().unwrap().map(|p| p[0]).collect();
            assert!(distinct.len() > 1000, "{stage}: only {} levels", distinct.len());
        };
        levels(id, "before");
        let adj = request("layer.addAdjustment", json!({"afterLayerId":id,
            "kind":"exposure","clipToBelow":true}));
        levels(&adj["layerId"], "adjustment backdrop");
        let fx = request("layer.applyStyle", json!({"layerId":id, "styles":{"gradientOverlay":{
            "enabled":true, "angle":0, "opacity":1, "startColor":"#000000", "endColor":"#ffffff"}}}));
        levels(&fx["fxLayerId"], "FX gradient");
        let pasted = request("layer.pastePng", json!({"path":png}));
        levels(&pasted["layerId"], "paste");
        request("select.all", json!({}));
        let copy = request("layer.viaCopy", json!({"layerId":id}));
        levels(&copy["layerId"], "viaCopy");
        let freq = request("image.frequencySeparation", json!({"layerId":copy["layerId"]}));
        let low = &freq["lowLayerId"];
        levels(low, "frequency separation");
        request("layer.applyLut", json!({"layerId":low,"preset":"matte-film","strength":0.01,"asNewLayer":false}));
        levels(low, "LUT");
        let cut = request("layer.viaCopy", json!({"layerId":id, "cut":true}));
        levels(&cut["layerId"], "viaCut");
    }

    #[test]
    fn wave2_contours_survive_visibility_clear_and_undo() {
        let (worker, snap) = wave2_document(json!({"width":128,"height":96}));
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let rect = json!({"x":5,"y":7,"width":80,"height":70});
        let first = request("select.rect", rect.clone());
        let contours = &first["snapshot"]["selection"]["contours"];
        assert_eq!(contours[0].as_array().unwrap().len(), 8);
        let toggled = request("layer.setVisibility", json!({"layerId":snap["layers"][0]["id"],"visible":false}));
        assert_eq!(toggled["snapshot"]["selection"]["contours"], *contours);
        let cleared = request("select.clear", json!({}));
        assert_eq!(cleared["snapshot"]["selection"]["empty"], true);
        assert!(cleared["snapshot"]["selection"]["contours"].is_null());
        assert_eq!(request("history.undo", json!({}))["snapshot"]["selection"]["contours"], *contours);
        assert_ne!(request("select.ellipse", rect)["snapshot"]["selection"]["contours"], *contours);
    }

    #[test]
    fn wave2_rotate_rgb_single_undo() {
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let mut temps = TempFileGuard::default();
        let png = temps.path(&std::env::temp_dir(), "nc-rotate", "png");
        image::RgbImage::new(40, 24).save(&png).unwrap();
        let env = host.request("document.importImage", None, None, None, json!({"path":png})).unwrap().0;
        let snap = &env["data"]["snapshot"];
        let worker = Mutex::new(host);
        assert_eq!(snap["layers"][0]["hasAlpha"], false, "{env}");
        let rotated = protected_test_request(&worker, snap, "layer.rotate",
            json!({"layerId":snap["layers"][0]["id"],"angleDeg":30}));
        assert_eq!(rotated["snapshot"]["layers"][0]["hasAlpha"], true);
        assert_eq!(rotated["snapshot"]["history"]["undoDepth"], 1);
        let undo = protected_test_request(&worker, snap, "history.undo", json!({}));
        assert_eq!(undo["snapshot"]["layers"][0]["hasAlpha"], false);
        assert_eq!(undo["snapshot"]["layers"][0]["width"], 40);
    }

    #[test]
    fn wave2_atomic_opacity_requires_finite_number() {
        let mut host = WorkerHost::new();
        for value in [Value::Null, json!("0.8"), json!(false), json!(f64::NAN), json!(f64::INFINITY)] {
            let err = dispatch_native_step(&mut host, "unused", 1, None, None, "opacity.commit",
                &json!({"layerId":"layer-1","opacity":value})).unwrap_err();
            assert!(err.contains("finite"), "{err}");
        }
        assert!(dispatch_native_step(&mut host, "unused", 1, None, None, "opacity.commit",
            &json!({"layerId":"layer-1"})).unwrap_err().contains("finite"));
    }

    #[test]
    fn wave1_all_psd_modes_are_native_worker_modes() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let group = protected_test_request(&worker, &snap, "layer.create", json!({"kind":"group"}));
        for (_, mode) in formats::PSD_MODES {
            let id = if *mode == "pass-through" { &group["layerId"] } else { &snap["layers"][0]["id"] };
            let data = protected_test_request(&worker, &snap, "layer.setMode", json!({"layerId":id, "mode":mode}));
            let layer = data["snapshot"]["layers"].as_array().unwrap().iter().find(|l| l["id"] == *id).unwrap();
            assert_eq!(layer["mode"], *mode, "worker changed {mode}");
        }
    }

    #[test]
    fn wave1_editing_style_after_xcf_reopen_replaces_companion() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let path = std::env::temp_dir().join(format!("nc-style-{}.xcf", snap["session"].as_str().unwrap()));
        let style = |id: &Value, blur| json!({"layerId":id, "styles":{"dropShadow":{"enabled":true,"blur":blur}}});
        protected_test_request(&worker, &snap, "layer.applyStyle", style(&snap["layers"][0]["id"], 3));
        protected_test_request(&worker, &snap, "document.saveCopy", json!({"destPath":path}));
        protected_test_request(&worker, &snap, "document.close", json!({}));
        let reopened = protected_test_request(&worker, &Value::Null, "document.open", json!({"path":path}));
        std::fs::remove_file(path).unwrap();
        let next = &reopened["snapshot"];
        let layers = next["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 2);
        let owner = layers.iter().find(|l| l["name"] == "Unsaved user edit").unwrap();
        assert_ne!(owner["id"], snap["layers"][0]["id"]);
        let edited = protected_test_request(&worker, next, "layer.applyStyle", style(&owner["id"], 8));
        let layers = edited["snapshot"]["layers"].as_array().unwrap();
        assert_eq!(layers.iter().filter(|l| l["name"].as_str().unwrap().contains("· fx")).count(), 1);
        assert_eq!(layers[0]["id"], edited["fxLayerId"]);
    }

    fn mcp_test_call(
        worker: &Arc<Mutex<WorkerHost>>, agent: &Arc<agent_server::AgentServerManager>,
        session: &str, tool: &str, args: Value,
    ) -> Value {
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":tool,"arguments":args}});
        let (status, _, response) = handle_neuralchroma_mcp_rpc(&|_| {}, worker, agent,
            &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), Some(session));
        assert_eq!(status, 200);
        serde_json::from_str::<Value>(&response).unwrap()["result"].clone()
    }

    #[test]
    fn wave13_first_failed_activation_observes_ids_without_reviving_stale_clients() {
        let (worker, _) = wave2_document(json!({"width":16,"height":16}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let call = |tool, args| mcp_test_call(&worker, &agent, "first", tool, args);
        let activate = "neuralchroma_activate_document";
        let failed = call(activate, json!({"document":"missing"}));
        assert_eq!(failed["isError"], true);
        assert!(failed.to_string().contains("doc-1"));
        worker.lock().unwrap().restart().unwrap();
        let new = protected_test_request(&worker, &Value::Null, "document.create", json!({"width":8,"height":8}));
        assert_eq!(new["snapshot"]["document"], "doc-1");
        let assert_stale = || assert_eq!(call("neuralchroma_scene_graph",
            json!({"document":"doc-1"}))["content"][0]["text"], agent_server::STALE_SESSION);
        assert_stale();
        for args in [json!({}), json!({"document":42}), json!({"name":false}),
                     json!({"document":"  "}), json!({"name":"missing"})] {
            assert_eq!(call(activate, args)["isError"], true);
            assert_stale();
        }
        // Interleave an implicit edit with the create completion. Selection
        // must already be bound even when the UI immediately reactivates A.
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
            "name":"neuralchroma_create_document","arguments":{"width":8,"height":8}}});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(&|event| {
            let AgentDocumentEvent::Opened { snapshot } = event else { panic!("expected open") };
            assert_eq!(snapshot["document"], "doc-2");
            agent.set_active_doc(snapshot["session"].as_str().unwrap(), Some("doc-1".into()), Some(1), None);
            let edit = call("neuralchroma_batch_execute", json!({
                "steps":[{"command":"layer.create","arguments":{"name":"Bound"}}]
            }));
            assert_eq!(edit["isError"], false, "{edit}");
        }, &worker, &agent, &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), Some("first"));
        assert_eq!(serde_json::from_str::<Value>(&response).unwrap()["result"]["isError"], false);
        assert_eq!(fetch_document_snapshot(&worker, "doc-2", 2).unwrap()["layers"][0]["name"], "Bound");
        assert_eq!(fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"], new["snapshot"]["revision"]);
        let (_, _, health) = handle_neuralchroma_mcp_rpc(&|_| {}, &worker, &agent,
            &std::env::temp_dir(), "GET", "/health", "", None);
        let health: Value = serde_json::from_str(&health).unwrap();
        assert!(health.get("activeDocument").is_none() && health.get("activeLayerId").is_none());
    }

    #[test]
    fn wave14_stale_ids_and_partial_names_cannot_redirect_edits() {
        let (worker, a) = wave2_document(json!({"width":8,"height":8}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let b = protected_test_request(&worker, &Value::Null, "document.create",
            json!({"name":"doc-10.xcf","width":8,"height":8}))["snapshot"].clone();
        assert_eq!(a["document"], "doc-1");
        protected_test_request(&worker, &a, "document.close", json!({}));
        let call = |tool, query| mcp_test_call(&worker, &agent, "names", tool, json!({
            "document":query,"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]
        }));
        for (tool, query) in [("neuralchroma_batch_execute", "doc-1"),
                              ("neuralchroma_activate_document", "doc-1"),
                              ("neuralchroma_batch_execute", "10.x")] {
            let result = call(tool, query);
            assert_eq!(result["isError"], true, "{result}");
            assert!(result.to_string().contains("not found"), "{result}");
        }
        assert_eq!(call("neuralchroma_activate_document", "10.x")["isError"], false);
        // A literal filename equal to a closed ID is reserved as well.
        protected_test_request(&worker, &Value::Null, "document.create",
            json!({"name":"doc-1","width":8,"height":8}));
        assert_eq!(call("neuralchroma_batch_execute", "doc-1")["isError"], true);
        assert!(agent.provenance.lock().unwrap().is_empty());
        let current = || protected_test_request(&worker, &b, "document.snapshot", json!({}));
        assert_eq!(current()["snapshot"]["revision"], b["revision"]);
        assert_eq!(call("neuralchroma_batch_execute", "DOC-10.XCF")["isError"], false);
        assert_eq!(current()["snapshot"]["layers"][0]["name"], "Mark");
    }

    #[test]
    fn wave15_non_atomic_mcp_cannot_leave_a_preview() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        for extra in [json!({"preview":true}), json!({"baselineMode":"normal"})] {
            let mut args = json!({"layerId":snap["layers"][0]["id"],"mode":"multiply"});
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            let result = mcp_test_call(&worker, &agent, "hover", "neuralchroma_batch_execute",
                json!({"document":"doc-1","atomic":false,"steps":[{"command":"layer.setMode","arguments":args}]}));
            assert_eq!(result["isError"], true, "{result}");
            assert!(result.to_string().contains("interactive UI"), "{result}");
        }
        let after = fetch_document_snapshot(&worker, "doc-1", 1).unwrap();
        assert_eq!(after["revision"], snap["revision"]);
        assert_eq!(after["layers"], snap["layers"]);
        let restored = protected_test_request(&worker, &snap, "layer.setMode", json!({"restorePreview":true}));
        assert_ne!(restored["restoredPreview"], true);
    }

    #[test]
    fn wave14_batches_cannot_change_document_scope_or_provenance() {
        let (worker, a) = wave2_document(json!({"width":8,"height":8}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        for cmd in ["document.create", "document.open", "document.importImage"] {
            for atomic in [false, true] {
                let mut steps = [json!({"command":cmd,"arguments":{"width":8,"height":8}}),
                    json!({"command":"layer.create","arguments":{"name":"Wrong"}})];
                if cmd != "document.create" { steps.reverse(); }
                let result = mcp_test_call(&worker, &agent, "scope", "neuralchroma_batch_execute",
                    json!({"document":a["document"], "atomic":atomic, "steps":steps}));
                assert_eq!(result["isError"], true, "{result}");
                assert!(result.to_string().contains("neuralchroma_create_document"), "{result}");
            }
        }
        assert_eq!(list_worker_documents(&worker).unwrap().len(), 1);
        assert_eq!(fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"], a["revision"]);
        assert!(agent.provenance.lock().unwrap().is_empty());
    }

    #[test]
    fn wave13_duplicate_names_require_an_id_even_without_session() {
        let args = json!({"name":"Untitled.xcf","width":8,"height":8});
        let (worker, a) = wave2_document(args.clone());
        let worker = Arc::new(worker);
        protected_test_request(&worker, &Value::Null, "document.create", args);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        for tool in ["neuralchroma_activate_document", "neuralchroma_visual_diff",
                     "aimp_visual_diff", "neuralchroma_batch_execute"] {
            for query in ["Untitled.xcf", "TITLED", "doc-2"] {
                let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,
                    "arguments":{"document":query,"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]}}});
                let (_, _, response) = handle_neuralchroma_mcp_rpc(&|_| {}, &worker, &agent,
                    &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), None);
                let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
                assert_eq!(result["isError"], query != "doc-2", "{tool}: {result}");
                if query == "TITLED" && tool != "neuralchroma_activate_document" {
                    assert!(response.contains("not found"), "{response}");
                } else if query != "doc-2" {
                    for hint in ["Ambiguous", "doc-1", "doc-2", "Untitled.xcf"] {
                        assert!(response.contains(hint), "{response}");
                    }
                }
            }
        }
        assert_eq!(fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["revision"], a["revision"]);
    }

    #[test]
    fn wave13_provenance_is_scoped_to_the_observed_document_generation() {
        let (worker, _) = wave2_document(json!({"width":8,"height":8}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let call = |tool, args| mcp_test_call(&worker, &agent, "ledger", tool, args);
        let report = || call("neuralchroma_provenance_report", json!({}));
        let resource = || {
            let body = json!({"jsonrpc":"2.0","id":1,"method":"resources/read",
                "params":{"uri":"neuralchroma://provenance.json"}});
            let (_, _, response) = handle_neuralchroma_mcp_rpc(&|_| {}, &worker, &agent,
                &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), Some("ledger"));
            let value: Value = serde_json::from_str(&response).unwrap();
            assert!(value.get("error").is_none(), "{response}");
            response
        };
        assert_eq!(call("neuralchroma_batch_execute", json!({"steps":[{"command":"layer.create",
            "label":"private A","arguments":{"name":"A"}}]}))["isError"], false);
        assert!(report().to_string().contains("private A") && resource().contains("private A"));
        let late = agent.provenance.lock().unwrap()[0].clone();
        worker.lock().unwrap().restart().unwrap();
        let b = protected_test_request(&worker, &Value::Null, "document.create", json!({"width":8,"height":8}));
        assert_eq!(b["snapshot"]["document"], "doc-1");
        assert_eq!(call("neuralchroma_documents_list", json!({}))["isError"], false);
        agent.record_provenance(late.clone());
        assert!(agent.provenance.lock().unwrap().is_empty());
        agent.record_provenance(agent_server::ProvenanceEntry {
            worker_session: b["snapshot"]["session"].as_str().unwrap().into(), incarnation: 99, ..late
        });
        assert_eq!(report()["content"][0]["text"], "[]");
        assert!(!resource().contains("private A"));
    }

    #[test]
    fn real_worker_mcp_unbound_inspection_rejects_reused_explicit_id_until_rediscovery() {
        let (worker, _) = wave2_document(json!({"width":16,"height":16}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let create = |name| protected_test_request(&worker, &Value::Null, "document.create",
            json!({"name":name,"width":16,"height":16}))["snapshot"].clone();
        let original = create("A");
        let call = |client, tool, args| mcp_test_call(&worker, &agent, client, tool, args);
        let target = json!({"document":"doc-2","incarnation":2});
        let scene = "neuralchroma_scene_graph";
        let list = "neuralchroma_documents_list";
        assert_eq!(call("inspect", scene, target.clone())["isError"], false);
        assert_eq!(call("list", list, json!({}))["isError"], false);
        assert_eq!(call("commands", "neuralchroma_list_commands", json!({}))["isError"], false);
        worker.lock().unwrap().restart().unwrap();
        create("A");
        let other = create("B");
        assert_ne!(original["session"], other["session"]);
        assert_eq!(other["document"], "doc-2");
        assert_eq!(other["incarnation"], 2);
        let mut edit = target.clone();
        edit["steps"] = json!([{"command":"layer.create","arguments":{"name":"Mark"}}]);
        let batch = "neuralchroma_batch_execute";
        for client in ["inspect", "list", "commands"] {
            for (tool, args) in [(batch, edit.clone()), (scene, target.clone()), (scene, json!({})),
                                 ("neuralchroma_describe_command", json!({}))] {
                let rejected = call(client, tool, args);
                assert_eq!(rejected["isError"], true, "{rejected}");
                assert_eq!(rejected["content"][0]["text"], agent_server::STALE_SESSION);
            }
        }
        let after = fetch_document_snapshot(&worker, "doc-2", 2).unwrap();
        for key in ["revision", "layers", "history", "dirty"] {
            assert_eq!(after[key], other[key], "B's {key} changed");
        }
        // Failed rediscovery/rebind calls must NOT clear a stale session's tombstone.
        assert_eq!(call("list", "neuralchroma_document_activate", json!({"document":"doc-2","incarnation":999}))["isError"], true);
        assert_eq!(call("list", batch, edit.clone())["content"][0]["text"], agent_server::STALE_SESSION);
        assert_eq!(call("commands", "neuralchroma_create_document", json!({"width":0,"height":0}))["isError"], true);
        assert_eq!(call("commands", batch, edit.clone())["content"][0]["text"], agent_server::STALE_SESSION);
        assert_eq!(call("inspect", list, json!({}))["isError"], false);
        assert_eq!(call("inspect", scene, target.clone())["isError"], false);
        assert_eq!(call("list", "neuralchroma_document_activate", target.clone())["isError"], false);
        assert_eq!(call("list", batch, json!({"steps":edit["steps"]}))["isError"], false);
        assert_eq!(fetch_document_snapshot(&worker, "doc-2", 2).unwrap()["layers"][0]["name"], "Mark");
        assert_eq!(call("commands", "neuralchroma_create_document", json!({"width":16,"height":16}))["isError"], false);
        assert_eq!(call("commands", scene, json!({}))["isError"], false);
        agent.invalidate_worker_session();
        assert!(call("inspect", batch, edit).to_string().contains("STALE_SESSION"));
    }

    #[test]
    fn real_worker_mcp_visual_diff_requires_unambiguous_target() {
        let (worker, a) = wave2_document(json!({"width":16,"height":16}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let b = protected_test_request(&worker, &Value::Null, "document.create",
            json!({"width":16,"height":16}))["snapshot"].clone();
        for tool in ["neuralchroma_visual_diff", "aimp_visual_diff"] {
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
                "name":tool,"arguments":{"steps":[{"command":"layer.create","arguments":{"name":"Mark"}}]}}});
            let (_, _, response) = handle_neuralchroma_mcp_rpc(&|_| {}, &worker, &agent,
                &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), None);
            let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
            assert_eq!(result["isError"], true, "{result}");
            assert!(response.contains("Multiple documents"), "{response}");
        }
        for before in [a, b] {
            let after = protected_test_request(&worker, &before, "document.snapshot", json!({}));
            for key in ["revision", "layers", "history", "dirty"] {
                assert_eq!(after["snapshot"][key], before[key]);
            }
        }
    }

    #[test]
    fn real_worker_mcp_restart_rejects_reused_document_until_rebound() {
        let worker = Arc::new(Mutex::new(require_worker_for_integration_test().expect("build gimp-next-worker")));
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let call = |tool, args| mcp_test_call(&worker, &agent, "old-client", tool, args);
        let mut temps = TempFileGuard::default();
        let fixture = default_fixtures().f0_path;
        let [t, a, b] = ["T", "A", "B"].map(|name| {
            let path = temps.path(&std::env::temp_dir(), name, "xcf");
            std::fs::copy(&fixture, &path).unwrap();
            path
        });
        let open = |path: &Path| protected_test_request(&worker, &Value::Null,
            "document.open", json!({"path":path}))["snapshot"].clone();
        let temp = open(&t);
        let original = open(&a);
        open(&b);
        protected_test_request(&worker, &temp, "document.close", json!({}));
        assert_eq!(original["document"], "doc-2");
        assert_eq!(original["incarnation"], 2);
        let activate = "neuralchroma_document_activate";
        assert_eq!(call(activate, json!({"document":"doc-2"}))["isError"], false);
        let old = resolve_mcp_document(&worker, &agent, Some("old-client"), &json!({}), true).unwrap();
        assert_eq!(old.worker_session, original["session"]);

        // Restart directly to exercise UUID validation even without the desktop restart hook.
        worker.lock().unwrap().restart().unwrap();
        let reopened = open(&a);
        let other = open(&b);
        assert_eq!(reopened["document"], "doc-1");
        assert_eq!(other["document"], original["document"]);
        assert_eq!(other["incarnation"], original["incarnation"]);
        assert_ne!(other["session"], original["session"]);
        agent.enter_worker(other["session"].as_str().unwrap());
        agent.set_active_doc(other["session"].as_str().unwrap(), Some("doc-2".into()), Some(2), None);
        let batch = "neuralchroma_batch_execute";
        let edit = json!({"steps":[{"command":"layer.create","arguments":{"name":"Agent mark"}}]});
        let rejected = call(batch, edit.clone());
        assert_eq!(rejected["isError"], true, "{rejected}");
        let message = rejected["content"][0]["text"].as_str().unwrap();
        for hint in ["STALE_SESSION", "neuralchroma_documents_list", "neuralchroma_document_activate"] {
            assert!(message.contains(hint), "{message}");
        }
        // A previously resolved request cannot race the restart either.
        assert!(old.request(&mut worker.lock().unwrap(), "layer.create", json!({"name":"Late"}))
            .unwrap_err().contains("STALE_SESSION"));
        let report = call("neuralchroma_provenance_report", json!({}));
        assert_eq!(report["isError"], true, "{report}");
        assert!(report.to_string().contains("STALE_SESSION"));
        let resource = json!({"jsonrpc":"2.0","id":2,"method":"resources/read",
            "params":{"uri":"neuralchroma://provenance.json"}});
        let (_, _, response) = handle_neuralchroma_mcp_rpc(&|_| {}, &worker, &agent,
            &std::env::temp_dir(), "POST", "/mcp", &resource.to_string(), Some("old-client"));
        let response: Value = serde_json::from_str(&response).unwrap();
        let error = response["error"]["message"].as_str().unwrap();
        assert!(error.contains("STALE_SESSION") && error.contains(activate), "{error}");
        assert_eq!(call(batch, edit.clone())["isError"], true);
        assert_eq!(call(activate, json!({"document":"doc-1"}))["isError"], false);
        assert_eq!(call(batch, edit.clone())["isError"], false);
        assert_eq!(fetch_document_snapshot(&worker, "doc-1", 1).unwrap()["layers"][0]["name"], "Agent mark");
        agent.invalidate_worker_session();
        assert_eq!(call(batch, edit)["isError"], true);
        let after = fetch_document_snapshot(&worker, "doc-2", 2).unwrap();
        for key in ["revision", "layers", "history", "dirty"] {
            assert_eq!(after[key], other[key], "B's {key} changed");
        }
    }

    #[test]
    fn wave1_mcp_session_binding_and_undo_floor() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let call = |session, tool, args| mcp_test_call(&worker, &agent, session, tool, args);
        let success = |value: Value| {
            assert_eq!(value["isError"], false, "{value}");
        };
        let doc = &snap["document"];
        success(call("first", "neuralchroma_activate_document", json!({"document":doc})));
        success(call("second", "neuralchroma_create_document", json!({"width":64,"height":64})));
        let other = agent.observe_worker(Some("second"), snap["session"].as_str().unwrap(), false).unwrap().unwrap();
        agent.set_active_doc(&other.worker_session, Some(other.document.clone()), Some(other.incarnation), None);
        let undo = "neuralchroma_undo_redo";
        let rejected = call("first", undo, json!({"action":"undo"}));
        assert_eq!(rejected["isError"], true, "{rejected}");
        assert!(rejected.to_string().contains("Refusing to undo a user edit"), "{rejected}");
        let batch = "neuralchroma_batch_execute";
        let steps = json!([{"command":"layer.create","arguments":{"name":"Agent mark"}}]);
        success(call("first", batch, json!({"steps":steps, "atomic":true})));
        let snapshot = || protected_test_request(&worker, &snap, "document.snapshot", json!({}))["snapshot"].clone();
        assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
        let ui = other.snapshot(&worker).unwrap();
        assert_ne!(ui["layers"][0]["name"], "Agent mark");
        assert_eq!(call("first", batch, json!({"document":doc,"incarnation":999,"steps":steps}))["isError"], true);
        assert_eq!(call("first", undo, json!({"action":"undo","steps":2}))["isError"], true);
        assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
        success(call("first", undo, json!({"action":"undo"})));
        assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
        assert_eq!(call("first", undo, json!({"action":"undo"}))["isError"], true);
        let bypass = call("first", undo, json!({"action":"undo","allowUserUndo":true}));
        assert_eq!(bypass["isError"], true, "{bypass}");
        let batch_bypass = call("first", batch, json!({"steps":[
            {"command":"history.undo","allowUserUndo":true,"arguments":{}}
        ]}));
        assert_eq!(batch_bypass["isError"], true, "{batch_bypass}");
        assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
        success(call("second", batch, json!({"document":doc,"incarnation":snap["incarnation"],"steps":steps})));
        assert_eq!(call("first", undo, json!({"action":"undo"}))["isError"], true);
        assert_eq!(snapshot()["layers"][0]["name"], "Agent mark");
        success(call("second", undo, json!({"document":doc,"action":"undo"})));
        assert_eq!(snapshot()["layers"][0]["name"], "Unsaved user edit");
    }

    #[test]
    fn wave1_locks_and_text_rasterization_are_undo_safe() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let id = &snap["layers"][0]["id"];
        let request = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let locked = |cmd, args| {
            let env = worker.lock().unwrap().request(cmd, snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(env["error"]["code"], "TARGET_LOCKED", "{cmd}: {env}");
        };
        let lock = |component, value| request("layer.setLockContent",
            json!({"layerId":id,"component":component,"locked":value}));
        request("mask.add", json!({"layerId":id}));
        lock("mask", true);
        locked("mask.invert", json!({"layerId":id}));
        locked("mask.delete", json!({"layerId":id}));
        locked("mask.add", json!({"layerId":id,"replace":true}));
        locked("mask.fromPng", json!({"layerId":id,"path":std::env::temp_dir()}));
        lock("mask", false);
        lock("layer", true);
        locked("layer.delete", json!({"layerId":id}));
        locked("layer.replacePixels", json!({"layerId":id,"path":std::env::temp_dir()}));
        locked("mask.delete", json!({"layerId":id,"apply":true}));
        locked("layer.applyLut", json!({"layerId":id,"preset":"matte-film","asNewLayer":false}));
        let new = request("layer.applyLut", json!({"layerId":id,"preset":"matte-film","asNewLayer":true}));
        assert_eq!(new["snapshot"]["layers"][0]["lockContent"], false);
        let text = request("text.create", json!({"content":"Wave","size":16,"x":1,"y":1}));
        let tid = &text["layerId"];
        assert_eq!(text["snapshot"]["layers"][0]["kind"], "text");
        let lut = request("layer.applyLut", json!({"layerId":tid,"preset":"matte-film","asNewLayer":false}));
        assert_eq!(lut["snapshot"]["layers"][0]["kind"], "layer");
        let restored = request("history.undo", json!({}));
        assert_eq!(restored["snapshot"]["layers"][0]["kind"], "text");
        let path = std::env::temp_dir().join(format!("nc-text-{}.rgba", snap["session"].as_str().unwrap()));
        std::fs::write(&path, [255u8; 16]).unwrap();
        let replaced = request("layer.replacePixels", json!({"layerId":tid,"path":path,"raw":true,"width":2,"height":2}));
        std::fs::remove_file(path).unwrap();
        assert_eq!(replaced["snapshot"]["layers"][0]["kind"], "layer");
        assert_eq!(replaced["snapshot"]["layers"][0]["id"], *tid);
        assert_eq!(request("history.undo", json!({}))["snapshot"]["layers"][0]["kind"], "text");
    }

    #[test]
    fn wave1_psd_export_rejects_missing_layer() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let bad = json!({"id":"layer-999999","name":"Lost layer"});
        let source = PsdSource { worker: &worker, document: snap["document"].as_str().unwrap(),
            incarnation: snap["incarnation"].as_u64().unwrap(), session: snap["session"].as_str().unwrap(),
            revision: snapshot_revision(&snap).unwrap() };
        let err = export_psd_nodes_bottom_up(&source, &[bad], 8, &std::env::temp_dir(), &unique_work_stem("test"), &mut 0, &mut Vec::new()).unwrap_err();
        assert!(err.contains("Lost layer"), "{err}");
    }

    #[test]
    fn wave1_jpeg_trailing_video_is_allowed_but_truncation_is_not() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let path = std::env::temp_dir().join(format!("nc-tail-{}.jpg", snap["session"].as_str().unwrap()));
        protected_test_request(&worker, &snap, "document.exportImage",
            json!({"destPath":path, "format":"jpeg","quality":90}));
        let mut jpeg = std::fs::read(&path).unwrap();
        assert!(jpeg.ends_with(&[0xff, 0xd9]));
        let end = jpeg.len();
        jpeg.extend_from_slice(b"\x00\x00\x00\x18ftypisom");
        std::fs::write(&path, &jpeg).unwrap();
        let opened = protected_test_request(&worker, &Value::Null, "document.importImage", json!({"path":path}));
        assert_eq!(opened["snapshot"]["width"], 64);
        std::fs::write(&path, &jpeg[..end - 2]).unwrap();
        let env = worker.lock().unwrap().request("document.importImage", None, None, None, json!({"path":path})).unwrap().0;
        assert_eq!(env["ok"], false);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn wave1_group_mask_crops_document_at_child_offset() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let req = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let group = req("layer.create", json!({"kind":"group"}));
        let gid = &group["layerId"];
        let child = req("layer.create", json!({"parentId":gid,"position":0}));
        let lid = &child["layerId"];
        let path = std::env::temp_dir().join(format!("nc-group-{}.png", snap["session"].as_str().unwrap()));
        std::fs::write(&path, formats::encode_rgba_png(4, 3, &[255;48])).unwrap();
        req("layer.replacePixels", json!({"layerId":lid, "path":path}));
        req("layer.translate", json!({"layerId":lid,"dx":13,"dy":19}));
        let mut rgba = vec![0u8; 64 * 64 * 4];
        for p in rgba.chunks_exact_mut(4) { p[3] = 255; }
        rgba[(19 * 64 + 13) * 4..(19 * 64 + 15) * 4].fill(255);
        std::fs::write(&path, formats::encode_rgba_png(64, 64, &rgba)).unwrap();
        req("mask.fromPng", json!({"layerId":gid,"path":path}));
        let out = req("layer.exportPng", json!({"layerId":gid,"mask":true,"raw":true,"path":path}));
        assert_eq!((out["x"].as_i64(), out["y"].as_i64()), (Some(13), Some(19)));
        assert_eq!(std::fs::read(&path).unwrap(), [255,255,0,0,0,0,0,0,0,0,0,0]);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn lut_alias_advances_only_for_new_layers() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let source = &snap["layers"][0]["id"];
        let rename =
            |name| json!({"command":"layer.rename","arguments":{"layerId":"$lastLayer","name":name}});
        let steps = [
            json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"matte-film"}}),
            rename("Default LUT"),
            json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"teal-orange","asNewLayer":true}}),
            json!({"command":"layer.applyLut","arguments":{"layerId":source,"preset":"noir-bw","asNewLayer":false}}),
            rename("Explicit LUT"),
        ];
        let out = execute_agent_steps_core(
            &worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(),
            &steps,
            "external-agent",
            true,
            None,
            snap["session"].as_str(),
            None,
            |_| {},
        )
        .unwrap();
        let layers = out["snapshot"]["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 3);
        assert_eq!(&out["results"][3]["data"]["layerId"], source);
        for (idx, name) in [(0, "Default LUT"), (2, "Explicit LUT"), (3, "Unsaved user edit")] {
            let id = &out["results"][idx]["data"]["layerId"];
            assert_eq!(layers.iter().find(|l| &l["id"] == id).unwrap()["name"], name);
        }
    }

    #[test]
    fn non_creating_layer_commands_preserve_last_layer_alias() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let original = &snap["layers"][0]["id"];
        let steps = [
            json!({"command":"layer.create","arguments":{"name":"Transparent"}}),
            json!({"command":"layer.pickAt","arguments":{"x":4,"y":4},"saveAs":"picked"}),
            json!({"command":"layer.rasterize","arguments":{"layerId":"picked"}}),
            json!({"command":"layer.rename","arguments":{"layerId":"$lastLayer","name":"Created layer"}}),
        ];
        let out = execute_agent_steps_core(
            &worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(),
            &steps,
            "external-agent",
            true,
            None,
            snap["session"].as_str(),
            None,
            |_| {},
        )
        .unwrap();
        let results = &out["results"];
        assert_eq!(&results[1]["data"]["layerId"], original);
        assert_eq!(&results[2]["data"]["layerId"], original);
        let layers = out["snapshot"]["layers"].as_array().unwrap();
        assert_eq!(
            layers.iter().find(|l| l["id"] == results[0]["data"]["layerId"]).unwrap()["name"],
            "Created layer"
        );
        assert_eq!(layers.iter().find(|l| &l["id"] == original).unwrap()["name"], "Unsaved user edit");
    }

    #[test]
    fn exchange_seq_advances_monotonically_across_same_revision_save() {
        let Some(mut host) = require_worker_for_integration_test() else { return };
        let (created, _, _) =
            host.request("document.create", None, None, None, json!({"width":32,"height":32})).unwrap();
        assert_eq!(created["ok"], true, "{created}");
        let snap = &created["data"]["snapshot"];
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "nc-same-revision", "xcf");
        let (saved, _, _) = host
            .request_bound(
                "document.save",
                snap["session"].as_str(),
                snap["document"].as_str(),
                snap["incarnation"].as_u64(),
                snap["revision"].as_i64(),
                json!({"destPath":path}),
            )
            .unwrap();
        assert_eq!(saved["ok"], true, "{saved}");
        assert!(path.is_file());
        assert_eq!(saved["data"]["snapshot"]["revision"], snap["revision"]);
        for env in [&created, &saved] {
            assert_eq!(env["data"]["snapshot"]["exchangeSeq"], env["exchangeSeq"]);
            assert_eq!(env["data"]["snapshot"]["session"], host.session_id().unwrap());
        }
        assert!(saved["exchangeSeq"].as_u64().unwrap() > created["exchangeSeq"].as_u64().unwrap());
    }

    #[test]
    fn vision_conflict_and_auto_name_guard_preserve_intervening_user_edits() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let session = snap["session"].as_str().unwrap();
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let dir = std::env::temp_dir().join(unique_work_stem("nc-vision"));
        let conflicts = dir.join("conflicts");
        std::fs::create_dir(&dir).unwrap();
        let mut temps = TempFileGuard::default();
        let source = temps.path(&dir, "source", "png");
        let export =
            LayerExport::capture(&worker, session, doc, inc, None, id, &source, false).unwrap();
        assert_eq!(export.revision, snapshot_revision(&snap).unwrap());
        let edited = protected_test_request(
            &worker,
            &snap,
            "layer.rename",
            json!({"layerId":id,"name":"Intervening edit"}),
        );
        let error = ProtectedBatch::begin_bound(&worker, Some(session), doc, inc, Some(export.revision))
            .err()
            .expect("must reject stale auto-name batch");
        assert_eq!(error, "STALE_REVISION: Document changed while background operation was running");
        let result = temps.path(&dir, "processed", "png");
        formats::write_rgba_png(&result, 2, 2, &[255; 16]).unwrap();
        let stale = commit_local_vision(
            &export,
            &conflicts,
            &result,
            json!({"engine":"test"}),
            id,
            "auto-enhance",
            false,
            None,
            None,
            |_| unreachable!(),
        )
        .unwrap();
        let conflict = &stale["staleConflict"];
        assert_eq!(stale["envelope"]["error"]["code"], "STALE_REVISION");
        assert_eq!(conflict["session"], session);
        assert_eq!(conflict["baseRevision"], export.revision);
        assert_eq!(conflict["currentRevision"], edited["snapshot"]["revision"]);
        assert_eq!(conflict["isMask"], false);
        let path = Path::new(conflict["candidatePath"].as_str().unwrap());
        assert!(path.is_file() && !result.exists());
        let place = |expected: &str, layer: &str, action: &str| {
            resolve_vision_conflict_core(
                |_| unreachable!(),
                &worker,
                &conflicts,
                "place-as-layer",
                doc,
                inc,
                expected,
                layer,
                action,
                path,
                false,
            )
        };
        assert!(place("wrong-session", id, "auto-enhance").unwrap_err().starts_with("STALE_SESSION:"));
        assert!(path.is_file());
        let current = fetch_document_snapshot(&worker, doc, inc).unwrap();
        assert_eq!(current["revision"], edited["snapshot"]["revision"]);
        assert_eq!(current["layers"], edited["snapshot"]["layers"]);
        let placed = place(session, id, "auto-enhance").unwrap();
        assert!(!path.exists());
        let layers = placed["envelope"]["data"]["snapshot"]["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 2);
        assert!(layers.iter().any(|l| l["name"] == "AI auto-enhance Result" && l["id"] != id));
        let original = layers.iter().find(|l| l["id"] == id).unwrap();
        assert_eq!(original["name"], "Intervening edit");
        assert_eq!(original["width"], snap["layers"][0]["width"]);

        std::fs::copy(&source, path).unwrap();
        let masked = place(session, id, "lift-subject").unwrap();
        let layers = masked["envelope"]["data"]["snapshot"]["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 3);
        assert!(layers.iter().any(|l| l["id"] != id && l["hasMask"] == true));
        assert!(layers.iter().any(|l| l["id"] == id && l["hasMask"] == false));
        assert!(!path.exists());

        std::fs::copy(&source, path).unwrap();
        let matte = place(session, "layer-999999", "select-sky").unwrap();
        let layers = matte["envelope"]["data"]["snapshot"]["layers"].as_array().unwrap();
        assert!(layers.iter().any(|l| l["name"] == "AI Matte Result"));
        assert!(!path.exists());
        drop(temps);
        assert!(!source.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn rejected_atomic_batch(worker: &Arc<Mutex<WorkerHost>>, snap: &Value, steps: &[Value]) -> String {
        execute_agent_steps_core(
            worker,
            &Arc::new(agent_server::AgentServerManager::new()),
            &std::env::temp_dir(),
            snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(),
            steps,
            "external-agent",
            true,
            None,
            snap["session"].as_str(),
            None,
            |_| {
                assert!(worker.try_lock().is_ok(), "UI callback must run outside the worker lock");
            },
        )
        .unwrap_err()
    }

    #[test]
    fn external_close_rejects_unsaved_changes_and_notifies_on_clean_close() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let mut closed = Vec::new();
        let mut close = || {
            execute_agent_steps_core(
                &worker,
                &agent,
                &std::env::temp_dir(),
                doc,
                inc,
                &[json!({"command":"document.close"})],
                "external-agent",
                false,
                None,
                snap["session"].as_str(),
                None,
                |event| {
                    assert!(worker.try_lock().is_ok());
                    let AgentDocumentEvent::Closed { document, incarnation, session } = event else {
                        panic!("unexpected update after close");
                    };
                    closed.push((document.to_owned(), incarnation, session.to_owned()));
                },
            )
        };
        let error = close().unwrap_err();
        assert!(error.contains("UNSAVED_DOCUMENT:"), "{error}");
        let current = fetch_document_snapshot(&worker, doc, inc).unwrap();
        assert_eq!(current["dirty"], true);
        assert_eq!(current["revision"], snap["revision"]);
        let clean = protected_test_request(&worker, &snap, "history.undo", json!({}));
        assert_eq!(clean["snapshot"]["dirty"], false);
        assert_eq!(clean["snapshot"]["history"]["redoDepth"], 1);
        // Even after undoing back to dirty=false, redo history must still block external close!
        let redo_err = close().unwrap_err();
        assert!(redo_err.contains("UNSAVED_DOCUMENT:"), "{redo_err}");
        // A brand-new untouched scratch document (dirty=false, undoDepth=0, redoDepth=0) may close cleanly.
        let (scratch_env, _, _) = worker
            .lock()
            .unwrap()
            .request("document.create", None, None, None, json!({"width": 32, "height": 32}))
            .unwrap();
        let scratch = &scratch_env["data"]["snapshot"];
        let s_doc = scratch["document"].as_str().unwrap();
        let s_inc = scratch["incarnation"].as_u64().unwrap();
        let out = execute_agent_steps_core(
            &worker,
            &agent,
            &std::env::temp_dir(),
            s_doc,
            s_inc,
            &[json!({"command":"document.close"})],
            "external-agent",
            false,
            None,
            scratch["session"].as_str(),
            None,
            |event| {
                assert!(worker.try_lock().is_ok());
                let AgentDocumentEvent::Closed { document, incarnation, session } = event else {
                    panic!("unexpected update after close");
                };
                closed.push((document.to_owned(), incarnation, session.to_owned()));
            },
        )
        .unwrap();
        assert_eq!(out["snapshot"], Value::Null);
        assert_eq!(closed, [(s_doc.to_owned(), s_inc, scratch["session"].as_str().unwrap().to_owned())]);
        assert_eq!(list_worker_documents(&worker).unwrap().len(), 1);
    }

    #[test]
    fn non_atomic_worker_failure_stops_and_emits_only_applied_steps() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let layer = &snap["layers"][0]["id"];
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let steps = [
            json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Applied"}}),
            json!({"command":"layer.setMode","arguments":{"layerId":layer,"mode":"not-a-mode"}}),
            json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Should never run"}}),
        ];
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let mut updates = Vec::new();
        let err = execute_agent_steps_core(
            &worker,
            &agent,
            &std::env::temp_dir(),
            doc,
            inc,
            &steps,
            "external-agent",
            false,
            None,
            snap["session"].as_str(),
            None,
            |event| {
                if let AgentDocumentEvent::Updated { snapshot, count, .. } = event {
                    updates.push((snapshot["layers"][0]["name"].clone(), count));
                }
            },
        )
        .unwrap_err();
        assert!(err.starts_with("Step 2 (layer.setMode) failed:"), "{err}");
        assert!(err.contains("1 of 3 steps completed before failure"), "{err}");
        assert_eq!(updates, [(json!("Applied"), 1)]);
        assert_eq!(fetch_document_snapshot(&worker, doc, inc).unwrap()["layers"][0]["name"], "Applied");

        // A query has no damage. setResolution omits damage, so even a
        // mixed batch with an explicit damage report needs a full refresh.
        let mut damage = Vec::new();
        let mixed = [
            json!({"command":"layer.setVisibility","arguments":{"layerId":layer,"visible":false}}),
            json!({"command":"image.setResolution","arguments":{"resolutionX":144,"resolutionY":144}}),
        ];
        for (batch, success) in
            [(&[json!({"command":"document.snapshot"})][..], true), (&mixed[..], true), (&steps[..2], false)]
        {
            let result = execute_agent_steps_core(
                &worker,
                &agent,
                &std::env::temp_dir(),
                doc,
                inc,
                batch,
                "external-agent",
                true,
                None,
                snap["session"].as_str(),
                None,
                |event| {
                    if let AgentDocumentEvent::Updated { dirty, .. } = event {
                        damage.push(json!(dirty));
                    }
                },
            );
            assert_eq!(result.is_ok(), success, "{result:?}");
        }
        assert_eq!(damage, [json!([]), Value::Null, Value::Null]);
    }

    #[test]
    fn failed_local_transaction_restores_pixels_and_undo_boundary() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let mut temps = TempFileGuard::default();
        let raw = temps.path(&std::env::temp_dir(), "nc-rollback", "rgba");
        std::fs::write(&raw, [255u8; 64 * 64 * 4]).unwrap();
        let (batch, _) = ProtectedBatch::begin_bound(
            &worker,
            snap["session"].as_str(),
            snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(),
            snap["revision"].as_i64(),
        )
        .unwrap();
        let err =
            batch
                .transaction(|batch| {
                    batch.commit("layer.replacePixels", json!({
                "layerId":snap["layers"][0]["id"], "path":raw, "raw":true, "width":64, "height":64,
            }))?;
                    batch.commit("text.create", json!({"content":"bad size", "fontSize":-1}))
                })
                .unwrap_err();
        assert!(err.contains("rolled back 1"), "{err}");
        let data = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(data["snapshot"]["history"]["undoTopId"], snap["history"]["undoTopId"]);
        let sample = protected_test_request(
            &worker,
            &snap,
            "color.sample",
            json!({"x":32,"y":32,"scope":"merged","radius":1}),
        );
        assert_eq!(sample["srgbHex"], "#2060c0");
    }

    #[test]
    fn atomic_rollback_survives_undo_stack_eviction_at_flat_depth() {
        let Some(mut host) = test_worker_with_undo_limit(Some(3)) else { return };
        let (created, _, _) =
            host.request("document.create", None, None, None, json!({"width":32,"height":32})).unwrap();
        let snap = &created["data"]["snapshot"];
        assert_eq!(snap["history"]["undoTopId"], 0);
        let worker = Arc::new(Mutex::new(host));
        let rename = |name| json!({"layerId":snap["layers"][0]["id"],"name":name});
        let mut ids = Vec::new();
        for name in ["First", "Second", "Third"] {
            let data = protected_test_request(&worker, snap, "layer.rename", rename(name));
            ids.push(snapshot_undo_top_id(&data["snapshot"]).unwrap());
            assert_eq!(data["snapshot"]["history"]["undoDepth"], ids.len());
        }
        assert!(ids[0] > 0 && ids[0] < ids[1] && ids[1] < ids[2]);
        let error = rejected_atomic_batch(
            &worker,
            snap,
            &[
                json!({"command":"layer.rename","arguments":rename("Transient")}),
                json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}),
            ],
        );
        assert!(error.contains("atomic rollback undid 1"), "{error}");
        // Depth was three at the baseline and after the push. Only two
        // user entries should now remain, with the same identities.
        let data = protected_test_request(&worker, snap, "document.snapshot", json!({}));
        assert_eq!(data["snapshot"]["history"]["undoDepth"], 2);
        assert_eq!(data["snapshot"]["history"]["undoCount"], 2);
        assert_eq!(data["snapshot"]["history"]["undoTopId"], ids[2]);
        assert_eq!(data["snapshot"]["layers"][0]["name"], "Third");
        for (name, id) in [("Second", ids[1]), ("First", 0)] {
            let data = protected_test_request(&worker, snap, "history.undo", json!({}));
            assert_eq!(data["snapshot"]["layers"][0]["name"], name);
            assert_eq!(data["snapshot"]["history"]["undoTopId"], id);
        }
    }

    #[test]
    fn atomic_rollback_reports_evicted_boundary_or_batch_entry() {
        let Some(mut host) = test_worker_with_undo_limit(Some(2)) else { return };
        let (created, _, _) =
            host.request("document.create", None, None, None, json!({"width":32,"height":32})).unwrap();
        let snap = &created["data"]["snapshot"];
        let worker = Arc::new(Mutex::new(host));
        let rename = |name| json!({"layerId":snap["layers"][0]["id"],"name":name});
        for (count, reason, remaining) in [
            (2, "Baseline undo boundary evicted; rollback cannot be verified", "User"),
            (3, "Undo entry evicted during atomic rollback", "Batch one"),
        ] {
            let _ = protected_test_request(&worker, snap, "layer.rename", rename("User"));
            let mut steps: Vec<_> = ["Batch one", "Batch two", "Batch three"]
                .into_iter()
                .take(count)
                .map(|name| json!({"command":"layer.rename","arguments":rename(name)}))
                .collect();
            steps.push(json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}));
            let docs = worker.lock().unwrap().uncertain_docs.clone();
            let mut observed = false;
            let error = execute_agent_steps_core(&worker, &Arc::new(agent_server::AgentServerManager::new()),
                &std::env::temp_dir(), snap["document"].as_str().unwrap(), snap["incarnation"].as_u64().unwrap(),
                &steps, "external-agent", true, None, snap["session"].as_str(), None, |event| {
                    if let AgentDocumentEvent::Uncertain { code: "INCOMPLETE_ROLLBACK", exchange_seq: Some(seq), .. } = event {
                        assert_eq!(docs.lock().unwrap().pending.values().next(), Some(&seq));
                        let mut temps = TempFileGuard::default();
                        let path = temps.path(&std::env::temp_dir(), "rollback", "xcf");
                        let current = protected_test_request(&worker, snap, "document.state", json!({}));
                        protected_test_request(&worker, snap, "document.save",
                            json!({"destPath":path,"expectedRevision":current["revision"]}));
                        record_uncertain_event(&docs, &event);
                        assert!(docs.lock().unwrap().pending.is_empty());
                        observed = true;
                    }
                }).unwrap_err();
            assert!(observed);
            let report: Value = serde_json::from_str(&error).unwrap();
            assert_eq!(report["uncertainOutcome"], true);
            assert_eq!(report["rollbackStatus"], "incomplete");
            assert_eq!(report["rollbackError"], reason);
            let data = protected_test_request(&worker, snap, "document.snapshot", json!({}));
            assert_eq!(data["snapshot"]["layers"][0]["name"], remaining);
            assert_eq!(data["snapshot"]["history"]["undoTopId"], 0);
        }
    }

    #[test]
    fn atomic_preflight_preserves_unsaved_pixels_history_and_layer_locks() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let missing = json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}});
        let lock = json!({"command":"layer.setLockContent","arguments":{
            "layerId":snap["layers"][0]["id"], "locked":true
        }});
        let create = json!({"command":"layer.create","arguments":{"name":"Temp"}});
        let mode = |extra: Value| {
            let mut args = json!({"layerId":snap["layers"][0]["id"], "mode":"multiply"});
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            json!({"command":"layer.setMode","arguments":args})
        };
        for steps in [
            vec![create.clone(), mode(json!({"preview":true}))],
            vec![create.clone(), mode(json!({"baselineMode":"normal"}))],
            vec![json!({"command":"document.close"}), missing.clone()],
            vec![json!({"command":"history.undo"}), create.clone(), missing.clone()],
            vec![lock, missing],
            // A late policy denial must prevent even an undoable first edit.
            vec![create, json!({"command":"document.save"})],
        ] {
            let err = rejected_atomic_batch(&worker, &snap, &steps);
            assert!(err.contains("preflight"), "{err}");
            let current = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
            let after = &current["snapshot"];
            assert_eq!(after["revision"], snap["revision"]);
            assert_eq!(after["history"]["undoDepth"], 1);
            assert_eq!(after["layers"][0]["name"], "Unsaved user edit");
            assert_eq!(after["layers"][0]["lockContent"], false);
            let sample = protected_test_request(
                &worker,
                &snap,
                "color.sample",
                json!({"x":32,"y":32,"scope":"merged","radius":1}),
            );
            assert_eq!(sample["srgbHex"], "#2060c0");
        }
    }

    #[test]
    fn atomic_filter_and_opacity_shortcuts_chain_revisions_and_undo_together() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let layer = &snap["layers"][0]["id"];
        let path = std::env::temp_dir().join(format!("nc-layer-{}.png", snap["session"].as_str().unwrap()));
        let export =
            protected_test_request(&worker, &snap, "layer.exportPng", json!({"layerId":layer, "path":path}));
        std::fs::remove_file(path).unwrap();
        assert_eq!(export["revision"], snap["revision"]);
        let error = rejected_atomic_batch(
            &worker,
            &snap,
            &[
                json!({"command":"filter.commitLive","arguments":{
                    "layerId":layer,"operation":"gegl:exposure","properties":{"exposure":0.5}
                }}),
                json!({"command":"opacity.commit","arguments":{"layerId":layer,"opacity":0.4}}),
                json!({"command":"layer.rename","arguments":{"layerId":"missing","name":"Fail"}}),
            ],
        );
        assert!(error.contains("Step 3") && error.contains("undid 2"), "{error}");
        let current = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        let after = &current["snapshot"];
        assert_eq!(after["history"]["undoDepth"], 1);
        assert_eq!(after["layers"][0]["opacity"], snap["layers"][0]["opacity"]);
        assert_eq!(after["layers"][0]["filters"], snap["layers"][0]["filters"]);
    }

    fn near_limit_document(headroom: usize) -> (Mutex<WorkerHost>, Value) {
        // Size the name from an ordinary worker reply so metadata changes
        // don't move the clean create above (or the mask below) the limit.
        let mut host = require_worker_for_integration_test().unwrap();
        let mut probe = host.request("document.create", None, None, None,
            json!({"name":"X","width":8,"height":8})).unwrap().0;
        for key in ["exchangeSeq", "hostMs"] { probe.as_object_mut().unwrap().remove(key); }
        for key in ["exchangeSeq", "session"] {
            probe["data"]["snapshot"].as_object_mut().unwrap().remove(key);
        }
        let padding = worker::MAX_JSON_BYTES - probe.to_string().len() - headroom;
        let created = host.request("document.create", None, None, None,
            json!({"name":"X".repeat(padding),"width":8,"height":8})).unwrap().0;
        assert_eq!(created["ok"], true, "{}", created["error"]);
        (Mutex::new(host), created["data"]["snapshot"].clone())
    }

    #[test]
    fn wave16_normal_save_falls_back_when_the_layer_tree_alone_is_oversized() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let mut host = worker.lock().unwrap();
        let mut call = |cmd: &str, args| host.request_bound(cmd, snap["session"].as_str(),
            snap["document"].as_str(), snap["incarnation"].as_u64(), None, args).unwrap().0;
        for _ in 0..2 {
            let begin = call("filter.previewBegin", json!({"operation":"gegl:exposure",
                "layerId":snap["layers"][0]["id"], "properties":{"exposure":0.5},
                "name":"F".repeat(worker::MAX_JSON_BYTES / 2)}));
            assert_eq!(begin["ok"], true, "{}", begin["error"]);
            let result = call("filter.commitLive", json!({"previewId":begin["data"]["previewId"]}));
            assert!(result["ok"] == true || worker_outcome_uncertain(&result), "{}", result["error"]);
        }
        assert!(worker_outcome_uncertain(&call("document.snapshot", json!({}))));
        let state = call("document.state", json!({}));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "large-tree", "xcf");
        let save = call("document.save", json!({"destPath":path, "expectedRevision":state["data"]["revision"]}));
        assert_eq!(save["ok"], true, "{}", save["error"]);
        assert_eq!(save["data"]["state"]["dirty"], false);
        assert_eq!(save["data"]["savedRevision"], state["data"]["revision"]);
        assert!(path.is_file());
        assert!(host.uncertain_docs.lock().unwrap().pending.is_empty());

        host.restart().unwrap();
        let opened = host.request("document.open", None, None, None, json!({"path":path})).unwrap().0;
        assert_eq!(opened["ok"], true, "{}", opened["error"]);
        assert_eq!(opened["data"]["compact"], true, "open response bytes: {}", opened.to_string().len());
        assert!(opened.to_string().len() < 4096);
        let state = &opened["data"]["state"];
        assert!(state["history"]["undoDepth"].is_number());
        assert_eq!(state["session"], opened["session"]);
        assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
        let mut bound = |cmd, args| host.request_bound(cmd, state["session"].as_str(),
            state["document"].as_str(), state["incarnation"].as_u64(), None, args).unwrap();
        assert!(worker_outcome_uncertain(&bound("document.snapshot", json!({})).0));
        assert_eq!(bound("document.state", json!({})).0["data"], *state);
        let (tile, pixels, _) = bound("projection.readRect", json!({"x":0,"y":0,"width":8,"height":8,"scale":1}));
        assert_eq!(tile["ok"], true, "{tile}");
        assert_eq!(pixels.len(), 8 * 8 * 4);
        let export = temps.path(&std::env::temp_dir(), "large-export", "png");
        let exported = bound("document.exportImage", json!({"destPath":export, "format":"png"})).0;
        assert_eq!(exported["ok"], true, "{}", exported["error"]);
        assert_eq!(image::image_dimensions(&export).unwrap(), (8, 8));
        let copy = temps.path(&std::env::temp_dir(), "large-copy", "xcf");
        for (cmd, dest, compact) in [("document.save", &path, false), ("document.saveCopy", &copy, true)] {
            let saved = bound(cmd, json!({"destPath":dest, "expectedRevision":state["revision"], "compact":compact})).0;
            assert_eq!(saved["ok"], true, "{}", saved["error"]);
            assert!(saved["data"]["state"]["history"].is_object() && dest.is_file());
        }
        for (cmd, source) in [("document.open", copy), ("document.importImage", export)] {
            let compact = host.request(cmd, None, None, None, json!({"path":source, "compact":true})).unwrap().0;
            assert_eq!(compact["data"]["compact"], true, "{}", compact["error"]);
            assert!(compact.to_string().len() < 4096);
            let id = &compact["data"]["state"];
            if cmd == "document.importImage" {
                assert_eq!(id["imported"], true);
                assert_eq!(id["importedPath"], json!(source));
            }
            assert_eq!(host.request_bound("document.close", id["session"].as_str(),
                id["document"].as_str(), id["incarnation"].as_u64(), None, json!({})).unwrap().0["ok"], true);
        }
        assert_eq!(worker_documents_in_session(&mut host).unwrap().1.len(), 1);
        drop(host);
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        for atomic in [false, true] {
            let result = mcp_test_call(&worker, &agent, "inspect", "neuralchroma_batch_execute",
                json!({"atomic":atomic,"document":state["document"],"steps":[{"command":"document.state","arguments":{}}]}));
            assert_eq!(result["isError"], false, "{result}");
            let response: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(response["results"][0]["data"]["document"], state["document"]);
            assert!(response["snapshot"].is_null());
        }
    }

    #[test]
    fn wave17_deferred_uploads_keep_their_original_canvas() {
        let (worker, first) = wave2_document(json!({"width":8,"height":8}));
        let second = protected_test_request(&worker, &Value::Null, "document.create",
            json!({"width":16,"height":16}))["snapshot"].clone();
        let root = std::env::temp_dir().join(unique_work_stem("wave17-canvases"));
        let stage = |doc: &Value| {
            let context = McpBindingContext {
                worker: &worker, session: doc["session"].as_str(), document: doc["document"].as_str(),
                incarnation: doc["incarnation"].as_u64().unwrap(), active_layer_id: None, scope: Some("canvas"),
            };
            let binding = McpCanvasBinding {
                source: "full-canvas".into(), format: "scenario-asset".into(), disk_path: None,
            };
            resolve_mcp_bindings(context, &root, Some([("input".into(), binding)].into()), &mut json!({})).unwrap()
        };
        let (_, a, owner_a) = stage(&first);
        let (_, b, owner_b) = stage(&second);
        assert_ne!(a[0].file_path, b[0].file_path);
        assert_eq!(image::image_dimensions(&b[0].file_path).unwrap(), (16, 16));
        drop(owner_b);
        assert!(!b[0].file_path.exists());
        assert_eq!(image::image_dimensions(&a[0].file_path).unwrap(), (8, 8));
        drop(owner_a);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn wave17_doc_command_requires_a_bound_session_before_dispatch() {
        for session in [None, Some(""), Some("  ")] {
            assert_eq!(validate_doc_session(Some("doc-1"), session).unwrap_err().code, "INVALID_ARGUMENT");
        }
        assert!(validate_doc_session(None, None).is_ok());
        assert!(validate_doc_session(Some("doc-1"), Some("W1")).is_ok());
    }

    #[test]
    fn wave17_uncertainty_revokes_exit_until_explicit_discard() {
        let session = "W1";
        let mut guard = NativeDocumentGuard::default();
        guard.enter(Some(session.into()));
        assert!(guard.authorize_exit());
        guard.uncertain(session, "doc-1", 1, Some(21));
        assert!(!guard.allow_exit.load(std::sync::atomic::Ordering::SeqCst));
        guard.allow_exit.store(true, std::sync::atomic::Ordering::SeqCst);
        assert!(guard.exit_veto(0));
        assert!(!guard.authorize_exit());
        guard.discard((session.into(), "doc-1".into(), 2));
        assert!(guard.exit_veto(0));
        guard.discard((session.into(), "doc-1".into(), 1));
        guard.uncertain(session, "doc-1", 1, Some(21));
        assert!(guard.exit_veto(0));
        assert!(guard.authorize_exit());
        assert!(!guard.exit_veto(0));
    }

    #[test]
    fn wave17_corrupt_matte_rollback_publishes_duplicate_restoration() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}));
        let dir = std::env::temp_dir().join(unique_work_stem("conflict"));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("matte.png");
        std::fs::write(&path, b"bad PNG").unwrap();
        let seq = worker.lock().unwrap().exchange_seq();
        let notified = std::cell::Cell::new(false);
        let result = resolve_vision_conflict_core(|event| {
            assert!(worker.try_lock().is_ok());
            let AgentDocumentEvent::Updated { snapshot, dirty: None, count: 0, restored_at: Some(stamp) } = event
                else { panic!("missing rollback update") };
            assert_eq!(stamp.1, seq + 2);
            assert_eq!(snapshot["layers"].as_array().unwrap().len(), 1);
            assert_eq!(snapshot["layers"][0]["mode"], snap["layers"][0]["mode"]);
            notified.set(true);
        }, &worker, &dir, "place-as-layer", snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), snap["session"].as_str().unwrap(),
            snap["layers"][0]["id"].as_str().unwrap(), "lift-subject", &path, false);
        assert!(result.is_err() && notified.get(), "{result:?}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave16_native_quit_is_guarded_before_ui_sync() {
        let docs = UncertainDocs::default();
        docs.lock().unwrap().enter(Some("W1".into()));
        let notify = || record_uncertain_event(&docs, &AgentDocumentEvent::Uncertain {
            document: "doc-1", incarnation: 1, session: "W1", code: "FRAME_TOO_LARGE",
            message: "uncertain", exchange_seq: Some(21), restored_at: None,
        });
        let reply = || should_terminate_reply_for_state(docs.lock().unwrap().pending.len(), false);
        let observe = |cmd, inc, seq| docs.lock().unwrap().observe(cmd, "W1", "doc-1", inc,
            &json!({"ok":true,"exchangeSeq":seq}));
        notify();
        assert_eq!(reply(), NS_TERMINATE_CANCEL);
        observe("document.save", 1, 21);
        observe("document.save", 2, 22);
        observe("document.saveCopy", 1, 23);
        assert_eq!(reply(), NS_TERMINATE_CANCEL);
        observe("document.save", 1, 24);
        notify(); // delayed delivery
        assert_eq!(reply(), NS_TERMINATE_NOW);
        docs.lock().unwrap().uncertain("W1", "doc-1", 1, Some(25));
        assert_eq!(reply(), NS_TERMINATE_CANCEL);
        observe("document.close", 1, 26);
        assert_eq!(reply(), NS_TERMINATE_NOW);
        docs.lock().unwrap().enter(Some("W2".into()));
        notify();
        assert_eq!(reply(), NS_TERMINATE_NOW);
    }

    #[test]
    fn wave16_studio_and_graph_uncertainty_are_bound_before_return() {
        for studio in [true, false] {
            let (worker, snap) = near_limit_document(400);
            let doc = snap["document"].as_str().unwrap();
            let inc = snap["incarnation"].as_u64().unwrap();
            let session = snap["session"].as_str().unwrap();
            let id = &snap["layers"][0]["id"];
            let docs = worker.lock().unwrap().uncertain_docs.clone();
            let mut notified = false;
            let emit = |event: AgentDocumentEvent<'_>| {
                assert_eq!(docs.lock().unwrap().pending.len(), 1);
                let AgentDocumentEvent::Uncertain { document, incarnation, session: origin, .. } = event
                    else { panic!("missing uncertainty") };
                assert_eq!((document, incarnation, origin), (doc, inc, session));
                notified = true;
            };
            let env = if studio {
                let meta = serde_json::from_value(json!({
                    "document":doc, "incarnation":inc, "expectedSession":session, "layerId":id,
                    "width":8, "height":8, "asNewLayerName":"Color Wheels".repeat(15),
                })).unwrap();
                commit_studio_pixels(&worker, &std::env::temp_dir(), meta, vec![255; 256], emit).unwrap()
            } else {
                let begin = protected_test_request(&worker, &snap, "filter.previewBegin",
                    json!({"operation":"gegl:exposure","layerId":id,"name":"F".repeat(1024),
                           "properties":{"exposure":0.5}}));
                let mut env = worker.lock().unwrap().request_bound("filter.commitLive", Some(session),
                    Some(doc), Some(inc), None, json!({"previewId":begin["previewId"]})).unwrap().0;
                assert!(worker_outcome_uncertain(&env));
                report_vision_uncertainty(&mut env, session, doc, inc, emit);
                env
            };
            assert!(notified);
            assert_eq!(env["uncertainOutcome"], true);
            assert_eq!(env["requestDocument"]["session"], session);
        }
    }

    #[test]
    fn wave16_conflict_mask_keeps_duplicate_restoration() {
        // The duplicate includes restoration details, so its ordinary frame
        // is larger than the mask's. Pad only the latter's echoed request ID.
        let (worker, snap) = near_limit_document(3000);
        worker.lock().unwrap().pad_request_id = Some(("mask.fromPng", 4096));
        protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}));
        let dir = std::env::temp_dir().join(unique_work_stem("conflict"));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("matte.png");
        image::RgbaImage::new(8, 8).save(&path).unwrap();
        let stamp = std::cell::Cell::new(None);
        let result = resolve_vision_conflict_core(|event| {
            if let AgentDocumentEvent::Uncertain { restored_at, exchange_seq, .. } = event {
                stamp.set(Some((restored_at, exchange_seq)));
            }
        }, &worker, &dir, "place-as-layer", snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), snap["session"].as_str().unwrap(),
            snap["layers"][0]["id"].as_str().unwrap(), "lift-subject", &path, false);
        assert!(result.is_err_and(|err| err.contains("FRAME_TOO_LARGE")));
        let (restored, failed) = stamp.get().unwrap();
        assert_eq!(restored.unwrap().1 + 1, failed.unwrap());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave15_vision_mask_preserves_uncertain_commit() {
        let (worker, snap) = near_limit_document(24);
        assert_eq!(snap["dirty"], false);
        let mut temps = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let path = temps.path(&dir, "wave15-matte", "png");
        let id = snap["layers"][0]["id"].as_str().unwrap();
        let export = LayerExport::capture(&worker, snap["session"].as_str().unwrap(), snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), None, id, &path, false).unwrap();
        let mut notified = false;
        let result = commit_local_vision(&export, &dir, &path, json!({}), id, "lift-subject",
            false, None, None, |event| {
                let AgentDocumentEvent::Uncertain { document, incarnation, session, code, exchange_seq, .. } = event
                    else { panic!("expected uncertain outcome") };
                assert_eq!((document, incarnation, session), (export.document, export.incarnation, export.session.as_str()));
                assert_eq!(code, "FRAME_TOO_LARGE");
                assert!(exchange_seq.is_some());
                notified = true;
            }).unwrap();
        assert!(notified);
        assert_eq!(result["envelope"]["uncertainOutcome"], true);
        assert_eq!(result["envelope"]["requestDocument"]["session"], snap["session"]);
        let history = protected_test_request(&worker, &snap, "history.list", json!({}));
        assert_eq!(history["undo"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn wave15_oversized_direct_mutation_preserves_restoration_details() {
        let (worker, snap) = near_limit_document(320);
        protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true}));
        let env = worker.lock().unwrap().request("layer.create", snap["document"].as_str(), snap["incarnation"].as_u64(), None,
            json!({"name":"A".repeat(220)})).unwrap().0;
        assert!(worker_outcome_uncertain(&env), "{}", env["error"]);
        let details = &env["error"]["details"];
        assert_eq!(details["document"], snap["document"]);
        assert_eq!(details["incarnation"], snap["incarnation"]);
        assert_eq!(details["restoredPreview"], true);
        let stamp = (details["revision"].as_u64().unwrap(), env["exchangeSeq"].as_u64().unwrap());
        assert_eq!(restoration_stamp(&env), Some(stamp));
        let binding = AgentSessionBinding {
            worker_session: snap["session"].as_str().unwrap().to_owned(),
            document: snap["document"].as_str().unwrap().to_owned(),
            incarnation: snap["incarnation"].as_u64().unwrap(),
        };
        let notified = std::cell::Cell::new(false);
        let error = check_mcp_response(&worker, &binding, &env, &|event| {
            if let AgentDocumentEvent::Uncertain { restored_at, exchange_seq, .. } = event {
                assert_eq!(restored_at, Some(stamp));
                assert_eq!(exchange_seq, Some(stamp.1));
                notified.set(true);
            }
        }).unwrap_err();
        assert!(error.starts_with("FRAME_TOO_LARGE:"));
        assert!(notified.get());
    }

    #[test]
    fn wave14_filter_uncertainty_survives_oversized_restoration_refresh() {
        for atomic in [false, true] {
            check_oversized_filter_restoration(atomic);
        }
    }

    fn check_oversized_filter_restoration(atomic: bool) {
        // The hover fits, but the extra filter metadata exceeds the remaining
        // space even in a plain document.snapshot response without damage.
        let (worker, snap) = wave2_document(json!({
            "name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8
        }));
        let worker = Arc::new(worker);
        let layer = &snap["layers"][0]["id"];
        protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":layer,"mode":"multiply","preview":true}));
        let mut notifications = 0;
        let error = execute_agent_steps_core(
            &worker, &Arc::new(agent_server::AgentServerManager::new()), &std::env::temp_dir(),
            "doc-1", 1, &[json!({"command":"filter.commitLive","arguments":{
                "layerId":layer,"operation":"gegl:exposure","properties":{"exposure":0.5},
                "name":"F".repeat(4096)
            }})], "external-agent", atomic, None, snap["session"].as_str(), Some("filter"),
            |event| {
                let AgentDocumentEvent::Uncertain { document, incarnation, session, code, restored_at, exchange_seq, .. } = event
                    else { panic!("must not publish a stale snapshot") };
                assert_eq!((document, incarnation, code), ("doc-1", 1, "FRAME_TOO_LARGE"));
                assert_eq!(session, snap["session"]);
                let (_, seq) = restored_at.expect("filter begin restored the hover");
                assert!(seq < exchange_seq.unwrap());
                notifications += 1;
            },
        ).unwrap_err();
        let report: Value = serde_json::from_str(&error).expect("structured uncertain error");
        assert_eq!(report["uncertainOutcome"], true);
        assert_eq!(report["code"], "FRAME_TOO_LARGE");
        assert_eq!(notifications, 1);
        assert!(fetch_document_snapshot(&worker, "doc-1", 1).unwrap_err().contains("FRAME_TOO_LARGE"));
        let state = protected_test_request(&worker, &snap, "document.state", json!({}));
        assert!(state.to_string().len() < 2048 && state.get("layers").is_none());
        assert_eq!(state["history"]["undoDepth"], 1);
        assert_eq!(state["session"], snap["session"]);
        let revision = state["revision"].as_u64().unwrap();
        assert!(revision > snap["revision"].as_u64().unwrap() && state["dirty"] == true);
        let mut temps = TempFileGuard::default();
        for (command, compact) in [("document.saveCopy", true), ("document.saveCopy", false), ("document.save", atomic)] {
            let dest = temps.path(&std::env::temp_dir(), "oversized", "xcf");
            let (env, _, _) = worker.lock().unwrap().request_bound(command, snap["session"].as_str(),
                Some("doc-1"), Some(1), None,
                json!({"destPath":dest, "expectedRevision":revision, "compact":compact})).unwrap();
            assert_eq!(env["ok"], true, "{}", env["error"]);
            assert!(dest.metadata().unwrap().len() > 0);
            assert_eq!(env["data"]["savedRevision"], revision);
            if compact || command == "document.saveCopy" {
                assert!(env["data"].get("snapshot").is_none());
                assert_eq!(checkpoint_metadata(&env, snap["session"].as_str().unwrap(), 0, 0, 0).unwrap(),
                    (revision, 8, 8));
            }
        }
        assert_eq!(protected_test_request(&worker, &snap, "document.state", json!({}))["dirty"], false);
        let history = protected_test_request(&worker, &snap, "history.list", json!({}));
        assert_eq!(history["undo"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn wave13_direct_paste_reports_uncertain_commit_and_cleans_staging_files() {
        let (worker, snap) = wave2_document(json!({
            "name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8
        }));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let dir = std::env::temp_dir().join(unique_work_stem("paste"));
        let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
        let uncertain = std::cell::Cell::new(false);
        let paste = |args: Value| {
            let mut args = args;
            args["imageBase64"] = json!(agent_server::encode_base64_str(&png));
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
                "params":{"name":"neuralchroma_add_image_layer","arguments":args}});
            let (_, _, response) = handle_neuralchroma_mcp_rpc(&|event| {
                if let AgentDocumentEvent::Uncertain { document, incarnation, session, code, .. } = event {
                    assert_eq!((document, incarnation, code), ("doc-1", 1, "FRAME_TOO_LARGE"));
                    assert_eq!(snap["session"], session);
                    uncertain.set(true);
                }
            }, &worker, &agent, &dir, "POST", "/mcp", &body.to_string(), Some("paste"));
            serde_json::from_str::<Value>(&response).unwrap()["result"].clone()
        };
        assert_eq!(paste(json!({"parentGroup":"missing"}))["isError"], true);
        let work = dir.join("agent-work");
        assert_eq!(std::fs::read_dir(&work).unwrap().count(), 0);
        {
            let mut temps = TempFileGuard::default();
            assert_ne!(temps.path(&work, "agent-img", "png"), temps.path(&work, "agent-img", "png"));
        }
        protected_test_request(&worker, &snap, "layer.setMode", json!({
            "layerId":snap["layers"][0]["id"],"mode":"multiply","preview":true
        }));
        for i in 1..=16 {
            let result = paste(json!({"name":format!("{i}-{}", "z".repeat(220))}));
            if result["isError"] == true {
                assert!(result.to_string().contains("FRAME_TOO_LARGE"), "{}", result.to_string().chars().take(300).collect::<String>());
                let history = protected_test_request(&worker, &snap, "history.list", json!({}));
                assert_eq!(history["undo"].as_array().unwrap().len(), i);
                break;
            }
        }
        assert!(uncertain.get());
        assert_eq!(std::fs::read_dir(&work).unwrap().count(), 0);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn oversized_worker_response_stops_without_retry_or_speculative_undo() {
        let Some(mut host) = require_worker_for_integration_test() else { return };
        // A long untitled name leaves a few KiB for layer metadata. The tiny
        // layer.create requests fit, but eventually the edited snapshot cannot.
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({"name":"X".repeat(worker::MAX_JSON_BYTES - 4096),"width":8,"height":8}),
            )
            .unwrap();
        assert_eq!(created["ok"], true, "initial snapshot must fit");
        let worker = Arc::new(Mutex::new(host));
        let snap = &created["data"]["snapshot"];
        let steps: Vec<_> = (0..16)
            .map(|i| {
                json!({
                    "command":"layer.create", "arguments":{"name":format!("{i}-{}", "z".repeat(220))}
                })
            })
            .collect();
        let error = rejected_atomic_batch(&worker, snap, &steps);
        let report: Value = serde_json::from_str(&error).expect("structured uncertain outcome");
        assert_eq!(report["code"], "FRAME_TOO_LARGE");
        assert_eq!(report["uncertainOutcome"], true);
        assert_eq!(report["rollbackStatus"], "notAttempted");
        let history = protected_test_request(&worker, snap, "history.list", json!({}));
        assert_eq!(history["undo"].as_array().unwrap().len(), report["step"]);
        assert!(history["redo"].as_array().unwrap().is_empty());
    }

    #[test]
    fn exported_abr_recovers_name_spacing_and_mask() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let call = |cmd: &str, args| protected_test_request(&worker,&snap,cmd,args);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brush.abr");
        let sample = call("paint.captureTip",json!({}));
        let preset = json!({"width":sample["width"],"height":sample["height"],"mask":sample["mask"],
            "spacing":0.37,"roundness":100,"scatter":0,"angle":0,"sampled":true,
            "pressureSize":false,"sizeJitter":0,"opacityJitter":0});
        call("paint.exportAbr",json!({"brushPreset":preset,"destPath":path,"name":"Tinta 雪"}));
        let set = adobe_assets::parse_abr_presets_with_report(&path).unwrap();
        assert_eq!(set.brushes.len(),1);
        let tip=&set.brushes[0];
        assert_eq!(tip.name,"Tinta 雪");
        assert!((tip.spacing-0.37).abs()<0.001);
        assert_eq!(tip.mask.as_deref(),sample["mask"].as_str());
    }

    #[test]
    fn abr_import_paints_the_sampled_nib_and_undo_restores_the_layer() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/NeuralChroma Inks.abr");
        let set = adobe_assets::parse_abr_presets_with_report(&path).unwrap();
        assert_eq!(set.brushes.len(), 8);
        let nib = &set.brushes[0];
        assert_eq!(nib.name, "Flat Nib");
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        let begin = request("paint.begin", json!({
            "tool":"brush", "layerId":snap["layers"][0]["id"], "component":"layer",
            "brushSize":48, "hardness":1.0, "colorHex":"#ff0000", "pressureToOpacity":nib.pressure_opacity,
            "brushPreset":nib, "coords":{"x":32,"y":32,"pressure":1.0}
        }));
        request("paint.commit", json!({"strokeId":begin["strokeId"]}));
        let pixel = |x, y| request("color.sample", json!({"x":x,"y":y,"scope":"merged","radius":1}))["srgbHex"].clone();
        assert_eq!(pixel(22, 22), "#ff0000");
        assert_eq!(pixel(42, 22), "#2060c0");
        request("history.undo", json!({}));
        assert_eq!(pixel(22, 22), "#2060c0");
    }

    #[test]
    fn atomic_busy_interaction_does_not_undo_or_cancel_human_stroke() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let layer = &snap["layers"][0]["id"];
        let begin = protected_test_request(
            &worker,
            &snap,
            "paint.begin",
            json!({
                "tool":"pencil", "layerId":layer, "component":"layer", "brushSize":12,
                "hardness":1.0, "colorHex":"#ff0000", "pressureToOpacity":false,
                "coords":{"x":10,"y":32,"pressure":1.0}
            }),
        );
        let stroke = &begin["strokeId"];
        protected_test_request(
            &worker,
            &snap,
            "paint.append",
            json!({
                "strokeId":stroke, "points":[{"x":54,"y":32,"pressure":1.0,"timeMs":16}]
            }),
        );
        let err = rejected_atomic_batch(
            &worker,
            &snap,
            &[json!({"command":"layer.rename","arguments":{"layerId":layer,"name":"Agent edit"}})],
        );
        assert!(err.contains("BUSY_INTERACTION") && err.contains("undid 0"), "{err}");
        let commit = protected_test_request(&worker, &snap, "paint.commit", json!({"strokeId":stroke}));
        assert_eq!(commit["snapshot"]["layers"][0]["name"], "Unsaved user edit");
        assert_eq!(commit["snapshot"]["history"]["undoDepth"], 2);
        let sample = protected_test_request(
            &worker,
            &snap,
            "color.sample",
            json!({"x":32,"y":32,"scope":"merged","radius":1}),
        );
        assert_eq!(sample["srgbHex"], "#ff0000");
    }

    #[test]
    fn atomic_batch_rollback_uses_exact_undo_depth_and_preserves_user_edits_after_noops() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "AtomicRollbackTest", "width": 64, "height": 64, "fill": "white" }),
            )
            .expect("create doc");
        assert_eq!(created["ok"], true);
        let doc_id = created["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let layer_id = created["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();

        // User performs an edit BEFORE any agent batch runs: rename layer -> undoDepth becomes 1
        let (renamed, _, _) = host
            .request(
                "layer.rename",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id, "name": "User Precious Name" }),
            )
            .expect("user rename");
        assert_eq!(renamed["ok"], true);
        assert_eq!(renamed["data"]["snapshot"]["history"]["undoDepth"], json!(1));

        let worker_arc = Arc::new(Mutex::new(host));
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let work_dir = std::env::temp_dir().join("nc-atomic-rollback-test");

        // Case 1 (tester's exact sequence): no-op setVisibility(same value) + read-only export.estimateSize + failing step
        let steps_noop_then_fail = vec![
            json!({ "command": "layer.setVisibility", "arguments": { "layerId": layer_id, "visible": true } }),
            json!({ "command": "export.estimateSize", "arguments": { "format": "png" } }),
            json!({ "command": "layer.rename", "arguments": { "layerId": "does-not-exist", "name": "Fail" } }),
        ];
        let res1 = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_id,
            inc,
            &steps_noop_then_fail,
            "external-agent",
            true,
            None,
            created["session"].as_str(),
            None,
            |_| {},
        );
        assert!(res1.is_err(), "failing atomic batch must return Err");

        let snap1 = fetch_document_snapshot(&worker_arc, &doc_id, inc).expect("snap1");
        assert_eq!(
            snap1["history"]["undoDepth"],
            json!(1),
            "No-op steps must NOT cause rollback to undo the user's own edit!"
        );
        assert_eq!(
            snap1["layers"][0]["name"],
            json!("User Precious Name"),
            "User's layer rename must remain intact after no-op + fail rollback!"
        );

        // Case 2: no-op + real agent rename + failing step -> rollback undoes ONLY the 1 agent rename!
        let steps_mixed_then_fail = vec![
            json!({ "command": "layer.setVisibility", "arguments": { "layerId": layer_id, "visible": true } }),
            json!({ "command": "layer.rename", "arguments": { "layerId": layer_id, "name": "Temp Agent Name" } }),
            json!({ "command": "layer.delete", "arguments": { "layerId": "nonexistent-layer" } }),
        ];
        let res2 = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_id,
            inc,
            &steps_mixed_then_fail,
            "external-agent",
            true,
            None,
            created["session"].as_str(),
            None,
            |_| {},
        );
        assert!(res2.is_err());

        let snap2 = fetch_document_snapshot(&worker_arc, &doc_id, inc).expect("snap2");
        assert_eq!(snap2["history"]["undoDepth"], json!(1));
        assert_eq!(snap2["layers"][0]["name"], json!("User Precious Name"));

        // Case 3: plugin-pipeline sandbox blocks undeclared layer.rename and rolls back cleanly without saving skills
        let res3 = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_id,
            inc,
            &[json!({ "command": "layer.rename", "arguments": { "layerId": layer_id, "name": "Blocked" } })],
            "plugin-pipeline",
            true,
            Some(&["document:filter".to_string()]),
            None,
            None,
            |_| {},
        );
        assert!(res3.is_err());
        assert!(res3.unwrap_err().contains("layer:write"));
        assert!(agent.list_skills().is_empty(), "Running a plugin pipeline must NEVER create saved skills");
    }

    #[test]
    fn v140_local_mcp_vector_gradients_styles_paths_masks_text_multidoc_and_svg_e2e() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };

        // 1. Multi-document tracking + close auto-fallback
        let (doc_a, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Primary Diagram", "width": 640, "height": 480, "background": "#0f172a" }),
            )
            .expect("create doc A");
        let doc_a_id = doc_a["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let doc_a_inc = doc_a["data"]["snapshot"]["incarnation"].as_u64().unwrap();

        let (doc_b, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Scratch Temp", "width": 128, "height": 128, "background": "white" }),
            )
            .expect("create doc B");
        let doc_b_id = doc_b["data"]["snapshot"]["document"].as_str().unwrap().to_string();
        let doc_b_inc = doc_b["data"]["snapshot"]["incarnation"].as_u64().unwrap();

        let worker_arc = Arc::new(Mutex::new(host));
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let session = doc_b["session"].as_str().unwrap();
        agent.enter_worker(session);
        agent.set_active_doc(session, Some(doc_b_id.clone()), Some(doc_b_inc), None);
        let work_dir = std::env::temp_dir().join("nc-v140-e2e-test");

        let docs_before = list_worker_documents(&worker_arc).expect("list docs");
        assert_eq!(docs_before.len(), 2);

        // Close Scratch Temp via batch_execute -> active_doc MUST auto-fallback to Primary Diagram!
        let close_out = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_b_id,
            doc_b_inc,
            &[json!({ "command": "document.close", "arguments": {} })],
            "external-agent",
            false,
            None,
            Some(session),
            None,
            |_| {},
        )
        .expect("close scratch doc");
        assert_eq!(close_out["results"][0]["ok"], json!(true));
        let fallback = refresh_active_doc_fallback(&worker_arc, &agent, session).expect("fallback to Doc A");
        assert_eq!(fallback, (doc_a_id.clone(), doc_a_inc));

        // 2. batch_execute MUST return query payloads (text.listFonts returns non-empty fonts array!)
        let font_out = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_a_id,
            doc_a_inc,
            &[json!({ "command": "text.listFonts", "arguments": {} })],
            "external-agent",
            true,
            None,
            Some(session),
            None,
            |_| {},
        )
        .expect("list fonts in batch_execute");
        let fonts = font_out["results"][0]["data"]["fonts"].as_array().expect("fonts array preserved");
        assert!(!fonts.is_empty(), "text.listFonts returned empty fonts list");

        // 3. Vector shapes (polygon + rotation + linear gradient + dashed stroke; SVG path + hatch pattern; reversed arrow x1/y1/x2/y2),
        //    multi-stop paint.gradient + mask gradient, layer.applyStyle, layer.addAdjustment + filter.revise,
        //    path.create + path.stroke + path.toSelection + mask.add(selection), layer.groupSelected, text.create(anchor/rotation/spacing), layer.align(relativeTo)!
        let rich_steps = vec![
            json!({
                "command": "shape.create",
                "saveAs": "$valve",
                "arguments": {
                    "kind": "polygon",
                    "name": "Intake Valve",
                    "points": [[120, 80], [220, 80], [200, 180], [140, 180]],
                    "rotation": 21.0,
                    "fillGradient": {
                        "type": "linear",
                        "angle": 135,
                        "stops": [
                            { "offset": 0.0, "color": "#f8fafc", "opacity": 1.0 },
                            { "offset": 0.5, "color": "#94a3b8", "opacity": 1.0 },
                            { "offset": 1.0, "color": "#334155", "opacity": 1.0 }
                        ]
                    },
                    "strokeEnabled": true,
                    "strokeHex": "#38bdf8",
                    "strokeWidth": 2.5,
                    "dashArray": [10.0, 5.0],
                    "lineCap": "square",
                    "lineJoin": "bevel"
                }
            }),
            json!({
                "command": "shape.create",
                "saveAs": "$cam",
                "arguments": {
                    "kind": "path",
                    "name": "Cam Lobe",
                    "svgPath": "M 340 120 C 400 120 430 180 410 240 A 45 45 0 0 1 320 240 Z",
                    "fillOpacity": 0.85,
                    "fillPattern": {
                        "kind": "hatch",
                        "color": "#e2e8f0",
                        "backgroundHex": "#1e293b",
                        "spacing": 8.0,
                        "lineWidth": 1.5,
                        "angle": 45.0,
                        "opacity": 0.9
                    },
                    "strokeEnabled": true,
                    "strokeHex": "#facc15",
                    "strokeOpacity": 0.9,
                    "strokeWidth": 2.0
                }
            }),
            json!({
                "command": "shape.create",
                "saveAs": "$arrow",
                "arguments": {
                    "kind": "arrow",
                    "name": "Flow Arrow",
                    "x1": 520, "y1": 260, "x2": 360, "y2": 90,
                    "strokeEnabled": true,
                    "strokeHex": "#22c55e",
                    "strokeWidth": 3.0
                }
            }),
            json!({
                "command": "layer.applyStyle",
                "arguments": {
                    "layerId": "$valve",
                    "styles": {
                        "globalLightAngle": 120,
                        "dropShadow": { "enabled": true, "color": "#000000", "blur": 8, "distance": 4, "opacity": 0.5 },
                        "bevel": { "enabled": true, "size": 4, "opacity": 0.6 }
                    }
                }
            }),
            json!({
                "command": "layer.create",
                "saveAs": "$shade",
                "arguments": { "kind": "layer", "name": "Metallic Shading", "fill": "transparent" }
            }),
            json!({
                "command": "paint.gradient",
                "arguments": {
                    "layerId": "$shade",
                    "startX": 0, "startY": 0, "endX": 640, "endY": 480,
                    "shape": "linear",
                    "stops": [
                        { "offset": 0.0, "color": "#ffffff", "opacity": 0.8 },
                        { "offset": 0.5, "color": "#64748b", "opacity": 0.4 },
                        { "offset": 1.0, "color": "#020617", "opacity": 0.9 }
                    ]
                }
            }),
            json!({
                "command": "paint.gradient",
                "arguments": {
                    "layerId": "$shade",
                    "target": "mask",
                    "startX": 0, "startY": 0, "endX": 640, "endY": 0,
                    "fgHex": "#ffffff",
                    "bgHex": "#000000"
                }
            }),
            json!({
                "command": "layer.addAdjustment",
                "saveAs": "$adj",
                "arguments": { "kind": "exposure", "name": "Highlight Lift", "clipToBelow": true, "afterLayerId": "$shade" }
            }),
            json!({
                "command": "path.create",
                "arguments": {
                    "name": "Runner Curve",
                    "closed": true,
                    "points": [
                        { "x": 60, "y": 300, "handleOutX": 140, "handleOutY": 260 },
                        { "x": 240, "y": 340, "handleInX": 180, "handleInY": 380 },
                        { "x": 120, "y": 420 }
                    ]
                }
            }),
            json!({
                "command": "path.stroke",
                "arguments": { "pathId": "$lastPath", "layerId": "$shade", "colorHex": "#f43f5e", "lineWidth": 3.0 }
            }),
            json!({
                "command": "path.toSelection",
                "arguments": { "pathId": "$lastPath", "mode": "replace" }
            }),
            json!({
                "command": "mask.add",
                "arguments": { "layerId": "$valve", "init": "selection", "replace": true }
            }),
            json!({
                "command": "select.clear",
                "arguments": {}
            }),
            json!({
                "command": "layer.groupSelected",
                "saveAs": "$partsGroup",
                "arguments": { "layerIds": ["Intake Valve", "Cam Lobe"], "name": "Technical Parts" }
            }),
            json!({
                "command": "text.create",
                "saveAs": "$axisLabel",
                "arguments": {
                    "content": "PRESSURE (BAR)",
                    "name": "Axis Label",
                    "x": 40, "y": 240,
                    "fontSize": 22,
                    "colorHex": "#f8fafc",
                    "anchorX": "center",
                    "anchorY": "middle",
                    "letterSpacing": 2.5,
                    "lineSpacing": 2.0,
                    "rotation": -90.0,
                    "parentId": "Technical Parts"
                }
            }),
            json!({
                "command": "layer.align",
                "arguments": { "layerId": "$arrow", "alignment": "centerH", "relativeTo": "Cam Lobe" }
            }),
        ];

        let rich_out = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_a_id,
            doc_a_inc,
            &rich_steps,
            "external-agent",
            true,
            None,
            Some(session),
            None,
            |_| {},
        )
        .expect("v1.4.0 native Photoshop/vector batch should succeed cleanly");
        assert_eq!(rich_out["executed"], json!(rich_steps.len()));
        assert!(rich_out["results"][3]["data"]["fxLayerId"].as_str().is_some());
        assert!(rich_out["results"][7]["data"]["filterId"].as_str().is_some());
        assert!(rich_out["results"][8]["data"]["pathId"].as_str().is_some());
        assert!(rich_out["results"][13]["data"]["layerId"].as_str().is_some());

        // 4. Native SVG-to-Layers end-to-end execution into real GIMP layers!
        let diagram_svg = r##"
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240">
          <defs>
            <linearGradient id="metal" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#e2e8f0"/>
              <stop offset="100%" stop-color="#475569"/>
            </linearGradient>
          </defs>
          <g id="SVG Engine Block" transform="translate(20, 20)">
            <rect id="Cylinder Wall" x="0" y="0" width="160" height="120" rx="10" fill="url(#metal)" stroke="#0f172a" stroke-width="2"/>
            <circle id="Piston Pin" cx="80" cy="60" r="22" fill="#38bdf8" stroke="#ffffff" stroke-width="2"/>
            <text id="Engine Callout" x="80" y="150" text-anchor="middle" font-size="18" fill="#f8fafc">BORE 86mm</text>
          </g>
        </svg>
        "##;
        let compiled = svg_import::compile_svg_to_layer_steps(
            diagram_svg,
            &svg_import::SvgImportOptions {
                canvas_width: 640.0,
                canvas_height: 480.0,
                parent_group: None,
                root_group_name: None,
                offset_x: 0.0,
                offset_y: 0.0,
                scale: None,
                fit_to_canvas: true,
            },
        )
        .expect("compile svg");
        let svg_out = execute_agent_steps_core(
            &worker_arc,
            &agent,
            &work_dir,
            &doc_a_id,
            doc_a_inc,
            &compiled.steps,
            "external-agent",
            true,
            None,
            Some(session),
            None,
            |_| {},
        )
        .expect("execute compiled SVG into native GIMP layers");
        let sg_str = svg_out["sceneGraph"].to_string();
        assert!(sg_str.contains("SVG Engine Block"), "Missing SVG group in sceneGraph: {sg_str}");
        assert!(sg_str.contains("Cylinder Wall"), "Missing SVG rect in sceneGraph: {sg_str}");
        assert!(sg_str.contains("Piston Pin"), "Missing SVG circle in sceneGraph: {sg_str}");
        assert!(sg_str.contains("BORE 86mm"), "Missing live SVG text in sceneGraph: {sg_str}");
    }

    #[test]
    fn selection_booleans_emit_exact_multi_loop_contours_for_add_subtract_holes_and_islands() {
        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker for selection contour test");

        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "Selection Contours", "width": 400, "height": 400 }),
            )
            .expect("create doc");
        let doc_id = created["data"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["incarnation"].as_u64().unwrap();

        // 1. Base rectangle (40, 40, 200, 200) -> 1 loop with 4 vertices (8 ints)
        let (r1, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 40, "y": 40, "width": 200, "height": 200, "mode": "replace" }),
            )
            .expect("rect replace");
        let c1 = r1["data"]["snapshot"]["selection"]["contours"]
            .as_array()
            .expect("contours array");
        assert_eq!(c1.len(), 1, "single rect should have 1 loop");
        assert_eq!(c1[0].as_array().unwrap().len(), 8, "rect loop should have 4 vertices");

        // 2. Option-Subtract an interior hole (90, 90, 100, 100) -> outer bbox unchanged,
        //    but contours MUST have 2 closed loops (outer boundary + inner hole)!
        let (r2, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 90, "y": 90, "width": 100, "height": 100, "mode": "subtract" }),
            )
            .expect("rect subtract hole");
        let sel2 = &r2["data"]["snapshot"]["selection"];
        assert_eq!(sel2["x"], json!(40));
        assert_eq!(sel2["width"], json!(200));
        let c2 = sel2["contours"].as_array().expect("contours array");
        assert_eq!(
            c2.len(),
            2,
            "subtracting an interior hole must produce 2 contour loops (outer + hole), got {c2:?}"
        );

        // 3. Shift-Add an overlapping rectangle forming an L-shape -> 1 loop with 6 vertices (12 ints)
        let _ = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 40, "y": 40, "width": 120, "height": 120, "mode": "replace" }),
            )
            .expect("reset rect");
        let (r3, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 40, "y": 100, "width": 220, "height": 100, "mode": "add" }),
            )
            .expect("rect add L-shape");
        let c3 = r3["data"]["snapshot"]["selection"]["contours"]
            .as_array()
            .expect("contours array");
        assert_eq!(c3.len(), 1, "overlapping L-shape union should be 1 loop");
        assert_eq!(
            c3[0].as_array().unwrap().len(),
            12,
            "L-shape contour must have exactly 6 vertices (12 coords), got {:?}",
            c3[0]
        );

        // 4. Shift-Add a separate disjoint island -> 2 contour loops
        let (r4, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 300, "y": 300, "width": 60, "height": 60, "mode": "add" }),
            )
            .expect("rect add island");
        let c4 = r4["data"]["snapshot"]["selection"]["contours"]
            .as_array()
            .expect("contours array");
        assert_eq!(c4.len(), 2, "adding a disjoint island must produce 2 contour loops");

        // 5. Shift+Option Intersect with a box overlapping only the island -> 1 loop
        let (r5, _, _) = host
            .request(
                "select.rect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 280, "y": 280, "width": 100, "height": 100, "mode": "intersect" }),
            )
            .expect("rect intersect");
        let sel5 = &r5["data"]["snapshot"]["selection"];
        assert_eq!(sel5["x"], json!(300));
        assert_eq!(sel5["width"], json!(60));
        assert_eq!(sel5["contours"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn real_worker_rejects_recipe_project_overwrite_and_compressed_xcf_names() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":8}));
        let dir = std::env::temp_dir().join(unique_work_stem("export-guards"));
        std::fs::create_dir_all(&dir).unwrap();
        let project = dir.join("unrelated.xcf");
        protected_test_request(&worker, &snap, "document.saveCopy", json!({"destPath":project}));
        let original = std::fs::read(&project).unwrap();
        let reject = |cmd, args| {
            let env = worker.lock().unwrap().request(cmd, snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(env["ok"], false, "{env}");
            assert_eq!(env["error"]["code"], "INVALID_ARGUMENT", "{env}");
        };
        let first = dir.join("first.png");
        for path in [project.clone(), dir.join("unknown"), dir.join("wrong.jpg")] {
            reject("export.recipeRun", json!({"source":{"kind":"document"}, "outputs":[
                {"destPath":first,"scale":1.0}, {"destPath":path,"format":"png","scale":1.0}
            ]}));
            assert!(!first.exists());
            assert_eq!(std::fs::read(&project).unwrap(), original);
        }
        for ext in ["xcf.gz", "xcf.bz2", "xcf.xz", "xcfgz", "xcfbz2", "xcfxz"] {
            let path = dir.join(format!("wrong.{ext}"));
            for cmd in ["document.saveCopy", "document.save"] {
                reject(cmd, json!({"destPath":path}));
                assert!(!path.exists());
            }
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn external_destinations_require_matching_extensions() {
        for (fmt, exts) in [
            ("psd", "psd"), ("psb", "psb"), ("heic", "heic heif"), ("pdf", "pdf"),
            ("cmyk-tiff", "tif tiff"), ("cmyk", "tif tiff"), ("cmyk-jpeg", "jpg jpeg"),
            ("svg", "svg"), ("gif", "gif"), ("bmp", "bmp"), ("avif", "avif"), ("exr", "exr"),
        ] {
            for ext in exts.split_whitespace() {
                validate_external_destination(Path::new(&format!("image.{}", ext.to_uppercase())), fmt).unwrap();
            }
            for path in ["project.xcf", "missing", "image.", "image.png", "image.psd.xcf"] {
                assert!(validate_external_destination(Path::new(path), fmt).is_err(), "{fmt}: {path}");
            }
        }
        assert!(validate_external_destination(Path::new("project.psb"), "psd").is_err());
        assert!(validate_external_destination(Path::new("project.xcf"), "xcf").is_err());
    }

    #[test]
    fn clipboard_size_probe_reports_pixels_and_discards_staged_files() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("clipboard");
        let (path, size) = stage_clipboard_image(&dir, &mut TempFileGuard::default(), |path| {
            image::RgbaImage::new(317, 29).save(path).unwrap();
            Ok(true)
        }).unwrap().unwrap();
        assert_eq!(serde_json::to_value(size).unwrap(), json!({"width":317, "height":29}));
        assert!(!path.exists());
        assert!(stage_clipboard_image(&dir, &mut TempFileGuard::default(), |_| Ok(false)).unwrap().is_none());
        assert!(stage_clipboard_image(&dir, &mut TempFileGuard::default(), |path| {
            std::fs::write(path, b"truncated").unwrap();
            Ok(true)
        }).is_err());
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
    }

    #[test]
    fn clipboard_files_match_content_and_release_only_owned_paths() {
        let root = std::env::temp_dir().join(unique_work_stem("clipboard-files"));
        std::fs::create_dir_all(&root).unwrap();
        let copy = root.join("clip.png");
        let read = root.join("paste.png");
        let outside = root.join("unrelated.png");
        let mut data = vec![17u8; 65537];
        for p in [&copy, &read, &outside] {
            std::fs::write(p, &data).unwrap();
        }
        let files = ClipboardFiles::default();
        files.track(&copy);
        files.track(&read);
        assert!(files.matches_copy(&copy, &read));
        assert!(!files.matches_copy(&outside, &read));
        data[65536] = 18;
        std::fs::write(&read, data).unwrap();
        assert!(!files.matches_copy(&copy, &read));
        files.release(&outside);
        files.release(&read);
        assert!(outside.exists() && copy.exists() && !read.exists());
        drop(files);
        assert!(outside.exists() && !copy.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn real_worker_clipboard_staging_is_protected_before_and_after_detach() {
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let root = std::env::temp_dir().join(unique_work_stem("clipboard-test"));
        let dir = root.join("clipboard");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("paste-1.png");
        image::RgbaImage::from_pixel(8, 8, image::Rgba([80, 120, 200, 255])).save(&path).unwrap();
        let original = std::fs::read(&path).unwrap();
        let opened = host.request("document.importImage", None, None, None, json!({"path":path})).unwrap().0;
        let snap = &opened["data"]["snapshot"];
        let mut call = |cmd, args| host.request(cmd, snap["document"].as_str(),
            snap["incarnation"].as_u64(), None, args).unwrap().0;
        assert_eq!(snap["importedPath"], json!(path));
        let overwrite = json!({"destPath":path,"format":"png","allowOverwriteSource":true});
        assert_eq!(call("document.exportImage", overwrite.clone())["error"]["code"], "INVALID_ARGUMENT");
        let detached = call("document.finalizeImport", json!({"sourcePath":""}));
        let result = &detached["data"]["snapshot"];
        assert_eq!(result["dirty"], true);
        assert_eq!(result["imported"], false);
        assert_eq!(result["importedPath"], "");
        assert_eq!(result["path"], "");
        assert_eq!(call("document.exportImage", overwrite)["error"]["code"], "INVALID_ARGUMENT");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        let cp = root.join("checkpoint.xcf");
        assert_eq!(call("document.saveCopy", json!({"destPath":cp}))["ok"], true);
        assert!(cp.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn real_worker_photo_merge_is_dirty_detached_and_checkpointable() {
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let dir = std::env::temp_dir().join(format!("merge-{}", std::process::id())).join("photo-merge-tmp");
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("merged.png");
        image::RgbaImage::new(8, 8).save(&input).unwrap();
        for hdr in [false, true] {
            let env = open_photo_merge(&mut host, &input, hdr).unwrap();
            let s = &env["data"]["snapshot"];
            assert_eq!(s["dirty"], true);
            assert_eq!(s["imported"], false);
            assert_eq!(s["importedPath"], "");
            assert_eq!(s["path"], "");
            if hdr { assert_eq!(s["precision"], "float-linear"); }
            let original = std::fs::read(&input).unwrap();
            let overwrite = host.request("document.exportImage", s["document"].as_str(),
                s["incarnation"].as_u64(), None, json!({
                    "destPath":input, "format":"png", "allowOverwriteSource":true
                })).unwrap().0;
            assert_eq!(overwrite["error"]["code"], "INVALID_ARGUMENT", "{overwrite}");
            assert_eq!(std::fs::read(&input).unwrap(), original);
            let dest = dir.join(format!("merged-{hdr}.xcf"));
            let cp = host.request("document.saveCopy", s["document"].as_str(),
                s["incarnation"].as_u64(), None, json!({"destPath":dest})).unwrap().0;
            assert_eq!(cp["ok"], true, "{cp}");
            assert!(dest.exists());
        }
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn real_worker_late_hover_restore_after_undo_is_a_noop_and_save_succeeds() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let id = &snap["layers"][0]["id"];
        call("layer.setMode", json!({"layerId":id,"mode":"multiply"}));
        call("layer.setMode", json!({"layerId":id,"mode":"screen","preview":true}));
        let undone = call("history.undo", json!({}));
        assert_eq!(undone["snapshot"]["layers"][0]["mode"], "normal");
        let late = call("layer.setMode", json!({"restorePreview":true}));
        assert_eq!(late["snapshot"]["layers"][0]["mode"], "normal");
        assert_eq!(late["snapshot"]["revision"], undone["snapshot"]["revision"]);
        let mut temps = TempFileGuard::default();
        let dest = temps.path(&std::env::temp_dir(), "nc-after-undo", "xcf");
        call("document.save", json!({"destPath":dest,"expectedRevision":undone["snapshot"]["revision"]}));
        assert!(dest.exists());
    }

    #[test]
    fn real_worker_stamp_visible_uses_committed_pixels_during_hover() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
        let sample = || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
        let committed = sample();
        call("layer.setMode", json!({"layerId":top,"mode":"multiply","preview":true}));
        assert_ne!(sample(), committed, "the preview must visibly change the composite");
        let stamp = call("layer.stampVisible", json!({}));
        assert_eq!(stamp["snapshot"]["layers"][1]["mode"], "normal");
        let pixels = call("color.sample", json!({"x":4,"y":4,"scope":"layer","layerId":stamp["layerId"]}));
        assert_eq!(pixels["documentRgba"], committed);
    }

    #[test]
    fn real_worker_mcp_rejected_first_step_emits_hover_restoration() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
        let worker = Arc::new(worker);
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
        call("layer.setLockContent", json!({"layerId":top,"component":"layer","locked":true}));
        let sample = || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
        let committed = sample();
        let hover = call("layer.setMode", json!({"layerId":top,"mode":"multiply","preview":true}));
        assert_ne!(sample(), committed);

        let mut updates = Vec::new();
        let error = execute_agent_steps_core(
            &worker, &Arc::new(agent_server::AgentServerManager::new()), &std::env::temp_dir(),
            snap["document"].as_str().unwrap(), snap["incarnation"].as_u64().unwrap(),
            &[json!({"command":"layer.fill","arguments":{"layerId":top,"colorHex":"#ff0000"}})],
            "external-agent", false, None, snap["session"].as_str(), Some("mcp-client"),
            |event| {
                let AgentDocumentEvent::Updated { snapshot, dirty, count, restored_at } = event
                    else { panic!("expected a canvas refresh") };
                assert_eq!(restored_at, Some((snapshot["revision"].as_u64().unwrap(),
                    snapshot["exchangeSeq"].as_u64().unwrap() - 1)));
                assert_eq!(count, 0);
                assert!(!dirty.unwrap().is_empty());
                updates.push(snapshot.clone());
            },
        ).unwrap_err();
        assert!(error.contains("TARGET_LOCKED"), "{error}");
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0]["session"], snap["session"]);
        assert_eq!(updates[0]["document"], snap["document"]);
        assert_eq!(updates[0]["layers"][0]["mode"], "normal");
        assert_eq!(updates[0]["revision"], hover["snapshot"]["revision"].as_u64().unwrap() + 1);
        assert_eq!(sample(), committed);
    }

    fn assert_mcp_hover_update(tool: &str, rejected: bool, arguments: impl FnOnce(&Value) -> Value) {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let layer = call("layer.create", json!({"fill":"white"}))["snapshot"]["layers"][0].clone();
        let sample = || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
        let committed = sample();
        let hover = call("layer.setMode", json!({"layerId":layer["id"],"mode":"multiply","preview":true}));
        assert_ne!(sample(), committed);
        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
            "params":{"name":tool,"arguments":arguments(&layer)}});
        let updates = std::cell::RefCell::new(Vec::new());
        let (_, _, response) = handle_neuralchroma_mcp_rpc(&|event| {
            let AgentDocumentEvent::Updated { snapshot, dirty, count, restored_at } = event
                else { panic!("expected a document update") };
            updates.borrow_mut().push((snapshot.clone(), dirty.map(|r| r.to_vec()), count, restored_at.is_some()));
        }, &worker, &agent, &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), Some("hover"));
        let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
        assert_eq!(result["isError"], rejected, "{result}");
        let mut updates = updates.into_inner();
        assert_eq!(updates.len(), 1, "{result}");
        let (fresh, dirty, count, restored) = updates.pop().unwrap();
        assert_eq!(count, usize::from(!rejected));
        assert_eq!(fresh["document"], snap["document"]);
        assert_eq!(fresh["session"], snap["session"]);
        assert_eq!(fresh["layers"][0]["mode"], "normal");
        assert!(restored);
        if rejected {
            assert!(response.contains("INVALID_ARGUMENT"), "{response}");
            assert_eq!(fresh["revision"], hover["snapshot"]["revision"].as_u64().unwrap() + 1);
        }
        assert!(dirty.unwrap().iter().any(|r| {
            let x = r["x"].as_i64().unwrap();
            let y = r["y"].as_i64().unwrap();
            x <= 4 && y <= 4 && x + r["width"].as_i64().unwrap() > 4 && y + r["height"].as_i64().unwrap() > 4
        }), "missing restoration damage");
        assert_eq!(sample(), committed);
    }

    #[test]
    fn real_worker_mcp_rejected_mode_commit_reports_and_emits_restoration() {
        assert_rejected_hover_restoration("layer.setMode", "INVALID_ARGUMENT");
        assert_mcp_hover_update("neuralchroma_batch_execute", true, |layer| json!({
            "atomic":false,"steps":[{"command":"layer.setMode",
                "arguments":{"layerId":layer["id"],"mode":"pass-through"}}]
        }));
    }

    #[test]
    fn real_worker_mcp_rejected_image_layer_emits_restoration() {
        let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
        assert_mcp_hover_update("neuralchroma_add_image_layer", true, |_| json!({
            "imageBase64":agent_server::encode_base64_str(&png),"position":-1
        }));
    }

    #[test]
    fn wave14_explicit_restoration_keeps_its_own_exchange_in_batches() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        let worker = Arc::new(worker);
        let agent = Arc::new(agent_server::AgentServerManager::new());
        let layer = &snap["layers"][0]["id"];
        let preview = |mode| protected_test_request(&worker, &snap, "layer.setMode",
            json!({"layerId":layer,"mode":mode,"preview":true}));
        preview("multiply");
        for first in [true, false] {
            let events = std::cell::Cell::new(0);
            let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
                "name":"neuralchroma_batch_execute","arguments":{"steps":[
                    {"command":"layer.setMode","arguments":{"restorePreview":true}},
                    {"command":"document.snapshot"}
                ]}
            }});
            let (_, _, response) = handle_neuralchroma_mcp_rpc(&|event| {
                let AgentDocumentEvent::Updated { snapshot, restored_at, .. } = event
                    else { panic!("expected update") };
                let final_seq = snapshot["exchangeSeq"].as_u64().unwrap();
                assert_eq!(restored_at, first.then(|| (snapshot["revision"].as_u64().unwrap(), final_seq - 1)));
                events.set(events.get() + 1);
            }, &worker, &agent, &std::env::temp_dir(), "POST", "/mcp", &body.to_string(), Some("restore"));
            let result = &serde_json::from_str::<Value>(&response).unwrap()["result"];
            assert_eq!(result["isError"], false, "{result}");
            assert_eq!(events.get(), 1);
            let out: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(out["results"][0]["data"]["restoredPreview"] == true, first);
        }
        preview("multiply");
        assert_eq!(preview("normal")["restoredPreview"], true);
        assert_ne!(preview("normal")["restoredPreview"], true);
    }

    #[test]
    fn wave13_mcp_paste_and_live_filter_report_successful_restoration() {
        let png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
        assert_mcp_hover_update("neuralchroma_add_image_layer", false, |_| json!({
            "imageBase64":agent_server::encode_base64_str(&png)
        }));
        assert_mcp_hover_update("neuralchroma_batch_execute", false, |layer| json!({
            "steps":[{"command":"filter.commitLive","arguments":{
                "layerId":layer["id"],"operation":"gegl:exposure","properties":{"exposure":0.0}}}]
        }));
    }

    #[test]
    fn real_worker_mcp_noop_opacity_shortcut_emits_begin_damage() {
        assert_mcp_hover_update("neuralchroma_batch_execute", false, |layer| json!({
            "steps":[{"command":"opacity.commit","arguments":{"layerId":layer["id"],"opacity":layer["opacity"]}}]
        }));
    }

    #[test]
    fn real_worker_mcp_filter_shortcut_preserves_begin_rejection() {
        assert_mcp_hover_update("neuralchroma_batch_execute", true, |layer| json!({
            "steps":[{"command":"filter.commitLive","arguments":{
                "layerId":layer["id"],"operation":"gegl:exposure","properties":{"exposure":"bad"}}}]
        }));
    }

    #[test]
    fn real_worker_rejected_fill_reports_hover_restoration_damage() {
        assert_rejected_hover_restoration("layer.fill", "TARGET_LOCKED");
    }

    #[test]
    fn real_worker_rejected_resolution_reports_hover_restoration_damage() {
        assert_rejected_hover_restoration("image.setResolution", "INVALID_ARGUMENT");
    }

    fn assert_rejected_hover_restoration(command: &str, error_code: &str) {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16,"background":"black"}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
        call("layer.setLockContent", json!({"layerId":top,"component":"layer","locked":true}));
        let sample = || call("color.sample", json!({"x":4,"y":4,"scope":"merged"}))["documentRgba"].clone();
        let committed = sample();
        let hover = call("layer.setMode", json!({"layerId":top,"mode":"multiply","preview":true}));
        assert_ne!(sample(), committed, "the preview must visibly change the composite");

        let args = match command {
            "layer.fill" => json!({"layerId":top,"colorHex":"#ff0000"}),
            "layer.setMode" => json!({"layerId":top,"mode":"pass-through"}),
            "image.setResolution" => json!({"resolutionX":0,"resolutionY":72}),
            _ => unreachable!(),
        };
        let env = worker.lock().unwrap().request(command, snap["document"].as_str(),
            snap["incarnation"].as_u64(), None, args).unwrap().0;
        assert_eq!(env["ok"], false);
        assert!(env.get("data").is_none());
        assert_eq!(env["error"]["code"], error_code, "{env}");
        assert_eq!(sample(), committed);
        let details = &env["error"]["details"];
        assert_eq!(details["restoredPreview"], true, "{env}");
        assert_eq!(details["document"], snap["document"]);
        assert_eq!(details["incarnation"], snap["incarnation"]);
        assert_eq!(details["revision"], hover["snapshot"]["revision"].as_u64().unwrap() + 1);
        assert_eq!(details["revision"], call("document.snapshot", json!({}))["snapshot"]["revision"]);
        assert!(details["dirtyRegions"].as_array().unwrap().iter().any(|rect| {
            let x = rect["x"].as_i64().unwrap();
            let y = rect["y"].as_i64().unwrap();
            x <= 4 && y <= 4 && x + rect["width"].as_i64().unwrap() > 4
                && y + rect["height"].as_i64().unwrap() > 4
        }), "restoration must invalidate the sampled pixel: {env}");
    }

    #[test]
    fn real_worker_hover_blocks_serialization_until_restore() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let id = &snap["layers"][0]["id"];
        let dir = std::env::temp_dir().join(format!("nc-hover-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let xcf = dir.join("saved.xcf");
        let png = dir.join("image.png");
        call("layer.setMode", json!({"layerId":id,"mode":"multiply","preview":true}));
        for (cmd, args) in [
            ("document.save", json!({"destPath":xcf})),
            ("document.saveCopy", json!({"destPath":xcf})),
            ("document.exportImage", json!({"destPath":png,"format":"png"})),
            ("export.recipeRun", json!({"source":{"kind":"document"},"outputs":[{"destPath":png,"scale":1.0}]})),
            ("document.snapshot", json!({"psdMetadata":true})),
        ] {
            let env = worker.lock().unwrap().request(cmd, snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(env["error"]["code"], "BUSY_INTERACTION", "{cmd}: {env}");
            assert!(!xcf.exists() && !png.exists());
        }
        let restored = call("layer.setMode", json!({"restorePreview":true}));
        call("document.save", json!({"destPath":xcf,"expectedRevision":restored["snapshot"]["revision"]}));
        let opened = worker.lock().unwrap().request("document.open", None, None, None, json!({"path":xcf})).unwrap().0;
        assert_eq!(opened["data"]["snapshot"]["layers"][0]["mode"], "normal", "{opened}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn real_worker_pass_through_and_clipping_are_mutually_exclusive() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let reject = |cmd, args, code| {
            let env = worker.lock().unwrap().request(cmd, snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(env["error"]["code"], code, "{env}");
        };
        let group = call("layer.create", json!({"kind":"group","name":"Group"}))["layerId"].clone();
        call("layer.setMode", json!({"layerId":group,"mode":"pass-through"}));
        reject("layer.setClipping", json!({"layerId":group,"clipped":true}), "INVALID_TARGET");
        call("layer.setMode", json!({"layerId":group,"mode":"normal"}));
        let before = call("layer.setClipping", json!({"layerId":group,"clipped":true}));
        call("layer.setMode", json!({"layerId":group,"mode":"multiply","preview":true}));
        reject("layer.setMode", json!({"layerId":group,"mode":"pass-through"}), "INVALID_ARGUMENT");
        let after = call("document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["layers"][0]["mode"], "normal");
        assert_eq!(after["snapshot"]["layers"][0]["clipped"], true);
        assert_eq!(after["snapshot"]["history"]["undoDepth"], before["snapshot"]["history"]["undoDepth"]);

        let other = call("layer.create", json!({"kind":"group","name":"Other"}))["layerId"].clone();
        call("layer.setMode", json!({"layerId":other,"mode":"screen"}));
        reject("layer.setMode", json!({"layerIds":[other,group],"mode":"pass-through"}), "INVALID_ARGUMENT");
        let after = call("document.snapshot", json!({}));
        assert_eq!(after["snapshot"]["layers"][0]["mode"], "screen");
        assert_eq!(after["snapshot"]["layers"][1]["clipped"], true);
    }

    #[test]
    fn real_worker_hover_restores_clipping_mixed_modes_and_rejected_group_commit() {
        let (worker, snap) = wave2_document(json!({"width":16,"height":16}));
        let call = |cmd, args| protected_test_request(&worker, &snap, cmd, args);
        let base = &snap["layers"][0]["id"];
        let top = call("layer.create", json!({"fill":"white"}))["layerId"].clone();
        call("layer.setMode", json!({"layerId":top,"mode":"screen"}));
        let before = call("layer.setClipping", json!({"layerId":top,"clipped":true}));
        let undo = &before["snapshot"]["history"]["undoDepth"];
        for mode in ["overlay", "screen"] {
            let hovered = call("layer.setMode", json!({"layerId":top,"mode":mode,"preview":true}));
            assert_eq!(hovered["snapshot"]["layers"][0]["clipped"], true);
            assert_eq!(hovered["snapshot"]["history"]["undoDepth"], *undo);
        }
        call("layer.setMode", json!({"layerIds":[base,top],"mode":"overlay","preview":true}));
        let commit = call("layer.setMode", json!({"layerIds":[base,top],"mode":"multiply","baselineMode":"normal"}));
        assert_eq!(commit["snapshot"]["history"]["undoDepth"], undo.as_u64().unwrap() + 1);
        assert_eq!(commit["snapshot"]["layers"][0]["clipped"], true);
        let restored = call("history.undo", json!({}));
        let layers = &restored["snapshot"]["layers"];
        assert_eq!(layers[0]["mode"], "screen");
        assert_eq!(layers[0]["clipped"], true);
        assert_eq!(layers[1]["mode"], "normal");
        let group = call("layer.create", json!({"kind":"group","name":"Group"}))["layerId"].clone();
        call("layer.setMode", json!({"layerId":group,"mode":"normal"}));
        for preview in [None, Some(false)] {
            call("layer.setMode", json!({"layerId":group,"mode":"multiply","preview":true}));
            let mut args = json!({"layerId":group,"layerIds":[group,top],"mode":"pass-through"});
            if let Some(value) = preview { args["preview"] = json!(value); }
            let rejected = worker.lock().unwrap().request("layer.setMode", snap["document"].as_str(),
                snap["incarnation"].as_u64(), None, args).unwrap().0;
            assert_eq!(rejected["error"]["code"], "INVALID_ARGUMENT", "{rejected}");
            let after = call("document.snapshot", json!({}));
            assert_eq!(after["snapshot"]["layers"][0]["id"], group);
            assert_eq!(after["snapshot"]["layers"][0]["mode"], "normal");
        }
    }

    fn tagged_jpeg(dir: &Path) -> PathBuf {
        // 1. Build a real baseline JPEG carrying EXIF Make="NeuralCam", 144 DPI, and XMP creator="NeuralCreator"
        let base_jpg = dir.join("seed.jpg");
        {
            let img = image::RgbaImage::from_pixel(32, 24, image::Rgba([180, 90, 40, 255]));
            let mut raw = Vec::new();
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut raw, 95);
            enc.encode_image(&image::DynamicImage::ImageRgba8(img)).expect("encode jpeg");
            // Rotate 90 degrees and use unequal resolutions to verify the axes swap.
            let mut tiff = Vec::new();
            tiff.extend_from_slice(b"II");
            tiff.extend_from_slice(&42u16.to_le_bytes());
            tiff.extend_from_slice(&8u32.to_le_bytes()); // IFD0 offset
            tiff.extend_from_slice(&5u16.to_le_bytes()); // 5 entries
            let make_bytes = b"NeuralCam\0";
            let make_off = 74u32;
            let xres_off = make_off + make_bytes.len() as u32;
            let yres_off = xres_off + 8;
            // Tag 0x010F Make (ASCII=2)
            tiff.extend_from_slice(&0x010Fu16.to_le_bytes());
            tiff.extend_from_slice(&2u16.to_le_bytes());
            tiff.extend_from_slice(&(make_bytes.len() as u32).to_le_bytes());
            tiff.extend_from_slice(&make_off.to_le_bytes());
            tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // Orientation
            tiff.extend_from_slice(&3u16.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&6u32.to_le_bytes());
            // Tag 0x011A XResolution (RATIONAL=5)
            tiff.extend_from_slice(&0x011Au16.to_le_bytes());
            tiff.extend_from_slice(&5u16.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&xres_off.to_le_bytes());
            // Tag 0x011B YResolution (RATIONAL=5)
            tiff.extend_from_slice(&0x011Bu16.to_le_bytes());
            tiff.extend_from_slice(&5u16.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&yres_off.to_le_bytes());
            // Tag 0x0128 ResolutionUnit (SHORT=3, value=2 inch)
            tiff.extend_from_slice(&0x0128u16.to_le_bytes());
            tiff.extend_from_slice(&3u16.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&2u32.to_le_bytes());
            // Next IFD = 0
            tiff.extend_from_slice(&0u32.to_le_bytes());
            assert_eq!(tiff.len(), make_off as usize);
            tiff.extend_from_slice(make_bytes);
            tiff.extend_from_slice(&72u32.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&144u32.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());

            let mut exif_payload = b"Exif\0\0".to_vec();
            exif_payload.extend_from_slice(&tiff);
            let xmp_xml = concat!(
                "http://ns.adobe.com/xap/1.0/\0",
                "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">",
                "<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">",
                "<rdf:Description xmlns:dc=\"http://purl.org/dc/elements/1.1/\">",
                "<dc:creator><rdf:Seq><rdf:li>NeuralCreator</rdf:li></rdf:Seq></dc:creator>",
                "</rdf:Description></rdf:RDF></x:xmpmeta>"
            );
            let mut stitched = Vec::with_capacity(raw.len() + exif_payload.len() + xmp_xml.len() + 16);
            stitched.extend_from_slice(&raw[0..2]); // SOI
            stitched.extend_from_slice(&[0xFF, 0xE1]);
            stitched.extend_from_slice(&((exif_payload.len() + 2) as u16).to_be_bytes());
            stitched.extend_from_slice(&exif_payload);
            stitched.extend_from_slice(&[0xFF, 0xE1]);
            stitched.extend_from_slice(&((xmp_xml.len() + 2) as u16).to_be_bytes());
            stitched.extend_from_slice(xmp_xml.as_bytes());
            stitched.extend_from_slice(&raw[2..]);
            std::fs::write(&base_jpg, stitched).expect("write seed jpg");
        }

        base_jpg
    }

    // Opt in to retaining disposable samples for verification by another editor.
    // The normal test run stays fully isolated in temporary directories.
    fn keep_exchange_sample(path:&Path){
        if let Some(dir)=std::env::var_os("NC_INTERCHANGE_DIR"){
            let target=PathBuf::from(dir).join(path.file_name().unwrap());
            if !target.exists(){
                let mut out=std::fs::File::create_new(target).unwrap();
                std::io::copy(&mut std::fs::File::open(path).unwrap(),&mut out).unwrap();
            }
        }
    }

    #[test]
    #[ignore="Requires Photoshop-resaved files in NC_INTERCHANGE_DIR"]
    fn verify_photoshop_resaved_examples(){
        let dir=PathBuf::from(std::env::var_os("NC_INTERCHANGE_DIR").unwrap());
        for name in ["artwork-returned.psd","from-large.psd","effects-returned.psd","hdr-returned.psd","card-returned.psd"] {
            let decode=tempfile::tempdir().unwrap();
            let result=formats::prepare_external_import(&dir.join(name),decode.path()).unwrap();
            let objects:Vec<_>=result.layers.iter().filter(|l|l.smart_object.is_some()).collect();
            let fills=result.layers.iter().filter(|l|l.fill_source.is_some()).count();
            let boards=result.layers.iter().filter(|l|l.artboard.is_some()).count();
            let filters=objects.iter().filter_map(|l|l.smart_filters.as_ref()).map(Vec::len).sum::<usize>();
            let effects=objects.iter().filter(|l|l.styles.is_some()).count();
            let adjustments=result.layers.iter().filter(|l|l.adjustment.is_some()).count();
            eprintln!("{name} objects {} filters {filters} styled {effects} adjustments {adjustments} boards {boards} fills {fills} warnings {:?}",objects.len(),result.warnings);
            match name {
                "artwork-returned.psd"|"from-large.psd"=>{
                    assert_eq!(objects.len(),2);
                    assert!(result.layers.iter().any(|l|l.text.as_ref().is_some_and(|t|t["content"]=="Edited in Photoshop")));
                }
                "effects-returned.psd"=>{assert_eq!(objects.len(),1);assert_eq!(effects,1);assert_eq!(filters,14);assert_eq!(adjustments,14);}
                "hdr-returned.psd"=>{assert_eq!(result.bit_depth,32);assert!(result.layers.iter().all(|l|l.float_path.is_some()));}
                _=>{assert_eq!(fills,1);assert_eq!(boards,1);}
            }
        }
    }

    #[test]
    fn gradient_and_artboard_psd_exchange() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        let stops=json!([{"hex":"#aa1080","position":0},{"hex":"#cc7788","position":0.25},{"hex":"#123456","position":1}]);
        let board=request("layer.artboard",json!({"name":"Card","x":2,"y":3,"width":41,"height":50}));
        request("layer.fillSource",json!({"action":"create","name":"Sunrise","parentId":board["layerId"],"position":0,"config":{
            "kind":"gradient","color":"#aa1080","color2":"#123456","style":"radial","angle":37,"scale":110,"pattern":"checker","stops":stops}}));
        let file=tmp.path().join("card.psd");
        export_document_psd_internal(&worker,doc,inc,&session,&file,false,Some(16),tmp.path(),"card").unwrap();
        keep_exchange_sample(&file);
        let result=formats::prepare_external_import(&file,tmp.path()).unwrap();
        let board=result.layers.iter().find(|l|l.name=="Card").unwrap();
        assert_eq!(board.artboard,Some(json!({"x":2,"y":3,"width":41,"height":50})));
        let layer=result.layers.iter().find(|l|l.name=="Sunrise").unwrap();
        assert_eq!(layer.parent_id.as_ref(),Some(&board.id));
        let gradient=layer.fill_source.as_ref().unwrap();
        assert_eq!(gradient["style"],"radial");
        assert_eq!(gradient["stops"][1],stops[1]);
        assert_eq!(gradient["angle"],37.);
    }

    #[test]
    fn float_interchange_preserves_hdr_rgb_and_transparency() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        request("image.convertPrecision",json!({"precision":"f32"}));
        let raw=tmp.path().join("hdr.raw");
        let samples=[2.75f32,-0.125,0.1723,0.75];
        let data=samples.map(f32::to_ne_bytes).concat().repeat(16);
        std::fs::write(&raw,&data).unwrap();
        request("layer.pastePng",json!({"name":"HDR","path":raw,"raw":true,"linear":true,"width":4,"height":4,"bitDepth":32,"x":0,"y":0}));
        request("select.rect",json!({"x":1,"y":1,"width":2,"height":2}));
        request("select.save",json!({"name":"Holdout"}));
        for ext in ["psd","psb"]{
            let file=tmp.path().join(format!("hdr.{ext}"));
            export_document_psd_internal(&worker,doc,inc,&session,&file,ext=="psb",Some(32),tmp.path(),ext).unwrap();
            keep_exchange_sample(&file);
            let result=formats::prepare_external_import(&file,&tmp.path().join(ext)).unwrap();
            assert_eq!(result.bit_depth,32,"{:?}",result.warnings);
            let hdr=result.layers.iter().find(|l|l.name=="HDR").unwrap();
            let bytes=std::fs::read(hdr.float_path.as_ref().unwrap()).unwrap();
            assert_eq!(bytes.len(),data.len());
            for (i,p) in bytes.chunks_exact(4).enumerate(){
                let x=f32::from_ne_bytes(p.try_into().unwrap());
                assert!((x-samples[i%4]).abs()<0.0001,"{x} vs {}",samples[i%4]);
            }
            assert_eq!(result.alpha_channels[0].name,"Holdout");
        }
    }

    #[test]
    fn local_versions_and_link_package() {
        let (worker, snap)=wave2_document(json!({"width":50,"height":40,"background":"white"}));
        let session=worker.lock().unwrap().session_id().unwrap().to_owned();
        let dir=tempfile::tempdir().unwrap();
        let file=dir.path().join("icon.png");
        image::RgbaImage::from_pixel(10,9,image::Rgba([31,65,102,255])).save(&file).unwrap();
        let request=|cmd,args|protected_test_request(&worker,&snap,cmd,args);
        let after=request("layer.placeLinked",json!({"path":file,"x":2,"y":1}));
        let revision=after["snapshot"]["revision"].as_i64().unwrap();
        let save=|folder:Value,assets:Value,rev:i64|{
            project::capture(&worker,dir.path(),serde_json::from_value(json!({
                "document":snap["document"],"session":session,"incarnation":snap["incarnation"],
                "revision":rev,"label":"Blue concept","folder":folder,"assets":assets
            })).unwrap())
        };
        let first=save(Value::Null,json!([]),revision).unwrap();
        let versions=dir.path().join("project-versions");
        let list=project::versions(&versions).unwrap();
        assert_eq!(list[0]["label"],"Blue concept");
        assert_eq!(list[0]["path"],first["path"]);
        assert!(save(Value::Null,json!([]),revision-1).is_err());
        assert_eq!(project::versions(&versions).unwrap().as_array().unwrap().len(),1);
        assert!(save(json!(dir.path()),json!(["irrelevant.png"]),revision).is_err());
        let packed=save(json!(dir.path()),json!([file]),revision).unwrap();
        assert_eq!(packed["collected"],1);
        let dest=PathBuf::from(packed["folder"].as_str().unwrap());
        assert_eq!(std::fs::read(dest.join("Links/001-Artwork.png")).unwrap(),std::fs::read(&file).unwrap());
        assert!(dest.join("Read me.txt").is_file());
        assert_eq!(request("document.snapshot",json!({}))["snapshot"]["revision"],revision);
        let (env,_,_)=worker.lock().unwrap().request("document.open",None,None,None,json!({"path":first["path"],"asCopy":true})).unwrap();
        assert_eq!(env["data"]["snapshot"]["path"],"","{env}");
        assert_eq!(env["data"]["snapshot"]["dirty"],true);
        assert_eq!(env["data"]["snapshot"]["layers"].as_array().unwrap().len(),2);
    }

    #[test]
    fn compound_psd_mask_parts() {
        let (worker, snap) = wave2_document(json!({"width":64,"height":56,"background":"#c84e20"}));
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let tmp = tempfile::tempdir().unwrap();
        let req = |cmd,args| protected_test_request(&worker,&snap,cmd,args);
        let rect = |name, l, r| req("path.create",json!({"name":name,"closed":true,"points":[
            {"x":l,"y":4},{"x":r,"y":4},{"x":r,"y":48},{"x":l,"y":48}]}));
        let first = rect("Outer",4,60);
        let second = rect("Cutout",10,18);
        let layer = &snap["layers"][0]["id"];
        req("path.vectorMask",json!({"action":"link","layerId":layer,"pathId":first["pathId"]}));
        req("path.vectorMask",json!({"action":"combine","layerId":layer,"pathId":second["pathId"],"operation":"subtract"}));
        let file = tmp.path().join("compound.psd");
        export_document_psd_internal(&worker,snap["document"].as_str().unwrap(),snap["incarnation"].as_u64().unwrap(),&session,&file,false,Some(8),tmp.path(),"combo").unwrap();
        keep_exchange_sample(&file);
        for src in [file, std::env::var_os("NC_INTERCHANGE_DIR").map(PathBuf::from).unwrap_or_else(||tmp.path().to_owned()).join("compound-returned.psd")] {
            if !src.exists() { continue; }
            let out = tempfile::tempdir().unwrap();
            let decoded = formats::prepare_external_import(&src,out.path()).unwrap();
            let path = decoded.layers.iter().find_map(|l|l.vector_path.as_ref()).expect("compound mask");
            assert_eq!(path["points"].as_array().unwrap().len(), 4);
            assert_eq!(path["parts"][0]["op"], "subtract");
            assert_eq!(path["parts"][0]["points"][0]["x"], 10.0);
        }
    }

    #[test]
    fn mixed_type_native_psd() {
        let (worker,snap)=wave2_document(json!({"width":420,"height":160,"background":"white"}));
        let session=worker.lock().unwrap().session_id().unwrap().to_owned();
        let tmp=tempfile::tempdir().unwrap();
        let req=|cmd,args|protected_test_request(&worker,&snap,cmd,args);
        req("text.create",json!({"content":"Look across the sea","font":"Helvetica","fontSize":24,"colorHex":"#112233","x":12,"y":30,
            "styleRuns":[{"start":5,"end":11,"fontSize":36,"colorHex":"#cc3300","bold":true},{"start":16,"end":19,"italic":true,"underline":true}]}));
        let file=tmp.path().join("inline.psd");
        export_document_psd_internal(&worker,snap["document"].as_str().unwrap(),snap["incarnation"].as_u64().unwrap(),&session,&file,false,Some(8),tmp.path(),"mixed").unwrap();
        keep_exchange_sample(&file);
        for src in [file,std::env::var_os("NC_INTERCHANGE_DIR").map(PathBuf::from).unwrap_or_else(||tmp.path().to_owned()).join("inline-returned.psd")] {
            if !src.exists(){continue;}
            let out=tempfile::tempdir().unwrap();
            let decoded=formats::prepare_external_import(&src,out.path()).unwrap();
            let text=decoded.layers.iter().find_map(|l|l.text.as_ref()).expect("editable type");
            let runs=&text["styleRuns"];
            assert_eq!(runs[0]["start"],5,"{text}");
            assert_eq!(runs[0]["end"],11);
            assert_eq!(runs[0]["colorHex"],"#cc3300");
            assert_eq!(runs[0]["bold"],true);
            assert_eq!(runs[1]["italic"],true);
            assert_eq!(runs[1]["underline"],true);
        }
    }

    #[test]
    fn process_plate_psd_keeps_original_channels() {
        for (mode,depth,n) in [("cmyk",8,4),("lab",16,3),("cmyk",16,4),("lab",8,3)] {
            let (worker,doc)=wave2_document(json!({"width":36,"height":24,"background":"#bc3411","precision":"u16-non-linear"}));
            let session=worker.lock().unwrap().session_id().unwrap().to_owned();
            let req=|cmd,args|protected_test_request(&worker,&doc,cmd,args);
            let separated=req("image.plates",json!({"mode":mode}));
            req("image.plates",json!({"mode":"spot","name":"Copper","colorHex":"#ec7123","solidity":65}));
            let snapshot=req("document.snapshot",json!({}));
            let source=PsdSource{worker:&worker,document:doc["document"].as_str().unwrap(),
                incarnation:doc["incarnation"].as_u64().unwrap(),session:&session,
                revision:snapshot_revision(&snapshot["snapshot"]).unwrap()};
            let folder=tempfile::tempdir().unwrap();
            let file=folder.path().join(format!("{mode}-{depth}.psd"));
            let mut data=Vec::new();
            press::write_plates(&source,separated["setId"].as_str().unwrap(),depth,&mut data,||Ok(())).unwrap();
            assert_eq!(data[25],if mode=="cmyk"{4}else{9});
            std::fs::write(&file,&data).unwrap();
            keep_exchange_sample(&file);
            let result=formats::prepare_external_import(&file,folder.path()).unwrap();
            assert_eq!(result.alpha_channels.len(),n+2,"{mode} {depth}: {:?}",result.warnings);
            assert_eq!(result.alpha_channels[n+1].spot_color.as_deref(),Some("#ec7123"));
            assert_eq!(result.alpha_channels[n+1].solidity,Some(65));
            if let Some(folder)=std::env::var_os("NC_INTERCHANGE_DIR"){
                let returned=PathBuf::from(folder).join(format!("{mode}-{depth}-returned.psd"));
                if returned.exists(){
                    let other=tempfile::tempdir().unwrap();
                    let back=formats::prepare_external_import(&returned,other.path()).unwrap();
                    assert_eq!(back.alpha_channels.len(),n+2,"{mode} returned {:?}",back.warnings);
                    assert_eq!(back.alpha_channels[n+1].name,"Copper");
                    assert!(back.alpha_channels[n+1].spot_color.is_some());
                    for i in 0..n {
                        let before=image::open(&result.alpha_channels[i].path).unwrap().to_luma16();
                        let after=image::open(&back.alpha_channels[i].path).unwrap().to_luma16();
                        assert!(before[(0,0)][0].abs_diff(after[(0,0)][0])<=3,"{mode} {depth} {i}");
                    }
                }
            }
            let step=depth as usize/8;
            let pixel_start=data.len()-36*24*(n+2)*step;
            for (i,plate) in result.alpha_channels.iter().take(n+1).enumerate(){
                assert_eq!(plate.process.as_ref().unwrap()["index"],i);
                let plane=image::open(&plate.path).unwrap().into_luma16();
                let raw=&data[pixel_start+36*24*step*i..];
                let mut expected=if step==1{raw[0] as u16*257}else{u16::from_be_bytes([raw[0],raw[1]])};
                if mode=="cmyk" && i<n {expected=!expected;}
                assert_eq!(plane[(0,0)][0],expected);
            }
            let proof=image::open(result.raster_path.unwrap()).unwrap().into_rgb8();
            for (&a,b) in proof[(0,0)].0.iter().zip([188,52,17]) {assert!(a.abs_diff(b)<8,"{mode}: {:?}",proof[(0,0)]);}
        }
    }

    #[test]
    fn photoshop_interchange_vector_fill_and_spot() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        let path=request("path.create",json!({"name":"Outline","closed":true,"points":[
            {"x":6,"y":4},{"x":54,"y":4,"handleOutX":61,"handleOutY":24},{"x":42,"y":60},{"x":6,"y":60}]}));
        request("path.vectorMask",json!({"action":"link","layerId":snap["layers"][0]["id"],"pathId":path["pathId"]}));
        let fill=request("layer.fillSource",json!({"action":"create","name":"Ink backdrop","config":{
            "kind":"solid","color":"#e8853a","color2":"#ffffff","style":"linear","angle":0,"scale":100,"pattern":"checker"}}));
        request("layer.setVisibility",json!({"layerId":fill["layerId"],"visible":false}));
        request("select.rect",json!({"x":8,"y":8,"width":28,"height":30}));
        request("image.plates",json!({"mode":"spot","name":"Copper","colorHex":"#db8741"}));
        request("select.clear",json!({}));
        let folder=std::env::var_os("NC_INTERCHANGE_DIR").map(PathBuf::from).unwrap_or_else(||tmp.path().to_owned());
        let file=tmp.path().join("exchange.psd");
        export_document_psd_internal(&worker,doc,inc,&session,&file,false,Some(8),tmp.path(),"proof").unwrap();
        keep_exchange_sample(&file);
        for candidate in [file,folder.join("returned.psd")]{
            if !candidate.exists(){continue;}
            let decode=tempfile::tempdir().unwrap();
            let result=formats::prepare_external_import(&candidate,decode.path()).unwrap();
            assert!(result.layers.iter().any(|l|l.vector_path.as_ref().is_some_and(|p|p["points"].as_array().unwrap().len()==4 && p["points"][1]["handleOutX"]==61.0)),"no vector in {candidate:?}");
            assert!(result.layers.iter().any(|l|l.fill_source.as_ref().is_some_and(|f|f["color"]=="#e8853a")),"no solid in {candidate:?}");
            let spot=result.alpha_channels.iter().find(|c|c.name=="Copper").expect("named spot");
            assert_eq!(spot.spot_color.as_deref(),Some("#db8741"));
            let mask=image::open(&spot.path).unwrap().to_luma8();
            assert_eq!(mask.get_pixel(12,12)[0],255);
            assert_eq!(mask.get_pixel(2,2)[0],0);
            let restored=request("channel.fromPng",json!({"name":"Imported ink","path":spot.path,"spotColor":spot.spot_color,"solidity":spot.solidity}));
            assert_eq!(restored["snapshot"]["alphaChannels"][0]["plate"]["mode"],"spot");
            request("history.undo",json!({}));
        }
    }

    #[test]
    fn live_effects_remain_editable_in_layered_psd_and_psb() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        let obj = request("smart.convert", json!({"layerIds":[snap["layers"][0]["id"]]}));
        let id = &obj["layerId"];
        let quad=json!([0.25,0.0,0.75,0.0,1.0,1.0,0.0,1.0]);
        request("smart.resize",json!({"layerId":id,"width":64,"height":64,"quad":quad}));
        let preview = request("filter.previewBegin", json!({"layerId":id,"operation":"gegl:gaussian-blur",
            "properties":{"stdDevX":7,"stdDevY":7}}));
        let fx = request("filter.commitLive", json!({"previewId":preview["previewId"]}));
        request("filter.revise", json!({"layerId":id,"filterId":fx["filterId"],"blendMode":"multiply","opacity":0.45}));
        for op in ["gimp:posterize","gimp:threshold","gegl:motion-blur-linear", "gegl:unsharp-mask", "gegl:median-blur",
            "gegl:high-pass", "gegl:invert-gamma"] {
            let preview = request("filter.previewBegin", json!({"layerId":id,"operation":op,"properties":{}}));
            request("filter.commitLive", json!({"previewId":preview["previewId"]}));
        }
        let level_settings = json!({"inLow":0.2,"inHigh":0.8,"outLow":0.0,"outHigh":1.0,"gamma":1.35,
            "levelChannels":{"red":{"gamma":0.8},"green":{"outHigh":0.6},"blue":{"inLow":0.2,"gamma":1.5}}});
        for (op, properties) in [
            ("gimp:levels", level_settings.clone()),
            ("gegl:pixelize", json!({"sizeX":18,"sizeY":18})),
            ("gegl:median-blur", json!({"percentile":0,"radius":4})),
            ("gegl:median-blur", json!({"percentile":100,"radius":2})),
            ("gegl:brightness-contrast", json!({"brightness":-0.35,"contrast":1.1})),
            ("gimp:curves", json!({"channel":"red","points":[[0,0],[0.4,0.6],[1,1]],
                "channels":{"blue":[[0,0.2],[1,1]]}})),
        ] {
            let preview = request("filter.previewBegin", json!({"layerId":id,"operation":op,"properties":properties}));
            request("filter.commitLive", json!({"previewId":preview["previewId"]}));
        }
        request("select.rect", json!({"x":0,"y":0,"width":10,"height":12}));
        request("filter.mask", json!({"layerId":id,"action":"selection"}));
        request("select.clear", json!({}));
        request("layer.applyStyle", json!({"layerId":id,"styles":{
            "dropShadow":{"enabled":true,"blur":4,"distance":3,"opacity":0.6,"color":"#234567"},
            "stroke":{"enabled":true,"size":3,"position":"outside","opacity":0.8,"color":"#f9154e"},
            "outerGlow":{"enabled":true,"radius":7,"opacity":0.5,"color":"#abbccd"},
            "innerGlow":{"enabled":true,"radius":4,"opacity":0.6,"color":"#ccbbaa"},
            "innerShadow":{"enabled":true,"blur":2,"distance":3,"opacity":0.3,"color":"#666666"},
            "bevel":{"enabled":true,"size":3,"opacity":0.4},
            "colorOverlay":{"enabled":true,"opacity":0.5,"color":"#982867"},
            "gradientOverlay":{"enabled":true,"angle":45,"startColor":"#8899aa","endColor":"#dd66cc","opacity":0.3},
            "blendIf":{"enabled":true,"thisLayer":[0,15,178,213],"underlying":[0,0,255,255],
                "channels":{"green":{"thisLayer":[12,26,191,234],"underlying":[8,24,255,255]}}}
        }}));
        let adj = request("layer.addAdjustment", json!({"kind":"levels"}));
        request("filter.revise", json!({"layerId":adj["layerId"],"filterId":adj["filterId"],
            "properties":level_settings}));
        request("layer.addAdjustment", json!({"kind":"gradient-map","startColor":"#FFEEDD","endColor":"#AACCEE"}));
        let other_kinds = ["curves", "color-balance", "hue-saturation", "brightness-contrast",
            "exposure", "bw-mono", "vibrance", "posterize", "threshold", "invert"];
        for kind in other_kinds {
            request("layer.addAdjustment", json!({"kind":kind}));
        }
        request("layer.addAdjustment",json!({"kind":"channel-mixer","values":[110,-10,0,0,0,100,0,0,0,0,100,0]}));
        request("layer.addAdjustment",json!({"kind":"selective-color","values":vec![5;36],"relative":true}));
        for (ext, bits) in [("psd", 8), ("psb", 16)] {
            let path = tmp.path().join(format!("effects.{ext}"));
            export_document_psd_internal(&worker, doc, inc, &session, &path, ext == "psb",
                Some(bits), tmp.path(), "effects").unwrap();
            keep_exchange_sample(&path);
            let result = formats::prepare_external_import(&path, &tmp.path().join(ext)).unwrap();
            assert_eq!(result.layers.len(), 5 + other_kinds.len(), "{:?}",result.warnings);
            let object = result.layers.iter().find(|l|l.smart_object.is_some()).unwrap();
            let styles = object.styles.as_ref().unwrap();
            for name in ["dropShadow","stroke","outerGlow","innerGlow","innerShadow","bevel","colorOverlay","gradientOverlay"] {
                assert_eq!(styles[name]["enabled"],true,"{name} {styles}");
            }
            assert_eq!(styles["blendIf"]["thisLayer"],json!([0,15,178,213]));
            let filters = object.smart_filters.as_ref().unwrap();
            assert_eq!(styles["blendIf"]["channels"]["green"]["underlying"], json!([8,24,255,255]));
            assert_eq!(filters.len(), 14);
            assert_eq!(object.smart_object.as_ref().unwrap()["quad"],quad);
            assert_eq!(filters[11]["operation"],"gimp:threshold");
            assert_eq!(filters[12]["operation"],"gimp:posterize");
            assert_eq!(filters[0]["operation"], "gimp:curves");
            assert_eq!(filters[0]["properties"]["channels"]["blue"][0][1], 0.2);
            assert_eq!(filters[1]["properties"]["brightness"], -0.35);
            assert_eq!(filters[2]["properties"]["percentile"], 100);
            assert_eq!(filters[3]["properties"]["percentile"], 0);
            assert_eq!(filters[4]["properties"]["sizeX"], 18.0);
            assert_eq!(filters[5]["properties"]["levelChannels"]["blue"]["gamma"], 1.5);
            assert_eq!(filters[6]["operation"], "gegl:invert-gamma");
            let filter = &filters[13];
            assert_eq!(filter["operation"],"gegl:gaussian-blur");
            assert_eq!(filter["blendMode"],"multiply");
            assert!((filter["opacity"].as_f64().unwrap()-0.45).abs()<0.01);
            let pixels = std::fs::read(object.filter_mask_path.as_ref().unwrap()).unwrap();
            assert_eq!((pixels[0],pixels[15]),(255,0));
            let adjustments: Vec<_> = result.layers.iter().filter_map(|l|l.adjustment.as_ref()).collect();
            assert_eq!(adjustments[0]["properties"]["inLow"],0.2);
            assert_eq!(adjustments[0]["properties"]["gamma"],1.35);
            assert_eq!(adjustments[0]["properties"]["levelChannels"]["green"]["outHigh"],0.6);
            assert_eq!(adjustments[0]["properties"]["levelChannels"]["red"]["gamma"],0.8);
            assert_eq!(adjustments[1]["properties"]["startColor"],"#FFEEDD");
            assert_eq!(adjustments.len(), 4 + other_kinds.len());
            for (i, kind) in other_kinds.iter().enumerate() {
                assert_eq!(adjustments[i + 2]["kind"], *kind);
            }
            // Verify the decoded editor properties against the installed operations.
            if ext == "psb" {
                let (dest, blank) = wave2_document(json!({"width":64, "height":64}));
                let restore = |cmd: &str, args| protected_test_request(&dest, &blank, cmd, args);
                let pasted = restore("layer.pastePng", json!({"path":object.png_path,"x":object.x,"y":object.y}));
                let layer = &pasted["layerId"];
                let mut args = object.smart_object.clone().unwrap();
                args["layerId"] = layer.clone();
                restore("smart.attach", args);
                for filter in filters.iter().rev() {
                    let start = restore("filter.previewBegin", json!({"layerId":layer,"name":filter["name"],
                        "operation":filter["operation"],"properties":filter["properties"]}));
                    let end = restore("filter.commitLive", json!({"previewId":start["previewId"]}));
                    restore("filter.revise", json!({"layerId":layer, "filterId":end["filterId"],
                        "blendMode":filter["blendMode"], "opacity":filter["opacity"]}));
                }
                restore("filter.mask", json!({"layerId":layer,"action":"import","path":object.filter_mask_path}));
                restore("layer.applyStyle", json!({"layerId":layer,"styles":styles}));
                for adj in adjustments {
                    let props = &adj["properties"];
                    let mut args = json!({"kind":adj["kind"]});
                    if adj["kind"] == "gradient-map" {
                        args["startColor"] = props["startColor"].clone();
                        args["endColor"] = props["endColor"].clone();
                    }
                    if adj["kind"]=="channel-mixer" || adj["kind"]=="selective-color" {
                        args["values"]=props["values"].clone();
                        args["relative"]=props["relative"].clone();
                    }
                    let created = restore("layer.addAdjustment", args);
                    if !created["filterId"].is_null() && props != &json!({}) {
                        restore("filter.revise", json!({"layerId":created["layerId"],"filterId":created["filterId"],
                            "properties":props}));
                    }
                }
            }
        }
    }

    #[test]
    fn smart_object_export_preserves_shared_embedded_source_and_type() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let session = worker.lock().unwrap().session_id().unwrap().to_owned();
        let doc = snap["document"].as_str().unwrap();
        let inc = snap["incarnation"].as_u64().unwrap();
        let tmp = tempfile::tempdir().unwrap();
        let request = |cmd: &str, args| protected_test_request(&worker, &snap, cmd, args);
        let text = request("text.create", json!({"content":"Live Ω","fontSize":16,"x":3,"y":12,"colorHex":"#f31515"}));
        let obj = request("smart.convert", json!({"layerIds":[text["layerId"]]}));
        request("layer.duplicate", json!({"layerId":obj["layerId"],"dy":22}));
        request("text.create", json!({"content":"Title","fontSize":12,"x":5,"y":1,"colorHex":"#00ff00"}));
        for (ext, bits) in [("psd", 8), ("psb", 16)] {
            let path = tmp.path().join(format!("artwork.{ext}"));
            export_document_psd_internal(&worker, doc, inc, &session, &path, ext == "psb",
                Some(bits), tmp.path(), "demo").unwrap();
            keep_exchange_sample(&path);
            let result = formats::prepare_external_import(&path, &tmp.path().join(ext)).unwrap();
            let placed: Vec<_> = result.layers.iter().filter_map(|l| l.smart_object.as_ref()).collect();
            assert_eq!(placed.len(), 2, "{:?}", result.warnings);
            assert_eq!(placed[0], placed[1]);
            assert!(result.layers.iter().any(|l| l.text.as_ref().is_some_and(|t| t["content"] == "Title")));
            let contents = Path::new(placed[0]["path"].as_str().unwrap());
            let inner = formats::prepare_external_import(contents, &tmp.path().join("inner")).unwrap();
            assert_eq!(inner.layers[0].text.as_ref().unwrap()["content"], "Live Ω");
            let preview = result.layers.iter().find(|l| l.smart_object.is_some()).unwrap();
            let pasted = request("layer.pastePng", json!({"path":preview.png_path,"x":preview.x,"y":preview.y}));
            let mut args = placed[0].clone();
            args["layerId"] = pasted["layerId"].clone();
            let attached = request("smart.attach", args);
            assert_eq!(attached["snapshot"]["layers"][0]["smartObject"]["format"], "psd");
            let (env, raw, _) = worker.lock().unwrap().request("smart.bytes", Some(doc), Some(inc),
                None, json!({"layerId":pasted["layerId"]})).unwrap();
            assert_eq!(env["ok"], true);
            assert_eq!(raw, std::fs::read(contents).unwrap());
            request("layer.delete", json!({"layerId":pasted["layerId"]}));
        }
    }

    #[test]
    fn real_worker_layered_psd_psb_roundtrip_preserves_metadata() {
        let mut host = require_worker_for_integration_test().expect("build gimp-next-worker");
        let dir = std::env::temp_dir().join(unique_work_stem("psd-roundtrip"));
        std::fs::create_dir_all(&dir).unwrap();
        let seed = tagged_jpeg(&dir);
        let opened = host.request("document.importImage", None, None, None, json!({"path":seed})).unwrap().0;
        let doc = opened["data"]["document"].as_str().unwrap();
        let inc = opened["data"]["incarnation"].as_u64().unwrap();
        let profile = host.request("image.colorProfile", Some(doc), Some(inc), None,
            json!({"action":"assign","preset":"adobe-rgb"})).unwrap().0;
        assert_eq!(profile["ok"], true, "{profile}");
        let added = host.request("layer.create", Some(doc), Some(inc), None,
            json!({"name":"Top","fill":"white"})).unwrap().0;
        assert_eq!(added["ok"], true, "{added}");

        for (ext, depth) in [("psd", 8), ("psb", 16)] {
            let path = dir.join(format!("original.{ext}"));
            let session = host.session_id().unwrap().to_owned();
            let worker = Mutex::new(host);
            export_document_psd_internal(&worker, doc, inc, &session, &path, ext == "psb",
                Some(depth), &dir, &unique_work_stem("test")).unwrap();
            host = worker.into_inner().unwrap();
            let imported = formats::prepare_external_import(&path, &dir.join(ext)).unwrap();
            assert_eq!(imported.kind, "psd-layers");
            assert_eq!(imported.layers.len(), 2);
            let icc = std::fs::read(imported.icc_path.as_ref().unwrap()).unwrap();
            assert_eq!(&icc[36..40], b"acsp");
            let created = host.request("document.create", None, None, None, json!({
                "width":imported.width,"height":imported.height,"background":"transparent",
                "precision":if depth == 16 { "u16-non-linear" } else { "u8-non-linear" },
                "resolutionX":imported.dpi_x,"resolutionY":imported.dpi_y
            })).unwrap().0;
            let id = created["data"]["document"].as_str().unwrap();
            let epoch = created["data"]["incarnation"].as_u64().unwrap();
            let mut apply = |cmd, args| {
                let env = host.request(cmd, Some(id), Some(epoch), None, args).unwrap().0;
                assert_eq!(env["ok"], true, "{cmd}: {env}");
                env["data"]["snapshot"].clone()
            };
            for layer in &imported.layers {
                apply("layer.pastePng", json!({"path":layer.png_path,"name":layer.name,
                    "x":layer.x,"y":layer.y,"position":0}));
            }
            apply("layer.delete", json!({"layerId":created["data"]["snapshot"]["layers"][0]["id"]}));
            apply("image.colorProfile", json!({"action":"assign","iccPath":imported.icc_path}));
            let ready = apply("document.finalizeImport", json!({
                "sourcePath":path,"exifPath":imported.exif_path,"xmpPath":imported.xmp_path
            }));
            assert_eq!(ready["dirty"], false);
            assert_eq!(ready["layers"].as_array().unwrap().len(), 2);
            // Re-export after cleanup to prove the worker retained the actual metadata.
            std::fs::remove_dir_all(dir.join(ext)).unwrap();
            let output = dir.join(format!("rebuilt.{ext}"));
            let session = host.session_id().unwrap().to_owned();
            let worker = Mutex::new(host);
            export_document_psd_internal(&worker, id, epoch, &session, &output, ext == "psb",
                Some(depth), &dir, &unique_work_stem("test")).unwrap();
            host = worker.into_inner().unwrap();
            let result = formats::prepare_external_import(&output, &dir.join("verify")).unwrap();
            assert_eq!(result.layers.len(), 2);
            assert!((result.dpi_x.unwrap() - 144.0).abs() < 0.01);
            assert!((result.dpi_y.unwrap() - 72.0).abs() < 0.01);
            assert_eq!(std::fs::read(result.icc_path.unwrap()).unwrap(), icc);
            let exif = std::fs::read(result.exif_path.unwrap()).unwrap();
            assert!(exif.windows(9).any(|bytes| bytes == b"NeuralCam"));
            assert!(std::fs::read_to_string(result.xmp_path.unwrap()).unwrap().contains("NeuralCreator"));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wave13_native_png_warns_when_decoder_drops_bad_iccp() {
        let worker = Mutex::new(require_worker_for_integration_test().expect("build gimp-next-worker"));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "bad-icc", "png");
        let mut png = formats::encode_rgba_png(1, 1, &[255, 0, 0, 255]);
        // Valid chunk framing and CRC, invalid compressed profile after IHDR.
        let mut chunk = b"\0\0\0\x09iCCPbad\0\0junk".to_vec();
        chunk.extend_from_slice(&[1, 195, 40, 70]);
        png.splice(33..33, chunk);
        std::fs::write(&path, png).unwrap();
        let data = protected_test_request(&worker, &Value::Null, "document.importImage", json!({"path":path}));
        assert_eq!(data["snapshot"]["width"], 1);
        assert!(data["snapshot"]["warnings"].to_string().contains("ICC profile"), "{data}");
        for len in 0..8 {
            std::fs::write(&path, &b"\x89PNG\r\n\x1a\n"[..len]).unwrap();
            let env = worker.lock().unwrap().request("document.importImage", None, None, None,
                json!({"path":path})).unwrap().0;
            assert_eq!(env["ok"], false);
            assert!(env["error"].to_string().contains("Invalid or incomplete png"), "{env}");
        }
    }

    #[test]
    fn wave14_native_srgb_png_jpeg_multipart_and_tiff_profiles() {
        use image::ImageEncoder;
        let (worker, doc) = wave2_document(json!({"width":4,"height":4,"background":"white"}));
        let mut temps = TempFileGuard::default();
        let (env, metadata, _) = worker.lock().unwrap().request("document.snapshot",
            doc["document"].as_str(), doc["incarnation"].as_u64(), None, json!({"psdMetadata":true})).unwrap();
        let icc = &metadata[..env["data"]["iccLength"].as_u64().unwrap() as usize];
        assert_eq!(&icc[36..40], b"acsp");
        let import = |path: &Path| protected_test_request(&worker, &Value::Null,
            "document.importImage", json!({"path":path}))["snapshot"]["warnings"].clone();

        let path = temps.path(&std::env::temp_dir(), "valid-srgb", "png");
        let mut png = Vec::new();
        let mut encoder = image::codecs::png::PngEncoder::new(&mut png);
        encoder.set_icc_profile(icc.to_vec()).unwrap();
        encoder.write_image(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8).unwrap();
        assert!(png.windows(4).any(|w| w == b"iCCP"));
        std::fs::write(&path, png).unwrap();
        assert_eq!(import(&path), json!([]), "valid PNG");

        let path = temps.path(&std::env::temp_dir(), "valid-srgb", "tiff");
        protected_test_request(&worker, &doc, "document.exportImage",
            json!({"destPath":path,"format":"tiff","bitDepth":16}));
        assert!(std::fs::read(&path).unwrap().windows(4).any(|w| w == b"acsp"));
        assert_eq!(import(&path), json!([]), "valid TIFF");

        let path = temps.path(&std::env::temp_dir(), "embedded", "jpg");
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .write_image(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8).unwrap();
        // Keep the JPEG frame valid even for incomplete or corrupt ICC payloads.
        let tagged = |parts: &[&[u8]], count: u8| {
            let mut bytes = jpeg[..2].to_vec();
            for (i, part) in parts.iter().enumerate() {
                bytes.extend_from_slice(b"\xff\xe2");
                bytes.extend_from_slice(&((16 + part.len()) as u16).to_be_bytes());
                bytes.extend_from_slice(b"ICC_PROFILE\0");
                bytes.extend_from_slice(&[i as u8 + 1, count]);
                bytes.extend_from_slice(part);
            }
            bytes.extend_from_slice(&jpeg[2..]);
            std::fs::write(&path, bytes).unwrap();
            import(&path)
        };
        let (head, tail) = icc.split_at(icc.len() / 2);
        assert_eq!(tagged(&[icc], 1), json!([]), "valid JPEG");
        assert_eq!(tagged(&[head, tail], 2), json!([]), "two-part JPEG");
        for warnings in [tagged(&[b"junk"], 1), tagged(&[head], 2), tagged(&[&icc[..48]], 1)] {
            assert!(warnings.to_string().contains("ICC profile"), "{warnings}");
        }
    }

    #[test]
    fn real_worker_import_webp_warns_on_malformed_embedded_icc() {
        let worker = Mutex::new(require_worker_for_integration_test().expect("build gimp-next-worker"));
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "bad-icc", "webp");
        // Wrap a valid 1x1 lossless frame in VP8X with the ICC flag set.
        let mut encoded = Vec::new();
        image::codecs::webp::WebPEncoder::new_lossless(&mut encoded)
            .encode(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8).unwrap();
        assert_eq!(&encoded[12..16], b"VP8L");
        for payload in [b"junk".as_slice(), b""] {
            let mut bytes = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0".to_vec();
            bytes.extend_from_slice(&[0x20,0,0,0,0,0,0,0,0,0]);
            bytes.extend_from_slice(b"ICCP");
            bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            bytes.extend_from_slice(payload);
            bytes.extend_from_slice(&encoded[12..]);
            let size = (bytes.len() - 8) as u32;
            bytes[4..8].copy_from_slice(&size.to_le_bytes());
            std::fs::write(&path, bytes).unwrap();
            let imported = protected_test_request(&worker, &Value::Null, "document.importImage", json!({"path":path}));
            let snap = &imported["snapshot"];
            assert_eq!(snap["width"], 1);
            assert_eq!(snap["height"], 1);
            assert!(snap["warnings"].as_array().unwrap().iter().any(|w|
                w.as_str().is_some_and(|s| s.contains("ICC profile"))), "{snap}");
            let sample = protected_test_request(&worker, snap, "color.sample", json!({"x":0,"y":0,"scope":"merged"}));
            let rgba = &sample["documentRgba"];
            assert!(rgba[0].as_f64().unwrap() > 0.99 && rgba[1].as_f64().unwrap() < 0.01
                && rgba[2].as_f64().unwrap() < 0.01 && rgba[3].as_f64().unwrap() > 0.99, "{rgba}");
        }
        let clean = protected_test_request(&worker, &Value::Null, "document.create", json!({"width":16,"height":16}));
        assert_eq!(clean["snapshot"]["warnings"], json!([]));
    }

    #[test]
    fn real_worker_wave5_metadata_icc_dpi_overwrite_float_and_finalize() {
        let mut host = WorkerHost::new();
        if host.restart().is_err() {
            if std::env::var_os("GIMP_NEXT_REQUIRE_WORKER").is_some() {
                panic!("GIMP_NEXT_REQUIRE_WORKER set but worker failed to spawn");
            }
            return;
        }
        let dir = std::env::temp_dir().join(format!("nc-wave5-formats-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("mkdir wave5");

        let base_jpg = tagged_jpeg(&dir);

        // 2. Import seed JPEG -> verify DPI=144, imported=true, path="", importedPath=base_jpg
        let (imp, _, _) = host
            .request("document.importImage", None, None, None, json!({ "path": base_jpg.to_string_lossy() }))
            .expect("import seed jpg");
        assert_eq!(imp["ok"], true, "import failed: {imp}");
        let doc_id = imp["data"]["document"].as_str().unwrap().to_string();
        let inc = imp["data"]["incarnation"].as_u64().unwrap();
        let snap = &imp["data"]["snapshot"];
        assert_eq!(snap["imported"], json!(true));
        assert_eq!(snap["path"], json!(""));
        assert_eq!(snap["importedPath"], json!(base_jpg.to_string_lossy()));
        assert!((snap["resolutionX"].as_f64().unwrap() - 144.0).abs() < 0.5, "DPI lost on import: {snap}");
        assert!((snap["resolutionY"].as_f64().unwrap() - 72.0).abs() < 0.5);
        assert_eq!((&snap["width"], &snap["height"]), (&json!(24), &json!(32)));

        // Exercise the actual remote binding path, including the recipe used for a layer.
        let worker = Mutex::new(host);
        let bindings = ["canvas", "active-layer"].into_iter().map(|source| (
            source.to_string(), McpCanvasBinding {
                source: source.to_string(), format: "scenario-asset".into(), disk_path: None,
            }
        )).collect();
        let (_, uploads, _stage) = resolve_mcp_bindings(McpBindingContext {
            worker: &worker, session: snap["session"].as_str(), document: Some(&doc_id),
            incarnation: inc, active_layer_id: snap["layers"][0]["id"].as_str(), scope: None,
        }, &dir, Some(bindings), &mut json!({})).unwrap();
        assert_eq!(uploads.len(), 2);
        for upload in uploads {
            let bytes = std::fs::read(upload.file_path).unwrap();
            assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 24);
            for tag in ["NeuralCam", "NeuralCreator"] {
                assert!(!bytes.windows(tag.len()).any(|w| w == tag.as_bytes()), "leaked {tag}");
            }
        }
        let mut host = worker.into_inner().unwrap();

        // Assign Adobe RGB ICC profile so we verify ICC + EXIF + XMP + DPI all survive export!
        let (cp, _, _) = host
            .request(
                "image.colorProfile",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "action": "assign", "preset": "adobe-rgb" }),
            )
            .expect("assign adobe rgb");
        assert_eq!(cp["ok"], true, "assign adobe-rgb failed: {cp}");

        // Exercise the production writer and re-import the files without patching any resources.
        let mut layered_profiles = Vec::new();
        for (ext, depth) in [("psd", 8), ("psb", 16)] {
            let dest = dir.join(format!("tagged.{ext}"));
            let session = host.session_id().unwrap().to_owned();
            let worker = Mutex::new(host);
            export_document_psd_internal(&worker, &doc_id, inc, &session, &dest, ext == "psb",
                Some(depth), &dir, &unique_work_stem("test")).unwrap();
            host = worker.into_inner().unwrap();
            let imported = formats::prepare_external_import(&dest, &dir.join(ext)).unwrap();
            assert!((imported.dpi_x.unwrap() - 144.0).abs() < 0.5);
            assert!((imported.dpi_y.unwrap() - 72.0).abs() < 0.5);
            let icc = std::fs::read(imported.icc_path.unwrap()).unwrap();
            assert_eq!(&icc[36..40], b"acsp");
            let bytes = std::fs::read(dest).unwrap();
            let mut section = &bytes[34..34 + u32::from_be_bytes(bytes[30..34].try_into().unwrap()) as usize];
            for id in [1005u16, 1039, 1058, 1060] {
                assert_eq!(&section[..4], b"8BIM");
                assert_eq!(&section[4..6], &id.to_be_bytes());
                let len = u32::from_be_bytes(section[8..12].try_into().unwrap()) as usize;
                let data = &section[12..12 + len];
                match id {
                    1039 => assert_eq!(data, icc),
                    1058 => {
                        assert!(data.starts_with(b"II*\0") || data.starts_with(b"MM\0*"));
                        assert!(data.windows(9).any(|w| w == b"NeuralCam"));
                    }
                    1060 => assert!(std::str::from_utf8(data).unwrap().contains("NeuralCreator")),
                    _ => {}
                }
                section = &section[12 + len + len % 2..];
            }
            assert!(section.is_empty());
            layered_profiles.push((ext, icc));
        }

        // 3. Export to JPEG, PNG, TIFF, and WebP -> verify EXIF, XMP, DPI, and ICC survive across ALL FOUR!
        for (fmt, fname) in [("jpeg", "out.jpg"), ("png", "out.png"), ("tiff", "out.tif"), ("webp", "out.webp")] {
            let out_path = dir.join(fname);
            let (exp, _, _) = host
                .request(
                    "document.exportImage",
                    Some(&doc_id),
                    Some(inc),
                    None,
                    json!({ "destPath": out_path.to_string_lossy(), "format": fmt, "quality": 95 }),
                )
                .expect("export");
            assert_eq!(exp["ok"], true, "export {fmt} failed: {exp}");
            let bytes = std::fs::read(&out_path).expect("read exported file");
            assert!(
                bytes.windows(b"NeuralCam".len()).any(|w| w == b"NeuralCam"),
                "{fmt} export dropped EXIF Make=NeuralCam!"
            );
            assert!(
                bytes.windows(b"NeuralCreator".len()).any(|w| w == b"NeuralCreator"),
                "{fmt} export dropped XMP dc:creator=NeuralCreator!"
            );
            if fmt == "webp" {
                assert!(
                    bytes.windows(4).any(|w| w == b"ICCP"),
                    "WebP export did not embed ICCP chunk!"
                );
            }
            // Re-import exported file and verify DPI=144 AND non-sRGB ICC profile survived!
            let (reimp, _, _) = host
                .request("document.importImage", None, None, None, json!({ "path": out_path.to_string_lossy() }))
                .expect("reimport");
            assert_eq!(reimp["ok"], true, "reimport {fmt} failed: {reimp}");
            let rs = &reimp["data"]["snapshot"];
            assert!(
                (rs["resolutionX"].as_f64().unwrap() - 144.0).abs() < 1.0,
                "{fmt} round-trip lost DPI 144: got {}",
                rs["resolutionX"]
            );
            assert_eq!(
                rs["colorProfile"]["isBuiltin"],
                json!(false),
                "{fmt} round-trip lost embedded ICC profile: {}",
                rs["colorProfile"]
            );
            let rid = reimp["data"]["document"].as_str().unwrap().to_string();
            let rinc = reimp["data"]["incarnation"].as_u64().unwrap();
            let _ = host.request("document.close", Some(&rid), Some(rinc), None, json!({}));
        }

        // Extract the worker-exported Adobe RGB profile, then paste identical
        // untagged PNG samples with and without that profile into an sRGB image.
        {
            use image::ImageDecoder;
            let mut decoder = image::ImageReader::open(dir.join("out.jpg")).unwrap().into_decoder().unwrap();
            let profile = dir.join("adobe.icc");
            let adobe_rgb = decoder.icc_profile().unwrap().unwrap();
            for (ext, icc) in layered_profiles {
                assert_eq!(icc, adobe_rgb,
                    "{ext} profile differs from the assigned Adobe RGB profile");
            }
            std::fs::write(&profile, adobe_rgb).unwrap();
            let png = dir.join("layer.png");
            image::RgbaImage::from_pixel(8, 8, image::Rgba([160, 80, 50, 255])).save(&png).unwrap();
            let target = host.request("document.create", None, None, None,
                json!({"width":8,"height":8})).unwrap().0;
            let id = target["data"]["document"].as_str();
            let epoch = target["data"]["incarnation"].as_u64();
            let mut sample = |args| {
                let paste = host.request("layer.pastePng", id, epoch, None, args).unwrap().0;
                assert_eq!(paste["ok"], true, "{paste}");
                let pixel = host.request("color.sample", id, epoch, None, json!({"x":3,"y":3})).unwrap().0;
                pixel["data"]["documentRgba"][0].as_f64().unwrap()
            };
            let plain = sample(json!({"path":png}));
            let converted = sample(json!({"path":png,"iccPath":profile}));
            assert!(converted > plain + 0.04, "expected Adobe RGB conversion, {plain} -> {converted}");
            let _ = host.request("document.close", id, epoch, None, json!({}));
        }

        // 4. Extension vs encoder mismatch MUST fail with INVALID_ARGUMENT
        let mismatch = dir.join("wrong.png");
        let (bad_ext, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": mismatch.to_string_lossy(), "format": "jpeg" }),
            )
            .expect("mismatch request");
        assert_eq!(bad_ext["ok"], false);
        assert_eq!(bad_ext["error"]["code"], json!("INVALID_ARGUMENT"));
        assert!(!mismatch.exists());

        // 5. Overwrite Source: default MUST fail; explicit allowOverwriteSource=true MUST succeed!
        let (blocked_ow, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": base_jpg.to_string_lossy(), "format": "jpeg", "quality": 90 }),
            )
            .expect("default overwrite blocked");
        assert_eq!(blocked_ow["ok"], false);
        let (allowed_ow, _, _) = host
            .request(
                "document.exportImage",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "destPath": base_jpg.to_string_lossy(),
                    "format": "jpeg",
                    "quality": 90,
                    "allowOverwriteSource": true
                }),
            )
            .expect("explicit overwrite allowed");
        assert_eq!(allowed_ow["ok"], true, "allowOverwriteSource failed: {allowed_ow}");

        // 6. document.finalizeImport clears undo stack + dirty state
        let (fin, _, _) = host
            .request(
                "document.finalizeImport",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "sourcePath": base_jpg.to_string_lossy() }),
            )
            .expect("finalizeImport");
        assert_eq!(fin["ok"], true, "finalizeImport failed: {fin}");
        assert_eq!(fin["data"]["snapshot"]["dirty"], json!(false));
        assert_eq!(fin["data"]["snapshot"]["history"]["undoCount"], json!(0));
        let _ = host.request("document.close", Some(&doc_id), Some(inc), None, json!({}));

        // 7. 32-bit float linear HDR document -> export 32-bit float TIFF + .hdr -> re-import preserves HDR > 2.0!
        let (fdoc, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "name": "hdr-export.xcf", "width": 16, "height": 16, "precision": "float-linear" }),
            )
            .expect("create float doc");
        let fdid = fdoc["data"]["document"].as_str().unwrap().to_string();
        let finc = fdoc["data"]["incarnation"].as_u64().unwrap();
        let flid = fdoc["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();
        let raw_hdr = dir.join("hdr_2_5.raw");
        let mut floats = Vec::with_capacity(16 * 16 * 4 * 4);
        for _ in 0..(16 * 16) {
            for v in [2.5f32, 1.5f32, 0.5f32, 1.0f32] {
                floats.extend_from_slice(&v.to_le_bytes());
            }
        }
        std::fs::write(&raw_hdr, &floats).expect("write raw hdr");
        let (rep, _, _) = host
            .request(
                "layer.replacePixels",
                Some(&fdid),
                Some(finc),
                None,
                json!({ "layerId": flid, "path": raw_hdr.to_string_lossy(), "raw": true, "bitDepth": 32, "width": 16, "height": 16 }),
            )
            .expect("replacePixels hdr");
        assert_eq!(rep["ok"], true);
        for (fmt, fname) in [("tiff", "hdr32.tif"), ("hdr", "hdr32.hdr")] {
            let p = dir.join(fname);
            let (exp, _, _) = host
                .request(
                    "document.exportImage",
                    Some(&fdid),
                    Some(finc),
                    None,
                    json!({ "destPath": p.to_string_lossy(), "format": fmt, "bitDepth": 32 }),
                )
                .expect("export hdr");
            assert_eq!(exp["ok"], true, "export {fmt} 32-bit failed: {exp}");
            let (reimp, _, _) = host
                .request("document.importImage", None, None, None, json!({ "path": p.to_string_lossy() }))
                .expect("reimport hdr");
            assert_eq!(reimp["ok"], true);
            let rprec = reimp["data"]["snapshot"]["precision"].as_str().unwrap_or("");
            assert!(
                rprec.starts_with("float-"),
                "{fmt} lost 32-bit float precision: got {rprec}"
            );
            let rid = reimp["data"]["document"].as_str().unwrap().to_string();
            let rinc = reimp["data"]["incarnation"].as_u64().unwrap();
            let (smp, _, _) = host
                .request("color.sample", Some(&rid), Some(rinc), None, json!({ "x": 8, "y": 8 }))
                .expect("sample hdr");
            let r_val = smp["data"]["documentRgba"][0].as_f64().unwrap();
            eprintln!("HDR round-trip {fmt}: precision={rprec}, r={r_val}");
            assert!(r_val > 2.0, "{fmt} clipped HDR value 2.5 down to {r_val}");
            if fmt == "hdr" {
                let (linked, _, _) = host
                    .request(
                        "layer.placeLinked",
                        Some(&fdid),
                        Some(finc),
                        None,
                        json!({ "path": p.to_string_lossy(), "x": 0, "y": 0 }),
                    )
                    .expect("placeLinked hdr");
                assert_eq!(linked["ok"], true, "layer.placeLinked must decode .hdr via register_raster_loader: {linked}");
            }
            let _ = host.request("document.close", Some(&rid), Some(rinc), None, json!({}));
        }

        // 8. Fast export.estimateSize on large canvas (>1MP)
        let (est, _, _) = host
            .request("export.estimateSize", Some(&fdid), Some(finc), None, json!({ "format": "png", "bitDepth": 16 }))
            .expect("estimateSize");
        assert_eq!(est["ok"], true);
        assert!(est["data"]["bytes"].as_u64().unwrap_or(0) > 0);
        let _ = host.request("document.close", Some(&fdid), Some(finc), None, json!({}));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn wave6_outpaint_overflow_and_instance_lock_checks() {
        // 1. outpaint_border rejects integer overflow and >128 MP allocations cleanly without panicking!
        let src = vec![255u8; 4 * 4 * 4];
        assert!(outpaint_border(&|| Ok(()), &src, (4, 4), (4, 4), (usize::MAX, 2), (0, 0), (0, 0)).is_err());
        assert!(outpaint_border(&|| Ok(()), &src, (4, 4), (4, 4), (20000, 20000), (0, 0), (0, 0)).is_err());

        // 2. AppInstanceLock holds exclusive cross-process OS lock and detects secondary instance
        let dir = std::env::temp_dir().join(format!("nc-wave6-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let first = recovery::AppInstanceLock::try_acquire(&dir).expect("acquire first lock");
        assert!(first.is_some());
        assert!(!recovery::is_secondary_instance());
        let second = recovery::AppInstanceLock::try_acquire(&dir).expect("attempt second lock");
        assert!(second.is_none());
        assert!(recovery::is_secondary_instance());
        drop(first);
        let third = recovery::AppInstanceLock::try_acquire(&dir).expect("reacquire after drop");
        assert!(third.is_some());
        assert!(!recovery::is_secondary_instance());
        drop(third);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_worker_wave7_multi_layer_single_undo_and_mask_filter() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({ "width": 64, "height": 64, "background": "transparent" }),
            )
            .expect("create doc");
        assert_eq!(created["ok"], true, "{created}");
        let doc = created["data"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let l1 = created["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();

        let (c2, _, _) = host
            .request("layer.create", Some(&doc), Some(inc), None, json!({ "name": "L2", "fill": "white" }))
            .expect("create L2");
        assert_eq!(c2["ok"], true);
        let l2 = c2["data"]["layerId"].as_str().unwrap().to_string();
        let (c3, _, _) = host
            .request("layer.create", Some(&doc), Some(inc), None, json!({ "name": "L3", "fill": "white" }))
            .expect("create L3");
        assert_eq!(c3["ok"], true);
        let l3 = c3["data"]["layerId"].as_str().unwrap().to_string();
        let undo_before = c3["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap();

        // 1. Multi-layer translate -> 1 undo step, both moved, 1 undo reverts both
        let (tr, _, _) = host
            .request(
                "layer.translate",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l1, "layerIds": [l1, l2], "dx": 14, "dy": -9 }),
            )
            .expect("multi translate");
        assert_eq!(tr["ok"], true, "{tr}");
        assert_eq!(tr["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(), undo_before + 1);
        let find_layer = |snap: &Value, id: &str| -> Value {
            snap["layers"].as_array().unwrap().iter().find(|l| l["id"] == id).cloned().unwrap()
        };
        assert_eq!(find_layer(&tr["data"]["snapshot"], &l1)["offsetX"], 14);
        assert_eq!(find_layer(&tr["data"]["snapshot"], &l2)["offsetX"], 14);
        let (u1, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo translate");
        assert_eq!(find_layer(&u1["data"]["snapshot"], &l1)["offsetX"], 0);
        assert_eq!(find_layer(&u1["data"]["snapshot"], &l2)["offsetX"], 0);

        // 2. Multi-layer Alt-drag duplicate+move -> 2 new layers, 1 undo step, 1 undo removes both
        let (dup, _, _) = host
            .request(
                "layer.duplicate",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l1, "layerIds": [l1, l2], "dx": 7, "dy": 5 }),
            )
            .expect("multi duplicate");
        assert_eq!(dup["ok"], true, "{dup}");
        let dup_ids = dup["data"]["layerIds"].as_array().unwrap();
        assert_eq!(dup_ids.len(), 2);
        assert_eq!(dup["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(), undo_before + 1);
        assert_eq!(dup["data"]["snapshot"]["layers"].as_array().unwrap().len(), 5);
        for did in dup_ids {
            assert_eq!(find_layer(&dup["data"]["snapshot"], did.as_str().unwrap())["offsetX"], 7);
        }
        let (u2, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo dup");
        assert_eq!(u2["data"]["snapshot"]["layers"].as_array().unwrap().len(), 3);

        // 3. Multi-layer setMode -> 1 undo step
        let (sm, _, _) = host
            .request(
                "layer.setMode",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l1, "layerIds": [l1, l2], "mode": "multiply" }),
            )
            .expect("multi setMode");
        assert_eq!(sm["ok"], true, "{sm}");
        assert_eq!(sm["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(), undo_before + 1);
        assert_eq!(find_layer(&sm["data"]["snapshot"], &l1)["mode"], "multiply");
        assert_eq!(find_layer(&sm["data"]["snapshot"], &l2)["mode"], "multiply");
        let (u3, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo setMode");
        assert_eq!(find_layer(&u3["data"]["snapshot"], &l1)["mode"], "normal");
        assert_eq!(find_layer(&u3["data"]["snapshot"], &l2)["mode"], "normal");

        // 4. Multi-layer opacity gesture -> 1 undo step
        let (ob, _, _) = host
            .request("opacity.begin", Some(&doc), Some(inc), None, json!({ "layerId": l1, "layerIds": [l1, l2] }))
            .expect("multi opacity begin");
        assert_eq!(ob["ok"], true, "{ob}");
        let gid = ob["data"]["gestureId"].as_str().unwrap().to_string();
        let (ou, _, _) = host
            .request("opacity.update", Some(&doc), Some(inc), None, json!({ "gestureId": gid, "opacity": 0.4 }))
            .expect("multi opacity update");
        assert_eq!(ou["ok"], true);
        let (oc, _, _) = host
            .request("opacity.commit", Some(&doc), Some(inc), None, json!({ "gestureId": gid }))
            .expect("multi opacity commit");
        assert_eq!(oc["ok"], true, "{oc}");
        assert_eq!(oc["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(), undo_before + 1);
        assert!((find_layer(&oc["data"]["snapshot"], &l1)["opacity"].as_f64().unwrap() - 0.4).abs() < 0.02);
        assert!((find_layer(&oc["data"]["snapshot"], &l2)["opacity"].as_f64().unwrap() - 0.4).abs() < 0.02);
        let (u4, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo opacity");
        assert!((find_layer(&u4["data"]["snapshot"], &l1)["opacity"].as_f64().unwrap() - 1.0).abs() < 0.02);
        assert!((find_layer(&u4["data"]["snapshot"], &l2)["opacity"].as_f64().unwrap() - 1.0).abs() < 0.02);

        // 5. Multi-layer delete -> 1 undo step
        let (dl, _, _) = host
            .request("layer.delete", Some(&doc), Some(inc), None, json!({ "layerId": l2, "layerIds": [l2, l3] }))
            .expect("multi delete");
        assert_eq!(dl["ok"], true, "{dl}");
        assert_eq!(dl["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(), undo_before + 1);
        assert_eq!(dl["data"]["snapshot"]["layers"].as_array().unwrap().len(), 1);
        let (u5, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo delete");
        assert_eq!(u5["data"]["snapshot"]["layers"].as_array().unwrap().len(), 3);

        // 6. Mask-targeted filter preview & commit merges into mask buffer without altering layer RGB
        let (no_mask, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 4.0, "stdDevY": 4.0 } }),
            )
            .expect("mask filter without mask");
        assert_eq!(no_mask["ok"], false);
        assert_eq!(no_mask["error"]["code"], "INVALID_TARGET");

        // Paint a sharp half-white / half-black mask on L2 (white layer)
        let dir = std::env::temp_dir().join(format!("nc-wave7-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mask_png = dir.join("half_mask.png");
        let mut mask_img = image::RgbaImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                let v = if x < 32 { 255 } else { 0 };
                mask_img.put_pixel(x, y, image::Rgba([v, v, v, 255]));
            }
        }
        mask_img.save(&mask_png).unwrap();
        let (ma, _, _) = host
            .request("mask.fromPng", Some(&doc), Some(inc), None, json!({ "layerId": l2, "path": mask_png.to_string_lossy() }))
            .expect("apply half mask");
        assert_eq!(ma["ok"], true, "{ma}");
        let undo_pre_mask_filter = ma["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap();

        // Hide L3 and L1 so document projection equals L2 with its mask
        let _ = host.request("layer.setVisibility", Some(&doc), Some(inc), None, json!({ "layerId": l3, "visible": false }));
        let _ = host.request("layer.setVisibility", Some(&doc), Some(inc), None, json!({ "layerId": l1, "visible": false }));

        // Sample boundary pixel (32, 32): before blur it is fully masked (alpha ~ 0)
        let (s_before, _, _) = host
            .request("color.sample", Some(&doc), Some(inc), None, json!({ "x": 32, "y": 32 }))
            .expect("sample before mask blur");
        let alpha_before = s_before["data"]["documentRgba"][3].as_f64().unwrap();
        assert!(alpha_before < 0.05, "expected sharp unblurred mask edge alpha ~ 0, got {alpha_before}");

        let (pb, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 5.0, "stdDevY": 5.0 } }),
            )
            .expect("mask blur begin");
        assert_eq!(pb["ok"], true, "{pb}");
        let pid = pb["data"]["previewId"].as_str().unwrap().to_string();
        let (pc, _, _) = host
            .request("filter.commitLive", Some(&doc), Some(inc), None, json!({ "previewId": pid }))
            .expect("mask blur commit");
        assert_eq!(pc["ok"], true, "{pc}");
        assert!(pc["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap() > undo_pre_mask_filter);
        // Layer's NDE filter stack stays empty (mask filter merged into mask buffer for XCF/PSD safety)
        assert_eq!(find_layer(&pc["data"]["snapshot"], &l2)["filters"].as_array().unwrap().len(), 0);

        // After blurring the mask, pixel (32, 32) now has soft intermediate alpha!
        let (s_after, _, _) = host
            .request("color.sample", Some(&doc), Some(inc), None, json!({ "x": 32, "y": 32 }))
            .expect("sample after mask blur");
        let alpha_after = s_after["data"]["documentRgba"][3].as_f64().unwrap();
        assert!(
            alpha_after > 0.25 && alpha_after < 0.75,
            "expected blurred mask boundary alpha ~0.5, got {alpha_after}"
        );

        for locked in [true, false] {
            let changed = host.request("layer.setLockContent", Some(&doc), Some(inc), None,
                json!({"layerId":l2,"component":"layer","locked":locked})).unwrap().0;
            assert_eq!(changed["ok"], true, "{changed}");
            if locked {
                let blocked = host.request("filter.previewBegin", Some(&doc), Some(inc), None,
                    json!({"component":"mask","layerId":l2,"operation":"gegl:gaussian-blur",
                           "properties":{"stdDevX":2.0,"stdDevY":2.0}})).unwrap().0;
                assert_eq!(blocked["error"]["code"], "TARGET_LOCKED", "{blocked}");
            }
        }

        // Locked mask rejects filter.previewBegin with TARGET_LOCKED
        let _ = host.request(
            "layer.setLockContent",
            Some(&doc),
            Some(inc),
            None,
            json!({ "layerId": l2, "component": "mask", "locked": true }),
        );
        let (locked_res, _, _) = host
            .request(
                "filter.previewBegin",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": l2, "component": "mask", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 2.0, "stdDevY": 2.0 } }),
            )
            .expect("locked mask blur");
        assert_eq!(locked_res["ok"], false);
        assert_eq!(locked_res["error"]["code"], "TARGET_LOCKED");

        // 7. Wave 7b adversarial regressions:
        // 7a. document.save refuses non-.xcf destination so recovered rasters can never overwrite a JPEG with XCF bytes!
        let bad_jpg = dir.join("original.jpg");
        let (bad_save, _, _) = host
            .request("document.save", Some(&doc), Some(inc), None, json!({ "destPath": bad_jpg.to_string_lossy() }))
            .expect("save non-xcf");
        assert_eq!(bad_save["ok"], false, "document.save must refuse .jpg path: {bad_save}");
        assert_eq!(bad_save["error"]["code"], "INVALID_ARGUMENT");

        // 7b. Single-step dispatch_native_step opacity.commit works with layerIds ONLY (no layerId)
        let res_op_only_ids = dispatch_native_step(
            &mut host,
            &doc,
            inc,
            created["session"].as_str(),
            None,
            "opacity.commit",
            &json!({ "layerIds": [l1, l2], "opacity": 0.5 }),
        )
        .expect("opacity.commit layerIds-only");
        assert_eq!(res_op_only_ids["ok"], true, "{res_op_only_ids}");
        assert!((find_layer(&res_op_only_ids["data"]["snapshot"], &l1)["opacity"].as_f64().unwrap() - 0.5).abs() < 0.02);
        assert!((find_layer(&res_op_only_ids["data"]["snapshot"], &l2)["opacity"].as_f64().unwrap() - 0.5).abs() < 0.02);

        // 7c. Zero-drag multi-layer opacity click-release does NOT overwrite mismatched sibling layer
        let _ = dispatch_native_step(&mut host, &doc, inc, created["session"].as_str(), None,
            "opacity.commit", &json!({ "layerId": l2, "opacity": 1.0 })).unwrap();
        let (zb, _, _) = host.request("opacity.begin", Some(&doc), Some(inc), None, json!({ "layerId": l1, "layerIds": [l1, l2] })).unwrap();
        let zgid = zb["data"]["gestureId"].as_str().unwrap().to_string();
        let (zc, _, _) = host.request("opacity.commit", Some(&doc), Some(inc), None, json!({ "gestureId": zgid })).unwrap();
        assert_eq!(zc["ok"], true);
        assert_eq!(zc["data"]["committed"], false);
        assert!((find_layer(&zc["data"]["snapshot"], &l2)["opacity"].as_f64().unwrap() - 1.0).abs() < 0.02);

        // 7d. Multi-layer setMode preview + baselineMode commit undoes BOTH layers cleanly
        let (mp, _, _) = host
            .request("layer.setMode", Some(&doc), Some(inc), None, json!({ "layerIds": [l1, l2], "mode": "multiply", "preview": true }))
            .unwrap();
        assert_eq!(mp["ok"], true);
        let (mc, _, _) = host
            .request("layer.setMode", Some(&doc), Some(inc), None, json!({ "layerIds": [l1, l2], "mode": "multiply", "baselineMode": "normal" }))
            .unwrap();
        assert_eq!(mc["ok"], true);
        let (mu, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).unwrap();
        assert_eq!(find_layer(&mu["data"]["snapshot"], &l1)["mode"], "normal");
        assert_eq!(find_layer(&mu["data"]["snapshot"], &l2)["mode"], "normal");

        // 8. Vision conflict "open-as-document" preserves candidate AND clears internal staging importedPath
        let conflicts_dir = dir.join("conflicts");
        std::fs::create_dir_all(&conflicts_dir).unwrap();
        let cand = conflicts_dir.join("cand-wave7.png");
        mask_img.save(&cand).unwrap();
        let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
        let origin = host.session_id().unwrap().to_owned();
        let worker_mutex = Mutex::new(host);
        let opened = resolve_vision_conflict_core(
            |_| unreachable!(),
            &worker_mutex,
            &conflicts_dir,
            "open-as-document",
            &doc,
            inc,
            &origin,
            &l2,
            "auto-enhance",
            &cand,
            false,
        )
        .expect("open-as-document conflict resolution");
        assert_eq!(opened["ok"], true);
        assert_eq!(opened["envelope"]["ok"], true);
        assert_eq!(opened["envelope"]["data"]["snapshot"]["dirty"], true);
        assert_eq!(opened["envelope"]["data"]["snapshot"]["imported"], false);
        assert_eq!(opened["envelope"]["data"]["snapshot"]["importedPath"], "");
        assert!(!cand.exists(), "conflict staging file should be removed after opening as document");
        let new_doc = opened["envelope"]["data"]["document"].as_str().unwrap().to_string();
        let new_inc = opened["envelope"]["data"]["incarnation"].as_u64().unwrap();
        let mut worker = worker_mutex.lock().unwrap();
        let checkpoint = dir.join("conflict-copy.xcf");
        let copy = worker.request("document.saveCopy", Some(&new_doc), Some(new_inc), None,
            json!({"destPath": checkpoint})).unwrap().0;
        assert_eq!(copy["ok"], true, "{copy}");
        assert_eq!(copy["data"]["snapshot"]["dirty"], true);
        assert!(checkpoint.is_file());
        let saved = worker.request("document.save", Some(&new_doc), Some(new_inc), None,
            json!({"destPath": dir.join("vision.xcf")})).unwrap().0;
        assert_eq!(saved["data"]["snapshot"]["dirty"], false, "{saved}");
        let _ = worker.request("document.close", Some(&new_doc), Some(new_inc), None, json!({}));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fable_round7_psd_malformed_exif_xmp_preflight_warns_without_staging() {
        let dir = std::env::temp_dir().join(unique_work_stem("psd-bad-meta-preflight"));
        std::fs::create_dir_all(&dir).unwrap();
        let psd_path = dir.join("bad_meta.psd");
        // Build a minimal valid 2x2 RGB 8-bit PSD with hostile garbage in resources 1058 (EXIF) & 1060 (XMP).
        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BPS");
        psd.extend_from_slice(&1u16.to_be_bytes()); // version 1
        psd.extend_from_slice(&[0u8; 6]);           // reserved
        psd.extend_from_slice(&3u16.to_be_bytes()); // 3 channels (RGB)
        psd.extend_from_slice(&2u32.to_be_bytes()); // height = 2
        psd.extend_from_slice(&2u32.to_be_bytes()); // width = 2
        psd.extend_from_slice(&8u16.to_be_bytes()); // 8-bit
        psd.extend_from_slice(&3u16.to_be_bytes()); // RGB mode
        psd.extend_from_slice(&0u32.to_be_bytes()); // color mode data = 0
        let mut res = Vec::new();
        for (res_id, payload) in [(1058u16, b"NOT_A_TIFF_EXIF_PACKET!!" as &[u8]), (1060u16, b"\x00\xffbad xmp\x00")] {
            res.extend_from_slice(b"8BIM");
            res.extend_from_slice(&res_id.to_be_bytes());
            res.extend_from_slice(&[0u8, 0u8]); // empty pascal string (padded to even)
            res.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            res.extend_from_slice(payload);
            if payload.len() % 2 == 1 {
                res.push(0);
            }
        }
        psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
        psd.extend_from_slice(&res);
        psd.extend_from_slice(&0u32.to_be_bytes()); // layer & mask section = 0
        psd.extend_from_slice(&0u16.to_be_bytes()); // raw image data compression = 0
        psd.extend_from_slice(&[200u8; 12]);        // 3 planes * 2x2 pixels
        std::fs::write(&psd_path, &psd).unwrap();

        let imported = formats::prepare_external_import(&psd_path, &dir).expect("PSD should import cleanly");
        assert!(imported.exif_path.is_none(), "malformed EXIF should not be staged");
        assert!(imported.xmp_path.is_none(), "malformed XMP should not be staged");
        assert!(imported.warnings.iter().any(|w| w.contains("EXIF")), "{:?}", imported.warnings);
        assert!(imported.warnings.iter().any(|w| w.contains("XMP")), "{:?}", imported.warnings);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_worker_fable_round7_exif_crash_idle_cancel_dup_undo_and_mask_targets() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let dir = std::env::temp_dir().join(unique_work_stem("r7-real-worker"));
        std::fs::create_dir_all(&dir).unwrap();

        // 1. Malformed EXIF & XMP packets in document.finalizeImport must return clean ok=false
        //    and NEVER crash/SIGABRT the worker (even with valid TIFF header + corrupt IFD!).
        let (created, _, _) = host
            .request("document.create", None, None, None, json!({ "width": 32, "height": 32, "background": "white" }))
            .expect("create doc");
        assert_eq!(created["ok"], true, "{created}");
        let doc = created["data"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let bad_cases: [(&str, &str, &[u8]); 4] = [
            ("exifPath", "garbage.exif", b"NOT_EXIF_AT_ALL_0123456789"),
            ("exifPath", "corrupt_ifd.exif", b"II*\x00\x08\x00\x00\x00\xff\xff\xde\xad\xbe\xef"),
            ("xmpPath", "garbage.xmp", b"\x00\x01not valid xml"),
            ("xmpPath", "broken_xml.xmp", b"<?xpacket begin=''?><x:xmpmeta><rdf:RDF><broken"),
        ];
        for (arg_key, fname, payload) in bad_cases {
            let fpath = dir.join(fname);
            std::fs::write(&fpath, payload).unwrap();
            let (resp, _, _) = host
                .request("document.finalizeImport", Some(&doc), Some(inc), None, json!({ arg_key: fpath }))
                .unwrap_or_else(|e| panic!("worker crashed on {fname}: {e:?}"));
            assert_eq!(resp["ok"], false, "{fname} must fail cleanly: {resp}");
            assert_eq!(resp["error"]["target"], arg_key, "{fname}: {resp}");
        }
        // Worker MUST still be alive and healthy after all 4 hostile metadata packets!
        let (alive, _, _) = host.request("document.snapshot", Some(&doc), Some(inc), None, json!({})).expect("worker survived");
        assert_eq!(alive["ok"], true);

        // 2. Cancel on an idle worker must return false and NEVER kill the worker.
        assert!(!worker::cancel_active_request(&host.uncertain_docs), "cancel_active_request must be false when idle");
        let (still_alive, _, _) = host.request("document.snapshot", Some(&doc), Some(inc), None, json!({})).expect("idle cancel kept worker alive");
        assert_eq!(still_alive["ok"], true);

        // 3. Duplicating a styled layer (including with dx/dy) must create exactly 1 undo step!
        let (styled_layer, _, _) = host
            .request("layer.create", Some(&doc), Some(inc), None, json!({ "name": "Styled", "fill": "white" }))
            .expect("create styled layer");
        let styled_id = styled_layer["data"]["layerId"].as_str().unwrap().to_string();
        let (fx, _, _) = host
            .request(
                "layer.applyStyle",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": styled_id, "styles": { "dropShadow": { "enabled": true, "blur": 4 } } }),
            )
            .expect("apply style");
        assert_eq!(fx["ok"], true, "{fx}");
        let undo_before = fx["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap();
        let layers_before = fx["data"]["snapshot"]["layers"].as_array().unwrap().len();
        let (dup, _, _) = host
            .request(
                "layer.duplicate",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": styled_id, "dx": 5, "dy": 5 }),
            )
            .expect("duplicate styled layer");
        assert_eq!(dup["ok"], true, "{dup}");
        assert_eq!(
            dup["data"]["snapshot"]["history"]["undoDepth"].as_u64().unwrap(),
            undo_before + 1,
            "duplicating a styled layer must push exactly 1 undo step"
        );
        let (undone, _, _) = host.request("history.undo", Some(&doc), Some(inc), None, json!({})).expect("undo dup");
        assert_eq!(
            undone["data"]["snapshot"]["layers"].as_array().unwrap().len(),
            layers_before,
            "single undo must remove duplicated styled layer cleanly"
        );

        // 4. LUT and Studio commits target ONLY the mask when component == "mask", leaving layer RGB untouched!
        let (ml, _, _) = host
            .request("layer.create", Some(&doc), Some(inc), None, json!({ "name": "Masked", "fill": "transparent" }))
            .expect("create masked layer");
        let mid = ml["data"]["layerId"].as_str().unwrap().to_string();
        let (filled, _, _) = host
            .request("layer.fill", Some(&doc), Some(inc), None, json!({ "layerId": mid, "colorHex": "#ff0000" }))
            .expect("fill red");
        assert_eq!(filled["ok"], true);
        let (masked, _, _) = host
            .request("mask.add", Some(&doc), Some(inc), None, json!({ "layerId": mid, "mode": "white" }))
            .expect("add white mask");
        assert_eq!(masked["ok"], true);
        // Set mask to mid-gray (128) via replacePixels component:"mask"
        let gray_rgba = [128u8, 128, 128, 255].repeat(32 * 32);
        let gray_path = dir.join("mask_gray.rgba");
        std::fs::write(&gray_path, &gray_rgba).unwrap();
        let (set_mask, _, _) = host
            .request(
                "layer.replacePixels",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": mid, "component": "mask", "path": gray_path, "raw": true, "bitDepth": 8, "width": 32, "height": 32 }),
            )
            .expect("seed gray mask");
        assert_eq!(set_mask["ok"], true, "{set_mask}");

        let read_raw = |h: &mut WorkerHost, is_mask: bool, tag: &str| -> Vec<u8> {
            let out_p = dir.join(format!("{tag}.rgba"));
            let (exp, _, _) = h
                .request(
                    "layer.exportPng",
                    Some(&doc),
                    Some(inc),
                    None,
                    json!({ "layerId": mid, "path": out_p, "mask": is_mask, "asRgba": true, "raw": true, "bitDepth": 8 }),
                )
                .expect("export raw");
            assert_eq!(exp["ok"], true, "{exp}");
            std::fs::read(&out_p).unwrap()
        };
        let layer_before = read_raw(&mut host, false, "layer_before");
        let mask_before = read_raw(&mut host, true, "mask_before");
        assert_eq!(&layer_before[..4], &[255, 0, 0, 255]);
        assert!((mask_before[0] as i32 - 128).abs() <= 1, "mask={:?}", &mask_before[..4]);

        // 4a. Apply 3D LUT in-place with component:"mask" -> layer stays red, mask changes!
        let (lut_res, _, _) = host
            .request(
                "layer.applyLut",
                Some(&doc),
                Some(inc),
                None,
                json!({ "layerId": mid, "component": "mask", "preset": "noir-bw", "strength": 1.0, "asNewLayer": false }),
            )
            .expect("mask lut");
        assert_eq!(lut_res["ok"], true, "{lut_res}");
        let layer_after_lut = read_raw(&mut host, false, "layer_after_lut");
        let mask_after_lut = read_raw(&mut host, true, "mask_after_lut");
        assert_eq!(layer_after_lut, layer_before, "mask LUT must NOT modify layer RGB pixels");
        assert_ne!(mask_after_lut[0], mask_before[0], "mask LUT must modify mask pixels");

        // 4b. Studio export/commit pipeline with component:"mask" -> layer stays red, mask becomes 64!
        let session = host.session_id().unwrap().to_owned();
        let worker_mutex = Mutex::new(host);
        let frame = export_studio_frame_component(&worker_mutex, &dir, &session, &doc, inc, &mid, true)
            .expect("export mask studio frame");
        let hdr_end = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let meta: Value = serde_json::from_slice(&frame[4..hdr_end]).unwrap();
        assert_eq!(meta["component"], "mask");
        let new_mask = [64u8, 64, 64, 255].repeat(32 * 32);
        let commit_hdr = json!({
            "expectedSession": meta["session"],
            "baseRevision": meta["revision"],
            "document": doc,
            "incarnation": inc,
            "layerId": mid,
            "component": "mask",
            "width": 32,
            "height": 32,
            "bitDepth": 8
        });
        let packed = worker::pack_binary_frame(&commit_hdr, &new_mask).unwrap();
        let (args, px) = unpack_studio_frame(&packed).unwrap();
        let committed = commit_studio_pixels(&worker_mutex, &dir, args, px, |_| unreachable!()).unwrap();
        assert_eq!(committed["ok"], true, "{committed}");
        let mut host = worker_mutex.into_inner().unwrap();
        let layer_after_studio = read_raw(&mut host, false, "layer_after_studio");
        let mask_after_studio = read_raw(&mut host, true, "mask_after_studio");
        assert_eq!(layer_after_studio, layer_before, "mask studio commit must NOT modify layer RGB pixels");
        assert!((mask_after_studio[0] as i32 - 64).abs() <= 1, "mask should be ~64, got {:?}", &mask_after_studio[..4]);

        let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn write_xmp_psd(dir: &Path, payload: &[u8]) -> PathBuf {
        let psd_path = dir.join("xmp.psd");
        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BPS");
        psd.extend_from_slice(&1u16.to_be_bytes());
        psd.extend_from_slice(&[0u8; 6]);
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&8u16.to_be_bytes());
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&0u32.to_be_bytes());
        let mut res = Vec::new();
        res.extend_from_slice(b"8BIM");
        res.extend_from_slice(&1060u16.to_be_bytes());
        res.extend_from_slice(&[0u8, 0u8]);
        res.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        res.extend_from_slice(payload);
        if payload.len() % 2 == 1 { res.push(0); }
        psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
        psd.extend_from_slice(&res);
        psd.extend_from_slice(&0u32.to_be_bytes());
        psd.extend_from_slice(&0u16.to_be_bytes());
        psd.extend_from_slice(&[200u8; 12]);
        std::fs::write(&psd_path, &psd).unwrap();
        psd_path
    }

    #[test]
    fn round9_utf8_xmp_interior_nul_stages_and_reaches_worker() {
        let dir = std::env::temp_dir().join(unique_work_stem("r9-utf8-xmp"));
        std::fs::create_dir_all(&dir).unwrap();
        let packet = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round9WorkerUTF8</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta> \0 \0 <?xpacket end='w'?>";
        let psd = write_xmp_psd(&dir, packet.as_bytes());
        let imported = formats::prepare_external_import(&psd, &dir).unwrap();
        let staged = imported.xmp_path.expect("UTF-8 XMP with interior NULs must be staged");
        assert_eq!(std::fs::read(&staged).unwrap(), packet.replace('\0', "").as_bytes());
        let Some(mut host) = require_worker_for_integration_test() else { return };
        let (created, _, _) = host.request("document.create", None, None, None,
            json!({"width": 2, "height": 2, "background": "transparent"})).unwrap();
        let doc = created["data"]["document"].as_str().unwrap();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let (fin, _, _) = host.request("document.finalizeImport", Some(doc), Some(inc), None,
            json!({"xmpPath": staged, "sourcePath": psd})).unwrap();
        assert_eq!(fin["ok"], true, "{fin}");
        let jpg = dir.join("utf8.jpg");
        let (exp, _, _) = host.request("document.exportImage", Some(doc), Some(inc), None,
            json!({"destPath": jpg, "format": "jpeg", "quality": 90})).unwrap();
        assert_eq!(exp["ok"], true, "{exp}");
        let creator = b"Round9WorkerUTF8";
        assert!(std::fs::read(jpg).unwrap().windows(creator.len()).any(|w| w == creator));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn fable_round8_utf16_xmp_and_studio_component_validation() {
        // 1. Strict component validation in host studio commands
        assert_eq!(parse_studio_component(None).unwrap(), false);
        assert_eq!(parse_studio_component(Some("layer")).unwrap(), false);
        assert_eq!(parse_studio_component(Some("mask")).unwrap(), true);
        for bad in ["Mask", "MASK", "channel", "pixels", ""] {
            assert!(parse_studio_component(Some(bad)).is_err(), "must reject invalid component '{bad}'");
        }

        // 2. UTF-16LE and UTF-16BE XMP resources in PSD (with and without BOM) must be staged
        //    as clean UTF-8 so libgexiv2 imports them cleanly instead of dropping them as malformed.
        let xmp_str = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round8UTF16Author</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta><?xpacket end='w'?>";
        let mut utf16le_bom = vec![0xFFu8, 0xFE];
        for u in xmp_str.encode_utf16() { utf16le_bom.extend_from_slice(&u.to_le_bytes()); }
        let mut utf16be_bom = vec![0xFEu8, 0xFF];
        for u in xmp_str.encode_utf16() { utf16be_bom.extend_from_slice(&u.to_be_bytes()); }
        let mut utf16le_nobom = Vec::new();
        for u in xmp_str.encode_utf16() { utf16le_nobom.extend_from_slice(&u.to_le_bytes()); }
        let mut utf16be_nobom = Vec::new();
        for u in xmp_str.encode_utf16() { utf16be_nobom.extend_from_slice(&u.to_be_bytes()); }

        for (label, payload) in [
            ("utf16le-bom", utf16le_bom),
            ("utf16be-bom", utf16be_bom),
            ("utf16le-nobom", utf16le_nobom),
            ("utf16be-nobom", utf16be_nobom),
        ] {
            let dir = std::env::temp_dir().join(unique_work_stem(&format!("psd-xmp-{label}")));
            std::fs::create_dir_all(&dir).unwrap();
            let psd_path = write_xmp_psd(&dir, &payload);
            let imported = formats::prepare_external_import(&psd_path, &dir).expect("PSD import");
            let xmp_file = imported.xmp_path.as_ref().unwrap_or_else(|| {
                panic!("{label} UTF-16 XMP should be staged, warnings={:?}", imported.warnings)
            });
            let staged_utf8 = std::fs::read_to_string(xmp_file).expect("staged XMP must be valid UTF-8");
            assert!(staged_utf8.contains("Round8UTF16Author"), "{label} staged XMP lost content");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    fn cancellation_handles(worker: Arc<Mutex<WorkerHost>>) -> AsyncHandles {
        let uncertain_docs = worker.lock().unwrap().uncertain_docs.clone();
        AsyncHandles { worker, uncertain_docs, agent: Arc::new(agent_server::AgentServerManager::new()) }
    }

    #[test]
    fn round10_cancelled_look_never_dispatches_or_returns_provider_data() {
        let docs = UncertainDocs::default();
        let op = worker::Operation::begin(&docs, "llm_reverse_engineer_look").unwrap();
        let capture = worker::Operation::begin(&docs, "document.exportImage").unwrap();
        drop(capture);
        // The worker is unlocked during reference decode. Missing credentials
        // would give a distinct error if the provider path were reached.
        docs.lock().unwrap().operations.cancel_all();
        let err = llm::call_vision_llm(Some(&op), &llm::LlmConfig::default(),
            llm::REFERENCE_LOOK_SYSTEM_PROMPT, "look", &["current", "reference"]).unwrap_err();
        assert!(err.contains("CANCELLED"), "{err}");
        assert!(op.check_active().is_err());
    }

    #[test]
    fn round10_mcp_binding_identity_and_cancelled_launch() {
        let docs = UncertainDocs::default();
        let op = worker::Operation::begin(&docs, "mcp_run_tool").unwrap();
        let active = || docs.lock().unwrap().operations.active().unwrap();
        let id = active().operation_id;
        for name in ["document.snapshot", "layer.exportPng", "document.recipe"] {
            let exchange = worker::Operation::begin(&docs, name).unwrap();
            assert_eq!(active().operation_id, id);
            drop(exchange);
            assert_eq!(active().operation_id, id);
            assert_eq!(active().command, "mcp_run_tool");
        }
        docs.lock().unwrap().operations.cancel_all();
        assert!(op.admit::<()>(|| panic!("cancelled bindings must never launch")).unwrap_err().contains("CANCELLED"));
        assert!(worker::Operation::begin(&docs, "layer.exportPng").is_err());
    }

    #[test]
    fn round11_sweep_only_abandoned_export_stages() {
        use std::fs;
        let dir = std::env::temp_dir().join(unique_work_stem("sweep-export"));
        fs::create_dir(&dir).unwrap();
        let live = ExportStage::new(&dir, "png").unwrap();
        fs::write(&live.path, b"active").unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
        let age = |path: &Path| fs::File::open(path).unwrap().set_modified(old).unwrap();
        let stage = |name: &str, file: &str| {
            let path = dir.join(name);
            fs::create_dir(&path).unwrap();
            fs::write(path.join(file), b"test").unwrap();
            fs::File::create_new(path.join(ExportStage::MARKER)).unwrap();
            path
        };
        assert!(live.path.with_file_name(ExportStage::MARKER).is_file());
        let stale = stage(".export-0123456789abcdef0123456789abcdef", "output.png");
        let fresh = stage(".export-1123456789abcdef0123456789abcdef", "output.jpg");
        let other = stage(".export-2123456789abcdef0123456789abcdef", "family.png");
        let unrelated = stage(".export-photos", "output.png");
        for path in [&stale, &other, &unrelated, live.path.parent().unwrap()] { age(path); }
        drop(ExportStage::new(&dir, "png").unwrap());
        assert!(!stale.exists());
        assert!(fresh.join("output.jpg").exists() && other.join("family.png").exists());
        assert!(unrelated.join("output.png").exists() && live.path.exists());
        drop(live);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_export_sweep_preserves_unmarked_and_unexpected_files() {
        use std::fs;
        let parent = std::env::temp_dir().join(unique_work_stem("preserve-output"));
        fs::create_dir(&parent).unwrap();
        for (index, marked, text) in [(1, false, false), (2, false, true), (3, true, true)] {
            let dir = parent.join(format!(".export-{index:032x}"));
            fs::create_dir(&dir).unwrap();
            if marked { fs::File::create_new(dir.join(ExportStage::MARKER)).unwrap(); }
            if text { fs::write(dir.join("output.txt"), b"user notes").unwrap(); }
            fs::write(dir.join("output.png"), b"image").unwrap();
            let old = std::time::SystemTime::now() - std::time::Duration::from_secs(7200);
            fs::File::open(&dir).unwrap().set_modified(old).unwrap();
            ExportStage::sweep(&parent);
            assert_eq!(fs::read(dir.join("output.png")).unwrap(), b"image");
            if text { assert_eq!(fs::read(dir.join("output.txt")).unwrap(), b"user notes"); }
            assert_eq!(dir.join(ExportStage::MARKER).exists(), marked);
        }
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn round12_cancelled_shortcuts_release_only_their_own_worker_interactions() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let layer = &snap["layers"][0]["id"];
        for command in ["opacity.begin", "opacity.update", "filter.previewBegin"] {
            worker.lock().unwrap().cancel_after_reply = Some(command);
            let step = if command == "filter.previewBegin" {
                json!({"command":"filter.commitLive","arguments":{"layerId":layer,
                    "operation":"gegl:exposure","properties":{"exposure":0.5}}})
            } else {
                json!({"command":"opacity.commit","arguments":{"layerId":layer,"opacity":0.4}})
            };
            let err = rejected_atomic_batch(&worker, &snap, &[step]);
            assert!(err.contains("CANCELLED") && err.contains("undid 0"), "{err}");
            let edited = protected_test_request(&worker, &snap, "layer.rename",
                json!({"layerId":layer,"name":command}));
            assert_eq!(edited["snapshot"]["session"], snap["session"]);
            assert_eq!(edited["snapshot"]["layers"][0]["opacity"], snap["layers"][0]["opacity"]);
            assert_eq!(edited["snapshot"]["layers"][0]["filters"], snap["layers"][0]["filters"]);
        }
    }

    #[test]
    fn round12_cancelled_ocr_rolls_back_pixels_to_verified_undo_boundary() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let mut temps = TempFileGuard::default();
        let path = temps.path(&std::env::temp_dir(), "ocr-inpaint", "raw");
        std::fs::write(&path, vec![255; 64 * 64 * 4]).unwrap();
        let handles = cancellation_handles(worker.clone());
        let op = worker::Operation::begin(&handles.uncertain_docs, "ocr").unwrap();
        let (batch, _) = ProtectedBatch::begin_bound(&worker, snap["session"].as_str(),
            snap["document"].as_str().unwrap(), snap["incarnation"].as_u64().unwrap(), None).unwrap();
        let err = batch.transaction(|batch| {
            batch.commit("layer.replacePixels", json!({"layerId":snap["layers"][0]["id"],
                "path":path,"raw":true,"width":64,"height":64}))?;
            assert_eq!(restart_worker(handles.clone(), false, None, true, None).unwrap_err(), "OPERATION_CANCELLED");
            batch.commit("text.create", json!({"text":"cancelled"}))
        }).unwrap_err();
        assert!(err.contains("CANCELLED") && err.contains("rolled back 1 undo"), "{err}");
        assert!(handles.uncertain_docs.lock().unwrap().pending.is_empty());
        assert!(op.check_active().is_err());
        assert_eq!(worker.lock().unwrap().request_session("session.ping", json!({})).unwrap_err().code, "CANCELLED");
        drop(op);
        let after = protected_test_request(&worker, &snap, "document.snapshot", json!({}));
        assert_eq!(snapshot_undo_top_id(&after["snapshot"]).unwrap(), snapshot_undo_top_id(&snap).unwrap());
        let sample = protected_test_request(&worker, &snap, "color.sample",
            json!({"x":32,"y":32,"scope":"merged","radius":1}));
        assert_eq!(sample["srgbHex"], "#2060c0");
    }

    #[test]
    fn round12_cancelled_vision_mask_rolls_back_the_duplicate() {
        let (worker, snap) = wave2_document(json!({"width":8,"height":8}));
        worker.lock().unwrap().cancel_after_reply = Some("layer.duplicate");
        let dir = std::env::temp_dir().join(unique_work_stem("cancel-matte"));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("matte.png");
        image::RgbaImage::new(8, 8).save(&path).unwrap();
        let restored = std::cell::Cell::new(false);
        let error = resolve_vision_conflict_core(|event| {
            let AgentDocumentEvent::Updated { snapshot, .. } = event else { panic!("rollback failed") };
            assert_eq!(snapshot["layers"], snap["layers"]);
            restored.set(true);
        }, &worker, &dir, "place-as-layer", snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), snap["session"].as_str().unwrap(),
            snap["layers"][0]["id"].as_str().unwrap(), "lift-subject", &path, false).unwrap_err();
        assert!(error.contains("CANCELLED") && restored.get() && path.exists(), "{error}");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_cancelled_folder_inference_closes_only_the_temporary_document() {
        let Some((worker, original)) = protected_test_document() else { return };
        let handles = cancellation_handles(worker.clone());
        let mut temps = TempFileGuard::default();
        let file = temps.path(&std::env::temp_dir(), "folder-source", "png");
        let capture = temps.path(&std::env::temp_dir(), "super-res", "png");
        formats::write_rgba_png(&file, 8, 8, &[255; 256]).unwrap();
        let op = worker::Operation::begin(&handles.uncertain_docs, "ai_batch_folder_run").unwrap();
        let opened = worker.lock().unwrap().request_session("document.importImage", json!({"path":file})).unwrap().0;
        let snap = opened.pointer("/data/snapshot").unwrap_or(&opened["data"]["state"]);
        let temp = FolderBatchDocument { session: opened["session"].as_str().unwrap(),
            document: snap["document"].as_str().unwrap(), incarnation: snap["incarnation"].as_u64().unwrap() };
        let export = LayerExport::capture(&worker, temp.session, temp.document, temp.incarnation, None,
            snap["layers"][0]["id"].as_str().unwrap(), &capture, false).unwrap();
        assert_eq!(restart_worker(handles, false, None, true, None).unwrap_err(), "OPERATION_CANCELLED");
        assert!(export.request("layer.replacePixels", json!({"path":capture})).unwrap_err().contains("CANCELLED"));
        drop(export);
        temp.request(&worker, "document.close", json!({})).unwrap();
        assert!(temp.request(&worker, "document.exportImage", json!({})).unwrap_err().contains("CANCELLED"));
        drop(op);
        let docs = list_worker_documents(&worker).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0]["document"], original["document"]);
        assert_eq!(worker.lock().unwrap().session_id(), original["session"].as_str());
    }

    #[test]
    fn round11_cancel_targets_only_host_operation_while_another_waits() {
        let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
        let host = handles.worker.lock().unwrap();
        let op = worker::Operation::begin(&handles.uncertain_docs, "vision").unwrap();
        let id = handles.uncertain_docs.lock().unwrap().operations.active().unwrap().operation_id;
        let queued = handles.clone();
        let (ready, wait) = std::sync::mpsc::channel();
        let second = std::thread::spawn(move || {
            let next = worker::Operation::begin(&queued.uncertain_docs, "queued").unwrap();
            ready.send(()).unwrap();
            let _host = queued.worker.lock().unwrap();
            next.finish(42)
        });
        wait.recv().unwrap();
        let result = restart_worker_with_kill(handles.clone(), false, None, true, Some(id),
            |_| panic!("no exchange to kill"));
        assert_eq!(result.unwrap_err(), "OPERATION_CANCELLED");
        assert!(op.check_active().unwrap_err().contains("CANCELLED"));
        assert_eq!(handles.uncertain_docs.lock().unwrap().operations.active().unwrap().command, "queued");
        drop(host);
        assert_eq!(second.join().unwrap().unwrap(), 42);
    }

    #[test]
    fn round10_numbered_publication_never_replaces_intervening_files() {
        let dir = std::env::temp_dir().join(unique_work_stem("publish"));
        std::fs::create_dir_all(&dir).unwrap();
        let docs = UncertainDocs::default();
        let op = worker::Operation::begin(&docs, "export").unwrap();
        let input = dir.join("photo.jpg");
        let planned = plan_batch_outputs(std::slice::from_ref(&input), &dir, "png").unwrap();
        let staged = ExportStage::new(&dir, "png").unwrap();
        std::fs::write(&staged.path, b"encoded").unwrap();
        std::fs::write(&planned[0], b"intervening").unwrap();
        let path = publish_numbered(&op, &staged, batch_output_candidates(&input, &dir, "png")).unwrap();
        assert_eq!(path, dir.join("photo-edited.png"));
        assert_eq!(std::fs::read(&planned[0]).unwrap(), b"intervening");
        assert_eq!(std::fs::read(path).unwrap(), b"encoded");
        let staged = ExportStage::new(&dir, "png").unwrap();
        std::fs::write(&staged.path, b"encoded").unwrap();
        let used = std::collections::HashSet::new();
        let board = dir.join("Hero.png");
        std::fs::write(&board, b"concurrent").unwrap();
        let path = publish_numbered(&op, &staged, artboard_candidates(&dir,"Hero","png",&used)).unwrap();
        assert_eq!(path, dir.join("Hero_2.png"));
        assert_eq!(std::fs::read(&board).unwrap(), b"concurrent");
        assert_eq!(std::fs::read(&path).unwrap(), b"encoded");
        docs.lock().unwrap().operations.cancel_all();
        assert!(op.publish_new(&staged, &dir.join("cancelled.png")).unwrap_err().contains("CANCELLED"));
        assert!(!dir.join("cancelled.png").exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn round11_artboard_replacement_is_neither_published_nor_unlinked() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(unique_work_stem("publish-swap"));
        std::fs::create_dir(&dir).unwrap();
        let mut staged = ExportStage::new(&dir, "png").unwrap();
        staged.create_file().unwrap();
        let path = staged.path.clone();
        assert_eq!(path.parent().unwrap().metadata().unwrap().permissions().mode() & 0o777, 0o700);
        let dest = dir.join("board.png");
        let op = worker::Operation::begin(&UncertainDocs::default(), "export").unwrap();
        std::fs::hard_link(&path, dir.join("extra-link")).unwrap();
        assert!(op.publish_new(&staged, &dest).is_err());
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, b"replacement").unwrap();
        assert!(op.publish_new(&staged, &dest).is_err());
        drop(staged);
        assert!(!dest.exists());
        assert_eq!(std::fs::read(path).unwrap(), b"replacement");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round10_status_reader_and_new_command_reject_stale_cancel() {
        let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
        handles.uncertain_docs.lock().unwrap().enter(Some("W".into()));
        let active = || handles.uncertain_docs.lock().unwrap().operations.active().unwrap().operation_id;
        let a = worker::Operation::begin(&handles.uncertain_docs, "first").unwrap();
        let id = active();
        drop(a);
        let mut reader = handles.worker.lock().unwrap();
        assert!(!reader.status().running);
        for expected in [Some(id), None] {
            assert_eq!(restart_worker(handles.clone(), true, Some("W"), true, expected).unwrap_err(), "NO_ACTIVE_REQUEST");
        }
        let b = worker::Operation::begin(&handles.uncertain_docs, "second").unwrap();
        b.start_exchange(Some(std::process::id())).unwrap();
        assert_ne!(id, active());
        let err = restart_worker_with_kill(handles.clone(), true, Some("W"), true, Some(id),
            |_| panic!("must not interrupt B")).unwrap_err();
        assert_eq!(err, "NO_ACTIVE_REQUEST");
        assert!(handles.uncertain_docs.lock().unwrap().restart.is_none());
        assert_ne!(active(), id);
    }

    #[test]
    #[cfg(unix)]
    fn round12_queued_worker_request_shares_one_interrupted_exchange_restart() {
        let Some(mut host) = require_worker_for_integration_test() else { return };
        let before = host.status();
        let session = before.session.clone().unwrap();
        let pid = before.pid.unwrap();
        let handles = cancellation_handles(Arc::new(Mutex::new(host)));
        // Stop just this test child so A remains in actual framed I/O while B queues.
        assert!(cli_command("kill").args(["-STOP", &pid.to_string()]).status().unwrap().success());
        let first = handles.worker.clone();
        let a = std::thread::spawn(move || first.lock().unwrap().request_session("session.ping", json!({})));
        let start = std::time::Instant::now();
        let id = loop {
            let active = handles.uncertain_docs.lock().unwrap().operations.active();
            if let Some(op) = active.filter(|op| op.pid == Some(pid)) { break op.operation_id; }
            assert!(start.elapsed().as_secs() < 5, "A never entered the exchange");
            std::thread::yield_now();
        };
        let (ready, wait) = std::sync::mpsc::channel();
        let queued = handles.clone();
        let old = session.clone();
        let b = std::thread::spawn(move || {
            let _operation = worker::Operation::begin(&queued.uncertain_docs, "queued").unwrap();
            assert!(queued.worker.try_lock().is_err());
            ready.send(()).unwrap();
            let mut host = queued.worker.lock().unwrap();
            let (live, env) = host.request_in_live_session("session.documents", json!({})).unwrap();
            assert_eq!(env["ok"], true);
            let stale = host.request_bound("session.documents", Some(&old), None, None, None, json!({}));
            assert_eq!(stale.unwrap_err().code, "STALE_SESSION");
            live
        });
        wait.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        let after = restart_worker(handles.clone(), true, Some(&session), true, Some(id)).unwrap();
        assert_eq!(a.join().unwrap().unwrap_err().code, "ENGINE_EXITED");
        assert_eq!(Some(b.join().unwrap()), after.session);
        assert_ne!(after.session, before.session);
        assert_eq!(handles.worker.lock().unwrap().status().spawn_count, before.spawn_count + 1);
    }

    #[test]
    fn round11_interrupted_exchange_waits_for_slow_cleanup() {
        let Some(host) = require_worker_for_integration_test() else { return };
        let handles = cancellation_handles(Arc::new(Mutex::new(host)));
        let mut host = handles.worker.lock().unwrap();
        let before = host.status();
        let op = worker::Operation::begin(&handles.uncertain_docs, "slow-cleanup").unwrap();
        op.start_exchange(before.pid).unwrap();
        let id = handles.uncertain_docs.lock().unwrap().operations.active().unwrap().operation_id;
        let (killed, wait) = std::sync::mpsc::channel();
        let cancel = handles.clone();
        let session = before.session.clone();
        let restart = std::thread::spawn(move || restart_worker_with_kill(
            cancel, true, session.as_deref(), true, Some(id), |pid| {
                killed.send(pid).unwrap();
                true
            },
        ));
        assert_eq!(wait.recv().unwrap(), before.pid.unwrap());
        assert!(op.check_active().unwrap_err().contains("CANCELLED"));
        // Simulate cleanup after a successful interrupt beyond the old timeout.
        std::thread::sleep(std::time::Duration::from_millis(3100));
        assert!(!restart.is_finished());
        drop(host);
        let after = restart.join().unwrap().unwrap();
        assert_eq!(after.spawn_count, before.spawn_count + 1);
        assert_ne!(after.session, before.session);
        assert!(op.check_active().unwrap_err().contains("CANCELLED"));
        drop(op);
        let next = worker::Operation::begin(&handles.uncertain_docs, "next").unwrap();
        next.check_active().unwrap();
    }

    #[test]
    fn host_inference_stops_mid_stage_on_operation_cancel() {
        use std::cell::Cell;
        for command in ["local_generative_expand", "local_content_aware_fill", "photo_merge_files"] {
            let docs = UncertainDocs::default();
            let op = worker::Operation::begin(&docs, command).unwrap();
            let visits = Cell::new(0);
            // Reach the diffusion pass, after the mask and ROI scans.
            let stop_at = if command == "local_content_aware_fill" { 150 } else { 10 };
            let check = || {
                visits.set(visits.get() + 1);
                if visits.get() == stop_at { docs.lock().unwrap().operations.cancel_all(); }
                op.check_active()
            };
            let mut pixels = vec![127; 64 * 64 * 4];
            let err = match command {
                "local_generative_expand" => outpaint_border(&check, &pixels, (64,64), (64,64),
                    (96,96), (16,16), (16,16)).unwrap_err(),
                "local_content_aware_fill" => vision::patchmatch_inpaint_rgba(&check, &mut pixels,
                    &vec![true; 64 * 64], 64, 64).unwrap_err(),
                _ => vision::photo_merge_hdr_exposure_rgba(&check, &[pixels.clone(), pixels], 64, 64).unwrap_err(),
            };
            assert!(err.contains("CANCELLED"), "{command}: {err}");
            assert_eq!(visits.get(), stop_at);
        }
    }

    #[cfg(unix)]
    #[test]
    fn cancelled_helper_does_not_wait_for_inherited_pipes() {
        let start = std::time::Instant::now();
        let check = || {
            if start.elapsed().as_millis() >= 80 { return Err("Operation cancelled".into()); }
            Ok(())
        };
        let err = vision::command_output(&check, cli_command("/bin/sh").args(["-c", "sleep 30 & wait"])).unwrap_err();
        assert_eq!(err, "Operation cancelled");
        assert!(start.elapsed() < std::time::Duration::from_secs(1));
    }

    #[cfg(unix)]
    #[test]
    fn cancelled_helper_is_killed_and_reaped_while_pipes_are_open() {
        let docs = UncertainDocs::default();
        let op = worker::Operation::begin(&docs, "vision").unwrap();
        let started = std::time::Instant::now();
        let check = || {
            if started.elapsed().as_millis() >= 80 { docs.lock().unwrap().operations.cancel_all(); }
            op.check_active()
        };
        let error = vision::command_output(&check, cli_command("/bin/sleep").arg("10")).unwrap_err();
        assert!(error.contains("CANCELLED"), "{error}");
        assert!(started.elapsed().as_secs() < 3);
    }

    #[test]
    fn restart_deadline_joins_a_claimed_handshake_or_prevents_a_late_swap() {
        let restart = || Arc::new(WorkerRestart {
            agent: Arc::new(agent_server::AgentServerManager::new()),
            force: true, acknowledged_session: None, result: Default::default(),
        });
        let pending = restart();
        let queued = pending.clone();
        let (claimed, wait) = std::sync::mpsc::channel();
        let join = std::thread::spawn(move || {
            queued.result.get_or_init(|| {
                claimed.send(()).unwrap();
                std::thread::sleep(std::time::Duration::from_millis(50));
                Ok(WorkerHost::new().status())
            }).clone()
        });
        wait.recv().unwrap();
        pending.timeout(true).unwrap();
        join.join().unwrap().unwrap();

        let late = restart();
        let err = late.timeout(true).unwrap_err();
        assert!(err.starts_with("CANCEL_IN_PROGRESS"));
        assert_eq!(late.finish(&mut WorkerHost::new()).unwrap_err(), err);
    }

    #[test]
    fn restart_timeout_releases_its_reservation_for_retry() {
        let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
        let _held = handles.worker.lock().unwrap();
        let op = worker::Operation::begin(&handles.uncertain_docs, "busy").unwrap();
        op.start_exchange(Some(123)).unwrap();
        let start = std::time::Instant::now();
        let err = restart_worker_with_kill(handles.clone(), true, None, true, None, |_| true).unwrap_err();
        assert!(err.starts_with("CANCEL_IN_PROGRESS"), "{err}");
        assert!(start.elapsed().as_secs() < 8);
        assert!(handles.uncertain_docs.lock().unwrap().restart.is_none());
        assert!(op.check_active().is_err());
        assert!(restart_worker(handles.clone(), false, None, false, None).unwrap_err().starts_with("PENDING_UNCERTAINTY"));
    }

    #[test]
    fn round10_failed_kill_returns_without_waiting_for_wedged_mutex() {
        let handles = cancellation_handles(Arc::new(Mutex::new(WorkerHost::new())));
        let _wedged = handles.worker.lock().unwrap();
        let op = worker::Operation::begin(&handles.uncertain_docs, "document.save").unwrap();
        op.start_exchange(Some(std::process::id())).unwrap();
        let start = std::time::Instant::now();
        let err = restart_worker_with_kill(handles.clone(), true, None, true, None, |pid| {
            assert_eq!(pid, std::process::id());
            false
        }).unwrap_err();
        assert!(err.contains("CANCEL_FAILED") && start.elapsed().as_secs() < 2, "{err}");
        let guard = handles.uncertain_docs.lock().unwrap();
        assert!(guard.restart.is_none());
        assert!(guard.operations.active().is_some(), "can retry cancellation");
    }

    #[test]
    fn round10_cancel_unlocked_vision_blocks_replace_and_export_publish() {
        let Some((worker, snap)) = protected_test_document() else { return };
        let handles = cancellation_handles(worker.clone());
        let session = snap["session"].as_str().unwrap().to_owned();
        let layer = snap["layers"][0]["id"].as_str().unwrap();
        let mut temps = TempFileGuard::default();
        let dir = std::env::temp_dir();
        let source = temps.path(&dir, "round10-source", "png");
        let dest = temps.path(&dir, "round10-dest", "psd");
        let staged = temps.path(&dir, "round10-staged", "psd");
        std::fs::write(&dest, b"original").unwrap();
        std::fs::write(&staged, b"replacement").unwrap();
        let export = LayerExport::capture(&worker, &session, snap["document"].as_str().unwrap(),
            snap["incarnation"].as_u64().unwrap(), None, layer, &source, false).unwrap();
        let info = handles.uncertain_docs.lock().unwrap().operations.active().unwrap();
        assert!(info.pid.is_none() && worker.try_lock().is_ok());
        let outcome = std::thread::spawn(move || restart_worker(handles, true, Some(&session), true,
            Some(info.operation_id))).join().unwrap().unwrap_err();
        assert_eq!(outcome, "OPERATION_CANCELLED");
        assert_eq!(worker.lock().unwrap().status().session.as_deref(), snap["session"].as_str());
        let seq = worker.lock().unwrap().exchange_seq();
        let err = export.request("layer.replacePixels", json!({"layerId":layer,"path":source})).unwrap_err();
        assert!(err.contains("CANCELLED"), "{err}");
        assert_eq!(worker.lock().unwrap().exchange_seq(), seq);
        assert!(export.operation.publish(&staged, &dest).unwrap_err().contains("CANCELLED"));
        assert_eq!(std::fs::read(dest).unwrap(), b"original");
    }

    #[test]
    fn round9_cancel_between_exchanges_stops_command_without_restart() {
        let Some(host) = require_worker_for_integration_test() else { return };
        let handles = AsyncHandles {
            uncertain_docs: host.uncertain_docs.clone(),
            worker: Arc::new(Mutex::new(host)),
            agent: Arc::new(agent_server::AgentServerManager::new()),
        };
        let mut host = handles.worker.lock().unwrap();
        let _operation = worker::Operation::begin(&handles.uncertain_docs, "compound").unwrap();
        let (session, _) = host.request_in_live_session("session.ping", json!({})).unwrap();
        let before = host.status();
        let seq = host.exchange_seq();
        let cancel_handles = handles.clone();
        let cancel = std::thread::spawn(move || restart_worker(cancel_handles, true, Some(&session), true, None));
        assert_eq!(cancel.join().unwrap().unwrap_err(), "OPERATION_CANCELLED");
        assert_eq!(host.request_session("session.ping", json!({})).unwrap_err().code, "CANCELLED");
        assert_eq!(host.exchange_seq(), seq);
        assert_eq!(host.status().spawn_count, before.spawn_count);
        drop(host);
        let after = handles.worker.lock().unwrap().status();
        assert_eq!(after.spawn_count, before.spawn_count);
        assert_eq!(after.session, before.session);
        assert_eq!(after.pid, before.pid);
        assert_eq!(restart_worker(handles.clone(), true, after.session.as_deref(), true, None).unwrap_err(), "NO_ACTIVE_REQUEST");
        assert_eq!(handles.worker.lock().unwrap().status().pid, after.pid);
    }

    #[test]
    fn real_worker_fable_round8_lut_as_new_layer_and_mask_dimension_guard() {
        let Some(mut host) = require_worker_for_integration_test() else {
            return;
        };
        let dir = std::env::temp_dir().join(unique_work_stem("r8-real-worker"));
        std::fs::create_dir_all(&dir).unwrap();

        let (created, _, _) = host
            .request("document.create", None, None, None, json!({ "width": 32, "height": 32, "background": "transparent" }))
            .expect("create doc");
        let doc = created["data"]["document"].as_str().unwrap().to_string();
        let inc = created["data"]["incarnation"].as_u64().unwrap();
        let lid = created["data"]["snapshot"]["layers"][0]["id"].as_str().unwrap().to_string();

        // Fill photo layer bright red (#ff2010) and attach a dark gray mask
        assert_eq!(host.request("layer.fill", Some(&doc), Some(inc), None, json!({ "layerId": lid, "colorHex": "#ff2010" })).unwrap().0["ok"], true);
        assert_eq!(host.request("mask.add", Some(&doc), Some(inc), None, json!({ "layerId": lid, "mode": "white" })).unwrap().0["ok"], true);
        let dark_mask = [40u8, 40, 40, 255].repeat(32 * 32);
        let mask_file = dir.join("dark_mask.rgba");
        std::fs::write(&mask_file, &dark_mask).unwrap();
        assert_eq!(
            host.request(
                "layer.replacePixels", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "path": mask_file, "raw": true, "bitDepth": 8, "width": 32, "height": 32 }),
            ).unwrap().0["ok"],
            true
        );

        // Read back the committed mask pixels before testing the wrong-size guard
        let before_mask_p = dir.join("before_mask.rgba");
        assert_eq!(
            host.request(
                "layer.exportPng", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "path": before_mask_p, "mask": true, "asRgba": true, "raw": true, "bitDepth": 8 }),
            ).unwrap().0["ok"],
            true
        );
        let before_px = std::fs::read(&before_mask_p).unwrap();

        // 1. LUT with asNewLayer:true (even if component:"mask" is sent!) must grade the PHOTO layer,
        //    NOT create a gray layer from the mask!
        let (lut_new, _, _) = host
            .request(
                "layer.applyLut", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "preset": "fuji-velvia", "strength": 0.9, "asNewLayer": true }),
            )
            .expect("lut as new layer");
        assert_eq!(lut_new["ok"], true, "{lut_new}");
        let new_id = lut_new["data"]["layerId"].as_str().unwrap().to_string();
        let new_rgba_p = dir.join("new_lut_layer.rgba");
        assert_eq!(
            host.request(
                "layer.exportPng", Some(&doc), Some(inc), None,
                json!({ "layerId": new_id, "path": new_rgba_p, "raw": true, "bitDepth": 8 }),
            ).unwrap().0["ok"],
            true
        );
        let new_px = std::fs::read(&new_rgba_p).unwrap();
        // Graded red photo has strong R > 180 and R >> B (not gray from the mask!)
        assert!(new_px[0] > 180 && new_px[0] > new_px[2] + 100, "expected graded red photo, got {:?}", &new_px[..4]);

        // 2. Mask replacePixels with mismatched buffer size (16x16 on 32x32 mask) must fail cleanly
        //    and leave the 32x32 mask completely unmodified (never overwrite a corner!).
        let wrong_size = [255u8, 255, 255, 255].repeat(16 * 16);
        let wrong_path = dir.join("wrong_mask.rgba");
        std::fs::write(&wrong_path, &wrong_size).unwrap();
        let (bad_rep, _, _) = host
            .request(
                "layer.replacePixels", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "component": "mask", "path": wrong_path, "raw": true, "bitDepth": 8, "width": 16, "height": 16 }),
            )
            .expect("wrong-size mask replace");
        assert_eq!(bad_rep["ok"], false, "wrong-size mask replacePixels must fail: {bad_rep}");
        assert_eq!(bad_rep["error"]["code"], "INVALID_ARGUMENT");
        let check_mask_p = dir.join("check_mask.rgba");
        assert_eq!(
            host.request(
                "layer.exportPng", Some(&doc), Some(inc), None,
                json!({ "layerId": lid, "path": check_mask_p, "mask": true, "asRgba": true, "raw": true, "bitDepth": 8 }),
            ).unwrap().0["ok"],
            true
        );
        let check_px = std::fs::read(&check_mask_p).unwrap();
        assert_eq!(check_px, before_px, "rejected wrong-size mask replacePixels must leave mask untouched");

        // 3. UTF-16LE XMP staged from PSD actually loads through document.finalizeImport and survives JPEG export!
        let xmp_str = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>\
<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:dc='http://purl.org/dc/elements/1.1/'><dc:creator><rdf:Seq><rdf:li>Round8WorkerUTF16</rdf:li></rdf:Seq></dc:creator></rdf:Description>\
</rdf:RDF></x:xmpmeta><?xpacket end='w'?>";
        let mut utf16le_nobom = Vec::new();
        for u in xmp_str.encode_utf16() { utf16le_nobom.extend_from_slice(&u.to_le_bytes()); }
        let psd_path = dir.join("utf16_worker.psd");
        let mut psd = Vec::new();
        psd.extend_from_slice(b"8BPS");
        psd.extend_from_slice(&1u16.to_be_bytes());
        psd.extend_from_slice(&[0u8; 6]);
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&2u32.to_be_bytes());
        psd.extend_from_slice(&8u16.to_be_bytes());
        psd.extend_from_slice(&3u16.to_be_bytes());
        psd.extend_from_slice(&0u32.to_be_bytes());
        let mut res = Vec::new();
        res.extend_from_slice(b"8BIM");
        res.extend_from_slice(&1060u16.to_be_bytes());
        res.extend_from_slice(&[0u8, 0u8]);
        res.extend_from_slice(&(utf16le_nobom.len() as u32).to_be_bytes());
        res.extend_from_slice(&utf16le_nobom);
        if utf16le_nobom.len() % 2 == 1 { res.push(0); }
        psd.extend_from_slice(&(res.len() as u32).to_be_bytes());
        psd.extend_from_slice(&res);
        psd.extend_from_slice(&0u32.to_be_bytes());
        psd.extend_from_slice(&0u16.to_be_bytes());
        psd.extend_from_slice(&[180u8; 12]);
        std::fs::write(&psd_path, &psd).unwrap();
        let imported = formats::prepare_external_import(&psd_path, &dir).expect("PSD import");
        let xmp_path = imported.xmp_path.expect("UTF-16 XMP must be staged");
        let (fin, _, _) = host
            .request(
                "document.finalizeImport", Some(&doc), Some(inc), None,
                json!({ "xmpPath": xmp_path, "sourcePath": psd_path }),
            )
            .expect("finalizeImport UTF-16 XMP");
        assert_eq!(fin["ok"], true, "worker must accept normalized UTF-16 XMP: {fin}");
        let jpg_out = dir.join("round8_utf16_out.jpg");
        let (exp, _, _) = host
            .request(
                "document.exportImage", Some(&doc), Some(inc), None,
                json!({ "destPath": jpg_out, "format": "jpeg", "quality": 90 }),
            )
            .expect("export JPEG with UTF-16 XMP");
        assert_eq!(exp["ok"], true, "export JPEG failed: {exp}");
        let jpg_bytes = std::fs::read(&jpg_out).unwrap();
        assert!(
            jpg_bytes.windows(b"Round8WorkerUTF16".len()).any(|w| w == b"Round8WorkerUTF16"),
            "UTF-16 XMP creator tag must reach exported JPEG"
        );

        let _ = host.request("document.close", Some(&doc), Some(inc), None, json!({}));
        let _ = std::fs::remove_dir_all(&dir);

        // 4. Cancel-pill restart path (`cancel_active_only: true`) must NOT kill or restart an idle worker!
        let pid_before = host.status().pid;
        let uncertain_docs = host.uncertain_docs.clone();
        let handles = AsyncHandles {
            worker: Arc::new(Mutex::new(host)),
            agent: Arc::new(agent_server::AgentServerManager::new()),
            uncertain_docs,
        };
        let idle_err = restart_worker(handles.clone(), true, None, true, None).unwrap_err();
        assert_eq!(idle_err, "NO_ACTIVE_REQUEST");
        assert_eq!(handles.worker.lock().unwrap().status().pid, pid_before, "idle worker must stay alive");
    }
}
