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
// Low 16 bits are U. The next 15 are V, or zero to identify a sky direction.
// The high bit marks a single specular detour. Zero denotes a blocked path.
fn endpoint(origin: vec3f, ray: vec3f, atlas: vec2f) -> u32 {
  var d = ray;
  var hit = trace(origin, d);
  var p = origin + d * hit.t;
  var flag = 0u;
  if (hit.id != NONE && objects[hit.id].light.w > .95) {
    let n = hitNormal(objects[hit.id], p);
    let start = p + n * EPS;
    d = reflect(d, n);
    hit = trace(start, d);
    p = start + d * hit.t;
    flag = 0x80000000u;
  }
  if (hit.id == NONE) {
    return flag | (1u + u32((d.y * .5 + .5) * 65534.));
  }
  let at = project(objects[hit.id], hit.id, p);
  if (!at.valid) {
    return 0u;
  }
  let uv = at.xy / atlas;
  return flag | pack2x16unorm(uv * vec2f(1., .5));
}

@compute @workgroup_size(64)
fn buildLinks(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= arrayLength(&tiles) * 16u) {
    return;
  }
  let a = address(i);
  let s = surfaceAt(objects[a.id], a.face, a.uv);
  let seed = vec2f(hash(i), hash(i ^ 0x949097b1u));
  let batch = u32(frame.solve.x);
  var rays = vec4u(0);
  for (var j = 0u; j < 4u; j++) {
    // A per-texel Cranley-Patterson rotation of a progressive R2 sequence.
    let u = fract(seed + vec2f(.754877666, .569840296) * (f32(batch * 4u + j) + frame.settings.z));
    rays[j] = endpoint(s.p + s.n * EPS, cosineRay(s.n, u), vec2f(textureDimensions(outgoing)));
  }
  links[batch * arrayLength(&tiles) * 16u + i] = rays;
}

fn reflectance(o: ObjectData) -> vec3f {
  return o.diffuse.rgb * (1. - o.light.w);
}

// Lighting edits only rebuild the source term. Seed the read atlas with
// current direct lighting so even the first solve contains one full bounce.
@compute @workgroup_size(64)
fn inject(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= arrayLength(&tiles) * 16u) {
    return;
  }
  let a = address(gid.x);
  let o = objects[a.id];
  let s = surfaceAt(o, a.face, a.uv);
  let lit = frame.sunlight.rgb * sunVisibility(s.p, s.n);
  let direct = o.light.rgb * frame.sky.w + reflectance(o) * lit;
  let prior = textureLoad(indirectMap, a.xy, 0).rgb * frame.settings.y;
  textureStore(directOut, a.xy, vec4f(direct, 1));
  textureStore(outgoingOut, a.xy, vec4f(direct + prior * reflectance(o), 1));
}

fn gather(link: u32) -> vec3f {
  if (link == 0u) {
    return vec3f(0);
  }
  let weight = select(1., .86, (link & 0x80000000u) != 0u);
  let packed = link & 0x7fffffffu;
  if (packed < 65536u) {
    return environment(f32(packed - 1u) / 32767. - 1.) * weight;
  }
  let uv = unpack2x16unorm(packed) * vec2f(1, 2);
  return textureSampleLevel(outgoing, linearFilter, uv, 0).rgb * weight;
}

// Jacobi feedback in linear radiance. Cosine-weighted directions absorb
// cos(theta)/pi, so the mean estimates incoming irradiance divided by pi.
@compute @workgroup_size(64)
fn bounce(@builtin(global_invocation_id) gid: vec3u) {
  let count = arrayLength(&tiles) * 16u;
  let i = gid.x;
  if (i >= count) {
    return;
  }
  let a = address(i);
  let activeCount = u32(frame.solve.z);
  let batches = min(activeCount, 4u);
  var sum = vec3f(0);
  for (var k = 0u; k < batches; k++) {
    let batch = (u32(frame.solve.w) * 4u + k) % activeCount;
    let samples = links[batch * count + i];
    for (var j = 0u; j < 4u; j++) {
      sum += gather(samples[j]);
    }
  }
  let old = textureLoad(indirectMap, a.xy, 0).rgb;
  let estimate = sum / (4. * f32(batches));
  let light = mix(estimate, old, frame.settings.x);
  let direct = textureLoad(directMap, a.xy, 0).rgb;
  textureStore(indirectOut, a.xy, vec4f(light, 1));
  textureStore(outgoingOut, a.xy, vec4f(direct + reflectance(objects[a.id]) * light, 1));
}

// Smooth incident light before applying material detail. Never feed this
// display filter back into the transport iteration.
@compute @workgroup_size(64)
fn filterCards(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= arrayLength(&tiles) * 16u) {
    return;
  }
  let a = address(gid.x);
  let rect = vec4i(cards[a.id * 6u + a.face]);
  let p = vec2i(a.xy);
  var sum = vec3f(0);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let tap = clamp(p + vec2i(x, y), rect.xy, rect.xy + rect.zw - 1);
      let w = select(1., 2., x == 0) * select(1., 2., y == 0);
      sum += textureLoad(indirectMap, tap, 0).rgb * w;
    }
  }
  textureStore(filteredOut, p, vec4f(sum / 16., 1));
}
