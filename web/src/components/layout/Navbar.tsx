import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Check,
  Clock,
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  MonitorPlay,
  Search,
  Settings,
  WifiOff,
  X,
} from "lucide-react";
import type { ProviderId, SearchScope } from "../../types/movies";
import type { TheaterInfo } from "../../types/queue";
import { FirnLogo } from "../brand/FirnLogo";
import { DesktopMenu } from "./DesktopMenu";
import { useTablistKeys } from "../../hooks/useModalDrawer";
import {
  clearRecentSearches,
  readRecentSearches,
  rememberSearch,
} from "../../utils/recentSearches";
import {
  deriveAppearance,
  readAppearance,
  subscribeAppearance,
} from "../../utils/appearance";

export type RailValue = ProviderId | "all";

interface RailSpringState {
  x: number;
  w: number;
  vx: number;
  vw: number;
  tx: number;
  tw: number;
  raf: number;
  last: number;
  initialized: boolean;
}

/**
 * Viscous sliding liquid-glass droplet for the provider rail in "glass" mode.
 * Elongates with horizontal velocity and settles with zero idle work.
 */
function useRailDroplet(
  railValue: RailValue,
  railRef: React.RefObject<HTMLDivElement | null>,
  dropletRef: React.RefObject<HTMLDivElement | null>,
) {
  const appearanceRef = useRef(readAppearance());
  const derivedRef = useRef(deriveAppearance(appearanceRef.current));
  const stateRef = useRef<RailSpringState>({
    x: 0,
    w: 0,
    vx: 0,
    vw: 0,
    tx: 0,
    tw: 0,
    raf: 0,
    last: 0,
    initialized: false,
  });

  useEffect(() => {
    return subscribeAppearance((next) => {
      appearanceRef.current = next;
      derivedRef.current = deriveAppearance(next);
    });
  }, []);

  useEffect(() => {
    const rail = railRef.current;
    const droplet = dropletRef.current;
    if (!rail || !droplet) return;
    const st = stateRef.current;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const render = () => {
      const gain = derivedRef.current.elasticGain;
      const speedStretch =
        1 + Math.min(0.26, (Math.abs(st.vx) / 900) * gain);
      const speedSquish = 1 / Math.pow(speedStretch, 0.55);
      droplet.style.width = `${Math.max(24, st.w).toFixed(1)}px`;
      droplet.style.transform = `translate3d(${st.x.toFixed(2)}px, 0, 0) scale(${speedStretch.toFixed(3)}, ${speedSquish.toFixed(3)})`;
    };

    const tick = (now: number) => {
      st.raf = 0;
      const dt = Math.min(0.032, Math.max(0.001, (now - st.last) / 1000));
      st.last = now;
      const k = derivedRef.current.springStiffness;
      const c = derivedRef.current.springDamping;
      const ax = k * (st.tx - st.x) - c * st.vx;
      const aw = k * (st.tw - st.w) - c * st.vw;
      st.vx += ax * dt;
      st.vw += aw * dt;
      st.x += st.vx * dt;
      st.w += st.vw * dt;
      render();
      const moving =
        Math.abs(st.tx - st.x) > 0.2 ||
        Math.abs(st.vx) > 1 ||
        Math.abs(st.tw - st.w) > 0.2 ||
        Math.abs(st.vw) > 1;
      if (moving) {
        st.raf = window.requestAnimationFrame(tick);
      } else {
        st.x = st.tx;
        st.w = st.tw;
        st.vx = 0;
        st.vw = 0;
        render();
      }
    };

    const start = () => {
      if (st.raf) return;
      st.last = performance.now();
      st.raf = window.requestAnimationFrame(tick);
    };

    const measure = (snap: boolean) => {
      const active = rail.querySelector<HTMLElement>(".provider-tab.active");
      if (!active) return;
      const railRect = rail.getBoundingClientRect();
      const btnRect = active.getBoundingClientRect();
      const borderLeft =
        parseFloat(window.getComputedStyle(rail).borderLeftWidth) || 0;
      st.tx = btnRect.left - railRect.left - borderLeft;
      st.tw = btnRect.width;
      if (!st.initialized || snap || reduced) {
        st.x = st.tx;
        st.w = st.tw;
        st.vx = 0;
        st.vw = 0;
        st.initialized = true;
        render();
        return;
      }
      start();
    };

    measure(!st.initialized);
    const ro = new ResizeObserver(() => measure(true));
    ro.observe(rail);
    const onResize = () => measure(true);
    window.addEventListener("resize", onResize);

    return () => {
      ro.disconnect();
      window.removeEventListener("resize", onResize);
      if (st.raf) {
        window.cancelAnimationFrame(st.raf);
        st.raf = 0;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railValue]);
}

interface NavbarProps {
  provider: ProviderId;
  onProviderChange: (next: RailValue) => void;
  query: string;
  onQueryChange: (value: string) => void;
  searchScope?: SearchScope;
  onSearchScopeChange?: (next: SearchScope) => void;
  showDockedSearch: boolean;
  scrolled: boolean;
  activeJobsCount: number;
  totalQueueCount: number;
  /** Upgrade #24: aggregate live progress of active transfers (0–100 or null). */
  activePercent?: number | null;
  queueOpen: boolean;
  settingsOpen: boolean;
  onBrandClick: () => void;
  onToggleQueue: () => void;
  onToggleSettings: () => void;
  theater?: TheaterInfo | null;
  theaterBusy?: boolean;
  onToggleTheater?: (enable: boolean) => void;
  dockedInputRef: React.RefObject<HTMLInputElement | null>;
  /** Debounced typeahead source for the docked search (same as HeroSearch). */
  suggest?: (term: string) => Promise<string[]>;
}

interface DockedSearchProps {
  query: string;
  onQueryChange: (value: string) => void;
  visible: boolean;
  placeholder: string;
  label: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  suggest?: (term: string) => Promise<string[]>;
}

const DockedSearch: React.FC<DockedSearchProps> = ({
  query,
  onQueryChange,
  visible,
  placeholder,
  label,
  inputRef,
  suggest,
}) => {
  const [focused, setFocused] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches());
  const [suggestResult, setSuggestResult] = useState<{
    term: string;
    items: string[];
  } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const trimmed = query.trim();

  // The panel only belongs to the visible docked slot; leaving it also
  // releases focus so keystrokes can't keep going into a hidden input.
  useEffect(() => {
    if (visible) return;
    setFocused(false);
    const node = inputRef.current;
    if (node && document.activeElement === node) node.blur();
  }, [visible, inputRef]);

  // Outside mousedown + Escape close the panel.
  useEffect(() => {
    if (!focused) return;
    function onDown(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setFocused(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFocused(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [focused]);

  // Upgrade #79: debounced typeahead suggestions, cancelling on change/unmount.
  useEffect(() => {
    if (!focused || !visible || !suggest || trimmed.length < 2) {
      setSuggestResult(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const items = await suggest(trimmed);
        if (!cancelled) {
          setSuggestResult({
            term: trimmed,
            items: Array.isArray(items) ? items : [],
          });
        }
      } catch {
        if (!cancelled) setSuggestResult({ term: trimmed, items: [] });
      }
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [focused, visible, suggest, trimmed]);

  const suggestions =
    suggestResult && suggestResult.term === trimmed ? suggestResult.items : [];

  const commit = (value: string) => {
    rememberSearch(value);
    onQueryChange(value);
    setFocused(false);
  };

  const showRecents = trimmed.length === 0 && recent.length > 0;
  const showSuggestions = trimmed.length >= 2 && suggestions.length > 0;
  const showPanel = focused && visible && (showRecents || showSuggestions);

  return (
    <div
      className={`nav-search-slot ${visible ? "visible" : ""}`}
      ref={wrapRef}
      aria-hidden={visible ? undefined : true}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !wrapRef.current?.contains(next)) setFocused(false);
      }}
    >
      <div className="nav-search-box" data-refract-lens="pill">
        <Search size={15} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => {
            const value = e.target.value;
            onQueryChange(value);
            setFocused(true);
            if (!value.trim()) setRecent(readRecentSearches());
          }}
          onFocus={() => {
            setFocused(true);
            setRecent(readRecentSearches());
          }}
          onClick={() => {
            if (!visible) return;
            setFocused(true);
            setRecent(readRecentSearches());
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmed) {
              e.preventDefault();
              rememberSearch(trimmed);
              setRecent(readRecentSearches());
              setFocused(false);
            } else if (e.key === "Escape") {
              setFocused(false);
              inputRef.current?.blur();
            }
          }}
          placeholder={placeholder}
          aria-label={label}
          tabIndex={visible ? 0 : -1}
          autoComplete="off"
        />
        {query ? (
          <button
            type="button"
            className="search-clear-btn"
            onClick={() => {
              onQueryChange("");
              setRecent(readRecentSearches());
              setFocused(true);
              inputRef.current?.focus();
            }}
            aria-label="Clear search"
            tabIndex={visible ? 0 : -1}
          >
            <X size={13} />
          </button>
        ) : (
          <span className="kbd-cap" aria-hidden="true">
            /
          </span>
        )}
      </div>

      {showPanel && (
        <div
          className="hero-suggest-panel nav-suggest-panel"
          role="listbox"
          aria-label="Search suggestions"
          data-refract-lens="card"
        >
          {showRecents ? (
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
                    onClick={() => commit(term)}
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
                onClick={() => commit(term)}
              >
                <Search size={13} />
                <span>{term}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

interface TheaterControlProps {
  theater: TheaterInfo | null;
  busy: boolean;
  onToggle?: (enable: boolean) => void;
}

const TheaterControl: React.FC<TheaterControlProps> = ({
  theater,
  busy,
  onToggle,
}) => {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [qrFailed, setQrFailed] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const active = Boolean(theater?.active);
  const pin = theater?.pin || "";
  const shareUrl = theater?.lanUrl || theater?.url || "";

  const cancelClose = () => {
    if (closeTimerRef.current != null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      const wrap = wrapRef.current;
      // Clicking non-focusable content inside the popover blurs the trigger;
      // stay open while the pointer is still inside or focus is within.
      if (wrap && (wrap.matches(":hover") || wrap.contains(document.activeElement))) {
        return;
      }
      setOpen(false);
    }, 160);
  };

  useEffect(
    () => () => {
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current);
      }
      if (copyTimerRef.current != null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  // Rotating the PIN produces a fresh QR image; reopening retries a failed one.
  useEffect(() => {
    setQrFailed(false);
    setCopyFailed(false);
  }, [pin, shareUrl, open]);

  const copyShareUrl = async () => {
    if (!shareUrl) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(shareUrl);
      ok = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = shareUrl;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        area.remove();
      } catch {
        ok = false;
      }
    }
    setCopyFailed(!ok);
    setCopied(ok);
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
      copyTimerRef.current = null;
    }, 1600);
  };

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Right-align the popover under the button, clamped inside the viewport.
  useLayoutEffect(() => {
    if (!open) return;
    const clamp = () => {
      const wrap = wrapRef.current;
      const pop = popRef.current;
      if (!wrap || !pop) return;
      const wrapRect = wrap.getBoundingClientRect();
      const popWidth = pop.getBoundingClientRect().width;
      const margin = 12;
      const rawLeft = wrapRect.right - popWidth;
      const maxLeft = Math.max(margin, window.innerWidth - margin - popWidth);
      const clampedLeft = Math.max(margin, Math.min(rawLeft, maxLeft));
      pop.style.left = `${clampedLeft - wrapRect.left}px`;
      pop.style.right = "auto";
    };
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [open, active, busy, pin, shareUrl]);

  return (
    <div
      className="theater-nav-wrap"
      ref={wrapRef}
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
      onFocusCapture={() => {
        cancelClose();
        setOpen(true);
      }}
      onBlurCapture={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !wrapRef.current?.contains(next)) scheduleClose();
      }}
    >
      <button
        type="button"
        className={`theater-nav-btn ${active ? "is-on" : ""} ${
          busy ? "is-busy" : ""
        }`}
        data-elastic="1"
        data-refract-lens="pill"
        data-refract-only="glass"
        disabled={busy}
        aria-pressed={active}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="theater-nav-pop"
        aria-busy={busy || undefined}
        aria-label={
          busy
            ? active
              ? "Turning off theater"
              : "Turning on theater"
            : active
              ? "Turn off theater"
              : "Turn on theater"
        }
        title={
          busy
            ? active
              ? "Turning off theater…"
              : "Turning on theater…"
            : active
              ? `Theater is live · ${theater?.url || ""} · PIN ${theater?.pin || ""}`
              : "Turn on theater"
        }
        onClick={() => onToggle?.(!active)}
      >
        {busy ? (
          <Loader2 size={17} className="peak-spin" />
        ) : (
          <MonitorPlay size={17} />
        )}
        {active && !busy && (
          <span className="theater-nav-dot" aria-hidden="true" />
        )}
      </button>

      {open && (
        <div
          id="theater-nav-pop"
          className="theater-nav-pop"
          ref={popRef}
          role="dialog"
          aria-label="Firn Theater"
          data-refract-lens="card"
          data-elastic="0.65"
          data-crack-surface="plaque"
        >
          {busy ? (
            <div className="theater-pop-state">
              <Loader2 size={14} className="peak-spin" />
              <span>{active ? "Turning off…" : "Turning on…"}</span>
            </div>
          ) : active ? (
            <>
              <div className="theater-pop-head">
                <span className="theater-pop-live" aria-hidden="true" />
                <strong>Firn Theater is live</strong>
              </div>
              <div className="theater-pop-body">
                {!qrFailed && (
                  <img
                    key={pin}
                    className="theater-pop-qr"
                    src={`/api/theater/qr.svg?pin=${encodeURIComponent(pin)}`}
                    alt="Theater pairing QR code"
                    width={112}
                    height={112}
                    onError={() => setQrFailed(true)}
                  />
                )}
                <div className="theater-pop-info">
                  <code className="theater-pop-url" title={shareUrl}>
                    {shareUrl || "—"}
                  </code>
                  <span className="theater-pop-pin">
                    PIN <strong>{pin || "—"}</strong>
                  </span>
                </div>
              </div>
              <div className="theater-pop-actions">
                <button
                  type="button"
                  className="theater-pop-copy"
                  disabled={!shareUrl}
                  onClick={() => {
                    void copyShareUrl();
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  <span>
                    {copied ? "Copied" : copyFailed ? "Copy failed" : "Copy link"}
                  </span>
                </button>
                {shareUrl && (
                  <a
                    className="theater-pop-open"
                    href={shareUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={12} />
                    <span>Open</span>
                  </a>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="theater-pop-head theater-pop-head-idle">
                <WifiOff size={13} />
                <strong>Wi-Fi theater is off</strong>
              </div>
              <p className="theater-pop-hint">Click to share on home Wi-Fi</p>
            </>
          )}
        </div>
      )}
    </div>
  );
};

const NavbarInner: React.FC<NavbarProps> = ({
  provider,
  onProviderChange,
  query,
  onQueryChange,
  searchScope = "current",
  showDockedSearch,
  scrolled,
  activeJobsCount,
  totalQueueCount,
  activePercent = null,
  queueOpen,
  settingsOpen,
  onBrandClick,
  onToggleQueue,
  onToggleSettings,
  theater = null,
  theaterBusy = false,
  onToggleTheater,
  dockedInputRef,
  suggest,
}) => {
  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = dockedInputRef || internalRef;
  const headerRef = useRef<HTMLElement | null>(null);

  // Keep sticky content below every responsive row, including after docking.
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const measure = () => {
      root.style.setProperty(
        "--navbar-height",
        `${header.getBoundingClientRect().height}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--navbar-height");
    };
  }, []);

  // Upgrade #19: search scope lives in the provider rail as a third pill, so
  // both search bars stay purely minimal.
  const railValue: RailValue = searchScope === "all" ? "all" : provider;
  const railValues: RailValue[] = ["anime", "movies", "all"];
  const providerKeys = useTablistKeys(railValues, railValue, (next) =>
    onProviderChange(next as RailValue),
  );
  const railRef = useRef<HTMLDivElement | null>(null);
  const dropletRef = useRef<HTMLDivElement | null>(null);
  useRailDroplet(railValue, railRef, dropletRef);

  const searchPlaceholder =
    searchScope === "all"
      ? "Search all sources…"
      : provider === "movies"
        ? "Search movies & series…"
        : "Search anime…";
  const searchLabel =
    searchScope === "all"
      ? "Search all sources"
      : provider === "movies"
        ? "Search movies and series"
        : "Search anime";

  return (
    <header
      ref={headerRef}
      className={`firn-navbar${showDockedSearch ? " search-docked" : ""} ${
        scrolled || showDockedSearch ? "scrolled" : ""
      }`}
      data-refract-lens="pill"
      data-refract-when="scrolled"
      data-crack-surface="lintel"
    >
      <div className="firn-navbar-inner">
        <div className="nav-start-cluster">
          <button
            type="button"
            className="brand-lockup"
            onClick={onBrandClick}
            aria-label="Episode Desk home"
          >
            <FirnLogo size={33} />
            <span className="brand-wordmark">Episode Desk</span>
          </button>

          <span className="nav-brand-divider" aria-hidden="true" />

          <div
            className="provider-rail"
            role="tablist"
            aria-label="Content source"
            onKeyDown={providerKeys.onKeyDown}
            ref={railRef}
            data-refract-lens="pill"
            data-refract-only="glass"
          >
            <div
              className="rail-liquid-droplet"
              ref={dropletRef}
              aria-hidden="true"
            />
            <button
              type="button"
              role="tab"
              data-tab-value="anime"
              aria-selected={railValue === "anime"}
              tabIndex={railValue === "anime" ? 0 : -1}
              className={`provider-tab ${railValue === "anime" ? "active" : ""}`}
              data-elastic="0.9"
              onClick={() => onProviderChange("anime")}
            >
              Anime
            </button>
            <button
              type="button"
              role="tab"
              data-tab-value="movies"
              aria-selected={railValue === "movies"}
              tabIndex={railValue === "movies" ? 0 : -1}
              className={`provider-tab ${railValue === "movies" ? "active" : ""}`}
              data-elastic="0.9"
              onClick={() => onProviderChange("movies")}
            >
              Movies &amp; Series
            </button>
            <button
              type="button"
              role="tab"
              data-tab-value="all"
              aria-selected={railValue === "all"}
              tabIndex={railValue === "all" ? 0 : -1}
              className={`provider-tab provider-tab-all ${railValue === "all" ? "active" : ""}`}
              data-elastic="0.9"
              onClick={() => onProviderChange("all")}
              title="Search Anime and Movies & Series together"
            >
              All
            </button>
          </div>
        </div>

        <DockedSearch
          query={query}
          onQueryChange={onQueryChange}
          visible={showDockedSearch}
          placeholder={searchPlaceholder}
          label={searchLabel}
          inputRef={inputRef}
          suggest={suggest}
        />

        <div className="nav-actions">
          <DesktopMenu />
          {onToggleTheater && (
            <TheaterControl
              theater={theater}
              busy={theaterBusy}
              onToggle={onToggleTheater}
            />
          )}
          <button
            type="button"
            className={`queue-trigger-btn ${queueOpen ? "open" : ""} ${
              activeJobsCount > 0 ? "is-active" : ""
            }`}
            data-elastic="1"
            data-refract-lens="pill"
            data-refract-only="glass"
            onClick={onToggleQueue}
            aria-label="Open download queue"
          >
            {/* Upgrade #24: ambient progress fill + live percent in the button. */}
            {activeJobsCount > 0 && (
              <span className="queue-ambient-track" aria-hidden="true">
                <span
                  className={`queue-ambient-fill ${
                    activePercent == null ? "indeterminate" : ""
                  }`}
                  style={
                    activePercent != null
                      ? {
                          transform: `scaleX(${Math.max(0.04, Math.min(1, activePercent / 100))})`,
                        }
                      : undefined
                  }
                />
              </span>
            )}
            <Layers size={15} />
            <span className="queue-btn-label">Queue</span>
            {activeJobsCount > 0 && activePercent != null && (
              <span className="queue-live-percent" aria-hidden="true">
                {activePercent}%
              </span>
            )}
            {totalQueueCount > 0 && (
              <span
                className={`queue-badge-dot ${activeJobsCount > 0 ? "live" : ""}`}
              >
                {totalQueueCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`settings-icon-btn ${settingsOpen ? "open" : ""}`}
            data-elastic="1"
            data-refract-lens="pill"
            data-refract-only="glass"
            onClick={onToggleSettings}
            aria-label="Settings"
            title="Settings"
          >
            <Settings size={17} />
          </button>
        </div>
      </div>
    </header>
  );
};

export const Navbar = React.memo(NavbarInner);
