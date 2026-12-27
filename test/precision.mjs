// Probe the ties and their immediate f32 neighbors for every nonnegative
// finite binary16 interval. Read back f32 to isolate software rounding from
// the driver's subsequent texture conversion, including subnormals.
export async function validatePrecision() {
  const { shaderSource } = await import('/src/resources.js');
  const adapter = await navigator.gpu.requestAdapter();
  const d = await adapter.requestDevice();
  try {
    const count = 0x7c00;
    const data = new Float32Array(count * 4);
    const bits = new Uint32Array(data.buffer);
    const halves = new DataView(new ArrayBuffer(2));
    function half(i) {
      halves.setUint16(0, i);
      return halves.getFloat16(0);
    }
    for (let i = 0; i < count - 1; i++) {
      const base = 4 * i;
      data[base + 1] = (half(i) + half(i + 1)) / 2;
      bits[base] = bits[base + 1] - 1;
      bits[base + 2] = bits[base + 1] + 1;
    }
    data.set([65504, 65520, 65536], 4 * (count - 1));
    const module = d.createShaderModule({
      code:
        (await shaderSource()) +
        `
@group(0) @binding(30) var<storage,read_write> cases: array<vec4f>;
@compute @workgroup_size(64)
fn testFeedback(@builtin(global_invocation_id) id: vec3u) {
  cases[id.x] = vec4f(roundFeedback(cases[id.x].xyz), 0.);
}
`,
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'testFeedback' },
    });
    const size = data.byteLength;
    const gpu = d.createBuffer({
      size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const dest = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    d.queue.writeBuffer(gpu, 0, data);
    const group = d.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 30, resource: { buffer: gpu } }],
    });
    const enc = d.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(count / 64);
    pass.end();
    enc.copyBufferToBuffer(gpu, 0, dest, 0, size);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(dest.getMappedRange());
    for (let i = 0; i < count; i++) {
      const low = half(i);
      const high = half(Math.min(i + 1, count - 1));
      const expected = [low, i % 2 ? high : low, high];
      for (let j = 0; j < 3; j++) {
        const k = 4 * i + j;
        if (values[k] !== expected[j])
          throw Error(`Feedback at ${data[k]} rounded to ${values[k]}, expected ${expected[j]}`);
      }
    }
    dest.unmap();
    return { intervals: count - 1, channels: count * 3 };
  } finally {
    d.destroy();
  }
}
