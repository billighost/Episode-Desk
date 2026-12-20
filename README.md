# Episode Desk

Episode Desk is a local React download studio for **Anime** (AnimePahe) and **Movies & Series** (VideoDownloader). Switch between the **Anime** and **Movies & Series** tabs at the top of the studio to search, inspect seasons or standalone films, choose resolution and companion subtitle languages, and queue silent background downloads into per-title subfolders with clean human-readable names (for example `Hunter x Hunter (2011) - Episode 1 (1080p Sub).mp4`, `Breaking Bad - Season 5 Episode 1 (720p).mp4` + `Breaking Bad - Season 5 Episode 1 (720p).Español.srt`, and `Titanic (720p).mp4` + `Titanic (720p).English.srt`).

## Start the app

Install Brave and Node.js 22.12 or newer. Extract the ZIP and open a terminal in the episode-desk folder, alongside package.json. Run:

```sh
npm ci
npm start
```

Open **http://127.0.0.1:4317** in your usual, non-private Brave window. Keep the terminal open while downloading. Ctrl+C stops the server. The ZIP includes the built interface. After changing the React source, run `npm run build`.

## Use your regular Brave profile

Leave **Browser mode** set to **My Brave profile · new window**. Add your episode and click **Open AnimePahe in a new window** in the queue. Brave opens the site in a new window from the current profile. If Brave blocks it, allow pop-ups for the local dashboard and click again. Open the dashboard in the specific Brave profile you want the site to use. If the site shows a human verification prompt, complete it yourself. Cloudflare can request a fresh check even in a previously verified profile.

Find the episode, choose your audio and resolution, and finish the download in that window. Return to Episode Desk and use **Choose the finished video** to copy it into the configured library folder. The next waiting episode is then ready. For a batch you can keep using the existing site window. Imported files are labeled as imported since their resolution and audio are not independently verified.

For **Current Brave session · automated**, open `brave://inspect/#remote-debugging` in your usual Brave window and enable **Allow remote debugging for this browser instance**. In that same window, open the dashboard, select the automated mode and add an episode. Choose **Allow** if Brave asks to connect. You can save this mode as your default in **Preferences**.

Episode Desk opens a work tab beside the dashboard and reuses your signed-in session. When the episode finishes or you cancel it, Episode Desk closes the tabs it opened for that episode. Keep the dashboard open for a batch. On Windows, Episode Desk confirms **Save** in the episode's file dialog using Brave's suggested filename and folder, then copies the video to your library. If a dialog needs a different filename or asks to replace an existing file, you can handle it in Brave.

To upgrade from an earlier release, stop the old server with Ctrl+C, extract this version into a new folder, and run the two setup commands there. The existing library and queue use the same local state file.

## Queue a batch

1. In **Studio**, enter the series title. Include the year in parentheses to distinguish editions.
2. Choose **Single** for one episode or **Bulk** for a range or list. For example, **51–54, 58, 60** queues six episodes in that order. Repeated numbers are removed. Each batch accepts up to 500 episodes.
3. Set your preferred resolution and audio track. **Subtitled** selects options without the site's English dub tag. **English dub** selects a marked dub. **Allow lower quality** chooses the next available lower resolution for the same track. Turn it off to require your exact selection.
4. Click **Add to queue**. The first episode starts immediately unless the queue is paused.

In automated mode, Episode Desk finds the requested edition in the search results and reuses the verified series catalogue for consecutive episodes in that Brave session. It follows episode-list pagination, opens the matching episode, waits for Continue to unlock, and clicks the download button on Kwik. Complete any human verification in the Brave window. A hard site block ends the current attempt and pauses remaining episodes.

**Pause queue** lets the current episode finish. Use the episode's cancel control to stop it immediately. Move waiting episodes up or down, remove an entry, or retry a failed episode. After correcting a problem on a paused queue, click **Retry** and **Resume queue**.

## Preferences and library

Set default resolution, audio, quality fallback, download folder, series subfolders, and what to do after a failure in **Preferences**. Changes apply to newly added episodes. The default destination is **Downloads/Episode Desk** under your home folder. Existing files are preserved by numbering new copies.

The queue, saved-file list, and preferences persist locally in the Episode Desk application data folder. Waiting episodes resume on your command after restarting the app. Library entries show the saved filename path and offer a browser download of another copy. If a file has been moved manually, use its new location in your file manager.

## Command line

```sh
npm run download -- "Hunter x Hunter (2011)" 51 1080
```

The standalone command opens a tab in the running Brave session and downloads one subtitled episode with lower-quality fallback. Enable the same remote-debugging setting before running it. If you use a custom Brave user data directory, set `BRAVE_USER_DATA_DIR` to the directory containing `DevToolsActivePort` before starting Episode Desk or the CLI.

To choose a different local port, set PORT before starting the server. One server manages the queue at a time.

## Wi-Fi Theater (Firn Theater)

Turn on **Wi-Fi Theater** in the desk's Settings drawer to open a PIN-gated screening room for phones, tablets and TVs on the same home Wi-Fi. The desk card shows a pairing QR code (LAN URL + PIN) and the gate screen shows a QR for the plain URL, so no IP typing is needed. The theater prefers port `4318` (falling back to an ephemeral port if busy) so installed icons keep a stable origin.

What's inside:

- **Continue watching** shelf on each root's home, progress bars on video tiles, and **Mark watched / Mark unwatched** in the tile popover.
- **Custom TV player overlay** for video and music: big play/pause, −10 s/+10 s, drag-to-scrub seek bar with desktop hover previews, speed, subtitles (sidecar + embedded text tracks, size/background/position), audio-track picker, data-saver mode (480p when transcoding), PiP, fullscreen, volume, and an Episodes/Playlist drawer. D-pad/remote keys: arrows to seek/step episodes, Enter/Space play-pause, digits 0–9 jump, F fullscreen, M mute, C captions, P picture-in-picture.
- **Custom image viewer** with zoom/pan/rotate, slideshow, fullscreen, Gallery drawer, dimension metadata, and server-side TIFF/HEIC → JPEG conversion via `/api/image`.
- **Every media type**: broad video containers (MKV, AVI, WMV, FLV, MPEG-TS/M2TS/AVCHD, HEVC/H.265, 10-bit H.264, …) are remuxed or transcoded to universally playable H.264/AAC; non-native audio (WMA, AIFF, ALAC, APE, MKA, …) transcodes to AAC; smart 8-bit/10-bit copy decisions and accurate seek/fallback handling.
- **Subtitles**: sidecar + embedded text tracks, background choices (Solid / Dim / Light / None), size and position; an **Add subtitle** picker that accepts `.srt`/`.vtt` from the current device or browses every subtitle in the Episode Desk share with a folder explorer, and remembers per-episode picks.
- **Bespoke volume control** (custom glass pill, gradient slider, level-aware speaker icon, keyboard/wheel/drag), plus ascending episode order in the player/drawer regardless of folder sort, and the desk's hairline scrollbars across the theater.
- **PDF viewer** built on PDF.js served locally: page thumbnails, zoom/fit, rotate, page navigation and fullscreen.
- **Folder → Download as ZIP** in the folder popover (streaming store-only ZIP with ZIP64 support for large seasons).
- **Cross-folder search** from the top bar (debounced, kind filters) and **All videos / All images / Recent** smart views, with server-side scanning budgets.
- **Large folders** use server-side pagination plus incremental rendering.
- **Kiosk privacy**: auto-lock after idle minutes (15/30/60 or Off, set in Settings → Wi-Fi theater) and a list of connected devices with **Revoke** on the desk card.
- **PWA**: manifest with the full Firn icon set (`public/icons/`, generated by `node scripts/generate-icons.mjs`), service workers for both the desk and theater shells, and a branded boot splash. Browsers only allow service workers and full install prompts in a secure context (`localhost` or HTTPS); over plain LAN HTTP the manifest, apple-touch-icon, splash and "Add to Home Screen" shortcut still work on phones/TVs, and the theater registers its service worker whenever the origin qualifies.

Desk-side polish: the sticky navbar search drops into its own full-width row beneath the navbar on narrower screens (≤1200px), shows recent searches and Movies & Series typeahead suggestions, and hovering/focusing the theater button opens a live QR + LAN URL + PIN popover with copy/open actions. The native "Add folder" chooser stays warm in a persistent PowerShell helper (started on listen, re-warmed when Settings opens, with a one-shot fallback), so the Windows dialog appears immediately instead of after a multi-second compile.

Verification: `npm run test:e2e` runs the full set, including `checks/theater-media-verify.mjs`, `checks/navbar-theater-verify.mjs`, `checks/picker-verify.mjs`, `checks/theater-pro-verify.mjs`, `checks/theater-verify.mjs` and `checks/zip-verify.mjs`.

## Verification

A live run in the current Brave session saved Hunter x Hunter (2011) episodes 71 and 72 from AnimePahe using the 1080p subtitled option. Both saved MP4s contained 1920 × 1080 H.264 video and AAC audio, with a runtime of 23 minutes 36 seconds each.

The repeatable end-to-end browser check uses a local episode catalogue, timer, and download page. The final link streams MDN's public CC0 flower video over HTTPS. The check compares the saved files to the known SHA-256 digest and verifies that a second browser download from the Library has identical bytes. Resolution and audio labels in the test catalogue exercise selection logic. The public clip itself is 960 × 540.

To run this check on a desktop with curl, Node.js and Brave, set BRAVE_PATH to your Brave executable and run `npm run test:e2e`. The check starts Brave with a temporary profile, opens the dashboard in it, and verifies shared profile storage, window identity, downloads and tab cleanup when the runner attaches. The test server uses port 4352. TEST_PORT can override this port.

Run `node checks/save-dialog.mjs` on a Windows desktop to test the native Save As dialog with Brave's filename prompt enabled.

## Artwork and assets

The harbor illustration was generated for Episode Desk. DM Sans and Fraunces use the SIL Open Font License. Icons are from Lucide. Dependency notices are in licenses/.
