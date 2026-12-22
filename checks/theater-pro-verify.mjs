// Firn Theater — pro end-to-end verification.
//
// Covers PWA assets, QR pairing, ZIP downloads (incl. unicode + zero-byte),
// ffmpeg probing/audio tracks/embedded subtitles/conversion failures/data
// saver, cross-folder search & smart views, paginated browse, device sessions
// & revocation, idle-lock preference, time-indexed thumbnails, plus the
// browser UI: boot splash, gate QR, continue watching, watched state, custom
// player overlay/keyboard/menus/episodes drawer, custom subtitle renderer,
// hover scrub previews, music mode, search UI, smart views, incremental
// pagination, ZIP download, PDF.js viewer, idle auto-lock, service worker /
// offline shell, and desk Settings (QR, custom auto-lock select, sessions).

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicIndexPath = path.resolve(here, "..", "public", "index.html");

const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate a Chromium browser for UI verification.");

const FFMPEG_BIN = process.env.FFMPEG_PATH || "ffmpeg";
function hasFfmpeg() {
  try {
    execFileSync(FFMPEG_BIN, ["-version"], { stdio: "ignore", timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}
const FFMPEG = hasFfmpeg();

function ffmpeg(args) {
  execFileSync(FFMPEG_BIN, ["-y", "-nostdin", "-hide_banner", "-loglevel", "error", ...args], {
    stdio: "ignore",
    timeout: 120000,
  });
}

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
// Minimal MP4-ish header for files that are only listed/searched (never played).
const sampleMp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(2048, 0x42),
]);

function makeTwoPagePdf() {
  const objs = [];
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>";
  const content1 = "BT /F1 32 Tf 72 700 Td (Page 1) Tj ET";
  const content2 = "BT /F1 32 Tf 72 700 Td (Page 2) Tj ET";
  objs[3] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>";
  objs[4] = `<< /Length ${Buffer.byteLength(content1)} >>\nstream\n${content1}\nendstream`;
  objs[5] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>";
  objs[6] = `<< /Length ${Buffer.byteLength(content2)} >>\nstream\n${content2}\nendstream`;
  objs[7] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 1; i <= 7; i += 1) {
    offsets[i] = Buffer.byteLength(pdf, "latin1");
    pdf += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += "xref\n0 8\n0000000000 65535 f \n";
  for (let i = 1; i <= 7; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function pngDims(buf) {
  assert.ok(buf.length >= 24, "PNG has IHDR");
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG signature");
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

async function withTimeout(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const root = await mkdtemp(path.join(os.tmpdir(), "firn-theater-pro-"));
const stateDir = path.join(root, "state");
const libDir = path.join(root, "library");
const extrasDir = path.join(root, "extras");
const fixturesDir = path.join(root, "fixtures");
await mkdir(stateDir, { recursive: true });
await mkdir(libDir, { recursive: true });
await mkdir(extrasDir, { recursive: true });
await mkdir(fixturesDir, { recursive: true });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const uaMain = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const uaIphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

assert.ok(FFMPEG, "ffmpeg is required for theater-pro verification");
console.log("  [..] generating media fixtures with ffmpeg…");

// 20s so a seek to 7s leaves >10s remaining (resume.js drops near-end progress)
// while still being past the 5s minimum used by getResume()/listContinue().
const longMp4 = path.join(fixturesDir, "long.mp4");
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=320x180:rate=15:duration=20",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=20",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "64k", "-shortest", "-movflags", "+faststart",
  longMp4,
]);
const tinyRealMp4 = path.join(fixturesDir, "tiny.mp4");
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=64x48:rate=5:duration=3",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  tinyRealMp4,
]);

// Library: Watch (continue-watching), Player Test, Subs Test, Music, Smart Mix,
// Docs, OtherFolder, Zip Folder, Big Folder, Search Folder, Probe, Recent.
await mkdir(path.join(libDir, "Watch"), { recursive: true });
await copyFile(longMp4, path.join(libDir, "Watch", "long.mp4"));

await mkdir(path.join(libDir, "Player Test"), { recursive: true });
for (const ep of ["E01.mp4", "E02.mp4", "E03.mp4"]) {
  await copyFile(longMp4, path.join(libDir, "Player Test", ep));
}
await writeFile(path.join(libDir, "Player Test", "E01.en.srt"), "1\n00:00:00,000 --> 00:00:06,000\nHello theater\n\n");
await writeFile(path.join(libDir, "Player Test", "E01.es.srt"), "1\n00:00:00,000 --> 00:00:06,000\nHola teatro\n\n");

await mkdir(path.join(libDir, "Subs Test"), { recursive: true });
await copyFile(longMp4, path.join(libDir, "Subs Test", "subs.mp4"));
await writeFile(path.join(libDir, "Subs Test", "subs.srt"), "1\n00:00:00,000 --> 00:00:06,000\nHello theater\n\n");

await mkdir(path.join(libDir, "Music"), { recursive: true });
for (const [idx, name] of ["Track One.mp3", "Track Two.mp3", "Track Three.mp3"].entries()) {
  ffmpeg([
    "-f", "lavfi", "-i", `sine=frequency=${300 + idx * 180}:duration=2`,
    "-c:a", "libmp3lame", "-b:a", "64k",
    path.join(libDir, "Music", name),
  ]);
}

await mkdir(path.join(libDir, "Smart Mix"), { recursive: true });
await copyFile(tinyRealMp4, path.join(libDir, "Smart Mix", "sm-video-1.mp4"));
await copyFile(tinyRealMp4, path.join(libDir, "Smart Mix", "sm-video-2.mp4"));
await writeFile(path.join(libDir, "Smart Mix", "sm-image-1.png"), tinyPng);
await writeFile(path.join(libDir, "Smart Mix", "sm-image-2.png"), tinyPng);

await mkdir(path.join(libDir, "Docs"), { recursive: true });
await writeFile(path.join(libDir, "Docs", "manual.pdf"), makeTwoPagePdf());

await mkdir(path.join(libDir, "OtherFolder"), { recursive: true });
await writeFile(path.join(libDir, "OtherFolder", "photo-search.png"), tinyPng);

// ZIP fixture: nested files, unicode filename, subtitle sidecar, zero-byte file.
const zipFolderName = "Zip Folder";
await mkdir(path.join(libDir, zipFolderName, "nested"), { recursive: true });
await writeFile(path.join(libDir, zipFolderName, "nested", "deep.txt"), "deep-content");
await writeFile(path.join(libDir, zipFolderName, "nested", "épisode café.txt"), "cafe-content");
await writeFile(path.join(libDir, zipFolderName, "subtitle.srt"), "1\n00:00:00,000 --> 00:00:01,000\nZip sub\n\n");
await writeFile(path.join(libDir, zipFolderName, "empty.bin"), Buffer.alloc(0));

// Big folder: 3 subfolders + 135 mixed media files (zz-file-134.png is a .png).
const bigFolderName = "Big Folder";
const bigDir = path.join(libDir, bigFolderName);
await mkdir(bigDir, { recursive: true });
for (const f of ["zz-folder-a", "zz-folder-b", "zz-folder-c"]) {
  await mkdir(path.join(bigDir, f), { recursive: true });
}
let bigVideos = 0;
let bigImages = 0;
for (let i = 0; i < 135; i += 1) {
  const rem = i % 3;
  const ext = rem === 0 ? ".mp4" : rem === 1 ? ".jpg" : ".png";
  if (rem === 0) bigVideos += 1;
  else bigImages += 1;
  const name = `zz-file-${String(i).padStart(3, "0")}${ext}`;
  if (rem === 0) await copyFile(tinyRealMp4, path.join(bigDir, name));
  else await writeFile(path.join(bigDir, name), tinyPng);
}

// Search fixtures across library + approved extra root.
await mkdir(path.join(libDir, "Search Folder"), { recursive: true });
await writeFile(path.join(libDir, "Search Folder", "needle-video.mp4"), sampleMp4);
await writeFile(path.join(libDir, "Search Folder", "needle-image.png"), tinyPng);
await mkdir(path.join(extrasDir, "CustomSub"), { recursive: true });
await writeFile(path.join(extrasDir, "CustomSub", "needle-custom-image.png"), tinyPng);

// Probe fixtures (real media for ffmpeg probing / conversion / subtitles).
const probeDir = path.join(libDir, "Probe");
await mkdir(probeDir, { recursive: true });
const realLowMp4 = path.join(probeDir, "real-low.mp4");
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=3",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "64k", "-t", "3", "-movflags", "+faststart",
  realLowMp4,
]);
const multiAudioMkv = path.join(probeDir, "multi-audio.mkv");
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=3",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
  "-f", "lavfi", "-i", "sine=frequency=880:duration=3",
  "-map", "0:v", "-map", "1:a", "-map", "2:a",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "64k",
  "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn",
  "-t", "3", multiAudioMkv,
]);
await writeFile(path.join(probeDir, "broken.mkv"), randomBytes(2048));

let subbedMkv = null;
let subbedError = null;
try {
  const srtFixture = path.join(fixturesDir, "embedded.srt");
  await writeFile(srtFixture, "1\n00:00:00,000 --> 00:00:01,500\nEmbedded hello\n\n");
  subbedMkv = path.join(probeDir, "subbed.mkv");
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=3",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-i", srtFixture,
    "-map", "0:v", "-map", "1:a", "-map", "2:s",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-c:s", "srt", "-t", "3", subbedMkv,
  ]);
} catch (err) {
  subbedMkv = null;
  subbedError = err?.message || String(err);
}

// Smart "recent" ordering fixtures with future mtimes.
const recentDir = path.join(libDir, "Recent");
await mkdir(recentDir, { recursive: true });
const nowSec = Date.now() / 1000;
for (const [offset, name] of [[10, "old.png"], [30, "mid.png"], [60, "newest.png"]]) {
  const p = path.join(recentDir, name);
  await writeFile(p, tinyPng);
  await utimes(p, nowSec + offset, nowSec + offset);
}

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------
const appPort = 4392;
const appOrigin = `http://127.0.0.1:${appPort}`;
const desk = createDeskServer({
  port: appPort,
  folder: libDir,
  stateFile: path.join(stateDir, "state.json"),
  catalogCacheFile: path.join(stateDir, "catalog-cache.json"),
  site: "http://127.0.0.1:1/",
  moviesSite: "http://127.0.0.1:1/",
  braveSession: {
    getStatus: async () => ({ connected: false }),
    disconnect: async () => {},
  },
  onFileAction: async () => {},
});
await new Promise((r) => desk.server.listen(appPort, "127.0.0.1", r));

const post = (route, body, cookie) =>
  fetch(appOrigin + route, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: appOrigin,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });

let theater;
let tOrigin;
let tPort;
let pin;
const profileDir = path.join(root, "profile");
const pageErrors = [];

async function tFetch(route, opts = {}) {
  const { timeout = 30000, ...rest } = opts;
  return fetch(tOrigin + route, { ...rest, signal: AbortSignal.timeout(timeout) });
}

let cookie = "";
async function tLogin(userAgent = uaMain) {
  const res = await fetch(tOrigin + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": userAgent },
    body: JSON.stringify({ pin }),
  });
  assert.equal(res.status, 200, "theater login succeeds");
  return cookieFrom(res);
}

function trackPage(page, label) {
  page.on("pageerror", (e) => pageErrors.push(`${label}: ${String(e)}`));
  page.on("console", (m) => {
    if (m.type() === "error") pageErrors.push(`${label} console: ${m.text()}`);
  });
}

// ---------------------------------------------------------------------------
// Browser UI helpers
// ---------------------------------------------------------------------------
const fileTile = (page, name) => page.locator(`.file-tile[aria-label="${name}"]`);

async function wakePlayer(page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const box = await page.locator("#player-stage").boundingBox().catch(() => null);
    if (box && box.width > 0 && box.height > 0) {
      await page.mouse.move(box.x + box.width * (0.4 + attempt * 0.05), box.y + box.height * 0.5);
      await page.mouse.move(box.x + box.width * (0.46 + attempt * 0.05), box.y + box.height * 0.46);
    }
    try {
      await page.waitForFunction(
        () => document.querySelector("#player-ui")?.classList.contains("is-visible"),
        null,
        { timeout: 1200 },
      );
      return;
    } catch {}
  }
  const diag = await page.evaluate(() => ({
    playerHidden: document.querySelector("#player")?.hidden,
    uiClass: document.querySelector("#player-ui")?.className,
    stageBox: (() => { const r = document.querySelector("#player-stage")?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height] : null; })(),
    menuHidden: document.querySelector("#ov-menu")?.hidden,
    drawerHidden: document.querySelector("#player-drawer")?.hidden,
    videoPaused: document.querySelector("#player-video")?.paused,
  })).catch((err) => ({ evalError: String(err) }));
  throw new Error(`wakePlayer: #player-ui never became visible: ${JSON.stringify(diag)}`);
}

async function closePlayer(page) {
  if (!(await page.locator("#player").isVisible())) return;
  // For video/audio the title bar fades with the overlay; wake it first.
  const barInteractive = await page
    .locator("#player")
    .evaluate((el) => !el.classList.contains("kind-video") && !el.classList.contains("kind-audio") || el.classList.contains("ui-visible"))
    .catch(() => true);
  if (!barInteractive) {
    await wakePlayer(page);
  }
  await page.locator("#player-back").click();
  await page.waitForFunction(
    () => {
      const p = document.querySelector("#player");
      const a = document.querySelector("#app");
      return p && p.hidden && a && !a.hidden;
    },
    null,
    { timeout: 5000 },
  );
}

async function waitVideoReady(page, { playing = false } = {}) {
  await page.locator("#player-video").waitFor({ state: "visible", timeout: 5000 });
  await page.waitForFunction(
    () => {
      const v = document.querySelector("#player-video");
      return v && !v.hidden && v.readyState >= 1;
    },
    null,
    { timeout: 12000 },
  );
  if (playing) {
    const paused = await page.locator("#player-video").evaluate((v) => v.paused);
    if (paused) {
      await wakePlayer(page);
      await page.locator("#ov-play").click();
    }
    await page.waitForFunction(
      () => {
        const v = document.querySelector("#player-video");
        return v && !v.paused;
      },
      null,
      { timeout: 8000 },
    );
  }
}

async function goHome(page) {
  const crumb = page.locator("#crumbs .crumb", { hasText: "Episode Desk" }).first();
  await crumb.waitFor({ state: "visible", timeout: 8000 });
  const current = await crumb.evaluate((el) => el.classList.contains("is-current"));
  if (!current) await crumb.click();
  await page.waitForFunction(
    () => {
      const cur = document.querySelector("#crumbs .crumb.is-current");
      const loading = document.querySelector("#loading");
      return cur && cur.textContent.trim() === "Episode Desk" && loading && loading.hidden;
    },
    null,
    { timeout: 8000 },
  );
  await page.locator("#board .folder-tile").first().waitFor({ state: "visible", timeout: 8000 });
}

async function openFolder(page, name) {
  const tile = page.locator(`.folder-tile[aria-label="Folder ${name}"]`).first();
  await tile.waitFor({ state: "visible", timeout: 8000 });
  // Context-menu actions suppress tile clicks for ~350ms; let that window pass.
  await delay(400);
  await tile.click();
  await page.waitForFunction(
    (n) => {
      const cur = document.querySelector("#crumbs .crumb.is-current");
      const loading = document.querySelector("#loading");
      return cur && cur.textContent.trim() === n && loading && loading.hidden;
    },
    name,
    { timeout: 8000 },
  );
}

try {
  // =========================================================================
  // A. API TESTS
  // =========================================================================
  await post("/api/preferences", {
    theaterFolders: [extrasDir],
    theaterAll: false,
    theaterPort: 4393,
    theaterIdleLockMin: 30,
  });

  // A3 (off-state part): QR is unavailable while theater is off.
  const qrOff = await fetch(appOrigin + "/api/theater/qr.svg");
  assert.equal(qrOff.status, 404, "QR 404 while theater is off");

  const onRes = await post("/api/theater/toggle", { enable: true });
  assert.equal(onRes.status, 200, "theater toggles on");
  theater = (await onRes.json()).theater;
  assert.equal(theater?.active, true);
  pin = theater.pin;
  assert.match(pin, /^\d{4}$/);
  tPort = new URL(theater.url).port;
  tOrigin = `http://127.0.0.1:${tPort}`;

  // --- A1. PWA assets via theater server ---
  {
    const manRes = await tFetch("/manifest.webmanifest");
    assert.equal(manRes.status, 200);
    assert.match(manRes.headers.get("content-type") || "", /manifest\+json|application\/json/);
    const manifest = await manRes.json();
    assert.equal(manifest.name, "Firn Theater");
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const hasIcon = (sizes, purpose) =>
      icons.some((i) => i.sizes === sizes && String(i.purpose || "any").split(/\s+/).includes(purpose));
    assert.ok(hasIcon("192x192", "any"), "manifest has 192 any icon");
    assert.ok(hasIcon("512x512", "any"), "manifest has 512 any icon");
    assert.ok(hasIcon("192x192", "maskable"), "manifest has 192 maskable icon");
    assert.ok(hasIcon("512x512", "maskable"), "manifest has 512 maskable icon");

    const swRes = await tFetch("/sw.js");
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get("content-type") || "", /javascript/);
    assert.equal(swRes.headers.get("service-worker-allowed"), "/", "SW allowed at /");

    const favSvg = await tFetch("/favicon.svg");
    assert.equal(favSvg.status, 200);
    assert.match(favSvg.headers.get("content-type") || "", /svg/);
    assert.match(await favSvg.text(), /<svg/);

    const favIco = await tFetch("/favicon.ico");
    assert.equal(favIco.status, 200);
    assert.equal(favIco.headers.get("content-type"), "image/x-icon");
    const icoBytes = Buffer.from(await favIco.arrayBuffer());
    assert.ok(icoBytes.length > 0, "favicon.ico has bytes");

    const apple = await tFetch("/apple-touch-icon.png");
    assert.equal(apple.status, 200);
    assert.equal(apple.headers.get("content-type"), "image/png");
    const appleDims = pngDims(Buffer.from(await apple.arrayBuffer()));
    assert.deepEqual(appleDims, { width: 180, height: 180 }, "apple-touch-icon is 180x180");

    for (const size of [192, 512]) {
      const iconRes = await tFetch(`/icons/icon-${size}.png`);
      assert.equal(iconRes.status, 200);
      assert.equal(iconRes.headers.get("content-type"), "image/png");
      const dims = pngDims(Buffer.from(await iconRes.arrayBuffer()));
      assert.deepEqual(dims, { width: size, height: size }, `icon-${size}.png dimensions`);
    }

    const pdfjs = await tFetch("/theater/pdfjs/build/pdf.min.mjs");
    assert.equal(pdfjs.status, 200);
    assert.match(pdfjs.headers.get("content-type") || "", /javascript/);
    assert.ok((await pdfjs.text()).length > 1000);

    const trav = await tFetch("/theater/pdfjs/..%2f..%2fpackage.json");
    assert.equal(trav.status, 404, "pdfjs traversal rejected");
    console.log("  [ok] A1 theater PWA assets, icons (IHDR), SW header, pdf.js + traversal guard");
  }

  // --- A2. PWA assets via desk server ---
  {
    const manRes = await fetch(appOrigin + "/manifest.webmanifest");
    assert.equal(manRes.status, 200);
    const manifest = await manRes.json();
    assert.equal(manifest.name, "Episode Desk");
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2, "desk manifest icons");

    const swRes = await fetch(appOrigin + "/sw.js");
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get("content-type") || "", /javascript/);

    const iconRes = await fetch(appOrigin + "/icons/icon-192.png");
    assert.equal(iconRes.status, 200);
    assert.equal(iconRes.headers.get("content-type"), "image/png");
    assert.deepEqual(pngDims(Buffer.from(await iconRes.arrayBuffer())), { width: 192, height: 192 });

    const icoRes = await fetch(appOrigin + "/favicon.ico");
    assert.equal(icoRes.status, 200);
    assert.equal(icoRes.headers.get("content-type"), "image/x-icon");
    await icoRes.arrayBuffer();

    const apple = await fetch(appOrigin + "/apple-touch-icon.png");
    assert.equal(apple.status, 200);
    assert.equal(apple.headers.get("content-type"), "image/png");
    assert.deepEqual(pngDims(Buffer.from(await apple.arrayBuffer())), { width: 180, height: 180 });

    const indexHtml = await readFile(publicIndexPath, "utf8");
    assert.match(indexHtml, /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/, "index has manifest link");
    assert.match(indexHtml, /<link[^>]+rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png"/, "index has apple-touch-icon");
    assert.match(indexHtml, /id="boot"/, "index has boot splash");
    console.log("  [ok] A2 desk PWA assets + built index.html manifest/touch icon/boot splash");
  }

  // --- A3. QR SVG via desk server (theater on) ---
  {
    const qr = await fetch(appOrigin + "/api/theater/qr.svg");
    assert.equal(qr.status, 200);
    assert.match(qr.headers.get("content-type") || "", /image\/svg\+xml/);
    const svg = await qr.text();
    assert.match(svg, /<svg/);
    const pathMatch = /<path[^>]*\sd="([^"]+)"/.exec(svg);
    assert.ok(pathMatch && pathMatch[1].length > 50, "QR svg contains non-trivial module path");
    console.log("  [ok] A3 pairing QR SVG served (and 404 when off)");
  }

  // Authenticate for the rest of the API checks.
  cookie = await tLogin(uaMain);

  // --- A4. ZIP download ---
  {
    const zipQuery = `/api/zip?root=lib&rel=${encodeURIComponent(zipFolderName)}`;
    const unauth = await fetch(tOrigin + zipQuery, { signal: AbortSignal.timeout(8000) });
    assert.equal(unauth.status, 401, "ZIP requires auth");

    const head = await tFetch(zipQuery, { method: "HEAD", headers: { Cookie: cookie } });
    assert.equal(head.status, 200, "ZIP HEAD 200");
    assert.equal(head.headers.get("content-type"), "application/zip");
    assert.match(head.headers.get("content-disposition") || "", /^attachment;/);
    assert.match(head.headers.get("content-disposition") || "", /\.zip/);
    assert.equal((await head.arrayBuffer()).byteLength, 0, "ZIP HEAD body empty");

    let zipRes;
    try {
      zipRes = await tFetch(zipQuery, { headers: { Cookie: cookie }, timeout: 10000 });
    } catch (err) {
      throw new Error(
        `GET /api/zip timed out / failed to complete: ${err?.message || err}. ` +
          "Suspect server.mjs /api/zip never calls res.end() after streamZip().",
      );
    }
    assert.equal(zipRes.status, 200, "ZIP GET 200");
    assert.equal(zipRes.headers.get("content-type"), "application/zip");
    const disp = zipRes.headers.get("content-disposition") || "";
    assert.match(disp, /^attachment;/);
    assert.match(disp, /\.zip/);
    const zipBytes = Buffer.from(
      await withTimeout(zipRes.arrayBuffer(), 10000, "ZIP response body did not finish (no res.end?)"),
    );
    assert.equal(zipBytes.subarray(0, 2).toString("latin1"), "PK", "ZIP starts with PK");
    const zipPath = path.join(root, "download-verify.zip");
    await writeFile(zipPath, zipBytes);
    const py = String.raw`
import sys, zipfile
path = sys.argv[1]
with zipfile.ZipFile(path) as z:
    bad = z.testzip()
    assert bad is None, bad
    names = z.namelist()
    want = [
        "Zip Folder/nested/deep.txt",
        "Zip Folder/nested/\u00e9pisode caf\u00e9.txt",
        "Zip Folder/subtitle.srt",
        "Zip Folder/empty.bin",
    ]
    for w in want:
        assert w in names, (w, names)
    assert z.read("Zip Folder/nested/deep.txt") == b"deep-content"
    assert z.read("Zip Folder/nested/\u00e9pisode caf\u00e9.txt") == b"cafe-content"
    assert z.read("Zip Folder/subtitle.srt").startswith(b"1")
    assert z.read("Zip Folder/empty.bin") == b""
print("zip-ok")
`;
    const pyOut = execFileSync("python", ["-I", "-c", py, zipPath], { encoding: "utf8", timeout: 20000 });
    assert.match(pyOut, /zip-ok/);

    const missing = await tFetch(`/api/zip?root=lib&rel=${encodeURIComponent("No Such Folder")}`, {
      headers: { Cookie: cookie },
    });
    assert.ok([400, 404].includes(missing.status), "ZIP nonexistent rel rejected");
    // Missing `rel`: the endpoint should reject rather than implicitly zip an
    // entire root.
    let missingRelStatus = null;
    try {
      const mr = await tFetch("/api/zip?root=lib", { headers: { Cookie: cookie }, timeout: 4000 });
      missingRelStatus = mr.status;
      try {
        await withTimeout(mr.arrayBuffer(), 3000, "body");
      } catch {}
    } catch {
      missingRelStatus = "timeout";
    }
    assert.ok(
      [400, 404].includes(missingRelStatus),
      `ZIP without rel should be 400/404, got ${missingRelStatus}`,
    );
    console.log("  [ok] A4 ZIP streaming: attachment headers, unicode + zero-byte entries, zipfile testzip, HEAD, auth");
  }

  // --- A5. Audio tracks + embedded subtitle probing ---
  {
    const multiRel = encodeURIComponent("Probe/multi-audio.mkv");
    const infoRes = await tFetch(`/api/info?root=lib&rel=${multiRel}`, { headers: { Cookie: cookie } });
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.ok(Array.isArray(info.audioStreams) && info.audioStreams.length === 2, "two audio streams probed");
    assert.deepEqual(info.audioStreams.map((a) => a.codec), ["aac", "aac"]);
    const labels = info.audioStreams.map((a) => a.label);
    assert.ok(labels.includes("English"), `English audio label (got ${labels.join(",")})`);
    assert.ok(labels.includes("日本語"), `Japanese audio label (got ${labels.join(",")})`);
    assert.equal(typeof info.width, "number");
    assert.equal(typeof info.height, "number");
    assert.equal(typeof info.duration, "number");
    assert.ok(info.width > 0 && info.height > 0 && info.duration > 2.5, "numeric width/height/duration");

    const convRes = await tFetch(`/api/stream?root=lib&rel=${multiRel}&convert=1&a=1`, {
      headers: { Cookie: cookie },
      timeout: 30000,
    });
    assert.equal(convRes.status, 200, "converted audio track stream 200");
    assert.equal(convRes.headers.get("content-type"), "video/mp4");
    const convBuf = Buffer.from(await convRes.arrayBuffer());
    assert.ok(convBuf.length > 500, "converted stream has bytes");
    assert.ok(convBuf.includes(Buffer.from("ftyp")), "converted track is MP4 (ftyp)");

    const badAudio = await tFetch(`/api/stream?root=lib&rel=${multiRel}&convert=1&a=9`, {
      headers: { Cookie: cookie },
    });
    assert.equal(badAudio.status, 400, "invalid audio index 400");
    const badBody = await badAudio.json();
    assert.ok(badBody.error, "invalid audio index has error message");

    if (subbedMkv) {
      const subRel = encodeURIComponent("Probe/subbed.mkv");
      const subInfoRes = await tFetch(`/api/info?root=lib&rel=${subRel}`, { headers: { Cookie: cookie } });
      assert.equal(subInfoRes.status, 200);
      const subInfo = await subInfoRes.json();
      assert.ok(Array.isArray(subInfo.subtitleStreams) && subInfo.subtitleStreams.length >= 1, "subtitle stream probed");
      assert.ok(subInfo.subtitleStreams.some((s) => s.text === true), "text-capable subtitle stream");
      const emb = await tFetch(`/api/embedded-sub?root=lib&rel=${subRel}&index=0`, {
        headers: { Cookie: cookie },
      });
      assert.equal(emb.status, 200, "embedded subtitle extraction 200");
      assert.match(emb.headers.get("content-type") || "", /text\/vtt/);
      const vtt = await emb.text();
      assert.match(vtt, /^WEBVTT/, "embedded subtitle starts with WEBVTT");
      assert.match(vtt, /Embedded hello/, "embedded subtitle text present");
      console.log("  [ok] A5 probe: multi-audio tracks (eng/jpn), convert+track select, invalid track 400, embedded VTT");
    } else {
      console.log(`  [skip] embedded text subtitle fixture unsupported by ffmpeg: ${subbedError}`);
      assert.ok(Array.isArray(info.audioStreams) && info.audioStreams.length === 2);
    }
  }

  // --- A6. Conversion error handling + data saver ---
  {
    const brokenRel = encodeURIComponent("Probe/broken.mkv");
    const broken = await tFetch(`/api/stream?root=lib&rel=${brokenRel}&convert=1`, {
      headers: { Cookie: cookie },
      timeout: 25000,
    });
    assert.equal(broken.status, 422, "broken conversion returns 422");
    assert.match(broken.headers.get("content-type") || "", /json/);
    const brokenBody = await broken.json();
    assert.equal(brokenBody.code, "CONVERT_FAILED", "CONVERT_FAILED error code");
    assert.ok(typeof brokenBody.error === "string" && brokenBody.error.length > 10, "clear conversion error text");

    const lowRel = encodeURIComponent("Probe/real-low.mp4");
    const low = await tFetch(`/api/stream?root=lib&rel=${lowRel}&convert=1&q=low`, {
      headers: { Cookie: cookie },
      timeout: 30000,
    });
    assert.equal(low.status, 200, "data-saver stream 200");
    assert.equal(low.headers.get("content-type"), "video/mp4");
    const lowBuf = Buffer.from(await low.arrayBuffer());
    assert.ok(lowBuf.length > 500 && lowBuf.includes(Buffer.from("ftyp")), "data-saver output is MP4");
    console.log("  [ok] A6 conversion errors -> 422 CONVERT_FAILED JSON; data saver q=low -> MP4 (ftyp)");
  }

  // --- A7. Search + smart views ---
  {
    const searchAll = await tFetch("/api/search?scope=all&q=needle", { headers: { Cookie: cookie } });
    assert.equal(searchAll.status, 200);
    const sAll = await searchAll.json();
    assert.ok(Array.isArray(sAll.entries) && sAll.entries.length >= 3, "search finds library + custom root entries");
    assert.ok(sAll.entries.every((e) => e.name.toLowerCase().includes("needle")), "search matches term");
    for (const e of sAll.entries) {
      assert.equal(typeof e.root, "string", "search entry root");
      assert.equal(typeof e.rootLabel, "string", "search entry rootLabel");
      assert.equal(typeof e.parentRel, "string", "search entry parentRel");
    }
    const libHit = sAll.entries.find((e) => e.root === "lib" && e.rootLabel === "Episode Desk");
    assert.ok(libHit, "library search hit with rootLabel");
    assert.equal(libHit.parentRel, "Search Folder");
    const customHit = sAll.entries.find((e) => e.root !== "lib");
    assert.ok(customHit, "custom root search hit");
    assert.equal(customHit.rootLabel, "extras");
    assert.equal(customHit.parentRel, "CustomSub");

    const searchImages = await tFetch("/api/search?scope=all&q=needle&kind=image", { headers: { Cookie: cookie } });
    assert.equal(searchImages.status, 200);
    const sImg = await searchImages.json();
    assert.ok(sImg.entries.length >= 2, "image-kind search returns both images");
    assert.ok(sImg.entries.every((e) => e.kind === "image"), "kind=image filters to images");
    assert.ok(!sImg.entries.some((e) => e.name.endsWith(".mp4")), "no videos in image search");

    const searchEmpty = await tFetch("/api/search?scope=all&q=", { headers: { Cookie: cookie } });
    assert.equal(searchEmpty.status, 200);
    assert.deepEqual((await searchEmpty.json()).entries, [], "empty q returns []");

    for (const [view, kind] of [["videos", "video"], ["images", "image"]]) {
      const res = await tFetch(`/api/smart?view=${view}&root=lib&rel=`, { headers: { Cookie: cookie } });
      assert.equal(res.status, 200, `smart ${view} 200`);
      const data = await res.json();
      assert.equal(data.view, view);
      assert.ok(data.entries.length >= 2, `smart ${view} has entries`);
      assert.ok(data.entries.every((e) => e.kind === kind), `smart ${view} only ${kind}`);
    }

    const recentRes = await tFetch("/api/smart?view=recent&root=lib&rel=", { headers: { Cookie: cookie } });
    assert.equal(recentRes.status, 200);
    const recent = await recentRes.json();
    assert.ok(recent.entries.length >= 3, "recent has entries");
    for (let i = 1; i < recent.entries.length; i += 1) {
      assert.ok(
        (recent.entries[i - 1].mtime || 0) >= (recent.entries[i].mtime || 0),
        "recent sorted by mtime desc",
      );
    }
    assert.deepEqual(
      recent.entries.slice(0, 3).map((e) => e.name),
      ["newest.png", "mid.png", "old.png"],
      "recent top 3 follow explicit mtimes",
    );

    const badView = await tFetch("/api/smart?view=bogus&root=lib&rel=", { headers: { Cookie: cookie } });
    assert.equal(badView.status, 400, "unknown smart view 400");
    console.log("  [ok] A7 search across roots (+kind filter, empty q), smart videos/images/recent, unknown view 400");
  }

  // --- A8. Pagination / filter ---
  {
    const bigRel = encodeURIComponent(bigFolderName);
    const page1Res = await tFetch(`/api/browse?root=lib&rel=${bigRel}&limit=30&offset=0&sort=desc&q=zz-`, {
      headers: { Cookie: cookie },
    });
    assert.equal(page1Res.status, 200);
    const page1 = await page1Res.json();
    assert.equal(page1.entries.length, 30, "page 1 limited to 30");
    assert.equal(page1.total, 138, "total filtered entries = 3 folders + 135 files");
    assert.equal(page1.totalAll, 138, "totalAll directory entries");
    assert.equal(page1.hasMore, true);
    assert.equal(page1.counts.folders, 3, "counts.folders directory total");
    assert.equal(page1.counts.videos, bigVideos, "counts.videos directory total");
    assert.equal(page1.counts.images, bigImages, "counts.images directory total");
    // folders first, descending
    for (let i = 0; i < 3; i += 1) {
      assert.equal(page1.entries[i].type, "folder", `entry ${i} is a folder`);
    }
    const folderNames = page1.entries.slice(0, 3).map((e) => e.name);
    assert.deepEqual(folderNames, ["zz-folder-c", "zz-folder-b", "zz-folder-a"], "folders sorted desc");
    assert.ok(page1.entries[3].name.startsWith("zz-file-134"), "files continue descending at 134");
    const descCmp = (a, b) => -a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    for (let i = 4; i < page1.entries.length; i += 1) {
      assert.equal(page1.entries[i].type, "file");
      assert.ok(
        descCmp(page1.entries[i - 1].name, page1.entries[i].name) <= 0,
        `descending order at ${i}: ${page1.entries[i - 1].name} before ${page1.entries[i].name}`,
      );
    }

    const page2Res = await tFetch(`/api/browse?root=lib&rel=${bigRel}&limit=30&offset=30&sort=desc&q=zz-`, {
      headers: { Cookie: cookie },
    });
    assert.equal(page2Res.status, 200);
    const page2 = await page2Res.json();
    assert.equal(page2.entries.length, 30, "page 2 has 30 entries");
    assert.equal(page2.total, 138);
    assert.equal(page2.hasMore, true);
    const keys1 = new Set(page1.entries.map((e) => `${e.type}:${e.rel}`));
    assert.ok(page2.entries.every((e) => !keys1.has(`${e.type}:${e.rel}`)), "pages do not overlap");
    assert.ok(
      descCmp(page1.entries[page1.entries.length - 1].name, page2.entries[0].name) <= 0,
      "page 2 continues ordering",
    );

    const singleRes = await tFetch(`/api/browse?root=lib&rel=${bigRel}&limit=30&offset=0&sort=desc&q=zz-file-134.png`, {
      headers: { Cookie: cookie },
    });
    const single = await singleRes.json();
    assert.equal(single.total, 1, "filter narrows to one file");
    assert.equal(single.totalAll, 138);
    assert.equal(single.counts.folders, 3, "counts stay directory totals under filter");
    assert.equal(single.counts.videos, bigVideos);
    assert.equal(single.entries[0].name, "zz-file-134.png");
    console.log("  [ok] A8 browse pagination/filter: limit/offset, counts, total/totalAll, folders-first desc, no overlap");
  }

  // --- A10. Idle-lock preference ---
  {
    let res = await post("/api/preferences", { theaterIdleLockMin: 15 });
    assert.equal(res.status, 200);
    let sess = await (await tFetch("/api/session")).json();
    assert.equal(sess.idleLockMin, 15, "15-minute idle lock exposed");
    res = await post("/api/preferences", { theaterIdleLockMin: 7 });
    assert.equal(res.status, 200);
    const snapBad = await res.json();
    assert.equal(snapBad.preferences.theaterIdleLockMin, 30, "invalid 7 sanitized to 30");
    sess = await (await tFetch("/api/session")).json();
    assert.equal(sess.idleLockMin, 30, "theater sees sanitized 30");
    res = await post("/api/preferences", { theaterIdleLockMin: 0 });
    assert.equal(res.status, 200);
    sess = await (await tFetch("/api/session")).json();
    assert.equal(sess.idleLockMin, 0, "0 disables auto-lock");
    await post("/api/preferences", { theaterIdleLockMin: 30 });
    sess = await (await tFetch("/api/session")).json();
    assert.equal(sess.idleLockMin, 30, "restored default 30");
    console.log("  [ok] A10 idle-lock pref: 15 applies, invalid→30, 0 stays 0, restore 30");
  }

  // --- A11. Thumbnail at time ---
  {
    const thumbRes = await tFetch(`/api/thumb?root=lib&rel=${encodeURIComponent("Watch/long.mp4")}&t=2`, {
      headers: { Cookie: cookie },
      timeout: 30000,
    });
    assert.equal(thumbRes.status, 200, "time-indexed video thumbnail 200");
    assert.equal(thumbRes.headers.get("content-type"), "image/jpeg");
    const bytes = Buffer.from(await thumbRes.arrayBuffer());
    assert.ok(bytes.length > 200 && bytes[0] === 0xff && bytes[1] === 0xd8, "time thumbnail is JPEG");
    console.log("  [ok] A11 thumbnail at t=2 returns JPEG");
  }

  // --- A9. Sessions + revoke + PIN rotation ---
  {
    const sessA = await tLogin(uaIphone);
    const sessB = await tLogin(uaMain);
    assert.equal((await fetch(tOrigin + "/api/roots", { headers: { Cookie: sessA } })).status, 200);
    assert.equal((await fetch(tOrigin + "/api/roots", { headers: { Cookie: sessB } })).status, 200);

    const stateRes = await fetch(appOrigin + "/api/state");
    assert.equal(stateRes.status, 200);
    const state = await stateRes.json();
    assert.ok(state.theater && Array.isArray(state.theater.sessions), "state exposes theater.sessions");
    assert.equal(typeof state.theater.idleLockMin, "number", "idleLockMin included");
    assert.ok(state.theater.sessions.length >= 2, "at least two sessions listed");
    for (const s of state.theater.sessions) {
      assert.equal(typeof s.id, "string", "session id");
      assert.equal(typeof s.ip, "string", "session ip");
      assert.equal(typeof s.device, "string", "session device");
      assert.equal(typeof s.createdAt, "number", "session createdAt");
      assert.equal(typeof s.lastSeenAt, "number", "session lastSeenAt");
    }
    const sessionJson = JSON.stringify(state.theater.sessions);
    assert.ok(!/token|cookie|firn_theater/i.test(sessionJson), "no token/cookie strings in sessions payload");
    assert.ok(!sessionJson.includes(sessA.split("=")[1]), "raw session token A not exposed");
    assert.ok(!sessionJson.includes(sessB.split("=")[1]), "raw session token B not exposed");
    const iphoneRec = state.theater.sessions.find((s) => /iPhone/.test(s.device));
    assert.ok(iphoneRec, "iPhone session visible with device label");
    assert.match(iphoneRec.device, /Safari/);

    const revokeRes = await post("/api/theater/sessions/revoke", { id: iphoneRec.id });
    assert.equal(revokeRes.status, 200);
    const revokeBody = await revokeRes.json();
    assert.equal(revokeBody.revoked, true, "revoked flag true");
    assert.ok(
      Array.isArray(revokeBody.theater?.sessions) &&
        !revokeBody.theater.sessions.some((s) => s.id === iphoneRec.id),
      "response includes updated theater.sessions without revoked id",
    );
    assert.equal((await fetch(tOrigin + "/api/roots", { headers: { Cookie: sessA } })).status, 401, "revoked cookie 401");
    assert.equal((await fetch(tOrigin + "/api/roots", { headers: { Cookie: sessB } })).status, 200, "other session still 200");

    const rotated = await post("/api/theater/pin", {});
    assert.equal(rotated.status, 200);
    const newTheater = (await rotated.json()).theater;
    assert.match(newTheater.pin, /^\d{4}$/);
    pin = newTheater.pin;
    assert.equal((await fetch(tOrigin + "/api/roots", { headers: { Cookie: sessB } })).status, 200, "PIN rotation keeps sessions valid");
    console.log("  [ok] A9 sessions listed without tokens, desk revoke kills cookie, other session + PIN rotation survive");
  }

  // =========================================================================
  // B. BROWSER UI TESTS
  // =========================================================================
  // Reset sessions and pull the current PIN (rotated above).
  const liveState = await (await fetch(appOrigin + "/api/state")).json();
  pin = liveState.theater.pin;
  for (const s of liveState.theater.sessions || []) {
    await post("/api/theater/sessions/revoke", { id: s.id });
  }
  await post("/api/preferences", { theaterFolders: [extrasDir], theaterAll: false, theaterIdleLockMin: 30 });

  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: true,
    viewport: { width: 1100, height: 820 },
    acceptDownloads: true,
  });

  try {
    // --- B0. Boot splash + gate QR (before login) ---
    const page = await context.newPage();
    trackPage(page, "theater");
    await page.route("**/api/session", async (route) => {
      await delay(700);
      await route.continue();
    });
    await page.goto(tOrigin + "/", { waitUntil: "domcontentloaded" });
    assert.equal(await page.locator("#boot").count(), 1, "#boot splash exists during boot");
    assert.ok(await page.locator("#boot").isVisible(), "#boot splash visible");
    assert.equal(await page.locator("#gate").isVisible(), false, "#gate hidden behind boot splash");
    await page.locator("#boot").waitFor({ state: "detached", timeout: 6000 });
    await page.locator("#gate").waitFor({ state: "visible", timeout: 5000 });
    await page.unroute("**/api/session");
    const gateQr = page.locator("#gate-qr svg");
    await gateQr.waitFor({ state: "visible", timeout: 3000 });
    const gatePathD = await page.locator("#gate-qr svg path").first().getAttribute("d");
    assert.ok(gatePathD && gatePathD.length > 50, "gate QR has module path");
    console.log("  [ok] UI boot splash: #boot visible then detached, gate appears; gate QR SVG rendered");

    // --- B1. Login via ?pin= + Continue watching ---
    await page.goto(`${tOrigin}/?pin=${pin}`);
    await page.locator("#app").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#board .folder-tile").first().waitFor({ state: "visible", timeout: 10000 });

    await openFolder(page, "Watch");
    await fileTile(page, "long.mp4").click();
    await waitVideoReady(page, { playing: true });
    await page.waitForFunction(
      () => {
        const v = document.querySelector("#player-video");
        return v && v.duration > 15;
      },
      null,
      { timeout: 8000 },
    );
    await page.evaluate(() => {
      const v = document.querySelector("#player-video");
      v.currentTime = 7;
    });
    await page.waitForFunction(
      () => document.querySelector("#player-video").currentTime > 6,
      null,
      { timeout: 5000 },
    );
    await delay(800);
    await wakePlayer(page);
    await page.locator("#player-back").click();
    await page.waitForFunction(
      () => {
        const p = document.querySelector("#player");
        const a = document.querySelector("#app");
        return p && p.hidden && a && !a.hidden;
      },
      null,
      { timeout: 5000 },
    );
    const progress = fileTile(page, "long.mp4").locator(".tile-progress > span");
    await progress.waitFor({ state: "attached", timeout: 4000 });
    const progressWidth = await progress.evaluate((span) => span.getBoundingClientRect().width);
    assert.ok(progressWidth > 0, "video tile shows non-zero .tile-progress after watching");

    await goHome(page);
    const shelfCard = page.locator(".continue-shelf .continue-card", { hasText: "long.mp4" });
    await shelfCard.waitFor({ state: "visible", timeout: 5000 });
    await shelfCard.click();
    await waitVideoReady(page, { playing: true });
    await page.waitForFunction(
      () => document.querySelector("#player-video").currentTime > 5,
      null,
      { timeout: 10000 },
    );
    await closePlayer(page);
    console.log("  [ok] UI continue watching: progress bar, home shelf card, resume at saved position");

    // --- B2. Mark watched / unwatched + shelf removal ---
    await fileTile(page, "long.mp4").waitFor({ state: "visible", timeout: 5000 });
    await fileTile(page, "long.mp4").click({ button: "right" });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    const menuBefore = await page.locator("#ctx-menu .ctx-item").allInnerTexts();
    assert.ok(menuBefore.some((t) => /Mark watched/.test(t)), "popover offers Mark watched");
    await page.locator('#ctx-menu .ctx-item:has-text("Mark watched")').click();
    await page.locator('.file-tile.is-watched[aria-label="long.mp4"]').waitFor({ state: "attached", timeout: 4000 });
    await goHome(page);
    await delay(150);
    assert.equal(await page.locator(".continue-card", { hasText: "long.mp4" }).count(), 0, "watched item leaves continue shelf");
    await openFolder(page, "Watch");
    await fileTile(page, "long.mp4").click({ button: "right" });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    const menuAfter = await page.locator("#ctx-menu .ctx-item").allInnerTexts();
    assert.ok(menuAfter.some((t) => /Mark unwatched/.test(t)), "popover now offers Mark unwatched");
    await page.locator('#ctx-menu .ctx-item:has-text("Mark unwatched")').click();
    await page.waitForFunction(
      () => !document.querySelector('.file-tile[aria-label="long.mp4"]')?.classList.contains("is-watched"),
      null,
      { timeout: 4000 },
    );
    await goHome(page);
    console.log("  [ok] UI mark watched: tile .is-watched, removed from shelf, Mark unwatched offered");

    // --- B3. Player overlay, menus, drawer, keyboard ---
    await openFolder(page, "Player Test");
    await fileTile(page, "E01.mp4").click();
    await waitVideoReady(page, { playing: true });
    assert.equal(
      await page.locator("#player-video").evaluate((v) => v.hasAttribute("controls")),
      false,
      "native controls attribute absent",
    );
    const src = await page.locator("#player-video").getAttribute("src");
    assert.match(src || "", /\/api\/stream\?.*root=/);

    await wakePlayer(page);
    assert.ok(await page.locator("#player-ui").evaluate((el) => el.classList.contains("is-visible")), "player UI visible");

    // #ov-play toggles pause both ways.
    const paused0 = await page.locator("#player-video").evaluate((v) => v.paused);
    await wakePlayer(page);
    await page.locator("#ov-play").click();
    await page.waitForFunction((p) => document.querySelector("#player-video").paused !== p, paused0, { timeout: 4000 });
    await wakePlayer(page);
    await page.locator("#ov-play").click();
    await page.waitForFunction((p) => document.querySelector("#player-video").paused === p, paused0, { timeout: 4000 });
    if (await page.locator("#player-video").evaluate((v) => v.paused)) {
      await wakePlayer(page);
      await page.locator("#ov-play").click();
      await page.waitForFunction(() => !document.querySelector("#player-video").paused, null, { timeout: 4000 });
    }

    // #ov-fwd10 jumps +10s.
    await page.evaluate(() => {
      document.querySelector("#player-video").currentTime = 1;
    });
    await delay(150);
    await wakePlayer(page);
    await page.locator("#ov-fwd10").click();
    await page.waitForFunction(
      () => document.querySelector("#player-video").currentTime > 8,
      null,
      { timeout: 5000 },
    );

    // #ov-speed menu + 1.5x.
    await wakePlayer(page);
    await page.locator("#ov-speed").click();
    await page.locator("#ov-menu").waitFor({ state: "visible", timeout: 3000 });
    const speedTexts = await page.locator("#ov-menu .ov-menu-item").allInnerTexts();
    assert.ok(speedTexts.some((t) => /^1\.5×$/.test(t.trim())), "speed menu offers 1.5×");
    await page.locator("#ov-menu .ov-menu-item").filter({ hasText: /^1\.5×$/ }).click();
    await page.waitForFunction(
      () => document.querySelector("#player-video").playbackRate === 1.5,
      null,
      { timeout: 3000 },
    );
    // Restore speed 1× for the rest of the checks.
    await wakePlayer(page);
    await page.locator("#ov-speed").click();
    await page.locator("#ov-menu .ov-menu-item").filter({ hasText: /^1×/ }).click();
    await page.waitForFunction(() => document.querySelector("#player-video").playbackRate === 1, null, { timeout: 3000 });

    // #ov-cc menu: Off + sidecar language names + size chips S/M/L.
    await wakePlayer(page);
    await page.locator("#ov-cc").click();
    await page.locator("#ov-menu").waitFor({ state: "visible", timeout: 3000 });
    const ccItems = await page.locator("#ov-menu .ov-menu-item").allInnerTexts();
    assert.ok(ccItems.some((t) => /^Off$/.test(t.trim())), "CC menu has Off");
    assert.ok(ccItems.some((t) => /English/.test(t)), "CC menu lists English sidecar");
    assert.ok(ccItems.some((t) => /Español/.test(t)), "CC menu lists Español sidecar");
    const chipTexts = (await page.locator("#ov-menu .ov-chip").allInnerTexts()).map((t) => t.trim());
    for (const chip of ["S", "M", "L"]) assert.ok(chipTexts.includes(chip), `CC menu has size chip ${chip}`);
    await page.locator("#ov-menu .ov-chip").filter({ hasText: /^L$/ }).click();
    await page.waitForFunction(
      () => document.querySelector("#player").dataset.cueSize === "l",
      null,
      { timeout: 3000 },
    );
    // Clicking a caption chip may rebuild (and thereby close) the menu.
    if (await page.locator("#ov-menu").isVisible()) {
      await page.keyboard.press("Escape");
      await page.locator("#ov-menu").waitFor({ state: "hidden", timeout: 3000 });
    }

    // #ov-list episodes drawer.
    await wakePlayer(page);
    await page.locator("#player-episodes").click();
    await page.locator("#player-drawer").waitFor({ state: "visible", timeout: 3000 });
    assert.equal(await page.locator("#player-drawer .drawer-item").count(), 3, "episodes drawer lists 3 items");
    await page.locator('#player-drawer .drawer-item', { hasText: "E02.mp4" }).click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "E02.mp4",
      null,
      { timeout: 5000 },
    );
    await waitVideoReady(page, { playing: true });

    // Keyboard: Space pause toggle, ArrowRight +10, ArrowUp next episode.
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const kPaused0 = await page.locator("#player-video").evaluate((v) => v.paused);
    await page.keyboard.press("Space");
    await page.waitForFunction((p) => document.querySelector("#player-video").paused !== p, kPaused0, { timeout: 3000 });
    await page.keyboard.press("Space");
    await page.waitForFunction((p) => document.querySelector("#player-video").paused === p, kPaused0, { timeout: 3000 });
    if (await page.locator("#player-video").evaluate((v) => v.paused)) {
      await page.keyboard.press("Space");
      await page.waitForFunction(() => !document.querySelector("#player-video").paused, null, { timeout: 3000 });
    }
    await page.evaluate(() => {
      document.querySelector("#player-video").currentTime = 1;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await delay(150);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () => document.querySelector("#player-video").currentTime > 8,
      null,
      { timeout: 5000 },
    );
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "E03.mp4",
      null,
      { timeout: 5000 },
    );

    // Escape closes drawer, then menu, then the player.
    await waitVideoReady(page);
    await wakePlayer(page);
    await page.locator("#player-episodes").click();
    await page.locator("#player-drawer").waitFor({ state: "visible", timeout: 3000 });
    await page.keyboard.press("Escape");
    await page.locator("#player-drawer").waitFor({ state: "hidden", timeout: 3000 });
    assert.ok(await page.locator("#player").isVisible(), "player stays open after closing drawer");
    await wakePlayer(page);
    await page.locator("#ov-speed").click();
    await page.locator("#ov-menu").waitFor({ state: "visible", timeout: 3000 });
    await page.keyboard.press("Escape");
    await page.locator("#ov-menu").waitFor({ state: "hidden", timeout: 3000 });
    assert.ok(await page.locator("#player").isVisible(), "player stays open after closing menu");
    await page.keyboard.press("Escape");
    await page.locator("#player").waitFor({ state: "hidden", timeout: 4000 });
    await page.locator("#app").waitFor({ state: "visible", timeout: 4000 });
    console.log("  [ok] UI player: no native controls, play/fwd10, speed 1.5×, CC sizes, drawer, keyboard + Escape chain");

    // --- B4. Custom subtitle renderer ---
    await goHome(page);
    await openFolder(page, "Subs Test");
    await fileTile(page, "subs.mp4").click();
    await waitVideoReady(page, { playing: true });
    await page.locator("#cue-overlay").waitFor({ state: "visible", timeout: 4000 });
    assert.match(await page.locator("#cue-overlay").innerText(), /Hello theater/, "custom cue overlay shows cue text");
    await wakePlayer(page);
    await page.locator("#ov-cc").click();
    await page.locator("#ov-menu").waitFor({ state: "visible", timeout: 3000 });
    await page.locator("#ov-menu .ov-menu-item").filter({ hasText: /^Off$/ }).click();
    await page.locator("#cue-overlay").waitFor({ state: "hidden", timeout: 3000 });
    if (await page.locator("#ov-menu").isVisible()) {
      await page.keyboard.press("Escape");
      await page.locator("#ov-menu").waitFor({ state: "hidden", timeout: 3000 });
    }
    await closePlayer(page);
    console.log("  [ok] UI subtitles: custom cue overlay renders sidecar SRT; CC Off hides it");

    // --- B5. Hover scrub preview ---
    await goHome(page);
    await openFolder(page, "Watch");
    await fileTile(page, "long.mp4").click();
    await waitVideoReady(page, { playing: true });
    await page.waitForFunction(
      () => {
        const v = document.querySelector("#player-video");
        return v && v.duration > 15;
      },
      null,
      { timeout: 8000 },
    );
    await wakePlayer(page);
    const seekBox = await page.locator("#ov-seek").boundingBox();
    assert.ok(seekBox && seekBox.width > 100, "seek bar has a layout box");
    const hx = seekBox.x + seekBox.width * 0.5;
    const hy = seekBox.y + seekBox.height * 0.5;
    await page.mouse.move(hx, hy);
    await page.mouse.move(hx + 1, hy);
    await page.locator("#ov-tip").waitFor({ state: "visible", timeout: 4000 });
    const tipTime = (await page.locator("#ov-tip-time").innerText()).trim();
    assert.match(tipTime, /^\d+:\d{2}$/, `seek hover time text (got ${tipTime})`);
    await page.waitForFunction(
      () => {
        const img = document.querySelector("#ov-tip-img");
        return img && !img.hidden && img.naturalWidth > 0;
      },
      null,
      { timeout: 12000 },
    );
    await closePlayer(page);
    console.log("  [ok] UI hover scrub: #ov-tip time + ffmpeg frame preview loaded");

    // --- B6. Audio / music mode ---
    await goHome(page);
    await openFolder(page, "Music");
    await fileTile(page, "Track One.mp3").click();
    await page.locator("#music-stage").waitFor({ state: "visible", timeout: 5000 });
    assert.equal((await page.locator("#music-title").innerText()).trim(), "Track One.mp3");
    await wakePlayer(page);
    assert.ok(await page.locator("#ov-shuffle").isVisible(), "shuffle button visible in music mode");
    assert.ok(await page.locator("#ov-repeat").isVisible(), "repeat button visible in music mode");
    await page.locator("#ov-shuffle").click();
    await page.waitForFunction(
      () => document.querySelector("#ov-shuffle")?.getAttribute("aria-pressed") === "true",
      null,
      { timeout: 3000 },
    );
    await wakePlayer(page);
    await page.locator("#ov-next").click();
    await page.waitForFunction(
      () => document.querySelector("#music-title")?.textContent !== "Track One.mp3",
      null,
      { timeout: 5000 },
    );
    await wakePlayer(page);
    await page.locator("#player-episodes").click();
    await page.locator("#player-drawer").waitFor({ state: "visible", timeout: 3000 });
    assert.equal(await page.locator("#player-drawer .drawer-item").count(), 3, "playlist drawer lists 3 tracks");
    assert.equal((await page.locator("#drawer-title").innerText()).trim(), "Playlist");
    await page.keyboard.press("Escape");
    await page.locator("#player-drawer").waitFor({ state: "hidden", timeout: 3000 });
    await page.keyboard.press("Escape");
    await page.locator("#player").waitFor({ state: "hidden", timeout: 4000 });
    await page.locator("#app").waitFor({ state: "visible", timeout: 4000 });
    console.log("  [ok] UI music mode: stage/title, shuffle aria-pressed, next changes track, playlist drawer");

    // --- B7. Search UI across folders ---
    // (We are still inside the Music folder — "from another folder".)
    await page.locator("#filter").fill("photo-search");
    const resultTile = page.locator(".search-section .result-tile", { hasText: "photo-search.png" });
    await resultTile.waitFor({ state: "visible", timeout: 6000 });
    const resultSub = await resultTile.locator(".file-sub").innerText();
    assert.match(resultSub, /Episode Desk/, "search result path mentions root label");
    assert.match(resultSub, /OtherFolder/, "search result path mentions parent folder");
    await page.locator('.search-kinds .search-kind', { hasText: "Images" }).click();
    await page.waitForFunction(
      () => document.querySelector('.search-kinds .search-kind.is-active')?.textContent.trim() === "Images",
      null,
      { timeout: 3000 },
    );
    await resultTile.waitFor({ state: "visible", timeout: 6000 });
    await resultTile.click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 6000 });
    await page.locator("#player-image").waitFor({ state: "visible", timeout: 4000 });
    assert.equal((await page.locator("#player-title").innerText()).trim(), "photo-search.png");
    await closePlayer(page);
    console.log("  [ok] UI search: results with root/parent path, Images chip filter, opens image viewer");

    // --- B8. Smart views ---
    await goHome(page);
    await openFolder(page, "Smart Mix");
    const smartVideoRe = /\.(mp4|m4v|mkv|webm|mov|ogv)$/i;
    const smartImageRe = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;

    await page.locator('.smart-chip[data-view="videos"]').click();
    await page.waitForFunction(
      () => {
        const hash = location.hash || "";
        const chip = document.querySelector('.smart-chip[data-view="videos"]');
        const loading = document.querySelector("#loading");
        const board = document.querySelector("#board");
        return (
          hash.startsWith("#/smart/") &&
          chip?.getAttribute("aria-pressed") === "true" &&
          loading?.hidden &&
          board &&
          !board.hidden &&
          board.querySelectorAll(".file-tile").length === 2
        );
      },
      null,
      { timeout: 8000 },
    );
    const smartVideos = await page.locator("#board .file-tile .file-name").allInnerTexts();
    assert.ok(smartVideos.every((n) => smartVideoRe.test(n)), `smart videos only videos: ${smartVideos.join(",")}`);
    assert.equal(await page.locator('.smart-chip[data-view="videos"]').getAttribute("aria-pressed"), "true");

    await page.locator('.smart-chip[data-view="images"]').click();
    await page.waitForFunction(
      () => {
        const chip = document.querySelector('.smart-chip[data-view="images"]');
        const loading = document.querySelector("#loading");
        const board = document.querySelector("#board");
        return (
          chip?.getAttribute("aria-pressed") === "true" &&
          loading?.hidden &&
          board &&
          !board.hidden &&
          board.querySelectorAll(".file-tile").length === 2 &&
          [...board.querySelectorAll(".file-tile .file-name")].every((n) => /\.(png|jpe?g|gif|webp)$/i.test(n.textContent))
        );
      },
      null,
      { timeout: 8000 },
    );
    const smartImages = await page.locator("#board .file-tile .file-name").allInnerTexts();
    assert.ok(smartImages.every((n) => smartImageRe.test(n)), `smart images only images: ${smartImages.join(",")}`);

    await page.locator("#nav-back").click();
    await page.waitForFunction(
      () => {
        const hash = location.hash || "";
        const loading = document.querySelector("#loading");
        const board = document.querySelector("#board");
        return (
          hash.startsWith("#/b/") &&
          loading?.hidden &&
          board &&
          !board.hidden &&
          board.querySelectorAll(".file-tile").length === 4
        );
      },
      null,
      { timeout: 8000 },
    );
    assert.equal(await page.locator('.smart-chip[aria-pressed="true"]').count(), 0, "smart chips cleared after back");
    console.log("  [ok] UI smart views: hash, videos/images filtering, chip pressed state, back to folder");

    // --- B9. Paginated big folder + server-side filter ---
    await goHome(page);
    await openFolder(page, "Big Folder");
    await page.waitForFunction(
      () => {
        const loading = document.querySelector("#loading");
        const board = document.querySelector("#board");
        return loading?.hidden && board && !board.hidden && board.querySelectorAll(".file-tile").length > 0;
      },
      null,
      { timeout: 8000 },
    );
    const initialTiles = await page.locator("#board .file-tile").count();
    assert.ok(initialTiles < 135, `initial render is chunked (got ${initialTiles})`);
    assert.equal(await page.locator("#more-sentinel").count(), 1, "#more-sentinel present for paged folder");
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const count = await page.locator("#board .file-tile").count();
      if (count >= 135) break;
      await page.evaluate(() => {
        const sentinel = document.querySelector("#more-sentinel");
        if (sentinel) sentinel.scrollIntoView({ block: "end" });
        window.scrollTo(0, document.body.scrollHeight);
        const stage = document.querySelector("#stage");
        if (stage) stage.scrollTop = stage.scrollHeight;
      });
      await delay(300);
    }
    assert.equal(await page.locator("#board .file-tile").count(), 135, "scrolling loads all 135 tiles");
    assert.equal(await page.locator("#board .folder-tile").count(), 3, "3 folder tiles present");

    await page.locator("#filter").fill("zz-file-134.png");
    await page.waitForFunction(
      () => {
        const tiles = document.querySelectorAll("#board .file-tile");
        return tiles.length === 1 && tiles[0].querySelector(".file-name")?.textContent === "zz-file-134.png";
      },
      null,
      { timeout: 8000 },
    );
    await delay(500);
    assert.equal(await page.locator("#board .file-tile").count(), 1, "server filter finds file beyond first page once");
    assert.equal((await page.locator("#board .file-tile .file-name").innerText()).trim(), "zz-file-134.png");
    await page.locator("#filter-clear").click();
    await page.waitForFunction(
      () => {
        const input = document.querySelector("#filter");
        const loading = document.querySelector("#loading");
        return input?.value === "" && loading?.hidden && document.querySelectorAll("#board .file-tile").length === 93;
      },
      null,
      { timeout: 8000 },
    );
    console.log("  [ok] UI big folder: chunked render, sentinel scroll to 135, server filter beyond page 1, clear restores");

    // --- B10. ZIP download UI ---
    await goHome(page);
    await page.locator('.folder-tile[aria-label="Folder Zip Folder"]').click({ button: "right" });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    const folderMenu = (await page.locator("#ctx-menu .ctx-item").allInnerTexts()).map((t) => t.trim());
    assert.deepEqual(folderMenu, ["Open", "Download as ZIP"], "folder popover has Open + Download as ZIP");
    const dlWait = page.waitForEvent("download", { timeout: 8000 });
    await page.locator('#ctx-menu .ctx-item:has-text("Download as ZIP")').click();
    const dl = await dlWait;
    assert.match(dl.suggestedFilename(), /\.zip$/i, "download filename ends with .zip");
    const dlPath = await withTimeout(
      dl.path(),
      8000,
      "ZIP download never completed (server /api/zip response likely never ends)",
    );
    const dlBytes = await readFile(dlPath);
    assert.equal(dlBytes.subarray(0, 2).toString("latin1"), "PK", "downloaded zip starts with PK");
    const pyUi = String.raw`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    names = z.namelist()
    assert "Zip Folder/nested/\u00e9pisode caf\u00e9.txt" in names, names
    assert "Zip Folder/empty.bin" in names, names
print("zip-ui-ok")
`;
    const pyOutUi = execFileSync("python", ["-I", "-c", pyUi, dlPath], { encoding: "utf8", timeout: 20000 });
    assert.match(pyOutUi, /zip-ui-ok/);
    console.log("  [ok] UI ZIP: folder popover Open/Download as ZIP, download bytes valid archive");

    // --- B11. PDF.js viewer ---
    await openFolder(page, "Docs");
    await fileTile(page, "manual.pdf").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#player-pdf-viewer").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#player-pdf-viewer .pdfv-root").waitFor({ state: "visible", timeout: 8000 });
    await page.waitForFunction(
      () => document.querySelector(".pdfv-page-indicator")?.textContent.trim() === "Page 1 / 2",
      null,
      { timeout: 15000 },
    );
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector(".pdfv-page-canvas");
        if (!canvas || canvas.width < 10 || canvas.height < 10) return false;
        const ctx = canvas.getContext("2d");
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) return true;
        return false;
      },
      null,
      { timeout: 15000 },
    );
    assert.equal(await page.locator(".pdfv-page").count(), 2, "2 PDF pages rendered as slots");

    await page.locator('.pdfv-btn[data-pdf-action="next"]').click();
    await page.waitForFunction(
      () => document.querySelector(".pdfv-page-indicator")?.textContent.trim() === "Page 2 / 2",
      null,
      { timeout: 4000 },
    );
    const zoomBefore = (await page.locator(".pdfv-zoom-readout").innerText()).trim();
    await page.locator('.pdfv-btn[data-pdf-action="zoom-in"]').click();
    await page.waitForFunction(
      (before) => document.querySelector(".pdfv-zoom-readout")?.textContent.trim() !== before,
      zoomBefore,
      { timeout: 4000 },
    );
    const thumbsBtn = page.locator('.pdfv-btn[data-pdf-action="thumbnails"]');
    const sidebarVisible = await page.locator(".pdfv-sidebar").isVisible();
    if (sidebarVisible) {
      await thumbsBtn.click();
      await page.locator(".pdfv-sidebar").waitFor({ state: "hidden", timeout: 3000 });
    }
    await thumbsBtn.click();
    await page.locator(".pdfv-sidebar").waitFor({ state: "visible", timeout: 3000 });
    assert.equal(await page.locator(".pdfv-thumb").count(), 2, "thumbnail buttons for both pages");
    await page.waitForFunction(
      () => {
        const c = document.querySelector(".pdfv-thumb-canvas");
        return c && c.width > 1 && c.height > 1;
      },
      null,
      { timeout: 10000 },
    );
    await page.keyboard.press("Escape");
    await page.locator("#player").waitFor({ state: "hidden", timeout: 4000 });
    await page.locator("#app").waitFor({ state: "visible", timeout: 4000 });
    console.log("  [ok] UI PDF viewer: 2 pages painted, page indicator, next/zoom, thumbnails toggle, Escape closes");

    // --- B12. Idle auto-lock ---
    await post("/api/preferences", { theaterIdleLockMin: 15 });
    await page.reload();
    await page.locator("#app").waitFor({ state: "visible", timeout: 12000 });
    await page.locator("#boot").waitFor({ state: "detached", timeout: 6000 });
    const ckBefore = (await context.cookies(tOrigin)).find((c) => c.name === "firn_theater");
    assert.ok(ckBefore?.value, "browser holds theater session cookie before idle lock");
    await page.evaluate(() => {
      const real = Date.now;
      window.__realDateNow = real;
      Date.now = () => real() + 16 * 60 * 1000;
    });
    await page.locator("#gate").waitFor({ state: "visible", timeout: 22000 });
    assert.equal(await page.locator("#app").isVisible(), false, "idle lock hides the app");
    assert.match(await page.locator("#gate").innerText(), /firn theater/i);
    const sessAfterLock = await (
      await fetch(tOrigin + "/api/session", { headers: { Cookie: `firn_theater=${ckBefore.value}` } })
    ).json();
    assert.equal(sessAfterLock.authenticated, false, "idle lock logged the session out server-side");
    // Reload resets Date.now; log back in via PIN.
    await page.goto(`${tOrigin}/?pin=${pin}`);
    await page.locator("#app").waitFor({ state: "visible", timeout: 12000 });
    await page.waitForFunction(
      () => {
        const loading = document.querySelector("#loading");
        const board = document.querySelector("#board");
        return loading?.hidden && board && !board.hidden;
      },
      null,
      { timeout: 12000 },
    );
    console.log("  [ok] UI idle auto-lock: locks after 15 min idle, server session logged out, PIN re-login works");

    // --- B13. Service worker + offline shell ---
    const swPage = await context.newPage();
    trackPage(swPage, "sw");
    await swPage.goto(tOrigin + "/");
    await swPage.locator("#app").waitFor({ state: "visible", timeout: 12000 });
    const swInfo = await swPage.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return { supported: false };
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((r) => setTimeout(() => r(null), 12000)),
      ]);
      return { supported: true, registered: Boolean(reg), scope: reg?.scope || null };
    });
    assert.ok(swInfo.supported, "service worker supported on 127.0.0.1");
    assert.ok(swInfo.registered, "navigator.serviceWorker.ready resolved");
    const cacheKeys = await swPage.evaluate(() => caches.keys());
    assert.ok(cacheKeys.some((k) => k.startsWith("firn-theater-")), `firn-theater- cache present (got ${cacheKeys.join(",")})`);
    await swPage.reload();
    await swPage.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 12000 });
    await swPage.locator("#app").waitFor({ state: "visible", timeout: 12000 });
    const cacheKeysAfter = await swPage.evaluate(() => caches.keys());
    assert.ok(cacheKeysAfter.some((k) => k.startsWith("firn-theater-")), "cache keys survive reload");

    await context.setOffline(true);
    let shellOk = false;
    try {
      await swPage.reload({ waitUntil: "domcontentloaded" });
      await swPage.waitForFunction(
        () => {
          const a = document.querySelector("#app");
          const g = document.querySelector("#gate");
          return (a && !a.hidden) || (g && !g.hidden);
        },
        null,
        { timeout: 12000 },
      );
      const bodyText = await swPage.locator("body").innerText();
      shellOk = /Firn Theater/i.test(bodyText) || (await swPage.title()).includes("Firn Theater");
    } catch {
      shellOk = false;
    } finally {
      await context.setOffline(false);
    }
    await swPage.reload();
    await swPage.waitForFunction(
      () => {
        const a = document.querySelector("#app");
        const g = document.querySelector("#gate");
        return (a && !a.hidden) || (g && !g.hidden);
      },
      null,
      { timeout: 15000 },
    );
    assert.ok(shellOk, "offline reload renders cached Firn Theater shell instead of browser error page");
    console.log("  [ok] UI service worker: registered, firn-theater- cache, controller after reload, offline shell");
    await swPage.close();

    // --- B14. Desk UI extras (Settings QR, custom auto-lock select, sessions revoke) ---
    const extraCookie = await tLogin(uaIphone);
    const deskPage = await context.newPage();
    trackPage(deskPage, "desk");
    await deskPage.goto(appOrigin);
    await deskPage.getByRole("button", { name: "Settings" }).waitFor({ timeout: 15000 });
    await deskPage.locator("#boot").waitFor({ state: "detached", timeout: 6000 });
    assert.equal(await deskPage.locator("#boot").count(), 0, "desk #boot removed after load");
    await deskPage.getByRole("button", { name: "Settings" }).click();
    await deskPage.locator(".side-drawer").waitFor({ state: "visible", timeout: 5000 });
    const theaterSettings = deskPage.locator(".theater-settings");
    await theaterSettings.scrollIntoViewIfNeeded();
    await theaterSettings.waitFor({ state: "visible", timeout: 5000 });

    const qrImg = theaterSettings.locator(".theater-qr-img");
    await qrImg.waitFor({ state: "visible", timeout: 6000 });
    assert.match((await qrImg.getAttribute("src")) || "", /\/api\/theater\/qr\.svg/);
    await deskPage.waitForFunction(
      () => {
        const img = document.querySelector(".theater-qr-img");
        return img && img.complete && img.naturalWidth > 0;
      },
      null,
      { timeout: 10000 },
    );

    // Custom FirnSelect auto-lock control (no native <select> in Settings).
    assert.equal(await theaterSettings.locator("select").count(), 0, "no native <select> in theater settings");
    const idleWrap = theaterSettings.locator(".theater-idle-row .theater-idle-select");
    await idleWrap.waitFor({ state: "visible", timeout: 4000 });
    const idleTrigger = idleWrap.locator('button[aria-label="Auto-lock when idle"]');
    await idleTrigger.waitFor({ state: "visible", timeout: 4000 });
    assert.match((await idleTrigger.innerText()).trim(), /15 min/, "auto-lock trigger reflects current 15 min");
    await idleTrigger.click();
    await idleWrap.locator('[role="listbox"]').waitFor({ state: "visible", timeout: 3000 });
    const idleOptions = (await idleWrap.locator('[role="option"]').allInnerTexts()).map((t) => t.trim());
    assert.deepEqual(idleOptions, ["Off", "15 min", "30 min", "60 min"], "auto-lock options");
    await idleWrap.locator('[role="option"]').filter({ hasText: /^60 min$/ }).click();
    await idleWrap.locator('[role="listbox"]').waitFor({ state: "hidden", timeout: 3000 });
    await delay(1000);
    const afterIdle = await (await fetch(appOrigin + "/api/state")).json();
    assert.equal(afterIdle.preferences.theaterIdleLockMin, 60, "auto-lock 60 min persisted");
    assert.match((await idleTrigger.innerText()).trim(), /60 min/);
    // Restore 30 min default through the same control.
    await idleTrigger.click();
    await idleWrap.locator('[role="listbox"]').waitFor({ state: "visible", timeout: 3000 });
    await idleWrap.locator('[role="option"]').filter({ hasText: /^30 min$/ }).click();
    await delay(1000);
    const restoredIdle = await (await fetch(appOrigin + "/api/state")).json();
    assert.equal(restoredIdle.preferences.theaterIdleLockMin, 30, "auto-lock restored to 30 min");

    // Sessions list + revoke a different device.
    const stateBefore = await (await fetch(appOrigin + "/api/state")).json();
    assert.ok(stateBefore.theater?.sessions?.length >= 2, "two sessions before desk revoke");
    const extraRec = stateBefore.theater.sessions.find((s) => /iPhone/.test(s.device));
    assert.ok(extraRec, "iPhone session present in state");
    const sessionsBox = theaterSettings.locator(".theater-sessions");
    await sessionsBox.scrollIntoViewIfNeeded();
    await sessionsBox.locator(".theater-session-item").first().waitFor({ state: "visible", timeout: 6000 });
    await deskPage.waitForFunction(
      () => document.querySelectorAll(".theater-session-item").length >= 2,
      null,
      { timeout: 6000 },
    );
    const iphoneRow = sessionsBox.locator(".theater-session-item", { hasText: "iPhone" });
    await iphoneRow.waitFor({ state: "visible", timeout: 4000 });
    const revokeBtn = iphoneRow.locator(".theater-session-revoke");
    await revokeBtn.waitFor({ state: "visible", timeout: 3000 });
    const beforeIds = stateBefore.theater.sessions.map((s) => s.id);
    await revokeBtn.click();
    let stateAfter = stateBefore;
    const revokeDeadline = Date.now() + 6000;
    while (Date.now() < revokeDeadline) {
      stateAfter = await (await fetch(appOrigin + "/api/state")).json();
      if (!stateAfter.theater.sessions.some((s) => s.id === extraRec.id)) break;
      await delay(200);
    }
    assert.ok(!stateAfter.theater.sessions.some((s) => s.id === extraRec.id), "revoked session removed from /api/state");
    assert.equal(stateAfter.theater.sessions.length, beforeIds.length - 1, "session count decreased by one");
    await iphoneRow.waitFor({ state: "detached", timeout: 5000 });
    const revokedRoots = await fetch(tOrigin + "/api/roots", { headers: { Cookie: extraCookie } });
    assert.equal(revokedRoots.status, 401, "revoked device cookie gets 401");
    const browserCk = (await context.cookies(tOrigin)).find((c) => c.name === "firn_theater");
    assert.ok(browserCk?.value, "browser session cookie still present");
    const keptRoots = await fetch(tOrigin + "/api/roots", {
      headers: { Cookie: `firn_theater=${browserCk.value}` },
    });
    assert.equal(keptRoots.status, 200, "other session still authorized");
    await deskPage.close();
    console.log("  [ok] desk UI: #boot gone, Settings QR loaded, custom auto-lock select persists 60/restores 30, session revoke works");

    const realErrors = pageErrors.filter((e) => !/Failed to load resource/.test(e));
    assert.deepEqual(realErrors, [], `Zero runtime page errors (got ${JSON.stringify(realErrors)})`);
    console.log("PASS: Firn Theater pro verification — PWA, ZIP, probing, search/smart, pagination, sessions, player, PDF, idle-lock, SW & desk UI verified!");
  } finally {
    await context.close();
  }
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
}
