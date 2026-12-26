// Browser-level verification for the material systems:
//   Relic & Glass (hybrid default), Liquid Glass (glass), Temple Stone (relic)
//   across Firn + Nocturne, consolidated Appearance controls, persistence,
//   SVG Snell refraction filters, temple cracks, and drag-only elastic physics.
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir } from "node:fs/promises";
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
assert.ok(executablePath, "Could not locate a Chromium browser for materials verification.");

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const vdFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${vdFixture.address().port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "materials-token" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }

  const series = (id, title, detailPath, type = 2) => ({
    subjectId: id,
    subjectType: type,
    title,
    detailPath,
    season: 0,
    releaseDate: "2021-01-01",
    genre: "Drama,Fantasy",
    imdbRatingValue: "8.7",
    subtitles: "English",
    cover: { url: `${origin}/img/${detailPath}.png` },
  });
  const items = [
    series("mat-series-1", "Material Test Series", "material-series", 2),
    series("mat-movie-1", "Material Test Movie", "material-movie", 1),
  ];

  if (url.pathname === "/wefeed-h5api-bff/subject/everyone-search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { hot: [{ name: "Hot", items }] } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search-suggest") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { items: [{ word: "Material Test Series" }] } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          pager: { page: 1, perPage: 20, hasMore: false, totalCount: items.length },
          items,
        },
      }),
    );
  }
  if (url.pathname === "/wefeed-h5api-bff/detail") {
    const dp = url.searchParams.get("detailPath");
    const subject = items.find((i) => i.detailPath === dp) || items[0];
    const seasons = subject.subjectType === 1 ? [] : [{ se: 1, maxEp: 6 }];
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { subject, resource: { seasons } } }));
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>fixture</title>");
});
await new Promise((r) => vdFixture.listen(0, "127.0.0.1", r));
const vdOrigin = `http://127.0.0.1:${vdFixture.address().port}`;

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-materials-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const profileDir = path.join(tempRoot, "profile");
const shotsDir = path.join(tempRoot, "shots");
await mkdir(deskFolder, { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });
await mkdir(shotsDir, { recursive: true });
const stateFile = path.join(tempRoot, "queue-v2.json");

const unavailableBrave = {
  withCatalogTab: async () => {
    throw Object.assign(Error("Open your usual Brave window, then click Retry."), { code: "BRAVE_SESSION_UNAVAILABLE" });
  },
  withDownloadTab: async () => {
    throw Object.assign(Error("Open your usual Brave window, then click Retry."), { code: "BRAVE_SESSION_UNAVAILABLE" });
  },
  disconnect: async () => {},
  getStatus: async () => ({ connected: false, inspectUrl: "brave://inspect/#remote-debugging" }),
  launchBrave: async () => ({ connected: false, message: "opened" }),
  focusWorkTab: async () => true,
};

const appPort = 4391;
const appOrigin = `http://127.0.0.1:${appPort}`;
const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: vdOrigin + "/",
  moviesSite: vdOrigin + "/",
  braveSession: unavailableBrave,
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  viewport: { width: 1400, height: 900 },
});

const pageErrors = [];
const consoleErrors = [];

async function setRange(locator, value) {
  await locator.evaluate((el, v) => {
    const input = el;
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(input, String(v));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

async function rootState(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    const read = (name) => cs.getPropertyValue(name).trim();
    const bf = (sel) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el).backdropFilter : "";
    };
    return {
      uiStyle: root.dataset.uiStyle || "",
      theme: root.getAttribute("data-theme") || "firn",
      vars: {
        refractScale: parseFloat(read("--refract-scale")),
        dispersion: parseFloat(read("--dispersion")),
        frostBlur: parseFloat(read("--frost-blur")),
        glassTintAlpha: parseFloat(read("--glass-tint-alpha")),
        elasticGain: parseFloat(read("--elastic-gain")),
        springStiffness: parseFloat(read("--spring-stiffness")),
        springDamping: parseFloat(read("--spring-damping")),
        ditchDepth: parseFloat(read("--ditch-depth")),
        ditchMoat: parseFloat(read("--ditch-moat")),
        capSkirt: parseFloat(read("--cap-skirt")),
        crackDensity: parseFloat(read("--crack-density")),
        crackRelief: parseFloat(read("--crack-relief")),
        stoneGrain: parseFloat(read("--stone-grain")),
        mossVein: parseFloat(read("--moss-vein")),
        backdropAtmo: parseFloat(read("--backdrop-atmo")),
      },
      backdrop: {
        drawer: bf(".side-drawer"),
        heroSearch: bf(".hero-search-shell"),
        card: bf(".firn-anime-card"),
        rail: bf(".provider-rail"),
      },
      crackPaths: {
        all: document.querySelectorAll("svg.epdesk-crack-layer path").length,
        card: document.querySelectorAll(".firn-anime-card svg.epdesk-crack-layer path").length,
        drawer: document.querySelectorAll(".side-drawer svg.epdesk-crack-layer path").length,
      },
    };
  });
}

async function waitFor(fn, timeout = 5000, label = "condition") {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await delay(60);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

try {
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(`${msg.text()} @ ${msg.location().url || "?"}`);
    }
  });

  await page.goto(`${appOrigin}/#movies`);
  await page.locator(".firn-navbar").waitFor({ timeout: 15000 });
  await page.getByRole("tab", { name: "Movies & Series" }).click();
  await page.getByText("Material Test Series").first().waitFor({ timeout: 15000 });

  // 1. Default mode is Relic & Glass (hybrid).
  const initial = await rootState(page);
  assert.equal(initial.uiStyle, "hybrid", "Fresh load defaults to hybrid (Relic & Glass)");
  assert.equal(await page.locator("#epdesk-optical-defs").count(), 1, "Optical SVG defs mounted");
  assert.equal(await page.locator("#stone-relief-grain").count(), 1, "Stone relief grain filter mounted");
  console.log("  [ok] default mode is hybrid with optical defs mounted");

  // 2. Open Settings and verify consolidated Appearance controls.
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.waitFor({ timeout: 5000 });
  const appearance = settings.locator(".appearance-section");
  await appearance.waitFor({ timeout: 3000 });
  assert.equal(await appearance.getByRole("button", { name: "Reset look" }).count(), 1, "Reset look control present");
  assert.equal(await appearance.locator('[data-tab-value="hybrid"]').count(), 1, "Interface style hybrid option present");
  assert.equal(await appearance.locator('[data-tab-value="glass"]').count(), 1, "Interface style glass option present");
  assert.equal(await appearance.locator('[data-tab-value="relic"]').count(), 1, "Interface style relic option present");
  for (const label of [
    "Backdrop atmosphere",
    "Glass opacity & frost",
    "Elastic blobbiness",
    "Carved ditch depth",
    "Temple cracks & texture",
  ]) {
    assert.equal(
      await settings.getByRole("slider", { name: label }).count(),
      1,
      `Hybrid shows slider: ${label}`,
    );
  }
  console.log("  [ok] Settings exposes consolidated, mode-aware Appearance controls");

  // 3. All 3 modes × both themes = 6 combinations.
  for (const theme of ["firn", "nocturne"]) {
    for (const style of ["hybrid", "glass", "relic"]) {
      await appearance.locator(`[data-tab-value="${theme}"]`).click();
      await appearance.locator(`[data-tab-value="${style}"]`).click();
      await waitFor(async () => {
        const s = await rootState(page);
        return s.uiStyle === style && s.theme === theme;
      }, 4000, `${theme}/${style} root attributes`);

      // Conditional control visibility.
      const glassSliders = [
        "Glass opacity & frost",
        "Elastic blobbiness",
      ];
      const stoneSliders = [
        "Carved ditch depth",
        "Temple cracks & texture",
      ];
      const expectGlass = style === "hybrid" || style === "glass";
      const expectStone = style === "hybrid" || style === "relic";
      for (const label of glassSliders) {
        assert.equal(
          await settings.getByRole("slider", { name: label }).count(),
          expectGlass ? 1 : 0,
          `${style}: ${label} visibility`,
        );
      }
      for (const label of stoneSliders) {
        assert.equal(
          await settings.getByRole("slider", { name: label }).count(),
          expectStone ? 1 : 0,
          `${style}: ${label} visibility`,
        );
      }
      assert.equal(
        await settings.getByRole("slider", { name: "Backdrop atmosphere" }).count(),
        1,
        `${style}: Backdrop atmosphere always visible`,
      );

      if (style === "hybrid" || style === "glass") {
        const filterInfo = await waitFor(async () => {
          return page.evaluate(() => {
            const filters = [...document.querySelectorAll('#epdesk-optical-defs filter[id^="lg-f-"]')];
            if (!filters.length) return null;
            const f = filters[0];
            return {
              count: filters.length,
              id: f.id,
              filterUnits: f.getAttribute("filterUnits"),
              primitiveUnits: f.getAttribute("primitiveUnits"),
              colorInterp: f.getAttribute("color-interpolation-filters"),
              displacements: f.querySelectorAll("feDisplacementMap").length,
              feImageHref: f.querySelector("feImage")?.getAttribute("href") || "",
            };
          });
        }, 5000, `${theme}/${style} optical filter pool`);
        assert.ok(filterInfo.id.startsWith("lg-f-"), "Generated filter id starts with lg-f-");
        assert.equal(filterInfo.filterUnits, "objectBoundingBox", "filterUnits objectBoundingBox");
        assert.equal(filterInfo.primitiveUnits, "userSpaceOnUse", "primitiveUnits userSpaceOnUse");
        assert.equal(filterInfo.colorInterp, "sRGB", "sRGB filter interpolation");
        assert.equal(filterInfo.displacements, 3, "Three RGB feDisplacementMap nodes");
        assert.ok(filterInfo.feImageHref.startsWith("data:image/png"), "SDF normal map embedded as PNG");

        const st = await waitFor(async () => {
          const s = await rootState(page);
          return s.backdrop.drawer.includes("lg-f-") && s.backdrop.heroSearch.includes("lg-f-")
            ? s
            : null;
        }, 5000, `${theme}/${style} backdrop filters`);
        assert.ok(st.backdrop.drawer.includes("lg-f-"), "Drawer backdropFilter references lg-f-");
        assert.ok(st.backdrop.heroSearch.includes("lg-f-"), "Hero search backdropFilter references lg-f-");

        if (style === "glass") {
          const gs = await waitFor(async () => {
            const s = await rootState(page);
            return s.backdrop.card.includes("lg-f-") && s.backdrop.rail.includes("lg-f-") ? s : null;
          }, 5000, `${theme}/glass cards + rail filters`);
          assert.ok(gs.backdrop.card.includes("lg-f-"), "Glass mode cards refract");
          assert.ok(gs.backdrop.rail.includes("lg-f-"), "Glass mode provider rail refracts");
          assert.equal(gs.crackPaths.all, 0, "Glass mode hides/clears all temple crack paths");
        } else {
          const hs = await waitFor(async () => {
            const s = await rootState(page);
            return s.crackPaths.card > 0 ? s : null;
          }, 5000, `${theme}/hybrid card cracks`);
          assert.ok(hs.crackPaths.card > 0, "Hybrid cards render procedural temple cracks");
          assert.equal(hs.crackPaths.drawer, 0, "Hybrid glass drawer suppresses stone cracks");
          assert.ok(!hs.backdrop.card.includes("lg-f-"), "Hybrid cards stay stone (no refraction)");
        }
      } else {
        const rs = await waitFor(async () => {
          const s = await rootState(page);
          return s.crackPaths.drawer > 0 && s.crackPaths.card > 0 ? s : null;
        }, 5000, `${theme}/relic cracks`);
        assert.ok(rs.crackPaths.drawer > 0, "Relic drawer renders temple cracks");
        assert.ok(rs.crackPaths.card > 0, "Relic cards render temple cracks");
        assert.ok(!rs.backdrop.drawer.includes("lg-f-"), "Relic clears drawer refraction");
        assert.ok(!rs.backdrop.heroSearch.includes("lg-f-"), "Relic clears hero search refraction");
        assert.ok(!rs.backdrop.card.includes("lg-f-"), "Relic clears card refraction");
      }

      await page.screenshot({
        path: path.join(shotsDir, `${theme}-${style}.png`),
      });
      console.log(`  [ok] ${theme} + ${style}`);
    }
  }

  // 4. Temple cracks slider = 0 clears crack paths in hybrid/relic.
  await appearance.locator('[data-tab-value="firn"]').click();
  await appearance.locator('[data-tab-value="hybrid"]').click();
  const crackSlider = settings.getByRole("slider", { name: "Temple cracks & texture" });
  await setRange(crackSlider, 0);
  await waitFor(async () => {
    const s = await rootState(page);
    return s.vars.crackDensity === 0 && s.crackPaths.all === 0;
  }, 4000, "zero temple cracks");
  console.log("  [ok] Temple cracks slider 0 clears all crack paths");
  await setRange(crackSlider, 55);

  // 5. Persistence across reload (theme + style + all sliders).
  await appearance.locator('[data-tab-value="nocturne"]').click();
  await appearance.locator('[data-tab-value="hybrid"]').click();
  await setRange(settings.getByRole("slider", { name: "Backdrop atmosphere" }), 40);
  await setRange(settings.getByRole("slider", { name: "Glass opacity & frost" }), 70);
  await setRange(settings.getByRole("slider", { name: "Elastic blobbiness" }), 25);
  await setRange(settings.getByRole("slider", { name: "Carved ditch depth" }), 30);
  await setRange(settings.getByRole("slider", { name: "Temple cracks & texture" }), 45);
  await appearance.locator('[data-tab-value="glass"]').click();

  const expectedPrefs = {
    uiStyle: "glass",
    uiBackdrop: 40,
    uiGlassFrost: 70,
    uiBlobbiness: 25,
    uiStoneDepth: 30,
    uiTempleCracks: 45,
  };
  let savedPrefs = null;
  for (let i = 0; i < 80; i++) {
    const res = await page.request.get(`${appOrigin}/api/state`);
    const json = await res.json();
    const p = json.preferences || {};
    if (
      p.uiStyle === expectedPrefs.uiStyle &&
      p.uiBackdrop === expectedPrefs.uiBackdrop &&
      p.uiGlassFrost === expectedPrefs.uiGlassFrost &&
      p.uiBlobbiness === expectedPrefs.uiBlobbiness &&
      p.uiStoneDepth === expectedPrefs.uiStoneDepth &&
      p.uiTempleCracks === expectedPrefs.uiTempleCracks
    ) {
      savedPrefs = p;
      break;
    }
    await delay(100);
  }
  assert.ok(savedPrefs, "All appearance preferences auto-saved to queue-v2.json");

  const lsMirror = await page.evaluate(() => {
    const raw = localStorage.getItem("episode-desk-appearance");
    return raw ? JSON.parse(raw) : null;
  });
  assert.deepEqual(lsMirror, expectedPrefs, "localStorage appearance mirror matches saved preferences");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".firn-navbar").waitFor({ timeout: 15000 });
  await page.getByText("Material Test Series").first().waitFor({ timeout: 15000 });
  const restored = await waitFor(async () => {
    const s = await rootState(page);
    return s.uiStyle === "glass" && s.theme === "nocturne" ? s : null;
  }, 5000, "reloaded appearance");
  assert.ok(Math.abs(restored.vars.backdropAtmo - 0.4) < 0.002, "Backdrop atmosphere restored");
  assert.ok(Math.abs(restored.vars.glassTintAlpha - 0.3630769) < 0.002, "Glass tint alpha derived from frost 70");
  assert.ok(Math.abs(restored.vars.frostBlur - 9.1538) < 0.03, "Frost blur derived from frost 70");
  assert.ok(Math.abs(restored.vars.refractScale - 20.4615) < 0.03, "Refraction scale derived from frost 70");
  assert.ok(Math.abs(restored.vars.dispersion - 3.6154) < 0.03, "Dispersion derived from frost 70");
  assert.ok(Math.abs(restored.vars.elasticGain - 0.25) < 0.002, "Elastic gain restored");
  assert.ok(Math.abs(restored.vars.springStiffness - 251) < 0.2, "Spring stiffness derived");
  assert.ok(Math.abs(restored.vars.springDamping - 17.45) < 0.2, "Spring damping derived");
  assert.ok(Math.abs(restored.vars.ditchDepth - 5) < 0.02, "Ditch depth derived");
  assert.ok(Math.abs(restored.vars.ditchMoat - 4.5) < 0.02, "Ditch moat derived");
  assert.ok(Math.abs(restored.vars.capSkirt - 3.5) < 0.02, "Cap skirt derived");
  assert.ok(Math.abs(restored.vars.crackDensity - 0.45) < 0.002, "Crack density restored");
  assert.ok(Math.abs(restored.vars.crackRelief - 0.45) < 0.002, "Crack relief restored");
  assert.ok(Math.abs(restored.vars.stoneGrain - 0.45) < 0.002, "Stone grain restored");
  assert.ok(Math.abs(restored.vars.mossVein - 0.45) < 0.002, "Moss vein restored");

  await page.getByRole("button", { name: "Settings" }).click();
  const settings2 = page.getByRole("dialog", { name: "Settings" });
  await settings2.waitFor({ timeout: 5000 });
  const appearance2 = settings2.locator(".appearance-section");
  assert.equal(await appearance2.locator('[data-tab-value="nocturne"]').getAttribute("aria-pressed"), "true", "Nocturne restored");
  assert.equal(await appearance2.locator('[data-tab-value="glass"]').getAttribute("aria-pressed"), "true", "Liquid Glass restored");
  assert.equal(await settings2.getByRole("slider", { name: "Backdrop atmosphere" }).inputValue(), "40");
  assert.equal(await settings2.getByRole("slider", { name: "Glass opacity & frost" }).inputValue(), "70");
  assert.equal(await settings2.getByRole("slider", { name: "Elastic blobbiness" }).inputValue(), "25");
  await appearance2.locator('[data-tab-value="hybrid"]').click();
  assert.equal(await settings2.getByRole("slider", { name: "Carved ditch depth" }).inputValue(), "30");
  assert.equal(await settings2.getByRole("slider", { name: "Temple cracks & texture" }).inputValue(), "45");

  // Reset look restores defaults without changing the theme.
  await appearance2.getByRole("button", { name: "Reset look" }).click();
  const afterReset = await waitFor(async () => {
    const s = await rootState(page);
    return s.uiStyle === "hybrid" && Math.abs(s.vars.backdropAtmo - 0.65) < 0.002
      ? s
      : null;
  }, 4000, "reset look");
  assert.equal(afterReset.theme, "nocturne", "Reset look leaves the theme untouched");
  assert.ok(Math.abs(afterReset.vars.glassTintAlpha - 0.18) < 0.002, "Reset glass frost");
  assert.ok(Math.abs(afterReset.vars.elasticGain - 0.6) < 0.002, "Reset blobbiness");
  assert.ok(Math.abs(afterReset.vars.ditchDepth - 8.5) < 0.02, "Reset stone depth");
  assert.ok(Math.abs(afterReset.vars.crackDensity - 0.55) < 0.002, "Reset temple cracks");
  assert.equal(await settings2.getByRole("slider", { name: "Backdrop atmosphere" }).inputValue(), "65");
  assert.equal(await settings2.getByRole("slider", { name: "Glass opacity & frost" }).inputValue(), "35");
  assert.equal(await settings2.getByRole("slider", { name: "Elastic blobbiness" }).inputValue(), "60");
  assert.equal(await settings2.getByRole("slider", { name: "Carved ditch depth" }).inputValue(), "65");
  assert.equal(await settings2.getByRole("slider", { name: "Temple cracks & texture" }).inputValue(), "55");
  console.log("  [ok] appearance settings persist across reload; Reset look restores defaults");

  await settings2.getByRole("button", { name: "Close panel" }).click();
  await settings2.waitFor({ state: "hidden", timeout: 3000 });

  // 6. Strict drag-only elastic physics (ZERO hover attraction).
  assert.equal(
    await page.locator(".ep-tile[data-elastic], .q-row[data-elastic], .q-drag-handle[data-elastic]").count(),
    0,
    "Episode tiles and queue rows never receive elastic translation",
  );
  const elastic = page.locator(".settings-icon-btn");
  const box = await elastic.boundingBox();
  assert.ok(box, "Elastic settings button has a bounding box");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await delay(100);
  assert.equal(await elastic.evaluate((el) => el.style.transform), "", "Hovering never translates the element");
  await page.mouse.move(cx + 6, cy + 4);
  await page.mouse.move(cx - 4, cy - 2);
  await delay(80);
  assert.equal(await elastic.evaluate((el) => el.style.transform), "", "Passive cursor movement leaves transform empty");

  await page.mouse.down();
  await page.mouse.move(cx + 40, cy + 24, { steps: 8 });
  await delay(120);
  const draggedTransform = await elastic.evaluate((el) => el.style.transform);
  assert.ok(draggedTransform.includes("translate3d"), `Drag stretches with translate3d (got ${draggedTransform})`);
  await page.mouse.up();
  await delay(1100);
  assert.equal(await elastic.evaluate((el) => el.style.transform), "", "Release springs cleanly back to rest");
  // Drag may or may not synthesize a click; make sure Settings is closed for the final shot.
  if (await page.locator(".side-drawer").count()) {
    const close = page.getByRole("button", { name: "Close panel" });
    if (await close.count()) await close.click();
  }
  await page.screenshot({ path: path.join(shotsDir, "main-after.png") });
  console.log("  [ok] drag-only elastic physics: zero hover attraction, stretch on drag, clean snap-back");

  // 7. Overlay geometry guards: floating menus stay out of normal flow.
  await page.getByRole("button", { name: "Settings" }).click();
  const settingsOverlay = page.getByRole("dialog", { name: "Settings" });
  await settingsOverlay.waitFor({ timeout: 5000 });
  await settingsOverlay.getByRole("button", { name: "Default subtitle language" }).click();
  const dropMenu = page.getByRole("listbox", { name: "Default subtitle language" });
  await dropMenu.waitFor({ timeout: 3000 });
  const dropPos = await dropMenu.evaluate((el) => getComputedStyle(el).position);
  assert.equal(dropPos, "absolute", "FirnSelect menu stays absolutely positioned");
  const dropRect = await dropMenu.boundingBox();
  const drawerRect = await settingsOverlay.boundingBox();
  assert.ok(
    dropRect &&
      drawerRect &&
      dropRect.x >= drawerRect.x - 2 &&
      dropRect.x + dropRect.width <= drawerRect.x + drawerRect.width + 2,
    "FirnSelect menu stays inside the drawer bounds (no flow displacement)",
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await settingsOverlay.waitFor({ state: "hidden", timeout: 3000 });

  // Hero suggestion panel stays an absolute overlay under the search shell.
  await page.evaluate(() => {
    localStorage.setItem(
      "episode-desk-recent-searches",
      JSON.stringify(["Material Test"]),
    );
  });
  const heroInput2 = page.locator(".hero-search-shell input");
  await heroInput2.focus();
  const suggestPanel = page.locator(".hero-suggest-panel");
  await suggestPanel.waitFor({ timeout: 4000 });
  const suggestPos = await suggestPanel.evaluate((el) => getComputedStyle(el).position);
  assert.equal(suggestPos, "absolute", "Hero suggestion panel stays absolutely positioned");
  const suggestRect = await suggestPanel.boundingBox();
  const heroShellRect = await page.locator(".hero-search-shell").boundingBox();
  assert.ok(
    suggestRect && heroShellRect && suggestRect.y >= heroShellRect.y + heroShellRect.height - 2,
    "Hero suggestion panel hangs below the search shell without displacing it",
  );
  await heroInput2.blur();
  await page.keyboard.press("Escape");

  // Theater popover opens without moving the navbar buttons or widening the actions cluster.
  // Let any prior hover/scroll layout settle before capturing the baseline.
  await delay(250);
  const theaterBtnBefore = await page.locator(".theater-nav-btn").boundingBox();
  assert.ok(theaterBtnBefore, "Theater button has a bounding box");
  const actionsWidthBefore = await page
    .locator(".nav-actions")
    .evaluate((el) => el.getBoundingClientRect().width);
  await page.locator(".theater-nav-wrap").hover();
  await page.locator("#theater-nav-pop").waitFor({ timeout: 3000 });
  await delay(220);
  const popPos = await page
    .locator("#theater-nav-pop")
    .evaluate((el) => getComputedStyle(el).position);
  assert.equal(popPos, "absolute", "Theater popover stays absolutely positioned");
  const theaterBtnAfter = await page.locator(".theater-nav-btn").boundingBox();
  const actionsWidthAfter = await page
    .locator(".nav-actions")
    .evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(
    theaterBtnBefore &&
      theaterBtnAfter &&
      Math.abs(theaterBtnAfter.x - theaterBtnBefore.x) < 1 &&
      // The button's own CSS :hover lifts it 1px; the popover must not shift layout.
      Math.abs(theaterBtnAfter.y - theaterBtnBefore.y) <= 2,
    `Opening the theater popover never moves the navbar controls (before=${theaterBtnBefore?.x},${theaterBtnBefore?.y} after=${theaterBtnAfter?.x},${theaterBtnAfter?.y})`,
  );
  assert.ok(
    Math.abs(actionsWidthAfter - actionsWidthBefore) < 1,
    "Theater popover does not widen the navbar actions cluster",
  );
  console.log("  [ok] floating dropdowns, suggestion panels and popovers remain overlay-positioned");

  assert.deepEqual(pageErrors, [], "Zero uncaught page errors");
  assert.deepEqual(consoleErrors, [], "Zero console errors");
  console.log(`  [ok] zero page/console errors; screenshots: ${shotsDir}`);
  console.log("PASS: Material systems (Relic & Glass / Liquid Glass / Temple Stone) verified end-to-end!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  vdFixture.closeAllConnections();
  vdFixture.close();
}
