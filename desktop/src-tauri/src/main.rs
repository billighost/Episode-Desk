#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod engine;

use engine::EngineState;
use std::sync::Mutex;
use tauri::{Manager, RunEvent};

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .manage(EngineState(Mutex::new(None)))
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let handle = app.handle().clone();
                std::thread::spawn(move || engine::run_supervisor(handle, window));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Episode Desk")
        .run(|app_handle, event| match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => engine::shutdown(app_handle),
            _ => {}
        });
}
