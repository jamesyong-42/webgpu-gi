import { add, basis, mul, rad, sub, transform } from './math.js';
import { ELLIPSOID, leafWord } from './geometry.js';

// Each group shares an estimate of stable light in gatherMoving.
// Visit one batch per group before visiting the next lane. Even a short
// final group is visited exactly once per lane that it contains.
export function repairOrder(batches, pool = 6) {
  if (!Number.isInteger(pool) || pool < 1) throw Error('Invalid motion pool size');
  const order = [];
  for (let lane = 0; lane < Math.min(pool, batches); lane++)
    for (let i = lane; i < batches; i += pool) order.push(i);
  return order;
}

// Rigid motion keeps a stable mapping from surface points to card texels.
// The original mesh stays on the GPU. Apply the same transform to the
// analytic primitives on the host and to raster vertices in the shader.
export function motionAt(scene, progress) {
  if (!scene.motion) return { uniform: [0, 0, 0, -1, 0, 0, 0, -1, 1, 0, 0, 0], objects: scene.objects };
  const { pivot, first, count, translation, angle } = scene.motion;
  const target = add(pivot, mul(translation, progress));
  const yaw = progress * angle;
  const rotation = basis([0, yaw, 0]);
  const uniform = [...pivot, first, ...target, first + count, Math.cos(rad(yaw)), Math.sin(rad(yaw)), 0, 0];
  if (progress === 0) return { uniform, objects: scene.objects };
  const objects = [...scene.objects];
  for (let id = first; id < first + count; id++) {
    const o = objects[id];
    const center = add(target, transform(rotation, sub(o.center, pivot)));
    const axes = o.axes.map((v) => transform(rotation, v));
    const radius = center.map((_, j) => o.half.reduce((s, r, k) => s + Math.abs(r * axes[k][j]), 0));
    objects[id] = { ...o, center, axes, lo: sub(center, radius), hi: add(center, radius) };
  }
  return { objects, uniform };
}

// Children follow their parent in depth-first order. Follow escape indices
// between siblings to refit nodes of any width in O(n).
export function refit(tree, objects) {
  const { nodes, data } = tree;
  const words = new Uint32Array(data.buffer);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const { id } = nodes[i];
    if (id === 0xffffffff) {
      for (let k = 0; k < 3; k++) {
        let lo = Infinity,
          hi = -Infinity;
        for (let j = i + 1; j < nodes[i].escape; j = nodes[j].escape) {
          lo = Math.min(lo, data[j * 8 + k]);
          hi = Math.max(hi, data[j * 8 + k + 4]);
        }
        data[i * 8 + k] = lo;
        data[i * 8 + k + 4] = hi;
      }
    } else {
      data.set(objects[id].lo, i * 8);
      words[i * 8 + 3] = leafWord(id, objects[id]);
      data.set(objects[id].hi, i * 8 + 4);
    }
  }
  return data;
}

// A conservative volume that contains every allowed pose. Rotating the XZ
// extent through a full circle also covers partial rotations. The padding
// covers the origin offset applied when launching a visibility ray.
export function sweptBounds(scene) {
  if (!scene.motion) return [0, 0, 0, 0, 0, 0, 0, 0];
  const { first, count, pivot, angle, translation } = scene.motion;
  const assembly = scene.objects.slice(first, first + count);
  const lo = pivot.map((_, axis) => Math.min(...assembly.map((o) => o.lo[axis])));
  const hi = pivot.map((_, axis) => Math.max(...assembly.map((o) => o.hi[axis])));
  // A second bound inside the box limits unnecessary retracing. A positive
  // radius denotes a sphere swept along a segment. A negative radius denotes
  // the cylinder swept around a fixed vertical axis. Zero keeps the box.
  let shape = 0;
  const sphere = assembly[0];
  if (
    count === 1 &&
    sphere.kind === ELLIPSOID &&
    sphere.half.every((r) => r === sphere.half[0]) &&
    sphere.center.every((v, k) => v === pivot[k])
  )
    shape = sphere.half[0] + 0.004;
  if (angle) {
    const radius = Math.max(
      ...assembly.map((o) =>
        Math.hypot(
          ...[0, 2].map((k) => Math.max(Math.abs(o.lo[k] - pivot[k]), Math.abs(o.hi[k] - pivot[k])))
        )
      )
    );
    if (translation[0] === 0 && translation[2] === 0) shape = -(radius + 0.004);
    else shape = 0;
    for (const axis of [0, 2]) {
      lo[axis] = pivot[axis] - radius;
      hi[axis] = pivot[axis] + radius;
    }
  }
  for (let i = 0; i < 3; i++) {
    lo[i] += Math.min(0, translation[i]) - 0.003;
    hi[i] += Math.max(0, translation[i]) + 0.003;
  }
  return [...lo, shape, ...hi, 0];
}
