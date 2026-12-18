use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::env;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Instant;

/// Lock-free active worker PID so explicit user-triggered "Restart Engine" can break
/// a genuinely wedged C worker without holding the WorkerHost mutex or auto-killing slow legitimate operations.
static ACTIVE_WORKER_PID: AtomicU32 = AtomicU32::new(0);

/// Only arm a short handshake timeout on fast health probes (`session.ping`);
/// never auto-kill slow legitimate operations (large PSD/XCF saves, heavy GEGL filters, exports)!
pub(crate) fn request_timeout_secs(command: &str) -> Option<u64> {
    if command == "session.ping" {
        Some(20)
    } else {
        None
    }
}

pub fn active_worker_pid() -> Option<u32> {
    let pid = ACTIVE_WORKER_PID.load(Ordering::SeqCst);
    if pid == 0 {
        None
    } else {
        Some(pid)
    }
}

pub fn force_kill_active_worker() {
    let pid = ACTIVE_WORKER_PID.swap(0, Ordering::SeqCst);
    if pid == 0 {
        return;
    }
    #[cfg(unix)]
    {
        let _ = Command::new("/bin/kill")
            .args(["-9", &pid.to_string()])
            .status();
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill")
            .args(["/F", "/PID", &pid.to_string()])
            .status();
    }
}

pub const PROTOCOL_VERSION: u64 = 1;
pub const MAX_JSON_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_BIN_BYTES: usize = 32 * 1024 * 1024;
const STDERR_RING_CAPACITY: usize = 120;

const ALLOWED_JSON_COMMANDS: &[&str] = &[
    "session.ping",
    "session.inventory",
    "session.commands",
    "session.documents",
    "batch.resizeExport",
    "document.create",
    "document.open",
    "document.importImage",
    "document.exportImage",
    "document.snapshot",
    "document.save",
    "document.saveCopy",
    "document.close",
    "image.setResolution",
    "image.convertMode",
    "image.convertPrecision",
    "image.colorProfile",
    "image.resizeCanvas",
    "image.scale",
    "image.flip",
    "image.rotate90",
    "image.flatten",
    "image.crop",
    "image.histogram",
    "edit.copyToPng",
    "export.recipeRun",
    "export.estimateSize",
    "color.sample",
    "layer.create",
    "layer.duplicate",
    "layer.viaCopy",
    "layer.delete",
    "layer.mergeDown",
    "layer.mergeSelected",
    "layer.mergeVisible",
    "layer.stampVisible",
    "layer.ungroup",
    "layer.rasterize",
    "layer.flip",
    "layer.rotate90",
    "layer.fill",
    "layer.pastePng",
    "layer.exportPng",
    "layer.setClipping",
    "layer.addAdjustment",
    "layer.applyLut",
    "layer.applyStyle",
    "layer.replacePixels",
    "layer.setAiRecipe",
    "image.frequencySeparation",
    "select.byRange",
    "mask.fromPng",
    "layer.rename",
    "layer.reorder",
    "layer.setMode",
    "layer.translate",
    "layer.alignCenter",
    "layer.align",
    "layer.resizeToImage",
    "layer.rotate",
    "layer.pickAt",
    "layer.groupSelected",
    "layer.addAlpha",
    "layer.placeLinked",
    "layer.setTransform",
    "layer.repairLink",
    "layer.setVisibility",
    "layer.setLockContent",
    "shape.create",
    "shape.update",
    "path.create",
    "path.delete",
    "path.toSelection",
    "path.stroke",
    "assist.capturePatch",
    "assist.insertCandidate",
    "text.listFonts",
    "text.create",
    "text.update",
    "select.rect",
    "select.ellipse",
    "select.fromLayerAlpha",
    "select.clearPixels",
    "select.contiguous",
    "select.lasso",
    "select.refine",
    "select.all",
    "select.clear",
    "select.invert",
    "select.moveContent",
    "select.stroke",
    "select.maskBackground",
    "mask.add",
    "mask.delete",
    "mask.setShow",
    "mask.setDisabled",
    "mask.invert",
    "opacity.begin",
    "opacity.update",
    "opacity.cancel",
    "opacity.commit",
    "paint.begin",
    "paint.append",
    "paint.cancel",
    "paint.commit",
    "paint.bucketFill",
    "paint.gradient",
    "filter.previewBegin",
    "filter.previewUpdate",
    "filter.previewAbort",
    "filter.commitLive",
    "filter.revise",
    "filter.setVisible",
    "filter.remove",
    "history.undo",
    "history.redo",
    "history.list",
    "history.jump",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerStatus {
    pub running: bool,
    pub crashed: bool,
    pub pid: Option<u32>,
    pub session: Option<String>,
    pub gimp_version: Option<String>,
    pub worker_path: String,
    pub spawn_count: u64,
    pub last_exit_note: Option<String>,
    pub recent_stderr: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultFixtures {
    pub repo_root: String,
    pub f0_path: String,
    pub f0_missing_op_path: String,
    pub default_save_dir: String,
}

#[derive(Debug, Clone)]
pub struct HostError {
    pub code: &'static str,
    pub message: String,
}

impl HostError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn to_envelope_json(&self, request_id: &str) -> Value {
        json!({
            "protocol": PROTOCOL_VERSION,
            "requestId": request_id,
            "ok": false,
            "workerMs": 0.0,
            "hostMs": 0.0,
            "error": {
                "code": self.code,
                "message": self.message
            }
        })
    }
}

pub fn is_allowed_json_command(command: &str) -> bool {
    ALLOWED_JSON_COMMANDS.contains(&command)
}

pub fn allowed_json_commands() -> &'static [&'static str] {
    ALLOWED_JSON_COMMANDS
}

pub fn validate_command_arguments(command: &str, arguments: &Value) -> Result<(), HostError> {
    if !arguments.is_object() {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            "Command arguments must be a JSON object",
        ));
    }

    match command {
        "document.open" | "document.importImage" | "layer.placeLinked" | "layer.repairLink" => {
            validate_abs_path(arguments.get("path"), "path")
        }
        "document.saveCopy" | "document.exportImage" => {
            validate_abs_path(arguments.get("destPath"), "destPath")
        }
        "export.recipeRun" => {
            let outputs = arguments
                .get("outputs")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    HostError::new("INVALID_ARGUMENT", "Missing array field 'outputs'")
                })?;
            if outputs.is_empty() || outputs.len() > 16 {
                return Err(HostError::new(
                    "INVALID_ARGUMENT",
                    "Recipe outputs must contain 1..=16 entries",
                ));
            }
            for item in outputs {
                validate_abs_path(item.get("destPath"), "outputs[].destPath")?;
            }
            Ok(())
        }
        "assist.capturePatch" => {
            validate_abs_path(arguments.get("cropPath"), "cropPath")?;
            validate_abs_path(arguments.get("maskPath"), "maskPath")
        }
        "assist.insertCandidate" => {
            validate_abs_path(arguments.get("candidatePath"), "candidatePath")?;
            validate_abs_path(arguments.get("maskPath"), "maskPath")
        }
        "batch.resizeExport" => {
            validate_abs_path(arguments.get("inputPath"), "inputPath")?;
            validate_abs_path(arguments.get("destPath"), "destPath")
        }
        "image.colorProfile" if arguments.get("iccPath").is_some() => {
            validate_abs_path(arguments.get("iccPath"), "iccPath")
        }
        "document.save" => {
            if let Some(dest) = arguments.get("destPath") {
                if !dest.is_null() {
                    return validate_abs_path(Some(dest), "destPath");
                }
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_abs_path(field: Option<&Value>, name: &str) -> Result<(), HostError> {
    let raw = field
        .and_then(|v| v.as_str())
        .ok_or_else(|| HostError::new("INVALID_ARGUMENT", format!("Missing string field '{name}'")))?;

    if raw.is_empty() || raw.contains('\0') {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            format!("Invalid path in '{name}'"),
        ));
    }
    if !Path::new(raw).is_absolute() {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            format!("Path '{name}' must be absolute"),
        ));
    }
    Ok(())
}

pub fn validate_thumbnail_request(component: &str, max_size: i32) -> Result<(), HostError> {
    if component != "layer" && component != "mask" {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            "Thumbnail component must be 'layer' or 'mask'",
        ));
    }
    if !(8..=128).contains(&max_size) {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            format!("Thumbnail maxSize {max_size} out of allowed range 8..=128"),
        ));
    }
    Ok(())
}

pub fn validate_tile_rect(width: i32, height: i32, scale: f64) -> Result<(), HostError> {
    if width <= 0 || width > 2048 || height <= 0 || height > 2048 {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            format!("Tile dimensions {width}x{height} out of allowed range 1..=2048"),
        ));
    }
    if !scale.is_finite() || scale <= 0.05 || scale > 1.0 {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            format!("Tile scale {scale} out of allowed range (0.05..=1.0]"),
        ));
    }
    Ok(())
}

pub fn locate_repo_root() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    {
        if root.join("modernization/fixtures/f0/f0.xcf").exists() {
            return Some(root.to_path_buf());
        }
    }

    if let Ok(exe) = env::current_exe() {
        for ancestor in exe.ancestors() {
            if ancestor.join("modernization/fixtures/f0/f0.xcf").exists() {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    None
}

static BUNDLED_RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn set_resource_dir(dir: PathBuf) {
    let _ = BUNDLED_RESOURCE_DIR.set(dir);
}

fn worker_bin_filename() -> &'static str {
    if cfg!(windows) {
        "gimp-next-worker.exe"
    } else {
        "gimp-next-worker"
    }
}

pub fn locate_worker_binary() -> Result<PathBuf, String> {
    // Only honor GIMP_NEXT_WORKER_BIN override in debug/test builds (prevents release binary planting)
    #[cfg(debug_assertions)]
    if let Ok(env_bin) = env::var("GIMP_NEXT_WORKER_BIN") {
        let path = PathBuf::from(env_bin);
        if path.is_file() {
            return Ok(path);
        }
        return Err(format!(
            "GIMP_NEXT_WORKER_BIN points to missing binary: {}",
            path.display()
        ));
    }

    let bin_name = worker_bin_filename();

    // 1. Packaged Tauri resource directory (Linux .deb/.AppImage, Windows .msi/.nsis)
    if let Some(res_dir) = BUNDLED_RESOURCE_DIR.get() {
        for rel in [
            format!("worker/{bin_name}"),
            format!("resources/worker/{bin_name}"),
            bin_name.to_string(),
        ] {
            let candidate = res_dir.join(rel);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    // 2. Packaged standalone bundle sibling (.app/Contents/MacOS/gimp-next-worker,
    //    Windows install dir, or portable archive) takes priority over developer trees.
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [
                dir.join(bin_name),
                dir.join("worker").join(bin_name),
                dir.join("resources").join("worker").join(bin_name),
                dir.join("../lib/NeuralChroma/worker").join(bin_name),
                dir.join("../lib/gimp-next-desktop/worker").join(bin_name),
                dir.join("../share/NeuralChroma/worker").join(bin_name),
            ] {
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    // 3. Developer Meson build trees (debug/test builds ONLY — never walk ancestors up to C:\ in release builds!)
    #[cfg(debug_assertions)]
    for build_dir in ["_build-ref", "_build-linux", "_build-win", "_build-ci"] {
        if let Some(root) = locate_repo_root() {
            let candidate = root
                .join(build_dir)
                .join("modernization/adapter")
                .join(bin_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        if let Ok(exe) = env::current_exe() {
            for ancestor in exe.ancestors() {
                let candidate = ancestor
                    .join(build_dir)
                    .join("modernization/adapter")
                    .join(bin_name);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }

    Err(format!(
        "Could not locate bundled {bin_name} binary. Please reinstall NeuralChroma."
    ))
}

pub fn default_fixtures() -> DefaultFixtures {
    let repo_root = locate_repo_root().unwrap_or_else(|| PathBuf::from("."));
    let f0_path = repo_root.join("modernization/fixtures/f0/f0.xcf");
    let f0_missing_op_path = repo_root.join("modernization/fixtures/f0/f0-missing-op.xcf");
    // D7 fix: NEVER default user saves to /tmp (which macOS/OSes purge)! Use ~/Documents/NeuralChroma.
    let home = env::var_os("HOME")
        .or_else(|| env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let default_save_dir = match home {
        Some(h) => {
            let docs = h.join("Documents");
            if docs.is_dir() {
                docs.join("NeuralChroma")
            } else {
                h.join("NeuralChroma")
            }
        }
        None => env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    };
    let _ = std::fs::create_dir_all(&default_save_dir);

    DefaultFixtures {
        repo_root: repo_root.display().to_string(),
        f0_path: f0_path.display().to_string(),
        f0_missing_op_path: f0_missing_op_path.display().to_string(),
        default_save_dir: default_save_dir.display().to_string(),
    }
}

pub struct WorkerHost {
    child: Option<Child>,
    stdin: Option<BufWriter<ChildStdin>>,
    stdout: Option<BufReader<ChildStdout>>,
    stderr_log: Arc<Mutex<VecDeque<String>>>,
    worker_path: Option<PathBuf>,
    session_id: Option<String>,
    gimp_version: Option<String>,
    spawn_count: u64,
    request_seq: u64,
    crashed: bool,
    last_exit_note: Option<String>,
}

impl WorkerHost {
    pub fn new() -> Self {
        let worker_path = locate_worker_binary().ok();
        Self {
            child: None,
            stdin: None,
            stdout: None,
            stderr_log: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
            worker_path,
            session_id: None,
            gimp_version: None,
            spawn_count: 0,
            request_seq: 0,
            crashed: false,
            last_exit_note: None,
        }
    }

    fn recent_stderr_lines(&self) -> Vec<String> {
        self.stderr_log
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub fn status(&mut self) -> WorkerStatus {
        self.poll_exit();
        let running = self.child.is_some();
        let pid = self.child.as_ref().map(Child::id);
        let worker_path = self
            .worker_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| {
                locate_worker_binary()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|e| format!("<unavailable: {e}>"))
            });

        WorkerStatus {
            running,
            crashed: self.crashed,
            pid,
            session: self.session_id.clone(),
            gimp_version: self.gimp_version.clone(),
            worker_path,
            spawn_count: self.spawn_count,
            last_exit_note: self.last_exit_note.clone(),
            recent_stderr: self.recent_stderr_lines(),
        }
    }

    fn poll_exit(&mut self) {
        let exited = match self.child.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(Some(status)) => Some(format!("Worker exited unexpectedly ({status})")),
                Ok(None) => None,
                Err(err) => Some(format!("Failed to poll worker process: {err}")),
            },
            None => None,
        };

        if let Some(note) = exited {
            ACTIVE_WORKER_PID.store(0, Ordering::SeqCst);
            self.child = None;
            self.stdin = None;
            self.stdout = None;
            self.session_id = None;
            self.crashed = true;
            self.last_exit_note = Some(note);
        }
    }

    pub fn shutdown(&mut self) {
        ACTIVE_WORKER_PID.store(0, Ordering::SeqCst);
        self.stdin.take();
        self.stdout.take();
        if let Some(mut child) = self.child.take() {
            let start = Instant::now();
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if start.elapsed().as_millis() < 1200 => {
                        thread::sleep(std::time::Duration::from_millis(20));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
        self.session_id = None;
    }

    pub fn restart(&mut self) -> Result<WorkerStatus, HostError> {
        self.shutdown();
        self.crashed = false;
        self.last_exit_note = None;
        self.spawn_fresh()?;
        Ok(self.status())
    }

    fn spawn_fresh(&mut self) -> Result<(), HostError> {
        let bin_path = locate_worker_binary().map_err(|e| HostError::new("WORKER_MISSING", e))?;
        self.worker_path = Some(bin_path.clone());

        if let Ok(mut q) = self.stderr_log.lock() {
            q.clear();
        }

        let mut cmd = Command::new(&bin_path);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(worker_dir) = bin_path.parent() {
            if env::var_os("GEGL_PATH").is_none() {
                for cand in [
                    worker_dir.join("gegl-0.4"),
                    worker_dir.join("../Resources/gegl-modules"),
                ] {
                    if cand.is_dir() {
                        cmd.env("GEGL_PATH", &cand);
                        break;
                    }
                }
            }
            if env::var_os("BABL_PATH").is_none() {
                for cand in [
                    worker_dir.join("babl-0.1"),
                    worker_dir.join("../Resources/babl-modules"),
                ] {
                    if cand.is_dir() {
                        cmd.env("BABL_PATH", &cand);
                        break;
                    }
                }
            }
            let gdk_pixbuf_cache = worker_dir.join("gdk-pixbuf-loaders.cache");
            if gdk_pixbuf_cache.is_file() && env::var_os("GDK_PIXBUF_MODULE_FILE").is_none() {
                cmd.env("GDK_PIXBUF_MODULE_FILE", &gdk_pixbuf_cache);
            }
            let fontconfig_dir = worker_dir.join("etc").join("fonts");
            if fontconfig_dir.is_dir() && env::var_os("FONTCONFIG_PATH").is_none() {
                cmd.env("FONTCONFIG_PATH", &fontconfig_dir);
            }
            #[cfg(target_os = "linux")]
            {
                let lib_dir = worker_dir.join("lib");
                if lib_dir.is_dir() {
                    let prev = env::var("LD_LIBRARY_PATH").unwrap_or_default();
                    let next = if prev.is_empty() {
                        lib_dir.display().to_string()
                    } else {
                        format!("{}:{prev}", lib_dir.display())
                    };
                    cmd.env("LD_LIBRARY_PATH", next);
                }
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                cmd.creation_flags(CREATE_NO_WINDOW);
                let prev = env::var("PATH").unwrap_or_default();
                let next = if prev.is_empty() {
                    worker_dir.display().to_string()
                } else {
                    format!("{};{prev}", worker_dir.display())
                };
                cmd.env("PATH", next);
            }
        }

        let mut child = cmd.spawn().map_err(|err| {
            HostError::new(
                "WORKER_SPAWN_FAILED",
                format!("Failed to spawn {}: {err}", bin_path.display()),
            )
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HostError::new("WORKER_SPAWN_FAILED", "Worker stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostError::new("WORKER_SPAWN_FAILED", "Worker stdout unavailable"))?;
        let stderr = child.stderr.take();

        if let Some(stderr_pipe) = stderr {
            let ring = Arc::clone(&self.stderr_log);
            let mirror = env::var("GIMP_NEXT_LOG_WORKER").ok().as_deref() == Some("1");
            thread::spawn(move || {
                let reader = BufReader::new(stderr_pipe);
                for line in reader.lines().map_while(Result::ok) {
                    if mirror {
                        eprintln!("[gimp-next-worker] {line}");
                    }
                    if let Ok(mut q) = ring.lock() {
                        if q.len() >= STDERR_RING_CAPACITY {
                            q.pop_front();
                        }
                        q.push_back(line);
                    }
                }
            });
        }

        ACTIVE_WORKER_PID.store(child.id(), Ordering::SeqCst);
        self.child = Some(child);
        self.stdin = Some(BufWriter::new(stdin));
        self.stdout = Some(BufReader::new(stdout));
        self.spawn_count += 1;
        self.crashed = false;
        self.last_exit_note = None;

        let (ping_resp, _, _) = self.send_raw("session.ping", None, None, None, json!({}))?;
        if ping_resp.get("ok").and_then(Value::as_bool) != Some(true) {
            self.shutdown();
            return Err(HostError::new(
                "WORKER_HANDSHAKE_FAILED",
                format!("Worker session.ping failed: {ping_resp}"),
            ));
        }

        self.session_id = ping_resp
            .pointer("/data/session")
            .and_then(Value::as_str)
            .or_else(|| ping_resp.get("session").and_then(Value::as_str))
            .map(ToString::to_string);
        self.gimp_version = ping_resp
            .pointer("/data/gimpVersion")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        Ok(())
    }

    pub fn ensure_started(&mut self) -> Result<(), HostError> {
        self.poll_exit();
        if self.crashed {
            let note = self
                .last_exit_note
                .clone()
                .unwrap_or_else(|| "Engine worker exited unexpectedly".to_string());
            return Err(HostError::new("ENGINE_EXITED", note));
        }
        if self.child.is_none() {
            self.spawn_fresh()?;
        }
        Ok(())
    }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    pub fn request(
        &mut self,
        command: &str,
        document: Option<&str>,
        incarnation: Option<u64>,
        base_revision: Option<i64>,
        arguments: Value,
    ) -> Result<(Value, Vec<u8>, f64), HostError> {
        let (response, bytes, elapsed) = self.request_bound(
            command, None, document, incarnation, base_revision, arguments,
        )?;
        // Preserve fractional host timings for existing tile callers.
        let host_ms = response.get("hostMs").and_then(Value::as_f64).unwrap_or(elapsed as f64);
        Ok((response, bytes, host_ms))
    }

    pub fn request_bound(
        &mut self,
        command: &str,
        expected_session: Option<&str>,
        document: Option<&str>,
        incarnation: Option<u64>,
        base_revision: Option<i64>,
        arguments: Value,
    ) -> Result<(Value, Vec<u8>, u64), HostError> {
        self.ensure_started()?;
        if let Some(expected) = expected_session {
            if self.session_id.as_deref() != Some(expected) {
                return Err(HostError::new("STALE_SESSION", "Worker session has changed"));
            }
        }
        self.send_raw(command, document, incarnation, base_revision, arguments)
            .map(|(response, bytes, ms)| (response, bytes, ms.round() as u64))
    }

    fn send_raw(
        &mut self,
        command: &str,
        document: Option<&str>,
        incarnation: Option<u64>,
        base_revision: Option<i64>,
        arguments: Value,
    ) -> Result<(Value, Vec<u8>, f64), HostError> {
        self.request_seq += 1;
        let request_id = format!("req-{}", self.request_seq);

        let mut env_obj = serde_json::Map::new();
        env_obj.insert("protocol".to_string(), json!(PROTOCOL_VERSION));
        env_obj.insert("requestId".to_string(), json!(request_id));
        env_obj.insert("command".to_string(), json!(command));
        if let Some(sess) = &self.session_id {
            env_obj.insert("session".to_string(), json!(sess));
        }
        if let Some(doc) = document {
            env_obj.insert("document".to_string(), json!(doc));
        }
        if let Some(inc) = incarnation {
            env_obj.insert("incarnation".to_string(), json!(inc));
        }
        if let Some(rev) = base_revision {
            env_obj.insert("baseRevision".to_string(), json!(rev));
        }
        env_obj.insert("arguments".to_string(), arguments);

        let json_bytes = serde_json::to_vec(&Value::Object(env_obj))
            .map_err(|e| HostError::new("SERIALIZE_ERROR", e.to_string()))?;
        if json_bytes.len() > MAX_JSON_BYTES {
            return Err(HostError::new(
                "FRAME_TOO_LARGE",
                format!("Request JSON exceeds {MAX_JSON_BYTES} bytes"),
            ));
        }

        let started = Instant::now();
        let timeout_secs = request_timeout_secs(command);
        let io_result = self.exchange_frame(&json_bytes, timeout_secs);
        let host_ms = started.elapsed().as_secs_f64() * 1000.0;

        let (resp_json_bytes, resp_bin_bytes) = match io_result {
            Ok(pair) => pair,
            Err(io_err) => {
                let exit_note = self.handle_transport_failure(&io_err);
                return Err(HostError::new("ENGINE_EXITED", exit_note));
            }
        };

        let mut resp_val: Value = serde_json::from_slice(&resp_json_bytes).map_err(|e| {
            HostError::new(
                "PROTOCOL_ERROR",
                format!("Worker returned malformed JSON: {e}"),
            )
        })?;

        if let Some(obj) = resp_val.as_object_mut() {
            obj.insert("hostMs".to_string(), json!(round_ms(host_ms)));
        }
        // Keep the originating session attached when the UI stores a snapshot
        // separately from its envelope (notably for deferred recovery saves).
        if let Some(session) = resp_val.get("session").cloned() {
            if let Some(snapshot) = resp_val.pointer_mut("/data/snapshot").and_then(Value::as_object_mut) {
                snapshot.insert("session".into(), session);
            }
        }

        Ok((resp_val, resp_bin_bytes, host_ms))
    }

    fn exchange_frame(
        &mut self,
        json_bytes: &[u8],
        timeout_secs: Option<u64>,
    ) -> Result<(Vec<u8>, Vec<u8>), String> {
        let child_pid = self.child.as_ref().map(|c| c.id());
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| "Worker stdin pipe closed".to_string())?;
        let stdout = self
            .stdout
            .as_mut()
            .ok_or_else(|| "Worker stdout pipe closed".to_string())?;

        let mut header = [0u8; 8];
        header[0..4].copy_from_slice(&(json_bytes.len() as u32).to_le_bytes());
        header[4..8].copy_from_slice(&0u32.to_le_bytes());

        // Arm a bounded timeout ONLY when explicitly requested (e.g. session.ping probe);
        // long-running filters, saves, and exports are never auto-killed.
        let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let timed_out = Arc::new(std::sync::atomic::AtomicBool::new(false));
        if let (Some(pid), Some(secs)) = (child_pid, timeout_secs) {
            let done_w = Arc::clone(&done);
            let timed_w = Arc::clone(&timed_out);
            thread::spawn(move || {
                let deadline = Instant::now() + std::time::Duration::from_secs(secs);
                while Instant::now() < deadline {
                    if done_w.load(std::sync::atomic::Ordering::SeqCst) {
                        return;
                    }
                    thread::sleep(std::time::Duration::from_millis(200));
                }
                if !done_w.load(std::sync::atomic::Ordering::SeqCst) {
                    timed_w.store(true, std::sync::atomic::Ordering::SeqCst);
                    #[cfg(unix)]
                    {
                        let _ = Command::new("/bin/kill")
                            .args(["-9", &pid.to_string()])
                            .status();
                    }
                    #[cfg(windows)]
                    {
                        let _ = Command::new("taskkill")
                            .args(["/F", "/PID", &pid.to_string()])
                            .status();
                    }
                }
            });
        }

        let res = (|| -> Result<(Vec<u8>, Vec<u8>), String> {
            stdin
                .write_all(&header)
                .and_then(|_| stdin.write_all(json_bytes))
                .and_then(|_| stdin.flush())
                .map_err(|e| format!("Write to worker failed: {e}"))?;

            let mut resp_header = [0u8; 8];
            stdout
                .read_exact(&mut resp_header)
                .map_err(|e| format!("Read frame header from worker failed: {e}"))?;

            let resp_json_len = u32::from_le_bytes([
                resp_header[0],
                resp_header[1],
                resp_header[2],
                resp_header[3],
            ]) as usize;
            let resp_bin_len = u32::from_le_bytes([
                resp_header[4],
                resp_header[5],
                resp_header[6],
                resp_header[7],
            ]) as usize;

            if resp_json_len == 0 || resp_json_len > MAX_JSON_BYTES {
                return Err(format!("Invalid response JSON length: {resp_json_len}"));
            }
            if resp_bin_len > MAX_BIN_BYTES {
                return Err(format!("Invalid response binary length: {resp_bin_len}"));
            }

            let mut resp_json = vec![0u8; resp_json_len];
            stdout
                .read_exact(&mut resp_json)
                .map_err(|e| format!("Read JSON payload from worker failed: {e}"))?;

            let mut resp_bin = vec![0u8; resp_bin_len];
            if resp_bin_len > 0 {
                stdout
                    .read_exact(&mut resp_bin)
                    .map_err(|e| format!("Read binary payload from worker failed: {e}"))?;
            }

            Ok((resp_json, resp_bin))
        })();

        done.store(true, std::sync::atomic::Ordering::SeqCst);
        if timed_out.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Worker health probe timed out and was terminated cleanly; restart engine to continue.".to_string());
        }
        res
    }

    fn handle_transport_failure(&mut self, reason: &str) -> String {
        ACTIVE_WORKER_PID.store(0, Ordering::SeqCst);
        self.stdin.take();
        self.stdout.take();
        let exit_detail = if let Some(mut child) = self.child.take() {
            match child.try_wait() {
                Ok(Some(status)) => format!("exit status {status}"),
                _ => {
                    let _ = child.kill();
                    match child.wait() {
                        Ok(status) => format!("terminated ({status})"),
                        Err(e) => format!("wait failed ({e})"),
                    }
                }
            }
        } else {
            "no active process".to_string()
        };

        self.session_id = None;
        self.crashed = true;
        let note = format!("{reason} [{exit_detail}]");
        self.last_exit_note = Some(note.clone());
        note
    }
}

impl Drop for WorkerHost {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub fn pack_tile_response(
    mut meta: Value,
    worker_ms: f64,
    host_ms: f64,
    pixels: &[u8],
) -> Result<Vec<u8>, HostError> {
    if let Some(obj) = meta.as_object_mut() {
        obj.insert("workerMs".to_string(), json!(round_ms(worker_ms)));
        obj.insert("hostMs".to_string(), json!(round_ms(host_ms)));
        obj.insert("bytes".to_string(), json!(pixels.len()));
    }

    let meta_bytes = serde_json::to_vec(&meta)
        .map_err(|e| HostError::new("SERIALIZE_ERROR", e.to_string()))?;

    let mut packed = Vec::with_capacity(4 + meta_bytes.len() + pixels.len());
    packed.extend_from_slice(&(meta_bytes.len() as u32).to_le_bytes());
    packed.extend_from_slice(&meta_bytes);
    packed.extend_from_slice(pixels);
    Ok(packed)
}

fn round_ms(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_command_allowlist_and_arguments() {
        assert!(is_allowed_json_command("document.open"));
        assert!(is_allowed_json_command("filter.revise"));
        assert!(!is_allowed_json_command("projection.readRect"));
        assert!(!is_allowed_json_command("shell.exec"));

        let abs_sample = if cfg!(windows) { r"C:\tmp\a.xcf" } else { "/tmp/a.xcf" };
        assert!(validate_command_arguments("document.open", &json!({ "path": abs_sample })).is_ok());
        assert!(validate_command_arguments("document.open", &json!({ "path": "relative.xcf" })).is_err());
        assert!(validate_command_arguments("document.saveCopy", &json!({ "destPath": "/tmp/a\0b.xcf" })).is_err());

        assert!(validate_tile_rect(256, 256, 1.0).is_ok());
        assert!(validate_tile_rect(0, 256, 1.0).is_err());
        assert!(validate_tile_rect(256, 4096, 1.0).is_err());
        assert!(validate_tile_rect(256, 256, 0.05).is_err());
        assert!(validate_tile_rect(256, 256, 0.01).is_err());
        assert!(validate_tile_rect(256, 256, 2.0).is_err());
    }

    #[test]
    fn packs_binary_tile_frame_without_base64() {
        let pixels = vec![10u8, 20, 30, 255, 40, 50, 60, 255];
        let packed = pack_tile_response(
            json!({ "x": 0, "y": 0, "width": 2, "height": 1, "stride": 8, "format": "RGBA8" }),
            1.25,
            2.5,
            &pixels,
        )
        .expect("pack tile");

        let meta_len = u32::from_le_bytes([packed[0], packed[1], packed[2], packed[3]]) as usize;
        let meta: Value = serde_json::from_slice(&packed[4..4 + meta_len]).expect("meta json");
        assert_eq!(meta["bytes"], 8);
        assert_eq!(meta["format"], "RGBA8");
        assert_eq!(&packed[4 + meta_len..], pixels.as_slice());
    }

    #[test]
    fn real_worker_f0_roundtrip_if_built() {
        let bin = locate_worker_binary().expect("gimp-next-worker must be built in _build-ref");
        assert!(bin.is_file());
        let fixtures = default_fixtures();
        assert!(Path::new(&fixtures.f0_path).is_file(), "f0.xcf missing");

        let mut host = WorkerHost::new();
        let status = host.restart().expect("spawn gimp-next-worker");
        assert!(status.running);
        assert!(status.session.is_some());
        assert_eq!(status.gimp_version.as_deref(), Some("3.2.8"));

        let (open_resp, _, open_ms) = host
            .request("document.open", None, None, None, json!({ "path": fixtures.f0_path }))
            .expect("open f0");
        assert_eq!(open_resp["ok"], true, "open failed: {open_resp}");
        let doc_id = open_resp["data"]["snapshot"]["document"]
            .as_str()
            .expect("doc id")
            .to_string();
        let inc = open_resp["data"]["snapshot"]["incarnation"]
            .as_u64()
            .expect("incarnation");
        assert_eq!(open_resp["data"]["snapshot"]["width"], 1024);
        assert_eq!(open_resp["data"]["snapshot"]["height"], 768);

        // Read full-res 256x256 binary tile + pack without base64
        let (tile_resp, tile_bin, tile_host_ms) = host
            .request(
                "projection.readRect",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "x": 0, "y": 0, "width": 256, "height": 256, "scale": 1.0 }),
            )
            .expect("read tile");
        assert_eq!(tile_resp["ok"], true, "tile failed: {tile_resp}");
        assert_eq!(tile_bin.len(), 256 * 256 * 4);
        assert!(tile_bin.iter().any(|&b| b != 0), "tile should have non-zero pixels");

        let packed = pack_tile_response(
            tile_resp["data"].clone(),
            tile_resp["workerMs"].as_f64().unwrap_or(0.0),
            tile_host_ms,
            &tile_bin,
        )
        .expect("pack binary response");
        assert!(packed.len() > 256 * 256 * 4);

        // Find Subject layer for A01/A02/A03 host-path checks
        let layers = open_resp["data"]["snapshot"]["layers"]
            .as_array()
            .expect("layers");
        let subject = layers
            .iter()
            .find(|l| l["name"] == "Subject")
            .expect("Subject layer");
        let subject_id = subject["id"].as_str().expect("subject id").to_string();
        let blur_id = subject["filters"][0]["id"]
            .as_str()
            .expect("subject blur id")
            .to_string();

        // A02: Opacity scrub + cancel on clean doc leaves dirty=false and undoDepth=0
        let (op_begin, _, _) = host
            .request(
                "opacity.begin",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": subject_id }),
            )
            .expect("opacity begin");
        let gid = op_begin["data"]["gestureId"].as_str().expect("gid").to_string();
        let (op_upd, _, op_ms) = host
            .request(
                "opacity.update",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "gestureId": gid, "opacity": 0.35 }),
            )
            .expect("opacity update");
        assert_eq!(op_upd["ok"], true);
        let (op_cancel, _, _) = host
            .request(
                "opacity.cancel",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "gestureId": gid }),
            )
            .expect("opacity cancel");
        assert_eq!(op_cancel["ok"], true);
        assert_eq!(op_cancel["data"]["snapshot"]["dirty"], false);
        assert_eq!(op_cancel["data"]["snapshot"]["history"]["undoDepth"], 0);

        // A01: Lock Subject mask -> marks metadata dirty & paint.begin rejected with TARGET_LOCKED
        let (lock_resp, _, _) = host
            .request(
                "layer.setLockContent",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": subject_id, "component": "mask", "locked": true }),
            )
            .expect("lock mask");
        assert_eq!(lock_resp["ok"], true);
        assert_eq!(lock_resp["data"]["snapshot"]["dirty"], true);
        let (paint_rej, _, _) = host
            .request(
                "paint.begin",
                Some(&doc_id),
                Some(inc),
                None,
                json!({
                    "layerId": subject_id,
                    "component": "mask",
                    "brushSize": 24,
                    "hardness": 0.6,
                    "pressureToOpacity": true,
                    "colorHex": "#ffffff",
                    "coords": { "x": 320, "y": 240, "pressure": 0.8 }
                }),
            )
            .expect("paint locked mask");
        assert_eq!(paint_rej["ok"], false);
        assert_eq!(paint_rej["error"]["code"], "TARGET_LOCKED");

        // A03: Revise live blur + saveCopy + verify XCF header
        let (rev_resp, _, blur_ms) = host
            .request(
                "filter.revise",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": subject_id, "filterId": blur_id, "stdDevX": 6.5, "stdDevY": 6.5 }),
            )
            .expect("revise blur");
        assert_eq!(rev_resp["ok"], true);
        assert_eq!(rev_resp["data"]["snapshot"]["history"]["undoDepth"], 1);

        let copy_path = env::temp_dir().join("gimp-next-rust-host-f0-copy.xcf");
        let _ = std::fs::remove_file(&copy_path);
        let (save_resp, _, save_ms) = host
            .request(
                "document.saveCopy",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "destPath": copy_path.display().to_string() }),
            )
            .expect("save copy");
        assert_eq!(save_resp["ok"], true, "saveCopy failed: {save_resp}");
        let header = std::fs::read(&copy_path).expect("read saved xcf");
        assert!(header.starts_with(b"gimp xcf"), "saved file is not valid XCF");
        let _ = std::fs::remove_file(&copy_path);

        // Close and verify stale incarnation rejection
        let (close_resp, _, _) = host
            .request("document.close", Some(&doc_id), Some(inc), None, json!({}))
            .expect("close doc");
        assert_eq!(close_resp["ok"], true);

        let (stale_resp, _, _) = host
            .request("document.snapshot", Some(&doc_id), Some(inc), None, json!({}))
            .expect("stale snapshot");
        assert_eq!(stale_resp["ok"], false);
        assert_eq!(stale_resp["error"]["code"], "STALE_INCARNATION");

        // Open missing-op fixture and confirm warnings propagate through Rust host
        let (miss_resp, _, _) = host
            .request(
                "document.open",
                None,
                None,
                None,
                json!({ "path": fixtures.f0_missing_op_path }),
            )
            .expect("open missing op");
        assert_eq!(miss_resp["ok"], true);
        assert!(
            !miss_resp["data"]["snapshot"]["warnings"]
                .as_array()
                .expect("warnings")
                .is_empty(),
            "missing-op warnings must surface through host"
        );

        eprintln!(
            "RUST HOST E2E TIMINGS: open={open_ms:.2}ms tile256={tile_host_ms:.2}ms (worker={}ms) opacity_upd={op_ms:.2}ms blur_revise={blur_ms:.2}ms save_copy={save_ms:.2}ms",
            tile_resp["workerMs"]
        );

        host.shutdown();
    }

    #[test]
    fn host_detects_worker_sigkill_and_recovers_cleanly() {
        let bin = locate_worker_binary().expect("gimp-next-worker must be built");
        assert!(bin.is_file());
        let fixtures = default_fixtures();
        assert!(Path::new(&fixtures.f0_path).is_file());

        let mut host = WorkerHost::new();
        let st1 = host.restart().expect("spawn worker #1");
        assert!(st1.running);
        let sess1 = st1.session.clone().expect("session 1");

        // Open F0 and begin an active opacity scrub before crashing worker
        let (open1, _, _) = host
            .request("document.open", None, None, None, json!({ "path": fixtures.f0_path }))
            .expect("open f0");
        let doc1 = open1["data"]["snapshot"]["document"]
            .as_str()
            .unwrap()
            .to_string();
        let inc1 = open1["data"]["snapshot"]["incarnation"].as_u64().unwrap();
        let subj_id = open1["data"]["snapshot"]["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["name"] == "Subject")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let _ = host
            .request(
                "opacity.begin",
                Some(&doc1),
                Some(inc1),
                None,
                json!({ "layerId": subj_id }),
            )
            .expect("opacity begin");

        // Simulate abrupt worker crash (SIGKILL)
        if let Some(child) = host.child.as_mut() {
            child.kill().expect("kill worker child");
            let _ = child.wait();
        }

        // Next request MUST surface ENGINE_EXITED (never hang or silently mask crash)
        let err = host
            .request("document.snapshot", Some(&doc1), Some(inc1), None, json!({}))
            .expect_err("expected ENGINE_EXITED after worker kill");
        assert_eq!(err.code, "ENGINE_EXITED");

        let crashed_status = host.status();
        assert!(!crashed_status.running);
        assert!(crashed_status.crashed);

        // Subsequent requests stay refused until explicit restart
        let err2 = host
            .request("session.ping", None, None, None, json!({}))
            .expect_err("crashed host should refuse silent auto-restart");
        assert_eq!(err2.code, "ENGINE_EXITED");

        // Explicit restart creates a fresh session and opens F0 cleanly
        let st2 = host.restart().expect("restart worker #2");
        assert!(st2.running);
        assert!(!st2.crashed);
        assert_eq!(st2.spawn_count, 2);
        let sess2 = st2.session.clone().expect("session 2");
        assert_ne!(sess1, sess2);

        let (open2, _, _) = host
            .request("document.open", None, None, None, json!({ "path": fixtures.f0_path }))
            .expect("reopen f0 after restart");
        assert_eq!(open2["ok"], true);
        assert_eq!(open2["data"]["snapshot"]["width"], 1024);

        // Failed saveCopy to non-existent directory must leave document state & dirty=false intact
        let (bad_save, _, _) = host
            .request(
                "document.saveCopy",
                open2["data"]["snapshot"]["document"].as_str(),
                open2["data"]["snapshot"]["incarnation"].as_u64(),
                None,
                json!({ "destPath": "/nonexistent-dir-m15-probe/should-fail.xcf" }),
            )
            .expect("transport succeeds with structured protocol error");
        assert_eq!(bad_save["ok"], false);

        host.shutdown();
    }

    #[test]
    fn host_exercises_m2_document_layers_masks_and_thumbnails() {
        let bin = locate_worker_binary().expect("gimp-next-worker must be built");
        assert!(bin.is_file());

        let mut host = WorkerHost::new();
        host.restart().expect("spawn worker");

        // Create a real 16-bit document cleanly
        let (created, _, _) = host
            .request(
                "document.create",
                None,
                None,
                None,
                json!({
                    "name": "M2-Test.xcf",
                    "width": 512,
                    "height": 384,
                    "precision": "u16-non-linear",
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
        assert_eq!(created["data"]["snapshot"]["width"], 512);
        assert_eq!(created["data"]["snapshot"]["precision"], "u16-non-linear");

        // Create a layer, rename, set blend mode, translate, add mask, and read binary RGBA8 thumbnails
        let (l_new, _, _) = host
            .request(
                "layer.create",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "kind": "layer", "name": "Art", "fill": "black", "parentId": null, "position": 0 }),
            )
            .expect("create layer");
        assert_eq!(l_new["ok"], true, "layer.create failed: {l_new}");
        let layer_id = l_new["data"]["layerId"].as_str().unwrap().to_string();

        let (renamed, _, _) = host
            .request(
                "layer.rename",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id, "name": "Foreground" }),
            )
            .expect("rename");
        assert_eq!(renamed["ok"], true);

        let (mode_set, _, _) = host
            .request(
                "layer.setMode",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id, "mode": "multiply" }),
            )
            .expect("setMode");
        assert_eq!(mode_set["ok"], true);

        let (moved, _, _) = host
            .request(
                "layer.translate",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id, "dx": 16, "dy": -8 }),
            )
            .expect("translate");
        assert_eq!(moved["ok"], true);

        let (masked, _, _) = host
            .request(
                "mask.add",
                Some(&doc_id),
                Some(inc),
                None,
                json!({ "layerId": layer_id, "init": "white" }),
            )
            .expect("mask.add");
        assert_eq!(masked["ok"], true);

        // Read binary RGBA8 thumbnails for both layer and mask
        for comp in ["layer", "mask"] {
            let (thumb_resp, thumb_bin, _) = host
                .request(
                    "layer.thumbnail",
                    Some(&doc_id),
                    Some(inc),
                    None,
                    json!({ "layerId": layer_id, "component": comp, "maxSize": 56 }),
                )
                .expect("thumbnail");
            assert_eq!(thumb_resp["ok"], true, "thumbnail {comp} failed: {thumb_resp}");
            let w = thumb_resp["data"]["width"].as_u64().unwrap() as usize;
            let h = thumb_resp["data"]["height"].as_u64().unwrap() as usize;
            assert!(w > 0 && w <= 56 && h > 0 && h <= 56);
            assert_eq!(thumb_bin.len(), w * h * 4);
        }

        host.shutdown();
    }
}
