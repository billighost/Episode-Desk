import React, { useMemo, useState } from "react";
import { ArrowRight, Plus } from "lucide-react";
import type {
  CatalogIssue,
  MovieCatalogItem,
  SearchScope,
} from "../../types/movies";
import type { LibraryEntry } from "../../types/queue";
import { CatalogNotice } from "../ui/CatalogNotice";
import { SafeImage } from "../ui/SafeImage";
import { HeroSearch } from "../search/HeroSearch";
import { MoviePosterCard } from "./MovieCard";

interface MoviesBrowseViewProps {
  query: string;
  onQueryChange: (value: string) => void;
  searchScope: SearchScope;
  onSearchScopeChange: (scope: SearchScope) => void;
  unifiedContent?: React.ReactNode;
  heroInputRef: React.RefObject<HTMLInputElement | null>;
  featured: MovieCatalogItem[];
  loadingHome: boolean;
  homeIssue: CatalogIssue | null;
  searchResults: MovieCatalogItem[];
  searching: boolean;
  searchIssue: CatalogIssue | null;
  hasMoreSearch: boolean;
  loadingMoreSearch: boolean;
  onLoadMoreSearch: () => void;
  library: LibraryEntry[];
  onSelectItem: (session: string) => void;
  onRefresh: () => void;
  onLaunchBrave: () => void;
  onFocusVerification: () => void;
  fetchStatus?: (autoConnect?: boolean) => Promise<{ connected?: boolean; inspectUrl?: string } | null>;
  onResolveUrl?: (url: string) => Promise<boolean>;
  onSuggest?: (term: string) => Promise<string[]>;
}

const MoviesBrowseViewInner: React.FC<MoviesBrowseViewProps> = ({
  query,
  onQueryChange,
  searchScope,
  onSearchScopeChange,
  unifiedContent,
  heroInputRef,
  featured,
  loadingHome,
  homeIssue,
  searchResults,
  searching,
  searchIssue,
  hasMoreSearch,
  loadingMoreSearch,
  onLoadMoreSearch,
  library,
  onSelectItem,
  onRefresh,
  onLaunchBrave,
  onFocusVerification,
  fetchStatus,
  onResolveUrl,
  onSuggest,
}) => {
  const savedByTitle = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const item of library) {
      if (item.fileMissing) continue;
      const key = item.title.trim().toLowerCase();
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(`${item.season || 0}:${item.episode}`);
    }
    return map;
  }, [library]);

  const trimmedQuery = query.trim();
  const isSearchMode = trimmedQuery.length > 0;

  // Upgrade #78: type / genre / rating filter + sort pills (client-side).
  const [typeFilter, setTypeFilter] = useState<"all" | "movies" | "series">("all");
  const [genreFilter, setGenreFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"relevance" | "rating" | "year">("relevance");

  const allGenres = useMemo(() => {
    const set = new Set<string>();
    for (const item of [...featured, ...searchResults]) {
      for (const g of item.genres || []) set.add(g);
    }
    return [...set].sort().slice(0, 8);
  }, [featured, searchResults]);

  const applyFilters = (list: MovieCatalogItem[]) => {
    let out = list.filter((item) => {
      if (typeFilter === "movies" && !item.isMovie) return false;
      if (typeFilter === "series" && item.isMovie) return false;
      if (
        genreFilter !== "all" &&
        !item.genres.some((g) => g.toLowerCase() === genreFilter.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
    if (sortBy === "rating") {
      out = [...out].sort((a, b) => (b.score || 0) - (a.score || 0));
    } else if (sortBy === "year") {
      out = [...out].sort((a, b) => (b.year || 0) - (a.year || 0));
    }
    return out;
  };

  const filteredFeatured = useMemo(
    () => applyFilters(featured),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [featured, typeFilter, genreFilter, sortBy],
  );
  const filteredSearch = useMemo(
    () => applyFilters(searchResults),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [searchResults, typeFilter, genreFilter, sortBy],
  );

  // Upgrade #74: continue shelf from saved movies & series.
  const continueShelf = useMemo(() => {
    const byTitle = new Map<
      string,
      {
        title: string;
        session: string | null;
        poster: string | null;
        count: number;
        lastEnded: number;
        detailPath: string;
        subjectId: string;
        isMovie: boolean;
        searchQuery: string;
      }
    >();
    for (const entry of library) {
      if (entry.fileMissing) continue;
      const key = entry.title.trim().toLowerCase();
      if (!key) continue;
      let rec = byTitle.get(key);
      if (!rec) {
        rec = {
          title: entry.title,
          session: null,
          poster: entry.poster || null,
          count: 0,
          lastEnded: 0,
          detailPath: (entry as { detailPath?: string }).detailPath || "",
          subjectId: (entry as { subjectId?: string }).subjectId || "",
          isMovie: Boolean(entry.isMovie),
          searchQuery: (entry as { searchQuery?: string }).searchQuery || entry.title,
        };
        byTitle.set(key, rec);
      }
      rec.count += 1;
      rec.lastEnded = Math.max(rec.lastEnded, entry.ended || 0);
    }
    // Rebuild the catalogue session token the same way the server encodes it.
    for (const rec of byTitle.values()) {
      if (!rec.detailPath && !rec.subjectId) continue;
      try {
        const payload = JSON.stringify({
          d: rec.detailPath,
          i: rec.subjectId,
          s: 0,
          k: rec.isMovie ? "movie" : "tv",
          t: rec.title,
          q: rec.searchQuery,
        });
        rec.session = btoa(unescape(encodeURIComponent(payload)))
          .replace(/\+/g, "-")
          .replace(/\//g, "_")
          .replace(/=+$/, "");
      } catch {}
    }
    return [...byTitle.values()]
      .sort((a, b) => b.lastEnded - a.lastEnded)
      .slice(0, 8);
  }, [library]);

  return (
    <div>
      <HeroSearch
        query={query}
        onQueryChange={onQueryChange}
        inputRef={heroInputRef}
        placeholder="Search movies & series…"
        searchScope={searchScope}
        currentScopeLabel="Movies & Series"
        onSearchScopeChange={onSearchScopeChange}
        onResolveUrl={onResolveUrl}
        suggest={onSuggest}
        hasResults={isSearchMode && searchResults.length > 0}
      />

      {isSearchMode && searchScope === "all" && unifiedContent ? (
        unifiedContent
      ) : isSearchMode ? (
        <section aria-label="Search results">
          <div className="grid-section-bar">
            <h1 className="grid-heading">“{trimmedQuery}”</h1>
            <span className="grid-meta-count">
              {searching
                ? "Searching…"
                : `${filteredSearch.length} ${
                    filteredSearch.length === 1 ? "title" : "titles"
                  }`}
            </span>
          </div>

          <div className="filter-sort-bar" role="group" aria-label="Filter and sort titles">
            <div className="seg-control" role="group" aria-label="Type filter">
              {(["all", "movies", "series"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={typeFilter === t}
                  className={typeFilter === t ? "active" : ""}
                  onClick={() => setTypeFilter(t)}
                >
                  {t === "all" ? "All" : t === "movies" ? "Movies" : "Series"}
                </button>
              ))}
            </div>
            {allGenres.length > 1 && (
              <div className="genre-pills" role="group" aria-label="Genre filter">
                <button
                  type="button"
                  aria-pressed={genreFilter === "all"}
                  data-elastic="1"
                  className={`genre-pill ${genreFilter === "all" ? "active" : ""}`}
                  onClick={() => setGenreFilter("all")}
                >
                  Any genre
                </button>
                {allGenres.map((g) => (
                  <button
                    key={g}
                    type="button"
                    aria-pressed={genreFilter === g}
                    data-elastic="1"
                    className={`genre-pill ${genreFilter === g ? "active" : ""}`}
                    onClick={() => setGenreFilter((cur) => (cur === g ? "all" : g))}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            <div className="seg-control" role="group" aria-label="Sort by">
              {(
                [
                  ["relevance", "Relevance"],
                  ["rating", "Rating ★"],
                  ["year", "Year"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={sortBy === key}
                  className={sortBy === key ? "active" : ""}
                  onClick={() => setSortBy(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {searchIssue ? (
            <CatalogNotice
              issue={searchIssue}
              title="Could not search right now"
              onRefresh={onRefresh}
              onLaunchBrave={onLaunchBrave}
              onFocusVerification={onFocusVerification}
              fetchStatus={fetchStatus}
            />
          ) : searching && !searchResults.length ? (
            <div className="search-posters-grid" aria-hidden="true">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div
                    className="skeleton-pulse"
                    style={{ aspectRatio: "2 / 2.85" }}
                  />
                  <div style={{ padding: 14 }}>
                    <div
                      className="skeleton-pulse"
                      style={{ height: 14, width: "78%", marginBottom: 8 }}
                    />
                    <div
                      className="skeleton-pulse"
                      style={{ height: 11, width: "44%" }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : !filteredSearch.length ? (
            <div className="notice-slab">
              <h3>No matching movies or series</h3>
              <p>
                {searchResults.length
                  ? "No titles match these filters. Try clearing the genre or type filter."
                  : "Try a shorter title or check the spelling."}
              </p>
            </div>
          ) : (
            <>
              <div className="search-posters-grid">
                {filteredSearch.map((item) => (
                  <MoviePosterCard
                    key={`${item.id}-${item.session.slice(-10)}`}
                    item={item}
                    savedCount={
                      savedByTitle.get(item.title.trim().toLowerCase())?.size ||
                      0
                    }
                    onSelect={onSelectItem}
                  />
                ))}
              </div>
              {hasMoreSearch && (
                <div className="load-more-bar">
                  <button
                    type="button"
                    className="firn-btn-ghost load-more-btn"
                    disabled={loadingMoreSearch}
                    onClick={onLoadMoreSearch}
                  >
                    <Plus size={14} />
                    {loadingMoreSearch ? "Loading more…" : "Load more results"}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      ) : (
        <section aria-label="Featured movies and series">
          {continueShelf.length > 0 && (
            <div className="continue-shelf" aria-label="Continue">
              <div className="continue-shelf-head">
                <h2 className="continue-shelf-title">
                  <ArrowRight size={13} aria-hidden="true" /> Continue
                </h2>
              </div>
              <div className="continue-shelf-row">
                {continueShelf.map((rec) => (
                  <button
                    key={rec.title}
                    type="button"
                    className="continue-card"
                    data-crack-surface="plaque"
                    data-refract-lens="card"
                    data-refract-only="glass"
                    disabled={!rec.session}
                    onClick={() => rec.session && onSelectItem(rec.session)}
                    title={rec.session ? `Open ${rec.title}` : rec.title}
                  >
                    <span className="continue-thumb">
                      <SafeImage
                        src={rec.poster}
                        alt=""
                        fallback={<span className="card-fallback-art">{rec.title}</span>}
                      />
                    </span>
                    <span className="continue-info">
                      <strong>{rec.title}</strong>
                      <small>{rec.count} saved</small>
                    </span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="grid-section-bar">
            <h1 className="grid-heading">Featured</h1>
            {filteredFeatured.length > 0 && (
              <span className="grid-meta-count">{filteredFeatured.length} titles</span>
            )}
          </div>

          <div className="filter-sort-bar" role="group" aria-label="Filter and sort titles">
            <div className="seg-control" role="group" aria-label="Type filter">
              {(["all", "movies", "series"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={typeFilter === t}
                  className={typeFilter === t ? "active" : ""}
                  onClick={() => setTypeFilter(t)}
                >
                  {t === "all" ? "All" : t === "movies" ? "Movies" : "Series"}
                </button>
              ))}
            </div>
            {allGenres.length > 1 && (
              <div className="genre-pills" role="group" aria-label="Genre filter">
                <button
                  type="button"
                  aria-pressed={genreFilter === "all"}
                  data-elastic="1"
                  className={`genre-pill ${genreFilter === "all" ? "active" : ""}`}
                  onClick={() => setGenreFilter("all")}
                >
                  Any genre
                </button>
                {allGenres.map((g) => (
                  <button
                    key={g}
                    type="button"
                    aria-pressed={genreFilter === g}
                    data-elastic="1"
                    className={`genre-pill ${genreFilter === g ? "active" : ""}`}
                    onClick={() => setGenreFilter((cur) => (cur === g ? "all" : g))}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            <div className="seg-control" role="group" aria-label="Sort by">
              {(
                [
                  ["relevance", "Relevance"],
                  ["rating", "Rating ★"],
                  ["year", "Year"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={sortBy === key}
                  className={sortBy === key ? "active" : ""}
                  onClick={() => setSortBy(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {homeIssue ? (
            <CatalogNotice
              issue={homeIssue}
              onRefresh={onRefresh}
              onLaunchBrave={onLaunchBrave}
              onFocusVerification={onFocusVerification}
              fetchStatus={fetchStatus}
            />
          ) : loadingHome && !featured.length ? (
            <div className="search-posters-grid" aria-hidden="true">
              {Array.from({ length: 10 }).map((_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div
                    className="skeleton-pulse"
                    style={{ aspectRatio: "2 / 2.85" }}
                  />
                  <div style={{ padding: 14 }}>
                    <div
                      className="skeleton-pulse"
                      style={{ height: 14, width: "80%", marginBottom: 8 }}
                    />
                    <div
                      className="skeleton-pulse"
                      style={{ height: 11, width: "40%" }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="search-posters-grid">
              {filteredFeatured.map((item) => (
                <MoviePosterCard
                  key={`${item.id}-${item.session.slice(-10)}`}
                  item={item}
                  savedCount={
                    savedByTitle.get(item.title.trim().toLowerCase())?.size || 0
                  }
                  onSelect={onSelectItem}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
};

export const MoviesBrowseView = React.memo(MoviesBrowseViewInner);
