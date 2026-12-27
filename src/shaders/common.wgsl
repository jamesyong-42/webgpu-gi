// Coordinate system is right handed, Y up. Perspective and shadow depths are 0..1.
struct Frame {
  eye: vec4f, // xyz, vertical cotangent
  forward: vec4f, // xyz, aspect
  right: vec4f,
  up: vec4f,
  sun: vec4f, // toward the sun, shadow half width
  sunX: vec4f, // orthonormal light basis, shadow bias
  sunY: vec4f, // shadow Y axis, tangent of the apparent solar radius
  center: vec4f, // shadow center, full stationary sweep
  sunlight: vec4f, // solar irradiance / pi, sky intensity
  sky: vec4f, // sky color, emitter scale
  screen: vec4f, // resolution, jitter in pixels
  display: vec4f, // exposure, display mode, split fraction, history weight
  solve: vec4f, // link batch (or control gather span), capacity, active batches, step
  settings: vec4f, // history contribution, prior radiance gain, first valid batch, haze
  pivot: vec4f, // initial pivot, first moving primitive
  moved: vec4f, // new pivot, one past last moving primitive
  rotation: vec4f, // cosine and sine of yaw, first and past-last columns to resolve
  sweepLo: vec4f, // xyz bounds, w signed radius for capsule (+) or cylinder (-)
  sweepHi: vec4f, // xyz bounds, w number of light proposals
  post: vec4f, // bloom, view phase, reflections, positive for motion pooling or negative control coefficient
  priorEye: vec4f, // w is zero on a cut
  priorForward: vec4f,
  priorRight: vec4f, // w stores previous jitter X
  priorUp: vec4f, // w stores previous jitter Y
}

struct ObjectData {
  center: vec4f, // xyz, primitive type
  radius: vec4f, // half extents, finish
  x: vec4f, // xyz, material scale
  y: vec4f, // xyz, past-last tube index or negative one-based panel index
  z: vec4f, // xyz, one-based first tube index, zero for disjoint shapes
  diffuse: vec4f, // base color, perceptual roughness
  light: vec4f, // emission, metallic
}

struct Node {
  lo: vec3f,
  id: u32,
  hi: vec3f,
  escape: u32,
}

struct Surface {
  p: vec3f,
  n: vec3f,
}

struct AtlasSample {
  xy: vec2f,
  valid: bool,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> objects: array<ObjectData>;
@group(0) @binding(2) var<storage, read> tree: array<Node>;
@group(0) @binding(3) var<storage, read> cards: array<vec4u>;
@group(0) @binding(4) var<storage, read> tiles: array<vec4u>;
@group(0) @binding(5) var<storage, read_write> links: array<u32>;
@group(0) @binding(6) var shadow: texture_depth_2d;
@group(0) @binding(7) var visibility: sampler_comparison;
@group(0) @binding(8) var linearFilter: sampler;
@group(0) @binding(9) var directMap: texture_2d<f32>;
@group(0) @binding(10) var indirectMap: texture_2d<f32>;
@group(0) @binding(11) var outgoing: texture_2d<f32>;
@group(0) @binding(12) var indirectOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(13) var outgoingOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(14) var directOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(15) var filteredOut: texture_storage_2d<rgba16float, write>;

const PI = 3.141592653589793;
const TAU = 2. * PI;
const BOX = 0u;
const SPHERE = 1u;
const CYLINDER = 2u;
const NONE = 0xffffffffu;
const EPS = 0.001;
const FAR = 1e5;

fn sq(v: f32) -> f32 {
  return v * v;
}

fn hash(value: u32) -> f32 {
  let a = value * 747796405u + 2891336453u;
  let b = ((a >> ((a >> 28u) + 4u)) ^ a) * 277803737u;
  return f32((b >> 22u) ^ b) * (1. / 4294967296.);
}

// Z++ (Ahmed, Pharr and Huang, 2026), temporal interlacing variant.
// Interleave the pixel coordinates into a Morton index, then shuffle it
// with a prefix-preserving permutation in reversed bit order. Each aligned
// 2x2 block visits all four strata of a 1D van der Corput sequence.
fn morton(pixel: vec2u) -> u32 {
  var p = (pixel | (pixel << vec2u(8))) & vec2u(0x00ff00ffu);
  p = (p | (p << vec2u(4))) & vec2u(0x0f0f0f0fu);
  p = (p | (p << vec2u(2))) & vec2u(0x33333333u);
  p = (p | (p << vec2u(1))) & vec2u(0x55555555u);
  return p.x | (p.y << 1u);
}

fn permuteLSB(value: u32, seed: u32) -> u32 {
  var bits = value;
  bits ^= bits * 0x3d20adeau;
  bits += seed;
  bits *= (seed >> 16u) | 1u;
  bits ^= bits * 0x05526c56u;
  bits ^= bits * 0x53a22864u;
  return bits;
}

fn unitFloat(code: u32) -> f32 {
  return (f32(code >> 9u) + .5) * (1. / 8388608.);
}

fn temporalZ(pixel: vec2u, step: u32, seed: u32) -> f32 {
  let bits = permuteLSB(reverseBits(morton(pixel)), seed);
  // Equations 5 and 3. Apply the time index after the spatial shuffle.
  let interlaced = step ^ ((step & 0xaaaaaaaau) << 1u);
  return unitFloat(bits ^ reverseBits(interlaced));
}

// Z++ temporal interlacing for visible GGX normals and sampled
// emitter positions. The second Sobol coordinate is the binary Pascal
// transform of the first. Scramble the two dimensions independently.
fn temporalPoint(pixel: vec2u, step: u32) -> vec2f {
  let z = reverseBits(permuteLSB(reverseBits(morton(pixel)), 0x4b158a91u));
  let index = z ^ step ^ ((step & 0xaaaaaaaau) << 1u);
  var y = index;
  y ^= (y & 0xaaaaaaaau) >> 1u;
  y ^= (y & 0xccccccccu) >> 2u;
  y ^= (y & 0xf0f0f0f0u) >> 4u;
  y ^= (y & 0xff00ff00u) >> 8u;
  y ^= y >> 16u;
  return
    vec2f(
      unitFloat(reverseBits(permuteLSB(index, 0x85ebca77u))),
      unitFloat(reverseBits(permuteLSB(y, 0xac564b05u))),
    );
}

fn axes(o: ObjectData) -> mat3x3f {
  return mat3x3f(o.x.xyz, o.y.xyz, o.z.xyz);
}

fn localPoint(o: ObjectData, p: vec3f) -> vec3f {
  return (p - o.center.xyz) * axes(o) / o.radius.xyz;
}

fn dominant(q: vec3f) -> u32 {
  let a = abs(q);
  return select(select(2u, 1u, a.y >= a.z), 0u, a.x >= max(a.y, a.z));
}

// Select the nearest face in world units on thin boxes. Comparing
// normalized coordinates amplifies rounding error by the aspect ratio
// and can put a hit near a shared edge on an unallocated side card.
fn faceAxis(o: ObjectData, q: vec3f) -> u32 {
  if (u32(o.center.w) != BOX) {
    return dominant(q);
  }
  let d = abs(abs(q) - 1.) * o.radius.xyz;
  return select(select(2u, 1u, d.y <= d.z), 0u, d.x <= min(d.y, d.z));
}

fn faceAxes(q: vec3f, axis: u32) -> vec2f {
  return select(select(q.xy, q.xz, axis == 1u), q.yz, axis == 0u);
}

fn project(o: ObjectData, id: u32, p: vec3f, atlas: vec2f) -> AtlasSample {
  let q = localPoint(o, p);
  let axis = faceAxis(o, q);
  var face = axis * 2u + select(0u, 1u, q[axis] > 0.);
  var uv = faceAxes(q, axis);
  if (u32(o.center.w) == SPHERE) {
    uv /= max(0.0001, abs(q[axis]));
  }
  if (u32(o.center.w) == CYLINDER) {
    if (o.y.w == 0. && abs(q.y) > length(q.xz)) {
      face = select(2u, 3u, q.y > 0.);
      uv = q.xz;
    } else {
      face = 0u;
      uv = vec2f(atan2(q.z, q.x) / PI, q.y);
    }
  }
  let card = vec4f(cards[id * 6u + face]);
  // The 15-bit link rounds UVs by at most 1/65535 per axis. Reserve a
  // little more than that inside both edge texel centers, so bilinear
  // sampling cannot pick up light from the next card after quantization.
  let margin = vec2f(.5) + atlas / 64000.;
  let xy = card.xy + clamp((uv * .5 + .5) * card.zw, margin, max(card.zw - margin, margin));
  return AtlasSample(xy, card.z > 0.);
}

fn surfaceAt(o: ObjectData, face: u32, uv: vec2f) -> Surface {
  let axis = face >> 1u;
  let side = select(-1., 1., (face & 1u) == 1u);
  var n = vec3f(0);
  n[axis] = side;
  var q = select(select(vec3f(uv, side), vec3f(uv.x, side, uv.y), axis == 1u), vec3f(side, uv), axis == 0u);
  if (u32(o.center.w) == SPHERE) {
    q = normalize(q);
    n = q / o.radius.xyz;
  }
  if (u32(o.center.w) == CYLINDER) {
    if (face == 0u) {
      let a = uv.x * PI;
      n = vec3f(cos(a), 0, sin(a));
      q = vec3f(n.x, uv.y, n.z);
    } else {
      // Extend the cap's edge irradiance through unused corners of its square.
      q = vec3f(uv.x, 0, uv.y) / max(1., length(uv)) + n;
    }
  }
  return Surface(o.center.xyz + axes(o) * (q * o.radius.xyz), normalize(axes(o) * n));
}

fn environment(y: f32) -> vec3f {
  let t = clamp(y * .9 + .1, 0., 1.);
  let horizon = vec3f(.91, .91, .98);
  return mix(horizon, frame.sky.rgb, sqrt(t)) * (.55 + .55 * t) * frame.sunlight.a;
}

fn skyColor(ray: vec3f) -> vec3f {
  let sunDisk = smoothstep(.99975, .99995, dot(ray, frame.sun.xyz));
  return environment(ray.y) + frame.sunlight.rgb * sunDisk * 32.;
}

fn shadowClip(p: vec3f) -> vec3f {
  let r = (p - frame.center.xyz) / frame.sun.w;
  return vec3f(dot(r, frame.sunX.xyz), dot(r, frame.sunY.xyz), .5 - .5 * dot(r, frame.sun.xyz));
}

fn shadowAt(p: vec3f) -> f32 {
  let q = shadowClip(p);
  if (max(abs(q.x), abs(q.y)) > 1. || abs(q.z - .5) > .5) {
    return 1.;
  }
  return textureSampleCompareLevel(shadow, visibility, q.xy * vec2f(.5, -.5) + .5, q.z - .00002);
}

fn sunVisibility(p: vec3f, n: vec3f) -> f32 {
  let c = dot(n, frame.sun.xyz);
  if (c <= 0. || all(frame.sunlight.rgb == vec3f(0))) {
    return 0.;
  }
  let offset = frame.sunX.w * sqrt(max(0., 1. - c * c));
  return c * shadowAt(p + n * offset);
}
