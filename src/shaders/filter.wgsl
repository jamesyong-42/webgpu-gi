@group(0) @binding(28) var<storage, read> barriers: array<u32>;

// On a cut omit disconnected neighbors, even when the lighting is noisy.
// With a noise estimate, attenuate taps across a resolved radiance edge.
fn neighborhood(p: vec2i, lo: vec2i, hi: vec2i, mask: u32, pilot: vec4f) -> vec4f {
  let adaptive = pilot.w >= 0.;
  var center = vec4f(0);
  if (adaptive) {
    center = textureLoad(indirectMap, p, 0);
  }
  var sum = vec4f(0);
  var total = 0.;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let tap = clamp(p + vec2i(x, y), lo, hi);
      let d = tap - p;
      if ((mask & (1u << u32(14 + d.x + 3 * d.y))) != 0u) {
        continue;
      }
      var w = select(1., 2., x == 0) * select(1., 2., y == 0);
      let value = textureLoad(indirectMap, tap, 0);
      if (adaptive) {
        let delta = value.rgb - center.rgb;
        // Give most of the confidence estimate to the neighborhood.
        // An unusually quiet pair should not harden a noisy patch.
        let noise = 12. * pilot.w + 2. * (value.w + center.w);
        let floorValue = .00016 * dot(pilot.rgb, pilot.rgb);
        let contrast = dot(delta, delta) / max(1e-10, noise + floorValue);
        w /= 1. + sq(contrast);
      }
      sum += value * w;
      total += w;
    }
  }
  return sum / total;
}

// On an open surface four bilinear taps implement the 3x3 binomial
// filter. The filtered atlas never feeds the lighting solve.
@compute @workgroup_size(64)
fn filterCards(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= arrayLength(&tiles) * 16u) {
    return;
  }
  let a = address(gid.x);
  let rect = vec4i(cards[a.id * 6u + a.face]);
  let p = vec2i(a.xy);
  let hi = rect.xy + rect.zw - 1;
  let atlas = textureDimensions(indirectMap);
  let mask = barriers[a.xy.y * atlas.x + a.xy.x];
  var sum = vec4f(0);
  if (mask == 0u) {
    let low = vec2f(rect.xy) + .5001;
    let high = vec2f(hi) + .4999;
    for (var i = 0; i < 4; i++) {
      let at = vec2f(p + vec2i(i & 1, i >> 1));
      let uv = clamp(at, low, high) / vec2f(atlas);
      sum += textureSampleLevel(indirectMap, linearFilter, uv, 0);
    }
    sum *= .25;
  } else {
    sum = neighborhood(p, rect.xy, hi, mask, vec4f(-1));
  }
  if (sum.w >= 0.) {
    // During edits, keep the fast result if smoothing changes the center
    // by less than the estimated noise. Always refine a complete sweep.
    let delta = textureLoad(indirectMap, p, 0).rgb - sum.rgb;
    if (frame.center.w > .5 || dot(delta, delta) > .55 * sum.w) {
      sum = neighborhood(p, rect.xy, hi, mask, sum);
    }
  }
  textureStore(filteredOut, p, vec4f(sum.rgb, f32(mask & 1023u)));
}

// Each edge stores one of 31 locations. Snap interpolation to the
// corresponding side of a blocker, retaining the other axis where possible.
fn cutWeight(x: f32, a: u32, b: u32, t: f32) -> f32 {
  if ((a | b) == 0u) {
    return x;
  }
  let code = mix(f32(select(a, b, a == 0u)), f32(select(b, a, b == 0u)), t);
  return select(0., 1., x * 30. >= code - 1.);
}

fn sampleCard(xy: vec2f, size: vec2f) -> vec3f {
  let sample = textureSampleLevel(indirectMap, linearFilter, xy / size, 0);
  if (sample.a == 0.) {
    return sample.rgb;
  }
  let p = vec2i(floor(xy - .5));
  let f = fract(xy - .5);
  let a = textureLoad(indirectMap, p, 0);
  let b = textureLoad(indirectMap, p + vec2i(1, 0), 0);
  let c = textureLoad(indirectMap, p + vec2i(0, 1), 0);
  let d = textureLoad(indirectMap, p + vec2i(1, 1), 0);
  let x = cutWeight(f.x, u32(a.w) & 31u, u32(c.w) & 31u, f.y);
  let y = cutWeight(f.y, u32(a.w) >> 5u, u32(b.w) >> 5u, f.x);
  return mix(mix(a.rgb, b.rgb, x), mix(c.rgb, d.rgb, x), y);
}
