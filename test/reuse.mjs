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
    const profile = { density: 2, batches: 3, shadow: 128, haze: false, areaLights: true };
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
    // The motion passes reuse the queue storage after repair. The leading
    // counter must survive, followed immediately by four floats per texel.
    const queue = await download(r.jobs);
    const stride = r.atlas.texels * 4;
    const batch = r.repairOrder[r.firstBatch];
    const marked = before.subarray(batch * stride, (batch + 1) * stride);
    const expected = marked.reduce((n, link) => n + ((link >> 15) & 1), 0);
    if (!expected || expected >= stride || queue[0] !== expected)
      throw Error('Unexpected repair count for ' + scene.name);
    const change = new Float32Array(queue.buffer, 4);
    if (change.length !== stride) throw Error('Incorrect motion scratch size');
    let nonzero = 0;
    for (let i = 0; i < stride; i += 4) {
      const energy = change[i] ** 2 + change[i + 1] ** 2 + change[i + 2] ** 2;
      const stored = change[i + 3];
      if (!Number.isFinite(energy + stored) || Math.abs(stored - energy) > 1e-6 * Math.max(1e-9, energy))
        throw Error('Invalid motion change in ' + scene.name + ' at texel ' + i / 4);
      if (stored > 0) nonzero++;
    }
    if (!nonzero) throw Error('Empty motion estimate for ' + scene.name);
    while (r.active < r.batches) step(0.44);
    const cached = await download(r.links);
    // Include both endpoints, a jump, a near-wrap and a return to rest.
    // Reconstruct each pose independently on a fresh cache for comparison.
    const snapshots = [[0.44, cached]];
    for (const pose of [1, 0.98, 0.02, 0]) {
      step(pose);
      while (r.active < r.batches) step(pose);
      snapshots.push([pose, await download(r.links)]);
    }
    let different = 0,
      unchanged = 0,
      moving = 0,
      changed = 0;
    for (const [pose, repairedLinks] of snapshots) {
      r.setScene(scene, profile);
      while (r.active < r.batches) step(pose, true);
      const brute = await download(r.links);
      for (let i = 0; i < brute.length; i++) if (repairedLinks[i] !== brute[i]) different++;
    }
    for (let i = 0; i < cached.length; i++) {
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
    report[scene.id] = {
      poses: snapshots.length,
      links: cached.length,
      unchanged,
      moving,
      changed,
      different,
    };
    if (scene.id === 'cornell') {
      // Interrupt a repair, then compare the next full permutation with a
      // cold trace. Exercise both the smaller pool and a short final pool.
      for (const [batches, motionPool] of [
        [12, 4],
        [13, 6],
      ]) {
        const settings = { ...profile, batches, motionPool };
        r.setScene(scene, settings);
        if (r.poolBatches !== motionPool) throw Error('Wrong motion pool size');
        while (r.active < r.batches) step(0);
        for (const pose of [0.02, 0.04, 0.04, 0.04, 0.06, 0.08]) step(pose);
        while (r.active < r.batches) step(0.08);
        const staggered = await download(r.links);
        r.setScene(scene, settings);
        while (r.active < r.batches) step(0.08, true);
        const exact = await download(r.links);
        if (exact.some((v, i) => v !== staggered[i])) throw Error('Stale endpoint after staggered repair');
        report[scene.id]['staggered' + batches] = exact.length;
      }
    }
  }
  r.destroy();
  return report;
}
