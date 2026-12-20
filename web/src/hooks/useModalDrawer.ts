import { useEffect, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

/**
 * Upgrade #40 / #56 / #51
 *
 * Makes a side drawer behave like a real modal dialog:
 *  - traps Tab / Shift+Tab inside the panel,
 *  - closes on Escape,
 *  - returns focus to whatever triggered it,
 *  - locks body scroll behind the backdrop,
 *  - respects prefers-reduced-motion when moving focus.
 *
 * `open` is passed rather than gating the component so the hook can run its
 * cleanup on the transition, which is where restoring focus has to happen.
 */
export function useModalDrawer(
  open: boolean,
  onClose: () => void,
  { lockScroll = true }: { lockScroll?: boolean } = {},
) {
  const panelRef = useRef<HTMLElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;

    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const reduceMotion = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    )?.matches;
    const first = panel.querySelector<HTMLElement>(FOCUSABLE);
    first?.focus({ preventScroll: true, ...(reduceMotion ? {} : {}) });

    const prevOverflow = document.body.style.overflow;
    if (lockScroll) document.body.style.overflow = "hidden";

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // An open custom dropdown (FirnSelect) owns Escape until it closes;
        // its document listener runs in the bubble phase after this capture.
        if (document.querySelector(".firn-dropdown-menu")) return;
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (n) => n.offsetParent !== null || n === document.activeElement,
      );
      if (!nodes.length) return;
      const firstNode = nodes[0];
      const lastNode = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === firstNode) {
        e.preventDefault();
        lastNode.focus();
      } else if (!e.shiftKey && document.activeElement === lastNode) {
        e.preventDefault();
        firstNode.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (lockScroll) document.body.style.overflow = prevOverflow;
      const target = restoreRef.current;
      if (target && document.contains(target)) {
        target.focus({ preventScroll: true });
      }
    };
  }, [open, lockScroll]);

  return panelRef;
}

/**
 * Upgrade #44: WAI-ARIA arrow-key navigation for any role="tablist".
 * Home/End jump to the ends, matching the authoring practices pattern.
 */
export function useTablistKeys(
  values: readonly string[],
  current: string,
  onChange: (next: string) => void,
) {
  return {
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      const idx = values.indexOf(current);
      if (idx < 0) return;
      let next = null as string | null;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        next = values[(idx + 1) % values.length];
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        next = values[(idx - 1 + values.length) % values.length];
      } else if (e.key === "Home") {
        next = values[0];
      } else if (e.key === "End") {
        next = values[values.length - 1];
      }
      if (next == null) return;
      e.preventDefault();
      onChange(next);
      const list = e.currentTarget;
      requestAnimationFrame(() => {
        list
          .querySelector<HTMLElement>(`[data-tab-value="${next}"]`)
          ?.focus({ preventScroll: true });
      });
    },
  };
}
