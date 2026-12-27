<div align="center">

# Episode Desk

### ❄ Firn Theater · the self-hosted anime & movie download studio with a built-in Wi-Fi cinema

<p>
  <img src="public/icons/icon-192.png" width="88" height="88" alt="Episode Desk icon" />
  &nbsp;&nbsp;
  <img src="public/icons/maskable-192.png" width="88" height="88" alt="Firn Theater icon" />
  &nbsp;&nbsp;
  <img src="public/icons/icon-96.png" width="64" height="64" alt="Episode Desk mark" />
</p>

**Search · Queue · Download silently · Save cleanly · Stream to every TV in the house**

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522.12-3c873a?logo=node.js&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/)
[![Brave](https://img.shields.io/badge/Brave-CDP%20powered-fb542b?logo=brave&logoColor=white)](https://brave.com/)
[![PWA](https://img.shields.io/badge/PWA-installable-1f665e)](https://web.dev/progressive-web-apps/)
[![Third-party notices](https://img.shields.io/badge/notices-OFL%20%C2%B7%20MIT%20%C2%B7%20ISC%20%C2%B7%20Apache-2.0-6f6f6f)](#-licence--artwork)
[![Status](https://img.shields.io/badge/status-v3.0.0%20Firn%20Archive-18201d)](#)

</div>

---

Episode Desk is a **local-first download studio** for **Anime** (AnimePahe) and **Movies & Series** (VideoDownloader), wrapped in a crisp, tactile *Firn Archive* interface — compressed snow-sand `#EAE5DC`, dry crust `#F6F3EC`, Hiba cedar ink `#18201D` and glacial celadon `#1F665E` — with a matching **Nocturne** dark side.

It drives your own signed-in Brave session over the DevTools protocol to queue episodes, pick exact qualities and audio tracks, download in parallel chunks or through the browser's silent download staging, then saves human-readable files into tidy `Title/` folders. And when the download finishes, turn on **Wi-Fi Theater** and your phone, tablet or TV becomes the projector — PIN-gated, QR-paired, and able to play virtually anything with ffmpeg.

> **Why it is different**
> - **Zero cloud.** Queue, library and preferences live in a local JSON file on your PC; media never leaves your PC or LAN.
> - **Silent downloads.** A private background tab + `Browser.setDownloadBehavior` staging means no Save-As dialog, no focus stealing, no Explorer pop-ups.
> - **Fast by design.** Parallel 8/16-connection chunk engine, prefetched next episode, resumable sidecars, in-memory/disk caches, incremental rendering and a 1 s-GOP transcode pipeline.
> - **Gorgeous in both places.** A bespoke React desk and a dependency-free vanilla-ESM theater with custom TV player, image viewer and PDF reader.

---

## ✨ Table of contents

- [Features at a glance](#-features-at-a-glance)
- [Design language](#-design-language)
- [Quick start](#-quick-start)
- [Desktop app (Tauri)](#-desktop-app-tauri)
- [Connect Brave](#-connect-brave)
- [Downloading anime](#-downloading-anime)
- [Downloading movies & series](#-downloading-movies--series)
- [The download manager](#-the-download-manager)
- [Preferences & library](#-preferences--library)
- [Wi-Fi Theater (Firn Theater)](#-wi-fi-theater-firn-theater)
- [Keyboard shortcuts](#-keyboard-shortcuts)
- [Command line](#-command-line)
- [Architecture](#-architecture)
- [Performance notes](#-performance-notes)
- [Testing & verification](#-testing--verification)
- [Troubleshooting](#-troubleshooting)
- [Licence & artwork](#-licence--artwork)

---

## ❄ Features at a glance

### 📥 Download studio

| | |
|---|---|
| **Two providers, one rail** | **Anime**, **Movies & Series**, and **All** unified search in the top rail. Smart title normalization, mirror failover across AnimePahe TLDs, and automatic quality probing. |
| **Smart cataloguing** | Animated hero search, debounced live search, recent searches, movies typeahead suggestions, direct BFF fast-path (<200 ms when warm), and stale-while-revalidate home caches. |
| **Episode matrix** | Chunked episode tiles with click, drag-paint selection, Shift-range, type a range (`1-12, 15`), **All / Unsaved** quick picks, saved & missing badges, and **unaired** episodes clearly disabled. |
| **Quality & audio** | Resolution pills (1080p / 720p / 480p / 360p) with unavailable options disabled, **Subtitled / English dub** audio, and lower-quality fallback control. |
| **Subtitles** | Default language (English, Español, Français, Português, Deutsch, Italiano, Arabic, हिन्दी, Indonesian, 日本語, 中文, or none) with either **Sidecar .srt** (WebVTT auto-converted, BOM-free) or lossless **Embed in .mkv** via ffmpeg `-c copy`. |
| **Movies & seasons** | Multi-season queueing (`Queue 2 Seasons (24 ep)`), VIP/missing resolution detection, standalone films, and optional multi-language subtitle packs. |
| **Watch for new episodes** | Turn on **Watch for new episodes** on a series page and Episode Desk checks the airing feed every 10 minutes, auto-queueing newly aired episodes while the desk is open. |
| **Smart URL paste** | Paste an AnimePahe or VideoDownloader URL into the search box to jump straight to the series or query. |

### ⚡ The download manager

| | |
|---|---|
| **Parallel chunk engine** | `src/fast-download.mjs` probes `Range` support, splits files into multiple MB chunks, and downloads over **8 (Balanced)** or **16 (Turbo)** connections with per-chunk retries, stall watchdogs, and byte-exact resume sidecars. |
| **Prefetch** | While episode *N* downloads, episode *N+1* is pre-staged in a separate background tab right up to the final download click, so the next job starts instantly. |
| **Silent staging** | Brave's `Browser.setDownloadBehavior` writes directly to a private temp folder; no Save-As dialog. |
| **Live telemetry** | Real-time SSE progress: bytes, speed, ETA, and chunk pips (`done / total chunks`, active connections) on every queue row. |
| **Resilience** | Stall watchdog + auto-retry, disk-space preflight (`statfs`), missing-file reconciliation, one-click **Resume interrupted**, library **Scan** importer, and `Import` fallback. |
| **Bandwidth controls** | Global bandwidth cap (Unlimited / 5 / 2 / 1 MB/s), acceleration mode (Off 1 stream / Balanced 8 / Turbo 16) and terminal progress for the CLI. |
| **Batch actions** | Pause / resume queue, drag-to-reorder (or move up/down/top), cancel, retry, clear done & cancelled, sleep/notify when the batch drains, desktop notifications. |
| **Library extras** | Saved tab grouped by show, per-episode **Preview in Firn Theater**, write a gapless `.m3u8` playlist for VLC/MPV, open in default player, show in Explorer, copy path, re-download missing, and **Clean up watched**. |

### 📺 Wi-Fi Theater — *Firn Theater*

Run on port `4318` (ephemeral fallback), gated by a **4-digit PIN** and a QR pairing card, built with **zero frontend dependencies** (vanilla ES modules). Point any phone, tablet, Android TV or browser at it — or install it as a PWA.

- **Continue watching** shelf with progress bars, **Mark watched / unwatched**, and automatic resume positions stored per device.
- **Custom TV player** for video and music: big play/pause, −10 s/+10 s, drag-scrub seek bar with desktop hover-preview thumbnails, speed (0.5×–2×), subtitle menu (sidecars + embedded text tracks, size/background/position), audio-track picker, **data-saver** 480p mode, PiP, fullscreen, bespoke glass volume control, and an Episodes / Playlist drawer.
- **Remote / D-pad friendly**: arrows seek & step episodes, Enter/Space toggles playback, digits 0–9 jump to a percentage, `F` fullscreen, `M` mute, `C` captions, `P` PiP, `Esc`/Backspace closes menus → drawer → player. Media keys work too.
- **Plays almost everything**: broad containers (MKV, AVI, WMV, FLV, MPEG‑TS/M2TS/AVCHD, HEVC/H.265, 10‑bit H.264, …) are **remuxed** losslessly or **transcoded** to H.264/AAC with hardware-encoder detection (NVENC, QSV, AMF, VideoToolbox) and automatic software fallback. Non-native audio (WMA, AIFF, ALAC, APE, MKA, …) converts to AAC.
- **Subtitles**: sidecars and embedded tracks, **Add subtitle** picker that accepts `.srt`/`.vtt` from the current device or browses every subtitle in the share, plus persistent per-episode picks.
- **Image viewer**: zoom, pan, rotate, slideshow, Gallery drawer, dimensions, and server-side TIFF/HEIC → JPEG conversion.
- **PDF viewer** on locally served PDF.js: page thumbnails, zoom/fit, rotate, page navigation, fullscreen.
- **Folder → Download as ZIP**: streaming store-only ZIP with ZIP64 support for huge seasons.
- **Cross-folder search** with kind filters (All / Videos / Images / Audio / PDF) and smart views **All videos**, **All images**, **Recently added**, with hard scan budgets.
- **Big folders**: server-side pagination + incremental rendering on a virtual sentinel.
- **Kiosk privacy**: auto-lock after 15/30/60 min idle (or Off), connected-device list with **Revoke**, and PIN rotation — all controlled from the desk's Settings drawer.

### 🧊 Desk polish

- Responsive sticky navbar whose search drops into its own full-width row at ≤1200 px, with recent searches and typeahead.
- Hovering/focusing the theater button reveals a live **QR + LAN URL + PIN** popover with copy/open actions.
- Native **Add folder** chooser powered by a persistent PowerShell helper started on listen, so the Windows dialog appears instantly.
- Installable PWA for both the desk and the theater with the full **Firn icon set**, manifests, service workers, and a branded boot splash.
- **Firn** (light) and **Nocturne** (dark) themes; keyboard-first navigation with a `?` shortcut sheet.

---

## 🎨 Design language

Episode Desk v3 wears the **Firn Archive** design system — a tactile, paper-and-snow language built around:

| Token | Value | Role |
|---|---|---|
| Snow-sand | `#EAE5DC` | page field |
| Dry crust | `#F6F3EC` | raised cards & surfaces |
| Sanded hollow | `#DFD9CD` / `#DED8CC` | inset wells |
| Hiba cedar ink | `#18201D` | primary text |
| Glacial celadon | `#1F665E` | accent & primary actions |
| Nocturne | deep slate | optional dark side |

Typography pairs **Fraunces** (display) with **DM Sans** (UI) and **IBM Plex Mono** (technical labels), bundled locally — no Google Fonts request at runtime. The repo also carries `public/harbor.jpg`, an original 1800×600 harbor illustration. Explore three interactive theme explorations in [`design-systems.html`](design-systems.html).

---

## 🚀 Quick start

**Requirements:** Windows 10/11 (primary), **Brave** (or Edge/Chrome/Vivaldi), **Node.js 22.12+**, and optionally **ffmpeg** on `PATH` for `.mkv` muxing and theater conversions.

```sh
git clone https://github.com/billighost/Episode-Desk.git
cd Episode-Desk
npm ci
npm start
```

Open **http://127.0.0.1:4317** in the Brave window you want Episode Desk to drive. Keep the terminal open while downloading; **Ctrl + C** stops the server.

> The repo ships the built UI in `public/`. After editing `web/src`, rebuild with `npm run build` (esbuild → `public/desk.js`, `public/desk.css`, `public/index.html`).

**Ports & environment**

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4317` | Desk dashboard port |
| `BRAVE_PATH` / `BRAVE_USER_DATA_DIR` | auto-detected | Browser executable / profile dir containing `DevToolsActivePort` |
| `FFMPEG_PATH` | `ffmpeg` | ffmpeg binary |
| `TEST_PORT` / `TEST_OUTPUT` | `4352` / temp | Used by verification scripts |

---

## 🖥 Desktop app (Tauri)

The same desk and engine also ship as a native **Tauri 2 (Rust)** app for **Windows (x64)**, **macOS (arm64 + x64)** and **Linux (x64)**. Download installers from the [latest GitHub Release](https://github.com/billighost/Episode-Desk/releases/latest).

**What is bundled:** the app carries its own **Node.js 24.24.0** runtime, **FFmpeg** (`ffmpeg-static` b6.1.1, GPL-3.0-or-later — see `licenses/FFmpeg.txt`) and the bundled engine/UI/theater assets, so no global Node, npm or FFmpeg install is needed. State is shared with `npm start` (`%LOCALAPPDATA%\episode-desk\queue-v2.json`; `~/.local/share/episode-desk/` on Linux/macOS), so queue, library and preferences carry over.

**What you still need:** a Chromium-based browser (**Brave**, Edge, Chrome or Vivaldi) with remote debugging enabled for downloads, the same as the web version. WebView2 is built into Windows 11; the Linux `.deb` declares WebKitGTK 4.1 and the AppImage expects it on the host.

**How it starts:** the Rust shell opens a Firn splash, then either attaches to an Episode Desk server already running on `127.0.0.1:4317` or starts the bundled engine on the first free port in `4317–4336` (a stable origin keeps theme/search/service-worker state). Closing the window shuts the engine down cleanly. If the app crashes or is force-killed, a parent-PID watchdog stops the engine and releases its store lock within a few seconds.

**Auto-update:** installed apps check `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json` shortly after startup and via **File → Check for Updates…** (macOS: app menu). A newer version shows a native prompt with release notes; on **Install update** the signed bundle is verified with the embedded minisign public key, installed and the app restarts. Updates are signed with the Tauri updater key (GitHub Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; **keep a backup of the private key** — if it is lost, existing installs reject future updates). Windows NSIS and Linux AppImage update in place; `.deb` users reinstall. Checking works even when no update is due (an "up to date" dialog appears for manual checks).

**Unsigned OS builds:** the installers are not code-signed yet, so the first run shows OS warnings:

- **Windows:** SmartScreen "Windows protected your PC" → **More info → Run anyway**.
- **macOS:** Gatekeeper blocks the first launch → right-click the app → **Open**, or **System Settings → Privacy & Security → Open Anyway**.

Signing certificates can be added later as GitHub Actions secrets without changing the architecture.

**Develop / build locally**

```sh
npm ci
npm run desktop:prepare            # build web UI + engine bundle + stage Node & FFmpeg for this OS
npm run desktop:build              # desktop:prepare + tauri build (installers under desktop/src-tauri/target/release/bundle)
npm run desktop:verify             # engine + resources + shutdown/watchdog checks
node checks/desktop-app-verify.mjs --exe <built episode-desk(.exe)>   # launch app, load UI, force-kill watchdog check (Windows)
node checks/desktop-smoke.mjs --platform win32 --app <path>          # CI launch smoke
```

Local release builds with updater artifacts need `TAURI_SIGNING_PRIVATE_KEY` (path or key content) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. macOS builds need Xcode command-line tools; Linux needs the WebKitGTK 4.1 dev packages listed in `.github/workflows/desktop.yml`.

**Releases:** push a `v*` tag (for example `v3.1.1`) to run the [Desktop workflow](.github/workflows/desktop.yml): it verifies the engine, builds Windows (`nsis`, `msi`), Linux (`deb`, `appimage`), macOS arm64 and x64 (`dmg`, `app`), smoke-launches each build, and publishes the installers, updater bundles, `.sig` files and merged `latest.json` to a public GitHub Release. `workflow_dispatch` runs the same build and uploads artifacts without publishing a release.

---

## 🔌 Connect Brave

Episode Desk automates **your own signed-in browser profile** over CDP — no separate credentials, no scraping cookies.

1. Open `brave://inspect/#remote-debugging` in your usual Brave window.
2. Enable **Allow remote debugging for this browser instance**.
3. Open `http://127.0.0.1:4317` in the same browser and click **Connect** / add your first title. If Brave shows an **Allow** prompt, accept it once.
4. Episode Desk keeps **one silent background tab** for dashboard work and reuses the session, deduplicating in-flight CDP connections so the prompt only appears once.

Episode Desk auto-detects **Brave, Microsoft Edge, Google Chrome and Vivaldi** on Windows/macOS/Linux, and can also launch Brave for you if the remote-debugging port isn't open yet.

> If the target site presents a human-verification challenge, complete it in the browser window; Episode Desk pauses the job, marks the row **Verify in Brave**, and resumes automatically when you're done.

---

## 📥 Downloading anime

1. Pick **Anime** (or **All**) in the rail, search for the series and open its page. Include the year (`Hunter x Hunter (2011)`) to separate editions.
2. Choose episodes in the matrix — click, drag across, Shift-click a range, type `1-12, 15`, or hit **All**. Unaired episodes are disabled automatically.
3. Pick **Resolution**, **Audio track** (Subtitled / English dub) and whether lower quality may be used as a fallback.
4. Click **Download N episodes**. The first starts immediately unless the queue is paused.

While a job runs, Episode Desk finds the requested edition, follows episode pagination, opens the matching episode, waits for Continue to unlock, and clicks the Kwik download button. Supported by the **prefetch** stage, the next queued episode is already parked at its download button.

---

## 🎬 Downloading movies & series

Open the **Movies & Series** rail and pick a title. Series pages show season tabs and a **Multi-season queue** selector; films show a single **Download movie** action.

- Unavailable (VIP or missing) resolutions are visibly disabled and skipped.
- Choose your **Default movies & series subtitle** language(s) and whether to embed them in `.mkv`.
- Direct signed-URL downloads use the parallel chunk engine with live speed/ETA/chunk telemetry.

---

## ⚡ The download manager

Episode Desk v3 ships a real download manager, not a single stream:

- **Parallel Range engine** — `src/fast-download.mjs` probes `Content-Range`, plans balanced chunks, fetches them concurrently, retries transient failures, aborts stalled chunks, and resumes from a `.part.json` chunk map.
- **Telemetry** — queue rows show received/total bytes, speed, ETA, and chunk pips with active connection count.
- **Prefetch** — the next anime episode is staged on a separate background tab and handed over when the current episode completes (invalidated on pause, cancel, reorder or remove).
- **Integrity** — files land in a temporary `.partial-*` folder first, are verified as real MP4/Matroska containers, then moved into place. Existing files are preserved by numbering new copies (`… (2).mp4`).
- **Clean names** — e.g. `Hunter x Hunter (2011) - Episode 1 (1080p Sub).mp4`, `Breaking Bad - Season 5 Episode 1 (720p).mp4`, `Breaking Bad - Season 5 Episode 1 (720p).Español.srt`, `Titanic (720p).mp4` + `Titanic (720p).English.srt`, or a remuxed `.mkv` when embedding subtitles.

---

## ⚙️ Preferences & library

Open **Settings** (the gear or `S`) to tune everything; changes are debounced and saved to the local state file.

- **Episode Desk folder** — destination root (default `Downloads/Episode Desk`) with live path preview and free-space pill.
- **Default resolution** (1080p / 720p / 480p / 360p), **Default anime audio** (Subtitled / English dub), **Default movies & series subtitle**, **Subtitle container** (Sidecar .srt / Embed in .mkv).
- **Lower-quality fallback**, **On episode error** (Pause queue / Continue), **Desktop notifications**, **Bandwidth cap**, **Download acceleration** (Off / Balanced · 8 / Turbo · 16), **When the queue finishes** (Stay / Notify / Sleep PC).
- **Theme** — **Firn** (light) or **Nocturne** (dark).
- **Wi-Fi theater** — on/off, **Allow access** (approved folders or everything on this PC), QR pairing, PIN rotation, **Auto-lock**, and connected devices with **Revoke**.
- **Library tools** — **Scan** imports pre-existing organised files from the library folder; **Clean up watched** removes watched media; **Resume interrupted** re-queues jobs left by a hard shutdown.

State is persisted to `%LOCALAPPDATA%\episode-desk\queue-v2.json` on Windows (`~/.local/share/episode-desk/queue-v2.json` on Linux). The queue, saved library, watchlist and preferences survive restarts; waiting episodes resume on your command.

---

## 📺 Wi-Fi Theater (Firn Theater)

1. Open **Settings → Wi-Fi theater** and flip the switch **On**.
2. Choose what the theater can see: **Allow access** → the **Episode Desk library** plus any **Add folder** roots, or **everything on this PC**.
3. Scan the **QR code** (or open the LAN URL and enter the 4-digit **PIN**) on any device on the same Wi-Fi.
4. Browse folders with real folder mosaics, open videos, images, audio and PDFs, and hit **Continue watching** to resume.

The theater is a separate, self-contained server under `src/theater/` with a session cookie, login lockout, CSRF protection, per-root containment checks (symlink/junction-aware), scanning budgets, and a service worker that never caches `/api/*` or Range requests.

**Player highlights:** custom overlay & remote navigation, hover-scrub frame previews, embedded + sidecar subtitles with custom cue rendering, data-saver transcoding, audio/music mode with shuffle & repeat, PDF.js viewer, ZIP export, smart views, and kiosk auto-lock.

---

## ⌨️ Keyboard shortcuts

**Desk**

| Keys | Action |
|---|---|
| `/` | Jump to search |
| `Q` | Open/close the queue |
| `S` | Open/close settings |
| `1` `2` `3` | Anime · Movies & Series · All sources |
| `Backspace` | Return from a title to the grid |
| `?` | Show the shortcut sheet |
| `Esc` | Close panel / clear focus |

**Firn Theater player**

| Keys | Action |
|---|---|
| `Space` / `K` / `Enter` | Play / pause |
| `←` / `J` · `→` / `L` | Seek −10 s / +10 s |
| `↑` / `↓` | Next / previous episode or track |
| `0–9` | Jump to 0–90 % |
| `F` · `M` · `C` · `P` | Fullscreen · mute · captions · picture-in-picture |
| `Esc` / `Backspace` | Close menu → drawer → player |
| Media keys | Play/pause, next, previous, stop |

---

## 🖥 Command line

```sh
# Anime episodes / ranges
npm run download -- "Hunter x Hunter (2011)" 51 1080

# Movies & series with seasons + subtitles
node src/cli.mjs "Breaking Bad S5" --provider movies --season 5 --episodes 1-3 --sub es --mux

# Standalone film
node src/cli.mjs "El Camino: A Breaking Bad Movie" --provider movies --movie --sub en
```

Options include `--provider`, `--episodes`, `--season`, `--movie`, `--quality`, `--audio`, `--sub`, `--mux`, `--no-fallback`, `--acceleration`, `--folder`, `--detail-path`, `--subject-id`, `--search-query`. Run with `--help` for the full list.

---

## 🏗 Architecture

```text
episode-desk/
├─ src/                        Node.js 22 ESM backend (zero-build)
│  ├─ server.mjs               Desk HTTP server, SSE, static assets, image proxy
│  ├─ queue.mjs                Persistent queue, lanes, prefetch, watchlist
│  ├─ runner.mjs               Anime automation (AnimePahe → Kwik)
│  ├─ movies-runner.mjs        Movies & Series automation + direct BFF
│  ├─ catalog.mjs              AnimePahe catalog + mirror failover
│  ├─ movies-catalog.mjs       VideoDownloader catalog + signed URLs
│  ├─ brave-session.mjs        CDP connection, tab management, browser detection
│  ├─ brave-download.mjs       Silent CDP download staging + progress
│  ├─ fast-download.mjs        Parallel HTTP Range chunk engine
│  ├─ save-video.mjs           Container sniffing, naming, .mkv mux, saving
│  ├─ folder-picker.mjs        Warm PowerShell/OS folder dialog helper
│  ├─ episodes.mjs / cli.mjs   Episode expression parser & CLI
│  └─ theater/                 Firn Theater (vanilla ES modules, no bundler)
│     ├─ server.mjs            PIN auth, sessions, streaming, transcode, thumbnails
│     ├─ files.mjs             Roots, containment, listing, search, previews
│     ├─ app.js / player.js    Theater UI and custom media player
│     ├─ pdf-viewer.js / zip.mjs / sw.js
│     └─ theater.css / index.html / manifest.webmanifest
├─ web/                        React 19 + TypeScript desk source (esbuild)
│  ├─ index.html
│  └─ src/
│     ├─ App.tsx, main.tsx
│     ├─ components/           browse, movies, series, queue, settings, canvas…
│     ├─ hooks/                useDeskState (SSE), catalog & search hooks
│     ├─ styles/               Firn Archive CSS (light + Nocturne)
│     └─ types / utils
├─ public/                     Built UI (desk.js/css), fonts, icons, harbor.jpg, PWA
├─ checks/                     16 automated end-to-end verification scripts
├─ scripts/generate-icons.mjs  Reproducible Firn PWA icon generator
├─ docs/superpowers/specs/     Design documents
├─ design-systems.html         Interactive Sandy-Snow design studio
└─ licenses/                   Font & library notices
```

**Runtime data flow**

```text
React desk ──fetch/SSE──▶ src/server.mjs ──▶ queue.mjs ──▶ runner / movies-runner
                                             │                 │
                                             │                 ├─ brave-session (CDP)
                                             │                 ├─ brave-download (staging)
                                             │                 └─ fast-download (chunks)
                                             │                          │
                                             └────────────────────▶ save-video ──▶ Library
                                                                                 │
Phone / TV ──PIN/QR──▶ src/theater/server.mjs ◀── file roots ─────────────────────┘
                         ├─ browse / thumbs / previews / search
                         ├─ stream (Range / remux / transcode via ffmpeg)
                         └─ ZIP, subtitles, PDF, PWA shell
```

---

## 🚀 Performance notes

A lot of care went into making v3 feel instant on both sides:

- **Theater backend** — mtime-validated directory cache, page-only lazy hydration, pre-indexed sidecar matching, cached `realpath` for scanning (fresh `realpath` on containment checks), gzip/brotli static shell with ETags & in-flight dedupe, 512 KiB stream buffers, parallel hardware-encoder probing, 1 s-GOP fragmented-MP4 transcoding for fast first play, native `zlib.crc32` ZIP streaming, and scan/thumbnail/probe caches with bounds.
- **Theater frontend** — incremental tile appending instead of board rebuilds, in-memory resume/watched maps, batched/bounded preview fetching, AbortController navigation + browse LRU cache, coalesced player DOM writes, lazy PDF context creation, and CSS without per-tile backdrop blurs or paint-heavy transitions.
- **Desk frontend** — CSS-variable scroll morph (no per-frame React renders), memoized views/cards/rows with stable callbacks, coalesced SSE progress updates, gated search hooks with client caches, and latin-only font subsets.
- **Desk backend** — decoupled network/disk parallel download pipeline with backpressure and short-write loops, drained sidecar checkpoints, shared guest-token cache, bounded caches, async `scanExistingFolder`, and request-abort signals.

---

## ✅ Testing & verification

```sh
npm run typecheck     # tsc --noEmit
npm run build         # rebuild public/desk.js + desk.css + index.html
npm run test:e2e      # 13 browser/API end-to-end suites
npm run desktop:verify        # desktop engine hooks, picker helpers, bundled engine
node checks/save-dialog.mjs   # optional Windows native Save-As dialog check
```

`npm run test:e2e` runs the complete set: **tabs**, **v3 (Firn Archive UI & scroll morph)**, **movies**, **upgrades 1 & 2**, **UI**, **manager (parallel engine, prefetch, unaired, search clear)**, **theater**, **theater-pro (PWA, ZIP, probing, search/smart, player, PDF, SW)**, **theater-media (subtitles, images, audio, 10-bit, music mode)**, **navbar-theater**, **picker** and **zip** verification.

The checks spin up temporary folders and local servers, use Playwright against Brave/Edge, and exercise real ffmpeg fixtures. Set `BRAVE_PATH` if your browser lives somewhere unusual.

---

## 🛠 Troubleshooting

| Symptom | Fix |
|---|---|
| `Port 4317 is already in use` | Another Episode Desk is running, or set `PORT=4318 npm start`. |
| Brave didn't show the **Allow** prompt | Enable `brave://inspect/#remote-debugging` in that same profile, then retry. |
| Job shows **Verify in Brave** | Complete the human-verification challenge in the Brave window; the job resumes automatically. |
| `ffmpeg` not found / no `.mkv` embedding | Install ffmpeg and ensure it's on `PATH` (or set `FFMPEG_PATH`). |
| Theater can't see a folder | Settings → Wi-Fi theater → **Add folder**, then approve the folder (or allow everything on this PC). |
| Folder chooser was slow on Windows | It's kept warm in the background; reopening Settings re-warms it. |
| A saved file shows **Moved / Missing** | Use **Show in Explorer** or re-point it; **Clean up watched** removes missing entries. |

---

## 📜 Licence & artwork

Episode Desk is a personal project; no top-level licence file is included yet, so treat the source as all-rights-reserved unless the owner says otherwise.

- **Fonts:** DM Sans, Fraunces and IBM Plex Mono are licensed under the **SIL Open Font License 1.1** (`licenses/`).
- **Icons:** [Lucide](https://lucide.dev/) (ISC); PDF rendering via [pdfjs-dist](https://mozilla.github.io/pdf.js/) (Apache-2.0); React & React DOM (MIT); `qrcode-generator` (MIT).
- **Desktop app:** bundles the **Node.js 24.24.0** runtime (MIT, `licenses/Node.txt`) and an unmodified **FFmpeg** executable from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) release `b6.1.1` licensed under **GPL-3.0-or-later** (`licenses/FFmpeg.txt`, source link included); `playwright-core` (Apache-2.0) and `pdfjs-dist` (Apache-2.0) notices are bundled too.
- **Artwork:** the harbor illustration and Firn Archive marks were generated for Episode Desk. PWA icons are reproducible via `node scripts/generate-icons.mjs`.
- Full third-party notices live in [`licenses/`](licenses/).

---

<div align="center">

**Built with ❤ for people who like their downloads tidy, their library sharp, and their TV happy.**

<sub>Episode Desk v3.0.0 · Firn Archive · <a href="https://github.com/billighost/Episode-Desk">github.com/billighost/Episode-Desk</a></sub>

</div>
