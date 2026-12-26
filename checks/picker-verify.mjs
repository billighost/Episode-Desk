// Verification for src/folder-picker.mjs.
//
// Exercises the persistent helper protocol (READY / PICK / RESULT / CANCEL /
// ERROR) against a tiny Node mock worker, including queueing, unicode paths,
// crash fallback, dispose and non-win32 behavior. On Windows it also smoke
// tests the real PowerShell worker: warm() must become READY within ~8s and
// dispose() must leave no helper process behind (no pick is attempted, so no
// folder dialog is shown).

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { createNativeFolderPicker } from "../src/folder-picker.mjs";

const tempDir = await mkdtemp(path.join(os.tmpdir(), "firn-picker-verify-"));
const mockWorkerPath = path.join(tempDir, "mock-worker.mjs");

const mockWorkerSource = String.raw`
import { existsSync, writeFileSync } from "node:fs";

const mode = process.argv[2] || "normal";
const marker = process.argv[3] || "";

const enc = (s) => Buffer.from(String(s ?? ""), "utf8").toString("base64");
const dec = (s) => Buffer.from(String(s ?? ""), "base64").toString("utf8");
const send = (line) => process.stdout.write(line + "\n");

if (mode === "no-ready") process.exit(0);

let busy = false;
let buffer = "";
let pendingTimers = 0;

function handleLine(rawLine) {
  const line = rawLine.replace(/\r$/, "");
  if (!line) return;
  if (line === "QUIT") process.exit(0);
  const parts = line.split("\t");
  if (parts[0] !== "PICK") {
    send("ERROR\t" + enc("Unknown command"));
    return;
  }
  const desc = dec(parts[1]);
  const init = dec(parts[2]);
  if (mode === "crash-on-pick") process.exit(1);
  if (desc === "cancel") {
    send("CANCEL");
    return;
  }
  if (desc === "error") {
    send("ERROR\t" + enc("mock picker failure"));
    return;
  }
  if (desc === "unicode") {
    send("RESULT\t" + enc("C:\\Users\\tešt\\Videos"));
    return;
  }
  if (desc === "echo-init") {
    send("RESULT\t" + enc(init));
    return;
  }
  if (desc.startsWith("echo:")) {
    send("RESULT\t" + enc(desc.slice(5)));
    return;
  }
  if (desc.startsWith("delay:")) {
    const ms = Number(desc.slice(6)) || 50;
    pendingTimers += 1;
    setTimeout(() => {
      pendingTimers -= 1;
      send("RESULT\t" + enc("C:\\mock\\" + desc));
    }, ms);
    return;
  }
  if (busy) {
    send("RESULT\t" + enc("C:\\mock\\OVERLAP"));
    return;
  }
  busy = true;
  pendingTimers += 1;
  setTimeout(() => {
    busy = false;
    pendingTimers -= 1;
    send("RESULT\t" + enc("C:\\mock\\" + desc + (init ? "|init=" + init : "")));
  }, 60);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    handleLine(line);
  }
});
process.stdin.on("end", () => {
  if (pendingTimers === 0) process.exit(0);
});

if (mode === "crash-once-idle" && marker) {
  if (!existsSync(marker)) {
    writeFileSync(marker, "1");
    setTimeout(() => process.exit(1), 120);
  }
}
if (mode === "crash-after-ready") {
  setTimeout(() => process.exit(1), 80);
}

send("READY");
`;

await writeFile(mockWorkerPath, mockWorkerSource, "utf8");

function mockOptions(extra = {}, mode = "normal", marker = "") {
  return {
    platform: "win32",
    command: process.execPath,
    args: [mockWorkerPath, mode, marker],
    readyTimeoutMs: 3000,
    ...extra,
  };
}

async function waitUntil(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(25);
  }
  assert.fail(`Timed out waiting for ${label}`);
}

function processIsGone(proc, pid) {
  if (!proc) return true;
  if (proc.exitCode !== null || proc.signalCode !== null) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}

const pickersToDispose = [];
function track(picker) {
  pickersToDispose.push(picker);
  return picker;
}

let okCount = 0;
function ok(message) {
  okCount += 1;
  console.log(`[ok] ${message}`);
}

try {
  // 1. warm -> READY, basic pick + unicode path + cancel + ERROR.
  {
    const picker = track(createNativeFolderPicker(mockOptions()));
    const started = performance.now();
    assert.equal(await picker.warm(), true, "warm() should resolve true on READY");
    assert.equal(picker.isWarm(), true);
    ok(`mock worker READY in ${Math.round(performance.now() - started)} ms`);

    // warm() is idempotent and concurrent-safe.
    const [w1, w2] = await Promise.all([picker.warm(), picker.warm()]);
    assert.equal(w1, true);
    assert.equal(w2, true);

    const basic = await picker.pick({
      description: "first",
      initialPath: "C:\\Library\\Videos",
    });
    assert.equal(basic, "C:\\mock\\first|init=C:\\Library\\Videos");
    ok("PICK/RESULT round-trip with description + initialPath");

    const unicode = await picker.pick({ description: "unicode" });
    assert.equal(unicode, "C:\\Users\\tešt\\Videos");
    ok("unicode selected path decoded correctly (C:\\Users\\tešt\\Videos)");

    const unicodeInit = await picker.pick({
      description: "echo-init",
      initialPath: "C:\\Users\\tešt\\Vídeos\\日本語",
    });
    assert.equal(unicodeInit, "C:\\Users\\tešt\\Vídeos\\日本語");
    ok("unicode initialPath encoded/decoded correctly");

    const cancelled = await picker.pick({ description: "cancel" });
    assert.equal(cancelled, null);
    ok("CANCEL resolves null");

    await assert.rejects(
      picker.pick({ description: "error" }),
      /mock picker failure/,
      "ERROR line should reject with decoded message",
    );
    assert.equal(picker.isWarm(), true, "helper stays alive after ERROR line");
    const afterError = await picker.pick({ description: "echo:still-alive" });
    assert.equal(afterError, "still-alive");
    ok("ERROR line rejects with decoded message and loop continues");

    await picker.dispose();
    ok("basic mock picker disposed");
  }

  // 2. Concurrent picks are serialized through the queue, in call order.
  {
    const picker = track(createNativeFolderPicker(mockOptions()));
    const resolvedOrder = [];
    const results = await Promise.all([
      picker.pick({ description: "queued-one" }).then((value) => {
        resolvedOrder.push("queued-one");
        return value;
      }),
      picker.pick({ description: "queued-two" }).then((value) => {
        resolvedOrder.push("queued-two");
        return value;
      }),
      picker.pick({ description: "queued-three" }).then((value) => {
        resolvedOrder.push("queued-three");
        return value;
      }),
    ]);
    assert.deepEqual(results, [
      "C:\\mock\\queued-one",
      "C:\\mock\\queued-two",
      "C:\\mock\\queued-three",
    ]);
    assert.deepEqual(resolvedOrder, ["queued-one", "queued-two", "queued-three"]);
    ok("concurrent picks serialized and resolved in order (no OVERLAP)");
    await picker.dispose();
  }

  // 3. Worker crash during pick -> fallback runner invoked.
  {
    const fallbackCalls = [];
    const picker = track(
      createNativeFolderPicker(
        mockOptions(
          {
            fallbackRunner: async (opts) => {
              fallbackCalls.push(opts);
              return "C:\\fallback\\crashed";
            },
          },
          "crash-on-pick",
        ),
      ),
    );
    assert.equal(await picker.warm(), true);
    const result = await picker.pick({
      description: "crash pick",
      initialPath: "C:\\init",
    });
    assert.equal(result, "C:\\fallback\\crashed");
    assert.equal(fallbackCalls.length, 1);
    assert.equal(fallbackCalls[0].description, "crash pick");
    assert.equal(fallbackCalls[0].initialPath, "C:\\init");
    assert.equal(picker.isWarm(), false);
    ok("worker crash during pick triggers fallback runner");
    await picker.dispose();
  }

  // 4. Worker crash while idle -> next pick restarts the helper.
  {
    const marker = path.join(tempDir, "crash-once.marker");
    let fallbackCalls = 0;
    const picker = track(
      createNativeFolderPicker(
        mockOptions(
          {
            fallbackRunner: async () => {
              fallbackCalls += 1;
              return "C:\\fallback\\unexpected";
            },
          },
          "crash-once-idle",
          marker,
        ),
      ),
    );
    assert.equal(await picker.warm(), true);
    await waitUntil(() => !picker.isWarm(), 2000, "idle worker crash");
    const result = await picker.pick({ description: "after-idle-crash" });
    assert.equal(result, "C:\\mock\\after-idle-crash");
    assert.equal(fallbackCalls, 0);
    assert.equal(picker.isWarm(), true);
    ok("idle worker crash: next pick restarts helper");
    await picker.dispose();
  }

  // 5. Helper that never becomes READY -> warm false, pick falls back.
  {
    let fallbackCalls = 0;
    const picker = track(
      createNativeFolderPicker(
        mockOptions(
          {
            fallbackRunner: async () => {
              fallbackCalls += 1;
              return "C:\\fallback\\no-ready";
            },
          },
          "no-ready",
        ),
      ),
    );
    assert.equal(await picker.warm(), false);
    assert.equal(picker.isWarm(), false);
    const result = await picker.pick({ description: "never ready" });
    assert.equal(result, "C:\\fallback\\no-ready");
    assert.equal(fallbackCalls, 1);
    ok("worker without READY: warm false, pick uses fallback");
    await picker.dispose();
  }

  // 6. Missing executable -> warm false, pick falls back.
  {
    let fallbackCalls = 0;
    const picker = track(
      createNativeFolderPicker({
        platform: "win32",
        command: path.join(tempDir, "definitely-not-a-real-picker.exe"),
        args: [],
        readyTimeoutMs: 1500,
        fallbackRunner: async () => {
          fallbackCalls += 1;
          return "C:\\fallback\\missing-exe";
        },
      }),
    );
    assert.equal(await picker.warm(), false);
    const result = await picker.pick({ description: "missing exe" });
    assert.equal(result, "C:\\fallback\\missing-exe");
    assert.equal(fallbackCalls, 1);
    ok("spawn failure: warm false, pick uses fallback");
    await picker.dispose();
  }

  // 7. dispose kills the helper, resolves cleanly, is idempotent; pending pick clears.
  {
    const picker = track(
      createNativeFolderPicker({
        ...mockOptions({
          fallbackRunner: async () => "C:\\fallback\\unexpected",
        }),
      }),
    );
    assert.equal(await picker.warm(), true);
    const proc = picker.childProcess;
    assert.ok(proc && proc.pid, "helper process should exist after READY");
    const pid = proc.pid;

    const pendingPick = picker.pick({ description: "delay:1000" });
    pendingPick.catch(() => {});
    await delay(50);
    await Promise.all([picker.dispose(), picker.dispose()]);
    assert.equal(picker.isWarm(), false);
    await assert.rejects(pendingPick, /closed/i);
    await waitUntil(() => processIsGone(proc, pid), 2000, "mock helper exit");
    ok(`dispose kills helper (pid ${pid}) and clears pending pick`);

    // Safe to call again.
    await picker.dispose();
    await assert.rejects(
      picker.pick({ description: "after-dispose" }),
      /closed/i,
    );
  }

  // 8. Non-win32 platform rejects with the expected message.
  {
    let fallbackCalls = 0;
    const picker = createNativeFolderPicker({
      platform: "freebsd",
      fallbackRunner: async () => {
        fallbackCalls += 1;
        return "should-not-be-used";
      },
    });
    assert.equal(await picker.warm(), false);
    await assert.rejects(
      picker.pick({ description: "nope" }),
      (err) => {
        assert.equal(
          err.message,
          "The native folder picker is only available on Windows.",
        );
        return true;
      },
    );
    assert.equal(fallbackCalls, 0);
    await picker.dispose();
    ok("non-win32 platform rejects with expected message");
  }

  // 9. Real Windows PowerShell smoke test (no pick/dialog, no user interaction).
  if (process.platform === "win32") {
    const picker = createNativeFolderPicker({ readyTimeoutMs: 8000 });
    const started = performance.now();
    const ready = await picker.warm();
    const elapsedMs = Math.round(performance.now() - started);
    assert.equal(ready, true, `real PowerShell helper failed to become READY in ${elapsedMs} ms`);
    assert.ok(elapsedMs < 8000, `real helper READY took too long: ${elapsedMs} ms`);
    assert.equal(picker.isWarm(), true);
    const proc = picker.childProcess;
    assert.ok(proc && proc.pid, "real helper child process should be alive");
    const pid = proc.pid;
    ok(`real PowerShell helper READY in ${elapsedMs} ms (pid ${pid})`);

    // Deliberately do not call pick(): smoke test only proves startup/shutdown.
    await picker.dispose();
    await waitUntil(
      () => processIsGone(proc, pid),
      2000,
      "real PowerShell helper exit",
    );
    assert.equal(picker.isWarm(), false);
    ok("real PowerShell helper disposed (process gone within 2s)");
  } else {
    ok("real PowerShell smoke test skipped on non-win32 platform");
  }
} finally {
  for (const picker of pickersToDispose) {
    try {
      await picker.dispose();
    } catch {
      /* ignore cleanup errors */
    }
  }
  await rm(tempDir, { recursive: true, force: true }).catch(() => {});
}

console.log(`PASS (${okCount} checks)`);
