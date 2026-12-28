# Architecture

Episode Desk has four cooperating parts:

```text
┌──────────────────────────────┐        ┌───────────────────────────────┐
│  React desk UI (web/src)     │  HTTP  │  Node engine (src/server.mjs) │
│  built to public/desk.js     │◀──────▶│  queue, runners, catalogs,    │
│  Firn / Nocturne themes      │  SSE   │  library, /api/health,        │
└──────────────┬───────────────┘        │  /api/shutdown (desktop only) │
               │ optional IPC (Tauri)   └───────┬───────────────┬───────┘
               ▼                                │               │
┌──────────────────────────────┐                ▼               ▼
│  Tauri 2 shell (Rust)        │        Browser over CDP   Firn Theater
│  splash, supervisor, updater,│        (Brave/Chrome/     (LAN server,
│  window state, native menus  │         Edge/Vivaldi)     PIN + QR)
└──────────────┬───────────────┘
               │ spawns bundled Node + FFmpeg
               ▼
┌──────────────────────────────┐
│  desktop/resources/ (built)  │
│  node, ffmpeg, engine.mjs,   │
│  public/, theater/, pdfjs/   │
└──────────────────────────────┘
```

## Web desk (React)

`web/src` is a React 19 + TypeScript app bundled with esbuild into `public/desk.js`, `public/desk.css` and `public/index.html`. It talks only to the local engine:

- REST endpoints under `/api/*` for state, queue actions, settings, catalog/search, library, folder picker, theater toggle, and desktop shutdown.
- Server-Sent Events on `/api/events` for live queue/progress updates.
- Visual design in `web/src/styles/`: `firn.css` (base tokens, layout, light theme), `materials.css` (materials + Nocturne overrides), `upgrades.css` (feature layer, the desktop File menu styles, small-window rules). Theme switching sets `data-theme="nocturne"` on `<html>` and mirrors it to `localStorage` and — in the desktop app — to the native window theme.

The same built assets are served by `npm start` in a normal browser and by the bundled engine inside the desktop app.

## Engine (Node, ESM)

- **`src/server.mjs`** — HTTP server bound to `127.0.0.1`. Sets security headers (CSP, `nosniff`) and validates the `Origin` header on mutating routes. Serves the built UI, `/api/health` (`{ ok, app: "episode-desk", version, pid, port }`), `/api/state`, `/api/events`, and — when `EPISODE_DESK_CONTROL_TOKEN` is set — `POST /api/shutdown` requiring the local Origin and a timing-safe `x-desk-token` match. Shutdown is bounded by `SHUTDOWN_QUEUE_TIMEOUT_MS` and `SHUTDOWN_HARD_BUDGET_MS` so the desktop shell's 3 s grace period is always met.
- **Parent watchdog** — when `EPISODE_DESK_PARENT_PID` is set, the engine polls that PID every 2 s and watches stdin EOF; if the parent disappears it calls `stop()` and exits, releasing the queue lock.
- **`src/queue.mjs`** — persistent queue in `queue-v2.json` (plus `.lock` PID file), lanes, prefetch, watchlist, preferences. Refuses to start if another live PID holds the lock.
- **`runner.mjs` / `movies-runner.mjs`** — per-provider automation: find title/episodes, choose quality/audio, trigger download, attach subtitles, save.
- **`brave-session.mjs` / `brave-download.mjs`** — browser discovery (Brave, Edge, Chrome, Vivaldi), CDP connection over the browser's debug port, one silent background tab, download staging via `Browser.setDownloadBehavior`.
- **`fast-download.mjs`** — probes `Range`, splits into chunks, runs 8/16 concurrent connections with retries and resume sidecars.
- **`save-video.mjs`** — container sniffing, clean file naming, optional lossless `.mkv` muxing with FFmpeg.
- **`catalog.mjs` / `movies-catalog.mjs`** — provider catalog access, AnimePahe mirror failover, cached responses.
- **`folder-picker.mjs`** — native folder dialog. Windows uses a warm PowerShell helper with a one-shot fallback; macOS uses `osascript`; Linux uses `zenity` with `kdialog` fallback. Active Unix dialog children are tracked and killed on `dispose()`.
- **`src/theater/`** — optional LAN media server (enabled from Settings) with its own PIN/session auth, containment checks, streaming/range/remux/transcode, thumbnails, ZIP, PDF.js assets, and a vanilla ES-module PWA frontend.

## Desktop shell (Tauri 2 + Rust)

`desktop/src-tauri` is a small Rust binary embedding the system webview:

- **`main.rs`** — builds the Tauri app. Registers plugins (single-instance, dialog, updater), manages `EngineState`, exposes two app commands to the web UI (`desktop_action` for the themed File menu and `desktop_set_theme` to mirror Firn/Nocturne onto the native title bar), restores window geometry, starts the engine supervisor thread, schedules the startup update check (12 s delay), and flushes window state + shuts the engine down on exit. On macOS it installs the native menu bar (Episode Desk, Edit, Window menus); Windows/Linux intentionally have **no native window menu** because OS-drawn menus ignore the app theme — the web UI renders a themed **File** menu instead.
- **`engine.rs`** — spawns the bundled Node runtime with `engine.mjs` and environment overrides (`EPISODE_DESK_PUBLIC_DIR`, `EPISODE_DESK_THEATER_DIR`, `EPISODE_DESK_PDFJS_DIR`, `FFMPEG_PATH`, `EPISODE_DESK_CONTROL_TOKEN`, `EPISODE_DESK_PARENT_PID`). Probes `/api/health` on `4317–4336` first and **attaches** to any existing Episode Desk server it finds; otherwise picks the first free port in `4317–4336`, spawns the engine, and polls health for up to 30 s. Health/shutdown HTTP uses a 250 ms connect timeout and an 800 ms read timeout and decodes chunked responses. Shutdown POSTs to `/api/shutdown`, waits up to 3 s, then falls back to a tree kill (`taskkill /T /F` on Windows, `kill()` elsewhere). Startup failures are written to `desktop.log` and shown on the bundled splash via `window.__deskError` (retried for 5 s in case the splash is still loading).
- **`updater.rs`** — builds the updater with a 15 s check timeout (and 300 s download timeout), prompts with a native dialog, verifies the minisign signature via the embedded public key, installs and restarts. Manual menu checks show "Up to date", timeout and error dialogs. The startup check waits asynchronously via the blocking thread pool, not by sleeping on a runtime worker.
- **`window_state.rs`** — persists outer position/inner size/maximized flag to `window-state.json` (debounced on move/resize + flushed on exit), and restores it in `setup` before first paint. Saved geometry is validated against the currently connected monitors: on-screen windows keep exact coordinates, off-screen windows are centered on the best remaining monitor, oversized sizes are clamped, and nonsense dimensions are rejected. Maximized windows keep the last normal bounds so un-maximizing after a restart still works.
- **`tauri.conf.json`** — window defaults (1280×820, centered, resizable, **no minimum size**), a strict splash CSP (`default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:`), bundled resources map (`../resources/` → `resources/`), updater plugin public key/endpoint, and `createUpdaterArtifacts: true`.
- **`capabilities/default.json` + `build.rs`** — the window capability allows `core:default`, `dialog:default`, and the two app commands (`allow-desktop-action`, `allow-desktop-set-theme`), and lists the loopback origins `http://127.0.0.1:*` and `http://localhost:*` as remote URL contexts so the engine page served over HTTP may use IPC. `build.rs` declares the app manifest commands so Tauri generates those permissions.
- **Bundled resources** — `scripts/desktop-prepare.mjs` runs the web build, `desktop-build-engine.mjs` (esbuild bundle of the engine + static assets + licences), and `desktop-stage-runtime.mjs` (downloads and verifies Node 24.24.0 from nodejs.org + FFmpeg b6.1.1 from ffmpeg-static, cached in `.desktop-cache/`).

### Startup sequence

1. Window is created from `tauri.conf.json`, geometry is restored from `window-state.json` in `setup`.
2. Splash page (`desktop/ui/index.html`) is visible.
3. Supervisor probes ports `4317..=4336` for an existing Episode Desk `/api/health`.
   - Found → attach (app exit leaves that server running).
   - Not found → verify bundled resources, pick the first free port in the range (else an ephemeral port), spawn Node with a random control token + parent PID, poll health for 30 s.
4. On ready, the window navigates (native `WebviewWindow::navigate`) to `http://127.0.0.1:<port>/`.
5. On failure, the splash switches to the error screen with the message and engine log path.

### Shutdown sequence

- Closing the last window / quitting triggers `RunEvent::ExitRequested` → flush window state → `engine::shutdown`.
- Non-attached engines get `POST /api/shutdown` with `Origin` + `x-desk-token`; the engine stops SSE clients, theater, folder picker, queue, catalogs, browser session (each bounded) and exits. If it has not exited within 3 s, the shell kills the whole process tree.
- If the shell is force-killed, the engine's parent-PID watchdog (and stdin EOF) stops it and releases the lock.

### IPC and theming

The desk page is served over HTTP from the engine, so the capability explicitly lists loopback origins as remote contexts. The web UI detects the desktop shell via `window.__TAURI_INTERNALS__` (see `web/src/utils/desktop.ts`) and:

- shows the themed **File** menu on Windows/Linux (hidden in normal browsers and on macOS, which uses the native menu bar), and
- calls `desktop_set_theme` whenever the Firn/Nocturne theme is applied, so the native title bar matches the app.

The engine's CSP allows `connect-src 'self' ipc: http://ipc.localhost` so Tauri's custom-protocol IPC works without a CSP violation.

## Ports, locks and persistence

- **Desk/engine port:** `4317` by default; desktop fallback range `4317–4336`.
- **Store lock:** `queue-v2.json.lock` in the state directory; both `npm start` and the desktop engine honour it.
- **State sharing:** the desktop app and `npm start` use the same `queue-v2.json`, so queue, library and preferences carry over. See [CONFIGURATION.md](CONFIGURATION.md).
- **Auto-update artifacts:** `latest.json` and `*.sig` files published on GitHub Releases; the desktop app fetches `releases/latest/download/latest.json`, verifies the signature against the pubkey in `tauri.conf.json`, then downloads and installs.

## Verification and CI

- `checks/desktop-verify.mjs` — engine hooks, bounded shutdown helpers, picker commands/cleanup, bundled engine, offline updater signature fixture, desktop config/capability assertions.
- `checks/desktop-smoke.mjs` — launch scenarios on real installers in CI: normal force-kill/watchdog, 4317-occupied fallback, attach to a running server on 4317, attach to a server on a fallback port (4318).
- `checks/desktop-app-verify.mjs` — Windows-first CDP check: launches the app, asserts engine health, bundled FFmpeg, desk UI, themed File menu + IPC, then force-kills the app and checks the lock is released.
- `.github/workflows/desktop.yml` — `verify` → build matrix (Windows NSIS+MSI, Linux deb+AppImage, macOS arm64+x64 DMG+app) → per-OS smoke → on `v*` tags publishes the GitHub Release and `release-assets` verifies `latest.json` is publicly reachable.

Details and how to run everything: [TESTING.md](TESTING.md).
