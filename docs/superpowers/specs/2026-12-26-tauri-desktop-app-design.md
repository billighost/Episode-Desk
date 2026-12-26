# Episode Desk — Tauri Desktop App (Windows, macOS, Linux)

## Intent

Ship Episode Desk as a real installable desktop app built with **Tauri 2 (Rust)** around the
existing Node engine, while keeping the current `npm start` web workflow (and the Vercel static
deployment) working unchanged.

The app must work on a clean machine: it bundles the **Node runtime** and **FFmpeg**, and the
installer installs them with the app. The user still needs a Chromium-based browser (Brave,
Edge, Chrome or Vivaldi) with remote debugging for downloads — that requirement is unchanged
from the web version.

Deliverables:

1. A Tauri/Rust desktop shell (`desktop/`) that starts, health-checks, displays and cleanly
   stops the bundled engine.
2. A reproducible build pipeline (`scripts/desktop-*.mjs`) that bundles the engine and stages
   the platform's Node + FFmpeg runtime.
3. GitHub Actions that build installers for Windows (x64), Linux (x64) and macOS (arm64 + x64)
   and publish them to a public GitHub Release on tag.
4. Auto-update from GitHub Releases: signed updater bundles, `latest.json`, in-app check at
   startup and via a menu item, prompt → download → verify → install → restart.
5. Local and CI verification that the bundled engine, the installed app, and `npm start` all
   work.
6. Make `billighost/Episode-Desk` public (after a secret audit), commit and push the current
   working tree (including the pending Firn materials work) to `origin/main`, then tag and
   release.

## Goals

- `Episode Desk` desktop app opens a native window showing the existing Firn Archive UI served
  by the local engine on `http://127.0.0.1:<port>`.
- App lifecycle handled in Rust: free-port selection, spawning the bundled Node engine, waiting
  for readiness, splash/error screen, logging, clean shutdown of the engine on exit, single
  instance.
- If an Episode Desk web server is already running on `127.0.0.1:4317`, the desktop app
  **attaches** to it instead of failing on the shared state lock (and does not kill it on exit).
- Bundled runtime works offline: Node 24 LTS + FFmpeg are inside the installer; no global
  Node/npm/FFmpeg install is needed. State is shared with `npm start` (same store path), so
  queue/library/preferences carry over.
- `npm start` behaves exactly as before (same ports, routes, assets, state path, tests).
- Cross-platform folder picker in the engine (macOS `osascript`, Linux `zenity`/`kdialog`) so
  "Add folder" works on every OS; Windows PowerShell picker is unchanged.
- GitHub Actions produces installers for all targets on tag push and publishes a public GitHub
  Release; also runnable via `workflow_dispatch` with artifacts.
- **Auto-update from GitHub Releases:** the app checks
  `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json`, compares
  versions, asks the user before installing, verifies the Tauri minisign signature, installs and
  restarts. Updates are available for Windows NSIS, macOS `.app`, and Linux AppImage (`.deb`
  users update via apt/manual reinstall).
- The repository `billighost/Episode-Desk` is **public**, so Releases, installers and
  `latest.json` are anonymously downloadable.
- Version bumped to `3.1.0` across `package.json`, Tauri config, Rust crate, and health endpoint.

## Non-goals

- Rewriting the download engine/catalogues/theater in Rust (Option C — rejected).
- Bundling a browser (Brave/Edge/Chrome/Vivaldi remain user-installed).
- Code signing / macOS notarization / Windows EV certificates (unsigned builds; document the
  SmartScreen/Gatekeeper warnings and the secret names to add later).
- Auto-update *code signing keys* are not OS code signing — the Tauri updater key is in scope
  (see Decisions); OS code signing/notarization is not.
- Tray icon, deep links, protocol handlers, mobile targets.
- Replacing or removing the Vercel static deployment.

## Constraints

- One engine codebase: desktop uses the same `src/` engine via env overrides; no fork.
- Repository `billighost/Episode-Desk` is currently private but the user approved making it
  **public**; stored git credentials have admin. Before flipping visibility, audit tracked
  files, git history and untracked files for secrets (`.env.local` / `.vercel` are gitignored)
  and confirm nothing sensitive is committed. Public repos get free standard GitHub Actions
  minutes, so the build matrix is not billed against the private quota.
- Local machine is Windows 11, Node 24.12, Rust 1.99 (GNU default, MSVC toolchain installed),
  ~10 GB free disk. VS Build Tools lacks the C++ linker/SDK libs locally — the implementation
  installs the VC++ workload (or falls back to the GNU target) for local builds; CI
  `windows-latest` has MSVC preinstalled.
- Windows installer size is dominated by Node (~87 MB exe) + FFmpeg (~90 MB uncompressed); this
  is accepted (the user chose bundled runtimes over a lean app).
- FFmpeg binary from `ffmpeg-static` is **GPL-3.0-or-later**; its license/notice must ship in
  `licenses/` and be surfaced in the app/README.
- Tauri 2 CLI pinned `@tauri-apps/cli@2.13.1`; Rust crates pinned to Tauri 2.x.
- Downloads for Node/FFmpeg are verified: Node via `SHASUMS256.txt`, FFmpeg via release asset
  digest when present plus a `-version` smoke check.

## Approaches considered

- **A. Tauri shell + bundled Node engine sidecar (chosen).** Rust window/lifecycle around the
  existing Node engine, with Node + FFmpeg staged into Tauri resources. Full feature parity
  immediately, reuses existing tests, Rust owns app-level concerns. Trade-off: larger installer,
  two runtimes.
- **B. Tauri shell + system Node.** Smaller installer but requires Node 22+ on the user's
  machine; not a clean install. Rejected by the user in favour of bundling.
- **C. Rewrite engine in Rust.** Native/tiny but months of work and high regression risk across
  ~200 KB of working logic and 16 test suites. Rejected.

## Decisions (calls made while designing)

- **Node runtime:** Node **24 LTS** pinned at `24.24.0`, binary only (`node.exe`/`node`), from
  `nodejs.org/dist` with SHA256 verification. Engine is a single esbuild bundle, so npm and
  `node_modules` are not shipped (only the static PDF.js subset is).
- **FFmpeg:** `ffmpeg-static` release tag `b6.1.1`, assets `ffmpeg-<platform>-<arch>.gz`
  (win32-x64, linux-x64, linux-arm64, darwin-arm64, darwin-x64 verified reachable). Gunzip to
  `ffmpeg`/`ffmpeg.exe`; `FFMPEG_PATH` env is set by Rust for the engine. `ffprobe` is not used
  anywhere in the engine (verified).
- **State sharing:** keep existing `storePath` (`%LOCALAPPDATA%\episode-desk\queue-v2.json`,
  `~/.local/share/episode-desk/...`) so app and `npm start` share queue/library/preferences.
- **Attach-or-spawn + stable port:** Rust first probes `GET http://127.0.0.1:4317/api/health`; if
  it returns `app: "episode-desk"`, attach to it. Otherwise it scans a fixed port sequence
  (`4317..4336`, first free port) and spawns the engine there; only if all are taken does it use
  an ephemeral port. A stable origin preserves webview `localStorage` (recent searches, theme
  mirror) and the service-worker cache across launches.
- **Orphan protection:** Rust passes `EPISODE_DESK_PARENT_PID` to the engine; the engine polls
  parent liveness every 2 s (and exits on stdin EOF) and calls `stop()` if the app crashes or is
  force-killed, releasing the state lock.
- **WebView runtime:** keep Tauri's default Windows WebView2 bootstrapper (Windows 11 ships
  WebView2; only older Windows installs fetch it); the Linux `.deb` declares its
  `webkit2gtk-4.1` dependency and the AppImage documents WebKitGTK as a system requirement. No
  offline WebView2 installer is embedded (saves ~130 MB).
- **Graceful shutdown:** engine gets a random `EPISODE_DESK_CONTROL_TOKEN`; new
  `POST /api/shutdown` requires `x-desk-token` + local `Origin` and calls the existing `stop()`
  then exits. Rust calls it on exit, waits up to ~3 s, then kills the child. Attached mode does
  not shut down the external server.
- **Health endpoint:** lightweight `GET /api/health` → `{ ok, app: "episode-desk", version, pid,
  port }`, behind the existing local-origin check.
- **Rust HTTP:** minimal `std::net::TcpStream` HTTP/1.1 helper for health/shutdown — no extra
  HTTP crate.
- **Single instance:** `tauri-plugin-single-instance` focuses the existing window.
- **No tray:** closing the window quits the app and stops the engine (predictable lifecycle).
- **macOS builds:** separate jobs for arm64 (`macos-14`) and x64 (`macos-15-intel`, with
  fallback to another x64 runner if unavailable) — avoids universal-binary lipo of Node/FFmpeg.
- **Linux:** `ubuntu-22.04` (x64) with WebKitGTK 4.1 deps; targets `deb` + `appimage`.
- **Windows:** `windows-latest`; targets `nsis` + `msi`.
- **Version:** `3.1.0`; release tag `v3.1.0`.
- **Auto-update from GitHub Releases (public repo):**
  - Plugin: `tauri-plugin-updater` (Rust-driven) + `tauri-plugin-dialog` (native prompt) — the
    web UI is remote and does not use Tauri IPC, so update checks live in Rust.
  - Keys: generate an Ed25519/minisign keypair once with `tauri signer generate`; public key in
    `tauri.conf.json` → `plugins.updater.pubkey`; private key + password stored as GitHub
    Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and
    `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (never committed/printed). Keep a local backup; losing
    the private key means existing installs reject future updates.
  - Config: `bundle.createUpdaterArtifacts: true`; endpoints
    `["https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json"]`;
    `plugins.updater.windows.installMode: "passive"` (default; small progress window).
  - Bundles: Windows NSIS (`updaterJsonPreferNsis: true`; MSI still built for manual install),
    macOS `app.tar.gz`, Linux AppImage. `.deb` is not updater-managed.
  - Behaviour: silent check ~3 s after the engine is ready; menu item **Check for Updates…**
    (menu also has About / Quit); when a newer version exists show a native dialog with version
    and release notes ("Episode Desk will restart; active downloads pause and can be resumed");
    on accept download + install + `app.restart()`. Errors show a dialog and are logged. Never
    installs without confirmation. Update checks use HTTPS only.
  - Release must be **published** (`releaseDraft: false`) so `releases/latest/download/...`
    resolves; `tauri-action` generates/merges `latest.json` across matrix jobs
    (`uploadUpdaterJson: true`, preserves other platforms).
- **Resources root quirk:** bundled `playwright-core` resolves `packageRoot = join(__dirname,
  "..")` and requires `package.json` + `browsers.json` there. Engine bundle lives at
  `resources/engine/engine.mjs`, so `resources/package.json` (minimal) and
  `resources/browsers.json` (copied from `playwright-core`) must exist. Verified in a prototype.
- **Engine bundle format:** esbuild ESM with a banner providing `createRequire`, `__filename`
  and `__dirname` (playwright-core internals need CJS globals). Bundles `src/server.mjs` +
  `playwright-core` + `qrcode-generator` (~8 MB). Verified: `/api/state` and
  `/api/brave/status` respond from the bundled engine once `package.json` + `browsers.json` are
  staged.

## Architecture

```text
┌──────────────── Episode Desk desktop app (Tauri 2 / Rust) ────────────────┐
│ main window: splash (desktop/ui) → navigates to http://127.0.0.1:<port>/   │
│ Rust: single-instance · probe 4317 · pick port · spawn engine · logs ·     │
│       wait /api/health · eval navigate · on exit POST /api/shutdown + wait │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ spawns (bundled node binary)
┌───────────────────────────────▼────────────────────────────────────────────┐
│ resources/engine/engine.mjs  (bundled src/server.mjs + playwright-core)    │
│ resources/public/            (built Firn Archive UI)                       │
│ resources/theater/           (Firn Theater static assets)                  │
│ resources/pdfjs/             (build/pdf.min.mjs, pdf.worker.min.mjs,       │
│                               cmaps/, standard_fonts/)                     │
│ resources/bin/ffmpeg(.exe)   → FFMPEG_PATH                                 │
│ resources/node/node(.exe)    (Node 24.24.0 runtime)                        │
│ resources/package.json + resources/browsers.json (playwright-core shim)    │
└────────────────────────────────────────────────────────────────────────────┘
```

Engine env set by Rust: `PORT`, `EPISODE_DESK_PUBLIC_DIR`, `EPISODE_DESK_THEATER_DIR`,
`EPISODE_DESK_PDFJS_DIR`, `FFMPEG_PATH`, `EPISODE_DESK_CONTROL_TOKEN`,
`EPISODE_DESK_PARENT_PID`, plus inherited env.
Engine stdio goes to a log file in the platform log dir (Tauri `app_log_dir()`), e.g.
`.../episode-desk/engine.log`.

### Engine changes (small, backward compatible)

- `src/server.mjs`:
  - `publicDir` honours `EPISODE_DESK_PUBLIC_DIR` (fallback unchanged).
  - `GET /api/health` (inside existing origin check) returns `{ ok: true, app: "episode-desk",
    version: <package version>, pid: process.pid, port }`.
  - `POST /api/shutdown`: requires `x-desk-token` matching `EPISODE_DESK_CONTROL_TOKEN` (only
    enabled when that env is set) and local `Origin`; responds 200 then calls `stop()` and
    `process.exit(0)`. 403/404 otherwise.
  - Lifetime watchdog: when `EPISODE_DESK_PARENT_PID` is set, poll `process.kill(pid, 0)` every
    2 s and shut down via the same path on stdin EOF or dead parent. Disabled when the env is
    unset, so `npm start` behaviour is unchanged.
- `src/theater/server.mjs`:
  - `THEATER_DIR`, `PUBLIC_DIR`, `PDFJS_DIR` honour `EPISODE_DESK_THEATER_DIR`,
    `EPISODE_DESK_PUBLIC_DIR`, `EPISODE_DESK_PDFJS_DIR` (fallbacks unchanged).
- `src/folder-picker.mjs`: add non-Windows `pick()` implementations:
  - macOS: `osascript -e 'POSIX path of (choose folder with prompt "...")'` (cancel → null).
  - Linux: `zenity --file-selection --directory --title=...` or `kdialog --getexistingdirectory`
    (cancel → null); if neither exists, reject with a clear message.
  - Windows path untouched.
- No changes to queue/runner/catalog/theater logic. `FFMPEG_PATH` already drives
  `detectFfmpeg` and all ffmpeg spawns.

### Desktop project layout

```text
desktop/
├─ ui/index.html              splash + error screen (Firn styling, no build step)
└─ src-tauri/
   ├─ Cargo.toml              tauri 2, tauri-plugin-single-instance 2, tauri-plugin-updater 2,
   │                          tauri-plugin-dialog 2, serde, serde_json
   ├─ build.rs
   ├─ tauri.conf.json         productName "Episode Desk", identifier com.billighost.episodedesk,
   │                          version 3.1.0, frontendDist "../ui", resources map "../resources/" → "resources/",
   │                          createUpdaterArtifacts true, plugins.updater (pubkey, endpoints)
   ├─ capabilities/default.json
   ├─ icons/                  generated by `npx tauri icon public/icons/icon-512.png` (ico, icns, pngs)
   └─ src/
      ├─ main.rs              app setup, lifecycle, HTTP helper, engine supervisor
      └─ updater.rs           startup check, menu check, dialog prompt, download/install/restart
```

- Rust state: `Mutex<Option<Engine>>` holding `{ child, port, attached, token }`.
- `main.rs` flow: single-instance plugin → create window (loads `ui/index.html`) → probe 4317 →
  attach or spawn → poll `/api/health` every 200 ms up to 30 s → on success
  `eval("window.location.replace('http://127.0.0.1:<port>/')")`; on failure
  `eval("window.__deskError(...)")` with message + log path.
- `RunEvent::ExitRequested` → shutdown (POST `/api/shutdown` with token, wait ≤3 s, kill child),
  then exit.
- Updater flow after the engine is ready: spawn a thread ~3 s later → `updater.check()` → if
  `Some(update)` → `dialog().message(...).buttons(OkCancel)` → on confirm
  `update.download_and_install()` → `app.restart()`. Menu "Check for Updates…" runs the same
  check on demand (with an "up to date" dialog). Lifecycle/update events are appended to
  `desktop.log` next to `engine.log`.
- Windows spawn uses `CREATE_NO_WINDOW` (no console flash).
- Window: 1280×820, min 960×640, centered, title "Episode Desk", icon from bundle.
- Splash/error page exposes `window.__deskError(message, logPath)`; Rust calls it via `eval`.

### Build pipeline

- `scripts/desktop-build-engine.mjs` (run by `npm run desktop:prepare`):
  - esbuild `src/server.mjs` → `desktop/resources/engine/engine.mjs` (ESM, target node22, banner
    with `createRequire`/`__filename`/`__dirname`, `logLevel: warning`).
  - copy `public/` → `desktop/resources/public/`; `src/theater/` → `desktop/resources/theater/`.
  - copy PDF.js subset from `node_modules/pdfjs-dist` → `desktop/resources/pdfjs/`: `build/pdf.min.mjs`,
    `build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `LICENSE`.
  - write `desktop/resources/package.json` (name `episode-desk-engine`, version) and copy
    `node_modules/playwright-core/browsers.json` → `desktop/resources/browsers.json`.
  - copy licenses (Node, FFmpeg GPL notice, playwright-core, qrcode-generator, pdfjs) into
    `desktop/resources/licenses/` and `licenses/` in the repo.
- `scripts/desktop-stage-runtime.mjs --platform <win32|linux|darwin> --arch <x64|arm64>`:
  - Node 24.24.0: download zip/tar.gz + `SHASUMS256.txt`, verify SHA256, extract only the node
    binary → `desktop/resources/node/` (`node.exe` / `node`), chmod 755.
  - FFmpeg: download `ffmpeg-<platform>-<arch>.gz` from `eugeneware/ffmpeg-static` release
    `b6.1.1`, verify digest from GitHub release API when available, gunzip →
    `desktop/resources/bin/ffmpeg(.exe)`, chmod 755, run `-version` smoke check (skipped when
    cross-staging for another OS).
  - Cache downloads in `.desktop-cache/` (gitignored); CI caches that dir.
- `npm run desktop:prepare` = `npm run build` (web) + engine bundle + stage for current platform.
- `npm run desktop:build` = `desktop:prepare` + `tauri build` (run in `desktop/` with the pinned
  `@tauri-apps/cli` devDependency). With `createUpdaterArtifacts: true` and
  `TAURI_SIGNING_PRIVATE_KEY`/`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` set, Tauri emits updater
  bundles + `.sig` files next to installers.
- `npm run desktop:verify` = `node checks/desktop-verify.mjs`.
- Updater key setup (one-off, documented in README): `npx tauri signer generate -w` creates the
  keypair outside the repo; implementation sets the two GitHub secrets via the API using the
  stored admin credential (values never printed) and commits the public key in `tauri.conf.json`.
- `.gitignore` additions: `desktop/resources/`, `desktop/src-tauri/target/`, `.desktop-cache/`,
  `*.key` (updater private key backups are never committed).
- `.vercelignore` additions: `/desktop/`, `/.github/` (keep `web/` for Vercel build).

### GitHub Actions — `.github/workflows/desktop.yml`

- Triggers: `workflow_dispatch`; push tags `v*`; pull_request/push to main limited to
  `paths: desktop/**, scripts/desktop-*.mjs, checks/desktop-verify.mjs, src/**, web/**, public/**,
  package.json, package-lock.json`.
- Permissions: `contents: write` (for releases).
- Job `verify` (ubuntu-latest): `npm ci`, `npm run typecheck`, `npm run build`,
  `npm run desktop:prepare` (linux staging), `npm run desktop:verify`.
- Job `build` matrix:
  | target | runner | platform/arch | bundles |
  |---|---|---|---|
  | windows-x64 | windows-latest | win32 / x64 | nsis, msi |
  | linux-x64 | ubuntu-22.04 | linux / x64 | deb, appimage |
  | macos-arm64 | macos-14 | darwin / arm64 | dmg, app |
  | macos-x64 | macos-15-intel | darwin / x64 | dmg, app |
- Steps per build job: checkout → setup-node 24 (for build scripts) → `dtolnay/rust-toolchain@stable`
  → `Swatinem/rust-cache@v2` (workspaces `desktop/src-tauri`) → Linux apt deps
  (`libwebkit2gtk-4.1-dev`, `libappindicator3-dev`/`libayatana-appindicator3-dev`, `librsvg2-dev`,
  `patchelf`, `libgtk-3-dev`, `libssl-dev`, `libxdo-dev`, `file`) → `npm ci` → `npm run
  desktop:prepare` (matrix platform/arch) → `tauri-apps/tauri-action@v0` with
  `args: --bundles <matrix bundles>`, `tagName`/`releaseName`/`releaseBody` only on tag pushes,
  `releaseDraft: false`, `uploadUpdaterJson: true`, `updaterJsonPreferNsis: true`, and env
  `GITHUB_TOKEN`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
  `tauri-action` runs the build, uploads release assets on tags and merges `latest.json`
  (preserving platforms from earlier matrix jobs). On `workflow_dispatch` (no tag) artifacts
  are uploaded with `actions/upload-artifact@v4` (installers + `.sig` + updater bundles).
- Tag `v*`: the matrix jobs publish to a single non-draft GitHub Release in the public repo;
  `releases/latest/download/latest.json` then points at the merged platform manifest.
- Note: macOS/Windows artifacts are unsigned (OS code signing); updater bundles are signed with
  the Tauri minisign key. README documents the Gatekeeper/SmartScreen steps.

### Verification plan

1. `npm run typecheck`, `npm run build` (web bundle unchanged).
2. `checks/desktop-verify.mjs` (new): stages resources, spawns the **bundled Node + bundled
   engine** with the resource env vars and control token, and asserts:
   - `/api/health` → `ok`, app id, version, pid; `/api/state` → snapshot with
     `ffmpegAvailable: true` (bundled FFmpeg detected).
   - `/` serves the UI shell; `/desk.js`, `/desk.css`, `/manifest.webmanifest`, `/sw.js` 200.
   - Theater toggle works from the bundled engine and bundled theater assets/PDF.js are served
     (shell route or direct fetch of `/theater/pdfjs/build/pdf.min.mjs` via the theater port).
   - `/api/shutdown` without token → 403; with token → 200 and engine exits cleanly, lock
     released.
   - Parent watchdog: spawn with `EPISODE_DESK_PARENT_PID` pointing at a dummy parent process,
     kill the parent, and assert the engine exits and releases the lock.
   - Existing `npm start` path still works: start source server on a test port, check
     `/api/health` + `/` + `/desk.js`.
3. `npm run desktop:build` locally on Windows (after installing VS C++ build tools workload);
   silent-install the NSIS installer to a temp dir; launch the installed exe with WebView2 remote
   debugging enabled and verify via Playwright `connectOverCDP`: the WebView URL is
   `http://127.0.0.1:<port>/`, the Firn UI heading renders, the bundled engine process is
   running, and closing the app exits the engine and releases the state lock. Fallback if CDP
   attach is unavailable: verify window process, engine `/api/health`, log file and clean exit.
4. Push `main`; trigger `desktop.yml` (`workflow_dispatch`); monitor via GitHub API using the
   stored git credential (never print the token); download the Windows/macOS/Linux artifacts and
   inspect names/sizes; verify the Windows installer from CI by installing and launching it.
   The workflow also smoke-launches the built app on every OS: Windows (`Start-Process`), macOS
   (`open`), Linux (`xvfb-run` for the deb/AppImage), parses the engine log for the ready URL,
   curls `/api/health`, terminates the app and asserts the engine exits and the lock is released.
5. Tag `v3.1.0` and push → tauri-action publishes the public GitHub Release; verify via API that
   the release is published, contains installers, updater bundles + `.sig` files for every
   platform, and a merged `latest.json` with Windows/macOS/Linux entries whose URLs and
   signatures are valid; verify `releases/latest/download/latest.json` is anonymously fetchable.
6. Auto-update end-to-end (Windows): install 3.1.0, confirm menu "Check for Updates…" reports up
   to date; release a 3.1.1 patch, then use the installed 3.1.0 Check for Updates (or startup
   check) to download/install/restart and confirm the app reports 3.1.1 and the engine restarts.
   Verify `latest.json` signature verification rejects a tampered copy (unit/log check).
7. Confirm the GitHub repo is public and the release/installer links work in a logged-out
   browser request (unauthenticated curl).
8. Re-run existing suites (`npm run test:e2e` or at least `v3-verify`, `theater-verify`,
   `picker-verify`) to confirm `npm start` and the engine changes did not regress.

### Licensing

Add to `licenses/` and bundle into `desktop/resources/licenses/`:
- Node.js (MIT) notice + version/source URL.
- FFmpeg (GPL-3.0-or-later, `ffmpeg-static` build b6.1.1) notice, source link and license text;
  README notes the bundled FFmpeg is GPL-licensed and redistributed accordingly.
- playwright-core (Apache-2.0), qrcode-generator (MIT), pdfjs-dist (Apache-2.0) notices.

### Risks / limitations

- Installer size (~100–150 MB compressed; Node ~87 MB + FFmpeg ~90 MB uncompressed).
- Unsigned OS builds trigger first-install OS warnings until signing secrets are added; the
  Tauri updater signature (minisign) is separate and still verifies updates.
- Losing the updater private key means existing installs reject future updates (must be backed
  up); the key is stored in GitHub Actions secrets and a local backup outside the repo.
- Making the repo public exposes the full git history and all v3.1.0 source; secret audit is a
  precondition. Installers are public downloads (GPL FFmpeg notice included).
- Linux AppImage requires `webkit2gtk-4.1` on the host (present on mainstream desktops); the
  `.deb` declares it as an apt dependency. Windows needs WebView2 (bundled with Windows 11).
- Auto-update is wired for NSIS (Windows), `.app` (macOS), AppImage (Linux); `.deb` users
  update through apt or manual download.
- If another Episode Desk server runs on a non-4317 port, the app cannot attach and the engine's
  store lock rejects startup; error screen shows the log path. Documented in README.
- macOS x64 runner availability can change; workflow uses `macos-15-intel` and can fall back to
  another x64 runner.
- Tauri navigation from the bundled splash to `http://127.0.0.1:<port>` and WebView2 remote
  debugging will be verified during implementation; fallback is creating the window directly at
  the engine URL after readiness.
