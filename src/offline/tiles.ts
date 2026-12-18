// Which map tiles cover a route or an area. OpenFreeMap's vector tiles stop at zoom 14;
// closer zooms are drawn from those, so saving zoom 10–14 is enough for any riding zoom.
import { cumulative, pointAt } from '../route/geo.ts';
import type { LngLat } from '../route/types.ts';

export const MIN_ZOOM = 10;
export const MAX_ZOOM = 14;
export const CORRIDOR_M = 500;

/** Christchurch and its suburbs, from Templeton to Sumner and the Port Hills to Belfast. */
export const CHRISTCHURCH = { name: 'Christchurch', bbox: [172.52, -43.6, 172.78, -43.44] as [number, number, number, number] };

export const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
export function tileY(lat: number, z: number): number {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
}

/** Tile ids ("z/x/y") covering a lon/lat box. */
export function bboxTiles([w, s, e, n]: [number, number, number, number], zmin = MIN_ZOOM, zmax = MAX_ZOOM, into = new Set<string>()): Set<string> {
  for (let z = zmin; z <= zmax; z++) {
    for (let x = tileX(w, z); x <= tileX(e, z); x++) {
      for (let y = tileY(n, z); y <= tileY(s, z); y++) into.add(`${z}/${x}/${y}`);
    }
  }
  return into;
}

/** Tile ids within `bufferM` of the line, sampled every 100 m. */
export function corridorTiles(line: LngLat[], bufferM = CORRIDOR_M, zmin = MIN_ZOOM, zmax = MAX_ZOOM): Set<string> {
  const cum = cumulative(line);
  const total = cum[cum.length - 1];
  const tiles = new Set<string>();
  for (let at = 0; ; at = Math.min(total, at + 100)) {
    const [lon, lat] = pointAt(line, cum, at).point;
    const dLat = bufferM / 111_320;
    const dLon = dLat / Math.cos((lat * Math.PI) / 180);
    bboxTiles([lon - dLon, lat - dLat, lon + dLon, lat + dLat], zmin, zmax, tiles);
    if (at >= total) break;
  }
  return tiles;
}

/** Whether a line lies wholly inside a box. */
export function lineInBox(line: LngLat[], [w, s, e, n]: [number, number, number, number]): boolean {
  return line.every(([lon, lat]) => lon >= w && lon <= e && lat >= s && lat <= n);
}

/** Cache key for a saved tile. It drops the dated part of OpenFreeMap's tile URL, so tiles
 * saved last week still match after the map data updates. The service worker uses the same form. */
export const savedTileKey = (id: string) => `https://tiles.openfreemap.org/saved/${id}.pbf`;
