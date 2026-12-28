import { cumulative } from './geo.ts';
import { TURN_TYPES, type LngLat, type Nearby, type Parallel, type RouteDoc, type Segment } from './types.ts';

export class NotARouteError extends Error {}

/** Parse GPX, GeoJSON or the app's route JSON into a RouteDoc. */
export function parseRouteText(text: string, filename = 'Route'): RouteDoc {
  const stem = filename.replace(/^.*[\\/]/, '').replace(/\.(gpx|json|geojson|xml)$/i, '') || 'Route';
  const t = text.trimStart();
  if (t.startsWith('<')) return parseGpx(t, stem);
  let json: unknown;
  try {
    json = JSON.parse(t);
  } catch {
    throw new NotARouteError('This file is not GPX, GeoJSON or a route file.');
  }
  return parseJson(json, stem);
}

export function parseJson(json: unknown, stem = 'Route'): RouteDoc {
  if (!json || typeof json !== 'object') throw new NotARouteError('Empty or invalid JSON.');
  const o = json as Record<string, unknown>;
  if (o.format === 'maps-route') return normalise(o as unknown as RouteDoc);
  if (typeof o.type === 'string') return fromGeoJson(o, stem);
  throw new NotARouteError('JSON is not a route or GeoJSON.');
}

function validCoord(c: unknown): c is LngLat {
  return Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])
    && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
}

/** Drop invalid and repeated points. */
function cleanLine(coords: unknown[]): LngLat[] {
  const out: LngLat[] = [];
  for (const c of coords) {
    if (!validCoord(c)) continue;
    const p: LngLat = [+c[0], +c[1]];
    const last = out[out.length - 1];
    if (last && last[0] === p[0] && last[1] === p[1]) continue;
    out.push(p);
  }
  return out;
}

function fromGeoJson(o: Record<string, unknown>, stem: string): RouteDoc {
  const lines: unknown[][] = [];
  let name: string | undefined;
  const visit = (g: Record<string, unknown> | null | undefined, props?: Record<string, unknown>) => {
    if (!g) return;
    if (g.type === 'FeatureCollection') (g.features as Record<string, unknown>[] ?? []).forEach((f) => visit(f));
    else if (g.type === 'Feature') visit(g.geometry as Record<string, unknown>, g.properties as Record<string, unknown>);
    else if (g.type === 'GeometryCollection') (g.geometries as Record<string, unknown>[] ?? []).forEach((x) => visit(x, props));
    else if (g.type === 'LineString') { lines.push(g.coordinates as unknown[]); name ??= props?.name as string | undefined; }
    else if (g.type === 'MultiLineString') { (g.coordinates as unknown[][]).forEach((l) => lines.push(l)); name ??= props?.name as string | undefined; }
  };
  visit(o);
  const line = cleanLine(lines.flat());
  if (line.length < 2) throw new NotARouteError('No line found in this GeoJSON.');
  return normalise({ format: 'maps-route', version: 1, name: name || stem, line, source: 'geojson' });
}

function parseGpx(text: string, stem: string): RouteDoc {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new NotARouteError('This GPX file could not be read.');
  const pts = (sel: string) => Array.from(doc.getElementsByTagNameNS('*', sel));
  const toCoords = (els: Element[]) => els.map((e) => [parseFloat(e.getAttribute('lon') ?? ''), parseFloat(e.getAttribute('lat') ?? '')]);
  let line = cleanLine(toCoords(pts('trkpt')));
  if (line.length < 2) line = cleanLine(toCoords(pts('rtept')));
  if (line.length < 2) throw new NotARouteError('No track or route found in this GPX.');
  const firstText = (tag: string) => {
    for (const parent of ['metadata', 'trk', 'rte']) {
      const p = doc.getElementsByTagNameNS('*', parent)[0];
      const n = p && Array.from(p.children).find((c) => c.localName === tag);
      if (n?.textContent?.trim()) return n.textContent.trim();
    }
    return undefined;
  };
  return normalise({ format: 'maps-route', version: 1, name: firstText('name') || stem, line, source: 'gpx' });
}

const clampIdx = (i: unknown, n: number) => Math.max(0, Math.min(n - 1, Math.round(Number(i) || 0)));

/** Validate and fill in derived fields. Throws if the route is unusable. */
export function normalise(r: RouteDoc): RouteDoc {
  // Don't drop points here: turns and segments index into the line as given.
  const line = Array.isArray(r.line) ? r.line.map((c) => (validCoord(c) ? [+c[0], +c[1]] as LngLat : null)) : [];
  if (line.length < 2 || line.some((c) => c === null)) throw new NotARouteError('Route line is missing or has invalid points.');
  const n = line.length;
  const cum = cumulative(line as LngLat[]);
  const segments: Segment[] | undefined = Array.isArray(r.segments)
    ? r.segments.map((s) => ({ ...s, from: clampIdx(s.from, n), to: clampIdx(s.to, n), new: !!s.new }))
      .filter((s) => s.to > s.from)
    : undefined;
  const newFromSegments = segments?.filter((s) => s.new).reduce((sum, s) => sum + cum[s.to] - cum[s.from], 0);
  const out: RouteDoc = {
    format: 'maps-route',
    version: 1,
    name: String(r.name || 'Route').slice(0, 200),
    created: r.created,
    source: r.source,
    line: line as LngLat[],
    distance_m: Math.round(cum[n - 1]),
    new_m: Number.isFinite(r.new_m) ? r.new_m : newFromSegments !== undefined ? Math.round(newFromSegments) : undefined,
    segments,
    turns: Array.isArray(r.turns)
      ? r.turns.filter((t) => TURN_TYPES.includes(t.type)).map((t) => ({ ...t, i: clampIdx(t.i, n) })).sort((a, b) => a.i - b.i)
      : undefined,
    pathChoices: Array.isArray(r.pathChoices)
      ? r.pathChoices.map((p) => ({ ...p, i: clampIdx(p.i, n), otherSide: p.otherSide === 'right' ? 'right' as const : 'left' as const }))
      : undefined,
    deadEnds: Array.isArray(r.deadEnds)
      ? r.deadEnds.map((d) => ({ ...d, from: clampIdx(d.from, n), turn: clampIdx(d.turn, n), to: clampIdx(d.to, n) }))
      : undefined,
    parallels: Array.isArray(r.parallels) ? r.parallels.map((p) => normaliseParallel(p, n)).filter((p) => p !== null) : undefined,
    nearby: Array.isArray(r.nearby) ? r.nearby.map((b) => normaliseNearby(b, n)).filter((b) => b !== null) : undefined,
  };
  return out;
}

function normaliseParallel(p: Parallel, n: number): Parallel | null {
  if (!p || typeof p !== 'object') return null;
  const i = clampIdx(p.i, n), j = clampIdx(p.j, n);
  if (j <= i) return null;
  const avoidLine = Array.isArray(p.avoidLine) ? cleanLine(p.avoidLine) : [];
  return {
    i, j,
    use: String(p.use || 'route path'),
    avoid: String(p.avoid || 'the other path'),
    avoidSide: p.avoidSide === 'right' ? 'right' : 'left',
    avoidLine: avoidLine.length >= 2 ? avoidLine : [],
    ...(Number.isFinite(p.new_m) ? { new_m: p.new_m } : {}),
  };
}

function normaliseNearby(b: Nearby, n: number): Nearby | null {
  if (!b || typeof b !== 'object') return null;
  const i = clampIdx(b.i, n), j = clampIdx(b.j, n);
  const line = Array.isArray(b.line) ? cleanLine(b.line) : [];
  if (j <= i || line.length < 2) return null;
  return {
    i, j, line,
    kind: b.kind === 'path' ? 'path' : 'road',
    ...(b.name ? { name: String(b.name) } : {}),
    ...(typeof b.new === 'boolean' ? { new: b.new } : {}),
  };
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Plain GPX track plus waypoints at path choices only (OsmAnd reads every waypoint aloud). */
export function toGpx(r: RouteDoc): string {
  const wpts = (r.pathChoices ?? []).map((p) => {
    const [lon, lat] = r.line[p.i];
    const desc = `Take the ${p.chosen}${p.chosenSurface ? ` (${p.chosenSurface})` : ''}, not the ${p.other} on the ${p.otherSide}.`;
    return `  <wpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"><name>${esc(`Path: ${p.chosen}`)}</name><desc>${esc(desc)}</desc></wpt>`;
  });
  const pts = r.line.map(([lon, lat]) => `      <trkpt lat="${lat.toFixed(7)}" lon="${lon.toFixed(7)}"/>`);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="maps.olliechick.co.nz" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${esc(r.name)}</name></metadata>`,
    ...wpts,
    `  <trk><name>${esc(r.name)}</name><trkseg>`,
    ...pts,
    '  </trkseg></trk>',
    '</gpx>',
    '',
  ].join('\n');
}
