import { existsSync } from "node:fs";
import { copyFile, mkdir, open, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clickControl, createBraveSession } from "./brave-session.mjs";
import { downloadFilesFromTab } from "./brave-download.mjs";
import {
  connectionCountFor,
  directPartPath,
  streamParallelVideo,
} from "./fast-download.mjs";
import { fetchSignedUrls, lookupSignedUrls } from "./movies-catalog.mjs";
import { downloadDir } from "./runner.mjs";
import { saveVideo } from "./save-video.mjs";

// Upgrade #1 + #2: Direct BFF Stream Engine with HTTP Range byte-level resume.
// Streams the signed CDN MP4 and subtitle URLs straight from Node, skipping the
// browser UI clicks entirely. Returns { fallback: true } when the signed URL is
// missing, VIP-locked, or the CDN answers 403/404 so the caller can run the CDP
// UI path instead.
const DIRECT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function pickDirectDownload(entry, job) {
  const unlocked = (entry.downloads || [])
    .filter((d) => !d.vipLocked && d.url && /^https?:\/\//i.test(d.url))
    .sort((a, b) => b.resolution - a.resolution);
  if (!unlocked.length) return null;
  const ranked = unlocked.filter((d) =>
    job.fallback ? d.resolution <= job.quality : d.resolution === job.quality,
  );
  return ranked[0] || (job.fallback ? unlocked.at(-1) : null) || null;
}

function matchDirectCaptions(entry, wantedSubs) {
  const captions = entry.captions || [];
  const out = [];
  for (const req of wantedSubs) {
    const code = String(req.lang || "").toLowerCase();
    const lbl = String(req.label || "").toLowerCase();
    const cap =
      captions.find((c) => String(c.lan || "").toLowerCase() === code && c.url) ||
      captions.find(
        (c) => lbl && String(c.lanName || "").trim().toLowerCase() === lbl && c.url,
      ) ||
      captions.find(
        (c) => lbl && String(c.lanName || "").toLowerCase().includes(lbl) && c.url,
      );
    if (!cap) return null;
    out.push({
      ext: /\.vtt(\?|$)/i.test(cap.url) ? "vtt" : "srt",
      lang: cap.lan || req.lang,
      label: cap.lanName || req.label,
      url: cap.url,
    });
  }
  return out;
}

async function fetchDirectCaption(cap, headers, signal) {
  const res = await fetch(cap.url, {
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!res.ok) throw Error(`Subtitle download failed (HTTP ${res.status}).`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw Error("Subtitle download was empty.");
  return buf;
}

async function streamDirectVideo({
  url,
  headers,
  partPath,
  signal,
  stallTimeoutMs,
  speedLimitBytesPerSec,
  onProgress,
  expectedBytes,
}) {
  await mkdir(path.dirname(partPath), { recursive: true });
  let existing = 0;
  try {
    existing = (await stat(partPath)).size;
  } catch {
    existing = 0;
  }

  const baseHeaders = { ...headers };
  if (existing > 0) baseHeaders.Range = `bytes=${existing}-`;

  // Bound only the connect/headers phase: once headers arrive, the stall
  // watchdog in consumeStream owns liveness so a multi-GB stream can run long.
  const connectController = new AbortController();
  const connectTimer = setTimeout(() => connectController.abort(), 45000);
  const onOuterAbortConnect = () => connectController.abort(signal.reason);
  if (signal.aborted) connectController.abort(signal.reason);
  else signal.addEventListener("abort", onOuterAbortConnect, { once: true });
  let res;
  try {
    res = await fetch(url, {
      headers: baseHeaders,
      signal: AbortSignal.any([signal, connectController.signal]),
    });
  } catch (err) {
    if (signal.aborted) throw err;
    const e = Error(`Direct stream could not connect: ${err.message}`);
    e.transient = true;
    throw e;
  } finally {
    clearTimeout(connectTimer);
    signal.removeEventListener("abort", onOuterAbortConnect);
  }

  // 403/404/410 on the signed URL means the CDN wants the browser session;
  // let the caller fall back to the CDP UI path.
  if ([401, 403, 404, 410].includes(res.status)) {
    await res.body?.cancel().catch(() => {});
    return { fallback: true, status: res.status };
  }

  let offset = existing;
  let mode = "a";
  if (res.status === 206) {
    const cr = res.headers.get("content-range") || "";
    const m = /bytes\s+(\d+)-/i.exec(cr);
    if (!m || Number(m[1]) !== existing) {
      await res.body?.cancel().catch(() => {});
      // Server answered a different range than we asked for: start clean.
      offset = 0;
      await unlink(partPath).catch(() => {});
      const retry = await fetch(url, { headers, signal });
      if (!retry.ok) {
        if ([401, 403, 404, 410].includes(retry.status)) {
          await retry.body?.cancel().catch(() => {});
          return { fallback: true, status: retry.status };
        }
        throw Error(`Direct stream failed (HTTP ${retry.status}).`);
      }
      return await consumeStream(retry, {
        partPath,
        offset: 0,
        mode: "w",
        signal,
        stallTimeoutMs,
        speedLimitBytesPerSec,
        onProgress,
        expectedBytes,
      });
    }
    mode = "a";
  } else if (res.status === 200) {
    // Server ignored the Range header: restart from byte 0.
    offset = 0;
    mode = "w";
  } else {
    await res.body?.cancel().catch(() => {});
    throw Error(`Direct stream failed (HTTP ${res.status}).`);
  }

  return await consumeStream(res, {
    partPath,
    offset,
    mode,
    signal,
    stallTimeoutMs,
    speedLimitBytesPerSec,
    onProgress,
    expectedBytes,
  });
}

async function consumeStream(
  res,
  { partPath, offset, mode, signal, stallTimeoutMs, speedLimitBytesPerSec, onProgress, expectedBytes },
) {
  const contentLength = Number(res.headers.get("content-length") || 0);
  const knownTotal = contentLength > 0;
  const totalBytes = knownTotal ? offset + contentLength : expectedBytes || 0;
  let received = offset;
  const fh = await open(partPath, mode);
  const startedAt = Date.now();
  let lastEmit = 0;
  let lastByteAt = Date.now();
  const speedSamples = [{ at: startedAt, bytes: received }];
  const throttle = speedLimitBytesPerSec > 0 ? speedLimitBytesPerSec : 0;
  const throttleStart = Date.now();
  const throttleStartBytes = received;

  const emit = (force = false) => {
    if (typeof onProgress !== "function") return;
    const now = Date.now();
    if (!force && now - lastEmit < 220) return;
    lastEmit = now;
    speedSamples.push({ at: now, bytes: received });
    while (speedSamples.length > 2 && now - speedSamples[0].at > 3500) speedSamples.shift();
    let bytesPerSec = 0;
    if (speedSamples.length >= 2) {
      const oldest = speedSamples[0];
      const dt = (now - oldest.at) / 1000;
      if (dt >= 0.15) bytesPerSec = Math.max(0, (received - oldest.bytes) / dt);
    }
    const percent = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : null;
    const etaSeconds =
      totalBytes > received && bytesPerSec > 0
        ? Math.max(1, Math.ceil((totalBytes - received) / bytesPerSec))
        : null;
    onProgress({
      receivedBytes: received,
      totalBytes,
      bytesPerSec: Math.round(bytesPerSec),
      etaSeconds,
      percent,
    });
  };

  let stallTimer = null;
  let stalled = false;
  const stallController = new AbortController();
  const onOuterAbort = () => stallController.abort(signal.reason);
  if (signal.aborted) stallController.abort(signal.reason);
  else signal.addEventListener("abort", onOuterAbort, { once: true });
  // One reusable abort promise for the whole read loop (the old code attached
  // a fresh abort listener per chunk and never removed them).
  let rejectAbort = null;
  const abortPromise = new Promise((_, reject) => {
    rejectAbort = reject;
  });
  abortPromise.catch(() => {});
  const onStallAbort = () =>
    rejectAbort?.(stallController.signal.reason || new Error("aborted"));
  if (stallController.signal.aborted) onStallAbort();
  else stallController.signal.addEventListener("abort", onStallAbort, { once: true });
  const armStall = () => {
    if (!stallTimeoutMs || stallTimeoutMs <= 0) return;
    if (stallTimer) clearInterval(stallTimer);
    stallTimer = setInterval(() => {
      if (Date.now() - lastByteAt > stallTimeoutMs) {
        stalled = true;
        stallController.abort();
      }
    }, Math.max(150, Math.min(2000, Math.floor(stallTimeoutMs / 3))));
  };

  try {
    emit(true);
    armStall();
    const reader = res.body?.getReader();
    if (!reader) throw Error("Direct stream returned no body.");
    for (;;) {
      signal.throwIfAborted();
      let chunk;
      try {
        chunk = await Promise.race([reader.read(), abortPromise]);
      } catch (readErr) {
        await reader.cancel().catch(() => {});
        if (stalled) {
          const secs = Math.max(1, Math.round(stallTimeoutMs / 1000));
          throw Object.assign(
            Error(`Download stream stalled with no byte progress for ${secs}s.`),
            { code: "STREAM_STALLED", transient: true },
          );
        }
        throw readErr;
      }
      const { value, done } = chunk;
      if (done) break;
      if (!value || !value.length) continue;
      lastByteAt = Date.now();
      await fh.write(value);
      received += value.length;
      // Bandwidth cap: pace the reader so background downloads stay polite.
      if (throttle > 0) {
        const elapsedSec = (Date.now() - throttleStart) / 1000;
        const targetSec = (received - throttleStartBytes) / throttle;
        if (targetSec > elapsedSec) {
          await sleep(Math.min(1000, Math.round((targetSec - elapsedSec) * 1000)), undefined, {
            signal: stallController.signal,
          }).catch(() => {});
        }
      }
      emit();
    }
    emit(true);
    if (knownTotal && received < totalBytes) {
      throw Object.assign(
        Error(`Direct stream ended early (${received} of ${totalBytes} bytes).`),
        { transient: true },
      );
    }
    return { fallback: false, filePath: partPath, bytes: received, quality: null };
  } catch (err) {
    await res.body?.cancel().catch(() => {});
    throw err;
  } finally {
    if (stallTimer) clearInterval(stallTimer);
    stallController.signal.removeEventListener("abort", onStallAbort);
    signal.removeEventListener("abort", onOuterAbort);
    await fh.close().catch(() => {});
  }
}

async function tryDirectMovieDownload({
  job,
  jobKey,
  destination,
  ffmpegBin,
  signal,
  stallTimeoutMs,
  speedLimitBytesPerSec,
  onStep,
  onProgress,
}) {
  // Exact episode slot first; otherwise ask the BFF for this episode's signed
  // URL directly (never reuse another episode's signed link).
  let entry = lookupSignedUrls({
    detailPath: job.detailPath,
    season: job.season,
    episode: job.episode,
    isMovie: job.isMovie,
    exact: true,
  });
  if (!entry) {
    entry = await fetchSignedUrls({
      detailPath: job.detailPath,
      subjectId: job.subjectId,
      season: job.isMovie ? 0 : job.season || 0,
      episode: job.isMovie ? 0 : job.episode || 1,
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    }).catch(() => null);
  }
  if (!entry) return { fallback: true, reason: "no-signed-url" };
  const picked = pickDirectDownload(entry, job);
  if (!picked) return { fallback: true, reason: "no-unlocked-quality" };

  const captionSpecs = matchDirectCaptions(entry, job.subtitles || []);
  if (captionSpecs === null) return { fallback: true, reason: "missing-caption-url" };

  // Referer/Origin are required by the CDN; derive from the signed URL's origin
  // when we do not know the site origin (fixtures are localhost).
  const urlOrigin = new URL(picked.url).origin;
  const headers = {
    "User-Agent": DIRECT_UA,
    Accept: "*/*",
    Referer: `${urlOrigin}/`,
    Origin: urlOrigin,
  };

  onStep(3, `Streaming ${picked.resolution}p directly${captionSpecs.length ? ` + ${captionSpecs.length} subtitle${captionSpecs.length === 1 ? "" : "s"}` : ""}.`, false);

  const partPath = directPartPath(destination, jobKey);
  const connections = connectionCountFor(job.acceleration);
  // A legacy partial (from a sequential stream or an interrupted browser
  // download) has no chunk map, so it resumes sequentially with one Range
  // request. A part with a sidecar map resumes inside the parallel engine.
  let hasExistingPart = false;
  try {
    hasExistingPart = (await stat(partPath)).size > 0;
  } catch {
    hasExistingPart = false;
  }
  let hasChunkMap = false;
  try {
    hasChunkMap = (await stat(`${partPath}.json`)).size > 0;
  } catch {
    hasChunkMap = false;
  }
  // A parallel part with a sidecar chunk map is not append-compatible with the
  // sequential stream. When the parallel path is unavailable (single connection
  // or a bandwidth cap), drop the parallel artifacts so the sequential stream
  // starts clean instead of trying to resume mid-file.
  const parallelDisabled = connections <= 1 || speedLimitBytesPerSec > 0;
  if (parallelDisabled && hasChunkMap) {
    await unlink(partPath).catch(() => {});
    await unlink(`${partPath}.json`).catch(() => {});
    hasExistingPart = false;
    hasChunkMap = false;
  }
  let video = null;
  if (connections > 1 && !speedLimitBytesPerSec && (!hasExistingPart || hasChunkMap)) {
    onStep(
      3,
      `Turbo streaming ${picked.resolution}p over ${connections} parallel connections…`,
      false,
    );
    const parallel = await streamParallelVideo({
      url: picked.url,
      headers,
      partPath,
      signal,
      stallTimeoutMs,
      speedLimitBytesPerSec,
      onProgress,
      expectedBytes: picked.resolution === job.quality ? job.expectedBytes : 0,
      connections,
    });
    if (parallel.status === "done") {
      video = { fallback: false, filePath: parallel.filePath, bytes: parallel.bytes };
    } else if (parallel.status === "denied") {
      return { fallback: true, status: parallel.httpStatus };
    } else if (hasChunkMap) {
      // The parallel engine could not run (e.g. probe failed). If the previous
      // part had a chunk map it was written by the parallel engine (possibly
      // sparse), so clear it before falling back to sequential append-resume.
      await unlink(partPath).catch(() => {});
      await unlink(`${partPath}.json`).catch(() => {});
    }
  }
  if (!video) {
    video = await streamDirectVideo({
      url: picked.url,
      headers,
      partPath,
      signal,
      stallTimeoutMs,
      speedLimitBytesPerSec,
      onProgress,
      expectedBytes: picked.resolution === job.quality ? job.expectedBytes : 0,
    });
  }
  if (video.fallback) return video;

  const subSpecs = [];
  const fetchedSubs = await Promise.allSettled(
    captionSpecs.map(async (cap) => {
      const bytes = await fetchDirectCaption(cap, headers, signal);
      return { cap, bytes };
    }),
  );
  for (const result of fetchedSubs) {
    if (result.status === "rejected") throw result.reason;
    const { cap, bytes } = result.value;
    subSpecs.push({
      ext: cap.ext,
      lang: cap.lang,
      label: cap.label,
      write: async (target) => {
        await writeFile(target, bytes);
      },
    });
  }

  const saved = await saveVideo({
    destination,
    title: job.title,
    episode: job.episode,
    season: job.isMovie ? null : job.season || null,
    isMovie: job.isMovie,
    quality: picked.resolution,
    audio: null,
    subtitles: subSpecs,
    muxSubtitles: Boolean(job.muxSubtitles),
    ...(ffmpegBin ? { ffmpegBin } : {}),
    signal,
    write: async (videoTarget) => {
      await rename(partPath, videoTarget);
    },
  });
  await unlink(partPath).catch(() => {});
  return { fallback: false, saved };
}

function normalizeSubtitleSpecs(input) {
  const out = [];
  const seen = new Set();

  if (Array.isArray(input.subtitles)) {
    for (const raw of input.subtitles) {
      if (!raw) continue;
      const lang = String(raw.lang ?? raw.lan ?? "").trim();
      if (!lang || lang.toLowerCase() === "none") continue;
      const lower = lang.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const label = String(raw.label ?? raw.lanName ?? lang).trim() || lang;
      out.push({ lang, label });
    }
    return out;
  }

  const rawSubLang =
    input.subtitleLang === undefined ? "en" : String(input.subtitleLang ?? "").trim();
  if (!rawSubLang || rawSubLang.toLowerCase() === "none") {
    return [];
  }
  const label = input.subtitleLabel
    ? String(input.subtitleLabel).trim()
    : rawSubLang === "en"
      ? "English"
      : rawSubLang;
  return [{ lang: rawSubLang, label }];
}

export function validateMovieJob(input) {
  const title = String(input.title ?? "").trim();
  const episode = Number(input.episode ?? 1);
  const season =
    input.season == null || input.season === ""
      ? 0
      : Math.max(0, Math.trunc(Number(input.season) || 0));
  const quality = Number(input.quality ?? 1080);
  if (!title || title.length > 200)
    throw Error("Enter a movie or series title of 1–200 characters.");
  if (!Number.isSafeInteger(episode) || episode < 1 || episode > 99999)
    throw Error("Enter a valid episode number.");
  if (![2160, 1080, 720, 480, 360].includes(quality))
    throw Error("Choose a supported resolution.");
  const fallback = input.fallback ?? true;
  if (typeof fallback !== "boolean")
    throw Error("Choose a valid fallback setting.");

  const subtitles = normalizeSubtitleSpecs(input);
  const subtitleLang = subtitles[0]?.lang ?? null;
  const subtitleLabel = subtitles[0]?.label ?? null;
  const expectedBytesNum = Number(input.expectedBytes);

  return {
    provider: "movies",
    title,
    episode,
    season,
    isMovie: Boolean(input.isMovie),
    seasonSubfolder: Boolean(input.seasonSubfolder),
    quality,
    audio: "sub",
    fallback,
    subtitleLang,
    subtitleLabel,
    subtitles,
    muxSubtitles: Boolean(input.muxSubtitles),
    ...(Number.isFinite(expectedBytesNum) && expectedBytesNum > 0
      ? { expectedBytes: expectedBytesNum }
      : {}),
    detailPath: input.detailPath ? String(input.detailPath).trim() : "",
    subjectId: input.subjectId ? String(input.subjectId).trim() : "",
    searchQuery: input.searchQuery ? String(input.searchQuery).trim() : title,
    batchEpisodes: Array.isArray(input.batchEpisodes)
      ? input.batchEpisodes
          .map((n) => Number(n))
          .filter((n) => Number.isSafeInteger(n) && n >= 1)
      : [episode],
  };
}

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

async function isChallenge(page) {
  const { title, body } = await page
    .evaluate(() => ({
      title: document.title || "",
      body: (document.body?.innerText || document.body?.textContent || "").slice(
        0,
        1600,
      ),
    }))
    .catch(() => ({ title: "", body: "" }));
  return (
    /just a moment|checking your browser|security verification/i.test(title) ||
    /verify (?:that )?you are human|performing security verification|checking (?:if )?(?:the site connection|your browser)/i.test(
      body,
    )
  );
}

async function detectVideoMagic(filePath) {
  try {
    const fd = await open(filePath, "r");
    const header = Buffer.alloc(32);
    try {
      const { bytesRead } = await fd.read(header, 0, 32, 0);
      if (bytesRead < 12) return false;
      return (
        header.toString("ascii", 4, 8) === "ftyp" ||
        header.readUInt32BE(0) === 0x1a45dfa3
      );
    } finally {
      await fd.close();
    }
  } catch {
    return false;
  }
}

async function classifyDownloadedFiles(files, requestedSubtitles = []) {
  let video = null;
  const rawSubs = [];

  for (const item of files) {
    const isVideo = await detectVideoMagic(item.filePath);
    if (isVideo) {
      if (!video) video = item;
      continue;
    }
    const lowerName = (item.suggestedFilename || "").toLowerCase();
    const ext =
      lowerName.endsWith(".vtt") || /\.vtt(\?|$)/i.test(item.url) ? "vtt" : "srt";
    rawSubs.push({ ...item, ext });
  }

  // Pair each downloaded subtitle file with its matching requested language
  const matchedSubs = [];
  const usedRequested = new Set();

  for (const subFile of rawSubs) {
    const hint = `${subFile.suggestedFilename || ""} ${subFile.url || ""}`.toLowerCase();
    let matchIdx = requestedSubtitles.findIndex((req, idx) => {
      if (usedRequested.has(idx)) return false;
      const code = String(req.lang || "").toLowerCase();
      const lbl = String(req.label || "").toLowerCase();
      return (
        (code &&
          new RegExp(`(?:^|[_\\-.\\/])${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[_\\-.\\/]|$)`).test(
            hint,
          )) ||
        (lbl && hint.includes(lbl))
      );
    });
    if (matchIdx < 0) {
      matchIdx = requestedSubtitles.findIndex((_, idx) => !usedRequested.has(idx));
    }
    const spec =
      matchIdx >= 0
        ? requestedSubtitles[matchIdx]
        : { lang: "sub", label: `Subtitle ${matchedSubs.length + 1}` };
    if (matchIdx >= 0) usedRequested.add(matchIdx);
    matchedSubs.push({
      ...subFile,
      lang: spec.lang,
      label: spec.label,
    });
  }

  return { video, subtitles: matchedSubs };
}

async function fetchMissingSubtitlesFromBff(page, job, alreadyMatchedLangs) {
  const missingSpecs = (job.subtitles || []).filter(
    (s) => !alreadyMatchedLangs.has(String(s.lang || "").toLowerCase()),
  );
  if (!missingSpecs.length) return [];

  const fetched = await page
    .evaluate(
      async ({ subjectId, detailPath, se, ep, isMovie, wanted }) => {
        try {
          const origin = location.origin;
          const base =
            origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost")
              ? origin
              : "https://h5-api.aoneroom.com";

          let token = "";
          try {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              const v = localStorage.getItem(k || "") || "";
              if (/^eyJ[A-Za-z0-9_-]+\./.test(v)) {
                token = v;
                break;
              }
              if (v.startsWith("{") && v.includes("token")) {
                const parsed = JSON.parse(v);
                if (typeof parsed.token === "string" && parsed.token) {
                  token = parsed.token;
                  break;
                }
              }
            }
          } catch {}

          if (!token) {
            const cc = await fetch(`${base}/wefeed-h5api-bff/country-code`, {
              credentials: "include",
            }).catch(() => null);
            const xUser = cc?.headers?.get("x-user");
            if (xUser) {
              try {
                token = JSON.parse(xUser).token || "";
              } catch {
                token = xUser;
              }
            }
          }

          const headers = {
            Accept: "application/json",
            "x-request-lang": "en",
            "x-client-info": JSON.stringify({
              timezone: "UTC",
            }),
          };
          if (token) headers.Authorization = `Bearer ${token}`;

          let resolvedId = subjectId;
          if (!resolvedId && detailPath) {
            const dRes = await fetch(
              `${base}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
              { headers, credentials: "include" },
            ).catch(() => null);
            if (dRes?.ok) {
              const dj = await dRes.json().catch(() => null);
              resolvedId = String(
                dj?.data?.subject?.subjectId || dj?.data?.subjectId || "",
              );
            }
          }
          if (!resolvedId) return [];

          const params = new URLSearchParams({
            subjectId: resolvedId,
            se: String(isMovie ? 0 : se),
            ep: String(isMovie ? 0 : ep),
            detailPath: detailPath || "",
          });
          params.set("supportCodecs[h264]", "1");
          const dlRes = await fetch(
            `${base}/wefeed-h5api-bff/subject/download?${params.toString()}`,
            { headers, credentials: "include" },
          ).catch(() => null);
          if (!dlRes?.ok) return [];
          const dlJson = await dlRes.json().catch(() => null);
          const captions = Array.isArray(dlJson?.data?.captions)
            ? dlJson.data.captions
            : [];

          const results = [];
          const fetched = await Promise.all(
            wanted.map(async (req) => {
              const code = String(req.lang || "").toLowerCase();
              const lbl = String(req.label || "").toLowerCase();
              const cap =
                captions.find((c) => String(c.lan || "").toLowerCase() === code) ||
                captions.find(
                  (c) => String(c.lanName || "").trim().toLowerCase() === lbl,
                ) ||
                captions.find((c) =>
                  String(c.lanName || "")
                    .toLowerCase()
                    .includes(lbl),
                );
              if (!cap?.url) return null;

              const subRes = await fetch(cap.url).catch(() => null);
              if (!subRes?.ok) return null;
              const buf = new Uint8Array(await subRes.arrayBuffer());
              if (!buf.byteLength) return null;
              // Upgrade #16: chunked fromCharCode avoids the O(N²) byte-by-byte
              // string concat; 0x8000-sized spread stays far below the argument
              // limit while keeping base64 encoding in one pass.
              let binary = "";
              for (let i = 0; i < buf.byteLength; i += 0x8000) {
                binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
              }
              return {
                lang: cap.lan || req.lang,
                label: cap.lanName || req.label,
                ext: /\.vtt(\?|$)/i.test(cap.url) ? "vtt" : "srt",
                b64: btoa(binary),
              };
            }),
          );
          for (const item of fetched) if (item) results.push(item);
          return results;
        } catch {
          return [];
        }
      },
      {
        subjectId: job.subjectId || "",
        detailPath: job.detailPath || "",
        se: job.season || 0,
        ep: job.episode || 1,
        isMovie: Boolean(job.isMovie),
        wanted: missingSpecs,
      },
    )
    .catch(() => []);

  return Array.isArray(fetched) ? fetched : [];
}

async function dismissWelcomePopups(page) {
  await page
    .evaluate(() => {
      try {
        localStorage.setItem("omnisave_new_feature_extension_v122", "1");
      } catch {}
    })
    .catch(() => {});

  const gotIt = page
    .getByRole("button", { name: /^got it$/i })
    .filter({ visible: true })
    .first();
  if (await gotIt.count().catch(() => 0)) {
    await clickControl(gotIt).catch(() => {});
    await sleep(200);
  }
}

async function locateQueueSaveButton(page, code) {
  const codePattern = new RegExp(`${code}(?!\\d)`, "i");

  const queueAlreadyRendered = await page
    .evaluate((patSource) => {
      const re = new RegExp(patSource, "i");
      return [...document.querySelectorAll("div")].some(
        (d) =>
          d.getClientRects().length > 0 &&
          !d.closest("[aria-labelledby='download-modal-title']") &&
          (/Download Queue/i.test(d.textContent || "") || re.test(d.textContent || "")),
      );
    }, codePattern.source)
    .catch(() => false);

  if (!queueAlreadyRendered) {
    const headerQueueBtn = page
      .locator("header button[title*='Queue' i], button[title='Download Queue']")
      .first();
    if (await headerQueueBtn.count().catch(() => 0)) {
      await clickControl(headerQueueBtn).catch(() => {});
      await sleep(400);
    }
  }

  const attrName = "data-epdesk-save-target";
  const found = await page
    .evaluate(
      ({ patSource, marker }) => {
        for (const old of document.querySelectorAll(`[${marker}]`)) {
          old.removeAttribute(marker);
        }
        const re = new RegExp(patSource, "i");
        const candidates = [...document.querySelectorAll("div")].filter((div) => {
          if (!div.getClientRects().length) return false;
          if (div.closest("[aria-labelledby='download-modal-title']")) return false;
          const txt = div.textContent || "";
          if (!re.test(txt)) return false;
          return [...div.querySelectorAll("button")].some(
            (b) =>
              !b.disabled &&
              b.getClientRects().length > 0 &&
              /^save$/i.test((b.textContent || "").trim()),
          );
        });
        if (!candidates.length) return false;
        candidates.sort((a, b) => a.innerHTML.length - b.innerHTML.length);
        const row = candidates[0];
        const saveBtn = [...row.querySelectorAll("button")].find(
          (b) =>
            !b.disabled &&
            b.getClientRects().length > 0 &&
            /^save$/i.test((b.textContent || "").trim()),
        );
        if (!saveBtn) return false;
        saveBtn.setAttribute(marker, "1");
        return true;
      },
      { patSource: codePattern.source, marker: attrName },
    )
    .catch(() => false);

  if (!found) return null;
  return page.locator(`button[${attrName}="1"]`).first();
}

async function findExistingQueueSaveButton(
  page,
  { title, season, episode, wantSubtitle },
) {
  if (!season || season < 1) return null;
  const code = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;

  const hasMatchingPendingJob = await page
    .evaluate(
      ({ targetTitle, se, ep, needSub }) => {
        try {
          const raw = localStorage.getItem("omnisave_download_queue_v2");
          if (!raw) return false;
          const jobs = JSON.parse(raw);
          if (!Array.isArray(jobs)) return false;
          const normTitle = String(targetTitle || "").trim().toLowerCase();
          return jobs.some(
            (job) =>
              job &&
              String(job.title || "").trim().toLowerCase() === normTitle &&
              Number(job.season) === se &&
              Boolean(job.withSubtitle) === Boolean(needSub) &&
              Array.isArray(job.tasks) &&
              job.tasks.some(
                (t) =>
                  Number(t.se) === se && Number(t.ep) === ep && t.status === "pending",
              ),
          );
        } catch {
          return false;
        }
      },
      { targetTitle: title, se: season, ep: episode, needSub: wantSubtitle },
    )
    .catch(() => false);

  if (!hasMatchingPendingJob) return null;

  const closeOpts = page
    .locator(
      "[role='dialog'][aria-labelledby='download-modal-title'] #download-modal-title + button",
    )
    .filter({ visible: true })
    .first();
  if (await closeOpts.count().catch(() => 0)) {
    await clickControl(closeOpts).catch(() => {});
    await sleep(250);
  }

  const saveBtn = await locateQueueSaveButton(page, code);
  return saveBtn ? { saveBtn, code } : null;
}

export async function runMovieDownload(
  input,
  {
    onStep = () => {},
    onProgress = null,
    stallTimeoutMs = 45000,
    ffmpegBin,
    signal = new AbortController().signal,
    destination = downloadDir,
    site = "https://videodownloader.site/",
    braveSession,
    dashboardOrigins,
    acceleration,
    speedLimit,
  } = {},
) {
  const job = validateMovieJob(input);
  const session = braveSession ?? createBraveSession();
  const withDownload = session.withDownloadTab || session.withWorkTab;
  const wantSubtitle = job.subtitles.length > 0;

  let stage = 0;
  let detail = "";
  let paused = false;

  const step = (n, message) => {
    stage = n;
    detail = message;
    onStep(n, message, false);
  };

  const waitFor = async (page, probe, error, limit = 35000) => {
    let deadline = Date.now() + limit;
    let verifyUntil = 0;
    while (Date.now() < deadline || verifyUntil > Date.now()) {
      signal.throwIfAborted();
      if (page.isClosed())
        throw Error("The browser tab was closed. Start the download again.");
      if (await isChallenge(page)) {
        if (!verifyUntil) verifyUntil = Date.now() + 10 * 60_000;
        if (Date.now() >= verifyUntil)
          throw Error("Verification timed out. Start the download again.");
        if (!paused) {
          paused = true;
          onStep(stage, "Complete the verification in the browser window.", true);
        }
      } else {
        if (paused) {
          paused = false;
          deadline = Date.now() + limit;
          verifyUntil = 0;
          onStep(stage, detail, false);
        }
        try {
          const value = await probe();
          if (value) return value;
        } catch (err) {
          if (
            !/Execution context was destroyed|Cannot find context with specified id/i.test(
              err.message,
            )
          )
            throw err;
        }
      }
      await sleep(350, undefined, { signal });
    }
    throw Error(typeof error === "function" ? error() : error);
  };

  // Upgrade #1 + #2: try the direct BFF stream first. It needs no browser at
  // all and supports HTTP Range resume; only a 403/404 or a missing signed URL
  // drops us into the CDP UI path below.
  step(0, "Resolving a direct stream link.");
  const directResult = await tryDirectMovieDownload({
    job: { ...job, acceleration: acceleration ?? input?.acceleration },
    jobKey: input?.id || `${job.title}|${job.season || 0}|${job.episode}|${job.quality}`,
    destination,
    ffmpegBin,
    signal,
    stallTimeoutMs,
    speedLimitBytesPerSec: (speedLimit ?? input?.speedLimit) || 0,
    onStep: (n, message) => step(n, message),
    onProgress,
  }).catch((err) => {
    if (signal.aborted) throw err;
    // Network-level failure: let the browser path try (it may have a session
    // cookie the Node fetch lacks).
    return { fallback: true, reason: err?.message || "direct-error" };
  });
  if (!directResult.fallback && directResult.saved) {
    return directResult.saved;
  }
  if (signal.aborted) signal.throwIfAborted();
  step(0, "Connecting to your open Brave session.");

  try {
    return await withDownload(
      signal,
      { dashboardOrigins },
      async (page) => {
        signal.throwIfAborted();
        page.setDefaultTimeout(15000);

        const siteOrigin = new URL(site).origin;
        let alreadyOnSite = false;
        try {
          const cur = new URL(page.url());
          alreadyOnSite =
            cur.origin === siteOrigin ||
            /^(?:www\.)?videodownloader\.site$/i.test(cur.hostname);
        } catch {}

        if (!alreadyOnSite) {
          step(0, "Opening VideoDownloader.");
          await page
            .addInitScript(() => {
              try {
                localStorage.setItem("omnisave_new_feature_extension_v122", "1");
              } catch {}
            })
            .catch(() => {});
          await page.goto(site, { waitUntil: "domcontentloaded", timeout: 45000 });
          await sleep(1200);
        }
        await dismissWelcomePopups(page);

        // Fast path for multi-episode batches already queued in the site's Download Queue
        if (!job.isMovie && job.season > 0) {
          const readyInQueue = await findExistingQueueSaveButton(page, {
            title: job.title,
            season: job.season,
            episode: job.episode,
            wantSubtitle,
          });

          if (readyInQueue) {
            step(3, `Downloading ${readyInQueue.code} from the site queue.`);
            const { files, cleanup } = await downloadFilesFromTab(
              page,
              () => clickControl(readyInQueue.saveBtn, { sameTab: true }),
              {
                signal,
                expectedCount: wantSubtitle ? 2 : 1,
                settleAfterFirstMs: 9000,
                startTimeoutMs: 90000,
                stallTimeoutMs,
                onProgress,
                shouldSettleEarly: async () => {
                  const status = await page
                    .evaluate(
                      ({ se, ep }) => {
                        try {
                          const jobs = JSON.parse(
                            localStorage.getItem("omnisave_download_queue_v2") || "[]",
                          );
                          for (const j of jobs) {
                            const t = (j.tasks || []).find(
                              (x) => Number(x.se) === se && Number(x.ep) === ep,
                            );
                            if (t && t.status === "saved") return true;
                          }
                        } catch {}
                        return false;
                      },
                      { se: job.season, ep: job.episode },
                    )
                    .catch(() => false);
                  return status;
                },
              },
            );

            return await finalizeMovieBundle({
              page,
              files,
              cleanup,
              destination,
              job,
              pickedQuality: job.quality,
              ffmpegBin,
              signal,
            });
          }
        }

        // Close any leftover Download Options modal before searching
        const leftoverClose = page
          .locator(
            "[role='dialog'][aria-labelledby='download-modal-title'] #download-modal-title + button",
          )
          .filter({ visible: true })
          .first();
        if (await leftoverClose.count().catch(() => 0)) {
          await clickControl(leftoverClose).catch(() => {});
          await sleep(250);
        }

        const queryText = job.searchQuery || job.title;
        step(0, `Searching for “${queryText}”.`);

        const searchInput = await waitFor(
          page,
          async () => {
            const loc = page
              .locator(
                'input.input-shell, input[placeholder*="Search" i], input[type="search"], input[type="text"]',
              )
              .filter({ visible: true })
              .first();
            return (await loc.count()) ? loc : null;
          },
          "The VideoDownloader search bar did not appear.",
        );

        await searchInput.evaluateAll(([el], val) => {
          if (!el) return;
          el.focus();
          const setter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            "value",
          )?.set;
          if (setter) setter.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }, queryText);
        const searchBtn = page
          .getByRole("button", { name: /^search$/i })
          .filter({ visible: true })
          .first();
        if (await searchBtn.count()) {
          await clickControl(searchBtn);
        } else {
          await searchInput.evaluateAll(([el]) => {
            el?.form?.requestSubmit?.();
          });
        }

        step(1, `Opening “${job.title}” options.`);
        const targetNorm = norm(job.title);
        const cardAttr = "data-epdesk-card-target";
        const cardHeading = await waitFor(
          page,
          async () => {
            const marked = await page
              .evaluate(
                ({ exactTitle, normTitle, wantMovie, attr }) => {
                  for (const old of document.querySelectorAll(`[${attr}]`)) {
                    old.removeAttribute(attr);
                  }
                  const headings = [
                    ...document.querySelectorAll("main h3, section h3"),
                  ].filter((h) => h.getClientRects().length > 0);
                  if (!headings.length) return false;

                  const normalize = (s) =>
                    String(s || "")
                      .toLowerCase()
                      .replace(/[^\p{L}\p{N}]+/gu, " ")
                      .trim();

                  const entries = headings.map((h) => {
                    const text = (h.innerText || h.textContent || "").trim();
                    const card =
                      h.closest(
                        "div.group\\/card, article, div[class*='card'], div[class*='cursor-pointer']",
                      ) || h.parentElement;
                    const cardText = (card?.innerText || card?.textContent || "").trim();
                    const isMovieCard =
                      /\bMOVIE\b/i.test(cardText) && !/\bTV\s*SERIES\b/i.test(cardText);
                    const isSeriesCard = /\bTV\s*SERIES\b/i.test(cardText);
                    const typeMatches = wantMovie
                      ? isMovieCard || !isSeriesCard
                      : isSeriesCard || !isMovieCard;
                    return { h, text, normText: normalize(text), typeMatches };
                  });

                  const pick =
                    entries.find((e) => e.text === exactTitle && e.typeMatches) ||
                    entries.find((e) => e.normText === normTitle && e.typeMatches) ||
                    entries.find((e) => e.text === exactTitle) ||
                    entries.find((e) => e.normText === normTitle) ||
                    entries.find(
                      (e) =>
                        (e.normText.includes(normTitle) ||
                          normTitle.includes(e.normText)) &&
                        e.typeMatches,
                    ) ||
                    entries.find(
                      (e) =>
                        e.normText.includes(normTitle) || normTitle.includes(e.normText),
                    );

                  if (!pick) return false;
                  pick.h.setAttribute(attr, "1");
                  return true;
                },
                {
                  exactTitle: job.title,
                  normTitle: targetNorm,
                  wantMovie: Boolean(job.isMovie),
                  attr: cardAttr,
                },
              )
              .catch(() => false);

            return marked ? page.locator(`[${cardAttr}="1"]`).first() : null;
          },
          `Could not find “${job.title}” in the search results.`,
        );

        await clickControl(cardHeading);

        const modal = page.locator(
          "[role='dialog'][aria-labelledby='download-modal-title']",
        );
        let retriedCardClick = false;
        const modalOpenStart = Date.now();
        await waitFor(
          page,
          async () => {
            const state = await modal
              .evaluateAll(([el]) => ({
                open: Boolean(el && el.getClientRects().length > 0),
                text:
                  el && el.getClientRects().length > 0
                    ? el.innerText || el.textContent || ""
                    : "",
              }))
              .catch(() => ({ open: false, text: "" }));

            if (!state.open) {
              if (!retriedCardClick && Date.now() - modalOpenStart > 3500) {
                retriedCardClick = true;
                await dismissWelcomePopups(page);
                await clickControl(cardHeading).catch(() => {});
              }
              return null;
            }
            if (!state.text || /Loading\.\.\./i.test(state.text)) return null;
            const hasContent =
              /Bulk Select/i.test(state.text) ||
              /(?:2160|1080|720|480|360)P/i.test(state.text);
            return hasContent ? modal : null;
          },
          "The download options modal did not finish loading.",
        );

        const bulkBtn = modal.getByRole("button", { name: /bulk select/i }).first();
        const hasBulkMode = (await bulkBtn.count()) > 0;

        // Branch A: Series / Episode modal with Bulk Select -> Site Queue -> Save one-by-one
        if (hasBulkMode) {
          let activeSeason = job.season || 1;
          const seasonDropdownBtn = modal
            .locator("button")
            .filter({ hasText: /^Season\s+\d+$/i })
            .first();
          if (await seasonDropdownBtn.count()) {
            const curSeasonText = await seasonDropdownBtn
              .evaluateAll(([el]) => (el?.innerText || el?.textContent || "").trim())
              .catch(() => "");
            const curMatch = /Season\s+(\d+)/i.exec(curSeasonText);
            if (curMatch && !job.season) {
              activeSeason = Number(curMatch[1]);
            } else if (job.season > 0 && Number(curMatch?.[1]) !== job.season) {
              await clickControl(seasonDropdownBtn);
              await sleep(250);
              const targetSeasonOpt = modal
                .locator("button")
                .filter({ hasText: new RegExp(`^Season\\s+${job.season}$`, "i") })
                .last();
              if (await targetSeasonOpt.count()) {
                await clickControl(targetSeasonOpt);
                await sleep(1200);
              }
            }
          }

          step(1, "Enabling bulk episode selection.");
          await clickControl(bulkBtn);
          await sleep(300);

          const episodesToQueue = [
            ...new Set([job.episode, ...(job.batchEpisodes || [])]),
          ].sort((a, b) => a - b);

          let clickedCurrentEp = false;
          for (const epNum of episodesToQueue) {
            const epBtn = modal
              .locator("button")
              .filter({ hasText: new RegExp(`^${epNum}$`) })
              .first();
            if (await epBtn.count()) {
              await clickControl(epBtn);
              if (epNum === job.episode) clickedCurrentEp = true;
              await sleep(120);
            }
          }
          if (!clickedCurrentEp) {
            throw Error(
              `Episode ${job.episode} was not available in Season ${activeSeason}.`,
            );
          }

          let expectSubtitle = false;
          let pickedSubtitleLabel = null;
          const subCheckbox = modal.locator('input[type="checkbox"]').first();
          if (wantSubtitle && (await subCheckbox.count())) {
            const isChecked = await subCheckbox
              .evaluateAll(([el]) => Boolean(el?.checked))
              .catch(() => false);
            if (!isChecked) {
              await clickControl(subCheckbox);
              await sleep(300);
            }

            const langOptions = modal.locator('[role="option"]');
            const optionCount = await langOptions.count();
            if (optionCount > 0) {
              const optionLabels = await langOptions.allInnerTexts();
              const desiredLabel = (job.subtitleLabel || "").toLowerCase();
              const desiredCode = (job.subtitleLang || "").toLowerCase();

              let pickIdx = optionLabels.findIndex(
                (lbl) => lbl.trim().toLowerCase() === desiredLabel,
              );
              if (pickIdx < 0 && desiredLabel) {
                pickIdx = optionLabels.findIndex((lbl) =>
                  lbl.trim().toLowerCase().includes(desiredLabel),
                );
              }
              if (pickIdx < 0 && desiredCode === "en") {
                pickIdx = optionLabels.findIndex((lbl) => /english/i.test(lbl));
              }
              if (pickIdx < 0) pickIdx = 0;

              pickedSubtitleLabel = optionLabels[pickIdx]?.trim() || job.subtitleLabel;
              await clickControl(langOptions.nth(pickIdx));
              expectSubtitle = true;
              await sleep(200);
            }
          } else if (!wantSubtitle && (await subCheckbox.count())) {
            if (
              await subCheckbox
                .evaluateAll(([el]) => Boolean(el?.checked))
                .catch(() => false)
            ) {
              await clickControl(subCheckbox);
              await sleep(150);
            }
          }

          const bulkQualityChoices = await modal
            .locator("button")
            .evaluateAll((buttons) =>
              buttons
                .filter((b) => b.getClientRects().length > 0)
                .map((b, idx) => {
                  const text = (b.innerText || "").trim();
                  const m = /^(\d{3,4})P$/i.exec(text);
                  if (!m) return null;
                  const cls = String(b.className || "");
                  const vipLocked =
                    /amber|255,184,0/i.test(cls) || Boolean(b.querySelector("svg"));
                  return {
                    idx,
                    text,
                    pixels: Number(m[1]),
                    vipLocked,
                  };
                })
                .filter(Boolean),
            );

          const unlocked = bulkQualityChoices
            .filter((q) => !q.vipLocked)
            .sort((a, b) => b.pixels - a.pixels);

          const ranked = unlocked.filter((q) =>
            job.fallback ? q.pixels <= job.quality : q.pixels === job.quality,
          );
          const pickQuality = ranked[0] || (job.fallback ? unlocked.at(-1) : null);

          if (!pickQuality) {
            throw Error(
              `No unlocked ${job.quality}p option is available${
                job.fallback
                  ? "."
                  : " (enable Fallback or sign into OmniSave Premium in Brave)."
              }`,
            );
          }

          const bulkQualityBtn = modal
            .locator("button")
            .filter({ hasText: new RegExp(`^${pickQuality.pixels}P$`, "i") })
            .first();
          if (await bulkQualityBtn.count()) {
            await clickControl(bulkQualityBtn);
            await sleep(200);
          }

          const subSummary =
            job.subtitles.length > 1
              ? `${job.subtitles.length} subtitles`
              : pickedSubtitleLabel;

          step(
            2,
            `Adding to site queue (${pickQuality.pixels}p${
              expectSubtitle ? ` · ${subSummary}` : ""
            }).`,
          );
          const queueSubmitBtn = modal
            .getByRole("button", { name: /^Queue\s+\d+\s+Episode/i })
            .first();
          await clickControl(queueSubmitBtn);
          await sleep(900);

          const code = `S${String(activeSeason).padStart(2, "0")}E${String(
            job.episode,
          ).padStart(2, "0")}`;
          const saveBtn = await waitFor(
            page,
            () => locateQueueSaveButton(page, code),
            `The site Download Queue did not show ${code} ready to save.`,
          );

          step(
            3,
            `Downloading ${code}${
              expectSubtitle ? ` video + ${subSummary}` : " video"
            }.`,
          );

          const { files, cleanup } = await downloadFilesFromTab(
            page,
            () => clickControl(saveBtn, { sameTab: true }),
            {
              signal,
              expectedCount: expectSubtitle ? 2 : 1,
              settleAfterFirstMs: 9000,
              startTimeoutMs: 90000,
              stallTimeoutMs,
              onProgress,
              shouldSettleEarly: async () =>
                page
                  .evaluate(
                    ({ se, ep }) => {
                      try {
                        const jobs = JSON.parse(
                          localStorage.getItem("omnisave_download_queue_v2") || "[]",
                        );
                        return jobs.some((j) =>
                          (j.tasks || []).some(
                            (x) =>
                              Number(x.se) === se &&
                              Number(x.ep) === ep &&
                              x.status === "saved",
                          ),
                        );
                      } catch {
                        return false;
                      }
                    },
                    { se: activeSeason, ep: job.episode },
                  )
                  .catch(() => false),
            },
          );

          const updatedSubtitles =
            pickedSubtitleLabel && job.subtitles.length > 0
              ? [
                  { ...job.subtitles[0], label: pickedSubtitleLabel },
                  ...job.subtitles.slice(1),
                ]
              : job.subtitles;

          return await finalizeMovieBundle({
            page,
            files,
            cleanup,
            destination,
            job: { ...job, season: activeSeason, subtitles: updatedSubtitles },
            pickedQuality: pickQuality.pixels,
            ffmpegBin,
            signal,
          });
        }

        // Branch B: Standalone Movie modal (click all requested Subtitle buttons + Quality button)
        const videoMarker = "data-epdesk-movie-video";
        const subMarker = "data-epdesk-movie-sub";
        const selection = await modal.evaluateAll(
          ([root], args) => {
            if (!root) return null;
            for (const old of root.querySelectorAll(
              `[${args.videoAttr}], [${args.subAttr}]`,
            )) {
              old.removeAttribute(args.videoAttr);
              old.removeAttribute(args.subAttr);
            }

            const buttons = [...root.querySelectorAll("button")].filter(
              (b) => b.getClientRects().length > 0,
            );

            const qualityEntries = [];
            const subtitleEntries = [];

            for (const btn of buttons) {
              const rawInner = (btn.innerText || "").trim();
              const rawText = (btn.textContent || "").trim();
              const combined = rawInner || rawText;
              if (!combined || /^Data Saver$/i.test(combined)) continue;

              const qMatch = /^(2160|1080|720|480|360)P(?:\b|MP4|MKV|WEBM|\s)/i.exec(
                combined,
              );
              if (qMatch && /(?:MP4|MKV|WEBM|GB|MB)/i.test(combined)) {
                const cls = String(btn.className || "");
                const vipLocked =
                  /amber|255\s*,\s*184\s*,\s*0/i.test(cls) || /\bVIP\b/i.test(combined);
                qualityEntries.push({
                  btn,
                  pixels: Number(qMatch[1]),
                  vipLocked,
                });
                continue;
              }

              if (
                /(?:\d+(?:\.\d+)?)\s*(?:KB|MB|B)\b/i.test(combined) &&
                !/(?:MP4|MKV|WEBM)/i.test(combined) &&
                !/^(?:2160|1080|720|480|360)P/i.test(combined)
              ) {
                const firstLine = rawInner
                  ? rawInner.split(/\r?\n/, 1)[0].trim()
                  : combined.replace(/\d+(?:\.\d+)?\s*(?:KB|MB|B)\b.*$/i, "").trim();
                if (firstLine) {
                  subtitleEntries.push({
                    btn,
                    label: firstLine,
                    lower: firstLine.toLowerCase(),
                  });
                }
              }
            }

            const unlocked = qualityEntries
              .filter((q) => !q.vipLocked)
              .sort((a, b) => b.pixels - a.pixels);

            const ranked = unlocked.filter((q) =>
              args.fallback
                ? q.pixels <= args.targetQuality
                : q.pixels === args.targetQuality,
            );
            const pickedQ = ranked[0] || (args.fallback ? unlocked.at(-1) : null);

            if (!pickedQ) {
              return {
                error:
                  qualityEntries.length > 0 && unlocked.length === 0
                    ? `This movie only offers VIP-locked (${qualityEntries
                        .map((q) => q.pixels + "p")
                        .join(
                          "/",
                        )}) options on VideoDownloader. Sign into OmniSave Premium in Brave or pick another title.`
                    : `No unlocked ${args.targetQuality}p option is available for this movie.`,
              };
            }

            pickedQ.btn.setAttribute(args.videoAttr, "1");

            const pickedSubs = [];
            const usedButtons = new Set();
            if (args.wantedSubs.length > 0 && subtitleEntries.length > 0) {
              for (const req of args.wantedSubs) {
                const desiredLabel = String(req.label || "").trim().toLowerCase();
                const desiredLang = String(req.lang || "").trim().toLowerCase();
                const found =
                  (desiredLabel &&
                    subtitleEntries.find(
                      (s) => !usedButtons.has(s.btn) && s.lower === desiredLabel,
                    )) ||
                  (desiredLabel &&
                    subtitleEntries.find(
                      (s) => !usedButtons.has(s.btn) && s.lower.includes(desiredLabel),
                    )) ||
                  (desiredLang === "en" &&
                    subtitleEntries.find(
                      (s) => !usedButtons.has(s.btn) && /english/i.test(s.label),
                    )) ||
                  (desiredLang === "es" &&
                    subtitleEntries.find(
                      (s) => !usedButtons.has(s.btn) && /español|spanish/i.test(s.label),
                    )) ||
                  (desiredLang === "fr" &&
                    subtitleEntries.find(
                      (s) => !usedButtons.has(s.btn) && /français|french/i.test(s.label),
                    )) ||
                  (args.wantedSubs.length === 1
                    ? subtitleEntries.find((s) => !usedButtons.has(s.btn))
                    : null);

                if (found) {
                  usedButtons.add(found.btn);
                  const idx = pickedSubs.length;
                  found.btn.setAttribute(args.subAttr, String(idx));
                  pickedSubs.push({
                    idx,
                    lang: req.lang,
                    label: found.label,
                  });
                }
              }
            }

            return {
              pixels: pickedQ.pixels,
              pickedSubs,
            };
          },
          {
            videoAttr: videoMarker,
            subAttr: subMarker,
            targetQuality: job.quality,
            fallback: Boolean(job.fallback),
            wantedSubs: job.subtitles,
          },
        );

        if (!selection || selection.error) {
          throw Error(
            selection?.error ||
              `No unlocked ${job.quality}p option is available for this movie.`,
          );
        }

        const qualityCardBtn = modal.locator(`button[${videoMarker}="1"]`).first();
        const pickedSubs = selection.pickedSubs || [];
        const subSummary =
          pickedSubs.length > 1
            ? `${pickedSubs.length} subtitles`
            : pickedSubs[0]?.label || "";

        step(
          3,
          `Downloading ${selection.pixels}p movie${
            pickedSubs.length ? ` + ${subSummary}` : ""
          }.`,
        );

        const { files, cleanup } = await downloadFilesFromTab(
          page,
          async () => {
            for (const subItem of pickedSubs) {
              const subBtn = modal
                .locator(`button[${subMarker}="${subItem.idx}"]`)
                .first();
              if (await subBtn.count()) {
                await clickControl(subBtn, { sameTab: true });
                await sleep(320);
              }
            }
            await clickControl(qualityCardBtn, { sameTab: true });
          },
          {
            signal,
            expectedCount: 1 + pickedSubs.length,
            settleAfterFirstMs: 12000,
            startTimeoutMs: 90000,
            stallTimeoutMs,
            onProgress,
          },
        );

        const closeMovieModal = modal.locator("#download-modal-title + button").first();
        if (
          await closeMovieModal
            .evaluateAll(([el]) => Boolean(el && el.getClientRects().length > 0))
            .catch(() => false)
        ) {
          await clickControl(closeMovieModal).catch(() => {});
        }

        return await finalizeMovieBundle({
          page,
          files,
          cleanup,
          destination,
          job: {
            ...job,
            isMovie: true,
            subtitles: pickedSubs.length > 0 ? pickedSubs : job.subtitles,
          },
          pickedQuality: selection.pixels,
          ffmpegBin,
          signal,
        });
      },
    );
  } finally {
    if (!braveSession) await session.disconnect();
  }
}

async function finalizeMovieBundle({
  page,
  files,
  cleanup,
  destination,
  job,
  pickedQuality,
  ffmpegBin,
  signal,
}) {
  try {
    const { video, subtitles: downloadedSubs } = await classifyDownloadedFiles(
      files,
      job.subtitles,
    );
    if (!video) {
      throw Error("The download completed without a recognizable video file.");
    }

    const filenameResMatch = /(?:^|[^0-9])(2160|1080|720|480|360)p(?![0-9])/i.exec(
      video.suggestedFilename || "",
    );
    const resolvedQuality = filenameResMatch
      ? Number(filenameResMatch[1])
      : pickedQuality;

    const subSpecs = downloadedSubs.map((sub) => ({
      ext: sub.ext || "srt",
      lang: sub.lang || job.subtitleLang || "sub",
      label: sub.label || job.subtitleLabel || sub.lang || "Subtitle",
      write: async (subTarget) => {
        try {
          await rename(sub.filePath, subTarget);
        } catch {
          await copyFile(sub.filePath, subTarget);
          await unlink(sub.filePath).catch(() => {});
        }
      },
    }));

    // Fetch any additional selected subtitle languages (e.g. multi-language packs on TV series)
    if (page && job.subtitles && job.subtitles.length > subSpecs.length) {
      const matchedLangs = new Set(
        subSpecs.map((s) => String(s.lang || "").toLowerCase()),
      );
      const extraFetched = await fetchMissingSubtitlesFromBff(
        page,
        job,
        matchedLangs,
      );
      for (const extra of extraFetched) {
        const bytes = Buffer.from(extra.b64, "base64");
        subSpecs.push({
          ext: extra.ext || "srt",
          lang: extra.lang,
          label: extra.label,
          write: async (subTarget) => {
            await writeFile(subTarget, bytes);
          },
        });
      }
    }

    return await saveVideo({
      destination,
      title: job.title,
      episode: job.episode,
      season: job.isMovie ? null : job.season || null,
      isMovie: job.isMovie,
      quality: resolvedQuality,
      audio: null,
      subtitles: subSpecs,
      muxSubtitles: Boolean(job.muxSubtitles),
      ...(ffmpegBin ? { ffmpegBin } : {}),
      signal,
      write: async (videoTarget) => {
        try {
          await rename(video.filePath, videoTarget);
        } catch {
          await copyFile(video.filePath, videoTarget);
          await unlink(video.filePath).catch(() => {});
        }
      },
    });
  } finally {
    for (const f of files) {
      if (f?.filePath) {
        await unlink(f.filePath).catch(() => {});
      }
    }
    await cleanup();
  }
}
