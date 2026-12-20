// Episode Desk service worker (scope "/").
//
// Strategies:
//   - Navigations: network-first, refresh cache under the request URL, fall
//     back to the cached "/" shell when offline.
//   - App shell (/, /index.html, /desk.js, /desk.css, /manifest.webmanifest):
//     network-first with cache fallback.
//   - Fonts and icons (/fonts/*, /icons/*, /favicon*): cache-first.
//   - Never handles /api/*, /files/*, non-GET, cross-origin, or Range requests.

const CACHE_NAME = "episode-desk-v1";
const CACHE_PREFIX = "episode-desk-";

// These files are expected to exist when deployed. Precache still tolerates a
// missing entry (Promise.allSettled) so one absent asset never aborts install.
const PRECACHE_URLS = [
  "/",
  "/desk.css",
  "/desk.js",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-180.png",
  "/fraunces-latin-wght-normal.woff2",
  "/fraunces-latin-wght-italic.woff2",
  "/dm-sans-latin-wght-normal.woff2",
  "/ibm-plex-mono-latin-400-normal.woff2",
  "/apple-touch-icon.png",
];

const SHELL_PATHS = new Set([
  "/",
  "/index.html",
  "/desk.js",
  "/desk.css",
  "/manifest.webmanifest",
]);

function isCacheable(response) {
  return Boolean(response && response.ok && response.type === "basic" && !response.redirected);
}

async function precacheOne(cache, url) {
  const response = await fetch(new Request(url, { cache: "reload" }));
  if (!response.ok) throw new Error(`${url} -> HTTP ${response.status}`);
  await cache.put(url, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Tolerant individual adds: a single missing file does not fail install.
      const results = await Promise.allSettled(PRECACHE_URLS.map((url) => precacheOne(cache, url)));
      for (const result of results) {
        if (result.status === "rejected") {
          console.warn("[episode-desk sw] precache skipped:", result.reason?.message || result.reason);
        }
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

function offlineResponse() {
  return new Response("Offline. Reconnect to load Episode Desk.", {
    status: 503,
    statusText: "Offline",
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

// Network-first with cache refresh. On failure (or a non-ok response) fall
// back to the cached request, then optionally to the cached "/" shell.
async function networkFirst(request, event, { fallbackToRoot = false } = {}) {
  const cache = await caches.open(CACHE_NAME);
  const cacheKey = fallbackToRoot && request.mode === "navigate" ? "/" : request;
  try {
    const response = await fetch(request);
    // Redirects (e.g. /?pin=1234 auto-login) must reach the browser intact;
    // never replace them with the cached shell.
    if (
      response.type === "opaqueredirect" ||
      response.redirected ||
      (response.status >= 300 && response.status < 400)
    ) {
      return response;
    }
    if (isCacheable(response)) {
      event.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
      return response;
    }
    const cached = await cache.match(request);
    if (cached) return cached;
    if (fallbackToRoot) {
      const shell = await cache.match("/");
      if (shell) return shell;
    }
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    if (fallbackToRoot) {
      const shell = await cache.match("/");
      if (shell) return shell;
    }
    return offlineResponse();
  }
}

// Cache-first for immutable-ish fonts and icons; cache only ok basic responses.
async function cacheFirst(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (isCacheable(response)) {
      event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
    }
    return response;
  } catch {
    return Response.error();
  }
}

function isStaticAsset(pathname) {
  return (
    pathname.startsWith("/fonts/") ||
    /\.(woff2?|ttf)$/i.test(pathname) ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/favicon") ||
    pathname === "/apple-touch-icon.png"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // API responses, file downloads and Range requests (e.g. media streaming)
  // must always go straight to the network and never touch the cache.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/files/")) return;
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, event, { fallbackToRoot: true }));
    return;
  }
  if (SHELL_PATHS.has(url.pathname)) {
    event.respondWith(networkFirst(request, event));
    return;
  }
  if (isStaticAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, event));
  }
});
