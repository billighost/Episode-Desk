# Changelog

All notable changes to Episode Desk are recorded here. Versions follow [Semantic Versioning](https://semver.org/); desktop releases are published on GitHub Releases with a matching `vX.Y.Z` tag.

## [3.2.1] — 2027-01-02

### Fixed

- Navbar search no longer overlaps the brand, source tabs, or desktop File menu. It shrinks within its available space and moves to a full-width row on smaller windows.
- Source tabs get their own row on narrow screens so Anime, Movies & Series, and All stay fully visible.
- File and theater popovers stay above the docked search, and sticky selection controls follow the navbar's actual height.
- Added browser regression coverage from 320px to 1440px across all three interface styles, including large queue counts and File menu keyboard navigation.

## [3.2.0] — 2026-12-28

### Added

- **MIT License** (`LICENSE`); README, CONTRIBUTING and package metadata updated accordingly.
- **Themed in-app File menu** for Windows/Linux desktop builds (Check for Updates…, About Episode Desk, Quit Episode Desk). The OS-drawn native menu bar is no longer attached on those platforms, so the menu follows Firn and Nocturne and adapts to very small windows.
- **Theme-synced native title bar**: changing between Firn and Nocturne updates the desktop window theme.
- **Remembered window geometry**: the desktop app saves the exact window position, inner size and maximized state when you move/resize and restores it on the next launch. Saved geometry is validated against the connected monitors (off-screen windows are re-centred, oversized windows clamped).
- **Unconstrained window sizing**: removed the 960×640 minimum window size so the window can be resized very small; the desk navbar/controls and the splash page adapt and stay usable.
- **Strict splash CSP** (`default-src 'none'`, inline styles/scripts only) and an explicit Tauri app-command ACL/capability (`allow-desktop-action`, `allow-desktop-set-theme`) with loopback remote URL contexts.
- **Documentation set**: rewritten `README.md` with a per-OS installer download table, plus `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, this changelog, issue/PR templates, Dependabot config, and guides under `docs/` (`DEVELOPMENT`, `ARCHITECTURE`, `CONFIGURATION`, `DESKTOP`, `TESTING`, `TROUBLESHOOTING`, `RELEASING`).

### Changed

- Desktop startup now attaches to an existing Episode Desk server on any port in `4317–4336` (previously only `4317`); a new smoke scenario covers attaching to a server on `4318`.
- Engine shutdown is time-bounded end to end: queue stop is capped at 2 s, catalog/browser/server close steps at 1 s each, and the whole exit path has a 2.5 s hard budget inside the desktop shell's 3 s grace period.
- Desktop health/shutdown HTTP uses separate bounded timeouts (250 ms connect, 800 ms read) instead of one 300 ms value.
- The startup update delay no longer blocks an async runtime worker.
- macOS native menu now includes standard **Edit** (undo/redo/cut/copy/paste/select all) and **Window** menus alongside the Episode Desk menu.
- `getrandom` failure while creating the engine control token now returns an error instead of an all-zero token.
- Unix folder dialogs (`osascript`, `zenity`, `kdialog`) are tracked and killed when the folder picker is disposed while a dialog is open.
- CI smoke on Linux now spawns the app detached and kills its process group for attach scenarios, avoiding self-kill and reducing `/proc` reliance; window-state path is isolated per test via `EPISODE_DESK_WINDOW_STATE`.

### Fixed

- Updater requests are bounded: 15 s for the update check and 300 s for downloads, with explicit timeout dialogs instead of hanging forever on a stalled connection.
- Splash error screen is delivered reliably even when the page has not finished loading (retries `__deskError` for 5 s) and logs when the error screen is shown.
- Engine shutdown no longer holds the engine-state mutex while waiting, and Windows force-shutdown uses a process-tree kill (`taskkill /T /F`) so FFmpeg grandchildren do not survive.
- Updater test fixture bytes stay exact across Windows checkouts (`.gitattributes` `-text`), fixing the CI signature test.
- Linux AppImage attach smoke no longer kills the smoke runner.

## [3.1.1] — 2026-12-27

### Added

- Automated release-signature verification (`checks/desktop-update-verify.mjs`) with tamper rejection for both signature and content.

### Changed

- Synchronised versions to 3.1.1 across `package.json`, `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/tauri.conf.json` and `Cargo.lock`.

## [3.1.0] — 2026-12-27

### Added

- **Native desktop app** built with Tauri 2 + Rust for Windows (NSIS, MSI), Linux (deb, AppImage) and macOS (arm64 + x64 DMG/app).
- Bundled **Node.js 24.24.0** runtime and **FFmpeg** (`ffmpeg-static` b6.1.1) staged with hash/digest verification; no global Node/FFmpeg install needed for the desktop app.
- Engine desktop hooks: `/api/health`, token-guarded `/api/shutdown`, parent-PID watchdog, resource path environment overrides.
- Desktop shell: Firn splash + error screen, engine supervisor (attach to running server or spawn on first free port in `4317–4336`), clean shutdown and force-kill tree cleanup, single-instance focusing.
- Signed **auto-update** from GitHub Releases (`tauri-plugin-updater`, `latest.json`, minisign verification) with startup delay and menu prompt.
- Native folder picker on macOS (`osascript`) and Linux (`zenity`/`kdialog` fallback).
- GitHub Actions desktop workflow: verify, build matrix, per-OS smoke launch, release publishing and `latest.json` verification; `.desktop-cache` for runtime downloads.
- Firn Archive materials system, settings upgrades and desk/theater refinements carried in the same release line.

[Unreleased]: https://github.com/billighost/Episode-Desk/compare/v3.2.1...HEAD
[3.2.1]: https://github.com/billighost/Episode-Desk/releases/tag/v3.2.1
[3.2.0]: https://github.com/billighost/Episode-Desk/releases/tag/v3.2.0
[3.1.1]: https://github.com/billighost/Episode-Desk/releases/tag/v3.1.1
[3.1.0]: https://github.com/billighost/Episode-Desk/releases/tag/v3.1.0
