// Compare the same sequence of edits against a full redraw on the same
// device. Read HDR before bloom as well as the actual displayed pixels.
export async function validateEdits() {
  const { createRenderer, profiles } = await import('/src/renderer.js');
  const { scenes, initialState } = await import('/src/scenes.js');
  const { readFrame } = await import('/src/save.js');
  const r = await createRenderer(document.createElement('canvas'));
  const scene = scenes.find((s) => s.id === 'nocturne');
  const width = 127,
    height = 73;
  const d = r.device;
  const bytesPerRow = 1024;
  const buffer = d.createBuffer({
    size: height * bytesPerRow,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const stats = { pixels: 0, skipped: 0, strips: 0, glossyStrips: 0 };
  const changes = [
    { mode: 3 },
    { split: 0.52 },
    { split: 0.5 },
    { split: 0.501 },
    { split: 0.96 },
    { split: 0.95 },
    { split: 0.04 },
    { split: 0.05 },
    { split: 0.42, exposure: 1.1 },
    { exposure: 1.5 },
    { haze: 0.03 },
    { glow: 0.42 },
    { glow: 0 },
    { glow: 0.12 },
    { reflections: false },
    { split: 0.58 },
    { mode: 1 },
    { reflections: true },
    { exposure: 0.92 },
    {}, // a new projection sample invalidates the HDR image
    { exposure: 0.87 },
    { lighting: { ...initialState(scene).lighting, intensity: [2, 1.5, 1] } },
  ];
  const update = r.updateUniforms.bind(r);
  let submitted;
  r.updateUniforms = (...args) => (submitted = update(...args));
  async function snapshot() {
    const cmd = d.createCommandEncoder();
    cmd.copyTextureToBuffer({ texture: r.image.texture }, { buffer, bytesPerRow }, [width, height]);
    d.queue.submit([cmd.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const hdr = new Uint16Array(buffer.getMappedRange()).slice();
    buffer.unmap();
    return { hdr, screen: (await readFrame(r)).data };
  }
  try {
    for (const glossy of [false, true]) {
      const frames = [];
      for (const control of [false, true]) {
        const state = initialState(scene);
        // Preallocate the full shadow texture on the control path. Keep
        // actual illumination identical until the final edit enables sun.
        const allocation = control ? { ...scene, light: { ...scene.light, intensity: [1, 1, 1] } } : scene;
        r.setScene(allocation, {
          ...profiles.eco,
          density: 1,
          shadow: 128,
          sunRadius: glossy ? profiles.balanced.sunRadius : 0,
          batches: 2,
          haze: true,
          glossy,
        });
        r.resize(width, height);
        if (r.shadow.texture.width !== (control ? 128 : 1)) throw Error('Incorrect initial shadow size');
        const memory = r.memoryBytes.total;
        while (!r.settled) r.draw(state, { computeOnly: true });
        for (const [i, edit] of changes.entries()) {
          Object.assign(state, edit);
          if (control) r.previousCamera = null;
          if (!r.draw(state)) throw Error('Missing display update');
          const frame = await snapshot();
          const area = submitted.columns;
          if (!control) {
            frames.push(frame);
            if (!area) stats.skipped++;
            else if (area.right - area.left < width) {
              stats.strips++;
              if (area.left < area.start || area.end < area.right) stats.glossyStrips++;
            }
            continue;
          }
          if (!area || area.right - area.left !== width) throw Error('Control skipped shading');
          for (const channel of ['hdr', 'screen']) {
            const a = frame[channel],
              b = frames[i][channel];
            const stride = channel === 'hdr' ? bytesPerRow / 2 : width * 4;
            for (let y = 0; y < height; y++)
              for (let j = 0; j < width * 4; j++) {
                const p = y * stride + j;
                if (a[p] !== b[p])
                  throw Error(channel + ' mismatch at edit ' + i + ', index ' + p + ', glossy ' + glossy);
              }
          }
          stats.pixels += width * height;
        }
        if (r.shadow.texture.width !== 128) throw Error('Missing sun shadow map');
        const expected = control ? 0 : 4 * (128 * 128 - 1);
        if (r.memoryBytes.total - memory !== expected) throw Error('Incorrect shadow allocation');
      }
    }
    if (stats.skipped !== 12 || stats.strips < 14 || stats.glossyStrips < 6)
      throw Error('Insufficient reuse ' + JSON.stringify(stats));
    return stats;
  } finally {
    buffer.destroy();
    r.destroy();
  }
}
