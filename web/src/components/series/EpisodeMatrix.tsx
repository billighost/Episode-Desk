import React, { useEffect, useMemo, useRef, useState } from "react";
import type { EpisodeEntry } from "../../types/anime";
import { useTablistKeys } from "../../hooks/useModalDrawer";
import { SafeImage } from "../ui/SafeImage";

interface EpisodeMatrixProps {
  episodes: EpisodeEntry[];
  selectedSet: ReadonlySet<number>;
  savedSet: ReadonlySet<number>;
  missingSet?: ReadonlySet<number>;
  onToggleEpisode: (epNumber: number, shiftKey: boolean) => void;
  onDragPaintEpisode: (epNumber: number, mode: "add" | "remove") => void;
}

const CHUNK_SIZE = 100;

interface EpisodeTileProps {
  ep: EpisodeEntry;
  idx: number;
  tabbable: boolean;
  isSelected: boolean;
  isSaved: boolean;
  isMissing: boolean;
  onFocusIdx: (idx: number) => void;
  onToggleEpisode: (epNumber: number, shiftKey: boolean) => void;
  onDragPaintEpisode: (epNumber: number, mode: "add" | "remove") => void;
  dragModeRef: React.MutableRefObject<"add" | "remove" | null>;
  movedDuringDragRef: React.MutableRefObject<boolean>;
}

const EpisodeTile: React.FC<EpisodeTileProps> = React.memo(
  ({
    ep,
    idx,
    tabbable,
    isSelected,
    isSaved,
    isMissing,
    onFocusIdx,
    onToggleEpisode,
    onDragPaintEpisode,
    dragModeRef,
    movedDuringDragRef,
  }) => {
    if (ep.unaired) {
      return (
        <button
          type="button"
          data-ep-index={idx}
          tabIndex={-1}
          disabled
          className="ep-tile is-unaired"
          aria-disabled="true"
          aria-label={`Episode ${ep.number}, not aired yet`}
          title={`Episode ${ep.number} · Not aired yet`}
        >
          <span className="ep-tile-num" aria-hidden="true">
            {String(ep.number).padStart(2, "0")}
          </span>
          <span className="ep-tile-sub" aria-hidden="true">
            Unaired
          </span>
        </button>
      );
    }
    return (
      <button
        type="button"
        data-ep-index={idx}
        tabIndex={tabbable ? 0 : -1}
        data-refract-lens="pill"
        data-refract-only="glass"
        className={`ep-tile ${isSaved ? "is-saved" : ""} ${
          isMissing ? "is-missing" : ""
        } ${isSelected ? "is-selected" : ""}`}
        aria-pressed={isSelected}
        aria-label={`Episode ${ep.number}${
          isSaved ? ", saved" : isMissing ? ", missing" : ""
        }${ep.hasDub ? ", has dub" : ""}${
          ep.duration ? `, ${ep.duration}` : ""
        }`}
        onFocus={() => onFocusIdx(idx)}
        onPointerEnter={() => {
          if (!dragModeRef.current) return;
          movedDuringDragRef.current = true;
          onDragPaintEpisode(ep.number, dragModeRef.current);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || e.shiftKey) return;
          movedDuringDragRef.current = false;
          dragModeRef.current = isSelected ? "remove" : "add";
        }}
        onClick={(e) => {
          if (movedDuringDragRef.current) {
            movedDuringDragRef.current = false;
            return;
          }
          onToggleEpisode(ep.number, e.shiftKey);
        }}
        title={
          isSaved
            ? `Episode ${ep.number} · Saved${ep.duration ? ` · ${ep.duration}` : ""}`
            : isMissing
              ? `Episode ${ep.number} · Moved or missing — click to re-download`
              : `Episode ${ep.number}${ep.duration ? ` · ${ep.duration}` : ""}`
        }
      >
        <span className="ep-tile-num" aria-hidden="true">
          {String(ep.number).padStart(2, "0")}
        </span>
        <span className="ep-tile-sub" aria-hidden="true">
          {isSaved
            ? "Saved"
            : isMissing
              ? "Missing"
              : ep.duration
                ? ep.duration
                : ep.hasDub
                  ? "Sub·Dub"
                  : "EP"}
        </span>
      </button>
    );
  },
);

const EpisodeMatrixInner: React.FC<EpisodeMatrixProps> = ({
  episodes,
  selectedSet,
  savedSet,
  missingSet,
  onToggleEpisode,
  onDragPaintEpisode,
}) => {
  const dragModeRef = useRef<"add" | "remove" | null>(null);
  const movedDuringDragRef = useRef<boolean>(false);
  const gridRef = useRef<HTMLDivElement | null>(null);
  // Upgrade #43: one tile is in the tab order at a time; the arrows roam.
  const [focusIdx, setFocusIdx] = useState<number>(0);
  // Upgrade #18: long-running shows (One Piece, Conan) mount 100 tiles at a
  // time instead of thousands. Chunk tabs appear above 120 episodes.
  const [chunkIndex, setChunkIndex] = useState<number>(0);
  // Upgrade #83: Tiles | Snapshots view toggle surfaces the already-fetched
  // snapshots, run-times and air dates.
  const [view, setView] = useState<"tiles" | "snapshots">("tiles");
  const [previewEp, setPreviewEp] = useState<number | null>(null);

  const useChunks = episodes.length > 120;
  const chunkCount = useChunks ? Math.ceil(episodes.length / CHUNK_SIZE) : 1;
  const safeChunk = Math.min(chunkIndex, Math.max(0, chunkCount - 1));

  const visibleEpisodes = useMemo(() => {
    if (!useChunks) return episodes;
    return episodes.slice(safeChunk * CHUNK_SIZE, (safeChunk + 1) * CHUNK_SIZE);
  }, [episodes, safeChunk, useChunks]);

  const chunkValues = useMemo(
    () => Array.from({ length: chunkCount }, (_, i) => String(i)),
    [chunkCount],
  );
  const chunkKeys = useTablistKeys(chunkValues, String(safeChunk), (next) => {
    setChunkIndex(Number(next));
    setFocusIdx(0);
  });

  useEffect(() => {
    function endDrag() {
      dragModeRef.current = null;
    }
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    return () => {
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
    };
  }, []);

  useEffect(() => {
    if (focusIdx > visibleEpisodes.length - 1) {
      setFocusIdx(Math.max(0, visibleEpisodes.length - 1));
    }
  }, [visibleEpisodes.length, focusIdx]);

  useEffect(() => {
    if (safeChunk !== chunkIndex) setChunkIndex(safeChunk);
  }, [chunkIndex, safeChunk]);

  const columns = () => {
    const grid = gridRef.current;
    if (!grid) return 1;
    const style = window.getComputedStyle(grid);
    const template = style.gridTemplateColumns || "";
    const count = template
      .split(" ")
      .filter((part) => part.trim().length > 0).length;
    return Math.max(1, count);
  };

  // Disabled (unaired) tiles cannot receive focus, so the roving tab stop
  // skips them in the requested direction.
  const nearestFocusable = (start: number, step = 1) => {
    if (!visibleEpisodes.length) return -1;
    let idx = Math.min(visibleEpisodes.length - 1, Math.max(0, start));
    for (let i = 0; i < visibleEpisodes.length; i++) {
      if (!visibleEpisodes[idx]?.unaired) return idx;
      idx += step;
      if (idx < 0 || idx >= visibleEpisodes.length) break;
    }
    // Reverse direction from the original start if forward found nothing.
    idx = Math.min(visibleEpisodes.length - 1, Math.max(0, start));
    for (let i = 0; i < visibleEpisodes.length; i++) {
      if (!visibleEpisodes[idx]?.unaired) return idx;
      idx -= step;
      if (idx < 0 || idx >= visibleEpisodes.length) break;
    }
    return -1;
  };

  const moveFocus = (nextIdx: number, step = 1) => {
    const target = nearestFocusable(nextIdx, step);
    if (target < 0) return;
    setFocusIdx(target);
    requestAnimationFrame(() => {
      gridRef.current
        ?.querySelector<HTMLButtonElement>(`[data-ep-index="${target}"]`)
        ?.focus({ preventScroll: false });
    });
  };

  const onGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!visibleEpisodes.length) return;
    const cols = columns();
    if (e.key === "ArrowRight") {
      e.preventDefault();
      moveFocus(focusIdx + 1, 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      moveFocus(focusIdx - 1, -1);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(focusIdx + cols, 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(focusIdx - cols, -1);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveFocus(0, 1);
    } else if (e.key === "End") {
      e.preventDefault();
      moveFocus(visibleEpisodes.length - 1, -1);
    } else if (e.key === " " || e.key === "Enter") {
      // Space toggles without the browser scrolling the page.
      const ep = visibleEpisodes[focusIdx];
      if (!ep || ep.unaired) return;
      e.preventDefault();
      onToggleEpisode(ep.number, e.shiftKey);
    }
  };

  const previewEntry = useMemo(
    () => (previewEp != null ? episodes.find((e) => e.number === previewEp) || null : null),
    [episodes, previewEp],
  );

  const { availableCount, unairedCount, hasSnapshotData } = useMemo(() => {
    let available = 0;
    let unaired = 0;
    let meta = false;
    for (const e of episodes) {
      if (e.unaired) unaired += 1;
      else available += 1;
      if (e.snapshot || e.duration || e.createdAt) meta = true;
    }
    return { availableCount: available, unairedCount: unaired, hasSnapshotData: meta };
  }, [episodes]);

  // The single roving tab stop must always land on a selectable tile.
  const effectiveFocus = useMemo(() => {
    if (!visibleEpisodes.length) return 0;
    if (!visibleEpisodes[Math.min(focusIdx, visibleEpisodes.length - 1)]?.unaired) {
      return Math.min(focusIdx, visibleEpisodes.length - 1);
    }
    const next = visibleEpisodes.findIndex((ep) => !ep.unaired);
    return next >= 0 ? next : 0;
  }, [visibleEpisodes, focusIdx]);

  return (
    <div className="episode-matrix-wrap" data-crack-surface="plaque">
      {(useChunks || hasSnapshotData) && (
        <div className="episode-matrix-toolbar">
          {useChunks && (
            <div
              className="seg-control episode-chunk-tabs"
              role="tablist"
              aria-label="Episode ranges"
              onKeyDown={chunkKeys.onKeyDown}
            >
              {Array.from({ length: chunkCount }, (_, i) => {
                const first = episodes[i * CHUNK_SIZE]?.number ?? i * CHUNK_SIZE + 1;
                const last =
                  episodes[Math.min(episodes.length, (i + 1) * CHUNK_SIZE) - 1]?.number ??
                  (i + 1) * CHUNK_SIZE;
                const active = i === safeChunk;
                return (
                  <button
                    key={i}
                    type="button"
                    role="tab"
                    data-tab-value={String(i)}
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    className={active ? "active" : ""}
                    onClick={() => {
                      setChunkIndex(i);
                      setFocusIdx(0);
                    }}
                  >
                    {first}–{last}
                  </button>
                );
              })}
            </div>
          )}
          {hasSnapshotData && (
            <div className="seg-control episode-view-toggle" role="group" aria-label="Episode view">
              <button
                type="button"
                className={view === "tiles" ? "active" : ""}
                aria-pressed={view === "tiles"}
                onClick={() => setView("tiles")}
              >
                Tiles
              </button>
              <button
                type="button"
                className={view === "snapshots" ? "active" : ""}
                aria-pressed={view === "snapshots"}
                onClick={() => setView("snapshots")}
              >
                Snapshots
              </button>
            </div>
          )}
        </div>
      )}

      {view === "tiles" ? (
        <div
          className="episode-matrix-grid"
          role="group"
          aria-label={`Episodes, ${availableCount} available${unairedCount ? `, ${unairedCount} not aired` : ""}`}
          ref={gridRef}
          onKeyDown={onGridKeyDown}
          onContextMenu={(e) => {
            if (dragModeRef.current) e.preventDefault();
          }}
        >
          {visibleEpisodes.map((ep, idx) => {
            const isUnaired = Boolean(ep.unaired);
            const isSelected = !isUnaired && selectedSet.has(ep.number);
            const isSaved = savedSet.has(ep.number);
            const isMissing = !isSaved && Boolean(missingSet?.has(ep.number));
            return (
              <EpisodeTile
                key={ep.number}
                ep={ep}
                idx={idx}
                tabbable={idx === effectiveFocus}
                isSelected={isSelected}
                isSaved={isSaved}
                isMissing={isMissing}
                onFocusIdx={setFocusIdx}
                onToggleEpisode={onToggleEpisode}
                onDragPaintEpisode={onDragPaintEpisode}
                dragModeRef={dragModeRef}
                movedDuringDragRef={movedDuringDragRef}
              />
            );
          })}
        </div>
      ) : (
        <div className="episode-snapshot-list" role="list" aria-label="Episode snapshots">
          {visibleEpisodes.map((ep) => {
            const isUnaired = Boolean(ep.unaired);
            const isSelected = !isUnaired && selectedSet.has(ep.number);
            const isSaved = savedSet.has(ep.number);
            if (isUnaired) {
              return (
                <div
                  key={ep.number}
                  role="listitem"
                  className="episode-snapshot-row is-unaired"
                  aria-disabled="true"
                >
                  <span className="episode-snapshot-thumb is-unaired">
                    <span>{String(ep.number).padStart(2, "0")}</span>
                  </span>
                  <div className="episode-snapshot-meta">
                    <strong>Episode {ep.number}</strong>
                    <span>Not aired yet</span>
                  </div>
                  <span className="ep-unaired-pill">Unaired</span>
                </div>
              );
            }
            return (
              <div
                key={ep.number}
                role="listitem"
                className={`episode-snapshot-row ${isSelected ? "is-selected" : ""}`}
              >
                <button
                  type="button"
                  className="episode-snapshot-thumb"
                  onClick={() => setPreviewEp(ep.number)}
                  aria-label={`Preview snapshot for episode ${ep.number}`}
                >
                  <SafeImage
                    src={ep.snapshot}
                    alt=""
                    fallback={<span aria-hidden="true">{String(ep.number).padStart(2, "0")}</span>}
                  />
                </button>
                <div className="episode-snapshot-meta">
                  <strong>Episode {ep.number}</strong>
                  <span>
                    {[ep.duration, ep.createdAt, isSaved ? "Saved" : null]
                      .filter(Boolean)
                      .join(" · ") || "No runtime data"}
                  </span>
                </div>
                <button
                  type="button"
                  className={`firn-btn-ghost ${isSelected ? "toggled" : ""}`}
                  data-elastic="1"
                  aria-pressed={isSelected}
                  onClick={(e) => onToggleEpisode(ep.number, e.shiftKey)}
                >
                  {isSelected ? "Selected" : "Select"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {previewEntry && (
        <div
          className="episode-snapshot-preview"
          role="dialog"
          aria-label={`Episode ${previewEntry.number} snapshot`}
          onClick={() => setPreviewEp(null)}
        >
          <div
            className="episode-snapshot-preview-card"
            data-refract-lens="card"
            data-refract-only="glass"
            onClick={(e) => e.stopPropagation()}
          >
            <SafeImage
              src={previewEntry.snapshot}
              alt={`Episode ${previewEntry.number} snapshot`}
              loading="eager"
              fallback={<div className="card-fallback-art">Episode {previewEntry.number}</div>}
            />
            <div className="episode-snapshot-preview-meta">
              <strong>Episode {previewEntry.number}</strong>
              <span>
                {[previewEntry.duration, previewEntry.createdAt].filter(Boolean).join(" · ") ||
                  "No runtime data"}
              </span>
              <button
                type="button"
                className="firn-btn-primary"
                data-elastic="1"
                data-refract-lens="pill"
                onClick={() => {
                  onToggleEpisode(previewEntry.number, false);
                  setPreviewEp(null);
                }}
              >
                {selectedSet.has(previewEntry.number) ? "Deselect" : "Select episode"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const EpisodeMatrix = React.memo(EpisodeMatrixInner);
