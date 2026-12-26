// Test-only, fixed-budget transport. The geometric query, packing, source
// atlas and material model match the gallery. The directions and the order
// of accumulation are independent of its progressive sampling algorithm.
@group(0) @binding(30) var<uniform> referenceBlock: vec4u;

@compute @workgroup_size(64)
fn referenceTrace(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  let count = arrayLength(&tiles) * 16u;
  if (i >= count) { return; }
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
  links[k * count + i] = endpoint(i>>4u, s.p + s.n * EPS, ray, -1.);
}

@compute @workgroup_size(64)
fn referenceSweep(@builtin(global_invocation_id) gid: vec3u) {
  let count = arrayLength(&tiles) * 16u;
  let i = gid.x;
  if (i >= count) { return; }
  let a = address(i);
  let samples = arrayLength(&links) / count;
  var sum = vec3f(0);
  for (var k = 0u; k < samples; k++) {
    sum += gather(links[k * count + i]);
  }
  let h = sum / f32(samples);
  let direct = textureLoad(directMap, a.xy, 0).rgb;
  textureStore(indirectOut, a.xy, vec4f(h, 1));
  textureStore(outgoingOut, a.xy, vec4f(direct + reflectance(objects[a.id]) * h, 1));
}
