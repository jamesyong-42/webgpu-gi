import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenes, initialState } from '../src/scenes.js';
import { constrain, interpolate } from '../src/camera.js';
import { orbit, sub } from '../src/math.js';
for (const scene of scenes) {
  test(scene.name + ' supports independent preset states', () => {
    const a = initialState(scene),
      b = initialState(scene);
    a.camera.target[0]++;
    assert.notDeepEqual(a.camera.target, b.camera.target);
    const first = scene.cameras[0],
      last = scene.cameras.at(-1);
    assert.deepEqual(interpolate(first, last, 0), first);
    const end = interpolate(first, last, 1);
    assert(Math.hypot(...sub(end.target, last.target)) < 1e-10);
    for (const k of ['yaw', 'pitch', 'radius', 'fov']) assert(Math.abs(end[k] - last[k]) < 1e-10);
  });
  test(scene.name + ' camera constraints retain valid orbit', () => {
    for (const preset of scene.cameras)
      for (const direction of [-1, 1]) {
        const c = constrain(
          { ...preset, yaw: direction * 900, pitch: direction * 900, radius: direction * 100 },
          scene
        );
        const eye = orbit(c.target, c.yaw, c.pitch, c.radius);
        assert(eye.every(Number.isFinite));
        assert(eye[1] > 0 && c.radius > 0 && Math.abs(c.pitch) < 90);
      }
  });
}
