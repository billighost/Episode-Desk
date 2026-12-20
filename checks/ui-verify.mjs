// Browser-level verification for the second-batch UI upgrades:
//   #19 All rail tab, #20 input adornments, #21 options popover, #22 compact
//   seasons, #24 ambient queue progress, #34 collapsed movie note, #38 toast
//   action, #44 tablist arrows, #52 alt="", #55 aria-invalid, #58 submit hint,
//   #60 copy inspect URL, #64 URL paste, #70 disk preview, #73 open folder,
//   #74 continue shelf, #75 watched toggle, #77 Firn Theater preview,
//   #78 filter/sort pills, #79 typeahead suggestions
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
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
assert.ok(executablePath, "Could not locate a Chromium browser for UI verification.");

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const mp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(64 * 1024, 0x42),
]);
const srt = Buffer.from("1\n00:00:00,100 --> 00:00:00,350\nHola.\n\n", "utf8");

let cdnSlow = false;
const vdFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${vdFixture.address().port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, { "Content-Type": "application/json", "x-user": JSON.stringify({ token: "ui-token" }) });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/download") {
    const se = Number(url.searchParams.get("se") || 0);
    const ep = Number(url.searchParams.get("ep") || 0);
    const tag = se > 0 ? `S${se}E${ep}` : "Movie";
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          hasResource: true,
          downloads: [
            { id: "d720", format: "MP4", resolution: 720, size: "300000000", url: `${origin}/cdn/video/${tag}-720P.mp4`, vipLocked: false },
            { id: "d480", format: "MP4", resolution: 480, size: "150000000", url: `${origin}/cdn/video/${tag}-480P.mp4`, vipLocked: false },
          ],
          captions: [
            { id: "c-en", lan: "en", lanName: "English", size: String(srt.length), url: `${origin}/cdn/sub/${tag}-en.srt` },
          ],
        },
      }),
    );
  }
  if (url.pathname.startsWith("/cdn/video/")) {
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d+)-(\d*)$/.exec(range);
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), mp4.length - 1) : mp4.length - 1;
      res.writeHead(206, {
        "Content-Type": "video/mp4",
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${mp4.length}`,
        "Content-Length": String(end - start + 1),
      });
      return res.end(mp4.subarray(start, end + 1));
    }
    if (cdnSlow) {
      const chunks = 8;
      const size = Math.ceil(mp4.length / chunks);
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(mp4.length) });
      for (let i = 0; i < chunks; i++) {
        if (res.destroyed) return;
        res.write(mp4.subarray(i * size, (i + 1) * size));
        if (i < chunks - 1) await delay(160);
      }
      return res.end();
    }
    res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(mp4.length) });
    return res.end(mp4);
  }
  if (url.pathname.startsWith("/cdn/sub/")) {
    res.writeHead(200, { "Content-Type": "application/x-subrip" });
    return res.end(srt);
  }

  const series = (id, title, detailPath, seasons, type = 2) => ({
    subjectId: id,
    subjectType: type,
    title,
    detailPath,
    season: 0,
    releaseDate: "2020-01-01",
    genre: "Drama,Crime",
    imdbRatingValue: "8.5",
    subtitles: "English",
    cover: { url: `${origin}/img/${detailPath}.png` },
  });

  const items = [
    series("long-series-1", "Long Running Show", "long-running", 8),
    series("three-series-1", "Three Season Show", "three-season", 3),
    series("movie-1", "UI Test Movie", "ui-test-movie", 0, 1),
  ];

  if (url.pathname === "/wefeed-h5api-bff/subject/everyone-search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { hot: [{ name: "Hot", items }] } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search-suggest") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { items: [{ word: "Breaking Bad" }] } }));
  }
  if (url.pathname === "/wefeed-h5api-bff/subject/search") {
    let body = "";
    for await (const c of req) body += c;
    const parsed = JSON.parse(body || "{}");
    const kw = String(parsed.keyword || "").toLowerCase();
    const matched = items.filter((i) => i.title.toLowerCase().includes(kw));
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: { pager: { page: 1, perPage: 20, hasMore: false, totalCount: matched.length }, items: matched },
      }),
    );
  }
  if (url.pathname === "/wefeed-h5api-bff/detail") {
    const dp = url.searchParams.get("detailPath");
    const subject = items.find((i) => i.detailPath === dp) || items[0];
    let seasons = [];
    if (dp === "long-running") {
      // 150 episodes in Season 1 (forces chunk tabs) + 7 more seasons.
      const eps = Array.from({ length: 150 }, (_, i) => i + 1).join(",");
      seasons = [{ se: 1, allEp: eps }, ...[2, 3, 4, 5, 6, 7, 8].map((se) => ({ se, maxEp: 2 }))];
    } else if (dp === "three-season") {
      seasons = [1, 2, 3].map((se) => ({ se, maxEp: 4 }));
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ code: 0, data: { subject, resource: { seasons } } }));
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<!doctype html><title>fixture</title>");
});
await new Promise((r) => vdFixture.listen(0, "127.0.0.1", r));
const vdOrigin = `http://127.0.0.1:${vdFixture.address().port}`;

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-ui2-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const profileDir = path.join(tempRoot, "profile");
await mkdir(deskFolder, { recursive: true });
await mkdir(path.join(profileDir, "Default"), { recursive: true });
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

const fileActions = [];
const appPort = 4381;
const appOrigin = `http://127.0.0.1:${appPort}`;
const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: vdOrigin + "/",
  moviesSite: vdOrigin + "/",
  braveSession: unavailableBrave,
  onFileAction: async (mode, targetPath) => fileActions.push({ mode, path: targetPath }),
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

  // #60: Anime tab has no browser session -> honest notice with Copy inspect URL.
  await page.getByRole("button", { name: "Copy inspect URL" }).waitFor({ timeout: 15000 });
  console.log("  [ok] #60 Copy inspect URL on the connect notice");

  // #19: "All" lives in the provider rail as a third tab.
  const allTab = page.getByRole("tab", { name: "All", exact: true });
  assert.equal(await allTab.count(), 1, "#19 All tab present in navbar rail");
  assert.equal(await page.getByRole("button", { name: "Search scope" }).count(), 0, "#19 scope dropdown removed");

  // Switch to Movies & Series.
  await page.getByRole("tab", { name: "Movies & Series" }).click();
  await page.getByText("Long Running Show").first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator("select").count(), 0, "Zero native <select> elements");

  // #52: decorative poster images inside labeled card buttons use alt="".
  const cardAlts = await page.locator(".firn-anime-card img").evaluateAll((els) => els.map((e) => e.getAttribute("alt")));
  assert.ok(cardAlts.length > 0 && cardAlts.every((a) => a === ""), "#52 card thumbnails use alt=\"\"");

  // #78: filter/sort pills on the movies grid.
  const sortGroup = page.getByRole("group", { name: "Sort by" });
  assert.equal(await sortGroup.count(), 1, "#78 sort pills present");
  await page.getByRole("button", { name: "Movies", exact: true }).click();
  await page.getByText("UI Test Movie").first().waitFor({ timeout: 5000 });
  assert.equal(await page.getByText("Long Running Show").count(), 0, "#78 type filter hides series");
  await page.getByRole("button", { name: "All", exact: true }).first().click();
  await page.getByText("Long Running Show").first().waitFor({ timeout: 5000 });

  // #79: typeahead suggestions panel for a query with no results yet.
  const heroInput = page.locator(".hero-search-shell input");
  await heroInput.focus();
  await heroInput.fill("zzz");
  await page.getByRole("option", { name: "Breaking Bad" }).waitFor({ timeout: 5000 });
  console.log("  [ok] #19/#52/#78/#79 rail tab, alt, filter pills, typeahead");

  // #64: pasting a VideoDownloader URL resolves to its search query.
  await heroInput.fill("");
  await heroInput.evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "https://videodownloader.site/?q=Long+Running");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.querySelector(".hero-search-shell input")?.value === "Long Running", null, { timeout: 5000 });
  console.log("  [ok] #64 smart URL paste resolved into the search query");
  await heroInput.fill("");

  // #22: 8 seasons -> compact FirnSelect season selector (button "Season").
  await page.getByText("Long Running Show").first().click();
  await page.getByRole("heading", { name: "Long Running Show" }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator(".season-tabs-group").count(), 0, "#22 tablist hidden when seasons > 6");
  const seasonSelect = page.getByRole("button", { name: "Season", exact: true });
  await seasonSelect.waitFor({ timeout: 5000 });
  assert.match(await seasonSelect.innerText(), /Season 1/);
  // #18: 150 episodes -> chunk tabs 1–100 and 101–150, only 100 tiles mounted.
  await page.locator(".episode-chunk-tabs").waitFor({ timeout: 5000 });
  assert.equal(await page.locator(".ep-tile").count(), 100, "#18 only the first 100 tiles mount");
  await page.getByRole("tab", { name: "101–150" }).click();
  assert.equal(await page.locator(".ep-tile").count(), 50, "#18 second chunk shows the remaining 50");
  await page.getByRole("tab", { name: "1–100" }).click();
  console.log("  [ok] #18/#22 episode chunk tabs + compact season selector");

  // #20 / #55 / #58 / #70: range adornments, aria-invalid, submit hint, disk preview.
  const rangeBox = page.getByRole("textbox", { name: "Episode range" });
  await rangeBox.fill("abc");
  assert.equal(await rangeBox.getAttribute("aria-invalid"), "true", "#55 invalid range sets aria-invalid");
  assert.equal(await rangeBox.getAttribute("aria-describedby"), "movie-range-error");
  await page.locator(".range-clear-adornment").click();
  assert.equal(await rangeBox.inputValue(), "", "#20 clear adornment empties the range");
  assert.equal(await page.locator(".quick-select-seg").count(), 1, "#20 All/Unsaved segmented pill present");
  await page.locator(".quick-select-seg").getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 100, "#20 quick-select All selects the chunk");

  // #70 disk preview (720p bytes = 300 MB; 100 selected).
  await page.locator(".dock-disk-preview").waitFor({ timeout: 5000 });
  assert.match(await page.locator(".dock-disk-preview").innerText(), /41\.91 GB/);

  // #21 options popover.
  await page.getByRole("button", { name: "Download options" }).click();
  await page.locator(".dock-options-popover").waitFor({ timeout: 3000 });
  assert.ok(await page.locator(".dock-options-popover input[type=checkbox]").count() >= 1, "#21 popover holds Fallback (+ Embed .mkv when ffmpeg is present)");
  assert.match(await page.locator(".dock-options-popover").innerText(), /Fallback/, "#21 popover lists Fallback");
  await page.keyboard.press("Escape");

  // #58: clear selection -> submit stays focusable and shows a hint.
  await page.locator(".range-clear-adornment").click();
  await page.getByRole("button", { name: "Select episodes" }).click({ force: true });
  await page.locator(".dock-submit-hint").waitFor({ timeout: 3000 });
  console.log("  [ok] #20/#21/#55/#58/#70 adornments, options popover, aria-invalid, submit hint, disk preview");

  // #44: 3-season show -> arrow keys move the season tablist.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Three Season Show").first().click();
  await page.getByRole("heading", { name: "Three Season Show" }).waitFor({ timeout: 10000 });
  const seasonTabs = page.locator(".season-tabs-group");
  await seasonTabs.getByRole("tab", { name: "Season 1" }).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await seasonTabs.getByRole("tab", { name: "Season 2" }).getAttribute("aria-selected"), "true", "#44 ArrowRight moves season tabs");

  // #34 + #38 + #24 + #73 + #75 + #77: download a movie via the direct engine.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("UI Test Movie").first().click();
  await page.getByRole("heading", { name: "UI Test Movie" }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator(".movie-feature-strip").count(), 0, "#34 old feature row removed");
  assert.equal(await page.locator(".movie-inline-note").count(), 1, "#34 inline note present");

  cdnSlow = true;
  await page.getByRole("button", { name: "Download movie" }).click();
  // #38: drawer stays closed; toast offers "View Queue →".
  const viewQueue = page.getByRole("button", { name: "View Queue →" });
  await viewQueue.waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole("dialog", { name: "Downloads" }).count(), 0, "#38 queue drawer did not force open");
  // #24: ambient progress appears in the navbar while streaming.
  await page.locator(".queue-ambient-track").waitFor({ timeout: 8000 });
  console.log("  [ok] #24/#34/#38/#44 ambient progress, collapsed movie note, toast action, arrow-key tabs");
  cdnSlow = false;

  // Wait for the saved item, then open the drawer from the toast/queue button.
  await page.getByRole("button", { name: "Open download queue" }).click();
  await page.getByRole("dialog", { name: "Downloads" }).waitFor({ timeout: 5000 });
  await page.getByRole("tab", { name: /Saved/ }).click();
  await page.locator(".q-row.status-saved").first().waitFor({ timeout: 20000 });

  // #31: drag-to-reorder in the UI (drag a waiting row's lower half to bottom).
  // Pause the queue, add two waiting items, then dispatch HTML5 DnD events.
  await page.getByRole("tab", { name: /Queue/ }).click();
  const pauseBtn = page.getByRole("button", { name: "Pause queue" });
  if (await pauseBtn.count()) await pauseBtn.click();
  // Seed two queued items directly through the API so they stay waiting.
  for (const ep of [1, 2]) {
    await page.request.post(`${appOrigin}/api/jobs`, {
      headers: { Origin: appOrigin, "Content-Type": "application/json" },
      data: {
        provider: "movies",
        title: "Drag Test Show",
        isMovie: false,
        season: 1,
        episodes: String(ep),
        quality: 720,
        fallback: true,
        detailPath: "three-season",
        subjectId: "three-series-1",
      },
    });
  }
  await page.locator(".q-row.status-queued").nth(1).waitFor({ timeout: 8000 });
  // Real drags span multiple frames; wait for React to render the drag state
  // between dragstart -> dragover -> drop.
  const dragResult = await page.evaluate(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const rows = [...document.querySelectorAll(".q-row.status-queued")];
    if (rows.length < 2) return { ok: false, reason: "not enough rows" };
    const dt = new DataTransfer();
    const [first, second] = rows;
    first.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
    await wait(80);
    const rect = second.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rect.left + 20, clientY: rect.bottom - 4 };
    second.dispatchEvent(new DragEvent("dragover", opts));
    await wait(80);
    second.dispatchEvent(new DragEvent("drop", opts));
    await wait(80);
    first.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
    return { ok: true };
  });
  assert.ok(dragResult.ok, `#31 UI drag setup: ${dragResult.reason || ""}`);
  await delay(500);
  const afterDrag = await (await page.request.get(`${appOrigin}/api/state`)).json();
  const queuedEps = afterDrag.items
    .filter((i) => i.title === "Drag Test Show" && i.status === "queued")
    .map((i) => i.episode);
  assert.deepEqual(queuedEps, [2, 1], `#31 UI drag moved the first waiting row below the second (got ${queuedEps})`);
  // Clean up the test rows and resume.
  for (const item of afterDrag.items.filter((i) => i.title === "Drag Test Show")) {
    await page.request.post(`${appOrigin}/api/queue`, {
      headers: { Origin: appOrigin, "Content-Type": "application/json" },
      data: { op: "remove", id: item.id },
    });
  }
  await page.getByRole("button", { name: "Resume queue" }).click().catch(() => {});
  await page.getByRole("tab", { name: /Saved/ }).click();
  await page.locator(".q-row.status-saved").first().waitFor({ timeout: 8000 });
  console.log("  [ok] #31 UI drag-to-reorder moved a waiting item down");

  // #73: open root folder.
  fileActions.length = 0;
  await page.getByRole("button", { name: "Root folder" }).click();
  await delay(600);
  assert.equal(fileActions[0]?.mode, "open", `#73 Root folder action invoked (got ${JSON.stringify(fileActions)})`);

  // #75: watched toggle dims the row.
  const watchedBtn = page.getByRole("button", { name: /Mark UI Test Movie watched/i }).first();
  await watchedBtn.click();
  await page.locator(".q-row.status-saved.is-watched").first().waitFor({ timeout: 5000 });

  // #77: Firn Theater preview modal + Range media endpoint.
  await page.getByRole("button", { name: /Preview UI Test Movie/i }).first().click();
  await page.locator(".theater-modal").waitFor({ timeout: 5000 });
  const videoSrc = await page.locator(".theater-modal video").getAttribute("src");
  assert.match(videoSrc || "", /\/files\/[a-f0-9-]+\/media$/);
  const rangeRes = await page.request.get(`${appOrigin}${videoSrc}`, { headers: { Range: "bytes=0-99" } });
  assert.equal(rangeRes.status(), 206, "#77 media endpoint answers 206 for Range");
  assert.equal((await rangeRes.body()).length, 100);
  await page.getByRole("button", { name: "Close preview" }).click();
  console.log("  [ok] #73/#75/#77 open folder, watched toggle, theater preview + 206 Range");

  // #74: the Continue shelf lists the just-saved title on the movies grid.
  await page.getByRole("button", { name: "Close panel" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.locator(".continue-shelf").waitFor({ timeout: 5000 });
  assert.match(await page.locator(".continue-shelf").innerText(), /UI Test Movie/);
  console.log("  [ok] #74 continue shelf");

  assert.deepEqual(pageErrors, [], "Zero runtime page errors");
  console.log("PASS: Second-batch UI upgrades verified end-to-end!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  vdFixture.closeAllConnections();
  vdFixture.close();
}
