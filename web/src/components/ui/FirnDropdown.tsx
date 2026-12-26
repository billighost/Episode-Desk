import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

/**
 * Upgrade #46: a menu near the right edge of the viewport opens leftward and
 * one near the bottom opens upward, instead of hanging off-screen.
 */
function useFlipPlacement(
  open: boolean,
  rootRef: React.RefObject<HTMLDivElement | null>,
  preferred: "left" | "right",
) {
  const [flip, setFlip] = useState<{ horizontal: boolean; vertical: boolean }>({
    horizontal: false,
    vertical: false,
  });

  useLayoutEffect(() => {
    if (!open || !rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const menu = rootRef.current.querySelector<HTMLElement>(".firn-dropdown-menu");
    const menuWidth = menu?.offsetWidth || 220;
    const menuHeight = menu?.offsetHeight || 260;
    const roomRight = window.innerWidth - rect.left;
    const roomLeft = rect.right;
    const below = window.innerHeight - rect.bottom;
    const above = rect.top;

    setFlip({
      horizontal:
        (preferred === "left" && roomRight < menuWidth && roomLeft > roomRight) ||
        (preferred === "right" && roomLeft < menuWidth && roomRight > roomLeft),
      vertical: below < menuHeight && above > below,
    });
  }, [open, preferred, rootRef]);

  return flip;
}

export interface FirnOption<T extends string = string> {
  value: T;
  label: string;
  meta?: string | null;
  disabled?: boolean;
}

interface FirnSelectProps<T extends string = string> {
  value: T;
  options: FirnOption<T>[];
  onChange: (next: T) => void;
  ariaLabel: string;
  icon?: React.ReactNode;
  variant?: "default" | "compact" | "hollow";
  align?: "left" | "right";
  fullWidth?: boolean;
}

export function FirnSelect<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  icon,
  variant = "default",
  align = "left",
  fullWidth = false,
}: FirnSelectProps<T>) {
  const [open, setOpen] = useState<boolean>(false);
  const [focusIdx, setFocusIdx] = useState<number>(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === value),
    ),
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const flip = useFlipPlacement(open, rootRef, align);

  const selectedOption =
    options.find((o) => o.value === value) || options[0] || null;
    options.find((o) => o.value === value) || options[0] || null;

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onEscape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!options.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setFocusIdx(
          Math.max(
            0,
            options.findIndex((o) => o.value === value),
          ),
        );
      } else {
        setFocusIdx((prev) => (prev + 1) % options.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        setFocusIdx((prev) => (prev - 1 + options.length) % options.length);
      }
    } else if (e.key === "Enter" || e.key === " ") {
      if (open) {
        e.preventDefault();
        const candidate = options[focusIdx];
        if (candidate && !candidate.disabled) {
          onChange(candidate.value);
          setOpen(false);
        }
      }
    }
  };

  return (
    <div
      ref={rootRef}
      className={`firn-dropdown-root ${fullWidth ? "full-width" : ""}`}
    >
      <button
        type="button"
        className={`firn-dropdown-trigger variant-${variant} ${open ? "open" : ""}`}
        data-elastic="1"
        data-refract-lens="pill"
        data-refract-only="glass"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          setOpen((v) => !v);
          setFocusIdx(
            Math.max(
              0,
              options.findIndex((o) => o.value === value),
            ),
          );
        }}
        onKeyDown={handleKeyDown}
      >
        {icon && <span className="firn-dropdown-icon">{icon}</span>}
        <span className="firn-dropdown-label">
          {selectedOption?.label || ariaLabel}
        </span>
        <ChevronDown
          size={13}
          className={`firn-dropdown-chevron ${open ? "rotated" : ""}`}
        />
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          className={`firn-dropdown-menu align-${align} ${
            flip.horizontal ? "flip-horizontal" : ""
          } ${flip.vertical ? "flip-vertical" : ""}`}
          data-refract-lens="card"
          data-crack-surface="plaque"
        >
          {options.map((opt, idx) => {
            const active = opt.value === value;
            const focused = idx === focusIdx;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                disabled={opt.disabled}
                className={`firn-dropdown-option ${active ? "selected" : ""} ${
                  focused ? "focused" : ""
                }`}
                onMouseEnter={() => setFocusIdx(idx)}
                onClick={() => {
                  if (opt.disabled) return;
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                <span className="firn-opt-check">
                  {active ? <Check size={12} /> : null}
                </span>
                <span className="firn-opt-text">{opt.label}</span>
                {opt.meta && <span className="firn-opt-meta">{opt.meta}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface FirnMultiSelectProps {
  selectedValues: string[];
  options: FirnOption<string>[];
  onChange: (nextValues: string[]) => void;
  ariaLabel: string;
  emptyLabel?: string;
  icon?: React.ReactNode;
  align?: "left" | "right";
  footerAction?: {
    label: string;
    disabled?: boolean;
    onClick: () => void;
  };
  summaryOverride?: string;
}

export const FirnMultiSelect: React.FC<FirnMultiSelectProps> = ({
  selectedValues,
  options,
  onChange,
  ariaLabel,
  emptyLabel = "None",
  icon,
  align = "left",
  footerAction,
  summaryOverride,
}) => {
  const [open, setOpen] = useState<boolean>(false);
  const [focusIdx, setFocusIdx] = useState<number>(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();
  const flip = useFlipPlacement(open, rootRef, align);
  const selectedSet = new Set(selectedValues);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onEscape(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);

  const toggleOption = (val: string) => {
    const next = new Set(selectedSet);
    if (next.has(val)) {
      next.delete(val);
    } else {
      next.add(val);
    }
    const ordered = options
      .map((o) => o.value)
      .filter((v) => next.has(v));
    onChange(ordered);
  };

  let triggerSummary = summaryOverride || "";
  if (!triggerSummary) {
    if (selectedValues.length === 0) {
      triggerSummary = emptyLabel;
    } else if (selectedValues.length === 1) {
      triggerSummary =
        options.find((o) => o.value === selectedValues[0])?.label ||
        selectedValues[0];
    } else if (selectedValues.length === 2) {
      const names = selectedValues.map(
        (v) => options.find((o) => o.value === v)?.label || v,
      );
      triggerSummary = `${names[0]} + ${names[1]}`;
    } else {
      triggerSummary = `${selectedValues.length} selected`;
    }
  }

  return (
    <div ref={rootRef} className="firn-dropdown-root">
      <button
        type="button"
        className={`firn-dropdown-trigger variant-default ${open ? "open" : ""}`}
        data-elastic="1"
        data-refract-lens="pill"
        data-refract-only="glass"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          // Upgrade #45: the multi-select had no keyboard support at all.
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) {
              setOpen(true);
              const activeIdx = options.findIndex((o) => selectedSet.has(o.value));
              setFocusIdx(activeIdx >= 0 ? activeIdx : 0);
            } else {
              setFocusIdx((prev) =>
                e.key === "ArrowDown"
                  ? (prev + 1) % Math.max(1, options.length)
                  : (prev - 1 + options.length) % Math.max(1, options.length),
              );
            }
          } else if (e.key === "Escape" && open) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      >
        {icon && <span className="firn-dropdown-icon">{icon}</span>}
        <span className="firn-dropdown-label">{triggerSummary}</span>
        {selectedValues.length > 1 && !summaryOverride && (
          <span className="firn-dropdown-count">{selectedValues.length}</span>
        )}
        <ChevronDown
          size={13}
          className={`firn-dropdown-chevron ${open ? "rotated" : ""}`}
        />
      </button>

      {open && (
        <div
          id={listId}
          role="listbox"
          aria-multiselectable="true"
          aria-label={ariaLabel}
          className={`firn-dropdown-menu align-${align} multi ${
            flip.horizontal ? "flip-horizontal" : ""
          } ${flip.vertical ? "flip-vertical" : ""}`}
          data-refract-lens="card"
          data-crack-surface="plaque"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setFocusIdx((prev) =>
                e.key === "ArrowDown"
                  ? (prev + 1) % Math.max(1, options.length)
                  : (prev - 1 + options.length) % Math.max(1, options.length),
              );
            } else if ((e.key === "Enter" || e.key === " ") && options.length) {
              e.preventDefault();
              const opt = options[focusIdx];
              if (opt && !opt.disabled) toggleOption(opt.value);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
          ref={(node) => {
            if (!node) return;
            const focusedEl = node.querySelector<HTMLElement>(
              `[data-option-index="${focusIdx}"]`,
            );
            if (focusedEl && document.activeElement !== focusedEl) {
              focusedEl.focus({ preventScroll: true });
            }
          }}
        >
          {options.length > 0 && (
            <div className="firn-dropdown-quickbar">
              <button
                type="button"
                className="firn-quick-link"
                onClick={() =>
                  onChange(
                    options.filter((o) => !o.disabled).map((o) => o.value),
                  )
                }
              >
                All ({options.length})
              </button>
              <button
                type="button"
                className="firn-quick-link"
                onClick={() => onChange([])}
              >
                {emptyLabel}
              </button>
            </div>
          )}

          <div className="firn-dropdown-scroll">
            {options.length === 0 ? (
              <div className="firn-dropdown-empty">{emptyLabel}</div>
            ) : (
              options.map((opt, idx) => {
                const checked = selectedSet.has(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    data-option-index={idx}
                    aria-selected={checked}
                    disabled={opt.disabled}
                    tabIndex={idx === focusIdx ? 0 : -1}
                    className={`firn-dropdown-option ${
                      checked ? "selected" : ""
                    } ${idx === focusIdx ? "focused" : ""}`}
                    onMouseEnter={() => setFocusIdx(idx)}
                    onClick={() => toggleOption(opt.value)}
                  >
                    <span className={`firn-checkbox-box ${checked ? "checked" : ""}`}>
                      {checked && <Check size={11} />}
                    </span>
                    <span className="firn-opt-text">{opt.label}</span>
                    {opt.meta && <span className="firn-opt-meta">{opt.meta}</span>}
                  </button>
                );
              })
            )}
          </div>

          {footerAction && (
            <div className="firn-dropdown-footer">
              <button
                type="button"
                className="firn-btn-primary"
                data-elastic="1"
                data-refract-lens="pill"
                disabled={footerAction.disabled}
                onClick={() => {
                  footerAction.onClick();
                  setOpen(false);
                }}
                style={{ width: "100%", height: 34, justifyContent: "center", fontSize: 12.5 }}
              >
                {footerAction.label}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
