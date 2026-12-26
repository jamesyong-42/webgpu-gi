import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inBrowser } from './browser.mjs';

await inBrowser(
  async (page, url) => {
    await page.goto(url + '?scene=cornell&quality=eco&mode=compare');
    const canvas = page.locator('canvas');
    const dialog = page.locator('#report');
    const open = async () => {
      await page.locator('#settings-toggle').click();
      await page.locator('#measure').click();
      await dialog.waitFor();
    };
    const restored = async (prior) => {
      await dialog.waitFor({ state: 'hidden' });
      await page.waitForFunction((n) => Number(document.querySelector('canvas').dataset.frame) > n, prior);
      assert.equal(await canvas.getAttribute('data-mode'), '3');
      assert.equal(await canvas.getAttribute('data-scene'), 'cornell');
      assert.equal(await page.locator('#angle').inputValue(), '-35');
      assert(await page.locator('#divider').isVisible());
    };
    await page.waitForFunction(() => Number(document.querySelector('canvas').dataset.frame) > 0);
    await page.locator('#angle').fill('-35');
    const frame = () => canvas.getAttribute('data-frame').then(Number);
    const start = await frame();
    await open();
    await page.waitForFunction(() => document.querySelector('#test-bar').value > 0);
    await page.keyboard.press('Escape');
    await restored(start);
    const next = await frame();
    await open();
    await page.locator('#test-results').waitFor({ timeout: 240000 });
    assert.equal(await page.locator('#report tbody tr').count(), 4);
    assert.match(await page.locator('#test-note').textContent(), /8 frames per phase/);
    const download = page.waitForEvent('download');
    await page.locator('#save-results').click();
    const file = await download;
    const result = JSON.parse(await readFile(await file.path(), 'utf8'));
    assert.equal(result.scene, 'cornell');
    assert.equal(result.quality, 'eco');
    assert.equal(result.width, await canvas.evaluate((c) => c.width));
    assert.equal(result.software, true);
    assert.equal(result.allocatedShadowSize, result.shadowSize);
    assert(result.totalToIdleMs > result.firstFrameMs && result.firstFrameMs > 0);
    const { scene, screen, shared, total } = result.memoryBytes;
    assert.equal(total, scene + screen + shared);
    assert(
      scene > 4 * result.texels * result.linkedRaysPerTexel && screen > 32 * result.width * result.height
    );
    assert.equal(await page.locator('#memory').textContent(), (total / 1048576).toFixed(1) + ' MiB');
    for (const phase of ['camera', 'relight', 'motion', 'motionReference']) {
      const { count, median, p95 } = result[phase].completedFrameMs;
      assert(count === 8 && median > 0 && p95 >= median);
    }
    if (result.motion.summedPassMs) {
      assert(result.motion.passesMs.repair);
      assert(result.motionReference.passesMs.buildLinks);
      assert(!result.camera.passesMs.bounce && !result.relight.passesMs.repair);
      assert(!result.relight.passesMs.geometry, 'unchanged projection should reuse depth and normals');
      assert(result.motion.passesMs.geometry, 'moving geometry should be rasterized again');
    }
    await page.locator('#close-report').click();
    await restored(next);
    console.log('Benchmark cancellation, phase selection, local report and scene restoration passed');
  },
  { width: 640, height: 520 }
);
