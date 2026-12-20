// Firn Theater — resume positions + watched flags (per device, localStorage).

const RESUME_KEY = "firn-theater-resume";
const WATCHED_KEY = "firn-theater-watched";
const MAX_RESUME = 120;
const MAX_WATCHED = 240;

export function entryRoot(entry, fallbackRoot = "") {
  return entry?._root || entry?.root || fallbackRoot || "";
}

export function resumeKey(entry, rootId = "") {
  return `${entryRoot(entry, rootId)}|${entry.rel}`;
}

// Parsed maps are cached in memory: tiles call isWatched()/getResumeRecord()
// per video, and re-parsing localStorage JSON for every tile was the hottest
// path in large folders. Writes update the cache and storage together.
let resumeCache = null;
let watchedCache = null;

function invalidateCaches() {
  resumeCache = null;
  watchedCache = null;
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (!event || event.key === RESUME_KEY || event.key === WATCHED_KEY || event.key === null) {
      invalidateCaches();
    }
  });
}

function readResumeMap() {
  if (resumeCache) return resumeCache;
  try {
    const raw = JSON.parse(localStorage.getItem(RESUME_KEY) || "{}");
    resumeCache = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    resumeCache = {};
  }
  return resumeCache;
}

function writeResumeMap(map) {
  resumeCache = map;
  try {
    localStorage.setItem(RESUME_KEY, JSON.stringify(map));
  } catch {}
}

export function readWatchedMap() {
  if (watchedCache) return watchedCache;
  try {
    const raw = JSON.parse(localStorage.getItem(WATCHED_KEY) || "{}");
    watchedCache = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    watchedCache = {};
  }
  return watchedCache;
}

function writeWatchedMap(map) {
  watchedCache = map;
  try {
    localStorage.setItem(WATCHED_KEY, JSON.stringify(map));
  } catch {}
}

export function isWatched(entry, rootId = "") {
  const map = readWatchedMap();
  return Boolean(map[resumeKey(entry, rootId)]);
}

export function setWatched(entry, rootId = "") {
  const key = resumeKey(entry, rootId);
  const map = readWatchedMap();
  map[key] = { at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > MAX_WATCHED) {
    keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
    for (const k of keys.slice(0, keys.length - MAX_WATCHED)) delete map[k];
  }
  writeWatchedMap(map);
  clearResume(entry, rootId);
}

export function setUnwatched(entry, rootId = "") {
  const map = readWatchedMap();
  delete map[resumeKey(entry, rootId)];
  writeWatchedMap(map);
}

export function getResume(entry, rootId = "") {
  const rec = readResumeMap()[resumeKey(entry, rootId)];
  if (!rec || !Number.isFinite(rec.t)) return 0;
  if (isWatched(entry, rootId)) return 0;
  if (rec.d && rec.t > rec.d - 10) return 0;
  return rec.t > 5 ? rec.t : 0;
}

export function getResumeRecord(key) {
  const rec = readResumeMap()[key];
  if (!rec || !Number.isFinite(rec.t)) return null;
  if (rec.d && rec.t > rec.d - 10) return null;
  if (rec.t <= 5) return null;
  return rec;
}

export function saveResume(entry, t, d, rootId = "") {
  if (!entry || !Number.isFinite(t) || t < 5) return;
  if (Number.isFinite(d) && d > 0 && t > d - 10) {
    clearResume(entry, rootId);
    return;
  }
  if (isWatched(entry, rootId)) return;
  const map = readResumeMap();
  const root = entryRoot(entry, rootId);
  map[resumeKey(entry, rootId)] = {
    t: Math.floor(t),
    d: Number.isFinite(d) ? Math.floor(d) : 0,
    at: Date.now(),
    name: entry.name || "",
    kind: entry.kind || "video",
    rootId: root,
    rel: entry.rel || "",
  };
  const keys = Object.keys(map);
  if (keys.length > MAX_RESUME) {
    keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
    for (const k of keys.slice(0, keys.length - MAX_RESUME)) delete map[k];
  }
  writeResumeMap(map);
}

export function clearResume(entry, rootId = "") {
  if (!entry) return;
  const map = readResumeMap();
  delete map[resumeKey(entry, rootId)];
  writeResumeMap(map);
}

/** Remove a resume record by its map key (used by the Continue shelf). */
export function clearResumeByKey(key) {
  const map = readResumeMap();
  delete map[key];
  writeResumeMap(map);
}

/**
 * Resume records for the Continue-watching shelf: partial progress only,
 * not watched, for the given root, most recently watched first.
 */
export function listContinue(rootId, limit = 12) {
  const map = readResumeMap();
  const watched = readWatchedMap();
  const out = [];
  for (const [key, rec] of Object.entries(map)) {
    if (!rec || !Number.isFinite(rec.t) || !Number.isFinite(rec.d) || rec.d <= 0) continue;
    if (rec.t < 5 || rec.t > rec.d - 10) continue;
    if (watched[key]) continue;
    const kRoot = rec.rootId || key.slice(0, key.indexOf("|"));
    if (rootId && kRoot !== rootId) continue;
    const rel = rec.rel || key.slice(key.indexOf("|") + 1);
    if (!rel) continue;
    out.push({ key, ...rec, rootId: kRoot, rel });
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return out.slice(0, limit);
}

export function parentRelOf(rel) {
  const s = String(rel || "");
  // Whole-PC root on Windows uses drive-qualified paths like C:\folder\file.
  if (/^[A-Za-z]:[\\/]/.test(s)) {
    const rest = s.slice(3);
    const idx = Math.max(rest.lastIndexOf("/"), rest.lastIndexOf("\\"));
    return idx >= 0 ? s.slice(0, 3 + idx) : s.slice(0, 3);
  }
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx >= 0 ? s.slice(0, idx) : "";
}
