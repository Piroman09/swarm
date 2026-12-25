/* Swarm service worker — caches the app shell for instant starts and offline reading.
 * Registered at <app base>/sw.js, so every path below is relative to the folder the site lives in
 * (works at /, /swarm/ or any other sub-path). */
const VERSION = 'swarm-v8';
const SHELL_CACHE = `${VERSION}-shell`;
const MEDIA_CACHE = `${VERSION}-media`;

// Absolute URLs for the app folder this worker was served from, e.g. https://host/swarm/
const BASE_URL = new URL('./', self.location.href).href;
const INDEX_URL = new URL('index.html', BASE_URL).href;

// All relative to the app folder — no leading slash on purpose.
const SHELL_FILES = [
  '',
  'index.html',
  'styles.css',
  'app.js',
  'config.js',
  'cloud.js',
  'vendor/qrcode.js',
  'manifest.webmanifest',
  'fonts/ArchivoBlack-Regular.ttf',
  'fonts/SpaceGrotesk.ttf',
  'icons/icon-96.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'icons/favicon.ico',
  'gifs/catalog.json',
  'gifs/lmaoo.gif',
  'gifs/letsgooo.gif',
  'gifs/noway.gif',
  'gifs/slay.gif',
  'gifs/onmyway.gif',
  'gifs/brb.gif',
  'gifs/hiii.gif',
  'gifs/crying.gif',
  'gifs/okayokay.gif',
  'gifs/gg.gif',
  'gifs/crazy.gif',
  'gifs/gm.gif',
];
const SHELL = SHELL_FILES.map((f) => new URL(f, BASE_URL).href);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Only same-origin app files. Supabase (auth, REST, storage media, realtime) is never touched.
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(BASE_URL.slice(new URL(BASE_URL).origin.length))) return;
  const rel = url.pathname.slice(new URL(BASE_URL).pathname.length);

  // Never cache API calls or socket traffic (relay mode).
  if (/^(api|socket\.io|uploads)\//.test(rel)) return;

  // App shell: network first so updates arrive, fall back to cache when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(INDEX_URL, copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => (await caches.match(INDEX_URL)) || (await caches.match(BASE_URL)) || Response.error()),
    );
    return;
  }

  // Code files: network first (so updates arrive), cached copy when offline.
  const isCode = /^(styles\.css|app\.js|cloud\.js|config\.js|manifest\.webmanifest|vendor\/qrcode\.js)$/.test(rel);
  if (isCode) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req)),
    );
    return;
  }

  // Built-in reaction GIFs and static icons/fonts: cache first.
  if (/^(gifs|icons|fonts)\//.test(rel)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })),
    );
    return;
  }

  // Viewed chat photos from the relay's /uploads: cache first for fast back-scroll, but don't break if missing.
  if (rel.startsWith('uploads/')) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(MEDIA_CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })),
    );
  }
});

// Tapping a new-message notification (posted by the page through registration.showNotification):
// bring an open Swarm tab to the front, or open the app if no tab is left. The page's own focus
// handler clears the "(N)" title count and marks messages read.
self.addEventListener('notificationclick', (event) => {
  const note = event.notification;
  if (note) note.close();
  event.waitUntil((async () => {
    try {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => client.url.startsWith(BASE_URL));
      if (open) {
        try { await open.focus(); return; } catch { /* fall through and open a fresh window */ }
      }
      await self.clients.openWindow(BASE_URL);
    } catch { /* nothing else to do */ }
  })());
});
