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

  useEffect(() => {
    if (!enabled) return;
    const trimmed = query.trim();
    abortRef.current?.abort();
    setIssue(null);

    if (!trimmed) {
      setAnimeResults([]);
      setMovieResults([]);
      setPage(1);
      setHasMoreMovies(false);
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
        if (controller.signal.aborted) return;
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
        setAnimeResults(data.anime || []);
        setMovieResults(data.movies || []);
        setHasMoreMovies(Boolean(data.hasMoreMovies));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setIssue({
          message: "Could not complete unified search.",
          code: "SEARCH_ERROR",
        });
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 360);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, reloadTick]);

  const loadMoreMovies = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed || loadingMore || !hasMoreMovies) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        q: trimmed,
        page: String(nextPage),
      });
      const res = await fetch(`/api/search/unified?${params.toString()}`, {
        cache: "no-store",
      });
      const data = (await res.json()) as UnifiedResponse;
      if (!res.ok) return;
      const incoming = data.movies || [];
      setMovieResults((prev) => {
        const seen = new Set(prev.map((m) => m.session));
        return [...prev, ...incoming.filter((m) => !seen.has(m.session))];
      });
      setPage(nextPage);
      setHasMoreMovies(Boolean(data.hasMoreMovies) && incoming.length > 0);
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
