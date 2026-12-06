//! The native menu (desktop-native.md AC-09). Items send their id to the
//! editor as a `trommel://menu` event; the editor runs the same actions as
//! its toolbar. Edit items are the platform's own (undo, copy, …), so
//! text fields and the code editor behave natively.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter};

/// Event carrying a menu id to the editor.
pub const MENU_EVENT: &str = "trommel://menu";
const RECENT_PREFIX: &str = "recent:";

fn build(
    app: &AppHandle,
    recent: &[crate::recent::RecentProject],
) -> tauri::Result<Menu<tauri::Wry>> {
    let item =
        |id: &str, label: &str, accel: Option<&str>| MenuItem::with_id(app, id, label, true, accel);
    let recent_menu = Submenu::with_id(app, "recent", "Zuletzt geöffnet", !recent.is_empty())?;
    for r in recent {
        recent_menu.append(&MenuItem::with_id(
            app,
            format!("{RECENT_PREFIX}{}", r.path),
            &r.name,
            r.exists,
            None::<&str>,
        )?)?;
    }
    let file = Submenu::with_items(
        app,
        "Datei",
        true,
        &[
            &item("open-project", "Projekt öffnen …", Some("CmdOrCtrl+O"))?,
            &recent_menu,
            &item("reload", "Neu laden", Some("CmdOrCtrl+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("demo", "Demo-Projekt", None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Beenden"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Bearbeiten",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Rückgängig"))?,
            &PredefinedMenuItem::redo(app, Some("Wiederholen"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Ausschneiden"))?,
            &PredefinedMenuItem::copy(app, Some("Kopieren"))?,
            &PredefinedMenuItem::paste(app, Some("Einfügen"))?,
            &PredefinedMenuItem::select_all(app, Some("Alles auswählen"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("agent-undo", "Letzte Agent-Änderung rückgängig", None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "Ansicht",
        true,
        &[
            &item("mode-voice", "Voice-Modus", Some("CmdOrCtrl+1"))?,
            &item("mode-pattern", "Pattern-Modus", Some("CmdOrCtrl+2"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("agents", "AI-Agents …", None)?,
        ],
    )?;
    let help = Submenu::with_items(
        app,
        "Hilfe",
        true,
        &[
            &item("check-updates", "Nach Updates suchen …", None)?,
            &CheckMenuItem::with_id(
                app,
                "auto-updates",
                "Automatisch nach Updates suchen",
                true,
                crate::updater::settings(app).auto_check,
                None::<&str>,
            )?,
            &PredefinedMenuItem::about(app, Some("Über amigo-trommel"), None)?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    {
        let app_menu = Submenu::with_items(
            app,
            "amigo-trommel",
            true,
            &[
                &PredefinedMenuItem::about(app, Some("Über amigo-trommel"), None)?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::hide(app, None)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        return Menu::with_items(app, &[&app_menu, &file, &edit, &view, &help]);
    }
    #[cfg(not(target_os = "macos"))]
    Menu::with_items(app, &[&file, &edit, &view, &help])
}

/// Installs the menu and routes its events.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.set_menu(build(app, &crate::recent::list(app))?)?;
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if let Some(path) = id.strip_prefix(RECENT_PREFIX) {
            if let Err(e) = crate::project::open_from_outside(app, path.into()) {
                let _ = app.emit(MENU_EVENT, format!("error:{e}"));
            }
            return;
        }
        if id == "auto-updates" {
            let on = !crate::updater::settings(app).auto_check;
            crate::updater::set_auto(app, on);
            return;
        }
        let _ = app.emit(MENU_EVENT, id.to_owned());
    });
    Ok(())
}

/// Rebuilds the menu (recent list changed).
pub fn refresh(app: &AppHandle) {
    if let Ok(menu) = build(app, &crate::recent::list(app)) {
        let _ = app.set_menu(menu);
    }
}
