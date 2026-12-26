struct Vertex {
  @builtin(position) clip: vec4f,
  @location(0) p: vec3f,
  @location(1) normal: vec3f,
  @location(2) @interpolate(flat) id: u32,
}

fn rotated(p: vec3f) -> vec3f {
  let r = frame.rotation.xy;
  return vec3f(p.x * r.x + p.z * r.y, p.y, p.z * r.x - p.x * r.y);
}

fn inMotion(id: f32) -> bool {
  return id >= frame.pivot.w && id < frame.moved.w;
}

fn moved(p: vec3f, id: f32) -> vec3f {
  return select(p, frame.moved.xyz + rotated(p - frame.pivot.xyz), inMotion(id));
}

@vertex
fn shadowVS(@location(0) p: vec3f, @location(2) id: f32) -> @builtin(position) vec4f {
  return vec4f(shadowClip(moved(p, id)), 1.);
}

@vertex
fn cameraVS(@location(0) position: vec3f, @location(1) normal: vec3f, @location(2) id: f32) -> Vertex {
  let p = moved(position, id);
  let n = select(normal, rotated(normal), inMotion(id));
  let delta = p - frame.eye.xyz;
  let z = dot(frame.forward.xyz, delta);
  let xy = vec2f(dot(frame.right.xyz, delta) / frame.forward.w, dot(frame.up.xyz, delta)) * frame.eye.w;
  let offset = frame.screen.zw * vec2f(2, -2) / frame.screen.xy;
  let clip = vec4f(xy - offset * z, .035, z);
  return Vertex(clip, p, n, u32(id));
}

fn albedoNoise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let q = fract(p);
  let w = q * q * (3. - 2. * q);
  let seed = u32(i.x) * 23321u + u32(i.y) * 90149u;
  let a = mix(hash(seed), hash(seed + 23321u), w.x);
  let b = mix(hash(seed + 90149u), hash(seed + 113470u), w.x);
  return mix(a, b, w.y);
}

fn edgeGrid(uv: vec2f, width: f32) -> f32 {
  let d = abs(fract(uv + .5) - .5);
  return smoothstep(0., width, min(d.x, d.y));
}

// Integrate 1 - smoothstep(0, w, distance to nearest integer). Each
// period contains exactly w units of dark grout. Keep the origin near
// zero before differencing to preserve precision on subpixel lines.
fn seamIntegral(p: vec2f, w: f32) -> vec2f {
  let period = floor(p + .5);
  let x = clamp((p - period) / w, vec2f(-1), vec2f(1));
  return w * (period + x * (1. - x * x * (1. - .5 * abs(x))));
}

fn tileCoverage(uv: vec2f, footprint: vec2f, w: f32) -> f32 {
  let p = fract(uv + .5) - .5;
  let span = clamp(footprint, vec2f(.0001), vec2f(8));
  let dark = (seamIntegral(p + span * .5, w) - seamIntegral(p - span * .5, w)) / span;
  let lit = clamp(1. - dark, vec2f(0), vec2f(1));
  return lit.x * lit.y;
}

fn pixelWidth(z: f32) -> f32 {
  return (2. * z) / (frame.eye.w * frame.screen.y);
}

// Ray cone spread on convex mirrors (Akenine-Möller et al., 2021,
// eq. 5). The gallery spheres have known curvature 1/r. Keep flat
// reflectors planar and let the GGX sampler handle roughness.
fn reflectedWidth(o: ObjectData, z: f32, nv: f32, t: f32) -> f32 {
  var width = pixelWidth(z + t);
  if (u32(o.center.w) == SPHERE) {
    width += 2. * t * pixelWidth(z) / (o.radius.x * max(.001, nv));
  }
  return width;
}

// Project the cone on each tile axis separately. At grazing angles
// foreshortening can erase the rows while columns remain resolved.
fn tileFootprint(tangent: vec2f, cosine: f32, span: f32) -> vec2f {
  let slope = tangent / max(.001, abs(cosine));
  return span * sqrt(1. + slope * slope);
}

fn baseColor(o: ObjectData, p: vec3f, n: vec3f, ray: vec3f, diameter: f32) -> vec3f {
  let kind = u32(o.radius.w);
  let base = o.diffuse.rgb;
  if (kind == 0u) {
    return base;
  }
  let local = (p - o.center.xyz) * axes(o);
  let axis = dominant(n * axes(o));
  let uv = faceAxes(local + o.radius.xyz, axis) * o.x.w;
  let span = diameter * o.x.w;
  let detail = 1. - smoothstep(.55, 2.2, span * 147.);
  var grain = 0.;
  if (detail > 0.) {
    grain = (albedoNoise(uv * 147.) - .5) * detail;
  }
  if (kind == 1u) {
    // Board-formed concrete, with formwork seams and recessed tie holes.
    let panel = uv / vec2f(2.4, 1.2);
    let tone = albedoNoise(floor(panel));
    let mark = length(abs(fract(panel) - .5) * vec2f(2., 1.) - vec2f(.78, .31));
    let tie = mix(.41, 1., smoothstep(.009, .017, mark));
    let seam = .76 + .24 * edgeGrid(panel, .0025);
    let clouds = albedoNoise(uv * 1.6) * .10 + albedoNoise(uv * 14.) * .06;
    return base * (.88 + clouds + .08 * tone + .12 * grain) * tie * seam;
  }
  if (kind == 2u) {
    let boards = uv * vec2f(5., .3);
    let stain = albedoNoise(vec2f(floor(boards.x), 1.));
    let grainUV = uv * vec2f(79., 1.5) + albedoNoise(uv * 3.) * 1.8;
    let rings = albedoNoise(grainUV);
    let seam = .64 + .36 * smoothstep(0., .02, abs(fract(boards.x + .5) - .5));
    return base * (.69 + .3 * stain + .33 * rings + .04 * grain) * seam;
  }
  if (kind == 3u || kind == 4u) {
    let count = select(1., 5., kind == 4u);
    let tile = uv * count;
    let footprint = tileFootprint(faceAxes(ray * axes(o), axis), dot(ray, n), span * count);
    let coverage = tileCoverage(tile, footprint, select(.004, .026, kind == 4u));
    let seam = mix(select(.52, .17, kind == 4u), 1., coverage);
    let tint = mix(albedoNoise(floor(tile)), .5, smoothstep(.5, 1.5, max(footprint.x, footprint.y)));
    let fleck = albedoNoise(uv * 37.);
    return base * (.87 + .16 * tint + .10 * fleck + .14 * grain) * seam;
  }
  return base * (1. + .07 * grain);
}

fn irradiance(o: ObjectData, id: u32, p: vec3f) -> vec3f {
  let atlas = vec2f(textureDimensions(indirectMap));
  let uv = project(o, id, p, atlas);
  if (!uv.valid) {
    return vec3f(0);
  }
  return sampleCard(uv.xy, atlas);
}

// The smooth sculpture uses overlapping cylinders for ray queries.
// End rows can lie inside the next primitive. Sample the center of
// each segment and wrap the azimuth within its card instead.
fn tubeRing(id: u32, n: vec3f, atlas: vec2f) -> vec3f {
  let o = objects[id];
  let card = vec4f(cards[6u * id]);
  let angle = atan2(dot(n, o.z.xyz), dot(n, o.x.xyz));
  let x = (.5 + angle / TAU) * card.z;
  let center = card.xy + vec2f(0., .5 * card.w);
  let u = clamp(x, .5, card.z - .5);
  let a = textureSampleLevel(indirectMap, linearFilter, (center + vec2f(u, 0.)) / atlas, 0).rgb;
  if (x == u) {
    return a;
  }
  let wrap = center + vec2f(card.z - u, 0.);
  let b = textureSampleLevel(indirectMap, linearFilter, wrap / atlas, 0).rgb;
  return mix(a, b, abs(x - u));
}

fn tubeIrradiance(o: ObjectData, id: u32, p: vec3f, n: vec3f) -> vec3f {
  let first = u32(o.z.w) - 1u;
  let end = u32(o.y.w);
  let prev = select(id - 1u, end - 1u, id == first);
  let next = select(id + 1u, first, id + 1u == end);
  // Project the centerline, independent of which side of a bend is
  // visible. tube() uses a half-length of .52 times the ring spacing.
  let delta = p - n * o.radius.x - o.center.xyz;
  let t = .52 * dot(delta, o.y.xyz) / o.radius.y;
  let atlas = vec2f(textureDimensions(indirectMap));
  let a = tubeRing(id, n, atlas);
  let b = tubeRing(select(prev, next, t > 0.), n, atlas);
  return mix(a, b, min(.5, abs(t)));
}

fn viewMode(x: f32) -> u32 {
  if (frame.display.y == 3.) {
    return select(1u, 0u, x < frame.display.z);
  }
  return u32(frame.display.y);
}

fn diffuseLighting(
  o: ObjectData,
  id: u32,
  p: vec3f,
  n: vec3f,
  sunCosine: f32,
  color: vec3f,
  mode: u32,
  contact: f32,
) -> vec3f {
  var incoming = vec3f(0);
  var emit = vec3f(0);
  if (mode != 2u) {
    incoming = frame.sunlight.rgb * sunCosine;
    emit = o.light.rgb * frame.sky.w;
  }
  if (mode != 0u) {
    if (o.z.w > 0.) {
      incoming += tubeIrradiance(o, id, p, n) * contact;
    } else {
      incoming += irradiance(o, id, p) * contact;
    }
  }
  return emit + color * (1. - o.light.w) * incoming;
}

fn reflectedRadiance(p: vec3f, ray: vec3f, h: Hit, mode: u32, diameter: f32) -> vec3f {
  let q = p + h.t * ray;
  let o = objects[h.id];
  let n = hitNormal(o, q);
  let color = baseColor(o, q, n, ray, diameter);
  return diffuseLighting(o, h.id, q, n, sunVisibility(q, n), color, mode, 1.);
}

// GGX with Schlick Fresnel and correlated Smith visibility. Sunlight is
// pre-divided by pi, which cancels the pi in the normal distribution.
fn highlight(v: vec3f, n: vec3f, sunCosine: f32, rough: f32, f0: vec3f) -> vec3f {
  let l = frame.sun.xyz;
  let nl = dot(n, l);
  if (nl <= 0.) {
    return vec3f(0);
  }
  let h = normalize(v + l);
  let a2 = sq(sq(max(.12, rough)));
  let nv = max(.001, dot(n, v));
  let nh = max(0., dot(n, h));
  let vh = max(0., dot(v, h));
  let d = a2 / sq(sq(nh) * (a2 - 1.) + 1.);
  let vis = .5 / (nl * sqrt(nv * nv * (1. - a2) + a2) + nv * sqrt(nl * nl * (1. - a2) + a2));
  let f = f0 + (1. - f0) * pow(1. - min(1., vh), 5.);
  return min(vec3f(12), frame.sunlight.rgb * f * d * vis * sunCosine);
}

// Reverse-Z G-buffer. The object index fits exactly in the alpha channel
// of RGBA16F. World positions are reconstructed from the inverse depth.
@group(0) @binding(20) var normals: texture_2d<f32>;

@fragment
fn geometryFS(vtx: Vertex) -> @location(0) vec4f {
  return vec4f(normalize(vtx.normal), f32(vtx.id));
}

fn cameraDir(pixel: vec2f) -> vec3f {
  let uv = (pixel + frame.screen.zw) / frame.screen.xy;
  let xy = (uv * 2. - 1.) * vec2f(frame.forward.w, -1.) / frame.eye.w;
  return frame.forward.xyz + xy.x * frame.right.xyz + xy.y * frame.up.xyz;
}

// Ten taps with an eight-frame shift cycle. Advancing 33/80 of a turn
// visits every one of the 80 azimuth strata exactly once over that cycle.
// A golden angle would lie close to 3/8, duplicating temporal offsets.
const DISK_TURN = TAU * (33. / 80.);
const DISK_STEP = mat2x2f(cos(DISK_TURN), sin(DISK_TURN), -sin(DISK_TURN), cos(DISK_TURN));

// Directional percentage-closer soft shadows. The light-space separation
// times the sun's angular radius gives a penumbra radius in shadow UVs.
// This affects the first visible surface only. The transport cache and
// secondary rays continue to use the inexpensive central direction.
fn visibleSun(p: vec3f, n: vec3f, pixel: vec2u) -> f32 {
  if (frame.sunY.w == 0.) {
    return sunVisibility(p, n);
  }
  let c = dot(n, frame.sun.xyz);
  if (c <= 0. || all(frame.sunlight.rgb == vec3f(0))) {
    return 0.;
  }
  let q = shadowClip(p);
  if (max(abs(q.x), abs(q.y)) > 1. || abs(q.z - .5) > .5) {
    return c;
  }
  let uv = q.xy * vec2f(.5, -.5) + .5;
  let size = f32(textureDimensions(shadow).x);
  let texel = 1. / size;
  // The orthographic map has the same world-space scale along all
  // three axes. Account for receiver depth at each displaced tap.
  let slope = vec2f(dot(n, frame.sunX.xyz), -dot(n, frame.sunY.xyz)) / max(.03, c);
  let search = .80 * frame.sunY.w * min(.75, q.z);
  var sum = 0.;
  var count = 0.;
  for (var i = 0; i < 5; i++) {
    let corner = vec2f(f32(2 * (i & 1) - 1), f32((i & 2) - 1));
    let at = uv + select(corner * search, vec2f(0), i == 4);
    let cell = clamp(vec2i(at * size), vec2i(0), vec2i(i32(size) - 1));
    let delta = (vec2f(cell) + .5) * texel - uv;
    let gap = q.z + dot(delta, slope) - textureLoad(shadow, cell, 0);
    if (gap > .00002) {
      sum += gap;
      count += 1.;
    }
  }
  let radius = frame.sunY.w * sum / max(1., count);
  let bias = .00002 + texel * (abs(slope.x) + abs(slope.y));
  let depth = q.z - bias;
  let center = textureSampleCompareLevel(shadow, visibility, uv, depth);
  if ((count == 0. && center == 1.) || (count == 5. && center == 0.) || radius < .6 * texel) {
    return c * center;
  }
  let angle = TAU * temporalZ(pixel, u32(frame.post.y), 0x5bb09ca9u);
  var step = vec2f(cos(angle), sin(angle));
  let spread = sqrt(max(0., sq(radius) - .35 * sq(texel)));
  var lit = 0.;
  for (var i = 0; i < 8; i++) {
    let offset = step * (spread * sqrt((f32(i) + .5) * .125));
    lit += textureSampleCompareLevel(shadow, visibility, uv + offset, depth + dot(offset, slope));
    step = DISK_STEP * step;
  }
  return c * lit * .125;
}

// Short-range occlusion restores contact detail below a cache texel.
// It is a display correction to diffuse light only, never a feedback term.
fn contactVisibility(pixel: vec2f, delta: vec3f, n: vec3f, z: f32) -> f32 {
  let radius = .26;
  let span = clamp(radius * .5 * frame.screen.y * frame.eye.w / z, 2., 52.);
  let rotation = TAU * temporalZ(vec2u(pixel), u32(frame.post.y), 0x74a9b41du);
  var direction = vec2f(cos(rotation), sin(rotation));
  var blocked = 0.;
  for (var i = 0u; i < 10u; i++) {
    let r = 1. + span * sq((f32(i) + .5) * .1);
    let at = pixel + direction * r;
    direction = DISK_STEP * direction;
    if (any(at < vec2f(0)) || any(at >= frame.screen.xy)) {
      continue;
    }
    let q = vec2i(at);
    let depth = textureLoad(depthMap, q, 0);
    if (depth == 0.) {
      continue;
    }
    let d = cameraDir(vec2f(q) + .5) * (.035 / depth) - delta;
    let squared = max(1.e-8, dot(d, d));
    let inv = inverseSqrt(squared);
    let dist = squared * inv;
    let cosine = max(0., dot(d, n) * inv - .045);
    blocked += cosine * max(0., 1. - dist / radius);
  }
  return max(.24, 1. - .19 * blocked);
}

// Reuse the exact material and lighting evaluation between the screen
// shader and the queue of pixels requiring reflection rays.
struct LocalLight {
  color: vec3f,
  highlight: vec3f,
  p: vec3f,
  normal: vec3f,
  view: vec3f,
  f0: vec3f,
  rough: f32,
  bias: f32,
  mode: u32,
}

fn localLight(pos: vec4f, depth: f32, ray: vec3f, surface: vec4f) -> LocalLight {
  let id = u32(surface.w);
  let o = objects[id];
  var n = normalize(surface.xyz);
  let delta = ray * (.035 / depth);
  let p = frame.eye.xyz + delta;
  let mode = viewMode(pos.x / frame.screen.x);
  var contact = 1.;
  if (mode != 0u && o.light.w < 1. && any(o.diffuse.rgb > vec3f(0))) {
    contact = contactVisibility(pos.xy, delta, n, .035 / depth);
  }
  let v = -normalize(ray);
  if (o.radius.w == 6. && n.y > .99) {
    // Shallow ripples. Only perturb the reflection, not visibility links.
    let q = p.xz;
    let phase = albedoNoise(q * vec2f(1.2, 2.5)) * 4.;
    let wave = sin(dot(q, vec2f(3.8, 37.)) + phase) + .54 * sin(dot(q, vec2f(5.4, 74.)));
    let small = albedoNoise(q * vec2f(4., 38.)) - .5;
    n = normalize(n + vec3f(.006 * sin(phase + q.x * 17.), 0, .014 * wave + .021 * small));
  }
  let color = baseColor(o, p, n, -v, pixelWidth(.035 / depth));
  let metal = o.light.w;
  let rough = o.diffuse.w;
  var sunCosine = 0.;
  if (mode != 2u) {
    sunCosine = visibleSun(p, n, vec2u(pos.xy));
  }
  var c = diffuseLighting(o, id, p, n, sunCosine, color, mode, contact);
  let f0 = mix(vec3f(.04), color, metal);
  var sunSpecular = vec3f(0);
  if (sunCosine > 0. && rough > .13) {
    sunSpecular = highlight(v, n, sunCosine, rough, f0);
    c += sunSpecular;
  }
  return LocalLight(c, sunSpecular, p, n, v, f0, rough, select(.003, .019, o.y.w > 0.), mode);
}

@fragment
fn shade(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let pixel = vec2i(pos.xy);
  let depth = textureLoad(depthMap, pixel, 0);
  let ray = cameraDir(pos.xy);
  if (depth == 0.) {
    return vec4f(skyColor(normalize(ray)), 1);
  }
  let surface = textureLoad(normals, pixel, 0);
  if (frame.post.z > .5 && frame.display.y != 2. && objects[u32(surface.w)].diffuse.w < .45) {
    let stride = 65535u * 64u;
    let rows = (arrayLength(&jobs.ray) + stride - 1u) / stride;
    enqueue(u32(pixel.x) | (u32(pixel.y) << 16u), rows);
    return vec4f(0, 0, 0, 1);
  }
  return vec4f(localLight(pos, depth, ray, surface).color, 1);
}

@group(0) @binding(25) var polishedOut: texture_storage_2d<rgba16float, write>;

fn mirrorLighting(s: LocalLight, id: u32, depth: f32) -> vec3f {
  let nv = clamp(dot(s.normal, s.view), 0., 1.);
  let fresnel = s.f0 + (1. - s.f0) * pow(1. - nv, 5.);
  let strength = fresnel * (1. - .7 * s.rough);
  let origin = s.p + s.normal * s.bias;
  let ray = reflect(-s.view, s.normal);
  let h = trace(origin, ray);
  var bounced = skyColor(ray);
  if (h.id != NONE) {
    let diameter = reflectedWidth(objects[id], .035 / depth, nv, h.t);
    bounced = reflectedRadiance(origin, ray, h, s.mode, diameter);
  }
  return s.color * (1. - strength) + bounced * strength;
}

fn jobPixel(i: u32) -> vec2i {
  let packed = jobs.ray[i];
  return vec2i(i32(packed & 65535u), i32(packed >> 16u));
}

@compute @workgroup_size(64)
fn polished(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let index = gid.x + gid.y * groups.x * 64u;
  if (index >= atomicLoad(&jobs.count)) {
    return;
  }
  let pixel = jobPixel(index);
  let pos = vec4f(vec2f(pixel) + .5, 0., 1.);
  let surface = textureLoad(normals, pixel, 0);
  let depth = textureLoad(depthMap, pixel, 0);
  let s = localLight(pos, depth, cameraDir(pos.xy), surface);
  textureStore(polishedOut, pixel, vec4f(mirrorLighting(s, u32(surface.w), depth), 1));
}
