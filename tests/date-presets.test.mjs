import assert from 'node:assert/strict';
import test from 'node:test';
import { datePresetStart } from '../public/activity-summary.mjs';
import { openDashboard } from './helpers/dashboard.mjs';

function useLocalClock(t, start) {
  const OriginalDate = Date;
  let now = new OriginalDate(start).getTime();
  globalThis.Date = class extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  t.after(() => { globalThis.Date = OriginalDate; });
  return timestamp => { now = new OriginalDate(timestamp).getTime(); };
}

test('rolling presets keep inclusive calendar bounds across months, leap days and years', () => {
  assert.equal(datePresetStart('2024-02-29', 'today'), '2024-02-29');
  assert.equal(datePresetStart('2026-01-02', 'week'), '2025-12-27');
  assert.equal(datePresetStart('2024-03-31', 'month'), '2024-03-01');
  assert.equal(datePresetStart('2026-08-31', 'halfYear'), '2026-03-01');
  assert.equal(datePresetStart('2024-02-29', 'year'), '2023-03-01');
});

test('Today as the saved default shows only commits on the current local day', async t => {
  useLocalClock(t, '2027-01-01T08:00:00');
  const day = { added: 1, deleted: 0, files: 1, commits: 1, fileChanges: { added: 1, updated: 0, deleted: 0 } };
  const repo = { root: '/sample', name: 'sample', branch: 'main', days: [
    { ...day, date: '2026-12-31', commits: 3 }, { ...day, date: '2027-01-01' },
  ] };
  const { el, presets } = await openDashboard(t, [repo], { defaultRange: 'today' });
  assert.equal(el('from-date').value, '2027-01-01');
  assert.equal(el('through-date').value, '2027-01-01');
  assert.equal(el('commit-total').textContent, '1');
  assert.equal(presets.find(button => button.dataset.range === 'today').getAttribute('aria-pressed'), 'true');
});

test('an open dashboard advances the selected preset, limits and greeting at local midnight', async t => {
  const setClock = useLocalClock(t, '2026-11-28T23:59:00');
  let onMidnight;
  let delay;
  const timers = { setTimeout(callback, ms) { onMidnight = callback; delay = ms; } };
  const repo = {
    root: '/sample', name: 'sample', branch: 'main',
    days: [{ date: '2026-11-28', added: 1, deleted: 0, files: 1, commits: 1,
      fileChanges: { added: 1, deleted: 0, updated: 0 } }],
  };
  const { el, presets } = await openDashboard(t, [repo], { timers });
  const today = presets.find(button => button.dataset.range === 'today');
  today.dispatchEvent(new Event('click'));
  assert.equal(el('from-date').value, '2026-11-28');
  assert.equal(el('through-date').value, '2026-11-28');
  assert.match(el('greeting-context').textContent, /1 commit today/);
  assert.equal(delay, 60000);
  setClock('2026-11-29T00:00:00');
  onMidnight();
  assert.equal(el('from-date').value, '2026-11-29');
  assert.equal(el('through-date').value, '2026-11-29');
  assert.equal(el('through-date').max, '2026-11-29');
  assert.equal(today.getAttribute('aria-pressed'), 'true');
  assert.doesNotMatch(el('greeting-context').textContent, /commit today/);
});

test('refresh and resume use the current day while custom date inputs remain fixed', async t => {
  const setClock = useLocalClock(t, '2026-11-28T23:59:00');
  const { el, presets } = await openDashboard(t, []);
  setClock('2026-11-29T00:01:00');
  el('load-activity').dispatchEvent(new Event('click'));
  assert.equal(el('through-date').value, '2026-11-29');
  assert.equal(el('from-date').value, '2026-10-30');

  setClock('2026-12-02T09:00:00');
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(el('from-date').value, '2026-11-03');
  assert.equal(el('through-date').value, '2026-12-02');
  el('from-date').value = '2026-11-01';
  el('from-date').dispatchEvent(new Event('change'));
  assert.ok(presets.every(button => button.getAttribute('aria-pressed') === 'false'));
  setClock('2026-12-07T09:00:00');
  window.dispatchEvent(new Event('pageshow'));
  assert.equal(el('from-date').value, '2026-11-01');
  assert.equal(el('through-date').value, '2026-12-02');
  assert.equal(el('through-date').max, '2026-12-07');

  setClock('2026-12-08T09:00:00');
  presets.find(button => button.dataset.range === 'week').dispatchEvent(new Event('click'));
  assert.equal(el('from-date').value, '2026-12-02');
  assert.equal(el('through-date').value, '2026-12-08');
});
