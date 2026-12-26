import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFields, pathGrids, planes, unpackFields } from '../study/fields.js';

test('read all five binary16 planes, including subnormals, without WebGPU', () => {
  const bytes = new ArrayBuffer(5 * 6);
  const view = new DataView(bytes);
  for (let i = 0; i < 5; i++) {
    view.setUint16(i * 6, 0x3c00 + (i << 10), true);
    view.setUint16(i * 6 + 2, 1, true);
    view.setUint16(i * 6 + 4, 0x7bff, true);
  }
  const fields = unpackFields(bytes, 1);
  for (const [i, key] of planes.entries()) assert.deepEqual([...fields[key]], [2 ** i, 2 ** -24, 65504]);
  assert.throws(() => unpackFields(bytes, 2), /field size/);
  for (const invalid of [0x7c00, 0x7e00, 0xbc00]) {
    view.setUint16(0, invalid, true);
    assert.throws(() => unpackFields(bytes, 1), /Invalid light/);
  }
});

test('excluded solids affect neither sample count nor error energy', () => {
  const reference = [1, 0, 0, 150, 150, 150, 0, 0, 1];
  const estimate = [1, 0, 0, 0, 0, 0, 0, 0, 0.75];
  const { error, errors } = compareFields(reference, estimate, [1, 0, 1]);
  assert.equal(error, Math.sqrt(0.25 ** 2 / 2));
  assert.deepEqual([...errors], [0, 0, 0.25]);
  assert.throws(() => compareFields(reference, estimate, [0, 0, 0]), /reference energy/);
});

test('CPU probes map to exact texel centers across surface boundaries', () => {
  const layout = {
    id: 'tiny',
    signature: 'tiny-scene',
    rectangles: [
      [0, 0, 8, 8],
      [0, 8, 16, 24],
    ],
  };
  const fields = Object.fromEntries(
    planes.map((key, k) => [key, Float32Array.from({ length: 3 * (64 + 16 * 24) }, (_, j) => k * 2000 + j)])
  );
  const paths = {
    scene: 'tiny',
    signature: layout.signature,
    surfaces: [{}, {}],
    receivers: [
      { id: 0, index: 63, A: [1, 3, 8], B: [3, 5, 2] },
      { id: 1, index: 64 + 16 + 1, A: [0, 0, 0], B: [3, 2, 7] },
    ],
  };
  const { grids } = pathGrids(layout, fields, paths);
  assert.equal(grids[0].valid[63], 1);
  assert.deepEqual([...grids[0].samples.reference.slice(-3)], [2, 4, 5]);
  assert.deepEqual([...grids[1].samples.reference.slice(0, 3)], [1.5, 1, 3.5]);
  assert.deepEqual([...grids[1].samples.updatedRaw.slice(0, 3)], [8243, 8244, 8245]);
  assert.equal(grids[1].valid[1], 0);
  const dense = pathGrids(layout, fields, paths, true);
  assert.deepEqual([dense.grids[1].width, dense.grids[1].height], [16, 24]);
  assert.equal(dense.grids[1].valid[17], 1);
  assert.deepEqual([...dense.grids[1].samples.reference.slice(51, 54)], [1.5, 1, 3.5]);
  assert.throws(() => pathGrids(layout, fields, { ...paths, signature: 'stale' }), /Unrelated/);
  paths.receivers[1].index++;
  assert.throws(() => pathGrids(layout, fields, paths), /outside/);
});
