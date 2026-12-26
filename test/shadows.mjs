// A straight edge masks a uniform disk. Evaluate the production shader
// across it, including the real depth format and comparison sampler.
export async function validateShadows() {
  const { shaderSource } = await import('/src/resources.js');
  const adapter = await navigator.gpu.requestAdapter();
  const d = await adapter.requestDevice();
  try {
    const module = d.createShaderModule({
      code:
        (await shaderSource()) +
        `
const distances = array<f32,4>(.25, 2., 4., 6.);
const inclinations = array<f32,4>(.25, 1., 2., 8.);
@fragment
fn writeShadow(@builtin(position) pos:vec4f)->@builtin(frag_depth) f32 {
  let row=u32(pos.y)/128u;
  if (row<4u) {
    return .9 - select(0.,distances[row]*.125,pos.x < 512.);
  }
  return clamp(.9 + inclinations[row-4u]*(pos.x/1024.-.5),0.,1.);
}
@group(0) @binding(30) var<storage,read_write> sunSamples: array<vec2f>;
@compute @workgroup_size(64)
fn probeSun(@builtin(global_invocation_id) id:vec3u) {
  let x = (f32(id.x)+.5-128.)/32.;
  let y = (f32(id.y)+.5)/8.;
  let slope = select(0., inclinations[id.y%4u], id.y>=4u);
  let n = normalize(vec3f(slope,0.,1.));
  let p = vec3f(x/128.,(.5-y)*8.,-3.2-slope*x/128.);
  let i = (u32(frame.post.y)*8u+id.y)*256u+id.x;
  sunSamples[i]=vec2f(sunVisibility(p,n),visibleSun(p,n,id.xy))/n.z;
}
`,
    });
    const format = 'depth32float';
    const render = await d.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'writeShadow', targets: [] },
      depthStencil: { format, depthCompare: 'always', depthWriteEnabled: true },
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'probeSun' },
    });
    const map = d
      .createTexture({
        size: [1024, 1024],
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      })
      .createView();
    const sampler = d.createSampler({ compare: 'less-equal', minFilter: 'linear', magFilter: 'linear' });
    const size = 256 * 8 * 8 * 8;
    const gpu = d.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const dest = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = d.createCommandEncoder();
    const draw = enc.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: map,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 1,
      },
    });
    draw.setPipeline(render);
    draw.draw(3);
    draw.end();
    for (let phase = 0; phase < 8; phase++) {
      const frame = new Float32Array(24 * 4);
      frame.set([0, 0, 1, 4, 1, 0, 0, (2.6 * 4) / 1024, 0, 1, 0, 0.00465], 4 * 4);
      frame.set([1, 1, 1, 0], 8 * 4);
      frame[19 * 4 + 1] = phase;
      const uniform = d.createBuffer({
        size: frame.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      d.queue.writeBuffer(uniform, 0, frame);
      const group = d.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 6, resource: map },
          { binding: 7, resource: sampler },
          { binding: 30, resource: { buffer: gpu } },
        ],
      });
      const pass = enc.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(4, 8);
      pass.end();
    }
    enc.copyBufferToBuffer(gpu, 0, dest, 0, size);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(dest.getMappedRange());
    const results = [];
    let acne = 0;
    for (let row = 0; row < 8; row++) {
      const distance = [0.25, 2, 4, 6][row];
      let hard = 0,
        single = 0,
        settled = 0,
        bias = 0;
      for (let i = 0; i < 256; i++) {
        const at = (f) => 2 * ((f * 8 + row) * 256 + i);
        let total = 0;
        for (let f = 0; f < 8; f++) {
          const value = data[at(f) + 1];
          if (!(value >= 0 && value <= 1.00001)) throw Error('Invalid sun visibility');
          if (row >= 4) acne = Math.max(acne, Math.abs(value - 1));
          total += value;
        }
        if (row >= 4) continue;
        const x = (i + 0.5 - 128) / 32;
        const s = Math.max(-1, Math.min(1, x / (distance * 0.00465 * 128)));
        const expected = 0.5 + (Math.asin(s) + s * Math.sqrt(1 - s * s)) / Math.PI;
        hard += (data[at(0)] - expected) ** 2;
        single += (data[at(0) + 1] - expected) ** 2;
        settled += (total / 8 - expected) ** 2;
        bias += total / 8 - expected;
      }
      if (row < 4) {
        const rms = (sum) => Math.sqrt(sum / 256);
        const item = {
          distance,
          hard: rms(hard),
          single: rms(single),
          settled: rms(settled),
          bias: bias / 256,
        };
        if (row === 0 && Math.abs(item.settled - item.hard) > 0.001)
          throw Error('Near-contact shadows were widened');
        if (
          row > 0 &&
          (item.single >= 0.5 * item.hard || item.settled > 0.025 || Math.abs(item.bias) > 0.005)
        )
          throw Error('Sun disk integration regression ' + JSON.stringify(item));
        results.push(item);
      }
    }
    if (acne > 0.001) throw Error('Unblocked receiver shadowed itself');
    return { results, acne };
  } finally {
    d.destroy();
  }
}
