// Test-only, fixed-budget transport. The geometric query, packing, source
// atlas and material model match the gallery. The directions and the order
// of accumulation are independent of its progressive sampling algorithm.
// x starts a block of 16 directions, y offsets the chunk of receivers.
// Each buffer holds every direction for its own contiguous set of texels.
@group(0) @binding(30) var<uniform> referenceBlock: vec4u;

@compute @workgroup_size(64)
fn referenceTrace(@builtin(global_invocation_id) gid: vec3u) {
  let i = referenceBlock.y + gid.x;
  let count = referenceBlock.z;
  if (gid.x >= count) { return; }
  let a = address(i);
  let s = surfaceAt(objects[a.id], a.face, a.uv);
  let k = gid.y + referenceBlock.x;
  let samples = arrayLength(&links) / count;
  // A Cranley-Patterson rotated Hammersley point set. All directions
  // are traced once and held fixed through the full Jacobi iteration.
  let rotate = vec2f(hash(i ^ 0x93b47a11u), hash(i ^ 0xa3f51761u));
  let square = vec2f((f32(k) + .5) / f32(samples), f32(reverseBits(k)) * (1. / 4294967296.));
  let ray = cosineRay(s.n, fract(rotate + square));
  // A negative cosine disables the emitter mixture. Every reference ray
  // uses its ordinary surface endpoint, including direct panel hits.
  links[k * count + gid.x] = endpoint(i>>4u, s.p + s.n * EPS, ray, -1.);
}

@compute @workgroup_size(64)
fn referenceSweep(@builtin(global_invocation_id) gid: vec3u) {
  let count = referenceBlock.z;
  let i = referenceBlock.y + gid.x;
  if (gid.x >= count) { return; }
  let a = address(i);
  let samples = arrayLength(&links) / count;
  var sum = vec3f(0);
  for (var k = 0u; k < samples; k++) {
    sum += gather(links[k * count + gid.x]);
  }
  let h = sum / f32(samples);
  let direct = textureLoad(directMap, a.xy, 0).rgb;
  textureStore(indirectOut, a.xy, vec4f(h, 1));
  textureStore(outgoingOut, a.xy, vec4f(direct + reflectance(objects[a.id]) * h, 1));
}
