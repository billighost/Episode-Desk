import { useEffect, useState } from "react";

export interface ScrollMorphState {
  /** True once the page has scrolled past the navbar morph start threshold. */
  scrolled: boolean;
  /** True once the docked search should take over from the hero search. */
  docked: boolean;
}

/**
 * Drive the hero/navbar scroll morph imperatively through CSS custom
 * properties on <html> so scrolling never re-renders the React tree every
 * frame. Only the two boolean thresholds that actually change DOM structure
 * (navbar scrolled styling + docked search) trigger a state update.
 *
 * CSS variables written:
 *   --scroll-progress : 0..1 across [startPx, endPx]
 *   --hero-pointer    : "none" once the hero is mostly faded out
 */
export function useScrollMorph(startPx = 18, endPx = 148): ScrollMorphState {
  const [morph, setMorph] = useState<ScrollMorphState>({
    scrolled: false,
    docked: false,
  });

  useEffect(() => {
    let frame = 0;
    let lastScrolled = false;
    let lastDocked = false;
    let lastPointer = "auto";
    const root = document.documentElement;

    function measure() {
      frame = 0;
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const clamped = Math.min(1, Math.max(0, (y - startPx) / (endPx - startPx)));
      const rounded = Math.round(clamped * 100) / 100;
      root.style.setProperty("--scroll-progress", String(rounded));
      const pointer = clamped > 0.65 ? "none" : "auto";
      if (pointer !== lastPointer) {
        lastPointer = pointer;
        root.style.setProperty("--hero-pointer", pointer);
      }
      const scrolled = rounded > 0.08;
      const docked = rounded >= 0.62;
      if (scrolled !== lastScrolled || docked !== lastDocked) {
        lastScrolled = scrolled;
        lastDocked = docked;
        setMorph({ scrolled, docked });
      }
    }

    // Scroll fires far faster than paint. Coalescing to one measurement per
    // animation frame keeps the morph off the hot path.
    function update() {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    }

    measure();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      root.style.removeProperty("--scroll-progress");
      root.style.removeProperty("--hero-pointer");
    };
  }, [startPx, endPx]);

  return morph;
}
