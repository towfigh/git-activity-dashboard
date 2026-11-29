import { spawn } from 'node:child_process';
import { posix, win32 } from 'node:path';

const windowsScript = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$owner = New-Object System.Windows.Forms.Form
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
try {
  $owner.ShowInTaskbar = $false
  $owner.TopMost = $true
  $owner.Opacity = 0
  $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $owner.Size = New-Object System.Drawing.Size(1, 1)
  $dialog.Description = 'Choose a Git repository folder'
  $dialog.ShowNewFolderButton = $false
  $dialog.RootFolder = [System.Environment+SpecialFolder]::Desktop
  $initialPath = $env:GIT_ACTIVITY_PICKER_INITIAL_PATH
  if ($initialPath -and [System.IO.Path]::IsPathRooted($initialPath)) {
    $dialog.SelectedPath = $initialPath
  }
  $owner.Show()
  $owner.Activate()
  $owner.BringToFront()
  $selected = $null
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    $selected = $dialog.SelectedPath
  }
  [Console]::Out.Write((@{ path = $selected } | ConvertTo-Json -Compress))
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}
`;

const macScript = `
on run argv
  activate
  set initialFolder to missing value
  if (count of argv) > 0 and item 1 of argv is not "" then
    try
      set initialFolder to POSIX file (item 1 of argv) as alias
    end try
  end if
  if initialFolder is missing value then
    set selectedFolder to choose folder with prompt "Choose a Git repository folder"
  else
    set selectedFolder to choose folder with prompt "Choose a Git repository folder" default location initialFolder
  end if
  return POSIX path of selectedFolder
end run
`;

function pickerError(message, code, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code });
}

function abortError() {
  return Object.assign(new Error('Folder selection was cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' });
}

function runHelper(spawnProcess, program, args, options, signal, timeoutMs) {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    let child;
    let timer;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let outputBytes = 0;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(result);
    };
    const stop = error => {
      if (settled) return;
      // Each helper owns its dialog directly; killing it closes that dialog as well.
      try { child?.kill('SIGKILL'); } catch { /* A helper may already have exited. */ }
      finish(error);
    };
    const abort = () => stop(abortError());
    try {
      child = spawnProcess(program, args, {
        ...options, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.once('error', error => finish(error));
      child.once('close', (code, signal) => finish(null, { code, signal, stdout, stderr }));
      for (const [stream, collect] of [
        [child.stdout, chunk => { stdout += chunk; }],
        [child.stderr, chunk => { stderr += chunk; }],
      ]) {
        stream.setEncoding('utf8');
        stream.on('data', chunk => {
          if (settled) return;
          outputBytes += Buffer.byteLength(chunk);
          if (outputBytes > 256 * 1024) {
            stop(pickerError('The folder chooser returned too much data. Paste a folder path instead.',
              'FOLDER_PICKER_OUTPUT'));
          } else collect(chunk);
        });
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) return abort();
      timer = setTimeout(() => stop(pickerError(
        'Folder selection timed out. Choose a folder again or paste its path.', 'FOLDER_PICKER_TIMEOUT',
      )), timeoutMs);
    } catch (error) {
      stop(error);
    }
  });
}

export function createFolderPicker({
  platform = process.platform, spawnProcess = spawn, environment = process.env, timeoutMs = 300000,
} = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('Folder picker timeout must be positive.');
  return async function pickFolder({ initialPath = '', signal } = {}) {
    if (typeof initialPath !== 'string' || initialPath.includes('\0')) {
      throw new TypeError('The initial folder path must be a string without NUL characters.');
    }
    if (signal?.aborted) throw abortError();
    const path = platform === 'win32' ? win32 : posix;
    const initial = path.isAbsolute(initialPath) ? initialPath : '';
    const env = { ...environment };
    let commands;
    if (platform === 'win32') {
      env.GIT_ACTIVITY_PICKER_INITIAL_PATH = initial;
      commands = [['powershell.exe', [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden',
        '-EncodedCommand', Buffer.from(windowsScript, 'utf16le').toString('base64'),
      ]]];
    } else if (platform === 'darwin') {
      commands = [['osascript', ['-e', macScript, initial]]];
    } else if (platform === 'linux') {
      const start = initial || environment.HOME || '/';
      commands = [
        ['zenity', ['--file-selection', '--directory', '--title=Choose a Git repository folder',
          `--filename=${start.endsWith('/') ? start : `${start}/`}`]],
        ['kdialog', ['--getexistingdirectory', start, '--title', 'Choose a Git repository folder']],
      ];
    } else {
      throw pickerError('Folder selection is unavailable on this system. Paste a folder path instead.',
        'FOLDER_PICKER_UNAVAILABLE');
    }

    let result;
    for (const [program, args] of commands) {
      try {
        result = await runHelper(spawnProcess, program, args, { env }, signal, timeoutMs);
        break;
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        if (error.name === 'AbortError' || error.code?.startsWith('FOLDER_PICKER_')) throw error;
        throw pickerError('Unable to open the folder chooser. Paste a folder path instead.',
          'FOLDER_PICKER_FAILED', error);
      }
    }
    if (!result) {
      throw pickerError('No native folder chooser is available. Paste a folder path instead.',
        'FOLDER_PICKER_UNAVAILABLE');
    }
    if (platform === 'linux' && result.code === 1) return null;
    if (platform === 'darwin' && result.code === 1 && /\(-128\)/.test(result.stderr)) return null;
    if (result.code !== 0 || result.signal) {
      throw pickerError('Unable to open the folder chooser. Paste a folder path instead.', 'FOLDER_PICKER_FAILED');
    }
    let selected;
    if (platform === 'win32') {
      try {
        selected = JSON.parse(result.stdout.replace(/^\uFEFF/, '')).path;
      } catch (error) {
        throw pickerError('The folder chooser returned an invalid selection. Paste a folder path instead.',
          'FOLDER_PICKER_OUTPUT', error);
      }
      if (selected === null) return null;
    } else {
      // Remove only the helper's final newline: spaces/newlines can be part of POSIX folder names.
      selected = result.stdout.replace(/\r?\n$/, '');
    }
    if (typeof selected !== 'string' || selected.includes('\0') || !path.isAbsolute(selected)) {
      throw pickerError('The folder chooser did not return an absolute path. Paste a folder path instead.',
        'FOLDER_PICKER_OUTPUT');
    }
    return selected;
  };
}

export const pickFolder = createFolderPicker();
