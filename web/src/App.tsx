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
import { OpticalGlassEngine } from "./components/canvas/OpticalGlassEngine";
import { TempleCracksManager } from "./components/canvas/TempleCracksManager";
import { Navbar } from "./components/layout/Navbar";
import { BrowseView } from "./components/browse/BrowseView";
import { SeriesPage } from "./components/series/SeriesPage";
import { MoviesBrowseView } from "./components/movies/MoviesBrowseView";
import { MovieSeriesPage } from "./components/movies/MovieSeriesPage";
import { UnifiedSearchSection } from "./components/search/UnifiedSearchSection";
import { QueueDrawer } from "./components/queue/QueueDrawer";
import { SettingsDrawer, applyTheme } from "./components/settings/SettingsDrawer";
import { ShortcutSheet } from "./components/layout/ShortcutSheet";
import { useElasticPhysics } from "./hooks/useElasticPhysics";
import {
  DEFAULT_APPEARANCE,
  appearanceFor,
  appearanceMapFromPreferences,
  applyAppearance,
} from "./utils/appearance";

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
  uiTheme: "firn",
  theaterAppearance: null,
  uiStyle: DEFAULT_APPEARANCE.uiStyle,
  uiBackdrop: DEFAULT_APPEARANCE.uiBackdrop,
  uiGlassFrost: DEFAULT_APPEARANCE.uiGlassFrost,
  uiBlobbiness: DEFAULT_APPEARANCE.uiBlobbiness,
  uiStoneDepth: DEFAULT_APPEARANCE.uiStoneDepth,
  uiTempleCracks: DEFAULT_APPEARANCE.uiTempleCracks,
};

const EMPTY_WATCHLIST: Array<{ title: string; session?: string }> = [];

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
  // Only the active provider fetches its home feed, and provider-level search
  // is skipped while the unified "All" scope owns the query.
  const anime = useAnimeCatalog(!isMovies, searchScope !== "all");
  const movies = useMoviesCatalog(isMovies, searchScope !== "all");

  const activeQuery = isMovies ? movies.query : anime.query;
  const unified = useUnifiedSearch(searchScope === "all", activeQuery);

  const { scrolled, docked: searchDocked } = useScrollMorph(18, 144);
  useElasticPhysics();
  const [queueOpen, setQueueOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [theaterBusy, setTheaterBusy] = useState<boolean>(false);
  const toggleTheaterFromNavbar = useCallback(
    async (enable: boolean) => {
      setTheaterBusy(true);
      try {
        await toggleTheater(enable);
      } finally {
        setTheaterBusy(false);
      }
    },
    [toggleTheater],
  );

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

  // Material system: once the server snapshot hydrates, apply its saved
  // appearance preferences (the synchronous localStorage mirror booted first).
  const appearanceHydratedRef = useRef(false);
  useEffect(() => {
    if (!snapshot || appearanceHydratedRef.current) return;
    appearanceHydratedRef.current = true;
    let localTheme: "firn" | "nocturne" =
      snapshot.preferences.uiTheme === "nocturne" ? "nocturne" : "firn";
    let hasLocalTheme = false;
    try {
      const saved = window.localStorage.getItem("episode-desk-theme");
      if (saved != null) {
        hasLocalTheme = true;
        localTheme = saved === "nocturne" ? "nocturne" : "firn";
      }
    } catch {}
    const map = appearanceMapFromPreferences(snapshot.preferences);
    applyAppearance(
      appearanceFor(map, localTheme, snapshot.preferences.uiStyle),
    );
    if (!hasLocalTheme && snapshot.preferences.uiTheme === "nocturne") {
      applyTheme("nocturne");
    }
  }, [snapshot]);

  const { activeJobsCount, runningCount, waitingCount, totalQueueCount, activePercent } = useMemo(() => {
    const items = snapshot?.items || [];
    const running = items.filter((j) => isActiveJob(j.status));
    const pcts = running
      .map((j) => (j.progress?.percent != null ? j.progress.percent : null))
      .filter((p): p is number => p != null);
    const waiting = items.filter((j) => j.status === "queued").length;
    return {
      activeJobsCount: running.length + waiting,
      runningCount: running.length,
      waitingCount: waiting,
      totalQueueCount: items.length,
      activePercent: pcts.length
        ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length)
        : null,
    };
  }, [snapshot?.items]);

  // Upgrade #53: the tab title carries live progress, so a background tab
  // still tells you what the desk is doing.
  useEffect(() => {
    if (runningCount > 0) {
      document.title = `(${runningCount} downloading) Episode Desk`;
    } else if (waitingCount > 0) {
      document.title = `(${waitingCount} queued) Episode Desk`;
    } else {
      document.title = "Episode Desk";
    }
  }, [runningCount, waitingCount]);

  const preferences = snapshot?.preferences || FALLBACK_PREFS;

  // Upgrade #63: desktop OS notifications when a background download hits a
  // verification check or the queue finishes. Opt-in via Settings.
  // Keyed on a lightweight status signature so progress-only ticks never
  // rebuild the previous-status map.
  const queueStatusSignature = useMemo(
    () => (snapshot?.items || []).map((i) => `${i.id}:${i.status}`).join("|"),
    [snapshot?.items],
  );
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueStatusSignature, preferences.desktopNotifications]);

  const heroInputRef = useRef<HTMLInputElement | null>(null);
  const dockedInputRef = useRef<HTMLInputElement | null>(null);

  // Upgrade #36: remember where the grid was scrolled before opening a detail.
  const gridScrollRef = useRef<number>(0);
  const detailOpenRef = useRef<boolean>(false);

  const syncHash = useCallback(
    (targetProvider: ProviderId, mode: "push" | "replace" = "replace") => {
      const nextHash = targetProvider === "movies" ? "#movies" : "";
      const url = nextHash || window.location.pathname + window.location.search;
      try {
        if (mode === "push") window.history.pushState(null, "", url);
        else window.history.replaceState(null, "", url);
      } catch {}
    },
    [],
  );

  // Upgrade #35 + #36: browser history for provider tabs AND detail views.
  // Hash shapes: #anime/<session>, #movies/<session>, #movies (grid), # (anime grid).
  const pushDetailHash = useCallback((targetProvider: ProviderId, session: string) => {
    const hash = targetProvider === "movies" ? `#movies/${encodeURIComponent(session)}` : `#anime/${encodeURIComponent(session)}`;
    try {
      window.history.pushState({ detail: true }, "", hash);
    } catch {}
  }, []);

  const { openSeries: openAnimeSeries, closeSeries: closeAnimeSeries } = anime;
  const { openItem: openMovieItem, closeItem: closeMovieItem } = movies;
  const { activeSessionSlug: animeActiveSlug } = anime;
  const { activeSessionSlug: movieActiveSlug } = movies;
  const { setQuery: setAnimeQuery, query: animeQuery, retryHome: retryAnimeHome } = anime;
  const { setQuery: setMovieQuery, query: movieQuery, retryHome: retryMovieHome } = movies;

  const openAnimeDetail = useCallback(
    (session: string) => {
      if (!detailOpenRef.current) gridScrollRef.current = window.scrollY;
      detailOpenRef.current = true;
      void openAnimeSeries(session);
      pushDetailHash("anime", session);
    },
    [openAnimeSeries, pushDetailHash],
  );

  const openMovieDetail = useCallback(
    (session: string) => {
      if (!detailOpenRef.current) gridScrollRef.current = window.scrollY;
      detailOpenRef.current = true;
      void openMovieItem(session);
      pushDetailHash("movies", session);
    },
    [openMovieItem, pushDetailHash],
  );

  const closeDetail = useCallback(
    (targetProvider: ProviderId) => {
      if (targetProvider === "movies") closeMovieItem();
      else closeAnimeSeries();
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
    },
    [closeAnimeSeries, closeMovieItem, syncHash],
  );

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
        if (movieActiveSlug !== session) void openMovieItem(session);
      } else if (animeActiveSlug !== session) {
        void openAnimeSeries(session);
      }
      return;
    }
    // No detail in the hash: close any open detail and show the grid.
    if (movieActiveSlug) closeMovieItem();
    if (animeActiveSlug) closeAnimeSeries();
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
    if (nextProvider === "movies") void openMovieItem(session);
    else void openAnimeSeries(session);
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
  }, [provider, movieActiveSlug, animeActiveSlug]);

  const handleProviderChange = useCallback(
    (next: RailValue) => {
      // Upgrade #19: "All" is the unified search scope inside the provider rail.
      if (next === "all") {
        if (searchScope !== "all") {
          setSearchScope("all");
          // Migrate the query to whichever provider holds the current text.
          if (provider === "movies" && !movieQuery && animeQuery) {
            setMovieQuery(animeQuery);
          } else if (provider === "anime" && !animeQuery && movieQuery) {
            setAnimeQuery(movieQuery);
          }
        }
        return;
      }
      const target = next as ProviderId;
      if (searchScope === "all") {
        setSearchScope("current");
        if (target === "movies" && !movieQuery && animeQuery) setMovieQuery(animeQuery);
        if (target === "anime" && !animeQuery && movieQuery) setAnimeQuery(movieQuery);
      }
      if (target === provider) return;
      // A fresh provider visit must never inherit the other provider's failure
      // panel. Clearing here is what makes switching tabs feel instant and clean.
      if (target === "movies") retryMovieHome();
      else retryAnimeHome();
      setProvider(target);
      detailOpenRef.current = false;
      syncHash(target, "replace");
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [
      animeQuery,
      movieQuery,
      provider,
      retryAnimeHome,
      retryMovieHome,
      searchScope,
      setAnimeQuery,
      setMovieQuery,
      syncHash,
    ],
  );

  const inDetailView = isMovies
    ? Boolean(movieActiveSlug)
    : Boolean(animeActiveSlug);
  const showDockedSearch = inDetailView || searchDocked;

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      if (isMovies) {
        setMovieQuery(nextQuery);
        if (movieActiveSlug && nextQuery.trim().length > 0) {
          closeMovieItem();
          detailOpenRef.current = false;
          syncHash("movies", "replace");
        }
      } else {
        setAnimeQuery(nextQuery);
        if (animeActiveSlug && nextQuery.trim().length > 0) {
          closeAnimeSeries();
          detailOpenRef.current = false;
          syncHash("anime", "replace");
        }
      }
    },
    [
      animeActiveSlug,
      closeAnimeSeries,
      closeMovieItem,
      isMovies,
      movieActiveSlug,
      setAnimeQuery,
      setMovieQuery,
      syncHash,
    ],
  );

  // Upgrade #64: smart URL paste — ask the server to resolve the link, then
  // open the title (or switch provider + search) in one step.
  const handleResolveUrl = useCallback(
    async (rawUrl: string): Promise<boolean> => {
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
          setAnimeQuery("");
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
          setMovieQuery(q);
          return true;
        }
      } catch {}
      return false;
    },
    [openAnimeDetail, provider, searchScope, setAnimeQuery, setMovieQuery, syncHash],
  );

  // Upgrade #79: typeahead suggestions (movies uses the BFF suggest endpoint;
  // anime reuses its search titles as a lightweight suggestion source).
  // Small TTL cache + abort of superseded requests keeps typing snappy.
  const suggestCacheRef = useRef(new Map<string, { at: number; items: string[] }>());
  const handleSuggest = useCallback(
    async (term: string): Promise<string[]> => {
      if (!isMovies) return [];
      const key = term.trim().toLowerCase();
      if (!key) return [];
      const cached = suggestCacheRef.current.get(key);
      if (cached && Date.now() - cached.at < 60_000) return cached.items;
      // Each caller owns its request: aborting a shared controller would cancel
      // another input's in-flight typeahead (hero vs docked navbar search).
      try {
        const res = await fetch(
          `/api/movies/suggest?q=${encodeURIComponent(term)}`,
          { cache: "no-store" },
        );
        if (!res.ok) return [];
        const data = (await res.json()) as { items?: string[] };
        const items = data.items || [];
        suggestCacheRef.current.set(key, { at: Date.now(), items });
        if (suggestCacheRef.current.size > 40) {
          const oldest = suggestCacheRef.current.keys().next().value;
          if (oldest !== undefined) suggestCacheRef.current.delete(oldest);
        }
        return items;
      } catch {
        return [];
      }
    },
    [isMovies],
  );

  const handleLaunchBraveAndRetry = useCallback(async () => {
    const connected = await launchBrave();
    if (connected) {
      if (isMovies) movies.refreshCurrent();
      else anime.refreshCurrent();
      if (searchScope === "all") unified.refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    anime.refreshCurrent,
    isMovies,
    launchBrave,
    movies.refreshCurrent,
    searchScope,
    unified.refresh,
  ]);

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
  }, [queueOpen, settingsOpen, shortcutsOpen, showDockedSearch, provider, searchScope, inDetailView, isMovies, closeDetail]);

  const library = snapshot?.history || [];
  const watchlist = snapshot?.watchlist || EMPTY_WATCHLIST;

  // Stable handlers passed down to memoized views.
  const onBrandClick = useCallback(() => {
    if (isMovies) {
      closeMovieItem();
      setMovieQuery("");
    } else {
      closeAnimeSeries();
      setAnimeQuery("");
    }
    detailOpenRef.current = false;
    syncHash(provider, "replace");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [closeAnimeSeries, closeMovieItem, isMovies, provider, setAnimeQuery, setMovieQuery, syncHash]);

  const onToggleQueue = useCallback(() => {
    setSettingsOpen(false);
    setQueueOpen((v) => !v);
  }, []);

  const onToggleSettings = useCallback(() => {
    setQueueOpen(false);
    setSettingsOpen((v) => !v);
  }, []);

  const onToggleQueueClose = useCallback(() => setQueueOpen(false), []);
  const onToggleSettingsClose = useCallback(() => setSettingsOpen(false), []);

  const onBackFromMovies = useCallback(() => closeDetail("movies"), [closeDetail]);
  const onBackFromAnime = useCallback(() => closeDetail("anime"), [closeDetail]);
  const onCloseShortcuts = useCallback(() => setShortcutsOpen(false), []);

  const onToggleTheater = useCallback(
    (enable: boolean) => {
      void toggleTheaterFromNavbar(enable);
    },
    [toggleTheaterFromNavbar],
  );

  const onOpenFolder = useCallback(
    (target: string | { title: string; season?: number; isMovie?: boolean }) => {
      void openFolder(target);
    },
    [openFolder],
  );

  const onFocusVerification = useCallback(
    (source: "catalog" | "download") => {
      void focusVerificationTab(source);
    },
    [focusVerificationTab],
  );

  const openQueueFromToast = useCallback(() => {
    setSettingsOpen(false);
    setQueueOpen(true);
  }, []);

  const onQueueItems = useCallback(
    async (payload: Parameters<typeof addEpisodes>[0]) => {
      // Upgrade #38: keep the user on the page; the toast offers
      // a one-click "View Queue →" instead of forcing the drawer.
      return await addEpisodes(payload, { onViewQueue: openQueueFromToast });
    },
    [addEpisodes, openQueueFromToast],
  );

  const onFocusVerificationCatalog = useCallback(() => onFocusVerification("catalog"), [onFocusVerification]);
  const onFocusVerificationDownload = useCallback(() => onFocusVerification("download"), [onFocusVerification]);
  const onLaunchBrave = useCallback(() => {
    void handleLaunchBraveAndRetry();
  }, [handleLaunchBraveAndRetry]);

  const onLoadMoreSearch = useCallback(() => {
    void movies.loadMoreSearch();
  }, [movies.loadMoreSearch]);

  const onLoadMoreMovies = useCallback(() => {
    void unified.loadMoreMovies();
  }, [unified.loadMoreMovies]);

  const onSelectUnifiedAnime = useCallback(
    (session: string) => {
      if (provider !== "anime") {
        setProvider("anime");
        // Unified results use the active provider's query; carry it across so
        // closing the detail still shows the user's search.
        if (!animeQuery && movieQuery) setAnimeQuery(movieQuery);
      }
      openAnimeDetail(session);
    },
    [animeQuery, movieQuery, openAnimeDetail, provider, setAnimeQuery],
  );
  const onSelectUnifiedMovie = useCallback(
    (session: string) => {
      if (provider !== "movies") {
        setProvider("movies");
        if (!movieQuery && animeQuery) setMovieQuery(animeQuery);
      }
      openMovieDetail(session);
    },
    [animeQuery, movieQuery, openMovieDetail, provider, setMovieQuery],
  );

  const unifiedResultsNode = useMemo(
    () =>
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
          onSelectAnime={onSelectUnifiedAnime}
          onSelectMovie={onSelectUnifiedMovie}
          onLoadMoreMovies={onLoadMoreMovies}
          onRefresh={unified.refresh}
        />
      ) : undefined,
    [
      activeQuery,
      library,
      onLoadMoreMovies,
      onSelectUnifiedAnime,
      onSelectUnifiedMovie,
      searchScope,
      unified.animeResults,
      unified.hasMoreMovies,
      unified.issue,
      unified.loadingMore,
      unified.movieResults,
      unified.refresh,
      unified.searching,
    ],
  );

  const animeActiveSeries = anime.activeSeries;
  const animeWatching = useMemo(
    () =>
      Boolean(
        animeActiveSeries &&
          watchlist.some(
            (w) => w.title.toLowerCase() === animeActiveSeries.title.toLowerCase(),
          ),
      ),
    [animeActiveSeries, watchlist],
  );
  const onToggleAnimeWatch = useCallback(() => {
    if (!animeActiveSeries) return;
    const on = watchlist.some(
      (w) => w.title.toLowerCase() === animeActiveSeries.title.toLowerCase(),
    );
    void queueAction(on ? "watchlist-remove" : "watchlist-add", undefined, {
      title: animeActiveSeries.title,
      session: animeActiveSeries.session,
      quality: preferences.quality,
      audio: preferences.audio,
    });
  }, [animeActiveSeries, preferences.audio, preferences.quality, queueAction, watchlist]);

  const onToggleWatchTitle = useCallback(
    (title: string, session: string) => {
      const on = watchlist.some((w) => w.title.toLowerCase() === title.toLowerCase());
      void queueAction(on ? "watchlist-remove" : "watchlist-add", undefined, {
        title,
        session,
        quality: preferences.quality,
        audio: preferences.audio,
      });
    },
    [preferences.audio, preferences.quality, queueAction, watchlist],
  );

  const onQueueDrawerAction = useCallback(
    (op: Parameters<typeof queueAction>[0], id?: string, extra?: Record<string, unknown>) => {
      void queueAction(op, id, extra);
    },
    [queueAction],
  );
  const onRevealFile = useCallback(
    (id: string) => {
      void revealFile(id);
    },
    [revealFile],
  );
  const onOpenFile = useCallback(
    (id: string) => {
      void openFile(id);
    },
    [openFile],
  );
  const onScanLibrary = useCallback(() => {
    void scanLibrary();
  }, [scanLibrary]);
  const onResumeInterrupted = useCallback(() => {
    void resumeInterrupted();
  }, [resumeInterrupted]);
  const onWritePlaylist = useCallback(
    (folder: string) => {
      void writePlaylist(folder);
    },
    [writePlaylist],
  );
  const onCleanupWatched = useCallback(() => {
    void cleanupWatched();
  }, [cleanupWatched]);
  const onWatchlistChange = useCallback(
    (op: Parameters<typeof queueAction>[0], payload?: Record<string, unknown>) => {
      void queueAction(op, typeof payload?.id === "string" ? payload.id : undefined, payload);
    },
    [queueAction],
  );

  return (
    <>
      {/* Upgrade #41: the first tab stop skips the whole navbar. */}
      <a className="skip-to-content" href="#main-content">
        Skip to content
      </a>

      <FirnSnowLayer scrolled={scrolled} detailOpen={inDetailView || queueOpen || settingsOpen} />
      <OpticalGlassEngine />
      <TempleCracksManager />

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
          scrolled={scrolled}
          activeJobsCount={activeJobsCount}
          totalQueueCount={totalQueueCount}
          activePercent={activePercent}
          queueOpen={queueOpen}
          settingsOpen={settingsOpen}
          dockedInputRef={dockedInputRef}
          onBrandClick={onBrandClick}
          onToggleQueue={onToggleQueue}
          onToggleSettings={onToggleSettings}
          theater={snapshot?.theater || null}
          theaterBusy={theaterBusy}
          suggest={handleSuggest}
          onToggleTheater={onToggleTheater}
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
                onBack={onBackFromMovies}
                onRetryLoad={movies.refreshCurrent}
                onOpenFolder={onOpenFolder}
                onFocusVerification={onFocusVerificationCatalog}
                onLaunchBrave={onLaunchBrave}
                onQueueItems={onQueueItems}
              />
            ) : (
              <MoviesBrowseView
                query={movies.query}
                onQueryChange={handleQueryChange}
                searchScope={searchScope}
                onSearchScopeChange={setSearchScope}
                unifiedContent={unifiedResultsNode}
                heroInputRef={heroInputRef}
                featured={movies.featured}
                loadingHome={movies.loadingHome}
                homeIssue={movies.homeIssue}
                searchResults={movies.searchResults}
                searching={movies.searching}
                searchIssue={movies.searchIssue}
                hasMoreSearch={movies.hasMoreSearch}
                loadingMoreSearch={movies.loadingMoreSearch}
                onLoadMoreSearch={onLoadMoreSearch}
                library={library}
                onSelectItem={openMovieDetail}
                onRefresh={movies.retryHome}
                onLaunchBrave={onLaunchBrave}
                onFocusVerification={onFocusVerificationCatalog}
                fetchStatus={fetchBrowserStatus}
                onResolveUrl={handleResolveUrl}
                onSuggest={handleSuggest}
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
              onBack={onBackFromAnime}
              onRetryLoad={anime.refreshCurrent}
              onOpenFolder={onOpenFolder}
              watching={animeWatching}
              onToggleWatch={onToggleAnimeWatch}
              onFocusVerification={onFocusVerificationCatalog}
              onLaunchBrave={onLaunchBrave}
              onQueueEpisodes={onQueueItems}
            />
          ) : (
            <BrowseView
              query={anime.query}
              onQueryChange={handleQueryChange}
              searchScope={searchScope}
              onSearchScopeChange={setSearchScope}
              unifiedContent={unifiedResultsNode}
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
              onLaunchBrave={onLaunchBrave}
              onFocusVerification={onFocusVerificationCatalog}
              fetchStatus={fetchBrowserStatus}
              onResolveUrl={handleResolveUrl}
              watchlist={watchlist}
              onToggleWatch={onToggleWatchTitle}
            />
          )}
        </main>
      </div>

      <QueueDrawer
        open={queueOpen}
        snapshot={snapshot}
        busy={busy}
        onClose={onToggleQueueClose}
        onAction={onQueueDrawerAction}
        onRevealFile={onRevealFile}
        onOpenFile={onOpenFile}
        onFocusVerification={onFocusVerificationDownload}
        onLaunchBrave={onLaunchBrave}
        onScanLibrary={onScanLibrary}
        onResumeInterrupted={onResumeInterrupted}
        onOpenFolder={onOpenFolder}
        onWritePlaylist={onWritePlaylist}
        onCleanupWatched={onCleanupWatched}
        onWatchlistChange={onWatchlistChange}
      />

      <SettingsDrawer
        open={settingsOpen}
        preferences={preferences}
        prefsLoaded={Boolean(snapshot)}
        freeDiskBytes={snapshot?.freeDiskBytes}
        ffmpegAvailable={Boolean(snapshot?.ffmpegAvailable)}
        busy={busy}
        theater={snapshot?.theater || null}
        onToggleTheater={toggleTheater}
        onRotatePin={rotateTheaterPin}
        onRevokeTheaterSession={revokeTheaterSession}
        onPickFolder={pickFolderPath}
        onClose={onToggleSettingsClose}
        onSave={savePreferences}
      />

      <ShortcutSheet open={shortcutsOpen} onClose={onCloseShortcuts} />

      {toast && (
        <div
          className={`firn-toast ${toast.tone === "error" ? "error" : ""} ${
            toast.actionLabel ? "has-action" : ""
          }`}
          data-refract-lens="card"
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
