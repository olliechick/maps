import { NotARouteError } from './parse.ts';
import type { LngLat } from './types.ts';

/** Which roads count as ridden on Wandrer, for the whole area rather than one route. */
export interface WandrerRoads {
  format: 'maps-wandrer';
  version: 1;
  /** When it was taken from Wandrer (YYYY-MM-DD). */
  date: string;
  done: LngLat[][];
  new: LngLat[][];
}

export const isWandrerFile = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && (o as { format?: unknown }).format === 'maps-wandrer';

const cleanLines = (v: unknown): LngLat[][] => (Array.isArray(v) ? v : []).filter((l): l is LngLat[] =>
  Array.isArray(l) && l.length >= 2 && l.every((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])
    && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90));

/** Check a Wandrer roads file, dropping broken lines. */
export function parseWandrer(o: Record<string, unknown>): WandrerRoads {
  if (o.version !== 1) throw new NotARouteError('This Wandrer roads file is from a newer version of Maps.');
  const done = cleanLines(o.done), fresh = cleanLines(o.new);
  if (!done.length && !fresh.length) throw new NotARouteError('This Wandrer roads file has no roads in it.');
  return { format: 'maps-wandrer', version: 1, date: typeof o.date === 'string' ? o.date : '', done, new: fresh };
}

/** One feature per status, so the map draws two features rather than thousands. */
export const wandrerFeatures = (w: WandrerRoads | undefined) => ({
  type: 'FeatureCollection' as const,
  features: (w ? ['done', 'new'] as const : []).map((status) => ({
    type: 'Feature' as const, properties: { status }, geometry: { type: 'MultiLineString' as const, coordinates: w![status] },
  })),
});
