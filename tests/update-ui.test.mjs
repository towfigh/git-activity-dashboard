import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../public/updates.mjs', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const current = { state: 'current', currentVersion: '1.0.0' };
const available = { state: 'available', currentVersion: '1.0.0', version: '1.1.0', revision: 'a'.repeat(40) };
const updated = { state: 'updated', version: '1.1.0', previousInstanceId: 'old' };
const running = { instanceId: 'new', version: '1.1.0' };

function target(properties = {}) {
  const listeners = new Map();
  return {
    ...properties,
    addEventListener(type, listener, options) {
      const list = listeners.get(type) || [];
      list.push({ listener, once: options?.once });
      listeners.set(type, list);
    },
    async dispatch(type) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter(entry => !entry.once));
      for (const entry of list) await entry.listener();
    },
  };
}

async function page(respond) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) {
      const tag = html.match(new RegExp('<[^>]+\\bid="' + id + '"[^>]*>'))?.[0];
      assert.ok(tag, 'Page must contain ' + id);
      elements.set(id, target({ hidden: /\bhidden\b/.test(tag), textContent: '', disabled: false }));
    }
    return elements.get(id);
  };
  const calls = [];
  let time = 10000000000;
  let interval;
  let reloads = 0;
  const window = target({
    location: { reload() { reloads++; } },
    setTimeout(fn) { queueMicrotask(fn); },
    setInterval(fn) { interval = fn; },
  });
  const document = target({ getElementById: el, hidden: false });
  const fetch = async (path, options) => {
    calls.push([path, options]);
    const { body, ok = true } = await respond(path, options);
    return { ok, json: async () => body };
  };
  vm.runInNewContext(source, { document, window, fetch, AbortSignal, Date: { now: () => time } });
  await new Promise(resolve => setImmediate(resolve));
  return { el, calls, document, window, interval, advance: ms => { time += ms; }, reloads: () => reloads };
}

test('checks automatically, offers the advertised version, and refreshes only when due or requested', async () => {
  let body = current;
  const p = await page(() => ({ body }));
  assert.ok(p.el('apply-update').hidden);
  assert.match(p.el('installed-version').textContent, /1\.0\.0/);
  assert.equal(p.calls[0][0], '/api/update');
  await p.document.dispatch('visibilitychange');
  assert.equal(p.calls.length, 1);
  body = available;
  p.advance(31 * 60 * 1000);
  p.document.hidden = true;
  await p.interval();
  assert.equal(p.calls.length, 1);
  p.document.hidden = false;
  await p.document.dispatch('visibilitychange');
  assert.equal(p.el('apply-update').hidden, false);
  assert.equal(p.el('apply-update').textContent, 'Update to 1.1.0');
  assert.equal(p.calls.some(([, opts]) => opts.method === 'POST'), false);
  body = { state: 'unmanaged', currentVersion: '1.0.0' };
  await p.el('check-update').dispatch('click');
  assert.equal(p.calls.at(-1)[0], '/api/update?refresh=1');
  assert.ok(p.el('apply-update').hidden);
  assert.match(p.el('release-status').textContent, /clone/i);
  assert.equal(p.el('release-setup-link').hidden, false);
  body = current;
  await p.el('check-update').dispatch('click');
  assert.equal(p.el('release-setup-link').hidden, true);
});

test('pins the selected release and waits for the right process and version before reloading', async () => {
  const probes = [
    { instanceId: 'old', version: '1.1.0' }, { instanceId: 'new', version: '1.0.0' }, running,
  ];
  const p = await page((path, opts) => {
    if (path.endsWith('/ready')) return { body: probes.shift() };
    if (opts.method === 'POST') return { body: updated };
    return { body: available };
  });
  p.el('settings-dialog').open = true;
  await Promise.all([p.el('apply-update').dispatch('click'), p.el('apply-update').dispatch('click')]);
  const posts = p.calls.filter(([, opts]) => opts.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0][1].body), { version: available.version, revision: available.revision });
  assert.equal(posts[0][1].headers['Content-Type'], 'application/json');
  assert.equal(probes.length, 0);
  assert.ok(p.el('apply-update').hidden);
  assert.match(p.el('release-status').textContent, /save or cancel/i);
  assert.equal(p.reloads(), 0);
  await p.el('settings-dialog').dispatch('close');
  await p.el('settings-dialog').dispatch('close');
  assert.equal(p.reloads(), 1);
});

test('an unreachable restart offers a retry that checks readiness without reapplying the update', async () => {
  let started = false;
  const p = await page((path, opts) => {
    if (path.endsWith('/ready') && !started) throw new Error('server stopped');
    if (path.endsWith('/ready')) return { body: running };
    return { body: opts.method === 'POST' ? updated : available };
  });
  await p.el('apply-update').dispatch('click');
  assert.equal(p.el('retry-restart').hidden, false);
  assert.equal(p.reloads(), 0);
  started = true;
  await p.el('retry-restart').dispatch('click');
  assert.equal(p.reloads(), 1);
  assert.equal(p.calls.filter(([, opts]) => opts.method === 'POST').length, 1);
});

test('offline checks stay quiet and a declined installation shows the server message', async () => {
  let online = false;
  const p = await page((path, opts) => {
    if (!online) throw new Error('offline');
    if (opts.method === 'POST') return { ok: false, body: { state: 'blocked', message: 'Save your local changes first.' } };
    return { body: available };
  });
  assert.ok(p.el('apply-update').hidden);
  assert.ok(p.el('update-feedback').hidden);
  online = true;
  await p.el('check-update').dispatch('click');
  await p.el('apply-update').dispatch('click');
  assert.equal(p.el('update-feedback').hidden, false);
  assert.match(p.el('update-message').textContent, /local changes/);
  assert.ok(p.el('apply-update').hidden);
  assert.equal(p.el('check-update').disabled, false);
});
