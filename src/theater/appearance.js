// Firn Theater — material appearance state and CSS custom-property derivation.
// Plain ES module (no build step). Mirrors web/src/utils/appearance.ts so the
// Theater can wear the same Relic & Glass / Liquid Glass / Temple Stone looks.

export const THEATER_APPEARANCE_KEY = "firn-theater-appearance";
export const THEATER_APPEARANCE_EVENT = "firn-theater:appearance";

export const DEFAULT_APPEARANCE = {
  uiStyle: "hybrid",
  theme: "firn",
  uiBackdrop: 65,
  uiGlassFrost: 35,
  uiBlobbiness: 60,
  uiStoneDepth: 65,
  uiTempleCracks: 55,
};

export const UI_STYLES = ["hybrid", "glass", "relic"];
export const THEMES = ["firn", "nocturne"];

export function clamp0to100(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, n));
}

export function normalizeUiStyle(value) {
  return value === "glass" || value === "relic" || value === "hybrid"
    ? value
    : DEFAULT_APPEARANCE.uiStyle;
}

export function normalizeTheme(value) {
  return value === "nocturne" ? "nocturne" : "firn";
}

export function normalizeAppearance(input) {
  const src = input || {};
  return {
    uiStyle: normalizeUiStyle(src.uiStyle),
    theme: normalizeTheme(src.theme),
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

export function isDefaultAppearance(cfg) {
  return (
    cfg.uiStyle === DEFAULT_APPEARANCE.uiStyle &&
    cfg.theme === DEFAULT_APPEARANCE.theme &&
    cfg.uiBackdrop === DEFAULT_APPEARANCE.uiBackdrop &&
    cfg.uiGlassFrost === DEFAULT_APPEARANCE.uiGlassFrost &&
    cfg.uiBlobbiness === DEFAULT_APPEARANCE.uiBlobbiness &&
    cfg.uiStoneDepth === DEFAULT_APPEARANCE.uiStoneDepth &&
    cfg.uiTempleCracks === DEFAULT_APPEARANCE.uiTempleCracks
  );
}

/** Same macro curves as the desk: 0 Crystal Lens · 35 default · 100 Satin. */
export function deriveAppearance(cfg) {
  const frost = clamp0to100(cfg.uiGlassFrost, DEFAULT_APPEARANCE.uiGlassFrost);
  let tintAlpha;
  let frostBlur;
  let refractScale;
  let dispersion;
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

export function readLocalAppearance() {
  try {
    const raw = window.localStorage.getItem(THEATER_APPEARANCE_KEY);
    if (!raw) return null;
    return normalizeAppearance(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function writeLocalAppearance(cfg) {
  try {
    window.localStorage.setItem(THEATER_APPEARANCE_KEY, JSON.stringify(cfg));
  } catch {}
}

/** Apply <html data-ui-style data-theme> + every derived CSS variable. */
export function applyAppearance(input, { persist = true, silent = false } = {}) {
  const cfg = normalizeAppearance(input);
  const root = document.documentElement;
  const d = deriveAppearance(cfg);
  root.dataset.uiStyle = cfg.uiStyle;
  // Always set data-theme explicitly (including "firn") so the explicit theme
  // tokens outrank the OS `prefers-color-scheme: dark` block in theater.css.
  root.setAttribute("data-theme", cfg.theme);
  // Keep the browser's native form/scrollbar scheme in sync with the chosen theme.
  root.style.colorScheme = cfg.theme === "nocturne" ? "dark" : "light";
  const rgb = cfg.theme === "nocturne" ? "111, 179, 168" : "31, 102, 94";
  root.style.setProperty("--celadon-rgb", rgb);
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
  if (persist) writeLocalAppearance(cfg);
  if (!silent) {
    window.dispatchEvent(
      new CustomEvent(THEATER_APPEARANCE_EVENT, { detail: cfg }),
    );
  }
  return cfg;
}

export function subscribeAppearance(listener) {
  const handler = (event) => listener(normalizeAppearance(event.detail));
  window.addEventListener(THEATER_APPEARANCE_EVENT, handler);
  return () => window.removeEventListener(THEATER_APPEARANCE_EVENT, handler);
}

export function currentAppearance() {
  return normalizeAppearance({
    uiStyle: document.documentElement.dataset.uiStyle,
    theme: document.documentElement.getAttribute("data-theme"),
    ...readLocalAppearance(),
  });
}
