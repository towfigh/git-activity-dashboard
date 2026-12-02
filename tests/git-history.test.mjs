import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { readRepository, readSummaryCommits } from '../git-history.mjs';

const exec = promisify(execFile);
const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
});

test('author filtering uses the email recorded on each commit when a mailmap is present', async t => {
  const { directory, git, write, commit } = await workingFixture(t);
  await git('config', 'log.mailmap', 'true');
  await write('original.txt', 'one\n');
  await git('add', 'original.txt');
  await commit();
  await write('.mailmap', 'Fixture <canonical@example.test> <fixture@example.test>\n');
  await git('config', 'user.email', 'canonical@example.test');
  await git('add', '.mailmap');
  await commit();

  for (const email of ['fixture@example.test', 'canonical@example.test']) {
    const { days } = await readRepository(directory, email, dateFormatter);
    assert.equal(days.reduce((sum, day) => sum + day.commits, 0), 1, email);
  }
});

test('the first commit contributes its full diff even with log.showRoot disabled', async t => {
  const { directory, git, write, commit } = await workingFixture(t);
  await git('config', 'log.showRoot', 'false');
  await write('first.txt', 'one\ntwo\n');
  await git('add', 'first.txt');
  await commit();

  const { days } = await readRepository(directory, '', dateFormatter);
  assert.equal(days.length, 1);
  assert.equal(days[0].commits, 1);
  assert.equal(days[0].added, 2);
  assert.equal(days[0].files, 1);
  assert.deepEqual(days[0].fileChanges, { added: 1, deleted: 0, updated: 0 });
});

test('file breakdown counts additions, removals and updates per commit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'git-activity-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) => exec('git', ['-C', directory, ...args], { windowsHide: true });
  const write = (path, content) => writeFile(join(directory, path), content);
  const commit = (date, author = 'Fixture <fixture@example.test>', ...args) => git(
    '-c', 'core.hooksPath=disabled-hooks', 'commit', '--quiet', '--author', author,
    '--date', date, '-m', 'fixture', ...args,
  );
  await git('init', '--quiet');
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@example.test');
  await git('config', 'core.autocrlf', 'false');
  await git('config', 'commit.gpgsign', 'false');
  assert.deepEqual((await readRepository(directory, '', dateFormatter)).days, []);

  await write('keep.txt', 'old\n');
  await write('gone.txt', 'gone\n');
  await write('old name.txt', 'rename me\n');
  await write('image.bin', Buffer.from([0, 1, 2]));
  await write('empty.txt', '');
  await git('add', '.');
  await commit('2026-11-20T12:00:00Z');

  await write('keep.txt', 'new\nextra\n');
  await rm(join(directory, 'gone.txt'));
  await rename(join(directory, 'old name.txt'), join(directory, 'new name.txt'));
  await write('image.bin', Buffer.from([0, 3, 4]));
  await git('add', '-A');
  await commit('2026-11-21T12:00:00Z');

  await write('foreign.txt', 'foreign\n');
  await git('add', '.');
  await commit('2026-11-21T15:00:00Z', 'Other <other@example.test>');

  await write('keep.txt', 'new\nextra\nagain\n');
  await git('add', '.');
  await commit('2026-11-21T18:00:00Z');
  await commit('2026-11-22T12:00:00Z', undefined, '--allow-empty');

  assert.deepEqual((await readRepository(directory, '', dateFormatter)).days, [
    {
      date: '2026-11-20', added: 3, deleted: 0, files: 5, commits: 1,
      fileChanges: { added: 5, deleted: 0, updated: 0 },
    },
    {
      date: '2026-11-21', added: 3, deleted: 2, files: 4, commits: 2,
      fileChanges: { added: 0, deleted: 1, updated: 4 },
    },
    {
      date: '2026-11-22', added: 0, deleted: 0, files: 0, commits: 1,
      fileChanges: { added: 0, deleted: 0, updated: 0 },
    },
  ]);
  assert.deepEqual((await readRepository(directory, 'other@example.test', dateFormatter)).days, [
    {
      date: '2026-11-21', added: 1, deleted: 0, files: 1, commits: 1,
      fileChanges: { added: 1, deleted: 0, updated: 0 },
    },
  ]);
});

async function workingFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'git-activity-working-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args) => exec('git', ['-C', directory, ...args], { windowsHide: true });
  const write = async (path, contents) => {
    const fullPath = join(directory, path);
    await mkdir(join(fullPath, '..'), { recursive: true });
    await writeFile(fullPath, contents);
  };
  const commit = () => git('-c', 'core.hooksPath=disabled-hooks', 'commit', '--quiet', '-m', 'fixture');
  const snapshot = async (email = '') => (await readRepository(directory, email, dateFormatter)).workingTree;
  await git('init', '--quiet', '--initial-branch=main');
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@example.test');
  await git('config', 'core.autocrlf', 'false');
  await git('config', 'commit.gpgsign', 'false');
  return { directory, git, write, commit, snapshot };
}

test('summary includes selected non-merge commit subjects by local author date and exact email', async t => {
  const { directory, git, write } = await workingFixture(t);
  const options = {
    repositories: [directory], email: '', from: '2026-11-28', through: '2026-11-28',
    dateFormatter: new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
    }),
  };
  assert.deepEqual(await readSummaryCommits(options), { commits: [], truncated: false });
  const commit = (date, subject, author = 'Fixture <fixture@example.test>') => git(
    '-c', 'core.hooksPath=disabled-hooks', 'commit', '--quiet', '--allow-empty',
    '--date', date, '--author', author, '-m', subject, '-m', 'Do not send this private commit body.',
  );
  await write('private-file.txt', 'private source file contents');
  await git('add', '.');
  await commit('2026-11-28T04:59:59Z', 'Previous day');
  await commit('2026-11-28T05:00:00Z', 'Add activity overview');
  await commit('2026-11-29T04:59:59Z', 'Support local day boundaries');
  await commit('2026-11-29T05:00:00Z', 'Next day');
  await commit('2026-11-28T17:00:00Z', 'Other feature', 'Other <other@example.test>');
  await git('checkout', '--quiet', '-b', 'side');
  await commit('2026-11-28T17:00:00Z', 'Side branch work');
  await git('checkout', '--quiet', 'main');
  const result = await readSummaryCommits({ ...options, repositories: [directory, directory] });
  assert.deepEqual(result, { commits: ['Support local day boundaries', 'Add activity overview'], truncated: false });
  assert.deepEqual(await readSummaryCommits({ ...options, email: 'OTHER@example.test' }),
    { commits: ['Other feature'], truncated: false });
});

test('summary caps subjects and includes multiple repositories when one has over 100 commits', async t => {
  const first = await workingFixture(t);
  const second = await workingFixture(t);
  const lines = [];
  for (let index = 0; index < 102; index++) {
    const subject = `Item ${index} ${'A'.repeat(220)}`;
    lines.push('commit refs/heads/main', 'committer Fixture <fixture@example.test> 1795809600 +0000',
      `data ${subject.length}`, subject, '');
  }
  const imported = exec('git', ['-C', first.directory, 'fast-import', '--quiet'], { windowsHide: true });
  imported.child.stdin.end(lines.join('\n') + '\n');
  await imported;
  await second.git('-c', 'core.hooksPath=disabled-hooks', 'commit', '--quiet', '--allow-empty',
    '--date', '2026-11-28T17:00:00Z', '-m', 'Other repository');
  const result = await readSummaryCommits({
    repositories: [first.directory, second.directory], dateFormatter,
    email: '', from: '2026-11-01', through: '2026-11-30',
  });
  assert.equal(result.commits.length, 100);
  assert.equal(result.truncated, true);
  assert.ok(result.commits.includes('Other repository'));
  assert.ok(result.commits.every(subject => subject.length <= 200));
});

test('repository user name uses trimmed Git configuration independently of author filtering', async t => {
  const { directory, git } = await workingFixture(t);
  await git('config', 'user.name', '  Configured Person  ');
  const result = await readRepository(directory, 'another.author@example.test', dateFormatter);
  assert.equal(result.userName, 'Configured Person');
  assert.equal(result.branch, 'main');
  assert.equal((await git('branch', '--show-current')).stdout.trim(), 'main');
  assert.deepEqual(result.days, []);
  assert.equal(result.workingTree.files, 0);
});

test('an absent Git user name returns an empty string without inferring an email identity', async t => {
  const { directory, git } = await workingFixture(t);
  await git('config', '--unset', 'user.name');
  const previousGlobal = process.env.GIT_CONFIG_GLOBAL;
  const previousNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
  // Isolate inherited user/system settings so this exercises Git's absent-key exit code.
  process.env.GIT_CONFIG_GLOBAL = join(directory, 'missing-global-config');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  try {
    await assert.rejects(git('config', 'user.name'), error => error.code === 1);
    const result = await readRepository(directory, '', dateFormatter);
    assert.equal(result.userName, '');
    assert.equal(result.branch, 'main');
    assert.deepEqual(result.days, []);
    assert.equal(result.workingTree.files, 0);
  } finally {
    if (previousGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previousGlobal;
    if (previousNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = previousNoSystem;
  }
});

test('working tree uses net HEAD differences and distinct paths without changing the index', async t => {
  const { directory, git, write, commit, snapshot } = await workingFixture(t);
  await write('.gitignore', 'ignored/\n*.log\n');
  await write('.gitattributes', 'forced.bin -diff\nforced.txt diff\n');
  await write('keep.txt', 'a\nb\n');
  await write('reverted.txt', 'base\n');
  await write('removed.txt', 'remove\n');
  await write('old name.txt', 'same\n');
  await write('image.bin', Buffer.from([0, 1, 2]));
  await git('add', '.');
  await commit();
  await write('keep.txt', 'a\nb\nstaged\n');
  await write('reverted.txt', 'changed\n');
  await git('add', 'keep.txt', 'reverted.txt');
  await write('keep.txt', 'a\nb\nstaged\nunstaged\n');
  await write('reverted.txt', 'base\n');
  await rm(join(directory, 'removed.txt'));
  await git('mv', 'old name.txt', 'new name.txt');
  await write('image.bin', Buffer.from([0, 3, 4]));
  await write('nested/new file.txt', 'one\ntwo');
  await write('empty.txt', '');
  await write('forced.bin', 'text classified as binary\n');
  await write('forced.txt', Buffer.from([0, 65, 10]));
  await write('ignored/secret.txt', 'ignored\n');
  await write('ignored.log', 'ignored\n');
  const indexBefore = await readFile(join(directory, '.git', 'index'));
  const result = await snapshot();
  assert.deepEqual(await readFile(join(directory, '.git', 'index')), indexBefore);
  assert.deepEqual({ ...result, entries: undefined, capturedAt: undefined }, {
    added: 5, deleted: 1, files: 9,
    fileChanges: { added: 4, deleted: 1, updated: 4 },
    staged: 3, unstaged: 4, untracked: 4, conflicted: 0,
    entries: undefined, capturedAt: undefined, unavailableFiles: 0, warnings: [],
  });
  assert.ok(Number.isFinite(Date.parse(result.capturedAt)));
  const files = new Map(result.entries.map(entry => [entry.path, entry]));
  assert.deepEqual(files.get('keep.txt'), {
    path: 'keep.txt', status: 'updated', staged: true, unstaged: true,
    untracked: false, conflicted: false, added: 2, deleted: 0, binary: false,
  });
  assert.equal(files.get('reverted.txt').added, 0);
  assert.equal(files.get('reverted.txt').deleted, 0);
  assert.equal(files.get('new name.txt').status, 'updated');
  assert.equal(files.get('new name.txt').originalPath, 'old name.txt');
  assert.equal(files.get('image.bin').binary, true);
  assert.equal(files.get('forced.bin').binary, true);
  assert.equal(files.get('forced.txt').binary, false);
  assert.equal(files.get('nested/new file.txt').added, 2);
  assert.equal(files.get('empty.txt').added, 0);
  const otherAuthor = await snapshot('nobody@example.test');
  assert.deepEqual({ ...otherAuthor, capturedAt: null }, { ...result, capturedAt: null });
});

test('working tree works before the first commit and counts staged files only once', async t => {
  const { directory, git, write, snapshot } = await workingFixture(t);
  await write('draft.txt', 'one\n');
  await write('empty.txt', '');
  await write('removed-again.txt', 'gone\n');
  await git('add', '.');
  await write('draft.txt', 'one\ntwo\n');
  await rm(join(directory, 'removed-again.txt'));
  await write('new.txt', 'untracked');
  await write('new.bin', Buffer.from([0, 1, 2]));
  const result = await snapshot();
  assert.deepEqual({ ...result, entries: undefined, capturedAt: undefined }, {
    added: 3, deleted: 0, files: 5,
    fileChanges: { added: 5, deleted: 0, updated: 0 },
    staged: 3, unstaged: 2, untracked: 2, conflicted: 0,
    entries: undefined, capturedAt: undefined, unavailableFiles: 0, warnings: [],
  });
  assert.equal(result.entries.find(entry => entry.path === 'draft.txt').added, 2);
  assert.equal(result.entries.find(entry => entry.path === 'new.bin').binary, true);
});

test('stat-only working tree changes never refresh the repository index', async t => {
  const { directory, git, write, commit, snapshot } = await workingFixture(t);
  await write('unchanged.txt', 'same contents\n');
  await git('add', '.');
  await commit();
  const changedTimestamp = new Date(Date.now() + 30000);
  await utimes(join(directory, 'unchanged.txt'), changedTimestamp, changedTimestamp);
  const before = await readFile(join(directory, '.git', 'index'));
  const result = await snapshot();
  assert.deepEqual(await readFile(join(directory, '.git', 'index')), before);
  assert.equal(result.files, 0);
});

test('a renamed file and its untracked replacement never share tracked line statistics', async t => {
  const { git, write, commit, snapshot } = await workingFixture(t);
  await write('original.txt', 'old\n');
  await git('add', '.');
  await commit();
  await git('mv', 'original.txt', 'renamed.txt');
  // The index retains the rename while the net diff sees unrelated added/deleted content.
  await write('renamed.txt', 'replacement\nnew\n');
  await write('original.txt', 'untracked\n');
  const result = await snapshot();
  assert.equal(result.files, 2);
  assert.equal(result.added, 3);
  assert.equal(result.deleted, 1);
  assert.deepEqual(result.fileChanges, { added: 1, deleted: 0, updated: 1 });
  const renamed = result.entries.find(entry => entry.path === 'renamed.txt');
  const replacement = result.entries.find(entry => entry.path === 'original.txt');
  assert.equal(renamed.added, 2);
  assert.equal(renamed.deleted, 1);
  assert.equal(replacement.added, 1);
  assert.equal(replacement.deleted, 0);
});

test('a missing author email leaves working tree available and explicitly marks history unavailable', async t => {
  const { directory, git, write, commit } = await workingFixture(t);
  await write('committed.txt', 'committed\n');
  await git('add', '.');
  await commit();
  await git('config', 'user.email', '');
  await write('untracked.txt', 'new\n');
  const result = await readRepository(directory, '', dateFormatter);
  assert.deepEqual(result.days, []);
  assert.equal(result.userName, 'Fixture');
  assert.match(result.historyError, /author email.*committed history/);
  assert.equal(result.workingTree.files, 1);
  assert.equal(result.workingTree.added, 1);
  const override = await readRepository(directory, 'fixture@example.test', dateFormatter);
  assert.equal(override.historyError, undefined);
  assert.equal(override.days.length, 1);
  assert.deepEqual(override.workingTree.entries, result.workingTree.entries);
});

test('conflicts stay visible with explicitly unavailable line counts', async t => {
  const { git, write, commit, snapshot } = await workingFixture(t);
  await write('conflict.txt', 'base\n');
  await git('add', '.');
  await commit();
  await git('checkout', '--quiet', '-b', 'other');
  await write('conflict.txt', 'other\n');
  await git('add', '.');
  await commit();
  await git('checkout', '--quiet', 'main');
  await write('conflict.txt', 'ours\n');
  await git('add', '.');
  await commit();
  await assert.rejects(git('-c', 'core.hooksPath=disabled-hooks', 'merge', 'other'), error => error.code === 1);
  const result = await snapshot();
  assert.equal(result.files, 1);
  assert.equal(result.conflicted, 1);
  assert.equal(result.staged, 0);
  assert.equal(result.unstaged, 1);
  assert.equal(result.unavailableFiles, 1);
  assert.equal(result.added, 0);
  assert.equal(result.deleted, 0);
  assert.equal(result.entries[0].added, null);
  assert.equal(result.entries[0].deleted, null);
  assert.match(result.warnings[0], /conflict/i);
});

test('large untracked files disclose unavailable counts and stay in file totals', async t => {
  const { directory, snapshot } = await workingFixture(t);
  const file = await open(join(directory, 'large.txt'), 'w');
  await file.truncate(10 * 1024 * 1024 + 1);
  await file.close();
  const result = await snapshot();
  assert.equal(result.files, 1);
  assert.equal(result.untracked, 1);
  assert.equal(result.fileChanges.added, 1);
  assert.equal(result.unavailableFiles, 1);
  assert.equal(result.entries[0].added, null);
  assert.match(result.warnings[0], /10 MiB/);
});

test('untracked symlinks count link text without reading targets outside the repository', async t => {
  const { directory, snapshot } = await workingFixture(t);
  const external = await mkdtemp(join(tmpdir(), 'git-activity-external-'));
  t.after(() => rm(external, { recursive: true, force: true }));
  const target = join(external, 'private.txt');
  await writeFile(target, 'private\n'.repeat(100));
  try {
    await symlink(target, join(directory, 'link.txt'), 'file');
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('Creating file symlinks requires Windows privileges.');
    throw error;
  }
  const result = await snapshot();
  assert.equal(result.files, 1);
  assert.equal(result.added, 1);
  assert.equal(result.entries[0].added, 1);
  assert.equal(result.unavailableFiles, 0);
});

test('NUL-delimited paths preserve tabs and newlines', { skip: process.platform === 'win32' }, async t => {
  const { git, write, commit, snapshot } = await workingFixture(t);
  const oldPath = 'old\tname\n.txt';
  const renamedPath = 'new\tname\n.txt';
  const untrackedPath = 'nested/new\tfile\n.txt';
  await write(oldPath, 'kept\n');
  await git('add', '.');
  await commit();
  await git('mv', oldPath, renamedPath);
  await write(untrackedPath, 'new\n');
  const result = await snapshot();
  assert.equal(result.files, 2);
  assert.equal(result.added, 1);
  assert.equal(result.entries[0].path, renamedPath);
  assert.equal(result.entries[0].originalPath, oldPath);
  assert.equal(result.entries[1].path, untrackedPath);
});

test('staged removal with a same-path untracked file counts only its changes from HEAD', async t => {
  const { directory, git, write, commit, snapshot } = await workingFixture(t);
  const path = 'nested/[sample] file.txt';
  await git('config', 'core.autocrlf', 'true');
  await write(path, 'first\nsecond\nthird\n');
  await write('binary.dat', Buffer.from([0, 1, 2]));
  await git('add', '.');
  await commit();
  await git('rm', '--cached', '-r', '.');
  await write(path, 'first\r\nsecond\r\nthird\r\n');
  const index = await readFile(join(directory, '.git', 'index'));
  const objects = (await git('count-objects', '-v')).stdout;

  const unchanged = await snapshot();
  assert.deepEqual(unchanged.fileChanges, { added: 0, deleted: 0, updated: 2 });
  assert.deepEqual([unchanged.added, unchanged.deleted, unchanged.staged, unchanged.untracked], [0, 0, 2, 2]);
  assert.equal(unchanged.unavailableFiles, 0);
  assert.equal(unchanged.entries.find(file => file.path === 'binary.dat').binary, true);

  await write(path, 'first\r\nreplacement\r\nextra\r\nthird\r\n');
  const edited = await snapshot();
  assert.equal(edited.unavailableFiles, 0);
  assert.deepEqual([edited.added, edited.deleted, edited.files], [2, 1, 2]);
  assert.deepEqual(edited.entries.find(file => file.path === path), {
    path, status: 'updated', staged: true, unstaged: false, untracked: true,
    conflicted: false, added: 2, deleted: 1, binary: false,
  });
  assert.deepEqual(await readFile(join(directory, '.git', 'index')), index);
  assert.equal((await git('count-objects', '-v')).stdout, objects);
});

test('a same-path replacement over the inspection limit remains an unavailable file', async t => {
  const { directory, git, write, commit, snapshot } = await workingFixture(t);
  await write('large.txt', 'old\n');
  await git('add', '.');
  await commit();
  await git('rm', '--cached', 'large.txt');
  const file = await open(join(directory, 'large.txt'), 'w');
  await file.truncate(10 * 1024 * 1024 + 1);
  await file.close();
  const result = await snapshot();
  assert.deepEqual([result.files, result.unavailableFiles, result.added, result.deleted], [1, 1, 0, 0]);
  assert.equal(result.entries[0].added, null);
  assert.equal(result.entries[0].deleted, null);
  assert.match(result.warnings[0], /10 MiB/);
});
