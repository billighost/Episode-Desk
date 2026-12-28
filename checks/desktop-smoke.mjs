// Launch-smoke for a built Episode Desk desktop app on any OS (used by CI and
// locally). Scenarios:
//   1. normal  : start the app, wait for its bundled engine on 4317, SIGKILL
//                ONLY the app process, assert the engine exits via the parent
//                watchdog and releases the store lock.
//   2. fallback: occupy 4317 with a non-Episode-Desk listener, assert the app
//                spawns its engine on the next free port (4318).
//   3. attach  : run a source server on 4317, assert the app attaches to it
//                (same health pid) and leaves it alive after the app exits.
//   4. attach+ : run a source server on 4318 with 4317 free, assert the app
//                finds it via the attach-port scan and leaves it running.
// Scenario 1 always runs; 2, 3 and 4 run too unless --only 1 is given (they
// need the ports to be free before starting).
//
// Usage:
//   node checks/desktop-smoke.mjs --platform <win32|linux|darwin> --app <path>
//     [--appimage] [--port 4317] [--launch-timeout 45000] [--only 1|2|3|4]
//
// Linux is expected to run under `xvfb-run -a` so WebKitGTK has a display.

import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
const fallbackPort = port + 1;
const launchTimeoutMs = Number(args["launch-timeout"] || 45000);
const only = args.only ? String(args.only) : null;

if (!appPath || !existsSync(appPath)) {
  console.error(
    "usage: node checks/desktop-smoke.mjs --platform <win32|linux|darwin> --app <path> [--appimage]",
  );
  process.exit(2);
}

function waitFor(fn, timeoutMs, intervalMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  return (async () => {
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
  })();
}

async function getHealth(p, timeoutMs = 1500) {
  const res = await fetch(`http://127.0.0.1:${p}/api/health`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function portIsFree(p) {
  return await new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.listen(p, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

function makeEnv(stateDir) {
  const env = {
    ...process.env,
    EPISODE_DESK_STATE_DIR: stateDir,
    // Keep persisted window geometry out of the real user profile.
    EPISODE_DESK_WINDOW_STATE: path.join(stateDir, "window-state.json"),
    APPIMAGE_EXTRACT_AND_RUN: "1",
    WEBKIT_DISABLE_COMPOSITING_MODE: "1",
    WEBKIT_DISABLE_DMABUF_RENDERER: "1",
  };
  // WebView2 CDP is not needed for the smoke; keep the app from inheriting test args.
  delete env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  return env;
}

function launchApp(stateDir, extraEnv = {}) {
  const child = spawn(appPath, [], {
    cwd: path.dirname(appPath),
    env: { ...makeEnv(stateDir), ...extraEnv },
    detached: platform !== "win32",
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: false,
  });
  let stderr = "";
  child.stderr?.on("data", (d) => {
    stderr += String(d);
  });
  child.on("error", (err) => {
    stderr += `spawn error: ${err.message}\n`;
  });
  return { child, stderr: () => stderr };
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
    return parseProcStatPpid(readFileSync(`/proc/${enginePid}/stat`, "utf8"));
  } catch {
    return null;
  }
}

// The AppImage runtime wrapper forks the real app; its direct children are
// the app processes. Used when the engine is not our child (attach scenario).
function linuxChildPids(pid) {
  if (platform !== "linux") return [];
  try {
    const text = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim();
    return text ? text.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}

function killPid(pid) {
  if (!pid) return;
  if (platform === "win32") {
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

// Kill the actual application process. On Linux the AppImage runtime wrapper
// forks the real app: when the engine is our child its parent process is that
// app, so kill just that PID (the engine then stops via its parent watchdog and
// releases the store lock). In attach mode there is no engine child to trace,
// so kill the app's own process group instead — the app was spawned detached,
// so the group holds the wrapper + real app and never the source server or the
// smoke runner.
function killScenarioApp(child, healthPid) {
  if (platform === "linux") {
    const viaPpid = healthPid ? linuxEngineParentPid(healthPid) : null;
    if (viaPpid && viaPpid !== child.pid && viaPpid !== process.pid) {
      console.log(`smoke: killing real app process ${viaPpid} (parent of engine ${healthPid})`);
      killPid(viaPpid);
      return;
    }
    if (child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        /* group already gone */
      }
      for (const pid of linuxChildPids(child.pid)) killPid(pid);
      killPid(child.pid);
    }
    return;
  }
  if (child.exitCode === null && child.pid) killPid(child.pid);
}

async function engineStopped(p) {
  return await waitFor(
    async () => {
      try {
        await getHealth(p, 800);
        return false;
      } catch {
        return true;
      }
    },
    10000,
    300,
    `engine exit on port ${p}`,
  );
}

// --- Scenario 1: normal launch + app force-kill ----------------------------
async function scenarioNormal() {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-"));
  const lockPath = path.join(stateDir, "queue-v2.json.lock");
  const { child, stderr } = launchApp(stateDir);
  try {
    console.log(`smoke[1]: launched app (pid ${child.pid}) for ${platform}`);
    const health = await waitFor(
      async () => {
        if (child.exitCode !== null) {
          throw new Error(`app exited with code ${child.exitCode}: ${stderr().slice(-500)}`);
        }
        const h = await getHealth(port);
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
      `smoke[1]: PASS engine healthy (version ${health.version}, pid ${health.pid}, port ${health.port})`,
    );

    killScenarioApp(child, health.pid);
    await engineStopped(port);
    await waitFor(async () => !existsSync(lockPath), 5000, 200, "store lock release");
    console.log("smoke[1]: PASS app SIGKILL stopped the engine and released the store lock");
  } finally {
    killScenarioApp(child, null);
    await delay(500);
    await rm(stateDir, { recursive: true, force: true }).catch(() => {});
  }
}

// --- Scenario 2: 4317 occupied by a non-Episode-Desk listener --------------
async function scenarioFallback() {
  const blocker = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("not episode desk");
  });
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(port, "127.0.0.1", resolve);
  });
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-"));
  const lockPath = path.join(stateDir, "queue-v2.json.lock");
  const { child, stderr } = launchApp(stateDir);
  try {
    console.log(`smoke[2]: 4317 occupied by a foreign listener; launching app (pid ${child.pid})`);
    const health = await waitFor(
      async () => {
        if (child.exitCode !== null) {
          throw new Error(`app exited with code ${child.exitCode}: ${stderr().slice(-500)}`);
        }
        const h = await getHealth(fallbackPort);
        return h && h.app === "episode-desk" ? h : null;
      },
      launchTimeoutMs,
      300,
      `engine health on fallback port ${fallbackPort}`,
    );
    assert.equal(health.port, fallbackPort, "app must fall back to the next free port");
    assert.notEqual(health.pid, child.pid);
    console.log(`smoke[2]: PASS app used fallback port ${fallbackPort} (engine pid ${health.pid})`);

    killScenarioApp(child, health.pid);
    await engineStopped(fallbackPort);
    await waitFor(async () => !existsSync(lockPath), 5000, 200, "store lock release");
    console.log("smoke[2]: PASS fallback engine stopped and released the lock");
  } finally {
    killScenarioApp(child, null);
    await delay(500);
    await new Promise((resolve) => blocker.close(resolve));
    await rm(stateDir, { recursive: true, force: true }).catch(() => {});
  }
}

// --- Scenario 3: attach to a running source server on 4317 -----------------
async function scenarioAttach() {
  const srcState = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-src-"));
  const appState = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-app-"));
  const src = spawn(process.execPath, [path.join(ROOT, "src", "server.mjs")], {
    cwd: ROOT,
    env: { ...process.env, EPISODE_DESK_STATE_DIR: srcState, PORT: String(port) },
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  let app = null;
  try {
    const sourceHealth = await waitFor(
      async () => {
        const h = await getHealth(port);
        return h && h.app === "episode-desk" ? h : null;
      },
      15000,
      300,
      "source server health",
    );
    console.log(`smoke[3]: source server healthy on ${port} (pid ${sourceHealth.pid})`);
    app = launchApp(appState);
    await waitFor(
      async () => {
        if (app.child.exitCode !== null) {
          throw new Error(`app exited early: ${app.stderr().slice(-400)}`);
        }
        // The app attaches to the existing server instead of spawning a new
        // engine; give it a few seconds to settle before asserting.
        return true;
      },
      1000,
      100,
      "app launch",
    );
    await delay(6000);
    const health = await getHealth(port);
    assert.equal(health.pid, sourceHealth.pid, "app should attach to the running server");
    console.log(`smoke[3]: PASS app attached to the source server (pid ${health.pid})`);

    killScenarioApp(app.child, null);
    await delay(2500);
    const still = await getHealth(port);
    assert.equal(still.pid, sourceHealth.pid, "attached source server must stay alive");
    console.log("smoke[3]: PASS source server left running after the app exited");
  } finally {
    if (app) killScenarioApp(app.child, null);
    if (src.exitCode === null) killPid(src.pid);
    await delay(500);
    await rm(srcState, { recursive: true, force: true }).catch(() => {});
    await rm(appState, { recursive: true, force: true }).catch(() => {});
  }
}

// --- Scenario 4: attach to a running source server on a fallback port ------
async function scenarioAttachFallback() {
  const srcState = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-src-"));
  const appState = await mkdtemp(path.join(os.tmpdir(), "episode-desk-smoke-app-"));
  const src = spawn(process.execPath, [path.join(ROOT, "src", "server.mjs")], {
    cwd: ROOT,
    env: { ...process.env, EPISODE_DESK_STATE_DIR: srcState, PORT: String(fallbackPort) },
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  let app = null;
  try {
    const sourceHealth = await waitFor(
      async () => {
        const h = await getHealth(fallbackPort);
        return h && h.app === "episode-desk" ? h : null;
      },
      15000,
      300,
      "fallback source server health",
    );
    console.log(
      `smoke[4]: source server healthy on ${fallbackPort} (pid ${sourceHealth.pid}); ${port} left free`,
    );
    app = launchApp(appState);
    await waitFor(
      async () => {
        if (app.child.exitCode !== null) {
          throw new Error(`app exited early: ${app.stderr().slice(-400)}`);
        }
        return true;
      },
      1000,
      100,
      "app launch",
    );
    await delay(6000);
    const health = await getHealth(fallbackPort);
    assert.equal(
      health.pid,
      sourceHealth.pid,
      "app should attach to the Episode Desk server on the fallback port",
    );
    assert.equal(await portIsFree(port), true, "the app must not start a second engine on 4317");
    console.log(`smoke[4]: PASS app attached to the fallback-port server (pid ${health.pid})`);

    killScenarioApp(app.child, null);
    await delay(2500);
    const still = await getHealth(fallbackPort);
    assert.equal(still.pid, sourceHealth.pid, "attached fallback server must stay alive");
    console.log("smoke[4]: PASS fallback-port source server left running after the app exited");
  } finally {
    if (app) killScenarioApp(app.child, null);
    if (src.exitCode === null) killPid(src.pid);
    await delay(500);
    await rm(srcState, { recursive: true, force: true }).catch(() => {});
    await rm(appState, { recursive: true, force: true }).catch(() => {});
  }
}

let failed = false;
try {
  if (!only || only === "1") {
    await scenarioNormal();
  }
  if (!only) {
    if (await portIsFree(port)) {
      await scenarioFallback();
      if (await portIsFree(port)) await scenarioAttach();
    }
    if ((await portIsFree(port)) && (await portIsFree(fallbackPort))) {
      await scenarioAttachFallback();
    }
  } else if (only === "4") {
    await scenarioAttachFallback();
  }
} catch (err) {
  failed = true;
  console.error("smoke: FAIL", err?.stack || err);
}
process.exit(failed ? 1 : 0);
