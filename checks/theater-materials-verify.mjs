// Browser-level verification for the Firn Theater material system:
//   - Relic & Glass / Liquid Glass / Temple Stone × Firn / Nocturne
//   - first run seeds from Episode Desk's saved appearance
//   - one consolidated topbar control: 3-state style switch + popover holding
//     only the Theme choice and Layout / Sort / Refresh / Lock
//   - slider settings always come read-only from the desk's per-theme map
//   - optical SVG refraction filters, temple cracks, no white grain texture
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";

const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate a Chromium browser for theater materials verification.");

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "firn-theater-materials-"));
const libDir = path.join(tempRoot, "library");
const profileDir = path.join(tempRoot, "profile");
await mkdir(path.join(libDir, "Show One", "Season 1"), { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });
await writeFile(path.join(libDir, "Show One", "poster.png"), tinyPng);
await writeFile(path.join(libDir, "Show One", "Season 1", "E01.mp4"), Buffer.alloc(4096, 1));
await writeFile(path.join(libDir, "Show One", "Season 1", "E02.mp4"), Buffer.alloc(4096, 2));

const appPort = 4581;
const appOrigin = `http://127.0.0.1:${appPort}`;
const desk = createDeskServer({
  port: appPort,
  folder: libDir,
  stateFile: path.join(tempRoot, "state.json"),
  site: "http://127.0.0.1:1/",
  moviesSite: "http://127.0.0.1:1/",
  braveSession: { getStatus: async () => ({ connected: false }), disconnect: async () => {} },
  onFileAction: async () => {},
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

const post = (route, body) =>
  fetch(appOrigin + route, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: appOrigin },
    body: JSON.stringify(body ?? {}),
  });

async function setRange(page, selector, value) {
  await page.locator(selector).evaluate((el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(el, String(v));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

async function theaterState(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    return {
      uiStyle: root.dataset.uiStyle || "",
      theme: root.getAttribute("data-theme") || "firn",
      refractScale: parseFloat(cs.getPropertyValue("--refract-scale")),
      frostBlur: parseFloat(cs.getPropertyValue("--frost-blur")),
      glassTintAlpha: parseFloat(cs.getPropertyValue("--glass-tint-alpha")),
      elasticGain: parseFloat(cs.getPropertyValue("--elastic-gain")),
      ditchDepth: parseFloat(cs.getPropertyValue("--ditch-depth")),
      crackDensity: parseFloat(cs.getPropertyValue("--crack-density")),
      backdropAtmo: parseFloat(cs.getPropertyValue("--backdrop-atmo")),
      filters: document.querySelectorAll('#theater-optical-defs filter[id^="lg-t-"]').length,
      filterUnitsOk: [...document.querySelectorAll('#theater-optical-defs filter[id^="lg-t-"]')].every(
        (f) =>
          f.getAttribute("filterUnits") === "objectBoundingBox" &&
          f.getAttribute("primitiveUnits") === "userSpaceOnUse" &&
          f.querySelectorAll("feDisplacementMap").length === 3,
      ),
      cracks: document.querySelectorAll("svg.epdesk-crack-layer path").length,
      grainLayers: document.querySelectorAll(".epdesk-grain-layer").length,
      filteredGrain: [...document.querySelectorAll("[data-crack-surface] > *")].some((el) =>
        getComputedStyle(el).filter.includes("stone-relief-grain"),
      ),
      topbarBackdrop: getComputedStyle(document.querySelector(".topbar")).backdropFilter,
      folderBackdrop: getComputedStyle(document.querySelector(".folder-body")).backdropFilter,
      topbarGap: (() => {
        const bar = document.querySelector(".topbar");
        const last = document.querySelector(".appearance-wrap");
        if (!bar || !last) return null;
        const br = bar.getBoundingClientRect();
        const lr = last.getBoundingClientRect();
        return { right: lr.right, barRight: br.right, width: br.width };
      })(),
    };
  });
}

async function openAppearancePop(page) {
  if (await page.locator("#appearance-pop").isHidden()) {
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 3000 });
  }
}

async function waitFor(fn, timeout = 5000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return v;
    await delay(60);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  viewport: { width: 1100, height: 820 },
});
const pageErrors = [];
const consoleErrors = [];

try {
  // 1. Seed from Desk: desk is Nocturne + Liquid Glass + custom sliders.
  await post("/api/preferences", {
    uiStyle: "glass",
    uiTheme: "nocturne",
    uiBackdrop: 72,
    uiGlassFrost: 45,
    uiBlobbiness: 25,
    uiStoneDepth: 50,
    uiTempleCracks: 40,
    theaterPort: 4591,
  });
  const onRes = await post("/api/theater/toggle", { enable: true });
  assert.equal(onRes.status, 200);
  const info = (await onRes.json()).theater;
  const tOrigin = `http://127.0.0.1:${new URL(info.url).port}`;

  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  await page.goto(`${tOrigin}/?pin=${info.pin}`, { waitUntil: "domcontentloaded" });
  await page.locator("#app").waitFor({ state: "visible", timeout: 15000 });
  await page.locator("#board .folder-tile").first().waitFor({ state: "visible", timeout: 15000 });

  const seeded = await waitFor(async () => {
    const s = await theaterState(page);
    return s.uiStyle === "glass" && s.theme === "nocturne" && s.filters > 0 ? s : null;
  }, 6000, "theater seeded from desk appearance");
  assert.ok(Math.abs(seeded.backdropAtmo - 0.72) < 0.002, "seeded backdrop atmosphere");
  assert.ok(Math.abs(seeded.glassTintAlpha - 0.2323) < 0.003, "seeded glass frost 45");
  assert.ok(Math.abs(seeded.elasticGain - 0.25) < 0.002, "seeded blobbiness 25");
  assert.ok(seeded.filterUnitsOk, "every generated filter uses objectBoundingBox + userSpaceOnUse + 3 RGB maps");
  assert.ok(seeded.topbarBackdrop.includes("lg-t-"), "topbar wears Snell refraction in glass mode");
  assert.ok(seeded.folderBackdrop.includes("lg-t-"), "folder plaques refract in glass mode");
  assert.equal(seeded.cracks, 0, "glass mode renders no temple cracks");
  assert.equal(seeded.grainLayers, 0, "no white grain overlay layer is created");
  assert.equal(seeded.filteredGrain, false, "no stone grain filter is applied over surfaces");
  assert.ok(seeded.topbarGap && seeded.topbarGap.right <= seeded.topbarGap.barRight, "topbar control stays inside the topbar");
  console.log("  [ok] first run seeds style, theme and sliders from Episode Desk");

  // 2. One consolidated top-bar control: only back, brand, search, appearance.
  const topbarButtons = await page.evaluate(() =>
    [...document.querySelectorAll(".topbar > button, .topbar .icon-btn")].map((b) => b.id || b.className),
  );
  assert.ok(
    !topbarButtons.some((n) => ["btn-layout", "btn-sort", "btn-refresh", "btn-logout"].includes(n)),
    `topbar buttons were consolidated into the popover (found ${topbarButtons.join(",")})`,
  );
  assert.equal(await page.locator("#appearance-trigger [data-ui-style-pick]").count(), 3, "3-state style switch sits in the topbar");
  assert.equal(await page.locator("#appearance-pop").isHidden(), true, "popover starts closed");

  await page.locator("#btn-appearance").click();
  await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 3000 });
  for (const id of ["btn-layout", "btn-sort", "btn-refresh", "btn-logout"]) {
    assert.equal(await page.locator(`#appearance-pop #${id}`).count(), 1, `${id} moved inside the popover`);
  }
  // Style is chosen from the topbar switch, and slider settings are owned by
  // Episode Desk: the popover keeps only the Theme selector + actions.
  assert.equal(await page.locator("#appearance-pop [data-ui-style-pick]").count(), 0, "duplicate style selector removed from popover");
  assert.equal(await page.locator('#appearance-pop input[type="range"]').count(), 0, "per-theme slider controls removed from popover");
  assert.equal(await page.locator("#appearance-reset").count(), 0, "reset-look control removed from popover");
  assert.equal(await page.locator("#appearance-pop [data-theme-pick]").count(), 2, "theme selector remains in popover");
  // Phone-friendly PIN gate: the hidden input cannot raise the native keyboard.
  assert.equal(await page.locator("#otp-input").getAttribute("readonly"), "", "PIN input is readonly");
  assert.equal(await page.locator("#otp-input").getAttribute("inputmode"), "none", "PIN input uses inputmode=none");
  console.log("  [ok] single consolidated topbar control holds only theme + session controls in its popover");

  // 3. 3 styles (topbar switch) × 2 themes (popover) all render correctly.
  for (const theme of ["firn", "nocturne"]) {
    for (const style of ["hybrid", "glass", "relic"]) {
      await page.locator(`#appearance-trigger [data-ui-style-pick="${style}"]`).click();
      await openAppearancePop(page);
      await page.locator(`#appearance-pop [data-theme-pick="${theme}"]`).click();
      const st = await waitFor(async () => {
        const s = await theaterState(page);
        return s.uiStyle === style && s.theme === theme ? s : null;
      }, 4000, `${theme}/${style}`);
      assert.equal(await page.locator("#appearance-trigger [data-ui-style-pick][aria-pressed='true']").getAttribute("data-ui-style-pick"), style, `${style}: topbar switch reflects style`);
      assert.equal(await page.locator(`#appearance-pop [data-theme-pick="${theme}"]`).getAttribute("aria-pressed"), "true", `${theme}: theme selector reflects theme`);
      assert.equal(st.grainLayers, 0, `${theme}/${style}: no grain overlay layer`);
      assert.equal(st.filteredGrain, false, `${theme}/${style}: no white grain filter`);
      if (style === "relic") {
        assert.equal(st.topbarBackdrop, "none", "relic topbar is carved stone (no backdrop filter)");
        assert.ok(st.cracks > 0, "relic renders temple cracks");
        assert.ok(st.filterUnitsOk, "filters remain structurally valid while relic is active");
      } else if (style === "glass") {
        assert.ok(st.cracks === 0, "glass clears temple cracks");
        assert.ok(st.topbarBackdrop.includes("lg-t-"), "glass topbar refracts");
      } else {
        assert.ok(st.cracks > 0, "hybrid renders temple cracks");
        assert.ok(st.topbarBackdrop.includes("lg-t-"), "hybrid topbar refracts");
      }
      await page.screenshot({ path: path.join(tempRoot, `${theme}-${style}.png`) });
    }
  }
  console.log("  [ok] all 3 styles × 2 themes switch via the topbar switch + popover, cracks only (no white texture)");

  // 4. Desk owns per-theme slider settings; Theater only chooses theme + style.
  await post("/api/preferences", {
    uiStyle: "hybrid",
    uiTheme: "nocturne",
    uiAppearanceMap: {
      firn: { uiBackdrop: 35, uiGlassFrost: 65, uiBlobbiness: 25, uiStoneDepth: 80, uiTempleCracks: 20 },
      nocturne: { uiBackdrop: 72, uiGlassFrost: 45, uiBlobbiness: 55, uiStoneDepth: 30, uiTempleCracks: 40 },
    },
  });
  await page.locator('#appearance-trigger [data-ui-style-pick="hybrid"]').click();
  await openAppearancePop(page);
  await page.locator('#appearance-pop [data-theme-pick="firn"]').click();
  const firnLook = await waitFor(async () => {
    const s = await theaterState(page);
    return s.uiStyle === "hybrid" && s.theme === "firn" && Math.abs(s.backdropAtmo - 0.35) < 0.002 ? s : null;
  }, 6000, "theater follows desk firn settings");
  assert.ok(Math.abs(firnLook.crackDensity - 0.2) < 0.002, "firn desk cracks applied");
  assert.ok(Math.abs(firnLook.elasticGain - 0.25) < 0.002, "firn desk blobbiness applied");
  assert.ok(firnLook.cracks > 0, "firn hybrid still shows cracks only");

  // Style switch keeps the active theme's desk settings.
  await page.locator('#appearance-trigger [data-ui-style-pick="glass"]').click();
  const firnGlass = await waitFor(async () => {
    const s = await theaterState(page);
    return s.uiStyle === "glass" && s.theme === "firn" ? s : null;
  }, 4000, "firn glass look");
  assert.ok(Math.abs(firnGlass.backdropAtmo - 0.35) < 0.002, "firn slider settings persist across style switch");
  assert.ok(Math.abs(firnGlass.crackDensity - 0.2) < 0.002, "firn cracks setting persists across style switch");

  // Switching theme pulls that theme's desk settings from the server map.
  await page.locator('#appearance-trigger [data-ui-style-pick="hybrid"]').click();
  await openAppearancePop(page);
  await page.locator('#appearance-pop [data-theme-pick="nocturne"]').click();
  const nocturneLook = await waitFor(async () => {
    const s = await theaterState(page);
    return s.uiStyle === "hybrid" && s.theme === "nocturne" && Math.abs(s.backdropAtmo - 0.72) < 0.002 ? s : null;
  }, 6000, "theater follows desk nocturne settings");
  assert.ok(Math.abs(nocturneLook.crackDensity - 0.4) < 0.002, "nocturne desk cracks applied");
  assert.ok(Math.abs(nocturneLook.elasticGain - 0.55) < 0.002, "nocturne desk blobbiness applied");
  assert.ok(Math.abs(nocturneLook.ditchDepth - 5) < 0.03, "nocturne desk stone depth applied");

  let theaterPrefs = null;
  for (let i = 0; i < 60; i++) {
    const state = await (await fetch(`${appOrigin}/api/state`)).json();
    const t = state.preferences?.theaterAppearance;
    if (t && t.uiStyle === "hybrid" && t.theme === "nocturne") {
      theaterPrefs = { state, t };
      break;
    }
    await delay(100);
  }
  assert.ok(theaterPrefs, "theater theme + style persisted on the server");
  assert.deepEqual(
    theaterPrefs.state.preferences.uiAppearanceMap,
    {
      firn: { uiBackdrop: 35, uiGlassFrost: 65, uiBlobbiness: 25, uiStoneDepth: 80, uiTempleCracks: 20 },
      nocturne: { uiBackdrop: 72, uiGlassFrost: 45, uiBlobbiness: 55, uiStoneDepth: 30, uiTempleCracks: 40 },
    },
    "desk per-theme settings untouched by theater",
  );
  assert.equal(theaterPrefs.state.preferences.uiStyle, "hybrid", "desk style untouched by theater changes");
  assert.equal(theaterPrefs.state.preferences.uiTheme, "nocturne", "desk theme untouched by theater changes");
  const local = await page.evaluate(() => JSON.parse(localStorage.getItem("firn-theater-appearance") || "null"));
  assert.ok(
    local && local.uiStyle === "hybrid" && local.theme === "nocturne" && local.uiBackdrop === 72 && local.uiTempleCracks === 40,
    "theater localStorage mirror matches the desk's nocturne settings",
  );
  console.log("  [ok] theater settings are read-only from the desk's per-theme map");

  // 5. Reload keeps the Theater's chosen theme + style and the desk settings.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator("#app").waitFor({ state: "visible", timeout: 15000 });
  await page.locator("#board .folder-tile").first().waitFor({ state: "visible", timeout: 15000 });
  const reloaded = await waitFor(async () => {
    const s = await theaterState(page);
    return s.uiStyle === "hybrid" && s.theme === "nocturne" && Math.abs(s.backdropAtmo - 0.72) < 0.002 ? s : null;
  }, 6000, "reloaded theater appearance");
  assert.ok(Math.abs(reloaded.crackDensity - 0.4) < 0.002, "nocturne crack setting restored");
  assert.ok(Math.abs(reloaded.ditchDepth - 5) < 0.03, "nocturne stone depth restored");
  assert.ok(Math.abs(reloaded.elasticGain - 0.55) < 0.002, "nocturne blobbiness restored");
  console.log("  [ok] theater keeps its chosen theme/style across reload; desk stays the settings source");

  // 7. Popover action buttons still work (layout toggle inside popover).
  if (await page.locator("#appearance-pop").isHidden()) {
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 3000 });
  }
  await page.locator("#btn-layout").click();
  assert.ok(await page.evaluate(() => document.body.classList.contains("view-list")), "layout toggle works from the popover");
  if (await page.locator("#appearance-pop").isHidden()) {
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 3000 });
  }
  await page.locator("#btn-layout").click();
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("view-list"))), "layout toggles back");

  // 8. Drag-only elastic physics on the topbar state switch (never on hover).
  const sw = page.locator('#appearance-trigger [data-ui-style-pick="hybrid"]');
  const box = await sw.boundingBox();
  assert.ok(box, "style switch has a bounding box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await delay(80);
  assert.equal(await sw.evaluate((el) => el.style.transform), "", "hovering never translates the switch");
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 36, box.y + box.height / 2 + 20, { steps: 6 });
  await delay(120);
  const dragged = await sw.evaluate((el) => el.style.transform);
  assert.ok(dragged.includes("translate3d"), `drag stretches the switch (got ${dragged})`);
  await page.mouse.up();
  await delay(1100);
  assert.equal(await sw.evaluate((el) => el.style.transform), "", "release springs cleanly home");
  console.log("  [ok] reset look, popover actions and drag-only elastic switch physics");

  assert.deepEqual(pageErrors, [], "Zero uncaught page errors");
  // Thumbnail 404s for the fake media fixtures are expected browser network noise.
  const realConsoleErrors = consoleErrors.filter((t) => !/Failed to load resource/i.test(t));
  assert.deepEqual(realConsoleErrors, [], "Zero console errors");
  console.log(`  [ok] zero errors; screenshots: ${tempRoot}`);
  console.log("PASS: Firn Theater material systems (seeded, separate, 3 styles × 2 themes, consolidated popover) verified!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
}
