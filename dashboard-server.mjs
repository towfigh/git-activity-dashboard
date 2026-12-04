import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
import { pickFolder } from './folder-picker.mjs';
import { createOpenAiKeyStore } from './openai-key-store.mjs';
import { summarizeCommits } from './openai-summary.mjs';
import { handleOccupied, openDashboard, rememberAlternate } from './launcher.mjs';
import { createUpdater } from './updates.mjs';

const project = dirname(fileURLToPath(import.meta.url));
const appUrl = 'http://127.0.0.1';
const appId = 'git-activity-dashboard';
const historyUrl = new URL('./git-history.mjs', import.meta.url);
let pickerBusy = false;
let installing = false;
let closingMessage = '';
const keyStore = createOpenAiKeyStore();
let pendingSummary;
const loadedRoots = new Set();
const instanceId = randomUUID();
const { version } = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));
const updater = await createUpdater(project);
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/theme.js', ['theme.js', 'text/javascript; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/charts.mjs', ['charts.mjs', 'text/javascript; charset=utf-8']],
  ['/activity-summary.mjs', ['activity-summary.mjs', 'text/javascript; charset=utf-8']],
  ['/greetings.mjs', ['greetings.mjs', 'text/javascript; charset=utf-8']],
  ['/feature-summary.mjs', ['feature-summary.mjs', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json; charset=utf-8']],
  ['/pwa.mjs', ['pwa.mjs', 'text/javascript; charset=utf-8']],
  ['/updates.mjs', ['updates.mjs', 'text/javascript; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8']],
  ['/offline.html', ['offline.html', 'text/html; charset=utf-8']],
  ['/offline.css', ['offline.css', 'text/css; charset=utf-8']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
  ['/icons/icon-512.png', ['icons/icon-512.png', 'image/png']],
  ['/icons/maskable-512.png', ['icons/maskable-512.png', 'image/png']],
  ['/icons/apple-touch-icon.png', ['icons/apple-touch-icon.png', 'image/png']],
]);

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function loadDefaults() {
  try {
    const options = JSON.parse(await readFile(resolve(project, 'dashboard.local.json'), 'utf8'));
    return Array.isArray(options.repositories)
      ? options.repositories.filter(path => typeof path === 'string').map(path => resolve(project, path))
      : [];
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function readRequest(request) {
  request.setEncoding('utf8');
  let body = '';
  for await (const part of request) {
    body += part;
    if (body.length > 32000) throw new Error('The request is too large.');
  }
  try { return JSON.parse(body); }
  catch { throw new Error('Send a valid JSON request.'); }
}

function activitySelection(input) {
  if (!Array.isArray(input?.repositories) || input.repositories.some(path => typeof path !== 'string')) {
    throw new Error('Enter one or more repository folders.');
  }
  const repositories = [...new Set(input.repositories.map(path => path.trim()).filter(Boolean))];
  if (!repositories.length) throw new Error('Enter at least one repository folder.');
  if (repositories.length > 12) throw new Error('Load up to 12 repositories at a time.');
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  if (email && (!email.includes('@') || /[\s<>]/.test(email))) throw new Error('Enter a valid Git author email.');
  const dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: input.timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  return { repositories, email, dateFormatter };
}

async function historyReader() {
  // Assets are read from disk on each request; keep the Git reader in sync with them after an update.
  const revision = createHash('sha256').update(await readFile(historyUrl)).digest('hex');
  return import(`${historyUrl.href}?v=${revision}`);
}

async function loadActivity(request, response) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    return json(response, 415, { error: 'Send the repository list as JSON.' });
  }
  const { repositories, email, dateFormatter } = activitySelection(await readRequest(request));
  const { readRepository } = await historyReader();
  const results = await Promise.allSettled(repositories.map(path => readRepository(path, email, dateFormatter)));
  const loaded = new Map();
  const errors = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      loaded.set(result.value.root, result.value);
      loadedRoots.add(result.value.root);
      return;
    }
    const error = result.reason;
    const stderr = typeof error.stderr === 'string' ? error.stderr.trim().split(/\r?\n/)[0] : '';
    const message = error.code === 'ENOENT' ? 'Git is required and must be on PATH.' : stderr || error.message;
    errors.push({ path: repositories[index], message });
  });
  return json(response, 200, { repositories: [...loaded.values()], errors });
}

function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function keyStorageError(response) {
  return json(response, 500, { error: 'Could not access the saved OpenAI API key. Check access to your local settings and try again.' });
}

function missingKey(response) {
  return json(response, 409, { error: 'Add an OpenAI API key in Settings.' });
}

async function featureSummary(request, response, path) {
  if (request.headers.origin !== `http://${request.headers.host}`) {
    return json(response, 403, { error: 'Use the feature summary from this dashboard.' });
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(response, 415, { error: 'Send the request as JSON.' });
  }
  const input = await readRequest(request);
  if (path === '/api/openai/settings') {
    if (typeof input?.apiKey !== 'string' || input.apiKey.length > 1024 ||
        !/^[\x21-\x7e]*$/.test(input.apiKey.trim())) {
      return json(response, 400, { error: 'Enter a valid OpenAI API key.' });
    }
    const key = input.apiKey.trim();
    try {
      await keyStore.write(key);
    } catch {
      return keyStorageError(response);
    }
    pendingSummary?.abort();
    return json(response, 200, { configured: Boolean(key), persistent: true });
  }
  try {
    if (!await keyStore.has()) return missingKey(response);
  } catch {
    return keyStorageError(response);
  }
  if (pendingSummary) return json(response, 409, { error: 'A feature summary is already being generated.' });
  const selection = activitySelection(input);
  if (selection.repositories.some(root => !loadedRoots.has(root))) {
    return json(response, 400, { error: 'Refresh activity for the selected repositories first.' });
  }
  const { from, through } = input;
  if (!calendarDate(from) || !calendarDate(through) || from > through) {
    return json(response, 400, { error: 'Choose a valid start and end date.' });
  }
  if (response.destroyed) return;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  response.once('close', cancel);
  pendingSummary = controller;
  let deadline;
  try {
    const { readSummaryCommits } = await historyReader();
    const { commits, truncated } = await readSummaryCommits({ ...selection, from, through, signal: controller.signal }).catch(() => {
      if (controller.signal.aborted) throw new Error('Summary request canceled.');
      throw new Error('Could not read the selected commit titles. Check your Git author email and refresh activity.');
    });
    if (controller.signal.aborted) throw new Error('Summary request canceled.');
    let summary = '';
    if (commits.length) {
      const key = await keyStore.read().catch(() => null);
      if (key === null) return keyStorageError(response);
      if (!key) return missingKey(response);
      if (controller.signal.aborted) throw new Error('Summary request canceled.');
      deadline = setTimeout(cancel, 45000);
      summary = await summarizeCommits(key, commits, controller.signal);
    }
    if (!response.destroyed) json(response, 200, { summary, commitCount: commits.length, truncated });
  } catch (error) {
    if (!response.destroyed) json(response, 502, { error: error.message });
  } finally {
    clearTimeout(deadline);
    response.off('close', cancel);
    pendingSummary = undefined;
  }
}

async function selectFolder(request, response) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    return json(response, 415, { error: 'Send folder selection options as JSON.' });
  }
  const input = await readRequest(request);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Send folder selection options as an object.');
  const initialPath = input.initialPath === undefined ? '' : input.initialPath;
  if (typeof initialPath !== 'string' || initialPath.length > 32768 || initialPath.includes('\0')) {
    throw new Error('Enter a valid initial folder path.');
  }
  if (installing || closingMessage) return json(response, 409, { error: 'An update or shutdown is in progress.' });
  if (pickerBusy) return json(response, 409, { error: 'A folder selection window is already open. Finish or cancel it first.' });
  if (response.destroyed || request.aborted) return;
  const controller = new AbortController();
  const cancel = () => {
    if (!response.writableEnded) controller.abort();
  };
  response.once('close', cancel);
  pickerBusy = true;
  try {
    const path = await pickFolder({ initialPath, signal: controller.signal });
    if (!controller.signal.aborted && !response.destroyed) json(response, 200, { path, canceled: path === null });
  } catch (error) {
    if (!controller.signal.aborted && !response.destroyed) throw error;
  } finally {
    response.removeListener('close', cancel);
    pickerBusy = false;
  }
}

async function applyUpdate(request, response) {
  if (request.headers.origin !== `http://${request.headers.host}`) {
    return json(response, 403, { error: 'Start the update from this dashboard.' });
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(response, 415, { error: 'Send the selected release as JSON.' });
  }
  const input = await readRequest(request);
  if (!input || typeof input.version !== 'string' || typeof input.revision !== 'string' ||
      !/^\d+\.\d+\.\d+$/.test(input.version) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(input.revision) ||
      Object.keys(input).length !== 2) {
    return json(response, 400, { error: 'Choose a version offered by the dashboard.' });
  }
  if (closingMessage || installing || pickerBusy) {
    return json(response, 409, { state: 'blocked', currentVersion: version,
      message: pickerBusy ? 'Finish choosing a folder before updating.' : 'An update is already in progress.' });
  }
  installing = true;
  try {
    const result = await updater.apply({ version: input.version, revision: input.revision });
    if (result.state !== 'updated') return json(response, 409, result);
    closingMessage = 'Restarting the dashboard.';
    try {
      response.setHeader('Connection', 'close');
      json(response, 200, { ...result, previousInstanceId: instanceId });
    } finally {
      // Finish flushing the acknowledgement even if the browser closed while Git was working.
      const boundPort = server.address().port;
      closeServer(() => parentPort.postMessage({ restartPort: boundPort }));
    }
  } finally {
    installing = false;
  }
}

function closeServer(onClosed) {
  server.close(onClosed);
  server.closeIdleConnections?.();
  // Let the acknowledgement drain before expiring lingering connections on Node 18.
  const drain = setTimeout(() => {
    for (const socket of sockets) socket.destroy();
  }, 5000);
  drain.unref();
}

function stopInstance(request, response) {
  if (request.headers.origin !== undefined || request.headers['x-dashboard-instance'] !== instanceId) {
    return json(response, 403, { error: 'Close this dashboard from its launcher.' });
  }
  if (installing || pickerBusy || pendingSummary) {
    return json(response, 409, { error: 'Finish the current update, folder selection, or feature summary before closing the dashboard.' });
  }
  closingMessage = 'Closing the dashboard.';
  response.setHeader('Connection', 'close');
  json(response, 200, { stopped: instanceId });
  closeServer();
}

const port = workerData.port;
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('GIT_ACTIVITY_PORT must be an integer from 0 to 65535.');
}
const defaults = await loadDefaults();
const sockets = new Set();
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  if (closingMessage) return json(response, 503, { error: closingMessage });
  const hosts = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
  const origin = request.headers.origin;
  if (!hosts.includes(request.headers.host) || (origin && !hosts.some(host => origin === `http://${host}`))) {
    return json(response, 403, { error: 'Use the dashboard on this computer.' });
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");

  try {
    const url = new URL(request.url, appUrl);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/api/update/ready') {
      return json(response, 200, { instanceId, version });
    }
    if (request.method === 'GET' && path === '/api/update') {
      return json(response, 200, await updater.check({ force: url.searchParams.get('refresh') === '1' }));
    }
    if (request.method === 'POST' && path === '/api/update') return await applyUpdate(request, response);
    if (request.method === 'GET' && path === '/api/instance') {
      response.setHeader('X-Dashboard-Instance', instanceId);
      return json(response, 200, { app: appId, directory: project });
    }
    if (request.method === 'POST' && path === '/api/instance/stop') return stopInstance(request, response);
    if (request.method === 'GET' && path === '/api/defaults') return json(response, 200, { repositories: defaults });
    if (request.method === 'GET' && path === '/api/openai/settings') {
      try {
        return json(response, 200, { configured: await keyStore.has(), persistent: true });
      } catch {
        return keyStorageError(response);
      }
    }
    if (request.method === 'POST' && (path === '/api/openai/settings' || path === '/api/feature-summary')) {
      return await featureSummary(request, response, path);
    }
    if (request.method === 'POST' && path === '/api/activity') return await loadActivity(request, response);
    if (request.method === 'POST' && path === '/api/pick-folder') return await selectFolder(request, response);
    const asset = assets.get(path);
    if (request.method === 'GET' && asset) {
      const source = await readFile(resolve(project, 'public', asset[0]));
      response.writeHead(200, { 'Content-Type': asset[1] });
      return response.end(source);
    }
    return json(response, 404, { error: 'Page not found.' });
  } catch (error) {
    return json(response, 400, { error: error.message || 'Unable to read Git history.' });
  }
});
server.on('connection', socket => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
});

server.on('error', error => {
  if (error.code === 'EADDRINUSE') {
    if (workerData.handlesOccupiedPort) return parentPort.postMessage({ occupiedPort: port });
    // A launcher from before the in-page update only understands a restart message.
    handleOccupied(port, 'open', workerData.openBrowser).catch(failure => {
      console.error(failure.message);
      process.exitCode = 1;
    });
    return;
  }
  console.error(error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', async () => {
  const listeningPort = server.address().port;
  await rememberAlternate(workerData.preferredPort, listeningPort, instanceId);
  console.log(`Git activity dashboard: ${appUrl}:${listeningPort}`);
  if (workerData.openBrowser) openDashboard(`${appUrl}:${listeningPort}`);
});
