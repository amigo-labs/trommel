//! Desktop shell: native project-folder access and native audio for the
//! editor.
//!
//! All file commands are confined to the project folder the user picked;
//! paths are project-relative and may not escape it.

mod audio;
mod project;

use project::ProjectState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ProjectState::default())
        .setup(|app| {
            audio::setup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project::open_project,
            project::project_list,
            project::project_exists,
            project::project_read,
            project::project_write,
            audio::audio_message,
            audio::audio_load_sample,
            audio::audio_status,
        ])
        .run(tauri::generate_context!())
        .expect("error while running amigo-trommel");
}
