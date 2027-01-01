import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToTrail, continueTrail, headingTracker, newTrail, SAME_RIDE_MS, trailFeature } from '../src/route/trail.ts';
import type { LngLat } from '../src/route/types.ts';

/** A point this many metres north of a fixed spot. */
const north = (m: number): LngLat => [172.6, -43.5 + m / 111_195];

test('the trail grows as you ride, but not from GPS wobble', () => {
  const t = newTrail();
  for (const m of [0, 3, 0, 4, 20, 40]) addToTrail(t, north(m), 5, 1);
  assert.equal(t.lines.length, 1);
  assert.equal(t.lines[0].length, 3);
  assert.ok(Math.abs(t.metres - 40) < 0.5);
});

test('rough positions are left out, and a gap is not drawn or counted', () => {
  const t = newTrail();
  addToTrail(t, north(0), 5, 1);
  assert.equal(addToTrail(t, north(50), 60, 2), false);
  addToTrail(t, north(20), 5, 3);
  addToTrail(t, north(900), 5, 4);
  addToTrail(t, north(920), 5, 5);
  assert.equal(t.lines.length, 2);
  assert.ok(Math.abs(t.metres - 40) < 0.5);
});

test('the drawn trail reaches where you are, unless there is a gap', () => {
  const t = newTrail();
  addToTrail(t, north(0), 5, 1);
  assert.equal(trailFeature(t).geometry.coordinates.length, 0);
  assert.deepEqual(trailFeature(t, north(5)).geometry.coordinates, [[north(0), north(5)]]);
  assert.equal(trailFeature(t, north(500)).geometry.coordinates.length, 0);
  assert.equal(t.lines[0].length, 1); // drawing doesn't change the trail
});

test('a trail carries on after a short stop, not the next day', () => {
  const t = newTrail();
  addToTrail(t, north(0), 5, 1000);
  assert.equal(continueTrail(t, 1000 + SAME_RIDE_MS - 1), t);
  assert.deepEqual(continueTrail(t, 1000 + SAME_RIDE_MS), newTrail());
  assert.deepEqual(continueTrail(undefined, 0), newTrail());
});

test('heading comes from GPS when moving, else from movement, and holds when stopped', () => {
  const next = headingTracker();
  assert.equal(next(north(0), 5, 90, 5), 90);
  assert.equal(next(north(2), 5, 200, 0), 90);
  assert.equal(next(north(4), 5, NaN, 0), 90);
  assert.ok(Math.abs(next(north(20), 5, null, null)) < 0.01);
  assert.ok(Math.abs(next(north(0), 5, null, null) - 180) < 0.01);
});
