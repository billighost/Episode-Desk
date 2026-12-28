# Episode Desk desktop app

The desktop app is a **Tauri 2 (Rust)** shell around the same Node engine and React desk you get from `npm start`. It ships as installers for Windows, macOS and Linux and keeps the web app fully working alongside it.

## Installers

Download links for the current release are in the [README download table](../README.md). In short:

| Platform | Recommended installer | Alternative |
|---|---|---|
| Windows 10/11 x64 | NSIS setup `.exe` (auto-updates) | `.msi` |
| macOS Apple Silicon | `aarch64.dmg` | — |
| macOS Intel | `x64.dmg` | — |
| Linux x64 | `.AppImage` (auto-updates) | `.deb` for Debian/Ubuntu |

What is bundled inside every installer:

- **Node.js 24.24.0** runtime (downloaded from nodejs.org and verified against `SHASUMS256.txt` during the build)
- **FFmpeg** b6.1.1 from `ffmpeg-static` (GPL-3.0-or-later, verified against the upstream release digest)
- the bundled engine (`engine.mjs`), the built desk UI, Firn Theater files, PDF.js assets and third-party licence texts

You do **not** need Node.js, npm or FFmpeg installed. You **do** still need a Chromium-based browser (Brave, Chrome, Edge or Vivaldi) with remote debugging enabled for downloads — same as the web app.

## Requirements

- **Windows:** Windows 10 or 11 (x64). WebView2 is included with Windows 11; the installer downloads the WebView2 bootstrapper on Windows 10 if it is missing (needs internet).
- **macOS:** Apple Silicon or Intel build matching your Mac; runs a Tauri-built unsigned app.
- **Linux (x64):** WebKitGTK 4.1 on the host (the `.deb` declares the runtime dependencies; on the AppImage install your distro's `webkit2gtk-4.1` package). An X11/Wayland desktop session is expected.

## Unsigned builds

The desktop installers are **not code-signed or notarized yet**. Your OS will warn on first launch:

- **Windows (SmartScreen):** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS (Gatekeeper):** the app is blocked on first launch → right-click the app → **Open**, or go to **System Settings → Privacy & Security** and choose **Open Anyway**. If you copied the app from the DMG, drag it to Applications first.
- **Linux:** no OS-level signature warning; package managers may ask you to trust a locally downloaded `.deb`.

Code-signing certificates can be added to the GitHub Actions workflow later without changing the app architecture.

## What the shell does

1. Opens the Firn splash (which matches the system light/dark preference and shows a clear error screen with the engine log path if startup fails).
2. Restores the remembered window position/size (see [Window behaviour](#window-behaviour)).
3. Probes ports **4317–4336** for an existing Episode Desk server (`/api/health` returning `app: "episode-desk"`):
   - **Attach mode** — if one is running (for example `npm start`, or another desktop instance on a fallback port), the window opens that server. Closing the desktop app does not stop an attached server.
   - **Spawn mode** — otherwise it starts the bundled engine on the first free port in `4317–4336` (or an OS-assigned port if the whole range is busy), passing a random control token, the parent PID, and resource/FFmpeg paths.
4. Polls `/api/health` for up to 30 seconds, then navigates the window to `http://127.0.0.1:<port>/`.
5. Schedules an update check 12 seconds after launch (see [Auto-update](#auto-update)).
6. On quit, asks the engine to shut down over the authenticated local `/api/shutdown` endpoint (waiting up to 3 s) and force-kills the engine process tree if it does not exit. If the app is force-killed or crashes, the engine's parent-PID watchdog and stdin-EOF handler stop it and release the store lock.

Only one desktop instance runs at a time; launching it again focuses the existing window.

### Menus and theme

- **Windows / Linux:** there is no native window menu bar (OS-drawn menus ignore the app's light/dark theme). Instead the app's top bar has a themed **File** menu with **Check for Updates…**, **About Episode Desk** and **Quit Episode Desk**. The menu follows Firn and Nocturne automatically and spans the window width on very small windows.
- **macOS:** the native system menu bar is used, with **Episode Desk** (Check for Updates…, About, hide/show, Quit) plus standard **Edit** and **Window** menus.
- In the desktop app, changing the theme also updates the native window/title-bar theme.

### Window behaviour

- The main window is resizable and has **no configured minimum width or height**; it can be shrunk to whatever the OS allows. The desk layout adapts down to very small sizes (labels collapse, the provider rail scrolls, dialogs stay within the viewport), and the splash page scrolls instead of clipping.
- **Remembered geometry:** whenever you move or resize the window, the new outer position, inner size and maximized state are written (debounced) to `window-state.json` and restored on the next launch before the window paints. On startup the saved geometry is checked against the monitors that are connected right now:
  - an on-screen window is restored with its exact coordinates;
  - a window partially off-screen is moved fully onto the best overlapping monitor (and clamped if larger than it);
  - a window saved on a disconnected monitor is centered on a remaining monitor with its saved size;
  - invalid/collapsed dimensions fall back to the default 1280×820 centered window.
  - Maximized windows keep their last normal bounds so un-maximizing after a restart still works.

The file location is listed in [CONFIGURATION.md](CONFIGURATION.md#state-and-data-files). Set `EPISODE_DESK_WINDOW_STATE` to a file path to isolate it (tests do this).

## Auto-update

Installed apps check for updates 12 s after launch (silent unless an update exists) and whenever you choose **Check for Updates…** from the File menu (macOS: Episode Desk menu).

- **Manifest:** `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json`
- **Verification:** every update artifact is signed with the project's minisign key. The public key lives in `desktop/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`); the private key exists only in GitHub Actions secrets and the maintainer's offline backup. Unsigned or tampered downloads are rejected before installation.
- **Timeouts:** the check is bounded at 15 seconds and the download at 300 seconds; timeouts produce a clear dialog instead of hanging.
- **Install flow:** if a newer version is available, a dialog shows the release notes and asks to install. On **Install update**, the bundle is downloaded, verified, installed and the app restarts.
  - Windows NSIS builds install in place (passive installer mode).
  - macOS updates replace the `.app` bundle (the app must be in a writable location such as `/Applications`).
  - Linux AppImage updates in place; `.deb` users should download and install the new `.deb`.
- **Offline use:** an update check that fails (no network, GitHub unreachable) logs the failure, never crashes, and shows an error dialog only for manual checks.
- **Key loss:** if the private signing key is ever lost, existing installs will reject updates signed with a new key and users must reinstall manually. **Back up the key.** See [RELEASING.md](RELEASING.md#update-signing-keys).

## Data and log locations

| What | Where |
|---|---|
| Queue, library, preferences | `queue-v2.json` in the shared state dir — see [CONFIGURATION.md](CONFIGURATION.md#state-and-data-files) |
| Downloaded media | `~/Downloads/Episode Desk` by default (Settings → Episode Desk folder) |
| Window geometry | `window-state.json` in the Tauri app config dir (see [CONFIGURATION.md](CONFIGURATION.md#state-and-data-files)) |
| Shell + updater log | `desktop.log` in the app log dir |
| Engine output | `engine.log` in the app log dir (shown on the splash error screen) |

App log directories:

- Windows: `%LOCALAPPDATA%\com.billighost.episodedesk\logs\`
- macOS: `~/Library/Logs/com.billighost.episodedesk/`
- Linux: `${XDG_DATA_HOME:-~/.local/share}/com.billighost.episodedesk/logs/`

## Building locally

Prerequisites and per-OS setup are in [DEVELOPMENT.md](DEVELOPMENT.md). The short version from the repo root:

```sh
npm ci
npm run desktop:prepare     # build UI + engine bundle + stage Node & FFmpeg for the host OS
npm run desktop:verify      # fast desktop checks
npm run desktop:build       # prepare + `tauri build` (installers in desktop/src-tauri/target/release/bundle)
cd desktop/src-tauri && cargo test
```

- `npm run desktop:dev` runs Tauri's dev mode.
- A debug build without packaging: `node scripts/desktop-run.mjs build --debug --no-bundle` → `desktop/src-tauri/target/debug/episode-desk(.exe)`.
- `desktop:prepare` accepts `--platform <win32|linux|darwin>` and `--arch <x64|arm64>` (CI passes them per matrix entry). By default it targets the host. Node/FFmpeg downloads are cached in `.desktop-cache/` and re-verified.
- **Release bundles with updater artifacts** need `TAURI_SIGNING_PRIVATE_KEY` (path to the key file or its contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the environment, because `bundle.createUpdaterArtifacts` is `true` in `tauri.conf.json`. For an unsigned local bundle without updater artifacts you can override the config, e.g. `npm run desktop:build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'`.
- `desktop/src-tauri/target/` and `desktop/resources/` are generated and git-ignored.

Publishing a new version is covered step-by-step in [RELEASING.md](RELEASING.md).

## Desktop architecture in brief

See [ARCHITECTURE.md](ARCHITECTURE.md#desktop-shell-tauri-2--rust) for the module-by-module overview (`main.rs`, `engine.rs`, `updater.rs`, `window_state.rs`) and the startup/shutdown/IPC sequences.
