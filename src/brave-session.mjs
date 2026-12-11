import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const connectHelp =
  "In your usual Brave window, open brave://inspect/#remote-debugging and enable “Allow remote debugging for this browser instance”. Retry the episode and choose Allow when Brave asks.";

function setupError(message) {
  return Object.assign(Error(message), { code: "BRAVE_SESSION_UNAVAILABLE" });
}

function userDataDir() {
  if (process.env.BRAVE_USER_DATA_DIR) return process.env.BRAVE_USER_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "win32")
    return path.join(process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "BraveSoftware", "Brave-Browser", "User Data");
  const config = process.platform === "darwin"
    ? path.join(home, "Library", "Application Support")
    : process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(config, "BraveSoftware", "Brave-Browser");
}

export function createBraveSession(dataDir = userDataDir()) {
  let browser;
  let connecting = null;

  async function establishConnection() {
    // Brave writes this endpoint when its user enables remote debugging.
    const marker = await readFile(path.join(dataDir, "DevToolsActivePort"), "utf8")
      .catch(() => "");
    const [port, wsPath = "/devtools/browser"] = marker.trim().split(/\r?\n/);
    if (
      !/^\d+$/.test(port) ||
      Number(port) < 1 ||
      Number(port) > 65535 ||
      !/^\/devtools\/browser(?:\/[a-zA-Z0-9-]+)?$/.test(wsPath)
    ) {
      throw setupError(connectHelp);
    }
    try {
      const attached = await chromium.connectOverCDP(
        "ws://127.0.0.1:" + port + wsPath,
        {
          noDefaults: true,
          // Wait up to 5 minutes so the user only ever needs to click Allow once.
          timeout: 5 * 60_000,
        },
      );
      attached.on("disconnected", () => {
        if (browser === attached) browser = undefined;
      });
      browser = attached;
      return attached;
    } catch (err) {
      const message = /ECONNREFUSED/i.test(err.message)
        ? "Brave's debugging listener closed. Open your usual Brave window and retry."
        : /403|denied|forbidden/i.test(err.message)
          ? "Brave declined the connection. Retry and choose Allow in Brave."
          : "Brave's debugging setting was found, but the connection did not complete. Retry and choose Allow if Brave asks.";
      throw setupError(message);
    }
  }

  return {
    async connect(signal) {
      signal?.throwIfAborted();
      if (browser?.isConnected()) return browser;

      // Share a single in-flight CDP connection across all concurrent requests
      // so Brave never shows duplicate Allow prompts or drops a pending approval.
      if (!connecting) {
        connecting = establishConnection().finally(() => {
          connecting = null;
        });
      }

      if (!signal) return connecting;
      return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        connecting
          .then(resolve, reject)
          .finally(() => signal.removeEventListener("abort", onAbort));
      });
    },
    async disconnect() {
      // For a CDP attachment, close() disconnects the client from the running Brave.
      await browser?.close().catch(() => {});
      browser = undefined;
    },
  };
}

export async function openEpisodeTab(browser, dashboardTab, dashboardOrigins) {
  if (!dashboardTab) return browser.contexts()[0].newPage();
  for (const context of browser.contexts()) {
    for (const tab of context.pages()) {
      if (!dashboardOrigins?.has(new URL(tab.url()).origin)) continue;
      const matches = await tab.evaluate(
        (id) => document.documentElement.dataset.episodeDeskTab === id, dashboardTab,
      ).catch(() => false);
      if (!matches) continue;
      const [page] = await Promise.all([
        tab.waitForEvent("popup", { timeout: 10000 }),
        tab.evaluate(() => {
          if (!window.open("about:blank", "_blank"))
            throw Error("Allow pop-ups for the Episode Desk dashboard and retry the episode.");
        }),
      ]);
      return page;
    }
  }
  throw setupError("Open Episode Desk in the Brave window you want to use, then click Retry there.");
}

export async function clickControl(locator) {
  // A background tab may stop painting. Resolve and activate the current
  // element in one DOM read, including when the site replaces the control.
  const deadline = Date.now() + 30000;
  do {
    const clicked = await locator.evaluateAll(([el]) => {
      if (!el || !el.getClientRects().length ||
          el.closest(':disabled, .disabled, [aria-disabled="true"], [inert]')) return false;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible" || style.pointerEvents === "none") return false;
      el.click();
      return true;
    });
    if (clicked) return;
    await sleep(150);
  } while (Date.now() < deadline);
  throw Error("The site control did not become visible and enabled.");
}
