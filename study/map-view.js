import { compareFields, pathGrids, unpackFields } from './fields.js';

const $ = (name) => document.getElementById(name);
const canvases = [...document.querySelectorAll('.map-plane canvas')];
const readings = [...document.querySelectorAll('.maps-grid .linear')];
// Must match the receiver order in test/quality.mjs.
const names = {
  atrium: ['Pool surface', 'Left walkway', 'Right walkway', 'Back wall', 'Stair wall'],
  cornell: ['Floor', 'Back wall', 'Red wall', 'Teal wall'],
  nocturne: ['Floor', 'Ceiling', 'Red wall', 'Blue wall', 'Back wall'],
};
const colors = [
  [17, 19, 37],
  [70, 51, 127],
  [169, 57, 110],
  [240, 112, 69],
  [255, 238, 151],
];
const pct = (x) => (100 * x).toFixed(2) + '%';
const light = (x) => Math.round(255 * (x / (1 + x)) ** (1 / 2.2));
const ramp = $('ramp').querySelector('i');
ramp.style.background =
  'linear-gradient(to right,' + colors.map((v) => 'rgb(' + v.join(',') + ')').join(',') + ')';
const cache = new Map();
let request = 0,
  source,
  probe;

// Rotate portrait charts to use the available width. Each canvas pixel
// is one measured texel, without interpolation between neighbors.
function drawMap(canvas, width, height, values, heat, valid) {
  const turn = height > width;
  canvas.width = turn ? height : width;
  canvas.height = turn ? width : height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < width * height; i++) {
    const j = 4 * (turn ? (i % width) * height + height - 1 - Math.floor(i / width) : i);
    if (valid && !valid[i]) {
      image.data.set([65, 67, 70, 255], j);
      continue;
    }
    if (heat) {
      const x = Math.min(4, values[i] * 20);
      const lo = Math.min(3, Math.floor(x));
      for (let k = 0; k < 3; k++)
        image.data[j + k] = colors[lo][k] + (x - lo) * (colors[lo + 1][k] - colors[lo][k]);
    } else {
      for (let k = 0; k < 3; k++) image.data[j + k] = light(values[3 * i + k]);
    }
    image.data[j + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
}

function inspect(x, y) {
  if (!probe) return;
  const { width, height, valid, values, original, updated } = probe;
  const w = canvases[0].width,
    h = canvases[0].height;
  probe.x = Math.min(w - 1, Math.max(0, x));
  probe.y = Math.min(h - 1, Math.max(0, y));
  const i = height > width ? (height - 1 - probe.x) * width + probe.y : probe.y * width + probe.x;
  const grid = document.querySelector('.maps-grid');
  grid.style.setProperty('--x', (100 * (probe.x + 0.5)) / w + '%');
  grid.style.setProperty('--y', (100 * (probe.y + 0.5)) / h + '%');
  const label = 'Cell ' + (probe.x + 1) + ', ' + (probe.y + 1);
  if (valid && !valid[i]) {
    for (const reading of readings) reading.textContent = 'No sample';
    $('sample').textContent = label + ' · Inside another solid. Excluded from both errors.';
    return;
  }
  for (const [k, v] of values.entries())
    readings[k].textContent = Array.from(v.subarray(3 * i, 3 * i + 3), (x) => x.toFixed(3)).join(' / ');
  $('sample').textContent =
    label + ' · Original ' + pct(original.errors[i]) + ' · Updated ' + pct(updated.errors[i]);
}

function render(reset) {
  if (!source) return;
  reset ||= !probe;
  const { layout, fields, paths } = source;
  const index = $('surface').selectedIndex;
  const grid = paths?.grids[index];
  const valid = grid?.valid;
  const width = grid ? grid.width : layout.rectangles[index][2];
  const height = grid ? grid.height : layout.rectangles[index][3];
  const start = layout.rectangles.slice(0, index).reduce((sum, [, , w, h]) => sum + w * h, 0) * 3;
  const slice = (name) =>
    grid ? grid.samples[name] : fields[name].subarray(start, start + 3 * width * height);
  const option = $('map-mode').value;
  const heat = !option.endsWith('-light');
  const stage = option.startsWith('raw') ? 'Raw' : '';
  const reference = slice('reference');
  const a = slice('original' + stage),
    b = slice('updated' + stage);
  const original = compareFields(reference, a, valid),
    updated = compareFields(reference, b, valid);
  $('old-error').textContent = pct(original.error);
  $('new-error').textContent = pct(updated.error);
  drawMap(canvases[0], width, height, reference, false, valid);
  drawMap(canvases[1], width, height, heat ? original.errors : a, heat, valid);
  drawMap(canvases[2], width, height, heat ? updated.errors : b, heat, valid);
  $('ramp').hidden = !heat;
  const size = grid
    ? grid.stats.receivers + ' points · ' + paths.pathsPerPoint.toLocaleString('en-US') + ' paths per point'
    : canvases[0].width + ' × ' + canvases[0].height + ' texels';
  $('map-info').textContent =
    size +
    ' · ' +
    (heat
      ? 'Brighter colors show larger errors. Both maps use the same scale.'
      : 'All three lighting maps use the same tone curve.') +
    ' Point, tap or use the arrow keys to inspect a cell.';
  const description = grid
    ? (source.reference === 'dense'
        ? 'Each square represents a texel center. '
        : 'Each square represents one point on an 8 × 8 grid. ') +
      'Gray squares lie inside other solids and are excluded. Two independent estimates give an RMS noise estimate of ' +
      pct(grid.stats.estimatedNoise) +
      ' on this surface.'
    : 'These maps include the whole surface, even where other objects hide it.';
  $('map-caption').textContent =
    description +
    ' The numbers under each map are linear RGB. The headings show RMS error on this surface. Each cell’s error uses the same reference RMS light level.';
  let x = reset ? Math.floor(canvases[0].width / 2) : probe.x;
  let y = reset ? Math.floor(canvases[0].height / 2) : probe.y;
  if (reset && valid && !valid[y * width + x]) {
    const first = valid.indexOf(1);
    x = first % width;
    y = Math.floor(first / width);
  }
  probe = { width, height, values: [reference, a, b], valid, original, updated };
  inspect(x, y);
}

for (const canvas of canvases) {
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    inspect(
      Math.floor((canvas.width * (event.clientX - rect.left)) / rect.width),
      Math.floor((canvas.height * (event.clientY - rect.top)) / rect.height)
    );
  }
  canvas.addEventListener('pointerdown', point);
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') point(e);
  });
}
canvases[0].addEventListener('keydown', (event) => {
  const dir = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
  if (!dir || !probe) return;
  event.preventDefault();
  inspect(probe.x + dir[0], probe.y + dir[1]);
});
$('surface').onchange = () => render(true);
$('map-mode').onchange = () => render(false);
// Load the larger independent measurements only on request. A slow
// response must not replace the surface if the visitor has changed scenes.
async function selectReference(key) {
  const current = source;
  const control = $('reference');
  const status = $('map-state');
  const file = { paths: 'paths', dense: 'paths-full' }[key];
  status.hidden = true;
  if (file && !cache.has(key)) {
    control.disabled = true;
    status.hidden = false;
    status.textContent = 'Loading independent paths…';
    try {
      const response = await fetch('../docs/' + file + '.json');
      if (!response.ok) throw Error('Missing CPU comparison');
      cache.set(key, pathGrids(current.layout, current.fields, await response.json(), key === 'dense'));
    } catch {
      if (current !== source) return;
    }
    if (current !== source) return;
    control.disabled = false;
    status.hidden = cache.has(key);
    if (!status.hidden) {
      status.textContent = 'Could not load CPU paths. Showing the surface cache reference.';
      key = 'atlas';
    }
  }
  control.value = key;
  // The visitor may have selected another edit while the paths loaded.
  const url = new URL(location.href);
  if (key === 'atlas') url.searchParams.delete('reference');
  else url.searchParams.set('reference', key);
  if (location.href !== url.href) history.replaceState(null, '', url);
  source.reference = key;
  source.paths = cache.get(key);
  render(true);
}
$('reference').onchange = () => selectReference($('reference').value);

export async function selectSurfaceMaps(scene, layout) {
  const ticket = ++request;
  source = probe = null;
  $('surface').replaceChildren(...names[scene].map((name, i) => new Option(name, i)));
  $('map-view').hidden = true;
  $('map-state').hidden = false;
  $('map-state').textContent = 'Loading surface measurements…';
  try {
    if (!cache.has(scene)) {
      const response = await fetch(scene + '.bin');
      if (!response.ok) throw Error('Missing measurements');
      const count = layout.rectangles.reduce((sum, [, , w, h]) => sum + w * h, 0);
      cache.set(scene, unpackFields(await response.arrayBuffer(), count));
    }
    const fields = cache.get(scene);
    if (ticket !== request) return;
    const comparison = scene === 'cornell';
    $('reference').hidden = !comparison;
    $('reference').disabled = false;
    $('atlas-source').hidden = comparison;
    const requested = new URLSearchParams(location.search).get('reference');
    source = { layout, fields };
    await selectReference(comparison && ['paths', 'dense'].includes(requested) ? requested : 'atlas');
    if (ticket !== request) return;
    $('map-view').hidden = false;
    $('map-view').dataset.scene = scene;
  } catch {
    if (ticket === request)
      $('map-state').textContent =
        'Surface measurements could not be loaded. Select the scene again to retry.';
  }
}
