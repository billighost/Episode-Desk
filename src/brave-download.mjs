import { clickControl } from "./brave-session.mjs";
import { prepareSaveDialog } from "./windows-save-dialog.mjs";

// Keep Brave's download settings and match the transfer to the job's tab or popup.
export async function downloadFromTab(page, button, signal, { confirmSave = false } = {}) {
  const sourceURL = page.url();
  const context = page.context();
  const tabSession = await context.newCDPSession(page);
  let source;
  try {
    ({ targetInfo: source } = await tabSession.send("Target.getTargetInfo"));
  } finally {
    await tabSession.detach().catch(() => {});
  }

  const events = await context.browser().newBrowserCDPSession();
  const targets = new Set([source.targetId]);
  const scope = { browserContextId: source.browserContextId };
  let timer, guid, cancel, picker, filename, finished = false;
  try {
    events.on("Target.targetCreated", ({ targetInfo }) => {
      if (targets.has(targetInfo.openerId)) targets.add(targetInfo.targetId);
    });
    await events.send("Target.setDiscoverTargets", {
      discover: true, filter: [{ type: "page" }],
    });
    await events.send("Browser.setDownloadBehavior", {
      ...scope, behavior: "default", eventsEnabled: true,
    });
    if (confirmSave) picker = await prepareSaveDialog(events, signal);
    signal.throwIfAborted();
    const transfer = new Promise((resolve, reject) => {
      cancel = () => reject(Error("The episode download was interrupted."));
      signal.addEventListener("abort", cancel, { once: true });
      events.once("close", cancel);
      timer = setTimeout(() => reject(Error("Kwik did not start a file download.")), 90000);
      const otherNames = new Set();
      events.on("Browser.downloadWillBegin", (event) => {
        const name = event.suggestedFilename.toLowerCase();
        if (!targets.has(event.frameId)) {
          if (picker) {
            otherNames.add(name);
            if (name === filename) picker.stop();
          }
          return;
        }
        if (guid) return;
        guid = event.guid;
        filename = name;
        clearTimeout(timer);
        if (!otherNames.has(name)) picker?.confirm(event.suggestedFilename, [sourceURL, event.url]);
      });
      events.on("Browser.downloadProgress", (event) => {
        if (event.guid !== guid || event.state === "inProgress") return;
        finished = true;
        if (event.state === "canceled") cancel();
        else if (event.filePath) resolve(event.filePath);
        else reject(Error("Brave finished the download without reporting its path. Open Brave Downloads to locate the video."));
      });
    });
    const [file] = await Promise.all([transfer, clickControl(button)]);
    return file;
  } finally {
    picker?.stop();
    clearTimeout(timer);
    if (cancel) {
      signal.removeEventListener("abort", cancel);
      events.off("close", cancel);
    }
    if (guid && !finished)
      await events.send("Browser.cancelDownload", { ...scope, guid }).catch(() => {});
    await events.detach().catch(() => {});
  }
}
