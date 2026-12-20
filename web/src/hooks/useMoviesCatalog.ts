import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CatalogIssue,
  MovieCatalogItem,
  MovieSeriesDetail,
  MoviesHomeResponse,
  MoviesSearchResponse,
} from "../types/movies";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

export function useMoviesCatalog(enabled: boolean) {
  const [featured, setFeatured] = useState<MovieCatalogItem[]>([]);
  const [loadingHome, setLoadingHome] = useState<boolean>(false);
  const [homeLoadedOnce, setHomeLoadedOnce] = useState<boolean>(false);
  const [homeIssue, setHomeIssue] = useState<CatalogIssue | null>(null);

  const [query, setQuery] = useState<string>("");
  const [searchResults, setSearchResults] = useState<MovieCatalogItem[]>([]);
  const [searchPage, setSearchPage] = useState<number>(1);
  const [hasMoreSearch, setHasMoreSearch] = useState<boolean>(false);
  const [totalSearchCount, setTotalSearchCount] = useState<number>(0);
  const [searching, setSearching] = useState<boolean>(false);
  const [loadingMoreSearch, setLoadingMoreSearch] = useState<boolean>(false);
  const [searchIssue, setSearchIssue] = useState<CatalogIssue | null>(null);

  const [activeItem, setActiveItem] = useState<MovieSeriesDetail | null>(null);
  const [loadingItem, setLoadingItem] = useState<boolean>(false);
  const [itemIssue, setItemIssue] = useState<CatalogIssue | null>(null);
  const [activeSessionSlug, setActiveSessionSlug] = useState<string | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const itemAbortRef = useRef<AbortController | null>(null);
  const autoRetriesRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);

  // Mirrors homeIssue so callbacks can read it without stale closures.
  const issueRef = useRef<CatalogIssue | null>(null);
  useEffect(() => {
    issueRef.current = homeIssue;
  }, [homeIssue]);

  const loadHome = useCallback(async (force = false) => {
    setLoadingHome(true);
    setHomeIssue(null);
    try {
      const params = new URLSearchParams({
        page: "1",
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/movies/home?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as MoviesHomeResponse & {
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        setHomeIssue({
          message: data.error || "Could not load movies and series.",
          code: data.code || "CATALOG_ERROR",
        });
        return;
      }
      autoRetriesRef.current = 0;
      setFeatured(data.items || []);
      setHomeLoadedOnce(true);
    } catch {
      setHomeIssue({
        message: "Server connection interrupted.",
        code: "OFFLINE",
      });
    } finally {
      setLoadingHome(false);
    }
  }, []);

  // Load once per provider visit. Keyed on `enabled`/`retryTick` only, so a
  // failed load can never re-trigger itself in a loop.
  useEffect(() => {
    if (!enabled) {
      autoRetriesRef.current = 0;
      return;
    }
    if (enabled && !homeLoadedOnce && !loadingHome && !homeIssue) {
      void loadHome(false);
    }
  }, [enabled, homeIssue, homeLoadedOnce, loadHome, loadingHome]);

  // A transient outage must self-heal. Two bounded background retries, then
  // the panel's own Retry button takes over.
  useEffect(() => {
    if (!enabled || homeLoadedOnce || !homeIssue || loadingHome) return;
    if (autoRetriesRef.current >= 2) return;
    const delayMs = 1800 * (autoRetriesRef.current + 1);
    const timer = window.setTimeout(() => {
      autoRetriesRef.current += 1;
      setRetryTick((n) => n + 1);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [enabled, homeIssue, homeLoadedOnce, loadingHome, retryTick]);

  useEffect(() => {
    if (!enabled) return;
    const trimmed = query.trim();
    searchAbortRef.current?.abort();
    setSearchIssue(null);

    if (!trimmed) {
      setSearchResults([]);
      setSearchPage(1);
      setHasMoreSearch(false);
      setTotalSearchCount(0);
      setSearching(false);
      return;
    }

    setSearching(true);
    setSearchPage(1);
    const controller = new AbortController();
    searchAbortRef.current = controller;

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q: trimmed,
          page: "1",
          tab: DASHBOARD_TAB_ID,
        });
        const res = await fetch(`/api/movies/search?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json()) as Partial<MoviesSearchResponse> & {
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
          setHasMoreSearch(false);
          return;
        }
        const items = data.items || [];
        setSearchResults(items);
        setSearchPage(1);
        setHasMoreSearch(Boolean(data.hasMore));
        setTotalSearchCount(data.totalCount || items.length);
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
    }, 340);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query]);

  const loadMoreSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || loadingMoreSearch || !hasMoreSearch) return;
    const nextPage = searchPage + 1;
    setLoadingMoreSearch(true);
    try {
      const params = new URLSearchParams({
        q: trimmed,
        page: String(nextPage),
        tab: DASHBOARD_TAB_ID,
      });
      const res = await fetch(`/api/movies/search?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as Partial<MoviesSearchResponse> & {
        error?: string;
      };
      if (!res.ok) return;
      const incoming = data.items || [];
      setSearchResults((prev) => {
        const seen = new Set(prev.map((p) => p.session));
        const unique = incoming.filter((item) => !seen.has(item.session));
        return [...prev, ...unique];
      });
      setSearchPage(nextPage);
      setHasMoreSearch(Boolean(data.hasMore) && incoming.length > 0);
      if (data.totalCount) setTotalSearchCount(data.totalCount);
    } finally {
      setLoadingMoreSearch(false);
    }
  }, [hasMoreSearch, loadingMoreSearch, query, searchPage]);

  const openItem = useCallback(async (sessionSlug: string, force = false) => {
    if (!sessionSlug) return;
    itemAbortRef.current?.abort();
    const controller = new AbortController();
    itemAbortRef.current = controller;

    setActiveSessionSlug(sessionSlug);
    setLoadingItem(true);
    setItemIssue(null);
    window.scrollTo({ top: 0, behavior: "smooth" });

    try {
      const params = new URLSearchParams({
        session: sessionSlug,
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/movies/item?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as MovieSeriesDetail & {
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setItemIssue({
          message: data.error || "Could not open this title.",
          code: data.code || "ITEM_ERROR",
        });
        return;
      }
      setActiveItem(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setItemIssue({
        message: "Could not load details.",
        code: "ITEM_ERROR",
      });
    } finally {
      if (!controller.signal.aborted) {
        setLoadingItem(false);
      }
    }
  }, []);

  const closeItem = useCallback(() => {
    itemAbortRef.current?.abort();
    setActiveSessionSlug(null);
    setActiveItem(null);
    setItemIssue(null);
  }, []);

  const refreshCurrent = useCallback(() => {
    if (activeSessionSlug) {
      void openItem(activeSessionSlug, true);
    } else if (query.trim()) {
      const current = query;
      setQuery("");
      window.setTimeout(() => setQuery(current), 0);
    } else {
      void loadHome(true);
    }
  }, [activeSessionSlug, loadHome, openItem, query]);

  // Explicit user Retry, and the tab-switch reset. Clears a stuck panel and
  // rearms auto-retries. A healthy tab is left untouched so switching stays
  // instant and does not force extra network work.
  const retryHome = useCallback(() => {
    autoRetriesRef.current = 0;
    if (!issueRef.current) return;
    setHomeIssue(null);
    void loadHome(true);
  }, [loadHome]);

  return {
    featured,
    loadingHome,
    homeIssue,
    retryHome,
    query,
    setQuery,
    searchResults,
    searching,
    searchIssue,
    hasMoreSearch,
    loadingMoreSearch,
    totalSearchCount,
    loadMoreSearch,
    activeSessionSlug,
    activeItem,
    loadingItem,
    itemIssue,
    openItem,
    closeItem,
    refreshCurrent,
  };
}
