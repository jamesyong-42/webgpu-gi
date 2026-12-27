// Each entry is an object index and the normal axis of its broad faces.
@group(0) @binding(26) var<storage, read_write> panels: array<vec2u>;

// Estimate incident energy using four subrectangles along the longer edge.
// This importance estimate only chooses a proposal. Both estimators use its
// actual discrete probability and full-scene visibility.
fn panelScore(s: Surface, i: u32) -> f32 {
  let panel = panels[i];
  let o = objects[panel.x];
  let axis = panel.y;
  let normal = axes(o)[axis];
  let side = dot(s.p - o.center.xyz, normal);
  let face = 2u * axis + select(0u, 1u, side > 0.);
  if (abs(side) <= o.radius[axis] || cards[6u * panel.x + face].z == 0u) {
    return 0.;
  }
  let center = o.center.xyz + normal * sign(side) * o.radius[axis] - s.p;
  let a = (axis + 1u) % 3u;
  let b = (axis + 2u) % 3u;
  let k = select(b, a, o.radius[a] > o.radius[b]);
  let edge = axes(o)[k] * o.radius[k];
  let area = o.radius[a] * o.radius[b];
  var total = 0.;
  for (var j = 0u; j < 4u; j++) {
    let d = center + (.5 * f32(j) - .75) * edge;
    total += max(dot(s.n, d), 0.) / sq(dot(d, d) + area / PI);
  }
  return total * abs(dot(normal, center)) * area * length(o.light.rgb);
}

// A frozen per-tile distribution. The first N entries contain the panel
// descriptors. Each following group of N stores the CDF and probability
// mass for one 4x4 receiver tile. A moving receiver uses the uniform fallback.
@compute @workgroup_size(64)
fn buildPanelCDF(@builtin(global_invocation_id) gid: vec3u) {
  let tile = gid.x;
  if (tile >= arrayLength(&tiles)) {
    return;
  }
  let a = address(tile * 16u);
  let uv = .5 * (a.uv + address(tile * 16u + 15u).uv);
  let s = surfaceAt(objects[a.id], a.face, uv);
  let count = u32(frame.sweepHi.w);
  let start = (tile + 1u) * count;
  var total = 0.;
  for (var i = 0u; i < count; i++) {
    let score = select(panelScore(s, i), 0., inMotion(f32(a.id)));
    panels[start + i] = vec2u(bitcast<u32>(score), 0u);
    total += score;
  }
  var threshold = 0.;
  for (var i = 0u; i < count; i++) {
    let uniformPDF = 1. / f32(count);
    let importance = bitcast<f32>(panels[start + i].x) / max(1e-12, total);
    let mass = select(uniformPDF, mix(importance, uniformPDF, .1), total > 1e-12);
    let next = select(threshold + mass, 1., i + 1u == count);
    panels[start + i] = bitcast<vec2u>(vec2f(next, next - threshold));
    threshold = next;
  }
}

fn choosePanel(tile: u32, choice: f32) -> u32 {
  let count = u32(frame.sweepHi.w);
  let start = (tile + 1u) * count;
  var lo = 0u;
  var hi = count - 1u;
  while (lo < hi) {
    let k = (lo + hi) >> 1u;
    if (choice < bitcast<f32>(panels[start + k].x)) {
      hi = k;
    } else {
      lo = k + 1u;
    }
  }
  return lo;
}

// Balance heuristic for three cosine directions and one area direction.
// The area density in solid angle is P(light) * distance^2 / (area * |N.L|).
// Ordinary links are averaged over three samples. A direct panel hit from
// either proposal carries 3 pCos / (3 pCos + pLight) inside that average.
fn encodePanel(tile: u32, o: ObjectData, axis: u32, ray: vec3f, nl: f32, t: f32) -> u32 {
  let halfSize = faceAxes(o.radius.xyz, axis);
  let area = 4. * halfSize.x * halfSize.y;
  let projected = abs(dot(axes(o)[axis], ray));
  let q = (3. / PI) * max(0., nl) * projected * area;
  let i = u32(-o.y.w) - 1u;
  let probability = bitcast<f32>(panels[(tile + 1u) * u32(frame.sweepHi.w) + i].y);
  let w = q / max(1e-20, q + probability * t * t);
  // A surface U never rounds to zero. Its unused code gives us the entire
  // high word here, including the usual mirror bit. Square-root encoding
  // preserves precision on distant lights. The low motion flag is unchanged.
  let payload = u32(-o.y.w) | (u32(round(sqrt(w) * 1023.)) << 6u);
  return payload << 16u;
}

fn panelLink(tile: u32, origin: vec3f, n: vec3f, id: u32, u: vec2f, choice: f32) -> u32 {
  let panel = panels[choosePanel(tile, choice)];
  let o = objects[panel.x];
  let axis = panel.y;
  let side = localPoint(o, origin)[axis];
  let face = 2u * axis + select(0u, 1u, side > 0.);
  let p = surfaceAt(o, face, u * 2. - 1.).p;
  let delta = p - origin;
  if (abs(side) <= 1. || dot(delta, n) <= 0. || cards[panel.x * 6u + face].z == 0u) {
    return select(0u, MOVABLE, inMotion(f32(id)));
  }
  let ray = normalize(delta);
  let hit = trace(origin, ray);
  let flag = select(0u, MOVABLE, frame.pivot.w >= 0. && touchesSweep(origin, ray, hit.t));
  if (hit.id != panel.x) {
    return flag;
  }
  return flag | encodePanel(tile, o, axis, ray, dot(n, ray), hit.t);
}

// Specialize at pipeline creation. A uniform branch here would run
// for every read, even in scenes with no emissive panels.
override PANEL_SAMPLING: bool = true;

fn gatherLink(link: u32) -> vec3f {
  if (!PANEL_SAMPLING) {
    return gather(link);
  }
  if ((link & 0x7fffu) == 0u && (link & COORDS) != 0u) {
    let payload = link >> 16u;
    let id = panels[(payload & 63u) - 1u].x;
    // Unlike ordinary hits these links bypass the outgoing atlas. For
    // a paired brightness edit, gain * previous emission = new emission.
    // The residual is therefore just (1 - control) * new emission.
    let scale = frame.sky.w * (1. + min(0., frame.post.w));
    return objects[id].light.rgb * scale * sq(f32(payload >> 6u) / 1023.);
  }
  return gather(link);
}
