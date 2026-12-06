//! Project folder commands (`ProjectFs` for the desktop app).

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// The currently opened project root.
#[derive(Default)]
pub struct ProjectState(Mutex<Option<PathBuf>>);

impl ProjectState {
    /// The open project folder, if any.
    pub fn root(&self) -> Option<PathBuf> {
        self.0.lock().ok().and_then(|r| r.clone())
    }
}

#[derive(Serialize, Clone)]
pub struct OpenedProject {
    name: String,
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    kind: &'static str,
}

/// Joins a project-relative path to `root`, rejecting absolute paths and
/// `..` components so commands cannot leave the project folder.
pub fn confine(root: &Path, relative: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative);
    if rel
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
    {
        return Err(format!("path `{relative}` leaves the project folder"));
    }
    Ok(root.join(rel))
}

fn root(state: &State<'_, ProjectState>) -> Result<PathBuf, String> {
    state
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .ok_or_else(|| "no project is open".to_owned())
}

/// Event: a project was opened from outside the webview (command line,
/// second app start, menu) — `{ name }`.
pub const OPENED_EVENT: &str = "trommel://project-opened";

/// Makes `path` the open project.
pub fn set_root(app: &tauri::AppHandle, path: PathBuf) -> Result<OpenedProject, String> {
    if !path.is_dir() {
        return Err(format!("{} is not a folder", path.display()));
    }
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".into());
    let state = app.state::<ProjectState>();
    *state.0.lock().map_err(|e| e.to_string())? = Some(path.clone());
    crate::agent::clear_undo(app);
    crate::recent::add(app, &path);
    Ok(OpenedProject { name })
}

/// Opens `path` and tells the editor (command line, second start, menu).
pub fn open_from_outside(app: &tauri::AppHandle, path: PathBuf) -> Result<(), String> {
    let opened = set_root(app, path)?;
    app.emit(OPENED_EVENT, &opened).map_err(|e| e.to_string())
}

/// Shows a folder picker and opens the chosen folder as project.
#[tauri::command]
pub async fn open_project(app: tauri::AppHandle) -> Result<Option<OpenedProject>, String> {
    let Some(folder) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = folder.into_path().map_err(|e| e.to_string())?;
    set_root(&app, path).map(Some)
}

/// The project opened before the editor asked (e.g. from the command line).
#[tauri::command]
pub fn project_current(state: State<'_, ProjectState>) -> Option<OpenedProject> {
    let root = state.root()?;
    Some(OpenedProject {
        name: root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "project".into()),
    })
}

#[tauri::command]
pub fn project_list(dir: String, state: State<'_, ProjectState>) -> Result<Vec<Entry>, String> {
    let path = confine(&root(&state)?, &dir)?;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&path).map_err(|e| format!("{dir}: {e}"))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = if entry.path().is_dir() {
            "directory"
        } else {
            "file"
        };
        out.push(Entry {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
pub fn project_exists(path: String, state: State<'_, ProjectState>) -> Result<bool, String> {
    Ok(confine(&root(&state)?, &path)?.exists())
}

/// Returns raw bytes (no JSON number arrays for large samples).
#[tauri::command]
pub fn project_read(path: String, state: State<'_, ProjectState>) -> Result<Response, String> {
    let bytes =
        std::fs::read(confine(&root(&state)?, &path)?).map_err(|e| format!("{path}: {e}"))?;
    Ok(Response::new(bytes))
}

/// Writes raw bytes from the request body; the path comes in a header.
#[tauri::command]
pub fn project_write(
    request: tauri::ipc::Request<'_>,
    state: State<'_, ProjectState>,
) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-trommel-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("missing x-trommel-path header")?
        .to_owned();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected a raw body".into());
    };
    let target = confine(&root(&state)?, &path)?;
    if let Some(dir) = target.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&target, bytes).map_err(|e| format!("{path}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside_the_project() {
        let root = Path::new("/projects/demo");
        assert_eq!(
            confine(root, "voices/kick.ts").unwrap(),
            root.join("voices/kick.ts")
        );
        assert_eq!(
            confine(root, "./samples/a.wav").unwrap(),
            root.join("samples/a.wav")
        );
        assert!(confine(root, "../secret").is_err());
        assert!(confine(root, "voices/../../x").is_err());
        assert!(confine(root, "/etc/passwd").is_err());
    }
}
