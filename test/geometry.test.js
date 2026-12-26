import test from 'node:test';
import assert from 'node:assert/strict';
import { basis, cross, dot, sub, transform } from '../src/math.js';
import {
  BOX,
  buildAtlas,
  buildBvh,
  buildMesh,
  buildPanels,
  packObjects,
  sceneBuilder,
} from '../src/geometry.js';
import { scenes } from '../src/scenes.js';

test('basis is orthonormal and right handed', () => {
  for (const rotation of [
    [23, 19, -81],
    [90, 90, 90],
    [180, -30, 13],
  ]) {
    const [x, y, z] = basis(rotation);
    assert(Math.abs(dot(x, y)) < 1e-8);
    assert(Math.abs(dot(x, z)) < 1e-8);
    assert(Math.abs(dot(y, z)) < 1e-8);
    assert(Math.abs(dot(cross(x, y), z) - 1) < 1e-8);
    const v = [1.2, 6, -7.34],
      world = transform([x, y, z], v);
    assert(
      Math.hypot(
        ...sub(
          [x, y, z].map((a) => dot(a, world)),
          v
        )
      ) < 1e-8
    );
  }
});

for (const { name, objects } of scenes) {
  test(name + ' has bounded, traversable BVH leaves', () => {
    const { nodes, data } = buildBvh(objects);
    const full = buildBvh(objects, { compact: false }).nodes;
    assert.equal(full.length, objects.length * 2 - 1);
    assert(nodes.length < full.length);
    const leaves = (all) => all.filter((n) => n.id !== 0xffffffff).map((n) => n.id);
    assert.deepEqual(leaves(nodes), leaves(full));
    const words = new Uint32Array(data.buffer);
    const ids = new Set();
    nodes.forEach(({ lo, hi, id, escape }, i) => {
      const encoded = words[8 * i + 3];
      assert.equal(encoded === 0xffffffff ? encoded : encoded & 0x7fffffff, id);
      assert.equal(words[8 * i + 7], escape);
      assert(escape > i && escape <= nodes.length);
      if (id === 0xffffffff) {
        const children = [];
        for (let k = i + 1; k < escape; k = nodes[k].escape) children.push(nodes[k]);
        assert(children.length >= 2);
        assert.equal(children.at(-1).escape, escape);
        for (let axis = 0; axis < 3; axis++) {
          assert.equal(lo[axis], Math.min(...children.map((c) => c.lo[axis])));
          assert.equal(hi[axis], Math.max(...children.map((c) => c.hi[axis])));
        }
      } else {
        const aligned = objects[id].kind === BOX && objects[id].axes.every((axis, k) => axis[k] === 1);
        assert.equal(Boolean(encoded & 0x80000000), aligned);
        assert.equal(escape, i + 1);
        assert.deepEqual(lo, objects[id].lo);
        assert.deepEqual(hi, objects[id].hi);
        ids.add(id);
      }
    });
    assert.equal(ids.size, objects.length);
  });

  test(name + ' has disjoint cards and complete dispatch coverage', () => {
    for (const density of [5, 8, 12]) {
      const { width, height, cards, blocks, texels } = buildAtlas(objects, density);
      assert.equal(blocks.length * 4, texels);
      const pixels = new Uint8Array(width * height);
      let total = 0;
      objects.forEach((o, i) => {
        for (let face = 0; face < 6; face++) {
          const offset = 4 * (6 * i + face);
          const [x, y, w, h] = cards.subarray(offset, offset + 4);
          assert.equal(!!w, !!(o.faces & (1 << face)));
          assert(x + w <= width && y + h <= height);
          total += w * h;
        }
      });
      assert.equal(total, texels);
      for (let k = 0; k < blocks.length; k += 4) {
        const [id, face, dx, dy] = blocks.subarray(k, k + 4);
        const offset = 4 * (6 * id + face);
        const [x, y, w, h] = cards.subarray(offset, offset + 4);
        assert(dx + 4 <= w && dy + 4 <= h);
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 4; i++) {
            assert.equal(pixels[(y + dy + j) * width + x + dx + i]++, 0);
          }
      }
    }
  });

  test(name + ' uses valid triangle indices, normals and object ids', () => {
    const { vertices, indices } = buildMesh(objects);
    const data = packObjects(objects);
    assert.equal(data.length, objects.length * 28);
    assert(data.every(Number.isFinite));
    assert.equal(indices.length % 3, 0);
    assert(indices.every((i) => i < vertices.length / 7));
    for (let i = 0; i < vertices.length; i += 7) {
      assert(Math.abs(Math.hypot(...vertices.subarray(i + 3, i + 6)) - 1) < 1e-5);
      assert(objects[vertices[i + 6]]);
    }
  });
}

test('sample only static, purely emissive boxes with a card on the broad side', () => {
  const b = sceneBuilder();
  const emitter = { albedo: [0, 0, 0], emission: [1, 1, 1] };
  for (let i = 0; i < 3; i++) {
    const size = [2, 2, 2];
    size[i] = 0.1;
    b.box([0, i, 0], size, emitter, { rotate: [10, 20, 30] });
  }
  b.box([0, 0, 0], [1, 1, 0.1], emitter, { faces: 1 });
  b.box([0, 0, 0], [1, 1, 0.1], { ...emitter, albedo: [0.1, 0, 0] });
  b.sphere([0, 0, 0], 1, emitter);
  b.box([0, 0, 0], [1, 1, 0.1], emitter);
  const scene = { objects: b.objects, motion: { first: 6, count: 1 } };
  assert.equal(buildPanels(scene, false).count, 0);
  const { data, keys, count } = buildPanels(scene, true);
  assert.equal(count, 3);
  assert.deepEqual([...data], [0, 0, 1, 1, 2, 2]);
  assert.deepEqual([...keys], [-1, -2, -3, 0, 0, 0, 0]);
  const packed = packObjects(b.objects, keys);
  for (let i = 0; i < b.objects.length; i++) assert.equal(packed[28 * i + 15], keys[i]);
  for (let i = 0; i < 70; i++) b.box([0, 0, 0], [1, 1, 0.1], emitter);
  assert.equal(buildPanels(scene, true).count, 63);
});

test('collapsed ranges minimize expected box tests across every cut of a small tree', () => {
  const b = sceneBuilder();
  for (let i = 0; i < 9; i++) {
    b.box([i % 3, Math.floor(i / 3), i % 2], [1 + (i % 2), 1, 2], { albedo: [1, 1, 1] });
  }
  const binary = buildBvh(b.objects, { compact: false }).nodes;
  const compact = buildBvh(b.objects).nodes;
  const area = (node) => {
    const [x, y, z] = sub(node.hi, node.lo);
    return x * y + y * z + x * z;
  };
  // Enumerate the 256 subsets of the original eight internal nodes.
  // Every retained node contributes its closest retained ancestor's area.
  function cost(nodes, mask) {
    const stack = [];
    let total = 0;
    for (const [index, node] of nodes.entries()) {
      while (stack.length && index >= stack.at(-1).escape) stack.pop();
      if (node.id === 0xffffffff) {
        const retain = mask & 1;
        mask >>>= 1;
        if (!retain) continue;
      }
      total += area(stack.at(-1) ?? binary[0]);
      if (node.id === 0xffffffff) stack.push(node);
    }
    return total;
  }
  const best = Math.min(...Array.from({ length: 256 }, (_, mask) => cost(binary, mask)));
  assert.equal(cost(compact, 255), best);
});
