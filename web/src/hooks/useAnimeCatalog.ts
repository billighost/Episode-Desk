import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CatalogIssue,
  HomeFeedResponse,
  ReleaseItem,
  SearchAnimeItem,
  SeriesDetail,
} from "../types/anime";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

// Small client-side caches so paging back, reopening a series or re-typing a
// recent query is instant without another round trip to the server.
const HOME_TTL_MS = 60_000;
const SEARCH_TTL_MS = 45_000;
const SERIES_TTL_MS = 120_000;
const homeCache = new Map<string, { at: number; data: HomeFeedResponse }>();
const searchCache = new Map<string, { at: number; data: SearchAnimeItem[] }>();
const seriesCache = new Map<string, { at: number; data: SeriesDetail }>();

function cacheSet<T>(map: Map<string, { at: number; data: T }>, key: string, data: T, max = 40) {
  // Delete first so an updated entry moves to the most-recent position and the
  // eviction below always trims a genuinely older key.
  map.delete(key);
  map.set(key, { at: Date.now(), data });
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function useAnimeCatalog(enabled = true, searchEnabled = true) {
  const [page, setPage] = useState<number>(1);
  const [lastPage, setLastPage] = useState<number>(1);
  const [releases, setReleases] = useState<ReleaseItem[]>([]);
  const [loadingHome, setLoadingHome] = useState<boolean>(true);
  const [homeIssue, setHomeIssue] = useState<CatalogIssue | null>(null);

  const [query, setQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<SearchAnimeItem[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [searchIssue, setSearchIssue] = useState<CatalogIssue | null>(null);

  const [activeSeries, setActiveSeries] = useState<SeriesDetail | null>(null);
  const [loadingSeries, setLoadingSeries] = useState<boolean>(false);
  const [seriesIssue, setSeriesIssue] = useState<CatalogIssue | null>(null);
  const [activeSessionSlug, setActiveSessionSlug] = useState<string | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const seriesAbortRef = useRef<AbortController | null>(null);
  const homeAbortRef = useRef<AbortController | null>(null);
  const homeSeqRef = useRef(0);
  const autoRetriesRef = useRef(0);
  const [searchRefreshTick, setSearchRefreshTick] = useState(0);

  // Mirrors homeIssue so callbacks can read it without stale closures.
  const issueRef = useRef<CatalogIssue | null>(null);
  useEffect(() => {
    issueRef.current = homeIssue;
  }, [homeIssue]);

  const loadHome = useCallback(async (targetPage: number, force = false) => {
    const cacheKey = `${targetPage}|${DASHBOARD_TAB_ID}`;
    if (!force) {
      const cached = homeCache.get(cacheKey);
      if (cached && Date.now() - cached.at < HOME_TTL_MS) {
        homeAbortRef.current?.abort();
        homeSeqRef.current += 1;
        setReleases(cached.data.items || []);
        autoRetriesRef.current = 0;
        setPage(cached.data.page || targetPage);
        setLastPage(cached.data.lastPage || 1);
        setHomeIssue(null);
        setLoadingHome(false);
        return;
      }
    }
    homeAbortRef.current?.abort();
    const controller = new AbortController();
    homeAbortRef.current = controller;
    const seq = ++homeSeqRef.current;
    setLoadingHome(true);
    setHomeIssue(null);
    try {
      const params = new URLSearchParams({
        page: String(targetPage),
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/catalog/home?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as HomeFeedResponse & {
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted || seq !== homeSeqRef.current) return;
      if (!res.ok) {
        setHomeIssue({
          message: data.error || "Could not load releases.",
          code: data.code || "CATALOG_ERROR",
        });
        return;
      }
      cacheSet(homeCache, cacheKey, data, 12);
      setReleases(data.items || []);
      autoRetriesRef.current = 0;
      setPage(data.page || targetPage);
      setLastPage(data.lastPage || 1);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (seq !== homeSeqRef.current) return;
      setHomeIssue({
        message: "Server connection interrupted.",
        code: "OFFLINE",
      });
    } finally {
      if (seq === homeSeqRef.current) setLoadingHome(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void loadHome(page);
  }, [enabled, loadHome, page]);

  // A transient outage must self-heal instead of latching the panel forever.
  // Bounded to two background retries; the panel's Retry button covers the rest.
  useEffect(() => {
    if (!enabled || !homeIssue || loadingHome) return;
    if (autoRetriesRef.current >= 2) return;
    const targetPage = page;
    const delayMs = 1800 * (autoRetriesRef.current + 1);
    const timer = window.setTimeout(() => {
      autoRetriesRef.current += 1;
      void loadHome(targetPage, false);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [enabled, homeIssue, loadHome, loadingHome, page]);

  // Debounced live search (skipped while the unified "All" scope owns it).
  useEffect(() => {
    const trimmed = query.trim();
    searchAbortRef.current?.abort();
    setSearchIssue(null);

    if (!enabled || !searchEnabled || !trimmed) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    const cacheKey = `${trimmed.toLowerCase()}|${searchRefreshTick}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_TTL_MS) {
      setSearchResults(cached.data);
      setSearching(false);
      return;
    }

    setSearching(true);
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: trimmed,
          tab: DASHBOARD_TAB_ID,
        });
        const res = await fetch(`/api/catalog/search?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json()) as {
          items?: SearchAnimeItem[];
          error?: string;
          code?: string;
        };
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setSearchIssue({
            message: data.error || "Search unavailable.",
            code: data.code || "SEARCH_ERROR",
          });
          setSearchResults([]);
          return;
        }
        const items = data.items || [];
        cacheSet(searchCache, cacheKey, items, 30);
        setSearchResults(items);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setSearchIssue({
          message: "Could not complete search.",
          code: "SEARCH_ERROR",
        });
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, searchEnabled, query, searchRefreshTick]);

  const openSeries = useCallback(async (sessionSlug: string, force = false) => {
    if (!sessionSlug) return;
    seriesAbortRef.current?.abort();
    if (!force) {
      const cached = seriesCache.get(sessionSlug);
      if (cached && Date.now() - cached.at < SERIES_TTL_MS) {
        setActiveSessionSlug(sessionSlug);
        setActiveSeries(cached.data);
        setLoadingSeries(false);
        setSeriesIssue(null);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
    }
    const controller = new AbortController();
    seriesAbortRef.current = controller;

    setActiveSessionSlug(sessionSlug);
    setLoadingSeries(true);
    setSeriesIssue(null);
    window.scrollTo({ top: 0, behavior: "smooth" });

    try {
      const params = new URLSearchParams({
        session: sessionSlug,
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/catalog/anime?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as SeriesDetail & {
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setSeriesIssue({
          message: data.error || "Could not open this anime.",
          code: data.code || "SERIES_ERROR",
        });
        return;
      }
      cacheSet(seriesCache, sessionSlug, data, 24);
      setActiveSeries(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setSeriesIssue({
        message: "Could not load episode list.",
        code: "SERIES_ERROR",
      });
    } finally {
      if (!controller.signal.aborted) {
        setLoadingSeries(false);
      }
    }
  }, []);

  const closeSeries = useCallback(() => {
    seriesAbortRef.current?.abort();
    setActiveSessionSlug(null);
    setActiveSeries(null);
    setSeriesIssue(null);
  }, []);

  const goToPage = useCallback((nextPage: number) => {
    setPage(Math.max(1, nextPage));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const refreshCurrent = useCallback(() => {
    if (activeSessionSlug) {
      void openSeries(activeSessionSlug, true);
    } else {
      void loadHome(page, true);
    }
  }, [activeSessionSlug, loadHome, openSeries, page]);

  // Explicit user Retry, and the tab-switch reset. Clears a stuck panel and
  // rearms auto-retries. A healthy list is left untouched so switching stays
  // instant and does not force extra network work.
  const retryHome = useCallback(() => {
    autoRetriesRef.current = 0;
    // A failed live search shows its issue notice via onRefresh too; retry the
    // search when home is healthy instead of doing nothing.
    if (!issueRef.current) {
      if (query.trim()) {
        setSearchIssue(null);
        setSearchRefreshTick((n) => n + 1);
      }
      return;
    }
    setHomeIssue(null);
    void loadHome(page, true);
  }, [loadHome, page, query]);

  return {
    page,
    lastPage,
    releases,
    loadingHome,
    homeIssue,
    retryHome,
    goToPage,
    query,
    setQuery,
    searchResults,
    searching,
    searchIssue,
    activeSessionSlug,
    activeSeries,
    loadingSeries,
    seriesIssue,
    openSeries,
    closeSeries,
    refreshCurrent,
  };
}
