# Episode Desk — Prefetch, Unaired Episodes, Search Clear, Fast Download Manager

## Intent
Make downloads feel continuous (zero dead time between episodes), stop unaired episodes from looking downloadable, remove duplicate search clear controls, and make direct stream downloads dramatically faster through parallel HTTP Range chunking with live telemetry.

## Goals
1. **Anime prefetch**: while the active anime item downloads, stage the next queued anime episode on a separate background tab through playUrl → download menu → quality pick → shortener → Kwik landing page, stopping at the final Download button. When the active item finishes, the next item resumes from that staged page and clicks Download immediately.
2. **Unaired episodes**: catalog placeholders beyond the released list carry `unaired: true`; the episode grid renders them as elegantly disabled tiles ("Unaired"), and selection (click, drag, shift-range, Select All, Unsaved, range input) excludes them.
3. **Single search clear**: hide native `::-webkit-search-cancel-button` on all search inputs; add a clear button to the library filter input if missing.
4. **Download manager**: new `src/fast-download.mjs` parallel chunked engine (probe size/range support, split into chunks, concurrent fetch pool, per-chunk retry/stall watchdog, sidecar resume metadata, aggregated speed/ETA/chunk telemetry). Integrated into the movies direct stream path, subtitle fetch parallelized. New `acceleration` preference (Off / Balanced 8 streams / Turbo 16 streams) exposed in Settings. Queue row shows chunk/connection telemetry.

## Non-goals
- Anime/Kwik direct streaming bypass is not changed.
- Movie/CDP fallback path stays as-is.
- No external download tools (aria2/ffmpeg) required.

## Key decisions
- Prefetch uses a dedicated `prefetchTab` in `brave-session.mjs` (separate from `downloadTab` so it never navigates under an active download).
- `prepareAnimeDownload()` in `runner.mjs` shares staging logic with `runDownload()`; queue owns the prepared handle per lane, invalidates on cancel/remove/pause, and consumes it in `startItem`.
- Parallel engine activates only when the server answers `206` to a `Range: bytes=0-0` probe and total size > 1 MiB; otherwise falls back to the existing sequential stream.
- Progress extends `TransferProgress` with optional `chunksDone`, `chunksTotal`, `connections`.

## Verification
- Existing checks (`npm run typecheck`, `npm run build`, `npm run test:e2e`).
- New `checks/manager-verify.mjs`: Range fixture proves parallel chunk fetch yields correct bytes and chunk telemetry; unaired tiles disabled; single clear button; prefetch staging with mocked runner.
