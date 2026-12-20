import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";
import { createBraveSession } from "../src/brave-session.mjs";

const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);

const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate Brave or Chromium browser executable for Movies E2E check.");

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-movies-"));
const deskFolder = path.join(tempRoot, "Episode Desk");
const mockDocuments = path.join(tempRoot, "Documents");
const profileDir = path.join(tempRoot, "browser-profile");
const stateFile = path.join(tempRoot, "queue-v2.json");
const screenshotDir = process.env.SCREENSHOT_DIR || "";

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
  Buffer.alloc(256, 0x55),
]);

const sampleSrtEn = Buffer.from(
  "1\n00:00:01,000 --> 00:00:04,000\nSay my name.\n\n",
  "utf8",
);
const sampleSrtEs = Buffer.from(
  "1\n00:00:01,000 --> 00:00:04,000\nDi mi nombre.\n\n",
  "utf8",
);

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Local fixture replicating videodownloader.site BFF + exact React modal/bulk/queue DOM & dual downloads
const vdFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${vdFixture.address().port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }

  if (url.pathname.startsWith("/cdn/video/")) {
    const fname = path.basename(url.pathname);
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Disposition": `attachment; filename="${fname}"`,
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(sampleMp4);
  }

  if (url.pathname.startsWith("/cdn/sub/")) {
    const isEs = url.pathname.includes("-es.");
    res.writeHead(200, {
      "Content-Type": "application/x-subrip",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(isEs ? sampleSrtEs : sampleSrtEn);
  }

  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "fixture-token" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }

  const catalogItems = [
    {
      subjectId: "6207982430134357800",
      subjectType: 2,
      title: "Breaking Bad S5",
      detailPath: "breaking-bad-ej6Bp0MCAo7",
      season: 5,
      releaseDate: "2012-07-15",
      genre: "Crime,Drama,Thriller",
      imdbRatingValue: "9.5",
      description:
        "Walter White's empire reaches its perilous apex in the final season.",
      subtitles: "English,Español,Français",
      cover: { url: `${origin}/img/bb-s5.png` },
    },
    {
      subjectId: "9901234567890",
      subjectType: 1,
      title: "El Camino: A Breaking Bad Movie",
      detailPath: "el-camino-movie-123",
      season: 0,
      releaseDate: "2019-10-11",
      genre: "Crime,Drama,Thriller",
      imdbRatingValue: "7.3",
      description:
        "Fugitive Jesse Pinkman runs from his captors, the law, and his past.",
      subtitles: "English,Español",
      cover: { url: `${origin}/img/el-camino.png` },
    },
  ];

  if (url.pathname === "/wefeed-h5api-bff/subject/everyone-search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          everyoneSearch: [{ title: "Breaking Bad" }],
          hot: [{ category: "Featured", name: "Featured", items: catalogItems }],
        },
      }),
    );
  }

  if (url.pathname === "/wefeed-h5api-bff/subject/search") {
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    const parsed = JSON.parse(rawBody || "{}");
    const kw = String(parsed.keyword || "").toLowerCase();
    const matched = catalogItems.filter((i) => i.title.toLowerCase().includes(kw));
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          pager: { page: "1", perPage: 20, hasMore: false, totalCount: matched.length },
          items: matched,
        },
      }),
    );
  }

  if (url.pathname === "/wefeed-h5api-bff/detail") {
    const dp = url.searchParams.get("detailPath");
    const isMovie = dp === "el-camino-movie-123";
    const subject = isMovie ? catalogItems[1] : catalogItems[0];
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          subject,
          resource: isMovie
            ? {}
            : {
                seasons: [
                  { se: 4, maxEp: 13 },
                  { se: 5, maxEp: 4 },
                ],
              },
        },
      }),
    );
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
            {
              id: "dl-1080",
              format: "MP4",
              resolution: 1080,
              size: "548378245",
              url: "",
              vipLocked: true,
            },
            {
              id: "dl-720",
              format: "MP4",
              resolution: 720,
              size: "306471085",
              url: `${origin}/cdn/video/${tag}-720P.mp4`,
              vipLocked: false,
            },
            {
              id: "dl-480",
              format: "MP4",
              resolution: 480,
              size: "158560577",
              url: `${origin}/cdn/video/${tag}-480P.mp4`,
              vipLocked: false,
            },
          ],
          captions: [
            {
              id: "cap-en",
              lan: "en",
              lanName: "English",
              size: "33020",
              url: `${origin}/cdn/sub/${tag}-en.srt`,
            },
            {
              id: "cap-es",
              lan: "es",
              lanName: "Español",
              size: "32450",
              url: `${origin}/cdn/sub/${tag}-es.srt`,
            },
          ],
        },
      }),
    );
  }

  // Serve realistic videodownloader.site SPA page for UI interaction
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>OmniSave Fixture</title></head>
<body>
  <header>
    <button type="button" title="Download Queue" id="headerQueueBtn">Queue</button>
  </header>
  <main>
    <form id="searchForm">
      <input type="text" class="input-shell" placeholder="Search video, movie, TV show, or anime title..." />
      <button type="submit">Search</button>
    </form>
    <section id="resultsGrid"></section>
  </main>
  <div id="modalRoot"></div>
  <div id="queueRoot"></div>
  <script>
    const ORIGIN = location.origin;
    let searchItems = [];
    let modalItem = null;
    let modalDetail = null;
    let modalDl = null;
    let selectedSeason = 5;
    let bulkMode = false;
    let bulkSelected = new Set();
    let includeSubs = false;
    let chosenSubLan = "en";
    let chosenRes = 720;
    let queueOpen = false;

    function readQueue() {
      try { return JSON.parse(localStorage.getItem("omnisave_download_queue_v2") || "[]"); }
      catch { return []; }
    }
    function writeQueue(jobs) {
      localStorage.setItem("omnisave_download_queue_v2", JSON.stringify(jobs));
      renderQueue();
    }

    document.getElementById("headerQueueBtn").onclick = () => {
      queueOpen = !queueOpen;
      renderQueue();
    };

    async function doSearch(q) {
      const r = await fetch("/wefeed-h5api-bff/subject/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: q, page: 1, perPage: 20, subjectType: 0 })
      });
      const j = await r.json();
      searchItems = j.data.items || [];
      renderResults();
    }

    document.getElementById("searchForm").onsubmit = (e) => {
      e.preventDefault();
      doSearch(document.querySelector(".input-shell").value);
    };

    function renderResults() {
      const grid = document.getElementById("resultsGrid");
      grid.innerHTML = "";
      searchItems.forEach((item) => {
        const card = document.createElement("div");
        card.className = "group/card";
        card.innerHTML = '<img src="' + item.cover.url + '" alt="' + item.title + '" />' +
          '<span class="uppercase">' + (item.subjectType === 1 ? "Movie" : "TV Series") + '</span>' +
          '<h3>' + item.title + '</h3>';
        card.onclick = () => openModal(item);
        grid.appendChild(card);
      });
    }

    async function openModal(item) {
      modalItem = item;
      bulkMode = false;
      bulkSelected = new Set();
      includeSubs = false;
      const dRes = await fetch("/wefeed-h5api-bff/detail?detailPath=" + encodeURIComponent(item.detailPath));
      modalDetail = (await dRes.json()).data;
      const seasons = modalDetail.resource?.seasons || [];
      selectedSeason = item.season > 0 ? item.season : (seasons[0]?.se || 0);
      const dlRes = await fetch("/wefeed-h5api-bff/subject/download?subjectId=" + item.subjectId + "&se=" + selectedSeason + "&ep=" + (seasons.length ? 1 : 0) + "&detailPath=" + item.detailPath);
      modalDl = (await dlRes.json()).data;
      chosenSubLan = modalDl.captions[0]?.lan || "en";
      chosenRes = (modalDl.downloads.find((d) => !d.vipLocked) || modalDl.downloads[0]).resolution;
      renderModal();
    }

    function closeModal() {
      modalItem = null;
      document.getElementById("modalRoot").innerHTML = "";
    }

    function triggerAnchorDownload(url, filename) {
      const a = document.createElement("a");
      a.href = url;
      if (filename) a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    async function triggerBlobSubDownload(url, filename) {
      const res = await fetch(url);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      triggerAnchorDownload(blobUrl, filename);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    }

    function renderModal() {
      const root = document.getElementById("modalRoot");
      if (!modalItem) { root.innerHTML = ""; return; }
      const seasons = modalDetail.resource?.seasons || [];
      const curSeasonObj = seasons.find((s) => s.se === selectedSeason);
      const maxEp = curSeasonObj ? curSeasonObj.maxEp : 0;

      let html = '<div role="dialog" aria-modal="true" aria-labelledby="download-modal-title">' +
        '<div><h2 id="download-modal-title">Download Options</h2><button type="button" id="closeModalBtn">X</button></div>' +
        '<h3>' + modalItem.title + '</h3>';

      if (seasons.length > 0) {
        html += '<div><button type="button" id="seasonBtn">Season ' + selectedSeason + '</button></div>';
        html += '<div><button type="button" id="bulkSelectBtn">Bulk Select</button></div>';
        html += '<div id="epButtons">';
        for (let e = 1; e <= maxEp; e++) {
          html += '<button type="button" data-ep="' + e + '">' + e + '</button>';
        }
        html += '</div>';

        if (bulkMode && bulkSelected.size > 0) {
          html += '<div id="bulkBar">';
          html += '<label><input type="checkbox" id="alsoSubCheck" ' + (includeSubs ? 'checked' : '') + ' />Also download subtitles</label>';
          if (includeSubs) {
            html += '<div role="listbox">';
            modalDl.captions.forEach((c) => {
              html += '<button type="button" role="option" data-sub-lan="' + c.lan + '">' + c.lanName + '</button>';
            });
            html += '</div>';
          }
          modalDl.downloads.forEach((d) => {
            html += '<button type="button" data-bulk-res="' + d.resolution + '" class="' + (d.vipLocked ? 'text-amber-300' : '') + '">' + d.resolution + 'P</button>';
          });
          html += '<button type="button" id="queueSubmitBtn">Queue ' + bulkSelected.size + ' ' + (bulkSelected.size === 1 ? 'Episode' : 'Episodes') + '</button>';
          html += '</div>';
        }
      }

      // Direct quality & subtitle cards (used by Movies — exact React div layout with no whitespace in textContent + download svg)
      html += '<div id="directQualities"><button type="button">Data Saver</button>';
      modalDl.downloads.forEach((d) => {
        html += '<button type="button" data-direct-res="' + d.resolution + '" class="' + (d.vipLocked ? 'border-[rgba(255,184,0,0.28)]' : 'border-white/10') + '"><div>' + d.resolution + 'P</div><div>MP4</div><div>300 MB</div><svg></svg></button>';
      });
      html += '</div><div id="directSubs">';
      modalDl.captions.forEach((c) => {
        html += '<button type="button" data-direct-sub="' + c.lan + '"><div>' + c.lanName + '</div><div>32.45 KB</div></button>';
      });
      html += '</div></div>';

      root.innerHTML = html;
      document.getElementById("closeModalBtn").onclick = closeModal;

      const bulkBtn = document.getElementById("bulkSelectBtn");
      if (bulkBtn) {
        bulkBtn.onclick = () => { bulkMode = !bulkMode; bulkSelected = new Set(); renderModal(); };
      }

      root.querySelectorAll("[data-ep]").forEach((btn) => {
        btn.onclick = () => {
          const ep = Number(btn.getAttribute("data-ep"));
          if (bulkMode) {
            const k = selectedSeason + ":" + ep;
            if (bulkSelected.has(k)) bulkSelected.delete(k); else bulkSelected.add(k);
            renderModal();
          }
        };
      });

      const subChk = document.getElementById("alsoSubCheck");
      if (subChk) {
        subChk.onchange = (ev) => { includeSubs = ev.target.checked; renderModal(); };
      }

      root.querySelectorAll("[data-sub-lan]").forEach((btn) => {
        btn.onclick = () => { chosenSubLan = btn.getAttribute("data-sub-lan"); renderModal(); };
      });

      root.querySelectorAll("[data-bulk-res]").forEach((btn) => {
        btn.onclick = () => { chosenRes = Number(btn.getAttribute("data-bulk-res")); renderModal(); };
      });

      const qBtn = document.getElementById("queueSubmitBtn");
      if (qBtn) {
        qBtn.onclick = () => {
          const tasks = [...bulkSelected].map((k) => {
            const [se, ep] = k.split(":").map(Number);
            return { se, ep, status: "pending" };
          }).sort((a, b) => a.ep - b.ep);
          const cap = modalDl.captions.find((c) => c.lan === chosenSubLan);
          const job = {
            id: modalItem.subjectId + "-s" + selectedSeason,
            subjectId: modalItem.subjectId,
            detailPath: modalItem.detailPath,
            title: modalItem.title,
            season: selectedSeason,
            requestedResolution: chosenRes,
            withSubtitle: includeSubs,
            subtitleLan: includeSubs ? chosenSubLan : undefined,
            subtitleLanName: includeSubs ? cap?.lanName : undefined,
            tasks,
            createdAt: Date.now()
          };
          queueOpen = true;
          writeQueue([job]);
          closeModal();
        };
      }

      root.querySelectorAll("[data-direct-res]").forEach((btn) => {
        btn.onclick = () => {
          const resNum = Number(btn.getAttribute("data-direct-res"));
          const dl = modalDl.downloads.find((d) => d.resolution === resNum && !d.vipLocked);
          if (dl) triggerAnchorDownload(dl.url, modalItem.title + "_" + resNum + "p.mp4");
        };
      });

      root.querySelectorAll("[data-direct-sub]").forEach((btn) => {
        btn.onclick = () => {
          const lan = btn.getAttribute("data-direct-sub");
          const cap = modalDl.captions.find((c) => c.lan === lan);
          if (cap) triggerBlobSubDownload(cap.url, modalItem.title + "_" + lan + ".srt");
        };
      });
    }

    function renderQueue() {
      const root = document.getElementById("queueRoot");
      if (!queueOpen) { root.innerHTML = ""; return; }
      const jobs = readQueue();
      let html = '<div class="fixed bottom-5 right-5"><div><span>Download Queue</span></div>';
      jobs.forEach((job) => {
        html += '<div><p>' + job.title + '</p>';
        job.tasks.forEach((t) => {
          const code = "S" + String(t.se).padStart(2, "0") + "E" + String(t.ep).padStart(2, "0");
          html += '<div><span>' + code + '</span>';
          if (t.status === "pending") {
            html += '<button type="button" data-save-job="' + job.id + '" data-se="' + t.se + '" data-ep="' + t.ep + '">Save</button>';
          } else {
            html += '<span>Saved</span>';
          }
          html += '</div>';
        });
        html += '</div>';
      });
      html += '</div>';
      root.innerHTML = html;

      root.querySelectorAll("[data-save-job]").forEach((btn) => {
        btn.onclick = async () => {
          const jobId = btn.getAttribute("data-save-job");
          const se = Number(btn.getAttribute("data-se"));
          const ep = Number(btn.getAttribute("data-ep"));
          const jobsNow = readQueue();
          const job = jobsNow.find((j) => j.id === jobId);
          const dlRes = await fetch("/wefeed-h5api-bff/subject/download?subjectId=" + job.subjectId + "&se=" + se + "&ep=" + ep + "&detailPath=" + job.detailPath);
          const data = (await dlRes.json()).data;
          const unlocked = data.downloads.filter((d) => !d.vipLocked).sort((a, b) => b.resolution - a.resolution);
          const pick = unlocked.find((d) => d.resolution <= job.requestedResolution) || unlocked[0];
          triggerAnchorDownload(pick.url, job.title + "_S" + String(se).padStart(2, "0") + "E" + String(ep).padStart(2, "0") + "_" + pick.resolution + "p.mp4");
          if (job.withSubtitle && job.subtitleLan) {
            const cap = data.captions.find((c) => c.lan === job.subtitleLan);
            if (cap) {
              await triggerBlobSubDownload(cap.url, job.title + "_S" + String(se).padStart(2, "0") + "E" + String(ep).padStart(2, "0") + "_" + cap.lan + ".srt");
            }
          }
          const task = job.tasks.find((x) => x.se === se && x.ep === ep);
          task.status = "saved";
          writeQueue(jobsNow);
        };
      });
    }
  </script>
</body>
</html>`);
});

// Simple AnimePahe fixture for initial tab load
const animeFixture = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === "/api" && url.searchParams.get("m") === "airing") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        current_page: 1,
        last_page: 1,
        total: 1,
        data: [
          {
            id: 1,
            anime_title: "Frieren: Beyond Journey's End",
            anime_session: "frieren-uuid",
            episode: 28,
            snapshot: null,
            audio: "jpn",
            fansub: "SubsPlease",
            session: "play-1",
          },
        ],
      }),
    );
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end("<title>Anime Fixture</title>");
});

await new Promise((r) => vdFixture.listen(0, "127.0.0.1", r));
await new Promise((r) => animeFixture.listen(0, "127.0.0.1", r));

const vdOrigin = `http://127.0.0.1:${vdFixture.address().port}`;
const animeOrigin = `http://127.0.0.1:${animeFixture.address().port}`;
const appPort = 4369;
const appOrigin = `http://127.0.0.1:${appPort}`;

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  args: ["--remote-debugging-port=0"],
  viewport: { width: 1380, height: 880 },
});

const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: animeOrigin + "/",
  moviesSite: vdOrigin + "/",
  braveSession: createBraveSession(profileDir),
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

try {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(appOrigin);
  await page.getByText("Frieren: Beyond Journey's End").first().waitFor({ timeout: 15000 });

  // 1. Verify top provider switcher tabs (Anime vs Movies & Series)
  const animeTab = page.getByRole("tab", { name: "Anime" });
  const moviesTab = page.getByRole("tab", { name: "Movies & Series" });
  assert.equal(await animeTab.getAttribute("aria-selected"), "true");
  assert.equal(await moviesTab.getAttribute("aria-selected"), "false");

  await moviesTab.click();
  assert.equal(await moviesTab.getAttribute("aria-selected"), "true");
  await page.getByText("Breaking Bad S5").first().waitFor({ timeout: 15000 });

  if (screenshotDir) {
    await mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: path.join(screenshotDir, "movies-browse.png") });
  }

  // 2. Search for "Breaking Bad", open Series detail, select Episodes 1-2 + Español subtitle
  const heroInput = page.locator(".hero-search-shell input");
  await heroInput.fill("Breaking Bad");
  await delay(700);
  await page.getByText("El Camino: A Breaking Bad Movie").first().waitFor({ timeout: 15000 });
  await page.getByText("Breaking Bad S5").first().click();

  await page.getByRole("heading", { name: "Breaking Bad S5" }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator(".ep-tile").count(), 4, "Loaded 4 episodes for Season 5");

  // Verify zero native <select> elements and Upgrade #7 resolution size + VIP lock badges + unlocked auto-select
  assert.equal(await page.locator("select").count(), 0, "Zero native browser <select> elements on MovieSeriesPage");
  const resGroup = page.getByRole("group", { name: "Resolution" });
  assert.match(await resGroup.innerText(), /VIP/, "1080p displays VIP lock indicator");
  assert.match(await resGroup.innerText(), /292\.3 MB/, "720p displays file size badge");
  assert.match(
    (await resGroup.getByRole("button", { name: /720p/i }).getAttribute("class")) || "",
    /\bactive\b/,
    "Highest unlocked resolution (720p) auto-selected over VIP-locked 1080p",
  );

  // Select Español subtitle from the custom Firn Archive dropdown
  const subTrigger = page.getByRole("button", { name: "Subtitle language" });
  await subTrigger.click();
  await page.getByRole("button", { name: "No subtitle" }).click();
  await page.getByRole("option", { name: /Español/i }).click();
  await page.keyboard.press("Escape");

  // Select Episodes 1 and 2
  const rangeBox = page.getByRole("textbox", { name: "Episode range" });
  await rangeBox.fill("1-2");
  assert.equal(await page.locator(".ep-tile.is-selected").count(), 2);

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "movies-series-detail.png") });
  }

  await page.getByRole("button", { name: "Download 2 episodes" }).click();
  await page.getByRole("button", { name: "View Queue →" }).click();

  // Wait for BOTH queued episodes (S05E01 and S05E02) to complete via Bulk Select -> Site Queue -> one-by-one Save!
  const dlDeadline = Date.now() + 45000;
  let lastSnap = null;
  while (Date.now() < dlDeadline) {
    lastSnap = await (await page.request.get(`${appOrigin}/api/state`)).json();
    const errItem = lastSnap.items.find((i) => i.status === "error");
    if (errItem) {
      throw Error(`Queue item E${errItem.episode} failed: ${errItem.detail}`);
    }
    if (lastSnap.items.filter((i) => i.status === "saved").length === 2) {
      break;
    }
    await delay(300);
  }
  assert.equal(
    lastSnap?.items.filter((i) => i.status === "saved").length || 0,
    2,
    `Expected 2 saved episodes in queue, got: ${JSON.stringify(lastSnap?.items.map((i) => ({ ep: i.episode, status: i.status, detail: i.detail })))}`,
  );
  await page.waitForFunction(
    () => document.querySelectorAll(".q-row.status-saved").length === 2,
    null,
    { timeout: 8000 },
  );

  // Verify 4 files saved in clean "Breaking Bad" subfolder: 2 MP4 videos + 2 Español SRT subtitles!
  const seriesDir = path.join(deskFolder, "Breaking Bad");
  const seriesFiles = (await readdir(seriesDir)).sort();
  assert.deepEqual(
    seriesFiles,
    [
      "Breaking Bad - Season 5 Episode 1 (720p).Español.srt",
      "Breaking Bad - Season 5 Episode 1 (720p).mp4",
      "Breaking Bad - Season 5 Episode 2 (720p).Español.srt",
      "Breaking Bad - Season 5 Episode 2 (720p).mp4",
    ],
    "Saved properly named video (.mp4) and Spanish subtitle (.Español.srt) for Season 5 Episode 1 and 2!",
  );
  const savedSrtText = await readFile(
    path.join(seriesDir, "Breaking Bad - Season 5 Episode 1 (720p).Español.srt"),
    "utf8",
  );
  assert.match(savedSrtText, /Di mi nombre/, "Spanish subtitle content verified byte-for-byte");

  // 3. Test Standalone Movie download (El Camino: A Breaking Bad Movie) with English subtitle
  await page.getByRole("button", { name: "Close panel" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("El Camino: A Breaking Bad Movie").first().click();
  await page
    .getByRole("heading", { name: "El Camino: A Breaking Bad Movie" })
    .waitFor({ timeout: 15000 });

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "movies-film-detail.png") });
  }

  await page.getByRole("button", { name: "Download movie" }).click();
  await page.getByRole("button", { name: "View Queue →" }).click();
  await page.waitForFunction(
    () => document.querySelectorAll(".q-row.status-saved").length === 3,
    null,
    { timeout: 45000 },
  );

  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, "movies-queue-done.png") });
  }

  const movieDir = path.join(deskFolder, "El Camino - A Breaking Bad Movie");
  const movieFiles = (await readdir(movieDir)).sort();
  assert.deepEqual(
    movieFiles,
    [
      "El Camino - A Breaking Bad Movie (720p).English.srt",
      "El Camino - A Breaking Bad Movie (720p).mp4",
    ],
    "Saved properly named Movie (.mp4) and English subtitle (.English.srt)!",
  );

  // Verify /files/sub/<id> serves the saved subtitle cleanly
  const stateSnap = await (await page.request.get(`${appOrigin}/api/state`)).json();
  const movieEntry = stateSnap.history.find((h) => h.isMovie);
  assert.ok(movieEntry?.file?.subtitle, "Library entry recorded companion subtitle metadata");
  const subDownloadRes = await page.request.get(`${appOrigin}/files/sub/${movieEntry.id}`);
  assert.equal(subDownloadRes.status(), 200);
  assert.match(await subDownloadRes.text(), /Say my name/);

  // Zero leftovers in Documents and silent background tab discipline (catalogTab + downloadTab)
  assert.deepEqual(await readdir(mockDocuments), [], "Zero leftover files in Documents");
  const workTabs = context
    .pages()
    .filter((p) => !p.isClosed() && p !== page && p.url() !== "about:blank");
  assert.ok(
    workTabs.length >= 1 && workTabs.length <= 2,
    `Expected 1–2 silent background tabs, got ${workTabs.length}`,
  );
  assert.deepEqual(pageErrors, [], "Zero runtime page errors");

  console.log("PASS: All Movies & Series provider tabs, search, Bulk Select, subtitle language, site Queue one-by-one Save, Movie dual download, and Firn Archive UI checks passed!");
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  vdFixture.close();
  animeFixture.close();
}
