import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const appName = 'git-activity-dashboard';
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const cacheMs = 15 * 60_000;

async function runGit(project, ...args) {
  const { stdout } = await exec('git', ['-C', project, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GIT_OPTIONAL_LOCKS: '0' },
  });
  return stdout.trimEnd();
}

function newer(left, right) {
  const a = left.split('.').map(BigInt);
  const b = right.split('.').map(BigInt);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

function latestRelease(refs, installed) {
  // An annotated tag has both a tag-object ID and a peeled commit ID.
  const tags = new Map();
  for (const line of refs.split(/\r?\n/)) {
    const ref = /^([a-f0-9]{40}(?:[a-f0-9]{24})?)\trefs\/tags\/v([\d.]+)(\^\{\})?$/.exec(line);
    if (!ref) continue;
    const [, revision, version, peeled] = ref;
    if (stableVersion.test(version) && (peeled || !tags.has(version))) tags.set(version, revision);
  }
  let latest = installed;
  for (const version of tags.keys()) if (newer(version, latest)) latest = version;
  return latest === installed ? null : { version: latest, revision: tags.get(latest) };
}

export function createUpdater(project, git = (...args) => runGit(project, ...args)) {
  let cached;
  let checking;
  let applying;

  async function inspect() {
    let currentVersion;
    const status = (state, message) => ({ state, currentVersion, message });
    try {
      const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
      currentVersion = manifest.version;
      if (manifest.name !== appName || !stableVersion.test(currentVersion)) {
        return status('blocked', 'The installed dashboard has no recognized release version.');
      }
      const marker = await lstat(join(project, '.git')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      const cloneHint = 'To enable updates, clone the public dashboard repository once and start the app from that folder.';
      if (!marker) return status('unmanaged', cloneHint);
      const root = await git('rev-parse', '--show-toplevel');
      if (relative(await realpath(project), await realpath(root)) !== '') return status('unmanaged', cloneHint);
      if (!await git('remote', 'get-url', 'origin').catch(() => '')) {
        return status('unmanaged', 'This dashboard clone needs its release repository configured as origin.');
      }
      let refs;
      try {
        refs = await git('ls-remote', '--tags', 'origin', 'refs/tags/v*');
      } catch {
        return status('offline', 'Could not check the dashboard release repository. Try again when it is reachable.');
      }
      const release = latestRelease(refs, currentVersion);
      if (!release) return status('current', 'You have the latest available dashboard version.');
      const problem = await localChanges();
      if (problem) return { ...status('blocked', problem), ...release };
      return { state: 'available', currentVersion, ...release };
    } catch {
      return status('blocked', 'Could not read the dashboard installation. Check that Git is installed and the folder is accessible.');
    }
  }

  async function localChanges() {
    const branch = await git('symbolic-ref', '--quiet', 'HEAD').catch(() => '');
    if (!branch) return 'Switch the dashboard clone to a local branch before updating.';
    // Unrelated untracked settings may stay. The final merge protects colliding files, including ignored ones.
    const changes = await git('status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none');
    if (changes) return 'Save or commit changes in the dashboard clone before updating.';
  }

  async function check({ force = false } = {}) {
    if (applying) {
      const result = await applying;
      if (result.state === 'updated') return { state: 'current', currentVersion: result.version };
      return result;
    }
    if (checking) return checking;
    if (!force && cached && Date.now() < cached.expires) return cached.result;
    checking = inspect().then(result => {
      cached = { result, expires: Date.now() + (result.state === 'offline' ? 60_000 : cacheMs) };
      return result;
    }).finally(() => { checking = undefined; });
    return checking;
  }

  async function install(request) {
    // Re-read origin on click. Only use a ref discovered from that origin for Git operations.
    if (checking) await checking;
    const release = await inspect();
    if (release.state !== 'available') return release;
    const { currentVersion, version, revision } = release;
    const blocked = message => ({ state: 'blocked', currentVersion, message });
    if (request?.version !== version || request?.revision !== revision) {
      return blocked('The available release changed. Check for updates again.');
    }
    try {
      await git('fetch', '--no-tags', '--no-recurse-submodules', 'origin', `refs/tags/v${version}`);
      const fetched = await git('rev-parse', '--verify', 'FETCH_HEAD^{commit}');
      if (fetched !== revision) return blocked('The release tag changed. Check for updates again.');
      const manifest = JSON.parse(await git('show', `${revision}:package.json`));
      if (manifest.name !== appName || manifest.version !== version) {
        return blocked('The release package does not match its dashboard tag.');
      }
      const head = await git('rev-parse', '--verify', 'HEAD');
      if (head === revision) return blocked('The installed version does not match the checked-out release.');
      try {
        await git('merge-base', '--is-ancestor', head, revision);
      } catch {
        return blocked('The dashboard branch has diverged from this release. Resolve it in Git before updating.');
      }
      const problem = await localChanges();
      if (problem) return blocked(problem);
      await git('-c', 'merge.autoStash=false', 'merge', '--ff-only', '--no-overwrite-ignore', '--no-edit', revision);
      if (await git('rev-parse', '--verify', 'HEAD') !== revision) {
        return blocked('The dashboard branch changed during the update. Check its version in Git.');
      }
      return { state: 'updated', currentVersion: version, version, revision };
    } catch {
      return blocked('Git could not complete the update. Check the connection and the dashboard folder for files that would be overwritten, then try again.');
    }
  }

  function apply(request) {
    if (applying) return Promise.resolve({ state: 'blocked', currentVersion: cached?.result.currentVersion,
      message: 'A dashboard update is already running.' });
    applying = install(request).finally(() => { applying = undefined; cached = undefined; });
    return applying;
  }
  return { check, apply };
}
