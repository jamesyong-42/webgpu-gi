import { chromium } from 'playwright';
import { serve } from '../server.mjs';
import { once } from 'node:events';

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
