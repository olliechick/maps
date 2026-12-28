// Route progress: where the rider is along the line, what's next, and whether they're off route.
import { bearing, cumulative, pointAt, projectOnSegment, sliceByDistance } from './geo.ts';
import type { LngLat, Parallel, PathChoice, RouteDoc, Turn } from './types.ts';

export const OFF_ROUTE_M = 25;
/** Within this distance of a parallel's avoidLine (and closer to it than to the route) counts as the wrong lane. */
export const WRONG_LANE_M = 20;
/** The "stay on" banner shows from this far before a parallel section. */
export const PARALLEL_WARN_M = 80;
/** The last stretch ridden stays grey for this far behind, and the next stretch keeps its colour this far ahead. */
export const TRAIL_M = 300;
/** Gap between the direction arrows on the road ahead. */
export const ARROW_GAP_M = 25;

export interface PlacedTurn extends Turn { at: number; deadEnd: boolean }
export interface PlacedChoice extends PathChoice { at: number }
export interface PlacedDeadEnd { fromAt: number; turnAt: number; toAt: number; street?: string }
export interface PlacedParallel extends Parallel { iAt: number; jAt: number }

export interface Prepared {
  doc: RouteDoc;
  line: LngLat[];
  cum: number[];
  total: number;
  turns: PlacedTurn[];
  choices: PlacedChoice[];
  deadEnds: PlacedDeadEnd[];
  parallels: PlacedParallel[];
}

export function prepare(doc: RouteDoc): Prepared {
  const line = doc.line;
  const cum = cumulative(line);
  const deadEnds = (doc.deadEnds ?? []).map((d) => ({ fromAt: cum[d.from], turnAt: cum[d.turn], toAt: cum[d.to], street: d.street }));
  const turns: PlacedTurn[] = (doc.turns ?? [])
    .filter((t) => t.type !== 'depart')
    .map((t) => ({ ...t, at: cum[t.i], deadEnd: false }));
  // Every dead end gets a turnaround prompt, replacing any generic U-turn there.
  for (const d of deadEnds) {
    const near = turns.find((t) => Math.abs(t.at - d.turnAt) < 15 && t.type === 'u-turn');
    if (near) near.deadEnd = true;
    else turns.push({ i: -1, at: d.turnAt, type: 'u-turn', street: d.street, deadEnd: true });
  }
  turns.sort((a, b) => a.at - b.at);
  return {
    doc, line, cum, total: cum[cum.length - 1], turns, deadEnds,
    choices: (doc.pathChoices ?? []).map((p) => ({ ...p, at: cum[p.i] })),
    parallels: (doc.parallels ?? []).map((p) => ({ ...p, iAt: cum[p.i], jAt: cum[p.j] })),
  };
}

export interface Fix { at: number; dist: number; point: LngLat; seg: number }

/**
 * Snap a position to the route. Prefers continuing forward from `lastAt`, so overlapping
 * stretches (out-and-backs) don't make progress jump ahead or back.
 */
export function snap(prep: Prepared, p: LngLat, lastAt?: number): Fix {
  const { line, cum } = prep;
  let best: Fix | null = null, bestScore = Infinity;
  const consider = (i: number, windowed: boolean) => {
    const pr = projectOnSegment(p, line[i], line[i + 1]);
    const at = cum[i] + (cum[i + 1] - cum[i]) * pr.t;
    let score = pr.dist;
    if (lastAt === undefined) score += at * 0.001;
    else if (windowed) score += Math.max(0, at - lastAt) * 0.05 + Math.max(0, lastAt - at) * 0.1;
    if (score < bestScore) { bestScore = score; best = { at, dist: pr.dist, point: pr.point, seg: i }; }
  };
  if (lastAt !== undefined) {
    for (let i = 0; i < line.length - 1; i++) {
      if (cum[i + 1] < lastAt - 100 || cum[i] > lastAt + 800) continue;
      consider(i, true);
    }
    if (best && (best as Fix).dist <= OFF_ROUTE_M * 1.6) return best;
    best = null; bestScore = Infinity;
  }
  for (let i = 0; i < line.length - 1; i++) consider(i, false);
  return best!;
}

/** Direction of travel along the route at `at`, looking a little ahead. */
export function routeBearing(prep: Prepared, at: number): number {
  const a = pointAt(prep.line, prep.cum, Math.max(0, at - 5)).point;
  const b = pointAt(prep.line, prep.cum, Math.min(prep.total, at + 25)).point;
  return bearing(a, b);
}

export function nextTurn(prep: Prepared, at: number): PlacedTurn | undefined {
  return prep.turns.find((t) => t.at > at - 8);
}

export function activeChoice(prep: Prepared, at: number): PlacedChoice | undefined {
  return prep.choices.find((c) => at > c.at - 150 && at < c.at + 20);
}

export function activeDeadEnd(prep: Prepared, at: number): PlacedDeadEnd | undefined {
  return prep.deadEnds.find((d) => at > d.fromAt - 150 && at < d.turnAt + 10);
}

/** Along-route metres flagged new, as [from, to] distance ranges. */
export function newRanges(prep: Prepared): [number, number][] {
  return (prep.doc.segments ?? []).filter((s) => s.new).map((s) => [prep.cum[s.from], prep.cum[s.to]]);
}

export interface Stretch { from: number; to: number; kind: 'route' | 'new' | 'done' }

/**
 * How to colour the route at `at`, as stretches to paint in order (later ones cover earlier ones).
 * It matters where the route reuses a road: ridden road is grey unless you're coming back to it,
 * the trail just behind is grey regardless, and the road just ahead is never grey (at a dead end
 * it is the same road as the trail).
 */
export function paintStretches(prep: Prepared, at = 0): Stretch[] {
  const fresh = newRanges(prep);
  const done = (from: number, to: number): Stretch[] => [{ from: Math.max(0, from), to, kind: 'done' }];
  const toRide = (from: number, to: number): Stretch[] => [
    { from, to, kind: 'route' },
    ...fresh.map(([a, b]): Stretch => ({ from: Math.max(a, from), to: Math.min(b, to), kind: 'new' })),
  ];
  return [
    ...done(0, at),
    ...toRide(at, prep.total),
    ...done(at - TRAIL_M, at),
    ...toRide(at, Math.min(prep.total, at + TRAIL_M)),
  ].filter((s) => s.to > s.from);
}

/** The parallel section being approached (from 80 m before `i`) or ridden (until `j`). */
export function activeParallel(prep: Prepared, at: number): PlacedParallel | undefined {
  return prep.parallels.find((p) => at > p.iAt - PARALLEL_WARN_M && at < p.jAt);
}

export function distanceToLine(p: LngLat, line: LngLat[]): number {
  let best = Infinity;
  for (let k = 0; k < line.length - 1; k++) best = Math.min(best, projectOnSegment(p, line[k], line[k + 1]).dist);
  return best;
}

export interface RouteArrow { point: LngLat; bearing: number; metres: number }

/**
 * Direction arrows for the next stretch. They sit at fixed distances along the route, so they stay
 * put on the road as you ride. Where the route doubles back over itself, only the way you'll go
 * first gets arrows, and they stop where it comes back past you: until you turn round at a dead
 * end, the road behind you has none.
 */
export function arrowsAhead(prep: Prepared, at = 0): RouteArrow[] {
  const { line, cum, total } = prep;
  const arrows: RouteArrow[] = [];
  const here = pointAt(line, cum, at).point;
  const course = (s: number) => bearing(pointAt(line, cum, s - 3).point, pointAt(line, cum, s + 3).point);
  const heading = course(at);
  // Coming back past you the other way. Going the same way doesn't count: that's a wiggle at a crossing.
  const comesBack = (path: LngLat[]) => path.slice(1).some((b, k) =>
    projectOnSegment(here, path[k], b).dist < 8 && Math.abs(((bearing(path[k], b) - heading + 540) % 360) - 180) > 135);
  for (let s = (Math.floor(at / ARROW_GAP_M) + 1) * ARROW_GAP_M; s < Math.min(total, at + TRAIL_M); s += ARROW_GAP_M) {
    const point = pointAt(line, cum, s).point;
    if (comesBack(sliceByDistance(line, cum, at + 30, s))) break;
    const before = sliceByDistance(line, cum, at, s - 15);
    if (before.length && distanceToLine(point, before) < 8) continue;
    arrows.push({ point, bearing: course(s), metres: s });
  }
  return arrows;
}

export const oppositeSide = (side: 'left' | 'right') => (side === 'left' ? 'right' : 'left');

/**
 * The parallel whose wrong lane the rider is in: inside the section, within 20 m of its
 * avoidLine, and nearer that line than the route.
 */
export function wrongLane(prep: Prepared, p: LngLat, fix: Fix): PlacedParallel | undefined {
  return prep.parallels.find((par) => {
    if (par.avoidLine.length < 2 || fix.at < par.iAt - 20 || fix.at > par.jAt + 20) return false;
    const d = distanceToLine(p, par.avoidLine);
    return d <= WRONG_LANE_M && d < fix.dist;
  });
}
