// Render the same workload in a pair of checkouts, swapping execution order
// every frame to reduce bias from temperature, clock rate and shared hosts.
import { inBrowser } from './browser.mjs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const directory = process.env.BASELINE;
if (!directory) throw Error('Set BASELINE to the local path of the comparison checkout');
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const revision = (cwd) =>
  git(cwd, 'rev-parse', 'HEAD') +
  (git(cwd, 'status', '--porcelain', '--untracked-files=no', 'src') ? ' (modified)' : '');
const hardware = process.env.HARDWARE === '1';
const params = {
  id: process.env.SCENE || 'cornell',
  width: Number(process.env.WIDTH || 320),
  height: Number(process.env.HEIGHT || 180),
  samples: Number(process.env.SAMPLES || 24),
  quality: process.env.QUALITY || 'eco',
  hardware,
};
if (![params.width, params.height, params.samples].every((n) => Number.isSafeInteger(n) && n > 0))
  throw Error('Bad dimensions or sample count');
const source = [revision(directory), revision('.')];
await inBrowser(async (page, url) => {
  await page.route(url + 'baseline/src/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice('/baseline/'.length);
    if (!/^src\/[a-zA-Z0-9_/-]+\.(js|wgsl)$/.test(file)) return route.abort();
    return route.fulfill({
      body: await readFile(resolve(directory, file)),
      contentType: file.endsWith('.js') ? 'text/javascript' : 'text/plain',
    });
  });
  await page.goto(url + 'src/math.js');
  const report = await page.evaluate(async ({ id, width, height, quality, samples, hardware }) => {
    const { distribution, softwareAdapter } = await import('/src/benchmark.js');
    const runs = [];
    for (const name of ['/baseline', '']) {
      const { scenes, initialState, lightAt } = await import(name + '/src/scenes.js');
      const { createRenderer, profiles } = await import(name + '/src/renderer.js');
      const scene = scenes.find((s) => s.id === id);
      if (!scene || !Object.hasOwn(profiles, quality)) throw Error('Unknown scene or profile');
      const r = await createRenderer(document.createElement('canvas'), { onTiming: () => {} });
      if (hardware && softwareAdapter(r.adapterInfo))
        throw Error('Requested hardware but detected fallback adapter');
      r.setScene(scene, profiles[quality]);
      r.resize(width, height);
      runs.push({ r, state: initialState(scene), lightAt });
    }
    const [a, b] = runs;
    if (
      a.r.atlas.texels !== b.r.atlas.texels ||
      a.r.batches !== b.r.batches ||
      a.r.profile.shadow !== b.r.profile.shadow ||
      a.r.adapterInfo?.vendor !== b.r.adapterInfo?.vendor ||
      a.r.adapterInfo?.architecture !== b.r.adapterInfo?.architecture
    )
      throw Error('Different cache sizes, shadows or adapters');
    const info = b.r.adapterInfo;
    const output = {
      adapter: [info?.vendor, info?.architecture, info?.description].filter(Boolean),
      software: softwareAdapter(info),
      texels: b.r.atlas.texels,
      linksPerTexel: b.r.batches * 4,
      shadowSize: b.r.profile.shadow,
      candidateMemoryBytes: b.r.memoryBytes,
    };
    const draw = async ({ r, state }) => {
      const start = performance.now();
      if (!r.draw(state)) throw Error('Unexpected idle frame');
      await r.device.queue.onSubmittedWorkDone();
      const elapsed = performance.now() - start;
      return { elapsed, passes: await r.timer?.completion };
    };
    const cold = [[], []];
    for (let i = 0; !a.r.idle || !b.r.idle; i++) {
      if (i > 256) throw Error('Failed to idle');
      for (const j of [i % 2, 1 - (i % 2)])
        if (!runs[j].r.idle) cold[j].push((await draw(runs[j])).elapsed);
    }
    output.startup = cold.map((x) => ({
      count: x.length,
      frameMs: distribution(x),
      sumMs: +x.reduce((s, n) => s + n, 0).toFixed(2),
    }));
    const describe = (rows) => {
      const names = new Set(rows.flatMap((x) => Object.keys(x.passes ?? {})));
      return {
        wallMs: distribution(rows.map((x) => x.elapsed)),
        passMedianMs: Object.fromEntries(
          Array.from(names, (k) => [k, distribution(rows.map((x) => x.passes?.[k] ?? 0)).median])
        ),
      };
    };
    for (const phase of ['camera', 'relight', 'motion']) {
      const logs = [[], []];
      for (let i = 0; i < samples + 4; i++) {
        for (const j of [i % 2, 1 - (i % 2)]) {
          const run = runs[j],
            s = run.state;
          if (phase === 'camera') s.camera.yaw += 0.1;
          if (phase === 'relight')
            s.lighting = run.lightAt({
              ...s.lighting,
              angle: s.lighting.angle + 0.4,
              emission: id === 'nocturne' ? s.lighting.emission + 0.01 : 1,
            });
          if (phase === 'motion') s.motion = (i + 1) / (samples + 6);
          const result = await draw(run);
          if (i >= 4) logs[j].push(result);
        }
      }
      output[phase] = {
        baseline: describe(logs[0]),
        candidate: describe(logs[1]),
        faster: logs[1].filter((f, i) => f.elapsed < logs[0][i].elapsed).length,
        pairedRatio: distribution(logs[1].map((f, i) => f.elapsed / logs[0][i].elapsed)),
      };
    }
    for (const { r } of runs) r.destroy();
    return output;
  }, params);
  console.log(JSON.stringify({ source, ...params, ...report }, null, 2));
}, params);
