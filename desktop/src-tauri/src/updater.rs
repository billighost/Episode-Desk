use std::fs::OpenOptions;
use std::io::Write;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

/// How long a manual/automatic update *check* may take before it is reported
/// as timed out. Without this the plugin's HTTP client has no timeout at all
/// and a stalled connection wedges the check (and the menu) forever.
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
/// Download allowance for a verified update bundle (about 100–150 MB).
pub const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

pub fn check_timeout() -> Duration {
    CHECK_TIMEOUT
}

pub fn download_timeout() -> Duration {
    DOWNLOAD_TIMEOUT
}

pub fn is_timeout_error(message: &str) -> bool {
    let m = message.to_ascii_lowercase();
    m.contains("timed out") || m.contains("timeout")
}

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
        let updater = match handle
            .updater_builder()
            .timeout(check_timeout())
            .build()
        {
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
                let mut update = update;
                // The check updater uses a short timeout; the download of a
                // ~100–150 MB bundle gets its own, longer allowance.
                update.timeout = Some(download_timeout());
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
                        let text = err.to_string();
                        append_log(&handle, &format!("update install failed: {text}"));
                        let message = if is_timeout_error(&text) {
                            format!(
                                "The update download timed out after {} seconds. Check your connection and use Check for Updates… to try again.",
                                download_timeout().as_secs()
                            )
                        } else {
                            format!("The update could not be installed:\n{text}")
                        };
                        error_dialog(&handle, &message);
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
                let text = err.to_string();
                append_log(&handle, &format!("update check failed: {text}"));
                if interactive {
                    let message = if is_timeout_error(&text) {
                        format!(
                            "Could not check for updates: the request timed out after {} seconds. Check your connection and try again.",
                            check_timeout().as_secs()
                        )
                    } else {
                        format!("Could not check for updates:\n{text}")
                    };
                    error_dialog(&handle, &message);
                }
            }
        }
    });
}

pub fn check_after_startup_delay(app: AppHandle, delay: Duration) {
    tauri::async_runtime::spawn(async move {
        async_delay(delay).await;
        check_and_prompt(app, false);
    });
}

/// Wait without parking an async worker thread (previous implementation
/// thread-slept in a loop on a Tokio worker for the whole delay).
async fn async_delay(duration: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(duration)).await;
}

pub fn action_from_command(action: &str) -> MenuAction {
    match action {
        "check-updates" | "check_updates" => MenuAction::CheckUpdates,
        "about" => MenuAction::About,
        "quit" => MenuAction::Quit,
        _ => MenuAction::Ignore,
    }
}

pub fn handle_menu_event(id: &str, app: &AppHandle) {
    run_action(menu_action(id), app);
}

pub fn run_action(action: MenuAction, app: &AppHandle) {
    match action {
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

    #[test]
    fn update_check_has_a_bounded_timeout_and_timeout_errors_are_recognised() {
        assert!(check_timeout() >= Duration::from_secs(5));
        assert!(check_timeout() <= Duration::from_secs(60));
        assert!(download_timeout() > check_timeout());
        assert!(is_timeout_error("error sending request: operation timed out"));
        assert!(is_timeout_error("Request Timeout"));
        assert!(!is_timeout_error("error sending request for url (https://example.invalid)"));
    }

    #[test]
    fn startup_delay_helper_completes() {
        // The sleep helper must return promptly for tiny delays so the updater
        // check is not starved; keeps the async delay path covered.
        let start = std::time::Instant::now();
        tauri::async_runtime::block_on(async_delay(Duration::from_millis(50)));
        assert!(start.elapsed() >= Duration::from_millis(40));
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn desktop_menu_commands_map_to_actions() {
        assert_eq!(action_from_command("check-updates"), MenuAction::CheckUpdates);
        assert_eq!(action_from_command("check_updates"), MenuAction::CheckUpdates);
        assert_eq!(action_from_command("about"), MenuAction::About);
        assert_eq!(action_from_command("quit"), MenuAction::Quit);
        assert_eq!(action_from_command("anything-else"), MenuAction::Ignore);
    }
}
