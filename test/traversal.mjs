// Instrument only the test pipeline. Compare the packed endpoints with
// the actual shipping shader, then count the boxes tested per ray.
export async function validateTraversal() {
  const { createRenderer, profiles } = await import('/src/renderer.js');
  const { scenes, initialState } = await import('/src/scenes.js');
  const { shaderSource } = await import('/src/resources.js');
  const { buildBvh } = await import('/src/geometry.js');
  const { motionAt, refit } = await import('/src/motion.js');
  const r = await createRenderer(document.createElement('canvas'));
  const d = r.device;
  try {
    const trace = 'fn trace(origin: vec3f, ray: vec3f) -> Hit {';
    const leaf = 'let node = tree[i];';
    const source = (await shaderSource())
      .replace(trace, trace + ' visits.y++;')
      .replace(leaf, leaf + ' visits.x++;');
    const module = d.createShaderModule({
      code:
        `
var<private> visits: vec2u;
@group(0) @binding(30) var<storage,read_write> counts: array<vec2u>;
` +
        source +
        `
@compute @workgroup_size(64)
fn countBoxes(@builtin(global_invocation_id) gid:vec3u){
  let i=gid.x;
  if(i>=arrayLength(&counts)){return;}
  visits=vec2u(0);
  let a=address(i);
  let o=objects[a.id];
  if(o.light.w!=1.){
    let s=surfaceAt(o,a.face,a.uv);
    let seed=rotationAt(a);
    for(var j=0u;j<4u;j++){
      links[i*4u+j]=makeLink(a.xy,i>>4u,s,a.id,seed,j);
    }
  }
  counts[i]=visits;
}
`,
    });
    const pipeline = await d.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, entryPoint: 'countBoxes' },
    });
    r.pipelines.countBoxes = pipeline;
    const results = {};
    for (const scene of scenes) {
      r.setScene(scene, { ...profiles.eco, density: 2, shadow: 128, batches: 1 });
      const binary = buildBvh(scene.objects, { compact: false });
      const buffer = (size, usage) => d.createBuffer({ size, usage });
      const upload = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
      const tiles = buffer(r.atlas.blocks.byteLength, upload);
      d.queue.writeBuffer(tiles, 0, r.atlas.blocks);
      const full = buffer(binary.data.byteLength, upload);
      const size = r.links.size;
      const counters = buffer(size / 2, GPUBufferUsage.COPY_SRC | GPUBufferUsage.STORAGE);
      const dest = buffer(size * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const groups = [full, r.treeBuffer].map((tree) =>
        r.group('countBoxes', {
          0: r.uniform,
          1: r.objectBuffer,
          2: tree,
          3: r.shadeBindings[3],
          4: tiles,
          5: r.links,
          11: r.indirect[0],
          24: r.rotations,
          26: r.panelBuffer,
          30: counters,
        })
      );
      const total = [0, 0];
      let rays = 0,
        compared = 0;
      for (const motion of [0, 0.35, 0.965]) {
        r.draw({ ...initialState(scene), motion }, { computeOnly: true, rebuildAll: true });
        d.queue.writeBuffer(full, 0, refit(binary, motionAt(scene, motion).objects));
        const enc = d.createCommandEncoder();
        enc.copyBufferToBuffer(r.links, 0, dest, 0, size);
        for (const [k, group] of groups.entries()) {
          const pass = enc.beginComputePass();
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(r.atlas.texels / 64));
          pass.end();
          enc.copyBufferToBuffer(r.links, 0, dest, size * (1 + k), size);
          enc.copyBufferToBuffer(counters, 0, dest, 3 * size + (k * size) / 2, size / 2);
        }
        d.queue.submit([enc.finish()]);
        await dest.mapAsync(GPUMapMode.READ);
        const values = new Uint32Array(dest.getMappedRange());
        const words = size / 4;
        for (let i = 0; i < words; i++) {
          if (values[i] !== values[i + words] || values[i] !== values[i + 2 * words])
            throw Error('Changed ray endpoint in ' + scene.id + ' at ' + motion + ' slot ' + i);
        }
        compared += words;
        for (let i = 3 * words; i < 3.5 * words; i += 2) {
          total[0] += values[i];
          total[1] += values[i + words / 2];
          rays += values[i + 1];
          if (values[i + 1] !== values[i + 1 + words / 2]) throw Error('Different ray counts');
        }
        dest.unmap();
      }
      for (const b of [tiles, full, counters, dest]) b.destroy();
      if (!(rays > 0 && total[1] > 0 && total[1] < total[0]))
        throw Error('Invalid traversal counts ' + total);
      results[scene.id] = {
        nodes: [binary.nodes.length, r.tree.nodes.length],
        compared,
        rays,
        visits: total,
        perRay: total.map((v) => v / rays),
      };
    }
    return results;
  } finally {
    r.destroy();
  }
}
