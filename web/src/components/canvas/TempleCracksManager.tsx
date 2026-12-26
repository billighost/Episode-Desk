import React, { useEffect } from "react";
import {
  readAppearance,
  subscribeAppearance,
  type AppearanceConfig,
} from "../../utils/appearance";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GLASS_IN_HYBRID =
  ".side-drawer, .selection-dock, .shortcut-sheet, .theater-nav-pop, .firn-dropdown-menu, .theater-modal, .firn-navbar";

interface SurfaceLayers {
  svg: SVGSVGElement;
}

function ensureLayers(container: HTMLElement): SurfaceLayers {
  let svg = container.querySelector<SVGSVGElement>(
    ":scope > svg.epdesk-crack-layer",
  );
  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "epdesk-crack-layer");
    svg.setAttribute("aria-hidden", "true");
    container.appendChild(svg);
  }
  return { svg };
}

function hideLayers(layers: SurfaceLayers): void {
  layers.svg.innerHTML = "";
  layers.svg.style.display = "none";
}

function renderSurfaceCracks(
  container: HTMLElement,
  seed: number,
  cfg: AppearanceConfig,
): void {
  const layers = ensureLayers(container);
  const density = Math.max(0, Math.min(1, cfg.uiTempleCracks / 100));

  if (
    cfg.uiStyle === "glass" ||
    density <= 0.01 ||
    (cfg.uiStyle === "hybrid" && container.matches(GLASS_IN_HYBRID))
  ) {
    hideLayers(layers);
    return;
  }

  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w < 20 || h < 20) {
    hideLayers(layers);
    return;
  }

  layers.svg.style.display = "";
  layers.svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

  const kind = container.getAttribute("data-crack-surface") || "plaque";
  const rng = mulberry32(seed);
  const baseCount =
    kind === "monolith" ? 9 : kind === "drawer" ? 6 : kind === "lintel" ? 5 : 4;
  const numMainCracks = Math.max(1, Math.round(baseCount * density * 1.35));

  // Fixed warm daylight angle (132deg) for deterministic chisel lip direction.
  const rad = ((132 - 90) * Math.PI) / 180;
  const reliefScale = density * 1.45;
  const lipDx = (Math.cos(rad) * reliefScale).toFixed(2);
  const lipDy = (Math.sin(rad) * reliefScale).toFixed(2);

  const primaryPaths: string[] = [];
  const hairlinePaths: string[] = [];
  const chips: string[] = [];

  function traceCrack(
    startX: number,
    startY: number,
    angle: number,
    length: number,
    steps: number,
    isSecondary: boolean,
  ) {
    let x = startX;
    let y = startY;
    let curAng = angle;
    let d = `M ${x.toFixed(1)} ${y.toFixed(1)}`;
    const segLen = length / steps;

    for (let i = 0; i < steps; i++) {
      curAng += (rng() - 0.5) * (isSecondary ? 0.78 : 0.62);
      x += Math.cos(curAng) * segLen * (0.65 + rng() * 0.7);
      y += Math.sin(curAng) * segLen * (0.65 + rng() * 0.7);
      d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;

      if (!isSecondary && i > 0 && i < steps - 1 && rng() < 0.24 * density) {
        const rChip = 2.2 + rng() * 3.6;
        const p1 = `${(x + Math.cos(curAng + 1.2) * rChip).toFixed(1)},${(
          y +
          Math.sin(curAng + 1.2) * rChip
        ).toFixed(1)}`;
        const p2 = `${(x + Math.cos(curAng - 1.1) * rChip * 1.2).toFixed(1)},${(
          y +
          Math.sin(curAng - 1.1) * rChip * 1.2
        ).toFixed(1)}`;
        const p3 = `${(x - Math.cos(curAng) * rChip * 0.9).toFixed(1)},${(
          y -
          Math.sin(curAng) * rChip * 0.9
        ).toFixed(1)}`;
        chips.push(
          `<polygon points="${p1} ${p2} ${p3}" fill="var(--crack-chip)" />`,
        );
      }

      if (!isSecondary && i >= 1 && rng() < 0.42 * density) {
        const forkSign = rng() < 0.5 ? 1 : -1;
        const forkAng = curAng + forkSign * (0.48 + rng() * 0.52);
        traceCrack(
          x,
          y,
          forkAng,
          length * (0.32 + rng() * 0.28),
          Math.max(3, Math.round(steps * 0.55)),
          true,
        );
      }
    }

    if (isSecondary) hairlinePaths.push(d);
    else primaryPaths.push(d);
  }

  for (let c = 0; c < numMainCracks; c++) {
    const edge = Math.floor(rng() * 4);
    let sx = 0;
    let sy = 0;
    let ang = 0;
    if (edge === 0) {
      sx = rng() * w;
      sy = 0;
      ang = Math.PI / 2 + (rng() - 0.5) * 0.9;
    } else if (edge === 1) {
      sx = w;
      sy = rng() * h;
      ang = Math.PI + (rng() - 0.5) * 0.9;
    } else if (edge === 2) {
      sx = rng() * w;
      sy = h;
      ang = -Math.PI / 2 + (rng() - 0.5) * 0.9;
    } else {
      sx = 0;
      sy = rng() * h;
      ang = (rng() - 0.5) * 0.9;
    }
    const reach = Math.min(w, h) * (0.28 + rng() * 0.48 * density);
    traceCrack(sx, sy, ang, reach, 6 + Math.floor(rng() * 5), false);
  }

  const mossAlpha = density * 0.85;
  const reliefOpacity = Math.min(1, density / 0.85);
  const mainD = primaryPaths.join(" ");
  const hairD = hairlinePaths.join(" ");

  layers.svg.innerHTML = `
    <g opacity="${reliefOpacity.toFixed(2)}" stroke-linecap="round" stroke-linejoin="bevel" fill="none">
      ${chips.join("")}
      ${
        mossAlpha > 0.02
          ? `<path d="${mainD}" stroke="var(--crack-vein)" stroke-width="3.2" opacity="${mossAlpha.toFixed(2)}" />`
          : ""
      }
      <path d="${mainD}" transform="translate(${lipDx}, ${lipDy})" stroke="var(--crack-lip)" stroke-width="1.35" />
      <path d="${hairD}" transform="translate(${lipDx}, ${lipDy})" stroke="var(--crack-lip)" stroke-width="0.75" opacity="0.75" />
      <path d="${mainD}" stroke="var(--crack-deep)" stroke-width="1.45" />
      <path d="${hairD}" stroke="var(--crack-core)" stroke-width="0.72" />
    </g>
  `;
}

export const TempleCracksManager: React.FC = () => {
  useEffect(() => {
    let cfg = readAppearance();
    const surfaceSeeds = new WeakMap<HTMLElement, number>();
    const observed = new WeakSet<HTMLElement>();
    let nextSeed = 4091;

    const seedFor = (el: HTMLElement) => {
      let seed = surfaceSeeds.get(el);
      if (seed === undefined) {
        nextSeed += 1;
        seed = 4091 + nextSeed * 977;
        surfaceSeeds.set(el, seed);
      }
      return seed;
    };

    const renderSurface = (el: HTMLElement) => {
      if (!el.isConnected) return;
      renderSurfaceCracks(el, seedFor(el), cfg);
    };

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        renderSurface(entry.target as HTMLElement);
      }
    });

    const observeSurface = (el: HTMLElement) => {
      if (!observed.has(el)) {
        observed.add(el);
        resizeObserver.observe(el);
      }
      renderSurface(el);
    };

    const scanNode = (root: ParentNode) => {
      if (root instanceof HTMLElement && root.matches("[data-crack-surface]")) {
        observeSurface(root);
      }
      root
        .querySelectorAll<HTMLElement>("[data-crack-surface]")
        .forEach(observeSurface);
    };

    const renderAll = () => scanNode(document);

    const mutationObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          const el = record.target as HTMLElement;
          if (!el.hasAttribute("data-crack-surface")) {
            resizeObserver.unobserve(el);
            observed.delete(el);
            el.querySelectorAll<HTMLElement>(
              ":scope > .epdesk-grain-layer, :scope > .epdesk-crack-layer",
            ).forEach((layer) => layer.remove());
          } else {
            observeSurface(el);
          }
          continue;
        }
        // React can reconcile children inside a surface; restore our layers
        // if they were removed, without redrawing on unrelated updates.
        if (
          record.target instanceof HTMLElement &&
          record.target.matches("[data-crack-surface]") &&
          !record.target.querySelector(
            ":scope > svg.epdesk-crack-layer",
          )
        ) {
          renderSurface(record.target);
        }
        record.addedNodes.forEach((node) => {
          if (node instanceof Element) scanNode(node);
        });
        record.removedNodes.forEach((node) => {
          if (!(node instanceof Element)) return;
          const removed: HTMLElement[] = [];
          if (
            node instanceof HTMLElement &&
            node.matches("[data-crack-surface]")
          ) {
            removed.push(node);
          }
          node
            .querySelectorAll<HTMLElement>("[data-crack-surface]")
            .forEach((el) => removed.push(el));
          for (const el of removed) {
            resizeObserver.unobserve(el);
            observed.delete(el);
          }
        });
      }
    });

    const unsubscribe = subscribeAppearance((next) => {
      cfg = next;
      renderAll();
    });

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-crack-surface"],
    });

    renderAll();
    const raf = window.requestAnimationFrame(renderAll);

    return () => {
      window.cancelAnimationFrame(raf);
      unsubscribe();
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      document
        .querySelectorAll<HTMLElement>(
          ".epdesk-grain-layer, .epdesk-crack-layer",
        )
        .forEach((layer) => layer.remove());
    };
  }, []);

  return null;
};
