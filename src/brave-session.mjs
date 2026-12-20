import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const connectHelp =
  "In your browser window, open brave://inspect/#remote-debugging (or chrome://inspect/#remote-debugging) and enable “Allow remote debugging for this browser instance”. Retry and choose Allow when prompted.";

function setupError(message) {
  return Object.assign(Error(message), { code: "BRAVE_SESSION_UNAVAILABLE" });
}

function getBrowserDefinitions() {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const prog = process.env.ProgramFiles || "C:\\Program Files";
  const prog86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const macSupport = path.join(home, "Library", "Application Support");
  const linuxConfig = process.env.XDG_CONFIG_HOME || path.join(home, ".config");

  if (process.platform === "win32") {
    return [
      {
        id: "brave",
        name: "Brave",
        inspectUrl: "brave://inspect/#remote-debugging",
        dataDirs: [
          process.env.BRAVE_USER_DATA_DIR,
          path.join(localApp, "BraveSoftware", "Brave-Browser", "User Data"),
        ].filter(Boolean),
        executables: [
          process.env.BRAVE_PATH,
          path.join(prog, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(prog86, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
          path.join(localApp, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
        ].filter(Boolean),
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        dataDirs: [path.join(localApp, "Microsoft", "Edge", "User Data")],
        executables: [
          path.join(prog, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(prog86, "Microsoft", "Edge", "Application", "msedge.exe"),
          path.join(localApp, "Microsoft", "Edge", "Application", "msedge.exe"),
        ],
      },
      {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        dataDirs: [path.join(localApp, "Google", "Chrome", "User Data")],
        executables: [
          path.join(prog, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(prog86, "Google", "Chrome", "Application", "chrome.exe"),
          path.join(localApp, "Google", "Chrome", "Application", "chrome.exe"),
        ],
      },
      {
        id: "vivaldi",
        name: "Vivaldi",
        inspectUrl: "vivaldi://inspect/#remote-debugging",
        dataDirs: [path.join(localApp, "Vivaldi", "User Data")],
        executables: [
          path.join(localApp, "Vivaldi", "Application", "vivaldi.exe"),
          path.join(prog, "Vivaldi", "Application", "vivaldi.exe"),
        ],
      },
    ];
  }

  if (process.platform === "darwin") {
    return [
      {
        id: "brave",
        name: "Brave",
        inspectUrl: "brave://inspect/#remote-debugging",
        dataDirs: [
          process.env.BRAVE_USER_DATA_DIR,
          path.join(macSupport, "BraveSoftware", "Brave-Browser"),
        ].filter(Boolean),
        executables: [
          process.env.BRAVE_PATH,
          "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ].filter(Boolean),
      },
      {
        id: "chrome",
        name: "Google Chrome",
        inspectUrl: "chrome://inspect/#remote-debugging",
        dataDirs: [path.join(macSupport, "Google", "Chrome")],
        executables: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        inspectUrl: "edge://inspect/#remote-debugging",
        dataDirs: [path.join(macSupport, "Microsoft Edge")],
        executables: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
      },
      {
        id: "vivaldi",
        name: "Vivaldi",
        inspectUrl: "vivaldi://inspect/#remote-debugging",
        dataDirs: [path.join(macSupport, "Vivaldi")],
        executables: ["/Applications/Vivaldi.app/Contents/MacOS/Vivaldi"],
      },
    ];
  }

  return [
    {
      id: "brave",
      name: "Brave",
      inspectUrl: "brave://inspect/#remote-debugging",
      dataDirs: [
        process.env.BRAVE_USER_DATA_DIR,
        path.join(linuxConfig, "BraveSoftware", "Brave-Browser"),
      ].filter(Boolean),
      executables: [
        process.env.BRAVE_PATH,
        "/usr/bin/brave-browser",
        "/usr/bin/brave",
      ].filter(Boolean),
    },
    {
      id: "chrome",
      name: "Google Chrome",
      inspectUrl: "chrome://inspect/#remote-debugging",
      dataDirs: [path.join(linuxConfig, "google-chrome"), path.join(linuxConfig, "chromium")],
      executables: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
    },
    {
      id: "edge",
      name: "Microsoft Edge",
      inspectUrl: "edge://inspect/#remote-debugging",
      dataDirs: [path.join(linuxConfig, "microsoft-edge")],
      executables: ["/usr/bin/microsoft-edge"],
    },
    {
      id: "vivaldi",
      name: "Vivaldi",
      inspectUrl: "vivaldi://inspect/#remote-debugging",
      dataDirs: [path.join(linuxConfig, "vivaldi")],
      executables: ["/usr/bin/vivaldi"],
    },
  ];
}

export function detectAvailableBrowsers() {
  return getBrowserDefinitions()
    .map((b) => {
      const exe = b.executables.find((p) => p && existsSync(p)) || null;
      const dataDir = b.dataDirs.find((d) => d && existsSync(d)) || b.dataDirs[0] || null;
      const hasActivePort = Boolean(
        dataDir && existsSync(path.join(dataDir, "DevToolsActivePort")),
      );
      return {
        id: b.id,
        name: b.name,
        inspectUrl: b.inspectUrl,
        executablePath: exe,
        dataDir,
        installed: Boolean(exe || (dataDir && existsSync(dataDir))),
        hasActivePort,
      };
    })
    .filter((b) => b.installed);
}

export function findBraveExecutable() {
  const defs = getBrowserDefinitions();
  const brave = defs.find((d) => d.id === "brave");
  return brave?.executables.find((candidate) => existsSync(candidate)) || null;
}

export function findBrowserExecutable(preferredBrowser = "auto") {
  const defs = getBrowserDefinitions();
  const ordered =
    preferredBrowser && preferredBrowser !== "auto"
      ? [
          ...defs.filter((d) => d.id === preferredBrowser),
          ...defs.filter((d) => d.id !== preferredBrowser),
        ]
      : defs;
  for (const def of ordered) {
    const found = def.executables.find((p) => p && existsSync(p));
    if (found) {
      return {
        id: def.id,
        name: def.name,
        inspectUrl: def.inspectUrl,
        executablePath: found,
      };
    }
  }
  return null;
}

function parseDevToolsMarker(marker) {
  const [port, wsPath = "/devtools/browser"] = String(marker || "")
    .trim()
    .split(/\r?\n/);
  if (
    !/^\d+$/.test(port) ||
    Number(port) < 1 ||
    Number(port) > 65535 ||
    !/^\/devtools\/browser(?:\/[a-zA-Z0-9-]+)?$/.test(wsPath)
  ) {
    return null;
  }
  return { port: Number(port), wsPath };
}

function checkTcpListening(port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function isDisconnectedCdpError(err) {
  const msg = String(err?.message || "");
  return /Target page, context or browser has been closed|Browser has been closed|Target closed|Session closed|WebSocket is not open|Connection closed|Protocol error.*closed/i.test(
    msg,
  );
}

async function applyTabSpeedLimit(page, bytesPerSec) {
  if (!page || page.isClosed()) return;
  const limit = Number(bytesPerSec) || 0;
  const session = await page.context().newCDPSession(page).catch(() => null);
  if (!session) return;
  try {
    await session.send("Network.enable").catch(() => {});
    await session
      .send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: limit > 0 ? limit : -1,
        uploadThroughput: -1,
      })
      .catch(() => {});
  } finally {
    await session.detach().catch(() => {});
  }
}

async function createSilentBackgroundPage(browser, dashboardOrigins) {
  const defaultContext = browser.contexts()[0];
  if (!defaultContext) {
    throw setupError("Open a normal browser window first, then click Retry.");
  }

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

    try {
      await browserCdp.send("Target.createTarget", {
        url: "about:blank",
        background: true,
        ...(browserContextId ? { browserContextId } : {}),
      });
    } catch {
      // If referencePage's browserContextId belonged to a closed window, retry without it
      await browserCdp.send("Target.createTarget", {
        url: "about:blank",
        background: true,
      });
    }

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
      throw Error("Could not create background tab in browser.");
    }
    await created
      .evaluate(() => {
        window.opener = null;
      })
      .catch(() => {});
    return created;
  } finally {
    await browserCdp.detach().catch(() => {});
  }
}

export function createBraveSession(explicitDataDir) {
  let browser;
  let connectedBrowserName = "Brave";
  let lastVerifiedAt = 0;
  let connecting = null;
  let catalogTab = null;
  let downloadTab = null;
  let prefetchTab = null;
  const extraTabs = new Set();
  let catalogGate = Promise.resolve();
  let downloadGate = Promise.resolve();
  let prefetchGate = Promise.resolve();
  let preferredBrowser = "auto";
  let speedLimitBytesPerSec = 0;

  async function resolveCandidateMarkers() {
    if (explicitDataDir) {
      const marker = await readFile(
        path.join(explicitDataDir, "DevToolsActivePort"),
        "utf8",
      ).catch(() => "");
      const parsed = parseDevToolsMarker(marker);
      return parsed
        ? [{ ...parsed, browserId: "brave", browserName: "Brave" }]
        : [];
    }

    const defs = getBrowserDefinitions();
    const ordered =
      preferredBrowser && preferredBrowser !== "auto"
        ? [
            ...defs.filter((d) => d.id === preferredBrowser),
            ...defs.filter((d) => d.id !== preferredBrowser),
          ]
        : defs;

    const candidates = [];
    for (const def of ordered) {
      for (const dir of def.dataDirs) {
        if (!dir) continue;
        const marker = await readFile(
          path.join(dir, "DevToolsActivePort"),
          "utf8",
        ).catch(() => "");
        const parsed = parseDevToolsMarker(marker);
        if (parsed) {
          candidates.push({
            ...parsed,
            browserId: def.id,
            browserName: def.name,
            inspectUrl: def.inspectUrl,
          });
        }
      }
    }
    return candidates;
  }

  async function verifyLiveBrowser(instance) {
    if (!instance?.isConnected()) return false;
    if (Date.now() - lastVerifiedAt < 8000) return true;
    try {
      const cdp = await Promise.race([
        instance.newBrowserCDPSession(),
        sleep(1500).then(() => null),
      ]);
      if (!cdp) return false;
      try {
        await Promise.race([
          cdp.send("Browser.getVersion"),
          sleep(1500).then(() => {
            throw Error("CDP ping timeout");
          }),
        ]);
        lastVerifiedAt = Date.now();
        return true;
      } finally {
        await cdp.detach().catch(() => {});
      }
    } catch {
      return false;
    }
  }

  function resetDeadBrowser(targetInstance = browser) {
    if (browser === targetInstance) {
      browser = undefined;
      catalogTab = null;
      downloadTab = null;
      lastVerifiedAt = 0;
    }
  }

  async function establishConnection() {
    const candidates = await resolveCandidateMarkers();
    if (!candidates.length) {
      throw setupError(connectHelp);
    }

    // Prefer candidates whose TCP debugging port is actively listening right now
    const reachable = [];
    for (const cand of candidates) {
      if (await checkTcpListening(cand.port, 450)) {
        reachable.push(cand);
      }
    }
    const toTry = reachable.length > 0 ? reachable : [candidates[0]];
    let lastErr = null;

    for (const cand of toTry) {
      try {
        const attached = await chromium.connectOverCDP(
          `ws://127.0.0.1:${cand.port}${cand.wsPath}`,
          {
            noDefaults: true,
            timeout: 5 * 60_000,
          },
        );
        attached.on("disconnected", () => {
          resetDeadBrowser(attached);
        });
        browser = attached;
        connectedBrowserName = cand.browserName || "Brave";
        lastVerifiedAt = Date.now();
        return attached;
      } catch (err) {
        lastErr = err;
      }
    }

    const msg = String(lastErr?.message || "");
    const message = /ECONNREFUSED/i.test(msg)
      ? "The browser's debugging listener closed. Open your usual Brave/Chrome/Edge window and retry."
      : /403|denied|forbidden/i.test(msg)
        ? "The browser declined the connection. Retry and choose Allow when prompted."
        : "Remote debugging was found, but the connection did not complete. Retry and choose Allow if prompted.";
    throw setupError(message);
  }

  async function connect(signal) {
    signal?.throwIfAborted();
    if (browser?.isConnected()) {
      const alive = await verifyLiveBrowser(browser);
      if (alive) return browser;
      resetDeadBrowser(browser);
    }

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

  function withCatalogTab(signal, { dashboardOrigins } = {}, task) {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        const attached = await connect(signal);
        signal?.throwIfAborted();
        try {
          if (!catalogTab || catalogTab.isClosed()) {
            catalogTab = await createSilentBackgroundPage(attached, dashboardOrigins);
            catalogTab.on("close", () => {
              if (catalogTab?.isClosed()) catalogTab = null;
            });
          }
          return await task(catalogTab, attached);
        } catch (err) {
          if (attempt === 0 && !signal?.aborted && isDisconnectedCdpError(err)) {
            catalogTab = null;
            resetDeadBrowser(attached);
            continue;
          }
          throw err;
        }
      }
    };

    const next = catalogGate.then(run, run);
    catalogGate = next.catch(() => {});
    return next;
  }

  function withDownloadTab(signal, { dashboardOrigins } = {}, task) {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        const attached = await connect(signal);
        signal?.throwIfAborted();
        try {
          if (!downloadTab || downloadTab.isClosed()) {
            downloadTab = await createSilentBackgroundPage(attached, dashboardOrigins);
            downloadTab.on("close", () => {
              if (downloadTab?.isClosed()) downloadTab = null;
            });
            if (speedLimitBytesPerSec > 0) {
              await applyTabSpeedLimit(downloadTab, speedLimitBytesPerSec);
            }
          }
          return await task(downloadTab, attached);
        } catch (err) {
          if (attempt === 0 && !signal?.aborted && isDisconnectedCdpError(err)) {
            downloadTab = null;
            resetDeadBrowser(attached);
            continue;
          }
          throw err;
        }
      }
    };

    const next = downloadGate.then(run, run);
    downloadGate = next.catch(() => {});
    return next;
  }

  function withWorkTab(signal, opts, task) {
    return withDownloadTab(signal, opts, task);
  }

  // Dedicated background tab for staging the NEXT queued episode while the
  // active one is still downloading. It never shares navigation state with
  // downloadTab or catalogTab, so prefetching cannot interrupt either.
  function withPrefetchTab(signal, { dashboardOrigins } = {}, task) {
    const run = async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        signal?.throwIfAborted();
        const attached = await connect(signal);
        signal?.throwIfAborted();
        try {
          if (!prefetchTab || prefetchTab.isClosed()) {
            prefetchTab = await createSilentBackgroundPage(attached, dashboardOrigins);
            prefetchTab.on("close", () => {
              if (prefetchTab?.isClosed()) prefetchTab = null;
            });
          }
          return await task(prefetchTab, attached);
        } catch (err) {
          if (attempt === 0 && !signal?.aborted && isDisconnectedCdpError(err)) {
            prefetchTab = null;
            resetDeadBrowser(attached);
            continue;
          }
          throw err;
        }
      }
    };

    const next = prefetchGate.then(run, run);
    prefetchGate = next.catch(() => {});
    return next;
  }

  function releasePrefetchTab() {
    const tab = prefetchTab;
    prefetchTab = null;
    if (tab && !tab.isClosed()) {
      return tab.close().catch(() => {});
    }
    return Promise.resolve();
  }

  // Open a fresh silent background tab callers own and close themselves. Used
  // to pre-stage the next queued episode so several stages can coexist.
  async function openBackgroundTab({ signal, dashboardOrigins } = {}) {
    signal?.throwIfAborted();
    const attached = await connect(signal);
    signal?.throwIfAborted();
    const page = await createSilentBackgroundPage(attached, dashboardOrigins);
    extraTabs.add(page);
    page.on("close", () => extraTabs.delete(page));
    return { page, browser: attached };
  }

  async function focusWorkTab({ prefer = "download" } = {}) {
    const attached = await connect(AbortSignal.timeout(10000));
    const ordered =
      prefer === "catalog"
        ? [catalogTab, downloadTab, prefetchTab]
        : [downloadTab, prefetchTab, catalogTab];
    let targetPage = ordered.find((p) => p && !p.isClosed()) || null;

    if (!targetPage) {
      for (const ctx of attached.contexts()) {
        for (const p of ctx.pages()) {
          if (p.isClosed()) continue;
          const u = p.url();
          if (/animepahe|videodownloader|kwik|pahe\./i.test(u)) {
            targetPage = p;
            break;
          }
        }
        if (targetPage) break;
      }
    }

    if (!targetPage) {
      throw Error("No active verification tab is open right now.");
    }

    const tabSession = await targetPage.context().newCDPSession(targetPage);
    try {
      const { targetInfo } = await tabSession.send("Target.getTargetInfo");
      if (targetInfo?.targetId) {
        await tabSession.send("Target.activateTarget", {
          targetId: targetInfo.targetId,
        });
      } else {
        await targetPage.bringToFront();
      }
    } finally {
      await tabSession.detach().catch(() => {});
    }

    return {
      focused: true,
      url: targetPage.url(),
    };
  }

  async function getStatus({ autoConnect = false } = {}) {
    if (browser?.isConnected()) {
      const alive = await verifyLiveBrowser(browser);
      if (alive) {
        return {
          connected: true,
          portReady: true,
          browserName: connectedBrowserName,
          browsers: detectAvailableBrowsers(),
        };
      }
      resetDeadBrowser(browser);
    }

    const candidates = await resolveCandidateMarkers();
    let activePortCandidate = null;
    for (const cand of candidates) {
      if (await checkTcpListening(cand.port, 350)) {
        activePortCandidate = cand;
        break;
      }
    }

    if (activePortCandidate && autoConnect && !connecting) {
      try {
        await connect(AbortSignal.timeout(2200));
        return {
          connected: true,
          portReady: true,
          browserName: connectedBrowserName,
          browsers: detectAvailableBrowsers(),
        };
      } catch {}
    }

    return {
      connected: Boolean(browser?.isConnected()),
      portReady: Boolean(activePortCandidate),
      browserName: activePortCandidate?.browserName || connectedBrowserName,
      inspectUrl:
        activePortCandidate?.inspectUrl || "brave://inspect/#remote-debugging",
      browsers: detectAvailableBrowsers(),
    };
  }

  async function launchBrave({
    executablePath,
    browserId = preferredBrowser,
    spawnProcess = spawn,
  } = {}) {
    if (browser?.isConnected() && (await verifyLiveBrowser(browser))) {
      return {
        launched: false,
        connected: true,
        message: `${connectedBrowserName} is already connected.`,
      };
    }
    try {
      await connect(AbortSignal.timeout(1800));
      return {
        launched: false,
        connected: true,
        message: `Connected to running ${connectedBrowserName} window.`,
      };
    } catch {}

    const detected = executablePath
      ? {
          id: "brave",
          name: "Brave",
          inspectUrl: "brave://inspect/#remote-debugging",
          executablePath,
        }
      : findBrowserExecutable(browserId);

    if (!detected?.executablePath) {
      throw Error(
        "Could not locate Brave, Edge, Chrome, or Vivaldi. Open your browser manually and enable brave://inspect/#remote-debugging.",
      );
    }

    const child = spawnProcess(detected.executablePath, [detected.inspectUrl], {
      detached: true,
      stdio: "ignore",
    });
    child.unref?.();

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await sleep(350);
      try {
        await connect(AbortSignal.timeout(1500));
        return {
          launched: true,
          connected: true,
          message: `${detected.name} launched and connected.`,
        };
      } catch {}
    }

    return {
      launched: true,
      connected: false,
      inspectUrl: detected.inspectUrl,
      message: `${detected.name} opened. Enable “Allow remote debugging for this browser instance” on ${detected.inspectUrl}, then click Retry (or wait a moment for auto-connect).`,
    };
  }

  function setPreferredBrowser(nextBrowserId) {
    preferredBrowser =
      typeof nextBrowserId === "string" && nextBrowserId.trim()
        ? nextBrowserId.trim().toLowerCase()
        : "auto";
  }

  function setSpeedLimit(bytesPerSec) {
    speedLimitBytesPerSec = Math.max(0, Math.trunc(Number(bytesPerSec) || 0));
    if (downloadTab && !downloadTab.isClosed()) {
      void applyTabSpeedLimit(downloadTab, speedLimitBytesPerSec);
    }
  }

  return {
    connect,
    isConnected: () => Boolean(browser?.isConnected()),
    getStatus,
    setPreferredBrowser,
    setSpeedLimit,
    getSpeedLimit: () => speedLimitBytesPerSec,
    withCatalogTab,
    withDownloadTab,
    withWorkTab,
    withPrefetchTab,
    releasePrefetchTab,
    openBackgroundTab,
    focusWorkTab,
    launchBrave,
    async disconnect() {
      for (const tab of [catalogTab, downloadTab, prefetchTab, ...extraTabs]) {
        if (tab && !tab.isClosed()) {
          await tab.close().catch(() => {});
        }
      }
      extraTabs.clear();
      catalogTab = null;
      downloadTab = null;
      prefetchTab = null;
      await browser?.close().catch(() => {});
      browser = undefined;
      lastVerifiedAt = 0;
    },
  };
}

export async function openEpisodeTab(browser, _dashboardTab, dashboardOrigins) {
  return createSilentBackgroundPage(browser, dashboardOrigins);
}

export async function clickControl(locator, { sameTab = false } = {}) {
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
