import { motionAt } from '../src/motion.js';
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

for (const scene of scenes) {
  test(scene.name + ' keeps the near plane away from scenery across the camera range', () => {
    const { first, count } = scene.motion;
    const boxes = [...scene.objects];
    for (const progress of [0.25, 0.5, 0.75, 1]) {
      boxes.push(...motionAt(scene, progress).objects.slice(first, first + count));
    }
    for (const preset of scene.cameras) {
      assert.deepEqual(constrain(structuredClone(preset), scene), preset);
      for (let yaw = -75; yaw <= 75; yaw += 5)
        for (let pitch = -40; pitch <= 70; pitch += 10)
          for (let radius = 3; radius <= 12; radius += 0.5) {
            const c = constrain({ ...preset, yaw, pitch, radius }, scene);
            const eye = orbit(c.target, c.yaw, c.pitch, c.radius);
            // A conservative gap around the eye, larger than the near distance.
            for (const { lo, hi } of boxes) {
              if (
                eye[0] < lo[0] - 0.05 ||
                eye[0] > hi[0] + 0.05 ||
                eye[1] < lo[1] - 0.05 ||
                eye[1] > hi[1] + 0.05 ||
                eye[2] < lo[2] - 0.05 ||
                eye[2] > hi[2] + 0.05
              )
                continue;
              assert.fail('camera at ' + eye + ' overlaps bounds ' + lo + ' / ' + hi);
            }
          }
    }
  });
}
