/* Service Worker for קרדקס תרופות - אופק
 * Security rule: cache ONLY static UI shell assets.
 * NEVER cache POST requests, Apps Script responses, Google auth requests, or resident data.
 */
const SHELL_CACHE = 'ofek-meds-shell-v18';
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './manifest.webmanifest',
  './design/ofek-theme.css',
  './design/ofek-theme.css?v=18',
  './styles.css?v=18',
  './ui.css',
  './ui.css?v=18',
  './safe-area.js',
  './safe-area.js?v=18',
  './pdf.js?v=13',
  './app.js?v=18',
  './fonts/assistant-hebrew.woff2',
  './fonts/assistant-latin.woff2',
  './fonts/assistant-latin-ext.woff2',
  './fonts/frank-ruhl-libre-hebrew.woff2',
  './fonts/frank-ruhl-libre-latin.woff2',
  './fonts/frank-ruhl-libre-latin-ext.woff2',
  './pdf.js',
  './fonts/david-libre-hebrew-400-normal.woff2',
  './fonts/david-libre-hebrew-500-normal.woff2',
  './fonts/david-libre-hebrew-700-normal.woff2',
  './fonts/david-libre-latin-400-normal.woff2',
  './fonts/david-libre-latin-500-normal.woff2',
  './fonts/david-libre-latin-700-normal.woff2',
  './fonts/david-libre-latin-ext-400-normal.woff2',
  './fonts/david-libre-latin-ext-500-normal.woff2',
  './fonts/david-libre-latin-ext-700-normal.woff2',

  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './favicon-32.png',
  './favicon.ico',
  './logos/ofek.png',
  './logos/lotem.png',
  './logos/gefen.png',
  './logos/elisha.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

const RUNTIME_CACHE = 'ofek-meds-scan-v13';

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Never intercept or cache non-GET requests (all API calls are POST).
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin === self.location.origin && url.pathname.endsWith('/ms-callback.html')) return;
  // Never cache any cross-origin request (Apps Script, Google APIs, etc.).
  if (url.origin !== self.location.origin) return;

  // Scanner code and OpenCV are loaded lazily; cache them after first use (cache-first).
  if (url.origin === self.location.origin && (url.pathname.endsWith('/scan.js') || url.pathname.indexOf('/vendor/') !== -1)) {
    event.respondWith(
      caches.open(RUNTIME_CACHE).then((cache) => cache.match(req).then((hit) => hit || fetch(req).then((resp) => {
        if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone()).catch(() => {});
        return resp;
      })))
    );
    return;
  }

  // Speed fix (v12): cache-first for versioned files (?v=...) and for fonts, logos and icons.
  // A new release changes the ?v= value and/or the cache name, so updates still arrive.
  // Page loads (index.html / ./), config.js and ms-callback.html stay network-first below.
  var isPage = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  var versioned = url.searchParams.has('v');
  var immutableAsset = /\/(fonts|logos)\//.test(url.pathname) || /\/(icon-192\.png|icon-512\.png|apple-touch-icon\.png|favicon-32\.png|favicon\.ico|icon\.svg)$/.test(url.pathname);
  if (!isPage && (versioned || immutableAsset)) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(function (cache) {
        return cache.match(req).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (resp) {
            if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone()).catch(function () {});
            return resp;
          });
        });
      })
    );
    return;
  }

  // Network-first for static shell files so updates appear immediately,
  // falling back to cached shell when offline.
  event.respondWith(
    fetch(req)
      .then((resp) => {
        if (resp && resp.ok && resp.type === 'basic') {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
