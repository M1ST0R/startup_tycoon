'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(root, 'index.js'), 'utf8');

test('client resources exist inside public and are served from the public directory', () => {
  const localResources = [
    ...html.matchAll(/<(?:script\s+[^>]*src|link\s+[^>]*href)=["']([^"']+)["']/gi),
  ].map(match => match[1].split('?')[0])
    .filter(src => !/^(?:https?:)?\/\//i.test(src) && !src.startsWith('/api/'));

  assert.ok(localResources.length > 0, 'No local resources were found in index.html');
  for (const resource of localResources) {
    const relative = resource.replace(/^\//, '');
    assert.ok(
      fs.existsSync(path.join(publicDir, relative)),
      `Referenced client resource is missing from public/: ${resource}`,
    );
  }
  assert.match(
    server,
    /express\.static\(path\.join\(__dirname, ['"]public['"]\),\s*\{\s*dotfiles:\s*['"]ignore['"]\s*\}\)/,
    'Express must serve only the public directory and ignore dotfiles',
  );
});

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before becoming ready (code ${child.exitCode})`);
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The listener may not be ready yet.
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Server did not become ready within 5 seconds');
}

test('HTTP server does not expose server modules, environment files, data or package metadata', async t => {
  const port = await reservePort();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pivot-static-test-'));
  const child = spawn(process.execPath, [path.join(root, 'index.js')], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: path.join(tempDir, 'test.db'),
      NODE_ENV: 'test',
      COOKIE_SECURE: 'false',
      TRUST_PROXY: '0',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForServer(baseUrl, child).catch(error => {
    throw new Error(`${error.message}. Server stderr: ${stderr}`);
  });

  const privatePaths = [
    '/auth.js',
    '/db.js',
    '/.env',
    '/.env.example',
    '/data/',
    '/data/game.db',
    '/package.json',
    '/package-lock.json',
    '/index.js',
    '/gamestate.js',
  ];
  for (const pathname of privatePaths) {
    const response = await fetch(new URL(pathname, baseUrl));
    assert.notEqual(
      response.status,
      200,
      `Private path must not be served over HTTP: ${pathname}`,
    );
  }
});
