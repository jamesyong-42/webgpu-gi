import assert from 'node:assert/strict';
import { inBrowser } from './browser.mjs';
import { scenes } from '../src/scenes.js';

await inBrowser(async (page, url) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await page.goto(url);
  await page.locator('#still-controls').waitFor();
  assert.equal((await page.locator('#status span').textContent()).trim(), 'Stills');
  for (const scene of scenes) {
    await page.locator('#scene').click();
    await page.locator('[data-id="' + scene.id + '"]').click();
    for (const mode of [0, 2, 3, 1]) {
      await page.locator('[data-mode="' + mode + '"]').click();
      const stills = await page.evaluate(async () => {
        const images = [...document.querySelectorAll('#still img:not([hidden])')];
        await Promise.all(images.map((i) => i.decode()));
        return images.map((i) => [i.src, i.naturalWidth, i.naturalHeight]);
      });
      assert.equal(stills.length, mode === 3 ? 2 : 1);
      for (const [src, w, h] of stills) {
        assert(src.includes(scene.id));
        assert(w > 0 && h > 0);
      }
    }
  }
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [740, 550],
    [390, 844],
    [320, 600],
    [667, 375],
  ]) {
    await page.setViewportSize({ width, height });
    const { overflow, visible } = await page.evaluate(() => ({
      overflow: document.body.scrollWidth > innerWidth,
      visible: document.getElementById('stage').clientHeight > 120,
    }));
    assert(!overflow && visible, 'layout ' + width + ' × ' + height);
  }
  console.log('All nine stills, scene switching, compare and responsive layouts passed.');
});
