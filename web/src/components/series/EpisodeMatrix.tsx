import React, { useEffect, useRef } from "react";
import type { EpisodeEntry } from "../../types/anime";

interface EpisodeMatrixProps {
  episodes: EpisodeEntry[];
  selectedSet: ReadonlySet<number>;
  savedSet: ReadonlySet<number>;
  onToggleEpisode: (epNumber: number, shiftKey: boolean) => void;
  onDragPaintEpisode: (epNumber: number, mode: "add" | "remove") => void;
}

export const EpisodeMatrix: React.FC<EpisodeMatrixProps> = ({
  episodes,
  selectedSet,
  savedSet,
  onToggleEpisode,
  onDragPaintEpisode,
}) => {
  const dragModeRef = useRef<"add" | "remove" | null>(null);
  const movedDuringDragRef = useRef<boolean>(false);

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

  return (
    <div
      className="episode-matrix-grid"
      role="group"
      aria-label="Episodes"
      onContextMenu={(e) => {
        if (dragModeRef.current) e.preventDefault();
      }}
    >
      {episodes.map((ep) => {
        const isSelected = selectedSet.has(ep.number);
        const isSaved = savedSet.has(ep.number);

        return (
          <button
            key={ep.number}
            type="button"
            className={`ep-tile ${isSaved ? "is-saved" : ""} ${
              isSelected ? "is-selected" : ""
            }`}
            aria-pressed={isSelected}
            onPointerDown={(e) => {
              if (e.button !== 0 || e.shiftKey) return;
              movedDuringDragRef.current = false;
              dragModeRef.current = isSelected ? "remove" : "add";
            }}
            onPointerEnter={() => {
              if (!dragModeRef.current) return;
              movedDuringDragRef.current = true;
              onDragPaintEpisode(ep.number, dragModeRef.current);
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
                ? `Episode ${ep.number} · Saved`
                : `Episode ${ep.number}`
            }
          >
            <span className="ep-tile-num">
              {String(ep.number).padStart(2, "0")}
            </span>
            <span className="ep-tile-sub">
              {isSaved ? "Saved" : ep.hasDub ? "Sub·Dub" : "EP"}
            </span>
          </button>
        );
      })}
    </div>
  );
};
