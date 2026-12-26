import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { translate } from 'naga-wasm';
import { shaderSource } from '../src/resources.js';

const source = await shaderSource((path) => readFile(new URL(path), 'utf8'));
const entries = [
  'buildPanelCDF',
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
  'polished',
  'sampleGloss',
  'filterGlossX',
  'resolveGloss',
  'bright',
  'blurX',
  'blurY',
  'present',
].sort();

for (const to of ['hlsl', 'msl']) {
  test('Naga translates every entry point to ' + to.toUpperCase(), () => {
    // Naga defaults to MSL 1.0. The Metal reverse_bits intrinsic used by
    // the temporal sampling sequence is available starting in MSL 1.2.
    const writeOptions = to === 'msl' ? { langVersion: [1, 2] } : undefined;
    const { code, reflection } = translate({ from: 'wgsl', to, source, writeOptions });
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
