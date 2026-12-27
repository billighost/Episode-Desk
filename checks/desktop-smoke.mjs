// Launch-smoke for a built Episode Desk desktop app on any OS (used by CI and
// locally). Starts the app detached, waits for its bundled engine on port
// 4317, then force-kills ONLY the app process and asserts the engine exits
// via the parent watchdog and releases the store lock.
//
// Usage:
//   node checks/desktop-smoke.mjs --platform <win32|linux|darwin> --app <path>
//     [--appimage] [--port 4317] [--launch-timeout 45000]
//
// Linux is expected to run under `xvfb-run -a` so WebKitGTK has a display.

import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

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
const platform = args.platform || process.platform;
const appPath = args.app ? path.resolve(args.app) : null;
const port = Number(args.port || 4317);
const launchTimeoutMs = Number(args["launch-timeout"] || 45000);
const isAppImage = Boolean(args.appimage);

if (!appPath || !existsSync(appPath)) {
  console.error(
    "usage: node checks/desktop-smoke.mjs --platform <win32|linux|darwin> --app <path> [--appimage]",
  );
  process.exit(2);
}

const stateDir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-"));
const lockPath = path.join(stateDir, "queue-v2.json.lock");
const healthUrl = `http://127.0.0.1:${port}/api/health`;

async function getHealth(timeoutMs = 1500) {
  const res = await fetch(healthUrl, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function waitFor(fn, timeoutMs, intervalMs, label) {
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

const env = {
  ...process.env,
  EPISODE_DESK_STATE_DIR: stateDir,
  APPIMAGE_EXTRACT_AND_RUN: "1",
  WEBKIT_DISABLE_COMPOSITING_MODE: "1",
  WEBKIT_DISABLE_DMABUF_RENDERER: "1",
};
// WebView2 CDP is not needed for the smoke; keep the app from inheriting test args.
delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;

const child = spawn(appPath, [], {
  cwd: path.dirname(appPath),
  env,
  detached: platform !== "win32",
  stdio: ["ignore", "ignore", "ignore"],
  windowsHide: false,
});
let appOutput = "";
child.stderr?.on("data", (d) => {
  appOutput += String(d);
});
child.on("error", (err) => {
  appOutput += `spawn error: ${err.message}\n`;
});

function killApp() {
  if (child.exitCode !== null || !child.pid) return;
  if (platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } else {
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {}
  }
}

// Parse the parent PID (field 4) from /proc/<pid>/stat. The comm field (2) can
// contain spaces and parentheses, so parse from the last ')'.
function parseProcStatPpid(statText) {
  const close = statText.lastIndexOf(")");
  if (close < 0) return null;
  const fields = statText.slice(close + 1).trim().split(/\s+/);
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) && ppid > 0 ? ppid : null;
}

function linuxEngineParentPid(enginePid) {
  if (platform !== "linux") return null;
  try {
    const statText = readFileSync(`/proc/${enginePid}/stat`, "utf8");
    return parseProcStatPpid(statText);
  } catch {
    return null;
  }
}

// Kill the actual application process. On Linux the AppImage runtime wrapper
// forks the real app, so the engine's parent process is the app to kill.
function killScenarioApp(healthPid) {
  let viaPpid = null;
  if (platform === "linux") {
    viaPpid = linuxEngineParentPid(healthPid);
  }
  if (platform === "linux" && viaPpid && viaPpid !== child.pid) {
    console.log(`smoke: killing real app process ${viaPpid} (parent of engine ${healthPid})`);
    try {
      process.kill(viaPpid, "SIGKILL");
    } catch {}
    return;
  }
  killApp();
}

let failed = false;
try {
  console.log(`smoke: launched ${appPath} (pid ${child.pid}) for ${platform}`);
  const health = await waitFor(
    async () => {
      if (child.exitCode !== null) {
        throw new Error(`app exited with code ${child.exitCode}: ${appOutput.slice(-500)}`);
      }
      const h = await getHealth();
      return h && h.app === "episode-desk" ? h : null;
    },
    launchTimeoutMs,
    300,
    "engine health",
  );
  assert.equal(health.ok, true);
  assert.equal(health.port, port);
  assert.ok(
    existsSync(lockPath),
    `engine lock missing at ${lockPath} (state dir override ignored?)`,
  );
  console.log(
    `smoke: PASS engine healthy (version ${health.version}, pid ${health.pid}, port ${health.port})`,
  );

  killScenarioApp(health.pid);
  await waitFor(
    async () => {
      try {
        await getHealth(800);
        return false;
      } catch {
        return true;
      }
    },
    10000,
    300,
    "engine exit after app SIGKILL",
  );
  await waitFor(
    async () => !existsSync(lockPath),
    5000,
    200,
    "store lock release",
  );
  console.log("smoke: PASS app SIGKILL stopped the engine and released the store lock");
} catch (err) {
  failed = true;
  console.error("smoke: FAIL", err?.stack || err);
  if (appOutput.trim()) console.error("app output:\n" + appOutput.slice(-1500));
} finally {
  killApp();
  await delay(500);
  await rm(stateDir, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
