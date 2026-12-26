import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleMask } from '../src/sample-mask.js';

test('the rotation tile is a stratified set of 1024 distinct points', () => {
  assert.equal(sampleMask.length, 2048);
  const strata = new Set();
  for (let i = 0; i < sampleMask.length; i += 2)
    strata.add((sampleMask[i] >> 3) + 32 * (sampleMask[i + 1] >> 3));
  assert.equal(strata.size, 1024);
});

// Exact cosine integral for an axis-aligned rectangle one unit overhead.
function corner(x, y) {
  const a = Math.sqrt(1 + x * x),
    b = Math.sqrt(1 + y * y);
  return ((x * Math.atan(y / a)) / a + (y * Math.atan(x / b)) / b) / (2 * Math.PI);
}
function hash(i) {
  const a = (Math.imul(i, 747796405) + 2891336453) >>> 0;
  const b = Math.imul((a >>> ((a >>> 28) + 4)) ^ a, 277803737);
  return (((b >>> 22) ^ b) >>> 0) / 4294967296;
}

test('filter-aware offsets reduce panel error at the same ray budgets', () => {
  const counts = [4, 8, 16, 24, 48, 96, 160];
  const errors = counts.map(() => [0, 0]);
  const side = 32;
  const panels = [
    [-1, 1, -1, 1],
    [-0.79, -0.23, -0.67, 0.5],
    [-0.08, 0.08, -1.25, 1.25],
    [-0.77, 0.34, 0.4, 0.62],
  ];
  for (let k = 0; k < 8; k++)
    for (const [left, right, bottom, top] of panels) {
      const seed = Math.floor(hash(k + 11) * 4294967296);
      const common = [hash(seed), hash(seed ^ 0xab31c)];
      for (let mode = 0; mode < 2; mode++) {
        const residual = counts.map(() => new Float64Array(side * side));
        for (let i = 0; i < side * side; i++) {
          const x = (2 * ((i % side) + 0.5)) / side - 1,
            y = (2 * (((i / side) | 0) + 0.5)) / side - 1;
          const truth =
            corner(right - x, top - y) -
            corner(left - x, top - y) -
            corner(right - x, bottom - y) +
            corner(left - x, bottom - y);
          const sx = mode ? sampleMask[2 * i] / 256 + common[0] : hash(i ^ seed);
          const sy = mode ? sampleMask[2 * i + 1] / 256 + common[1] : hash(i ^ seed ^ 0x949097b1);
          let hits = 0,
            stage = 0;
          for (let j = 0; j < counts.at(-1); j++) {
            const theta = 2 * Math.PI * ((sx + 0.754877666 * j) % 1);
            const v = (sy + 0.569840296 * j) % 1,
              radius = Math.sqrt(v / (1 - v));
            const u = x + radius * Math.sin(theta),
              w = y + radius * Math.cos(theta);
            if (u >= left && u < right && w >= bottom && w < top) hits++;
            if (j + 1 === counts[stage]) residual[stage++][i] = hits / (j + 1) - truth;
          }
        }
        residual.forEach((e, j) => {
          for (let y = 1; y < side - 1; y++)
            for (let x = 1; x < side - 1; x++) {
              const i = y * side + x;
              const filtered =
                (4 * e[i] +
                  2 * (e[i - 1] + e[i + 1] + e[i - side] + e[i + side]) +
                  e[i - side - 1] +
                  e[i - side + 1] +
                  e[i + side - 1] +
                  e[i + side + 1]) /
                16;
              errors[j][mode] += filtered * filtered;
            }
        });
      }
    }
  for (const [i, [base, mask]] of errors.entries())
    assert(Math.sqrt(mask / base) < 0.95, 'Panel error at ' + counts[i] + ' rays');
});
