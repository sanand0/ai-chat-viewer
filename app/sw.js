// Service worker: precache the app shell so the PWA opens offline.
// Data (/api/*) is never cached here: the app keeps it in IndexedDB and decides freshness itself.
// The server replaces __VERSION__ with a hash of app/ so every deploy installs a fresh shell.
const VERSION = '__VERSION__';
const CACHE = `acv-shell-${VERSION}`;
const SHELL = [
  '/app/', '/app/app.css', '/app/app.js', '/app/boot.js', '/app/db.js', '/app/fuzzy.js', '/app/parse.js', '/app/worker.js',
  '/app/vendor/marked.esm.js', '/app/vendor/rich-to-markdown.js', '/app/vendor/scraper-format.js', '/app/vendor/acorn.esm.js', '/app/icons.svg', '/app/icon.svg', '/app/icon-192.png', '/app/manifest.webmanifest',
  '/app/fonts/literata-latin-wght-normal.woff2', '/app/fonts/literata-latin-wght-italic.woff2',
  '/app/fonts/literata-latin-ext-wght-normal.woff2', '/app/fonts/jetbrains-mono-latin-wght-normal.woff2', '/app/fonts/ibm-plex-sans-latin-wght-normal.woff2',
  '/app/listen.html', '/app/listen.js', '/app/listen.css', '/app/speech.js', '/app/speech-data.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('acv-shell-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const key = url.pathname === '/app/index.html' ? '/app/' : url.pathname; // hash routes never reach the server
  e.respondWith(caches.open(CACHE).then(async (cache) => (await cache.match(key)) ?? fetch(e.request)));
});
