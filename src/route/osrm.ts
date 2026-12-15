// Convert an OSRM route or match response (steps=true, geometries=geojson) into turns.
import { distance } from './geo.ts';
import type { LngLat, Turn, TurnType } from './types.ts';

interface OsrmStep {
  name?: string;
  ref?: string;
  distance: number;
  maneuver: { type: string; modifier?: string; location: LngLat; exit?: number };
}
export interface OsrmLeg { steps: OsrmStep[] }

const MODIFIER: Record<string, TurnType> = {
  uturn: 'u-turn',
  'sharp right': 'sharp-right',
  right: 'right',
  'slight right': 'slight-right',
  straight: 'straight',
  'slight left': 'slight-left',
  left: 'left',
  'sharp left': 'sharp-left',
};

function describe(type: TurnType, street: string | undefined, exit?: number): string {
  const onto = street ? ` onto ${street}` : '';
  switch (type) {
    case 'roundabout': return `At the roundabout, take exit ${exit ?? 1}${onto}`;
    case 'u-turn': return `Make a U-turn${onto}`;
    case 'straight': return `Continue straight${onto}`;
    case 'keep-left': return `Keep left${onto}`;
    case 'keep-right': return `Keep right${onto}`;
    case 'arrive': return 'Arrive';
    default: return `Turn ${type.replace('-', ' ')}${onto}`;
  }
}

/** Turns from OSRM steps, placed at the nearest vertex of `line` (searched forwards). */
export function turnsFromOsrm(legs: OsrmLeg[], line: LngLat[]): Turn[] {
  const turns: Turn[] = [];
  let from = 0;
  const steps = legs.flatMap((l) => l.steps);
  steps.forEach((s, idx) => {
    const { type: mtype, modifier, location, exit } = s.maneuver;
    let best = from, bestD = Infinity;
    for (let i = from; i < Math.min(line.length, from + 2000); i++) {
      const d = distance(line[i], location);
      if (d < bestD) { bestD = d; best = i; }
      if (bestD < 1 && d > 50) break;
    }
    from = best;
    const isLast = idx === steps.length - 1;
    if (mtype === 'depart' || (mtype === 'arrive' && !isLast)) return; // drop intermediate via points
    const street = s.name || s.ref || undefined;
    let type: TurnType | undefined;
    if (mtype === 'arrive') type = 'arrive';
    else if (mtype === 'roundabout' || mtype === 'rotary' || mtype === 'roundabout turn') type = mtype === 'roundabout turn' ? MODIFIER[modifier ?? 'straight'] : 'roundabout';
    else if (mtype === 'exit roundabout' || mtype === 'exit rotary' || mtype === 'notification') return;
    else if (mtype === 'fork' || mtype === 'merge' || mtype === 'on ramp' || mtype === 'off ramp') {
      type = modifier?.includes('left') ? 'keep-left' : modifier?.includes('right') ? 'keep-right' : undefined;
    } else {
      type = MODIFIER[modifier ?? 'straight'];
      // A name change or "continue" with no real bend isn't worth a prompt.
      if ((mtype === 'new name' || mtype === 'continue' || mtype === 'turn') && type === 'straight') return;
      if (mtype === 'new name' && (type === 'slight-left' || type === 'slight-right')) return;
    }
    if (!type) return;
    // Collapse a turn that lands on the same vertex as the previous one.
    if (turns.length && turns[turns.length - 1].i === best) turns.pop();
    turns.push({ i: best, type, street, ...(type === 'roundabout' ? { exit: exit ?? 1 } : {}), instruction: describe(type, street, exit) });
  });
  return turns;
}
