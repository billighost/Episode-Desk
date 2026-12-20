import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";
import { runDownload } from "../src/runner.mjs";
import { createBraveSession } from "../src/brave-session.mjs";

const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);

const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate Brave or Chromium browser executable for E2E check.");

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-v3-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const mockDocuments = path.join(tempRoot, "Documents");
const profileDir = path.join(tempRoot, "browser-profile");
const stateFile = path.join(tempRoot, "queue-v2.json");
await mkdir(deskFolder, { recursive: true });
await mkdir(mockDocuments, { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });
await writeFile(
  path.join(profileDir, "Default", "Preferences"),
  JSON.stringify({
    download: { default_directory: mockDocuments, prompt_for_download: true },
    savefile: { default_directory: mockDocuments },
  }),
);

// Minimal valid MP4 bytes (ftypisom box + payload)
const sampleMp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(128, 0x42),
]);

// Minimal valid 1x1 PNG image for poster/snapshot proxy verification
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let slowCancelGate = false;

const fixture = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }

  if (url.pathname === "/video.mp4") {
    if (slowCancelGate) {
      await delay(5000);
    }
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Disposition": 'attachment; filename="raw_kwik_stream.mp4"',
    });
    return res.end(sampleMp4);
  }

  if (url.pathname === "/api") {
    const m = url.searchParams.get("m");
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });

    if (m === "airing") {
      const p = Number(url.searchParams.get("page") || 1);
      const data =
        p === 1
          ? [
              {
                id: 101,
                anime_title: "Frieren: Beyond Journey's End",
                anime_session: "frieren-uuid",
                episode: 28,
                snapshot: "/img/frieren-28.png",
                audio: "jpn",
                fansub: "SubsPlease",
                session: "play-frieren-28",
                created_at: "2026-12-11 14:00:00",
              },
              {
                id: 102,
                anime_title: "Hunter x Hunter (2011)",
                anime_session: "hxh-2011-uuid",
                episode: 71,
                snapshot: "/img/hxh-71.png",
                audio: "jpn",
                fansub: "HorribleSubs",
                session: "play-hxh-71",
                created_at: "2026-12-11 12:00:00",
              },
            ]
          : [
              {
                id: 201,
                anime_title: "Dandadan",
                anime_session: "dandadan-uuid",
                episode: 12,
                snapshot: "/img/dandadan-12.png",
                audio: "jpn",
                fansub: "SubsPlease",
                session: "play-ddd-12",
                created_at: "2026-12-10 18:00:00",
              },
            ];
      return res.end(
        JSON.stringify({
          current_page: p,
          last_page: 2,
          total: 3,
          data,
        }),
      );
    }

    if (m === "search") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const all = [
        {
          id: 1,
          title: "Hunter x Hunter (2011)",
          session: "hxh-2011-uuid",
          poster: "/img/hxh-2011.png",
          type: "TV",
          episodes: 6,
          status: "Finished Airing",
          season: "Fall",
          year: 2011,
        },
        {
          id: 2,
          title: "Hunter x Hunter",
          session: "hxh-1999-uuid",
          poster: "/img/hxh-1999.png",
          type: "TV",
          episodes: 62,
          status: "Finished Airing",
          season: "Fall",
          year: 1999,
        },
      ];
      return res.end(
        JSON.stringify({
          data: all.filter((x) => x.title.toLowerCase().includes(q)),
        }),
      );
    }

    if (m === "release") {
      const p = Number(url.searchParams.get("page") || 1);
      const eps =
        p === 1
          ? [1, 2, 3, 4].map((n) => ({
              episode: n,
              session: `ep-${n}`,
              snapshot: `/img/ep-${n}.png`,
              audio: "jpn",
            }))
          : [5, 6].map((n) => ({
              episode: n,
              session: `ep-${n}`,
              snapshot: `/img/ep-${n}.png`,
              audio: "eng",
            }));
      return res.end(
        JSON.stringify({
          current_page: p,
          last_page: 2,
          total: 6,
          data: eps,
        }),
      );
    }
  }

  const html = (body) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  };

  if (url.pathname === "/") {
    return html(`
      <title>AnimePahe Fixture</title>
      <input name="q" placeholder="Search" />
      <div class="search-results-wrap" hidden>
        <a href="/anime/hxh-2011-uuid">Hunter x Hunter (2011)</a>
      </div>
      <script>
        document.querySelector('[name="q"]').onkeyup = (e) => {
          if (e.target.value.toLowerCase().includes("hunter")) {
            document.querySelector(".search-results-wrap").hidden = false;
          }
        };
      </script>
    `);
  }

  if (url.pathname.startsWith("/anime/")) {
    return html(`
      <div class="title-wrapper">
        <h1><span>Hunter x Hunter (2011)</span></h1>
        <h2 class="japanese">ハンター×ハンター</h2>
      </div>
      <div class="anime-poster"><img src="/img/hxh-2011.png" /></div>
      <div class="anime-synopsis">Gon Freecss embarks on a journey to become a Hunter.</div>
      <div class="anime-info">
        <p><strong>Type:</strong> TV</p>
        <p><strong>Studio:</strong> Madhouse</p>
        <p><strong>Season:</strong> Fall 2011</p>
      </div>
      <div class="episode-list">
        <a href="/play/hxh-2011-uuid/ep-1">Episode 1</a>
        <a href="/play/hxh-2011-uuid/ep-2">Episode 2</a>
        <a href="/play/hxh-2011-uuid/ep-3">Episode 3</a>
        <a href="/play/hxh-2011-uuid/ep-4">Episode 4</a>
        <a href="/play/hxh-2011-uuid/ep-5">Episode 5</a>
        <a href="/play/hxh-2011-uuid/ep-6">Episode 6</a>
      </div>
    `);
  }

  if (url.pathname.startsWith("/play/")) {
    const port = fixture.address().port;
    return html(`
      <button id="downloadMenu" onclick="document.getElementById('pickDownload').hidden=false">Download</button>
      <div id="pickDownload" hidden>
        <a href="http://127.0.0.1:${port}/kwik">1080p SubsPlease</a>
      </div>
    `);
  }

  if (url.pathname === "/kwik") {
    return html(`<a href="/video.mp4">Download</a>`);
  }

  res.writeHead(404);
  res.end();
});

await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;
const appPort = 4368;
const appOrigin = `http://127.0.0.1:${appPort}`;

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  args: ["--remote-debugging-port=0"],
  viewport: { width: 1360, height: 860 },
});

const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: fixtureOrigin + "/",
  braveSession: createBraveSession(profileDir),
  run: (job, opts) =>
    runDownload(job, {
      ...opts,
      site: fixtureOrigin + "/",
      kwikHost: (h) => h === "127.0.0.1",
    }),
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

try {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(appOrigin);
  await page.getByText("Frieren: Beyond Journey's End").waitFor({ timeout: 15000 });

  // 1. Verify Firn Archive decluttered copy rules
  const bodyText = await page.locator("body").innerText();
  assert.ok(!/with cover art/i.test(bodyText), "Removed 'with cover art' clutter");
  assert.ok(!/AnimePahe Synced/i.test(bodyText), "Removed 'AnimePahe Synced' clutter");
  assert.ok(!/Autonomous AnimePahe Studio/i.test(bodyText), "Removed subtitle clutter");
  assert.ok(!/Mirroring animepahe/i.test(bodyText), "Removed mirroring footer clutter");
  assert.equal(await page.getByRole("button", { name: /Anime Page/i }).count(), 0, "No Anime Page button in navbar");
  assert.equal(await page.getByRole("button", { name: "Settings" }).count(), 1, "Minimal Settings icon button present");

  // 1b. Verify Settings has NO Manual option, never resets during 750ms polling, and saves cleanly!
  await page.getByRole("button", { name: "Settings" }).click();
  const settingsAside = page.getByRole("dialog", { name: "Settings" });
  await settingsAside.waitFor({ timeout: 5000 });
  assert.ok(!/Manual|Download mode/i.test(await settingsAside.innerText()), "Manual mode option completely removed from Settings");

  await settingsAside.getByRole("button", { name: "720p" }).click();
  await settingsAside.getByRole("button", { name: "English dub" }).click();
  await settingsAside.getByRole("button", { name: "Exact only" }).click();
  await settingsAside.getByRole("button", { name: "Continue" }).click();
  await settingsAside.getByLabel("Episode Desk folder").fill(`"${deskFolder}"`);

  // Wait across multiple 750ms /api/state polls to prove draft choices NEVER snap back
  // and to let the auto-save debounce (#37) flush the edits!
  await delay(1750);
  assert.match((await settingsAside.getByRole("button", { name: "720p" }).getAttribute("class")) || "", /\bactive\b/, "720p choice survived polling");
  assert.match((await settingsAside.getByRole("button", { name: "English dub" }).getAttribute("class")) || "", /\bactive\b/, "Dub choice survived polling");
  assert.match((await settingsAside.getByRole("button", { name: "Exact only" }).getAttribute("class")) || "", /\bactive\b/, "Exact only survived polling");
  assert.match((await settingsAside.getByRole("button", { name: "Continue" }).getAttribute("class")) || "", /\bactive\b/, "Continue survived polling");

  await delay(600);
  const savedPrefs = (await (await page.request.get(`${appOrigin}/api/state`)).json()).preferences;
  assert.equal(savedPrefs.quality, 720);
  assert.equal(savedPrefs.audio, "dub");
  assert.equal(savedPrefs.fallback, false);
  assert.equal(savedPrefs.onError, "continue");
  assert.equal(savedPrefs.browserMode, "automated");
  assert.equal(savedPrefs.folder, path.normalize(deskFolder));

  // Restore 1080p Subtitled for the download test below (drawer stays open now)
  await settingsAside.getByRole("button", { name: "1080p" }).click();
  await settingsAside.getByRole("button", { name: "Subtitled" }).click();
  await settingsAside.getByRole("button", { name: "Allow lower" }).click();
  await delay(600);
  await page.getByRole("button", { name: "Close panel" }).click();

  // 2. Verify Hero Search -> Sticky Navbar Search scroll morph
  await page.evaluate(() => {
    document.body.style.minHeight = "2400px";
  });
  assert.equal(await page.locator(".nav-search-slot.visible").count(), 0, "Navbar search hidden at top");
  await page.evaluate(() => window.scrollTo(0, 260));
  await page.locator(".nav-search-slot.visible").waitFor({ timeout: 5000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await delay(250);
  assert.equal(await page.locator(".nav-search-slot.visible").count(), 0, "Navbar search hides smoothly when scrolled back up");

  // 3. Verify autonomous pagination (Page 1 -> Page 2)
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByText("Dandadan").waitFor({ timeout: 10000 });

  // 4. Verify central search with posters -> open Anime Page
  const heroSearch = page.locator(".hero-search-shell input");
  await heroSearch.fill("Hunter");
  await page.getByText("Hunter x Hunter (2011)").waitFor({ timeout: 10000 });
  await page.getByText("1999").first().waitFor({ timeout: 5000 });
  await page.getByText("Hunter x Hunter (2011)").first().click();

  // 5. Verify Anime Page multi-page episode matrix + bidirectional range input visualization
  await page.getByRole("heading", { name: "Hunter x Hunter (2011)" }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator(".ep-tile").count(), 6, "Fetched all 6 episodes across 2 release pages");

  const rangeBox = page.getByRole("textbox", { name: "Episode range" });
  await rangeBox.fill("1-2, 5");
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 3, "Range input highlighted 3 tiles in grid");
  await page.locator(".ep-tile").nth(5).click(); // Click Episode 6
  assert.equal(await rangeBox.inputValue(), "1-2, 5-6", "Clicking tile synced range input expression");

  // Queue just Episode 1 and let it finish downloading
  await rangeBox.fill("1");
  await page.getByRole("button", { name: "Download 1 episode" }).click();

  // Toast offers "View Queue →"; open the drawer from there and wait for Done.
  await page.getByRole("button", { name: "View Queue →" }).click();
  await page.locator(".q-row.status-saved").waitFor({ timeout: 30000 });

  // 6. Verify silent background tab discipline (catalogTab + downloadTab), zero native <select>, per-anime subfolder, AND zero leftover file in Documents!
  assert.equal(await page.locator("select").count(), 0, "Zero native browser <select> elements in UI");
  const workTabs = context
    .pages()
    .filter((p) => !p.isClosed() && p !== page && p.url() !== "about:blank");
  assert.ok(
    workTabs.length >= 1 && workTabs.length <= 2,
    `Expected 1–2 silent background tabs (catalogTab + downloadTab), got ${workTabs.length}`,
  );
  const seriesSubdir = path.join(deskFolder, "Hunter x Hunter (2011)");
  const savedFiles = await readdir(seriesSubdir);
  assert.equal(savedFiles.length, 1, "Created dedicated Anime Title subfolder with episode");
  assert.match(savedFiles[0], /^Hunter x Hunter \(2011\) - Episode 1 \(1080p Sub\)\.mp4$/);
  const docsLeftovers = await readdir(mockDocuments);
  assert.deepEqual(docsLeftovers, [], "Zero leftover downloaded video copies in Documents folder!");

  // 7. Test cancelling an item -> distinct cancelled look -> removing Done & Cancelled items while preserving Library!
  await page.getByRole("button", { name: "Close panel" }).click();
  await page.getByRole("button", { name: "Pause" }).count();
  // Pause queue via API or UI, add Episode 2, remove/cancel test
  await page.getByRole("button", { name: "Open download queue" }).click();
  await page.getByRole("button", { name: "Pause" }).click();
  await page.getByRole("button", { name: "Close panel" }).click();

  slowCancelGate = true;
  await rangeBox.fill("2");
  await page.getByRole("button", { name: "Download 1 episode" }).click();
  await page.getByRole("button", { name: "View Queue →" }).click();
  await page.getByRole("button", { name: "Resume" }).click();
  await page.getByRole("button", { name: "Cancel episode 2" }).waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "Cancel episode 2" }).click();
  await page.locator(".q-row.status-cancelled").waitFor({ timeout: 15000 });

  // Remove both Done (E1) and Cancelled (E2) from Queue!
  await page.getByRole("button", { name: "Remove episode 1" }).click();
  await page.getByRole("button", { name: "Remove episode 2" }).click();
  await delay(300);
  assert.equal(await page.locator(".q-row").count(), 0, "Both Done and Cancelled items removed cleanly from Queue");

  // Switch to Saved (Library) tab and verify Episode 1 is STILL preserved!
  await page.getByRole("tab", { name: /Saved \(1\)/ }).click();
  assert.equal(await page.locator(".q-row.status-saved").count(), 1, "Library preserved saved episode after queue removal");
  const dlRes = await page.request.get(`${appOrigin}/files/${(await (await page.request.get(`${appOrigin}/api/state`)).json()).history[0].id}`);
  assert.equal(dlRes.status(), 200);
  assert.deepEqual(await dlRes.body(), sampleMp4);

  assert.deepEqual(pageErrors, [], "Zero runtime page errors");
  console.log("PASS: All Episode Desk v3 Firn Archive UI, scroll morph, catalog, subfolder, Documents cleanup, and queue removal checks passed!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  fixture.close();
}
