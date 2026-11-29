import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createFolderPicker } from '../folder-picker.mjs';

function helperFixture(outcomes, options = {}) {
  const calls = [];
  const spawnProcess = (program, args, spawnOptions) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killedWith = [];
    child.kill = signal => {
      child.killedWith.push(signal);
      queueMicrotask(() => child.emit('close', null, signal));
      return true;
    };
    calls.push({ program, args, options: spawnOptions, child });
    const outcome = outcomes.shift();
    queueMicrotask(() => {
      if (!outcome) return;
      if (outcome.error) return child.emit('error', outcome.error);
      if (outcome.stdout) child.stdout.write(outcome.stdout);
      if (outcome.stderr) child.stderr.write(outcome.stderr);
      child.stdout.end();
      child.stderr.end();
      child.emit('close', outcome.code ?? 0, null);
    });
    return child;
  };
  return {
    calls,
    pick: createFolderPicker({ platform: 'win32', environment: {}, spawnProcess, ...options }),
  };
}

test('Windows selection preserves Unicode and passes special paths only as environment data', async () => {
  const selected = String.raw`C:\Work\資料 O'Brien $HOME; $(exit) & project`;
  const { pick, calls } = helperFixture([{ stdout: JSON.stringify({ path: selected }) }]);
  assert.equal(await pick({ initialPath: selected }), selected);
  assert.equal(calls[0].program, 'powershell.exe');
  assert.equal(calls[0].options.env.GIT_ACTIVITY_PICKER_INITIAL_PATH, selected);
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.windowsHide, true);
  assert.ok(calls[0].args.includes('-STA'));
  assert.ok(calls[0].args.includes('-NoProfile'));
  const script = Buffer.from(calls[0].args.at(-1), 'base64').toString('utf16le');
  assert.equal(script.includes(selected), false);
  assert.match(script, /\$env:GIT_ACTIVITY_PICKER_INITIAL_PATH/);
  assert.match(script, /TopMost = \$true/);
  assert.match(script, /ShowInTaskbar = \$false/);
});

test('native cancellation resolves null on each supported platform', async () => {
  for (const [platform, outcome] of [
    ['win32', { stdout: '{"path":null}' }],
    ['linux', { code: 1 }],
    ['darwin', { code: 1, stderr: 'execution error: User canceled. (-128)\n' }],
  ]) {
    const { pick, calls } = helperFixture([outcome], { platform });
    assert.equal(await pick(), null);
    assert.equal(calls.length, 1);
  }
});

test('macOS passes initial path as an argument and preserves whitespace in the selected path', async () => {
  const path = '/Users/person/資料 $(command)\nwith space ';
  const { pick, calls } = helperFixture([{ stdout: `${path}\n` }], { platform: 'darwin' });
  assert.equal(await pick({ initialPath: path }), path);
  assert.equal(calls[0].program, 'osascript');
  assert.equal(calls[0].args.at(-1), path);
  assert.equal(calls[0].args[1].includes(path), false);
});

test('Linux falls back to kdialog only when zenity is unavailable', async () => {
  const path = '/home/person/folder with space';
  const { pick, calls } = helperFixture([
    { error: Object.assign(new Error('missing'), { code: 'ENOENT' }) },
    { stdout: `${path}\n` },
  ], { platform: 'linux' });
  assert.equal(await pick({ initialPath: path }), path);
  assert.deepEqual(calls.map(call => call.program), ['zenity', 'kdialog']);
  assert.ok(calls[0].args.includes(`--filename=${path}/`));
  assert.equal(calls[1].args[1], path);

  const failed = helperFixture([{ code: 2, stderr: 'display unavailable' }], { platform: 'linux' });
  await assert.rejects(failed.pick(), { code: 'FOLDER_PICKER_FAILED' });
  assert.equal(failed.calls.length, 1);
});

test('missing native helpers and unexpected errors explain the manual path fallback', async () => {
  const missing = helperFixture([
    { error: Object.assign(new Error('missing'), { code: 'ENOENT' }) },
    { error: Object.assign(new Error('missing'), { code: 'ENOENT' }) },
  ], { platform: 'linux' });
  await assert.rejects(missing.pick(), error => error.code === 'FOLDER_PICKER_UNAVAILABLE' &&
    /paste a folder path/i.test(error.message));
  const failed = helperFixture([{ error: Object.assign(new Error('denied'), { code: 'EACCES' }) }]);
  await assert.rejects(failed.pick(), { code: 'FOLDER_PICKER_FAILED' });
});

test('aborting an active chooser kills its helper and rejects with AbortError', async () => {
  const { pick, calls } = helperFixture([]);
  const controller = new AbortController();
  const pending = pick({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError', code: 'ABORT_ERR' });
  assert.deepEqual(calls[0].child.killedWith, ['SIGKILL']);
});

test('an already-aborted request never starts a native helper', async () => {
  const { pick, calls } = helperFixture([]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(pick({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('timing out kills the chooser helper and rejects with a useful error', async () => {
  const { pick, calls } = helperFixture([], { timeoutMs: 10 });
  await assert.rejects(pick(), { code: 'FOLDER_PICKER_TIMEOUT' });
  assert.deepEqual(calls[0].child.killedWith, ['SIGKILL']);
});

test('timeout terminates a real helper process without leaving it running', async () => {
  let closed;
  const pick = createFolderPicker({
    platform: 'win32', timeoutMs: 50,
    spawnProcess(_program, _args, options) {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options);
      closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
      return child;
    },
  });
  await assert.rejects(pick(), { code: 'FOLDER_PICKER_TIMEOUT' });
  const result = await closed;
  assert.ok(result.signal === 'SIGKILL' || result.code !== 0);
});

test('malformed or relative native output is rejected instead of becoming a repository path', async () => {
  for (const stdout of ['not JSON', '{}', '{"path":"relative/folder"}', '{"path":42}']) {
    const { pick } = helperFixture([{ stdout }]);
    await assert.rejects(pick(), { code: 'FOLDER_PICKER_OUTPUT' });
  }
  const { pick } = helperFixture([{ stdout: 'relative/folder\n' }], { platform: 'linux' });
  await assert.rejects(pick(), { code: 'FOLDER_PICKER_OUTPUT' });
});
