import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const project = dirname(fileURLToPath(import.meta.url));
const normalizePath = path => process.platform === 'win32' ? path.toLowerCase() : path;
const appUrl = port => 'http://127.0.0.1:' + port;

function hintPath(preferredPort) {
  const key = createHash('sha256').update(JSON.stringify([homedir(), normalizePath(project), preferredPort])).digest('hex');
  return join(tmpdir(), 'git-activity-port-' + key + '.json');
}

export async function rememberAlternate(preferredPort, port, id) {
  if (!preferredPort || preferredPort === port) return;
  const file = hintPath(preferredPort);
  const temporary = file + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify({ port, id }), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } catch {
    // Starting a local dashboard still works when its port cannot be remembered.
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function findAlternate(preferredPort) {
  try {
    const { port, id } = JSON.parse(await readFile(hintPath(preferredPort), 'utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === preferredPort ||
        typeof id !== 'string' || !id) return null;
    const existing = await matchingDashboard(appUrl(port));
    if (existing?.id === id) return { port, existing };
  } catch { /* Ignore missing and stale port information. */ }
  return null;
}

export function openDashboard(url) {
  const program = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const browser = spawn(program, [url], { detached: true, stdio: 'ignore', windowsHide: true });
  browser.on('error', () => console.log('Open ' + url + ' in your browser.'));
  browser.unref();
}

async function matchingDashboard(url) {
  try {
    const response = await fetch(url + '/api/instance', { signal: AbortSignal.timeout(1500), redirect: 'error' });
    if (!response.ok) return null;
    const info = await response.json();
    if (info?.app === 'git-activity-dashboard' && typeof info.directory === 'string' &&
        normalizePath(info.directory) === normalizePath(project)) {
      // Older dashboards can be reopened, but do not advertise shutdown support.
      return { id: response.headers.get('x-dashboard-instance') };
    }
  } catch { /* An occupied port may belong to a service other than this dashboard. */ }
  return null;
}

async function chooseAction(existing) {
  const fallback = existing ? 'open' : 'new';
  if (!process.stdin.isTTY || !process.stdout.isTTY) return fallback;
  const actions = new Map();
  if (existing) actions.set('o', ['open', 'Open the running dashboard']);
  actions.set('n', ['new', 'Start on another available port']);
  if (existing?.id) {
    actions.set('r', ['restart', 'Restart the running dashboard on this port']);
    actions.set('s', ['stop', 'Close the running dashboard server and exit']);
  } else if (existing) {
    console.log('To stop this older dashboard, press Ctrl+C in its original terminal.');
  }
  actions.set('q', ['quit', 'Cancel']);
  for (const [key, [, label]] of actions) console.log('  [' + key.toUpperCase() + '] ' + label);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new AbortController();
  terminal.once('close', () => closed.abort());
  terminal.once('SIGINT', () => terminal.close());
  try {
    for (;;) {
      const timer = setTimeout(() => closed.abort('default'), 10000);
      try {
        const answer = (await terminal.question('Choose an option (Enter or 10 seconds: ' + fallback + '): ',
          { signal: closed.signal })).trim().toLowerCase();
        if (!answer) return fallback;
        if (actions.has(answer)) return actions.get(answer)[0];
      } catch (error) {
        if (!closed.signal.aborted) throw error;
        return closed.signal.reason === 'default' ? fallback : 'quit';
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    terminal.close();
  }
}

export async function handleOccupied(port, action, openBrowser, preferredPort = port) {
  let existing = await matchingDashboard(appUrl(port));
  if (!existing && port === preferredPort && action !== 'new') {
    const alternate = await findAlternate(preferredPort);
    if (alternate) {
      port = alternate.port;
      existing = alternate.existing;
    }
  }
  const url = appUrl(port);
  if (existing) console.log('Git activity dashboard is already running: ' + url);
  else if (action === 'ask' || action === 'new') console.log('Port ' + port + ' is in use.');
  if (action === 'ask') action = await chooseAction(existing);
  if (action === 'quit') return;
  if (action === 'new') return 0;
  if (!existing) throw new Error('Port ' + port + ' is in use by another program or dashboard. Use --on-busy=new to open another port.');
  if (action === 'open') {
    if (openBrowser) openDashboard(url);
    return;
  }
  if (!existing.id) throw new Error('Close the older dashboard in its original terminal or use --on-busy=new.');
  const response = await fetch(url + '/api/instance/stop', {
    method: 'POST', headers: { 'X-Dashboard-Instance': existing.id },
    signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.stopped !== existing.id) {
    throw new Error(result.error || 'The running dashboard could not be closed. Start the launcher again.');
  }
  console.log('Closed the dashboard server on port ' + port + '.');
  if (action === 'restart') return port;
}
