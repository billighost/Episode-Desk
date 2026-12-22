import React, { useEffect, useRef, useState } from "react";

/**
 * Route every remote poster/snapshot through the local image proxy (/api/image).
 * The proxy adds the Referer/Origin headers CDNs require, retries through the
 * authenticated browser tab when Cloudflare challenges a plain fetch, and
 * caches bytes on disk so posters load instantly (and offline) afterwards.
 */
const LOCAL_OR_DATA_RE = /^(?:\/(?!\/)|data:|blob:)/i;
const HTTP_URL_RE = /^https?:\/\//i;

/**
 * Global cap on in-flight poster/snapshot requests.
 *
 * The desk page and its API share one HTTP/1.1 origin, and browsers open at
 * most 6 connections per origin. When a poster CDN is slow or blocked, a
 * burst of image requests can occupy every connection and make API calls
 * (like turning the theater on) wait seconds in the browser's queue. Keeping
 * at most 4 image loads in flight leaves connections free for the API, and
 * only images actually near the viewport may hold a slot.
 */
const MAX_CONCURRENT_IMAGES = 3;
let activeImages = 0;
const imageWaiters: Array<() => void> = [];

function pumpImageQueue() {
  while (activeImages < MAX_CONCURRENT_IMAGES && imageWaiters.length) {
    const run = imageWaiters.shift()!;
    activeImages += 1;
    run();
  }
}

/** Queue `start` until an image slot is free. Returns an idempotent cancel/release. */
function enqueueImageLoad(start: () => void): () => void {
  let state: "queued" | "active" | "released" = "queued";
  const run = () => {
    if (state !== "queued") return;
    state = "active";
    start();
  };
  imageWaiters.push(run);
  pumpImageQueue();
  return () => {
    if (state === "released") return;
    if (state === "active") {
      state = "released";
      activeImages = Math.max(0, activeImages - 1);
      pumpImageQueue();
      return;
    }
    state = "released";
    const i = imageWaiters.indexOf(run);
    if (i >= 0) imageWaiters.splice(i, 1);
  };
}

// One shared observer decides when an image is close enough to the viewport
// to be worth fetching (and holding a slot). Off-screen lazy images never
// consume a connection slot.
type Observed = { onVisible: () => void };
let sharedObserver: IntersectionObserver | null = null;
const observed = new Map<Element, Observed>();

function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!sharedObserver) {
    sharedObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const item = observed.get(entry.target);
          if (!item) continue;
          observed.delete(entry.target);
          sharedObserver?.unobserve(entry.target);
          item.onVisible();
        }
      },
      { rootMargin: "320px 0px" },
    );
  }
  return sharedObserver;
}

function observeVisibility(el: Element, onVisible: () => void): () => void {
  const observer = getObserver();
  if (!observer) {
    onVisible();
    return () => {};
  }
  const entry: Observed = { onVisible };
  observed.set(el, entry);
  observer.observe(el);
  return () => {
    if (observed.get(el) === entry) {
      observed.delete(el);
      observer.unobserve(el);
    }
  };
}

export function proxyImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = String(rawUrl).trim();
  if (!trimmed) return null;
  // Already local (proxy, data URI, blob) — leave it alone.
  if (LOCAL_OR_DATA_RE.test(trimmed)) return trimmed;
  if (!HTTP_URL_RE.test(trimmed)) return null;
  return `/api/image?url=${encodeURIComponent(trimmed)}`;
}

interface SafeImageProps {
  src: string | null | undefined;
  /** Decorative by default: the surrounding button/label carries the title. */
  alt?: string;
  className?: string;
  loading?: "eager" | "lazy";
  decoding?: "async" | "sync" | "auto";
  /** Rendered when the source is missing or fails to load. */
  fallback: React.ReactNode;
  /** Extra props for the <img> (e.g. referrerPolicy). */
  imgProps?: React.ImgHTMLAttributes<HTMLImageElement>;
}

/**
 * An <img> that never shows a broken-image glyph: it routes through the image
 * proxy, waits until it is near the viewport AND a concurrency slot is free
 * (so posters can never starve the API), fades in once loaded, and swaps to
 * `fallback` on error.
 */
const SafeImageInner: React.FC<SafeImageProps> = ({
  src,
  alt = "",
  className = "",
  loading = "lazy",
  decoding = "async",
  fallback,
  imgProps,
}) => {
  const proxied = proxyImageUrl(src);
  const [slotFor, setSlotFor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);

  // Reset when the source changes (card reuse across pages/providers).
  useEffect(() => {
    setSlotFor(null);
    setFailed(false);
    setLoaded(false);
  }, [proxied]);

  useEffect(() => {
    if (!proxied || failed) return;
    const el = imgRef.current;
    if (!el) return;
    let cancelled = false;
    let unobserve: () => void = () => {};
    const requestSlot = () => {
      if (cancelled) return;
      const release = enqueueImageLoad(() => {
        if (!cancelled) setSlotFor(proxied);
      });
      releaseRef.current = release;
    };
    if (loading === "eager") requestSlot();
    else unobserve = observeVisibility(el, requestSlot);
    return () => {
      cancelled = true;
      unobserve();
      if (releaseRef.current) {
        releaseRef.current();
        releaseRef.current = null;
      }
    };
  }, [proxied, loading, failed]);

  const releaseSlot = () => {
    releaseRef.current?.();
    releaseRef.current = null;
  };

  if (!proxied) return <>{fallback}</>;
  if (failed) return <>{fallback}</>;
  // Only load the exact URL a slot was granted for; a recycled card must not
  // inherit the previous image's slot for its new source.
  const slot = slotFor === proxied;

  return (
    <img
      {...imgProps}
      ref={imgRef}
      src={slot ? proxied : undefined}
      alt={alt}
      loading={loading}
      decoding={decoding}
      referrerPolicy={imgProps?.referrerPolicy ?? "no-referrer"}
      className={`${className} ${loaded ? "is-loaded" : ""}`.trim()}
      onLoad={() => {
        setLoaded(true);
        releaseSlot();
      }}
      onError={() => {
        setFailed(true);
        releaseSlot();
      }}
    />
  );
};

export const SafeImage = React.memo(SafeImageInner);
