import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { chromium } from "playwright-core";
import { createDeskServer } from "../src/server.mjs";
const folder = await mkdtemp(path.join(os.tmpdir(), "episode-desk-regular-"));
const stateFile = path.join(folder, "queue.json");
await writeFile(
  stateFile,
  JSON.stringify({
    preferences: {
      folder,
      quality: 1080,
      audio: "sub",
      fallback: true,
      organize: false,
      onError: "pause",
    },
    paused: false,
    items: [],
  }),
);
const port = Number(process.env.TEST_PORT || 4368),
  origin = "http://127.0.0.1:" + port;
let automationStarts = 0;
const desk = createDeskServer({
  port,
  stateFile,
  folder,
  run: async () => {
    automationStarts++;
    throw Error("Unexpected automated browser launch");
  },
});
await new Promise((r) => desk.server.listen(port, "127.0.0.1", r));
const browser = await chromium.launch({
  executablePath: process.env.BRAVE_PATH,
  headless: true,
  chromiumSandbox: true,
});
try {
  const context = await browser.newContext();
  const ui = await context.newPage();
  await ui.goto(origin);
  const realBrave = await ui.evaluate(() => navigator.brave?.isBrave());
  if (!realBrave) throw Error("Run this profile check with Brave.");
  assert.equal(
    await ui.getByLabel("Browser mode", { exact: true }).inputValue(),
    "regular",
  );
  await ui.getByRole("button", { name: "Bulk", exact: true }).click();
  await ui.getByLabel("Episode range or list").fill("51-52");
  await ui.getByRole("button", { name: "Add 2 episodes to queue" }).click();
  const launch = ui.getByRole("button", {
    name: "Open AnimePahe in a new window",
  });
  await launch.waitFor();
  // Serve a harmless test page at the link destination inside this test context.
  // The saved theme is only a marker for the browser context.
  await context.route("https://animepahe.pw/**", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: "<title>Profile check fixture</title>",
    }),
  );
  const previous = await context.newPage();
  await previous.goto("https://animepahe.pw/");
  await previous.evaluate(() => {
    localStorage.setItem("fixture-theme", "peach");
    document.cookie = "desk_test_theme=peach; Secure; SameSite=Lax; Path=/";
  });
  const cdp = await browser.newBrowserCDPSession();
  async function windowId(page) {
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send("Target.getTargetInfo");
    await session.detach();
    return (
      await cdp.send("Browser.getWindowForTarget", {
        targetId: targetInfo.targetId,
      })
    ).windowId;
  }
  const dashboardWindow = await windowId(ui);
  const popup = context.waitForEvent("page");
  await launch.click();
  const next = await popup;
  await next.waitForURL("https://animepahe.pw/");
  const siteWindow = await windowId(next);
  assert.notEqual(dashboardWindow, siteWindow);
  assert.ok(await next.evaluate(() => window.opener === null));
  assert.equal(
    await next.evaluate(() => localStorage.getItem("fixture-theme")),
    "peach",
  );
  assert.ok(
    await next.evaluate(() =>
      document.cookie.split("; ").includes("desk_test_theme=peach"),
    ),
  );
  const file = ui.getByLabel("Choose the finished video");
  await file.setInputFiles({
    name: "wrong.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("Not a video"),
  });
  await ui
    .getByText(/not a recognized MP4/)
    .first()
    .waitFor();
  const sample = process.env.TEST_VIDEO;
  const bytes = sample
    ? await readFile(sample)
    : Buffer.concat([
        Buffer.from([0, 0, 0, 24]),
        Buffer.from("ftypisom"),
        Buffer.alloc(40),
      ]);
  await file.setInputFiles({
    name: "episode.mp4",
    mimeType: "video/mp4",
    buffer: bytes,
  });
  await ui.locator(".queueitem .badge.saved").waitFor();
  const s = await (await ui.request.get(origin + "/api/state")).json();
  assert.equal(s.history.length, 1);
  assert.equal(s.items.find((j) => j.episode === 52).status, "manual");
  assert.equal(s.history[0].file.quality, null);
  assert.deepEqual(await readFile(s.history[0].file.path), bytes);
  assert.equal(automationStarts, 0);
  console.log(
    "PASS in Brave: upgraded preferences, distinct window IDs " +
      dashboardWindow +
      " and " +
      siteWindow +
      ", shared profile storage and automatic queue advancement, zero automation launches, rejected invalid file and verified library copy (" +
      bytes.length +
      " bytes).",
  );
} finally {
  await browser.close();
  await desk.stop();
}
