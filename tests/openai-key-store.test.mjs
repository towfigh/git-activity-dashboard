import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOpenAiKeyStore } from '../openai-key-store.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'git-activity-key-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'user-settings');
  return { directory, openStore: () => createOpenAiKeyStore({ directory }) };
}

test('a saved key survives a fresh store and other instances see replacements and removal', async t => {
  const { directory, openStore } = await fixture(t);
  const first = openStore();
  assert.equal(await first.has(), false);
  assert.equal(await first.read(), '');
  await first.write('demo-key-one');
  const next = openStore();
  assert.equal(await next.has(), true);
  assert.equal(await next.read(), 'demo-key-one');
  if (process.platform === 'win32') {
    const bytes = await readFile(join(directory, 'openai.key'));
    assert.equal(bytes.includes(Buffer.from('demo-key-one')), false);
    assert.equal(bytes.includes(Buffer.from('demo-key-one').toString('base64')), false);
  } else {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    assert.equal((await stat(join(directory, 'openai.key'))).mode & 0o777, 0o600);
  }
  await next.write('demo-key-two');
  await assert.rejects(next.write('invalid secret\nwith newline'), /valid OpenAI API key/);
  assert.equal(await first.read(), 'demo-key-two');
  assert.deepEqual(await readdir(directory), ['openai.key']);
  await first.write('');
  assert.equal(await next.has(), false);
  assert.equal(await next.read(), '');
  await next.write('');
});

test('a damaged saved record can still be removed or replaced', async t => {
  const { directory, openStore } = await fixture(t);
  await mkdir(directory, { mode: 0o700 });
  const file = join(directory, 'openai.key');
  await writeFile(file, 'damaged\nrecord', { mode: 0o600 });
  const store = openStore();
  assert.equal(await store.has(), true);
  await assert.rejects(store.read(), error => /Replace or remove/.test(error.message) && !error.message.includes('damaged'));
  await store.write('demo-replacement');
  assert.equal(await store.read(), 'demo-replacement');
  await writeFile(file, '');
  await store.write('');
  assert.equal(await store.has(), false);
});

test('restricts access to saved credentials on Unix', { skip: process.platform === 'win32' }, async t => {
  const { directory, openStore } = await fixture(t);
  await mkdir(directory, { mode: 0o755 });
  const store = openStore();
  await store.write('demo-key');
  assert.equal((await stat(directory)).mode & 0o777, 0o700);
  await chmod(join(directory, 'openai.key'), 0o644);
  await assert.rejects(store.read(), /Replace or remove/);
  await store.write('demo-new-key');
  assert.equal(await store.read(), 'demo-new-key');
  assert.equal((await stat(join(directory, 'openai.key'))).mode & 0o777, 0o600);
});
