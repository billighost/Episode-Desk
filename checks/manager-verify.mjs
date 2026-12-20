// Verification for the Download Manager & workflow upgrades:
//   - parallel HTTP Range chunk engine (fast-download.mjs)
//   - aggregated chunk/connection telemetry in progress events
//   - queue background prefetch of the next anime episode (prepare/consume/dispose)
//   - unaired episodes rendered disabled and excluded from selection
//   - single custom search clear button (native cancel suppressed)
//   - Download acceleration preference in Settings + staging strip in Queue drawer
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";
import { createQueue } from "../src/queue.mjs";
import { streamParallelVideo } from "../src/fast-download.mjs";
import { fetchSignedUrls } from "../src/movies-catalog.mjs";
import { runMovieDownload } from "../src/movies-runner.mjs";
import { runDownload } from "../src/runner.mjs";

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// 4 MiB deterministic payload so the parallel engine plans multiple chunks.
const BIG = 4 * 1024 * 1024;
const payload = Buffer.alloc(BIG);
for (let i = 0; i < BIG; i++) payload[i] = (i * 31 + (i >> 8)) & 0xff;
// Valid MP4 ftyp header so saveVideo accepts the container.
Buffer.from([0, 0, 0, 24]).copy(payload, 0);
Buffer.from("ftypisom").copy(payload, 4);
Buffer.from([0, 0, 2, 0]).copy(payload, 12);
Buffer.from("isomiso2").copy(payload, 16);

let activeRanges = 0;
let peakRanges = 0;
let rangeRequests = [];
const rangeDelayMs = 180;
// When set, the fixture delays every chunk long enough to abort mid-download.
let slowChunksMs = 0;

const cdnFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${cdnFixture.address().port}`;
  const url = new URL(req.url, origin);
  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "t" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/download") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          hasResource: true,
          downloads: [
            {
              id: "d1",
              format: "MP4",
              resolution: 1080,
              size: String(BIG),
              url: `${origin}/cdn/video/managed-1080P.mp4`,
              vipLocked: false,
            },
          ],
          captions: [
            {
              id: "c1",
              lan: "en",
              lanName: "English",
              size: "40",
              url: `${origin}/cdn/sub/en.srt`,
            },
          ],
        },
      }),
    );
  }
  if (url.pathname.startsWith("/cdn/sub/")) {
    res.writeHead(200, { "Content-Type": "application/x-subrip" });
    return res.end("1\n00:00:01,000 --> 00:00:02,000\nHi\n\n");
  }
  if (url.pathname === "/cdn/video/managed-1080P.mp4") {
    const range = req.headers.range;
    rangeRequests.push(range || null);
    if (!range) {
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(BIG) });
      return res.end(payload);
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(range);
    if (!m) {
      res.writeHead(416);
      return res.end();
    }
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), BIG - 1) : BIG - 1;
    activeRanges += 1;
    peakRanges = Math.max(peakRanges, activeRanges);
    const isProbe = range === "bytes=0-0";
    await delay(isProbe ? 0 : slowChunksMs || rangeDelayMs);
    activeRanges -= 1;
    res.writeHead(206, {
      "Content-Type": "video/mp4",
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${BIG}`,
      "Content-Length": String(end - start + 1),
    });
    res.end(payload.subarray(start, end + 1));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => cdnFixture.listen(0, "127.0.0.1", r));
const cdnOrigin = `http://127.0.0.1:${cdnFixture.address().port}`;

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-manager-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
await mkdir(deskFolder, { recursive: true });

// ---------------------------------------------------------------------------
// 1. Parallel chunk engine: byte-exact output, concurrent ranges, telemetry
// ---------------------------------------------------------------------------
{
  const partPath = path.join(tempRoot, "engine" + path.sep + "movie.part");
  await mkdir(path.dirname(partPath), { recursive: true });
  const events = [];
  const result = await streamParallelVideo({
    url: `${cdnOrigin}/cdn/video/managed-1080P.mp4`,
    headers: { Accept: "*/*" },
    partPath,
    signal: new AbortController().signal,
    stallTimeoutMs: 15000,
    onProgress: (p) => events.push(p),
    expectedBytes: BIG,
    connections: 8,
  });
  assert.equal(result.status, "done", "parallel engine completes");
  assert.ok(result.chunks >= 8, `parallel engine splits into many chunks (got ${result.chunks})`);
  assert.ok(peakRanges >= 4, `multiple range requests run concurrently (peak ${peakRanges})`);
  rangeRequests = rangeRequests.filter((r) => r && r !== "bytes=0-0");
  assert.ok(rangeRequests.length >= result.chunks - 0, "every chunk fetched with its own Range header");
  assert.deepEqual(await readFile(partPath), payload, "chunked output is byte-identical");
  const last = events.at(-1);
  assert.equal(last.percent, 100);
  assert.equal(last.chunksDone, last.chunksTotal);
  assert.ok(last.chunksTotal >= 8);
  assert.ok(events.some((e) => e.connections > 1), "progress telemetry reports active connections");
  console.log(`  [ok] parallel chunk engine (${result.chunks} chunks, peak ${peakRanges} concurrent connections)`);
}

// ---------------------------------------------------------------------------
// 1b. Parallel resume: abort mid-download, retry, byte-identical + reuses chunks
// ---------------------------------------------------------------------------
{
  const partPath = path.join(tempRoot, "resume" + path.sep + "movie.part");
  await mkdir(path.dirname(partPath), { recursive: true });
  slowChunksMs = 500;
  const controller = new AbortController();
  const abortEvents = [];
  setTimeout(() => controller.abort(new Error("simulated cancel")), 650);
  let aborted = false;
  try {
    await streamParallelVideo({
      url: `${cdnOrigin}/cdn/video/managed-1080P.mp4`,
      headers: { Accept: "*/*" },
      partPath,
      signal: controller.signal,
      stallTimeoutMs: 15000,
      onProgress: (p) => abortEvents.push(p),
      expectedBytes: BIG,
      connections: 4,
    });
  } catch (err) {
    aborted = /simulated cancel|abort/i.test(String(err?.message || err));
  }
  assert.ok(aborted, "first attempt aborted mid-download");
  const sidecarRaw = await readFile(`${partPath}.json`, "utf8").catch(() => "");
  assert.ok(sidecarRaw, "chunk map sidecar kept after abort");
  const sidecar = JSON.parse(sidecarRaw);
  assert.ok(Array.isArray(sidecar.done) && sidecar.done.length >= 1, "sidecar records completed chunks");
  assert.equal(sidecar.total, BIG);
  assert.ok(sidecar.chunkSize > 0, "sidecar stores the chunk plan size");

  // Retry: previously completed chunks must NOT be re-requested.
  slowChunksMs = 0;
  rangeRequests = [];
  const retryEvents = [];
  const resumed = await streamParallelVideo({
    url: `${cdnOrigin}/cdn/video/managed-1080P.mp4`,
    headers: { Accept: "*/*" },
    partPath,
    signal: new AbortController().signal,
    stallTimeoutMs: 15000,
    onProgress: (p) => retryEvents.push(p),
    expectedBytes: BIG,
    connections: 4,
  });
  assert.equal(resumed.status, "done", "resumed parallel download completes");
  assert.deepEqual(await readFile(partPath), payload, "resumed chunked file is byte-identical");
  const retryRanges = rangeRequests.filter((r) => r && r !== "bytes=0-0");
  assert.ok(
    retryRanges.length <= resumed.chunks - sidecar.done.length,
    `resume only fetched unfinished chunks (requested ${retryRanges.length}, unfinished ${resumed.chunks - sidecar.done.length})`,
  );
  const missingSidecar = await readFile(`${partPath}.json`, "utf8").catch(() => null);
  assert.equal(missingSidecar, null, "sidecar removed after successful completion");
  console.log(`  [ok] parallel resume reuses ${sidecar.done.length} completed chunks and stays byte-identical`);
}

// ---------------------------------------------------------------------------
// 2. runMovieDownload uses the chunk engine end-to-end (saved + subtitle)
// ---------------------------------------------------------------------------
{
  globalThis.__episodeDeskApiBase = cdnOrigin;
  globalThis.__episodeDeskSiteOrigin = cdnOrigin;
  const signed = await fetchSignedUrls({
    detailPath: "managed-movie",
    subjectId: "s1",
    season: 0,
    episode: 0,
  });
  assert.ok(signed, "signed URLs fetched");
  const destDir = path.join(tempRoot, "ManagedMovie");
  await mkdir(destDir, { recursive: true });
  rangeRequests = [];
  peakRanges = 0;
  const progressSeen = [];
  const saved = await runMovieDownload(
    {
      provider: "movies",
      title: "Managed Movie",
      isMovie: true,
      episode: 1,
      season: 0,
      quality: 1080,
      fallback: true,
      detailPath: "managed-movie",
      subjectId: "s1",
      subtitles: [{ lang: "en", label: "English" }],
    },
    {
      destination: destDir,
      acceleration: "balanced",
      onProgress: (p) => progressSeen.push(p),
      braveSession: {
        withDownloadTab: async () => {
          throw Error("browser path must not be used");
        },
        disconnect: async () => {},
      },
    },
  );
  assert.equal(saved.filename, "Managed Movie (1080p).mp4");
  assert.deepEqual(await readFile(saved.path), payload, "saved movie matches source bytes");
  assert.ok(progressSeen.some((p) => (p.chunksTotal || 0) > 1), "movie progress includes chunk telemetry");
  assert.ok(progressSeen.at(-1).chunksDone === progressSeen.at(-1).chunksTotal);
  console.log("  [ok] runMovieDownload uses parallel chunks + emits chunk telemetry");
}

// ---------------------------------------------------------------------------
// 3. Queue background prefetch: staging -> consume instantly -> dispose paths
// ---------------------------------------------------------------------------
{
  const preparedItems = [];
  const consumed = [];
  const disposed = [];
  const runOrder = [];
  const q = createQueue({
    stateFile: path.join(tempRoot, "prefetch-queue.json"),
    folder: deskFolder,
    minFreeBytes: 0,
    prepare: async (item, opts) => {
      preparedItems.push({ id: item.id, episode: item.episode });
      await delay(60);
      let consumedFlag = false;
      const handle = {
        isAlive: () => !opts.signal.aborted && !consumedFlag,
        consume: async ({ onStep, destination }) => {
          consumedFlag = true;
          consumed.push(item.id);
          runOrder.push(`consume-${item.episode}`);
          if (onStep) onStep(4, "Waiting for the file from Kwik.");
          await delay(200);
          return {
            filename: `${item.title} - Episode ${item.episode}.mp4`,
            path: path.join(destination, `${item.episode}.mp4`),
            bytes: 10,
            quality: 1080,
            audio: "sub",
          };
        },
        dispose: async () => {
          disposed.push(item.id);
        },
      };
      return handle;
    },
    run: async (item, options) => {
      runOrder.push(`run-${item.episode}`);
      if (options.prepared) {
        assert.equal(typeof options.prepared.consume, "function", "run receives prepared handle");
        return await options.prepared.consume({
          onStep: options.onStep,
          onProgress: options.onProgress,
          signal: options.signal,
          destination: options.destination,
        });
      }
      await delay(700);
      return {
        filename: `${item.title} - Episode ${item.episode}.mp4`,
        path: path.join(options.destination, `${item.episode}.mp4`),
        bytes: 10,
        quality: 1080,
        audio: "sub",
      };
    },
  });
  q.add({
    provider: "anime",
    title: "Prefetch Show",
    episodes: "1,2,3",
    quality: 1080,
    audio: "sub",
    fallback: true,
  });
  await delay(80);
  const mid = q.snapshot();
  const running = mid.items.find((i) => i.status === "running");
  assert.ok(running && running.episode === 1, "first episode runs first");
  assert.ok(
    mid.staging?.some((s) => s.provider === "anime"),
    "next episode is being staged in the background while episode 1 downloads",
  );
  const stagedItemId = mid.staging.find((s) => s.provider === "anime").itemId;
  assert.equal(
    mid.items.find((i) => i.id === stagedItemId)?.episode,
    2,
    "the staged item is episode 2, not the active episode 1",
  );
  await delay(520);
  // Episode 2 should have been prepared and then consumed instantaneously.
  for (let i = 0; i < 80; i++) {
    if (q.snapshot().items.every((x) => x.status === "saved")) break;
    await delay(50);
  }
  const done = q.snapshot();
  assert.ok(done.items.every((x) => x.status === "saved"), "all prefetched episodes saved");
  assert.equal(preparedItems[0]?.episode, 2, "episode 2 prefetched while 1 was running");
  assert.equal(preparedItems[1]?.episode, 3, "episode 3 prefetched while 2 was running");
  assert.deepEqual(consumed, [preparedItems[0].id, preparedItems[1].id], "prepared handles consumed by the next items");
  assert.ok(done.staging.length === 0, "staging clears once the queue drains");
  await q.stop();
  console.log("  [ok] queue prefetches the next anime episode and starts it instantly");

  // Pause / cancel / reorder paths dispose the staged prefetch.
  const disposed2 = [];
  const q2 = createQueue({
    stateFile: path.join(tempRoot, "prefetch-queue-2.json"),
    folder: deskFolder,
    minFreeBytes: 0,
    prepare: async (item, opts) => {
      await delay(30);
      return {
        isAlive: () => !opts.signal.aborted,
        consume: async () => {
          throw Error("should not consume");
        },
        dispose: async () => disposed2.push(item.id),
      };
    },
    run: async (item) => {
      await delay(800);
      return { filename: `${item.episode}.mp4`, path: path.join(deskFolder, `${item.episode}.mp4`) };
    },
  });
  q2.add({ provider: "anime", title: "Cancel Show", episodes: "1,2,3", quality: 1080, audio: "sub", fallback: true });
  await delay(120);
  const snapPaused = q2.snapshot();
  const stagedBefore = snapPaused.staging.length;
  assert.equal(stagedBefore, 1, "staging active before pause");
  q2.action({ op: "pause" });
  await delay(60);
  assert.equal(q2.snapshot().staging.length, 0, "pause clears staged prefetch");
  assert.ok(disposed2.length >= 1, "pause disposes the staged prefetch handle");

  // Reorder changes which episode is next -> previous prefetch disposed and re-staged.
  q2.action({ op: "resume" });
  await delay(100);
  const active = q2.snapshot().items.find((i) => i.status === "running");
  assert.equal(active.episode, 1);
  const queued = q2.snapshot().items.filter((i) => i.status === "queued");
  const second = queued.find((i) => i.episode === 2);
  const third = queued.find((i) => i.episode === 3);
  const beforeReorderDisposed = disposed2.length;
  q2.action({ op: "reorder", id: third.id, beforeId: second.id });
  await delay(80);
  assert.ok(disposed2.length > beforeReorderDisposed, "reorder disposes the stale prefetch");
  const stagingAfterReorder = q2.snapshot().staging;
  assert.ok(stagingAfterReorder.length === 1, "a fresh prefetch is staged for the new next episode");
  await q2.stop();
  console.log("  [ok] pause and reorder dispose/refresh the staged prefetch");
}

// ---------------------------------------------------------------------------
// 4. runner: runDownload consumes a prepared handle directly
// ---------------------------------------------------------------------------
{
  let consumed = false;
  const prepared = {
    isAlive: () => true,
    consume: async ({ onStep, destination }) => {
      consumed = true;
      if (onStep) onStep(4, "Finishing prepared episode.");
      return {
        filename: "Prepared Episode 2.mp4",
        path: path.join(destination, "Prepared Episode 2.mp4"),
        bytes: 1,
        quality: 1080,
        audio: "sub",
      };
    },
  };
  const saved = await runDownload(
    { title: "Prep Show", episode: 2, quality: 1080, audio: "sub", fallback: true },
    { destination: deskFolder, prepared },
  );
  assert.equal(consumed, true, "runDownload uses the prepared handle without touching Brave");
  assert.equal(saved.bytes, 1);
  // Dead handle falls through to the normal path (which fails here without Brave).
  const dead = { isAlive: () => false, consume: async () => assert.fail("must not consume") };
  await assert.rejects(
    runDownload(
      { title: "Prep Show", episode: 3, quality: 1080, audio: "sub", fallback: true },
      {
        destination: deskFolder,
        prepared: dead,
        braveSession: {
          withDownloadTab: async () => {
            throw Object.assign(Error("brave required"), { code: "BRAVE_SESSION_UNAVAILABLE" });
          },
          disconnect: async () => {},
        },
      },
    ),
    /brave required/,
  );
  console.log("  [ok] runDownload consumes a live prepared handle and falls back when stale");
}

// ---------------------------------------------------------------------------
// 5. UI: unaired tiles, single clear button, acceleration setting, staging strip
// ---------------------------------------------------------------------------
const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate Brave/Chromium for UI checks.");

const appPort = 4391;
const appOrigin = `http://127.0.0.1:${appPort}`;
const profileDir = path.join(tempRoot, "profile");
await mkdir(path.join(profileDir, "Default"), { recursive: true });
const unavailableBrave = {
  withCatalogTab: async () => {
    throw Object.assign(Error("offline"), { code: "BRAVE_SESSION_UNAVAILABLE" });
  },
  withDownloadTab: async () => {
    throw Object.assign(Error("offline"), { code: "BRAVE_SESSION_UNAVAILABLE" });
  },
  withPrefetchTab: async () => {
    throw Object.assign(Error("offline"), { code: "BRAVE_SESSION_UNAVAILABLE" });
  },
  disconnect: async () => {},
  getStatus: async () => ({ connected: false, inspectUrl: "brave://inspect/#remote-debugging" }),
  launchBrave: async () => ({ connected: false, message: "opened" }),
  focusWorkTab: async () => true,
};
const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile: path.join(tempRoot, "ui-queue.json"),
  site: cdnOrigin + "/",
  moviesSite: cdnOrigin + "/",
  prepareRun: false,
  braveSession: unavailableBrave,
  onFileAction: async () => {},
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  viewport: { width: 1400, height: 900 },
});
try {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  // Intercept catalog APIs with an airing series that advertises 10 episodes
  // but only 6 have aired -> 7-10 are unaired placeholders.
  await page.route("**/api/catalog/search**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [
          {
            id: "airing-show",
            title: "Airing Show",
            session: "airing-show",
            catalogueUrl: `${cdnOrigin}/anime/airing-show`,
            poster: null,
            type: "TV",
            episodes: 10,
            status: "Currently Airing",
            season: null,
            year: 2026,
            score: null,
          },
        ],
      }),
    }),
  );
  await page.route("**/api/catalog/anime**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        session: "airing-show",
          catalogueUrl: `${cdnOrigin}/anime/airing-show`,
          title: "Airing Show",
          japanese: null,
          synopsis: "An airing anime.",
        poster: null,
        cover: null,
        type: "TV",
        status: "Currently Airing",
        season: null,
        year: 2026,
        studio: null,
        episodes: [
            ...[1, 2, 3, 4, 5, 6].map((n) => ({
              number: n,
              snapshot: null,
              duration: "24:00",
              hasDub: false,
              playUrl: `${cdnOrigin}/play/airing-show/ep-${n}`,
              createdAt: null,
            })),
            ...[7, 8, 9, 10].map((n) => ({
              number: n,
              snapshot: null,
              duration: null,
              hasDub: false,
              playUrl: null,
              createdAt: null,
              unaired: true,
            })),
          ],
        availableQualities: [
          { resolution: 1080, sub: true, dub: false },
          { resolution: 720, sub: true, dub: true },
        ],
      }),
    }),
  );
  await page.route("**/api/catalog/home**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ page: 1, lastPage: 1, total: 0, items: [] }),
    }),
  );
  // Intercept state so the drawer can show a live staging strip.
  let stagingMode = true;
  const withStaging = async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (stagingMode) {
      json.staging = [
        {
          provider: "anime",
          itemId: "next-ep",
          ready: true,
          detail: "Episode 2 ready — starts instantly",
        },
      ];
    }
    await route.fulfill({ response, json });
  };
  await page.route("**/api/state", withStaging);
  await page.route("**/api/state/refresh", withStaging);

  await page.goto(appOrigin);
  await page.getByRole("tab", { name: "Anime", exact: true }).click();

  // Single clear button in the hero search: type text -> exactly one clear control.
  const heroInput = page.locator(".hero-search-shell input");
  await heroInput.fill("airing");
  const heroClear = page.locator(".hero-search-shell .search-clear-btn");
  await heroClear.waitFor({ timeout: 5000 });
  assert.equal(await heroClear.count(), 1, "hero search shows exactly one custom clear button");
  const nativeHidden = await page.evaluate(() => {
    let found = false;
    for (const sheet of Array.from(document.styleSheets)) {
      let rules;
      try {
        rules = Array.from(sheet.cssRules || []);
      } catch {
        continue;
      }
      const walk = (list) => {
        for (const rule of list) {
          if (rule.cssRules) walk(Array.from(rule.cssRules));
          if (
            rule.selectorText &&
            rule.selectorText.includes("::-webkit-search-cancel-button") &&
            /display:\s*none|appearance:\s*none/.test(rule.style.cssText)
          ) {
            found = true;
          }
        }
      };
      walk(rules);
    }
    return found;
  });
  assert.ok(nativeHidden, "native search cancel button is hidden via CSS");
  await heroClear.click();
  assert.equal(await heroInput.inputValue(), "", "clear button empties the search");
  console.log("  [ok] single search clear button (native cancel suppressed)");

  // Open the series via search (debounced) and verify unaired tiles.
  await heroInput.fill("airing");
  await page.getByText("Airing Show").first().click();
  await page.getByRole("heading", { name: "Airing Show" }).waitFor({ timeout: 10000 });
  await page.locator(".ep-tile").first().waitFor({ timeout: 5000 });
  const totalTiles = await page.locator(".ep-tile").count();
  const unairedTiles = page.locator(".ep-tile.is-unaired");
  assert.equal(totalTiles, 10, "all 10 episode tiles render");
  assert.equal(await unairedTiles.count(), 4, "episodes 7-10 render as unaired");
  assert.equal(await unairedTiles.first().isDisabled(), true, "unaired tile is disabled");
  assert.equal(await unairedTiles.first().getAttribute("aria-disabled"), "true");
  assert.match(await unairedTiles.first().innerText(), /Unaired/i);
  // Clicking an unaired tile does nothing.
  await unairedTiles.first().click({ force: true });
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 0, "unaired tile cannot be selected");
  // Select All picks only the 6 aired episodes.
  await page.locator(".quick-select-seg").getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 6, "Select All selects only aired episodes");
  const rangeBox = page.getByRole("textbox", { name: "Episode range" });
  assert.equal(await rangeBox.inputValue(), "1-6", "range expression excludes unaired");
  // Range input including unaired numbers filters them out.
  await rangeBox.fill("1-10");
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 6, "range input excludes unaired");
  await page.locator(".dock-unaired-note").waitFor({ timeout: 3000 });
  assert.match(await page.locator(".dock-unaired-note").innerText(), /4 episodes have not aired/i);
  console.log("  [ok] unaired episodes rendered disabled and excluded from all selection paths");

  // Settings: acceleration preference.
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByText("Download acceleration").waitFor({ timeout: 5000 });
  await settings.getByRole("button", { name: "Turbo · 16" }).click();
  await delay(600);
  const prefs = await (await page.request.get(`${appOrigin}/api/state`)).json();
  assert.equal(prefs.preferences.acceleration, "turbo", "acceleration preference persisted");
  await settings.getByRole("button", { name: "Close panel" }).click();
  console.log("  [ok] Download acceleration setting persists (balanced/turbo/off)");

  // Queue drawer: staging strip when a prefetch is in flight.
  await page.getByRole("button", { name: "Open download queue" }).click();
  const drawer = page.getByRole("dialog", { name: "Downloads" });
  await drawer.waitFor({ timeout: 5000 });
  await page.locator(".queue-staging-strip.is-ready").waitFor({ timeout: 8000 });
  assert.match(
    await page.locator(".queue-staging-strip").innerText(),
    /Episode 2 ready — starts instantly/,
  );
  // Library filter clear button.
  await drawer.getByRole("tab", { name: /Saved/ }).click();
  const filter = drawer.getByRole("searchbox", { name: "Filter saved items" });
  await filter.fill("abc");
  const libClear = drawer.getByRole("button", { name: "Clear library filter" });
  await libClear.waitFor({ timeout: 3000 });
  await libClear.click();
  assert.equal(await filter.inputValue(), "", "library filter clear works");
  await page.getByRole("button", { name: "Close panel" }).click();
  console.log("  [ok] queue staging strip + library filter clear button");

  // Unavailable qualities: anime series (1080 sub only, 720 sub+dub).
  await page.getByRole("tab", { name: "Anime", exact: true }).click();
  await page.getByText("Airing Show").first().click();
  await page.getByRole("heading", { name: "Airing Show" }).waitFor({ timeout: 10000 });
  const animeRes = page.getByRole("group", { name: "Resolution" });
  await animeRes.getByRole("button", { name: "1080p" }).waitFor({ timeout: 5000 });
  assert.equal(await animeRes.getByRole("button", { name: "1080p" }).isDisabled(), false, "1080p enabled for subtitled");
  assert.equal(await animeRes.getByRole("button", { name: "720p" }).isDisabled(), false, "720p enabled");
  assert.equal(await animeRes.getByRole("button", { name: "480p" }).isDisabled(), true, "480p disabled (not offered)");
  assert.equal(await animeRes.getByRole("button", { name: "360p" }).isDisabled(), true, "360p disabled (not offered)");
  assert.match(await animeRes.innerText(), /N\/A/, "unavailable qualities show N/A pill");
  // Switching audio to Dub leaves only 720p enabled and auto-selects it.
  await page.getByRole("group", { name: "Audio track" }).getByRole("button", { name: "Dub" }).click();
  assert.equal(await animeRes.getByRole("button", { name: "1080p" }).isDisabled(), true, "1080p disabled for dub");
  assert.equal(await animeRes.getByRole("button", { name: "720p" }).isDisabled(), false, "720p enabled for dub");
  assert.match(
    (await animeRes.getByRole("button", { name: "720p" }).getAttribute("class")) || "",
    /\bactive\b/,
    "selection moves to the available quality for the chosen track",
  );
  await page.getByRole("group", { name: "Audio track" }).getByRole("button", { name: "Sub" }).click();
  console.log("  [ok] anime unavailable qualities disabled per audio track");

  // Unavailable qualities: movies (1080 VIP-locked, 720 unlocked, 480 missing, 360 unlocked).
  await page.route("**/api/movies/home**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        page: 1,
        lastPage: 1,
        total: 1,
        items: [
          {
            id: "mv-1",
            subjectId: "mv-1",
            detailPath: "quality-movie",
            title: "Quality Movie",
            session: "mv-session",
            catalogueUrl: cdnOrigin + "/?q=Quality+Movie",
            poster: null,
            type: "Movie",
            isMovie: true,
            episodes: 1,
            status: null,
            season: null,
            seasonNumber: 0,
            year: 2025,
            score: null,
            synopsis: "A movie.",
            genres: [],
            subtitles: [],
            searchQuery: "Quality Movie",
          },
        ],
      }),
    }),
  );
  await page.route("**/api/movies/item**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        provider: "movies",
        session: "mv-session",
        subjectId: "mv-1",
        detailPath: "quality-movie",
        searchQuery: "Quality Movie",
        catalogueUrl: cdnOrigin + "/?q=Quality+Movie",
        title: "Quality Movie",
        japanese: null,
        synopsis: "A movie.",
        poster: null,
        cover: null,
        type: "Movie",
        isMovie: true,
        status: null,
        season: null,
        activeSeason: 0,
        seasons: [],
        year: 2025,
        studio: null,
        score: null,
        genres: [],
        subtitles: [],
        qualities: [
          { resolution: 1080, vipLocked: true, size: "5.0 GB", bytes: 5368709120 },
          { resolution: 720, vipLocked: false, size: "2.0 GB", bytes: 2147483648 },
          { resolution: 360, vipLocked: false, size: "600 MB", bytes: 629145600 },
        ],
        episodes: [
          {
            number: 1,
            snapshot: null,
            duration: null,
            hasDub: false,
            playUrl: null,
            createdAt: null,
          },
        ],
      }),
    }),
  );
  await page.getByRole("tab", { name: "Movies & Series" }).click();
  await page.getByText("Quality Movie").first().click();
  await page.getByRole("heading", { name: "Quality Movie" }).waitFor({ timeout: 10000 });
  const movieRes = page.getByRole("group", { name: "Resolution" });
  await movieRes.getByRole("button", { name: /720p/i }).waitFor({ timeout: 5000 });
  assert.equal(await movieRes.getByRole("button", { name: /1080p/i }).isDisabled(), true, "VIP-locked 1080p disabled");
  assert.equal(await movieRes.getByRole("button", { name: /720p/i }).isDisabled(), false, "unlocked 720p enabled");
  assert.equal(await movieRes.getByRole("button", { name: /480p/i }).isDisabled(), true, "480p not offered -> disabled");
  assert.equal(await movieRes.getByRole("button", { name: /360p/i }).isDisabled(), false, "unlocked 360p enabled");
  assert.match(
    (await movieRes.getByRole("button", { name: /720p/i }).getAttribute("class")) || "",
    /\bactive\b/,
    "720p auto-selected as the highest unlocked quality",
  );
  // Keyboard arrows skip disabled options: 720p -> ArrowRight -> 360p (skips 480p).
  await movieRes.getByRole("button", { name: /720p/i }).focus();
  await page.keyboard.press("ArrowRight");
  assert.match(
    (await movieRes.getByRole("button", { name: /360p/i }).getAttribute("class")) || "",
    /\bactive\b/,
    "arrow key skips the disabled 480p quality",
  );
  // Clicking disabled 1080p does not change the selection.
  await movieRes.getByRole("button", { name: /1080p/i }).click({ force: true });
  assert.equal(await movieRes.getByRole("button", { name: /1080p/i }).getAttribute("aria-pressed"), "false", "disabled 1080p cannot be selected");
  console.log("  [ok] movie unavailable (VIP + missing) qualities disabled and skipped by keyboard");

  assert.deepEqual(pageErrors, [], "Zero runtime page errors");
  console.log("PASS: Download manager, prefetch, unaired episodes, and search clear checks passed!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  cdnFixture.closeAllConnections();
  cdnFixture.close();
}
