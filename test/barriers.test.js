import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sceneBuilder, buildAtlas } from '../src/geometry.js';
import { buildBarriers } from '../src/barriers.js';

function fixture(angle, shift, moving = false) {
  const { box, objects } = sceneBuilder();
  const mat = { albedo: [0.7, 0.7, 0.7] };
  box([0, -0.05, 0], [2, 0.1, 2], mat, { faces: 8 });
  box([shift, 0.6, 0], [0.012, 1.3, 4], mat, { faces: 0, rotate: [0, angle, 0] });
  const atlas = buildAtlas(objects, 8);
  const data = buildBarriers({ objects, motion: moving ? { first: 1, count: 1 } : null }, atlas);
  const [x, y, w, h] = atlas.cards.slice(12, 16);
  const at = (i, j) => data[x + i + (y + j) * atlas.width];
  return { data, w, h, at };
}

test('thin blockers record sub-texel positions and cut the full filter footprint', () => {
  for (const shift of [-0.0375, 0, 0.0375]) {
    const { w, h, at } = fixture(0, shift);
    assert.equal(w, 16);
    for (let j = 0; j < h; j++) {
      const a = at(7, j),
        b = at(8, j);
      assert.equal(a & 31, 1 + Math.round((0.5 + 8 * shift) * 30));
      assert.equal(b & 1023, 0);
      for (let dy = -1; dy <= 1; dy++) {
        if (j + dy < 0 || j + dy >= h) continue;
        assert(a & (1 << (15 + 3 * dy)));
        assert(b & (1 << (13 + 3 * dy)));
      }
      assert.equal(at(6, j) | at(9, j), 0);
    }
  }
  const { at } = fixture(90, 0);
  assert.equal((at(5, 7) >> 5) & 31, 16);
  assert(at(5, 7) & (1 << 17));
  assert(at(5, 8) & (1 << 11));
});
test('diagonal blocker connectivity is symmetric and never rejects the center', () => {
  const { w, h, at } = fixture(28, 0.026);
  let cuts = 0;
  for (let x = 0; x < w; x++)
    for (let y = 0; y < h; y++) {
      assert.equal(at(x, y) & (1 << 14), 0);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const offset = 3 * dy + dx;
          if ((at(x, y) & (1 << (14 + offset))) === 0) continue;
          assert(x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h);
          assert(at(x + dx, y + dy) & (1 << (14 - offset)));
          cuts++;
        }
    }
  assert(cuts >= 2 * h);
});
test('moving geometry never leaves a permanent cut', () => {
  assert(fixture(0, 0, true).data.every((v) => v === 0));
});
