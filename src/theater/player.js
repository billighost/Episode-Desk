// Firn Theater — custom TV-friendly player (video, audio/music, image, PDF).
// Created once by app.js; receives normalized entries (each carries `_root`).

import { $, el, apiUrl, fmtClock, fmtBytes, codecLabel, iconSvg } from "./ui.js";
import {
  entryRoot, getResume, saveResume, clearResume, resumeKey,
} from "./resume.js";

const CAPTION_KEY = "firn-theater-captions";
const QUALITY_KEY = "firn-theater-quality";
const VOLUME_KEY = "firn-theater-volume";
const SPEED_KEY = "firn-theater-speed";
const EXTRA_SUBS_KEY = "firn-theater-extra-subs";
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const REPEATS = ["off", "all", "one"];
const AUDIO_NATIVE_EXTS = new Set(["mp3", "m4a", "m4b", "aac", "flac", "wav", "ogg", "oga", "opus"]);
const IMAGE_ZOOM_MIN = 1;
const IMAGE_ZOOM_MAX = 8;
const IMAGE_ZOOM_STEP = 1.25;
const SLIDESHOW_MS = 4200;

function readCaptionPrefs() {
  const def = { mode: "auto", size: "m", bg: "dim", pos: "bottom" };
  try {
    const raw = JSON.parse(localStorage.getItem(CAPTION_KEY) || "{}");
    if (!raw || typeof raw !== "object") return def;
    return {
      mode: typeof raw.mode === "string" ? raw.mode : "auto",
      size: ["s", "m", "l"].includes(raw.size) ? raw.size : "m",
      bg: ["solid", "dim", "none", "light"].includes(raw.bg) ? raw.bg : "dim",
      pos: ["bottom", "top"].includes(raw.pos) ? raw.pos : "bottom",
    };
  } catch {
    return def;
  }
}

function extOfName(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
}

function wantsAudioConvert(entry) {
  if (!entry) return false;
  if (entry.native === false) return true;
  return !AUDIO_NATIVE_EXTS.has(extOfName(entry.name || entry.rel));
}

function baseNameOfRel(rel) {
  const s = String(rel || "");
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx >= 0 ? s.slice(idx + 1) : s;
}

function normalizeRel(rel) {
  return String(rel || "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function truncateLabel(text, max = 30) {
  const s = String(text || "").trim();
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** Convert SRT text to WebVTT; already-VTT input is kept (BOM/CRLF cleaned). */
function toWebVtt(text, isSrt) {
  let body = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/^\s*WEBVTT(\s|$)/.test(body)) return body;
  if (isSrt === false) return `WEBVTT\n\n${body}`;
  const normalizeTs = (value) => {
    const parts = value.split(":");
    if (parts.length === 2) return `00:${parts[0].padStart(2, "0")}:${parts[1]}`;
    return `${parts[0].padStart(2, "0")}:${parts[1]}:${parts[2]}`;
  };
  body = body.replace(
    /(^|\n)(\d{1,2}:\d{2}(?::\d{2})?)[,.](\d{3})(\s*-->\s*)(\d{1,2}:\d{2}(?::\d{2})?)[,.](\d{3})/g,
    (_, pre, a, ms1, arrow, b, ms2) =>
      `${pre}${normalizeTs(a)}.${ms1}${arrow}${normalizeTs(b)}.${ms2}`,
  );
  return `WEBVTT\n\n${body.replace(/^\n+/, "")}`;
}

function readStore(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStore(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function mediaType(entry) {
  if (!entry) return null;
  if (entry.kind === "video" || entry.kind === "audio") return entry.kind;
  if (entry.kind === "image") return "image";
  if (entry.kind === "pdf") return "pdf";
  return null;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function safeCancelBody(res) {
  try {
    const pending = res?.body?.cancel?.();
    if (pending && typeof pending.catch === "function") pending.catch(() => {});
  } catch {}
}

function decodeCueText(text) {
  return String(text || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

export function createPlayer(ctx) {
  const { showToast, onRequestClose, onDownload } = ctx;
  const playerEl = $("#player");
  const stage = $("#player-stage");
  const video = $("#player-video");
  const audio = $("#player-audio");
  const image = $("#player-image");
  const pdfBox = $("#player-pdf-viewer");
  const musicStage = $("#music-stage");
  const musicTitle = $("#music-title");
  const musicSub = $("#music-sub");
  const ui = $("#player-ui");
  const centerBtn = $("#ov-center");
  const seek = $("#ov-seek");
  const seekTrack = $("#ov-seek-track") || $(".ov-seek-track", seek);
  const bufferedEl = $("#ov-buffered");
  const progressEl = $("#ov-progress");
  const thumbEl = $("#ov-thumb");
  const tipEl = $("#ov-tip");
  const tipImg = $("#ov-tip-img");
  const tipTime = $("#ov-tip-time");
  const curEl = $("#ov-cur");
  const durEl = $("#ov-dur");
  const btnPrev = $("#ov-prev");
  const btnBack10 = $("#ov-back10");
  const btnPlay = $("#ov-play");
  const btnFwd10 = $("#ov-fwd10");
  const btnNext = $("#ov-next");
  const btnShuffle = $("#ov-shuffle");
  const btnRepeat = $("#ov-repeat");
  const btnMute = $("#ov-mute");
  const volumeEl = $("#ov-volume");
  const volFill = $("#ov-vol-fill");
  const volThumb = $("#ov-vol-thumb");
  const volPct = $("#ov-vol-pct");
  const btnSpeed = $("#ov-speed");
  const btnCc = $("#ov-cc");
  const btnAudio = $("#ov-audio");
  const btnQuality = $("#ov-quality");
  const btnPip = $("#ov-pip");
  const btnFullscreen = $("#ov-fullscreen");
  const lockBtn = $("#ov-lock");
  const lockIcoLocked = lockBtn ? $(".ov-lock-ico.is-locked", lockBtn) : null;
  const lockIcoUnlocked = lockBtn ? $(".ov-lock-ico.is-unlocked", lockBtn) : null;
  const playerBar = $("#player-bar");
  const menuEl = $("#ov-menu");
  const drawer = $("#player-drawer");
  const drawerTitle = $("#drawer-title");
  const drawerList = $("#drawer-list");
  const drawerClose = $("#drawer-close");
  const cueOverlay = $("#cue-overlay");
  const hintEl = $("#player-hint");
  const foot = $("#player-foot");
  const footPrev = $("#player-prev");
  const footNext = $("#player-next");
  const footHint = $("#player-foot-hint");
  const titleEl = $("#player-title");
  const subEl = $("#player-sub");
  const backBtn = $("#player-back");
  const downloadBtn = $("#player-download");
  const episodesBtn = $("#player-episodes");
  const icoPlay = $(".ov-ico-play", btnPlay);
  const icoPause = $(".ov-ico-pause", btnPlay);
  const icoVolMute = $(".ov-ico-mute", btnMute);
  const icoVolLow = $(".ov-ico-low", btnMute);
  const icoVolHigh = $(".ov-ico-high", btnMute);
  const centerPlayPath = centerBtn.querySelector("path");
  const imageUi = $("#image-ui");
  const imageErrorEl = $("#image-error");
  const imageErrorText = $("#image-error-text");
  const imgPrev = $("#img-prev");
  const imgNext = $("#img-next");
  const imgZoomOut = $("#img-zoom-out");
  const imgZoomIn = $("#img-zoom-in");
  const imgZoomLabel = $("#img-zoom-label");
  const imgRotate = $("#img-rotate");
  const imgSlideshow = $("#img-slideshow");
  const imgFullscreen = $("#img-fullscreen");
  const imgIcoPlay = $(".img-ico-play", imgSlideshow);
  const imgIcoPause = $(".img-ico-pause", imgSlideshow);
  const subPicker = $("#sub-picker");
  const subPickerPanel = $("#sub-picker-panel");
  const subPickerClose = $("#sub-picker-close");
  const subFileInput = $("#sub-file-input");
  const subDrop = $("#sub-drop");
  const subFilter = $("#sub-filter");
  const subFoldersEl = $("#sub-folders");
  const subFilesEl = $("#sub-files");
  const subExplorerEl = $("#sub-explorer");
  const subCountEl = $("#sub-count");
  const subStatusEl = $("#sub-status");

  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const P = {
    kind: null,
    list: [],
    index: -1,
    info: null,
    infoSeq: 0,
    infoCache: new Map(),
    converted: false,
    forceConvert: false,
    audioConverted: false,
    audioForceConvert: false,
    audioErrorUrl: "",
    streamStart: 0,
    audioIndex: 0,
    quality: readStore(QUALITY_KEY, "normal") === "low" ? "low" : "normal",
    speed: SPEEDS.includes(Number(readStore(SPEED_KEY, 1))) ? Number(readStore(SPEED_KEY, 1)) : 1,
    tracks: [],
    caption: readCaptionPrefs(),
    shuffle: false,
    repeat: "off",
    playOrder: [],
    metaHandler: null,
    seekTimer: 0,
    overlayTimer: 0,
    locked: false,
    stageWasVisible: false,
    hintTimer: 0,
    resumeSavedAt: 0,
    menuOpen: null,
    drawerOpen: false,
    scrubbing: false,
    scrubTime: 0,
    scrubSeq: 0,
    scrubTimer: 0,
    scrubTimerUrl: "",
    scrubPendingUrl: "",
    scrubLoader: null,
    scrubShown: null,
    cueKey: "",
    overlayWakeAt: 0,
    uiPausedSig: null,
    uiMuteSig: null,
    uiTransportSig: null,
    uiProgressSig: null,
    uiBufferedSig: null,
    infoAbort: null,
    pdfViewer: null,
    cleaning: false,
    volume: clamp(Number(readStore(VOLUME_KEY, 1)), 0, 1),
    pendingResume: 0,
    volDragging: false,
    // Image viewer
    imageView: { scale: 1, rotation: 0, tx: 0, ty: 0 },
    imageNatural: { w: 0, h: 0 },
    imageError: false,
    imageSeq: 0,
    imageDragging: false,
    imageDrag: null,
    imageZoomTimer: 0,
    slideshow: false,
    slideshowStep: false,
    slideshowTimer: 0,
    // Subtitle picker
    subPickerOpen: false,
    subCatalog: null,
    subCatalogSeq: 0,
    subFolder: "",
    subFilter: "",
    subLoading: false,
    subError: "",
    subReturnFocus: null,
    deviceSubSeq: 0,
    deviceBlobUrls: [],
  };
  const boundTextTracks = new WeakSet();

  function currentEntry() {
    return P.list[P.index] || null;
  }

  function currentMedia() {
    if (P.kind === "video") return video;
    if (P.kind === "audio") return audio;
    return null;
  }

  function canSeek() {
    return P.kind === "video" || P.kind === "audio";
  }

  function rootOf(entry) {
    return entryRoot(entry);
  }

  function wantsConvert(entry) {
    return P.forceConvert || !entry.native || P.audioIndex > 0 || P.quality === "low";
  }

  function absTime() {
    if (P.kind === "video") {
      const t = video.currentTime || 0;
      return P.converted ? Math.max(0, P.streamStart + t) : t;
    }
    if (P.kind === "audio") {
      const t = audio.currentTime || 0;
      return P.audioConverted ? Math.max(0, P.streamStart + t) : t;
    }
    return 0;
  }

  function totalDuration() {
    if (P.kind === "video") {
      if (P.info?.duration && P.info.duration > 0) return P.info.duration;
      if (P.converted) return Math.max(0, P.streamStart + (Number.isFinite(video.duration) ? video.duration : 0));
      return Number.isFinite(video.duration) ? video.duration : 0;
    }
    if (P.kind === "audio") {
      if (P.info?.duration && P.info.duration > 0) return P.info.duration;
      if (P.audioConverted) return Math.max(0, P.streamStart + (Number.isFinite(audio.duration) ? audio.duration : 0));
      return Number.isFinite(audio.duration) ? audio.duration : 0;
    }
    return 0;
  }

  function showHint(text, ms = 2400) {
    if (!hintEl) return;
    clearTimeout(P.hintTimer);
    hintEl.textContent = text || "";
    hintEl.hidden = !text;
    if (text && ms > 0) {
      P.hintTimer = setTimeout(() => {
        hintEl.hidden = true;
      }, ms);
    }
  }

  function streamUrl(entry, { convert, start, audioIndex, quality }) {
    const params = { root: rootOf(entry), rel: entry.rel };
    if (convert) params.convert = 1;
    if (convert && start > 0) params.t = Math.floor(start);
    if (convert && audioIndex > 0) params.a = audioIndex;
    if (quality === "low") params.q = "low";
    return apiUrl("stream", params);
  }

  /* ---------------- metadata line & titles ---------------- */
  function updateSub() {
    const entry = currentEntry();
    if (!entry) return;
    // Videos keep a clean title bar: no codec/resolution/position line.
    if (P.kind === "video") {
      subEl.textContent = "";
      subEl.hidden = true;
      return;
    }
    subEl.hidden = false;
    const parts = [];
    if (P.kind === "image") {
      if (P.imageNatural.w && P.imageNatural.h) parts.push(`${P.imageNatural.w}×${P.imageNatural.h}`);
      parts.push(fmtBytes(entry.size));
      parts.push(`${P.index + 1} of ${P.list.length}`);
      subEl.textContent = parts.join(" · ");
      return;
    }
    if (P.kind === "audio") {
      if (P.info?.audioCodec) parts.push(codecLabel(P.info.audioCodec));
      const total = totalDuration();
      if (total > 0) parts.push(fmtClock(total));
      if (!parts.length) parts.push(fmtBytes(entry.size));
      parts.push(`${P.index + 1} of ${P.list.length}`);
      subEl.textContent = parts.join(" · ");
      return;
    }
    if ((P.kind === "video" || P.kind === "audio") && P.info) {
      if (P.kind === "video" && P.info.width && P.info.height) parts.push(`${P.info.width}×${P.info.height}`);
      const total = totalDuration();
      if (total > 0) parts.push(fmtClock(total));
      if (P.kind === "video" && P.info.videoCodec) parts.push(codecLabel(P.info.videoCodec));
      if (P.info.audioCodec) parts.push(codecLabel(P.info.audioCodec));
      if (P.kind === "video") {
        const audioTrack = (P.info.audioStreams || []).find((t) => t.index === P.audioIndex);
        const audioCopyable =
          !audioTrack || ["aac", "mp3"].includes(String(audioTrack.codec || "").toLowerCase());
        const canRemux =
          P.info.videoCopy &&
          P.quality !== "low" &&
          P.streamStart <= 0 &&
          audioCopyable;
        parts.push(P.converted ? (canRemux ? "Remux" : "Converting") : "Direct play");
      }
    }
    if (!parts.length) {
      parts.push(fmtBytes(entry.size));
      if (P.kind === "video") parts.push(entry.native ? "Direct play" : "Converting for browser");
    }
    parts.push(`${P.index + 1} of ${P.list.length}`);
    subEl.textContent = parts.join(" · ");
  }

  function updateHead(entry) {
    titleEl.textContent = entry.name;
    document.title = `${entry.name} — Firn Theater`;
    updateSub();
  }

  /* ---------------- cleanup ---------------- */
  function cleanup() {
    P.cleaning = true;
    P.infoSeq += 1;
    P.infoAbort?.abort();
    P.infoAbort = null;
    P.subCatalogSeq += 1;
    clearTimeout(P.seekTimer);
    clearTimeout(P.overlayTimer);
    clearTimeout(P.scrubTimer);
    clearTimeout(P.hintTimer);
    clearTimeout(P.imageZoomTimer);
    P.scrubTimerUrl = "";
    P.scrubPendingUrl = "";
    if (P.scrubLoader) {
      P.scrubLoader.onload = null;
      P.scrubLoader.onerror = null;
    }
    resetScrubNative();
    P.cueKey = "";
    P.overlayWakeAt = 0;
    P.uiPausedSig = null;
    P.uiMuteSig = null;
    P.uiTransportSig = null;
    P.uiProgressSig = null;
    P.uiBufferedSig = null;
    stopSlideshow();
    P.slideshow = false;
    P.slideshowStep = false;
    closeMenu();
    closeDrawer();
    closeSubPicker({ silent: true });
    P.overlayTimer = 0;
    if (P.pdfViewer) {
      try {
        P.pdfViewer.destroy();
      } catch {}
      P.pdfViewer = null;
    }
    if (P.metaHandler) {
      video.removeEventListener("loadedmetadata", P.metaHandler);
      P.metaHandler = null;
    }
    if (document.pictureInPictureElement === video) document.exitPictureInPicture().catch(() => {});
    for (const t of video.querySelectorAll("track")) t.remove();
    P.tracks = [];
    revokeDeviceBlobs();
    P.metaHandler = null;
    video._suppressSeek = false;
    try {
      video.removeAttribute("src");
      audio.removeAttribute("src");
      video.load();
      audio.load();
    } catch {}
    video.hidden = true;
    audio.hidden = true;
    image.hidden = true;
    image.removeAttribute("src");
    image.style.transform = "";
    image.classList.remove("is-zoomed", "is-panning");
    stage.classList.remove("is-panning");
    P.imageDragging = false;
    P.imageView = { scale: 1, rotation: 0, tx: 0, ty: 0 };
    P.imageNatural = { w: 0, h: 0 };
    P.imageError = false;
    P.imageSeq += 1;
    if (imageErrorEl) imageErrorEl.hidden = true;
    if (imageUi) imageUi.hidden = true;
    pdfBox.hidden = true;
    pdfBox.replaceChildren();
    musicStage.hidden = true;
    ui.hidden = true;
    ui.classList.remove("is-visible");
    playerEl.classList.remove("ui-visible");
    P.locked = false;
    updateLockUi();
    cueOverlay.hidden = true;
    cueOverlay.replaceChildren();
    showHint("", 0);
    hideTip();
    P.playOrder = [];
    P.drawerOpen = false;
    P.scrubbing = false;
    seek.classList.remove("is-scrubbing");
    P.volDragging = false;
    volumeEl?.classList.remove("is-dragging", "is-adjusting");
    image.classList.remove("is-zooming");
    P.audioConverted = false;
    P.audioForceConvert = false;
    P.audioErrorUrl = "";
    P.streamStart = 0;
    P.subCatalog = null;
    P.subFolder = "";
    P.subFilter = "";
    P.subLoading = false;
    P.subError = "";
  }

  /* ---------------- tracks & captions ---------------- */
  function bindTextTrackAt(index) {
    const tt = video.textTracks[index];
    if (!tt || boundTextTracks.has(tt)) return;
    boundTextTracks.add(tt);
    tt.addEventListener("cuechange", () => {
      if (P.kind === "video" && !P.cleaning) {
        if (P.tracks[index]?.id === selectedTrackId()) renderCues();
      }
    });
  }

  function addTrackEl(entry, { id, kind, label, lang, src }) {
    if (P.tracks.some((t) => t.id === id)) return;
    const trackEl = el("track", {
      kind: "subtitles",
      label,
      srclang: lang || "und",
      src,
      "data-sub-id": id,
    });
    video.append(trackEl);
    P.tracks.push({ id, kind, label, lang: lang || "", el: trackEl });
    const idx = P.tracks.length - 1;
    bindTextTrackAt(idx);
    trackEl.addEventListener("load", () => {
      bindTextTrackAt(idx);
      if (P.tracks[idx]?.id === selectedTrackId()) renderCues();
    });
  }

  function addSidecarTracks(entry) {
    for (const sub of entry.subtitles || []) {
      addTrackEl(entry, {
        id: `side:${sub.lang}:${sub.rel}`,
        kind: "side",
        label: sub.label || sub.lang,
        lang: sub.lang,
        src: apiUrl("sub", { root: rootOf(entry), rel: sub.rel, lang: sub.lang }),
      });
    }
  }

  function readExtraSubsMap() {
    const raw = readStore(EXTRA_SUBS_KEY, {});
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  }

  function extraSubsKey(entry) {
    return `${rootOf(entry)}|${entry.rel}`;
  }

  function readExtraSubs(entry) {
    const list = readExtraSubsMap()[extraSubsKey(entry)];
    return Array.isArray(list) ? list.filter((s) => s && typeof s.rel === "string") : [];
  }

  function saveExtraSub(entry, sub) {
    const map = readExtraSubsMap();
    const key = extraSubsKey(entry);
    const list = Array.isArray(map[key]) ? map[key].filter((s) => s && s.rel !== sub.rel) : [];
    list.push({ rel: sub.rel, label: sub.label || "", lang: sub.lang || "" });
    // Keep the map bounded like the other theater stores.
    map[key] = list;
    const allKeys = Object.keys(map);
    if (allKeys.length > 160) {
      for (const k of allKeys.slice(0, allKeys.length - 160)) {
        if (k !== key) delete map[k];
      }
    }
    writeStore(EXTRA_SUBS_KEY, map);
  }

  function addDeskSubTrack(entry, sub) {
    const name = sub.name || baseNameOfRel(sub.rel);
    const lbl = String(sub.label || "").trim();
    const lang = String(sub.lang || "").trim();
    const useLabel = lbl && !/^und$/i.test(lbl) && (!lang || !/^und$/i.test(lang));
    const label = useLabel ? `${lbl} · ${name}` : name;
    addTrackEl(entry, {
      id: `desk:${sub.rel}`,
      kind: "desk",
      label,
      lang: sub.lang,
      src: apiUrl("sub", { root: rootOf(entry), rel: sub.rel, lang: sub.lang }),
    });
    return `desk:${sub.rel}`;
  }

  function addExtraDeskTracks(entry) {
    for (const sub of readExtraSubs(entry)) {
      addDeskSubTrack(entry, {
        rel: sub.rel,
        name: baseNameOfRel(sub.rel),
        label: sub.label,
        lang: sub.lang,
      });
    }
  }

  function addEmbeddedTracks(entry, info) {
    for (const sub of info?.subtitleStreams || []) {
      if (!sub.text) continue;
      addTrackEl(entry, {
        id: `emb:${sub.index}`,
        kind: "emb",
        label: `${sub.label || `Track ${sub.index + 1}`} (embedded)`,
        lang: sub.lang,
        src: apiUrl("embedded-sub", { root: rootOf(entry), rel: entry.rel, index: sub.index }),
      });
    }
  }

  function selectedTrackId() {
    if (!P.tracks.length) return null;
    if (P.caption.mode === "off") return null;
    if (P.caption.mode && P.caption.mode !== "auto" && P.tracks.some((t) => t.id === P.caption.mode)) {
      return P.caption.mode;
    }
    return P.tracks[0].id;
  }

  function updateCaptionModes() {
    const selected = selectedTrackId();
    const tts = video.textTracks;
    for (let i = 0; i < tts.length; i += 1) {
      const id = P.tracks[i]?.id;
      const want = id && id === selected ? "hidden" : "disabled";
      try {
        if (tts[i].mode !== want) tts[i].mode = want;
      } catch {}
    }
    btnCc.classList.toggle("is-active", Boolean(selected));
    renderCues();
  }

  function applyCaptionPrefsToDom() {
    playerEl.dataset.cueSize = P.caption.size;
    playerEl.dataset.cueBg = P.caption.bg;
    playerEl.dataset.cuePos = P.caption.pos;
  }

  function saveCaptionPrefs() {
    writeStore(CAPTION_KEY, P.caption);
    applyCaptionPrefsToDom();
  }

  function renderCues() {
    if (P.kind !== "video" || video.hidden || P.cleaning) {
      cueOverlay.hidden = true;
      return;
    }
    const selected = selectedTrackId();
    if (!selected) {
      cueOverlay.hidden = true;
      if (cueOverlay.childElementCount) cueOverlay.replaceChildren();
      P.cueKey = "";
      return;
    }
    const idx = P.tracks.findIndex((t) => t.id === selected);
    const tt = video.textTracks[idx];
    const cues = tt?.cues;
    if (!cues || !cues.length) {
      cueOverlay.hidden = true;
      if (cueOverlay.childElementCount) cueOverlay.replaceChildren();
      P.cueKey = "";
      return;
    }
    const now = absTime();
    // Cues are in the source timeline; converted streams are shifted by
    // streamStart, so absTime() (not video.currentTime) is the right clock.
    let lo = 0;
    let hi = cues.length - 1;
    let first = cues.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].endTime > now) {
        first = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    const lines = [];
    for (let i = first; i < cues.length; i += 1) {
      const c = cues[i];
      if (c.startTime > now + 0.08) break;
      if (c.endTime <= now) continue;
      const text = decodeCueText(c.text);
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) lines.push(trimmed);
      }
    }
    if (!lines.length) {
      cueOverlay.hidden = true;
      if (cueOverlay.childElementCount) cueOverlay.replaceChildren();
      P.cueKey = "";
      return;
    }
    const key = lines.join("\n");
    if (key !== P.cueKey) {
      P.cueKey = key;
      cueOverlay.replaceChildren(...lines.map((line) => el("span", { class: "cue-line", text: line })));
    }
    cueOverlay.hidden = false;
  }

  /* ---------------- overlay visibility ---------------- */
  const OVERLAY_HIDE_MS = 3000;

  function overlayVisible() {
    return ui.classList.contains("is-visible");
  }

  function pointerOverControls() {
    // While the pointer rests on any overlay control (top bar, lock, center
    // button, seek bar, transport row, menus, drawer) the overlay stays up.
    if (P.menuOpen !== null || P.drawerOpen) return true;
    if (P.volDragging || P.scrubbing) return true;
    const hovered = playerEl.querySelectorAll(":hover");
    for (const node of hovered) {
      if (
        node.matches?.(
          "#player-bar, #ov-lock, #ov-seek, .ov-row, .ov-bottom, .ov-center, #ov-menu, #player-drawer",
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function focusInControls() {
    const active = document.activeElement;
    if (!active || active === document.body || active === stage || active === video) return false;
    // Only keyboard focus (:focus-visible) holds the overlay open; a mouse
    // click leaves focus on the clicked button, which must not pin the overlay.
    try {
      if (!active.matches(":focus-visible")) return false;
    } catch {
      return false;
    }
    return Boolean(active.closest?.("#player-ui, #ov-menu, #player-drawer, #player-bar, #ov-lock"));
  }

  function hideOverlayNow() {
    if (!canSeek()) return;
    clearTimeout(P.overlayTimer);
    P.overlayTimer = 0;
    if (P.locked) return;
    if (P.menuOpen !== null) closeMenu();
    clearTimeout(P.overlayTimer);
    P.overlayTimer = 0;
    ui.classList.remove("is-visible");
    playerEl.classList.remove("ui-visible");
    hideTip();
  }

  function scheduleOverlayHide(delay = OVERLAY_HIDE_MS) {
    clearTimeout(P.overlayTimer);
    if (P.cleaning || !canSeek() || P.locked || P.menuOpen || P.drawerOpen || P.scrubbing || P.volDragging) return;
    P.overlayTimer = setTimeout(() => {
      P.overlayTimer = 0;
      if (P.cleaning || !canSeek() || P.locked || P.menuOpen || P.drawerOpen || P.scrubbing || P.volDragging) return;
      if (P.subPickerOpen) return;
      if (pointerOverControls() || focusInControls()) {
        scheduleOverlayHide(OVERLAY_HIDE_MS);
        return;
      }
      ui.classList.remove("is-visible");
      playerEl.classList.remove("ui-visible");
      hideTip();
    }, delay);
  }

  function wakeOverlay({ force = false } = {}) {
    if (!canSeek() || P.cleaning) return;
    if (P.locked && !force) return;
    if (P.subPickerOpen) return;
    const now = Date.now();
    const visible = overlayVisible();
    if (!visible) {
      ui.classList.add("is-visible");
      playerEl.classList.add("ui-visible");
      P.overlayWakeAt = now;
      scheduleOverlayHide();
      return;
    }
    // Pointer moves fire at 60-120 Hz; only reset the auto-hide timer a few
    // times per second instead of on every move.
    if (now - P.overlayWakeAt > 500) {
      P.overlayWakeAt = now;
      scheduleOverlayHide();
    }
  }

  function updateLockUi() {
    if (!lockBtn) return;
    lockBtn.classList.toggle("is-locked", P.locked);
    lockBtn.setAttribute("aria-pressed", String(P.locked));
    lockBtn.setAttribute("aria-label", P.locked ? "Unlock controls" : "Lock controls");
    lockBtn.title = P.locked ? "Unlock controls" : "Lock controls";
    if (lockIcoLocked) lockIcoLocked.hidden = !P.locked;
    if (lockIcoUnlocked) lockIcoUnlocked.hidden = P.locked;
  }

  function setLocked(locked) {
    P.locked = Boolean(locked);
    updateLockUi();
    if (P.locked) {
      hideTip();
      closeMenu();
      if (P.drawerOpen) closeDrawer();
      clearTimeout(P.overlayTimer);
      P.overlayTimer = 0;
      ui.classList.remove("is-visible");
      playerEl.classList.remove("ui-visible");
      // If focus sits on a now-hidden control, move it out so keyboard focus
      // doesn't keep the overlay reachable.
      const active = document.activeElement;
      if (active && active !== lockBtn && active.closest?.("#player-ui, #player-bar")) active.blur();
      showHint("Controls locked", 1400);
    } else {
      wakeOverlay({ force: true });
      showHint("Controls unlocked", 1400);
    }
  }

  function toggleLock() {
    setLocked(!P.locked);
  }

  /* ---------------- seek bar ---------------- */
  function updateProgressVisual(cur, total) {
    const pct = total > 0 ? clamp((cur / total) * 100, 0, 100) : 0;
    const pctKey = pct.toFixed(2);
    const curText = fmtClock(cur);
    const durText = fmtClock(total);
    const sig = `${pctKey}|${curText}|${durText}`;
    if (sig === P.uiProgressSig) return;
    P.uiProgressSig = sig;
    progressEl.style.width = `${pct}%`;
    thumbEl.style.left = `${pct}%`;
    seek.setAttribute("aria-valuenow", String(Math.round(pct)));
    curEl.textContent = curText;
    durEl.textContent = durText;
  }

  function updateBuffered() {
    const media = currentMedia();
    let end = 0;
    try {
      const b = media?.buffered;
      for (let i = 0; i < (b?.length || 0); i += 1) end = Math.max(end, b.end(i));
    } catch {}
    let pct = 0;
    const total = totalDuration();
    if (total > 0) {
      const shifted = (P.kind === "video" && P.converted) || (P.kind === "audio" && P.audioConverted);
      const absEnd = shifted ? P.streamStart + end : end;
      pct = clamp((absEnd / total) * 100, 0, 100);
    }
    const key = pct.toFixed(1);
    if (key === P.uiBufferedSig) return;
    P.uiBufferedSig = key;
    bufferedEl.style.width = `${pct}%`;
  }

  function setHidden(node, hidden) {
    if (node) node.toggleAttribute("hidden", Boolean(hidden));
  }

  function updatePlayIcons() {
    if (!canSeek()) return;
    const media = currentMedia();
    const paused = media ? media.paused : true;
    if (P.uiPausedSig === paused) return;
    P.uiPausedSig = paused;
    setHidden(icoPlay, !paused);
    setHidden(icoPause, paused);
    if (centerPlayPath) centerPlayPath.setAttribute("d", paused ? "M7 4.5v15l12-7.5Z" : "M6 4.5h4.2v15H6zM13.8 4.5h4.2v15h-4.2z");
    centerBtn.setAttribute("aria-label", paused ? "Play" : "Pause");
    btnPlay.setAttribute("aria-label", paused ? "Play" : "Pause");
    btnPlay.title = paused ? "Play (Space)" : "Pause (Space)";
    btnPlay.classList.toggle("is-playing", !paused);
  }

  function updateMuteIcons() {
    const media = currentMedia();
    const vol = media ? (media.muted ? 0 : clamp(Number(media.volume) || 0, 0, 1)) : clamp(P.volume, 0, 1);
    const muted = vol <= 0;
    const low = !muted && vol < 0.5;
    const high = !muted && vol >= 0.5;
    const pct = Math.round(vol * 100);
    const sig = `${muted}|${low}|${high}|${pct}`;
    if (sig === P.uiMuteSig) return;
    P.uiMuteSig = sig;
    if (icoVolMute) setHidden(icoVolMute, !muted);
    if (icoVolLow) setHidden(icoVolLow, !low);
    if (icoVolHigh) setHidden(icoVolHigh, !high);
    btnMute.setAttribute("aria-label", muted ? "Unmute" : "Mute");
    btnMute.title = muted ? "Unmute (M)" : "Mute (M)";
    btnMute.classList.toggle("is-active", muted);
    if (volFill) volFill.style.width = `${pct}%`;
    if (volThumb) volThumb.style.left = `${pct}%`;
    if (volPct) volPct.textContent = String(pct);
    volumeEl.setAttribute("aria-valuenow", String(pct));
    volumeEl.setAttribute("aria-valuetext", `${pct}%`);
    volumeEl.classList.toggle("is-at-zero", pct === 0);
  }

  function updateTransportButtons() {
    const audioPos = P.kind === "audio" ? P.playOrder.indexOf(P.index) : 0;
    const sig = [
      P.kind,
      P.index,
      P.list.length,
      P.playOrder.length,
      audioPos,
      P.repeat,
      P.shuffle,
      P.speed,
      P.audioIndex,
      P.quality,
      P.info?.audioStreams?.length || 0,
      Boolean(P.info?.hasFfmpeg),
      Boolean(currentEntry()?.native),
      document.pictureInPictureEnabled,
    ].join("|");
    if (sig === P.uiTransportSig) return;
    P.uiTransportSig = sig;
    if (P.kind === "audio") {
      const pos = audioPos;
      const last = P.playOrder.length - 1;
      btnPrev.disabled = P.playOrder.length < 2 ? true : P.repeat !== "all" && pos <= 0;
      btnNext.disabled = P.playOrder.length < 2 ? true : P.repeat !== "all" && pos >= last;
    } else {
      btnPrev.disabled = P.index <= 0;
      btnNext.disabled = P.index >= P.list.length - 1;
    }
    btnShuffle.hidden = P.kind !== "audio";
    btnRepeat.hidden = P.kind !== "audio";
    btnCc.hidden = P.kind !== "video";
    btnAudio.hidden = P.kind !== "video" || !(P.info?.audioStreams?.length > 1);
    btnQuality.hidden = P.kind !== "video" || !P.info?.hasFfmpeg && Boolean(currentEntry()?.native);
    btnSpeed.hidden = false;
    btnPip.hidden = P.kind !== "video" || !document.pictureInPictureEnabled;
    btnFullscreen.hidden = false;
    btnShuffle.classList.toggle("is-active", P.shuffle);
    btnShuffle.setAttribute("aria-pressed", String(P.shuffle));
    btnRepeat.classList.toggle("is-active", P.repeat !== "off");
    btnRepeat.dataset.repeat = P.repeat;
    btnRepeat.setAttribute("aria-label", `Repeat: ${P.repeat}`);
    btnRepeat.title = `Repeat: ${P.repeat}`;
    btnSpeed.textContent = `${P.speed}×`;
    btnAudio.classList.toggle("is-active", P.audioIndex > 0);
    btnQuality.textContent = P.quality === "low" ? "480p" : "Auto";
    btnQuality.classList.toggle("is-active", P.quality === "low");
  }

  function updateControls() {
    if (!canSeek()) return;
    const cur = absTime();
    const total = totalDuration();
    if (!P.scrubbing) {
      updateProgressVisual(cur, total);
      if (curEl.dataset.total !== String(Math.round(total))) {
        curEl.dataset.total = String(Math.round(total));
        updateSub();
      }
    }
    updateBuffered();
    updatePlayIcons();
    updateMuteIcons();
    updateTransportButtons();
  }

  /* ---------------- seeking ---------------- */
  function commitSeek(t) {
    if (P.kind === "audio") {
      if (P.audioConverted) {
        const entry = currentEntry();
        if (!entry) return;
        const total = totalDuration();
        const target = Math.max(0, Math.min(total > 0 ? total - 0.15 : t, t));
        if (Math.abs(target - absTime()) < 0.4) {
          updateControls();
          return;
        }
        const wasPlaying = !audio.paused;
        setAudioSource(entry, target, { autoplay: wasPlaying });
        showHint(`Seeking to ${fmtClock(target)}`, 1800);
        updateControls();
        return;
      }
      const max = Number.isFinite(audio.duration) ? audio.duration : t;
      try {
        audio.currentTime = clamp(t, 0, Math.max(0, max - 0.1));
      } catch {}
      updateControls();
      return;
    }
    if (P.kind !== "video") return;
    const entry = currentEntry();
    if (!entry) return;
    const total = totalDuration();
    const target = Math.max(0, Math.min(total > 0 ? total - 0.15 : t, t));
    if (P.converted) {
      if (Math.abs(target - absTime()) < 0.4) {
        updateControls();
        return;
      }
      const wasPlaying = !video.paused;
      setVideoSource(entry, target, { autoplay: wasPlaying, resumeAt: target, silent: true });
      showHint(`Seeking to ${fmtClock(target)} · re-encoding…`, 2200);
      updateControls();
      return;
    }
    try {
      video.currentTime = target;
    } catch {}
    updateControls();
    renderCues();
  }

  function seekRelative(delta) {
    if (!canSeek()) return;
    commitSeek(absTime() + delta);
    wakeOverlay();
  }

  function timeFromPointer(e) {
    const rect = seekTrack.getBoundingClientRect();
    const pct = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return { pct, time: pct * totalDuration() };
  }

  function updateScrubVisual(time) {
    const total = totalDuration();
    const pct = total > 0 ? clamp((time / total) * 100, 0, 100) : 0;
    progressEl.style.width = `${pct}%`;
    thumbEl.style.left = `${pct}%`;
    curEl.textContent = fmtClock(time);
  }

  /* ---------------- scrub frame preview ----------------
     Native direct-play videos get an instant preview from a hidden secondary
     <video> that seeks the same byte-range stream and paints the frame to a
     tiny canvas (no ffmpeg round-trip, ~100-250 ms). Converted/remuxed
     streams fall back to the server-generated /api/thumb frame. */
  const scrubNative = {
    video: null,
    url: "",
    canvas: null,
    ctx: null,
    ready: false,
    seeking: false,
    want: null,
    applied: -1,
    failed: false,
    idleTimer: 0,
    cache: new Map(),
  };
  const SCRUB_CACHE_MAX = 48;
  const SCRUB_IDLE_UNLOAD_MS = 30000;

  function scrubNativeAllowed(entry = currentEntry()) {
    if (!entry || P.kind !== "video" || P.converted || wantsConvert(entry)) return false;
    return !scrubNative.failed;
  }

  function teardownScrubVideo() {
    const s = scrubNative;
    clearTimeout(s.idleTimer);
    s.idleTimer = 0;
    const v = s.video;
    if (v) {
      v.removeEventListener("loadedmetadata", onScrubMeta);
      v.removeEventListener("seeked", onScrubSeeked);
      v.removeEventListener("error", onScrubError);
      try {
        v.pause();
        v.removeAttribute("src");
        v.load();
      } catch {}
      v.remove();
    }
    s.video = null;
    s.url = "";
    s.ready = false;
    s.seeking = false;
    s.want = null;
    s.applied = -1;
  }

  function resetScrubNative() {
    teardownScrubVideo();
    scrubNative.failed = false;
    scrubNative.cache.clear();
  }

  function ensureScrubVideo(entry) {
    const s = scrubNative;
    const url = streamUrl(entry, { convert: false, start: 0, audioIndex: 0, quality: "normal" });
    if (s.video && s.url === url) return s.video;
    teardownScrubVideo();
    const v = document.createElement("video");
    v.className = "scrub-video";
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.setAttribute("aria-hidden", "true");
    v.tabIndex = -1;
    v.disablePictureInPicture = true;
    // Kept in the DOM (offscreen) so the browser decodes frames on seek.
    v.style.cssText =
      "position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0;pointer-events:none;z-index:-1;";
    v.addEventListener("loadedmetadata", onScrubMeta);
    v.addEventListener("seeked", onScrubSeeked);
    v.addEventListener("error", onScrubError);
    s.video = v;
    s.url = url;
    s.ready = false;
    s.seeking = false;
    s.want = null;
    s.applied = -1;
    playerEl.appendChild(v);
    v.src = url;
    v.load();
    return v;
  }

  function onScrubMeta() {
    const s = scrubNative;
    s.ready = true;
    if (s.want != null) {
      const t = s.want;
      s.want = null;
      startScrubSeek(t);
    }
  }

  function onScrubError() {
    const s = scrubNative;
    s.failed = true;
    const t = s.want != null ? s.want : s.applied;
    teardownScrubVideo();
    // Fall back to the server-generated frame for the current pointer time.
    if (t != null && t >= 0 && P.kind === "video" && !P.cleaning && tipEl && !tipEl.hidden) {
      P.scrubSeq += 1;
      requestServerScrubFrame(currentEntry(), t, P.scrubSeq);
    }
  }

  function onScrubSeeked() {
    const s = scrubNative;
    s.seeking = false;
    // A newer time arrived while this seek was in flight: paint the frame we
    // just reached (it's at most one seek behind, so the tip never blanks),
    // then immediately chase the latest pointer position.
    if (s.applied >= 0) captureScrubFrame(s.applied);
    if (s.want != null) {
      const t = s.want;
      s.want = null;
      startScrubSeek(t);
    }
  }

  function startScrubSeek(time) {
    const s = scrubNative;
    const v = s.video;
    if (!v || s.failed) return;
    const max = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.05 : time;
    const target = clamp(time, 0, Math.max(0, max));
    if (!s.ready || s.seeking) {
      s.want = target;
      return;
    }
    if (Math.abs(s.applied - target) < 0.2) return;
    s.applied = target;
    s.seeking = true;
    try {
      v.currentTime = target;
    } catch {
      s.seeking = false;
    }
  }

  function captureScrubFrame(time) {
    const s = scrubNative;
    const v = s.video;
    if (!v || v.readyState < 2 || !v.videoWidth || !v.videoHeight) return;
    const key = Math.round(time * 2) / 2;
    let url = s.cache.get(key);
    if (url) {
      s.cache.delete(key);
      s.cache.set(key, url);
    } else {
      if (!s.canvas) {
        s.canvas = document.createElement("canvas");
        s.ctx = s.canvas.getContext("2d", { alpha: false });
      }
      const w = 320;
      const h = Math.max(2, Math.round((w * v.videoHeight) / v.videoWidth / 2) * 2);
      if (s.canvas.width !== w || s.canvas.height !== h) {
        s.canvas.width = w;
        s.canvas.height = h;
      }
      try {
        s.ctx.drawImage(v, 0, 0, w, h);
        url = s.canvas.toDataURL("image/jpeg", 0.8);
      } catch {
        s.failed = true;
        teardownScrubVideo();
        return;
      }
      s.cache.set(key, url);
      if (s.cache.size > SCRUB_CACHE_MAX) {
        const oldest = s.cache.keys().next().value;
        if (oldest !== undefined) s.cache.delete(oldest);
      }
    }
    showTipFrame(url, `native:${key}`);
  }

  function showTipFrame(url, token) {
    if (P.cleaning || P.kind !== "video" || tipEl.hidden) return;
    P.scrubShown = token;
    if (tipImg.getAttribute("src") !== url) tipImg.src = url;
    tipImg.hidden = false;
  }

  function requestNativeScrubFrame(entry, t, seq) {
    const s = scrubNative;
    const key = Math.round(t * 2) / 2;
    const cached = s.cache.get(key);
    if (cached) {
      s.cache.delete(key);
      s.cache.set(key, cached);
      if (seq === P.scrubSeq) showTipFrame(cached, `native:${key}`);
      return;
    }
    if (s.failed) {
      requestServerScrubFrame(entry, t, seq);
      return;
    }
    ensureScrubVideo(entry);
    if (s.failed) {
      requestServerScrubFrame(entry, t, seq);
      return;
    }
    clearTimeout(s.idleTimer);
    s.idleTimer = setTimeout(() => {
      s.idleTimer = 0;
      if (!P.scrubbing) teardownScrubVideo();
    }, SCRUB_IDLE_UNLOAD_MS);
    startScrubSeek(t);
  }

  function requestServerScrubFrame(entry, t, seq, precomputedUrl = "") {
    if (!entry) return;
    const url = precomputedUrl || apiUrl("thumb", { root: rootOf(entry), rel: entry.rel, t });
    if (P.scrubShown === url || P.scrubPendingUrl === url) return;
    if (P.scrubTimerUrl === url && P.scrubTimer) return;
    P.scrubTimerUrl = url;
    clearTimeout(P.scrubTimer);
    P.scrubTimer = setTimeout(() => {
      P.scrubTimer = 0;
      if (seq !== P.scrubSeq || P.kind !== "video") return;
      // Reuse one off-screen loader image so the browser cancels the
      // superseded request instead of piling up Image objects/connections.
      if (!P.scrubLoader) P.scrubLoader = new Image();
      const loader = P.scrubLoader;
      P.scrubPendingUrl = url;
      loader.onload = () => {
        if (seq !== P.scrubSeq) return;
        P.scrubPendingUrl = "";
        showTipFrame(url, url);
      };
      loader.onerror = () => {
        if (seq !== P.scrubSeq) return;
        P.scrubPendingUrl = "";
        tipImg.hidden = true;
      };
      loader.src = url;
    }, 80);
  }

  function hideTip() {
    P.scrubSeq += 1;
    P.scrubTimerUrl = "";
    P.scrubPendingUrl = "";
    clearTimeout(P.scrubTimer);
    tipEl.hidden = true;
    if (P.scrubShown) {
      P.scrubShown = null;
    }
    // Keep the secondary scrub video warm for a bit: repeated hovers over the
    // seek bar are then instant. It is unloaded by its idle timer or cleanup().
    const s = scrubNative;
    if (s.video && !P.scrubbing && !s.idleTimer) {
      s.idleTimer = setTimeout(() => {
        s.idleTimer = 0;
        if (!P.scrubbing) teardownScrubVideo();
      }, SCRUB_IDLE_UNLOAD_MS);
    }
  }

  function showTipAt(pct, time) {
    const total = totalDuration();
    if (!(total > 0)) return;
    const rect = seekTrack.getBoundingClientRect();
    tipEl.hidden = false;
    tipEl.style.left = `${clamp(pct * rect.width, 64, Math.max(64, rect.width - 64))}px`;
    tipTime.textContent = fmtClock(time);
  }

  function scheduleScrubFrame(entry, time) {
    if (!entry) return;
    const t = Math.max(0.5, Math.round(time * 2) / 2);
    if (scrubNativeAllowed(entry)) {
      P.scrubSeq += 1;
      const seq = P.scrubSeq;
      clearTimeout(P.scrubTimer);
      P.scrubTimer = 0;
      P.scrubTimerUrl = "";
      requestNativeScrubFrame(entry, t, seq);
      return;
    }
    // Converted / remuxed streams have no direct byte-range URL to seek in a
    // secondary <video>; release any warm scrub decoder and use the server.
    teardownScrubVideo();
    const url = apiUrl("thumb", { root: rootOf(entry), rel: entry.rel, t });
    if (P.scrubShown === url || P.scrubPendingUrl === url) return;
    if (P.scrubTimerUrl === url && P.scrubTimer) return;
    P.scrubSeq += 1;
    const seq = P.scrubSeq;
    requestServerScrubFrame(entry, t, seq, url);
  }

  function onSeekMove(e) {
    if (!canSeek()) return;
    const { pct, time } = timeFromPointer(e);
    if (P.scrubbing) {
      P.scrubTime = time;
      updateScrubVisual(time);
      if (P.kind === "video") {
        showTipAt(pct, time);
        scheduleScrubFrame(currentEntry(), time);
      }
      return;
    }
    if (P.kind === "video") {
      showTipAt(pct, time);
      if (!tipImg.src) tipImg.hidden = true;
      scheduleScrubFrame(currentEntry(), time);
    }
  }

  function endScrub(e, commit) {
    if (!P.scrubbing) return;
    P.scrubbing = false;
    seek.classList.remove("is-scrubbing");
    try {
      seek.releasePointerCapture(e.pointerId);
    } catch {}
    const t = P.scrubTime;
    if (commit && Number.isFinite(t)) commitSeek(t);
    else updateControls();
    if (!finePointer) hideTip();
    scheduleOverlayHide();
  }

  /* ---------------- video source ---------------- */
  function setVideoSource(entry, startAbs, { autoplay = true, resumeAt = 0, silent = false } = {}) {
    const convert = wantsConvert(entry);
    const start = convert ? Math.max(0, Math.floor(startAbs || 0)) : 0;
    P.converted = convert;
    P.streamStart = start;
    P.pendingResume = !convert && resumeAt > 1 ? resumeAt : 0;
    const url = streamUrl(entry, { convert, start: P.streamStart, audioIndex: P.audioIndex, quality: P.quality });
    if (P.metaHandler) {
      video.removeEventListener("loadedmetadata", P.metaHandler);
      P.metaHandler = null;
    }
    video._suppressSeek = true;
    P.metaHandler = () => {
      video.removeEventListener("loadedmetadata", P.metaHandler);
      P.metaHandler = null;
      video._suppressSeek = false;
      P.cleaning = false;
      P.pendingResume = 0;
      video.defaultPlaybackRate = P.speed;
      video.playbackRate = P.speed;
      const total = totalDuration();
      if (!convert && resumeAt > 1 && Number.isFinite(video.duration)) {
        try {
          video.currentTime = Math.min(resumeAt, Math.max(0, video.duration - 1));
        } catch {}
      }
      if (!silent && resumeAt > 5) showHint(`Resumed at ${fmtClock(resumeAt)}`, 2200);
      updateSub();
      updateControls();
      updateCaptionModes();
      if (!P.info?.hasFfmpeg && !P.info && !entry.native) showHint("Converting this format · start may take a few seconds", 3600);
    };
    video.addEventListener("loadedmetadata", P.metaHandler);
    video.defaultPlaybackRate = P.speed;
    video.playbackRate = P.speed;
    video.volume = P.volume;
    video.muted = P.volume === 0;
    video.src = url;
    video.load();
    // load() resets playbackRate to defaultPlaybackRate; apply both after too.
    video.defaultPlaybackRate = P.speed;
    video.playbackRate = P.speed;
    if (autoplay) {
      const p = video.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    updateControls();
  }

  function fetchInfo(entry) {
    const key = `${rootOf(entry)}|${entry.rel}`;
    const seq = ++P.infoSeq;
    const cached = P.infoCache.get(key);
    const apply = (info) => {
      if (seq !== P.infoSeq || !info) return;
      P.info = info;
      if (P.kind === "video") {
        addEmbeddedTracks(entry, info);
        updateCaptionModes();
      }
      updateSub();
      updateControls();
      if (P.menuOpen) buildMenu(P.menuOpen);
    };
    // Metadata is cached per server-mtime upstream; skip the refetch entirely
    // when this session already knows the file.
    if (cached) {
      P.infoAbort?.abort();
      P.infoAbort = null;
      apply(cached);
      return;
    }
    P.infoAbort?.abort();
    const controller = new AbortController();
    P.infoAbort = controller;
    fetch(apiUrl("info", { root: rootOf(entry), rel: entry.rel }), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((info) => {
        if (!info) return;
        P.infoCache.set(key, info);
        apply(info);
      })
      .catch(() => {});
  }

  /* ---------------- audio / music mode ---------------- */
  function setupAudioOrder() {
    const n = P.list.length;
    let order = Array.from({ length: n }, (_, i) => i);
    if (P.shuffle) {
      const rest = order.filter((i) => i !== P.index);
      for (let i = rest.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      order = [P.index, ...rest.filter((i) => i !== P.index)];
    }
    P.playOrder = order;
  }

  function setAudioSource(entry, startAbs = 0, { autoplay = true } = {}) {
    const convert = P.audioForceConvert || wantsAudioConvert(entry);
    const start = convert ? Math.max(0, Math.floor(startAbs || 0)) : 0;
    P.audioConverted = convert;
    P.streamStart = start;
    P.audioErrorUrl = "";
    const params = { root: rootOf(entry), rel: entry.rel };
    if (convert) {
      params.convert = 1;
      if (start > 0) params.t = start;
    }
    const url = apiUrl("stream", params);
    audio.defaultPlaybackRate = P.speed;
    audio.playbackRate = P.speed;
    audio.volume = P.volume;
    audio.muted = P.volume === 0;
    audio.src = url;
    audio.load();
    // load() can reset rate/volume state; apply everything again after.
    audio.defaultPlaybackRate = P.speed;
    audio.playbackRate = P.speed;
    audio.volume = P.volume;
    audio.muted = P.volume === 0;
    if (autoplay) {
      const p = audio.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    updateSub();
    updateControls();
  }

  function loadAudio(entry) {
    P.cleaning = false;
    P.converted = false;
    P.audioConverted = false;
    P.audioForceConvert = false;
    P.streamStart = 0;
    P.duration = 0;
    audio.hidden = true; // custom music mode drives the UI
    musicStage.hidden = false;
    ui.hidden = false;
    foot.hidden = true;
    episodesBtn.hidden = false;
    episodesBtn.querySelector("span").textContent = "Playlist";
    episodesBtn.setAttribute("aria-label", "Playlist");
    episodesBtn.title = "Playlist (Up)";
    musicTitle.textContent = entry.name;
    musicSub.textContent = `${P.list.length} track${P.list.length === 1 ? "" : "s"} in this folder`;
    if (P.playOrder.length !== P.list.length || !P.playOrder.includes(P.index)) setupAudioOrder();
    audio.defaultPlaybackRate = P.speed;
    audio.playbackRate = P.speed;
    audio.volume = P.volume;
    audio.muted = P.volume === 0;
    setAudioSource(entry, 0, { autoplay: true });
    fetchInfo(entry);
    applyCaptionPrefsToDom();
    updateSub();
    updateControls();
    wakeOverlay();
    if (P.drawerOpen) renderDrawer();
  }

  function audioStep(delta, { auto = false } = {}) {
    if (P.kind !== "audio" || P.playOrder.length < 2) return false;
    const pos = P.playOrder.indexOf(P.index);
    let nextPos = pos + delta;
    if (nextPos < 0) nextPos = P.repeat === "all" ? P.playOrder.length - 1 : -1;
    if (nextPos >= P.playOrder.length) nextPos = P.repeat === "all" ? 0 : -1;
    if (nextPos < 0 || nextPos === pos) return false;
    const idx = P.playOrder[nextPos];
    const item = P.list[idx];
    if (!item) return false;
    loadEntry(item);
    return true;
  }

  /* ---------------- open / load entries ---------------- */
  function open(entry, { list } = {}) {
    const kind = mediaType(entry);
    let items = Array.isArray(list) ? list.filter((e) => mediaType(e) === kind) : [];
    if (!items.some((e) => e.rel === entry.rel && rootOf(e) === rootOf(entry))) items = [entry, ...items];
    if (kind === "video") {
      // Episode order is always ascending (natural, numeric-aware), even when
      // the folder listing was sorted descending on the browse screen.
      items = items
        .slice()
        .sort((a, b) =>
          String(a.name || "").localeCompare(String(b.name || ""), undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        );
    }
    P.list = items;
    P.index = Math.max(0, items.findIndex((e) => e.rel === entry.rel && rootOf(e) === rootOf(entry)));
    P.kind = kind;
    P.shuffle = false;
    P.repeat = "off";
    loadEntry(entry);
  }

  function applyKindClass() {
    playerEl.classList.remove("kind-video", "kind-audio", "kind-image", "kind-pdf");
    if (P.kind) playerEl.classList.add(`kind-${P.kind}`);
  }

  function loadEntry(entry, startSeconds = null) {
    const nextKind = mediaType(entry);
    const keepSlideshow =
      P.slideshowStep && P.kind === "image" && nextKind === "image" && P.list.length > 1;
    cleanup();
    P.kind = nextKind;
    applyKindClass();
    P.index = Math.max(0, P.list.findIndex((e) => e.rel === entry.rel && rootOf(e) === rootOf(entry)));
    P.info = null;
    P.forceConvert = false;
    P.audioIndex = 0;
    P.duration = 0;
    P.pendingResume = 0;
    P.scrubShown = null;
    tipImg.removeAttribute("src");
    episodesBtn.querySelector("span").textContent = "Episodes";
    episodesBtn.setAttribute("aria-label", "Episodes");
    episodesBtn.title = "Episodes / playlist (Up)";
    updateHead(entry);
    applyCaptionPrefsToDom();
    foot.hidden = true;
    ui.hidden = true;
    if (imageUi) imageUi.hidden = true;
    if (imageErrorEl) imageErrorEl.hidden = true;
    episodesBtn.hidden = false;
    footHint.textContent = "Esc to go back · ← → to browse";
    if (P.kind === "video") {
      const resumeAt = Number.isFinite(startSeconds) ? Number(startSeconds) : getResume(entry);
      video.hidden = false;
      ui.hidden = false;
      foot.hidden = true;
      episodesBtn.hidden = false;
      addSidecarTracks(entry);
      addExtraDeskTracks(entry);
      P.cleaning = false;
      setVideoSource(entry, resumeAt, { autoplay: true, resumeAt });
      fetchInfo(entry);
      updateCaptionModes();
      wakeOverlay();
      if (P.drawerOpen) renderDrawer();
    } else if (P.kind === "audio") {
      loadAudio(entry);
    } else if (P.kind === "image") {
      P.cleaning = false;
      P.imageError = false;
      P.imageNatural = { w: 0, h: 0 };
      P.imageView = { scale: 1, rotation: 0, tx: 0, ty: 0 };
      P.imageDragging = false;
      P.imageSeq += 1;
      image.style.transform = "";
      image.classList.remove("is-zoomed", "is-panning");
      stage.classList.remove("is-panning");
      image.hidden = false;
      image.alt = entry.name;
      if (imageErrorEl) imageErrorEl.hidden = true;
      image.src = apiUrl("image", { root: rootOf(entry), rel: entry.rel });
      episodesBtn.hidden = false;
      episodesBtn.querySelector("span").textContent = "Gallery";
      episodesBtn.setAttribute("aria-label", "Gallery");
      episodesBtn.title = "Gallery (Up)";
      if (imageUi) imageUi.hidden = false;
      foot.hidden = true;
      applyImageView();
      if (keepSlideshow) {
        P.slideshow = true;
        startSlideshow();
      }
      updateImageUi();
      updateSub();
    } else if (P.kind === "pdf") {
      episodesBtn.hidden = true;
      foot.hidden = true;
      pdfBox.hidden = false;
      P.cleaning = false;
      openPdf(entry);
    }
  }

  /* ---------------- image viewer ---------------- */
  function updateImageUi() {
    if (P.kind !== "image") return;
    const iv = P.imageView;
    if (imgZoomLabel) imgZoomLabel.textContent = iv.scale === 1 ? "Fit" : `${Math.round(iv.scale * 100)}%`;
    if (imgZoomOut) imgZoomOut.disabled = iv.scale <= IMAGE_ZOOM_MIN + 0.0001;
    if (imgZoomIn) imgZoomIn.disabled = iv.scale >= IMAGE_ZOOM_MAX - 0.0001;
    if (imgRotate) imgRotate.classList.toggle("is-active", iv.rotation % 360 !== 0);
    if (imgSlideshow) {
      imgSlideshow.classList.toggle("is-active", P.slideshow);
      imgSlideshow.setAttribute("aria-pressed", String(P.slideshow));
      imgSlideshow.setAttribute("aria-label", P.slideshow ? "Stop slideshow" : "Start slideshow");
      imgSlideshow.title = P.slideshow ? "Slideshow playing (S)" : "Slideshow (S)";
      if (imgIcoPlay) setHidden(imgIcoPlay, P.slideshow);
      if (imgIcoPause) setHidden(imgIcoPause, !P.slideshow);
    }
    if (imgPrev) imgPrev.disabled = P.index <= 0;
    if (imgNext) imgNext.disabled = P.index >= P.list.length - 1;
  }

  function applyImageView() {
    if (P.kind !== "image") return;
    const iv = P.imageView;
    const rot = ((iv.rotation % 360) + 360) % 360;
    const baseW = image.offsetWidth || image.clientWidth || 0;
    const baseH = image.offsetHeight || image.clientHeight || 0;
    let scaledW = baseW * iv.scale;
    let scaledH = baseH * iv.scale;
    if (rot === 90 || rot === 270) [scaledW, scaledH] = [scaledH, scaledW];
    // Allow panning across the zoomed image (rotation-aware). For images
    // smaller than the stage, bound panning to their own zoomed overflow.
    const swapped = rot === 90 || rot === 270;
    const viewBaseW = swapped ? baseH : baseW;
    const viewBaseH = swapped ? baseW : baseH;
    const viewW = viewBaseW ? Math.min(stage.clientWidth, viewBaseW) : stage.clientWidth;
    const viewH = viewBaseH ? Math.min(stage.clientHeight, viewBaseH) : stage.clientHeight;
    const maxX = Math.max(0, (scaledW - viewW) / 2);
    const maxY = Math.max(0, (scaledH - viewH) / 2);
    iv.tx = clamp(iv.tx, -maxX, maxX);
    iv.ty = clamp(iv.ty, -maxY, maxY);
    image.style.transform = `translate(${iv.tx}px, ${iv.ty}px) scale(${iv.scale}) rotate(${iv.rotation}deg)`;
    image.classList.toggle("is-zoomed", iv.scale > 1);
    image.classList.toggle("is-panning", P.imageDragging);
    stage.classList.toggle("is-panning", P.imageDragging);
    updateImageUi();
  }

  function zoomImageTo(scale) {
    const iv = P.imageView;
    const next = clamp(scale, IMAGE_ZOOM_MIN, IMAGE_ZOOM_MAX);
    if (Math.abs(next - iv.scale) < 0.0001) return;
    iv.scale = next;
    if (iv.scale <= IMAGE_ZOOM_MIN + 0.0001) {
      iv.scale = IMAGE_ZOOM_MIN;
      iv.tx = 0;
      iv.ty = 0;
    }
    applyImageView();
  }

  function zoomImageBy(factor) {
    zoomImageTo(P.imageView.scale * factor);
  }

  function resetImageView() {
    P.imageView.scale = 1;
    P.imageView.rotation = 0;
    P.imageView.tx = 0;
    P.imageView.ty = 0;
    applyImageView();
  }

  function toggleImageZoom() {
    const iv = P.imageView;
    if (iv.scale === 1) {
      iv.scale = 2.5;
      iv.tx = 0;
      iv.ty = 0;
    } else {
      iv.scale = 1;
      iv.tx = 0;
      iv.ty = 0;
    }
    applyImageView();
  }

  function rotateImageView() {
    P.imageView.rotation = (P.imageView.rotation + 90) % 360;
    applyImageView();
  }

  function stopSlideshow() {
    if (P.slideshowTimer) {
      clearInterval(P.slideshowTimer);
      P.slideshowTimer = 0;
    }
  }

  function startSlideshow() {
    stopSlideshow();
    if (P.kind !== "image" || P.list.length < 2) return;
    P.slideshowTimer = setInterval(() => {
      if (P.kind !== "image" || P.cleaning || P.list.length < 2) {
        stopSlideshow();
        return;
      }
      const next = P.index + 1 >= P.list.length ? 0 : P.index + 1;
      const item = P.list[next];
      if (!item) return;
      P.slideshowStep = true;
      try {
        loadEntry(item);
      } finally {
        P.slideshowStep = false;
      }
    }, SLIDESHOW_MS);
  }

  function setSlideshow(on) {
    if (P.kind !== "image") return;
    if (P.list.length < 2) {
      P.slideshow = false;
      stopSlideshow();
      updateImageUi();
      showToast("Slideshow needs more than one image in this folder.", false, 2400);
      return;
    }
    P.slideshow = Boolean(on);
    if (P.slideshow) startSlideshow();
    else stopSlideshow();
    updateImageUi();
  }

  function toggleSlideshow() {
    if (P.kind !== "image") return;
    setSlideshow(!P.slideshow);
  }

  function showImageError(message) {
    if (imageErrorText) imageErrorText.textContent = message;
    if (imageErrorEl) imageErrorEl.hidden = false;
    image.hidden = true;
    updateSub();
  }

  function onImageLoad() {
    if (P.kind !== "image" || P.cleaning) return;
    if (!image.getAttribute("src")) return;
    P.imageError = false;
    P.imageNatural = { w: image.naturalWidth || 0, h: image.naturalHeight || 0 };
    if (imageErrorEl) imageErrorEl.hidden = true;
    image.hidden = false;
    updateSub();
  }

  function onImageError() {
    if (P.kind !== "image" || P.cleaning) return;
    if (!image.getAttribute("src")) return;
    const seq = P.imageSeq;
    const url = image.currentSrc || image.src;
    const generic = "This image couldn’t be opened here. Use Download to save it.";
    if (P.imageError) return;
    P.imageError = true;
    showImageError(generic);
    fetch(url, { cache: "no-store", headers: { Range: "bytes=0-0" } })
      .then(async (res) => {
        if (seq !== P.imageSeq || P.kind !== "image") {
          safeCancelBody(res);
          return;
        }
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          const msg = data?.error || generic;
          if (seq === P.imageSeq && P.kind === "image") {
            showImageError(msg);
            showToast(msg, true, 4800);
          }
        }
        safeCancelBody(res);
      })
      .catch(() => {
        if (seq === P.imageSeq && P.kind === "image") showToast(generic, true, 4800);
      });
  }

  function onImagePointerDown(e) {
    if (P.kind !== "image" || P.cleaning) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (e.target?.closest?.("#image-ui, #sub-picker, #player-drawer, #ov-menu")) return;
    if (P.imageView.scale <= 1) return;
    P.imageDragging = true;
    P.imageDrag = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      tx: P.imageView.tx,
      ty: P.imageView.ty,
    };
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {}
    applyImageView();
  }

  function onImagePointerMove(e) {
    if (!P.imageDragging || !P.imageDrag) return;
    if (P.imageDrag.id !== e.pointerId) return;
    e.preventDefault();
    P.imageView.tx = P.imageDrag.tx + (e.clientX - P.imageDrag.x);
    P.imageView.ty = P.imageDrag.ty + (e.clientY - P.imageDrag.y);
    applyImageView();
  }

  function onImagePointerUp(e) {
    if (!P.imageDragging) return;
    if (P.imageDrag && P.imageDrag.id !== e.pointerId) return;
    P.imageDragging = false;
    P.imageDrag = null;
    try {
      stage.releasePointerCapture(e.pointerId);
    } catch {}
    applyImageView();
  }

  function onStageWheel(e) {
    if (P.kind !== "image" || P.cleaning || playerEl.hidden) return;
    if (e.target?.closest?.("#image-ui, #sub-picker, #player-drawer, #ov-menu")) return;
    e.preventDefault();
    image.classList.add("is-zooming");
    clearTimeout(P.imageZoomTimer);
    P.imageZoomTimer = setTimeout(() => image.classList.remove("is-zooming"), 140);
    zoomImageBy(e.deltaY < 0 ? 1.15 : 1 / 1.15);
  }

  let pdfStylesPromise = null;
  function ensurePdfStyles() {
    if (!pdfStylesPromise) {
      if (document.querySelector('link[data-pdf-viewer-css="1"]')) {
        pdfStylesPromise = Promise.resolve();
      } else {
        pdfStylesPromise = new Promise((resolve) => {
          const link = document.createElement("link");
          link.rel = "stylesheet";
          link.href = "/theater/pdf-viewer.css";
          link.dataset.pdfViewerCss = "1";
          link.onload = () => resolve();
          link.onerror = () => resolve();
          document.head.append(link);
        });
      }
    }
    return pdfStylesPromise;
  }

  async function openPdf(entry) {
    const url = apiUrl("file", { root: rootOf(entry), rel: entry.rel });
    try {
      const [mod] = await Promise.all([import("./pdf-viewer.js"), ensurePdfStyles()]);
      if (P.kind !== "pdf" || currentEntry() !== entry) return;
      if (!P.pdfViewer) {
        P.pdfViewer = mod.createPdfViewer(pdfBox, {
          onError: (err) => showToast(`Couldn’t open this PDF${err?.message ? `: ${err.message}` : "."}`, true, 4200),
        });
      }
      await P.pdfViewer.open(url, entry.name);
      pdfBox.tabIndex = -1;
      pdfBox.focus({ preventScroll: true });
    } catch {
      if (P.kind !== "pdf" || currentEntry() !== entry) return;
      // Fallback: the browser's built-in PDF viewer.
      pdfBox.replaceChildren(
        el("iframe", { class: "player-pdf", src: url, title: entry.name || "PDF document" }),
      );
    }
  }

  function goRelative(delta) {
    if (P.kind === "audio") {
      audioStep(delta);
      return;
    }
    const next = P.index + delta;
    if (next < 0 || next >= P.list.length) return;
    loadEntry(P.list[next]);
  }

  function togglePlay() {
    const media = currentMedia();
    if (!media) return;
    if (media.paused) {
      const p = media.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } else {
      media.pause();
    }
    wakeOverlay();
  }

  function applyVolume(v, { persist = true } = {}) {
    const next = clamp(Number(v) || 0, 0, 1);
    const media = currentMedia();
    if (media) {
      media.volume = next;
      media.muted = next === 0;
    }
    P.volume = next;
    if (persist) writeStore(VOLUME_KEY, next);
    updateMuteIcons();
  }

  function adjustVolume(delta) {
    const media = currentMedia();
    if (!media) return;
    const base = media.muted ? 0 : media.volume;
    const next = clamp(base + delta, 0, 1);
    applyVolume(next);
    showHint(`Volume ${Math.round(next * 100)}%`, 1100);
  }

  function toggleMute() {
    const media = currentMedia();
    if (!media) return;
    media.muted = !media.muted;
    if (!media.muted && media.volume === 0) {
      media.volume = 1;
      P.volume = 1;
      writeStore(VOLUME_KEY, 1);
    }
    updateMuteIcons();
    wakeOverlay();
  }

  function volumeFromPointer(e) {
    const track = volumeEl.querySelector(".ov-vol-track") || volumeEl;
    const rect = track.getBoundingClientRect();
    const pct = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    // Snap to whole percent so the readout and persisted value stay tidy.
    applyVolume(Math.round(pct * 100) / 100);
  }

  function setSpeed(speed) {
    P.speed = speed;
    writeStore(SPEED_KEY, speed);
    const media = currentMedia();
    if (media) {
      media.defaultPlaybackRate = speed;
      media.playbackRate = speed;
    }
    updateTransportButtons();
  }

  async function togglePip() {
    if (P.kind !== "video") return;
    try {
      if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled) await video.requestPictureInPicture();
    } catch {
      showToast("Picture-in-picture isn’t available here.", true);
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (playerEl.requestFullscreen) await playerEl.requestFullscreen();
      else if (playerEl.webkitRequestFullscreen) playerEl.webkitRequestFullscreen();
    } catch {}
    setTimeout(updateFullscreenButton, 80);
  }

  function updateFullscreenButton() {
    const on = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    const apply = (btn) => {
      if (!btn) return;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-label", on ? "Exit fullscreen" : "Fullscreen");
      btn.setAttribute("aria-pressed", String(on));
      btn.title = on ? "Exit fullscreen (F)" : "Fullscreen (F)";
    };
    apply(btnFullscreen);
    apply(imgFullscreen);
  }

  /* ---------------- menus ---------------- */
  function closeMenu() {
    if (P.menuOpen !== null) {
      P.menuOpen = null;
      menuEl.hidden = true;
      menuEl.replaceChildren();
      if (!P.cleaning && canSeek()) scheduleOverlayHide();
    }
  }

  function svgMarkup(markup, cls = "") {
    const span = el("span", { class: cls || undefined, "aria-hidden": "true" });
    span.innerHTML = markup;
    return span;
  }

  function menuButton(label, { active = false, sub = "", disabled = false, onClick } = {}) {
    const btn = el(
      "button",
      {
        type: "button",
        role: "menuitemradio",
        class: `ov-menu-item${active ? " is-active" : ""}`,
        "aria-checked": active ? "true" : "false",
        disabled: disabled || null,
        onclick: (e) => {
          e.stopPropagation();
          onClick?.();
        },
      },
      el("span", { class: "ov-menu-check" }, iconSvg("check")),
      el("span", { class: "ov-menu-label", text: label }),
      sub ? el("span", { class: "ov-menu-sub", text: sub }) : null,
    );
    return btn;
  }

  function chipsRow(label, options, current, onPick) {
    const row = el("div", { class: "ov-menu-chips" });
    const head = el("span", { class: "ov-menu-section", text: label });
    for (const opt of options) {
      row.append(
        el("button", {
          type: "button",
          class: `ov-chip${opt.value === current ? " is-active" : ""}`,
          "aria-pressed": opt.value === current ? "true" : "false",
          text: opt.label,
          onclick: (e) => {
            e.stopPropagation();
            onPick(opt.value);
          },
        }),
      );
    }
    return [head, row];
  }

  function buildMenu(type) {
    menuEl.replaceChildren();
    menuEl.dataset.menu = type;
    if (type === "speed") {
      menuEl.append(el("div", { class: "ov-menu-title", text: "Playback speed" }));
      for (const s of SPEEDS) {
        menuEl.append(
          menuButton(`${s}×`, {
            active: P.speed === s,
            sub: s === 1 ? "Normal" : "",
            onClick: () => {
              setSpeed(s);
              closeMenu();
              wakeOverlay();
            },
          }),
        );
      }
      return;
    }
    if (type === "cc") {
      const selected = selectedTrackId();
      menuEl.append(el("div", { class: "ov-menu-title", text: "Subtitles" }));
      menuEl.append(
        menuButton("Off", {
          active: !selected,
          onClick: () => {
            P.caption.mode = "off";
            saveCaptionPrefs();
            updateCaptionModes();
            buildMenu("cc");
          },
        }),
      );
      if (!P.tracks.length) {
        menuEl.append(el("div", { class: "ov-menu-note", text: "No subtitles found for this video." }));
      }
      const trackSub = (t) =>
        t.kind === "emb"
          ? "Embedded"
          : t.kind === "desk"
            ? "Episode Desk"
            : t.kind === "device"
              ? "This device"
              : "";
      for (const t of P.tracks) {
        menuEl.append(
          menuButton(t.label, {
            active: selected === t.id,
            sub: trackSub(t),
            onClick: () => {
              P.caption.mode = t.id;
              saveCaptionPrefs();
              updateCaptionModes();
              buildMenu("cc");
            },
          }),
        );
      }
      menuEl.append(el("div", { class: "ov-menu-divider" }));
      menuEl.append(
        ...chipsRow("Size", [
          { value: "s", label: "S" },
          { value: "m", label: "M" },
          { value: "l", label: "L" },
        ], P.caption.size, (v) => {
          P.caption.size = v;
          saveCaptionPrefs();
          buildMenu("cc");
        }),
      );
      menuEl.append(
        ...chipsRow("Background", [
          { value: "solid", label: "Solid" },
          { value: "dim", label: "Dim" },
          { value: "light", label: "Light" },
          { value: "none", label: "None" },
        ], P.caption.bg, (v) => {
          P.caption.bg = v;
          saveCaptionPrefs();
          buildMenu("cc");
        }),
      );
      menuEl.append(
        ...chipsRow("Position", [
          { value: "bottom", label: "Bottom" },
          { value: "top", label: "Top" },
        ], P.caption.pos, (v) => {
          P.caption.pos = v;
          saveCaptionPrefs();
          buildMenu("cc");
        }),
      );
      menuEl.append(el("div", { class: "ov-menu-divider" }));
      menuEl.append(
        el(
          "button",
          {
            type: "button",
            class: "ov-menu-item ov-menu-add",
            onclick: (e) => {
              e.stopPropagation();
              openSubPicker();
            },
          },
          svgMarkup(
            '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 12h6M7 15h4M17.5 9.5v5M15 12h5"/></svg>',
            "ov-menu-add-ico",
          ),
          el("span", { class: "ov-menu-label", text: "Add subtitle…" }),
        ),
      );
      return;
    }
    if (type === "audio") {
      const tracks = P.info?.audioStreams || [];
      menuEl.append(el("div", { class: "ov-menu-title", text: "Audio track" }));
      if (tracks.length < 2) {
        menuEl.append(el("div", { class: "ov-menu-note", text: "This video has a single audio track." }));
        return;
      }
      for (const t of tracks) {
        const bits = [codecLabel(t.codec)];
        if (t.channels) bits.push(t.channels === "2" ? "Stereo" : t.channels === "1" ? "Mono" : `${t.channels} ch`);
        menuEl.append(
          menuButton(t.label || `Track ${t.index + 1}`, {
            active: P.audioIndex === t.index,
            sub: bits.filter(Boolean).join(" · "),
            onClick: () => {
              closeMenu();
              if (P.audioIndex === t.index) return;
              P.audioIndex = t.index;
              const entry = currentEntry();
              if (!entry) return;
              const at = absTime();
              setVideoSource(entry, at, { autoplay: true, resumeAt: at, silent: true });
              showHint(`Audio: ${t.label || `Track ${t.index + 1}`}`, 1800);
              wakeOverlay();
            },
          }),
        );
      }
      return;
    }
    if (type === "quality") {
      menuEl.append(el("div", { class: "ov-menu-title", text: "Stream quality" }));
      const hasFfmpeg = Boolean(P.info?.hasFfmpeg);
      const nonNative = !currentEntry()?.native;
      menuEl.append(
        menuButton("Best available", {
          active: P.quality !== "low",
          sub: nonNative || P.audioIndex > 0 ? "Remux / convert" : "Direct play",
          onClick: () => {
            closeMenu();
            if (P.quality === "normal") return;
            P.quality = "normal";
            writeStore(QUALITY_KEY, P.quality);
            reloadForQuality();
          },
        }),
      );
      menuEl.append(
        menuButton("Data saver · 480p", {
          active: P.quality === "low",
          disabled: !hasFfmpeg,
          sub: hasFfmpeg ? "Lower bandwidth on weak Wi-Fi" : "Needs ffmpeg on the desk PC",
          onClick: () => {
            closeMenu();
            if (P.quality === "low") return;
            P.quality = "low";
            writeStore(QUALITY_KEY, P.quality);
            reloadForQuality();
          },
        }),
      );
    }
  }

  function reloadForQuality() {
    const entry = currentEntry();
    if (!entry || P.kind !== "video") return;
    const at = absTime();
    const playing = !video.paused;
    setVideoSource(entry, at, { autoplay: playing, resumeAt: at, silent: true });
    showHint(P.quality === "low" ? "Data saver · 480p" : "Best available", 1800);
    wakeOverlay();
  }

  function openMenu(type) {
    if (P.menuOpen === type) {
      closeMenu();
      return;
    }
    P.menuOpen = type;
    window.clearTimeout(P.overlayTimer);
    if (P.kind === "video" && type === "audio" && !P.info) showHint("Reading audio tracks…", 1200);
    buildMenu(type);
    menuEl.hidden = false;
    wakeOverlay();
    clearTimeout(P.overlayTimer);
  }

  /* ---------------- drawer ---------------- */
  function renderDrawer() {
    const isAudio = P.kind === "audio";
    const isImage = P.kind === "image";
    const title = isAudio ? "Playlist" : isImage ? "Gallery" : "Episodes";
    drawerTitle.textContent = title;
    drawer.setAttribute("aria-label", title);
    drawerList.replaceChildren();
    const order =
      isAudio && P.playOrder.length === P.list.length
        ? P.playOrder
        : P.list.map((_, i) => i);
    for (const idx of order) {
      const item = P.list[idx];
      if (!item) continue;
      const media = el("span", { class: "drawer-media" });
      if (item.kind === "video" || item.kind === "image") {
        const img = el("img", {
          src: apiUrl("thumb", { root: rootOf(item), rel: item.rel }),
          alt: "",
          loading: "lazy",
          decoding: "async",
        });
        img.addEventListener("error", () => {
          img.remove();
          media.append(iconSvg(item.kind === "video" ? "video" : "image"));
        });
        media.append(img);
      } else {
        media.append(iconSvg(item.kind === "audio" ? "audio" : "video"));
      }
      const row = el(
        "button",
        {
          type: "button",
          class: `drawer-item${idx === P.index ? " is-current" : ""}`,
          onclick: () => {
            closeDrawer();
            if (idx !== P.index) loadEntry(item);
          },
        },
        el("span", { class: "drawer-num", text: String(idx + 1) }),
        media,
        el("span", { class: "drawer-name", text: item.name }),
        idx === P.index ? el("span", { class: "drawer-now", text: "Now" }) : null,
      );
      drawerList.append(row);
    }
    requestAnimationFrame(() => {
      drawerList.querySelector(".is-current")?.scrollIntoView({ block: "nearest" });
    });
  }

  function openDrawer() {
    if (!P.list.length) return;
    P.drawerOpen = true;
    closeMenu();
    renderDrawer();
    drawer.hidden = false;
    wakeOverlay();
    clearTimeout(P.overlayTimer);
  }

  function closeDrawer() {
    if (!P.drawerOpen) return;
    P.drawerOpen = false;
    drawer.hidden = true;
    if (!P.cleaning && canSeek()) scheduleOverlayHide();
  }

  function toggleDrawer() {
    if (P.drawerOpen) closeDrawer();
    else openDrawer();
  }

  /* ---------------- subtitle picker ---------------- */
  const FILE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M8 13h8M8 17h5"/></svg>';

  function revokeDeviceBlobs() {
    for (const url of P.deviceBlobUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    P.deviceBlobUrls = [];
  }

  function openSubPicker() {
    if (P.kind !== "video" || P.cleaning) return;
    const entry = currentEntry();
    if (!entry) return;
    closeMenu();
    const trigger = $("#ov-cc");
    P.subReturnFocus =
      trigger instanceof HTMLElement && trigger.offsetParent !== null
        ? trigger
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    P.subPickerOpen = true;
    P.subCatalog = null;
    P.subCatalogSeq += 1;
    P.subLoading = false;
    P.subError = "";
    P.subFilter = "";
    P.subFolder = "";
    if (subFilter) subFilter.value = "";
    if (subFileInput) subFileInput.value = "";
    if (subPicker) subPicker.hidden = false;
    renderSubPicker();
    if (subPickerPanel) {
      try {
        subPickerPanel.focus({ preventScroll: true });
      } catch {}
    }
    void loadSubtitleCatalog(entry);
  }

  function closeSubPicker({ silent = false } = {}) {
    if (subPicker) subPicker.hidden = true;
    if (!P.subPickerOpen) return;
    P.subPickerOpen = false;
    P.subCatalogSeq += 1;
    P.subLoading = false;
    const prev = P.subReturnFocus;
    P.subReturnFocus = null;
    if (subFileInput) subFileInput.value = "";
    if (!silent && prev && prev.isConnected && typeof prev.focus === "function") {
      try {
        prev.focus({ preventScroll: true });
      } catch {}
    }
    if (!silent && canSeek()) scheduleOverlayHide();
  }

  async function loadSubtitleCatalog(entry) {
    const seq = ++P.subCatalogSeq;
    P.subLoading = true;
    P.subError = "";
    P.subCatalog = null;
    renderSubPicker();
    try {
      const res = await fetch(apiUrl("subtitles", { root: rootOf(entry), rel: entry.rel }), {
        cache: "no-store",
      });
      if (seq !== P.subCatalogSeq || !P.subPickerOpen) return;
      const data = await res.json().catch(() => null);
      if (seq !== P.subCatalogSeq || !P.subPickerOpen) return;
      if (!res.ok || !data || data.ok === false) {
        P.subError = data?.error || "Couldn’t read subtitles from Episode Desk.";
        P.subLoading = false;
        renderSubPicker();
        return;
      }
      const folders = Array.isArray(data.folders)
        ? data.folders.map((f) => ({
            rel: typeof f.rel === "string" ? f.rel : "",
            label: typeof f.label === "string" ? f.label : "",
            subtitles: Array.isArray(f.subtitles)
              ? f.subtitles.filter((s) => s && typeof s.rel === "string")
              : [],
          }))
        : [];
      P.subCatalog = {
        currentFolder: typeof data.currentFolder === "string" ? data.currentFolder : "",
        folders,
        truncated: Boolean(data.truncated),
        hint: typeof data.hint === "string" ? data.hint : "",
      };
      const curNorm = normalizeRel(P.subCatalog.currentFolder);
      const current = folders.find((f) => normalizeRel(f.rel) === curNorm);
      P.subFolder = current ? current.rel : folders[0]?.rel || "";
      P.subLoading = false;
      renderSubPicker();
    } catch {
      if (seq !== P.subCatalogSeq || !P.subPickerOpen) return;
      P.subLoading = false;
      P.subError = "Couldn’t reach Episode Desk to list subtitles.";
      renderSubPicker();
    }
  }

  function filteredSubFolders() {
    const data = P.subCatalog;
    if (!data) return { folders: [], totalFiles: 0 };
    const q = P.subFilter.trim().toLowerCase();
    const out = [];
    let totalFiles = 0;
    for (const folder of data.folders) {
      const files = folder.subtitles || [];
      totalFiles += files.length;
      const folderMatch =
        !q ||
        String(folder.label || "").toLowerCase().includes(q) ||
        normalizeRel(folder.rel).toLowerCase().includes(q);
      let matched = files;
      if (q && !folderMatch) {
        matched = files.filter((s) => {
          const hay = `${s.name || ""} ${s.label || ""} ${s.lang || ""} ${s.rel || ""}`.toLowerCase();
          return hay.includes(q);
        });
      } else if (q) {
        matched = files; // folder name matched; show all its files
      }
      if (!q || folderMatch || matched.length) out.push({ folder, files: matched });
    }
    return { folders: out, totalFiles };
  }

  function subFolderName(folder) {
    const raw = folder.label || baseNameOfRel(folder.rel) || "This folder";
    return raw;
  }

  function renderSubPicker() {
    if (!subPicker || !P.subPickerOpen) return;
    const countFor = (n) => `${n} file${n === 1 ? "" : "s"}`;
    if (subCountEl) subCountEl.textContent = "";
    if (subFoldersEl) subFoldersEl.replaceChildren();
    if (subFilesEl) subFilesEl.replaceChildren();
    if (subStatusEl) {
      subStatusEl.replaceChildren();
      subStatusEl.classList.remove("is-error");
      subStatusEl.hidden = true;
    }
    if (subExplorerEl) subExplorerEl.hidden = true;

    if (P.subLoading) {
      if (subStatusEl) {
        subStatusEl.hidden = false;
        subStatusEl.append(el("span", { class: "sub-status-spinner" }), el("span", { text: "Loading subtitles…" }));
      }
      return;
    }
    if (P.subError) {
      if (subStatusEl) {
        subStatusEl.hidden = false;
        subStatusEl.classList.add("is-error");
        subStatusEl.append(
          el("span", { text: P.subError }),
          el(
            "button",
            {
              type: "button",
              class: "sub-retry",
              text: "Retry",
              onclick: () => {
                const entry = currentEntry();
                if (entry && P.kind === "video") void loadSubtitleCatalog(entry);
              },
            },
          ),
        );
      }
      return;
    }
    const data = P.subCatalog;
    if (!data) return;
    const { folders, totalFiles } = filteredSubFolders();
    const filtered = Boolean(P.subFilter.trim());
    if (subCountEl) {
      if (!data.folders.length || totalFiles === 0) subCountEl.textContent = "";
      else if (filtered) {
        const matched = folders.reduce((n, x) => n + x.files.length, 0);
        subCountEl.textContent = `${matched} of ${totalFiles}`;
      } else {
        subCountEl.textContent = `${countFor(totalFiles)}${data.truncated ? "+" : ""}`;
      }
    }
    if (!data.folders.length || totalFiles === 0) {
      if (subStatusEl) {
        subStatusEl.hidden = false;
        const note = data.hint || "No .srt or .vtt files in this share yet.";
        subStatusEl.append(el("span", { class: "sub-status-text", text: note }));
      }
      return;
    }
    if (!folders.length) {
      if (subStatusEl) {
        subStatusEl.hidden = false;
        subStatusEl.append(el("span", { text: "No subtitles match this filter." }));
      }
      return;
    }
    if (subExplorerEl) subExplorerEl.hidden = false;

    let selected = folders.find((x) => x.folder.rel === P.subFolder);
    if (!selected) {
      selected = folders[0];
      P.subFolder = selected.folder.rel;
    }
    const curNorm = normalizeRel(data.currentFolder);
    for (const item of folders) {
      const { folder, files } = item;
      const isCurrent = normalizeRel(folder.rel) === curNorm;
      const active = folder.rel === P.subFolder;
      const row = el(
        "button",
        {
          type: "button",
          role: "option",
          class: `sub-folder${active ? " is-active" : ""}`,
          "aria-selected": active ? "true" : "false",
          title: folder.label || folder.rel,
          onclick: () => {
            P.subFolder = folder.rel;
            renderSubPicker();
          },
        },
        iconSvg("folder", "sub-row-ico"),
        el(
          "span",
          { class: "sub-folder-main" },
          el("span", { class: "sub-folder-name", text: subFolderName(folder) }),
          isCurrent ? el("span", { class: "sub-tag", text: "This folder" }) : null,
        ),
        el("span", { class: "sub-row-count", text: String(files.length) }),
      );
      subFoldersEl.append(row);
    }

    const files = selected?.files || [];
    if (!files.length) {
      if (subStatusEl) {
        subStatusEl.hidden = false;
        subStatusEl.append(el("span", { text: "No .srt or .vtt files in this folder." }));
      }
      return;
    }
    for (const sub of files) {
      const name = sub.name || baseNameOfRel(sub.rel);
      const langLabel =
        sub.label && String(sub.label).trim()
          ? sub.label
          : sub.lang && !/^und$/i.test(sub.lang)
            ? sub.lang
            : "Subtitles";
      const row = el(
        "button",
        {
          type: "button",
          role: "option",
          class: "sub-file",
          title: sub.label ? `${sub.label} · ${name}` : name,
          onclick: () => pickDeskSubtitle(sub),
        },
        svgMarkup(FILE_ICON_SVG, "sub-row-ico"),
        el(
          "span",
          { class: "sub-file-main" },
          el("span", { class: "sub-file-name", text: name }),
          el(
            "span",
            { class: "sub-file-meta" },
            el("span", { class: "sub-lang", text: langLabel }),
            el("span", { class: "sub-size", text: fmtBytes(sub.size) }),
          ),
        ),
      );
      subFilesEl.append(row);
    }
  }

  function pickDeskSubtitle(sub) {
    const entry = currentEntry();
    if (!entry || P.kind !== "video") return;
    const id = addDeskSubTrack(entry, sub);
    P.caption.mode = id;
    saveCaptionPrefs();
    saveExtraSub(entry, sub);
    updateCaptionModes();
    closeSubPicker({ silent: true });
    showToast(`Subtitle added: ${sub.name || baseNameOfRel(sub.rel)}`);
    wakeOverlay();
  }

  async function handleDeviceSubtitleFile(file) {
    if (!file) return;
    if (!/\.(srt|vtt)$/i.test(file.name || "")) {
      showToast("Choose an .srt or .vtt subtitle file.", true, 3200);
      return;
    }
    const entry = currentEntry();
    if (!entry || P.kind !== "video") return;
    let text = "";
    try {
      text = await file.text();
    } catch {
      showToast("Couldn’t read that subtitle file.", true, 3200);
      return;
    }
    if (P.kind !== "video" || currentEntry() !== entry || P.cleaning || !P.subPickerOpen) {
      return;
    }
    const vtt = toWebVtt(text, /\.srt$/i.test(file.name));
    const blob = new Blob([vtt], { type: "text/vtt" });
    const url = URL.createObjectURL(blob);
    P.deviceBlobUrls.push(url);
    const id = `dev:${++P.deviceSubSeq}`;
    const base = String(file.name).replace(/\.[^.]+$/, "");
    addTrackEl(entry, {
      id,
      kind: "device",
      label: truncateLabel(base, 32),
      lang: "und",
      src: url,
    });
    P.caption.mode = id;
    saveCaptionPrefs();
    updateCaptionModes();
    closeSubPicker({ silent: true });
    showToast(`Subtitle added: ${file.name}`);
    wakeOverlay();
  }

  /* ---------------- media events ---------------- */
  function onVideoTimeUpdate() {
    if (P.kind !== "video" || video.hidden || P.cleaning) return;
    updateControls();
    renderCues();
    const entry = currentEntry();
    if (!entry) return;
    const now = Date.now();
    if (now - P.resumeSavedAt < 4000) return;
    P.resumeSavedAt = now;
    saveResume(entry, absTime(), totalDuration(), rootOf(entry));
  }

  function onAudioTimeUpdate() {
    if (P.kind !== "audio" || P.cleaning) return;
    updateControls();
  }

  function onMediaPlayStateChange() {
    updatePlayIcons();
    if (!canSeek()) return;
    const media = currentMedia();
    if (media && media.paused) wakeOverlay();
    // Hide after inactivity whether playing or paused; the hide check keeps
    // the overlay up while the pointer/focus rests on the controls.
    scheduleOverlayHide();
  }

  function onVideoEnded() {
    const entry = currentEntry();
    if (entry) clearResume(entry, rootOf(entry));
    if (P.index < P.list.length - 1) goRelative(1);
    else {
      updateControls();
      wakeOverlay();
    }
  }

  function onAudioEnded() {
    if (P.repeat === "one") {
      if (P.audioConverted && P.streamStart > 0) {
        const entry = currentEntry();
        if (entry) setAudioSource(entry, 0, { autoplay: true });
        return;
      }
      try {
        audio.currentTime = 0;
      } catch {}
      audio.play().catch(() => {});
      return;
    }
    if (!audioStep(1, { auto: true })) {
      showHint("End of playlist", 1800);
      updateControls();
      wakeOverlay();
    }
  }

  function diagnoseConvertFailure(url) {
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          showToast(data?.error || "This video couldn’t be played here. Use Download to save it.", true, 5600);
        } else {
          showToast("This video couldn’t be played here. Use Download to save it.", true, 5600);
        }
        safeCancelBody(res);
      })
      .catch(() => {
        showToast("This video couldn’t be played here. Use Download to save it.", true, 5600);
      });
  }

  function onVideoError() {
    if (P.kind !== "video" || P.cleaning || video.hidden || $("#player").hidden) return;
    if (!video.getAttribute("src")) return;
    const entry = currentEntry();
    if (!entry) return;
    if (!P.converted) {
      // Direct play failed (non-native container, or codec this browser can't
      // decode): try the ffmpeg remux/transcode path once, keeping position.
      const at = Math.max(0, Math.floor(video.currentTime || 0), Math.floor(P.pendingResume || 0));
      P.pendingResume = 0;
      P.forceConvert = true;
      setVideoSource(entry, at, { autoplay: true, resumeAt: at, silent: true });
      showHint("Auto-converting this format · start may take a few seconds", 4200);
      return;
    }
    showHint("Couldn’t play this video", 3200);
    diagnoseConvertFailure(video.currentSrc || video.src);
  }

  function diagnoseAudioConvertFailure(url) {
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          showToast(
            data?.error || "This audio file couldn’t be played here. Use Download to save it.",
            true,
            5200,
          );
        } else {
          showToast("This audio file couldn’t be played here. Use Download to save it.", true, 4200);
        }
        safeCancelBody(res);
      })
      .catch(() => {
        showToast("This audio file couldn’t be played here. Use Download to save it.", true, 4200);
      });
  }

  function onAudioError() {
    if (P.kind !== "audio" || P.cleaning || $("#player").hidden) return;
    if (!audio.getAttribute("src")) return;
    if (!P.audioConverted) {
      // Browser rejected a "native" audio extension (e.g. ALAC in .m4a or a
      // TV browser without FLAC/Opus): retry once through ffmpeg conversion.
      const entry = currentEntry();
      if (!entry) return;
      const at = Math.max(0, Math.floor(audio.currentTime || 0));
      P.audioForceConvert = true;
      setAudioSource(entry, at, { autoplay: true });
      showHint("Converting this audio format…", 3200);
      return;
    }
    if (P.audioConverted) {
      const url = audio.currentSrc || audio.src;
      if (P.audioErrorUrl === url) return;
      P.audioErrorUrl = url;
      showHint("Couldn’t play this audio file", 3000);
      diagnoseAudioConvertFailure(url);
      return;
    }
    showToast("This audio file couldn’t be played here. Use Download to save it.", true, 4200);
  }

  function isConvertedActive() {
    return (P.kind === "video" && P.converted) || (P.kind === "audio" && P.audioConverted);
  }

  /* ---------------- keyboard / remote ---------------- */
  function handleKey(e) {
    if (playerEl.hidden || !P.kind) return false;
    const key = e.key;
    const target = e.target;
    const isButton = Boolean(target?.closest?.("button, a"));
    const isSlider = target?.tagName === "INPUT" && target.type === "range";

    // The subtitle picker owns Escape (close it before menus/player) and all
    // other keys while it is open (typing in its filter must never seek).
    if (P.subPickerOpen) {
      if (key === "Escape") {
        e.preventDefault();
        closeSubPicker();
        wakeOverlay();
        return true;
      }
      if (key === "Tab" && subPickerPanel) {
        // aria-modal dialog: keep Tab cycling inside the picker.
        const focusables = [
          ...subPickerPanel.querySelectorAll(
            'button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((n) => n instanceof HTMLElement && (n.offsetParent !== null || n === document.activeElement));
        if (focusables.length) {
          e.preventDefault();
          const i = focusables.indexOf(document.activeElement);
          const nextIdx = e.shiftKey
            ? i <= 0
              ? focusables.length - 1
              : i - 1
            : i < 0 || i === focusables.length - 1
              ? 0
              : i + 1;
          focusables[nextIdx].focus();
        }
        return true;
      }
      return false;
    }

    if (key === "Escape" || key === "Backspace" || key === "BrowserBack") {
      if (P.locked) {
        // While controls are locked, Back/Escape unlocks instead of leaving.
        e.preventDefault();
        setLocked(false);
        return true;
      }
      if (P.menuOpen !== null) {
        e.preventDefault();
        closeMenu();
        wakeOverlay();
        return true;
      }
      if (P.drawerOpen) {
        e.preventDefault();
        closeDrawer();
        return true;
      }
      e.preventDefault();
      onRequestClose();
      return true;
    }

    if (P.kind === "pdf") return false;
    if (P.kind === "image") {
      if (P.drawerOpen && (key === "ArrowUp" || key === "ArrowDown")) {
        const items = [...drawerList.querySelectorAll("button")];
        if (items.length) {
          e.preventDefault();
          const i = items.indexOf(document.activeElement);
          const next = key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
          items[next].focus();
        }
        return true;
      }
      if (key === "ArrowLeft" || key === "ArrowDown") {
        e.preventDefault();
        goRelative(-1);
        return true;
      }
      if (key === "ArrowRight" || key === "ArrowUp") {
        e.preventDefault();
        goRelative(1);
        return true;
      }
      if (key === "+" || key === "=") {
        e.preventDefault();
        zoomImageBy(IMAGE_ZOOM_STEP);
        return true;
      }
      if (key === "-" || key === "_") {
        e.preventDefault();
        zoomImageBy(1 / IMAGE_ZOOM_STEP);
        return true;
      }
      if (key === "0") {
        e.preventDefault();
        resetImageView();
        return true;
      }
      if (key === "r" || key === "R") {
        e.preventDefault();
        rotateImageView();
        return true;
      }
      if (key === "s" || key === "S") {
        e.preventDefault();
        toggleSlideshow();
        return true;
      }
      if (key === "f" || key === "F") {
        e.preventDefault();
        toggleFullscreen();
        return true;
      }
      return false;
    }

    // Slider arrows/keys stay native / handled by the custom volume slider.
    const onVolSlider = Boolean(target?.closest?.("#ov-volume"));
    if (
      (isSlider || onVolSlider) &&
      ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(key)
    ) {
      return false;
    }

    if (P.menuOpen !== null) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        const items = [...menuEl.querySelectorAll("button:not(:disabled)")];
        if (items.length) {
          e.preventDefault();
          const i = items.indexOf(document.activeElement);
          const next = key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
          items[next].focus();
          return true;
        }
      }
      if (key === "Enter" && isButton) return false;
    }
    if (P.drawerOpen && (key === "ArrowDown" || key === "ArrowUp")) {
      const items = [...drawerList.querySelectorAll("button")];
      if (items.length) {
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        const next = key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[next].focus();
        return true;
      }
    }

    const wake = () => wakeOverlay();

    if (key === " " || key === "k" || key === "K") {
      if (isButton || (key === " " && target?.tagName === "INPUT")) return false;
      e.preventDefault();
      togglePlay();
      wake();
      return true;
    }
    if (key === "Enter" || key === "NumpadEnter") {
      if (isButton) return false;
      e.preventDefault();
      togglePlay();
      wake();
      return true;
    }
    if (key === "ArrowLeft" || key === "j" || key === "J") {
      e.preventDefault();
      if (!(isConvertedActive() && e.repeat)) seekRelative(-10);
      return true;
    }
    if (key === "ArrowRight" || key === "l" || key === "L") {
      e.preventDefault();
      if (!(isConvertedActive() && e.repeat)) seekRelative(10);
      return true;
    }
    if (key === "ArrowUp") {
      e.preventDefault();
      if (P.list.length > 1) goRelative(1);
      wake();
      return true;
    }
    if (key === "ArrowDown") {
      e.preventDefault();
      if (P.list.length > 1) goRelative(-1);
      wake();
      return true;
    }
    if (key === "MediaPlayPause" || key === "MediaPlay" || key === "MediaPause") {
      e.preventDefault();
      togglePlay();
      wake();
      return true;
    }
    if (key === "MediaTrackNext") {
      e.preventDefault();
      goRelative(1);
      wake();
      return true;
    }
    if (key === "MediaTrackPrevious") {
      e.preventDefault();
      goRelative(-1);
      wake();
      return true;
    }
    if (key === "MediaStop") {
      e.preventDefault();
      onRequestClose();
      return true;
    }
    if (/^[0-9]$/.test(key) && !isButton) {
      const total = totalDuration();
      if (total > 0 && !(isConvertedActive() && e.repeat)) {
        e.preventDefault();
        commitSeek((Number(key) / 10) * total);
        wake();
        return true;
      }
    }
    if (key === "f" || key === "F") {
      e.preventDefault();
      toggleFullscreen();
      return true;
    }
    if (key === "m" || key === "M") {
      e.preventDefault();
      toggleMute();
      wake();
      return true;
    }
    if (key === "c" || key === "C") {
      if (P.kind !== "video") return false;
      e.preventDefault();
      P.caption.mode = selectedTrackId() ? "off" : "auto";
      saveCaptionPrefs();
      updateCaptionModes();
      showHint(selectedTrackId() ? "Subtitles on" : "Subtitles off", 1200);
      wake();
      return true;
    }
    if (key === "p" || key === "P") {
      if (P.kind !== "video") return false;
      e.preventDefault();
      togglePip();
      wake();
      return true;
    }
    return false;
  }

  /* ---------------- lifecycle ---------------- */
  function close() {
    const entry = currentEntry();
    if (entry && P.kind === "video" && !video.hidden && !P.cleaning) {
      saveResume(entry, absTime(), totalDuration(), rootOf(entry));
    }
    if (document.fullscreenElement && playerEl.contains(document.fullscreenElement)) {
      document.exitFullscreen().catch(() => {});
    }
    cleanup();
    P.cleaning = false;
    P.kind = null;
    applyKindClass();
    P.list = [];
    P.index = -1;
    P.info = null;
    P.converted = false;
    P.audioConverted = false;
    P.streamStart = 0;
    P.scrubShown = null;
    P.slideshow = false;
    P.subPickerOpen = false;
    document.title = "Firn Theater";
  }

  function isOpen() {
    return !playerEl.hidden;
  }

  function isPlaying() {
    if (playerEl.hidden) return false;
    if (P.kind === "video") return !video.hidden && !video.paused;
    if (P.kind === "audio") return !audio.paused;
    return false;
  }

  /* ---------------- wire up once ---------------- */
  function bind() {
    backBtn.addEventListener("click", () => onRequestClose());
    downloadBtn.addEventListener("click", () => {
      const entry = currentEntry();
      if (entry) onDownload?.(entry);
    });
    episodesBtn.addEventListener("click", toggleDrawer);
    drawerClose.addEventListener("click", closeDrawer);
    footPrev.addEventListener("click", () => goRelative(-1));
    footNext.addEventListener("click", () => goRelative(1));

    video.addEventListener("timeupdate", onVideoTimeUpdate);
    video.addEventListener("play", onMediaPlayStateChange);
    video.addEventListener("pause", onMediaPlayStateChange);
    video.addEventListener("durationchange", () => {
      if (P.kind === "video" && !P.cleaning) updateControls();
    });
    video.addEventListener("seeking", () => {
      if (P.kind !== "video" || !P.converted || video._suppressSeek) return;
      clearTimeout(P.seekTimer);
      P.seekTimer = setTimeout(() => {
        const t = absTime();
        if (t >= 1) commitSeek(t);
      }, 220);
    });
    video.addEventListener("ended", onVideoEnded);
    video.addEventListener("error", onVideoError);
    video.addEventListener("volumechange", updateMuteIcons);
    video.addEventListener("ratechange", () => {
      const r = video.playbackRate;
      if (SPEEDS.includes(r) && r !== P.speed) setSpeed(r);
    });
    video.addEventListener("enterpictureinpicture", updatePipState);
    video.addEventListener("leavepictureinpicture", updatePipState);
    video.textTracks.addEventListener("addtrack", () => {
      for (let i = 0; i < video.textTracks.length; i += 1) bindTextTrackAt(i);
    });

    audio.addEventListener("timeupdate", onAudioTimeUpdate);
    audio.addEventListener("loadedmetadata", () => {
      if (P.kind === "audio" && !P.cleaning) {
        audio.defaultPlaybackRate = P.speed;
        audio.playbackRate = P.speed;
        audio.volume = P.volume;
        audio.muted = P.volume === 0;
        updateMuteIcons();
        updateSub();
        updateControls();
      }
    });
    audio.addEventListener("durationchange", () => {
      if (P.kind === "audio" && !P.cleaning) updateSub();
    });
    audio.addEventListener("play", onMediaPlayStateChange);
    audio.addEventListener("pause", onMediaPlayStateChange);
    audio.addEventListener("ended", onAudioEnded);
    audio.addEventListener("error", onAudioError);
    audio.addEventListener("volumechange", updateMuteIcons);

    centerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePlay();
    });
    btnPlay.addEventListener("click", togglePlay);
    btnBack10.addEventListener("click", () => seekRelative(-10));
    btnFwd10.addEventListener("click", () => seekRelative(10));
    btnPrev.addEventListener("click", () => goRelative(-1));
    btnNext.addEventListener("click", () => goRelative(1));
    btnShuffle.addEventListener("click", () => {
      P.shuffle = !P.shuffle;
      setupAudioOrder();
      updateTransportButtons();
      if (P.drawerOpen) renderDrawer();
      showHint(P.shuffle ? "Shuffle on" : "Shuffle off", 1200);
      wakeOverlay();
    });
    btnRepeat.addEventListener("click", () => {
      P.repeat = REPEATS[(REPEATS.indexOf(P.repeat) + 1) % REPEATS.length];
      updateTransportButtons();
      showHint(`Repeat: ${P.repeat}`, 1200);
      wakeOverlay();
    });
    btnMute.addEventListener("click", toggleMute);
    volumeEl.addEventListener("pointerdown", (e) => {
      if (!canSeek()) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      P.volDragging = true;
      volumeEl.classList.add("is-dragging");
      try {
        volumeEl.setPointerCapture(e.pointerId);
      } catch {}
      volumeFromPointer(e);
      wakeOverlay();
      clearTimeout(P.overlayTimer);
    });
    volumeEl.addEventListener("pointermove", (e) => {
      if (!P.volDragging || !canSeek()) return;
      e.preventDefault();
      e.stopPropagation();
      volumeFromPointer(e);
    });
    const endVolDrag = (e, commit) => {
      if (!P.volDragging) return;
      P.volDragging = false;
      volumeEl.classList.remove("is-dragging");
      try {
        volumeEl.releasePointerCapture(e.pointerId);
      } catch {}
      if (commit && canSeek()) volumeFromPointer(e);
      scheduleOverlayHide();
    };
    volumeEl.addEventListener("pointerup", (e) => {
      e.stopPropagation();
      endVolDrag(e, true);
    });
    volumeEl.addEventListener("pointercancel", (e) => endVolDrag(e, false));
    volumeEl.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!canSeek()) return;
      volumeFromPointer(e);
    });
    volumeEl.addEventListener("keydown", (e) => {
      if (!canSeek()) return;
      const handled = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"];
      if (!handled.includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const media = currentMedia();
      if (!media) return;
      const cur = Math.round((media.muted ? 0 : media.volume) * 100);
      let next = cur;
      if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = cur - 5;
      else if (e.key === "ArrowRight" || e.key === "ArrowUp") next = cur + 5;
      else if (e.key === "PageUp") next = cur + 10;
      else if (e.key === "PageDown") next = cur - 10;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = 100;
      next = clamp(next, 0, 100);
      applyVolume(next / 100);
      showHint(`Volume ${next}%`, 1000);
      wakeOverlay();
    });
    volumeEl.addEventListener(
      "wheel",
      (e) => {
        if (!canSeek()) return;
        e.preventDefault();
        e.stopPropagation();
        const media = currentMedia();
        if (!media) return;
        const cur = media.muted ? 0 : media.volume;
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        applyVolume(Math.round(clamp(cur + delta, 0, 1) * 100) / 100);
        wakeOverlay();
      },
      { passive: false },
    );
    btnSpeed.addEventListener("click", () => openMenu("speed"));
    btnCc.addEventListener("click", () => openMenu("cc"));
    btnAudio.addEventListener("click", () => openMenu("audio"));
    btnQuality.addEventListener("click", () => openMenu("quality"));
    btnPip.addEventListener("click", togglePip);
    btnFullscreen.addEventListener("click", toggleFullscreen);
    lockBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleLock();
    });
    lockBtn?.addEventListener("pointerdown", (e) => e.stopPropagation());
    document.addEventListener("fullscreenchange", updateFullscreenButton);
    document.addEventListener("webkitfullscreenchange", updateFullscreenButton);

    // Image viewer controls + stage gestures.
    image.addEventListener("load", onImageLoad);
    image.addEventListener("error", onImageError);
    imgPrev?.addEventListener("click", () => goRelative(-1));
    imgNext?.addEventListener("click", () => goRelative(1));
    imgZoomOut?.addEventListener("click", () => zoomImageBy(1 / IMAGE_ZOOM_STEP));
    imgZoomIn?.addEventListener("click", () => zoomImageBy(IMAGE_ZOOM_STEP));
    imgZoomLabel?.addEventListener("click", resetImageView);
    imgRotate?.addEventListener("click", rotateImageView);
    imgSlideshow?.addEventListener("click", toggleSlideshow);
    imgFullscreen?.addEventListener("click", toggleFullscreen);
    stage.addEventListener("wheel", onStageWheel, { passive: false });
    stage.addEventListener("pointerdown", onImagePointerDown);
    stage.addEventListener("pointermove", onImagePointerMove);
    stage.addEventListener("pointerup", onImagePointerUp);
    stage.addEventListener("pointercancel", onImagePointerUp);

    // Subtitle picker.
    subPickerClose?.addEventListener("click", () => closeSubPicker());
    subPicker?.querySelector("[data-sub-close]")?.addEventListener("click", () => closeSubPicker());
    subFileInput?.addEventListener("change", () => {
      const file = subFileInput.files?.[0];
      subFileInput.value = "";
      if (file) void handleDeviceSubtitleFile(file);
    });
    subDrop?.addEventListener("dragover", (e) => {
      e.preventDefault();
      subDrop.classList.add("is-dragover");
    });
    subDrop?.addEventListener("dragleave", () => subDrop.classList.remove("is-dragover"));
    subDrop?.addEventListener("drop", (e) => {
      e.preventDefault();
      subDrop.classList.remove("is-dragover");
      const file = e.dataTransfer?.files?.[0];
      if (file) void handleDeviceSubtitleFile(file);
    });
    subFilter?.addEventListener("input", () => {
      P.subFilter = subFilter.value || "";
      renderSubPicker();
    });

    // Menus stay open while clicking inside; outside clicks close them.
    menuEl.addEventListener("pointerdown", (e) => e.stopPropagation());
    stage.addEventListener("pointerdown", (e) => {
      if (P.menuOpen === null) return;
      if (menuEl.contains(e.target)) return;
      // The trigger buttons own their toggle so clicking one again closes it.
      if (e.target.closest("#ov-speed, #ov-cc, #ov-audio, #ov-quality")) return;
      closeMenu();
    });

    // Seek bar: drag to scrub, hover (desktop) for frame previews.
    seek.addEventListener("pointerdown", (e) => {
      if (!canSeek()) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        seek.setPointerCapture(e.pointerId);
      } catch {}
      P.scrubbing = true;
      seek.classList.add("is-scrubbing");
      P.scrubTime = timeFromPointer(e).time;
      updateScrubVisual(P.scrubTime);
      wakeOverlay();
      clearTimeout(P.overlayTimer);
      const mv = timeFromPointer(e);
      if (P.kind === "video") {
        showTipAt(mv.pct, mv.time);
        scheduleScrubFrame(currentEntry(), mv.time);
      }
    });
    seek.addEventListener("pointermove", (e) => {
      if (!canSeek()) return;
      e.stopPropagation();
      onSeekMove(e);
      if (P.kind === "video") wakeOverlay();
    });
    seek.addEventListener("pointerup", (e) => {
      e.stopPropagation();
      endScrub(e, true);
    });
    seek.addEventListener("pointercancel", (e) => endScrub(e, false));
    seek.addEventListener("pointerleave", () => {
      if (!P.scrubbing) hideTip();
    });
    seek.addEventListener("keydown", (e) => {
      if (!canSeek()) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        seekRelative(-5);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        seekRelative(5);
      }
    });

    // Tap the stage: show controls when hidden; when controls are up, tapping
    // the picture hides them again without pausing (only the center / play
    // buttons toggle playback). Tapping the locked screen only shows a hint.
    stage.addEventListener("pointerdown", (e) => {
      if (e.target.closest("#player-ui, #ov-menu, #player-drawer, #player-pdf-viewer, #player-bar, #ov-lock")) return;
      // Remember whether the overlay was already up before this press wakes it.
      P.stageWasVisible = overlayVisible();
    });
    stage.addEventListener("click", (e) => {
      if (P.kind !== "video" && P.kind !== "audio") return;
      if (e.target.closest("#player-ui, #ov-menu, #player-drawer, #player-bar, #ov-lock")) return;
      if (P.menuOpen !== null) {
        closeMenu();
        return;
      }
      if (P.locked) {
        showHint("Controls locked · tap the lock to unlock", 1600);
        return;
      }
      if (!P.stageWasVisible) {
        // First tap on a clean picture: just bring the controls back.
        wakeOverlay();
        return;
      }
      hideOverlayNow();
    });
    stage.addEventListener("dblclick", (e) => {
      if (e.target.closest("#player-ui, #ov-menu, #player-drawer, #image-ui, #sub-picker")) return;
      if (P.kind === "image") {
        e.preventDefault();
        toggleImageZoom();
        return;
      }
      if (P.kind !== "video") return;
      toggleFullscreen();
    });
    const wakeFromPointer = () => {
      if (canSeek()) wakeOverlay();
    };
    playerEl.addEventListener("pointermove", wakeFromPointer, { passive: true });
    playerEl.addEventListener("pointerdown", wakeFromPointer, { passive: true });
    playerEl.addEventListener(
      "wheel",
      () => {
        if (canSeek()) wakeOverlay();
      },
      { passive: true },
    );
    // Leaving the player (pointer or keyboard focus) hides the overlay quickly.
    playerEl.addEventListener("pointerleave", () => {
      if (!canSeek() || P.locked) return;
      if (P.menuOpen !== null || P.drawerOpen || P.scrubbing || P.volDragging) return;
      if (overlayVisible()) scheduleOverlayHide(900);
    });
    playerEl.addEventListener("focusout", () => {
      if (!canSeek() || P.locked) return;
      // Wait a tick: focus may be moving between two controls inside the player.
      setTimeout(() => {
        if (!canSeek() || P.locked || P.cleaning) return;
        if (P.menuOpen !== null || P.drawerOpen || P.scrubbing || P.volDragging) return;
        const active = document.activeElement;
        if (active && playerEl.contains(active) && active !== video && active !== stage) return;
        if (overlayVisible()) scheduleOverlayHide(1200);
      }, 0);
    });
    playerEl.addEventListener("focusin", () => {
      if (canSeek() && !P.locked) wakeOverlay();
    });
    // Leaving the browser window/tab drops hover and focus: hide shortly after.
    window.addEventListener("blur", () => {
      if (!canSeek() || P.locked || P.cleaning) return;
      if (P.menuOpen !== null || P.drawerOpen || P.scrubbing || P.volDragging) return;
      if (overlayVisible()) scheduleOverlayHide(800);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && canSeek() && !P.locked && overlayVisible()) hideOverlayNow();
    });
  }

  function updatePipState() {
    btnPip.classList.toggle("is-active", document.pictureInPictureElement === video);
  }

  bind();

  return {
    open,
    close,
    handleKey,
    isOpen,
    isPlaying,
    /** Save current position (used before locking/logging out). */
    saveNow() {
      const entry = currentEntry();
      if (entry && P.kind === "video" && !video.hidden && !P.cleaning) {
        saveResume(entry, absTime(), totalDuration(), rootOf(entry));
      }
    },
    wake() {
      wakeOverlay();
    },
  };
}
