// Customer CRM service worker — makes the app installable and gives a clean offline page.
// Network first for everything (the CRM updates itself often and data must be live); the cache is only a fallback
// when there is no connection. API calls, customer links (/q/, /s/), webhooks and files are never cached.
const CACHE = 'bsc-crm-v1';
const SHELL = ['/offline.html', '/icons/icon-192.png', '/icons/icon-512.png', '/img/bsc-logo.png', '/manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const NEVER = /^\/(api|q|s|hook|qr)\//;

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || NEVER.test(url.pathname)) return;   // let the browser handle it
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && (req.mode === 'navigate' || /\.(js|css|png|jpg|svg|webmanifest|woff2?)$/.test(url.pathname))) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req.mode === 'navigate' ? '/' : req, copy)).catch(() => {});
      }
      return res;
    } catch {
      const hit = await caches.match(req.mode === 'navigate' ? '/' : req, { ignoreSearch: req.mode !== 'navigate' });
      if (hit && req.mode !== 'navigate') return hit;
      if (req.mode === 'navigate') return (await caches.match('/offline.html')) || Response.error();
      return hit || Response.error();
    }
  })());
});
