// Independent, single-threaded CPU reference for Color Study. Trace in
// double precision without the renderer's BVH, cache, shadow map, WGSL,
// endpoint encoding or random sequences. The scene consists only of
// boxes with yaw rotations and a single perfectly reflecting sphere.
import assert from 'node:assert/strict';

const epsilon = 1e-6;
export function createPathSampler(objects, light) {
  // Restrict the model explicitly so a future scene edit cannot silently
  // switch an ellipsoid, cylinder or glossy box to a different material.
  const solids = objects.map((o) => {
    assert(o.axes[1][0] === 0 && o.axes[1][1] === 1 && o.axes[1][2] === 0);
    assert(
      (o.kind === 0 && o.metal === 0) ||
        (o.kind === 1 && o.metal === 1 && o.half.every((r) => r === o.half[0]))
    );
    const [x, y, z] = o.center,
      [w, h, d] = o.half;
    return { x, y, z, w, h, d, c: o.axes[0][0], s: o.axes[2][0], sphere: o.kind === 1 };
  });
  assert(solids.filter((o) => o.sphere).length <= 1);

  // A null output requests any hit for a solar shadow ray.
  function cast(x, y, z, dx, dy, dz, out) {
    let closest = Infinity;
    for (let i = 0; i < solids.length; i++) {
      const o = solids[i],
        px = x - o.x,
        py = y - o.y,
        pz = z - o.z;
      if (o.sphere) {
        const a = dx * dx + dy * dy + dz * dz;
        const b = px * dx + py * dy + pz * dz;
        const disc = b * b - a * (px * px + py * py + pz * pz - o.w * o.w);
        if (disc < 0) continue;
        const t = (-b - Math.sqrt(disc)) / a;
        if (t <= epsilon || t >= closest) continue;
        if (!out) return true;
        closest = t;
        out.id = i;
        out.nx = (px + t * dx) / o.w;
        out.ny = (py + t * dy) / o.w;
        out.nz = (pz + t * dz) / o.w;
        continue;
      }
      // Test the vertical slab before rotating X and Z into local space.
      const invY = dy === 0 ? 1e25 : 1 / dy;
      const y0 = (-o.h - py) * invY,
        y1 = (o.h - py) * invY;
      const nearY = Math.min(y0, y1),
        farY = Math.max(y0, y1);
      if (farY <= epsilon || nearY >= closest) continue;
      const u = o.c * px - o.s * pz,
        du = o.c * dx - o.s * dz;
      const invU = du === 0 ? 1e25 : 1 / du;
      const u0 = (-o.w - u) * invU,
        u1 = (o.w - u) * invU;
      const nearU = Math.min(u0, u1),
        farU = Math.max(u0, u1);
      if (farU <= epsilon || nearU >= closest || nearU > farY || nearY > farU) continue;
      const v = o.s * px + o.c * pz,
        dv = o.s * dx + o.c * dz;
      const invV = dv === 0 ? 1e25 : 1 / dv;
      const v0 = (-o.d - v) * invV,
        v1 = (o.d - v) * invV;
      const t = Math.max(nearY, nearU, Math.min(v0, v1));
      if (t <= epsilon || t >= closest || t > Math.min(farY, farU, Math.max(v0, v1))) continue;
      if (!out) return true;
      closest = t;
      out.id = i;
      if (t === nearY) {
        out.nx = 0;
        out.ny = dy > 0 ? -1 : 1;
        out.nz = 0;
      } else if (t === nearU) {
        const sign = du > 0 ? -1 : 1;
        out.nx = o.c * sign;
        out.ny = 0;
        out.nz = -o.s * sign;
      } else {
        const sign = dv > 0 ? -1 : 1;
        out.nx = o.s * sign;
        out.ny = 0;
        out.nz = o.c * sign;
      }
    }
    if (out) out.distance = closest;
    return closest < Infinity;
  }

  function outside(p) {
    return solids.every((o) => {
      const x = p[0] - o.x,
        y = p[1] - o.y,
        z = p[2] - o.z;
      if (o.sphere) return x * x + y * y + z * z > o.w * o.w;
      return Math.abs(y) > o.h || Math.abs(x * o.c - z * o.s) > o.w || Math.abs(x * o.s + z * o.c) > o.d;
    });
  }
  const hit = { id: -1, nx: 0, ny: 0, nz: 0, distance: 0 };
  const [sx, sy, sz] = light.sun;
  const horizon = [0.91, 0.91, 0.98];

  function estimate(position, normal, side, seed, depth = 16) {
    let state = seed >>> 0;
    // A counter-based sequence distinct from the WebGPU samples.
    function uniform() {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
    }
    const sum = [0, 0, 0],
      beta = [1, 1, 1];
    const paths = side * side;
    for (let i = 0; i < paths; i++) {
      let [x, y, z] = position,
        [nx, ny, nz] = normal;
      beta[0] = beta[1] = beta[2] = 1;
      for (let j = 0; j < depth; j++) {
        const u = j ? uniform() : ((i % side) + uniform()) / side;
        const v = j ? uniform() : (Math.floor(i / side) + uniform()) / side;
        const radius = Math.sqrt(u),
          normalPart = Math.sqrt(1 - u);
        const a = radius * Math.cos(2 * Math.PI * v),
          b = radius * Math.sin(2 * Math.PI * v);
        // Box normals are either vertical or in the horizontal plane.
        let dx = ny === 0 ? normalPart * nx - b * nz : a;
        let dy = ny === 0 ? a : normalPart * ny;
        let dz = ny === 0 ? normalPart * nz + b * nx : -ny * b;
        let found = cast(x, y, z, dx, dy, dz, hit);
        if (found && solids[hit.id].sphere) {
          x += hit.distance * dx + epsilon * hit.nx;
          y += hit.distance * dy + epsilon * hit.ny;
          z += hit.distance * dz + epsilon * hit.nz;
          const k = 2 * (dx * hit.nx + dy * hit.ny + dz * hit.nz);
          dx -= k * hit.nx;
          dy -= k * hit.ny;
          dz -= k * hit.nz;
          // Match the gallery's constant mirror transport coefficient.
          for (let c = 0; c < 3; c++) beta[c] *= 0.86;
          found = cast(x, y, z, dx, dy, dz, hit);
        }
        if (!found) {
          const t = Math.max(0, Math.min(1, dy * 0.9 + 0.1));
          for (let c = 0; c < 3; c++) {
            const sky = horizon[c] + Math.sqrt(t) * (light.skyColor[c] - horizon[c]);
            sum[c] += beta[c] * sky * (0.55 + 0.55 * t) * light.sky;
          }
          break;
        }
        nx = hit.nx;
        ny = hit.ny;
        nz = hit.nz;
        x += hit.distance * dx + epsilon * nx;
        y += hit.distance * dy + epsilon * ny;
        z += hit.distance * dz + epsilon * nz;
        const o = objects[hit.id];
        const cosine = nx * sx + ny * sy + nz * sz;
        const sun = cosine > 0 && !cast(x, y, z, sx, sy, sz, null) ? cosine : 0;
        for (let c = 0; c < 3; c++) {
          sum[c] += beta[c] * o.emission[c] * light.emission;
          beta[c] *= o.albedo[c];
          sum[c] += beta[c] * light.intensity[c] * sun;
        }
      }
    }
    return sum.map((v) => v / paths);
  }
  return { estimate, outside, cast };
}
