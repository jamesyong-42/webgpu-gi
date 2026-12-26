import { add, basis, cross, mul, sub, transform, unit } from './math.js';

export const BOX = 0,
  ELLIPSOID = 1,
  CYLINDER = 2;
export const ALL = 0x3f;
export const AX = [
  [1, 2],
  [0, 2],
  [0, 1],
];

// Colors and emission are linear RGB. The six face bits run -X,+X,-Y,+Y,-Z,+Z.
// Cylinders use bit 0 for their mantle and bits 2 and 3 for their two caps.
export function shape(kind, center, half, material, options = {}) {
  const { albedo, roughness = 0.7, metal = 0, emission = [0, 0, 0], finish = 0, scale = 1 } = material;
  const { faces = kind === CYLINDER ? 13 : ALL, rotate, density = 1 } = options;
  const axes = options.axes ?? basis(rotate);
  const radius = center.map((_, j) => half.reduce((sum, r, k) => sum + Math.abs(r * axes[k][j]), 0));
  return {
    kind,
    center,
    half,
    axes,
    albedo,
    roughness,
    metal,
    emission,
    finish,
    scale,
    faces,
    density,
    lo: center.map((v, i) => v - radius[i]),
    hi: center.map((v, i) => v + radius[i]),
  };
}

export function sceneBuilder() {
  const objects = [];
  return {
    objects,
    box: (c, size, m, o) => objects.push(shape(BOX, c, mul(size, 0.5), m, o)),
    sphere: (c, r, m, o) => objects.push(shape(ELLIPSOID, c, typeof r === 'number' ? [r, r, r] : r, m, o)),
    cylinder: (c, r, h, m, o) => objects.push(shape(CYLINDER, c, [r, h / 2, r], m, o)),
  };
}

// Smooth, closed tube surface for the gallery sculpture. Rays see a chain
// of short overlapping cylinders, while the view gets shared rings and
// continuous normals. A fixed guide axis is enough for planar projections
// whose projected tangent never vanishes.
export function tube(objects, path, radius, material, segments = 80, guide = [0, 0, 1]) {
  function frame(dir) {
    const x = unit(cross(dir, guide));
    return [x, dir, cross(x, dir)];
  }
  const smoothGroup = objects.length + 1;
  const rings = Array.from({ length: segments }, (_, i) => {
    const t = (i * 2 * Math.PI) / segments;
    const tangent = unit(sub(path(t + 0.0001), path(t - 0.0001)));
    return { center: path(t), axes: frame(tangent) };
  });
  for (let i = 0; i < segments; i++) {
    const a = rings[i],
      b = rings[(i + 1) % segments];
    const diff = sub(b.center, a.center);
    const item = shape(
      CYLINDER,
      mul(add(a.center, b.center), 0.5),
      [radius, Math.hypot(...diff) * 0.52, radius],
      material,
      { axes: frame(unit(diff)), faces: 1, density: 0.8 }
    );
    item.rings = [a, b];
    item.smoothGroup = smoothGroup;
    objects.push(item);
  }
}

// Give each static, purely emissive box a slot for sampling its broad
// faces. The unselected sides, other lights and reflected emitters remain
// fully reachable by cosine sampling. Zero is an unused slot.
export function buildPanels(scene, enabled) {
  const keys = new Int32Array(scene.objects.length);
  const data = [];
  if (enabled)
    for (const [id, o] of scene.objects.entries()) {
      if (data.length === 2 * 63) break;
      const motion = scene.motion;
      if (motion && id >= motion.first && id < motion.first + motion.count) continue;
      if (o.kind !== BOX || o.metal || o.albedo.some((v) => v !== 0) || !o.emission.some((v) => v > 0))
        continue;
      const axis = o.half.indexOf(Math.min(...o.half));
      if (!(o.faces & (3 << (2 * axis)))) continue;
      keys[id] = -1 - data.length / 2;
      data.push(id, axis);
    }
  return { keys, count: data.length / 2, data: new Uint32Array(data.length ? data : [0, 0]) };
}

// Corresponds to ObjectData in common.wgsl. All fields are vec4-aligned.
export function packObjects(objects, panelKeys) {
  // Tubes occupy contiguous ranges. Reuse the positive tube flag for
  // the end index so that the view can wrap across the closing ring.
  const ends = new Map();
  for (let i = 0; i < objects.length; i++)
    if (objects[i].smoothGroup) ends.set(objects[i].smoothGroup, i + 1);
  return new Float32Array(
    objects.flatMap((o, id) => [
      ...o.center,
      o.kind,
      ...o.half,
      o.finish,
      ...o.axes[0],
      o.scale,
      ...o.axes[1],
      o.rings ? (ends.get(o.smoothGroup) ?? 1) : (panelKeys?.[id] ?? 0),
      ...o.axes[2],
      o.smoothGroup ?? 0,
      ...o.albedo,
      o.roughness,
      ...o.emission,
      o.metal,
    ])
  );
}

function bounds(objects, indices) {
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const i of indices) {
    const o = objects[i];
    for (let j = 0; j < 3; j++) {
      lo[j] = Math.min(lo[j], o.lo[j]);
      hi[j] = Math.max(hi[j], o.hi[j]);
    }
  }
  return { lo, hi };
}

// For an unrotated box the BVH interval is already the exact intersection.
// Preserve the object identity in the low bits. Internal nodes use all ones.
export function leafWord(id, object) {
  const identity =
    object.kind === BOX && object.axes.every((axis, k) => axis.every((v, j) => v === Number(j === k)));
  return identity ? (id | 0x80000000) >>> 0 : id;
}

// The GPU tests one bound at a time, so it has no fixed branching factor.
// A box test costs the area of its nearest retained parent in the SAH
// model. Keeping a node pays for one test but may skip all of its children.
// Removing it promotes its children, retaining the exact leaf order.
function collapse(binary) {
  const area = binary.map(({ lo, hi }) => {
    const [x, y, z] = hi.map((v, j) => v - lo[j]);
    return x * y + y * z + z * x;
  });
  const subtrees = [];
  function best(i, parentArea) {
    if (binary[i].id === 0xffffffff) {
      const l = i + 1,
        r = binary[l].escape;
      // Costs below a retained node are independent of its parent.
      if (!subtrees[i]) {
        const left = best(l, area[i]),
          right = best(r, area[i]);
        subtrees[i] = { left, right, cost: left.cost + right.cost };
      }
      const saved = subtrees[i];
      const cost = parentArea + saved.cost;
      // Promotion must test at least two children at the parent level.
      if (cost >= 2 * parentArea) {
        const left = best(l, parentArea),
          right = best(r, parentArea);
        const promoted = left.cost + right.cost;
        if (promoted <= cost) return { left, right, cost: promoted };
      }
      return { index: i, left: saved.left, right: saved.right, cost };
    }
    return { index: i, cost: parentArea };
  }
  const result = [];
  function flatten(plan) {
    const node = plan.index === undefined ? null : binary[plan.index];
    if (node) result.push(node);
    if (plan.left) {
      flatten(plan.left);
      flatten(plan.right);
    }
    if (node) node.escape = result.length;
  }
  // Allow several top-level ranges. All scene rays start inside the
  // enclosing box, so testing that box would not reject any of them.
  flatten(best(0, area[0]));
  return result;
}

// Surface-area heuristic. Store nodes in traversal order with a forward skip
// for a missed subtree so a shader invocation never needs a private stack.
export function buildBvh(objects, { compact = true } = {}) {
  if (!objects.length) throw Error('A scene must contain an object');
  const binary = [];
  function areas(ids) {
    const lo = [Infinity, Infinity, Infinity],
      hi = [-Infinity, -Infinity, -Infinity];
    return ids.map((id) => {
      const o = objects[id];
      for (let j = 0; j < 3; j++) {
        lo[j] = Math.min(lo[j], o.lo[j]);
        hi[j] = Math.max(hi[j], o.hi[j]);
      }
      const [x, y, z] = hi.map((v, j) => v - lo[j]);
      return x * y + y * z + z * x;
    });
  }
  function visit(ids) {
    const n = ids.length;
    const node = { ...bounds(objects, ids), id: n === 1 ? ids[0] : 0xffffffff };
    binary.push(node);
    if (n > 1) {
      let best = Infinity,
        split,
        order;
      for (let axis = 0; axis < 3; axis++) {
        const sorted = [...ids].sort((a, b) => objects[a].center[axis] - objects[b].center[axis]);
        const left = areas(sorted),
          right = areas([...sorted].reverse());
        for (let i = 1; i < n; i++) {
          const cost = i * left[i - 1] + (n - i) * right[n - 1 - i];
          if (cost < best) {
            best = cost;
            split = i;
            order = sorted;
          }
        }
      }
      visit(order.slice(0, split));
      visit(order.slice(split));
    }
    node.escape = binary.length;
  }
  visit(objects.map((_, i) => i));
  const nodes = compact ? collapse(binary) : binary;
  const data = new Float32Array(nodes.length * 8);
  const words = new Uint32Array(data.buffer);
  nodes.forEach(({ lo, hi, id, escape }, i) => {
    data.set(lo, 8 * i);
    data.set(hi, 8 * i + 4);
    words[8 * i + 3] = id === 0xffffffff ? id : leafWord(id, objects[id]);
    words[8 * i + 7] = escape;
  });
  return { nodes, data };
}

// A card holds a rectangular patch of diffuse irradiance. The compute dispatch
// addresses 4×4 tiles directly, so empty atlas space costs no rays or ray links.
export function buildAtlas(objects, density) {
  const tiles = [],
    cards = new Uint32Array(objects.length * 6 * 4);
  let area = 0;
  for (const [id, o] of objects.entries()) {
    for (let f = 0; f < 6; f++) {
      if (!(o.faces & (1 << f))) continue;
      const axes = AX[f >> 1];
      const lengths = axes.map((i) => 2 * o.half[i]);
      if (o.kind === CYLINDER && f === 0) lengths.splice(0, 2, 2 * Math.PI * o.half[0], 2 * o.half[1]);
      const [w, h] = lengths.map((len) => Math.max(4, 4 * Math.ceil((len * o.density * density) / 4)));
      tiles.push({ id, f, w, h });
      area += w * h;
    }
  }
  if (!area) throw Error('At least one diffuse card is required');
  const width = Math.max(64 * Math.ceil(Math.sqrt(area) / 64), ...tiles.map((t) => t.w));
  const blocks = [];
  let x = 0,
    y = 0,
    row = 0;
  tiles.sort((a, b) => b.h - a.h || b.w - a.w);
  for (const { id, f, w, h } of tiles) {
    if (x + w > width) {
      x = 0;
      y += row;
      row = 0;
    }
    cards.set([x, y, w, h], (6 * id + f) * 4);
    for (let j = 0; j < h; j += 4) {
      for (let i = 0; i < w; i += 4) blocks.push(id, f, i, j);
    }
    x += w;
    row = Math.max(row, h);
  }
  return { width, height: y + row, texels: area, cards, blocks: new Uint32Array(blocks) };
}

// The rasterizer and ray tracer share transforms. Normals are transformed
// by the inverse transpose so stretched ellipsoids also shade correctly.
export function buildMesh(objects) {
  const vertices = [],
    indices = [];
  for (const [id, o] of objects.entries()) {
    function vertex(q, n) {
      const pos = add(
        o.center,
        transform(
          o.axes,
          q.map((x, i) => x * o.half[i])
        )
      );
      const norm = unit(
        transform(
          o.axes,
          n.map((x, i) => x / o.half[i])
        )
      );
      vertices.push(...pos, ...norm, id);
    }
    function grid(uSteps, vSteps, point) {
      const start = vertices.length / 7,
        stride = uSteps + 1;
      for (let j = 0; j <= vSteps; j++) {
        for (let i = 0; i <= uSteps; i++) {
          point(i / uSteps, j / vSteps);
          if (i && j) {
            const d = start + j * stride + i;
            indices.push(d - stride - 1, d - stride, d, d - stride - 1, d, d - 1);
          }
        }
      }
    }
    if (o.rings) {
      grid(32, 1, (u, v) => {
        const angle = 2 * Math.PI * u;
        const ring = o.rings[v];
        const n = transform(ring.axes, [Math.cos(angle), 0, Math.sin(angle)]);
        vertices.push(...add(ring.center, mul(n, o.half[0])), ...n, id);
      });
    } else if (o.kind === BOX) {
      for (let f = 0; f < 6; f++) {
        const axis = f >> 1,
          [a, b] = AX[axis];
        const n = [0, 0, 0];
        n[axis] = f & 1 ? 1 : -1;
        grid(1, 1, (u, v) => {
          const q = [...n];
          q[a] = u * 2 - 1;
          q[b] = v * 2 - 1;
          vertex(q, n);
        });
      }
    } else if (o.kind === ELLIPSOID) {
      grid(96, 48, (u, v) => {
        const a = u * 2 * Math.PI,
          b = v * Math.PI;
        const q = [Math.cos(a) * Math.sin(b), Math.cos(b), Math.sin(a) * Math.sin(b)];
        vertex(q, q);
      });
    } else {
      const divisions = o.half[0] > 0.2 ? 96 : 32;
      grid(divisions, 1, (u, v) => {
        const a = u * 2 * Math.PI,
          x = Math.cos(a),
          z = Math.sin(a);
        vertex([x, 2 * v - 1, z], [x, 0, z]);
      });
      for (const side of [-1, 1]) {
        const start = vertices.length / 7;
        vertex([0, side, 0], [0, side, 0]);
        for (let i = 0; i <= divisions; i++) {
          const a = (2 * Math.PI * i) / divisions;
          vertex([Math.cos(a), side, Math.sin(a)], [0, side, 0]);
          if (i) indices.push(start, start + i, start + i + 1);
        }
      }
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) };
}
