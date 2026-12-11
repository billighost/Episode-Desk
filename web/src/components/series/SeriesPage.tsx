import React, { useEffect, useMemo, useState } from "react";
import { ArrowDownToLine, ArrowLeft, Check, RefreshCw } from "lucide-react";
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

interface SeriesPageProps {
  series: SeriesDetail | null;
  loading: boolean;
  issue: CatalogIssue | null;
  preferences: DeskPreferences;
  library: LibraryEntry[];
  busy: boolean;
  onBack: () => void;
  onRetryLoad: () => void;
  onQueueEpisodes: (payload: QueueBatchPayload) => Promise<number>;
}

const QUALITIES: VideoQuality[] = [1080, 720, 480, 360];

export const SeriesPage: React.FC<SeriesPageProps> = ({
  series,
  loading,
  issue,
  preferences,
  library,
  busy,
  onBack,
  onRetryLoad,
  onQueueEpisodes,
}) => {
  const [rangeInput, setRangeInput] = useState<string>("");
  const [selectedSet, setSelectedSet] = useState<Set<number>>(new Set());
  const [lastClickedEp, setLastClickedEp] = useState<number | null>(null);
  const [quality, setQuality] = useState<VideoQuality>(preferences.quality);
  const [audio, setAudio] = useState<AudioTrack>(preferences.audio);
  const [fallback, setFallback] = useState<boolean>(preferences.fallback);
  const [expandSynopsis, setExpandSynopsis] = useState<boolean>(false);
  const [posterFailed, setPosterFailed] = useState<boolean>(false);

  useEffect(() => {
    setQuality(preferences.quality);
    setAudio(preferences.audio);
    setFallback(preferences.fallback);
  }, [preferences.audio, preferences.fallback, preferences.quality]);

  const savedSet = useMemo(() => {
    if (!series) return new Set<number>();
    const targetTitle = series.title.trim().toLowerCase();
    const nums = new Set<number>();
    for (const entry of library) {
      if (entry.title.trim().toLowerCase() === targetTitle) {
        nums.add(entry.episode);
      }
    }
    return nums;
  }, [library, series]);

  const availableNumbers = useMemo(() => {
    if (!series) return new Set<number>();
    return new Set(series.episodes.map((ep) => ep.number));
  }, [series]);

  // Reset selection cleanly when switching series
  useEffect(() => {
    setPosterFailed(false);
    setExpandSynopsis(false);
    setLastClickedEp(null);
    setSelectedSet(new Set());
    setRangeInput("");
  }, [series?.session]);

  const parsed = useMemo(
    () => parseEpisodeExpression(rangeInput, availableNumbers.size ? availableNumbers : undefined),
    [availableNumbers, rangeInput],
  );

  const handleRangeChange = (value: string) => {
    setRangeInput(value);
    const res = parseEpisodeExpression(
      value,
      availableNumbers.size ? availableNumbers : undefined,
    );
    if (!res.error) {
      setSelectedSet(res.set);
    }
  };

  const handleToggleEpisode = (epNum: number, shiftKey: boolean) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedEp !== null) {
        const low = Math.min(lastClickedEp, epNum);
        const high = Math.max(lastClickedEp, epNum);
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
      setRangeInput(serializeEpisodeSet(next));
      return next;
    });
    setLastClickedEp(epNum);
  };

  const handleDragPaint = (epNum: number, mode: "add" | "remove") => {
    setSelectedSet((prev) => {
      if ((mode === "add" && prev.has(epNum)) || (mode === "remove" && !prev.has(epNum))) {
        return prev;
      }
      const next = new Set(prev);
      if (mode === "add") next.add(epNum);
      else next.delete(epNum);
      setRangeInput(serializeEpisodeSet(next));
      return next;
    });
  };

  const selectAll = () => {
    if (!series) return;
    const all = new Set(series.episodes.map((e) => e.number));
    setSelectedSet(all);
    setRangeInput(serializeEpisodeSet(all));
  };

  const selectUnsaved = () => {
    if (!series) return;
    const unsaved = new Set(
      series.episodes.filter((e) => !savedSet.has(e.number)).map((e) => e.number),
    );
    setSelectedSet(unsaved);
    setRangeInput(serializeEpisodeSet(unsaved));
  };

  const clearSelection = () => {
    setSelectedSet(new Set());
    setRangeInput("");
    setLastClickedEp(null);
  };

  const selectedCount = selectedSet.size;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!series || !selectedCount || parsed.error) return;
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
            <div className="skeleton-pulse" style={{ height: 34, width: "58%", marginBottom: 14 }} />
            <div className="skeleton-pulse" style={{ height: 14, width: "32%", marginBottom: 22 }} />
            <div className="skeleton-pulse" style={{ height: 13, width: "86%", marginBottom: 8 }} />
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
    return (
      <div className="series-view">
        <button type="button" className="back-button" onClick={onBack}>
          <ArrowLeft size={14} />
          Back
        </button>
        <div className="notice-slab">
          <h3>Could not open series</h3>
          <p>{issue?.message || "Series details were unavailable."}</p>
          <button type="button" className="firn-btn-primary" onClick={onRetryLoad}>
            <RefreshCw size={15} />
            Retry
          </button>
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

      <section className="series-banner" aria-label={series.title}>
        <div className="series-poster-wrap">
          {series.poster && !posterFailed ? (
            <img
              src={series.poster}
              alt={series.title}
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() => setPosterFailed(true)}
            />
          ) : (
            <div className="card-fallback-art">{series.title}</div>
          )}
        </div>

        <div>
          <h1 className="series-title">{series.title}</h1>
          {series.japanese && <p className="series-jp">{series.japanese}</p>}

          <div className="series-tags">
            {series.type && <span className="series-tag">{series.type}</span>}
            {series.year && <span className="series-tag">{series.year}</span>}
            {series.studio && <span className="series-tag">{series.studio}</span>}
            <span className="series-tag">
              {series.episodes.length} {series.episodes.length === 1 ? "episode" : "episodes"}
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

      <form className="selection-dock" onSubmit={handleSubmit}>
        <div className="selection-top-row">
          <div>
            <div className="range-hollow-input">
              <input
                type="text"
                value={rangeInput}
                onChange={(e) => handleRangeChange(e.target.value)}
                placeholder="Select below or type range (e.g. 1-12, 15)"
                aria-label="Episode range"
              />
              {selectedCount > 0 && (
                <span className="range-count-pill">
                  {selectedCount} selected
                </span>
              )}
            </div>
            {rangeInput && parsed.error && (
              <small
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

          <div className="quick-select-group">
            <button type="button" className="firn-btn-ghost" onClick={selectAll}>
              All
            </button>
            {savedSet.size > 0 && savedSet.size < series.episodes.length && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={selectUnsaved}
              >
                Unsaved
              </button>
            )}
            {selectedCount > 0 && (
              <button
                type="button"
                className="firn-btn-ghost"
                onClick={clearSelection}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="selection-bottom-row">
          <div className="format-pills-wrap">
            <div className="seg-control" role="group" aria-label="Resolution">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={quality === q ? "active" : ""}
                  onClick={() => setQuality(q)}
                >
                  {q}p
                </button>
              ))}
            </div>

            <div className="seg-control" role="group" aria-label="Audio track">
              <button
                type="button"
                className={audio === "sub" ? "active" : ""}
                onClick={() => setAudio("sub")}
              >
                Sub
              </button>
              <button
                type="button"
                className={audio === "dub" ? "active" : ""}
                onClick={() => setAudio("dub")}
              >
                Dub
              </button>
            </div>

            <button
              type="button"
              className={`firn-btn-ghost ${fallback ? "toggled" : ""}`}
              onClick={() => setFallback((v) => !v)}
              title="Allow next lower resolution if exact quality is unavailable"
            >
              {fallback && <Check size={12} />}
              Fallback
            </button>
          </div>

          <button
            type="submit"
            className="firn-btn-primary"
            disabled={busy || selectedCount === 0 || Boolean(parsed.error)}
          >
            <ArrowDownToLine size={15} />
            {selectedCount > 0
              ? `Download ${selectedCount} ${selectedCount === 1 ? "episode" : "episodes"}`
              : "Select episodes"}
          </button>
        </div>
      </form>

      <EpisodeMatrix
        episodes={series.episodes}
        selectedSet={selectedSet}
        savedSet={savedSet}
        onToggleEpisode={handleToggleEpisode}
        onDragPaintEpisode={handleDragPaint}
      />
    </div>
  );
};
