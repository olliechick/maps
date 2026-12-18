// Service worker: the whole app offline, map tiles (a capped general cache plus saved areas
// that are never trimmed here), and the Android share target.
// Routes are never sent anywhere: shared files go into a local cache for the page to read.

// The build fills these in (see vite.config.ts); in dev the service worker isn't registered.
const VERSION = '__VERSION__';
const PRECACHE = /*__PRECACHE__*/[];

const SHELL = `shell-${VERSION}`;
const TILES = 'tiles-v1'; // tiles seen while riding or browsing; capped
const SAVED = 'map-saved'; // tiles for saved routes and areas; the page adds and prunes these
const META = 'map-meta'; // map style, tile list, fonts and icons
const INBOX = 'share-inbox';
const MAP_HOST = 'tiles.openfreemap.org';
const TILE_PATH = /^\/planet\/[^/]+\/(\d+\/\d+\/\d+)\.pbf$/;
const MAX_TILES = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(PRECACHE.length ? PRECACHE : ['/']))); // PRECACHE includes '/'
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
    if (req.mode === 'navigate') e.respondWith(page(req));
    else e.respondWith(appFile(req));
    return;
  }
  if (url.hostname !== MAP_HOST) return;
  // The page downloads saved tiles itself with cache: 'no-store'; don't keep a second copy.
  if (req.cache === 'no-store') return;
  const tile = url.pathname.match(TILE_PATH);
  if (tile) e.respondWith(mapTile(req, tile[1]));
  else if (url.pathname.startsWith('/styles/') || url.pathname === '/planet') e.respondWith(networkFirst(req, META));
  else e.respondWith(cacheFirst(req, META));
});

/** Pages: fresh when online, the cached app when not. Every page is the same app. */
async function page(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put('/', res.clone());
    return res;
  } catch {
    return (await cache.match('/', { ignoreVary: true })) || Response.error();
  }
}

// Only this app's own cache: other apps on the same origin (e.g. localhost) have their own.
// ignoreVary: files saved at install had no Origin header, but module scripts send one.
async function appFile(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req, { ignoreSearch: true, ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && new URL(req.url).pathname.startsWith('/assets/')) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, name) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    return (await cache.match(req)) || Response.error();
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

/**
 * A map tile: this exact tile if seen before, else a saved one for the same place (whatever the
 * map data's date), else the network. Saved tiles come before the network to save mobile data.
 */
let tilePuts = 0;
async function mapTile(req, id) {
  const tiles = await caches.open(TILES);
  const hit = (await tiles.match(req)) || (await (await caches.open(SAVED)).match(`https://${MAP_HOST}/saved/${id}.pbf`));
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    await tiles.put(req, res.clone());
    if (++tilePuts % 100 === 0) {
      const keys = await tiles.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TILES))) await tiles.delete(k);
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
