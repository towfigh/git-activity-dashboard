import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:4317';
const cacheName = 'git-activity-offline-v3';
const assetPaths = ['/offline.html', '/offline.css', '/favicon.svg', '/pwa.mjs'];

function worker(initialCaches = []) {
  const listeners = new Map();
  const storage = new Map(initialCaches.map(name => [name, new Map()]));
  const deleted = [];
  const precached = [];
  const fetches = [];
  const writes = [];
  let network = async () => new Response('network response');
  let claimed = 0;
  let skipped = 0;
  const keyFor = value => new URL(typeof value === 'string' ? value : value.url, origin).href;
  const caches = {
    async keys() { return [...storage.keys()]; },
    async delete(name) {
      deleted.push(name);
      return storage.delete(name);
    },
    async open(name) {
      if (!storage.has(name)) storage.set(name, new Map());
      const entries = storage.get(name);
      return {
        async addAll(paths) {
          precached.push(...paths);
          for (const path of paths) {
            entries.set(keyFor(path), new Response(`cached ${path}`));
            writes.push(keyFor(path));
          }
        },
        async match(request) { return entries.get(keyFor(request))?.clone(); },
        async put(request, response) {
          entries.set(keyFor(request), response.clone());
          writes.push(keyFor(request));
        },
      };
    },
  };
  runInNewContext(source, {
    URL, Response, caches,
    fetch: async request => {
      fetches.push(request.url);
      return network(request);
    },
    self: {
      location: { origin },
      addEventListener: (type, listener) => listeners.set(type, listener),
      skipWaiting: async () => { skipped++; },
      clients: { claim: async () => { claimed++; } },
    },
  });
  return {
    storage, deleted, precached, fetches, writes,
    get claimed() { return claimed; },
    get skipped() { return skipped; },
    setNetwork(run) { network = run; },
    async lifecycle(type) {
      const promises = [];
      listeners.get(type)({ waitUntil: promise => promises.push(promise) });
      await Promise.all(promises);
    },
    async request(path, options = {}) {
      let response;
      listeners.get('fetch')({
        request: { url: new URL(path, origin).href, method: 'GET', mode: 'cors', ...options },
        respondWith: promise => { response = promise; },
      });
      return { intercepted: response !== undefined, response: await response };
    },
  };
}

test('install precaches only offline guidance assets and allows the new worker to activate', async () => {
  const app = worker();
  await app.lifecycle('install');
  assert.deepEqual(app.precached, assetPaths);
  assert.deepEqual(app.writes, assetPaths.map(path => `${origin}${path}`));
  assert.equal(app.skipped, 1);
  assert.equal(app.storage.get(cacheName).size, assetPaths.length);
});

test('root navigation uses the network without caching the dashboard shell', async () => {
  const app = worker();
  await app.lifecycle('install');
  app.setNetwork(async () => new Response('<html>Live Git dashboard</html>'));
  const result = await app.request('/?view=activity', { mode: 'navigate' });
  assert.equal(result.intercepted, true);
  assert.equal(await result.response.text(), '<html>Live Git dashboard</html>');
  assert.deepEqual(app.fetches, [`${origin}/?view=activity`]);
  assert.deepEqual([...app.storage.get(cacheName).keys()], assetPaths.map(path => `${origin}${path}`));
  assert.equal(app.writes.length, assetPaths.length);
});

test('root navigation falls back to offline guidance only when the network fails', async () => {
  const app = worker();
  await app.lifecycle('install');
  app.setNetwork(async () => { throw new TypeError('Failed to fetch'); });
  const offline = await app.request('/', { mode: 'navigate' });
  assert.equal(offline.intercepted, true);
  assert.equal(await offline.response.text(), 'cached /offline.html');

  app.setNetwork(async () => new Response('Server error', { status: 500 }));
  const serverError = await app.request('/', { mode: 'navigate' });
  assert.equal(serverError.response.status, 500);
  assert.equal(await serverError.response.text(), 'Server error');
  assert.equal(app.writes.length, assetPaths.length);
});

test('offline assets prefer current network content and fall back to the precached copy', async () => {
  const app = worker();
  await app.lifecycle('install');
  for (const path of assetPaths) {
    app.setNetwork(async () => new Response(`fresh ${path}`));
    const online = await app.request(path);
    assert.equal(online.intercepted, true);
    assert.equal(await online.response.text(), `fresh ${path}`);

    app.setNetwork(async () => { throw new TypeError('Failed to fetch'); });
    const offline = await app.request(`${path}?version=1`);
    assert.equal(offline.intercepted, true);
    assert.equal(await offline.response.text(), `cached ${path}`);
  }
  assert.equal(app.writes.length, assetPaths.length);
});

test('API calls, dashboard assets, other origins, and non-GET requests bypass the worker', async () => {
  const app = worker();
  await app.lifecycle('install');
  const requests = [
    ['/api/activity', { method: 'POST' }],
    ['/api/activity', { mode: 'navigate' }],
    ['/api/defaults', {}],
    ['/api/openai/settings', {}],
    ['/api/instance', {}],
    ['/api/pick-folder', { method: 'POST' }],
    ['/', { method: 'POST', mode: 'navigate' }],
    ['/', {}],
    ['/offline.html', { method: 'POST' }],
    ['/offline.css', { method: 'HEAD' }],
    ['/app.mjs', {}],
    ['/styles.css', {}],
    ['/theme.js', {}],
    ['/index.html', { mode: 'navigate' }],
    ['/other-page', { mode: 'navigate' }],
    ['https://example.test/', { mode: 'navigate' }],
    ['https://example.test/offline.css', {}],
  ];
  for (const [path, options] of requests) {
    const result = await app.request(path, options);
    assert.equal(result.intercepted, false, `${options.method || 'GET'} ${path}`);
    assert.equal(result.response, undefined);
  }
  assert.deepEqual(app.fetches, []);
  assert.deepEqual(app.writes, assetPaths.map(path => `${origin}${path}`));
});

test('activation removes only obsolete caches owned by this offline worker', async () => {
  const app = worker([
    'git-activity-offline-v0', 'git-activity-offline-v2', cacheName, 'other-application-cache', 'git-activity-dashboard-data',
  ]);
  await app.lifecycle('activate');
  assert.deepEqual(app.deleted, ['git-activity-offline-v0', 'git-activity-offline-v2']);
  assert.deepEqual([...app.storage.keys()], [cacheName, 'other-application-cache', 'git-activity-dashboard-data']);
  assert.equal(app.claimed, 1);
});

test('missing offline cache fails safely without returning a cached dashboard or API response', async () => {
  const app = worker();
  app.setNetwork(async () => { throw new TypeError('Failed to fetch'); });
  const result = await app.request('/', { mode: 'navigate' });
  assert.equal(result.intercepted, true);
  assert.equal(result.response.type, 'error');
  assert.deepEqual(app.writes, []);
});
