import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBvh, sceneBuilder } from '../src/geometry.js';
import { motionAt, refit, sweptBounds } from '../src/motion.js';
import { scenes } from '../src/scenes.js';
import { sub } from '../src/math.js';

for (const scene of scenes) {
  test(scene.name + ' refits all dynamic bounds and can return exactly to rest', () => {
    const tree = buildBvh(scene.objects);
    const initial = tree.data.slice();
    const { objects } = motionAt(scene, 0.35);
    const { first, count } = scene.motion;
    assert.notDeepEqual(objects[first].center, scene.objects[first].center);
    const updated = refit(tree, objects);
    for (const [i, node] of tree.nodes.entries()) {
      const a = i * 8;
      const words = new Uint32Array(updated.buffer);
      assert.equal(words[a + 3], new Uint32Array(initial.buffer)[a + 3]);
      assert.equal(words[a + 7], node.escape);
      if (node.id === 0xffffffff) {
        const l = a + 8,
          r = tree.nodes[i + 1].escape * 8;
        for (let j = 0; j < 3; j++) {
          assert.equal(updated[a + j], Math.min(updated[l + j], updated[r + j]));
          assert.equal(updated[a + 4 + j], Math.max(updated[l + 4 + j], updated[r + 4 + j]));
        }
      } else {
        const o = objects[node.id];
        assert(Math.hypot(...sub(o.lo, updated.slice(a, a + 3))) < 1e-5);
        assert(Math.hypot(...sub(o.hi, updated.slice(a + 4, a + 7))) < 1e-5);
        if (node.id < first || node.id >= first + count) assert.equal(o, scene.objects[node.id]);
      }
    }
    assert.deepEqual(refit(tree, motionAt(scene, 0).objects), initial);
  });
}

test('rotating a box disables the exact slab fast path until it returns to rest', () => {
  const { objects, box } = sceneBuilder();
  box([0, 0, 0], [1, 2, 3], { albedo: [1, 1, 1] });
  const tree = buildBvh(objects);
  const scene = {
    objects,
    motion: { first: 0, count: 1, pivot: [0, 0, 0], translation: [1, 0, 0], angle: 45 },
  };
  const words = new Uint32Array(tree.data.buffer);
  assert.equal(words[3], 0x80000000);
  refit(tree, motionAt(scene, 1).objects);
  assert.equal(words[3], 0);
  refit(tree, objects);
  assert.equal(words[3], 0x80000000);
});

for (const scene of scenes) {
  test(scene.name + ' conservative motion volume contains all sampled poses', () => {
    const { first, count } = scene.motion;
    const box = sweptBounds(scene);
    for (let i = 0; i <= 100; i++) {
      const { objects } = motionAt(scene, i / 100);
      for (const o of objects.slice(first, first + count))
        for (let j = 0; j < 3; j++) {
          assert(o.lo[j] >= box[j] && o.hi[j] <= box[4 + j]);
        }
    }
  });
}
