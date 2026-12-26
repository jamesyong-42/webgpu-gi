import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('./', import.meta.url);
const mime = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  wgsl: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  json: 'application/json',
};

// Serve only the static app. Never expose git metadata or the dependency tree.
export function serve(port = 3000, host = '127.0.0.1') {
  const server = createServer(async (req, res) => {
    try {
      const requested = new URL(req.url, 'http://localhost');
      const relative = requested.pathname.slice(1);
      if (relative === 'study') {
        res.writeHead(308, { Location: 'study/' + requested.search });
        return res.end();
      }
      const path = relative === 'study/' ? 'study/index.html' : relative || 'index.html';
      if (
        !/^(index\.html|style\.css|lab\.js|(?:src|assets|study)\/[\w/-]+\.[a-z0-9]+)$/.test(path) &&
        !/^docs\/(quality|profiles|paired|paths|paths-full|recovery)\.json$/.test(path)
      )
        throw Error('Unknown file');
      const body = await readFile(new URL(path, root));
      res.writeHead(200, {
        'Content-Type': mime[path.split('.').pop()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('File not found');
    }
  });
  return server.listen(port, host);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = serve(Number(process.env.PORT ?? 3000), process.env.HOST || '127.0.0.1');
  server.on('listening', () => console.log('Solstice listening on port ' + server.address().port));
}
