import { cross, dot, mul, orbit, rad, sub, unit, up } from './math.js';
import { motionAt, refit, repairOrder, sweptBounds } from './motion.js';
import { buildAtlas, buildBvh, buildMesh, buildPanels, packObjects } from './geometry.js';
import { shaderSource } from './resources.js';
import { sampleMask } from './sample-mask.js';
import { buildBarriers } from './barriers.js';

export const profiles = {
  eco: {
    density: 5,
    batches: 12,
    motionPool: 4,
    slowSunBatches: 2,
    shadow: 1024,
    sunRadius: 0,
    pixels: 760_000,
    haze: false,
    glossy: false,
    areaLights: true,
  },
  balanced: {
    density: 8,
    batches: 24,
    slowSunBatches: 3,
    shadow: 2048,
    sunRadius: 0.00465,
    pixels: 1_650_000,
    haze: true,
    glossy: true,
    areaLights: true,
  },
  fine: {
    density: 12,
    batches: 40,
    slowSunBatches: 4,
    shadow: 4096,
    sunRadius: 0.00465,
    pixels: 3_800_000,
    haze: true,
    glossy: true,
    areaLights: true,
  },
};

const hdr = 'rgba16float',
  depth = 'depth32float';
const vertexLayout = {
  arrayStride: 28,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32' },
  ],
};
const depthState = { depthWriteEnabled: true, depthCompare: 'less', format: depth };
const jitter = [
  [1, -3],
  [-1, 3],
  [5, 1],
  [-3, -5],
  [-5, 5],
  [-7, -1],
  [3, 7],
  [7, -7],
];

async function compile(device, format) {
  const module = device.createShaderModule({ label: 'Solstice', code: await shaderSource() });
  const report = await module.getCompilationInfo();
  const errors = report.messages.filter((m) => m.type === 'error');
  if (errors.length) throw Error(errors.map((m) => m.lineNum + ' ' + m.message).join('\n'));
  const all = {};
  function compute(name, key = name, constants = {}) {
    all[key] = device.createComputePipelineAsync({
      label: key,
      layout: 'auto',
      compute: { module, entryPoint: name, constants },
    });
  }
  function render(name, vs, fs, target = hdr, z = undefined) {
    all[name] = device.createRenderPipelineAsync({
      label: name,
      layout: 'auto',
      vertex: { module, entryPoint: vs, buffers: vs === 'fullscreen' ? [] : [vertexLayout] },
      fragment: fs ? { module, entryPoint: fs, targets: [{ format: target }] } : undefined,
      depthStencil: z,
    });
  }
  [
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
    'polished',
    'sampleGloss',
    'filterGlossX',
    'resolveGloss',
  ].forEach((name) => compute(name));
  for (const name of ['buildLinks', 'repair', 'bounce', 'motionEstimate']) {
    // WebGPU takes numeric pipeline constants even for a WGSL bool.
    compute(name, name + 'Cosine', { PANEL_SAMPLING: 0 });
  }
  render('sun', 'shadowVS', null, hdr, depthState);
  render('mesh', 'cameraVS', 'geometryFS', hdr, { ...depthState, depthCompare: 'greater' });
  render('shade', 'fullscreen', 'shade');
  for (const name of ['bright', 'blurX', 'blurY', 'present']) {
    render(name, 'fullscreen', name, name === 'present' ? format : hdr);
  }
  const pipelines = await Promise.all(Object.values(all));
  return Object.fromEntries(Object.keys(all).map((key, i) => [key, pipelines[i]]));
}

// Timestamp the actual passes if supported. Readback is asynchronous, with at
// most one pending measurement. The render loop can continue between samples.
class PassTimer {
  constructor(device, callback) {
    this.device = device;
    this.callback = callback;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: 32 });
    this.resolve = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.result = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    this.labels = [];
  }
  writes(label) {
    if (this.pending) return undefined;
    const index = 2 * this.labels.length;
    this.labels.push(label);
    return { querySet: this.querySet, beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 };
  }
  encode(encoder) {
    if (this.pending || !this.labels.length) return;
    const count = this.labels.length * 2;
    encoder.resolveQuerySet(this.querySet, 0, count, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, this.result, 0, count * 8);
  }
  read() {
    if (this.pending || !this.labels.length) return;
    this.pending = true;
    const labels = this.labels.splice(0);
    this.completion = this.result
      .mapAsync(GPUMapMode.READ)
      .then(() => {
        const values = new BigUint64Array(this.result.getMappedRange());
        const times = {};
        labels.forEach((name, i) => (times[name] = Number(values[i * 2 + 1] - values[i * 2]) / 1e6));
        this.result.unmap();
        this.callback(times);
        return times;
      })
      .catch(() => {})
      .finally(() => {
        this.pending = false;
      });
  }
  destroy() {
    this.querySet.destroy();
    this.resolve.destroy();
    this.result.destroy();
  }
}

export async function createRenderer(canvas, { onError = console.error, onTiming } = {}) {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter)
    throw Error('WebGPU unavailable. Use a browser with GPU acceleration and HTTPS or localhost.');
  const timed = !!onTiming && adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timed ? ['timestamp-query'] : [] });
  device.onuncapturederror = (e) => onError(e.error);
  device.lost.then((info) => {
    if (info.reason !== 'destroyed') onError(Error('GPU device lost. ' + info.message));
  });
  const format = navigator.gpu.getPreferredCanvasFormat();
  const pipelines = await compile(device, format);
  const renderer = new Renderer(canvas, device, pipelines, format);
  renderer.adapterInfo = adapter.info;
  if (timed) renderer.timer = new PassTimer(device, onTiming);
  return renderer;
}

function buffer(device, data, usage) {
  const value = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(value, 0, data);
  return value;
}
function texture(device, size, format, usage) {
  const tex = device.createTexture({ size, format, usage });
  return { texture: tex, view: tex.createView() };
}
function clearResources(list) {
  for (const item of list.splice(0)) item.destroy();
}

// The tone curve, bloom strength and haze are applied after HDR shading.
// For a divider edit the only new shading lies between its two positions.
// Gloss can spread that change four pixels horizontally and needs another
// four pixels of raw samples to reconstruct the edges of the changed strip.
function shadeColumns(width, state, previous, reusable, glossy) {
  if (!reusable || previous.mode !== state.mode || previous.reflections !== state.reflections)
    return { left: 0, right: width, start: 0, end: width };
  if (state.mode !== 3 || previous.split === state.split) return null;
  const radius = glossy && state.reflections ? 4 : 0;
  const low = Math.floor(width * Math.min(state.split, previous.split));
  const high = Math.ceil(width * Math.max(state.split, previous.split));
  const start = Math.max(0, low - radius);
  const end = Math.min(width, high + radius);
  return { left: Math.max(0, start - radius), right: Math.min(width, end + radius), start, end };
}

export class Renderer {
  constructor(canvas, device, pipelines, format) {
    this.device = device;
    this.pipelines = pipelines;
    this.format = format;
    this.canvas = canvas;
    this.context = canvas.getContext('webgpu');
    this.context.configure({
      device,
      format,
      alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.uniform = device.createBuffer({
      size: 24 * 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.rotations = buffer(device, sampleMask, GPUBufferUsage.STORAGE);
    this.comparison = device.createSampler({
      compare: 'less-equal',
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.linear = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    this.world = [];
    this.screen = [];
    this.drawCount = 0;
  }
  pipeline(name) {
    return (!this.panelGroup && this.pipelines[name + 'Cosine']) || this.pipelines[name];
  }
  group(name, resources) {
    const layout = this.pipeline(name).getBindGroupLayout(0);
    const entries = Object.entries(resources).map(([key, item]) => ({
      binding: Number(key),
      resource: item instanceof GPUBuffer ? { buffer: item } : (item.view ?? item),
    }));
    return this.device.createBindGroup({ label: name, layout, entries });
  }
  setScene(scene, profile) {
    const d = this.device;
    const { objects } = scene;
    const mesh = buildMesh(objects);
    const tree = buildBvh(objects);
    const atlas = buildAtlas(objects, profile.density);
    const linkLimit = Math.min(d.limits.maxStorageBufferBindingSize, 96 * 1024 * 1024);
    const batches = Math.min(profile.batches, Math.floor(linkLimit / (16 * atlas.texels)));
    if (
      !batches ||
      atlas.width > d.limits.maxTextureDimension2D ||
      atlas.height > d.limits.maxTextureDimension2D
    )
      throw Error('This scene exceeds the atlas budget. Choose a lower quality.');
    clearResources(this.world);
    this.scene = scene;
    this.profile = profile;
    this.hasGloss = !!profile.glossy && objects.some((o) => o.roughness >= 0.18 && o.roughness < 0.45);
    this.atlas = atlas;
    this.batches = batches;
    this.solveTarget = Math.max(batches, 16) + 2;
    this.active = 0;
    this.steps = 0;
    this.age = 0;
    this.viewSamples = 0;
    this.index = 0;
    this.lastLight = null;
    this.lastView = null;
    this.previousCamera = null;
    this.previousSun = null;
    this.sunActive = false;
    this.motion = 0;
    this.firstBatch = 0;
    // Keep a small software cache in one pool. Larger caches rotate
    // between pools, limiting how many stable links one update reads.
    this.poolBatches = batches <= 6 ? 6 : (profile.motionPool ?? 6);
    this.repairOrder = repairOrder(batches, this.poolBatches);
    this.interleave = false;
    this.canUseControl = false;
    this.recovering = false;
    this.initialized = 0;
    this.sweep = sweptBounds(scene);
    const panels = buildPanels(scene, profile.areaLights);
    this.panelKeys = panels.keys;
    this.sweep[7] = panels.count;
    this.tree = tree;
    this.transform = motionAt(scene, 0).uniform;
    this.indexCount = mesh.indices.length;
    this.vertices = buffer(d, mesh.vertices, GPUBufferUsage.VERTEX);
    this.indices = buffer(d, mesh.indices, GPUBufferUsage.INDEX);
    this.world.push(this.vertices, this.indices);
    const storage = (data) => {
      const b = buffer(d, data, GPUBufferUsage.STORAGE);
      this.world.push(b);
      return b;
    };
    const links = d.createBuffer({
      size: 16 * atlas.texels * batches,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    this.links = links;
    this.jobs = d.createBuffer({
      size: 4 + 16 * atlas.texels,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    this.dispatch = buffer(d, new Uint32Array([0, 1, 1]), GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT);
    this.world.push(links, this.jobs, this.dispatch);
    const make = (size, format, usage) => {
      const t = texture(d, size, format, usage | GPUTextureUsage.TEXTURE_BINDING);
      this.world.push(t.texture);
      return t;
    };
    const map = () =>
      make([atlas.width, atlas.height], hdr, GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);
    const shadowMap = (size) => make([size, size], depth, GPUTextureUsage.RENDER_ATTACHMENT);
    // A texture binding must exist even with no sunlight. Defer the full
    // depth map for emitter-only scenes until a sun is actually enabled.
    const unlitSun = scene.light?.intensity?.every((x) => x === 0);
    this.shadow = shadowMap(unlitSun ? 1 : profile.shadow);
    const indirect = [map(), map()],
      radiance = [map(), map()],
      direct = map(),
      smooth = map();
    this.indirect = indirect;
    const common = {
      0: this.uniform,
      1: storage(packObjects(objects, this.panelKeys)),
      3: storage(atlas.cards),
    };
    const geo = { ...common, 2: storage(tree.data) };
    this.objectBuffer = common[1];
    this.treeBuffer = geo[2];
    const tiles = { ...common, 4: storage(atlas.blocks) };
    const injection = (i) => {
      const base = {
        ...tiles,
        6: this.shadow,
        7: this.comparison,
        10: indirect[i],
        13: radiance[i],
        14: direct,
      };
      return {
        inject: this.group('inject', base),
        injectChange: this.group('injectChange', { ...base, 11: radiance[1 - i], 15: smooth }),
      };
    };
    this.sunGroup = this.group('sun', { 0: this.uniform });
    this.meshGroup = this.group('mesh', { 0: this.uniform });
    const panelBuffer = d.createBuffer({
      size: panels.data.byteLength + 8 * panels.count * (atlas.texels / 16),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    d.queue.writeBuffer(panelBuffer, 0, panels.data);
    this.world.push(panelBuffer);
    this.panelGroup = panels.count ? this.group('buildPanelCDF', { ...tiles, 26: panelBuffer }) : null;
    this.panelBuffer = panelBuffer;
    const paths = { ...geo, 4: tiles[4], 5: links, 11: radiance[0], 24: this.rotations, 26: panelBuffer };
    this.linkGroup = this.group('buildLinks', paths);
    this.collectGroup = this.group('collect', {
      0: this.uniform,
      5: links,
      21: this.jobs,
      22: this.dispatch,
    });
    this.repairGroup = this.group('repair', { ...paths, 21: this.jobs });
    const barriers = storage(buildBarriers(scene, atlas));
    this.shadeBindings = { ...common, 6: this.shadow, 7: this.comparison, 8: this.linear, 10: smooth };
    this.pairs = [0, 1].map((i) => {
      const gather = {
        ...tiles,
        8: this.linear,
        10: indirect[i],
        11: radiance[i],
        26: panelBuffer,
        29: links,
      };
      const update = {
        ...tiles,
        9: direct,
        10: indirect[i],
        12: indirect[1 - i],
        13: radiance[1 - i],
      };
      const bounce = { ...gather, ...update };
      return {
        ...injection(i),
        bounce: this.group('bounce', bounce),
        // After repair, the queue's four words per texel can hold a
        // signed RGB change and its squared length until the next draw.
        motionEstimate: this.group('motionEstimate', { ...gather, 31: this.jobs }),
        motionUpdate: this.group('motionUpdate', { ...update, 31: this.jobs }),
        // The display filter runs after bounce and replaces every active
        // texel, so its texture can temporarily carry signed differences.
        change: this.group('bounce', { ...bounce, 11: smooth }),
        filterCards: this.group('filterCards', {
          0: common[0],
          3: common[3],
          4: tiles[4],
          10: indirect[1 - i],
          8: this.linear,
          15: smooth,
          28: barriers,
        }),
      };
    });
    this.expandShadowMap = () => {
      const old = this.shadow.texture;
      this.world.splice(this.world.indexOf(old), 1);
      old.destroy();
      this.shadow = shadowMap(profile.shadow);
      this.shadeBindings[6] = this.shadow;
      this.pairs.forEach((pair, i) => Object.assign(pair, injection(i)));
      if (this.screen.length) this.bindScreen();
    };
    if (this.screen.length) this.bindScreen();
  }
  resize(width, height) {
    if (this.canvas.width === width && this.canvas.height === height && this.screen.length) return;
    const queueBytes = 4 + 4 * width * height;
    if (queueBytes > this.device.limits.maxStorageBufferBindingSize)
      throw Error('Reflection queue exceeds the storage limit. Reduce the render resolution.');
    clearResources(this.screen);
    this.canvas.width = width;
    this.canvas.height = height;
    const make = (size, format, usage = GPUTextureUsage.RENDER_ATTACHMENT) => {
      const t = texture(this.device, size, format, usage | GPUTextureUsage.TEXTURE_BINDING);
      this.screen.push(t.texture);
      return t;
    };
    const size = [width, height];
    const small = size.map((x) => Math.ceil(x / 4));
    const copy = GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
    this.image = make(
      size,
      hdr,
      GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.STORAGE_BINDING | copy
    );
    this.screenJobs = this.device.createBuffer({
      size: queueBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
    // The gallery fits in one row of 64-wide workgroups. Larger benchmark
    // canvases can need more than WebGPU's 65,535 groups along one axis.
    const rows = Math.ceil((width * height) / (64 * 65535));
    this.screenDispatch = buffer(
      this.device,
      new Uint32Array([0, rows, 1]),
      GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT
    );
    this.screen.push(this.screenJobs, this.screenDispatch);
    this.normals = make(size, hdr);
    this.depths = [make(size, depth), make(size, depth)];
    this.rasterIndex = 0;
    this.history = make(size, this.format, GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC);
    this.glow = [make(small, hdr), make(small, hdr)];
    this.lastView = null;
    this.previousCamera = null;
    this.bindScreen();
  }
  bindScreen() {
    const { linear, uniform, image, glow, history, shadow, comparison } = this;
    // Scene switches can change the reflection path without changing the
    // viewport. Keep the primary attachments and queue in that case.
    const { width, height } = this.canvas;
    const scratch = this.glossImage?.texture;
    if (scratch && (!this.hasGloss || scratch.width !== width || scratch.height !== height)) {
      scratch.destroy();
      this.glossImage = null;
    }
    if (this.hasGloss && !this.glossImage)
      this.glossImage = texture(
        this.device,
        [width, height],
        hdr,
        GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.STORAGE_BINDING |
          GPUTextureUsage.COPY_SRC |
          GPUTextureUsage.COPY_DST
      );
    const bloom = {
      bright: this.group('bright', { 0: uniform, 8: linear, 16: image }),
      blurX: this.group('blurX', { 8: linear, 19: glow[0] }),
      blurY: this.group('blurY', { 8: linear, 19: glow[1] }),
    };
    // Alternate depth attachments so the last visible surfaces are available
    // for history rejection without copying a depth texture every frame.
    this.views = this.depths.map((depth, i) => {
      const trace = {
        ...this.shadeBindings,
        2: this.treeBuffer,
        18: depth,
        20: this.normals,
        21: this.screenJobs,
      };
      const reflections = this.hasGloss
        ? {
            sampleGloss: this.group('sampleGloss', { ...trace, 25: image }),
            filterGlossX: this.group('filterGlossX', {
              0: uniform,
              1: this.objectBuffer,
              18: depth,
              20: this.normals,
              21: this.screenJobs,
              25: this.glossImage,
              27: image,
            }),
            resolveGloss: this.group('resolveGloss', { ...trace, 25: image, 27: this.glossImage }),
          }
        : { polished: this.group('polished', { ...trace, 25: image }) };
      return {
        ...reflections,
        ...bloom,
        depth,
        shade: this.group('shade', {
          ...this.shadeBindings,
          18: depth,
          20: this.normals,
          21: this.screenJobs,
          22: this.screenDispatch,
        }),
        present: this.group('present', {
          0: uniform,
          1: this.objectBuffer,
          6: shadow,
          7: comparison,
          8: linear,
          16: image,
          17: history,
          18: depth,
          19: glow[0],
          20: this.normals,
          23: this.depths[1 - i],
        }),
      };
    });
    // Account for logical buffer and single-mip texture sizes. Driver
    // padding, compiled pipelines and browser presentation buffers vary.
    const bytes = (list) =>
      list.reduce(
        (total, r) =>
          total + (r instanceof GPUBuffer ? r.size : r.width * r.height * (r.format === hdr ? 8 : 4)),
        0
      );
    const scene = bytes(this.world);
    const screen = bytes(this.screen) + (this.glossImage ? 8 * width * height : 0);
    const shared =
      this.uniform.size +
      this.rotations.size +
      (this.timer ? this.timer.resolve.size + this.timer.result.size : 0);
    this.memoryBytes = { scene, screen, shared, total: scene + screen + shared };
  }
  destroy() {
    this.glossImage?.texture.destroy();
    clearResources(this.screen);
    clearResources(this.world);
    this.timer?.destroy();
    this.uniform.destroy();
    this.rotations.destroy();
    this.context.unconfigure();
    this.device.destroy();
  }
  // Once the static links are built, only the source term and Jacobi sweeps
  // need updating. Reuse indirect light during small steps, drop it on jumps.
  get settled() {
    return this.active === this.batches && this.age >= this.solveTarget;
  }
  get idle() {
    return this.settled && this.viewSamples >= jitter.length;
  }
  get warmupFrames() {
    return this.solveTarget - 2 + jitter.length;
  }
  updateUniforms(
    state,
    { forceSolve = false, replace = false, computeOnly = false, reproject = true } = {}
  ) {
    const { camera, lighting, motion = 0 } = state;
    const old = this.motion,
      moved = old !== motion;
    if (moved) {
      const current = motionAt(this.scene, motion);
      this.device.queue.writeBuffer(this.objectBuffer, 0, packObjects(current.objects, this.panelKeys));
      this.device.queue.writeBuffer(this.treeBuffer, 0, refit(this.tree, current.objects));
      this.transform = current.uniform;
      this.motion = motion;
      // Walk a ring of batches so successive poses see different directions.
      // Only repaired or provably stable paths may enter the next gather.
      this.firstBatch = (this.firstBatch + this.active) % this.batches;
      this.active = 0;
      // Never switch order midway through a partially initialized cache.
      this.interleave = this.initialized === this.batches;
    }
    const { sun, emission, sky, intensity, skyColor } = lighting;
    const lightKey = [...sun, ...skyColor, ...intensity, sky, emission].join(',');
    const viewKey = [...camera.target, camera.yaw, camera.pitch, camera.radius, camera.fov].join(',');
    const displayKey = [
      state.mode,
      state.split,
      state.exposure,
      state.haze,
      state.glow,
      state.reflections,
    ].join(',');
    const dirty = moved || lightKey !== this.lastLight;
    const cameraChanged = this.lastView !== viewKey;
    const displayChanged = this.lastDisplay !== displayKey;
    const changed = dirty || displayChanged || cameraChanged;
    const sources = [sky, emission, ...intensity, ...skyColor];
    const drift = this.previousSun ? Math.hypot(...sub(sun, this.previousSun)) : Infinity;
    const sunActive = intensity.some((c) => c !== 0);
    const refreshShadow = sunActive && (!this.sunActive || moved || drift > 0);
    if (refreshShadow && this.shadow.texture.width < this.profile.shadow) this.expandShadowMap();
    const poseChange = Math.abs(old - motion);
    const wrapped = this.scene.motion?.angle && poseChange > 0.93;
    const warm =
      dirty &&
      drift < 0.19 &&
      (poseChange < 0.07 || wrapped) &&
      sources.every((v, i) => {
        const prev = this.prevSources[i];
        // A switch to or from zero must clear old energy immediately.
        return v === prev || (v > 0 && prev > 0 && Math.abs(v - prev) < 0.1);
      });
    // A complete sweep pairs the previous gather input with its result.
    // A partial repair or a change to another light invalidates the pair.
    const paired = warm && !moved && this.canUseControl && !forceSolve && !replace;
    const sunChange =
      paired &&
      sunActive &&
      !this.panelGroup &&
      drift > 0 &&
      drift <= 0.035 &&
      sources.every((value, i) => value === this.prevSources[i]);
    const panelEdit =
      warm &&
      !moved &&
      !sunActive &&
      this.panelGroup !== null &&
      sky === this.prevSources[0] &&
      emission !== this.prevSources[1];
    // Warm edits exclude zero at either end. A large relative step from
    // a very dim emitter can still amplify noise in the previous field.
    const gain = panelEdit ? emission / this.prevSources[1] : 1;
    const panelChange =
      paired &&
      panelEdit &&
      gain >= 0.8 &&
      gain <= 1.25 &&
      sources.every((value, i) => i === 1 || value === this.prevSources[i]);
    const relight = sunChange || panelChange;
    if (changed) this.viewSamples = 0;
    if (dirty) {
      this.age = 0;
      this.recovering = warm && this.initialized === this.batches;
      // A light-only control has a complete cache. Once the edit stops,
      // go straight to the two full sweeps, skipping noisier partial gathers.
      const progressive = relight ? 1 : Math.max(this.batches - this.active, this.recovering ? 4 : 16);
      this.solveTarget = progressive + 2;
    }
    const solve = forceSolve || !this.settled;
    const build = this.active < this.batches;
    if (!solve && this.idle) return null;
    // The last two stationary sweeps use every valid link exactly once.
    // Start an eight-position display integration with that refined result.
    const refine = solve && !forceSolve && !build && this.age >= this.solveTarget - 2;
    if (refine && this.age === this.solveTarget - 2) this.viewSamples = 0;
    const eye = orbit(camera.target, camera.yaw, camera.pitch, camera.radius);
    const look = unit(sub(camera.target, eye)),
      right = unit(cross(look, up));
    const sunX = unit(cross(Math.abs(sun[1]) > 0.999 ? [0, 0, 1] : up, sun));
    const sunY = unit(cross(sun, sunX));
    const { width, height } = this.canvas;
    const samples = this.viewSamples;
    const previous = this.previousCamera;
    const tracking =
      cameraChanged &&
      previous &&
      !computeOnly &&
      !dirty &&
      !displayChanged &&
      this.settled &&
      dot(look, previous.look) > 0.99 &&
      Math.hypot(...sub(eye, previous.eye)) < camera.radius * 0.15 &&
      Math.abs(camera.fov - previous.fov) < 3;
    // Keep random screen samples in phase with the camera jitter. Without
    // history, an edit cannot average out a new draw of the same reflection.
    // A tracked camera still advances through the interlaced sequence.
    const phase = tracking ? this.drawCount : samples;
    const sample = phase % jitter.length;
    const shift = mul(jitter[sample], 1 / 16);
    // A lighting-only edit restarts the same subpixel sample. Its depth,
    // object IDs and normals are still valid at exactly that projection.
    const raster = moved || cameraChanged || !previous || previous.sample !== sample;
    const reusable = !solve && !raster && previous.phase === phase;
    const columns = shadeColumns(width, state, previous, reusable, this.hasGloss);
    const bloom = state.glow > 0 && (columns !== null || !(previous.glow > 0));
    const { center, radius } = this.scene.bounds;
    let prior = dirty && !warm ? 0 : 1;
    // Scale the control by the exact emitter gain. Sky misses will correct
    // for their unchanged radiance. Without a valid pair, temper the gain
    // with the sky intensity and use the ordinary progressive gather.
    if (panelChange) prior = gain;
    else if (panelEdit) {
      const ratio = (emission + sky) / (this.prevSources[1] + sky);
      prior = Math.min(1.25, Math.max(0.8, ratio));
    }
    const coarse = this.age < Math.min(this.solveTarget, 6) || this.active < this.batches;
    let fresh = 0.8;
    if (replace || !prior || refine) fresh = 1;
    // A complete cache averages different pools of stable directions.
    // Give noisy regions time to settle. In motionUpdate, a moving shadow
    // can increase the local response without changing the ray count.
    else if (moved) {
      const base = this.poolBatches === 4 ? 0.14 : 0.16;
      fresh = this.interleave && lightKey === this.lastLight ? base : 0.34;
    } else if (warm) fresh = prior === 1 ? 0.55 : 0.25;
    // Keep the last moving estimate while new visibility accumulates.
    // A hard cut or either final complete sweep still replaces history.
    else if (this.recovering && !forceSolve) fresh = Math.min(4, this.active + 1) / 20;
    // With less than half a degree of movement the two fields are more
    // strongly correlated. Lower presets can sample a shorter residual.
    const sunBatches = drift <= 0.0087 ? (this.profile.slowSunBatches ?? 4) : 4;
    const span = panelChange ? 2 : sunBatches;
    const control = panelChange ? 0.96 : sunBatches < 4 ? 0.85 : 0.75;
    // Blending a scaled prior back into the panel result would also scale
    // the sky. Apply its full residual on the same update.
    if (panelChange) fresh = 1;
    else if (sunChange) fresh = sunBatches < 4 ? 0.93 : 0.9;
    if (solve) this.canUseControl = refine || relight;
    const viewHistory = samples === 0 ? 0 : Math.min(samples / (samples + 1), coarse ? 0.62 : 0.875);
    const projection = [
      ...eye,
      1 / Math.tan(rad(camera.fov / 2)),
      ...look,
      width / height,
      ...right,
      shift[0],
      ...cross(right, look),
      shift[1],
    ];
    this.reprojected = Boolean(tracking && reproject);
    // During repairs, gather stable neighbors and only the current batch
    // of moving rays. Once every slot is current the full solve takes over.
    const ordinal = (this.firstBatch + this.active) % this.batches;
    const pool = build && this.interleave;
    const batch = pool ? this.repairOrder[ordinal] : ordinal;
    const data = new Float32Array([
      ...projection,
      ...sun,
      radius,
      ...sunX,
      (2.6 * radius) / this.profile.shadow,
      ...sunY,
      this.profile.sunRadius ?? 0,
      ...center,
      Number(refine),
      ...intensity,
      sky,
      ...skyColor,
      emission,
      width,
      height,
      ...shift,
      state.exposure,
      state.mode,
      state.split,
      viewHistory,
      relight ? span : batch,
      this.batches,
      pool ? 1 : Math.min(this.active + 1, this.batches),
      this.steps,
      1 - fresh,
      prior,
      pool ? batch : this.firstBatch,
      this.profile.haze ? state.haze : 0,
      ...this.transform.slice(0, 10),
      columns?.start ?? 0,
      columns?.end ?? 0,
      ...this.sweep,
      state.glow,
      phase,
      Number(state.reflections),
      relight ? -control : pool ? this.poolBatches : 0,
      ...(this.reprojected ? previous.projection : new Float32Array(16)),
    ]);
    this.device.queue.writeBuffer(this.uniform, 0, data);
    this.previousSun = [...sun];
    this.sunActive = sunActive;
    this.prevSources = sources;
    this.lastLight = lightKey;
    this.lastView = viewKey;
    this.lastDisplay = displayKey;
    this.previousCamera = computeOnly
      ? null
      : {
          projection,
          eye,
          look,
          sample,
          phase,
          fov: camera.fov,
          mode: state.mode,
          split: state.split,
          reflections: state.reflections,
          glow: state.glow,
        };
    const adaptMotion = pool && fresh < 1;
    return { dirty, solve, build, refreshShadow, raster, columns, bloom, relight, adaptMotion };
  }
  draw(state, options = {}) {
    const work = this.updateUniforms(state, options);
    if (!work) return false;
    const d = this.device;
    const encoder = d.createCommandEncoder();
    const stamp = (label) => ({ label, timestampWrites: this.timer?.writes(label) });
    const depthAttachment = (t) => ({
      view: t.view,
      depthClearValue: 1,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    });
    const colorAttachment = (view) => ({ view, loadOp: 'clear', storeOp: 'store' });
    const drawMesh = (pass, name, group) => {
      pass.setPipeline(this.pipeline(name));
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, this.vertices);
      pass.setIndexBuffer(this.indices, 'uint32');
      pass.drawIndexed(this.indexCount);
    };
    const compute = (name, group, invocations = this.atlas.texels) => {
      const pass = encoder.beginComputePass(stamp(name));
      pass.setPipeline(this.pipeline(name));
      pass.setBindGroup(0, group);
      if (name === 'repair') pass.dispatchWorkgroupsIndirect(this.dispatch, 0);
      else if (
        name === 'polished' ||
        name === 'sampleGloss' ||
        name === 'filterGlossX' ||
        name === 'resolveGloss'
      )
        pass.dispatchWorkgroupsIndirect(this.screenDispatch, 0);
      else pass.dispatchWorkgroups(Math.ceil(invocations / 64));
      pass.end();
    };
    if (work.refreshShadow) {
      const shadow = encoder.beginRenderPass({
        ...stamp('shadow'),
        colorAttachments: [],
        depthStencilAttachment: depthAttachment(this.shadow),
      });
      drawMesh(shadow, 'sun', this.sunGroup);
      shadow.end();
    }
    if (work.relight) {
      compute('injectChange', this.pairs[this.index].injectChange);
    } else if (work.dirty) {
      compute('inject', this.pairs[this.index].inject);
    }
    if (work.build) {
      if (!this.initialized && this.panelGroup)
        compute('buildPanelCDF', this.panelGroup, this.atlas.texels / 16);
      if (this.initialized < this.batches || options.rebuildAll) {
        compute('buildLinks', this.linkGroup);
        this.initialized = Math.min(this.batches, this.initialized + 1);
      } else {
        encoder.clearBuffer(this.jobs, 0, 4);
        encoder.clearBuffer(this.dispatch, 0, 4);
        compute('collect', this.collectGroup, this.atlas.texels * 4);
        compute('repair', this.repairGroup);
      }
      this.active++;
    }
    if (work.solve) {
      const pair = this.pairs[this.index];
      if (work.adaptMotion) {
        compute('motionEstimate', pair.motionEstimate);
        compute('motionUpdate', pair.motionUpdate);
      } else compute('bounce', work.relight ? pair.change : pair.bounce);
      this.index = 1 - this.index;
      this.age++;
      this.steps++;
      if (!options.computeOnly || this.settled) compute('filterCards', pair.filterCards);
    }
    if (!options.computeOnly) {
      if (work.raster) this.rasterIndex = 1 - this.rasterIndex;
      const view = this.views[this.rasterIndex];
      if (work.raster) {
        const pass = encoder.beginRenderPass({
          ...stamp('geometry'),
          colorAttachments: [colorAttachment(this.normals.view)],
          depthStencilAttachment: { ...depthAttachment(view.depth), depthClearValue: 0 },
        });
        drawMesh(pass, 'mesh', this.meshGroup);
        pass.end();
      }
      const fullscreen = (name, target, columns = null) => {
        const partial = columns && (columns.left !== 0 || columns.right !== this.canvas.width);
        const color = colorAttachment(target);
        if (partial) color.loadOp = 'load';
        const screen = encoder.beginRenderPass({
          ...stamp(name),
          colorAttachments: [color],
        });
        if (partial)
          screen.setScissorRect(columns.left, 0, columns.right - columns.left, this.canvas.height);
        screen.setPipeline(this.pipelines[name]);
        screen.setBindGroup(0, view[name]);
        screen.draw(3);
        screen.end();
      };
      // Shading appends only visible reflective pixels. The indirect
      // dispatch avoids a second geometry pass and never reads back to JS.
      if (work.columns) {
        const reflect = state.reflections && state.mode !== 2;
        if (reflect) {
          encoder.clearBuffer(this.screenJobs, 0, 4);
          encoder.clearBuffer(this.screenDispatch, 0, 4);
        }
        const { left, right, start, end } = work.columns;
        // The horizontal filter leaves the scratch columns outside
        // [start, end) untouched. Save and restore their resolved HDR
        // values there while the image temporarily holds unfiltered rays.
        const border = (from, to) => {
          const copy = (x, width) => {
            if (!width) return;
            const origin = [x, 0];
            encoder.copyTextureToTexture(
              { texture: from.texture, origin },
              { texture: to.texture, origin },
              [width, this.canvas.height]
            );
          };
          copy(left, start - left);
          copy(end, right - end);
        };
        const halo = left < start || right > end;
        if (halo) border(this.image, this.glossImage);
        fullscreen('shade', this.image.view, work.columns);
        if (reflect && this.hasGloss) {
          compute('sampleGloss', view.sampleGloss);
          compute('filterGlossX', view.filterGlossX);
          compute('resolveGloss', view.resolveGloss);
        } else if (reflect) compute('polished', view.polished);
        if (halo) border(this.glossImage, this.image);
      }
      if (work.bloom) {
        fullscreen('bright', this.glow[0].view);
        fullscreen('blurX', this.glow[1].view);
        fullscreen('blurY', this.glow[0].view);
      }
      const target = this.context.getCurrentTexture();
      fullscreen('present', target.createView());
      encoder.copyTextureToTexture({ texture: target }, { texture: this.history.texture }, [
        this.canvas.width,
        this.canvas.height,
      ]);
      this.viewSamples++;
      this.drawCount++;
    }
    this.timer?.encode(encoder);
    d.queue.submit([encoder.finish()]);
    this.timer?.read();
    return true;
  }
}
