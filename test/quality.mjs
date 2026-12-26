// Compare the gallery's progressive solution to a separate high-sample solve.
// REFERENCE=path reuses an existing reference after checking scene content.
import { inBrowser, mountCheckout } from './browser.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';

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

async function setup({ shader, density, shadow, samples, rounds, prefix }) {
  // Vary the renderer only. The test supplies the same scene descriptions
  // and initial lighting to both implementations, including display metadata.
  const { createRenderer } = await import(prefix + '/src/renderer.js');
  const { shaderSource } = await import('/src/resources.js');
  const { scenes, initialState, lightAt } = await import('/src/scenes.js');
  const errors = [];
  const r = await createRenderer(document.createElement('canvas'), {
    onError: (error) => errors.push(error.message || String(error)),
  });
  const d = r.device;
  if (shader) {
    const module = d.createShaderModule({ code: (await shaderSource()) + '\n' + shader });
    for (const name of ['referenceTrace', 'referenceSweep']) {
      r.pipelines[name] = await d.createComputePipelineAsync({
        label: name,
        layout: 'auto',
        compute: { module, entryPoint: name },
      });
    }
  }
  // Large receiving surfaces covering the floors, walls and ceiling.
  const faces = {
    cornell: [
      [0, 3],
      [1, 5],
      [2, 1],
      [3, 0],
    ],
    nocturne: [
      [0, 3],
      [1, 2],
      [2, 1],
      [3, 0],
      [4, 5],
    ],
    atrium: [
      [0, 3],
      [1, 3],
      [2, 3],
      [5, 5],
      [6, 0],
    ],
  };
  let state, layout;
  globalThis.selectScene = async (id, batches) => {
    const scene = scenes.find((s) => s.id === id);
    if (!scene) throw Error('Unknown scene ' + id);
    r.setScene(scene, { density, shadow, batches, haze: false, areaLights: true });
    if (r.batches !== batches) throw Error('The requested link count exceeds the buffer budget');
    state = initialState(scene);
    const { width, height, texels, cards } = r.atlas;
    const rectangles = faces[id].map(([id, face]) => {
      const base = (id * 6 + face) * 4;
      return Array.from(cards.slice(base, base + 4));
    });
    if (rectangles.some(([, , w, h]) => !(w && h))) throw Error('Missing receiver');
    const source = JSON.stringify([scene.objects, scene.bounds, state.lighting]);
    const signature = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source)))
    )
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('');
    layout = { id, width, height, texels, rectangles, density, shadow, samples, rounds, signature };
    return layout;
  };
  async function read(texture) {
    const { width, height, rectangles } = layout;
    const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
    const dest = d.createBuffer({
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = d.createCommandEncoder();
    enc.copyTextureToBuffer({ texture }, { buffer: dest, bytesPerRow }, [width, height]);
    d.queue.submit([enc.finish()]);
    await dest.mapAsync(GPUMapMode.READ);
    if (errors.length) throw Error(errors[0]);
    const data = new DataView(dest.getMappedRange());
    const values = [];
    for (const [x, y, w, h] of rectangles) {
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++)
          for (let c = 0; c < 3; c++) {
            values.push(data.getFloat16((y + j) * bytesPerRow + (x + i) * 8 + c * 2, true));
          }
    }
    dest.destroy();
    return values;
  }
  globalThis.solveReference = async () => {
    const { width, height, texels } = layout;
    const resources = [];
    const storage = (data) => {
      const b = d.createBuffer({
        size: data.byteLength,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      });
      d.queue.writeBuffer(b, 0, data);
      resources.push(b);
      return b;
    };
    const image = () => {
      const t = d.createTexture({
        size: [width, height],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
      });
      resources.push(t);
      return { texture: t, view: t.createView() };
    };
    const block = d.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    resources.push(block);
    const maps = [image(), image()],
      direct = image(),
      h = image();
    const world = { 1: r.objectBuffer, 3: storage(r.atlas.cards), 4: storage(r.atlas.blocks) };
    const inject = r.group('inject', {
      ...world,
      0: r.uniform,
      6: r.shadow,
      7: r.comparison,
      10: h,
      13: maps[0],
      14: direct,
    });
    // Keep the 1,024-direction test buffers within the WebGPU storage
    // binding limit even at the gallery's actual Balanced density.
    const chunks = [];
    const capacity = Math.min(16384, Math.floor(d.limits.maxStorageBufferBindingSize / (samples * 4)));
    for (let offset = 0; offset < texels; offset += capacity) {
      const count = Math.min(capacity, texels - offset);
      const links = d.createBuffer({ size: count * samples * 4, usage: GPUBufferUsage.STORAGE });
      resources.push(links);
      const shared = { ...world, 0: r.uniform, 5: links, 30: block };
      const trace = r.group('referenceTrace', {
        ...shared,
        2: r.treeBuffer,
        11: maps[0],
        26: r.panelBuffer,
      });
      const sweep = maps.map((map, i) =>
        r.group('referenceSweep', {
          ...shared,
          8: r.linear,
          9: direct,
          11: map,
          12: h,
          13: maps[1 - i],
        })
      );
      chunks.push({ offset, count, trace, sweep });
    }
    async function compute(name, group, count, n = 1) {
      const enc = d.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(r.pipelines[name]);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(count / 64), n);
      pass.end();
      d.queue.submit([enc.finish()]);
      await d.queue.onSubmittedWorkDone();
    }
    r.draw(state, { computeOnly: true });
    await compute('inject', inject, texels);
    for (const { offset, count, trace } of chunks) {
      for (let k = 0; k < samples; k += 16) {
        d.queue.writeBuffer(block, 0, new Uint32Array([k, offset, count, 0]));
        await compute('referenceTrace', trace, count, Math.min(samples - k, 16));
      }
    }
    let first;
    for (let k = 0; k < rounds; k++) {
      // Complete the whole atlas before exchanging the two Jacobi maps.
      for (const { offset, count, sweep } of chunks) {
        d.queue.writeBuffer(block, 0, new Uint32Array([0, offset, count, 0]));
        await compute('referenceSweep', sweep[k % 2], count);
      }
      if (!k) first = await read(h.texture);
    }
    const settled = await read(h.texture);
    for (const item of resources) item.destroy();
    return { layout, first, settled };
  };
  globalThis.solveGallery = async () => {
    let first;
    while (!r.settled) {
      r.draw(state, { computeOnly: true });
      if (r.age === 1) first = await read(r.indirect[r.index].texture);
      await d.queue.onSubmittedWorkDone();
    }
    return {
      first,
      settled: await read(r.indirect[r.index].texture),
      displayed: await read(r.shadeBindings[10].texture),
    };
  };
  // Approach the same measured endpoint by two different edits. We can
  // compare the last moving frame with the exact same fixed reference.
  globalThis.recover = async (action) => {
    const initial = state.lighting;
    const id = layout.id;
    state.reflections = false;
    state.glow = 0;
    r.resize(16, 16);
    const pose = (left) => {
      const offset = action === 'reverse' ? left : -left;
      if (action === 'motion') state.motion = left * 0.04;
      else if (id === 'nocturne')
        state.lighting = { ...initial, emission: initial.emission + offset * 0.05 };
      else state.lighting = lightAt({ ...initial, angle: initial.angle + offset });
    };
    const step = async (visible) => {
      if (!r.draw(state, { computeOnly: !visible })) throw Error('Unexpected idle during recovery');
      await d.queue.onSubmittedWorkDone();
    };
    pose(12);
    while (!r.settled) await step(false);
    for (let left = 11; left > 0; left--) {
      pose(left);
      await step(false);
    }
    pose(0);
    if (state.motion !== 0 || JSON.stringify(initial) !== JSON.stringify(state.lighting))
      throw Error('Edit ended at a different reference pose');
    const frames = {};
    for (let extra = 0; extra <= 512; extra++) {
      const measure = [0, 1, 3, 7, 15].includes(extra);
      // An ordinary draw runs the live display filter during convergence.
      // Unmeasured steps can omit display work. Both implementations still
      // produce the complete filtered texture on the last compute-only step.
      await step(measure);
      if (measure || r.settled) {
        frames[extra] = {
          raw: await read(r.indirect[r.index].texture),
          displayed: await read(r.shadeBindings[10].texture),
        };
      }
      if (r.settled) return { extra, frames };
    }
    throw Error('Lighting failed to settle');
  };
  globalThis.finishTests = () => {
    r.destroy();
    if (errors.length) throw Error(errors[0]);
  };
  const info = r.adapterInfo;
  return [info?.vendor, info?.architecture, info?.description].filter(Boolean);
}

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
function metrics(test, ref) {
  assert.equal(test.length, ref.length);
  let sq = 0,
    bias = 0,
    sum = 0,
    energy = 0;
  for (let i = 0; i < test.length; i++) {
    const d = test[i] - ref[i];
    sq += d * d;
    bias += d;
    sum += ref[i];
    energy += ref[i] ** 2;
  }
  assert(Number.isFinite(sq) && energy > 0);
  return {
    rmse: Math.sqrt(sq / ref.length),
    normalizedRMSE: Math.sqrt(sq / energy),
    relativeBias: bias / sum,
  };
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
