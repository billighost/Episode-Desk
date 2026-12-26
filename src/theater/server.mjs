// Firn Theater — opt-in LAN server.
//
// Listens only while the user enables the feature. Serves a self-contained
// UI from src/theater/ plus a small PIN-gated JSON + media API. Access is
// scoped to the roots produced by files.buildRoots(): the Episode Desk
// library, any user-approved folders (recursively), or everything on the PC.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { brotliCompress, constants, gzip } from "node:zlib";
import { promisify } from "node:util";
import { detectFfmpeg } from "../save-video.mjs";
import {
  effectiveTheaterAppearance,
  sanitizeAppearanceMap,
  sanitizeTheaterAppearance,
} from "../queue.mjs";
import {
  buildRoots,
  classifyFile,
  collectFolderFiles,
  createReadStream,
  extOf,
  folderPreviews,
  getThumbnail,
  languageLabel,
  listDirectory,
  listSubtitles,
  mimeOf,
  publicRoot,
  resolveTarget,
  runFfmpeg,
  scanMedia,
  toVtt,
} from "./files.mjs";
import { streamZip } from "./zip.mjs";

const THEATER_DIR =
  process.env.EPISODE_DESK_THEATER_DIR ||
  path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR =
  process.env.EPISODE_DESK_PUBLIC_DIR ||
  path.resolve(THEATER_DIR, "..", "..", "public");
const PDFJS_DIR =
  process.env.EPISODE_DESK_PDFJS_DIR ||
  path.resolve(THEATER_DIR, "..", "..", "node_modules", "pdfjs-dist");
const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const COOKIE_NAME = "firn_theater";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const LOCK_MS = 30 * 1000;
const DEFAULT_IDLE_LOCK_MIN = 30;
const IDLE_LOCK_OPTIONS = new Set([0, 15, 30, 60]);

const STATIC_MIME = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".pfb": "application/octet-stream",
  ".bcmap": "application/octet-stream",
  ".bin": "application/octet-stream",
};

const FALLBACK_FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none"><rect x="2.5" y="2.5" width="43" height="43" rx="4" fill="#F6F3EC" stroke="#18201D" stroke-width="2"/><path d="M6 6H42V24.5C34 21 26 28.5 17 26C12 24.6 8.8 25.5 6 27V6Z" fill="#18201D"/><rect x="18" y="11" width="12" height="7.5" rx="1" stroke="#F6F3EC" stroke-width="1.5"/><circle cx="35" cy="14.5" r="2.5" fill="#1F665E"/><path d="M8 32.5C16 29.5 26 35 40 30.5" stroke="#1F665E" stroke-width="1.6"/><path d="M8 37.5C18 35.2 28 39.2 40 36" stroke="#18201D" stroke-width="1.2" stroke-dasharray="2 2.2"/></svg>`;

const FALLBACK_MANIFEST = {
  name: "Firn Theater",
  short_name: "Theater",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#eae5dc",
  theme_color: "#eae5dc",
};

const FALLBACK_SW = `self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(self.clients.claim()));`;

function randomPin() {
  return String(randomInt(1000, 10000));
}

function pinEquals(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      out[key] = rawValue;
    }
  }
  return out;
}

function lanAddress() {
  const nets = osNetworkInterfacesSafe();
  const candidates = [];
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) candidates.push(net.address);
    }
  }
  // Prefer ordinary home-LAN ranges (192.168.x / 10.x / 172.16-31.x).
  return (
    candidates.find((a) => /^(192\.168\.|10\.)/.test(a)) ||
    candidates.find((a) => /^172\.(1[6-9]|2\d|3[01])\./.test(a)) ||
    candidates[0] ||
    "127.0.0.1"
  );
}

function osNetworkInterfacesSafe() {
  try {
    return os.networkInterfaces();
  } catch {
    return {};
  }
}

/** Best-effort human label for a session's User-Agent string. */
export function deviceLabel(userAgent) {
  const ua = String(userAgent || "");
  if (!ua.trim()) return "Unknown device";
  let osName = "";
  if (/iPhone|iPod/i.test(ua)) osName = "iPhone";
  else if (/iPad/i.test(ua)) osName = "iPad";
  else if (/Android/i.test(ua)) osName = "Android";
  else if (/Windows/i.test(ua)) osName = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) osName = "Mac";
  else if (/CrOS/i.test(ua)) osName = "Chromebook";
  else if (/Linux/i.test(ua)) osName = "Linux";
  let browser = "";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS/i.test(ua)) browser = /CriOS/i.test(ua) ? "Chrome" : "Chrome";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  else if (/SMART-TV|SmartTV|Tizen|Web0S|AFT/i.test(ua)) browser = "TV";
  if (browser && osName) return `${browser} on ${osName}`;
  return browser || osName || "Browser";
}

/** Resolve a URL path under a base directory, refusing traversal. */
function safeJoin(baseDir, relPath) {
  const parts = String(relPath || "").split("/").filter(Boolean);
  if (!parts.length) return null;
  for (const part of parts) {
    if (part === "." || part === ".." || part.includes("\\") || !/^[a-zA-Z0-9_.@+-]+$/.test(part)) {
      return null;
    }
  }
  const base = path.resolve(baseDir);
  const file = path.resolve(base, ...parts);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  return file;
}

// Static shell assets (app.js, player.js, CSS, PDF.js) are read once, hashed,
// and pre-compressed so repeat loads over Wi-Fi are tiny and 304-able instead
// of re-reading and re-sending uncompressed files on every request.
const staticCache = new Map(); // path -> { at, body, etag, type, gzip, brotli }
const staticInflight = new Map(); // path -> Promise
const STATIC_CACHE_MAX = 512;
const COMPRESSIBLE_STATIC = /^\.(?:js|mjs|css|html|svg|json|webmanifest|txt)$/i;

function cacheStaticEntry(filePath, entry) {
  staticCache.set(filePath, entry);
  if (staticCache.size > STATIC_CACHE_MAX) {
    const oldest = staticCache.keys().next().value;
    if (oldest && oldest !== filePath) staticCache.delete(oldest);
  }
  return entry;
}

async function getStaticEntry(filePath) {
  const st = await stat(filePath).catch(() => null);
  if (!st || !st.isFile()) return null;
  const stamp = `${st.size}|${Math.round(st.mtimeMs)}`;
  const cached = staticCache.get(filePath);
  if (cached && cached.stamp === stamp) return cached;
  const flightKey = `${filePath}|${stamp}`;
  if (staticInflight.has(flightKey)) return await staticInflight.get(flightKey);
  const task = (async () => {
    try {
      const body = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const entry = {
        stamp,
        body,
        etag: createHash("sha1").update(body).digest("hex").slice(0, 16),
        type: STATIC_MIME[ext] || "application/octet-stream",
        gzip: null,
        brotli: null,
      };
      if (COMPRESSIBLE_STATIC.test(ext) && body.length > 1024) {
        const [gz, br] = await Promise.all([
          gzipAsync(body, { level: 6 }).catch(() => null),
          brotliAsync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).catch(() => null),
        ]);
        if (gz && gz.length < body.length) entry.gzip = gz;
        if (br && br.length < body.length) entry.brotli = br;
      }
      return cacheStaticEntry(filePath, entry);
    } catch {
      return null;
    } finally {
      staticInflight.delete(flightKey);
    }
  })();
  staticInflight.set(flightKey, task);
  return await task;
}

function pickEncoding(req, entry) {
  const accept = String(req.headers?.["accept-encoding"] || "");
  // Respect explicit gzip;q=0 refusals.
  const gzipAllowed = accept.includes("gzip") && !/gzip\s*;\s*q\s*=\s*0(?:\.0*)?(?:\s*[,;]|$)/i.test(accept);
  const brAllowed = accept.includes("br") && !/br\s*;\s*q\s*=\s*0(?:\.0*)?(?:\s*[,;]|$)/i.test(accept);
  if (brAllowed && entry.brotli) return { body: entry.brotli, encoding: "br" };
  if (gzipAllowed && entry.gzip) return { body: entry.gzip, encoding: "gzip" };
  return { body: entry.body, encoding: null };
}

function sendEntry(req, res, entry, { cache = "no-cache", extraHeaders = {}, status = 200 } = {}) {
  const { body, encoding } = pickEncoding(req, entry);
  // The ETag must identify the encoded representation, not just the source
  // bytes, so a cached gzip body is never returned for an identity request.
  const suffix = encoding ? `-${encoding}` : "";
  const etag = `"${entry.etag}${suffix}"`;
  if (status === 200 && req.headers["if-none-match"] === etag) {
    res.writeHead(304, {
      ETag: etag,
      "Cache-Control": cache,
      ...(encoding ? { Vary: "Accept-Encoding" } : {}),
    });
    return res.end();
  }
  res.writeHead(status, {
    "Content-Type": entry.type,
    "Content-Length": String(body.length),
    "Cache-Control": cache,
    ETag: etag,
    ...(encoding ? { "Content-Encoding": encoding, Vary: "Accept-Encoding" } : {}),
    ...extraHeaders,
  });
  return res.end(req.method === "HEAD" ? undefined : body);
}

async function sendStaticFile(req, res, filePath, { cache = "no-cache", extraHeaders = {}, fallback = null, type = null } = {}) {
  const entry = filePath ? await getStaticEntry(filePath) : null;
  if (!entry) {
    if (fallback != null) {
      const body = Buffer.isBuffer(fallback) ? fallback : Buffer.from(String(fallback));
      const fb = {
        body,
        etag: createHash("sha1").update(body).digest("hex").slice(0, 16),
        type: "image/svg+xml",
        gzip: null,
        brotli: null,
      };
      return sendEntry(req, res, fb, { cache: "public, max-age=86400", extraHeaders });
    }
    res.writeHead(404);
    return res.end();
  }
  return sendEntry(req, res, type ? { ...entry, type } : entry, { cache, extraHeaders });
}

const MEDIA_HIGH_WATER_MARK = 512 * 1024;

function serveFileRange(req, res, filePath, mime, extraHeaders = {}, opts = {}) {
  const prepare = async () => {
    const info = opts.statInfo || (await stat(filePath).catch(() => null));
    if (!info || !info.isFile()) {
      res.writeHead(404);
      return res.end();
    }
    const etag = `"${createHash("sha1")
      .update(`${filePath}|${info.size}|${Math.round(info.mtimeMs)}`)
      .digest("hex")
      .slice(0, 16)}"`;
    const baseHeaders = {
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Last-Modified": new Date(info.mtimeMs).toUTCString(),
      "Cache-Control": "no-store",
      ...extraHeaders,
    };
    const range = req.headers.range;
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, {
        ETag: etag,
        "Last-Modified": baseHeaders["Last-Modified"],
        "Cache-Control": baseHeaders["Cache-Control"],
        ...extraHeaders,
      });
      return res.end();
    }
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      if (!m || (!m[1] && !m[2])) {
        res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
        return res.end();
      }
      let start;
      let end;
      if (m[1]) {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), info.size - 1) : info.size - 1;
      } else {
        const suffix = Number(m[2]);
        start = Math.max(0, info.size - suffix);
        end = info.size - 1;
      }
      if (start > end || start >= info.size) {
        res.writeHead(416, { "Content-Range": `bytes */${info.size}` });
        return res.end();
      }
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${info.size}`,
      });
      if (req.method === "HEAD") return res.end();
      const stream = createReadStream(filePath, { start, end, highWaterMark: opts.highWaterMark || 64 * 1024 });
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      return stream.pipe(res);
    }
    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": String(info.size),
    });
    if (req.method === "HEAD") return res.end();
    const stream = createReadStream(filePath, { highWaterMark: opts.highWaterMark || 64 * 1024 });
    stream.on("error", () => res.destroy());
    res.on("close", () => stream.destroy());
    return stream.pipe(res);
  };
  return prepare().catch(() => {
    if (!res.headersSent) {
      res.writeHead(404);
      res.end();
    } else if (!res.destroyed) {
      res.destroy();
    }
  });
}

// ---------------------------------------------------------------------------
// ffmpeg probing / conversion support for containers browsers cannot play.
// ---------------------------------------------------------------------------

const probeCache = new Map(); // realPath -> { at, info }
const probeMissCache = new Map(); // realPath -> { at, stamp }
const probeInflight = new Map(); // realPath -> Promise<info|null>
const subCache = new Map(); // key -> vtt text
const subInflight = new Map(); // key -> Promise<string|null>
let subCacheBytes = 0;
const SUB_CACHE_MAX_BYTES = 16 * 1024 * 1024;

function cacheVtt(key, vtt) {
  const prev = subCache.get(key);
  if (prev) subCacheBytes -= Buffer.byteLength(prev);
  subCache.delete(key);
  subCache.set(key, vtt);
  subCacheBytes += Buffer.byteLength(vtt);
  while (subCache.size > 60 || subCacheBytes > SUB_CACHE_MAX_BYTES) {
    const oldest = subCache.keys().next().value;
    if (!oldest || oldest === key) break;
    const old = subCache.get(oldest);
    subCache.delete(oldest);
    subCacheBytes -= Buffer.byteLength(old || "");
  }
}

/** Simple FIFO concurrency limiter. */
function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    active -= 1;
    const run = queue.shift();
    if (run) run();
  };
  return (task) =>
    new Promise((resolve, reject) => {
      const run = () => {
        active += 1;
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(next);
      };
      if (active < max) run();
      else queue.push(run);
    });
}
const probeLimit = createLimiter(3);
const transcodeLimit = createLimiter(2);

// Conversion output is always fragmented MP4, so only codecs that play in MP4
// everywhere (TV browsers, iOS Safari, Chrome, Firefox) are stream-copied.
const BROWSER_VIDEO = new Set(["h264"]);
const BROWSER_AUDIO = new Set(["aac", "mp3"]);
// Image formats browsers can decode directly without server-side conversion.
const NATIVE_IMAGE_EXTS = new Set([
  ".jpg", ".jpeg", ".jfif", ".png", ".gif", ".webp", ".avif", ".svg", ".bmp", ".ico",
]);
const TEXT_SUB_CODECS = new Set([
  "subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text", "microdvd",
  "jacosub", "mpl2", "pjs", "realtext", "sami", "stl", "subviewer",
  "subviewer1", "vplayer",
]);

/** Parse the stream table ffmpeg prints for `-i file`. */
export function parseProbe(stderr) {
  const info = {
    duration: null,
    width: null,
    height: null,
    videoCodec: null,
    pixFmt: null,
    videoStreamIndex: null,
    audioCodec: null,
    audioStreams: [],
    subtitleStreams: [],
  };
  const text = String(stderr || "");
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  if (dur) {
    info.duration = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]);
  }
  let lastStream = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, "");
    const streamMatch = /^\s*Stream #0:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?:\s*(Video|Audio|Subtitle):\s*([A-Za-z0-9_]+)(.*)$/.exec(line);
    if (streamMatch) {
      const streamIndex = Number(streamMatch[1]);
      const lang = (streamMatch[2] || "").trim().toLowerCase();
      const type = streamMatch[3].toLowerCase();
      const codec = streamMatch[4].toLowerCase();
      const rest = streamMatch[5] || "";
      if (type === "video") {
        const attachedPic = /attached pic/i.test(rest);
        if (!attachedPic && info.videoStreamIndex == null) {
          info.videoStreamIndex = streamIndex;
          info.videoCodec = codec;
          const res = /\b(\d{2,5})x(\d{2,5})\b/.exec(rest);
          if (res) {
            info.width = Number(res[1]);
            info.height = Number(res[2]);
          }
          // Pixel format appears after the codec/profile, e.g. "yuv420p(tv,
          // bt709)" or "yuv420p10le(tv, bt2020nc/...)".
          const pix = /\b((?:yuva?|nv|p0|p1|rgb|bgr|gbr|ya|ayuv|uyvy|yuyv|vuy|mono|gray|pal)[a-z0-9_]*)(?=[(,\s]|$)/i.exec(rest);
          if (pix) info.pixFmt = pix[1].toLowerCase();
        }
        lastStream = null;
      } else if (type === "audio") {
        let channels = "";
        const chNum = /(\d+)\s*channels/i.exec(rest);
        if (chNum) channels = chNum[1];
        else if (/\bmono\b/i.test(rest)) channels = "1";
        else if (/\bstereo\b/i.test(rest)) channels = "2";
        else {
          const chLayout = /\b(5\.1(?:\(side\))?|7\.1|6\.1|2\.1|5\.0|4\.0|3\.0|quad)\b/i.exec(rest);
          if (chLayout) channels = chLayout[1];
        }
        const track = {
          index: info.audioStreams.length,
          streamIndex,
          codec,
          lang,
          channels: channels || "",
          title: "",
        };
        info.audioStreams.push(track);
        if (info.audioCodec == null) info.audioCodec = codec;
        lastStream = track;
      } else {
        const track = {
          index: info.subtitleStreams.length,
          streamIndex,
          codec,
          lang,
          title: "",
          text: TEXT_SUB_CODECS.has(codec),
        };
        info.subtitleStreams.push(track);
        lastStream = track;
      }
      continue;
    }
    const titleMatch = /^\s+title\s*:\s*(.+?)\s*$/.exec(line);
    if (titleMatch && lastStream) {
      lastStream.title = titleMatch[1].slice(0, 80);
    }
  }
  const trackLabel = (track) => {
    if (track.title) return track.title;
    const lang = String(track.lang || "").toLowerCase();
    if (lang && lang !== "und") return languageLabel(lang);
    return `Track ${track.index + 1}`;
  };
  for (const s of info.subtitleStreams) s.label = trackLabel(s);
  for (const a of info.audioStreams) a.label = trackLabel(a);
  return info;
}

/** Run `ffmpeg -i <file>` once (cached by mtime) and return its stream table. */
export async function probeMedia(ffmpegBin, filePath, { timeoutMs = 8000, statInfo = null } = {}) {
  const st = statInfo || (await stat(filePath).catch(() => null));
  const stamp = st ? Math.round(st.mtimeMs) : 0;
  const cached = probeCache.get(filePath);
  if (cached && (!st || cached.at === stamp)) {
    // Refresh LRU position so hot files stay cached.
    probeCache.delete(filePath);
    probeCache.set(filePath, cached);
    return cached.info;
  }
  const miss = probeMissCache.get(filePath);
  if (miss && miss.stamp === stamp && Date.now() - miss.at < 30_000) return null;
  const flightKey = `${filePath}|${stamp}`;
  if (probeInflight.has(flightKey)) return await probeInflight.get(flightKey);
  const task = (async () => {
    let timedOut = false;
    const info = await probeLimit(
      () =>
        new Promise((resolve) => {
          let stderr = "";
          let settled = false;
          let child;
          const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
          };
          try {
            child = spawn(ffmpegBin, ["-nostdin", "-hide_banner", "-i", filePath], {
              windowsHide: true,
              stdio: ["ignore", "ignore", "pipe"],
            });
          } catch {
            resolve(null);
            return;
          }
          const timer = setTimeout(() => {
            timedOut = true;
            try {
              child.kill("SIGKILL");
            } catch {}
            finish(stderr ? parseProbe(stderr) : null);
          }, timeoutMs);
          child.stderr?.setEncoding("utf8");
          child.stderr?.on("data", (chunk) => {
            if (stderr.length < 20000) stderr += chunk;
          });
          child.on("error", () => finish(null));
          // `ffmpeg -i` exits with code 1 after printing the stream table.
          child.on("close", () => finish(stderr ? parseProbe(stderr) : null));
        }),
    );
    if (info) {
      probeMissCache.delete(filePath);
      probeCache.delete(filePath);
      probeCache.set(filePath, { at: stamp, info });
      if (probeCache.size > 300) {
        const oldest = probeCache.keys().next().value;
        if (oldest) probeCache.delete(oldest);
      }
    } else if (!timedOut) {
      // A timeout may be transient (ffmpeg busy/slow disk); only remember
      // definite failures so a retry can recover immediately.
      probeMissCache.set(filePath, { at: Date.now(), stamp });
      if (probeMissCache.size > 200) {
        const oldest = probeMissCache.keys().next().value;
        if (oldest) probeMissCache.delete(oldest);
      }
    }
    return info;
  })().finally(() => probeInflight.delete(flightKey));
  probeInflight.set(flightKey, task);
  return await task;
}

// ---------------------------------------------------------------------------
// Hardware H.264 encoder detection (cached). Only encoders whose test encode
// succeeds are used; libx264 is always the fallback.
// ---------------------------------------------------------------------------

const HW_CANDIDATES = [
  {
    name: "h264_nvenc",
    args: (low) => ["-c:v", "h264_nvenc", "-preset", "p4", "-cq", low ? "30" : "23", "-b:v", "0"],
  },
  {
    name: "h264_qsv",
    args: (low) => ["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", low ? "30" : "23"],
  },
  {
    name: "h264_amf",
    args: (low) => ["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", low ? "30" : "23", "-qp_p", low ? "30" : "23"],
  },
  {
    name: "h264_videotoolbox",
    args: (low) => ["-c:v", "h264_videotoolbox", "-b:v", low ? "1200k" : "5000k", "-allow_sw", "1"],
  },
];

function listEncoders(ffmpegBin, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {}
      finish(out);
    }, timeoutMs);
    try {
      child = spawn(ffmpegBin, ["-hide_banner", "-encoders"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      finish("");
      return;
    }
    child.stdout?.on("data", (d) => {
      if (out.length < 200000) out += d.toString();
    });
    child.on("error", () => finish(""));
    child.on("close", () => finish(out));
  });
}

function testEncoder(ffmpegBin, candidate, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {}
      finish(false);
    }, timeoutMs);
    try {
      child = spawn(
        ffmpegBin,
        [
          "-nostdin", "-hide_banner", "-loglevel", "error",
          "-f", "lavfi", "-i", "color=c=black:s=64x48:d=0.2",
          ...candidate.args(false),
          "-f", "null", "-",
        ],
        { windowsHide: true, stdio: ["ignore", "ignore", "ignore"] },
      );
    } catch {
      finish(false);
      return;
    }
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });
}

let hwEncoderPromise = null;

function detectHwEncoder(ffmpegBin) {
  if (!hwEncoderPromise) {
    hwEncoderPromise = (async () => {
      const listed = await listEncoders(ffmpegBin);
      // Test candidates in parallel: probing nvenc/qsv/amf sequentially can
      // cost several seconds before the first conversion starts.
      const supported = HW_CANDIDATES.filter((cand) =>
        new RegExp(`\\b${cand.name}\\b`).test(listed),
      );
      const results = await Promise.all(
        supported.map((cand) => testEncoder(ffmpegBin, cand).then((ok) => (ok ? cand.name : null))),
      );
      return results.find(Boolean) || null;
    })();
  }
  return hwEncoderPromise;
}

function isCopyableVideo(info) {
  if (!info?.videoCodec) return true;
  if (!BROWSER_VIDEO.has(info.videoCodec)) return false;
  // Only 8-bit 4:2:0 H.264 is safe to stream-copy to every browser; 10-bit,
  // 4:2:2 and 4:4:4 sources must be re-encoded to yuv420p.
  const pixFmt = info.pixFmt ? String(info.pixFmt).toLowerCase() : null;
  return !pixFmt || pixFmt === "yuv420p" || pixFmt === "yuvj420p";
}

function makeConversionPlan(info, audioIndex, quality) {
  const audioList = info?.audioStreams || [];
  const audioTrack = audioList.length ? audioList[clampAudio(audioIndex, audioList.length)] : null;
  const videoCopy = quality !== "low" && Boolean(info) && isCopyableVideo(info);
  const audioCopy = Boolean(audioTrack) && BROWSER_AUDIO.has(audioTrack.codec);
  return {
    videoCopy,
    audioCopy,
    hasAudio: info ? audioList.length > 0 : null,
    videoStreamIndex: info?.videoStreamIndex ?? null,
    audioStreamIndex: audioTrack ? audioTrack.streamIndex : null,
    audioCodec: audioTrack?.codec ?? null,
    quality: quality === "low" ? "low" : "normal",
  };
}

function clampAudio(index, count) {
  const n = Number(index);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(count - 1, Math.floor(n));
}

function buildConversionArgs(filePath, plan, startSec, encoder) {
  const low = plan.quality === "low";
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error"];
  if (startSec > 0) args.push("-ss", String(startSec));
  args.push("-i", filePath);
  if (plan.videoStreamIndex != null) args.push("-map", `0:${plan.videoStreamIndex}`);
  else args.push("-map", "0:v:0");
  if (plan.hasAudio === false) {
    // No audio stream in the source.
  } else if (plan.audioStreamIndex != null) {
    args.push("-map", `0:${plan.audioStreamIndex}?`);
  } else {
    args.push("-map", "0:a:0?");
  }
  if (plan.videoCopy) {
    args.push("-c:v", "copy");
  } else {
    const hw = encoder ? HW_CANDIDATES.find((c) => c.name === encoder) : null;
    if (hw) {
      args.push(...hw.args(low), "-pix_fmt", "yuv420p");
      // Short, fixed GOP (1 s at 30 fps) so the fragmented MP4 gets a
      // keyframe fragment almost immediately and playback starts fast.
      args.push("-g", "30");
    } else {
      args.push("-c:v", "libx264", "-preset", "veryfast", "-crf", low ? "28" : "23", "-pix_fmt", "yuv420p");
      // Fixed 1 s GOP: fragmented MP4 can only cut a new fragment at a
      // keyframe (frag_keyframe), so a long default GOP delays first playback.
      args.push("-g", "30", "-keyint_min", "30", "-sc_threshold", "0");
    }
    const maxHeight = low ? 480 : 1080;
    args.push("-vf", `scale=-2:'min(${maxHeight},ih)'`);
  }
  if (plan.hasAudio === false) {
    args.push("-an");
  } else if (plan.audioCopy) {
    args.push("-c:a", "copy");
    // MPEG-TS family carries ADTS AAC; MP4 needs the ASC conversion.
    if (String(plan.audioCodec || "").toLowerCase() === "aac") {
      const ext = extOf(filePath);
      if ([".ts", ".ts2", ".m2ts", ".mts", ".m2t", ".trp", ".tod", ".mod", ".mpg", ".mpeg", ".vob"].includes(ext)) {
        args.push("-bsf:a", "aac_adtstoasc");
      }
    }
  } else {
    args.push("-c:a", "aac", "-ac", "2", "-b:a", low ? "128k" : "160k");
  }
  // Fragmented MP4 starts a new fragment at each keyframe; with the short GOP
  // above this yields ~1 s fragments that play immediately. (Do not add
  // -frag_duration for video: it cuts fragments mid-GOP on non-keyframes.)
  args.push("-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1");
  return args;
}

function buildAudioConversionArgs(filePath, startSec, quality) {
  const low = quality === "low";
  const args = ["-nostdin", "-hide_banner", "-loglevel", "error"];
  if (startSec > 0) args.push("-ss", String(startSec));
  args.push(
    "-i", filePath,
    "-vn",
    "-c:a", "aac", "-ac", "2", "-b:a", low ? "128k" : "192k",
    "-frag_duration", "250000",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4",
    "pipe:1",
  );
  return args;
}

/**
 * Run one conversion attempt. Headers are only sent once ffmpeg emits its
 * first stdout bytes, so an early failure can fall back to another encoder or
 * return a clear JSON error instead of an empty 200 stream.
 * Resolves { status: "done" | "failed" | "aborted", stderr }.
 */
function runConversionAttempt(req, res, ffmpegBin, args, timeoutMs = 20000, mime = "video/mp4") {
  return new Promise((resolve) => {
    let child;
    if (req.destroyed || res.destroyed || res.writableEnded) {
      resolve({ status: "aborted", stderr: "" });
      return;
    }
    try {
      child = spawn(ffmpegBin, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve({ status: "failed", stderr: "spawn failed" });
      return;
    }
    let started = false;
    let settled = false;
    let stderr = "";
    let timer = null;
    let drainHandler = null;
    const clearDrain = () => {
      if (drainHandler) {
        res.off("drain", drainHandler);
        drainHandler = null;
      }
    };
    const killChild = () => {
      try {
        child.kill("SIGKILL");
      } catch {}
    };
    const onAbort = () => {
      killChild();
      if (!res.destroyed && !res.writableEnded) {
        try {
          res.destroy();
        } catch {}
      }
      finish("aborted");
    };
    const onResClose = () => {
      if (res.writableEnded) return;
      onAbort();
    };
    const onReqClose = () => {
      if (!res.writableEnded) onAbort();
    };
    const finish = (status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearDrain();
      res.off("close", onResClose);
      req.off("close", onReqClose);
      resolve({ status, stderr });
    };
    const armStallTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        killChild();
        if (!started) finish("failed");
        else {
          if (!res.destroyed && !res.writableEnded) res.destroy();
          finish("aborted");
        }
      }, started ? 60000 : timeoutMs);
    };
    armStallTimer();
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 4000) stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
      if (settled) return;
      if (res.destroyed || res.writableEnded) {
        killChild();
        finish("aborted");
        return;
      }
      if (!started) {
        started = true;
        res.writeHead(200, {
          "Content-Type": mime,
          "Cache-Control": "no-store",
          "Accept-Ranges": "none",
        });
      }
      armStallTimer();
      if (!res.write(chunk)) {
        child.stdout.pause();
        if (!drainHandler) {
          drainHandler = () => {
            drainHandler = null;
            child.stdout.resume();
          };
          res.once("drain", drainHandler);
        }
      }
    });
    child.stdout.on("end", () => {
      if (started && !res.writableEnded && !res.destroyed) res.end();
    });
    child.on("error", () => {
      if (!started) {
        finish("failed");
      } else {
        if (!res.destroyed) res.destroy();
        finish("done");
      }
    });
    child.on("close", (code) => {
      if (!started) {
        if (res.destroyed || res.writableEnded || req.destroyed) finish("aborted");
        else finish("failed");
        return;
      }
      if (res.destroyed || req.destroyed) {
        finish("aborted");
        return;
      }
      if (code !== 0 && code !== null) {
        // Mid-stream ffmpeg failure: abort the response so the browser sees a
        // broken stream rather than a silently truncated file.
        if (!res.destroyed) res.destroy();
        finish("done");
        return;
      }
      if (!res.writableEnded) res.end();
      finish("done");
    });
    res.on("close", onResClose);
    req.on("close", onReqClose);
  });
}

async function streamConverted(req, res, ffmpegBin, filePath, plan, { startSec, hwEncoder }) {
  // If a copy/remux plan fails before its first byte, retry as a full
  // transcode so mismatched codecs or odd containers still play.
  const plans = [plan];
  if (plan.videoCopy || plan.audioCopy) {
    plans.push({ ...plan, videoCopy: false, audioCopy: false });
  }
  let resolvedHw = hwEncoder;
  for (let pi = 0; pi < plans.length; pi += 1) {
    const current = plans[pi];
    const attempts = [];
    if (!current.videoCopy) {
      if (pi > 0 && !resolvedHw) {
        try {
          resolvedHw = await detectHwEncoder(ffmpegBin);
        } catch {
          resolvedHw = null;
        }
      }
      if (resolvedHw) attempts.push(resolvedHw);
    }
    attempts.push(null); // software libx264, or pure remux/copy
    for (const encoder of attempts) {
      if (req.destroyed || res.destroyed || res.writableEnded) return;
      const args = buildConversionArgs(filePath, current, startSec, encoder);
      const result = await transcodeLimit(() => runConversionAttempt(req, res, ffmpegBin, args));
      if (result.status === "done" || result.status === "aborted") return;
      // Failed before sending headers — try the next encoder / plan.
    }
  }
  if (!res.headersSent && !res.destroyed) {
    send(res, 422, {
      error: "This video couldn’t be converted. The file may be damaged or use a codec this computer can’t encode.",
      code: "CONVERT_FAILED",
    });
  } else if (!res.writableEnded) {
    res.destroy();
  }
}

function captureFfmpeg(ffmpegBin, args, { timeoutMs = 25000, maxBytes = 8 * 1024 * 1024 } = {}) {
  return probeLimit(
    () =>
      new Promise((resolve) => {
        const chunks = [];
        let stdoutBytes = 0;
        let stderr = "";
        let settled = false;
        let child;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => {
          try {
            child?.kill("SIGKILL");
          } catch {}
          finish({ ok: false, error: "timeout" });
        }, timeoutMs);
        try {
          child = spawn(ffmpegBin, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        } catch {
          finish({ ok: false, error: "spawn failed" });
          return;
        }
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          stdoutBytes += Buffer.byteLength(chunk, "utf8");
          if (stdoutBytes > maxBytes) {
            try {
              child.kill("SIGKILL");
            } catch {}
            finish({ ok: false, error: "too large" });
            return;
          }
          chunks.push(chunk);
        });
        child.stderr.on("data", (chunk) => {
          if (stderr.length < 4000) stderr += chunk;
        });
        child.on("error", () => finish({ ok: false, error: "spawn failed" }));
        child.on("close", (code) => finish({ ok: code === 0, stdout: chunks.join(""), error: stderr }));
      }),
  );
}

function csrfOk(req) {
  // Cookie is SameSite=Lax; additionally require same-origin / JSON for POSTs.
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetches from older browsers
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function send(res, code, data, headers = {}) {
  const json = JSON.stringify(data);
  const accept = String(res.req?.headers?.["accept-encoding"] || "");
  // Browse/search payloads can be tens of KB of JSON; gzip cuts them by ~5-8x
  // on the LAN. Compression runs on the libuv thread pool so a big folder
  // listing never blocks active video transcodes or range streams.
  if (json.length > 1024 && accept.includes("gzip")) {
    gzipAsync(json, { level: 4 })
      .then((gz) => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(code, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Encoding": "gzip",
          Vary: "Accept-Encoding",
          "Content-Length": String(gz.length),
          ...headers,
        });
        res.end(gz);
      })
      .catch(() => {
        if (res.destroyed || res.writableEnded) return;
        res.writeHead(code, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          ...headers,
        });
        res.end(json);
      });
    return;
  }
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(json);
}

function contentDispositionAttachment(name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, "%27")}`;
}

/**
 * Start a theater listener. `getPrefs` is called per request so folder
 * permissions changed in Preferences apply immediately. `getLibraryFolder`
 * returns the current Episode Desk library folder.
 */
export async function startTheater({
  getPrefs,
  setPrefs,
  getLibraryFolder,
  cacheDir,
  pin: initialPin,
  host = "0.0.0.0",
  port: preferredPort = 0,
}) {
  let pin = initialPin || randomPin();
  // Used only when the caller did not provide a persistence hook.
  let fallbackTheaterAppearance = null;
  // token -> { expiresAt, id, ip, device, createdAt, lastSeenAt }
  const sessions = new Map();
  // Lockout state is per client IP so one misbehaving device cannot lock the
  // owner (or every other TV in the house) out of the theater.
  const loginState = new Map(); // ip -> { attempts: number[], lockedUntil: number }
  let ffmpegAvailable = null; // resolved lazily
  let ffmpegDetectPromise = null;
  const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
  const thumbCacheDir = path.join(cacheDir || path.join(os.tmpdir(), "firn-theater"), "thumbs");
  const imageConvertInflight = new Map(); // outPath -> Promise<{ ok, path? }>
  const imageConvertFailures = new Map(); // outPath -> failedAt (ms)

  async function convertImageToJpeg(target) {
    const stamp = Math.round(target.stat.mtimeMs);
    const hash = createHash("sha1")
      .update(`${target.realPath}|${target.stat.size}|${stamp}`)
      .digest("hex")
      .slice(0, 24);
    const outPath = path.join(thumbCacheDir, `img-${hash}.jpg`);
    if (existsSync(outPath)) return { ok: true, path: outPath };
    const failedAt = imageConvertFailures.get(outPath);
    if (failedAt && Date.now() - failedAt < 120000) return { ok: false };
    const pending = imageConvertInflight.get(outPath);
    if (pending) return await pending;
    const markFailed = () => {
      imageConvertFailures.set(outPath, Date.now());
      if (imageConvertFailures.size > 100) {
        const oldest = imageConvertFailures.keys().next().value;
        if (oldest) imageConvertFailures.delete(oldest);
      }
    };
    const task = (async () => {
      try {
        await mkdir(thumbCacheDir, { recursive: true });
        if (existsSync(outPath)) return { ok: true, path: outPath };
        const tmp = outPath + "." + process.pid + "." + Math.random().toString(36).slice(2) + ".tmp.jpg";
        const result = await probeLimit(() =>
          runFfmpeg(
            ffmpegBin,
            [
              "-nostdin", "-hide_banner", "-loglevel", "error",
              "-i", target.realPath,
              "-frames:v", "1", "-q:v", "2", "-y", tmp,
            ],
            20000,
          ),
        );
        if (result.ok && existsSync(tmp)) {
          try {
            await rename(tmp, outPath);
            return { ok: true, path: outPath };
          } catch {
            await rm(tmp, { force: true }).catch(() => {});
          }
        } else {
          await rm(tmp, { force: true }).catch(() => {});
        }
        markFailed();
        return { ok: false };
      } catch {
        markFailed();
        return { ok: false };
      } finally {
        imageConvertInflight.delete(outPath);
      }
    })();
    imageConvertInflight.set(outPath, task);
    return await task;
  }

  function prefsNow() {
    return (typeof getPrefs === "function" ? getPrefs() : {}) || {};
  }

  function appearanceNow() {
    const prefs = prefsNow();
    // The desk owns every theme/style's slider settings. The theater only
    // picks which theme + style to wear; merged settings always come from the
    // desk's map so the theater can never drift from the desk's look.
    const map = sanitizeAppearanceMap(prefs.uiAppearanceMap, prefs);
    const desk = effectiveTheaterAppearance(prefs);
    const own = sanitizeTheaterAppearance(
      prefs.theaterAppearance ?? fallbackTheaterAppearance,
    );
    const uiStyle = own?.uiStyle || desk.uiStyle;
    const theme = own?.theme || desk.theme;
    const appearance = { uiStyle, theme, ...map[theme] };
    return {
      appearance,
      appearanceByTheme: map,
      theaterAppearance: own ? { uiStyle: own.uiStyle, theme: own.theme } : null,
    };
  }

  function idleLockMinutes() {
    const raw = Number(prefsNow().theaterIdleLockMin);
    if (raw === 0) return 0;
    return IDLE_LOCK_OPTIONS.has(raw) ? raw : DEFAULT_IDLE_LOCK_MIN;
  }

  function clientIp(req) {
    const raw = req.socket?.remoteAddress || "unknown";
    return raw.replace(/^::ffff:/, "");
  }

  function stateFor(ip) {
    let st = loginState.get(ip);
    if (!st) {
      st = { attempts: [], lockedUntil: 0 };
      loginState.set(ip, st);
      if (loginState.size > 200) {
        const oldest = loginState.keys().next().value;
        if (oldest && oldest !== ip) loginState.delete(oldest);
      }
    }
    return st;
  }

  function sessionFor(req) {
    const token = parseCookies(req)[COOKIE_NAME];
    if (!token) return null;
    const rec = sessions.get(token);
    if (!rec) return null;
    if (rec.expiresAt < Date.now()) {
      sessions.delete(token);
      return null;
    }
    rec.lastSeenAt = Date.now();
    return { token, rec };
  }

  function isAuthed(req) {
    return Boolean(sessionFor(req));
  }

  function createSession(ip, userAgent) {
    const token = randomBytes(24).toString("hex");
    const now = Date.now();
    sessions.set(token, {
      expiresAt: now + SESSION_TTL_MS,
      id: createHash("sha1").update(token).digest("hex").slice(0, 12),
      ip,
      device: deviceLabel(userAgent),
      createdAt: now,
      lastSeenAt: now,
    });
    // Prune expired sessions.
    for (const [k, v] of sessions) if (v.expiresAt < now) sessions.delete(k);
    if (sessions.size > 200) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    return token;
  }

  function listSessions(currentToken = null) {
    return [...sessions.entries()]
      .filter(([, rec]) => rec.expiresAt >= Date.now())
      .map(([token, rec]) => ({
        id: rec.id,
        ip: rec.ip,
        device: rec.device,
        createdAt: rec.createdAt,
        lastSeenAt: rec.lastSeenAt,
        ...(currentToken ? { current: token === currentToken } : {}),
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  function revokeSession(id) {
    for (const [token, rec] of sessions) {
      if (rec.id === id) {
        sessions.delete(token);
        return true;
      }
    }
    return false;
  }

  function cookieHeader(token) {
    return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
  }

  function attemptLogin(supplied, ip, userAgent) {
    const now = Date.now();
    const st = stateFor(ip);
    if (st.lockedUntil > now) {
      return { ok: false, locked: true, retryAfterMs: st.lockedUntil - now };
    }
    st.attempts = st.attempts.filter((t) => now - t < LOGIN_WINDOW_MS);
    const cleaned = String(supplied ?? "").replace(/\D/g, "").slice(0, 4);
    if (cleaned.length === 4 && pinEquals(cleaned, pin)) {
      st.attempts = [];
      st.lockedUntil = 0;
      return { ok: true, token: createSession(ip, userAgent) };
    }
    st.attempts.push(now);
    if (st.attempts.length >= MAX_ATTEMPTS) {
      st.lockedUntil = now + LOCK_MS;
      st.attempts = [];
      return { ok: false, locked: true, retryAfterMs: LOCK_MS };
    }
    return { ok: false, locked: false, attemptsLeft: MAX_ATTEMPTS - st.attempts.length };
  }

  let rootsCache = { key: "", at: 0, roots: null };
  const ROOTS_CACHE_TTL_MS = 8000;
  async function rootsNow() {
    const prefs = prefsNow();
    const lib = (typeof getLibraryFolder === "function" ? getLibraryFolder() : prefs.folder) || "";
    const key = JSON.stringify([lib, prefs.theaterFolders || null, Boolean(prefs.theaterAll)]);
    const now = Date.now();
    if (rootsCache.roots && rootsCache.key === key && now - rootsCache.at < ROOTS_CACHE_TTL_MS) {
      return rootsCache.roots;
    }
    const roots = await buildRoots(prefs, lib);
    rootsCache = { key, at: now, roots };
    return roots;
  }

  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
      const p = url.pathname;

      // --- Static shell & assets (no auth needed to render the PIN screen) ---
      if (req.method === "GET" && p === "/") {
        const queryPin = url.searchParams.get("pin");
        if (queryPin != null && !isAuthed(req)) {
          const result = attemptLogin(queryPin, clientIp(req), req.headers["user-agent"] || "");
          if (result.ok) {
            res.writeHead(302, {
              Location: "/?unlocked=1",
              "Set-Cookie": cookieHeader(result.token),
              "Cache-Control": "no-store",
            });
            return res.end();
          }
          // Wrong PIN in a link: fall through and render the login screen.
        }
        const htmlEntry = await getStaticEntry(path.join(THEATER_DIR, "index.html"));
        const htmlHeaders = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'self'; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        };
        if (htmlEntry) {
          const { body, encoding } = pickEncoding(req, htmlEntry);
          if (encoding) {
            htmlHeaders["Content-Encoding"] = encoding;
            htmlHeaders.Vary = "Accept-Encoding";
          }
          htmlHeaders["Content-Length"] = String(body.length);
          res.writeHead(200, htmlHeaders);
          return res.end(body);
        }
        res.writeHead(200, htmlHeaders);
        return res.end("");
      }
      if (req.method === "GET" && p === "/sw.js") {
        return await sendStaticFile(req, res, path.join(THEATER_DIR, "sw.js"), {
          cache: "no-cache",
          extraHeaders: { "Service-Worker-Allowed": "/" },
        });
      }
      if (req.method === "GET" && p === "/manifest.webmanifest") {
        const entry = await getStaticEntry(path.join(THEATER_DIR, "manifest.webmanifest"));
        if (entry) {
          return sendEntry(req, res, { ...entry, type: "application/manifest+json; charset=utf-8" }, { cache: "no-cache" });
        }
        res.writeHead(200, {
          "Content-Type": "application/manifest+json; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        return res.end(JSON.stringify(FALLBACK_MANIFEST));
      }
      // PDF.js viewer library assets (static library code; PDFs stay gated).
      if (req.method === "GET" && p.startsWith("/theater/pdfjs/")) {
        const rest = p.slice("/theater/pdfjs/".length);
        // The npm package keeps its library under build/, cmaps/, standard_fonts/.
        const file = safeJoin(PDFJS_DIR, rest);
        if (!file) {
          res.writeHead(404);
          return res.end();
        }
        return await sendStaticFile(req, res, file, { cache: "public, max-age=86400" });
      }
      if (req.method === "GET" && p.startsWith("/theater/")) {
        const name = p.slice("/theater/".length).replace(/\/+$/, "");
        // Never serve server-side modules or test/helper sources to the LAN.
        const blocked = new Set(["server.mjs", "files.mjs", "zip.mjs", "package.json"]);
        const segments = name.split("/").map((seg) => seg.toLowerCase());
        const base = segments[segments.length - 1] || "";
        if (!name || blocked.has(base) || segments.some((seg) => blocked.has(seg))) {
          res.writeHead(404);
          return res.end();
        }
        const file = safeJoin(THEATER_DIR, name);
        const type = STATIC_MIME[extOf(name)];
        if (!file || !type) {
          res.writeHead(404);
          return res.end();
        }
        return await sendStaticFile(req, res, file, { cache: "no-cache" });
      }
      // Shared PWA icons and root touch icons live in the desk's public/ dir.
      if (req.method === "GET" && p.startsWith("/icons/")) {
        const name = p.slice("/icons/".length);
        const file = safeJoin(path.join(PUBLIC_DIR, "icons"), name);
        if (!file) {
          res.writeHead(404);
          return res.end();
        }
        return await sendStaticFile(req, res, file, { cache: "public, max-age=86400" });
      }
      if (req.method === "GET" && (p === "/favicon.svg" || p === "/favicon.ico" || p === "/apple-touch-icon.png")) {
        const file = path.join(PUBLIC_DIR, p.slice(1));
        if (p === "/favicon.ico" && !existsSync(file)) {
          return await sendStaticFile(req, res, path.join(PUBLIC_DIR, "favicon.svg"), {
            cache: "public, max-age=86400",
            fallback: FALLBACK_FAVICON_SVG,
          });
        }
        return await sendStaticFile(req, res, file, {
          cache: "public, max-age=86400",
          ...(p === "/favicon.svg" || p === "/favicon.ico" ? { fallback: FALLBACK_FAVICON_SVG } : {}),
        });
      }
      // Fonts borrowed from the desk's public assets so the theater matches.
      if (req.method === "GET" && p.startsWith("/fonts/")) {
        const name = path.basename(p);
        if (!/^[a-z0-9-]+\.woff2?$/i.test(name)) {
          res.writeHead(404);
          return res.end();
        }
        const file = path.join(PUBLIC_DIR, name);
        return await sendStaticFile(req, res, file, { cache: "public, max-age=86400" });
      }

      // --- Auth endpoints ---
      if (req.method === "GET" && p === "/api/session") {
        const current = sessionFor(req);
        const st = stateFor(clientIp(req));
        const locked = st.lockedUntil > Date.now();
        return send(res, 200, {
          authenticated: Boolean(current),
          locked,
          retryAfterMs: locked ? st.lockedUntil - Date.now() : 0,
          idleLockMin: idleLockMinutes(),
          ...appearanceNow(),
        });
      }
      if (req.method === "POST" && p === "/api/login") {
        if (!csrfOk(req)) return send(res, 403, { error: "Use the theater page on your local network." });
        const body = await readJson(req);
        if (!body) return send(res, 400, { error: "Send a JSON body." });
        const result = attemptLogin(body.pin, clientIp(req), req.headers["user-agent"] || "");
        if (!result.ok) {
          return send(res, result.locked ? 429 : 401, {
            error: result.locked
              ? `Too many attempts. Try again in ${Math.ceil(result.retryAfterMs / 1000)}s.`
              : "Wrong PIN. Check the 4-digit code on Episode Desk.",
            locked: Boolean(result.locked),
            retryAfterMs: result.retryAfterMs || 0,
            attemptsLeft: result.attemptsLeft ?? 0,
          });
        }
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          "Set-Cookie": cookieHeader(result.token),
        });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === "POST" && p === "/api/logout") {
        if (!csrfOk(req)) return send(res, 403, { error: "Use the theater page on your local network." });
        const token = parseCookies(req)[COOKIE_NAME];
        if (token) sessions.delete(token);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Set-Cookie": `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
        });
        return res.end(JSON.stringify({ ok: true }));
      }

      // Everything below requires a session.
      const currentSession = sessionFor(req);
      if (!currentSession) {
        return send(res, 401, { error: "PIN required.", locked: stateFor(clientIp(req)).lockedUntil > Date.now() });
      }

      if (ffmpegAvailable === null) {
        if (!ffmpegDetectPromise) {
          ffmpegDetectPromise = detectFfmpeg(ffmpegBin)
            .then((ok) => {
              if (ffmpegAvailable === null) ffmpegAvailable = Boolean(ok);
              return Boolean(ok);
            })
            .catch(() => {
              // A transient spawn failure must not overwrite a detection that
              // succeeded elsewhere (e.g. the startup warm-up).
              if (ffmpegAvailable === null) ffmpegAvailable = false;
              return false;
            })
            .finally(() => {
              ffmpegDetectPromise = null;
            });
        }
        await ffmpegDetectPromise;
      }

      // --- Session management (for the device viewing this page) ---
      if (req.method === "GET" && p === "/api/sessions") {
        return send(res, 200, { sessions: listSessions(currentSession.token) });
      }
      if (req.method === "POST" && p === "/api/sessions/revoke") {
        if (!csrfOk(req)) return send(res, 403, { error: "Use the theater page on your local network." });
        const body = await readJson(req);
        if (!body || typeof body.id !== "string") return send(res, 400, { error: "Send a session id." });
        const own = currentSession.rec.id === body.id;
        const ok = revokeSession(body.id);
        if (own) {
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Set-Cookie": `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
          });
          return res.end(JSON.stringify({ ok, current: true }));
        }
        return send(res, 200, { ok, current: false });
      }

      // --- Theater appearance (theme + style choice; settings come from desk) ---
      if (req.method === "GET" && p === "/api/appearance") {
        return send(res, 200, appearanceNow());
      }
      if (req.method === "POST" && p === "/api/appearance") {
        if (!csrfOk(req)) return send(res, 403, { error: "Use the theater page on your local network." });
        const body = await readJson(req);
        if (!body || typeof body !== "object") return send(res, 400, { error: "Send a JSON body." });
        const choice = sanitizeTheaterAppearance(body.appearance ?? body);
        if (!choice) return send(res, 400, { error: "Send appearance settings." });
        const prefs = prefsNow();
        const map = sanitizeAppearanceMap(prefs.uiAppearanceMap, prefs);
        // Persist the chosen theme/style, but always pair it with the desk's
        // settings for that combination.
        const clean = sanitizeTheaterAppearance({
          uiStyle: choice.uiStyle,
          theme: choice.theme,
          ...map[choice.theme],
        });
        if (typeof setPrefs === "function") {
          setPrefs({ theaterAppearance: clean });
        } else {
          fallbackTheaterAppearance = clean;
        }
        return send(res, 200, {
          ok: true,
          appearance: clean,
          appearanceByTheme: map,
          theaterAppearance: { uiStyle: clean.uiStyle, theme: clean.theme },
        });
      }

      // --- Library API ---
      if (req.method === "GET" && p === "/api/roots") {
        const roots = await rootsNow();
        return send(res, 200, { roots: roots.map(publicRoot) });
      }

      if (req.method === "GET" && p === "/api/browse") {
        const roots = await rootsNow();
        const data = await listDirectory(roots, url.searchParams.get("root") || "lib", url.searchParams.get("rel") || "", {
          q: url.searchParams.get("q") || "",
          sortDir: url.searchParams.get("sort") === "desc" ? "desc" : "asc",
          offset: url.searchParams.get("offset") || 0,
          limit: url.searchParams.get("limit") || 0,
        });
        if (!data.ok) return send(res, data.status || 400, { error: data.error });
        return send(res, 200, data);
      }

      if (req.method === "GET" && p === "/api/search") {
        const roots = await rootsNow();
        const data = await scanMedia(roots, {
          scope: url.searchParams.get("scope") === "all" ? "all" : "root",
          rootId: url.searchParams.get("root") || "lib",
          rel: url.searchParams.get("rel") || "",
          q: url.searchParams.get("q") || "",
          mode: "search",
          kind: url.searchParams.get("kind") || "all",
          limit: Number(url.searchParams.get("limit")) || 150,
          isAborted: () => req.destroyed || res.destroyed,
        });
        if (res.destroyed || req.destroyed) return;
        if (!data.ok) return send(res, data.status || 400, { error: data.error });
        return send(res, 200, data);
      }

      if (req.method === "GET" && p === "/api/smart") {
        const view = String(url.searchParams.get("view") || "videos");
        if (!["videos", "images", "audio", "recent"].includes(view)) {
          return send(res, 400, { error: "Unknown smart view." });
        }
        const roots = await rootsNow();
        const data = await scanMedia(roots, {
          scope: "root",
          rootId: url.searchParams.get("root") || "lib",
          rel: url.searchParams.get("rel") || "",
          mode: "smart",
          view,
          limit: Number(url.searchParams.get("limit")) || 300,
          isAborted: () => req.destroyed || res.destroyed,
        });
        if (res.destroyed || req.destroyed) return;
        if (!data.ok) return send(res, data.status || 400, { error: data.error });
        return send(res, 200, { ...data, view });
      }

      if (req.method === "GET" && p === "/api/previews") {
        const roots = await rootsNow();
        const rootId = url.searchParams.get("root") || "lib";
        const rels = url.searchParams.getAll("rel").slice(0, 32);
        // Batch form: ?root=lib&rel=a&rel=b&... lets the client fetch previews
        // for all visible folder tiles in one round trip.
        if (rels.length > 1) {
          // Null-prototype map: rel values are arbitrary folder names and may
          // collide with Object.prototype keys ("__proto__", "constructor").
          const previews = Object.create(null);
          let index = 0;
          const worker = async () => {
            while (index < rels.length) {
              const rel = rels[index];
              index += 1;
              try {
                const data = await folderPreviews(roots, rootId, rel);
                previews[rel] = data.ok ? data.previews || [] : [];
              } catch {
                previews[rel] = [];
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, rels.length) }, worker));
          return send(res, 200, { previews });
        }
        const data = await folderPreviews(roots, rootId, rels[0] || url.searchParams.get("rel") || "");
        if (!data.ok) return send(res, data.status || 400, { error: data.error });
        return send(res, 200, data);
      }

      // Resolve a (root, rel) pair for the media routes and verify it is a file.
      async function mediaTarget() {
        const roots = await rootsNow();
        const rootId = url.searchParams.get("root") || "";
        const rel = url.searchParams.get("rel") || "";
        const resolved = await resolveTarget(roots, rootId, rel);
        if (!resolved.ok) return resolved;
        if (!resolved.path) return { ok: false, status: 400, error: "Select a file." };
        const st = await stat(resolved.realPath).catch(() => null);
        if (!st || !st.isFile()) return { ok: false, status: 404, error: "That file no longer exists." };
        return { ...resolved, stat: st };
      }

      if ((req.method === "GET" || req.method === "HEAD") && p === "/api/thumb") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const kind = await classifyFile(target.realPath, path.basename(target.realPath));
        if (kind !== "video" && kind !== "image") return send(res, 400, { error: "No thumbnail for this file." });
        const tRaw = Number(url.searchParams.get("t") || 0);
        // Cancel queued/running ffmpeg work as soon as the browser aborts the
        // request (e.g. the user navigated to another folder or opened a file).
        const thumbAbort = new AbortController();
        res.once("close", () => thumbAbort.abort());
        const thumb = await getThumbnail(target.realPath, kind, {
          cacheDir: thumbCacheDir,
          ffmpegAvailable: Boolean(ffmpegAvailable),
          ffmpegBin,
          tSeconds: Number.isFinite(tRaw) && tRaw > 0 ? tRaw : null,
          statInfo: target.stat,
          signal: thumbAbort.signal,
        });
        if (thumbAbort.signal.aborted || res.destroyed) return;
        if (!thumb.ok) return send(res, thumb.status || 404, { error: "No thumbnail available." });
        if (thumb.mode === "raw") {
          const rawHeaders = {
            "Content-Type": thumb.mime,
            "Cache-Control": "private, max-age=3600",
            ...(Number.isFinite(thumb.size) ? { "Content-Length": String(thumb.size) } : {}),
            ...(Number.isFinite(thumb.mtimeMs)
              ? {
                  ETag: `"raw-${Math.round(thumb.mtimeMs)}-${thumb.size || 0}"`,
                  "Last-Modified": new Date(thumb.mtimeMs).toUTCString(),
                }
              : {}),
          };
          if (thumb.mime === "image/svg+xml") {
            // Same sandbox as /api/file: an SVG must never script the theater origin.
            rawHeaders["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
          }
          if (rawHeaders.ETag && req.headers["if-none-match"] === rawHeaders.ETag) {
            res.writeHead(304, { ETag: rawHeaders.ETag, "Cache-Control": rawHeaders["Cache-Control"] });
            return res.end();
          }
          res.writeHead(200, rawHeaders);
          if (req.method === "HEAD") return res.end();
          const stream = createReadStream(thumb.path, { highWaterMark: MEDIA_HIGH_WATER_MARK });
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          return stream.pipe(res);
        }
        return await serveFileRange(req, res, thumb.path, "image/jpeg", {
          "Cache-Control": "private, max-age=86400",
        });
      }

      if (req.method === "GET" && p === "/api/info") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const kind = await classifyFile(target.realPath, path.basename(target.realPath));
        const base = { kind, hasFfmpeg: Boolean(ffmpegAvailable) };
        if ((kind === "video" || kind === "audio") && ffmpegAvailable) {
          const info = await probeMedia(ffmpegBin, target.realPath, { statInfo: target.stat });
          return send(res, 200, {
            ...base,
            duration: info?.duration ?? null,
            width: info?.width ?? null,
            height: info?.height ?? null,
            videoCodec: info?.videoCodec ?? null,
            audioCodec: info?.audioCodec ?? null,
            audioStreams: info?.audioStreams || [],
            subtitleStreams: info?.subtitleStreams || [],
            pixFmt: info?.pixFmt ?? null,
            videoCopy: kind === "video" && Boolean(info) && isCopyableVideo(info),
          });
        }
        return send(res, 200, { ...base, duration: null, width: null, height: null, audioStreams: [], subtitleStreams: [] });
      }

      if (req.method === "GET" && p === "/api/image") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const name = path.basename(target.realPath);
        const kind = await classifyFile(target.realPath, name);
        if (kind !== "image") return send(res, 400, { error: "Not an image." });
        const ext = extOf(name);
        if (NATIVE_IMAGE_EXTS.has(ext)) {
          const extra = { "Cache-Control": "private, max-age=3600" };
          if (mimeOf(name) === "image/svg+xml") {
            // Same sandbox as /api/file: an SVG must never script the theater origin.
            extra["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
          }
          return await serveFileRange(req, res, target.realPath, mimeOf(name), extra, {
            statInfo: target.stat,
            highWaterMark: MEDIA_HIGH_WATER_MARK,
          });
        }
        if (!ffmpegAvailable) {
          return send(res, 415, {
            error: "This image format needs ffmpeg on the Episode Desk computer.",
            code: "FFMPEG_REQUIRED",
          });
        }
        const converted = await convertImageToJpeg(target);
        if (!converted.ok) {
          return send(res, 422, {
            error: "This image couldn’t be converted for viewing.",
            code: "IMAGE_CONVERT_FAILED",
          });
        }
        return await serveFileRange(req, res, converted.path, "image/jpeg", {
          "Cache-Control": "private, max-age=86400",
        });
      }

      if (req.method === "GET" && p === "/api/subtitles") {
        const roots = await rootsNow();
        const data = await listSubtitles(
          roots,
          url.searchParams.get("root") || "lib",
          url.searchParams.get("rel") || "",
          {},
        );
        if (!data.ok) return send(res, data.status || 400, { error: data.error });
        return send(res, 200, data);
      }

      if (req.method === "GET" && p === "/api/sub") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const ext = extOf(target.realPath);
        if (ext !== ".srt" && ext !== ".vtt") {
          return send(res, 400, { error: "Not a subtitle file." });
        }
        const st = target.stat;
        if (st.size > 8 * 1024 * 1024) return send(res, 413, { error: "Subtitle file is too large." });
        const cacheKey = `side|${target.realPath}|${st.size}|${Math.round(st.mtimeMs)}`;
        let vtt = subCache.get(cacheKey);
        if (!vtt) {
          const raw = await readFile(target.realPath, "utf8");
          vtt = toVtt(raw);
          cacheVtt(cacheKey, vtt);
        }
        const etag = `"${createHash("sha1").update(vtt).digest("hex").slice(0, 16)}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, { ETag: etag, "Cache-Control": "private, max-age=3600" });
          return res.end();
        }
        res.writeHead(200, {
          "Content-Type": "text/vtt; charset=utf-8",
          "Cache-Control": "private, max-age=3600",
          ETag: etag,
          Vary: "Accept-Encoding",
        });
        return res.end(vtt);
      }

      if (req.method === "GET" && p === "/api/embedded-sub") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        if (!ffmpegAvailable) {
          return send(res, 415, {
            error: "Subtitles embedded in this file need ffmpeg on the Episode Desk computer.",
            code: "FFMPEG_REQUIRED",
          });
        }
        const info = await probeMedia(ffmpegBin, target.realPath, { statInfo: target.stat });
        const idx = Number(url.searchParams.get("index"));
        const subs = info?.subtitleStreams || [];
        const track = Number.isInteger(idx) ? subs[idx] : null;
        if (!track) return send(res, 404, { error: "That subtitle track was not found." });
        if (!track.text) {
          return send(res, 415, { error: "This subtitle track is image-based and can’t be converted to text." });
        }
        const cacheKey = `${target.realPath}|${Math.round(target.stat.mtimeMs)}|${track.index}`;
        let vtt = subCache.get(cacheKey);
        if (!vtt) {
          let task = subInflight.get(cacheKey);
          if (!task) {
            task = (async () => {
              const r = await captureFfmpeg(ffmpegBin, [
                "-nostdin", "-hide_banner", "-loglevel", "error",
                "-i", target.realPath,
                "-map", `0:s:${track.index}`,
                "-f", "webvtt", "pipe:1",
              ], { timeoutMs: 25000, maxBytes: 8 * 1024 * 1024 });
              if (!r.ok) return null;
              let text = r.stdout;
              if (!/^\s*WEBVTT/.test(text)) text = "WEBVTT\n\n" + text;
              cacheVtt(cacheKey, text);
              return text;
            })().finally(() => subInflight.delete(cacheKey));
            subInflight.set(cacheKey, task);
          }
          vtt = await task;
        }
        if (!vtt) return send(res, 422, { error: "This subtitle track couldn’t be extracted." });
        res.writeHead(200, {
          "Content-Type": "text/vtt; charset=utf-8",
          "Cache-Control": "no-store",
        });
        return res.end(vtt);
      }

      if ((req.method === "GET" || req.method === "HEAD") && p === "/api/file") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const name = path.basename(target.realPath);
        const kind = await classifyFile(target.realPath, name);
        const asAttachment = url.searchParams.get("download") === "1" || !kind;
        if (asAttachment) {
          const headers = {
            "Content-Type": mimeOf(name),
            "Content-Disposition": contentDispositionAttachment(name),
            "Cache-Control": "no-store",
          };
          const info = target.stat;
          res.writeHead(200, { ...headers, "Content-Length": String(info.size) });
          if (req.method === "HEAD") return res.end();
          const stream = createReadStream(target.realPath);
          stream.on("error", () => res.destroy());
          res.on("close", () => stream.destroy());
          return stream.pipe(res);
        }
        const extra = { "Cache-Control": "private, max-age=3600" };
        if (mimeOf(name) === "image/svg+xml") {
          // Never let an SVG run scripts with the theater's origin privileges.
          extra["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
        }
        return await serveFileRange(req, res, target.realPath, mimeOf(name), extra, {
          statInfo: target.stat,
          highWaterMark: MEDIA_HIGH_WATER_MARK,
        });
      }

      if ((req.method === "GET" || req.method === "HEAD") && p === "/api/zip") {
        const roots = await rootsNow();
        const relParam = url.searchParams.get("rel") || "";
        if (!relParam.trim()) {
          return send(res, 400, { error: "Choose a folder to download." });
        }
        const zipRootId = url.searchParams.get("root") || "lib";
        const zipRoot = roots.find((r) => r.id === zipRootId);
        if (
          zipRoot?.kind === "all" &&
          (relParam === "/" || /^[A-Za-z]:[\\/]?$/.test(relParam.trim()))
        ) {
          return send(res, 400, { error: "Choose a folder inside the drive to download." });
        }
        const collected = await collectFolderFiles(roots, zipRootId, relParam, {
          isAborted: () => req.destroyed || res.destroyed,
        });
        if (!collected.ok) {
          if (res.destroyed || req.destroyed) return;
          return send(res, collected.status || 400, { error: collected.error });
        }
        const zipName = `${collected.folderName}.zip`;
        const headers = {
          "Content-Type": "application/zip",
          "Content-Disposition": contentDispositionAttachment(zipName),
          "Cache-Control": "no-store",
        };
        res.writeHead(200, headers);
        if (req.method === "HEAD") return res.end();
        const entries = collected.files.map((f) => ({
          ...f,
          name: `${collected.folderName}/${f.name}`,
        }));
        try {
          await streamZip(res, entries);
          if (!res.writableEnded) res.end();
        } catch {
          if (!res.writableEnded) res.destroy();
        }
        return;
      }

      if ((req.method === "GET" || req.method === "HEAD") && p === "/api/stream") {
        const target = await mediaTarget();
        if (!target.ok) return send(res, target.status || 400, { error: target.error });
        const kind = await classifyFile(target.realPath, path.basename(target.realPath));
        if (kind !== "video" && kind !== "audio") {
          return send(res, 400, { error: "This file cannot be streamed." });
        }
        // Any video can be converted on demand — non-native containers by
        // default, and native containers when the browser rejects their codec
        // or an audio/quality choice needs remuxing.
        const qParam = String(url.searchParams.get("q") || "").toLowerCase();
        const quality = qParam === "low" || qParam === "saver" ? "low" : "normal";
        const audioParam = url.searchParams.get("a");
        const subParam = url.searchParams.get("sub");
        const streamingChoice =
          qParam === "low" ||
          qParam === "saver" ||
          qParam === "high" ||
          (audioParam != null && audioParam !== "") ||
          (subParam != null && subParam !== "");
        const startSec = Math.max(0, Number(url.searchParams.get("t") || 0) || 0);
        const wantAudioConvert = kind === "audio" && url.searchParams.get("convert") === "1";
        const wantConvert =
          kind === "video" && (url.searchParams.get("convert") === "1" || streamingChoice);

        if (wantAudioConvert) {
          if (!ffmpegAvailable) {
            return send(res, 415, {
              error: "This format needs ffmpeg on the Episode Desk computer.",
              code: "FFMPEG_REQUIRED",
            });
          }
          if (req.destroyed || res.destroyed) return;
          if (req.method === "HEAD") {
            res.writeHead(200, {
              "Content-Type": "audio/mp4",
              "Cache-Control": "no-store",
              "Accept-Ranges": "none",
            });
            return res.end();
          }
          const args = buildAudioConversionArgs(target.realPath, startSec, quality);
          const result = await transcodeLimit(() =>
            runConversionAttempt(req, res, ffmpegBin, args, 20000, "audio/mp4"),
          );
          if (result.status === "done" || result.status === "aborted") return;
          if (!res.headersSent && !res.destroyed) {
            return send(res, 422, {
              error: "This audio file couldn’t be converted. It may be damaged or use an unsupported codec.",
              code: "CONVERT_FAILED",
            });
          }
          if (!res.writableEnded) res.destroy();
          return;
        }

        if (wantConvert) {
          if (!ffmpegAvailable) {
            return send(res, 415, {
              error: "This format needs ffmpeg on the Episode Desk computer.",
              code: "FFMPEG_REQUIRED",
            });
          }
          if (req.destroyed || res.destroyed) return;
          // HEAD probes must not spawn ffmpeg or hardware-encoder tests.
          if (req.method === "HEAD") {
            res.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store" });
            return res.end();
          }
          const info = await probeMedia(ffmpegBin, target.realPath, { statInfo: target.stat });
          if (req.destroyed || res.destroyed) return;
          let audioIndex = 0;
          if (audioParam != null && audioParam !== "") {
            if (!info || !info.audioStreams.length) {
              return send(res, 400, { error: "This video has no selectable audio tracks." });
            }
            const n = Number(audioParam);
            if (!Number.isInteger(n) || n < 0 || n >= info.audioStreams.length) {
              return send(res, 400, { error: "Unknown audio track." });
            }
            audioIndex = n;
          }
          const plan = makeConversionPlan(info, audioIndex, quality);
          if (startSec > 0) {
            // Input-side seeking with stream copy starts at the preceding
            // keyframe (or desyncs A/V), so offset seeks re-encode instead.
            plan.videoCopy = false;
            plan.audioCopy = false;
          }
          const hwEncoder = plan.videoCopy ? null : await detectHwEncoder(ffmpegBin);
          if (req.destroyed || res.destroyed) return;
          return streamConverted(req, res, ffmpegBin, target.realPath, plan, { startSec, hwEncoder });
        }
        return await serveFileRange(req, res, target.realPath, mimeOf(target.realPath), {
          "Cache-Control": "private, max-age=3600",
        }, {
          statInfo: target.stat,
          highWaterMark: MEDIA_HIGH_WATER_MARK,
        });
      }

      res.writeHead(404, { "Content-Type": "text/plain" });
      return res.end("Not found");
    } catch {
      try {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "The theater hit an unexpected error." }));
        } else {
          res.destroy();
        }
      } catch {
        res.destroy();
      }
    }
  });

  const listenOn = (port) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, host);
    });

  const wantedPort = Number.isInteger(Number(preferredPort)) ? Number(preferredPort) : 0;
  try {
    await listenOn(wantedPort > 0 ? wantedPort : 0);
  } catch (err) {
    // The persisted port may be busy (another app, or a previous theater that
    // has not released it yet): fall back to an ephemeral port.
    if (wantedPort > 0 && err?.code === "EADDRINUSE") await listenOn(0);
    else throw err;
  }
  const port = server.address().port;
  const lanHost = lanAddress();
  // Long-lived keep-alive sockets cut connection setup overhead for thumbnail
  // bursts and video Range requests over Wi-Fi.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;

  // Warm the static shell cache, ffmpeg detection and hardware-encoder probe
  // after listening so the first folder open / first conversion starts fast.
  const WARM_STATIC = [
    "index.html",
    "app.js",
    "player.js",
    "ui.js",
    "resume.js",
    "theater.css",
    "materials.css",
    "appearance.js",
    "optical.js",
    "cracks.js",
    "elastic.js",
    "pdf-viewer.js",
    "pdf-viewer.css",
    "sw.js",
    "manifest.webmanifest",
    "vendor/qrcode.mjs",
  ];
  void (async () => {
    await Promise.allSettled(WARM_STATIC.map((name) => getStaticEntry(path.join(THEATER_DIR, name))));
    try {
      if (ffmpegAvailable === null) {
        ffmpegAvailable = Boolean(await detectFfmpeg(ffmpegBin));
      }
    } catch {
      if (ffmpegAvailable === null) ffmpegAvailable = false;
    }
    if (ffmpegAvailable) {
      try {
        await detectHwEncoder(ffmpegBin);
      } catch {}
    }
  })();

  function info() {
    return {
      active: true,
      pin,
      port,
      url: `http://${lanHost}:${port}/`,
      lanUrl: `http://${lanHost}:${port}/?pin=${pin}`,
      host: lanHost,
      sessions: listSessions(),
      idleLockMin: idleLockMinutes(),
    };
  }

  return {
    server,
    port,
    info,
    listSessions,
    revokeSession,
    regeneratePin() {
      pin = randomPin();
      // Existing sessions stay valid (the user may be mid-movie); new devices
      // need the fresh PIN.
      return pin;
    },
    async close() {
      sessions.clear();
      loginState.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function readJson(req) {
  const raw = await readBody(req, 16 * 1024);
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function readBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

export { randomPin, lanAddress };
