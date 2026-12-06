//! Self-updater (desktop-native.md AC-11): a background check at most once
//! a day, 10 s after start (release builds only, can be switched off in
//! Help ▸ "Automatisch nach Updates suchen"), plus Help ▸ "Nach Updates
//! suchen …". Updates come from GitHub Releases and are installed only when
//! their signature matches the public key in `tauri.conf.json`
//! (docs/RELEASING.md). Until that key is set up, checks report so.

use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

const FILE: &str = "updater.json";
const DAY: u64 = 24 * 60 * 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub auto_check: bool,
    pub last_check: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            auto_check: true,
            last_check: 0,
        }
    }
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

pub fn settings(app: &AppHandle) -> Settings {
    file(app)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save(app: &AppHandle, s: &Settings) {
    if let Some(f) = file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(f, serde_json::to_vec_pretty(s).unwrap_or_default());
    }
}

/// Switches the background check on or off.
pub fn set_auto(app: &AppHandle, on: bool) {
    let mut s = settings(app);
    s.auto_check = on;
    save(app, &s);
}

/// Whether a signing key is configured.
fn configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// Checks, downloads and installs; returns a message for the status bar.
async fn check(app: &AppHandle) -> Result<String, String> {
    if !configured(app) {
        return Ok("Updates sind noch nicht eingerichtet (kein Signierschlüssel)".into());
    }
    let mut s = settings(app);
    s.last_check = now();
    save(app, &s);
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    match update {
        None => Ok("amigo-trommel ist aktuell".into()),
        Some(u) => {
            let version = u.version.clone();
            u.download_and_install(|_, _| {}, || {})
                .await
                .map_err(|e| e.to_string())?;
            Ok(format!(
                "Update {version} installiert – aktiv nach dem Neustart"
            ))
        }
    }
}

/// Help ▸ "Nach Updates suchen …".
#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<String, String> {
    check(&app).await
}

/// Starts the daily background check.
pub fn setup(app: &AppHandle) {
    if cfg!(debug_assertions) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        let s = settings(&app);
        if s.auto_check && now().saturating_sub(s.last_check) >= DAY {
            let _ = tauri::async_runtime::block_on(check(&app));
        }
    });
}
