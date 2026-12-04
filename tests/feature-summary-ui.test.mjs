import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openDashboard } from './helpers/dashboard.mjs';

const repository = { root: '/sample', name: 'sample', branch: 'main', days: [] };
const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = (data, ok = true) => ({ ok, json: async () => data });
const click = element => element.dispatchEvent(new Event('click'));

const settingsKey = 'git-activity-dashboard-settings';
const submit = el => el('settings-form').dispatchEvent(new Event('submit', { cancelable: true }));
const typeKey = (el, value) => {
  el('openai-key').value = value;
  el('openai-key').dispatchEvent(new Event('input'));
};

async function openSettings(el) {
  click(el('open-settings'));
  await settle();
  assert.equal(el('settings-dialog').open, true);
}

test('the API key field belongs to the settings form and precedes its only save action', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const form = html.match(/<form[^>]*id="settings-form"[^>]*>(.*?)<\/form>/s)[1];
  assert.match(form, /<input[^>]*id="openai-key"/);
  assert.doesNotMatch(form, /<form\b|<input[^>]*id="openai-key"[^>]*\brequired\b/);
  assert.ok(html.indexOf('id="save-settings"') > html.indexOf('id="openai-key"'));
  assert.doesNotMatch(html, /id="(?:save-openai-key|openai-key-form)"/);
});

test('one save applies preferences and key, and leaving the field blank keeps the key', async t => {
  const writes = [];
  const requestedPaths = new Set();
  let configured = false;
  const { el, storage } = await openDashboard(t, [repository], { apiFetch(path, options) {
    requestedPaths.add(path);
    assert.equal(path, '/api/openai/settings');
    if (options.body) {
      const { apiKey } = JSON.parse(options.body);
      writes.push(apiKey);
      configured = Boolean(apiKey);
    }
    return reply({ configured, persistent: true });
  } });
  await openSettings(el);
  assert.equal(el('configure-feature-summary').hidden, false);
  assert.match(el('openai-key-storage').textContent, /through dashboard updates and restarts/);
  el('repository-path').value = '/second';
  el('default-range').value = 'today';
  el('display-name').value = 'Avery';
  typeKey(el, 'mock-test-key');
  assert.deepEqual(writes, []);
  submit(el);
  await settle();
  assert.equal(el('settings-dialog').open, false);
  assert.equal(el('openai-key').value, '');
  assert.deepEqual(writes, ['mock-test-key']);
  assert.deepEqual(JSON.parse(storage.get(settingsKey)), {
    folders: ['/sample', '/second'], email: '', displayName: 'Avery', defaultRange: 'today', changeScope: 'committed',
  });
  assert.deepEqual([...storage.keys()], [settingsKey]);
  assert.equal(el('generate-feature-summary').disabled, false);

  await openSettings(el);
  assert.equal(el('openai-key').value, '');
  el('display-name').value = 'Jordan';
  submit(el);
  await settle();
  assert.deepEqual(writes, ['mock-test-key']);
  assert.equal(JSON.parse(storage.get(settingsKey)).displayName, 'Jordan');
  assert.equal(el('generate-feature-summary').disabled, false);
  assert.deepEqual([...requestedPaths], ['/api/openai/settings']);
});

test('cancel and undo discard key edits, while an explicit removal is retryable on Save settings', async t => {
  let configured = true;
  const writes = [];
  const { el } = await openDashboard(t, [repository], { apiFetch(path, options) {
    assert.equal(path, '/api/openai/settings');
    if (options.body) {
      const { apiKey } = JSON.parse(options.body);
      writes.push(apiKey);
      if (writes.length === 1) throw new TypeError('Network error');
      configured = Boolean(apiKey);
    }
    return reply({ configured, persistent: true });
  } });
  await openSettings(el);
  typeKey(el, 'replacement-to-discard');
  click(el('cancel-settings'));
  assert.equal(el('openai-key').value, '');
  await openSettings(el);
  const remove = el('remove-openai-key');
  click(remove);
  assert.match(remove.textContent, /undo/i);
  click(el('cancel-settings'));
  await openSettings(el);
  assert.doesNotMatch(remove.textContent, /undo/i);
  click(remove);
  click(remove);
  submit(el);
  await settle();
  assert.equal(el('settings-dialog').open, false);
  assert.deepEqual(writes, []);

  await openSettings(el);
  click(remove);
  assert.deepEqual(writes, []);
  submit(el);
  await settle();
  assert.equal(el('settings-dialog').open, true);
  assert.equal(el('configure-feature-summary').hidden, true);
  assert.match(el('openai-key-status').textContent, /try again/i);
  submit(el);
  await settle();
  assert.deepEqual(writes, ['', '']);
  assert.equal(el('settings-dialog').open, false);
  assert.equal(el('remove-openai-key').hidden, true);
  assert.equal(el('generate-feature-summary').disabled, true);
});

test('a replacement supersedes staged removal and a failed save can be retried without duplicate writes', async t => {
  const writes = [];
  let finish;
  const { el, storage } = await openDashboard(t, [repository], { apiFetch(path, options) {
    assert.equal(path, '/api/openai/settings');
    if (!options.body) return reply({ configured: true, persistent: true });
    writes.push(JSON.parse(options.body).apiKey);
    return new Promise(resolve => { finish = resolve; });
  } });
  await openSettings(el);
  const originalSettings = storage.get(settingsKey);
  click(el('remove-openai-key'));
  typeKey(el, 'mock-replacement-key');
  assert.doesNotMatch(el('remove-openai-key').textContent, /undo/i);
  el('display-name').value = 'Casey';
  submit(el);
  submit(el);
  el('settings-dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
  await settle();
  assert.deepEqual(writes, ['mock-replacement-key']);
  assert.equal(el('settings-dialog').open, true);
  finish(reply({ error: 'Could not save the API key on this computer.' }, false));
  await settle();
  assert.equal(el('settings-dialog').open, true);
  assert.equal(storage.get(settingsKey), originalSettings);
  assert.equal(el('openai-key').value, 'mock-replacement-key');
  assert.match(el('openai-key-status').textContent, /Could not save/);
  submit(el);
  await settle();
  finish(reply({ configured: true, persistent: true }));
  await settle();
  assert.deepEqual(writes, ['mock-replacement-key', 'mock-replacement-key']);
  assert.equal(el('settings-dialog').open, false);
  assert.equal(el('openai-key').value, '');
  assert.equal(JSON.parse(storage.get(settingsKey)).displayName, 'Casey');
  assert.doesNotMatch(storage.get(settingsKey), /mock-replacement-key/);
});

test('an older server marks its key as session-only and explains the one-time restart', async t => {
  const { el } = await openDashboard(t, [repository], { apiFetch(path, options) {
    assert.equal(path, '/api/openai/settings');
    return reply({ configured: !options.body });
  } });
  await openSettings(el);
  assert.match(el('openai-key-storage').textContent, /Restart the dashboard server, then save your key/);
  assert.match(el('openai-key-status').textContent, /this server session only/);
  assert.equal(el('generate-feature-summary').disabled, false);
  click(el('remove-openai-key'));
  submit(el);
  await settle();
  assert.equal(el('openai-key-status').textContent, 'No API key saved.');
  assert.match(el('openai-key-storage').textContent, /Restart the dashboard server, then save your key/);
});

test('a late status refresh cannot restore a key after removal is saved', async t => {
  let reads = 0;
  let finishRefresh;
  const { el } = await openDashboard(t, [repository], { apiFetch(path, options) {
    assert.equal(path, '/api/openai/settings');
    if (options.body) {
      assert.deepEqual(JSON.parse(options.body), { apiKey: '' });
      return reply({ configured: false, persistent: true });
    }
    if (++reads === 1) return reply({ configured: true, persistent: true });
    return new Promise(resolve => { finishRefresh = resolve; });
  } });
  await openSettings(el);
  click(el('remove-openai-key'));
  submit(el);
  await settle();
  finishRefresh(reply({ configured: true, persistent: true }));
  await settle();
  assert.equal(el('remove-openai-key').hidden, true);
  assert.equal(el('generate-feature-summary').disabled, true);
});

test('generating uses the selected filters and displays only the current result', async t => {
  const requests = [];
  const email = 'developer@example.test';
  const { el } = await openDashboard(t, [repository], { email, apiFetch(path, options) {
    if (path === '/api/openai/settings') return reply({ configured: true, persistent: true });
    assert.equal(path, '/api/feature-summary');
    return new Promise(resolve => requests.push({ options, resolve }));
  } });
  assert.equal(requests.length, 0);
  const generate = el('generate-feature-summary');
  click(generate);
  click(generate);
  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    repositories: [repository.root], email, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    from: el('from-date').value, through: el('through-date').value,
  });
  el('from-date').value = el('through-date').value;
  el('from-date').dispatchEvent(new Event('change'));
  assert.equal(requests[0].options.signal.aborted, true);
  click(generate);
  requests[1].resolve(reply({ summary: 'Implemented <filters>.', commitCount: 2, truncated: true }));
  requests[0].resolve(reply({ summary: 'Old filters', commitCount: 1, truncated: false }));
  await settle();
  assert.equal(el('feature-summary-result').textContent, 'Implemented <filters>.');
  assert.match(el('feature-summary-status').textContent, /sample of 2 commits/);
  el('repository-select-all').checked = false;
  el('repository-select-all').dispatchEvent(new Event('change'));
  assert.equal(el('feature-summary-result').hidden, true);
  assert.equal(generate.disabled, true);
  assert.match(el('feature-summary-status').textContent, /Select a repository/);
  el('change-scope').value = 'uncommitted';
  el('change-scope').dispatchEvent(new Event('change'));
  assert.equal(el('feature-summary').hidden, true);
});

test('empty matching history and API errors allow a fresh attempt', async t => {
  const responses = [reply({ summary: '', commitCount: 0, truncated: false }), reply({ error: 'Check API billing.' }, false)];
  const { el } = await openDashboard(t, [repository], { apiFetch: path =>
    path === '/api/openai/settings' ? reply({ configured: true, persistent: true }) : responses.shift() });
  click(el('generate-feature-summary'));
  await settle();
  assert.equal(el('feature-summary-status').textContent, 'No commits match these filters.');
  click(el('generate-feature-summary'));
  await settle();
  assert.equal(el('feature-summary-status').textContent, 'Check API billing.');
  assert.equal(el('feature-summary-result').hidden, true);
  assert.equal(el('generate-feature-summary').disabled, false);
});
