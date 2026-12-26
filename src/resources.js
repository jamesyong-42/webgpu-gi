// The optional single-file build supplies a table of data URLs.
// The unbundled app resolves paths relative to the project root.
export function resource(path) {
  return import.meta.solsticeAssets?.[path] ?? new URL('../' + path, import.meta.url).href;
}
