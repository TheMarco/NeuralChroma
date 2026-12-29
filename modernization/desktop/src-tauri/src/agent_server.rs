// SPDX-License-Identifier: GPL-3.0-or-later
// NeuralChroma Local MCP Server (Streamable HTTP JSON-RPC 2.0 on 127.0.0.1) + Set-of-Mark Annotated Renderer,
// Visual Diff Self-Verification, Reusable Macro Skills Registry, and C2PA-style AI Provenance Ledger.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedSkillStep {
    pub command: String,
    pub arguments: Value,
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAgentSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub created_at_ms: u64,
    pub steps: Vec<RecordedSkillStep>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvenanceEntry {
    pub worker_session: String,
    pub incarnation: u64,
    pub timestamp_ms: u64,
    pub document_id: String,
    pub actor: String, // "human" | "apple-vision" | "mcp-generator" | "vision-llm" | "external-agent"
    pub action: String,
    pub detail: String,
    pub layer_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentServerStatus {
    pub running: bool,
    pub endpoint: String,
    pub port: u16,
    pub auth_token: String,
    pub token_persisted: bool,
    pub binary_path: String,
    pub request_count: u64,
    pub skill_count: usize,
    pub active_document: Option<String>,
    pub active_layer_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ActiveDocPointer {
    pub worker_session: String,
    pub layer_id: Option<String>,
    pub document: String,
    pub incarnation: u64,
}

const KEYCHAIN_AGENT_TOKEN_ACCOUNT: &str = "local-mcp-bearer-token";
const CONNECTION_META_FILE: &str = "agent-mcp-connection.json";
const FALLBACK_TOKEN_FILE: &str = "agent-mcp-token.txt";

pub fn generate_mcp_bearer_token() -> Result<String, String> {
    generate_mcp_bearer_token_with(getrandom::getrandom)
}

fn generate_mcp_bearer_token_with<F>(fill: F) -> Result<String, String>
where
    F: FnOnce(&mut [u8]) -> Result<(), getrandom::Error>,
{
    let mut raw = [0u8; 32];
    fill(&mut raw).map_err(|_| "Secure randomness unavailable for MCP authentication".to_string())?;
    let mut hex = String::with_capacity(64);
    for b in raw {
        hex.push_str(&format!("{b:02x}"));
    }
    Ok(format!("nc_{hex}"))
}

// Only an absent credential service permits first-run file storage. Ambiguous
// failures (including locked collections) must not replace a stored credential.
fn missing_credential_service(reason: &str) -> bool {
    if cfg!(target_os = "macos") {
        return false;
    }
    let reason = reason.to_ascii_lowercase();
    if ["locked", "denied", "permission", "unauthorized"].iter().any(|s| reason.contains(s)) {
        return false;
    }
    ["keychain disabled", "unsupported", "not supported", "serviceunknown",
     "no such file or directory", "cannot autolaunch", "no secret service",
     "org.freedesktop.secrets was not provided", "error_no_such_logon_session"]
        .iter().any(|s| reason.contains(s))
}

fn persist_token_to_storage(config_dir: &Path, token: &str, previous: Option<&str>) -> bool {
    if crate::mcp::os_keychain_write(KEYCHAIN_AGENT_TOKEN_ACCOUNT, token) {
        let _ = std::fs::remove_file(config_dir.join(FALLBACK_TOKEN_FILE));
        return true;
    }
    // A failed Keychain update must not leave an older token shadowing a new file.
    match crate::mcp::os_keychain_read(KEYCHAIN_AGENT_TOKEN_ACCOUNT) {
        crate::mcp::KeychainRead::Found(_) => return false,
        crate::mcp::KeychainRead::Unavailable(reason) if missing_credential_service(&reason) => {}
        crate::mcp::KeychainRead::Unavailable(_) => {
            // If the active credential was in a now-locked Keychain, a file
            // write would appear to rotate it only until the next unlock.
            if previous.is_none() || load_fallback_token(config_dir).as_deref() != previous {
                return false;
            }
        }
        crate::mcp::KeychainRead::NotFound => {}
    }
    if std::fs::create_dir_all(config_dir).is_err() {
        return false;
    }
    let path = config_dir.join(FALLBACK_TOKEN_FILE);
    let temp = path.with_extension(format!("tmp-{}", std::process::id()));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let Ok(mut file) = opts.open(&temp) else {
        return false;
    };
    let protected = crate::mcp::protect_fallback_secret(token);
    let written = file.write_all(protected.as_bytes()).and_then(|_| file.sync_all());
    drop(file);
    if written.is_err() || std::fs::rename(&temp, &path).is_err() {
        let _ = std::fs::remove_file(temp);
        return false;
    }
    true
}

pub fn load_persisted_token(config_dir: &Path) -> Result<Option<String>, String> {
    load_token_with(config_dir, crate::mcp::os_keychain_read(KEYCHAIN_AGENT_TOKEN_ACCOUNT))
}

fn load_token_with(config_dir: &Path, read: crate::mcp::KeychainRead) -> Result<Option<String>, String> {
    use crate::mcp::KeychainRead;
    match read {
        KeychainRead::Found(tok) => {
            let t = tok.trim();
            if t.starts_with("nc_") && t.len() >= 16 {
                return Ok(Some(t.to_owned()));
            }
        }
        KeychainRead::NotFound => {}
        KeychainRead::Unavailable(reason) if missing_credential_service(&reason) => {}
        KeychainRead::Unavailable(_) => {
            return load_fallback_token(config_dir).map(Some).ok_or_else(||
                "System keychain is locked or unavailable; unlock Keychain before starting the local MCP server".into()
            );
        }
    }
    Ok(load_fallback_token(config_dir))
}

fn load_fallback_token(config_dir: &Path) -> Option<String> {
    if let Ok(raw) = std::fs::read_to_string(config_dir.join(FALLBACK_TOKEN_FILE)) {
        let unprotected = crate::mcp::unprotect_fallback_secret(raw.trim());
        let t = unprotected.trim().to_string();
        if t.starts_with("nc_") && t.len() >= 16 {
            return Some(t);
        }
    }
    None
}

pub fn resolve_default_config_dir_no_tauri() -> PathBuf {
    let identifier = if cfg!(feature = "workday") {
        "org.neuralchroma.studio.workday"
    } else {
        "org.neuralchroma.studio"
    };
    let base = if cfg!(target_os = "macos") {
        std::env::var_os("HOME")
            .map(PathBuf::from)
            .map(|h| h.join("Library/Application Support").join(identifier))
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .map(|a| a.join(identifier))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
            .map(|c| c.join(identifier))
    }
    .unwrap_or_else(|| std::env::temp_dir().join("gimp-next-config"));

    let channel_env = std::env::var("GIMP_NEXT_CHANNEL").ok();
    let dir_env = std::env::var("GIMP_NEXT_CONFIG_DIR")
        .or_else(|_| std::env::var("NEURALCHROMA_CONFIG_DIR"))
        .ok();
    crate::prefs::build_config_dir(base, channel_env.as_deref(), dir_env.as_deref()).0
}

#[derive(Clone, Debug)]
pub struct AgentSessionBinding {
    pub worker_session: String,
    pub document: String,
    pub incarnation: u64,
}

pub const STALE_SESSION: &str = "STALE_SESSION: Worker restarted since this session observed document IDs — call neuralchroma_documents_list, neuralchroma_document_activate, or neuralchroma_create_document first";

// Observing IDs and choosing a default document are separate operations.
// Closing the chosen document must not erase the observed worker identity.
struct McpSessionState {
    worker_session: String,
    document: Option<(String, u64)>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum AgentStartError {
    PortInUse {
        #[serde(rename = "portInUse")]
        port: u16,
    },
    Message(String),
}

impl From<String> for AgentStartError {
    fn from(message: String) -> Self {
        Self::Message(message)
    }
}

struct AgentListener {
    port: u16,
    thread: Option<std::thread::JoinHandle<()>>,
}

pub struct AgentServerManager {
    pub config_dir: Mutex<PathBuf>,
    listener: Mutex<AgentListener>,
    pub token: Arc<Mutex<Option<String>>>,
    pub token_persisted: AtomicBool,
    pub running: Arc<AtomicBool>,
    pub request_count: Arc<Mutex<u64>>,
    pub active_doc: Arc<Mutex<Option<ActiveDocPointer>>>,
    // None is a tombstone for an observer of a previous worker.
    sessions: Mutex<HashMap<String, Option<McpSessionState>>>,
    // Worker session, document, incarnation, MCP session. Never pool different clients' edits.
    agent_undos: Mutex<HashMap<(String, String, u64, String), HashSet<u64>>>,
    live_worker: Mutex<Option<String>>,
    pub provenance: Arc<Mutex<Vec<ProvenanceEntry>>>,
}

impl AgentServerManager {
    pub fn new() -> Self {
        Self {
            config_dir: Mutex::new(std::env::temp_dir().join("neuralchroma-agent")),
            listener: Mutex::new(AgentListener { port: 47321, thread: None }),
            token: Arc::new(Mutex::new(None)),
            token_persisted: AtomicBool::new(false),
            running: Arc::new(AtomicBool::new(false)),
            request_count: Arc::new(Mutex::new(0)),
            active_doc: Arc::new(Mutex::new(None)),
            sessions: Mutex::new(HashMap::new()),
            agent_undos: Mutex::new(HashMap::new()),
            live_worker: Mutex::new(None),
            provenance: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub fn auth_token(&self) -> String {
        self.token.lock().ok().and_then(|g| g.clone()).unwrap_or_default()
    }

    pub fn ensure_persistent_token(&self, config_dir: &Path) -> Result<String, String> {
        self.ensure_token_with(
            || load_persisted_token(config_dir),
            generate_mcp_bearer_token,
            |token| persist_token_to_storage(config_dir, token, None),
        )
    }

    fn ensure_token_with(
        &self,
        load: impl FnOnce() -> Result<Option<String>, String>,
        generate: impl FnOnce() -> Result<String, String>,
        persist: impl FnOnce(&str) -> bool,
    ) -> Result<String, String> {
        let mut current = self.token.lock().map_err(|_| "MCP token lock poisoned")?;
        if let Some(token) = current.as_ref() {
            return Ok(token.clone());
        }
        let token = if let Some(existing) = load()? {
            existing
        } else {
            let fresh = generate()?;
            if !persist(&fresh) {
                return Err("Failed to store MCP authentication token".into());
            }
            fresh
        };
        *current = Some(token.clone());
        self.token_persisted.store(true, Ordering::SeqCst);
        Ok(token)
    }

    pub fn rotate_token(&self, config_dir: &Path) -> Result<String, String> {
        self.rotate_token_with(generate_mcp_bearer_token, |token, previous| {
            persist_token_to_storage(config_dir, token, previous)
        })
    }

    fn rotate_token_with(
        &self,
        generate: impl FnOnce() -> Result<String, String>,
        persist: impl FnOnce(&str, Option<&str>) -> bool,
    ) -> Result<String, String> {
        let fresh = generate()?;
        // Serialize persistence and publication with startup and live authentication.
        let mut current = self.token.lock().map_err(|_| "MCP token lock poisoned")?;
        if !persist(&fresh, current.as_deref()) {
            return Err("Failed to store rotated MCP authentication token".into());
        }
        *current = Some(fresh.clone());
        self.token_persisted.store(true, Ordering::SeqCst);
        Ok(fresh)
    }

    pub fn start_http<F>(&self, config_dir: &Path, port: u16, handler: Arc<F>) -> Result<(), AgentStartError>
    where
        F: Fn(&str, &str, &str, Option<&str>) -> (u16, String, String) + Send + Sync + 'static,
    {
        let mut listener = self.listener.lock().map_err(|_| "MCP listener lock poisoned".to_string())?;
        if self.running.load(Ordering::SeqCst) {
            return Ok(());
        }
        self.ensure_persistent_token(config_dir)?;
        let thread = spawn_mcp_http_server(port, self.running.clone(), self.token.clone(), handler)
            .map_err(|err| match err.kind() {
                std::io::ErrorKind::AddrInUse => AgentStartError::PortInUse { port },
                _ => AgentStartError::Message(format!("Could not start the local MCP server on port {port}. {err}")),
            })?;
        listener.port = port;
        listener.thread = Some(thread);
        self.write_connection_meta(config_dir, port, true);
        Ok(())
    }

    pub fn stop_http(&self, config_dir: &Path) {
        if let Ok(mut listener) = self.listener.lock() {
            if let Some(thread) = listener.thread.take() {
                self.running.store(false, Ordering::SeqCst);
                // Wait for the nonblocking accept loop to release the socket
                // before an immediate restart can reuse the same port.
                let _ = thread.join();
                self.write_connection_meta(config_dir, listener.port, false);
            }
        }
    }

    fn write_connection_meta(&self, config_dir: &Path, port: u16, running: bool) {
        let _ = std::fs::create_dir_all(config_dir);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let payload = json!({
            "running": running,
            "port": port,
            "endpoint": format!("http://127.0.0.1:{port}/mcp"),
            "pid": std::process::id(),
            "updatedAtMs": now
        });
        let _ = save_json_file(&config_dir.join(CONNECTION_META_FILE), &payload);
    }

    pub fn set_config_dir(&self, dir: PathBuf) {
        if let Ok(mut g) = self.config_dir.lock() {
            *g = dir;
        }
    }

    // Only callers holding the host lock may establish a generation. Late
    // callbacks can write within that generation but cannot change it.
    pub fn enter_worker(&self, worker: &str) {
        let mut live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
        if live.as_deref() != Some(worker) {
            self.clear_worker_state();
            *live = Some(worker.to_owned());
        }
    }

    pub fn set_active_doc(&self, worker: &str, document: Option<String>, incarnation: Option<u64>,
                          layer_id: Option<String>) {
        let live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
        if live.as_deref() != Some(worker) { return }
        *self.active_doc.lock().unwrap_or_else(|e| e.into_inner()) =
            document.zip(incarnation).map(|(document, incarnation)| ActiveDocPointer {
                worker_session: worker.to_owned(), document, incarnation, layer_id,
            });
    }

    pub fn sync_active_doc(&self, worker: &str, document: String, incarnation: u64,
                           layer_id: Option<String>, force: bool) {
        let live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
        if live.as_deref() != Some(worker) { return }
        let mut active = self.active_doc.lock().unwrap_or_else(|e| e.into_inner());
        if force || active.as_ref().is_none_or(|p| p.document == document && p.incarnation == incarnation) {
            *active = Some(ActiveDocPointer {
                worker_session: worker.to_owned(), document, incarnation, layer_id,
            });
        }
    }

    pub fn observe_first_time(&self, session: Option<&str>, worker: &str) {
        self.enter_worker(worker);
        if let Some(id) = session {
            self.sessions.lock().unwrap_or_else(|e| e.into_inner()).entry(id.to_owned())
                .or_insert_with(|| Some(McpSessionState { worker_session: worker.to_owned(), document: None }));
        }
    }

    pub fn observe_and_bind_document(&self, session: Option<&str>, binding: &AgentSessionBinding) {
        self.enter_worker(&binding.worker_session);
        if let Some(id) = session {
            self.sessions.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_owned(),
                Some(McpSessionState {
                    worker_session: binding.worker_session.clone(),
                    document: Some((binding.document.clone(), binding.incarnation)),
                }));
        }
    }

    /// Preflight also covers tools that can answer without resolving a document.
    /// An unknown client only becomes an observer on its first worker request.
    pub fn is_stale_session(&self, id: &str, live: Option<&str>) -> bool {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner()).get(id)
            .is_some_and(|state| state.as_ref().is_none_or(|s| Some(s.worker_session.as_str()) != live))
    }

    // Observe while holding the worker lock. Only explicit discovery or rebind
    // may reset a stale session, and doing so drops its old document selection.
    pub fn observe_worker(&self, session: Option<&str>, worker: &str, rediscover: bool)
        -> Result<Option<AgentSessionBinding>, String>
    {
        self.enter_worker(worker);
        let Some(id) = session else { return Ok(None) };
        let fresh = || Some(McpSessionState { worker_session: worker.to_owned(), document: None });
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let state = sessions.entry(id.to_owned()).or_insert_with(fresh);
        if state.as_ref().is_none_or(|s| s.worker_session != worker) {
            if !rediscover {
                *state = None;
                return Err(STALE_SESSION.into());
            }
            *state = fresh();
        }
        Ok(state.as_ref().and_then(|s| s.document.as_ref()).map(|(doc, inc)| AgentSessionBinding {
            worker_session: worker.to_owned(), document: doc.clone(), incarnation: *inc,
        }))
    }

    pub fn invalidate_worker_session(&self) {
        let mut live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
        *live = None;
        self.clear_worker_state();
    }

    fn clear_worker_state(&self) {
        for entry in self.sessions.lock().unwrap_or_else(|e| e.into_inner()).values_mut() {
            *entry = None;
        }
        self.agent_undos.lock().unwrap_or_else(|e| e.into_inner()).clear();
        *self.active_doc.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.provenance.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    pub fn forget_document(&self, worker: &str, doc: &str, inc: u64) {
        for state in self.sessions.lock().unwrap_or_else(|e| e.into_inner()).values_mut().flatten() {
            if state.worker_session == worker && state.document.as_ref().is_some_and(|(id, generation)| id == doc && *generation == inc) {
                state.document = None;
            }
        }
        self.agent_undos.lock().unwrap_or_else(|e| e.into_inner())
            .retain(|(w, id, generation, _), _| w != worker || id != doc || *generation != inc);
        let mut active = self.active_doc.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_ref().is_some_and(|p| p.worker_session == worker && p.document == doc && p.incarnation == inc) {
            *active = None;
        }
    }

    pub fn record_undo(&self, client: Option<&str>, env: &Value) {
        let Some(client) = client else { return };
        let data = &env["data"];
        let snap = &data["snapshot"];
        if let (Some(session), Some(doc), Some(inc), Some(id)) = (
            snap["session"].as_str(), snap["document"].as_str(),
            snap["incarnation"].as_u64(), data["createdUndoId"].as_u64(),
        ) {
            let live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
            if live.as_deref() != Some(session) { return }
            if env["ok"] == true && id != 0 && snap["history"]["undoTopId"] == id {
                self.agent_undos.lock().unwrap_or_else(|e| e.into_inner())
                    .entry((session.into(), doc.into(), inc, client.into())).or_default().insert(id);
            }
        }
    }

    pub fn check_undo(
        &self, client: Option<&str>, session: &str, doc: &str, inc: u64, entries: &[Value],
    ) -> Result<(), String> {
        let client = client.ok_or("Undo requires an MCP session with recorded edits")?;
        let undos = self.agent_undos.lock().map_err(|_| "Agent history unavailable")?;
        let known = undos.get(&(session.to_owned(), doc.to_owned(), inc, client.to_owned()));
        if !entries.iter().all(|entry| entry["undoId"].as_u64()
            .is_some_and(|id| known.is_some_and(|ids| ids.contains(&id)))) {
            return Err("Refusing to undo a user edit or another session’s edit.".into());
        }
        Ok(())
    }

    pub fn active_layer(&self, snapshot: &Value) -> Option<String> {
        let active = self.active_doc.lock().ok()?;
        let p = active.as_ref()?;
        if snapshot["session"] == p.worker_session && snapshot["document"] == p.document
            && snapshot["incarnation"] == p.incarnation
        {
            p.layer_id.clone()
        } else {
            None
        }
    }

    pub fn record_provenance(&self, entry: ProvenanceEntry) {
        let live = self.live_worker.lock().unwrap_or_else(|e| e.into_inner());
        if live.as_deref() != Some(&entry.worker_session) { return }
        if let Ok(mut log) = self.provenance.lock() {
            log.push(entry);
            if log.len() > 500 {
                let drop_n = log.len() - 500;
                log.drain(0..drop_n);
            }
        }
    }

    pub fn list_provenance(&self, worker: &str, target: Option<(&str, u64)>) -> Vec<ProvenanceEntry> {
        self.provenance.lock().unwrap_or_else(|e| e.into_inner()).iter()
            .filter(|e| e.worker_session == worker && target.is_none_or(|(id, inc)|
                e.document_id == id && e.incarnation == inc))
            .cloned().collect()
    }

    fn skills_dir(&self) -> PathBuf {
        let base = self
            .config_dir
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| std::env::temp_dir().join("neuralchroma-agent"));
        base.join("skills")
    }

    pub fn list_skills(&self) -> Vec<SavedAgentSkill> {
        let dir = self.skills_dir();
        let mut out = Vec::new();
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for ent in entries.flatten() {
                if ent.path().extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(text) = std::fs::read_to_string(ent.path()) {
                        if let Ok(skill) = serde_json::from_str::<SavedAgentSkill>(&text) {
                            out.push(skill);
                        }
                    }
                }
            }
        }
        out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms));
        out
    }

    pub fn save_skill(&self, skill: SavedAgentSkill) -> Result<SavedAgentSkill, String> {
        let dir = self.skills_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed creating skills dir: {e}"))?;
        let safe_id: String = skill
            .id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let path = dir.join(format!("{safe_id}.json"));
        let json_str = serde_json::to_string_pretty(&skill).map_err(|e| e.to_string())?;
        std::fs::write(&path, json_str).map_err(|e| format!("Failed saving skill: {e}"))?;
        Ok(skill)
    }

    pub fn delete_skill(&self, id: &str) -> Result<(), String> {
        let safe_id: String = id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let path = self.skills_dir().join(format!("{safe_id}.json"));
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| format!("Failed deleting skill: {e}"))?;
        }
        Ok(())
    }

    pub fn status(&self) -> AgentServerStatus {
        let port = self.listener.lock().map(|g| g.port).unwrap_or(47321);
        let token = self.auth_token();
        let count = self.request_count.lock().map(|g| *g).unwrap_or(0);
        let (doc, active_layer_id) = self.active_doc.lock().ok()
            .and_then(|g| g.as_ref().map(|p| (Some(p.document.clone()), p.layer_id.clone())))
            .unwrap_or_default();
        let binary_path = resolve_preferred_binary_path();
        AgentServerStatus {
            running: self.running.load(Ordering::SeqCst),
            endpoint: format!("http://127.0.0.1:{port}/mcp"),
            port,
            auth_token: token,
            token_persisted: self.token_persisted.load(Ordering::SeqCst),
            binary_path,
            request_count: count,
            skill_count: self.list_skills().len(),
            active_document: doc,
            active_layer_id,
        }
    }
}

/// Resolves the cleanest CLI binary path for `--mcp-stdio` snippets and 1-click MCP installs.
/// On macOS `.app` bundles, prefers the `Contents/MacOS/neuralchroma` symlink over `gimp-next-desktop` when present.
pub fn resolve_preferred_binary_path() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let alias = if cfg!(windows) {
                dir.join("neuralchroma.exe")
            } else {
                dir.join("neuralchroma")
            };
            if alias.exists() {
                return alias.display().to_string();
            }
        }
        return exe.display().to_string();
    }
    "NeuralChroma".to_string()
}

// --- Compact Scene Graph & Set-of-Mark Annotated Preview Renderer (Pure Rust!) ---

pub fn compact_scene_graph(snapshot: &Value) -> Value {
    fn copy_fields(from: &Value, to: &mut Value, fields: &[&str]) {
        for &key in fields {
            if let Some(value) = from.get(key) {
                to[key] = value.clone();
            }
        }
    }
    fn summarize_layers(arr: &[Value], counter: &mut usize) -> Vec<Value> {
        let mut out = Vec::new();
        for node in arr {
            *counter += 1;
            let mark = *counter;
            let mut item = json!({
                "mark": mark,
                "id": node.get("id").cloned().unwrap_or(Value::Null),
                "name": node.get("name").cloned().unwrap_or(Value::Null),
                "kind": node.get("kind").cloned().unwrap_or(Value::Null),
                "bounds": [
                    node.get("offsetX").and_then(Value::as_i64).unwrap_or(0),
                    node.get("offsetY").and_then(Value::as_i64).unwrap_or(0),
                    node.get("width").and_then(Value::as_i64).unwrap_or(0),
                    node.get("height").and_then(Value::as_i64).unwrap_or(0)
                ],
                "opacity": node.get("opacity").and_then(Value::as_f64).unwrap_or(1.0),
                "mode": node.get("mode").cloned().unwrap_or(json!("normal")),
                "visible": node.get("visible").and_then(Value::as_bool).unwrap_or(true),
                "clipped": node.get("clipped").and_then(Value::as_bool).unwrap_or(false),
                "hasMask": node.get("hasMask").and_then(Value::as_bool).unwrap_or(false),
            });
            if let Some(smart) = node.get("smartObject").filter(|o| o.is_object()) {
                // Linked filenames and cached file bytes are private to the desktop.
                let mut summary = json!({"linked": smart["linkedFile"].as_str().is_some_and(|s| !s.is_empty())});
                copy_fields(smart, &mut summary, &["id", "version", "format", "sourceWidth", "sourceHeight", "quad"]);
                item["smartObject"] = summary;
            }
            copy_fields(node, &mut item, &["vectorMask", "hasFilterMask", "filterMaskVersion", "artboard"]);
            if let Some(fill) = node.get("fillSource").filter(|o| o.is_object()) {
                let mut summary = json!({});
                copy_fields(fill, &mut summary, &["kind", "color", "color2", "angle", "scale"]);
                item["fillSource"] = summary;
            }
            if let Some(txt) = node.get("text") {
                item["text"] = txt.clone();
            }
            if let Some(sh) = node.get("shape") {
                item["shape"] = sh.clone();
            }
            if let Some(adj) = node.get("adjustment") {
                item["adjustment"] = adj.clone();
            }
            if let Some(fxs) = node.get("filters").and_then(Value::as_array) {
                if !fxs.is_empty() {
                    item["filters"] = Value::Array(
                        fxs.iter()
                            .map(|f| {
                                json!({
                                    "id": f.get("id"),
                                    "op": f.get("operation"),
                                    "name": f.get("name"),
                                    "visible": f.get("visible")
                                })
                            })
                            .collect(),
                    );
                }
            }
            if let Some(children) = node.get("children").and_then(Value::as_array) {
                if !children.is_empty() {
                    item["children"] = Value::Array(summarize_layers(children, counter));
                }
            }
            out.push(item);
        }
        out
    }

    let mut mark_counter = 0usize;
    let layers = snapshot
        .get("layers")
        .and_then(Value::as_array)
        .map(|a| summarize_layers(a, &mut mark_counter))
        .unwrap_or_default();

    let mut graph = json!({
        "document": snapshot.get("document"),
        "incarnation": snapshot.get("incarnation"),
        "revision": snapshot.get("revision"),
        "name": snapshot.get("name"),
        "width": snapshot.get("width"),
        "height": snapshot.get("height"),
        "baseType": snapshot["colorProfile"].get("baseType").or_else(|| snapshot.get("baseType")),
        "precision": snapshot.get("precision"),
        "colorProfile": snapshot.get("colorProfile").and_then(|c| c.get("name")),
        "selection": snapshot.get("selection"),
        "history": snapshot.get("history"),
        "layers": layers
    });
    if let Some(colors) = snapshot["colorProfile"].get("indexedColors") {
        graph["indexedColors"] = colors.clone();
    }
    for (key, fields) in [
        ("webSlices", &["id", "name", "x", "y", "width", "height", "format", "quality"][..]),
        ("layerComps", &["id", "name", "visibility", "position", "appearance"]),
        ("alphaChannels", &["id", "name", "visible", "locked"]),
        ("historySnapshots", &["id", "name", "revision"]),
        ("typeStyles", &["id", "kind", "name"]),
        ("paths", &["id", "name", "visible"]),
    ] {
        if let Some(entries) = snapshot[key].as_array().filter(|a| !a.is_empty()) {
            graph[key] = Value::Array(entries.iter().map(|v| {
                let mut item = json!({});
                copy_fields(v, &mut item, fields);
                if key == "alphaChannels" && v["plate"].is_object() {
                    let mut plate = json!({});
                    copy_fields(&v["plate"], &mut plate, &["mode", "index", "setId", "colorHex", "solidity"]);
                    item["plate"] = plate;
                }
                item
            }).collect());
        }
    }
    graph
}

/// Downscales RGBA8 image to fit `max_edge`, draws Set-of-Mark numbered bounding boxes onto pixels,
/// and returns (out_w, out_h, png_bytes, legend_json).
pub fn render_annotated_som_png(
    check: crate::vision::Check<'_>,
    src_w: u32,
    src_h: u32,
    src_rgba: &[u8],
    layers: &[Value],
    max_edge: u32,
    annotate: bool,
) -> Result<(u32, u32, Vec<u8>, Vec<Value>), String> {
    check()?;
    let max_e = max_edge.clamp(128, 2048);
    let scale = (max_e as f32 / src_w.max(src_h).max(1) as f32).min(1.0);
    let ow = ((src_w as f32 * scale).round() as u32).max(1);
    let oh = ((src_h as f32 * scale).round() as u32).max(1);
    let mut out = vec![0u8; (ow * oh * 4) as usize];

    for y in 0..oh {
        check()?;
        let sy = ((y as f32 / oh as f32) * src_h as f32).min((src_h - 1) as f32) as u32;
        for x in 0..ow {
            let sx = ((x as f32 / ow as f32) * src_w as f32).min((src_w - 1) as f32) as u32;
            let si = ((sy * src_w + sx) * 4) as usize;
            let di = ((y * ow + x) * 4) as usize;
            if si + 4 <= src_rgba.len() {
                out[di..di + 4].copy_from_slice(&src_rgba[si..si + 4]);
            }
        }
    }

    let mut legend = Vec::new();
    let palette: [[u8; 3]; 6] = [
        [56, 189, 248],  // cyan
        [244, 63, 94],   // crimson
        [168, 85, 247],  // purple
        [34, 197, 94],   // green
        [249, 115, 22],  // orange
        [250, 204, 21],  // amber
    ];

    fn collect_flat(nodes: &[Value], acc: &mut Vec<(usize, Value)>) {
        for n in nodes {
            let idx = acc.len() + 1;
            acc.push((idx, n.clone()));
            if let Some(ch) = n.get("children").and_then(Value::as_array) {
                collect_flat(ch, acc);
            }
        }
    }
    let mut flat = Vec::new();
    collect_flat(layers, &mut flat);

    for (mark, node) in &flat {
        check()?;
        let vis = node.get("visible").and_then(Value::as_bool).unwrap_or(true);
        let lx = node.get("offsetX").and_then(Value::as_i64).unwrap_or(0);
        let ly = node.get("offsetY").and_then(Value::as_i64).unwrap_or(0);
        let lw = node.get("width").and_then(Value::as_i64).unwrap_or(0);
        let lh = node.get("height").and_then(Value::as_i64).unwrap_or(0);
        legend.push(json!({
            "mark": mark,
            "id": node.get("id"),
            "name": node.get("name"),
            "visible": vis,
            "bounds": [lx, ly, lw, lh]
        }));

        if !annotate || !vis || lw <= 0 || lh <= 0 {
            continue;
        }
        let col = palette[(mark - 1) % palette.len()];
        let x0 = ((lx as f32 * scale).round() as i32).clamp(0, ow as i32 - 1);
        let y0 = ((ly as f32 * scale).round() as i32).clamp(0, oh as i32 - 1);
        let x1 = (((lx + lw) as f32 * scale).round() as i32).clamp(x0, ow as i32 - 1);
        let y1 = (((ly + lh) as f32 * scale).round() as i32).clamp(y0, oh as i32 - 1);

        // Draw crisp 2px bounding box border + corner tag square
        let mut put = |px: i32, py: i32, rgb: [u8; 3]| {
            if px >= 0 && px < ow as i32 && py >= 0 && py < oh as i32 {
                let i = ((py as u32 * ow + px as u32) * 4) as usize;
                out[i] = rgb[0];
                out[i + 1] = rgb[1];
                out[i + 2] = rgb[2];
                out[i + 3] = 255;
            }
        };
        for x in x0..=x1 {
            put(x, y0, col);
            put(x, y0 + 1, col);
            put(x, y1, col);
            put(x, y1 - 1, col);
        }
        for y in y0..=y1 {
            put(x0, y, col);
            put(x0 + 1, y, col);
            put(x1, y, col);
            put(x1 - 1, y, col);
        }
        // Colored mark badge top-left of layer box
        for dy in 0..14 {
            for dx in 0..18 {
                put(x0 + dx, y0 + dy, col);
            }
        }
        // Simple crisp 3x5 bitmap digits for mark number (1..99)
        draw_tiny_number(&mut out, ow, oh, x0 + 3, y0 + 4, *mark);
    }

    let png = crate::formats::encode_rgba_png_checked(check, ow, oh, &out)?;
    Ok((ow, oh, png, legend))
}

fn draw_tiny_number(buf: &mut [u8], w: u32, h: u32, x0: i32, y0: i32, num: usize) {
    const DIGITS: [[u8; 5]; 10] = [
        [0b111, 0b101, 0b101, 0b101, 0b111],
        [0b010, 0b110, 0b010, 0b010, 0b111],
        [0b111, 0b001, 0b111, 0b100, 0b111],
        [0b111, 0b001, 0b111, 0b001, 0b111],
        [0b101, 0b101, 0b111, 0b001, 0b001],
        [0b111, 0b100, 0b111, 0b001, 0b111],
        [0b111, 0b100, 0b111, 0b101, 0b111],
        [0b111, 0b001, 0b010, 0b010, 0b010],
        [0b111, 0b101, 0b111, 0b101, 0b111],
        [0b111, 0b101, 0b111, 0b001, 0b111],
    ];
    let s = num.to_string();
    for (ci, ch) in s.chars().take(3).enumerate() {
        let d = (ch as u8).saturating_sub(b'0') as usize;
        if d >= 10 {
            continue;
        }
        for (ry, &row_bits) in DIGITS[d].iter().enumerate() {
            for rx in 0..3 {
                if (row_bits >> (2 - rx)) & 1 == 1 {
                    let px = x0 + (ci as i32) * 4 + rx;
                    let py = y0 + ry as i32;
                    if px >= 0 && px < w as i32 && py >= 0 && py < h as i32 {
                        let i = ((py as u32 * w + px as u32) * 4) as usize;
                        buf[i] = 10;
                        buf[i + 1] = 14;
                        buf[i + 2] = 22;
                        buf[i + 3] = 255;
                    }
                }
            }
        }
    }
}

/// Computes visual diff metrics + side-by-side Before | After PNG composite for agent self-verification!
pub fn compute_visual_diff(
    check: crate::vision::Check<'_>,
    w: u32,
    h: u32,
    before_rgba: &[u8],
    after_rgba: &[u8],
) -> Result<(f64, f64, [u32; 4], Vec<u8>), String> {
    check()?;
    let npix = (w as usize) * (h as usize);
    let mut changed = 0usize;
    let mut sum_delta = 0.0f64;
    let mut min_x = w;
    let mut min_y = h;
    let mut max_x = 0u32;
    let mut max_y = 0u32;

    for y in 0..h {
        check()?;
        for x in 0..w {
            let i = ((y * w + x) * 4) as usize;
            if i + 4 > before_rgba.len() || i + 4 > after_rgba.len() {
                continue;
            }
            let dr = (before_rgba[i] as f64 - after_rgba[i] as f64).abs();
            let dg = (before_rgba[i + 1] as f64 - after_rgba[i + 1] as f64).abs();
            let db = (before_rgba[i + 2] as f64 - after_rgba[i + 2] as f64).abs();
            let da = (before_rgba[i + 3] as f64 - after_rgba[i + 3] as f64).abs();
            let diff = (dr + dg + db + da) * 0.25;
            sum_delta += diff;
            if diff > 4.0 {
                changed += 1;
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }

    let changed_pct = if npix > 0 { (changed as f64 / npix as f64) * 100.0 } else { 0.0 };
    let mean_delta = if npix > 0 { sum_delta / npix as f64 } else { 0.0 };
    let bbox = if changed > 0 {
        [min_x, min_y, max_x.saturating_sub(min_x) + 1, max_y.saturating_sub(min_y) + 1]
    } else {
        [0, 0, 0, 0]
    };

    // Build side-by-side preview (max 512px per half)
    let scale = (512.0 / w.max(h).max(1) as f32).min(1.0);
    let hw = ((w as f32 * scale).round() as u32).max(1);
    let hh = ((h as f32 * scale).round() as u32).max(1);
    let out_w = hw * 2 + 2;
    let mut sbs = vec![255u8; (out_w * hh * 4) as usize];
    for y in 0..hh {
        check()?;
        let sy = ((y as f32 / hh as f32) * h as f32).min((h - 1) as f32) as u32;
        for x in 0..hw {
            let sx = ((x as f32 / hw as f32) * w as f32).min((w - 1) as f32) as u32;
            let si = ((sy * w + sx) * 4) as usize;
            let li = ((y * out_w + x) * 4) as usize;
            let ri = ((y * out_w + (hw + 2 + x)) * 4) as usize;
            if si + 4 <= before_rgba.len() {
                sbs[li..li + 4].copy_from_slice(&before_rgba[si..si + 4]);
            }
            if si + 4 <= after_rgba.len() {
                sbs[ri..ri + 4].copy_from_slice(&after_rgba[si..si + 4]);
            }
        }
        // Cyan center divider
        for dx in 0..2 {
            let ci = ((y * out_w + hw + dx) * 4) as usize;
            sbs[ci..ci + 4].copy_from_slice(&[56, 189, 248, 255]);
        }
    }
    let png = crate::formats::encode_rgba_png_checked(check, out_w, hh, &sbs)?;
    Ok((changed_pct, mean_delta, bbox, png))
}

pub fn encode_base64_str(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let v = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((v >> 18) & 63) as usize] as char);
        out.push(TABLE[((v >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((v >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(v & 63) as usize] as char } else { '=' });
    }
    out
}

pub fn decode_base64_str(input: &str) -> Result<Vec<u8>, String> {
    let trimmed = input.trim();
    let payload = if let Some(idx) = trimmed.find("base64,") {
        &trimmed[idx + 7..]
    } else {
        trimmed
    };
    let mut vals: Vec<u8> = Vec::with_capacity(payload.len());
    for b in payload.bytes() {
        match b {
            b'A'..=b'Z' => vals.push(b - b'A'),
            b'a'..=b'z' => vals.push(b - b'a' + 26),
            b'0'..=b'9' => vals.push(b - b'0' + 52),
            b'+' | b'-' => vals.push(62),
            b'/' | b'_' => vals.push(63),
            b'=' => vals.push(64),
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err(format!("Invalid base64 byte 0x{b:02x}")),
        }
    }
    if vals.is_empty() {
        return Err("Empty base64 image payload".into());
    }
    let mut out = Vec::with_capacity(vals.len() * 3 / 4);
    for chunk in vals.chunks(4) {
        if chunk.len() < 2 || chunk[0] == 64 || chunk[1] == 64 {
            break;
        }
        let b0 = chunk[0] as u32;
        let b1 = chunk[1] as u32;
        out.push(((b0 << 2) | (b1 >> 4)) as u8);
        if chunk.len() > 2 && chunk[2] != 64 {
            let b2 = chunk[2] as u32;
            out.push((((b1 & 0x0f) << 4) | (b2 >> 2)) as u8);
            if chunk.len() > 3 && chunk[3] != 64 {
                let b3 = chunk[3] as u32;
                out.push((((b2 & 0x03) << 6) | b3) as u8);
            }
        }
    }
    Ok(out)
}

pub fn levenshtein_distance(a: &str, b: &str) -> usize {
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let (m, n) = (ac.len(), bc.len());
    if m == 0 {
        return n;
    }
    if n == 0 {
        return m;
    }
    let mut prev: Vec<usize> = (0..=n).collect();
    let mut curr = vec![0usize; n + 1];
    for i in 1..=m {
        curr[0] = i;
        for j in 1..=n {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            curr[j] = (prev[j] + 1).min(curr[j - 1] + 1).min(prev[j - 1] + cost);
        }
        std::mem::swap(&mut prev, &mut curr);
    }
    prev[n]
}

pub fn suggest_closest_match(needle: &str, candidates: &[&str]) -> Option<String> {
    let n_low = needle.to_ascii_lowercase();
    let mut best: Option<(usize, &str)> = None;
    for &cand in candidates {
        let c_low = cand.to_ascii_lowercase();
        let dist = levenshtein_distance(&n_low, &c_low);
        let threshold = (needle.len() / 2).clamp(2, 4);
        if dist <= threshold {
            if best.map(|(bd, _)| dist < bd).unwrap_or(true) {
                best = Some((dist, cand));
            }
        }
    }
    best.map(|(_, s)| s.to_string())
}

#[derive(Debug, Clone)]
struct FlatLayerRef {
    id: String,
    name: String,
    visible: bool,
}

fn collect_flat_layer_refs(nodes: &[Value], out: &mut Vec<FlatLayerRef>) {
    for n in nodes {
        let id = n.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let name = n.get("name").and_then(Value::as_str).unwrap_or("").to_string();
        let visible = n.get("visible").and_then(Value::as_bool).unwrap_or(true);
        if !id.is_empty() {
            out.push(FlatLayerRef { id, name, visible });
        }
        if let Some(ch) = n.get("children").and_then(Value::as_array) {
            collect_flat_layer_refs(ch, out);
        }
    }
}

/// Resolves a human/agent layer specifier (`layerId`, case-insensitive `layerName`, `"active"`, `"$activeLayer"`,
/// `"top"`, `"bottom"`, `"background"`, or omitted/None) into an exact worker `layerId`.
pub fn resolve_target_layer_id(
    snapshot: &Value,
    target: Option<&str>,
    active_layer_id: Option<&str>,
) -> Result<String, String> {
    let mut flat = Vec::new();
    if let Some(arr) = snapshot.get("layers").and_then(Value::as_array) {
        collect_flat_layer_refs(arr, &mut flat);
    }
    if flat.is_empty() {
        return Err("Active document has no layers.".into());
    }

    let raw = target.map(str::trim).unwrap_or("");
    if raw.is_empty() || raw.eq_ignore_ascii_case("active") || raw == "$activeLayer" {
        if let Some(aid) = active_layer_id {
            if flat.iter().any(|l| l.id == aid) {
                return Ok(aid.to_string());
            }
        }
        if let Some(vis) = flat.iter().find(|l| l.visible) {
            return Ok(vis.id.clone());
        }
        return Ok(flat[0].id.clone());
    }
    if raw.eq_ignore_ascii_case("top") || raw.eq_ignore_ascii_case("first") {
        return Ok(flat[0].id.clone());
    }
    if raw.eq_ignore_ascii_case("bottom") || raw.eq_ignore_ascii_case("last") {
        return Ok(flat[flat.len() - 1].id.clone());
    }
    if let Some(exact_id) = flat.iter().find(|l| l.id == raw) {
        return Ok(exact_id.id.clone());
    }
    if let Some(exact_name) = flat.iter().find(|l| l.name.eq_ignore_ascii_case(raw)) {
        return Ok(exact_name.id.clone());
    }
    if raw.eq_ignore_ascii_case("background") {
        return Ok(flat[flat.len() - 1].id.clone());
    }
    let lower = raw.to_ascii_lowercase();
    let partial: Vec<&FlatLayerRef> = flat
        .iter()
        .filter(|l| l.name.to_ascii_lowercase().contains(&lower))
        .collect();
    if partial.len() == 1 {
        return Ok(partial[0].id.clone());
    }
    let names: Vec<&str> = flat.iter().map(|l| l.name.as_str()).collect();
    let hint = suggest_closest_match(raw, &names)
        .map(|s| format!(" Did you mean '{s}'?"))
        .unwrap_or_default();
    let avail: Vec<String> = flat.iter().map(|l| format!("'{}' ({})", l.name, l.id)).collect();
    Err(format!(
        "Layer '{raw}' not found.{hint} Available layers: {}",
        avail.join(", ")
    ))
}

pub fn mcp_server_instructions() -> &'static str {
    "NeuralChroma Local MCP Server controls the live NeuralChroma image editor (GNU GIMP 3.2.8 engine, live GUI sync, full undo).\n\
     Creating or activating a document binds it to your MCP session. Pass document and incarnation to target a specific open document. Only edits recorded for your MCP session can be undone.\n\
     QUICKSTART FOR AGENTS:\n\
     1. Start with `neuralchroma_scene_graph` (fast JSON), `neuralchroma_list_documents` / `neuralchroma_activate_document`, or `neuralchroma_render_annotated` (Set-of-Mark PNG), OR call `neuralchroma_create_document` if no canvas is open.\n\
     2. Build native layered PSD/XCF artwork (NOT flat PNG cutouts!) using the full Photoshop/Illustrator toolset:\n\
        - Vector shapes (`neuralchroma_add_shape`: rect, rounded-rect, ellipse, line/arrow with x1/y1/x2/y2, polygon, polyline, arbitrary SVG Bezier `path`, rotation, linear/radial `fillGradient`, CAD `fillPattern`, dashed strokes)\n\
        - Native SVG-to-layers import (`neuralchroma_import_svg_as_layers`: converts `<g>` -> Layer Groups, `<path>/<rect>/<circle>` -> native vector shapes with gradients, `<text>` -> live editable text layers in one shot!)\n\
        - Non-destructive gradients, styles, paths, masks & adjustments (`neuralchroma_fill_gradient`, `neuralchroma_apply_layer_style`, `neuralchroma_add_adjustment_layer`, `neuralchroma_draw_path`, `neuralchroma_mask_from_selection`, `neuralchroma_apply_filter`, `neuralchroma_select_and_mask`)\n\
        - Hierarchy & typography (`neuralchroma_group_layers`, `neuralchroma_adjust_layer` with reorder/align/relativeTo/rotate/scale, `neuralchroma_add_text` with anchorX/anchorY/letterSpacing/lineSpacing/boxWidth/rotation, `neuralchroma_list_fonts`).\n\
     3. For layer targets use an exact layerId, a case-insensitive layer name, \"active\", \"$activeLayer\", \"top\", or \"bottom\". Only inside `neuralchroma_batch_execute`, use `$lastLayer` for the most recent layerId returned by a successful step in that batch.\n\
     4. Pass `\"returnPreview\": true` on any editing tool to receive the updated scene graph AND an inline PNG preview in the same turn.\n\
     5. Call `neuralchroma_describe_command` for native command schemas and Vision shortcuts. In `neuralchroma_batch_execute`, step data omits `snapshot` and `dirtyRegions`. Use `\"atomic\": true` to roll back undoable edits on failure.\n\
     6. To discover safe edits, set batchOnly to true in neuralchroma_describe_command and check mcp.atomic. Use layer.duplicate for shared Smart Object instances and smart.copy for independent contents. Inspect webSlices, layerComps and indexedColors before changing them.\n\
     7. Clipboard, packaging, video rendering and file pickers require interactive use. Security sandbox: direct host filesystem paths are blocked for external agents; transfer images cleanly via base64 (`neuralchroma_add_image_layer` / `neuralchroma_export_preview`)."
}

pub fn build_mcp_resources_list() -> Vec<Value> {
    vec![
        json!({
            "uri": "neuralchroma://canvas/scene-graph.json",
            "name": "Active Canvas Scene Graph",
            "description": "Compact live JSON hierarchy of layers, bounds, visibility, opacity, blend modes, filters, text, shapes, masks, and active selection.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "neuralchroma://canvas/preview.png",
            "name": "Active Canvas Live Preview (PNG)",
            "description": "Rendered preview image (max 1024px edge) of the active NeuralChroma canvas.",
            "mimeType": "image/png"
        }),
        json!({
            "uri": "neuralchroma://reference/commands.json",
            "name": "NeuralChroma Protocol v1 Command Reference",
            "description": "Searchable command reference for native editing and Vision, with batch permissions, rollback support and examples.",
            "mimeType": "application/json"
        }),
        json!({
            "uri": "neuralchroma://provenance.json",
            "name": "Document C2PA Edit & AI Provenance Ledger",
            "description": "Chronological non-destructive provenance log of human, Apple Vision, MCP, and external agent actions.",
            "mimeType": "application/json"
        }),
    ]
}

pub fn build_mcp_prompts_list() -> Vec<Value> {
    vec![
        json!({
            "name": "design_youtube_thumbnail",
            "description": "Design a punchy 1280x720 YouTube thumbnail with high-contrast subject isolation, accent shape badge, and bold headline text.",
            "arguments": [
                { "name": "title", "description": "Short 2-4 word headline text", "required": true },
                { "name": "accentColor", "description": "Accent hex color (e.g. #ff3b30 or #facc15)", "required": false }
            ]
        }),
        json!({
            "name": "retouch_portrait",
            "description": "Non-destructive portrait polish: subtle exposure lift, gentle color balance warmth, crisp micro-sharpening, and optical vignette.",
            "arguments": [
                { "name": "intensity", "description": "subtle | balanced | editorial", "required": false }
            ]
        }),
        json!({
            "name": "cinematic_color_grade",
            "description": "Apply a filmic color grade using non-destructive GEGL exposure, color-balance, levels, and vignette filters.",
            "arguments": [
                { "name": "mood", "description": "teal-orange | noir | golden-hour | moody-blue", "required": false }
            ]
        }),
        json!({
            "name": "clean_product_shot",
            "description": "Lift the main product subject onto a clean studio backdrop with subtle drop shadow and crisp edge detail.",
            "arguments": [
                { "name": "backgroundHex", "description": "Studio backdrop hex color (default #f5f5f7)", "required": false }
            ]
        }),
        json!({
            "name": "social_promo_banner",
            "description": "Create a crisp social media promo graphic with headline, subheadline, accent pill shape, and live visual verification.",
            "arguments": [
                { "name": "headline", "description": "Primary announcement headline", "required": true },
                { "name": "subheadline", "description": "Supporting tagline", "required": false },
                { "name": "aspectRatio", "description": "16:9 | 1:1 | 9:16 (default 16:9)", "required": false }
            ]
        }),
    ]
}

pub fn get_mcp_prompt(name: &str, args: &Value) -> Result<Value, String> {
    let arg_str = |k: &str, def: &str| -> String {
        args.get(k)
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(def)
            .to_string()
    };
    let (desc, text) = match name {
        "design_youtube_thumbnail" => {
            let title = arg_str("title", "BIG LAUNCH");
            let accent = arg_str("accentColor", "#facc15");
            (
                "YouTube Thumbnail Designer",
                format!(
                    "Design a bold 1280x720 YouTube thumbnail in NeuralChroma for title \"{title}\" using accent color {accent}.\n\
                     Steps:\n\
                     1. Inspect the active canvas via `neuralchroma_scene_graph` (or call `neuralchroma_create_document` at 1280x720 if none is open).\n\
                     2. Enhance contrast and saturation slightly on the photo layer via `neuralchroma_apply_filter` (`gegl:exposure`, `gegl:saturation`).\n\
                     3. Add a bold rounded badge via `neuralchroma_add_shape` (kind `rounded-rect`, fillHex `{accent}`) and crisp bold headline text via `neuralchroma_add_text` (`{title}`, fontSize 96+).\n\
                     4. Add a subtle `gegl:dropshadow` filter on the headline layer for instant readability.\n\
                     5. Pass `returnPreview: true` on the final step and verify layout balance visually."
                ),
            )
        }
        "retouch_portrait" => {
            let intensity = arg_str("intensity", "balanced");
            (
                "Non-Destructive Portrait Retouch",
                format!(
                    "Retouch the portrait on the active NeuralChroma canvas with `{intensity}` intensity (100% non-destructive).\n\
                     Steps:\n\
                     1. Call `neuralchroma_scene_graph` and `neuralchroma_sample_and_histogram` (`includeHistogram: true`) to check exposure.\n\
                     2. Apply gentle `gegl:exposure`, warm midtone `gimp:color-balance`, subtle `gegl:unsharp-mask` (std-dev 1.4, scale 0.45), and soft `gegl:vignette` via `neuralchroma_apply_filter`.\n\
                     3. Return a visual preview (`returnPreview: true`) and confirm natural skin tones."
                ),
            )
        }
        "cinematic_color_grade" => {
            let mood = arg_str("mood", "teal-orange");
            (
                "Cinematic Color Grade",
                format!(
                    "Apply a non-destructive `{mood}` cinematic film color grade to the active canvas in NeuralChroma.\n\
                     Steps:\n\
                     1. Inspect the canvas with `neuralchroma_render_annotated`.\n\
                     2. Stack `gimp:color-balance` (cool shadows, warm highlights for teal-orange, or tailored to `{mood}`), `gegl:levels` for filmic black lift, and `gegl:vignette` via `neuralchroma_apply_filter`.\n\
                     3. Verify the result with `returnPreview: true`."
                ),
            )
        }
        "clean_product_shot" => {
            let bg = arg_str("backgroundHex", "#f5f5f7");
            (
                "Clean Studio Product Shot",
                format!(
                    "Transform the active photo into a clean studio product shot on backdrop {bg}.\n\
                     Steps:\n\
                     1. Run `neuralchroma_select_and_mask` (`mode: \"subject\"`) to isolate the hero product non-destructively.\n\
                     2. Add a clean backdrop shape layer (`neuralchroma_add_shape` with fillHex `{bg}`) and arrange it below the product layer if needed.\n\
                     3. Apply a soft `gegl:dropshadow` and crisp `gegl:unsharp-mask` to the product layer, returning a preview (`returnPreview: true`)."
                ),
            )
        }
        "social_promo_banner" => {
            let headline = arg_str("headline", "Introducing v1.3");
            let sub = arg_str("subheadline", "Built for creators & AI agents");
            let aspect = arg_str("aspectRatio", "16:9");
            let (w, h) = match aspect.as_str() {
                "1:1" => (1080, 1080),
                "9:16" => (1080, 1920),
                _ => (1600, 900),
            };
            (
                "Social Promo Banner",
                format!(
                    "Create a {w}x{h} ({aspect}) promo banner in NeuralChroma.\n\
                     1. Call `neuralchroma_create_document` ({w}x{h}, background `#0b0f19`, name `Promo Banner`).\n\
                     2. Add layered geometric accent shapes (`neuralchroma_add_shape`), bold headline \"{headline}\" (`neuralchroma_add_text`), and subheadline \"{sub}\".\n\
                     3. Request `returnPreview: true` on the final call and refine spacing if anything overlaps."
                ),
            )
        }
        other => {
            let names = [
                "design_youtube_thumbnail",
                "retouch_portrait",
                "cinematic_color_grade",
                "clean_product_shot",
                "social_promo_banner",
            ];
            let hint = suggest_closest_match(other, &names)
                .map(|s| format!(" Did you mean '{s}'?"))
                .unwrap_or_default();
            return Err(format!("Unknown prompt '{other}'.{hint}"));
        }
    };
    Ok(json!({
        "description": desc,
        "messages": [
            {
                "role": "user",
                "content": { "type": "text", "text": text }
            }
        ]
    }))
}

pub fn describe_protocol_commands(query: Option<&str>) -> Value {
    crate::command_schemas::describe_protocol_commands(query)
}

pub fn build_mcp_tools_list(skills: &[SavedAgentSkill]) -> Vec<Value> {
    let mut tools = vec![
        // --- Document Management Tools ---
        json!({
            "name": "neuralchroma_create_document",
            "description": "Creates a new canvas document in NeuralChroma and opens it live in the desktop UI (no pre-existing open document needed).",
            "inputSchema": {
                "type": "object",
                "required": ["width", "height"],
                "properties": {
                    "width": { "type": "integer", "minimum": 1, "maximum": 32768 },
                    "height": { "type": "integer", "minimum": 1, "maximum": 32768 },
                    "name": { "type": "string", "default": "Untitled.xcf" },
                    "background": { "type": "string", "default": "transparent", "description": "'transparent', 'white', 'black', or '#rrggbb'" },
                    "precision": { "type": "string", "enum": ["u8-non-linear", "u16-non-linear", "u16-linear", "half-linear", "float-linear"], "default": "u8-non-linear" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_list_documents",
            "description": "Lists all open documents in the NeuralChroma session (document ID, incarnation, name, dimensions, layerCount, and which document is currently active).",
            "inputSchema": { "type": "object", "properties": {} }
        }),
        json!({
            "name": "neuralchroma_activate_document",
            "description": "Switches the active document targeted by MCP tools and focuses its tab in the NeuralChroma UI. Accepts an exact document ID (e.g. 'doc-1') or a unique case-insensitive name. A partial name is accepted only when no exact name matches.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "document": { "type": "string", "description": "Document ID (e.g. 'doc-1') or document name" },
                    "name": { "type": "string", "description": "Alias for matching a document by name" }
                }
            }
        }),
        // --- Native Vector, Typography & SVG-to-Layers Authoring Tools ---
        json!({
            "name": "neuralchroma_add_text",
            "description": "Adds a live, editable vector text layer with full typography controls (font, size, letterSpacing, lineSpacing, boxWidth wrapping, anchorX/anchorY alignment, rotation, parentGroup, opacity, blendMode).",
            "inputSchema": {
                "type": "object",
                "required": ["text"],
                "properties": {
                    "text": { "type": "string", "description": "Text string to render" },
                    "x": { "type": "integer", "default": 64, "description": "Anchor X coordinate in canvas pixels" },
                    "y": { "type": "integer", "default": 64, "description": "Anchor Y coordinate in canvas pixels" },
                    "anchorX": { "type": "string", "enum": ["left", "center", "right"], "default": "left", "description": "Horizontal alignment of text box relative to x" },
                    "anchorY": { "type": "string", "enum": ["top", "middle", "bottom", "baseline"], "default": "top", "description": "Vertical alignment of text box relative to y" },
                    "font": { "type": "string", "description": "Font family (call neuralchroma_list_fonts to inspect installed fonts)" },
                    "fontSize": { "type": "number", "default": 64 },
                    "colorHex": { "type": "string", "default": "#ffffff" },
                    "justify": { "type": "string", "enum": ["left", "center", "right", "fill"], "default": "left" },
                    "letterSpacing": { "type": "number", "description": "Tracking / letter spacing adjustment in pixels" },
                    "lineSpacing": { "type": "number", "description": "Leading / line spacing adjustment in pixels" },
                    "boxWidth": { "type": "number", "description": "Fixed text wrapping width in pixels (auto-enables fixed box mode)" },
                    "boxHeight": { "type": "number", "description": "Optional fixed text box height in pixels" },
                    "rotation": { "type": "number", "minimum": -360, "maximum": 360, "description": "Clockwise rotation in degrees (e.g. -90 for vertical diagram axis labels)" },
                    "name": { "type": "string" },
                    "parentGroup": { "type": "string", "description": "Optional parent Layer Group name or layerId" },
                    "position": { "type": "integer", "description": "Optional stack index inside parent (0 = top)" },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
                    "blendMode": { "type": "string" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_list_fonts",
            "description": "Lists installed system/Pango font families usable in neuralchroma_add_text (optionally filtered by substring).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filter": { "type": "string", "description": "Optional case-insensitive substring filter (e.g. 'helv', 'mono', 'inter', 'sans')" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 120 }
                }
            }
        }),
        json!({
            "name": "neuralchroma_add_shape",
            "description": "Draws a crisp parametric vector shape layer: rect, rounded-rect, ellipse, line/arrow (supports explicit x1/y1/x2/y2), polygon, polyline, or arbitrary SVG Bezier/arc path (`svgPath`), with rotation, multi-stop linear/radial `fillGradient`, CAD hatch/grid `fillPattern`, dashed strokes, lineCap/lineJoin, independent fillOpacity/strokeOpacity, and parentGroup.",
            "inputSchema": {
                "type": "object",
                "required": ["kind"],
                "properties": {
                    "kind": { "type": "string", "enum": ["rect", "rounded-rect", "ellipse", "line", "arrow", "polygon", "polyline", "path"] },
                    "x": { "type": "number", "description": "Left X (required for rect, rounded-rect, ellipse; optional for line/arrow when x1/y1/x2/y2 provided)" },
                    "y": { "type": "number" },
                    "width": { "type": "number" },
                    "height": { "type": "number" },
                    "x1": { "type": "number", "description": "Explicit start X for line or arrow" },
                    "y1": { "type": "number", "description": "Explicit start Y for line or arrow" },
                    "x2": { "type": "number", "description": "Explicit end X for line or arrow" },
                    "y2": { "type": "number", "description": "Explicit end Y for line or arrow" },
                    "points": { "type": "array", "description": "Vertex array [[x,y], ...] or [{x,y}, ...] for polygon or polyline" },
                    "closed": { "type": "boolean", "description": "Close polygon/polyline path (default true for polygon, false for polyline)" },
                    "svgPath": { "type": "string", "description": "Full SVG 1.1 path d-string (M/m/L/l/H/h/V/v/C/c/S/s/Q/q/T/t/A/a/Z) for kind='path'" },
                    "fillRule": { "type": "string", "enum": ["nonzero", "evenodd"], "default": "nonzero" },
                    "rotation": { "type": "number", "minimum": -360, "maximum": 360, "description": "Clockwise rotation in degrees" },
                    "pivotX": { "type": "number", "description": "Optional rotation pivot X (defaults to shape center)" },
                    "pivotY": { "type": "number", "description": "Optional rotation pivot Y (defaults to shape center)" },
                    "fillHex": { "type": "string", "default": "#5ea3ff" },
                    "fillOpacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 1.0 },
                    "fillEnabled": { "type": "boolean" },
                    "fillGradient": {
                        "type": "object",
                        "description": "Linear or radial multi-stop gradient fill",
                        "properties": {
                            "type": { "type": "string", "enum": ["linear", "radial"], "default": "linear" },
                            "angle": { "type": "number", "description": "CSS linear gradient angle in degrees (0=up, 90=right, 135=diag)" },
                            "x1": { "type": "number" }, "y1": { "type": "number" }, "x2": { "type": "number" }, "y2": { "type": "number" },
                            "cx": { "type": "number" }, "cy": { "type": "number" }, "r": { "type": "number" }, "fx": { "type": "number" }, "fy": { "type": "number" },
                            "units": { "type": "string", "enum": ["objectBoundingBox", "userSpaceOnUse"], "default": "objectBoundingBox" },
                            "stops": {
                                "type": "array",
                                "items": {
                                    "type": "object",
                                    "required": ["offset", "color"],
                                    "properties": {
                                        "offset": { "type": "number", "minimum": 0, "maximum": 1 },
                                        "color": { "type": "string" },
                                        "opacity": { "type": "number", "minimum": 0, "maximum": 1 }
                                    }
                                }
                            }
                        }
                    },
                    "fillPattern": {
                        "type": "object",
                        "description": "Technical/CAD hatching or dot/grid fill pattern",
                        "properties": {
                            "kind": { "type": "string", "enum": ["hatch", "crosshatch", "dots", "grid"], "default": "hatch" },
                            "color": { "type": "string", "default": "#334155" },
                            "backgroundHex": { "type": "string", "description": "Optional solid base color under pattern" },
                            "spacing": { "type": "number", "default": 10 },
                            "lineWidth": { "type": "number", "default": 1.5 },
                            "angle": { "type": "number", "default": 45 },
                            "opacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 0.8 }
                        }
                    },
                    "strokeHex": { "type": "string", "default": "#ffffff" },
                    "strokeOpacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 1.0 },
                    "strokeEnabled": { "type": "boolean" },
                    "strokeWidth": { "type": "number", "default": 4 },
                    "dashArray": { "type": "array", "items": { "type": "number" }, "description": "Dash pattern in px, e.g. [12, 6, 3, 6] for centerlines or [6, 4] for hidden lines" },
                    "dashOffset": { "type": "number", "default": 0 },
                    "lineCap": { "type": "string", "enum": ["butt", "round", "square"], "default": "round" },
                    "lineJoin": { "type": "string", "enum": ["miter", "round", "bevel"], "default": "round" },
                    "miterLimit": { "type": "number", "default": 10 },
                    "cornerRadius": { "type": "number", "default": 18 },
                    "name": { "type": "string" },
                    "parentGroup": { "type": "string", "description": "Optional parent Layer Group name or layerId" },
                    "position": { "type": "integer" },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
                    "blendMode": { "type": "string" },
                    "clipToBelow": { "type": "boolean" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_fill_gradient",
            "description": "Paints a smooth linear, radial, bilinear, or conical multi-stop gradient onto an existing raster layer, directly onto a layer mask (`target: 'mask'`), or onto a brand-new (optionally clipped) shading/lighting layer (`createLayer: true`).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "layer": { "type": "string", "description": "Target layer name, layerId, or 'active' (used when createLayer=false, or as clip/position anchor when createLayer=true)" },
                    "createLayer": { "type": "boolean", "default": false, "description": "If true, creates a new transparent raster layer and paints the gradient onto it" },
                    "name": { "type": "string", "default": "Gradient Fill", "description": "Name of the new layer when createLayer=true" },
                    "parentGroup": { "type": "string", "description": "Optional parent group when createLayer=true" },
                    "clipToBelow": { "type": "boolean", "default": false, "description": "If true (with createLayer=true), clips the gradient layer to the base shape below it" },
                    "blendMode": { "type": "string", "description": "Optional blend mode for the new/target layer (e.g. 'multiply', 'screen', 'overlay', 'softlight')" },
                    "target": { "type": "string", "enum": ["layer", "mask"], "default": "layer", "description": "'mask' draws the gradient onto the layer's mask (auto-creating a white mask if absent)" },
                    "shape": { "type": "string", "enum": ["linear", "radial", "bilinear", "conical"], "default": "linear" },
                    "startX": { "type": "number" },
                    "startY": { "type": "number" },
                    "endX": { "type": "number" },
                    "endY": { "type": "number" },
                    "angle": { "type": "number", "description": "Optional gradient angle in degrees (used automatically when startX/endX are omitted)" },
                    "fgHex": { "type": "string", "default": "#ffffff", "description": "Start color when stops[] is omitted" },
                    "bgHex": { "type": "string", "default": "#000000", "description": "End color when stops[] is omitted" },
                    "mode": { "type": "string", "enum": ["fg-bg", "fg-transparent"], "default": "fg-bg" },
                    "stops": {
                        "type": "array",
                        "description": "2+ multi-stop color entries [{ offset: 0..1, color: '#rrggbb', opacity?: 0..1 }]",
                        "items": {
                            "type": "object",
                            "required": ["offset", "color"],
                            "properties": {
                                "offset": { "type": "number", "minimum": 0, "maximum": 1 },
                                "color": { "type": "string" },
                                "opacity": { "type": "number", "minimum": 0, "maximum": 1 }
                            }
                        }
                    },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 1.0 },
                    "reverse": { "type": "boolean", "default": false },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_apply_layer_style",
            "description": "Applies Photoshop-grade non-destructive Layer Styles (dropShadow, innerShadow, outerGlow, innerGlow, bevel, stroke, colorOverlay, gradientOverlay) to any raster, text, or vector shape layer.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "layer": { "type": "string", "description": "Target layer name, layerId, or 'active'" },
                    "globalLightAngle": { "type": "number", "default": 135 },
                    "dropShadow": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "opacity": { "type": "number" }, "blur": { "type": "number" }, "distance": { "type": "number" }, "angle": { "type": "number" } } },
                    "innerShadow": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "opacity": { "type": "number" }, "blur": { "type": "number" }, "distance": { "type": "number" }, "angle": { "type": "number" } } },
                    "outerGlow": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "opacity": { "type": "number" }, "radius": { "type": "number" } } },
                    "innerGlow": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "opacity": { "type": "number" }, "radius": { "type": "number" } } },
                    "bevel": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "size": { "type": "number" }, "opacity": { "type": "number" }, "angle": { "type": "number" } } },
                    "stroke": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "size": { "type": "number" }, "opacity": { "type": "number" }, "position": { "type": "string", "enum": ["outside", "inside", "center"] } } },
                    "colorOverlay": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "color": { "type": "string" }, "opacity": { "type": "number" } } },
                    "gradientOverlay": { "type": "object", "properties": { "enabled": { "type": "boolean", "default": true }, "startColor": { "type": "string" }, "endColor": { "type": "string" }, "opacity": { "type": "number" }, "angle": { "type": "number" } } },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_add_adjustment_layer",
            "description": "Creates an independent, non-destructive, clippable Adjustment Layer (curves, levels, exposure, hue-saturation, color-balance, brightness-contrast, bw-mono, vibrance, invert, color-temperature) with built-in white mask and optional initial filter properties.",
            "inputSchema": {
                "type": "object",
                "required": ["kind"],
                "properties": {
                    "kind": { "type": "string", "enum": ["curves", "levels", "hue-saturation", "color-balance", "brightness-contrast", "exposure", "bw-mono", "vibrance", "invert", "color-temperature"] },
                    "name": { "type": "string" },
                    "clipToBelow": { "type": "boolean", "default": false },
                    "afterLayer": { "type": "string", "description": "Insert directly above this layer name or layerId (defaults to top or active when clipToBelow=true)" },
                    "parentGroup": { "type": "string", "description": "Optional parent Layer Group name or layerId" },
                    "position": { "type": "integer" },
                    "properties": { "type": "object", "description": "Optional initial GEGL/GIMP adjustment parameters applied immediately (e.g. { \"exposure\": 0.35 } or { \"hue\": 15, \"chroma\": 12 })" },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
                    "blendMode": { "type": "string" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_draw_path",
            "description": "Creates a native cubic Bezier vector path (`points[]` with optional handleIn/handleOut) or SVG path (`svgPath`), and optionally strokes it, fills it, converts it to a selection, or applies it as a crisp vector-derived layer mask.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "default": "Vector Path" },
                    "closed": { "type": "boolean", "default": false },
                    "points": {
                        "type": "array",
                        "description": "Cubic Bezier anchor points [{ x, y, handleInX?, handleInY?, handleOutX?, handleOutY? }]",
                        "items": {
                            "type": "object",
                            "required": ["x", "y"],
                            "properties": {
                                "x": { "type": "number" }, "y": { "type": "number" },
                                "handleInX": { "type": "number" }, "handleInY": { "type": "number" },
                                "handleOutX": { "type": "number" }, "handleOutY": { "type": "number" }
                            }
                        }
                    },
                    "svgPath": { "type": "string", "description": "Alternative SVG 1.1 path d-string (renders natively as vector shape or converts to selection/mask)" },
                    "stroke": {
                        "type": "object",
                        "description": "Optional stroke action on a target or newly created layer",
                        "properties": {
                            "layer": { "type": "string" },
                            "createLayer": { "type": "boolean", "default": false },
                            "name": { "type": "string" },
                            "parentGroup": { "type": "string" },
                            "colorHex": { "type": "string", "default": "#ffffff" },
                            "lineWidth": { "type": "number", "default": 2.5 },
                            "dashArray": { "type": "array", "items": { "type": "number" } },
                            "lineCap": { "type": "string", "enum": ["butt", "round", "square"] },
                            "lineJoin": { "type": "string", "enum": ["miter", "round", "bevel"] }
                        }
                    },
                    "fill": {
                        "type": "object",
                        "description": "Optional fill action on a target or newly created layer",
                        "properties": {
                            "layer": { "type": "string" },
                            "createLayer": { "type": "boolean", "default": false },
                            "name": { "type": "string" },
                            "parentGroup": { "type": "string" },
                            "fillHex": { "type": "string", "default": "#5ea3ff" },
                            "fillGradient": { "type": "object" },
                            "opacity": { "type": "number", "minimum": 0, "maximum": 1, "default": 1.0 }
                        }
                    },
                    "toSelection": { "type": "string", "enum": ["replace", "add", "subtract", "intersect"], "description": "Convert path to canvas selection" },
                    "applyAsMaskOnLayer": { "type": "string", "description": "Apply path silhouette as a layer mask on this layer name or layerId" },
                    "invertMask": { "type": "boolean", "default": false },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_mask_from_selection",
            "description": "Applies the current canvas selection as a non-destructive layer mask on the target layer (with optional feather, invert, replace existing mask, and clearSelection).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "layer": { "type": "string", "description": "Target layer name, layerId, or 'active'" },
                    "invert": { "type": "boolean", "default": false, "description": "If true, masks out the selection instead of keeping it" },
                    "feather": { "type": "number", "minimum": 0, "default": 0, "description": "Optional selection feather radius in px before creating the mask" },
                    "replace": { "type": "boolean", "default": true, "description": "Replace existing layer mask if present" },
                    "clearSelection": { "type": "boolean", "default": false, "description": "Deselect after applying the mask" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_group_layers",
            "description": "Groups one or more existing layers into a named Layer Group (Photoshop Cmd+G). Accepts friendly layer names or layerIds.",
            "inputSchema": {
                "type": "object",
                "required": ["layers"],
                "properties": {
                    "layers": { "type": "array", "items": { "type": "string" }, "minItems": 1, "description": "Layer names or layerIds to group" },
                    "name": { "type": "string", "default": "Group", "description": "Name for the new Layer Group" },
                    "parentGroup": { "type": "string", "description": "Optional parent group to nest this new group inside" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_import_svg_as_layers",
            "description": "Parses an SVG document natively into editable NeuralChroma/GIMP layers in one atomic call: `<g>` -> native Layer Groups, `<path>/<rect>/<circle>/<ellipse>/<line>/<polygon>/<polyline>` -> native vector shape layers (preserving `<linearGradient>`/`<radialGradient>`, dashes, opacity, and transforms), and `<text>` -> live editable GIMP text layers! Ideal for technical diagrams, UI comps, logos, and complex multi-part artwork without PNG cutouts.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "svg": { "type": "string", "description": "Raw SVG XML markup string (<svg ...>...</svg>)" },
                    "svgBase64": { "type": "string", "description": "Optional base64-encoded SVG XML alternative" },
                    "parentGroup": { "type": "string", "description": "Optional existing Layer Group to place imported layers into" },
                    "rootGroupName": { "type": "string", "description": "Optional wrapper Layer Group name for the imported SVG tree" },
                    "offsetX": { "type": "number", "default": 0 },
                    "offsetY": { "type": "number", "default": 0 },
                    "scale": { "type": "number", "description": "Uniform scale factor (ignored if fitToCanvas=true)" },
                    "fitToCanvas": { "type": "boolean", "default": false, "description": "Automatically scale & center the SVG viewBox to fit inside the active canvas" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_add_image_layer",
            "description": "Adds a new raster image layer from a base64-encoded PNG/JPEG/WebP payload (sandboxed — zero arbitrary host filesystem reads). Supports parentGroup, position, opacity, blendMode, and clipToBelow.",
            "inputSchema": {
                "type": "object",
                "required": ["imageBase64"],
                "properties": {
                    "imageBase64": { "type": "string", "description": "Base64-encoded PNG/JPEG/WebP bytes (data URI prefix allowed)" },
                    "name": { "type": "string", "default": "Agent Image Layer" },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "parentGroup": { "type": "string", "description": "Optional parent Layer Group name or layerId" },
                    "position": { "type": "integer" },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
                    "blendMode": { "type": "string" },
                    "clipToBelow": { "type": "boolean" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_apply_filter",
            "description": "Attaches a non-destructive GEGL/GIMP live filter (blur, exposure, levels, color-balance, unsharp-mask, dropshadow, vignette, saturation, etc.) to a layer by name, ID, or 'active'.",
            "inputSchema": {
                "type": "object",
                "required": ["operation"],
                "properties": {
                    "layer": { "type": "string", "description": "Layer name, layerId, 'active', 'top', or 'bottom' (defaults to active layer)" },
                    "operation": {
                        "type": "string",
                        "enum": [
                            "gegl:gaussian-blur",
                            "gegl:exposure",
                            "gegl:levels",
                            "gegl:hue-chroma",
                            "gegl:unsharp-mask",
                            "gegl:dropshadow",
                            "gegl:vignette",
                            "gegl:brightness-contrast",
                            "gegl:saturation",
                            "gimp:color-balance",
                            "gimp:curves"
                        ]
                    },
                    "name": { "type": "string", "description": "Human-readable filter label" },
                    "properties": { "type": "object", "description": "GEGL operation parameters (e.g. { \"std-dev-x\": 6, \"std-dev-y\": 6 } or { \"exposure\": 0.5 })" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_adjust_layer",
            "description": "Modifies a layer in one call: opacity, blendMode, visible, clipped/clipToBelow, move (dx/dy), align (relative to canvas or another layer via relativeTo), alignCenter, rotateDeg, scaleX/scaleY, hierarchy reorder (parentGroup, moveAbove, moveBelow, moveToIndex), rename, duplicate, mergeDown, or delete.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "layer": { "type": "string", "description": "Layer name, layerId, 'active', 'top', or 'bottom' (defaults to active layer)" },
                    "opacity": { "type": "number", "minimum": 0, "maximum": 1 },
                    "blendMode": { "type": "string", "description": "e.g. 'normal', 'multiply', 'screen', 'overlay', 'softlight', 'hardlight'" },
                    "visible": { "type": "boolean" },
                    "clipped": { "type": "boolean" },
                    "clipToBelow": { "type": "boolean", "description": "Alias for 'clipped'" },
                    "dx": { "type": "integer" },
                    "dy": { "type": "integer" },
                    "alignCenter": { "type": "boolean" },
                    "align": { "type": "string", "enum": ["left", "centerH", "right", "top", "centerV", "bottom", "distributeH", "distributeV"], "description": "Align relative to canvas or relativeTo layer" },
                    "relativeTo": { "type": "string", "description": "Reference layer name or layerId for 'align'" },
                    "rotateDeg": { "type": "number", "minimum": -360, "maximum": 360 },
                    "scaleX": { "type": "number", "minimum": 0.05, "maximum": 10 },
                    "scaleY": { "type": "number", "minimum": 0.05, "maximum": 10 },
                    "parentGroup": { "type": ["string", "null"], "description": "Move layer into this group (name or layerId), or null for document root" },
                    "moveToIndex": { "type": "integer", "minimum": 0, "description": "Target stack index inside parent (0 = top)" },
                    "moveAbove": { "type": "string", "description": "Move layer directly above this layer name or layerId" },
                    "moveBelow": { "type": "string", "description": "Move layer directly below this layer name or layerId" },
                    "rename": { "type": "string" },
                    "duplicate": { "type": "boolean" },
                    "mergeDown": { "type": "boolean" },
                    "delete": { "type": "boolean" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_select_and_mask",
            "description": "Creates selections (rect, ellipse, lasso, from-layer-alpha, all, clear, invert) or AI neural masks (subject, sky, background) in one ergonomic call.",
            "inputSchema": {
                "type": "object",
                "required": ["mode"],
                "properties": {
                    "mode": { "type": "string", "enum": ["rect", "ellipse", "lasso", "from-layer-alpha", "all", "clear", "invert", "subject", "sky", "background"] },
                    "layer": { "type": "string", "description": "Target layer name, layerId, or 'active' (for from-layer-alpha/subject/sky/background)" },
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "width": { "type": "integer" },
                    "height": { "type": "integer" },
                    "points": { "type": "array", "description": "Polygon vertices [{x,y}] or [[x,y]] for mode='lasso'" },
                    "feather": { "type": "number", "default": 0 },
                    "invertMask": { "type": "boolean", "default": false },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_undo_redo",
            "description": "Undoes or redoes 1..20 history steps on the active document. Undo is limited to edits recorded for this MCP session and stops at designer edits.",
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["undo", "redo"] },
                    "steps": { "type": "integer", "minimum": 1, "maximum": 20, "default": 1 },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_sample_and_histogram",
            "description": "Samples exact pixel color at (x, y) and/or fetches the RGB + Value histogram of the canvas.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "x": { "type": "integer" },
                    "y": { "type": "integer" },
                    "radius": { "type": "integer", "default": 1 },
                    "includeHistogram": { "type": "boolean", "default": true },
                    "bins": { "type": "integer", "default": 64 }
                }
            }
        }),
        json!({
            "name": "neuralchroma_describe_command",
            "description": "Search worker commands and Vision shortcuts by menu term or command ID. Includes argument schemas, examples, batch access and atomic rollback support. Try 'shared smart object', 'ABR', 'web slices' or 'indexed color'.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search by command, category, menu terms or argument names" },
                    "batchOnly": { "type": "boolean", "default": false, "description": "Only return commands usable in a document batch" }
                }
            }
        }),
        json!({
            "name": "neuralchroma_export_preview",
            "description": "Renders and returns the active canvas as an inline PNG or JPEG image (sandboxed — zero arbitrary host filesystem writes).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "format": { "type": "string", "enum": ["png", "jpeg"], "default": "png" },
                    "maxEdge": { "type": "integer", "minimum": 128, "maximum": 2048, "default": 1280 },
                    "quality": { "type": "integer", "minimum": 40, "maximum": 100, "default": 90 }
                }
            }
        }),
        // --- Core Inspection, Batch, Visual Diff & Vision Power Tools ---
        json!({
            "name": "neuralchroma_scene_graph",
            "description": "Returns a compact JSON scene graph of the active NeuralChroma document (layers, bounds, text, filters, masks, selection, precision, color profile).",
            "inputSchema": { "type": "object", "properties": { "document": { "type": "string" } } }
        }),
        json!({
            "name": "neuralchroma_render_annotated",
            "description": "Renders a Set-of-Mark annotated preview PNG of the active canvas with numbered layer bounding boxes so Vision-LLMs see exact layer IDs and layout.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "maxEdge": { "type": "integer", "default": 1024 },
                    "annotateLayers": { "type": "boolean", "default": true }
                }
            }
        }),
        json!({
            "name": "neuralchroma_batch_execute",
            "description": "Executes ordered commands on one open document. Create documents separately with neuralchroma_create_document. Step data omits snapshot and dirtyRegions. Use $lastLayer and $lastPath for the most recent layerId and pathId returned in this batch. Supports layer names, active, atomic rollback of undoable edits, and optional preview.",
            "inputSchema": {
                "type": "object",
                "required": ["steps"],
                "properties": {
                    "steps": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["command"],
                            "properties": {
                                "command": { "type": "string" },
                                "arguments": { "type": "object" },
                                "label": { "type": "string" }
                            }
                        }
                    },
                    "atomic": { "type": "boolean", "default": false, "description": "If true, automatically rolls back earlier steps if any step fails" },
                    "returnPreview": { "type": "boolean", "default": false, "description": "If true, attaches a rendered preview PNG of the resulting canvas" }
                }
            }
        }),
        json!({
            "name": "neuralchroma_visual_diff",
            "description": "Executes a batch of edits and returns a side-by-side Before|After PNG composite plus exact changed-pixel % and changed bounding box for visual self-verification.",
            "inputSchema": {
                "type": "object",
                "required": ["steps"],
                "properties": { "steps": { "type": "array" } }
            }
        }),
        json!({
            "name": "neuralchroma_list_commands",
            "description": "Lists the live worker registry, effects, required grants, MCP access and atomic rollback policy. Use neuralchroma_describe_command for arguments and examples.",
            "inputSchema": { "type": "object", "properties": {
                "batchOnly": { "type":"boolean", "default":false, "description":"Only return native commands usable in a document batch" }
            } }
        }),
        json!({
            "name": "neuralchroma_vision_action",
            "description": "Runs local image processing on a layer (lift-subject, select-sky, auto-enhance, super-res). Accepts layer name, layerId, or 'active'.",
            "inputSchema": {
                "type": "object",
                "required": ["action"],
                "properties": {
                    "layer": { "type": "string", "description": "Layer name, layerId, or 'active' (defaults to active layer)" },
                    "layerId": { "type": "string", "description": "Alias for 'layer'" },
                    "action": { "type": "string", "enum": ["lift-subject", "select-sky", "auto-enhance", "super-res"] },
                    "scale": { "type": "number" },
                    "invertMask": { "type": "boolean" },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_semantic_mask",
            "description": "Creates a crisp foreground matte restricted to a Vision-LLM normalized bounding box [x, y, width, height] in 0..1 coordinates to isolate a specific named object.",
            "inputSchema": {
                "type": "object",
                "required": ["box"],
                "properties": {
                    "layer": { "type": "string", "description": "Layer name, layerId, or 'active' (defaults to active layer)" },
                    "layerId": { "type": "string", "description": "Alias for 'layer'" },
                    "box": { "type": "array", "items": { "type": "number" }, "minItems": 4, "maxItems": 4 },
                    "feather": { "type": "number", "default": 2.0 },
                    "returnPreview": { "type": "boolean", "default": false }
                }
            }
        }),
        json!({
            "name": "neuralchroma_provenance_report",
            "description": "Returns the C2PA-style non-destructive edit and AI provenance ledger for the active document.",
            "inputSchema": { "type": "object", "properties": {} }
        }),
    ];

    // Dynamically expose every user-recorded reusable Macro Skill as a first-class MCP tool!
    for sk in skills {
        tools.push(json!({
            "name": format!("skill_{}", sk.id),
            "description": format!("Reusable NeuralChroma Skill '{}': {} ({} steps)", sk.name, sk.description, sk.steps.len()),
            "inputSchema": { "type": "object", "properties": { "returnPreview": { "type": "boolean", "default": false } } }
        }));
    }
    for tool in &mut tools {
        let name = tool["name"].as_str().unwrap_or_default();
        if matches!(name, "neuralchroma_create_document" | "neuralchroma_list_documents"
            | "neuralchroma_list_fonts" | "neuralchroma_describe_command" | "neuralchroma_list_commands") {
            continue;
        }
        let props = &mut tool["inputSchema"]["properties"];
        if props.get("document").is_none() {
            props["document"] = json!({"type":"string","description":"Exact open document ID or unique, full case-insensitive filename. Defaults to this MCP session’s document."});
        }
        props["incarnation"] = json!({"type":"integer","minimum":1,"description":"Reject stale document incarnations."});
    }
    tools
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn loopback_authority(authority: &str, require_port: bool) -> bool {
    let bare = |host: &str| matches!(host, "127.0.0.1" | "[::1]") || host.eq_ignore_ascii_case("localhost");
    if !require_port && bare(authority) {
        return true;
    }
    authority.rsplit_once(':').is_some_and(|(host, port)| {
        bare(host) && port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|p| p != 0)
    })
}

fn loopback_authority_for_port(authority: &str, expected_port: Option<u16>) -> bool {
    if !loopback_authority(authority, false) {
        return false;
    }
    if let Some(exp) = expected_port {
        if let Some((_, port_str)) = authority.rsplit_once(':') {
            if !authority.ends_with(']') {
                return port_str.parse::<u16>().ok() == Some(exp);
            }
        }
        // A portless Host header implicitly specifies port 80; reject it on non-80 listeners.
        return exp == 80;
    }
    true
}

fn is_allowed_origin(origin: &str) -> bool {
    let origin = origin.to_ascii_lowercase();
    matches!(origin.as_str(), "tauri://localhost" | "https://tauri.localhost")
        || origin.strip_prefix("http://").is_some_and(|host| loopback_authority(host, false))
}

fn valid_stdio_endpoint(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else { return false };
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    loopback_authority(authority, true) && matches!(path, "" | "mcp")
}

/// Validates file paths supplied by external MCP agents so they cannot touch sensitive dot-config files
/// or perform path traversal attacks.
#[allow(dead_code)]
pub fn validate_external_agent_path(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Invalid empty or NUL file path".to_string());
    }
    let pb = PathBuf::from(trimmed);
    for comp in pb.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err("Path traversal ('..') is forbidden for external MCP agents".to_string());
        }
    }
    let lower = trimmed.to_ascii_lowercase().replace('\\', "/");
    for blocked in [
        "/.ssh/",
        "/.aws/",
        "/.gnupg/",
        "/.kube/",
        "/.bashrc",
        "/.zshrc",
        "/.profile",
        "/.bash_profile",
        "/.zprofile",
        "/etc/passwd",
        "/etc/shadow",
        "/library/keychains/",
    ] {
        if lower.contains(blocked) {
            return Err(format!("Refused external agent access to sensitive path: {trimmed}"));
        }
    }
    Ok(pb)
}

fn bind_mcp_listener(port: u16) -> std::io::Result<TcpListener> {
    // A listener that just exited can briefly keep the address occupied.
    // Retry only this port, and bound the total delay on the UI thread.
    let address = ("127.0.0.1", port);
    for delay_ms in [5, 15, 30] {
        match TcpListener::bind(address) {
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
                std::thread::sleep(std::time::Duration::from_millis(delay_ms));
            }
            result => return result,
        }
    }
    TcpListener::bind(address)
}

/// Minimal, zero-dependency HTTP/1.1 Streamable MCP transport bound strictly to 127.0.0.1
/// with mandatory Bearer token authentication (supporting live token rotation!), Host validation, and strict Origin rejection.
pub fn spawn_mcp_http_server<F>(
    port: u16,
    running: Arc<AtomicBool>,
    expected_token: Arc<Mutex<Option<String>>>,
    handler: Arc<F>,
) -> std::io::Result<std::thread::JoinHandle<()>>
where
    F: Fn(&str, &str, &str, Option<&str>) -> (u16, String, String) + Send + Sync + 'static,
{
    if expected_token.lock().map_err(|_| std::io::Error::other("MCP token lock poisoned"))?
        .as_deref().unwrap_or_default().is_empty()
    {
        return Err(std::io::Error::other("MCP authentication token unavailable"));
    }
    let listener = bind_mcp_listener(port)?;
    listener.set_nonblocking(true)?;
    running.store(true, Ordering::SeqCst);

    Ok(std::thread::spawn(move || {
        while running.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let h = Arc::clone(&handler);
                    let tok = Arc::clone(&expected_token);
                    std::thread::spawn(move || {
                        let _ = handle_http_conn(stream, port, &tok, &*h);
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
                Err(_) => break,
            }
        }
        drop(listener);
        running.store(false, Ordering::SeqCst);
    }))
}

fn handle_http_conn<F>(
    stream: TcpStream,
    bound_port: u16,
    expected_token: &Mutex<Option<String>>,
    handler: &F,
) -> std::io::Result<()>
where
    F: Fn(&str, &str, &str, Option<&str>) -> (u16, String, String),
{
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(std::time::Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(std::time::Duration::from_secs(15)))?;
    let reader = BufReader::new(stream.try_clone()?);
    serve_http_request_on_port(reader, stream, Some(bound_port), expected_token, handler)
}

#[cfg(test)]
fn serve_http_request<F>(
    reader: impl BufRead,
    stream: impl Write,
    expected_token: &Mutex<Option<String>>,
    handler: &F,
) -> std::io::Result<()>
where
    F: Fn(&str, &str, &str, Option<&str>) -> (u16, String, String),
{
    serve_http_request_on_port(reader, stream, None, expected_token, handler)
}

fn serve_http_request_on_port<F>(
    mut reader: impl BufRead,
    mut stream: impl Write,
    bound_port: Option<u16>,
    expected_token: &Mutex<Option<String>>,
    handler: &F,
) -> std::io::Result<()>
where
    F: Fn(&str, &str, &str, Option<&str>) -> (u16, String, String),
{
    let write_resp = |stream: &mut dyn Write, code: u16, ctype: &str, resp_body: &str, extra_hdr: &str| -> std::io::Result<()> {
        let status_text = match code {
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            431 => "Request Header Fields Too Large",
            413 => "Payload Too Large",
            _ => "Internal Server Error",
        };
        let header = format!(
            "HTTP/1.1 {code} {status_text}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n{extra_hdr}Connection: close\r\n\r\n",
            resp_body.len()
        );
        stream.write_all(header.as_bytes())?;
        stream.write_all(resp_body.as_bytes())?;
        stream.flush()
    };

    // Bound even a single unterminated line before growing any header strings.
    let mut headers = std::io::Read::take(&mut reader, 64 * 1024);
    let mut req_line = String::new();
    if headers.read_line(&mut req_line)? == 0 {
        return Ok(());
    }
    let mut parts = req_line.split_whitespace();
    let (Some(method), Some(path)) = (parts.next(), parts.next()) else {
        return write_resp(&mut stream, 400, "text/plain", "Invalid request", "");
    };
    let mut content_len = None;
    let mut auth_header = None;
    let mut host_header = None;
    let mut origin_header = None;
    let mut session_id = None;
    let mut count = 0;
    loop {
        let mut line = String::new();
        headers.read_line(&mut line)?;
        if line == "\r\n" || line == "\n" {
            break;
        }
        count += 1;
        if headers.limit() == 0 || count > 128 {
            return write_resp(&mut stream, 431, "text/plain", "Headers too large", "");
        }
        let Some((name, value)) = line.split_once(':') else {
            return write_resp(&mut stream, 400, "text/plain", "Incomplete HTTP headers", "");
        };
        let value = value.trim();
        let invalid = match name.trim().to_ascii_lowercase().as_str() {
            "authorization" => auth_header.replace(value.to_owned()).is_some(),
            "host" => host_header.replace(value.to_owned()).is_some(),
            "origin" => origin_header.replace(value.to_owned()).is_some(),
            "mcp-session-id" => session_id.replace(value.to_owned()).is_some(),
            "content-length" => match value.parse::<usize>() {
                Ok(len) => content_len.replace(len).is_some(),
                Err(_) => true,
            },
            "transfer-encoding" => true,
            _ => false,
        };
        if invalid {
            return write_resp(&mut stream, 400, "text/plain", "Invalid or duplicate HTTP header", "");
        }
    }
    let content_len = content_len.unwrap_or(0);
    if !host_header.as_deref().is_some_and(|h| loopback_authority_for_port(h, bound_port)) {
        return write_resp(&mut stream, 403, "application/json",
            r#"{"error":"Forbidden Host header — loopback only"}"#, "");
    }

    // 2. Reject cross-origin browser requests (no wildcard CORS!)
    if let Some(ref origin) = origin_header {
        if !is_allowed_origin(origin) {
            return write_resp(
                &mut stream,
                403,
                "application/json",
                r#"{"error":"Forbidden cross-origin request"}"#,
                "",
            );
        }
    }

    if method == "OPTIONS" {
        return write_resp(&mut stream, 405, "text/plain", "Method Not Allowed", "");
    }

    // 3. Enforce constant-time Bearer token verification on every request
    let provided_token = auth_header
        .as_deref()
        .and_then(|h| {
            let trimmed = h.trim();
            if trimmed.get(..7).is_some_and(|prefix| prefix.eq_ignore_ascii_case("bearer ")) {
                Some(trimmed[7..].trim())
            } else {
                None
            }
        })
        .unwrap_or("");
    // Read the live credential at verification, even for connections accepted
    // before rotation. Never hold the token lock while doing network I/O.
    let authorized = expected_token.lock().is_ok_and(|current| {
        current.as_deref().is_some_and(|token| {
            !token.is_empty() && constant_time_eq(provided_token.as_bytes(), token.as_bytes())
        })
    });
    if !authorized {
        return write_resp(
            &mut stream,
            401,
            "application/json",
            r#"{"error":"Unauthorized — provide 'Authorization: Bearer <token>' from NeuralChroma Agent Hub, or connect without manual tokens via the native stdio bridge (`--mcp-stdio`, e.g. `/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma --mcp-stdio`), which reads your OS Keychain token automatically.","hint":"Use `--mcp-stdio` for zero-token Keychain-backed MCP connections"}"#,
            "WWW-Authenticate: Bearer realm=\"NeuralChroma\"\r\n",
        );
    }

    if content_len > 25 * 1024 * 1024 {
        return write_resp(&mut stream, 413, "application/json", r#"{"error":"Request exceeds 25 MiB"}"#, "");
    }
    if session_id.as_ref().is_some_and(|id| id.is_empty() || id.len() > 256 || !id.bytes().all(|b| b.is_ascii_graphic())) {
        return write_resp(&mut stream, 400, "application/json", r#"{"error":"Invalid Mcp-Session-Id"}"#, "");
    }
    let mut body_buf = vec![0u8; content_len];
    if content_len > 0 {
        reader.read_exact(&mut body_buf)?;
    }
    let body = String::from_utf8_lossy(&body_buf);
    #[derive(Deserialize)]
    struct RpcMethod<'a> { method: &'a str }
    let mut headers = String::new();
    if session_id.is_none() && serde_json::from_str::<RpcMethod>(&body).is_ok_and(|rpc| rpc.method == "initialize") {
        let id = generate_mcp_bearer_token().map_err(std::io::Error::other)?;
        headers = format!("Mcp-Session-Id: {id}\r\n");
        session_id = Some(id);
    }
    let (code, ctype, resp_body) = handler(method, path, &body, session_id.as_deref());
    write_resp(&mut stream, code, &ctype, &resp_body, &headers)
}

/// Applies a normalized Vision-LLM bounding box [nx, ny, nw, nh] onto a foreground matte
/// so only the named object inside the box stays masked cleanly with soft feathered edges.
pub fn apply_semantic_box_to_matte(
    check: crate::vision::Check<'_>,
    matte_rgba: &[u8],
    w: usize,
    h: usize,
    box_norm: [f32; 4],
    feather_px: f32,
) -> Result<Vec<u8>, String> {
    check()?;
    let x0 = (box_norm[0].clamp(0.0, 1.0) * w as f32) as f32;
    let y0 = (box_norm[1].clamp(0.0, 1.0) * h as f32) as f32;
    let x1 = ((box_norm[0] + box_norm[2]).clamp(0.0, 1.0) * w as f32) as f32;
    let y1 = ((box_norm[1] + box_norm[3]).clamp(0.0, 1.0) * h as f32) as f32;
    let f = feather_px.max(1.0);
    let mut out = vec![0u8; w * h * 4];
    for y in 0..h {
        check()?;
        let fy = y as f32;
        let wy = ((fy - y0) / f).clamp(0.0, 1.0).min(((y1 - fy) / f).clamp(0.0, 1.0));
        for x in 0..w {
            let fx = x as f32;
            let wx = ((fx - x0) / f).clamp(0.0, 1.0).min(((x1 - fx) / f).clamp(0.0, 1.0));
            let i = (y * w + x) * 4;
            let m = matte_rgba.get(i + 3).copied().unwrap_or(255) as f32;
            let v = (m * wx * wy).round().clamp(0.0, 255.0) as u8;
            out[i] = v;
            out[i + 1] = v;
            out[i + 2] = v;
            out[i + 3] = v;
        }
    }
    Ok(out)
}

pub fn save_json_file(path: &Path, val: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let txt = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    std::fs::write(path, txt).map_err(|e| e.to_string())
}

/// Discovers the active NeuralChroma Local MCP endpoint from `agent-mcp-connection.json`.
pub fn discover_local_mcp_endpoint(config_dir: &Path) -> String {
    if let Ok(raw) = std::fs::read_to_string(config_dir.join(CONNECTION_META_FILE)) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(ep) = val.get("endpoint").and_then(Value::as_str) {
                if valid_stdio_endpoint(ep) {
                    return ep.to_string();
                }
            }
        }
    }
    "http://127.0.0.1:47321/mcp".to_string()
}

/// Native `--mcp-stdio` bridge: runs before Tauri GUI startup, reading newline-delimited JSON-RPC 2.0
/// requests from stdin, forwarding them with the persisted OS Keychain bearer token to the running
pub(crate) const MAX_STDIO_BRIDGE_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

pub(crate) fn read_ureq_response_string_bounded(
    resp: ureq::Response,
    max_bytes: usize,
) -> Result<String, String> {
    use std::io::Read;
    let mut buf = Vec::new();
    let mut limited = resp.into_reader().take((max_bytes as u64).saturating_add(1));
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed reading MCP HTTP response body: {e}"))?;
    if buf.len() > max_bytes {
        return Err(format!(
            "NeuralChroma MCP response exceeded {} MB safety limit",
            max_bytes / (1024 * 1024)
        ));
    }
    String::from_utf8(buf).map_err(|e| format!("NeuralChroma MCP response is not valid UTF-8: {e}"))
}

pub(crate) fn forward_stdio_jsonrpc_request(
    agent: &ureq::Agent,
    endpoint: &str,
    token: &str,
    req_id: Value,
    trimmed_body: &str,
    session_id: &str,
) -> String {
    if !valid_stdio_endpoint(endpoint) {
        return json!({"jsonrpc":"2.0", "id":req_id, "error":{
            "code":-32002, "message":"Invalid local MCP endpoint"
        }}).to_string();
    }
    let resp_res = agent
        .post(endpoint)
        .set("Authorization", &format!("Bearer {token}"))
        .set("Content-Type", "application/json")
        .set("Mcp-Session-Id", session_id)
        .send_string(trimmed_body);

    match resp_res {
        Ok(resp) => match read_ureq_response_string_bounded(resp, MAX_STDIO_BRIDGE_RESPONSE_BYTES) {
            Ok(body) => body.trim().replace(['\r', '\n'], " "),
            Err(e) => json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": { "code": -32002, "message": format!("Failed reading NeuralChroma MCP response: {e}") }
            })
            .to_string(),
        },
        Err(ureq::Error::Status(code, resp)) => {
            let detail = read_ureq_response_string_bounded(resp, 4096)
                .unwrap_or_default()
                .trim()
                .replace(['\r', '\n'], " ");
            let (rpc_code, message) = if code == 401 || code == 403 {
                (
                    -32003,
                    format!(
                        "NeuralChroma Local MCP Server rejected authentication (HTTP {code}){}. Verify the Keychain token matches the running server or restart NeuralChroma.",
                        if detail.is_empty() { String::new() } else { format!(": {detail}") }
                    ),
                )
            } else {
                (
                    -32004,
                    format!(
                        "NeuralChroma Local MCP Server returned HTTP {code}{}",
                        if detail.is_empty() { String::new() } else { format!(": {detail}") }
                    ),
                )
            };
            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "error": { "code": rpc_code, "message": message }
            })
            .to_string()
        }
        Err(ureq::Error::Transport(t)) => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32001,
                "message": format!("NeuralChroma Local MCP Server is not reachable at {endpoint} ({t}). Open NeuralChroma and enable Agent Hub → Local MCP Server (or enable Auto-Start).")
            }
        })
        .to_string(),
    }
}

/// Runs a zero-configuration stdio MCP bridge (`NeuralChroma --mcp-stdio`),
/// reading newline-delimited JSON-RPC 2.0 from stdin, forwarding with Keychain bearer auth to the live
/// NeuralChroma desktop Local MCP Server, and writing JSON-RPC responses back to stdout.
/// Eliminates all manual token copy-pasting for Claude Desktop, Cursor, Claude Code, Codex, Windsurf, & Antigravity!
pub fn run_stdio_mcp_bridge() {
    let config_dir = resolve_default_config_dir_no_tauri();
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(5))
        .timeout_read(std::time::Duration::from_secs(180))
        .redirects(0)
        .build();

    // One stdio bridge process represents one MCP client session.
    let Ok(session_id) = generate_mcp_bearer_token() else {
        eprintln!("Unable to initialize MCP bridge session");
        return;
    };
    for line_res in stdin.lock().lines() {
        let Ok(line) = line_res else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req_val: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32700, "message": format!("Invalid JSON-RPC input: {e}") }
                });
                let _ = writeln!(out, "{err_resp}");
                let _ = out.flush();
                continue;
            }
        };
        let has_id = req_val.get("id").is_some();
        let req_id = req_val.get("id").cloned().unwrap_or(Value::Null);
        let endpoint = discover_local_mcp_endpoint(&config_dir);
        let token = load_persisted_token(&config_dir);

        let Ok(Some(token)) = token else {
            let message = token.err().unwrap_or_else(||
                "NeuralChroma Local MCP token not found. Open NeuralChroma → Agent Hub → Start Local MCP Server once to initialize credentials.".into()
            );
            if has_id {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32000,
                        "message": message
                    }
                });
                let _ = writeln!(out, "{err_resp}");
                let _ = out.flush();
            }
            continue;
        };

        if !has_id {
            // JSON-RPC 2.0 notifications must NOT emit a response frame on stdout
            let _ = agent
                .post(&endpoint)
                .set("Authorization", &format!("Bearer {token}"))
                .set("Content-Type", "application/json")
                .set("Mcp-Session-Id", &session_id)
                .send_string(trimmed);
            continue;
        }

        let single_line = forward_stdio_jsonrpc_request(&agent, &endpoint, &token, req_id, trimmed, &session_id);
        let _ = writeln!(out, "{single_line}");
        let _ = out.flush();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpClientInstallResult {
    pub client: String,
    pub transport: String,
    pub config_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub backup_path: Option<String>,
    pub message: String,
}

pub fn resolve_mcp_client_config_path(client: &str) -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .ok_or_else(|| "Could not determine user home directory".to_string())?;
    match client {
        "claude-desktop" => {
            if cfg!(target_os = "macos") {
                Ok(home.join("Library/Application Support/Claude/claude_desktop_config.json"))
            } else if cfg!(target_os = "windows") {
                let appdata = std::env::var_os("APPDATA")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| home.join("AppData/Roaming"));
                Ok(appdata.join("Claude/claude_desktop_config.json"))
            } else {
                Ok(home.join(".config/Claude/claude_desktop_config.json"))
            }
        }
        "cursor" => Ok(home.join(".cursor/mcp.json")),
        "windsurf" => Ok(home.join(".codeium/windsurf/mcp_config.json")),
        "antigravity" => Ok(home.join(".gemini/antigravity/mcp_config.json")),
        other => Err(format!(
            "Unsupported MCP client target '{other}' (expected claude-desktop, cursor, windsurf, or antigravity)"
        )),
    }
}

/// Safely merges NeuralChroma into an external MCP client's JSON config without disturbing existing servers.
pub fn install_mcp_client_config_at(
    config_path: &Path,
    client: &str,
    transport: &str,
    binary_path: &str,
    endpoint: &str,
    auth_token: &str,
) -> Result<McpClientInstallResult, String> {
    let mut root: Value = if config_path.exists() {
        let raw = std::fs::read_to_string(config_path)
            .map_err(|e| format!("Failed reading {}: {e}", config_path.display()))?;
        if raw.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&raw)
                .map_err(|e| format!("Existing config {} is not valid JSON: {e}", config_path.display()))?
        }
    } else {
        json!({})
    };

    if !root.is_object() {
        return Err(format!("Existing config {} must be a JSON object", config_path.display()));
    }

    let entry = if transport == "http" {
        if client == "cursor" || client == "windsurf" {
            json!({
                "url": endpoint,
                "transport": "streamable-http",
                "headers": {
                    "Authorization": format!("Bearer {auth_token}")
                }
            })
        } else {
            json!({
                "type": "http",
                "url": endpoint,
                "headers": {
                    "Authorization": format!("Bearer {auth_token}")
                }
            })
        }
    } else {
        json!({
            "command": binary_path,
            "args": ["--mcp-stdio"]
        })
    };

    let map = root.as_object_mut().unwrap();
    if !map.get("mcpServers").map(Value::is_object).unwrap_or(false) {
        map.insert("mcpServers".to_string(), json!({}));
    }
    map.get_mut("mcpServers")
        .and_then(Value::as_object_mut)
        .unwrap()
        .insert("neuralchroma".to_string(), entry);

    if let Some(parent) = config_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating {}: {e}", parent.display()))?;
    }

    // Back up any pre-existing client config file before modifying it (always owner-only 0600 on Unix
    // regardless of transport, in case the previous config held plaintext tokens or API keys).
    let backup_path = if config_path.exists() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let fname = config_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("mcp.json");
        let bak = config_path.with_file_name(format!("{fname}.bak-{ts}"));
        let orig_bytes = std::fs::read(config_path)
            .map_err(|e| format!("Failed reading existing config for backup: {e}"))?;
        crate::mcp::write_restricted_file(&bak, &orig_bytes)
            .map_err(|e| format!("Failed backing up existing config to {}: {e}", bak.display()))?;
        Some(bak.display().to_string())
    } else {
        None
    };

    let tmp_path = config_path.with_extension("json.nc-tmp");
    let body = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    {
        use std::io::Write;
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        if transport == "http" {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts
            .open(&tmp_path)
            .map_err(|e| format!("Failed opening temp config: {e}"))?;
        f.write_all(body.as_bytes())
            .map_err(|e| format!("Failed writing temp config: {e}"))?;
        f.flush()
            .map_err(|e| format!("Failed flushing temp config: {e}"))?;
    }
    #[cfg(unix)]
    if transport == "http" {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp_path, config_path)
        .map_err(|e| format!("Failed saving {}: {e}", config_path.display()))?;

    let backup_note = backup_path
        .as_ref()
        .map(|b| format!(" (backup saved at {b})"))
        .unwrap_or_default();
    let perm_note = if transport == "http" {
        " Owner-only 0600 permissions applied (stdio bridge mode is recommended to keep tokens exclusively in OS Keychain)."
    } else {
        ""
    };

    Ok(McpClientInstallResult {
        client: client.to_string(),
        transport: transport.to_string(),
        config_path: config_path.display().to_string(),
        backup_path,
        message: format!(
            "Installed NeuralChroma ({transport}) into {}{backup_note}.{perm_note} Restart {client} if already open.",
            config_path.display()
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn renders_annotated_som_png_and_computes_visual_diff() {
        let w = 64u32;
        let h = 48u32;
        let before = vec![40u8; (w * h * 4) as usize];
        let mut after = before.clone();
        for y in 10..30 {
            for x in 12..40 {
                let i = ((y * w + x) * 4) as usize;
                after[i..i + 4].copy_from_slice(&[220, 120, 40, 255]);
            }
        }
        let layers = vec![json!({
            "id": "layer-1", "name": "Hero", "visible": true,
            "offsetX": 12, "offsetY": 10, "width": 28, "height": 20
        })];
        let (ow, oh, som_png, legend) = render_annotated_som_png(&|| Ok(()), w, h, &after, &layers, 256, true).unwrap();
        assert_eq!((ow, oh), (64, 48));
        assert!(som_png.starts_with(&[137, 80, 78, 71]));
        assert_eq!(legend.len(), 1);

        let (pct, delta, bbox, diff_png) = compute_visual_diff(&|| Ok(()), w, h, &before, &after).unwrap();
        assert!(pct > 15.0 && delta > 5.0);
        assert_eq!(bbox, [12, 10, 28, 20]);
        assert!(diff_png.starts_with(&[137, 80, 78, 71]));
    }

    #[test]
    fn wave2_stdio_only_accepts_exact_loopback_authorities() {
        for host in ["127.0.0.1", "[::1]", "localhost"] {
            assert!(valid_stdio_endpoint(&format!("http://{host}:47321/mcp")));
        }
        for url in ["http://127.0.0.1:1@evil.example/", "https://localhost:42/mcp",
            "http://localhost:42/mcp/../evil", "http://[::1]:65536", "http://localhost:0",
            "http://localhost/mcp", "http://localhost:abc", "http://localhost:80/mcp?x"] {
            assert!(!valid_stdio_endpoint(url), "{url}");
        }
        // Strict bound-port Host header checks: portless Host rejected on non-80 listeners.
        assert!(loopback_authority_for_port("127.0.0.1:47321", Some(47321)));
        assert!(loopback_authority_for_port("localhost:47321", Some(47321)));
        assert!(loopback_authority_for_port("[::1]:47321", Some(47321)));
        assert!(!loopback_authority_for_port("localhost", Some(47321)));
        assert!(!loopback_authority_for_port("127.0.0.1", Some(47321)));
        assert!(!loopback_authority_for_port("[::1]", Some(47321)));
        assert!(!loopback_authority_for_port("127.0.0.1:9999", Some(47321)));
        assert!(loopback_authority_for_port("localhost", Some(80)));
        assert!(loopback_authority_for_port("localhost", None));
    }

    #[test]
    fn wave2_http_rejects_oversized_or_unauthorized_headers_before_body() {
        let status = |headers: &str| {
            // No body supplied. Any attempt to read it would return UnexpectedEof.
            let raw = format!("POST /mcp HTTP/1.1\r\n{headers}\r\nContent-Length: 26214400\r\n\r\n");
            let mut out = Vec::new();
            serve_http_request(raw.as_bytes(), &mut out, &Mutex::new(Some("token".into())),
                &|_, _, _, _| panic!("unexpected dispatch")).unwrap();
            String::from_utf8(out).unwrap()
        };
        assert!(status("Host: localhost").starts_with("HTTP/1.1 401"));
        assert!(status("Host: localhost:42@evil\r\nAuthorization: Bearer token").starts_with("HTTP/1.1 403"));
        assert!(status("Host: localhost\r\nOrigin: http://localhost:1@evil\r\nAuthorization: Bearer token").starts_with("HTTP/1.1 403"));
        assert!(status(&format!("Host: localhost\r\nX: {}", "a".repeat(65536))).starts_with("HTTP/1.1 431"));
    }

    #[test]
    fn wave1_http_session_headers_and_body_limit() {
        let request = |header: &str, body: &str, len: usize| {
            let raw = format!("POST /mcp HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer test\r\n{header}Content-Length: {len}\r\n\r\n{body}");
            let mut response = Vec::new();
            serve_http_request(raw.as_bytes(), &mut response, &Mutex::new(Some("test".into())),
                &|_, _, body, session| (200, "text/plain".into(), format!("{} {}", session.unwrap(), body.len())))
                .unwrap();
            String::from_utf8(response).unwrap()
        };
        let init = r#"{"jsonrpc":"2.0","method":"initialize","id":1}"#;
        let response = request("", init, init.len());
        let id = response.lines().find_map(|line| line.strip_prefix("Mcp-Session-Id: ")).unwrap();
        let header = format!("mCp-SeSsIoN-Id: {id}\r\n");
        let body = "x".repeat(8 * 1024 * 1024 + 1);
        let large = request(&header, &body, body.len());
        assert!(large.ends_with(&format!("{id} {}", body.len())));
        assert!(request(&header, "", 25 * 1024 * 1024 + 1).starts_with("HTTP/1.1 413"));
    }

    #[test]
    fn mcp_http_server_enforces_bearer_auth_host_origin_and_no_wildcard_cors() {
        let running = Arc::new(AtomicBool::new(false));
        let port = 47491u16;
        let expected_token = "nc_test_secret_token_0123456789abcdef".to_string();
        let handler = Arc::new(|method: &str, path: &str, body: &str, _session: Option<&str>| -> (u16, String, String) {
            if method == "GET" && path == "/health" {
                return (200, "application/json".into(), "{\"ok\":true}".into());
            }
            let req: Value = serde_json::from_str(body).unwrap_or(json!({}));
            let id = req.get("id").cloned().unwrap_or(json!(1));
            let m = req.get("method").and_then(Value::as_str).unwrap_or("");
            let res = match m {
                "initialize" => json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-03-26","serverInfo":{"name":"neuralchroma-mcp","version":"1.3.0"},"capabilities":{"tools":{}}}}),
                "tools/list" => json!({"jsonrpc":"2.0","id":id,"result":{"tools": build_mcp_tools_list(&[])}}),
                _ => json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"not found"}}),
            };
            (200, "application/json".into(), res.to_string())
        });
        spawn_mcp_http_server(
            port,
            Arc::clone(&running),
            Arc::new(Mutex::new(Some(expected_token.clone()))),
            handler,
        )
        .expect("spawn mcp server");
        std::thread::sleep(std::time::Duration::from_millis(60));

        let send_raw = |raw_req: &str| -> String {
            let mut s = TcpStream::connect(("127.0.0.1", port)).expect("connect");
            s.write_all(raw_req.as_bytes()).unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            resp
        };

        let payload = r#"{"jsonrpc":"2.0","id":7,"method":"tools/list","params":{}}"#;

        // 1. Missing Authorization header MUST return 401 Unauthorized and hint --mcp-stdio
        let unauth = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        ));
        assert!(unauth.starts_with("HTTP/1.1 401"), "unauth={unauth}");
        assert!(unauth.contains("--mcp-stdio"), "401 must mention --mcp-stdio bridge: {unauth}");
        assert!(!unauth.contains("Access-Control-Allow-Origin: *"));

        // 2. Wrong Bearer token MUST return 401 Unauthorized
        let bad_tok = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer wrong\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        ));
        assert!(bad_tok.starts_with("HTTP/1.1 401"), "bad_tok={bad_tok}");

        // 3. Foreign Origin header MUST return 403 Forbidden (even with valid token)
        let bad_origin = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer {expected_token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        ));
        assert!(bad_origin.starts_with("HTTP/1.1 403"), "bad_origin={bad_origin}");

        // 4. Non-loopback Host header (DNS rebinding) MUST return 403 Forbidden
        let bad_host = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: attacker.example:{port}\r\nAuthorization: Bearer {expected_token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        ));
        assert!(bad_host.starts_with("HTTP/1.1 403"), "bad_host={bad_host}");

        // 5. Valid Bearer token + loopback Host returns 200 OK with no wildcard CORS
        let ok_resp = send_raw(&format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {expected_token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        ));
        running.store(false, Ordering::SeqCst);

        assert!(ok_resp.starts_with("HTTP/1.1 200 OK"), "ok_resp={ok_resp}");
        assert!(!ok_resp.contains("Access-Control-Allow-Origin: *"));
        assert!(ok_resp.contains("neuralchroma_scene_graph"));
        assert!(ok_resp.contains("neuralchroma_render_annotated"));
        assert!(ok_resp.contains("neuralchroma_batch_execute"));
        assert!(ok_resp.contains("neuralchroma_visual_diff"));

        // Verify external path validation blocks traversal and sensitive dotfiles.
        assert!(validate_external_agent_path("/Users/test/.ssh/authorized_keys").is_err());
        assert!(validate_external_agent_path("/tmp/../../etc/passwd").is_err());
        assert!(validate_external_agent_path("/tmp/render.png").is_ok());
    }

    #[test]
    fn mcp_token_generation_returns_distinct_256_bit_secrets() {
        let token = generate_mcp_bearer_token().unwrap();
        assert!(token.starts_with("nc_"));
        assert_eq!(token.len(), 67);
        assert!(token != generate_mcp_bearer_token().unwrap());
    }

    #[test]
    fn agent_dx_2_layer_resolution_resources_prompts_describe_and_base64() {
        let snap = json!({
            "layers": [
                { "id": "layer-10", "name": "Headline Text", "visible": true },
                {
                    "id": "layer-20",
                    "name": "Hero Group",
                    "visible": true,
                    "children": [
                        { "id": "layer-21", "name": "Portrait Subject", "visible": true }
                    ]
                },
                { "id": "layer-30", "name": "Background", "visible": true }
            ]
        });

        assert_eq!(resolve_target_layer_id(&snap, None, Some("layer-21")).unwrap(), "layer-21");
        assert_eq!(resolve_target_layer_id(&snap, Some("active"), Some("layer-21")).unwrap(), "layer-21");
        assert_eq!(resolve_target_layer_id(&snap, Some("$activeLayer"), Some("layer-21")).unwrap(), "layer-21");
        assert!(resolve_target_layer_id(&snap, Some("$lastLayer"), Some("layer-21")).is_err());
        assert!(mcp_server_instructions().contains("Only inside `neuralchroma_batch_execute`, use `$lastLayer`"));
        assert_eq!(resolve_target_layer_id(&snap, Some("top"), None).unwrap(), "layer-10");
        assert_eq!(resolve_target_layer_id(&snap, Some("bottom"), None).unwrap(), "layer-30");
        assert_eq!(resolve_target_layer_id(&snap, Some("headline text"), None).unwrap(), "layer-10");
        assert_eq!(resolve_target_layer_id(&snap, Some("portrait"), None).unwrap(), "layer-21");
        assert_eq!(resolve_target_layer_id(&snap, Some("layer-30"), None).unwrap(), "layer-30");
        let err = resolve_target_layer_id(&snap, Some("Headlin Text"), None).unwrap_err();
        assert!(err.contains("Did you mean 'Headline Text'?"), "err={err}");

        // Base64 roundtrip + data URI strip
        let sample = b"NeuralChroma v1.3.0 PNG payload!";
        let b64 = encode_base64_str(sample);
        assert_eq!(decode_base64_str(&b64).unwrap(), sample);
        assert_eq!(
            decode_base64_str(&format!("data:image/png;base64,{b64}\n")).unwrap(),
            sample
        );

        // Tools, instructions, resources, prompts, describe_command
        assert!(mcp_server_instructions().contains("neuralchroma_create_document"));
        let tools = build_mcp_tools_list(&[]);
        assert!(tools.len() >= 19, "expected >=19 tools, got {}", tools.len());
        let tool_names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        for expected in [
            "neuralchroma_create_document",
            "neuralchroma_add_text",
            "neuralchroma_add_shape",
            "neuralchroma_add_image_layer",
            "neuralchroma_apply_filter",
            "neuralchroma_adjust_layer",
            "neuralchroma_select_and_mask",
            "neuralchroma_undo_redo",
            "neuralchroma_sample_and_histogram",
            "neuralchroma_describe_command",
            "neuralchroma_export_preview",
        ] {
            assert!(tool_names.contains(&expected), "missing tool {expected}");
        }

        let resources = build_mcp_resources_list();
        assert_eq!(resources.len(), 4);
        let prompts = build_mcp_prompts_list();
        assert_eq!(prompts.len(), 5);
        let yt = get_mcp_prompt("design_youtube_thumbnail", &json!({ "title": "HELLO" })).unwrap();
        assert!(yt.to_string().contains("HELLO"));
        let bad_prompt = get_mcp_prompt("design_youtube_thumbnal", &json!({})).unwrap_err();
        assert!(bad_prompt.contains("Did you mean 'design_youtube_thumbnail'?"));

        let desc = describe_protocol_commands(Some("filter"));
        assert!(desc["matchCount"].as_u64().unwrap() >= 2);
    }

    fn failed_rng() -> Result<String, String> {
        generate_mcp_bearer_token_with(|_| Err(getrandom::Error::UNSUPPORTED))
    }

    #[test]
    fn mcp_port_conflict_then_retry_and_immediate_restart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(CONNECTION_META_FILE);
        let other = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = other.local_addr().unwrap().port();
        let previous = json!({"running":true, "port":port, "pid":123}).to_string();
        std::fs::write(&path, &previous).unwrap();

        let mgr = AgentServerManager::new();
        mgr.set_config_dir(dir.path().to_owned());
        *mgr.token.lock().unwrap() = Some("in-memory-test-only".into());
        let start = || mgr.start_http(dir.path(), port, Arc::new(
            |_: &str, _: &str, _: &str, _: Option<&str>| (200, "text/plain".into(), String::new()),
        ));
        let err = start().unwrap_err();
        assert_eq!(serde_json::to_value(err).unwrap(), json!({"portInUse":port}));
        assert!(!mgr.status().running);
        mgr.stop_http(dir.path());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), previous);
        drop(other);

        for _ in 0..2 {
            start().unwrap();
            start().unwrap();
            assert!(mgr.status().running);
            assert_eq!(mgr.status().port, port);
            assert!(TcpListener::bind(("127.0.0.1", port)).is_err());
            mgr.stop_http(dir.path());
            assert!(!mgr.status().running);
        }
        assert!(bind_mcp_listener(port).is_ok());
    }

    #[test]
    fn mcp_token_cold_start_refuses_http_without_randomness() {
        let mgr = AgentServerManager::new();
        assert!(mgr.token.lock().unwrap().is_none());
        assert!(mgr.ensure_token_with(|| Ok(None), failed_rng, |_| unreachable!()).is_err());
        let result = spawn_mcp_http_server(
            0,
            mgr.running.clone(),
            mgr.token.clone(),
            Arc::new(|_: &str, _: &str, _: &str, _: Option<&str>| unreachable!()),
        );
        assert!(result.unwrap_err().to_string().contains("token unavailable"));
        assert!(!mgr.running.load(Ordering::SeqCst));
    }

    #[test]
    fn mcp_token_rotation_failure_preserves_live_credential() {
        let mgr = AgentServerManager::new();
        let original = mgr
            .ensure_token_with(|| Ok(Some("nc_existing_test_credential".into())), failed_rng, |_| unreachable!())
            .unwrap();
        assert!(mgr.rotate_token_with(failed_rng, |_, _| unreachable!()).is_err());
        assert!(mgr.auth_token() == original);
        assert!(mgr.rotate_token_with(|| Ok("nc_new_test_credential".into()), |_, _| false).is_err());
        assert!(mgr.auth_token() == original);
        assert!(mgr.token_persisted.load(Ordering::SeqCst));
    }

    #[test]
    fn mcp_token_locked_keychain_requires_existing_fallback() {
        use crate::mcp::KeychainRead;
        let dir = std::env::temp_dir().join(format!("nc-keychain-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mgr = AgentServerManager::new();
        let ensure = || mgr.ensure_token_with(
            || load_token_with(&dir, KeychainRead::Unavailable("locked".into())),
            || unreachable!("must not mint a shadow credential"),
            |_| unreachable!(),
        );
        assert_eq!(load_token_with(&dir, KeychainRead::NotFound).unwrap(), None);
        assert!(ensure().unwrap_err().contains("unlock Keychain"));
        assert!(mgr.auth_token().is_empty());
        let existing = "nc_existing_fallback_test_token";
        std::fs::write(dir.join(FALLBACK_TOKEN_FILE), crate::mcp::protect_fallback_secret(existing)).unwrap();
        assert_eq!(ensure().unwrap(), existing);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn persistent_token_rotation_and_mcp_client_config_installer_preserve_existing_servers() {
        let tmp = std::env::temp_dir().join(format!(
            "nc-v130-agent-test-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let mgr = AgentServerManager::new();
        mgr.set_config_dir(tmp.clone());
        let first_tok = mgr.ensure_persistent_token(&tmp).unwrap();
        assert!(first_tok.starts_with("nc_"));

        // Second manager pointing to same config/keychain loads the EXACT persisted token!
        let mgr2 = AgentServerManager::new();
        mgr2.set_config_dir(tmp.clone());
        assert!(mgr2.ensure_persistent_token(&tmp).unwrap() == first_tok);

        // Rotate token updates live and persists new token
        let rotated = mgr.rotate_token(&tmp).unwrap();
        assert!(rotated != first_tok);
        assert!(rotated.starts_with("nc_"));
        let mgr3 = AgentServerManager::new();
        mgr3.set_config_dir(tmp.clone());
        assert!(mgr3.ensure_persistent_token(&tmp).unwrap() == rotated);

        // Live HTTP server respects token rotation without restart
        let running = Arc::new(AtomicBool::new(false));
        let port = 47493u16;
        let tok_arc = Arc::new(Mutex::new(Some(first_tok.clone())));
        let handler = Arc::new(|_m: &str, _p: &str, _b: &str, _session: Option<&str>| {
            (200, "application/json".into(), r#"{"ok":true}"#.into())
        });
        spawn_mcp_http_server(port, Arc::clone(&running), Arc::clone(&tok_arc), handler)
            .expect("spawn server");
        std::thread::sleep(std::time::Duration::from_millis(50));

        let probe = |tok: &str| -> String {
            let mut s = TcpStream::connect(("127.0.0.1", port)).expect("connect");
            let req = format!(
                "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {tok}\r\n\r\n"
            );
            s.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            s.read_to_string(&mut resp).unwrap();
            resp
        };
        assert!(probe(&first_tok).starts_with("HTTP/1.1 200"));
        *tok_arc.lock().unwrap() = Some(rotated.clone());
        assert!(probe(&first_tok).starts_with("HTTP/1.1 401"));
        assert!(probe(&rotated).starts_with("HTTP/1.1 200"));
        running.store(false, Ordering::SeqCst);

        // 1-click client config installer preserves existing unrelated MCP servers
        let cfg_file = tmp.join("claude_desktop_config.json");
        std::fs::write(
            &cfg_file,
            r#"{"mcpServers":{"existing":{"command":"npx","args":["demo"]}},"theme":"dark"}"#,
        )
        .unwrap();
        let res = install_mcp_client_config_at(
            &cfg_file,
            "claude-desktop",
            "stdio",
            "/Applications/NeuralChroma.app/Contents/MacOS/gimp-next-desktop",
            "http://127.0.0.1:47321/mcp",
            &rotated,
        )
        .unwrap();
        assert_eq!(res.transport, "stdio");
        let parsed: Value = serde_json::from_str(&std::fs::read_to_string(&cfg_file).unwrap()).unwrap();
        assert_eq!(parsed["theme"], "dark");
        assert_eq!(parsed["mcpServers"]["existing"]["command"], "npx");
        assert_eq!(parsed["mcpServers"]["neuralchroma"]["args"][0], "--mcp-stdio");
        assert!(
            res.backup_path.as_ref().map(|p| std::path::Path::new(p).is_file()).unwrap_or(false),
            "Installing over an existing client config must create a backup file"
        );

        // HTTP mode writes backup + sets owner-only 0600 permissions on Unix
        let http_cfg = tmp.join("cursor_mcp.json");
        std::fs::write(&http_cfg, r#"{"mcpServers":{}}"#).unwrap();
        let http_res = install_mcp_client_config_at(
            &http_cfg,
            "cursor",
            "http",
            "/Applications/NeuralChroma.app/Contents/MacOS/gimp-next-desktop",
            "http://127.0.0.1:47321/mcp",
            &rotated,
        )
        .unwrap();
        assert!(http_res.backup_path.as_ref().map(|p| std::path::Path::new(p).is_file()).unwrap_or(false));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&http_cfg).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "HTTP client config containing bearer token must be 0600");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn stdio_bridge_handles_over_10mb_response_and_distinguishes_http_401_from_unreachable() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock mcp server");
        let addr = listener.local_addr().unwrap();
        let endpoint = format!("http://{addr}/mcp");

        let server_thread = std::thread::spawn(move || {
            for idx in 0..2 {
                let (mut stream, _) = listener.accept().expect("accept");
                // Drain complete HTTP headers + body so closing socket never sends TCP RST
                let mut req_raw = Vec::new();
                let mut tmp = [0u8; 2048];
                let mut expected_total: Option<usize> = None;
                while let Ok(n) = stream.read(&mut tmp) {
                    if n == 0 {
                        break;
                    }
                    req_raw.extend_from_slice(&tmp[..n]);
                    if expected_total.is_none() {
                        if let Some(pos) = req_raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            let hdr_str = String::from_utf8_lossy(&req_raw[..pos]);
                            let clen = hdr_str
                                .lines()
                                .find_map(|l| {
                                    let (k, v) = l.split_once(':')?;
                                    if k.eq_ignore_ascii_case("content-length") {
                                        v.trim().parse::<usize>().ok()
                                    } else {
                                        None
                                    }
                                })
                                .unwrap_or(0);
                            expected_total = Some(pos + 4 + clen);
                        }
                    }
                    if let Some(tot) = expected_total {
                        if req_raw.len() >= tot {
                            break;
                        }
                    }
                }
                if idx == 0 {
                    // > 10 MB JSON-RPC payload (11.2 MB — exceeds ureq::into_string's 10 MB cap!)
                    let big = "A".repeat(11 * 1024 * 1024 + 200_000);
                    let body = format!(r#"{{"jsonrpc":"2.0","id":1,"result":{{"blob":"{big}"}}}}"#);
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(body.as_bytes());
                    let _ = stream.flush();
                    let _ = stream.shutdown(std::net::Shutdown::Write);
                } else {
                    // HTTP 401 Unauthorized (rejected token)
                    let body = r#"{"error":"Unauthorized: invalid bearer token"}"#;
                    let hdr = format!(
                        "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(hdr.as_bytes());
                    let _ = stream.write_all(body.as_bytes());
                    let _ = stream.flush();
                    let _ = stream.shutdown(std::net::Shutdown::Write);
                }
            }
        });

        let agent = ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(5))
            .timeout_read(std::time::Duration::from_secs(30))
            .build();

        // 1. 11.2 MB response succeeds intact
        let line1 = forward_stdio_jsonrpc_request(
            &agent,
            &endpoint,
            "nc_valid",
            json!(1),
            r#"{"jsonrpc":"2.0","id":1,"method":"tools/call"}"#,
            "bridge-test",
        );
        let parsed1: Value = serde_json::from_str(&line1).expect("parse 11.2MB jsonrpc");
        assert!(parsed1["result"]["blob"].as_str().unwrap().len() > 11 * 1024 * 1024);

        // 2. HTTP 401 reports auth rejection (-32003), NOT "server not reachable"!
        let line2 = forward_stdio_jsonrpc_request(
            &agent,
            &endpoint,
            "nc_wrong_token",
            json!(2),
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#,
            "bridge-test",
        );
        let parsed2: Value = serde_json::from_str(&line2).expect("parse 401 jsonrpc");
        assert_eq!(parsed2["error"]["code"], json!(-32003));
        let msg2 = parsed2["error"]["message"].as_str().unwrap();
        assert!(msg2.contains("HTTP 401"), "expected HTTP 401 in message: {msg2}");
        assert!(!msg2.contains("not reachable"), "401 must not claim server is not reachable: {msg2}");

        server_thread.join().unwrap();

        // 3. Closed port reports transport unreachable (-32001)
        let line3 = forward_stdio_jsonrpc_request(
            &agent,
            "http://127.0.0.1:1/mcp",
            "nc_valid",
            json!(3),
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/list"}"#,
            "bridge-test",
        );
        let parsed3: Value = serde_json::from_str(&line3).expect("parse transport err");
        assert_eq!(parsed3["error"]["code"], json!(-32001));
        assert!(parsed3["error"]["message"].as_str().unwrap().contains("not reachable"));
    }

    #[test]
    fn describe_command_covers_worker_commands_and_mcp_tools() {
        let all = describe_protocol_commands(None);
        let cmds = all["commands"].as_array().expect("commands array");
        let documented: std::collections::HashSet<&str> = cmds
            .iter()
            .filter_map(|c| c.get("command").and_then(Value::as_str))
            .collect();

        // Every single command in worker::allowed_json_commands() and internal binary commands must be documented.
        let mut missing = Vec::new();
        for &cmd in crate::worker::allowed_json_commands() {
            if !documented.contains(cmd) {
                missing.push(cmd);
            }
        }
        for bin_cmd in ["projection.readRect", "layer.thumbnail", "smart.bytes", "filter.maskBytes"] {
            if !documented.contains(bin_cmd) {
                missing.push(bin_cmd);
            }
        }
        assert!(
            missing.is_empty(),
            "Undocumented native GIMP commands in describe_protocol_commands: {missing:?}"
        );
        assert!(
            cmds.len() >= 120,
            "Expected >=120 documented commands, got {}",
            cmds.len()
        );

        // Searching previously-broken keywords MUST return rich matches
        for kw in ["path", "paint", "style", "gradient", "adjustment", "group", "font", "dashArray", "bevel", "lasso", "svgPath"] {
            let q = describe_protocol_commands(Some(kw));
            let count = q["matchCount"].as_u64().unwrap_or(0);
            assert!(count >= 1, "describe_protocol_commands('{kw}') returned 0 matches!");
        }

        // Verify all 29 native MCP tools are registered
        let tools = build_mcp_tools_list(&[]);
        assert_eq!(tools.len(), 29, "expected 29 built-in MCP tools");
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        for required_tool in [
            "neuralchroma_list_documents",
            "neuralchroma_activate_document",
            "neuralchroma_list_fonts",
            "neuralchroma_fill_gradient",
            "neuralchroma_apply_layer_style",
            "neuralchroma_add_adjustment_layer",
            "neuralchroma_draw_path",
            "neuralchroma_mask_from_selection",
            "neuralchroma_group_layers",
            "neuralchroma_import_svg_as_layers",
        ] {
            assert!(names.contains(&required_tool), "Missing MCP tool {required_tool}");
        }
    }

    #[test]
    fn wave13_generation_scopes_active_pointer_binding_and_undo() {
        let hub = AgentServerManager::new();
        let client = Some("client");
        let bind = |worker: &str| {
            hub.observe_and_bind_document(client, &AgentSessionBinding {
                worker_session: worker.into(), document: "doc-1".into(), incarnation: 1,
            });
            hub.set_active_doc(worker, Some("doc-1".into()), Some(1), Some("top".into()));
        };
        bind("W1");
        hub.invalidate_worker_session();
        bind("W2");
        hub.record_undo(client, &json!({"ok":true,"data":{"createdUndoId":9,"snapshot":{
            "session":"W2","document":"doc-1","incarnation":1,"history":{"undoTopId":9}
        }}}));
        hub.forget_document("W1", "doc-1", 1);
        hub.sync_active_doc("W1", "doc-2".into(), 2, None, true);
        hub.set_active_doc("W1", None, None, None);
        let layer = |worker: &str| hub.active_layer(&json!({
            "session":worker, "document":"doc-1", "incarnation":1
        }));
        assert_eq!(layer("W1"), None);
        assert_eq!(layer("W2").as_deref(), Some("top"));
        assert_eq!(hub.active_doc.lock().unwrap().as_ref().unwrap().worker_session, "W2");
        hub.set_active_doc("W2", Some("doc-2".into()), Some(2), None);
        hub.forget_document("W1", "doc-1", 1);
        assert_eq!(layer("W2"), None);
        assert_eq!(hub.observe_worker(client, "W2", false).unwrap().unwrap().document, "doc-1");
        hub.check_undo(client, "W2", "doc-1", 1, &[json!({"undoId":9})]).unwrap();
    }

    #[test]
    fn wave2b_late_outgoing_tab_sync_and_background_close_preserve_active_doc() {
        let hub = AgentServerManager::new();
        hub.enter_worker("w");
        hub.set_active_doc("w", Some("doc-2".into()), Some(1), Some("layer-b".into()));
        // Late non-forced response from outgoing tab doc-1 must NOT overwrite doc-2!
        hub.sync_active_doc("w", "doc-1".into(), 1, Some("layer-a".into()), false);
        assert_eq!(
            hub.active_doc.lock().unwrap().as_ref().map(|p| p.document.as_str()),
            Some("doc-2")
        );
        assert_eq!(hub.active_layer(&json!({"session":"w","document":"doc-2","incarnation":1})).as_deref(), Some("layer-b"));
        // Closing background tab doc-1 must NOT clear active_doc doc-2!
        hub.forget_document("w", "doc-1", 1);
        assert_eq!(
            hub.active_doc.lock().unwrap().as_ref().map(|p| p.document.as_str()),
            Some("doc-2")
        );
        // Explicit force (new/open) activates doc-3; closing doc-3 clears active_doc
        hub.sync_active_doc("w", "doc-3".into(), 1, Some("layer-c".into()), true);
        assert_eq!(
            hub.active_doc.lock().unwrap().as_ref().map(|p| p.document.as_str()),
            Some("doc-3")
        );
        hub.forget_document("w", "doc-3", 1);
        assert!(hub.active_doc.lock().unwrap().is_none());
    }
}
