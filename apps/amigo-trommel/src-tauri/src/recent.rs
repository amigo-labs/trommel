//! "Recently opened" projects, stored as JSON in the app config dir (not in
//! browser storage; desktop-native.md AC-10).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};

const FILE: &str = "recent.json";
const MAX: usize = 10;

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(FILE))
}

fn load(app: &AppHandle) -> Vec<PathBuf> {
    file(app)
        .and_then(|f| std::fs::read(f).ok())
        .and_then(|b| serde_json::from_slice::<Vec<PathBuf>>(&b).ok())
        .unwrap_or_default()
}

/// Puts `path` first in the list.
pub fn add(app: &AppHandle, path: &Path) {
    let mut list = load(app);
    list.retain(|p| p != path);
    list.insert(0, path.to_owned());
    list.truncate(MAX);
    if let Some(f) = file(app) {
        if let Some(dir) = f.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(f, serde_json::to_vec_pretty(&list).unwrap_or_default());
    }
    crate::menu::refresh(app);
}

/// One entry of the list.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RecentProject {
    pub path: String,
    pub name: String,
    /// `false` when the folder is gone (shown greyed out).
    pub exists: bool,
}

/// The list, newest first.
pub fn list(app: &AppHandle) -> Vec<RecentProject> {
    load(app)
        .into_iter()
        .map(|p| RecentProject {
            name: p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            exists: p.is_dir(),
            path: p.to_string_lossy().into_owned(),
        })
        .collect()
}

#[tauri::command]
pub fn recent_projects(app: AppHandle) -> Vec<RecentProject> {
    list(&app)
}

/// Opens a project from the list.
#[tauri::command]
pub fn open_recent(app: AppHandle, path: String) -> Result<crate::project::OpenedProject, String> {
    crate::project::set_root(&app, PathBuf::from(path))
}
