// An opaque mirror fills an odd-sized viewport. A red rectangle sits
// behind the eye, visible only through reflection. Every queued coordinate
// must appear once, including the tail of the final workgroup.
export async function validateReflections() {
  const { createRenderer } = await import('/src/renderer.js');
  const { sceneBuilder } = await import('/src/geometry.js');
  const { readFrame } = await import('/src/save.js');
  const r = await createRenderer(document.createElement('canvas'), { onTiming: () => {} });
  const b = sceneBuilder();
  const dark = [0, 0, 0];
  b.box(
    [0, 0, -0.1],
    [36, 20, 0.2],
    { albedo: [0.95, 0.95, 0.95], roughness: 0.075, metal: 1 },
    { faces: 32, density: 0.25 }
  );
  b.box([0, 0, 4.1], [36, 20, 0.2], { albedo: dark, emission: [0.8, 0, 0] }, { faces: 16, density: 0.25 });
  const state = {
    camera: { target: [0, 0, 0], radius: 2, yaw: 0, pitch: 0, fov: 40 },
    lighting: { sun: [0, 1, 0], skyColor: dark, intensity: dark, emission: 1, sky: 0 },
    mode: 1,
    split: 0.5,
    exposure: 1,
    haze: 0,
    glow: 0,
    reflections: true,
  };
  const scene = { objects: b.objects, bounds: { center: [0, 0, 0], radius: 22 } };
  const profile = { density: 1, batches: 2, shadow: 128, haze: false };
  const d = r.device;
  const checked = [];
  try {
    r.setScene(scene, profile);
    for (const [w, h] of [
      [127, 73],
      [64, 40],
      [1, 1],
    ]) {
      r.resize(w, h);
      state.reflections = true;
      r.draw(state);
      const gpu = r.screenJobs;
      const stage = d.createBuffer({
        size: gpu.size,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const enc = d.createCommandEncoder();
      enc.copyBufferToBuffer(gpu, 0, stage, 0, stage.size);
      d.queue.submit([enc.finish()]);
      await stage.mapAsync(GPUMapMode.READ);
      const result = new Uint32Array(stage.getMappedRange());
      if (result[0] !== w * h) throw Error('Wrong reflection count ' + result[0] + ' for ' + w + 'x' + h);
      const seen = new Uint8Array(w * h);
      for (const value of result.subarray(1)) {
        const x = value & 65535,
          y = value >>> 16;
        if (x >= w || y >= h || seen[y * w + x]++) throw Error('Invalid or duplicate screen job');
      }
      stage.destroy();
      const on = (await readFrame(r)).data;
      for (let i = 0; i < on.length; i += 4)
        if (on[i] < 180 || on[i + 1] || on[i + 2]) throw Error('Missing reflected emitter at ' + i / 4);
      state.reflections = false;
      r.draw(state);
      const off = (await readFrame(r)).data;
      for (let i = 0; i < off.length; i += 4) if (off[i] > 2) throw Error('Mirror retained old reflection');
      checked.push(w * h);
    }
    return checked;
  } finally {
    r.destroy();
  }
}
