// Each workgroup takes four consecutive 4x4 tiles. The atlas has a separate
// rectangle for every face so all filter taps stay on the same surface.
struct Address {
  id: u32,
  face: u32,
  xy: vec2u,
  uv: vec2f,
}

fn address(i: u32) -> Address {
  let tile = tiles[i >> 4u];
  let card = cards[tile.x * 6u + tile.y];
  let pos = tile.zw + vec2u(i & 3u, (i >> 2u) & 3u);
  let uv = 2. * (vec2f(pos) + .5) / vec2f(card.zw) - 1.;
  return Address(tile.x, tile.y, card.xy + pos, uv);
}

fn cosineRay(n: vec3f, u: vec2f) -> vec3f {
  let t = normalize(cross(select(vec3f(0, 1, 0), vec3f(1, 0, 0), abs(n.y) > .95), n));
  let a = u.x * TAU;
  return n * sqrt(1. - u.y) + sqrt(u.y) * (t * cos(a) + cross(n, t) * sin(a));
}

// Each 32-bit entry stores one endpoint, independent of light and camera.
// Two 15-bit coordinates leave one bit for a mirror detour and one bit
// for a path which can interact with the moving assembly.
const MOVABLE = 0x00008000u;
const MIRRORED = 0x80000000u;
const COORDS = 0x7fff7fffu;

fn touchesSweep(origin: vec3f, ray: vec3f, t: f32) -> bool {
  let hitBox = interval(origin, reciprocal(ray), frame.sweepLo.xyz, frame.sweepHi.xyz);
  let lo = max(0., hitBox.x);
  let hi = min(t, hitBox.y);
  if (lo > hi) {
    return false;
  }
  let radius = frame.sweepLo.w;
  let p = origin - frame.pivot.xyz;
  if (radius < 0.) {
    // Closest approach to the rotation axis inside the clipped interval.
    let b = dot(p.xz, ray.xz);
    let u = clamp(-b / max(dot(ray.xz, ray.xz), 1e-20), lo, hi);
    let d = p.xz + ray.xz * u;
    return dot(d, d) <= sq(radius);
  }
  if (radius > 0.) {
    // Minimum distance between the ray segment and the line traced by
    // the sphere center. Their midpoint comes from the padded box.
    let v = frame.sweepHi.xyz + frame.sweepLo.xyz - 2. * frame.pivot.xyz;
    let a = dot(ray, ray);
    let b = dot(ray, v);
    let c = dot(v, v);
    let d = dot(ray, p);
    let e = dot(v, p);
    let det = a * c - b * b;
    if (det <= 1e-5 * c) {
      return true;
    }
    let s = clamp((a * e - b * d) / det, 0., 1.);
    let u = clamp((b * s - d) / a, lo, hi);
    let diff = p + u * ray - clamp((e + b * u) / c, 0., 1.) * v;
    return dot(diff, diff) <= sq(radius);
  }
  return true;
}

fn endpoint(tile: u32, origin: vec3f, ray: vec3f, cosine: f32) -> u32 {
  var d = ray;
  var hit = trace(origin, d);
  var p = origin + d * hit.t;
  var flag = select(0u, MOVABLE, frame.pivot.w >= 0. && touchesSweep(origin, d, hit.t));
  if (hit.id != NONE && objects[hit.id].light.w > .95) {
    let n = hitNormal(objects[hit.id], p);
    let start = p + n * EPS;
    d = reflect(d, n);
    hit = trace(start, d);
    p = start + d * hit.t;
    flag |= MIRRORED;
    if (frame.pivot.w >= 0. && touchesSweep(start, d, hit.t)) {
      flag |= MOVABLE;
    }
  }
  if (hit.id == NONE) {
    return flag | (1u + u32(clamp(d.y * .5 + .5, 0., 1.) * 32766.));
  }
  let atlas = vec2f(textureDimensions(outgoing));
  let at = project(objects[hit.id], hit.id, p, atlas);
  if (!at.valid) {
    return flag;
  }
  let o = objects[hit.id];
  if (PANEL_SAMPLING && cosine >= 0. && o.y.w < 0. && (flag & MIRRORED) == 0u) {
    let axis = panels[u32(-o.y.w) - 1u].y;
    if (faceAxis(o, localPoint(o, p)) == axis) {
      return flag | encodePanel(tile, o, axis, d, cosine, hit.t);
    }
  }
  return flag | pack2x16unorm(at.xy * .5 / atlas);
}

// The filter-adapted mask stores two 2D shifts per word. A common random
// offset per card and 32x32 block preserves the optimized local differences
// while avoiding an exactly repeating pattern over large walls.
@group(0) @binding(24) var<storage, read> rotations: array<u32>;

fn rotationAt(a: Address) -> vec2f {
  let uv = a.xy & vec2u(31u);
  let packed = rotations[uv.y * 16u + (uv.x >> 1u)] >> (16u * (uv.x & 1u));
  let shift = vec2f(vec2u(packed, packed >> 8u) & vec2u(255u)) * (1. / 256.);
  let block = (a.xy.x >> 5u) + 1024u * (a.xy.y >> 5u) + (6u * a.id + a.face) * 0x9e3779b9u;
  return fract(shift + vec2f(hash(block ^ 0x72ac0d4fu), hash(block ^ 0x949097b1u)));
}

fn makeLink(pixel: vec2u, tile: u32, s: Surface, id: u32, seed: vec2f, sampleIndex: u32) -> u32 {
  let step = vec2f(.754877666, .569840296);
  let origin = s.p + s.n * EPS;
  var k = sampleIndex;
  // Keep the three cosine rays on a contiguous R2 sequence.
  // The fourth ray separately stratifies panel choice and position.
  if (PANEL_SAMPLING && frame.sweepHi.w > 0.) {
    let batch = sampleIndex >> 2u;
    if ((sampleIndex & 3u) == 3u) {
      let u = temporalPoint(pixel, batch);
      let choice = fract(temporalZ(pixel, 0u, 0xab1271fdu) + .618033989 * f32(batch));
      return panelLink(tile, origin, s.n, id, u, choice);
    }
    k -= batch;
  }
  // A per-texel Cranley-Patterson rotation of a progressive R2 sequence.
  let u = fract(seed + step * f32(k));
  let ray = cosineRay(s.n, u);
  return endpoint(tile, origin, ray, max(0., dot(s.n, ray)));
}

@compute @workgroup_size(64)
fn buildLinks(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&tiles) * 16u) {
    return;
  }
  let a = address(i);
  // Ideal conductors never reflect a diffuse component. Their cards keep
  // the zero-initialized links and any emission still enters through inject.
  if (objects[a.id].light.w == 1.) {
    return;
  }
  let s = surfaceAt(objects[a.id], a.face, a.uv);
  let seed = rotationAt(a);
  let batch = u32(frame.solve.x);
  let base = (batch * arrayLength(&tiles) * 16u + i) * 4u;
  for (var j = 0u; j < 4u; j++) {
    links[base + j] = makeLink(a.xy, i >> 4u, s, a.id, seed, batch * 4u + j);
  }
}

// A light change never needs new visibility. After a pose change collect
// only path segments that could have crossed the swept volume. The count
// also drives an indirect dispatch, with no CPU readback or empty groups.
struct Jobs {
  count: atomic<u32>,
  ray: array<u32>,
}

@group(0) @binding(21) var<storage, read_write> jobs: Jobs;
@group(0) @binding(22) var<storage, read_write> workgroups: atomic<u32>;

// Separate queues share the same packing and indirect dispatch protocol.
fn enqueue(i: u32, rows: u32) {
  let offset = atomicAdd(&jobs.count, 1u);
  jobs.ray[offset] = i;
  if (offset % (64u * rows) == 0u) {
    atomicAdd(&workgroups, 1u);
  }
}

@compute @workgroup_size(64)
fn collect(@builtin(global_invocation_id) gid: vec3u) {
  let stride = arrayLength(&jobs.ray);
  let i = gid.x;
  if (i >= stride) {
    return;
  }
  let link = links[u32(frame.solve.x) * stride + i];
  if ((link & MOVABLE) == 0u) {
    return;
  }
  enqueue(i, 1u);
}

@compute @workgroup_size(64)
fn repair(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= atomicLoad(&jobs.count)) {
    return;
  }
  let index = jobs.ray[gid.x];
  let i = index >> 2u;
  let a = address(i);
  let s = surfaceAt(objects[a.id], a.face, a.uv);
  let seed = rotationAt(a);
  let batch = u32(frame.solve.x);
  let link = makeLink(a.xy, i >> 4u, s, a.id, seed, batch * 4u + (index & 3u));
  links[batch * arrayLength(&jobs.ray) + index] = link | MOVABLE;
}

fn reflectance(o: ObjectData) -> vec3f {
  return o.diffuse.rgb * (1. - o.light.w);
}

// Lighting edits only rebuild the source term. Seed the read atlas with
// current direct lighting so even the first solve contains one full bounce.
fn sourceAt(a: Address) -> vec4f {
  let o = objects[a.id];
  let s = surfaceAt(o, a.face, a.uv);
  let lit = frame.sunlight.rgb * sunVisibility(s.p, s.n);
  let direct = o.light.rgb * frame.sky.w + reflectance(o) * lit;
  let prior = textureLoad(indirectMap, a.xy, 0).rgb * frame.settings.y;
  textureStore(directOut, a.xy, vec4f(direct, 1));
  let current = vec4f(direct + prior * reflectance(o), 1);
  textureStore(outgoingOut, a.xy, current);
  return current;
}

@compute @workgroup_size(64)
fn inject(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x < arrayLength(&tiles) * 16u) {
    _ = sourceAt(address(gid.x));
  }
}

// Only light changed. The opposite ping-pong slot still holds the exact
// input of the preceding gather. Subtract it here, once per texel, so
// every hit fetches a single signed RGB value even with bilinear sampling.
@compute @workgroup_size(64)
fn injectChange(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= arrayLength(&tiles) * 16u) { return; }
  let a = address(gid.x);
  let current = sourceAt(a);
  let previous = textureLoad(outgoing, a.xy, 0);
  // Scale the input and the corresponding estimate by the same gain.
  // For a moving sun the gain is one.
  let control = -frame.post.w * frame.settings.y;
  textureStore(filteredOut, a.xy, vec4f(current.rgb - control * previous.rgb, 1));
}

fn gather(link: u32) -> vec3f {
  let packed = link & COORDS;
  if (packed == 0u) {
    return vec3f(0);
  }
  let weight = select(1., .86, (link & MIRRORED) != 0u);
  if (packed < 65536u) {
    // Control updates require an unchanged sky. A miss has the same
    // radiance in both gathers, leaving (1 - control * gain) of it.
    // This residual can be negative when the panels brighten.
    let residual = 1. + min(0., frame.post.w) * frame.settings.y;
    return environment(f32(packed - 1u) / 16383. - 1.) * (weight * residual);
  }
  let uv = unpack2x16unorm(packed) * 2.;
  return textureSampleLevel(outgoing, linearFilter, uv, 0).rgb * weight;
}

// The bounce pass consumes the same four words together. A read-only
// view of the link buffer keeps the writes in repair scalar and independent.
@group(0) @binding(29) var<storage, read> readLinks: array<vec4u>;

// Only the current batch has repaired paths. Pool the stable directions
// across a fixed group, giving their mean exactly the number of stable
// slots in the current batch. Over one cycle each direction contributes
// once, even when the fraction of moving paths varies from batch to batch.
fn gatherMoving(i: u32, count: u32) -> vec3f {
  let current = u32(frame.solve.x);
  // A moving receiver has no stable paths. Its four repaired links
  // are the only valid samples for the new pose.
  if (inMotion(f32(tiles[i >> 4u].x))) {
    let batch = readLinks[current * count + i];
    var sum = vec3f(0);
    for (var j = 0u; j < 4u; j++) {
      sum += gatherLink(batch[j]);
    }
    return sum * .25;
  }
  let pool = u32(frame.post.w);
  let first = current / pool * pool;
  let end = min(first + pool, u32(frame.solve.y));
  var fixedSum = vec3f(0);
  var fixedCount = 0u;
  var freshSum = vec3f(0);
  var freshCount = 0u;
  for (var batch = first; batch < end; batch++) {
    let packedBatch = readLinks[batch * count + i];
    for (var j = 0u; j < 4u; j++) {
      let link = packedBatch[j];
      let live = (link & MOVABLE) != 0u;
      if (live && batch != current) {
        continue;
      }
      // Share one lookup between the two sums so neighboring lanes
      // can take it together even when their motion flags differ.
      let value = gatherLink(link);
      if (live) {
        freshSum += value;
        freshCount++;
      } else {
        fixedSum += value;
        fixedCount++;
      }
    }
  }
  let fixedMean = fixedSum / f32(max(1u, fixedCount));
  return (freshSum + f32(4u - freshCount) * fixedMean) * .25;
}

fn gatherActive(i: u32, count: u32) -> vec4f {
  // Cuts and unblended measurements can skip the adaptive motion pass.
  if (frame.post.w > .5) {
    return vec4f(gatherMoving(i, count), -1.);
  }
  let activeCount = u32(frame.solve.z);
  if (frame.center.w > .5) {
    var total = vec3f(0);
    var prefix = vec3f(0);
    let split = activeCount / 2u;
    for (var b = 0u; b < activeCount; b++) {
      let packedBatch = readLinks[b * count + i];
      for (var j = 0u; j < 4u; j++) {
        total += gatherLink(packedBatch[j]);
      }
      if (b + 1u == split) {
        prefix = total;
      }
    }
    // The prefix and suffix see the same outgoing field. Estimate noise
    // from their disagreement without extra rays or reordered additions.
    // For m and n-m batches, the scale on |meanA-meanB|^2 is m(n-m)/n^2.
    // A progressive sequence correlates the halves, so this is a guide.
    let mean = total / (4. * f32(activeCount));
    let d = prefix / (4. * f32(max(1u, split))) - mean;
    let v = dot(d, d) * f32(split) / f32(activeCount - split);
    return vec4f(mean, select(-1., v, split > 0u));
  }
  let span = select(4u, u32(frame.solve.x), frame.post.w < 0.);
  let batches = min(activeCount, span);
  var sum = vec3f(0);
  for (var k = 0u; k < batches; k++) {
    let ordinal = (u32(frame.solve.w) * span + k) % activeCount;
    let batch = (u32(frame.settings.z) + ordinal) % u32(frame.solve.y);
    let packedBatch = readLinks[batch * count + i];
    for (var j = 0u; j < 4u; j++) {
      sum += gatherLink(packedBatch[j]);
    }
  }
  return vec4f(sum / (4. * f32(batches)), -1.);
}

// A second view of the repair queue after all its jobs have completed.
// Four scalar members keep the alignment at four bytes so the first
// entry follows the count exactly. A vec4f here would add 12 bytes.
struct MotionDelta {
  r: f32,
  g: f32,
  b: f32,
  energy: f32,
}

struct MotionScratch {
  count: u32,
  changes: array<MotionDelta>,
}

@group(0) @binding(31) var<storage, read_write> scratch: MotionScratch;

fn changeAt(i: u32) -> vec4f {
  let d = scratch.changes[i];
  return vec4f(d.r, d.g, d.b, d.energy);
}

@compute @workgroup_size(64)
fn motionEstimate(@builtin(global_invocation_id) gid: vec3u) {
  let count = arrayLength(&tiles) * 16u;
  let i = gid.x;
  if (i >= count) { return; }
  let a = address(i);
  let old = textureLoad(indirectMap, a.xy, 0).rgb * frame.settings.y;
  let factor = select(1., 4. / 3., frame.sweepHi.w > 0.);
  let delta = gatherMoving(i, count) * factor - old;
  scratch.changes[i] = MotionDelta(delta.r, delta.g, delta.b, dot(delta, delta));
}

// Independent sampling error tends to cancel across a 4x4 surface tile,
// while a moving shadow often changes many estimates together. Share
// only the confidence. A texel always blends its own light.
fn historyWeight(i: u32, delta: vec4f) -> f32 {
  let tile = i & ~15u;
  var sum = vec4f(0);
  for (var j = 0u; j < 16u; j++) {
    sum += changeAt(tile + j);
  }
  // Squared length of the mean divided by mean squared length. One
  // firefly gives 1/16. Sixteen identical nonzero changes give one.
  let agreement = dot(sum.rgb, sum.rgb) / max(1e-10, 16. * sum.w);
  // Project the tile mean onto this texel's change. A disagreement
  // keeps its normal blend. A large outlier receives only a small boost.
  let alignment = clamp(dot(sum.rgb, delta.rgb) / max(1e-10, 16. * delta.w), 0., 1.);
  return mix(frame.settings.x, .05, alignment * smoothstep(.08, .42, agreement));
}

// Some drivers truncate storage texture writes toward zero. Reusing a
// truncated RGB estimate hundreds of times can make a steady light fade.
// Round explicitly to the nearest binary16, with ties to an even mantissa.
fn roundFeedback(light: vec3f) -> vec3f {
  let v = min(light, vec3f(65504.));
  let bits = bitcast<vec3u>(v);
  // Keep 10 of the 23 fraction bits. At a tie only an odd value rounds up.
  let odd = (bits >> vec3u(13)) & vec3u(1);
  let nearest = bitcast<vec3f>((bits + vec3u(0xfff) + odd) & vec3u(0xffffe000));
  // Subnormal binary16 values have constant spacing, independent of exponent.
  return select(nearest, round(v * 0x1p24) * 0x1p-24, v < vec3f(0x1p-14));
}

fn storeLight(a: Address, history: vec4f, old: vec3f, light: vec3f, retained: f32, variance: f32) {
  let direct = textureLoad(directMap, a.xy, 0).rgb;
  // A complete sweep initializes variance from the two disjoint groups.
  // During edits, propagate it using the squared change of the blended
  // estimate. A negative alpha still means the cache has no reliable prior.
  var noise = clamp(variance, -1., 65504.);
  if (noise < 0. && history.w >= 0. && retained > 0.) {
    let update = light - old;
    noise = min(65504., retained * history.w * sq(frame.settings.y) + .5 * dot(update, update));
  }
  var feedback = light;
  if (frame.post.w < 0.) {
    feedback = roundFeedback(light);
  }
  textureStore(indirectOut, a.xy, vec4f(feedback, noise));
  textureStore(outgoingOut, a.xy, vec4f(direct + reflectance(objects[a.id]) * light, 1));
}

@compute @workgroup_size(64)
fn motionUpdate(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&tiles) * 16u) { return; }
  let a = address(i);
  let history = textureLoad(indirectMap, a.xy, 0);
  let old = history.rgb * frame.settings.y;
  let delta = changeAt(i);
  let weight = historyWeight(i, delta);
  let light = max(vec3f(0.), old + (1. - weight) * delta.rgb);
  storeLight(a, history, old, light, weight, -1.);
}

// Jacobi feedback in linear radiance. Cosine-weighted directions absorb
// cos(theta)/pi, so the mean estimates incoming irradiance divided by pi.
@compute @workgroup_size(64)
fn bounce(@builtin(global_invocation_id) gid: vec3u) {
  let count = arrayLength(&tiles) * 16u;
  let i = gid.x;
  if (i >= count) { return; }
  let a = address(i);
  let history = textureLoad(indirectMap, a.xy, 0);
  let old = history.rgb * frame.settings.y;
  let estimate = gatherActive(i, count);
  let factor = select(1., 4. / 3., frame.sweepHi.w > 0.);
  let weight = frame.settings.x;
  // A control update gathers G(current - c * previous). Restore c times
  // the old light before blending. Signed residuals can undershoot near
  // a moving shadow, so constrain the reconstructed radiance to be nonnegative.
  let reuse = -min(0., frame.post.w) * (1. - weight);
  let light = max(vec3f(0.), mix(estimate.rgb * factor, old, weight) + old * reuse);
  storeLight(a, history, old, light, weight + reuse, estimate.w * factor * factor);
}
