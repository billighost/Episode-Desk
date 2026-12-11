import React, { useMemo } from "react";
import { RefreshCw } from "lucide-react";
import type {
  CatalogIssue,
  ReleaseItem,
  SearchAnimeItem,
} from "../../types/anime";
import type { LibraryEntry } from "../../types/queue";
import { HeroSearch } from "../search/HeroSearch";
import { ReleaseCard, SearchPosterCard } from "./AnimeCard";
import { Pagination } from "./Pagination";

interface BrowseViewProps {
  query: string;
  onQueryChange: (value: string) => void;
  scrollProgress: number;
  heroInputRef: React.RefObject<HTMLInputElement | null>;
  releases: ReleaseItem[];
  page: number;
  lastPage: number;
  loadingHome: boolean;
  homeIssue: CatalogIssue | null;
  onPageChange: (nextPage: number) => void;
  searchResults: SearchAnimeItem[];
  searching: boolean;
  searchIssue: CatalogIssue | null;
  library: LibraryEntry[];
  onSelectSeries: (session: string) => void;
  onRefresh: () => void;
}

export const BrowseView: React.FC<BrowseViewProps> = ({
  query,
  onQueryChange,
  scrollProgress,
  heroInputRef,
  releases,
  page,
  lastPage,
  loadingHome,
  homeIssue,
  onPageChange,
  searchResults,
  searching,
  searchIssue,
  library,
  onSelectSeries,
  onRefresh,
}) => {
  const savedByTitle = useMemo(() => {
    const map = new Map<string, Set<number>>();
    for (const item of library) {
      const key = item.title.trim().toLowerCase();
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(item.episode);
    }
    return map;
  }, [library]);

  const trimmedQuery = query.trim();
  const isSearchMode = trimmedQuery.length > 0;

  return (
    <div>
      <HeroSearch
        query={query}
        onQueryChange={onQueryChange}
        scrollProgress={scrollProgress}
        inputRef={heroInputRef}
      />

      {isSearchMode ? (
        <section aria-label="Search results">
          <div className="grid-section-bar">
            <h1 className="grid-heading">“{trimmedQuery}”</h1>
            <span className="grid-meta-count">
              {searching
                ? "Searching…"
                : `${searchResults.length} ${searchResults.length === 1 ? "series" : "series"}`}
            </span>
          </div>

          {searchIssue ? (
            <div className="notice-slab">
              <h3>Could not search right now</h3>
              <p>{searchIssue.message}</p>
              <button type="button" className="firn-btn-primary" onClick={onRefresh}>
                <RefreshCw size={15} />
                Try again
              </button>
            </div>
          ) : searching && !searchResults.length ? (
            <div className="search-posters-grid" aria-hidden="true">
              {Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div className="skeleton-pulse" style={{ aspectRatio: "2 / 2.85" }} />
                  <div style={{ padding: 14 }}>
                    <div className="skeleton-pulse" style={{ height: 14, width: "78%", marginBottom: 8 }} />
                    <div className="skeleton-pulse" style={{ height: 11, width: "44%" }} />
                  </div>
                </div>
              ))}
            </div>
          ) : !searchResults.length ? (
            <div className="notice-slab">
              <h3>No matching anime</h3>
              <p>Try a shorter title or Japanese romaji name.</p>
            </div>
          ) : (
            <div className="search-posters-grid">
              {searchResults.map((item) => (
                <SearchPosterCard
                  key={item.id}
                  item={item}
                  savedCount={savedByTitle.get(item.title.trim().toLowerCase())?.size || 0}
                  onSelect={onSelectSeries}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <section aria-label="Latest releases">
          <div className="grid-section-bar">
            <h1 className="grid-heading">Latest Releases</h1>
            {lastPage > 1 && (
              <span className="grid-meta-count">Page {page}</span>
            )}
          </div>

          {homeIssue ? (
            <div className="notice-slab">
              <h3>Connect Brave to browse</h3>
              <p>{homeIssue.message}</p>
              <button type="button" className="firn-btn-primary" onClick={onRefresh}>
                <RefreshCw size={15} />
                Retry connection
              </button>
            </div>
          ) : loadingHome && !releases.length ? (
            <div className="releases-grid" aria-hidden="true">
              {Array.from({ length: 12 }).map((_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div className="skeleton-pulse" style={{ aspectRatio: "16 / 9.4" }} />
                  <div style={{ padding: 14 }}>
                    <div className="skeleton-pulse" style={{ height: 14, width: "80%", marginBottom: 8 }} />
                    <div className="skeleton-pulse" style={{ height: 11, width: "36%" }} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="releases-grid">
                {releases.map((item) => (
                  <ReleaseCard
                    key={item.id}
                    item={item}
                    savedCount={
                      savedByTitle.get(item.animeTitle.trim().toLowerCase())?.size || 0
                    }
                    onSelect={onSelectSeries}
                  />
                ))}
              </div>
              <Pagination
                page={page}
                lastPage={lastPage}
                disabled={loadingHome}
                onPageChange={onPageChange}
              />
            </>
          )}
        </section>
      )}
    </div>
  );
};
