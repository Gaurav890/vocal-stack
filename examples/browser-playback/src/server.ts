import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { serveSession } from './session.js';
import { createSynthesizer } from './synthesis.js';

const port = Number(process.env.PORT ?? 4174);
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const synthesizer = createSynthesizer(process.env);

const assets = new Map([
  ['/', { type: 'text/html; charset=utf-8', body: await readAsset('../public/index.html') }],
  ['/style.css', { type: 'text/css; charset=utf-8', body: await readAsset('../public/style.css') }],
  ['/client.js', { type: 'text/javascript; charset=utf-8', body: await readAsset('./client.js') }],
]);

function readAsset(path: string) {
  return readFile(new URL(path, import.meta.url));
}

const server = createServer((req, res) => {
  const asset = assets.get(req.url ?? '');
  if (req.headers.host !== host || !['GET', 'HEAD'].includes(req.method ?? '') || !asset) {
    res.writeHead(404).end();
    return;
  }
  res
    .writeHead(200, {
      'content-type': asset.type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src ws://${host}; base-uri 'none'; frame-ancestors 'none'`,
    })
    .end(req.method === 'HEAD' ? undefined : asset.body);
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/turns' || req.headers.host !== host || req.headers.origin !== origin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  if (sockets.clients.size >= 8) {
    socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
    return;
  }
  sockets.handleUpgrade(req, socket, head, (client) => serveSession(client, synthesizer));
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Browser playback starter (${synthesizer.mode}) at ${origin}`);
});
