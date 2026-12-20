import { copyFile, rename, unlink } from "node:fs/promises";
import { clickControl, createBraveSession } from "./brave-session.mjs";
import { downloadFromTab } from "./brave-download.mjs";
import { saveVideo } from "./save-video.mjs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export const downloadDir = path.join(os.homedir(), "Downloads", "Episode Desk");
export const defaults = {
  title: "Hunter x Hunter (2011)",
  episode: 51,
  quality: 1080,
};
export function validate(input) {
  const title = String(input.title ?? "").trim();
  const episode = Number(input.episode),
    quality = Number(input.quality);
  if (!title || title.length > 160)
    throw Error("Enter a series title of 1–160 characters.");
  if (!Number.isSafeInteger(episode) || episode < 1 || episode > 99999)
    throw Error("Enter a whole episode number between 1 and 99999.");
  if (![1080, 720, 480, 360].includes(quality))
    throw Error("Choose a supported resolution.");
  const audio = input.audio ?? "sub",
    fallback = input.fallback ?? true;
  if (!["sub", "dub"].includes(audio) || typeof fallback !== "boolean")
    throw Error("Choose a valid audio track and fallback setting.");
  return { title, episode, quality, audio, fallback };
}

const norm = (s) =>
  s
    .toLowerCase()
    .replace(/[×✕]/g, "x")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const isShortener = (host) => /^(?:www\.)?pahe\.(?:win|plus|ink)$/.test(host);
const isKwik = (host) => /^(?:www\.)?kwik\.(?:si|cx|re)$/.test(host);
const isAnimePaheHost = (host, siteHost) =>
  host === siteHost || /^(?:www\.)?animepahe\.(?:pw|ru|com|si|org)$/i.test(host);
const lastCatalogue = new WeakMap();
const hostOf = (page) => {
  try {
    return new URL(page.url()).hostname;
  } catch {
    return "";
  }
};

function sanitizeSameProviderUrl(rawUrl, siteOrigin, siteHost) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const u = new URL(rawUrl.trim(), siteOrigin);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    if (!isAnimePaheHost(u.hostname, siteHost)) return null;
    return u.href;
  } catch {
    return null;
  }
}

async function visible(locator) {
  const first = locator.filter({ visible: true }).first();
  if (await first.count()) return first;
}

async function states(page) {
  const title = await page.title().catch(() => "");
  const visibleText = await page
    .locator("body")
    .innerText({ timeout: 1200 })
    .catch(() => "");
  if (
    /Sorry, you have been blocked|Access to this website has been denied/i.test(
      visibleText,
    )
  )
    throw Error(
      "The website blocked this browser. There is no verification to complete on that page.",
    );
  return (
    /just a moment|checking your browser|security verification/i.test(title) ||
    /verify (?:that )?you are human|performing security verification|checking (?:if )?(?:the site connection|your browser)/i.test(
      visibleText.slice(0, 1600),
    )
  );
}

async function openSeriesFromSearch(page, title, query, year, waitFor) {
  let expanded = false;
  const fields = page
    .locator(
      'input[type="search"], input[placeholder*="search" i], input[name="q"], #search input',
    )
    .filter({ visible: true });
  await waitFor(
    page,
    async () => {
      const ready = await fields.evaluateAll((inputs) => {
        const field = inputs.find(
          (el) =>
            ["text", "search"].includes(el.type) &&
            !el.readOnly &&
            !el.closest(':disabled, [inert], [aria-disabled="true"]'),
        );
        if (!field) return false;
        field.focus();
        field.select();
        return document.activeElement === field;
      });
      if (ready) return true;
      const toggle = await visible(
        page.locator(
          'button[aria-label*="search" i], [data-target="#search"], .search-trigger',
        ),
      );
      if (toggle && !expanded) {
        await clickControl(toggle);
        expanded = true;
      }
    },
    "The AnimePahe search field did not become editable.",
  );

  const origin = new URL(page.url()).origin;
  const queryKey = norm(query);
  const titleKey = norm(title);
  const yearPattern = year && new RegExp("\\b" + year + "\\b");
  const releaseYear = /\b(?:19|20)\d{2}\b/;
  let denied = false;
  const checkSearchResponse = (response) => {
    if (
      response.status() !== 403 ||
      !["xhr", "fetch"].includes(response.request().resourceType())
    )
      return;
    const url = new URL(response.url());
    if (
      url.origin === origin &&
      url.pathname === "/api" &&
      url.searchParams.get("m") === "search" &&
      norm(url.searchParams.get("q") ?? "") === queryKey
    )
      denied = true;
  };
  const items = page
    .locator(
      ':is(.search-results,.search-results-wrap,.search-result,[id*="search" i],[class*="search-" i],[role="listbox"],[role="dialog"],.navbar) a[href*="/anime/"]',
    )
    .filter({ visible: true });
  page.on("response", checkSearchResponse);
  try {
    await page.keyboard.insertText(query);
    await page.keyboard.press("End");
    let sawResults = false;
    const link = await waitFor(
      page,
      async () => {
        if (denied)
          throw Error(
            "AnimePahe blocked this browser's series search (HTTP 403). Retry after search works in Brave.",
          );
        const rows = await items.evaluateAll((anchors) =>
          anchors.map((a) => ({
            href: a.getAttribute("href"),
            origin: new URL(a.href).origin,
            label:
              a.title.trim() ||
              a.innerText.trim().split("\n", 1)[0] ||
              a.querySelector("img")?.alt ||
              "",
            text: a.innerText,
          })),
        );
        const results = rows.filter((row) => row.origin === origin);
        sawResults ||= results.length > 0;
        const matchingTitle = results.filter((row) => norm(row.label) === queryKey);
        const match = year
          ? results.find((row) => norm(row.label) === titleKey) ??
            matchingTitle.find((row) => yearPattern.test(row.text)) ??
            matchingTitle.find((row) => !releaseYear.test(row.text))
          : results.find((row) => norm(row.label).includes(queryKey));
        if (match)
          return items
            .and(page.locator("a[href=" + JSON.stringify(match.href) + "]"))
            .first();
      },
      () =>
        sawResults
          ? "AnimePahe search did not show the requested series and edition."
          : "AnimePahe did not show any series search results. Try the search in Brave, then retry here.",
    );
    await clickControl(link);
    return origin;
  } finally {
    page.off("response", checkSearchResponse);
  }
}

async function stageAnimeOnTab({
  page,
  browser,
  popups,
  dashboardTab = null,
  directPlayUrl,
  directCatalogueUrl,
  site,
  title,
  episode,
  quality,
  audio,
  fallback,
  track,
  kwikHost,
  signal,
  step,
  waitFor,
}) {
  let openedPlayPageDirectly = false;

  // Upgrade #2 Fast-Path: jump directly to stored episode playUrl, skipping
  // homepage navigation, search input typing, and multi-page episode pagination!
  if (directPlayUrl) {
    step(1, `Opening episode ${episode} directly.`);
    try {
      const playRes = await page.goto(directPlayUrl, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      const status = playRes?.status() || 200;
      const isHardBlocked =
        status === 403 && playRes?.headers()?.["cf-mitigated"] !== "challenge";
      if (isHardBlocked) {
        throw Error(
          "The website blocked this browser from opening the episode page (HTTP 403).",
        );
      }
      if (status < 400 || status === 403) {
        const menuProbe = await waitFor(
          page,
          () =>
            visible(
              page
                .getByRole("button", { name: /^download\b/i })
                .or(
                  page.locator(
                    '#downloadMenu, [aria-controls="pickDownload"], :is(button,a)#pickDownload',
                  ),
                ),
            ),
          "Direct episode page did not show download options.",
          12000,
        );
        if (menuProbe) {
          openedPlayPageDirectly = true;
        }
      }
    } catch (fastErr) {
      if (
        signal.aborted ||
        /blocked this browser|Verification timed out|browser tab was closed/i.test(
          fastErr.message,
        )
      ) {
        throw fastErr;
      }
      // Expired or 404 playUrl -> fall back gracefully to catalogue / search
    }
  }

  if (!openedPlayPageDirectly) {
    const query = title.replace(/\s*\(\d{4}\)\s*$/, "");
    const year = /\((\d{4})\)\s*$/.exec(title)?.[1];
    const key = JSON.stringify([
      site,
      dashboardTab ?? null,
      title.toLowerCase(),
    ]);
    const previous = lastCatalogue.get(browser);
    const reuse =
      (previous?.key === key ? previous.url : null) || directCatalogueUrl;
    const yearPattern = year && new RegExp("\\b" + year + "\\b");

    const verifyCatalogue = async (expectedOrigin) =>
      waitFor(
        page,
        async () => {
          const url = new URL(page.url());
          if (url.origin !== expectedOrigin || !url.pathname.startsWith("/anime/"))
            return;
          const headings = await page
            .locator("h1, .title-wrapper, .anime-title, .anime-info")
            .allTextContents();
          const label = [await page.title(), ...headings].join(" ");
          if (
            norm(label).includes(norm(query)) &&
            (!yearPattern || yearPattern.test(label))
          )
            return url.href;
        },
        "The series catalogue did not confirm the requested title and edition.",
      );

    let catalogue = null;
    if (reuse) {
      lastCatalogue.delete(browser);
      step(0, "Opening the series catalogue.");
      try {
        const response = await page.goto(reuse, {
          waitUntil: "domcontentloaded",
          timeout: 60000,
        });
        if (
          response?.status() === 403 &&
          response.headers()["cf-mitigated"] !== "challenge"
        )
          throw Error(
            "The website blocked this browser from opening the series catalogue (HTTP 403).",
          );
        if (!response || response.status() < 400 || response.status() === 403) {
          catalogue = await verifyCatalogue(new URL(reuse).origin);
        }
      } catch (catErr) {
        if (
          signal.aborted ||
          /blocked this browser|Verification timed out|browser tab was closed/i.test(
            catErr.message,
          )
        ) {
          throw catErr;
        }
      }
    }

    if (!catalogue) {
      step(0, "Opening AnimePahe and searching for the series.");
      await page.goto(site, { waitUntil: "domcontentloaded", timeout: 60000 });
      const origin = await openSeriesFromSearch(
        page,
        title,
        query,
        year,
        waitFor,
      );
      catalogue = await verifyCatalogue(origin);
    }

    step(1, "Finding episode " + episode + " in the paginated list.");
    const links = page.locator('a[href*="/play/"]');
    const fingerprint = () =>
      links.evaluateAll((as) =>
        [
          ...new Set(
            as.filter((a) => a.getClientRects().length).map((a) => a.href),
          ),
        ].join("|"),
      );
    const seen = new Set();
    const episodeMark = new RegExp(
      "(?:^|\\b)(?:episode|ep\\.?)\\s*#?\\s*0*" + episode + "(?![\\d.])",
      "i",
    );
    for (;;) {
      const current = await waitFor(
        page,
        fingerprint,
        "The episode list did not load.",
      );
      if (!seen.size) lastCatalogue.set(browser, { key, url: catalogue });
      if (seen.has(current))
        throw Error("Pagination repeated a page before reaching the episode.");
      seen.add(current);
      const match = await links.evaluateAll(
        (as, args) => {
          for (const a of as.filter((el) => el.getClientRects().length)) {
            const card = a.closest(
              ".episode-wrap, .episode-card, .release-item",
            );
            const cardHasOneEpisode =
              card &&
              [...card.querySelectorAll('a[href*="/play/"]')].every(
                (link) => link.href === a.href,
              );
            const label = [
              a.innerText,
              a.title,
              a.getAttribute("aria-label"),
              a.querySelector("img")?.alt,
              cardHasOneEpisode ? card.innerText : "",
            ]
              .filter(Boolean)
              .join(" ")
              .trim();
            if (
              new RegExp(args.pattern, "i").test(label) ||
              new RegExp("^0*" + args.number + "$").test(label)
            )
              return a.href;
          }
        },
        { pattern: episodeMark.source, number: episode },
      );
      if (match) {
        const link = page.locator("a").filter({ visible: true });
        const url = new URL(match);
        if (url.host !== new URL(page.url()).host)
          throw Error("The episode link points to an unexpected site.");
        const safe = (s) => '"' + s.replace(/["\\]/g, "\\$&") + '"';
        const exact = link.and(
          page.locator(
            "a[href=" +
              safe(match) +
              "],a[href=" +
              safe(url.pathname + url.search) +
              "]",
          ),
        );
        if (await exact.count()) await clickControl(exact.first());
        else
          throw Error(
            "The episode list changed while selecting the episode. Try again.",
          );
        await waitFor(
          page,
          async () => new URL(page.url()).pathname === url.pathname,
          "The selected episode did not open.",
        );
        break;
      }
      const next =
        (await visible(
          page.locator(
            '.pagination .next-page[data-page], .pagination [rel="next"], .pagination [aria-label="Next" i]',
          ),
        )) ||
        (await visible(
          page.locator(
            '.pagination .active + li a, .pagination [aria-current="page"] + a',
          ),
        )) ||
        (await visible(
          page
            .locator(
              '.pagination a[rel="next"], a[aria-label="Next" i], button[aria-label="Next" i], .pagination a, .pagination button',
            )
            .filter({ hasText: /^\s*(?:next(?:\s*[›»→])?|[›»→])\s*$/i }),
        ));
      if (
        !next ||
        !(await next.isEnabled()) ||
        (await next
          .locator(
            'xpath=ancestor-or-self::*[@aria-disabled="true" or contains(concat(" ",normalize-space(@class)," "), " disabled ")]',
          )
          .count())
      )
        throw Error(
          "Episode " + episode + " was not found in the series list.",
        );
      const nextNumber = await next.getAttribute("data-page");
      if (nextNumber && /^\d+$/.test(nextNumber))
        step(
          1,
          "Looking for episode " + episode + " on list page " + nextNumber + ".",
        );
      await clickControl(next);
      await waitFor(
        page,
        async () => {
          const fresh = await fingerprint();
          return fresh && fresh !== current;
        },
        "The next episode page did not load.",
      );
    }
  }

  step(2, "Reading the available download options.");
  const menu = await waitFor(
    page,
    () =>
      visible(
        page
          .getByRole("button", { name: /^download\b/i })
          .or(
            page.locator(
              '#downloadMenu, [aria-controls="pickDownload"], :is(button,a)#pickDownload',
            ),
          ),
      ),
    "The episode download menu did not appear.",
  );
  await clickControl(menu);
  const options = page.locator(
    '#pickDownload a, .dropdown-menu a, [role="menu"] a, a.dropdown-item, #resolutionMenu a',
  );
  const items = await waitFor(
    page,
    async () => {
      const rows = await options.evaluateAll((as) =>
        as
          .filter((a) => a.getClientRects().length)
          .map((a) => ({
            href: a.getAttribute("href"),
            label: [
              a.innerText,
              a.title,
              a.getAttribute("aria-label"),
              ...[...a.querySelectorAll("[title],img[alt]")].map(
                (el) => el.title || el.alt,
              ),
            ]
              .filter(Boolean)
              .join(" "),
          }))
          .filter((row) => row.href && /\d{3,4}\s*p\b/i.test(row.label)),
      );
      return rows.length ? rows : null;
    },
    "The download menu contained no recognizable quality options.",
  );
  const ranked = items
    .filter(
      (r) =>
        /\b(?:eng(?:lish)?|dubs?|dubbed)\b/i.test(r.label) ===
        (audio === "dub"),
    )
    .map((r) => ({
      ...r,
      pixels: Number(r.label.match(/(\d{3,4})\s*p\b/i)[1]),
    }))
    .filter((r) => (fallback ? r.pixels <= quality : r.pixels === quality))
    .sort((a, b) => b.pixels - a.pixels);
  if (!ranked.length)
    throw Error(
      "No " +
        track +
        " option was available " +
        (fallback ? "at or below " : "at ") +
        quality +
        "p.",
    );
  const pick = ranked[0],
    target = new URL(pick.href, page.url());
  if (!["http:", "https:"].includes(target.protocol))
    throw Error("The selected quality has no web link.");
  step(2, "Selected " + pick.pixels + "p " + track + ".");
  const oldPages = new Set(popups);
  async function follow(source, accept, message) {
    return waitFor(
      source,
      () =>
        [source, ...[...popups].filter((p) => !oldPages.has(p))]
          .reverse()
          .find((p) => !p.isClosed() && accept(hostOf(p), p)),
      message,
      60000,
    );
  }
  const oldUrl = page.url();
  const choice = options
    .and(page.locator("a[href=" + JSON.stringify(pick.href) + "]"))
    .filter({ visible: true })
    .first();
  await clickControl(choice, { sameTab: true });
  let landing = await follow(
    page,
    (host, p) =>
      (host === target.hostname || isShortener(host) || kwikHost(host)) &&
      p.url() !== oldUrl,
    "The selected download link did not open its destination.",
  );
  if (!kwikHost(hostOf(landing))) {
    step(3, "Waiting for the Continue button to unlock.");
    const control = await waitFor(
      landing,
      async () => {
        const el = await visible(
          landing
            .getByRole("button", { name: /^continue\b/i })
            .or(landing.getByRole("link", { name: /^continue\b/i })),
        );
        if (
          el &&
          (await el.isEnabled()) &&
          !(await el.evaluate(
            (e) =>
              e.matches('.disabled, [aria-disabled="true"]') ||
              getComputedStyle(e).pointerEvents === "none",
          ))
        )
          return el;
      },
      "Continue did not unlock within three minutes.",
      180000,
    );
    await clickControl(control, { sameTab: true });
    landing = await follow(
      landing,
      kwikHost,
      "Continue did not open a recognized Kwik download page.",
    );
  }
  step(4, "Waiting for the file from Kwik.");
  const downloadButton = await waitFor(
    landing,
    () =>
      visible(
        landing
          .getByRole("button", { name: /^download\b/i })
          .or(landing.getByRole("link", { name: /^download\b/i })),
      ),
    "Kwik did not show its Download button.",
  );

  return { landing, downloadButton, pick };
}

async function completeAnimeOnTab({
  staged,
  destination,
  title,
  episode,
  audio,
  signal,
  onProgress,
  stallTimeoutMs,
}) {
  const { landing, downloadButton, pick } = staged;
  const { filePath: download, cleanup } = await downloadFromTab(
    landing,
    downloadButton,
    signal,
    { onProgress, stallTimeoutMs },
  );
  try {
    return await saveVideo({
      destination,
      title,
      episode,
      quality: pick.pixels,
      audio,
      signal,
      write: async (file) => {
        try {
          await rename(download, file);
        } catch {
          await copyFile(download, file);
          await unlink(download).catch(() => {});
        }
      },
    });
  } finally {
    if (download) {
      await unlink(download).catch(() => {});
    }
    await cleanup();
  }
}

// Pre-stage the NEXT queued anime episode on a private silent background tab,
// stopping at the final Download button on Kwik. The returned handle is handed
// back to runDownload({ prepared }) so the download starts immediately when the
// active episode finishes.
export async function prepareAnimeDownload(input, options = {}) {
  const {
    destination = downloadDir,
    site = "https://animepahe.pw/",
    kwikHost = isKwik,
    braveSession,
    dashboardOrigins,
    onStep = () => {},
    signal = new AbortController().signal,
    stallTimeoutMs = 45000,
  } = options;
  const validated = validate(input);
  const { title, episode, quality, audio, fallback } = validated;
  const siteUrl = new URL(site);
  const directPlayUrl = sanitizeSameProviderUrl(
    input.playUrl,
    siteUrl.origin,
    siteUrl.hostname,
  );
  const directCatalogueUrl = sanitizeSameProviderUrl(
    input.catalogueUrl,
    siteUrl.origin,
    siteUrl.hostname,
  );
  const track = audio === "dub" ? "English dub" : "subtitled";
  const session = braveSession ?? createBraveSession();
  const ownsSession = !braveSession;

  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(signal.reason);
  if (signal.aborted) controller.abort(signal.reason);
  else signal.addEventListener("abort", onOuterAbort, { once: true });
  signal.throwIfAborted?.();

  let stage = 0;
  let detail = "";
  let paused = false;
  const step = (n, message) => {
    stage = n;
    detail = message;
    onStep(n, message, false);
  };
  const waitFor = async (page, probe, error, limit = 30000) => {
    let deadline = Date.now() + limit;
    let verifyUntil = 0;
    while (Date.now() < deadline || verifyUntil > Date.now()) {
      controller.signal.throwIfAborted();
      if (page.isClosed())
        throw Error("The browser tab was closed. Start the download again.");
      if (await states(page)) {
        if (!verifyUntil) verifyUntil = Date.now() + 10 * 60_000;
        if (Date.now() >= verifyUntil)
          throw Error("Verification timed out. Start the download again.");
        if (!paused) {
          paused = true;
          onStep(stage, "Complete the verification in the browser window.", true);
        }
      } else {
        if (paused) {
          paused = false;
          deadline = Date.now() + limit;
          verifyUntil = 0;
          onStep(stage, detail, false);
        }
        try {
          const value = await probe();
          if (value) return value;
        } catch (err) {
          if (
            !/Execution context was destroyed|Cannot find context with specified id/i.test(
              err.message,
            )
          )
            throw err;
        }
      }
      await sleep(350, undefined, { signal: controller.signal });
    }
    throw Error(typeof error === "function" ? error() : error);
  };

  let page;
  let browser;
  let ownsPage = false;
  const openOwned = async () => {
    if (typeof session.openBackgroundTab === "function") {
      const opened = await session.openBackgroundTab({
        signal: controller.signal,
        dashboardOrigins,
      });
      ownsPage = true;
      return opened;
    }
    const withTab =
      session.withPrefetchTab || session.withDownloadTab || session.withWorkTab;
    let result;
    await withTab(controller.signal, { dashboardOrigins }, async (p, b) => {
      result = { page: p, browser: b };
    });
    return result;
  };

  const popups = new Set();
  let closing = false;
  let trackedPage = null;
  const trackPopup = (popup) => {
    popups.add(popup);
    popup.on("popup", trackPopup);
    if (closing) void popup.close().catch(() => {});
  };
  const closePopups = () => {
    closing = true;
    return Promise.allSettled([...popups].map((p) => p.close().catch(() => {})));
  };
  const onAbort = () => {
    void closePopups();
  };

  const dispose = async () => {
    if (!controller.signal.aborted) controller.abort(new Error("Prefetch disposed"));
    await closePopups();
    if (trackedPage) {
      trackedPage.off("popup", trackPopup);
      trackedPage = null;
    }
    if (ownsPage) {
      popups.clear();
      if (page && !page.isClosed()) await page.close().catch(() => {});
      page = null;
      if (ownsSession) await session.disconnect?.().catch(() => {});
    }
    signal.removeEventListener("abort", onOuterAbort);
  };

  try {
    step(0, "Preparing the next episode in the background.");
    ({ page, browser } = await openOwned());
    trackedPage = page;
    page.on("popup", trackPopup);
    await page
      .evaluate(() => {
        window.opener = null;
      })
      .catch(() => {});
    page.setDefaultTimeout(10000);
    const staged = await stageAnimeOnTab({
      page,
      browser,
      popups,
      dashboardTab: input.dashboardTab ?? null,
      directPlayUrl,
      directCatalogueUrl,
      site,
      title,
      episode,
      quality,
      audio,
      fallback,
      track,
      kwikHost,
      signal: controller.signal,
      step,
      waitFor,
    });
    return {
      validated,
      isAlive: () =>
        !controller.signal.aborted && Boolean(page) && !page.isClosed(),
      consume: async ({
        onStep: onStep2 = () => {},
        onProgress = null,
        signal: runSignal = new AbortController().signal,
        destination: dest = destination,
      } = {}) => {
        const report = (n, message) => onStep2(n, message, false);
        report(stage, detail);
        if (runSignal.aborted) throw runSignal.reason;
        runSignal.addEventListener("abort", onAbort, { once: true });
        try {
          return await completeAnimeOnTab({
            staged,
            destination: dest,
            title,
            episode,
            audio,
            signal: runSignal,
            onProgress,
            stallTimeoutMs,
          });
        } finally {
          runSignal.removeEventListener("abort", onAbort);
          signal?.removeEventListener("abort", onOuterAbort);
          await closePopups();
          if (trackedPage) {
            trackedPage.off("popup", trackPopup);
            trackedPage = null;
          }
          if (ownsPage && page && !page.isClosed()) {
            await page.close().catch(() => {});
          }
        }
      },
      dispose: async () => {
        await closePopups();
        if (trackedPage) {
          trackedPage.off("popup", trackPopup);
          trackedPage = null;
        }
        if (ownsPage && page && !page.isClosed()) {
          await page.close().catch(() => {});
          page = null;
        }
        if (!controller.signal.aborted) {
          controller.abort(new Error("Prefetch disposed"));
        }
        signal?.removeEventListener("abort", onOuterAbort);
      },
    };
  } catch (err) {
    await dispose();
    throw err;
  }
}

export async function runDownload(
  input,
  {
    onStep = () => {},
    onProgress = null,
    stallTimeoutMs = 45000,
    signal = new AbortController().signal,
    destination = downloadDir,
    site = "https://animepahe.pw/",
    kwikHost = isKwik,
    braveSession,
    dashboardOrigins,
    prepared = null,
  } = {},
) {
  const { title, episode, quality, audio, fallback } = validate(input);
  const siteUrl = new URL(site);
  const directPlayUrl = sanitizeSameProviderUrl(
    input.playUrl,
    siteUrl.origin,
    siteUrl.hostname,
  );
  const directCatalogueUrl = sanitizeSameProviderUrl(
    input.catalogueUrl,
    siteUrl.origin,
    siteUrl.hostname,
  );

  const track = audio === "dub" ? "English dub" : "subtitled";
  if (prepared && typeof prepared.isAlive === "function" && prepared.isAlive()) {
    return await prepared.consume({
      onStep,
      onProgress,
      signal,
      destination,
      stallTimeoutMs,
    });
  }
  const session = braveSession ?? createBraveSession();
  const withDownload = session.withDownloadTab || session.withWorkTab;

  let stage = 0,
    detail = "",
    paused = false;
  const step = (n, message) => {
    stage = n;
    detail = message;
    onStep(n, message, false);
  };
  const waitFor = async (page, probe, error, limit = 30000) => {
    let deadline = Date.now() + limit,
      verifyUntil = 0;
    while (Date.now() < deadline || verifyUntil > Date.now()) {
      signal.throwIfAborted();
      if (page.isClosed())
        throw Error("The browser tab was closed. Start the download again.");
      if (await states(page)) {
        if (!verifyUntil) verifyUntil = Date.now() + 10 * 60_000;
        if (Date.now() >= verifyUntil)
          throw Error("Verification timed out. Start the download again.");
        if (!paused) {
          paused = true;
          onStep(
            stage,
            "Complete the verification in the browser window.",
            true,
          );
        }
      } else {
        if (paused) {
          paused = false;
          deadline = Date.now() + limit;
          verifyUntil = 0;
          onStep(stage, detail, false);
        }
        try {
          const value = await probe();
          if (value) return value;
        } catch (err) {
          if (
            !/Execution context was destroyed|Cannot find context with specified id/i.test(
              err.message,
            )
          )
            throw err;
        }
      }
      await sleep(400, undefined, { signal });
    }
    throw Error(typeof error === "function" ? error() : error);
  };

  step(0, "Connecting to your open Brave session.");
  try {
    return await withDownload(
      signal,
      { dashboardOrigins },
      async (page, browser) => {
        const popups = new Set();
        let closing = false;
        const trackPopup = (popup) => {
          popups.add(popup);
          popup.on("popup", trackPopup);
          if (closing) void popup.close().catch(() => {});
        };
        page.on("popup", trackPopup);
        const closePopups = () => {
          closing = true;
          return Promise.allSettled([...popups].map((p) => p.close()));
        };
        signal.addEventListener("abort", closePopups, { once: true });

        try {
          signal.throwIfAborted();
          await page
            .evaluate(() => {
              window.opener = null;
            })
            .catch(() => {});
          page.setDefaultTimeout(10000);

          const staged = await stageAnimeOnTab({
            page,
            browser,
            popups,
            dashboardTab: input.dashboardTab ?? null,
            directPlayUrl,
            directCatalogueUrl,
            site,
            title,
            episode,
            quality,
            audio,
            fallback,
            track,
            kwikHost,
            signal,
            step,
            waitFor,
          });
          return await completeAnimeOnTab({
            staged,
            destination,
            title,
            episode,
            audio,
            signal,
            onProgress,
            stallTimeoutMs,
          });
        } finally {
          page.off("popup", trackPopup);
          signal.removeEventListener("abort", closePopups);
          await closePopups();
        }
      },
    );
  } finally {
    if (!braveSession) await session.disconnect();
  }
}
