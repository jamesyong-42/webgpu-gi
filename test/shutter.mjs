// The GPU test and the comparison plot share the same physical fixture.
// Keep this function self-contained for Playwright serialization.
export async function measureShutter(prefix = '') {
  const { createRenderer } = await import(prefix + '/src/renderer.js');
  const { sceneBuilder } = await import('/src/geometry.js');
  const errors = [];
  const r = await createRenderer(document.createElement('canvas'), {
    onError: (e) => errors.push(e.message),
  });
  const d = r.device;
  const black = { albedo: [0, 0, 0] };
  const profile = { density: 8, shadow: 128, haze: false };
  const bounds = { center: [0, 0, 0], radius: 3 };
  const state = {
    camera: { target: [0, 0, 0], yaw: 0, pitch: 0, radius: 1, fov: 50 },
    lighting: { sun: [0, 1, 0], skyColor: [0, 0, 0], intensity: [0, 0, 0], sky: 0, emission: 1 },
    mode: 1,
    split: 0.5,
    exposure: 1,
    glow: 0,
    haze: 0,
    reflections: true,
  };
  function corner(x, y) {
    function g(u, v) {
      const h = Math.sqrt(1 + u * u);
      return (u * Math.atan(v / h)) / h;
    }
    return (g(x, y) + g(y, x)) / (2 * Math.PI);
  }
  // A moving black shutter reveals and covers an area light twice in
  // lockstep with the 24-batch repair cycle, then once more at 1/8 speed.
  // Evaluate every moving step against the analytically visible rectangle.
  const response = [];
  for (const steps of [12, 96]) {
    const b = sceneBuilder();
    const pivot = [-1.25, 0.501, 0];
    b.box([0, -0.05, 0], [0.4, 0.1, 0.4], black, { faces: 8, density: 5 });
    b.box([0.1, 1.011, 0], [0.3, 0.02, 1.2], { ...black, emission: [4, 0, 0] }, { faces: 4 });
    b.box(pivot, [2, 0.00002, 2], black, { faces: 0 });
    const motion = { first: 2, count: 1, pivot, translation: [1.25, 0, 0], angle: 0 };
    r.setScene({ objects: b.objects, bounds, motion }, { ...profile, batches: 24, areaLights: true });
    state.motion = 0;
    while (!r.settled) r.draw(state, { computeOnly: true });
    const [x, y, w, h] = r.atlas.cards.slice(12, 16);
    if (w !== 16 || h !== 16) throw Error('Unexpected shutter receiver');
    const frames = steps === 12 ? 48 : 192;
    // Capture the whole sweep in one readback. Each 16-pixel row has a
    // 256-byte pitch. The first frame provides the open-light control.
    const stride = 256 * h;
    const data = d.createBuffer({
      size: stride * (frames + 1),
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const pose = (i) => 0.48 * (1 - Math.abs((i % (2 * steps)) / steps - 1));
    for (let i = 0; i <= frames; i++) {
      state.motion = pose(i);
      if (i && !r.draw(state, { computeOnly: true })) throw Error('Lost a shutter step');
      const cmd = d.createCommandEncoder();
      cmd.copyTextureToBuffer(
        { texture: r.indirect[r.index].texture, origin: [x, y, 0] },
        { buffer: data, offset: i * stride, bytesPerRow: 256 },
        [w, h]
      );
      d.queue.submit([cmd.finish()]);
    }
    await data.mapAsync(GPUMapMode.READ);
    const view = new DataView(data.getMappedRange());
    let squared = 0,
      energy = 0,
      meanSquared = 0,
      open = 0,
      closed = 0,
      restored = Infinity;
    const ideal = [],
      measured = [];
    for (let i = 0; i <= frames; i++) {
      // The shutter is halfway to the emitter from the offset ray origin.
      const edge = -0.25 + 1.25 * pose(i);
      let sum = 0,
        expected = 0;
      for (let row = 0; row < h; row++) {
        const v = (row - 7.5) * 0.025;
        const extent = (u) => corner(u, 0.6 - v) - corner(u, -0.6 - v);
        for (let col = 0; col < w; col++) {
          const u = (col - 7.5) * 0.025;
          const hi = 0.25 - u,
            lo = Math.min(hi, Math.max(-0.05 - u, 2 * (edge - u)));
          const target = 4 * (extent(hi) - extent(lo));
          const sample = view.getFloat16(i * stride + row * 256 + col * 8, true);
          expected += target;
          sum += sample;
          if (i) {
            squared += (sample - target) ** 2;
            energy += target ** 2;
          }
        }
      }
      ideal.push(expected / (w * h));
      measured.push(sum / (w * h));
      if (!i) {
        open = expected;
        if (!(Math.abs(sum / open - 1) < 0.03)) throw Error('Open shutter failed the analytic check');
        continue;
      }
      meanSquared += (sum - expected) ** 2 / (w * h);
      if (i % (2 * steps) === steps) closed = Math.max(closed, sum / open);
      if (i % (2 * steps) === 0) restored = Math.min(restored, sum / open);
    }
    data.destroy();
    const error = Math.sqrt(squared / energy),
      meanError = Math.sqrt(meanSquared / energy);
    response.push({ steps, error, meanError, closed, restored, ideal, measured });
  }
  r.destroy();
  if (errors.length) throw Error(errors.join('\n'));
  return response;
}
