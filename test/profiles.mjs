// Exercise the actual profile allocations at representative display sizes.
// Keep the test draw small and odd-sized. The atlas, shadow resolution and
// ray budget remain those of the profile throughout the draw.
import { inBrowser } from './browser.mjs';

await inBrowser(
  async (page, url) => {
    await page.goto(url + 'src/math.js');
    const result = await page.evaluate(async () => {
      const { scenes, initialState } = await import('/src/scenes.js');
      const { createRenderer, profiles } = await import('/src/renderer.js');
      const { readFrame } = await import('/src/save.js');
      const r = await createRenderer(document.createElement('canvas'), { onTiming: () => {} });
      const sizes = { eco: [1024, 576], balanced: [1600, 900], fine: [2560, 1440] };
      const rows = [];
      try {
        for (const [quality, profile] of Object.entries(profiles)) {
          const [width, height] = sizes[quality];
          for (const scene of scenes) {
            r.setScene(scene, profile);
            r.resize(width, height);
            const { texels } = r.atlas;
            const bytes = r.links.size;
            const cap = Math.min(96 * 1024 * 1024, r.device.limits.maxStorageBufferBindingSize);
            if (
              bytes !== 16 * r.batches * texels ||
              bytes > cap ||
              (r.batches < profile.batches && bytes + 16 * texels <= cap)
            )
              throw Error('Incorrect link allocation');
            const shadow = r.shadow.texture.width;
            if (shadow !== (scene.light.intensity.some(Boolean) ? profile.shadow : 1))
              throw Error('Incorrect shadow allocation');
            const screen = r.memoryBytes.screen;
            const expected =
              (32 + (r.hasGloss ? 8 : 0)) * width * height +
              16 * Math.ceil(width / 4) * Math.ceil(height / 4) +
              16;
            if (screen !== expected)
              throw Error('Unexpected screen bytes ' + screen + ', expected ' + expected);
            const row = {
              id: scene.id,
              quality,
              width,
              height,
              texels,
              shadow,
              linksPerTexel: 4 * r.batches,
              linkBytes: bytes,
              glossy: r.hasGloss,
              memoryBytes: r.memoryBytes,
            };
            r.resize(193, 109);
            if (!r.draw(initialState(scene))) throw Error('No first frame');
            const frame = await readFrame(r);
            const lit = frame.data.some((v, i) => i % 4 !== 3 && v > 64);
            if (!lit || r.memoryBytes.scene !== row.memoryBytes.scene) throw Error('Invalid profile draw');
            rows.push(row);
          }
        }
        return rows;
      } finally {
        r.destroy();
      }
    });
    console.log(JSON.stringify(result, null, 2));
  },
  { hardware: process.env.HARDWARE === '1' }
);
