// Service Worker: macht die App offline nutzbar.
// Bei Änderungen an den App-Dateien VERSION hochzählen, damit Handys das Update laden.
const VERSION = 'notizen-v4';
const CDN_CACHE = 'notizen-cdn-v1'; // Bibliotheken mit fester Versionsnummer, bleiben bei Updates erhalten
// Sprach-Bibliothek + Rechen-Engine (./vendor/, ~23 MB): fest versioniert, bleiben bei App-Updates erhalten.
// Bei neuer transformers.js-Version: Dateien in vendor/ tauschen UND diesen Namen hochzählen.
const VENDOR_CACHE = 'notizen-vendor-v1';
const FILES = [
  './',
  './index.html',
  './app.css',
  './app.js',
  './sprache.js',
  './sprache-worker.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== CDN_CACHE && k !== VENDOR_CACHE && !k.startsWith('transformers'))
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Erst Netz (für Updates), bei fehlendem Netz aus dem Speicher
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // Sprachmodell: speichert die Whisper-Bibliothek selbst, nicht doppelt ablegen
  if (url.hostname.endsWith('huggingface.co') || url.hostname.endsWith('hf.co')) return;

  // Bibliotheken vom CDN: einmal laden, dann immer aus dem Speicher (auch offline)
  if (url.hostname === 'cdn.jsdelivr.net') {
    e.respondWith(
      caches.open(CDN_CACHE).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) c.put(e.request, res.clone());
        return res;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;
  // Sprachmodell-Dateien (./models/): speichert die Whisper-Bibliothek selbst
  if (url.pathname.includes('/models/')) return;
  // Sprach-Bibliothek/Engine: einmal laden, dann immer aus dem Speicher (auch offline)
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(
      caches.open(VENDOR_CACHE).then(async (c) => {
        const hit = await c.match(e.request, { ignoreSearch: true });
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok) await c.put(e.request, res.clone()).catch(() => {});
        return res;
      })
    );
    return;
  }
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
