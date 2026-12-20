// Service worker: guarda la app en el móvil para que abra sin conexión.
// Versión 5119bd0bd1 (cambia en cada build, así el móvil coge la versión nueva).
const CACHE = 'reparto2-5119bd0bd1';
const OCR = 'reparto2-ocr-c99a607b0f';   // lector de cartas: se guarda la primera vez que se usa la cámara
const FILES = ["./", "index.html", "core.js", "map.js", "scan.js", "app.js", "lleida.json", "manifest.webmanifest", "fonts/inter-latin.woff2", "icon.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png"];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('reparto2-') && k !== CACHE && k !== OCR).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/ocr/')) {
    e.respondWith(caches.open(OCR).then(c => c.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => {
      if (r.ok) c.put(req, r.clone());
      return r;
    }))));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
});
