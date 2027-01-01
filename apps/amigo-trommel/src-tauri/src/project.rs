//! Project folder commands (`ProjectFs` for the desktop app).

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

/// The currently opened project root.
#[derive(Default)]
pub struct ProjectState(Mutex<Option<PathBuf>>, Mutex<Option<String>>);

impl ProjectState {
    /// Remembers why the project from the command line could not be opened
    /// (reported to the editor by `project_current`).
    pub fn set_startup_error(&self, error: String) {
        if let Ok(mut e) = self.1.lock() {
            *e = Some(error);
        }
    }

    /// The open project folder, if any.
    pub fn root(&self) -> Option<PathBuf> {
        self.0.lock().ok().and_then(|r| r.clone())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OpenedProject {
    name: String,
    /// Whether `project.trommel` exists (the editor offers to create it).
    has_marker: bool,
}

fn opened(root: &Path) -> OpenedProject {
    OpenedProject {
        name: root
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "project".into()),
        has_marker: root.join(amigo_trommel_build::marker::FILE).is_file(),
    }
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

/// Makes `path` the open project: a folder, or the folder of a
/// `project.trommel` marker. An invalid marker is refused.
pub fn set_root(app: &tauri::AppHandle, path: PathBuf) -> Result<OpenedProject, String> {
    let path = amigo_trommel_build::marker::project_dir(&path)
        .ok_or_else(|| format!("{} is neither a folder nor a .trommel file", path.display()))?;
    amigo_trommel_build::marker::read(&path).map_err(|e| e.to_string())?;
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    let state = app.state::<ProjectState>();
    *state.0.lock().map_err(|e| e.to_string())? = Some(path.clone());
    crate::agent::clear_undo(app);
    crate::recent::add(app, &path);
    Ok(opened(&path))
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
pub fn project_current(state: State<'_, ProjectState>) -> Result<Option<OpenedProject>, String> {
    if let Some(e) = state.1.lock().ok().and_then(|mut e| e.take()) {
        return Err(e);
    }
    Ok(state.root().map(|r| opened(&r)))
}

/// Creates `project.trommel` in the open project (on the user's request).
#[tauri::command]
pub fn project_create_marker(state: State<'_, ProjectState>) -> Result<bool, String> {
    let root = root(&state)?;
    amigo_trommel_build::marker::create(&root).map_err(|e| e.to_string())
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

/// A text header of a raw-body command. The editor sends it percent-encoded
/// (`encodeURIComponent`): HTTP headers carry ASCII only.
pub fn text_header(headers: &tauri::http::HeaderMap, name: &str) -> Result<String, String> {
    let value = headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("missing {name} header"))?;
    percent_decode(value).ok_or_else(|| format!("invalid {name} header: {value}"))
}

/// Reverses `encodeURIComponent`.
fn percent_decode(text: &str) -> Option<String> {
    let mut out = Vec::with_capacity(text.len());
    let mut bytes = text.bytes();
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' {
            let mut digit = || char::from(bytes.next()?).to_digit(16);
            u8::try_from(digit()? * 16 + digit()?).ok()?
        } else {
            b
        });
    }
    String::from_utf8(out).ok()
}

/// Writes raw bytes from the request body; the path comes in a header.
#[tauri::command]
pub fn project_write(
    request: tauri::ipc::Request<'_>,
    state: State<'_, ProjectState>,
) -> Result<(), String> {
    let path = text_header(request.headers(), "x-trommel-path")?;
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
    fn text_headers_carry_any_file_name() {
        let header = |value: &str| {
            let mut h = tauri::http::HeaderMap::new();
            h.insert("x-trommel-path", value.parse().unwrap());
            text_header(&h, "x-trommel-path")
        };
        assert_eq!(header("voices/kick.ts").unwrap(), "voices/kick.ts");
        assert_eq!(
            header("samples%2FTr%C3%B6mmel%20100%25.wav").unwrap(),
            "samples/Trömmel 100%.wav"
        );
        for bad in ["a%", "a%2", "a%zz", "%+1", "%ff"] {
            assert!(header(bad).is_err(), "{bad}");
        }
        assert!(text_header(&tauri::http::HeaderMap::new(), "x-trommel-path").is_err());
    }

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
