<div align="center">

# Episode Desk

### Local-first anime & movie download studio with Firn Theater — as a web app and a native desktop app

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.12-3c873a?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Tauri](https://img.shields.io/badge/Desktop-Tauri%202-24c8db?logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/)
[![PWA](https://img.shields.io/badge/PWA-installable-1f665e)](https://web.dev/progressive-web-apps/)
[![Version](https://img.shields.io/badge/version-3.2.0-18201d)](https://github.com/billighost/Episode-Desk/releases/latest)
[![License](https://img.shields.io/badge/licence-MIT-1f665e)](LICENSE)

<p>
  <img src="public/icons/icon-192.png" width="88" height="88" alt="Episode Desk icon" />
  &nbsp;&nbsp;
  <img src="public/icons/maskable-192.png" width="88" height="88" alt="Firn Theater icon" />
  &nbsp;&nbsp;
  <img src="public/icons/icon-96.png" width="64" height="64" alt="Episode Desk mark" />
</p>

**Search · Queue · Download cleanly · Keep a tidy library · Stream to every screen on your Wi-Fi**

</div>

---

Episode Desk is a **local-first download studio** for **Anime** (AnimePahe) and **Movies & Series** (VideoDownloader), wrapped in the light **Firn** theme and its dark **Nocturne** counterpart. It drives your own signed-in Chromium-based browser over the DevTools protocol to queue episodes, choose quality and audio, download in parallel chunks or through silent download staging, and save tidy files into `Title/` folders. Turn on **Firn Theater** and your phone, tablet or TV on the same Wi-Fi becomes the projector — PIN-gated, QR-paired, and able to remux or transcode almost anything with FFmpeg.

There are two ways to run it:

| | **Desktop app** | **Web app (`npm start`)** |
|---|---|---|
| **Best for** | Everyday use on Windows, macOS or Linux | Development, Windows-focused workflows, or running the server yourself |
| **Install** | One installer; bundles Node.js 24.24.0 + FFmpeg | Node.js 22.12+ on your PATH; FFmpeg for `.mkv` muxing and theater transcodes |
| **Updates** | Built-in auto-update from GitHub Releases | `git pull` / `npm ci` |
| **State** | Shared local store, so queue and library follow you between both | Same store |

Everything stays on your computer: queue, library, settings and media are stored locally and never uploaded to a cloud service. Wi-Fi Theater only listens on your local network, and only when you switch it on.

---

## ⬇️ Download Episode Desk

Grab the installer for your computer from the [latest GitHub Release](https://github.com/billighost/Episode-Desk/releases/latest). Every desktop build includes its own **Node.js 24.24.0** runtime and **FFmpeg**, so there is nothing else to install except a Chromium-based browser for the download automation.

| Your computer | Installer | Download |
|---|---|---|
| **Windows 10/11** (64-bit) | `Episode.Desk_3.2.0_x64-setup.exe` — NSIS installer, recommended (auto-updates) | **[Download .exe](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_x64-setup.exe)** |
| **Windows** (alternative) | `Episode.Desk_3.2.0_x64_en-US.msi` — MSI package | [Download .msi](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_x64_en-US.msi) |
| **macOS** — Apple Silicon (M1–M4) | `Episode.Desk_3.2.0_aarch64.dmg` | **[Download .dmg](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_aarch64.dmg)** |
| **macOS** — Intel | `Episode.Desk_3.2.0_x64.dmg` | [Download .dmg](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_x64.dmg) |
| **Linux** (x64) — any distro | `Episode.Desk_3.2.0_amd64.AppImage` — portable, auto-updates | **[Download .AppImage](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_amd64.AppImage)** |
| **Linux** (x64) — Debian/Ubuntu | `Episode.Desk_3.2.0_amd64.deb` | [Download .deb](https://github.com/billighost/Episode-Desk/releases/download/v3.2.0/Episode.Desk_3.2.0_amd64.deb) |

> **Read this before installing**
> - **Unsigned builds:** the installers are not code-signed yet. On Windows, SmartScreen may say *"Windows protected your PC"* → **More info → Run anyway**. On macOS, right-click the app → **Open** (or System Settings → Privacy & Security → Open Anyway). See [docs/DESKTOP.md](docs/DESKTOP.md#unsigned-builds).
> - **What you still need:** a Chromium-based browser (**Brave**, Chrome, Edge or Vivaldi) for anime/movie downloads — the same as the web app. WebView2 is built into Windows 11; on Windows 10 the installer bootstraps it when missing (needs an internet connection). On Linux the `.deb` pulls in WebKitGTK 4.1; the AppImage expects WebKitGTK 4.1 on the host.
> - **Updates:** installed apps check GitHub Releases shortly after launch and via the **File → Check for Updates…** menu (macOS: **Episode Desk → Check for Updates…**). Windows NSIS, macOS and Linux AppImage builds update in place; `.deb` users download the new package.
> - **Direct links** above point at the v3.2.0 assets. Newer releases appear on the [releases page](https://github.com/billighost/Episode-Desk/releases/latest); maintainers update this table as part of [docs/RELEASING.md](docs/RELEASING.md).
> - The `.sig` files and `latest.json` on the release page are updater metadata — you do not download them by hand.

---

## ✨ What it does

### 📥 Download studio

- **Two providers, one rail** — **Anime** (AnimePahe with mirror failover), **Movies & Series** (VideoDownloader), and **All** for unified search.
- **Episode matrix** — click, drag-paint, Shift-range or type a range (`1-12, 15`) to select episodes; saved/missing badges; unaired episodes are disabled automatically.
- **Quality & audio** — resolution pills with unavailable options disabled, Subtitled / English dub audio, and optional lower-quality fallback.
- **Subtitles** — choose a subtitle language and save it either as a sidecar `.srt` or embedded in a lossless `.mkv` (requires FFmpeg for embedding).
- **Movies & seasons** — season tabs, multi-season queueing, standalone films, and multi-language subtitle packs.
- **Watch for new episodes** — automatically queues newly aired episodes for a watched series while the desk is open.
- **Smart URL paste** — paste an AnimePahe or VideoDownloader URL into search to jump straight there.

### ⚡ The download manager

- **Parallel chunk engine** — probes `Range` support, downloads over 8 (Balanced) or 16 (Turbo) connections, retries transient failures, and resumes from chunk sidecars.
- **Prefetch** — while one episode downloads, the next is pre-staged on a separate background tab.
- **Silent staging** — the browser writes into a private temp folder via `Browser.setDownloadBehavior`; no Save-As dialog.
- **Live telemetry** — SSE progress with bytes, speed, ETA, and chunk counts on every queue row.
- **Resilience** — stall watchdog, disk-space preflight, missing-file reconciliation, one-click resume of interrupted jobs, and a library scanner.
- **Queue controls** — pause/resume, reorder, cancel, retry, clear finished, bandwidth cap, acceleration mode, desktop notifications, and finish actions (notify / sleep).

### 📺 Firn Theater

A LAN-only companion server (enabled in Settings) for phones, tablets, TVs and browsers on the same Wi-Fi:

- **PIN + QR pairing**, session cookies, login lockout, CSRF protection, and per-root path containment.
- **Continue watching**, watched markers, and per-device resume positions.
- **Custom player** for video and music — remote/D-pad friendly controls, hover-scrub previews, speed, subtitle tracks, audio-track picker, data-saver mode, PiP, fullscreen.
- **Plays almost anything** — MKV/AVI/WMV/FLV/MPEG-TS and HEVC/10-bit files are remuxed losslessly or transcoded to H.264/AAC with hardware-encoder detection and software fallback; exotic audio converts to AAC.
- **More than video** — image viewer with zoom/pan/rotate, PDF viewer via PDF.js, folder download as ZIP (ZIP64), cross-folder search, and smart views.
- **Kiosk privacy** — auto-lock after idle, connected-device list with revoke, and PIN rotation.
- **Installable PWA** for the desk and the theater.

### 🖥 Native desktop app (Tauri 2)

- **Bundled runtime** — Node.js 24.24.0 and FFmpeg ship inside the app; no global installs needed.
- **Smart startup** — shows a Firn splash, attaches to an existing Episode Desk server on ports `4317–4336`, or starts its own engine on the first free port in that range.
- **Clean lifecycle** — closing the app shuts the engine down through an authenticated local endpoint; if the app crashes or is force-killed, a parent-PID watchdog stops the engine and releases the store lock. A second launch focuses the existing window.
- **Auto-update** — signed updates from GitHub Releases with minisign verification and a confirmation prompt.
- **Window memory** — remembers the exact size and position from your last session (and brings a window back on-screen if a monitor was disconnected). The window can be resized as small as the OS allows and the UI adapts down to tiny sizes.
- **Theme-aware chrome** — the desktop title bar follows Firn/Nocturne, and Windows/Linux get a themed in-app **File** menu (Check for Updates, About, Quit) instead of an OS-drawn menu bar that ignores the app theme. macOS keeps its native system menu with Edit and Window menus.
- **Logs** — `desktop.log` and `engine.log` in the app log folder (see [docs/DESKTOP.md](docs/DESKTOP.md#data-and-log-locations)).

More detail: [docs/DESKTOP.md](docs/DESKTOP.md).

---

## 🚀 Quick start (web app)

**Requirements:** Node.js **22.12+**, a Chromium-based browser (Brave, Chrome, Edge or Vivaldi), and optionally FFmpeg on `PATH` (or `FFMPEG_PATH`) for subtitle embedding and theater transcodes.

```sh
git clone https://github.com/billighost/Episode-Desk.git
cd Episode-Desk
npm ci
npm start
```

Open **http://127.0.0.1:4317** in the browser you want Episode Desk to drive. Keep the terminal open while you use the desk; **Ctrl + C** stops the server.

- The repo ships the built UI in `public/`. After editing anything in `web/src`, rebuild with `npm run build` (`public/desk.js`, `public/desk.css`, `public/index.html`).
- Type-check the React/TypeScript source with `npm run typecheck`.

**Ports:** `PORT` changes the desk port (default `4317`). On startup the desktop app looks for an existing Episode Desk server across `4317–4336`.

---

## 🔌 Connect your browser

Episode Desk automates **your own signed-in browser profile** over the DevTools protocol — no separate credentials and no cookie scraping.

1. In the browser window you normally use, open its remote-debugging page — `brave://inspect/#remote-debugging` for Brave (or `chrome://inspect/#remote-debugging`, `edge://inspect/#remote-debugging`, etc.).
2. Enable **Allow remote debugging for this browser instance** (the exact wording depends on the browser).
3. Open **http://127.0.0.1:4317** in the same browser and start browsing. If the browser shows an **Allow** prompt, accept it once.
4. Episode Desk reuses one silent background tab and de-duplicates in-flight connections, so the prompt normally appears once.

Episode Desk auto-detects **Brave, Microsoft Edge, Google Chrome and Vivaldi** and can launch the browser for you if the remote-debugging port is not open yet.

> If a site presents a human-verification challenge, complete it in the browser window. Episode Desk pauses that job, marks the row **Verify in Brave**, and resumes automatically when you are done.

---

## 📥 Using the desk

### Anime

1. Pick **Anime** (or **All**) in the top rail, search for the series and open it. Include the year (for example `Hunter x Hunter (2011)`) to separate editions.
2. Select episodes in the matrix — click, drag across, Shift-click a range, type `1-12, 15`, or use **All** / **Unsaved**.
3. Pick **Resolution**, **Audio track** and lower-quality fallback, then choose **Download**.
4. Watch progress in the **Queue** drawer (`Q`).

### Movies & Series

1. Pick **Movies & Series** (or **All**), search and open a title.
2. For a series, choose seasons and episodes (multi-season queueing is supported); for a film, use the movie action.
3. Unavailable resolutions are disabled and skipped. Choose subtitle language(s) and whether to embed them in `.mkv`.

### Files and naming

Files land in your library folder — by default `~/Downloads/Episode Desk` — inside a folder per title with readable episode names, for example:

- `Hunter x Hunter (2011) - Episode 1 (1080p Sub).mp4`
- `Breaking Bad - Season 5 Episode 1 (720p).mp4`
- `Breaking Bad - Season 5 Episode 1 (720p).Español.srt`
- a remuxed `.mkv` when subtitles are embedded

Downloads are staged in a temporary `.partial-*` folder and moved into place after a container check. Existing files are preserved by numbering new copies.

### Settings

Open the gear (or press `S`) to configure the library folder, default quality/audio/subtitle preferences, subtitle container, fallback behavior, bandwidth cap, acceleration mode, notifications, finish action, theme (Firn / Nocturne), and Wi-Fi Theater (allowed folders, PIN, auto-lock, connected devices).

---

## 📺 Wi-Fi Theater

1. Open **Settings → Wi-Fi theater** and switch it **On**.
2. Choose what the theater may browse: the Episode Desk library plus any folders you add, or everything on this PC.
3. Scan the **QR code** (or open the LAN URL and enter the 4-digit **PIN**) on any device on the same Wi-Fi.
4. Browse folders, open videos/images/audio/PDFs, and use **Continue watching** to resume.

The theater is a separate server under `src/theater/` with its own auth/session layer and containment checks. It stays off until you enable it.

---

## ⌨️ Keyboard shortcuts

Press **`?`** in the desk to open the shortcut sheet.

**Desk**

| Keys | Action |
|---|---|
| `/` | Jump to search |
| `Q` | Open / close the queue |
| `S` | Open / close settings |
| `1` `2` `3` | Anime · Movies & Series · All sources |
| `Backspace` | Return from a title to the grid |
| `?` | Show the shortcut sheet |
| `Esc` | Clear focus / close panel |
| Arrow keys | Move between sources and tabs |
| `Home` / `End` | First / last tab |
| `Enter` | Open the focused title |

**Firn Theater player**

| Keys | Action |
|---|---|
| `Space` / `K` / `Enter` | Play / pause |
| `←` / `J` · `→` / `L` | Seek −10 s / +10 s |
| `↑` / `↓` | Previous / next episode or track |
| `0–9` | Jump to 0–90 % |
| `F` · `M` · `C` · `P` | Fullscreen · mute · captions · picture-in-picture |
| `Esc` / `Backspace` | Close menu → drawer → player |
| Media keys | Play/pause, next, previous, stop |

---

## 🛠 Command line

```sh
# Anime episodes / ranges
npm run download -- "Hunter x Hunter (2011)" 51 1080

# Movies & series with seasons + subtitles
node src/cli.mjs "Breaking Bad S5" --provider movies --season 5 --episodes 1-3 --sub es --mux

# Standalone film
node src/cli.mjs "El Camino: A Breaking Bad Movie" --provider movies --movie --sub en
```

| Option | Meaning |
|---|---|
| `--provider <anime\|movies>` | Source provider (default `anime`) |
| `--episodes, -e <expr>` | Episode or range expression, e.g. `"1-12, 15"` |
| `--season, -s <n>` | Season number (Movies & Series) |
| `--movie` | Treat the title as a standalone film |
| `--quality, -q <p>` | `2160` / `1080` / `720` / `480` / `360` (default `1080`) |
| `--audio, -a <sub\|dub>` | Anime audio track (default `sub`) |
| `--sub <lang[,lang]>` | Subtitle languages (movies); `none` disables |
| `--mux` | Embed subtitles in a lossless `.mkv` (needs FFmpeg) |
| `--no-fallback` | Require the exact resolution |
| `--acceleration <mode>` | `off` / `balanced` / `turbo` (default `balanced`) |
| `--folder, -o <path>` | Destination folder |
| `--detail-path`, `--subject-id`, `--search-query` | VideoDownloader / search overrides |
| `--help, -h` | Full built-in help |

---

## 🌐 Environment variables

| Variable | Used by | Purpose |
|---|---|---|
| `PORT` | Engine | Desk port (default `4317`) |
| `BRAVE_PATH` | Engine | Browser executable when auto-detection is not enough |
| `BRAVE_USER_DATA_DIR` | Engine | Browser profile directory containing `DevToolsActivePort` |
| `FFMPEG_PATH` | Engine / CLI | FFmpeg binary (default `ffmpeg` on `PATH`; the desktop app points this at its bundled copy) |
| `EPISODE_DESK_STATE_DIR` | Engine / tests | Directory holding `queue-v2.json` and its lock (defaults to the OS data location) |
| `EPISODE_DESK_PUBLIC_DIR`, `EPISODE_DESK_THEATER_DIR`, `EPISODE_DESK_PDFJS_DIR` | Desktop shell / tests | Static asset overrides for the bundled engine |
| `EPISODE_DESK_CONTROL_TOKEN`, `EPISODE_DESK_PARENT_PID` | Desktop shell → engine | Internal random token for `/api/shutdown` and the parent-PID watchdog |
| `EPISODE_DESK_WINDOW_STATE` | Desktop shell / tests | Optional override for the window-geometry JSON file |

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for where state, logs and generated resources live.

---

## 🏗 Project structure

```text
episode-desk/
├─ src/                         Node.js backend (ESM)
│  ├─ server.mjs                Desk HTTP server, SSE, static assets, desktop hooks
│  ├─ queue.mjs                 Persistent queue, lanes, prefetch, watchlist
│  ├─ runner.mjs                Anime automation (AnimePahe → Kwik)
│  ├─ movies-runner.mjs         Movies & Series automation
│  ├─ catalog.mjs               AnimePahe catalog + mirror failover
│  ├─ movies-catalog.mjs        VideoDownloader catalog + signed URLs
│  ├─ brave-session.mjs         Browser detection + CDP connection/tabs
│  ├─ brave-download.mjs        Silent CDP download staging
│  ├─ fast-download.mjs         Parallel HTTP Range chunk engine
│  ├─ save-video.mjs            Container checks, naming, .mkv mux, saving
│  ├─ folder-picker.mjs         Native folder dialog (Windows helper, macOS, Linux)
│  ├─ episodes.mjs / cli.mjs    Episode expression parser & CLI
│  └─ theater/                  Firn Theater (vanilla ES modules)
├─ web/                         React 19 + TypeScript desk source (esbuild)
├─ public/                      Built UI: desk.js, desk.css, fonts, icons, PWA
├─ desktop/                     Tauri 2 desktop app
│  ├─ ui/                       Splash + error screen
│  ├─ src-tauri/                Rust shell (main.rs, engine.rs, updater.rs, window_state.rs)
│  │  ├─ tauri.conf.json        Window, CSP, bundle and updater configuration
│  │  ├─ capabilities/          IPC permissions for the main window
│  │  ├─ icons/                 App icons for all platforms
│  │  └─ Cargo.toml / build.rs  Rust dependencies + app-command ACL manifest
│  └─ resources/                Generated: node/, bin/ffmpeg, engine/, public/, theater/, pdfjs/, licenses/
├─ scripts/                     desktop-prepare / build-engine / stage-runtime / run, generate-icons
├─ checks/                      Verification scripts (engine, UI, theater, desktop)
├─ docs/                        Guides + design documents
├─ licenses/                    Third-party notices and licence texts
├─ LICENSE                      MIT License
└─ .github/workflows/           Desktop build + release workflow
```

For a deeper tour see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## 🧪 Testing & verification

```sh
npm run typecheck            # tsc --noEmit
npm run build                # rebuild public/desk.js, desk.css, index.html
npm run test:e2e             # 15 browser/API end-to-end suites
npm run desktop:verify       # 11 desktop engine/picker/updater/config checks
```

Desktop shell checks:

```sh
cd desktop/src-tauri && cargo test                 # Rust unit tests (engine, updater, window state)
node checks/desktop-app-verify.mjs --exe <exe>     # launch app, load UI, menu/IPC, force-kill watchdog (Windows-first)
node checks/desktop-smoke.mjs --platform win32 --app <exe>   # 4 launch scenarios (normal, fallback, attach, attach fallback)
node checks/desktop-update-verify.mjs              # verify a latest.json + artifact signature offline
```

`npm run test:e2e` runs the complete set: **tabs**, **v3** (Firn Archive UI & scroll morph), **movies**, **upgrades 1 & 2**, **UI**, **manager**, **theater**, **theater-pro**, **theater-media**, **theater-materials**, **materials**, **navbar-theater**, **picker** and **zip** verification.

The checks spin up temporary folders and local servers, use Playwright against a Chromium browser, and exercise real FFmpeg fixtures where needed. Set `BRAVE_PATH` if your browser lives somewhere unusual. Full details, CI matrix and how to add checks: [docs/TESTING.md](docs/TESTING.md).

---

## 🧰 Troubleshooting

| Symptom | Fix |
|---|---|
| `Port 4317 is already in use` | Another Episode Desk is running, or start with `PORT=4318 npm start`. The desktop app automatically attaches to a running server on `4317–4336`. |
| Browser didn't show the **Allow** prompt | Enable remote debugging in that same browser profile, then retry. |
| Job shows **Verify in Brave** | Complete the human-verification challenge in the browser window; the job resumes automatically. |
| `ffmpeg` not found / no `.mkv` embedding | Install FFmpeg on `PATH` or set `FFMPEG_PATH` (the desktop app bundles its own). |
| Theater can't see a folder | Settings → Wi-Fi theater → add the folder (or allow everything on this PC). |
| Saved file shows **Missing** | Use **Show in Explorer** / re-point, or **Clean up watched** to remove missing entries. |
| Desktop app shows an error screen | Read the engine log path shown on the splash, or the logs under the app log folder — see [docs/DESKTOP.md](docs/DESKTOP.md#data-and-log-locations). |
| macOS blocks the first launch | Builds are unsigned: right-click the app → **Open**, or allow it under **System Settings → Privacy & Security → Open Anyway**. |

More fixes and log locations: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

---

## 🤝 Contributing, support & project docs

- **[CONTRIBUTING.md](CONTRIBUTING.md)** — set up a dev environment, run checks, and send a pull request.
- **[SUPPORT.md](SUPPORT.md)** — where to get help and which logs to attach.
- **[SECURITY.md](SECURITY.md)** — report a vulnerability privately (please do not open public issues for security problems).
- **[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)** — community expectations.
- **[CHANGELOG.md](CHANGELOG.md)** — release notes.
- **[LICENSE](LICENSE)** — MIT License.
- **Development:** [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) · **Architecture:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · **Configuration & data paths:** [docs/CONFIGURATION.md](docs/CONFIGURATION.md)
- **Desktop app:** [docs/DESKTOP.md](docs/DESKTOP.md) · **Testing:** [docs/TESTING.md](docs/TESTING.md) · **Troubleshooting:** [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)
- **Releasing a new version:** [docs/RELEASING.md](docs/RELEASING.md) — step-by-step rebuild, sign and publish guide.
- **Design documents:** [docs/superpowers/specs/](docs/superpowers/specs/) and [docs/superpowers/plans/](docs/superpowers/plans/).

---

## 📜 Licence & third-party notices

Episode Desk is released under the **MIT License** — see [`LICENSE`](LICENSE). You are free to use, modify, and distribute it, provided the copyright notice and permission notice are kept. The software comes with no warranty.

Third-party components bundled with or used by Episode Desk keep their own licences (full texts and notices in [`licenses/`](licenses/)):

- **Fonts:** DM Sans, Fraunces and IBM Plex Mono — SIL Open Font License 1.1 (bundled from Fontsource packages; licence texts for DM Sans and Fraunces are in `licenses/DM-Sans.txt` and `licenses/Fraunces.txt`).
- **Libraries:** React & React DOM (MIT), Lucide icons (ISC), `pdfjs-dist` / PDF.js (Apache-2.0), `qrcode-generator` (MIT), `playwright-core` (Apache-2.0).
- **Desktop app:** bundles the **Node.js 24.24.0** runtime (MIT, `licenses/Node.txt`) and an unmodified **FFmpeg** executable from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) release `b6.1.1`, licensed under **GPL-3.0-or-later** (`licenses/FFmpeg.txt`, including the source link). Playwright and PDF.js notices are bundled into the app's resources as well.
- **Artwork:** the harbor illustration, Firn Archive marks and PWA icons were generated for Episode Desk (`node scripts/generate-icons.mjs`).

Tauri and its Rust crates are used under their respective MIT/Apache-2.0 licences.

---

<div align="center">

**Built for people who like their downloads tidy, their library sharp, and their TV happy.**

<sub>Episode Desk v3.2.0 · Firn Archive · <a href="https://github.com/billighost/Episode-Desk">github.com/billighost/Episode-Desk</a></sub>

</div>
