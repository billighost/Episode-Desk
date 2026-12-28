#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod updater;
mod window_state;

use engine::EngineState;
use std::sync::Mutex;
use std::time::Duration;
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager, RunEvent, Theme};

/// The system menu bar belongs to macOS; on Windows/Linux a native menu bar is
/// drawn light/dark by the OS and cannot follow the app's Firn/Nocturne theme,
/// so those platforms use the themed in-app File menu in the web UI instead.
#[cfg(target_os = "macos")]
fn build_macos_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let check = MenuItem::with_id(app, "check_updates", "Check for Updates…", true, None::<&str>)?;
    let about = MenuItem::with_id(app, "about", "About Episode Desk", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Episode Desk", true, Some("CmdOrCtrl+Q"))?;
    let app_menu = Submenu::with_items(
        app,
        "Episode Desk",
        true,
        &[
            &check,
            &PredefinedMenuItem::separator(app)?,
            &about,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu])
}

/// Map the web UI's theme names to the native window theme (title bar/dialogs).
pub fn theme_from_name(name: &str) -> Option<Theme> {
    match name {
        "nocturne" => Some(Theme::Dark),
        "firn" => Some(Theme::Light),
        _ => None,
    }
}

/// Themed in-app menu bridge: the web UI's File menu invokes this instead of
/// relying on a native menu bar on Windows/Linux.
#[tauri::command]
fn desktop_action(action: String, app: AppHandle) {
    updater::run_action(updater::action_from_command(&action), &app);
}

/// Keep the native title bar in step with the app's Firn/Nocturne theme.
#[tauri::command]
fn desktop_set_theme(theme: String, app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_theme(theme_from_name(&theme));
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(EngineState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![desktop_action, desktop_set_theme])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            if let Ok(menu) = build_macos_menu(app.handle()) {
                let _ = app.set_menu(menu);
            }
            window_state::init(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                window_state::restore(&window);
                let handle = app.handle().clone();
                std::thread::spawn(move || engine::run_supervisor(handle, window));
            }
            // Let returning users reach the desk before the startup update
            // check can raise its prompt.
            let handle = app.handle().clone();
            updater::check_after_startup_delay(handle, Duration::from_secs(12));
            Ok(())
        })
        .on_menu_event(|app, event| {
            updater::handle_menu_event(event.id().as_ref(), app);
        })
        .on_window_event(|window, event| {
            if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                window_state::on_window_event(&webview, event);
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Episode Desk")
        .run(|app_handle, event| match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                window_state::flush();
                engine::shutdown(app_handle);
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_names_map_to_native_window_themes() {
        assert_eq!(theme_from_name("firn"), Some(Theme::Light));
        assert_eq!(theme_from_name("nocturne"), Some(Theme::Dark));
        assert_eq!(theme_from_name("other"), None);
    }
}
