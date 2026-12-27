import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBvh, sceneBuilder } from '../src/geometry.js';
import { motionAt, refit, repairOrder, sweptBounds } from '../src/motion.js';
import { scenes } from '../src/scenes.js';
import { sub } from '../src/math.js';

test('staggered repair visits every batch exactly once, including a short final group', () => {
  for (const pool of [4, 6])
    for (let count = 1; count <= 256; count++) {
      const order = repairOrder(count, pool);
      assert.equal(order.length, count);
      assert.equal(new Set(order).size, count);
      for (const i of order) assert(i >= 0 && i < count);
      const groups = Math.ceil(count / pool);
      for (let i = 0; i < groups; i++) assert.equal(order[i], i * pool);
    }
  assert.deepEqual(repairOrder(13), [0, 6, 12, 1, 7, 2, 8, 3, 9, 4, 10, 5, 11]);
  assert.deepEqual(repairOrder(12, 4), [0, 4, 8, 1, 5, 9, 2, 6, 10, 3, 7, 11]);
  assert.throws(() => repairOrder(12, 0), /pool size/);
});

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
        const children = [];
        for (let k = i + 1; k < node.escape; k = tree.nodes[k].escape) children.push(k * 8);
        for (let j = 0; j < 3; j++) {
          assert.equal(updated[a + j], Math.min(...children.map((c) => updated[c + j])));
          assert.equal(updated[a + 4 + j], Math.max(...children.map((c) => updated[c + 4 + j])));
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

test('choose a tight sweep only when its shape and motion apply', () => {
  const [atrium, cornell, nocturne] = scenes;
  assert(sweptBounds(atrium)[3] < 0);
  assert(sweptBounds(cornell)[3] > 0);
  assert(sweptBounds(nocturne)[3] > 0);
  assert.equal(sweptBounds({ ...atrium, motion: { ...atrium.motion, translation: [1, 0, 0] } })[3], 0);
  const { objects, sphere } = sceneBuilder();
  const pivot = [1, 2, 0];
  const motion = { first: 0, count: 1, pivot, translation: [2, 1, -1], angle: 0 };
  sphere(pivot, [1, 1, 0.8], { albedo: [1, 1, 1] });
  assert.equal(sweptBounds({ objects, motion })[3], 0);
  const shifted = { ...nocturne.motion, pivot: [1, 2, 0] };
  assert.equal(sweptBounds({ ...nocturne, motion: shifted })[3], 0);
});

test('conservative radial sweeps contain the entire object through the motion', () => {
  for (const scene of scenes) {
    const { first, count, pivot, translation } = scene.motion;
    const box = sweptBounds(scene);
    for (let i = 0; i <= 100; i++) {
      const { objects } = motionAt(scene, i / 100);
      const radius = box[3];
      if (radius > 0) {
        const center = objects[first].center;
        assert(
          Math.hypot(...center.map((v, k) => v - pivot[k] - (translation[k] * i) / 100)) +
            objects[first].half[0] <
            radius
        );
        continue;
      }
      for (const o of objects.slice(first, first + count))
        for (const x of [-1, 1])
          for (const y of [-1, 1])
            for (const z of [-1, 1]) {
              const p = [x, y, z].map(
                (_, k) =>
                  o.center[k] + o.axes.reduce((v, axis, j) => v + axis[k] * o.half[j] * [x, y, z][j], 0)
              );
              assert(Math.hypot(p[0] - pivot[0], p[2] - pivot[2]) < -radius);
            }
    }
  }
});
