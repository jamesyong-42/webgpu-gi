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
    const { scenes } = await import('/src/scenes.js');
    const { benchmark, softwareAdapter } = await import('/src/benchmark.js');
    const scene = scenes.find((s) => s.id === id);
    if (!scene || !Object.hasOwn(profiles, quality)) throw Error('Unknown scene or profile');
    const canvas = document.createElement('canvas');
    document.body.replaceChildren(canvas);
    const renderer = await createRenderer(canvas, { onTiming: () => {} });
    try {
      if (hardware && softwareAdapter(renderer.adapterInfo))
        throw Error('Hardware requested but only a software adapter is available');
      const results = await benchmark(renderer, {
        scene,
        profile: profiles[quality],
        quality,
        width,
        height,
        samples,
      });
      return { ...results, forcedSoftware: !hardware };
    } finally {
      renderer.destroy();
    }
  }, opts);
  console.log(JSON.stringify(report, null, 2));
}, opts);
