// Verification for the second batch of upgrades:
//   #1  Direct BFF stream engine (+ 403 fallback to the browser path)
//   #2  HTTP Range byte-level resume
//   #4  Cross-provider parallel workers (one anime + one movies at a time)
//   #14 image proxy, #15 on-demand state refresh, #31 reorder,
//   #64 URL resolve, #73 open-folder, #75 watched + cleanup,
//   #79 suggest, #80 watchlist ops, #84 .m3u8 playlist, #85 Wi-Fi theater
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createDeskServer } from "../src/server.mjs";
import { createQueue } from "../src/queue.mjs";
import { runMovieDownload } from "../src/movies-runner.mjs";
import {
  fetchSignedUrls,
  lookupSignedUrls,
  encodeMovieSession,
} from "../src/movies-catalog.mjs";

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const sampleMp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(2048, 0x42),
]);
const srtEn = Buffer.from("1\n00:00:00,100 --> 00:00:00,350\nHello.\n\n", "utf8");

// --- Fixture: VideoDownloader BFF + CDN with Range support ----------------
const cdnLog = [];
let cdnForbidden = false;
const vdFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${vdFixture.address().port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "test-token" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/download") {
    const se = Number(url.searchParams.get("se") || 0);
    const ep = Number(url.searchParams.get("ep") || 0);
    const tag = se > 0 ? `S${se}E${ep}` : "Movie";
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          hasResource: true,
          downloads: [
            { id: "d1", format: "MP4", resolution: 1080, size: "500000", url: "", vipLocked: true },
            {
              id: "d2",
              format: "MP4",
              resolution: 720,
              size: String(sampleMp4.length),
              url: `${origin}/cdn/video/${tag}-720P.mp4`,
              vipLocked: false,
            },
          ],
          captions: [
            { id: "c1", lan: "en", lanName: "English", size: String(srtEn.length), url: `${origin}/cdn/sub/${tag}-en.srt` },
          ],
        },
      }),
    );
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search-suggest") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({ code: 0, data: { items: [{ word: "Breaking Bad" }, { word: "Breaking Point" }] } }),
    );
  }
  if (url.pathname.startsWith("/cdn/video/")) {
    cdnLog.push({ path: url.pathname, range: req.headers.range || null, referer: req.headers.referer || null });
    if (cdnForbidden) {
      res.writeHead(403, { "Content-Type": "text/plain" });
      return res.end("forbidden");
    }
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), sampleMp4.length - 1) : sampleMp4.length - 1;
      res.writeHead(206, {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${sampleMp4.length}`,
        "Content-Length": String(end - start + 1),
      });
      return res.end(sampleMp4.subarray(start, end + 1));
    }
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": String(sampleMp4.length),
      "Accept-Ranges": "bytes",
    });
    return res.end(sampleMp4);
  }
  if (url.pathname.startsWith("/cdn/sub/")) {
    res.writeHead(200, { "Content-Type": "application/x-subrip" });
    return res.end(srtEn);
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>fixture</title>");
});
await new Promise((r) => vdFixture.listen(0, "127.0.0.1", r));
const vdOrigin = `http://127.0.0.1:${vdFixture.address().port}`;

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-u2-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
await mkdir(deskFolder, { recursive: true });
const stateFile = path.join(tempRoot, "queue-v2.json");

// ---------------------------------------------------------------------------
// #4 Cross-provider parallel workers (queue-level, no server needed)
// ---------------------------------------------------------------------------
{
  const q = createQueue({
    stateFile: path.join(tempRoot, "parallel-queue.json"),
    folder: deskFolder,
    minFreeBytes: 0,
  });
  const running = new Map();
  let peak = 0;
  const run = async (item) => {
    running.set(item.id, (running.get(item.id) || 0) + 1);
    peak = Math.max(peak, running.size);
    await delay(220);
    running.delete(item.id);
    return { filename: `${item.title}-${item.episode}.mp4`, path: path.join(deskFolder, "x.mp4"), bytes: 10, quality: 1080, audio: "sub" };
  };
  // Re-create with our run function (the first call above was only to check defaults)
  await q.stop();
  const q2 = createQueue({
    run,
    stateFile: path.join(tempRoot, "parallel-queue-2.json"),
    folder: deskFolder,
    minFreeBytes: 0,
  });
  q2.add({ provider: "anime", title: "Show A", episodes: "1,2", quality: 1080, audio: "sub", fallback: true });
  q2.add({ provider: "movies", title: "Film B", isMovie: true, episode: 1, quality: 1080, fallback: true });
  await delay(80);
  const snap = q2.snapshot();
  const activeProviders = new Set(
    snap.items.filter((i) => i.status === "running").map((i) => i.provider || "anime"),
  );
  assert.ok(activeProviders.has("anime") && activeProviders.has("movies"),
    `#4: both an anime and a movies job run concurrently (got ${[...activeProviders].join(",")})`);
  assert.equal(peak, 2, `#4: peak concurrency is 2 (got ${peak})`);
  // Wait for drain
  for (let i = 0; i < 60; i++) {
    if (q2.snapshot().items.every((x) => x.status === "saved")) break;
    await delay(60);
  }
  assert.ok(q2.snapshot().items.every((x) => x.status === "saved"), "#4: all jobs finished");
  // Two anime jobs must never run together.
  const q3 = createQueue({
    run: async (item) => {
      running.set(item.id, 1);
      peak = Math.max(peak, running.size);
      await delay(120);
      running.delete(item.id);
      return { filename: `${item.episode}.mp4`, path: path.join(deskFolder, "y.mp4"), bytes: 10, quality: 1080, audio: "sub" };
    },
    stateFile: path.join(tempRoot, "parallel-queue-3.json"),
    folder: deskFolder,
    minFreeBytes: 0,
  });
  peak = 0;
  q3.add({ provider: "anime", title: "Show C", episodes: "1,2,3", quality: 1080, audio: "sub", fallback: true });
  await delay(70);
  assert.equal(peak, 1, "#4: same-provider jobs stay serial (one anime lane)");
  await q3.stop();
  await q2.stop();
  console.log("  [ok] #4 cross-provider parallel workers (anime + movies lanes)");
}

// ---------------------------------------------------------------------------
// #1 + #2 Direct BFF stream engine + HTTP Range resume
// ---------------------------------------------------------------------------
{
  // Seed the signed URL side map through the catalog service (fetchSignedUrls).
  globalThis.__episodeDeskApiBase = vdOrigin;
  globalThis.__episodeDeskSiteOrigin = vdOrigin;
  const signed = await fetchSignedUrls({
    detailPath: "range-movie",
    subjectId: "subj-1",
    season: 0,
    episode: 0,
  });
  assert.ok(signed, "#1: fetchSignedUrls resolves the signed CDN URL");
  const hit = lookupSignedUrls({ detailPath: "range-movie", season: 0, episode: 1, isMovie: true });
  assert.ok(hit && hit.downloads.some((d) => d.url.includes("/cdn/video/")), "#1: signed URL stored server-side");

  // Pre-seed a partial file with the first 1000 bytes to force Range resume.
  const destDir = path.join(tempRoot, "DirectMovie");
  await mkdir(destDir, { recursive: true });
  const { createHash } = await import("node:crypto");
  const key = "range-movie|0|1|720";
  const hash = createHash("sha1").update(key).digest("hex").slice(0, 12);
  await writeFile(path.join(destDir, `.epdesk-part-${hash}.part`), sampleMp4.subarray(0, 1000));

  cdnLog.length = 0;
  const saved = await runMovieDownload(
    {
      id: "range-movie|0|1|720",
      provider: "movies",
      title: "Range Movie",
      isMovie: true,
      episode: 1,
      season: 0,
      quality: 720,
      fallback: true,
      detailPath: "range-movie",
      subjectId: "subj-1",
      subtitles: [{ lang: "en", label: "English" }],
    },
    {
      destination: destDir,
      // A browser session that always fails: proves the direct engine never needed it.
      braveSession: {
        withDownloadTab: async () => {
          throw Object.assign(Error("browser path must not be used"), { code: "BRAVE_SESSION_UNAVAILABLE" });
        },
        disconnect: async () => {},
      },
    },
  );
  assert.equal(saved.filename, "Range Movie (720p).mp4");
  assert.equal(saved.quality, 720);
  assert.ok(saved.subtitles?.some((s) => s.filename === "Range Movie (720p).English.srt"), "#1: subtitle streamed directly");
  const bytes = await readFile(saved.path);
  assert.deepEqual(bytes, sampleMp4, "#2: resumed file is byte-identical to the source");
  const videoReq = cdnLog.find((r) => r.path.endsWith("-720P.mp4"));
  assert.equal(videoReq?.range, "bytes=1000-", "#2: sent Range: bytes=<offset>- on resume");
  assert.ok(videoReq?.referer, "#1: CDN request carried a Referer header");
  const leftovers = (await readdir(destDir)).filter((f) => f.startsWith(".epdesk-part-"));
  assert.deepEqual(leftovers, [], "#2: .part file cleaned up after save");

  // #1 fallback on 403: direct engine steps aside and the CDP path is attempted.
  cdnForbidden = true;
  let cdpAttempted = false;
  await assert.rejects(
    runMovieDownload(
      {
        id: "range-movie|0|1|720",
        provider: "movies",
        title: "Range Movie",
        isMovie: true,
        episode: 1,
        season: 0,
        quality: 720,
        fallback: true,
        detailPath: "range-movie",
        subjectId: "subj-1",
        subtitles: [],
      },
      {
        destination: destDir,
        braveSession: {
          withDownloadTab: async () => {
            cdpAttempted = true;
            throw Object.assign(Error("browser fallback reached"), { code: "BRAVE_SESSION_UNAVAILABLE" });
          },
          disconnect: async () => {},
        },
      },
    ),
    /browser fallback reached/,
  );
  assert.ok(cdpAttempted, "#1: 403 on the signed URL falls back to the browser path");
  cdnForbidden = false;
  console.log("  [ok] #1/#2 direct stream engine + Range resume + 403 fallback");
}

// ---------------------------------------------------------------------------
// Server routes: #14, #15, #31, #64, #73, #75, #79, #80, #84, #85
// ---------------------------------------------------------------------------
const fileActions = [];
const desk = createDeskServer({
  port: 4377,
  folder: deskFolder,
  stateFile,
  site: vdOrigin + "/",
  moviesSite: vdOrigin + "/",
  onFileAction: async (mode, targetPath) => {
    fileActions.push({ mode, path: targetPath });
  },
  braveSession: {
    withCatalogTab: async () => {
      throw Object.assign(Error("offline"), { code: "BRAVE_SESSION_UNAVAILABLE" });
    },
    withDownloadTab: async () => {
      throw Object.assign(Error("offline"), { code: "BRAVE_SESSION_UNAVAILABLE" });
    },
    disconnect: async () => {},
    getStatus: async () => ({ connected: false, inspectUrl: "brave://inspect/#remote-debugging", browserName: "Brave" }),
    launchBrave: async () => ({ connected: false, message: "opened" }),
    focusWorkTab: async () => true,
  },
});
const appOrigin = "http://127.0.0.1:4377";
await new Promise((r) => desk.server.listen(4377, "127.0.0.1", r));
const post = (route, body) =>
  fetch(`${appOrigin}${route}`, {
    method: "POST",
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });

try {
  // #14 image proxy
  const imgRes = await fetch(`${appOrigin}/api/image?url=${encodeURIComponent(vdOrigin + "/img/poster.png")}`);
  assert.equal(imgRes.status, 200);
  assert.match(imgRes.headers.get("content-type") || "", /image\/png/);
  assert.deepEqual(Buffer.from(await imgRes.arrayBuffer()), tinyPng);
  const imgCached = await fetch(`${appOrigin}/api/image?url=${encodeURIComponent(vdOrigin + "/img/poster.png")}`);
  assert.equal(imgCached.status, 200);
  console.log("  [ok] #14 authenticated image proxy + cache");

  // #15 on-demand refresh
  const refRes = await post("/api/state/refresh");
  assert.equal(refRes.status, 200);
  assert.ok((await refRes.json()).preferences, "#15 refresh returns a full snapshot");
  console.log("  [ok] #15 on-demand state refresh route");

  // #79 suggestions
  const sugRes = await fetch(`${appOrigin}/api/movies/suggest?q=break`);
  assert.equal(sugRes.status, 200);
  assert.deepEqual((await sugRes.json()).items, ["Breaking Bad", "Breaking Point"]);
  console.log("  [ok] #79 typeahead suggestions route");

  // #64 URL resolve
  const resolveAnime = await (await fetch(`${appOrigin}/api/resolve-url?url=${encodeURIComponent("https://animepahe.pw/anime/abc-123")}`)).json();
  assert.equal(resolveAnime.matched, true);
  assert.equal(resolveAnime.provider, "anime");
  assert.equal(resolveAnime.session, "abc-123");
  const resolveMovies = await (await fetch(`${appOrigin}/api/resolve-url?url=${encodeURIComponent("https://videodownloader.site/?q=Breaking+Bad")}`)).json();
  assert.equal(resolveMovies.provider, "movies");
  assert.match(resolveMovies.query, /Breaking/);
  const resolveNo = await (await fetch(`${appOrigin}/api/resolve-url?url=${encodeURIComponent("https://example.com/x")}`)).json();
  assert.equal(resolveNo.matched, false);
  console.log("  [ok] #64 smart URL paste resolution");

  // #60 browser status
  const status = await (await fetch(`${appOrigin}/api/brave/status?auto=1`)).json();
  assert.equal(status.connected, false);
  assert.equal(status.inspectUrl, "brave://inspect/#remote-debugging");
  console.log("  [ok] #60 browser status + inspect URL");

  // #31 reorder + #80 watchlist ops + #4 queue API
  const prefs = await post("/api/preferences", { folder: deskFolder, onError: "continue" });
  assert.equal(prefs.status, 200);
  await post("/api/queue", { op: "pause" });
  await post("/api/jobs", {
    provider: "movies",
    title: "Reorder Series",
    isMovie: false,
    season: 5,
    episodes: "1,2,3",
    quality: 1080,
    fallback: true,
    expectedBytes: 1,
    detailPath: "reorder",
    subjectId: "r1",
  });
  const before = await (await fetch(`${appOrigin}/api/state`)).json();
  const queued = before.items.filter((i) => i.title === "Reorder Series" && i.status === "queued");
  assert.equal(queued.length, 3);
  const third = queued[2];
  const first = queued[0];
  const reorderRes = await post("/api/queue", { op: "reorder", id: third.id, beforeId: first.id });
  assert.equal(reorderRes.status, 200);
  const afterReorder = await (await fetch(`${appOrigin}/api/state`)).json();
  const pendingOrder = afterReorder.items.filter((i) => i.status === "queued").map((i) => i.episode);
  assert.equal(pendingOrder[0], third.episode, "#31: reorder moved the dragged item to the front");
  // Drag the first item back to the bottom by dropping on the last row's lower half.
  const lastNow = afterReorder.items.filter((i) => i.status === "queued").at(-1);
  const dragBack = await post("/api/queue", { op: "reorder", id: third.id, beforeId: lastNow.id, after: true });
  assert.equal(dragBack.status, 200);
  const afterBack = await (await fetch(`${appOrigin}/api/state`)).json();
  const backOrder = afterBack.items.filter((i) => i.status === "queued").map((i) => i.episode);
  assert.equal(backOrder.at(-1), third.episode, "#31: drop-after moves the item to the bottom of the waiting list");
  // Dropping on a non-queued row (beforeId not found among pending) sends it to the end.
  await post("/api/queue", { op: "reorder", id: backOrder.length ? afterBack.items.find((i) => i.status === "queued" && i.episode === backOrder[0]).id : third.id, beforeId: "missing-id", after: true });
  console.log("  [ok] #31 drag-to-reorder (top + drop-after bottom)");

  const wlAdd = await post("/api/queue", { op: "watchlist-add", title: "Frieren", session: "frieren-uuid", quality: 1080, audio: "sub" });
  assert.equal(wlAdd.status, 200);
  assert.ok((await wlAdd.json()).watchlist.some((w) => w.title === "Frieren"));
  const wlRemove = await post("/api/queue", { op: "watchlist-remove", title: "Frieren" });
  assert.equal((await wlRemove.json()).watchlist.length, 0);
  console.log("  [ok] #80 watchlist add/remove");

  // Clean the pending queue.
  await post("/api/queue", { op: "clear-finished" });
  const cleared = await (await fetch(`${appOrigin}/api/state`)).json();
  for (const item of cleared.items) {
    await post("/api/queue", { op: "remove", id: item.id });
  }

  // #73 open-folder (root + outside-root rejection)
  fileActions.length = 0;
  const rootRes = await post("/api/files/open-folder", {});
  assert.equal(rootRes.status, 200);
  assert.equal(fileActions[0]?.mode, "open");
  assert.equal(path.resolve(fileActions[0].path), path.resolve(deskFolder));
  const outsideRes = await post("/api/files/open-folder", { folder: os.tmpdir() });
  assert.equal(outsideRes.status, 403, "#73 rejects folders outside the library root");
  console.log("  [ok] #73 open series/root folder with root confinement");

  // #84 .m3u8 playlist + #75 watched/cleanup: seed library entries by writing files and scanning.
  const seriesDir = path.join(deskFolder, "Playlist Show");
  await mkdir(seriesDir, { recursive: true });
  for (const ep of [1, 2, 3]) {
    await writeFile(path.join(seriesDir, `Playlist Show - Episode ${ep} (1080p Sub).mp4`), sampleMp4);
  }
  const scanRes = await post("/api/library/scan", {});
  assert.equal(scanRes.status, 200);
  const scanned = await scanRes.json();
  const playlistRes = await post("/api/library/playlist", { folder: seriesDir });
  assert.equal(playlistRes.status, 200);
  const playlistPath = path.join(seriesDir, "Playlist Show.m3u8");
  const playlistText = await readFile(playlistPath, "utf8");
  assert.match(playlistText, /#EXTM3U/);
  assert.equal((playlistText.match(/#EXTINF/g) || []).length, 3, "#84: playlist lists all 3 episodes");
  console.log("  [ok] #84 .m3u8 season playlist generator");

  // #75 mark watched, then clean up watched files.
  const showEntries = (scanned.history || []).filter((h) => h.title === "Playlist Show");
  assert.equal(showEntries.length, 3, "scan imported 3 files");
  const mark = await post("/api/queue", { op: "watched", id: showEntries[0].id, watched: true });
  assert.equal(mark.status, 200);
  const marked = await mark.json();
  assert.equal(marked.history.find((h) => h.id === showEntries[0].id).watched, true);
  const cleanup = await post("/api/library/cleanup-watched", {});
  assert.equal(cleanup.status, 200);
  const cleaned = await cleanup.json();
  assert.equal(cleaned.cleanupRemoved, 1, "#75: cleanup removed exactly the watched file");
  const remaining = await readdir(seriesDir);
  assert.equal(remaining.filter((f) => f.endsWith(".mp4")).length, 2, "#75: watched file deleted from disk, unwatched kept");
  console.log("  [ok] #75 watched tracking + cleanup-watched");

  // #85 Wi-Fi theater toggle (default off, opt-in on, off again)
  const stateOff = await (await fetch(`${appOrigin}/api/state`)).json();
  assert.equal(stateOff.theater, null, "#85 theater off by default");
  const onRes = await post("/api/theater/toggle", { enable: true });
  assert.equal(onRes.status, 200);
  const theater = (await onRes.json()).theater;
  assert.equal(theater?.active, true);
  assert.match(theater.pin, /^\d{4}$/);
  assert.match(theater.url, /^http:\/\/.+:\d+\/$/);
  // PIN gate: wrong pin -> PIN form; right pin -> library list.
  const tPort = new URL(theater.url).port;
  const wrong = await fetch(`http://127.0.0.1:${tPort}/`);
  assert.match(await wrong.text(), /Enter the 4-digit PIN/);
  const right = await fetch(`http://127.0.0.1:${tPort}/?pin=${theater.pin}`);
  assert.match(await right.text(), /Firn Theater/);
  const offRes = await post("/api/theater/toggle", { enable: false });
  assert.equal((await offRes.json()).theater, null);
  console.log("  [ok] #85 opt-in Wi-Fi theater (PIN gate + toggle)");

  // #84 test: no playlist created automatically during downloads (tested in movies-verify).
  console.log("PASS: All second-batch upgrades (direct stream engine + Range resume + fallback, parallel lanes, image proxy, refresh, reorder, URL paste, open folder, watched cleanup, suggestions, watchlist, playlist, Wi-Fi theater) passed!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  vdFixture.closeAllConnections();
  vdFixture.close();
}
