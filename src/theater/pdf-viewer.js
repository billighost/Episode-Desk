// Self-contained PDF viewer for Firn Theater.
// No static imports and no CSS-variable dependencies: the one dynamic import
// (pdf.js) happens inside open() so opening the theater stays cheap until a
// PDF is actually requested.
//
// Usage:
//   const viewer = createPdfViewer(container, { onError });
//   await viewer.open(url, title);
//   viewer.destroy();

const PDFJS_MODULE_URL = "/theater/pdfjs/build/pdf.min.mjs";
const PDFJS_WORKER_URL = "/theater/pdfjs/build/pdf.worker.min.mjs";
const PDFJS_CMAP_URL = "/theater/pdfjs/cmaps/";
const PDFJS_STANDARD_FONTS_URL = "/theater/pdfjs/standard_fonts/";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const ZOOM_STEP = 1.2;
const THUMB_WIDTH = 120;
const MAX_CANVAS_SIDE = 4096;
const PAGE_PADDING = 18;
const SIDEBAR_BREAKPOINT = 720;
const INTERSECT_MARGIN = "600px 0px";
const THUMB_INTERSECT_MARGIN = "240px 0px";

const ICONS = {
  thumbnails:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/><path d="M5.5 8h1.5M5.5 12h1.5M5.5 16h1.5"/></svg>',
  prev:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg>',
  next:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9.5 6 6 6-6 6"/></svg>',
  zoomOut:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2M8.5 11h5"/></svg>',
  zoomIn:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2M8.5 11h5M11 8.5v5"/></svg>',
  fitWidth:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5v14M20 5v14M7 12h10M9.5 9.5 7 12l2.5 2.5M14.5 9.5 17 12l-2.5 2.5"/></svg>',
  fitPage:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3.5" width="14" height="17" rx="1.5"/><path d="M9 8h6M9 12h6M9 16h4"/></svg>',
  rotate:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>',
  fullscreen:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
  fullscreenExit:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M8 21v-3a2 2 0 0 0-2-2H3M16 21v-3a2 2 0 0 1 2-2h3"/></svg>',
  error:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V13M12 16.5v.01"/></svg>',
};

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function isEditableTarget(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function isCancelledError(error) {
  const name = error && error.name;
  const message = String((error && error.message) || "");
  return (
    name === "RenderingCancelledException" ||
    name === "AbortException" ||
    /cancelled|canceled|destroyed|Worker was destroyed/i.test(message)
  );
}

function describePdfError(error) {
  const name = error && error.name;
  if (name === "PasswordException" || error?.code === 1 || error?.code === 2) {
    return "This PDF is password-protected. Remove the password or use an unlocked copy to view it.";
  }
  if (name === "InvalidPDFException") {
    return "This file isn’t a valid PDF or appears to be damaged.";
  }
  if (name === "MissingPDFException") {
    return "The PDF file couldn’t be found.";
  }
  if (name === "UnexpectedResponseException") {
    const status = error && error.status ? ` (HTTP ${error.status})` : "";
    return `The PDF couldn’t be loaded${status}.`;
  }
  if (/no pages/i.test(String((error && error.message) || ""))) {
    return "This PDF doesn’t contain any pages.";
  }
  return "The PDF couldn’t be opened. It may be damaged or in an unsupported format.";
}

function deriveTitle(title, url) {
  if (title && String(title).trim()) return String(title).trim();
  try {
    const pathname = new URL(url, window.location.href).pathname;
    const last = decodeURIComponent(pathname.split("/").filter(Boolean).pop() || "");
    if (last) return last;
  } catch {
    // Fall through to the generic label.
  }
  return "PDF";
}

/**
 * Create a self-contained PDF viewer inside `container`.
 * @param {HTMLElement} container
 * @param {{ onError?: (error: unknown) => void }} [options]
 * @returns {{ open: (url: string, title?: string) => Promise<void>, destroy: () => void }}
 */
export function createPdfViewer(container, { onError } = {}) {
  if (!(container instanceof HTMLElement)) {
    throw new TypeError("createPdfViewer requires a container element.");
  }

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  let destroyed = false;
  let generation = 0; // bumped by every open() and by destroy()
  let docGen = 0; // bumped whenever the active document changes
  let loadingTask = null;
  let pdfDoc = null;
  let pageCount = 0;
  let currentPage = 1;
  let rotationDelta = 0;
  let scale = 1;
  let fitMode = "width"; // "width" | "page" | null
  let renderingEpoch = 0;
  let thumbEpoch = 0;
  let visiblePages = new Set();
  let visibleThumbs = new Set();
  let pagePromises = new Map();
  let naturalDims = [];
  let slots = [];
  let thumbs = [];
  let pageObserver = null;
  let thumbObserver = null;
  let resizeObserver = null;
  let resizeRaf = 0;
  let scrollRaf = 0;
  let renderTasks = new Map();
  let thumbRenderTasks = new Map();
  const listenerDisposers = [];

  let sidebarOpen = true;
  try {
    sidebarOpen = !window.matchMedia(`(max-width: ${SIDEBAR_BREAKPOINT}px)`).matches;
  } catch {
    sidebarOpen = true;
  }

  function listen(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    listenerDisposers.push(() => target.removeEventListener(type, handler, options));
  }

  function reportError(error) {
    if (typeof onError === "function") {
      try {
        onError(error);
      } catch {
        // Host callback errors must not break the viewer.
      }
    }
  }

  // ---------------------------------------------------------------------
  // DOM shell
  // ---------------------------------------------------------------------
  const root = document.createElement("div");
  root.className = "pdfv-root";
  root.setAttribute("data-pdf-viewer", "");

  const toolbar = document.createElement("header");
  toolbar.className = "pdfv-toolbar";
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "PDF viewer controls");

  function makeButton(action, label, title, iconKey, pressed) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "pdfv-btn";
    button.dataset.pdfAction = action;
    button.setAttribute("aria-label", label);
    button.title = title;
    button.innerHTML = ICONS[iconKey];
    if (typeof pressed === "boolean") button.setAttribute("aria-pressed", String(pressed));
    return button;
  }

  const titleGroup = document.createElement("div");
  titleGroup.className = "pdfv-toolbar-group pdfv-toolbar-titles";

  const thumbsBtn = makeButton(
    "thumbnails",
    "Toggle page thumbnails",
    sidebarOpen ? "Hide thumbnails" : "Show thumbnails",
    "thumbnails",
    sidebarOpen,
  );
  const titleEl = document.createElement("span");
  titleEl.className = "pdfv-title";
  titleEl.textContent = "PDF";
  titleGroup.append(thumbsBtn, titleEl);

  const controlsGroup = document.createElement("div");
  controlsGroup.className = "pdfv-toolbar-group pdfv-toolbar-controls";

  const prevBtn = makeButton("prev", "Previous page", "Previous page (←)", "prev");
  const indicatorEl = document.createElement("span");
  indicatorEl.className = "pdfv-page-indicator";
  indicatorEl.setAttribute("aria-live", "polite");
  indicatorEl.setAttribute("aria-atomic", "true");
  indicatorEl.textContent = "Page — / —";
  const nextBtn = makeButton("next", "Next page", "Next page (→)", "next");

  function makeDivider() {
    const divider = document.createElement("span");
    divider.className = "pdfv-divider";
    divider.setAttribute("aria-hidden", "true");
    return divider;
  }

  const zoomOutBtn = makeButton("zoom-out", "Zoom out", "Zoom out (−)", "zoomOut");
  const zoomEl = document.createElement("span");
  zoomEl.className = "pdfv-zoom-readout";
  zoomEl.textContent = "—";
  const zoomInBtn = makeButton("zoom-in", "Zoom in", "Zoom in (+)", "zoomIn");
  const fitWidthBtn = makeButton("fit-width", "Fit width", "Fit width", "fitWidth", false);
  const fitPageBtn = makeButton("fit-page", "Fit page", "Fit page (0 / F)", "fitPage", false);
  const rotateBtn = makeButton("rotate", "Rotate clockwise", "Rotate clockwise", "rotate");
  const fullscreenBtn = makeButton("fullscreen", "Enter fullscreen", "Fullscreen", "fullscreen");

  controlsGroup.append(
    prevBtn,
    indicatorEl,
    nextBtn,
    makeDivider(),
    zoomOutBtn,
    zoomEl,
    zoomInBtn,
    makeDivider(),
    fitWidthBtn,
    fitPageBtn,
    rotateBtn,
    fullscreenBtn,
  );

  toolbar.append(titleGroup, controlsGroup);

  const body = document.createElement("div");
  body.className = "pdfv-body";

  const sidebar = document.createElement("aside");
  sidebar.className = "pdfv-sidebar";
  sidebar.setAttribute("aria-label", "Page thumbnails");

  const sidebarHead = document.createElement("div");
  sidebarHead.className = "pdfv-sidebar-head";
  const sidebarLabel = document.createElement("span");
  sidebarLabel.textContent = "Pages";
  const sidebarCountEl = document.createElement("span");
  sidebarCountEl.className = "pdfv-sidebar-count";
  sidebarHead.append(sidebarLabel, sidebarCountEl);

  const thumbsEl = document.createElement("div");
  thumbsEl.className = "pdfv-thumbs";
  sidebar.append(sidebarHead, thumbsEl);

  const main = document.createElement("main");
  main.className = "pdfv-main";
  const pagesEl = document.createElement("div");
  pagesEl.className = "pdfv-pages";
  pagesEl.tabIndex = 0;
  pagesEl.setAttribute("role", "region");
  pagesEl.setAttribute("aria-label", "PDF pages");
  main.append(pagesEl);

  const loadingOverlay = document.createElement("div");
  loadingOverlay.className = "pdfv-overlay pdfv-loading";
  loadingOverlay.setAttribute("role", "status");
  loadingOverlay.setAttribute("aria-live", "polite");
  const loadingCard = document.createElement("div");
  loadingCard.className = "pdfv-state-card";
  const spinner = document.createElement("div");
  spinner.className = "pdfv-spinner";
  spinner.setAttribute("aria-hidden", "true");
  const loadingText = document.createElement("div");
  loadingText.className = "pdfv-loading-text";
  loadingText.textContent = "Opening PDF…";
  loadingCard.append(spinner, loadingText);
  loadingOverlay.append(loadingCard);

  const errorOverlay = document.createElement("div");
  errorOverlay.className = "pdfv-overlay pdfv-error";
  errorOverlay.hidden = true;
  errorOverlay.setAttribute("role", "alert");
  const errorCard = document.createElement("div");
  errorCard.className = "pdfv-state-card";
  const errorIcon = document.createElement("div");
  errorIcon.className = "pdfv-error-icon";
  errorIcon.innerHTML = ICONS.error;
  const errorTitleEl = document.createElement("strong");
  errorTitleEl.className = "pdfv-error-title";
  errorTitleEl.textContent = "Couldn’t open this PDF";
  const errorMessageEl = document.createElement("p");
  errorMessageEl.className = "pdfv-error-msg";
  errorCard.append(errorIcon, errorTitleEl, errorMessageEl);
  errorOverlay.append(errorCard);

  body.append(sidebar, main, loadingOverlay, errorOverlay);
  root.append(toolbar, body);
  container.replaceChildren(root);

  // ---------------------------------------------------------------------
  // Small UI helpers
  // ---------------------------------------------------------------------
  function syncSidebar() {
    sidebar.hidden = !sidebarOpen;
    root.classList.toggle("pdfv-is-thumbs-collapsed", !sidebarOpen);
    thumbsBtn.setAttribute("aria-pressed", String(sidebarOpen));
    thumbsBtn.classList.toggle("pdfv-is-active", sidebarOpen);
    thumbsBtn.title = sidebarOpen ? "Hide thumbnails" : "Show thumbnails";
  }

  function updateFitButtons() {
    const active = !!pdfDoc && pageCount > 0;
    const widthActive = active && fitMode === "width";
    const pageActive = active && fitMode === "page";
    fitWidthBtn.classList.toggle("pdfv-is-active", widthActive);
    fitPageBtn.classList.toggle("pdfv-is-active", pageActive);
    fitWidthBtn.setAttribute("aria-pressed", String(widthActive));
    fitPageBtn.setAttribute("aria-pressed", String(pageActive));
  }

  function updateZoomReadout() {
    zoomEl.textContent = pdfDoc && pageCount ? `${Math.round(scale * 100)}%` : "—";
  }

  function updateControls() {
    const hasDoc = !!pdfDoc && pageCount > 0;
    prevBtn.disabled = !hasDoc || currentPage <= 1;
    nextBtn.disabled = !hasDoc || currentPage >= pageCount;
    zoomOutBtn.disabled = !hasDoc || scale <= MIN_ZOOM + 1e-4;
    zoomInBtn.disabled = !hasDoc || scale >= MAX_ZOOM - 1e-4;
    fitWidthBtn.disabled = !hasDoc;
    fitPageBtn.disabled = !hasDoc;
    rotateBtn.disabled = !hasDoc;
  }

  function updatePageIndicator() {
    indicatorEl.textContent = pageCount ? `Page ${currentPage} / ${pageCount}` : "Page — / —";
    updateControls();
  }

  function syncActiveThumb() {
    for (const thumb of thumbs) {
      const active = thumb.index === currentPage;
      thumb.el.classList.toggle("pdfv-is-active", active);
      if (active) thumb.el.setAttribute("aria-current", "page");
      else thumb.el.removeAttribute("aria-current");
    }
    if (!sidebarOpen || sidebar.hidden) return;
    const activeThumb = thumbs[currentPage - 1];
    if (!activeThumb) return;
    const top = activeThumb.el.offsetTop;
    const bottom = top + activeThumb.el.offsetHeight;
    const viewTop = thumbsEl.scrollTop;
    const viewBottom = viewTop + thumbsEl.clientHeight;
    if (top < viewTop + 4) thumbsEl.scrollTop = Math.max(0, top - 8);
    else if (bottom > viewBottom - 4) thumbsEl.scrollTop = bottom - thumbsEl.clientHeight + 8;
  }

  function setCurrentPage(pageNumber) {
    const next = pageCount ? clamp(Math.round(pageNumber), 1, pageCount) : 1;
    if (next === currentPage) return;
    currentPage = next;
    updatePageIndicator();
    syncActiveThumb();
  }

  function determineCurrentPage() {
    if (!slots.length) return 1;
    const viewTop = pagesEl.scrollTop;
    const viewBottom = viewTop + (pagesEl.clientHeight || 0);
    if (pagesEl.scrollHeight - viewBottom <= 2) {
      const last = slots[slots.length - 1];
      if (last && last.el.offsetTop < viewBottom) return pageCount;
    }
    let best = 1;
    let bestVisible = -1;
    for (let i = 0; i < slots.length; i += 1) {
      const el = slots[i].el;
      const top = el.offsetTop;
      const bottom = top + el.offsetHeight;
      const visible = Math.min(bottom, viewBottom) - Math.max(top, viewTop);
      if (visible > bestVisible + 0.5) {
        bestVisible = visible;
        best = i + 1;
      }
    }
    return best;
  }

  function updateCurrentPageFromScroll() {
    if (!slots.length) return;
    setCurrentPage(determineCurrentPage());
  }

  // ---------------------------------------------------------------------
  // Page geometry + layout
  // ---------------------------------------------------------------------
  function getPageProxy(pageNumber) {
    const existing = pagePromises.get(pageNumber);
    if (existing) return existing;
    if (!pdfDoc) return Promise.reject(new Error("No PDF is open."));
    const promise = pdfDoc.getPage(pageNumber);
    pagePromises.set(pageNumber, promise);
    promise.catch(() => {
      if (pagePromises.get(pageNumber) === promise) pagePromises.delete(pageNumber);
    });
    return promise;
  }

  function effectiveRotation(page) {
    const base = Number.isFinite(page?.rotate) ? page.rotate : 0;
    return (((base % 360) + rotationDelta) % 360 + 360) % 360;
  }

  function ensureNaturalDims(pageNumber, page) {
    const existing = naturalDims[pageNumber];
    if (existing) return existing;
    const viewport = page.getViewport({ scale: 1 });
    const dims = { width: viewport.width, height: viewport.height };
    naturalDims[pageNumber] = dims;
    const slot = slots[pageNumber - 1];
    if (slot) layoutSlot(pageNumber);
    const thumb = thumbs[pageNumber - 1];
    if (thumb) layoutThumb(pageNumber);
    return dims;
  }

  function getDims(pageNumber) {
    const base = naturalDims[pageNumber] || naturalDims[1] || { width: 612, height: 792 };
    if (rotationDelta % 180 === 90) return { width: base.height, height: base.width };
    return base;
  }

  function layoutSlot(pageNumber) {
    const slot = slots[pageNumber - 1];
    if (!slot) return;
    const dims = getDims(pageNumber);
    slot.el.style.width = `${Math.max(1, dims.width * scale)}px`;
    slot.el.style.height = `${Math.max(1, dims.height * scale)}px`;
  }

  function layoutAllSlots() {
    for (let n = 1; n <= slots.length; n += 1) layoutSlot(n);
  }

  function layoutThumb(pageNumber) {
    const thumb = thumbs[pageNumber - 1];
    if (!thumb) return;
    const dims = getDims(pageNumber);
    const height = Math.max(1, Math.round((THUMB_WIDTH * dims.height) / dims.width));
    thumb.frame.style.height = `${height}px`;
  }

  function layoutAllThumbs() {
    for (let n = 1; n <= thumbs.length; n += 1) layoutThumb(n);
  }

  function computeFitScale(mode) {
    const dims = getDims(currentPage || 1);
    const width = (pagesEl.clientWidth || 600) - 2 * PAGE_PADDING;
    const height = (pagesEl.clientHeight || 600) - PAGE_PADDING - 28;
    const availableW = Math.max(120, width);
    const availableH = Math.max(120, height);
    const next =
      mode === "page" ? Math.min(availableW / dims.width, availableH / dims.height) : availableW / dims.width;
    return clamp(next, MIN_ZOOM, MAX_ZOOM);
  }

  // ---------------------------------------------------------------------
  // Render bookkeeping
  // ---------------------------------------------------------------------
  function resetPageRendering() {
    renderingEpoch += 1;
    for (const task of renderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Already settled.
      }
    }
    renderTasks.clear();
    for (const slot of slots) {
      slot.renderingEpoch = -1;
      slot.renderedEpoch = -1;
      slot.el.classList.remove("pdfv-is-rendered");
    }
  }

  function resetThumbRendering() {
    thumbEpoch += 1;
    for (const task of thumbRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Already settled.
      }
    }
    thumbRenderTasks.clear();
    for (const thumb of thumbs) {
      thumb.renderingThumbEpoch = -1;
      thumb.renderedThumbEpoch = -1;
      thumb.el.classList.remove("pdfv-is-rendered");
    }
  }

  function cancelAllRenderTasks() {
    for (const task of renderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Already settled.
      }
    }
    for (const task of thumbRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Already settled.
      }
    }
    renderTasks.clear();
    thumbRenderTasks.clear();
  }

  function teardownObservers() {
    if (pageObserver) {
      pageObserver.disconnect();
      pageObserver = null;
    }
    if (thumbObserver) {
      thumbObserver.disconnect();
      thumbObserver = null;
    }
  }

  function observeAllThumbs() {
    if (!thumbObserver) return;
    for (const thumb of thumbs) {
      thumbObserver.unobserve(thumb.el);
      thumbObserver.observe(thumb.el);
    }
  }

  function setupObservers() {
    teardownObservers();
    if (typeof IntersectionObserver === "function") {
      pageObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const pageNumber = Number(entry.target.dataset.page);
            if (!Number.isFinite(pageNumber)) continue;
            if (entry.isIntersecting) {
              visiblePages.add(pageNumber);
              entry.target.classList.add("pdfv-is-visible");
              renderPage(pageNumber);
            } else {
              visiblePages.delete(pageNumber);
              entry.target.classList.remove("pdfv-is-visible");
            }
          }
        },
        { root: pagesEl, rootMargin: INTERSECT_MARGIN, threshold: 0 },
      );
      for (const slot of slots) pageObserver.observe(slot.el);

      thumbObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const pageNumber = Number(entry.target.dataset.page);
            if (!Number.isFinite(pageNumber)) continue;
            if (entry.isIntersecting) {
              visibleThumbs.add(pageNumber);
              renderThumb(pageNumber);
            } else {
              visibleThumbs.delete(pageNumber);
            }
          }
        },
        { root: thumbsEl, rootMargin: THUMB_INTERSECT_MARGIN, threshold: 0 },
      );
      observeAllThumbs();
    } else {
      // Fallback for exotic environments: eagerly paint the first pages.
      for (let n = 1; n <= Math.min(pageCount, 4); n += 1) renderPage(n);
      const limit = Math.min(thumbs.length, 12);
      for (let i = 0; i < limit; i += 1) renderThumb(thumbs[i].index);
    }
  }

  function scheduleVisiblePages() {
    if (!slots.length) return;
    for (const pageNumber of Array.from(visiblePages)) renderPage(pageNumber);
    if (!visiblePages.has(currentPage)) renderPage(currentPage);
  }

  function scheduleVisibleThumbs() {
    if (!thumbs.length || !sidebarOpen || sidebar.hidden) return;
    for (const pageNumber of Array.from(visibleThumbs)) renderThumb(pageNumber);
    if (!visibleThumbs.has(currentPage)) renderThumb(currentPage);
  }

  function handlePageError(error, epoch, gen) {
    if (destroyed || epoch !== renderingEpoch || gen !== docGen) return;
    if (isCancelledError(error)) return;
    reportError(error);
  }

  async function renderPage(pageNumber) {
    if (destroyed || !pdfDoc || pageNumber < 1 || pageNumber > pageCount) return;
    const slot = slots[pageNumber - 1];
    if (!slot) return;
    const epoch = renderingEpoch;
    const gen = docGen;
    if (slot.renderedEpoch === epoch || slot.renderingEpoch === epoch) return;
    slot.renderingEpoch = epoch;

    let page;
    try {
      page = await getPageProxy(pageNumber);
    } catch (error) {
      if (slot.renderingEpoch === epoch) slot.renderingEpoch = -1;
      handlePageError(error, epoch, gen);
      return;
    }
    if (destroyed || epoch !== renderingEpoch || gen !== docGen) return;

    ensureNaturalDims(pageNumber, page);
    const dims = getDims(pageNumber);
    const cssWidth = Math.max(1, dims.width * scale);
    const cssHeight = Math.max(1, dims.height * scale);
    slot.el.style.width = `${cssWidth}px`;
    slot.el.style.height = `${cssHeight}px`;

    const previous = slot.activeTask;
    if (previous) {
      try {
        previous.cancel();
      } catch {
        // Already settled.
      }
      try {
        await previous.promise;
      } catch {
        // Cancellation rejection is expected.
      }
      if (destroyed || epoch !== renderingEpoch || gen !== docGen) return;
    }
    if (slot.renderingEpoch !== epoch) slot.renderingEpoch = epoch;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelRatio = Math.min(
      dpr,
      MAX_CANVAS_SIDE / Math.max(cssWidth, 1),
      MAX_CANVAS_SIDE / Math.max(cssHeight, 1),
    );
    const pixelWidth = Math.max(1, Math.floor(cssWidth * pixelRatio));
    const pixelHeight = Math.max(1, Math.floor(cssHeight * pixelRatio));
    const canvas = slot.canvas;
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    // Create the 2D context lazily: building 500 page placeholders no longer
    // allocates 1,000 canvas contexts up front.
    if (!slot.ctx) slot.ctx = canvas.getContext("2d");

    const viewport = page.getViewport({ scale, rotation: effectiveRotation(page) });
    const renderParams = { canvasContext: slot.ctx, viewport };
    if (pixelRatio !== 1) renderParams.transform = [pixelRatio, 0, 0, pixelRatio, 0, 0];

    let task;
    try {
      task = page.render(renderParams);
    } catch (error) {
      if (slot.renderingEpoch === epoch) slot.renderingEpoch = -1;
      handlePageError(error, epoch, gen);
      return;
    }
    slot.activeTask = task;
    renderTasks.set(pageNumber, task);

    try {
      await task.promise;
      if (renderTasks.get(pageNumber) === task) renderTasks.delete(pageNumber);
      if (slot.activeTask === task) slot.activeTask = null;
      if (destroyed || epoch !== renderingEpoch || gen !== docGen) return;
      slot.renderedEpoch = epoch;
      slot.el.classList.add("pdfv-is-rendered");
      slot.el.classList.remove("pdfv-is-error");
    } catch (error) {
      if (renderTasks.get(pageNumber) === task) renderTasks.delete(pageNumber);
      if (slot.activeTask === task) slot.activeTask = null;
      if (slot.renderingEpoch === epoch) slot.renderingEpoch = -1;
      if (isCancelledError(error)) return;
      if (destroyed || epoch !== renderingEpoch || gen !== docGen) return;
      slot.el.classList.add("pdfv-is-error");
      reportError(error);
    }
  }

  async function renderThumb(pageNumber) {
    if (destroyed || !pdfDoc || pageNumber < 1 || pageNumber > pageCount) return;
    const thumb = thumbs[pageNumber - 1];
    if (!thumb) return;
    const epoch = thumbEpoch;
    const gen = docGen;
    if (thumb.renderedThumbEpoch === epoch || thumb.renderingThumbEpoch === epoch) return;
    thumb.renderingThumbEpoch = epoch;

    let page;
    try {
      page = await getPageProxy(pageNumber);
    } catch {
      if (thumb.renderingThumbEpoch === epoch) thumb.renderingThumbEpoch = -1;
      return;
    }
    if (destroyed || epoch !== thumbEpoch || gen !== docGen) return;

    ensureNaturalDims(pageNumber, page);
    const dims = getDims(pageNumber);
    const cssWidth = THUMB_WIDTH;
    const cssHeight = Math.max(1, Math.round((THUMB_WIDTH * dims.height) / dims.width));
    thumb.frame.style.height = `${cssHeight}px`;

    const previous = thumb.activeTask;
    if (previous) {
      try {
        previous.cancel();
      } catch {
        // Already settled.
      }
      try {
        await previous.promise;
      } catch {
        // Cancellation rejection is expected.
      }
      if (destroyed || epoch !== thumbEpoch || gen !== docGen) return;
    }
    if (thumb.renderingThumbEpoch !== epoch) thumb.renderingThumbEpoch = epoch;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const pixelRatio = Math.min(
      dpr,
      MAX_CANVAS_SIDE / Math.max(cssWidth, 1),
      MAX_CANVAS_SIDE / Math.max(cssHeight, 1),
    );
    thumb.canvas.width = Math.max(1, Math.floor(cssWidth * pixelRatio));
    thumb.canvas.height = Math.max(1, Math.floor(cssHeight * pixelRatio));
    if (!thumb.ctx) thumb.ctx = thumb.canvas.getContext("2d");
    const viewport = page.getViewport({
      scale: cssWidth / dims.width,
      rotation: effectiveRotation(page),
    });
    const renderParams = { canvasContext: thumb.ctx, viewport };
    if (pixelRatio !== 1) renderParams.transform = [pixelRatio, 0, 0, pixelRatio, 0, 0];

    let task;
    try {
      task = page.render(renderParams);
    } catch {
      if (thumb.renderingThumbEpoch === epoch) thumb.renderingThumbEpoch = -1;
      return;
    }
    thumb.activeTask = task;
    thumbRenderTasks.set(pageNumber, task);

    try {
      await task.promise;
      if (thumbRenderTasks.get(pageNumber) === task) thumbRenderTasks.delete(pageNumber);
      if (thumb.activeTask === task) thumb.activeTask = null;
      if (destroyed || epoch !== thumbEpoch || gen !== docGen) return;
      thumb.renderedThumbEpoch = epoch;
      thumb.el.classList.add("pdfv-is-rendered");
    } catch (error) {
      if (thumbRenderTasks.get(pageNumber) === task) thumbRenderTasks.delete(pageNumber);
      if (thumb.activeTask === task) thumb.activeTask = null;
      if (thumb.renderingThumbEpoch === epoch) thumb.renderingThumbEpoch = -1;
      if (isCancelledError(error)) return;
      if (!destroyed && epoch === thumbEpoch && gen === docGen) reportError(error);
    }
  }

  async function primePageDims(expectedDocGen, expectedGeneration, maxPages = 3) {
    for (let n = 2; n <= Math.min(pageCount, maxPages + 1); n += 1) {
      if (destroyed || docGen !== expectedDocGen || generation !== expectedGeneration) return;
      try {
        const page = await getPageProxy(n);
        if (destroyed || docGen !== expectedDocGen || generation !== expectedGeneration) return;
        ensureNaturalDims(n, page);
      } catch {
        return;
      }
      if (n % 8 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  // ---------------------------------------------------------------------
  // Document DOM builders
  // ---------------------------------------------------------------------
  function buildPages() {
    teardownObservers();
    pagesEl.replaceChildren();
    thumbsEl.replaceChildren();
    slots = [];
    thumbs = [];
    visiblePages = new Set();
    visibleThumbs = new Set();
    renderTasks.clear();
    thumbRenderTasks.clear();
    sidebarCountEl.textContent = pageCount ? String(pageCount) : "";

    const pageFragment = document.createDocumentFragment();
    const thumbFragment = document.createDocumentFragment();

    for (let n = 1; n <= pageCount; n += 1) {
      const el = document.createElement("div");
      el.className = "pdfv-page";
      el.dataset.page = String(n);
      el.setAttribute("role", "group");
      el.setAttribute("aria-label", `Page ${n} of ${pageCount}`);
      const canvas = document.createElement("canvas");
      canvas.className = "pdfv-page-canvas";
      canvas.width = 1;
      canvas.height = 1;
      const badge = document.createElement("span");
      badge.className = "pdfv-page-badge";
      badge.textContent = String(n);
      badge.setAttribute("aria-hidden", "true");
      el.append(canvas, badge);
      pageFragment.append(el);
      slots.push({
        index: n,
        el,
        canvas,
        ctx: null,
        renderedEpoch: -1,
        renderingEpoch: -1,
        activeTask: null,
      });

      const button = document.createElement("button");
      button.type = "button";
      button.className = "pdfv-thumb";
      button.dataset.page = String(n);
      button.setAttribute("aria-label", `Go to page ${n}`);
      button.title = `Page ${n}`;
      const frame = document.createElement("span");
      frame.className = "pdfv-thumb-frame";
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.className = "pdfv-thumb-canvas";
      thumbCanvas.width = 1;
      thumbCanvas.height = 1;
      frame.append(thumbCanvas);
      const number = document.createElement("span");
      number.className = "pdfv-thumb-num";
      number.textContent = String(n);
      button.append(frame, number);
      thumbFragment.append(button);
      thumbs.push({
        index: n,
        el: button,
        frame,
        canvas: thumbCanvas,
        ctx: null,
        renderedThumbEpoch: -1,
        renderingThumbEpoch: -1,
        activeTask: null,
      });
    }

    pagesEl.append(pageFragment);
    thumbsEl.append(thumbFragment);
    layoutAllSlots();
    layoutAllThumbs();
    updatePageIndicator();
    syncActiveThumb();
  }

  function resetView() {
    teardownObservers();
    cancelAllRenderTasks();
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    slots = [];
    thumbs = [];
    visiblePages = new Set();
    visibleThumbs = new Set();
    pagePromises = new Map();
    naturalDims = [];
    pageCount = 0;
    currentPage = 1;
    rotationDelta = 0;
    scale = 1;
    fitMode = "width";
    renderingEpoch += 1;
    thumbEpoch += 1;
    docGen += 1;
    pagesEl.replaceChildren();
    thumbsEl.replaceChildren();
    sidebarCountEl.textContent = "";
    updatePageIndicator();
    updateZoomReadout();
    updateFitButtons();
    updateControls();
  }

  function showLoading() {
    loadingOverlay.hidden = false;
    errorOverlay.hidden = true;
    root.classList.add("pdfv-is-loading");
    root.classList.remove("pdfv-is-error", "pdfv-is-ready");
    updatePageIndicator();
    updateZoomReadout();
    updateFitButtons();
    updateControls();
  }

  function hideOverlays() {
    loadingOverlay.hidden = true;
    errorOverlay.hidden = true;
    root.classList.remove("pdfv-is-loading", "pdfv-is-error");
    root.classList.add("pdfv-is-ready");
  }

  function showError(error) {
    loadingOverlay.hidden = true;
    errorOverlay.hidden = false;
    root.classList.remove("pdfv-is-loading", "pdfv-is-ready");
    root.classList.add("pdfv-is-error");
    errorMessageEl.textContent = describePdfError(error);
    updatePageIndicator();
    updateZoomReadout();
    updateFitButtons();
    updateControls();
  }

  // ---------------------------------------------------------------------
  // Navigation, zoom, rotate
  // ---------------------------------------------------------------------
  function setScale(nextScale, nextFitMode) {
    fitMode = nextFitMode;
    if (!slots.length) {
      scale = clamp(nextScale, MIN_ZOOM, MAX_ZOOM);
      updateZoomReadout();
      updateFitButtons();
      return;
    }
    const target = clamp(nextScale, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(target - scale) < 1e-4) {
      updateZoomReadout();
      updateFitButtons();
      updateControls();
      return;
    }
    updateCurrentPageFromScroll();
    const anchor = Math.min(Math.max(currentPage, 1), pageCount || 1);
    const slot = slots[anchor - 1];
    let relative = 0;
    if (slot) {
      const oldHeight = slot.el.offsetHeight || 1;
      relative = clamp((pagesEl.scrollTop - slot.el.offsetTop) / oldHeight, 0, 1);
    }
    scale = target;
    layoutAllSlots();
    resetPageRendering();
    if (slot) {
      const newHeight = slot.el.offsetHeight || 1;
      pagesEl.scrollTop = Math.max(0, slot.el.offsetTop + relative * newHeight);
    }
    updateZoomReadout();
    updateFitButtons();
    updateControls();
    updateCurrentPageFromScroll();
    scheduleVisiblePages();
  }

  function applyFit(mode) {
    if (!pdfDoc || !slots.length) return;
    fitMode = mode;
    const target = computeFitScale(mode);
    setScale(target, mode);
  }

  function zoomBy(factor) {
    if (!pdfDoc || !slots.length) return;
    setScale(scale * factor, null);
  }

  function scrollToPage(pageNumber) {
    if (!pdfDoc || !slots.length) return;
    const target = clamp(Math.round(pageNumber), 1, pageCount);
    const slot = slots[target - 1];
    if (!slot) return;
    pagesEl.scrollTop = Math.max(0, slot.el.offsetTop - PAGE_PADDING);
    setCurrentPage(target);
  }

  function rotateClockwise() {
    if (!pdfDoc || !slots.length) return;
    updateCurrentPageFromScroll();
    const anchor = Math.min(Math.max(currentPage, 1), pageCount || 1);
    const slot = slots[anchor - 1];
    let relative = 0;
    if (slot) {
      const oldHeight = slot.el.offsetHeight || 1;
      relative = clamp((pagesEl.scrollTop - slot.el.offsetTop) / oldHeight, 0, 1);
    }
    rotationDelta = (rotationDelta + 90) % 360;
    if (fitMode) scale = clamp(computeFitScale(fitMode), MIN_ZOOM, MAX_ZOOM);
    layoutAllSlots();
    layoutAllThumbs();
    resetPageRendering();
    resetThumbRendering();
    if (slot) {
      const newHeight = slot.el.offsetHeight || 1;
      pagesEl.scrollTop = Math.max(0, slot.el.offsetTop + relative * newHeight);
    }
    updateZoomReadout();
    updateFitButtons();
    updateControls();
    updateCurrentPageFromScroll();
    scheduleVisiblePages();
    scheduleVisibleThumbs();
  }

  function toggleSidebar(force) {
    sidebarOpen = typeof force === "boolean" ? force : !sidebarOpen;
    syncSidebar();
    if (sidebarOpen) {
      requestAnimationFrame(() => {
        if (destroyed || !sidebarOpen) return;
        observeAllThumbs();
        scheduleVisibleThumbs();
      });
    }
    if (fitMode && pdfDoc) {
      requestAnimationFrame(() => {
        if (destroyed || !pdfDoc || !fitMode) return;
        applyFit(fitMode);
      });
    }
  }

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function toggleFullscreen() {
    const active = fullscreenElement();
    if (active) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) {
        try {
          const result = exit.call(document);
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // Fullscreen can be refused by the host.
        }
      }
      return;
    }
    const request = root.requestFullscreen || root.webkitRequestFullscreen;
    if (request) {
      try {
        const result = request.call(root);
        if (result && typeof result.catch === "function") {
          result.catch(() => {
            reportError(new Error("Fullscreen is unavailable."));
          });
        }
      } catch {
        reportError(new Error("Fullscreen is unavailable."));
      }
    }
  }

  function onFullscreenChange() {
    if (destroyed) return;
    const active = fullscreenElement() === root;
    fullscreenBtn.innerHTML = active ? ICONS.fullscreenExit : ICONS.fullscreen;
    fullscreenBtn.setAttribute("aria-label", active ? "Exit fullscreen" : "Enter fullscreen");
    fullscreenBtn.title = active ? "Exit fullscreen" : "Fullscreen";
    fullscreenBtn.classList.toggle("pdfv-is-active", active);
  }

  function handleAction(action) {
    if (destroyed) return;
    switch (action) {
      case "thumbnails":
        toggleSidebar();
        break;
      case "prev":
        if (pdfDoc) scrollToPage(currentPage - 1);
        break;
      case "next":
        if (pdfDoc) scrollToPage(currentPage + 1);
        break;
      case "zoom-out":
        zoomBy(1 / ZOOM_STEP);
        break;
      case "zoom-in":
        zoomBy(ZOOM_STEP);
        break;
      case "fit-width":
        applyFit("width");
        break;
      case "fit-page":
        applyFit("page");
        break;
      case "rotate":
        rotateClockwise();
        break;
      case "fullscreen":
        toggleFullscreen();
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------
  function onRootClick(event) {
    if (destroyed) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const actionEl = target.closest("[data-pdf-action]");
    if (actionEl && root.contains(actionEl)) {
      handleAction(actionEl.dataset.pdfAction);
      return;
    }
    const thumbEl = target.closest(".pdfv-thumb");
    if (thumbEl && thumbsEl.contains(thumbEl)) {
      const pageNumber = Number(thumbEl.dataset.page);
      if (Number.isFinite(pageNumber) && pdfDoc) scrollToPage(pageNumber);
    }
  }

  function onKeyDown(event) {
    if (destroyed) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (isEditableTarget(event.target)) return;
    if (!pdfDoc || !slots.length) return;
    const key = event.key;
    if (key === "ArrowLeft" || key === "PageUp") {
      event.preventDefault();
      scrollToPage(currentPage - 1);
    } else if (key === "ArrowRight" || key === "PageDown") {
      event.preventDefault();
      scrollToPage(currentPage + 1);
    } else if (key === "+" || key === "=") {
      event.preventDefault();
      zoomBy(ZOOM_STEP);
    } else if (key === "-" || key === "_") {
      event.preventDefault();
      zoomBy(1 / ZOOM_STEP);
    } else if (key === "0" || key === "f" || key === "F") {
      event.preventDefault();
      applyFit("page");
    }
  }

  function onPagesScroll() {
    if (destroyed || scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!destroyed) updateCurrentPageFromScroll();
    });
  }

  listen(root, "click", onRootClick);
  listen(container, "keydown", onKeyDown);
  listen(pagesEl, "scroll", onPagesScroll, { passive: true });
  listen(document, "fullscreenchange", onFullscreenChange);
  listen(document, "webkitfullscreenchange", onFullscreenChange);

  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => {
      if (destroyed || !pdfDoc) return;
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (destroyed || !pdfDoc) return;
        if (fitMode) {
          const target = computeFitScale(fitMode);
          if (Math.abs(target - scale) > 0.001) setScale(target, fitMode);
          else {
            updateZoomReadout();
            updateFitButtons();
          }
        } else {
          updateCurrentPageFromScroll();
          scheduleVisiblePages();
        }
      });
    });
    resizeObserver.observe(pagesEl);
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------
  function disposeDocument() {
    const task = loadingTask;
    const doc = pdfDoc;
    loadingTask = null;
    pdfDoc = null;
    if (task) {
      try {
        const result = task.destroy();
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Already destroyed.
      }
    } else if (doc) {
      try {
        const result = doc.destroy();
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        // Already destroyed.
      }
    }
  }

  async function open(url, title) {
    if (destroyed) return;
    const gen = ++generation;
    disposeDocument();
    resetView();

    const displayTitle = deriveTitle(title, url);
    titleEl.textContent = displayTitle;
    titleEl.title = displayTitle;
    pagesEl.scrollTop = 0;
    showLoading();

    let task = null;
    try {
      // The single lazy import: only paid when a PDF is actually opened.
      const module = await import(PDFJS_MODULE_URL);
      if (destroyed || gen !== generation) return;
      const pdfjsLib =
        module && module.default && typeof module.default.getDocument === "function" ? module.default : module;
      if (!pdfjsLib || typeof pdfjsLib.getDocument !== "function") {
        throw new Error("The PDF engine failed to load.");
      }
      if (pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      }

      task = pdfjsLib.getDocument({
        url,
        cMapUrl: PDFJS_CMAP_URL,
        cMapPacked: true,
        standardFontDataUrl: PDFJS_STANDARD_FONTS_URL,
        isEvalSupported: false,
        disableAutoFetch: true,
        rangeChunkSize: 256 * 1024,
        withCredentials: false,
      });
      loadingTask = task;

      const doc = await task.promise;
      if (destroyed || gen !== generation) {
        if (loadingTask === task) loadingTask = null;
        try {
          const result = task.destroy();
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // Already destroyed by the newer open/destroy.
        }
        return;
      }

      pdfDoc = doc;
      docGen += 1;
      const expectedDocGen = docGen;
      if (!doc.numPages || doc.numPages < 1) throw new Error("This PDF has no pages.");

      pageCount = doc.numPages;
      naturalDims = new Array(pageCount + 1);
      pagePromises = new Map();
      const firstPage = await getPageProxy(1);
      if (destroyed || gen !== generation || docGen !== expectedDocGen) return;
      ensureNaturalDims(1, firstPage);

      currentPage = 1;
      rotationDelta = 0;
      fitMode = "width";
      scale = computeFitScale("width");

      buildPages();
      updatePageIndicator();
      updateZoomReadout();
      updateFitButtons();
      updateControls();
      hideOverlays();
      setupObservers();
      pagesEl.scrollTop = 0;
      renderPage(1);
      primePageDims(expectedDocGen, gen);

      requestAnimationFrame(() => {
        if (destroyed || gen !== generation || docGen !== expectedDocGen) return;
        if (fitMode) {
          const target = computeFitScale(fitMode);
          if (Math.abs(target - scale) > 0.001) setScale(target, fitMode);
        }
        updateCurrentPageFromScroll();
        scheduleVisiblePages();
        if (sidebarOpen) {
          observeAllThumbs();
          scheduleVisibleThumbs();
        }
      });
    } catch (error) {
      if (destroyed || gen !== generation) return;
      if (isCancelledError(error)) return;
      disposeDocument();
      resetView();
      showError(error);
      reportError(error);
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    generation += 1;
    docGen += 1;
    teardownObservers();
    cancelAllRenderTasks();
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    if (resizeRaf) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    if (scrollRaf) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    for (const dispose of listenerDisposers.splice(0)) {
      try {
        dispose();
      } catch {
        // Listener already gone.
      }
    }
    if (fullscreenElement() === root) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) {
        try {
          const result = exit.call(document);
          if (result && typeof result.catch === "function") result.catch(() => {});
        } catch {
          // Ignore.
        }
      }
    }
    disposeDocument();
    slots = [];
    thumbs = [];
    visiblePages = new Set();
    visibleThumbs = new Set();
    pagePromises = new Map();
    naturalDims = [];
    pagesEl.replaceChildren();
    thumbsEl.replaceChildren();
    root.remove();
    container.replaceChildren();
  }

  loadingOverlay.hidden = true;
  syncSidebar();
  updatePageIndicator();
  updateZoomReadout();
  updateFitButtons();
  updateControls();

  return { open, destroy };
}
