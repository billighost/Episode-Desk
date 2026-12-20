import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CatalogIssue,
  MovieCatalogItem,
  MovieSeriesDetail,
  MoviesHomeResponse,
  MoviesSearchResponse,
} from "../types/movies";
import { DASHBOARD_TAB_ID } from "../utils/tabId";

const HOME_TTL_MS = 60_000;
const SEARCH_TTL_MS = 45_000;
const ITEM_TTL_MS = 120_000;
const homeCache = new Map<string, { at: number; data: MoviesHomeResponse }>();
const searchCache = new Map<string, { at: number; data: Partial<MoviesSearchResponse> }>();
const itemCache = new Map<string, { at: number; data: MovieSeriesDetail }>();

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

export function useMoviesCatalog(enabled: boolean, searchEnabled = true) {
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
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const itemAbortRef = useRef<AbortController | null>(null);
  const homeAbortRef = useRef<AbortController | null>(null);
  const searchSeqRef = useRef(0);
  const queryRef = useRef<string>("");
  queryRef.current = query;
  const autoRetriesRef = useRef(0);
  const [retryTick, setRetryTick] = useState(0);
  const [searchRefreshTick, setSearchRefreshTick] = useState(0);

  // Mirrors homeIssue so callbacks can read it without stale closures.
  const issueRef = useRef<CatalogIssue | null>(null);
  useEffect(() => {
    issueRef.current = homeIssue;
  }, [homeIssue]);

  const loadHome = useCallback(async (force = false) => {
    const cacheKey = `1|${DASHBOARD_TAB_ID}`;
    if (!force) {
      const cached = homeCache.get(cacheKey);
      if (cached && Date.now() - cached.at < HOME_TTL_MS) {
        homeAbortRef.current?.abort();
        autoRetriesRef.current = 0;
        setFeatured(cached.data.items || []);
        setHomeLoadedOnce(true);
        setHomeIssue(null);
        setLoadingHome(false);
        return;
      }
    }
    homeAbortRef.current?.abort();
    const controller = new AbortController();
    homeAbortRef.current = controller;
    setLoadingHome(true);
    setHomeIssue(null);
    try {
      const params = new URLSearchParams({
        page: "1",
        tab: DASHBOARD_TAB_ID,
      });
      if (force) params.set("force", "1");
      const res = await fetch(`/api/movies/home?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as MoviesHomeResponse & {
        error?: string;
        code?: string;
      };
      if (controller.signal.aborted) return;
      if (!res.ok) {
        setHomeIssue({
          message: data.error || "Could not load movies and series.",
          code: data.code || "CATALOG_ERROR",
        });
        return;
      }
      cacheSet(homeCache, cacheKey, data, 6);
      autoRetriesRef.current = 0;
      setFeatured(data.items || []);
      setHomeLoadedOnce(true);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setHomeIssue({
        message: "Server connection interrupted.",
        code: "OFFLINE",
      });
    } finally {
      if (!controller.signal.aborted) setLoadingHome(false);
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
    if (!enabled || !searchEnabled) {
      searchAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      setSearchResults([]);
      setSearching(false);
      setLoadingMoreSearch(false);
      return;
    }
    const trimmed = query.trim();
    searchAbortRef.current?.abort();
    loadMoreAbortRef.current?.abort();
    setLoadingMoreSearch(false);
    setSearchIssue(null);
    const seq = ++searchSeqRef.current;

    if (!trimmed) {
      setSearchResults([]);
      setSearchPage(1);
      setHasMoreSearch(false);
      setTotalSearchCount(0);
      setSearching(false);
      return;
    }

    const cacheKey = `${trimmed.toLowerCase()}|1|${searchRefreshTick}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_TTL_MS) {
      const items = cached.data.items || [];
      setSearchResults(items);
      setSearchPage(1);
      setHasMoreSearch(Boolean(cached.data.hasMore));
      setTotalSearchCount(cached.data.totalCount || items.length);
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
        if (controller.signal.aborted || seq !== searchSeqRef.current) return;
        if (!res.ok) {
          setSearchIssue({
            message: data.error || "Search unavailable.",
            code: data.code || "SEARCH_ERROR",
          });
          setSearchResults([]);
          setHasMoreSearch(false);
          return;
        }
        cacheSet(searchCache, cacheKey, data, 30);
        const items = data.items || [];
        setSearchResults(items);
        setSearchPage(1);
        setHasMoreSearch(Boolean(data.hasMore));
        setTotalSearchCount(data.totalCount || items.length);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq !== searchSeqRef.current) return;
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

  const loadMoreSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || loadingMoreSearch || !hasMoreSearch) return;
    const nextPage = searchPage + 1;
    const seq = searchSeqRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMoreSearch(true);
    try {
      const params = new URLSearchParams({
        q: trimmed,
        page: String(nextPage),
        tab: DASHBOARD_TAB_ID,
      });
      const res = await fetch(`/api/movies/search?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as Partial<MoviesSearchResponse> & {
        error?: string;
      };
      if (controller.signal.aborted || seq !== searchSeqRef.current) return;
      if (queryRef.current.trim() !== trimmed) return;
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
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    } finally {
      // Always clear the spinner for this pagination attempt; a newer query
      // resets it in its effect anyway, and clearing here prevents a sticky
      // "Loading more…" state after an aborted page request.
      setLoadingMoreSearch(false);
    }
  }, [hasMoreSearch, loadingMoreSearch, query, searchPage]);

  const openItem = useCallback(async (sessionSlug: string, force = false) => {
    if (!sessionSlug) return;
    itemAbortRef.current?.abort();
    if (!force) {
      const cached = itemCache.get(sessionSlug);
      if (cached && Date.now() - cached.at < ITEM_TTL_MS) {
        setActiveSessionSlug(sessionSlug);
        setActiveItem(cached.data);
        setLoadingItem(false);
        setItemIssue(null);
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
    }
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
      cacheSet(itemCache, sessionSlug, data, 24);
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
      // One effect cycle: bump a tick instead of clearing/re-setting the query.
      setSearchRefreshTick((n) => n + 1);
    } else {
      void loadHome(true);
    }
  }, [activeSessionSlug, loadHome, openItem, query]);

  // Explicit user Retry, and the tab-switch reset. Clears a stuck panel and
  // rearms auto-retries. A healthy tab is left untouched so switching stays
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
    void loadHome(true);
  }, [loadHome, query]);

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
