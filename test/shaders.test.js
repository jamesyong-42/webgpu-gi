import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseWgsl, translate, validate } from 'naga-wasm';
import { shaderSource } from '../src/resources.js';

const moduleText = await shaderSource((path) => readFile(new URL(path), 'utf8'));
const entries = [
  'buildPanelCDF',
  'buildLinks',
  'collect',
  'repair',
  'inject',
  'injectChange',
  'bounce',
  'motionEstimate',
  'motionUpdate',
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

test('Naga validates the production WGSL with its pipeline overrides', () => {
  validate(parseWgsl(moduleText));
});

// naga-wasm exposes validation and target writers, but its writers expect
// resolved constants. Translate the two values supplied by the renderer.
for (const enabled of [false, true]) {
  const source = moduleText.replace(
    'override PANEL_SAMPLING: bool = true;',
    'const PANEL_SAMPLING: bool = ' + enabled + ';'
  );
  assert.notEqual(moduleText, source);
  const mode = enabled ? ' with emitter proposals' : ' with cosine rays only';
  for (const to of ['hlsl', 'msl']) {
    test('Naga translates every entry point to ' + to.toUpperCase() + mode, () => {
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

  test('Naga emits a SPIR-V module' + mode, () => {
    const words = translate({ from: 'wgsl', to: 'spirv', source });
    assert(words instanceof Uint32Array && words.length > 5);
    assert.equal(words[0], 0x07230203);
  });
}
