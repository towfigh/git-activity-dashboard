import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../public/pwa.mjs', import.meta.url), 'utf8');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const buttonMarkup = html.match(/<button\b[^>]*\bid="install-app"[^>]*>/)?.[0];

function eventTarget(properties = {}) {
  const listeners = new Map();
  return {
    ...properties,
    addEventListener(type, listener) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(listener);
      listeners.set(type, callbacks);
    },
    dispatch(type, event = {}) {
      return Promise.all((listeners.get(type) || []).map(listener => listener(event)));
    },
    dispatchEvent(event) { this.dispatch(event.type, event); },
  };
}

function browser({ standalone = false, iosStandalone = false, secure = true, worker = true, register, late = false } = {}) {
  const button = eventTarget({ hidden: /\bhidden\b/.test(buttonMarkup || ''), disabled: false });
  const status = { textContent: '' };
  const media = eventTarget({ matches: standalone });
  const registrations = [];
  const warnings = [];
  const window = eventTarget({
    isSecureContext: secure,
    matchMedia(query) {
      if (query === '(prefers-color-scheme: dark)') return eventTarget({ matches: false });
      assert.equal(query, '(display-mode: standalone)');
      return media;
    },
  });
  const navigator = { standalone: iosStandalone };
  if (worker) {
    navigator.serviceWorker = {
      register(url, options) {
        registrations.push({ url, options });
        return register ? register() : Promise.resolve({});
      },
    };
  }
  const document = eventTarget({
    readyState: late ? 'complete' : 'loading',
    documentElement: { dataset: {} },
    getElementById(id) {
      return this.readyState === 'loading' ? null : ({ 'install-app': button, 'install-status': status })[id];
    },
  });
  vm.runInNewContext(source, {
    window,
    navigator,
    document,
    Event,
    console: { warn: message => warnings.push(message) },
  }, { filename: 'public/pwa.mjs' });
  if (!late) {
    document.readyState = 'interactive';
    document.dispatch('DOMContentLoaded');
  }
  return { button, status, media, window, registrations, warnings };
}

function promptEvent({ outcome = 'accepted', promptError, choiceError, choice } = {}) {
  return {
    prevented: false,
    promptCalls: 0,
    preventDefault() { this.prevented = true; },
    async prompt() {
      this.promptCalls++;
      if (promptError) throw promptError;
    },
    get userChoice() {
      if (choiceError) return Promise.reject(choiceError);
      return choice || Promise.resolve({ outcome });
    },
  };
}

test('install stays hidden without an installable event and never prompts automatically', async () => {
  assert.ok(buttonMarkup, 'the install button exists in the real page');
  const app = browser();
  assert.equal(app.button.hidden, true);
  await app.button.dispatch('click');
  assert.equal(app.status.textContent, '');

  const event = promptEvent();
  await app.window.dispatch('beforeinstallprompt', event);
  assert.equal(event.prevented, true);
  assert.equal(app.button.hidden, false);
  assert.equal(event.promptCalls, 0);
});

for (const [outcome, message] of [
  ['accepted', 'Installing Git Activity Dashboard.'],
  ['dismissed', 'Installation canceled.'],
]) {
  test(`a user click prompts once and cleans up after ${outcome}`, async () => {
    const app = browser();
    let resolveChoice;
    const choice = new Promise(resolve => { resolveChoice = resolve; });
    const event = promptEvent({ choice });
    await app.window.dispatch('beforeinstallprompt', event);
    const pending = app.button.dispatch('click');
    assert.equal(app.button.disabled, true);
    assert.equal(event.promptCalls, 1);
    await app.button.dispatch('click');
    assert.equal(event.promptCalls, 1, 'the deferred event is consumed before awaiting the dialog');
    resolveChoice({ outcome });
    await pending;
    assert.equal(app.status.textContent, message);
    assert.equal(app.button.hidden, true);
    assert.equal(app.button.disabled, false);
    await app.button.dispatch('click');
    assert.equal(event.promptCalls, 1);

    const next = promptEvent();
    await app.window.dispatch('beforeinstallprompt', next);
    assert.equal(app.button.hidden, false, 'a fresh browser event enables a later attempt');
    assert.equal(next.promptCalls, 0);
  });
}

for (const failure of ['promptError', 'choiceError']) {
  test(`${failure} clears the consumed prompt and leaves the UI usable`, async () => {
    const app = browser();
    const event = promptEvent({ [failure]: new Error('Browser dialog failed') });
    await app.window.dispatch('beforeinstallprompt', event);
    await app.button.dispatch('click');
    assert.equal(app.button.hidden, true);
    assert.equal(app.button.disabled, false);
    assert.match(app.status.textContent, /browser’s install option/);
    await app.button.dispatch('click');
    assert.equal(event.promptCalls, 1);
  });
}

test('standalone display modes never offer the install prompt', async () => {
  for (const options of [{ standalone: true }, { iosStandalone: true }]) {
    const app = browser(options);
    const event = promptEvent();
    await app.window.dispatch('beforeinstallprompt', event);
    await app.button.dispatch('click');
    assert.equal(app.button.hidden, true);
    assert.equal(event.promptCalls, 0);
  }
});

test('switching to standalone clears an already available prompt', async () => {
  const app = browser();
  const event = promptEvent();
  await app.window.dispatch('beforeinstallprompt', event);
  app.media.matches = true;
  await app.media.dispatch('change');
  assert.equal(app.button.hidden, true);
  await app.button.dispatch('click');
  assert.equal(event.promptCalls, 0);
  app.media.matches = false;
  await app.media.dispatch('change');
  assert.equal(app.button.hidden, true, 'leaving standalone does not revive a consumed prompt');
});

test('appinstalled hides the button, clears the prompt and announces completion', async () => {
  const app = browser();
  const event = promptEvent();
  await app.window.dispatch('beforeinstallprompt', event);
  await app.window.dispatch('appinstalled');
  assert.equal(app.button.hidden, true);
  assert.equal(app.status.textContent, 'Git Activity Dashboard is installed.');
  await app.button.dispatch('click');
  assert.equal(event.promptCalls, 0);
});

test('service worker registration requires support and a secure context', () => {
  assert.equal(browser({ worker: false }).registrations.length, 0);
  assert.equal(browser({ secure: false }).registrations.length, 0);
  for (const late of [false, true]) {
    const app = browser({ late });
    assert.equal(app.registrations.length, 1);
    const registration = app.registrations[0];
    assert.equal(registration.url, '/sw.js');
    assert.equal(registration.options.scope, '/');
    assert.equal(registration.options.updateViaCache, 'none');
  }
});

test('service worker registration failure does not break the install UI', async () => {
  const app = browser({ register: () => Promise.reject(new Error('Offline support unavailable')) });
  await Promise.resolve();
  assert.equal(app.warnings.length, 1);
  assert.match(app.warnings[0], /Offline support could not start/);
  const event = promptEvent();
  await app.window.dispatch('beforeinstallprompt', event);
  assert.equal(app.button.hidden, false);
  await app.button.dispatch('click');
  assert.equal(event.promptCalls, 1);
  assert.equal(app.button.disabled, false);
  assert.equal(app.button.hidden, true);
});
