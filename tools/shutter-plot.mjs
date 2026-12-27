// Run the same production transport check on both checkouts and plot the
// two fast cycles in the validation guide. Keep the raw numbers in stdout.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { inBrowser, mountCheckout } from '../test/browser.mjs';
import { measureShutter } from '../test/shutter.mjs';

const baseline = process.env.BASELINE;
if (!baseline) throw Error('Set BASELINE to the original gallery checkout');
const results = {};
await inBrowser(async (page, url) => {
  await mountCheckout(page, url, baseline, 'baseline/');
  for (const [version, prefix] of [
    ['original', '/baseline'],
    ['updated', ''],
  ]) {
    await page.goto(url + 'src/math.js');
    results[version] = await page.evaluate(measureShutter, prefix);
  }
});
console.log(JSON.stringify(results, null, 2));

const [a] = results.original,
  [b] = results.updated;
assert.deepEqual(a.ideal, b.ideal);
assert.equal(a.ideal.length, 49);
const x = (step) => 84 + step * 18;
const y = (fraction) => +(324 - 216 * fraction).toFixed(2);
const svg = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 404" role="img" aria-labelledby="title desc">',
  '<title id="title">Light on the receiver as a shutter closes and reopens twice</title>',
  '<desc id="desc">Mean light relative to the exact open value over 48 updates. The shutter closes at updates 12 and 36. It reopens at 24 and 48.</desc>',
  '<rect width="1000" height="404" rx="16" fill="#111214"/>',
  '<g font-family="Arial, sans-serif" font-size="17" fill="#c5c7cb">',
  '<text x="32" y="48" font-size="22" font-weight="bold" fill="#f6f5f0">Light reaching the receiver</text>',
];
for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
  const h = y(fraction);
  svg.push(
    `<path d="M84 ${h}H948" stroke="#414347"/>`,
    `<text x="70" y="${h + 6}" text-anchor="end">${fraction * 100}%</text>`
  );
}
for (let i = 0; i <= 48; i += 12) {
  svg.push(
    `<path d="M${x(i)} 92V337" stroke="#484b51" stroke-dasharray="3 5"/>`,
    `<text x="${x(i)}" y="361" text-anchor="middle">${i}</text>`,
    `<text x="${x(i)}" y="384" text-anchor="middle">${i % 24 ? 'Closed' : 'Open'}</text>`
  );
}
for (const [values, label, color, dash, left] of [
  [b.ideal, 'Analytic', '#f6f5f0', '2 6', 508],
  [a.measured, 'Original', '#8daacb', '9 6', 664],
  [b.measured, 'Updated', '#ff965d', 'none', 824],
]) {
  const points = values.map((v, i) => x(i) + ',' + y(v / b.ideal[0])).join(' ');
  svg.push(
    `<g stroke="${color}" stroke-width="3.5" stroke-dasharray="${dash}" stroke-linecap="round" stroke-linejoin="round" fill="none">`,
    `<polyline points="${points}"/><path d="M${left} 42h36"/></g>`,
    `<text x="${left + 48}" y="48" fill="${color}">${label}</text>`
  );
}
svg.push('</g></svg>');
await writeFile('docs/shutter.svg', svg.join('\n') + '\n');
