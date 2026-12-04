let dashboardInstance = 0;

class Element extends EventTarget {
  attributes = new Map();
  children = [];
  style = {};
  dataset = {};
  validity = { valid: true };
  value = '';
  classList = { add() {}, remove() {}, toggle() {} };

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { width: 0, height: 0 }; }
  focus() { document.activeElement = this; }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }
}

// Run the real dashboard event handlers with an in-memory DOM and local API response.
export async function openDashboard(t, repositories, { scope = 'committed', timers = {}, apiFetch, email = '', defaultRange } = {}) {
  const elements = new Map();
  const el = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  el('summary-period').value = 'day';
  const presets = ['today', 'week', 'month', 'halfYear', 'year'].map(range => {
    const button = new Element();
    button.dataset.range = range;
    return button;
  });
  const settings = JSON.stringify({ folders: repositories.map(repo => repo.root), changeScope: scope, email, defaultRange });
  const storage = new Map([['git-activity-dashboard-settings', settings]]);
  const document = Object.assign(new EventTarget(), {
    createElement: () => new Element(),
    getElementById: el,
    querySelector: el,
    querySelectorAll: selector => selector === '[data-range]' ? presets : [],
  });
  const globals = {
    document,
    window: Object.assign(new EventTarget(), { setTimeout() {}, clearTimeout() {}, ...timers }),
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    ResizeObserver: class { observe() {} },
    fetch: async (path, options) => {
      if (path === '/api/activity') return { ok: true, json: async () => ({ repositories, errors: [] }) };
      if (apiFetch) return apiFetch(path, options);
      if (path === '/api/openai/settings') return { ok: true, json: async () => ({ configured: false, persistent: true }) };
      throw new Error('Unexpected dashboard request ' + path);
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  await import(`../../public/app.mjs?test=${++dashboardInstance}`);
  await new Promise(resolve => setImmediate(resolve));
  return { el, presets, storage };
}
