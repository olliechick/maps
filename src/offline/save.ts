// Saving map tiles for offline riding. Tiles go into the 'map-saved' cache, which the service
// worker reads but never trims; this module adds them and removes ones no saved map needs.
import { STYLE_URL } from '../map-config.ts';
import { listRoutes, putRoute, type SavedRoute } from '../store.ts';
import { CHRISTCHURCH, bboxTiles, corridorTiles, lineInBox, savedTileKey } from './tiles.ts';

const SAVED = 'map-saved';
const REGION_KEY = 'maps.offline.region';
/** Unicode ranges covering NZ place names: Latin, macrons (Ōtākaro) and punctuation. */
const GLYPH_RANGES = ['0-255', '256-511', '8192-8447'];

export type Progress = (done: number, total: number) => void;

export const offlineSupported = () => 'caches' in window && 'serviceWorker' in navigator;

interface MapSources { tileUrl: string }

/**
 * Load the map style, tile list, fonts and icons through the service worker (which keeps them),
 * and return the current tile URL template.
 */
async function mapSources(): Promise<MapSources> {
  const style = await (await fetch(STYLE_URL)).json() as {
    sources: Record<string, { type: string; url?: string }>;
    glyphs?: string;
    sprite?: string;
    layers: { layout?: { 'text-font'?: string[] } }[];
  };
  const vector = Object.values(style.sources).find((s) => s.type === 'vector' && s.url);
  if (!vector?.url) throw new Error('Map style has no vector source.');
  const tilejson = await (await fetch(vector.url)).json() as { tiles: string[] };
  const extras: string[] = [];
  if (style.sprite) for (const s of ['', '@2x']) extras.push(`${style.sprite}${s}.json`, `${style.sprite}${s}.png`);
  if (style.glyphs) {
    const fonts = new Set(style.layers.flatMap((l) => l.layout?.['text-font'] ?? []).filter((f) => typeof f === 'string'));
    for (const font of fonts) for (const range of GLYPH_RANGES) {
      extras.push(style.glyphs.replace('{fontstack}', encodeURIComponent(font)).replace('{range}', range));
    }
  }
  await Promise.all(extras.map((u) => fetch(u).catch(() => undefined)));
  return { tileUrl: tilejson.tiles[0] };
}

/** Download any of these tiles not already saved, six at a time. */
async function saveTiles(ids: Set<string>, onProgress?: Progress): Promise<void> {
  const { tileUrl } = await mapSources();
  const cache = await caches.open(SAVED);
  const queue = [...ids];
  const total = queue.length;
  let done = 0;
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      const key = savedTileKey(id);
      if (!(await cache.match(key))) {
        const [z, x, y] = id.split('/');
        const res = await fetch(tileUrl.replace('{z}', z).replace('{x}', x).replace('{y}', y), { cache: 'no-store' });
        // An empty patch of sea or farmland can come back as 204 or 404; keep it so it isn't refetched.
        if (!res.ok && res.status !== 404) throw new Error(`Map download failed (${res.status}).`);
        await cache.put(key, res);
      }
      onProgress?.(++done, total);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  // Ask the browser not to clear saved maps when the phone is low on space.
  await navigator.storage?.persist?.().catch(() => false);
}

export async function saveRouteMap(route: SavedRoute, onProgress?: Progress): Promise<SavedRoute> {
  const tiles = corridorTiles(route.doc.line);
  await saveTiles(tiles, onProgress);
  const saved = { ...route, offline: { savedAt: new Date().toISOString(), tiles: tiles.size } };
  await putRoute(saved);
  return saved;
}

export interface RegionStatus { savedAt: string; tiles: number }

export function regionStatus(): RegionStatus | null {
  try { return JSON.parse(localStorage.getItem(REGION_KEY) ?? 'null'); } catch { return null; }
}

export async function saveRegionMap(onProgress?: Progress): Promise<void> {
  const tiles = bboxTiles(CHRISTCHURCH.bbox);
  await saveTiles(tiles, onProgress);
  localStorage.setItem(REGION_KEY, JSON.stringify({ savedAt: new Date().toISOString(), tiles: tiles.size }));
}

export async function removeRegionMap(): Promise<void> {
  localStorage.removeItem(REGION_KEY);
  await pruneSavedTiles();
}

/** Whether a route can be ridden offline: its own map is saved, or it lies inside the saved area. */
export function routeMapAvailable(route: SavedRoute): boolean {
  return !!route.offline || (!!regionStatus() && lineInBox(route.doc.line, CHRISTCHURCH.bbox));
}

/** Delete saved tiles that no saved route or area needs any more. */
export async function pruneSavedTiles(): Promise<void> {
  if (!('caches' in window)) return;
  const needed = new Set<string>();
  for (const r of await listRoutes()) if (r.offline) for (const id of corridorTiles(r.doc.line)) needed.add(savedTileKey(id));
  if (regionStatus()) for (const id of bboxTiles(CHRISTCHURCH.bbox)) needed.add(savedTileKey(id));
  const cache = await caches.open(SAVED);
  for (const req of await cache.keys()) if (!needed.has(req.url)) await cache.delete(req);
}

/** Bytes used by this site (routes, app and maps), if the browser says. */
export async function storageUsed(): Promise<number | undefined> {
  return (await navigator.storage?.estimate?.())?.usage;
}
