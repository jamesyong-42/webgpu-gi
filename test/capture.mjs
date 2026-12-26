// Render faithful JPEG stills for the no-WebGPU viewer. This uses the same
// browser renderer and camera presets as the interactive app.
import { inBrowser } from './browser.mjs';
import { scenes } from '../src/scenes.js';
const width = Number(process.env.WIDTH || 1440);
const height = Math.round((width * 9) / 16);
const samples = Number(process.env.SAMPLES || 8);
const names = ['direct', 'full', 'indirect'];

await inBrowser(
  async (page, url) => {
    await page.goto(url + 'src/math.js');
    await page.evaluate(
      async ({ width, height }) => {
        const { createRenderer, profiles } = await import('/src/renderer.js');
        const { scenes, initialState } = await import('/src/scenes.js');
        const canvas = document.createElement('canvas');
        document.body.style = 'margin:0;overflow:hidden';
        document.body.replaceChildren(canvas);
        const r = await createRenderer(canvas);
        globalThis.prepare = async (index) => {
          const scene = scenes[index];
          const state = initialState(scene);
          r.setScene(scene, profiles.balanced);
          r.resize(width, height);
          while (!r.settled) {
            r.draw(state, { computeOnly: true });
            await r.device.queue.onSubmittedWorkDone();
          }
          globalThis.capture = async (mode, samples) => {
            state.mode = mode;
            for (let i = 0; i < samples; i++) {
              r.draw(state);
              await r.device.queue.onSubmittedWorkDone();
            }
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          };
        };
      },
      { width, height }
    );
    for (const [i, { id }] of scenes.entries()) {
      if (process.env.SCENE && id !== process.env.SCENE) continue;
      console.log(new Date().toISOString(), id, 'solving');
      await page.evaluate((i) => globalThis.prepare(i), i);
      for (const mode of [1, 0, 2]) {
        const path = 'assets/' + id + '-' + names[mode] + '.jpg';
        console.log(new Date().toISOString(), path);
        await page.evaluate(({ mode, samples }) => globalThis.capture(mode, samples), { mode, samples });
        await page.screenshot({ path, quality: 94 });
      }
    }
  },
  { width, height, hardware: process.env.HARDWARE === '1' }
);
