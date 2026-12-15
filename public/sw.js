// Service worker: offline app shell, a capped map tile cache, and the Android share target.
// Routes are never sent anywhere: shared files go into a local cache for the page to read.
const SHELL = 'shell-v1';
const TILES = 'tiles-v1';
const INBOX = 'share-inbox';
const TILE_HOSTS = ['tiles.openfreemap.org'];
const MAX_TILES = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(['/', '/manifest.webmanifest', '/icons/icon-192.png'])));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('shell-') && k !== SHELL) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === location.origin && url.pathname === '/share-target') {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  if (url.origin === location.origin) {
    if (req.mode === 'navigate') e.respondWith(networkFirst(req, '/'));
    else if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) e.respondWith(cacheFirst(req, SHELL));
    return;
  }
  if (TILE_HOSTS.some((h) => url.hostname.endsWith(h))) e.respondWith(tile(req));
});

async function networkFirst(req, fallback) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(fallback, res.clone());
    return res;
  } catch {
    return (await cache.match(fallback)) || Response.error();
  }
}

async function cacheFirst(req, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

let tilePuts = 0;
async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await cache.put(req, res.clone());
    if (++tilePuts % 100 === 0) {
      const keys = await cache.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await cache.delete(k);
    }
  }
  return res;
}

async function receiveShare(req) {
  const form = await req.formData();
  const cache = await caches.open(INBOX);
  const files = form.getAll('route').filter((f) => typeof f !== 'string');
  let n = 0;
  for (const f of files) {
    await cache.put(`/share-inbox/${Date.now()}-${n++}?name=${encodeURIComponent(f.name || 'Shared route')}`, new Response(f));
  }
  if (!files.length) {
    // Some apps share a link instead of a file.
    const text = `${form.get('url') || ''} ${form.get('text') || ''}`;
    const link = text.match(/https:\/\/\S+/);
    if (link) return Response.redirect(`/?route=${encodeURIComponent(link[0])}`, 303);
  }
  return Response.redirect('/?shared=1', 303);
}
