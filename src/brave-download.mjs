import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clickControl } from "./brave-session.mjs";

// Stream the download silently into a private staging folder via CDP
// allowAndName so Brave's Save-As Explorer dialog never pops up or steals focus,
// then immediately restore Brave's default download behavior for personal tabs.
export async function downloadFromTab(page, button, signal) {
  const context = page.context();
  const tabSession = await context.newCDPSession(page);
  let source;
  try {
    ({ targetInfo: source } = await tabSession.send("Target.getTargetInfo"));
  } finally {
    await tabSession.detach().catch(() => {});
  }

  const stageDir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-stage-"));
  const events = await context.browser().newBrowserCDPSession();
  const targets = new Set([source.targetId]);
  const scope = {
    ...(source.browserContextId ? { browserContextId: source.browserContextId } : {}),
  };

  let timer,
    guid,
    cancel,
    finished = false,
    restoredBehavior = false;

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

    const transfer = new Promise((resolve, reject) => {
      cancel = () => reject(Error("The episode download was interrupted."));
      signal.addEventListener("abort", cancel, { once: true });
      events.once("close", cancel);
      timer = setTimeout(
        () => reject(Error("Kwik did not start a file download.")),
        90000,
      );

      events.on("Browser.downloadWillBegin", (event) => {
        if (!targets.has(event.frameId) || guid) return;
        guid = event.guid;
        clearTimeout(timer);
        // Target path is locked in; immediately restore normal Save-As behavior
        // for any personal downloads the user triggers in their own tabs.
        void restoreDefaultBehavior();
      });

      events.on("Browser.downloadProgress", (event) => {
        if (event.guid !== guid || event.state === "inProgress") return;
        finished = true;
        if (event.state === "canceled") {
          cancel();
        } else {
          resolve(event.filePath || path.join(stageDir, guid));
        }
      });
    });

    const [file] = await Promise.all([
      transfer,
      clickControl(button, { sameTab: true }),
    ]);
    return {
      filePath: file,
      cleanup: () => rm(stageDir, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
    if (cancel) {
      signal.removeEventListener("abort", cancel);
      events.off("close", cancel);
    }
    if (guid && !finished) {
      await events.send("Browser.cancelDownload", { ...scope, guid }).catch(() => {});
      await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    }
    await restoreDefaultBehavior();
    await events.detach().catch(() => {});
  }
}
