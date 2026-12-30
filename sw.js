/* Service Worker for קרדקס תרופות - אופק
 * Security rule: cache ONLY static UI shell assets.
 * NEVER cache POST requests, Apps Script responses, Google auth requests, or resident data.
 */
const SHELL_CACHE = 'ofek-meds-shell-v4';
const SHELL_FILES = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './config.js',
  './manifest.webmanifest',
  './styles.css?v=4',
  './pdf.js?v=4',
  './app.js?v=4',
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

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))))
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
