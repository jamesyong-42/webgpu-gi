// Independent CPU check against the published, lossless gallery fields.
// Two separately jittered estimates allow an RMS noise estimate.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { scenes, initialState } from '../src/scenes.js';
import { compareFields, pathGridSize, unpackFields } from '../study/fields.js';
import { createPathSampler } from './path-reference.mjs';

const root = process.argv[2] ?? '.';
const dense = process.env.DENSE === '1';
const side = Number(process.env.STRATA || (dense ? 96 : 256));
assert(Number.isInteger(side) && side > 0);
const scene = scenes.find((s) => s.id === 'cornell');
const light = initialState(scene).lighting;
const sampler = createPathSampler(scene.objects, light);
const quality = JSON.parse(await readFile(join(root, 'docs/quality.json'), 'utf8'));
const layout = quality.balanced.layouts.cornell;
const source = JSON.stringify([scene.objects, scene.bounds, light]);
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  layout.signature,
  'Scene and study data differ'
);
const bytes = await readFile(join(root, 'study/cornell.bin'));
const fields = unpackFields(new Uint8Array(bytes).buffer, quality.balanced.candidate.cornell.receivers);
const receivers = [];
let first = 0;
// Use each texel or one texel in each cell of a regular 8 by 8 grid.
// Both modes omit points inside another solid.
const sides = [
  [1, 1],
  [2, 1],
  [0, 1],
  [0, -1],
];
for (const [id, [axis, sign]] of sides.entries()) {
  console.error(new Date().toISOString(), 'Tracing surface', id);
  const o = scene.objects[id],
    [, , w, h] = layout.rectangles[id];
  const normal = [0, 0, 0];
  normal[axis] = sign;
  const [a, b] = [0, 1, 2].filter((j) => j !== axis);
  const cols = dense ? w : pathGridSize,
    rows = dense ? h : pathGridSize;
  for (let y = 0; y < rows; y++) {
    if (dense && y % 8 === 0) console.error(new Date().toISOString(), 'Surface', id, 'row', y, 'of', rows);
    for (let x = 0; x < cols; x++) {
      const i = Math.floor(((x + 0.5) * w) / cols),
        j = Math.floor(((y + 0.5) * h) / rows);
      const index = first + j * w + i;
      const p = [...o.center];
      p[axis] += sign * (o.half[axis] + 1e-6);
      p[a] += o.half[a] * ((2 * (i + 0.5)) / w - 1);
      p[b] += o.half[b] * ((2 * (j + 0.5)) / h - 1);
      if (!sampler.outside(p)) continue;
      const seed = Math.imul(index + 1, 0x9e3779b1) ^ (dense ? 0x6abc7e2d : 0);
      const A = sampler.estimate(p, normal, side, seed ^ 0x34cadd13);
      const B = sampler.estimate(p, normal, side, seed ^ 0x89ec2b46);
      receivers.push({ id, index, A, B });
    }
  }
  first += w * h;
}
assert.equal(first * 3, fields.reference.length);
function stats(points) {
  const mean = points.flatMap(({ A, B }) => A.map((v, i) => (v + B[i]) / 2));
  const total = mean.reduce((s, x) => s + x, 0);
  const result = { receivers: points.length };
  // E[||A - B||^2/4] equals the variance of (A + B)/2 for
  // independently randomized, equally distributed estimates.
  result.estimatedNoise = compareFields(
    mean,
    points.flatMap(({ A }) => A)
  ).error;
  for (const [k, data] of Object.entries(fields)) {
    const selected = points.flatMap(({ index }) => Array.from(data.subarray(3 * index, 3 * index + 3)));
    result[k] = {
      normalizedRMSE: compareFields(mean, selected).error,
      relativeBias: selected.reduce((s, x) => s + x, 0) / total - 1,
    };
    // Removing the estimated noise energy from numerator and denominator
    // gives sum((X-A)·(X-B)) / sum(A·B). The ratio is still an estimate.
    if (dense) {
      const noise = result.estimatedNoise ** 2;
      result[k].crossSquaredError = (result[k].normalizedRMSE ** 2 - noise) / (1 - noise);
    }
  }
  return result;
}
console.log(
  JSON.stringify(
    {
      scene: scene.id,
      signature: layout.signature,
      strataPerAxis: side,
      pathsPerReceiver: 2 * side ** 2,
      maxDiffuseDepth: 16,
      overall: stats(receivers),
      surfaces: sides.map((_, i) => stats(receivers.filter((item) => item.id === i))),
      receivers,
    },
    null,
    dense ? undefined : 2
  )
);
