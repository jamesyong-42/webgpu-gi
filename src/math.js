export const add = (a, b) => a.map((x, i) => x + b[i]);
export const sub = (a, b) => a.map((x, i) => x - b[i]);
export const mul = (a, k) => a.map((x) => x * k);
export const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
export const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
export const unit = (a) => mul(a, 1 / Math.max(1e-20, Math.hypot(...a)));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const lerp = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
export const rad = (angle) => (angle * Math.PI) / 180;
export const up = [0, 1, 0];

// Intrinsic Y, X, Z rotations in degrees. Basis vectors are matrix columns.
export function basis([x, y, z] = [0, 0, 0]) {
  const [sx, sy, sz] = [x, y, z].map((a) => Math.sin(rad(a)));
  const [cx, cy, cz] = [x, y, z].map((a) => Math.cos(rad(a)));
  return [
    [cy * cz + sy * sx * sz, cx * sz, cy * sx * sz - sy * cz],
    [sy * sx * cz - cy * sz, cx * cz, sy * sz + cy * sx * cz],
    [sy * cx, -sx, cy * cx],
  ];
}

export function transform(axes, [x, y, z]) {
  return add(add(mul(axes[0], x), mul(axes[1], y)), mul(axes[2], z));
}

export function orbit(look, yaw, pitch, radius) {
  const a = rad(yaw),
    b = rad(pitch);
  return add(look, mul([Math.sin(a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)], radius));
}
