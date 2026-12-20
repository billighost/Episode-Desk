import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clickControl } from "./brave-session.mjs";

// Upgrade #71: Sweep stale orphaned staging directories & partial folders (>6h old) on startup
export async function sweepStaleTempDirs(
  libraryRootDirs = [],
  maxAgeMs = 6 * 3600_000,
) {
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;

  // 1. Clean orphaned episode-desk-stage-* dirs in os.tmpdir()
  try {
    const tmpRoot = os.tmpdir();
    const entries = await readdir(tmpRoot, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory() || !ent.name.startsWith("episode-desk-stage-")) continue;
      const full = path.join(tmpRoot, ent.name);
      const st = await stat(full).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await rm(full, { recursive: true, force: true }).catch(() => {});
        removed += 1;
      }
    }
  } catch {}

  // 2. Clean orphaned .partial-* dirs inside Episode Desk library folders
  for (const rootDir of libraryRootDirs) {
    if (!rootDir) continue;
    try {
      const topEntries = await readdir(rootDir, { withFileTypes: true });
      for (const ent of topEntries) {
        if (!ent.isDirectory()) continue;
        const full = path.join(rootDir, ent.name);
        if (ent.name.startsWith(".partial-")) {
          const st = await stat(full).catch(() => null);
          if (st && st.mtimeMs < cutoff) {
            await rm(full, { recursive: true, force: true }).catch(() => {});
            removed += 1;
          }
          continue;
        }
        // Check one level deeper (<Title>/.partial-* or <Title>/Season N/.partial-*)
        const subEntries = await readdir(full, { withFileTypes: true }).catch(() => []);
        for (const sub of subEntries) {
          if (!sub.isDirectory()) continue;
          const subFull = path.join(full, sub.name);
          if (sub.name.startsWith(".partial-")) {
            const st = await stat(subFull).catch(() => null);
            if (st && st.mtimeMs < cutoff) {
              await rm(subFull, { recursive: true, force: true }).catch(() => {});
              removed += 1;
            }
          }
        }
      }
    } catch {}
  }

  return removed;
}

// Stream one or more downloads (e.g. video + companion subtitles) silently into
// a private staging folder via CDP allowAndName so Brave's Save-As Explorer
// dialog never pops up or steals focus, emitting live byte progress + speed +
// ETA, honoring optional bandwidth throttling, and aborting stalled dead streams.
export async function downloadFilesFromTab(
  page,
  trigger,
  {
    signal,
    expectedCount = 1,
    settleAfterFirstMs = 8000,
    startTimeoutMs = 90000,
    stallTimeoutMs = 45000,
    speedLimitBytesPerSec = 0,
    shouldSettleEarly = null,
    onProgress = null,
  } = {},
) {
  const context = page.context();
  const tabSession = await context.newCDPSession(page);
  let source;
  try {
    ({ targetInfo: source } = await tabSession.send("Target.getTargetInfo"));
    if (speedLimitBytesPerSec > 0) {
      await tabSession.send("Network.enable").catch(() => {});
      await tabSession
        .send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 0,
          downloadThroughput: speedLimitBytesPerSec,
          uploadThroughput: -1,
        })
        .catch(() => {});
    }
  } finally {
    await tabSession.detach().catch(() => {});
  }

  let pageOrigin = "";
  try {
    pageOrigin = new URL(page.url()).origin;
  } catch {}

  const stageDir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-stage-"));
  const events = await context.browser().newBrowserCDPSession();
  const targets = new Set([source.targetId]);
  const scope = {
    ...(source.browserContextId ? { browserContextId: source.browserContextId } : {}),
  };

  const tracked = new Map();
  let startTimer = null;
  let settleTimer = null;
  let restoreTimer = null;
  let pollInterval = null;
  let stallInterval = null;
  let cancelHandler = null;
  let finishedAll = false;
  let restoredBehavior = false;

  let lastByteAdvanceAt = Date.now();
  let lastTotalReceived = 0;
  let firstByteAt = 0;
  let lastProgressEmitAt = 0;
  const speedSamples = [];

  const emitProgress = (force = false) => {
    if (typeof onProgress !== "function") return;
    const now = Date.now();
    if (!force && now - lastProgressEmitAt < 220) return;

    let receivedBytes = 0;
    let totalBytes = 0;
    for (const item of tracked.values()) {
      receivedBytes += item.receivedBytes || 0;
      totalBytes += item.totalBytes || 0;
    }

    if (receivedBytes > 0) {
      if (!firstByteAt) firstByteAt = now;
      speedSamples.push({ at: now, bytes: receivedBytes });
      while (speedSamples.length > 2 && now - speedSamples[0].at > 3500) {
        speedSamples.shift();
      }
    }

    let bytesPerSec = 0;
    if (speedSamples.length >= 2) {
      const oldest = speedSamples[0];
      const dt = (now - oldest.at) / 1000;
      if (dt >= 0.15) {
        bytesPerSec = Math.max(0, (receivedBytes - oldest.bytes) / dt);
      }
    }
    if (!bytesPerSec && firstByteAt && now > firstByteAt) {
      const dtAll = (now - firstByteAt) / 1000;
      if (dtAll >= 0.15) {
        bytesPerSec = Math.max(0, receivedBytes / dtAll);
      }
    }

    const percent =
      totalBytes > 0
        ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
        : null;
    const etaSeconds =
      totalBytes > receivedBytes && bytesPerSec > 0
        ? Math.max(1, Math.ceil((totalBytes - receivedBytes) / bytesPerSec))
        : null;

    lastProgressEmitAt = now;
    try {
      onProgress({
        receivedBytes,
        totalBytes,
        bytesPerSec: Math.round(bytesPerSec),
        etaSeconds,
        percent,
      });
    } catch {}
  };

  const restoreDefaultBehavior = async () => {
    if (restoredBehavior) return;
    restoredBehavior = true;
    await events
      .send("Browser.setDownloadBehavior", {
        ...scope,
        behavior: "default",
        eventsEnabled: true,
      })
      .catch(() => {});
  };

  try {
    events.on("Target.targetCreated", ({ targetInfo }) => {
      if (targets.has(targetInfo.openerId)) targets.add(targetInfo.targetId);
    });
    await events.send("Target.setDiscoverTargets", {
      discover: true,
      filter: [{ type: "page" }],
    });
    await events.send("Browser.setDownloadBehavior", {
      ...scope,
      behavior: "allowAndName",
      downloadPath: stageDir,
      eventsEnabled: true,
    });
    signal.throwIfAborted();

    let targetCount = Math.max(1, expectedCount);

    const transfer = new Promise((resolve, reject) => {
      const maybeScheduleRestore = () => {
        if (restoredBehavior || restoreTimer) return;
        if (tracked.size < targetCount) return;
        const items = [...tracked.values()];
        if (items.length > 0 && items.every((item) => item.lockedIn)) {
          restoreTimer = setTimeout(() => {
            void restoreDefaultBehavior();
          }, 1000);
        }
      };

      const checkDone = () => {
        if (tracked.size < targetCount) return;
        const items = [...tracked.values()];
        if (items.length > 0 && items.every((item) => item.completed)) {
          finishedAll = true;
          clearTimeout(startTimer);
          clearTimeout(settleTimer);
          clearTimeout(restoreTimer);
          clearInterval(pollInterval);
          clearInterval(stallInterval);
          emitProgress(true);
          resolve(items);
        }
      };

      cancelHandler = () => reject(Error("The download was interrupted."));
      signal.addEventListener("abort", cancelHandler, { once: true });
      events.once("close", cancelHandler);

      startTimer = setTimeout(
        () =>
          reject(
            Object.assign(Error("The site did not start a file download."), {
              code: "DOWNLOAD_START_TIMEOUT",
              transient: true,
            }),
          ),
        startTimeoutMs,
      );

      if (stallTimeoutMs > 0) {
        const checkEvery = Math.max(150, Math.min(2000, Math.floor(stallTimeoutMs / 3)));
        stallInterval = setInterval(() => {
          if (finishedAll || tracked.size === 0) return;
          const hasIncomplete = [...tracked.values()].some((item) => !item.completed);
          if (!hasIncomplete) return;
          if (Date.now() - lastByteAdvanceAt > stallTimeoutMs) {
            clearInterval(stallInterval);
            const secs = Math.max(1, Math.round(stallTimeoutMs / 1000));
            reject(
              Object.assign(
                Error(`Download stream stalled with no byte progress for ${secs}s.`),
                { code: "STREAM_STALLED", transient: true },
              ),
            );
          }
        }, checkEvery);
      }

      events.on("Browser.downloadWillBegin", (event) => {
        const urlStr = event.url || "";
        const fromTarget =
          targets.has(event.frameId) ||
          (pageOrigin && urlStr.startsWith(`blob:${pageOrigin}/`)) ||
          /^blob:https?:\/\/(?:www\.)?videodownloader\.site\//i.test(urlStr);
        if (!fromTarget) return;
        if (tracked.size >= targetCount && !tracked.has(event.guid)) return;

        clearTimeout(startTimer);
        lastByteAdvanceAt = Date.now();
        tracked.set(event.guid, {
          guid: event.guid,
          url: event.url || "",
          suggestedFilename: event.suggestedFilename || "",
          filePath: path.join(stageDir, event.guid),
          lockedIn: false,
          completed: false,
          receivedBytes: 0,
          totalBytes: 0,
        });

        if (tracked.size >= targetCount) {
          clearTimeout(settleTimer);
          clearInterval(pollInterval);
          maybeScheduleRestore();
        } else if (targetCount > 1 && tracked.size >= 1) {
          clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            if (tracked.size < targetCount && tracked.size >= 1) {
              targetCount = tracked.size;
              maybeScheduleRestore();
              checkDone();
            }
          }, settleAfterFirstMs);

          if (typeof shouldSettleEarly === "function" && !pollInterval) {
            pollInterval = setInterval(async () => {
              if (tracked.size >= targetCount) {
                clearInterval(pollInterval);
                pollInterval = null;
                return;
              }
              const settled = await shouldSettleEarly().catch(() => false);
              if (settled && tracked.size >= 1) {
                clearInterval(pollInterval);
                pollInterval = null;
                clearTimeout(settleTimer);
                settleTimer = setTimeout(() => {
                  if (tracked.size < targetCount) {
                    targetCount = tracked.size;
                    maybeScheduleRestore();
                    checkDone();
                  }
                }, 1800);
              }
            }, 1200);
          }
        }
      });

      events.on("Browser.downloadProgress", (event) => {
        const entry = tracked.get(event.guid);
        if (!entry) return;
        if (event.state === "canceled") {
          cancelHandler();
          return;
        }
        if (event.filePath) {
          entry.filePath = event.filePath;
        }
        const rec = Number(event.receivedBytes) || 0;
        const tot = Number(event.totalBytes) || 0;
        if (rec > entry.receivedBytes) {
          entry.receivedBytes = rec;
        }
        if (tot > 0) {
          entry.totalBytes = tot;
        }

        let currentSum = 0;
        for (const it of tracked.values()) {
          currentSum += it.receivedBytes || 0;
        }
        if (currentSum > lastTotalReceived) {
          const wasZero = lastTotalReceived === 0;
          lastTotalReceived = currentSum;
          lastByteAdvanceAt = Date.now();
          emitProgress(wasZero);
        } else {
          emitProgress(false);
        }

        if (event.state === "inProgress") {
          if (rec > 0 && !entry.lockedIn) {
            entry.lockedIn = true;
            maybeScheduleRestore();
          }
          return;
        }
        entry.lockedIn = true;
        entry.completed = true;
        if (entry.totalBytes > 0 && entry.receivedBytes < entry.totalBytes) {
          entry.receivedBytes = entry.totalBytes;
        }
        lastByteAdvanceAt = Date.now();
        maybeScheduleRestore();
        checkDone();
      });
    });

    const [files] = await Promise.all([transfer, trigger()]);
    return {
      files,
      cleanup: () => rm(stageDir, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  } finally {
    clearTimeout(startTimer);
    clearTimeout(settleTimer);
    clearTimeout(restoreTimer);
    clearInterval(pollInterval);
    clearInterval(stallInterval);
    if (cancelHandler) {
      signal.removeEventListener("abort", cancelHandler);
      events.off("close", cancelHandler);
    }
    if (!finishedAll && tracked.size > 0) {
      for (const item of tracked.values()) {
        if (!item.completed) {
          await events
            .send("Browser.cancelDownload", { ...scope, guid: item.guid })
            .catch(() => {});
        }
      }
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
    await restoreDefaultBehavior();
    await events.detach().catch(() => {});
  }
}

export async function downloadFromTab(
  page,
  button,
  signal,
  { onProgress = null, stallTimeoutMs = 45000, speedLimitBytesPerSec = 0 } = {},
) {
  const { files, cleanup } = await downloadFilesFromTab(
    page,
    () => clickControl(button, { sameTab: true }),
    {
      signal,
      expectedCount: 1,
      startTimeoutMs: 90000,
      stallTimeoutMs,
      speedLimitBytesPerSec,
      onProgress,
    },
  );
  return {
    filePath: files[0]?.filePath,
    cleanup,
  };
}
