import React, { useEffect, useMemo, useRef, useState } from "react";
import type { DeskPreferences } from "./types/queue";
import { isActiveJob } from "./utils/episodes";
import { useDeskState } from "./hooks/useDeskState";
import { useAnimeCatalog } from "./hooks/useAnimeCatalog";
import { useScrollMorph } from "./hooks/useScrollMorph";
import { FirnSnowLayer } from "./components/canvas/FirnSnowLayer";
import { Navbar } from "./components/layout/Navbar";
import { BrowseView } from "./components/browse/BrowseView";
import { SeriesPage } from "./components/series/SeriesPage";
import { QueueDrawer } from "./components/queue/QueueDrawer";
import { SettingsDrawer } from "./components/settings/SettingsDrawer";

const FALLBACK_PREFS: DeskPreferences = {
  browserMode: "automated",
  quality: 1080,
  audio: "sub",
  fallback: true,
  folder: "",
  organize: true,
  onError: "pause",
};

export const App: React.FC = () => {
  const {
    snapshot,
    busy,
    toast,
    dismissToast,
    addEpisodes,
    queueAction,
    savePreferences,
    importManualVideo,
  } = useDeskState();

  const {
    page,
    lastPage,
    releases,
    loadingHome,
    homeIssue,
    goToPage,
    query,
    setQuery,
    searchResults,
    searching,
    searchIssue,
    activeSessionSlug,
    activeSeries,
    loadingSeries,
    seriesIssue,
    openSeries,
    closeSeries,
    refreshCurrent,
  } = useAnimeCatalog();

  const { progress: scrollProgress, docked: searchDocked } = useScrollMorph(18, 144);
  const [queueOpen, setQueueOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);

  const heroInputRef = useRef<HTMLInputElement | null>(null);
  const dockedInputRef = useRef<HTMLInputElement | null>(null);

  const inSeriesView = Boolean(activeSessionSlug);
  const showDockedSearch = inSeriesView || searchDocked;

  // Typing in docked search while on an Anime Page smoothly returns to search results
  const handleQueryChange = (nextQuery: string) => {
    setQuery(nextQuery);
    if (inSeriesView && nextQuery.trim().length > 0) {
      closeSeries();
    }
  };

  // Global keyboard shortcuts: '/' focuses active search bar, 'Escape' closes drawers
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const activeTag = document.activeElement?.tagName;
      const isTyping =
        activeTag === "INPUT" ||
        activeTag === "TEXTAREA" ||
        activeTag === "SELECT";

      if (e.key === "/" && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (showDockedSearch) {
          dockedInputRef.current?.focus();
        } else {
          heroInputRef.current?.focus();
        }
      } else if (e.key === "Escape") {
        if (queueOpen) setQueueOpen(false);
        else if (settingsOpen) setSettingsOpen(false);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [queueOpen, settingsOpen, showDockedSearch]);

  const { activeJobsCount, totalQueueCount } = useMemo(() => {
    const items = snapshot?.items || [];
    return {
      activeJobsCount: items.filter((j) => isActiveJob(j.status) || j.status === "queued").length,
      totalQueueCount: items.length,
    };
  }, [snapshot?.items]);

  const preferences = snapshot?.preferences || FALLBACK_PREFS;
  const library = snapshot?.history || [];

  return (
    <>
      <FirnSnowLayer />

      <div className="app-root">
        <Navbar
          query={query}
          onQueryChange={handleQueryChange}
          showDockedSearch={showDockedSearch}
          scrolled={scrollProgress > 0.08}
          activeJobsCount={activeJobsCount}
          totalQueueCount={totalQueueCount}
          queueOpen={queueOpen}
          settingsOpen={settingsOpen}
          dockedInputRef={dockedInputRef}
          onBrandClick={() => {
            closeSeries();
            setQuery("");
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
        />

        <main className="main-container">
          {inSeriesView ? (
            <SeriesPage
              series={activeSeries}
              loading={loadingSeries}
              issue={seriesIssue}
              preferences={preferences}
              library={library}
              busy={busy}
              onBack={closeSeries}
              onRetryLoad={refreshCurrent}
              onQueueEpisodes={async (payload) => {
                const count = await addEpisodes(payload);
                if (count > 0) {
                  setQueueOpen(true);
                }
                return count;
              }}
            />
          ) : (
            <BrowseView
              query={query}
              onQueryChange={handleQueryChange}
              scrollProgress={scrollProgress}
              heroInputRef={heroInputRef}
              releases={releases}
              page={page}
              lastPage={lastPage}
              loadingHome={loadingHome}
              homeIssue={homeIssue}
              onPageChange={goToPage}
              searchResults={searchResults}
              searching={searching}
              searchIssue={searchIssue}
              library={library}
              onSelectSeries={(session) => {
                void openSeries(session);
              }}
              onRefresh={refreshCurrent}
            />
          )}
        </main>
      </div>

      <QueueDrawer
        open={queueOpen}
        snapshot={snapshot}
        busy={busy}
        onClose={() => setQueueOpen(false)}
        onAction={(op, id) => {
          void queueAction(op, id);
        }}
        onManualImport={importManualVideo}
      />

      <SettingsDrawer
        open={settingsOpen}
        preferences={preferences}
        busy={busy}
        onClose={() => setSettingsOpen(false)}
        onSave={savePreferences}
      />

      {toast && (
        <div
          className={`firn-toast ${toast.tone === "error" ? "error" : ""}`}
          role="status"
          onClick={dismissToast}
        >
          <span>{toast.message}</span>
        </div>
      )}
    </>
  );
};
