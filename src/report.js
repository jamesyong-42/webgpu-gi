import { benchmark, phases, softwareAdapter } from './benchmark.js';
import { download } from './save.js';

const $ = (id) => document.getElementById(id);

export async function showBenchmark(renderer, scene, profile, quality, controller) {
  const dialog = $('report');
  const close = $('close-report');
  const software = softwareAdapter(renderer.adapterInfo);
  const adapter = software ? 'Software' : renderer.adapterInfo?.vendor || 'WebGPU';
  const samples = software ? 8 : 60;
  const { width, height } = renderer.canvas;
  $('test-info').textContent = [scene.name, adapter, width + ' × ' + height].join(' · ');
  $('test-progress').hidden = false;
  $('test-results').hidden = $('save-results').hidden = true;
  $('test-phase').textContent = 'Preparing scene';
  $('test-count').textContent = '';
  $('test-bar').value = 0;
  close.textContent = 'Stop';
  close.onclick = () => {
    controller.abort();
    close.textContent = 'Stopping…';
  };
  dialog.oncancel = (event) => {
    event.preventDefault();
    close.click();
  };
  dialog.showModal();
  try {
    const result = await benchmark(renderer, {
      scene,
      profile,
      quality,
      width,
      height,
      samples,
      signal: controller.signal,
      onProgress(phase, completed, total) {
        $('test-phase').textContent = phases[phase] || 'Building surface cache';
        $('test-count').textContent = completed + 1 + ' / ' + total;
        $('test-bar').value = completed / total;
      },
    });
    const body = dialog.querySelector('tbody');
    body.replaceChildren();
    for (const [phase, label] of Object.entries(phases)) {
      const row = body.insertRow();
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = label;
      row.append(th);
      const dist = result[phase].completedFrameMs;
      for (const ms of [dist.median, dist.p95]) row.insertCell().textContent = ms.toFixed(1) + ' ms';
    }
    $('test-progress').hidden = true;
    $('test-results').hidden = $('save-results').hidden = false;
    $('test-note').textContent =
      samples +
      ' frames per phase. Motion updates affected rays. Full retrace repeats the movement and rebuilds each entire batch.';
    $('save-results').onclick = () =>
      download(
        new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
        'solstice-' + scene.id + '-benchmark.json'
      );
  } catch (error) {
    if (controller.signal.aborted) dialog.close();
    else {
      $('test-info').textContent = 'Benchmark stopped. ' + error.message;
      $('test-progress').hidden = true;
    }
  } finally {
    dialog.oncancel = null;
    close.textContent = 'Close';
    close.onclick = () => dialog.close();
  }
}
