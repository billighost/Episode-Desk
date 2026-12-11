import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { saveVideo } from "./save-video.mjs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { defaults, downloadDir, validate } from "./runner.mjs";
import { parseEpisodes } from "./episodes.mjs";

export const defaultPrefs = {
  browserMode: "automated",
  quality: 1080,
  audio: "sub",
  fallback: true,
  folder: downloadDir,
  organize: true,
  onError: "pause",
};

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
    throw Error("Enter a full folder path on this computer (for example C:\\Users\\you\\Downloads\\Episode Desk).");
  if (!["pause", "continue"].includes(p.onError))
    throw Error("Choose valid queue settings.");
  return {
    quality,
    audio,
    fallback,
    browserMode: "automated",
    folder: path.normalize(cleanedFolder),
    organize: true,
    onError: p.onError,
  };
}

export function seriesFolder(title) {
  const name =
    String(title || "")
      .normalize("NFKC")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 100) || "Series";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
    ? "_" + name
    : name;
}

const activeStates = new Set([
  "running",
  "verification",
  "cancelling",
  "manual",
  "importing",
]);

export const storePath = path.join(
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

export function createQueue({ run, stateFile, folder = downloadDir }) {
  const release = lockStore(stateFile);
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
      if (j.status === "saved" && j.file && !libIds.has(j.id)) {
        state.library.push({ ...j });
        libIds.add(j.id);
      } else if (j.status === "manual") {
        Object.assign(j, { status: "queued", detail: "Waiting in queue." });
      } else if (activeStates.has(j.status)) {
        Object.assign(j, {
          status: "error",
          detail:
            "The app closed during this episode. Check the folder before retrying.",
        });
      }
    }
    if (state.items.some((j) => j.status === "queued")) state.paused = true;
  }

  let current = null,
    controller = null,
    stopping = false,
    activeTask,
    receiveFile;

  function persist() {
    if (!stateFile) return;
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile + ".tmp", JSON.stringify(state), { mode: 0o600 });
    renameSync(stateFile + ".tmp", stateFile);
  }
  persist();

  function recordInLibrary(savedItem) {
    const idx = state.library.findIndex((x) => x.id === savedItem.id);
    const entry = {
      id: savedItem.id,
      title: savedItem.title,
      episode: savedItem.episode,
      quality: savedItem.quality,
      audio: savedItem.audio,
      poster: savedItem.poster || null,
      catalogueUrl: savedItem.catalogueUrl || null,
      file: savedItem.file,
      ended: savedItem.ended || Date.now(),
    };
    if (idx >= 0) state.library[idx] = entry;
    else state.library.push(entry);
  }

  function snapshot() {
    const libIds = new Set(state.library.map((x) => x.id));
    const mergedHistory = [
      ...state.library,
      ...state.items.filter((j) => j.status === "saved" && j.file && !libIds.has(j.id)),
    ].sort((a, b) => (b.ended || 0) - (a.ended || 0));

    return {
      defaults,
      preferences: state.preferences,
      paused: state.paused,
      items: state.items,
      folder: state.preferences.folder,
      job: current || state.items.at(-1) || null,
      history: mergedHistory,
    };
  }

  function waitForLocalFile(item, { signal, destination }) {
    const prompt =
      "Download this episode in the new Brave window. Then choose the finished video to copy it into your library.";
    item.status = "manual";
    item.detail = prompt;
    persist();
    let importing = false,
      abort;
    return new Promise((resolve, reject) => {
      abort = () => {
        if (!importing) reject(Error("Cancelled."));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      receiveFile = async (stream) => {
        if (importing || signal.aborted)
          throw Error("This episode is already being updated.");
        importing = true;
        item.status = "importing";
        item.detail = "Copying the video into your library…";
        try {
          const file = await saveVideo({
            destination,
            title: item.title,
            episode: item.episode,
            signal,
            write: (filename) =>
              pipeline(
                stream,
                createWriteStream(filename, { flags: "wx", mode: 0o600 }),
                { signal },
              ),
          });
          resolve(file);
        } catch (e) {
          if (signal.aborted) reject(e);
          else {
            item.status = "manual";
            item.detail =
              e.message + " Choose the finished episode and try again.";
          }
          throw e;
        } finally {
          importing = false;
        }
      };
    }).finally(() => {
      receiveFile = null;
      signal.removeEventListener("abort", abort);
    });
  }

  function next() {
    if (current || state.paused || stopping) return;
    const item = state.items.find((j) => j.status === "queued");
    if (!item) return;
    controller = new AbortController();
    const aborter = controller;
    current = item;
    Object.assign(item, {
      status: "running",
      detail: "Opening the browser…",
      started: Date.now(),
      stage: 0,
    });
    persist();
    // Always create a dedicated subfolder per anime title inside the chosen folder
    const dest = path.join(item.folder, seriesFolder(item.title));
    activeTask = Promise.resolve()
      .then(() =>
        run(item, {
          signal: aborter.signal,
          destination: dest,
          onStep: (stage, detail, challenge) => {
            if (!aborter.signal.aborted)
              Object.assign(item, {
                stage,
                detail,
                status: challenge ? "verification" : "running",
              });
          },
        }),
      )
      .then((file) => {
        Object.assign(item, {
          status: "saved",
          file,
          stage: 5,
          ended: Date.now(),
          detail: "Saved to " + seriesFolder(item.title),
        });
        recordInLibrary(item);
      })
      .catch((e) => {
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
            /blocked this browser/i.test(e.message)) &&
          state.items.some((j) => j.status === "queued")
        )
          state.paused = true;
      })
      .finally(() => {
        item.ended ||= Date.now();
        current = null;
        controller = null;
        persist();
        next();
      });
  }

  const key = (j) =>
    JSON.stringify([
      j.browserMode ?? "automated",
      j.title.toLowerCase(),
      j.episode,
      j.quality,
      j.audio,
      j.fallback,
      j.folder,
    ]);

  function add(data) {
    const prefs = getPrefs({ ...state.preferences, ...data });
    const episodes = parseEpisodes(data.episodes ?? data.episode);
    const episodeUrls =
      data.episodeUrls && typeof data.episodeUrls === "object"
        ? data.episodeUrls
        : null;
    const catalogueUrl =
      typeof data.catalogueUrl === "string" && /^https?:\/\//i.test(data.catalogueUrl)
        ? data.catalogueUrl
        : null;
    const poster =
      typeof data.poster === "string" && /^https?:\/\//i.test(data.poster)
        ? data.poster
        : null;

    const rows = episodes.map((episode) => {
      const candidatePlay = episodeUrls?.[String(episode)] ?? episodeUrls?.[episode];
      const playUrl =
        typeof candidatePlay === "string" && /^https?:\/\//i.test(candidatePlay)
          ? candidatePlay
          : null;
      return {
        ...validate({ ...data, ...prefs, episode }),
        ...prefs,
        ...(catalogueUrl ? { catalogueUrl } : {}),
        ...(playUrl ? { playUrl } : {}),
        ...(poster ? { poster } : {}),
        ...(prefs.browserMode === "automated" && data.dashboardTab
          ? { dashboardTab: data.dashboardTab }
          : {}),
      };
    });
    const existing = new Set(
      state.items
        .filter((j) => j.status === "queued" || activeStates.has(j.status))
        .map(key),
    );
    const added = rows.filter((row) => !existing.has(key(row)));
    if (!added.length)
      throw Error(
        "These episodes are already in the queue with the same settings.",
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

  function action({ op, id, dashboardTab }) {
    const j = id ? state.items.find((x) => x.id === id) : null;
    if (op === "pause") state.paused = true;
    else if (op === "resume") {
      state.paused = false;
      if (dashboardTab)
        for (const item of state.items)
          if (item.status === "queued" && item.browserMode === "automated")
            item.dashboardTab = dashboardTab;
    } else if (op === "clear-finished") {
      state.items = state.items.filter(
        (x) => activeStates.has(x.status) || x.status === "queued",
      );
    } else if (!j) {
      throw Error("This episode is no longer in the queue.");
    } else if (op === "cancel" && current?.id === id) {
      j.status = "cancelling";
      j.detail = "Cancelling this episode…";
      controller.abort();
    } else if (op === "remove" && !activeStates.has(j.status)) {
      state.items.splice(state.items.indexOf(j), 1);
    } else if (op === "retry" && ["cancelled", "error"].includes(j.status)) {
      if (
        state.items.some(
          (other) =>
            (other.status === "queued" || activeStates.has(other.status)) &&
            key(other) === key(j),
        )
      )
        throw Error("This episode is already queued with the same settings.");
      j.status = "queued";
      if (j.browserMode === "automated" && dashboardTab)
        j.dashboardTab = dashboardTab;
      j.detail = "Waiting in queue.";
      j.stage = 0;
      delete j.ended;
    } else if (["up", "down"].includes(op) && j.status === "queued") {
      const pending = state.items.filter((x) => x.status === "queued"),
        other = pending[pending.indexOf(j) + (op === "up" ? -1 : 1)];
      if (other) {
        const a = state.items.indexOf(j),
          b = state.items.indexOf(other);
        [state.items[a], state.items[b]] = [other, j];
      }
    } else {
      throw Error("This action is no longer available.");
    }
    persist();
    next();
  }

  return {
    snapshot,
    add,
    action,
    async importVideo(id, stream) {
      if (current?.id !== id || current.status !== "manual" || !receiveFile)
        throw Error("This episode is not waiting for a local file.");
      const task = activeTask;
      await receiveFile(stream);
      await task;
    },
    preferences(values) {
      state.preferences = getPrefs({ ...state.preferences, ...values });
      persist();
    },
    async stop() {
      stopping = true;
      controller?.abort();
      await activeTask;
      release();
    },
  };
}
