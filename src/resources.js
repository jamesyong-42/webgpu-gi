// The optional single-file build supplies a table of data URLs.
// The unbundled app resolves paths relative to the project root.
const embedded = import.meta.solsticeAssets;
export const standalone = !!embedded;
export function resource(path) {
  return embedded?.[path] ?? new URL('../' + path, import.meta.url).href;
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Could not load shader ' + response.status);
  return response.text();
}

// Both the native WebGPU pipelines and the compiler tests see one module.
export async function shaderSource(load = fetchText) {
  const names = ['common', 'bvh', 'cache', 'panels', 'filter', 'view', 'gloss', 'post'];
  const parts = await Promise.all(names.map((name) => load(resource('src/shaders/' + name + '.wgsl'))));
  return parts.join('\n');
}
