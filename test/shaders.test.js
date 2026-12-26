import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { translate } from 'naga-wasm';
import { shaderSource } from '../src/resources.js';

const source = await shaderSource((path) => readFile(new URL(path), 'utf8'));
const entries = [
  'buildLinks',
  'collect',
  'repair',
  'inject',
  'bounce',
  'filterCards',
  'shadowVS',
  'cameraVS',
  'geometryFS',
  'fullscreen',
  'shade',
  'bright',
  'blurX',
  'blurY',
  'present',
].sort();

for (const to of ['hlsl', 'msl']) {
  test('Naga translates every entry point to ' + to.toUpperCase(), () => {
    const { code, reflection } = translate({ from: 'wgsl', to, source });
    const outputs = reflection.entryPoints;
    assert.deepEqual(Object.keys(outputs).sort(), entries);
    for (const name of entries) {
      assert(outputs[name].name, 'Failed to emit ' + name);
      assert(code.includes(outputs[name].name));
    }
  });
}

test('Naga emits a SPIR-V module', () => {
  const words = translate({ from: 'wgsl', to: 'spirv', source });
  assert(words instanceof Uint32Array && words.length > 5);
  assert.equal(words[0], 0x07230203);
});
