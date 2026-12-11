import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const connectHelp =
  "In your usual Brave window, open brave://inspect/#remote-debugging and enable “Allow remote debugging for this browser instance”. Retry and choose Allow when Brave asks.";

function setupError(message) {
  return Object.assign(Error(message), { code: "BRAVE_SESSION_UNAVAILABLE" });
}

function userDataDir() {
  if (process.env.BRAVE_USER_DATA_DIR) return process.env.BRAVE_USER_DATA_DIR;
  const home = os.homedir();
  if (process.platform === "win32")
    return path.join(
      process.env.LOCALAPPDATA || path.join(home, "AppData", "Local"),
      "BraveSoftware",
      "Brave-Browser",
      "User Data",
    );
  const config =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.join(config, "BraveSoftware", "Brave-Browser");
}

async function createSilentBackgroundPage(browser, dashboardOrigins) {
  const defaultContext = browser.contexts()[0];
  if (!defaultContext) {
    throw setupError("Open a normal Brave window first, then click Retry.");
  }

  // Locate the browserContextId of the Episode Desk dashboard tab if open
  let targetContext = defaultContext;
  let referencePage = defaultContext.pages().find((p) => !p.isClosed()) || null;

  for (const ctx of browser.contexts()) {
    for (const tab of ctx.pages()) {
      if (tab.isClosed()) continue;
      try {
        if (dashboardOrigins?.has(new URL(tab.url()).origin)) {
          targetContext = ctx;
          referencePage = tab;
          break;
        }
      } catch {}
    }
  }

  let browserContextId;
  if (referencePage) {
    const tabCdp = await targetContext.newCDPSession(referencePage).catch(() => null);
    if (tabCdp) {
      try {
        const info = await tabCdp.send("Target.getTargetInfo");
        browserContextId = info?.targetInfo?.browserContextId;
      } catch {} finally {
        await tabCdp.detach().catch(() => {});
      }
    }
  }

  const browserCdp = await browser.newBrowserCDPSession();
  try {
    const before = new Set(targetContext.pages());
    const pageEvent = targetContext
      .waitForEvent("page", { timeout: 8000 })
      .catch(() => null);

    // background: true creates the tab strictly behind active work without stealing focus
    await browserCdp.send("Target.createTarget", {
      url: "about:blank",
      background: true,
      ...(browserContextId ? { browserContextId } : {}),
    });

    let created = targetContext.pages().find((p) => !before.has(p));
    if (!created) {
      created = await pageEvent;
    }
    if (!created) {
      for (let i = 0; i < 15 && !created; i++) {
        await sleep(80);
        created = targetContext.pages().find((p) => !before.has(p));
      }
    }
    if (!created) {
      throw Error("Could not create background tab in Brave.");
    }
    await created.evaluate(() => {
      window.opener = null;
    }).catch(() => {});
    return created;
  } finally {
    await browserCdp.detach().catch(() => {});
  }
}

export function createBraveSession(dataDir = userDataDir()) {
  let browser;
  let connecting = null;
  let sharedTab = null;
  let tabGate = Promise.resolve();

  async function establishConnection() {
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
          timeout: 5 * 60_000,
        },
      );
      attached.on("disconnected", () => {
        if (browser === attached) {
          browser = undefined;
          sharedTab = null;
        }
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

  async function connect(signal) {
    signal?.throwIfAborted();
    if (browser?.isConnected()) return browser;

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
  }

  // Serializes access to the single shared background tab so Episode Desk
  // never opens more than one work tab at a time unless the user closes it.
  function withWorkTab(signal, { dashboardOrigins } = {}, task) {
    const run = async () => {
      signal?.throwIfAborted();
      const attached = await connect(signal);
      signal?.throwIfAborted();
      if (!sharedTab || sharedTab.isClosed()) {
        sharedTab = await createSilentBackgroundPage(attached, dashboardOrigins);
        sharedTab.on("close", () => {
          if (sharedTab?.isClosed()) sharedTab = null;
        });
      }
      return await task(sharedTab, attached);
    };

    const next = tabGate.then(run, run);
    tabGate = next.catch(() => {});
    return next;
  }

  return {
    connect,
    withWorkTab,
    async disconnect() {
      if (sharedTab && !sharedTab.isClosed()) {
        await sharedTab.close().catch(() => {});
      }
      sharedTab = null;
      await browser?.close().catch(() => {});
      browser = undefined;
    },
  };
}

export async function openEpisodeTab(browser, _dashboardTab, dashboardOrigins) {
  return createSilentBackgroundPage(browser, dashboardOrigins);
}

export async function clickControl(locator, { sameTab = false } = {}) {
  // A background tab may stop painting. Resolve and activate the current
  // element in one DOM read, stripping target="_blank" when sameTab is set
  // so Brave never spawns foreground popup tabs that steal user focus.
  const deadline = Date.now() + 30000;
  do {
    const clicked = await locator.evaluateAll(([el], keepSameTab) => {
      if (
        !el ||
        !el.getClientRects().length ||
        el.closest(':disabled, .disabled, [aria-disabled="true"], [inert]')
      )
        return false;
      const style = getComputedStyle(el);
      if (style.visibility !== "visible" || style.pointerEvents === "none")
        return false;
      if (keepSameTab) {
        const anchor = el.closest("a[target]");
        if (anchor) anchor.removeAttribute("target");
        const form = el.closest("form[target]");
        if (form) form.removeAttribute("target");
        if (el.hasAttribute?.("target")) el.removeAttribute("target");
      }
      el.click();
      return true;
    }, sameTab);
    if (clicked) return;
    await sleep(150);
  } while (Date.now() < deadline);
  throw Error("The site control did not become visible and enabled.");
}
