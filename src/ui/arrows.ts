import type { TurnType } from '../route/types.ts';

const ANGLE: Partial<Record<TurnType, number>> = {
  straight: 0, depart: 0,
  'slight-left': -45, left: -90, 'sharp-left': -135,
  'slight-right': 45, right: 90, 'sharp-right': 135,
  'keep-left': -30, 'keep-right': 30,
};

const svg = (body: string) =>
  `<svg viewBox="0 0 100 100" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="13" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

/** A big, bold arrow for the turn panel. */
export function arrowSvg(type: TurnType | 'follow' | 'off-route'): string {
  if (type === 'u-turn') {
    return svg('<path d="M66 92 V44 a22 22 0 0 0 -44 0 V58"/><path d="M8 52 L22 74 L36 52 Z" fill="currentColor" stroke-width="6"/>');
  }
  if (type === 'arrive') {
    return svg('<circle cx="50" cy="50" r="30"/><circle cx="50" cy="50" r="10" fill="currentColor" stroke="none"/>');
  }
  if (type === 'roundabout') {
    return svg('<circle cx="50" cy="44" r="20"/><path d="M50 95 V64"/><path d="M64 30 L84 12"/><path d="M70 10 L90 6 L86 26 Z" fill="currentColor" stroke-width="5"/>');
  }
  if (type === 'follow') {
    return svg('<path d="M50 92 V22"/><path d="M28 36 L50 10 L72 36 Z" fill="currentColor" stroke-width="5"/>');
  }
  if (type === 'off-route') {
    return svg('<circle cx="50" cy="50" r="38"/><path d="M50 26 V56"/><circle cx="50" cy="74" r="4" fill="currentColor"/>');
  }
  const a = ((ANGLE[type] ?? 0) * Math.PI) / 180;
  const sx = 50, sy = Math.abs(a) > 2 ? 40 : 52; // shorter stem for sharp turns
  const ex = sx + 26 * Math.sin(a), ey = sy - 26 * Math.cos(a);
  const tx = ex + 18 * Math.sin(a), ty = ey - 18 * Math.cos(a);
  const px = 15 * Math.cos(a), py = 15 * Math.sin(a);
  return svg(
    `<path d="M50 95 L${sx} ${sy} L${ex.toFixed(1)} ${ey.toFixed(1)}"/>` +
    `<path d="M${(ex - px).toFixed(1)} ${(ey - py).toFixed(1)} L${tx.toFixed(1)} ${ty.toFixed(1)} L${(ex + px).toFixed(1)} ${(ey + py).toFixed(1)} Z" fill="currentColor" stroke-width="5"/>`,
  );
}

export function turnLabel(type: TurnType): string {
  switch (type) {
    case 'u-turn': return 'U-turn';
    case 'arrive': return 'Arrive';
    case 'roundabout': return 'Roundabout';
    case 'straight': return 'Straight on';
    case 'keep-left': return 'Keep left';
    case 'keep-right': return 'Keep right';
    default: return type.replace('-', ' ').replace(/^./, (c) => c.toUpperCase());
  }
}
