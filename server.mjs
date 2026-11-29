import { Worker } from 'node:worker_threads';

// A fresh worker loads all updated server modules while the launcher keeps the same terminal.
function start(port, openBrowser) {
  const worker = new Worker(new URL('./dashboard-server.mjs', import.meta.url), {
    workerData: { port, openBrowser },
  });
  worker.once('message', ({ restartPort }) => {
    if (Number.isInteger(restartPort) && restartPort > 0 && restartPort <= 65535) {
      start(restartPort, false);
    }
  });
  worker.on('error', error => {
    console.error(`Unable to start the dashboard: ${error.message}`);
    console.error('After correcting the problem, reopen Start Dashboard.cmd or run node server.mjs.');
  });
  worker.once('exit', code => {
    if (code !== 0) process.exitCode = code;
  });
}

start(Number(process.env.GIT_ACTIVITY_PORT || 4317), process.argv.includes('--open'));
