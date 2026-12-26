import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneBuilder } from '../src/geometry.js';
import { createPathSampler } from './path-reference.mjs';
const light = { skyColor: [0.91, 0.91, 0.98], sky: 1, sun: [0, 1, 0], intensity: [0, 0, 0], emission: 1 };
const gray = { albedo: [0.5, 0.5, 0.5] };

test('independent path reference integrates a vertical sky gradient', () => {
  const sampler = createPathSampler([], light);
  const estimate = sampler.estimate([0, 0, 0], [0, 1, 0], 64, 1);
  // Under cosine weighting E[cos theta] = 2/3.
  const factor = 0.55 * (1 + 0.1 + (0.9 * 2) / 3);
  estimate.forEach((v, c) => assert(Math.abs(v - light.skyColor[c] * factor) < 0.0003));
});

test('independent paths reproduce successive bounces inside an emissive room', () => {
  const b = sceneBuilder();
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [-1, 1]) {
      const center = [0, 0, 0],
        size = [2.2, 2.2, 2.2];
      center[axis] = sign * 1.05;
      size[axis] = 0.1;
      b.box(center, size, { ...gray, emission: gray.albedo });
    }
  const s = createPathSampler(b.objects, light);
  for (const n of [1, 2, 4, 16]) {
    const estimate = s.estimate([0, -0.9999, 0], [0, 1, 0], 16, 103, n);
    for (const v of estimate) assert(Math.abs(v - (1 - 0.5 ** n)) < 1e-9);
  }
});

test('independent sun queries intersect a yawed wall and a spherical occluder', () => {
  const b = sceneBuilder();
  b.box([0, 0, -2], [4, 3, 0.1], gray, { rotate: [0, 45, 0] });
  b.sphere([0, 1, 2], 0.25, { ...gray, metal: 1 });
  const s = createPathSampler(b.objects, light);
  const hit = {};
  assert(s.cast(0, 0, 0, 0, 0, -1, hit));
  assert(Math.abs(hit.distance - (2 - 0.05 * Math.SQRT2)) < 1e-9);
  assert(Math.abs(hit.nx - Math.SQRT1_2) < 1e-9);
  assert(Math.abs(hit.nz - Math.SQRT1_2) < 1e-9);
  assert(s.cast(0, 1, 0, 0, 0, 1, hit));
  assert.equal(hit.distance, 1.75);
  assert.equal(hit.nz, -1);
  assert(!s.cast(0, 0, 0, 0, 0, 1, null));
  assert(s.cast(0, 1, 0, 0, 0, 1, null));
  assert(!s.outside([0, 0, -2]) && !s.outside([0, 1, 2]) && s.outside([0, 0, 0]));
});
