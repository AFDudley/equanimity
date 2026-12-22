const CACHE_NAME = "equanimity-static-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isImmutableStaticPath(pathname) {
  return (
    pathname.startsWith("/assets/") ||
    (pathname.startsWith("/monoliths/") && pathname.endsWith(".fmesh")) ||
    pathname.startsWith("/icons/")
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept WebSocket upgrades, API endpoints, or health checks
  if (
    url.pathname.startsWith("/ws/") ||
    url.pathname === "/ws" ||
    url.pathname.startsWith("/api/") ||
    url.pathname === "/api" ||
    url.pathname === "/health"
  ) {
    return;
  }

  // Network-first for navigation (/, /index.html) so newly deployed builds
  // with bumped SCHEMA_HASH never get stuck on stale HTML/JS
  if (
    request.mode === "navigate" ||
    url.pathname === "/" ||
    url.pathname === "/index.html"
  ) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((cached) => cached || caches.match("/index.html") || caches.match("/")),
        ),
    );
    return;
  }

  // Cache-first for immutable hashed /assets/*, /monoliths/*.fmesh, and /icons/*
  if (isImmutableStaticPath(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            if (response.ok) {
              cache.put(request, response.clone());
            }
            return response;
          });
        }),
      ),
    );
  }
});
