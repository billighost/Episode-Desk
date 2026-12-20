import React, { useEffect, useRef } from "react";

interface SnowGrainParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
}

/**
 * Upgrade #10: the grain is a static SVG feTurbulence tile, not a 160×160
 * ImageData buffer built with 102,400 Math.random() calls on every load. It is
 * a string constant the browser caches and rasterises once.
 */
const GRAIN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><filter id="g"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="180" height="180" filter="url(%23g)" opacity="0.55"/></svg>`;
const GRAIN_URL = `url("data:image/svg+xml;charset=utf-8,${GRAIN_SVG}")`;

export const FirnSnowLayer: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);
    let frameId = 0;
    // Upgrade #9: the animation sleeps while the tab is in the background, so
    // a backgrounded desk costs no frames at all.
    let running = document.visibilityState !== "hidden";

    const particles: SnowGrainParticle[] = Array.from({ length: 64 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: 0.9 + Math.random() * 2.1,
      vy: -0.14 + Math.random() * 0.34,
      r: 0.65 + Math.random() * 1.2,
      alpha: 0.11 + Math.random() * 0.24,
    }));

    function onResize() {
      if (!canvas) return;
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    }

    function tick() {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy + Math.sin(p.x * 0.01) * 0.14;
        if (p.x > width + 10) {
          p.x = -10;
          p.y = Math.random() * height;
        }
        if (p.y < -10) p.y = height + 10;
        if (p.y > height + 10) p.y = -10;

        ctx.fillStyle = `rgba(116, 110, 98, ${p.alpha})`;
        ctx.beginPath();
        ctx.ellipse(p.x, p.y, p.r * 1.85, p.r * 0.72, 0.03, 0, Math.PI * 2);
        ctx.fill();
      }
      frameId = window.requestAnimationFrame(tick);
    }

    function start() {
      if (running) return;
      running = true;
      frameId = window.requestAnimationFrame(tick);
    }

    function stop() {
      running = false;
      window.cancelAnimationFrame(frameId);
    }

    function onVisibility() {
      if (document.visibilityState === "hidden") stop();
      else start();
    }

    window.addEventListener("resize", onResize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    if (running) frameId = window.requestAnimationFrame(tick);

    return () => {
      stop();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <>
      <div
        className="firn-grain-layer"
        style={{ backgroundImage: GRAIN_URL }}
        aria-hidden="true"
      />
      <canvas ref={canvasRef} className="firn-saltation-canvas" aria-hidden="true" />
    </>
  );
};
