import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createUpdater } from '../updates.mjs';

const head = '1'.repeat(40);
const revision = '2'.repeat(40);
const tag = 'a'.repeat(40);
const manifest = version => JSON.stringify({ name: 'git-activity-dashboard', version });
const ref = (id, name) => `${id}\trefs/tags/${name}`;

async function fixture(t, { clone = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dashboard-updates-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), manifest('1.0.0'));
  if (clone) await mkdir(join(root, '.git'));
  const repo = { root, head, revision, refs: ref(revision, 'v1.1.0'), branch: 'refs/heads/main',
    changes: '', manifest: manifest('1.1.0'), origin: 'origin', divergent: false };
  const calls = [];
  async function git(...args) {
    calls.push(args);
    switch (args[0]) {
      case 'rev-parse':
        if (args[1] === '--show-toplevel') return repo.root;
        return args[2] === 'HEAD' ? repo.head : repo.revision;
      case 'remote': return repo.origin;
      case 'ls-remote':
        if (repo.offline) throw new Error('offline');
        return repo.refs;
      case 'symbolic-ref': return repo.branch;
      case 'status': return repo.changes;
      case 'fetch':
        if (repo.onFetch) await repo.onFetch();
        return '';
      case 'show': return repo.manifest;
      case 'merge-base':
        if (repo.divergent) throw new Error('diverged');
        return '';
      case '-c':
        assert.deepEqual(args, ['-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-overwrite-ignore', '--no-edit', repo.revision]);
        repo.head = repo.revision;
        await writeFile(join(root, 'package.json'), repo.manifest);
        return '';
      default: throw Error('Unexpected command: ' + args.join(' '));
    }
  }
  return { ...createUpdater(root, git), repo, calls };
}

test('ZIP install and a checkout belonging to a parent folder cannot update', async t => {
  const zip = await fixture(t, { clone: false });
  assert.equal((await zip.check()).state, 'unmanaged');
  assert.equal(zip.calls.length, 0);
  const child = await fixture(t);
  child.repo.root = tmpdir();
  assert.equal((await child.check()).state, 'unmanaged');
  assert.equal(child.calls.length, 1);
});

test('selects latest stable version numerically, peels annotated tags and caches concurrent checks', async t => {
  const app = await fixture(t);
  app.repo.refs = [ref(head, 'v1.9.99'), ref(revision, 'v1.12.0^{}'), ref(tag, 'v1.12.0'),
    ref(head, 'v01.42.0'), ref(head, 'v2.0.0-beta.1'), ref(head, 'latest')].join('\n');
  const expected = { state: 'available', currentVersion: '1.0.0', version: '1.12.0', revision };
  const [first, second] = await Promise.all([app.check(), app.check()]);
  assert.deepEqual(first, expected);
  assert.deepEqual(second, first);
  assert.deepEqual(await app.check(), first);
  assert.equal(app.calls.filter(([op]) => op === 'ls-remote').length, 1);
  app.repo.refs = ref(head, 'v0.9.0');
  assert.equal((await app.check({ force: true })).state, 'current');
  app.repo.offline = true;
  assert.equal((await app.check({ force: true })).state, 'offline');
});

test('applies the displayed commit using a fast-forward and re-reads the installed version', async t => {
  const app = await fixture(t);
  const release = await app.check();
  assert.deepEqual(await app.apply(release), { state: 'updated', currentVersion: '1.1.0', version: '1.1.0', revision });
  assert.ok(app.calls.some(args => args[0] === 'fetch' && args.at(-1) === 'refs/tags/v1.1.0'));
  assert.ok(app.calls.some(args => args[0] === 'show' && args[1] === revision + ':package.json'));
  const current = await app.check();
  assert.equal(current.state, 'current');
  assert.equal(current.currentVersion, '1.1.0');
});

test('rejects stale or unrecognized release data and protects local branch state', async t => {
  const app = await fixture(t);
  const release = await app.check();
  assert.equal((await app.apply({ version: 'main', revision })).state, 'blocked');
  assert.equal((await app.apply({ ...release, revision: head })).state, 'blocked');
  assert.ok(app.calls.every(([op]) => op !== 'fetch'));

  app.repo.revision = head;
  assert.equal((await app.apply(release)).state, 'blocked');
  app.repo.revision = revision;
  for (const wrong of [manifest('1.0.4'), '{"name":"another-app","version":"1.1.0"}']) {
    app.repo.manifest = wrong;
    assert.equal((await app.apply(release)).state, 'blocked');
  }
  app.repo.manifest = manifest('1.1.0');
  app.repo.divergent = true;
  assert.equal((await app.apply(release)).state, 'blocked');
  app.repo.divergent = false;
  app.repo.branch = '';
  assert.equal((await app.apply(release)).state, 'blocked');
  app.repo.branch = 'refs/heads/main';
  app.repo.onFetch = () => { app.repo.changes = ' M server.mjs'; };
  assert.equal((await app.apply(release)).state, 'blocked');
  assert.ok(app.calls.every(([op]) => op !== '-c'));
  assert.equal(app.repo.head, head);
});

test('a second apply cannot start a concurrent merge', async t => {
  const app = await fixture(t);
  const release = await app.check();
  const running = app.apply(release);
  const otherTab = app.check();
  assert.equal((await app.apply(release)).state, 'blocked');
  assert.equal((await running).state, 'updated');
  assert.deepEqual(await otherTab, { state: 'current', currentVersion: '1.1.0' });
  assert.equal(app.calls.filter(([op]) => op === '-c').length, 1);
});
