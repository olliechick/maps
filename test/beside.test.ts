import { test } from 'node:test';
import assert from 'node:assert/strict';
import { distance } from '../src/route/geo.ts';
import { lineKind, linesBeside, linesToCheck, type MapLine } from '../src/route/beside.ts';
import { prepare } from '../src/route/nav.ts';
import { normalise } from '../src/route/parse.ts';
import type { LngLat } from '../src/route/types.ts';

// Metres east and north of a point in Christchurch.
const at = (x: number, y: number): LngLat => [172.63 + x / 80700, -43.52 + y / 111195];
const route = (...pts: [number, number][]) => prepare({ format: 'maps-route', version: 1, name: 'T', line: pts.map(([x, y]) => at(x, y)) });
const way = (kind: MapLine['kind'], ...pts: [number, number][]): MapLine => ({ kind, line: pts.map(([x, y]) => at(x, y)) });

const street = way('road', [0, -100], [0, 300]);
const cycleway = way('path', [0, 0], [-6, 6], [-6, 300]);

test('on the cycleway, the road is crossed out and signed where it splits off', () => {
  const found = linesBeside(route([0, -100], [0, 0], [-6, 6], [-6, 300]), 60, [street, cycleway]);
  assert.equal(found.length, 1);
  assert.ok(found[0].line.every((p) => Math.abs(p[0] - 172.63) < 1e-6), 'it is the road');
  assert.ok(found[0].sign && distance(found[0].sign, at(0, 8)) < 10);
  assert.ok(found[0].crosses.length >= 4);
});

test('on the road, the cycleway is crossed out instead', () => {
  const found = linesBeside(route([0, -100], [0, 300]), 60, [street, cycleway]);
  assert.equal(found.length, 1);
  assert.ok(found[0].line.slice(5).every((p) => distance(p, at(-6, 0)) < 300 && p[0] < 172.63));
  assert.ok(found[0].sign);
});

test('crosses stay put as you ride', () => {
  const prep = route([0, -100], [0, 0], [-6, 6], [-6, 300]);
  const a = linesBeside(prep, 120, [street, cycleway])[0].crosses, b = linesBeside(prep, 145, [street, cycleway])[0].crosses;
  const shared = b.filter((q) => a.some((p) => distance(p.point, q.point) < 1.1));
  assert.ok(shared.length >= 4 && shared.length >= b.length - 1);
});

test('a line already beside you has no sign', () => {
  const found = linesBeside(route([0, -100], [0, 300]), 60, [street, way('path', [-6, -100], [-6, 300])]);
  assert.equal(found.length, 1);
  assert.equal(found[0].sign, undefined);
});

test('cross streets, straight on past a turn, footpaths and far-off roads are left alone', () => {
  const prep = route([0, -100], [0, 100], [200, 100]);
  const lines = [way('road', [0, -100], [0, 300]), way('road', [-200, 100], [300, 100]), way('road', [-100, 0], [100, 0]),
    way('other', [-4, -100], [-4, 300]), way('road', [40, -100], [40, 60])];
  assert.deepEqual(linesBeside(prep, 60, lines), []);
});

test('a route that is not on any mapped line crosses nothing out', () => {
  assert.deepEqual(linesBeside(route([-8, -100], [-8, 300]), 60, [street]), []);
});

test('roads cut into pieces, or repeated by neighbouring tiles, count once', () => {
  const pieces = [way('road', [0, -100], [0, 90]), way('road', [0, 80], [0, 150]), way('road', [0, 150], [0, 300])];
  const found = linesBeside(route([0, -100], [0, 0], [-6, 6], [-6, 300]), 60, [...pieces, cycleway]);
  assert.equal(found.length, 1);
});

test('map feature kinds', () => {
  assert.equal(lineKind({ class: 'tertiary' }), 'road');
  assert.equal(lineKind({ class: 'path', subclass: 'cycleway' }), 'path');
  assert.equal(lineKind({ class: 'path', subclass: 'footway' }), 'other');
  assert.equal(lineKind({ class: 'path', subclass: 'footway', bicycle: 'yes' }), 'path');
  assert.equal(lineKind({ class: 'service' }), 'other');
  assert.equal(lineKind({ class: 'rail' }), undefined);
});

const withNearby = (nearby: unknown) => prepare(normalise({
  format: 'maps-route', version: 1, name: 'T', line: [at(0, -100), at(0, 0), at(-6, 6), at(-6, 300)], nearby,
} as Parameters<typeof normalise>[0]));
const check = (prep: ReturnType<typeof prepare>, map: MapLine[]) => linesBeside(prep, 60, linesToCheck(prep, 60, map));

test('nearby lines in the route file replace the map\'s, and still get a sign', () => {
  const prep = withNearby([{ i: 2, j: 3, kind: 'road', line: [at(0, 6), at(0, 300)], new: true }]);
  const extra = way('path', [5, 0], [5, 300]); // in the map, but not in the file
  const found = check(prep, [street, cycleway, extra]);
  assert.equal(found.length, 1);
  assert.ok(found[0].line.every((p) => Math.abs(p[0] - 172.63) < 1e-6));
  assert.ok(found[0].sign);
  assert.equal(check(prep, []).length, 1, 'works before the map has loaded');
});

test('no nearby field uses the map; an empty list means none', () => {
  const lines = [street, cycleway];
  assert.equal(check(withNearby(undefined), lines).length, 1);
  assert.equal(check(withNearby([]), lines).length, 0);
});

test('nearby lines for another part of the route are left alone', () => {
  const line = [at(0, 0), at(0, 300), at(0, 1000), at(0, 1300)];
  const prep = prepare(normalise({ format: 'maps-route', version: 1, name: 'T', line, nearby: [{ i: 2, j: 3, kind: 'path', line: [at(6, 0), at(6, 300)] }] }));
  assert.deepEqual(check(prep, []), []);
});

test('nearby: broken entries are dropped', () => {
  const ok = { i: 0, j: 2, kind: 'path', line: [at(5, 0), at(5, 100)], new: 'maybe' };
  assert.deepEqual(withNearby([null, { i: 2, j: 1, line: ok.line }, { i: 0, j: 2, line: [at(0, 0)] }, ok]).doc.nearby,
    [{ i: 0, j: 2, kind: 'path', line: ok.line }]);
});
