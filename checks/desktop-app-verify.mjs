// End-to-end check of the built/installed Episode Desk desktop app (Windows
// first; works with any Tauri WebView2 build):
//   1. Launch the exe with WebView2 remote debugging enabled.
//   2. Wait for the bundled engine's /api/health on port 4317.
//   3. Attach via Playwright connectOverCDP and assert the WebView loaded the
//      engine UI (URL, title, "Latest Releases" content).
//   4. Force-kill ONLY the app process and assert the engine exits via the
//      parent watchdog and releases the store lock.
//
// Usage: node checks/desktop-app-verify.mjs --exe <path> [--port 4317]
//        [--state-dir <dir>] [--debug]

import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const value = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "1";
    args[key.slice(2)] = value;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const exe = args.exe ? path.resolve(args.exe) : null;
if (!exe || !existsSync(exe)) {
  console.error(
    "usage: node checks/desktop-app-verify.mjs --exe <path to episode-desk(.exe)> [--port 4317] [--state-dir <dir>]",
  );
  process.exit(2);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function getJson(url, timeoutMs = 2000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function waitFor(fn, { timeoutMs, intervalMs = 250, label }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(intervalMs);
  }
  throw new Error(
    `${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`,
  );
}

async function killAppOnly(pid) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
}

const port = Number(args.port || 4317);
const debugPort = await freePort();
const ownStateDir = !args["state-dir"];
const stateDir = ownStateDir
  ? await mkdtemp(path.join(os.tmpdir(), "episode-desk-app-"))
  : path.resolve(args["state-dir"]);
const lockPath = path.join(stateDir, "queue-v2.json.lock");
const healthUrl = `http://127.0.0.1:${port}/api/health`;
const stateUrl = `http://127.0.0.1:${port}/api/state`;

const env = {
  ...process.env,
  EPISODE_DESK_STATE_DIR: stateDir,
  // Keep persisted window geometry out of the real user profile.
  EPISODE_DESK_WINDOW_STATE: path.join(stateDir, "window-state.json"),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
};
const child = spawn(exe, [], {
  cwd: path.dirname(exe),
  env,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: false,
});
let appOutput = "";
child.stdout?.on("data", (d) => {
  appOutput += String(d);
});
child.stderr?.on("data", (d) => {
  appOutput += String(d);
});

let browser = null;
try {
  console.log(`launched ${exe} (pid ${child.pid}); waiting for ${healthUrl}`);
  const health = await waitFor(
    async () => {
      if (child.exitCode !== null) {
        throw new Error(`app exited early with code ${child.exitCode}`);
      }
      const h = await getJson(healthUrl);
      return h && h.app === "episode-desk" ? h : null;
    },
    { timeoutMs: 45000, label: "desktop app engine health" },
  );
  assert.equal(health.ok, true);
  assert.equal(health.port, port);
  console.log(`PASS engine healthy (pid ${health.pid}, version ${health.version})`);

  const state = await waitFor(
    async () => {
      const s = await getJson(stateUrl);
      return s && s.ffmpegAvailable === true ? s : null;
    },
    { timeoutMs: 10000, label: "bundled ffmpeg detection" },
  );
  assert.equal(state.ffmpegAvailable, true);
  console.log("PASS bundled ffmpeg detected by the app engine");

  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  let page = null;
  const cdpDeadline = Date.now() + 20000;
  while (Date.now() < cdpDeadline) {
    for (const context of browser.contexts()) {
      for (const p of context.pages()) {
        if (p.url().startsWith(`http://127.0.0.1:${port}`)) page = p;
      }
    }
    if (page) break;
    await delay(250);
  }
  assert.ok(page, "WebView did not navigate to the engine URL");
  await page
    .waitForFunction(
      () =>
        document.title === "Episode Desk" &&
        Boolean(document.body) &&
        document.body.innerText.includes("Latest Releases"),
      null,
      { timeout: 25000 },
    )
    .catch(() => {});
  const view = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    text: document.body ? document.body.innerText.slice(0, 800) : "",
  }));
  assert.equal(new URL(view.url).origin, `http://127.0.0.1:${port}`);
  assert.equal(view.title, "Episode Desk");
  assert.match(view.text, /Latest Releases/);
  assert.doesNotMatch(view.text, /can.t reach its local server/i);
  console.log(`PASS WebView loaded ${view.url} and rendered the desk UI`);

  // Themed in-app File menu + desktop IPC (allowed from the loopback origin).
  const desktopUi = await page.evaluate(async () => {
    const trigger = document.querySelector(".desktop-menu-trigger");
    const visible = Boolean(trigger && getComputedStyle(trigger).display !== "none");
    const invokeType = typeof window.__TAURI_INTERNALS__?.invoke;
    let themeOk = false;
    try {
      await window.__TAURI_INTERNALS__.invoke("desktop_set_theme", { theme: "firn" });
      themeOk = true;
    } catch {
      themeOk = false;
    }
    return { visible, label: trigger?.textContent?.trim() ?? "", invokeType, themeOk };
  });
  assert.equal(desktopUi.invokeType, "function", "desktop IPC bridge should be injected");
  assert.ok(desktopUi.visible, "themed in-app File menu should be visible in the desktop app");
  assert.match(desktopUi.label, /File/);
  assert.equal(desktopUi.themeOk, true, "desktop_set_theme command should be allowed");
  await page.click(".desktop-menu-trigger");
  await page.waitForSelector(".desktop-menu-pop", { timeout: 3000 });
  const menuItems = await page.$$eval(".desktop-menu-item", (els) =>
    els.map((el) => el.textContent?.trim() ?? ""),
  );
  assert.deepEqual(menuItems, [
    "Check for Updates…",
    "About Episode Desk",
    "Quit Episode Desk",
  ]);
  await page.keyboard.press("Escape");
  console.log("PASS themed desktop File menu renders and IPC commands are allowed");

  await killAppOnly(child.pid);
  const engineStopped = await waitFor(
    async () => {
      try {
        await getJson(healthUrl, 800);
        return false;
      } catch {
        return true;
      }
    },
    { timeoutMs: 10000, intervalMs: 300, label: "engine exit after app force-kill" },
  );
  assert.equal(engineStopped, true);
  await waitFor(
    async () => !existsSync(lockPath),
    { timeoutMs: 5000, label: "store lock release" },
  );
  console.log("PASS force-killing the app stopped the engine and released the store lock");
} catch (err) {
  console.error("FAIL desktop app verification:", err?.stack || err);
  if (appOutput.trim()) console.error("app output:\n" + appOutput.slice(-2000));
  process.exitCode = 1;
} finally {
  try {
    if (browser) await browser.close();
  } catch {}
  try {
    if (child.exitCode === null) await killAppOnly(child.pid);
  } catch {}
  if (ownStateDir && !process.env.EPISODE_DESK_KEEP_STATE) {
    await rm(stateDir, { recursive: true, force: true }).catch(() => {});
  }
}
if (!process.exitCode) console.log("All desktop app checks passed.");
