// Repeat both gallery solves on a second backend, holding the published
// 1,024-ray field and the independent CPU paths fixed across drivers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { inBrowser } from '../browser.mjs';
import { setup, metrics } from '../quality-tools.mjs';
import { unpackFields } from '../../study/fields.js';
import { scenes, initialState } from '../../src/scenes.js';

const read = (path) => readFile(new URL('../../' + path, import.meta.url));

// JS engines can differ in the last bits of procedural rotations. Verify
// the browser's exact reference signature and compare every numeric input
// at the precision sent to WebGPU before accepting the native signature.
async function verifyInputs(layouts) {
  const hash = (s) => createHash('sha256').update(s).digest('hex');
  const f32 = (s) => JSON.parse(s, (_, v) => (typeof v === 'number' ? Math.fround(v) : v));
  const signatures = {};
  await inBrowser(async (page, url) => {
    await page.goto(url + 'src/math.js');
    const browser = await page.evaluate(async () => {
      const { scenes, initialState } = await import('/src/scenes.js');
      return Object.fromEntries(
        scenes.map((s) => [s.id, JSON.stringify([s.objects, s.bounds, initialState(s).lighting])])
      );
    });
    for (const s of scenes) {
      const local = JSON.stringify([s.objects, s.bounds, initialState(s).lighting]);
      assert.equal(hash(browser[s.id]), layouts[s.id].signature);
      assert.deepEqual(f32(local), f32(browser[s.id]));
      signatures[s.id] = hash(local);
    }
  });
  return signatures;
}

export async function compareNative(baseline) {
  const { balanced, directionsPerTexel, sweeps } = JSON.parse(await read('docs/quality.json'));
  const signatures = await verifyInputs(balanced.layouts);
  const cpu = JSON.parse(await read('docs/paths-full.json'));
  assert.equal(cpu.signature, balanced.layouts.cornell.signature);
  const reference = cpu.receivers.flatMap(({ A, B }) => A.map((v, j) => (v + B[j]) / 2));
  const cpuError = (field) => {
    const values = cpu.receivers.flatMap(({ index }) => field.slice(3 * index, 3 * index + 3));
    return metrics(values, reference).normalizedRMSE;
  };
  const result = {};
  for (const [name, prefix] of [
    ['original', baseline],
    ['updated', ''],
  ]) {
    const adapter = await setup({
      shader: null,
      prefix,
      density: balanced.density,
      shadow: balanced.shadow,
      samples: directionsPerTexel,
      rounds: sweeps,
    });
    result.adapter ??= adapter;
    assert.deepEqual(result.adapter, adapter);
    try {
      for (const [id, layout] of Object.entries(balanced.layouts)) {
        assert.deepEqual(await globalThis.selectScene(id, 24), { ...layout, signature: signatures[id] });
        const { settled, displayed } = await globalThis.solveGallery();
        const bytes = await read('study/' + id + '.bin');
        const fields = unpackFields(new Uint8Array(bytes).buffer, displayed.length / 3);
        const row = {
          receivers: displayed.length / 3,
          raw: metrics(settled, fields.reference).normalizedRMSE,
          filtered: metrics(displayed, fields.reference).normalizedRMSE,
          differenceFromPublished: metrics(displayed, fields[name]).normalizedRMSE,
        };
        if (id === 'cornell') {
          row.cpuRaw = cpuError(settled);
          row.cpuFiltered = cpuError(displayed);
        }
        result[id] ??= {};
        result[id][name] = row;
        console.error('Measured', name, id, row.receivers);
      }
    } finally {
      globalThis.finishTests();
    }
  }
  console.log(JSON.stringify(result, null, 2));
}
