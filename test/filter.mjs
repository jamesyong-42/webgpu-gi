// Exercise both reconstruction stages, including positions between cache
// texels. Read the shader's linear output before presentation.
export async function validateFiltering() {
  const { createRenderer } = await import('/src/renderer.js');
  const { shaderSource } = await import('/src/resources.js');
  const { sceneBuilder, buildAtlas } = await import('/src/geometry.js');
  const r = await createRenderer(document.createElement('canvas'));
  const d = r.device;
  const module = d.createShaderModule({
    code:
      (await shaderSource()) +
      `
@group(0) @binding(30) var<storage,read_write> scan: array<f32>;
@compute @workgroup_size(64)
fn edgeScan(@builtin(global_invocation_id) gid: vec3u) {
  let x = (f32(gid.x)-128.)/500.;
  let p = select(vec3f(x,0.,0.),vec3f(0.,0.,x),gid.y==1u);
  scan[gid.y*256u+gid.x] = irradiance(objects[0],0u,p).r;
}
`,
  });
  const name = 'edgeScan';
  const pipeline = await d.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: name },
  });
  r.pipelines[name] = pipeline;
  const gpu = d.createBuffer({ size: 2048, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const cpu = d.createBuffer({ size: 2048, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const dark = [0, 0, 0],
    black = { albedo: dark };
  const state = {
    camera: { target: [0, 0, 0], yaw: 0, pitch: 60, radius: 2, fov: 40 },
    lighting: { sun: [0, 1, 0], intensity: dark, skyColor: dark, sky: 0, emission: 1 },
    motion: 0,
    mode: 1,
    split: 0.5,
    exposure: 1,
    reflections: false,
    haze: 0,
    glow: 0,
  };
  const stats = { minLit: Infinity, peakLeak: 0, positions: 0 };
  try {
    for (const alongZ of [false, true])
      for (const shift of [0, -0.0375, 0.0375]) {
        const v = (x, y, z) => (alongZ ? [z, y, x] : [x, y, z]);
        const b = sceneBuilder();
        b.box([0, -0.05, 0], v(2, 0.1, 1), { albedo: [0.9, 0.9, 0.9] }, { faces: 8 });
        b.box(v(-0.5, 1.011, 0), v(0.8, 0.02, 1.4), { ...black, emission: [4, 0, 0] }, { faces: 4 });
        b.box(v(shift, 0.6, 0), v(0.012, 1.3, 2.2), black, { faces: 0 });
        const scene = { objects: b.objects, bounds: { center: [0, 0, 0], radius: 3 } };
        r.setScene(scene, { density: 8, batches: 24, shadow: 128, haze: false, areaLights: true });
        while (!r.settled) r.draw(state, { computeOnly: true });
        const { 1: objects, 3: cards, 8: sampler, 10: illum } = r.shadeBindings;
        const bind = r.group(name, { 1: objects, 3: cards, 8: sampler, 10: illum, 30: gpu });
        const enc = d.createCommandEncoder(),
          pass = enc.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.dispatchWorkgroups(4, 2);
        pass.end();
        enc.copyBufferToBuffer(gpu, 0, cpu, 0, 2048);
        d.queue.submit([enc.finish()]);
        await cpu.mapAsync(GPUMapMode.READ);
        const vals = new Float32Array(cpu.getMappedRange(), alongZ ? 1024 : 0, 256);
        for (const [i, value] of vals.entries()) {
          const x = (i - 128) / 500;
          if (x < shift - 0.006) stats.minLit = Math.min(stats.minLit, value);
          if (x > shift + 0.006) stats.peakLeak = Math.max(stats.peakLeak, value);
        }
        stats.positions++;
        cpu.unmap();
      }
    if (!(stats.minLit > 0.6 && stats.peakLeak === 0)) throw Error('Divider leak ' + JSON.stringify(stats));

    // Reference 3x3 binomial convolution on adjacent cards, including
    // impulses at corners and a bright neighbor across each boundary.
    const b = sceneBuilder();
    b.box([0, 0, 0], [2.3, 1.7, 1.4], black);
    const { width, height, cards, blocks, texels } = buildAtlas(b.objects, 9);
    const size = [width, height];
    const input = d.createTexture({
      size,
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const output = d.createTexture({
      size,
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    const bytesPerRow = width * 8;
    const src = new DataView(new ArrayBuffer(bytesPerRow * height));
    for (let j = 0; j < cards.length; j += 4) {
      const [x, y, w, h] = cards.slice(j, j + 4);
      for (let v = 0; v < h; v++)
        for (let u = 0; u < w; u++) {
          const p = (x + u + (y + v) * width) * 8;
          src.setFloat16(p, ((u + 7 * v) % 13) / 16, true);
          src.setFloat16(p + 2, (u === 0 || u === w - 1) && (v === 0 || v === h - 1) ? 1 : 0, true);
          src.setFloat16(p + 4, j % 8 ? 0 : 16, true);
          src.setFloat16(p + 6, -1, true);
        }
    }
    function storage(data) {
      const resource = d.createBuffer({
        size: data.byteLength,
        usage: GPUBufferUsage.STORAGE,
        mappedAtCreation: true,
      });
      new Uint32Array(resource.getMappedRange()).set(data);
      resource.unmap();
      return resource;
    }
    const out = d.createBuffer({
      size: src.byteLength,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const bindings = r.group('filterCards', {
      0: r.uniform,
      3: storage(cards),
      4: storage(blocks),
      8: r.linear,
      10: input.createView(),
      15: output.createView(),
      28: storage(new Uint32Array(width * height)),
    });
    async function runFilter() {
      d.queue.writeTexture({ texture: input }, src.buffer, { bytesPerRow }, size);
      const cmd = d.createCommandEncoder(),
        filter = cmd.beginComputePass();
      filter.setPipeline(r.pipelines.filterCards);
      filter.setBindGroup(0, bindings);
      filter.dispatchWorkgroups(Math.ceil(texels / 64));
      filter.end();
      cmd.copyTextureToBuffer({ texture: output }, { buffer: out, bytesPerRow }, size);
      d.queue.submit([cmd.finish()]);
      await out.mapAsync(GPUMapMode.READ);
      const data = new DataView(out.getMappedRange().slice(0));
      out.unmap();
      return data;
    }
    const data = await runFilter();
    const limit = (value, size) => Math.max(0, Math.min(size - 1, value));
    let maxError = 0,
      adjacent = 0;
    for (let j = 0; j < cards.length; j += 4) {
      const [x, y, w, h] = cards.slice(j, j + 4);
      for (let v = 0; v < h; v++)
        for (let u = 0; u < w; u++)
          for (let c = 0; c < 3; c++) {
            const get = (view, i, k) =>
              view.getFloat16((x + limit(i, w) + (y + limit(k, h)) * width) * 8 + 2 * c, true);
            let expected = 0;
            for (let dy = -1; dy <= 1; dy++)
              for (let dx = -1; dx <= 1; dx++)
                expected += (get(src, u + dx, v + dy) * (dx ? 1 : 2) * (dy ? 1 : 2)) / 16;
            const error = Math.abs(get(data, u, v) - expected);
            if (c === 2) adjacent = Math.max(adjacent, error);
            else maxError = Math.max(maxError, error);
          }
    }
    if (!(maxError < 0.002 && adjacent < 0.001))
      throw Error('Card filter error ' + JSON.stringify({ maxError, adjacent }));

    // A sharp lighting step on a continuous card has no geometric cut.
    // A good noise estimate must suppress a checkerboard on both sides
    // without exchanging their mean colors. Check both axis directions.
    const points = [];
    const amplitude = 1 / 32;
    for (let j = 0; j < cards.length; j += 4) {
      const [x, y, w, h] = cards.slice(j, j + 4);
      for (let v = 0; v < h; v++)
        for (let u = 0; u < w; u++) {
          const p = (x + u + (y + v) * width) * 8;
          const t = j % 8 ? u - w / 2 : v - h / 2;
          const expected = t < 0 ? 0.125 : 0.875;
          src.setFloat16(p, expected + ((u + v) % 2 ? amplitude : -amplitude), true);
          src.setFloat16(p + 2, 0, true);
          src.setFloat16(p + 4, 0, true);
          src.setFloat16(p + 6, amplitude ** 2, true);
          points.push({ p, expected, edge: t === -1 || t === 0 });
        }
    }
    const filtered = await runFilter();
    let edgePeak = 0,
      flatSum = 0,
      flatCount = 0;
    for (const { p, expected, edge } of points) {
      const difference = filtered.getFloat16(p, true) - expected;
      if (edge) edgePeak = Math.max(edgePeak, Math.abs(difference));
      else {
        flatSum += difference ** 2;
        flatCount++;
      }
    }
    const flatRMS = Math.sqrt(flatSum / flatCount);
    if (!(edgePeak < amplitude && flatRMS < amplitude / 3))
      throw Error('Noise-guided reconstruction ' + JSON.stringify({ edgePeak, flatRMS }));
    return { ...stats, texels, maxError, adjacent, amplitude, edgePeak, flatRMS };
  } finally {
    r.destroy();
  }
}
