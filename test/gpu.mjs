import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { inBrowser } from './browser.mjs';
import { validateTransport } from './transport.mjs';

function measure(bytes) {
  const { data, width, height } = PNG.sync.read(bytes);
  let value = 0;
  for (let i = 0; i < data.length; i += 4) value += data[i] + data[i + 1] + data[i + 2];
  return value / (3 * width * height);
}

await inBrowser(
  async (page, url) => {
    await page.goto(url + 'src/math.js');
    const stats = await page.evaluate(validateTransport);
    console.log('Analytic irradiance checks', stats);
    await page.goto(url + '?scene=cornell&quality=eco');
    const c = page.locator('canvas');
    await page.waitForFunction(
      () =>
        document.querySelector('canvas').dataset.idle === 'true' || document.querySelector('canvas').hidden
    );
    assert(await c.isVisible(), await page.locator('#message').innerText());
    assert(await c.evaluate((el) => el.getContext('webgpu') instanceof GPUCanvasContext));
    assert.equal(await c.getAttribute('data-scene'), 'cornell');
    const count = async () => Number(await c.getAttribute('data-frame'));
    const frame = await count();
    const links = await c.getAttribute('data-links');
    const steps = await c.getAttribute('data-age');
    assert(Number(links) > 0);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    assert.equal(await count(), frame, 'idle scenes should not submit work');
    async function waitFrames(after, frames = 2) {
      await page.waitForFunction(
        (goal) => Number(document.querySelector('canvas').dataset.frame) >= goal,
        after + frames
      );
    }
    async function mode(m) {
      const before = await count();
      await page.locator('[data-mode="' + m + '"]').click();
      await page.waitForFunction((m) => Number(document.querySelector('canvas').dataset.mode) === m, m);
      await waitFrames(before);
      return measure(await page.screenshot({ clip: await c.boundingBox() }));
    }
    const full = measure(await page.screenshot({ clip: await c.boundingBox() }));
    const direct = await mode(0),
      indirect = await mode(2),
      split = await mode(3);
    console.log('Presented mean RGB', { full, direct, indirect, split });
    assert(full > direct + 10 && indirect > 10 && direct < split && split < full, 'lighting mode ordering');
    await page.locator('#divider').press('ArrowRight');
    assert.equal(await page.locator('#divider').getAttribute('aria-valuenow'), '52');
    await mode(1);

    const before = await count();
    await c.dispatchEvent('wheel', { deltaY: 220 });
    await waitFrames(before);
    assert.equal(await c.getAttribute('data-age'), steps, 'zoom should preserve GI');
    await page.locator('#angle').fill('65');
    await page.waitForFunction(
      (n) => Number(document.querySelector('canvas').dataset.age) < n,
      Number(steps)
    );
    assert.equal(
      await c.getAttribute('data-links'),
      links,
      'light edits should reuse the visibility graph'
    );
    await page.locator('#next-camera').click();
    assert.equal(await page.locator('#view-number').innerText(), '2 / 3');
    await page.locator('#settings-toggle').click();
    await page.locator('#reflections').uncheck();
    assert(!(await page.locator('#reflections').isChecked()));
    const download = page.waitForEvent('download');
    await page.locator('#download').click();
    const capture = await download;
    assert.equal(capture.suggestedFilename(), 'solstice-cornell-full.png');
    assert.equal(await capture.failure(), null);
    await page.locator('#close-settings').click();
    await page.locator('#reset').click();
    assert.equal(await page.locator('#angle').inputValue(), '-58');
    assert.equal(await page.locator('#view-number').innerText(), '1 / 3');

    await page.locator('#scene').click();
    await page.locator('[data-id="nocturne"]').click();
    await page.waitForFunction(() => document.querySelector('canvas').dataset.scene === 'nocturne');
    assert.equal(await page.locator('#source-label').innerText(), 'Emission');
    await page.locator('#angle').fill('0');
    await page.waitForFunction(() => document.querySelector('[for="angle"]').value === '0.00×');
    const f = await count();
    await waitFrames(f);
    const dark = measure(await page.screenshot({ clip: await c.boundingBox() }));
    assert(dark < 25, 'emitter off should be dark, measured ' + dark);
    await page.locator('#scene').click();
    await page.locator('[data-id="atrium"]').click();
    await page.waitForFunction(() => document.querySelector('canvas').dataset.scene === 'atrium');
    assert(await c.isVisible());
    assert.equal(await page.locator('#message').innerText(), '');
    console.log('Native presentation, controls, idle, cache reuse, scenes and PNG export passed');
  },
  { width: 640, height: 520, hardware: !!process.env.HARDWARE }
);
