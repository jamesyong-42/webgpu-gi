import { AX, BOX } from './geometry.js';
import { add, dot, mul, sub } from './math.js';

// A wall can pass between samples on one continuous card. Clip the rows
// and columns through static box blockers once, in the blocker's basis.
// The low ten bits encode sub-texel cuts toward +U and +V. The next nine
// bits reject stencil taps, including diagonals that could cross a cut.
export function buildBarriers(scene, atlas) {
  const { objects, motion } = scene;
  const { width, height, cards } = atlas;
  const data = new Uint32Array(width * height);
  const fixed = objects.filter(
    (o, i) => o.kind === BOX && (!motion || i < motion.first || i >= motion.first + motion.count)
  );
  for (const [id, o] of objects.entries()) {
    if (!fixed.includes(o)) continue;
    const blockers = fixed.filter(
      (b) => b !== o && b.lo.every((v, k) => v <= o.hi[k] + 0.001 && b.hi[k] >= o.lo[k] - 0.001)
    );
    if (!blockers.length) continue;
    for (let face = 0; face < 6; face++) {
      const offset = 4 * (6 * id + face);
      const [x, y, w, h] = cards.subarray(offset, offset + 4);
      if (!w) continue;
      const axis = face >> 1,
        [u, v] = AX[axis];
      const du = mul(o.axes[u], (2 * o.half[u]) / w);
      const dv = mul(o.axes[v], (2 * o.half[v]) / h);
      const center = add(o.center, mul(o.axes[axis], (face & 1 ? 1 : -1) * (o.half[axis] + 0.001)));
      const origin = add(center, add(mul(du, (1 - w) * 0.5), mul(dv, (1 - h) * 0.5)));
      const start = x + y * width;
      for (const box of blockers) {
        const relative = sub(origin, box.center);
        const p = box.axes.map((a) => dot(a, relative));
        const dx = box.axes.map((a) => dot(a, du));
        const dy = box.axes.map((a) => dot(a, dv));
        clip(p, dx, dy, box.half, w, h, 1, width, 0);
        clip(p, dy, dx, box.half, h, w, width, 1, 5);
      }
      function clip(p, along, across, extent, n, rows, step, stride, shift) {
        const fwd = shift ? 3 : 1,
          side = shift ? 1 : 3;
        for (let j = 0; j < rows; j++) {
          let lo = -Infinity,
            hi = Infinity;
          for (let k = 0; k < 3; k++) {
            const value = p[k] + across[k] * j;
            if (Math.abs(along[k]) < 1e-10) {
              if (Math.abs(value) > extent[k]) {
                hi = -1;
                break;
              }
            } else {
              const a = (-extent[k] - value) / along[k],
                b = (extent[k] - value) / along[k];
              lo = Math.max(lo, Math.min(a, b));
              hi = Math.min(hi, Math.max(a, b));
            }
          }
          if (lo > hi || hi < 0 || lo > n - 1) continue;
          if (Math.floor(lo) === Math.floor(hi)) mark((lo + hi) / 2);
          else {
            mark(lo);
            mark(hi);
          }
          function mark(point) {
            const i = Math.floor(point);
            if (i < 0 || i >= n - 1) return;
            const a = start + i * step + j * stride,
              b = a + step;
            const code = 1 + Math.round((point - i) * 30);
            data[a] = (data[a] & ~(31 << shift)) | (code << shift);
            // Reject a diagonal if either of its two axis-aligned routes
            // meets the blocker. Record both directions for symmetric taps.
            reject(a, b, fwd);
            for (const sign of [-1, 1]) {
              if (j + sign < 0 || j + sign >= rows) continue;
              reject(a, b + sign * stride, fwd + sign * side);
              reject(b, a + sign * stride, -fwd + sign * side);
            }
          }
        }
      }
    }
  }
  function reject(a, b, delta) {
    data[a] |= 1 << (14 + delta);
    data[b] |= 1 << (14 - delta);
  }
  return data;
}
