// Compare GPU-compacted path repair against tracing every endpoint anew.
// Include an interrupted initialization, continuous motion, and settling.
export async function validateReuse() {
  const { createRenderer } = await import('/src/renderer.js');
  const { scenes, initialState } = await import('/src/scenes.js');
  const r = await createRenderer(document.createElement('canvas'));
  const d = r.device;
  const report = {};
  async function download(src, size = src.size) {
    const data = d.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = d.createCommandEncoder();
    encoder.copyBufferToBuffer(src, 0, data, 0, size);
    d.queue.submit([encoder.finish()]);
    await data.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(data.getMappedRange()).slice();
    data.destroy();
    return a;
  }
  for (const scene of scenes) {
    const profile = { density: 2, batches: 3, shadow: 128, haze: false };
    const state = initialState(scene);
    r.setScene(scene, profile);
    const step = (motion, rebuildAll = false) => {
      state.motion = motion;
      r.draw(state, { computeOnly: true, rebuildAll });
    };
    step(0);
    step(0.04);
    step(0.08);
    const before = await download(r.links);
    step(0.39);
    step(0.41);
    step(0.44);
    const repaired = (await download(r.jobs, 4))[0];
    if (!repaired || repaired >= r.atlas.texels * 4)
      throw Error('Expected a nonempty subset of rays for ' + scene.name);
    while (r.active < r.batches) step(0.44);
    const cached = await download(r.links);
    // Set a new pose directly before the first solve of a clean scene.
    r.setScene(scene, profile);
    while (r.active < r.batches) step(0.44, true);
    const brute = await download(r.links);
    let different = 0,
      unchanged = 0,
      moving = 0,
      changed = 0;
    for (let i = 0; i < cached.length; i++) {
      if (cached[i] !== brute[i]) different++;
      if (before[i] & 0x8000) moving++;
      else if (before[i] === cached[i]) unchanged++;
      if (before[i] !== cached[i]) changed++;
    }
    if (different || unchanged + moving !== cached.length || !changed)
      throw Error(
        scene.name +
          ' mismatch ' +
          different +
          ' links, stable ' +
          unchanged +
          ', mutable ' +
          moving +
          ', changed ' +
          changed
      );
    report[scene.id] = { links: cached.length, unchanged, moving, changed, different };
  }
  r.destroy();
  return report;
}
