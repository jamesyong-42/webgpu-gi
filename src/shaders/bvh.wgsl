struct Hit {
  id: u32,
  t: f32,
}

fn reciprocal(d: vec3f) -> vec3f {
  return 1. / select(d, vec3f(1e-10), abs(d) < vec3f(1e-10));
}

fn interval(origin: vec3f, inv: vec3f, lo: vec3f, hi: vec3f) -> vec2f {
  let a = (lo - origin) * inv;
  let b = (hi - origin) * inv;
  let near = min(a, b);
  let far = max(a, b);
  return vec2f(max(near.x, max(near.y, near.z)), min(far.x, min(far.y, far.z)));
}

// Transform each candidate into a unit primitive. The direction remains
// unnormalized here so ray distance stays in world units.
fn intersect(o: ObjectData, origin: vec3f, ray: vec3f) -> f32 {
  let p = localPoint(o, origin);
  let d = ray * axes(o) / o.radius.xyz;
  let kind = u32(o.center.w);
  if (kind == BOX) {
    let t = interval(p, reciprocal(d), vec3f(-1), vec3f(1));
    return select(FAR, t.x, t.y >= t.x && t.x > EPS * .2);
  }
  let cylinder = kind == CYLINDER;
  let a = select(dot(d, d), dot(d.xz, d.xz), cylinder);
  let b = select(dot(p, d), dot(p.xz, d.xz), cylinder);
  let c = select(dot(p, p), dot(p.xz, p.xz), cylinder) - 1.;
  let disc = b * b - a * c;
  if (disc < 0.) {
    return FAR;
  }
  var lo = (-b - sqrt(disc)) / max(a, 1e-20);
  var hi = (-b + sqrt(disc)) / max(a, 1e-20);
  if (cylinder) {
    if (a < 1e-12) {
      if (c > 0.) {
        return FAR;
      }
      lo = -FAR;
      hi = FAR;
    }
    let caps = (vec2f(-1, 1) - p.y) / select(d.y, 1e-10, abs(d.y) < 1e-10);
    // Ignore artificial end caps between two segments of the same tube.
    if (o.y.w > 0. && lo < min(caps.x, caps.y)) {
      return FAR;
    }
    lo = max(lo, min(caps.x, caps.y));
    hi = min(hi, max(caps.x, caps.y));
  }
  return select(FAR, lo, hi >= lo && lo > EPS * .2);
}

fn trace(origin: vec3f, ray: vec3f) -> Hit {
  var hit = Hit(NONE, FAR);
  let inv = reciprocal(ray);
  var i = 0u;
  while (i < arrayLength(&tree)) {
    let node = tree[i];
    let t = interval(origin, inv, node.lo, node.hi);
    if (t.y < max(t.x, 0.) || t.x >= hit.t) {
      i = node.escape;
      continue;
    }
    if (node.id != NONE && (node.id & 0x80000000u) != 0u) {
      // A box aligned to the world axes fills its leaf. The slab test
      // above already found the entry and checked it against hit.t.
      if (t.x > EPS * .2) {
        hit = Hit(node.id & 0x7fffffffu, t.x);
      }
    } else if (node.id != NONE) {
      let d = intersect(objects[node.id], origin, ray);
      if (d < hit.t) {
        hit = Hit(node.id, d);
      }
    }
    i++;
  }
  return hit;
}

fn hitNormal(o: ObjectData, p: vec3f) -> vec3f {
  let q = localPoint(o, p);
  var n = vec3f(0);
  let axis = faceAxis(o, q);
  n[axis] = sign(q[axis]);
  if (u32(o.center.w) == SPHERE) {
    n = q / o.radius.xyz;
  }
  if (u32(o.center.w) == CYLINDER) {
    n = select(vec3f(q.x, 0, q.z), vec3f(0, sign(q.y), 0), o.y.w == 0. && abs(q.y) > length(q.xz));
  }
  return normalize(axes(o) * n);
}
