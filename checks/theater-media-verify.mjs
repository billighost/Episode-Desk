// Firn Theater — media, subtitles & player-extras end-to-end verification.
//
// Covers:
//   A. API: subtitle explorer grouping/labels/auth, /api/image native/SVG/CSP/
//      TIFF conversion/cache/422, audio conversion + broad-format classification
//      + Range, 10-bit H.264 probe/transcode, MKV remux.
//   B. Browser UI (Playwright): episode ordering vs browse sort, thin custom
//      scrollbars, CC background chips, "Add subtitle…" from Episode Desk
//      (folder explorer, filter, persistence across episodes), add subtitle from
//      device (+ unsupported file), custom volume slider, image viewer controls
//      (zoom/rotate/fit/pan/double-click/slideshow/gallery/TIFF conversion),
//      audio/music-mode conversion + seek + next track + corrupt-file error.
//
// Runs against temporary fixtures + local servers only.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";

const candidates = [
  process.env.BRAVE_PATH,
  path.join(process.env.ProgramFiles || "C:/Program Files", "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)", "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
  path.join(process.env.ProgramFiles || "C:/Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
].filter(Boolean);
const executablePath = candidates.find((p) => existsSync(p));
assert.ok(executablePath, "Could not locate a Chromium browser for UI verification.");

const FFMPEG_BIN = process.env.FFMPEG_PATH || "ffmpeg";
function ffmpeg(args) {
  try {
    execFileSync(FFMPEG_BIN, ["-y", "-nostdin", "-hide_banner", "-loglevel", "error", ...args], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 120000,
    });
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr) : "";
    throw new Error(`ffmpeg failed (${args.join(" ")}): ${stderr || err?.message || err}`);
  }
}
function tryFfmpeg(args) {
  try {
    ffmpeg(args);
    return true;
  } catch {
    return false;
  }
}
function hasFfmpeg() {
  try {
    execFileSync(FFMPEG_BIN, ["-version"], { stdio: "ignore", timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}
const FFMPEG = hasFfmpeg();
assert.ok(FFMPEG, "ffmpeg is required for theater media verification");

const sampleMp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(2048, 0x42),
]);

const root = await mkdtemp(path.join(os.tmpdir(), "firn-theater-media-"));
const stateDir = path.join(root, "state");
const libDir = path.join(root, "library");
const fixturesDir = path.join(root, "fixtures");
const profileDir = path.join(root, "profile");
await mkdir(stateDir, { recursive: true });
await mkdir(libDir, { recursive: true });
await mkdir(fixturesDir, { recursive: true });

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
console.log("  [..] generating media fixtures with ffmpeg…");

// One short real video reused for episode ordering / cue tests.
const episodeMp4 = path.join(fixturesDir, "episode.mp4");
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10:duration=20",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  "-movflags", "+faststart", episodeMp4,
]);

// Shows: subtitle explorer grouping + nested season folder.
await mkdir(path.join(libDir, "Shows", "Season 2"), { recursive: true });
await copyFile(episodeMp4, path.join(libDir, "Shows", "Show One.mp4"));
await writeFile(path.join(libDir, "Shows", "Show One.es.srt"), "1\n00:00:00,000 --> 00:00:02,000\nHola.\n\n");
await writeFile(path.join(libDir, "Shows", "Show One.en.vtt"), "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello.\n");
await writeFile(path.join(libDir, "Shows", "Show One.srt"), "1\n00:00:00,000 --> 00:00:02,000\nSubtitles.\n\n");
await writeFile(path.join(libDir, "Shows", "Show One.txt"), "not a subtitle");
await copyFile(episodeMp4, path.join(libDir, "Shows", "Season 2", "Show One E02.mp4"));
await writeFile(path.join(libDir, "Shows", "Season 2", "Show One E02.fr.srt"), "1\n00:00:00,000 --> 00:00:02,000\nBonjour.\n\n");

// Images: native PNG, SVG, TIFF conversion, corrupted TIFF/HEIC.
await mkdir(path.join(libDir, "Images"), { recursive: true });
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=64x48:duration=1", "-frames:v", "1", path.join(libDir, "Images", "photo.png")]);
await writeFile(
  path.join(libDir, "Images", "wave.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>alert(1)</script><rect width="16" height="16" fill="teal"/></svg>',
);
let TIFF_OK = false;
try {
  ffmpeg(["-f", "lavfi", "-i", "testsrc=size=64x48:duration=1", "-frames:v", "1", path.join(libDir, "Images", "scan.tiff")]);
  TIFF_OK = true;
} catch {
  TIFF_OK = false;
}
await writeFile(path.join(libDir, "Images", "broken.tiff"), randomBytes(1024));
await writeFile(path.join(libDir, "Images", "broken.heic"), randomBytes(1024));

// Audio + broad-format classification.
await mkdir(path.join(libDir, "Audio"), { recursive: true });
const songMp3 = path.join(libDir, "Audio", "song.mp3");
ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:a", "libmp3lame", "-b:a", "64k", songMp3]);
const trackWma = path.join(libDir, "Audio", "track.wma");
ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a", "wmav2", "-b:a", "64k", trackWma]);
let AIFF_OK = false;
try {
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=2", path.join(libDir, "Audio", "tone.aiff")]);
  AIFF_OK = true;
} catch {
  AIFF_OK = false;
}
await writeFile(path.join(libDir, "Audio", "broken.wma"), randomBytes(1024));

await mkdir(path.join(libDir, "Formats"), { recursive: true });
await writeFile(path.join(libDir, "Formats", "clip.mpv"), sampleMp4);
await writeFile(path.join(libDir, "Formats", "clip.h264"), sampleMp4);

// Probe: MKV remux + 10-bit H.264.
await mkdir(path.join(libDir, "Probe"), { recursive: true });
ffmpeg([
  "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=3",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
  "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "64k", "-shortest", path.join(libDir, "Probe", "remux.mkv"),
]);
let TENBIT_OK = false;
try {
  ffmpeg([
    "-f", "lavfi", "-i", "testsrc=size=64x48:rate=10:duration=2",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
    path.join(libDir, "Probe", "tenbit.mkv"),
  ]);
  TENBIT_OK = true;
} catch {
  TENBIT_OK = false;
}

// Episode ordering + CC + subtitle-picker.
const episodeSortDir = path.join(libDir, "Episode Sort");
await mkdir(path.join(episodeSortDir, "Extras"), { recursive: true });
for (const n of [81, 82, 83]) {
  await copyFile(episodeMp4, path.join(episodeSortDir, `Show - Episode ${n}.mp4`));
}
await writeFile(
  path.join(episodeSortDir, "Show - Episode 81.srt"),
  "1\n00:00:00,000 --> 00:00:08,000\nDefault sidecar cue\n\n",
);
await writeFile(
  path.join(episodeSortDir, "Extras", "english.vtt"),
  "WEBVTT\n\n00:00:00.000 --> 00:00:08.000\nExtra subtitle\n",
);

// Image gallery + TIFF folder.
await mkdir(path.join(libDir, "Gallery Test"), { recursive: true });
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=320x180:duration=1", "-frames:v", "1", path.join(libDir, "Gallery Test", "01-first.png")]);
ffmpeg(["-f", "lavfi", "-i", "testsrc=size=320x240:duration=1", "-frames:v", "1", path.join(libDir, "Gallery Test", "02-second.png")]);
if (TIFF_OK) {
  await mkdir(path.join(libDir, "Tiff Test"), { recursive: true });
  await copyFile(path.join(libDir, "Images", "scan.tiff"), path.join(libDir, "Tiff Test", "flat.tiff"));
}

// Music mode: converted WMA, native MP3, corrupt WMA.
await mkdir(path.join(libDir, "Music Test"), { recursive: true });
await copyFile(trackWma, path.join(libDir, "Music Test", "01-track.wma"));
await copyFile(songMp3, path.join(libDir, "Music Test", "02-song.mp3"));
await writeFile(path.join(libDir, "Music Test", "03-bad.wma"), randomBytes(1024));

// Device subtitle fixture.
const deviceSrt = path.join(fixturesDir, "device-sub.srt");
await writeFile(deviceSrt, "1\n00:00:00,000 --> 00:00:08,000\nFrom my device\n\n");
const deviceTxt = path.join(fixturesDir, "not-a-subtitle.txt");
await writeFile(deviceTxt, "just some text");

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------
const appPort = 4394;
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

let tOrigin;
let pin;
let cookie = "";
const failures = [];
const pageErrors = [];

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}
async function tFetch(route, opts = {}) {
  const { timeout = 30000, ...rest } = opts;
  return fetch(tOrigin + route, { ...rest, signal: AbortSignal.timeout(timeout) });
}
function apiGet(route, opts = {}) {
  const headers = { Cookie: cookie, ...(opts.headers || {}) };
  return tFetch(route, { ...opts, headers });
}
async function loginApi() {
  const res = await fetch(tOrigin + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin }),
  });
  assert.equal(res.status, 200, "theater login succeeds");
  return cookieFrom(res);
}

try {
  // =========================================================================
  // A. API TESTS
  // =========================================================================
  await post("/api/preferences", {
    theaterFolders: [],
    theaterAll: false,
    theaterPort: 4395,
    theaterIdleLockMin: 30,
  });
  const onRes = await post("/api/theater/toggle", { enable: true });
  assert.equal(onRes.status, 200, "theater toggles on");
  const theater = (await onRes.json()).theater;
  assert.equal(theater?.active, true);
  pin = theater.pin;
  assert.match(pin, /^\d{4}$/);
  const tPort = new URL(theater.url).port;
  tOrigin = `http://127.0.0.1:${tPort}`;
  cookie = await loginApi();

  // --- A1. /api/subtitles explorer ---
  {
    const showRel = encodeURIComponent("Shows/Show One.mp4");
    const unauth = await tFetch(`/api/subtitles?root=lib&rel=${showRel}`);
    assert.equal(unauth.status, 401, "subtitles API requires auth");
    const missing = await apiGet(`/api/subtitles?root=nope&rel=${showRel}`);
    assert.equal(missing.status, 404, "unknown root -> 404");

    const res = await apiGet(`/api/subtitles?root=lib&rel=${showRel}`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.currentFolder, "Shows", "currentFolder is the video's folder");
    assert.ok(Array.isArray(data.folders) && data.folders.length >= 2, "folders grouped");
    const current = data.folders[0];
    assert.equal(current.rel, "Shows", "current folder listed first");
    assert.equal(current.label, "Shows");
    assert.ok(Array.isArray(current.subtitles));
    assert.deepEqual(
      current.subtitles.map((s) => s.name).sort(),
      ["Show One.en.vtt", "Show One.es.srt", "Show One.srt"],
      "only .srt/.vtt files grouped in current folder",
    );
    const byName = Object.fromEntries(current.subtitles.map((s) => [s.name, s]));
    assert.equal(byName["Show One.es.srt"].lang, "es");
    assert.equal(byName["Show One.es.srt"].label, "Español");
    assert.equal(byName["Show One.en.vtt"].lang, "en");
    assert.equal(byName["Show One.en.vtt"].label, "English");
    assert.equal(byName["Show One.srt"].lang, "und");
    assert.equal(byName["Show One.srt"].label, "Subtitles");
    for (const s of current.subtitles) {
      assert.equal(typeof s.rel, "string");
      assert.equal(typeof s.size, "number");
      assert.equal(typeof s.mtime, "number");
      assert.ok(s.ext === ".srt" || s.ext === ".vtt");
    }
    const nested = data.folders.find((f) => f.rel === "Shows/Season 2");
    assert.ok(nested, "nested season folder included");
    assert.equal(nested.label, "Season 2");
    assert.equal(nested.subtitles.length, 1);
    assert.equal(nested.subtitles[0].name, "Show One E02.fr.srt");
    assert.equal(nested.subtitles[0].label, "Français");

    const nestedRes = await apiGet(
      `/api/subtitles?root=lib&rel=${encodeURIComponent("Shows/Season 2/Show One E02.mp4")}`,
    );
    assert.equal(nestedRes.status, 200);
    const nestedData = await nestedRes.json();
    assert.equal(nestedData.currentFolder, "Shows/Season 2");
    assert.equal(nestedData.folders[0].rel, "Shows/Season 2", "nested season current folder first");
    assert.equal(nestedData.folders[0].subtitles[0].name, "Show One E02.fr.srt");
    console.log("  [ok] A1 /api/subtitles: grouped folders, current first, language labels, nested season, auth + 404");
  }

  // --- A2. /api/image native / SVG / TIFF / corrupt ---
  {
    const pngRel = encodeURIComponent("Images/photo.png");
    const pngRes = await apiGet(`/api/image?root=lib&rel=${pngRel}`);
    assert.equal(pngRes.status, 200);
    assert.match(pngRes.headers.get("content-type") || "", /^image\/png/);
    const pngBytes = Buffer.from(await pngRes.arrayBuffer());
    const srcPng = await readFile(path.join(libDir, "Images", "photo.png"));
    assert.ok(pngBytes.equals(srcPng), "native PNG served byte-for-byte");

    const svgRes = await apiGet(`/api/image?root=lib&rel=${encodeURIComponent("Images/wave.svg")}`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-type") || "", /^image\/svg\+xml/);
    const svgCsp = svgRes.headers.get("content-security-policy") || "";
    assert.match(svgCsp, /sandbox/, "SVG served with sandbox CSP");
    assert.match(await svgRes.text(), /<svg/);

    const nonImage = await apiGet(`/api/image?root=lib&rel=${encodeURIComponent("Formats/clip.mpv")}`);
    assert.equal(nonImage.status, 400, "non-image -> 400");

    if (TIFF_OK) {
      const tiffRel = encodeURIComponent("Images/scan.tiff");
      const first = await apiGet(`/api/image?root=lib&rel=${tiffRel}`);
      assert.equal(first.status, 200, "TIFF converted");
      assert.equal(first.headers.get("content-type"), "image/jpeg");
      const b1 = Buffer.from(await first.arrayBuffer());
      assert.ok(b1.length > 100 && b1[0] === 0xff && b1[1] === 0xd8, "converted TIFF is JPEG");
      const second = await apiGet(`/api/image?root=lib&rel=${tiffRel}`);
      assert.equal(second.status, 200);
      assert.equal(second.headers.get("content-type"), "image/jpeg");
      const b2 = Buffer.from(await second.arrayBuffer());
      assert.ok(b1.equals(b2), "second TIFF request served from cache with identical bytes");
    } else {
      console.log("  [skip] ffmpeg TIFF encode unavailable; TIFF /api/image check skipped");
    }

    for (const badName of ["broken.tiff", "broken.heic"]) {
      const bad = await apiGet(`/api/image?root=lib&rel=${encodeURIComponent(`Images/${badName}`)}`);
      assert.equal(bad.status, 422, `${badName} -> 422`);
      assert.match(bad.headers.get("content-type") || "", /json/);
      const body = await bad.json();
      assert.equal(body.code, "IMAGE_CONVERT_FAILED", `${badName} error code`);
      assert.ok(typeof body.error === "string" && body.error.length > 5, `${badName} error message`);
    }
    console.log(`  [ok] A2 /api/image: PNG passthrough, SVG sandbox CSP, non-image 400, TIFF→JPEG cached, corrupt 422${TIFF_OK ? "" : " (TIFF skipped)"}`);
  }

  // --- A3. Audio + broad formats ---
  {
    const audioList = await (
      await apiGet(`/api/browse?root=lib&rel=${encodeURIComponent("Audio")}`)
    ).json();
    const audioByName = Object.fromEntries(audioList.entries.map((e) => [e.name, e]));
    assert.equal(audioByName["song.mp3"].kind, "audio");
    assert.equal(audioByName["song.mp3"].native, true, "mp3 marked native");
    assert.equal(audioByName["track.wma"].kind, "audio");
    assert.equal(audioByName["track.wma"].native, false, "wma marked non-native");
    assert.equal(audioByName["broken.wma"].kind, "audio");
    assert.equal(audioByName["broken.wma"].native, false);
    if (AIFF_OK) {
      assert.equal(audioByName["tone.aiff"].kind, "audio");
      assert.equal(audioByName["tone.aiff"].native, false, "aiff marked non-native");
    }
    const fmtList = await (
      await apiGet(`/api/browse?root=lib&rel=${encodeURIComponent("Formats")}`)
    ).json();
    const fmtByName = Object.fromEntries(fmtList.entries.map((e) => [e.name, e]));
    for (const name of ["clip.mpv", "clip.h264"]) {
      assert.equal(fmtByName[name].kind, "video", `${name} classified as video`);
      assert.equal(fmtByName[name].native, false, `${name} marked non-native`);
    }

    const wmaRel = encodeURIComponent("Audio/track.wma");
    const infoRes = await apiGet(`/api/info?root=lib&rel=${wmaRel}`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.kind, "audio");
    assert.equal(info.hasFfmpeg, true);
    assert.equal(info.audioCodec, "wmav2");
    assert.ok(info.duration > 1, `wma duration probed (got ${info.duration})`);
    assert.equal(info.width, null);

    const conv = await apiGet(`/api/stream?root=lib&rel=${wmaRel}&convert=1`, { timeout: 30000 });
    assert.equal(conv.status, 200, "wma convert stream 200");
    assert.equal(conv.headers.get("content-type"), "audio/mp4");
    const convBuf = Buffer.from(await conv.arrayBuffer());
    assert.ok(convBuf.length > 500 && convBuf.includes(Buffer.from("ftyp")), "wma convert yields MP4 (ftyp)");

    const convT = await apiGet(`/api/stream?root=lib&rel=${wmaRel}&convert=1&t=1`, { timeout: 30000 });
    assert.equal(convT.status, 200, "wma convert with t=1 -> 200");
    assert.equal(convT.headers.get("content-type"), "audio/mp4");
    const convTBuf = Buffer.from(await convT.arrayBuffer());
    assert.ok(convTBuf.length > 200 && convTBuf.includes(Buffer.from("ftyp")), "seeked wma convert yields MP4");

    const headRes = await apiGet(`/api/stream?root=lib&rel=${wmaRel}&convert=1`, { method: "HEAD" });
    assert.equal(headRes.status, 200, "wma convert HEAD 200");
    assert.equal(headRes.headers.get("content-type"), "audio/mp4");
    assert.equal((await headRes.arrayBuffer()).byteLength, 0, "HEAD body empty");

    const badStream = await apiGet(
      `/api/stream?root=lib&rel=${encodeURIComponent("Audio/broken.wma")}&convert=1`,
      { timeout: 30000 },
    );
    assert.equal(badStream.status, 422, "corrupt wma -> 422");
    assert.match(badStream.headers.get("content-type") || "", /json/);
    const badBody = await badStream.json();
    assert.equal(badBody.code, "CONVERT_FAILED");
    assert.ok(typeof badBody.error === "string" && badBody.error.length > 10);

    const mp3Path = path.join(libDir, "Audio", "song.mp3");
    const mp3Src = await readFile(mp3Path);
    const range = await apiGet(`/api/stream?root=lib&rel=${encodeURIComponent("Audio/song.mp3")}`, {
      headers: { Range: "bytes=0-99" },
    });
    assert.equal(range.status, 206, "mp3 Range -> 206");
    assert.equal(range.headers.get("content-range"), `bytes 0-99/${mp3Src.length}`);
    assert.match(range.headers.get("content-type") || "", /^audio\/mpeg/);
    const rangeBuf = Buffer.from(await range.arrayBuffer());
    assert.equal(rangeBuf.length, 100);
    assert.ok(rangeBuf.equals(mp3Src.subarray(0, 100)), "mp3 range bytes match source");

    if (AIFF_OK) {
      const aiffConv = await apiGet(
        `/api/stream?root=lib&rel=${encodeURIComponent("Audio/tone.aiff")}&convert=1`,
        { timeout: 30000 },
      );
      assert.equal(aiffConv.status, 200, "aiff convert 200");
      assert.equal(aiffConv.headers.get("content-type"), "audio/mp4");
      const aiffBuf = Buffer.from(await aiffConv.arrayBuffer());
      assert.ok(aiffBuf.includes(Buffer.from("ftyp")), "aiff convert yields MP4");
    }
    console.log(`  [ok] A3 audio: classification (mp3 native, wma/aiff native:false, .mpv/.h264 video), wma info + convert/t/HEAD, corrupt 422, mp3 Range 206${AIFF_OK ? ", aiff convert" : ""}`);
  }

  // --- A4. 10-bit H.264 ---
  if (TENBIT_OK) {
    const tenRel = encodeURIComponent("Probe/tenbit.mkv");
    const infoRes = await apiGet(`/api/info?root=lib&rel=${tenRel}`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.videoCodec, "h264");
    assert.equal(info.videoCopy, false, "10-bit H.264 flagged not copy-safe");
    if (!info.pixFmt || !String(info.pixFmt).toLowerCase().includes("10")) {
      const message =
        `/api/info does not expose pixFmt for 10-bit H.264: expected videoCopy:false and pixFmt containing "10" ` +
        `(e.g. "yuv420p10le"), got videoCopy=${JSON.stringify(info.videoCopy)} pixFmt=${JSON.stringify(info.pixFmt)}`;
      failures.push(message);
      console.log(`  [FAIL] ${message}`);
    } else {
      assert.match(String(info.pixFmt).toLowerCase(), /10/);
    }

    const conv = await apiGet(`/api/stream?root=lib&rel=${tenRel}&convert=1`, { timeout: 60000 });
    assert.equal(conv.status, 200, "10-bit convert stream 200");
    assert.equal(conv.headers.get("content-type"), "video/mp4");
    const convBuf = Buffer.from(await conv.arrayBuffer());
    assert.ok(convBuf.length > 500 && convBuf.includes(Buffer.from("ftyp")), "10-bit convert yields MP4 (ftyp)");
    const outPath = path.join(root, "tenbit-out.mp4");
    await writeFile(outPath, convBuf);
    let probeOut = "";
    try {
      execFileSync(FFMPEG_BIN, ["-hide_banner", "-i", outPath], {
        stdio: ["ignore", "ignore", "pipe"],
        timeout: 10000,
      });
    } catch (err) {
      probeOut = err?.stderr ? String(err.stderr) : "";
    }
    assert.match(probeOut, /Video:\s*h264/i, "converted 10-bit source is H.264");
    assert.match(probeOut, /yuv420p(?!10)/, "converted 10-bit source re-encoded to 8-bit yuv420p");
    console.log("  [ok] A4 10-bit H.264: videoCopy:false + convert=1 yields 8-bit H.264 MP4");
  } else {
    console.log("  [skip] ffmpeg libx264 10-bit encode unavailable; A4 skipped");
  }

  // --- A5. Existing MKV remux/transcode ---
  {
    const conv = await apiGet(`/api/stream?root=lib&rel=${encodeURIComponent("Probe/remux.mkv")}&convert=1`, {
      timeout: 30000,
    });
    assert.equal(conv.status, 200, "mkv convert 200");
    assert.equal(conv.headers.get("content-type"), "video/mp4");
    const buf = Buffer.from(await conv.arrayBuffer());
    assert.ok(buf.length > 500 && buf.includes(Buffer.from("ftyp")), "mkv remux yields MP4 (ftyp)");
    console.log("  [ok] A5 MKV H.264/AAC remux -> video/mp4 (ftyp)");
  }

  // =========================================================================
  // B. BROWSER UI TESTS
  // =========================================================================
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: true,
    viewport: { width: 1100, height: 820 },
    acceptDownloads: true,
  });

  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(`theater: ${String(e)}`));
    page.on("console", (m) => {
      if (m.type() === "error") pageErrors.push(`theater console: ${m.text()}`);
    });

    const fileTile = (name) => page.locator(`.file-tile[aria-label="${name}"]`);

    async function wakePlayer() {
      for (let attempt = 0; attempt < 4; attempt += 1) {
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
      throw new Error("wakePlayer: #player-ui never became visible");
    }

    async function closePlayer() {
      if (!(await page.locator("#player").isVisible())) return;
      // For video/audio the title bar fades with the overlay; wake it first.
      const barInteractive = await page
        .locator("#player")
        .evaluate((el) => (!el.classList.contains("kind-video") && !el.classList.contains("kind-audio")) || el.classList.contains("ui-visible"))
        .catch(() => true);
      if (!barInteractive) {
        await wakePlayer();
      }
      await page.locator("#player-back").click();
      await page.waitForFunction(
        () => {
          const p = document.querySelector("#player");
          const a = document.querySelector("#app");
          return p && p.hidden && a && !a.hidden;
        },
        null,
        { timeout: 6000 },
      );
    }

    async function waitVideoReady({ playing = false } = {}) {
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
        if (await page.locator("#player-video").evaluate((v) => v.paused)) {
          await wakePlayer();
          await page.locator("#ov-play").click();
        }
        await page.waitForFunction(() => !document.querySelector("#player-video")?.paused, null, {
          timeout: 8000,
        });
      }
    }

    async function goHome() {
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

    async function openFolder(name) {
      const tile = page.locator(`.folder-tile[aria-label="Folder ${name}"]`).first();
      await tile.waitFor({ state: "visible", timeout: 8000 });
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

    async function pauseVideoAt(t = 1) {
      await page.evaluate((target) => {
        const v = document.querySelector("#player-video");
        if (!v) return;
        v.pause();
        const dur = Number.isFinite(v.duration) ? v.duration : 0;
        const at = dur > target + 1 ? target : Math.max(0, Math.min(target, dur / 2));
        if (Math.abs(v.currentTime - at) > 0.35) {
          try {
            v.currentTime = at;
          } catch {}
        }
      }, t);
      await delay(150);
    }

    async function waitCueText(expected) {
      await page.waitForFunction(
        (text) => {
          const el = document.querySelector("#cue-overlay");
          if (!el || el.hidden) return false;
          return [...el.querySelectorAll(".cue-line")].some((n) => (n.textContent || "").includes(text));
        },
        expected,
        { timeout: 10000 },
      );
      await page.locator("#cue-overlay .cue-line").first().waitFor({ state: "visible", timeout: 4000 });
    }

    async function openCcMenu() {
      await wakePlayer();
      await page.locator("#ov-cc").click();
      await page.locator("#ov-menu").waitFor({ state: "visible", timeout: 4000 });
    }

    async function closeMenuIfOpen() {
      if (await page.locator("#ov-menu").isVisible().catch(() => false)) {
        await page.keyboard.press("Escape");
        await page.locator("#ov-menu").waitFor({ state: "hidden", timeout: 3000 });
      }
    }

    async function menuItems() {
      return page.evaluate(() =>
        [...document.querySelectorAll("#ov-menu .ov-menu-item")].map((el) => ({
          label: (el.querySelector(".ov-menu-label")?.textContent || el.textContent || "").trim(),
          sub: (el.querySelector(".ov-menu-sub")?.textContent || "").trim(),
          checked: el.getAttribute("aria-checked") === "true",
        })),
      );
    }

    async function clickCcChip(label) {
      await page
        .locator("#ov-menu .ov-chip")
        .filter({ hasText: new RegExp(`^${label}$`) })
        .click();
    }

    async function clickVolumeAt(fraction) {
      await wakePlayer();
      const box = await page.locator("#ov-volume").boundingBox();
      assert.ok(box && box.width > 0 && box.height > 0, "volume slider visible");
      await page.mouse.click(box.x + box.width * fraction, box.y + box.height * 0.5);
      await page.waitForFunction(
        (target) => {
          const v = document.querySelector("#player-video");
          return v && Math.abs((v.muted ? 0 : v.volume) - target) <= 0.04;
        },
        fraction,
        { timeout: 3000 },
      );
    }

    await page.goto(`${tOrigin}/?pin=${pin}`, { waitUntil: "domcontentloaded" });
    await page.locator("#app").waitFor({ state: "visible", timeout: 12000 });
    await page.locator("#board .folder-tile").first().waitFor({ state: "visible", timeout: 12000 });

    // --- B6. Episode ordering + drawer + next/prev ---
    await openFolder("Episode Sort");
    await fileTile("Show - Episode 81.mp4").waitFor({ state: "visible", timeout: 8000 });
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 2000 });
    await page.locator("#btn-sort").click();
    await page.waitForFunction(
      () => {
        const names = [...document.querySelectorAll(".file-tile .file-name")].map((n) => (n.textContent || "").trim());
        return names.length === 3 && names[0].includes("83");
      },
      null,
      { timeout: 5000 },
    );
    const descNames = (await page.locator(".file-tile .file-name").allInnerTexts()).map((s) => s.trim());
    assert.deepEqual(
      descNames,
      ["Show - Episode 83.mp4", "Show - Episode 82.mp4", "Show - Episode 81.mp4"],
      "folder files sorted descending after sort toggle",
    );
    await fileTile("Show - Episode 81.mp4").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await waitVideoReady();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 81.mp4",
      null,
      { timeout: 5000 },
    );
    await wakePlayer();
    await page.locator("#player-episodes").click();
    await page.locator("#player-drawer").waitFor({ state: "visible", timeout: 4000 });
    const drawerNames = (await page.locator("#player-drawer .drawer-item .drawer-name").allInnerTexts()).map((s) =>
      s.trim(),
    );
    assert.deepEqual(
      drawerNames,
      ["Show - Episode 81.mp4", "Show - Episode 82.mp4", "Show - Episode 83.mp4"],
      "episodes drawer lists episodes ascending despite descending browse sort",
    );

    // --- B7. Custom thin scrollbar ---
    const cssInfo = await page.evaluate(() => {
      const rootStyle = getComputedStyle(document.documentElement).getPropertyValue("--scroll-thumb").trim();
      const drawerList = document.querySelector("#player-drawer .drawer-list");
      const scrollbarWidth = drawerList ? getComputedStyle(drawerList).scrollbarWidth : null;
      let hasWebkit6 = false;
      const visit = (rules) => {
        for (const rule of rules) {
          try {
            if (rule.cssRules) visit(rule.cssRules);
            if (rule.selectorText && /::-webkit-scrollbar/.test(rule.selectorText)) {
              const w = rule.style?.width || "";
              if (w === "6px" || /width:\s*6px/.test(rule.cssText || "")) hasWebkit6 = true;
            }
          } catch {}
        }
      };
      for (const sheet of document.styleSheets) {
        try {
          visit(sheet.cssRules);
        } catch {}
      }
      return { rootStyle, scrollbarWidth, hasWebkit6 };
    });
    assert.ok(cssInfo.rootStyle.length > 0, "--scroll-thumb custom property is defined");
    assert.equal(cssInfo.scrollbarWidth, "thin", "drawer list scrollbar-width is thin");
    assert.equal(cssInfo.hasWebkit6, true, "stylesheet defines 6px ::-webkit-scrollbar rule");

    await page.locator("#drawer-close").click();
    await page.locator("#player-drawer").waitFor({ state: "hidden", timeout: 3000 });
    await wakePlayer();
    await page.locator("#ov-next").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 82.mp4",
      null,
      { timeout: 5000 },
    );
    await wakePlayer();
    await page.locator("#ov-next").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 83.mp4",
      null,
      { timeout: 5000 },
    );
    await page.waitForFunction(() => document.querySelector("#ov-next")?.disabled === true, null, { timeout: 3000 });
    await wakePlayer();
    await page.locator("#ov-prev").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 82.mp4",
      null,
      { timeout: 5000 },
    );
    await closePlayer();
    // Restore ascending browse sort for the remaining folder tests.
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 2000 });
    await page.locator("#btn-sort").click();
    await page.waitForFunction(
      () => {
        const names = [...document.querySelectorAll(".file-tile .file-name")].map((n) => (n.textContent || "").trim());
        return names.length === 3 && names[0].includes("81");
      },
      null,
      { timeout: 5000 },
    );
    console.log("  [ok] B6-B7 episode ordering (desc browse -> asc player/drawer), next/prev, thin scrollbars + 6px webkit rule");

    // --- B8. CC menu background chips + cue rendering ---
    await fileTile("Show - Episode 81.mp4").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await waitVideoReady();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 81.mp4",
      null,
      { timeout: 5000 },
    );
    await pauseVideoAt(1.5);
    await waitCueText("Default sidecar cue");
    await openCcMenu();
    const ccChips = (await page.locator("#ov-menu .ov-chip").allInnerTexts()).map((t) => t.trim());
    for (const chip of ["Solid", "Dim", "None", "Light"]) {
      assert.ok(ccChips.includes(chip), `CC menu offers background chip ${chip}`);
    }
    await clickCcChip("Light");
    await page.waitForFunction(() => document.querySelector("#player")?.dataset.cueBg === "light", null, {
      timeout: 3000,
    });
    await waitCueText("Default sidecar cue");
    for (const [label, value] of [
      ["Solid", "solid"],
      ["Dim", "dim"],
      ["None", "none"],
      ["Light", "light"],
    ]) {
      if (!(await page.locator("#ov-menu").isVisible())) await openCcMenu();
      await clickCcChip(label);
      await page.waitForFunction((v) => document.querySelector("#player")?.dataset.cueBg === v, value, {
        timeout: 3000,
      });
    }
    console.log("  [ok] B8 CC menu: Solid/Dim/Light/None chips switch data-cue-bg; cue overlay visible");

    // --- B9. Add subtitle from Episode Desk ---
    await writeFile(
      path.join(episodeSortDir, "Show - Episode 81.fr.srt"),
      "1\n00:00:00,000 --> 00:00:08,000\nBonjour le théâtre\n\n",
    );
    await page.locator("#ov-menu .ov-menu-add").click();
    await page.locator("#sub-picker").waitFor({ state: "visible", timeout: 4000 });
    await page.waitForFunction(() => document.querySelectorAll("#sub-folders .sub-folder").length > 0, null, {
      timeout: 10000,
    });
    const folderRows = await page.evaluate(() =>
      [...document.querySelectorAll("#sub-folders .sub-folder")].map((row) => ({
        name: (row.querySelector(".sub-folder-name")?.textContent || "").trim(),
        count: (row.querySelector(".sub-row-count")?.textContent || "").trim(),
        tag: (row.querySelector(".sub-tag")?.textContent || "").trim(),
        active: row.classList.contains("is-active"),
      })),
    );
    assert.ok(folderRows.length >= 2, "subtitle picker lists multiple folders");
    assert.equal(folderRows[0].name, "Episode Sort", "current folder listed first");
    assert.equal(folderRows[0].tag, "This folder", "current folder tagged");
    assert.equal(folderRows[0].count, "2", "current folder subtitle count");
    assert.ok(folderRows[0].active, "current folder selected by default");
    assert.ok(folderRows.some((r) => r.name === "Extras"), "nested Extras folder listed");

    await page.locator("#sub-filter").fill("Extra");
    await page.waitForFunction(
      () => {
        const rows = [...document.querySelectorAll("#sub-folders .sub-folder .sub-folder-name")].map((n) =>
          (n.textContent || "").trim(),
        );
        return rows.length === 1 && rows[0] === "Extras";
      },
      null,
      { timeout: 4000 },
    );
    assert.match((await page.locator("#sub-count").innerText()).trim(), /^1 of \d+$/, "filter narrows count");
    await page.locator("#sub-folders .sub-folder").first().click();
    await page.waitForFunction(
      () => {
        const names = [...document.querySelectorAll("#sub-files .sub-file-name")].map((n) => (n.textContent || "").trim());
        return names.length === 1 && names[0] === "english.vtt";
      },
      null,
      { timeout: 4000 },
    );
    await page.locator("#sub-files .sub-file").first().click();
    await page.locator("#sub-picker").waitFor({ state: "hidden", timeout: 4000 });
    await openCcMenu();
    let items = await menuItems();
    const enItem = items.find((i) => i.label.includes("english.vtt") && i.sub === "Episode Desk");
    assert.ok(enItem, `newly added nested subtitle listed with Episode Desk sub-label: ${JSON.stringify(items)}`);
    assert.equal(enItem.checked, true, "newly added nested subtitle becomes selected");
    await closeMenuIfOpen();
    await waitCueText("Extra subtitle");

    // Add the French sidecar-like subtitle too, from the current folder.
    await openCcMenu();
    await page.locator("#ov-menu .ov-menu-add").click();
    await page.locator("#sub-picker").waitFor({ state: "visible", timeout: 4000 });
    await page.waitForFunction(() => document.querySelectorAll("#sub-folders .sub-folder").length > 0, null, {
      timeout: 10000,
    });
    assert.equal(await page.locator("#sub-filter").inputValue(), "", "picker filter resets when reopened");
    await page
      .locator("#sub-folders .sub-folder")
      .filter({ has: page.locator(".sub-folder-name", { hasText: /^Episode Sort$/ }) })
      .click();
    await page.waitForFunction(
      () => {
        const names = [...document.querySelectorAll("#sub-files .sub-file-name")].map((n) => (n.textContent || "").trim());
        return names.includes("Show - Episode 81.fr.srt");
      },
      null,
      { timeout: 4000 },
    );
    await page.locator("#sub-files .sub-file").filter({ hasText: "Show - Episode 81.fr.srt" }).click();
    await page.locator("#sub-picker").waitFor({ state: "hidden", timeout: 4000 });
    await openCcMenu();
    items = await menuItems();
    const deskItems = items.filter((i) => i.sub === "Episode Desk");
    assert.equal(deskItems.length, 2, "both desk-added subtitles listed");
    const frItem = items.find((i) => i.label.includes("Show - Episode 81.fr.srt") && i.sub === "Episode Desk");
    assert.ok(frItem, `French subtitle listed with Episode Desk sub-label: ${JSON.stringify(items)}`);
    assert.equal(frItem.checked, true, "newly added French subtitle selected");
    await closeMenuIfOpen();
    await waitCueText("Bonjour le théâtre");

    const extraMap = await page.evaluate(() => JSON.parse(localStorage.getItem("firn-theater-extra-subs") || "{}"));
    const extraList = extraMap["lib|Episode Sort/Show - Episode 81.mp4"];
    assert.ok(Array.isArray(extraList), "extra subtitles persisted under root|rel key");
    const extraRels = extraList.map((s) => s.rel);
    assert.ok(extraRels.includes("Episode Sort/Show - Episode 81.fr.srt"), "French subtitle persisted");
    assert.ok(extraRels.includes("Episode Sort/Extras/english.vtt"), "nested subtitle persisted");

    await wakePlayer();
    await page.locator("#ov-next").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 82.mp4",
      null,
      { timeout: 5000 },
    );
    await wakePlayer();
    await page.locator("#ov-prev").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 81.mp4",
      null,
      { timeout: 5000 },
    );
    await waitVideoReady();
    await pauseVideoAt(1.5);
    await openCcMenu();
    items = await menuItems();
    const restoredFr = items.find((i) => i.label.includes("Show - Episode 81.fr.srt") && i.sub === "Episode Desk");
    const restoredEn = items.find((i) => i.label.includes("english.vtt") && i.sub === "Episode Desk");
    assert.ok(restoredFr && restoredEn, "desk-added subtitles restored after episode switch");
    assert.equal(restoredFr.checked, true, "persisted desk subtitle remains selected");
    await closeMenuIfOpen();
    await waitCueText("Bonjour le théâtre");
    console.log("  [ok] B9 subtitle picker: current folder first + counts, filter, nested file, desk tracks persisted & restored");

    // --- B10. Add subtitle from device + reject unsupported ---
    await openCcMenu();
    await page.locator("#ov-menu .ov-menu-add").click();
    await page.locator("#sub-picker").waitFor({ state: "visible", timeout: 4000 });
    await page.locator("#sub-file-input").setInputFiles(deviceSrt);
    await page.locator("#sub-picker").waitFor({ state: "hidden", timeout: 5000 });
    await page.locator("#toast").waitFor({ state: "visible", timeout: 4000 });
    assert.match((await page.locator("#toast").innerText()).trim(), /device-sub\.srt/);
    await openCcMenu();
    items = await menuItems();
    const devItem = items.find((i) => i.sub === "This device");
    assert.ok(devItem, `device track listed with This device sub-label: ${JSON.stringify(items)}`);
    assert.match(devItem.label, /device-sub/);
    assert.equal(devItem.checked, true, "device subtitle selected");
    await closeMenuIfOpen();
    await waitCueText("From my device");

    await openCcMenu();
    await page.locator("#ov-menu .ov-menu-add").click();
    await page.locator("#sub-picker").waitFor({ state: "visible", timeout: 4000 });
    await page.locator("#sub-file-input").setInputFiles(deviceTxt);
    await page.waitForFunction(
      () => {
        const t = document.querySelector("#toast");
        return t && !t.hidden && t.classList.contains("is-error") && /\.srt or \.vtt/i.test(t.textContent || "");
      },
      null,
      { timeout: 4000 },
    );
    assert.ok(await page.locator("#sub-picker").isVisible(), "picker stays open after rejected file");
    assert.equal(
      await page.locator('#player-video track[data-sub-id^="dev:"]').count(),
      1,
      "unsupported file added no device track",
    );
    await page.keyboard.press("Escape");
    await page.locator("#sub-picker").waitFor({ state: "hidden", timeout: 3000 });
    assert.ok(await page.locator("#player").isVisible(), "Escape closes picker without closing player");
    await openCcMenu();
    items = await menuItems();
    assert.equal(items.filter((i) => i.sub === "This device").length, 1, "still only one device subtitle track");
    await closeMenuIfOpen();
    console.log("  [ok] B10 device subtitle: .srt added (This device label, cue shown), .txt rejected with error toast");

    // --- B11. Custom volume slider ---
    assert.equal(await page.locator("#player input[type=range]").count(), 0, "no native range input in player");
    const volEl = page.locator("#ov-volume");
    assert.equal(await volEl.getAttribute("role"), "slider", "custom volume has slider role");
    assert.ok((await volEl.getAttribute("aria-valuenow")) !== null, "volume slider exposes aria-valuenow");

    await clickVolumeAt(0.5);
    const volHalf = await page.locator("#player-video").evaluate((v) => v.volume);
    assert.ok(Math.abs(volHalf - 0.5) <= 0.05, `click at 50% sets volume ~0.5 (got ${volHalf})`);
    const pctHalf = Number(await volEl.getAttribute("aria-valuenow"));
    assert.ok(Math.abs(pctHalf - 50) <= 5, `aria-valuenow ~50 (got ${pctHalf})`);
    const fillHalf = await page.locator("#ov-vol-fill").evaluate((el) => parseFloat(el.style.width));
    assert.ok(Math.abs(fillHalf - 50) <= 5, `volume fill width ~50% (got ${fillHalf})`);

    await volEl.focus();
    const pctBefore = Number(await volEl.getAttribute("aria-valuenow"));
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      (before) => Number(document.querySelector("#ov-volume")?.getAttribute("aria-valuenow")) !== before,
      pctBefore,
      { timeout: 3000 },
    );
    const pctAfter = Number(await volEl.getAttribute("aria-valuenow"));
    assert.ok(
      pctAfter - pctBefore >= 4 && pctAfter - pctBefore <= 6,
      `ArrowRight raises volume ~5 (${pctBefore} -> ${pctAfter})`,
    );
    await page.keyboard.press("Home");
    await page.waitForFunction(
      () => {
        const v = document.querySelector("#player-video");
        const m = document.querySelector("#ov-mute");
        return v && v.volume === 0 && v.muted && m && m.getAttribute("aria-label") === "Unmute";
      },
      null,
      { timeout: 3000 },
    );
    assert.ok(await page.locator("#ov-mute .ov-ico-mute").isVisible(), "mute icon shown at volume 0");
    await page.keyboard.press("End");
    await page.waitForFunction(
      () => {
        const v = document.querySelector("#player-video");
        return v && v.volume === 1 && !v.muted;
      },
      null,
      { timeout: 3000 },
    );
    assert.equal(await volEl.getAttribute("aria-valuenow"), "100", "End sets volume 100%");

    await wakePlayer();
    await page.locator("#ov-mute").click();
    await page.waitForFunction(() => document.querySelector("#player-video")?.muted === true, null, { timeout: 3000 });
    assert.equal(await page.locator("#ov-mute").getAttribute("aria-label"), "Unmute");
    await page.locator("#ov-mute").click();
    await page.waitForFunction(() => document.querySelector("#player-video")?.muted === false, null, { timeout: 3000 });

    await clickVolumeAt(0.6);
    const vol60 = await page.locator("#player-video").evaluate((v) => v.volume);
    assert.ok(Math.abs(vol60 - 0.6) <= 0.05, `click at 60% sets volume ~0.6 (got ${vol60})`);
    const storedVol = await page.evaluate(() => {
      try {
        return JSON.parse(localStorage.getItem("firn-theater-volume"));
      } catch {
        return null;
      }
    });
    assert.ok(Math.abs(Number(storedVol) - vol60) < 0.001, `persisted volume matches (${storedVol} vs ${vol60})`);

    // Narrow-phone overlay: volume drops to its own second line, wide slider.
    await page.setViewportSize({ width: 390, height: 760 });
    await wakePlayer();
    await delay(150);
    const narrow = await page.evaluate(() => {
      const vol = document.querySelector(".ov-vol");
      const v = vol.getBoundingClientRect();
      const row = document.querySelector(".ov-row").getBoundingClientRect();
      const slider = document.querySelector("#ov-volume").getBoundingClientRect();
      const others = [...document.querySelectorAll(".ov-row > *")]
        .filter((el) => el !== vol && getComputedStyle(el).display !== "none")
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const firstLine = others.filter((r) => r.top < v.top && r.bottom <= v.top + 4);
      return {
        volTop: v.top,
        volWidth: v.width,
        rowWidth: row.width,
        sliderWidth: slider.width,
        sliderHeight: slider.height,
        firstLineCount: firstLine.length,
        firstLineBottom: firstLine.length ? Math.max(...firstLine.map((r) => r.bottom)) : 0,
      };
    });
    assert.ok(narrow.firstLineCount >= 3, "transport controls sit on the first line");
    assert.ok(narrow.volTop >= narrow.firstLineBottom - 1, "volume pill drops to a second line");
    assert.ok(narrow.volWidth >= narrow.rowWidth * 0.85, "volume pill spans the second line");
    assert.ok(narrow.sliderWidth >= 150, `volume slider is wide on phones (got ${narrow.sliderWidth})`);
    assert.ok(narrow.sliderHeight >= 36, "volume slider touch target is tall enough");
    await clickVolumeAt(0.25);
    const volQuarter = await page.locator("#player-video").evaluate((v) => v.volume);
    assert.ok(Math.abs(volQuarter - 0.25) <= 0.04, `narrow-phone slider responds at 25% (got ${volQuarter})`);
    await page.setViewportSize({ width: 1100, height: 820 });
    await wakePlayer();
    await clickVolumeAt(0.6);
    console.log("  [ok] narrow-phone overlay: volume on its own second line with a wide responsive slider");

    await page.locator("#ov-next").click();
    await page.waitForFunction(
      () => document.querySelector("#player-title")?.textContent === "Show - Episode 82.mp4",
      null,
      { timeout: 5000 },
    );
    await waitVideoReady();
    const nextVol = await page.locator("#player-video").evaluate((v) => v.volume);
    assert.ok(Math.abs(nextVol - vol60) <= 0.02, `volume carries to next episode (${nextVol} vs ${vol60})`);
    await closePlayer();
    console.log("  [ok] B11 custom volume slider: click 50/60%, fill+aria, keyboard 5%/Home/End, mute toggle, persists across episodes");

    // --- B12. Image viewer ---
    await goHome();
    await openFolder("Gallery Test");
    await fileTile("01-first.png").waitFor({ state: "visible", timeout: 8000 });
    await fileTile("01-first.png").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#player-image").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#image-ui").waitFor({ state: "visible", timeout: 4000 });
    await page.waitForFunction(
      () => {
        const img = document.querySelector("#player-image");
        const sub = document.querySelector("#player-sub")?.textContent || "";
        return img && img.complete && img.naturalWidth > 0 && /320×180/.test(sub);
      },
      null,
      { timeout: 8000 },
    );
    for (const sel of [
      "#img-prev",
      "#img-zoom-out",
      "#img-zoom-label",
      "#img-zoom-in",
      "#img-rotate",
      "#img-slideshow",
      "#img-fullscreen",
      "#img-next",
    ]) {
      assert.equal(await page.locator(sel).count(), 1, `image control ${sel} present`);
    }
    assert.equal((await page.locator("#img-zoom-label").innerText()).trim(), "Fit", "initial zoom label Fit");
    assert.equal(await page.locator("#img-prev").isDisabled(), true, "prev disabled on first image");
    assert.match(await page.locator("#player-sub").innerText(), /320×180/, "#player-sub shows dimensions");

    await page.locator("#img-zoom-in").click();
    await page.waitForFunction(
      () => {
        const label = document.querySelector("#img-zoom-label")?.textContent?.trim() || "";
        const img = document.querySelector("#player-image");
        const m = /scale\(([^)]+)\)/.exec(img?.style.transform || "");
        return /^\d+%$/.test(label) && Number(label.slice(0, -1)) > 100 && m && Number(m[1]) > 1;
      },
      null,
      { timeout: 3000 },
    );
    const zoomPct = parseInt((await page.locator("#img-zoom-label").innerText()).trim(), 10);
    assert.ok(zoomPct > 100, `zoom in raises percent above 100 (got ${zoomPct})`);

    await page.locator("#img-rotate").click();
    await page.waitForFunction(
      () => /rotate\(90deg\)/.test(document.querySelector("#player-image")?.style.transform || ""),
      null,
      { timeout: 3000 },
    );

    await page.locator("#img-zoom-label").click();
    await page.waitForFunction(
      () => {
        const label = document.querySelector("#img-zoom-label")?.textContent?.trim() || "";
        const t = document.querySelector("#player-image")?.style.transform || "";
        return label === "Fit" && /scale\(1\)/.test(t) && /rotate\(0deg\)/.test(t);
      },
      null,
      { timeout: 3000 },
    );
    const fitTransform = await page.locator("#player-image").evaluate((img) => img.style.transform);
    assert.match(fitTransform, /translate\(0px,\s*0px\)/, `fit resets translate (got ${fitTransform})`);

    const stageBox = await page.locator("#player-stage").boundingBox();
    assert.ok(stageBox && stageBox.width > 100, "player stage has layout box");
    const cx = stageBox.x + stageBox.width / 2;
    const cy = stageBox.y + stageBox.height / 2;
    await page.mouse.dblclick(cx, cy);
    await page.waitForFunction(
      () => {
        const label = document.querySelector("#img-zoom-label")?.textContent?.trim() || "";
        const t = document.querySelector("#player-image")?.style.transform || "";
        const m = /scale\(([^)]+)\)/.exec(t);
        return label === "250%" && m && Number(m[1]) > 1;
      },
      null,
      { timeout: 3000 },
    );
    await page.mouse.dblclick(cx, cy);
    await page.waitForFunction(
      () => document.querySelector("#img-zoom-label")?.textContent?.trim() === "Fit",
      null,
      { timeout: 3000 },
    );

    // Zoom again with double-click, then drag-pan.
    await page.mouse.dblclick(cx, cy);
    await page.waitForFunction(
      () => document.querySelector("#img-zoom-label")?.textContent?.trim() === "250%",
      null,
      { timeout: 3000 },
    );
    const preDragTransform = await page.locator("#player-image").evaluate((img) => img.style.transform);
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 60, cy + 30, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(
      (prev) => {
        const t = document.querySelector("#player-image")?.style.transform || "";
        if (t === prev) return false;
        const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(t);
        return m && (Math.abs(Number(m[1])) > 1 || Math.abs(Number(m[2])) > 1);
      },
      preDragTransform,
      { timeout: 3000 },
    );
    const dragTransform = await page.locator("#player-image").evaluate((img) => img.style.transform);
    const dragMatch = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(dragTransform);
    assert.ok(
      dragMatch && (Math.abs(Number(dragMatch[1])) > 5 || Math.abs(Number(dragMatch[2])) > 5),
      `drag pans zoomed image (got ${dragTransform})`,
    );
    await page.locator("#img-zoom-label").click();
    await page.waitForFunction(
      () => document.querySelector("#img-zoom-label")?.textContent?.trim() === "Fit",
      null,
      { timeout: 3000 },
    );

    // Slideshow advances and wraps.
    assert.equal((await page.locator("#player-title").innerText()).trim(), "01-first.png");
    await page.locator("#img-slideshow").click();
    await page.waitForFunction(
      () => document.querySelector("#img-slideshow")?.getAttribute("aria-pressed") === "true",
      null,
      { timeout: 3000 },
    );
    await page.waitForFunction(() => document.querySelector("#player-title")?.textContent === "02-second.png", null, {
      timeout: 7000,
    });
    await page.waitForFunction(() => document.querySelector("#player-title")?.textContent === "01-first.png", null, {
      timeout: 7000,
    });
    await page.locator("#img-slideshow").click();
    await page.waitForFunction(
      () => document.querySelector("#img-slideshow")?.getAttribute("aria-pressed") === "false",
      null,
      { timeout: 3000 },
    );

    // Gallery drawer.
    await page.locator("#player-episodes").click();
    await page.locator("#player-drawer").waitFor({ state: "visible", timeout: 4000 });
    assert.equal((await page.locator("#drawer-title").innerText()).trim(), "Gallery", "drawer title is Gallery");
    const galleryNames = (await page.locator("#player-drawer .drawer-item .drawer-name").allInnerTexts()).map((s) =>
      s.trim(),
    );
    assert.deepEqual(galleryNames, ["01-first.png", "02-second.png"], "gallery drawer lists images");
    await page.keyboard.press("Escape");
    await page.locator("#player-drawer").waitFor({ state: "hidden", timeout: 3000 });
    assert.ok(await page.locator("#player").isVisible(), "Escape closes gallery drawer but keeps player");
    await closePlayer();
    console.log("  [ok] B12 image viewer: controls, zoom/rotate/fit, dblclick, drag pan, slideshow+wrap, Gallery drawer");

    if (TIFF_OK) {
      await goHome();
      await openFolder("Tiff Test");
      await fileTile("flat.tiff").waitFor({ state: "visible", timeout: 8000 });
      await fileTile("flat.tiff").click();
      await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
      await page.locator("#player-image").waitFor({ state: "visible", timeout: 5000 });
      const tiffSrc = await page.locator("#player-image").getAttribute("src");
      assert.match(tiffSrc || "", /\/api\/image\?.*root=lib/, "TIFF image src uses /api/image");
      await page.waitForFunction(
        () => {
          const img = document.querySelector("#player-image");
          return img && img.complete && img.naturalWidth > 0;
        },
        null,
        { timeout: 10000 },
      );
      assert.match(await page.locator("#player-sub").innerText(), /64×48/, "converted TIFF dimensions shown");
      await closePlayer();
      console.log("  [ok] B12b TIFF opened in image viewer via /api/image (server-converted JPEG)");
    } else {
      console.log("  [skip] TIFF encoder unavailable; browser TIFF viewer check skipped");
    }

    // --- B13. Audio conversion in music mode ---
    await goHome();
    await openFolder("Music Test");
    await fileTile("01-track.wma").waitFor({ state: "visible", timeout: 8000 });
    await fileTile("01-track.wma").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#music-stage").waitFor({ state: "visible", timeout: 5000 });
    assert.equal((await page.locator("#music-title").innerText()).trim(), "01-track.wma");
    await page.waitForFunction(
      () => /convert=1/.test(document.querySelector("#player-audio")?.getAttribute("src") || ""),
      null,
      { timeout: 5000 },
    );
    const wmaSrc = await page.locator("#player-audio").getAttribute("src");
    assert.match(wmaSrc || "", /\/api\/stream\?.*root=lib/, "music audio src points at stream API");
    assert.match(wmaSrc || "", /convert=1/, "non-native wma requests convert=1");
    await page.evaluate(() => document.querySelector("#player-audio")?.pause());
    await page.waitForFunction(
      () => {
        const sub = document.querySelector("#player-sub")?.textContent || "";
        return /WMA/i.test(sub) && /\d+:\d{2}/.test(sub);
      },
      null,
      { timeout: 10000 },
    );
    const audioSub = (await page.locator("#player-sub").innerText()).trim();
    assert.match(audioSub, /WMA/i, "music metadata shows codec");
    assert.match(audioSub, /\d+:\d{2}/, "music metadata shows duration");

    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    const beforeSeekSrc = await page.locator("#player-audio").getAttribute("src");
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      (prev) => {
        const src = document.querySelector("#player-audio")?.getAttribute("src") || "";
        return /[?&]t=\d+/.test(src) && src !== prev;
      },
      beforeSeekSrc,
      { timeout: 5000 },
    );
    const seekSrc = await page.locator("#player-audio").getAttribute("src");
    assert.match(seekSrc || "", /[?&]t=\d+/, "seek reloads converted audio with t= parameter");
    assert.match(seekSrc || "", /convert=1/, "seeked audio remains converted");

    await wakePlayer();
    await page.locator("#ov-next").click();
    await page.waitForFunction(() => document.querySelector("#music-title")?.textContent === "02-song.mp3", null, {
      timeout: 5000,
    });
    await page.waitForFunction(
      () => /02-song\.mp3/.test(document.querySelector("#player-audio")?.getAttribute("src") || ""),
      null,
      { timeout: 3000 },
    );
    const mp3AudioSrc = await page.locator("#player-audio").getAttribute("src");
    assert.doesNotMatch(mp3AudioSrc || "", /convert=1/, "native mp3 next track streams directly");
    await page.evaluate(() => document.querySelector("#player-audio")?.pause());
    await closePlayer();

    await fileTile("03-bad.wma").waitFor({ state: "visible", timeout: 5000 });
    await fileTile("03-bad.wma").click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#music-stage").waitFor({ state: "visible", timeout: 5000 });
    await page.waitForFunction(
      () => {
        const t = document.querySelector("#toast");
        return (
          t &&
          !t.hidden &&
          t.classList.contains("is-error") &&
          /audio/i.test(t.textContent || "") &&
          /couldn|convert|play/i.test(t.textContent || "")
        );
      },
      null,
      { timeout: 20000 },
    );
    const badToast = (await page.locator("#toast").innerText()).trim();
    assert.match(badToast, /audio/i, "corrupt audio toast mentions audio");
    assert.match(badToast, /couldn.t be (converted|played)|convert/i, `corrupt wma toast text (got: ${badToast})`);
    await closePlayer();
    console.log("  [ok] B13 music mode: wma convert=1 + metadata, seek t= reload, next native mp3, corrupt wma error toast");

    // --- B14. Runtime errors ---
    if (failures.length) {
      console.log(`FAIL: ${failures.length} product assertion(s) failed:`);
      for (const f of failures) console.log(`  - ${f}`);
    }
    const realErrors = pageErrors.filter((e) => !/Failed to load resource/.test(e));
    assert.deepEqual(realErrors, [], `Zero runtime page errors (got ${JSON.stringify(realErrors)})`);
    if (failures.length) assert.fail(failures.join(" | "));
    console.log(
      "PASS: Firn Theater media verification — subtitles API, images/TIFF, audio conversion, 10-bit H.264, ordering, scrollbars, CC, subtitle picker/device, volume, image viewer, music mode verified!",
    );

  } finally {
    await context.close();
  }

} finally {
  desk.server.closeAllConnections();
  await desk.stop();
}

