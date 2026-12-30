// Guarda la app en el dispositivo para que abra rápido y también sin señal.
// Archivos de la app: primero internet (para recibir actualizaciones) y, si no hay, lo guardado.
// Librerías de Firebase y pdf.js: lo guardado primero (no cambian).
const VERSION = 'roma-gastos-1.1';   // igual a APP_VERSION de index.html
const APP = ['./', 'index.html', 'config.js', 'plataforma.js', 'logica.js', 'navegador.js', 'excel.js', 'sync.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(APP)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    e.respondWith(fetch(req).then(r => { if (r.ok) { const c = r.clone(); caches.open(VERSION).then(x => x.put(req, c)); } return r; })
      .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
  } else if (/gstatic\.com\/firebasejs|cdn\.jsdelivr\.net\/npm\/pdfjs-dist|cdn\.sheetjs\.com/.test(req.url)) {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => { if (res.ok) { const c = res.clone(); caches.open(VERSION).then(x => x.put(req, c)); } return res; })));
  }
});
