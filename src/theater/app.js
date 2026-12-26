// Firn Theater — client app.
// Vanilla ES modules, no build step: served directly by src/theater/server.mjs.

import {
  $, el, ICONS, iconSvg, fmtBytes, fmtClock, apiUrl, showToast,
} from "./ui.js";
import {
  entryRoot, resumeKey, getResume, getResumeRecord, isWatched, setWatched,
  setUnwatched, clearResumeByKey, listContinue, parentRelOf,
} from "./resume.js";
import { createPlayer } from "./player.js";
import {
  applyAppearance,
  normalizeAppearance,
  readLocalAppearance,
} from "./appearance.js";
import { createOpticalEngine } from "./optical.js";
import { createCracksManager } from "./cracks.js";
import { createElasticPhysics } from "./elastic.js";

const PAGE_SIZE = 120;
const RENDER_CHUNK = 96;
const SMART_LABELS = {
  videos: "All videos",
  images: "All images",
  audio: "All audio",
  recent: "Recently added",
};
const SMART_EMPTY = {
  videos: "No videos here yet",
  images: "No images here yet",
  audio: "No audio here yet",
  recent: "Nothing recent here",
};

const state = {
  roots: [],
  rootId: null,
  rel: "",
  view: "browse", // "browse" | "smart"
  smartView: null,
  smartRel: "",
  smartEntries: [],
  smartTruncated: false,
  smartHint: "",
  smartLoading: false,
  smartSeq: 0,
  data: null,
  entries: [],
  total: 0,
  totalAll: 0,
  serverPaged: false,
  hasMore: false,
  loadingMore: false,
  renderLimit: RENDER_CHUNK,
  previews: new Map(), // key -> previews[]
  layout: localStorage.getItem("firn-theater-layout") === "list" ? "list" : "grid",
  sortDir: localStorage.getItem("firn-theater-sort") === "desc" ? "desc" : "asc",
  filter: "",
  search: {
    query: "", kind: "all", entries: [], loading: false, truncated: false,
    hint: "", seq: 0, timer: 0, active: false,
  },
  loading: false,
  navSeq: 0,
  navAbort: null,
  searchAbort: null,
  rendered: { folders: 0, files: 0 },
  previewInFlight: new Set(),
  offline: false,
  idleLockMin: 30,
  lastActivityAt: Date.now(),
  appearance: normalizeAppearance(readLocalAppearance() || {}),
  // Desk-owned slider settings for every theme × style combo (read-only here).
  appearanceByTheme: null,
};

/* ---- persistence: last folder + per-folder sort/filter ---- */
const FOLDER_PREFS_KEY = "firn-theater-folder-prefs";
const LAST_FOLDER_KEY = "firn-theater-last";

function folderKey(rootId, rel) {
  return `${rootId}|${rel || ""}`;
}

function readFolderPrefs(rootId, rel) {
  try {
    const all = JSON.parse(localStorage.getItem(FOLDER_PREFS_KEY) || "{}");
    const p = all[folderKey(rootId, rel)];
    return p && typeof p === "object" ? p : {};
  } catch {
    return {};
  }
}

function saveFolderPrefsFor(rootId, rel, patch) {
  if (rootId == null) return;
  try {
    const all = JSON.parse(localStorage.getItem(FOLDER_PREFS_KEY) || "{}");
    const k = folderKey(rootId, rel);
    all[k] = { ...(all[k] || {}), ...patch };
    const keys = Object.keys(all);
    if (keys.length > 150) {
      keys.sort().slice(0, keys.length - 150).forEach((x) => delete all[x]);
    }
    localStorage.setItem(FOLDER_PREFS_KEY, JSON.stringify(all));
  } catch {}
}

function saveFolderPrefs(patch) {
  if (state.rootId == null) return;
  saveFolderPrefsFor(state.rootId, state.rel, patch);
}

let filterPrefsTimer = 0;
function scheduleFilterPrefsSave() {
  const rootId = state.rootId;
  const rel = state.rel;
  const filter = state.filter;
  clearTimeout(filterPrefsTimer);
  filterPrefsTimer = setTimeout(() => {
    filterPrefsTimer = 0;
    saveFolderPrefsFor(rootId, rel, { filter });
  }, 240);
}
function cancelFilterPrefsSave() {
  if (filterPrefsTimer) {
    clearTimeout(filterPrefsTimer);
    filterPrefsTimer = 0;
  }
}

function saveLastFolder() {
  try {
    localStorage.setItem(LAST_FOLDER_KEY, JSON.stringify({ rootId: state.rootId, rel: state.rel }));
  } catch {}
}

function readLastFolder() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_FOLDER_KEY) || "null");
    return raw && typeof raw.rootId === "string" && typeof raw.rel === "string" ? raw : null;
  } catch {
    return null;
  }
}

/* ---- Lazy media: thumbnails and folder previews only load when a tile is
   near the viewport. ---- */
let tileObserver = null;

// Thumbnail downloads share the browser's 6-connection pool per origin with
// navigation (/api/browse), file info and video streaming. Keep at most 2
// thumbnails in flight and pause while the player is open so clicking a
// folder, file or root tab never waits behind a queue of slow ffmpeg thumbs.
const thumbs = {
  queue: [],
  active: 0,
  max: 2,
  paused: false,
  inflight: new Set(),
  activated: new Set(),
};

function queueThumb(img) {
  if (!img || !img.isConnected) return;
  if (img.dataset.thumbDone || img.dataset.thumbQueued === "1") return;
  if (!img.dataset.src) return;
  thumbs.activated.add(img);
  img.dataset.thumbQueued = "1";
  thumbs.queue.push(img);
  pumpThumbs();
}

function pumpThumbs() {
  if (thumbs.paused) return;
  while (thumbs.active < thumbs.max && thumbs.queue.length) {
    const img = thumbs.queue.shift();
    if (!img || !img.isConnected || !img.dataset.src) {
      if (img) img.dataset.thumbQueued = "";
      continue;
    }
    img.dataset.thumbQueued = "";
    thumbs.active += 1;
    thumbs.inflight.add(img);
    const finish = () => {
      if (!thumbs.inflight.has(img)) return;
      thumbs.inflight.delete(img);
      thumbs.active = Math.max(0, thumbs.active - 1);
      img.onload = null;
      img.onerror = null;
      if (img.isConnected) {
        img.dataset.thumbDone = "1";
        thumbs.activated.delete(img);
      } else {
        img.dataset.thumbQueued = "";
      }
      pumpThumbs();
    };
    img.onload = finish;
    img.onerror = finish;
    img.src = img.dataset.src;
  }
}

/** Release queue slots held by images that were removed by a board rebuild. */
function pruneDetachedThumbs() {
  for (const img of [...thumbs.inflight]) {
    if (img.isConnected) continue;
    const finish = img.onload;
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    if (typeof finish === "function") finish();
  }
  thumbs.queue = thumbs.queue.filter((img) => img && img.isConnected);
  for (const img of [...thumbs.activated]) {
    if (!img.isConnected) thumbs.activated.delete(img);
  }
}

function abortThumbs() {
  thumbs.queue.length = 0;
  for (const img of thumbs.inflight) {
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    delete img.dataset.thumbDone;
    img.dataset.thumbQueued = "";
  }
  thumbs.inflight.clear();
  thumbs.active = 0;
  // Keep `activated` entries so visible tiles resume after the player closes.
  for (const img of [...thumbs.activated]) {
    if (!img.isConnected) thumbs.activated.delete(img);
  }
}

function pauseThumbs() {
  thumbs.paused = true;
  abortThumbs();
}

function resumeThumbs() {
  thumbs.paused = false;
  // Only re-queue tiles that were already activated (near the viewport); a
  // full querySelectorAll would eagerly fetch every off-screen thumbnail.
  for (const img of [...thumbs.activated]) {
    if (!img.isConnected) {
      thumbs.activated.delete(img);
      continue;
    }
    if (img.dataset.thumbDone || img.getAttribute("src")) continue;
    img.dataset.thumbQueued = "";
    queueThumb(img);
  }
  pumpThumbs();
}

function observeTile(node) {
  if (!("IntersectionObserver" in window)) {
    activateTile(node);
    return;
  }
  if (!tileObserver) {
    tileObserver = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          tileObserver?.unobserve(en.target);
          activateTile(en.target);
        }
      },
      { rootMargin: "300px 0px" },
    );
  }
  tileObserver.observe(node);
}

/* ---- Folder previews: bounded queue + batched requests so a folder with many
   subfolders does not fire one request per visible tile at once. ---- */
const previews = { queue: [], queued: new Set(), active: 0, max: 1, controller: null };

function requestPreviews(rel) {
  const data = state.data;
  if (!data || rel == null) return;
  const rootId = data.root.id;
  const key = `${rootId}:${rel}`;
  if (state.previews.has(key) || state.previewInFlight.has(key) || previews.queued.has(key)) return;
  previews.queued.add(key);
  previews.queue.push({ rootId, rel, key });
  pumpPreviews();
}

function cancelPreviews() {
  previews.queue.length = 0;
  previews.queued.clear();
  previews.controller?.abort();
  previews.controller = new AbortController();
}

async function pumpPreviews() {
  if (previews.active >= previews.max || !previews.queue.length) return;
  const rootId = previews.queue[0].rootId;
  const batch = [];
  while (previews.queue.length && batch.length < 6 && previews.queue[0].rootId === rootId) {
    const item = previews.queue.shift();
    previews.queued.delete(item.key);
    if (state.previews.has(item.key) || state.previewInFlight.has(item.key)) continue;
    state.previewInFlight.add(item.key);
    batch.push(item);
  }
  if (!batch.length) {
    pumpPreviews();
    return;
  }
  previews.active += 1;
  if (!previews.controller) previews.controller = new AbortController();
  const signal = previews.controller.signal;
  try {
    const qs = new URLSearchParams({ root: rootId });
    for (const item of batch) qs.append("rel", item.rel);
    const res = await fetch(`/api/previews?${qs.toString()}`, {
      cache: "no-store",
      signal,
    });
    if (!res.ok) {
      for (const item of batch) state.previews.set(item.key, []);
    } else {
      const data = await res.json().catch(() => ({}));
      const map =
        batch.length > 1
          ? data.previews && typeof data.previews === "object"
            ? data.previews
            : {}
          : { [batch[0].rel]: data.previews || [] };
      for (const item of batch) {
        const list = map[item.rel];
        state.previews.set(item.key, Array.isArray(list) ? list : []);
      }
    }
  } catch {
    // Network hiccup or aborted navigation: leave uncached so a revisit retries.
  } finally {
    for (const item of batch) state.previewInFlight.delete(item.key);
    previews.active = Math.max(0, previews.active - 1);
  }
  for (const item of batch) {
    if (state.previews.has(item.key)) updateFolderTilePreview(item.rel);
  }
  pumpPreviews();
}

function activateTile(node) {
  if (node.dataset.tileKind === "resume") {
    const img = node.querySelector("img[data-src]");
    if (img) queueThumb(img);
    return;
  }
  if (node.dataset.tileKind === "folder") {
    const rel = node.dataset.rel;
    if (rel != null) requestPreviews(rel);
    for (const img of node.querySelectorAll("img[data-src]")) queueThumb(img);
    return;
  }
  const img = node.querySelector("img[data-src]");
  if (img) queueThumb(img);
}

function announce(text) {
  const node = $("#announcer");
  if (node) node.textContent = text || "";
}

/* ============================================================================
   PIN GATE
   ============================================================================ */
const pin = {
  input: null,
  cells: [],
  form: null,
  submit: null,
  status: null,
  otp: null,
  busy: false,
  success: false,
  lockedUntil: 0,
  lockTimer: null,
};

// Touch devices use only the on-screen keypad: never focus the hidden input
// there (iOS/Android would raise the native keyboard). Desktops keep focus on
// the input for paste and physical-keyboard entry.
function pinFocusAllowed() {
  try {
    return window.matchMedia("(pointer: fine)").matches;
  } catch {
    return true;
  }
}

function focusPinInput(options) {
  if (!pinFocusAllowed()) return;
  pin.input?.focus(options);
}

function pinValue() {
  return pin.input.value.replace(/\D/g, "").slice(0, 4);
}

function renderOtp() {
  const value = pin.input.value;
  pin.cells.forEach((cell, i) => {
    const ch = value[i];
    cell.textContent = ch ? "●" : "";
    cell.classList.toggle("is-filled", Boolean(ch));
    cell.classList.toggle("is-active", i === value.length && document.activeElement === pin.input);
  });
  pin.submit.disabled = value.length !== 4 || pin.busy || pin.success || Date.now() < pin.lockedUntil;
}

function setPinStatus(message, isError = false) {
  pin.status.textContent = message || "";
  pin.status.classList.toggle("is-error", Boolean(isError));
}

function clearOtpError() {
  pin.otp.classList.remove("is-error");
}

function setPin(next) {
  if (Date.now() < pin.lockedUntil || pin.busy || pin.success) return;
  clearOtpError();
  pin.input.value = next.replace(/\D/g, "").slice(0, 4);
  renderOtp();
  if (pin.input.value.length === 4) {
    requestAnimationFrame(() => submitPin());
  }
}

function countdownLock() {
  clearInterval(pin.lockTimer);
  const tick = () => {
    const left = pin.lockedUntil - Date.now();
    if (left <= 0) {
      clearInterval(pin.lockTimer);
      pin.lockedUntil = 0;
      setPinStatus("");
      renderOtp();
      return;
    }
    setPinStatus(`Too many attempts. Try again in ${Math.ceil(left / 1000)}s.`, true);
    pin.submit.disabled = true;
  };
  tick();
  pin.lockTimer = setInterval(tick, 250);
}

const LOCK_MARK_KEY = "firn-theater-locked";
function isLockMarked() {
  try {
    return localStorage.getItem(LOCK_MARK_KEY) === "1";
  } catch {
    return false;
  }
}
function setLockMarked(on) {
  try {
    if (on) localStorage.setItem(LOCK_MARK_KEY, "1");
    else localStorage.removeItem(LOCK_MARK_KEY);
  } catch {}
}

async function submitPin() {
  const value = pinValue();
  if (value.length !== 4 || pin.busy || pin.success || Date.now() < pin.lockedUntil) return;
  pin.busy = true;
  pin.submit.disabled = true;
  setPinStatus("Checking…");
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: value }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      pin.success = true;
      setLockMarked(false);
      pin.otp.classList.remove("is-error");
      pin.otp.classList.add("is-success");
      setPinStatus("Opening theater…");
      state.offline = false;
      updateOfflineNote();
      state.lastActivityAt = Date.now();
      setTimeout(() => void enterApp(), 180);
      return;
    }
    pin.otp.classList.remove("is-success");
    pin.otp.classList.add("is-error");
    if (data.retryAfterMs) pin.lockedUntil = Date.now() + data.retryAfterMs;
    setPinStatus(data.error || "Wrong PIN.", true);
    if (typeof navigator.vibrate === "function") navigator.vibrate(60);
    pin.input.value = "";
    renderOtp();
    if (pin.lockedUntil > Date.now()) countdownLock();
    setTimeout(() => {
      clearOtpError();
      if (Date.now() >= pin.lockedUntil) focusPinInput();
    }, 650);
  } catch {
    state.offline = true;
    updateOfflineNote();
    setPinStatus("Could not reach the theater computer.", true);
    pin.otp.classList.add("is-error");
  } finally {
    pin.busy = false;
    renderOtp();
  }
}

// The QR encoder (~50 KB) is only needed on the PIN gate; load it on demand
// instead of blocking app startup.
let qrcodeFn = null;
let qrcodePromise = null;
function ensureQrcode() {
  if (qrcodeFn) return Promise.resolve(qrcodeFn);
  if (!qrcodePromise) {
    qrcodePromise = import("./vendor/qrcode.mjs")
      .then((mod) => {
        qrcodeFn = mod.default || mod;
        return qrcodeFn;
      })
      .catch(() => null);
  }
  return qrcodePromise;
}

function qrMarkupFor(text) {
  if (!qrcodeFn) return "";
  try {
    const qr = qrcodeFn(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const margin = 3;
    const size = count + margin * 2;
    let rects = "";
    for (let r = 0; r < count; r += 1) {
      for (let c = 0; c < count; c += 1) {
        if (qr.isDark(r, c)) rects += `M${c + margin} ${r + margin}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" aria-hidden="true"><rect width="${size}" height="${size}" fill="#f6f3ec"/><path d="${rects}" fill="#18201d"/></svg>`;
  } catch {
    return "";
  }
}

let gateQrSeq = 0;
async function renderGateQr() {
  const box = $("#gate-qr");
  if (!box) return;
  if (!/^https?:$/.test(location.protocol)) {
    box.closest(".gate-pair")?.setAttribute("hidden", "");
    return;
  }
  const seq = ++gateQrSeq;
  const url = `${location.origin}/`;
  box.title = url;
  if (!qrcodeFn) await ensureQrcode();
  if (seq !== gateQrSeq) return;
  box.innerHTML = qrMarkupFor(url);
}

function updateOfflineNote() {
  const note = $("#offline-note");
  if (note) note.hidden = !state.offline;
}

function initGate() {
  pin.input = $("#otp-input");
  pin.cells = [...document.querySelectorAll(".otp-cell")];
  pin.form = $("#pin-form");
  pin.submit = $("#pin-submit");
  pin.status = $("#pin-status");
  pin.otp = $("#otp");

  pin.input.addEventListener("input", () => {
    const digits = pinValue();
    pin.input.value = digits;
    clearOtpError();
    renderOtp();
    if (digits.length === 4) requestAnimationFrame(() => submitPin());
  });
  pin.input.addEventListener("paste", (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
    setPin(text.replace(/\D/g, ""));
  });
  pin.input.addEventListener("focus", renderOtp);
  pin.input.addEventListener("blur", renderOtp);
  pin.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submitPin();
    }
  });
  pin.form.addEventListener("submit", (e) => {
    e.preventDefault();
    submitPin();
  });
  $("#otp").addEventListener("pointerdown", (e) => {
    // Block the label from focusing the input on touch devices, which would
    // otherwise summon the native keyboard.
    if (!pinFocusAllowed()) e.preventDefault();
  });
  $("#otp").addEventListener("click", () => {
    if (pinFocusAllowed()) focusPinInput({ preventScroll: true });
  });

  $("#keypad").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-key]");
    if (!btn) return;
    if (Date.now() < pin.lockedUntil || pin.busy) return;
    const key = btn.dataset.key;
    const current = pinValue();
    if (key === "back") setPin(current.slice(0, -1));
    else if (key === "clear") setPin("");
    else if (/^\d$/.test(key)) {
      if (current.length < 4) setPin(current + key);
    }
    focusPinInput({ preventScroll: true });
  });

  // Physical keyboard anywhere on the gate feeds the PIN. The readonly input
  // does not fire input events for typing, so this listener owns all keys.
  window.addEventListener("keydown", (e) => {
    if ($("#gate").hidden) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const onKeypad = Boolean(e.target?.closest?.("#keypad [data-key]"));
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      setPin(pinValue() + e.key);
    } else if (e.key === "Backspace") {
      e.preventDefault();
      setPin(pinValue().slice(0, -1));
    } else if (e.key === "Enter" && !onKeypad) {
      e.preventDefault();
      submitPin();
    }
  });

  renderOtp();
  renderGateQr();
  if (pinFocusAllowed()) {
    setTimeout(() => focusPinInput(), 60);
  }
}

async function checkSession() {
  try {
    const res = await fetch("/api/session", { cache: "no-store" });
    const data = await res.json();
    if (data.locked && data.retryAfterMs > 0) {
      pin.lockedUntil = Date.now() + data.retryAfterMs;
      countdownLock();
    }
    if (Number.isFinite(data.idleLockMin)) state.idleLockMin = data.idleLockMin;
    if (data.appearance) adoptServerAppearance(data);
    lastSessionSync = Date.now();
    state.offline = false;
    return Boolean(data.authenticated);
  } catch {
    state.offline = true;
    return false;
  }
}

/* ============================================================================
   MATERIAL APPEARANCE (Relic & Glass / Liquid Glass / Temple Stone × Firn/Nocturne)
   Separate from Episode Desk: on first run it seeds from the desk's saved look;
   after that it persists its own copy on the server and in localStorage.
   ============================================================================ */
let appearanceTimer = 0;

function closeAppearancePop() {
  const pop = document.getElementById("appearance-pop");
  const more = document.getElementById("btn-appearance");
  if (!pop || pop.hidden) return;
  pop.hidden = true;
  if (more) more.setAttribute("aria-expanded", "false");
}

function adoptServerAppearance(data) {
  if (!data || !data.appearance) return;
  // Settings always follow the desk's per-theme map; the theater only keeps
  // its own theme + style choice (already merged into data.appearance).
  if (data.appearanceByTheme) state.appearanceByTheme = data.appearanceByTheme;
  const next = normalizeAppearance(data.appearance);
  state.appearance = next;
  applyAppearance(next, { persist: true });
  syncAppearanceControls();
}

function scheduleAppearanceSave() {
  clearTimeout(appearanceTimer);
  appearanceTimer = setTimeout(async () => {
    appearanceTimer = 0;
    try {
      const res = await fetch("/api/appearance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Only the theme + style choice is the theater's to make; the server
        // fills in the desk's settings for that combination.
        body: JSON.stringify({
          appearance: {
            uiStyle: state.appearance.uiStyle,
            theme: state.appearance.theme,
          },
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.appearance) adoptServerAppearance(data);
    } catch {}
  }, 280);
}

function syncAppearanceControls() {
  const cfg = state.appearance;
  document.querySelectorAll("[data-ui-style-pick]").forEach((btn) => {
    const on = btn.getAttribute("data-ui-style-pick") === cfg.uiStyle;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("is-active", on);
  });
  document.querySelectorAll("[data-theme-pick]").forEach((btn) => {
    const on = btn.getAttribute("data-theme-pick") === cfg.theme;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.classList.toggle("is-active", on);
  });
}

function updateAppearance(patch) {
  let next = normalizeAppearance({ ...state.appearance, ...patch });
  if (patch.theme) {
    // Pull the desk's saved slider settings for the newly chosen theme.
    const settings = state.appearanceByTheme?.[next.theme] || null;
    if (settings) next = normalizeAppearance({ ...next, ...settings });
  }
  state.appearance = next;
  applyAppearance(next, { persist: true });
  syncAppearanceControls();
  scheduleAppearanceSave();
}

function setupAppearance() {
  const pop = document.getElementById("appearance-pop");
  const more = document.getElementById("btn-appearance");
  if (pop && more) {
    const setOpen = (open) => {
      pop.hidden = !open;
      more.setAttribute("aria-expanded", open ? "true" : "false");
    };
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      setOpen(pop.hidden);
    });
    pop.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("pointerdown", (e) => {
      if (pop.hidden) return;
      if (!pop.contains(e.target) && e.target !== more && !more.contains(e.target)) {
        setOpen(false);
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !pop.hidden) {
        e.stopPropagation();
        closeAppearancePop();
        more.focus({ preventScroll: true });
      }
    });
  }
  document.querySelectorAll("[data-ui-style-pick]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const style = btn.getAttribute("data-ui-style-pick");
      if (style) updateAppearance({ uiStyle: style });
    });
  });
  document.querySelectorAll("[data-theme-pick]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const theme = btn.getAttribute("data-theme-pick");
      if (theme) updateAppearance({ theme });
    });
  });
  // Keypad and secondary action buttons participate in the drag-elastic feel.
  document.querySelectorAll(".key, .filter-clear").forEach((btn) => {
    if (!btn.hasAttribute("data-elastic")) btn.setAttribute("data-elastic", "0.9");
  });
  syncAppearanceControls();
}

function showGate(message = "") {
  state.navSeq += 1;
  state.smartSeq = state.navSeq;
  state.navAbort?.abort();
  state.searchAbort?.abort();
  cancelPreviews();
  cancelScheduledRender();
  clearTimeout(onFilterInput._pagedTimer);
  cancelFilterPrefsSave();
  abortThumbs();
  thumbs.paused = false;
  closeContextMenu();
  closeAppearancePop();
  try {
    player.close();
  } catch {}
  resetFilterChrome();
  state.view = "browse";
  state.smartView = null;
  state.smartEntries = [];
  state.loadingMore = false;
  resetSearch();
  document.title = "Firn Theater";
  $("#app").hidden = true;
  $("#player").hidden = true;
  $("#gate").hidden = false;
  pin.input.value = "";
  pin.busy = false;
  pin.success = false;
  pin.otp.classList.remove("is-error", "is-success");
  setPinStatus(message || "");
  renderOtp();
  updateOfflineNote();
  renderGateQr();
  state.lastActivityAt = Date.now();
}

/* ============================================================================
   BROWSER
   ============================================================================ */
function entryKey(type, rel) {
  return `${type}:${rel}`;
}

function hashFor(rootId, rel) {
  return `#/b/${encodeURIComponent(rootId)}?r=${encodeURIComponent(rel || "")}`;
}

function hashForSmart(rootId, smart, rel) {
  return `#/smart/${encodeURIComponent(rootId)}/${smart}?r=${encodeURIComponent(rel || "")}`;
}

function parseHash() {
  const hash = location.hash || "";
  const browse = /^#\/b\/([^/?]+)(?:\?r=(.*))?$/.exec(hash);
  if (browse) {
    try {
      return { view: "browse", rootId: decodeURIComponent(browse[1]), rel: decodeURIComponent(browse[2] || "") };
    } catch {
      return null;
    }
  }
  const smart = /^#\/smart\/([^/?]+)\/([a-z]+)(?:\?r=(.*))?$/.exec(hash);
  if (smart) {
    try {
      return { view: "smart", rootId: decodeURIComponent(smart[1]), smart: smart[2], rel: decodeURIComponent(smart[3] || "") };
    } catch {
      return null;
    }
  }
  return null;
}

function currentHash() {
  if (state.view === "smart" && state.smartView && state.rootId != null) {
    return hashForSmart(state.rootId, state.smartView, state.smartRel || "");
  }
  if (state.rootId != null) return hashFor(state.rootId, state.rel);
  return "";
}

function navigate(rootId, rel, { replace = false } = {}) {
  const hash = hashFor(rootId, rel);
  if (replace) history.replaceState(null, "", hash);
  else history.pushState(null, "", hash);
  void loadBrowse(rootId, rel);
}

function navigateSmart(smart, rootId, rel, { replace = false } = {}) {
  const hash = hashForSmart(rootId, smart, rel || "");
  if (replace) history.replaceState(null, "", hash);
  else if (location.hash !== hash) history.pushState(null, "", hash);
  void loadSmart(rootId, smart, rel || "");
}

async function loadRoots() {
  try {
    const res = await fetch("/api/roots", { cache: "no-store" });
    if (res.status === 401) {
      showGate();
      return false;
    }
    if (!res.ok) return false;
    const data = await res.json();
    state.roots = data.roots || [];
    renderRoots();
    return true;
  } catch {
    state.offline = true;
    return false;
  }
}

function renderRoots() {
  const wrap = $("#roots");
  wrap.replaceChildren();
  for (const root of state.roots) {
    const active = state.view === "browse" && root.id === state.rootId;
    wrap.append(
      el(
        "button",
        {
          type: "button",
          class: `root-chip${active ? " is-active" : ""}`,
          "data-elastic": "1",
          "aria-pressed": active ? "true" : "false",
          title: root.kind === "all" ? "Everything on the desk PC" : root.path || root.label,
          onclick: () => {
            if (active && state.rel === "") return;
            navigate(root.id, "");
          },
        },
        iconSvg(root.kind === "all" ? "drive" : "folder"),
        root.label,
      ),
    );
  }
}

function updateSmartChips() {
  for (const btn of document.querySelectorAll(".smart-chip")) {
    const on = state.view === "smart" && state.smartView === btn.dataset.view;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function resetSearch() {
  clearTimeout(state.search.timer);
  state.search.seq += 1;
  state.searchAbort?.abort();
  state.searchAbort = null;
  state.search.query = "";
  state.search.active = false;
  state.search.loading = false;
  state.search.entries = [];
  state.search.truncated = false;
  state.search.hint = "";
  state.search.timer = 0;
}

// Short-lived in-memory folder cache so back/forward and revisits paint
// instantly while a background refresh keeps the listing fresh.
const browseCache = new Map();
const BROWSE_CACHE_TTL_MS = 60000;
const BROWSE_CACHE_MAX = 24;

function browseCacheKey(rootId, rel, sortDir) {
  return `${rootId}|${rel || ""}|${sortDir}`;
}

function cacheBrowse(key, data) {
  let fingerprint = "";
  try {
    fingerprint = JSON.stringify(data);
  } catch {}
  browseCache.delete(key);
  browseCache.set(key, { at: Date.now(), data, fingerprint });
  if (browseCache.size > BROWSE_CACHE_MAX) {
    const oldest = browseCache.keys().next().value;
    if (oldest && oldest !== key) browseCache.delete(oldest);
  }
}

function readBrowseCache(key) {
  const hit = browseCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > BROWSE_CACHE_TTL_MS) {
    browseCache.delete(key);
    return null;
  }
  // Refresh LRU position.
  browseCache.delete(key);
  browseCache.set(key, hit);
  return hit;
}

function beginNav() {
  state.navAbort?.abort();
  const controller = new AbortController();
  state.navAbort = controller;
  return controller;
}

function applyBrowseData(data, { keepLoading = false } = {}) {
  state.data = data;
  state.rootId = data.root.id;
  state.rel = data.rel;
  state.entries = data.entries || [];
  state.totalAll = Number.isFinite(data.totalAll) ? data.totalAll : state.entries.length;
  state.total = Number.isFinite(data.total) ? data.total : state.entries.length;
  state.serverPaged = state.totalAll > PAGE_SIZE || (Number(data.limit) > 0 && state.totalAll > Number(data.limit));
  state.hasMore = Boolean(data.hasMore);
  state.renderLimit = RENDER_CHUNK;
  if (!keepLoading) showLoading(false);
}

async function loadBrowse(rootId, rel) {
  const seq = ++state.navSeq;
  const controller = beginNav();
  const signal = controller.signal;
  cancelScheduledRender();
  state.loading = true;
  state.view = "browse";
  state.rootId = rootId;
  state.rel = rel;
  state.smartView = null;
  state.smartLoading = false;
  state.smartEntries = [];
  state.loadingMore = false;
  cancelPreviews();
  closeContextMenu();
  resetSearch();
  abortThumbs();
  const prefs = readFolderPrefs(rootId, rel);
  state.sortDir = prefs.sortDir === "desc" ? "desc" : prefs.sortDir === "asc" ? "asc" : (localStorage.getItem("firn-theater-sort") === "desc" ? "desc" : "asc");
  state.filter = typeof prefs.filter === "string" ? prefs.filter : "";
  const filterInput = $("#filter");
  filterInput.value = state.filter;
  syncFilterClear();
  resetFilterChrome();
  applyLayout();
  renderRoots();
  updateSmartChips();

  const cacheKey = browseCacheKey(rootId, rel, state.sortDir);
  const cached = readBrowseCache(cacheKey);
  let showedCached = false;
  if (cached) {
    // Paint the remembered listing immediately; the network refresh below
    // updates it silently if anything changed.
    applyBrowseData(cached.data);
    showedCached = true;
    if (location.hash !== hashFor(state.rootId, state.rel)) {
      history.replaceState(null, "", hashFor(state.rootId, state.rel));
    }
    saveLastFolder();
    if (state.serverPaged && state.filter.trim()) {
      await reloadPaged({ silent: true });
      state.loading = false;
      if (state.view !== "browse") return false;
      render();
      return true;
    }
    render();
    announceIfNeeded(`Folder ${state.rel || cached.data.root.label || ""} loaded`);
  } else {
    showLoading(true);
  }

  try {
    const pagedFilter = state.filter.trim() && cached && cached.data.totalAll > PAGE_SIZE;
    const params = {
      root: rootId,
      rel,
      limit: PAGE_SIZE,
      offset: 0,
      sort: state.sortDir,
      ...(pagedFilter ? { q: state.filter.trim() } : {}),
    };
    const res = await fetch(apiUrl("browse", params), { cache: "no-store", signal });
    if (seq !== state.navSeq || state.view !== "browse") return false;
    if (res.status === 401) {
      if ($("#gate").hidden) showGate();
      return "auth";
    }
    const data = await res.json().catch(() => ({}));
    if (seq !== state.navSeq || state.view !== "browse") return false;
    if (!res.ok) {
      if (showedCached) {
        state.loading = false;
        return true;
      }
      state.data = null;
      state.entries = [];
      showLoading(false);
      renderEmpty("Couldn’t open this folder", data.error || "It may have been moved or is not readable.", true);
      renderCrumbs();
      return res.status === 404 || res.status === 403 || res.status === 400 ? "gone" : "error";
    }
    if (showedCached) {
      let freshPrint = "";
      try {
        freshPrint = JSON.stringify(data);
      } catch {}
      const unchanged = cached && freshPrint && freshPrint === cached.fingerprint;
      cacheBrowse(cacheKey, data);
      if (unchanged) {
        // Same listing: keep the rendered DOM and its loaded thumbnails.
        state.loading = false;
        return true;
      }
    } else {
      cacheBrowse(cacheKey, data);
    }
    applyBrowseData(data);
    showLoading(false);
    if (location.hash !== hashFor(state.rootId, state.rel)) {
      history.replaceState(null, "", hashFor(state.rootId, state.rel));
    }
    saveLastFolder();
    if (state.serverPaged && state.filter.trim()) {
      await reloadPaged({ silent: true });
      state.loading = false;
      if (state.view !== "browse") return false;
      render();
      return true;
    }
    render();
    announceIfNeeded(`Folder ${state.rel || data.root.label || ""} loaded`);
    return true;
  } catch (err) {
    if (err?.name === "AbortError") return false;
    if (seq !== state.navSeq) return false;
    if (showedCached) {
      state.loading = false;
      return true;
    }
    state.offline = navigator.onLine === false || state.offline;
    showLoading(false);
    state.data = null;
    state.entries = [];
    renderCrumbs();
    renderEmpty(
      state.offline ? "You’re offline" : "Could not reach the theater computer",
      state.offline ? "Reconnect to the same home Wi-Fi and try again." : "Check that Episode Desk is still running and on the same Wi-Fi.",
      true,
    );
    return "error";
  } finally {
    if (seq === state.navSeq) state.loading = false;
  }
}

let lastAnnounced = "";
function announceIfNeeded(text, force = false) {
  if (!force && text === lastAnnounced) return;
  lastAnnounced = text;
  announce(text);
}

async function reloadPaged({ silent = false } = {}) {
  if (!state.serverPaged || state.view !== "browse") return;
  const seq = ++state.navSeq;
  const controller = beginNav();
  const signal = controller.signal;
  try {
    const res = await fetch(
      apiUrl("browse", {
        root: state.rootId,
        rel: state.rel,
        limit: PAGE_SIZE,
        offset: 0,
        sort: state.sortDir,
        q: state.filter.trim() || undefined,
      }),
      { cache: "no-store", signal },
    );
    if (seq !== state.navSeq || state.view !== "browse") return;
    if (res.status === 401) {
      if ($("#gate").hidden) showGate();
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (seq !== state.navSeq || state.view !== "browse" || !res.ok) return;
    state.data = data;
    state.entries = data.entries || [];
    state.total = Number.isFinite(data.total) ? data.total : state.entries.length;
    state.hasMore = Boolean(data.hasMore);
    state.loadingMore = false;
    state.renderLimit = RENDER_CHUNK;
    if (!silent) render();
  } catch (err) {
    if (err?.name === "AbortError") return;
  }
}

async function loadSmart(rootId, smart, rel) {
  const seq = ++state.navSeq;
  const controller = beginNav();
  const signal = controller.signal;
  cancelScheduledRender();
  state.smartSeq = seq;
  state.view = "smart";
  state.smartView = smart;
  state.smartRel = rel || "";
  state.rootId = rootId;
  state.smartLoading = true;
  state.smartEntries = [];
  state.smartTruncated = false;
  state.smartHint = "";
  state.filter = "";
  cancelPreviews();
  abortThumbs();
  const filterInput = $("#filter");
  filterInput.value = "";
  syncFilterClear();
  resetFilterChrome();
  resetSearch();
  closeContextMenu();
  renderRoots();
  renderCrumbs();
  updateSmartChips();
  showLoading(true);
  try {
    const res = await fetch(
      apiUrl("smart", { view: smart, root: rootId, rel: rel || "", limit: 300 }),
      { cache: "no-store", signal },
    );
    if (seq !== state.navSeq || state.view !== "smart") return;
    if (res.status === 401) {
      if ($("#gate").hidden) showGate();
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (seq !== state.navSeq || state.view !== "smart") return;
    state.smartLoading = false;
    showLoading(false);
    if (!res.ok) {
      state.smartEntries = [];
      state.smartHint = data.error || "That view isn’t available here.";
    } else {
      state.smartEntries = data.entries || [];
      state.smartTruncated = Boolean(data.truncated);
      state.smartHint = data.hint || "";
    }
    render();
    announceIfNeeded(`${SMART_LABELS[smart] || "Smart view"} loaded`, true);
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (seq !== state.navSeq) return;
    state.smartLoading = false;
    showLoading(false);
    state.smartHint = "Could not reach the theater computer.";
    render();
  } finally {
    if (seq === state.navSeq) state.smartLoading = false;
  }
}

function showLoading(on) {
  $("#loading").hidden = !on;
  if (on) {
    $("#empty").hidden = true;
    $("#board").hidden = true;
  }
}

function renderCrumbs() {
  const crumbsEl = $("#crumbs");
  crumbsEl.replaceChildren();
  const meta = $("#path-meta");
  const back = $("#nav-back");
  if (state.view === "smart") {
    const root = state.roots.find((r) => r.id === state.rootId);
    crumbsEl.append(
      el("span", { class: "crumb is-current", text: `${SMART_LABELS[state.smartView] || "Smart view"}${root ? ` · ${root.label}` : ""}` }),
    );
    meta.textContent = state.smartLoading ? "Scanning…" : `${state.smartEntries.length}${state.smartTruncated ? "+" : ""} items`;
    back.disabled = false;
    back.setAttribute("aria-label", "Back to folder");
    return;
  }
  if (!state.data) {
    meta.textContent = "";
    back.disabled = true;
    return;
  }
  const crumbs = state.data.crumbs || [];
  crumbs.forEach((crumb, idx) => {
    const isLast = idx === crumbs.length - 1;
    crumbsEl.append(
      el(
        "button",
        {
          type: "button",
          class: `crumb${isLast ? " is-current" : ""}`,
          "aria-current": isLast ? "page" : null,
          title: crumb.label,
          onclick: () => {
            if (isLast) return;
            navigate(state.rootId, crumb.rel);
          },
        },
        crumb.label,
      ),
    );
    if (!isLast) {
      const sep = el("span", { class: "crumb-sep", "aria-hidden": "true" });
      sep.append(iconSvg("chevron"));
      crumbsEl.append(sep);
    }
  });
  const c = state.data.counts;
  if (c) {
    const bits = [];
    if (state.serverPaged && state.filter.trim()) {
      bits.push(`${state.total} match${state.total === 1 ? "" : "es"}`);
    } else {
      if (c.folders) bits.push(`${c.folders} folder${c.folders === 1 ? "" : "s"}`);
      const files = c.videos + c.images + c.audio + c.pdfs;
      if (files) bits.push(`${files} file${files === 1 ? "" : "s"}`);
    }
    meta.textContent = bits.join(" · ");
  } else {
    meta.textContent = "";
  }
  back.disabled = crumbs.length <= 1;
  back.setAttribute("aria-label", "Up one folder");
}

function sortedFiltered() {
  const list = state.entries || [];
  if (state.serverPaged) {
    return {
      folders: list.filter((e) => e.type === "folder"),
      files: list.filter((e) => e.type !== "folder"),
    };
  }
  const q = state.filter.trim().toLowerCase();
  const filtered = q ? list.filter((e) => e.name.toLowerCase().includes(q)) : list.slice();
  const dir = state.sortDir === "desc" ? -1 : 1;
  const folders = filtered.filter((e) => e.type === "folder");
  const files = filtered.filter((e) => e.type !== "folder");
  const cmp = (a, b) => dir * a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
  folders.sort(cmp);
  files.sort(cmp);
  return { folders, files };
}

function mediaTypeOf(entry) {
  if (!entry) return null;
  if (entry.kind === "video" || entry.kind === "audio") return entry.kind;
  if (entry.kind === "image") return "image";
  if (entry.kind === "pdf") return "pdf";
  return null;
}

function baseName(rel) {
  const s = String(rel || "");
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

/* ---- rendering ---- */
let renderFrame = 0;
function scheduleRender() {
  if (renderFrame) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = 0;
    render();
  });
}
function cancelScheduledRender() {
  if (renderFrame) {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
  }
}

function fileCountText(files) {
  return state.serverPaged && state.filter.trim() ? `${files.length} of ${state.total}` : String(files.length);
}

function makeSection(label, title, countText, dataSection) {
  return el(
    "section",
    { "aria-label": label, "data-section": dataSection },
    el(
      "div",
      { class: "section-head" },
      el("h2", { class: "section-title", text: title }),
      el("span", { class: "section-count", text: countText }),
    ),
    el("div", { class: "tiles" }),
  );
}

/** Append the next render chunk without destroying existing tiles or their
 *  loaded thumbnails. Returns true when at least one tile was added. */
function appendMoreTiles() {
  if (state.view !== "browse" || !state.data) return false;
  const { folders, files } = sortedFiltered();
  const localTotal = folders.length + files.length;
  const prev = state.rendered || { folders: 0, files: 0 };
  let remaining = Math.max(0, state.renderLimit - (prev.folders + prev.files));
  if (remaining <= 0) return false;
  const newFolders = folders.slice(prev.folders, prev.folders + remaining);
  remaining -= newFolders.length;
  const newFiles = files.slice(prev.files, prev.files + Math.max(0, remaining));
  if (!newFolders.length && !newFiles.length) return false;

  const board = $("#board");
  const oldSentinel = $("#more-sentinel");
  if (oldSentinel) oldSentinel.remove();
  const searchSection = board.querySelector(".search-section");

  if (newFolders.length) {
    let folderSection = board.querySelector('section[data-section="folders"]');
    if (!folderSection) {
      folderSection = makeSection("Folders", "Folders", String(folders.length), "folders");
      const anchor = board.querySelector('section[data-section="files"]') || searchSection;
      if (anchor) board.insertBefore(folderSection, anchor);
      else board.append(folderSection);
    }
    const tiles = folderSection.querySelector(".tiles");
    for (const f of newFolders) tiles.append(observeFolderTile(folderTile(f)));
    const countEl = folderSection.querySelector(".section-count");
    if (countEl) countEl.textContent = String(folders.length);
  }

  if (newFiles.length) {
    let fileSection = board.querySelector('section[data-section="files"]');
    if (!fileSection) {
      fileSection = makeSection("Files", "Files", fileCountText(files), "files");
      if (searchSection) board.insertBefore(fileSection, searchSection);
      else board.append(fileSection);
    }
    const tiles = fileSection.querySelector(".tiles");
    for (const f of newFiles) tiles.append(observeFileTile(fileTile(f)));
    const countEl = fileSection.querySelector(".section-count");
    if (countEl) countEl.textContent = fileCountText(files);
  }

  state.rendered = {
    folders: prev.folders + newFolders.length,
    files: prev.files + newFiles.length,
  };
  if (state.renderLimit < localTotal || state.hasMore) {
    board.append(el("div", { class: "more-sentinel", id: "more-sentinel", "aria-hidden": "true" }, el("span", { class: "spinner" })));
    scheduleMoreObserver();
  }
  return true;
}

function render() {
  closeContextMenu();
  renderCrumbs();
  updateSmartChips();
  const board = $("#board");
  const empty = $("#empty");
  if (state.view === "smart") {
    renderSmart(board, empty);
    return;
  }
  const searchActive = state.search.active;
  const searchHasContent = searchActive && (state.search.loading || state.search.entries.length > 0 || state.search.hint);
  if (!state.data && !searchHasContent) return;
  const { folders, files } = sortedFiltered();
  const hiddenCount = state.data?.hiddenCount || 0;
  const totalAll = state.data ? state.totalAll : 0;
  const hasFilter = Boolean(state.filter.trim());
  const shelfRecords =
    state.data && state.rel === "" && !hasFilter && !searchActive
      ? listContinue(state.rootId, 12)
      : [];

  // Keep the shared IntersectionObserver alive; just detach the old tiles.
  if (tileObserver) {
    for (const node of board.querySelectorAll(TILE_SELECTOR)) tileObserver.unobserve(node);
  }
  board.replaceChildren();
  pruneDetachedThumbs();
  state.rendered = { folders: 0, files: 0 };
  if (!searchHasContent && totalAll === 0 && !hasFilter && !shelfRecords.length) {
    board.hidden = true;
    renderEmpty(
      "This folder is empty",
      hiddenCount
        ? `${hiddenCount} non-media file${hiddenCount === 1 ? " was" : "s were"} hidden. Firn Theater shows videos, images, audio and PDFs.`
        : "Nothing to play here. Open another folder or location above.",
      false,
    );
    return;
  }
  if (!folders.length && !files.length && !shelfRecords.length && !searchHasContent && !searchActive) {
    board.hidden = true;
    renderEmpty("No matches", `Nothing in this folder matches “${state.filter.trim()}”.`, false);
    return;
  }
  empty.hidden = true;
  board.hidden = false;

  if (shelfRecords.length) board.append(continueShelf(shelfRecords));

  let remaining = state.renderLimit;
  const localKeys = new Set();
  for (const e of [...folders, ...files]) localKeys.add(`${state.rootId}|${e.rel}`);

  if (folders.length) {
    const slice = folders.slice(0, remaining);
    remaining -= slice.length;
    const tiles = el("div", { class: "tiles" });
    for (const f of slice) tiles.append(observeFolderTile(folderTile(f)));
    const section = el(
      "section",
      { "aria-label": "Folders", "data-section": "folders" },
      el(
        "div",
        { class: "section-head" },
        el("h2", { class: "section-title", text: "Folders" }),
        el("span", { class: "section-count", text: String(folders.length) }),
      ),
      tiles,
    );
    board.append(section);
    state.rendered.folders = slice.length;
  }
  if (files.length) {
    const slice = files.slice(0, Math.max(0, remaining));
    remaining -= slice.length;
    const tiles = el("div", { class: "tiles" });
    for (const f of slice) tiles.append(observeFileTile(fileTile(f)));
    const section = el(
      "section",
      { "aria-label": "Files", "data-section": "files" },
      el(
        "div",
        { class: "section-head" },
        el("h2", { class: "section-title", text: "Files" }),
        el("span", { class: "section-count", text: fileCountText(files) }),
      ),
      tiles,
    );
    board.append(section);
    state.rendered.files = slice.length;
  }
  if (searchActive) renderSearchSection(board, localKeys);

  const localTotal = folders.length + files.length;
  if (state.data && (state.renderLimit < localTotal || state.hasMore)) {
    board.append(el("div", { class: "more-sentinel", id: "more-sentinel", "aria-hidden": "true" }, el("span", { class: "spinner" })));
    scheduleMoreObserver();
  }
}

function renderSmart(board, empty) {
  if (state.smartLoading) {
    board.hidden = true;
    empty.hidden = true;
    return;
  }
  const q = state.filter.trim().toLowerCase();
  const all = state.smartEntries || [];
  const list = q ? all.filter((e) => e.name.toLowerCase().includes(q)) : all;
  if (!all.length) {
    board.hidden = true;
    renderEmpty(SMART_EMPTY[state.smartView] || "Nothing here yet", state.smartHint || "No matching media was found in this location.", false);
    return;
  }
  if (!list.length) {
    board.hidden = true;
    renderEmpty("No matches", `Nothing here matches “${state.filter.trim()}”.`, false);
    return;
  }
  empty.hidden = true;
  board.hidden = false;
  if (tileObserver) {
    for (const node of board.querySelectorAll(TILE_SELECTOR)) tileObserver.unobserve(node);
  }
  board.replaceChildren();
  pruneDetachedThumbs();
  state.rendered = { folders: 0, files: 0 };
  const tiles = el("div", { class: "tiles" });
  for (const item of list) tiles.append(smartTile(item));
  board.append(
    el(
      "section",
      { "aria-label": SMART_LABELS[state.smartView] || "Smart view" },
      el(
        "div",
        { class: "section-head" },
        el("h2", { class: "section-title", text: SMART_LABELS[state.smartView] || "Results" }),
        el("span", { class: "section-count", text: `${list.length}${state.smartTruncated ? "+" : ""}` }),
      ),
      tiles,
    ),
  );
  if (state.smartTruncated) {
    board.append(el("div", { class: "search-note", text: "Showing the first matches. Open a smaller folder for a complete list." }));
  }
}

let sentinelObserver = null;
function scheduleMoreObserver() {
  if (sentinelObserver) {
    sentinelObserver.disconnect();
    sentinelObserver = null;
  }
  const node = $("#more-sentinel");
  if (!node) return;
  if (!("IntersectionObserver" in window)) {
    handleMoreNeeded();
    return;
  }
  sentinelObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        sentinelObserver?.disconnect();
        sentinelObserver = null;
        handleMoreNeeded();
        break;
      }
    },
    { rootMargin: "420px 0px" },
  );
  sentinelObserver.observe(node);
}

function handleMoreNeeded() {
  if (state.view !== "browse") return;
  const { folders, files } = sortedFiltered();
  const localTotal = folders.length + files.length;
  if (state.renderLimit < localTotal) {
    state.renderLimit += RENDER_CHUNK;
    if (appendMoreTiles()) return;
    render();
    return;
  }
  if (state.hasMore) void loadMorePage();
}

async function loadMorePage() {
  if (state.loadingMore || !state.hasMore || state.view !== "browse") return;
  state.loadingMore = true;
  const seq = state.navSeq;
  try {
    const params = {
      root: state.rootId,
      rel: state.rel,
      limit: PAGE_SIZE,
      offset: state.entries.length,
      sort: state.sortDir,
    };
    if (state.serverPaged && state.filter.trim()) params.q = state.filter.trim();
    const res = await fetch(apiUrl("browse", params), {
      cache: "no-store",
      signal: state.navAbort?.signal,
    });
    if (seq !== state.navSeq) return;
    if (res.status === 401) {
      if ($("#gate").hidden) showGate();
      return;
    }
    if (!res.ok) {
      scheduleMoreRetry();
      return;
    }
    const data = await res.json();
    if (seq !== state.navSeq) return;
    const seen = new Set(state.entries.map((e) => `${e.type}:${e.rel}`));
    for (const e of data.entries || []) {
      const k = `${e.type}:${e.rel}`;
      if (!seen.has(k)) {
        seen.add(k);
        state.entries.push(e);
      }
    }
    state.hasMore = Boolean(data.hasMore);
    if (Number.isFinite(data.total)) state.total = data.total;
    state.renderLimit += RENDER_CHUNK;
    if (!appendMoreTiles()) render();
  } catch (err) {
    if (err?.name === "AbortError") return;
    scheduleMoreRetry();
  } finally {
    state.loadingMore = false;
  }
}

function scheduleMoreRetry() {
  clearTimeout(scheduleMoreRetry._timer);
  scheduleMoreRetry._timer = setTimeout(() => {
    if (state.view === "browse" && state.hasMore && !state.loadingMore && $("#gate").hidden) handleMoreNeeded();
  }, 2500);
}

function renderSearchSection(board, localKeys) {
  const q = state.search.query;
  const section = el("section", { class: "search-section", "aria-label": "Search results" });
  const results = state.search.entries.filter((item) => !localKeys.has(`${item.root}|${item.rel}`));
  section.append(
    el(
      "div",
      { class: "section-head" },
      el("h2", { class: "section-title", text: "Across your folders" }),
      el(
        "span",
        { class: "section-count", text: state.search.loading ? "Searching…" : `${results.length}${state.search.truncated ? "+" : ""}` },
      ),
    ),
  );
  document.querySelectorAll(".smart-chip").forEach((btn) => {
    if (!btn.hasAttribute("data-elastic")) btn.setAttribute("data-elastic", "0.9");
  });
  const kinds = el("div", { class: "search-kinds" });
  for (const [val, label] of [["all", "All"], ["video", "Videos"], ["image", "Images"], ["audio", "Audio"], ["pdf", "PDF"]]) {
    const active = state.search.kind === val;
    kinds.append(
      el("button", {
        type: "button",
        class: `search-kind${active ? " is-active" : ""}`,
        "data-elastic": "1",
        "aria-pressed": active ? "true" : "false",
        text: label,
        onclick: () => {
          if (state.search.kind === val) return;
          state.search.kind = val;
          runSearch(state.filter.trim());
          render();
        },
      }),
    );
  }
  section.append(kinds);
  if (state.search.loading && !state.search.entries.length) {
    section.append(el("div", { class: "search-note", text: `Searching for “${q}”…` }));
  } else if (state.search.hint) {
    section.append(el("div", { class: "search-note", text: state.search.hint }));
  } else if (!state.search.loading && !state.search.entries.length) {
    section.append(el("div", { class: "search-note", text: `No matches for “${q}” in your shared folders.` }));
  } else if (!state.search.loading && !results.length && localKeys.size) {
    section.append(el("div", { class: "search-note", text: "All matches are already shown in this folder." }));
  }
  if (results.length) {
    const tiles = el("div", { class: "tiles" });
    for (const item of results) tiles.append(resultTile(item, "search"));
    section.append(tiles);
  }
  if (state.search.truncated) {
    section.append(el("div", { class: "search-note", text: "Showing the first matches. Type more of the name to narrow it down." }));
  }
  board.append(section);
}

function renderEmpty(title, body, isError) {
  const empty = $("#empty");
  empty.replaceChildren(el("strong", { text: title }), el("p", { text: body }));
  empty.classList.toggle("is-error", Boolean(isError));
  empty.hidden = false;
}

function progressBar(pct, title) {
  return el(
    "span",
    { class: "tile-progress", title: title || null, "aria-hidden": "true" },
    el("span", { style: `width:${Math.max(0, Math.min(100, pct))}%` }),
  );
}

function resumeBits(entry, root) {
  const watched = isWatched(entry, root);
  if (watched) return { watched: true, pct: 100, rec: null };
  const rec = getResumeRecord(resumeKey(entry, root));
  if (!rec) return { watched: false, pct: 0, rec: null };
  return { watched: false, pct: rec.d > 0 ? (rec.t / rec.d) * 100 : 0, rec };
}

function continueShelf(records) {
  const section = el("section", { class: "continue-shelf", "aria-label": "Continue watching" });
  section.append(
    el(
      "div",
      { class: "section-head" },
      el("h2", { class: "section-title", text: "Continue watching" }),
      el("span", { class: "section-count", text: String(records.length) }),
    ),
  );
  const row = el("div", { class: "shelf-row" });
  for (const rec of records) {
    const pct = rec.d > 0 ? Math.round((rec.t / rec.d) * 100) : 0;
    const card = el("button", {
      type: "button",
      class: "continue-card",
      "data-tile-kind": "resume",
      "data-key": rec.key,
      "data-crack-surface": "plaque",
      "data-refract-lens": "card",
      "data-refract-only": "glass",
      title: rec.name || baseName(rec.rel),
      "aria-label": `Resume ${rec.name || baseName(rec.rel)}`,
    });
    const media = el("span", { class: "continue-media" });
    const img = el("img", {
      "data-src": apiUrl("thumb", { root: rec.rootId, rel: rec.rel }),
      alt: "",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.remove();
      media.classList.add("is-fallback");
      media.prepend(iconSvg(rec.kind === "audio" ? "audio" : "video"));
    });
    media.append(img, el("span", { class: "continue-play", "aria-hidden": "true" }, iconSvg("play")));
    media.append(progressBar(pct, `${pct}% watched`));
    const remaining = Math.max(0, (rec.d || 0) - rec.t);
    card.append(
      media,
      el(
        "span",
        { class: "continue-body" },
        el("span", { class: "continue-name", text: rec.name || baseName(rec.rel) }),
        el("span", { class: "continue-meta", text: `${fmtClock(remaining)} left · ${fmtClock(rec.t)} in` }),
      ),
    );
    card.addEventListener("click", () => void openResumeItem(rec));
    observeTile(card);
    row.append(card);
  }
  section.append(row);
  return section;
}

function observeFolderTile(tile) {
  observeTile(tile);
  return tile;
}
function observeFileTile(tile) {
  observeTile(tile);
  return tile;
}

function buildFolderMosaic(previews, known) {
  const mosaic = el("div", { class: "folder-mosaic" });
  const max = Math.min(4, previews.length);
  if (max === 0) {
    mosaic.dataset.count = "0";
    mosaic.append(
      el(
        "div",
        { class: `mosaic-empty${known ? "" : " is-loading"}` },
        el("div", { class: "folder-empty-icon" }, iconSvg("folder"), el("span", { text: known ? "Empty" : "" })),
      ),
    );
    return mosaic;
  }
  mosaic.dataset.count = String(max);
  previews.slice(0, max).forEach((p) => {
    const cell = el("div", { class: "mosaic-cell" });
    const img = el("img", {
      "data-src": apiUrl("thumb", { root: p.root, rel: p.rel }),
      alt: "",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.remove();
      cell.classList.add("is-fallback");
      cell.append(iconSvg(p.kind === "video" ? "video" : "image"));
    });
    cell.append(img);
    if (p.kind === "video") {
      const k = el("span", { class: "mosaic-kind" });
      k.append(iconSvg("play"));
      cell.append(k);
    }
    mosaic.append(cell);
  });
  return mosaic;
}

/** Fill a folder tile's mosaic in place once its previews arrive. */
function updateFolderTilePreview(rel) {
  if (!state.data || state.view !== "browse") return;
  const tile = [...document.querySelectorAll(".folder-tile")].find((node) => node.dataset.rel === rel);
  if (!tile) return;
  const entry = (state.data.entries || []).find((e) => e.type === "folder" && e.rel === rel);
  if (!entry) return;
  const previewKey = `${state.rootId}:${rel}`;
  const previews = state.previews.get(previewKey) || [];
  const known = state.previews.has(previewKey);
  const oldMosaic = tile.querySelector(".folder-mosaic");
  if (!oldMosaic) return;
  const fresh = buildFolderMosaic(previews, known);
  oldMosaic.replaceWith(fresh);
  // The tile is already in/near the viewport (previews load lazily), so start
  // its mosaic thumbnails through the bounded queue right away.
  for (const img of fresh.querySelectorAll("img[data-src]")) queueThumb(img);
  const meta = tile.querySelector(".folder-meta");
  if (meta) {
    let count = meta.querySelector(".folder-count");
    if (previews.length) {
      const text = previews.length >= 4 ? "4+" : String(previews.length);
      if (!count) {
        count = el("span", { class: "folder-count", text });
        meta.append(count);
      } else {
        count.textContent = text;
      }
    } else if (count) {
      count.remove();
    }
  }
}

function folderTile(entry) {
  const key = entryKey("folder", entry.rel);
  const tile = el("button", {
    type: "button",
    class: "folder-tile",
    "data-key": key,
    "data-tile-kind": "folder",
    "data-rel": entry.rel,
    "aria-label": `Folder ${entry.name}`,
    title: entry.name,
  });
  const previewKey = `${state.rootId}:${entry.rel}`;
  const previews = state.previews.get(previewKey) || [];
  const known = state.previews.has(previewKey);
  const hasPreviews = previews.length > 0;
  const mosaic = buildFolderMosaic(previews, known);
  const body = el("div", {
    class: "folder-body",
    "data-crack-surface": "plaque",
    "data-refract-lens": "card",
    "data-refract-only": "glass",
  }, mosaic);
  const glyph = el("span", { class: "folder-glyph" });
  glyph.append(iconSvg(entry.isDrive ? "drive" : "folder"));
  const meta = el(
    "div",
    { class: "folder-meta" },
    glyph,
    el("span", { class: "folder-name", text: entry.name }),
    hasPreviews
      ? el("span", { class: "folder-count", text: previews.length >= 4 ? "4+" : String(previews.length) })
      : null,
  );
  tile.append(el("div", { class: "folder-tab" }), body, meta);
  bindTileActivation(tile, entry);
  return tile;
}

function fileTile(entry) {
  const key = entryKey("file", entry.rel);
  const tile = el("button", {
    type: "button",
    class: "file-tile",
    "data-key": key,
    "data-tile-kind": "file",
    "data-rel": entry.rel,
    "data-crack-surface": "plaque",
    "data-refract-lens": "card",
    "data-refract-only": "glass",
    "aria-label": entry.name,
    title: entry.name,
  });
  const media = el("div", { class: "file-media" });
  const ext = (entry.ext || "").replace(".", "");
  const supportsThumb = (entry.kind === "image" || entry.kind === "video") && ext !== "svg";
  if (supportsThumb) {
    const img = el("img", {
      "data-src": apiUrl("thumb", { root: state.rootId, rel: entry.rel }),
      alt: "",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.remove();
      media.append(fileGlyph(entry));
    });
    media.append(img);
  } else {
    media.append(fileGlyph(entry));
  }
  media.append(el("span", { class: "badge-ext", text: ext || "file" }));
  if (entry.kind === "video") {
    const orb = el("span", { class: "play-orb", "aria-hidden": "true" });
    orb.append(iconSvg("play"));
    media.append(orb);
    const chips = [];
    if (!entry.native) chips.push("Convert");
    if (entry.subtitles?.length) {
      chips.push("CC " + entry.subtitles.map((s) => s.lang.toUpperCase()).join("/"));
    }
    if (chips.length) {
      const row = el("span", { class: "file-chips" });
      for (const text of chips) row.append(el("span", { class: "chip", text }));
      media.append(row);
    }
    const { watched, pct } = resumeBits(entry, state.rootId);
    if (watched) {
      tile.classList.add("is-watched");
      media.append(el("span", { class: "watched-mark", title: "Watched" }, iconSvg("check")));
    } else if (pct > 0) {
      media.append(progressBar(pct, `${Math.round(pct)}% watched`));
    }
  }
  const subBits = [fmtBytes(entry.size)];
  if (entry.kind === "video" && entry.subtitles?.length) {
    subBits.push(`${entry.subtitles.length} subtitle${entry.subtitles.length === 1 ? "" : "s"}`);
  }
  const meta = el(
    "div",
    { class: "file-meta" },
    el("span", { class: "file-name", text: entry.name }),
    el("span", { class: "file-sub", text: subBits.join(" · ") }),
  );
  tile.append(media, meta);
  bindTileActivation(tile, entry);
  return tile;
}

function fileGlyph(entry) {
  const iconName =
    entry.kind === "audio" ? "audio" : entry.kind === "pdf" ? "pdf" : entry.kind === "image" ? "image" : "video";
  const glyph = el("div", { class: "file-glyph" });
  glyph.append(iconSvg(iconName), el("span", { text: entry.kind || "file" }));
  return glyph;
}

function resultTile(item, mode) {
  const root = item.root || state.rootId;
  const entry = { ...item, type: "file" };
  const tile = el("button", {
    type: "button",
    class: "file-tile result-tile",
    "data-key": entryKey("file", `${root}:${item.rel}`),
    "data-tile-kind": "result",
    "data-rel": item.rel,
    "data-crack-surface": "plaque",
    "data-refract-lens": "card",
    "data-refract-only": "glass",
    "aria-label": item.name,
    title: item.name,
  });
  const media = el("div", { class: "file-media" });
  const ext = (item.ext || "").replace(".", "");
  const supportsThumb = (item.kind === "image" || item.kind === "video") && ext !== "svg";
  if (supportsThumb) {
    const img = el("img", {
      "data-src": apiUrl("thumb", { root, rel: item.rel }),
      alt: "",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      img.remove();
      media.append(fileGlyph(item));
    });
    media.append(img);
  } else {
    media.append(fileGlyph(item));
  }
  media.append(el("span", { class: "badge-ext", text: ext || "file" }));
  if (item.kind === "video") {
    const orb = el("span", { class: "play-orb", "aria-hidden": "true" });
    orb.append(iconSvg("play"));
    media.append(orb);
    const { watched, pct } = resumeBits(item, root);
    if (watched) media.append(el("span", { class: "watched-mark", title: "Watched" }, iconSvg("check")));
    else if (pct > 0) media.append(progressBar(pct));
  }
  const pathBits = [];
  if (item.rootLabel) pathBits.push(item.rootLabel);
  if (item.parentRel) pathBits.push(item.parentRel);
  else if (!item.rootLabel && mode === "search") pathBits.push(root);
  pathBits.push(fmtBytes(item.size));
  const meta = el(
    "div",
    { class: "file-meta" },
    el("span", { class: "file-name", text: item.name }),
    el("span", { class: "file-sub", text: pathBits.join(" · ") }),
  );
  tile.append(media, meta);
  bindTileActivation(tile, entry, {
    open: () => {
      if (mode === "smart") openSmartEntry(item);
      else void openSearchResult(item);
    },
  });
  observeTile(tile);
  return tile;
}

function smartTile(item) {
  return resultTile(item, "smart");
}

/* --- Tile interaction: tap opens immediately; right-click / long-press opens
   a small action popover. --- */
const LONG_PRESS_MS = 480;

function bindTileActivation(tile, entry, opts = {}) {
  const open = opts.open || (() => openEntry(entry));
  let pressTimer = null;
  let pressStart = null;
  let longFired = false;

  const cancelPress = () => {
    clearTimeout(pressTimer);
    pressTimer = null;
    pressStart = null;
  };

  tile.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openContextMenu(entry, tile, e.clientX, e.clientY, false, opts.open || null);
  });

  tile.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    longFired = false;
    cancelPress();
    pressStart = { x: e.clientX, y: e.clientY };
    pressTimer = setTimeout(() => {
      longFired = true;
      pressTimer = null;
      if (navigator.vibrate) navigator.vibrate(12);
      openContextMenu(entry, tile, pressStart.x, pressStart.y, false, opts.open || null);
    }, LONG_PRESS_MS);
  });
  tile.addEventListener("pointermove", (e) => {
    if (!pressStart || !pressTimer) return;
    if (Math.abs(e.clientX - pressStart.x) > 10 || Math.abs(e.clientY - pressStart.y) > 10) cancelPress();
  });
  tile.addEventListener("pointerup", cancelPress);
  tile.addEventListener("pointercancel", cancelPress);
  tile.addEventListener("pointerleave", cancelPress);

  tile.addEventListener("click", (e) => {
    if (longFired) {
      longFired = false;
      e.preventDefault();
      return;
    }
    if (suppressClickUntil > Date.now()) return;
    open();
  });
  tile.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      open();
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = tile.getBoundingClientRect();
      openContextMenu(entry, tile, r.left + r.width / 2, r.top + r.height / 2, true, opts.open || null);
    }
  });
}

/* --- Context popover --- */
let suppressClickUntil = 0;
const ctx = { menu: null, entry: null, tile: null, openOverride: null };

function closeContextMenu({ restoreFocus = false } = {}) {
  if (!ctx.menu) return;
  const tile = ctx.tile;
  ctx.menu.hidden = true;
  ctx.menu.onkeydown = null;
  ctx.menu.replaceChildren();
  tile?.classList.remove("is-menu-open");
  ctx.menu = null;
  ctx.entry = null;
  ctx.tile = null;
  ctx.openOverride = null;
  if (restoreFocus && tile?.isConnected) tile.focus({ preventScroll: true });
}

function openContextMenu(entry, tile, x, y, viaKeyboard = false, openOverride = null) {
  const menu = $("#ctx-menu");
  if (!menu) return;
  closeContextMenu();
  ctx.menu = menu;
  ctx.entry = entry;
  ctx.tile = tile;
  ctx.openOverride = openOverride;
  tile?.classList.add("is-menu-open");

  const isFolder = entry.type === "folder" || entry.kind === "folder";
  const root = entryRoot(entry, state.rootId);
  const openLabel = isFolder
    ? "Open"
    : entry.kind === "image" || entry.kind === "pdf"
      ? "View"
      : entry.kind === "audio"
        ? "Listen"
        : "Play";
  const icon = (name) => {
    const span = el("span", { class: "ctx-icon", "aria-hidden": "true" });
    span.innerHTML = ICONS[name] || "";
    return span;
  };

  const items = [];
  items.push(
    el(
      "button",
      {
        type: "button",
        role: "menuitem",
        class: "ctx-item ctx-item-primary",
        onclick: () => {
          closeContextMenu();
          suppressClickUntil = Date.now() + 350;
          (openOverride || openEntry)(entry);
        },
      },
      icon(isFolder ? "folder" : entry.kind === "image" ? "image" : entry.kind === "audio" ? "audio" : entry.kind === "pdf" ? "pdf" : "play"),
      el("span", { text: openLabel }),
    ),
  );
  if (!isFolder) {
    items.push(
      el(
        "button",
        {
          type: "button",
          role: "menuitem",
          class: "ctx-item",
          onclick: () => {
            closeContextMenu();
            suppressClickUntil = Date.now() + 350;
            downloadEntry(entry);
          },
        },
        icon("download"),
        el("span", { text: "Download" }),
      ),
    );
    if (entry.kind === "video") {
      const watched = isWatched(entry, root);
      items.push(
        el(
          "button",
          {
            type: "button",
            role: "menuitem",
            class: "ctx-item",
            onclick: () => {
              closeContextMenu();
              suppressClickUntil = Date.now() + 350;
              toggleWatched(entry);
            },
          },
          icon(watched ? "eye" : "check"),
          el("span", { text: watched ? "Mark unwatched" : "Mark watched" }),
        ),
      );
    }
  } else {
    items.push(
      el(
        "button",
        {
          type: "button",
          role: "menuitem",
          class: "ctx-item",
          onclick: () => {
            closeContextMenu();
            suppressClickUntil = Date.now() + 350;
            downloadZip(entry);
          },
        },
        icon("zip"),
        el("span", { text: "Download as ZIP" }),
      ),
    );
  }
  menu.replaceChildren(...items);
  menu.hidden = false;

  // Position near the pointer / tile without leaving the viewport.
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = menu.getBoundingClientRect();
  let left = x + 4;
  let top = y + 4;
  if (left + rect.width > vw - pad) left = Math.max(pad, x - rect.width - 4);
  if (top + rect.height > vh - pad) top = Math.max(pad, y - rect.height - 4);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  const buttons = [...menu.querySelectorAll("button")];
  menu.onkeydown = (e) => {
    if (!buttons.length) return;
    const i = buttons.indexOf(document.activeElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      buttons[(i + 1 + buttons.length) % buttons.length].focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      buttons[(i - 1 + buttons.length) % buttons.length].focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      buttons[0].focus();
    } else if (e.key === "End") {
      e.preventDefault();
      buttons[buttons.length - 1].focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeContextMenu({ restoreFocus: true });
    }
  };
  if (viaKeyboard) buttons[0]?.focus();
}

function anyMenuOpen() {
  return Boolean(ctx.menu && !ctx.menu.hidden);
}

function toggleWatched(entry) {
  const root = entryRoot(entry, state.rootId);
  if (isWatched(entry, root)) {
    setUnwatched(entry, root);
    showToast("Marked as unwatched");
  } else {
    setWatched(entry, root);
    showToast("Marked as watched");
  }
  render();
  announceIfNeeded(isWatched(entry, root) ? "Marked as watched" : "Marked as unwatched", true);
}

function openEntry(entry) {
  if (entry.type === "folder") {
    navigate(state.rootId, entry.rel);
    return;
  }
  if (entry.kind === "video" || entry.kind === "audio" || entry.kind === "image" || entry.kind === "pdf") {
    openPlayer(entry);
    return;
  }
  downloadEntry(entry);
}

function downloadEntry(entry) {
  const root = entryRoot(entry, state.rootId);
  const url = apiUrl("file", { root, rel: entry.rel, download: 1 });
  const a = el("a", { href: url, download: entry.name, style: "display:none" });
  document.body.append(a);
  a.click();
  setTimeout(() => a.remove(), 1000);
  showToast(`Downloading ${entry.name}`);
}

function downloadZip(entry) {
  const root = entryRoot(entry, state.rootId);
  const url = apiUrl("zip", { root, rel: entry.rel });
  const a = el("a", { href: url, download: `${entry.name}.zip`, style: "display:none" });
  document.body.append(a);
  a.click();
  setTimeout(() => a.remove(), 1500);
  showToast(`Zipping ${entry.name}…`, false, 3600);
}

async function openResumeItem(rec) {
  const key = rec.key;
  const root = rec.rootId;
  if (!root) return;
  const parent = parentRelOf(rec.rel);
  const loaded = await loadBrowse(root, parent);
  if (loaded !== true) {
    if (loaded === "gone") {
      clearResumeByKey(key);
      showToast("That video is no longer available.", true);
      goHomeFallback();
    } else if (loaded === "error") {
      showToast("Couldn’t reach that video. Check your Wi-Fi and try again.", true);
    }
    return;
  }
  let entry = state.entries.find((e) => e.rel === rec.rel && e.type !== "folder");
  if (!entry) {
    let lookupFailed = false;
    try {
      const res = await fetch(apiUrl("browse", { root, rel: parent, q: rec.name || baseName(rec.rel), limit: 30 }), { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        entry = (data.entries || []).find((e) => e.rel === rec.rel && e.type !== "folder");
      } else if (res.status !== 404) {
        lookupFailed = true;
      }
    } catch {
      lookupFailed = true;
    }
    if (!entry && lookupFailed) {
      showToast("Couldn’t reach that video. Check your Wi-Fi and try again.", true);
      return;
    }
  }
  if (!entry) {
    clearResumeByKey(key);
    showToast("That video is no longer available.", true);
    render();
    return;
  }
  openPlayer(entry);
}

async function openSearchResult(item) {
  const root = item.root || state.rootId;
  const parent = item.parentRel != null ? item.parentRel : parentRelOf(item.rel);
  closeContextMenu();
  if (state.view === "browse" && state.rootId === root && state.rel === parent) {
    const existing = state.entries.find((e) => e.rel === item.rel && e.type !== "folder");
    if (existing) {
      openPlayer(existing);
      return;
    }
  }
  const loaded = await loadBrowse(root, parent);
  if (loaded !== true) {
    if (loaded === "error") showToast("Couldn’t open that folder right now.", true);
    return;
  }
  let entry = state.entries.find((e) => e.rel === item.rel && e.type !== "folder");
  if (!entry) {
    try {
      const res = await fetch(apiUrl("browse", { root, rel: parent, q: item.name, limit: 30 }), { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        entry = (data.entries || []).find((e) => e.rel === item.rel && e.type !== "folder");
      }
    } catch {}
  }
  if (!entry) {
    showToast("That file is no longer available there.", true);
    return;
  }
  // Siblings come from the freshly loaded folder so Next/Episodes stay useful.
  openPlayer(entry);
}

function openSmartEntry(item) {
  openPlayer({ ...item }, { list: state.smartEntries });
}

function goUp() {
  if (state.view === "smart") {
    navigate(state.rootId, state.smartRel || "");
    return;
  }
  if (!state.data) return;
  const crumbs = state.data.crumbs || [];
  if (crumbs.length <= 1) return;
  const parent = crumbs[crumbs.length - 2];
  if (parent) navigate(state.rootId, parent.rel);
}

/* ============================================================================
   PLAYER WIRING
   ============================================================================ */
function normalizeEntry(entry, fallbackRoot) {
  return { ...entry, _root: entryRoot(entry, fallbackRoot || state.rootId || "") };
}

function openPlayer(entry, { list } = {}) {
  const root = entryRoot(entry, state.rootId);
  const kind = mediaTypeOf(entry);
  const baseList = list || (state.view === "smart" ? state.smartEntries : state.entries) || [];
  const siblings = baseList.filter((e) => e && e.type !== "folder" && mediaTypeOf(e) === kind);
  let normalized = siblings.map((e) => normalizeEntry(e, e.root || state.rootId));
  let target = normalized.find((e) => e.rel === entry.rel && e._root === root);
  if (!target) {
    target = normalizeEntry(entry, root);
    normalized = [target, ...normalized];
  }
  pauseThumbs();
  cancelPreviews();
  closeContextMenu();
  $("#app").hidden = true;
  $("#player").hidden = false;
  const hash = currentHash();
  if (hash && location.hash !== hash) {
    try {
      history.replaceState(null, "", hash);
    } catch {}
  }
  // Own history entry so the phone/TV Back button returns to the folder.
  try {
    history.pushState({ player: true }, "");
  } catch {}
  player.open(target, { list: normalized });
}

function closePlayer(fromHistory = false) {
  const hadPlayer = player.isOpen();
  player.close();
  $("#player").hidden = true;
  $("#app").hidden = false;
  document.title = "Firn Theater";
  thumbs.paused = false;
  closeContextMenu();
  render();
  resumeThumbs();
  if (hadPlayer && !fromHistory && history.state?.player) {
    // Remove the player history entry we pushed; popstate handles the rest.
    try {
      history.back();
    } catch {}
  }
}

function applyLayout() {
  document.body.classList.toggle("view-list", state.layout === "list");
  const icoGrid = $("#ico-grid");
  const icoList = $("#ico-list");
  if (icoGrid) icoGrid.toggleAttribute("hidden", state.layout === "list");
  if (icoList) icoList.toggleAttribute("hidden", state.layout !== "list");
  $("#btn-layout").setAttribute("aria-label", state.layout === "list" ? "Switch to grid view" : "Switch to list view");
  $("#btn-layout").classList.toggle("is-active", state.layout === "list");
  $("#btn-sort").classList.toggle("is-active", state.sortDir === "desc");
  $("#btn-sort").title = state.sortDir === "desc" ? "Sorted Z → A" : "Sorted A → Z";
}

function syncFilterClear() {
  const input = $("#filter");
  const btn = $("#filter-clear");
  if (!input || !btn) return;
  btn.hidden = !input.value.trim();
}

/** Collapse the mobile search-to-full-width chrome when navigation clears it. */
function resetFilterChrome() {
  $("#search-wrap")?.classList.remove("is-open");
  $(".topbar")?.classList.remove("is-searching");
  closeAppearancePop();
}

function toggleSort() {
  state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
  localStorage.setItem("firn-theater-sort", state.sortDir);
  if (state.view === "browse") saveFolderPrefs({ sortDir: state.sortDir });
  applyLayout();
  if (state.view === "smart") {
    render();
    return;
  }
  if (state.serverPaged) {
    state.renderLimit = RENDER_CHUNK;
    void reloadPaged();
  } else {
    render();
  }
}

function runSearchDebounced(q) {
  clearTimeout(state.search.timer);
  if (q.length < 2) {
    const had = state.search.active;
    resetSearch();
    if (had) render();
    return;
  }
  state.search.timer = setTimeout(() => void runSearch(q), 260);
}

async function runSearch(q) {
  if (!q || q.length < 2 || state.view !== "browse") return;
  const seq = ++state.search.seq;
  state.searchAbort?.abort();
  const controller = new AbortController();
  state.searchAbort = controller;
  state.search.query = q;
  state.search.active = true;
  state.search.loading = true;
  state.search.entries = [];
  state.search.hint = "";
  state.search.truncated = false;
  render();
  const params = { q, kind: state.search.kind !== "all" ? state.search.kind : undefined, limit: 150 };
  if (state.data?.root?.kind === "all") {
    params.scope = "root";
    params.root = state.rootId;
    params.rel = state.rel;
  } else {
    params.scope = "all";
  }
  try {
    const res = await fetch(apiUrl("search", params), { cache: "no-store", signal: controller.signal });
    if (seq !== state.search.seq) return;
    if (res.status === 401) {
      showGate();
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (seq !== state.search.seq) return;
    state.search.loading = false;
    if (!res.ok) {
      state.search.entries = [];
      state.search.hint = data.error || "Search isn’t available right now.";
    } else {
      state.search.entries = data.entries || [];
      state.search.truncated = Boolean(data.truncated);
      state.search.hint = data.hint || "";
    }
    render();
    announceIfNeeded(`${state.search.entries.length} results for ${q}`, true);
  } catch (err) {
    if (err?.name === "AbortError") return;
    if (seq !== state.search.seq) return;
    state.search.loading = false;
    state.search.hint = "Search needs a connection to the theater computer.";
    render();
  }
}

function onFilterInput() {
  const input = $("#filter");
  state.filter = input.value;
  syncFilterClear();
  if (state.view === "smart") {
    scheduleRender();
    return;
  }
  scheduleFilterPrefsSave();
  const q = state.filter.trim();
  if (state.serverPaged) {
    clearTimeout(onFilterInput._pagedTimer);
    const root = state.rootId;
    const rel = state.rel;
    onFilterInput._pagedTimer = setTimeout(() => {
      if (state.view === "browse" && state.rootId === root && state.rel === rel) void reloadPaged();
    }, 220);
    runSearchDebounced(q);
    return;
  }
  scheduleRender();
  runSearchDebounced(q);
}

function clearFilter({ focus = false } = {}) {
  const input = $("#filter");
  input.value = "";
  state.filter = "";
  syncFilterClear();
  resetSearch();
  cancelFilterPrefsSave();
  if (state.view === "browse" && state.rootId != null) saveFolderPrefs({ filter: "" });
  if (state.view === "browse" && state.serverPaged) {
    clearTimeout(onFilterInput._pagedTimer);
    void reloadPaged();
  } else {
    render();
  }
  if (focus) input.focus();
}

/* --- keyboard / D-pad spatial focus --- */
const TILE_SELECTOR = ".folder-tile, .file-tile, .continue-card, .result-tile";

function visibleTiles() {
  return [...document.querySelectorAll(TILE_SELECTOR)].filter((n) => n.offsetParent !== null);
}

function moveFocusSpatial(key) {
  const current = document.activeElement;
  if (!current) return;
  const r = current.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!dir) return;
  const scoreFor = (list) => {
    let best = null;
    let bestScore = Infinity;
    for (const node of list) {
      if (node === current) continue;
      const b = node.getBoundingClientRect();
      if (b.width === 0 && b.height === 0) continue;
      const dx = b.left + b.width / 2 - cx;
      const dy = b.top + b.height / 2 - cy;
      const primary = dx * dir[0] + dy * dir[1];
      if (primary <= 4) continue;
      const perp = Math.abs(dx * dir[1] - dy * dir[0]);
      const score = primary + perp * 2.4;
      if (score < bestScore) {
        bestScore = score;
        best = node;
      }
    }
    return best;
  };
  let best = scoreFor(visibleTiles());
  if (!best) best = scoreFor([...document.querySelectorAll(".root-chip, .smart-chip")]);
  if (best) {
    best.focus({ preventScroll: true });
    best.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function focusFirstTile(key) {
  const tiles = visibleTiles();
  if (!tiles.length) return;
  const forward = key === "ArrowRight" || key === "ArrowDown";
  const target = forward ? tiles[0] : tiles[tiles.length - 1];
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/* --- idle auto-lock (kiosk privacy) --- */
async function autoLock() {
  if (!$("#gate").hidden) return;
  // Mark the device locked first: if the logout request fails (offline), the
  // PIN gate must still not auto-unlock when the network returns.
  setLockMarked(true);
  player.saveNow();
  try {
    await fetch("/api/logout", { method: "POST" });
  } catch {}
  showGate("Locked after inactivity. Enter PIN to continue.");
}

let lastSessionSync = 0;

/** Refresh idle-lock config and detect sessions revoked from the desk. */
async function syncSessionConfig(force = false) {
  if (!$("#gate").hidden) return;
  const now = Date.now();
  if (!force && now - lastSessionSync < 60000) return;
  lastSessionSync = now;
  try {
    const res = await fetch("/api/session", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (Number.isFinite(data.idleLockMin)) state.idleLockMin = data.idleLockMin;
    if (data.appearance) adoptServerAppearance(data);
    if (data.authenticated === false && $("#gate").hidden) {
      showGate("Session ended. Enter PIN to continue.");
    }
  } catch {}
}

function checkIdle() {
  if (!$("#gate").hidden) {
    state.lastActivityAt = Date.now();
    return;
  }
  void syncSessionConfig();
  const min = Number(state.idleLockMin);
  if (!Number.isFinite(min) || min <= 0) return;
  if (player.isPlaying()) {
    state.lastActivityAt = Date.now();
    return;
  }
  if (Date.now() - state.lastActivityAt > min * 60000) void autoLock();
}

function bindIdle() {
  const touch = () => {
    state.lastActivityAt = Date.now();
  };
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel"]) {
    window.addEventListener(ev, touch, { passive: true, capture: true });
  }
  let lastMove = 0;
  window.addEventListener(
    "mousemove",
    () => {
      const now = Date.now();
      if (now - lastMove > 2000) {
        lastMove = now;
        touch();
      }
    },
    { passive: true },
  );
  setInterval(checkIdle, 15000);
}

/* --- service worker --- */
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  let swShouldReload = false;
  let swReloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swShouldReload && !swReloaded) {
      swReloaded = true;
      location.reload();
    }
  });
  const activateWaiting = (reg) => {
    if (reg.waiting) {
      swShouldReload = true;
      reg.waiting.postMessage({ type: "SKIP_WAITING" });
    }
  };
  navigator.serviceWorker
    .register("/sw.js")
    .then((reg) => {
      activateWaiting(reg);
      reg.addEventListener("updatefound", () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener("statechange", () => {
          if (nw.state === "installed" && navigator.serviceWorker.controller) {
            swShouldReload = true;
            nw.postMessage({ type: "SKIP_WAITING" });
          }
        });
      });
      if (reg.active) reg.update().catch(() => {});
    })
    .catch(() => {});
}

/* --- wiring & routing --- */
function bindApp() {
  $("#nav-back").addEventListener("click", () => goUp());
  $("#brand-home").addEventListener("click", (e) => {
    e.preventDefault();
    const lib = state.roots.find((r) => r.kind === "library") || state.roots[0];
    if (lib) navigate(lib.id, "");
  });
  // Topbar layout/sort/refresh/lock live inside the Appearance popover now;
  // dismiss the popover after one of those actions runs.
  const layoutBtn = $("#btn-layout");
  if (layoutBtn) layoutBtn.addEventListener("click", () => {
    state.layout = state.layout === "grid" ? "list" : "grid";
    localStorage.setItem("firn-theater-layout", state.layout);
    applyLayout();
    closeAppearancePop();
  });
  const sortBtn = $("#btn-sort");
  if (sortBtn) sortBtn.addEventListener("click", () => {
    toggleSort();
    closeAppearancePop();
  });
  const refreshBtn = $("#btn-refresh");
  if (refreshBtn) refreshBtn.addEventListener("click", () => {
    state.previews.clear();
    state.previewInFlight.clear();
    void refreshRoots({ force: true });
    if (state.view === "smart" && state.smartView) void loadSmart(state.rootId, state.smartView, state.smartRel);
    else if (state.rootId) void loadBrowse(state.rootId, state.rel);
    closeAppearancePop();
  });
  window.addEventListener("focus", () => {
    if (!$("#gate").hidden) return;
    if (state.view === "browse" && state.rootId) void refreshRoots();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !$("#gate").hidden) {
      void refreshRoots();
      void syncSessionConfig(true);
      // A paged folder's loaded pages are kept; only the root list refreshes.
    }
  });
  const logoutBtn = $("#btn-logout");
  if (logoutBtn) logoutBtn.addEventListener("click", async () => {
    setLockMarked(true);
    player.saveNow();
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch {}
    try {
      history.replaceState(null, "", location.pathname + location.search);
    } catch {}
    closeAppearancePop();
    showGate("Enter PIN to unlock.");
  });

  const filterWrap = $("#search-wrap");
  const filterInput = $("#filter");
  const filterClear = $("#filter-clear");
  filterWrap.addEventListener("click", (e) => {
    if (e.target.closest("#filter-clear")) return;
    if (window.matchMedia("(max-width: 640px)").matches) {
      if (!filterWrap.classList.contains("is-open")) {
        filterWrap.classList.add("is-open");
        $(".topbar").classList.add("is-searching");
        filterInput.focus();
      }
    } else {
      filterInput.focus();
    }
  });
  filterClear.addEventListener("click", (e) => {
    e.stopPropagation();
    clearFilter({ focus: true });
  });
  filterInput.addEventListener("input", onFilterInput);
  filterInput.addEventListener("blur", () => {
    if (!filterInput.value.trim()) {
      filterWrap.classList.remove("is-open");
      $(".topbar").classList.remove("is-searching");
    }
  });
  filterInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      clearFilter();
      filterInput.blur();
      filterWrap.classList.remove("is-open");
      $(".topbar").classList.remove("is-searching");
    }
  });

  $("#smart-views").addEventListener("click", (e) => {
    const btn = e.target.closest(".smart-chip");
    if (!btn || !state.rootId) return;
    const view = btn.dataset.view;
    const rel = state.view === "browse" ? state.rel : state.smartRel || "";
    navigateSmart(view, state.rootId, rel);
  });

  window.addEventListener("popstate", () => {
    if (player.isOpen()) {
      closePlayer(true);
      return;
    }
    onRoute();
  });
  window.addEventListener("hashchange", () => {
    if (player.isOpen()) return;
    onRoute();
  });

  window.addEventListener("keydown", (e) => {
    if (player.handleKey(e)) return;
    if (!$("#gate").hidden) return;
    if (!$("#player").hidden) return;
    const ae = document.activeElement;
    const typing =
      ae === filterInput || ae?.tagName === "INPUT" || ae?.tagName === "TEXTAREA" || ae?.isContentEditable;
    if (typing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape" && anyMenuOpen()) {
      closeContextMenu();
    } else if (e.key === "Backspace") {
      e.preventDefault();
      goUp();
    } else if (e.key === "/") {
      e.preventDefault();
      filterInput.focus();
      filterWrap.classList.add("is-open");
    } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
      if (ae && ae.matches?.(TILE_SELECTOR)) {
        e.preventDefault();
        moveFocusSpatial(e.key);
      } else if (ae && ae.matches?.(".root-chip, .smart-chip")) {
        e.preventDefault();
        moveFocusSpatial(e.key);
      } else if (!ae || ae === document.body || ae.id === "stage") {
        e.preventDefault();
        focusFirstTile(e.key);
      }
    }
  });

  // Dismiss the popover on any outside interaction.
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!anyMenuOpen()) return;
      if (ctx.menu && ctx.menu.contains(e.target)) return;
      if (e.target?.closest?.(".folder-tile, .file-tile, .result-tile, .continue-card")) {
        suppressClickUntil = Date.now() + 350;
      }
      closeContextMenu();
    },
    true,
  );
  window.addEventListener("scroll", () => closeContextMenu(), true);
  window.addEventListener("resize", () => closeContextMenu());
  window.addEventListener("blur", () => closeContextMenu());
  if ($("#stage")) {
    $("#stage").addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!e.target.closest(".folder-tile, .file-tile, .result-tile, .continue-card")) closeContextMenu();
    });
  }

  window.addEventListener("offline", () => {
    state.offline = true;
    updateOfflineNote();
    showToast("You’re offline — reconnect to home Wi-Fi.", true, 3600);
  });
  window.addEventListener("online", async () => {
    state.offline = false;
    updateOfflineNote();
    if (isLockMarked()) {
      // Finish any logout that failed while offline; stay on the PIN gate.
      try {
        await fetch("/api/logout", { method: "POST" });
      } catch {}
      if (!$("#gate").hidden) return;
    }
    if (!$("#gate").hidden) {
      const authed = await checkSession();
      if (authed && !isLockMarked()) await enterApp();
      else updateOfflineNote();
    } else if (!$("#app").hidden) {
      showToast("Back online");
      if (state.view === "smart" && state.smartView) void loadSmart(state.rootId, state.smartView, state.smartRel);
      else if (state.rootId) void loadBrowse(state.rootId, state.rel);
    }
  });
}

let rootsSyncedAt = 0;
async function refreshRoots({ force = false } = {}) {
  if (!force && Date.now() - rootsSyncedAt < 1500) return;
  rootsSyncedAt = Date.now();
  try {
    const res = await fetch("/api/roots", { cache: "no-store" });
    if (res.status === 401) {
      showGate();
      return;
    }
    if (!res.ok) return;
    const data = await res.json();
    const next = data.roots || [];
    const signature = (list) => list.map((r) => `${r.id}:${r.label}`).join("|");
    const changed = signature(next) !== signature(state.roots);
    state.roots = next;
    if (!changed) return;
    renderRoots();
    if (
      state.rootId &&
      !next.some((r) => r.id === state.rootId) &&
      $("#gate").hidden &&
      !player.isOpen()
    ) {
      goHomeFallback();
    }
  } catch {}
}

function goHomeFallback() {
  const last = readLastFolder();
  if (last && state.roots.some((r) => r.id === last.rootId)) {
    navigate(last.rootId, last.rel, { replace: true });
    return;
  }
  const lib = state.roots.find((r) => r.kind === "library") || state.roots[0];
  if (lib) {
    navigate(lib.id, "", { replace: true });
    return;
  }
  if (!$("#gate").hidden) return;
  state.data = null;
  renderCrumbs();
  renderEmpty("No folders shared yet", "On Episode Desk, open Settings → Wi-Fi theater and add a folder, or allow this PC.", false);
}

function onRoute() {
  if (!$("#gate").hidden) return;
  if (player.isOpen()) return;
  const route = parseHash();
  if (!route) {
    goHomeFallback();
    return;
  }
  if (!state.roots.some((r) => r.id === route.rootId)) {
    goHomeFallback();
    return;
  }
  if (route.view === "smart") {
    if (!["videos", "images", "audio", "recent"].includes(route.smart)) {
      goHomeFallback();
      return;
    }
    if (
      state.view !== "smart" ||
      state.smartView !== route.smart ||
      state.rootId !== route.rootId ||
      state.smartRel !== route.rel
    ) {
      void loadSmart(route.rootId, route.smart, route.rel);
    }
    return;
  }
  if (state.view !== "browse" || route.rootId !== state.rootId || route.rel !== state.rel || !state.data) {
    void loadBrowse(route.rootId, route.rel);
  }
}

async function enterApp() {
  pin.busy = false;
  pin.success = false;
  $("#gate").hidden = true;
  $("#player").hidden = true;
  $("#app").hidden = false;
  resumeThumbs();
  closeContextMenu();
  resetFilterChrome();
  applyLayout();
  syncFilterClear();
  state.lastActivityAt = Date.now();
  // Refresh session-scoped config only when checkSession() has not just done
  // it (avoids a duplicate /api/session round trip on every boot).
  void syncSessionConfig();
  const ok = await loadRoots();
  if (!ok) {
    if ($("#gate").hidden) {
      showGate(state.offline ? "Couldn’t reach Episode Desk. Reconnect to home Wi-Fi." : "Couldn’t open the theater. Try again.");
    }
    return;
  }
  const route = parseHash();
  if (route && state.roots.some((r) => r.id === route.rootId)) {
    if (route.view === "smart" && ["videos", "images", "audio", "recent"].includes(route.smart)) {
      await loadSmart(route.rootId, route.smart, route.rel);
    } else if (route.view === "browse") {
      await loadBrowse(route.rootId, route.rel);
    } else {
      goHomeFallback();
    }
    return;
  }
  const last = readLastFolder();
  if (last && state.roots.some((r) => r.id === last.rootId)) {
    navigate(last.rootId, last.rel, { replace: true });
    return;
  }
  const lib = state.roots.find((r) => r.kind === "library") || state.roots[0];
  if (lib) navigate(lib.id, "", { replace: true });
  else renderEmpty("No folders shared yet", "On Episode Desk, open Settings → Wi-Fi theater and add a folder, or allow this PC.", false);
}

/* ============================================================================
   BOOT
   ============================================================================ */
const player = createPlayer({
  showToast,
  onRequestClose: () => closePlayer(),
  onDownload: (entry) => downloadEntry(entry),
});

let bootHidden = false;
function hideBoot() {
  if (bootHidden) return;
  bootHidden = true;
  // Reveal the app as soon as the first view is ready; the splash still fades
  // out smoothly via its CSS transition.
  const reveal = () => {
    const b = $("#boot");
    if (!b) return;
    b.classList.add("is-done");
    setTimeout(() => b.remove(), 560);
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(reveal);
  else setTimeout(reveal, 0);
}

async function boot() {
  applyAppearance(state.appearance, { persist: false, silent: true });
  initGate();
  bindApp();
  setupAppearance();
  createOpticalEngine();
  createCracksManager();
  createElasticPhysics();
  applyLayout();
  syncFilterClear();
  bindIdle();
  let unlockedByLink = false;
  try {
    const params = new URLSearchParams(location.search);
    if (params.has("unlocked")) {
      unlockedByLink = true;
      setLockMarked(false);
      history.replaceState(null, "", location.pathname + (location.hash || ""));
    }
  } catch {}
  const lockedByUser = !unlockedByLink && isLockMarked();
  let authed = false;
  if (lockedByUser) {
    // A previous logout may have failed offline; clear the server session now.
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch {}
  } else {
    authed = await checkSession();
  }
  try {
    if (authed) await enterApp();
    else showGate(lockedByUser ? "Enter PIN to unlock." : "");
  } finally {
    hideBoot();
    // Register the service worker after the first view has rendered so its
    // precache does not compete with the session/roots/browse requests.
    setTimeout(() => registerServiceWorker(), 250);
  }
}

boot();


