import React, { useRef } from "react";
import { Layers, Search, Settings, X } from "lucide-react";
import { FirnLogo } from "../brand/FirnLogo";

interface NavbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  showDockedSearch: boolean;
  scrolled: boolean;
  activeJobsCount: number;
  totalQueueCount: number;
  queueOpen: boolean;
  settingsOpen: boolean;
  onBrandClick: () => void;
  onToggleQueue: () => void;
  onToggleSettings: () => void;
  dockedInputRef: React.RefObject<HTMLInputElement | null>;
}

export const Navbar: React.FC<NavbarProps> = ({
  query,
  onQueryChange,
  showDockedSearch,
  scrolled,
  activeJobsCount,
  totalQueueCount,
  queueOpen,
  settingsOpen,
  onBrandClick,
  onToggleQueue,
  onToggleSettings,
  dockedInputRef,
}) => {
  const internalRef = useRef<HTMLInputElement | null>(null);
  const inputRef = dockedInputRef || internalRef;

  return (
    <header className={`firn-navbar ${scrolled || showDockedSearch ? "scrolled" : ""}`}>
      <div className="firn-navbar-inner">
        <button
          type="button"
          className="brand-lockup"
          onClick={onBrandClick}
          aria-label="Episode Desk home"
        >
          <FirnLogo size={33} />
          <span className="brand-wordmark">Episode Desk</span>
        </button>

        <div className={`nav-search-slot ${showDockedSearch ? "visible" : ""}`}>
          <div className="nav-search-box">
            <Search size={15} />
            <input
              ref={inputRef}
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search anime…"
              aria-label="Search anime"
              tabIndex={showDockedSearch ? 0 : -1}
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
                tabIndex={showDockedSearch ? 0 : -1}
              >
                <X size={13} />
              </button>
            ) : (
              <span className="kbd-cap" aria-hidden="true">
                /
              </span>
            )}
          </div>
        </div>

        <div className="nav-actions">
          <button
            type="button"
            className={`queue-trigger-btn ${queueOpen ? "open" : ""}`}
            onClick={onToggleQueue}
            aria-label="Open download queue"
          >
            <Layers size={15} />
            <span>Queue</span>
            {totalQueueCount > 0 && (
              <span className={`queue-badge-dot ${activeJobsCount > 0 ? "live" : ""}`}>
                {totalQueueCount}
              </span>
            )}
          </button>

          <button
            type="button"
            className={`settings-icon-btn ${settingsOpen ? "open" : ""}`}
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
