import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalise, parseJson, toGpx } from '../src/route/parse.ts';
import { activeDeadEnd, activeParallel, arrowsAhead, nextTurn, paintStretches, prepare, snap, TRAIL_M, wrongLane, type Prepared } from '../src/route/nav.ts';
import { turnsFromOsrm } from '../src/route/osrm.ts';
import type { LngLat, RouteDoc } from '../src/route/types.ts';
import { the } from '../src/ui/words.ts';
import { CHRISTCHURCH, bboxTiles, corridorTiles, lineInBox, savedTileKey, tileX, tileY } from '../src/offline/tiles.ts';

// A straight east-west street with an out-and-back spur north (a dead end) in the middle.
const E = 0.0001; // ~8 m of longitude here
const line: LngLat[] = [];
for (let k = 0; k <= 20; k++) line.push([172.6 + k * E, -43.5]);          // 0..20 east
for (let k = 1; k <= 10; k++) line.push([172.602, -43.5 + k * 0.0001]);     // 21..30 up the spur
for (let k = 9; k >= 0; k--) line.push([172.602, -43.5 + k * 0.0001]);      // 31..40 back down
for (let k = 21; k <= 40; k++) line.push([172.6 + k * E, -43.5]);          // 41..60 east
const doc: RouteDoc = normalise({
  format: 'maps-route', version: 1, name: 'T', line,
  turns: [{ i: 20, type: 'left', street: 'Spur Pl' }, { i: 40, type: 'left', street: 'Main St' }, { i: 60, type: 'arrive' }],
  deadEnds: [{ from: 20, turn: 30, to: 40, street: 'Spur Pl' }],
  segments: [{ from: 20, to: 40, new: true }],
});

test('normalise keeps indices and computes distances', () => {
  assert.equal(doc.line.length, line.length);
  assert.ok(doc.distance_m! > 520 && doc.distance_m! < 560);
  assert.ok(doc.new_m! > 210 && doc.new_m! < 230);
});

test('dead end adds a turnaround prompt', () => {
  const prep = prepare(doc);
  const uturn = prep.turns.find((t) => t.type === 'u-turn');
  assert.ok(uturn?.deadEnd);
  assert.equal(nextTurn(prep, prep.cum[25])?.type, 'u-turn');
  assert.ok(activeDeadEnd(prep, prep.cum[15]));
});

test('snap follows forward progress on an out-and-back', () => {
  const prep = prepare(doc);
  const p: LngLat = [172.602, -43.5 + 0.00035];
  const up = snap(prep, p, prep.cum[22]);
  assert.ok(up.at < prep.cum[30], 'still on the way up');
  const down = snap(prep, p, prep.cum[32]);
  assert.ok(down.at > prep.cum[30], 'on the way back');
});

test('snap reports distance off the line', () => {
  const prep = prepare(doc);
  const f = snap(prep, [172.601, -43.5005], prep.cum[10]);
  assert.ok(f.dist > 50 && f.dist < 60);
});

test('rejects junk', () => {
  assert.throws(() => parseJson({ format: 'maps-route', version: 1, name: 'x', line: [[1, 2]] }));
  assert.throws(() => parseJson({ hello: 1 }));
});

test('GeoJSON line', () => {
  const r = parseJson({ type: 'Feature', properties: { name: 'G' }, geometry: { type: 'LineString', coordinates: [[172.6, -43.5], [172.6, -43.5], [172.61, -43.5]] } });
  assert.equal(r.name, 'G');
  assert.equal(r.line.length, 2);
});

test('GPX export has path-choice waypoints only', () => {
  const gpx = toGpx({ ...doc, pathChoices: [{ i: 5, chosen: 'gravel <path>', other: 'sealed path', otherSide: 'left' }] });
  assert.equal((gpx.match(/<wpt /g) ?? []).length, 1);
  assert.ok(gpx.includes('gravel &#60;path&#62;'));
  assert.equal((gpx.match(/<trkpt /g) ?? []).length, line.length);
});

test('OSRM steps to turns', () => {
  const l: LngLat[] = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0.002]];
  const turns = turnsFromOsrm([{ steps: [
    { distance: 0, maneuver: { type: 'depart', location: [0, 0] } },
    { distance: 0, name: 'A St', maneuver: { type: 'turn', modifier: 'right', location: [0, 0.001] } },
    { distance: 0, name: 'B St', maneuver: { type: 'new name', modifier: 'straight', location: [0.0005, 0.001] } },
    { distance: 0, name: 'C St', maneuver: { type: 'turn', modifier: 'left', location: [0.001, 0.001] } },
    { distance: 0, maneuver: { type: 'arrive', location: [0.001, 0.002] } },
  ] }], l);
  assert.deepEqual(turns.map((t) => [t.i, t.type, t.street]), [[1, 'right', 'A St'], [2, 'left', 'C St'], [3, 'arrive', undefined]]);
});

// A straight street with a parallel road 12 m north of vertices 5–15.
const straight: LngLat[] = Array.from({ length: 21 }, (_, k) => [172.6 + k * E, -43.5] as LngLat);
const NORTH_12M = 12 / 111_320;
const avoidLine: LngLat[] = [[172.6 + 5 * E, -43.5 + NORTH_12M], [172.6 + 15 * E, -43.5 + NORTH_12M]];
const parDoc = normalise({
  format: 'maps-route', version: 1, name: 'P', line: straight,
  parallels: [
    { i: 5, j: 15, use: 'river path', avoid: 'Example Rd', avoidSide: 'left', avoidLine, new_m: 80 },
    { i: 9, j: 3, use: 'bad', avoid: 'bad', avoidSide: 'left', avoidLine: [] },
  ],
});

test('parallels: invalid sections dropped, missing field ignored', () => {
  assert.equal(parDoc.parallels?.length, 1);
  assert.equal(doc.parallels, undefined);
  assert.equal(prepare(doc).parallels.length, 0);
});

test('parallels: banner range is 80 m before i until j', () => {
  const prep = prepare(parDoc);
  const p = prep.parallels[0];
  assert.equal(activeParallel(prep, p.iAt - 90), undefined);
  assert.ok(activeParallel(prep, p.iAt - 70));
  assert.ok(activeParallel(prep, p.jAt - 1));
  assert.equal(activeParallel(prep, p.jAt + 1), undefined);
});

test('parallels: wrong lane only when nearer the avoided line', () => {
  const prep = prepare(parDoc);
  const onAvoid: LngLat = [172.6 + 10 * E, -43.5 + NORTH_12M];
  assert.ok(wrongLane(prep, onAvoid, snap(prep, onAvoid, prep.cum[9])));
  const onRoute: LngLat = [172.6 + 10 * E, -43.5 + NORTH_12M * 0.3];
  assert.equal(wrongLane(prep, onRoute, snap(prep, onRoute, prep.cum[9])), undefined);
  const outside: LngLat = [172.6 + 19 * E, -43.5 + NORTH_12M];
  assert.equal(wrongLane(prep, outside, snap(prep, outside, prep.cum[18])), undefined);
});

test('articles only before lowercase names', () => {
  assert.equal(the('Oxford Terrace'), 'Oxford Terrace');
  assert.equal(the('cycle path'), 'the cycle path');
  assert.equal(the('the path'), 'the path');
  assert.equal(the('City Promenade Shared Path (cycle path)'), 'City Promenade Shared Path (cycle path)');
});

test('tile maths', () => {
  // Cathedral Square at zoom 14, checked against the standard slippy-map formula.
  assert.equal(tileX(172.6362, 14), 16048);
  assert.equal(tileY(-43.531, 14), 10396);
  const region = bboxTiles(CHRISTCHURCH.bbox);
  assert.ok(region.size > 100 && region.size < 300, `region ${region.size}`);
  const corridor = corridorTiles(line);
  assert.ok(corridor.size > 5 && corridor.size < 30, `corridor ${corridor.size}`);
  assert.ok(lineInBox(line, CHRISTCHURCH.bbox));
  assert.equal(savedTileKey('14/1/2'), 'https://tiles.openfreemap.org/saved/14/1/2.pbf');
});

// Out 1000 m east, round a loop, and home along the same road, with a 100 m dead end on the loop.
const M_LNG = 1 / (111195 * Math.cos((43.5 * Math.PI) / 180)), M_LAT = 1 / 111195;
const xy: [number, number][] = [
  [0, 0], [1000, 0], [1000, 500], [1500, 500], [1600, 500], [1500, 500], [1500, 0], [1000, 0], [0, 0],
];
const lollipop = prepare(normalise({
  format: 'maps-route', version: 1, name: 'L',
  line: xy.map(([x, y]): LngLat => [172.6 + x * M_LNG, -43.5 + y * M_LAT]),
  segments: [{ from: 0, to: 1, new: true }],
}));

/** The colour on show at a place: the last stretch painted over it. */
function colourAt(prep: Prepared, at: number, x: number, y: number) {
  const { cum } = prep;
  const passes = xy.slice(1).flatMap(([bx, by], i) => {
    const [ax, ay] = xy[i];
    const len = Math.hypot(bx - ax, by - ay);
    const t = ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len ** 2;
    const off = Math.hypot(ax + (bx - ax) * t - x, ay + (by - ay) * t - y);
    return t >= 0 && t <= 1 && off < 1 ? [cum[i] + (cum[i + 1] - cum[i]) * t] : [];
  });
  return paintStretches(prep, at).filter((s) => passes.some((p) => p >= s.from && p <= s.to)).at(-1)?.kind;
}

test('before the start the whole route has its own colours', () => {
  assert.equal(colourAt(lollipop, 0, 1000, 250), 'route');
  assert.ok(paintStretches(lollipop).every((s) => s.kind !== 'done'));
});

test('a shared road is grey just behind, and coloured again further back', () => {
  assert.equal(colourAt(lollipop, 800, 800 - TRAIL_M + 50, 0), 'done');
  assert.equal(colourAt(lollipop, 800, 800 - TRAIL_M - 50, 0), 'route', 'no longer new on the way home');
  assert.equal(colourAt(lollipop, 800, 900, 0), 'new');
});

test('road you will not return to stays grey', () => {
  assert.equal(colourAt(lollipop, lollipop.cum[6], 1000, 250), 'done');
});

test('heading home, the shared road is coloured ahead and grey behind', () => {
  const at = lollipop.cum[7] + 400; // 600 m from home
  assert.equal(colourAt(lollipop, at, 550, 0), 'route');
  assert.equal(colourAt(lollipop, at, 50, 0), 'route');
  assert.equal(colourAt(lollipop, at, 700, 0), 'done');
});

test('leaving a dead end, the way out is not grey', () => {
  const at = lollipop.cum[4] + 20;
  assert.equal(colourAt(lollipop, at, 1550, 500), 'route');
  assert.equal(colourAt(lollipop, at, 1590, 500), 'done');
});

test('arrows point along the next stretch only', () => {
  const arrows = arrowsAhead(lollipop, 500);
  assert.equal(arrows.length, 11);
  assert.ok(arrows.every((a) => a.metres > 500 && a.metres < 500 + TRAIL_M && Math.abs(a.bearing - 90) < 1));
  assert.deepEqual(arrowsAhead(lollipop, 510).slice(0, 5), arrows.slice(0, 5), 'they stay put as you ride');
});

test('at the junction, arrows go straight on, not down the road back', () => {
  const at = lollipop.cum[1] - 50; // the route turns north here; the way back arrives from the east
  assert.ok(arrowsAhead(lollipop, at).filter((a) => a.metres > at + 60).every((a) => a.bearing < 1 || a.bearing > 359));
});

test('arrows never point both ways at a dead end', () => {
  // Every arrow counts, including any on the road behind you.
  const inward = arrowsAhead(lollipop, lollipop.cum[4] - 80);
  assert.ok(inward.length >= 2 && inward.every((a) => Math.abs(a.bearing - 90) < 1));
  const outward = arrowsAhead(lollipop, lollipop.cum[4] + 5).filter((a) => a.point[0] > 172.6 + 1510 * M_LNG);
  assert.ok(outward.length >= 2 && outward.every((a) => Math.abs(a.bearing - 270) < 1));
});

test('arrows carry on through a small wiggle at a crossing', () => {
  const path: [number, number][] = [[0, 0], [100, 0], [115, 0], [115, 12], [103, 12], [103, 200]];
  const wiggle = prepare(normalise({ format: 'maps-route', version: 1, name: 'W', line: path.map(([x, y]): LngLat => [172.6 + x * M_LNG, -43.5 + y * M_LAT]) }));
  for (let at = 90; at <= 120; at += 5) assert.ok(arrowsAhead(wiggle, at).length >= 3, `at ${at}`);
});
