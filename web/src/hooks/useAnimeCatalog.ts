import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CatalogIssue,
  HomeFeedResponse,
  ReleaseItem,
  SearchAnimeItem,
  SeriesDetail,
} from "../types/anime";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

export function useAnimeCatalog() {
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
  const autoRetriesRef = useRef(0);

  // Mirrors homeIssue so callbacks can read it without stale closures.
  const issueRef = useRef<CatalogIssue | null>(null);
  useEffect(() => {
    issueRef.current = homeIssue;
  }, [homeIssue]);

  const loadHome = useCallback(async (targetPage: number, force = false) => {
    setLoadingHome(true);
    setHomeIssue(null);
    try {
      const params = new URLSearchParams({
        page: String(targetPage),
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/catalog/home?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as HomeFeedResponse & {
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        setHomeIssue({
          message: data.error || "Could not load releases.",
          code: data.code || "CATALOG_ERROR",
        });
        return;
      }
      setReleases(data.items || []);
      autoRetriesRef.current = 0;
      setPage(data.page || targetPage);
      setLastPage(data.lastPage || 1);
    } catch {
      setHomeIssue({
        message: "Server connection interrupted.",
        code: "OFFLINE",
      });
    } finally {
      setLoadingHome(false);
    }
  }, []);

  useEffect(() => {
    void loadHome(page);
  }, [loadHome, page]);

  // A transient outage must self-heal instead of latching the panel forever.
  // Bounded to two background retries; the panel's Retry button covers the rest.
  useEffect(() => {
    if (!homeIssue || loadingHome) return;
    if (autoRetriesRef.current >= 2) return;
    const targetPage = page;
    const delayMs = 1800 * (autoRetriesRef.current + 1);
    const timer = window.setTimeout(() => {
      autoRetriesRef.current += 1;
      void loadHome(targetPage, false);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [homeIssue, loadHome, loadingHome, page]);

  // Debounced live search
  useEffect(() => {
    const trimmed = query.trim();
    searchAbortRef.current?.abort();
    setSearchIssue(null);

    if (!trimmed) {
      setSearchResults([]);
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
        setSearchResults(data.items || []);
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
    }, 420);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const openSeries = useCallback(async (sessionSlug: string, force = false) => {
    if (!sessionSlug) return;
    seriesAbortRef.current?.abort();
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
    if (!issueRef.current) return;
    setHomeIssue(null);
    void loadHome(page, true);
  }, [loadHome, page]);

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
