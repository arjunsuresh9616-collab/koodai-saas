// Service worker: lets the staff app be installed on phones and open quickly.
// App files are served "network first" so every update reaches all shops immediately;
// the saved copy is only used when the internet is down. Data calls are never cached.
const CACHE = 'koodai-v1';
const FILES = ['./', './index.html', './css/app.css', './config.js', './js/app.js', './js/common.js', './js/state.js', './js/scale.js',
  './js/pages/pos.js', './js/pages/orders.js', './js/pages/campaigns.js', './js/pages/products.js', './js/pages/stock.js',
  './js/pages/customers.js', './js/pages/reports.js', './js/pages/settings.js', './icons/icon-192.png', './manifest.webmanifest'];

self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});
