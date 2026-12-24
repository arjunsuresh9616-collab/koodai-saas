// Service worker: lets the shop app be installed on phones and open quickly.
// Files are served "network first" so every update reaches all shops at once;
// the saved copy is used only when the internet is down. Data calls are never cached.
const CACHE = 'koodai-v23';
const FILES = ['./', './index.html', './config.js', './saas.js', './policies.js', './ux.js', './dl-core.js', './dl-ux.js', './driver.html', './delivery.html', './geo.js', './upi.js', './pw.js', './watch.js', './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css', './icons/icon.svg', './manifest.webmanifest'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});

// Tapping a Koodai owner alert opens the owner page
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(ws => {
    const w = ws.find(c => c.url.includes('admin.html'));
    return w ? w.focus() : clients.openWindow('admin.html');
  }));
});
