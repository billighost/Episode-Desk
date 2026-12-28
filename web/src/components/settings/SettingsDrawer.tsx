import React, { memo, useEffect, useRef, useState } from "react";
import {
  Captions,
  Check,
  Copy,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Monitor,
  Moon,
  QrCode,
  RefreshCw,
  Smartphone,
  Sun,
  X,
} from "lucide-react";
import type {
  AnimeVideoQuality,
  AudioTrack,
  DeskPreferences,
  ErrorPolicy,
  TheaterInfo,
} from "../../types/queue";
import { formatBytes } from "../../utils/episodes";
import { syncDesktopTheme } from "../../utils/desktop";
import { FirnSelect, type FirnOption } from "../ui/FirnDropdown";
import { useModalDrawer, useTablistKeys } from "../../hooks/useModalDrawer";
import {
  DEFAULT_SETTINGS,
  appearanceFor,
  appearanceMapFromPreferences,
  applyAppearance,
  isDefaultAppearance,
  normalizeAppearance,
  normalizeSettings,
  normalizeUiStyle,
  settingsFromAppearance,
  type AppearanceConfig,
  type UiAppearanceMap,
  type UiStyle,
} from "../../utils/appearance";

interface SettingsDrawerProps {
  open: boolean;
  preferences: DeskPreferences;
  prefsLoaded: boolean;
  freeDiskBytes?: number | null;
  ffmpegAvailable?: boolean;
  busy: boolean;
  theater?: TheaterInfo | null;
  onToggleTheater?: (enable: boolean) => Promise<TheaterInfo | null>;
  onRotatePin?: () => Promise<TheaterInfo | null>;
  onRevokeTheaterSession?: (id: string) => Promise<TheaterInfo | null>;
  onPickFolder?: () => Promise<string | null>;
  onClose: () => void;
  onSave: (prefs: Partial<DeskPreferences>) => Promise<unknown>;
}

const QUALITIES: AnimeVideoQuality[] = [1080, 720, 480, 360];

const QUALITY_OPTIONS: FirnOption[] = QUALITIES.map((q) => ({
  value: String(q),
  label: `${q}p`,
}));
const AUDIO_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "sub", label: "Subtitled" },
  { value: "dub", label: "English dub" },
];
const FALLBACK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "allow", label: "Allow lower" },
  { value: "exact", label: "Exact only" },
];
const ERROR_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "pause", label: "Pause queue" },
  { value: "continue", label: "Continue" },
];
const NOTIFY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "off", label: "Off" },
  { value: "on", label: "Notify me" },
];
const SPEED_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "0", label: "Unlimited" },
  { value: String(5 * 1024 * 1024), label: "5 MB/s" },
  { value: String(2 * 1024 * 1024), label: "2 MB/s" },
  { value: String(1024 * 1024), label: "1 MB/s" },
];
const ACCEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "off", label: "Off" },
  { value: "balanced", label: "Balanced · 8" },
  { value: "turbo", label: "Turbo · 16" },
];
const AFTER_QUEUE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "none", label: "Stay" },
  { value: "notify", label: "Notify" },
  { value: "sleep", label: "Sleep PC" },
];

let lastSeenFormatter: Intl.DateTimeFormat | null = null;
// Timestamp of the last successful warm request: re-warm on later opens once
// the helper has had time to exit, but avoid re-warming on every re-render.
let pickerWarmedAt = 0;
const PICKER_WARM_TTL_MS = 30_000;

const IDLE_LOCK_OPTIONS = [0, 15, 30, 60] as const;

const THEATER_IDLE_OPTIONS: FirnOption[] = [
  { value: "0", label: "Off" },
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "60", label: "60 min" },
];

function normalizeIdleLock(value: number | undefined): number {
  const n = value ?? 30;
  return (IDLE_LOCK_OPTIONS as readonly number[]).includes(n) ? n : 30;
}

function formatLastSeen(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const diffMs = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  try {
    if (!lastSeenFormatter) {
      lastSeenFormatter = new Intl.DateTimeFormat([], {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return lastSeenFormatter.format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleTimeString();
  }
}

const DEFAULT_SUBTITLE_OPTIONS: FirnOption<string>[] = [
  { value: "en", label: "English", meta: "en" },
  { value: "es", label: "Español", meta: "es" },
  { value: "fr", label: "Français", meta: "fr" },
  { value: "pt", label: "Português", meta: "pt" },
  { value: "de", label: "Deutsch", meta: "de" },
  { value: "it", label: "Italiano", meta: "it" },
  { value: "ar", label: "Arabic", meta: "ar" },
  { value: "hi", label: "हिन्दी", meta: "hi" },
  { value: "id", label: "Indonesian", meta: "id" },
  { value: "ja", label: "日本語", meta: "ja" },
  { value: "zh", label: "中文", meta: "zh" },
  { value: "none", label: "No subtitle", meta: "off" },
];

/** A tiny labelled segmented control so every settings row reads the same. */
const SegRowInner: React.FC<{
  label: string;
  options: Array<{ value: string; label: string }>;
  current: string;
  onChange: (next: string) => void;
}> = ({ label, options, current, onChange }) => {
  const keys = useTablistKeys(
    options.map((o) => o.value),
    current,
    onChange,
  );
  return (
    <div className="settings-field">
      <span className="settings-label" id={`seg-${label.replace(/\s+/g, "-")}`}>
        {label}
      </span>
      <div
        className="seg-control"
        role="group"
        aria-labelledby={`seg-${label.replace(/\s+/g, "-")}`}
        onKeyDown={keys.onKeyDown}
      >
        {options.map((option) => {
          const active = option.value === current;
          return (
            <button
              key={option.value}
              type="button"
              data-tab-value={option.value}
              aria-pressed={active}
              tabIndex={active ? 0 : -1}
              className={active ? "active" : ""}
              onClick={() => onChange(option.value)}
              style={{ flex: 1 }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};

const SegRow = memo(SegRowInner);

const APPEARANCE_STYLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "hybrid", label: "Relic & Glass" },
  { value: "glass", label: "Liquid Glass" },
  { value: "relic", label: "Temple Stone" },
];

const AppearanceSlider: React.FC<{
  id: string;
  label: string;
  value: number;
  onChange: (next: number) => void;
}> = ({ id, label, value, onChange }) => (
  <div className="settings-field appearance-slider-row">
    <label className="appearance-slider-head" htmlFor={id}>
      <span>{label}</span>
      <span className="appearance-slider-val">{Math.round(value)}%</span>
    </label>
    <input
      id={id}
      type="range"
      min={0}
      max={100}
      step={1}
      value={Math.round(value)}
      aria-label={label}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  </div>
);

const SettingsDrawerInner: React.FC<SettingsDrawerProps> = ({
  open,
  preferences,
  prefsLoaded,
  freeDiskBytes = null,
  ffmpegAvailable = false,
  busy,
  theater = null,
  onToggleTheater,
  onRotatePin,
  onRevokeTheaterSession,
  onPickFolder,
  onClose,
  onSave,
}) => {
  const [folder, setFolder] = useState<string>(preferences.folder);
  const [quality, setQuality] = useState<AnimeVideoQuality>(preferences.quality);
  const [audio, setAudio] = useState<AudioTrack>(preferences.audio);
  const [subtitleLang, setSubtitleLang] = useState<string>(
    preferences.subtitleLang || "en",
  );
  const [muxSubtitles, setMuxSubtitles] = useState<boolean>(
    Boolean(preferences.muxSubtitles),
  );
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [onError, setOnError] = useState<ErrorPolicy>(preferences.onError);
  const [speedLimit, setSpeedLimit] = useState<number>(
    preferences.speedLimit ?? 0,
  );
  const [acceleration, setAcceleration] = useState<"off" | "balanced" | "turbo">(
    preferences.acceleration ?? "balanced",
  );
  const [afterQueue, setAfterQueue] = useState<"none" | "notify" | "sleep">(
    preferences.afterQueue ?? "none",
  );
  const [desktopNotifications, setDesktopNotifications] = useState<boolean>(
    Boolean(preferences.desktopNotifications),
  );
  const [localError, setLocalError] = useState<string>("");
  const [theaterAll, setTheaterAll] = useState<boolean>(
    Boolean(preferences.theaterAll),
  );
  const [theaterFolders, setTheaterFolders] = useState<string[]>(
    Array.isArray(preferences.theaterFolders) ? preferences.theaterFolders : [],
  );
  const [copiedTheater, setCopiedTheater] = useState<boolean>(false);
  const [rotatingPin, setRotatingPin] = useState<boolean>(false);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(
    null,
  );
  const [theaterIdleLockMin, setTheaterIdleLockMin] = useState<number>(() =>
    normalizeIdleLock(preferences.theaterIdleLockMin),
  );
  const [pickingFolder, setPickingFolder] = useState<boolean>(false);
  const [theaterBusy, setTheaterBusy] = useState<"on" | "off" | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );

  const panelRef = useModalDrawer(open, onClose);
  // Opening Settings is a strong hint that "Add folder" is next; top up the
  // persistent native picker helper so the dialog appears instantly.
  useEffect(() => {
    if (!open || Date.now() - pickerWarmedAt < PICKER_WARM_TTL_MS) return;
    void fetch("/api/system/picker/warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
      .then((res) => {
        if (res.ok) pickerWarmedAt = Date.now();
      })
      .catch(() => {});
  }, [open]);
  const [theme, setTheme] = useState<"firn" | "nocturne">(currentTheme);
  const themeRef = useRef(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const [appearanceMap, setAppearanceMap] = useState<UiAppearanceMap>(() =>
    appearanceMapFromPreferences(preferences),
  );
  const appearanceMapRef = useRef(appearanceMap);
  useEffect(() => {
    appearanceMapRef.current = appearanceMap;
  }, [appearanceMap]);
  const [appearance, setAppearance] = useState<AppearanceConfig>(() =>
    appearanceFor(
      appearanceMapFromPreferences(preferences),
      currentTheme(),
      normalizeUiStyle(preferences.uiStyle),
    ),
  );
  const appearanceRef = useRef<AppearanceConfig>(appearance);
  useEffect(() => {
    appearanceRef.current = appearance;
  }, [appearance]);
  const chooseTheme = (next: "firn" | "nocturne") => {
    applyTheme(next);
    setTheme(next);
    themeRef.current = next;
    // Each theme keeps its own saved style + slider settings.
    const nextAppearance = appearanceFor(
      appearanceMapRef.current,
      next,
      appearanceRef.current.uiStyle,
    );
    appearanceRef.current = nextAppearance;
    setAppearance(nextAppearance);
    applyAppearance(nextAppearance);
    // Persist on the server too so the Theater can follow the desk's themes.
    scheduleSave({ uiTheme: next });
  };
  const themeKeys = useTablistKeys(["firn", "nocturne"], theme, (next) =>
    chooseTheme(next as "firn" | "nocturne"),
  );

  // Upgrade #37: settings auto-save. The first render after opening only syncs
  // the local draft, so opening the panel never writes to disk on its own.
  const hydratedRef = useRef<boolean>(false);
  const saveTimerRef = useRef<number | undefined>(undefined);
  // Patches merge instead of replacing, so a fast sequence of edits saves
  // everything that changed rather than only the last control touched.
  const pendingPatchRef = useRef<Partial<DeskPreferences>>({});
  // Latest save callback, so a debounce flushed during close/unmount still
  // reaches the current prop rather than a stale closure.
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  const flushPendingSave = () => {
    window.clearTimeout(saveTimerRef.current);
    const pending = pendingPatchRef.current;
    pendingPatchRef.current = {};
    if (!Object.keys(pending).length) return;
    setSaveState("saving");
    void onSaveRef.current(pending).then((res) => {
      setSaveState(res ? "saved" : "error");
    });
  };

  useEffect(() => {
    if (!open) {
      // Closing the drawer within the 420 ms debounce must not drop the edit.
      if (hydratedRef.current) flushPendingSave();
      hydratedRef.current = false;
      setSaveState("idle");
      return;
    }
    if (!prefsLoaded || hydratedRef.current) return;
    hydratedRef.current = true;
    setFolder(preferences.folder);
    setQuality(preferences.quality);
    setAudio(preferences.audio);
    setSubtitleLang(preferences.subtitleLang || "en");
    setMuxSubtitles(Boolean(preferences.muxSubtitles));
    setFallback(preferences.fallback);
    setOnError(preferences.onError);
    setSpeedLimit(preferences.speedLimit ?? 0);
    setAcceleration(preferences.acceleration ?? "balanced");
    setAfterQueue(preferences.afterQueue ?? "none");
    setDesktopNotifications(Boolean(preferences.desktopNotifications));
    setTheaterAll(Boolean(preferences.theaterAll));
    setTheaterFolders(
      Array.isArray(preferences.theaterFolders) ? preferences.theaterFolders : [],
    );
    setTheaterIdleLockMin(
      normalizeIdleLock(preferences.theaterIdleLockMin ?? theater?.idleLockMin),
    );
    const hydratedMap = appearanceMapFromPreferences(preferences);
    const hydratedAppearance = appearanceFor(
      hydratedMap,
      currentTheme(),
      normalizeUiStyle(preferences.uiStyle),
    );
    appearanceMapRef.current = hydratedMap;
    setAppearanceMap(hydratedMap);
    appearanceRef.current = hydratedAppearance;
    setAppearance(hydratedAppearance);
    applyAppearance(hydratedAppearance);
  }, [open, prefsLoaded, preferences]);

  const scheduleSave = (patch: Partial<DeskPreferences>) => {
    if (!hydratedRef.current) return;
    pendingPatchRef.current = { ...pendingPatchRef.current, ...patch };
    window.clearTimeout(saveTimerRef.current);
    setSaveState("saving");
    saveTimerRef.current = window.setTimeout(async () => {
      const merged = pendingPatchRef.current;
      pendingPatchRef.current = {};
      const res = await onSave(merged);
      setSaveState(res ? "saved" : "error");
    }, 420);
  };

  useEffect(
    () => () => {
      window.clearTimeout(saveTimerRef.current);
      const pending = pendingPatchRef.current;
      pendingPatchRef.current = {};
      if (Object.keys(pending).length) void onSaveRef.current(pending);
    },
    [],
  );

  const updateAppearance = (patch: Partial<AppearanceConfig>) => {
    const activeTheme = themeRef.current;
    const prev = appearanceRef.current;
    let next: AppearanceConfig;
    let nextMap = appearanceMapRef.current;
    if (patch.uiStyle && patch.uiStyle !== prev.uiStyle) {
      // Interface style applies across the whole theme; slider settings stay
      // exactly as configured for the active theme.
      next = normalizeAppearance({ ...prev, uiStyle: patch.uiStyle });
    } else {
      const nextSettings = normalizeSettings({
        ...settingsFromAppearance(prev),
        ...patch,
      });
      next = normalizeAppearance({ ...prev, ...nextSettings });
      nextMap = {
        ...appearanceMapRef.current,
        [activeTheme]: nextSettings,
      };
    }
    appearanceMapRef.current = nextMap;
    setAppearanceMap(nextMap);
    appearanceRef.current = next;
    setAppearance(next);
    applyAppearance(next);
    scheduleSave({
      uiStyle: next.uiStyle,
      uiBackdrop: next.uiBackdrop,
      uiGlassFrost: next.uiGlassFrost,
      uiBlobbiness: next.uiBlobbiness,
      uiStoneDepth: next.uiStoneDepth,
      uiTempleCracks: next.uiTempleCracks,
      uiAppearanceMap: nextMap,
    });
  };

  const resetAppearanceLook = () => {
    const activeTheme = themeRef.current;
    const prev = appearanceRef.current;
    const next = normalizeAppearance({
      uiStyle: prev.uiStyle,
      ...DEFAULT_SETTINGS,
    });
    const nextMap: UiAppearanceMap = {
      ...appearanceMapRef.current,
      [activeTheme]: { ...DEFAULT_SETTINGS },
    };
    appearanceMapRef.current = nextMap;
    setAppearanceMap(nextMap);
    appearanceRef.current = next;
    setAppearance(next);
    applyAppearance(next);
    scheduleSave({
      uiStyle: next.uiStyle,
      uiBackdrop: next.uiBackdrop,
      uiGlassFrost: next.uiGlassFrost,
      uiBlobbiness: next.uiBlobbiness,
      uiStoneDepth: next.uiStoneDepth,
      uiTempleCracks: next.uiTempleCracks,
      uiAppearanceMap: nextMap,
    });
  };

  if (!open) return null;

  const normalizedPreview = folder
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\\/]+$/, "");

  const toggleTheaterFromSettings = async () => {
    if (!onToggleTheater || theaterBusy) return;
    const enable = !theater?.active;
    setTheaterBusy(enable ? "on" : "off");
    try {
      await onToggleTheater(enable);
    } finally {
      setTheaterBusy(null);
    }
  };

  const commitFolder = () => {
    const cleaned = folder.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!cleaned) {
      setLocalError("Enter the full path to your Episode Desk folder.");
      return;
    }
    setLocalError("");
    scheduleSave({ folder: cleaned });
  };

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <aside
        className="side-drawer"
        aria-label="Settings"
        role="dialog"
        aria-modal="true"
        data-refract-lens="card"
        data-crack-surface="drawer"
        ref={panelRef as React.RefObject<HTMLElement | null>}
      >
        <div className="drawer-head">
          <h2 className="drawer-title">Settings</h2>
          <div className="drawer-head-actions">
            <span
              className={`settings-save-state ${saveState}`}
              role="status"
              aria-live="polite"
            >
              {saveState === "saving"
                ? "Saving…"
                : saveState === "saved"
                  ? "Saved"
                  : saveState === "error"
                    ? "Could not save"
                    : ""}
            </span>
            <button
              type="button"
              className="icon-act-btn"
              data-elastic="1"
              onClick={onClose}
              aria-label="Close panel"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="drawer-body">
          <div className="settings-field">
            <label className="settings-label" htmlFor="firn-folder-input">
              Episode Desk folder
            </label>
            <div className="range-hollow-input">
              <FolderOpen size={15} />
              <input
                id="firn-folder-input"
                type="text"
                value={folder}
                placeholder="C:\Users\you\Downloads\Episode Desk"
                aria-invalid={localError ? true : undefined}
                aria-describedby={localError ? "firn-folder-error" : undefined}
                onChange={(e) => {
                  setLocalError("");
                  setFolder(e.target.value);
                }}
                onBlur={commitFolder}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitFolder();
                  }
                }}
              />
            </div>
            <div className="settings-meta-row">
              {normalizedPreview && (
                <span
                  className="settings-hint"
                  style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}
                >
                  {normalizedPreview}\&lt;Title&gt;\Video.mp4
                </span>
              )}
              {freeDiskBytes != null && freeDiskBytes > 0 && (
                <span className="disk-free-pill">
                  <HardDrive size={11} />
                  {formatBytes(freeDiskBytes)} free
                </span>
              )}
            </div>
            {localError && (
              <small
                id="firn-folder-error"
                role="alert"
                style={{ fontSize: 11.5, color: "var(--error-ink)" }}
              >
                {localError}
              </small>
            )}
          </div>

          <SegRow
            label="Default resolution"
            current={String(quality)}
            options={QUALITY_OPTIONS}
            onChange={(next) => {
              const q = Number(next) as AnimeVideoQuality;
              setQuality(q);
              scheduleSave({ quality: q });
            }}
          />

          {/* Material system + theme: consolidated, mode-aware controls. */}
          <section className="appearance-section" aria-label="Appearance">
            <div className="appearance-head">
              <h3 className="appearance-title">Appearance</h3>
              <button
                type="button"
                className="appearance-reset-btn"
                disabled={isDefaultAppearance(appearance)}
                onClick={resetAppearanceLook}
              >
                Reset look
              </button>
            </div>

            {/* Upgrade #50: a dark side of the archive. */}
            <div className="settings-field">
              <span className="settings-label" id="seg-theme-label">
                Theme
              </span>
              <div
                className="seg-control"
                role="group"
                aria-labelledby="seg-theme-label"
                onKeyDown={themeKeys.onKeyDown}
              >
                <button
                  type="button"
                  data-tab-value="firn"
                  aria-pressed={theme === "firn"}
                  tabIndex={theme === "firn" ? 0 : -1}
                  className={theme === "firn" ? "active" : ""}
                  onClick={() => chooseTheme("firn")}
                  style={{ flex: 1 }}
                >
                  <Sun size={12} /> Firn
                </button>
                <button
                  type="button"
                  data-tab-value="nocturne"
                  aria-pressed={theme === "nocturne"}
                  tabIndex={theme === "nocturne" ? 0 : -1}
                  className={theme === "nocturne" ? "active" : ""}
                  onClick={() => chooseTheme("nocturne")}
                  style={{ flex: 1 }}
                >
                  <Moon size={12} /> Nocturne
                </button>
              </div>
            </div>

            <SegRow
              label="Interface style"
              current={appearance.uiStyle}
              options={APPEARANCE_STYLE_OPTIONS}
              onChange={(next) =>
                updateAppearance({ uiStyle: next as UiStyle })
              }
            />

            <AppearanceSlider
              id="appearance-backdrop"
              label="Backdrop atmosphere"
              value={appearance.uiBackdrop}
              onChange={(next) => updateAppearance({ uiBackdrop: next })}
            />

            {(appearance.uiStyle === "hybrid" ||
              appearance.uiStyle === "glass") && (
              <>
                <AppearanceSlider
                  id="appearance-glass-frost"
                  label="Glass opacity & frost"
                  value={appearance.uiGlassFrost}
                  onChange={(next) => updateAppearance({ uiGlassFrost: next })}
                />
                <AppearanceSlider
                  id="appearance-blobbiness"
                  label="Elastic blobbiness"
                  value={appearance.uiBlobbiness}
                  onChange={(next) => updateAppearance({ uiBlobbiness: next })}
                />
              </>
            )}

            {(appearance.uiStyle === "hybrid" ||
              appearance.uiStyle === "relic") && (
              <>
                <AppearanceSlider
                  id="appearance-stone-depth"
                  label="Carved ditch depth"
                  value={appearance.uiStoneDepth}
                  onChange={(next) => updateAppearance({ uiStoneDepth: next })}
                />
                <AppearanceSlider
                  id="appearance-temple-cracks"
                  label="Temple cracks & texture"
                  value={appearance.uiTempleCracks}
                  onChange={(next) =>
                    updateAppearance({ uiTempleCracks: next })
                  }
                />
              </>
            )}
          </section>

          <SegRow
            label="Default anime audio"
            current={audio}
            options={AUDIO_OPTIONS}
            onChange={(next) => {
              setAudio(next as AudioTrack);
              scheduleSave({ audio: next as AudioTrack });
            }}
          />

          <div className="settings-field">
            <span className="settings-label">
              Default movies &amp; series subtitle
            </span>
            <FirnSelect
              value={subtitleLang}
              options={DEFAULT_SUBTITLE_OPTIONS}
              onChange={(next) => {
                setSubtitleLang(next);
                scheduleSave({ subtitleLang: next });
              }}
              ariaLabel="Default subtitle language"
              icon={<Captions size={14} />}
              variant="hollow"
              fullWidth
            />
          </div>

          <div className="settings-field">
            <span className="settings-label">Subtitle container</span>
            <div className="seg-control" role="group" aria-label="Subtitle container">
              <button
                type="button"
                className={!muxSubtitles ? "active" : ""}
                onClick={() => {
                  setMuxSubtitles(false);
                  scheduleSave({ muxSubtitles: false });
                }}
                style={{ flex: 1 }}
              >
                Sidecar .srt
              </button>
              <button
                type="button"
                className={muxSubtitles ? "active" : ""}
                onClick={() => {
                  setMuxSubtitles(true);
                  scheduleSave({ muxSubtitles: true });
                }}
                style={{ flex: 1 }}
              >
                Embed in .mkv
              </button>
            </div>
            <span className="settings-hint">
              {ffmpegAvailable
                ? "Lossless ffmpeg -c copy ready for Smart TV & mobile soft-subs."
                : "Sidecar .srt always saved; install ffmpeg in PATH to enable .mkv muxing."}
            </span>
          </div>

          <SegRow
            label="Lower-quality fallback"
            current={fallback ? "allow" : "exact"}
            options={FALLBACK_OPTIONS}
            onChange={(next) => {
              const allow = next === "allow";
              setFallback(allow);
              scheduleSave({ fallback: allow });
            }}
          />

          <SegRow
            label="On episode error"
            current={onError}
            options={ERROR_OPTIONS}
            onChange={(next) => {
              setOnError(next as ErrorPolicy);
              scheduleSave({ onError: next as ErrorPolicy });
            }}
          />

          {/* Upgrade #63: optional desktop OS notifications for verification + batch end. */}
          <SegRow
            label="Desktop notifications"
            current={desktopNotifications ? "on" : "off"}
            options={NOTIFY_OPTIONS}
            onChange={(next) => {
              const on = next === "on";
              setDesktopNotifications(on);
              scheduleSave({ desktopNotifications: on });
              if (on && typeof Notification !== "undefined") {
                void Notification.requestPermission().catch(() => {});
              }
            }}
          />

          {/* Upgrade #81: a bandwidth cap the server honours while streaming. */}
          <SegRow
            label="Bandwidth cap"
            current={String(speedLimit)}
            options={SPEED_OPTIONS}
            onChange={(next) => {
              const n = Number(next);
              setSpeedLimit(n);
              scheduleSave({ speedLimit: n });
            }}
          />

          {/* Download manager: parallel HTTP Range chunk streams. */}
          <SegRow
            label="Download acceleration"
            current={acceleration}
            options={ACCEL_OPTIONS}
            onChange={(next) => {
              const mode = next as "off" | "balanced" | "turbo";
              setAcceleration(mode);
              scheduleSave({ acceleration: mode });
            }}
          />

          {/* Upgrade #82: one power action when the batch drains. */}
          <SegRow
            label="When the queue finishes"
            current={afterQueue}
            options={AFTER_QUEUE_OPTIONS}
            onChange={(next) => {
              const mode = next as "none" | "notify" | "sleep";
              setAfterQueue(mode);
              scheduleSave({ afterQueue: mode });
            }}
          />

          {/* Theater access: one label, one choice — folders or the whole PC. */}
          {onToggleTheater && (
            <div className="settings-field theater-settings">
              <div className="theater-head">
                <span className="settings-label">Wi-Fi theater</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(theater?.active)}
                  aria-label="Wi-Fi theater"
                  className={`theater-power ${theater?.active ? "is-on" : ""} ${
                    theaterBusy ? "is-busy" : ""
                  }`}
                  disabled={Boolean(theaterBusy)}
                  title={
                    theater?.active
                      ? "Turn off Wi-Fi theater"
                      : "Turn on Wi-Fi theater"
                  }
                  onClick={() => void toggleTheaterFromSettings()}
                >
                  <span className="theater-power-label">
                    {theaterBusy === "on"
                      ? "Turning on…"
                      : theaterBusy === "off"
                        ? "Turning off…"
                        : theater?.active
                          ? "On"
                          : "Turn on"}
                  </span>
                  <span className="theater-power-track" aria-hidden="true">
                    <span className="theater-power-thumb">
                      {theaterBusy && <Loader2 size={10} className="peak-spin" />}
                    </span>
                  </span>
                </button>
              </div>
              <span className="settings-label" id="theater-access-label">
                Allow access
              </span>
              <div
                className="seg-control theater-access-seg"
                role="group"
                aria-labelledby="theater-access-label"
              >
                <button
                  type="button"
                  className={!theaterAll ? "active" : ""}
                  aria-pressed={!theaterAll}
                  onClick={() => {
                    if (theaterAll) {
                      setTheaterAll(false);
                      scheduleSave({ theaterAll: false });
                    }
                  }}
                  style={{ flex: 1 }}
                >
                  Folders
                </button>
                <button
                  type="button"
                  className={theaterAll ? "active" : ""}
                  aria-pressed={theaterAll}
                  onClick={() => {
                    if (!theaterAll) {
                      setTheaterAll(true);
                      scheduleSave({ theaterAll: true });
                    }
                  }}
                  style={{ flex: 1 }}
                >
                  Everything on my PC
                </button>
              </div>

              {theater?.active && (
                <div className="theater-live">
                  <span className="theater-url">
                    <Monitor size={12} />
                    <code title={theater.url}>{theater.url}</code>
                  </span>
                  <span className="theater-pin">
                    PIN <strong>{theater.pin}</strong>
                    {onRotatePin && (
                      <button
                        type="button"
                        className="theater-pin-rotate"
                        aria-label="New PIN"
                        title="New PIN"
                        disabled={rotatingPin}
                        onClick={async () => {
                          setRotatingPin(true);
                          try {
                            await onRotatePin();
                          } finally {
                            setRotatingPin(false);
                          }
                        }}
                      >
                        <RefreshCw size={12} />
                      </button>
                    )}
                  </span>
                  {theater.lanUrl && (
                    <button
                      type="button"
                      className="theater-copy-btn"
                      aria-label="Copy theater link"
                      title="Copy link"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(theater.lanUrl || "");
                          setCopiedTheater(true);
                          window.setTimeout(() => setCopiedTheater(false), 1500);
                        } catch {}
                      }}
                    >
                      {copiedTheater ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                  )}
                </div>
              )}

              {theater?.active && (
                <div className="theater-qr">
                  <img
                    key={`${theater.pin || ""}:${theater.lanUrl || ""}`}
                    className="theater-qr-img"
                    src={`/api/theater/qr.svg?pin=${encodeURIComponent(theater.pin || "")}`}
                    alt="Theater pairing QR code"
                    width={132}
                    height={132}
                    onError={(e) => {
                      e.currentTarget.style.visibility = "hidden";
                    }}
                  />
                  <div className="theater-qr-copy">
                    <span className="theater-qr-title">
                      <QrCode size={13} />
                      Scan to open on your phone
                    </span>
                    {theater.lanUrl && (
                      <code className="theater-qr-url" title={theater.lanUrl}>
                        {theater.lanUrl}
                      </code>
                    )}
                  </div>
                </div>
              )}

              {theater?.active && Array.isArray(theater.sessions) && (
                <div className="theater-sessions">
                  <span className="settings-label">Connected devices</span>
                  {theater.sessions.length === 0 ? (
                    <span className="theater-sessions-empty">
                      No devices connected
                    </span>
                  ) : (
                    <ul className="theater-session-list">
                      {theater.sessions.map((session) => {
                        const label = session.device || "Unknown device";
                        const busyRevoke = revokingSessionId === session.id;
                        return (
                          <li key={session.id} className="theater-session-item">
                            <div className="theater-session-main">
                              <span className="theater-session-device">
                                <Smartphone size={12} />
                                <span title={label}>{label}</span>
                              </span>
                              <span className="theater-session-meta">
                                <span title={session.ip}>{session.ip || "—"}</span>
                                <span>{formatLastSeen(session.lastSeenAt)}</span>
                              </span>
                            </div>
                            <button
                              type="button"
                              className="theater-session-revoke"
                              aria-label={`Revoke ${label}`}
                              disabled={Boolean(revokingSessionId) || !onRevokeTheaterSession}
                              onClick={async () => {
                                if (!onRevokeTheaterSession || revokingSessionId) {
                                  return;
                                }
                                setRevokingSessionId(session.id);
                                try {
                                  await onRevokeTheaterSession(session.id);
                                } finally {
                                  setRevokingSessionId(null);
                                }
                              }}
                            >
                              {busyRevoke ? (
                                <Loader2 size={11} className="peak-spin" />
                              ) : (
                                <X size={11} />
                              )}
                              Revoke
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}

              <div className="theater-idle-row">
                <span className="settings-label" id="theater-idle-lock-label">
                  Auto-lock
                </span>
                <div className="theater-idle-select">
                  <FirnSelect
                    value={String(theaterIdleLockMin)}
                    options={THEATER_IDLE_OPTIONS}
                    onChange={(next) => {
                      const value = normalizeIdleLock(Number(next));
                      setTheaterIdleLockMin(value);
                      scheduleSave({ theaterIdleLockMin: value });
                    }}
                    ariaLabel="Auto-lock when idle"
                    variant="compact"
                    align="right"
                  />
                </div>
              </div>

              {!theaterAll && (
                <div className="theater-folders">
                  <ul className="theater-folder-list">
                    <li className="theater-folder-item theater-folder-lib">
                      <FolderOpen size={13} />
                      <span title="Episode Desk library">Episode Desk library</span>
                      <em>Always on</em>
                    </li>
                    {theaterFolders.map((folder) => (
                      <li key={folder} className="theater-folder-item">
                        <FolderOpen size={13} />
                        <span title={folder}>{folder}</span>
                        <button
                          type="button"
                          className="theater-folder-remove"
                          aria-label={`Remove ${folder}`}
                          onClick={() => {
                            const next = theaterFolders.filter((f) => f !== folder);
                            setTheaterFolders(next);
                            scheduleSave({ theaterFolders: next });
                          }}
                        >
                          <X size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <div className="theater-folder-add">
                    <button
                      type="button"
                      className="firn-btn-ghost theater-add-btn"
                      disabled={pickingFolder}
                      onClick={async () => {
                        if (!onPickFolder) return;
                        setPickingFolder(true);
                        try {
                          const picked = await onPickFolder();
                          if (
                            picked &&
                            !theaterFolders.some(
                              (f) => f.toLowerCase() === picked.toLowerCase(),
                            )
                          ) {
                            const next = [...theaterFolders, picked];
                            setTheaterFolders(next);
                            scheduleSave({ theaterFolders: next });
                          }
                        } finally {
                          setPickingFolder(false);
                        }
                      }}
                    >
                      {pickingFolder ? (
                        <Loader2 size={13} className="peak-spin" />
                      ) : (
                        <FolderPlus size={13} />
                      )}
                      {pickingFolder ? "Choosing…" : "Add folder"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          <p className="settings-hint" style={{ marginTop: "auto", paddingTop: 8 }}>
            <Check size={11} /> Changes save as you make them.
          </p>
        </div>
      </aside>
    </>
  );
};

const THEME_KEY = "episode-desk-theme";

function currentTheme(): "firn" | "nocturne" {
  if (typeof window === "undefined") return "firn";
  try {
    return window.localStorage.getItem(THEME_KEY) === "nocturne"
      ? "nocturne"
      : "firn";
  } catch {
    return "firn";
  }
}

export const SettingsDrawer = memo(
  SettingsDrawerInner,
  (prev, next) => !prev.open && !next.open,
);

export function applyTheme(next: "firn" | "nocturne") {
  const root = document.documentElement;
  if (next === "nocturne") root.setAttribute("data-theme", "nocturne");
  else root.removeAttribute("data-theme");
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch {
    /* a blocked storage quota only costs the memory of the choice */
  }
  // The desktop window's native title bar follows the app theme too.
  syncDesktopTheme(next);
}
