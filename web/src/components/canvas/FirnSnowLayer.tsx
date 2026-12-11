import React, { useEffect, useRef, useState } from "react";

interface SnowGrainParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  alpha: number;
}

export const FirnSnowLayer: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [grainUrl, setGrainUrl] = useState<string>("");

  useEffect(() => {
    const offscreen = document.createElement("canvas");
    offscreen.width = 160;
    offscreen.height = 160;
    const gctx = offscreen.getContext("2d");
    if (gctx) {
      const img = gctx.createImageData(160, 160);
      for (let i = 0; i < img.data.length; i += 4) {
        const val = (Math.random() * 255) | 0;
        img.data[i] = val;
        img.data[i + 1] = val;
        img.data[i + 2] = val;
        img.data[i + 3] = 255;
      }
      gctx.putImageData(img, 0, 0);
      setGrainUrl(offscreen.toDataURL("image/png"));
    }
  }, []);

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

    window.addEventListener("resize", onResize, { passive: true });
    frameId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <>
      {grainUrl && (
        <div
          className="firn-grain-layer"
          style={{ backgroundImage: `url(${grainUrl})` }}
          aria-hidden="true"
        />
      )}
      <canvas ref={canvasRef} className="firn-saltation-canvas" aria-hidden="true" />
    </>
  );
};
