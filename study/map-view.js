import { compareFields, unpackFields } from './fields.js';

const $ = (name) => document.getElementById(name);
const canvases = [...document.querySelectorAll('.map-plane canvas')];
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
function drawMap(canvas, width, height, values, heat) {
  const turn = height > width;
  canvas.width = turn ? height : width;
  canvas.height = turn ? width : height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < width * height; i++) {
    const j = 4 * (turn ? (i % width) * height + height - 1 - Math.floor(i / width) : i);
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
  const { width, height, reference, original, updated } = probe;
  const w = canvases[0].width,
    h = canvases[0].height;
  probe.x = Math.min(w - 1, Math.max(0, x));
  probe.y = Math.min(h - 1, Math.max(0, y));
  const i = height > width ? (height - 1 - probe.x) * width + probe.y : probe.y * width + probe.x;
  const rgb = Array.from(reference.subarray(3 * i, 3 * i + 3), (v) => v.toFixed(3));
  const grid = document.querySelector('.maps-grid');
  grid.style.setProperty('--x', (100 * (probe.x + 0.5)) / w + '%');
  grid.style.setProperty('--y', (100 * (probe.y + 0.5)) / h + '%');
  $('sample').textContent =
    'Cell ' +
    (probe.x + 1) +
    ', ' +
    (probe.y + 1) +
    ' · RGB ' +
    rgb.join(' / ') +
    ' · Original ' +
    pct(original.errors[i]) +
    ' · Updated ' +
    pct(updated.errors[i]);
}

function render(reset) {
  if (!source) return;
  const { layout, fields } = source;
  const index = $('surface').selectedIndex;
  const [, , width, height] = layout.rectangles[index];
  const start = layout.rectangles.slice(0, index).reduce((sum, [, , w, h]) => sum + w * h, 0) * 3;
  const slice = (name) => fields[name].subarray(start, start + 3 * width * height);
  const option = $('map-mode').value;
  const heat = !option.endsWith('-light');
  const stage = option.startsWith('raw') ? 'Raw' : '';
  const reference = slice('reference');
  const a = slice('original' + stage),
    b = slice('updated' + stage);
  const original = compareFields(reference, a),
    updated = compareFields(reference, b);
  $('old-error').textContent = pct(original.error);
  $('new-error').textContent = pct(updated.error);
  drawMap(canvases[0], width, height, reference, false);
  drawMap(canvases[1], width, height, heat ? original.errors : a, heat);
  drawMap(canvases[2], width, height, heat ? updated.errors : b, heat);
  $('ramp').hidden = !heat;
  $('map-info').textContent =
    canvases[0].width +
    ' × ' +
    canvases[0].height +
    ' texels · ' +
    (heat
      ? 'Brighter colors show larger errors. Both maps use the same scale.'
      : 'All three lighting maps use the same tone curve.') +
    ' Point, tap or use the arrow keys to inspect a cell.';
  $('map-caption').textContent =
    'These maps include the whole surface, even where other objects hide it. The headings give RMS error for this surface alone. Each cell shows reference RGB before tone mapping and both errors relative to the surface’s RMS light level.';
  const x = reset ? Math.floor(canvases[0].width / 2) : probe.x;
  const y = reset ? Math.floor(canvases[0].height / 2) : probe.y;
  probe = { width, height, reference, original, updated };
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
    if (ticket !== request) return;
    source = { layout, fields: cache.get(scene) };
    render(true);
    $('map-view').hidden = false;
    $('map-view').dataset.scene = scene;
    $('map-state').hidden = true;
  } catch {
    if (ticket === request)
      $('map-state').textContent =
        'Surface measurements could not be loaded. Select the scene again to retry.';
  }
}
