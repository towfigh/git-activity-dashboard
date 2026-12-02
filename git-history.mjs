import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readlink, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function git(cwd, ...args) {
  return gitInput(cwd, undefined, args);
}

async function gitInput(cwd, input, args, environment, deadline = Infinity) {
  const timeout = Math.min(120_000, deadline - Date.now());
  if (timeout <= 0) throw new Error('the file inspection limit was reached');
  // Diff's automatic stat refresh can write the index even with optional locks disabled.
  const command = exec('git', ['-c', 'diff.autoRefreshIndex=false', '-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    windowsHide: true,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: '0',
      GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1',
      ...environment,
    },
  });
  command.child.stdin.end(input);
  const { stdout } = await command;
  return stdout;
}

function readStatus(source) {
  const entries = new Map();
  const tokens = source.split('\0');
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    const code = token.slice(0, 2);
    const path = token.slice(3);
    const untracked = code === '??';
    const conflicted = code.includes('U') || code === 'AA' || code === 'DD';
    const renamed = /[RC]/.test(code);
    const originalPath = renamed ? tokens[++index] : undefined;
    const entry = {
      path,
      status: conflicted || renamed ? 'updated' : untracked || code.includes('A') ? 'added'
        : code.includes('D') ? 'deleted' : 'updated',
      staged: !untracked && !conflicted && code[0] !== ' ',
      unstaged: !untracked && (conflicted || code[1] !== ' '),
      untracked, conflicted, added: 0, deleted: 0, binary: false,
    };
    if (originalPath) entry.originalPath = originalPath;
    const existing = entries.get(path);
    if (existing) {
      // A staged deletion can coexist with an untracked replacement at the same path.
      existing.status = 'updated';
      for (const key of ['staged', 'unstaged', 'untracked', 'conflicted']) existing[key] ||= entry[key];
    } else {
      entries.set(path, entry);
    }
  }
  return [...entries.values()];
}

function readDiff(source) {
  const statistics = new Map();
  const tokens = source.split('\0');
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (!token) continue;
    const match = token.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!match) throw new Error('Git returned an unreadable working tree statistic.');
    const [, added, deleted, path] = match;
    const changedPath = path || tokens[index + 2];
    if (!path) index += 2;
    statistics.set(changedPath, {
      added: added === '-' ? 0 : Number(added),
      deleted: deleted === '-' ? 0 : Number(deleted),
      binary: added === '-' || deleted === '-',
    });
  }
  return statistics;
}

const maxFileBytes = 10 * 1024 * 1024;
const maxSnapshotBytes = 64 * 1024 * 1024;
const maxContentReads = 1000;

async function compareReplacement(root, head, path, contents, symlink, attribute, deadline) {
  // Let Git normalize the captured bytes just as it would for a tracked path. Keep the
  // resulting blob outside the repository and diff it without reopening the working file.
  const objects = await mkdtemp(join(tmpdir(), 'git-activity-blobs-'));
  try {
    const blob = (await gitInput(root, contents, ['hash-object', '-w', '--stdin',
      symlink ? '--no-filters' : `--path=${path}`], { GIT_OBJECT_DIRECTORY: objects }, deadline)).trim();
    const alternates = [JSON.stringify(objects), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean);
    const args = ['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z'];
    if (attribute === 'set') args.push('--text');
    const diff = await gitInput(root, undefined, [...args, `${head}:${path}`, blob, '--'],
      { GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates.join(delimiter) }, deadline);
    return readDiff(diff).values().next().value || { added: 0, deleted: 0, binary: false };
  } finally {
    await rm(objects, { recursive: true, force: true });
  }
}

async function readNewFile(root, path, attribute, budget, replacedHead) {
  function measure(contents, symlink = false) {
    const binary = !symlink && attribute !== 'set' && contents.subarray(0, 8000).includes(0);
    if (replacedHead && !binary) {
      return compareReplacement(root, replacedHead, path, contents, symlink, attribute, budget.deadline);
    }
    return { added: binary ? 0 : countLines(contents), deleted: 0, binary };
  }
  if (budget.reads++ >= maxContentReads || Date.now() > budget.deadline) {
    throw new Error('the file inspection limit was reached');
  }
  const fullPath = resolve(root, path);
  const localPath = relative(root, fullPath);
  if (!localPath || isAbsolute(localPath) || localPath === '..' || localPath.startsWith(`..${sep}`)) {
    throw new Error('the path is outside the repository');
  }
  let parent = root;
  for (const part of localPath.split(sep).slice(0, -1)) {
    parent = join(parent, part);
    const info = await lstat(parent);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('a parent folder is a symbolic link');
  }
  const before = await lstat(fullPath);
  if (before.isSymbolicLink()) {
    // Git records the link target string, never the target file's contents.
    const target = await readlink(fullPath, 'buffer');
    return measure(target, true);
  }
  if (!before.isFile()) throw new Error('the path is not a regular file');
  if (attribute === 'unset') return { added: 0, deleted: 0, binary: true };
  if (before.size > maxFileBytes) throw new Error('the file exceeds the 10 MiB inspection limit');
  if (before.size > maxSnapshotBytes - budget.bytes) throw new Error('the 64 MiB inspection limit was reached');

  const file = await open(fullPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino) {
      throw new Error('the file changed while it was being opened');
    }
    const chunks = [];
    let length = 0;
    while (true) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, maxFileBytes - length + 1));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      length += bytesRead;
      budget.bytes += bytesRead;
      if (length > maxFileBytes || budget.bytes > maxSnapshotBytes || Date.now() > budget.deadline) {
        throw new Error('the file inspection limit was reached');
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }
    return measure(Buffer.concat(chunks, length));
  } finally {
    await file.close();
  }
}

function countLines(contents) {
  let count = contents.length && contents.at(-1) !== 10 ? 1 : 0;
  for (const byte of contents) if (byte === 10) count++;
  return count;
}

async function readWorkingTree(root, head) {
  const capturedAt = new Date().toISOString();
  const [status, diff] = await Promise.all([
    git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--renames', '--ignore-submodules=none'),
    head ? git(root, 'diff', '--no-ext-diff', '--no-textconv', '--find-renames', '--numstat', '-z',
      '--ignore-submodules=none', head, '--') : '',
  ]);
  const entries = readStatus(status);
  const statistics = readDiff(diff);
  const contentEntries = entries.filter(entry => !entry.conflicted && (entry.untracked || !head));
  const attributes = new Map();
  if (contentEntries.length) {
    const paths = contentEntries.slice(0, maxContentReads).map(entry => entry.path);
    const tokens = (await gitInput(root, `${paths.join('\0')}\0`, ['check-attr', '-z', '--stdin', 'diff'])).split('\0');
    for (let index = 0; index + 2 < tokens.length; index += 3) attributes.set(tokens[index], tokens[index + 2]);
  }
  const canonicalRoot = contentEntries.length ? await realpath(root) : root;
  const budget = { bytes: 0, reads: 0, deadline: Date.now() + 10000 };
  const warnings = new Set();
  const consumedStatistics = new Set();
  for (const entry of entries) {
    const unavailable = reason => {
      entry.added = null;
      entry.deleted = null;
      entry.binary = null;
      entry.unavailableReason = reason;
      warnings.add(reason);
    };
    if (entry.conflicted) {
      unavailable('Unresolved conflicts have no complete line count.');
      continue;
    }
    const trackedPaths = entry.untracked ? [] : [entry.path, entry.originalPath].filter(Boolean);
    for (const path of trackedPaths) {
      const stat = statistics.get(path);
      if (stat && !consumedStatistics.has(path)) {
        entry.added += stat.added;
        entry.deleted += stat.deleted;
        entry.binary ||= stat.binary;
        consumedStatistics.add(path);
      }
    }
    if (!entry.untracked && head) continue;
    try {
      const replacedHead = entry.staged && entry.untracked ? head : undefined;
      const stat = await readNewFile(canonicalRoot, entry.path, attributes.get(entry.path), budget, replacedHead);
      entry.added += stat.added;
      entry.deleted += stat.deleted;
      entry.binary ||= stat.binary;
    } catch (error) {
      // A staged addition removed again before the first commit has no net content.
      if (!head && !entry.untracked && error.code === 'ENOENT') continue;
      const reason = error.code ? `the file could not be read (${error.code})` : error.message;
      unavailable(`Some file line counts are unavailable because ${reason}.`);
    }
  }
  const snapshot = {
    added: 0, deleted: 0, files: entries.length,
    fileChanges: { added: 0, deleted: 0, updated: 0 },
    staged: 0, unstaged: 0, untracked: 0, conflicted: 0,
    entries, capturedAt, unavailableFiles: 0, warnings: [...warnings],
  };
  for (const entry of entries) {
    snapshot.added += entry.added || 0;
    snapshot.deleted += entry.deleted || 0;
    snapshot.fileChanges[entry.status]++;
    for (const key of ['staged', 'unstaged', 'untracked', 'conflicted']) if (entry[key]) snapshot[key]++;
    if (entry.added === null || entry.deleted === null) snapshot.unavailableFiles++;
  }
  return snapshot;
}

function readDays(log, email, dateFormatter) {
  const days = new Map();
  const tokens = log.split('\0');
  let day;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].replace(/^[\r\n]+/, '');
    if (!token) continue;
    if (token.startsWith('COMMIT\t')) {
      const [, seconds, author] = token.split('\t');
      day = undefined;
      if (author.toLowerCase() !== email.toLowerCase()) continue;
      const date = dateFormatter.format(new Date(Number(seconds) * 1000));
      day = days.get(date);
      if (!day) {
        day = {
          date, added: 0, deleted: 0, paths: new Set(), commits: 0,
          fileChanges: { added: 0, deleted: 0, updated: 0 },
        };
        days.set(date, day);
      }
      day.commits++;
      continue;
    }

    const rawStatus = token.match(/^:\d{6} \d{6} [a-f0-9]+ [a-f0-9]+ ([A-Z])\d*$/)?.[1];
    if (rawStatus) {
      // Raw records have one following path, or two for a copy or rename.
      index += rawStatus === 'C' || rawStatus === 'R' ? 2 : 1;
      if (day) {
        if (rawStatus === 'A') day.fileChanges.added++;
        else if (rawStatus === 'D') day.fileChanges.deleted++;
        else day.fileChanges.updated++;
      }
      continue;
    }

    const stat = token.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!stat) throw new Error('Git returned an unreadable file statistic.');
    const [, added, deleted, path] = stat;
    // A rename is followed by its source and destination as separate NUL-terminated fields.
    const changedPath = path || tokens[index + 2];
    if (!path) index += 2;
    if (!day) continue;
    day.added += added === '-' ? 0 : Number(added);
    day.deleted += deleted === '-' ? 0 : Number(deleted);
    day.paths.add(changedPath);
  }

  return Array.from(days.values(), ({ date, added, deleted, paths, commits, fileChanges }) => ({
    date, added, deleted, files: paths.size, commits, fileChanges,
  })).sort((left, right) => left.date.localeCompare(right.date));
}

// Git uses exit code 1 for a missing config key or an unborn HEAD.
async function optionalGitValue(root, ...args) {
  return (await git(root, ...args).catch(error => {
    if (error.code === 1) return '';
    throw error;
  })).trim();
}

const maxSummaryCommits = 100;

export async function readSummaryCommits({ repositories, email, dateFormatter, from, through }) {
  const groups = new Map();
  for (const directory of repositories) {
    const root = (await git(resolve(directory), 'rev-parse', '--show-toplevel')).trim();
    if (groups.has(root)) continue;
    const subjects = [];
    groups.set(root, subjects);
    const author = email || await optionalGitValue(root, 'config', 'user.email');
    if (!author) throw new Error('Set a Git author email to summarize committed history.');
    const head = await optionalGitValue(root, 'rev-parse', '--quiet', '--verify', 'HEAD');
    if (!head) continue;
    // Git's --since and --until use committer timestamps. The dashboard uses author dates.
    const log = await git(root, 'log', '--no-patch', '--no-merges', '--no-notes', '--no-show-signature',
      '--no-decorate', '--no-use-mailmap', '--fixed-strings', '--regexp-ignore-case', '-z',
      '--format=%at%x00%ae%x00%s', `--author=<${author}>`, head, '--');
    const fields = log.split('\0');
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (fields[index + 1].toLowerCase() !== author.toLowerCase()) continue;
      const day = dateFormatter.format(new Date(Number(fields[index]) * 1000));
      if (day < from || day > through) continue;
      const subject = fields[index + 2].replace(/[\p{Cc}\s]+/gu, ' ').trim();
      if (subject) subjects.push(subject.match(/^.{1,200}/su)[0]);
      if (subjects.length > maxSummaryCommits) break;
    }
  }
  // Interleave repositories so a busy project cannot consume the entire request.
  const commits = [];
  const available = [...groups.values()];
  const total = available.reduce((count, subjects) => count + subjects.length, 0);
  for (let index = 0; commits.length < Math.min(total, maxSummaryCommits); index++) {
    for (const subjects of available) {
      if (subjects[index]) commits.push(subjects[index]);
      if (commits.length === maxSummaryCommits) break;
    }
  }
  return { commits, truncated: total > commits.length };
}

export async function readRepository(directory, authorOverride, dateFormatter) {
  const root = (await git(resolve(directory), 'rev-parse', '--show-toplevel')).trim();
  const branch = (await git(root, 'branch', '--show-current')).trim() || 'Detached HEAD';
  const userName = await optionalGitValue(root, 'config', 'user.name');
  const repository = { root, name: basename(root), branch, userName, days: [] };
  const email = authorOverride || await optionalGitValue(root, 'config', 'user.email');
  if (!email) {
    repository.historyError = 'Set a Git author email or enter one in the dashboard to load committed history.';
  }

  const head = await optionalGitValue(root, 'rev-parse', '--quiet', '--verify', 'HEAD');
  if (head && email) {
    const log = await git(root, 'log', '--root', '--no-merges', '--no-use-mailmap', '--no-ext-diff',
      '--no-textconv', '--find-renames', '--fixed-strings', '--regexp-ignore-case', '--raw', '--numstat', '-z',
      '--format=%x00COMMIT%x09%at%x09%ae', `--author=<${email}>`, head, '--');
    repository.days = readDays(log, email, dateFormatter);
  }
  repository.workingTree = await readWorkingTree(root, head);
  return repository;
}
