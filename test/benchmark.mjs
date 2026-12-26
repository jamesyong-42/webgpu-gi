import { inBrowser } from './browser.mjs';

const hardware = process.env.HARDWARE === '1';
const opts = {
  hardware,
  width: Number(process.env.WIDTH || (hardware ? 1280 : 320)),
  height: Number(process.env.HEIGHT || (hardware ? 720 : 180)),
  id: process.env.SCENE || 'cornell',
  samples: Number(process.env.SAMPLES || (hardware ? 120 : 16)),
  quality: process.env.QUALITY || (hardware ? 'balanced' : 'eco'),
};

await inBrowser(async (page, url) => {
  await page.goto(url + 'src/math.js');
  const report = await page.evaluate(async ({ id, quality, width, height, samples, hardware }) => {
    const { createRenderer, profiles } = await import('/src/renderer.js');
    const { scenes, initialState, lightAt } = await import('/src/scenes.js');
    const scene = scenes.find((s) => s.id === id);
    if (!scene || !Object.hasOwn(profiles, quality)) throw Error('Unknown scene or profile');
    const canvas = document.createElement('canvas');
    document.body.replaceChildren(canvas);
    const gpu = [];
    const renderer = await createRenderer(canvas, { onTiming: (t) => gpu.push(t) });
    const info = renderer.adapterInfo;
    if (
      hardware &&
      (info.isFallbackAdapter || /swiftshader|llvmpipe/i.test(info.description + ' ' + info.architecture))
    )
      throw Error('Hardware requested but only a software adapter is available');
    renderer.setScene(scene, profiles[quality]);
    renderer.resize(width, height);
    const state = initialState(scene);
    const frame = async (rebuildAll = false) => {
      const start = performance.now();
      if (!renderer.draw(state, { rebuildAll })) throw Error('Unexpected idle sample');
      await renderer.device.queue.onSubmittedWorkDone();
      const elapsed = performance.now() - start;
      await renderer.timer?.completion;
      return elapsed;
    };
    const distribution = (values) => {
      if (!values.length) return null;
      const sorted = values.sort((a, b) => a - b);
      const pct = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
      return { count: values.length, median: pct(0.5), p95: pct(0.95) };
    };
    const warmup = [];
    while (!renderer.idle) warmup.push(await frame());
    const results = {
      adapter: [info.vendor, info.architecture, info.description].filter(Boolean),
      forcedSoftware: !hardware,
      scene: id,
      quality,
      width,
      height,
      texels: renderer.atlas.texels,
      linkedRaysPerTexel: renderer.active * 4,
      coldStartMs: distribution(warmup),
    };
    for (const phase of ['camera', 'relight', 'motion', 'motionReference']) {
      const elapsed = [];
      for (let i = 0; i < samples + 2; i++) {
        if (phase === 'camera') state.camera.yaw += 0.1;
        if (phase === 'relight') {
          const angle = state.lighting.angle + 0.4;
          const emission = id === 'nocturne' ? state.lighting.emission + 0.01 : 1;
          state.lighting = lightAt({ ...state.lighting, angle, emission });
        }
        if (phase.startsWith('motion')) state.motion = (i + 1) / (samples + 4);
        const ms = await frame(phase === 'motionReference');
        if (i === 1) gpu.length = 0;
        if (i >= 2) elapsed.push(ms);
      }
      const passNames = new Set(gpu.flatMap((s) => Object.keys(s)));
      results[phase] = {
        completedFrameMs: distribution(elapsed),
        summedPassMs: distribution(gpu.map((t) => Object.values(t).reduce((a, b) => a + b, 0))),
        passesMs: Object.fromEntries(
          [...passNames].map((k) => [k, distribution(gpu.map((t) => t[k] ?? 0))])
        ),
      };
    }
    renderer.destroy();
    return results;
  }, opts);
  console.log(JSON.stringify(report, null, 2));
}, opts);
