// The roads and paths running right beside the route, which the rider should not take.
import { pointAt } from './geo.ts';
import type { Prepared } from './nav.ts';
import type { LngLat } from './types.ts';

/** 'other' lines (footpaths, driveways) are never crossed out, but the route may be on one. */
export interface MapLine {
  kind: 'road' | 'path' | 'other';
  line: LngLat[];
  /** Only there to show where lines meet the route. Never crossed out itself. */
  context?: boolean;
}

export interface Beside {
  line: LngLat[];
  crosses: { point: LngLat; bearing: number }[];
  /** Where to put the no-entry sign, if this line splits off from the route. */
  sign?: LngLat;
}

/** How far behind and ahead of the rider to look. */
export const BESIDE_BEHIND_M = 60;
export const BESIDE_AHEAD_M = 250;
export const CROSS_GAP_M = 30;
const STEP_M = 2;
const MAX_M = 18; // further away than this can't be mistaken for the route
const ON_M = 4; // the route counts as being on a mapped line within this distance
const MIN_LENGTH_M = 25;

interface XY { x: number; y: number; h: number }
interface Near extends XY { d: number; e: number }

/** Angle between two undirected lines, in radians (0 to π/2). */
const between = (a: number, b: number) => { const d = Math.abs(a - b) % Math.PI; return Math.min(d, Math.PI - d); };
const gap = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.y - b.y);
const PARALLEL = (40 * Math.PI) / 180;

/** The map feature's kind, from its OpenMapTiles `transportation` properties. */
export function lineKind(p: Record<string, unknown>): MapLine['kind'] | undefined {
  const c = String(p.class ?? '');
  if (['trunk', 'primary', 'secondary', 'tertiary', 'minor'].includes(c)) return 'road';
  if (c === 'service' || c === 'track') return 'other';
  if (c !== 'path') return undefined;
  if (p.subclass === 'platform') return undefined;
  return p.subclass === 'cycleway' || p.bicycle === 'designated' || p.bicycle === 'yes' ? 'path' : 'other';
}

/**
 * The lines to compare with the route around `at`. The route file's own `nearby` lines win if it
 * has them; the map's then only show where those lines split off from the route.
 */
export function linesToCheck(prep: Prepared, at: number, fromMap: MapLine[]): MapLine[] {
  const { nearby } = prep.doc;
  if (!nearby) return fromMap;
  // By position along the route, so one leg of an out-and-back doesn't use the other leg's lines.
  const here = nearby.filter((b) => prep.cum[b.j] >= at - BESIDE_BEHIND_M && prep.cum[b.i] <= at + BESIDE_AHEAD_M);
  return [
    ...here.map(({ kind, line }) => ({ kind, line })),
    // Whoever listed what's nearby knows which line the route is on.
    { kind: 'other', line: prep.line },
    ...fromMap.map((l) => ({ ...l, context: true })),
  ];
}

/**
 * Lines beside the next stretch of the route: within 18 m, running the same way, and not the
 * route's own road. Where the route isn't on any mapped line (a wobbly recorded GPX, say) nothing
 * is returned, because the road beside it may well be the one to ride.
 */
export function linesBeside(prep: Prepared, at: number, lines: MapLine[]): Beside[] {
  // Local flat metres: x east, y north.
  const origin = pointAt(prep.line, prep.cum, at).point;
  const ky = 111195, kx = ky * Math.cos((origin[1] * Math.PI) / 180);
  const xy = (p: LngLat) => ({ x: (p[0] - origin[0]) * kx, y: (p[1] - origin[1]) * ky });
  const lngLat = (p: XY): LngLat => [origin[0] + p.x / kx, origin[1] + p.y / ky];

  // Fixed distances along the route, so nothing shifts as the rider moves.
  const route: (XY & { d: number })[] = [];
  const from = Math.max(0, Math.ceil((at - BESIDE_BEHIND_M) / STEP_M) * STEP_M);
  const to = Math.min(prep.total, at + BESIDE_AHEAD_M);
  for (let d = from; d <= to; d += STEP_M) {
    const a = xy(pointAt(prep.line, prep.cum, d - 3).point), b = xy(pointAt(prep.line, prep.cum, d + 3).point);
    route.push({ ...xy(pointAt(prep.line, prep.cum, d).point), h: Math.atan2(b.x - a.x, b.y - a.y), d });
  }
  if (route.length < 2) return [];
  const xs = route.map((r) => r.x), ys = route.map((r) => r.y);
  const x0 = Math.min(...xs) - MAX_M, x1 = Math.max(...xs) + MAX_M, y0 = Math.min(...ys) - MAX_M, y1 = Math.max(...ys) + MAX_M;

  // Walk each map line, noting how far it is from the route. A null breaks the line.
  const own = route.map(() => Infinity);
  const walked: { kind: MapLine['kind']; context?: boolean; pts: ((Near & { i: number }) | null)[] }[] = [];
  for (const { kind, line, context } of lines) {
    const pts: ((Near & { i: number }) | null)[] = [];
    for (let k = 1; k < line.length; k++) {
      const a = xy(line[k - 1]), b = xy(line[k]);
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (!len || Math.max(a.x, b.x) < x0 || Math.min(a.x, b.x) > x1 || Math.max(a.y, b.y) < y0 || Math.min(a.y, b.y) > y1) { pts.push(null); continue; }
      const h = Math.atan2(b.x - a.x, b.y - a.y), n = Math.ceil(len / STEP_M);
      for (let s = 0; s < n || (s === n && k === line.length - 1); s++) {
        const p = { x: a.x + ((b.x - a.x) * s) / n, y: a.y + ((b.y - a.y) * s) / n, h };
        if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) { pts.push(null); continue; }
        let e = Infinity, i = 0;
        route.forEach((r, j) => {
          const g = gap(r, p);
          if (g < e) { e = g; i = j; }
          if (g < own[j] && between(r.h, h) < PARALLEL) own[j] = g;
        });
        pts.push({ ...p, d: route[i].d, e, i });
      }
    }
    if (pts.some(Boolean)) walked.push({ kind, context, pts });
  }

  // Is the route following mapped lines around here? Allow for short hops, such as onto a cycleway.
  const near = Math.round(20 / STEP_M);
  const known = own.map((_, j) => {
    const w = own.slice(Math.max(0, j - near), j + near + 1);
    return w.filter((o) => o <= ON_M).length >= w.length * 0.7;
  });
  const isBeside = (p: Near & { i: number }) => {
    const r = route[p.i];
    if (p.e <= 3 || p.e > MAX_M || !known[p.i] || (own[p.i] <= ON_M && p.e < own[p.i] + 2.5) || between(p.h, r.h) >= PARALLEL) return false;
    // Beside it, not straight on past the end of it or past a turn.
    return Math.abs((p.x - r.x) * Math.sin(r.h) + (p.y - r.y) * Math.cos(r.h)) <= Math.max(3, p.e / 2);
  };

  // Stretches beside the route, longest first so overlaps between map tiles keep the whole line.
  let runs: { kind: MapLine['kind']; pts: Near[] }[] = [];
  for (const { kind, context, pts } of walked) {
    if (kind === 'other' || context) continue;
    let run: Near[] = [];
    for (const p of [...pts, null]) {
      if (p && isBeside(p)) { run.push(p); continue; }
      if (run.length > 1) runs.push({ kind, pts: run[0].d > run[run.length - 1].d ? run.reverse() : run });
      run = [];
    }
  }
  runs.sort((a, b) => b.pts.length - a.pts.length);
  const kept: typeof runs = [];
  for (const r of runs) {
    const pts = r.pts.filter((p) => !kept.some((k) => k.kind === r.kind && k.pts.some((q) => gap(p, q) < 1.5 && between(p.h, q.h) < 0.2)));
    if (pts.length > 1) kept.push({ kind: r.kind, pts });
  }
  // The map cuts roads into pieces: put them back together.
  runs = kept;
  for (let joined = true; joined;) {
    joined = false;
    for (const a of runs) {
      const end = a.pts[a.pts.length - 1];
      const next = runs.filter((b) => b !== a && b.kind === a.kind && gap(end, b.pts[0]) < 6 && between(end.h, b.pts[0].h) < PARALLEL)
        .sort((b, c) => between(end.h, b.pts[0].h) - between(end.h, c.pts[0].h))[0];
      if (!next) continue;
      a.pts.push(...next.pts);
      runs.splice(runs.indexOf(next), 1);
      joined = true;
      break;
    }
  }

  return runs.filter((r) => r.pts.length * STEP_M >= MIN_LENGTH_M).map(({ kind, pts }) => {
    // It splits off from the route if the same kind of line touches the route just before it.
    const splits = pts[0].e < 8 && walked.some((w) => w.kind === kind && w.pts.some((p) => p && p.e < 2.5 && p.d <= pts[0].d + 2 && gap(p, pts[0]) < 9));
    const sign = splits ? pts.find((p, k) => p.e > 5.5 || k === 7) : undefined;
    const used = new Set<number>();
    const crosses: Beside['crosses'] = [];
    for (const p of pts) {
      const n = Math.round(p.d / CROSS_GAP_M);
      if (Math.abs(p.d - n * CROSS_GAP_M) > STEP_M / 2 || used.has(n) || (sign && gap(sign, p) < 12)) continue;
      used.add(n);
      crosses.push({ point: lngLat(p), bearing: (p.h * 180) / Math.PI });
    }
    return { line: pts.map(lngLat), crosses, sign: sign && lngLat(sign) };
  });
}
