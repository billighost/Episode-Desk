import React, { useMemo } from "react";
import { Plus, RefreshCw } from "lucide-react";
import type { CatalogIssue, SearchAnimeItem } from "../../types/anime";
import type { MovieCatalogItem } from "../../types/movies";
import type { LibraryEntry } from "../../types/queue";
import { SearchPosterCard } from "../browse/AnimeCard";
import { MoviePosterCard } from "../movies/MovieCard";

interface UnifiedSearchSectionProps {
  query: string;
  animeResults: SearchAnimeItem[];
  movieResults: MovieCatalogItem[];
  searching: boolean;
  loadingMore: boolean;
  hasMoreMovies: boolean;
  issue: CatalogIssue | null;
  library: LibraryEntry[];
  onSelectAnime: (session: string) => void;
  onSelectMovie: (session: string) => void;
  onLoadMoreMovies: () => void;
  onRefresh: () => void;
}

const UnifiedSearchSectionInner: React.FC<UnifiedSearchSectionProps> = ({
  query,
  animeResults,
  movieResults,
  searching,
  loadingMore,
  hasMoreMovies,
  issue,
  library,
  onSelectAnime,
  onSelectMovie,
  onLoadMoreMovies,
  onRefresh,
}) => {
  const { animeSavedMap, movieSavedMap } = useMemo(() => {
    const aMap = new Map<string, Set<number>>();
    const mMap = new Map<string, Set<string>>();
    for (const item of library) {
      if (item.fileMissing) continue;
      const key = item.title.trim().toLowerCase();
      if (!aMap.has(key)) aMap.set(key, new Set());
      aMap.get(key)!.add(item.episode);
      if (!mMap.has(key)) mMap.set(key, new Set());
      mMap.get(key)!.add(`${item.season || 0}:${item.episode}`);
    }
    return { animeSavedMap: aMap, movieSavedMap: mMap };
  }, [library]);

  const totalCount = animeResults.length + movieResults.length;

  if (issue) {
    return (
      <section aria-label="Unified search results">
        <div className="notice-slab">
          <h3>Could not search right now</h3>
          <p>{issue.message}</p>
          <button type="button" className="firn-btn-primary" onClick={onRefresh}>
            <RefreshCw size={15} />
            Try again
          </button>
        </div>
      </section>
    );
  }

  if (searching && totalCount === 0) {
    return (
      <section aria-label="Unified search results">
        <div className="grid-section-bar">
          <h1 className="grid-heading">“{query}”</h1>
          <span className="grid-meta-count">Searching all sources…</span>
        </div>
        <div className="search-posters-grid" aria-hidden="true">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div key={idx} className="skeleton-card">
              <div className="skeleton-pulse" style={{ aspectRatio: "2 / 2.85" }} />
              <div style={{ padding: 14 }}>
                <div
                  className="skeleton-pulse"
                  style={{ height: 14, width: "78%", marginBottom: 8 }}
                />
                <div className="skeleton-pulse" style={{ height: 11, width: "44%" }} />
              </div>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (totalCount === 0) {
    return (
      <section aria-label="Unified search results">
        <div className="grid-section-bar">
          <h1 className="grid-heading">“{query}”</h1>
          <span className="grid-meta-count">0 matches</span>
        </div>
        <div className="notice-slab">
          <h3>No matches across Anime or Movies &amp; Series</h3>
          <p>Try a shorter title or check the spelling.</p>
        </div>
      </section>
    );
  }

  return (
    <div className="unified-results-stack">
      {animeResults.length > 0 && (
        <section aria-label="Anime search results">
          <div className="grid-section-bar">
            <h2 className="grid-heading">Anime · “{query}”</h2>
            <span className="grid-meta-count">
              {animeResults.length} series
            </span>
          </div>
          <div className="search-posters-grid">
            {animeResults.map((item) => (
              <SearchPosterCard
                key={`anime-${item.id}`}
                item={item}
                savedCount={
                  animeSavedMap.get(item.title.trim().toLowerCase())?.size || 0
                }
                onSelect={onSelectAnime}
              />
            ))}
          </div>
        </section>
      )}

      {movieResults.length > 0 && (
        <section aria-label="Movies and series search results">
          <div className="grid-section-bar">
            <h2 className="grid-heading">Movies &amp; Series · “{query}”</h2>
            <span className="grid-meta-count">
              {movieResults.length}{" "}
              {movieResults.length === 1 ? "title" : "titles"}
            </span>
          </div>
          <div className="search-posters-grid">
            {movieResults.map((item) => (
              <MoviePosterCard
                key={`movie-${item.id}-${item.session.slice(-10)}`}
                item={item}
                savedCount={
                  movieSavedMap.get(item.title.trim().toLowerCase())?.size || 0
                }
                onSelect={onSelectMovie}
              />
            ))}
          </div>
          {hasMoreMovies && (
            <div className="load-more-bar">
              <button
                type="button"
                className="firn-btn-ghost load-more-btn"
                disabled={loadingMore}
                onClick={onLoadMoreMovies}
              >
                <Plus size={14} />
                {loadingMore ? "Loading more…" : "Load more results"}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
};

export const UnifiedSearchSection = React.memo(UnifiedSearchSectionInner);
