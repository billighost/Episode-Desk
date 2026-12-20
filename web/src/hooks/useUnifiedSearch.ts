import { useCallback, useEffect, useRef, useState } from "react";
import type { CatalogIssue, SearchAnimeItem } from "../types/anime";
import type { MovieCatalogItem } from "../types/movies";

interface UnifiedResponse {
  anime?: SearchAnimeItem[];
  movies?: MovieCatalogItem[];
  page?: number;
  hasMoreMovies?: boolean;
  animeError?: string | null;
  moviesError?: string | null;
  error?: string;
  code?: string;
}

const UNIFIED_TTL_MS = 45_000;
const unifiedCache = new Map<string, { at: number; data: UnifiedResponse }>();

function cacheSet(key: string, data: UnifiedResponse) {
  unifiedCache.delete(key);
  unifiedCache.set(key, { at: Date.now(), data });
  while (unifiedCache.size > 30) {
    const oldest = unifiedCache.keys().next().value;
    if (oldest === undefined) break;
    unifiedCache.delete(oldest);
  }
}

export function useUnifiedSearch(enabled: boolean, query: string) {
  const [animeResults, setAnimeResults] = useState<SearchAnimeItem[]>([]);
  const [movieResults, setMovieResults] = useState<MovieCatalogItem[]>([]);
  const [page, setPage] = useState<number>(1);
  const [hasMoreMovies, setHasMoreMovies] = useState<boolean>(false);
  const [searching, setSearching] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [issue, setIssue] = useState<CatalogIssue | null>(null);
  const [reloadTick, setReloadTick] = useState<number>(0);

  const abortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const queryRef = useRef<string>(query);
  queryRef.current = query;
  const seqRef = useRef(0);

  useEffect(() => {
    if (!enabled) {
      abortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      setSearching(false);
      setLoadingMore(false);
      return;
    }
    const trimmed = query.trim();
    abortRef.current?.abort();
    loadMoreAbortRef.current?.abort();
    setLoadingMore(false);
    setIssue(null);
    const seq = ++seqRef.current;

    if (!trimmed) {
      setAnimeResults([]);
      setMovieResults([]);
      setPage(1);
      setHasMoreMovies(false);
      setSearching(false);
      setLoadingMore(false);
      return;
    }

    const cacheKey = `${trimmed.toLowerCase()}|1|${reloadTick}`;
    const cached = unifiedCache.get(cacheKey);
    if (cached && Date.now() - cached.at < UNIFIED_TTL_MS) {
      setAnimeResults(cached.data.anime || []);
      setMovieResults(cached.data.movies || []);
      setPage(1);
      setHasMoreMovies(Boolean(cached.data.hasMoreMovies));
      setSearching(false);
      return;
    }

    setSearching(true);
    setPage(1);
    const controller = new AbortController();
    abortRef.current = controller;

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: trimmed, page: "1" });
        const res = await fetch(`/api/search/unified?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        const data = (await res.json()) as UnifiedResponse;
        if (controller.signal.aborted || seq !== seqRef.current) return;
        if (!res.ok) {
          setIssue({
            message: data.error || "Unified search unavailable.",
            code: data.code || "SEARCH_ERROR",
          });
          setAnimeResults([]);
          setMovieResults([]);
          setHasMoreMovies(false);
          return;
        }
        cacheSet(cacheKey, data);
        setAnimeResults(data.anime || []);
        setMovieResults(data.movies || []);
        setHasMoreMovies(Boolean(data.hasMoreMovies));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (seq !== seqRef.current) return;
        setIssue({
          message: "Could not complete unified search.",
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
  }, [enabled, query, reloadTick]);

  const loadMoreMovies = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || loadingMore || !hasMoreMovies) return;
    const nextPage = page + 1;
    const seq = seqRef.current;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        q: trimmed,
        page: String(nextPage),
      });
      const res = await fetch(`/api/search/unified?${params.toString()}`, {
        signal: controller.signal,
        cache: "no-store",
      });
      const data = (await res.json()) as UnifiedResponse;
      if (controller.signal.aborted || seq !== seqRef.current) return;
      if (queryRef.current.trim() !== trimmed) return;
      if (!res.ok) return;
      const incoming = data.movies || [];
      setMovieResults((prev) => {
        const seen = new Set(prev.map((m) => m.session));
        return [...prev, ...incoming.filter((m) => !seen.has(m.session))];
      });
      setPage(nextPage);
      setHasMoreMovies(Boolean(data.hasMoreMovies) && incoming.length > 0);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
    } finally {
      setLoadingMore(false);
    }
  }, [hasMoreMovies, loadingMore, page, query]);

  const refresh = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  return {
    animeResults,
    movieResults,
    searching,
    loadingMore,
    hasMoreMovies,
    issue,
    loadMoreMovies,
    refresh,
  };
}
