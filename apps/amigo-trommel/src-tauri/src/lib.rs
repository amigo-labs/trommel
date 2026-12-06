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
use tauri::Manager;

/// The first argument that is an existing folder (`amigo-trommel <project>`).
fn project_arg(args: &[String]) -> Option<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(PathBuf::from)
        .find(|p| p.is_dir())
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
                let _ = project::open_from_outside(app, path);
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
                let _ = project::set_root(handle, path);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project::open_project,
            project::project_current,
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
        .run(tauri::generate_context!())
        .expect("error while running amigo-trommel");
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
