// Firn Theater — filesystem layer.
//
// Everything the LAN theater is allowed to see goes through this module:
// resolving allowed roots, safe path containment (symlink-aware), classifying
// media, listing directories, discovering sidecar subtitles and picking folder
// preview thumbnails. Nothing here decides HTTP; it only answers questions
// about paths the caller has already been authenticated for.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const VIDEO_EXTS = new Set([
  ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".wmv", ".flv", ".ts",
  ".m2ts", ".mts", ".mpg", ".mpeg", ".3gp", ".3g2", ".ogv", ".vob", ".rmvb",
  ".asf", ".divx", ".f4v", ".rm", ".mxf", ".dv", ".wtv", ".mpg4", ".ts2",
  ".mpv", ".mpe", ".ogm", ".amv", ".m2v", ".m4p", ".mod", ".tod", ".trp",
  ".h264", ".264", ".hevc", ".265",
]);

export const IMAGE_EXTS = new Set([
  ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif", ".tif", ".tiff",
  ".heic", ".heif", ".svg", ".jfif", ".ico",
]);

export const AUDIO_EXTS = new Set([
  ".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".oga", ".opus", ".wma",
  ".alac", ".aiff", ".aif", ".mka", ".m4b", ".ape", ".mid", ".midi",
]);

export const SUBTITLE_EXTS = new Set([".srt", ".vtt"]);

// Containers every modern browser (and most TV browsers) can play natively.
// Everything else asks the server for a compatible remux/transcode when ffmpeg
// is available.
export const NATIVE_VIDEO_EXTS = new Set([".mp4", ".m4v", ".webm", ".ogv"]);

// Audio containers/codecs browsers can generally play directly.
export const AUDIO_NATIVE_EXTS = new Set([
  ".mp3", ".m4a", ".m4b", ".aac", ".flac", ".wav", ".ogg", ".oga", ".opus",
]);

export function isNativeAudio(name) {
  return AUDIO_NATIVE_EXTS.has(extOf(name));
}

export const MIME_BY_EXT = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".ogm": "video/ogg",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
  ".wmv": "video/x-ms-wmv",
  ".flv": "video/x-flv",
  ".ts": "video/mp2t",
  ".m2ts": "video/mp2t",
  ".mts": "video/mp2t",
  ".trp": "video/mp2t",
  ".mpg": "video/mpeg",
  ".mpeg": "video/mpeg",
  ".m2v": "video/mpeg",
  ".mpv": "video/mpeg",
  ".mpe": "video/mpeg",
  ".mod": "video/mpeg",
  ".tod": "video/mpeg",
  ".3gp": "video/3gpp",
  ".3g2": "video/3gpp2",
  ".vob": "video/dvd",
  ".rmvb": "application/vnd.rn-realmedia-vbr",
  ".asf": "video/x-ms-asf",
  ".f4v": "video/x-f4v",
  ".mxf": "application/mxf",
  ".amv": "video/x-amv",
  ".m4p": "video/mp4",
  ".h264": "video/h264",
  ".264": "video/h264",
  ".hevc": "video/h265",
  ".265": "video/h265",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/ogg",
  ".wma": "audio/x-ms-wma",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
  ".mka": "audio/x-matroska",
  ".pdf": "application/pdf",
};

export function extOf(name) {
  return path.extname(String(name || "")).toLowerCase();
}

export function kindOf(name) {
  const ext = extOf(name);
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (ext === ".pdf") return "pdf";
  if (SUBTITLE_EXTS.has(ext)) return "subtitle";
  return null;
}

export function mimeOf(name) {
  return MIME_BY_EXT[extOf(name)] || "application/octet-stream";
}

export function isNativeVideo(name) {
  return NATIVE_VIDEO_EXTS.has(extOf(name));
}

/**
 * ".ts" and ".mts" are ambiguous: TypeScript source files in a Downloads
 * folder are far more common than raw MPEG transport streams. MPEG-TS packets
 * start with sync byte 0x47 every 188 bytes, so peek at the header to decide.
 */
async function isTransportStream(targetPath) {
  let fh;
  try {
    fh = await open(targetPath, "r");
    const buf = Buffer.alloc(400);
    const { bytesRead } = await fh.read(buf, 0, 400, 0);
    // Classic 188-byte MPEG-TS packets.
    if (bytesRead >= 188 && buf[0] === 0x47) {
      if (bytesRead < 189 || buf[188] === 0x47) return true;
    }
    // M2TS / AVCHD: 192-byte packets with a 4-byte timecode prefix, so sync
    // bytes sit at offset 4 and 4 + 192 = 196.
    if (bytesRead >= 197 && buf[4] === 0x47 && buf[196] === 0x47) return true;
    return false;
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export async function classifyFile(targetPath, name) {
  const ext = extOf(name);
  if (ext === ".ts" || ext === ".mts") {
    return (await isTransportStream(targetPath)) ? "video" : null;
  }
  return kindOf(name);
}

function stableHash(value, length = 10) {
  return createHash("sha1").update(String(value)).digest("hex").slice(0, length);
}

/** Normalize a user-entered folder path; returns null when unusable. */
export function cleanFolderPath(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  if (!path.isAbsolute(trimmed)) return null;
  return path.normalize(trimmed);
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

// Natural, case-insensitive name ordering. Building an Intl.Collator once is
// dramatically cheaper than passing options to localeCompare on every compare
// (large folders sort thousands of entries).
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
function compareNames(a, b) {
  return NAME_COLLATOR.compare(a, b);
}

// realpath() on Windows resolves junctions and is comparatively expensive.
// Use the cache only for internal directory scanning; containment decisions
// for media/file requests re-validate with a fresh realpath().
const realpathCache = new Map(); // path -> { at, real }
const REALPATH_TTL_MS = 5000;
const REALPATH_CACHE_MAX = 2048;
async function cachedRealpath(target, ttlMs = REALPATH_TTL_MS) {
  const now = Date.now();
  const hit = realpathCache.get(target);
  if (hit && now - hit.at < ttlMs) return hit.real;
  const real = await realpath(target);
  realpathCache.set(target, { at: now, real });
  if (realpathCache.size > REALPATH_CACHE_MAX) {
    const oldest = realpathCache.keys().next().value;
    if (oldest) realpathCache.delete(oldest);
  }
  return real;
}

/**
 * Turn persisted preferences into the roots this theater may browse.
 * `all` is represented as { kind: "all", id: "all" }; on Windows it starts as
 * a synthetic drive list, everywhere else it is the filesystem root.
 */
export async function buildRoots(prefs, libraryFolder) {
  const roots = [];
  if (typeof libraryFolder === "string" && libraryFolder.trim()) {
    const lib = path.resolve(libraryFolder.trim());
    roots.push({
      id: "lib",
      kind: "library",
      label: "Episode Desk",
      path: lib,
    });
  }
  const seen = new Set(roots.map((r) => (process.platform === "win32" ? r.path.toLowerCase() : r.path)));
  // Sort shallow-first so a parent added after its child still wins the
  // containment check and the redundant child is folded away.
  const custom = (Array.isArray(prefs?.theaterFolders) ? prefs.theaterFolders : [])
    .map((raw) => cleanFolderPath(raw))
    .filter(Boolean)
    .sort((a, b) => a.length - b.length);
  for (const cleaned of custom) {
    const key = process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
    if (seen.has(key)) continue;
    seen.add(key);
    let isDir = false;
    try {
      isDir = (await stat(cleaned)).isDirectory();
    } catch {}
    if (!isDir) continue;
    // Skip folders nested inside another custom folder: the outer one already
    // grants access and listing a duplicate root only clutters the UI.
    const coveredByEarlier = [...seen].some((other) => {
      if (other === key) return false;
      return isInside(other, key);
    });
    if (coveredByEarlier) {
      seen.delete(key);
      continue;
    }
    roots.push({
      id: "f-" + stableHash(key),
      kind: "folder",
      label: path.basename(cleaned) || cleaned,
      path: cleaned,
    });
  }
  if (prefs?.theaterAll) {
    roots.push({
      id: "all",
      kind: "all",
      label: "This PC",
      path: process.platform === "win32" ? "" : path.parse(process.cwd()).root || "/",
    });
  }
  // Remember the canonical path (symlinks/junctions resolved) so relative
  // client paths and breadcrumbs are always computed from the real location.
  await Promise.all(
    roots.map(async (root) => {
      if (root.kind === "all" && !root.path) return;
      try {
        root.real = await cachedRealpath(root.path);
      } catch {
        root.real = root.path;
      }
    }),
  );
  return roots;
}

export function publicRoot(root) {
  return { id: root.id, kind: root.kind, label: root.label, path: root.kind === "all" ? null : root.path };
}

let windowsDrivesCache = { at: 0, drives: [] };
function listWindowsDrives() {
  if (Date.now() - windowsDrivesCache.at < 10_000) return windowsDrivesCache.drives;
  const drives = [];
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    const drive = `${letter}:\\`;
    if (existsSync(drive)) drives.push(drive);
  }
  windowsDrivesCache = { at: Date.now(), drives };
  return drives;
}

function isSkippedEntry(name) {
  if (!name) return true;
  if (name.startsWith(".")) return true;
  if (name.startsWith("$")) return true;
  const lower = name.toLowerCase();
  if (lower === "system volume information" || lower === "config.msi") return true;
  return false;
}

/**
 * Resolve a client (rootId, rel) pair into a concrete absolute path after
 * containment checks. Returns { ok, path, root, realBase } or { ok:false, status, error }.
 */
export async function resolveTarget(roots, rootId, rel) {
  const root = roots.find((r) => r.id === rootId);
  if (!root) return { ok: false, status: 404, error: "This location is not shared." };
  const cleanRel = typeof rel === "string" ? rel : "";
  if (cleanRel.includes("\0")) return { ok: false, status: 400, error: "Invalid path." };

  if (root.kind === "all" && process.platform === "win32") {
    if (!cleanRel) return { ok: true, root, path: null, realBase: null, synthetic: true };
    // Drive-qualified only: reject UNC shares (\servershare) and drive-relative paths.
    if (!/^[a-zA-Z]:[\\/]/.test(cleanRel)) return { ok: false, status: 400, error: "Invalid path." };
    const target = path.resolve(cleanRel);
    // Only allow drive-qualified paths that actually exist.
    try {
      const real = await realpath(target);
      return { ok: true, root, path: target, realPath: real, realBase: null };
    } catch {
      return { ok: false, status: 404, error: "That folder no longer exists." };
    }
  }

  let base = root.path;
  if (!base) return { ok: false, status: 404, error: "This location is not available." };
  base = path.resolve(base);
  let realBase;
  try {
    // Resolve the canonical root fresh on demand; reuses the path from
    // buildRoots() when available so only the target needs realpath().
    realBase = root.real ? path.resolve(root.real) : await realpath(base);
  } catch {
    return { ok: false, status: 404, error: "This folder is no longer available." };
  }

  let candidate;
  if (root.kind === "all") {
    // POSIX: rel may be empty (the root itself) or absolute/relative inside /.
    candidate = cleanRel
      ? path.isAbsolute(cleanRel)
        ? path.resolve(cleanRel)
        : path.resolve(realBase, cleanRel)
      : realBase;
  } else {
    if (path.isAbsolute(cleanRel)) {
      // Accept absolute paths only when they are inside the root.
      candidate = path.resolve(cleanRel);
    } else {
      candidate = path.resolve(realBase, cleanRel);
    }
  }

  if (root.kind !== "all" && !isInside(base, candidate) && !isInside(realBase, candidate)) {
    return { ok: false, status: 403, error: "That path is outside the allowed folders." };
  }
  let real;
  try {
    // Fresh resolution: a junction/symlink swapped in after the root was
    // approved must be caught before any file is opened or streamed.
    real = await realpath(candidate);
  } catch {
    return { ok: false, status: 404, error: "That item no longer exists." };
  }
  if (root.kind !== "all" && !isInside(realBase, real)) {
    // A symlink or junction pointing outside the allowed folder.
    return { ok: false, status: 403, error: "That path is outside the allowed folders." };
  }
  return { ok: true, root, path: candidate, realPath: real, realBase };
}

/** Convert an absolute path inside the root into the client-facing rel form. */
export function clientRel(root, absolutePath) {
  if (root.kind === "all") {
    if (process.platform === "win32") return path.resolve(absolutePath);
    const realRoot = root.real || root.path || "/";
    const rel = path.relative(realRoot, absolutePath);
    // Empty string means the root itself; keep "." out of URLs.
    return rel === "" ? "" : rel.split(path.sep).join("/");
  }
  const base = root.real || root.path;
  const rel = path.relative(base, absolutePath);
  return rel.split(path.sep).join("/");
}

const LANG_NAMES = {
  en: "English", eng: "English", es: "Español", spa: "Español", fr: "Français",
  fre: "Français", fra: "Français", de: "Deutsch", ger: "Deutsch", deu: "Deutsch",
  pt: "Português", por: "Português", it: "Italiano", ita: "Italiano",
  ar: "العربية", ara: "العربية", hi: "हिन्दी", hin: "हिन्दी", id: "Indonesia",
  ind: "Indonesia", ja: "日本語", jpn: "日本語", zh: "中文", chi: "中文",
  zho: "中文", ru: "Русский", rus: "Русский", ko: "한국어", kor: "한국어",
  tr: "Türkçe", tur: "Türkçe", nl: "Nederlands", dut: "Nederlands",
  pl: "Polski", pol: "Polski", sv: "Svenska", swe: "Svenska",
  no: "Norsk", nb: "Norsk", da: "Dansk", dan: "Dansk", fi: "Suomi",
  fin: "Suomi", cs: "Čeština", ces: "Čeština", el: "Ελληνικά", ell: "Ελληνικά",
  he: "עברית", heb: "עברית", th: "ไทย", tha: "ไทย", vi: "Tiếng Việt",
  vie: "Tiếng Việt", uk: "Українська", ukr: "Українська", ro: "Română",
  hu: "Magyar", hun: "Magyar", ms: "Melayu", msa: "Melayu", fil: "Filipino",
};

export function languageLabel(code) {
  if (!code) return "Subtitles";
  const base = String(code).toLowerCase().split(/[-_]/)[0];
  return LANG_NAMES[base] || code.toUpperCase();
}

/**
 * Pre-extract subtitle siblings once per directory so matching a video does
 * not rescan every sibling file. Returns [{ file, ext, base, lowerBase }].
 */
export function buildSubtitleEntries(names) {
  const out = [];
  for (const file of names) {
    const ext = extOf(file);
    if (!SUBTITLE_EXTS.has(ext)) continue;
    const base = file.slice(0, file.length - ext.length);
    out.push({ file, ext, base, lowerBase: base.toLowerCase() });
  }
  return out;
}

function sidecarsFromEntries(fileName, subtitleEntries) {
  const ext = extOf(fileName);
  const base = fileName.slice(0, fileName.length - ext.length);
  const lowerBase = base.toLowerCase();
  const out = [];
  for (const sib of subtitleEntries) {
    const lowerSibBase = sib.lowerBase;
    if (lowerSibBase === lowerBase) {
      out.push({ file: sib.file, lang: "und", label: "Subtitles" });
      continue;
    }
    if (lowerSibBase.startsWith(lowerBase + ".")) {
      const code = sib.base.slice(base.length + 1);
      if (/^[a-zA-Z]{2,3}(?:[-_][a-zA-Z]{2,4})?$/.test(code)) {
        out.push({ file: sib.file, lang: code, label: languageLabel(code) });
      }
    }
  }
  // Prefer .vtt over .srt for the same language, then sort by label.
  const byLang = new Map();
  for (const s of out) {
    const prev = byLang.get(s.lang);
    if (!prev || extOf(s.file) === ".vtt") byLang.set(s.lang, s);
  }
  return [...byLang.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Sidecar subtitles for a video entry: `<base>.srt`, `<base>.<lang>.srt`,
 * and the same with `.vtt`. `siblingNames` is the list of sibling file names.
 */
export function findSidecars(fileName, siblingNames) {
  return sidecarsFromEntries(fileName, buildSubtitleEntries(siblingNames));
}

async function statSafe(target) {
  try {
    return await stat(target);
  } catch {
    return null;
  }
}

// Directory listings are cached briefly so pagination, back-navigation and
// repeated opens avoid re-reading and re-stat-ing the whole folder. Entries
// get their size/mtime filled lazily for the requested page only.
const dirCache = new Map(); // key -> { at, dirMtimeMs, ... }
const DIR_CACHE_TTL_MS = 8000;
const DIR_CACHE_MAX = 160;

function cacheDirectory(key, value) {
  dirCache.set(key, value);
  if (dirCache.size > DIR_CACHE_MAX) {
    const oldest = dirCache.keys().next().value;
    if (oldest && oldest !== key) dirCache.delete(oldest);
  }
}

/** Fill size/mtime on the entries that are actually returned to the client. */
async function hydrateEntries(entries, dirPath) {
  // Bounded concurrency: 200 parallel stat() calls would flood libuv's small
  // thread pool and delay media/thumbnail requests.
  let cursor = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      const entry = entries[cursor];
      cursor += 1;
      if (entry.type === "folder") {
        if (entry.mtime == null) {
          const st = await statSafe(path.join(dirPath, entry.name));
          if (st) entry.mtime = st.mtimeMs;
        }
        continue;
      }
      if (entry.size == null) {
        const st = await statSafe(path.join(dirPath, entry.name));
        if (st && st.isFile()) {
          entry.size = st.size;
          entry.mtime = st.mtimeMs;
          delete entry.missing;
        } else {
          entry.missing = true;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(12, entries.length)) }, worker));
  return entries.filter((entry) => !entry.missing);
}

/**
 * List one directory. Media only (videos, images, audio, PDFs); folders are
 * always listed. Returns entries plus informative hidden counts so an empty
 * folder can explain why it looks empty.
 */
export async function listDirectory(roots, rootId, rel, opts = {}) {
  const resolved = await resolveTarget(roots, rootId, rel);
  if (!resolved.ok) return resolved;
  const { root } = resolved;

  // Windows "This PC" synthetic root: list drive letters.
  if (resolved.synthetic) {
    const drives = listWindowsDrives();
    const entries = drives.map((drive) => ({
      type: "folder",
      name: drive.slice(0, 2),
      rel: drive,
      isDrive: true,
    }));
    return {
      ok: true,
      root: publicRoot(root),
      rel: "",
      displayPath: "This PC",
      crumbs: [{ label: "This PC", rel: "" }],
      entries,
      hiddenCount: 0,
      total: entries.length,
      totalAll: entries.length,
      offset: 0,
      limit: 0,
      hasMore: false,
    };
  }

  const dirPath = resolved.realPath;
  const cacheKey = `${root.id}|${dirPath}`;
  let listing = null;
  const cached = dirCache.get(cacheKey);
  if (cached && Date.now() - cached.at < DIR_CACHE_TTL_MS) {
    const st = await statSafe(dirPath);
    if (st && st.isDirectory() && st.mtimeMs === cached.dirMtimeMs) listing = cached;
    else dirCache.delete(cacheKey);
  }

  if (!listing) {
    let dirents;
    try {
      dirents = await readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      const code = err?.code;
      if (code === "EACCES" || code === "EPERM") {
        return { ok: false, status: 403, error: "This folder is not readable." };
      }
      return { ok: false, status: 404, error: "That folder no longer exists." };
    }
    const dirStat = await statSafe(dirPath);

    const visible = dirents.filter((d) => !isSkippedEntry(d.name));
    const folders = [];
    const mediaDirents = [];
    let hiddenCount = 0;

    for (const d of visible) {
      let isDir = d.isDirectory();
      let isFile = d.isFile();
      if (d.isSymbolicLink()) {
        const childAbs = path.join(dirPath, d.name);
        const st = await statSafe(childAbs);
        if (!st) continue;
        // A symlink/junction inside an allowed folder must not escape the root.
        if (root.kind !== "all" && resolved.realBase) {
          let realChild;
          try {
            realChild = await cachedRealpath(childAbs);
          } catch {
            continue;
          }
          if (!isInside(resolved.realBase, realChild)) {
            hiddenCount += 1;
            continue;
          }
        }
        isDir = st.isDirectory();
        isFile = st.isFile();
      }
      if (isDir) {
        folders.push(d);
      } else if (isFile) {
        // ".ts"/".mts" need a header peek; every other extension is decided by name.
        const kind =
          extOf(d.name) === ".ts" || extOf(d.name) === ".mts"
            ? await classifyFile(path.join(dirPath, d.name), d.name)
            : kindOf(d.name);
        if (kind && kind !== "subtitle") mediaDirents.push({ d, kind });
        else hiddenCount += 1;
      }
    }

    const subtitleEntries = buildSubtitleEntries(visible.map((d) => d.name));
    const fileEntries = mediaDirents.map(({ d, kind }) => {
      const abs = path.join(dirPath, d.name);
      const entry = {
        type: "file",
        name: d.name,
        rel: clientRel(root, abs),
        kind,
        ext: extOf(d.name),
        size: null,
        mtime: null,
        native: kind === "video" ? isNativeVideo(d.name) : kind === "audio" ? isNativeAudio(d.name) : true,
      };
      if (kind === "video") {
        const sidecars = sidecarsFromEntries(d.name, subtitleEntries);
        if (sidecars.length) {
          entry.subtitles = sidecars.map((s) => ({
            rel: clientRel(root, path.join(dirPath, s.file)),
            lang: s.lang,
            label: s.label,
          }));
        }
      }
      return entry;
    });

    const folderEntries = folders.map((d) => {
      const abs = path.join(dirPath, d.name);
      return {
        type: "folder",
        name: d.name,
        rel: clientRel(root, abs),
        mtime: null,
      };
    });

    folderEntries.sort((a, b) => compareNames(a.name, b.name));
    const allEntries = [...folderEntries, ...fileEntries];
    allEntries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return compareNames(a.name, b.name);
    });

    const counts = { folders: folderEntries.length, videos: 0, images: 0, audio: 0, pdfs: 0 };
    for (const entry of fileEntries) {
      if (entry.kind === "video") counts.videos += 1;
      else if (entry.kind === "image") counts.images += 1;
      else if (entry.kind === "audio") counts.audio += 1;
      else if (entry.kind === "pdf") counts.pdfs += 1;
    }

    // Breadcrumbs derived from the resolved path.
    const crumbs = [];
    if (root.kind === "all") {
      if (process.platform === "win32") {
        const parsed = path.parse(dirPath);
        crumbs.push({ label: root.label, rel: "" });
        crumbs.push({ label: parsed.root.slice(0, 2), rel: parsed.root });
        const rest = dirPath.slice(parsed.root.length);
        let acc = parsed.root;
        for (const part of rest.split(path.sep).filter(Boolean)) {
          acc = path.join(acc, part);
          crumbs.push({ label: part, rel: clientRel(root, acc) });
        }
      } else {
        crumbs.push({ label: root.label, rel: "" });
        let acc = root.path || "/";
        if (path.resolve(dirPath) !== path.resolve(acc)) {
          for (const part of path.relative(acc, dirPath).split(path.sep).filter(Boolean)) {
            acc = path.join(acc, part);
            crumbs.push({ label: part, rel: clientRel(root, acc) });
          }
        }
      }
    } else {
      crumbs.push({ label: root.label, rel: "" });
      const rootBase = resolved.realBase || root.real || root.path;
      const relPath = path.relative(rootBase, dirPath);
      if (relPath && !relPath.startsWith("..")) {
        let acc = rootBase;
        for (const part of relPath.split(path.sep).filter(Boolean)) {
          acc = path.join(acc, part);
          crumbs.push({ label: part, rel: clientRel(root, acc) });
        }
      }
    }

    listing = {
      at: Date.now(),
      dirMtimeMs: dirStat?.mtimeMs ?? null,
      rootPublic: publicRoot(root),
      rel: clientRel(root, dirPath),
      displayPath: dirPath,
      crumbs,
      allEntries,
      folderEntries,
      counts,
      hiddenCount,
    };
    cacheDirectory(cacheKey, listing);
  }

  // Filter + sort + page (all optional; with no options the full listing is
  // returned exactly as before so existing API consumers keep working).
  const needle = String(opts.q || "").trim().toLowerCase();
  const dir = opts.sortDir === "desc" ? -1 : 1;
  const matched = needle
    ? listing.allEntries.filter((e) => e.name.toLowerCase().includes(needle))
    : listing.allEntries;
  const ordered = dir === 1 ? matched : matched.slice().sort((a, b) => {
    if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
    return dir * compareNames(a.name, b.name);
  });
  const total = ordered.length;
  const rawOffset = Number.isFinite(Number(opts.offset)) ? Math.max(0, Math.floor(Number(opts.offset))) : 0;
  const rawLimit = Number.isFinite(Number(opts.limit)) ? Math.max(0, Math.floor(Number(opts.limit))) : 0;
  const offset = Math.min(rawOffset, total);
  const page = rawLimit > 0 ? ordered.slice(offset, offset + rawLimit) : ordered.slice(offset);
  // Drop entries that vanished between readdir() and stat().
  const hydrated = await hydrateEntries(page, dirPath);
  const missingCount = page.length - hydrated.length;
  const hasMore = offset + page.length < total;

  return {
    ok: true,
    root: listing.rootPublic,
    rel: listing.rel,
    displayPath: listing.displayPath,
    crumbs: listing.crumbs,
    entries: hydrated,
    total,
    totalAll: listing.allEntries.length,
    offset,
    limit: rawLimit,
    hasMore,
    hiddenCount: listing.hiddenCount,
    counts: listing.counts,
  };
}

/* ---------------------------------------------------------------------------
   Recursive scanning for cross-folder search and smart views ("All videos",
   "All images", "Recent"). Symlinks are never followed, hidden/system entries
   are skipped, and every scan has depth, entry-count and wall-clock budgets so
   a huge share can never hang a request.
   --------------------------------------------------------------------------- */
const SCAN_DEFAULT_BUDGET_MS = 2500;
const SCAN_DEFAULT_MAX_VISITED = 8000;
const SCAN_DEFAULT_MAX_DEPTH = 8;
const SCAN_RECENT_CANDIDATES = 2000;

function scanSortName(a, b) {
  return compareNames(a, b);
}

function kindFromSmartView(view) {
  if (view === "videos") return "video";
  if (view === "images") return "image";
  if (view === "audio") return "audio";
  return null;
}

/**
 * Scan shared roots for media matching a query (mode "search") or a smart
 * view (mode "smart": view videos|images|audio|recent). Returns
 * { ok:true, entries, scanned, truncated, hint? } or an error object.
 *
 * opts: { scope: "root"|"all", rootId, rel, q, mode, view, kind, limit,
 *         budgetMs, maxVisited, maxDepth }
 */
const scanCache = new Map(); // key -> { at, data }
const SCAN_CACHE_TTL_MS = 10_000;
const SCAN_CACHE_MAX = 80;

export async function scanMedia(roots, opts = {}) {
  const key = JSON.stringify([
    opts.scope,
    opts.rootId,
    opts.rel,
    opts.q,
    opts.mode,
    opts.view,
    opts.kind,
    opts.limit,
    roots.map((r) => `${r.id}:${r.real || r.path || ""}`),
  ]);
  const hit = scanCache.get(key);
  if (hit && Date.now() - hit.at < SCAN_CACHE_TTL_MS) return hit.data;
  const data = await scanMediaCore(roots, opts);
  // Only cache complete results: a budget-truncated or hint-only scan should
  // retry fresh rather than pinning an incomplete list for several seconds.
  if (data?.ok && !data.aborted && !data.truncated && !data.hint) {
    scanCache.set(key, { at: Date.now(), data });
    if (scanCache.size > SCAN_CACHE_MAX) {
      const oldest = scanCache.keys().next().value;
      if (oldest && oldest !== key) scanCache.delete(oldest);
    }
  }
  return data;
}

async function scanMediaCore(roots, opts = {}) {
  const isAborted = typeof opts.isAborted === "function" ? opts.isAborted : () => false;
  const scope = opts.scope === "all" ? "all" : "root";
  const mode = opts.mode === "smart" ? "smart" : "search";
  const view = mode === "smart" ? String(opts.view || "videos") : null;
  const recent = mode === "smart" && view === "recent";
  const needle = mode === "search" ? String(opts.q || "").trim().toLowerCase() : "";
  const explicitKind =
    mode === "smart"
      ? kindFromSmartView(view)
      : opts.kind && opts.kind !== "all"
        ? String(opts.kind)
        : null;
  const limit = Math.max(1, Math.min(500, Math.floor(Number(opts.limit) || 200)));
  const budgetMs = Math.max(200, Math.min(8000, Number(opts.budgetMs) || SCAN_DEFAULT_BUDGET_MS));
  const maxVisited = Math.max(100, Math.min(20000, Number(opts.maxVisited) || SCAN_DEFAULT_MAX_VISITED));
  const maxDepth = Math.max(0, Math.min(16, Number(opts.maxDepth) || SCAN_DEFAULT_MAX_DEPTH));
  const startedAt = Date.now();
  const timeUp = () => Date.now() - startedAt > budgetMs;

  if (mode === "search" && !needle) return { ok: true, entries: [], scanned: 0, truncated: false };

  const targets = [];
  if (scope === "all") {
    // "All shared folders" means the library + approved folders. The whole-PC
    // root is deliberately excluded here: recursively walking every drive is
    // never safe to do implicitly.
    for (const r of roots) {
      if (r.kind === "all") continue;
      targets.push({ root: r, startRel: "" });
    }
  } else {
    const root = roots.find((r) => r.id === opts.rootId);
    if (!root) return { ok: false, status: 404, error: "This location is not shared." };
    targets.push({ root, startRel: typeof opts.rel === "string" ? opts.rel : "" });
  }

  let scanned = 0;
  let truncated = false;
  const collected = [];
  const candidateCap = recent ? SCAN_RECENT_CANDIDATES : limit;

  for (const target of targets) {
    if (isAborted()) return { ok: true, entries: [], scanned, truncated: false, aborted: true };
    if (timeUp()) {
      truncated = true;
      break;
    }
    const resolved = await resolveTarget(roots, target.root.id, target.startRel);
    if (!resolved.ok) {
      if (scope === "root") return resolved;
      continue;
    }
    if (resolved.synthetic || (resolved.root.kind === "all" && !target.startRel)) {
      // Windows "This PC" drive list, or POSIX "/" — walking every drive is
      // never implicit; ask the user to open a folder first.
      return {
        ok: true,
        entries: [],
        scanned: 0,
        truncated: false,
        hint: "Open a folder or drive first to search inside it.",
      };
    }
    const baseDir = resolved.realPath;
    const root = resolved.root;
    const candidates = [];
    const stack = [{ dir: baseDir, depth: 0 }];
    while (stack.length && !truncated) {
      if (isAborted()) return { ok: true, entries: [], scanned, truncated: false, aborted: true };
      if (timeUp() || scanned >= maxVisited) {
        truncated = true;
        break;
      }
      const { dir, depth } = stack.pop();
      let dirents;
      try {
        dirents = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      dirents.sort((a, b) => scanSortName(a.name, b.name));
      const subtitleEntries = buildSubtitleEntries(dirents.map((d) => d.name));
      const subdirs = [];
      for (const d of dirents) {
        if (isSkippedEntry(d.name)) continue;
        // Never follow links/junctions during recursive scans.
        if (d.isSymbolicLink()) continue;
        const abs = path.join(dir, d.name);
        if (d.isDirectory()) {
          if (depth < maxDepth) subdirs.push({ dir: abs, depth: depth + 1 });
          continue;
        }
        if (!d.isFile()) continue;
        scanned += 1;
        const ext = extOf(d.name);
        const kind = ext === ".ts" || ext === ".mts" ? await classifyFile(abs, d.name) : kindOf(d.name);
        if (!kind || kind === "subtitle") continue;
        if (explicitKind && kind !== explicitKind) continue;
        if (mode === "search" && !d.name.toLowerCase().includes(needle)) continue;
        let subtitles = null;
        if (kind === "video") {
          const sidecars = sidecarsFromEntries(d.name, subtitleEntries);
          if (sidecars.length) {
            subtitles = sidecars.map((s) => ({
              rel: clientRel(root, path.join(dir, s.file)),
              lang: s.lang,
              label: s.label,
            }));
          }
        }
        candidates.push({ abs, name: d.name, kind, dirRel: clientRel(root, dir), subtitles });
        if (candidates.length > candidateCap) {
          candidates.pop();
          truncated = true;
          break;
        }
        if (scanned >= maxVisited || timeUp()) {
          truncated = true;
          break;
        }
      }
      for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
    }

    // stat candidates (bounded pool) for size/mtime metadata.
    const entries = [];
    let idx = 0;
    const poolSize = Math.min(16, candidates.length);
    const worker = async () => {
      while (idx < candidates.length) {
        if (isAborted()) return;
        if (timeUp()) {
          truncated = true;
          return;
        }
        const c = candidates[idx];
        idx += 1;
        const st = await statSafe(c.abs);
        if (!st || !st.isFile()) continue;
        entries.push({
          type: "file",
          name: c.name,
          rel: clientRel(root, c.abs),
          kind: c.kind,
          ext: extOf(c.name),
          size: st.size,
          mtime: st.mtimeMs,
          native: c.kind === "video" ? isNativeVideo(c.name) : c.kind === "audio" ? isNativeAudio(c.name) : true,
          root: root.id,
          rootLabel: root.label,
          parentRel: c.dirRel,
          ...(c.subtitles ? { subtitles: c.subtitles } : {}),
        });
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, poolSize) }, worker));
    if (isAborted()) return { ok: true, entries: [], scanned, truncated: false, aborted: true };
    if (recent) entries.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    else entries.sort((a, b) => scanSortName(a.rel, b.rel));
    collected.push(...entries);
    if (collected.length >= (recent ? SCAN_RECENT_CANDIDATES : limit)) {
      if (collected.length > limit) truncated = truncated || true;
    }
  }

  const finalList = recent
    ? collected.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
    : collected.sort((a, b) => scanSortName(a.rootLabel || "", b.rootLabel || "") || scanSortName(a.rel, b.rel));
  if (finalList.length > limit) truncated = true;
  return { ok: true, entries: finalList.slice(0, limit), scanned, truncated };
}

/* ---------------------------------------------------------------------------
   Subtitle explorer: recursively collect sibling subtitle files under a root
   or folder, grouped by folder, with the same depth/time budgets as scans.
   --------------------------------------------------------------------------- */
const SUBTITLE_SCAN_DEFAULT_DEPTH = 8;
const SUBTITLE_SCAN_DEFAULT_DIRS = 800;
const SUBTITLE_SCAN_DEFAULT_VISITED = 6000;
const SUBTITLE_SCAN_DEFAULT_BUDGET_MS = 2000;

function intOption(value, fallback, min, max) {
  const n = Number(value);
  if (value == null || value === "" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function guessSubtitleLang(fileName) {
  const m = /\.([A-Za-z]{2,3}(?:[-_][A-Za-z]{2,4})?)\.(?:srt|vtt)$/i.exec(String(fileName || ""));
  return m ? m[1].toLowerCase() : "und";
}

function normalizeRelKey(rel) {
  const normalized = String(rel || "").replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isTopLevelAllPath(realPath) {
  if (!realPath) return true;
  const resolved = path.resolve(realPath);
  if (process.platform === "win32") return path.parse(resolved).root === resolved;
  return resolved === "/" || resolved === path.parse(resolved).root;
}

/**
 * List folders containing .srt/.vtt subtitles for the subtitle explorer.
 * Returns { ok:true, currentFolder, folders, truncated, hint? } or an error
 * object. Each folder is { rel, label, subtitles:[{rel,name,ext,size,mtime,lang,label}] }.
 *
 * options: { maxDepth, maxDirs, maxVisited, budgetMs }
 */
export async function listSubtitles(roots, rootId, rel = "", options = {}) {
  const root = roots.find((r) => r.id === rootId);
  if (!root) return { ok: false, status: 404, error: "This location is not shared." };
  const cleanRel = typeof rel === "string" ? rel : "";
  if (cleanRel.includes("\0")) return { ok: false, status: 400, error: "Invalid path." };

  const maxDepth = intOption(options.maxDepth, SUBTITLE_SCAN_DEFAULT_DEPTH, 0, 32);
  const maxDirs = intOption(options.maxDirs, SUBTITLE_SCAN_DEFAULT_DIRS, 1, 20000);
  const maxVisited = intOption(options.maxVisited, SUBTITLE_SCAN_DEFAULT_VISITED, 1, 100000);
  const budgetMs = intOption(options.budgetMs, SUBTITLE_SCAN_DEFAULT_BUDGET_MS, 1, 30000);

  const emptyHint = (currentFolder = "") => ({
    ok: true,
    currentFolder,
    folders: [],
    truncated: false,
    hint: "Open a folder or drive first to see its subtitles.",
  });

  // Empty top-level all-root request: Windows "This PC" is synthetic, and on
  // POSIX "/" would mean walking an entire filesystem.
  if (root.kind === "all" && !cleanRel) return emptyHint();

  const resolved = await resolveTarget(roots, rootId, cleanRel);
  if (!resolved.ok) return resolved;
  if (resolved.synthetic) return emptyHint();

  const startStat = await statSafe(resolved.realPath);
  if (!startStat) return { ok: false, status: 404, error: "That item no longer exists." };

  let currentFolder;
  let scanResolved;
  if (startStat.isDirectory()) {
    currentFolder = clientRel(root, resolved.realPath);
    scanResolved = resolved;
  } else {
    // Pointing at a file: the user is browsing its parent folder.
    const parentPath = path.dirname(resolved.realPath);
    currentFolder = clientRel(root, parentPath);
    scanResolved = await resolveTarget(roots, rootId, currentFolder);
    if (!scanResolved.ok) return scanResolved;
  }
  if (scanResolved.synthetic || !scanResolved.realPath) return emptyHint(currentFolder);

  let baseResolved;
  if (root.kind === "all") {
    // Whole-PC scans only cover the current folder, never a drive from its top.
    if (isTopLevelAllPath(scanResolved.realPath)) return emptyHint(currentFolder);
    baseResolved = scanResolved;
  } else {
    // Normal roots always scan from the root base so every subtitle folder in
    // the root is discoverable.
    baseResolved = await resolveTarget(roots, rootId, "");
    if (!baseResolved.ok) return baseResolved;
    if (!baseResolved.realPath) {
      return { ok: true, currentFolder, folders: [], truncated: false };
    }
  }
  const baseDir = baseResolved.realPath;
  const baseStat = await statSafe(baseDir);
  if (!baseStat || !baseStat.isDirectory()) {
    return { ok: false, status: 404, error: "That folder no longer exists." };
  }

  const startedAt = Date.now();
  const timeUp = () => Date.now() - startedAt > budgetMs;
  let truncated = false;
  let visited = 0;
  let dirsVisited = 0;
  const visitedDirs = new Set();
  const candidates = [];
  const stack = [{ dir: baseDir, depth: 0 }];

  while (stack.length) {
    if (timeUp() || dirsVisited >= maxDirs || visited >= maxVisited) {
      truncated = true;
      break;
    }
    const { dir, depth } = stack.pop();
    let realDir;
    try {
      realDir = await cachedRealpath(dir);
    } catch {
      continue;
    }
    const realKey = process.platform === "win32" ? realDir.toLowerCase() : realDir;
    if (visitedDirs.has(realKey)) continue;
    visitedDirs.add(realKey);
    dirsVisited += 1;
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => scanSortName(a.name, b.name));
    const subdirs = [];
    for (const d of dirents) {
      if (isSkippedEntry(d.name)) continue;
      if (d.isSymbolicLink()) continue;
      visited += 1;
      if (visited > maxVisited || timeUp()) {
        truncated = true;
        break;
      }
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (depth >= maxDepth) {
          truncated = true;
        } else {
          subdirs.push({ dir: abs, depth: depth + 1 });
        }
        continue;
      }
      if (!d.isFile()) continue;
      const ext = extOf(d.name);
      if (!SUBTITLE_EXTS.has(ext)) continue;
      candidates.push({ abs, name: d.name, ext });
    }
    for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
  }

  const groupsMap = new Map();
  let idx = 0;
  const worker = async () => {
    while (idx < candidates.length) {
      if (timeUp()) {
        truncated = true;
        return;
      }
      const c = candidates[idx];
      idx += 1;
      const st = await statSafe(c.abs);
      if (!st || !st.isFile()) continue;
      const folderAbs = path.dirname(c.abs);
      const dirRel = clientRel(root, folderAbs);
      const key = normalizeRelKey(dirRel);
      let group = groupsMap.get(key);
      if (!group) {
        const base = path.basename(folderAbs);
        group = {
          rel: dirRel,
          label: dirRel ? base || root.label || "Root" : root.label || "Root",
          subtitles: [],
        };
        groupsMap.set(key, group);
      }
      const lang = guessSubtitleLang(c.name);
      group.subtitles.push({
        rel: clientRel(root, c.abs),
        name: c.name,
        ext: c.ext,
        size: st.size,
        mtime: st.mtimeMs,
        lang,
        label: lang === "und" ? "Subtitles" : languageLabel(lang),
      });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(12, candidates.length)) }, worker));

  const currentKey = normalizeRelKey(currentFolder);
  const folders = [...groupsMap.values()];
  for (const folder of folders) {
    folder.subtitles.sort((a, b) => scanSortName(a.name, b.name));
  }
  folders.sort((a, b) => {
    const aCurrent = normalizeRelKey(a.rel) === currentKey ? 0 : 1;
    const bCurrent = normalizeRelKey(b.rel) === currentKey ? 0 : 1;
    if (aCurrent !== bCurrent) return aCurrent - bCurrent;
    return scanSortName(a.label || "", b.label || "") || scanSortName(a.rel || "", b.rel || "");
  });

  return { ok: true, currentFolder, folders, truncated };
}

/* ---------------------------------------------------------------------------
   Folder file collection for streaming ZIP downloads. Includes every visible
   file (media + sidecars + notes) so a downloaded season keeps subtitles.
   Symlinks/junctions are only followed when they stay inside the folder.
   --------------------------------------------------------------------------- */
export async function collectFolderFiles(roots, rootId, rel, options = {}) {
  const maxFiles = Math.max(1, Number(options.maxFiles) || 5000);
  const maxBytes = Math.max(1, Number(options.maxBytes) || 25 * 1024 * 1024 * 1024);
  const maxDirs = Math.max(1, Number(options.maxDirs) || 4000);
  const deadlineMs = Math.max(1000, Number(options.deadlineMs) || 8000);
  const isAborted = typeof options.isAborted === "function" ? options.isAborted : () => false;
  const cleanRel = typeof rel === "string" ? rel.trim() : "";
  if (!cleanRel) return { ok: false, status: 400, error: "Choose a folder to download." };
  const resolved = await resolveTarget(roots, rootId, cleanRel);
  if (!resolved.ok) return resolved;
  if (resolved.synthetic) return { ok: false, status: 400, error: "Choose a folder to download." };
  const base = resolved.realPath;
  const st = await statSafe(base);
  if (!st || !st.isDirectory()) return { ok: false, status: 404, error: "That folder no longer exists." };
  const folderName = path.basename(base) || "folder";
  const files = [];
  let totalBytes = 0;
  const deadline = Date.now() + deadlineMs;
  const visitedDirs = new Set();
  let dirsVisited = 0;
  const candidates = [];
  const tooBig = { ok: false, status: 413, error: "This folder is too large or complex to download as one ZIP." };
  const stack = [{ dir: base, rel: "" }];
  while (stack.length) {
    if (isAborted()) return { ok: false, status: 499, error: "Download canceled." };
    if (Date.now() > deadline || dirsVisited >= maxDirs) return tooBig;
    const { dir, rel: relDir } = stack.pop();
    // Real-path visited set stops symlink/junction cycles from repeating files.
    let realDir;
    try {
      realDir = await cachedRealpath(dir);
    } catch {
      continue;
    }
    if (visitedDirs.has(realDir)) continue;
    visitedDirs.add(realDir);
    dirsVisited += 1;
    let dirents;
    try {
      dirents = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirents.sort((a, b) => scanSortName(a.name, b.name));
    const subdirs = [];
    for (const d of dirents) {
      if (isSkippedEntry(d.name)) continue;
      const abs = path.join(dir, d.name);
      let isDir = d.isDirectory();
      let isFile = d.isFile();
      if (d.isSymbolicLink()) {
        let realChild;
        try {
          realChild = await cachedRealpath(abs);
        } catch {
          continue;
        }
        // A link that escapes the selected folder is skipped.
        if (!isInside(base, realChild)) continue;
        const cst = await statSafe(realChild);
        if (!cst) continue;
        isDir = cst.isDirectory();
        isFile = cst.isFile();
      }
      if (isDir) {
        if (relDir.split("/").filter(Boolean).length < 24) {
          subdirs.push({ dir: abs, rel: relDir ? `${relDir}/${d.name}` : d.name });
        }
      } else if (isFile) {
        candidates.push({
          name: relDir ? `${relDir}/${d.name}` : d.name,
          path: abs,
        });
        if (candidates.length > maxFiles) {
          return { ok: false, status: 413, error: `This folder has more than ${maxFiles} files — too many for one ZIP.` };
        }
      }
    }
    for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
  }

  // Stat candidate files with a bounded pool (parallel instead of one syscall
  // per file) and enforce the byte budget. Results keep traversal order.
  let cursor = 0;
  let limitHit = null;
  const results = new Array(candidates.length);
  const worker = async () => {
    while (cursor < candidates.length) {
      if (limitHit) return;
      if (isAborted()) {
        limitHit = { ok: false, status: 499, error: "Download canceled." };
        return;
      }
      const i = cursor;
      const c = candidates[i];
      cursor += 1;
      if (Date.now() > deadline) {
        limitHit = tooBig;
        return;
      }
      const fst = await statSafe(c.path);
      if (!fst || !fst.isFile()) continue;
      if (totalBytes + fst.size > maxBytes) {
        limitHit = { ok: false, status: 413, error: "This folder is too large to download as one ZIP." };
        return;
      }
      totalBytes += fst.size;
      results[i] = {
        name: c.name,
        path: c.path,
        size: fst.size,
        mtimeMs: fst.mtimeMs,
      };
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(16, candidates.length)) }, worker));
  if (limitHit) return limitHit;
  for (const file of results) if (file) files.push(file);
  return { ok: true, folderName, files, totalBytes };
}

const previewCache = new Map(); // abs dir -> { at, previews }
const previewInflight = new Map(); // abs dir -> Promise
const PREVIEW_CACHE_TTL_MS = 45_000;

async function pickMediaFromDir(dirPath, want, out) {
  let dirents;
  try {
    dirents = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  const videos = [];
  const images = [];
  for (const d of dirents) {
    if (!d.isFile() || isSkippedEntry(d.name)) continue;
    const ext = extOf(d.name);
    const kind = ext === ".ts" || ext === ".mts" ? await classifyFile(path.join(dirPath, d.name), d.name) : kindOf(d.name);
    if (kind === "video") videos.push(d.name);
    else if (kind === "image") images.push(d.name);
  }
  videos.sort(compareNames);
  images.sort(compareNames);
  for (const name of [...videos, ...images]) {
    if (out.length >= want) return;
    out.push(path.join(dirPath, name));
  }
}

/**
 * Pick up to four media files inside a folder for its mosaic preview.
 * Looks at direct media first, then peeks one level into subfolders.
 */
export async function folderPreviews(roots, rootId, rel) {
  const resolved = await resolveTarget(roots, rootId, rel);
  if (!resolved.ok) return resolved;
  const { root } = resolved;
  if (resolved.synthetic) return { ok: true, previews: [] };
  const dirPath = resolved.realPath;
  const cacheKey = `${root.id}:${dirPath}`;
  const cached = previewCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PREVIEW_CACHE_TTL_MS) {
    const st = await statSafe(dirPath);
    if (st && st.isDirectory() && st.mtimeMs === cached.dirMtimeMs) {
      return { ok: true, previews: cached.previews };
    }
    previewCache.delete(cacheKey);
  }
  if (previewInflight.has(cacheKey)) return await previewInflight.get(cacheKey);
  const task = (async () => {
    const picked = [];
    await pickMediaFromDir(dirPath, 4, picked);
    if (picked.length < 4) {
      // Peek into subfolders (videos preferred) to fill the mosaic.
      let dirents = [];
      try {
        dirents = await readdir(dirPath, { withFileTypes: true });
      } catch {}
      const subdirs = dirents
        .filter((d) => d.isDirectory() && !isSkippedEntry(d.name))
        .map((d) => d.name)
        .sort(compareNames)
        .slice(0, 6);
      for (const sub of subdirs) {
        if (picked.length >= 4) break;
        const subPath = path.join(dirPath, sub);
        if (root.kind !== "all" && resolved.realBase) {
          let realSub;
          try {
            realSub = await cachedRealpath(subPath);
          } catch {
            continue;
          }
          if (!isInside(resolved.realBase, realSub)) continue;
        }
        await pickMediaFromDir(subPath, 4, picked);
      }
    }
    const dirStat = await statSafe(dirPath);
    const previews = picked.slice(0, 4).map((abs) => ({
      root: root.id,
      rel: clientRel(root, abs),
      kind: kindOf(abs),
    }));
    previewCache.set(cacheKey, { at: Date.now(), dirMtimeMs: dirStat?.mtimeMs ?? null, previews });
    if (previewCache.size > 400) {
      const oldest = previewCache.keys().next().value;
      if (oldest && oldest !== cacheKey) previewCache.delete(oldest);
    }
    return { ok: true, previews };
  })();
  previewInflight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    previewInflight.delete(cacheKey);
  }
}

/** Run ffmpeg with a timeout and resolve true on exit code 0. */
export function runFfmpeg(ffmpegBin, args, timeoutMs = 14000, signal = null) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, stderr: "aborted" });
      return;
    }
    let settled = false;
    let stderr = "";
    let child;
    try {
      child = spawn(ffmpegBin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch {
      resolve({ ok: false, stderr: "spawn failed" });
      return;
    }
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ ok: false, stderr: "aborted" });
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish({ ok: false, stderr: "timeout" });
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stderr?.on("data", (d) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.on("error", () => {
      finish({ ok: false, stderr });
    });
    child.on("close", (code) => {
      finish({ ok: code === 0, stderr });
    });
  });
}

// Bound the number of concurrent ffmpeg processes so a big folder (e.g. a
// Downloads directory shared via "Everything on this PC") cannot spawn dozens
// of decoders at once and starve the machine or stall the HTTP server. Two
// slots keep the event loop and the browser's navigation/streaming requests
// responsive while thumbnails still fill in quickly.
const FFMPEG_SLOTS = Math.max(1, Math.min(2, (os.cpus()?.length || 2) - 1));
let ffmpegActive = 0;
const ffmpegWaiters = [];
function abortError() {
  const err = new Error("aborted");
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}
function withFfmpegSlot(task, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    let started = false;
    const onAbort = () => {
      if (started) return; // a running task observes the signal itself
      const i = ffmpegWaiters.indexOf(run);
      if (i >= 0) ffmpegWaiters.splice(i, 1);
      signal?.removeEventListener("abort", onAbort);
      reject(abortError());
    };
    const run = () => {
      started = true;
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      ffmpegActive += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          ffmpegActive -= 1;
          const next = ffmpegWaiters.shift();
          if (next) next();
        });
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (ffmpegActive < FFMPEG_SLOTS) run();
    else ffmpegWaiters.push(run);
  });
}

const thumbInflight = new Map();
// Files ffmpeg could not decode (voice notes, corrupt clips): remember briefly
// so repeated requests do not keep respawning ffmpeg.
const thumbMisses = new Map();
// Thumbnail files already known to exist on disk, avoiding a sync stat/exists
// syscall on every tile request.
const thumbReady = new Set();

async function ensureDir(dir) {
  await mkdir(dir, { recursive: true });
}

// Images the browser decodes natively and cheaply: serve them directly instead
// of spawning ffmpeg (instant tiles in big folders).
const RAW_IMAGE_EXTS = new Set([".jpg", ".jpeg", ".jfif", ".png", ".gif", ".webp", ".bmp", ".avif", ".svg", ".ico"]);
// Small images are served directly; larger photos/screenshots get a cached
// 480px JPEG thumbnail so a grid never downloads full-resolution originals.
const RAW_IMAGE_MAX_BYTES = 300 * 1024;

/**
 * Return a JPEG thumbnail path for a video or image, generating and caching it
 * with ffmpeg. Falls back to the original image when ffmpeg cannot process it.
 * Returns { ok:true, mode:"file", path } | { ok:true, mode:"raw", path, mime } | { ok:false }.
 */
export async function getThumbnail(targetPath, kind, { cacheDir, ffmpegAvailable, ffmpegBin, tSeconds = null, statInfo = null, signal = null }) {
  const st = statInfo || (await statSafe(targetPath));
  if (!st || !st.isFile()) return { ok: false, status: 404 };
  const ext = extOf(targetPath);
  if (kind === "image") {
    // Without ffmpeg, let the browser decode any native image format directly.
    if (!ffmpegAvailable) {
      return RAW_IMAGE_EXTS.has(ext)
        ? { ok: true, mode: "raw", path: targetPath, mime: mimeOf(targetPath), size: st.size, mtimeMs: st.mtimeMs }
        : { ok: false, status: 404 };
    }
    // Native image formats under the size cap: no ffmpeg needed at all.
    if (RAW_IMAGE_EXTS.has(ext) && st.size <= RAW_IMAGE_MAX_BYTES) {
      return { ok: true, mode: "raw", path: targetPath, mime: mimeOf(targetPath), size: st.size, mtimeMs: st.mtimeMs };
    }
  }
  if (!ffmpegAvailable) return { ok: false, status: 404 };
  if (signal?.aborted) return { ok: false, status: 499 };

  const stamp = Math.round(st.mtimeMs);
  const scrubAt =
    kind === "video" && Number.isFinite(Number(tSeconds)) && Number(tSeconds) > 0
      ? Math.round(Number(tSeconds) * 2) / 2
      : 0;
  const key = stableHash(`${targetPath}|${st.size}|${stamp}|thumb-v2|${scrubAt}`, 24);
  const outPath = path.join(cacheDir, key + ".jpg");
  if (thumbReady.has(outPath)) {
    // The cache directory may be cleaned by the OS/user while the server runs;
    // only trust the in-memory marker while the file is still present.
    if (existsSync(outPath)) return { ok: true, mode: "file", path: outPath, cacheKey: key };
    thumbReady.delete(outPath);
  }
  if (existsSync(outPath)) {
    thumbReady.add(outPath);
    if (thumbReady.size > 2000) {
      const oldest = thumbReady.values().next().value;
      if (oldest) thumbReady.delete(oldest);
    }
    return { ok: true, mode: "file", path: outPath, cacheKey: key };
  }
  const miss = thumbMisses.get(key);
  if (miss && Date.now() - miss < 5 * 60 * 1000) return { ok: false, status: 404 };

  // Coalesce concurrent requests for the same thumbnail. Each caller registers
  // with the shared task; if every caller goes away (e.g. the user navigated to
  // another folder), the in-flight ffmpeg process is killed immediately so it
  // stops competing with navigation, streaming and other thumbnails.
  let entry = thumbInflight.get(key);
  if (!entry) {
    const controller = new AbortController();
    const taskSignal = controller.signal;
    const task = (async () => {
      try {
        await ensureDir(cacheDir);
        const tmp = outPath + "." + process.pid + "." + Math.random().toString(36).slice(2) + ".tmp.jpg";
        const scale =
          kind === "video"
            ? "scale='min(480,iw)':-2"
            : "scale=w='min(480,iw)':h='min(480,ih)':force_original_aspect_ratio=decrease";
        const scrubAttempts =
          kind === "video" && scrubAt > 0
            ? [
                // Keyframe-only seek is ~4-5x faster than decoding up to the
                // exact frame; ideal for a moving hover preview.
                ["-ss", String(scrubAt), "-skip_frame", "nokey", "-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp],
                ["-ss", String(scrubAt), "-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp],
              ]
            : [];
        // Tile thumbnails only need a representative frame; skipping non-key
        // frames makes ffmpeg ~2-4x faster (it never decodes the GOP).
        const tileAttempts =
          kind === "video"
            ? [
                ["-ss", "2", "-skip_frame", "nokey", "-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp],
                ["-ss", "0", "-skip_frame", "nokey", "-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp],
                ["-ss", "0", "-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp],
              ]
            : [["-i", targetPath, "-frames:v", "1", "-vf", scale, "-q:v", "5", "-y", tmp]];
        const attempts = [...scrubAttempts, ...tileAttempts];
        let timedOut = false;
        let aborted = false;
        for (const args of attempts) {
          if (taskSignal.aborted) {
            aborted = true;
            break;
          }
          let r;
          try {
            r = await withFfmpegSlot(
              () =>
                runFfmpeg(
                  ffmpegBin,
                  ["-nostdin", "-hide_banner", "-loglevel", "error", "-threads", "2", "-an", "-sn", "-dn", ...args],
                  12000,
                  taskSignal,
                ),
              taskSignal,
            );
          } catch (err) {
            if (err?.name === "AbortError" || taskSignal.aborted) {
              aborted = true;
              break;
            }
            r = { ok: false, stderr: "" };
          }
          if (taskSignal.aborted) {
            aborted = true;
            await rm(tmp, { force: true }).catch(() => {});
            break;
          }
          if (r.ok && existsSync(tmp)) {
            try {
              await rename(tmp, outPath);
              thumbReady.add(outPath);
              return { ok: true, mode: "file", path: outPath, cacheKey: key };
            } catch {
              await rm(tmp, { force: true }).catch(() => {});
            }
          }
          if (r.stderr === "timeout") timedOut = true;
          await rm(tmp, { force: true }).catch(() => {});
        }
        if (aborted) return { ok: false, status: 499 };
        // Never cache a slow-disk timeout for minutes: the file may be fine.
        if (!timedOut) {
          thumbMisses.set(key, Date.now());
          if (thumbMisses.size > 500) {
            const oldest = thumbMisses.keys().next().value;
            if (oldest) thumbMisses.delete(oldest);
          }
        }
        if (kind === "image") {
          // ffmpeg could not decode this image (e.g. HEIC without codec); let the
          // browser try the original bytes.
          return { ok: true, mode: "raw", path: targetPath, mime: mimeOf(targetPath), size: st.size, mtimeMs: st.mtimeMs };
        }
        return { ok: false, status: 404 };
      } finally {
        if (thumbInflight.get(key) === entry) thumbInflight.delete(key);
      }
    })();
    entry = { promise: task, controller, waiters: 0 };
    thumbInflight.set(key, entry);
  }
  const current = entry;
  current.waiters += 1;
  let done = false;
  const releaseWaiter = (abortedByCaller) => {
    if (done) return;
    done = true;
    current.waiters -= 1;
    signal?.removeEventListener("abort", onAbort);
    if (abortedByCaller && current.waiters <= 0) current.controller.abort();
  };
  const onAbort = () => releaseWaiter(true);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) {
      releaseWaiter(true);
      return { ok: false, status: 499 };
    }
    const res = await current.promise;
    if (signal?.aborted) return { ok: false, status: 499 };
    return res;
  } finally {
    releaseWaiter(false);
  }
}

/** Convert SRT/VTT text into browser-ready WebVTT. */
export function toVtt(text) {
  let out = String(text || "").replace(/^\uFEFF/, "");
  if (/^\s*WEBVTT/.test(out)) return out;
  out = out.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Normalize HH:MM:SS,mmm (zero-padding single-digit hours) and MM:SS,mmm.
  // Lookbehinds stop either pass from re-matching inside a timestamp the
  // other pass already converted (e.g. the MM:SS part of HH:MM:SS.mmm).
  out = out.replace(
    /(?<![\d:])(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/g,
    (_, h, m, sec, ms) => `${h.padStart(2, "0")}:${m}:${sec}.${ms}`,
  );
  out = out.replace(
    /(?<![\d:])(\d{1,2}):(\d{2})[,.](\d{3})/g,
    (_, m, sec, ms) => `00:${m.padStart(2, "0")}:${sec}.${ms}`,
  );
  out = out.replace(/^\n+/, "");
  if (!out.endsWith("\n")) out += "\n";
  return "WEBVTT\n\n" + out;
}

export { createReadStream, existsSync, readdir, realpath, stat };
