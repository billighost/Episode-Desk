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

const HeroSearchInner: React.FC<HeroSearchProps> = ({
  query,
  onQueryChange,
  inputRef,
  placeholder = "Search anime…",
  searchScope = "current",
  onResolveUrl,
  suggest,
  onPickSuggestion,
  hasResults = false,
}) => {
  // The hero morph itself is driven by CSS custom properties written from
  // useScrollMorph (no per-frame React renders). Only the panel-visibility
  // threshold below needs a local boolean.
  const [nearTop, setNearTop] = useState(true);
  const effectivePlaceholder =
    searchScope === "all" ? "Search anime, movies & series…" : placeholder;
  const label = effectivePlaceholder.replace(/…$/, "");

  const [focused, setFocused] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());
  const [resolving, setResolving] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trimmed = query.trim();

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      // Matches useScrollMorph(18, 144) in App so the panel threshold lines up
      // with the CSS-driven hero morph.
      const progress = Math.min(1, Math.max(0, (y - 18) / (144 - 18)));
      setNearTop(progress < 0.3);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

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
    // Only call the optional pick handler when it differs from the standard
    // query change (callers that route both would otherwise set state twice).
    if (onPickSuggestion) onPickSuggestion(value);
    setFocused(false);
  };

  const showPanel =
    focused &&
    !hasResults &&
    nearTop &&
    (suggestions.length > 0 ||
      (trimmed.length === 0 && recent.length > 0) ||
      resolving);

  return (
    <div className="hero-search-stage">
      <div
        className="hero-search-shell"
        ref={wrapRef}
        data-refract-lens="pill"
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
          <div
            className="hero-suggest-panel"
            role="listbox"
            aria-label="Search suggestions"
            data-refract-lens="card"
          >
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

export const HeroSearch = React.memo(HeroSearchInner);
