// Firn Theater end-to-end verification:
//   1. Server API: PIN gate, OTP login, lockout, session cookie, folder roots,
//      recursive folder access, path-traversal rejection, symlink escape,
//      "everything on this PC" scope, previews, thumbnails, range streaming,
//      download disposition, subtitle conversion, non-native video conversion.
//   2. Browser UI (Playwright): restyled PIN screen with central OTP cells,
//      keypad digits/back/clear, tap-first-cell focus, paste, wrong PIN shake +
//      error, correct PIN unlock, folder mosaics, one-tap open, right-click /
//      long-press action popover + download, list/grid toggle, sort,
//      breadcrumbs, back, player open/close, lock, desk theater button states, settings power switch,
//      minimal "Allow access" tabs.
// Runs against temporary folders + fake media; no network needed beyond localhost.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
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

function hasFfmpeg() {
  try {
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-version"], { stdio: "ignore", timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}
const FFMPEG = hasFfmpeg();

const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
// Minimal valid-ish MP4 header: enough for a 206 Range response assertion.
const sampleMp4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from([0, 0, 2, 0]),
  Buffer.from("isomiso2"),
  Buffer.alloc(4096, 0x42),
]);

const root = await mkdtemp(path.join(os.tmpdir(), "firn-theater-"));
const stateDir = path.join(root, "state");
const libDir = path.join(root, "library");
const customDir = path.join(root, "custom");
const outsideDir = path.join(root, "outside");
await mkdir(stateDir, { recursive: true });
await mkdir(path.join(libDir, "Show One", "Season 1"), { recursive: true });
await mkdir(path.join(libDir, "Empty Folder"), { recursive: true });
await mkdir(path.join(customDir, "Movies", "Nested Deeper"), { recursive: true });
await mkdir(outsideDir, { recursive: true });

// Library media (with sidecar subtitles for the first video)
await writeFile(path.join(libDir, "Show One", "Season 1", "Show One - E01.mp4"), sampleMp4);
await writeFile(path.join(libDir, "Show One", "Season 1", "Show One - E01.en.srt"), "1\n00:00:00,100 --> 00:00:00,350\nHello.\n\n");
await writeFile(path.join(libDir, "Show One", "Season 1", "Show One - E01.es.vtt"), "WEBVTT\n\n00:00:00.100 --> 00:00:00.350\nHola.\n");
await writeFile(path.join(libDir, "Show One", "Season 1", "Show One - E02.mp4"), sampleMp4);
await writeFile(path.join(libDir, "Show One", "poster.png"), tinyPng);
await writeFile(path.join(libDir, "Show One", "notes.txt"), "not media");
// Custom folder (nested to prove recursive access)
await writeFile(path.join(customDir, "Movies", "clip.mkv"), sampleMp4);
await writeFile(path.join(customDir, "Movies", "Nested Deeper", "deep.mp4"), sampleMp4);
await writeFile(path.join(customDir, "Movies", "cover.jpg"), tinyPng);
await writeFile(path.join(customDir, "Movies", "book.pdf"), Buffer.from("%PDF-1.4\n%%EOF\n"));
await writeFile(path.join(customDir, "Movies", "song.mp3"), Buffer.from("ID3fake"));
// Outside media that must NEVER be reachable through a custom root
await writeFile(path.join(outsideDir, "secret.mp4"), sampleMp4);

const appPort = 4388;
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
const profileDir = path.join(root, "profile");

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie") || "";
  return raw.split(";")[0];
}

async function tFetch(route, opts = {}) {
  return fetch(tOrigin + route, opts);
}

try {
  // ---------------------------------------------------------------------
  // 1. Preferences validation + access scope
  // ---------------------------------------------------------------------
  // Invalid folder entries are dropped; duplicates deduped.
  let prefRes = await post("/api/preferences", {
    theaterFolders: [customDir, customDir, "relative/path", "", path.join(customDir, "Movies")],
    theaterAll: false,
  });
  assert.equal(prefRes.status, 200, "preferences saved");
  let snap = await prefRes.json();
  assert.deepEqual(snap.preferences.theaterFolders, [customDir], "invalid/duplicate/nested folders normalized");
  assert.equal(snap.preferences.theaterAll, false);

  // Toggle theater ON.
  const onRes = await post("/api/theater/toggle", { enable: true });
  assert.equal(onRes.status, 200);
  const info = (await onRes.json()).theater;
  assert.equal(info?.active, true);
  assert.match(info.pin, /^\d{4}$/);
  assert.match(info.url, /^http:\/\/.+:\d+\/$/);
  theater = info;
  tPort = new URL(info.url).port;
  tOrigin = `http://127.0.0.1:${tPort}`;
  console.log("  [ok] theater toggles on, 4-digit PIN issued, folder preferences sanitized");

  // ---------------------------------------------------------------------
  // 2. Static shell + auth gate
  // ---------------------------------------------------------------------
  const shellRes = await tFetch("/");
  assert.equal(shellRes.status, 200);
  const shellHtml = await shellRes.text();
  assert.match(shellHtml, /Firn Theater/);
  assert.match(shellHtml, /id="otp-input"/, "single central OTP input present");
  assert.match(shellHtml, /id="keypad"/, "keypad present");
  assert.match(shellHtml, /data-key="back"/);
  assert.match(shellHtml, /data-key="clear"/);
  for (let d = 0; d <= 9; d += 1) assert.match(shellHtml, new RegExp(`data-key="${d}"`), `digit ${d} key present`);
  const cssRes = await tFetch("/theater/theater.css");
  assert.equal(cssRes.status, 200);
  assert.match(await cssRes.text(), /--celadon: #1f665e/, "firn tokens in theater css");
  const jsRes = await tFetch("/theater/app.js");
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get("content-type") || "", /javascript/);
  const fontRes = await tFetch("/fonts/fraunces-latin-wght-normal.woff2");
  assert.equal(fontRes.status, 200, "desk fonts served to theater");
  assert.equal((await tFetch("/api/roots")).status, 401, "API unauthorized without session");
  assert.equal((await tFetch("/api/browse?root=lib")).status, 401);
  assert.equal((await tFetch("/api/file?root=lib&rel=x")).status, 401);
  const sessionBefore = await (await tFetch("/api/session")).json();
  assert.equal(sessionBefore.authenticated, false);
  console.log("  [ok] theater shell, central OTP input, keypad, firn tokens, auth-gated API");

  // ---------------------------------------------------------------------
  // 3. OTP login, cookies, bad attempts, lockout (do lockout last on a pin)
  // ---------------------------------------------------------------------
  const wrongPin = String((Number(theater.pin) + 1) % 10000).padStart(4, "0");
  // Wrong PIN first: 401, not locked.
  const bad1 = await postLogin(wrongPin);
  assert.equal(bad1.status, 401);
  const bad1Body = await bad1.json();
  assert.match(bad1Body.error, /Wrong PIN/);
  assert.equal(bad1Body.attemptsLeft, 4, "attempts counter decrements");

  // Correct PIN: 200 + HttpOnly cookie.
  const okLogin = await postLogin(theater.pin);
  assert.equal(okLogin.status, 200);
  const setCookie = okLogin.headers.get("set-cookie") || "";
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookie = cookieFrom(okLogin);
  const sessionAfter = await tFetch("/api/session", { headers: { Cookie: cookie } });
  assert.equal((await sessionAfter.json()).authenticated, true);

  // Cookie works for the roots list.
  const rootsRes = await tFetch("/api/roots", { headers: { Cookie: cookie } });
  assert.equal(rootsRes.status, 200);
  const roots = (await rootsRes.json()).roots;
  const rootIds = roots.map((r) => r.id);
  assert.ok(roots.some((r) => r.kind === "library" && r.label === "Episode Desk"), "library root present");
  assert.ok(roots.some((r) => r.kind === "folder" && r.path === customDir), "custom folder root present");
  const customRoot = roots.find((r) => r.path === customDir);
  const libRoot = roots.find((r) => r.kind === "library");
  assert.ok(!roots.some((r) => r.path === path.join(customDir, "Movies")), "nested folder folded into parent root");
  console.log("  [ok] OTP login issues HttpOnly cookie; roots = library + approved folder");

  async function postLogin(pin) {
    return tFetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin }),
    });
  }

  // ---------------------------------------------------------------------
  // 4. Browse library root + nested + sidecar subtitles
  // ---------------------------------------------------------------------
  const libList = await (await tFetch(`/api/browse?root=${libRoot.id}`, { headers: { Cookie: cookie } })).json();
  const folderNames = libList.entries.filter((e) => e.type === "folder").map((e) => e.name);
  assert.deepEqual(folderNames, ["Empty Folder", "Show One"], "folders listed alphabetically");
  assert.equal(libList.counts.videos, 0, "no loose media at library root");
  const showOne = libList.entries.find((e) => e.name === "Show One");
  const showList = await (
    await tFetch(`/api/browse?root=${libRoot.id}&rel=${encodeURIComponent(showOne.rel)}`, { headers: { Cookie: cookie } })
  ).json();
  assert.ok(showList.entries.some((e) => e.type === "folder" && e.name === "Season 1"));
  const poster = showList.entries.find((e) => e.name === "poster.png");
  assert.equal(poster?.kind, "image");
  assert.ok(!showList.entries.some((e) => e.name === "notes.txt"), "non-media hidden");
  assert.ok(showList.hiddenCount >= 1, "hidden count reports non-media");
  const season = showList.entries.find((e) => e.name === "Season 1");
  assert.match(season.rel, /Show One[\\/]Season 1/);

  const seasonList = await (
    await tFetch(`/api/browse?root=${libRoot.id}&rel=${encodeURIComponent(season.rel)}`, { headers: { Cookie: cookie } })
  ).json();
  const e01 = seasonList.entries.find((e) => e.name === "Show One - E01.mp4");
  assert.ok(e01, "episode listed");
  assert.equal(e01.kind, "video");
  assert.equal(e01.native, true);
  assert.ok(Array.isArray(e01.subtitles) && e01.subtitles.length === 2, "two sidecar subtitles discovered");
  const subLangs = e01.subtitles.map((s) => s.lang).sort();
  assert.deepEqual(subLangs, ["en", "es"], "subtitle languages parsed");
  assert.equal(e01.subtitles.find((s) => s.lang === "en").label, "English");
  assert.equal(e01.subtitles.find((s) => s.lang === "es").label, "Español");
  assert.ok(seasonList.crumbs.length >= 3, "breadcrumbs built");
  assert.equal(seasonList.crumbs[seasonList.crumbs.length - 1].label, "Season 1");
  console.log("  [ok] recursive browse, media filter, hidden count, breadcrumbs, sidecar subtitles");

  // ---------------------------------------------------------------------
  // 5. Custom folder is recursive; outside access is blocked
  // ---------------------------------------------------------------------
  const customList = await (await tFetch(`/api/browse?root=${customRoot.id}`, { headers: { Cookie: cookie } })).json();
  const movies = customList.entries.find((e) => e.name === "Movies");
  assert.ok(movies);
  const moviesList = await (
    await tFetch(`/api/browse?root=${customRoot.id}&rel=${encodeURIComponent(movies.rel)}`, { headers: { Cookie: cookie } })
  ).json();
  const names = moviesList.entries.map((e) => e.name);
  for (const expected of ["Nested Deeper", "clip.mkv", "cover.jpg", "book.pdf", "song.mp3"]) {
    assert.ok(names.includes(expected), `${expected} listed in custom folder`);
  }
  const mkv = moviesList.entries.find((e) => e.name === "clip.mkv");
  assert.equal(mkv.native, false, "mkv flagged non-native");
  assert.equal(moviesList.entries.find((e) => e.name === "book.pdf").kind, "pdf");
  assert.equal(moviesList.entries.find((e) => e.name === "song.mp3").kind, "audio");

  // Traversal attempts via rel
  for (const attack of ["..", "../outside", "..\\outside", "Movies/../../outside", path.join(outsideDir, "secret.mp4"), "..\\..\\..\\Windows"]) {
    const res = await tFetch(`/api/file?root=${customRoot.id}&rel=${encodeURIComponent(attack)}`, { headers: { Cookie: cookie } });
    assert.ok([400, 403, 404].includes(res.status), `traversal blocked for ${attack} (got ${res.status})`);
  }
  // Absolute outside path
  const absRes = await tFetch(`/api/browse?root=${customRoot.id}&rel=${encodeURIComponent(outsideDir)}`, { headers: { Cookie: cookie } });
  assert.ok([403, 404].includes(absRes.status), "absolute outside dir blocked");

  // Symlink escape (if the OS allows creating symlinks without admin)
  let symlinkMade = false;
  try {
    await symlink(outsideDir, path.join(customDir, "escape-link"), "junction");
    symlinkMade = true;
  } catch {}
  if (symlinkMade) {
    const esc = await tFetch(`/api/browse?root=${customRoot.id}&rel=${encodeURIComponent("escape-link")}`, { headers: { Cookie: cookie } });
    assert.equal(esc.status, 403, "symlink/junction pointing outside root is refused");
    const escFile = await tFetch(`/api/file?root=${customRoot.id}&rel=${encodeURIComponent("escape-link/secret.mp4")}`, { headers: { Cookie: cookie } });
    assert.equal(escFile.status, 403, "file through escaping junction refused");
  }
  // Unknown root
  assert.equal((await tFetch(`/api/browse?root=nope`, { headers: { Cookie: cookie } })).status, 404);
  console.log("  [ok] custom folder recursive; traversal, absolute-outside and symlink escapes rejected");

  // ---------------------------------------------------------------------
  // 6. Previews (folder mosaics) + thumbnails
  // ---------------------------------------------------------------------
  const prevShow = await (
    await tFetch(`/api/previews?root=${libRoot.id}&rel=${encodeURIComponent("Show One")}`, { headers: { Cookie: cookie } })
  ).json();
  const showPrev = prevShow.previews || [];
  // Finds the poster plus Season 1's videos through the one-level subfolder peek.
  assert.ok(showPrev.length >= 3, "previews found for Show One via subfolder peek");
  assert.ok(showPrev.some((p) => p.kind === "video"), "video preview in mosaic");
  const prevEmpty = await (await tFetch(`/api/previews?root=${libRoot.id}&rel=${encodeURIComponent("Empty Folder")}`, { headers: { Cookie: cookie } })).json();
  assert.deepEqual(prevEmpty.previews, [], "empty folder has no previews");
  const prevMovies = await (await tFetch(`/api/previews?root=${customRoot.id}&rel=${encodeURIComponent("Movies")}`, { headers: { Cookie: cookie } })).json();
  assert.ok(prevMovies.previews.length >= 3, "custom folder mosaic filled");
  assert.ok(prevMovies.previews.length <= 4, "mosaic capped at 4");

  // Thumbnail for image: raw passthrough or ffmpeg JPEG; either way 200 image/*
  const imgThumb = await tFetch(`/api/thumb?root=${customRoot.id}&rel=${encodeURIComponent(movies.rel + "/cover.jpg")}`, { headers: { Cookie: cookie } });
  assert.equal(imgThumb.status, 200, "image thumbnail 200");
  assert.match(imgThumb.headers.get("content-type") || "", /^image\//);
  if (FFMPEG) {
    // Generate a real short video so ffmpeg can extract a frame + remux.
    const realMp4 = path.join(customDir, "Movies", "Nested Deeper", "real.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=teal:s=64x48:d=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-movflags", "+faststart", realMp4], { stdio: "ignore" });
    const vidThumb = await tFetch(`/api/thumb?root=${customRoot.id}&rel=${encodeURIComponent(movies.rel + "/Nested Deeper/real.mp4")}`, { headers: { Cookie: cookie } });
    assert.equal(vidThumb.status, 200, "video thumbnail generated");
    assert.equal(vidThumb.headers.get("content-type"), "image/jpeg");
    const bytes = Buffer.from(await vidThumb.arrayBuffer());
    assert.ok(bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8, "thumbnail is a JPEG");
  }
  console.log(`  [ok] previews + thumbnails${FFMPEG ? " (ffmpeg frame extraction)" : " (image only, no ffmpeg)"}`);

  // ---------------------------------------------------------------------
  // 7. Streaming: Range 206, download attachment, subtitles -> vtt
  // ---------------------------------------------------------------------
  const streamRel = encodeURIComponent(movies.rel + "/Nested Deeper/deep.mp4");
  const rangeRes = await tFetch(`/api/stream?root=${customRoot.id}&rel=${streamRel}`, {
    headers: { Cookie: cookie, Range: "bytes=0-99" },
  });
  assert.equal(rangeRes.status, 206, "stream answers 206");
  assert.equal(rangeRes.headers.get("content-range"), `bytes 0-99/${sampleMp4.length}`);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 100);
  const suffixRes = await tFetch(`/api/stream?root=${customRoot.id}&rel=${streamRel}`, {
    headers: { Cookie: cookie, Range: "bytes=-50" },
  });
  assert.equal(suffixRes.status, 206);
  assert.equal((await suffixRes.arrayBuffer()).byteLength, 50, "suffix range works");
  const badRange = await tFetch(`/api/stream?root=${customRoot.id}&rel=${streamRel}`, {
    headers: { Cookie: cookie, Range: "bytes=999999-1000000" },
  });
  assert.equal(badRange.status, 416);

  const dlRes = await tFetch(`/api/file?root=${customRoot.id}&rel=${encodeURIComponent(movies.rel + "/Nested Deeper/deep.mp4")}&download=1`, {
    headers: { Cookie: cookie },
  });
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers.get("content-disposition") || "", /^attachment;/);
  assert.match(dlRes.headers.get("content-disposition") || "", /deep\.mp4/);
  assert.equal((await dlRes.arrayBuffer()).byteLength, sampleMp4.length, "download returns full bytes");

  // Inline media (for image viewer) is not an attachment.
  const inlineImg = await tFetch(`/api/file?root=${customRoot.id}&rel=${encodeURIComponent(movies.rel + "/cover.jpg")}`, { headers: { Cookie: cookie } });
  assert.equal(inlineImg.status, 200);
  assert.equal(inlineImg.headers.get("content-disposition"), null, "inline image stays inline");

  // Subtitle conversion
  const srtSub = await tFetch(`/api/sub?root=${libRoot.id}&rel=${encodeURIComponent(e01.subtitles.find((s) => s.lang === "en").rel)}&lang=en`, { headers: { Cookie: cookie } });
  assert.equal(srtSub.status, 200);
  assert.match(srtSub.headers.get("content-type") || "", /text\/vtt/);
  const srtText = await srtSub.text();
  assert.match(srtText, /^WEBVTT\n\n/, "SRT wrapped as WEBVTT");
  assert.match(srtText, /00:00:00\.100 --> 00:00:00\.350/, "SRT comma timestamps converted");
  console.log("  [ok] Range streaming (incl. suffix + 416), attachment download, inline media, SRT→VTT");

  // ---------------------------------------------------------------------
  // 8. Non-native format conversion via ffmpeg (mkv holding H.264/AAC)
  // ---------------------------------------------------------------------
  if (FFMPEG) {
    const mkvPath = path.join(customDir, "Movies", "Nested Deeper", "frag.mkv");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=64x48:rate=10:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mkvPath], { stdio: "ignore" });
    const convRel = encodeURIComponent(movies.rel + "/Nested Deeper/frag.mkv");
    const conv = await tFetch(`/api/stream?root=${customRoot.id}&rel=${convRel}&convert=1`, { headers: { Cookie: cookie } });
    assert.equal(conv.status, 200, "convert stream starts");
    assert.equal(conv.headers.get("content-type"), "video/mp4");
    const buf = Buffer.from(await conv.arrayBuffer());
    assert.ok(buf.length > 500, "converted stream returns bytes");
    assert.ok(buf.includes(Buffer.from("ftyp")), "converted output is an MP4");
    console.log("  [ok] non-native .mkv remuxed to browser-playable fragmented MP4");
  } else {
    console.log("  [skip] ffmpeg not installed; conversion branch skipped");
  }

  // ---------------------------------------------------------------------
  // 9. "Everything on this PC" scope
  // ---------------------------------------------------------------------
  await post("/api/preferences", { theaterAll: true });
  const allRoots = (await (await tFetch("/api/roots", { headers: { Cookie: cookie } })).json()).roots;
  const allRoot = allRoots.find((r) => r.kind === "all");
  assert.ok(allRoot, "This PC root present when theaterAll enabled");
  const allBrowse = await (await tFetch(`/api/browse?root=${allRoot.id}`, { headers: { Cookie: cookie } })).json();
  if (process.platform === "win32") {
    assert.ok(Array.isArray(allBrowse.entries) && allBrowse.entries.length >= 1, "Windows drive list returned");
    assert.ok(allBrowse.entries.every((e) => e.isDrive), "entries are drives");
    const sysDrive = allBrowse.entries.find((e) => e.name.toUpperCase() === "C:");
    assert.ok(sysDrive, "C: drive listed");
    const usersDir = await (await tFetch(`/api/browse?root=${allRoot.id}&rel=${encodeURIComponent(sysDrive.rel)}`, { headers: { Cookie: cookie } })).json();
    assert.ok(Array.isArray(usersDir.entries), "can browse a drive");
    // Outside dir is now reachable.
    const nowAllowed = await tFetch(`/api/file?root=${allRoot.id}&rel=${encodeURIComponent(path.join(outsideDir, "secret.mp4"))}&download=1`, { headers: { Cookie: cookie } });
    assert.equal(nowAllowed.status, 200, "everything-on-PC exposes files outside custom folders");
  } else {
    const outsideRel = path.relative("/", outsideDir);
    const openNow = await tFetch(`/api/browse?root=${allRoot.id}&rel=${encodeURIComponent(outsideRel)}`, { headers: { Cookie: cookie } });
    assert.equal(openNow.status, 200, "everything-on-PC exposes arbitrary directories");
  }
  await post("/api/preferences", { theaterAll: false });
  const closedAgain = await tFetch(`/api/file?root=${customRoot.id}&rel=${encodeURIComponent(path.join(outsideDir, "secret.mp4"))}`, { headers: { Cookie: cookie } });
  assert.ok([403, 404].includes(closedAgain.status), "turning off everything restores folder confinement");
  console.log("  [ok] 'Everything on this PC' scope toggles access live");

  // ---------------------------------------------------------------------
  // 10. PIN rotation + lockout + cross-origin POST guard
  // ---------------------------------------------------------------------
  const xo = await tFetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
    body: JSON.stringify({ pin: theater.pin }),
  });
  assert.equal(xo.status, 403, "cross-origin login rejected");

  const rotated = await post("/api/theater/pin", {});
  assert.equal(rotated.status, 200);
  const newPin = (await rotated.json()).theater.pin;
  assert.match(newPin, /^\d{4}$/);
  // Existing session still valid.
  assert.equal((await tFetch("/api/roots", { headers: { Cookie: cookie } })).status, 200, "existing session survives PIN rotation");

  // Lockout after 5 wrong attempts with the new PIN.
  const badPin = String((Number(newPin) + 1) % 10000).padStart(4, "0");
  let last;
  for (let i = 0; i < 5; i += 1) last = await postLogin(badPin);
  assert.equal(last.status, 429, "lockout returns 429");
  const lockBody = await last.json();
  assert.equal(lockBody.locked, true);
  assert.ok(lockBody.retryAfterMs > 0);
  const whileLocked = await postLogin(newPin);
  assert.equal(whileLocked.status, 429, "correct PIN refused during lockout");
  // Logout clears session.
  await tFetch("/api/logout", { method: "POST", headers: { Cookie: cookie } });
  assert.equal((await tFetch("/api/roots", { headers: { Cookie: cookie } })).status, 401, "logout invalidates session");
  console.log("  [ok] PIN rotation, cross-origin guard, 5-attempt lockout, logout");

  // ---------------------------------------------------------------------
  // Restart the theater with a known PIN so the UI test can type it. (Rotation
  // above locked the old one for everyone; toggle off/on gives a fresh PIN.)
  await post("/api/theater/toggle", { enable: false });
  const fresh = (await (await post("/api/theater/toggle", { enable: true })).json()).theater;
  tPort = new URL(fresh.url).port;
  tOrigin = `http://127.0.0.1:${tPort}`;
  await post("/api/preferences", { theaterFolders: [customDir], theaterAll: false });

  // 10b. Everything-on-PC regression: a big folder (many folder mosaics + mixed
  // media) on a custom root must load tiles and thumbnails without stalling,
  // keep .ts TypeScript sources out of the video list, and never fire 404 thumbs.
  {
    const allOrigin = tOrigin;
    // Re-login after the earlier test session was logged out.
    const loginRes2 = await fetch(allOrigin + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: fresh.pin }),
    });
    assert.equal(loginRes2.status, 200, "re-login for Everything-on-PC check");
    const cookie2 = cookieFrom(loginRes2);
    const big = path.join(root, "everything");
    await mkdir(path.join(big, "Videos"), { recursive: true });
    await mkdir(path.join(big, "Pictures"), { recursive: true });
    await mkdir(path.join(big, "Code"), { recursive: true });
    for (let i = 1; i <= 6; i += 1) {
      await writeFile(path.join(big, "Videos", `clip${i}.mp4`), sampleMp4);
      await writeFile(path.join(big, "Pictures", `photo${i}.png`), tinyPng);
    }
    for (let i = 1; i <= 40; i += 1) {
      await writeFile(path.join(big, `doc${String(i).padStart(2, "0")}.txt`), "not media");
    }
    await writeFile(path.join(big, "readme.ts"), "export const x: number = 1;");
    await writeFile(path.join(big, "loose.mp4"), sampleMp4);
    await writeFile(path.join(big, "loose.jpg"), tinyPng);
    await post("/api/preferences", { theaterAll: false, theaterFolders: [big] });
    const roots2 = (await (await fetch(allOrigin + "/api/roots", { headers: { Cookie: cookie2 } })).json()).roots;
    const bigRoot = roots2.find((r) => r.path === big);
    assert.ok(bigRoot, "big custom root present");

    const res = await fetch(`${allOrigin}/api/browse?root=${bigRoot.id}`, { headers: { Cookie: cookie2 } });
    const body = await res.json();
    assert.equal(res.status, 200);
    const names2 = body.entries.map((e) => e.name);
    assert.ok(names2.includes("loose.mp4") && names2.includes("loose.jpg"));
    assert.ok(!names2.includes("readme.ts"), ".ts source file is not classified as video");
    assert.ok(!names2.some((n) => /^doc\d+\.txt$/.test(n)), "plain text files hidden");
    assert.equal(body.hiddenCount, 41, "hidden count includes 40 txt + 1 ts source");
    assert.equal(body.counts.videos, 1, "only the real video counted at root");

    // Thumbnails: a decodable video gets a JPEG; a .ts source is rejected.
    if (FFMPEG) {
      const realClip = path.join(big, "real.mp4");
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=teal:s=64x48:d=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", realClip], { stdio: "ignore" });
      const thumbV = await fetch(`${allOrigin}/api/thumb?root=${bigRoot.id}&rel=real.mp4`, { headers: { Cookie: cookie2 } });
      assert.equal(thumbV.status, 200, "video thumbnail 200");
      assert.equal(thumbV.headers.get("content-type"), "image/jpeg");
      await thumbV.arrayBuffer();
    }
    const thumbImg = await fetch(`${allOrigin}/api/thumb?root=${bigRoot.id}&rel=loose.jpg`, { headers: { Cookie: cookie2 } });
    assert.equal(thumbImg.status, 200, "image thumbnail 200");
    assert.match(thumbImg.headers.get("content-type") || "", /^image\//);
    await thumbImg.arrayBuffer();
    const tsThumb = await fetch(`${allOrigin}/api/thumb?root=${bigRoot.id}&rel=readme.ts`, { headers: { Cookie: cookie2 } });
    assert.ok([400, 404].includes(tsThumb.status), ".ts source rejected as thumbnail target");

    // Preview endpoint for a folder with media returns <= 4 entries.
    const prev = await (await fetch(`${allOrigin}/api/previews?root=${bigRoot.id}&rel=Videos`, { headers: { Cookie: cookie2 } })).json();
    assert.equal(prev.previews.length, 4, "folder mosaic capped at 4 previews");

    // .ts source is never streamed or inlined as media, only offered as download.
    const tsStream = await fetch(`${allOrigin}/api/stream?root=${bigRoot.id}&rel=readme.ts`, { headers: { Cookie: cookie2 } });
    assert.equal(tsStream.status, 400, ".ts source rejected by stream endpoint");
    const tsFile = await fetch(`${allOrigin}/api/file?root=${bigRoot.id}&rel=readme.ts`, { headers: { Cookie: cookie2 } });
    assert.equal(tsFile.status, 200);
    assert.match(tsFile.headers.get("content-disposition") || "", /^attachment;/, ".ts source forced to attachment");
    await tsFile.arrayBuffer();

    // Subtitle normalization pads single-digit hours and rewrites comma ms.
    await writeFile(path.join(big, "pad.srt"), "1\n1:02:03,456 --> 1:02:05,000\nLate.\n\n");
    const padRes = await fetch(`${allOrigin}/api/sub?root=${bigRoot.id}&rel=pad.srt&lang=de`, { headers: { Cookie: cookie2 } });
    assert.equal(padRes.status, 200);
    const padVtt = await padRes.text();
    assert.match(padVtt, /^WEBVTT\n\n/, "hour-padded SRT gets WEBVTT header");
    assert.match(padVtt, /01:02:03\.456 --> 01:02:05\.000/, "single-digit hour is zero-padded");
    assert.ok(!/\r/.test(padVtt), "VTT uses LF line endings");

    // Native mp4 can also be force-converted (codec fallback path) and seeked via t=.
    if (FFMPEG) {
      const convNative = await fetch(`${allOrigin}/api/stream?root=${bigRoot.id}&rel=real.mp4&convert=1&t=0`, { headers: { Cookie: cookie2 } });
      assert.equal(convNative.status, 200, "native mp4 conversion allowed");
      assert.equal(convNative.headers.get("content-type"), "video/mp4");
      const cnBuf = Buffer.from(await convNative.arrayBuffer());
      assert.ok(cnBuf.includes(Buffer.from("ftyp")), "native conversion yields MP4");
    }
    await post("/api/preferences", { theaterFolders: [customDir] });
    console.log("  [ok] Everything-on-PC: mixed folder browse, .ts sniff, hidden count, fast jpeg preview");
  }

  // ---------------------------------------------------------------------
  // 11. Browser UI: PIN screen, keypad, OTP, folder mosaics, download, player
  // ---------------------------------------------------------------------

  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath,
    headless: true,
    viewport: { width: 1100, height: 820 },
    acceptDownloads: true,
  });
  const pageErrors = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") pageErrors.push("console: " + m.text());
    });

    await page.goto(tOrigin);
    await page.locator("#gate").waitFor({ state: "visible", timeout: 8000 });
    // 1) Focus the single input, ensure 4 visual cells exist.
    assert.equal(await page.locator(".otp-cell").count(), 4, "4 visual OTP cells");
    assert.ok(
      await page.locator(".otp-input").evaluate(
        (n) => n.hasAttribute("readonly") && n.getAttribute("inputmode") === "none",
      ),
      "PIN input is readonly + inputmode=none so phones never raise the native keyboard",
    );
    assert.equal(await page.locator("#pin-submit").isDisabled(), true, "submit disabled until 4 digits");
    // 2) Type the wrong PIN physically into the hidden input.
    const wrong = String((Number(fresh.pin) + 1) % 10000).padStart(4, "0");
    await page.locator("#otp-input").focus();
    await page.keyboard.type(wrong, { delay: 30 });
    // Auto-submits at 4 digits -> error state.
    await page.waitForFunction(() => /Wrong PIN/i.test(document.querySelector("#pin-status")?.textContent || ""), null, { timeout: 5000 });
    assert.ok(await page.evaluate(() => document.querySelector("#otp")?.classList.contains("is-error")), "OTP cells enter error state");
    assert.equal(await page.inputValue("#otp-input"), "", "input clears after failure");
    await page.waitForFunction(() => !document.querySelector("#otp")?.classList.contains("is-error"), null, { timeout: 3000 });
    // 3) Keypad input: digits render as dots, backspace and clear work.
    await page.locator('.key[data-key="1"]').click();
    await page.locator('.key[data-key="2"]').click();
    await page.locator('.key[data-key="3"]').click();
    assert.equal(await page.inputValue("#otp-input"), "123");
    assert.equal(await page.locator(".otp-cell.is-filled").count(), 3, "3 filled cells");
    assert.equal(await page.locator("#pin-submit").isDisabled(), true, "still disabled at 3 digits");
    await page.locator('.key[data-key="back"]').click();
    assert.equal(await page.inputValue("#otp-input"), "12", "backspace removes last digit");
    await page.locator('.key[data-key="clear"]').click();
    assert.equal(await page.inputValue("#otp-input"), "", "clear empties PIN");
    // 4) Enter the real PIN entirely via the keypad; it submits automatically.
    for (const ch of fresh.pin) await page.locator(`.key[data-key="${ch}"]`).click();
    await page.locator("#app").waitFor({ state: "visible", timeout: 8000 });
    console.log("  [ok] UI: PIN gate, wrong-PIN shake + message, keypad digits/back/clear, auto-submit");

    // 5) Library root: folder mosaic tiles appear; Show One previews load.
    await page.locator(".folder-tile").first().waitFor({ timeout: 8000 });
    const libTiles = await page.locator(".folder-tile .folder-name").allInnerTexts();
    assert.deepEqual(libTiles, ["Empty Folder", "Show One"], "library folders shown as folder tiles");
    // Root chips: Episode Desk + custom folder.
    const chips = await page.locator(".root-chip").allInnerTexts();
    assert.ok(chips.some((c) => /Episode Desk/.test(c)), "Episode Desk chip");
    assert.ok(chips.some((c) => /custom/.test(c)), "custom folder chip");
    // Wait for the preview mosaic on Show One (peeks into Season 1).
    await page.locator('.folder-tile:has-text("Show One") .mosaic-cell img').first().waitFor({ timeout: 8000 });
    const mosaicCount = await page.locator('.folder-tile:has-text("Show One") .mosaic-cell').count();
    assert.ok(mosaicCount >= 1 && mosaicCount <= 4, "folder mosaic has 1-4 preview cells");
    // Empty folder shows the empty-folder motif.
    const emptyTile = page.locator('.folder-tile:has-text("Empty Folder")');
    assert.equal(await emptyTile.locator(".mosaic-empty").count(), 1, "empty folder shows a folder-empty motif");
    // Breadcrumb shows Episode Desk.
    assert.match(await page.locator("#crumbs").innerText(), /Episode Desk/);
    console.log("  [ok] UI: folder board with real mosaics, empty-folder motif, root chips, breadcrumbs");

    // 6) Tap opens immediately; no action bar exists.
    assert.equal(await page.locator("#actionbar").count(), 0, "no action bar in the UI");
    const showTile = page.locator('.folder-tile:has-text("Show One")');
    await showTile.click();
    await page.locator('.folder-tile:has-text("Season 1")').waitFor({ timeout: 5000 });
    assert.match(await page.locator("#crumbs").innerText(), /Show One/);
    // Open a file tile with one click -> player.
    await page.locator('.file-tile:has-text("poster.png")').click();
    await page.locator("#player").waitFor({ state: "visible", timeout: 5000 });
    await page.locator("#player-image").waitFor({ state: "visible", timeout: 3000 });
    assert.equal(await page.locator("#player-title").innerText(), "poster.png");
    // Close player.
    await page.locator("#player-back").click();
    await page.locator("#app").waitFor({ state: "visible", timeout: 3000 });
    console.log("  [ok] UI: one-tap opens folders and files; no action bar");

    // 7) Right-click popover: Open + Download. Download saves real bytes.
    await page.locator('.folder-tile:has-text("Season 1")').click();
    await page.locator('.file-tile:has-text("Show One - E01.mp4")').waitFor({ timeout: 5000 });
    // CC badge indicates sidecar subtitles.
    assert.match(await page.locator('.file-tile:has-text("Show One - E01.mp4")').innerText(), /subtitle/i);
    const videoTileLoc = page.locator('.file-tile:has-text("Show One - E01.mp4")');
    await videoTileLoc.click({ button: "right" });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    const menuItems = await page.locator("#ctx-menu .ctx-item").allInnerTexts();
    assert.deepEqual(menuItems.map((m) => m.trim()), ["Play", "Download", "Mark watched"], "video popover has Play + Download + Mark watched");
    const dlWait = page.waitForEvent("download", { timeout: 8000 });
    await page.locator('#ctx-menu .ctx-item:has-text("Download")').click();
    const dl = await dlWait;
    assert.equal(dl.suggestedFilename(), "Show One - E01.mp4", "download keeps filename");
    const dlPath = await dl.path();
    const dlBytes = await readFile(dlPath);
    assert.equal(dlBytes.length, sampleMp4.length, "downloaded file matches source bytes");
    assert.equal(await page.locator("#ctx-menu").isVisible(), false, "popover closes after action");
    // Folder right-click popover has only Open.
    await page.locator('.crumb:has-text("Episode Desk")').click();
    await page.locator('.folder-tile:has-text("Show One")').waitFor({ timeout: 5000 });
    await page.locator('.folder-tile:has-text("Show One")').click({ button: "right" });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    const folderItems = await page.locator("#ctx-menu .ctx-item").allInnerTexts();
    assert.deepEqual(folderItems.map((m) => m.trim()), ["Open", "Download as ZIP"], "folder popover has Open + Download as ZIP");
    await page.keyboard.press("Escape");
    await page.locator("#ctx-menu").waitFor({ state: "hidden", timeout: 3000 });
    // Long-press (touch) opens the same popover.
    await page.evaluate(() => {
      const tile = [...document.querySelectorAll(".folder-tile")].find((t) => t.textContent.includes("Show One"));
      const r = tile.getBoundingClientRect();
      const opts = { bubbles: true, pointerType: "touch", pointerId: 7, clientX: r.left + 20, clientY: r.top + 20, isPrimary: true };
      tile.dispatchEvent(new PointerEvent("pointerdown", opts));
    });
    await page.locator("#ctx-menu").waitFor({ state: "visible", timeout: 3000 });
    await page.evaluate(() => {
      const tile = document.querySelector(".folder-tile.is-menu-open");
      tile?.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch", pointerId: 7 }));
    });
    // Releasing the finger keeps the popover open; clicking another tile
    // dismisses the popover without activating the tile under the pointer.
    await page.locator('.folder-tile:has-text("Empty Folder")').click();
    await page.locator("#ctx-menu").waitFor({ state: "hidden", timeout: 3000 });
    assert.equal(await page.locator('.folder-tile:has-text("Show One")').count(), 1, "dismissing popover does not activate the clicked tile");
    await delay(400);
    console.log("  [ok] UI: right-click + long-press popover (Play/Download, Open); bytes verified");

    await page.locator('.folder-tile:has-text("Show One")').click();
    await page.locator('.folder-tile:has-text("Season 1")').click();
    await page.locator('.file-tile:has-text("Show One - E01.mp4")').waitFor({ timeout: 5000 });
    // 8) Layout toggle + sort + filter. The topbar controls now live inside
    //    the consolidated Appearance popover (#btn-appearance).
    const openControls = async () => {
      await page.locator("#btn-appearance").click();
      await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 2000 });
    };
    await openControls();
    await page.locator("#btn-layout").click();
    assert.ok(await page.evaluate(() => document.body.classList.contains("view-list")), "list layout applied");
    await openControls();
    await page.locator("#btn-layout").click();
    assert.ok(!(await page.evaluate(() => document.body.classList.contains("view-list"))), "grid layout restored");
    await openControls();
    await page.locator("#btn-sort").click();
    const namesDesc = await page.locator(".file-tile .file-name").allInnerTexts();
    assert.deepEqual(namesDesc, [...namesDesc].sort((a, b) => b.localeCompare(a, undefined, { numeric: true, sensitivity: "base" })), "sort descending");
    await openControls();
    await page.locator("#btn-sort").click();
    await page.locator("#filter").fill("E02");
    assert.equal(await page.locator(".file-tile").count(), 1, "filter narrows files");
    assert.match(await page.locator(".file-tile .file-name").innerText(), /E02/);
    await page.locator("#filter-clear").waitFor({ state: "visible", timeout: 2000 });
    await page.locator("#filter-clear").click();
    assert.equal(await page.locator("#filter").inputValue(), "", "clear button empties filter");
    assert.equal(await page.locator(".file-tile").count(), 2, "clear button restores all files");
    assert.equal(await page.locator("#filter-clear").isVisible(), false, "clear button hides when empty");
    console.log("  [ok] UI: grid/list toggle, sort direction, in-folder filter + clear button");

    // 9) Video player opens and streams the right URL (playable in Chromium).
    const videoTile = page.locator('.file-tile:has-text("Show One - E01.mp4")');
    await videoTile.click();
    await page.locator("#player-video").waitFor({ state: "visible", timeout: 5000 });
    const vSrc = await page.locator("#player-video").getAttribute("src");
    assert.match(vSrc || "", /\/api\/stream\?.*root=/);
    // Browser Back closes the player instead of leaving the theater.
    await page.goBack();
    await page.locator("#app").waitFor({ state: "visible", timeout: 3000 });
    assert.equal(await page.locator("#player").isVisible(), false, "browser Back closes the player");
    // Reopen and close with the in-player Back button.
    await videoTile.click();
    await page.locator("#player-video").waitFor({ state: "visible", timeout: 5000 });
    // The title bar fades with the video overlay; wake it before clicking Back.
    const backHidden = await page
      .locator("#player")
      .evaluate((el) => (el.classList.contains("kind-video") || el.classList.contains("kind-audio")) && !el.classList.contains("ui-visible"))
      .catch(() => false);
    if (backHidden) {
      const sbox = await page.locator("#player-stage").boundingBox();
      if (sbox) {
        await page.mouse.move(sbox.x + sbox.width * 0.5, sbox.y + sbox.height * 0.5);
        await page.waitForFunction(
          () => document.querySelector("#player")?.classList.contains("ui-visible"),
          null,
          { timeout: 2000 },
        );
      }
    }
    await page.locator("#player-back").click();
    await page.locator("#app").waitFor({ state: "visible", timeout: 3000 });
    console.log("  [ok] UI: video player opens wired to /api/stream; Back button + browser Back close it");

    // 10) Breadcrumb navigation + back button + custom folder root.
    await page.locator('.crumb:has-text("Episode Desk")').click();
    await page.locator('.folder-tile:has-text("Show One")').waitFor({ timeout: 5000 });
    await page.locator('.root-chip:has-text("custom")').click();
    await page.locator('.folder-tile:has-text("Movies")').waitFor({ timeout: 5000 });
    await page.locator('.folder-tile:has-text("Movies")').click();
    await page.locator('.file-tile:has-text("clip.mkv")').waitFor({ timeout: 5000 });
    assert.match(await page.locator('.file-tile:has-text("clip.mkv")').innerText(), /convert/i, "non-native mkv flagged for conversion");
    assert.ok(await page.locator('.file-tile:has-text("book.pdf")').count() === 1, "pdf listed");
    await page.locator("#nav-back").click();
    await page.locator('.folder-tile:has-text("Movies")').waitFor({ timeout: 5000 });
    console.log("  [ok] UI: breadcrumbs, back, custom folder navigation, mkv conversion badge");

    // 10b) Live root sync: revoking the custom folder in desk preferences while
    // the theater is open falls back to the library when the tab regains focus.
    await post("/api/preferences", { theaterFolders: [] });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator('.root-chip:has-text("custom")').waitFor({ state: "detached", timeout: 5000 });
    await page.locator('.folder-tile:has-text("Show One")').waitFor({ timeout: 5000 });
    assert.ok(await page.locator("#app").isVisible(), "theater stays usable after root revocation");
    console.log("  [ok] UI: revoked root disappears live and falls back to Episode Desk");

    // 11) Reload keeps the session; lock returns to the gate.
    await page.reload();
    await page.locator("#app").waitFor({ state: "visible", timeout: 8000 });
    assert.equal(await page.locator("#gate").isVisible(), false, "session remembered across reload");
    await page.locator("#btn-appearance").click();
    await page.locator("#appearance-pop").waitFor({ state: "visible", timeout: 2000 });
    await page.locator("#btn-logout").click();
    await page.locator("#gate").waitFor({ state: "visible", timeout: 5000 });
    assert.equal(await page.locator("#app").isVisible(), false, "lock hides app");
    console.log("  [ok] UI: session survives reload; Lock returns to PIN gate");

    // 12) Desk UI: icon-only theater button states, minimal Allow access tabs,
    // modern settings power switch, and no paste-path input.
    const deskPage = await context.newPage();
    deskPage.on("pageerror", (e) => pageErrors.push("desk: " + String(e)));
    await deskPage.goto(appOrigin);
    await deskPage.getByRole("button", { name: /Turn off theater/i }).waitFor({ timeout: 10000 });
    const theaterBtn = deskPage.locator(".theater-nav-btn");
    assert.equal(await theaterBtn.getAttribute("aria-pressed"), "true", "theater icon shows active state when on");
    assert.equal((await theaterBtn.innerText()).trim(), "", "theater button is icon-only (no label text)");
    assert.equal(await theaterBtn.locator("svg").count(), 1, "theater button has its icon");
    assert.ok(await theaterBtn.locator(".theater-nav-dot").count() === 1, "live dot shown when on");
    // Queue button keeps its label on desktop width and folds to icon-only on smaller screens.
    assert.match(await deskPage.locator(".queue-trigger-btn").innerText(), /Queue/, "Queue label visible at desktop width");
    await deskPage.setViewportSize({ width: 560, height: 800 });
    await deskPage.waitForTimeout(200);
    const queueLabelDisplay = await deskPage.locator(".queue-btn-label").evaluate((el) => getComputedStyle(el).display);
    assert.equal(queueLabelDisplay, "none", "Queue label collapses on smaller screens");
    assert.ok(await deskPage.locator(".queue-trigger-btn svg").count() >= 1, "Queue icon stays visible on smaller screens");
    await deskPage.setViewportSize({ width: 1100, height: 820 });
    await deskPage.waitForTimeout(200);
    assert.notEqual(await deskPage.locator(".queue-btn-label").evaluate((el) => getComputedStyle(el).display), "none", "Queue label returns on wide screens");
    await deskPage.route("**/api/theater/toggle", async (route) => {
      await new Promise((r) => setTimeout(r, 500));
      await route.continue();
    });
    await theaterBtn.click();
    await deskPage.waitForTimeout(120);
    assert.equal(await theaterBtn.getAttribute("aria-busy"), "true", "theater button reports busy while turning off");
    assert.equal(await theaterBtn.locator(".peak-spin").count(), 1, "spinner shown while busy");
    await deskPage.getByRole("button", { name: /Turn on theater/i }).waitFor({ timeout: 5000 });
    assert.equal(await theaterBtn.getAttribute("aria-pressed"), "false", "theater icon returns to idle state");
    await deskPage.unroute("**/api/theater/toggle");
    await theaterBtn.click();
    await deskPage.getByRole("button", { name: /Turn off theater/i }).waitFor({ timeout: 5000 });
    assert.equal(await theaterBtn.getAttribute("aria-pressed"), "true", "theater icon turns theater back on");

    // Settings: modern power switch + Allow access tabs + no paste input.
    await deskPage.getByRole("button", { name: "Settings" }).click();
    await deskPage.locator(".side-drawer").waitFor({ timeout: 5000 });
    const theaterSettings = deskPage.locator(".theater-settings");
    await theaterSettings.scrollIntoViewIfNeeded();
    assert.equal(await theaterSettings.locator(".theater-power").count(), 1, "settings theater power switch present");
    assert.equal(await theaterSettings.locator(".theater-power").getAttribute("aria-checked"), "true", "settings switch reflects on state");
    assert.equal(await theaterSettings.locator("input").count(), 0, "no paste-path input in settings");
    assert.equal(await theaterSettings.locator(".theater-add-btn").count(), 1, "browse-only Add folder button present");
    assert.equal(await theaterSettings.locator(".settings-label", { hasText: "Allow access" }).count(), 1, "Allow access label present");
    const segButtons = await theaterSettings.locator(".theater-access-seg button").allInnerTexts();
    assert.deepEqual(segButtons.map((t) => t.trim()), ["Folders", "Everything on my PC"], "Allow access tabs");
    const settingsText = await theaterSettings.innerText();
    assert.ok(!/Subfolders are included|Only allow folders|private screening room|Every video, image, audio file/i.test(settingsText), "no verbose explanations remain");
    // The settings switch turns the theater off and back on with busy feedback.
    const power = theaterSettings.locator(".theater-power");
    await power.click();
    await deskPage.waitForTimeout(120);
    assert.equal(await power.getAttribute("aria-checked"), "false", "settings switch turns theater off");
    await deskPage.getByRole("button", { name: /Turn on theater/i }).waitFor({ timeout: 5000 });
    await power.click();
    await deskPage.waitForTimeout(600);
    assert.equal(await power.getAttribute("aria-checked"), "true", "settings switch turns theater back on");
    // Tabs still persist preferences.
    await theaterSettings.locator('.theater-access-seg button:has-text("Everything on my PC")').click();
    await deskPage.waitForTimeout(900);
    const stateAfterAll = await (await fetch(appOrigin + "/api/state")).json();
    assert.equal(stateAfterAll.preferences.theaterAll, true, "Everything on my PC tab saves theaterAll");
    await theaterSettings.locator('.theater-access-seg button:has-text("Folders")').click();
    await deskPage.waitForTimeout(900);
    const stateAfterFolders = await (await fetch(appOrigin + "/api/state")).json();
    assert.equal(stateAfterFolders.preferences.theaterAll, false, "Folders tab saves theaterAll=false");
    await deskPage.close();
    console.log("  [ok] desk UI: icon-only theater button (busy/on/off) + settings power switch + Allow access tabs + no paste input");

    assert.deepEqual(pageErrors.filter((e) => !/Failed to load resource/.test(e)), [], "Zero runtime page errors");
    console.log("PASS: Firn Theater — redesigned PIN/OTP gate, keypad, folder-explorer UI, access scopes, streaming & conversion verified!");
  } finally {
    await context.close();
  }
} finally {
  desk.server.closeAllConnections();
  await desk.stop();
}
