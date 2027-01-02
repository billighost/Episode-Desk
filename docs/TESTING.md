# Testing & verification

Episode Desk has several layers of checks:

| Command | Scope | Needs |
|---|---|---|
| `npm run typecheck` | TypeScript types for the React desk | Node |
| `npm run build` | Rebuilds `public/desk.js`, `desk.css`, `index.html` | Node |
| `npm run test:e2e` | 15 browser/API end-to-end suites | Chromium browser (Playwright core) + FFmpeg for media fixtures |
| `npm run desktop:verify` | 11 desktop engine/picker/updater/config checks | Node + staged `desktop/resources/` |
| `cd desktop/src-tauri && cargo test` | 23 Rust unit tests (engine, updater, window state, theme, menu action mapping) | Rust toolchain |
| `node checks/desktop-app-verify.mjs --exe <path>` | Launches the real app via WebView2 CDP: health, bundled FFmpeg, desk UI, themed File menu + IPC, force-kill watchdog | Windows-first; built app exe |
| `node checks/desktop-smoke.mjs --platform <p> --app <path>` | 4 launch scenarios on a real build (normal, port fallback, attach, attach to fallback port) | Built app; Linux needs `xvfb-run -a` |
| `node checks/desktop-update-verify.mjs --manifest <json> --platform <key> --file <artifact>` | Verifies a release signature offline and rejects tampered signature/content | Node |

## Prerequisites for browser checks

- A Chromium browser is auto-detected (Brave, Edge, Chrome in their default install locations). Set `BRAVE_PATH` if yours lives elsewhere.
- Some checks exercise FFmpeg; make sure `ffmpeg` is on `PATH` or set `FFMPEG_PATH`.
- The suites create temporary folders/servers and clean up after themselves; they never touch your real queue (state is redirected to temp directories).

## End-to-end suites (`npm run test:e2e`)

`npm run test:e2e` runs, in order:

1. `checks/tabs-verify.mjs` — tab navigation / focus behaviour
2. `checks/v3-verify.mjs` — Firn Archive UI and scroll morph
3. `checks/movies-verify.mjs` — Movies & Series flows
4. `checks/upgrades-verify.mjs`, `checks/upgrades2-verify.mjs` — upgrade feature regressions
5. `checks/ui-verify.mjs` — UI behaviours and accessibility details
6. `checks/manager-verify.mjs` — parallel engine, prefetch, unaired handling, search clear
7. `checks/theater-verify.mjs` — Firn Theater auth, browsing, streaming
8. `checks/theater-pro-verify.mjs` — PWA, ZIP, probing, search/smart views, player, PDF, service worker
9. `checks/theater-media-verify.mjs` — subtitles, images, audio, 10-bit media, music mode
10. `checks/theater-materials-verify.mjs`, `checks/materials-verify.mjs` — materials/theme system checks
11. `checks/navbar-theater-verify.mjs` — navbar/theater responsive interactions
12. `checks/picker-verify.mjs` — Windows folder picker helper protocol (16 checks)
13. `checks/zip-verify.mjs` — ZIP download behaviour

Additional manual/helper scripts not in the default chain:

- `checks/flow.mjs`, `checks/regular.mjs` — focused flow/regression scripts used during development.
- `checks/save-dialog.mjs` — optional Windows native Save-As dialog check.

## Desktop checks

### `npm run desktop:verify` (11 checks)

Runs `node checks/desktop-verify.mjs`:

1. Source server: `/api/health` identity/version/pid/port and `/` UI
2. Source server: `/api/shutdown` requires local `Origin` and the matching token
3. Source server: `/api/shutdown` is 404 when no control token is configured (`npm start`)
4. Source server: parent watchdog exits and releases the lock when the parent dies
5. Folder picker: macOS/Linux command builder (`osascript`, `zenity`)
6. Folder picker: Unix success, cancel, `kdialog` fallback, missing tools
7. Folder picker: `dispose()` kills an open macOS/Linux dialog child
8. Shutdown helpers: queue + hard-budget timers fit the desktop shell's 3 s exit window
9. Desktop config: strict splash CSP, no minimum window size, loopback IPC capability + app-command permissions
10. Bundled engine: resources exist, serve UI + FFmpeg detection + theater PDF.js, clean shutdown
11. Updater signature: offline signed fixture verifies and tampered signature/content are rejected

Requires `desktop/resources/` to be staged (`npm run desktop:prepare`).

### `cargo test` (Rust)

Run in `desktop/src-tauri`. Covers:

- health JSON parsing, chunked/plain HTTP response parsing, closed-port probe
- separate bounded connect/read timeouts
- attach-port scan finds an Episode Desk server and ignores dead ports/foreign servers
- random control token format
- splash `__deskError` script escaping/guard
- updater command mapping, update check timeout bounds/classification, async startup delay
- desktop theme name mapping
- window geometry: on-screen exact restore, negative secondary-monitor coordinates, vanished monitor centering, oversized/overhanging clamping, maximized flag, invalid dimensions, disk round-trip

### `checks/desktop-app-verify.mjs`

Launches a built app with WebView2 remote debugging enabled, waits for the engine on `127.0.0.1:4317`, attaches via Playwright CDP and asserts:

- the WebView navigated to the engine origin and rendered the desk UI ("Latest Releases");
- bundled FFmpeg is detected by the engine;
- the themed **File** menu is visible and lists Check for Updates…, About Episode Desk, Quit Episode Desk;
- the desktop IPC bridge is present and `desktop_set_theme` is allowed;
- force-killing only the app process stops the engine via the watchdog and releases the store lock.

```sh
node checks/desktop-app-verify.mjs --exe desktop/src-tauri/target/debug/episode-desk.exe
# optional: --port 4317 --state-dir <dir> --debug
```

### `checks/desktop-smoke.mjs`

Designed for CI (run on the packaged build on every OS):

1. **normal** — launch, wait for health, assert the store lock exists, kill the real app process, assert the engine stops and the lock is released.
2. **fallback** — occupy 4317 with a foreign HTTP listener, assert the app starts its engine on 4318 and shut it down cleanly.
3. **attach** — run a source server on 4317, assert the app attaches (same health PID) and leaves it running after the app is killed.
4. **attach fallback** — run a source server on 4318 with 4317 free, assert the app finds it through the attach-port scan and leaves it running.

```sh
# Windows (installed NSIS build)
node checks/desktop-smoke.mjs --platform win32 --app "C:\path\to\episode-desk.exe"

# macOS (inside .app)
node checks/desktop-smoke.mjs --platform darwin --app "desktop/src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Episode Desk.app/Contents/MacOS/episode-desk"

# Linux (AppImage under a virtual display)
xvfb-run -a node checks/desktop-smoke.mjs --platform linux --app "/path/Episode.Desk_3.2.1_amd64.AppImage" --appimage
```

Options: `--port 4317`, `--launch-timeout 45000`, `--only 1|2|3|4`. Each scenario uses its own temporary state directory (and window-state path) so it never touches real user data. On Linux the app is spawned detached so the attach scenarios can kill the AppImage wrapper's process group without touching the source server or the smoke runner.

### `checks/desktop-update-verify.mjs`

Pure Node verifier for the Tauri minisign format (Ed25519 or Blake2b-512 prehash "ED" keys):

```sh
node checks/desktop-update-verify.mjs \
  --manifest checks/fixtures/desktop-update/latest.json \
  --platform windows-x86_64 \
  --file checks/fixtures/desktop-update/update.bin \
  --sig checks/fixtures/desktop-update/update.bin.sig \
  --public-key "$(cat checks/fixtures/desktop-update/update.bin.pubkey)"
```

It verifies the signature and then asserts tampered signature and tampered content are rejected. For a real release, download `latest.json` and the artifact from the release, pass `--platform windows-x86_64` (or `darwin-aarch64`, `linux-x86_64`, …) and omit `--public-key` to use the key from `tauri.conf.json`. The fixture is signed with a throwaway key and checked into `checks/fixtures/desktop-update/` with `.gitattributes` `-text` so its bytes stay exact across checkouts (including Windows CRLF settings).

## CI

`.github/workflows/desktop.yml` runs on pushes to `main`, pull requests, `v*` tags and manual dispatch when desktop-relevant paths change:

1. **Verify engine + desktop resources** (Ubuntu): `npm ci`, `npm run typecheck`, `npm run build`, `node scripts/desktop-prepare.mjs --platform linux --arch x64`, `node checks/desktop-verify.mjs`.
2. **Build matrix:**
   - `windows-x64` — `windows-latest`, target `x86_64-pc-windows-msvc`, bundles `nsis,msi`
   - `linux-x64` — `ubuntu-22.04`, target `x86_64-unknown-linux-gnu`, bundles `deb,appimage`
   - `macos-arm64` — `macos-15`, target `aarch64-apple-darwin`, bundles `dmg,app`
   - `macos-x64` — `macos-15-intel`, target `x86_64-apple-darwin`, bundles `dmg,app`
   Each runs `desktop-prepare` for its target, `desktop-verify`, then `tauri-apps/tauri-action@v0` (with updater signing secrets) and a platform smoke test (Windows installs the NSIS build silently first; Linux runs the AppImage under `xvfb-run`; macOS runs the `.app` binary).
3. **Release assets** (tags only): after all builds pass, fetches `releases/latest/download/latest.json` anonymously and asserts the `windows-x86_64`, `darwin-aarch64`, `darwin-x86_64` and `linux-x86_64` entries exist with signatures and URLs.

Non-tag runs upload installers as workflow artifacts instead of creating a release.

> **GitHub macOS arm64 capacity:** the `macos-15` arm64 runner is sometimes unavailable, leaving the job queued and eventually cancelled with no runner. This is an infrastructure issue — re-run failed jobs for the workflow run (`gh run rerun <run-id> --failed` or the **Re-run failed jobs** button) until it picks up a runner.

## Adding a check

- Add a `test("name", async () => { ... })` block to `checks/desktop-verify.mjs` for Node-level desktop logic, or a new `checks/<feature>-verify.mjs` following the existing pattern.
- Add Rust unit tests in the relevant `#[cfg(test)] mod tests` in `desktop/src-tauri/src/`.
- Keep tests isolated: use temp state directories (`EPISODE_DESK_STATE_DIR`), random free ports, and `EPISODE_DESK_WINDOW_STATE` for window geometry.
- If a check needs a new CI path trigger, add it to `.github/workflows/desktop.yml`.
