use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_GENERATIONS: usize = 2;
static MANIFEST_LOCK: Mutex<()> = Mutex::new(());
static MANIFEST_SEQ: AtomicU64 = AtomicU64::new(0);
static SECONDARY_INSTANCE: AtomicBool = AtomicBool::new(false);

/// Cross-process OS file lock guarding single-instance ownership of recovery cleanup.
/// If a second NeuralChroma process launches while another holds this lock, the OS keeps
/// the lock until the primary process exits or crashes, and the secondary instance avoids
/// quarantining or deleting checkpoints owned by the live primary instance.
pub struct AppInstanceLock {
    _file: fs::File,
}

impl AppInstanceLock {
    pub fn try_acquire(config_dir: &Path) -> Result<Option<Self>, String> {
        fs::create_dir_all(config_dir).map_err(|e| format!("Create config dir: {e}"))?;
        let lock_path = config_dir.join("neuralchroma.instance.lock");
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .map_err(|e| format!("Open instance lock: {e}"))?;
        match file.try_lock() {
            Ok(()) => {
                SECONDARY_INSTANCE.store(false, Ordering::SeqCst);
                Ok(Some(Self { _file: file }))
            }
            Err(_) => {
                SECONDARY_INSTANCE.store(true, Ordering::SeqCst);
                Ok(None)
            }
        }
    }
}

pub fn is_secondary_instance() -> bool {
    SECONDARY_INSTANCE.load(Ordering::SeqCst)
}

// Serialize the entire read/modify/rename cycle across app instances. A live
// writer keeps an OS lock too, so a long checksum cannot be mistaken for a crash.
struct ManifestLock {
    path: PathBuf,
    file: fs::File,
}

impl ManifestLock {
    fn acquire(root: &Path) -> Result<Self, String> {
        use std::time::{Duration, Instant};
        fs::create_dir_all(root).map_err(|e| format!("Create recovery directory: {e}"))?;
        let path = root.join("manifest.lock");
        let stale = |metadata: std::io::Result<fs::Metadata>| {
            metadata.and_then(|m| m.modified()).ok()
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age >= Duration::from_secs(60))
        };
        let start = Instant::now();
        let mut delay = Duration::from_millis(5);
        loop {
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(file) => {
                    let guard = Self { path, file };
                    guard.file.try_lock().map_err(|e| format!("Lock recovery manifest: {e}"))?;
                    return Ok(guard);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    if let Ok(file) = fs::OpenOptions::new().write(true).open(&path) {
                        if stale(file.metadata()) && file.try_lock().is_ok()
                            && stale(fs::metadata(&path))
                            && fs::remove_file(&path).is_ok() {
                            continue;
                        }
                    }
                    if start.elapsed() >= Duration::from_secs(10) {
                        return Err("Timed out waiting for the recovery manifest lock".into());
                    }
                    std::thread::sleep(delay);
                    delay = (delay * 2).min(Duration::from_millis(100));
                }
                Err(e) => return Err(format!("Create recovery manifest lock: {e}")),
            }
        }
    }
}

impl Drop for ManifestLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn in_flight_checkpoints() -> &'static Mutex<HashSet<PathBuf>> {
    static SET: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(HashSet::new()))
}

/// RAII lease reserving a unique checkpoint path while the worker writes its XCF,
/// preventing concurrent checkpoint writers from colliding and preventing
/// `list_recoverable` from quarantining an in-flight write.
pub struct CheckpointWriteLease {
    path: PathBuf,
}

impl CheckpointWriteLease {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for CheckpointWriteLease {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_checkpoints().lock() {
            set.remove(&self.path);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryEntry {
    #[serde(default)]
    pub owner_pid: Option<u32>,
    pub doc_key: String,
    pub display_name: String,
    pub source_path: String,
    pub revision: u64,
    pub width: u32,
    pub height: u32,
    pub saved_at_ms: u64,
    pub generation: u64,
    pub checkpoint_path: String,
    pub sha256: String,
    #[serde(default)]
    pub source_saved_at_ms: Option<u64>,
    #[serde(default)]
    pub source_sha256: Option<String>,
    #[serde(default)]
    pub source_exists: bool,
    #[serde(default)]
    pub source_current_mtime_ms: Option<u64>,
    #[serde(default)]
    pub source_changed_externally: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoveryManifest {
    schema: u32,
    entries: Vec<RecoveryEntry>,
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn recovery_root(config_dir: &Path) -> PathBuf {
    config_dir.join("recovery")
}

fn manifest_path(root: &Path) -> PathBuf {
    root.join("manifest.json")
}

/// Generates a collision-free checkpoint key combining a short readable prefix with a
/// 16-hex-char SHA-256 digest of the FULL doc_key (fixing D3 long-path prefix collisions!).
pub fn sanitize_key(raw: &str) -> String {
    let mut prefix = String::with_capacity(20);
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            prefix.push(ch);
        } else {
            prefix.push('_');
        }
        if prefix.len() >= 20 {
            break;
        }
    }
    if prefix.is_empty() {
        prefix.push_str("doc");
    }
    let h = sha256_bytes(raw.as_bytes());
    let mut hash_hex = String::with_capacity(16);
    for b in &h[..8] {
        hash_hex.push_str(&format!("{b:02x}"));
    }
    format!("{prefix}-{hash_hex}")
}

/// Generates a unique per-session UUID recovery key for untitled or newly imported documents (fixing D4).
#[allow(dead_code)]
pub fn generate_recovery_uuid() -> String {
    let mut raw = [0u8; 16];
    if getrandom::getrandom(&mut raw).is_err() {
        let ts = now_ms();
        raw[..8].copy_from_slice(&ts.to_le_bytes());
        raw[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    let mut hex = String::with_capacity(32);
    for b in raw {
        hex.push_str(&format!("{b:02x}"));
    }
    format!("rec-{hex}")
}

fn same_file_path(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(ca), Ok(cb)) => ca == cb,
        _ => false,
    }
}

impl RecoveryManifest {
    fn references_checkpoint(&self, path: &Path) -> bool {
        self.entries.iter().any(|e| same_file_path(Path::new(&e.checkpoint_path), path))
    }
}

impl RecoveryEntry {
    fn same_checkpoint(&self, other: &Self) -> bool {
        self.doc_key == other.doc_key && self.generation == other.generation
            && self.checkpoint_path == other.checkpoint_path && self.saved_at_ms == other.saved_at_ms
            && self.sha256 == other.sha256
    }

    fn owned_elsewhere(&self) -> bool {
        match self.owner_pid {
            Some(pid) => pid != std::process::id() && crate::worker::process_is_alive(pid),
            None => is_secondary_instance(), // Legacy manifests predate ownership stamps.
        }
    }
}

fn ensure_writable(manifest: &RecoveryManifest, key: &str) -> Result<(), String> {
    if manifest.entries.iter().any(|e| e.doc_key == key && e.owned_elsewhere()) {
        return Err("Another running instance owns this document's recovery checkpoint".into());
    }
    Ok(())
}

// None means create only. Check under both locks before allocating and again
// after saveCopy, since another instance can publish and exit during the write.
fn check_previous(manifest: &RecoveryManifest, key: &str, expected: Option<&RecoveryEntry>) -> Result<u64, String> {
    ensure_writable(manifest, key)?;
    match (manifest.entries.iter().find(|entry| entry.doc_key == key), expected) {
        (None, None) => Ok(0),
        (Some(current), Some(previous)) if current.same_checkpoint(previous) => Ok(current.generation),
        _ => Err("Recovery checkpoint changed in another session. Save your work to a new project.".into()),
    }
}

/// Atomically allocates a unique, non-colliding checkpoint destination under
/// `MANIFEST_LOCK`, avoiding open source paths, currently registered manifest
/// paths, and any concurrent in-flight checkpoint writes.
pub fn begin_checkpoint_write(
    config_dir: &Path,
    doc_key: &str,
    avoid_paths: &[&str],
    expected_previous: Option<&RecoveryEntry>,
) -> Result<CheckpointWriteLease, String> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = recovery_root(config_dir);
    fs::create_dir_all(&root).map_err(|e| format!("Cannot create recovery dir: {e}"))?;
    let _lock = ManifestLock::acquire(&root)?;
    let manifest = load_manifest_raw(&root)?;
    let prev_gen = check_previous(&manifest, doc_key, expected_previous)?;
    let safe = sanitize_key(doc_key);
    let mut in_flight = in_flight_checkpoints()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut avoid: Vec<PathBuf> = avoid_paths
        .iter()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect();
    for entry in &manifest.entries {
        avoid.push(PathBuf::from(&entry.checkpoint_path));
    }
    for active in in_flight.iter() {
        avoid.push(active.clone());
    }
    let max_slots = (MAX_GENERATIONS as u64).max(2) + 2;
    let mut chosen = None;
    for offset in 0..max_slots {
        let slot = ((prev_gen + offset) % max_slots) + 1;
        // The manifest lock is released while the worker writes the checkpoint.
        let candidate = root.join(format!("{safe}-gen{slot}-{}.xcf", std::process::id()));
        if !avoid.iter().any(|p| same_file_path(&candidate, p)) {
            chosen = Some(candidate);
            break;
        }
    }
    let path = chosen.unwrap_or_else(|| {
        let seq = MANIFEST_SEQ.fetch_add(1, Ordering::Relaxed);
        root.join(format!(
            "{safe}-gen{}-{}-{seq}.xcf",
            prev_gen + max_slots + 1,
            std::process::id()
        ))
    });
    in_flight.insert(path.clone());
    Ok(CheckpointWriteLease { path })
}

#[allow(dead_code)]
pub fn next_checkpoint_path(config_dir: &Path, doc_key: &str, generation: u64) -> Result<PathBuf, String> {
    next_checkpoint_path_avoiding(config_dir, doc_key, generation, &[])
}

/// Picks the next recovery checkpoint path while guaranteeing it NEVER collides
/// with the open document's source/active path (preventing `"Choose a different
/// destination from the source file"` loops when editing a recovered document).
pub fn next_checkpoint_path_avoiding(
    config_dir: &Path,
    doc_key: &str,
    generation: u64,
    avoid_paths: &[&str],
) -> Result<PathBuf, String> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = recovery_root(config_dir);
    fs::create_dir_all(&root).map_err(|e| format!("Cannot create recovery dir: {e}"))?;
    let safe = sanitize_key(doc_key);
    let avoid: Vec<PathBuf> = avoid_paths
        .iter()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .collect();
    let max_slots = (MAX_GENERATIONS as u64).max(2) + 2;
    for offset in 0..max_slots {
        let slot = ((generation + offset) % max_slots) + 1;
        let candidate = root.join(format!("{safe}-gen{slot}.xcf"));
        if !avoid.iter().any(|p| same_file_path(&candidate, p)) {
            return Ok(candidate);
        }
    }
    Ok(root.join(format!("{safe}-gen{}.xcf", generation + max_slots + 1)))
}

fn load_manifest_raw(root: &Path) -> Result<RecoveryManifest, String> {
    // Only a missing index means first use. Never publish an empty replacement
    // after a read failure, a truncated write, or a downgrade from a newer app.
    let bytes = match fs::read(manifest_path(root)) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(RecoveryManifest { schema: 1, entries: Vec::new() });
        }
        Err(e) => return Err(format!("Cannot read recovery manifest: {e}")),
    };
    let manifest: RecoveryManifest = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid recovery manifest: {e}"))?;
    if manifest.schema != 1 {
        return Err(format!("Unsupported recovery manifest version {}", manifest.schema));
    }
    Ok(manifest)
}

fn save_manifest_atomic(root: &Path, manifest: &RecoveryManifest) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("Cannot create recovery dir: {e}"))?;
    let seq = MANIFEST_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = root.join(format!("manifest.json.tmp-{}-{seq}", std::process::id()));
    let dst = manifest_path(root);
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("Cannot serialize recovery manifest: {e}"))?;
    // Flush the replacement before it can supersede the only index. This
    // also surfaces delayed write failures before we retire any checkpoints.
    let mut file = fs::File::create_new(&tmp)
        .map_err(|e| format!("Cannot create recovery manifest: {e}"))?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all())
        .map_err(|e| format!("Cannot write recovery manifest: {e}"))
        .and_then(|_| {
            drop(file);
            fs::rename(&tmp, &dst).map_err(|e| format!("Cannot commit recovery manifest: {e}"))
        });
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

// XCF projects can be several gigabytes. Hash directly from the open file,
// distinguishing bad content from a temporary failure to read good content.
fn file_digest(path: &Path, require_xcf: bool) -> io::Result<Option<String>> {
    let mut input = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    if require_xcf {
        let mut magic = [0; 8];
        match input.read_exact(&mut magic) {
            Ok(()) if &magic == b"gimp xcf" => hasher.update(magic),
            Ok(()) => return Ok(None),
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
            Err(e) => return Err(e),
        }
    }
    io::copy(&mut input, &mut hasher)?;
    Ok(Some(format!("{:x}", hasher.finalize())))
}

fn quarantine_file(root: &Path, file_path: &Path) {
    if !file_path.exists() {
        return;
    }
    let qdir = root.join("quarantine");
    let _ = fs::create_dir_all(&qdir);
    if let Some(name) = file_path.file_name() {
        let _ = fs::rename(file_path, qdir.join(name));
    }
}

fn file_mtime_ms(path: &Path) -> Option<u64> {
    fs::metadata(path)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn file_fingerprint(path: &Path) -> (Option<u64>, Option<String>) {
    if !path.is_file() {
        return (None, None);
    }
    let mtime = file_mtime_ms(path);
    let sha = file_digest(path, false).ok().flatten();
    (mtime, sha)
}

fn refresh_source_status(entry: &mut RecoveryEntry) {
    if entry.source_path.is_empty() {
        entry.source_exists = false;
        entry.source_current_mtime_ms = None;
        entry.source_changed_externally = false;
        return;
    }
    let src = Path::new(&entry.source_path);
    if !src.is_file() {
        entry.source_exists = false;
        entry.source_current_mtime_ms = None;
        entry.source_changed_externally = false;
        return;
    }
    entry.source_exists = true;
    let (cur_mtime, cur_sha) = file_fingerprint(src);
    entry.source_current_mtime_ms = cur_mtime;
    entry.source_changed_externally = match (&entry.source_sha256, &cur_sha) {
        (Some(orig), Some(now)) => orig != now,
        _ => match (entry.source_saved_at_ms, cur_mtime) {
            (Some(orig_m), Some(now_m)) => now_m != orig_m,
            _ => false,
        },
    };
}

/// Diagnostics can still run when recovery storage is unavailable.
pub fn list_recoverable(config_dir: &Path) -> Vec<RecoveryEntry> {
    try_list_recoverable(config_dir).unwrap_or_else(|e| {
        eprintln!("Could not read recovery data: {e}");
        Vec::new()
    })
}

/// Verify checkpoints and inspect the source files before offering to reopen them.
pub fn try_list_recoverable(config_dir: &Path) -> Result<Vec<RecoveryEntry>, String> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = recovery_root(config_dir);
    if !root.try_exists().map_err(|e| format!("Cannot inspect recovery directory: {e}"))? {
        return Ok(Vec::new());
    }
    let lock = match ManifestLock::acquire(&root) {
        Ok(lock) => Some(lock),
        Err(e) => {
            eprintln!("Skipping recovery cleanup: {e}");
            None
        }
    };
    let mut manifest = load_manifest_raw(&root)?;
    let mut valid = Vec::new();
    let mut protected = Vec::new();
    let mut invalid = Vec::new();

    let in_flight_snapshot: HashSet<PathBuf> = in_flight_checkpoints()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    for mut entry in manifest.entries.drain(..) {
        if entry.owned_elsewhere() {
            protected.push(entry);
            continue;
        }
        let cp = PathBuf::from(&entry.checkpoint_path);
        if in_flight_snapshot.iter().any(|p| same_file_path(&cp, p)) {
            // Never quarantine a checkpoint path currently being written concurrently.
            refresh_source_status(&mut entry);
            valid.push(entry);
            continue;
        }
        match file_digest(&cp, true) {
            Ok(Some(digest)) if digest == entry.sha256 => {
                refresh_source_status(&mut entry);
                valid.push(entry);
            }
            Err(e) if e.kind() != io::ErrorKind::NotFound => protected.push(entry),
            _ if lock.is_some() && !is_secondary_instance() => invalid.push(cp),
            _ => protected.push(entry),
        }
    }

    valid.sort_by(|a, b| b.saved_at_ms.cmp(&a.saved_at_ms));
    if !invalid.is_empty() {
        let updated = RecoveryManifest {
            schema: 1,
            entries: valid.iter().cloned().chain(protected).collect(),
        };
        // Older recovery entries can share a path. Verify all entries
        // and commit the surviving references before moving any files.
        match save_manifest_atomic(&root, &updated) {
            Ok(()) => {
                for cp in invalid {
                    if !updated.references_checkpoint(&cp) {
                        quarantine_file(&root, &cp);
                    }
                }
            }
            Err(e) => eprintln!("Skipping recovery cleanup: {e}"),
        }
    }
    Ok(valid)
}

pub fn record_checkpoint(
    config_dir: &Path,
    doc_key: String,
    display_name: String,
    source_path: String,
    revision: u64,
    width: u32,
    height: u32,
    checkpoint_path: &Path,
    expected_previous: Option<&RecoveryEntry>,
) -> Result<RecoveryEntry, String> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = recovery_root(config_dir);
    // Recheck under the cross-process manifest lock after the worker write.
    let _lock = ManifestLock::acquire(&root)?;
    let mut manifest = load_manifest_raw(&root)?;
    let prev_gen = check_previous(&manifest, &doc_key, expected_previous)?;
    if manifest.entries.iter().any(|e| same_file_path(Path::new(&e.checkpoint_path), checkpoint_path) && e.owned_elsewhere()) {
        return Err("Another running instance owns this checkpoint file".into());
    }
    let Some(digest) = file_digest(checkpoint_path, true)
        .map_err(|e| format!("Cannot read checkpoint file for verification: {e}"))? else {
        let _ = fs::remove_file(checkpoint_path);
        return Err("Checkpoint file is not a valid XCF archive".to_string());
    };

    // Each save starts a new key. Keep the original fingerprint across the
    // intervening autosaves, even if the source is temporarily unavailable.
    let previous = manifest.entries.iter()
        .find(|e| e.doc_key == doc_key && e.source_path == source_path);
    let mut entry = RecoveryEntry {
        owner_pid: Some(std::process::id()),
        doc_key: doc_key.clone(),
        display_name,
        source_path,
        revision,
        width,
        height,
        saved_at_ms: now_ms(),
        generation: prev_gen + 1,
        checkpoint_path: checkpoint_path.display().to_string(),
        sha256: digest,
        source_saved_at_ms: previous.and_then(|e| e.source_saved_at_ms),
        source_sha256: previous.and_then(|e| e.source_sha256.clone()),
        source_exists: false,
        source_current_mtime_ms: None,
        source_changed_externally: false,
    };
    if previous.is_some() {
        refresh_source_status(&mut entry);
    } else if !entry.source_path.is_empty() {
        let source = Path::new(&entry.source_path);
        entry.source_exists = source.is_file();
        (entry.source_saved_at_ms, entry.source_sha256) = file_fingerprint(source);
        entry.source_current_mtime_ms = entry.source_saved_at_ms;
    }

    manifest.entries.retain(|e| e.doc_key != doc_key);
    manifest.entries.insert(0, entry.clone());
    manifest.schema = 1;
    save_manifest_atomic(&root, &manifest)?;
    Ok(entry)
}

#[cfg(test)]
pub fn discard_doc(config_dir: &Path, doc_key: &str) -> Result<(), String> {
    discard_if_current(config_dir, doc_key, None).map(|_| ())
}

#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiscardStatus {
    Deleted,
    Absent,
    Replaced,
}

/// Compare while holding both manifest locks. A queued cleanup must never
/// remove another tab's replacement, even if its revision happens to match.
pub fn discard_if_current(config_dir: &Path, doc_key: &str, expected: Option<&RecoveryEntry>) -> Result<DiscardStatus, String> {
    let _guard = MANIFEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let root = recovery_root(config_dir);
    if !root.try_exists().map_err(|e| format!("Cannot inspect recovery directory: {e}"))? {
        return Ok(DiscardStatus::Absent);
    }
    let _lock = ManifestLock::acquire(&root)?;
    let mut manifest = load_manifest_raw(&root)?;
    if !manifest.entries.iter().any(|e| e.doc_key == doc_key) {
        return Ok(DiscardStatus::Absent);
    }
    if let Some(written) = expected {
        if written.doc_key != doc_key || !manifest.entries.iter().any(|e| e.same_checkpoint(written)) {
            return Ok(DiscardStatus::Replaced);
        }
    }
    ensure_writable(&manifest, doc_key)?;
    let to_remove: Vec<String> = manifest
        .entries
        .iter()
        .filter(|e| e.doc_key == doc_key)
        .map(|e| e.checkpoint_path.clone())
        .collect();
    manifest.entries.retain(|e| e.doc_key != doc_key);
    // Publish the new manifest before removing any files it used to reference.
    save_manifest_atomic(&root, &manifest)?;
    for cp in &to_remove {
        if !manifest.references_checkpoint(Path::new(cp)) {
            let _ = fs::remove_file(cp);
        }
    }
    let safe = sanitize_key(doc_key);
    let prefix = format!("{safe}-gen");
    let in_flight = in_flight_checkpoints().lock().unwrap_or_else(|e| e.into_inner());
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                let Some(slot) = fname.strip_prefix(&prefix).and_then(|s| s.strip_suffix(".xcf")) else {
                    continue;
                };
                // Other instances may still be writing a new unregistered generation.
                let ours = slot.split('-').nth(1).is_none_or(|pid| pid.parse() == Ok(std::process::id()));
                if ours && !in_flight.contains(&p) && !manifest.references_checkpoint(&p) {
                    let _ = fs::remove_file(&p);
                }
            }
        }
    }
    Ok(DiscardStatus::Deleted)
}

/// Hardware-accelerated FIPS 180-4 SHA-256 returning 32 raw digest bytes (via `sha2` crate).
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

#[cfg(test)]
pub fn sha256_hex(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autosave_preserves_an_unreadable_or_newer_manifest() {
        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let root = recovery_root(&dir);
        let cp = next_checkpoint_path(&dir, "new", 0).unwrap();
        fs::write(&cp, b"gimp xcf new work").unwrap();
        for contents in [r#"{"schema":1,"entries":["#, r#"{"schema":2,"entries":[]}"#] {
            fs::write(manifest_path(&root), contents).unwrap();
            assert!(begin_checkpoint_write(&dir, "new", &[], None).is_err());
            assert!(record_checkpoint(&dir, "new".into(), "New".into(), String::new(),
                                      1, 2, 2, &cp, None).is_err());
            assert!(discard_doc(&dir, "new").is_err());
            assert!(try_list_recoverable(&dir).is_err());
            assert_eq!(fs::read_to_string(manifest_path(&root)).unwrap(), contents);
            assert!(cp.exists());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_read_error_is_not_proof_of_a_corrupt_checkpoint() {
        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let path = next_checkpoint_path(&dir, "doc", 0).unwrap();
        fs::write(&path, b"gimp xcf valid").unwrap();
        let rec = record_checkpoint(&dir, "doc".into(), "Project".into(), String::new(),
                                    1, 2, 2, &path, None).unwrap();
        // A directory gives a deterministic read error even when running as root.
        let backup = path.with_extension("saved");
        fs::rename(&path, &backup).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(list_recoverable(&dir).is_empty());
        assert!(path.is_dir());
        fs::remove_dir(&path).unwrap();
        fs::rename(&backup, &path).unwrap();
        assert!(list_recoverable(&dir)[0].same_checkpoint(&rec));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stale_recovery_entry_cannot_quarantine_a_valid_shared_file() {
        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let root = recovery_root(&dir);
        let cp = next_checkpoint_path(&dir, "project", 0).unwrap();
        fs::write(&cp, b"gimp xcf current").unwrap();
        let current = record_checkpoint(&dir, "project".into(), "Project".into(), String::new(),
                                        1, 2, 2, &cp, None).unwrap();
        let mut stale = current.clone();
        stale.doc_key = "legacy".into();
        stale.sha256 = sha256_hex(b"gimp xcf previous");
        for entries in [vec![stale.clone(), current.clone()], vec![current.clone(), stale]] {
            save_manifest_atomic(&root, &RecoveryManifest { schema: 1, entries }).unwrap();
            let found = try_list_recoverable(&dir).unwrap();
            assert_eq!(found.len(), 1);
            assert!(found[0].same_checkpoint(&current));
            assert_eq!(fs::read(&cp).unwrap(), b"gimp xcf current");
            assert_eq!(load_manifest_raw(&root).unwrap().entries.len(), 1);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn later_autosaves_keep_the_original_comparison_point() {
        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let cp = next_checkpoint_path(&dir, "project", 0).unwrap();
        let source = dir.join("project.xcf");
        fs::write(&source, b"gimp xcf original").unwrap();
        let publish = |rev, previous| {
            let dest = next_checkpoint_path(&dir, "project", rev).unwrap();
            fs::write(&dest, b"gimp xcf edits").unwrap();
            record_checkpoint(&dir, "project".into(), "Project".into(),
                              source.display().to_string(), rev, 2, 2, &dest, previous).unwrap()
        };
        let first = publish(0, None);
        assert_eq!(Path::new(&first.checkpoint_path), cp);
        fs::write(&source, b"gimp xcf external changes").unwrap();
        let second = publish(1, Some(&first));
        assert!(second.source_changed_externally);
        assert_eq!(second.source_sha256, first.source_sha256);
        assert!(list_recoverable(&dir)[0].source_changed_externally);
        fs::write(&source, b"gimp xcf original").unwrap();
        assert!(!list_recoverable(&dir)[0].source_changed_externally);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    #[cfg(unix)]
    fn live_foreign_checkpoint_survives_discard_and_replacement_until_owner_exits() {
        let dir = std::env::temp_dir().join(crate::unique_work_stem("foreign-recovery"));
        let root = recovery_root(&dir);
        let cp = next_checkpoint_path(&dir, "project", 0).unwrap();
        fs::write(&cp, b"gimp xcf v014 original").unwrap();
        let record = |path: &Path| record_checkpoint(&dir, "project".into(), "a".into(), String::new(), 1, 2, 2, path, None);
        let mut entry = record(&cp).unwrap();
        assert_eq!(entry.owner_pid, Some(std::process::id()));
        let mut legacy = serde_json::to_value(&entry).unwrap();
        legacy.as_object_mut().unwrap().remove("ownerPid");
        assert!(serde_json::from_value::<RecoveryEntry>(legacy).unwrap().owner_pid.is_none());
        let mut owner = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        entry.owner_pid = Some(owner.id());
        save_manifest_atomic(&root, &RecoveryManifest { schema: 1, entries: vec![entry] }).unwrap();
        let other = root.join("replacement.xcf");
        fs::write(&other, b"gimp xcf v014 new").unwrap();
        assert!(begin_checkpoint_write(&dir, "project", &[], None).is_err());
        assert!(record(&other).is_err());
        assert!(discard_doc(&dir, "project").is_err());
        assert!(list_recoverable(&dir).is_empty());
        assert_eq!(load_manifest_raw(&root).unwrap().entries[0].owner_pid, Some(owner.id()));
        assert_eq!(fs::read(&cp).unwrap(), b"gimp xcf v014 original");
        owner.kill().unwrap();
        owner.wait().unwrap();
        assert_eq!(list_recoverable(&dir).len(), 1);
        discard_doc(&dir, "project").unwrap();
        assert!(!cp.exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn crashed_writer_cannot_be_overwritten_by_another_recovered_session() {
        const CHILD_DIR: &str = "NC_RECOVERY_CHILD_DIR";
        let publish = |dir: &Path, path: &Path, previous: Option<&RecoveryEntry>| {
            record_checkpoint(dir, "rec-shared".into(), "Project".into(), "/project.xcf".into(),
                              7, 2, 2, path, previous)
        };
        if let Some(dir) = std::env::var_os(CHILD_DIR) {
            let dir = PathBuf::from(dir);
            let original = list_recoverable(&dir).pop();
            let lease = begin_checkpoint_write(&dir, "rec-shared", &[], original.as_ref()).unwrap();
            let bytes: &[u8] = if original.is_some() { b"gimp xcf child edits" } else { b"gimp xcf original" };
            fs::write(lease.path(), bytes).unwrap();
            publish(&dir, lease.path(), original.as_ref()).unwrap();
            std::process::exit(42); // Crash after publication, with no cleanup.
        }

        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let publish_and_crash = || {
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .arg("crashed_writer_cannot_be_overwritten_by_another_recovered_session")
                .env(CHILD_DIR, &dir).status().unwrap();
            assert_eq!(status.code(), Some(42));
        };
        publish_and_crash();
        let original = list_recoverable(&dir).remove(0);
        let pending = begin_checkpoint_write(&dir, "rec-shared", &[], Some(&original)).unwrap();
        fs::write(pending.path(), b"gimp xcf stale edits").unwrap();
        publish_and_crash();
        let latest = list_recoverable(&dir).remove(0);
        assert_eq!(latest.generation, original.generation + 1);
        assert!(begin_checkpoint_write(&dir, "rec-shared", &[], None).is_err());
        assert!(begin_checkpoint_write(&dir, "rec-shared", &[], Some(&original)).is_err());
        assert!(publish(&dir, pending.path(), Some(&original)).is_err());
        assert!(publish(&dir, pending.path(), None).is_err());
        let mut wrong_digest = latest.clone();
        wrong_digest.sha256 = original.sha256.clone();
        assert!(publish(&dir, pending.path(), Some(&wrong_digest)).is_err());
        discard_if_current(&dir, "rec-shared", Some(&original)).unwrap();
        assert!(list_recoverable(&dir)[0].same_checkpoint(&latest));
        assert_eq!(fs::read(&latest.checkpoint_path).unwrap(), b"gimp xcf child edits");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn delayed_discard_cannot_remove_a_replacement_at_the_same_revision() {
        let dir = std::env::temp_dir().join(generate_recovery_uuid());
        let write = |bytes: &[u8], previous: Option<&RecoveryEntry>| {
            let lease = begin_checkpoint_write(&dir, "project", &[], previous).unwrap();
            fs::write(lease.path(), bytes).unwrap();
            record_checkpoint(&dir, "project".into(), "Project".into(), String::new(),
                7, 2, 2, lease.path(), previous).unwrap()
        };
        let old = write(b"gimp xcf old", None);
        let new = write(b"gimp xcf replacement", Some(&old));
        assert_eq!(discard_if_current(&dir, "project", Some(&old)).unwrap(), DiscardStatus::Replaced);
        assert_eq!(list_recoverable(&dir)[0].checkpoint_path, new.checkpoint_path);
        assert_eq!(fs::read(&new.checkpoint_path).unwrap(), b"gimp xcf replacement");
        assert_eq!(discard_if_current(&dir, "project", Some(&new)).unwrap(), DiscardStatus::Deleted);
        assert_eq!(discard_if_current(&dir, "project", Some(&new)).unwrap(), DiscardStatus::Absent);
        assert!(list_recoverable(&dir).is_empty());
        assert!(!Path::new(&new.checkpoint_path).exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sha256_matches_standard_vector() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn wave2_manifest_lock_serializes_writers_and_reaps_stale_files() {
        let root = std::env::temp_dir().join(generate_recovery_uuid());
        let lock = ManifestLock::acquire(&root).unwrap();
        let path = root.join("manifest.lock");
        let old = SystemTime::now() - std::time::Duration::from_secs(90);
        lock.file.set_modified(old).unwrap();
        std::thread::scope(|scope| {
            let waiter = scope.spawn(|| ManifestLock::acquire(&root).unwrap());
            std::thread::sleep(std::time::Duration::from_millis(50));
            assert!(!waiter.is_finished(), "live writer was evicted");
            drop(lock);
            drop(waiter.join().unwrap());
        });
        assert!(!path.exists());
        fs::File::create(&path).unwrap().set_modified(old).unwrap();
        drop(ManifestLock::acquire(&root).unwrap());
        assert!(!path.exists());
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn concurrent_checkpoint_writes_preserve_all_documents() {
        let dir = std::env::temp_dir().join(format!("nc-recovery-concurrent-{}", generate_recovery_uuid()));
        let barrier = std::sync::Barrier::new(8);
        std::thread::scope(|scope| {
            for i in 0..8 {
                let (dir, barrier) = (&dir, &barrier);
                scope.spawn(move || {
                    let key = format!("doc-{i}");
                    let path = next_checkpoint_path(dir, &key, 0).unwrap();
                    fs::write(&path, b"gimp xcf v014 test").unwrap();
                    barrier.wait();
                    record_checkpoint(dir, key.clone(), key, String::new(), 1, 32, 32, &path, None).unwrap();
                });
            }
        });
        assert_eq!(list_recoverable(&dir).len(), 8);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn quarantines_corrupted_checkpoint_and_keeps_valid() {
        let dir = std::env::temp_dir().join("gimp-next-recovery-unit");
        let _ = fs::remove_dir_all(&dir);

        let cp = next_checkpoint_path(&dir, "doc-1", 0).expect("cp path");
        fs::write(&cp, b"gimp xcf v014 fake payload").expect("write");
        let rec = record_checkpoint(
            &dir,
            "doc-1".into(),
            "f0.xcf".into(),
            "/orig/f0.xcf".into(),
            3,
            1024,
            768,
            &cp,
            None,
        )
        .expect("record");
        assert_eq!(list_recoverable(&dir).len(), 1);
        assert_eq!(list_recoverable(&dir)[0].sha256, rec.sha256);

        // Corrupt the checkpoint file -> startup must quarantine and hide it
        fs::write(&cp, b"gimp xcf CORRUPTED").expect("corrupt");
        assert!(list_recoverable(&dir).is_empty());
        assert!(recovery_root(&dir).join("quarantine").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn w5_recovery_detects_newer_independent_save_and_preserves_both() {
        let dir = std::env::temp_dir().join("gimp-next-recovery-w5");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("mkdir");

        let orig = dir.join("project.xcf");
        fs::write(&orig, b"gimp xcf v014 original saved state").expect("write orig");

        let cp = next_checkpoint_path(&dir, "w5-doc", 0).expect("cp path");
        fs::write(&cp, b"gimp xcf v014 checkpoint with added title").expect("write cp");

        let rec = record_checkpoint(
            &dir,
            "w5-doc".into(),
            "project.xcf".into(),
            orig.display().to_string(),
            5,
            1024,
            768,
            &cp,
            None,
        )
        .expect("record");
        assert!(rec.source_exists);
        assert!(!rec.source_changed_externally);
        assert!(rec.source_saved_at_ms.is_some());

        // Independent external save modifies original file on disk
        fs::write(&orig, b"gimp xcf v014 independently saved newer version").expect("update orig");

        let found = list_recoverable(&dir);
        assert_eq!(found.len(), 1);
        assert!(found[0].source_exists);
        assert!(
            found[0].source_changed_externally,
            "W5 must flag externally modified original so user can compare both"
        );
        assert!(found[0].source_current_mtime_ms.is_some());
        // Both files intact
        assert_eq!(
            fs::read(&orig).unwrap(),
            b"gimp xcf v014 independently saved newer version"
        );
        assert_eq!(
            fs::read(&cp).unwrap(),
            b"gimp xcf v014 checkpoint with added title"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn d3_long_paths_in_same_folder_never_collide_or_delete_each_others_checkpoints() {
        let dir = std::env::temp_dir().join(format!("gimp-next-rec-d3-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let key_a = "/Users/marco/Library/Mobile Documents/com~apple~CloudDocs/ClientProjects/2026/hero_alpha.xcf";
        let key_b = "/Users/marco/Library/Mobile Documents/com~apple~CloudDocs/ClientProjects/2026/hero_beta.xcf";

        let cp_a = next_checkpoint_path(&dir, key_a, 0).expect("cp a");
        let cp_b = next_checkpoint_path(&dir, key_b, 0).expect("cp b");
        assert_ne!(cp_a, cp_b, "long-path checkpoint filenames must not collide!");

        fs::write(&cp_a, b"gimp xcf v014 alpha").unwrap();
        fs::write(&cp_b, b"gimp xcf v014 beta").unwrap();

        record_checkpoint(&dir, key_a.into(), "hero_alpha.xcf".into(), key_a.into(), 3, 100, 100, &cp_a, None).unwrap();
        record_checkpoint(&dir, key_b.into(), "hero_beta.xcf".into(), key_b.into(), 5, 100, 100, &cp_b, None).unwrap();

        let listed = list_recoverable(&dir);
        assert_eq!(listed.len(), 2, "both checkpoints must survive independently");

        discard_doc(&dir, key_a).unwrap();
        let after = list_recoverable(&dir);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].doc_key, key_b);
        assert!(cp_b.is_file());

        assert_ne!(generate_recovery_uuid(), generate_recovery_uuid());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn next_checkpoint_path_avoiding_never_overwrites_open_recovery_source_file() {
        let dir = std::env::temp_dir().join(format!("gimp-next-rec-avoid-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);

        let key = "rec-4a4edff8-1040-41";
        let open_cp = next_checkpoint_path(&dir, key, 0).expect("initial gen1 path");
        fs::write(&open_cp, b"gimp xcf v014 recovered").unwrap();
        let open_str = open_cp.display().to_string();

        // Across 12 consecutive autosave generations while open_cp is the active document path,
        // next_checkpoint_path_avoiding must NEVER pick open_cp!
        for gen in 0..12 {
            let next = next_checkpoint_path_avoiding(&dir, key, gen, &[open_str.as_str()])
                .expect("avoided path");
            assert_ne!(
                next, open_cp,
                "generation {gen} collided with currently open recovery file {open_str}"
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
