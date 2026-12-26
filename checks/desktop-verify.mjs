// Episode Desk desktop verification.
//
// Task 1 (source engine): resource env overrides, /api/health, token-guarded
// /api/shutdown, parent watchdog, and unchanged `npm start` behaviour.
// Later tasks extend this file with bundled-engine and helper checks.
//
// Run: node checks/desktop-verify.mjs

import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { buildUnixPickerCommand, createNativeFolderPicker } from "../src/folder-picker.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = path.join(ROOT, "src", "server.mjs");
const PACKAGE_VERSION = JSON.parse(
  readFileSync(path.join(ROOT, "package.json"), "utf8"),
).version;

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

async function request(port, method, route, { headers = {}, body, timeoutMs = 4000 } = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

async function waitFor(fn, { timeoutMs, intervalMs = 150, label }) {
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
  throw new Error(`${label} timed out after ${timeoutMs}ms${lastError ? `: ${lastError.message}` : ""}`);
}

function waitHealth(port, timeoutMs = 12000) {
  return waitFor(
    async () => {
      const res = await request(port, "GET", "/api/health", { timeoutMs: 1200 });
      if (res.status !== 200) return null;
      const data = JSON.parse(res.text);
      return data && data.app === "episode-desk" ? data : null;
    },
    { timeoutMs, label: `health on :${port}` },
  );
}

function waitExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    function onExit() {
      clearTimeout(timer);
      resolve(true);
    }
    child.once("exit", onExit);
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {}
  const exited = await waitExit(child, 3000);
  if (!exited) {
    try {
      child.kill("SIGKILL");
    } catch {}
    await waitExit(child, 1000);
  }
}

async function makeSandbox() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "episode-desk-verify-"));
  const stateDir = path.join(dir, "state");
  const fallbackDir = path.join(dir, "fallback");
  const envBase = {
    ...process.env,
    // Redirect the default store path too, so even a pre-implementation run
    // never touches the real user data directory.
    LOCALAPPDATA: fallbackDir,
    XDG_DATA_HOME: fallbackDir,
    EPISODE_DESK_STATE_DIR: stateDir,
  };
  return {
    dir,
    stateDir,
    envBase,
    lockPath: path.join(stateDir, "queue-v2.json.lock"),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

function spawnSourceServer(port, sandbox, extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: { ...sandbox.envBase, PORT: String(port), ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (d) => {
    output += String(d);
  });
  child.stderr.on("data", (d) => {
    output += String(d);
  });
  return { child, output: () => output };
}

function originFor(port) {
  return `http://127.0.0.1:${port}`;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test("source server: /api/health exposes app identity, version, pid, port; / serves UI", async () => {
  const sandbox = await makeSandbox();
  const port = await freePort();
  const { child, output } = spawnSourceServer(port, sandbox, {
    EPISODE_DESK_CONTROL_TOKEN: "test-token",
  });
  try {
    const health = await waitHealth(port);
    assert.equal(health.ok, true);
    assert.equal(health.app, "episode-desk");
    assert.equal(health.version, PACKAGE_VERSION);
    assert.equal(health.port, port);
    assert.equal(health.pid, child.pid);
    const root = await request(port, "GET", "/");
    assert.equal(root.status, 200);
    assert.match(root.text, /<title>Episode Desk<\/title>/);
    assert.ok(
      existsSync(sandbox.lockPath),
      `expected store lock at ${sandbox.lockPath} (state dir override) — server output: ${output()}`,
    );
  } finally {
    await stopChild(child);
    await sandbox.cleanup();
  }
});

test("source server: /api/shutdown requires local Origin and matching token", async () => {
  const sandbox = await makeSandbox();
  const port = await freePort();
  const token = "secret-control-token";
  const { child, output } = spawnSourceServer(port, sandbox, {
    EPISODE_DESK_CONTROL_TOKEN: token,
  });
  try {
    await waitHealth(port);
    const noOrigin = await request(port, "POST", "/api/shutdown", { body: "{}" });
    assert.equal(noOrigin.status, 403);
    const wrongOrigin = await request(port, "POST", "/api/shutdown", {
      headers: {
        Origin: "http://evil.example",
        "x-desk-token": token,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(wrongOrigin.status, 403);
    const noToken = await request(port, "POST", "/api/shutdown", {
      headers: { Origin: originFor(port), "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(noToken.status, 403);
    const badToken = await request(port, "POST", "/api/shutdown", {
      headers: {
        Origin: originFor(port),
        "x-desk-token": "wrong-token",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(badToken.status, 403);
    const alive = await request(port, "GET", "/api/health");
    assert.equal(alive.status, 200, "rejected shutdown attempts must leave the server running");

    const ok = await request(port, "POST", "/api/shutdown", {
      headers: {
        Origin: originFor(port),
        "x-desk-token": token,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.text).ok, true);
    const exited = await waitExit(child, 5000);
    assert.ok(exited, `engine did not exit within 5s — output: ${output()}`);
    assert.equal(existsSync(sandbox.lockPath), false, "store lock should be released");
  } finally {
    await stopChild(child);
    await sandbox.cleanup();
  }
});

test("source server: /api/shutdown is 404 when no control token is configured (npm start)", async () => {
  const sandbox = await makeSandbox();
  const port = await freePort();
  const env = { ...sandbox.envBase, PORT: String(port) };
  delete env.EPISODE_DESK_CONTROL_TOKEN;
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  try {
    await waitHealth(port);
    const res = await request(port, "POST", "/api/shutdown", {
      headers: {
        Origin: originFor(port),
        "x-desk-token": "anything",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(res.status, 404);
    const alive = await request(port, "GET", "/api/health");
    assert.equal(alive.status, 200);
  } finally {
    await stopChild(child);
    await sandbox.cleanup();
  }
});

test("source server: parent watchdog exits and releases the lock when the parent dies", async () => {
  const sandbox = await makeSandbox();
  const port = await freePort();
  const dummyParent = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { stdio: "ignore", windowsHide: true },
  );
  const { child, output } = spawnSourceServer(port, sandbox, {
    EPISODE_DESK_CONTROL_TOKEN: "watchdog-token",
    EPISODE_DESK_PARENT_PID: String(dummyParent.pid),
  });
  try {
    await waitHealth(port);
    assert.ok(existsSync(sandbox.lockPath));
    dummyParent.kill();
    const exited = await waitExit(child, 6000);
    assert.ok(exited, `engine did not exit after parent death — output: ${output()}`);
    assert.equal(existsSync(sandbox.lockPath), false, "store lock should be released");
  } finally {
    await stopChild(child);
    await stopChild(dummyParent);
    await sandbox.cleanup();
  }
});

test("folder picker: unix dialog command builder (darwin osascript, linux zenity)", () => {
  assert.equal(buildUnixPickerCommand("win32"), null);
  assert.equal(buildUnixPickerCommand("freebsd"), null);

  const plain = buildUnixPickerCommand("darwin");
  assert.deepEqual(plain, {
    command: "osascript",
    args: ["-e", "POSIX path of (choose folder)"],
  });

  const mac = buildUnixPickerCommand("darwin", {
    description: 'Pick a\\b "folder"',
    initialPath: "/tmp/a",
  });
  assert.equal(mac.command, "osascript");
  assert.equal(mac.args.length, 2);
  assert.equal(mac.args[0], "-e");
  assert.equal(
    mac.args[1],
    'POSIX path of (choose folder with prompt "Pick a\\\\b \\"folder\\"" default location POSIX file "/tmp/a")',
  );

  const linux = buildUnixPickerCommand("linux", {
    description: "Add folder",
    initialPath: "/tmp/a/",
  });
  assert.deepEqual(linux, {
    command: "zenity",
    args: [
      "--file-selection",
      "--directory",
      "--title=Add folder",
      "--filename=/tmp/a/",
    ],
  });

  const linuxDefaults = buildUnixPickerCommand("linux", { initialPath: "/" });
  assert.deepEqual(linuxDefaults, {
    command: "zenity",
    args: [
      "--file-selection",
      "--directory",
      "--title=Choose a folder",
      "--filename=/",
    ],
  });
});

test("folder picker: unix pick handles success, cancel, kdialog fallback and missing tools", async () => {
  const calls = [];
  const make = (platform, responder) =>
    createNativeFolderPicker({
      platform,
      dialogRunner: async (command, args) => {
        calls.push({ command, args });
        return responder(command, args);
      },
    });
  const ENOENT = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });

  let picker = make("darwin", async () => ({
    code: 0,
    stdout: "/Users/me/Movies/\n",
    stderr: "",
    error: null,
  }));
  assert.equal(await picker.pick({ description: "Pick" }), "/Users/me/Movies");
  assert.equal(calls.at(-1).command, "osascript");
  await picker.dispose();

  picker = make("darwin", async () => ({
    code: 1,
    stdout: "",
    stderr: "execution error: User canceled. (-128)",
    error: null,
  }));
  assert.equal(await picker.pick({}), null);
  await picker.dispose();

  picker = make("linux", async () => ({
    code: 0,
    stdout: "/home/me/Media\n",
    stderr: "",
    error: null,
  }));
  assert.equal(await picker.pick({ description: "Add folder" }), "/home/me/Media");
  assert.equal(calls.at(-1).command, "zenity");
  await picker.dispose();

  picker = make("linux", async () => ({ code: 1, stdout: "", stderr: "", error: null }));
  assert.equal(await picker.pick({}), null);
  await picker.dispose();

  picker = make("linux", async (command) =>
    command === "zenity"
      ? { code: null, stdout: "", stderr: "", error: ENOENT() }
      : { code: 0, stdout: "/home/me/K\n", stderr: "", error: null },
  );
  assert.equal(
    await picker.pick({ description: "Pick it", initialPath: "/home/me" }),
    "/home/me/K",
  );
  assert.equal(calls.at(-1).command, "kdialog");
  assert.deepEqual(calls.at(-1).args, [
    "--getexistingdirectory",
    "/home/me",
    "--title",
    "Pick it",
  ]);
  await picker.dispose();

  picker = make("linux", async () => ({
    code: null,
    stdout: "",
    stderr: "",
    error: ENOENT(),
  }));
  await assert.rejects(picker.pick({}), /Install zenity or kdialog/);
  await picker.dispose();

  picker = make("freebsd", async () => ({ code: 0, stdout: "", stderr: "", error: null }));
  await assert.rejects(picker.pick({}), /only available on Windows/);
  await picker.dispose();
});

let failed = 0;
for (const { name, fn } of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(err?.stack || String(err));
  }
}
if (failed) {
  console.error(`\n${failed} of ${tests.length} desktop checks failed.`);
  process.exit(1);
}
console.log(`\nAll ${tests.length} desktop checks passed.`);
