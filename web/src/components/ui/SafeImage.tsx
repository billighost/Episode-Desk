import React, { useEffect, useState } from "react";

/**
 * Route every remote poster/snapshot through the local image proxy (/api/image).
 * The proxy adds the Referer/Origin headers CDNs require, retries through the
 * authenticated browser tab when Cloudflare challenges a plain fetch, and
 * caches bytes on disk so posters load instantly (and offline) afterwards.
 */
const LOCAL_OR_DATA_RE = /^(?:\/(?!\/)|data:|blob:)/i;
const HTTP_URL_RE = /^https?:\/\//i;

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
 * proxy, fades in once loaded, and swaps to `fallback` on error. If the proxy
 * itself cannot deliver the bytes it retries the direct URL once before giving
 * up, so a CDN that only allows browser Referer headers still renders.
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
  const direct = src && HTTP_URL_RE.test(src) ? src : null;
  const [attempt, setAttempt] = useState<0 | 1>(0);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  // Reset when the source changes (card reuse across pages/providers).
  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    setLoaded(false);
  }, [src]);

  const currentSrc =
    attempt === 0 ? proxied : attempt === 1 && direct && proxied !== direct ? direct : null;

  if (!currentSrc || failed) return <>{fallback}</>;

  return (
    <img
      {...imgProps}
      src={currentSrc}
      alt={alt}
      loading={loading}
      decoding={decoding}
      referrerPolicy={imgProps?.referrerPolicy ?? "no-referrer"}
      className={`${className} ${loaded ? "is-loaded" : ""}`.trim()}
      onLoad={() => setLoaded(true)}
      onError={() => {
        // Proxy failed → try the direct URL once; direct failed → fallback.
        if (attempt === 0 && direct && proxied !== direct) {
          setAttempt(1);
        } else {
          setFailed(true);
        }
      }}
    />
  );
};

export const SafeImage = React.memo(SafeImageInner);
