// Inspect the same resolved RGBA8 pixels that the frame exporter reads.
export async function validateReprojection() {
  const { createRenderer } = await import('/src/renderer.js');
  const { sceneBuilder } = await import('/src/geometry.js');
  const { readFrame } = await import('/src/save.js');
  const r = await createRenderer(document.createElement('canvas'));
  const b = sceneBuilder();
  const ink = (emission) => ({ albedo: [0, 0, 0], emission });
  // Coplanar stripes make excessive blur easy to measure. A green post in
  // front of the wall reveals newly visible background during a camera pan.
  for (let x = -25; x <= 25; x++)
    b.box([x * 0.14, 0, -0.05], [0.14, 6, 0.1], ink([x % 2 ? 0.9 : 0, 0, 0]), { faces: 32 });
  b.box([0, 0, 1.25], [0.68, 6, 0.2], ink([0, 0.9, 0]), { faces: 32 });
  const scene = { objects: b.objects, bounds: { center: [0, 0, 0], radius: 5 } };
  const profile = { density: 1, batches: 2, shadow: 64, haze: false };
  const state = {
    camera: { target: [0, 0, 0], radius: 3.5, fov: 50, yaw: 0, pitch: 4 },
    lighting: { sun: [0, 1, 0], skyColor: [0, 0, 0], intensity: [0, 0, 0], sky: 0, emission: 1 },
    mode: 0,
    split: 0.5,
    exposure: 1,
    haze: 0,
    glow: 0,
    reflections: false,
  };
  const setUp = () => {
    r.setScene(scene, profile);
    r.resize(192, 108);
    while (!r.settled) r.draw(state, { computeOnly: true });
  };
  const pixels = async () => (await readFrame(r)).data;
  let revealed = 0,
    maxTrail = 0;
  const control = [];
  async function pan(reproject) {
    setUp();
    let previous;
    for (let i = 0; i < 8; i++) {
      state.camera.target[0] = 0.047 * (i - 7);
      r.draw(state, { reproject });
      const image = await pixels();
      if (i > 0 && r.reprojected !== reproject) throw Error('Unexpected history state');
      if (!reproject) control.push(image);
      if (i > 0 && reproject) {
        for (let j = 1; j < image.length; j += 4)
          if (control[i - 1][j] > 190 && control[i][j] < 5) {
            revealed++;
            maxTrail = Math.max(maxTrail, image[j]);
          }
      }
      previous = image;
    }
    return previous;
  }
  const raw = await pan(false);
  const tracked = await pan(true);
  setUp();
  for (let i = 0; i < 8; i++) r.draw(state);
  const reference = await pixels();
  const error = (values) => {
    let squared = 0,
      count = 0;
    for (let j = 0; j < reference.length; j += 4) {
      // Evaluate the red wall separately from disocclusion rejection.
      if (reference[j + 1] || raw[j + 1]) continue;
      squared += (values[j] - reference[j]) ** 2;
      count++;
    }
    if (count < 12000) throw Error('Expected a visible striped wall');
    return Math.sqrt(squared / count);
  };
  const stats = { singleSample: error(raw), reprojected: error(tracked), revealed, maxTrail };
  if (revealed < 500 || maxTrail > 3) throw Error('Disocclusion trail ' + JSON.stringify(stats));
  if (!(stats.reprojected < stats.singleSample * 0.8))
    throw Error('Insufficient edge stability ' + JSON.stringify(stats));
  for (const change of [
    () => (state.camera.yaw += 30),
    () => (state.mode = 3),
    () => (state.split = 0.4),
    () => (state.exposure = 0.8),
    () => (state.lighting.emission = 0),
    () => r.resize(160, 90),
  ]) {
    change();
    r.draw(state);
    if (r.reprojected) throw Error('Camera cut or display change retained invalid history');
  }
  await r.device.queue.onSubmittedWorkDone();
  r.destroy();
  return stats;
}
