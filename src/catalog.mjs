import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const DEFAULT_ANIMEPAHE_MIRRORS = [
  "https://animepahe.pw/",
  "https://animepahe.ru/",
  "https://animepahe.si/",
  "https://animepahe.com/",
];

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

function isOfficialAnimePaheHost(hostname) {
  return /^(?:www\.)?animepahe\.(?:pw|ru|com|si|org)$/i.test(hostname || "");
}

export function parsePastedMediaUrl(rawInput) {
  const text = String(rawInput || "").trim();
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const u = new URL(text);
    if (isOfficialAnimePaheHost(u.hostname)) {
      const animeMatch = /^\/anime\/([a-zA-Z0-9_-]+)/i.exec(u.pathname);
      if (animeMatch) {
        return { provider: "anime", session: animeMatch[1] };
      }
      const playMatch = /^\/play\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/i.exec(u.pathname);
      if (playMatch) {
        return {
          provider: "anime",
          session: playMatch[1],
          playUrl: u.href,
        };
      }
    }
    if (/^(?:www\.)?videodownloader\.site$/i.test(u.hostname)) {
      const q = u.searchParams.get("q") || u.searchParams.get("keyword") || "";
      const dp =
        u.searchParams.get("detailPath") ||
        u.pathname.replace(/^\/+|\/+$/g, "");
      if (q || dp) {
        return {
          provider: "movies",
          query: q || dp.replace(/-/g, " "),
          detailPath: dp || "",
        };
      }
    }
  } catch {}
  return null;
}

export function createCatalogService({
  braveSession,
  site = "https://animepahe.pw/",
  getMirrorOverride = null,
  cacheFile = null,
  dashboardOrigins,
}) {
  const homeCache = new Map(); // page -> { at, data, warm }
  const searchCache = new Map(); // q -> { at, data }
  const seriesCache = new Map(); // session -> { at, data, warm }
  const qualityProbeCache = new Map(); // slug -> { at, available }
  const inflight = new Map(); // dedupe identical concurrent catalog operations
  let activeMirrorSite = site;
  let persistTimer = null;

  function capCache(map, max, ttlMs = 0) {
    if (map.size <= max) return;
    const now = Date.now();
    for (const [k, v] of map) {
      if (map.size <= max) break;
      if (ttlMs && v && now - (v.at || 0) > ttlMs) map.delete(k);
    }
    while (map.size > max) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  // Upgrade #13: Warm disk cache load on startup
  if (cacheFile) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
      const now = Date.now();
      for (const [k, entry] of Object.entries(parsed?.home || {})) {
        if (entry?.data && now - (entry.at || 0) < 24 * 3600_000) {
          homeCache.set(Number(k), { at: entry.at, data: entry.data, warm: true });
        }
      }
      for (const [k, entry] of Object.entries(parsed?.series || {})) {
        if (entry?.data && now - (entry.at || 0) < 48 * 3600_000) {
          seriesCache.set(k, { at: entry.at, data: entry.data, warm: true });
        }
      }
    } catch {}
  }

  function schedulePersistCache() {
    if (!cacheFile || persistTimer) return;
    persistTimer = setTimeout(async () => {
      persistTimer = null;
      try {
        await mkdir(path.dirname(cacheFile), { recursive: true });
        const homeObj = {};
        for (const [k, v] of [...homeCache.entries()].slice(-5)) {
          homeObj[k] = { at: v.at, data: v.data };
        }
        const seriesObj = {};
        for (const [k, v] of [...seriesCache.entries()].slice(-24)) {
          seriesObj[k] = { at: v.at, data: v.data };
        }
        const tmp = `${cacheFile}.tmp`;
        await writeFile(tmp, JSON.stringify({ home: homeObj, series: seriesObj }), {
          mode: 0o600,
        });
        await rename(tmp, cacheFile);
      } catch {}
    }, 350);
    persistTimer.unref?.();
  }

  function getEffectivePrimarySite() {
    const custom = typeof getMirrorOverride === "function" ? getMirrorOverride() : "";
    if (custom && /^https?:\/\//i.test(custom.trim())) {
      try {
        return new URL("/", custom.trim()).href;
      } catch {}
    }
    return activeMirrorSite || site;
  }

  function getMirrorCandidates() {
    const primary = getEffectivePrimarySite();
    try {
      const u = new URL(primary);
      if (!isOfficialAnimePaheHost(u.hostname)) {
        return [primary];
      }
    } catch {
      return [site];
    }
    return [...new Set([primary, ...DEFAULT_ANIMEPAHE_MIRRORS])];
  }

  const withCatalog = (signal, opts, task) =>
    (braveSession.withCatalogTab || braveSession.withWorkTab)(signal, opts, task);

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

  // Upgrade #62: Automatic domain mirror failover across official AnimePahe TLDs
  async function prepareSiteOnTab(page) {
    const candidates = getMirrorCandidates();
    const targetUrl = candidates[0];
    const targetOrigin = new URL(targetUrl).origin;

    let onSite = false;
    try {
      const u = new URL(page.url());
      if (
        !dashboardOrigins?.has(u.origin) &&
        (u.origin === targetOrigin ||
          (isOfficialAnimePaheHost(u.hostname) &&
            isOfficialAnimePaheHost(new URL(targetUrl).hostname)))
      ) {
        onSite = true;
      }
    } catch {}

    if (!onSite) {
      page.setDefaultTimeout(15000);
      let lastNavErr = null;
      let navigated = false;
      for (const candidate of candidates) {
        try {
          const res = await page.goto(candidate, {
            waitUntil: "domcontentloaded",
            timeout: candidates.length > 1 ? 18000 : 45000,
          });
          if (res && res.status() >= 500 && candidates.length > 1) {
            lastNavErr = Error(`HTTP ${res.status()} from ${candidate}`);
            continue;
          }
          activeMirrorSite = candidate;
          navigated = true;
          break;
        } catch (err) {
          lastNavErr = err;
        }
      }
      if (!navigated && lastNavErr) {
        throw lastNavErr;
      }
    }

    await inspectPageState(page);
    return page;
  }

  async function getHome(
    pageNum = 1,
    { signal = AbortSignal.timeout(30000), force = false } = {},
  ) {
    const p = Math.max(1, Math.trunc(Number(pageNum) || 1));
    const cached = !force && homeCache.get(p);
    if (cached) {
      const age = Date.now() - cached.at;
      if (!cached.warm && age < 3 * 60_000) return cached.data;
      if (cached.warm) {
        // Stale-while-revalidate: serve warm disk cache in 0ms and refresh silently
        cached.warm = false;
        if (age > 45_000) {
          void getHome(p, { force: true }).catch(() => {});
        }
        return cached.data;
      }
    }

    return withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = !force && homeCache.get(p);
      if (recheck && !recheck.warm && Date.now() - recheck.at < 3 * 60_000) {
        return recheck.data;
      }

      const page = await prepareSiteOnTab(sharedPage);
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
      homeCache.set(p, { at: Date.now(), data: result, warm: false });
      capCache(homeCache, 24);
      schedulePersistCache();
      return result;
    });
  }

  async function search(query, { signal = AbortSignal.timeout(25000) } = {}) {
    const q = String(query || "").trim();
    if (!q) return { items: [] };

    // Upgrade #64: Handle pasted AnimePahe URLs gracefully inside search too
    const pasted = parsePastedMediaUrl(q);
    if (pasted?.provider === "anime" && pasted.session) {
      const detail = await getSeries(pasted.session, { signal }).catch(() => null);
      if (detail) {
        return {
          items: [
            {
              id: detail.session,
              title: detail.title,
              session: detail.session,
              catalogueUrl: detail.catalogueUrl,
              poster: detail.poster,
              type: detail.type,
              episodes: detail.episodes.length,
              status: detail.status,
              season: detail.season,
              year: detail.year,
              score: null,
            },
          ],
        };
      }
    }

    const key = q.toLowerCase();
    const cached = searchCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.data;

    return withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = searchCache.get(key);
      if (recheck && Date.now() - recheck.at < 5 * 60_000) return recheck.data;

      const page = await prepareSiteOnTab(sharedPage);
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
      capCache(searchCache, 80, 5 * 60_000);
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
    if (cached) {
      const age = Date.now() - cached.at;
      if (!cached.warm && age < 10 * 60_000) return cached.data;
      if (cached.warm) {
        cached.warm = false;
        if (age > 5 * 60_000) {
          void getSeries(clean, { force: true }).catch(() => {});
        }
        return cached.data;
      }
    }

    return withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = !force && seriesCache.get(clean);
      if (recheck && !recheck.warm && Date.now() - recheck.at < 10 * 60_000) {
        return recheck.data;
      }

      const page = await prepareSiteOnTab(sharedPage);
      const origin = new URL(page.url()).origin;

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

      const knownNums = [...byNumber.keys()].sort((a, b) => a - b);
      const firstEp = knownNums[0] || 1;
      const maxKnownEp = knownNums.at(-1) || 0;
      const lastEp = Math.max(
        maxKnownEp,
        firstEp + Math.max(0, (data.totalCount || 0) - 1),
      );
      const statusText = String(data.status || "");
      const isAiring =
        /airing|ongoing|current/i.test(statusText) && !/finished|completed/i.test(statusText);
      if (lastEp >= firstEp && lastEp - firstEp < 2000) {
        for (let n = firstEp; n <= lastEp; n++) {
          if (!byNumber.has(n)) {
            // Gap in the release list. Numbers beyond the last released episode
            // have not aired yet (on airing shows); middle gaps are unavailable.
            const beyondKnown = n > maxKnownEp;
            byNumber.set(n, {
              number: n,
              snapshot: null,
              duration: null,
              hasDub: false,
              playUrl: null,
              createdAt: null,
              ...(beyondKnown && isAiring ? { unaired: true } : {}),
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

      seriesCache.set(clean, { at: Date.now(), data: normalized, warm: false });
      seriesCache.set(data.resolvedSlug, {
        at: Date.now(),
        data: normalized,
        warm: false,
      });
      capCache(seriesCache, 64);
      schedulePersistCache();
      return normalized;
    });
  }

  // Upgrade #3 & #5: Pre-resolve an exact middle-page episode's playUrl via catalogTab
  // while the previous episode is actively downloading on downloadTab!
  // Upgrade #5: resolve an episode's playUrl with a single JSON request to the
  // release API instead of clicking DOM pagination page-by-page. The page is
  // computed from the episode number (~30 per page).
  async function resolveEpisodePlayUrlFast(
    catalogueUrlOrSlug,
    episodeNumber,
    { signal = AbortSignal.timeout(9000) } = {},
  ) {
    const epNum = Number(episodeNumber);
    if (!Number.isSafeInteger(epNum) || epNum < 1) return null;
    let slug = String(catalogueUrlOrSlug || "").trim();
    if (slug.includes("/anime/")) {
      slug = slug.split("/anime/")[1]?.split(/[/?#]/)[0] || "";
    }
    if (!slug || !/^[a-zA-Z0-9_-]+$/.test(slug)) return null;
    const cachedEp = seriesCache
      .get(slug)
      ?.data?.episodes?.find((e) => e.number === epNum);
    if (cachedEp?.playUrl) return cachedEp.playUrl;

    const origin = getEffectivePrimarySite().replace(/\/$/, "");
    const page = Math.max(1, Math.ceil(epNum / 30));
    try {
      const res = await fetch(
        `${origin}/api?m=release&id=${encodeURIComponent(slug)}&sort=episode_asc&page=${page}`,
        {
          headers: { Accept: "application/json", Referer: origin + "/" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        },
      );
      if (!res.ok) return null;
      const json = await res.json();
      const rows = Array.isArray(json?.data) ? json.data : [];
      const match = rows.find((row) => Number(row?.episode) === epNum);
      const session = match?.session;
      if (!session) return null;
      return `${origin}/play/${encodeURIComponent(slug)}/${encodeURIComponent(session)}`;
    } catch {
      return null;
    }
  }

  async function resolveEpisodePlayUrl(
    catalogueUrlOrSlug,
    episodeNumber,
    { signal = AbortSignal.timeout(12000) } = {},
  ) {
    const epNum = Number(episodeNumber);
    if (!Number.isSafeInteger(epNum) || epNum < 1) return null;
    let slug = String(catalogueUrlOrSlug || "").trim();
    if (slug.includes("/anime/")) {
      slug = slug.split("/anime/")[1]?.split(/[/?#]/)[0] || "";
    }
    if (!slug || !/^[a-zA-Z0-9_-]+$/.test(slug)) return null;

    const cachedSeries = seriesCache.get(slug)?.data;
    const cachedEp = cachedSeries?.episodes?.find((e) => e.number === epNum);
    if (cachedEp?.playUrl) return cachedEp.playUrl;

    return withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const page = await prepareSiteOnTab(sharedPage);
      const origin = new URL(page.url()).origin;
      const estPage = Math.max(1, Math.ceil(epNum / 30));

      const foundSession = await page.evaluate(
        async ({ s, targetEp, startPage }) => {
          const pagesToTry = [startPage, startPage - 1, startPage + 1].filter(
            (p, idx, arr) => p >= 1 && arr.indexOf(p) === idx,
          );
          for (const p of pagesToTry) {
            try {
              const r = await fetch(
                `/api?m=release&id=${encodeURIComponent(s)}&sort=episode_asc&page=${p}`,
                { credentials: "include", headers: { Accept: "application/json" } },
              );
              if (!r.ok) continue;
              const j = await r.json();
              const hit = (j?.data || []).find((row) => Number(row.episode) === targetEp);
              if (hit?.session) return String(hit.session).trim();
            } catch {}
          }
          return null;
        },
        { s: slug, targetEp: epNum, startPage: estPage },
      );

      if (!foundSession) return null;
      return foundSession.startsWith("http") || foundSession.startsWith("/")
        ? new URL(foundSession, origin).href
        : `${origin}/play/${encodeURIComponent(slug)}/${encodeURIComponent(foundSession)}`;
    }).catch(() => null);
  }

  // Upgrade #14: Authenticated image fetch fallback for Cloudflare-protected posters
  async function fetchImageThroughTab(targetUrl, { signal = AbortSignal.timeout(12000) } = {}) {
    return withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      await prepareSiteOnTab(sharedPage);
      const pageOrigin = new URL(sharedPage.url()).origin;
      // Best path: the browser context's own HTTP client shares its cookies and
      // is not subject to CORS, so Cloudflare-cleared sessions fetch images
      // reliably. Fall back to an in-page fetch if the context request fails.
      try {
        const apiRes = await sharedPage.context().request.get(targetUrl, {
          headers: {
            Referer: pageOrigin + "/",
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          },
          timeout: 10000,
          failOnStatusCode: false,
        });
        if (apiRes.ok()) {
          const ct = apiRes.headers()["content-type"] || "image/jpeg";
          const body = await apiRes.body();
          if (body?.length) return { contentType: ct, bytes: body };
        }
      } catch {}
      const res = await sharedPage.evaluate(async (imgUrl) => {
        const r = await fetch(imgUrl, { credentials: "include" });
        if (!r.ok) return null;
        const ct = r.headers.get("content-type") || "image/jpeg";
        const blob = await r.blob();
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(String(reader.result || ""));
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        const idx = dataUrl.indexOf(",");
        return idx > 0 ? { contentType: ct, b64: dataUrl.slice(idx + 1) } : null;
      }, targetUrl);
      if (!res?.b64) return null;
      return {
        contentType: res.contentType,
        bytes: Buffer.from(res.b64, "base64"),
      };
    }).catch(() => null);
  }

  // Parse download-menu labels (e.g. "1080p SubsPlease", "720p eng") into
  // per-resolution sub/dub availability for the series page quality picker.
  function parseAnimeQualityLabels(labels = []) {
    const map = new Map();
    for (const raw of labels) {
      const label = String(raw || "").replace(/\s+/g, " ").trim();
      const m = /(\d{3,4})\s*p\b/i.exec(label);
      if (!m) continue;
      const resolution = Number(m[1]);
      if (![2160, 1080, 720, 480, 360].includes(resolution)) continue;
      const isDub = /\b(?:eng(?:lish)?|dubs?|dubbed)\b/i.test(label);
      const entry = map.get(resolution) || { resolution, sub: false, dub: false };
      if (isDub) entry.dub = true;
      else entry.sub = true;
      map.set(resolution, entry);
    }
    return [...map.values()].sort((a, b) => b.resolution - a.resolution);
  }

  // Probe the first aired episode's play page for available download options so
  // the series page can disable qualities the site does not offer. Returns
  // { available: null } when probing is impossible (callers keep all enabled).
  async function probeSeriesQualities(
    sessionSlug,
    { episodeNumber = null, signal = AbortSignal.timeout(20000) } = {},
  ) {
    const clean = String(sessionSlug || "").trim();
    if (!clean || !/^[a-zA-Z0-9_-]+$/.test(clean)) return { available: null };
    const cachedProbe = qualityProbeCache.get(clean);
    if (cachedProbe && Date.now() - cachedProbe.at < 10 * 60_000) {
      return { available: cachedProbe.available };
    }
    let series = seriesCache.get(clean)?.data || null;
    if (!series) {
      try {
        series = await getSeries(clean, { signal });
      } catch {
        return { available: null };
      }
    }
    const episodes = series?.episodes || [];
    const targetEp = episodeNumber
      ? episodes.find((e) => e.number === Number(episodeNumber))
      : episodes.find((e) => !e.unaired && !e.unavailable && e.playUrl);
    if (!targetEp?.playUrl) return { available: null };

    try {
      const labels = await withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
        const page = await prepareSiteOnTab(sharedPage);
        return await page.evaluate(async (playUrl) => {
          const res = await fetch(playUrl, { credentials: "include" });
          if (!res.ok) return null;
          const html = await res.text();
          const doc = new DOMParser().parseFromString(html, "text/html");
          const links = doc.querySelectorAll(
            '#pickDownload a, .dropdown-menu a, [role="menu"] a, a.dropdown-item, #resolutionMenu a',
          );
          const out = [];
          for (const a of links) {
            const label = [
              a.textContent,
              a.getAttribute("title"),
              a.getAttribute("aria-label"),
              ...[...a.querySelectorAll("[title],img[alt]")].map(
                (el) => el.title || el.alt,
              ),
            ]
              .filter(Boolean)
              .join(" ")
              .replace(/\s+/g, " ")
              .trim();
            if (/\d{3,4}\s*p\b/i.test(label)) out.push(label);
          }
          return out;
        }, targetEp.playUrl);
      });
      if (!Array.isArray(labels) || !labels.length) return { available: null };
      const parsed = parseAnimeQualityLabels(labels);
      if (parsed.length) {
        qualityProbeCache.set(clean, { at: Date.now(), available: parsed });
        capCache(qualityProbeCache, 200, 10 * 60_000);
        return { available: parsed };
      }
      return { available: null };
    } catch {
      return { available: null };
    }
  }

  async function close() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
  }

  return {
    getHome,
    search,
    getSeries,
    resolveEpisodePlayUrl,
    resolveEpisodePlayUrlFast,
    probeSeriesQualities,
    fetchImageThroughTab,
    getActiveSite: () => getEffectivePrimarySite(),
    close,
  };
}
