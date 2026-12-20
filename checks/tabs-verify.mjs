// Regression check for the reported bug: "switching tabs always tells me to
// retry / connect to Brave".
//
// Root cause being pinned down here:
//   1. A transient catalog failure sets `homeIssue`, and the hooks gate their
//      auto-load on `!homeIssue`, so the stale panel is never retried.
//   2. Both browse views hardcode the heading "Connect Brave to browse" for
//      ANY issue code, even when the failure had nothing to do with Brave.
//   3. Switching providers never clears the previous issue.
//
// The fixtures below reproduce exactly that: the Anime provider has no browser
// session at all (always BRAVE_SESSION_UNAVAILABLE), while Movies & Series is
// served by the direct BFF and fails exactly ONCE with a transient error.

import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";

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
].filter(Boolean);

const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate Brave or Chromium executable.");

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Fail the very first home request with a transient 500, then serve normally.
let homeHits = 0;
const movieItems = [
  {
    subjectId: "bb-series-1",
    subjectType: 2,
    title: "Breaking Bad S5",
    detailPath: "breaking-bad-multi",
    season: 5,
    releaseDate: "2012-07-15",
    genre: "Crime,Drama",
    imdbRatingValue: "9.5",
    subtitles: "English",
    cover: { url: "/img/bb.png" },
  },
];

const fixture = createServer(async (req, res) => {
  const port = fixture.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "guest-fast-token" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/everyone-search") {
    homeHits += 1;
    if (homeHits === 1) {
      res.writeHead(500, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "transient upstream blip" }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: { hot: [{ name: "Hot", items: movieItems }] },
      }),
    );
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          pager: { page: 1, perPage: 20, hasMore: false, totalCount: 1 },
          items: movieItems,
        },
      }),
    );
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end("<!doctype html><title>fixture</title>");
});

await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const fixtureOrigin = `http://127.0.0.1:${fixture.address().port}`;

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-tabs-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const profileDir = path.join(tempRoot, "browser-profile");
const stateFile = path.join(tempRoot, "queue-v2.json");
await mkdir(deskFolder, { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });

const appPort = 4374;
const appOrigin = `http://127.0.0.1:${appPort}`;

// A browser session that is permanently unavailable — this is what the Anime
// provider sees when Brave is not attached. Movies must not care.
const unavailableBrave = {
  withCatalogTab: async () => {
    throw Object.assign(
      Error("Open your usual Brave window, then click Retry."),
      { code: "BRAVE_SESSION_UNAVAILABLE" },
    );
  },
  withDownloadTab: async () => {
    throw Object.assign(
      Error("Open your usual Brave window, then click Retry."),
      { code: "BRAVE_SESSION_UNAVAILABLE" },
    );
  },
  disconnect: async () => {},
  getStatus: async () => ({ connected: false }),
  launchBrave: async () => ({ connected: false }),
  focusWorkTab: async () => false,
};

const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: `${fixtureOrigin}/`,
  moviesSite: `${fixtureOrigin}/`,
  braveSession: unavailableBrave,
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  viewport: { width: 1400, height: 900 },
});

const pageErrors = [];
try {
  const page = await context.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(appOrigin);

  // Anime genuinely has no browser session, so its own panel is legitimate.
  const animeSlab = page.getByRole("heading", { name: /connect|unavailable/i });
  await animeSlab.waitFor({ timeout: 15000 });
  console.log("  [ok] Anime shows an honest connection panel");

  // --- Switch to Movies & Series: first home call fails transiently ---------
  await page.getByRole("tab", { name: "Movies & Series" }).click();
  // The stale-slab symptom: an outage message rendered as "connect to Brave".
  await page.getByRole("heading", { name: /connect|unavailable/i }).waitFor({
    timeout: 10000,
  });

  // --- Switch away and back: this MUST retry and recover --------------------
  await page.getByRole("tab", { name: "Anime" }).click();
  await delay(120);
  await page.getByRole("tab", { name: "Movies & Series" }).click();

  await page.getByText("Breaking Bad S5").first().waitFor({ timeout: 12000 });
  assert.equal(
    await page.getByText("Retry connection").count(),
    0,
    "Movies recovered after a tab switch — no stale 'Retry connection' panel",
  );
  console.log("  [ok] Movies auto-retried after a tab switch and rendered the grid");

  // --- The heading must be honest, never a generic Brave prompt -------------
  const headingText = await page
    .getByRole("heading", { name: /connect|unavailable/i })
    .count();
  assert.equal(headingText, 0, "No Brave-connection heading on the working Movies tab");

  // --- Switching back to Anime still shows its own real issue ---------------
  await page.getByRole("tab", { name: "Anime" }).click();
  await page.getByRole("heading", { name: /connect|unavailable/i }).waitFor({
    timeout: 8000,
  });

  // --- And back to Movies is instant, from cache, with no panel -------------
  await page.getByRole("tab", { name: "Movies & Series" }).click();
  await page.getByText("Breaking Bad S5").first().waitFor({ timeout: 3000 });
  assert.equal(await page.getByText("Retry connection").count(), 0);
  console.log("  [ok] Movies grid re-rendered instantly from cache on tab switch");

  assert.deepEqual(pageErrors, [], "Zero runtime page errors");
  console.log("PASS: Tab-switch connection-panel regression check");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  fixture.closeAllConnections();
  fixture.close();
}
