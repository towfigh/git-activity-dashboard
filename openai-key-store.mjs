import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

function settingsDirectory(platform) {
  const home = homedir();
  if (platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    return join(local && isAbsolute(local) ? local : join(home, 'AppData', 'Local'), 'git-activity-dashboard');
  }
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'git-activity-dashboard');
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(home, '.config'), 'git-activity-dashboard');
}

async function windowsDataProtection(bytes, protect) {
  const operation = protect ? 'Protect' : 'Unprotect';
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$data = [Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser',
    `$result = [System.Security.Cryptography.ProtectedData]::${operation}($data, $null, $scope)`,
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join('\n');
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = exec(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 65536,
  });
  // Credentials travel on the helper's private stdin/stdout, never in its arguments.
  command.child?.stdin?.on('error', () => {}); // An early helper exit is reported by execFile.
  command.child?.stdin?.end(bytes.toString('base64'));
  const { stdout } = await command;
  const encoded = stdout.trim();
  const result = Buffer.from(encoded, 'base64');
  if (!result.length || result.toString('base64') !== encoded) throw new Error('Windows data protection returned invalid data.');
  return result;
}

function validKey(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 && !/[^\x21-\x7e]/.test(value);
}

export function createOpenAiKeyStore({ platform = process.platform, directory = settingsDirectory(platform) } = {}) {
  const file = join(directory, 'openai.key');
  const windows = platform === 'win32';

  async function checkDirectory() {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || (!windows && process.getuid && stat.uid !== process.getuid())) {
      throw new Error('Invalid credential directory.');
    }
    return stat;
  }

  async function has() {
    try {
      await checkDirectory();
      await lstat(file);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw new Error('Could not check your saved OpenAI API key. Check access to your user settings.');
    }
  }

  async function read() {
    try {
      await checkDirectory();
      const handle = await open(file, constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
      let bytes;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > 16384 ||
            (!windows && process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
          throw new Error('Invalid credential file.');
        }
        bytes = await handle.readFile();
      } finally {
        await handle.close();
      }
      if (windows) bytes = await windowsDataProtection(bytes, false);
      const key = bytes.toString('utf8');
      if (!validKey(key)) throw new Error('Invalid credential data.');
      return key;
    } catch (error) {
      if (error.code === 'ENOENT' && (error.syscall === 'lstat' || error.syscall === 'open')) return '';
      throw new Error('Could not read your saved OpenAI API key. Replace or remove it in Settings.');
    }
  }

  async function write(key) {
    if (key === '') {
      try {
        await checkDirectory();
        await unlink(file);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('Could not remove the saved OpenAI API key. Check access to your user settings.');
      }
      return;
    }
    if (!validKey(key)) throw new Error('Enter a valid OpenAI API key.');

    try {
      const bytes = Buffer.from(key, 'utf8');
      const stored = windows ? await windowsDataProtection(bytes, true) : bytes;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const directoryStat = await checkDirectory();
      if (!windows && (directoryStat.mode & 0o077) !== 0) await chmod(directory, 0o700);
      const temporary = join(directory, 'openai.key.' + randomUUID());
      const handle = await open(temporary, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(stored);
        } finally {
          await handle.close();
        }
        await rename(temporary, file);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        throw error;
      }
    } catch {
      throw new Error('Could not save the OpenAI API key for this user. Check access to your user settings.');
    }
  }

  return { has, read, write };
}
