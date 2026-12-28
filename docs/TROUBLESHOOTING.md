# Troubleshooting

Start here, then check the detailed guides: [DESKTOP.md](DESKTOP.md), [CONFIGURATION.md](CONFIGURATION.md), and [SUPPORT.md](../SUPPORT.md) for where to ask.

## Where to look first

| Thing | Location |
|---|---|
| Desktop shell + updater log | `desktop.log` in the app log dir (see [CONFIGURATION.md](CONFIGURATION.md#logs)) |
| Bundled engine output | `engine.log` in the app log dir (the splash error screen also shows its path) |
| Web app (`npm start`) logs | The terminal running `npm start` |
| Queue/library/preferences | `queue-v2.json` in the shared state dir ([CONFIGURATION.md](CONFIGURATION.md#state-and-data-files)) |
| Window position/size memory | `window-state.json` in the app config dir ([CONFIGURATION.md](CONFIGURATION.md#state-and-data-files)) |

**Resetting things:** stop Episode Desk first. Rename/delete `window-state.json` to reset the window position; rename `queue-v2.json` to start with an empty queue/preferences (downloaded files stay on disk). Delete `desktop/src-tauri/target` and `desktop/resources` to force a clean rebuild.

## Web app (`npm start`)

| Symptom | Cause / fix |
|---|---|
| `Port 4317 is already in use` | Another Episode Desk (or desktop app engine) is running. Close it, or run `PORT=4318 npm start` (PowerShell: `$env:PORT=4318; npm start`). The desktop app attaches to a running server on `4317–4336`. |
| `Episode Desk is already running` (store lock) | A live process holds `queue-v2.json.lock`. Use that instance, or if you are sure it is stale, remove the lock file (the engine normally cleans it up on exit). |
| Browser shows "Open the app using its local address" (403) | Open `http://127.0.0.1:<port>` rather than a LAN IP or another hostname. |
| Brave didn't show the **Allow** prompt | Open `brave://inspect/#remote-debugging` (or the equivalent page for Chrome/Edge/Vivaldi) in the **same profile**, enable remote debugging, then retry. |
| Job stuck at **Verify in Brave** | A site showed a CAPTCHA/human check. Complete it in the browser window; the job resumes automatically. |
| No results / catalog request fails | The provider site may be down or blocking; AnimePahe mirrors fail over automatically. Retry in a moment. |
| `ffmpeg` not found / `.mkv` embed fails | Install FFmpeg and put it on `PATH`, or set `FFMPEG_PATH` to the executable. |
| Theaters' transcodes fail | Same FFmpeg requirement as above; check the terminal for FFmpeg errors. |

## Firn Theater

| Symptom | Fix |
|---|---|
| Can't reach the theater from phone/TV | Make sure both devices are on the same Wi-Fi, the theater is switched **On**, and your OS firewall allows Node.js on private networks. Use the QR/URL shown in the theater popover. |
| PIN rejected / locked out | After repeated wrong PINs the server temporarily locks login. Wait, or rotate the PIN in Settings after unlocking. |
| Folder not visible | Settings → Wi-Fi theater → add the folder (or allow everything on this PC). Check the folder permission/containment rules. |
| Video won't play | Try another file to see if it is a codec issue; the theater transcode path needs FFmpeg and enough CPU. Hardware encoders are detected automatically with software fallback. |

## Desktop app

| Symptom | Fix |
|---|---|
| **Windows SmartScreen**: "Windows protected your PC" | Builds are unsigned. **More info → Run anyway**. |
| **macOS**: app blocked / "cannot be verified" | Right-click the app → **Open**, or allow it under **System Settings → Privacy & Security → Open Anyway**. Move the app to Applications before updating. |
| Splash shows **Episode Desk could not start** | Read the message and the `engine.log` path shown on the splash, or logs under the app log dir. Common causes: missing resources (run `npm run desktop:prepare`), a broken install, or the engine exited before becoming ready (the error includes the tail of `engine.log`). |
| Desktop app starts a second engine / store lock error | The app attaches to an existing Episode Desk server on `4317–4336`; if a non-Episode-Desk program (or a server on another port) conflicts, close it or stop the other server. |
| Window opened off-screen or too small after changing monitors | The shell clamps/centres saved geometry against connected monitors on startup. If you still want a reset, delete `window-state.json` (quit the app first). |
| Window can't be made as small as before | We removed the configured minimum size, but the OS still enforces a tiny floor for the title bar/webview. Check you are on the latest build. |
| The File menu looks different from the old native bar | On Windows/Linux the native menu bar was replaced by a themed in-app **File** menu so it follows Firn/Nocturne. On macOS the system menu bar (Episode Desk / Edit / Window) is used, which is styled by macOS. |
| **Check for Updates…** says it timed out | The request is limited to 15 seconds. Check your internet connection/proxy and retry. Failures are logged to `desktop.log`. |
| Update download fails | Downloads are limited to 300 seconds and verified with the minisign key; retry on a better connection. Installed `.deb` users should download the new `.deb` instead of relying on auto-update. |
| Update dialog appears right after launch | Expected: the silent startup check waits 12 s after launch; if an update exists it prompts with release notes and an **Install update / Later** choice. |
| App quits but the engine keeps running | The shell asks the engine to shut down and tree-kills it after 3 s. If you launched with `npm start` separately, the app is in attach mode and intentionally leaves that server running. Otherwise force-kill any leftover `node`/`episode-desk` process and check `desktop.log`. |
| Updates rejected / signature error | Releases are signed with the project key; a tampered or unsigned download is rejected by design. Re-download the installer from the official GitHub Release. |
| Linux `.AppImage` won't start | Make it executable (`chmod +x Episode.Desk_*.AppImage`), ensure WebKitGTK 4.1 is installed, and try `APPIMAGE_EXTRACT_AND_RUN=1 ./Episode.Desk_*.AppImage`. Headless systems need a display (CI uses `xvfb-run`). |
| Linux `.deb` dependency errors | Install the declared dependencies (`libwebkit2gtk-4.1-0`, etc.) with your package manager; or use the AppImage. |
| WebView2 missing on Windows 10 | The NSIS/MSI installers bootstrap WebView2 when missing (needs internet). You can also install the Microsoft Edge WebView2 Runtime manually. |

## Desktop development / CI

| Symptom | Fix |
|---|---|
| `desktop:verify` says missing bundled resource | Run `npm run desktop:prepare` (or `npm run desktop:build`). Resources are generated and git-ignored. |
| `cargo` linker errors on Windows without MSVC tools | Install Visual Studio Build Tools with the C++ workload, or set `RUSTUP_TOOLCHAIN` to an installed toolchain. CI uses the MSVC toolchain. |
| Build fails on Linux: missing `webkit2gtk-4.1` / `gtk` | Install the apt packages listed in [DEVELOPMENT.md](DEVELOPMENT.md#prerequisites). |
| Signing key not found / updater artifact error on local release build | Set `TAURI_SIGNING_PRIVATE_KEY` (path or contents) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, or disable updater artifacts with `--config '{"bundle":{"createUpdaterArtifacts":false}}'`. |
| `desktop-verify` updater fixture test fails on Windows | The signed fixture must keep LF bytes. `.gitattributes` marks `checks/fixtures/desktop-update/** -text`; check the file was not converted to CRLF. |
| macOS arm64 build job cancelled with no runner | GitHub runner capacity; re-run failed jobs (`gh run rerun <run-id> --failed`). |
| Smoke test port conflict | The smoke runner needs `4317` and `4318` free (it checks and skips scenarios 2–4 if busy). Stop any local Episode Desk server first. |
| App check can't connect to WebView2 CDP | `desktop-app-verify.mjs` sets `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=…`; make sure no other env var strips it and the app has time to start. |

Still stuck? Open an issue using the bug template and attach the relevant logs (redact personal paths/usernames first). See [SUPPORT.md](../SUPPORT.md).
