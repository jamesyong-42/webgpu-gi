// Runs inside Chromium. Read unclamped, unfiltered irradiance / pi directly
// from the same RGBA16F texture used by the next Jacobi sweep.
export async function validateTransport() {
  const { createRenderer } = await import('/src/renderer.js');
  const { sceneBuilder } = await import('/src/geometry.js');
  const errors = [];
  const r = await createRenderer(document.createElement('canvas'), {
    onError: (e) => errors.push(e.message),
  });
  const d = r.device;
  const profile = { density: 8, batches: 32, shadow: 128, haze: false };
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
  const stats = {};
  function check(value, expected, eps, message) {
    if (!Number.isFinite(value) || Math.abs(value - expected) > eps)
      throw Error(message + ' expected ' + expected + ' ± ' + eps + ', got ' + value);
  }
  function walls(make) {
    const b = sceneBuilder();
    for (let axis = 0; axis < 3; axis++) {
      for (const sign of [-1, 1]) {
        const c = [0, 0, 0],
          size = [2, 2, 2];
        c[axis] = sign * 1.05;
        size[axis] = 0.1;
        b.box(c, size, make(sign, axis), { faces: 1 << (2 * axis + (sign < 0 ? 1 : 0)) });
      }
    }
    return { objects: b.objects, bounds };
  }
  async function read() {
    const { width, height, cards } = r.atlas;
    const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
    const data = d.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const cmd = d.createCommandEncoder();
    cmd.copyTextureToBuffer({ texture: r.indirect[r.index].texture }, { buffer: data, bytesPerRow }, [
      width,
      height,
    ]);
    d.queue.submit([cmd.finish()]);
    await data.mapAsync(GPUMapMode.READ);
    const view = new DataView(data.getMappedRange());
    const out = [];
    for (let i = 0; i < cards.length; i += 4) {
      const [x, y, w, h] = cards.subarray(i, i + 4);
      if (!w) continue;
      const card = [];
      for (let j = 0; j < h; j++)
        for (let k = 0; k < w; k++) {
          const base = (y + j) * bytesPerRow + (x + k) * 8;
          card.push([0, 2, 4].map((offset) => view.getFloat16(base + offset, true)));
        }
      out.push(card);
    }
    data.destroy();
    return out;
  }
  function advance(n, replace = true) {
    for (let i = 0; i < n; i++) r.draw(state, { computeOnly: true, forceSolve: true, replace });
  }
  function maximum(cards, expected) {
    let result = 0;
    for (const card of cards)
      for (const rgb of card)
        for (let j = 0; j < 3; j++) result = Math.max(result, Math.abs(rgb[j] - expected[j]));
    return result;
  }

  const rho = [0.5, 0.75, 0.25],
    target = [1, 0.5, 0.75];
  const uniform = walls(() => ({ albedo: rho, emission: [0.5, 0.125, 0.5625] }));
  r.setScene(uniform, profile);
  let steps = 0;
  for (const step of [1, 2, 4, 16]) {
    advance(step - steps);
    steps = step;
    const expected = target.map((v, i) => v * (1 - rho[i] ** step));
    const error = maximum(await read(), expected);
    check(error, 0, 0.003, 'uniform sweep ' + step);
    stats['sweep' + step] = error;
  }
  state.lighting.emission = 0;
  advance(1, false);
  check(maximum(await read(), [0, 0, 0]), 0, 1e-5, 'black after emitter off');
  state.lighting.emission = 1;
  // Include the production history weights and stop condition, as well as
  // the exact replacement sweeps above.
  r.setScene(uniform, profile);
  while (!r.settled) r.draw(state, { computeOnly: true });
  stats.production = maximum(await read(), target);
  check(stats.production, 0, 0.002, 'settled history');
  // A sealed room with inward-facing cards has no sky or unallocated
  // endpoints. Include edge hits on very thin walls in this assertion.
  const links = d.createBuffer({
    size: r.links.size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const copy = d.createCommandEncoder();
  copy.copyBufferToBuffer(r.links, 0, links, 0, links.size);
  d.queue.submit([copy.finish()]);
  await links.mapAsync(GPUMapMode.READ);
  const packed = new Uint32Array(links.getMappedRange());
  stats.sealed = packed.length;
  for (const link of packed) if ((link & 0x7fff7fff) < 65536) throw Error('Escaped ray in a closed room');
  links.destroy();
  const agedLinks = r.active;
  state.lighting.emission = 0.97;
  advance(1, false);
  check(r.active, agedLinks, 0, 'emission edit should retain visibility');
  const [[sample]] = await read();
  check(sample[0], 0.99, 0.03, 'small emission adjustment should preserve higher bounces');
  state.lighting.emission = 1;
  const varied = walls((sign) => {
    const albedo = sign > 0 ? [0.75, 0.25, 0.5] : [0.25, 0.5, 0.75];
    return { albedo, emission: target.map((x, i) => x * (1 - albedo[i])) };
  });
  r.setScene(varied, profile);
  advance(32);
  stats.varied = maximum(await read(), target);
  check(stats.varied, 0, 0.004, 'varied wall equilibrium');

  // A white ceiling emits onto a neutral receiver at -Z. A colored wall at
  // +Z can tint that receiver only after an additional surface interaction.
  const originalCamera = state.camera;
  const meanRGB = (card) =>
    [0, 1, 2].map((k) => card.reduce((sum, pixel) => sum + pixel[k], 0) / card.length);
  r.resize(128, 128);
  for (const tinted of [false, true]) {
    const box = walls((sign, axis) => {
      if (axis === 1 && sign > 0) return { albedo: [0, 0, 0], emission: [1, 1, 1] };
      if (axis === 2 && sign > 0) return { albedo: tinted ? [0.8, 0.05, 0.05] : [0.8, 0.8, 0.8] };
      if (axis === 2) return { albedo: [0.75, 0.75, 0.75] };
      return { albedo: [0, 0, 0] };
    });
    r.setScene(box, profile);
    state.camera = { ...originalCamera, radius: 0.5, target: [0, 0, -0.5] };
    advance(1);
    const initial = meanRGB((await read())[4]);
    check(initial[0], initial[1], 0.00001, 'first bounce should be white');
    while (!r.settled) r.draw(state, { computeOnly: true });
    // Both camera positions are at the origin. First face the receiver,
    // then turn 180 degrees to put the reflecting wall in the frame.
    const steps = r.steps;
    r.draw(state);
    const outside = (await read())[4];
    state.camera = { ...state.camera, yaw: 180, target: [0, 0, 0.5] };
    r.draw(state);
    const inside = (await read())[4];
    check(r.steps, steps, 0, 'camera turn should not relight');
    for (let j = 0; j < inside.length; j++)
      for (let k = 0; k < 3; k++) check(inside[j][k], outside[j][k], 0, 'offscreen color bleed');
    const mean = meanRGB(outside);
    if (tinted) {
      if (mean[0] - mean[1] < 0.01) throw Error('missing red bounce on white receiver');
      check(mean[0], stats.neutral[0], 0.00001, 'red channel unchanged by green and blue absorption');
      stats.tinted = mean;
    } else {
      check(mean[0], mean[1], 0.00001, 'neutral wall gives neutral bounce');
      stats.neutral = mean;
    }
  }
  state.camera = originalCamera;

  // Six black interior walls share atlas edges with a bright panel on
  // the outside of the sealed chamber. No light can reach the interior.
  const sealed = walls(() => ({ albedo: [0, 0, 0] }));
  const exterior = sceneBuilder();
  exterior.box([0, 1.5, 0], [2, 0.1, 2], { albedo: [0, 0, 0], emission: [64, 64, 64] }, { faces: 8 });
  sealed.objects.push(...exterior.objects);
  stats.edgeLeak = 0;
  for (const density of [8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]) {
    r.setScene(sealed, { ...profile, density, batches: 2 });
    advance(2);
    const chamber = (await read()).slice(0, 6);
    const leak = maximum(chamber, [0, 0, 0]);
    check(leak, 0, 1e-5, 'exterior emitter leaking through atlas at density ' + density);
    stats.edgeLeak = Math.max(stats.edgeLeak, leak);
  }

  // Alternating black and emissive walls have constant outgoing light.
  // An animated box either stays outside the room, or covers part of
  // the interior with a fixed pose. Motion invalidates each batch as in
  // the viewer, but the true solution stays constant over the cycle.
  for (const outside of [true, false]) {
    const room = walls((sign) => ({
      albedo: [0, 0, 0],
      emission: sign > 0 ? [1, 1, 1] : [0, 0, 0],
    }));
    const shutter = sceneBuilder();
    const pivot = [outside ? 4 : 0, 0, 0];
    shutter.box(pivot, [0.65, 1.4, 0.7], { albedo: [0, 0, 0] }, { faces: 0 });
    room.objects.push(...shutter.objects);
    room.motion = { first: 6, count: 1, pivot, translation: [outside ? 2 : 0, 0, 0], angle: 0 };
    const batches = 6;
    state.motion = 0;
    r.setScene(room, { ...profile, batches });
    advance(batches);
    async function cycle(move) {
      const samples = [];
      for (let i = 0; i < batches; i++) {
        if (move) state.motion = (i + 1) / batches;
        advance(1);
        samples.push((await read()).flat().map((rgb) => rgb[0]));
      }
      const mean = samples[0].map((_, k) => samples.reduce((s, row) => s + row[k], 0) / batches);
      let squared = 0;
      for (const row of samples) for (let k = 0; k < row.length; k++) squared += (row[k] - mean[k]) ** 2;
      return { mean, rms: Math.sqrt(squared / (mean.length * batches)) };
    }
    const reference = await cycle(false);
    const moving = await cycle(true);
    const error = Math.max(...moving.mean.map((v, i) => Math.abs(v - reference.mean[i])));
    check(error, 0, 0.001, 'cycle mean with a moving assembly');
    check(moving.rms, 0, outside ? 0.00001 : 0.09, 'motion-induced temporal variation');
    stats[outside ? 'outside' : 'mixed'] = { rms: moving.rms, error };
  }
  state.motion = 0;

  // Analytic parallel-panel form factor. Use the actual offset of each
  // sample origin. Compare tile means and count every direction once.
  function corner(x, y) {
    function g(u, v) {
      const h = Math.sqrt(1 + u * u);
      return (u * Math.atan(v / h)) / h;
    }
    return (g(x, y) + g(y, x)) / (2 * Math.PI);
  }
  const black = { albedo: [0, 0, 0] };
  for (const [name, coverage] of [
    ['open', 0],
    ['half', 0.5],
    ['blocked', 1],
  ]) {
    const b = sceneBuilder();
    b.box([0, -0.05, 0], [0.4, 0.1, 0.4], black, { faces: 8, density: 5 });
    b.box([0, 1.051, 0], [2, 0.1, 2], { ...black, emission: [1, 1, 1] }, { faces: 4 });
    if (coverage)
      b.box([coverage === 0.5 ? -0.5 : 0, 0.5, 0], [coverage * 2, 0.001, 2], black, { faces: 0 });
    const motion = { first: 2, count: 1, pivot: [0, 0.5, 0], translation: [4, 0, 0], angle: 0 };
    r.setScene({ objects: b.objects, bounds, motion: coverage === 1 ? motion : null }, profile);
    advance(32);
    // Each gather visits four successive batches, wrapping after eight
    // sweeps. With a black receiver there is no multi-bounce contribution.
    let value = 0;
    for (let i = 0; i < 8; i++) {
      advance(1);
      const [tile] = await read();
      value += tile.reduce((sum, rgb) => sum + rgb[0], 0) / (8 * tile.length);
    }
    let expected = 0;
    for (let i = 0; i < 16; i++)
      for (let j = 0; j < 16; j++) {
        const x = (i - 7.5) * 0.025,
          y = (j - 7.5) * 0.025;
        expected +=
          (corner(1 - x, 1 - y) - corner(-1 - x, 1 - y) - corner(1 - x, -1 - y) + corner(-1 - x, -1 - y)) /
          256;
      }
    expected *= 1 - coverage;
    check(value, expected, coverage === 1 ? 1e-6 : 0.02, name + ' panel');
    stats[name] = { value, expected };
    if (!coverage) {
      // Starting without history, the last full gather must match an
      // explicit average of every stored direction in this linear fixture.
      r.setScene({ objects: b.objects, bounds }, profile);
      while (!r.settled) r.draw(state, { computeOnly: true });
      const [samples] = await read();
      stats.settledPanel = meanRGB(samples)[0];
      check(stats.settledPanel, value, 0.0005, 'complete stationary gather');
    }
    if (coverage === 1) {
      state.motion = 1;
      advance(1);
      check(r.active, 1, 0, 'moving blocker should invalidate visibility');
      advance(31);
      let exposed = 0;
      for (let i = 0; i < 8; i++) {
        advance(1);
        const [tile] = await read();
        exposed += tile.reduce((sum, rgb) => sum + rgb[0], 0) / (8 * tile.length);
      }
      check(exposed, stats.open.expected, 0.02, 'moving blocker away restores incident light');
      stats.unblocked = exposed;
      state.motion = 0;
      advance(1);
      check(maximum(await read(), [0, 0, 0]), 0, 0.001, 'moving blocker back removes light');
    }
  }
  // A narrow, off-axis emitter challenges cosine sampling. Integrate its
  // solid angle per texel with the signed-corner formula above. An opaque
  // shutter midway along the path clips the emitter at x = 2*edge - x0.
  stats.strips = [];
  for (const shutter of ['open', 'half', 'blocked']) {
    const b = sceneBuilder();
    const center = 0.24,
      radiance = 10;
    b.box([0, -0.05, 0], [0.4, 0.1, 0.4], black, { faces: 8, density: 5 });
    b.box([center, 1.011, 0], [0.12, 0.02, 1.2], { ...black, emission: [radiance, 0, 0] }, { faces: 4 });
    const edge = shutter === 'blocked' ? 1 : center / 2;
    if (shutter !== 'open') b.box([edge - 1, 0.501, 0], [2, 0.00002, 2], black, { faces: 0 });
    const expected = [];
    for (let j = 0; j < 16; j++)
      for (let i = 0; i < 16; i++) {
        const x = (i - 7.5) * 0.025,
          z = (j - 7.5) * 0.025;
        const hi = center + 0.06 - x;
        const lo = Math.min(
          hi,
          Math.max(center - 0.06 - x, shutter === 'open' ? -Infinity : 2 * (edge - x))
        );
        const extent = (u) => corner(u, 0.6 - z) - corner(u, -0.6 - z);
        expected.push(radiance * (extent(hi) - extent(lo)));
      }
    for (const batches of [12, 24]) {
      const row = { shutter, rays: batches * 4 };
      for (const areaLights of [false, true]) {
        r.setScene({ objects: b.objects, bounds }, { ...profile, batches, areaLights });
        while (!r.settled) r.draw(state, { computeOnly: true });
        const [tile] = await read();
        if (tile.length !== expected.length) throw Error('Wrong test receiver density');
        let sum = 0,
          bias = 0,
          zeros = 0;
        for (const [index, [v, g, blue]] of tile.entries()) {
          const err = v - expected[index];
          check(g + blue, 0, 0, 'stray color in red emitter test');
          sum += err * err;
          bias += err;
          if (v === 0 && expected[index] > 0.05) zeros++;
        }
        const metrics = { rmse: Math.sqrt(sum / tile.length), bias: bias / tile.length, zeros };
        row[areaLights ? 'mis' : 'cosine'] = metrics;
        if (shutter === 'blocked') check(metrics.rmse, 0, 0, 'occluded panel');
        if (areaLights) {
          if (shutter === 'open' && batches === 24) {
            // In a black room the exact transport scales with the single
            // emitter. Check immediate response in both directions, then a cut.
            const base = meanRGB(tile)[0];
            let peak = 0;
            for (const direction of [-1, 1]) {
              for (let i = 0; i < 12; i++) {
                state.lighting.emission += direction * 0.05;
                r.draw(state, { computeOnly: true });
                const value = meanRGB((await read())[0])[0];
                const ratio = value / (state.lighting.emission * base);
                peak = Math.max(peak, Math.abs(ratio - 1));
                check(r.active, batches, 0, 'emission must preserve visibility');
              }
            }
            stats.emissionPeakRelativeError = peak;
            check(peak, 0, 0.025, 'response to a ramp in panel brightness');
          }
          state.lighting.emission = 0;
          advance(1, false);
          check(maximum(await read(), [0, 0, 0]), 0, 0, 'weighted panel emitter off');
          state.lighting.emission = 1;
        }
      }
      if (
        shutter !== 'blocked' &&
        !(row.mis.rmse < 0.65 * row.cosine.rmse && Math.abs(row.mis.bias) < 0.01)
      )
        throw Error('Poor area light estimate ' + JSON.stringify(row));
      stats.strips.push(row);
    }
  }
  // The sky has identical red and green channels. A red panel illuminates
  // a black receiver. R - G isolates that panel, and G isolates the sky.
  // Repeat the same cycle as the 24 batches to expose accumulating drift.
  stats.mixedSources = [];
  for (const enabled of [false, true]) {
    const b = sceneBuilder();
    b.box([0, -0.05, 0], [0.4, 0.1, 0.4], black, { faces: 8, density: 5 });
    b.box([0.24, 1.011, 0], [0.12, 0.02, 1.2], { ...black, emission: [10, 0, 0] }, { faces: 4 });
    r.setScene({ objects: b.objects, bounds }, { ...profile, batches: 24, areaLights: true });
    state.lighting = {
      sun: [0, 1, 0],
      intensity: [0, 0, 0],
      skyColor: [0.91, 0.91, 0.98],
      sky: 0.038,
      emission: 1,
    };
    const step = () => r.draw(state, { computeOnly: true });
    while (!r.settled) step();
    const channels = async () => {
      const [tile] = await read();
      return [tile.map(([red, green]) => red - green), tile.map(([, green]) => green)];
    };
    const initial = await channels();
    const peak = [
      { mean: 0, rms: 0 },
      { mean: 0, rms: 0 },
    ];
    for (let i = 1; i <= 192; i++) {
      const scale = 1 - 0.05 * Math.min(i % 24, 24 - (i % 24));
      state.lighting.emission = scale;
      if (!enabled) r.canUseControl = false;
      step();
      if (r.canUseControl !== enabled || r.active !== 24) throw Error('Incorrect panel tracking state');
      for (const [k, values] of (await channels()).entries()) {
        let power = 0,
          error = 0,
          sum = 0,
          difference = 0;
        for (const [j, value] of values.entries()) {
          const expected = initial[k][j] * (k === 0 ? scale : 1);
          power += expected ** 2;
          error += (value - expected) ** 2;
          sum += expected;
          difference += value - expected;
        }
        peak[k].mean = Math.max(peak[k].mean, Math.abs(difference / sum));
        peak[k].rms = Math.max(peak[k].rms, Math.sqrt(error / power));
      }
    }
    stats.mixedSources.push({ enabled, panel: peak[0], sky: peak[1] });
    if (enabled) {
      check(peak[0].mean, 0, 0.005, 'panel mean drift');
      check(peak[1].mean, 0, 0.005, 'independent sky mean drift');
      check(peak[0].rms, 0, 0.025, 'panel spatial drift');
      check(peak[1].rms, 0, 0.06, 'independent sky spatial drift');
      check(r.solveTarget - r.age, 2, 0, 'remaining panel sweeps');
      state.lighting.sky += 0.01;
      state.lighting.emission -= 0.05;
      step();
      if (r.canUseControl) throw Error('The sky also changed');
      state.lighting.emission = 0.05;
      step();
      while (!r.settled) step();
      state.lighting.emission = 0.08;
      step();
      if (r.canUseControl) throw Error('Excessive gain from a dim source');
    }
  }
  // Decouple temporal variation and response lag. On an isolated floor
  // only sky contributes to incoming diffuse light. A black patch just
  // above a very large floor sees the cosine-scaled reflected sun instead.
  const solar = (degrees) => {
    const t = (degrees * Math.PI) / 180;
    return [Math.sin(t), Math.cos(t), 0];
  };
  stats.sunMotion = [];
  for (const skyTest of [true, false])
    for (const enabled of [false, true]) {
      const current = () => {
        // Ablation uses the ordinary temporal blend on the same renderer.
        if (!enabled) r.canUseControl = false;
        r.draw(state, { computeOnly: true });
      };
      const b = sceneBuilder();
      const albedo = [0.75, 0.5, 0.25];
      const size = skyTest ? 2 : 512;
      b.box([0, -0.1, 0], [size, 0.2, size], { albedo }, { faces: 1 << 3 });
      if (!skyTest) b.box([0, 0.21, 0], [0.01, 0.02, 0.01], { albedo: [0, 0, 0] }, { faces: 1 << 2 });
      r.setScene(
        { objects: b.objects, bounds: { center: [0, 0, 0], radius: size } },
        { ...profile, density: 16 / size, batches: 24, slowSunBatches: 2 }
      );
      const horizon = [0.91, 0.91, 0.98];
      state.lighting = {
        intensity: [1, 1, 1],
        sun: solar(38),
        sky: +skyTest,
        skyColor: horizon,
        emission: 0,
      };
      while (!r.settled) current();
      for (const degrees of [0.4, 1]) {
        let error = 0,
          deltaError = 0,
          count = 0,
          peak = 0;
        let previous;
        for (let step = 0; step <= 24; step++) {
          const angle = 38 + degrees * Math.min(step, 24 - step);
          state.lighting.sun = solar(angle);
          if (step) {
            current();
            if (r.canUseControl !== enabled || r.active !== r.batches)
              throw Error('Unexpected solar control state');
          }
          // Sky radiance equals horizon * (0.605 + 0.495 y). The cosine
          // PDF has E[y]=2/3. In the second scene the sky is black.
          const target = skyTest
            ? horizon.map((x) => x * 0.935)
            : albedo.map((x) => x * state.lighting.sun[1]);
          const values = (await read()).at(-1).flat();
          const residual = values.map((x, i) => x - target[i % 3]);
          if (step) {
            for (const [i, v] of residual.entries()) {
              error += v * v;
              deltaError += (v - previous[i]) ** 2;
              peak = Math.max(peak, Math.abs(v));
              count++;
            }
          }
          previous = residual;
        }
        const rms = Math.sqrt(error / count);
        const change = Math.sqrt(deltaError / count);
        const base = stats.sunMotion.find((s) => s.skyTest === skyTest && s.degrees === degrees);
        stats.sunMotion.push({ skyTest, degrees, enabled, rms, change, peak });
        check(rms, 0, enabled ? base.rms * 0.75 : 0.03, 'sun motion error');
        check(change, 0, enabled ? base.change * 0.75 : 0.03, 'sun motion variation');
      }
      state.lighting.sky = 0;
      state.lighting.intensity = [0, 0, 0];
      state.lighting.sun = solar(38.4);
      current();
      check(maximum(await read(), [0, 0, 0]), 0, 0, 'source cut must clear solar control');
      if (r.canUseControl) throw Error('Stale control after a lighting cut');
    }
  await d.queue.onSubmittedWorkDone();
  r.destroy();
  if (errors.length) throw Error(errors.join('\n'));
  return stats;
}
