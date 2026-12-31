const CACHE_NAME = "evhub-shell-v10";
const SHELL = [
  "/index.html",
  "/shared.js",
  "/app.js",
  "/modules/booking-features.js",
  "/modules/safety-features.js",
  "/modules/ai-smart-features.js",
  "/modules/analytics-features.js",
];
const STATIC_FILES = new Set([
  ...SHELL,
  "/assets/qrcode.js",
  "/assets/jsqr.js",
]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith("evhub-shell-") && key !== CACHE_NAME,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    !STATIC_FILES.has(path)
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(request);
        if (response.ok) {
          await cache.put(path, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return (await cache.match(path)) || Response.error();
      }
    })(),
  );
});
