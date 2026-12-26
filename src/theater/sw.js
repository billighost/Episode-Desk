// Firn Theater service worker (scope "/").
//
// Strategies:
//   - Navigations: network-first, refresh cache under the request URL, fall
//     back to the cached "/" shell when offline.
//   - Static shell (/, /index.html, /theater/*, /manifest.webmanifest):
//     network-first, update cache on ok responses, fall back to cache match.
//   - Fonts/icons (/fonts/*, /icons/*, /favicon*, /qr.svg): cache-first,
//     storing ok basic responses on a cache miss.
//   - Other same-origin GETs (e.g. /theater/pdfjs): network-first with cache
//     fallback for ok responses.
//   - NEVER handles /api/*, Range requests, non-GET or cross-origin requests.

const CACHE_NAME = "firn-theater-v4";
const CACHE_PREFIX = "firn-theater-";

// Precache only the app shell so install stays fast and does not compete with
// the first session/roots/browse requests. Fonts, icons, PDF assets and the
// QR module are cached on first use by the fetch handlers below.
const PRECACHE_URLS = [
  "/",
  "/theater/theater.css",
  "/theater/materials.css",
  "/theater/app.js",
  "/theater/appearance.js",
  "/theater/optical.js",
  "/theater/cracks.js",
  "/theater/elastic.js",
  "/theater/player.js",
  "/theater/ui.js",
  "/theater/resume.js",
  "/theater/pdf-viewer.js",
  "/theater/pdf-viewer.css",
  "/manifest.webmanifest",
];

const SHELL_PATHS = new Set(["/", "/index.html", "/manifest.webmanifest"]);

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
          console.warn("[firn-theater sw] precache skipped:", result.reason?.message || result.reason);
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
  return new Response("Offline. Reconnect to load Firn Theater.", {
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

// Stale-while-revalidate for the static shell: paint instantly from cache and
// refresh in the background so updates land on the next load.
async function staleWhileRevalidate(request, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (isCacheable(response)) {
        event.waitUntil(cache.put(request, response.clone()).catch(() => {}));
      }
      return response;
    })
    .catch(() => null);
  if (cached) {
    event.waitUntil(network.then(() => undefined));
    return cached;
  }
  const response = await network;
  if (response) return response;
  return offlineResponse();
}

// Cache-first for fonts, icons and the QR mark; store only ok basic responses.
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

function isShellPath(pathname) {
  return (
    SHELL_PATHS.has(pathname) ||
    pathname === "/theater" ||
    pathname.startsWith("/theater/")
  );
}

function isStaticAsset(pathname) {
  return (
    pathname.startsWith("/fonts/") ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/favicon") ||
    pathname === "/qr.svg" ||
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

  // API responses (browse, thumbs, streaming, auth) and Range requests must
  // always go straight to the network and never touch the cache.
  if (url.pathname.startsWith("/api/")) return;
  if (request.headers.has("range")) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, event, { fallbackToRoot: true }));
    return;
  }
  if (isShellPath(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request, event));
    return;
  }
  if (isStaticAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, event));
    return;
  }

  // Everything else same-origin (e.g. /theater/pdfjs/*): network-first with a
  // cached copy as offline fallback.
  event.respondWith(networkFirst(request, event));
});
