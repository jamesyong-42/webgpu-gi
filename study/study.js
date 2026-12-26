import { selectSurfaceMaps } from './map-view.js';

const $ = (name) => document.getElementById(name);
const scenes = {
  nocturne: {
    name: 'After Hours',
    focus: '50% 99%',
    detail:
      'Compare the red and blue reflections on the floor with the sharp image in the chrome sphere. The tiles scatter reflected light according to their roughness.',
  },
  atrium: {
    name: 'The Atrium',
    focus: '43% 50%',
    detail:
      'Look at the red sculpture where the sun crosses its curves. The renderer filters the rough reflection separately from the surface texture, sunlight and cast shadows.',
  },
  cornell: {
    name: 'Color Study',
    focus: '39% 78%',
    detail:
      'Follow the red bounce along the floor and the shadow under the plinth. The new filter uses agreement between two sets of rays to distinguish lighting edges from noise.',
  },
};
const buttons = [...document.querySelectorAll('[data-scene]')];
const presets = [...document.querySelectorAll('[data-timing]')];
let timing = 'performance';
const query = new URLSearchParams(location.search).get('scene');
let scene = Object.hasOwn(scenes, query) ? query : 'nocturne';
let results;

function wipe() {
  const percent = Number($('wipe').value);
  $('frame').style.setProperty('--split', percent + '%');
  $('wipe').setAttribute('aria-valuetext', percent + '% original and ' + (100 - percent) + '% updated');
  const w = $('frame').clientWidth;
  document.querySelector('.original').hidden = (percent * w) / 100 < 94;
  document.querySelector('.updated').hidden = ((100 - percent) * w) / 100 < 94;
  document.querySelector('.line').hidden = percent === 0 || percent === 100;
}
$('wipe').addEventListener('input', wipe);
new ResizeObserver(wipe).observe($('frame'));
$('zoom').onclick = () => {
  const zoomed = $('frame').classList.toggle('zoomed');
  $('zoom').setAttribute('aria-pressed', zoomed);
  $('zoom').querySelector('span').textContent = zoomed ? 'Full view' : '2× detail';
};

function barChart(target, values, format) {
  const maximum = Math.max(...values, 1e-8);
  target.replaceChildren();
  for (const [i, value] of values.entries()) {
    const row = document.createElement('div');
    row.className = 'bar';
    const label = document.createElement('span');
    label.textContent = i ? 'Updated' : 'Original';
    const track = document.createElement('div');
    track.className = 'track';
    const fill = document.createElement('div');
    fill.className = 'fill';
    fill.style.width = (100 * value) / maximum + '%';
    track.append(fill);
    const amount = document.createElement('strong');
    amount.textContent = format(value);
    row.append(label, track, amount);
    target.append(row);
  }
}
function showData() {
  if (!results) return;
  const [quality, paired, profiles] = results;
  const versions = ['baseline', 'candidate'];
  const field = $('field').value;
  const error = versions.map((key) => {
    const row = quality.balanced[key][scene][96];
    return (field === 'raw' ? row.settled.raw : row.displayed).normalizedRMSE;
  });
  barChart($('lighting'), error, (v) => (v * 100).toFixed(2) + '%');
  const run = paired[timing][scene];
  const phase = run[$('phase').value];
  barChart(
    $('timing'),
    versions.map((key) => phase[key].wallMs.median),
    (v) => v.toFixed(1) + ' ms'
  );
  const engine = run.software ? 'SwiftShader runs on the CPU.' : run.adapter.join(' ') + '.';
  $('timing-note').textContent =
    `Median at ${run.width} × ${run.height}. The update was faster in ${phase.faster} of ${run.samples} pairs. ${engine}`;
  const profile = profiles.find((row) => row.quality === $('profile').value && row.id === scene);
  const mib = (n) => (n / 1048576).toFixed(1) + ' MiB';
  const memory = $('memory');
  const total = document.createElement('strong');
  total.textContent = mib(profile.memoryBytes.total);
  const parts = document.createElement('div');
  parts.className = 'parts';
  for (const [label, bytes] of [
    ['Scene', profile.memoryBytes.scene],
    ['Screen', profile.memoryBytes.screen],
  ]) {
    const parent = document.createElement('span');
    const number = document.createElement('b');
    number.textContent = mib(bytes);
    parent.append(label + ' ', number);
    parts.append(parent);
  }
  memory.replaceChildren(total, parts);
  $('memory-note').textContent =
    profile.width +
    ' × ' +
    profile.height +
    ' · ' +
    profile.linksPerTexel +
    ' rays per texel. Updated renderer only. Excludes driver overhead.';
}
function select(id) {
  scene = id;
  const item = scenes[id];
  for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.scene === id);
  $('before').src = 'original-' + id + '.jpg';
  $('after').src = '../assets/' + id + '-full.jpg';
  $('name').textContent = item.name;
  $('look').textContent = item.detail;
  $('frame').style.setProperty('--focus', item.focus);
  $('wipe').value = 50;
  $('live').href = '../?scene=' + id;
  wipe();
  showData();
  if (results) selectSurfaceMaps(id, results[0].balanced.layouts[id]);
}
for (const button of buttons)
  button.onclick = () => {
    const id = button.dataset.scene;
    history.replaceState(null, '', '?scene=' + id);
    select(id);
  };
for (const button of presets)
  button.onclick = () => {
    timing = button.dataset.timing;
    for (const item of presets) item.setAttribute('aria-pressed', item === button);
    showData();
  };
for (const field of ['phase', 'profile']) $(field).onchange = showData;
$('field').onchange = () => {
  const map = $('map-mode');
  map.value = $('field').value + (map.value.endsWith('-light') ? '-light' : '');
  map.dispatchEvent(new Event('change'));
};
$('map-mode').addEventListener('change', () => {
  $('field').value = $('map-mode').value.split('-')[0];
  showData();
});
select(scene);
try {
  results = await Promise.all(
    ['quality', 'paired', 'profiles'].map(async (file) => {
      const response = await fetch('../docs/' + file + '.json');
      if (!response.ok) throw Error(file);
      return response.json();
    })
  );
  showData();
  selectSurfaceMaps(scene, results[0].balanced.layouts[scene]);
} catch {
  results = null;
  $('error').hidden = false;
  document.querySelector('.maps').hidden = true;
}
