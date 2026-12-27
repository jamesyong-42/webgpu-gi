// Measure the entire path to the matched endpoints in test/quality.mjs.
// Give each step its own independent solve, keeping the reference directions
// fixed across time so their randomization does not add artificial flicker.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { inBrowser, mountCheckout } from './browser.mjs';
import { setup } from './quality-tools.mjs';
import { sequenceMetrics } from './sequence-metrics.mjs';

const baseline = process.env.BASELINE;
if (!baseline) throw Error('Set BASELINE to the original gallery checkout');
const sourceTree = (cwd) => {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  assert.equal(git('status', '--porcelain', '--', 'src'), '', 'Commit the renderer first');
  return git('rev-parse', 'HEAD:src');
};
const trees = [sourceTree(baseline), sourceTree('.')];
// A complete reference run can also be held fixed while only the
// progressive solver changes. Require an explicit revision and check
// its source tree, fixture, shader and every pose before accepting it.
const fixed = process.env.REFERENCE_REVISION;
const referenceTree = fixed
  ? execFileSync('git', ['rev-parse', '--verify', '--end-of-options', fixed + ':src'], {
      encoding: 'utf8',
    }).trim()
  : trees[1];
const params = { density: 2, shadow: 1024, samples: 1024, rounds: 16 };
const batches = 24;
const directory = 'test/output/sequence';
await mkdir(directory, { recursive: true });
const load = async (path) => JSON.parse(await readFile(path, 'utf8'));
const endpoint = await load('test/output/reference.json');
const shader = await readFile('test/reference.wgsl', 'utf8');
const fixture = await readFile('test/quality-tools.mjs', 'utf8');
const ids = process.env.SCENE ? [process.env.SCENE] : ['cornell', 'nocturne', 'atrium'];
const actions = ['motion', 'relight'];
const results = { ...params, trees, referenceTree, directions: batches * 4, changes: 12, scenes: {} };
const progress = (...args) => console.error(new Date().toISOString(), ...args);

await inBrowser(
  async (page, url) => {
    await mountCheckout(page, url, baseline, 'baseline/');
    async function start(prefix, reference) {
      await page.goto(url + 'src/math.js');
      const adapter = await page.evaluate(setup, {
        ...params,
        prefix,
        shader: reference ? shader : null,
      });
      results.adapter ??= adapter;
      assert.deepEqual(adapter, results.adapter);
    }
    const finish = () => page.evaluate(() => globalThis.finishTests());
    const select = async (id, batches) => {
      const layout = await page.evaluate(({ id, batches }) => globalThis.selectScene(id, batches), {
        id,
        batches,
      });
      assert.deepEqual(layout, endpoint[id].layout);
    };
    for (const id of ids) {
      if (!Object.hasOwn(endpoint, id)) throw Error('Missing reference for ' + id);
      const { layout, settled } = endpoint[id];
      const references = {};
      await start('', true);
      for (const action of actions) {
        references[action] = [];
        for (let left = 12; left >= 1; left--) {
          const file = directory + '/' + id + '-' + action + '-' + left + '.json';
          const key = {
            source: referenceTree,
            shader,
            fixture,
            layout,
            adapter: results.adapter,
            action,
            left,
          };
          let field;
          if (fixed || process.env.RESUME === '1') {
            try {
              const prior = await load(file);
              assert.deepEqual(prior.key, key, 'Incompatible reference, rerun without RESUME');
              assert(Array.isArray(prior.field));
              field = prior.field;
            } catch (error) {
              if (fixed || error.code !== 'ENOENT') throw error;
            }
          }
          // Recompute one intermediate state per edit using the new
          // renderer. The reference must remain identical, channel for channel.
          if (!field || (fixed && left === 6)) {
            progress('Reference', id, action, 12 - left);
            await select(id, 1);
            const measured = await page.evaluate(
              (edit) => globalThis.solveReference(edit).then((ref) => ref.settled),
              { action, left }
            );
            if (fixed) assert.deepEqual(measured, field, 'Reference solve changed with the renderer');
            else {
              field = measured;
              await writeFile(file, JSON.stringify({ key, field }));
            }
          }
          assert.equal(field.length, settled.length);
          references[action].push(field);
        }
        references[action].push(settled);
      }
      await finish();
      const scores = { receivers: settled.length / 3, motion: {}, relight: {} };
      for (const [version, prefix] of [
        ['baseline', '/baseline'],
        ['candidate', ''],
      ]) {
        await start(prefix, false);
        for (const action of actions) {
          await select(id, batches);
          const path = await page.evaluate((name) => globalThis.recover(name, true), action);
          const byField = {};
          for (const field of ['raw', 'displayed']) {
            byField[field] = sequenceMetrics(
              path.map((frame) => frame[field]),
              references[action]
            );
          }
          scores[action][version] = byField;
          const { normalizedRMSE, changeError } = byField.displayed;
          progress(id, action, version, normalizedRMSE, changeError);
        }
        await finish();
      }
      results.scenes[id] = scores;
      const suffix = process.env.SCENE ? '-' + id : '';
      await writeFile('test/output/sequence' + suffix + '.json', JSON.stringify(results, null, 2) + '\n');
    }
  },
  { hardware: process.env.HARDWARE === '1' }
);
console.log(JSON.stringify(results, null, 2));
