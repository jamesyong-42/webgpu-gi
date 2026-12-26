// Keep the server-free edition on the same rendering and fallback paths as
// the deployed app. The generated file contains no references to a CDN.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const files = {};
for (const [dir, suffix, mime] of [
  ['assets', '.jpg', 'image/jpeg'],
  ['assets', '.svg', 'image/svg+xml'],
  ['src/shaders', '.wgsl', 'text/plain'],
]) {
  for (const file of (await readdir(dir)).sort()) {
    if (!file.endsWith(suffix)) continue;
    const path = dir + '/' + file;
    files[path] = 'data:' + mime + ';base64,' + (await readFile(path)).toString('base64');
  }
}
const result = await build({
  entryPoints: ['lab.js'],
  bundle: true,
  format: 'esm',
  write: false,
  target: 'es2022',
  define: { 'import.meta.solsticeAssets': JSON.stringify(files) },
  minify: true,
  legalComments: 'inline',
});
const css = await readFile('style.css', 'utf8');
const script = result.outputFiles[0].text;
// The app sets both initial images synchronously before requesting WebGPU.
// Remove the external preload URLs from the portable document.
const html = (await readFile('index.html', 'utf8'))
  .replaceAll(' src="assets/atrium-full.jpg"', '')
  .replaceAll('assets/solstice.svg', files['assets/solstice.svg'])
  .replace('<link rel="stylesheet" href="style.css" />', () => '<style>' + css + '</style>')
  .replace(
    '<script type="module" src="lab.js"></script>',
    () => '<script type="module">' + script + '</script>'
  );
await mkdir('dist', { recursive: true });
await writeFile('dist/solstice.html', html);
console.log('Built dist/solstice.html (' + (Buffer.byteLength(html) / 1048576).toFixed(2) + ' MiB)');
