import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("./confirm-save.ps1", import.meta.url));

export async function prepareSaveDialog(events, signal) {
  if (process.platform !== "win32") return;
  const info = await events.send("SystemInfo.getProcessInfo").catch(() => null);
  const pid = info?.processInfo.find((p) => p.type === "browser")?.id;
  if (!Number.isSafeInteger(pid) || pid < 1 || signal.aborted) return;

  const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(powershell, [
    "-NoProfile", "-NonInteractive", "-File", helper, "-BrowserProcessId", String(pid),
  ], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
  // The native chooser may disappear by the time Chromium announces the file.
  child.stdin.on("error", () => {});
  function stop() {
    signal.removeEventListener("abort", stop);
    child.stdin.destroy();
    if (child.exitCode === null && !child.killed) child.kill();
  }
  signal.addEventListener("abort", stop, { once: true });
  let timer;
  const ready = await new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), 15000);
    child.once("error", () => resolve(false));
    child.once("exit", () => resolve(false));
    child.stdout.once("data", (data) => resolve(data.toString().trim() === "READY"));
  });
  clearTimeout(timer);
  if (!ready || signal.aborted) {
    stop();
    return;
  }
  return {
    confirm(filename, urls) {
      const hosts = urls.flatMap((value) => {
        try { return new URL(value).host || []; } catch { return []; }
      });
      if (filename && hosts.length && child.stdin.writable)
        child.stdin.end(JSON.stringify({ filename, hosts }) + "\n");
    },
    stop,
  };
}
