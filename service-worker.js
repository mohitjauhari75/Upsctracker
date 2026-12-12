// service-worker.js — enables "Install app" / "Add to Home Screen" and basic offline access.
// v3: hard-disable HTTP caching for HTML/JS/manifest so updates always show up
// immediately, even on browsers that were aggressively caching earlier versions.
const CACHE_NAME = 'upsc-tracker-v3-' + Date.now();

// Only cache immutable assets (icons). HTML + sync code must always be fresh.
const ICON_CACHE = [
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ICON_CACHE)).catch(()=>{})
  );
  self.skipWaiting(); // activate the new SW immediately, don't wait for old tabs to close
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        // nuke every cache that isn't from this exact activation —
        // this is what actually clears out stale v1/v2 caches on upgrade
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim()) // take control of already-open tabs right away
  );
});

// Network-first (and cache:'no-store' so the browser's own HTTP cache is
// bypassed too, not just the Cache Storage API) for everything critical:
// GitHub API, HTML files, gh-sync.js, manifest.
self.addEventListener('fetch', (event) => {
  const url = event.request.url;

  if (url.includes('api.github.com') || url.includes('.html') ||
      url.includes('gh-sync.js') || url.includes('manifest.json') ||
      event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request, { cache: 'no-store' }).catch(() => {
        // If offline and asking for an icon, try cache
        if (url.includes('.png')) return caches.match(event.request);
        throw new Error('Network error');
      })
    );
    return;
  }

  // Cache icons only
  if (url.includes('.png')) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        return cached || fetch(event.request)
          .then((response) => {
            if (response && response.status === 200) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
            }
            return response;
          })
          .catch(() => cached);
      })
    );
  }
});

// Let pages ask the SW to check for its own update right away
// (used by the "🔄 Force Sync" flow to also refresh the app shell).
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
