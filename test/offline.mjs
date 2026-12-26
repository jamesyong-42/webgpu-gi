import assert from 'node:assert/strict';
import { inBrowser } from './browser.mjs';
import { mkdtemp, copyFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// No sibling files, no network. Test both the native WebGPU and stills paths.
const dir = await mkdtemp(join(tmpdir(), 'solstice-'));
const file = join(dir, 'gallery.html');
await copyFile('dist/solstice.html', file);
try {
  await inBrowser(
    async (page) => {
      const requests = [];
      page.on('request', (req) => {
        if (/^https?:/.test(req.url())) requests.push(req.url());
      });
      await page.context().setOffline(true);
      const url = pathToFileURL(file).href;
      await page.goto(url + '?scene=cornell&mode=compare&quality=eco');
      await page.locator('h1 img').evaluate((img) => img.decode());
      const canvas = page.locator('canvas');
      await page.waitForFunction(() => {
        const c = document.querySelector('canvas');
        return c.hidden || Number(c.dataset.frame) >= 2;
      });
      assert(await canvas.isVisible(), await page.locator('#status').getAttribute('title'));
      assert.equal(await canvas.getAttribute('data-mode'), '3');
      assert.equal(await canvas.getAttribute('data-scene'), 'cornell');
      await page.locator('[data-mode="2"]').click();
      await page.waitForFunction(() => document.querySelector('canvas').dataset.mode === '2');
      await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
      await page.goto(url + '?scene=nocturne&mode=compare');
      await page.locator('#still-controls').waitFor();
      await page.locator('#still img').evaluateAll(async (images) => {
        for (const image of images) {
          await image.decode();
          if (!image.src.startsWith('data:image/jpeg') || image.naturalWidth === 0)
            throw Error('Missing embedded image');
        }
      });
      assert.deepEqual(requests, []);
      console.log('Standalone file rendered with WebGPU and without it, offline.');
    },
    { width: 640, height: 520 }
  );
} finally {
  await unlink(file);
  await rmdir(dir);
}
