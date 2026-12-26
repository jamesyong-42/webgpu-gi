import { createRenderer, profiles } from './src/renderer.js';
import { scenes, initialState, lightAt } from './src/scenes.js';
import { bindCamera, constrain, interpolate } from './src/camera.js';
import { clamp } from './src/math.js';
import { saveFrame } from './src/save.js';
import { resource, standalone } from './src/resources.js';
import { softwareAdapter } from './src/benchmark.js';
import { showBenchmark } from './src/report.js';

const $ = (id) => document.getElementById(id);
const canvas = document.querySelector('canvas');
const query = new URLSearchParams(location.search);
const modeNames = ['direct', 'full', 'indirect', 'compare'];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
let scene = scenes.find((s) => s.id === query.get('scene')) ?? scenes[0];
let state = initialState(scene);
let preset = 0,
  tween = null,
  playing = false,
  direction = 1,
  lastTick = 0;
let animatedSource = 0;
let moving = false,
  motionDirection = 1;
let renderer,
  profile,
  measuring,
  fallback = false,
  software = false,
  loading = true;
let scheduled = false,
  rendering = false,
  dirty = false,
  revision = 0;
let rateStart = 0,
  rateCount = 0;
const buttons = [...document.querySelectorAll('[data-mode]')];
const source = $('angle'),
  exposure = $('exposure');
const stage = $('stage'),
  divider = $('divider');
const night = () => scene.id === 'nocturne';
const hideHelp = () => ($('help').style.opacity = '0');

function notify(text) {
  $('message').textContent = text;
  $('message').hidden = !text;
}
function status(text, live = false) {
  $('status').lastElementChild.textContent = text;
  $('status').classList.toggle('live', live);
}
function showMenu(id) {
  for (const panel of ['settings', 'scenes']) {
    $(panel).hidden = id !== panel;
    $(panel === 'scenes' ? 'scene' : 'settings-toggle').setAttribute('aria-expanded', id === panel);
  }
}
function toggleMenu(id) {
  showMenu($(id).hidden ? id : null);
}
$('scene').onclick = () => toggleMenu('scenes');
$('settings-toggle').onclick = $('status').onclick = () => toggleMenu('settings');
$('close-settings').onclick = () => {
  showMenu(null);
  $('settings-toggle').focus();
};
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.panel,#settings-toggle,#status,#scene')) showMenu(null);
});

function imagePath(scene, mode = 'full') {
  return resource('assets/' + scene.id + '-' + mode + '.jpg');
}
function preview() {
  $('still-main').src = imagePath(scene, state.mode === 3 ? 'full' : modeNames[state.mode]);
  $('still-left').hidden = state.mode !== 3;
  if (state.mode === 3) $('still-left').src = imagePath(scene, 'direct');
  $('thumbnail').src = imagePath(scene);
}
function showStills(error) {
  if (fallback) return;
  measuring?.abort();
  console.warn(error.message || error);
  fallback = true;
  loading = false;
  playing = false;
  moving = false;
  canvas.classList.remove('ready');
  canvas.hidden = true;
  $('still').hidden = false;
  $('help').hidden = true;
  showMenu(null);
  for (const id of ['settings-toggle', 'light-controls', 'camera-controls']) $(id).hidden = true;
  $('still-controls').hidden = false;
  $('retry').onclick = () => location.reload();
  $('status').onclick = null;
  $('status').disabled = true;
  $('adapter').textContent = 'Unavailable';
  $('status').title = String(error.message || error);
  notify('');
  status('Stills');
  preview();
}
function synchronizeSplit(pct) {
  state.split = clamp(pct, 4, 96) / 100;
  document.documentElement.style.setProperty('--split', state.split * 100 + '%');
  divider.setAttribute('aria-valuenow', Math.round(state.split * 100));
  invalidate();
}
function selectMode(mode) {
  state.mode = mode;
  for (const b of buttons) b.setAttribute('aria-pressed', Number(b.dataset.mode) === mode);
  $('comparison').hidden = mode !== 3;
  if (mode === 3) hideHelp();
  if (fallback || loading) preview();
  invalidate();
}
for (const b of buttons) b.onclick = () => selectMode(Number(b.dataset.mode));
divider.onpointerdown = (e) => divider.setPointerCapture(e.pointerId);
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return;
  synchronizeSplit((100 * (e.clientX - stage.getBoundingClientRect().left)) / stage.clientWidth);
};
divider.onkeydown = (e) => {
  const pct = { ArrowLeft: state.split * 100 - 2, ArrowRight: state.split * 100 + 2, Home: 4, End: 96 }[
    e.key
  ];
  if (pct !== undefined) {
    e.preventDefault();
    synchronizeSplit(pct);
  }
};
divider.ondblclick = () => synchronizeSplit(50);

function label(input, value) {
  input.previousElementSibling.textContent = value;
  input.style.setProperty('--pct', (100 * (+input.value - +input.min)) / (+input.max - +input.min) + '%');
}
function updateLabels() {
  label(source, night() ? (+source.value).toFixed(2) + '×' : Math.round(source.value) + '°');
  label(exposure, (+exposure.value > 0 ? '+' : '') + (+exposure.value).toFixed(2) + ' EV');
  label($('elevation'), $('elevation').value + '°');
  label($('sky'), (+$('sky').value).toFixed(2));
  label(
    $('motion'),
    scene.motion.angle
      ? Math.round(360 * state.motion) + '°'
      : (scene.motion.translation[1] * state.motion).toFixed(2) + ' m'
  );
}
function adjustLight() {
  const light = { ...state.lighting };
  if (night()) light.emission = +source.value;
  else light.angle = +source.value;
  light.elevation = +$('elevation').value;
  light.sky = +$('sky').value;
  state.lighting = lightAt(light);
  state.exposure = scene.exposure * 2 ** Number(exposure.value);
  updateLabels();
  invalidate();
}
function play(on) {
  if (fallback) return;
  playing = on;
  animatedSource = +source.value;
  lastTick = 0;
  $('play').setAttribute('aria-pressed', on);
  $('play').setAttribute('aria-label', on ? 'Pause light' : 'Animate light');
  $('play')
    .querySelector('use')
    .setAttribute('href', on ? '#pause-icon' : '#play-icon');
  if (on) {
    hideHelp();
    invalidate();
  }
}
function animateObject(on) {
  if (fallback) return;
  moving = on;
  lastTick = 0;
  $('animate-object').setAttribute('aria-pressed', on);
  $('animate-object').setAttribute('aria-label', on ? 'Pause sculpture' : 'Animate sculpture');
  if (on) {
    hideHelp();
    invalidate();
  }
}
$('animate-object').onclick = () => animateObject(!moving);
$('motion').oninput = (e) => {
  animateObject(false);
  state.motion = +e.target.value;
  updateLabels();
  invalidate();
};
source.oninput = () => {
  play(false);
  adjustLight();
};
exposure.oninput = $('elevation').oninput = $('sky').oninput = adjustLight;
$('play').onclick = () => play(!playing);
$('reflections').onchange = (e) => {
  state.reflections = e.target.checked;
  invalidate();
};
$('bloom').onchange = (e) => {
  state.glow = e.target.checked ? scene.glow : 0;
  invalidate();
};
$('haze').onchange = (e) => {
  state.haze = e.target.checked ? scene.haze : 0;
  invalidate();
};
$('download').onclick = async () => {
  if (!renderer?.drawCount || loading || fallback) return;
  try {
    await saveFrame(renderer, 'solstice-' + scene.id + '-' + modeNames[state.mode]);
  } catch (error) {
    notify('Frame export failed. ' + error.message);
  }
};
$('measure').onclick = async () => {
  if (measuring || loading || fallback || !renderer?.drawCount) return;
  measuring = new AbortController();
  revision++;
  hideHelp();
  showMenu(null);
  $('comparison').hidden = true;
  status('Testing');
  try {
    await showBenchmark(renderer, scene, profile, $('quality').value, measuring);
  } finally {
    measuring = null;
    $('comparison').hidden = state.mode !== 3;
    lastTick = rateCount = 0;
    if (!fallback) {
      status('Live', true);
      invalidate();
    }
  }
};

function chooseCamera(i, animate = true) {
  if (fallback) return;
  preset = (i + scene.cameras.length) % scene.cameras.length;
  const end = structuredClone(scene.cameras[preset]);
  if (animate && !reducedMotion.matches && !software) {
    tween = { start: state.camera, end, time: performance.now() };
  } else {
    tween = null;
    state.camera = end;
  }
  $('view-number').textContent = preset + 1 + ' / ' + scene.cameras.length;
  invalidate();
}
$('previous-camera').onclick = () => chooseCamera(preset - 1);
$('next-camera').onclick = () => chooseCamera(preset + 1);
canvas.ondblclick = () => chooseCamera(preset);
bindCamera(canvas, (x, y, zoom) => {
  hideHelp();
  tween = null;
  const c = state.camera;
  state.camera = constrain({ ...c, yaw: c.yaw + x, pitch: c.pitch + y, radius: c.radius * zoom }, scene);
  invalidate();
});

function chooseScene(next) {
  const { mode, split } = state;
  const changed = scene !== next;
  play(false);
  animateObject(false);
  showMenu(null);
  scene = next;
  state = { ...initialState(scene), mode, split };
  if (!standalone) {
    for (const link of document.querySelectorAll('.study-link')) {
      link.hidden = false;
      link.href = 'study/?scene=' + scene.id;
    }
  }
  $('scene-name').textContent = scene.name;
  $('motion-name').textContent = scene.motion.angle ? 'Rotation' : 'Sphere lift';
  $('motion').value = 0;
  $('source-label').textContent = night() ? 'Emission' : 'Sun angle';
  $('sky-label').hidden = $('elevation-label').hidden = night();
  $('haze-label').hidden = !scene.haze;
  Object.assign(
    source,
    night()
      ? { min: 0, max: 2.5, step: 0.01, value: 1 }
      : { min: -120, max: 120, step: 0.1, value: scene.light.angle }
  );
  $('elevation').value = scene.light.elevation;
  $('sky').value = scene.light.sky;
  exposure.value = 0;
  $('reflections').checked = true;
  $('bloom').checked = scene.glow > 0;
  $('haze').checked = scene.haze > 0;
  updateLabels();
  chooseCamera(0, false);
  for (const b of $('scenes').children) b.setAttribute('aria-pressed', b.dataset.id === scene.id);
  if (changed && !fallback) {
    loading = true;
    $('measure').disabled = $('download').disabled = true;
    canvas.classList.remove('ready');
    $('still').hidden = false;
    notify('Building surface cache…');
  }
  preview();
  invalidate();
}
for (const item of scenes) {
  const b = document.createElement('button');
  const img = new Image(74, 48);
  img.alt = '';
  img.src = imagePath(item);
  b.append(img, item.name);
  b.dataset.id = item.id;
  b.onclick = () => chooseScene(item);
  $('scenes').append(b);
}
$('reset').onclick = () => {
  chooseScene(scene);
  selectMode(1);
  synchronizeSplit(50);
};

function selectProfile() {
  const key = $('quality').value;
  profile = profiles[key];
  if (software && key === 'eco') {
    profile = { ...profile, density: 3, batches: 6, shadow: 768, pixels: 110000 };
  }
  $('haze').disabled = !profile.haze;
  invalidate();
}
$('quality').onchange = selectProfile;
function invalidate() {
  dirty = true;
  revision++;
  if (!renderer || rendering || scheduled || document.hidden || fallback || measuring) return;
  scheduled = true;
  requestAnimationFrame((t) => draw(t).catch(showStills));
}
function tick(now) {
  const dt = lastTick ? Math.min(0.12, (now - lastTick) / 1000) : 0.016;
  if (moving) {
    if (scene.motion.angle) state.motion = (state.motion + dt / 18) % 1;
    else {
      const value = state.motion + dt * motionDirection * 0.35;
      if (value >= 1 || value <= 0) motionDirection *= -1;
      state.motion = clamp(value, 0, 1);
    }
    $('motion').value = state.motion;
    updateLabels();
  }
  if (playing) {
    const v = animatedSource + direction * dt * (night() ? 0.65 : 20);
    if (v <= +source.min || v >= +source.max) direction *= -1;
    animatedSource = clamp(v, +source.min, +source.max);
    source.value = animatedSource;
    adjustLight();
  }
  lastTick = now;
  if (tween) {
    const t = clamp((now - tween.time) / 650, 0, 1);
    state.camera = constrain(interpolate(tween.start, tween.end, t), scene);
    if (t === 1) tween = null;
  }
}
async function draw(now) {
  scheduled = false;
  if (document.hidden || fallback || measuring) return;
  rendering = true;
  tick(now);
  dirty = false;
  const request = revision;
  if (renderer.scene !== scene || renderer.profile !== profile) {
    renderer.setScene(scene, profile);
    $('texels').textContent = renderer.atlas.texels.toLocaleString('en-US');
    rateCount = 0;
  }
  const w = stage.clientWidth,
    h = stage.clientHeight;
  const scale = Math.min(
    devicePixelRatio,
    Math.sqrt(profile.pixels / (w * h)),
    renderer.device.limits.maxTextureDimension2D / Math.max(w, h)
  );
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  renderer.resize(width, height);
  const camera = { ...state.camera };
  const fit = Math.max(1, Math.min(1.55, (1.04 * h) / w));
  camera.fov = (2 * Math.atan(Math.tan((camera.fov * Math.PI) / 360) * fit) * 180) / Math.PI;
  const submitted = renderer.draw({ ...state, camera });
  if (submitted) {
    await renderer.device.queue.onSubmittedWorkDone();
    if (request === revision && !fallback) {
      if (loading) {
        loading = false;
        $('measure').disabled = $('download').disabled = false;
        canvas.classList.add('ready');
        notify('');
        setTimeout(() => {
          if (!loading && !fallback) $('still').hidden = true;
        }, 520);
        setTimeout(hideHelp, 5800);
      }
      canvas.dataset.frame = renderer.drawCount;
      canvas.dataset.samples = renderer.viewSamples;
      canvas.dataset.age = renderer.age;
      canvas.dataset.scene = scene.id;
      canvas.dataset.mode = state.mode;
      canvas.dataset.links = renderer.active;
      canvas.dataset.idle = renderer.idle;
      $('memory').textContent = (renderer.memoryBytes.total / 1048576).toFixed(1) + ' MiB';
      $('resolution').textContent = width + ' × ' + height;
      $('rays').textContent = renderer.active * 4 + ' / ' + renderer.batches * 4;
      const t = performance.now();
      if (!rateCount) rateStart = now;
      rateCount++;
      if (renderer.idle && !playing && !tween) {
        status('Ready', true);
        rateCount = 0;
      } else if (t - rateStart > 500) {
        status(
          Math.max(0.1, (rateCount * 1000) / (t - rateStart)).toFixed(software ? 1 : 0) + ' FPS',
          true
        );
        rateCount = 0;
      } else if (!canvas.dataset.status) {
        status('Live', true);
        canvas.dataset.status = 'live';
      }
    }
  }
  rendering = false;
  if (dirty || !renderer.idle || playing || moving || tween) invalidate();
}

new ResizeObserver(invalidate).observe(stage);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) measuring?.abort();
  invalidate();
});
async function fullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    notify('Fullscreen is unavailable in this window.');
  }
}
$('fullscreen').hidden = !document.fullscreenEnabled;
$('fullscreen').onclick = fullscreen;
document.addEventListener('fullscreenchange', () => {
  const full = !!document.fullscreenElement;
  $('fullscreen')
    .querySelector('use')
    .setAttribute('href', full ? '#collapse-icon' : '#expand-icon');
  $('fullscreen').setAttribute('aria-label', full ? 'Exit fullscreen' : 'Enter fullscreen');
});
document.addEventListener('keydown', (e) => {
  if ($('report').open) return;
  if (e.key === 'Escape') showMenu(null);
  if (e.ctrlKey || e.altKey || e.metaKey || e.target.matches('input,select')) return;
  if (['1', '2', '3', '4'].includes(e.key)) selectMode([1, 0, 2, 3][+e.key - 1]);
  if (e.key === 'm') animateObject(!moving);
  if (e.key === 'r') $('reset').click();
  if (e.key === 'f' && document.fullscreenEnabled) fullscreen();
  if (e.key === ' ' && !e.target.closest('button')) {
    e.preventDefault();
    if (!e.repeat) play(!playing);
  }
});

async function start() {
  chooseScene(scene);
  const mode = modeNames.indexOf(query.get('mode'));
  selectMode(mode < 0 ? 1 : mode);
  renderer = await createRenderer(canvas, {
    onError: showStills,
    onTiming: (times) => {
      const ms = Object.values(times).reduce((a, b) => a + b, 0);
      $('gpu-time').textContent = ms.toFixed(2) + ' ms';
      $('gpu-time').title = Object.entries(times)
        .map(([name, t]) => name + ' ' + t.toFixed(2) + ' ms')
        .join('\n');
    },
  });
  const info = renderer.adapterInfo;
  software = softwareAdapter(info);
  $('adapter').textContent = software ? 'Software' : info?.vendor || 'WebGPU';
  const quality = query.get('quality');
  $('quality').value = Object.hasOwn(profiles, quality)
    ? quality
    : software || innerWidth < 700
      ? 'eco'
      : 'balanced';
  selectProfile();
}
start().catch(showStills);
