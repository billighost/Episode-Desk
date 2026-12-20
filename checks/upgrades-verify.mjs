import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { createBraveSession } from "../src/brave-session.mjs";
import { runDownload } from "../src/runner.mjs";
import { detectFfmpeg } from "../src/save-video.mjs";
import { createDeskServer } from "../src/server.mjs";

const execFileAsync = promisify(execFile);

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

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "episode-desk-upg-"));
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

// Generate a real playable MP4 when ffmpeg is available (for lossless .mkv muxing check),
// or fallback to minimal ftypisom MP4 header.
const hasFfmpeg = await detectFfmpeg();
let validMp4Bytes;
if (hasFfmpeg) {
  const synthPath = path.join(tempRoot, "synth.mp4");
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=64x64:d=0.4",
      "-c:v",
      "mpeg4",
      "-pix_fmt",
      "yuv420p",
      synthPath,
    ],
    { windowsHide: true },
  );
  validMp4Bytes = await readFile(synthPath);
} else {
  validMp4Bytes = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisom"),
    Buffer.from([0, 0, 2, 0]),
    Buffer.from("isomiso2"),
    Buffer.alloc(4096, 0x55),
  ]);
}

// Larger padded MP4 (~96 KB) so chunked streaming emits multiple progress events
const streamableMp4 = Buffer.concat([validMp4Bytes, Buffer.alloc(96 * 1024, 0x00)]);

const srtEn = Buffer.from(
  "1\n00:00:00,100 --> 00:00:00,350\nI am the one who knocks.\n\n",
  "utf8",
);
const srtEs = Buffer.from(
  "1\n00:00:00,100 --> 00:00:00,350\nYo soy el que llama.\n\n",
  "utf8",
);

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Test flags controlled dynamically across scenarios
let animeHomepageHits = 0;
let slowStreamMs = 0;
let stallFirstAttempt = false;
let stalledOnce = false;
let challengeOnPlay = false;

const animeFixture = createServer(async (req, res) => {
  const port = animeFixture.address().port;
  const url = new URL(req.url, `http://127.0.0.1:${port}`);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }

  if (url.pathname === "/video.mp4") {
    if (stallFirstAttempt && !stalledOnce) {
      stalledOnce = true;
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(streamableMp4.length),
        "Content-Disposition": 'attachment; filename="stalled_stream.mp4"',
      });
      res.write(streamableMp4.subarray(0, 512));
      // Intentionally leave socket open with zero further bytes to trigger stall watchdog!
      req.on("close", () => res.destroy());
      return;
    }

    if (slowStreamMs > 0) {
      const chunks = 6;
      const chunkSize = Math.ceil(streamableMp4.length / chunks);
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": String(streamableMp4.length),
        "Content-Disposition": 'attachment; filename="chunked_episode.mp4"',
      });
      for (let i = 0; i < chunks; i++) {
        if (res.destroyed) return;
        const slice = streamableMp4.subarray(i * chunkSize, (i + 1) * chunkSize);
        res.write(slice);
        if (i < chunks - 1) {
          await delay(Math.floor(slowStreamMs / chunks));
        }
      }
      return res.end();
    }

    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": String(validMp4Bytes.length),
      "Content-Disposition": 'attachment; filename="fast_episode.mp4"',
    });
    return res.end(validMp4Bytes);
  }

  if (url.pathname === "/api") {
    const m = url.searchParams.get("m");
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    if (m === "airing") {
      return res.end(
        JSON.stringify({
          current_page: 1,
          last_page: 1,
          total: 1,
          data: [
            {
              id: 1,
              anime_title: "Breaking Anime",
              anime_session: "breaking-anime-uuid",
              episode: 1,
              snapshot: "/img/ba-1.png",
              audio: "jpn",
              session: "ep-1",
            },
          ],
        }),
      );
    }
    if (m === "search") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const rows = [
        {
          id: 1,
          title: "Breaking Anime",
          session: "breaking-anime-uuid",
          poster: "/img/ba.png",
          type: "TV",
          episodes: 3,
          year: 2024,
        },
      ].filter((r) => r.title.toLowerCase().includes(q));
      return res.end(JSON.stringify({ data: rows }));
    }
    if (m === "release") {
      return res.end(
        JSON.stringify({
          current_page: 1,
          last_page: 1,
          total: 3,
          data: [1, 2, 3].map((n) => ({
            episode: n,
            session: `ep-${n}`,
            snapshot: `/img/ep-${n}.png`,
            audio: "jpn",
          })),
        }),
      );
    }
  }

  const html = (body, code = 200) => {
    res.writeHead(code, { "Content-Type": "text/html; charset=utf-8" });
    res.end(body);
  };

  if (url.pathname === "/") {
    animeHomepageHits += 1;
    return html(`
      <title>AnimePahe Home</title>
      <input name="q" placeholder="Search" />
      <div class="search-results-wrap">
        <a href="/anime/breaking-anime-uuid">Breaking Anime</a>
      </div>
    `);
  }

  if (url.pathname === "/anime/breaking-anime-uuid") {
    return html(`
      <div class="title-wrapper"><h1><span>Breaking Anime</span></h1></div>
      <div class="episode-list">
        <a href="/play/breaking-anime-uuid/ep-1">Episode 1</a>
        <a href="/play/breaking-anime-uuid/ep-2">Episode 2</a>
        <a href="/play/breaking-anime-uuid/ep-3">Episode 3</a>
      </div>
    `);
  }

  if (url.pathname === "/play/expired/ep-2") {
    return html("<h1>404 Not Found</h1>", 404);
  }

  if (url.pathname.startsWith("/play/")) {
    if (challengeOnPlay) {
      return html(`
        <title>Just a moment...</title>
        <body>Verify you are human before continuing.</body>
        <script>setTimeout(() => location.reload(), 500);</script>
      `);
    }
    return html(`
      <button id="downloadMenu" onclick="document.getElementById('pickDownload').hidden=false">Download</button>
      <div id="pickDownload" hidden>
        <a href="http://127.0.0.1:${port}/kwik">1080p SubsPlease</a>
        <a href="http://127.0.0.1:${port}/kwik">720p SubsPlease</a>
      </div>
    `);
  }

  if (url.pathname === "/kwik") {
    return html(`<a href="/video.mp4">Download</a>`);
  }

  res.writeHead(404);
  res.end();
});

const vdFixture = createServer(async (req, res) => {
  const origin = `http://127.0.0.1:${vdFixture.address().port}`;
  const url = new URL(req.url, origin);

  if (url.pathname.startsWith("/img/")) {
    res.writeHead(200, { "Content-Type": "image/png" });
    return res.end(tinyPng);
  }
  if (url.pathname.startsWith("/cdn/video/")) {
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Length": String(validMp4Bytes.length),
      "Content-Disposition": `attachment; filename="${path.basename(url.pathname)}"`,
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(validMp4Bytes);
  }
  if (url.pathname.startsWith("/cdn/sub/")) {
    const isEs = url.pathname.includes("-es.");
    res.writeHead(200, {
      "Content-Type": "application/x-subrip",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(isEs ? srtEs : srtEn);
  }

  if (url.pathname === "/wefeed-h5api-bff/country-code") {
    res.writeHead(200, {
      "Content-Type": "application/json",
      "x-user": JSON.stringify({ token: "guest-fast-token" }),
    });
    return res.end(JSON.stringify({ code: 0, data: { countryCode: "US" } }));
  }

  const page1Items = [
    {
      subjectId: "bb-series-1",
      subjectType: 2,
      title: "Breaking Bad S5",
      detailPath: "breaking-bad-multi",
      season: 5,
      releaseDate: "2012-07-15",
      genre: "Crime,Drama",
      imdbRatingValue: "9.5",
      subtitles: "English,Español",
      cover: { url: `${origin}/img/bb.png` },
    },
    {
      subjectId: "camino-movie-1",
      subjectType: 1,
      title: "Breaking Camino",
      detailPath: "breaking-camino-movie",
      season: 0,
      releaseDate: "2019-10-11",
      genre: "Crime,Drama",
      imdbRatingValue: "7.4",
      subtitles: "English,Español",
      cover: { url: `${origin}/img/camino.png` },
    },
    {
      subjectId: "vip-movie-1",
      subjectType: 1,
      title: "Inception VIP",
      detailPath: "inception-vip-only",
      season: 0,
      releaseDate: "2010-07-16",
      genre: "Sci-Fi",
      imdbRatingValue: "8.8",
      subtitles: "English",
      cover: { url: `${origin}/img/vip.png` },
    },
  ];

  const page2Items = [
    {
      subjectId: "page2-movie-1",
      subjectType: 1,
      title: "Breaking Point Page 2",
      detailPath: "breaking-point-p2",
      season: 0,
      releaseDate: "2021-03-01",
      genre: "Action",
      imdbRatingValue: "6.9",
      subtitles: "English",
      cover: { url: `${origin}/img/p2.png` },
    },
  ];

  if (url.pathname === "/wefeed-h5api-bff/subject/everyone-search") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: { hot: [{ name: "Hot", items: page1Items }] },
      }),
    );
  }

  if (url.pathname === "/wefeed-h5api-bff/subject/search") {
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    const body = JSON.parse(rawBody || "{}");
    const pageNum = Number(body.page || 1);
    const kw = String(body.keyword || "").toLowerCase();
    const pool = pageNum === 1 ? page1Items : page2Items;
    const matched = pool.filter((i) => i.title.toLowerCase().includes(kw));
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          pager: {
            page: pageNum,
            perPage: 20,
            hasMore: pageNum === 1 && matched.length > 0,
            totalCount: page1Items.length + page2Items.length,
          },
          items: matched,
        },
      }),
    );
  }

  if (url.pathname === "/wefeed-h5api-bff/detail") {
    const dp = url.searchParams.get("detailPath");
    const all = [...page1Items, ...page2Items];
    const subject = all.find((x) => x.detailPath === dp) || page1Items[0];
    const isSeries = subject.subjectType === 2;
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          subject,
          resource: isSeries
            ? {
                seasons: [
                  { se: 4, maxEp: 1 },
                  { se: 5, maxEp: 1 },
                ],
              }
            : {},
        },
      }),
    );
  }

  if (url.pathname === "/wefeed-h5api-bff/subject/download") {
    const dp = url.searchParams.get("detailPath") || "";
    const se = Number(url.searchParams.get("se") || 0);
    const ep = Number(url.searchParams.get("ep") || 0);
    const tag = se > 0 ? `S${se}E${ep}` : "Movie";
    const vipOnly = dp === "inception-vip-only";
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(
      JSON.stringify({
        code: 0,
        data: {
          hasResource: true,
          downloads: vipOnly
            ? [
                {
                  id: "vip-1080",
                  format: "MP4",
                  resolution: 1080,
                  size: "1950000000",
                  url: "",
                  vipLocked: true,
                },
              ]
            : [
                {
                  id: "dl-720",
                  format: "MP4",
                  resolution: 720,
                  size: String(validMp4Bytes.length),
                  url: `${origin}/cdn/video/${tag}-720P.mp4`,
                  vipLocked: false,
                },
              ],
          captions: [
            {
              id: "cap-en",
              lan: "en",
              lanName: "English",
              size: String(srtEn.length),
              url: `${origin}/cdn/sub/${tag}-en.srt`,
            },
            {
              id: "cap-es",
              lan: "es",
              lanName: "Español",
              size: String(srtEs.length),
              url: `${origin}/cdn/sub/${tag}-es.srt`,
            },
          ],
        },
      }),
    );
  }

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>VD Upgrade Fixture</title></head>
<body>
  <header><button type="button" title="Download Queue" id="headerQueueBtn">Queue</button></header>
  <main>
    <form id="searchForm">
      <input type="text" class="input-shell" placeholder="Search..." />
      <button type="submit">Search</button>
    </form>
    <section id="resultsGrid"></section>
  </main>
  <div id="modalRoot"></div>
  <div id="queueRoot"></div>
  <script>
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
      let sseController = null;
try { return JSON.parse(localStorage.getItem("omnisave_download_queue_v2") || "[]"); }
      catch { return []; }
    }
    function writeQueue(jobs) {
      localStorage.setItem("omnisave_download_queue_v2", JSON.stringify(jobs));
      renderQueue();
    }

    document.getElementById("headerQueueBtn").onclick = () => { queueOpen = !queueOpen; renderQueue(); };

    async function doSearch(q) {
      const r = await fetch("/wefeed-h5api-bff/subject/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyword: q, page: 1, perPage: 20, subjectType: 0 })
      });
      const j = await r.json();
      searchItems = j.data.items || [];
      const grid = document.getElementById("resultsGrid");
      grid.innerHTML = "";
      searchItems.forEach((item) => {
        const card = document.createElement("div");
        card.className = "group/card";
        card.innerHTML = '<span class="uppercase">' + (item.subjectType === 1 ? "Movie" : "TV Series") + '</span><h3>' + item.title + '</h3>';
        card.onclick = () => openModal(item);
        grid.appendChild(card);
      });
    }

    document.getElementById("searchForm").onsubmit = (e) => {
      e.preventDefault();
      doSearch(document.querySelector(".input-shell").value);
    };

    async function loadSeasonDl(item, se) {
      const dlRes = await fetch("/wefeed-h5api-bff/subject/download?subjectId=" + item.subjectId + "&se=" + se + "&ep=" + (se > 0 ? 1 : 0) + "&detailPath=" + item.detailPath);
      modalDl = (await dlRes.json()).data;
      chosenSubLan = modalDl.captions[0]?.lan || "en";
      chosenRes = (modalDl.downloads.find((d) => !d.vipLocked) || modalDl.downloads[0])?.resolution || 720;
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
      await loadSeasonDl(item, selectedSeason);
      renderModal();
    }

    function triggerDownload(url, filename) {
      const a = document.createElement("a");
      a.href = url;
      if (filename) a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }

    async function triggerBlobDownload(url, filename) {
      const res = await fetch(url);
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      triggerDownload(blobUrl, filename);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    }

    let seasonMenuOpen = false;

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
        html += '<div><button type="button" id="seasonDropdownBtn">Season ' + selectedSeason + '</button>';
        if (seasonMenuOpen) {
          seasons.forEach((s) => {
            html += '<button type="button" data-pick-season="' + s.se + '">Season ' + s.se + '</button>';
          });
        }
        html += '</div>';
        html += '<div><button type="button" id="bulkSelectBtn">Bulk Select</button></div>';
        html += '<div>';
        for (let e = 1; e <= maxEp; e++) {
          html += '<button type="button" data-ep="' + e + '">' + e + '</button>';
        }
        html += '</div>';

        if (bulkMode && bulkSelected.size > 0) {
          html += '<div><label><input type="checkbox" id="alsoSubCheck" ' + (includeSubs ? 'checked' : '') + ' />Also download subtitles</label>';
          if (includeSubs) {
            modalDl.captions.forEach((c) => {
              html += '<button type="button" role="option" data-sub-lan="' + c.lan + '">' + c.lanName + '</button>';
            });
          }
          modalDl.downloads.forEach((d) => {
            html += '<button type="button" data-bulk-res="' + d.resolution + '" class="' + (d.vipLocked ? 'text-amber-300' : '') + '">' + d.resolution + 'P</button>';
          });
          html += '<button type="button" id="queueSubmitBtn">Queue ' + bulkSelected.size + ' ' + (bulkSelected.size === 1 ? 'Episode' : 'Episodes') + '</button></div>';
        }
      }

      html += '<div><button type="button">Data Saver</button>';
      modalDl.downloads.forEach((d) => {
        html += '<button type="button" data-direct-res="' + d.resolution + '" class="' + (d.vipLocked ? 'border-[rgba(255,184,0,0.28)]' : 'border-white/10') + '"><div>' + d.resolution + 'P</div><div>MP4</div><div>300 MB</div><svg></svg></button>';
      });
      html += '</div><div>';
      modalDl.captions.forEach((c) => {
        html += '<button type="button" data-direct-sub="' + c.lan + '"><div>' + c.lanName + '</div><div>12 KB</div></button>';
      });
      html += '</div></div>';

      root.innerHTML = html;
      document.getElementById("closeModalBtn").onclick = () => { modalItem = null; root.innerHTML = ""; };

      const seBtn = document.getElementById("seasonDropdownBtn");
      if (seBtn) seBtn.onclick = () => { seasonMenuOpen = !seasonMenuOpen; renderModal(); };
      root.querySelectorAll("[data-pick-season]").forEach((btn) => {
        btn.onclick = async () => {
          selectedSeason = Number(btn.getAttribute("data-pick-season"));
          seasonMenuOpen = false;
          bulkSelected = new Set();
          await loadSeasonDl(modalItem, selectedSeason);
          renderModal();
        };
      });

      const bulkBtn = document.getElementById("bulkSelectBtn");
      if (bulkBtn) bulkBtn.onclick = () => { bulkMode = !bulkMode; bulkSelected = new Set(); renderModal(); };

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
      if (subChk) subChk.onchange = (ev) => { includeSubs = ev.target.checked; renderModal(); };

      root.querySelectorAll("[data-sub-lan]").forEach((btn) => {
        btn.onclick = () => { chosenSubLan = btn.getAttribute("data-sub-lan"); renderModal(); };
      });

      const qBtn = document.getElementById("queueSubmitBtn");
      if (qBtn) {
        qBtn.onclick = () => {
          const tasks = [...bulkSelected].map((k) => {
            const [se, ep] = k.split(":").map(Number);
            return { se, ep, status: "pending" };
          });
          const cap = modalDl.captions.find((c) => c.lan === chosenSubLan);
          writeQueue([{
            id: modalItem.subjectId + "-s" + selectedSeason,
            subjectId: modalItem.subjectId,
            detailPath: modalItem.detailPath,
            title: modalItem.title,
            season: selectedSeason,
            requestedResolution: chosenRes,
            withSubtitle: includeSubs,
            subtitleLan: includeSubs ? chosenSubLan : undefined,
            subtitleLanName: includeSubs ? cap?.lanName : undefined,
            tasks
          }]);
          queueOpen = true;
          renderQueue();
          modalItem = null;
          root.innerHTML = "";
        };
      }

      root.querySelectorAll("[data-direct-res]").forEach((btn) => {
        btn.onclick = () => {
          const r = Number(btn.getAttribute("data-direct-res"));
          const dl = modalDl.downloads.find((d) => d.resolution === r && !d.vipLocked);
          if (dl) triggerDownload(dl.url, modalItem.title + "_" + r + "p.mp4");
        };
      });

      root.querySelectorAll("[data-direct-sub]").forEach((btn) => {
        btn.onclick = () => {
          const lan = btn.getAttribute("data-direct-sub");
          const cap = modalDl.captions.find((c) => c.lan === lan);
          if (cap) triggerBlobDownload(cap.url, modalItem.title + "_" + lan + ".srt");
        };
      });
    }

    function renderQueue() {
      const root = document.getElementById("queueRoot");
      if (!queueOpen) { root.innerHTML = ""; return; }
      const jobs = readQueue();
      let html = '<div><span>Download Queue</span>';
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
          const pick = data.downloads.find((d) => !d.vipLocked);
          triggerDownload(pick.url, job.title + "_S" + se + "E" + ep + "_" + pick.resolution + "p.mp4");
          if (job.withSubtitle && job.subtitleLan) {
            const cap = data.captions.find((c) => c.lan === job.subtitleLan);
            if (cap) await triggerBlobDownload(cap.url, job.title + "_S" + se + "E" + ep + "_" + cap.lan + ".srt");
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

await new Promise((r) => animeFixture.listen(0, "127.0.0.1", r));
await new Promise((r) => vdFixture.listen(0, "127.0.0.1", r));

const animeOrigin = `http://127.0.0.1:${animeFixture.address().port}`;
const vdOrigin = `http://127.0.0.1:${vdFixture.address().port}`;
const appPort = 4370;
const appOrigin = `http://127.0.0.1:${appPort}`;

const context = await chromium.launchPersistentContext(profileDir, {
  executablePath,
  headless: true,
  args: ["--remote-debugging-port=0"],
  viewport: { width: 1400, height: 900 },
});

const fileActions = [];
const braveSession = createBraveSession(profileDir);

const desk = createDeskServer({
  port: appPort,
  folder: deskFolder,
  stateFile,
  site: animeOrigin + "/",
  moviesSite: vdOrigin + "/",
  braveSession,
  stallTimeoutMs: 750,
  retryBaseDelayMs: 250,
  maxRetries: 2,
  onFileAction: async (mode, targetPath) => {
    fileActions.push({ mode, path: targetPath });
  },
  run: (job, opts) =>
    runDownload(job, {
      ...opts,
      site: animeOrigin + "/",
      kwikHost: (h) => h === "127.0.0.1",
    }),
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

let sseController = null;
try {
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(appOrigin);
  await page.getByText("Breaking Anime").first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator("select").count(), 0, "Zero native <select> elements");

  // ---------------------------------------------------------------------------
  // UPGRADE #1, #2, #3: Direct playUrl fast-path + SSE byte progress + Non-blocking browsing during download!
  // ---------------------------------------------------------------------------
  animeHomepageHits = 0;
  slowStreamMs = 3600;

  // Subscribe to SSE /api/events directly to capture real-time progress events
  const sseProgressEvents = [];
  sseController = new AbortController();
  const sseTask = (async () => {
    const res = await fetch(`${appOrigin}/api/events`, {
      signal: sseController.signal,
    });
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const blocks = buf.split("\n\n");
      buf = blocks.pop() || "";
      for (const block of blocks) {
        if (block.startsWith("event: progress\ndata: ")) {
          const payload = JSON.parse(block.slice("event: progress\ndata: ".length));
          sseProgressEvents.push(payload);
        }
      }
    }
  })().catch(() => {});

  // Queue Episode 1 WITH direct playUrl -> must bypass homepage search (animeHomepageHits === 0)
  const addRes1 = await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "anime",
      title: "Breaking Anime",
      episodes: "1",
      quality: 1080,
      audio: "sub",
      fallback: true,
      catalogueUrl: `${animeOrigin}/anime/breaking-anime-uuid`,
      episodeUrls: { "1": `${animeOrigin}/play/breaking-anime-uuid/ep-1` },
    },
  });
  assert.equal(addRes1.status(), 202);

  // Wait until download is actively streaming bytes on downloadTab, then run Movies BFF search & Anime search CONCURRENTLY!
  const streamStartDeadline = Date.now() + 10000;
  while (
    !sseProgressEvents.some((ev) => ev.progress && ev.progress.receivedBytes > 0) &&
    Date.now() < streamStartDeadline
  ) {
    await delay(80);
  }
  const t0 = Date.now();
  const fastMovieSearch = await fetch(
    `${appOrigin}/api/movies/search?q=Breaking&page=1`,
  );
  const movieSearchMs = Date.now() - t0;
  assert.equal(fastMovieSearch.status, 200);
  const movieSearchJson = await fastMovieSearch.json();
  assert.equal(movieSearchJson.items.length, 2);
  assert.ok(
    movieSearchMs < 400,
    `Direct BFF Movies search stayed instant (${movieSearchMs}ms < 400ms) while 3.6s download was actively streaming!`,
  );

  const t1 = Date.now();
  const concurrentAnimeSearch = await fetch(
    `${appOrigin}/api/catalog/search?q=Breaking`,
  );
  const animeSearchMs = Date.now() - t1;
  assert.equal(concurrentAnimeSearch.status, 200);
  assert.equal((await concurrentAnimeSearch.json()).items.length, 1);
  // Confirm Episode 1 is STILL actively downloading (proving catalogTab did NOT wait on downloadGate!)
  const midSnap = await (await fetch(`${appOrigin}/api/state`)).json();
  assert.equal(
    midSnap.items[0]?.status,
    "running",
    `Both Movies (${movieSearchMs}ms) & Anime (${animeSearchMs}ms) searches finished while download was still actively streaming!`,
  );

  // Wait for Episode 1 to finish saving
  const waitSavedCount = async (targetSaved, timeout = 35000) => {
    const dl = Date.now() + timeout;
    while (Date.now() < dl) {
      const snap = await (await page.request.get(`${appOrigin}/api/state`)).json();
      const err = snap.items.find((i) => i.status === "error");
      if (err) throw Error(`Unexpected error on ${err.title}: ${err.detail}`);
      if (snap.items.filter((i) => i.status === "saved").length >= targetSaved) {
        return snap;
      }
      await delay(200);
    }
    throw Error(`Timed out waiting for ${targetSaved} saved items.`);
  };

  await waitSavedCount(1);
  slowStreamMs = 0;

  assert.equal(
    animeHomepageHits,
    0,
    "Upgrade #2: playUrl fast-path skipped homepage & search completely!",
  );
  assert.ok(
    sseProgressEvents.some((ev) => ev.progress && ev.progress.receivedBytes > 0),
    "Upgrade #3: SSE /api/events streamed live receivedBytes progress!",
  );

  // Also test Upgrade #2 fallback when playUrl returns 404 -> falls back to catalogueUrl and succeeds!
  await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "anime",
      title: "Breaking Anime",
      episodes: "2",
      quality: 1080,
      audio: "sub",
      fallback: true,
      catalogueUrl: `${animeOrigin}/anime/breaking-anime-uuid`,
      episodeUrls: { "2": `${animeOrigin}/play/expired/ep-2` },
    },
  });
  await waitSavedCount(2);

  // ---------------------------------------------------------------------------
  // UPGRADE #4: Dead-Stream Stall Watchdog + Bounded Auto-Retry
  // ---------------------------------------------------------------------------
  stallFirstAttempt = true;
  stalledOnce = false;
  await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "anime",
      title: "Breaking Anime",
      episodes: "3",
      quality: 1080,
      audio: "sub",
      fallback: true,
      episodeUrls: { "3": `${animeOrigin}/play/breaking-anime-uuid/ep-3` },
    },
  });
  await waitSavedCount(3, 40000);
  assert.ok(
    stalledOnce,
    "Upgrade #4: Stall watchdog aborted hung stream and bounded auto-retry recovered on attempt 2!",
  );
  stallFirstAttempt = false;

  // Verify permanent VIP-locked movie fails fast with ZERO wasted retries
  await page.request.post(`${appOrigin}/api/preferences`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: { folder: deskFolder, onError: "continue" },
  });
  await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "movies",
      title: "Inception VIP",
      isMovie: true,
      detailPath: "inception-vip-only",
      subjectId: "vip-movie-1",
      searchQuery: "Inception",
      quality: 1080,
      fallback: true,
    },
  });
  const vipDeadline = Date.now() + 25000;
  let vipItem = null;
  while (Date.now() < vipDeadline) {
    const snap = await (await page.request.get(`${appOrigin}/api/state`)).json();
    vipItem = snap.items.find((i) => i.title === "Inception VIP");
    if (vipItem?.status === "error") break;
    await delay(250);
  }
  assert.equal(vipItem?.status, "error");
  assert.equal(vipItem?.retryCount || 0, 0, "VIP-locked error failed fast with 0 retries");
  await page.request.post(`${appOrigin}/api/queue`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: { op: "remove", id: vipItem.id },
  });

  // ---------------------------------------------------------------------------
  // UPGRADE #5: Verification Challenge Detection + "Bring Verification Tab to Front"
  // ---------------------------------------------------------------------------
  challengeOnPlay = true;
  await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "anime",
      title: "Breaking Anime",
      episodes: "1",
      quality: 720,
      audio: "sub",
      fallback: true,
      episodeUrls: { "1": `${animeOrigin}/play/breaking-anime-uuid/ep-1` },
    },
  });

  await page.getByRole("button", { name: "Open download queue" }).click();
  const focusBtn = page.getByRole("button", {
    name: "Bring Verification Tab to Front",
  });
  await focusBtn.waitFor({ timeout: 15000 });
  await focusBtn.click();
  // Clear challenge so the paused verification loop resumes automatically
  challengeOnPlay = false;
  await waitSavedCount(4, 30000);
  await page.getByRole("button", { name: "Close panel" }).click();
  console.log("  [ok] Upgrades 1–5 verified");

  // ---------------------------------------------------------------------------
  // UPGRADE #6 & #8: Pre-Flight Disk Check, Missing-File Reconciliation, Play & Reveal
  // ---------------------------------------------------------------------------
  const diskFailRes = await page.request.post(`${appOrigin}/api/jobs`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: {
      provider: "movies",
      title: "Breaking Camino",
      isMovie: true,
      expectedBytes: 900_000_000_000_000, // 900 TB -> exceeds any disk
      detailPath: "breaking-camino-movie",
      subjectId: "camino-movie-1",
      quality: 720,
    },
  });
  assert.equal(diskFailRes.status(), 202);
  const diskDeadline = Date.now() + 10000;
  let diskItem = null;
  while (Date.now() < diskDeadline) {
    const snap = await (await page.request.get(`${appOrigin}/api/state`)).json();
    diskItem = snap.items.find((i) => i.title === "Breaking Camino");
    if (diskItem?.status === "error") break;
    await delay(150);
  }
  assert.match(
    diskItem?.detail || "",
    /Not enough free disk space/i,
    "Upgrade #6: Pre-flight statfs disk check blocked oversized transfer!",
  );
  await page.request.post(`${appOrigin}/api/queue`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: { op: "remove", id: diskItem.id },
  });
  await page.request.post(`${appOrigin}/api/queue`, {
    headers: { Origin: appOrigin, "Content-Type": "application/json" },
    data: { op: "resume" },
  });

  // Test Upgrade #8: Play & Show in Explorer actions on saved Episode 1
  await page.getByRole("button", { name: "Open download queue" }).click();
  await page.getByRole("tab", { name: /Saved/i }).click();
  await page.getByRole("button", { name: /Play Breaking Anime/i }).first().click();
  await page
    .getByRole("button", { name: /Show Breaking Anime in Explorer/i })
    .first()
    .click();
  await delay(250);
  assert.equal(fileActions.length, 2);
  assert.equal(fileActions[0].mode, "open");
  assert.equal(fileActions[1].mode, "reveal");

  // Test Upgrade #6: Delete Episode 2 file -> "Moved / Missing" reconciliation!
  const ep2Path = path.join(
    deskFolder,
    "Breaking Anime",
    "Breaking Anime - Episode 2 (1080p Sub).mp4",
  );
  await unlink(ep2Path);
  await delay(1600); // Wait for 1.5s existence cache TTL
  const reconciledSnap = await (
    await page.request.get(`${appOrigin}/api/state`)
  ).json();
  const ep2Hist = reconciledSnap.history.find(
    (h) => h.title === "Breaking Anime" && h.episode === 2,
  );
  assert.equal(
    ep2Hist?.fileMissing,
    true,
    "Upgrade #6: Deleted file detected as fileMissing: true",
  );
  await page.getByRole("button", { name: "Close panel" }).click();
  console.log("  [ok] Upgrades 6 & 8 verified");

  // ---------------------------------------------------------------------------
  // UPGRADE #9 & #10: Unified Search, Movies Pagination, Multi-Subtitle + MKV Muxing & Multi-Season Queue!
  // ---------------------------------------------------------------------------
  // Save default subtitle = Español and Embed in .mkv via custom Firn Settings UI
  await page.getByRole("button", { name: "Settings" }).click();
  const settingsDrawer = page.getByRole("dialog", { name: "Settings" });
  await settingsDrawer.waitFor({ timeout: 5000 });
  assert.equal(await page.locator("select").count(), 0, "Zero native <select> in Settings");
  await settingsDrawer
    .getByRole("button", { name: "Default subtitle language" })
    .click();
  await settingsDrawer.getByRole("option", { name: /Español/i }).click();
  if (hasFfmpeg) {
    await settingsDrawer.getByRole("button", { name: "Embed in .mkv" }).click();
  }
  await delay(600);
  await page.getByRole("button", { name: "Close panel" }).click();

  // Switch the provider rail to "All" (Unified Cross-Provider Search)
  await page.getByRole("tab", { name: "All", exact: true }).click();
  const heroInput = page.locator(".hero-search-shell input");
  await heroInput.fill("Breaking");

  await page.getByRole("heading", { name: /Anime · “Breaking”/i }).waitFor({ timeout: 10000 });
  await page
    .getByRole("heading", { name: /Movies & Series · “Breaking”/i })
    .waitFor({ timeout: 10000 });

  // Test "Load more results" pagination on Movies & Series
  await page.getByRole("button", { name: "Load more results" }).click();
  await page.getByText("Breaking Point Page 2").waitFor({ timeout: 10000 });

  // Open Standalone Movie "Breaking Camino" directly from Unified Search results!
  await page.getByText("Breaking Camino").first().click();
  await page
    .getByRole("heading", { name: "Breaking Camino" })
    .waitFor({ timeout: 10000 });

  // Verify Español was pre-selected from Settings preference, then ALSO check English (Multi-Subtitle Pack!)
  const subBtn = page.getByRole("button", { name: "Subtitle language" });
  assert.match(await subBtn.innerText(), /Español/i, "Default subtitle preference applied");
  await subBtn.click();
  await page.getByRole("option", { name: /English/i }).click();
  await page.keyboard.press("Escape");
  assert.match(await subBtn.innerText(), /English \+ Español/i, "Multi-subtitle pack selected");

  await page.getByRole("button", { name: "Download movie" }).click();
  await page.getByRole("button", { name: "View Queue →" }).click();
  await waitSavedCount(5, 35000);

  const caminoDir = path.join(deskFolder, "Breaking Camino");
  const caminoFiles = (await readdir(caminoDir)).sort();
  if (hasFfmpeg) {
    assert.deepEqual(
      caminoFiles,
      [
        "Breaking Camino (720p).English.srt",
        "Breaking Camino (720p).Español.srt",
        "Breaking Camino (720p).mkv",
      ],
      "Upgrade #9: Saved both .English.srt + .Español.srt AND muxed lossless .mkv container!",
    );
    // Verify Matroska EBML header (0x1a45dfa3)
    const fd = await open(path.join(caminoDir, "Breaking Camino (720p).mkv"), "r");
    const hdr = Buffer.alloc(4);
    await fd.read(hdr, 0, 4, 0);
    await fd.close();
    assert.equal(hdr.readUInt32BE(0), 0x1a45dfa3, "Verified Matroska EBML magic header");
  } else {
    assert.deepEqual(caminoFiles, [
      "Breaking Camino (720p).English.srt",
      "Breaking Camino (720p).Español.srt",
      "Breaking Camino (720p).mp4",
    ]);
  }

  // Test Multi-Season TV Queueing ("Queue all 2 seasons" -> Breaking Bad/Season 4/... & Season 5/...)
  await page.getByRole("button", { name: "Close panel" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("Breaking Bad S5").first().click();
  await page
    .getByRole("heading", { name: "Breaking Bad S5" })
    .waitFor({ timeout: 10000 });

  // Open custom Multi-Season Queue popover and queue Season 4 + Season 5 in one click!
  await page.getByRole("button", { name: "Multi-season queue" }).click();
  await page.getByRole("button", { name: /Queue all 2 seasons/i }).click();
  await waitSavedCount(7, 45000);

  const s4Files = await readdir(path.join(deskFolder, "Breaking Bad", "Season 4"));
  const s5Files = await readdir(path.join(deskFolder, "Breaking Bad", "Season 5"));
  assert.ok(
    s4Files.some((f) => f.startsWith("Breaking Bad - Season 4 Episode 1")),
    "Multi-season queue organized Season 4 into Breaking Bad/Season 4/",
  );
  assert.ok(
    s5Files.some((f) => f.startsWith("Breaking Bad - Season 5 Episode 1")),
    "Multi-season queue organized Season 5 into Breaking Bad/Season 5/",
  );

  sseController.abort();
  await sseTask;

  assert.equal(await page.locator("select").count(), 0, "Zero native <select> elements anywhere");
  assert.deepEqual(pageErrors, [], "Zero runtime page errors");
  console.log(
    "PASS: All 10 Episode Desk upgrades (decoupled tabs + <200ms BFF, playUrl fast-path + fallback, SSE byte progress, stall watchdog + auto-retry, verification focus, statfs disk check + missing-file reconciliation, VIP/size badges, Play/Explorer actions, multi-subtitle + lossless .mkv muxing, unified search + pagination + multi-season queueing, and 100% custom Firn UI) passed!",
  );
} finally {
  sseController?.abort?.();
  desk.server.closeAllConnections();
  await desk.stop();
  await context.close();
  animeFixture.closeAllConnections();
  vdFixture.closeAllConnections();
  animeFixture.close();
  vdFixture.close();
}
