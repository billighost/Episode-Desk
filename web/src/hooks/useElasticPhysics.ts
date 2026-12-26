import { useEffect } from "react";
import {
  deriveAppearance,
  readAppearance,
  subscribeAppearance,
  type AppearanceConfig,
  type DerivedAppearance,
} from "../utils/appearance";

interface ElasticItem {
  el: HTMLElement;
  mult: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  vsx: number;
  vsy: number;
  angle: number;
  dragging: boolean;
  pointerId: number;
  downX: number;
  downY: number;
}

const FORBIDDEN_DRAG = ".ep-tile, .q-row, .q-row[draggable='true'], .q-drag-handle";
const GLASS_ONLY_ELASTIC = ".provider-tab, .season-pill, .genre-pill";

function canElastic(el: HTMLElement, cfg: AppearanceConfig): boolean {
  if (cfg.uiStyle === "relic") return false;
  if (cfg.uiBlobbiness <= 0) return false;
  if (el.matches(FORBIDDEN_DRAG)) return false;
  if (cfg.uiStyle !== "glass" && el.matches(GLASS_ONLY_ELASTIC)) return false;
  if (el.getAttribute("data-elastic") === "0") return false;
  return true;
}

/**
 * Drag-only elastic surface tension + cursor specular sheen.
 *
 * CRITICAL UX RULE: hovering NEVER translates or attracts an element. Only an
 * active pointerdown + drag stretches the surface; releasing always springs
 * back to exact rest and clears the inline transform.
 */
export function useElasticPhysics(): void {
  useEffect(() => {
    let cfg = readAppearance();
    let derived: DerivedAppearance = deriveAppearance(cfg);
    const reducedQuery = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    );
    let reduced = reducedQuery.matches;

    const items = new Map<HTMLElement, ElasticItem>();
    let currentDrag: ElasticItem | null = null;
    let rafId = 0;
    let lastTs = 0;

    const updateSheen = (el: HTMLElement, e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      const lx = ((e.clientX - rect.left) / rect.width) * 100;
      const ly = ((e.clientY - rect.top) / rect.height) * 100;
      el.style.setProperty("--mx", `${lx.toFixed(1)}%`);
      el.style.setProperty("--my", `${ly.toFixed(1)}%`);
    };

    const resetItem = (item: ElasticItem) => {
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
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const getItem = (el: HTMLElement): ElasticItem => {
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

    const tick = (now: number) => {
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

      if (anyMoving) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    const startLoop = () => {
      if (rafId) return;
      lastTs = performance.now();
      rafId = window.requestAnimationFrame(tick);
    };

    const releaseItem = (item: ElasticItem) => {
      if (!item.dragging) return;
      item.dragging = false;
      item.tx = 0;
      item.ty = 0;
      if (currentDrag === item) currentDrag = null;
      startLoop();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (reduced || !canElasticDocument()) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== "function") return;
      if (target.closest("input, textarea, select, [role='slider']")) return;
      const el = target.closest<HTMLElement>("[data-elastic]");
      if (!el || el.hasAttribute("disabled")) return;
      if (!canElastic(el, cfg)) return;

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
        // Subtle tactile press squish impulse; no positional hover pull ever.
        item.vsx += 1.6 * gain;
        item.vsy -= 1.5 * gain;
      }
      startLoop();
    };

    const canElasticDocument = () => {
      if (reduced || cfg.uiStyle === "relic" || cfg.uiBlobbiness <= 0) {
        return false;
      }
      return true;
    };

    const onPointerMove = (e: PointerEvent) => {
      // Specular sheen tracking only — never translate or pull on hover.
      const target = e.target as Element | null;
      if (target && typeof target.closest === "function") {
        const sheenEl = target.closest<HTMLElement>(
          "[data-elastic], [data-refract-lens]",
        );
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

    const onPointerUp = (e: PointerEvent) => {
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
      if (!canElasticDocument()) resetAll();
    });

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("blur", onBlur);
    reducedQuery.addEventListener?.("change", onReducedChange);

    return () => {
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
    };
  }, []);
}
