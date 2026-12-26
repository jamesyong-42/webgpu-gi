// Compare the importance-sampled WGSL estimator against independent CPU
// integration over outgoing solid angle, including nonuniform radiance.
export async function validateGloss() {
  const { shaderSource } = await import('/src/resources.js');
  const adapter = await navigator.gpu.requestAdapter();
  const d = await adapter.requestDevice();
  const cases = [
    [1, 0.25, 0.04],
    [0.65, 0.26, 0.76],
    [0.15, 0.32, 0.8],
    [1, 0.44, 0.8],
    [0.4, 0.44, 0.04],
    [0.08, 0.65, 0.8],
  ];
  const count = 32768;
  // Midpoints in azimuth and a warped cosine coordinate for sharp peaks
  // near the zenith. No visible-normal PDF is used in this reference.
  function integrate(nv, roughness, f0) {
    const a2 = roughness ** 4;
    const vx = Math.sqrt(1 - nv * nv);
    const tv = Math.sqrt(a2 + (1 - a2) * nv * nv);
    const result = [0, 0, 0];
    const rows = 512,
      cols = 1024;
    const cos = Array.from({ length: cols }, (_, i) => Math.cos((2 * Math.PI * (i + 0.5)) / cols));
    for (let j = 0; j < rows; j++) {
      const u = (j + 0.5) / rows;
      const z = 1 - u * u;
      const radius = Math.sqrt(1 - z * z);
      const dw = (4 * Math.PI * u) / (rows * cols);
      const tl = Math.sqrt(a2 + (1 - a2) * z * z);
      const smith = (2 * nv * z) / (z * tv + nv * tl);
      for (const c of cos) {
        const x = radius * c;
        const len = Math.sqrt(2 + 2 * (x * vx + z * nv));
        const nh = (z + nv) / len;
        const distribution = a2 / (Math.PI * (1 + (a2 - 1) * nh * nh) ** 2);
        const fresnel = f0 + (1 - f0) * (1 - 0.5 * len) ** 5;
        const weight = (distribution * fresnel * smith * dw) / (4 * nv);
        result[0] += weight;
        result[1] += weight * (0.5 + 0.5 * x);
        result[2] += weight * (0.2 + 0.8 * z);
      }
    }
    return result;
  }
  try {
    const code =
      (await shaderSource()) +
      `
@group(0) @binding(30) var<storage,read_write> results: array<vec4f>;
@compute @workgroup_size(64)
fn integrateGGX(@builtin(global_invocation_id) gid: vec3u) {
  let test = array(${cases.map((c) => 'vec3f(' + c.join(',') + ')').join(',')})[gid.y];
  let nv = test.x;
  let v = vec3f(sqrt(max(0.,1.-nv*nv)),0.,nv);
  let xi = vec2f((f32(gid.x)+.5)/${count}., f32(reverseBits(gid.x)) / 4294967296. + .5/${count}.);
  let s = boundedGGX(v, vec3f(0,0,1), sq(test.y), vec3f(test.z), xi);
  let light = vec3f(1.,.5+.5*s.ray.x,.2+.8*s.ray.z);
  let point = temporalPoint(vec2u(gid.x&63u,(gid.x>>6u)&63u),gid.x>>12u);
  results[gid.x + gid.y * ${count}u] = vec4f(s.weight * light, select(point.x,point.y,gid.y==1u));
}
`;
    const module = d.createShaderModule({ code });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'integrateGGX' },
    });
    const size = cases.length * count * 16;
    const gpu = d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const dest = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const group = d.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 30, resource: { buffer: gpu } }],
    });
    const enc = d.createCommandEncoder(),
      pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(count / 64, cases.length);
    pass.end();
    enc.copyBufferToBuffer(gpu, 0, dest, 0, size);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(dest.getMappedRange());
    let maxError = 0;
    for (const [i, test] of cases.entries()) {
      const expected = integrate(...test);
      const actual = [0, 0, 0];
      for (let j = 0; j < count; j++) {
        for (let c = 0; c < 3; c++) actual[c] += data[4 * (count * i + j) + c] / count;
      }
      const error = Math.max(...actual.map((v, c) => Math.abs(v - expected[c])));
      if (!(error < 0.002))
        throw Error('GGX integration ' + JSON.stringify({ test, expected, actual, error }));
      maxError = Math.max(error, maxError);
    }
    // A Sobol net fills every dyadic rectangle of area 1/N, both across
    // a tile in one frame and across eight frames at a fixed pixel.
    function checkNet(first, n, stride) {
      for (let w = 1; w <= n; w *= 2) {
        let mask = 0;
        for (let i = 0; i < n; i++) {
          const j = first + (stride ? stride * i : (i % 4) + 64 * Math.floor(i / 4));
          const x = data[4 * j + 3],
            y = data[4 * (count + j) + 3];
          if (!(x > 0 && x < 1 && y > 0 && y < 1)) throw Error('Invalid sample');
          mask |= 1 << (Math.floor(x * w) + w * Math.floor((y * n) / w));
        }
        if (mask !== (1 << n) - 1)
          throw Error('Incomplete 2D strata ' + JSON.stringify({ first, n, w, mask }));
      }
    }
    for (let i = 0; i < 4096; i++) checkNet(i, 8, 4096);
    for (let t = 0; t < 8; t++)
      for (let y = 0; y < 64; y += 4)
        for (let x = 0; x < 64; x += 4) checkNet(4096 * t + 64 * y + x, 16, 0);
    return { cases: cases.length, count, maxError };
  } finally {
    d.destroy();
  }
}
