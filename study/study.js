import { selectSurfaceMaps } from './map-view.js';
import { selectTimeline } from './timeline.js';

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
const edits = [...document.querySelectorAll('[data-edit]')];
const queryEdit = new URLSearchParams(location.search).get('edit');
let edit = ['motion', 'relight'].includes(queryEdit) ? queryEdit : 'rest';
if (edit !== 'rest') $('path-action').value = edit;
const restNote = $('lighting-note').textContent;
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
  const [quality, paired, profiles, recovery] = results;
  const versions = ['baseline', 'candidate'];
  const field = $('field').value;
  const dynamic = edit !== 'rest';
  const step = $('held').value === 'settled' ? Infinity : Number($('held').value);
  for (const button of edits) button.setAttribute('aria-pressed', button.dataset.edit === edit);
  $('recovery').hidden = !dynamic;
  const counts = [];
  const error = versions.map((key) => {
    if (dynamic) {
      const result = recovery.balanced[key][scene][96][edit];
      counts.push(result.extra);
      return result.frames[Math.min(result.extra, step)][field].normalizedRMSE;
    }
    const row = quality.balanced[key][scene][96];
    return (field === 'raw' ? row.settled.raw : row.displayed).normalizedRMSE;
  });
  barChart($('lighting'), error, (v) => (v * 100).toFixed(2) + '%');
  $('lighting-note').textContent = dynamic
    ? 'Balanced · The original lighting settled in ' +
      counts[0] +
      ' extra frames. The update took ' +
      counts[1] +
      '.'
    : restNote;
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
  if (results) {
    selectSurfaceMaps(id, results[0].balanced.layouts[id]);
    selectTimeline(id, results[3].sequence);
  }
}
for (const button of buttons)
  button.onclick = () => {
    const id = button.dataset.scene;
    const url = new URL(location.href);
    url.searchParams.set('scene', id);
    url.searchParams.delete('reference');
    url.hash = '';
    history.replaceState(null, '', url);
    select(id);
  };
for (const button of presets)
  button.onclick = () => {
    timing = button.dataset.timing;
    for (const item of presets) item.setAttribute('aria-pressed', item === button);
    showData();
  };
function selectEdit(value) {
  edit = value;
  if (edit !== 'rest') {
    $('path-action').value = edit;
    if (results) selectTimeline(scene, results[3].sequence);
  }
  const url = new URL(location.href);
  if (edit === 'rest') url.searchParams.delete('edit');
  else url.searchParams.set('edit', edit);
  history.replaceState(null, '', url);
  showData();
}
for (const button of edits) button.onclick = () => selectEdit(button.dataset.edit);
$('path-action').onchange = () => selectEdit($('path-action').value);
for (const field of ['phase', 'profile', 'held']) $(field).onchange = showData;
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
    ['quality', 'paired', 'profiles', 'recovery'].map(async (file) => {
      const response = await fetch('../docs/' + file + '.json');
      if (!response.ok) throw Error(file);
      return response.json();
    })
  );
  showData();
  const maps = selectSurfaceMaps(scene, results[0].balanced.layouts[scene]);
  selectTimeline(scene, results[3].sequence);
  // The timeline is hidden during the browser's initial fragment jump.
  // Let the maps above it finish sizing, and leave readers who scrolled alone.
  await maps;
  if (location.hash === '#timeline-title' && !scrollY) $('timeline-title').scrollIntoView();
} catch {
  results = null;
  $('error').hidden = false;
  document.querySelector('.maps').hidden = true;
}
