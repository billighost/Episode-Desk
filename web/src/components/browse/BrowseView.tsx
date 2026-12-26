import React, { useMemo, useState } from "react";
import { ArrowRight, Play } from "lucide-react";
import type {
  CatalogIssue,
  ReleaseItem,
  SearchAnimeItem,
} from "../../types/anime";
import type { SearchScope } from "../../types/movies";
import type { LibraryEntry } from "../../types/queue";
import { CatalogNotice } from "../ui/CatalogNotice";
import { SafeImage } from "../ui/SafeImage";
import { HeroSearch } from "../search/HeroSearch";
import { ReleaseCard, SearchPosterCard } from "./AnimeCard";
import { Pagination } from "./Pagination";

interface BrowseViewProps {
  query: string;
  onQueryChange: (value: string) => void;
  searchScope: SearchScope;
  onSearchScopeChange: (scope: SearchScope) => void;
  unifiedContent?: React.ReactNode;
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
  onLaunchBrave: () => void;
  onFocusVerification: () => void;
  fetchStatus?: (autoConnect?: boolean) => Promise<{ connected?: boolean; inspectUrl?: string } | null>;
  onResolveUrl?: (url: string) => Promise<boolean>;
  /** Upgrade #80: watchlist for airing anime. */
  watchlist?: Array<{ title: string; session?: string }>;
  onToggleWatch?: (title: string, session: string) => void;
}

const BrowseViewInner: React.FC<BrowseViewProps> = ({
  query,
  onQueryChange,
  searchScope,
  onSearchScopeChange,
  unifiedContent,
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
  onLaunchBrave,
  onFocusVerification,
  fetchStatus,
  onResolveUrl,
  watchlist = [],
  onToggleWatch,
}) => {
  const savedByTitle = useMemo(() => {
    const map = new Map<string, Set<number>>();
    for (const item of library) {
      if (item.fileMissing) continue;
      const key = item.title.trim().toLowerCase();
      if (!map.has(key)) map.set(key, new Set());
      map.get(key)!.add(item.episode);
    }
    return map;
  }, [library]);

  const trimmedQuery = query.trim();
  const isSearchMode = trimmedQuery.length > 0;

  // Upgrade #74: "Continue / Pinned Series" shelf — shows you have recent
  // progress on, so grabbing the next episode takes one click.
  const continueShelf = useMemo(() => {
    const byTitle = new Map<
      string,
      {
        title: string;
        session: string | null;
        poster: string | null;
        episodes: Set<number>;
        lastEnded: number;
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
          episodes: new Set(),
          lastEnded: 0,
        };
        byTitle.set(key, rec);
      }
      rec.episodes.add(entry.episode);
      rec.lastEnded = Math.max(rec.lastEnded, entry.ended || 0);
      if (entry.catalogueUrl && !rec.session) {
        const m = /\/anime\/([a-zA-Z0-9_-]+)/.exec(entry.catalogueUrl);
        if (m) rec.session = m[1];
      }
    }
    return [...byTitle.values()]
      .filter((r) => r.episodes.size > 0)
      .sort((a, b) => b.lastEnded - a.lastEnded)
      .slice(0, 8);
  }, [library]);

  const watchTitles = useMemo(
    () => new Set(watchlist.map((w) => w.title.toLowerCase())),
    [watchlist],
  );

  return (
    <div>
      <HeroSearch
        query={query}
        onQueryChange={onQueryChange}
        inputRef={heroInputRef}
        searchScope={searchScope}
        currentScopeLabel="Anime"
        onSearchScopeChange={onSearchScopeChange}
        onResolveUrl={onResolveUrl}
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
                : `${searchResults.length} series`}
            </span>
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
              {Array.from({ length: 6 }).map((_, idx) => (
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
                  savedCount={
                    savedByTitle.get(item.title.trim().toLowerCase())?.size || 0
                  }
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
            <CatalogNotice
              issue={homeIssue}
              onRefresh={onRefresh}
              onLaunchBrave={onLaunchBrave}
              onFocusVerification={onFocusVerification}
              fetchStatus={fetchStatus}
            />
          ) : loadingHome && !releases.length ? (
            <div className="releases-grid" aria-hidden="true">
              {Array.from({ length: 12 }).map((_, idx) => (
                <div key={idx} className="skeleton-card">
                  <div
                    className="skeleton-pulse"
                    style={{ aspectRatio: "16 / 9.4" }}
                  />
                  <div style={{ padding: 14 }}>
                    <div
                      className="skeleton-pulse"
                      style={{ height: 14, width: "80%", marginBottom: 8 }}
                    />
                    <div
                      className="skeleton-pulse"
                      style={{ height: 11, width: "36%" }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              {continueShelf.length > 0 && (
                <section className="continue-shelf" aria-label="Continue watching">
                  <div className="continue-shelf-head">
                    <h2 className="continue-shelf-title">
                      <Play size={13} aria-hidden="true" /> Continue
                    </h2>
                    <span className="continue-shelf-sub">
                      Pick up where you left off
                    </span>
                  </div>
                  <div className="continue-shelf-row">
                    {continueShelf.map((rec) => {
                      const maxEp = Math.max(...rec.episodes);
                      const nextEp = maxEp + 1;
                      return (
                        <button
                          key={rec.title}
                          type="button"
                          className="continue-card"
                          data-crack-surface="plaque"
                          data-refract-lens="card"
                          data-refract-only="glass"
                          disabled={!rec.session}
                          onClick={() => rec.session && onSelectSeries(rec.session)}
                          title={
                            rec.session
                              ? `Open ${rec.title} to grab Episode ${nextEp}`
                              : rec.title
                          }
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
                            <small>
                              {rec.episodes.size} saved · next EP {nextEp}
                            </small>
                          </span>
                          <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
              <div className="releases-grid">
                {releases.map((item) => (
                  <ReleaseCard
                    key={item.id}
                    item={item}
                    savedCount={
                      savedByTitle.get(item.animeTitle.trim().toLowerCase())
                        ?.size || 0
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

export const BrowseView = React.memo(BrowseViewInner);
