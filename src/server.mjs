import { spawn } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createBraveSession } from "./brave-session.mjs";
import { sweepStaleTempDirs } from "./brave-download.mjs";
import { createCatalogService, parsePastedMediaUrl } from "./catalog.mjs";
import { createNativeFolderPicker } from "./folder-picker.mjs";
import { createMoviesCatalogService } from "./movies-catalog.mjs";
import { runMovieDownload } from "./movies-runner.mjs";
import { createQueue, applyPreBatchAction, seriesFolder, storePath } from "./queue.mjs";
import { startTheater } from "./theater/server.mjs";
import qrcode from "qrcode-generator";
import { downloadDir, prepareAnimeDownload, runDownload } from "./runner.mjs";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

// The desktop shell force-kills the engine 3 s after requesting shutdown, so
// the queue gets a bounded slice of that budget before stop() moves on.
export const SHUTDOWN_QUEUE_TIMEOUT_MS = 2000;
// Hard wall for the whole exit path: whatever is still hanging after this is
// abandoned so process.exit(0) always lands inside the shell's 3 s window.
export const SHUTDOWN_HARD_BUDGET_MS = 2500;

/**
 * Resolve when `promise` settles or when `timeoutMs` elapses, whichever comes
 * first. A stuck shutdown step must never block process exit (or the desktop
 * shell's 3 s grace period).
 */
export function settleWithin(promise, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    // Not unref()'d: the promise must still settle if nothing else keeps the
    // event loop alive (e.g. after the HTTP server has closed).
    const timer = setTimeout(finish, Math.max(0, timeoutMs));
    Promise.resolve(promise).then(finish, finish);
  });
}

const publicDir =
  process.env.EPISODE_DESK_PUBLIC_DIR ||
  fileURLToPath(new URL("../public/", import.meta.url));

function readPackageVersion() {
  try {
    return (
      JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version || "0.0.0"
    );
  } catch {
    return "0.0.0";
  }
}
const packageVersion = readPackageVersion();

// Upgrade #39: Firn Archive mark as an SVG favicon (celadon ridge on crust).
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none"><rect x="2.5" y="2.5" width="43" height="43" rx="4" fill="#F6F3EC" stroke="#18201D" stroke-width="2"/><path d="M6 6H42V24.5C34 21 26 28.5 17 26C12 24.6 8.8 25.5 6 27V6Z" fill="#18201D"/><rect x="18" y="11" width="12" height="7.5" rx="1" stroke="#F6F3EC" stroke-width="1.5"/><circle cx="35" cy="14.5" r="2.5" fill="#1F665E"/><path d="M8 32.5C16 29.5 26 35 40 30.5" stroke="#1F665E" stroke-width="1.6"/><path d="M8 37.5C18 35.2 28 39.2 40 36" stroke="#18201D" stroke-width="1.2" stroke-dasharray="2 2.2"/></svg>`;

/** Render a scannable QR code as a branded SVG (Firn ink on crust). */
function qrCodeSvg(text, { margin = 4, dark = "#18201d", light = "#f6f3ec" } = {}) {
  const qr = qrcode(0, "M");
  qr.addData(String(text));
  qr.make();
  const count = qr.getModuleCount();
  const size = count + margin * 2;
  let rects = "";
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) rects += `M${col + margin} ${row + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${size}" height="${size}" fill="${light}"/><path d="${rects}" fill="${dark}"/></svg>`;
}

function defaultSystemFileAction(mode, filePath) {
  const normalized = path.normalize(filePath);
  if (process.platform === "win32") {
    const args =
      mode === "reveal"
        ? [`/select,${path.win32.normalize(normalized)}`]
        : [path.win32.normalize(normalized)];
    const child = spawn("explorer.exe", args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return;
  }
  if (process.platform === "darwin") {
    const args = mode === "reveal" ? ["-R", normalized] : [normalized];
    const child = spawn("open", args, { detached: true, stdio: "ignore" });
    child.unref();
    return;
  }
  const target = mode === "reveal" ? path.dirname(normalized) : normalized;
  const child = spawn("xdg-open", [target], { detached: true, stdio: "ignore" });
  child.unref();
}

export function createDeskServer({
  port,
  run = runDownload,
  prepareRun = null,
  runMovie = runMovieDownload,
  folder = downloadDir,
  stateFile,
  site = "https://animepahe.pw/",
  moviesSite = "https://videodownloader.site/",
  braveSession = createBraveSession(),
  minFreeBytes,
  maxRetries,
  retryBaseDelayMs,
  stallTimeoutMs,
  ffmpegBin,
  onFileAction = defaultSystemFileAction,
  catalogCacheFile = stateFile ? path.join(path.dirname(stateFile), "catalog-cache.json") : null,
}) {
  const origins = new Set(
    ["localhost", "127.0.0.1"].map((h) => "http://" + h + ":" + port),
  );
  const sseClients = new Set();
  const controlToken = process.env.EPISODE_DESK_CONTROL_TOKEN || null;

  // Push the latest theater state to every open desk tab (PIN rotation,
  // session revoke, toggle, idle-lock changes) so popovers/QR never go stale.
  function broadcastTheaterState() {
    let line;
    try {
      line = serializeSseEvent("snapshot", {
        ...queue.snapshot(),
        interruptedCount: queue.interruptedCount(),
        theater: theater?.info() || null,
      });
    } catch {
      return;
    }
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) continue;
      try {
        client.write(line);
      } catch {}
    }
  }

  // Background staging for the next queued anime episode. Uses the real
  // prepareAnimeDownload by default; injectable for tests.
  const prepare = prepareRun ?? ((item, options) => prepareAnimeDownload(item, {
    ...options,
    site,
    braveSession,
    dashboardOrigins: origins,
    ...(stallTimeoutMs != null ? { stallTimeoutMs } : {}),
  }));

  const queue = createQueue({
    prepare: prepareRun === false ? null : prepare,
    run: (item, options) =>
      item.provider === "movies"
        ? runMovie(item, {
            ...options,
            site: moviesSite,
            braveSession,
            dashboardOrigins: origins,
            acceleration: options.acceleration ?? "balanced",
            ...(stallTimeoutMs != null ? { stallTimeoutMs } : {}),
            ...(ffmpegBin ? { ffmpegBin } : {}),
          })
        : run(item, {
            ...options,
            braveSession,
            dashboardOrigins: origins,
            ...(stallTimeoutMs != null ? { stallTimeoutMs } : {}),
          }),
    folder,
    stateFile,
    ...(minFreeBytes != null ? { minFreeBytes } : {}),
    ...(maxRetries != null ? { maxRetries } : {}),
    ...(retryBaseDelayMs != null ? { retryBaseDelayMs } : {}),
  });

  const catalog = createCatalogService({
    braveSession,
    site,
    dashboardOrigins: origins,
    ...(catalogCacheFile ? { cacheFile: catalogCacheFile } : {}),
  });
  const moviesCatalog = createMoviesCatalogService({
    braveSession,
    site: moviesSite,
    dashboardOrigins: origins,
    ...(catalogCacheFile ? { cacheFile: path.join(path.dirname(catalogCacheFile), "movies-cache.json") } : {}),
  });

  // Upgrade #71: reclaim orphaned staging/partial directories from hard kills.
  const tempSweepDone = sweepStaleTempDirs([folder]).catch(() => 0);

  // Upgrade #14: authenticated image proxy + in-memory disk thumbnail cache.
  const imageCacheDir = catalogCacheFile
    ? path.join(path.dirname(catalogCacheFile), "image-cache")
    : null;
  const imageMemCache = new Map();
  let imageMemBytes = 0;
  const IMAGE_MEM_MAX_BYTES = 64 * 1024 * 1024;
  const IMAGE_MEM_MAX_ENTRIES = 400;
  function imageMemSet(key, entry) {
    const prev = imageMemCache.get(key);
    if (prev) {
      imageMemBytes -= prev.bytes?.length || 0;
      imageMemCache.delete(key);
    }
    imageMemCache.set(key, entry);
    imageMemBytes += entry.bytes?.length || 0;
    // Byte-bounded LRU: one 12 MiB poster must not let 400 entries balloon to
    // gigabytes of RAM. Map insertion order doubles as recency order.
    while (
      imageMemCache.size > IMAGE_MEM_MAX_ENTRIES ||
      (imageMemBytes > IMAGE_MEM_MAX_BYTES && imageMemCache.size > 1)
    ) {
      const oldestKey = imageMemCache.keys().next().value;
      if (oldestKey === key) break;
      const oldest = imageMemCache.get(oldestKey);
      imageMemBytes -= oldest?.bytes?.length || 0;
      imageMemCache.delete(oldestKey);
    }
  }
  const imageInflight = new Map();
  // Negative cache so a dead poster does not re-hit the origin on every card.
  const imageMissCache = new Map();
  function pruneImageMisses() {
    if (imageMissCache.size <= 600) return;
    const cutoff = Date.now() - 60_000;
    for (const [k, v] of imageMissCache) {
      if (v.at < cutoff) imageMissCache.delete(k);
    }
    while (imageMissCache.size > 500) {
      const oldest = imageMissCache.keys().next().value;
      if (oldest === undefined) break;
      imageMissCache.delete(oldest);
    }
  }
  const IMAGE_MAX_BYTES = 12 * 1024 * 1024;
  // The proxy fetches arbitrary remote posters, so block loopback, private
  // ranges, link-local/metadata addresses and local hostnames (SSRF guard).
  function isAllowedImageUrl(raw) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      return false;
    }
    if (!/^https?:$/.test(u.protocol)) return false;
    if (u.username || u.password) return false;
    // The configured catalogue origins are trusted even when they are local
    // fixtures (tests run against 127.0.0.1). Everything else private is not.
    try {
      const trusted = new Set([
        new URL(site).origin,
        new URL(moviesSite).origin,
        ...(typeof catalog.getActiveSite === "function"
          ? [new URL(catalog.getActiveSite()).origin]
          : []),
      ]);
      if (trusted.has(u.origin)) return true;
    } catch {}
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
      return false;
    }
    if (/^(?:0\.|127\.|10\.|169\.254\.|192\.168\.)/.test(host)) return false;
    if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return false;
    if (/^\d+$/.test(host) || /^0x/i.test(host)) return false;
    return true;
  }
  function sniffImageType(bytes, fallback) {
    if (bytes.length >= 12 && bytes.readUInt32BE(0) === 0x89504e47) return "image/png";
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes.length >= 6 && bytes.subarray(0, 6).toString("ascii").startsWith("GIF8")) return "image/gif";
    if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
    if (/^image\//i.test(fallback || "")) return fallback;
    return null;
  }
  function sendImage(res, contentType, bytes) {
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=86400, immutable",
      "Content-Length": String(bytes.length),
    });
    return res.end(bytes);
  }
  async function fetchRemoteImage(targetUrl) {
    // Try plain server-side fetches first (fast, no browser); only fall back to
    // the authenticated catalogue tab when the CDN looks Cloudflare-challenged.
    let fetched = null;
    const targetHost = new URL(targetUrl).hostname.toLowerCase();
    const UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    // Some CDNs want the site Referer, others reject any hotlink Referer.
    // Run both header variants in parallel under one short deadline so dead
    // hosts fail fast instead of occupying a browser connection for 20s+.
    let siteReferer = new URL(targetUrl).origin + "/";
    if (/animepahe/i.test(targetHost) && typeof catalog.getActiveSite === "function") {
      try {
        siteReferer = catalog.getActiveSite();
      } catch {}
    }
    const headerVariants = [{ Referer: siteReferer }, {}];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2500);
    let challenged = false;
    try {
      await Promise.all(
        headerVariants.map(async (variant) => {
          if (ac.signal.aborted) return;
          try {
            const r = await fetch(targetUrl, {
              headers: {
                ...variant,
                "User-Agent": UA,
                Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
              },
              redirect: "follow",
              signal: ac.signal,
            });
            if (!r.ok) {
              await r.body?.cancel().catch(() => {});
              // 403/429/503 are the usual Cloudflare challenge signals; a
              // plain 404/410 means the image itself is gone.
              if (r.status === 403 || r.status === 429 || r.status === 503) challenged = true;
              return;
            }
            const declared = Number(r.headers.get("content-length") || 0);
            const ct = r.headers.get("content-type") || "";
            if (declared > IMAGE_MAX_BYTES) {
              await r.body?.cancel().catch(() => {});
              return;
            }
            if (/^text\/html/i.test(ct)) {
              await r.body?.cancel().catch(() => {});
              challenged = true;
              return;
            }
            if (/^(?:image\/|application\/octet-stream)/i.test(ct) || !ct) {
              const bytes = Buffer.from(await r.arrayBuffer());
              if (bytes.length > 0 && bytes.length <= IMAGE_MAX_BYTES) {
                const sniffed = sniffImageType(bytes, ct);
                if (sniffed) {
                  fetched = { contentType: sniffed, bytes };
                  ac.abort();
                }
              }
            } else {
              await r.body?.cancel().catch(() => {});
            }
          } catch {}
        }),
      );
    } finally {
      clearTimeout(timer);
    }
    if (!fetched && challenged && typeof catalog.fetchImageThroughTab === "function") {
      // AnimePahe images sit behind Cloudflare; the authenticated catalogue tab
      // has the cf_clearance cookie, so fetch through it when challenged.
      fetched = await catalog
        .fetchImageThroughTab(targetUrl, { signal: AbortSignal.timeout(3500) })
        .catch(() => null);
    }
    if (!fetched && challenged && typeof moviesCatalog.fetchImageThroughTab === "function") {
      fetched = await moviesCatalog
        .fetchImageThroughTab(targetUrl, { signal: AbortSignal.timeout(3500) })
        .catch(() => null);
    }
    if (!fetched?.bytes?.length || fetched.bytes.length > IMAGE_MAX_BYTES) return null;
    const contentType = sniffImageType(fetched.bytes, fetched.contentType);
    if (!contentType) return null;
    return { contentType, bytes: fetched.bytes };
  }
  async function serveProxiedImage(targetUrl, res, json) {
    if (!isAllowedImageUrl(targetUrl)) return json(400, { error: "Invalid image URL." });
    const key = createHash("sha1").update(targetUrl).digest("hex");
    const mem = imageMemCache.get(key);
    if (mem && Date.now() - mem.at < 24 * 3600_000) {
      imageMemSet(key, { ...mem, at: Date.now() });
      return sendImage(res, mem.contentType, mem.bytes);
    }
    const miss = imageMissCache.get(key);
    if (miss && Date.now() - miss.at < 5 * 60_000) {
      return json(404, { error: "Image unavailable." });
    }
    if (imageCacheDir) {
      try {
        const meta = JSON.parse(
          await readFile(path.join(imageCacheDir, key + ".json"), "utf8"),
        );
        const bytes = await readFile(path.join(imageCacheDir, key + ".bin"));
        if (bytes.length && meta?.contentType) {
          imageMemSet(key, { at: Date.now(), contentType: meta.contentType, bytes });
          return sendImage(res, meta.contentType, bytes);
        }
      } catch {}
    }
    // Coalesce concurrent requests for the same poster into one origin fetch.
    let pending = imageInflight.get(key);
    if (!pending) {
      pending = fetchRemoteImage(targetUrl).finally(() => {
        imageInflight.delete(key);
      });
      imageInflight.set(key, pending);
    }
    const fetched = await pending;
    if (!fetched) {
      imageMissCache.set(key, { at: Date.now() });
      pruneImageMisses();
      return json(404, { error: "Image unavailable." });
    }
    imageMemSet(key, { at: Date.now(), ...fetched });
    if (imageCacheDir) {
      try {
        await mkdir(imageCacheDir, { recursive: true });
        await writeFile(path.join(imageCacheDir, key + ".bin"), fetched.bytes);
        await writeFile(
          path.join(imageCacheDir, key + ".json"),
          JSON.stringify({ contentType: fetched.contentType, url: targetUrl }),
        );
      } catch {}
    }
    return sendImage(res, fetched.contentType, fetched.bytes);
  }

  // Upgrade #80: watchlist state lives in queue storage; a light poller checks
  // the airing home feed while the desk runs and queues newly aired episodes.
  const watchSeen = new Map();
  let watchTimer = null;
  let watchBusy = false;
  async function runWatchlistPass() {
    if (watchBusy) return;
    const list = queue.snapshot().watchlist || [];
    if (!list.length) return;
    watchBusy = true;
    try {
      const home = await catalog.getHome(1, {}).catch(() => null);
      const items = home?.items || [];
      for (const watch of list) {
        const key = watch.title.toLowerCase();
        const matching = items.filter((r) => r.animeTitle.toLowerCase() === key);
        if (!watchSeen.has(key)) {
          // Seed on first sight: everything already aired is "seen" so turning
          // the watchlist on never back-queues a whole season.
          const existing = new Set(
            (queue.snapshot().history || [])
              .filter((h) => h.title.toLowerCase() === key)
              .map((h) => `${h.season || 0}:${h.episode}`),
          );
          for (const rel of matching) existing.add(`0:${rel.episode}`);
          watchSeen.set(key, existing);
          continue;
        }
        const seen = watchSeen.get(key);
        for (const rel of matching) {
          const epKey = `0:${rel.episode}`;
          if (seen.has(epKey)) continue;
          seen.add(epKey);
          try {
            queue.add({
              provider: "anime",
              title: rel.animeTitle,
              episodes: String(rel.episode),
              quality: watch.quality,
              audio: watch.audio || "sub",
              fallback: true,
              catalogueUrl: rel.catalogueUrl,
              poster: rel.snapshot,
              episodeUrls: rel.playUrl ? { [String(rel.episode)]: rel.playUrl } : {},
            });
          } catch {}
        }
      }
    } finally {
      watchBusy = false;
    }
  }
  watchTimer = setInterval(() => {
    void runWatchlistPass();
  }, 10 * 60_000);
  watchTimer.unref?.();

  const mime = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".wasm": "application/wasm",
  };

  // Upgrade #7: static assets are read once, hashed, and pre-compressed.
  const staticAssets = new Map();
  const staticInflight = new Map();
  async function readStaticAsset(name) {
    if (staticAssets.has(name)) return staticAssets.get(name);
    if (staticInflight.has(name)) return staticInflight.get(name);
    const task = (async () => {
      let body;
      try {
        body = await readFile(path.join(publicDir, name));
      } catch {
        return null;
      }
      const etag = createHash("sha1").update(body).digest("hex").slice(0, 16);
      const compressible = /\.(html|js|css|svg|json|webmanifest)$/i.test(name);
      const entry = { body, etag, brotli: null, gzip: null };
      if (compressible && body.length > 1024) {
        const [br, gz] = await Promise.all([
          brotliAsync(body, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
          }).catch(() => null),
          gzipAsync(body, { level: 6 }).catch(() => null),
        ]);
        // Only keep a compressed copy when it actually wins.
        if (br && br.length < body.length) entry.brotli = br;
        if (gz && gz.length < body.length) entry.gzip = gz;
      }
      staticAssets.set(name, entry);
      return entry;
    })().finally(() => staticInflight.delete(name));
    staticInflight.set(name, task);
    return await task;
  }

  // Upgrade #59: native folder chooser. The persistent PowerShell helper is
  // kept warm from startup so the WinForms dialog opens instantly instead of
  // recompiling System.Windows.Forms on every click.
  const folderPicker = createNativeFolderPicker();
  async function pickFolder() {
    const libraryFolder = queue.snapshot().folder || folder;
    const initialPath =
      libraryFolder && existsSync(libraryFolder) ? libraryFolder : undefined;
    return await folderPicker.pick({
      description: "Choose a folder to allow in Firn Theater",
      initialPath,
    });
  }

  // Abort upstream catalog work when the browser tab disconnects (debounced
  // searches / closed tabs must not keep queued catalog-tab work alive).
  function signalFor(res, timeoutMs) {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", onClose);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    return {
      signal: controller.signal,
      done: () => {
        clearTimeout(timer);
        res.off("close", onClose);
      },
    };
  }
  const qualityProbeInflight = new Map();
  function probeQualitiesDeduped(session) {
    const existing = qualityProbeInflight.get(session);
    if (existing) return existing;
    const promise = catalog
      .probeSeriesQualities(session, { signal: AbortSignal.timeout(6000) })
      .finally(() => {
        if (qualityProbeInflight.get(session) === promise) {
          qualityProbeInflight.delete(session);
        }
      });
    qualityProbeInflight.set(session, promise);
    return promise;
  }

  function resolveKnownRecord(id) {
    if (!id || typeof id !== "string") return null;
    if (typeof queue.recordById === "function") return queue.recordById(id);
    const snap = queue.snapshot();
    return (
      snap.history.find((entry) => entry.id === id) ||
      snap.items.find((entry) => entry.id === id && entry.file?.path) ||
      null
    );
  }

  // Queue events (progress especially) fan out to every open tab with the
  // same payload object; serialize once per payload instead of per client.
  const sseSerialized = new WeakMap();
  function serializeSseEvent(eventName, payload) {
    if (payload && typeof payload === "object") {
      let byName = sseSerialized.get(payload);
      if (!byName) {
        byName = new Map();
        sseSerialized.set(payload, byName);
      }
      const hit = byName.get(eventName);
      if (hit !== undefined) return hit;
      const line = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
      byName.set(eventName, line);
      return line;
    }
    return `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  }

  const server = http.createServer(async (req, res) => {
    const json = (code, data) => {
      const payload = JSON.stringify(data);
      const accept = String(req.headers["accept-encoding"] || "");
      const gzipAllowed =
        accept.includes("gzip") && !/gzip\s*;\s*q\s*=\s*0(?:\.0*)?(?:\s*[,;]|$)/i.test(accept);
      // State/catalog payloads can be large; gzip cuts LAN transfer sharply.
      // Compress off the event loop so SSE and downloads never stall.
      if (payload.length > 1024 && gzipAllowed) {
        gzipAsync(payload, { level: 4 })
          .then((gz) => {
            if (res.writableEnded || res.destroyed) return;
            res.writeHead(code, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
              "Content-Encoding": "gzip",
              Vary: "Accept-Encoding",
              "Content-Length": String(gz.length),
            });
            res.end(gz);
          })
          .catch(() => {
            if (res.writableEnded || res.destroyed) return;
            res.writeHead(code, {
              "Content-Type": "application/json",
              "Cache-Control": "no-store",
              Vary: "Accept-Encoding",
            });
            res.end(payload);
          });
        return;
      }
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        Vary: "Accept-Encoding",
      });
      return res.end(payload);
    };
    try {
      const origin = "http://" + req.headers.host;
      if (!origins.has(origin))
        return json(403, { error: "Open the app using its local address." });
      const url = new URL(req.url, origin);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        // `ipc:` / http://ipc.localhost let the desktop webview use Tauri's
        // custom-protocol IPC instead of logging a CSP violation and falling
        // back to postMessage; plain browsers never contact them.
        "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost; style-src 'self' 'unsafe-inline'; img-src 'self' https: http: data: blob:; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );

      if (req.method === "GET" && url.pathname === "/api/health") {
        return json(200, {
          ok: true,
          app: "episode-desk",
          version: packageVersion,
          pid: process.pid,
          port,
        });
      }

      // Desktop shell control endpoint: only enabled when the Tauri shell
      // passes a random token via env. Requires the local Origin header and
      // a timing-safe token match.
      if (req.method === "POST" && url.pathname === "/api/shutdown") {
        if (!controlToken) return json(404, { error: "Not found." });
        if (req.headers.origin !== origin)
          return json(403, { error: "Use the local Episode Desk tab." });
        const provided = Buffer.from(String(req.headers["x-desk-token"] || ""), "utf8");
        const expected = Buffer.from(controlToken, "utf8");
        if (
          provided.length !== expected.length ||
          !timingSafeEqual(provided, expected)
        ) {
          return json(403, { error: "Invalid control token." });
        }
        res.once("finish", () => {
          setImmediate(() => {
            const hardStop = new Promise((resolve) =>
              setTimeout(resolve, SHUTDOWN_HARD_BUDGET_MS),
            );
            Promise.race([Promise.resolve(stop()).catch(() => {}), hardStop]).finally(
              () => process.exit(0),
            );
          });
        });
        return json(200, { ok: true });
      }

      if (req.method === "GET" && url.pathname === "/api/state") {
        return json(200, {
          ...queue.snapshot(),
          interruptedCount: queue.interruptedCount(),
          theater: theater?.info() || null,
        });
      }

      // Upgrade #15: on-demand state refresh for drawers, so the client does
      // not need to poll every 3.5s while SSE is open.
      if (req.method === "POST" && url.pathname === "/api/state/refresh") {
        if (req.headers.origin !== origin)
          return json(403, { error: "Use the local Episode Desk tab." });
        return json(200, {
          ...queue.snapshot(),
          interruptedCount: queue.interruptedCount(),
          theater: theater?.info() || null,
        });
      }

      // Upgrade #3: Real-time SSE stream for instant state & live byte/speed/ETA progress
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders?.();

        const sendEvent = (eventName, payload) => {
          if (res.writableEnded || res.destroyed) return;
          res.write(serializeSseEvent(eventName, payload));
        };

        sendEvent("snapshot", { ...queue.snapshot(), theater: theater?.info() || null });
        const unsubscribe = queue.subscribe((eventName, payload) => {
          sendEvent(
            eventName,
            eventName === "snapshot"
              ? { ...payload, theater: theater?.info() || null }
              : payload,
          );
        });
        const keepAlive = setInterval(() => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(": keepalive\n\n");
          }
        }, 20000);

        sseClients.add(res);
        const cleanup = () => {
          clearInterval(keepAlive);
          unsubscribe();
          sseClients.delete(res);
        };
        req.on("close", cleanup);
        res.on("close", cleanup);
        return;
      }

      // Upgrade #14: authenticated image proxy + disk thumbnail cache.
      if (req.method === "GET" && url.pathname === "/api/image") {
        const target = url.searchParams.get("url") || "";
        return await serveProxiedImage(target, res, json);
      }

      // Upgrade #64: smart URL paste — resolve a pasted AnimePahe or
      // VideoDownloader URL into an openable session / query.
      if (req.method === "GET" && url.pathname === "/api/resolve-url") {
        const raw = url.searchParams.get("url") || "";
        const parsed = parsePastedMediaUrl(raw);
        if (!parsed) return json(200, { matched: false });
        if (parsed.provider === "anime") {
          return json(200, {
            matched: true,
            provider: "anime",
            session: parsed.session,
            playUrl: parsed.playUrl || null,
          });
        }
        return json(200, {
          matched: true,
          provider: "movies",
          query: parsed.query || "",
          detailPath: parsed.detailPath || "",
        });
      }

      // Upgrade #79: instant typeahead suggestions for the Movies & Series rail.
      if (req.method === "GET" && url.pathname === "/api/movies/suggest") {
        const q = (url.searchParams.get("q") || "").trim();
        try {
          return json(200, await moviesCatalog.suggest(q));
        } catch {
          return json(200, { items: [] });
        }
      }

      // Upgrade #60: browser connection status + inspect URL + detected browsers.
      if (req.method === "GET" && url.pathname === "/api/brave/status") {
        try {
          const status =
            typeof braveSession.getStatus === "function"
              ? await braveSession.getStatus({ autoConnect: url.searchParams.get("auto") === "1" })
              : { connected: false };
          return json(200, status);
        } catch (err) {
          return json(200, {
            connected: false,
            inspectUrl: "brave://inspect/#remote-debugging",
            error: err?.message || "Status unavailable.",
          });
        }
      }

      // Upgrade #10: Unified cross-provider search (AnimePahe + Movies & Series in parallel)
      if (req.method === "GET" && url.pathname === "/api/search/unified") {
        const q = (url.searchParams.get("q") || "").trim();
        const page = Math.max(1, Number(url.searchParams.get("page") || 1));
        if (!q) {
          return json(200, {
            anime: [],
            movies: [],
            page: 1,
            hasMoreMovies: false,
            animeError: null,
            moviesError: null,
          });
        }
        const { signal: unifiedSignal, done: unifiedDone } = signalFor(res, 35000);
        const [animeRes, moviesRes] = await Promise.allSettled([
          page === 1 ? catalog.search(q, { signal: unifiedSignal }) : Promise.resolve({ items: [] }),
          moviesCatalog.search(q, { page, signal: unifiedSignal }),
        ]).finally(unifiedDone);

        if (
          animeRes.status === "rejected" &&
          moviesRes.status === "rejected"
        ) {
          const primaryErr = moviesRes.reason || animeRes.reason;
          return json(503, {
            error: primaryErr?.message || "Could not search catalogs right now.",
            code: primaryErr?.code || "SEARCH_ERROR",
          });
        }

        return json(200, {
          anime: animeRes.status === "fulfilled" ? animeRes.value.items || [] : [],
          movies:
            moviesRes.status === "fulfilled" ? moviesRes.value.items || [] : [],
          page,
          hasMoreMovies:
            moviesRes.status === "fulfilled"
              ? Boolean(moviesRes.value.hasMore)
              : false,
          animeError:
            animeRes.status === "rejected"
              ? animeRes.reason?.message || "Anime search unavailable."
              : null,
          moviesError:
            moviesRes.status === "rejected"
              ? moviesRes.reason?.message || "Movies search unavailable."
              : null,
        });
      }

      // Upgrade #13: Warm disk cache feed, so a cold start renders the grids
      // instantly while a background refresh runs. (Handled inside the
      // /api/catalog/ prefix below; kept here as a comment for history.)
      if (req.method === "GET" && url.pathname.startsWith("/api/catalog/")) {
        if (url.pathname === "/api/catalog/warm") {
          const [home, moviesHome] = await Promise.all([
            catalog.getHome(1, {}).catch(() => null),
            moviesCatalog.getHome(1, {}).catch(() => null),
          ]);
          return json(200, { home, moviesHome });
        }
        const dashboardTab = url.searchParams.get("tab") || undefined;
        const force = url.searchParams.get("force") === "1";
        const { signal: reqSignal, done: reqDone } = signalFor(res, 35000);
        try {
          if (url.pathname === "/api/catalog/home") {
            const page = Number(url.searchParams.get("page") || 1);
            return json(200, await catalog.getHome(page, { dashboardTab, force, signal: reqSignal }));
          }
          if (url.pathname === "/api/catalog/search") {
            const q = url.searchParams.get("q") || "";
            return json(200, await catalog.search(q, { dashboardTab, signal: reqSignal }));
          }
          if (url.pathname === "/api/catalog/anime") {
            const session = url.searchParams.get("session") || "";
            const series = await catalog.getSeries(session, { dashboardTab, force, signal: reqSignal });
            // Probe the first episode's download menu so the page can disable
            // qualities the site does not offer. A failed probe leaves every
            // quality enabled (availableQualities stays null).
            let availableQualities = null;
            if (typeof catalog.probeSeriesQualities === "function") {
              try {
                const probed = await probeQualitiesDeduped(session);
                availableQualities = probed?.available || null;
              } catch {}
            }
            return json(200, { ...series, availableQualities });
          }
          return json(404, { error: "Catalog endpoint not found." });
        } catch (err) {
          return json(503, {
            error: err.message || "Could not reach AnimePahe.",
            code: err.code || "CATALOG_ERROR",
          });
        } finally {
          reqDone();
        }
      }

      if (req.method === "GET" && url.pathname.startsWith("/api/movies/")) {
        const dashboardTab = url.searchParams.get("tab") || undefined;
        const force = url.searchParams.get("force") === "1";
        const { signal: reqSignal, done: reqDone } = signalFor(res, 40000);
        try {
          if (url.pathname === "/api/movies/home") {
            const page = Number(url.searchParams.get("page") || 1);
            return json(
              200,
              await moviesCatalog.getHome(page, { dashboardTab, force, signal: reqSignal }),
            );
          }
          if (url.pathname === "/api/movies/search") {
            const q = url.searchParams.get("q") || "";
            const page = Number(url.searchParams.get("page") || 1);
            return json(
              200,
              await moviesCatalog.search(q, { page, dashboardTab, force, signal: reqSignal }),
            );
          }
          if (url.pathname === "/api/movies/item") {
            const session = url.searchParams.get("session") || "";
            const season = Number(url.searchParams.get("season") || 0) || 0;
            return json(
              200,
              await moviesCatalog.getSeries(session, {
                dashboardTab,
                force,
                signal: reqSignal,
                ...(season > 0 ? { season } : {}),
              }),
            );
          }
          return json(404, { error: "Movies endpoint not found." });
        } catch (err) {
          return json(503, {
            error: err.message || "Could not reach VideoDownloader.",
            code: err.code || "CATALOG_ERROR",
          });
        } finally {
          reqDone();
        }
      }

      if (req.method === "POST") {
        const importRoute = /^\/api\/import\/([a-f0-9-]+)$/.exec(url.pathname);
        if (importRoute) {
          if (
            req.headers.origin !== origin ||
            req.headers["content-type"] !== "application/octet-stream"
          )
            return json(403, {
              error: "Choose a file from the local Episode Desk tab.",
            });
          try {
            await queue.importVideo(importRoute[1], req);
            return json(200, queue.snapshot());
          } catch (err) {
            return json(400, { error: err.message });
          }
        }
        if (
          req.headers.origin !== origin ||
          req.headers["content-type"] !== "application/json"
        )
          return json(403, { error: "Use the local Episode Desk tab." });
        let body = "";
        for await (const piece of req) {
          if (body.length + piece.length > 262144)
            return json(413, { error: "Request is too large." });
          body += piece;
        }
        const data = JSON.parse(body || "{}");
        try {
          if (url.pathname === "/api/jobs") {
            const added = queue.add(data);
            return json(202, { added, ...queue.snapshot() });
          }
          if (url.pathname === "/api/queue" || url.pathname === "/api/cancel") {
            queue.action(
              url.pathname === "/api/cancel"
                ? { op: "cancel", id: data.id }
                : data,
            );
            return json(200, queue.snapshot());
          }
          // Upgrade #73: open a series folder (or the library root) in Explorer.
          if (url.pathname === "/api/files/open-folder") {
            const root = path.resolve(queue.snapshot().folder || folder || "");
            let target;
            if (data.title) {
              // Compute the folder from the title the same way the queue does
              // (colon/illegal-char sanitization, season suffix stripping).
              const label = seriesFolder(String(data.title), {
                season: Number(data.season) || 0,
                isMovie: Boolean(data.isMovie),
              });
              target = path.join(
                root,
                label,
                !data.isMovie && Number(data.season) > 0 ? `Season ${Number(data.season)}` : "",
              );
            } else if (data.folder) {
              // Accept absolute paths inside the root and root-relative names.
              const rawFolder = String(data.folder);
              const candidate = path.isAbsolute(rawFolder)
                ? path.resolve(rawFolder)
                : path.resolve(root, rawFolder);
              // Only ever open directories that live inside the library root.
              const rel = path.relative(root, candidate);
              if (rel.startsWith("..") || path.isAbsolute(rel)) {
                return json(403, { error: "That folder is outside the library." });
              }
              target = candidate;
            } else if (data.id) {
              const record = resolveKnownRecord(data.id);
              if (!record?.file?.path) {
                return json(404, { error: "File record not found." });
              }
              target = path.dirname(record.file.path);
            } else {
              target = root;
            }
            if (!existsSync(target)) {
              return json(404, { error: "That folder does not exist yet." });
            }
            await onFileAction("open", target, null);
            return json(200, { ok: true, path: target });
          }
          // Upgrade #84: write a gapless .m3u8 playlist for a multi-episode
          // series folder (explicit user action from the queue/library).
          if (url.pathname === "/api/library/playlist") {
            const dirPath = path.resolve(String(data.folder || ""));
            const root = path.resolve(queue.snapshot().folder || folder || "");
            const rel = path.relative(root, dirPath);
            if (!data.folder || rel.startsWith("..") || path.isAbsolute(rel)) {
              return json(403, { error: "That folder is outside the library." });
            }
            const entries = await readdir(dirPath).catch(() => []);
            const media = entries
              .filter((f) => /\.(mp4|mkv|webm)$/i.test(f) && !f.startsWith("."))
              .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            if (media.length < 2) {
              return json(400, { error: "Need at least two episodes for a playlist." });
            }
            const playlistName = `${path.basename(dirPath)}.m3u8`;
            const lines = ["#EXTM3U", "#EXT-X-VERSION:3", "#EXT-X-PLAYLIST-TYPE:VOD"];
            for (const file of media) {
              lines.push(`#EXTINF:-1,${file.replace(/\.[^.]+$/, "")}`);
              lines.push(encodeURI(file));
            }
            lines.push("#EXT-X-ENDLIST");
            const outPath = path.join(dirPath, playlistName);
            await writeFile(outPath, lines.join("\n") + "\n", "utf8");
            return json(200, { ok: true, path: outPath, count: media.length });
          }
          // Opt-in local Wi-Fi theater mode (LAN listener + PIN).
          if (url.pathname === "/api/theater/toggle") {
            await withTheaterOp(async () => {
              if (!theater) {
                if (data.enable) theater = await startTheaterServer();
              } else if (data.enable === false) {
                await stopTheaterServer();
              }
            });
            broadcastTheaterState();
            return json(200, {
              ...queue.snapshot(),
              interruptedCount: queue.interruptedCount(),
              theater: theater?.info() || null,
            });
          }
          // Rotate the 4-digit PIN; devices that already entered the old PIN
          // keep their session, new devices need the new code.
          if (url.pathname === "/api/theater/pin") {
            if (!theater) return json(400, { error: "Turn on Wi-Fi theater first." });
            theater.regeneratePin();
            broadcastTheaterState();
            return json(200, {
              ...queue.snapshot(),
              interruptedCount: queue.interruptedCount(),
              theater: theater?.info() || null,
            });
          }
          // Desk-side session management for Wi-Fi theater: list lives in
          // theater.info().sessions; this revokes one device by its public id.
          if (url.pathname === "/api/theater/sessions/revoke") {
            if (!theater) return json(400, { error: "Turn on Wi-Fi theater first." });
            const id = typeof data?.id === "string" ? data.id : "";
            if (!id) return json(400, { error: "Send a session id." });
            const revoked = theater.revokeSession(id);
            broadcastTheaterState();
            return json(200, {
              ...queue.snapshot(),
              interruptedCount: queue.interruptedCount(),
              theater: theater?.info() || null,
              revoked,
            });
          }
          // Upgrade #75: "Clean up watched" — delete watched files from disk.
          if (url.pathname === "/api/library/cleanup-watched") {
            queue.action({ op: "cleanup-watched" });
            return json(200, queue.snapshot());
          }
          if (url.pathname === "/api/preferences") {
            const next = queue.preferences(data);
            if (theater) {
              // Idle-lock minutes live in prefs; notify open desk tabs too.
              setTimeout(broadcastTheaterState, 0);
            }
            // Upgrade #81: the bandwidth cap lives on the session, so push it
            // through as soon as the preference lands rather than at job start.
            if (
              next &&
              typeof next.speedLimit === "number" &&
              typeof braveSession.setSpeedLimit === "function"
            ) {
              braveSession.setSpeedLimit(next.speedLimit);
            }
            return json(200, queue.snapshot());
          }
          // Upgrade #65: import files already sitting in the library folder.
          if (url.pathname === "/api/library/scan") {
            return json(200, {
              ...(await queue.scanExistingFolder()),
              ...queue.snapshot(),
            });
          }
          // Upgrade #68: one-click recovery for a batch killed by a restart.
          if (url.pathname === "/api/queue/resume-interrupted") {
            return json(200, {
              ...queue.resumeInterrupted(),
              ...queue.snapshot(),
            });
          }
          // Upgrade #59: native Windows folder picker.
          if (url.pathname === "/api/system/pick-folder") {
            try {
              const picked = await pickFolder();
              return json(200, { folder: picked || null });
            } catch (err) {
              return json(400, {
                error: err?.message || "Could not open the folder chooser.",
              });
            }
          }
          // Re-warm the persistent picker helper if it ever exited.
          if (url.pathname === "/api/system/picker/warm") {
            void folderPicker.warm().catch(() => {});
            return json(200, { ok: true });
          }
          // Upgrade #5: Explicit Brave launch & verification tab focus helpers
          if (url.pathname === "/api/brave/focus") {
            if (typeof braveSession.focusWorkTab !== "function") {
              throw Error("Verification tab focus is not supported in this session.");
            }
            const result = await braveSession.focusWorkTab({
              prefer: data.prefer || "download",
            });
            return json(200, result);
          }
          if (url.pathname === "/api/brave/launch") {
            if (typeof braveSession.launchBrave !== "function") {
              throw Error("Brave launch helper is not available.");
            }
            const result = await braveSession.launchBrave();
            return json(200, result);
          }
          // Upgrade #8: Reveal in Explorer & Open in Default Player
          if (
            url.pathname === "/api/files/reveal" ||
            url.pathname === "/api/files/open"
          ) {
            const record = resolveKnownRecord(data.id);
            if (!record?.file?.path) {
              return json(404, { error: "File record not found." });
            }
            if (!existsSync(record.file.path)) {
              return json(404, {
                error: "File was moved or deleted from its folder.",
                fileMissing: true,
              });
            }
            const mode = url.pathname.endsWith("/reveal") ? "reveal" : "open";
            await onFileAction(mode, record.file.path, record);
            return json(200, { ok: true, mode, path: record.file.path });
          }
        } catch (err) {
          return json(400, { error: err.message });
        }
      }

      // Upgrade #77: Range-capable media so previews and players can seek.
      const mediaRoute = /^\/files\/([a-f0-9-]+)\/media$/.exec(url.pathname);
      if (req.method === "GET" && mediaRoute) {
        const record = resolveKnownRecord(mediaRoute[1]);
        const info = record?.file?.path
          ? await stat(record.file.path).catch(() => null)
          : null;
        if (!info || !info.isFile())
          return json(404, { error: "File not available in this session." });
        const range = req.headers.range;
        const type =
          path.extname(record.file.path).toLowerCase() === ".mkv"
            ? "video/x-matroska"
            : "video/mp4";
        const streamOpts = { highWaterMark: 512 * 1024 };
        if (range) {
          const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
          if (!m) {
            res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
            return res.end();
          }
          const start = m[1] ? Number(m[1]) : Math.max(0, info.size - Number(m[2] || 0));
          const end = m[2] && m[1] ? Math.min(Number(m[2]), info.size - 1) : info.size - 1;
          if (start > end || start >= info.size) {
            res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
            return res.end();
          }
          res.writeHead(206, {
            "Content-Type": type,
            "Accept-Ranges": "bytes",
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${info.size}`,
          });
          const stream = createReadStream(record.file.path, { ...streamOpts, start, end });
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          return stream.pipe(res);
        }
        res.writeHead(200, {
          "Content-Type": type,
          "Accept-Ranges": "bytes",
          "Content-Length": String(info.size),
        });
        const stream = createReadStream(record.file.path, streamOpts);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        return stream.pipe(res);
      }

      if (req.method === "GET" && url.pathname.startsWith("/files/sub/")) {
        const rest = url.pathname.slice("/files/sub/".length);
        const [targetId, idxPart] = rest.split("/");
        const item = resolveKnownRecord(targetId);
        const subIdx = idxPart ? Math.max(0, Number(idxPart) || 0) : 0;
        const subEntry =
          (Array.isArray(item?.file?.subtitles) && item.file.subtitles[subIdx]) ||
          item?.file?.subtitle ||
          null;
        if (!subEntry?.path)
          return json(404, {
            error: "Subtitle file not available in this session.",
          });
        const info = await stat(subEntry.path);
        // Upgrade #77: inline text/x-subrip for the in-browser theater preview
        // (the ?inline=1 flag); downloads stay as attachments.
        if (url.searchParams.get("inline") === "1") {
          let text = (await readFile(subEntry.path, "utf8")).replace(/^\uFEFF/, "");
          // <track> only renders WebVTT; convert sidecar SRT on the fly.
          if (!/^\s*WEBVTT/.test(text)) {
            text =
              "WEBVTT\n\n" +
              text
                .replace(/\r\n/g, "\n")
                .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
          }
          res.writeHead(200, {
            "Content-Type": "text/vtt; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Length": Buffer.byteLength(text, "utf8"),
          });
          return res.end(text);
        }
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": info.size,
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(subEntry.filename).replace(/'/g, "%27"),
        });
        const stream = createReadStream(subEntry.path);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        return stream.pipe(res);
      }

      if (req.method === "GET" && url.pathname.startsWith("/files/")) {
        const targetId = url.pathname.slice("/files/".length);
        const item = resolveKnownRecord(targetId);
        if (!item?.file?.path)
          return json(404, { error: "File not available in this session." });
        const info = await stat(item.file.path);
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": info.size,
          "Content-Disposition":
            "attachment; filename*=UTF-8''" +
            encodeURIComponent(item.file.filename).replace(/'/g, "%27"),
        });
        const stream = createReadStream(item.file.path);
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        return stream.pipe(res);
      }

      // Upgrade #39: Serve the Firn mark as the tab icon (and keep old
      // /favicon.ico links from 404-ing). Real files come from public/.
      if (
        req.method === "GET" &&
        (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico")
      ) {
        let iconBody = null;
        try {
          const iconAsset = await readStaticAsset(url.pathname.slice(1));
          iconBody = iconAsset?.body || null;
        } catch {}
        const icoFile = url.pathname === "/favicon.ico";
        res.writeHead(200, {
          "Content-Type": icoFile && iconBody ? "image/x-icon" : "image/svg+xml",
          "Cache-Control": "public, max-age=86400",
        });
        return res.end(iconBody || FAVICON_SVG);
      }

      // Pairing QR for the Settings theater card: encodes the LAN URL with
      // the PIN embedded, so scanning a phone signs straight in. Local desk
      // origin only (the server already rejects foreign Host/Origin).
      if (req.method === "GET" && url.pathname === "/api/theater/qr.svg") {
        if (!theater?.info?.().active) {
          return json(404, { error: "Turn on Wi-Fi theater first." });
        }
        const info = theater.info();
        const svg = qrCodeSvg(info.lanUrl || info.url || "");
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "no-store",
        });
        return res.end(svg);
      }

      const name = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const type = mime[path.extname(name)];
      if (req.method === "GET" && type && /^(?:icons\/)?[a-zA-Z0-9_.-]+$/.test(name)) {
        // Upgrade #7: in-memory cache + ETag/304 + Brotli/Gzip. desk.js drops
        // from ~311 KB to ~88 KB and reloads hit memory instead of disk.
        const asset = await readStaticAsset(name);
        if (!asset) return json(404, { error: "Page not found." });
        const etag = `"${asset.etag}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag });
          return res.end();
        }
        const accept = String(req.headers["accept-encoding"] || "");
        const compressible = /^(text\/|application\/json|image\/svg)/.test(type);
        let body = asset.body;
        let contentEncoding = null;
        if (compressible) {
          if (accept.includes("br") && asset.brotli) {
            body = asset.brotli;
            contentEncoding = "br";
          } else if (accept.includes("gzip") && asset.gzip) {
            body = asset.gzip;
            contentEncoding = "gzip";
          }
        }
        res.writeHead(200, {
          "Content-Type": type,
          ETag: etag,
          "Cache-Control": "public, max-age=0, must-revalidate",
          ...(contentEncoding
            ? {
                "Content-Encoding": contentEncoding,
                Vary: "Accept-Encoding",
              }
            : {}),
          "Content-Length": String(body.length),
        });
        return res.end(body);
      }
      return json(404, { error: "Page not found." });
    } catch (err) {
      return json(err.code === "ENOENT" ? 404 : 400, {
        error:
          err.code === "ENOENT"
            ? "File not found."
            : "The request could not be completed.",
      });
    }
  });

  // Opt-in LAN theater server. Only bound when the user turns it on in
  // Settings; serves the Firn Theater app + PIN-gated media over the home
  // network. Off by default so nothing listens on the LAN.
  let theater = null;
  // Serialize enable/disable so two racing toggles can never orphan a listener.
  let theaterOpChain = Promise.resolve();
  function withTheaterOp(task) {
    const run = theaterOpChain.then(task, task);
    theaterOpChain = run.catch(() => {});
    return run;
  }
  async function startTheaterServer() {
    const prefs = queue.snapshot().preferences || {};
    return await startTheater({
      getPrefs: () => (typeof queue.currentPreferences === "function" ? queue.currentPreferences() : queue.snapshot().preferences),
      getLibraryFolder: () =>
        typeof queue.libraryFolder === "function" ? queue.libraryFolder() : queue.snapshot().folder,
      setPrefs: (patch) => queue.preferences(patch),
      cacheDir: catalogCacheFile ? path.dirname(catalogCacheFile) : null,
      port: Number(prefs.theaterPort) || 0,
    });
  }
  async function stopTheaterServer() {
    if (!theater) return;
    const t = theater;
    theater = null;
    await t.close();
  }
  server.once("close", () => {
    void folderPicker.dispose();
  });
  // Warm only once the HTTP server actually listens, so a failed startup
  // (e.g. EADDRINUSE) never leaves a PowerShell helper keeping Node alive.
  server.once("listening", () => {
    void folderPicker.warm().catch(() => {});
    // Warm the static shell cache/compression after listening so the first
    // page load never waits on cold Brotli/Gzip work.
    void Promise.allSettled(
      ["index.html", "desk.js", "desk.css"].map((name) => readStaticAsset(name)),
    );
  });

  async function stop() {
    for (const client of sseClients) {
      client.destroy();
    }
    sseClients.clear();
    if (watchTimer) clearInterval(watchTimer);
    await stopTheaterServer();
    await folderPicker.dispose();
    await tempSweepDone;
    const closed = new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    // An in-flight download may take a while to observe its abort; never let
    // that stall the desktop shell's 3 s exit budget.
    await settleWithin(queue.stop(), SHUTDOWN_QUEUE_TIMEOUT_MS);
    await settleWithin(catalog.close(), 1000);
    await settleWithin(moviesCatalog.close(), 1000);
    await settleWithin(braveSession.disconnect(), 1000);
    await settleWithin(closed, 1000);
  }

  return { server, stop };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const port = Number(process.env.PORT || 4317);
  const { server, stop } = createDeskServer({ port, stateFile: storePath });
  server.on("error", (err) => {
    console.error(
      err.code === "EADDRINUSE"
        ? "Port " +
            port +
            " is already in use. Open the existing app or choose another PORT."
        : err.message,
    );
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log("Episode Desk is ready. Open http://127.0.0.1:" + port),
  );
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const hardStop = new Promise((resolve) =>
      setTimeout(resolve, SHUTDOWN_HARD_BUDGET_MS),
    );
    Promise.race([Promise.resolve(stop()).catch(() => {}), hardStop]).finally(
      () => process.exit(0),
    );
  };
  const parentPid = Number(process.env.EPISODE_DESK_PARENT_PID || 0);
  if (Number.isInteger(parentPid) && parentPid > 0) {
    const parentTimer = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch {
        clearInterval(parentTimer);
        shutdown();
      }
    }, 2000);
    parentTimer.unref?.();
    process.stdin.resume();
    process.stdin.on("end", shutdown);
    process.stdin.on("close", shutdown);
    process.stdin.on("error", () => {});
  }
  for (const event of ["SIGTERM", "SIGINT"]) process.once(event, shutdown);
}
