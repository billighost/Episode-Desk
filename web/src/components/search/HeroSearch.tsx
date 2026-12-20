import React, { useEffect, useRef, useState } from "react";
import { Clock, Search, X } from "lucide-react";
import type { SearchScope } from "../../types/movies";
import {
  clearRecentSearches,
  readRecentSearches,
  rememberSearch,
} from "../../utils/recentSearches";

export { rememberSearch };

interface HeroSearchProps {
  query: string;
  onQueryChange: (value: string) => void;
  scrollProgress: number;
  inputRef: React.RefObject<HTMLInputElement | null>;
  placeholder?: string;
  searchScope?: SearchScope;
  currentScopeLabel?: string;
  onSearchScopeChange?: (scope: SearchScope) => void;
  /** Upgrade #64: called when a pasted AnimePahe / VideoDownloader URL resolves. */
  onResolveUrl?: (url: string) => Promise<boolean> | boolean;
  /** Upgrade #79: instant typeahead suggestions for the active provider. */
  suggest?: (query: string) => Promise<string[]>;
  onPickSuggestion?: (value: string) => void;
  /** When the grid already has results, keep the panel out of their way. */
  hasResults?: boolean;
}

export const HeroSearch: React.FC<HeroSearchProps> = ({
  query,
  onQueryChange,
  scrollProgress,
  inputRef,
  placeholder = "Search anime…",
  searchScope = "current",
  onResolveUrl,
  suggest,
  onPickSuggestion,
  hasResults = false,
}) => {
  const scale = 1 - scrollProgress * 0.08;
  const translateY = -scrollProgress * 18;
  const opacity = Math.max(0, 1 - scrollProgress * 1.45);
  const pointerEvents = scrollProgress > 0.65 ? "none" : "auto";
  const effectivePlaceholder =
    searchScope === "all" ? "Search anime, movies & series…" : placeholder;
  const label = effectivePlaceholder.replace(/…$/, "");

  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());
  const [resolving, setResolving] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trimmed = query.trim();

  // Close the suggestion panel on outside click.
  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setFocused(false);
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  // Upgrade #79: debounced typeahead suggestions.
  useEffect(() => {
    if (!focused || !suggest || trimmed.length < 2) {
      setSuggestions([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const items = await suggest(trimmed).catch(() => []);
      if (!cancelled) setSuggestions(items || []);
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [focused, suggest, trimmed]);

  const handlePaste = async (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (!onResolveUrl) return;
    const pasted = e.clipboardData.getData("text").trim();
    if (!/^https?:\/\//i.test(pasted)) return;
    e.preventDefault();
    setResolving(true);
    try {
      const handled = await onResolveUrl(pasted);
      if (handled) {
        rememberSearch(pasted);
        setFocused(false);
      } else {
        onQueryChange(pasted);
      }
    } finally {
      setResolving(false);
    }
  };

  const commitSuggestion = (value: string) => {
    rememberSearch(value);
    onQueryChange(value);
    if (onPickSuggestion) onPickSuggestion(value);
    setFocused(false);
  };

  const showPanel =
    focused &&
    !hasResults &&
    scrollProgress < 0.3 &&
    (suggestions.length > 0 ||
      (trimmed.length === 0 && recent.length > 0) ||
      resolving);

  return (
    <div
      className="hero-search-stage"
      style={{
        transform: `translate3d(0, ${translateY}px, 0) scale(${scale})`,
        opacity,
        pointerEvents,
      }}
    >
      <div
        className="hero-search-shell"
        ref={wrapRef}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (!next || !wrapRef.current?.contains(next)) setFocused(false);
        }}
      >
        <Search size={19} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onPaste={handlePaste}
          onFocus={() => {
            setFocused(true);
            setRecent(readRecentSearches());
          }}
          onClick={() => {
            setFocused(true);
            setRecent(readRecentSearches());
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmed) {
              rememberSearch(trimmed);
              setFocused(false);
            } else if (e.key === "Escape") {
              setFocused(false);
            }
          }}
          placeholder={resolving ? "Resolving pasted link…" : effectivePlaceholder}
          aria-label={label}
          autoComplete="off"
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

        {showPanel && (
          <div className="hero-suggest-panel" role="listbox" aria-label="Search suggestions">
            {trimmed.length === 0 && recent.length > 0 ? (
              <>
                <div className="hero-suggest-head">
                  <Clock size={12} />
                  <span>Recent searches</span>
                  <button
                    type="button"
                    className="link-clear"
                    onClick={() => {
                      clearRecentSearches();
                      setRecent([]);
                    }}
                  >
                    Clear
                  </button>
                </div>
                <div className="hero-suggest-chips">
                  {recent.map((term) => (
                    <button
                      key={term}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="hero-suggest-chip"
                      onClick={() => commitSuggestion(term)}
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              suggestions.map((term) => (
                <button
                  key={term}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="hero-suggest-row"
                  onClick={() => commitSuggestion(term)}
                >
                  <Search size={13} />
                  <span>{term}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
