# Tauri Desktop App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Episode Desk as a Tauri 2 desktop app (Windows, macOS, Linux) with bundled Node 24 + FFmpeg, GitHub Releases auto-update, and a GitHub Actions release pipeline, without changing `npm start`.

**Architecture:** A Rust/Tauri shell supervises the existing Node engine (esbuild-bundled, run with a bundled Node binary on a stable local port), shows the unchanged UI from Tauri resources, and uses `tauri-plugin-updater` against public GitHub Releases. Node/FFmpeg runtimes are staged per platform by Node build scripts.

**Tech Stack:** Tauri 2 (`@tauri-apps/cli@2.13.1`, Rust crates `tauri 2`), esbuild, Node 24.24.0, FFmpeg (`ffmpeg-static` b6.1.1), GitHub Actions, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-26-tauri-desktop-app-design.md`

## Global Constraints

- App version `3.1.0` in `package.json`, `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml`, and `resources/package.json`; release tag `v3.1.0` (a later `3.1.1` tag tests auto-update).
- Repository is public: `https://github.com/billighost/Episode-Desk`. Never commit or print secrets or tokens (`.env.local`, `.vercel/`, `*.key`, password files stay ignored).
- Bundled Node: `24.24.0` from `https://nodejs.org/dist/v24.24.0/`, SHA256 verified against `SHASUMS256.txt`. Bundled FFmpeg: `eugeneware/ffmpeg-static` release `b6.1.1`, asset `ffmpeg-<platform>-<arch>.gz`.
- `npm start` must behave exactly as today: same CLI entry, port `4317`, routes, assets, state path, tests. Desktop-only behaviour is gated by env vars.
- Engine resource layout: `resources/engine/engine.mjs`, `resources/package.json` (minimal, version `3.1.0`), `resources/browsers.json` (copy of `playwright-core/browsers.json`), `resources/public/`, `resources/theater/`, `resources/pdfjs/`, `resources/node/node(.exe)`, `resources/bin/ffmpeg(.exe)`, `resources/licenses/`.
- Port policy: probe `127.0.0.1:4317/api/health` and attach if `app === "episode-desk"`; else first free port in `4317..=4336`; else an OS-assigned ephemeral port.
- Updater endpoint: `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json`. GitHub Actions secret names: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Public key lives in `tauri.conf.json` → `plugins.updater.pubkey`.
- OS code signing is out of scope (unsigned builds; README documents SmartScreen/Gatekeeper). No tray, no auto-install without a user prompt.
- CI bundles: Windows `nsis` + `msi`; Linux `deb` + `appimage`; macOS `dmg` + `app` for arm64 (`macos-14`) and x64 (`macos-15-intel`).

## Review Focus

1. **App killed/crashed without clean exit** — engine must exit via the parent watchdog/stdin EOF within a few seconds and release the store lock so the next launch works.
2. **Port 4317 already occupied** — attach to a running Episode Desk (leave it alive on exit), otherwise use the next free port in `4317..4336`, and only then an ephemeral port.
3. **Install path with spaces** (e.g. `Episode Desk` / `C:\Program Files\...`) — bundled node, engine, ffmpeg and resources must still resolve and spawn.
4. **Unauthorized shutdown** — `/api/shutdown` with missing/wrong token, foreign Origin, or when the token env is unset must never stop the engine (403/404), while `npm start` must not expose it.
5. **Update check failures** — offline network, 404 (no release yet), tampered/invalid signature, or user cancelling must show a clear message or do nothing, never crash, hang, or install.

---

### Task 0: Baseline commit and push

**Files:**
- Modify: commit the existing working tree (materials work, Vercel config, this spec/plan).

**Interfaces:**
- Produces: clean `main` pushed to `origin` (public repo).

- [ ] **Step 1: Re-run the secret scan** (`git grep -nEI` and `git log --all -p | Select-String` for `ghp_|github_pat_|AKIA|BEGIN .*PRIVATE KEY|VERCEL_OIDC`); expect no matches. Confirm `.gitignore` covers `.vercel`, `.env*`, `.env.local`.
- [ ] **Step 2: Stage and commit** `git add -A && git commit -m "feat(desk,theater): materials system, settings upgrades, static preview config"` (includes spec/plan).
- [ ] **Step 3: Push** `git push origin main`; confirm `git status` clean and `git ls-remote origin refs/heads/main` matches `HEAD`.

### Task 1: Engine runtime hooks (env paths, health, shutdown, watchdog)

**Files:**
- Modify: `src/server.mjs` (imports, `publicDir`, routes, stop refactor, main-block watchdog), `src/theater/server.mjs:44-46`, `src/queue.mjs:358-362` (`storePath`).
- Create: `checks/desktop-verify.mjs` (source-server tests first; extended in Task 3).

**Interfaces:**
- `GET /api/health` → `200 { ok: true, app: "episode-desk", version: <package.json version>, pid: number, port: number }` (inside existing origin check).
- `POST /api/shutdown` → `404` if `EPISODE_DESK_CONTROL_TOKEN` unset; `403` unless `Origin === http://<Host>` and header `x-desk-token` equals the token (timing-safe); `200 { ok: true }` then `stop()` + `process.exit(0)`.
- Env: `EPISODE_DESK_PUBLIC_DIR`, `EPISODE_DESK_THEATER_DIR`, `EPISODE_DESK_PDFJS_DIR`, `EPISODE_DESK_CONTROL_TOKEN`, `EPISODE_DESK_PARENT_PID`, `EPISODE_DESK_STATE_DIR` (store path override).
- Main block with `EPISODE_DESK_PARENT_PID`: poll `process.kill(pid, 0)` every 2000 ms; on dead parent or stdin `end`/`close` call idempotent `shutdown()` (same `stop()` + exit). Enabled only when the env var is set.

- [ ] **Step 1: Write failing checks in `checks/desktop-verify.mjs`**: spawn `node src/server.mjs` with `PORT=<free>`, `EPISODE_DESK_STATE_DIR=<temp>`, `EPISODE_DESK_CONTROL_TOKEN="test-token"`, stdio pipes; assert health JSON fields, `/` 200, `/api/shutdown` without token → 403, wrong Origin → 403, valid Origin+token → 200 and exit within 5 s with lock removed; watchdog case spawns a dummy parent (`node -e "setInterval(()=>{},1000)"`), passes its pid, kills parent, expects engine exit ≤ 6 s. Also assert `npm start` path (no token) returns 404 for `/api/shutdown`.
- [ ] **Step 2: Run it and confirm it fails** (`node checks/desktop-verify.mjs`; 404/ECONNREFUSED on `/api/health`).
- [ ] **Step 3: Implement hooks** in `src/server.mjs`, `src/theater/server.mjs`, `src/queue.mjs` as specified. Refactor the returned `stop` into a hoisted `async function stop()` used by the handler and return object.
- [ ] **Step 4: Re-run** `node checks/desktop-verify.mjs` (PASS) and `node checks/v3-verify.mjs` (existing suite still passes).
- [ ] **Step 5: Commit** `feat(engine): desktop resource overrides, health/shutdown endpoints, parent watchdog`.

### Task 2: Cross-platform folder picker

**Files:**
- Modify: `src/folder-picker.mjs`.
- Modify: `checks/desktop-verify.mjs` (pure helper assertions).

**Interfaces:**
- Export `buildUnixPickerCommand(platform, { description = "", initialPath = "" } = {})` → `{ command, args }` for `darwin` (`osascript` with `POSIX path of (choose folder with prompt "..." default location POSIX file "...")`, escaped `\`/`"`) or `linux` (`zenity --file-selection --directory --title=<desc> [--filename=<init>/]`); `null` otherwise.
- Non-win32 `pick()`: darwin runs osascript (`-128`/cancel → `null`, success path trimmed of trailing `/`); linux tries zenity, falls back to kdialog on `ENOENT` (`--getexistingdirectory <init> --title <desc>`), exit 1 → `null`, both missing → reject `UNIX_PICKER_UNAVAILABLE_MESSAGE`; other platforms reject `PICKER_UNAVAILABLE_MESSAGE`. Windows path unchanged.

- [ ] **Step 1: Add builder assertions** to `checks/desktop-verify.mjs` for darwin escaping and linux arg order; run to fail (export missing).
- [ ] **Step 2: Implement** helpers and non-Windows `pick()`; `warm()` remains no-op for non-win32.
- [ ] **Step 3: Verify** `node checks/desktop-verify.mjs` and `node checks/picker-verify.mjs` (Windows picker unchanged).
- [ ] **Step 4: Commit** `feat(engine): native folder picker on macOS and Linux`.

### Task 3: Engine bundle + runtime staging scripts

**Files:**
- Create: `scripts/desktop-build-engine.mjs`, `scripts/desktop-stage-runtime.mjs`, `scripts/desktop-prepare.mjs`, `scripts/desktop-run.mjs`, `desktop/package.json`, `licenses/Node.txt`, `licenses/FFmpeg.txt`, `licenses/Playwright.txt`, `licenses/Playwright-NOTICE.txt`, `licenses/PDFJS.txt`, `licenses/QRCode-Generator.txt`.
- Modify: `package.json` (version `3.1.0`, devDep `@tauri-apps/cli: "2.13.1"`, scripts `desktop:prepare`, `desktop:build`, `desktop:dev`, `desktop:verify`), `package-lock.json` (via `npm install`), `.gitignore` (`/desktop/resources/`, `/desktop/src-tauri/target/`, `/desktop/src-tauri/gen/`, `/.desktop-cache/`, `*.key`), `.vercelignore` (`/desktop/`, `/.github/`), `checks/desktop-verify.mjs`.

**Interfaces:**
- `buildEngine({ root, resourcesDir })` → writes `resources/engine/engine.mjs` (esbuild ESM, target `node22`, banner with `createRequire`, `__filename`, `__dirname` from `import.meta.url`), copies `public/`, `src/theater/`, PDF.js subset (`build/pdf.min.mjs`, `build/pdf.worker.min.mjs`, `cmaps/`, `standard_fonts/`, `LICENSE`), `licenses/`, `playwright-core/browsers.json` → `resources/browsers.json`, `resources/package.json` `{ name: "episode-desk-engine", version: <root package version>, private: true }`.
- `stageRuntime({ platform, arch, resourcesDir, cacheDir })` → downloads/verifies/extracts Node `24.24.0` → `resources/node/node(.exe)`, FFmpeg `b6.1.1` → `resources/bin/ffmpeg(.exe)`; chmod `0o755`; copies Node `LICENSE` → `resources/licenses/Node.txt`; runs `ffmpeg -version` when host matches target; verifies PE/ELF/Mach-O magic otherwise.
- `scripts/desktop-prepare.mjs [--platform] [--arch] [--triple]`: resolves target from args → `TAURI_ENV_TARGET_TRIPLE` → host (`x86_64-pc-windows-msvc` → win32/x64 etc.), runs `npm run build`, `buildEngine`, `stageRuntime`.
- `scripts/desktop-run.mjs <build|dev> [...args]`: spawns `node <root>/node_modules/@tauri-apps/cli/tauri.js <cmd> ...` with cwd `<root>/desktop`; on win32 sets `RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-msvc` when unset and that toolchain exists.
- `desktop/package.json`: `{ "name": "episode-desk-desktop", "private": true, "scripts": { "tauri": "node ../node_modules/@tauri-apps/cli/tauri.js" } }`.
- Root scripts: `"desktop:prepare": "node scripts/desktop-prepare.mjs"`, `"desktop:build": "node scripts/desktop-run.mjs build"`, `"desktop:dev": "node scripts/desktop-run.mjs dev"`, `"desktop:verify": "node checks/desktop-verify.mjs"`.
- License notices: `licenses/FFmpeg.txt` contains GPL-3.0-or-later notice, upstream source/build links (`ffmpeg-static` b6.1.1), and the full GPL-3.0 text; Node/Playwright/PDF.js/QRCode files copied from upstream LICENSE/NOTICE files.

- [ ] **Step 1: Add bundled-engine assertions** to `checks/desktop-verify.mjs` (files above exist; spawn `resources/node/node(.exe)` with `resources/engine/engine.mjs`, env `PORT`, `EPISODE_DESK_STATE_DIR=<temp>`, `EPISODE_DESK_PUBLIC_DIR/THEATER_DIR/PDFJS_DIR`, `FFMPEG_PATH`, `EPISODE_DESK_CONTROL_TOKEN`; assert health version `3.1.0`, `GET /api/state` polled until `ffmpegAvailable === true` (≤5 s), `/` + `/desk.js` 200, `POST /api/theater/toggle {enable:true}` with Origin → theater active and `GET http://127.0.0.1:<theater.port>/theater/pdfjs/build/pdf.min.mjs` 200, shutdown exits cleanly).
- [ ] **Step 2: Run to fail** (`node checks/desktop-verify.mjs` — resources missing).
- [ ] **Step 3: Implement the four scripts + package files + license files**; run `npm install` to update the lockfile; run `node scripts/desktop-prepare.mjs`.
- [ ] **Step 4: Verify** `node checks/desktop-verify.mjs` PASS; `npm run typecheck` and `npm run build` PASS.
- [ ] **Step 5: Commit** `feat(desktop): engine bundling, Node/FFmpeg runtime staging, desktop scripts`.

### Task 4: Tauri 2 Rust shell with engine supervisor

**Files:**
- Create: `desktop/ui/index.html` (Firn-styled splash + `window.__deskError(message, logPath)`), `desktop/src-tauri/Cargo.toml`, `desktop/src-tauri/build.rs`, `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/capabilities/default.json`, `desktop/src-tauri/index? no`, `desktop/src-tauri/icons/*` (generated), `desktop/src-tauri/src/main.rs`, `desktop/src-tauri/src/engine.rs`, `checks/desktop-app-verify.mjs`.
- Modify: `package.json` only if scripts need adjustment (already added in Task 3).

**Interfaces:**
- `tauri.conf.json`: productName `Episode Desk`, version `3.1.0`, identifier `com.billighost.episodedesk`, `mainBinaryName` `episode-desk` (if accepted by schema), `frontendDist: "../ui"`, `beforeDevCommand`/`beforeBuildCommand`: `npm --prefix .. run desktop:prepare` (adjust to `node ../scripts/desktop-prepare.mjs` if Tauri runs hooks from repo root), window label `main`, 1280×820, min 960×640, centered; `bundle.resources: { "../resources/": "resources/" }`; icons list.
- `Cargo.toml`: `episode-desk` 3.1.0, `tauri = "2"`, `tauri-build = "2"`, `tauri-plugin-single-instance = "2"`, `serde`, `serde_json`, `getrandom = "0.2"`.
- `engine.rs`: `HealthInfo { ok, app, version, pid, port }` (Deserialize); `parse_health(&str) -> Option<HealthInfo>`; `probe_health(u16) -> Option<HealthInfo>` (300 ms timeout, raw HTTP/1.1 over `TcpStream`); `find_free_port() -> Option<u16>` (4317..=4336 then ephemeral); `Engine { child, port, attached, token }`; `EngineState(Mutex<Option<Engine>>)`; `run_supervisor(AppHandle, WebviewWindow)`; `shutdown(&AppHandle)`.
- `run_supervisor`: 300 ms splash grace → probe 4317 → attach or pick port + spawn `resources/node/node(.exe) resources/engine/engine.mjs` with cwd `resources`, env `PORT`, `EPISODE_DESK_PUBLIC_DIR/THEATER_DIR/PDFJS_DIR`, `FFMPEG_PATH`, `EPISODE_DESK_CONTROL_TOKEN` (16 random bytes hex), `EPISODE_DESK_PARENT_PID`, stdin piped, stdout/stderr appended to `app_log_dir()/engine.log`, `CREATE_NO_WINDOW` on Windows → poll health every 200 ms (30 s) → on success `window.eval("window.location.replace('http://127.0.0.1:<port>/')")`, store `Engine` in state → on failure `window.eval("window.__deskError(<json msg>, <json log path>)")`.
- `shutdown`: take `Engine`; if attached return; POST `/api/shutdown` with `Origin`, `Host`, `x-desk-token`, body `{}`; wait ≤ 3 s for `try_wait`; then `kill()` + `wait()`.
- `main.rs`: register single-instance (focus/unminimize existing `main` window), manage `EngineState`, create window from config, spawn supervisor thread in `setup`, handle `RunEvent::ExitRequested | RunEvent::Exit` → `engine::shutdown`.
- Dev resource fallback: when `tauri::is_dev()`, resources dir = `<CARGO_MANIFEST_DIR>/../resources`; otherwise `app.path().resource_dir()/resources`.

- [ ] **Step 1: Install MSVC C++ workload locally** (if linker missing): `& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vs_installer.exe" modify --installPath "${env:ProgramFiles(x86)}\Microsoft Visual Studio\2022\BuildTools" --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --quiet --norestart`; verify with a trivial `rustup run stable-x86_64-pc-windows-msvc rustc main.rs` link test. Fallback if install is blocked: verify compile via CI and report local build limitation.
- [ ] **Step 2: Write Rust unit tests** in `engine.rs` (`parse_health` valid/invalid JSON, `probe_health(1)` → `None`, `find_free_port` → `Some(_)`); run `cargo test` in `desktop/src-tauri` with `RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-msvc` (fail: code missing).
- [ ] **Step 3: Create splash HTML, Cargo files, tauri config, capabilities; generate icons** with `node node_modules/@tauri-apps/cli/tauri.js icon public/icons/icon-512.png` (cwd `desktop`, verify `desktop/src-tauri/icons/icon.ico`, `icon.icns`, PNGs exist).
- [ ] **Step 4: Implement `engine.rs` and `main.rs`**; run `cargo test` (PASS) and `node scripts/desktop-run.mjs build --no-bundle` (PASS).
- [ ] **Step 5: Create `checks/desktop-app-verify.mjs`** (Windows): args `--exe <path>`; launch exe with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<free>`; wait `http://127.0.0.1:4317/api/health`; connect `playwright-core` `chromium.connectOverCDP`; assert page URL `http://127.0.0.1:4317/` and `document.title === "Episode Desk"` and visible text `Latest Releases`; then force-kill only the app process (`Stop-Process -Name episode-desk -Force` / `taskkill /PID <pid> /F`) and assert health fails within 8 s and `queue-v2.json.lock` is gone (also covers Review Focus 1). Run it against the built exe and record PASS.
- [ ] **Step 6: Commit** `feat(desktop): Tauri 2 shell with engine supervisor, splash and lifecycle`.

### Task 5: Auto-update from GitHub Releases

**Files:**
- Create: `desktop/src-tauri/src/updater.rs`, local updater keypair (`~/.tauri/episode-desk.key`, `.pub`, password file — outside repo).
- Modify: `desktop/src-tauri/Cargo.toml` (`tauri-plugin-updater = "2"`, `tauri-plugin-dialog = "2"`), `desktop/src-tauri/tauri.conf.json` (`bundle.createUpdaterArtifacts: true`, `plugins.updater.{pubkey,endpoints,windows.installMode}`), `desktop/src-tauri/src/main.rs` (plugins, menu, events).

**Interfaces:**
- Config: `"createUpdaterArtifacts": true`; `plugins.updater.pubkey` = contents of generated `.pub`; `endpoints: ["https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json"]`; `windows.installMode: "passive"`.
- `updater.rs`: `pub fn check_and_prompt(app: AppHandle, interactive: bool)` using `tauri_plugin_updater::UpdaterExt` + `tauri_plugin_dialog::DialogExt`. `None` → only if interactive show "You're up to date (v<version>)". `Some(update)` → native Ok/Cancel dialog titled "Update available" with version + release body; on OK `update.download_and_install(...).await` then `app.restart()`; errors → dialog + append to `app_log_dir()/desktop.log`.
- Menu items (attached to main window; macOS also app menu): `check_updates` "Check for Updates…", `about` "About Episode Desk", `quit` "Quit". Pure `pub enum MenuAction { CheckUpdates, About, Quit, Ignore }` + `pub fn menu_action(id: &str) -> MenuAction` (unit-tested) so main.rs just dispatches. Startup thread sleeps 3 s after engine ready then `check_and_prompt(app, false)`.
- GitHub Actions secrets created via API (never printed): `TAURI_SIGNING_PRIVATE_KEY` (private key content), `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (password). Public key committed in config. If dialog API requires capability, add `dialog:default` to `capabilities/default.json`.

- [ ] **Step 1: Generate keypair** `node node_modules/@tauri-apps/cli/tauri.js signer generate --ci -w <HOME>/.tauri/episode-desk.key -p <random password>`; save password to `<HOME>/.tauri/episode-desk.password` (user only, gitignored via `*.key`); verify `.pub` exists.
- [ ] **Step 2: Upload secrets** with a one-off Node script (temp `tweetnacl` install; seal with GitHub public key from `GET /repos/billighost/Episode-Desk/actions/secrets/public-key`; token from `git credential fill` in memory) → `PUT .../actions/secrets/TAURI_SIGNING_PRIVATE_KEY` and `.../TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; list secrets names to confirm, never print values.
- [ ] **Step 3: Implement updater module, menu, config**; add unit tests for `menu_action("check_updates" | "about" | "quit" | "other")`; `cargo test` and `node scripts/desktop-run.mjs build --no-bundle` with `TAURI_SIGNING_PRIVATE_KEY=<key path>` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=<password>` (PASS).
- [ ] **Step 4: Build with bundling** (`node scripts/desktop-run.mjs build --bundles nsis` with signing env); assert `desktop/src-tauri/target/release/bundle/nsis/*-setup.exe` and its `.sig` exist (and `.exe.sig` valid non-empty). Launch app and check `desktop.log` has no startup errors (menu action dispatch is covered by the unit test).
- [ ] **Step 5: Commit** `feat(desktop): signed auto-update via GitHub Releases and app menu`.

### Task 6: GitHub Actions workflow, smoke script, README

**Files:**
- Create: `.github/workflows/desktop.yml`, `checks/desktop-smoke.mjs`.
- Modify: `README.md` (Desktop app section: downloads/releases link, install notes for SmartScreen/Gatekeeper, auto-update behaviour, requirements, dev/build/release instructions, updater key backup note, FFmpeg GPL notice), `.gitignore`/`.vercelignore` if missed.

**Interfaces:**
- `.github/workflows/desktop.yml`:
  - Triggers: `workflow_dispatch`, `push` tags `v*` and branches `main` (paths: `desktop/**`, `scripts/desktop-*.mjs`, `checks/desktop*.mjs`, `src/**`, `web/**`, `public/**`, `package.json`, `package-lock.json`, `.github/workflows/desktop.yml`), `pull_request` (same paths).
  - `permissions: contents: write`.
  - `verify` (ubuntu-latest): checkout, setup-node 24 cache npm, `npm ci`, `npm run typecheck`, `npm run build`, `node scripts/desktop-prepare.mjs --platform linux --arch x64`, `node checks/desktop-verify.mjs`.
  - `build` matrix (needs verify): Windows `windows-latest` / `x86_64-pc-windows-msvc` / win32 x64 / `nsis,msi`; Linux `ubuntu-22.04` / `x86_64-unknown-linux-gnu` / linux x64 / `deb,appimage`; macOS arm64 `macos-14` / `aarch64-apple-darwin` / darwin arm64 / `dmg,app`; macOS x64 `macos-15-intel` / `x86_64-apple-darwin` / darwin x64 / `dmg,app`.
  - Steps: checkout → setup-node 24 → `dtolnay/rust-toolchain@stable` with `targets: <matrix.target>` → `Swatinem/rust-cache@v2` (`workspaces: desktop/src-tauri -> target`) → Linux apt deps (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `libgtk-3-dev`, `libssl-dev`, `libxdo-dev`, `file`, `xvfb`) → `npm ci` → `node scripts/desktop-prepare.mjs --platform <matrix.platform> --arch <matrix.arch>` → `node checks/desktop-verify.mjs` → `tauri-apps/tauri-action@v0` with `projectPath: desktop`, `tauriScript: npm run tauri`, `args: --target <target> --bundles <bundles>`, tag inputs only for tags (`tagName`, `releaseName`, `releaseBody`, `releaseDraft: false`, `prerelease: false`, `uploadUpdaterJson: true`, `updaterJsonPreferNsis: true`), env `GITHUB_TOKEN`, `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`; for non-tag runs, `actions/upload-artifact@v4` with `desktop/src-tauri/target/**/release/bundle/**/*` (installers, updater bundles, `.sig`).
  - Smoke step per OS (run `checks/desktop-smoke.mjs`): Windows installs NSIS silently (`/S /D=<temp>\episode-desk`), macOS runs `bundle/macos/Episode Desk.app/Contents/MacOS/episode-desk`, Linux runs AppImage with `APPIMAGE_EXTRACT_AND_RUN=1` under `xvfb-run -a`.
- `checks/desktop-smoke.mjs --platform <win32|linux|darwin> --app <path> [--appimage]`: launch detached with stdin piped; poll `http://127.0.0.1:4317/api/health` up to 45 s (expect `app === "episode-desk"`); SIGKILL only the app process (no tree kill); assert health stops within 10 s and state lock file is gone; exit 0 on pass.

- [ ] **Step 1: Write workflow + smoke script**; validate YAML visually and run `node checks/desktop-smoke.mjs` locally against the Task 4 Windows build (PASS; skip if local build unavailable and verify in CI).
- [ ] **Step 2: Update README** with Desktop install/auto-update/dev/release sections and unsigned-build/FFmpeg notes; verify `npm run build` and `.vercelignore` still produce a working static build.
- [ ] **Step 3: Commit** `ci(desktop): build Windows/macOS/Linux installers with signed updater artifacts`.

### Task 7: Push, CI verification, local install test, v3.1.0 release

**Files:** no product files unless CI reveals fixes.

**Interfaces:**
- Produces: green `Desktop` workflow on `main`; public GitHub Release `v3.1.0` with installers + `.sig` + `latest.json`.

- [ ] **Step 1: Push** `git push origin main`; use the stored credential in memory to call `GET /repos/billighost/Episode-Desk/actions/runs?branch=main`, poll the latest `Desktop` run to completion; on failure fetch job logs via API, fix, push again.
- [ ] **Step 2: Download artifacts** (Windows NSIS installer + Linux AppImage/deb + macOS dmg) and inspect sizes/names.
- [ ] **Step 3: Local Windows install test** (Review Focus 2 & 3): silent-install the CI-built installer to a path containing a space (e.g. `C:\ed smoke\Episode Desk` or default `%LOCALAPPDATA%\Episode Desk`); run `checks/desktop-app-verify.mjs --exe <installed exe>` (WebView2 CDP: URL/title/UI, `/api/state` `ffmpegAvailable: true` via port 4317, then kill app → engine exits + lock released). Attach test: start the source server with `EPISODE_DESK_STATE_DIR=<temp> node src/server.mjs` on port 4317, launch the app, assert `GET /api/health` `pid` equals the source server pid, and assert the source server is still healthy after closing the app. Uninstall/cleanup temp install.
- [ ] **Step 4: Tag release** `git tag v3.1.0 && git push origin v3.1.0`; poll the tag workflow; verify via unauthenticated requests: release published, assets include Windows `*-setup.exe`/`.msi`, macOS `.dmg`, Linux `.AppImage`/`.deb`, updater bundles + `.sig`, and `https://github.com/billighost/Episode-Desk/releases/latest/download/latest.json` returns `version: "3.1.0"` with entries for `windows-x86_64`, `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64` (each `signature` + `url`); confirm one asset downloads anonymously.
- [ ] **Step 5: Commit any fixes** (if needed).

### Task 8: Live auto-update test (3.1.1), regression, cleanup

**Files:**
- Modify: `package.json`, `desktop/src-tauri/tauri.conf.json`, `desktop/src-tauri/Cargo.toml` (+ lockfile) → version `3.1.1`; commit.

**Interfaces:**
- Produces: published `v3.1.1` release; installed 3.1.0 updates to 3.1.1 via in-app updater.

- [ ] **Step 1: Bump to 3.1.1** in the three files; `npm install --package-lock-only` / cargo build refresh; commit `chore(release): 3.1.1`; tag `v3.1.1`, push; wait for tag workflow + release with `latest.json` version `3.1.1`.
- [ ] **Step 2: Live update on Windows**: launch installed 3.1.0; wait for the startup update dialog (~3 s after UI) titled "Update available" mentioning 3.1.1; confirm with keyboard/UI automation; wait for download + restart; assert `http://127.0.0.1:4317/api/health` returns `version: "3.1.1"` and the app relaunched cleanly (or if UI automation is blocked, record the dialog appearing and complete the update via the menu path manually, noting it).
- [ ] **Step 3: Signature/tamper sanity**: with the updater checker (or `tauri signer` verification against `latest.json` signatures), confirm a modified signature/URL is rejected; confirm offline/no-release check shows a clear error dialog rather than crashing.
- [ ] **Step 4: Regression**: `npm run typecheck`, `npm run build`, `node checks/desktop-verify.mjs`, and existing suites (`npm run test:e2e` or at least `v3-verify`, `theater-verify`, `picker-verify`, `materials-verify`, `theater-materials-verify`); manually confirm `npm start` + UI load still work.
- [ ] **Step 5: Cleanup**: remove temp installs/artifacts/screenshots, ensure `git status` clean, summarize release URLs and any remaining unsigned-build notes.
