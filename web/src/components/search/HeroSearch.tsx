import React from "react";
import { Search, X } from "lucide-react";

interface HeroSearchProps {
  query: string;
  onQueryChange: (value: string) => void;
  scrollProgress: number;
  inputRef: React.RefObject<HTMLInputElement | null>;
}

export const HeroSearch: React.FC<HeroSearchProps> = ({
  query,
  onQueryChange,
  scrollProgress,
  inputRef,
}) => {
  const scale = 1 - scrollProgress * 0.08;
  const translateY = -scrollProgress * 18;
  const opacity = Math.max(0, 1 - scrollProgress * 1.45);
  const pointerEvents = scrollProgress > 0.65 ? "none" : "auto";

  return (
    <div
      className="hero-search-stage"
      style={{
        transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
        opacity,
        pointerEvents,
      }}
    >
      <div className="hero-search-shell">
        <Search size={19} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search anime…"
          aria-label="Search anime"
        />
        {query ? (
          <button
            type="button"
            className="search-clear-btn"
            onClick={() => {
              onQueryChange("");
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
          >
            <X size={15} />
          </button>
        ) : (
          <span className="kbd-cap" aria-hidden="true">
            /
          </span>
        )}
      </div>
    </div>
  );
};
