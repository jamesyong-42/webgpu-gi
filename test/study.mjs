// This comparison is readable without WebGPU. Verify the numbers against the
// checked-in measurements and both images against the selected gallery.
import { inBrowser } from './browser.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { unpackFields, compareFields } from '../study/fields.js';

const data = async (name) =>
  JSON.parse(await readFile(new URL('../docs/' + name + '.json', import.meta.url)));
const quality = await data('quality');
const paired = await data('paired');
const profiles = await data('profiles');
const paths = await data('paths');
const keys = ['baseline', 'candidate'];
await inBrowser(async (page, url) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await page.goto(url + '?scene=atrium');
  await page.locator('#still-controls').waitFor();
  const link = page.locator('#still-controls .study-link');
  assert(await link.isVisible());
  assert.equal(await link.getAttribute('href'), 'study/?scene=atrium');
  await page.goto(url + 'study?scene=atrium');
  assert.equal(page.url(), url + 'study/?scene=atrium');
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
    await page.locator('#map-view[data-scene="' + scene + '"]').waitFor();
    assert.equal(await page.locator('#reference').isVisible(), scene === 'cornell');
    const { rectangles } = quality.balanced.layouts[scene];
    const response = await page.request.get(url + 'study/' + scene + '.bin');
    const buffer = new Uint8Array(await response.body());
    const fields = unpackFields(buffer.buffer, quality.balanced.candidate[scene].receivers);
    const surfaces = page.locator('#surface');
    assert.equal(await surfaces.locator('option').count(), rectangles.length);
    for (const field of ['raw', 'displayed']) {
      await page.locator('#field').selectOption(field);
      const values = keys.map((key) => {
        const results = quality.balanced[key][scene][96];
        const value = field === 'raw' ? results.settled.raw : results.displayed;
        return (value.normalizedRMSE * 100).toFixed(2) + '%';
      });
      assert.deepEqual(await labels('#lighting'), values);
      const suffix = field === 'raw' ? 'Raw' : '';
      const original = fields['original' + suffix],
        updated = fields['updated' + suffix];
      const measurements = [original, updated].map(
        (v) => (100 * compareFields(fields.reference, v).error).toFixed(2) + '%'
      );
      assert.deepEqual(measurements, values);
      let start = 0;
      for (const [index, [, , w, h]] of rectangles.entries()) {
        await surfaces.selectOption(String(index));
        const slice = (a) => a.subarray(start, start + 3 * w * h);
        const errors = [original, updated].map(
          (v) => (100 * compareFields(slice(fields.reference), slice(v)).error).toFixed(2) + '%'
        );
        assert.deepEqual(await labels('#map-view'), errors);
        const size = await page
          .locator('canvas')
          .first()
          .evaluate((el) => [el.width, el.height]);
        assert.deepEqual(size, [Math.max(w, h), Math.min(w, h)]);
        start += w * h * 3;
      }
      assert.equal(start, fields.reference.length);
    }
    await page.locator('#map-mode').selectOption('raw-light');
    assert(await page.locator('#ramp').isHidden());
    assert.equal(await page.locator('#field').inputValue(), 'raw');
    const initialCell = await page.locator('#sample').textContent();
    const map = page.locator('.map-plane canvas').first();
    await map.press('ArrowRight');
    assert.notEqual(await page.locator('#sample').textContent(), initialCell);
    await map.press('ArrowLeft');
    assert.equal(await page.locator('#sample').textContent(), initialCell);
    await map.click({ position: { x: 1, y: 1 } });
    assert.match(await page.locator('#sample').textContent(), /^Cell 1, 1 /);
    await page.locator('#map-mode').selectOption('displayed');
    assert(await page.locator('#ramp').isVisible());
    for (const preset of ['performance', 'balanced']) {
      const toggle = page.locator('[data-timing="' + preset + '"]');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
      for (const phase of ['motion', 'relight', 'divider', 'exposure', 'camera']) {
        await page.locator('#phase').selectOption(phase);
        const result = paired[preset][scene][phase];
        const tally = result.faster + ' of ' + paired[preset][scene].samples + ' pairs';
        assert((await page.locator('#timing-note').innerText()).includes(tally));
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
  // The CPU check samples 241 points outside other solids across four surfaces.
  // Verify all 16 error labels against the tracer's own aggregate statistics.
  const reference = page.locator('#reference');
  await reference.selectOption('paths');
  assert.equal(new URL(page.url()).searchParams.get('reference'), 'paths');
  for (const [id, stats] of paths.surfaces.entries()) {
    await page.locator('#surface').selectOption(String(id));
    const description = await page.locator('#map-info').innerText();
    assert(description.startsWith(stats.receivers + ' points'));
    assert(description.includes(paths.pathsPerReceiver.toLocaleString('en-US')));
    for (const [mode, suffix] of [
      ['displayed', ''],
      ['raw', 'Raw'],
    ]) {
      await page.locator('#map-mode').selectOption(mode);
      assert.deepEqual(
        await labels('#map-view'),
        ['original', 'updated'].map((key) => (100 * stats[key + suffix].normalizedRMSE).toFixed(2) + '%')
      );
    }
  }
  await page.goto(url + 'study/?scene=cornell&reference=paths#map-title');
  await page.reload();
  await page.locator('#map-view[data-scene="cornell"]').waitFor();
  assert.equal(await reference.inputValue(), 'paths');
  const canvas = page.locator('canvas').first();
  const first = paths.receivers[0];
  const rgb = first.A.map((v, k) => ((v + first.B[k]) / 2).toFixed(3)).join(' / ');
  await canvas.click({ position: { x: 1, y: 1 } });
  assert.equal(await page.locator('.linear').first().innerText(), rgb);
  for (let n = 0; n < 6; n++) await canvas.press('ArrowRight');
  assert.match(await page.locator('#sample').innerText(), /Excluded/);
  assert.deepEqual(await page.locator('.linear').allTextContents(), Array(3).fill('No sample'));
  await reference.selectOption('atlas');
  assert.equal(new URL(page.url()).searchParams.has('reference'), false);
  assert.equal(await canvas.evaluate((c) => c.width), 64);
  await reference.selectOption('paths');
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
