# Configuration, data paths & environment

Episode Desk keeps everything local. This page lists where it stores data, which environment variables it reads, and how the desktop shell and web engine share state.

## Ports

| Service | Default | Notes |
|---|---|---|
| Desk / engine | `4317` (`PORT`) | Bound to `127.0.0.1` only. The desktop app probes `4317–4336` for an existing server and otherwise starts its own engine on the first free port in that range (ephemeral fallback if the whole range is busy). |
| Firn Theater | OS-assigned (remembered as `theaterPort` in preferences) | Bound to your LAN only while enabled in Settings. The actual URL/PIN are shown in the QR popover and Settings. |

## Environment variables

| Variable | Default | Read by | Purpose |
|---|---|---|---|
| `PORT` | `4317` | `src/server.mjs` | Desk HTTP port |
| `BRAVE_PATH` | auto-detected | `src/brave-session.mjs` | Browser executable to automate / launch |
| `BRAVE_USER_DATA_DIR` | auto-detected | `src/brave-session.mjs` | Browser profile directory (contains `DevToolsActivePort`) |
| `FFMPEG_PATH` | `ffmpeg` on `PATH` | engine + CLI | FFmpeg binary for muxing, subtitles, theater transcode |
| `EPISODE_DESK_STATE_DIR` | OS data dir | `src/queue.mjs` | Override the state directory (used by tests); must contain `queue-v2.json` |
| `EPISODE_DESK_PUBLIC_DIR` | `public/` next to the engine | `src/server.mjs` | Static UI directory (set by the desktop shell to bundled resources) |
| `EPISODE_DESK_THEATER_DIR` | `src/theater/` | `src/theater/server.mjs` | Theater static files (desktop shell override) |
| `EPISODE_DESK_PDFJS_DIR` | `node_modules/pdfjs-dist/` | `src/theater/server.mjs` | PDF.js assets (desktop shell override) |
| `EPISODE_DESK_CONTROL_TOKEN` | unset | `src/server.mjs` | Random per-launch token required by `POST /api/shutdown`; when unset the endpoint returns 404 (`npm start` never exposes it) |
| `EPISODE_DESK_PARENT_PID` | unset | `src/server.mjs` | Parent process watched by the engine (2 s poll + stdin EOF); when it exits, the engine stops itself and releases the store lock |
| `EPISODE_DESK_WINDOW_STATE` | app config dir | desktop shell | Override the `window-state.json` path (tests / automation) |

## State and data files

**Engine state (shared by `npm start` and the desktop app):**

`queue-v2.json` inside the first available of these locations:

1. `$EPISODE_DESK_STATE_DIR` (if set)
2. `%LOCALAPPDATA%\episode-desk\` (Windows)
3. `$XDG_DATA_HOME/episode-desk/` (Linux, or if set on macOS)
4. `~/.local/share/episode-desk/` (fallback, including macOS without `XDG_DATA_HOME`)

A sibling `queue-v2.json.lock` holds the PID of the running engine. The queue, library entries, watchlist and preferences all live in that JSON file. Deleting it resets the app (downloads already saved on disk are not touched).

**Library downloads:** default `~/Downloads/Episode Desk` (configurable in Settings → Episode Desk folder).

**Desktop window geometry:**

`window-state.json` in the Tauri app config directory:

| OS | Path |
|---|---|
| Windows | `%APPDATA%\com.billighost.episodedesk\window-state.json` |
| macOS | `~/Library/Application Support/com.billighost.episodedesk/window-state.json` |
| Linux | `${XDG_CONFIG_HOME:-~/.config}/com.billighost.episodedesk/window-state.json` |

The file stores the outer `x`/`y` position, inner `width`/`height` and whether the window was maximized. On startup the saved geometry is clamped to the monitors currently connected; if the saved monitor is gone the window is centered on a remaining monitor with its saved size.

## Logs

The desktop shell writes two append-only logs in the Tauri app log directory:

| OS | Log directory |
|---|---|
| Windows | `%LOCALAPPDATA%\com.billighost.episodedesk\logs\` |
| macOS | `~/Library/Logs/com.billighost.episodedesk/` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/com.billighost.episodedesk/logs/` |

- `desktop.log` — supervisor lifecycle (`[supervisor]` lines) and updater events (`[updater]` lines).
- `engine.log` — stdout/stderr of the bundled Node engine (the error screen shows its path).

The web app (`npm start`) logs to the terminal instead.

## Generated desktop resources

`desktop/resources/` is generated and git-ignored. `npm run desktop:prepare` (also run automatically before every Tauri build via `beforeBuildCommand`) fills it with:

```text
desktop/resources/
├─ engine/engine.mjs          bundled Node engine (esbuild)
├─ node/                      Node.js 24.24.0 runtime for the target OS/arch
├─ bin/ffmpeg(.exe)           FFmpeg b6.1.1 (ffmpeg-static)
├─ public/                    built desk UI + PWA icons/fonts
├─ theater/                   Firn Theater static files
├─ pdfjs/                     PDF.js build needed by the theater
├─ licenses/                  third-party licence texts bundled with the app
├─ package.json               version marker read by the engine
└─ browsers.json              playwright-core browser registry next to the bundle
```

Downloads are cached in `.desktop-cache/` at the repo root (also git-ignored).
