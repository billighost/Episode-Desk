import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  ExternalLink,
  FolderOpen,
  RefreshCw,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import type { CatalogIssue, SeriesDetail } from "../../types/anime";
import type {
  AudioTrack,
  DeskPreferences,
  LibraryEntry,
  VideoQuality,
} from "../../types/queue";
import type { QueueBatchPayload } from "../../hooks/useDeskState";
import {
  parseEpisodeExpression,
  serializeEpisodeSet,
} from "../../utils/episodes";
import { EpisodeMatrix } from "./EpisodeMatrix";
import { SafeImage } from "../ui/SafeImage";

interface SeriesPageProps {
  series: SeriesDetail | null;
  loading: boolean;
  issue: CatalogIssue | null;
  preferences: DeskPreferences;
  library: LibraryEntry[];
  busy: boolean;
  onBack: () => void;
  onRetryLoad: () => void;
  onFocusVerification?: () => void;
  onLaunchBrave?: () => void;
  onOpenFolder?: (target: { title: string; season?: number; isMovie?: boolean }) => void;
  /** Upgrade #80: auto-queue new episodes for this airing series. */
  watching?: boolean;
  onToggleWatch?: () => void;
  onQueueEpisodes: (payload: QueueBatchPayload) => Promise<number>;
}

const QUALITIES: VideoQuality[] = [1080, 720, 480, 360];

const SeriesPageInner: React.FC<SeriesPageProps> = ({
  series,
  loading,
  issue,
  preferences,
  library,
  busy,
  onBack,
  onRetryLoad,
  onFocusVerification,
  onLaunchBrave,
  onOpenFolder,
  watching = false,
  onToggleWatch,
  onQueueEpisodes,
}) => {
  const [rangeInput, setRangeInput] = useState<string>("");
  const [selectedSet, setSelectedSet] = useState<Set<number>>(new Set());
  const [lastClickedEp, setLastClickedEp] = useState<number | null>(null);
  // Refs mirror selection state so memoized episode tiles can receive stable
  // callbacks that still read the latest selection.
  const selectedRef = useRef<Set<number>>(selectedSet);
  selectedRef.current = selectedSet;
  const lastClickedRef = useRef<number | null>(lastClickedEp);
  lastClickedRef.current = lastClickedEp;
  const [quality, setQuality] = useState<VideoQuality>(preferences.quality);
  const [audio, setAudio] = useState<AudioTrack>(preferences.audio);
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [expandSynopsis, setExpandSynopsis] = useState<boolean>(false);
  // Upgrade #21: compact options popover for Fallback.
  const [optionsOpen, setOptionsOpen] = useState<boolean>(false);
  // Upgrade #23: slim the sticky dock once the grid scrolls under it.
  const [slimDock, setSlimDock] = useState<boolean>(false);
  const [submitHint, setSubmitHint] = useState<string>("");
  const optionsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setQuality(preferences.quality);
    setAudio(preferences.audio);
    setFallback(preferences.fallback);
  }, [preferences.audio, preferences.fallback, preferences.quality]);

  // Quality availability for the selected audio track. Null/empty list means
  // the site did not report options, so every quality stays selectable.
  const availableSet = useMemo(() => {
    const list = series?.availableQualities;
    if (!Array.isArray(list) || list.length === 0) return null;
    const trackKey = audio === "dub" ? "dub" : "sub";
    const forTrack = list.filter((q) => Boolean(q[trackKey]));
    const effective = forTrack.length ? forTrack : list;
    return new Set(effective.map((q) => Number(q.resolution)));
  }, [series?.availableQualities, audio]);

  const isQualityAvailable = (q: VideoQuality) =>
    !availableSet || availableSet.has(q);

  // Keep the selected quality on an available option whenever availability or
  // the audio track changes (prefer the highest at or below the preference).
  useEffect(() => {
    if (!availableSet) return;
    if (availableSet.has(quality)) return;
    const enabled = QUALITIES.filter((q) => availableSet.has(q));
    if (!enabled.length) return;
    const preferred =
      enabled.find((q) => q <= preferences.quality) || enabled[0];
    setQuality(preferred);
  }, [availableSet, quality, preferences.quality]);

  const { savedSet, missingSet } = useMemo(() => {
    const saved = new Set<number>();
    const missing = new Set<number>();
    if (!series) return { savedSet: saved, missingSet: missing };
    const targetTitle = series.title.trim().toLowerCase();
    for (const entry of library) {
      if (entry.title.trim().toLowerCase() !== targetTitle) continue;
      if (entry.fileMissing) {
        missing.add(entry.episode);
      } else {
        saved.add(entry.episode);
        missing.delete(entry.episode);
      }
    }
    return { savedSet: saved, missingSet: missing };
  }, [library, series]);

  // Unaired placeholder episodes can never be downloaded or selected.
  const availableNumbers = useMemo(() => {
    if (!series) return new Set<number>();
    return new Set(
      series.episodes.filter((ep) => !ep.unaired).map((ep) => ep.number),
    );
  }, [series]);

  const unairedCount = useMemo(
    () => (series ? series.episodes.filter((ep) => ep.unaired).length : 0),
    [series],
  );


  useEffect(() => {
    setExpandSynopsis(false);
    setLastClickedEp(null);
    setSelectedSet(new Set());
    setRangeInput("");
    setSubmitHint("");
  }, [series?.session]);

  // Upgrade #23: auto-slim the sticky selection dock on scroll.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      setSlimDock(window.scrollY > 220);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  // Upgrade #21: close the options popover on outside click / Escape.
  useEffect(() => {
    if (!optionsOpen) return;
    function onDown(e: MouseEvent) {
      if (!optionsRef.current?.contains(e.target as Node)) setOptionsOpen(false);
    }
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setOptionsOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [optionsOpen]);

  const parsed = useMemo(
    () =>
      parseEpisodeExpression(
        rangeInput,
        availableNumbers.size ? availableNumbers : undefined,
      ),
    [availableNumbers, rangeInput],
  );

  const handleRangeChange = (value: string) => {
    setRangeInput(value);
    const res = parseEpisodeExpression(
      value,
      availableNumbers.size ? availableNumbers : undefined,
    );
    if (!res.error) {
      selectedRef.current = res.set;
      setSelectedSet(res.set);
    }
  };

  const handleToggleEpisode = useCallback(
    (epNum: number, shiftKey: boolean) => {
      const prev = selectedRef.current;
      const next = new Set(prev);
      const last = lastClickedRef.current;
      if (shiftKey && last !== null) {
        const low = Math.min(last, epNum);
        const high = Math.max(last, epNum);
        for (let n = low; n <= high; n++) {
          if (!availableNumbers.size || availableNumbers.has(n)) {
            next.add(n);
          }
        }
      } else if (next.has(epNum)) {
        next.delete(epNum);
      } else {
        next.add(epNum);
      }
      selectedRef.current = next;
      lastClickedRef.current = epNum;
      setSelectedSet(next);
      setLastClickedEp(epNum);
      setRangeInput(serializeEpisodeSet(next));
    },
    [availableNumbers],
  );

  const handleDragPaint = useCallback((epNum: number, mode: "add" | "remove") => {
    const prev = selectedRef.current;
    if (
      (mode === "add" && prev.has(epNum)) ||
      (mode === "remove" && !prev.has(epNum))
    ) {
      return;
    }
    const next = new Set(prev);
    if (mode === "add") next.add(epNum);
    else next.delete(epNum);
    selectedRef.current = next;
    setSelectedSet(next);
    setRangeInput(serializeEpisodeSet(next));
  }, []);

  const selectAll = () => {
    if (!series) return;
    const all = new Set(
      series.episodes.filter((e) => !e.unaired).map((e) => e.number),
    );
    selectedRef.current = all;
    setSelectedSet(all);
    setRangeInput(serializeEpisodeSet(all));
  };

  const selectUnsaved = () => {
    if (!series) return;
    const unsaved = new Set(
      series.episodes
        .filter((e) => !e.unaired && !savedSet.has(e.number))
        .map((e) => e.number),
    );
    selectedRef.current = unsaved;
    setSelectedSet(unsaved);
    setRangeInput(serializeEpisodeSet(unsaved));
  };

  const clearSelection = () => {
    selectedRef.current = new Set();
    setSelectedSet(new Set());
    setRangeInput("");
    setLastClickedEp(null);
    lastClickedRef.current = null;
  };

  const selectedCount = selectedSet.size;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!series || !selectedCount || parsed.error || busy) return;
    const expr = serializeEpisodeSet(selectedSet);
    const episodeUrls: Record<string, string> = {};
    for (const ep of series.episodes) {
      if (selectedSet.has(ep.number) && ep.playUrl) {
        episodeUrls[String(ep.number)] = ep.playUrl;
      }
    }

    const added = await onQueueEpisodes({
      title: series.title,
      episodes: expr,
      quality,
      audio,
      fallback,
      catalogueUrl: series.catalogueUrl,
      poster: series.poster,
      episodeUrls,
    });
    if (added > 0) {
      clearSelection();
    }
  };

  if (loading && !series) {
    return (
      <div className="series-view">
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          Back
        </button>
        <div className="series-banner" aria-hidden="true">
          <div className="series-poster-wrap skeleton-pulse" />
          <div>
            <div
              className="skeleton-pulse"
              style={{ height: 34, width: "58%", marginBottom: 14 }}
            />
            <div
              className="skeleton-pulse"
              style={{ height: 14, width: "32%", marginBottom: 22 }}
            />
            <div
              className="skeleton-pulse"
              style={{ height: 13, width: "86%", marginBottom: 8 }}
            />
            <div className="skeleton-pulse" style={{ height: 13, width: "74%" }} />
          </div>
        </div>
        <div className="episode-matrix-grid" aria-hidden="true">
          {Array.from({ length: 24 }).map((_, idx) => (
            <div key={idx} className="ep-tile skeleton-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (issue || !series) {
    const isVerify = issue?.code === "VERIFICATION_REQUIRED";
    const isBraveOff = issue?.code === "BRAVE_SESSION_UNAVAILABLE";
    return (
      <div className="series-view">
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          Back
        </button>
        <div className="notice-slab">
          <h3>Could not open series</h3>
          <p>{issue?.message || "Series details were unavailable."}</p>
          <div className="notice-slab-actions">
            {isVerify && onFocusVerification && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={onFocusVerification}
              >
                <ExternalLink size={14} />
                Bring Verification Tab to Front
              </button>
            )}
            {isBraveOff && onLaunchBrave && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={onLaunchBrave}
              >
                <ExternalLink size={14} />
                Launch Brave
              </button>
            )}
            <button
              type="button"
              className="firn-btn-primary"
              onClick={onRetryLoad}
            >
              <RefreshCw size={15} />
              Retry
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="series-view">
      <button type="button" className="back-button" onClick={onBack}>
        <ArrowLeft size={14} />
        Back
      </button>

      <section className="series-banner" aria-label={series.title} data-crack-surface="monolith">
        <div className="series-poster-wrap">
          <SafeImage
            src={series.poster}
            alt={series.title}
            loading="eager"
            fallback={<div className="card-fallback-art">{series.title}</div>}
          />
        </div>

        <div>
          <h1 className="series-title">{series.title}</h1>
          {series.japanese && <p className="series-jp">{series.japanese}</p>}

          <div className="series-tags">
            {series.type && <span className="series-tag">{series.type}</span>}
            {series.year && <span className="series-tag">{series.year}</span>}
            {series.studio && <span className="series-tag">{series.studio}</span>}
            <span className="series-tag">
              {series.episodes.length}{" "}
              {series.episodes.length === 1 ? "episode" : "episodes"}
            </span>
            {savedSet.size > 0 && (
              <span
                className="series-tag"
                style={{
                  background: "var(--saved-bg)",
                  color: "var(--saved-ink)",
                }}
              >
                {savedSet.size} saved
              </span>
            )}
            {missingSet.size > 0 && (
              <span className="series-tag missing-chip">
                {missingSet.size} moved / missing
              </span>
            )}
            {onToggleWatch && (
              <button
                type="button"
                className={`series-tag watch-toggle ${watching ? "is-on" : ""}`}
                onClick={onToggleWatch}
                aria-pressed={watching}
                title="Auto-queue newly aired episodes while Episode Desk is open"
              >
                <Star size={11} />
                {watching ? "Watching for new episodes" : "Watch for new episodes"}
              </button>
            )}
          </div>

          {series.synopsis && (
            <div>
              <p className={`series-synopsis ${expandSynopsis ? "expanded" : ""}`}>
                {series.synopsis}
              </p>
              {series.synopsis.length > 260 && (
                <button
                  type="button"
                  onClick={() => setExpandSynopsis((v) => !v)}
                  style={{
                    marginTop: 6,
                    padding: 0,
                    fontFamily: "var(--font-mono)",
                    fontSize: 11,
                    color: "var(--celadon)",
                  }}
                >
                  {expandSynopsis ? "Less" : "Read more"}
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <form
        className={`selection-dock ${slimDock ? "is-slim" : ""}`}
        data-refract-lens="card"
        onSubmit={handleSubmit}
      >
        <div className="selection-top-row">
          <div className="range-field-wrap">
            <div className={`range-hollow-input ${rangeInput && parsed.error ? "has-error" : ""}`}>
              <input
                type="text"
                value={rangeInput}
                onChange={(e) => {
                  setSubmitHint("");
                  handleRangeChange(e.target.value);
                }}
                placeholder="Select below or type range (e.g. 1-12, 15)"
                aria-label="Episode range"
                aria-invalid={rangeInput && parsed.error ? true : undefined}
                aria-describedby={rangeInput && parsed.error ? "anime-range-error" : undefined}
              />
              {/* Upgrade #20: clear lives inside the input as a crisp ×. */}
              {rangeInput && (
                <button
                  type="button"
                  className="range-clear-adornment"
                  onClick={clearSelection}
                  aria-label="Clear episode selection"
                  title="Clear selection"
                >
                  <X size={12} />
                </button>
              )}
              {selectedCount > 0 && (
                <span className="range-count-pill">{selectedCount} selected</span>
              )}
            </div>
            {rangeInput && parsed.error && (
              <small
                id="anime-range-error"
                role="alert"
                style={{
                  display: "block",
                  marginTop: 5,
                  fontSize: 11.5,
                  color: "var(--error-ink)",
                }}
              >
                {parsed.error}
              </small>
            )}
          </div>

          {/* Upgrade #20: All | Unsaved joined into one segmented pill. */}
          <div className="quick-select-group" role="group" aria-label="Quick selection">
            <div className="seg-control quick-select-seg">
              <button type="button" onClick={selectAll}>
                All
              </button>
              {(savedSet.size > 0 || missingSet.size > 0) &&
                savedSet.size < series.episodes.length && (
                  <button type="button" onClick={selectUnsaved}>
                    Unsaved
                  </button>
                )}
            </div>
          </div>
        </div>

        <div className="selection-bottom-row">
          <div className="format-pills-wrap">
            <div className="seg-control quality-seg" role="group" aria-label="Resolution">
              {QUALITIES.map((q) => {
                const unavailable = !isQualityAvailable(q);
                return (
                  <button
                    key={q}
                    type="button"
                    data-tab-value={String(q)}
                    tabIndex={quality === q && !unavailable ? 0 : -1}
                    aria-pressed={quality === q && !unavailable}
                    aria-disabled={unavailable || undefined}
                    disabled={unavailable}
                    className={`${quality === q ? "active" : ""} ${
                      unavailable ? "vip-locked quality-unavailable" : ""
                    }`}
                    title={
                      unavailable
                        ? `${q}p is not available in ${audio === "dub" ? "English dub" : "subtitled"} for this series`
                        : `${q}p`
                    }
                    onClick={() => {
                      if (!unavailable) setQuality(q);
                    }}
                    onKeyDown={(e) => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                      e.preventDefault();
                      const enabled = QUALITIES.filter(isQualityAvailable);
                      if (!enabled.length) return;
                      const idx = enabled.indexOf(quality);
                      const next =
                        e.key === "Home"
                          ? enabled[0]
                          : e.key === "End"
                            ? enabled[enabled.length - 1]
                            : enabled[(idx + (e.key === "ArrowRight" ? 1 : -1) + enabled.length) % enabled.length];
                      setQuality(next);
                      (e.currentTarget.parentElement?.querySelector(`[data-tab-value="${next}"]`) as HTMLElement | null)?.focus();
                    }}
                  >
                    {q}p
                    {unavailable && (
                      <span className="q-pill-unavailable">N/A</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="seg-control" role="group" aria-label="Audio track">
              <button
                type="button"
                data-tab-value="sub"
                tabIndex={audio === "sub" ? 0 : -1}
                aria-pressed={audio === "sub"}
                className={audio === "sub" ? "active" : ""}
                onClick={() => setAudio("sub")}
                onKeyDown={(e) => {
                  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
                  e.preventDefault();
                  const next = audio === "sub" ? "dub" : "sub";
                  setAudio(next);
                  (e.currentTarget.parentElement?.querySelector(`[data-tab-value="${next}"]`) as HTMLElement | null)?.focus();
                }}
              >
                Sub
              </button>
              <button
                type="button"
                data-tab-value="dub"
                tabIndex={audio === "dub" ? 0 : -1}
                aria-pressed={audio === "dub"}
                className={audio === "dub" ? "active" : ""}
                onClick={() => setAudio("dub")}
                onKeyDown={(e) => {
                  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
                  e.preventDefault();
                  const next = audio === "sub" ? "dub" : "sub";
                  setAudio(next);
                  (e.currentTarget.parentElement?.querySelector(`[data-tab-value="${next}"]`) as HTMLElement | null)?.focus();
                }}
              >
                Dub
              </button>
            </div>

            {/* Upgrade #21: Fallback tucked into a compact options popover. */}
            <div className="dock-options-wrap" ref={optionsRef}>
              <button
                type="button"
                className={`icon-act-btn dock-options-btn ${optionsOpen ? "open" : ""} ${fallback ? "is-toggled" : ""}`}
                data-elastic="1"
                onClick={() => setOptionsOpen((v) => !v)}
                aria-label="Download options"
                aria-haspopup="true"
                aria-expanded={optionsOpen}
                title="Download options"
              >
                <SlidersHorizontal size={14} />
              </button>
              {optionsOpen && (
                <div
                  className="dock-options-popover"
                  role="group"
                  aria-label="Download options"
                  data-refract-lens="card"
                >
                  <label className="dock-option-row">
                    <input
                      type="checkbox"
                      checked={fallback}
                      onChange={(e) => setFallback(e.target.checked)}
                    />
                    <span>
                      <strong>Fallback</strong>
                      <small>Allow next lower resolution if exact quality is unavailable</small>
                    </span>
                  </label>
                </div>
              )}
            </div>

            {onOpenFolder && series.title && (
              <button
                type="button"
                className="icon-act-btn dock-folder-btn"
                data-elastic="1"
                onClick={() => onOpenFolder({ title: series.title })}
                aria-label="Open series folder"
                title="Open series folder"
              >
                <FolderOpen size={14} />
              </button>
            )}
          </div>

          <button
            type="submit"
            className={`firn-btn-primary ${selectedCount === 0 && !parsed.error ? "is-needs-selection" : ""}`}
            data-elastic="1"
            data-refract-lens="pill"
            disabled={busy || Boolean(parsed.error)}
            aria-disabled={busy || selectedCount === 0 || Boolean(parsed.error)}
            title={
              selectedCount === 0
                ? "Pick episodes in the grid or type a range like 1-12"
                : undefined
            }
            onClick={(e) => {
              // Upgrade #58: keep the submit focusable while nothing is selected
              // so clicking it surfaces an actionable hint instead of dead air.
              if (selectedCount === 0 || parsed.error) {
                e.preventDefault();
                setSubmitHint(
                  parsed.error
                    ? parsed.error
                    : "Select at least one episode — click tiles or type a range like 1-12.",
                );
              }
            }}
          >
            <ArrowDownToLine size={15} />
            {selectedCount > 0
              ? `Download ${selectedCount} ${
                  selectedCount === 1 ? "episode" : "episodes"
                }`
              : "Select episodes"}
          </button>
        </div>
        {submitHint && (
          <p className="dock-submit-hint" role="status" aria-live="polite">
            {submitHint}
          </p>
        )}
        {unairedCount > 0 && !submitHint && (
          <p className="dock-unaired-note" role="note">
            {unairedCount === 1
              ? "1 episode has not aired yet and is disabled."
              : `${unairedCount} episodes have not aired yet and are disabled.`}
          </p>
        )}
      </form>

      <EpisodeMatrix
        episodes={series.episodes}
        selectedSet={selectedSet}
        savedSet={savedSet}
        missingSet={missingSet}
        onToggleEpisode={handleToggleEpisode}
        onDragPaintEpisode={handleDragPaint}
      />
    </div>
  );
};

export const SeriesPage = React.memo(SeriesPageInner);
