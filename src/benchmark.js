import { initialState, lightAt } from './scenes.js';

export const phases = {
  camera: 'Orbit',
  relight: 'Relight',
  motion: 'Motion',
  motionReference: 'Full retrace',
};

// Nearest-rank percentiles, in milliseconds. Timestamp queries are optional.
export function distribution(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pct = (p) => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
  return { count: values.length, median: pct(0.5), p95: pct(0.95) };
}

export function softwareAdapter(info) {
  return (
    !!info?.isFallbackAdapter ||
    /swiftshader|llvmpipe/i.test([info?.description, info?.architecture].join(' '))
  );
}

// Used by the interactive viewer and the command line. Own the renderer
// exclusively for the duration of a run. No samples leave the browser.
export async function benchmark(
  renderer,
  { scene, profile, quality, width, height, samples, signal, onProgress }
) {
  if (![width, height, samples].every((n) => Number.isSafeInteger(n) && n > 0))
    throw Error('Resolution and sample count must be positive integers.');
  const state = initialState(scene);
  const info = renderer.adapterInfo;
  await renderer.device.queue.onSubmittedWorkDone();
  await renderer.timer?.completion;
  signal?.throwIfAborted();
  renderer.setScene(scene, profile);
  renderer.resize(width, height);
  const total = renderer.warmupFrames + Object.keys(phases).length * (samples + 2);
  let completed = 0;
  const frame = async (phase) => {
    signal?.throwIfAborted();
    onProgress?.(phase, completed, total);
    const start = performance.now();
    if (!renderer.draw(state, { rebuildAll: phase === 'motionReference' }))
      throw Error('Unexpected idle sample');
    await renderer.device.queue.onSubmittedWorkDone();
    const elapsed = performance.now() - start;
    const passes = await renderer.timer?.completion;
    completed++;
    return { elapsed, passes };
  };

  const warmup = [];
  while (!renderer.idle) warmup.push((await frame('warmup')).elapsed);
  const results = {
    adapter: [info?.vendor, info?.architecture, info?.description].filter(Boolean),
    software: softwareAdapter(info),
    scene: scene.id,
    quality,
    width,
    height,
    texels: renderer.atlas.texels,
    linkedRaysPerTexel: renderer.active * 4,
    shadowSize: profile.shadow,
    sunRadius: profile.sunRadius ?? 0,
    allocatedShadowSize: renderer.shadow?.texture.width,
    memoryBytes: renderer.memoryBytes,
    coldStartMs: distribution(warmup),
    firstFrameMs: Number(warmup[0].toFixed(3)),
    totalToIdleMs: Number(warmup.reduce((sum, ms) => sum + ms, 0).toFixed(3)),
  };
  for (const phase of Object.keys(phases)) {
    const elapsed = [],
      gpu = [];
    for (let i = 0; i < samples + 2; i++) {
      if (phase === 'camera') state.camera.yaw += 0.1;
      if (phase === 'relight') {
        const angle = state.lighting.angle + 0.4;
        const emission = scene.id === 'nocturne' ? state.lighting.emission + 0.01 : 1;
        state.lighting = lightAt({ ...state.lighting, angle, emission });
      }
      if (phase.startsWith('motion')) state.motion = (i + 1) / (samples + 4);
      const sample = await frame(phase);
      if (i >= 2) {
        elapsed.push(sample.elapsed);
        if (sample.passes) gpu.push(sample.passes);
      }
    }
    const passNames = new Set(gpu.flatMap((s) => Object.keys(s)));
    results[phase] = {
      completedFrameMs: distribution(elapsed),
      summedPassMs: distribution(gpu.map((t) => Object.values(t).reduce((a, b) => a + b, 0))),
      passesMs: Object.fromEntries([...passNames].map((k) => [k, distribution(gpu.map((t) => t[k] ?? 0))])),
    };
  }
  signal?.throwIfAborted();
  return results;
}
