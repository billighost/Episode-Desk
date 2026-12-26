import type {
  DeskPreferences,
  StyleAppearanceSettings,
  UiAppearanceMap,
  UiStyle,
  UiTheme,
} from "../types/queue";

export type { UiStyle, UiTheme, StyleAppearanceSettings, UiAppearanceMap };

export interface AppearanceConfig {
  uiStyle: UiStyle;
  uiBackdrop: number;
  uiGlassFrost: number;
  uiBlobbiness: number;
  uiStoneDepth: number;
  uiTempleCracks: number;
}

export interface DerivedAppearance {
  refractScale: number;
  dispersion: number;
  frostBlur: number;
  tintAlpha: number;
  specularIntensity: number;
  causticIntensity: number;
  elasticGain: number;
  springStiffness: number;
  springDamping: number;
  ditchDepth: number;
  ditchMoat: number;
  capSkirt: number;
  crackDensity: number;
  crackRelief: number;
  stoneGrain: number;
  mossVein: number;
  backdropAtmo: number;
}

export const DEFAULT_APPEARANCE: AppearanceConfig = {
  uiStyle: "hybrid",
  uiBackdrop: 65,
  uiGlassFrost: 35,
  uiBlobbiness: 60,
  uiStoneDepth: 65,
  uiTempleCracks: 55,
};

export const APPEARANCE_THEMES: UiTheme[] = ["firn", "nocturne"];
export const APPEARANCE_STYLES: UiStyle[] = ["hybrid", "glass", "relic"];

export const DEFAULT_SETTINGS: StyleAppearanceSettings = {
  uiBackdrop: DEFAULT_APPEARANCE.uiBackdrop,
  uiGlassFrost: DEFAULT_APPEARANCE.uiGlassFrost,
  uiBlobbiness: DEFAULT_APPEARANCE.uiBlobbiness,
  uiStoneDepth: DEFAULT_APPEARANCE.uiStoneDepth,
  uiTempleCracks: DEFAULT_APPEARANCE.uiTempleCracks,
};

export function settingsFromAppearance(
  cfg: Partial<AppearanceConfig> | null | undefined,
): StyleAppearanceSettings {
  return {
    uiBackdrop: clamp0to100(cfg?.uiBackdrop, DEFAULT_SETTINGS.uiBackdrop),
    uiGlassFrost: clamp0to100(cfg?.uiGlassFrost, DEFAULT_SETTINGS.uiGlassFrost),
    uiBlobbiness: clamp0to100(cfg?.uiBlobbiness, DEFAULT_SETTINGS.uiBlobbiness),
    uiStoneDepth: clamp0to100(cfg?.uiStoneDepth, DEFAULT_SETTINGS.uiStoneDepth),
    uiTempleCracks: clamp0to100(
      cfg?.uiTempleCracks,
      DEFAULT_SETTINGS.uiTempleCracks,
    ),
  };
}

export function normalizeSettings(
  input: Partial<StyleAppearanceSettings> | null | undefined,
  fallback: StyleAppearanceSettings = DEFAULT_SETTINGS,
): StyleAppearanceSettings {
  const fb = settingsFromAppearance(fallback);
  return {
    uiBackdrop: clamp0to100(input?.uiBackdrop, fb.uiBackdrop),
    uiGlassFrost: clamp0to100(input?.uiGlassFrost, fb.uiGlassFrost),
    uiBlobbiness: clamp0to100(input?.uiBlobbiness, fb.uiBlobbiness),
    uiStoneDepth: clamp0to100(input?.uiStoneDepth, fb.uiStoneDepth),
    uiTempleCracks: clamp0to100(input?.uiTempleCracks, fb.uiTempleCracks),
  };
}

export function defaultAppearanceMap(
  seed: StyleAppearanceSettings = DEFAULT_SETTINGS,
): UiAppearanceMap {
  const base = normalizeSettings(seed);
  return {
    firn: { ...base },
    nocturne: { ...base },
  };
}

export function normalizeAppearanceMap(
  input: Partial<Record<UiTheme, Partial<StyleAppearanceSettings>>> | null | undefined,
  seed: StyleAppearanceSettings = DEFAULT_SETTINGS,
): UiAppearanceMap {
  const base = normalizeSettings(seed);
  return {
    firn: normalizeSettings(input?.firn, base),
    nocturne: normalizeSettings(input?.nocturne, base),
  };
}

/** Resolve the concrete appearance for a theme + interface style. */
export function appearanceFor(
  map: UiAppearanceMap,
  theme: UiTheme,
  style: UiStyle,
): AppearanceConfig {
  const settings = map[theme] ?? map.firn ?? DEFAULT_SETTINGS;
  return normalizeAppearance({ uiStyle: style, ...settings });
}

export function appearanceMapFromPreferences(
  prefs: Partial<DeskPreferences> | null | undefined,
): UiAppearanceMap {
  const seed = settingsFromAppearance(prefs);
  return normalizeAppearanceMap(
    prefs?.uiAppearanceMap as Parameters<typeof normalizeAppearanceMap>[0],
    seed,
  );
}

export const APPEARANCE_STORAGE_KEY = "episode-desk-appearance";
export const APPEARANCE_EVENT = "epdesk:appearance";

export const UI_STYLES: UiStyle[] = ["hybrid", "glass", "relic"];

export function clamp0to100(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, n));
}

export function normalizeUiStyle(value: unknown): UiStyle {
  return value === "glass" || value === "relic" || value === "hybrid"
    ? value
    : DEFAULT_APPEARANCE.uiStyle;
}

export function normalizeAppearance(
  input?: Partial<AppearanceConfig> | null,
): AppearanceConfig {
  const src = input || {};
  return {
    uiStyle: normalizeUiStyle(src.uiStyle),
    uiBackdrop: clamp0to100(src.uiBackdrop, DEFAULT_APPEARANCE.uiBackdrop),
    uiGlassFrost: clamp0to100(src.uiGlassFrost, DEFAULT_APPEARANCE.uiGlassFrost),
    uiBlobbiness: clamp0to100(src.uiBlobbiness, DEFAULT_APPEARANCE.uiBlobbiness),
    uiStoneDepth: clamp0to100(src.uiStoneDepth, DEFAULT_APPEARANCE.uiStoneDepth),
    uiTempleCracks: clamp0to100(
      src.uiTempleCracks,
      DEFAULT_APPEARANCE.uiTempleCracks,
    ),
  };
}

export function appearanceFromPreferences(
  prefs: Partial<DeskPreferences> | null | undefined,
): AppearanceConfig {
  const map = appearanceMapFromPreferences(prefs);
  const theme: UiTheme = prefs?.uiTheme === "nocturne" ? "nocturne" : "firn";
  const style: UiStyle = normalizeUiStyle(prefs?.uiStyle);
  return appearanceFor(map, theme, style);
}

export function isDefaultAppearance(cfg: AppearanceConfig): boolean {
  return (
    cfg.uiStyle === DEFAULT_APPEARANCE.uiStyle &&
    cfg.uiBackdrop === DEFAULT_APPEARANCE.uiBackdrop &&
    cfg.uiGlassFrost === DEFAULT_APPEARANCE.uiGlassFrost &&
    cfg.uiBlobbiness === DEFAULT_APPEARANCE.uiBlobbiness &&
    cfg.uiStoneDepth === DEFAULT_APPEARANCE.uiStoneDepth &&
    cfg.uiTempleCracks === DEFAULT_APPEARANCE.uiTempleCracks
  );
}

/**
 * Single source of truth for how the consolidated sliders translate into the
 * optical, elastic and carved-stone parameters consumed by CSS and JS engines.
 */
export function deriveAppearance(cfg: AppearanceConfig): DerivedAppearance {
  const frost = clamp0to100(cfg.uiGlassFrost, DEFAULT_APPEARANCE.uiGlassFrost);
  // Piecewise curve anchored at the spec anchors: 0 = Crystal Lens,
  // 35 = balanced default, 100 = Frosted Satin.
  let tintAlpha: number;
  let frostBlur: number;
  let refractScale: number;
  let dispersion: number;
  if (frost <= 35) {
    const t = frost / 35;
    tintAlpha = 0.1 + (0.18 - 0.1) * t;
    frostBlur = 1.5 + (3.5 - 1.5) * t;
    refractScale = 36 + (28 - 36) * t;
    dispersion = 7.5 + (5.5 - 7.5) * t;
  } else {
    const t = (frost - 35) / 65;
    tintAlpha = 0.18 + (0.52 - 0.18) * t;
    frostBlur = 3.5 + (14 - 3.5) * t;
    refractScale = 28 + (14 - 28) * t;
    dispersion = 5.5 + (2 - 5.5) * t;
  }

  const blob = clamp0to100(cfg.uiBlobbiness, DEFAULT_APPEARANCE.uiBlobbiness);
  const stone = clamp0to100(cfg.uiStoneDepth, DEFAULT_APPEARANCE.uiStoneDepth);
  const cracks = clamp0to100(
    cfg.uiTempleCracks,
    DEFAULT_APPEARANCE.uiTempleCracks,
  );
  const backdrop = clamp0to100(cfg.uiBackdrop, DEFAULT_APPEARANCE.uiBackdrop);

  return {
    refractScale,
    dispersion,
    frostBlur,
    tintAlpha,
    specularIntensity: 0.92,
    causticIntensity: 0.6,
    elasticGain: blob / 100,
    springStiffness: 230 - (blob - 60) * 0.6,
    springDamping: 15 + (60 - blob) * 0.07,
    ditchDepth: 2 + (stone / 100) * 10,
    ditchMoat: 3 + (stone / 100) * 5,
    capSkirt: 2 + (stone / 100) * 5,
    crackDensity: cracks / 100,
    crackRelief: cracks / 100,
    stoneGrain: cracks / 100,
    mossVein: cracks / 100,
    backdropAtmo: backdrop / 100,
  };
}

export function readAppearance(): AppearanceConfig {
  if (typeof window === "undefined") return { ...DEFAULT_APPEARANCE };
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_APPEARANCE };
    return normalizeAppearance(JSON.parse(raw) as Partial<AppearanceConfig>);
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

/**
 * Applies the material system synchronously to <html> (zero-FOUC boot) and
 * broadcasts the normalized config so imperative engines can update live.
 */
export function applyAppearance(
  input?: Partial<AppearanceConfig> | null,
  options: { persist?: boolean; silent?: boolean } = {},
): AppearanceConfig {
  const cfg = normalizeAppearance(input);
  if (typeof document === "undefined") return cfg;
  const root = document.documentElement;
  const d = deriveAppearance(cfg);

  root.dataset.uiStyle = cfg.uiStyle;
  root.style.setProperty("--refract-scale", d.refractScale.toFixed(2));
  root.style.setProperty("--dispersion", d.dispersion.toFixed(2));
  root.style.setProperty("--frost-blur", `${d.frostBlur.toFixed(2)}px`);
  root.style.setProperty("--glass-tint-alpha", d.tintAlpha.toFixed(3));
  root.style.setProperty("--specular-intensity", d.specularIntensity.toFixed(2));
  root.style.setProperty("--caustic-intensity", d.causticIntensity.toFixed(2));
  root.style.setProperty("--elastic-gain", d.elasticGain.toFixed(2));
  root.style.setProperty("--spring-stiffness", d.springStiffness.toFixed(1));
  root.style.setProperty("--spring-damping", d.springDamping.toFixed(1));
  root.style.setProperty("--ditch-depth", `${d.ditchDepth.toFixed(2)}px`);
  root.style.setProperty("--ditch-moat", `${d.ditchMoat.toFixed(2)}px`);
  root.style.setProperty("--cap-skirt", `${d.capSkirt.toFixed(2)}px`);
  root.style.setProperty("--crack-density", d.crackDensity.toFixed(3));
  root.style.setProperty("--crack-relief", d.crackRelief.toFixed(3));
  root.style.setProperty("--stone-grain", d.stoneGrain.toFixed(3));
  root.style.setProperty("--moss-vein", d.mossVein.toFixed(3));
  root.style.setProperty("--backdrop-atmo", d.backdropAtmo.toFixed(3));

  if (options.persist !== false) {
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      /* blocked storage only loses the local mirror, server prefs still save */
    }
  }
  if (!options.silent && typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<AppearanceConfig>(APPEARANCE_EVENT, { detail: cfg }),
    );
  }
  return cfg;
}

export function subscribeAppearance(
  listener: (cfg: AppearanceConfig) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<AppearanceConfig>).detail;
    listener(normalizeAppearance(detail));
  };
  window.addEventListener(APPEARANCE_EVENT, handler);
  return () => window.removeEventListener(APPEARANCE_EVENT, handler);
}
