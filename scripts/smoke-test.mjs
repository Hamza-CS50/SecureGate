import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const DIST_DIR = path.resolve(process.cwd(), 'dist');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
};

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('ERROR: dist/index.html not found. Run "npm run build" before smoke testing.');
  process.exit(1);
}

function createSmokeServer() {
  return http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const rawUrl = req.url ?? '/';
    const pathnameOnly = rawUrl.split('?')[0];

    if (pathnameOnly === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    let decoded;
    try {
      decoded = decodeURIComponent(pathnameOnly);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (decoded.includes('\0') || decoded.includes('..') || /\/\.[^/]/.test(decoded)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const relative = decoded.replace(/^\/+/, '');
    let candidate = path.resolve(DIST_DIR, relative || 'index.html');
    if (candidate !== DIST_DIR && !candidate.startsWith(DIST_DIR + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
      candidate = path.join(DIST_DIR, 'index.html');
    }

    const ext = path.extname(candidate);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
    fs.createReadStream(candidate).pipe(res);
  });
}

function rawGet(port, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: rawPath, method: 'GET', timeout: 5000 },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout requesting ${rawPath}`));
    });
    req.on('error', reject);
    req.end();
  });
}

const server = createSmokeServer();

try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  assert.ok(port > 0, 'Smoke server did not bind a valid port');

  // 1. Root page loads cleanly with security headers.
  const home = await rawGet(port, '/');
  assert.equal(home.status, 200);
  assert.match(home.body, /id="root"/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.headers['x-frame-options'], 'DENY');

  // 2. Health check endpoint responds JSON ok.
  const health = await rawGet(port, '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });

  // 3. Traversal edge cases are blocked safely.
  const traversalPlain = await rawGet(port, '/../../etc/passwd');
  assert.equal(traversalPlain.status, 403);

  const traversalEncoded = await rawGet(port, '/%2e%2e/%2e%2e/etc/passwd');
  assert.equal(traversalEncoded.status, 403);

  // 4. Dotfile access is blocked.
  const dotfile = await rawGet(port, '/.env');
  assert.equal(dotfile.status, 403);

  // 5. Malformed percent encoding returns 400 without crashing the server.
  const malformed = await rawGet(port, '/%E0%A4%A');
  assert.equal(malformed.status, 400);

  // 6. Server remains healthy after adversarial requests.
  const healthAfter = await rawGet(port, '/healthz');
  assert.equal(healthAfter.status, 200);

  console.log('Smoke tests passed (root, /healthz, security headers, traversal, dotfile, malformed URI).');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
