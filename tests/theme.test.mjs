import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../public/pwa.mjs', import.meta.url), 'utf8');
const storageKey = 'git-activity-dashboard-theme';
const settingsKey = 'git-activity-dashboard-settings';

function openPage({ saved, storage = new Map(), dark = false, blocked = false, offline = false, late = false, mediaSupport = true } = {}) {
  if (saved !== undefined) storage.set(storageKey, saved);
  const media = Object.assign(new EventTarget(), { matches: dark });
  const attributes = new Map();
  const button = Object.assign(new EventTarget(), {
    disabled: true,
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name) ?? null; },
    click() { if (!this.disabled) this.dispatchEvent(new Event('click')); },
  });
  const window = new EventTarget();
  if (mediaSupport) window.matchMedia = () => media;
  const root = { dataset: {} };
  const document = Object.assign(new EventTarget(), {
    readyState: late ? 'complete' : 'loading',
    documentElement: root,
    getElementById: id => id === 'theme-toggle' && document.readyState !== 'loading' && !offline ? button : null,
  });
  const localStorage = {
    getItem(key) { if (blocked) throw Error('Storage disabled'); return storage.get(key); },
    setItem(key, value) { if (blocked) throw Error('Storage disabled'); storage.set(key, value); },
  };
  runInNewContext(source, { window, document, localStorage, navigator: {}, Event });
  const initialTheme = root.dataset.theme;
  if (!late) {
    document.readyState = 'interactive';
    document.dispatchEvent(new Event('DOMContentLoaded'));
  }
  return { root, initialTheme, storage, button, media, window };
}

test('dashboard and offline pages load the theme before paint using the existing PWA script URL', async () => {
  for (const page of ['index.html', 'offline.html']) {
    const html = await readFile(new URL('../public/' + page, import.meta.url), 'utf8');
    const head = html.match(/<head\b[^>]*>[\s\S]*?<\/head>/)?.[0] || '';
    const startup = [...head.matchAll(/<script\b[^>]*\bsrc="\/pwa\.mjs"[^>]*>/g)];
    assert.equal(startup.length, 1, page);
    assert.doesNotMatch(startup[0][0], /\b(?:async\b|defer\b|type="module")/);
    assert.ok(startup[0].index < head.indexOf('rel="stylesheet"'), page);
    assert.doesNotMatch(html, /src="\/theme\.js"/);
  }
});

test('the theme button is in the header and replaces the Settings theme selector', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const header = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/)?.[0] || '';
  const toggle = header.match(/<button\b[^>]*\bid="theme-toggle"[^>]*>[\s\S]*?<\/button>/)?.[0] || '';
  assert.match(toggle, /\bclass="theme-moon"/);
  assert.match(toggle, /\bclass="theme-sun"/);
  assert.doesNotMatch(html, /\bid="theme-preference"/);
});

test('the button follows the system until clicked, remembers manual choices and notifies the charts', () => {
  const storage = new Map([[settingsKey, '{"changeScope":"all"}']]);
  const { root, button, media, window } = openPage({ saved: 'system', storage });
  assert.equal(root.dataset.theme, 'light');
  assert.equal(button.getAttribute('aria-label'), 'Switch to dark theme');
  assert.equal(button.title, 'Switch to dark theme');
  let redraws = 0;
  window.addEventListener('dashboard-theme-change', () => redraws++);
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(button.getAttribute('aria-label'), 'Switch to light theme');
  assert.equal(button.title, 'Switch to light theme');
  button.click();
  assert.equal(root.dataset.theme, 'light');
  assert.equal(button.getAttribute('aria-label'), 'Switch to dark theme');
  assert.equal(storage.get(storageKey), 'light');
  assert.equal(openPage({ storage, dark: true }).root.dataset.theme, 'light');
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  assert.equal(root.dataset.theme, 'light');
  button.click();
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(button.getAttribute('aria-label'), 'Switch to light theme');
  assert.equal(storage.get(storageKey), 'dark');
  assert.equal(storage.get(settingsKey), '{"changeScope":"all"}');
  assert.equal(redraws, 3);
});

test('saved appearance works offline and synchronizes changes from another tab', () => {
  const { root, initialTheme, window } = openPage({ saved: 'dark', offline: true });
  assert.equal(initialTheme, 'dark');
  assert.equal(root.dataset.theme, 'dark');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: null, newValue: null }));
  assert.equal(root.dataset.theme, 'light');
  window.dispatchEvent(Object.assign(new Event('storage'), { key: storageKey, newValue: 'dark' }));
  assert.equal(root.dataset.theme, 'dark');
});

test('the header button also works when startup runs after DOMContentLoaded', () => {
  const { root, button } = openPage({ saved: 'dark', late: true });
  assert.equal(button.getAttribute('aria-label'), 'Switch to light theme');
  button.click();
  assert.equal(root.dataset.theme, 'light');
  button.click();
  assert.equal(root.dataset.theme, 'dark');
});

test('appearance stays usable when browser storage is unavailable', () => {
  const { root, button } = openPage({ blocked: true });
  button.click();
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(button.getAttribute('aria-label'), 'Switch to light theme');
});

test('manual theme selection works without a browser color-scheme query', () => {
  const { root, button } = openPage({ mediaSupport: false });
  assert.equal(root.dataset.theme, 'light');
  button.click();
  assert.equal(root.dataset.theme, 'dark');
});
