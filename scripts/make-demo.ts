// Builds public/demo/hagley-loop.json from a public bike route around Hagley Park, Christchurch.
// New-road flags and the path choice are sample data so the demo shows every feature.
import { writeFileSync } from 'node:fs';
import { turnsFromOsrm, type OsrmLeg } from '../src/route/osrm.ts';
import { cumulative } from '../src/route/geo.ts';
import type { LngLat, RouteDoc, Segment } from '../src/route/types.ts';

const pts = [[172.6271, -43.5308], [172.6005, -43.5297], [172.621, -43.5225], [172.6271, -43.5308]];
const url = `https://routing.openstreetmap.de/routed-bike/route/v1/driving/${pts.map((p) => p.join(',')).join(';')}?overview=full&geometries=geojson&steps=true`;
const res = await fetch(url);
const data = await res.json() as { routes: { geometry: { coordinates: LngLat[] }; legs: OsrmLeg[] }[] };
const route = data.routes[0];
const line = route.geometry.coordinates.filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
const turns = turnsFromOsrm(route.legs, line);
const cum = cumulative(line);

// Sample "new" flags: alternate between turns.
const cuts = [0, ...turns.map((t) => t.i), line.length - 1].filter((v, i, a) => i === 0 || v > a[i - 1]);
const segments: Segment[] = cuts.slice(1).map((to, k) => ({ from: cuts[k], to, new: k % 3 === 1 }));

// Sample path choice halfway along the longest segment.
const longest = segments.reduce((a, b) => (cum[b.to] - cum[b.from] > cum[a.to] - cum[a.from] ? b : a));
const mid = Math.round((longest.from + longest.to) / 2);

// Sample parallel: a pretend road 10 m to the left of a 200–600 m stretch.
const stretch = segments.find((seg) => seg !== longest && cum[seg.to] - cum[seg.from] > 200 && cum[seg.to] - cum[seg.from] < 600)!;
const M_PER_DEG = 111_320;
const offsetLeft = (k: number, metres: number): LngLat => {
  const a = line[Math.max(0, k - 1)], b = line[Math.min(line.length - 1, k + 1)];
  const kx = Math.cos((line[k][1] * Math.PI) / 180);
  const dx = (b[0] - a[0]) * kx, dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  // Left of the direction of travel is (-dy, dx).
  return [line[k][0] + ((-dy / len) * metres) / M_PER_DEG / kx, line[k][1] + ((dx / len) * metres) / M_PER_DEG];
};
const avoidLine = line.slice(stretch.from, stretch.to + 1).map((_, n) => offsetLeft(stretch.from + n, 10));

const doc: RouteDoc = {
  format: 'maps-route',
  version: 1,
  name: 'Demo: Hagley Park loop (sample data)',
  created: new Date().toISOString(),
  source: 'demo',
  line,
  segments,
  turns,
  parallels: [{ i: stretch.from, j: stretch.to, use: 'cycleway', avoid: 'the road', avoidSide: 'left', avoidLine }],
  pathChoices: [{ i: mid, chosen: 'gravel path by the trees', chosenSurface: 'fine_gravel', other: 'sealed path', otherSurface: 'asphalt', otherSide: 'right', note: 'Sample callout' }],
};
writeFileSync('public/demo/hagley-loop.json', JSON.stringify(doc));
console.log(`demo: ${line.length} points, ${turns.length} turns, ${Math.round(cum[cum.length - 1])} m, parallel ${stretch.from}-${stretch.to}`);
