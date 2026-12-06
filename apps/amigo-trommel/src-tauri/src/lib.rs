//! Desktop shell: native project access, native audio, native menu and the
//! live MCP endpoint for the editor (docs/specs/audio/desktop-native.md,
//! docs/specs/audio/mcp.md).

mod agent;
mod audio;
mod menu;
mod midi;
mod project;
mod recent;
mod updater;

use std::path::PathBuf;

use project::ProjectState;
use tauri::{Emitter, Manager};

/// The first argument that is a project folder or a `.trommel` marker file
/// (`amigo-trommel <project>`, double click on `project.trommel`).
fn project_arg(args: &[String]) -> Option<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(PathBuf::from)
        .find(|p| amigo_trommel_build::marker::project_dir(p).is_some())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // A second start focuses this window and opens its project here.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            if let Some(path) = project_arg(&argv) {
                let path = if path.is_relative() {
                    PathBuf::from(cwd).join(path)
                } else {
                    path
                };
                if let Err(e) = project::open_from_outside(app, path) {
                    let _ = app.emit(menu::MENU_EVENT, format!("error:{e}"));
                }
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(ProjectState::default())
        .setup(|app| {
            let handle = app.handle();
            audio::setup(handle);
            agent::setup(handle);
            handle.manage(midi::setup(handle));
            menu::setup(handle)?;
            updater::setup(handle);
            if let Some(path) = project_arg(&std::env::args().collect::<Vec<_>>()) {
                // The editor picks it up with `project_current` on start.
                if let Err(e) = project::set_root(handle, path) {
                    handle.state::<ProjectState>().set_startup_error(e);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project::open_project,
            project::project_current,
            project::project_create_marker,
            project::project_list,
            project::project_exists,
            project::project_read,
            project::project_write,
            recent::recent_projects,
            recent::open_recent,
            audio::audio_message,
            audio::audio_load_sample,
            audio::audio_status,
            agent::agent_status,
            agent::agent_set_enabled,
            agent::agent_regenerate_token,
            agent::agent_disconnect,
            agent::agent_set_busy,
            agent::agent_reply,
            agent::agent_undo,
            updater::update_check,
            midi::midi_devices,
            midi::midi_open_input,
            midi::midi_close_input,
            midi::midi_send,
        ])
        .build(tauri::generate_context!())
        .expect("error while building amigo-trommel")
        .run(|_app, _event| {
            // macOS delivers double-clicked files as an event, not as argv.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = _event
                && let Some(path) = urls.iter().find_map(|u| u.to_file_path().ok())
            {
                if let Err(e) = project::open_from_outside(_app, path) {
                    let _ = tauri::Emitter::emit(_app, menu::MENU_EVENT, format!("error:{e}"));
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_argument() {
        let dir = std::env::temp_dir();
        let args = vec![
            "app".into(),
            "--flag".into(),
            dir.to_string_lossy().into_owned(),
        ];
        assert_eq!(project_arg(&args), Some(dir));
        assert_eq!(project_arg(&["app".into(), "/no/such/dir".into()]), None);
    }
}
