import fs from 'node:fs';
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const dir = 'src/client/';
const out = {};
for (const f of fs.readdirSync(dir)) {
  if (f.endsWith('.part.js')) continue;
  const ext = f.slice(f.lastIndexOf('.'));
  const key = '/' + f;
  if (ext === '.png' || ext === '.ttf') out[key] = { type: types[ext], b64: true, body: fs.readFileSync(dir + f).toString('base64') };
  else out[key] = { type: types[ext], body: fs.readFileSync(dir + f, 'utf8').replace('/*__QR__*/', () => fs.readFileSync(dir + 'qr.part.js', 'utf8')) };
}
const src = fs.readFileSync('src/server.js', 'utf8').replace('/*__STATIC__*/ {}', () => JSON.stringify(out));
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/worker.js', src.replace('/*__SOCKETS_IMPORT__*/', "import { connect } from 'cloudflare:sockets';"));
fs.mkdirSync('test', { recursive: true });
fs.writeFileSync('test/worker.test.mjs', src.replace('/*__SOCKETS_IMPORT__*/', 'const connect = (...a) => globalThis.__connect(...a);'));
console.log('dist/worker.js', fs.statSync('dist/worker.js').size, 'bytes');
