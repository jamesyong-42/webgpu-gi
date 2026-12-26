@group(0) @binding(16) var image: texture_2d<f32>;
@group(0) @binding(17) var previous: texture_2d<f32>;
@group(0) @binding(18) var depthMap: texture_depth_2d;
@group(0) @binding(19) var glow: texture_2d<f32>;
@group(0) @binding(23) var priorDepth: texture_depth_2d;

@vertex
fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2. - 1., 0, 1);
}

fn primary(uv: vec2f) -> vec3f {
  let q = (uv * 2. - 1.) * vec2f(frame.forward.w, -1.);
  return normalize(frame.forward.xyz * frame.eye.w + q.x * frame.right.xyz + q.y * frame.up.xyz);
}

// Extract above-white HDR energy into a quarter-resolution target.
@fragment
fn bright(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / ceil(frame.screen.xy * .25);
  var c = vec3f(0);
  for (var i = 0u; i < 4u; i++) {
    let offset = vec2f(f32(i % 2u), f32(i / 2u)) * 2. - 1.;
    c += textureSampleLevel(image, linearFilter, uv + offset / frame.screen.xy, 0).rgb;
  }
  c *= .25;
  let y = max(c.r, max(c.g, c.b));
  return vec4f(min(c * max(0., y - .85) / max(.0001, y), vec3f(6)), 1);
}

fn blur(pos: vec2f, axis: vec2f) -> vec4f {
  let step = 1. / vec2f(textureDimensions(glow));
  let uv = pos * step;
  var c = textureSampleLevel(glow, linearFilter, uv, 0).rgb * .2;
  for (var i = 0; i < 3; i++) {
    let offset = axis * (1.5 + 2. * f32(i)) * step;
    let w = array<f32, 3>(.22, .13, .05)[i];
    c +=
      w * (textureSampleLevel(glow, linearFilter, uv + offset, 0).rgb + textureSampleLevel(
        glow,
        linearFilter,
        uv - offset,
        0,
      ).rgb);
  }
  return vec4f(c, 1);
}

@fragment
fn blurX(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return blur(p.xy, vec2f(1, 0));
}

@fragment
fn blurY(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return blur(p.xy, vec2f(0, 1));
}

// Single scattering along the view ray, bounded by the depth buffer.
fn atmosphere(c: vec3f, p: vec2f, ray: vec3f) -> vec3f {
  let depth = textureLoad(depthMap, vec2i(p), 0);
  let dist = .035 / max(.0001, depth) / dot(ray, frame.forward.xyz);
  let lengthRay = min(18., dist);
  let start = hash(u32(p.x) + u32(p.y) * 907u + u32(frame.post.y) * 97979u);
  let count = 12u;
  var vis = 0.;
  for (var k = 0u; k < count; k++) {
    let t = (f32(k) + start) * lengthRay / f32(count);
    vis += shadowAt(frame.eye.xyz + ray * t);
  }
  let scattering = 1. - exp(-lengthRay * frame.settings.w);
  let phase = .22 + .5 * pow(max(0., dot(ray, frame.sun.xyz)), 4.);
  let light = environment(.5) * .36 + phase * frame.sunlight.rgb * vis / f32(count);
  return mix(c, light, scattering);
}

// Filmic shoulder with a soft highlight desaturation.
fn tonemap(x: vec3f) -> vec3f {
  let c = max(vec3f(0), x);
  let curve = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14);
  let mx = max(c.r, max(c.g, c.b));
  return
    clamp(
      mix(curve, vec3f(max(curve.r, max(curve.g, curve.b))), .35 * smoothstep(2., 10., mx)),
      vec3f(0),
      vec3f(1),
    );
}

// Project the visible world point into the last camera. Color lives on the
// pixel grid, while depth was sampled at the previous frame's jitter offset.
// Reject each tap independently at disocclusions or at the comparison split.
fn reproject(p: vec2f, color: vec3f, exposure: f32) -> vec3f {
  let coord = vec2i(p);
  let depth = textureLoad(depthMap, coord, 0);
  if (depth == 0.) {
    return color;
  }
  let world = frame.eye.xyz + cameraDir(p) * (.035 / depth);
  let delta = world - frame.priorEye.xyz;
  let z = dot(frame.priorForward.xyz, delta);
  if (z <= .035) {
    return color;
  }
  let projection =
    vec2f(
      dot(frame.priorRight.xyz, delta) / frame.priorForward.w,
      -dot(frame.priorUp.xyz, delta),
    ) * (frame.priorEye.w / z);
  let grid = (.5 + projection * .5) * frame.screen.xy - frame.screen.zw - .5;
  let base = vec2i(floor(grid));
  let frac = fract(grid);
  let surface = textureLoad(normals, coord, 0);
  let jitter = vec2f(frame.priorRight.w, frame.priorUp.w);
  var sum = vec3f(0);
  var weight = 0.;
  for (var i = 0; i < 4; i++) {
    let offset = vec2i(i & 1, i >> 1);
    let q = base + offset;
    if (any(q < vec2i(0)) || any(q >= vec2i(frame.screen.xy))) {
      continue;
    }
    if (viewMode((f32(q.x) + .5) / frame.screen.x) != viewMode(p.x / frame.screen.x)) {
      continue;
    }
    let dz = textureLoad(priorDepth, q, 0);
    if (dz == 0. || abs(dz * z - .035) > .035 * .08) {
      continue;
    }
    let uv = (vec2f(q) + .5 + jitter) / frame.screen.xy;
    let xy = (2. * uv - 1.) * vec2f(frame.priorForward.w, -1.) / frame.priorEye.w;
    let ray = frame.priorForward.xyz + xy.x * frame.priorRight.xyz + xy.y * frame.priorUp.xyz;
    let displacement = ray * (.035 / dz) - delta;
    if (abs(dot(surface.xyz, displacement)) > max(.002, .001 * z)) {
      continue;
    }
    let w = select(1. - frac, frac, offset == vec2i(1));
    sum += textureLoad(previous, q, 0).rgb * (w.x * w.y);
    weight += w.x * w.y;
  }
  if (weight < .01) {
    return color;
  }
  // Limit stale highlights to the current cross neighborhood. Use a shorter
  // history on polished surfaces because reflections move with the view.
  var lo = color;
  var hi = color;
  for (var i = 0; i < 4; i++) {
    let q = coord + array<vec2i, 4>(vec2i(1, 0), vec2i(0, 1), vec2i(-1, 0), vec2i(0, -1))[i];
    let value =
      tonemap(textureLoad(image, clamp(q, vec2i(0), vec2i(frame.screen.xy) - 1), 0).rgb * exposure);
    lo = min(lo, value);
    hi = max(hi, value);
  }
  let old = clamp(pow(sum / weight, vec3f(2.2)), lo - .025, hi + .025);
  let confidence = select(.72, .25, objects[u32(surface.w)].diffuse.w < .45);
  return mix(color, old, weight * confidence);
}

@fragment
fn present(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / frame.screen.xy;
  var c = textureLoad(image, vec2i(p.xy), 0).rgb;
  if (frame.settings.w > 0. && frame.display.y != 2.) {
    c = atmosphere(c, p.xy, primary(uv));
  }
  if (frame.post.x > 0.) {
    c += frame.post.x * textureSampleLevel(glow, linearFilter, uv, 0).rgb;
  }
  let exposure = frame.display.x * (1. - .44 * dot(uv - .5, uv - .5));
  var color = tonemap(c * exposure);
  if (frame.priorEye.w > 0.) {
    color = reproject(p.xy, color, exposure);
  } else if (frame.display.w > 0.) {
    let old = textureLoad(previous, vec2i(p.xy), 0).rgb;
    color = mix(color, pow(old, vec3f(2.2)), frame.display.w);
  }
  let dither = (hash(u32(p.x) + u32(p.y) * 2077u) - .5) / 255.;
  return vec4f(pow(color, vec3f(1. / 2.2)) + dither, 1);
}
