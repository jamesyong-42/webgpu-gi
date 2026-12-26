import { chromium } from 'playwright';
import { serve } from '../server.mjs';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Load modules and WGSL from a second local tree without modifying it.
export function mountCheckout(page, url, directory, prefix = '') {
  return page.route(url + prefix + 'src/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice(prefix.length + 1);
    if (!/^src\/[a-zA-Z0-9_/-]+\.(js|wgsl)$/.test(file)) return route.abort();
    return route.fulfill({
      body: await readFile(resolve(directory, file)),
      contentType: file.endsWith('.js') ? 'text/javascript' : 'text/plain',
    });
  });
}

export async function inBrowser(run, { hardware = false, width = 960, height = 600 } = {}) {
  const server = serve(0);
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  const errors = [];
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME || undefined,
      args: hardware
        ? []
        : [
            '--enable-unsafe-webgpu',
            '--enable-features=Vulkan',
            '--use-vulkan=swiftshader',
            '--use-angle=swiftshader',
            '--use-webgpu-adapter=swiftshader',
            '--disable-vulkan-surface',
          ],
    });
    const page = await browser.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(120000);
    page.on('pageerror', (e) => {
      errors.push(e);
      console.error(e);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(new Error(m.text()));
      console.log(m.text());
    });
    await run(page, url);
    if (errors.length) throw errors[0];
  } finally {
    await browser?.close();
    server.close();
  }
}
