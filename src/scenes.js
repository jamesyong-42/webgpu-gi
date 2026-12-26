import { sceneBuilder, tube } from './geometry.js';
import { add, orbit, unit } from './math.js';

function material(albedo, roughness = 0.78, finish = 0, metal = 0) {
  return { albedo, roughness, finish, metal };
}
const plaster = material([0.74, 0.71, 0.63]);
const concrete = material([0.55, 0.51, 0.445], 0.81, 1);
const pearl = material([0.78, 0.75, 0.65], 0.55, 3);
const black = material([0.026, 0.023, 0.02], 0.59);
const bronze = material([0.69, 0.32, 0.11], 0.26, 5, 0.76);
const oak = material([0.46, 0.185, 0.055], 0.63, 2);
const chrome = material([0.91, 0.93, 0.96], 0.085, 0, 1);
const red = material([0.78, 0.035, 0.007], 0.32, 0, 0.4);
const water = material([0.008, 0.062, 0.06], 0.135, 6);
const basalt = material([0.065, 0.07, 0.076], 0.48, 3);
const source = (emission) => ({ albedo: [0, 0, 0], emission });
const top = { faces: 8 },
  ceiling = { faces: 4 },
  left = { faces: 2 },
  right = { faces: 1 },
  front = { faces: 32 };

const cam = (target, yaw, pitch, radius, fov) => ({ target, yaw, pitch, radius, fov });
const sun = (angle, elevation, sky, intensity, emission = 1, skyColor = [0.35, 0.57, 0.94]) => ({
  angle,
  elevation,
  sky,
  intensity,
  emission,
  skyColor,
});

function atrium() {
  const { objects, box, cylinder } = sceneBuilder();
  // Reflecting court. The polished plane sits between three limestone walks.
  box([0, -0.19, 0], [14, 0.22, 20], water, top);
  box([-5.37, 0, 0], [3.3, 0.23, 20], pearl);
  box([5.05, 0, 0], [3.9, 0.23, 20], pearl);
  box([-0.31, 0, -5.4], [6.82, 0.23, 3.2], pearl);
  box([-0.31, 0.01, 8.2], [6.82, 0.23, 2.4], pearl);
  box([0, 3.56, -7.12], [14, 7.35, 0.24], concrete, front);
  box([7.16, 3.56, 0.5], [0.32, 7.35, 15], concrete, right);
  box([-7.16, 1.02, 0], [0.32, 2.3, 14], concrete, left);
  box([-7.16, 6.55, 0], [0.32, 1.3, 14], concrete, left);
  box([-6.42, 3.55, -5.75], [1.2, 7.32, 2.5], concrete);
  for (let z = -4.48; z < 7; z += 1.5) box([-6.82, 4.03, z], [0.38, 3.74, 0.13], black, { density: 0.45 });
  // Timber fins and an interrupted gallery wall at the far end.
  box([-3.56, 3.5, -6.72], [5.9, 7, 0.38], oak, front);
  for (let i = 0; i < 19; i++) box([-6.3 + i * 0.31, 3.5, -6.36], [0.094, 7, 0.31], oak, { density: 0.45 });
  box([0.29, 3.52, -6.52], [1.9, 7.05, 1.14], concrete);
  // Cantilevered treads climb towards a sunlit landing on the right.
  for (let i = 0; i < 15; i++) {
    const y = 0.17 + i * 0.18,
      z = 1.32 - i * 0.42;
    box([5.1, y, z], [3.74, 0.16, 0.42], pearl, { density: 0.75 });
    box([5.1, (y - 0.1) / 2, z], [3.4, y - 0.08, 0.42], basalt, { density: 0.38 });
  }
  box([5.11, 1.4, -5.88], [3.78, 2.78, 2.24], pearl);
  box([3.035, 1.55, -5.85], [0.39, 3.1, 2.3], concrete);
  box([0, 7.29, -5.65], [14, 0.38, 2.7], concrete, ceiling);
  box([0, 7.29, 5.45], [14, 0.38, 4.5], concrete, ceiling);
  for (let x = -6.8; x < 7; x += 1.45) box([x, 7.04, -0.55], [0.28, 0.52, 7.5], plaster, { density: 0.65 });

  const center = [-0.75, 0, 0.35];
  cylinder(add(center, [0, 0.06, 0]), 1.96, 0.4, basalt);
  cylinder(add(center, [0, 0.275, 0]), 1.87, 0.05, bronze);
  cylinder(add(center, [0, 0.405, 0]), 1.89, 0.22, pearl);
  const first = objects.length;
  tube(
    objects,
    (t) => {
      const x = Math.sin(t) + 2 * Math.sin(2 * t),
        y = Math.cos(t) - 2 * Math.cos(2 * t);
      return add(center, [0.55 * x, 2.344 + 0.53 * y, -0.57 * Math.sin(3 * t)]);
    },
    0.245,
    red,
    96
  );
  return {
    motion: { first, count: objects.length - first, pivot: center, translation: [0, 0, 0], angle: 360 },
    id: 'atrium',
    name: 'The Atrium',
    // Inside the window mullions and clear of the lowest stair.
    orbitLimits: { halfWidth: 6.42, ceiling: 6.6, minZ: 1.72, minRadius: 4.2, maxRadius: 12 },
    objects,
    bounds: { center: [0, 3, 0], radius: 13 },
    cameras: [
      cam([-0.32, 1.87, -0.52], -17, 3.5, 9.9, 41),
      cam([-0.75, 2, 0.35], 29, 5, 6, 40),
      cam([-0.69, 1.5, -0.2], -27, 18, 8.65, 42),
    ],
    light: sun(-69, 27, 0.23, [4.7, 3.54, 2.53]),
    exposure: 0.79,
    glow: 0.081,
    haze: 0.0075,
  };
}
function cornell() {
  const { objects, box, sphere } = sceneBuilder();
  const ivory = material([0.73, 0.71, 0.67]);
  const vermilion = material([0.81, 0.083, 0.031]),
    teal = material([0.019, 0.46, 0.41]);
  box([0, -0.1, 0], [8, 0.2, 8], ivory, top);
  box([0, 2.5, -4.1], [8, 5, 0.2], ivory, front);
  box([-4.1, 2.5, 0], [0.2, 5, 8], vermilion, left);
  box([4.1, 2.5, 0], [0.2, 5, 8], teal, right);
  box([0, 5.1, -3.5], [8, 0.2, 1], ivory);
  box([0, 5.1, 2.55], [8, 0.2, 2.9], ivory);
  for (let x = -3.7; x < 4; x += 1.48) box([x, 5.1, -0.95], [0.38, 0.2, 4.1], ivory);
  box([0.94, 0.47, -0.25], [2, 0.94, 2], ivory, { rotate: [0, 13, 0] });
  const first = objects.length;
  sphere([0.94, 1.84, -0.25], 0.9, chrome, { density: 0.5 });
  box([-1.55, 1.35, -1.3], [1.44, 2.7, 1.5], ivory, { rotate: [0, -14, 0] });
  box([-1.8, 0.37, 0.54], [1.72, 0.74, 1.6], vermilion);
  box([2.8, 1.76, -2.95], [0.82, 3.52, 2.1], teal);
  return {
    motion: { first, count: 1, pivot: [0.94, 1.84, -0.25], translation: [-1.2, 1.95, 0.32], angle: 0 },
    id: 'cornell',
    name: 'Color Study',
    // Stay beyond the foreground pedestal and the raised sphere.
    orbitLimits: { halfWidth: 3.8, ceiling: 4.83, minZ: 1.5, minRadius: 3.3, maxRadius: 9.8 },
    objects,
    bounds: { center: [0, 2.5, 0], radius: 7 },
    cameras: [
      cam([0, 1.98, -0.5], -4.3, 6.3, 7.5, 48),
      cam([0.3, 1.73, -0.5], -22, 10, 5.25, 46),
      cam([0, 1.6, -1], 17, 20, 6, 50),
    ],
    light: sun(-58, 51, 0.88, [5.2, 4.35, 3.25]),
    exposure: 1.03,
    glow: 0.055,
    haze: 0,
  };
}

function nocturne() {
  const { objects, box, sphere, cylinder } = sceneBuilder();
  const wall = material([0.42, 0.41, 0.44], 0.7, 1);
  const tile = material([0.15, 0.16, 0.21], 0.25, 4);
  const coral = source([10.5, 0.64, 0.14]),
    ice = source([0.07, 1.15, 7.6]);
  box([0, -0.1, 0], [10, 0.2, 18], tile, top);
  box([0, 5.6, 0], [10, 0.2, 18], wall, ceiling);
  box([-5.1, 2.75, 0], [0.2, 5.5, 18], wall, left);
  box([5.1, 2.75, 0], [0.2, 5.5, 18], wall, right);
  box([0, 2.75, -9.1], [10, 5.5, 0.2], wall, front);
  for (let i = 0; i < 6; i++) {
    const z = 4.6 - i * 2.3;
    for (const sign of [-1, 1]) {
      box([sign * 4.1, 2.75, z], [1.8, 5.5, 1.15], wall);
      box([sign * 3.15, 2.75, z], [0.11, 4.8, 0.58], sign < 0 ? coral : ice);
    }
    box([0, 5.25, z], [6.5, 0.5, 1.15], wall);
  }
  box([0, 2.7, -8.88], [3.1, 5.35, 0.2], source([4.2, 1.61, 0.32]), front);
  cylinder([0, 0.13, -0.8], 1.82, 0.26, basalt);
  cylinder([0, 0.29, -0.8], 1.78, 0.06, coral);
  cylinder([0, 0.42, -0.8], 1.82, 0.2, black);
  const first = objects.length;
  sphere([0, 2.14, -0.8], 1.42, chrome);
  sphere([-1.43, 0.88, 0.04], 0.36, plaster);
  return {
    motion: { first, count: 1, pivot: [0, 2.14, -0.8], translation: [0.95, 1.3, -0.35], angle: 0 },
    id: 'nocturne',
    name: 'After Hours',
    // Follow the open passage inside the luminous columns.
    orbitLimits: { halfWidth: 2.92, ceiling: 4.8, minZ: 1.2, minRadius: 3.35, maxRadius: 9.6 },
    objects,
    bounds: { center: [0, 2.75, 0], radius: 12 },
    cameras: [
      cam([0, 2.1, -1], 0, 1, 8.3, 49),
      cam([0, 1.93, -0.8], 24, 7, 5.4, 47),
      cam([0, 2, -1], -8, -6, 7.6, 44),
    ],
    light: sun(25, 48, 0.01, [0, 0, 0]),
    exposure: 0.88,
    glow: 0.22,
    haze: 0,
  };
}

export const scenes = [atrium(), cornell(), nocturne()];
export function initialState(scene) {
  return {
    camera: structuredClone(scene.cameras[0]),
    lighting: lightAt(scene.light),
    motion: 0,
    mode: 1,
    split: 0.5,
    exposure: scene.exposure,
    haze: scene.haze,
    glow: scene.glow,
    reflections: true,
  };
}
export function lightAt(settings) {
  return { ...settings, sun: unit(orbit([0, 0, 0], settings.angle, settings.elevation, 1)) };
}
