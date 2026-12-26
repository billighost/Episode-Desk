// Firn Theater — optical liquid-glass refraction engine.
// Generates ResizeObserver-bucketed SDF convex-meniscus normal maps and 3-node
// RGB chromatic dispersion <filter>s inside #theater-optical-defs. Chromium
// requires filterUnits=objectBoundingBox with primitiveUnits=userSpaceOnUse.

import {
  deriveAppearance,
  normalizeAppearance,
  readLocalAppearance,
  subscribeAppearance,
} from "./appearance.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const BUCKET = 12;

function sdRoundBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

function buildNormalMapDataURL(w, h, radius, isCircle) {
  const cw = Math.max(48, Math.min(360, Math.round(w)));
  const ch = Math.max(32, Math.min(260, Math.round(h)));
  const sx = cw / Math.max(1, w);
  const sy = ch / Math.max(1, h);
  const rScaled = Math.min(cw / 2, ch / 2, radius * Math.min(sx, sy));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(cw, ch);
  const bevel = isCircle
    ? Math.min(cw, ch) * 0.46
    : Math.max(14, Math.min(34, Math.min(cw, ch) * 0.44));

  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const px = x - cw / 2;
      const py = y - ch / 2;
      const d = sdRoundBox(px, py, cw / 2, ch / 2, rScaled);
      let nx = 0;
      let ny = 0;
      if (isCircle) {
        const normX = px / (cw / 2);
        const normY = py / (ch / 2);
        const rad = Math.hypot(normX, normY);
        if (rad <= 1.02) {
          const rim = Math.pow(Math.min(1, rad), 2.1);
          nx = -normX * (0.28 + 0.72 * rim);
          ny = -normY * (0.28 + 0.72 * rim);
        }
      } else if (d > -bevel && d <= 2) {
        const t = Math.max(0, Math.min(1, (d + bevel) / bevel));
        const profile = Math.pow(t, 1.85);
        const gx =
          (sdRoundBox(px + 1, py, cw / 2, ch / 2, rScaled) -
            sdRoundBox(px - 1, py, cw / 2, ch / 2, rScaled)) *
          0.5;
        const gy =
          (sdRoundBox(px, py + 1, cw / 2, ch / 2, rScaled) -
            sdRoundBox(px, py - 1, cw / 2, ch / 2, rScaled)) *
          0.5;
        nx = -gx * profile;
        ny = -gy * profile;
      }
      const i = (y * cw + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, Math.round(128 + nx * 127)));
      img.data[i + 1] = Math.max(0, Math.min(255, Math.round(128 + ny * 127)));
      img.data[i + 2] = 128;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

function applyParams(entry, derived) {
  const mult = entry.isCircle ? 1.45 : 1;
  const base = derived.refractScale * mult;
  const disp = derived.dispersion * mult;
  const blurStd = entry.isCircle
    ? Math.max(0.2, derived.frostBlur * 0.22)
    : derived.frostBlur * 0.55;
  entry.feBlur.setAttribute("stdDeviation", blurStd.toFixed(2));
  entry.dispR.setAttribute("scale", Math.max(0, base - disp).toFixed(2));
  entry.dispG.setAttribute("scale", Math.max(0, base).toFixed(2));
  entry.dispB.setAttribute("scale", Math.max(0, base + disp).toFixed(2));
}

function createFilter(defs, kind, bw, bh, radius, isCircle, derived) {
  const safeKind = kind.replace(/[^a-zA-Z0-9_-]/g, "-") || "pill";
  const filterId = `lg-t-${safeKind}-${bw}x${bh}-r${Math.round(radius)}-${
    isCircle ? "lens" : "ui"
  }`;
  const filter = document.createElementNS(SVG_NS, "filter");
  filter.setAttribute("id", filterId);
  filter.setAttribute("data-optical-dynamic", "1");
  filter.setAttribute("x", "-18%");
  filter.setAttribute("y", "-18%");
  filter.setAttribute("width", "136%");
  filter.setAttribute("height", "136%");
  filter.setAttribute("filterUnits", "objectBoundingBox");
  filter.setAttribute("primitiveUnits", "userSpaceOnUse");
  filter.setAttribute("color-interpolation-filters", "sRGB");

  const feImg = document.createElementNS(SVG_NS, "feImage");
  feImg.setAttribute("x", "0");
  feImg.setAttribute("y", "0");
  feImg.setAttribute("width", String(bw));
  feImg.setAttribute("height", String(bh));
  feImg.setAttribute("preserveAspectRatio", "none");
  feImg.setAttribute("result", "normalMap");
  feImg.setAttribute("href", buildNormalMapDataURL(bw, bh, radius, isCircle));

  const feBlur = document.createElementNS(SVG_NS, "feGaussianBlur");
  feBlur.setAttribute("in", "SourceGraphic");
  feBlur.setAttribute("result", "frosted");

  const makeDisp = (result) => {
    const node = document.createElementNS(SVG_NS, "feDisplacementMap");
    node.setAttribute("in", "frosted");
    node.setAttribute("in2", "normalMap");
    node.setAttribute("xChannelSelector", "R");
    node.setAttribute("yChannelSelector", "G");
    node.setAttribute("result", result);
    return node;
  };
  const dispR = makeDisp("refrR");
  const dispG = makeDisp("refrG");
  const dispB = makeDisp("refrB");

  const makeMatrix = (input, values, result) => {
    const node = document.createElementNS(SVG_NS, "feColorMatrix");
    node.setAttribute("in", input);
    node.setAttribute("type", "matrix");
    node.setAttribute("values", values);
    node.setAttribute("result", result);
    return node;
  };
  const matR = makeMatrix(
    "refrR",
    "1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "chR",
  );
  const matG = makeMatrix(
    "refrG",
    "0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0",
    "chG",
  );
  const matB = makeMatrix(
    "refrB",
    "0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0",
    "chB",
  );

  const blendRG = document.createElementNS(SVG_NS, "feBlend");
  blendRG.setAttribute("in", "chR");
  blendRG.setAttribute("in2", "chG");
  blendRG.setAttribute("mode", "screen");
  blendRG.setAttribute("result", "chRG");

  const blendRGB = document.createElementNS(SVG_NS, "feBlend");
  blendRGB.setAttribute("in", "chRG");
  blendRGB.setAttribute("in2", "chB");
  blendRGB.setAttribute("mode", "screen");

  filter.append(
    feImg,
    feBlur,
    dispR,
    dispG,
    dispB,
    matR,
    matG,
    matB,
    blendRG,
    blendRGB,
  );
  defs.appendChild(filter);
  const entry = {
    filter,
    filterId,
    feImg,
    feBlur,
    dispR,
    dispG,
    dispB,
    isCircle,
  };
  applyParams(entry, derived);
  return entry;
}

export function createOpticalEngine() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:fixed;left:-9999px;top:-9999px;pointer-events:none";
  const defs = document.createElementNS(SVG_NS, "defs");
  defs.id = "theater-optical-defs";
  defs.innerHTML = `
    <filter id="theater-stone-relief-grain" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="4" seed="19" result="finePores" />
      <feTurbulence type="turbulence" baseFrequency="0.045" numOctaves="3" seed="7" result="weatherPatches" />
      <feBlend in="finePores" in2="weatherPatches" mode="multiply" result="combinedStone" />
      <feDiffuseLighting in="combinedStone" lighting-color="#ffffff" surfaceScale="1.9" result="litStone">
        <feDistantLight azimuth="132" elevation="42" />
      </feDiffuseLighting>
    </filter>`;
  svg.appendChild(defs);
  document.body.appendChild(svg);

  let cfg = normalizeAppearance(readLocalAppearance() || {});
  let derived = deriveAppearance(cfg);
  const cache = new Map();
  const observed = new WeakSet();

  const shouldApply = (el) => {
    if (cfg.uiStyle === "relic") return false;
    if (
      cfg.uiStyle === "hybrid" &&
      el.getAttribute("data-refract-only") === "glass"
    ) {
      return false;
    }
    return true;
  };

  const clearLens = (el) => {
    if (el.dataset.activeFilterId || el.style.backdropFilter) {
      delete el.dataset.activeFilterId;
      el.style.backdropFilter = "";
      el.style.removeProperty("-webkit-backdrop-filter");
    }
  };

  const ensureLens = (el) => {
    if (!el.isConnected) return;
    if (!shouldApply(el)) {
      clearLens(el);
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width < 12 || rect.height < 12) return;
    const kind = el.getAttribute("data-refract-lens") || "pill";
    const isCircle = kind === "circle";
    const bw = Math.max(BUCKET * 2, Math.round(rect.width / BUCKET) * BUCKET);
    const bh = Math.max(BUCKET * 2, Math.round(rect.height / BUCKET) * BUCKET);
    let radius;
    if (isCircle || kind === "pill") radius = Math.min(bw, bh) / 2;
    else if (kind === "card") radius = Math.min(22, Math.min(bw, bh) / 2);
    else radius = Math.min(16, Math.min(bw, bh) / 2);
    const key = `${kind}-${bw}x${bh}-r${Math.round(radius)}-${isCircle ? "lens" : "ui"}`;
    let entry = cache.get(key);
    if (!entry) {
      entry = createFilter(defs, kind, bw, bh, radius, isCircle, derived);
      cache.set(key, entry);
    }
    const css = `url("#${entry.filterId}") saturate(172%) contrast(104%)`;
    if (el.dataset.activeFilterId !== entry.filterId) {
      el.dataset.activeFilterId = entry.filterId;
      el.style.backdropFilter = css;
      el.style.setProperty("-webkit-backdrop-filter", css);
    }
  };

  const resizeObserver = new ResizeObserver((entries) => {
    for (const entry of entries) ensureLens(entry.target);
  });

  const observe = (el) => {
    if (!observed.has(el)) {
      observed.add(el);
      resizeObserver.observe(el);
    }
  };

  const scanNode = (root) => {
    if (root instanceof HTMLElement && root.matches("[data-refract-lens]")) {
      observe(root);
      ensureLens(root);
    }
    root
      .querySelectorAll?.("[data-refract-lens]")
      .forEach((el) => {
        observe(el);
        ensureLens(el);
      });
  };

  const scanAll = () => scanNode(document);

  const mutationObserver = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") {
        const el = record.target;
        if (!(el instanceof HTMLElement)) continue;
        if (!el.hasAttribute("data-refract-lens")) {
          resizeObserver.unobserve(el);
          observed.delete(el);
          clearLens(el);
        } else {
          observe(el);
          ensureLens(el);
        }
        continue;
      }
      record.addedNodes.forEach((node) => {
        if (node instanceof Element) scanNode(node);
      });
      record.removedNodes.forEach((node) => {
        if (!(node instanceof Element)) return;
        const removed = [];
        if (node instanceof HTMLElement && node.matches("[data-refract-lens]")) {
          removed.push(node);
        }
        node
          .querySelectorAll?.("[data-refract-lens]")
          .forEach((el) => removed.push(el));
        for (const el of removed) {
          resizeObserver.unobserve(el);
          observed.delete(el);
          clearLens(el);
        }
      });
    }
  });

  const unsubscribe = subscribeAppearance((next) => {
    cfg = next;
    derived = deriveAppearance(cfg);
    cache.forEach((entry) => applyParams(entry, derived));
    scanAll();
  });

  mutationObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-refract-lens", "data-refract-only"],
  });
  scanAll();
  requestAnimationFrame(scanAll);

  return {
    destroy() {
      unsubscribe();
      mutationObserver.disconnect();
      resizeObserver.disconnect();
      cache.forEach((entry) => entry.filter.remove());
      cache.clear();
      svg.remove();
    },
  };
}
