// Z++ temporal interlacing in the two dimensions of a visible GGX
// microfacet sample. The second Sobol coordinate is the binary Pascal
// transform of the first. Scramble the two dimensions independently.
fn glossPoint(pixel: vec2u, step: u32) -> vec2f {
  let z = reverseBits(permuteLSB(reverseBits(morton(pixel)), 0x4b158a91u));
  let index = z ^ step ^ ((step & 0xaaaaaaaau) << 1u);
  var y = index;
  y ^= (y & 0xaaaaaaaau) >> 1u;
  y ^= (y & 0xccccccccu) >> 2u;
  y ^= (y & 0xf0f0f0f0u) >> 4u;
  y ^= (y & 0xff00ff00u) >> 8u;
  y ^= y >> 16u;
  return
    vec2f(
      unitFloat(reverseBits(permuteLSB(index, 0x85ebca77u))),
      unitFloat(reverseBits(permuteLSB(y, 0xac564b05u))),
    );
}

struct GlossSample {
  ray: vec3f,
  weight: vec3f,
}

// Isotropic bounded visible normals, Tokuyoshi & Eto (2024), eqs. 6 and
// 10. Stretch the view into a hemisphere, sample the bounded spherical cap
// there, and unstretch the half-vector. All operations stay in world space.
fn boundedGGX(v: vec3f, n: vec3f, alpha: f32, f0: vec3f, xi: vec2f) -> GlossSample {
  let nv = clamp(dot(n, v), .00001, 1.);
  let a2 = alpha * alpha;
  let radial = sqrt(max(0., 1. - nv * nv));
  let s2 = sq(1. + radial);
  let k = (1. - a2) * s2 / (s2 + a2 * nv * nv);
  let tv = sqrt(a2 + (1. - a2) * nv * nv);
  let stretched = (alpha * v + (1. - alpha) * nv * n) / tv;
  let z = 1. - xi.y * (1. + k * nv / tv);
  let phi = xi.x * TAU;
  let t = normalize(cross(select(vec3f(0, 1, 0), vec3f(1, 0, 0), abs(n.y) > .95), n));
  let cap = n * z + sqrt(max(0., 1. - z * z)) * (t * cos(phi) + cross(n, t) * sin(phi));
  let bisector = stretched + cap;
  let h = normalize(alpha * bisector + ((1. - alpha) * dot(n, bisector)) * n);
  let ray = reflect(-v, h);
  let nl = max(0., dot(n, ray));
  let tl = sqrt(a2 + (1. - a2) * nl * nl);
  // Correlated Smith GGX times N.L divided by the bounded directional
  // density. The normal distribution cancels. Below-horizon rays weigh zero.
  let weight = nl * (tv + k * nv) / max(.0000001, nv * tl + nl * tv);
  let f = f0 + (1. - f0) * pow(1. - clamp(dot(v, h), 0., 1.), 5.);
  return GlossSample(ray, weight * f);
}

@group(0) @binding(27) var glossImage: texture_2d<f32>;

// Chrome and water keep their crisp one-ray path. The same list of
// visible pixels drives both glossy passes, with no second compaction.
@compute @workgroup_size(64)
fn sampleGloss(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let index = gid.x + gid.y * groups.x * 64u;
  if (index >= atomicLoad(&jobs.count)) {
    return;
  }
  let pixel = jobPixel(index);
  let surface = textureLoad(normals, pixel, 0);
  let o = objects[u32(surface.w)];
  if (o.diffuse.w < .18) {
    return;
  }
  let n = normalize(surface.xyz);
  let at = vec2f(pixel) + .5;
  let viewRay = cameraDir(at);
  let p = frame.eye.xyz + viewRay * (.035 / textureLoad(depthMap, pixel, 0));
  let origin = p + n * select(.003, .019, o.y.w > 0.);
  let f0 = mix(vec3f(.04), o.diffuse.rgb, o.light.w);
  let sample =
    boundedGGX(-normalize(viewRay), n, sq(o.diffuse.w), f0, glossPoint(vec2u(pixel), u32(frame.post.y)));
  var value = vec3f(0);
  var distance = 0.;
  if (any(sample.weight > vec3f(0)) && dot(n, viewRay) < 0.) {
    let h = trace(origin, sample.ray);
    // The analytic sun is already integrated by highlight().
    var radiance = environment(sample.ray.y);
    if (h.id != NONE) {
      radiance = reflectedRadiance(origin, sample.ray, h, viewMode(at.x / frame.screen.x));
    }
    value = radiance * sample.weight;
    distance = min(100., h.t);
  }
  textureStore(polishedOut, pixel, vec4f(value, distance));
}

// Separable joint bilateral filter, guided by object, depth and normal.
// A 9x9 footprint needs 18 taps. Only the stochastic reflection is filtered,
// so material detail, direct sunlight and cast shadows remain intact.
fn filteredGloss(pixel: vec2i, surface: vec4f, depth: f32, axis: vec2i) -> vec4f {
  let center = textureLoad(glossImage, pixel, 0);
  let obj = objects[u32(surface.w)];
  let alpha = sq(obj.diffuse.w);
  let z = .035 / depth;
  let n = normalize(surface.xyz);
  let width = frame.screen.y * frame.eye.w * alpha / z;
  let mode = viewMode((f32(pixel.x) + .5) / frame.screen.x);
  var sum = center.rgb;
  var total = 1.;
  for (var i = -4; i <= 4; i++) {
    if (i == 0) {
      continue;
    }
    let q = pixel + axis * i;
    if (any(q < vec2i(0)) || any(q >= vec2i(frame.screen.xy))) {
      continue;
    }
    if (viewMode((f32(q.x) + .5) / frame.screen.x) != mode) {
      continue;
    }
    let g = textureLoad(normals, q, 0);
    if (g.w != surface.w && (obj.z.w == 0. || objects[u32(g.w)].z.w != obj.z.w)) {
      continue;
    }
    let qDepth = textureLoad(depthMap, q, 0);
    if (qDepth == 0. || abs(qDepth - depth) > .10 * depth) {
      continue;
    }
    let dn = g.xyz - n;
    let angular = dot(dn, dn) / sq(alpha);
    if (angular > 9.) {
      continue;
    }
    let tap = textureLoad(glossImage, q, 0);
    // The GGX lobe projects to a wider cone for distant hits. Preserve
    // short-range details by limiting the kernel in screen pixels.
    let t = max(tap.w, center.w);
    let radius = clamp(width * t / (z + t), .85, 4.);
    let w = exp2(-f32(i * i) / sq(radius) - angular);
    sum += tap.rgb * w;
    total += w;
  }
  return vec4f(sum / total, center.w);
}

// The queue owns these HDR pixels until resolveGloss replaces them. Read
// raw samples from the HDR target, then write the intermediate to scratch.
@compute @workgroup_size(64)
fn filterGlossX(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let index = gid.x + gid.y * groups.x * 64u;
  if (index >= atomicLoad(&jobs.count)) {
    return;
  }
  let pixel = jobPixel(index);
  let surface = textureLoad(normals, pixel, 0);
  if (objects[u32(surface.w)].diffuse.w < .18) {
    return;
  }
  let term = filteredGloss(pixel, surface, textureLoad(depthMap, pixel, 0), vec2i(1, 0));
  textureStore(polishedOut, pixel, term);
}

@compute @workgroup_size(64)
fn resolveGloss(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let index = gid.x + gid.y * groups.x * 64u;
  if (index >= atomicLoad(&jobs.count)) {
    return;
  }
  let pixel = jobPixel(index);
  let pos = vec4f(vec2f(pixel) + .5, 0., 1.);
  let surface = textureLoad(normals, pixel, 0);
  let depth = textureLoad(depthMap, pixel, 0);
  let s = localLight(pos, depth, cameraDir(pos.xy), surface);
  var color: vec3f;
  if (s.rough < .18) {
    color = mirrorLighting(s);
  } else {
    let fv = s.f0 + (1. - s.f0) * pow(1. - clamp(dot(s.normal, s.view), 0., 1.), 5.);
    let reflected = filteredGloss(pixel, surface, depth, vec2i(0, 1)).rgb;
    color = (s.color - s.highlight) * (1. - fv) + s.highlight + reflected;
  }
  textureStore(polishedOut, pixel, vec4f(color, 1));
}
