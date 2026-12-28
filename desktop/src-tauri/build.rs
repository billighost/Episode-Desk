fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new()
                .commands(&["desktop_action", "desktop_set_theme"]),
        ),
    )
    .expect("failed to run tauri-build");
}
