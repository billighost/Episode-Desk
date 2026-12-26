#!/usr/bin/env node
// Prepare everything the Tauri build needs: the built desk UI, the bundled
// engine + resources, and the per-platform Node/FFmpeg runtime.
//
// Target resolution: --triple / --platform+--arch → TAURI_ENV_TARGET_TRIPLE
// (set by Tauri for beforeBuildCommand) → TAURI_ENV_PLATFORM/ARCH → host.

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildEngine } from "./desktop-build-engine.mjs";
import {
  normalizeArch,
  normalizePlatform,
  stageRuntime,
  targetFromTriple,
} from "./desktop-stage-runtime.mjs";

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
const triple = args.triple || process.env.TAURI_ENV_TARGET_TRIPLE || null;
const fromTriple = targetFromTriple(triple);
const platform =
  normalizePlatform(args.platform) ||
  fromTriple?.platform ||
  normalizePlatform(process.env.TAURI_ENV_PLATFORM) ||
  process.platform;
const arch =
  normalizeArch(args.arch) ||
  fromTriple?.arch ||
  normalizeArch(process.env.TAURI_ENV_ARCH) ||
  process.arch;

console.log(`desktop:prepare target=${platform}/${arch}`);

function npmBuildCommand() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    path.join(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return {
        command: process.execPath,
        args: [candidate, "run", "build"],
        shell: false,
      };
    }
  }
  return process.platform === "win32"
    ? { command: "npm.cmd", args: ["run", "build"], shell: true }
    : { command: "npm", args: ["run", "build"], shell: false };
}

const webBuildCommand = npmBuildCommand();
const webBuild = spawnSync(webBuildCommand.command, webBuildCommand.args, {
  cwd: ROOT,
  stdio: "inherit",
  shell: webBuildCommand.shell,
  windowsHide: true,
});
if (webBuild.status !== 0) {
  console.error("desktop:prepare: web build failed");
  process.exit(webBuild.status ?? 1);
}

const engine = await buildEngine({ root: ROOT });
console.log(
  `engine bundle: ${path.relative(ROOT, engine.enginePath)} (${(
    engine.engineBytes /
    1024 /
    1024
  ).toFixed(2)} MB)`,
);

const runtime = await stageRuntime({ platform, arch });
const mb = (p) => (statSync(p).size / 1024 / 1024).toFixed(1);
console.log(
  `runtime staged: node ${mb(runtime.nodePath)} MB, ffmpeg ${mb(runtime.ffmpegPath)} MB (${platform}/${arch})`,
);
