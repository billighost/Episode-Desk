import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdir, readdir, rename, stat, statfs, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { cleanMediaTitle, detectFfmpeg } from "./save-video.mjs";
import { defaults, downloadDir, validate } from "./runner.mjs";
import { validateMovieJob } from "./movies-runner.mjs";
import { parseEpisodes } from "./episodes.mjs";

const MEDIA_EXT = /\.(mp4|mkv|webm|avi|mov)$/i;

// Upgrade #66: Keep the machine awake while a batch runs (Windows only).
let keepAwakeProcess = null;
function setKeepAwake(on) {
  if (process.platform !== "win32") return;
  if (on && !keepAwakeProcess) {
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
    keepAwakeProcess = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -Name K -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; [W.K]::SetThreadExecutionState(0x80000001) | Out-Null; Start-Sleep -Seconds 2147483",
      ],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    keepAwakeProcess.on("error", () => {
      keepAwakeProcess = null;
    });
    keepAwakeProcess.unref?.();
  } else if (!on && keepAwakeProcess) {
    try {
      keepAwakeProcess.kill();
    } catch {}
    keepAwakeProcess = null;
  }
}

// Upgrade #82: "When the queue finishes" power action.
export async function applyPreBatchAction(action) {
  if (action === "notify") return;
  if (action === "sleep") {
    if (process.platform === "win32") {
      spawn("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref?.();
    } else if (process.platform === "darwin") {
      spawn("pmset", ["sleepnow"], { detached: true, stdio: "ignore" }).unref?.();
    } else {
      spawn("systemctl", ["suspend"], { detached: true, stdio: "ignore" }).unref?.();
    }
  }
}

export const defaultPrefs = {
  browserMode: "automated",
  quality: 1080,
  audio: "sub",
  fallback: true,
  folder: downloadDir,
  organize: true,
  onError: "pause",
  subtitleLang: "en",
  muxSubtitles: false,
  afterQueue: "none",
  speedLimit: 0,
  acceleration: "balanced",
  desktopNotifications: false,
  theaterAll: false,
  theaterFolders: [],
  // Kiosk privacy: lock the theater after this many idle minutes (0 = off).
  theaterIdleLockMin: 30,
  // Stable preferred port so an installed PWA's origin survives restarts.
  theaterPort: 4318,
  // Material system (Firn/Nocturne): Relic & Glass default + consolidated macros.
  uiStyle: "hybrid",
  uiBackdrop: 65,
  uiGlassFrost: 35,
  uiBlobbiness: 60,
  uiStoneDepth: 65,
  uiTempleCracks: 55,
  // Desk theme persisted so a fresh Theater can seed from the desk's look.
  uiTheme: "firn",
  // Per-theme × per-style slider settings owned by the desk. The Theater reads
  // these (read-only) so each theme carries the look configured on the desk.
  uiAppearanceMap: null,
  // The Theater's chosen theme + style (null = follow the desk's choice).
  theaterAppearance: null,
};

const APPEARANCE_THEMES = ["firn", "nocturne"];
const APPEARANCE_STYLES = ["hybrid", "glass", "relic"];

function sanitizeAppearanceSettings(value, fallback) {
  const src = value && typeof value === "object" ? value : {};
  const fb = fallback && typeof fallback === "object" ? fallback : {};
  return {
    uiBackdrop: clampPercent(src.uiBackdrop, clampPercent(fb.uiBackdrop, 65)),
    uiGlassFrost: clampPercent(
      src.uiGlassFrost,
      clampPercent(fb.uiGlassFrost, 35),
    ),
    uiBlobbiness: clampPercent(
      src.uiBlobbiness,
      clampPercent(fb.uiBlobbiness, 60),
    ),
    uiStoneDepth: clampPercent(
      src.uiStoneDepth,
      clampPercent(fb.uiStoneDepth, 65),
    ),
    uiTempleCracks: clampPercent(
      src.uiTempleCracks,
      clampPercent(fb.uiTempleCracks, 55),
    ),
  };
}

/** Normalize a theme → slider-settings map, seeding missing entries. */
export function sanitizeAppearanceMap(value, fallback) {
  const seed = sanitizeAppearanceSettings(fallback, null);
  const map = {};
  for (const theme of APPEARANCE_THEMES) {
    const src =
      value && typeof value === "object" ? value[theme] ?? value : null;
    map[theme] = sanitizeAppearanceSettings(src, seed);
  }
  return map;
}

const clampPercent = (value, fallback) => {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, n));
};

export const defaultTheaterAppearance = {
  uiStyle: "hybrid",
  theme: "firn",
  uiBackdrop: 65,
  uiGlassFrost: 35,
  uiBlobbiness: 60,
  uiStoneDepth: 65,
  uiTempleCracks: 55,
};

export function sanitizeTheaterAppearance(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    uiStyle: ["hybrid", "glass", "relic"].includes(value.uiStyle)
      ? value.uiStyle
      : "hybrid",
    theme: value.theme === "nocturne" ? "nocturne" : "firn",
    uiBackdrop: clampPercent(value.uiBackdrop, 65),
    uiGlassFrost: clampPercent(value.uiGlassFrost, 35),
    uiBlobbiness: clampPercent(value.uiBlobbiness, 60),
    uiStoneDepth: clampPercent(value.uiStoneDepth, 65),
    uiTempleCracks: clampPercent(value.uiTempleCracks, 55),
  };
}

/** The Desk's active look: its chosen theme/style with that combo's settings. */
export function effectiveTheaterAppearance(prefs = {}) {
  const style = APPEARANCE_STYLES.includes(prefs.uiStyle)
    ? prefs.uiStyle
    : "hybrid";
  const theme = prefs.uiTheme === "nocturne" ? "nocturne" : "firn";
  const seed = sanitizeAppearanceSettings(prefs, null);
  const map = sanitizeAppearanceMap(prefs.uiAppearanceMap, seed);
  return {
    uiStyle: style,
    theme,
    ...map[theme],
  };
}

function formatDiskBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(2)} GB`;
  return `${Math.round(bytes / 1048576)} MB`;
}

function getPrefs(values) {
  const p = { ...defaultPrefs, ...values, browserMode: "automated", organize: true };
  const { quality, audio, fallback } = validate({ ...defaults, ...p });
  const cleanedFolder =
    typeof p.folder === "string"
      ? p.folder.trim().replace(/^["']+|["']+$/g, "").trim()
      : "";
  if (
    !cleanedFolder ||
    !path.isAbsolute(cleanedFolder) ||
    cleanedFolder.includes("\0")
  )
    throw Error(
      "Enter a full folder path on this computer (for example C:\\Users\\you\\Downloads\\Episode Desk).",
    );
  if (!["pause", "continue"].includes(p.onError))
    throw Error("Choose valid queue settings.");

  const rawSub =
    typeof p.subtitleLang === "string" ? p.subtitleLang.trim().slice(0, 24) : "en";
  const subtitleLang = rawSub || "en";
  const muxSubtitles = Boolean(p.muxSubtitles);
  // Upgrade #82 / #81: post-batch power action and bandwidth cap.
  const afterQueue = ["none", "notify", "sleep"].includes(p.afterQueue)
    ? p.afterQueue
    : "none";
  const speedLimit = Math.max(0, Number(p.speedLimit) || 0);
  // Multi-connection chunked streaming mode: off (1 stream) / balanced (8) / turbo (16).
  const acceleration = ["off", "balanced", "turbo"].includes(p.acceleration)
    ? p.acceleration
    : "balanced";
  // Upgrade #63: optional desktop OS notifications.
  const desktopNotifications = Boolean(p.desktopNotifications);
  // Firn Theater access: `theaterAll` shares every drive/folder on this PC;
  // `theaterFolders` is the list of individually approved folders (each
  // includes its subfolders). Deduped case-insensitively on Windows.
  const theaterAll = Boolean(p.theaterAll);
  const rawFolders = Array.isArray(p.theaterFolders) ? p.theaterFolders : [];
  const seenFolders = new Set();
  const theaterFolders = [];
  for (const raw of rawFolders) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!cleaned || cleaned.includes("\0") || !path.isAbsolute(cleaned)) continue;
    const normalized = path.normalize(cleaned);
    const key = process.platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seenFolders.has(key)) continue;
    // A folder nested inside one already approved is redundant: the outer
    // folder already grants recursive access.
    const nested = [...seenFolders].some((outer) => {
      const rel = path.relative(outer, key);
      return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (nested) continue;
    seenFolders.add(key);
    theaterFolders.push(normalized);
  }

  // Kiosk auto-lock: 0 disables it; otherwise 15/30/60 minutes.
  const rawIdleLock = Number(p.theaterIdleLockMin);
  const theaterIdleLockMin = [0, 15, 30, 60].includes(rawIdleLock)
    ? rawIdleLock
    : 30;
  // Preferred LAN port for the theater listener (falls back to ephemeral).
  const rawTheaterPort = Math.floor(Number(p.theaterPort));
  const theaterPort =
    Number.isFinite(rawTheaterPort) && rawTheaterPort >= 1024 && rawTheaterPort <= 65535
      ? rawTheaterPort
      : 4318;
  // Material appearance preferences: safely default/clamp so older queue files
  // and partial /api/preferences payloads never fail validation.
  const uiStyle = ["hybrid", "glass", "relic"].includes(p.uiStyle)
    ? p.uiStyle
    : "hybrid";
  const uiBackdrop = clampPercent(p.uiBackdrop, 65);
  const uiGlassFrost = clampPercent(p.uiGlassFrost, 35);
  const uiBlobbiness = clampPercent(p.uiBlobbiness, 60);
  const uiStoneDepth = clampPercent(p.uiStoneDepth, 65);
  const uiTempleCracks = clampPercent(p.uiTempleCracks, 55);
  const uiTheme = p.uiTheme === "nocturne" ? "nocturne" : "firn";
  const uiAppearanceSeed = {
    uiBackdrop,
    uiGlassFrost,
    uiBlobbiness,
    uiStoneDepth,
    uiTempleCracks,
  };
  const uiAppearanceMap = sanitizeAppearanceMap(
    p.uiAppearanceMap,
    uiAppearanceSeed,
  );
  const theaterAppearance = sanitizeTheaterAppearance(p.theaterAppearance);

  return {
    quality,
    audio,
    fallback,
    browserMode: "automated",
    folder: path.normalize(cleanedFolder),
    organize: true,
    onError: p.onError,
    subtitleLang,
    muxSubtitles,
    afterQueue,
    speedLimit,
    acceleration,
    desktopNotifications,
    theaterAll,
    theaterFolders,
    theaterIdleLockMin,
    theaterPort,
    uiStyle,
    uiBackdrop,
    uiGlassFrost,
    uiBlobbiness,
    uiStoneDepth,
    uiTempleCracks,
    uiTheme,
    uiAppearanceMap,
    theaterAppearance,
  };
}

export function seriesFolder(title, { season = 0, isMovie = false } = {}) {
  const hasSeason = !isMovie && Number(season) > 0;
  return cleanMediaTitle(title || "Series", { stripSeasonSuffix: hasSeason }).slice(
    0,
    100,
  );
}

function isPermanentJobError(err) {
  if (!err) return false;
  if (err.permanent) return true;
  if (
    [
      "BRAVE_SESSION_UNAVAILABLE",
      "VERIFICATION_REQUIRED",
      "SITE_BLOCKED",
      "SEARCH_FORBIDDEN",
      "INSUFFICIENT_DISK_SPACE",
    ].includes(err.code)
  ) {
    return true;
  }
  const msg = String(err.message || "");
  return /VIP-locked|only offers VIP|No unlocked|blocked this browser|HTTP 403|Verification timed out|not a recognized MP4|was not found in the series list|was not available in Season|No .* option was available|Enter a valid|Choose a valid/i.test(
    msg,
  );
}

const activeStates = new Set([
  "running",
  "verification",
  "cancelling",
  "manual",
  "importing",
]);

export const storePath = process.env.EPISODE_DESK_STATE_DIR
  ? path.join(process.env.EPISODE_DESK_STATE_DIR, "queue-v2.json")
  : path.join(
      process.env.LOCALAPPDATA ||
        process.env.XDG_DATA_HOME ||
        path.join(os.homedir(), ".local", "share"),
      "episode-desk",
      "queue-v2.json",
    );

function lockStore(file) {
  if (!file) return () => {};
  mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + ".lock";
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    const pid = Number(readFileSync(lock, "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 1)
      throw Error("Another Episode Desk server is starting.");
    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err.code === "ESRCH") {
        unlinkSync(lock);
        return lockStore(file);
      }
      throw err;
    }
    throw Error(
      "Episode Desk is already running. Open the local address from its terminal.",
    );
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  };
  process.once("exit", release);
  return () => {
    process.off("exit", release);
    release();
  };
}

export function createQueue({
  run,
  prepare = null,
  stateFile,
  folder = downloadDir,
  minFreeBytes = 128 * 1024 * 1024,
  maxRetries = 2,
  retryBaseDelayMs = 1500,
}) {
  const release = lockStore(stateFile);
  const subscribers = new Set();
  const fileExistsCache = new Map(); // path -> { at, exists }
  let diskSpaceCache = { at: 0, folder: "", bytes: null };
  let ffmpegAvailable = false;

  void detectFfmpeg().then((ok) => {
    ffmpegAvailable = Boolean(ok);
  });

  let state = {
    preferences: { ...defaultPrefs, folder },
    paused: false,
    items: [],
    library: [],
  };
  if (stateFile) {
    try {
      const loaded = JSON.parse(readFileSync(stateFile, "utf8"));
      state = { ...state, ...loaded };
    } catch (e) {
      if (e.code !== "ENOENT")
        throw Error(
          "Could not read the saved Episode Desk queue: " + e.message,
        );
    }
    state.preferences = getPrefs(state.preferences);
    if (!Array.isArray(state.items)) state.items = [];
    if (!Array.isArray(state.library)) state.library = [];

    const libIds = new Set(state.library.map((entry) => entry.id));
    for (const j of state.items) {
      j.organize = true;
      j.browserMode = "automated";
      j.provider ||= "anime";
      delete j.progress;
      if (j.status === "saved" && j.file && !libIds.has(j.id)) {
        state.library.push({ ...j });
        libIds.add(j.id);
      } else if (j.status === "manual") {
        Object.assign(j, { status: "queued", detail: "Waiting in queue." });
      } else if (activeStates.has(j.status)) {
        Object.assign(j, {
          status: "error",
          detail:
            "The app closed during this download. Check the folder before retrying.",
        });
      }
    }
    if (state.items.some((j) => j.status === "queued")) state.paused = true;
  }

  // Upgrade #4: one worker lane per provider (anime + movies) so a long movie
  // transfer never blocks an anime episode and vice versa. Each lane owns its
  // own current job, AbortController and task promise.
  const lanes = new Map(); // provider -> { current, controller, task }
  let stopping = false;
  let hadWork = false;
  let receiveFile;

  function laneOf(provider) {
    const key = provider === "movies" ? "movies" : "anime";
    let lane = lanes.get(key);
    if (!lane) {
      lane = { current: null, controller: null, task: null, prefetch: null };
      lanes.set(key, lane);
    }
    return lane;
  }
  function activeCurrents() {
    const out = [];
    for (const lane of lanes.values()) if (lane.current) out.push(lane.current);
    return out;
  }
  function findActiveLaneById(id) {
    for (const lane of lanes.values()) {
      if (lane.current?.id === id) return lane;
    }
    return null;
  }
  // Upgrade #75/#80: user-level extras persisted alongside the queue.
  state.watched ||= {};
  state.watchlist ||= [];

  function checkFileExistsCached(targetPath) {
    if (!targetPath || typeof targetPath !== "string") return false;
    const now = Date.now();
    const cached = fileExistsCache.get(targetPath);
    if (cached && now - cached.at < 1500) return cached.exists;
    const exists = existsSync(targetPath);
    fileExistsCache.set(targetPath, { at: now, exists });
    if (fileExistsCache.size > 4000) {
      for (const [k, v] of fileExistsCache) {
        if (now - v.at > 30000) fileExistsCache.delete(k);
      }
      if (fileExistsCache.size > 4000) {
        const oldest = fileExistsCache.keys().next().value;
        if (oldest) fileExistsCache.delete(oldest);
      }
    }
    return exists;
  }

  function readFreeDiskBytesSync(targetFolder) {
    const now = Date.now();
    if (
      diskSpaceCache.folder === targetFolder &&
      now - diskSpaceCache.at < 10000
    ) {
      return diskSpaceCache.bytes;
    }
    let probe = targetFolder;
    while (probe && !existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    try {
      const st = statfsSync(probe || os.homedir());
      const bytes = Number(st.bavail) * Number(st.bsize);
      diskSpaceCache = {
        at: now,
        folder: targetFolder,
        bytes: Number.isFinite(bytes) ? bytes : null,
      };
      return diskSpaceCache.bytes;
    } catch {
      return null;
    }
  }

  function emit(event, data) {
    for (const listener of subscribers) {
      try {
        listener(event, data);
      } catch {}
    }
  }

  // Upgrade #8: coalesced async persistence. The old sync writeFileSync +
  // renameSync stalled the event loop on every progress tick; this batches to
  // at most one write per 160ms and never blocks request handling.
  let persistTimer = null;
  let scanExistingInFlight = null;
  let persistDirty = false;
  let persistInFlight = null;

  async function flushPersist() {
    if (!stateFile || !persistDirty) return;
    persistDirty = false;
    try {
      await mkdir(path.dirname(stateFile), { recursive: true });
      const serializable = {
        ...state,
        items: state.items.map(({ progress: _p, ...rest }) => rest),
      };
      const payload = JSON.stringify(serializable);
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await writeFile(tmp, payload, { mode: 0o600 });
      await rename(tmp, stateFile);
    } catch {}
  }

  function schedulePersist() {
    if (!stateFile) return;
    persistDirty = true;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistInFlight = flushPersist();
    }, 160);
    persistTimer.unref?.();
  }

  // Writes synchronously — only used for the initial state and on shutdown.
  function persistNow() {
    if (!stateFile) return;
    persistDirty = false;
    try {
      mkdirSync(path.dirname(stateFile), { recursive: true });
      const serializable = {
        ...state,
        items: state.items.map(({ progress: _p, ...rest }) => rest),
      };
      writeFileSync(stateFile + ".tmp", JSON.stringify(serializable), {
        mode: 0o600,
      });
      renameSync(stateFile + ".tmp", stateFile);
    } catch {}
  }

  function persist(broadcast = true) {
    schedulePersist();
    if (broadcast) {
      emit("snapshot", snapshot());
    }
  }
  persistNow();

  function recordInLibrary(savedItem) {
    fileExistsCache.delete(savedItem.file?.path);
    const idx = state.library.findIndex((x) => x.id === savedItem.id);
    const entry = {
      id: savedItem.id,
      provider: savedItem.provider || "anime",
      title: savedItem.title,
      episode: savedItem.episode,
      ...(savedItem.season ? { season: savedItem.season } : {}),
      ...(savedItem.isMovie ? { isMovie: true } : {}),
      ...(savedItem.subtitleLang ? { subtitleLang: savedItem.subtitleLang } : {}),
      ...(savedItem.subtitleLabel ? { subtitleLabel: savedItem.subtitleLabel } : {}),
      ...(savedItem.subtitles ? { subtitles: savedItem.subtitles } : {}),
      ...(savedItem.detailPath ? { detailPath: savedItem.detailPath } : {}),
      ...(savedItem.subjectId ? { subjectId: savedItem.subjectId } : {}),
      ...(savedItem.searchQuery ? { searchQuery: savedItem.searchQuery } : {}),
      quality: savedItem.quality,
      audio: savedItem.audio,
      poster: savedItem.poster || null,
      catalogueUrl: savedItem.catalogueUrl || null,
      ...(savedItem.playUrl ? { playUrl: savedItem.playUrl } : {}),
      file: savedItem.file,
      ended: savedItem.ended || Date.now(),
    };
    if (idx >= 0) state.library[idx] = { ...entry, watched: state.library[idx].watched || undefined };
    else state.library.push(entry);
  }

  function snapshot() {
    const libIds = new Set(state.library.map((x) => x.id));
    const mergedHistory = [
      ...state.library,
      ...state.items.filter(
        (j) => j.status === "saved" && j.file && !libIds.has(j.id),
      ),
    ]
      .sort((a, b) => (b.ended || 0) - (a.ended || 0))
      .map((entry) => ({
        ...entry,
        watched: Boolean(entry.watched || state.watched[entry.id]),
        fileMissing: Boolean(
          entry.file?.path && !checkFileExistsCached(entry.file.path),
        ),
      }));

    const annotatedItems = state.items.map((item) =>
      item.status === "saved" && item.file?.path
        ? {
            ...item,
            fileMissing: !checkFileExistsCached(item.file.path),
          }
        : item,
    );

    return {
      defaults,
      preferences: state.preferences,
      paused: state.paused,
      items: annotatedItems,
      folder: state.preferences.folder,
      job: activeCurrents()[0] || annotatedItems.at(-1) || null,
      history: mergedHistory,
      freeDiskBytes: readFreeDiskBytesSync(state.preferences.folder),
      ffmpegAvailable,
      watchlist: state.watchlist,
      staging: listStaging(),
      cleanupRemoved: lastCleanup.removedFiles,
    };
  }

  async function verifyDiskSpaceBeforeRun(destDir, item) {
    await mkdir(destDir, { recursive: true });
    if (minFreeBytes <= 0 && !item.expectedBytes) return;
    const st = await statfs(destDir).catch(() => null);
    if (!st) return;
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const neededBytes = Math.max(
      minFreeBytes,
      Math.round((Number(item.expectedBytes) || 0) * 1.1),
    );
    if (Number.isFinite(freeBytes) && freeBytes >= 0 && freeBytes < neededBytes) {
      throw Object.assign(
        Error(
          `Not enough free disk space (${formatDiskBytes(
            freeBytes,
          )} available, need at least ${formatDiskBytes(neededBytes)}).`,
        ),
        { code: "INSUFFICIENT_DISK_SPACE", permanent: true },
      );
    }
  }

  // Background prefetch of the next queued anime episode. While the active
  // episode downloads, the next one is staged on a private silent tab right up
  // to the final Download button, so it starts the instant the lane frees up.
  function listStaging() {
    const out = [];
    for (const [provider, lane] of lanes) {
      if (lane.prefetch) {
        out.push({
          provider,
          itemId: lane.prefetch.itemId,
          ready: Boolean(lane.prefetch.ready),
          detail: lane.prefetch.detail || "",
        });
      }
    }
    return out;
  }

  function clearPrefetch(lane, exceptItemId = null) {
    if (!lane?.prefetch) return;
    if (exceptItemId && lane.prefetch.itemId === exceptItemId) return;
    const entry = lane.prefetch;
    lane.prefetch = null;
    try {
      entry.controller?.abort();
    } catch {}
    Promise.resolve(entry.handle?.dispose?.()).catch(() => {});
  }

  function clearAllPrefetch() {
    for (const lane of lanes.values()) clearPrefetch(lane);
  }

  function providerKeyOf(item) {
    return item?.provider === "movies" ? "movies" : "anime";
  }

  function firstQueuedFor(providerKey) {
    return state.items.find(
      (j) => j.status === "queued" && providerKeyOf(j) === providerKey,
    );
  }

  function schedulePrefetch(lane) {
    if (!prepare || state.paused || stopping) return;
    const providerKey = lane.current ? providerKeyOf(lane.current) : null;
    if (providerKey !== "anime") return;
    const nextItem = state.items.find(
      (j) =>
        j.status === "queued" &&
        providerKeyOf(j) === "anime" &&
        j.id !== lane.current?.id,
    );
    if (!nextItem) {
      clearPrefetch(lane);
      if (state.paused) persist();
      return;
    }
    if (lane.prefetch?.itemId === nextItem.id) {
      // Re-run once if the previous attempt finished while the queue was paused.
      if (!lane.prefetch.ready && !lane.prefetch.inFlight) {
        clearPrefetch(lane);
      } else {
        return;
      }
    }
    clearPrefetch(lane);

    const controller = new AbortController();
    const entry = {
      itemId: nextItem.id,
      controller,
      handle: null,
      ready: false,
      inFlight: true,
      detail: `Preparing episode ${nextItem.episode} in the background…`,
    };
    lane.prefetch = entry;
    emit("snapshot", snapshot());

    void (async () => {
      try {
        const handle = await prepare(nextItem, {
          signal: controller.signal,
          onStep: (_stage, message) => {
            if (lane.prefetch !== entry || entry.ready || controller.signal.aborted)
              return;
            if (message && message !== entry.detail) {
              entry.detail = `Next: ${nextItem.title} · ${message}`;
              emit("snapshot", snapshot());
            }
          },
        });
        if (!handle || controller.signal.aborted || lane.prefetch !== entry) {
          await Promise.resolve(handle?.dispose?.()).catch(() => {});
          return;
        }
        entry.handle = handle;
        entry.ready = true;
        entry.inFlight = false;
        entry.detail = `Episode ${nextItem.episode} ready — starts instantly`;
        emit("snapshot", snapshot());
      } catch (err) {
        if (controller.signal.aborted) return;
        if (lane.prefetch === entry) {
          lane.prefetch = null;
          emit("snapshot", snapshot());
          if (lane.current && !state.paused && !stopping) {
            setTimeout(() => {
              if (
                lane.current &&
                !state.paused &&
                !stopping &&
                lane.prefetch?.itemId !== nextItem.id
              ) {
                schedulePrefetch(lane);
              }
            }, 4000).unref?.();
          }
        }
      }
    })();
  }

  function reconcilePrefetch() {
    for (const providerKey of ["anime", "movies"]) {
      const lane = laneOf(providerKey);
      if (!lane.current) {
        clearPrefetch(lane);
        continue;
      }
      if (providerKey !== "anime") {
        clearPrefetch(lane);
        continue;
      }
      const nextItem = state.items.find(
        (j) =>
          j.status === "queued" &&
          providerKeyOf(j) === "anime" &&
          j.id !== lane.current?.id,
      );
      if (lane.prefetch && lane.prefetch.itemId !== nextItem?.id) {
        clearPrefetch(lane);
      }
      if (!state.paused && !stopping) schedulePrefetch(lane);
    }
  }

  function next() {
    if (state.paused || stopping) {
      clearAllPrefetch();
      return;
    }
    // Fill each idle provider lane with the first queued job for that provider.
    for (const providerKey of ["anime", "movies"]) {
      const lane = laneOf(providerKey);
      if (lane.current) continue;
      const item = state.items.find(
        (j) =>
          j.status === "queued" &&
          (j.provider === "movies" ? "movies" : "anime") === providerKey,
      );
      if (item) startItem(lane, item);
    }
    reconcilePrefetch();
    // Batch just drained — release the sleep guard and run the power action.
    if (!activeCurrents().length && !state.items.some((j) => j.status === "queued")) {
      setKeepAwake(false);
      if (hadWork) {
        hadWork = false;
        const action = state.preferences.afterQueue;
        if (action === "notify" || action === "sleep") {
          emit("batch-complete", { action });
          void applyPreBatchAction(action).catch(() => {});
        }
      }
    }
  }

  function startItem(lane, item) {
    // Consume a ready prefetched handle for this exact item, if one exists.
    let prepared = null;
    if (lane.prefetch?.itemId === item.id) {
      prepared = lane.prefetch.handle && lane.prefetch.ready ? lane.prefetch.handle : null;
      const entry = lane.prefetch;
      lane.prefetch = null;
      if (!prepared) {
        try {
          entry.controller?.abort();
        } catch {}
        Promise.resolve(entry.handle?.dispose?.()).catch(() => {});
      }
    } else if (lane.prefetch) {
      clearPrefetch(lane);
    }
    hadWork = true;
    setKeepAwake(true);
    const controller = new AbortController();
    lane.controller = controller;
    lane.current = item;
    lane.prepared = prepared;
    const aborter = controller;
    Object.assign(item, {
      status: "running",
      detail: "Opening the browser…",
      started: Date.now(),
      stage: 0,
      retryCount: 0,
    });
    delete item.progress;
    persist();
    if (providerKeyOf(item) === "anime") schedulePrefetch(lane);

    const folderLabel = seriesFolder(item.title, {
      season: item.season,
      isMovie: item.isMovie,
    });
    const dest =
      item.seasonSubfolder && item.season > 0
        ? path.join(item.folder, folderLabel, `Season ${item.season}`)
        : path.join(item.folder, folderLabel);
    const destDisplay =
      item.seasonSubfolder && item.season > 0
        ? `${folderLabel}/Season ${item.season}`
        : folderLabel;

    lane.task = (async () => {
      await verifyDiskSpaceBeforeRun(dest, item);

      let attempt = 0;
      for (;;) {
        try {
          const usedPrepared = attempt === 0 ? lane.prepared : null;
          const file = await run(item, {
            signal: aborter.signal,
            destination: dest,
            ...(usedPrepared ? { prepared: usedPrepared } : {}),
            speedLimit: state.preferences.speedLimit || 0,
            acceleration: state.preferences.acceleration || "balanced",
            onStep: (stage, detail, challenge) => {
              if (!aborter.signal.aborted) {
                Object.assign(item, {
                  stage,
                  detail,
                  status: challenge ? "verification" : "running",
                });
                emit("progress", {
                  id: item.id,
                  stage: item.stage,
                  detail: item.detail,
                  status: item.status,
                  progress: item.progress || null,
                  retryCount: item.retryCount || 0,
                });
              }
            },
            onProgress: (progress) => {
              if (!aborter.signal.aborted) {
                item.progress = progress;
                emit("progress", {
                  id: item.id,
                  stage: item.stage,
                  detail: item.detail,
                  status: item.status,
                  progress,
                  retryCount: item.retryCount || 0,
                });
              }
            },
          });

          const subCount = Array.isArray(file?.subtitles)
            ? file.subtitles.length
            : file?.subtitle
              ? 1
              : 0;
          const subText =
            subCount > 1
              ? `Saved video + ${subCount} subtitles to `
              : subCount === 1
                ? "Saved video + subtitle to "
                : "Saved to ";
          delete item.progress;
          Object.assign(item, {
            status: "saved",
            file,
            stage: 5,
            ended: Date.now(),
            detail: subText + destDisplay,
          });
          recordInLibrary(item);
          return;
        } catch (err) {
          delete item.progress;
          if (
            aborter.signal.aborted ||
            attempt >= maxRetries ||
            isPermanentJobError(err)
          ) {
            throw err;
          }
          attempt += 1;
          item.retryCount = attempt;
          item.status = "running";
          item.stage = 0;
          item.detail = `${err.message} — auto-retrying (${attempt}/${maxRetries})…`;
          emit("progress", {
            id: item.id,
            stage: item.stage,
            detail: item.detail,
            status: item.status,
            progress: null,
            retryCount: attempt,
          });
          await sleep(retryBaseDelayMs * attempt, undefined, {
            signal: aborter.signal,
          });
        }
      }
    })()
      .catch((e) => {
        delete item.progress;
        const cancelled = aborter.signal.aborted;
        const interruptedManual =
          cancelled && stopping && item.browserMode !== "automated";
        Object.assign(item, {
          status: interruptedManual
            ? "queued"
            : cancelled
              ? "cancelled"
              : "error",
          detail: interruptedManual
            ? "Waiting for your file."
            : cancelled
              ? "Download cancelled."
              : e.message,
        });
        if (
          !cancelled &&
          (item.onError === "pause" ||
            e.code === "BRAVE_SESSION_UNAVAILABLE" ||
            e.code === "INSUFFICIENT_DISK_SPACE" ||
            /blocked this browser/i.test(e.message)) &&
          state.items.some((j) => j.status === "queued")
        )
          state.paused = true;
      })
      .finally(() => {
        delete item.progress;
        item.ended ||= Date.now();
        const unusedPrepared = lane.prepared;
        lane.current = null;
        lane.controller = null;
        lane.task = null;
        lane.prepared = null;
        if (unusedPrepared && typeof unusedPrepared.dispose === "function") {
          Promise.resolve(unusedPrepared.dispose()).catch(() => {});
        }
        persist();
        next();
      });
  }

  let lastCleanup = { removedFiles: 0 };

  const subtitleKeyOf = (j) => {
    if (j.provider !== "movies") return j.audio;
    if (Array.isArray(j.subtitles) && j.subtitles.length > 0) {
      return j.subtitles
        .map((s) => String(s.lang || "").toLowerCase())
        .sort()
        .join("+");
    }
    return j.subtitleLang ?? "none";
  };

  const key = (j) =>
    JSON.stringify([
      j.provider ?? "anime",
      j.browserMode ?? "automated",
      j.title.toLowerCase(),
      j.season ?? 0,
      j.episode,
      j.quality,
      subtitleKeyOf(j),
      Boolean(j.muxSubtitles),
      j.fallback,
      j.folder,
    ]);

  function add(data) {
    const isMovies = data.provider === "movies";
    const prefs = getPrefs({
      ...state.preferences,
      ...data,
      quality: [1080, 720, 480, 360].includes(Number(data.quality))
        ? Number(data.quality)
        : state.preferences.quality,
    });

    const episodeUrls =
      data.episodeUrls && typeof data.episodeUrls === "object"
        ? data.episodeUrls
        : null;
    const catalogueUrl =
      typeof data.catalogueUrl === "string" &&
      /^https?:\/\//i.test(data.catalogueUrl)
        ? data.catalogueUrl
        : null;
    const poster =
      typeof data.poster === "string" && /^https?:\/\//i.test(data.poster)
        ? data.poster
        : null;

    const rows = [];

    // Upgrade #10: Multi-season TV series batching (organizing into <Title>/Season N/...)
    if (
      isMovies &&
      !data.isMovie &&
      Array.isArray(data.seasonsBatch) &&
      data.seasonsBatch.length > 0
    ) {
      const useSeasonSubfolder =
        data.seasonsBatch.length > 1 || Boolean(data.seasonSubfolder);
      for (const group of data.seasonsBatch) {
        const seNum = Math.max(1, Math.trunc(Number(group?.season) || 1));
        const epNums = Array.isArray(group?.episodes)
          ? group.episodes
              .map((n) => Number(n))
              .filter((n) => Number.isSafeInteger(n) && n >= 1)
          : parseEpisodes(group?.episodes);
        for (const episode of epNums) {
          const movieValidated = validateMovieJob({
            ...prefs,
            ...data,
            season: seNum,
            seasonSubfolder: useSeasonSubfolder,
            quality: data.quality ?? prefs.quality,
            muxSubtitles: data.muxSubtitles ?? prefs.muxSubtitles,
            episode,
            batchEpisodes: epNums,
          });
          rows.push({
            ...prefs,
            ...movieValidated,
            ...(catalogueUrl ? { catalogueUrl } : {}),
            ...(poster ? { poster } : {}),
            ...(prefs.browserMode === "automated" && data.dashboardTab
              ? { dashboardTab: data.dashboardTab }
              : {}),
          });
        }
      }
    } else {
      const episodes =
        isMovies && data.isMovie
          ? [1]
          : parseEpisodes(data.episodes ?? data.episode);

      for (const episode of episodes) {
        if (isMovies) {
          const movieValidated = validateMovieJob({
            ...prefs,
            ...data,
            quality: data.quality ?? prefs.quality,
            muxSubtitles: data.muxSubtitles ?? prefs.muxSubtitles,
            episode,
            batchEpisodes: episodes,
          });
          rows.push({
            ...prefs,
            ...movieValidated,
            ...(catalogueUrl ? { catalogueUrl } : {}),
            ...(poster ? { poster } : {}),
            ...(prefs.browserMode === "automated" && data.dashboardTab
              ? { dashboardTab: data.dashboardTab }
              : {}),
          });
        } else {
          const candidatePlay =
            episodeUrls?.[String(episode)] ?? episodeUrls?.[episode];
          const playUrl =
            typeof candidatePlay === "string" && /^https?:\/\//i.test(candidatePlay)
              ? candidatePlay
              : null;
          rows.push({
            provider: "anime",
            ...validate({ ...data, ...prefs, episode }),
            ...prefs,
            ...(catalogueUrl ? { catalogueUrl } : {}),
            ...(playUrl ? { playUrl } : {}),
            ...(poster ? { poster } : {}),
            ...(prefs.browserMode === "automated" && data.dashboardTab
              ? { dashboardTab: data.dashboardTab }
              : {}),
          });
        }
      }
    }

    const existing = new Set(
      state.items
        .filter((j) => j.status === "queued" || activeStates.has(j.status))
        .map(key),
    );
    const added = rows.filter((row) => !existing.has(key(row)));
    if (!added.length)
      throw Error(
        "These items are already in the queue with the same settings.",
      );
    for (const row of added)
      state.items.push({
        ...row,
        id: randomUUID(),
        stage: 0,
        status: "queued",
        detail: "Waiting in queue.",
        created: Date.now(),
      });
    persist();
    next();
    return added.length;
  }

  function action(payload) {
    const { op, id, dashboardTab } = payload || {};
    const j = id ? state.items.find((x) => x.id === id) : null;
    if (op === "pause") {
      state.paused = true;
      clearAllPrefetch();
    } else if (op === "resume") {
      state.paused = false;
      if (dashboardTab)
        for (const item of state.items)
          if (item.status === "queued" && item.browserMode === "automated")
            item.dashboardTab = dashboardTab;
    } else if (op === "clear-finished") {
      state.items = state.items.filter(
        (x) => activeStates.has(x.status) || x.status === "queued",
      );
    } else if (op === "cleanup-watched") {
      // Upgrade #75: delete watched files from disk (and drop them from the
      // Saved library) after explicit confirmation from the UI.
      let removedFiles = 0;
      const keep = [];
      const cleanedIds = new Set();
      for (const entry of state.library) {
        if (entry.watched && entry.file?.path) {
          try {
            unlinkSync(entry.file.path);
            removedFiles += 1;
          } catch {}
          for (const sub of entry.file.subtitles || []) {
            if (sub?.path) {
              try {
                unlinkSync(sub.path);
              } catch {}
            }
          }
          cleanedIds.add(entry.id);
          delete state.watched[entry.id];
        } else {
          keep.push(entry);
        }
      }
      state.library = keep;
      // Drop saved queue rows that pointed at the deleted files so the Saved
      // list cannot resurrect them from state.items.
      state.items = state.items.filter(
        (x) => !(x.status === "saved" && cleanedIds.has(x.id)),
      );
      lastCleanup = { removedFiles };
      if (removedFiles > 0) {
        // Cleanup removes files on disk; no queue item changes.
      }
    } else if (op === "redownload" && id) {
      const source =
        j || state.library.find((entry) => entry.id === id) || null;
      if (!source) throw Error("Could not find this item to re-download.");
      return add({
        provider: source.provider || "anime",
        title: source.title,
        episode: source.episode,
        episodes: String(source.episode),
        season: source.season || 0,
        isMovie: Boolean(source.isMovie),
        subtitleLang: source.subtitleLang,
        subtitleLabel: source.subtitleLabel,
        subtitles: source.subtitles,
        detailPath: source.detailPath,
        subjectId: source.subjectId,
        searchQuery: source.searchQuery || source.title,
        quality: source.quality,
        audio: source.audio,
        fallback: source.fallback ?? state.preferences.fallback,
        catalogueUrl: source.catalogueUrl,
        poster: source.poster,
        ...(source.playUrl
          ? { episodeUrls: { [String(source.episode)]: source.playUrl } }
          : {}),
        dashboardTab,
      });
    } else if (op === "watched" && id) {
      // Upgrade #75: mark a saved library item watched/unwatched. Works for
      // both library entries and queue rows.
      const nextVal = Boolean(payload?.watched);
      const entry =
        state.library.find((e) => e.id === id) ||
        state.items.find((e) => e.id === id);
      if (entry) entry.watched = nextVal;
      if (state.items.some((x) => x.id === id)) j.watched = nextVal;
      if (nextVal) state.watched[id] = true;
      else delete state.watched[id];
    } else if (op === "watchlist-add" || op === "watchlist-remove") {
      // Upgrade #80: auto-queue watchlist for airing anime.
      const title = String(payload?.title || j?.title || "").trim();
      const session = String(payload?.session || j?.session || "");
      if (title) {
        const list = state.watchlist;
        const idx = list.findIndex(
          (w) => w.title.toLowerCase() === title.toLowerCase(),
        );
        if (op === "watchlist-remove") {
          if (idx >= 0) list.splice(idx, 1);
        } else if (idx < 0) {
          list.push({
            title,
            session,
            quality: Number(payload?.quality) || state.preferences.quality,
            audio: payload?.audio || state.preferences.audio,
            added: Date.now(),
          });
        }
      }
    } else if (!j) {
      throw Error("This item is no longer in the queue.");
    } else if (op === "cancel" && findActiveLaneById(id)) {
      const lane = findActiveLaneById(id);
      j.status = "cancelling";
      j.detail = "Cancelling this download…";
      if (lane.prefetch?.itemId === j.id) clearPrefetch(lane);
      lane.controller?.abort();
    } else if (op === "remove" && !activeStates.has(j.status)) {
      for (const lane of lanes.values()) {
        if (lane.prefetch?.itemId === j.id) clearPrefetch(lane);
      }
      state.items.splice(state.items.indexOf(j), 1);
    } else if (
      op === "retry" &&
      (["cancelled", "error"].includes(j.status) ||
        (j.status === "saved" &&
          j.file?.path &&
          !checkFileExistsCached(j.file.path)))
    ) {
      if (
        state.items.some(
          (other) =>
            other !== j &&
            (other.status === "queued" || activeStates.has(other.status)) &&
            key(other) === key(j),
        )
      )
        throw Error("This item is already queued with the same settings.");
      j.status = "queued";
      if (j.browserMode === "automated" && dashboardTab)
        j.dashboardTab = dashboardTab;
      if (j.provider === "movies") {
        j.batchEpisodes = [j.episode];
      }
      j.detail = "Waiting in queue.";
      j.stage = 0;
      j.retryCount = 0;
      delete j.ended;
      delete j.progress;
    } else if (op === "reorder" && id && typeof payload?.beforeId === "string") {
      // Upgrade #31: drag-to-reorder. `beforeId` is the row the pointer was
      // over; `after: true` drops on its lower half (places the dragged item
      // after it), which is what makes dragging to the very bottom work.
      if (j.status === "queued") {
        const from = state.items.indexOf(j);
        if (from >= 0) {
          state.items.splice(from, 1);
          const target = payload.beforeId
            ? state.items.find((x) => x.id === payload.beforeId && x.status === "queued")
            : null;
          if (target) {
            let at = state.items.indexOf(target);
            if (payload.after) at += 1;
            state.items.splice(at, 0, j);
          } else {
            // Dropped on a non-queued row (or no anchor): move to the end of
            // the waiting list.
            const lastPending = [...state.items].reverse().find((x) => x.status === "queued");
            const insertAt = lastPending
              ? state.items.indexOf(lastPending) + 1
              : state.items.length;
            state.items.splice(insertAt, 0, j);
          }
        }
      }
    } else if (["up", "down", "top"].includes(op) && j.status === "queued") {
      const pending = state.items.filter((x) => x.status === "queued");
      if (op === "top") {
        // Upgrade #31: jump straight to the front instead of 19 arrow clicks.
        const a = state.items.indexOf(j);
        const first = state.items.indexOf(pending[0]);
        if (a >= 0 && first >= 0 && a !== first) {
          state.items.splice(a, 1);
          state.items.splice(first, 0, j);
        }
      } else {
        const other = pending[pending.indexOf(j) + (op === "up" ? -1 : 1)];
        if (other) {
          const a = state.items.indexOf(j),
            b = state.items.indexOf(other);
          [state.items[a], state.items[b]] = [other, j];
        }
      }
    } else {
      throw Error("This action is no longer available.");
    }
    if (op === "reorder" || ["up", "down", "top"].includes(op)) {
      for (const lane of lanes.values()) {
        if (!lane.prefetch || !lane.current) continue;
        const expected = firstQueuedFor("anime");
        const expectedId =
          expected && expected.id !== lane.current.id
            ? expected.id
            : state.items.find(
                (x) =>
                  x.status === "queued" &&
                  providerKeyOf(x) === "anime" &&
                  x.id !== lane.current.id,
              )?.id;
        if (expectedId !== lane.prefetch.itemId) clearPrefetch(lane);
      }
    }
    persist();
    next();
  }

  return {
    snapshot,
    add,
    action,
    // Cheap accessors for hot paths (e.g. the LAN theater asks for prefs on
    // every request) — no history scan, no file-existence checks.
    currentPreferences: () => state.preferences,
    libraryFolder: () => state.preferences.folder,
    recordById(id) {
      if (!id || typeof id !== "string") return null;
      return (
        state.library.find((entry) => entry.id === id) ||
        state.items.find((entry) => entry.id === id && entry.file?.path) ||
        null
      );
    },
    // Upgrade #65: import pre-existing files from the library folder so shows
    // downloaded outside this session still appear as Saved. Async so a big
    // library never blocks SSE, downloads or media streaming. Concurrent calls
    // share one in-flight scan so the same file is never imported twice.
    scanExistingFolder() {
      if (scanExistingInFlight) return scanExistingInFlight;
      const task = (async () => {
        const root = state.preferences.folder;
        if (!root || !existsSync(root)) {
          throw Error("The library folder does not exist yet.");
        }
        const known = new Set(
          [...state.library, ...state.items]
            .map((e) => e.file?.path)
            .filter(Boolean)
            .map((p) => path.resolve(p)),
        );
        const imported = [];
        const stack = [{ dir: root, depth: 0 }];
        while (stack.length) {
          const { dir, depth } = stack.pop();
          if (depth > 3) continue;
          let entries;
          try {
            entries = await readdir(dir, { withFileTypes: true });
          } catch {
            continue;
          }
          const subdirs = [];
          const fileJobs = [];
          for (const ent of entries) {
            if (ent.name.startsWith(".")) continue;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
              subdirs.push({ dir: full, depth: depth + 1 });
              continue;
            }
            if (!ent.isFile() || !MEDIA_EXT.test(ent.name)) continue;
            const resolved = path.resolve(full);
            if (known.has(resolved)) continue;
            // <Title>/<file> or <Title>/Season N/<file>
            const rel = path.relative(root, full).split(path.sep);
            if (rel.length < 2) continue; // only organized library files
            known.add(resolved);
            fileJobs.push({ full, ent, rel });
          }
          const infos = await Promise.all(
            fileJobs.map((job) => stat(job.full).catch(() => null)),
          );
          for (let i = 0; i < fileJobs.length; i += 1) {
            const info = infos[i];
            if (!info || !info.isFile()) continue;
            const { full, ent, rel } = fileJobs[i];
            // Re-check against the live state after awaits: a download may have
            // recorded the same path while this scan was suspended.
            const resolvedFull = path.resolve(full);
            if (
              state.library.some((e) => e.file?.path && path.resolve(e.file.path) === resolvedFull) ||
              state.items.some((e) => e.file?.path && path.resolve(e.file.path) === resolvedFull)
            ) {
              continue;
            }
            const seasonIdx = rel.findIndex((part) => /^Season \d+$/i.test(part));
            const title = rel[0];
            const season = seasonIdx >= 0 ? Number(rel[seasonIdx].split(" ")[1]) : 0;
            const epMatch = /(?:Episode |E|S\d+E)(\d{1,4})/i.exec(ent.name);
            const episode = epMatch ? Number(epMatch[1]) : 0;
            const entry = {
              id: randomUUID(),
              provider: /season/i.test(ent.name) || season > 0 ? "movies" : "anime",
              title,
              episode,
              ...(season > 0 ? { season } : {}),
              quality: Number((/\d{3,4}p/.exec(ent.name) || [1080])[0].replace("p", "")),
              audio: /dub/i.test(ent.name) ? "dub" : "sub",
              poster: null,
              catalogueUrl: null,
              file: {
                path: full,
                filename: ent.name,
                bytes: info.size,
              },
              ended: info.mtimeMs,
              scanned: true,
            };
            state.library.push(entry);
            imported.push(entry);
          }
          for (let i = subdirs.length - 1; i >= 0; i -= 1) stack.push(subdirs[i]);
        }
        if (imported.length) persist();
        return { imported: imported.length };
      })().finally(() => {
        scanExistingInFlight = null;
      });
      scanExistingInFlight = task;
      return task;
    },
    // Upgrade #68: one-click resume after the app closed mid-batch.
    resumeInterrupted() {
      const interrupted = state.items.filter(
        (j) => j.status === "error" && /app closed during/i.test(j.detail || ""),
      );
      for (const j of interrupted) {
        j.status = "queued";
        j.detail = "Waiting in queue.";
        j.stage = 0;
        j.retryCount = 0;
        delete j.ended;
      }
      if (interrupted.length) {
        state.paused = false;
        persist();
        next();
      }
      return { resumed: interrupted.length };
    },
    interruptedCount() {
      return state.items.filter(
        (j) => j.status === "error" && /app closed during/i.test(j.detail || ""),
      ).length;
    },
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    async importVideo(id, stream) {
      const lane = findActiveLaneById(id);
      if (!lane || lane.current?.status !== "manual" || !receiveFile)
        throw Error("This episode is not waiting for a local file.");
      const task = lane.task;
      await receiveFile(stream);
      await task;
    },
    preferences(values) {
      const patch = { ...values };
      const sliderKeys = [
        "uiBackdrop",
        "uiGlassFrost",
        "uiBlobbiness",
        "uiStoneDepth",
        "uiTempleCracks",
      ];
      // Older callers (and partial API payloads) send sliders without the
      // per-theme map: mirror them into the active theme's entry.
      if (
        sliderKeys.some((key) => key in patch) &&
        !("uiAppearanceMap" in patch)
      ) {
        const theme =
          (patch.uiTheme ?? state.preferences.uiTheme) === "nocturne"
            ? "nocturne"
            : "firn";
        const map = sanitizeAppearanceMap(
          state.preferences.uiAppearanceMap,
          state.preferences,
        );
        map[theme] = sanitizeAppearanceSettings(
          { ...state.preferences, ...patch },
          map[theme],
        );
        patch.uiAppearanceMap = map;
      }
      state.preferences = getPrefs({ ...state.preferences, ...patch });
      persist();
      return state.preferences;
    },
    async stop() {
      stopping = true;
      clearAllPrefetch();
      for (const lane of lanes.values()) lane.controller?.abort();
      await Promise.all([...lanes.values()].map((l) => l.task).filter(Boolean));
      setKeepAwake(false);
      if (persistTimer) clearTimeout(persistTimer);
      await persistInFlight?.catch(() => {});
      persistNow();
      subscribers.clear();
      release();
    },
  };
}
