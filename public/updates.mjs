const applyButton = document.getElementById('apply-update');
const checkButton = document.getElementById('check-update');
const reconnectButton = document.getElementById('retry-restart');
const settings = document.getElementById('settings-dialog');
const status = document.getElementById('release-status');
const installed = document.getElementById('installed-version');
const setupLink = document.getElementById('release-setup-link');
const feedback = document.getElementById('update-feedback');
const message = document.getElementById('update-message');

const checkInterval = 30 * 60 * 1000;
let lastCheck = 0;
let release;
let restart;
let busy = false;

function announce(text) {
  feedback.hidden = !text;
  message.textContent = text;
}

function render(result) {
  release = result;
  setupLink.hidden = result.state !== 'unmanaged';
  if (result.currentVersion) installed.textContent = 'Installed version ' + result.currentVersion;
  const available = result.state === 'available' && result.version && result.revision;
  applyButton.hidden = !available;
  if (available) {
    applyButton.textContent = 'Update to ' + result.version;
    status.textContent = 'Version ' + result.version + ' is available. Close Settings to install it from the header.';
  } else {
    const messages = {
      current: 'You have the latest release.',
      unmanaged: 'To receive updates here, clone the dashboard repository once and launch that copy.',
      offline: 'Could not check for updates. Try again when you are connected.',
      blocked: 'Update unavailable. Check the dashboard installation and try again.',
    };
    status.textContent = result.message || result.error || messages[result.state] || 'Could not check for updates.';
  }
}

function setBusy(value) {
  busy = value;
  applyButton.disabled = value;
  checkButton.disabled = value || Boolean(restart);
  reconnectButton.disabled = value;
}

async function check(force = false) {
  if (busy || restart) return;
  if (!force && (document.hidden || Date.now() - lastCheck < checkInterval)) return;
  lastCheck = Date.now();
  setBusy(true);
  if (force) {
    announce('');
    status.textContent = 'Checking for updates…';
  }
  try {
    const response = await fetch(force ? '/api/update?refresh=1' : '/api/update', {
      cache: 'no-store', signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw new Error();
    render(await response.json());
  } catch {
    render({ state: 'offline' });
  } finally {
    setBusy(false);
  }
}

async function readRunningVersion() {
  const response = await fetch('/api/update/ready', { cache: 'no-store', signal: AbortSignal.timeout(2500) });
  if (!response.ok) throw new Error();
  return response.json();
}

async function waitForRestart() {
  reconnectButton.hidden = true;
  status.textContent = 'Waiting for version ' + restart.version + ' to start…';
  announce(status.textContent);
  for (let attempt = 0; attempt < 18; attempt++) {
    if (attempt) await new Promise(resolve => window.setTimeout(resolve, 1000));
    const running = await readRunningVersion().catch(() => null);
    if (running?.instanceId && running.instanceId !== restart.previousInstanceId && running.version === restart.version) {
      if (settings.open) {
        status.textContent = 'Version ' + restart.version + ' is ready. Save or cancel your settings to reload.';
        announce(status.textContent);
        settings.addEventListener('close', () => window.location.reload(), { once: true });
      } else {
        window.location.reload();
      }
      return;
    }
  }
  status.textContent = 'The updated server has not responded. Restart the dashboard with its usual launcher, then select Reconnect.';
  announce(status.textContent);
  reconnectButton.hidden = false;
}

async function apply() {
  if (busy || restart || applyButton.hidden || release?.state !== 'available') return;
  const { version, revision } = release;
  setBusy(true);
  status.textContent = 'Installing version ' + version + '…';
  announce(status.textContent);
  try {
    const response = await fetch('/api/update', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version, revision }),
    });
    const result = await response.json();
    if (!response.ok || result.state !== 'updated') {
      render(result);
      announce(result.message || result.error || status.textContent);
      return;
    }
    if (!result.previousInstanceId || result.version !== version) throw new Error();
    restart = result;
    applyButton.hidden = true;
    await waitForRestart();
  } catch {
    render({ state: 'offline', message: 'Could not confirm the update. Check for updates in Settings or reopen the dashboard.' });
    announce(status.textContent);
  } finally {
    setBusy(false);
  }
}

applyButton.addEventListener('click', apply);
checkButton.addEventListener('click', () => check(true));
reconnectButton.addEventListener('click', async () => {
  if (busy || !restart || reconnectButton.hidden) return;
  setBusy(true);
  try {
    await waitForRestart();
  } finally {
    setBusy(false);
  }
});
document.addEventListener('visibilitychange', () => check());
window.addEventListener('pageshow', () => check());
window.setInterval(() => check(), checkInterval);
void check();
