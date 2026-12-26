#!/usr/bin/env node
// Local wrapper for the Tauri CLI living in desktop/. Used by
// `npm run desktop:build` and `npm run desktop:dev` so the Tauri project can
// live in desktop/ while the CLI and npm install stay at the repo root.

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [command, ...rest] = process.argv.slice(2);
if (command !== "build" && command !== "dev") {
  console.error("usage: node scripts/desktop-run.mjs <build|dev> [...args]");
  process.exit(2);
}

const cli = path.join(ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
const env = { ...process.env };

if (process.platform === "win32" && !env.RUSTUP_TOOLCHAIN) {
  const list = spawnSync("rustup", ["toolchain", "list"], { encoding: "utf8" });
  if (
    list.status === 0 &&
    /^stable-x86_64-pc-windows-msvc\b/m.test(list.stdout || "")
  ) {
    env.RUSTUP_TOOLCHAIN = "stable-x86_64-pc-windows-msvc";
  }
}

const child = spawn(process.execPath, [cli, command, ...rest], {
  cwd: path.join(ROOT, "desktop"),
  env,
  stdio: "inherit",
  windowsHide: true,
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
