import { createHash } from "node:crypto";
import { mkdir, open, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

// Parallel HTTP Range download engine ("download manager").
//
// Instead of one sequential connection, the signed CDN file is probed once for
// size + range support, then split into many fixed byte ranges fetched by a
// worker pool. Each chunk retries independently and a tiny sidecar file lets a
// retried job resume only the chunks that are not finished yet.

const MIN_PARALLEL_BYTES = 1024 * 1024; // 1 MiB — smaller files use the single stream
const MIN_CHUNK_BYTES = 512 * 1024;
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const CHUNKS_PER_CONNECTION = 4;
const MAX_CHUNK_ATTEMPTS = 3;

export function directPartPath(destination, jobKey) {
  const hash = createHash("sha1").update(String(jobKey)).digest("hex").slice(0, 12);
  return path.join(destination, `.epdesk-part-${hash}.part`);
}

export function resumeSidecarPath(partPath) {
  return `${partPath}.json`;
}

export function connectionCountFor(acceleration) {
  if (acceleration === "off" || acceleration === 0 || acceleration === false) return 1;
  if (acceleration === "turbo" || acceleration === 16) return 16;
  return 8; // balanced (default)
}

async function probeRange(url, headers, signal, stallTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("probe timeout")),
    Math.min(stallTimeoutMs || 45000, 20000),
  );
  const onOuter = () => controller.abort(signal.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener("abort", onOuter, { once: true });
  try {
    const res = await fetch(url, {
      headers: {
        ...headers,
        Range: "bytes=0-0",
        "Accept-Encoding": "identity",
      },
      signal: AbortSignal.any([signal, controller.signal]),
    });
    if ([401, 403, 404, 410].includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      return { denied: true, status: res.status };
    }
    if (res.status !== 206) {
      await res.body?.cancel().catch(() => {});
      return { unsupported: true, reason: `http-${res.status}` };
    }
    const range = res.headers.get("content-range") || "";
    const m = /bytes\s+0-0\/(\d+)/i.exec(range);
    await res.body?.cancel().catch(() => {});
    const total = m ? Number(m[1]) : 0;
    if (!Number.isSafeInteger(total) || total < MIN_PARALLEL_BYTES) {
      return { unsupported: true, reason: "too-small", total };
    }
    return { total };
  } catch (err) {
    if (signal.aborted) throw err;
    return { unsupported: true, reason: err?.message || "probe-failed" };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onOuter);
  }
}

function planChunks(total, connections) {
  const target = Math.max(1, connections * CHUNKS_PER_CONNECTION);
  const raw = Math.ceil(total / target);
  const chunkSize = Math.max(
    MIN_CHUNK_BYTES,
    Math.min(MAX_CHUNK_BYTES, Math.ceil(raw / 65536) * 65536),
  );
  const chunks = [];
  for (let start = 0; start < total; start += chunkSize) {
    chunks.push({ start, end: Math.min(total - 1, start + chunkSize - 1) });
  }
  return chunks;
}

async function loadResumeState(partPath, total, chunks, chunkSize) {
  const done = new Set();
  try {
    const parsed = JSON.parse(await readFile(resumeSidecarPath(partPath), "utf8"));
    if (
      parsed?.total !== total ||
      parsed?.chunkSize !== chunkSize ||
      !Array.isArray(parsed.done)
    ) {
      return done;
    }
    // Only trust chunks that the file on disk actually extends to cover.
    const fileSize = await stat(partPath).then((s) => s.size).catch(() => 0);
    for (const idx of parsed.done) {
      if (
        Number.isInteger(idx) &&
        idx >= 0 &&
        idx < chunks.length &&
        chunks[idx].end < fileSize
      ) {
        done.add(idx);
      }
    }
  } catch {}
  return done;
}

/**
 * Stream a signed video URL with a parallel chunk pool.
 *
 * Returns:
 *   { status: "denied", httpStatus }  — signed URL rejected; caller should try
 *                                       the browser/CDP path.
 *   { status: "unsupported", reason } — server lacks range support / file too
 *                                       small / bandwidth cap is set; caller
 *                                       should use the sequential stream.
 *   { status: "done", filePath, bytes, connections, chunks } — finished file
 *                                       at `partPath`.
 */
export async function streamParallelVideo({
  url,
  headers,
  partPath,
  signal,
  stallTimeoutMs = 45000,
  speedLimitBytesPerSec = 0,
  onProgress = null,
  expectedBytes = 0,
  connections = 8,
}) {
  const pooled = Math.max(1, Math.trunc(Number(connections) || 1));
  // A bandwidth cap is honoured cleanly by the single sequential stream.
  if (pooled <= 1 || speedLimitBytesPerSec > 0) {
    return { status: "unsupported", reason: "single-stream" };
  }

  const probe = await probeRange(url, headers, signal, stallTimeoutMs);
  if (probe.denied) return { status: "denied", httpStatus: probe.status };
  if (probe.unsupported) return probe;

  const total = probe.total;
  const chunks = planChunks(total, pooled);
  const chunkSize = chunks.length ? chunks[0].end - chunks[0].start + 1 : total;
  await mkdir(path.dirname(partPath), { recursive: true });
  const resumeDone = await loadResumeState(partPath, total, chunks, chunkSize);

  // Open without truncating: a resumed job needs its already-written chunks.
  // Fresh runs start at "w+" and overwrite every byte range anyway.
  const fileExists = await stat(partPath).then(() => true).catch(() => false);
  const fh = await open(partPath, fileExists ? "r+" : "w+");

  const done = new Set(resumeDone);
  const chunkReceived = new Uint32Array(chunks.length);
  let completedBytes = 0;
  for (const idx of done) {
    const len = chunks[idx].end - chunks[idx].start + 1;
    chunkReceived[idx] = len;
    completedBytes += len;
  }
  let nextChunk = 0;
  let activeWorkers = 0;

  let writeChain = Promise.resolve();
  const writeAt = (buf, position) => {
    const run = writeChain.then(() => fh.write(buf, 0, buf.length, position));
    writeChain = run.catch(() => {});
    return run;
  };

  const jobController = new AbortController();
  const onOuterAbort = () => jobController.abort(signal.reason);
  if (signal.aborted) jobController.abort(signal.reason);
  else signal.addEventListener("abort", onOuterAbort, { once: true });
  const jobSignal = jobController.signal;

  const startedAt = Date.now();
  let lastEmit = 0;
  const speedSamples = [{ at: startedAt, bytes: completedBytes }];

  const currentReceived = () => {
    let sum = completedBytes;
    for (let i = 0; i < chunkReceived.length; i++) {
      if (!done.has(i)) sum += chunkReceived[i];
    }
    return Number.isFinite(sum) && sum >= 0 ? sum : 0;
  };

  const emit = (force = false) => {
    if (typeof onProgress !== "function") return;
    const now = Date.now();
    if (!force && now - lastEmit < 200) return;
    lastEmit = now;
    const received = Math.min(total, currentReceived());
    speedSamples.push({ at: now, bytes: received });
    while (speedSamples.length > 2 && now - speedSamples[0].at > 3500) speedSamples.shift();
    let bytesPerSec = 0;
    if (speedSamples.length >= 2) {
      const oldest = speedSamples[0];
      const dt = (now - oldest.at) / 1000;
      if (dt >= 0.15) bytesPerSec = Math.max(0, (received - oldest.bytes) / dt);
    }
    const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;
    const etaSeconds =
      total > received && bytesPerSec > 0
        ? Math.max(1, Math.ceil((total - received) / bytesPerSec))
        : null;
    onProgress({
      receivedBytes: received,
      totalBytes: total || expectedBytes || 0,
      bytesPerSec: Math.round(bytesPerSec),
      etaSeconds,
      percent,
      chunksDone: done.size,
      chunksTotal: chunks.length,
      connections: activeWorkers,
    });
  };

  // Serialized sidecar writes: concurrent writeFile calls to one path can fail
  // on Windows, and we only ever need the latest snapshot.
  let sidecarInFlight = null;
  let sidecarDirty = false;
  const persistSidecar = () => {
    if (sidecarInFlight) {
      sidecarDirty = true;
      return sidecarInFlight;
    }
    sidecarInFlight = (async () => {
      try {
        do {
          sidecarDirty = false;
          try {
            await writeFile(
              resumeSidecarPath(partPath),
              JSON.stringify({
                total,
                chunkSize,
                done: [...done],
                updatedAt: Date.now(),
              }),
            );
          } catch {}
        } while (sidecarDirty);
      } finally {
        sidecarInFlight = null;
      }
    })();
    return sidecarInFlight;
  };

  const fetchChunk = async (idx) => {
    const { start, end } = chunks[idx];
    const expectedLen = end - start + 1;
    let lastErr = null;
    for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt++) {
      if (jobSignal.aborted) jobSignal.throwIfAborted();
      chunkReceived[idx] = 0;
      const stallController = new AbortController();
      let stallTimer = null;
      const armStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        if (!stallTimeoutMs || stallTimeoutMs <= 0) return;
        stallTimer = setTimeout(() => {
          stallController.abort(
            Object.assign(Error(`Chunk ${idx + 1} stalled`), { stalled: true }),
          );
        }, stallTimeoutMs);
      };
      const onJobAbort = () => stallController.abort(jobSignal.reason);
      jobSignal.addEventListener("abort", onJobAbort, { once: true });
      let reader = null;
      try {
        armStall();
        const res = await fetch(url, {
          headers: {
            ...headers,
            Range: `bytes=${start}-${end}`,
            "Accept-Encoding": "identity",
          },
          signal: AbortSignal.any([jobSignal, stallController.signal]),
        });
        if ([401, 403, 404, 410].includes(res.status)) {
          await res.body?.cancel().catch(() => {});
          const err = Error(`Direct stream rejected (HTTP ${res.status}).`);
          err.permanent = true;
          throw err;
        }
        if (res.status !== 206) {
          await res.body?.cancel().catch(() => {});
          throw Object.assign(Error(`Chunk ${idx + 1} got HTTP ${res.status}.`), {
            transient: true,
          });
        }
        const cr = res.headers.get("content-range") || "";
        const m = /bytes\s+(\d+)-(\d+)\/(\d+)/i.exec(cr);
        if (
          m &&
          (Number(m[1]) !== start || Number(m[2]) > end || Number(m[3]) !== total)
        ) {
          await res.body?.cancel().catch(() => {});
          throw Object.assign(Error("Chunk returned an unexpected byte range."), {
            transient: true,
          });
        }
        reader = res.body?.getReader();
        if (!reader) throw Error("Direct stream returned no body.");
        let pos = start;
        let got = 0;
        for (;;) {
          jobSignal.throwIfAborted();
          const { value, done: streamDone } = await reader.read();
          if (streamDone) break;
          if (!value || !value.length) continue;
          armStall();
          if (pos + value.length > end + 1) {
            throw Object.assign(Error("Chunk exceeded its byte range."), {
              transient: true,
            });
          }
          await writeAt(value, pos);
          pos += value.length;
          got += value.length;
          chunkReceived[idx] = got;
          emit();
        }
        if (got !== expectedLen) {
          throw Object.assign(
            Error(`Chunk ${idx + 1} ended early (${got}/${expectedLen} bytes).`),
            { transient: true },
          );
        }
        return;
      } catch (err) {
        lastErr = err;
        chunkReceived[idx] = 0;
        if (reader) await reader.cancel().catch(() => {});
        if (jobSignal.aborted) throw jobSignal.reason || err;
        if (err?.permanent) throw err;
        if (err?.stalled) {
          err.code = "STREAM_STALLED";
          err.transient = true;
        }
        if (attempt < MAX_CHUNK_ATTEMPTS) {
          await sleep(Math.min(4000, 350 * attempt * attempt), undefined, {
            signal: jobSignal,
          }).catch(() => {});
        }
      } finally {
        if (stallTimer) clearTimeout(stallTimer);
        jobSignal.removeEventListener("abort", onJobAbort);
      }
    }
    throw lastErr || Error(`Chunk ${idx + 1} failed.`);
  };

  let fatalErr = null;
  const worker = async () => {
    activeWorkers += 1;
    try {
      for (;;) {
        if (jobSignal.aborted) return;
        if (fatalErr) return;
        const idx = nextChunk++;
        if (idx >= chunks.length) return;
        if (done.has(idx)) {
          emit();
          continue;
        }
        try {
          await fetchChunk(idx);
          const len = chunks[idx].end - chunks[idx].start + 1;
          done.add(idx);
          completedBytes += len;
          chunkReceived[idx] = len;
          if (done.size % 4 === 0 || done.size === chunks.length) {
            void persistSidecar();
          }
          emit();
        } catch (err) {
          if (!fatalErr) fatalErr = err;
          // Stop sibling workers promptly on a fatal error.
          jobController.abort(err);
          return;
        }
      }
    } finally {
      activeWorkers = Math.max(0, activeWorkers - 1);
    }
  };

  let succeeded = false;
  try {
    emit(true);
    const workers = Array.from(
      { length: Math.min(pooled, chunks.length) },
      () => worker(),
    );
    await Promise.all(workers);
    if (fatalErr) throw fatalErr;
    if (signal.aborted) signal.throwIfAborted();
    if (done.size !== chunks.length || completedBytes !== total) {
      throw Object.assign(
        Error(
          `Download incomplete (${done.size}/${chunks.length} chunks, ${completedBytes}/${total} bytes).`,
        ),
        { transient: true },
      );
    }
    // Ensure exact final size even if an older, longer file was resumed.
    await fh.truncate(total);
    emit(true);
    succeeded = true;
    return {
      status: "done",
      filePath: partPath,
      bytes: total,
      connections: pooled,
      chunks: chunks.length,
    };
  } finally {
    signal.removeEventListener("abort", onOuterAbort);
    await fh.close().catch(() => {});
    if (succeeded) {
      await unlink(resumeSidecarPath(partPath)).catch(() => {});
    } else {
      // Cancelled or failed mid-transfer: keep the chunk map so a retried job
      // resumes only the chunks that are still missing.
      await persistSidecar();
    }
  }
}
