// Compile the actual per-pixel sample generator. Check both its spatial and
// temporal strata and the error of a shadow boundary along a ray.
export async function validateSampling() {
  const { shaderSource } = await import('/src/resources.js');
  const adapter = await navigator.gpu.requestAdapter();
  const d = await adapter.requestDevice();
  try {
    const module = d.createShaderModule({
      code:
        (await shaderSource()) +
        `
@group(0) @binding(30) var<storage,read_write> values: array<vec4f>;
@compute @workgroup_size(8,8)
fn probe(@builtin(global_invocation_id) p: vec3u) {
  let angle = TAU * temporalZ(p.xy,p.z,0x74a9b41du);
  var dir = vec2f(cos(angle),sin(angle));
  let limit = (f32(p.x+64u*p.y)+.5)/4096.;
  var occupied = 0.;
  for(var j=0u;j<10u;j++) {
    occupied += select(0.,1.,fract(atan2(dir.y,dir.x)/TAU)<limit);
    dir = DISK_STEP * dir;
  }
  values[p.x+64u*(p.y+64u*p.z)] = vec4f(
    temporalZ(p.xy,p.z,0x835bc135u),
    hash(p.x+p.y*907u+p.z*97979u),
    occupied * .1,
    hash(p.x+p.y*1901u+p.z*2999u));
}
`,
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'probe' },
    });
    const size = 64 * 64 * 8 * 16;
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
    pass.dispatchWorkgroups(8, 8, 8);
    pass.end();
    enc.copyBufferToBuffer(gpu, 0, dest, 0, size);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(dest.getMappedRange());
    const at = (x, y, t, c) => data[4 * (x + 64 * (y + t * 64)) + c];
    // Any aligned square contains one sample in each equal-length stratum.
    for (const w of [2, 4, 8])
      for (let t = 0; t < 8; t++) {
        for (let y = 0; y < 64; y += w)
          for (let x = 0; x < 64; x += w) {
            const seen = new Set();
            for (let j = 0; j < w; j++)
              for (let i = 0; i < w; i++) {
                const s = at(x + i, y + j, t, 0);
                if (!(s >= 0 && s < 1)) throw Error('Sample outside the unit interval');
                seen.add(Math.floor(s * w * w));
              }
            if (seen.size !== w * w) throw Error('Incomplete spatial stratification');
          }
      }
    const squared = [0, 0, 0, 0];
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < 64; x++) {
        const seen = new Set(Array.from({ length: 8 }, (_, k) => Math.floor(at(x, y, k, 0) * 8)));
        if (seen.size !== 8) throw Error('Incomplete temporal stratification');
        // A fraction b of a ray is sunlit. For the second signal, an
        // angular sector of width b turns of the contact disk is occluded.
        const b = (x + 64 * y + 0.5) / 4096;
        for (let c = 0; c < 4; c++) {
          let sum = 0;
          for (let t = 0; t < 8; t++) {
            const offset = at(x, y, t, c);
            if (c < 2) {
              for (let i = 0; i < 12; i++) sum += Number((offset + i) / 12 < b) / 12;
            } else if (c === 2) {
              sum += offset;
            } else {
              for (let i = 0; i < 10; i++) sum += Number((offset + i * 0.38196601125) % 1 < b) / 10;
            }
          }
          squared[c] += (sum / 8 - b) ** 2;
        }
      }
    const [shaft, oldShaft, contact, oldContact] = squared.map((v) => Math.sqrt(v / 4096));
    const stats = { shaft, oldShaft, contact, oldContact };
    if (!(shaft < oldShaft && contact < oldContact))
      throw Error('Temporal sampling error ' + JSON.stringify(stats));
    return stats;
  } finally {
    d.destroy();
  }
}
