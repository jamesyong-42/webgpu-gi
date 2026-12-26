// All values come from the same fixed receivers throughout the edit.
// Keep the plot linear and anchored at zero, with a shared scale for both runs.
const $ = (id) => document.getElementById(id);
const graph = $('path-plot');
const range = $('path-step');
const action = $('path-action');
const metric = $('path-metric');
const percent = (x) => (100 * x).toFixed(2) + '%';
const labels = ['Original', 'Updated'];
let data, scene;

function svg(tag, attrs, label) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  if (label !== undefined) element.textContent = label;
  graph.append(element);
}

function render() {
  if (!data || !graph.clientWidth) return;
  const series = [data.baseline.displayed, data.candidate.displayed];
  const key = metric.value;
  const values = series.map((run) => run.frames.slice(1).map((f) => f[key]));
  const selected = range.valueAsNumber - 1;
  const w = graph.clientWidth;
  const h = graph.clientHeight;
  const peak = Math.max(0.001, ...values.flat()) * 100;
  const unit = 10 ** Math.floor(Math.log10(peak / 4));
  const tick = unit * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((n) => n * unit * 4 >= peak);
  const x = (i) => 49 + (i * (w - 64)) / 11;
  const y = (v) => h - 27 - ((h - 40) * v * 100) / (4 * tick);
  graph.replaceChildren();
  for (let i = 0; i <= 4; i++) {
    const line = y((tick * i) / 100);
    svg('line', { x1: x(0), x2: x(11), y1: line, y2: line, stroke: 'var(--rule)' });
    svg('text', { x: 39, y: line + 4, 'text-anchor': 'end' }, +(tick * i).toFixed(3) + '%');
  }
  for (let i = 0; i < 12; i++) {
    svg('text', { x: x(i), y: h - 5, 'text-anchor': 'middle' }, i + 1);
  }
  svg('line', { x1: x(selected), x2: x(selected), y1: 12, y2: y(0), stroke: '#74767b' });
  const spoken = ['Step ' + range.value];
  $('step-label').textContent = spoken[0];
  const cells = document.querySelectorAll('.timeline td');
  for (const [j, points] of values.entries()) {
    const color = j ? 'var(--orange)' : '#a5aab3';
    svg('polyline', {
      points: points.map((v, i) => x(i) + ',' + y(v)).join(' '),
      fill: 'none',
      stroke: color,
      'stroke-width': 2.5,
      'stroke-dasharray': j ? 'none' : '6 4',
    });
    svg('circle', {
      cx: x(selected),
      cy: y(points[selected]),
      r: j ? 4 : 6,
      stroke: color,
      fill: '#111214',
      'stroke-width': 2,
    });
    cells[j * 2].textContent = percent(points[selected]);
    cells[j * 2 + 1].textContent = percent(series[j][key]);
    spoken.push(labels[j] + ' ' + percent(points[selected]));
  }
  range.setAttribute('aria-valuetext', spoken.join(', '));
}

let scores;
function update() {
  if (!scores) return;
  data = scores[action.value];
  const motion = action.value === 'motion';
  const change = metric.value === 'changeError';
  const what = motion
    ? 'The object returns to its starting pose in 12 steps.'
    : scene === 'nocturne'
      ? 'The panels brighten from 40% to 100% in 12 steps.'
      : 'The sun moves one degree per step for 12 steps.';
  $('path-description').textContent =
    what +
    ' ' +
    (change
      ? 'How accurately does the filtered lighting follow the change from one step to the next?'
      : 'How close is the filtered lighting to a fresh reference at each step?');
  $('path-note').textContent =
    'Reduced density · 96 rays per texel against 1,024. Point or use the arrow keys to inspect a step. ' +
    'All 12 combines the errors across the full sequence.' +
    (change
      ? ' The reference light itself changes by ' +
        percent(data.baseline.displayed.referenceChange) +
        ' RMS per step.'
      : '');
  render();
}

action.onchange = metric.onchange = update;
range.oninput = render;
range.onpointermove = (event) => {
  if (event.pointerType !== 'mouse' || event.buttons) return;
  const t = (event.clientX - range.getBoundingClientRect().left - 8) / (range.clientWidth - 16);
  const step = Math.min(12, Math.max(1, 1 + Math.round(t * 11)));
  if (step === range.valueAsNumber) return;
  range.valueAsNumber = step;
  render();
};
new ResizeObserver(render).observe(graph);
export function selectTimeline(id, sequence) {
  scene = id;
  scores = sequence.scenes[id];
  document.querySelector('.timeline').hidden = false;
  update();
}
