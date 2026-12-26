// This comparison is readable without WebGPU. Verify the numbers against the
// checked-in measurements and both images against the selected gallery.
import { inBrowser } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const data = async (name) =>
  JSON.parse(await readFile(new URL('../docs/' + name + '.json', import.meta.url)));
const quality = await data('quality');
const paired = await data('paired');
const profiles = await data('profiles');
const keys = ['baseline', 'candidate'];
await inBrowser(async (page, url) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await page.goto(url + '?scene=atrium');
  await page.locator('#still-controls').waitFor();
  const link = page.locator('#still-controls .study-link');
  assert(await link.isVisible());
  assert.equal(await link.getAttribute('href'), 'study/?scene=atrium');
  await page.goto(url + 'study/?scene=atrium');
  await page.locator('#memory strong').waitFor();
  const wipe = page.locator('#wipe');
  assert.equal(await page.locator('#name').innerText(), 'The Atrium');
  const labels = (id) => page.locator(id + ' strong').allTextContents();
  for (const scene of ['nocturne', 'atrium', 'cornell']) {
    await page.locator('[data-scene="' + scene + '"]').click();
    assert.equal(new URL(page.url()).searchParams.get('scene'), scene);
    assert.equal(await page.locator('#live').getAttribute('href'), '../?scene=' + scene);
    await page.evaluate(async () => {
      for (const i of document.querySelectorAll('.pane img')) await i.decode();
    });
    const images = await page
      .locator('.pane img')
      .evaluateAll((list) => list.map((i) => [i.src, i.naturalWidth, i.naturalHeight]));
    assert.deepEqual(images, [
      [url + 'assets/' + scene + '-full.jpg', 1440, 810],
      [url + 'study/original-' + scene + '.jpg', 1440, 810],
    ]);
    for (const field of ['raw', 'displayed']) {
      await page.locator('#field').selectOption(field);
      const values = keys.map((key) => {
        const results = quality.balanced[key][scene][96];
        const value = field === 'raw' ? results.settled.raw : results.displayed;
        return (value.normalizedRMSE * 100).toFixed(2) + '%';
      });
      assert.deepEqual(await labels('#lighting'), values);
    }
    for (const preset of ['performance', 'balanced']) {
      const toggle = page.locator('[data-timing="' + preset + '"]');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      for (const phase of ['motion', 'relight', 'divider', 'exposure', 'camera']) {
        await page.locator('#phase').selectOption(phase);
        const result = paired[preset][scene][phase];
        assert.deepEqual(
          await labels('#timing'),
          keys.map((k) => result[k].wallMs.median.toFixed(1) + ' ms')
        );
      }
    }
    for (const quality of ['eco', 'balanced', 'fine']) {
      await page.locator('#profile').selectOption(quality);
      const row = profiles.find((p) => p.id === scene && p.quality === quality);
      assert.equal(
        await page.locator('#memory strong').innerText(),
        (row.memoryBytes.total / 1048576).toFixed(1) + ' MiB'
      );
      assert((await page.locator('#memory-note').innerText()).includes(row.linksPerTexel + ' rays'));
    }
    for (const [key, value] of [
      ['Home', 0],
      ['End', 100],
      ['ArrowLeft', 99],
    ]) {
      await wipe.press(key);
      assert.equal(Number(await wipe.inputValue()), value);
      assert.equal(
        await page.locator('#frame').evaluate((el) => el.style.getPropertyValue('--split')),
        value + '%'
      );
    }
    await page.locator('#zoom').click();
    assert.equal(await page.locator('#zoom').getAttribute('aria-pressed'), 'true');
    await page.locator('#zoom').click();
  }
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [768, 1000],
    [667, 380],
    [390, 844],
    [320, 600],
  ]) {
    await page.setViewportSize({ width, height });
    const bounds = await wipe.boundingBox();
    await wipe.click({ position: { x: bounds.width * 0.35, y: bounds.height * 0.5 } });
    assert(Math.abs(Number(await wipe.inputValue()) - 35) <= 1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert(!overflow, 'Overflow at ' + width);
  }
  assert(await page.locator('#error').isHidden());
  const privateFile = await page.request.get(url + '.git/config');
  assert.equal(privateFile.status(), 404);
  console.log('Study images, comparisons, data, deep links and responsive layouts passed');
});
