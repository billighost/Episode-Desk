use std::fs::OpenOptions;
use std::io::Write;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MenuAction {
    CheckUpdates,
    About,
    Quit,
    Ignore,
}

pub fn menu_action(id: &str) -> MenuAction {
    match id {
        "check_updates" => MenuAction::CheckUpdates,
        "about" => MenuAction::About,
        "quit" => MenuAction::Quit,
        _ => MenuAction::Ignore,
    }
}

fn append_log<R: Runtime>(app: &AppHandle<R>, message: &str) {
    let dir = app
        .path()
        .app_log_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("episode-desk-logs"));
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("desktop.log"))
    {
        let _ = writeln!(file, "[updater] {message}");
    }
}

fn app_version<R: Runtime>(app: &AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

fn info_dialog<R: Runtime>(app: &AppHandle<R>, title: &str, message: &str) {
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Info)
        .blocking_show();
}

fn error_dialog<R: Runtime>(app: &AppHandle<R>, message: &str) {
    app.dialog()
        .message(message)
        .title("Update check failed")
        .kind(MessageDialogKind::Error)
        .blocking_show();
}

pub fn check_and_prompt<R: Runtime>(app: AppHandle<R>, interactive: bool) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        append_log(&handle, "checking for updates");
        let updater = match handle.updater() {
            Ok(updater) => updater,
            Err(err) => {
                append_log(&handle, &format!("updater unavailable: {err}"));
                if interactive {
                    error_dialog(
                        &handle,
                        &format!("Could not check for updates:\n{err}"),
                    );
                }
                return;
            }
        };
        match updater.check().await {
            Ok(Some(update)) => {
                append_log(
                    &handle,
                    &format!(
                        "update available: {} -> {} ({})",
                        update.current_version, update.version, update.target
                    ),
                );
                let notes = update.body.clone().unwrap_or_default();
                let message = format!(
                    "Episode Desk {} is available (you have {}).\n\n{}\n\nEpisode Desk will restart to finish installing. Active downloads pause and can be resumed afterwards.\n\nInstall the update now?",
                    update.version,
                    update.current_version,
                    if notes.trim().is_empty() {
                        String::new()
                    } else {
                        format!("{}\n", notes.trim())
                    }
                );
                let confirmed = handle
                    .dialog()
                    .message(message)
                    .title("Update available")
                    .kind(MessageDialogKind::Info)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "Install update".to_string(),
                        "Later".to_string(),
                    ))
                    .blocking_show();
                if !confirmed {
                    append_log(&handle, "update postponed by user");
                    return;
                }
                append_log(&handle, &format!("downloading update {}", update.version));
                match update
                    .download_and_install(
                        |chunk, total| {
                            let _ = (chunk, total);
                        },
                        || {},
                    )
                    .await
                {
                    Ok(()) => {
                        append_log(&handle, "update installed; restarting");
                        handle.restart();
                    }
                    Err(err) => {
                        append_log(&handle, &format!("update install failed: {err}"));
                        error_dialog(
                            &handle,
                            &format!("The update could not be installed:\n{err}"),
                        );
                    }
                }
            }
            Ok(None) => {
                append_log(&handle, "already up to date");
                if interactive {
                    info_dialog(
                        &handle,
                        "Up to date",
                        &format!(
                            "Episode Desk {} is up to date.",
                            app_version(&handle)
                        ),
                    );
                }
            }
            Err(err) => {
                append_log(&handle, &format!("update check failed: {err}"));
                if interactive {
                    error_dialog(
                        &handle,
                        &format!("Could not check for updates:\n{err}"),
                    );
                }
            }
        }
    });
}

pub fn check_after_startup_delay(app: AppHandle, delay: Duration) {
    tauri::async_runtime::spawn(async move {
        tokio_sleep(delay).await;
        check_and_prompt(app, false);
    });
}

async fn tokio_sleep(duration: Duration) {
    let deadline = std::time::Instant::now() + duration;
    loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline - now;
        std::thread::sleep(remaining.min(Duration::from_millis(250)));
    }
}

pub fn handle_menu_event(id: &str, app: &AppHandle) {
    match menu_action(id) {
        MenuAction::CheckUpdates => check_and_prompt(app.clone(), true),
        MenuAction::About => {
            info_dialog(
                app,
                "About Episode Desk",
                &format!(
                    "Episode Desk {}\n\nAnime & movie download studio with Firn Theater.\nhttps://github.com/billighost/Episode-Desk",
                    app_version(app)
                ),
            );
        }
        MenuAction::Quit => app.exit(0),
        MenuAction::Ignore => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn menu_action_maps_known_ids() {
        assert_eq!(menu_action("check_updates"), MenuAction::CheckUpdates);
        assert_eq!(menu_action("about"), MenuAction::About);
        assert_eq!(menu_action("quit"), MenuAction::Quit);
        assert_eq!(menu_action("other"), MenuAction::Ignore);
        assert_eq!(menu_action(""), MenuAction::Ignore);
    }
}
