// Assemble the published measurements and lossless half-precision
// surfaces. Reject mixed runs before replacing any public files.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareFields, planes, unpackFields } from '../study/fields.js';

const folder = process.argv[2] || 'test/output';
const input = async (name) => JSON.parse(await readFile(join(folder, name + '.json'), 'utf8'));
const ids = ['atrium', 'cornell', 'nocturne'];
const paired = { performance: {}, balanced: {} };
const files = new Map();
let source, trees, adapter;
for (const [preset, quality] of [
  ['performance', 'eco'],
  ['balanced', 'balanced'],
]) {
  for (const id of ids) {
    const item = await input(quality + '-' + id);
    source ??= item.source;
    trees ??= item.trees;
    adapter ??= item.adapter;
    assert.deepEqual(item.source, source);
    assert.deepEqual(item.trees, trees);
    assert.deepEqual(item.adapter, adapter);
    assert.equal(item.id, id);
    assert.equal(item.quality, quality);
    for (const phase of ['motion', 'camera', 'divider', 'exposure', 'relight']) {
      for (const key of ['baseline', 'candidate']) {
        const frame = item[phase][key];
        assert.equal(frame.completedFramesMs.length, item.samples);
        assert(frame.wallMs.median > 0);
      }
    }
    paired[preset][id] = item;
  }
}
for (const revision of source) assert.match(revision, /^[a-f0-9]{40}$/);
const report = {
  revisions: { baseline: source[0], candidate: source[1] },
  adapter,
  directionsPerTexel: 1024,
  sweeps: 16,
  method: 'docs/validation.md#gallery-reference',
};
const recovery = {
  revisions: report.revisions,
  adapter,
  method: 'docs/validation.md#accuracy-during-edits',
  changes: 12,
  motionStep: 0.04,
  sunStepDegrees: 1,
  emissionStep: 0.05,
  sequence: await input('sequence'),
  reverse: {
    baseline: await input('reverse-baseline'),
    candidate: await input('reverse'),
  },
};
const { sequence } = recovery;
assert.deepEqual(sequence.trees, trees);
assert.deepEqual(sequence.adapter, adapter);
assert.equal(sequence.samples, report.directionsPerTexel);
assert.equal(sequence.rounds, report.sweeps);
assert.equal(sequence.directions, 96);
assert.equal(sequence.changes, recovery.changes);

// The renderer readback is already binary16. Convert the JSON numbers
// back to their original bit patterns, then verify exact reconstruction.
function pack(fields) {
  const n = fields.reference.length;
  const bytes = new ArrayBuffer(n * planes.length * 2);
  const view = new DataView(bytes);
  let p = 0;
  for (const key of planes) {
    assert.equal(fields[key].length, n);
    for (const x of fields[key]) {
      assert(Number.isFinite(x) && x >= 0 && x <= 65504);
      const e = Math.max(-14, Math.floor(Math.log2(x)));
      const half = (e + 14) * 1024 + Math.round(x * 2 ** (10 - e));
      view.setUint16(p, half, true);
      p += 2;
    }
  }
  const decoded = unpackFields(bytes, n / 3);
  for (const key of planes) for (let i = 0; i < n; i++) assert.equal(decoded[key][i], fields[key][i]);
  return new Uint8Array(bytes);
}

for (const [key, suffix] of [
  ['reduced', ''],
  ['balanced', '-balanced'],
]) {
  const ref = await input('reference' + suffix);
  const candidate = await input('quality' + suffix);
  const baseline = await input('quality' + suffix + '-baseline');
  const { density, shadow } = ref.cornell.layout;
  const run = { density, shadow, receivers: 0, activeTexels: 0, layouts: {}, baseline, candidate };
  const edits = {
    baseline: await input('recovery' + suffix + '-baseline'),
    candidate: await input('recovery' + suffix),
  };
  for (const id of ids) {
    const { layout, settled } = ref[id];
    assert.equal(layout.samples, report.directionsPerTexel);
    assert.equal(layout.rounds, report.sweeps);
    assert.equal(layout.id, id);
    assert.equal(layout.density, density);
    assert.equal(layout.shadow, shadow);
    const count = layout.rectangles.reduce((n, [, , w, h]) => n + w * h, 0);
    assert.equal(count * 3, settled.length);
    run.layouts[id] = layout;
    run.receivers += count;
    run.activeTexels += layout.texels;
    for (const result of [baseline[id], candidate[id]]) {
      assert.equal(result.receivers, count);
      for (const n of suffix ? [96] : [48, 96, 160])
        assert(Number.isFinite(result[n].displayed.normalizedRMSE));
    }
    for (const version of ['baseline', 'candidate']) {
      if (key === 'reduced') {
        const reverse = recovery.reverse[version][id];
        assert.equal(reverse.receivers, count);
        assert(Number.isFinite(reverse[96].reverse.frames[0].displayed.normalizedRMSE));
      }
      const scores = edits[version][id];
      assert.equal(scores.receivers, count);
      for (const action of ['relight', 'motion']) {
        const { extra, frames } = scores[96][action];
        assert(Number.isInteger(extra) && extra > 0);
        for (const time of [0, 1, 3, 7, 15, extra]) {
          for (const field of ['raw', 'displayed']) {
            const result = frames[Math.min(time, extra)][field];
            assert(Number.isFinite(result.normalizedRMSE) && result.normalizedRMSE > 0);
            assert(result.relativeBias > -1 && Number.isFinite(result.relativeBias));
            if (key === 'reduced' && time === 0) {
              // The continuous recording and endpoint-only test arrive at
              // exactly the same pose with different display workloads.
              const path = sequence.scenes[id];
              assert.equal(path.receivers, count);
              assert.equal(sequence.density, layout.density);
              assert.equal(sequence.shadow, layout.shadow);
              const series = path[action][version][field];
              assert.equal(series.frames.length, recovery.changes + 1);
              for (const name of ['normalizedRMSE', 'changeError', 'referenceChange']) {
                assert(Number.isFinite(series[name]));
                for (const step of series.frames.slice(1)) assert(Number.isFinite(step[name]));
              }
              for (const [name, value] of Object.entries(result))
                assert.equal(series.frames.at(-1)[name], value);
            }
          }
        }
      }
    }
    if (!suffix) continue;
    assert.equal(layout.texels, paired.balanced[id].texels);
    assert.equal(paired.balanced[id].linksPerTexel, 96);
    const fields = { reference: settled };
    for (const [file, version, result] of [
      ['-baseline', 'original', baseline[id]],
      ['', 'updated', candidate[id]],
    ]) {
      const data = await input('fields-' + id + file);
      assert.deepEqual(data.layout, layout);
      assert.deepEqual(data.adapter, adapter);
      fields[version] = data.displayed;
      fields[version + 'Raw'] = data.raw;
      assert.equal(compareFields(settled, data.displayed).error, result[96].displayed.normalizedRMSE);
      assert.equal(compareFields(settled, data.raw).error, result[96].settled.raw.normalizedRMSE);
    }
    files.set('study/' + id + '.bin', pack(fields));
  }
  report[key] = run;
  recovery[key] = edits;
}
files.set('docs/quality.json', JSON.stringify(report, null, 2) + '\n');
files.set('docs/recovery.json', JSON.stringify(recovery, null, 2) + '\n');
files.set('docs/paired.json', JSON.stringify(paired, null, 2) + '\n');
for (const [name, contents] of files) await writeFile(name, contents);
console.log(
  'Verified all five RGB fields across ' + report.balanced.receivers + ' receivers and six timing runs.'
);
