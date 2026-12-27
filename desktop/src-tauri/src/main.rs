#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;
mod updater;

use engine::EngineState;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Manager, RunEvent};

fn build_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let check = MenuItem::with_id(app, "check_updates", "Check for Updates…", true, None::<&str>)?;
    let about = MenuItem::with_id(app, "about", "About Episode Desk", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    #[cfg(target_os = "macos")]
    {
        let separator = PredefinedMenuItem::separator(app)?;
        let app_menu = Submenu::with_items(
            app,
            "Episode Desk",
            true,
            &[&check, &separator, &about, &separator, &quit],
        )?;
        Menu::with_items(app, &[&app_menu])
    }
    #[cfg(not(target_os = "macos"))]
    {
        let separator = PredefinedMenuItem::separator(app)?;
        let file_menu = Submenu::with_items(app, "File", true, &[&check, &separator, &quit])?;
        let help_menu = Submenu::with_items(app, "Help", true, &[&about])?;
        Menu::with_items(app, &[&file_menu, &help_menu])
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
        .setup(|app| {
            if let Ok(menu) = build_menu(app.handle()) {
                let _ = app.set_menu(menu);
            }
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                std::thread::spawn(move || engine::run_supervisor(handle, window));
            }
            let handle = app.handle().clone();
            updater::check_after_startup_delay(handle, Duration::from_secs(12));
            Ok(())
        })
        .on_menu_event(|app, event| {
            updater::handle_menu_event(event.id().as_ref(), app);
        })
        .build(tauri::generate_context!())
        .expect("error while building Episode Desk")
        .run(|app_handle, event| match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => engine::shutdown(app_handle),
            _ => {}
        });
}
