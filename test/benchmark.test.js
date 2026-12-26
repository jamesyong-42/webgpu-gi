import { test } from 'node:test';
import assert from 'node:assert/strict';
import { benchmark, distribution, softwareAdapter } from '../src/benchmark.js';
import { scenes } from '../src/scenes.js';

test('timing distributions use nearest ranks and leave the frame order intact', () => {
  const values = [10, 3, 4, 2, 5, 9];
  assert.deepEqual(distribution(values), { count: 6, median: 4, p95: 10 });
  assert.deepEqual(values, [10, 3, 4, 2, 5, 9]);
  assert.equal(distribution([]), null);
});

test('detect reported fallback and known CPU adapters', () => {
  assert(softwareAdapter({ isFallbackAdapter: true }));
  assert(softwareAdapter({ architecture: 'swiftshader' }));
  assert(softwareAdapter({ description: 'Mesa llvmpipe' }));
  assert(!softwareAdapter({ vendor: 'example' }));
});

test('repeat the exact motion as a control and work without timestamps', async () => {
  const selective = [],
    complete = [];
  let n = 0;
  const fake = {
    device: { queue: { onSubmittedWorkDone() {} } },
    setScene() {},
    resize() {},
    batches: 1,
    warmupFrames: 17,
    active: 1,
    atlas: { texels: 16 },
    get idle() {
      return n >= 17;
    },
    draw(state, { rebuildAll }) {
      n++;
      if (state.motion) (rebuildAll ? complete : selective).push(state.motion);
      return true;
    },
  };
  const options = {
    scene: scenes[1],
    profile: { shadow: 128 },
    quality: 'eco',
    width: 12,
    height: 8,
    samples: 6,
  };
  const result = await benchmark(fake, options);
  assert.deepEqual(complete, selective);
  assert.equal(selective.length, 8);
  assert.equal(result.motion.completedFrameMs.count, 6);
  assert.equal(result.motion.summedPassMs, null);
  assert.deepEqual(result.motion.passesMs, {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(benchmark(fake, { ...options, signal: controller.signal }), { name: 'AbortError' });
  await assert.rejects(benchmark(fake, { ...options, samples: 0 }), /positive integers/);
});
