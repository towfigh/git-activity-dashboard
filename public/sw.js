const cacheName = 'git-activity-offline-v2';
const cachePrefix = 'git-activity-offline-';
const offlineAssets = ['/offline.html', '/offline.css', '/favicon.svg', '/theme.js'];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll(offlineAssets);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function networkFirst(request, fallbackPath) {
  try {
    // Git responses and the dashboard shell must never be stored for offline use.
    return await fetch(request);
  } catch {
    const cache = await caches.open(cacheName);
    return (await cache.match(fallbackPath)) || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(networkFirst(request, '/offline.html'));
  } else if (offlineAssets.includes(url.pathname)) {
    event.respondWith(networkFirst(request, url.pathname));
  }
});
