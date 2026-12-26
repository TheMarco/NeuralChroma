use crate::commands::registry;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::env;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Instant;

/// Lock-free active worker PID so explicit user-triggered "Restart Engine" can break
/// a genuinely wedged C worker without holding the WorkerHost mutex or auto-killing slow legitimate operations.
static ACTIVE_WORKER_PID: AtomicU32 = AtomicU32::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRequestInfo {
    pub operation_id: u64,
    pub command: String,
    pub elapsed_ms: u64,
    pub pid: Option<u32>,
}

struct RunningOperation {
    id: u64,
    thread: thread::ThreadId,
    command: String,
    started: Instant,
    depth: usize,
    cancelled: bool,
    cleanup_depth: usize,
}

#[derive(Default)]
pub(super) struct Operations {
    running: Vec<RunningOperation>,
    exchange: Option<(u64, u32)>,
}

impl Operations {
    fn current(&self) -> Option<&RunningOperation> {
        self.running.iter().find(|op| op.thread == thread::current().id())
    }

    pub(super) fn active(&self) -> Option<ActiveRequestInfo> {
        // During I/O only the owner of that exchange can be interrupted.
        let op = match self.exchange {
            Some((id, _)) => self.running.iter().find(|op| op.id == id),
            None => self.running.iter().find(|op| !op.cancelled),
        }?;
        self.target(op.id)
    }

    // A queued command can become the newest entry while the operation
    // shown in the UI is still running. Never borrow another owner's PID.
    pub(super) fn target(&self, id: u64) -> Option<ActiveRequestInfo> {
        let op = self.running.iter().find(|op| op.id == id && !op.cancelled)?;
        Some(ActiveRequestInfo {
            operation_id: id,
            command: op.command.clone(),
            elapsed_ms: op.started.elapsed().as_millis() as u64,
            pid: self.exchange.filter(|(owner, _)| *owner == id).map(|(_, pid)| pid),
        })
    }

    pub(super) fn cancel(&mut self, id: u64) {
        if let Some(op) = self.running.iter_mut().find(|op| op.id == id) {
            op.cancelled = true;
        }
    }

    pub(super) fn cancel_all(&mut self) {
        for op in &mut self.running { op.cancelled = true; }
    }
}

// Command bodies run synchronously on a blocking thread. Nested captures,
// batches and exchanges on that thread share one identity and cancellation
// lifetime, including time spent outside the worker mutex.
pub(super) struct Operation {
    docs: super::UncertainDocs,
    id: u64,
}

// Scoped to the caller's existing operation. Keep its cancellation visible
// to status, publication and all work after the recovery requests finish.
pub(super) struct Cleanup {
    docs: super::UncertainDocs,
    id: u64,
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        let mut guard = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(op) = guard.operations.running.iter_mut().find(|op| op.id == self.id) {
            op.cleanup_depth -= 1;
        }
    }
}

impl Operation {
    pub(super) fn begin(docs: &super::UncertainDocs, command: &str) -> Result<Self, HostError> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let mut guard = docs.lock().unwrap_or_else(|e| e.into_inner());
        Self::check(&guard)?;
        let running = &mut guard.operations.running;
        let thread = thread::current().id();
        let id = if let Some(op) = running.iter_mut().find(|op| op.thread == thread) {
            op.depth += 1;
            op.id
        } else {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            running.push(RunningOperation {
                id, thread, command: command.into(), started: Instant::now(), depth: 1, cancelled: false, cleanup_depth: 0,
            });
            id
        };
        Ok(Self { docs: docs.clone(), id })
    }

    pub(super) fn cleanup(docs: &super::UncertainDocs) -> Option<Cleanup> {
        let mut guard = docs.lock().unwrap_or_else(|e| e.into_inner());
        let op = guard.operations.running.iter_mut().find(|op| op.thread == thread::current().id())?;
        op.cleanup_depth += 1;
        Some(Cleanup { docs: docs.clone(), id: op.id })
    }

    fn check(guard: &super::NativeDocumentGuard) -> Result<(), HostError> {
        if matches!(guard.restart, Some(super::RestartKind::Full(_)))
            || guard.operations.current().is_some_and(|op| op.cancelled && (op.cleanup_depth == 0 || guard.restart.is_some()))
        {
            return Err(HostError::new("CANCELLED", "Engine operation cancelled"));
        }
        Ok(())
    }

    pub(super) fn start_exchange(&self, pid: Option<u32>) -> Result<(), HostError> {
        let mut guard = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        Self::check(&guard)?;
        guard.operations.exchange = pid.map(|pid| (self.id, pid));
        Ok(())
    }

    fn lock_active(&self) -> Result<std::sync::MutexGuard<'_, super::NativeDocumentGuard>, String> {
        let guard = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(guard.restart, Some(super::RestartKind::Full(_))) || !guard.operations.running.iter().any(|op| op.id == self.id && !op.cancelled) {
            return Err("CANCELLED: Engine operation cancelled".into());
        }
        Ok(guard)
    }

    pub(super) fn check_active(&self) -> Result<(), String> {
        self.lock_active().map(drop)
    }

    // Encoding and inference can finish long after the worker lock is released.
    pub(super) fn finish<T>(&self, result: T) -> Result<T, String> {
        self.check_active()?;
        Ok(result)
    }

    // Serialize the handoff to a separately cancellable background job.
    pub(super) fn admit<T>(&self, launch: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        let _guard = self.lock_active()?;
        launch()
    }

    // false means AlreadyExists: publish_numbered can safely try the next suffix.
    pub(super) fn publish_new(&self, staged: &super::ExportStage, dest: &Path) -> Result<bool, String> {
        self.publish_with_link(staged, dest, |src, dst| std::fs::hard_link(src, dst))
    }

    fn publish_with_link(
        &self, staged: &super::ExportStage, dest: &Path,
        link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    ) -> Result<bool, String> {
        self.publish_with(staged, dest, link, rename_exclusive, |src, dst| {
            let mut buf = vec![0; 128 * 1024];
            loop {
                self.check_active()?;
                let n = src.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 { return Ok(()); }
                dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            }
        })
    }

    fn publish_with(
        &self, staged: &super::ExportStage, dest: &Path,
        link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
        rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
        copy: impl FnOnce(&mut std::fs::File, &mut std::fs::File) -> Result<(), String>,
    ) -> Result<bool, String> {
        use std::io::ErrorKind;
        let failure = |e| format!("Failed publishing {}: {e}", dest.display());
        let guard = self.lock_active()?;
        let path = staged.verified_path()?;
        match link(path, dest) {
            Ok(()) => return Ok(true),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(false),
            Err(e) if link_unavailable(&e) => {}
            Err(e) => return Err(failure(e)),
        }
        // The verified stage is already private and on the destination filesystem.
        match rename(staged.verified_path()?, dest) {
            Ok(()) => return Ok(true),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(false),
            Err(e) if exclusive_unavailable(&e) => {}
            Err(e) => return Err(failure(e)),
        }
        drop(guard);

        // exFAT may support neither primitive. Reserve the name before copying.
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // GENERIC_WRITE | DELETE, for deletion by handle on failure.
            options.share_mode(0).access_mode(0x40000000 | 0x00010000);
        }
        self.check_active()?;
        let mut dest_file = match options.open(dest) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => return Ok(false),
            Err(e) => return Err(failure(e)),
        };
        let write = |dst: &mut std::fs::File| {
            let mut src = std::fs::File::open(staged.verified_path()?).map_err(failure)?;
            if !staged.matches_file(&src.metadata().map_err(failure)?) {
                return Err("Export staging file was replaced".into());
            }
            copy(&mut src, dst).map_err(|e| format!("Failed publishing {}: {e}", dest.display()))?;
            dst.flush().and_then(|_| dst.sync_all()).map_err(failure)?;
            self.check_active()
        };
        if let Err(err) = write(&mut dest_file) {
            remove_partial(&dest_file, dest);
            return Err(err);
        }
        Ok(true)
    }

    // Admission and the final atomic rename are serialized with cancellation.
    // Encoding and writing the staged output must happen outside this lock.
    pub(super) fn publish(&self, staged: &Path, dest: &Path) -> Result<(), String> {
        let _guard = self.lock_active()?;
        std::fs::rename(staged, dest).map_err(|e| format!("Failed finalizing export: {e}"))
    }
}

// Keep the newly created handle live so its inode cannot be reused.
// Never follow a replacement symlink, even one pointing at our file.
#[cfg(unix)]
fn remove_partial(file: &std::fs::File, dest: &Path) {
    use std::os::unix::fs::MetadataExt;
    if let (Ok(owned), Ok(current)) = (file.metadata(), dest.symlink_metadata()) {
        if current.nlink() == 1 && (owned.dev(), owned.ino()) == (current.dev(), current.ino()) {
            let _ = std::fs::remove_file(dest);
        }
    }
}

#[cfg(windows)]
fn remove_partial(file: &std::fs::File, _: &Path) {
    use std::os::windows::io::AsRawHandle;
    #[link(name = "kernel32")]
    extern "system" {
        fn SetFileInformationByHandle(file: *mut std::ffi::c_void, class: u32, info: *const u8, size: u32) -> i32;
    }
    // SAFETY: FileDispositionInfo takes a FILE_DISPOSITION_INFO (one BOOLEAN).
    unsafe { SetFileInformationByHandle(file.as_raw_handle(), 4, &1, 1); }
}

#[cfg(not(any(unix, windows)))]
fn remove_partial(_: &std::fs::File, _: &Path) {}

// std::fs::rename can replace a concurrent writer. Use the OS no-replace primitive.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_exclusive(src: &Path, dest: &Path) -> std::io::Result<()> {
    use std::ffi::{c_char, CString};
    use std::os::unix::ffi::OsStrExt;
    let src = CString::new(src.as_os_str().as_bytes())?;
    let dest = CString::new(dest.as_os_str().as_bytes())?;
    // SAFETY: both NUL-terminated paths remain live for the entire call.
    #[cfg(target_os = "macos")]
    let rc = unsafe {
        extern "C" { fn renamex_np(src: *const c_char, dst: *const c_char, flags: u32) -> i32; }
        const RENAME_EXCL: u32 = 4;
        renamex_np(src.as_ptr(), dest.as_ptr(), RENAME_EXCL)
    };
    #[cfg(target_os = "linux")]
    let rc = unsafe {
        extern "C" {
            fn renameat2(from: i32, src: *const c_char, to: i32, dst: *const c_char, flags: u32) -> i32;
        }
        const AT_FDCWD: i32 = -100;
        const RENAME_NOREPLACE: u32 = 1;
        renameat2(AT_FDCWD, src.as_ptr(), AT_FDCWD, dest.as_ptr(), RENAME_NOREPLACE)
    };
    if rc == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

#[cfg(windows)]
fn rename_exclusive(src: &Path, dest: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" { fn MoveFileExW(src: *const u16, dst: *const u16, flags: u32) -> i32; }
    fn wide(path: &Path) -> std::io::Result<Vec<u16>> {
        let mut path: Vec<_> = path.as_os_str().encode_wide().collect();
        if path.contains(&0) { return Err(std::io::ErrorKind::InvalidInput.into()); }
        path.push(0);
        Ok(path)
    }
    let (src, dest) = (wide(src)?, wide(dest)?);
    // SAFETY: both buffers are live and NUL-terminated. Zero flags forbid
    // replacement and cross-volume copying.
    if unsafe { MoveFileExW(src.as_ptr(), dest.as_ptr(), 0) } != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn rename_exclusive(_: &Path, _: &Path) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

fn link_unavailable(error: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    error.kind() == ErrorKind::PermissionDenied || exclusive_unavailable(error)
        || (cfg!(windows) && error.raw_os_error() == Some(1314))
}

fn exclusive_unavailable(error: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    if matches!(error.kind(), ErrorKind::Unsupported | ErrorKind::CrossesDevices) {
        return true;
    }
    // Some platforms map these to Uncategorized instead of Unsupported.
    match error.raw_os_error() {
        #[cfg(target_os = "macos")]
        Some(22 | 45 | 78 | 102) => true, // EINVAL, ENOTSUP, ENOSYS, EOPNOTSUPP
        #[cfg(target_os = "linux")]
        Some(22 | 38 | 95) => true, // EINVAL, ENOSYS, EOPNOTSUPP
        #[cfg(windows)]
        Some(1 | 17 | 50 | 87) => true, // invalid function, different device, unsupported, invalid parameter
        _ => false,
    }
}

impl Drop for Operation {
    fn drop(&mut self) {
        let mut guard = self.docs.lock().unwrap_or_else(|e| e.into_inner());
        let ops = &mut guard.operations;
        if let Some(index) = ops.running.iter().position(|op| op.id == self.id) {
            ops.running[index].depth -= 1;
            if ops.running[index].depth == 0 {
                ops.running.remove(index);
                if ops.exchange.is_some_and(|(id, _)| id == self.id) { ops.exchange = None; }
            }
        }
    }
}

fn worker_dir_owner_alive(name: &str, dir: &Path) -> bool {
    // 1. If a live WorkerProfile holds an exclusive OS lock on `.lock`, never delete it.
    let lock_path = dir.join(".lock");
    if lock_path.exists() {
        match std::fs::OpenOptions::new().read(true).write(true).open(&lock_path) {
            Ok(f) => match f.try_lock() {
                Ok(()) => {
                    let _ = f.unlock();
                }
                Err(_) => return true,
            },
            Err(_) => return true,
        }
    }
    // 2. Parse `<pid>` from `gimp-next-worker-<pid>-<seq>` and verify the owning process is dead.
    let rest = match name.strip_prefix("gimp-next-worker-") {
        Some(r) => r,
        None => return true,
    };
    let pid_str = rest.split('-').next().unwrap_or("");
    let Ok(pid) = pid_str.parse::<u32>() else {
        return true;
    };
    process_is_alive(pid)
}

#[cfg(unix)]
pub(crate) fn process_is_alive(pid: u32) -> bool {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    // Signal zero checks for existence. EPERM also means the process is live.
    unsafe { kill(pid as i32, 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(1) }
}

#[cfg(windows)]
pub(crate) fn process_is_alive(pid: u32) -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
        fn WaitForSingleObject(handle: *mut std::ffi::c_void, timeout: u32) -> u32;
        fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
    }
    unsafe {
        let handle = OpenProcess(0x00100000, 0, pid); // SYNCHRONIZE
        if handle.is_null() {
            return std::io::Error::last_os_error().raw_os_error() != Some(87); // invalid PID
        }
        let alive = WaitForSingleObject(handle, 0) != 0;
        CloseHandle(handle);
        alive
    }
}

/// Sweeps stale orphaned worker temp dirs (`gimp-next-worker-*` whose owning process is dead
/// and unlocked, older than 2h) and stale staging subdirs under `config_dir` (older than 24h)
/// so temp dirs never accumulate on disk without ever touching a live worker or standalone GIMP.
pub fn sweep_stale_temp_dirs(config_dir: &Path) {
    use std::time::Duration;
    let is_older_than = |path: &Path, age: Duration| -> bool {
        std::fs::metadata(path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|e| e >= age)
    };
    sweep_temp_roots(config_dir, &env::temp_dir(), is_older_than);
}

fn sweep_temp_roots(config_dir: &Path, tmp_root: &Path, is_older_than: impl Fn(&Path, std::time::Duration) -> bool) {
    use std::time::Duration;
    if let Ok(entries) = std::fs::read_dir(&tmp_root) {
        let two_hours = Duration::from_secs(2 * 60 * 60);
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let Some(name) = p.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with("gimp-next-worker-")
                && !worker_dir_owner_alive(name, &p)
                && is_older_than(&p, two_hours)
            {
                let _ = std::fs::remove_dir_all(&p);
            }
        }
    }
    let one_day = Duration::from_secs(24 * 60 * 60);
    // mcp-jobs and assist-jobs contain linked source files referenced by saved projects.
    for sub in [
        "external-imports",
        "photo-merge-tmp",
        "vision-work",
        "gen-expand-tmp",
        "window-captures",
    ] {
        let dir = config_dir.join(sub);
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if is_older_than(&p, one_day) {
                    if p.is_dir() {
                        let _ = std::fs::remove_dir_all(&p);
                    } else {
                        let _ = std::fs::remove_file(&p);
                    }
                }
            }
        }
    }
}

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

/// Kills the active worker process ONLY when a request is genuinely in flight.
/// Returns `false` and leaves an idle worker running if no request is active.
pub(super) fn cancel_active_request(docs: &super::UncertainDocs) -> bool {
    let mut guard = docs.lock().unwrap_or_else(|e| e.into_inner());
    if guard.restart.is_some() || !guard.pending.is_empty() { return false; }
    let Some((id, pid)) = guard.operations.exchange else { return false; };
    if !kill_worker_pid(pid) { return false; }
    guard.operations.cancel(id);
    true
}

pub(super) fn kill_worker_pid(pid: u32) -> bool {
    #[cfg(unix)]
    let status = crate::cli_command("kill").args(["-9", &pid.to_string()]).status();
    #[cfg(windows)]
    let status = crate::cli_command("taskkill").args(["/F", "/PID", &pid.to_string()]).status();

    if !status.is_ok_and(|s| s.success()) {
        return false;
    }
    let _ = ACTIVE_WORKER_PID.compare_exchange(pid, 0, Ordering::SeqCst, Ordering::SeqCst);
    true
}

pub const PROTOCOL_VERSION: u64 = 1;
pub const MAX_JSON_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_BIN_BYTES: usize = 32 * 1024 * 1024;
const STDERR_RING_CAPACITY: usize = 120;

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
    registry::lookup(command).is_some_and(|meta| meta.json_allowed)
}

pub fn allowed_json_commands() -> &'static [&'static str] {
    registry::allowed_json_commands()
}

pub fn validate_command_arguments(command: &str, arguments: &Value) -> Result<(), HostError> {
    if !arguments.is_object() {
        return Err(HostError::new(
            "INVALID_ARGUMENT",
            "Command arguments must be a JSON object",
        ));
    }

    match command {
        "filter.mask" if arguments.get("action").and_then(Value::as_str) == Some("import") =>
            validate_abs_path(arguments.get("path"), "path"),
        "smart.attach" | "document.open" | "document.importImage" | "layer.placeLinked" | "layer.repairLink" => {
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
        "layer.pastePng" => {
            validate_abs_path(arguments.get("path"), "path")?;
            if let Some(path) = arguments.get("iccPath") {
                validate_abs_path(Some(path), "iccPath")?;
            }
            Ok(())
        }
        "document.finalizeImport" => {
            for key in ["exifPath", "xmpPath"] {
                if let Some(path) = arguments.get(key) {
                    validate_abs_path(Some(path), key)?;
                }
            }
            Ok(())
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

const F0_FIXTURE_DIR: &str = "modernization/fixtures/f0";

// Packaged apps must not discover QA fixtures in a developer's build tree.
#[cfg(not(any(debug_assertions, test)))]
pub fn locate_repo_root() -> Option<PathBuf> {
    None
}

#[cfg(any(debug_assertions, test))]
pub fn locate_repo_root() -> Option<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    {
        if root.join(F0_FIXTURE_DIR).is_dir() {
            return Some(root.to_path_buf());
        }
    }

    if let Ok(exe) = env::current_exe() {
        for ancestor in exe.ancestors() {
            if ancestor.join(F0_FIXTURE_DIR).is_dir() {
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
    default_fixtures_for_root(locate_repo_root())
}

fn default_fixtures_for_root(repo_root: Option<PathBuf>) -> DefaultFixtures {
    let repo_root = repo_root
        .as_deref()
        .filter(|root| root.is_absolute() && root.is_dir())
        .and_then(Path::to_str);
    let fixture_path = |name: &str| {
        repo_root
            .map(|root| Path::new(root).join(F0_FIXTURE_DIR).join(name))
            .filter(|path| path.is_file())
            .map(|path| path.display().to_string())
            .unwrap_or_default()
    };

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
        repo_root: repo_root.unwrap_or_default().to_owned(),
        f0_path: fixture_path("f0.xcf"),
        f0_missing_op_path: fixture_path("f0-missing-op.xcf"),
        default_save_dir: default_save_dir.display().to_string(),
    }
}

struct WorkerProfile(PathBuf, Option<std::fs::File>);

impl WorkerProfile {
    fn create() -> Result<Self, HostError> {
        let path = env::temp_dir().join(crate::unique_work_stem("gimp-next-worker"));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|e| HostError::new(
            "WORKER_SPAWN_FAILED", format!("Cannot create worker profile: {e}")))?;
        let lock_file = std::fs::OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(path.join(".lock"))
            .ok()
            .and_then(|f| if f.try_lock().is_ok() { Some(f) } else { None });
        Ok(Self(path, lock_file))
    }
}

impl Drop for WorkerProfile {
    fn drop(&mut self) {
        // Release the OS lock before deleting the profile directory (required on Windows).
        self.1.take();
        if let Err(e) = std::fs::remove_dir_all(&self.0) {
            if e.kind() != std::io::ErrorKind::NotFound {
                eprintln!("Could not remove worker profile: {e}");
            }
        }
    }
}

pub struct WorkerHost {
    pub(super) uncertain_docs: super::UncertainDocs,
    profile: Option<WorkerProfile>,
    #[cfg(test)]
    pub(crate) max_undo_levels: Option<u32>,
    #[cfg(test)]
    pub(crate) cancel_after_reply: Option<&'static str>,
    #[cfg(test)]
    pub(crate) pad_request_id: Option<(&'static str, usize)>,
    child: Option<Child>,
    stdin: Option<BufWriter<ChildStdin>>,
    stdout: Option<BufReader<ChildStdout>>,
    stderr_log: Arc<Mutex<VecDeque<String>>>,
    worker_path: Option<PathBuf>,
    session_id: Option<String>,
    gimp_version: Option<String>,
    spawn_count: u64,
    // Host lifetime, independent of the child process and its document revisions.
    exchange_seq: u64,
    crashed: bool,
    last_exit_note: Option<String>,
}

impl WorkerHost {
    pub fn new() -> Self {
        let worker_path = locate_worker_binary().ok();
        Self {
            #[cfg(test)]
            max_undo_levels: None,
            #[cfg(test)]
            cancel_after_reply: None,
            #[cfg(test)]
            pad_request_id: None,
            uncertain_docs: Default::default(),
            child: None,
            profile: None,
            stdin: None,
            stdout: None,
            stderr_log: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAPACITY))),
            worker_path,
            session_id: None,
            gimp_version: None,
            spawn_count: 0,
            exchange_seq: 0,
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
            self.profile = None;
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
        self.profile = None;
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

        let mut cmd = crate::cli_command(&bin_path);
        #[cfg(test)]
        if let Some(limit) = self.max_undo_levels {
            cmd.env("GIMP_NEXT_TEST_MAX_UNDO_LEVELS", limit.to_string());
        }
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
                let prev = env::var("PATH").unwrap_or_default();
                let next = if prev.is_empty() {
                    worker_dir.display().to_string()
                } else {
                    format!("{};{prev}", worker_dir.display())
                };
                cmd.env("PATH", next);
            }
        }

        let profile = WorkerProfile::create()?;
        // Confine GIMP's own temporary dirs (`gimp-3.2-*`) and GEGL swap inside the RAII profile dir
        // so shutting down or killing the worker never leaks directories into the host $TMPDIR.
        let child_tmp = profile.0.join("tmp");
        let _ = std::fs::create_dir_all(&child_tmp);
        cmd.env("TMPDIR", &child_tmp)
            .env("TEMP", &child_tmp)
            .env("TMP", &child_tmp);
        cmd.arg("--gimpdir").arg(&profile.0);
        let guard = self.check_cancellation()?;
        let mut child = cmd.spawn().map_err(|err| {
            HostError::new(
                "WORKER_SPAWN_FAILED",
                format!("Failed to spawn {}: {err}", bin_path.display()),
            )
        })?;

        drop(guard);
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
        self.profile = Some(profile);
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
        self.check_cancellation()?.enter(self.session_id.clone());
        self.gimp_version = ping_resp
            .pointer("/data/gimpVersion")
            .and_then(Value::as_str)
            .map(ToString::to_string);

        Ok(())
    }

    fn check_cancellation(&self) -> Result<std::sync::MutexGuard<'_, super::NativeDocumentGuard>, HostError> {
        let guard = self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner());
        Operation::check(&guard)?;
        Ok(guard)
    }

    pub fn ensure_started(&mut self) -> Result<(), HostError> {
        let interrupted = match &self.check_cancellation()?.restart {
            Some(super::RestartKind::InterruptedExchange(restart)) => Some(restart.clone()),
            _ => None,
        };
        if let Some(restart) = interrupted {
            restart.finish(self).map_err(|err| HostError::new("RESTART_FAILED", err))?;
        }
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

    pub(super) fn exchange_seq(&self) -> u64 { self.exchange_seq }

    pub fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    /// Pair a session-level response (e.g. the document list) with the worker
    /// that produced it, before the caller releases the worker lock.
    pub fn request_in_live_session(
        &mut self,
        command: &str,
        arguments: Value,
    ) -> Result<(String, Value), HostError> {
        self.ensure_started()?;
        let session = self.session_id().ok_or_else(||
            HostError::new("STALE_SESSION", "Worker session is unavailable"))?.to_owned();
        let (env, _, _) = self.request_bound(command, Some(&session), None, None, None, arguments)?;
        Ok((session, env))
    }

    pub fn request_session(
        &mut self,
        command: &str,
        args: Value,
    ) -> Result<(Value, Vec<u8>, u64), HostError> {
        self.request_bound(command, None, None, None, None, args)
    }

    #[cfg(test)]
    pub fn request(
        &mut self,
        command: &str,
        document: Option<&str>,
        incarnation: Option<u64>,
        base_revision: Option<i64>,
        arguments: Value,
    ) -> Result<(Value, Vec<u8>, f64), HostError> {
        self.ensure_started()?;
        self.send_raw(command, document, incarnation, base_revision, arguments)
    }

    pub(super) fn close_temporary(
        &mut self, session: &str, document: &str, incarnation: u64,
    ) -> Result<Value, HostError> {
        let _cleanup = Operation::cleanup(&self.uncertain_docs);
        self.request_bound("document.close", Some(session), Some(document), Some(incarnation), None, json!({}))
            .map(|(env, _, _)| env)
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
        // At the worker boundary a missing binding is as stale as a mismatched one.
        super::validate_doc_session(document, expected_session)
            .map_err(|err| HostError::new("STALE_SESSION", err.message))?;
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
        self.exchange_seq += 1;
        let request_id = format!("req-{}", self.exchange_seq);

        // Use a valid echoed correlation ID to put one compound step over
        // the real worker frame limit without synthesizing an error reply.
        #[cfg(test)]
        let request_id = match self.pad_request_id {
            Some((cmd, n)) if cmd == command => request_id + &"x".repeat(n),
            _ => request_id,
        };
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
        // Serialize admission with restart_worker so a cancel can never fall
        // between the final check and publication of the PID to interrupt.
        let operation = Operation::begin(&self.uncertain_docs, command)?;
        operation.start_exchange(self.child.as_ref().map(Child::id))?;
        let timeout_secs = request_timeout_secs(command);
        let io_result = self.exchange_frame(&json_bytes, timeout_secs);
        self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner()).operations.exchange = None;
        let host_ms = started.elapsed().as_secs_f64() * 1000.0;

        let (resp_json_bytes, resp_bin_bytes) = match io_result {
            Ok(pair) => pair,
            Err(io_err) => {
                let exit_note = self.handle_transport_failure(&io_err);
                return Err(HostError::new("ENGINE_EXITED", exit_note));
            }
        };

        let mut resp_val = self.decode_response(command, document, incarnation, &resp_json_bytes)?;

        if let Some(obj) = resp_val.as_object_mut() {
            obj.insert("exchangeSeq".into(), json!(self.exchange_seq));
            obj.insert("hostMs".to_string(), json!(round_ms(host_ms)));
        }
        // Keep the originating session attached when the UI stores a snapshot
        // separately from its envelope (notably for deferred recovery saves).
        let session = resp_val.get("session").cloned();
        if let Some(snapshot) = resp_val.pointer_mut("/data/snapshot").and_then(Value::as_object_mut) {
            snapshot.insert("exchangeSeq".into(), json!(self.exchange_seq));
            if let Some(session) = session {
                snapshot.insert("session".into(), session);
            }
        }

        if let (Some(session), Some(doc), Some(inc)) = (self.session_id(), document, incarnation) {
            self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner())
                .observe(command, session, doc, inc, &resp_val);
        }
        // Deterministic cancellation between real worker exchanges.
        #[cfg(test)]
        if self.cancel_after_reply == Some(command) && resp_val["ok"] == true {
            self.cancel_after_reply = None;
            self.uncertain_docs.lock().unwrap().operations.cancel(operation.id);
        }
        Ok((resp_val, resp_bin_bytes, host_ms))
    }

    fn decode_response(
        &self, command: &str, document: Option<&str>, incarnation: Option<u64>, bytes: &[u8],
    ) -> Result<Value, HostError> {
        serde_json::from_slice(bytes).map_err(|e| {
            if let (Some(session), Some(doc), Some(inc)) = (self.session_id(), document, incarnation) {
                if super::command_schemas::mutates_document(command) {
                    self.uncertain_docs.lock().unwrap_or_else(|e| e.into_inner())
                        .uncertain(session, doc, inc, Some(self.exchange_seq));
                }
            }
            HostError::new(
                "PROTOCOL_ERROR",
                format!("Worker returned malformed JSON: {e}"),
            )
        })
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
                        let _ = crate::cli_command("kill")
                            .args(["-9", &pid.to_string()])
                            .status();
                    }
                    #[cfg(windows)]
                    {
                        let _ = crate::cli_command("taskkill")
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

        self.profile = None;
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

    pack_binary_frame(&meta, pixels)
}

pub fn pack_binary_frame(meta: &Value, pixels: &[u8]) -> Result<Vec<u8>, HostError> {
    let mut meta_bytes = serde_json::to_vec(meta)
        .map_err(|e| HostError::new("SERIALIZE_ERROR", e.to_string()))?;

    // JSON permits trailing spaces. Include them in the length so the pixel
    // offset after the u32 header is valid for a zero-copy Float32Array.
    meta_bytes.resize(meta_bytes.len().next_multiple_of(4), b' ');
    let mut packed = Vec::with_capacity(4 + meta_bytes.len() + pixels.len());
    let len = u32::try_from(meta_bytes.len())
        .map_err(|_| HostError::new("SERIALIZE_ERROR", "Frame metadata too large"))?;
    packed.extend_from_slice(&len.to_le_bytes());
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
    fn default_fixtures_without_absolute_root_keeps_save_directory() {
        for root in [None, Some(PathBuf::from("."))] {
            let fixtures = default_fixtures_for_root(root);
            assert_eq!(fixtures.repo_root, "");
            assert_eq!(fixtures.f0_path, "");
            assert_eq!(fixtures.f0_missing_op_path, "");
            let save_dir = Path::new(&fixtures.default_save_dir);
            assert!(save_dir.is_absolute() && save_dir.is_dir());
        }
    }

    #[test]
    fn default_fixtures_only_exposes_existing_sample_files() {
        use std::fs;
        let root = env::temp_dir().join(crate::unique_work_stem("default-fixtures"));
        fs::create_dir(&root).unwrap();
        let fixtures = default_fixtures_for_root(Some(root.clone()));
        assert_eq!(Path::new(&fixtures.repo_root), root);
        assert_eq!(fixtures.f0_path, "");
        assert_eq!(fixtures.f0_missing_op_path, "");

        let dir = root.join(F0_FIXTURE_DIR);
        fs::create_dir_all(&dir).unwrap();
        let layered = dir.join("f0.xcf");
        let protected = dir.join("f0-missing-op.xcf");
        fs::write(&layered, b"sample").unwrap();
        let fixtures = default_fixtures_for_root(Some(root.clone()));
        assert_eq!(Path::new(&fixtures.f0_path), layered);
        assert_eq!(fixtures.f0_missing_op_path, "");

        fs::rename(&layered, &protected).unwrap();
        fs::create_dir(&layered).unwrap();
        let fixtures = default_fixtures_for_root(Some(root.clone()));
        assert_eq!(fixtures.f0_path, "");
        assert_eq!(Path::new(&fixtures.f0_missing_op_path), protected);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn default_fixtures_finds_both_repo_samples() {
        let fixtures = default_fixtures();
        let root = Path::new(&fixtures.repo_root);
        assert!(root.is_absolute() && root.is_dir());
        for sample in [&fixtures.f0_path, &fixtures.f0_missing_op_path] {
            let path = Path::new(sample);
            assert!(path.is_absolute() && path.is_file(), "invalid sample: {path:?}");
        }
    }

    #[test]
    fn active_keeps_oldest_operation_until_exchange_or_cancel() {
        let docs = crate::UncertainDocs::default();
        let long = Operation::begin(&docs, "batch").unwrap();
        thread::scope(|scope| {
            scope.spawn(|| {
                let short = Operation::begin(&docs, "tether_poll_folder").unwrap();
                let active = || docs.lock().unwrap().operations.active().unwrap().operation_id;
                assert_eq!(active(), long.id);
                short.start_exchange(Some(42)).unwrap();
                assert_eq!(active(), short.id);
                short.start_exchange(None).unwrap();
                assert_eq!(active(), long.id);
                docs.lock().unwrap().operations.cancel(long.id);
                assert_eq!(active(), short.id);
            });
        });
    }

    fn exfat_unsupported(_: &Path, _: &Path) -> std::io::Result<()> {
        #[cfg(target_os = "macos")]
        return Err(std::io::Error::from_raw_os_error(45));
        #[cfg(not(target_os = "macos"))]
        Err(std::io::ErrorKind::Unsupported.into())
    }

    #[test]
    fn exfat_numbered_collisions_copy_only_the_winning_file() {
        use std::fs;
        let dir = env::temp_dir().join(crate::unique_work_stem("exfat-numbered"));
        fs::create_dir(&dir).unwrap();
        let op = Operation::begin(&Default::default(), "export").unwrap();
        let mut staged = crate::ExportStage::new(&dir, "png").unwrap();
        staged.create_file().unwrap().write_all(b"encoded").unwrap();
        let mut copies = 0;
        for (i, dest) in crate::batch_output_candidates(Path::new("photo.jpg"), &dir, "png").take(4).enumerate() {
            if i < 3 { fs::write(&dest, b"existing").unwrap(); }
            let published = op.publish_with(&staged, &dest, exfat_unsupported, exfat_unsupported, |src, out| {
                copies += 1;
                std::io::copy(src, out).map(|_| ()).map_err(|e| e.to_string())
            }).unwrap();
            assert_eq!((published, copies), (i == 3, usize::from(i == 3)));
            assert_eq!(fs::read(dest).unwrap(), if published { &b"encoded"[..] } else { b"existing" });
        }
        drop(staged);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round12_failed_cancelled_and_racing_copies_never_unlink_the_destination() {
        let dir = env::temp_dir().join(crate::unique_work_stem("private-copy"));
        std::fs::create_dir(&dir).unwrap();
        let mut staged = crate::ExportStage::new(&dir, "png").unwrap();
        staged.create_file().unwrap().write_all(b"encoded").unwrap();
        for case in ["failure", "cancel", "collision"] {
            let docs = crate::UncertainDocs::default();
            let op = Operation::begin(&docs, "export").unwrap();
            let dest = dir.join(format!("{case}.png"));
            let result = op.publish_with(&staged, &dest, exfat_unsupported, |src, dst| {
                if case == "collision" { std::fs::write(dst, b"other writer")?; }
                exfat_unsupported(src, dst)
            }, |_, out| {
                out.write_all(b"partial").unwrap();
                #[cfg(unix)]
                {
                    std::fs::remove_file(&dest).unwrap();
                    std::fs::write(&dest, b"other writer").unwrap();
                }
                if case == "failure" { return Err(std::io::ErrorKind::StorageFull.to_string()); }
                docs.lock().unwrap().operations.cancel_all();
                Ok(())
            });
            match case {
                "failure" => assert!(result.unwrap_err().contains("Failed publishing")),
                "cancel" => assert!(result.unwrap_err().contains("CANCELLED")),
                _ => assert!(!result.unwrap()),
            }
            if cfg!(unix) || case == "collision" { assert_eq!(std::fs::read(dest).unwrap(), b"other writer"); }
            else { assert!(!dest.exists()); }
        }
        drop(staged);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), if cfg!(unix) { 3 } else { 1 });
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn exfat_exclusive_create_handles_collisions_cancellation_and_replacement() {
        use std::fs;
        let dir = env::temp_dir().join(crate::unique_work_stem("exfat"));
        fs::create_dir(&dir).unwrap();
        for case in ["success", "collision", "failure", "cancel", "replacement", "linked"] {
            let docs = crate::UncertainDocs::default();
            let op = Operation::begin(&docs, "export").unwrap();
            let mut staged = crate::ExportStage::new(&dir, "png").unwrap();
            staged.create_file().unwrap().write_all(b"encoded").unwrap();
            let dest = dir.join("image.png");
            if case == "collision" { fs::write(&dest, b"existing").unwrap(); }
            let mut copies = 0;
            let result = op.publish_with(&staged, &dest, exfat_unsupported, exfat_unsupported, |src, out| {
                copies += 1;
                if case != "success" {
                    out.write_all(b"partial").unwrap();
                    if case == "cancel" {
                        docs.lock().unwrap().operations.cancel_all();
                        return Ok(());
                    }
                    #[cfg(unix)]
                    if case == "replacement" {
                        fs::remove_file(&dest).unwrap();
                        fs::write(&dest, b"replacement").unwrap();
                    }
                    #[cfg(unix)]
                    if case == "linked" { fs::hard_link(&dest, dir.join("other.png")).unwrap(); }
                    return Err("copy failed".into());
                }
                std::io::copy(src, out).unwrap();
                Ok(())
            });
            drop(staged);
            match case {
                "success" => {
                    assert!(result.unwrap());
                    assert_eq!(copies, 1);
                    assert_eq!(fs::read(&dest).unwrap(), b"encoded");
                }
                "collision" => {
                    assert!(!result.unwrap());
                    assert_eq!(copies, 0);
                    assert_eq!(fs::read(&dest).unwrap(), b"existing");
                }
                "replacement" if cfg!(unix) => {
                    assert!(result.is_err());
                    assert_eq!(fs::read(&dest).unwrap(), b"replacement");
                }
                "linked" if cfg!(unix) => {
                    assert!(result.is_err());
                    assert_eq!(fs::read(&dest).unwrap(), b"partial");
                    fs::remove_file(dir.join("other.png")).unwrap();
                }
                _ => {
                    assert!(result.unwrap_err().contains(if case == "cancel" { "CANCELLED" } else { "copy failed" }));
                    assert!(!dest.exists());
                }
            }
            if dest.exists() { fs::remove_file(dest).unwrap(); }
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn round11_exclusive_copy_fallback_preserves_intervening_file() {
        use std::io::ErrorKind;
        let dir = std::env::temp_dir().join(crate::unique_work_stem("no-links"));
        std::fs::create_dir(&dir).unwrap();
        let op = Operation::begin(&Default::default(), "export").unwrap();
        let mut staged = crate::ExportStage::new(&dir, "png").unwrap();
        staged.create_file().unwrap().write_all(b"encoded").unwrap();
        let taken = dir.join("image.png");
        assert!(!op.publish_with_link(&staged, &taken, |_, dest| {
            std::fs::write(dest, b"intervening").unwrap();
            Err(ErrorKind::Unsupported.into())
        }).unwrap());
        assert_eq!(std::fs::read(taken).unwrap(), b"intervening");
        for kind in [ErrorKind::Unsupported, ErrorKind::PermissionDenied, ErrorKind::CrossesDevices] {
            let mut staged = crate::ExportStage::new(&dir, "png").unwrap();
            staged.create_file().unwrap().write_all(b"encoded").unwrap();
            let dest = dir.join(format!("image-{kind:?}.png"));
            assert!(op.publish_with_link(&staged, &dest, |_, _| Err(kind.into())).unwrap());
            assert_eq!(std::fs::read(dest).unwrap(), b"encoded");
        }
        let source = staged.path.clone();
        drop(staged);
        assert!(!source.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn round11_cancelled_local_result_is_discarded_after_exchange() {
        let docs = super::super::UncertainDocs::default();
        let op = Operation::begin(&docs, "local_depth_map_bytes").unwrap();
        drop(Operation::begin(&docs, "layer.exportPixels").unwrap());
        assert_eq!(op.finish(1).unwrap(), 1);
        docs.lock().unwrap().operations.cancel_all();
        assert!(op.finish(vec![1, 2, 3]).unwrap_err().contains("CANCELLED"));
    }

    #[test]
    fn wave20_request_bound_rejects_missing_session_before_startup() {
        for session in [None, Some(""), Some("   ")] {
            let mut host = WorkerHost::new();
            let error = host.request_bound("document.state", session, Some("doc-1"), Some(1), None, json!({}))
                .unwrap_err();
            assert_eq!(error.code, "STALE_SESSION");
            assert_eq!((host.spawn_count, host.exchange_seq()), (0, 0));
            assert!(host.child.is_none() && host.session_id().is_none());
        }
    }

    #[test]
    fn wave18_undecodable_mutation_marks_native_uncertainty() {
        let mut host = WorkerHost::new();
        host.session_id = Some("W1".into());
        host.uncertain_docs.lock().unwrap().enter(host.session_id.clone());
        let deep = format!("{}0{}", "[".repeat(130), "]".repeat(130));
        for command in ["document.snapshot", "layer.rename"] {
            host.exchange_seq += 1;
            let error = host.decode_response(command, Some("doc-1"), Some(1), deep.as_bytes()).unwrap_err();
            assert_eq!(error.code, "PROTOCOL_ERROR");
            let guard = host.uncertain_docs.lock().unwrap();
            assert_eq!(guard.pending.get(&("W1".into(), "doc-1".into(), 1)).copied(),
                (command == "layer.rename").then_some(host.exchange_seq));
        }
    }

    #[test]
    fn stale_sweep_keeps_linked_assets_and_removes_only_old_external_imports() {
        let root = env::temp_dir().join(crate::unique_work_stem("sweep"));
        for sub in ["mcp-jobs", "assist-jobs", "external-imports"] {
            for age in ["old", "fresh"] {
                let dir = root.join(sub).join(age);
                std::fs::create_dir_all(&dir).unwrap();
                std::fs::write(dir.join("linked.png"), b"source").unwrap();
            }
        }
        sweep_temp_roots(&root, &root, |p, limit| {
            limit.as_secs() == 86400 && p.ends_with("old")
        });
        for sub in ["mcp-jobs", "assist-jobs", "external-imports"] {
            assert!(root.join(sub).join("fresh/linked.png").exists());
            assert_eq!(root.join(sub).join("old/linked.png").exists(), sub != "external-imports");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn binary_frame_alignment_covers_every_json_length_remainder() {
        for n in 0..4 {
            let header = json!({"id": "x".repeat(n)});
            let frame = pack_binary_frame(&header, &[1, 2, 3, 4]).unwrap();
            let offset = 4 + u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
            assert_eq!(offset % 4, 0);
            assert_eq!(serde_json::from_slice::<Value>(&frame[4..offset]).unwrap(), header);
            assert_eq!(&frame[offset..], &[1, 2, 3, 4]);
        }
    }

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

        let profile = host.profile.as_ref().unwrap().0.clone();
        assert!(profile.is_dir());
        let docs = host.uncertain_docs.clone();
        docs.lock().unwrap().uncertain(&sess1, &doc1, inc1, Some(host.exchange_seq()));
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

        let close = host.request_bound("document.close", Some(&sess1), Some(&doc1), Some(inc1), None, json!({}));
        assert_eq!(close.unwrap_err().code, "ENGINE_EXITED");
        {
            let mut guard = docs.lock().unwrap();
            assert!(guard.exit_veto(0));
            guard.discard((sess1.clone(), doc1.clone(), inc1));
            assert!(guard.authorize_exit());
            assert!(!guard.exit_veto(0));
        }
        let crashed_status = host.status();
        assert!(!crashed_status.running);
        assert!(crashed_status.crashed);
        assert!(!profile.exists());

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

        let restarted_profile = host.profile.as_ref().unwrap().0.clone();
        host.shutdown();
        assert!(!restarted_profile.exists());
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
