import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";
import { runDownload } from "../src/runner.mjs";
import { createBraveSession } from "../src/brave-session.mjs";
import { downloadFromTab } from "../src/brave-download.mjs";
import { parseEpisodes } from "../src/episodes.mjs";
const publicClip =
  "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4";
const expected =
  "0cd83d944a6ca7822b4a8306cecc60a36e859b041f6702c6a1ad9ead78924451";
const folder = await mkdtemp(
  path.join(process.env.TEST_OUTPUT || os.tmpdir(), "episode-desk-"),
);
const stateFile = path.join(folder, "session.json");
const digest = (b) => createHash("sha256").update(b).digest("hex");
const times = new Map();
let hits = 0,
  homeRequests = 0,
  successfulSearchRequests = 0,
  blocked = false,
  denySearch = false,
  deniedSearchRequests = 0,
  lastTransfer;
const fixture = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const ep = url.searchParams.get("e"),
    q = url.searchParams.get("q"),
    audio = url.searchParams.get("a");
  if (url.pathname === "/file") {
    hits++;
    lastTransfer = [ep, q, audio];
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Disposition": 'attachment; filename="flower.mp4"',
    });
    // Fetch the known public CC0 clip anew for every browser transfer.
    const curl = spawn("curl", [
      "--fail",
      "--silent",
      "--show-error",
      "--location",
      "--max-time",
      "60",
      publicClip,
    ]);
    curl.stdout.pipe(res, { end: false });
    curl.once("close", (code) => (code === 0 ? res.end() : res.destroy()));
    res.once("close", () => {
      if (curl.exitCode === null) curl.kill();
    });
    return;
  }
  const html = (body) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  };
  if (url.pathname === "/personal") return html("<title>Personal tab</title>");
  if (url.pathname === "/") {
    homeRequests++;
    assert.match(req.headers.cookie || "", /desk_test_session=existing/);
  }
  if (url.pathname === "/" && blocked)
    return html("<h1>Sorry, you have been blocked</h1>");
  if (url.pathname === "/api" && url.searchParams.get("m") === "search" && denySearch) {
    deniedSearchRequests++;
    res.writeHead(403);
    return res.end();
  }
  if (url.pathname === "/" && denySearch)
    return html('<input placeholder="Search"><script>document.querySelector("input").onkeyup = e => { if (e.target.value === "Hunter x Hunter") fetch("/api?m=search&q=" + encodeURIComponent(e.target.value.toLowerCase())) }</script>');
  if (url.pathname === "/api" && url.searchParams.get("m") === "search") {
    successfulSearchRequests++;
    res.writeHead(200);
    return setTimeout(() => res.end("ok"), 4500);
  }
  if (url.pathname === "/")
    return html(`<input placeholder="Search" readonly><input placeholder="Search" disabled>
      <input name="q" placeholder="Search" value="Previous title">
      <div class="search-results-wrap" hidden>
        <a href="/anime/wrong">Hunter x Hunter<br>Fall 1999</a>
        <a href="/anime/movie">Hunter x Hunter Movie<br>Fall 2011</a>
        <a href="/anime/test">Hunter x Hunter (2011)</a>
      </div>
      <script>
        document.querySelector('[name="q"]').onkeyup = async e => {
          if (e.target.value !== "Hunter x Hunter") return;
          await (await fetch("/api?m=search&q=" + encodeURIComponent(e.target.value))).text();
          document.querySelector(".search-results-wrap").hidden = false;
        };
      </script>`);
  if (url.pathname === "/anime/test") {
    if (!url.search) return html(
      '<title>Opening series</title><script>setTimeout(() => location.replace("?listing"), 30)</script>',
    );
    const heading = "<h1>Hunter x Hunter (2011)</h1>";
    const episodes = (numbers) => numbers.map((n) =>
      '<a href="/play/show/' + n + '">Watch Episode ' + n + ' Online</a>',
    ).join(" ");
    if (url.search === "?page=3")
      return html(heading + episodes([70, 71, 72]) +
        '<ul class="pagination"><li class="active">3</li><li class="disabled"><a class="next-page" data-page="3">Next</a></li></ul>');
    const secondPage = episodes([51, 52, 53, 54, 62]) +
      '<nav class="pagination"><a rel="next" href="?page=3">Next</a></nav>';
    return html(heading +
      '<style>@keyframes moving{from{transform:translateX(0)}to{transform:translateX(24px)}}.page-link{display:inline-block;animation:moving .4s linear infinite alternate}</style>' +
      '<nav class="pagination" hidden><a class="next-page" data-page="2" href="/wrong">Next</a></nav>' +
      '<main>' + episodes([1, 510, 710, 71.5]) +
      '<ul class="pagination"><li class="active">1 (current)</li><li><a class="page-link next-page" data-page="2" data-sort="episode_asc" title="Go to Page 2">Next›</a></li></ul></main>' +
      '<script>document.querySelector("main .next-page").onclick = () => setTimeout(() => { document.querySelector("main").innerHTML = ' +
      JSON.stringify(secondPage) + '; }, 180)</script>');
  }
  if (url.pathname.startsWith("/play/")) {
    const n = url.pathname.split("/").pop();
    const link = (quality, track) =>
      '<a target="_blank" href="/timer?e=' +
      n +
      "&q=" +
      quality +
      "&a=" +
      track +
      '">' +
      quality +
      "p " +
      (track === "dub" ? "<b>eng</b>" : "") +
      "</a>";
    return html(
      (n === "71"
        ? '<a id="downloadMenu" class="dropdown-toggle" data-toggle="dropdown" onclick="document.querySelector(\'#pickDownload\').hidden=false">Download</a><div hidden id="pickDownload" class="dropdown-menu">'
        : '<button id="pickDownload" onclick="document.querySelector(\'.dropdown-menu\').hidden=false">Download</button><div hidden class="dropdown-menu">') +
        link(1080, "dub") +
        (n === "52" ? "" : link(1080, "sub")) +
        link(720, "sub") +
        "</div>",
    );
  }
  if (url.pathname === "/timer") {
    times.set(ep, Date.now() + 400);
    return html(
      "<button disabled onclick=\"location.href='http://localhost:" +
        fixture.address().port +
        "/kwik" +
        url.search +
        '\'">Continue</button><script>setTimeout(()=>document.querySelector("button").disabled=false,500)</script>',
    );
  }
  if (url.pathname === "/kwik") {
    assert.ok(Date.now() >= times.get(ep));
    return html(
      '<a ' + (ep === "52" ? 'target="_blank" ' : "") +
        'href="/file?e=' + ep + "&q=" + q + "&a=" + audio + '">Download</a>',
    );
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => fixture.listen(0, "127.0.0.1", r));
const appPort = Number(process.env.TEST_PORT || 4352);
const host = "http://127.0.0.1:" + appPort;
const profileDir = path.join(folder, "test-browser");
const nativeDownloads = path.join(folder, "brave-downloads");
await mkdir(nativeDownloads);
await mkdir(path.join(profileDir, "Default"), { recursive: true });
await writeFile(path.join(profileDir, "Default", "Preferences"), JSON.stringify({
  download: { default_directory: nativeDownloads, prompt_for_download: false },
}));
const fixtureOptions = {
  site: "http://127.0.0.1:" + fixture.address().port,
  kwikHost: (h) => h === "localhost",
};
// Only the test starts a browser. The production runner discovers this existing
// session by the same marker that Brave writes for its remote-debugging setting.
const context = await chromium.launchPersistentContext(profileDir, {
  executablePath: process.env.BRAVE_PATH,
  headless: true,
  chromiumSandbox: true,
  args: ["--remote-debugging-port=0"],
  viewport: { width: 1360, height: 940 },
});
const startDesk = async () => {
  const desk = createDeskServer({
    port: appPort,
    folder,
    stateFile,
    braveSession: createBraveSession(profileDir),
    run: (job, opts) => runDownload(job, { ...fixtureOptions, ...opts }),
  });
  await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));
  return desk;
};
let desk = await startDesk();
function stopTestDesk() {
  const stopped = desk.stop();
  // The test restarts its server with the dashboard still open. Brave can
  // leave a speculative HTTP connection open without ever sending a request.
  desk.server.closeAllConnections();
  return stopped;
}
try {
  assert.deepEqual(parseEpisodes("51–52, 51, 54"), [51, 52, 54]);
  for (const expr of ["0", "52–51", "1-501", "2,,4"])
    assert.throws(() => parseEpisodes(expr));
  const personal = context.pages()[0];
  await personal.goto(fixtureOptions.site + "/personal");
  await personal.evaluate(() => {
    document.cookie = "desk_test_session=existing; Path=/";
    localStorage.setItem("desk_profile_marker", "usual profile");
  });
  const ui = await context.newPage();
  const errors = [];
  ui.on("pageerror", (e) => errors.push(String(e)));
  await ui.request.post(host + "/api/preferences", {
    headers: { origin: host },
    data: { browserMode: "automated" },
  });
  await ui.goto(host);
  await ui.getByText("Local server online").waitFor();
  await ui.evaluate(() => document.fonts.ready);
  if (process.env.SCREENSHOTS)
    await ui.screenshot({
      path: path.join(process.env.SCREENSHOTS, "studio.jpg"),
      type: "jpeg",
      quality: 88,
      fullPage: true,
    });
  await ui.getByRole("button", { name: "Bulk", exact: true }).click();
  await ui.getByLabel("Episode range or list").fill("51-52, 51");
  const opening = ui.waitForEvent("popup");
  await ui.getByRole("button", { name: "Add 2 episodes to queue" }).click();
  const workTab = await opening;
  const windowId = async (page) => {
    const cdp = await context.newCDPSession(page);
    try { return (await cdp.send("Browser.getWindowForTarget")).windowId; }
    finally { await cdp.detach(); }
  };
  assert.equal(await windowId(workTab), await windowId(ui));
  await workTab.waitForURL(fixtureOptions.site + "/**");
  assert.equal(await workTab.evaluate(() => localStorage.getItem("desk_profile_marker")), "usual profile");
  assert.equal(await workTab.evaluate(() => window.opener === null), true);
  const rows = ui.locator(".queueitem");
  await rows.nth(1).waitFor();
  await ui.getByRole("button", { name: "Pause queue", exact: true }).click();
  await ui
    .locator(".queueitem .badge.saved")
    .first()
    .waitFor({ timeout: 90000 });
  assert.equal(hits, 1);
  await ui.getByRole("button", { name: "Resume queue", exact: true }).click();
  await ui
    .locator(".queueitem .badge.saved")
    .nth(1)
    .waitFor({ timeout: 90000 });
  const state = async () => (await ui.request.get(host + "/api/state")).json();
  async function waitForState(predicate, message) {
    const deadline = Date.now() + 30000;
    do {
      if (predicate(await state())) return;
      await delay(150);
    } while (Date.now() < deadline);
    assert.fail(message);
  }
  let s = await state();
  assert.equal(homeRequests, 1, "Same-series episodes should share one verified catalogue");
  assert.equal(successfulSearchRequests, 1, "A slow response should only submit the complete title once");
  assert.deepEqual(
    s.history.map((j) => [j.episode, j.file.quality, j.audio]),
    [
      [52, 720, "sub"],
      [51, 1080, "sub"],
    ],
  );
  for (const j of s.history)
    assert.equal(digest(await readFile(j.file.path)), expected);
  await ui.getByRole("link", { name: "Library", exact: true }).click();
  await ui.getByRole("textbox", { name: "Search saved files" }).fill("52");
  assert.equal(await ui.locator(".libraryrow").count(), 1);
  const copy = await downloadFromTab(ui,
    ui.getByRole("link", { name: "Save another copy of episode 52" }),
    new AbortController().signal);
  assert.equal(path.dirname(copy), nativeDownloads);
  await copyFile(copy, path.join(folder, "verified-sample.mp4"));
  assert.equal(
    digest(await readFile(path.join(folder, "verified-sample.mp4"))),
    expected,
  );
  await ui.getByRole("link", { name: "Preferences", exact: true }).click();
  await ui
    .getByRole("combobox", { name: "Audio track", exact: true })
    .selectOption("dub");
  await ui.getByLabel("Group files by series").check();
  await ui.getByRole("button", { name: "Save preferences" }).click();
  await ui.getByText("Preferences saved.").waitFor();
  await ui.getByRole("link", { name: "Studio", exact: true }).click();
  await ui.getByLabel("Episode number").fill("53");
  await ui.getByRole("button", { name: "Add episode to queue" }).click();
  await ui
    .locator(".queueitem .badge.saved")
    .nth(2)
    .waitFor({ timeout: 90000 });
  let item = (await state()).history[0];
  assert.equal(item.audio, "dub");
  assert.equal(
    path.basename(path.dirname(item.file.path)),
    "Hunter x Hunter (2011)",
  );
  assert.equal(digest(await readFile(item.file.path)), expected);
  await ui
    .getByRole("combobox", { name: "Audio track", exact: true })
    .selectOption("sub");
  await ui.getByLabel("Allow lower quality").uncheck();
  await ui.getByLabel("Episode number").fill("71");
  await ui.getByRole("button", { name: "Add episode to queue" }).click();
  await ui.locator(".queueitem .badge.saved").nth(3).waitFor({ timeout: 90000 });
  const episode71 = (await state()).history[0];
  assert.deepEqual([episode71.episode, episode71.file.quality, episode71.audio], [71, 1080, "sub"]);
  assert.deepEqual(lastTransfer, ["71", "1080", "sub"]);
  assert.equal(digest(await readFile(episode71.file.path)), expected);
  await ui.getByLabel("Episode number").fill("999");
  await ui.getByRole("button", { name: "Add episode to queue" }).click();
  await ui.getByText("Episode 999 was not found in the series list.").waitFor();
  await ui.getByLabel("Episode number").fill("52");
  await ui.getByRole("button", { name: "Add episode to queue" }).click();
  await ui
    .getByText("No subtitled option was available at 1080p.")
    .waitFor({ timeout: 45000 });
  await ui.getByRole("button", { name: "Bulk", exact: true }).click();
  await ui.getByLabel("Episode range or list").fill("51-54");
  await ui.getByRole("button", { name: "Add 4 episodes to queue" }).click();
  await ui.getByRole("button", { name: "Pause queue", exact: true }).click();
  await waitForState((s) => s.paused, "The queue did not pause before the ordering checks.");
  await ui.getByRole("button", { name: "Move episode 54 up" }).click();
  let waiting = (await state()).items
    .filter((j) => j.status === "queued")
    .map((j) => j.episode);
  assert.deepEqual(waiting, [52, 54, 53]);
  await ui.getByRole("button", { name: "Remove episode 53" }).click();
  await ui.getByRole("button", { name: "Remove episode 52" }).click();
  await ui.getByRole("button", { name: "Retry episode 52" }).click();
  if (await ui.getByRole("button", { name: "Cancel episode 51" }).count())
    await ui.getByRole("button", { name: "Cancel episode 51" }).click();
  await ui.setViewportSize({ width: 375, height: 812 });
  assert.ok(
    await ui.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  if (process.env.SCREENSHOTS)
    await ui.screenshot({
      path: path.join(process.env.SCREENSHOTS, "mobile.jpg"),
      type: "jpeg",
      quality: 85,
      fullPage: true,
    });
  assert.equal(
    (
      await ui.request.post(host + "/api/jobs", {
        data: {},
        headers: { origin: "https://example.com" },
      })
    ).status(),
    403,
  );
  await waitForState(
    (s) => !s.items.some((j) =>
        ["running", "verification", "cancelling"].includes(j.status),
    ),
    "The active episode did not stop.",
  );
  await stopTestDesk();
  assert.equal(personal.url(), fixtureOptions.site + "/personal");
  assert.equal(personal.isClosed(), false);
  assert.equal(ui.isClosed(), false);
  // The test and runner have separate CDP connections. Give the test client
  // time to receive any final target-closed notifications from Brave.
  await Promise.all(context.pages().filter((p) => p !== personal && p !== ui)
    .map((p) => p.waitForEvent("close", { timeout: 3000 }).catch(() => {})));
  assert.deepEqual(context.pages().map((p) => p.url()).sort(), [personal.url(), ui.url()].sort());
  desk = await startDesk();
  s = await state();
  assert.equal(s.paused, true);
  assert.equal(s.preferences.audio, "dub");
  assert.ok(s.history.length >= 3);
  assert.deepEqual(errors, []);
  blocked = true;
  const post = (route, data) =>
    ui.request.post(host + "/api/" + route, {
      data,
      headers: { origin: host },
    });
  for (const entry of s.items.filter((j) => j.status === "queued"))
    assert.equal(
      (await post("queue", { op: "remove", id: entry.id })).status(),
      200,
    );
  await post("queue", { op: "resume" });
  const priorHits = hits;
  await post("jobs", {
    title: "Hunter x Hunter (2011)",
    episodes: "51-52",
    onError: "continue",
  });
  await waitForState(
    (s) => s.paused && s.items.some((j) => j.detail.includes("blocked this browser")),
    "The blocked catalogue did not pause the queue.",
  );
  assert.equal(hits, priorHits);
  assert.equal(
    (await state()).items.filter((j) => j.status === "queued").length,
    1,
  );
  blocked = false;
  denySearch = true;
  await post("jobs", { title: "Hunter x Hunter (2011)", episode: 53, onError: "continue" });
  await post("queue", { op: "resume" });
  await waitForState(
    (s) => s.paused && s.items.some((j) => j.status === "error" && j.detail.includes("HTTP 403")),
    "The denied search did not pause the queue with its HTTP status.",
  );
  assert.equal(deniedSearchRequests, 1);
  assert.equal(hits, priorHits);
  console.log("Verified a denied series search reports HTTP 403 and pauses waiting episodes after one request.");
  console.log(
    "Verified exact edition selection beyond the first result and one series search across the batch.",
  );
  console.log(
    "Verified episode 71 in 1080p sub after an animated JS-only Next control, async list replacement and a normal Next link. Disabled and hidden controls and episodes 710 and 71.5 were skipped.",
  );
  console.log(
    "Verified automation in the dashboard window, existing profile storage, native downloads and unrelated tabs surviving cancellation and server shutdown.",
  );
  console.log(
    "Verified a hard site block paused remaining episodes even with continue-on-error.",
  );
  console.log(
    "Verified bulk, exact quality, fallback, audio, folder organization, saved files, pause/resume, reorder, remove, retry, persistence, mobile layout, origin checks and library browser download.",
  );
  console.log(
    JSON.stringify({
      folder,
      bytes: (await stat(path.join(folder, "verified-sample.mp4"))).size,
      sha256: expected,
      transfers: hits,
    }),
  );
} finally {
  await stopTestDesk();
  await context.close();
  fixture.close();
}
