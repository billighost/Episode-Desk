#!/usr/bin/env node
// Bundle the Node backend into the single ESM engine file Tauri ships, and
// stage the static assets it serves (desk UI, theater shell, PDF.js subset,
// licenses, and the playwright-core package shim).

import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RESOURCES = path.join(ROOT, "desktop", "resources");

// playwright-core is CommonJS and references __dirname/__filename/require
// internally; these shims let the esbuild ESM bundle run them unchanged.
const ENGINE_BANNER = [
  'import { createRequire as __createRequire } from "node:module";',
  'import { fileURLToPath as __fileURLToPath } from "node:url";',
  'import __nodePath from "node:path";',
  "const require = __createRequire(import.meta.url);",
  "const __filename = __fileURLToPath(import.meta.url);",
  "const __dirname = __nodePath.dirname(__filename);",
].join("\n");

const PDFJS_FILES = ["build/pdf.min.mjs", "build/pdf.worker.min.mjs", "LICENSE"];
const PDFJS_DIRS = ["cmaps", "standard_fonts"];

export async function buildEngine({
  root = ROOT,
  resourcesDir = DEFAULT_RESOURCES,
} = {}) {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const engineDir = path.join(resourcesDir, "engine");

  for (const owned of ["engine", "public", "theater", "pdfjs", "licenses"]) {
    await rm(path.join(resourcesDir, owned), { recursive: true, force: true });
  }
  await mkdir(engineDir, { recursive: true });

  const outfile = path.join(engineDir, "engine.mjs");
  await build({
    entryPoints: [path.join(root, "src", "server.mjs")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    outfile,
    banner: { js: ENGINE_BANNER },
    legalComments: "eof",
    logLevel: "warning",
  });

  await cp(path.join(root, "public"), path.join(resourcesDir, "public"), {
    recursive: true,
  });
  await cp(path.join(root, "src", "theater"), path.join(resourcesDir, "theater"), {
    recursive: true,
  });

  const pdfSrc = path.join(root, "node_modules", "pdfjs-dist");
  const pdfDst = path.join(resourcesDir, "pdfjs");
  for (const file of PDFJS_FILES) {
    const dest = path.join(pdfDst, file);
    await mkdir(path.dirname(dest), { recursive: true });
    await cp(path.join(pdfSrc, file), dest);
  }
  for (const dir of PDFJS_DIRS) {
    await cp(path.join(pdfSrc, dir), path.join(pdfDst, dir), { recursive: true });
  }

  // playwright-core resolves packageRoot = join(__dirname, "..") at runtime
  // and reads package.json + browsers.json from there.
  await cp(
    path.join(root, "node_modules", "playwright-core", "browsers.json"),
    path.join(resourcesDir, "browsers.json"),
  );
  await writeFile(
    path.join(resourcesDir, "package.json"),
    JSON.stringify(
      { name: "episode-desk-engine", version: pkg.version, private: true },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  const licensesSrc = path.join(root, "licenses");
  if (existsSync(licensesSrc)) {
    await cp(licensesSrc, path.join(resourcesDir, "licenses"), {
      recursive: true,
    });
  }
  // Ship Episode Desk's own MIT licence alongside the third-party notices.
  const ownLicense = path.join(root, "LICENSE");
  if (existsSync(ownLicense)) {
    await cp(ownLicense, path.join(resourcesDir, "licenses", "Episode-Desk.txt"));
  }

  return {
    resourcesDir,
    enginePath: outfile,
    engineBytes: statSync(outfile).size,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  const result = await buildEngine();
  console.log(
    `engine bundle: ${path.relative(ROOT, result.enginePath)} (${(
      result.engineBytes /
      1024 /
      1024
    ).toFixed(2)} MB)`,
  );
}
