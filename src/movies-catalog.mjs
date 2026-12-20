import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { clickControl } from "./brave-session.mjs";

const SUBTITLE_LANG_CODES = {
  English: "en",
  Español: "es",
  Spanish: "es",
  Filipino: "fil",
  Français: "fr",
  French: "fr",
  Indonesian: "id",
  Malay: "ms",
  Português: "pt",
  Portuguese: "pt",
  Türkçe: "tr",
  "tiếng Việt": "vi",
  Русский: "ru",
  Russian: "ru",
  "اَلْعَرَبِيَّةُ": "ar",
  Arabic: "ar",
  "اُردُو": "ur",
  فارسی: "fa",
  हिन्दी: "hi",
  বাংলা: "bn",
  ਪੰਜਾਬੀ: "pa",
  ภาษาไทย: "th",
  中文: "zh",
  日本語: "ja",
  Deutsch: "de",
  Italiano: "it",
  Kiswahili: "sw",
};

function isChallengeText(title, bodyText) {
  return (
    /just a moment|checking your browser|security verification|ddos-guard/i.test(title) ||
    /verify (?:that )?you are human|performing security verification|checking (?:if )?(?:the site connection|your browser)/i.test(
      bodyText.slice(0, 2000),
    )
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

// Upgrade #1: signed CDN stream URLs are kept server-side, never serialized
// into the public catalogue payload. Keyed by detailPath -> season -> episode,
// with the episode key 0 meaning the season's first episode (what the detail
// page fetched) and "movie" for standalone films.
const signedByDetail = new Map();
const SIGNED_TTL_MS = 25 * 60_000;
function pruneSignedUrls() {
  const cutoff = Date.now() - SIGNED_TTL_MS;
  if (signedByDetail.size > 80) {
    for (const [detailPath, bySeason] of signedByDetail) {
      for (const [season, byEp] of bySeason) {
        for (const [ep, entry] of byEp) {
          if (entry.at < cutoff) byEp.delete(ep);
        }
        if (!byEp.size) bySeason.delete(season);
      }
      if (!bySeason.size) signedByDetail.delete(detailPath);
    }
    while (signedByDetail.size > 120) {
      const oldest = signedByDetail.keys().next().value;
      if (oldest === undefined) break;
      signedByDetail.delete(oldest);
    }
  }
}

// Shared guest-token cache for the direct BFF (module scope so both the
// catalog service and fetchSignedUrls reuse one token and one in-flight fetch).
const guestAuth = { token: "", at: 0, key: "", inflight: null, inflightKey: "" };
const GUEST_AUTH_TTL_MS = 20 * 60_000;

async function getGuestToken(base, siteOrigin, signal, { throwOnHttp = false } = {}) {
  const key = `${base}|${siteOrigin}`;
  if (guestAuth.key !== key) {
    guestAuth.key = key;
    guestAuth.token = "";
    guestAuth.at = 0;
    // Leave the old in-flight task alone; its completion guard below ignores it.
    guestAuth.inflight = null;
    guestAuth.inflightKey = "";
  }
  if (guestAuth.token && Date.now() - guestAuth.at <= GUEST_AUTH_TTL_MS) {
    return guestAuth.token;
  }
  if (guestAuth.inflight && guestAuth.inflightKey === key) {
    try {
      return await guestAuth.inflight;
    } catch (err) {
      if (throwOnHttp) throw err;
      return "";
    }
  }
  // The shared request must not be aborted by any single caller's signal: a
  // cancelled search would otherwise fail every other caller awaiting it.
  const task = (async () => {
    const cc = await fetch(`${base}/wefeed-h5api-bff/country-code`, {
      headers: { Accept: "application/json", Origin: siteOrigin, Referer: siteOrigin + "/" },
      signal: AbortSignal.timeout(4500),
    });
    if (!cc.ok) {
      await cc.body?.cancel().catch(() => {});
      throw Object.assign(
        Error(`Could not reach the catalogue service (HTTP ${cc.status}).`),
        { code: "CATALOG_OFFLINE" },
      );
    }
    const xUser = cc.headers.get("x-user");
    let token = "";
    if (xUser) {
      try {
        token = JSON.parse(xUser).token || "";
      } catch {
        token = xUser;
      }
    }
    await cc.arrayBuffer().catch(() => {});
    // Only commit if this task still belongs to the active key (a key switch or
    // a later refresh may have superseded it while the fetch was in flight).
    if (guestAuth.key === key && guestAuth.inflightKey === key) {
      guestAuth.token = token;
      guestAuth.at = Date.now();
    }
    return token;
  })();
  guestAuth.inflightKey = key;
  guestAuth.inflight = task.finally(() => {
    if (guestAuth.inflightKey === key) {
      guestAuth.inflight = null;
      guestAuth.inflightKey = "";
    }
  });
  if (signal?.aborted && throwOnHttp) {
    // Caller already cancelled: still let the shared fetch finish for others,
    // but honour this caller's abort for its own error path.
    signal.throwIfAborted();
  }
  try {
    // Wait on the shared promise, but let this caller's own abort cancel only
    // its wait (not the shared request).
    const wait = signal
      ? Promise.race([
          guestAuth.inflight,
          new Promise((_, reject) => {
            if (signal.aborted) reject(signal.reason || Object.assign(Error("Aborted"), { name: "AbortError" }));
            else signal.addEventListener("abort", () => reject(signal.reason || Object.assign(Error("Aborted"), { name: "AbortError" })), { once: true });
          }),
        ])
      : guestAuth.inflight;
    return await wait;
  } catch (err) {
    if (signal?.aborted) {
      if (throwOnHttp) throw err;
      return "";
    }
    if (throwOnHttp) throw err;
    return "";
  }
}

function rememberSignedUrls(detailPath, season, episode, downloads, captions) {
  if (!detailPath) return;
  const cleanDl = (downloads || [])
    .map((d) => ({
      resolution: Number(d.resolution) || 0,
      vipLocked: Boolean(d.vipLocked ?? d.vip_locked),
      format: String(d.format || "MP4"),
      url: typeof d.url === "string" ? d.url.trim() : "",
    }))
    .filter((d) => d.resolution > 0);
  const cleanCaps = (captions || [])
    .map((c) => ({
      lan: String(c.lan || "").trim(),
      lanName: String(c.lanName || c.lan || "").trim(),
      url: typeof c.url === "string" ? c.url.trim() : "",
    }))
    .filter((c) => c.lan && c.url);
  const entry = { at: Date.now(), downloads: cleanDl, captions: cleanCaps };
  // Refresh LRU position so a frequently updated title is never evicted as
  // the "oldest" entry.
  let bySeason = signedByDetail.get(detailPath);
  signedByDetail.delete(detailPath);
  if (!bySeason) {
    bySeason = new Map();
  }
  signedByDetail.set(detailPath, bySeason);
  let byEp = bySeason.get(season);
  if (!byEp) {
    byEp = new Map();
    bySeason.set(season, byEp);
  }
  // Never clobber a real episode slot with the season's default (key 0).
  const key = episode > 0 ? episode : 0;
  if (key === 0 && byEp.has(1)) {
    // keep both: key 0 stays available as fallback
  }
  byEp.set(key, entry);
  pruneSignedUrls();
}

export function lookupSignedUrls({
  detailPath,
  season = 0,
  episode = 1,
  isMovie = false,
  exact = false,
}) {
  const bySeason = signedByDetail.get(String(detailPath || ""));
  if (!bySeason) return null;
  const now = Date.now();
  const candidates = [];
  if (isMovie) {
    for (const ep of exact ? [0] : [0, 1]) {
      const e = bySeason.get(0)?.get(ep);
      if (e) candidates.push(e);
    }
  } else {
    const s = Number(season) || 0;
    const ep = Number(episode) || 1;
    if (exact) {
      // Only the requested episode's own slot — never the season default (0)
      // or another episode, since signed URLs are per-episode.
      const e = bySeason.get(s)?.get(ep);
      if (e) candidates.push(e);
    } else {
      for (const seKey of [s, 0]) {
        const map = bySeason.get(seKey);
        if (!map) continue;
        for (const epKey of [ep, 0]) {
          const e = map.get(epKey);
          if (e) candidates.push(e);
        }
      }
    }
  }
  for (const c of candidates) {
    if (now - c.at < SIGNED_TTL_MS) return c;
  }
  return null;
}

// Upgrade #1: fetch a specific episode's signed URLs on demand (and remember
// them) so multi-episode direct batches never borrow another episode's link.
export async function fetchSignedUrls({
  detailPath,
  subjectId,
  season = 0,
  episode = 1,
  signal = AbortSignal.timeout(6000),
}) {
  const hit = lookupSignedUrls({ detailPath, season, episode, isMovie: season === 0, exact: true });
  if (hit) return hit;
  if (!subjectId && !detailPath) return null;
  const base = globalThis.__episodeDeskApiBase || "https://h5-api.aoneroom.com";
  const siteOrigin = globalThis.__episodeDeskSiteOrigin || "https://videodownloader.site";
  const token = await getGuestToken(base, siteOrigin, signal).catch(() => "");
  const headers = {
    Accept: "application/json",
    Origin: siteOrigin,
    Referer: siteOrigin + "/",
    "x-request-lang": "en",
    "x-client-info": JSON.stringify({ timezone: "UTC" }),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  let resolvedId = String(subjectId || "").trim();
  if (!resolvedId && detailPath) {
    const dRes = await fetch(
      `${base}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
      { headers, signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]) },
    ).catch(() => null);
    if (dRes?.ok) {
      const dj = await dRes.json().catch(() => null);
      resolvedId = String(dj?.data?.subject?.subjectId || dj?.data?.subjectId || "");
    }
  }
  if (!resolvedId) return null;
  const params = new URLSearchParams({
    subjectId: resolvedId,
    se: String(season || 0),
    ep: String(episode || 0),
    detailPath: detailPath || "",
  });
  params.set("supportCodecs[h264]", "1");
  const dlRes = await fetch(
    `${base}/wefeed-h5api-bff/subject/download?${params.toString()}`,
    { headers, signal },
  ).catch(() => null);
  if (!dlRes?.ok) return null;
  const j = await dlRes.json().catch(() => null);
  const data = j?.data || j;
  if (!data) return null;
  rememberSignedUrls(detailPath, season, episode, data.downloads, data.captions);
  return lookupSignedUrls({ detailPath, season, episode, isMovie: season === 0, exact: true });
}

export function clearSignedUrls() {
  signedByDetail.clear();
}

export function encodeMovieSession({
  detailPath,
  subjectId,
  season = 0,
  type = "tv",
  title = "",
  query = "",
}) {
  return Buffer.from(
    JSON.stringify({
      d: String(detailPath || "").trim(),
      i: String(subjectId || "").trim(),
      s: Number(season) || 0,
      k: String(type || "tv"),
      t: String(title || "").trim(),
      q: String(query || "").trim(),
    }),
    "utf8",
  ).toString("base64url");
}

export function decodeMovieSession(token) {
  try {
    const raw = JSON.parse(Buffer.from(String(token || ""), "base64url").toString("utf8"));
    if (!raw || typeof raw !== "object" || (!raw.d && !raw.t)) return null;
    return {
      detailPath: String(raw.d || "").trim(),
      subjectId: String(raw.i || "").trim(),
      season: Number(raw.s) || 0,
      type: String(raw.k || "tv"),
      title: String(raw.t || "").trim(),
      query: String(raw.q || "").trim(),
    };
  } catch {
    return null;
  }
}

function formatSubjectType(subjectType) {
  const code = Number(subjectType);
  if (code === 1) return "Movie";
  if (code === 2) return "TV Series";
  if (code === 7) return "Short TV";
  if (code === 5) return "Education";
  if (code === 6) return "Music";
  return "Movie";
}

function parseSubtitleNames(csv) {
  if (!csv || typeof csv !== "string") return [];
  const seen = new Set();
  const list = [];
  for (const part of csv.split(",")) {
    const name = part.trim();
    if (!name) continue;
    const lan =
      SUBTITLE_LANG_CODES[name] ||
      name.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 6) ||
      `sub-${list.length + 1}`;
    if (seen.has(lan)) continue;
    seen.add(lan);
    list.push({ lan, lanName: name, size: null });
  }
  return list;
}

function formatBytesLabel(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1024).toFixed(1)} KB`;
}

function dedupeQualities(rawDownloads) {
  const byRes = new Map();
  for (const d of rawDownloads || []) {
    const resolution = Number(d.resolution) || 0;
    if (resolution <= 0) continue;
    const vipLocked = Boolean(d.vipLocked ?? d.vip_locked);
    const bytesNum = Number(d.size);
    const entry = {
      resolution,
      vipLocked,
      size: formatBytesLabel(d.size),
      bytes: Number.isFinite(bytesNum) && bytesNum > 0 ? bytesNum : null,
    };
    const prev = byRes.get(resolution);
    if (!prev || (prev.vipLocked && !entry.vipLocked) || (!prev.size && entry.size)) {
      byRes.set(resolution, entry);
    }
  }
  return [...byRes.values()].sort((a, b) => b.resolution - a.resolution);
}

// Computing the timezone through Intl costs hundreds of ms the first time in a
// Node process; cache it once so the direct BFF search stays <200ms.
const CLIENT_TIMEZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

export function createMoviesCatalogService({
  braveSession,
  site = "https://videodownloader.site/",
  cacheFile = null,
  dashboardOrigins,
}) {
  const homeCache = new Map();
  const searchCache = new Map();
  const itemCache = new Map();
  const suggestCache = new Map();
  const metaBySession = new Map();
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

  if (cacheFile) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
      const now = Date.now();
      for (const [k, entry] of Object.entries(parsed?.home || {})) {
        if (entry?.data && now - (entry.at || 0) < 24 * 3600_000) {
          homeCache.set(Number(k), { at: entry.at, data: entry.data, warm: true });
        }
      }
      for (const [k, entry] of Object.entries(parsed?.items || {})) {
        if (entry?.data && now - (entry.at || 0) < 48 * 3600_000) {
          itemCache.set(k, { at: entry.at, data: entry.data, warm: true });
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
        for (const [k, v] of [...homeCache.entries()].slice(-3)) {
          homeObj[k] = { at: v.at, data: v.data };
        }
        const itemsObj = {};
        for (const [k, v] of [...itemCache.entries()].slice(-24)) {
          itemsObj[k] = { at: v.at, data: v.data };
        }
        const tmp = `${cacheFile}.tmp`;
        await writeFile(tmp, JSON.stringify({ home: homeObj, items: itemsObj }), {
          mode: 0o600,
        });
        await rename(tmp, cacheFile);
      } catch {}
    }, 350);
    persistTimer.unref?.();
  }

  const siteOrigin = new URL(site).origin;
  const defaultApiBase =
    siteOrigin.startsWith("http://127.0.0.1") || siteOrigin.startsWith("http://localhost")
      ? siteOrigin
      : "https://h5-api.aoneroom.com";
  globalThis.__episodeDeskApiBase = defaultApiBase;
  globalThis.__episodeDeskSiteOrigin = siteOrigin;

  const withCatalog = (signal, opts, task) =>
    (braveSession.withCatalogTab || braveSession.withWorkTab)(signal, opts, task);

  // The direct BFF needs no browser at all. When it fails, the honest error is
  // the BFF's — not a "connect Brave" message produced by the CDP fallback.
  // This wrapper surfaces the real cause instead of letting the CDP path claim
  // the failure, which was showing "Connect Brave to browse" for plain outages.
  function rethrowHonest(err, directError, fallbackMessage) {
    if (!directError) throw err;
    if (err?.code !== "BRAVE_SESSION_UNAVAILABLE") throw err;
    const message = directError.message || fallbackMessage;
    throw Object.assign(Error(message), {
      code: "CATALOG_OFFLINE",
      cause: directError,
    });
  }

  async function getDirectBffHeaders(signal) {
    const token = await getGuestToken(defaultApiBase, siteOrigin, signal, {
      throwOnHttp: true,
    });
    const headers = {
      Accept: "application/json",
      Origin: siteOrigin,
      Referer: site,
      "x-request-lang": "en",
      "x-client-info": JSON.stringify({
        timezone: CLIENT_TIMEZONE,
      }),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }

  async function inspectPageState(page) {
    const title = await page.title().catch(() => "");
    const text = await page
      .locator("body")
      .innerText({ timeout: 1500 })
      .catch(() => "");
    if (isChallengeText(title, text)) {
      const err = Error(
        "Verification required in Brave. Complete the check in the VideoDownloader tab, then click Retry.",
      );
      err.code = "VERIFICATION_REQUIRED";
      throw err;
    }
  }

  async function dismissSitePopups(page) {
    await page
      .evaluate(() => {
        try {
          localStorage.setItem("omnisave_new_feature_extension_v122", "1");
        } catch {}
      })
      .catch(() => {});

    const gotIt = page
      .getByRole("button", { name: /^got it$/i })
      .filter({ visible: true })
      .first();
    if (await gotIt.count().catch(() => 0)) {
      await clickControl(gotIt).catch(() => {});
      await sleep(200);
    }

    const closeDownloadModal = page
      .locator(
        "[role='dialog'][aria-labelledby='download-modal-title'] #download-modal-title + button",
      )
      .filter({ visible: true })
      .first();
    if (await closeDownloadModal.count().catch(() => 0)) {
      await clickControl(closeDownloadModal).catch(() => {});
      await sleep(200);
    }
  }

  async function prepareSiteOnTab(page) {
    let onSite = false;
    try {
      const u = new URL(page.url());
      if (
        !dashboardOrigins?.has(u.origin) &&
        (u.origin === siteOrigin || /^(?:www\.)?videodownloader\.site$/i.test(u.hostname))
      ) {
        onSite = true;
      }
    } catch {}

    if (!onSite) {
      page.setDefaultTimeout(15000);
      await page.goto(site, { waitUntil: "domcontentloaded", timeout: 45000 });
      await sleep(900);
    }
    await inspectPageState(page);
    await dismissSitePopups(page);

    const tabToken = await page
      .evaluate(() => {
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            const v = localStorage.getItem(k || "") || "";
            if (/^eyJ[A-Za-z0-9_-]+\./.test(v)) return v;
            if (v.startsWith("{") && v.includes("token")) {
              const parsed = JSON.parse(v);
              if (typeof parsed.token === "string" && parsed.token) return parsed.token;
            }
          }
        } catch {}
        return "";
      })
      .catch(() => "");
    if (tabToken) {
      guestAuth.token = tabToken;
      guestAuth.at = Date.now();
      guestAuth.key = `${defaultApiBase}|${siteOrigin}`;
    }

    return page;
  }

  function mapRawSubjectItem(raw, origin, queryHint = "") {
    const subjectId = String(raw.subjectId || raw.id || "").trim();
    const detailPath = String(raw.detailPath || "").trim();
    const title = String(raw.title || "Untitled").trim();
    const season = Number(raw.season) || 0;
    const typeLabel = raw.typeLabel || formatSubjectType(raw.subjectType);
    const isMovie =
      Number(raw.subjectType) === 1 || /^movie$/i.test(String(raw.type || typeLabel));
    const releaseDate = raw.releaseDate ? String(raw.releaseDate) : null;
    const yearMatch = releaseDate && /^(\d{4})/.exec(releaseDate);
    const score = Number.parseFloat(String(raw.imdbRatingValue ?? raw.rating ?? ""));
    const coverUrl =
      typeof raw.poster === "string"
        ? raw.poster
        : raw.cover && typeof raw.cover.url === "string"
          ? raw.cover.url
          : null;
    const session = encodeMovieSession({
      detailPath,
      subjectId,
      season,
      type: isMovie ? "movie" : "tv",
      title,
      query: queryHint || title,
    });

    const mapped = {
      id: `${subjectId || detailPath}-${season}`,
      subjectId,
      detailPath,
      title,
      session,
      catalogueUrl: detailPath
        ? `${origin}/?q=${encodeURIComponent(queryHint || title)}`
        : origin,
      poster: resolveImageUrl(coverUrl, origin),
      type: typeLabel,
      isMovie,
      episodes: null,
      status: raw.genre
        ? String(raw.genre)
            .split(",")
            .slice(0, 2)
            .map((s) => s.trim())
            .join(" · ")
        : null,
      season: season > 0 ? `Season ${season}` : null,
      seasonNumber: season,
      year: yearMatch ? Number(yearMatch[1]) : null,
      score: Number.isFinite(score) && score > 0 ? score : null,
      synopsis: raw.description ? String(raw.description).trim() : null,
      genres: raw.genre
        ? String(raw.genre)
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean)
        : Array.isArray(raw.genres)
          ? raw.genres
          : [],
      subtitles: parseSubtitleNames(raw.subtitles),
      searchQuery: queryHint || title,
    };

    metaBySession.set(session, mapped);
    capCache(metaBySession, 120);
    return mapped;
  }

  function buildNormalizedSeries(raw, decoded, sessionToken, origin, knownMeta) {
    const subj = raw?.subject || {};
    const title =
      knownMeta?.title || String(subj.title || decoded.title || "Untitled").trim();
    const isMovie =
      raw.seasons.length === 0 &&
      (decoded.type === "movie" || Number(subj.subjectType) === 1);

    const subtitles = [];
    const seenLangs = new Set();
    for (const cap of raw.captions || []) {
      const lan = String(cap.lan || "").trim();
      const lanName = String(cap.lanName || cap.lan || "").trim();
      if (!lan || seenLangs.has(lan)) continue;
      seenLangs.add(lan);
      subtitles.push({
        lan,
        lanName: lanName || lan,
        size: formatBytesLabel(cap.size),
      });
    }
    if (!subtitles.length && subj.subtitles) {
      for (const fallbackSub of parseSubtitleNames(subj.subtitles)) {
        if (!seenLangs.has(fallbackSub.lan)) {
          seenLangs.add(fallbackSub.lan);
          subtitles.push(fallbackSub);
        }
      }
    }

    const qualities = dedupeQualities(raw.downloads);

    const seasonsList = isMovie
      ? []
      : raw.seasons.length > 0
        ? raw.seasons
        : [{ season: Math.max(1, decoded.season || 1), episodes: [1] }];

    const activeSeason = isMovie
      ? 0
      : seasonsList.find((s) => s.season === raw.activeSeason)?.season ||
        seasonsList[0]?.season ||
        1;

    const activeEpisodeNums = isMovie
      ? [1]
      : seasonsList.find((s) => s.season === activeSeason)?.episodes || [1];

    const releaseDate = String(subj.releaseDate || "");
    const yearMatch = /^(\d{4})/.exec(releaseDate);
    const scoreVal = Number.parseFloat(
      String(subj.imdbRatingValue || knownMeta?.score || ""),
    );
    const posterUrl = knownMeta?.poster || resolveImageUrl(subj.cover?.url, origin);

    return {
      provider: "movies",
      session: sessionToken,
      subjectId: raw.resolvedSubjectId || decoded.subjectId,
      detailPath: decoded.detailPath,
      searchQuery: decoded.query || title,
      catalogueUrl: `${origin}/?q=${encodeURIComponent(decoded.query || title)}`,
      title,
      japanese: null,
      synopsis: String(subj.description || knownMeta?.synopsis || "").trim() || null,
      poster: posterUrl,
      cover: posterUrl,
      type: isMovie ? "Movie" : formatSubjectType(subj.subjectType || 2),
      isMovie,
      status: subj.countryName || null,
      season: activeSeason > 0 ? `Season ${activeSeason}` : null,
      activeSeason,
      seasons: seasonsList,
      year: yearMatch ? Number(yearMatch[1]) : knownMeta?.year || null,
      studio: Number.isFinite(scoreVal) && scoreVal > 0 ? `IMDb ${scoreVal}` : null,
      score: Number.isFinite(scoreVal) && scoreVal > 0 ? scoreVal : null,
      genres: subj.genre
        ? String(subj.genre)
            .split(",")
            .map((g) => g.trim())
            .filter(Boolean)
        : knownMeta?.genres || [],
      subtitles,
      qualities,
      episodes: activeEpisodeNums.map((num) => ({
        number: num,
        snapshot: null,
        duration: null,
        hasDub: false,
        playUrl: null,
        createdAt: null,
      })),
    };
  }

  function parseDetailAndSeasons(detailData, fallbackSubjectId, requestedSeason) {
    const subject =
      detailData?.subject || (detailData?.subjectId ? detailData : null);
    const resolvedSubjectId = String(
      subject?.subjectId || fallbackSubjectId || "",
    ).trim();

    const seasonMap = new Map();
    const resourceSeasons = detailData?.resource?.seasons;
    if (Array.isArray(resourceSeasons)) {
      resourceSeasons.forEach((sObj, idx) => {
        const se = Number(sObj.se ?? sObj.season ?? sObj.seasonNum ?? idx + 1);
        const maxEp = Number(sObj.maxEp ?? 0);
        const allEp = typeof sObj.allEp === "string" ? sObj.allEp.trim() : "";
        let eps = [];
        if (allEp) {
          eps = allEp
            .split(",")
            .map((x) => Number.parseInt(x.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0);
        } else if (maxEp > 0) {
          eps = Array.from({ length: maxEp }, (_, i) => i + 1);
        }
        if (eps.length > 0) {
          seasonMap.set(
            se,
            eps.sort((a, b) => a - b),
          );
        }
      });
    }

    const seasons = [...seasonMap.keys()].sort((a, b) => a - b);
    const isSeries = seasons.length > 0 || Number(subject?.subjectType) === 2;
    const activeSeason =
      requestedSeason > 0 && seasonMap.has(requestedSeason)
        ? requestedSeason
        : seasons[0] || 0;
    const firstEp = isSeries ? seasonMap.get(activeSeason)?.[0] || 1 : 0;

    return {
      subject,
      resolvedSubjectId,
      seasonMap,
      seasons,
      isSeries,
      activeSeason,
      firstEp,
    };
  }

  async function runSiteSearchOnPage(page, term, pageNum = 1) {
    const origin = new URL(page.url()).origin;
    const apiBase =
      origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost")
        ? origin
        : "https://h5-api.aoneroom.com";

    let capturedPayload = null;
    const onResponse = async (res) => {
      try {
        if (
          res.url().includes("/wefeed-h5api-bff/subject/search") &&
          !res.url().includes("search-suggest") &&
          res.status() === 200
        ) {
          const j = await res.json().catch(() => null);
          if (j && (j.data || Array.isArray(j.items))) {
            capturedPayload = j.data || j;
          }
        }
      } catch {}
    };

    page.on("response", onResponse);
    try {
      if (pageNum === 1) {
        const input = page
          .locator(
            'input.input-shell, input[placeholder*="Search" i], input[type="search"], input[type="text"]',
          )
          .filter({ visible: true })
          .first();
        if (await input.count()) {
          await input.evaluateAll(([el], val) => {
            if (!el) return;
            el.focus();
            const setter = Object.getOwnPropertyDescriptor(
              window.HTMLInputElement.prototype,
              "value",
            )?.set;
            if (setter) setter.call(el, val);
            else el.value = val;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
          }, term);
          const submitBtn = page
            .getByRole("button", { name: /^search$/i })
            .filter({ visible: true })
            .first();
          if (await submitBtn.count()) {
            await clickControl(submitBtn);
          } else {
            await input.evaluateAll(([el]) => {
              el?.form?.requestSubmit?.();
            });
          }

          const deadline = Date.now() + 6500;
          while (!capturedPayload && Date.now() < deadline) {
            await sleep(180);
          }
        }
      }

      if (!capturedPayload) {
        capturedPayload = await page.evaluate(
          async ({ base, q, p }) => {
            const findBearer = () => {
              try {
                for (let i = 0; i < localStorage.length; i++) {
                  const k = localStorage.key(i);
                  const v = localStorage.getItem(k || "") || "";
                  if (/^eyJ[A-Za-z0-9_-]+\./.test(v)) return v;
                  if (v.startsWith("{") && v.includes("token")) {
                    const parsed = JSON.parse(v);
                    if (typeof parsed.token === "string" && parsed.token) return parsed.token;
                  }
                }
              } catch {}
              return "";
            };

            let token = findBearer();
            if (!token) {
              try {
                const cc = await fetch(`${base}/wefeed-h5api-bff/country-code`, {
                  credentials: "include",
                });
                const xUser = cc.headers.get("x-user");
                if (xUser) {
                  try {
                    const parsed = JSON.parse(xUser);
                    token = parsed.token || "";
                  } catch {
                    token = xUser;
                  }
                }
              } catch {}
            }

            const headers = {
              "Content-Type": "application/json",
              Accept: "application/json",
              "x-request-lang": "en",
              "x-client-info": JSON.stringify({
                timezone: CLIENT_TIMEZONE,
              }),
            };
            if (token) headers.Authorization = `Bearer ${token}`;

            const res = await fetch(`${base}/wefeed-h5api-bff/subject/search`, {
              method: "POST",
              headers,
              credentials: "include",
              body: JSON.stringify({
                keyword: q,
                page: p,
                perPage: 20,
                subjectType: 0,
              }),
            });
            if (!res.ok) return null;
            const json = await res.json().catch(() => null);
            return json?.data || json;
          },
          { base: apiBase, q: term, p: pageNum },
        );
      }

      if (!capturedPayload || !Array.isArray(capturedPayload.items)) {
        const domCards = await page.evaluate(() => {
          const out = [];
          const headings = [...document.querySelectorAll("main h3, section h3")];
          for (const h3 of headings) {
            const title = (h3.textContent || "").trim();
            if (!title) continue;
            const card =
              h3.closest(".group\\/card, article, [data-movie-card]") ||
              h3.parentElement?.parentElement?.parentElement;
            if (!card) continue;
            const img = card.querySelector("img");
            const badge = card.querySelector(".uppercase")?.textContent?.trim() || "TV Series";
            const slug =
              card.getAttribute("data-detail-path") ||
              title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            const subjectId = card.getAttribute("data-subject-id") || slug;
            out.push({
              subjectId,
              detailPath: slug,
              subjectType: /movie/i.test(badge) ? 1 : 2,
              title,
              poster: img?.getAttribute("src") || null,
            });
          }
          return out;
        });
        if (domCards.length) {
          capturedPayload = {
            items: domCards,
            pager: { page: 1, hasMore: false, totalCount: domCards.length },
          };
        }
      }

      return capturedPayload;
    } finally {
      page.off("response", onResponse);
    }
  }

  async function getHome(
    pageNum = 1,
    { signal = AbortSignal.timeout(30000), force = false } = {},
  ) {
    const p = Math.max(1, Math.trunc(Number(pageNum) || 1));
    const cached = !force && homeCache.get(p);
    if (cached) {
      const age = Date.now() - cached.at;
      if (!cached.warm && age < 5 * 60_000) return cached.data;
      if (cached.warm) {
        cached.warm = false;
        if (age > 60_000) {
          void getHome(p, { force: true }).catch(() => {});
        }
        return cached.data;
      }
    }

    // Fast-path (<200ms): direct BFF guest-token read WITHOUT requiring Brave CDP first!
    // This completely prevents "Connect Brave / Retry connection" prompts when switching to Movies & Series.
    let directError = null;
    try {
      const headers = await getDirectBffHeaders(signal);
      const res = await fetch(`${defaultApiBase}/wefeed-h5api-bff/subject/everyone-search`, {
        headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      if (res.ok) {
        const j = await res.json();
        const data = j?.data || j || {};
        const groups = Array.isArray(data.hot) ? data.hot : [];
        const merged = [];
        const seen = new Set();
        for (const g of groups) {
          for (const item of g.items || []) {
            const key = `${item.subjectId}-${item.season || 0}`;
            if (!seen.has(key) && item.title) {
              seen.add(key);
              merged.push(item);
            }
          }
        }
        if (merged.length > 0) {
          const items = merged.map((row) => mapRawSubjectItem(row, siteOrigin, row.title));
          const result = { page: 1, lastPage: 1, total: items.length, items };
          homeCache.set(p, { at: Date.now(), data: result, warm: false });
          capCache(homeCache, 24);
          schedulePersistCache();
          return result;
        }
      } else {
        directError = Object.assign(
          Error(`The catalogue service is unavailable (HTTP ${res.status}).`),
          { code: "CATALOG_OFFLINE" },
        );
      }
    } catch (err) {
      directError = err;
    }

    try {
      return await withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = !force && homeCache.get(p);
      if (recheck && !recheck.warm && Date.now() - recheck.at < 5 * 60_000) {
        return recheck.data;
      }

      const page = await prepareSiteOnTab(sharedPage);
      const origin = new URL(page.url()).origin;
      const apiBase =
        origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost")
          ? origin
          : "https://h5-api.aoneroom.com";

      const hotItems = await page.evaluate(async (base) => {
        try {
          let token = "";
          const cc = await fetch(`${base}/wefeed-h5api-bff/country-code`, {
            credentials: "include",
          }).catch(() => null);
          const xUser = cc?.headers?.get("x-user");
          if (xUser) {
            try {
              token = JSON.parse(xUser).token || "";
            } catch {
              token = xUser;
            }
          }
          const headers = {
            Accept: "application/json",
            "x-request-lang": "en",
            "x-client-info": JSON.stringify({
              timezone: CLIENT_TIMEZONE,
            }),
          };
          if (token) headers.Authorization = `Bearer ${token}`;
          const res = await fetch(`${base}/wefeed-h5api-bff/subject/everyone-search`, {
            headers,
            credentials: "include",
          });
          if (!res.ok) return [];
          const j = await res.json();
          const data = j?.data || j || {};
          const groups = Array.isArray(data.hot) ? data.hot : [];
          const merged = [];
          const seen = new Set();
          for (const g of groups) {
            for (const item of g.items || []) {
              const key = `${item.subjectId}-${item.season || 0}`;
              if (!seen.has(key) && item.title) {
                seen.add(key);
                merged.push(item);
              }
            }
          }
          return merged;
        } catch {
          return [];
        }
      }, apiBase);

      let rawList = hotItems;
      if (!rawList.length) {
        const fallbackPayload = await runSiteSearchOnPage(page, "2026", 1);
        rawList = fallbackPayload?.items || [];
      }

      const items = rawList.map((row) => mapRawSubjectItem(row, origin, row.title));
      const result = {
        page: 1,
        lastPage: 1,
        total: items.length,
        items,
      };
      homeCache.set(p, { at: Date.now(), data: result, warm: false });
      capCache(homeCache, 24);
      schedulePersistCache();
      return result;
      });
    } catch (err) {
      rethrowHonest(err, directError, "Could not load movies and series.");
    }
  }

  async function search(
    query,
    { page: pageNum = 1, signal = AbortSignal.timeout(30000), force = false } = {},
  ) {
    let q = String(query || "").trim();
    if (/^https?:\/\//i.test(q)) {
      try {
        const u = new URL(q);
        q =
          u.searchParams.get("q") ||
          u.searchParams.get("keyword") ||
          u.pathname.replace(/^\/+|\/+$/g, "").replace(/-/g, " ") ||
          q;
      } catch {}
    }

    const p = Math.max(1, Math.trunc(Number(pageNum) || 1));
    if (!q) return { items: [], page: 1, hasMore: false, totalCount: 0 };
    const cacheKey = `${q.toLowerCase()}::p${p}`;
    const cached = !force && searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 5 * 60_000) return cached.data;

    // Fast-path (<200ms): direct BFF search without touching Brave CDP
    let directError = null;
    try {
      const headers = await getDirectBffHeaders(signal);
      const res = await fetch(`${defaultApiBase}/wefeed-h5api-bff/subject/search`, {
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          keyword: q,
          page: p,
          perPage: 20,
          subjectType: 0,
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
      });
      if (res.ok) {
        const json = await res.json();
        const payload = json?.data || json;
        if (payload && Array.isArray(payload.items)) {
          const items = payload.items
            .filter((r) => r && r.title && (r.detailPath || r.subjectId))
            .map((r) => mapRawSubjectItem(r, siteOrigin, q));
          const pager = payload.pager || {};
          const totalCount = Number(pager.totalCount) || items.length;
          const hasMore =
            typeof pager.hasMore === "boolean"
              ? pager.hasMore
              : items.length >= 20 && p * 20 < totalCount;
          const result = { items, page: p, hasMore, totalCount };
          searchCache.set(cacheKey, { at: Date.now(), data: result });
          capCache(searchCache, 80, 5 * 60_000);
          return result;
        }
      } else {
        directError = Object.assign(
          Error(`Search is unavailable right now (HTTP ${res.status}).`),
          { code: "CATALOG_OFFLINE" },
        );
      }
    } catch (err) {
      directError = err;
    }

    try {
      return await withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = !force && searchCache.get(cacheKey);
      if (recheck && Date.now() - recheck.at < 5 * 60_000) return recheck.data;

      const page = await prepareSiteOnTab(sharedPage);
      const origin = new URL(page.url()).origin;
      const payload = await runSiteSearchOnPage(page, q, p);
      const rawItems = Array.isArray(payload?.items) ? payload.items : [];
      const items = rawItems
        .filter((r) => r && r.title && (r.detailPath || r.subjectId))
        .map((r) => mapRawSubjectItem(r, origin, q));
      const pager = payload?.pager || {};
      const totalCount = Number(pager.totalCount) || items.length;
      const hasMore =
        typeof pager.hasMore === "boolean"
          ? pager.hasMore
          : items.length >= 20 && p * 20 < totalCount;

      const result = { items, page: p, hasMore, totalCount };
      searchCache.set(cacheKey, { at: Date.now(), data: result });
          capCache(searchCache, 80, 5 * 60_000);
      return result;
      });
    } catch (err) {
      rethrowHonest(err, directError, "Could not search movies and series.");
    }
  }

  // Upgrade #79: <80ms Instant Typeahead Suggestions
  async function suggest(query, { signal = AbortSignal.timeout(3500) } = {}) {
    const q = String(query || "").trim();
    if (q.length < 2) return { items: [] };
    const key = q.toLowerCase();
    const cached = suggestCache.get(key);
    if (cached && Date.now() - cached.at < 3 * 60_000) return cached.data;

    try {
      const headers = await getDirectBffHeaders(signal);
      const sugRes = await fetch(
        `${defaultApiBase}/wefeed-h5api-bff/subject/search-suggest`,
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: q, perPage: 8 }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
        },
      );
      if (sugRes.ok) {
        const sj = await sugRes.json().catch(() => null);
        const list = sj?.data?.items || sj?.items || [];
        if (Array.isArray(list) && list.length > 0) {
          const items = list
            .map((entry) => String(entry?.word || entry?.title || entry?.keyword || "").trim())
            .filter(Boolean)
            .slice(0, 7);
          if (items.length > 0) {
            const out = { items: [...new Set(items)] };
            suggestCache.set(key, { at: Date.now(), data: out });
            capCache(suggestCache, 120, 3 * 60_000);
            return out;
          }
        }
      }

      // Fallback: pull top 6 distinct titles from fast BFF search
      const searchRes = await search(q, { page: 1, signal });
      const titles = [
        ...new Set((searchRes.items || []).map((i) => i.title).filter(Boolean)),
      ].slice(0, 6);
      const out = { items: titles };
      suggestCache.set(key, { at: Date.now(), data: out });
            capCache(suggestCache, 120, 3 * 60_000);
      return out;
    } catch {
      return { items: [] };
    }
  }

  // Upgrade #6: Supports optional `season` override so switching season tabs refreshes sizes & subtitles!
  async function getSeries(
    sessionToken,
    { season: seasonOverride = 0, signal = AbortSignal.timeout(40000), force = false } = {},
  ) {
    const decoded = decodeMovieSession(sessionToken);
    if (!decoded) {
      throw Error("Invalid movie or series identifier.");
    }
    const targetSeason =
      Number(seasonOverride) > 0 ? Number(seasonOverride) : decoded.season;
    const cacheKey = `${decoded.detailPath}:${targetSeason}:${decoded.subjectId}`;
    const cached = !force && itemCache.get(cacheKey);
    if (cached) {
      const age = Date.now() - cached.at;
      if (!cached.warm && age < 10 * 60_000) return cached.data;
      if (cached.warm) {
        cached.warm = false;
        if (age > 5 * 60_000) {
          void getSeries(sessionToken, { season: targetSeason, force: true }).catch(
            () => {},
          );
        }
        return cached.data;
      }
    }

    const knownMeta = metaBySession.get(sessionToken) || null;

    // Fast-path (<200ms): direct BFF detail + download metadata fetch without Brave CDP
    let directError = null;
    try {
      const headers = await getDirectBffHeaders(signal);
      let detailData = null;
      if (decoded.detailPath) {
        const dRes = await fetch(
          `${defaultApiBase}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(decoded.detailPath)}`,
          {
            headers,
            signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
          },
        );
        if (dRes.ok) {
          const j = await dRes.json();
          detailData = j?.data || j;
        } else {
          directError = Object.assign(
            Error(`Could not open this title (HTTP ${dRes.status}).`),
            { code: "CATALOG_OFFLINE" },
          );
        }
      }

      if (detailData || decoded.subjectId) {
        const parsed = parseDetailAndSeasons(
          detailData,
          decoded.subjectId,
          targetSeason,
        );
        let dlData = null;
        if (parsed.resolvedSubjectId) {
          const params = new URLSearchParams({
            subjectId: parsed.resolvedSubjectId,
            se: String(parsed.isSeries ? parsed.activeSeason : 0),
            ep: String(parsed.isSeries ? parsed.firstEp : 0),
            detailPath: decoded.detailPath || "",
          });
          params.set("supportCodecs[h264]", "1");
          const dlRes = await fetch(
            `${defaultApiBase}/wefeed-h5api-bff/subject/download?${params.toString()}`,
            {
              headers,
              signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
            },
          );
          if (dlRes.ok) {
            const j = await dlRes.json();
            dlData = j?.data || j;
            rememberSignedUrls(
              decoded.detailPath,
              parsed.isSeries ? parsed.activeSeason : 0,
              parsed.isSeries ? parsed.firstEp : 0,
              dlData?.downloads,
              dlData?.captions,
            );
          }
        }

        if (parsed.subject || dlData) {
          const normalized = buildNormalizedSeries(
            {
              subject: parsed.subject,
              resolvedSubjectId: parsed.resolvedSubjectId,
              seasons: parsed.seasons.map((se) => ({
                season: se,
                episodes: parsed.seasonMap.get(se) || [],
              })),
              activeSeason: parsed.activeSeason,
              downloads: Array.isArray(dlData?.downloads) ? dlData.downloads : [],
              captions: Array.isArray(dlData?.captions) ? dlData.captions : [],
            },
            { ...decoded, season: targetSeason },
            sessionToken,
            siteOrigin,
            knownMeta,
          );
          itemCache.set(cacheKey, { at: Date.now(), data: normalized, warm: false });
          capCache(itemCache, 48);
          schedulePersistCache();
          return normalized;
        }
      }
    } catch (err) {
      directError = err;
    }

    try {
      return await withCatalog(signal, { dashboardOrigins }, async (sharedPage) => {
      const recheck = !force && itemCache.get(cacheKey);
      if (recheck && !recheck.warm && Date.now() - recheck.at < 10 * 60_000) {
        return recheck.data;
      }

      const page = await prepareSiteOnTab(sharedPage);
      const origin = new URL(page.url()).origin;
      const apiBase =
        origin.startsWith("http://127.0.0.1") || origin.startsWith("http://localhost")
          ? origin
          : "https://h5-api.aoneroom.com";

      const raw = await page.evaluate(
        async ({ base, detailPath, subjectId, requestedSeason }) => {
          let token = "";
          try {
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              const v = localStorage.getItem(k || "") || "";
              if (/^eyJ[A-Za-z0-9_-]+\./.test(v)) {
                token = v;
                break;
              }
              if (v.startsWith("{") && v.includes("token")) {
                const parsed = JSON.parse(v);
                if (typeof parsed.token === "string" && parsed.token) {
                  token = parsed.token;
                  break;
                }
              }
            }
          } catch {}

          if (!token) {
            const cc = await fetch(`${base}/wefeed-h5api-bff/country-code`, {
              credentials: "include",
            }).catch(() => null);
            const xUser = cc?.headers?.get("x-user");
            if (xUser) {
              try {
                token = JSON.parse(xUser).token || "";
              } catch {
                token = xUser;
              }
            }
          }

          const headers = {
            Accept: "application/json",
            "x-request-lang": "en",
            "x-client-info": JSON.stringify({
              timezone: CLIENT_TIMEZONE,
            }),
          };
          if (token) headers.Authorization = `Bearer ${token}`;

          let detailData = null;
          if (detailPath) {
            const dRes = await fetch(
              `${base}/wefeed-h5api-bff/detail?detailPath=${encodeURIComponent(detailPath)}`,
              { headers, credentials: "include" },
            ).catch(() => null);
            if (dRes?.ok) {
              const j = await dRes.json().catch(() => null);
              detailData = j?.data || j;
            }
          }

          const subject =
            detailData?.subject || (detailData?.subjectId ? detailData : null);
          const resolvedSubjectId = String(subject?.subjectId || subjectId || "").trim();

          const seasonMap = new Map();
          const resourceSeasons = detailData?.resource?.seasons;
          if (Array.isArray(resourceSeasons)) {
            resourceSeasons.forEach((sObj, idx) => {
              const se = Number(sObj.se ?? sObj.season ?? sObj.seasonNum ?? idx + 1);
              const maxEp = Number(sObj.maxEp ?? 0);
              const allEp = typeof sObj.allEp === "string" ? sObj.allEp.trim() : "";
              let eps = [];
              if (allEp) {
                eps = allEp
                  .split(",")
                  .map((x) => Number.parseInt(x.trim(), 10))
                  .filter((n) => Number.isFinite(n) && n > 0);
              } else if (maxEp > 0) {
                eps = Array.from({ length: maxEp }, (_, i) => i + 1);
              }
              if (eps.length > 0) {
                seasonMap.set(
                  se,
                  eps.sort((a, b) => a - b),
                );
              }
            });
          }

          const seasons = [...seasonMap.keys()].sort((a, b) => a - b);
          const isSeries = seasons.length > 0 || Number(subject?.subjectType) === 2;
          const activeSeason =
            requestedSeason > 0 && seasonMap.has(requestedSeason)
              ? requestedSeason
              : seasons[0] || 0;
          const firstEp = isSeries ? seasonMap.get(activeSeason)?.[0] || 1 : 0;

          let dlData = null;
          if (resolvedSubjectId) {
            const params = new URLSearchParams({
              subjectId: resolvedSubjectId,
              se: String(isSeries ? activeSeason : 0),
              ep: String(isSeries ? firstEp : 0),
              detailPath: detailPath || "",
            });
            params.set("supportCodecs[h264]", "1");
            const dlRes = await fetch(
              `${base}/wefeed-h5api-bff/subject/download?${params.toString()}`,
              { headers, credentials: "include" },
            ).catch(() => null);
            if (dlRes?.ok) {
              const j = await dlRes.json().catch(() => null);
              dlData = j?.data || j;
            }
          }

          return {
            subject,
            resolvedSubjectId,
            isSeries,
            firstEp,
            seasons: seasons.map((se) => ({
              season: se,
              episodes: seasonMap.get(se) || [],
            })),
            activeSeason,
            downloads: Array.isArray(dlData?.downloads) ? dlData.downloads : [],
            captions: Array.isArray(dlData?.captions) ? dlData.captions : [],
          };
        },
        {
          base: apiBase,
          detailPath: decoded.detailPath,
          subjectId: decoded.subjectId,
          requestedSeason: targetSeason,
        },
      );

      rememberSignedUrls(
        decoded.detailPath,
        raw.isSeries ? raw.activeSeason : 0,
        raw.isSeries ? raw.firstEp || 1 : 0,
        raw.downloads,
        raw.captions,
      );
      const normalized = buildNormalizedSeries(
        raw,
        { ...decoded, season: targetSeason },
        sessionToken,
        origin,
        knownMeta,
      );
      itemCache.set(cacheKey, { at: Date.now(), data: normalized, warm: false });
          capCache(itemCache, 48);
      schedulePersistCache();
      return normalized;
      });
    } catch (err) {
      rethrowHonest(err, directError, "Could not open this title.");
    }
  }

  // Upgrade #14: poster fallback through the authenticated VideoDownloader tab.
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

  async function close() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
  }

  return {
    getHome,
    search,
    suggest,
    getSeries,
    fetchImageThroughTab,
    close,
  };
}
