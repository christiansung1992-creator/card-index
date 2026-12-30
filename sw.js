// Service worker: stale-while-revalidate for the app shell and card images (cached copy is served at
// once, then refreshed in the background, so a deploy reaches the phone on the next open). API never cached.
// Bump CACHE when the SHELL list changes so old copies are dropped.
const CACHE = 'pokebinder-shell-v2';
const IMG_CACHE = 'pokebinder-img-v1';
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/collection.js', './js/match.js', './js/parse.js', './js/scan.js', './js/store.js', './js/tcgdex.js',
  './js/views/binder.js', './js/views/detail.js', './js/views/scan.js', './js/views/search.js', './js/views/settings.js',
  './icons/icon-180.png', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== IMG_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'api.tcgdex.net') return; // network-only
  if (url.hostname === 'assets.tcgdex.net') {
    e.respondWith(caches.open(IMG_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      const fresh = fetch(req).then((res) => { if (res.ok || res.type === 'opaque') cache.put(req, res.clone()); return res; }).catch(() => null);
      e.waitUntil(fresh);
      return hit || (await fresh) || Response.error();
    }));
    return;
  }
  if (url.origin === location.origin) {
    e.respondWith(caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const refresh = fetch(req, { cache: 'no-cache' }).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; });
      e.waitUntil(refresh.catch(() => {})); // offline: the cached copy is all we need
      return hit || refresh;
    }));
  }
});
