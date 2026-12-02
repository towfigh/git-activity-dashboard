import assert from 'node:assert/strict';
import test from 'node:test';
import { openDashboard } from './helpers/dashboard.mjs';

const repository = { root: '/sample', name: 'sample', branch: 'main', days: [] };
const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = (data, ok = true) => ({ ok, json: async () => data });
const click = element => element.dispatchEvent(new Event('click'));

test('a key is saved and removed separately from dashboard preferences, without generating a summary', async t => {
  const changes = [];
  const { el } = await openDashboard(t, [repository], { apiFetch(path, options) {
    assert.equal(path, '/api/openai/settings');
    if (!options.body) return reply({ configured: false });
    const { apiKey } = JSON.parse(options.body);
    changes.push(apiKey);
    return reply({ configured: Boolean(apiKey) });
  } });
  assert.equal(el('configure-feature-summary').hidden, false);
  const input = el('openai-key');
  input.value = 'mock-test-key';
  input.dispatchEvent(new Event('input'));
  el('openai-key-form').dispatchEvent(new Event('submit', { cancelable: true }));
  assert.equal(input.value, '');
  await settle();
  assert.equal(el('generate-feature-summary').disabled, false);
  assert.equal(el('remove-openai-key').hidden, false);
  click(el('remove-openai-key'));
  await settle();
  assert.equal(el('configure-feature-summary').hidden, false);
  assert.equal(el('generate-feature-summary').disabled, true);
  assert.deepEqual(changes, ['mock-test-key', '']);
});

test('a failed key removal keeps the last confirmed status and lets the user retry', async t => {
  let attempts = 0;
  const { el } = await openDashboard(t, [repository], { apiFetch(path, options) {
    if (!options.body) return reply({ configured: true });
    if (++attempts === 1) throw new TypeError('Network error');
    return reply({ configured: false });
  } });
  click(el('remove-openai-key'));
  await settle();
  assert.equal(el('configure-feature-summary').hidden, true);
  assert.equal(el('remove-openai-key').hidden, false);
  assert.match(el('openai-key-status').textContent, /try again/i);
  click(el('remove-openai-key'));
  await settle();
  assert.equal(el('remove-openai-key').hidden, true);
  assert.equal(el('openai-key-status').textContent, 'No API key saved.');
});

test('generating uses the selected filters and displays only the current result', async t => {
  const requests = [];
  const email = 'developer@example.test';
  const { el } = await openDashboard(t, [repository], { email, apiFetch(path, options) {
    if (path === '/api/openai/settings') return reply({ configured: true });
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
    path === '/api/openai/settings' ? reply({ configured: true }) : responses.shift() });
  click(el('generate-feature-summary'));
  await settle();
  assert.equal(el('feature-summary-status').textContent, 'No commits match these filters.');
  click(el('generate-feature-summary'));
  await settle();
  assert.equal(el('feature-summary-status').textContent, 'Check API billing.');
  assert.equal(el('feature-summary-result').hidden, true);
  assert.equal(el('generate-feature-summary').disabled, false);
});
