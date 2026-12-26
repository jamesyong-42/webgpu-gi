// Compare the gallery's progressive solution to a separate high-sample solve.
// REFERENCE=path reuses an existing reference after checking scene content.
import { inBrowser, mountCheckout } from './browser.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { setup, metrics } from './quality-tools.mjs';

const shader = await readFile(new URL('./reference.wgsl', import.meta.url), 'utf8');
const reference = process.env.REFERENCE ? JSON.parse(await readFile(process.env.REFERENCE, 'utf8')) : {};
const results = {};
const baseline = process.env.BASELINE;
const reverse = process.env.RECOVERY === 'reverse';
const recovery = process.env.RECOVERY === '1' || reverse;
const balanced = process.env.QUALITY === 'balanced';
if (process.env.QUALITY && !balanced)
  throw Error('Choose QUALITY=balanced or omit QUALITY for the reduced study.');
const suffix = balanced ? '-balanced' : '';
const sceneIds = process.env.SCENE ? [process.env.SCENE] : ['cornell', 'nocturne', 'atrium'];
if (baseline && !sceneIds.every((id) => reference[id]))
  throw Error('Set REFERENCE to the current revision’s reference file before measuring BASELINE.');
const sets = (process.env.BATCHES || (balanced || recovery ? '24' : '12,24,40')).split(',').map(Number);
if (sets.some((x) => !Number.isSafeInteger(x) || x < 1 || x > 256))
  throw Error('BATCHES expects integers from 1 through 256.');
const samples = 1024;
const rounds = 16;
const density = balanced ? 8 : 2;
const shadow = balanced ? 2048 : 1024;
const output = 'test/output/';
await mkdir(output, { recursive: true });

// Apply the same separable 1-2-1 stencil on each receiver in both solutions
// to isolate sampling error from smoothing bias. Also report the raw tiles.
function filter(values, layout) {
  const filtered = [];
  let start = 0;
  for (const [, , w, h] of layout.rectangles) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (let v = -1; v <= 1; v++)
            for (let u = -1; u <= 1; u++) {
              const i = Math.max(0, Math.min(w - 1, x + u)),
                j = Math.max(0, Math.min(h - 1, y + v));
              sum += values[start + (j * w + i) * 3 + c] * (u ? 1 : 2) * (v ? 1 : 2);
            }
          filtered.push(sum / 16);
        }
    start += w * h * 3;
  }
  return filtered;
}
await inBrowser(
  async (page, url) => {
    if (baseline) await mountCheckout(page, url, baseline, 'baseline/');
    await page.goto(url + 'src/math.js');
    const adapter = await page.evaluate(setup, {
      shader: sceneIds.every((id) => reference[id]) ? null : shader,
      density,
      shadow,
      samples,
      rounds,
      prefix: baseline ? '/baseline' : '',
    });
    for (const id of sceneIds) {
      const select = (batches) =>
        page.evaluate(({ id, batches }) => globalThis.selectScene(id, batches), { id, batches });
      if (!reference[id]) {
        console.error(new Date().toISOString(), 'Computing reference', id);
        await select(1);
        reference[id] = await page.evaluate(() => globalThis.solveReference());
        await writeFile(output + 'reference' + suffix + '.json', JSON.stringify(reference));
      }
      const ref = reference[id];
      const stats = { receivers: ref.settled.length / 3 };
      for (const batches of sets) {
        if (recovery) {
          const edits = {};
          for (const action of reverse ? ['reverse'] : ['relight', 'motion']) {
            assert.deepEqual(await select(batches), ref.layout);
            const { extra, frames } = await page.evaluate((name) => globalThis.recover(name), action);
            edits[action] = { extra, frames: {} };
            for (const [time, fields] of Object.entries(frames)) {
              edits[action].frames[time] = {
                raw: metrics(fields.raw, ref.settled),
                displayed: metrics(fields.displayed, ref.settled),
              };
            }
            console.error(new Date().toISOString(), id, batches * 4, action, 'extra frames', extra);
          }
          stats[batches * 4] = edits;
          continue;
        }
        assert.deepEqual(await select(batches), ref.layout);
        const a = await page.evaluate(() => globalThis.solveGallery());
        const phases = {};
        for (const stage of ['first', 'settled']) {
          phases[stage] = {
            raw: metrics(a[stage], ref[stage]),
            filtered: metrics(filter(a[stage], ref.layout), filter(ref[stage], ref.layout)),
          };
        }
        // Also measure the renderer's actual display filter, including any
        // smoothing bias, against the unsmoothed high-sample light field.
        phases.displayed = metrics(a.displayed, ref.settled);
        // Preserve the actual measurements used for the interactive maps.
        // Store just the settled fields of the standard Balanced run.
        if (balanced && batches === 24) {
          const filename = output + 'fields-' + id + (baseline ? '-baseline' : '') + '.json';
          await writeFile(
            filename,
            JSON.stringify({
              adapter,
              layout: ref.layout,
              raw: a.settled,
              displayed: a.displayed,
            })
          );
        }
        stats[batches * 4] = phases;
        console.error(new Date().toISOString(), id, batches * 4, phases.settled.filtered);
      }
      results[id] = stats;
      const name = reverse ? 'reverse' : recovery ? 'recovery' : 'quality';
      const path = output + name + suffix + (baseline ? '-baseline' : '') + '.json';
      await writeFile(path, JSON.stringify(results, null, 2) + '\n');
    }
    await page.evaluate(() => globalThis.finishTests());
  },
  { hardware: process.env.HARDWARE === '1' }
);
console.log(JSON.stringify(results, null, 2));
