import { Worker } from 'node:worker_threads';
import { handleOccupied } from './launcher.mjs';

function fail(error) {
  console.error(error.message);
  process.exitCode = 1;
}

// A fresh worker loads updated modules while the launcher keeps the same terminal.
function start(port, openBrowser, onBusy, preferredPort = port) {
  const worker = new Worker(new URL('./dashboard-server.mjs', import.meta.url), {
    workerData: { port, preferredPort, openBrowser, handlesOccupiedPort: true },
  });
  worker.on('message', ({ restartPort, occupiedPort }) => {
    if (restartPort) start(restartPort, false, 'open', preferredPort);
    else if (occupiedPort) {
      handleOccupied(occupiedPort, onBusy, openBrowser, preferredPort).then(nextPort => {
        if (nextPort !== undefined) start(nextPort, openBrowser, 'open', preferredPort);
      }).catch(fail);
    }
  });
  worker.once('error', fail);
  worker.once('exit', code => {
    if (code !== 0) process.exitCode = code;
  });
}

const onBusy = process.argv.find(arg => arg.startsWith('--on-busy='))?.slice('--on-busy='.length) ?? 'open';
if (['ask', 'open', 'new', 'restart', 'stop'].includes(onBusy)) {
  start(Number(process.env.GIT_ACTIVITY_PORT || 4317), process.argv.includes('--open'), onBusy);
} else {
  fail(new Error('--on-busy must be ask, open, new, restart, or stop.'));
}
