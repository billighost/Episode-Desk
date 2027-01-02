// Browser + API verification for the navbar docked search, recent searches,
// movies typeahead suggestions, focus release, Firn Theater nav popover,
// Add-folder picker/warm plumbing, and the selection-dock header offset.
//
// Runs against a real createDeskServer on port 4395 with an unreachable
// catalogue fixture (site/moviesSite = http://127.0.0.1:1/) so no external
// network is needed. Only the picker, suggestions, and one movie-detail
// response are stubbed at the browser layer.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

const candidates = [
  process.env.BRAVE_PATH,
  path.join(
    process.env.ProgramFiles || "C:\\Program Files",
    "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ),
  path.join(
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ),
  path.join(
    process.env.LOCALAPPDATA || "",
    "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ),
  path.join(
    process.env.ProgramFiles || "C:\\Program Files",
    "Microsoft\\Edge\\Application\\msedge.exe",
  ),
  path.join(
    process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    "Microsoft\\Edge\\Application\\msedge.exe",
  ),
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate a Chromium browser for verification.");

function assertNear(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} (expected ${expected} ± ${tolerance}, got ${actual})`,
  );
}

// ---------------------------------------------------------------------------
// 1. Built assets fresh + required feature tokens
// ---------------------------------------------------------------------------
{
  const publicDir = path.join(repoRoot, "public");
  const webDir = path.join(repoRoot, "web");
  async function walk(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await walk(full)));
      else out.push(full);
    }
    return out;
  }
  const webFiles = await walk(webDir);
  let newestWeb = { mtimeMs: 0, file: "" };
  for (const file of webFiles) {
    const st = await stat(file);
    if (st.mtimeMs > newestWeb.mtimeMs) {
      newestWeb = { mtimeMs: st.mtimeMs, file: path.relative(repoRoot, file) };
    }
  }

  const jsPath = path.join(publicDir, "desk.js");
  const cssPath = path.join(publicDir, "desk.css");
  const htmlPath = path.join(publicDir, "index.html");
  const [js, css, html, jsStat, cssStat] = await Promise.all([
    readFile(jsPath, "utf8"),
    readFile(cssPath, "utf8"),
    readFile(htmlPath, "utf8"),
    stat(jsPath),
    stat(cssPath),
  ]);

  const stale = [];
  if (jsStat.mtimeMs + 1 < newestWeb.mtimeMs) {
    stale.push(
      `public/desk.js (${jsStat.mtime.toISOString()}) is older than ${newestWeb.file} (${new Date(newestWeb.mtimeMs).toISOString()})`,
    );
  }
  if (cssStat.mtimeMs + 1 < newestWeb.mtimeMs) {
    stale.push(
      `public/desk.css (${cssStat.mtime.toISOString()}) is older than ${newestWeb.file} (${new Date(newestWeb.mtimeMs).toISOString()})`,
    );
  }
  assert.deepEqual(
    stale,
    [],
    `Built assets are STALE — run npm run build before verifying:\n  ${stale.join("\n  ")}`,
  );

  const webIndex = await readFile(path.join(webDir, "index.html"), "utf8");
  assert.equal(
    html,
    webIndex,
    "public/index.html drifted from web/index.html — rebuild the desk",
  );

  const requiredJsTokens = [
    "search-docked",
    "theater-nav-pop",
    "picker/warm",
    "nav-suggest-panel",
    "Recent searches",
    "theater-add-btn",
    "Wi-Fi theater is off",
    "/api/theater/qr.svg",
  ];
  for (const token of requiredJsTokens) {
    assert.ok(
      js.includes(token),
      `public/desk.js is stale: missing token ${JSON.stringify(token)} (rebuild with npm run build)`,
    );
  }
  const requiredCssTokens = [
    "search-docked",
    "theater-nav-pop",
    "nav-suggest-panel",
    "selection-dock",
    "--navbar-height",
  ];
  for (const token of requiredCssTokens) {
    assert.ok(
      css.includes(token),
      `public/desk.css is stale: missing token ${JSON.stringify(token)} (rebuild with npm run build)`,
    );
  }
  assert.match(
    css,
    /@media\s*\(\s*max-width:\s*1200px\s*\)/,
    "public/desk.css is stale: missing the max-width: 1200px navbar breakpoint",
  );
  assert.match(
    css,
    /@media\s*\(\s*max-width:\s*420px\s*\)/,
    "public/desk.css is stale: missing the max-width: 420px navbar breakpoint",
  );
  assert.match(html, /\/desk\.js/, "public/index.html does not load /desk.js");
  assert.match(html, /\/desk\.css/, "public/index.html does not load /desk.css");
  const combined = js + "\n" + css + "\n" + html;
  for (const token of ["search-docked", "theater-nav-pop", "picker/warm"]) {
    assert.ok(
      combined.includes(token),
      `Built assets are stale: ${JSON.stringify(token)} is absent from public/*`,
    );
  }
  console.log(
    "  [ok] built assets fresh and contain docked-search, theater-popover, picker/warm tokens",
  );
}

// ---------------------------------------------------------------------------
// Desk server (port 4395) with unreachable catalogue origins
// ---------------------------------------------------------------------------
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-navbar-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const profileDir = path.join(tempRoot, "profile");
await mkdir(deskFolder, { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });
const stateFile = path.join(tempRoot, "queue-v2.json");

const unavailableBrave = {
  withCatalogTab: async () => {
    throw Object.assign(Error("Open your usual Brave window, then click Retry."), {
      code: "BRAVE_SESSION_UNAVAILABLE",
    });
  },
  withDownloadTab: async () => {
    throw Object.assign(Error("Open your usual Brave window, then click Retry."), {
      code: "BRAVE_SESSION_UNAVAILABLE",
    });
  },
  disconnect: async () => {},
  getStatus: async () => ({
    connected: false,
    inspectUrl: "brave://inspect/#remote-debugging",
  }),
  launchBrave: async () => ({ connected: false, message: "opened" }),
  focusWorkTab: async () => true,
};

const appPort = 4395;
const appOrigin = `http://127.0.0.1:${appPort}`;
const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: "http://127.0.0.1:1/",
  moviesSite: "http://127.0.0.1:1/",
  braveSession: unavailableBrave,
  onFileAction: async () => {},
});
await new Promise((resolve) => desk.server.listen(appPort, "127.0.0.1", resolve));

const postApi = (route, body = {}, origin = appOrigin) =>
  fetch(appOrigin + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });

let context = null;
const pageErrors = [];
try {
  // -------------------------------------------------------------------------
  // 6a. Picker warm API checks (same-origin ok, cross-origin rejected)
  // -------------------------------------------------------------------------
  const warmOk = await postApi("/api/system/picker/warm");
  assert.equal(warmOk.status, 200, "same-origin picker/warm returns 200");
  assert.deepEqual(
    await warmOk.json(),
    { ok: true },
    "same-origin picker/warm returns {ok:true}",
  );
  const warmEvil = await postApi(
    "/api/system/picker/warm",
    {},
    "http://evil.example",
  );
  assert.equal(
    warmEvil.status,
    403,
    "cross-origin picker/warm is rejected with 403",
  );
  console.log(
    "  [ok] picker/warm API: same-origin {ok:true}, cross-origin 403",
  );

  context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: true,
    viewport: { width: 1280, height: 800 },
  });

  // Seed recents and capture navigator.clipboard.writeText for the copy button.
  await context.addInitScript(() => {
    // Exercise the extra File control that only Windows/Linux desktop renders.
    window.__TAURI_INTERNALS__ = { invoke: async () => undefined };
    try {
      if (!window.localStorage.getItem("episode-desk-recent-searches")) {
        window.localStorage.setItem(
          "episode-desk-recent-searches",
          JSON.stringify(["naruto", "one piece"]),
        );
      }
    } catch {}
    try {
      window.__clipboardWrites = window.__clipboardWrites || [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.__clipboardWrites = window.__clipboardWrites || [];
            window.__clipboardWrites.push(String(text));
          },
          readText: async () => "",
        },
      });
    } catch {}
  });

  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") pageErrors.push("console: " + m.text());
  });

  await page.goto(appOrigin, { waitUntil: "domcontentloaded" });
  await page.locator(".hero-search-shell input").waitFor({
    state: "visible",
    timeout: 15000,
  });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    document.body.style.minHeight = "2400px";
  });

  const metrics = () =>
    page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
      };
      const headerEl = document.querySelector(".firn-navbar");
      const innerEl = document.querySelector(".firn-navbar-inner");
      const innerStyle = innerEl ? getComputedStyle(innerEl) : null;
      const slotEl = document.querySelector(".nav-search-slot");
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scrollY: window.scrollY,
        header: headerEl
          ? {
              classes: String(headerEl.className),
              rect: rect(".firn-navbar"),
            }
          : null,
        inner: rect(".firn-navbar-inner"),
        paddingLeft: innerStyle ? parseFloat(innerStyle.paddingLeft) : null,
        paddingRight: innerStyle ? parseFloat(innerStyle.paddingRight) : null,
        box: rect(".nav-search-box"),
        start: rect(
          getComputedStyle(document.querySelector(".nav-start-cluster")).display === "contents"
            ? ".brand-lockup"
            : ".nav-start-cluster",
        ),
        sources: rect(".provider-rail"),
        actions: rect(".nav-actions"),
        slotVisibleClass: Boolean(document.querySelector(".nav-search-slot.visible")),
        slotDisplay: slotEl ? getComputedStyle(slotEl).display : null,
        slotAriaHidden: slotEl ? slotEl.getAttribute("aria-hidden") : null,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
      };
    });

  const waitDockVisible = async () => {
    await page.waitForFunction(
      () =>
        Boolean(document.querySelector(".nav-search-slot.visible")) &&
        Boolean(
          document.querySelector(".firn-navbar")?.classList.contains("search-docked"),
        ),
      null,
      { timeout: 5000 },
    );
    await delay(380);
  };
  const waitDockHidden = async () => {
    await page.waitForFunction(
      () =>
        !document.querySelector(".firn-navbar")?.classList.contains("search-docked") &&
        !document.querySelector(".nav-search-slot.visible"),
      null,
      { timeout: 5000 },
    );
    await delay(140);
  };

  // -------------------------------------------------------------------------
  // 2. Responsive docked search
  // -------------------------------------------------------------------------
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 400));
  await waitDockVisible();
  let m = await metrics();
  assert.ok(m.scrollY >= 300, `page scrolled down for dock test (scrollY=${m.scrollY})`);
  assert.ok(
    m.header.classes.includes("search-docked"),
    `header gains .search-docked when docked (class="${m.header.classes}")`,
  );
  assert.ok(m.slotVisibleClass, ".nav-search-slot.visible is present when docked");
  assert.ok(m.box && m.start && m.actions, "navbar boxes are measurable");
  assertNear(m.header.rect.top, 0, 1, "header stays sticky at the top");
  assert.ok(
    m.box.left >= m.start.right - 1,
    `1280px: search box does not overlap start cluster (box.left=${m.box.left}, start.right=${m.start.right})`,
  );
  assert.ok(
    m.box.right <= m.actions.left + 1,
    `1280px: search box does not overlap actions (box.right=${m.box.right}, actions.left=${m.actions.left})`,
  );
  assert.ok(
    m.box.top < m.start.bottom && m.box.bottom > m.start.top,
    `1280px: search box shares a row with start cluster (box=${m.box.top}..${m.box.bottom}, start=${m.start.top}..${m.start.bottom})`,
  );
  assert.ok(
    m.box.top < m.actions.bottom && m.box.bottom > m.actions.top,
    `1280px: search box shares a row with actions (box=${m.box.top}..${m.box.bottom}, actions=${m.actions.top}..${m.actions.bottom})`,
  );
  const mid = (r) => (r.top + r.bottom) / 2;
  assertNear(mid(m.box), mid(m.start), 6, "1280px: search box vertically centered with start cluster");
  assertNear(mid(m.box), mid(m.actions), 6, "1280px: search box vertically centered with actions");

  for (const width of [1201, 1200, 1100, 961, 960, 900, 801, 800, 720, 561, 560, 420, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 400));
    await page.waitForFunction(
      () =>
        window.scrollY > 100 &&
        Boolean(document.querySelector(".nav-search-slot.visible")),
      null,
      { timeout: 4000 },
    );
    await delay(380);
    await page.locator(".nav-search-slot").evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {})));
    });
    m = await metrics();
    const vw = m.viewport.width;
    assert.ok(
      m.header.classes.includes("search-docked"),
      `${width}px: header keeps .search-docked while scrolled (class="${m.header.classes}")`,
    );
    assert.ok(m.slotVisibleClass, `${width}px: docked slot remains visible`);
    assert.ok(m.box && m.start && m.actions, `${width}px: navbar boxes measurable`);
    assert.ok(m.scrollY > 100, `${width}px: page still scrolled (scrollY=${m.scrollY})`);
    assertNear(m.header.rect.top, 0, 1, `${width}px: header still sticky at top`);
    if (width > 1200) {
      assert.ok(m.box.width >= 220, `${width}px: inline search retains usable width`);
      assert.ok(m.box.left >= m.start.right - 1 && m.box.right <= m.actions.left + 1, `${width}px: inline search fits between navigation and actions (${JSON.stringify(m)})`);
      continue;
    }
    assert.ok(
      m.paddingLeft >= 11.5 && m.paddingLeft <= 52.5,
      `${width}px: header inner left padding within 12–52px (got ${m.paddingLeft})`,
    );
    assert.ok(
      m.paddingRight >= 11.5 && m.paddingRight <= 52.5,
      `${width}px: header inner right padding within 12–52px (got ${m.paddingRight})`,
    );
    assert.ok(
      m.box.top >= Math.max(m.start.bottom, m.actions.bottom, m.sources.bottom) - 1,
      `${width}px: docked search sits below the top row (box.top=${m.box.top}, start.bottom=${m.start.bottom}, actions.bottom=${m.actions.bottom})`,
    );
    assertNear(m.box.left, m.paddingLeft, 2.5, `${width}px: search box left edge aligns with inner padding`);
    assertNear(
      vw - m.box.right,
      m.paddingRight,
      2.5,
      `${width}px: search box right edge aligns with inner padding`,
    );
    assert.ok(
      m.box.width > vw * 0.6,
      `${width}px: search box spans >60% of viewport (box.width=${m.box.width}, vw=${vw})`,
    );
    assert.ok(
      Math.max(m.scrollWidth, m.bodyScrollWidth) <= vw + 1,
      `${width}px: no horizontal overflow (scrollWidth=${Math.max(m.scrollWidth, m.bodyScrollWidth)}, vw=${vw})`,
    );
    assert.ok(
      m.start.right <= m.actions.left + 1,
      `${width}px: start cluster does not overlap actions (start.right=${m.start.right}, actions.left=${m.actions.left})`,
    );
    assert.ok(
      m.start.left >= -1 && m.actions.right <= vw + 1,
      `${width}px: start/actions stay inside viewport (start.left=${m.start.left}, actions.right=${m.actions.right})`,
    );
    const tabs = await page.locator(".provider-tab").evaluateAll((elements) => elements.map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, clipped: el.scrollWidth > el.clientWidth + 1 };
    }));
    assert.ok(tabs.every((tab) => tab.left >= m.sources.left && tab.right <= m.sources.right && !tab.clipped), `${width}px: every source tab is fully visible`);
  }
  console.log(
    "  [ok] responsive docked search with File menu: 320–1280px, all source tabs visible, no overflow/overlap",
  );

  for (const width of [900, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await waitDockHidden();
    await delay(320);
    m = await metrics();
    assert.ok(
      !m.header.classes.includes("search-docked"),
      `${width}px top: header drops .search-docked (class="${m.header.classes}")`,
    );
    assert.ok(!m.slotVisibleClass, `${width}px top: .nav-search-slot.visible is absent`);
    assert.equal(
      m.slotDisplay,
      "none",
      `${width}px top: hidden docked slot is display:none`,
    );
    assert.equal(
      await page.locator(".nav-search-slot").isVisible(),
      false,
      `${width}px top: .nav-search-slot is not visible`,
    );
    assertNear(
      m.header.rect.height,
      width > 960 ? 68 : 56 + m.sources.height + 10 + 1,
      2,
      `${width}px top: header fits its navigation rows (got ${m.header.rect.height})`,
    );
    assert.ok(
      Math.max(m.scrollWidth, m.bodyScrollWidth) <= width + 1,
      `${width}px top: no horizontal overflow`,
    );
    assert.ok(
      m.start.right <= m.actions.left + 1,
      `${width}px top: start cluster and actions do not overlap`,
    );
  }
  console.log(
    "  [ok] scrolled back to top: search row collapses at 900/390px",
  );

  for (const width of [1280, 800, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => window.scrollTo(0, 400));
    await waitDockVisible();
    const trigger = page.getByRole("button", { name: "Episode Desk menu" });
    await trigger.focus();
    await trigger.press("ArrowDown");
    const menu = page.getByRole("menu", { name: "File", exact: true });
    await menu.waitFor({ state: "visible" });
    const bounds = await menu.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, `${width}px: File menu stays in viewport`);
    const item = menu.getByRole("menuitem").first();
    assert.ok(await item.evaluate((el) => document.activeElement === el), "File menu receives keyboard focus");
    assert.ok(await item.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), `${width}px: File menu is above docked search and tabs`);
    await page.keyboard.press("Escape");
    assert.ok(await trigger.evaluate((el) => document.activeElement === el), "Escape restores File trigger focus");
    if (process.env.NAVBAR_SCREENSHOTS) {
      await page.screenshot({ path: path.join(tempRoot, `navbar-${width}.png`) });
    }
  }
  console.log("  [ok] File menu: viewport bounds, layering, keyboard open/close at desktop and mobile widths");
  if (process.env.NAVBAR_SCREENSHOTS) console.log(`  Screenshots: ${tempRoot}`);

  // Layout stress: reserve the same space as a busy queue with a large badge.
  await page.evaluate(() => {
    const queue = document.querySelector(".queue-trigger-btn");
    for (const [className, value] of [["queue-live-percent", "100%"], ["queue-badge-dot", "999"]]) {
      const span = document.createElement("span");
      span.className = className;
      span.textContent = value;
      span.dataset.layoutProbe = "true";
      queue.append(span);
    }
  });
  const originalStyle = await page.evaluate(() => document.documentElement.dataset.uiStyle);
  for (const style of ["hybrid", "glass", "relic"]) {
    await page.evaluate((value) => { document.documentElement.dataset.uiStyle = value; }, style);
    for (const width of [1440, 1201, 961, 960, 900, 801, 800, 561, 560, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.locator(".nav-search-slot").evaluate(async (el) => {
        await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {})));
      });
      m = await metrics();
      assert.ok(m.actions.right <= width + 1 && m.start.right <= m.actions.left + 1, `${style} ${width}px: busy queue fits beside navigation`);
      assert.ok(width > 1200
        ? m.box.left >= m.start.right - 1 && m.box.right <= m.actions.left + 1 && m.box.width >= 220
        : m.box.top >= Math.max(m.start.bottom, m.actions.bottom, m.sources.bottom) - 1, `${style} ${width}px: busy queue does not overlap search`);
    }
  }
  await page.evaluate((value) => {
    document.documentElement.dataset.uiStyle = value;
    document.querySelectorAll("[data-layout-probe]").forEach((el) => el.remove());
  }, originalStyle);
  console.log("  [ok] busy queue with 999 badge: no overlap in hybrid/glass/relic at 320–1440px");

  // -------------------------------------------------------------------------
  // 3. Recents + suggestions in docked search
  // -------------------------------------------------------------------------
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 400));
  await waitDockVisible();
  await page.evaluate(() =>
    window.localStorage.setItem(
      "episode-desk-recent-searches",
      JSON.stringify(["naruto", "one piece"]),
    ),
  );
  const navInput = page.locator(".nav-search-box input");
  assert.equal(await navInput.inputValue(), "", "docked input starts empty");
  await navInput.click();
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });
  assert.match(
    await page.locator(".nav-suggest-panel").innerText(),
    /recent searches/i,
    "docked recents panel shows Recent searches",
  );
  let chips = await page
    .locator(".nav-suggest-panel .hero-suggest-chip")
    .allInnerTexts();
  assert.deepEqual(
    chips.map((s) => s.trim()),
    ["naruto", "one piece"],
    "docked recents show seeded chips in order",
  );
  assert.equal(
    await page.locator(".nav-suggest-panel .link-clear").count(),
    1,
    "recents panel offers Clear",
  );

  // Click a chip -> query updates, panel closes, chip moves to front.
  await page
    .locator(".nav-suggest-panel .hero-suggest-chip", { hasText: "one piece" })
    .click();
  await page.waitForFunction(
    () => document.querySelector(".nav-search-box input")?.value === "one piece",
    null,
    { timeout: 2000 },
  );
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });
  let stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("episode-desk-recent-searches") || "[]"),
  );
  assert.deepEqual(
    stored,
    ["one piece", "naruto"],
    "clicking a chip remembers it first in localStorage",
  );

  // Clear input & refocus -> moved chip is first.
  await page.locator(".nav-search-box .search-clear-btn").click();
  await page.waitForFunction(
    () => document.querySelector(".nav-search-box input")?.value === "",
    null,
    { timeout: 2000 },
  );
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });
  chips = await page
    .locator(".nav-suggest-panel .hero-suggest-chip")
    .allInnerTexts();
  assert.deepEqual(
    chips.map((s) => s.trim()),
    ["one piece", "naruto"],
    "recently searched chip moved first after clearing/refocusing",
  );

  // Outside mousedown closes the panel.
  await page.locator(".nav-brand-divider").click();
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });

  // Escape closes the panel.
  await navInput.click();
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });

  // Clicking an already-focused input reopens the closed panel (onClick path).
  await navInput.click();
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".nav-search-box input"),
    ),
    true,
    "docked input is focused before the already-focused click check",
  );
  await page.evaluate(() =>
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".nav-search-box input"),
    ),
    true,
    "document Escape closes the panel while keeping input focus",
  );
  await navInput.click();
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });

  // Clear button empties storage and hides chips/panel.
  await page.locator(".nav-suggest-panel .link-clear").click();
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });
  assert.equal(
    await page.evaluate(() => localStorage.getItem("episode-desk-recent-searches")),
    null,
    "Clear removes episode-desk-recent-searches from localStorage",
  );
  assert.equal(
    await page.locator(".nav-suggest-chip").count(),
    0,
    "Clear hides the recent chips",
  );

  // Enter with a query persists it to localStorage.
  await navInput.fill("bleach");
  await page.keyboard.press("Enter");
  stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("episode-desk-recent-searches") || "[]"),
  );
  assert.equal(stored[0], "bleach", "Enter persists the query to localStorage");
  assert.equal(await navInput.inputValue(), "bleach", "Enter keeps the query text");
  assert.equal(
    await page.locator(".nav-suggest-panel").count(),
    0,
    "panel stays closed after Enter",
  );

  // Clear the query -> bleach shows as the only recent; close for the hero test.
  await page.locator(".nav-search-box .search-clear-btn").click();
  await page.waitForFunction(
    () => document.querySelector(".nav-search-box input")?.value === "",
    null,
    { timeout: 2000 },
  );
  await page.locator(".nav-suggest-panel").waitFor({ state: "visible", timeout: 2000 });
  chips = await page
    .locator(".nav-suggest-panel .hero-suggest-chip")
    .allInnerTexts();
  assert.deepEqual(
    chips.map((s) => s.trim()),
    ["bleach"],
    "Remembered query appears as a recent chip",
  );
  await page.keyboard.press("Escape");

  // HeroSearch recent panel still works at scroll top.
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitDockHidden();
  await delay(300);
  const heroInput = page.locator(".hero-search-shell input");
  const heroPanel = page.locator(".hero-search-shell .hero-suggest-panel");
  await heroInput.click();
  await heroPanel.waitFor({ state: "visible", timeout: 2000 });
  assert.match(
    await heroPanel.innerText(),
    /recent searches/i,
    "hero recents panel shows Recent searches at the top",
  );
  const heroChips = await heroPanel.locator(".hero-suggest-chip").allInnerTexts();
  assert.ok(
    heroChips.map((s) => s.trim()).includes("bleach"),
    `hero recents show the remembered query (got ${JSON.stringify(heroChips)})`,
  );
  await heroPanel
    .locator(".hero-suggest-chip", { hasText: "bleach" })
    .click();
  await page.waitForFunction(
    () => document.querySelector(".hero-search-shell input")?.value === "bleach",
    null,
    { timeout: 2000 },
  );
  await page.locator(".hero-search-shell .search-clear-btn").click();
  await page.waitForFunction(
    () => document.querySelector(".hero-search-shell input")?.value === "",
    null,
    { timeout: 2000 },
  );
  await page.keyboard.press("Escape");
  console.log(
    "  [ok] docked + hero recent searches: chips, Clear, Enter persistence, outside mousedown/Escape close, already-focused reopen",
  );

  // Movies typeahead suggestions in the docked search.
  const suggestRequests = [];
  await page.route("**/api/movies/suggest*", async (route) => {
    const u = new URL(route.request().url());
    const q = (u.searchParams.get("q") || "").toLowerCase();
    suggestRequests.push(q);
    const items = q.startsWith("fri")
      ? ["Frieren", "Frieren: Beyond Journey's End"]
      : [];
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items }),
    });
  });

  await page.getByRole("tab", { name: "Movies & Series" }).click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('.provider-tab[data-tab-value="movies"]')
        ?.getAttribute("aria-selected") === "true",
    null,
    { timeout: 5000 },
  );
  await page.waitForFunction(() => window.scrollY <= 2, null, { timeout: 3000 }).catch(() => {});
  await delay(200);
  await page.evaluate(() => window.scrollTo(0, 400));
  await waitDockVisible();
  assert.equal(await navInput.inputValue(), "", "movies docked input starts empty");
  await navInput.click();
  await navInput.fill("fri");
  await page
    .locator(".nav-suggest-panel .hero-suggest-row")
    .first()
    .waitFor({ state: "visible", timeout: 4000 });
  let rows = await page
    .locator(".nav-suggest-panel .hero-suggest-row")
    .allInnerTexts();
  assert.deepEqual(
    rows.map((s) => s.trim()),
    ["Frieren", "Frieren: Beyond Journey's End"],
    "movies suggestions appear after debounce in docked search",
  );

  // Enter closes the panel but keeps focus; clicking the focused input reopens it.
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".nav-search-box input"),
    ),
    true,
    "docked input is focused before Enter",
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".nav-search-box input"),
    ),
    true,
    "Enter keeps focus on the docked input",
  );
  await navInput.click();
  await page
    .locator(".nav-suggest-panel .hero-suggest-row")
    .first()
    .waitFor({ state: "visible", timeout: 4000 });

  // Click a suggestion -> query set, panel closes.
  await page
    .locator(".nav-suggest-panel .hero-suggest-row", {
      hasText: "Frieren: Beyond Journey's End",
    })
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector(".nav-search-box input")?.value ===
      "Frieren: Beyond Journey's End",
    null,
    { timeout: 2000 },
  );
  await page.waitForFunction(() => !document.querySelector(".nav-suggest-panel"), null, {
    timeout: 2000,
  });
  stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("episode-desk-recent-searches") || "[]"),
  );
  assert.equal(
    stored[0],
    "Frieren: Beyond Journey's End",
    "clicking a suggestion remembers it",
  );

  // Non-matching query -> no rows / panel hidden.
  await navInput.fill("zzz");
  await delay(700);
  assert.equal(
    await page.locator(".nav-suggest-panel").count(),
    0,
    "non-matching query hides the suggestion panel",
  );
  assert.equal(
    await page.locator(".nav-suggest-panel .hero-suggest-row").count(),
    0,
    "non-matching query renders no suggestion rows",
  );
  assert.ok(
    suggestRequests.includes("zzz"),
    `suggest endpoint was queried for the non-matching query (got ${JSON.stringify(suggestRequests)})`,
  );
  console.log(
    "  [ok] movies docked suggestions: debounce, reopen on focused click, click commits and closes, non-match hides",
  );

  // -------------------------------------------------------------------------
  // 4. Focus release when the docked search hides (>1200px wide)
  // -------------------------------------------------------------------------
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => window.scrollTo(0, 400));
  await waitDockVisible();
  assert.equal(
    await page.evaluate(() => Boolean(document.querySelector(".nav-search-slot.visible"))),
    true,
    "slot visible before focus-release check",
  );
  await navInput.click();
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".nav-search-box input"),
    ),
    true,
    "docked input focused while scrolled",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await waitDockHidden();
  await delay(180);
  const activeInfo = await page.evaluate(() => {
    const a = document.activeElement;
    return {
      tag: a?.tagName || null,
      cls: a?.className ? String(a.className) : "",
      isDocked: a === document.querySelector(".nav-search-box input"),
      isHero: a === document.querySelector(".hero-search-shell input"),
    };
  });
  assert.equal(
    activeInfo.isDocked,
    false,
    `hidden docked input must release focus (still active: ${JSON.stringify(activeInfo)})`,
  );
  assert.equal(
    await page.evaluate(
      () => Boolean(document.querySelector(".nav-search-slot.visible")),
    ),
    false,
    "slot is not visible at top at 1280px",
  );
  await page.keyboard.press("/");
  await page.waitForFunction(
    () => document.activeElement === document.querySelector(".hero-search-shell input"),
    null,
    { timeout: 2000 },
  );
  assert.equal(
    await page.evaluate(
      () => document.activeElement === document.querySelector(".hero-search-shell input"),
    ),
    true,
    "'/' focuses the hero input when the docked slot is hidden",
  );
  console.log(
    "  [ok] hidden docked search releases focus at 1280px; '/' focuses the hero input",
  );

  // -------------------------------------------------------------------------
  // 5. TheaterControl popover
  // -------------------------------------------------------------------------
  const theaterWrap = page.locator(".theater-nav-wrap");
  const theaterBtn = page.locator(".theater-nav-btn");
  const pop = page.locator(".theater-nav-pop");
  assert.equal(
    (await theaterBtn.innerText()).trim(),
    "",
    "theater button is icon-only (no text)",
  );
  assert.equal(
    await theaterBtn.locator("svg").count(),
    1,
    "theater button carries exactly one icon svg",
  );
  assert.equal(
    await theaterBtn.getAttribute("aria-pressed"),
    "false",
    "theater off: aria-pressed false",
  );
  assert.equal(
    await theaterBtn.getAttribute("aria-expanded"),
    "false",
    "theater popover closed: aria-expanded false",
  );

  await theaterWrap.hover();
  await pop.waitFor({ state: "visible", timeout: 2000 });
  assert.equal(
    await theaterBtn.getAttribute("aria-expanded"),
    "true",
    "hover opens popover: aria-expanded true",
  );
  assert.match(
    await pop.innerText(),
    /Wi-Fi theater is off/,
    "off popover explains theater is off",
  );
  assert.equal(await pop.locator("img").count(), 0, "off popover has no QR image");

  // Turn theater on.
  await theaterBtn.click();
  await page.waitForFunction(
    () => document.querySelector(".theater-nav-btn")?.getAttribute("aria-pressed") === "true",
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(
    () => document.querySelector(".theater-nav-btn")?.getAttribute("aria-busy") !== "true",
    null,
    { timeout: 10000 },
  );
  await page.locator(".theater-nav-dot").waitFor({ state: "visible", timeout: 5000 });
  if (!(await pop.isVisible().catch(() => false))) {
    await theaterWrap.hover();
    await pop.waitFor({ state: "visible", timeout: 3000 });
  }

  const stateOn = await (await fetch(`${appOrigin}/api/state`)).json();
  const theaterInfo = stateOn.theater;
  assert.ok(theaterInfo?.active, "server reports theater active");
  assert.match(theaterInfo.pin, /^\d{4}$/, "theater pin is 4 digits");
  assert.match(
    theaterInfo.lanUrl,
    /^http:\/\/.+:\d+\/\?pin=\d{4}$/,
    `theater lanUrl embeds the pin (got ${theaterInfo.lanUrl})`,
  );
  assert.ok(
    theaterInfo.lanUrl.includes(theaterInfo.pin),
    "lanUrl contains the theater pin",
  );

  await page.locator(".theater-pop-live").waitFor({ state: "visible", timeout: 3000 });
  assert.match(await pop.innerText(), /Firn Theater is live/, "live popover title");
  const urlText = (await pop.locator(".theater-pop-url").innerText()).trim();
  assert.equal(
    urlText,
    theaterInfo.lanUrl,
    "popover URL text matches theater lanUrl (with PIN)",
  );
  const pinText = (await pop.locator(".theater-pop-pin strong").innerText()).trim();
  assert.equal(pinText, theaterInfo.pin, "popover PIN matches theater PIN");
  assert.match(pinText, /^\d{4}$/, "popover PIN is 4 digits");

  const qr = pop.locator("img.theater-pop-qr");
  await qr.waitFor({ state: "visible", timeout: 3000 });
  const qrSrc = await qr.getAttribute("src");
  assert.ok(
    qrSrc && qrSrc.includes("/api/theater/qr.svg"),
    `QR image src points at /api/theater/qr.svg (got ${qrSrc})`,
  );
  assert.equal(
    new URL(qrSrc, appOrigin).searchParams.get("pin"),
    theaterInfo.pin,
    "QR src query carries the theater PIN",
  );
  await page.waitForFunction(
    () => {
      const img = document.querySelector(".theater-pop-qr");
      return Boolean(img) && img.complete && img.naturalWidth > 0;
    },
    null,
    { timeout: 5000 },
  );
  const qrDims = await qr.evaluate((img) => ({
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
  }));
  assert.ok(
    qrDims.naturalWidth > 0,
    `QR image decoded (naturalWidth=${qrDims.naturalWidth})`,
  );

  // Copy link writes lanUrl to the clipboard and flips label to Copied.
  await pop.locator(".theater-pop-copy").click();
  await page.waitForFunction(
    () => /Copied/i.test(document.querySelector(".theater-pop-copy")?.textContent || ""),
    null,
    { timeout: 2000 },
  );
  const clipboardWrites = await page.evaluate(() => window.__clipboardWrites || []);
  assert.equal(
    clipboardWrites[clipboardWrites.length - 1],
    theaterInfo.lanUrl,
    "Copy link writes the theater lanUrl to the clipboard",
  );

  // Open link targets _blank with the lanUrl.
  const openLink = pop.locator(".theater-pop-open");
  assert.equal(
    await openLink.getAttribute("target"),
    "_blank",
    "Open link has target=_blank",
  );
  const openHref = await openLink.getAttribute("href");
  assert.equal(
    openHref,
    theaterInfo.lanUrl,
    `Open link href equals the theater lanUrl (got ${openHref})`,
  );

  // Pointer moving from the button into the popover keeps it open.
  const btnBox = await theaterBtn.boundingBox();
  const popBox = await pop.boundingBox();
  assert.ok(btnBox && popBox, "theater button and popover have boxes");
  await page.mouse.move(btnBox.x + btnBox.width / 2, btnBox.y + btnBox.height / 2);
  await delay(60);
  await page.mouse.move(
    popBox.x + popBox.width / 2,
    popBox.y + Math.min(30, popBox.height / 2),
    { steps: 10 },
  );
  await delay(360);
  assert.equal(
    await pop.isVisible(),
    true,
    "popover stays open when moving the pointer from the button into it",
  );

  // Clicking the non-focusable QR image keeps it open while hovered.
  const qrFocus = await qr.evaluate((el) => ({
    tag: el.tagName,
    hasTabindex: el.hasAttribute("tabindex"),
  }));
  assert.equal(qrFocus.hasTabindex, false, "QR image has no tabindex");
  await qr.click();
  await delay(360);
  assert.equal(
    await pop.isVisible(),
    true,
    "popover stays open clicking the non-focusable QR image while hovered",
  );
  assert.equal(
    await page.evaluate(() => document.activeElement?.tagName !== "IMG"),
    true,
    "QR image click does not focus the image",
  );

  // Escape closes.
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden", timeout: 2000 });
  assert.equal(
    await theaterBtn.getAttribute("aria-expanded"),
    "false",
    "Escape closes popover: aria-expanded false",
  );

  // Outside click closes.
  await theaterWrap.hover();
  await pop.waitFor({ state: "visible", timeout: 2000 });
  assert.equal(
    await theaterBtn.getAttribute("aria-expanded"),
    "true",
    "reopen via hover: aria-expanded true",
  );
  await page.locator(".nav-brand-divider").click();
  await pop.waitFor({ state: "hidden", timeout: 2000 });
  assert.equal(
    await theaterBtn.getAttribute("aria-expanded"),
    "false",
    "outside click closes popover: aria-expanded false",
  );

  // Rotate PIN via the API; capture what the live popover shows. The assertion
  // is checked after the rest of the suite so every other section still runs.
  let livePinSync = null;
  const oldPin = theaterInfo.pin;
  let rotateRes = await postApi("/api/theater/pin", {});
  assert.equal(rotateRes.status, 200, "POST /api/theater/pin returns 200");
  let rotated = await rotateRes.json();
  let newPin = rotated.theater?.pin;
  if (newPin === oldPin) {
    rotateRes = await postApi("/api/theater/pin", {});
    rotated = await rotateRes.json();
    newPin = rotated.theater?.pin;
  }
  assert.match(newPin, /^\d{4}$/, "rotated PIN is 4 digits");
  assert.notEqual(newPin, oldPin, "rotated PIN differs from the old PIN");
  await theaterWrap.hover();
  await pop.waitFor({ state: "visible", timeout: 2000 });
  let observedSrc = null;
  let observedQueryPin = null;
  const rotationDeadline = Date.now() + 1800;
  while (Date.now() < rotationDeadline) {
    observedSrc = await qr.getAttribute("src").catch(() => null);
    observedQueryPin = observedSrc
      ? new URL(observedSrc, appOrigin).searchParams.get("pin")
      : null;
    if (observedQueryPin === newPin) break;
    await delay(80);
  }
  let displayedPinAfter = "";
  try {
    displayedPinAfter = (
      await pop.locator(".theater-pop-pin strong").innerText()
    ).trim();
  } catch {}
  let rotatedNaturalWidth = 0;
  if (observedQueryPin === newPin) {
    await page.waitForFunction(
      (pin) => {
        const img = document.querySelector(".theater-pop-qr");
        return (
          Boolean(img) &&
          img.complete &&
          img.naturalWidth > 0 &&
          new URL(img.src).searchParams.get("pin") === pin
        );
      },
      newPin,
      { timeout: 5000 },
    );
    rotatedNaturalWidth = await qr.evaluate((img) => img.naturalWidth);
  }
  livePinSync = {
    oldPin,
    newPin,
    observedQueryPin,
    observedSrc,
    displayedPinAfter,
    rotatedNaturalWidth,
  };

  // 390px viewport: popover stays horizontally within the viewport.
  await page.setViewportSize({ width: 390, height: 800 });
  await delay(260);
  if (!(await pop.isVisible().catch(() => false))) {
    await theaterWrap.hover();
    await pop.waitFor({ state: "visible", timeout: 2000 });
    await delay(160);
  }
  const popRect = await pop.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width };
  });
  const vw390 = await page.evaluate(() => window.innerWidth);
  assert.ok(
    popRect.left >= -0.5,
    `390px: popover left edge inside viewport (left=${popRect.left})`,
  );
  assert.ok(
    popRect.right <= vw390 + 0.5,
    `390px: popover right edge inside viewport (right=${popRect.right}, vw=${vw390})`,
  );
  assert.ok(
    popRect.width <= vw390 - 24 + 1,
    `390px: popover width respects 24px margin (width=${popRect.width})`,
  );
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden", timeout: 2000 });
  await page.setViewportSize({ width: 1280, height: 800 });
  await delay(160);
  console.log(
    "  [ok] theater nav popover: off/live states, QR+PIN, copy/open, hover persistence, Escape/outside close, 390px fit",
  );

  // -------------------------------------------------------------------------
  // 6. Add-folder plumbing (Settings drawer + picker speed + warm fetch)
  // -------------------------------------------------------------------------
  let warmRequests = 0;
  await page.route("**/api/system/picker/warm", async (route) => {
    warmRequests += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });

  let pickRequests = 0;
  let pickMode = "success";
  const pickedFolder = "C:\\Temp\\PickedSection";
  await page.route("**/api/system/pick-folder*", async (route) => {
    pickRequests += 1;
    if (pickMode === "success") {
      await delay(120);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ folder: pickedFolder }),
      });
    } else {
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({
          error: "The native folder picker is only available on Windows.",
        }),
      });
    }
  });

  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator(".side-drawer").waitFor({ state: "visible", timeout: 3000 });
  for (let i = 0; i < 40 && warmRequests < 1; i += 1) await delay(50);
  assert.equal(
    warmRequests,
    1,
    `opening Settings sends exactly one picker/warm request (got ${warmRequests})`,
  );

  const theaterSettings = page.locator(".theater-settings");
  await theaterSettings.scrollIntoViewIfNeeded();
  const addBtn = page.locator(".theater-add-btn");
  await addBtn.waitFor({ state: "visible", timeout: 3000 });
  assert.equal(
    (await addBtn.innerText()).trim(),
    "Add folder",
    "Add folder button ready before click",
  );

  const pickStart = Date.now();
  await addBtn.click();
  await page.waitForFunction(
    () => document.querySelector(".theater-add-btn")?.disabled === true,
    null,
    { timeout: 1000 },
  );
  const midDisabled = await addBtn.isDisabled();
  const midText = (await addBtn.innerText()).trim();
  assert.equal(
    midDisabled,
    true,
    "Add folder button briefly disables while the picker is open",
  );
  assert.match(
    midText,
    /Choosing…/,
    `Add folder shows Choosing… while picking (got "${midText}")`,
  );
  await page.waitForFunction(
    () => {
      const b = document.querySelector(".theater-add-btn");
      return Boolean(b) && !b.disabled && /Add folder/.test(b.innerText);
    },
    null,
    { timeout: 1500 },
  );
  const pickElapsed = Date.now() - pickStart;
  assert.ok(
    pickElapsed < 1500,
    `Add folder flow resolves quickly (took ${pickElapsed}ms)`,
  );
  assert.equal(await addBtn.isDisabled(), false, "Add folder re-enabled after pick");
  assert.equal(
    (await addBtn.innerText()).trim(),
    "Add folder",
    "no lingering Choosing… label after pick resolves",
  );
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".theater-folder-list .theater-folder-item span")].some(
        (s) => (s.textContent || "").includes("PickedSection"),
      ),
    null,
    { timeout: 2000 },
  );
  const folderListText = await page.locator(".theater-folder-list").innerText();
  assert.match(
    folderListText,
    /PickedSection/,
    "picked folder appears in .theater-folder-list",
  );

  const normalizedPicked = path.win32.normalize(pickedFolder).toLowerCase();
  let prefsFolders = [];
  let savedPref = false;
  for (let i = 0; i < 60; i += 1) {
    const snap = await (await fetch(`${appOrigin}/api/state`)).json();
    prefsFolders = snap.preferences?.theaterFolders || [];
    if (prefsFolders.some((f) => path.win32.normalize(f).toLowerCase() === normalizedPicked)) {
      savedPref = true;
      break;
    }
    await delay(100);
  }
  assert.ok(
    savedPref,
    `/api/state preferences.theaterFolders includes the picked folder (got ${JSON.stringify(prefsFolders)})`,
  );
  assert.equal(
    pickRequests,
    1,
    `one pick request was issued for the successful Add folder click (got ${pickRequests})`,
  );

  // Error response: button recovers, toast/error visible, no crash.
  pickMode = "error";
  const picksBeforeError = pickRequests;
  await addBtn.click();
  await page.locator(".firn-toast").waitFor({ state: "visible", timeout: 3000 });
  const toastText = await page.locator(".firn-toast").innerText();
  assert.match(
    toastText,
    /native folder picker is only available on Windows/i,
    `picker error surfaces an error toast (got ${JSON.stringify(toastText)})`,
  );
  await page.waitForFunction(
    () => {
      const b = document.querySelector(".theater-add-btn");
      return Boolean(b) && !b.disabled && /Add folder/.test(b.innerText);
    },
    null,
    { timeout: 1500 },
  );
  assert.equal(
    await addBtn.isDisabled(),
    false,
    "Add folder button is not stuck disabled after an error",
  );
  assert.equal(
    (await addBtn.innerText()).trim(),
    "Add folder",
    "Add folder label restored after an error",
  );
  assert.equal(
    pickRequests,
    picksBeforeError + 1,
    `error click issued exactly one pick request (got ${pickRequests - picksBeforeError})`,
  );
  assert.equal(
    await page.locator(".side-drawer").isVisible(),
    true,
    "Settings drawer stays usable after a picker error",
  );
  await page.getByRole("button", { name: "Close panel" }).click();
  await page.locator(".side-drawer").waitFor({ state: "hidden", timeout: 2000 });
  console.log(
    "  [ok] Settings Add folder: warm request, brief Choosing state, fast resolve, list+prefs save, error recovery",
  );

  // -------------------------------------------------------------------------
  // 7. Selection dock offset on a detail view at 1100px
  // -------------------------------------------------------------------------
  const mockMovie = {
    provider: "movies",
    session: "test-movie",
    subjectId: "subj-test",
    detailPath: "test-movie",
    searchQuery: "Test Movie",
    catalogueUrl: "http://127.0.0.1:1/movie",
    title: "Test Movie",
    japanese: null,
    synopsis: "A test movie used to verify the sticky selection dock offset.",
    poster: null,
    cover: null,
    type: "Movie",
    isMovie: true,
    status: "Released",
    season: null,
    activeSeason: 0,
    seasons: [],
    year: 2024,
    studio: null,
    score: 8.1,
    genres: [],
    subtitles: [],
    qualities: [
      { resolution: 1080, vipLocked: false, size: "1.2 GB", bytes: 1288490188 },
    ],
    episodes: [
      {
        number: 1,
        snapshot: null,
        duration: null,
        hasDub: false,
        playUrl: null,
        createdAt: null,
      },
    ],
  };
  await page.route("**/api/movies/item*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(mockMovie),
    });
  });
  await page.setViewportSize({ width: 1100, height: 820 });
  await page.goto(`${appOrigin}/#movies/test-movie`, { waitUntil: "domcontentloaded" });
  await page.locator(".selection-dock").waitFor({ state: "visible", timeout: 8000 });
  await page
    .locator(".series-title", { hasText: "Test Movie" })
    .waitFor({ state: "visible", timeout: 5000 });
  const dockInfo = await page.evaluate(() => {
    const el = document.querySelector(".selection-dock");
    if (!el) return null;
    const raw = getComputedStyle(el).top;
    const header = document.querySelector(".firn-navbar");
    return {
      raw,
      top: parseFloat(raw),
      headerHeight: header ? header.getBoundingClientRect().height : null,
      headerClasses: header ? String(header.className) : "",
    };
  });
  assert.ok(dockInfo, ".selection-dock exists on the detail view");
  assert.ok(
    Number.isFinite(dockInfo.top),
    `selection-dock computed top parses as a number (got ${dockInfo.raw})`,
  );
  assert.ok(
    dockInfo.top >= 120,
    `at 1100px selection-dock sticky top clears the 120px header (top=${dockInfo.raw}, header=${dockInfo.headerHeight}px)`,
  );
  if (dockInfo.headerHeight != null) {
    assert.ok(
      dockInfo.top >= dockInfo.headerHeight - 1,
      `selection-dock top >= header height (top=${dockInfo.top}, header=${dockInfo.headerHeight})`,
    );
  }
  console.log(
    `  [ok] selection-dock offset at 1100px: top=${dockInfo.raw} vs header ${dockInfo.headerHeight}px`,
  );

  // -------------------------------------------------------------------------
  // 8. Zero page errors (ignoring failed-resource/network noise)
  // -------------------------------------------------------------------------
  const meaningfulErrors = pageErrors.filter(
    (e) =>
      !/Failed to load resource|net::ERR|ERR_CONNECTION_REFUSED|Failed to fetch|Load failed/i.test(
        e,
      ),
  );
  assert.deepEqual(
    meaningfulErrors,
    [],
    `zero runtime page errors (raw page/console errors: ${JSON.stringify(pageErrors)})`,
  );
  console.log("  [ok] zero runtime page errors (resource/network noise filtered)");

  // Deferred POPOVER PIN-sync assertion (captured in section 5 above).
  assert.ok(livePinSync, "PIN rotation probe ran");
  assert.equal(
    livePinSync.observedQueryPin,
    livePinSync.newPin,
    `QR img src query updates after PIN rotation via POST /api/theater/pin (expected pin ${livePinSync.newPin}, got ${livePinSync.observedQueryPin}; displayed pin=${livePinSync.displayedPinAfter}; src=${livePinSync.observedSrc})`,
  );
  assert.ok(
    livePinSync.rotatedNaturalWidth > 0,
    `rotated QR image loads (naturalWidth=${livePinSync.rotatedNaturalWidth})`,
  );

  console.log(
    "PASS: Docked search, recents/suggestions, focus release, theater popover, add-folder plumbing, and selection-dock offset verified!",
  );
} finally {
  if (context) await context.close().catch(() => {});
  desk.server.closeAllConnections();
  await desk.stop();
}
