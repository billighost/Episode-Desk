// Persistent native Windows folder picker.
//
// Spawning a fresh PowerShell process (and compiling System.Windows.Forms) on
// every click takes seconds. Instead we keep one hidden STA PowerShell worker
// warm and talk to it over stdin/stdout using a tiny line protocol:
//
//   worker -> READY
//   host   -> PICK\t<base64 description>\t<base64 initialPath>
//   worker -> RESULT\t<base64 selectedPath> | CANCEL | ERROR\t<base64 message>
//
// All payloads are base64-encoded UTF-8 so non-ASCII paths survive the pipe
// regardless of console code pages. If the helper cannot start or dies, picks
// fall back to a one-shot PowerShell invocation so the feature never breaks.

import { spawn } from "node:child_process";
import os from "node:os";

const PICKER_UNAVAILABLE_MESSAGE =
  "The native folder picker is only available on Windows.";
const UNIX_PICKER_UNAVAILABLE_MESSAGE =
  "The native folder picker is unavailable. Install zenity or kdialog and try again.";

function appleScriptString(value) {
  return '"' + String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

/**
 * Build the native folder-dialog command for macOS (osascript) or Linux
 * (zenity). Returns null for platforms without a supported dialog.
 */
export function buildUnixPickerCommand(
  platform,
  { description = "", initialPath = "" } = {},
) {
  if (platform === "darwin") {
    let script = "POSIX path of (choose folder";
    if (description) script += ` with prompt ${appleScriptString(description)}`;
    if (initialPath) {
      script += ` default location POSIX file ${appleScriptString(initialPath)}`;
    }
    script += ")";
    return { command: "osascript", args: ["-e", script] };
  }
  if (platform === "linux") {
    const args = [
      "--file-selection",
      "--directory",
      `--title=${description || "Choose a folder"}`,
    ];
    if (initialPath) {
      const dir = String(initialPath);
      args.push(`--filename=${dir.endsWith("/") ? dir : dir + "/"}`);
    }
    return { command: "zenity", args };
  }
  return null;
}

function runDialogCommand(command, args, { timeoutMs = 120000, onChild } = {}) {
  return new Promise((resolve) => {
    let child;
    let settled = false;
    let stdout = "";
    let stderr = "";
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ code: null, stdout: "", stderr: "", error: err });
      return;
    }
    try {
      onChild?.(child);
    } catch {
      /* tracking is best effort */
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish({
        code: null,
        stdout: "",
        stderr: "Folder picker timed out.",
        error: Object.assign(new Error("Folder picker timed out."), {
          code: "ETIMEDOUT",
        }),
      });
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 2000) stderr += chunk;
    });
    child.on("error", (err) => finish({ code: null, stdout, stderr, error: err }));
    child.on("close", (code) => finish({ code, stdout, stderr, error: null }));
  });
}

function encodeUtf8(value) {
  return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

function decodeUtf8(value) {
  return Buffer.from(String(value ?? ""), "base64").toString("utf8");
}

function psQuoteBase64(value) {
  // Base64 only contains A-Z a-z 0-9 + / = so it is safe inside single quotes.
  return Buffer.from(String(value ?? ""), "utf8").toString("base64");
}

// One-shot script used as a fallback when the persistent helper is unavailable.
function buildOneShotScript({ description = "", initialPath = "" } = {}) {
  const desc = psQuoteBase64(description);
  const init = psQuoteBase64(initialPath);
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
    "$OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
    "Add-Type -AssemblyName System.Windows.Forms | Out-Null",
    "Add-Type -AssemblyName System.Drawing | Out-Null",
    `$desc = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${desc}'))`,
    `$init = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${init}'))`,
    "$owner = New-Object System.Windows.Forms.Form",
    "$owner.TopMost = $true",
    "$owner.StartPosition = 'CenterScreen'",
    "$owner.FormBorderStyle = 'None'",
    "$owner.ShowInTaskbar = $false",
    "$owner.Size = New-Object System.Drawing.Size(1, 1)",
    "$owner.Opacity = 0",
    "$owner.Show()",
    "$owner.Activate()",
    "$f = New-Object System.Windows.Forms.FolderBrowserDialog",
    "if ($desc) { $f.Description = $desc }",
    "$f.ShowNewFolderButton = $true",
    "if ($init -and (Test-Path -LiteralPath $init)) { $f.SelectedPath = $init }",
    "$r = $f.ShowDialog($owner)",
    "$owner.Close()",
    "$owner.Dispose()",
    "$selected = ''",
    "if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $f.SelectedPath) { $selected = $f.SelectedPath }",
    "$f.Dispose()",
    "if ($selected) { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($selected))) }",
  ].join("; ");
}

// Long-lived worker script. Loads WinForms/Drawing once, announces READY, then
// blocks on stdin waiting for PICK commands until EOF/QUIT.
const PERSISTENT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
  "$OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
  "Add-Type -AssemblyName System.Windows.Forms | Out-Null",
  "Add-Type -AssemblyName System.Drawing | Out-Null",
  "function Write-Line([string]$line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }",
  "Write-Line 'READY'",
  "while ($true) {",
  "  $line = [Console]::In.ReadLine()",
  "  if ($null -eq $line) { break }",
  "  $line = $line.Trim()",
  "  if ($line.Length -eq 0) { continue }",
  "  if ($line -eq 'QUIT') { break }",
  "  if (-not $line.StartsWith('PICK' + \"`t\")) {",
  "    Write-Line ('ERROR' + \"`t\" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('Unknown command')))",
  "    continue",
  "  }",
  "  $owner = $null; $f = $null",
  "  try {",
  "    $parts = $line.Split(\"`t\")",
  "    $desc = ''; $init = ''",
  "    if ($parts.Length -gt 1 -and $parts[1]) { $desc = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1])) }",
  "    if ($parts.Length -gt 2 -and $parts[2]) { $init = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2])) }",
  "    $owner = New-Object System.Windows.Forms.Form",
  "    $owner.TopMost = $true",
  "    $owner.StartPosition = 'CenterScreen'",
  "    $owner.FormBorderStyle = 'None'",
  "    $owner.ShowInTaskbar = $false",
  "    $owner.Size = New-Object System.Drawing.Size(1, 1)",
  "    $owner.Opacity = 0",
  "    $owner.Show()",
  "    $owner.Activate()",
  "    $f = New-Object System.Windows.Forms.FolderBrowserDialog",
  "    if ($desc) { $f.Description = $desc }",
  "    $f.ShowNewFolderButton = $true",
  "    if ($init -and (Test-Path -LiteralPath $init)) { $f.SelectedPath = $init }",
  "    $r = $f.ShowDialog($owner)",
  "    $selected = ''",
  "    if ($r -eq [System.Windows.Forms.DialogResult]::OK -and $f.SelectedPath) { $selected = $f.SelectedPath }",
  "    if ($selected) {",
  "      Write-Line ('RESULT' + \"`t\" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($selected)))",
  "    } else {",
  "      Write-Line 'CANCEL'",
  "    }",
  "  } catch {",
  "    Write-Line ('ERROR' + \"`t\" + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message)))",
  "  } finally {",
  "    if ($null -ne $f) { try { $f.Dispose() } catch {} }",
  "    if ($null -ne $owner) { try { $owner.Close() } catch {}; try { $owner.Dispose() } catch {} }",
  "  }",
  "}",
].join("\n");

const DEFAULT_WORKER_COMMAND = "powershell.exe";
const DEFAULT_WORKER_ARGS = [
  "-NoProfile",
  "-NoLogo",
  "-NonInteractive",
  "-STA",
  "-EncodedCommand",
  Buffer.from(PERSISTENT_SCRIPT, "utf16le").toString("base64"),
];

export function createNativeFolderPicker(options = {}) {
  const platform = options.platform ?? process.platform;
  const dialogRunner =
    typeof options.dialogRunner === "function"
      ? options.dialogRunner
      : runDialogCommand;
  const workerCommand = options.command ?? DEFAULT_WORKER_COMMAND;
  const workerArgs = Array.isArray(options.args)
    ? options.args
    : DEFAULT_WORKER_ARGS;
  const readyTimeoutMs =
    Number.isFinite(options.readyTimeoutMs) && options.readyTimeoutMs > 0
      ? options.readyTimeoutMs
      : 6000;

  // `helper` is the active worker session: { proc, buffer, ready, exited,
  // readySettled, timer, readyResolve }.
  let helper = null;
  let readyPromise = null;
  let isWarmFlag = false;
  // The single in-flight PICK: { session, resolve }.
  let pending = null;
  let opChain = Promise.resolve();
  let disposed = false;
  let disposePromise = null;
  const fallbackChildren = new Set();
  // Native folder dialogs spawned by osascript/zenity/kdialog on macOS/Linux.
  // Tracked so closing the app while a dialog is open dismisses it instead of
  // orphaning the process.
  const unixChildren = new Set();
  let fallbackActive = 0;

  async function defaultFallbackRunner(pickOptions = {}) {
    const script = buildOneShotScript(pickOptions);
    return await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-NoLogo",
            "-NonInteractive",
            "-STA",
            "-EncodedCommand",
            Buffer.from(script, "utf16le").toString("base64"),
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
        );
      } catch (err) {
        reject(err);
        return;
      }
      fallbackChildren.add(child);
      let out = "";
      let errOut = "";
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fallbackChildren.delete(child);
        fn(value);
      };
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        out += chunk;
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk) => {
        if (errOut.length < 2000) errOut += chunk;
      });
      child.on("error", (err) => finish(reject, err));
      child.on("close", (code, signal) => {
        if (disposed) {
          finish(reject, new Error("The folder picker was closed."));
          return;
        }
        if (code !== 0 && code !== null) {
          finish(
            reject,
            new Error(
              errOut.trim().split(/\r?\n/).pop() ||
                "Could not open the folder chooser.",
            ),
          );
          return;
        }
        if (signal && !out.trim()) {
          finish(reject, new Error("Could not open the folder chooser."));
          return;
        }
        const encoded = out.trim();
        if (!encoded) {
          finish(resolve, null);
          return;
        }
        try {
          finish(resolve, decodeUtf8(encoded));
        } catch {
          finish(reject, new Error("The folder picker returned an invalid path."));
        }
      });
    });
  }

  const fallbackRunner = options.fallbackRunner ?? defaultFallbackRunner;

  function killProc(proc) {
    if (!proc) return;
    try {
      proc.kill();
    } catch {
      /* already gone */
    }
  }

  function trackUnixChild(child) {
    if (!child || typeof child.kill !== "function") return;
    unixChildren.add(child);
    const forget = () => unixChildren.delete(child);
    if (typeof child.once === "function") {
      child.once("close", forget);
      child.once("error", forget);
    }
    if (disposed) killProc(child);
  }

  function resolvePending(session, outcome) {
    if (!pending || pending.session !== session) return;
    const p = pending;
    pending = null;
    p.resolve(outcome);
  }

  function settleReady(session, ok) {
    if (session.readySettled) return;
    session.readySettled = true;
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    if (ok) {
      session.ready = true;
      if (helper === session) isWarmFlag = true;
      session.readyResolve?.(true);
      return;
    }
    session.ready = false;
    if (helper === session) {
      helper = null;
      readyPromise = null;
      isWarmFlag = false;
    }
    session.readyResolve?.(false);
    const proc = session.proc;
    if (proc && !session.exited && proc.exitCode === null) killProc(proc);
    resolvePending(session, { type: "crashed" });
  }

  function handleHelperFailure(session) {
    if (session.exited) return;
    if (!session.readySettled) {
      settleReady(session, false);
      return;
    }
    session.exited = true;
    session.ready = false;
    if (helper === session) {
      helper = null;
      readyPromise = null;
      isWarmFlag = false;
    }
    resolvePending(session, { type: "crashed" });
  }

  function handleLine(session, rawLine) {
    let line = rawLine;
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!line) return;
    if (line === "READY") {
      if (!session.readySettled) settleReady(session, true);
      return;
    }
    if (line.startsWith("RESULT\t")) {
      resolvePending(session, {
        type: "result",
        path: decodeUtf8(line.slice("RESULT\t".length)),
      });
      return;
    }
    if (line === "CANCEL") {
      resolvePending(session, { type: "cancel" });
      return;
    }
    if (line === "ERROR" || line.startsWith("ERROR\t")) {
      const encoded = line.length > "ERROR\t".length ? line.slice("ERROR\t".length) : "";
      const message = encoded ? decodeUtf8(encoded) : "The folder picker failed.";
      resolvePending(session, { type: "error", message });
    }
  }

  function startHelper() {
    const session = {
      proc: null,
      buffer: "",
      ready: false,
      exited: false,
      readySettled: false,
      timer: null,
      readyResolve: null,
    };
    helper = session;
    const promise = new Promise((resolve) => {
      session.readyResolve = resolve;
    });
    readyPromise = promise;

    let proc;
    try {
      proc = spawn(workerCommand, workerArgs, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch {
      settleReady(session, false);
      return promise;
    }
    session.proc = proc;
    session.timer = setTimeout(() => {
      if (!session.readySettled) settleReady(session, false);
    }, readyTimeoutMs);

    proc.stdout?.setEncoding("utf8");
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", () => {});
    proc.stdout?.on("data", (chunk) => {
      session.buffer += chunk;
      let idx;
      while ((idx = session.buffer.indexOf("\n")) >= 0) {
        const line = session.buffer.slice(0, idx);
        session.buffer = session.buffer.slice(idx + 1);
        handleLine(session, line);
      }
    });
    proc.stdin?.on("error", () => {
      /* EPIPE surfaces through the process close/error handlers */
    });
    proc.on("error", () => {
      if (!session.readySettled) settleReady(session, false);
      else handleHelperFailure(session);
    });
    proc.on("close", () => {
      session.exited = true;
      if (!session.readySettled) settleReady(session, false);
      if (helper === session) {
        helper = null;
        readyPromise = null;
        isWarmFlag = false;
      }
      resolvePending(session, { type: "crashed" });
    });
    return promise;
  }

  function warm() {
    if (disposed || platform !== "win32") return Promise.resolve(false);
    if (helper?.ready && !helper.exited) return Promise.resolve(true);
    if (readyPromise) return readyPromise;
    return startHelper();
  }

  async function sendPickToHelper(pickOptions = {}) {
    if (disposed) return { type: "disposed" };
    const ready = await warm();
    if (disposed) return { type: "disposed" };
    if (!ready) return { type: "unavailable" };
    const session = helper;
    if (
      !session ||
      session.exited ||
      !session.ready ||
      !session.proc?.stdin ||
      session.proc.stdin.destroyed ||
      session.proc.stdin.writableEnded
    ) {
      return { type: "crashed" };
    }
    const description =
      pickOptions.description ?? "Choose a folder to allow in Firn Theater";
    const initialPath = pickOptions.initialPath ?? "";
    const line = `PICK\t${encodeUtf8(description)}\t${encodeUtf8(initialPath)}\n`;
    return await new Promise((resolve) => {
      pending = { session, resolve };
      const fail = () => {
        if (pending?.session === session) {
          pending = null;
          resolve({ type: "crashed" });
        }
      };
      try {
        session.proc.stdin.write(line, "utf8", (err) => {
          if (err) {
            fail();
            killProc(session.proc);
          }
        });
      } catch {
        fail();
        killProc(session.proc);
      }
    });
  }

  async function runFallback(pickOptions) {
    fallbackActive += 1;
    try {
      const value = await fallbackRunner({
        description:
          pickOptions.description ?? "Choose a folder to allow in Firn Theater",
        initialPath: pickOptions.initialPath ?? undefined,
      });
      if (disposed) throw new Error("The folder picker was closed.");
      if (value == null || value === "") return null;
      return String(value);
    } finally {
      fallbackActive = Math.max(0, fallbackActive - 1);
    }
  }

  async function pickUnix(pickOptions = {}) {
    const spec = buildUnixPickerCommand(platform, {
      description: pickOptions.description ?? "Choose a folder to allow in Firn Theater",
      initialPath: pickOptions.initialPath ?? "",
    });
    if (!spec) throw new Error(PICKER_UNAVAILABLE_MESSAGE);
    const runDialog = (command, args) =>
      dialogRunner(command, args, { onChild: trackUnixChild });
    if (platform === "darwin") {
      const res = await runDialog(spec.command, spec.args);
      if (disposed) throw new Error("The folder picker was closed.");
      if (res.error) {
        if (res.error.code === "ENOENT") {
          throw new Error("The folder picker requires osascript on macOS.");
        }
        throw new Error(res.error.message || "The folder picker failed.");
      }
      if (res.code !== 0) {
        const message = res.stderr.trim();
        if (res.code === 1 || /-128/.test(message) || /User canceled/i.test(message)) {
          return null;
        }
        throw new Error(message || "The folder picker failed.");
      }
      const selected = res.stdout.trim();
      if (!selected) return null;
      return selected.length > 1 && selected.endsWith("/")
        ? selected.replace(/\/+$/, "") || "/"
        : selected;
    }
    // Linux: prefer zenity, fall back to kdialog only when zenity is absent.
    const zenity = await runDialog(spec.command, spec.args);
    if (disposed) throw new Error("The folder picker was closed.");
    if (!zenity.error) {
      if (zenity.code === 0) return zenity.stdout.trim() || null;
      if (zenity.code === 1) return null;
      throw new Error(zenity.stderr.trim() || "The folder picker failed.");
    }
    if (zenity.error.code !== "ENOENT") {
      throw new Error(zenity.error.message || "The folder picker failed.");
    }
    const kdialog = await runDialog("kdialog", [
      "--getexistingdirectory",
      String(pickOptions.initialPath || os.homedir()),
      "--title",
      String(pickOptions.description || "Choose a folder"),
    ]);
    if (disposed) throw new Error("The folder picker was closed.");
    if (kdialog.error) {
      if (kdialog.error.code === "ENOENT") {
        throw new Error(UNIX_PICKER_UNAVAILABLE_MESSAGE);
      }
      throw new Error(kdialog.error.message || "The folder picker failed.");
    }
    if (kdialog.code === 0) return kdialog.stdout.trim() || null;
    if (kdialog.code === 1) return null;
    throw new Error(kdialog.stderr.trim() || "The folder picker failed.");
  }

  function pick(pickOptions = {}) {
    if (disposed) {
      return Promise.reject(new Error("The folder picker was closed."));
    }
    if (platform !== "win32") {
      const result = opChain.then(
        () => pickUnix(pickOptions),
        () => pickUnix(pickOptions),
      );
      opChain = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    const run = async () => {
      if (disposed) throw new Error("The folder picker was closed.");
      const outcome = await sendPickToHelper(pickOptions);
      if (outcome.type === "result") return outcome.path;
      if (outcome.type === "cancel") return null;
      if (outcome.type === "disposed") {
        throw new Error("The folder picker was closed.");
      }
      if (outcome.type === "error") {
        throw new Error(outcome.message || "The folder picker failed.");
      }
      // Helper unavailable or crashed: never break the feature.
      if (disposed) throw new Error("The folder picker was closed.");
      return await runFallback(pickOptions);
    };
    const result = opChain.then(run, run);
    opChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function dispose() {
    if (disposePromise) return disposePromise;
    disposed = true;
    const session = helper;
    if (pending) {
      const p = pending;
      pending = null;
      p.resolve({ type: "disposed" });
    }
    helper = null;
    readyPromise = null;
    isWarmFlag = false;
    for (const child of fallbackChildren) killProc(child);
    for (const child of unixChildren) killProc(child);
    unixChildren.clear();
    disposePromise = (async () => {
      if (fallbackActive > 0) {
        let poll = null;
        let limit = null;
        await Promise.race([
          new Promise((resolve) => {
            const check = () => {
              if (fallbackActive <= 0) {
                if (poll) clearInterval(poll);
                if (limit) clearTimeout(limit);
                resolve();
              }
            };
            poll = setInterval(check, 30);
            poll.unref?.();
            limit = setTimeout(() => {
              if (poll) clearInterval(poll);
              resolve();
            }, 1200);
            limit.unref?.();
            check();
          }),
        ]);
        if (poll) clearInterval(poll);
        if (limit) clearTimeout(limit);
      }
      if (!session) return;
      const proc = session.proc;
      if (!proc) return;
      try {
        proc.stdin?.end("QUIT\n");
      } catch {
        /* ignore */
      }
      if (!session.exited && proc.exitCode === null) {
        killProc(proc);
        let exitTimer = null;
        await new Promise((resolve) => {
          let done = false;
          const finishExit = () => {
            if (done) return;
            done = true;
            if (exitTimer) clearTimeout(exitTimer);
            resolve();
          };
          if (session.exited || proc.exitCode !== null) {
            finishExit();
            return;
          }
          proc.once("exit", finishExit);
          proc.once("close", finishExit);
          exitTimer = setTimeout(finishExit, 2000);
          exitTimer.unref?.();
        });
        if (!session.exited && proc.exitCode === null) {
          killProc(proc);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    })();
    return disposePromise;
  }

  return {
    warm,
    pick,
    dispose,
    isWarm: () => Boolean(!disposed && helper?.ready && !helper.exited),
    get pid() {
      return helper?.proc?.pid ?? null;
    },
    get childProcess() {
      return helper?.proc ?? null;
    },
  };
}
