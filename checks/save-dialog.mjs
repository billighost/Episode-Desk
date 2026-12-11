import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { downloadFromTab } from "../src/brave-download.mjs";

if (process.platform !== "win32") {
  console.log("The native Save As check requires a Windows desktop.");
  process.exit(0);
}
const folder = await mkdtemp(path.join(os.tmpdir(), "episode-desk-save-as-"));
const profile = path.join(folder, "profile");
const downloads = path.join(folder, "Downloads");
await mkdir(downloads);
await mkdir(path.join(profile, "Default"), { recursive: true });
await writeFile(path.join(profile, "Default", "Preferences"), JSON.stringify({
  download: { default_directory: downloads, prompt_for_download: true },
  savefile: { default_directory: downloads },
}));
const token = randomUUID();
const filename = "Episode Desk " + token + " - 71.mp4";
const directName = "Direct " + token + ".mp4";
const manualName = "Manual " + token + ".mp4";
const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40)]);
const server = createServer((req, res) => {
  const names = { "/episode": filename, "/direct": directName, "/manual": manualName };
  if (Object.hasOwn(names, req.url)) {
    res.writeHead(200, {
      "Content-Type": "video/mp4",
      "Content-Disposition": 'attachment; filename="' + names[req.url] + '"',
    });
    return res.end(bytes);
  }
  res.writeHead(200, { "Content-Type": "text/html" });
  res.end('<title>Save As test</title><a href="/direct">Same tab</a><form method="post" target="_blank" action="http://localhost:' +
    server.address().port + '/episode"><button>Episode</button></form><a href="/manual">Manual download</a>');
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.BRAVE_PATH || path.join(process.env.ProgramFiles, "BraveSoftware/Brave-Browser/Application/brave.exe"),
    headless: false,
    viewport: null,
  });
  const page = context.pages()[0];
  await page.goto("http://127.0.0.1:" + server.address().port);
  for (const [label, expectedName] of [["Same tab", directName], ["Episode", filename]]) {
    const result = await downloadFromTab(page, page.getByText(label, { exact: true }),
      AbortSignal.timeout(45000), { confirmSave: true });
    assert.equal(path.basename(result), expectedName);
    assert.deepEqual(await readFile(result), bytes);
    // Explorer may remember a different directory. Remove only our verified, unique test file.
    await unlink(result);
  }

  const events = await context.browser().newBrowserCDPSession();
  await events.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true });
  let manualGuid, manualState;
  const announced = new Promise((resolve) => events.on("Browser.downloadWillBegin", (e) => {
    if (e.suggestedFilename === manualName) { manualGuid = e.guid; resolve(); }
  }));
  events.on("Browser.downloadProgress", (e) => {
    if (e.guid === manualGuid) manualState = e.state;
  });
  await Promise.all([announced, page.getByText("Manual download").click()]);
  await delay(1800);
  assert.ok(!["completed", "canceled"].includes(manualState), "An ordinary download should still wait for Save As");
  await events.send("Browser.cancelDownload", { guid: manualGuid });
  console.log("PASS: Windows Save As accepted the suggested filenames for a same-tab download and a cross-origin popup form. Both files matched the expected bytes. A manual download still waited for confirmation.");
} finally {
  await context?.close();
  server.close();
}
