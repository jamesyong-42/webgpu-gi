// Probe the same point through the two segment IDs that meet at each
// real mesh ring. Include the join from the last cylinder to the first.
export async function validateTubes() {
  const { createRenderer, profiles } = await import('/src/renderer.js');
  const { shaderSource } = await import('/src/resources.js');
  const { scenes, initialState } = await import('/src/scenes.js');
  const { transform, add, mul } = await import('/src/math.js');
  const r = await createRenderer(document.createElement('canvas'));
  const d = r.device;
  try {
    const scene = scenes.find((s) => s.id === 'atrium');
    const { first, count } = scene.motion;
    const points = [];
    for (let i = 0; i < count; i++) {
      const id = first + i,
        o = scene.objects[id],
        ring = o.rings[0];
      for (let j = 0; j < 32; j++) {
        const theta = (j * 2 * Math.PI) / 32;
        const n = transform(ring.axes, [Math.cos(theta), 0, Math.sin(theta)]);
        const p = add(ring.center, mul(n, o.half[0]));
        points.push(...p, id, ...n, first + ((i + count - 1) % count));
      }
    }
    const module = d.createShaderModule({
      code:
        (await shaderSource()) +
        `
@group(0) @binding(30) var<storage,read> tubePoints: array<vec4f>;
@group(0) @binding(31) var<storage,read_write> differences: array<vec4f>;
@compute @workgroup_size(32)
fn ringProbe(@builtin(global_invocation_id) gid:vec3u) {
  let pos = tubePoints[gid.x*2u];
  let dir = tubePoints[gid.x*2u+1u];
  let i = u32(pos.w);
  let j = u32(dir.w);
  let a = objects[i];
  let b = objects[j];
  let before = irradiance(a,i,pos.xyz) - irradiance(b,j,pos.xyz);
  let value = tubeIrradiance(a,i,pos.xyz,dir.xyz);
  let after = value - tubeIrradiance(b,j,pos.xyz,dir.xyz);
  let left = normalize(-a.x.xyz - .00001 * a.z.xyz);
  let right = normalize(-a.x.xyz + .00001 * a.z.xyz);
  let wrap = tubeIrradiance(a,i,a.center.xyz+left*a.radius.x,left)
           - tubeIrradiance(a,i,a.center.xyz+right*a.radius.x,right);
  differences[gid.x] = vec4f(length(before),length(after),length(wrap),length(value));
}
`,
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'ringProbe' },
    });
    r.pipelines.ringProbe = pipeline;
    r.setScene(scene, { ...profiles.eco, density: 2, batches: 4, shadow: 512 });
    const state = initialState(scene);
    while (!r.settled) r.draw(state, { computeOnly: true });
    const size = count * 32 * 16;
    const input = d.createBuffer({
      size: points.length * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(input, 0, new Float32Array(points));
    const gpu = d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const result = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const { 1: objects, 3: cards, 8: sampler, 10: illum } = r.shadeBindings;
    const group = r.group('ringProbe', { 1: objects, 3: cards, 8: sampler, 10: illum, 30: input, 31: gpu });
    const enc = d.createCommandEncoder(),
      pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(count);
    pass.end();
    enc.copyBufferToBuffer(gpu, 0, result, 0, size);
    d.queue.submit([enc.finish()]);
    await result.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(result.getMappedRange());
    let baseline = 0,
      current = 0,
      wrap = 0,
      energy = 0,
      peak = 0;
    for (let i = 0; i < data.length; i += 4) {
      baseline += data[i] ** 2;
      current += data[i + 1] ** 2;
      wrap += data[i + 2] ** 2;
      energy += data[i + 3] ** 2;
      peak = Math.max(peak, data[i + 1]);
    }
    const relative = (v) => Math.sqrt(v / energy);
    const stats = {
      vertices: count * 32,
      baseline: relative(baseline),
      current: relative(current),
      wrap: relative(wrap),
      peak,
    };
    if (!(energy > 1 && stats.baseline > 0.01 && stats.current < 0.001 && stats.wrap < 0.001))
      throw Error('Tube continuity ' + JSON.stringify(stats));
    return stats;
  } finally {
    r.destroy();
  }
}
