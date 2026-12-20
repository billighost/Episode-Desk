#!/usr/bin/env node
// Generates the Firn PWA icon set, favicons and apple-touch-icon from the
// 48x48 Firn Archive mark. Reproducible: re-run `node scripts/generate-icons.mjs`.
//
// Requires playwright-core and a locally installed Chromium browser (Brave or Edge).

import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const ICONS_DIR = path.join(PUBLIC_DIR, "icons");

const BRAND = {
  snowSand: "#EAE5DC",
  crust: "#F6F3EC",
  ink: "#18201D",
  celadon: "#1F665E",
};

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" fill="none"><rect x="2.5" y="2.5" width="43" height="43" rx="4" fill="#F6F3EC" stroke="#18201D" stroke-width="2"/><path d="M6 6H42V24.5C34 21 26 28.5 17 26C12 24.6 8.8 25.5 6 27V6Z" fill="#18201D"/><rect x="18" y="11" width="12" height="7.5" rx="1" stroke="#F6F3EC" stroke-width="1.5"/><circle cx="35" cy="14.5" r="2.5" fill="#1F665E"/><path d="M8 32.5C16 29.5 26 35 40 30.5" stroke="#1F665E" stroke-width="1.6"/><path d="M8 37.5C18 35.2 28 39.2 40 36" stroke="#18201D" stroke-width="1.2" stroke-dasharray="2 2.2"/></svg>`;

const REGULAR_SIZES = [72, 96, 128, 144, 152, 180, 192, 384, 512];
const MASKABLE_SIZES = [192, 512];
const FAVICON_SIZES = [16, 32, 48];

const REGULAR_SCALE = 0.72; // logo occupies ~72% of the regular icon canvas
const MASKABLE_SCALE = 0.54; // 54% keeps the whole mark inside the 80% safe circle
const FAVICON_SCALE = 1; // the mark already carries its own ~5% inner padding

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Chromium browser detection mirrors checks/theater-verify.mjs.
const browserCandidates = [
  process.env.BRAVE_PATH,
  process.env.CHROMIUM_PATH,
  path.join(process.env.ProgramFiles || "C:\\Program Files", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.LOCALAPPDATA || "", "BraveSoftware\\Brave-Browser\\Application\\brave.exe"),
  path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env.LOCALAPPDATA || "", "Microsoft\\Edge\\Application\\msedge.exe"),
].filter(Boolean);

const executablePath = browserCandidates.find((candidate) => existsSync(candidate));
assert.ok(executablePath, "Could not locate Brave or Edge (Chromium) for icon rendering.");

function iconHtml({ size, scale, variant }) {
  const markPx = Number((size * scale).toFixed(3));
  const isMaskable = variant === "maskable";
  const baseColor = isMaskable ? BRAND.snowSand : BRAND.crust;
  // A soft snow-field wash gives the flat brand background a subtle Firn look.
  // Maskable icons stay full-bleed; all artwork is centered inside the safe circle.
  const wash = isMaskable
    ? `radial-gradient(circle at 50% 45%, rgba(246, 243, 236, 0.55) 0%, rgba(246, 243, 236, 0.24) 36%, rgba(246, 243, 236, 0) 68%)`
    : `radial-gradient(circle at 50% 42%, rgba(246, 243, 236, 0.94) 0%, rgba(246, 243, 236, 0.94) 46%, rgba(234, 229, 220, 0.5) 100%)`;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: ${baseColor}; }
  .stage {
    position: absolute;
    top: 0;
    left: 0;
    width: ${size}px;
    height: ${size}px;
    display: flex;
    align-items: center;
    justify-content: center;
    background-color: ${baseColor};
    background-image: ${wash};
  }
  .mark { width: ${markPx}px; height: ${markPx}px; display: block; }
  .mark svg { width: 100%; height: 100%; display: block; }
</style>
</head>
<body><div class="stage"><div class="mark">${LOGO_SVG}</div></div></body>
</html>`;
}

function pngDimensions(png) {
  assert.ok(png.length >= 33, "PNG is too short");
  assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), "missing PNG signature");
  assert.equal(png.toString("ascii", 12, 16), "IHDR", "missing PNG IHDR chunk");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function verifyPngSize(png, expected, label = "PNG") {
  const { width, height } = pngDimensions(png);
  assert.equal(width, expected, `${label}: expected width ${expected}, got ${width}`);
  assert.equal(height, expected, `${label}: expected height ${expected}, got ${height}`);
}

async function renderPng(page, { size, scale, variant }) {
  await page.setContent(iconHtml({ size, scale, variant }), { waitUntil: "load" });
  const png = await page.screenshot({
    type: "png",
    clip: { x: 0, y: 0, width: size, height: size },
    omitBackground: false,
  });
  verifyPngSize(png, size, `${variant} ${size}`);
  return png;
}

// ICO container: ICONDIR (6 bytes) + ICONDIRENTRY per image (16 bytes each)
// followed by raw PNG payloads (modern browsers accept PNG-encoded entries).
function buildIco(entries) {
  const headerSize = 6 + entries.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = icon
  header.writeUInt16LE(entries.length, 4);
  let offset = headerSize;
  entries.forEach(({ size, png }, index) => {
    const at = 6 + index * 16;
    const dim = size >= 256 ? 0 : size;
    header.writeUInt8(dim, at); // width (0 means 256)
    header.writeUInt8(dim, at + 1); // height
    header.writeUInt8(0, at + 2); // palette colours
    header.writeUInt8(0, at + 3); // reserved
    header.writeUInt16LE(1, at + 4); // colour planes
    header.writeUInt16LE(32, at + 6); // bits per pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...entries.map((entry) => entry.png)]);
}

function validateIco(ico, expectedSizes) {
  assert.ok(ico.length >= 6 + expectedSizes.length * 16, "ICO is too short");
  assert.equal(ico.readUInt16LE(0), 0, "ICO reserved field must be 0");
  assert.equal(ico.readUInt16LE(2), 1, "ICO type must be 1");
  const count = ico.readUInt16LE(4);
  assert.equal(count, expectedSizes.length, `ICO entry count should be ${expectedSizes.length}, got ${count}`);
  const headerEnd = 6 + count * 16;
  const sizes = [];
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 16;
    const width = ico.readUInt8(at) || 256;
    const height = ico.readUInt8(at + 1) || 256;
    assert.equal(width, expectedSizes[i], `ICO entry ${i} width`);
    assert.equal(height, expectedSizes[i], `ICO entry ${i} height`);
    assert.equal(ico.readUInt8(at + 2), 0, `ICO entry ${i} colour count`);
    assert.equal(ico.readUInt8(at + 3), 0, `ICO entry ${i} reserved`);
    assert.equal(ico.readUInt16LE(at + 4), 1, `ICO entry ${i} colour planes`);
    assert.equal(ico.readUInt16LE(at + 6), 32, `ICO entry ${i} bit depth`);
    const bytes = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    assert.ok(offset >= headerEnd, `ICO entry ${i} offset overlaps header`);
    assert.ok(offset + bytes <= ico.length, `ICO entry ${i} data runs past end of file`);
    const png = ico.subarray(offset, offset + bytes);
    verifyPngSize(png, expectedSizes[i], `ICO entry ${i}`);
    assert.equal(png.subarray(png.length - 8, png.length - 4).toString("ascii"), "IEND", `ICO entry ${i} PNG IEND`);
    sizes.push(`${width}x${height}`);
  }
  return sizes;
}

console.log(`Firn PWA assets -> ${PUBLIC_DIR}`);
console.log(`Chromium: ${executablePath}`);

await mkdir(ICONS_DIR, { recursive: true });

const browser = await chromium.launch({ executablePath, headless: true });
try {
  // A 512x512 viewport with deviceScaleFactor 1; each icon is clipped to an
  // exact size*size region from the top-left stage, then its PNG header checked.
  const context = await browser.newContext({
    viewport: { width: 512, height: 512 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  for (const size of REGULAR_SIZES) {
    const png = await renderPng(page, { size, scale: REGULAR_SCALE, variant: "regular" });
    const file = path.join(ICONS_DIR, `icon-${size}.png`);
    await writeFile(file, png);
    verifyPngSize(await readFile(file), size, file);
    console.log(`  icons/icon-${size}.png       ${size}x${size}  (${png.length} bytes)`);
  }

  for (const size of MASKABLE_SIZES) {
    const png = await renderPng(page, { size, scale: MASKABLE_SCALE, variant: "maskable" });
    const file = path.join(ICONS_DIR, `maskable-${size}.png`);
    await writeFile(file, png);
    verifyPngSize(await readFile(file), size, file);
    console.log(`  icons/maskable-${size}.png   ${size}x${size}  (${png.length} bytes)`);
  }

  const appleTouch = path.join(PUBLIC_DIR, "apple-touch-icon.png");
  await copyFile(path.join(ICONS_DIR, "icon-180.png"), appleTouch);
  verifyPngSize(await readFile(appleTouch), 180, appleTouch);
  console.log("  apple-touch-icon.png     180x180  (copied from icons/icon-180.png)");

  await writeFile(path.join(PUBLIC_DIR, "favicon.svg"), `${LOGO_SVG}\n`, "utf8");
  console.log("  favicon.svg              Firn Archive mark");

  const icoEntries = [];
  for (const size of FAVICON_SIZES) {
    const png = await renderPng(page, { size, scale: FAVICON_SCALE, variant: "favicon" });
    icoEntries.push({ size, png });
  }
  const icoBuffer = buildIco(icoEntries);
  const icoFile = path.join(PUBLIC_DIR, "favicon.ico");
  await writeFile(icoFile, icoBuffer);
  const parsedSizes = validateIco(await readFile(icoFile), FAVICON_SIZES);
  console.log(`  favicon.ico              ${icoBuffer.length} bytes; valid PNG entries: ${parsedSizes.join(", ")}`);

  await context.close();
} finally {
  await browser.close();
}

console.log("Done. All PNG dimensions and the ICO container were verified.");
