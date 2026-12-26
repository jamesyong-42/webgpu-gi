// Integrate the tile pattern over a pixel by tracing 1024 subpixel rays
// on the CPU. Compare the production WGSL integrals on a flat floor and
// on the same floor seen through a convex mirror with known curvature.
export async function validateFootprints() {
  const { shaderSource } = await import('/src/resources.js');
  const adapter = await navigator.gpu.requestAdapter();
  const d = await adapter.requestDevice();
  try {
    const shader = d.createShaderModule({
      code:
        (await shaderSource()) +
        `
struct TileProbe {
  // UV, distance along the optical axis, reflected ray length.
  point: vec4f,
  // Direction incident on the floor and N.V at the mirror.
  ray: vec4f,
}
@group(0) @binding(30) var<storage,read> probes: array<TileProbe>;
@group(0) @binding(31) var<storage,read_write> coverage: array<vec4f>;
@compute @workgroup_size(64)
fn probeTiles(@builtin(global_invocation_id) p: vec3u) {
  if (p.x >= arrayLength(&probes)) { return; }
  let test = probes[p.x];
  let pos = test.point;
  var mirror: ObjectData;
  mirror.center.w = f32(SPHERE);
  mirror.radius.x = 1.42;
  let d = reflectedWidth(mirror, pos.z, test.ray.w, pos.w);
  let flat = pixelWidth(pos.z + pos.w);
  let fp = tileFootprint(test.ray.xz, test.ray.y, d * 5.);
  let control = tileFootprint(test.ray.xz, test.ray.y, flat * 5.);
  coverage[p.x] = vec4f(edgeGrid(pos.xy, .026),
      tileCoverage(pos.xy, control, .026), tileCoverage(pos.xy, fp, .026), 1.);
}
`,
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module: shader, entryPoint: 'probeTiles' },
    });
    const rows = [],
      references = [];
    // Camera at (0, 2.14, 7.3), looking along -Z. The mirror is centered
    // at (0, 2.14, -.8). Reject any pixel straddling the silhouette.
    function trace(u, v, mirror, save) {
      let x = u / 360,
        y = -v / 360,
        z = -1;
      const norm = 1 / Math.sqrt(x * x + y * y + 1);
      x *= norm;
      y *= norm;
      z *= norm;
      let px = 0,
        py = 2.14,
        pz = 7.3,
        eyeDepth = 0,
        nv = 1;
      if (mirror) {
        const b = -8.1 * z;
        const det = b * b - (8.1 * 8.1 - 1.42 * 1.42);
        if (det <= 0) return NaN;
        const t = b - Math.sqrt(det);
        eyeDepth = -t * z;
        px += x * t;
        py += y * t;
        pz += z * t;
        const nx = px / 1.42,
          ny = (py - 2.14) / 1.42,
          nz = (pz + 0.8) / 1.42;
        nv = -(nx * x + ny * y + nz * z);
        x += 2 * nv * nx;
        y += 2 * nv * ny;
        z += 2 * nv * nz;
      }
      if (y >= 0) return NaN;
      const t = -py / y;
      const a = 5 * (px + t * x + 5),
        b = 5 * (pz + t * z + 9);
      if (save) rows.push(a, b, mirror ? eyeDepth : -t * z, mirror ? t : 0, x, y, z, nv);
      const edge = Math.min(Math.abs(a - Math.round(a)), Math.abs(b - Math.round(b)));
      const q = Math.min(1, edge / 0.026);
      return q * q * (3 - 2 * q);
    }
    const samples = 1024;
    // Hammersley pixel offsets avoid aliasing the grid with a grid.
    const offsets = Array.from({ length: samples }, (_, i) => {
      let n = i,
        j = 0;
      for (let bit = 0; bit < 10; bit++) {
        j = (j << 1) | (n & 1);
        n >>= 1;
      }
      return [(i + 0.5) / samples - 0.5, (j + 0.5) / samples - 0.5];
    });
    for (const mirror of [false, true]) {
      for (let j = 0; j < 32; j++)
        for (let i = 0; i < 64; i++) {
          const u = (i - 31.5) * (mirror ? 2 : 6) + 0.13,
            v = mirror ? 5.5 + j * 1.8 : 50.5 + j * 4;
          let sum = 0;
          for (const [dx, dy] of offsets) sum += trace(u + dx, v + dy, mirror, false);
          if (!Number.isFinite(sum)) continue;
          trace(u, v, mirror, true);
          references.push({ mirror, average: sum / samples });
        }
    }
    const frame = new Float32Array(24 * 4);
    frame[3] = 2;
    frame[10 * 4 + 1] = 360;
    const bytes = references.length * 16;
    const buffer = (size, usage) => d.createBuffer({ size, usage });
    const uniforms = buffer(frame.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    const probes = buffer(rows.length * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const gpu = buffer(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const dest = buffer(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    d.queue.writeBuffer(uniforms, 0, frame);
    d.queue.writeBuffer(probes, 0, new Float32Array(rows));
    const group = d.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        [0, uniforms],
        [30, probes],
        [31, gpu],
      ].map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    const enc = d.createCommandEncoder(),
      pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(references.length / 64));
    pass.end();
    enc.copyBufferToBuffer(gpu, 0, dest, 0, bytes);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    const values = new Float32Array(dest.getMappedRange());
    const results = {};
    for (const mirror of [false, true]) {
      let count = 0,
        bias = 0;
      const errors = [0, 0, 0];
      for (const [i, ref] of references.entries()) {
        if (ref.mirror !== mirror) continue;
        if (values[4 * i + 3] !== 1) throw Error('Missing tile sample');
        for (let k = 0; k < 3; k++) {
          const value = values[4 * i + k];
          if (!(value >= 0 && value <= 1)) throw Error('Invalid tile coverage');
          errors[k] += (value - ref.average) ** 2;
        }
        bias += values[4 * i + 2] - ref.average;
        count++;
      }
      const [point, planar, filtered] = errors.map((v) => Math.sqrt(v / count));
      bias /= count;
      const item = { count, point, planar, filtered, bias };
      if (
        count < 1400 ||
        !(filtered < 0.5 * point) ||
        Math.abs(bias) > 0.01 ||
        (mirror && !(filtered < 0.7 * planar))
      )
        throw Error('Tile antialiasing regression ' + JSON.stringify(item));
      results[mirror ? 'mirror' : 'floor'] = item;
    }
    return results;
  } finally {
    d.destroy();
  }
}
