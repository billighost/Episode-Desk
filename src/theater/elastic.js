// Firn Theater — drag-only elastic surface tension + cursor specular sheen.
// Port of the desk's useElasticPhysics hook. Hover NEVER translates an
// element; only pointerdown + drag stretches it, and release springs home.

import {
  deriveAppearance,
  normalizeAppearance,
  readLocalAppearance,
  subscribeAppearance,
} from "./appearance.js";

const FORBIDDEN_DRAG = ".folder-tile, .file-tile, .ctx-menu, .ov-seek, .ov-volume";
const GLASS_ONLY_ELASTIC = ".smart-chip, .root-chip, .search-kind";

function canElasticElement(el, cfg) {
  if (cfg.uiStyle === "relic") return false;
  if (cfg.uiBlobbiness <= 0) return false;
  if (el.matches(FORBIDDEN_DRAG)) return false;
  if (cfg.uiStyle !== "glass" && el.matches(GLASS_ONLY_ELASTIC)) return false;
  if (el.getAttribute("data-elastic") === "0") return false;
  return true;
}

export function createElasticPhysics() {
  let cfg = normalizeAppearance(readLocalAppearance() || {});
  let derived = deriveAppearance(cfg);
  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = reducedQuery.matches;
  const items = new Map();
  let currentDrag = null;
  let rafId = 0;
  let lastTs = 0;

  const updateSheen = (el, e) => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const lx = ((e.clientX - rect.left) / rect.width) * 100;
    const ly = ((e.clientY - rect.top) / rect.height) * 100;
    el.style.setProperty("--mx", `${lx.toFixed(1)}%`);
    el.style.setProperty("--my", `${ly.toFixed(1)}%`);
  };

  const resetItem = (item) => {
    item.dragging = false;
    item.tx = 0;
    item.ty = 0;
    item.x = 0;
    item.y = 0;
    item.vx = 0;
    item.vy = 0;
    item.sx = 1;
    item.sy = 1;
    item.vsx = 0;
    item.vsy = 0;
    item.angle = 0;
    if (item.el.style.transform) item.el.style.transform = "";
  };

  const resetAll = () => {
    currentDrag = null;
    items.forEach(resetItem);
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const getItem = (el) => {
    let item = items.get(el);
    if (!item) {
      const parsed = parseFloat(el.getAttribute("data-elastic") || "1");
      item = {
        el,
        mult: Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        tx: 0,
        ty: 0,
        sx: 1,
        sy: 1,
        vsx: 0,
        vsy: 0,
        angle: 0,
        dragging: false,
        pointerId: -1,
        downX: 0,
        downY: 0,
      };
      items.set(el, item);
    }
    return item;
  };

  const tick = (now) => {
    rafId = 0;
    if (reduced || cfg.uiStyle === "relic" || derived.elasticGain <= 0) {
      resetAll();
      return;
    }
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const k = derived.springStiffness;
    const c = derived.springDamping;
    const stretchFactor = derived.elasticGain;
    let anyMoving = false;

    items.forEach((item) => {
      const ax = k * (item.tx - item.x) - c * item.vx;
      const ay = k * (item.ty - item.y) - c * item.vy;
      item.vx += ax * dt;
      item.vy += ay * dt;
      item.x += item.vx * dt;
      item.y += item.vy * dt;

      const dispMag = Math.hypot(item.x, item.y);
      const targetElong =
        1 + Math.min(0.28, (dispMag / 95) * stretchFactor * item.mult);
      const targetSquish = 1 / Math.pow(targetElong, 0.65);
      const asx = k * 1.15 * (targetElong - item.sx) - c * 1.05 * item.vsx;
      const asy = k * 1.15 * (targetSquish - item.sy) - c * 1.05 * item.vsy;
      item.vsx += asx * dt;
      item.vsy += asy * dt;
      item.sx += item.vsx * dt;
      item.sy += item.vsy * dt;

      const stillMoving =
        item.dragging ||
        Math.abs(item.tx) > 0.05 ||
        Math.abs(item.ty) > 0.05 ||
        Math.hypot(item.x, item.y) > 0.45 ||
        Math.hypot(item.vx, item.vy) > 3.2 ||
        Math.abs(item.sx - 1) > 0.008 ||
        Math.abs(item.sy - 1) > 0.008;

      if (stillMoving) {
        anyMoving = true;
        const deg = (item.angle * 180) / Math.PI;
        item.el.style.transform = `translate3d(${item.x.toFixed(
          2,
        )}px, ${item.y.toFixed(2)}px, 0) rotate(${deg.toFixed(
          1,
        )}deg) scale(${item.sx.toFixed(3)}, ${item.sy.toFixed(
          3,
        )}) rotate(${(-deg).toFixed(1)}deg)`;
      } else {
        item.x = 0;
        item.y = 0;
        item.vx = 0;
        item.vy = 0;
        item.sx = 1;
        item.sy = 1;
        item.vsx = 0;
        item.vsy = 0;
        item.tx = 0;
        item.ty = 0;
        if (item.el.style.transform) item.el.style.transform = "";
      }
    });

    if (anyMoving) rafId = requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (rafId) return;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  };

  const releaseItem = (item) => {
    if (!item.dragging) return;
    item.dragging = false;
    item.tx = 0;
    item.ty = 0;
    if (currentDrag === item) currentDrag = null;
    startLoop();
  };

  const canElasticNow = () =>
    !reduced && cfg.uiStyle !== "relic" && cfg.uiBlobbiness > 0;

  const onPointerDown = (e) => {
    if (!canElasticNow()) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const target = e.target;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest("input, textarea, select, [role='slider']")) return;
    const el = target.closest("[data-elastic]");
    if (!el || el.disabled) return;
    if (!canElasticElement(el, cfg)) return;
    const item = getItem(el);
    if (currentDrag && currentDrag !== item) releaseItem(currentDrag);
    item.dragging = true;
    item.pointerId = e.pointerId;
    item.downX = e.clientX;
    item.downY = e.clientY;
    item.tx = 0;
    item.ty = 0;
    item.angle = 0;
    currentDrag = item;
    updateSheen(el, e);
    const gain = derived.elasticGain * item.mult;
    if (gain > 0.01) {
      item.vsx += 1.6 * gain;
      item.vsy -= 1.5 * gain;
    }
    startLoop();
  };

  const onPointerMove = (e) => {
    const target = e.target;
    if (target && typeof target.closest === "function") {
      const sheenEl = target.closest("[data-elastic], [data-refract-lens]");
      if (sheenEl) updateSheen(sheenEl, e);
    }
    if (!currentDrag || !currentDrag.dragging) return;
    if (e.pointerId !== currentDrag.pointerId) return;
    const item = currentDrag;
    updateSheen(item.el, e);
    const gain = derived.elasticGain * item.mult;
    if (gain <= 0.01) {
      item.tx = 0;
      item.ty = 0;
      return;
    }
    const rawDx = e.clientX - item.downX;
    const rawDy = e.clientY - item.downY;
    const dist = Math.hypot(rawDx, rawDy);
    const maxPull = 30 * gain;
    const softDist = Math.tanh(dist / Math.max(1, maxPull * 1.45)) * maxPull;
    const ang = Math.atan2(rawDy, rawDx);
    item.tx = Math.cos(ang) * softDist;
    item.ty = Math.sin(ang) * softDist;
    item.angle = ang;
    startLoop();
  };

  const onPointerUp = (e) => {
    if (!currentDrag) return;
    if (e.pointerId !== currentDrag.pointerId && e.type !== "pointercancel") {
      return;
    }
    releaseItem(currentDrag);
  };

  const onBlur = () => {
    if (currentDrag) releaseItem(currentDrag);
  };

  const onReducedChange = () => {
    reduced = reducedQuery.matches;
    if (reduced) resetAll();
  };

  const unsubscribe = subscribeAppearance((next) => {
    cfg = next;
    derived = deriveAppearance(cfg);
    if (!canElasticNow()) resetAll();
  });

  window.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerUp, true);
  window.addEventListener("blur", onBlur);
  reducedQuery.addEventListener?.("change", onReducedChange);

  return {
    destroy() {
      unsubscribe();
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("blur", onBlur);
      reducedQuery.removeEventListener?.("change", onReducedChange);
      resetAll();
      items.forEach((item) => {
        item.el.style.transform = "";
      });
      items.clear();
    },
  };
}
