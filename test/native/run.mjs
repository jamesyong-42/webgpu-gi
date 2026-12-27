// Exercise the same shader and transport fixtures on a native Dawn backend.
// Only the DOM presentation surface and browser resource loading need adapters.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { create, globals } from 'webgpu';
import { runFixtures } from '../fixtures.mjs';

const root = new URL('../../', import.meta.url);
const baseline = process.env.BASELINE && pathToFileURL(resolve(process.env.BASELINE)).href;
const shaders = [new URL('src/shaders/', root).href];
if (baseline) shaders.push(baseline + '/src/shaders/');
registerHooks({
  resolve(id, context, next) {
    return next(id.startsWith('/src/') ? new URL(id.slice(1), root).href : id, context);
  },
});
globalThis.fetch = async (path) => {
  const url = new URL(path);
  assert(shaders.some((base) => url.href.startsWith(base)) && url.href.endsWith('.wgsl'));
  return new Response(await readFile(url));
};

// Keep a real WebGPU texture as the destination for the presentation pass.
// The tests read the resolved frame using the gallery's normal copy path.
class OffscreenTarget {
  width = 300;
  height = 150;
  getContext(kind) {
    assert.equal(kind, 'webgpu');
    return this;
  }
  configure(options) {
    this.unconfigure();
    this.options = options;
  }
  getCurrentTexture() {
    if (this.texture?.width !== this.width || this.texture?.height !== this.height) {
      this.texture?.destroy();
      const { device, format, usage } = this.options;
      this.texture = device.createTexture({ size: [this.width, this.height], format, usage });
    }
    return this.texture;
  }
  unconfigure() {
    this.texture?.destroy();
    this.texture = null;
    this.options = null;
  }
}
globalThis.document = {
  createElement(tag) {
    assert.equal(tag, 'canvas');
    return new OffscreenTarget();
  },
};
globalThis.ImageData = class {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(4 * width * height);
  }
};

Object.assign(globalThis, globals);
const backend = process.env.WEBGPU_BACKEND;
navigator.gpu = create(backend ? ['backend=' + backend] : []);
try {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  assert(adapter, 'No compatible native WebGPU adapter');
  const { vendor, architecture, description } = adapter.info;
  console.error('Native WebGPU', vendor, architecture, description);
  if (baseline) {
    const { compareNative } = await import('./compare.mjs');
    await compareNative(baseline);
  } else {
    await runFixtures((check) => check());
    console.log('Native WebGPU fixtures passed.');
  }
} finally {
  // The native polling loop holds the process open while this reference exists.
  delete navigator.gpu;
}
