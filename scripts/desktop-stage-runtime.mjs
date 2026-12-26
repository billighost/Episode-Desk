#!/usr/bin/env node
// Stage the desktop app's bundled runtime for one target: the Node 24 LTS
// binary (SHA256-verified against nodejs.org SHASUMS256.txt) and the
// ffmpeg-static FFmpeg binary (release digest verified when available).
// Downloads are cached in .desktop-cache/<platform>-<arch>/.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RESOURCES = path.join(ROOT, "desktop", "resources");
const DEFAULT_CACHE = path.join(ROOT, ".desktop-cache");

export const NODE_VERSION = "24.24.0";
export const FFMPEG_TAG = "b6.1.1";

const SUPPORTED = {
  win32: ["x64"],
  linux: ["x64", "arm64"],
  darwin: ["x64", "arm64"],
};
const NODE_PLATFORM = { win32: "win", linux: "linux", darwin: "darwin" };
const NODE_SUFFIX = { win32: "zip", linux: "tar.xz", darwin: "tar.gz" };
const FFMPEG_PLATFORM = { win32: "win32", linux: "linux", darwin: "darwin" };
const EXE_SUFFIX = { win32: ".exe", linux: "", darwin: "" };

export function targetFromTriple(triple) {
  if (!triple) return null;
  const t = String(triple).toLowerCase();
  const platform = /windows/.test(t)
    ? "win32"
    : /darwin|apple/.test(t)
      ? "darwin"
      : /linux/.test(t)
        ? "linux"
        : null;
  const arch = /aarch64|arm64/.test(t)
    ? "arm64"
    : /x86_64|amd64|x64/.test(t)
      ? "x64"
      : null;
  return platform && arch ? { platform, arch } : null;
}

export function normalizePlatform(value) {
  if (!value) return null;
  const s = String(value).toLowerCase();
  if (s === "win32" || s === "windows") return "win32";
  if (s === "darwin" || s === "macos" || s === "apple") return "darwin";
  if (s === "linux") return "linux";
  return null;
}

export function normalizeArch(value) {
  if (!value) return null;
  const s = String(value).toLowerCase();
  if (s === "x64" || s === "x86_64" || s === "amd64") return "x64";
  if (s === "arm64" || s === "aarch64") return "arm64";
  return null;
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

async function downloadBuffer(url, { headers = {}, retries = 3 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": "episode-desk-desktop-build", ...headers },
        signal: AbortSignal.timeout(240000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
      if (attempt < retries) await delay(800 * attempt);
    }
  }
  throw lastError;
}

async function downloadCached(url, cachePath, options = {}) {
  if (existsSync(cachePath) && statSync(cachePath).size > 0) {
    return { buffer: await readFile(cachePath), fromCache: true };
  }
  const buffer = await downloadBuffer(url, options);
  await writeFile(cachePath, buffer);
  return { buffer, fromCache: false };
}

function extractArchive(archivePath, destDir, platform) {
  const args =
    platform === "win32"
      ? ["-xf", archivePath, "-C", destDir]
      : platform === "linux"
        ? ["-xJf", archivePath, "-C", destDir]
        : ["-xzf", archivePath, "-C", destDir];
  let result = spawnSync("tar", args, { encoding: "utf8", windowsHide: true });
  if (result.status === 0) return;
  if (platform === "win32") {
    // bsdtar unavailable: fall back to PowerShell's Expand-Archive.
    const quote = (p) => `'${String(p).replace(/'/g, "''")}'`;
    result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Expand-Archive -LiteralPath ${quote(archivePath)} -DestinationPath ${quote(destDir)} -Force`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `Failed to extract ${path.basename(archivePath)}: ${result.stderr || result.stdout || result.error?.message || "tar failed"}`,
    );
  }
}

async function resolveFfmpegDigest(assetName, cacheDir) {
  const cacheFile = path.join(cacheDir, "ffmpeg-release.json");
  let release = null;
  if (existsSync(cacheFile)) {
    try {
      release = JSON.parse(await readFile(cacheFile, "utf8"));
    } catch {
      release = null;
    }
  }
  if (!release) {
    try {
      const res = await fetch(
        `https://api.github.com/repos/eugeneware/ffmpeg-static/releases/tags/${FFMPEG_TAG}`,
        {
          headers: {
            "User-Agent": "episode-desk-desktop-build",
            Accept: "application/vnd.github+json",
          },
          signal: AbortSignal.timeout(30000),
        },
      );
      if (res.ok) {
        release = await res.json();
        await writeFile(cacheFile, JSON.stringify(release), "utf8");
      }
    } catch {
      release = null;
    }
  }
  const asset = release?.assets?.find?.((a) => a.name === assetName);
  const match = /^sha256:([a-f0-9]{64})$/i.exec(String(asset?.digest || ""));
  return match ? match[1].toLowerCase() : null;
}

function assertBinaryMagic(buffer, platform, label) {
  const hex = buffer.subarray(0, 4).toString("hex");
  if (platform === "win32" && !hex.startsWith("4d5a")) {
    throw new Error(`${label}: expected a PE executable (MZ)`);
  }
  if (platform === "linux" && hex !== "7f454c46") {
    throw new Error(`${label}: expected an ELF executable`);
  }
  if (
    platform === "darwin" &&
    !["cffaedfe", "cefaedfe", "feedfacf", "feedface", "cafebabe", "bebafeca"].includes(
      hex,
    )
  ) {
    throw new Error(`${label}: expected a Mach-O executable`);
  }
}

export async function stageRuntime({
  platform = process.platform,
  arch = process.arch,
  resourcesDir = DEFAULT_RESOURCES,
  cacheDir = DEFAULT_CACHE,
} = {}) {
  if (!SUPPORTED[platform]?.includes(arch)) {
    throw new Error(
      `Unsupported desktop target: platform=${platform} arch=${arch}. Supported: win32/x64, linux/x64, linux/arm64, darwin/x64, darwin/arm64.`,
    );
  }
  const targetCache = path.join(cacheDir, `${platform}-${arch}`);
  const nodeDir = path.join(resourcesDir, "node");
  const binDir = path.join(resourcesDir, "bin");
  const licensesDir = path.join(resourcesDir, "licenses");
  await mkdir(targetCache, { recursive: true });
  await mkdir(nodeDir, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await mkdir(licensesDir, { recursive: true });

  // --- Node runtime -------------------------------------------------------
  const nodeFile = `node-v${NODE_VERSION}-${NODE_PLATFORM[platform]}-${arch}.${NODE_SUFFIX[platform]}`;
  const nodeBase = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const shasumsPath = path.join(targetCache, "SHASUMS256.txt");
  let shasumsText;
  try {
    const res = await fetch(`${nodeBase}/SHASUMS256.txt`, {
      headers: { "User-Agent": "episode-desk-desktop-build" },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    shasumsText = await res.text();
    await writeFile(shasumsPath, shasumsText, "utf8");
  } catch (err) {
    if (!existsSync(shasumsPath)) {
      throw new Error(`Could not fetch Node SHASUMS256.txt: ${err.message}`);
    }
    shasumsText = await readFile(shasumsPath, "utf8");
  }
  let expectedHash = null;
  for (const line of shasumsText.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (m && m[2] === nodeFile) expectedHash = m[1].toLowerCase();
  }
  if (!expectedHash) {
    throw new Error(`No SHA256 entry for ${nodeFile} in SHASUMS256.txt`);
  }
  const nodeArchivePath = path.join(targetCache, nodeFile);
  const { buffer: nodeArchive } = await downloadCached(
    `${nodeBase}/${nodeFile}`,
    nodeArchivePath,
  );
  const nodeArchiveHash = sha256(nodeArchive);
  if (nodeArchiveHash !== expectedHash) {
    await rm(nodeArchivePath, { force: true });
    throw new Error(
      `Node archive SHA256 mismatch for ${nodeFile}: expected ${expectedHash}, got ${nodeArchiveHash}`,
    );
  }
  const extractDir = path.join(targetCache, `extract-node-${platform}-${arch}`);
  await rm(extractDir, { recursive: true, force: true });
  await mkdir(extractDir, { recursive: true });
  extractArchive(nodeArchivePath, extractDir, platform);
  const entries = await readdir(extractDir, { withFileTypes: true });
  const rootDir = entries.find((e) => e.isDirectory())
    ? path.join(extractDir, entries.find((e) => e.isDirectory()).name)
    : extractDir;
  const nodeSource =
    platform === "win32"
      ? path.join(rootDir, "node.exe")
      : path.join(rootDir, "bin", "node");
  if (!existsSync(nodeSource)) {
    throw new Error(`Extracted Node archive did not contain ${nodeSource}`);
  }
  const nodeDest = path.join(nodeDir, `node${EXE_SUFFIX[platform]}`);
  await copyFile(nodeSource, nodeDest);
  try {
    await chmod(nodeDest, 0o755);
  } catch {}
  const nodeLicenseSrc = path.join(rootDir, "LICENSE");
  if (existsSync(nodeLicenseSrc)) {
    await copyFile(nodeLicenseSrc, path.join(licensesDir, "Node.txt"));
  }

  // --- FFmpeg -------------------------------------------------------------
  const ffmpegAsset = `ffmpeg-${FFMPEG_PLATFORM[platform]}-${arch}.gz`;
  const ffmpegGzPath = path.join(targetCache, ffmpegAsset);
  const ffmpegUrl = `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_TAG}/${ffmpegAsset}`;
  const { buffer: ffmpegGz } = await downloadCached(ffmpegUrl, ffmpegGzPath);
  const ffmpegGzHash = sha256(ffmpegGz);
  const expectedFfmpegHash = await resolveFfmpegDigest(ffmpegAsset, targetCache);
  if (expectedFfmpegHash) {
    if (ffmpegGzHash !== expectedFfmpegHash) {
      await rm(ffmpegGzPath, { force: true });
      throw new Error(
        `FFmpeg archive SHA256 mismatch for ${ffmpegAsset}: expected ${expectedFfmpegHash}, got ${ffmpegGzHash}`,
      );
    }
  } else {
    console.warn(
      `ffmpeg: release digest unavailable for ${ffmpegAsset}; skipping checksum verification`,
    );
  }
  let ffmpegBinary;
  try {
    ffmpegBinary = gunzipSync(ffmpegGz);
  } catch (err) {
    await rm(ffmpegGzPath, { force: true });
    throw new Error(`Failed to gunzip ${ffmpegAsset}: ${err.message}`);
  }
  assertBinaryMagic(ffmpegBinary, platform, ffmpegAsset);
  const ffmpegDest = path.join(binDir, `ffmpeg${EXE_SUFFIX[platform]}`);
  await writeFile(ffmpegDest, ffmpegBinary);
  try {
    await chmod(ffmpegDest, 0o755);
  } catch {}
  if (platform === process.platform && arch === process.arch) {
    const check = spawnSync(ffmpegDest, ["-version"], {
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    });
    if (check.status !== 0 || !/^ffmpeg version/i.test(check.stdout || "")) {
      throw new Error(
        `Bundled ffmpeg failed its smoke test: ${check.stderr || check.stdout || check.error?.message}`,
      );
    }
  }

  return {
    platform,
    arch,
    nodePath: nodeDest,
    ffmpegPath: ffmpegDest,
    nodeSha256: nodeArchiveHash,
    ffmpegSha256: ffmpegGzHash,
  };
}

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

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const args = parseArgs(process.argv.slice(2));
  const fromTriple = args.triple ? targetFromTriple(args.triple) : null;
  const platform =
    normalizePlatform(args.platform) || fromTriple?.platform || process.platform;
  const arch = normalizeArch(args.arch) || fromTriple?.arch || process.arch;
  const result = await stageRuntime({
    platform,
    arch,
    resourcesDir: args.resources ? path.resolve(args.resources) : DEFAULT_RESOURCES,
    cacheDir: args.cache ? path.resolve(args.cache) : DEFAULT_CACHE,
  });
  console.log(
    `runtime staged for ${platform}/${arch}: ${path.relative(ROOT, result.nodePath)}, ${path.relative(ROOT, result.ffmpegPath)}`,
  );
}
