import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWandrerFile, parseWandrer, wandrerFeatures } from '../src/route/wandrer.ts';

const line = [[172.6, -43.5], [172.61, -43.5]];
const file = { format: 'maps-wandrer', version: 1, date: '2026-12-29', done: [line], new: [line, line] };

test('only a Wandrer roads file is treated as one', () => {
  assert.ok(isWandrerFile(file));
  for (const o of [undefined, null, 'x', {}, { format: 'maps-route' }]) assert.equal(isWandrerFile(o), false);
});

test('ridden and unridden roads become one feature each', () => {
  const { features } = wandrerFeatures(parseWandrer(file));
  assert.deepEqual(features.map((f) => [f.properties.status, f.geometry.coordinates.length]), [['done', 1], ['new', 2]]);
  assert.deepEqual(wandrerFeatures(undefined).features, []);
});

test('broken lines are dropped, and an empty or newer file is refused', () => {
  assert.equal(parseWandrer({ ...file, done: [line, [[1, 2]], [[1, 'x'], [2, 3]], null] }).done.length, 1);
  assert.throws(() => parseWandrer({ ...file, done: [], new: 'x' }), /no roads/);
  assert.throws(() => parseWandrer({ ...file, version: 2 }), /newer/);
});
