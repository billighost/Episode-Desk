import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProviderId, SearchScope } from "./types/movies";
import type { RailValue } from "./components/layout/Navbar";
import type { DeskPreferences } from "./types/queue";
import { isActiveJob } from "./utils/episodes";
import { useDeskState } from "./hooks/useDeskState";
import { useAnimeCatalog } from "./hooks/useAnimeCatalog";
import { useMoviesCatalog } from "./hooks/useMoviesCatalog";
import { useUnifiedSearch } from "./hooks/useUnifiedSearch";
import { useScrollMorph } from "./hooks/useScrollMorph";
import { FirnSnowLayer } from "./components/canvas/FirnSnowLayer";
import { Navbar } from "./components/layout/Navbar";
import { BrowseView } from "./components/browse/BrowseView";
import { SeriesPage } from "./components/series/SeriesPage";
import { MoviesBrowseView } from "./components/movies/MoviesBrowseView";
import { MovieSeriesPage } from "./components/movies/MovieSeriesPage";
import { UnifiedSearchSection } from "./components/search/UnifiedSearchSection";
import { QueueDrawer } from "./components/queue/QueueDrawer";
import { SettingsDrawer, applyTheme } from "./components/settings/SettingsDrawer";
import { ShortcutSheet } from "./components/layout/ShortcutSheet";

const FALLBACK_PREFS: DeskPreferences = {
  browserMode: "automated",
  quality: 1080,
  audio: "sub",
  fallback: true,
  folder: "",
  organize: true,
  onError: "pause",
  subtitleLang: "en",
  muxSubtitles: false,
};

function readProviderFromHash(): ProviderId {
  if (typeof window === "undefined") return "anime";
  return /^#\/?movies\b/i.test(window.location.hash) ? "movies" : "anime";
}

export const App: React.FC = () => {
  const [provider, setProvider] = useState<ProviderId>(readProviderFromHash);
  const [searchScope, setSearchScope] = useState<SearchScope>("current");

  const {
    snapshot,
    online,
    busy,
    toast,
    dismissToast,
    holdToast,
    resumeToast,
    refreshNow,
    addEpisodes,
    queueAction,
    savePreferences,
    revealFile,
    openFile,
    openFolder,
    writePlaylist,
    cleanupWatched,
    toggleTheater,
    rotateTheaterPin,
    revokeTheaterSession,
    pickFolderPath,
    fetchBrowserStatus,
    focusVerificationTab,
    launchBrave,
    scanLibrary,
    resumeInterrupted,
  } = useDeskState();

  const isMovies = provider === "movies";
  const anime = useAnimeCatalog();
  const movies = useMoviesCatalog(isMovies);

  const activeQuery = isMovies ? movies.query : anime.query;
  const unified = useUnifiedSearch(searchScope === "all", activeQuery);

  const { progress: scrollProgress, docked: searchDocked } = useScrollMorph(
    18,
    144,
  );
  const [queueOpen, setQueueOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [theaterBusy, setTheaterBusy] = useState<boolean>(false);
  const toggleTheaterFromNavbar = async (enable: boolean) => {
    setTheaterBusy(true);
    try {
      await toggleTheater(enable);
    } finally {
      setTheaterBusy(false);
    }
  };

  // Upgrade #15: opening a drawer asks the server for a fresh snapshot instead
  // of running a background 3.5s poll.
  useEffect(() => {
    if (queueOpen || settingsOpen) void refreshNow();
  }, [queueOpen, settingsOpen, refreshNow]);

  // Upgrade #50: restore the saved theme before the first paint settles.
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("episode-desk-theme");
      applyTheme(saved === "nocturne" ? "nocturne" : "firn");
    } catch {
      /* first run: nothing saved yet */
    }
  }, []);

  // Upgrade #53: the tab title carries live progress, so a background tab
  // still tells you what the desk is doing.
  useEffect(() => {
    const items = snapshot?.items || [];
    const active = items.filter((j) => isActiveJob(j.status)).length;
    const waiting = items.filter((j) => j.status === "queued").length;
    if (active > 0) {
      document.title = `(${active} downloading) Episode Desk`;
    } else if (waiting > 0) {
      document.title = `(${waiting} queued) Episode Desk`;
    } else {
      document.title = "Episode Desk";
    }
  }, [snapshot?.items]);

  const preferences = snapshot?.preferences || FALLBACK_PREFS;

  // Upgrade #63: desktop OS notifications when a background download hits a
  // verification check or the queue finishes. Opt-in via Settings.
  const notifyPrevRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!snapshot || !preferences.desktopNotifications) {
      notifyPrevRef.current = new Map(
        (snapshot?.items || []).map((i) => [i.id, i.status]),
      );
      return;
    }
    if (typeof Notification === "undefined" || Notification.permission !== "granted") {
      return;
    }
    const prev = notifyPrevRef.current;
    const next = new Map<string, string>();
    for (const item of snapshot.items) {
      next.set(item.id, item.status);
      const before = prev.get(item.id);
      if (before === item.status) continue;
      if (item.status === "verification") {
        new Notification("Episode Desk needs verification", {
          body: `${item.title}${item.isMovie ? "" : ` · Episode ${item.episode}`} is waiting for a check in your browser.`,
          tag: `verify-${item.id}`,
        });
      } else if (item.status === "saved" && before && before !== "saved") {
        new Notification("Episode Desk saved a file", {
          body: `${item.title}${item.isMovie ? "" : ` · Episode ${item.episode}`} is ready.`,
          tag: `saved-${item.id}`,
        });
      } else if (item.status === "error" && before && before !== "error") {
        new Notification("Episode Desk download failed", {
          body: `${item.title}${item.isMovie ? "" : ` · Episode ${item.episode}`}: ${item.detail}`,
          tag: `error-${item.id}`,
        });
      }
    }
    notifyPrevRef.current = next;
  }, [snapshot, preferences.desktopNotifications]);

  const heroInputRef = useRef<HTMLInputElement | null>(null);
  const dockedInputRef = useRef<HTMLInputElement | null>(null);

  // Upgrade #36: remember where the grid was scrolled before opening a detail.
  const gridScrollRef = useRef<number>(0);
  const detailOpenRef = useRef<boolean>(false);

  // Upgrade #35 + #36: browser history for provider tabs AND detail views.
  // Hash shapes: #anime/<session>, #movies/<session>, #movies (grid), # (anime grid).
  const pushDetailHash = (targetProvider: ProviderId, session: string) => {
    const hash = targetProvider === "movies" ? `#movies/${encodeURIComponent(session)}` : `#anime/${encodeURIComponent(session)}`;
    try {
      window.history.pushState({ detail: true }, "", hash);
    } catch {}
  };

  const applyLocation = (opts: { restoreScroll?: boolean } = {}) => {
    const hash = window.location.hash || "";
    const detailMatch = /^#\/?(anime|movies)\/([^/?#]+)/i.exec(hash);
    if (detailMatch) {
      const nextProvider = detailMatch[1].toLowerCase() as ProviderId;
      const session = decodeURIComponent(detailMatch[2]);
      if (nextProvider !== provider) {
        setProvider(nextProvider);
      }
      if (nextProvider === "movies") {
        if (movies.activeSessionSlug !== session) void movies.openItem(session);
      } else if (anime.activeSessionSlug !== session) {
        void anime.openSeries(session);
      }
      return;
    }
    // No detail in the hash: close any open detail and show the grid.
    if (movies.activeSessionSlug) movies.closeItem();
    if (anime.activeSessionSlug) anime.closeSeries();
    const nextProvider: ProviderId = /^#\/?movies\b/i.test(hash) ? "movies" : "anime";
    if (nextProvider !== provider) setProvider(nextProvider);
    if (opts.restoreScroll && gridScrollRef.current > 0) {
      const y = gridScrollRef.current;
      gridScrollRef.current = 0;
      window.requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  };

  // Deep link / refresh on a detail hash opens that title straight away.
  useEffect(() => {
    const detailMatch = /^#\/?(anime|movies)\/([^/?#]+)/i.exec(window.location.hash || "");
    if (!detailMatch) return;
    const nextProvider = detailMatch[1].toLowerCase() as ProviderId;
    const session = decodeURIComponent(detailMatch[2]);
    if (nextProvider !== provider) setProvider(nextProvider);
    if (nextProvider === "movies") void movies.openItem(session);
    else void anime.openSeries(session);
    detailOpenRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onHashChange() {
      applyLocation({ restoreScroll: true });
    }
    function onPopState() {
      applyLocation({ restoreScroll: true });
    }
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("popstate", onPopState);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, movies.activeSessionSlug, anime.activeSessionSlug]);

  const syncHash = (targetProvider: ProviderId, mode: "push" | "replace" = "replace") => {
    const nextHash = targetProvider === "movies" ? "#movies" : "";
    const url = nextHash || window.location.pathname + window.location.search;
    try {
      if (mode === "push") window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    } catch {}
  };

  const openAnimeDetail = (session: string) => {
    if (!detailOpenRef.current) gridScrollRef.current = window.scrollY;
    detailOpenRef.current = true;
    void anime.openSeries(session);
    pushDetailHash("anime", session);
  };

  const openMovieDetail = (session: string) => {
    if (!detailOpenRef.current) gridScrollRef.current = window.scrollY;
    detailOpenRef.current = true;
    void movies.openItem(session);
    pushDetailHash("movies", session);
  };

  const closeDetail = (targetProvider: ProviderId) => {
    if (targetProvider === "movies") movies.closeItem();
    else anime.closeSeries();
    detailOpenRef.current = false;
    // If this detail entry was pushed by us, step back so the browser Back
    // button does not reopen the title we just closed. A deep-linked entry has
    // no previous in-app state, so it is replaced instead (never navigates away).
    const pushedDetail =
      Boolean((window.history.state as { detail?: boolean } | null)?.detail) &&
      window.history.length > 1;
    if (pushedDetail) {
      try {
        window.history.back();
      } catch {
        syncHash(targetProvider, "replace");
      }
    } else {
      syncHash(targetProvider, "replace");
    }
    // Upgrade #36: return to the exact card row the user came from.
    const y = gridScrollRef.current;
    gridScrollRef.current = 0;
    if (y > 0) {
      window.requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "auto" }));
    }
  };

  const handleProviderChange = (next: RailValue) => {
    // Upgrade #19: "All" is the unified search scope inside the provider rail.
    if (next === "all") {
      if (searchScope !== "all") {
        setSearchScope("all");
        // Migrate the query to whichever provider holds the current text.
        if (provider === "movies" && !movies.query && anime.query) {
          movies.setQuery(anime.query);
        } else if (provider === "anime" && !anime.query && movies.query) {
          anime.setQuery(movies.query);
        }
      }
      return;
    }
    const target = next as ProviderId;
    if (searchScope === "all") {
      setSearchScope("current");
      if (target === "movies" && !movies.query && anime.query) movies.setQuery(anime.query);
      if (target === "anime" && !anime.query && movies.query) anime.setQuery(movies.query);
    }
    if (target === provider) return;
    // A fresh provider visit must never inherit the other provider's failure
    // panel. Clearing here is what makes switching tabs feel instant and clean.
    if (target === "movies") movies.retryHome();
    else anime.retryHome();
    setProvider(target);
    detailOpenRef.current = false;
    syncHash(target, "replace");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const inDetailView = isMovies
    ? Boolean(movies.activeSessionSlug)
    : Boolean(anime.activeSessionSlug);
  const showDockedSearch = inDetailView || searchDocked;

  const handleQueryChange = (nextQuery: string) => {
    if (isMovies) {
      movies.setQuery(nextQuery);
      if (movies.activeSessionSlug && nextQuery.trim().length > 0) {
        movies.closeItem();
        detailOpenRef.current = false;
        syncHash("movies", "replace");
      }
    } else {
      anime.setQuery(nextQuery);
      if (anime.activeSessionSlug && nextQuery.trim().length > 0) {
        anime.closeSeries();
        detailOpenRef.current = false;
        syncHash("anime", "replace");
      }
    }
  };

  // Upgrade #64: smart URL paste — ask the server to resolve the link, then
  // open the title (or switch provider + search) in one step.
  const handleResolveUrl = async (rawUrl: string): Promise<boolean> => {
    try {
      const res = await fetch(
        `/api/resolve-url?url=${encodeURIComponent(rawUrl)}`,
      );
      if (!res.ok) return false;
      const data = (await res.json()) as {
        matched?: boolean;
        provider?: ProviderId;
        session?: string;
        query?: string;
      };
      if (!data.matched) return false;
      if (data.provider === "anime" && data.session) {
        if (searchScope === "all") setSearchScope("current");
        if (provider !== "anime") {
          setProvider("anime");
          syncHash("anime", "replace");
        }
        anime.setQuery("");
        openAnimeDetail(data.session);
        return true;
      }
      if (data.provider === "movies") {
        if (searchScope === "all") setSearchScope("current");
        if (provider !== "movies") {
          setProvider("movies");
          syncHash("movies", "replace");
        }
        const q = data.query || "";
        movies.setQuery(q);
        return true;
      }
    } catch {}
    return false;
  };

  // Upgrade #79: typeahead suggestions (movies uses the BFF suggest endpoint;
  // anime reuses its search titles as a lightweight suggestion source).
  const handleSuggest = useCallback(
    async (term: string): Promise<string[]> => {
      if (isMovies) {
        try {
          const res = await fetch(
            `/api/movies/suggest?q=${encodeURIComponent(term)}`,
            { cache: "no-store" },
          );
          if (!res.ok) return [];
          const data = (await res.json()) as { items?: string[] };
          return data.items || [];
        } catch {
          return [];
        }
      }
      return [];
    },
    [isMovies],
  );

  const handleLaunchBraveAndRetry = async () => {
    const connected = await launchBrave();
    if (connected) {
      if (isMovies) movies.refreshCurrent();
      else anime.refreshCurrent();
      if (searchScope === "all") unified.refresh();
    }
  };

  const handleProviderChangeRef = useRef(handleProviderChange);
  handleProviderChangeRef.current = handleProviderChange;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const activeTag = document.activeElement?.tagName;
      const isTyping =
        activeTag === "INPUT" ||
        activeTag === "TEXTAREA" ||
        activeTag === "SELECT";
      const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

      if (e.key === "/" && !isTyping && !hasModifier) {
        e.preventDefault();
        if (showDockedSearch) {
          dockedInputRef.current?.focus();
        } else {
          heroInputRef.current?.focus();
        }
      } else if (e.key === "?" && !isTyping && !hasModifier) {
        // Upgrade #54: the "?" sheet.
        e.preventDefault();
        setShortcutsOpen(true);
      } else if ((e.key === "q" || e.key === "Q") && !isTyping && !hasModifier) {
        e.preventDefault();
        setSettingsOpen(false);
        setQueueOpen((v) => !v);
      } else if ((e.key === "s" || e.key === "S") && !isTyping && !hasModifier) {
        e.preventDefault();
        setQueueOpen(false);
        setSettingsOpen((v) => !v);
      } else if (e.key === "1" && !isTyping && !hasModifier) {
        // Upgrade #54: 1/2/3 jump between the provider rail tabs.
        e.preventDefault();
        handleProviderChangeRef.current("anime");
      } else if (e.key === "2" && !isTyping && !hasModifier) {
        e.preventDefault();
        handleProviderChangeRef.current("movies");
      } else if (e.key === "3" && !isTyping && !hasModifier) {
        e.preventDefault();
        handleProviderChangeRef.current("all");
      } else if (e.key === "Backspace" && !isTyping && !hasModifier) {
        // Upgrade #54: Backspace returns from a detail view to the grid.
        if (inDetailView) {
          e.preventDefault();
          closeDetail(isMovies ? "movies" : "anime");
        }
      } else if (e.key === "Escape") {
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (queueOpen) setQueueOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [queueOpen, settingsOpen, shortcutsOpen, showDockedSearch, provider, searchScope, inDetailView, isMovies]);

  const { activeJobsCount, totalQueueCount, activePercent } = useMemo(() => {
    const items = snapshot?.items || [];
    const running = items.filter((j) => isActiveJob(j.status));
    const pcts = running
      .map((j) => (j.progress?.percent != null ? j.progress.percent : null))
      .filter((p): p is number => p != null);
    return {
      activeJobsCount: items.filter(
        (j) => isActiveJob(j.status) || j.status === "queued",
      ).length,
      totalQueueCount: items.length,
      activePercent: pcts.length
        ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length)
        : null,
    };
  }, [snapshot?.items]);

  const library = snapshot?.history || [];

  const unifiedResultsNode =
    searchScope === "all" && activeQuery.trim().length > 0 ? (
      <UnifiedSearchSection
        query={activeQuery.trim()}
        animeResults={unified.animeResults}
        movieResults={unified.movieResults}
        searching={unified.searching}
        loadingMore={unified.loadingMore}
        hasMoreMovies={unified.hasMoreMovies}
        issue={unified.issue}
        library={library}
        onSelectAnime={(session) => {
          if (provider !== "anime") {
            setProvider("anime");
          }
          openAnimeDetail(session);
        }}
        onSelectMovie={(session) => {
          if (provider !== "movies") {
            setProvider("movies");
          }
          openMovieDetail(session);
        }}
        onLoadMoreMovies={() => {
          void unified.loadMoreMovies();
        }}
        onRefresh={unified.refresh}
      />
    ) : undefined;

  return (
    <>
      {/* Upgrade #41: the first tab stop skips the whole navbar. */}
      <a className="skip-to-content" href="#main-content">
        Skip to content
      </a>

      <FirnSnowLayer />

      <div className="app-root">
        {!online && (
          /* Upgrade #67: say plainly that the desk lost its server. */
          <div className="offline-banner" role="status" aria-live="polite">
            <span>
              Episode Desk can’t reach its local server. Changes will not save until
              it reconnects.
            </span>
          </div>
        )}

        <Navbar
          provider={provider}
          onProviderChange={handleProviderChange}
          query={activeQuery}
          onQueryChange={handleQueryChange}
          searchScope={searchScope}
          onSearchScopeChange={setSearchScope}
          showDockedSearch={showDockedSearch}
          scrolled={scrollProgress > 0.08}
          activeJobsCount={activeJobsCount}
          totalQueueCount={totalQueueCount}
          activePercent={activePercent}
          queueOpen={queueOpen}
          settingsOpen={settingsOpen}
          dockedInputRef={dockedInputRef}
          onBrandClick={() => {
            if (isMovies) {
              movies.closeItem();
              movies.setQuery("");
            } else {
              anime.closeSeries();
              anime.setQuery("");
            }
            detailOpenRef.current = false;
            syncHash(provider, "replace");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          onToggleQueue={() => {
            setSettingsOpen(false);
            setQueueOpen((v) => !v);
          }}
          onToggleSettings={() => {
            setQueueOpen(false);
            setSettingsOpen((v) => !v);
          }}
          theater={snapshot?.theater || null}
          theaterBusy={theaterBusy}
          suggest={handleSuggest}
          onToggleTheater={(enable) => {
            void toggleTheaterFromNavbar(enable);
          }}
        />

        <main className="main-container" id="main-content">
          {isMovies ? (
            movies.activeSessionSlug ? (
              <MovieSeriesPage
                item={movies.activeItem}
                loading={movies.loadingItem}
                issue={movies.itemIssue}
                preferences={preferences}
                ffmpegAvailable={Boolean(snapshot?.ffmpegAvailable)}
                library={library}
                busy={busy}
                freeDiskBytes={snapshot?.freeDiskBytes}
                onBack={() => closeDetail("movies")}
                onRetryLoad={movies.refreshCurrent}
                onOpenFolder={(folder) => {
                  void openFolder(folder);
                }}
                onFocusVerification={() => {
                  void focusVerificationTab("catalog");
                }}
                onLaunchBrave={() => {
                  void handleLaunchBraveAndRetry();
                }}
                onQueueItems={async (payload) => {
                  // Upgrade #38: keep the user on the page; the toast offers
                  // a one-click "View Queue →" instead of forcing the drawer.
                  const count = await addEpisodes(payload, {
                    onViewQueue: () => {
                      setSettingsOpen(false);
                      setQueueOpen(true);
                    },
                  });
                  return count;
                }}
              />
            ) : (
              <MoviesBrowseView
                query={movies.query}
                onQueryChange={handleQueryChange}
                searchScope={searchScope}
                onSearchScopeChange={setSearchScope}
                unifiedContent={unifiedResultsNode}
                scrollProgress={scrollProgress}
                heroInputRef={heroInputRef}
                featured={movies.featured}
                loadingHome={movies.loadingHome}
                homeIssue={movies.homeIssue}
                searchResults={movies.searchResults}
                searching={movies.searching}
                searchIssue={movies.searchIssue}
                hasMoreSearch={movies.hasMoreSearch}
                loadingMoreSearch={movies.loadingMoreSearch}
                onLoadMoreSearch={() => {
                  void movies.loadMoreSearch();
                }}
                library={library}
                onSelectItem={openMovieDetail}
                onRefresh={movies.retryHome}
                onLaunchBrave={() => {
                  void handleLaunchBraveAndRetry();
                }}
                onFocusVerification={() => {
                  void focusVerificationTab("catalog");
                }}
                fetchStatus={fetchBrowserStatus}
                onResolveUrl={handleResolveUrl}
                onSuggest={handleSuggest}
                onPickSuggestion={(term) => {
                  movies.setQuery(term);
                }}
              />
            )
          ) : anime.activeSessionSlug ? (
            <SeriesPage
              series={anime.activeSeries}
              loading={anime.loadingSeries}
              issue={anime.seriesIssue}
              preferences={preferences}
              library={library}
              busy={busy}
              onBack={() => closeDetail("anime")}
              onRetryLoad={anime.refreshCurrent}
              onOpenFolder={(folder) => {
                void openFolder(folder);
              }}
              watching={Boolean(
                anime.activeSeries &&
                  (snapshot?.watchlist || []).some(
                    (w) =>
                      w.title.toLowerCase() ===
                      anime.activeSeries!.title.toLowerCase(),
                  ),
              )}
              onToggleWatch={() => {
                if (!anime.activeSeries) return;
                const on = (snapshot?.watchlist || []).some(
                  (w) =>
                    w.title.toLowerCase() ===
                    anime.activeSeries!.title.toLowerCase(),
                );
                void queueAction(
                  on ? "watchlist-remove" : "watchlist-add",
                  undefined,
                  {
                    title: anime.activeSeries.title,
                    session: anime.activeSeries.session,
                    quality: preferences.quality,
                    audio: preferences.audio,
                  },
                );
              }}
              onFocusVerification={() => {
                void focusVerificationTab("catalog");
              }}
              onLaunchBrave={() => {
                void handleLaunchBraveAndRetry();
              }}
              onQueueEpisodes={async (payload) => {
                // Upgrade #38: toast with "View Queue →" rather than opening
                // the drawer over the page on every click.
                const count = await addEpisodes(payload, {
                  onViewQueue: () => {
                    setSettingsOpen(false);
                    setQueueOpen(true);
                  },
                });
                return count;
              }}
            />
          ) : (
            <BrowseView
              query={anime.query}
              onQueryChange={handleQueryChange}
              searchScope={searchScope}
              onSearchScopeChange={setSearchScope}
              unifiedContent={unifiedResultsNode}
              scrollProgress={scrollProgress}
              heroInputRef={heroInputRef}
              releases={anime.releases}
              page={anime.page}
              lastPage={anime.lastPage}
              loadingHome={anime.loadingHome}
              homeIssue={anime.homeIssue}
              onPageChange={anime.goToPage}
              searchResults={anime.searchResults}
              searching={anime.searching}
              searchIssue={anime.searchIssue}
              library={library}
              onSelectSeries={openAnimeDetail}
              onRefresh={anime.retryHome}
              onLaunchBrave={() => {
                void handleLaunchBraveAndRetry();
              }}
              onFocusVerification={() => {
                void focusVerificationTab("catalog");
              }}
              fetchStatus={fetchBrowserStatus}
              onResolveUrl={handleResolveUrl}
              watchlist={snapshot?.watchlist || []}
              onToggleWatch={(title, session) => {
                const on = (snapshot?.watchlist || []).some(
                  (w) => w.title.toLowerCase() === title.toLowerCase(),
                );
                void queueAction(on ? "watchlist-remove" : "watchlist-add", undefined, {
                  title,
                  session,
                  quality: preferences.quality,
                  audio: preferences.audio,
                });
              }}
            />
          )}
        </main>
      </div>

      <QueueDrawer
        open={queueOpen}
        snapshot={snapshot}
        busy={busy}
        onClose={() => setQueueOpen(false)}
        onAction={(op, id, extra) => {
          void queueAction(op, id, extra);
        }}
        onRevealFile={(id) => {
          void revealFile(id);
        }}
        onOpenFile={(id) => {
          void openFile(id);
        }}
        onFocusVerification={() => {
          void focusVerificationTab("download");
        }}
        onLaunchBrave={() => {
          void handleLaunchBraveAndRetry();
        }}
        onScanLibrary={() => {
          void scanLibrary();
        }}
        onResumeInterrupted={() => {
          void resumeInterrupted();
        }}
        onOpenFolder={(target) => {
          void openFolder(target);
        }}
        onWritePlaylist={(folder) => {
          void writePlaylist(folder);
        }}
        onCleanupWatched={() => {
          void cleanupWatched();
        }}
        onWatchlistChange={(op, payload) => {
          void queueAction(op, typeof payload?.id === "string" ? payload.id : undefined, payload);
        }}
      />

      <SettingsDrawer
        open={settingsOpen}
        preferences={preferences}
        prefsLoaded={Boolean(snapshot)}
        freeDiskBytes={snapshot?.freeDiskBytes}
        ffmpegAvailable={Boolean(snapshot?.ffmpegAvailable)}
        busy={busy}
        theater={snapshot?.theater || null}
        onToggleTheater={async (enable) => toggleTheater(enable)}
        onRotatePin={async () => rotateTheaterPin()}
        onRevokeTheaterSession={async (id) => revokeTheaterSession(id)}
        onPickFolder={pickFolderPath}
        onClose={() => setSettingsOpen(false)}
        onSave={savePreferences}
      />

      <ShortcutSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {toast && (
        <div
          className={`firn-toast ${toast.tone === "error" ? "error" : ""} ${
            toast.actionLabel ? "has-action" : ""
          }`}
          role="status"
          onMouseEnter={holdToast}
          onMouseLeave={resumeToast}
          onClick={() => {
            if (!toast.actionLabel) dismissToast();
          }}
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="toast-action-btn"
              onClick={(e) => {
                e.stopPropagation();
                toast.onAction?.();
                dismissToast();
              }}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </>
  );
};
