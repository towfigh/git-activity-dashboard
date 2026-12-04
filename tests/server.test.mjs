import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';

const source = new URL('../server.mjs', import.meta.url);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'git-activity-server-'));
  const directory = join(root, 'dashboard');
  const config = join(root, 'account');
  await mkdir(directory);
  await mkdir(config);
  const workers = [];
  t.after(async () => {
    await Promise.all(workers.map(worker => worker.terminate()));
    await rm(root, { recursive: true, force: true });
  });
  await copyFile(source, join(directory, 'server.mjs'));
  await copyFile(new URL('../launcher.mjs', import.meta.url), join(directory, 'launcher.mjs'));
  await copyFile(new URL('../dashboard-server.mjs', import.meta.url), join(directory, 'dashboard-server.mjs'));
  await copyFile(new URL('../openai-key-store.mjs', import.meta.url), join(directory, 'openai-key-store.mjs'));
  await copyFile(new URL('../openai-summary.mjs', import.meta.url), join(directory, 'openai-summary.mjs'));
  await writeFile(join(directory, 'updates.mjs'), 'export function createUpdater() { return {}; }\n');
  await copyFile(new URL('../package.json', import.meta.url), join(directory, 'package.json'));
  await writeFile(join(directory, 'folder-picker.mjs'), 'export async function pickFolder() { return null; }\n');

  function launch(port = 0, ...argv) {
    const worker = new Worker(join(directory, 'server.mjs'), {
      argv,
      env: { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory,
        LOCALAPPDATA: config, XDG_CONFIG_HOME: config, HOME: config, USERPROFILE: config, GIT_ACTIVITY_PORT: String(port) },
      stdout: true, stderr: true,
    });
    const run = { worker, code: null, stdout: '', stderr: '' };
    worker.stdout.on('data', chunk => { run.stdout += chunk; });
    worker.stderr.on('data', chunk => { run.stderr += chunk; });
    run.finished = new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('exit', code => { run.code = code; resolve({ code }); });
    });
    workers.push(worker);
    return run;
  }

  return { directory, launch };
}

async function ready(run) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Server did not start: ${run.stderr}`)), 5000);
    const check = () => {
      const url = run.stdout.match(/Git activity dashboard: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if (url) finish(null, url);
    };
    const exited = () => finish(new Error(`Server exited before listening: ${run.stderr}`));
    function finish(error, url) {
      clearTimeout(timer);
      run.worker.stdout.off('data', check);
      run.worker.off('exit', exited);
      if (error) reject(error);
      else resolve(url);
    }
    run.worker.stdout.on('data', check);
    run.worker.once('exit', exited);
    check();
  });
}

async function instance(url) {
  const response = await fetch(`${url}/api/instance`);
  assert.equal(response.status, 200);
  return response.json();
}

function waitForOutput(run, marker) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`Missing server output ${marker}: ${run.stderr}`)), 5000);
    const check = () => { if (run.stdout.includes(marker)) finish(); };
    function finish(error) {
      clearTimeout(timer);
      run.worker.stdout.off('data', check);
      if (error) reject(error);
      else resolve();
    }
    run.worker.stdout.on('data', check);
    check();
  });
}

function pickFolder(url, body = {}, options = {}) {
  return fetch(`${url}/api/pick-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...options,
  });
}

const selectedRelease = { version: '2.0.0', revision: 'a'.repeat(40) };

function postDashboard(url, path, body, headers) {
  return fetch(url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url, ...headers },
    body: JSON.stringify(body),
  });
}

async function releaseFixture(t, { legacyLauncher = false } = {}) {
  const app = await fixture(t);
  if (legacyLauncher) {
    // The v1.2 launcher remains in memory after updating. It expects the worker's first message to be a restart.
    await writeFile(join(app.directory, 'server.mjs'), `
      import { Worker } from 'node:worker_threads';
      function start(port) {
        const worker = new Worker(new URL('./dashboard-server.mjs', import.meta.url), { workerData: { port, openBrowser: false } });
        worker.once('message', ({ restartPort }) => {
          if (restartPort) start(restartPort);
        });
      }
      start(0);
    `);
  }
  await writeFile(join(app.directory, 'package.json'), '{"version":"1.0.0"}');
  await writeFile(join(app.directory, 'updates.mjs'), `
    import { readFile, writeFile } from 'node:fs/promises';
    import { setTimeout as delay } from 'node:timers/promises';
    const manifest = new URL('./package.json', import.meta.url);
    const picker = new URL('./folder-picker.mjs', import.meta.url);
    export async function createUpdater() {
      const { version: currentVersion } = JSON.parse(await readFile(manifest, 'utf8'));
      const release = ${JSON.stringify(selectedRelease)};
      return {
        async check({ force }) {
          return { state: currentVersion === release.version ? 'current' : 'available', currentVersion, ...release, force };
        },
        async apply({ version, revision }) {
          if (revision !== release.revision || version !== release.version) {
            return { state: 'blocked', currentVersion, message: 'Release changed.' };
          }
          console.log('install-started');
          await delay(200);
          await writeFile(manifest, JSON.stringify({ version }));
          await writeFile(picker, 'export async function pickFolder() { return "new-version"; }');
          return { state: 'updated', version };
        }
      };
    }
  `);
  const run = app.launch();
  return { run, url: await ready(run) };
}

async function waitForActivation(url, previousInstanceId) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const response = await fetch(`${url}/api/update/ready`).catch(() => null);
    if (response?.ok) {
      const identity = await response.json();
      if (identity.instanceId !== previousInstanceId) return identity;
    }
    await delay(30);
  }
  throw new Error('Updated server did not become ready on its original port.');
}

test('update activates new code on the original port and retains the saved OpenAI key', { timeout: 20000 }, async t => {
  const { url } = await releaseFixture(t);
  const getStatus = async (suffix = '') => (await fetch(`${url}/api/update${suffix}`)).json();
  const initial = await (await fetch(`${url}/api/update/ready`)).json();
  assert.equal(initial.version, '1.0.0');
  assert.equal((await getStatus()).state, 'available');
  assert.equal((await getStatus('?refresh=1')).force, true);
  const apply = (release, headers = {}) => fetch(`${url}/api/update`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(release),
  });
  assert.equal((await apply(selectedRelease)).status, 403);
  assert.equal((await apply(selectedRelease, { Origin: url, 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await apply({ revision: 'missing version' }, { Origin: url })).status, 400);
  assert.equal((await apply({ ...selectedRelease, revision: 'b'.repeat(40) }, { Origin: url })).status, 409);
  assert.deepEqual(await (await fetch(`${url}/api/update/ready`)).json(), initial);

  const settings = '/api/openai/settings';
  const saved = { configured: true, persistent: true };
  assert.deepEqual(await (await postDashboard(url, settings, { apiKey: 'dummy-update-test' })).json(), saved);
  const result = await apply(selectedRelease, { Origin: url });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { state: 'updated', version: selectedRelease.version, previousInstanceId: initial.instanceId });
  assert.equal((await waitForActivation(url, initial.instanceId)).version, selectedRelease.version);
  assert.deepEqual(await (await fetch(url + settings)).json(), saved);
  assert.equal((await getStatus()).state, 'current');
  assert.equal((await (await pickFolder(url)).json()).path, 'new-version');
});

test('a worker activated by a v1.2 launcher can restart again on the next in-page update', { timeout: 15000 }, async t => {
  const { url } = await releaseFixture(t, { legacyLauncher: true });
  const previous = await (await fetch(url + '/api/update/ready')).json();
  const response = await fetch(url + '/api/update', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify(selectedRelease),
  });
  assert.equal(response.status, 200);
  await response.json();
  assert.equal((await waitForActivation(url, previous.instanceId)).version, selectedRelease.version);
});

test('installation completes after the requesting tab disconnects', { timeout: 15000 }, async t => {
  const { run, url } = await releaseFixture(t);
  const initial = await (await fetch(`${url}/api/update/ready`)).json();
  const controller = new AbortController();
  const post = () => fetch(`${url}/api/update`, { method: 'POST',
    headers: { Origin: url, 'Content-Type': 'application/json' },
    body: JSON.stringify(selectedRelease), signal: controller.signal });
  const pending = post().catch(error => error);
  await waitForOutput(run, 'install-started');
  assert.equal((await post()).status, 409);
  controller.abort();
  assert.equal((await pending).name, 'AbortError');
  assert.equal((await waitForActivation(url, initial.instanceId)).version, selectedRelease.version);
});

async function occupyPort(t, respond, port = 0) {
  const sockets = new Set();
  const server = createServer(respond);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    for (const socket of sockets) socket.destroy();
  }));
  return server;
}

test('activity summary and greeting helpers are served as JavaScript', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await mkdir(join(app.directory, 'public'));
  const modules = [
    ['activity-summary.mjs', ['summarizePeriod', 'summarizeProjects', 'previousPeriod', 'compareValue']],
    ['greetings.mjs', ['greetingName', 'buildGreeting']],
  ];
  for (const [file] of modules) {
    await copyFile(new URL(`../public/${file}`, import.meta.url), join(app.directory, 'public', file));
  }
  const url = await ready(app.launch());
  for (const [file, exports] of modules) {
    const response = await fetch(`${url}/${file}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/javascript(?:;|$)/);
    const content = await response.text();
    for (const name of exports) {
      assert.ok(content.includes(`export function ${name}(`), `Missing ${name} helper`);
    }
  }
});

const pwaAssets = [
  ['manifest.webmanifest', 'application/manifest+json'],
  ['theme.js', 'text/javascript'],
  ['pwa.mjs', 'text/javascript'],
  ['sw.js', 'text/javascript'],
  ['offline.html', 'text/html'],
  ['offline.css', 'text/css'],
  ['icons/icon-192.png', 'image/png', 192],
  ['icons/icon-512.png', 'image/png', 512],
  ['icons/maskable-512.png', 'image/png', 512],
  ['icons/apple-touch-icon.png', 'image/png', 180],
];

async function copyPwaAssets(directory) {
  await mkdir(join(directory, 'public', 'icons'), { recursive: true });
  await Promise.all(pwaAssets.map(([file]) => copyFile(
    new URL(`../public/${file}`, import.meta.url), join(directory, 'public', file),
  )));
}

test('PWA assets serve the real manifest, service worker, offline page and correctly sized icons',
  { timeout: 10000 }, async t => {
    const app = await fixture(t);
    await copyPwaAssets(app.directory);
    const url = await ready(app.launch());
    const served = new Map();
    for (const [file, type, size] of pwaAssets) {
      const response = await fetch(`${url}/${file}`);
      assert.equal(response.status, 200, file);
      assert.equal(response.headers.get('content-type').split(';')[0], type, file);
      assert.equal(response.headers.get('cache-control'), 'no-store', file);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', file);
      assert.equal(response.headers.get('content-security-policy'),
        "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'", file);
      const content = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(content, await readFile(new URL(`../public/${file}`, import.meta.url)), file);
      served.set(`/${file}`, content);
      if (size) {
        assert.deepEqual(content.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), file);
        assert.equal(content.toString('ascii', 12, 16), 'IHDR', file);
        assert.equal(content.readUInt32BE(16), size, `${file} width`);
        assert.equal(content.readUInt32BE(20), size, `${file} height`);
      }
    }
    const manifest = JSON.parse(served.get('/manifest.webmanifest').toString('utf8'));
    assert.ok(typeof manifest.name === 'string' && manifest.name.trim());
    assert.ok(typeof manifest.short_name === 'string' && manifest.short_name.trim());
    assert.ok(typeof manifest.start_url === 'string' && manifest.start_url);
    assert.ok(typeof manifest.scope === 'string' && manifest.scope);
    assert.equal(new URL(manifest.start_url, url).origin, url);
    assert.equal(new URL(manifest.scope, url).href, `${url}/`);
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.launch_handler.client_mode, 'focus-existing');
    assert.ok(Array.isArray(manifest.icons));
    assert.ok(manifest.icons.some(icon => icon.sizes === '192x192' && icon.purpose !== 'maskable'));
    assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose !== 'maskable'));
    assert.ok(manifest.icons.some(icon => icon.sizes === '512x512' && icon.purpose?.split(/\s+/).includes('maskable')));
    for (const icon of manifest.icons) {
      const location = new URL(icon.src, url);
      assert.equal(location.origin, url);
      assert.equal(icon.type, 'image/png');
      const content = served.get(location.pathname);
      assert.ok(content, `Manifest icon is not served: ${icon.src}`);
      assert.equal(icon.sizes, `${content.readUInt32BE(16)}x${content.readUInt32BE(20)}`);
    }
  });

test('PWA routes retain local host/origin restrictions and the static asset whitelist',
  { timeout: 10000 }, async t => {
    const app = await fixture(t);
    await copyPwaAssets(app.directory);
    await writeFile(join(app.directory, 'public', 'icons', 'not-exposed.png'), 'private fixture');
    const url = await ready(app.launch());
    for (const path of ['/manifest.webmanifest', '/sw.js']) {
      const allowed = await fetch(`${url}${path}`, { headers: { Origin: url } });
      assert.equal(allowed.status, 200);
      await allowed.arrayBuffer();
      const hostile = await fetch(`${url}${path}`, { headers: { Origin: 'https://example.test' } });
      assert.equal(hostile.status, 403);
      await hostile.arrayBuffer();
      const foreignHost = await new Promise((resolve, reject) => {
        const req = request(`${url}${path}`, { headers: { Host: 'example.test' } }, response => {
          response.resume();
          response.once('end', () => resolve(response.statusCode));
        });
        req.once('error', reject);
        req.end();
      });
      assert.equal(foreignHost, 403);
      const post = await fetch(`${url}${path}`, { method: 'POST' });
      assert.equal(post.status, 404);
      await post.arrayBuffer();
    }
    for (const path of ['/icons/not-exposed.png', '/server.mjs', '/dashboard.local.json']) {
      const response = await fetch(`${url}${path}`);
      assert.equal(response.status, 404, path);
      await response.arrayBuffer();
    }
  });

test('starting the same dashboard twice reuses the existing instance', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const first = app.launch();
  const url = await ready(first);
  const identity = { app: 'git-activity-dashboard', directory: resolve(app.directory) };
  assert.deepEqual(await instance(url), identity);

  const second = app.launch(new URL(url).port);
  assert.deepEqual(await second.finished, { code: 0 });
  assert.match(second.stdout, /already running/);
  assert.equal(second.stderr, '');
  assert.equal(first.code, null);
  assert.deepEqual(await instance(url), identity);
});

test('a different dashboard folder cannot reuse or stop an existing instance', { timeout: 10000 }, async t => {
  const firstApp = await fixture(t);
  const secondApp = await fixture(t);
  const first = firstApp.launch();
  const url = await ready(first);
  const second = secondApp.launch(new URL(url).port, '--on-busy=stop');

  assert.equal((await second.finished).code, 1);
  assert.match(second.stderr, /Port \d+ is in use/);
  assert.doesNotMatch(second.stdout, /already running/);
  assert.equal(first.code, null);
  assert.equal((await instance(url)).directory, firstApp.directory);
});

test('the launcher can start another dashboard on a free port while keeping the original', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const original = await ready(app.launch());
  const next = await ready(app.launch(new URL(original).port, '--on-busy=new'));
  assert.notEqual(next, original);
  assert.deepEqual(await instance(original), await instance(next));
});

test('repeat launches reuse the verified alternate port and ignore a recycled listener after stopping', { timeout: 30000 }, async t => {
  const app = await fixture(t);
  const methods = [];
  const other = await occupyPort(t, (request, response) => {
    methods.push(request.method);
    response.end('existing service');
  });
  const preferred = other.address().port;
  const first = app.launch(preferred, '--on-busy=ask');
  const next = await ready(first);
  const alternate = Number(new URL(next).port);
  assert.notEqual(alternate, preferred);
  const repeat = app.launch(preferred, '--on-busy=ask');
  assert.equal((await repeat.finished).code, 0);
  assert.ok(repeat.stdout.includes('already running: ' + next));
  const restarted = app.launch(preferred, '--on-busy=restart');
  assert.equal(await ready(restarted), next);
  assert.equal((await first.finished).code, 0);
  assert.equal((await app.launch(preferred, '--on-busy=stop').finished).code, 0);
  assert.equal((await restarted.finished).code, 0);

  const recycledMethods = [];
  await occupyPort(t, (request, response) => {
    recycledMethods.push(request.method);
    response.setHeader('X-Dashboard-Instance', 'different-instance');
    response.end(JSON.stringify({ app: 'git-activity-dashboard', directory: app.directory }));
  }, alternate);
  const fresh = await ready(app.launch(preferred, '--on-busy=ask'));
  assert.notEqual(fresh, next);
  assert.equal((await instance(fresh)).directory, app.directory);
  assert.deepEqual(recycledMethods, ['GET']);
  assert.deepEqual(methods, Array(5).fill('GET'));
});

test('restart and stop act on the selected dashboard instance and use the same port', { timeout: 15000 }, async t => {
  const app = await fixture(t);
  const first = app.launch();
  const url = await ready(first);
  const port = new URL(url).port;
  const identity = () => fetch(url + '/api/update/ready').then(response => response.json());
  const oldId = (await identity()).instanceId;
  const restart = app.launch(port, '--on-busy=restart');
  assert.equal(await ready(restart), url);
  assert.deepEqual(await first.finished, { code: 0 });
  const newId = (await identity()).instanceId;
  assert.notEqual(oldId, newId);
  for (const headers of [{}, { 'X-Dashboard-Instance': oldId }, { Origin: url, 'X-Dashboard-Instance': newId }]) {
    const response = await fetch(url + '/api/instance/stop', { method: 'POST', headers });
    assert.equal(response.status, 403);
    await response.json();
  }
  assert.equal((await identity()).instanceId, newId);
  assert.deepEqual(await app.launch(port, '--on-busy=stop').finished, { code: 0 });
  assert.deepEqual(await restart.finished, { code: 0 });
});

test('older dashboards can be reopened and are never sent a shutdown request', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const requests = [];
  const old = await occupyPort(t, (request, response) => {
    requests.push([request.method, request.url]);
    response.end(JSON.stringify({ app: 'git-activity-dashboard', directory: app.directory }));
  });
  const port = old.address().port;
  assert.equal((await app.launch(port, '--on-busy=open').finished).code, 0);
  assert.equal((await app.launch(port, '--on-busy=restart').finished).code, 1);
  assert.deepEqual(requests, [['GET', '/api/instance'], ['GET', '/api/instance']]);
});

for (const [name, body] of [
  ['another application', JSON.stringify({ app: 'another-app', directory: 'unrelated' })],
  ['malformed identity JSON', '{not json'],
  ['an incomplete identity', JSON.stringify({ app: 'git-activity-dashboard' })],
]) {
  test(`an occupied port with ${name} is left running`, { timeout: 10000 }, async t => {
    const app = await fixture(t);
    const server = await occupyPort(t, (_request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(body);
    });
    const port = server.address().port;
    const run = app.launch(port);

    assert.equal((await run.finished).code, 1);
    assert.match(run.stderr, /Port \d+ is in use/);
    assert.doesNotMatch(run.stdout, /already running/);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), body);
  });
}

test('an unresponsive port probe times out without stopping its listener', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const server = await occupyPort(t, (req, response) => {
    if (req.url === '/alive') response.end('still running');
  });
  const port = server.address().port;
  const run = app.launch(port);

  assert.equal((await run.finished).code, 1);
  assert.match(run.stderr, /Port \d+ is in use/);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/alive`)).text(), 'still running');
});

test('activity loads an updated Git reader without restarting the server', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const reader = updated => writeFile(join(app.directory, 'git-history.mjs'), `
    export async function readRepository(root) {
      return { root, name: 'fixture', branch: 'main', days: [{
        date: '2026-11-24', added: 1, deleted: 0, files: 1, commits: 1,
        fileChanges: { added: 0, deleted: 0, updated: ${updated} }
      }] };
    }
  `);
  await reader(1);
  const run = app.launch();
  const url = await ready(run);
  const readActivity = async () => {
    const response = await fetch(`${url}/api/activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repositories: ['fixture'], timeZone: 'UTC' }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.deepEqual(data.errors, []);
    return data.repositories[0].days[0].fileChanges;
  };

  assert.deepEqual(await readActivity(), { added: 0, deleted: 0, updated: 1 });
  await reader(2);
  assert.deepEqual(await readActivity(), { added: 0, deleted: 0, updated: 2 });
  assert.equal(run.code, null);
  assert.equal((await instance(url)).directory, app.directory);
});

test('instance discovery retains local host and origin restrictions', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  const run = app.launch();
  const url = await ready(run);
  assert.equal((await fetch(`${url}/api/instance`, { headers: { Origin: url } })).status, 200);
  assert.equal((await fetch(`${url}/api/instance`, { headers: { Origin: 'https://example.test' } })).status, 403);
  const status = await new Promise((resolve, reject) => {
    const req = request(`${url}/api/instance`, { headers: { Host: 'example.test' } }, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    req.once('error', reject);
    req.end();
  });
  assert.equal(status, 403);
});

test('saved OpenAI settings survive relaunch, respect edits from other ports and use selected Git history', async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'git-history.mjs'), `
    export async function readRepository(root) { return { root }; }
    export async function readSummaryCommits({ repositories, email, dateFormatter, from, through }) {
      if (repositories.join(',') !== 'sample-repo' || email !== 'user@example.test' ||
          dateFormatter.resolvedOptions().timeZone !== 'America/Toronto' || through !== '2026-02-28') {
        throw new Error('unexpected filters');
      }
      return { commits: from === through ? [] : ['Add timeline'], truncated: false };
    }
  `);
  await writeFile(join(app.directory, 'openai-summary.mjs'), `
    export async function summarizeCommits(key, commits) {
      if (key !== 'replacement' || JSON.stringify(commits) !== '["Add timeline"]') throw new Error('unexpected input');
      return 'Added the timeline.';
    }
  `);
  const first = app.launch();
  let url = await ready(first);
  const settings = '/api/openai/settings';
  const summary = '/api/feature-summary';
  const post = (path, body, headers) => postDashboard(url, path, body, headers);
  const readSettings = async () => {
    const response = await fetch(url + settings);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  };
  const filters = { repositories: ['sample-repo'], email: 'user@example.test', timeZone: 'America/Toronto',
    from: '2026-02-01', through: '2026-02-28' };
  const saved = { configured: true, persistent: true };
  const cleared = { configured: false, persistent: true };
  assert.deepEqual(await readSettings(), cleared);
  assert.equal((await post(summary, filters)).status, 409);
  for (const path of [settings, summary]) {
    assert.equal((await post(path, {}, { Origin: 'null' })).status, 403);
    assert.equal((await post(path, {}, { Origin: '' })).status, 403);
    assert.equal((await post(path, {}, { 'Content-Type': 'text/plain' })).status, 415);
  }
  const malformed = await fetch(url + settings, {
    method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json' },
    body: '{"apiKey": private-malformed-input}',
  });
  assert.equal(malformed.status, 400);
  assert.doesNotMatch(await malformed.text(), /private-malformed-input/);
  assert.deepEqual(await (await post(settings, { apiKey: 'original' })).json(), saved);
  await first.worker.terminate();
  url = await ready(app.launch());
  assert.deepEqual(await readSettings(), saved);
  const secondPort = await ready(app.launch());
  assert.deepEqual(await (await postDashboard(secondPort, settings, { apiKey: 'replacement' })).json(), saved);
  assert.equal((await post(summary, filters)).status, 400);
  assert.equal((await post('/api/activity', filters)).status, 200);
  assert.equal((await post(summary, { ...filters, from: '2026-02-30' })).status, 400);
  assert.equal((await post(summary, { ...filters, from: '2026-03-01' })).status, 400);
  assert.deepEqual(await (await post(summary, filters)).json(), {
    summary: 'Added the timeline.', commitCount: 1, truncated: false,
  });
  assert.deepEqual(await (await post(summary, { ...filters, from: filters.through })).json(), {
    summary: '', commitCount: 0, truncated: false,
  });
  assert.deepEqual(await (await postDashboard(secondPort, settings, { apiKey: '' })).json(), cleared);
  assert.deepEqual(await readSettings(), cleared);
  assert.equal((await post(summary, filters)).status, 409);
});

test('key storage failures keep the last saved setting and withhold private error details', async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'openai-key-store.mjs'), `
    let configured = true;
    export function createOpenAiKeyStore() {
      return {
        async has() { return configured; },
        async read() { throw new Error('private-read-error'); },
        async write(key) {
          if (key) throw new Error('private-write-error: ' + key);
          configured = false;
        }
      };
    }
  `);
  await writeFile(join(app.directory, 'git-history.mjs'), `
    export async function readRepository(root) { return { root }; }
    export async function readSummaryCommits() { return { commits: ['Test change'], truncated: false }; }
  `);
  const url = await ready(app.launch());
  const settings = '/api/openai/settings';
  const filters = { repositories: ['sample-repo'], from: '2026-02-01', through: '2026-02-28' };
  const failedSave = await postDashboard(url, settings, { apiKey: 'dummy-sensitive-input' });
  assert.equal(failedSave.status, 500);
  assert.doesNotMatch(await failedSave.text(), /dummy-sensitive-input|private-write-error/);
  assert.deepEqual(await (await fetch(url + settings)).json(), { configured: true, persistent: true });
  assert.equal((await postDashboard(url, '/api/activity', filters)).status, 200);
  const failedRead = await postDashboard(url, '/api/feature-summary', filters);
  assert.equal(failedRead.status, 500);
  assert.doesNotMatch(await failedRead.text(), /private-read-error/);
  assert.deepEqual(await (await postDashboard(url, settings, { apiKey: '' })).json(), { configured: false, persistent: true });
});

test('folder picker accepts an initial folder and returns the selected path', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    export async function pickFolder({ initialPath, signal }) {
      if (!(signal instanceof AbortSignal)) throw new Error('Missing cancellation signal');
      return initialPath + '/chosen folder';
    }
  `);
  const url = await ready(app.launch());
  const initialPath = 'C:/Projects/répertoire with spaces';
  const response = await pickFolder(url, { initialPath });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: `${initialPath}/chosen folder`, canceled: false });
});

test('folder picker permits an omitted initial path and returns explicit cancellation', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    export async function pickFolder({ initialPath }) {
      if (initialPath !== '') throw new Error('Expected an empty initial path');
      return null;
    }
  `);
  const url = await ready(app.launch());
  const response = await pickFolder(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: null, canceled: true });
});

test('folder picker rejects malformed requests before opening a dialog', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    let calls = 0;
    export async function pickFolder() { return 'selected-' + (++calls); }
  `);
  const url = await ready(app.launch());
  const cases = [
    ['missing content type', {}, { headers: {} }, 415],
    ['wrong content type', {}, { headers: { 'Content-Type': 'text/plain' } }, 415],
    ['invalid JSON', {}, { body: '{not json' }, 400],
    ['null body', null, {}, 400],
    ['array body', [], {}, 400],
    ['string body', 'folder', {}, 400],
    ['numeric path', { initialPath: 123 }, {}, 400],
    ['null path', { initialPath: null }, {}, 400],
    ['NUL in path', { initialPath: 'folder\0name' }, {}, 400],
    ['oversized path', { initialPath: 'x'.repeat(32769) }, {}, 400],
  ];
  for (const [name, body, options, expected] of cases) {
    const response = await pickFolder(url, body, options);
    assert.equal(response.status, expected, name);
    assert.equal(typeof (await response.json()).error, 'string', name);
  }
  const response = await pickFolder(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: 'selected-1', canceled: false });
});

test('folder picker rejects hostile host and origin without invoking its helper', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    let calls = 0;
    export async function pickFolder() { return 'selected-' + (++calls); }
  `);
  const url = await ready(app.launch());
  const hostileOrigin = await pickFolder(url, {}, {
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.test' },
  });
  assert.equal(hostileOrigin.status, 403);
  await hostileOrigin.arrayBuffer();
  // Fetch controls Host itself; use the HTTP client to send an actual foreign Host header.
  const hostileHostStatus = await new Promise((resolve, reject) => {
    const req = request(`${url}/api/pick-folder`, {
      method: 'POST',
      headers: { Host: 'example.test', 'Content-Type': 'application/json' },
    }, response => {
      response.resume();
      response.once('end', () => resolve(response.statusCode));
    });
    req.once('error', reject);
    req.end('{}');
  });
  assert.equal(hostileHostStatus, 403);
  const response = await pickFolder(url, {}, { headers: { 'Content-Type': 'application/json', Origin: url } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: 'selected-1', canceled: false });
});

test('folder picker allows only one dialog and abort releases it for the next request', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    export async function pickFolder({ initialPath, signal }) {
      if (initialPath !== 'wait') return 'next-selection';
      signal.throwIfAborted();
      console.log('picker-open');
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          console.log('picker-aborted');
          reject(new Error('Picker canceled'));
        }, { once: true });
      });
    }
  `);
  const run = app.launch();
  const url = await ready(run);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const pending = pickFolder(url, { initialPath: 'wait' }, { signal: controller.signal }).catch(error => error);
  await waitForOutput(run, 'picker-open');
  const busy = await pickFolder(url);
  assert.equal(busy.status, 409);
  assert.equal(typeof (await busy.json()).error, 'string');

  controller.abort();
  assert.equal((await pending).name, 'AbortError');
  await waitForOutput(run, 'picker-aborted');
  const next = await pickFolder(url);
  assert.equal(next.status, 200);
  assert.deepEqual(await next.json(), { path: 'next-selection', canceled: false });
});

test('folder picker helper errors release the dialog lock', { timeout: 10000 }, async t => {
  const app = await fixture(t);
  await writeFile(join(app.directory, 'folder-picker.mjs'), `
    let calls = 0;
    export async function pickFolder() {
      if (++calls === 1) throw new Error('Picker failed');
      return 'selected-after-error';
    }
  `);
  const url = await ready(app.launch());
  const failed = await pickFolder(url);
  assert.equal(failed.status, 400);
  assert.equal(typeof (await failed.json()).error, 'string');
  const next = await pickFolder(url);
  assert.equal(next.status, 200);
  assert.deepEqual(await next.json(), { path: 'selected-after-error', canceled: false });
});
