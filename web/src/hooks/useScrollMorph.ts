import { useEffect, useState } from "react";

export interface ScrollMorphState {
  progress: number;
  docked: boolean;
}

export function useScrollMorph(startPx = 18, endPx = 148): ScrollMorphState {
  const [morph, setMorph] = useState<ScrollMorphState>({
    progress: 0,
    docked: false,
  });

  useEffect(() => {
    function update() {
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const clamped = Math.min(1, Math.max(0, (y - startPx) / (endPx - startPx)));
      const rounded = Math.round(clamped * 100) / 100;
      const docked = rounded >= 0.62;
      setMorph((prev) =>
        prev.progress === rounded && prev.docked === docked
          ? prev
          : { progress: rounded, docked },
      );
    }

    update();
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update, { passive: true });
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [startPx, endPx]);

  return morph;
}
