import { clamp, mix, lerp, rad } from './math.js';

// Keep the camera inside the side walls and above the floor. The gallery
// opens towards +Z, so there is room to pull back to frame the whole space.
export function constrain(camera, scene) {
  const [x, y, z] = camera.target;
  const { halfWidth, ceiling, minZ, minRadius, maxRadius } = scene.orbitLimits;
  camera.radius = clamp(camera.radius, minRadius, maxRadius);
  const r = camera.radius;
  const deg = (a) => (Math.asin(clamp(a, -0.96, 0.96)) * 180) / Math.PI;
  // Project the allowed orbit onto the near boundary of the clear space.
  // Solve pitch first, then yaw on the resulting horizontal circle.
  const angleLimit = (radius) => (Math.acos(clamp((minZ - z) / radius, 0, 1)) * 180) / Math.PI;
  const pitch = angleLimit(r);
  camera.pitch = clamp(
    camera.pitch,
    Math.max(-pitch, deg((0.36 - y) / r)),
    Math.min(pitch, deg((ceiling - y) / r))
  );
  const side = r * Math.cos(rad(camera.pitch));
  const yaw = angleLimit(side);
  camera.yaw = clamp(
    camera.yaw,
    Math.max(-yaw, deg((-halfWidth - x) / side)),
    Math.min(yaw, deg((halfWidth - x) / side))
  );
  return camera;
}

export function interpolate(a, b, t) {
  const k = t * t * (3 - 2 * t);
  const c = { target: lerp(a.target, b.target, k) };
  for (const key of ['pitch', 'yaw', 'radius', 'fov']) c[key] = mix(a[key], b[key], k);
  return c;
}

// Gesture events use CSS pixels and pointer capture. One finger orbits,
// two fingers zoom. End the pinch cleanly if either pointer is cancelled.
export function bindCamera(canvas, onMove) {
  const pointers = new Map();
  const span = () => {
    const [a, b] = pointers.values();
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  };
  canvas.onpointerdown = (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
  };
  canvas.onpointermove = (e) => {
    const old = pointers.get(e.pointerId);
    if (!old) return;
    const before = pointers.size === 2 ? span() : 0;
    pointers.set(e.pointerId, e);
    if (pointers.size === 1) {
      const sensitivity = 135 / Math.max(400, canvas.clientHeight);
      onMove((old.clientX - e.clientX) * sensitivity, (e.clientY - old.clientY) * sensitivity, 1);
    } else if (before > 0) onMove(0, 0, before / Math.max(1, span()));
  };
  canvas.onpointerup =
    canvas.onpointercancel =
    canvas.onlostpointercapture =
      (e) => pointers.delete(e.pointerId);
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaMode === 0 ? 1 : 18;
      onMove(0, 0, Math.exp(clamp(e.deltaY * factor * 0.001, -0.3, 0.3)));
    },
    { passive: false }
  );
  canvas.onkeydown = (e) => {
    const move = {
      ArrowLeft: [-3, 0, 1],
      ArrowRight: [3, 0, 1],
      ArrowUp: [0, 3, 1],
      ArrowDown: [0, -3, 1],
      '+': [0, 0, 0.92],
      '=': [0, 0, 0.92],
      '-': [0, 0, 1.08],
    }[e.key];
    if (move) {
      e.preventDefault();
      onMove(...move);
    }
  };
}
