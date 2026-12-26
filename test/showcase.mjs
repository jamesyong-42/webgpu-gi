// Record actual WebGPU draws at evenly spaced animation times. The MP4's
// playback cadence is independent of the machine's rendering throughput.
import { inBrowser } from './browser.mjs';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
const fast = process.env.DRAFT === '1';
const directory = 'test/output/' + (fast ? 'draft' : 'showcase');
const width = fast ? 640 : 1280,
  height = Math.round((width * 9) / 16);
const frames = fast ? 3 : 96;
execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
await mkdir(directory, { recursive: true });
await inBrowser(
  async (page, url) => {
    await page.goto(url + 'src/math.js');
    await page.setContent(await readFile(new URL('./showcase.html', import.meta.url), 'utf8'));
    await page.evaluate(
      async ({ width, height, fast }) => {
        const { createRenderer, profiles } = await import('/src/renderer.js');
        const { scenes, initialState, lightAt } = await import('/src/scenes.js');
        const $ = (id) => document.getElementById(id);
        $('overlay').style.transform = 'scale(' + width / 1280 + ')';
        const canvas = document.querySelector('canvas');
        const r = await createRenderer(canvas);
        const profile = fast
          ? { ...profiles.eco, density: 2, batches: 4, shadow: 768, haze: true }
          : { ...profiles.eco, shadow: 2048, haze: true };
        const ease = (t) => t * t * (3 - 2 * t);
        const move = (t) => 0.4 * t + 0.6 * ease(t);
        function track(index, t) {
          const scene = scenes[index],
            state = initialState(scene),
            c = state.camera;
          const q = move(t);
          $('num').textContent = '0' + (index + 1);
          $('place').textContent = scene.name;
          $('split').hidden = index !== 1;
          $('value').hidden = index === 1;
          if (index === 0) {
            c.yaw = -19 + 14 * q;
            c.pitch = 3.1 + 3 * q;
            c.radius = 10.3 - 1.5 * q;
            state.lighting = lightAt({ ...scene.light, angle: -72 + 32 * q, elevation: 27 + 5 * q });
            $('caption').textContent = 'Sun angle';
            $('value').textContent = '−' + Math.round(-state.lighting.angle) + '°';
          } else if (index === 1) {
            c.yaw = -7 + 9 * q;
            c.radius = 7.5 - 0.5 * q;
            state.motion = 0.36 * ease(t);
            state.mode = 3;
            state.split = 0.83 - 0.65 * ease(t);
            $('split').style.left = 1280 * state.split - 1 + 'px';
            $('caption').textContent = 'Color bleeding';
          } else {
            c.radius = 8.95 - 2.6 * q;
            c.yaw = -9 + 12 * q;
            c.pitch = 3.5 - 2 * q;
            state.lighting = lightAt({
              ...scene.light,
              emission: 0.04 + 1.05 * ease(Math.min(1, t * 1.37)),
            });
            $('caption').textContent = 'Emission';
            $('value').textContent = state.lighting.emission.toFixed(2) + '×';
          }
          return state;
        }
        globalThis.prepare = async (index) => {
          r.setScene(scenes[index], profile);
          r.resize(width, height);
          const state = track(index, 0);
          while (!r.settled) {
            r.draw(state, { computeOnly: true });
            await r.device.queue.onSubmittedWorkDone();
          }
        };
        globalThis.render = async ({ index, t }) => {
          const state = track(index, t);
          if (!r.draw(state)) throw Error('No output');
          await r.device.queue.onSubmittedWorkDone();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        };
      },
      { width, height, fast }
    );
    for (const index of [0, 1, 2]) {
      console.log(new Date().toISOString(), 'preparing', index);
      await page.evaluate((index) => globalThis.prepare(index), index);
      for (let i = 0; i < frames; i++) {
        const n = index * frames + i;
        await page.evaluate((x) => globalThis.render(x), { index, t: i / (frames - 1) });
        const name = String(n).padStart(4, '0');
        await page.screenshot({ path: directory + '/shot' + name + '.png' });
        if (i % 8 === 0 || i === frames - 1) console.log(new Date().toISOString(), name);
      }
    }
  },
  { width, height, hardware: process.env.HARDWARE === '1' }
);

// Use a fixed frame count so earlier captures cannot add stale frames.
const out = directory + '.mp4';
execFileSync(
  'ffmpeg',
  [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-y',
    '-framerate',
    fast ? '3' : '24',
    '-i',
    directory + '/shot%04d.png',
    '-frames:v',
    String(3 * frames),
    '-vf',
    'scale=out_color_matrix=bt709,format=yuv420p',
    '-c:v',
    'libx264',
    '-crf',
    '17',
    '-preset',
    'slow',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-colorspace',
    'bt709',
    '-movflags',
    '+faststart',
    out,
  ],
  { stdio: 'inherit' }
);
console.log('Wrote ' + out);
