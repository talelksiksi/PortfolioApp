// Works offline: hashed files come from the cache, the page itself from the network when there is one.
const CACHE = 'warqa-2';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('warqa-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(self.registration.scope)) return;
  const keep = (r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((k) => k.put(e.request, c)); } return r; };
  const fixed = /\/(assets|fonts|pdfjs|ocr)\//.test(u.pathname);
  e.respondWith(fixed
    ? caches.match(e.request).then((h) => h || fetch(e.request).then(keep))
    : fetch(e.request).then(keep).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
