// Service worker: guarda la app en el móvil para que abra sin conexión.
// Versión 83b446d07e (cambia en cada build, así el móvil coge la versión nueva).
const CACHE = 'rutaes-83b446d07e';
const OCR = 'rutaes-ocr-c99a607b0f';     // lector de cartas: se guarda la primera vez que se usa la cámara
const DATA = 'rutaes-data-21e694ef33';  // callejero de cada ciudad: se guarda la primera vez que se abre
const FILES = ["./", "index.html", "core.js", "map.js", "scan.js", "app.js", "data/cities.json", "manifest.webmanifest", "fonts/inter-latin.woff2", "icon.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "barcelona/", "lleida/", "madrid/"];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('rutaes-') && k !== CACHE && k !== OCR && k !== DATA).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  const lazy = url.pathname.includes('/ocr/') ? OCR
    : url.pathname.includes('/data/') && !url.pathname.endsWith('/cities.json') ? DATA : null;
  if (lazy) {
    e.respondWith(caches.open(lazy).then(c => c.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(r => {
      if (r.ok) c.put(req, r.clone());
      return r;
    }))));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
});
