use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

fn default_schema_version() -> u32 {
    1
}

fn default_locale() -> String {
    "system".to_string()
}

fn default_workspace_preset() -> String {
    "essentials".to_string()
}

fn default_density() -> String {
    "comfortable".to_string()
}

fn default_auto_expand_layer() -> bool {
    true
}

fn default_auto_check_updates() -> bool {
    !cfg!(feature = "workday")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentDocument {
    pub path: String,
    pub name: String,
    pub last_opened_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NewDocumentDefaults {
    pub width: u32,
    pub height: u32,
    pub unit: String,
    pub resolution: f64,
    pub precision: String,
    pub background: String,
}

impl Default for NewDocumentDefaults {
    fn default() -> Self {
        Self {
            width: 1920,
            height: 1080,
            unit: "px".to_string(),
            resolution: 300.0,
            precision: "u8-non-linear".to_string(),
            background: "white".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspacePrefs {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub theme: String,
    #[serde(default = "default_locale")]
    pub locale: String,
    #[serde(default = "default_workspace_preset")]
    pub workspace_preset: String,
    #[serde(default = "default_density")]
    pub density: String,
    #[serde(default)]
    pub layout_locked: bool,
    #[serde(default = "default_auto_expand_layer")]
    pub auto_expand_layer: bool,
    #[serde(default)]
    pub auto_start_agent_mcp: bool,
    pub agent_mcp_port: u16,
    #[serde(default = "default_auto_check_updates")]
    pub auto_check_updates: bool,
    #[serde(default = "default_auto_check_updates")]
    pub auto_install_updates: bool,
    #[serde(default)]
    pub show_layer_boundary: bool,
    #[serde(default)]
    pub skipped_update_version: String,
    pub inspector_width: u32,
    pub properties_split_pct: u32,
    pub recent_enabled: bool,
    pub recent_files: Vec<RecentDocument>,
    pub last_new_doc: NewDocumentDefaults,
}

impl Default for WorkspacePrefs {
    fn default() -> Self {
        Self {
            schema_version: 1,
            theme: "dark".to_string(),
            locale: "system".to_string(),
            workspace_preset: "essentials".to_string(),
            density: "comfortable".to_string(),
            layout_locked: false,
            auto_expand_layer: true,
            auto_start_agent_mcp: false,
            agent_mcp_port: 47321,
            auto_check_updates: default_auto_check_updates(),
            auto_install_updates: default_auto_check_updates(),
            show_layer_boundary: false,
            skipped_update_version: String::new(),
            inspector_width: 320,
            properties_split_pct: 58,
            recent_enabled: true,
            recent_files: Vec::new(),
            last_new_doc: NewDocumentDefaults::default(),
        }
    }
}

impl WorkspacePrefs {
    pub fn sanitized(mut self) -> Self {
        if self.agent_mcp_port < 1024 {
            self.agent_mcp_port = 47321;
        }
        if cfg!(feature = "workday") {
            self.auto_check_updates = false;
            self.auto_install_updates = false;
        }
        if self.schema_version == 0 {
            self.schema_version = 1;
        }
        if !matches!(self.theme.as_str(), "dark" | "light" | "system") {
            self.theme = "dark".to_string();
        }
        if !matches!(self.locale.as_str(), "system" | "en" | "es" | "de") {
            self.locale = "system".to_string();
        }
        if !matches!(
            self.workspace_preset.as_str(),
            "essentials" | "photography" | "design" | "illustration" | "retouching" | "advanced"
        ) {
            self.workspace_preset = "essentials".to_string();
        }
        if !matches!(self.density.as_str(), "comfortable" | "compact") {
            self.density = "comfortable".to_string();
        }
        self.inspector_width = self.inspector_width.clamp(260, 480);
        self.properties_split_pct = self.properties_split_pct.clamp(22, 72);
        self.recent_files.truncate(12);
        self.last_new_doc.width = self.last_new_doc.width.clamp(1, 32768);
        self.last_new_doc.height = self.last_new_doc.height.clamp(1, 32768);
        if !self.last_new_doc.resolution.is_finite() {
            self.last_new_doc.resolution = 300.0;
        }
        self.last_new_doc.resolution = self.last_new_doc.resolution.clamp(1.0, 2400.0);
        self
    }
}

/// Safe Mode & channel isolation state evaluated at desktop launch (M8).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SafeModeStatus {
    pub active: bool,
    pub reason: Option<String>,
    pub consecutive_unclean_startups: u32,
    pub channel: String,
    #[serde(default)]
    pub managed_by_hub: bool,
    pub assist_suppressed: bool,
}

impl Default for SafeModeStatus {
    fn default() -> Self {
        Self {
            active: false,
            reason: None,
            consecutive_unclean_startups: 0,
            channel: "stable".to_string(),
            managed_by_hub: cfg!(neural_hub),
            assist_suppressed: false,
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StartupGuardState {
    schema_version: u32,
    consecutive_unclean: u32,
}

pub fn prefs_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("workspace-prefs.json")
}

fn startup_state_path(config_dir: &Path) -> PathBuf {
    config_dir.join("startup-state.json")
}

pub(crate) fn build_config_dir(
    base: PathBuf,
    channel: Option<&str>,
    explicit: Option<&str>,
) -> (PathBuf, String) {
    if cfg!(feature = "workday") {
        // An inherited stable launch environment must never select its profile.
        let root = explicit.map(str::trim).filter(|s| !s.is_empty())
            .map(PathBuf::from).unwrap_or(base);
        return (root.join("channel-workday"), "workday".into());
    }
    resolve_channel_config_dir(base, channel, explicit)
}

/// Isolates settings/recovery directories per release channel (dev / beta / rc / stable)
/// without ever touching stock GIMP's profile directory.
pub fn resolve_channel_config_dir(
    base_dir: PathBuf,
    channel_override: Option<&str>,
    explicit_dir: Option<&str>,
) -> (PathBuf, String) {
    let channel = match channel_override.unwrap_or("stable").trim().to_ascii_lowercase().as_str() {
        "dev" | "development" => "dev".to_string(),
        "beta" => "beta".to_string(),
        "rc" => "rc".to_string(),
        _ => "stable".to_string(),
    };
    if let Some(dir) = explicit_dir.map(str::trim).filter(|s| !s.is_empty()) {
        return (PathBuf::from(dir), channel);
    }
    if channel == "stable" {
        (base_dir, channel)
    } else {
        (base_dir.join(format!("channel-{channel}")), channel)
    }
}

pub fn evaluate_startup_safe_mode(
    config_dir: &Path,
    channel: &str,
    explicit_flag: bool,
) -> SafeModeStatus {
    let _ = fs::create_dir_all(config_dir);
    let path = startup_state_path(config_dir);
    let mut guard: StartupGuardState = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();

    guard.schema_version = 1;
    guard.consecutive_unclean = guard.consecutive_unclean.saturating_add(1);
    if let Ok(bytes) = serde_json::to_vec_pretty(&guard) {
        let tmp = config_dir.join("startup-state.json.tmp");
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }

    let (active, reason) = if explicit_flag {
        (true, Some("explicit_flag".to_string()))
    } else if guard.consecutive_unclean >= 2 {
        (true, Some("repeated_startup_failure".to_string()))
    } else {
        (false, None)
    };

    SafeModeStatus {
        active,
        reason,
        consecutive_unclean_startups: guard.consecutive_unclean,
        channel: channel.to_string(),
        managed_by_hub: cfg!(neural_hub),
        assist_suppressed: active,
    }
}

pub fn mark_startup_healthy_on_disk(config_dir: &Path) {
    let _ = fs::create_dir_all(config_dir);
    let path = startup_state_path(config_dir);
    let guard = StartupGuardState {
        schema_version: 1,
        consecutive_unclean: 0,
    };
    if let Ok(bytes) = serde_json::to_vec_pretty(&guard) {
        let tmp = config_dir.join("startup-state.json.tmp");
        if fs::write(&tmp, bytes).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

pub fn load_prefs(config_dir: &Path) -> WorkspacePrefs {
    let path = prefs_file_path(config_dir);
    let Ok(text) = fs::read_to_string(&path) else {
        return WorkspacePrefs::default();
    };
    match serde_json::from_str::<WorkspacePrefs>(&text) {
        Ok(p) => p.sanitized(),
        Err(_) => {
            // Preserve corrupted file as .corrupt backup instead of silently wiping it
            let backup = config_dir.join("workspace-prefs.json.corrupt");
            let _ = fs::copy(&path, &backup);
            WorkspacePrefs::default()
        }
    }
}

pub fn save_prefs(config_dir: &Path, prefs: WorkspacePrefs) -> Result<WorkspacePrefs, String> {
    let mut clean = prefs.sanitized();
    clean.schema_version = 1;
    fs::create_dir_all(config_dir)
        .map_err(|e| format!("Cannot create config directory: {e}"))?;
    let target = prefs_file_path(config_dir);
    let tmp = config_dir.join("workspace-prefs.json.tmp");
    let json = serde_json::to_vec_pretty(&clean)
        .map_err(|e| format!("Cannot serialize workspace prefs: {e}"))?;
    fs::write(&tmp, json).map_err(|e| format!("Cannot write workspace prefs: {e}"))?;
    fs::rename(&tmp, &target).map_err(|e| format!("Cannot commit workspace prefs: {e}"))?;
    Ok(clean)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_and_roundtrips_workspace_prefs() {
        let dir = std::env::temp_dir().join("gimp-next-prefs-test");
        let _ = fs::remove_dir_all(&dir);
        let mut p = WorkspacePrefs::default();
        p.theme = "bogus".into();
        p.locale = "xx".into();
        p.show_layer_boundary = true;
        p.inspector_width = 999;
        p.properties_split_pct = 5;
        p.agent_mcp_port = 51782;
        let saved = save_prefs(&dir, p).expect("save prefs");
        assert_eq!(saved.schema_version, 1);
        assert_eq!(saved.theme, "dark");
        assert_eq!(saved.locale, "system");
        assert_eq!(saved.inspector_width, 480);
        assert_eq!(saved.properties_split_pct, 22);

        let loaded = load_prefs(&dir);
        assert!(loaded.show_layer_boundary);
        assert_eq!(loaded.agent_mcp_port, 51782);
        assert_eq!(loaded.inspector_width, 480);
        assert_eq!(loaded.properties_split_pct, 22);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn migrates_legacy_m2_prefs_and_tolerates_future_schema_downgrade() {
        let dir = std::env::temp_dir().join("gimp-next-m8-prefs-migration");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // 1. Legacy M2 file (missing schemaVersion and locale)
        let legacy = r#"{
            "theme": "light",
            "inspectorWidth": 360,
            "propertiesSplitPct": 52,
            "recentEnabled": true,
            "recentFiles": [],
            "lastNewDoc": {
                "width": 2048,
                "height": 2048,
                "unit": "px",
                "resolution": 300.0,
                "precision": "u16-non-linear",
                "background": "transparent"
            }
        }"#;
        fs::write(prefs_file_path(&dir), legacy).unwrap();
        let migrated = load_prefs(&dir);
        assert_eq!(migrated.schema_version, 1);
        assert!(!migrated.show_layer_boundary);
        assert_eq!(migrated.agent_mcp_port, 47321);
        assert_eq!(migrated.theme, "light");
        assert_eq!(migrated.locale, "system");
        assert_eq!(migrated.inspector_width, 360);
        assert_eq!(migrated.last_new_doc.width, 2048);

        // 2. Future downgrade file (schemaVersion=99 + unknown extra fields)
        let future = r#"{
            "schemaVersion": 99,
            "theme": "system",
            "locale": "es",
            "inspectorWidth": 340,
            "futureExperimentalDockMode": "floating-ribbon",
            "propertiesSplitPct": 44
        }"#;
        fs::write(prefs_file_path(&dir), future).unwrap();
        let downgraded = load_prefs(&dir);
        assert_eq!(downgraded.theme, "system");
        assert_eq!(downgraded.locale, "es");
        assert_eq!(downgraded.inspector_width, 340);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn quarantines_corrupt_prefs_json_and_recovers_defaults() {
        let dir = std::env::temp_dir().join("gimp-next-m8-prefs-corrupt");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::write(prefs_file_path(&dir), "{ not valid json").unwrap();

        let loaded = load_prefs(&dir);
        assert_eq!(loaded.theme, "dark");
        assert!(dir.join("workspace-prefs.json.corrupt").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn safe_mode_activates_after_repeated_unclean_startups_and_resets_when_healthy() {
        let dir = std::env::temp_dir().join("gimp-next-m8-safe-mode");
        let _ = fs::remove_dir_all(&dir);

        // First launch: normal
        let s1 = evaluate_startup_safe_mode(&dir, "rc", false);
        assert!(!s1.active);
        assert_eq!(s1.consecutive_unclean_startups, 1);

        // Simulated crash before healthy signal -> second launch triggers Safe Mode!
        let s2 = evaluate_startup_safe_mode(&dir, "rc", false);
        assert!(s2.active);
        assert_eq!(s2.reason.as_deref(), Some("repeated_startup_failure"));
        assert!(s2.assist_suppressed);

        // User marks healthy / exits safe mode -> next launch is normal again
        mark_startup_healthy_on_disk(&dir);
        let s3 = evaluate_startup_safe_mode(&dir, "rc", false);
        assert!(!s3.active);
        assert_eq!(s3.consecutive_unclean_startups, 1);

        // Explicit --safe-mode flag always activates Safe Mode
        let s4 = evaluate_startup_safe_mode(&dir, "rc", true);
        assert!(s4.active);
        assert_eq!(s4.reason.as_deref(), Some("explicit_flag"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_profile_respects_release_boundary() {
        let workday = cfg!(feature = "workday");
        let manifest = if workday {
            include_str!("../tauri.workday.conf.json")
        } else {
            include_str!("../tauri.conf.json")
        };
        let config: serde_json::Value = serde_json::from_str(manifest).unwrap();
        assert_eq!(config["version"], env!("NC_APP_VERSION"));
        let desktop: serde_json::Value =
            serde_json::from_str(include_str!("../../package.json")).unwrap();
        let package = env!("CARGO_PKG_VERSION");
        assert_eq!(desktop["version"], package);
        if workday {
            let suffix = env!("NC_APP_VERSION")
                .strip_prefix(&format!("{package}-workday."))
                .expect("Workday must use the release version with a preview suffix");
            assert!(suffix.parse::<u32>().is_ok());
        } else {
            assert_eq!(config["version"], package);
        }
        let base = PathBuf::from("default");
        let (dir, channel) = build_config_dir(base, Some("stable"), Some("shared"));
        let mut prefs = WorkspacePrefs::default();
        prefs.auto_install_updates = true;
        prefs.auto_check_updates = true;
        let prefs = prefs.sanitized();
        if cfg!(feature = "workday") {
            assert_eq!(dir, PathBuf::from("shared/channel-workday"));
            assert_eq!(channel, "workday");
            assert!(!prefs.auto_check_updates && !prefs.auto_install_updates);
        } else {
            assert_eq!(dir, PathBuf::from("shared"));
            assert_eq!(channel, "stable");
            assert!(prefs.auto_check_updates && prefs.auto_install_updates);
        }
    }

    #[test]
    fn channel_isolation_separates_dev_beta_and_stable_profiles() {
        let base = PathBuf::from("/tmp/gimp-next-base");
        let (dev_dir, dev_ch) = resolve_channel_config_dir(base.clone(), Some("dev"), None);
        let (beta_dir, beta_ch) = resolve_channel_config_dir(base.clone(), Some("beta"), None);
        let (stable_dir, stable_ch) = resolve_channel_config_dir(base.clone(), Some("stable"), None);
        assert_eq!(dev_ch, "dev");
        assert_eq!(beta_ch, "beta");
        assert_eq!(stable_ch, "stable");
        assert_ne!(dev_dir, beta_dir);
        assert_ne!(beta_dir, stable_dir);
        assert_eq!(stable_dir, base);
    }
}
