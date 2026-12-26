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
    // Now narrow the light to a strip and roughen the plane. Integrate the
    // rectangle in area measure on the CPU, including the area/solid angle
    // conversion, the BRDF, the camera falloff and the presentation curve.
    const roughPlane = sceneBuilder();
    const roughness = 0.32,
      half = 0.34,
      height = 2,
      f0 = 0.85,
      emission = 0.8;
    roughPlane.box(
      [0, 0, -0.1],
      [12, 8, 0.2],
      { albedo: [f0, f0, f0], metal: 1, roughness },
      { faces: 32 }
    );
    roughPlane.box(
      [0, 0, 4.1],
      [2 * half, 2 * height, 0.2],
      { albedo: dark, emission: [emission, 0, 0] },
      { faces: 16 }
    );
    const testScene = { objects: roughPlane.objects, bounds: scene.bounds };
    const width = 127,
      rows = 73;
    const focal = (0.5 * rows) / Math.tan(Math.PI / 9);
    const a2 = roughness ** 4;
    function expected(x, y) {
      const vx = (width / 2 - x - 0.5) / focal,
        vy = (y + 0.5 - rows / 2) / focal;
      const nv = 1 / Math.sqrt(1 + vx * vx + vy * vy);
      const tv = Math.sqrt(a2 + (1 - a2) * nv * nv);
      const dz = 4 - 0.003;
      const area = (4 * height * half) / (32 * 96);
      let value = 0;
      for (let j = 0; j < 96; j++) {
        const ly = 2 * vy + height * ((j + 0.5) / 48 - 1);
        for (let i = 0; i < 32; i++) {
          const lx = 2 * vx + half * ((i + 0.5) / 16 - 1);
          const r2 = lx * lx + ly * ly + dz * dz;
          const inv = 1 / Math.sqrt(r2);
          const nl = dz * inv;
          const tl = Math.sqrt(a2 + (1 - a2) * nl * nl);
          const length = Math.sqrt(2 + 2 * inv * nv * (vx * lx + vy * ly + dz));
          const nh = (nl + nv) / length;
          const d = a2 / (Math.PI * (1 + (a2 - 1) * nh * nh) ** 2);
          const f = f0 + (1 - f0) * (1 - length / 2) ** 5;
          const vis = 0.5 / (nl * tv + nv * tl);
          value += emission * f * d * vis * nl * ((nl * area) / r2);
        }
      }
      const v = value * (1 - 0.44 * (((x + 0.5) / width - 0.5) ** 2 + ((y + 0.5) / rows - 0.5) ** 2));
      return Math.min(1, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14));
    }
    const reference = [];
    for (let y = 4; y < rows - 4; y += 3)
      for (let x = 4; x < width - 4; x++) reference.push([4 * (y * width + x), expected(x, y)]);
    function rms(image) {
      let sum = 0;
      for (const [i, value] of reference) sum += ((image[i] / 255) ** 2.2 - value) ** 2;
      return Math.sqrt(sum / reference.length);
    }
    r.resize(width, rows);
    state.mode = 0;
    state.reflections = true;
    r.setScene(testScene, profile);
    r.draw(state);
    const sharp = rms((await readFrame(r)).data);
    const image = r.image;
    const bytes = r.memoryBytes.screen;
    r.setScene(testScene, { ...profile, glossy: true });
    if (!r.hasGloss || !r.glossImage) throw Error('Missing rough reflection target');
    if (r.image !== image || r.memoryBytes.screen !== bytes + 8 * width * rows)
      throw Error('Unexpected new targets for rough reflections');
    r.draw(state);
    const frame = (await readFrame(r)).data;
    const first = rms(frame);
    for (let i = 1; i < 8; i++) r.draw(state);
    const settled = rms((await readFrame(r)).data);
    const stats = { checked, sharp, first, settled };
    if (!(first < sharp && settled < first && settled < 0.05))
      throw Error('Rough reflection error ' + JSON.stringify(stats));
    // Move the sun while its intensity stays zero. Repeated history
    // resets must not make a fixed reflected strip flicker.
    let change = 0;
    for (let j = 0; j < 8; j++) {
      const angle = (j + 1) * 0.01;
      state.lighting.sun = [Math.sin(angle), Math.cos(angle), 0];
      r.draw(state);
      const next = (await readFrame(r)).data;
      for (let i = 0; i < next.length; i += 4) change += (frame[i] - next[i]) ** 2;
    }
    stats.resetRMS = Math.sqrt(change / (width * rows * 8));
    if (stats.resetRMS > 0.01) throw Error('Flickering reflection ' + JSON.stringify(stats));
    state.lighting.emission = 0;
    r.draw(state);
    const off = (await readFrame(r)).data;
    for (let i = 0; i < off.length; i += 4) if (off[i] > 2) throw Error('Retained glossy history');
    r.setScene(scene, { ...profile, glossy: true });
    if (r.hasGloss || r.glossImage || r.image !== image || r.memoryBytes.screen !== bytes)
      throw Error('Unused glossy target');
    r.draw(state);
    return stats;
  } finally {
    r.destroy();
  }
}
