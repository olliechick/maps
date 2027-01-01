// Where you've been on a ride without a route, and which way you're facing.
import { bearing, distance } from './geo.ts';
import type { LngLat } from './types.ts';

export interface Trail {
  /** When the last point was added (ms since 1970). */
  updated: number;
  metres: number;
  /** One line per unbroken stretch, so a gap in the GPS isn't drawn as if you'd ridden it. */
  lines: LngLat[][];
}

/** Worse than this and a position is too rough to draw. */
const MAX_ACCURACY_M = 30;
/** Further than this between positions means some of the ride is missing. */
const GAP_M = 100;
/** Stop for longer than this and the next ride starts a new trail. */
export const SAME_RIDE_MS = 3 * 60 * 60 * 1000;

export const newTrail = (): Trail => ({ updated: 0, metres: 0, lines: [] });

/** The saved trail if you're still on the same ride (the app reloaded, or you stopped for a bit), else a new one. */
export const continueTrail = (saved: Trail | undefined, now: number): Trail =>
  saved && now - saved.updated < SAME_RIDE_MS ? saved : newTrail();

/** Far enough from `from` to be movement, not GPS wobble. */
const hasMoved = (metres: number, accuracy: number) => metres >= Math.max(8, Math.min(accuracy, MAX_ACCURACY_M));

/** Add a position. True if the trail changed. */
export function addToTrail(trail: Trail, p: LngLat, accuracy: number, now: number): boolean {
  if (accuracy > MAX_ACCURACY_M) return false;
  const line = trail.lines.at(-1);
  const moved = line ? distance(line[line.length - 1], p) : 0;
  if (!line || moved > GAP_M) trail.lines.push([p]);
  else if (hasMoved(moved, accuracy)) { line.push(p); trail.metres += moved; }
  else return false;
  trail.updated = now;
  return true;
}

export const trailFeature = (trail: Trail, to?: LngLat) => {
  const last = trail.lines.length - 1;
  // Join the trail to where you are now, unless there's a gap between them.
  const joined = to && last >= 0 && distance(trail.lines[last].at(-1)!, to) <= GAP_M;
  const lines = trail.lines.map((l, i) => (joined && i === last ? [...l, to] : l));
  return {
    type: 'Feature' as const, properties: {},
    geometry: { type: 'MultiLineString' as const, coordinates: lines.filter((l) => l.length >= 2) },
  };
};

/** Your heading: from the GPS while you're moving, else from how you've moved. Holds still when you stop. */
export function headingTracker() {
  let heading = 0;
  let from: LngLat | undefined;
  return (p: LngLat, accuracy: number, gpsHeading?: number | null, speed?: number | null): number => {
    from ??= p;
    if (gpsHeading != null && Number.isFinite(gpsHeading) && (speed ?? 0) > 1) {
      heading = gpsHeading;
      from = p;
    } else if (hasMoved(distance(from, p), accuracy)) {
      heading = bearing(from, p);
      from = p;
    }
    return heading;
  };
}
