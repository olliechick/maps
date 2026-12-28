// The app's route format. Documented in docs/route-format.md; keep the two in step.

export type LngLat = [number, number];

export type TurnType =
  | 'depart'
  | 'straight'
  | 'slight-left'
  | 'left'
  | 'sharp-left'
  | 'slight-right'
  | 'right'
  | 'sharp-right'
  | 'keep-left'
  | 'keep-right'
  | 'u-turn'
  | 'roundabout'
  | 'arrive';

export const TURN_TYPES: readonly TurnType[] = [
  'depart', 'straight', 'slight-left', 'left', 'sharp-left', 'slight-right', 'right',
  'sharp-right', 'keep-left', 'keep-right', 'u-turn', 'roundabout', 'arrive',
];

/** A manoeuvre at vertex `i` of the line. */
export interface Turn {
  i: number;
  type: TurnType;
  street?: string;
  instruction?: string;
  /** Roundabout exit number, counting from 1. */
  exit?: number;
}

/** A range of the line, vertex `from` to vertex `to`. */
export interface Segment {
  from: number;
  to: number;
  new: boolean;
  name?: string;
}

/** Where two paths run side by side and the route takes a particular one. */
export interface PathChoice {
  i: number;
  chosen: string;
  chosenSurface?: string;
  other: string;
  otherSurface?: string;
  otherSide: 'left' | 'right';
  note?: string;
}

/** Out-and-back on a no-exit street: enter at `from`, turn at `turn`, back out at `to`. */
export interface DeadEnd {
  from: number;
  turn: number;
  to: number;
  street?: string;
}

/**
 * Vertices `i`–`j` run right beside another road or path (`avoidLine`); the rider must stay on
 * the route's one (`use`), not the one on their `avoidSide`.
 */
export interface Parallel {
  i: number;
  j: number;
  use: string;
  avoid: string;
  avoidSide: 'left' | 'right';
  avoidLine: LngLat[];
  new_m?: number;
}

/** A road or path running beside vertices `i`–`j` that the route doesn't take. */
export interface Nearby {
  i: number;
  j: number;
  line: LngLat[];
  kind: 'road' | 'path';
  name?: string;
  /** Not ridden yet. Missing if the route's maker doesn't know. */
  new?: boolean;
}

export interface RouteDoc {
  format: 'maps-route';
  version: 1;
  name: string;
  created?: string;
  source?: string;
  line: LngLat[];
  distance_m?: number;
  new_m?: number;
  segments?: Segment[];
  turns?: Turn[];
  pathChoices?: PathChoice[];
  deadEnds?: DeadEnd[];
  parallels?: Parallel[];
  /** All such lines. If missing, the app finds them in the map instead. */
  nearby?: Nearby[];
}
