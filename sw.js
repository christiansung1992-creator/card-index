// Service worker: stale-while-revalidate for the app shell and card images (cached copy is served at
// once, then refreshed in the background, so a deploy reaches the phone on the next open). API never cached.
// Bump CACHE when the SHELL list changes so old copies are dropped.
const CACHE = 'pokebinder-shell-v4';
const IMG_CACHE = 'pokebinder-img-v1';
const NARUTO_IMG_CACHE = 'pokebinder-img-naruto-v1';
const NARUTO_IMG_HOSTS = ['img.jonin.cards', 'static-sg.kayouofficial.com'];
const NARUTO_IMG_MAX = 300; // oldest go first; browsers count these as far bigger than they are
const SHELL = [
  './', './index.html', './manifest.webmanifest', './css/app.css',
  './js/app.js', './js/cards.js', './js/collection.js', './js/games.js', './js/identify.js', './js/install.js', './js/lists.js', './js/match.js', './js/match-naruto.js',
  './js/naruto.js', './js/parse.js', './js/photo.js', './js/pile.js', './js/review.js', './js/scan.js', './js/steady.js', './js/store.js', './js/tcgdex.js',
  './js/views/add.js', './js/views/binder.js', './js/views/detail.js', './js/views/review.js', './js/views/scan.js', './js/views/search.js', './js/views/settings.js',
  './data/kayou.json', './data/mythos.json',
  './icons/icon-180.png', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => ![CACHE, IMG_CACHE, NARUTO_IMG_CACHE].includes(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trim(cache) {
  const keys = await cache.keys(); // oldest first
  await Promise.all(keys.slice(0, Math.max(0, keys.length - NARUTO_IMG_MAX)).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'api.tcgdex.net') return; // network-only
  const naruto = NARUTO_IMG_HOSTS.includes(url.hostname);
  if (naruto || url.hostname === 'assets.tcgdex.net') {
    e.respondWith(caches.open(naruto ? NARUTO_IMG_CACHE : IMG_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      const fresh = fetch(req).then(async (res) => {
        if (res.ok || res.type === 'opaque') {
          await cache.put(req, res.clone()).catch(() => {});
          if (naruto) await trim(cache);
        }
        return res;
      }).catch(() => null);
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
