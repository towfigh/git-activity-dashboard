import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../public/theme.js', import.meta.url), 'utf8');
const storageKey = 'git-activity-dashboard-theme';

function openPage({ saved, dark = false, blocked = false, offline = false } = {}) {
  const storage = new Map([[storageKey, saved]]);
  const media = Object.assign(new EventTarget(), { matches: dark });
  const select = new EventTarget();
  const window = Object.assign(new EventTarget(), { matchMedia: () => media });
  const root = { dataset: {} };
  let parsed = false;
  const document = Object.assign(new EventTarget(), {
    documentElement: root,
    getElementById: id => id === 'theme-preference' && parsed && !offline ? select : null,
  });
  const localStorage = {
    getItem(key) { if (blocked) throw Error('Storage disabled'); return storage.get(key); },
    setItem(key, value) { if (blocked) throw Error('Storage disabled'); storage.set(key, value); },
  };
  runInNewContext(source, { window, document, localStorage, Event });
  parsed = true;
  document.dispatchEvent(new Event('DOMContentLoaded'));
  return { root, storage, select, media, window };
}

test('theme follows the system, remembers a manual override, and notifies the charts', () => {
  const { root, storage, select, media, window } = openPage({ dark: true });
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(select.value, 'system');
  let redraws = 0;
  window.addEventListener('dashboard-theme-change', () => redraws++);
  select.value = 'light';
  select.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'light');
  assert.equal(storage.get(storageKey), 'light');
  media.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'light');
  assert.equal(redraws, 1);
  select.value = 'system';
  select.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'dark');
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'light');
  assert.equal(redraws, 3);
});

test('saved appearance works offline and synchronizes changes from another tab', () => {
  const { root, window } = openPage({ saved: 'dark', offline: true });
  assert.equal(root.dataset.theme, 'dark');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: null, newValue: null }));
  assert.equal(root.dataset.theme, 'light');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: storageKey, newValue: 'dark' }));
  assert.equal(root.dataset.theme, 'dark');
});

test('appearance stays usable when browser storage is unavailable', () => {
  const { root, select } = openPage({ blocked: true });
  assert.equal(select.value, 'system');
  select.value = 'dark';
  select.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'dark');
});
