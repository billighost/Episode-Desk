function isChallengeText(title, bodyText) {
  return (
    /just a moment|checking your browser|security verification|ddos-guard/i.test(title) ||
    /verify (?:that )?you are human|performing security verification|checking (?:if )?(?:the site connection|your browser)|ddos-guard/i.test(
      bodyText.slice(0, 2000),
    )
  );
}

function isBlockedText(bodyText) {
  return /Sorry, you have been blocked|Access to this website has been denied/i.test(
    bodyText,
  );
}

function resolveImageUrl(rawUrl, baseOrigin) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const resolved = new URL(rawUrl, baseOrigin).href;
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

export function createCatalogService({
  braveSession,
  site = "https://animepahe.pw/",
  dashboardOrigins,
}) {
  let ownedPage = null;
  let gate = Promise.resolve();

  const homeCache = new Map(); // page -> { at, data }
  const searchCache = new Map(); // q -> { at, data }
  const seriesCache = new Map(); // session -> { at, data }

  function withLock(fn) {
    const run = gate.then(fn, fn);
    gate = run.catch(() => {});
    return run;
  }

  async function inspectPageState(page) {
    const title = await page.title().catch(() => "");
    const text = await page
      .locator("body")
      .innerText({ timeout: 1500 })
      .catch(() => "");
    if (isBlockedText(text)) {
      const err = Error("AnimePahe blocked this browser session.");
      err.code = "SITE_BLOCKED";
      throw err;
    }
    if (isChallengeText(title, text)) {
      const err = Error(
        "Verification required in Brave. Complete the check in the AnimePahe tab, then click Retry.",
      );
      err.code = "VERIFICATION_REQUIRED";
      throw err;
    }
  }

  async function ensureSitePage(signal) {
    const browser = await braveSession.connect(signal);
    signal.throwIfAborted();

    const siteOrigin = new URL(site).origin;

    // Prefer an existing AnimePahe tab the user already has open in Brave
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        if (p.isClosed() || p === ownedPage) continue;
        try {
          const u = new URL(p.url());
          if (dashboardOrigins?.has(u.origin)) continue;
          if (
            u.origin === siteOrigin ||
            /^(?:www\.)?animepahe\.(?:pw|ru|com|si|org)$/i.test(u.hostname)
          ) {
            await inspectPageState(p);
            return p;
          }
        } catch (e) {
          if (e.code === "VERIFICATION_REQUIRED" || e.code === "SITE_BLOCKED") {
            throw e;
          }
        }
      }
    }

    // Reuse our single catalog tab if already open
    if (ownedPage && !ownedPage.isClosed()) {
      try {
        const u = new URL(ownedPage.url());
        if (/^https?:$/i.test(u.protocol) && !dashboardOrigins?.has(u.origin)) {
          await inspectPageState(ownedPage);
          return ownedPage;
        }
      } catch (e) {
        if (e.code === "VERIFICATION_REQUIRED" || e.code === "SITE_BLOCKED") {
          throw e;
        }
      }
    }

    const ctx = browser.contexts()[0];
    if (!ctx) throw Error("Open a normal Brave window first.");
    const dashTab = ctx
      .pages()
      .find((t) => !t.isClosed() && dashboardOrigins?.has(new URL(t.url() || "about:blank").origin));
    const page = await ctx.newPage();
    ownedPage = page;
    await dashTab?.bringToFront().catch(() => {});
    page.setDefaultTimeout(15000);
    await page.goto(site, { waitUntil: "domcontentloaded", timeout: 45000 });
    await inspectPageState(page);
    return page;
  }

  async function getHome(
    pageNum = 1,
    { signal = AbortSignal.timeout(30000), force = false } = {},
  ) {
    const p = Math.max(1, Math.trunc(Number(pageNum) || 1));
    const cached = !force && homeCache.get(p);
    if (cached && Date.now() - cached.at < 3 * 60_000) return cached.data;

    return withLock(async () => {
      const recheck = !force && homeCache.get(p);
      if (recheck && Date.now() - recheck.at < 3 * 60_000) return recheck.data;

      const page = await ensureSitePage(signal);
      const origin = new URL(page.url()).origin;

      const raw = await page.evaluate(async (targetPage) => {
        try {
          const r = await fetch(`/api?m=airing&page=${targetPage}`, {
            credentials: "include",
            headers: { Accept: "application/json, text/plain, */*" },
          });
          if (r.status === 403) return { forbidden: true };
          if (r.ok) {
            const ct = r.headers.get("content-type") || "";
            if (ct.includes("json")) {
              const j = await r.json();
              if (j && Array.isArray(j.data)) return { mode: "api", payload: j };
            }
          }
        } catch {}

        const res = await fetch(targetPage > 1 ? `/?page=${targetPage}` : "/", {
          credentials: "include",
        });
        if (res.status === 403) return { forbidden: true };
        const html = await res.text();
        const doc = new DOMParser().parseFromString(html, "text/html");
        const cards = [
          ...doc.querySelectorAll(".episode-wrap, .episode-card, .release-item"),
        ];
        if (cards.length) {
          const items = cards.map((card, idx) => {
            const animeLink = card.querySelector('a[href*="/anime/"]');
            const playLink = card.querySelector('a[href*="/play/"]');
            const img = card.querySelector("img");
            const epText = card.textContent || "";
            const epMatch = /(?:ep(?:isode)?\s*#?\s*|-\s*)(\d+(?:\.\d+)?)/i.exec(epText);
            const href = animeLink?.getAttribute("href") || "";
            const session = href.split("/anime/")[1]?.split(/[/?#]/)[0] || "";
            return {
              id: `${targetPage}-${idx}`,
              anime_title:
                animeLink?.getAttribute("title") ||
                animeLink?.textContent?.trim() ||
                playLink?.getAttribute("title") ||
                "Series",
              anime_session: session,
              episode: epMatch ? Number(epMatch[1]) : idx + 1,
              snapshot: img?.getAttribute("data-src") || img?.getAttribute("src") || null,
              audio: /\bdub\b|\beng\b/i.test(epText) ? "eng" : "jpn",
              session: playLink?.getAttribute("href") || null,
            };
          });
          return {
            mode: "dom",
            payload: {
              current_page: targetPage,
              last_page: doc.querySelector(
                '.pagination .next-page:not(.disabled), .pagination [rel="next"]',
              )
                ? targetPage + 1
                : targetPage,
              total: items.length,
              data: items,
            },
          };
        }
        return {
          mode: "empty",
          payload: { current_page: targetPage, last_page: 1, total: 0, data: [] },
        };
      }, p);

      if (raw?.forbidden) {
        await inspectPageState(page);
        const err = Error(
          "Verification required in Brave. Check the AnimePahe tab, then click Retry.",
        );
        err.code = "VERIFICATION_REQUIRED";
        throw err;
      }

      const payload = raw.payload || {};
      const items = (payload.data || []).map((row) => {
        const animeSession = String(row.anime_session || "").trim();
        const playSession = row.session ? String(row.session).trim() : "";
        const playUrl =
          playSession.startsWith("http") || playSession.startsWith("/")
            ? new URL(playSession, origin).href
            : animeSession && playSession
              ? `${origin}/play/${encodeURIComponent(animeSession)}/${encodeURIComponent(playSession)}`
              : null;
        return {
          id: String(row.id ?? `${animeSession}-${row.episode}`),
          animeTitle: String(row.anime_title || "Untitled").trim(),
          animeSession,
          catalogueUrl: animeSession
            ? `${origin}/anime/${encodeURIComponent(animeSession)}`
            : null,
          episode: Number(row.episode) || 1,
          snapshot: resolveImageUrl(row.snapshot, origin),
          audio: row.audio === "eng" ? "dub" : "sub",
          duration: row.duration || null,
          fansub: row.fansub || null,
          createdAt: row.created_at || null,
          playUrl,
        };
      });

      const result = {
        page: Number(payload.current_page) || p,
        lastPage: Math.max(1, Number(payload.last_page) || p),
        total: Number(payload.total) || items.length,
        items,
      };
      homeCache.set(p, { at: Date.now(), data: result });
      return result;
    });
  }

  async function search(query, { signal = AbortSignal.timeout(25000) } = {}) {
    const q = String(query || "").trim();
    if (!q) return { items: [] };
    const key = q.toLowerCase();
    const cached = searchCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.data;

    return withLock(async () => {
      const recheck = searchCache.get(key);
      if (recheck && Date.now() - recheck.at < 5 * 60_000) return recheck.data;

      const page = await ensureSitePage(signal);
      const origin = new URL(page.url()).origin;

      const rows = await page.evaluate(async (term) => {
        try {
          const r = await fetch(`/api?m=search&q=${encodeURIComponent(term)}`, {
            credentials: "include",
            headers: { Accept: "application/json, text/plain, */*" },
          });
          if (r.status === 403) return { forbidden: true };
          if (r.ok) {
            const ct = r.headers.get("content-type") || "";
            if (ct.includes("json")) {
              const j = await r.json();
              if (j && Array.isArray(j.data)) return { items: j.data };
              return { items: [] };
            }
          }
        } catch {}

        return { items: [] };
      }, q);

      if (rows?.forbidden) {
        await inspectPageState(page);
        const err = Error(
          "Search returned HTTP 403. Complete any verification in Brave, then retry.",
        );
        err.code = "SEARCH_FORBIDDEN";
        throw err;
      }

      const items = (rows?.items || [])
        .filter((r) => r.session && r.title)
        .map((r) => ({
          id: String(r.id ?? r.session),
          title: String(r.title).trim(),
          session: String(r.session).trim(),
          catalogueUrl: `${origin}/anime/${encodeURIComponent(String(r.session).trim())}`,
          poster: resolveImageUrl(r.poster, origin),
          type: r.type ? String(r.type) : null,
          episodes:
            Number.isFinite(Number(r.episodes)) && Number(r.episodes) > 0
              ? Number(r.episodes)
              : null,
          status: r.status ? String(r.status) : null,
          season: r.season ? String(r.season) : null,
          year:
            Number.isFinite(Number(r.year)) && Number(r.year) > 0
              ? Number(r.year)
              : null,
          score:
            Number.isFinite(Number(r.score)) && Number(r.score) > 0
              ? Number(r.score)
              : null,
        }));

      const result = { items };
      searchCache.set(key, { at: Date.now(), data: result });
      return result;
    });
  }

  async function getSeries(
    sessionSlug,
    { signal = AbortSignal.timeout(35000), force = false } = {},
  ) {
    const clean = String(sessionSlug || "").trim();
    if (!clean || !/^[a-zA-Z0-9_-]+$/.test(clean)) {
      throw Error("Invalid series identifier.");
    }
    const cached = !force && seriesCache.get(clean);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.data;

    return withLock(async () => {
      const recheck = !force && seriesCache.get(clean);
      if (recheck && Date.now() - recheck.at < 10 * 60_000) return recheck.data;

      const page = await ensureSitePage(signal);
      const origin = new URL(page.url()).origin;

      // Polite minimal fetch: 1 series HTML read + Page 1 release read (and only
      // last_page read if multi-page, instead of burst-scraping 40 pages at once!)
      const data = await page.evaluate(async (slug) => {
        const pageRes = await fetch(`/anime/${encodeURIComponent(slug)}`, {
          credentials: "include",
        });
        if (pageRes.status === 403) return { forbidden: true };
        if (!pageRes.ok) return { notFound: true };

        const resolvedUrl = pageRes.url || `${location.origin}/anime/${slug}`;
        const resolvedSlug =
          resolvedUrl.split("/anime/")[1]?.split(/[/?#]/)[0] || slug;
        const html = await pageRes.text();
        const doc = new DOMParser().parseFromString(html, "text/html");

        const titleEl =
          doc.querySelector(".title-wrapper h1 > span") ||
          doc.querySelector(".title-wrapper h1") ||
          doc.querySelector("h1");
        const title = (titleEl?.textContent || "").trim();
        const japanese = (
          doc.querySelector(".title-wrapper h2.japanese, h2.japanese")?.textContent || ""
        ).trim();
        const synopsis = (doc.querySelector(".anime-synopsis")?.textContent || "").trim();
        const posterEl = doc.querySelector(".anime-poster img, .poster-wrapper img");
        const poster =
          posterEl?.getAttribute("data-src") ||
          posterEl?.getAttribute("src") ||
          null;
        const coverEl = doc.querySelector(".anime-cover");
        const cover =
          coverEl?.getAttribute("data-src") ||
          (coverEl?.getAttribute("style")?.match(/url\(['"]?([^'")]+)/)?.[1] ?? null);

        const infoMap = {};
        for (const p of doc.querySelectorAll(".anime-info p")) {
          const strong = p
            .querySelector("strong")
            ?.textContent?.replace(/:/g, "")
            .trim()
            .toLowerCase();
          if (!strong) continue;
          const val = p.textContent
            .replace(/^[^:]+:\s*/, "")
            .replace(/\s+/g, " ")
            .trim();
          infoMap[strong] = val;
        }

        const episodes = [];
        let totalCount = Number.parseInt(infoMap.episodes || "", 10) || 0;
        let maxEpisodeNum = 0;

        try {
          const firstRes = await fetch(
            `/api?m=release&id=${encodeURIComponent(resolvedSlug)}&sort=episode_asc&page=1`,
            { credentials: "include", headers: { Accept: "application/json" } },
          );
          if (firstRes.ok && (firstRes.headers.get("content-type") || "").includes("json")) {
            const firstJson = await firstRes.json();
            if (firstJson && Array.isArray(firstJson.data)) {
              episodes.push(...firstJson.data);
              const lastPage = Number(firstJson.last_page) || 1;
              totalCount = Math.max(totalCount, Number(firstJson.total) || 0);

              // Only if multi-page: fetch just the final page (1 single polite request)
              // to know the exact ending episode number without burst-scraping every page!
              if (lastPage > 1) {
                const tailRes = await fetch(
                  `/api?m=release&id=${encodeURIComponent(resolvedSlug)}&sort=episode_asc&page=${lastPage}`,
                  { credentials: "include", headers: { Accept: "application/json" } },
                );
                if (tailRes.ok && (tailRes.headers.get("content-type") || "").includes("json")) {
                  const tailJson = await tailRes.json();
                  if (tailJson && Array.isArray(tailJson.data)) {
                    episodes.push(...tailJson.data);
                  }
                }
              }
            }
          }
        } catch {}

        for (const ep of episodes) {
          const n = Number(ep.episode);
          if (Number.isSafeInteger(n) && n > maxEpisodeNum) maxEpisodeNum = n;
        }

        return {
          resolvedSlug,
          title,
          japanese: japanese || null,
          synopsis: synopsis || null,
          poster,
          cover,
          type: infoMap.type || null,
          status: infoMap.status || null,
          aired: infoMap.aired || null,
          season: infoMap.season || null,
          studio: infoMap.studio || infoMap.studios || null,
          totalCount: Math.max(totalCount, maxEpisodeNum),
          episodes,
        };
      }, clean);

      if (data?.forbidden) {
        await inspectPageState(page);
        const err = Error(
          "Verification required in Brave. Complete the check in the AnimePahe tab, then click Retry.",
        );
        err.code = "VERIFICATION_REQUIRED";
        throw err;
      }
      if (!data || data.notFound || !data.title) {
        throw Error("Could not load this anime.");
      }

      const byNumber = new Map();
      for (const ep of data.episodes || []) {
        const num = Number(ep.episode);
        if (!Number.isSafeInteger(num) || num < 1 || num > 99999) continue;
        const rawSession = ep.session ? String(ep.session).trim() : "";
        const playUrl =
          rawSession.startsWith("http") || rawSession.startsWith("/")
            ? new URL(rawSession, origin).href
            : rawSession
              ? `${origin}/play/${encodeURIComponent(data.resolvedSlug)}/${encodeURIComponent(rawSession)}`
              : null;
        const existing = byNumber.get(num);
        byNumber.set(num, {
          number: num,
          snapshot: resolveImageUrl(ep.snapshot, origin) || existing?.snapshot || null,
          duration: ep.duration || existing?.duration || null,
          hasDub: ep.audio === "eng" || existing?.hasDub || false,
          playUrl: playUrl || existing?.playUrl || null,
          createdAt: ep.created_at || existing?.createdAt || null,
        });
      }

      // Fill any middle un-fetched pages cleanly from min..max so the Episode Matrix
      // displays every episode immediately with zero multi-page burst scraping!
      const knownNums = [...byNumber.keys()].sort((a, b) => a - b);
      const firstEp = knownNums[0] || 1;
      const lastEp = Math.max(
        knownNums.at(-1) || 0,
        firstEp + Math.max(0, (data.totalCount || 0) - 1),
      );
      if (lastEp >= firstEp && lastEp - firstEp < 2000) {
        for (let n = firstEp; n <= lastEp; n++) {
          if (!byNumber.has(n)) {
            byNumber.set(n, {
              number: n,
              snapshot: null,
              duration: null,
              hasDub: false,
              playUrl: null,
              createdAt: null,
            });
          }
        }
      }

      const episodeList = [...byNumber.values()].sort((a, b) => a.number - b.number);
      const yearMatch = /\b((?:19|20)\d{2})\b/.exec(
        [data.season, data.aired, data.title].filter(Boolean).join(" "),
      );

      const normalized = {
        session: data.resolvedSlug,
        catalogueUrl: `${origin}/anime/${encodeURIComponent(data.resolvedSlug)}`,
        title: data.title,
        japanese: data.japanese,
        synopsis: data.synopsis,
        poster: resolveImageUrl(data.poster, origin),
        cover: resolveImageUrl(data.cover, origin),
        type: data.type,
        status: data.status,
        season: data.season,
        year: yearMatch ? Number(yearMatch[1]) : null,
        studio: data.studio,
        episodes: episodeList,
      };

      seriesCache.set(clean, { at: Date.now(), data: normalized });
      seriesCache.set(data.resolvedSlug, { at: Date.now(), data: normalized });
      return normalized;
    });
  }

  async function close() {
    if (ownedPage && !ownedPage.isClosed()) {
      await ownedPage.close().catch(() => {});
    }
    ownedPage = null;
  }

  return {
    getHome,
    search,
    getSeries,
    close,
  };
}
