import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getPetStartupLnkPath,
  getPetStartupVbsPath,
  getStartupLnkPath,
  getStartupVbsPath,
} from './install-startup.mjs';

function resolveDefaultDataDir(env = process.env) {
  const appData = env.ANTIGRAVITY_APP_DATA_DIR || join(env.USERPROFILE || env.HOME || homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'gemini-cat-powertools');
}

function resolveDefaultPluginDir(env = process.env) {
  return join(env.USERPROFILE || env.HOME || homedir(), '.gemini', 'config', 'plugins', 'gemini-cat-powertools');
}

const PID_IDENTITY_PATTERNS = {
  'quota-watcher.pid': /quotaWatcher\.mjs/i,
  'desktop-pet.pid': /gemini_cat_pet\.py/i,
  'sidecar.pid': /server\.mjs/i,
};

export function isSafePurgeDir(dirPath, env = process.env) {
  if (typeof dirPath !== 'string' || !dirPath.trim()) return false;
  const abs = resolve(dirPath);
  const norm = (p) => resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const nAbs = norm(abs);
  const root = norm(parse(abs).root);
  if (!nAbs || nAbs === root) return false;
  const forbiddenExact = [
    homedir(),
    env.USERPROFILE,
    env.HOME,
    tmpdir(),
    env.TEMP,
    env.TMP,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.PROGRAMFILES,
    env['PROGRAMFILES(X86)'],
    env.WINDIR,
    env.SystemRoot,
    '/home',
    '/Users',
    '/tmp',
    '/var',
    '/etc',
    '/usr',
    '/opt',
  ].filter(Boolean).map(norm);
  if (forbiddenExact.includes(nAbs)) return false;
  // Also refuse direct parent of homedir or filesystem root.
  if (norm(dirname(abs)) === root) return false;
  return true;
}

function matchesExpectedProcess(pid, pidFileName) {
  const pattern = PID_IDENTITY_PATTERNS[pidFileName];
  if (!pattern) return false;
  if (process.platform !== 'win32') {
    try {
      const res = spawnSync('ps', ['-p', String(pid), '-o', 'args='], {
        encoding: 'utf8',
        timeout: 4000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      if (res.status !== 0) return false;
      const cmdLine = String(res.stdout || '').trim();
      return Boolean(cmdLine && pattern.test(cmdLine));
    } catch {
      return false;
    }
  }
  try {
    const res = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-Command',
        '$p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$env:GCP_TARGET_PID) -ErrorAction SilentlyContinue; if ($p) { $p.CommandLine }',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        env: { ...process.env, GCP_TARGET_PID: String(pid) },
      },
    );
    if (res.status !== 0) return false;
    const cmdLine = String(res.stdout || '').trim();
    if (!cmdLine) return false;
    return pattern.test(cmdLine);
  } catch {
    return false;
  }
}

function stopPidFileProcess(pidPath, pidFileName = '') {
  if (!existsSync(pidPath)) return false;
  try {
    const raw = readFileSync(pidPath, 'utf8').trim();
    const pid = Number.parseInt(raw.split(':')[0] || '', 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
      rmSync(pidPath, { force: true });
      return false;
    }
    if (!matchesExpectedProcess(pid, pidFileName)) {
      rmSync(pidPath, { force: true });
      return false;
    }
    try {
      process.kill(pid);
      rmSync(pidPath, { force: true });
      return true;
    } catch {
      rmSync(pidPath, { force: true });
      return false;
    }
  } catch {
    return false;
  }
}

export function uninstallStartup(
  vbsPath = getStartupVbsPath(),
  {
    includePet = true,
    petVbsPath = getPetStartupVbsPath(),
    lnkPath = getStartupLnkPath(),
    petLnkPath = getPetStartupLnkPath(),
    stopProcesses = false,
    purge = false,
    dataDir = resolveDefaultDataDir(),
    pluginDir = resolveDefaultPluginDir(),
  } = {},
) {
  const removedFiles = [];
  const removeIfExists = (p) => {
    if (p && existsSync(p)) {
      rmSync(p, { force: true });
      removedFiles.push(p);
      return true;
    }
    return false;
  };

  const removed = removeIfExists(vbsPath) | removeIfExists(lnkPath);
  let petRemoved = false;
  if (includePet) {
    petRemoved = Boolean(removeIfExists(petVbsPath) | removeIfExists(petLnkPath));
  }

  const stoppedPids = [];
  if (stopProcesses || purge) {
    for (const pidFile of ['quota-watcher.pid', 'desktop-pet.pid', 'sidecar.pid']) {
      const p = join(dataDir, pidFile);
      if (stopPidFileProcess(p, pidFile)) stoppedPids.push(pidFile);
    }
  }

  const purgedDirs = [];
  if (purge) {
    for (const dir of [pluginDir, dataDir]) {
      if (!dir) continue;
      if (!isSafePurgeDir(dir)) {
        throw new Error(`Refusing to purge unsafe directory: ${dir}`);
      }
      if (existsSync(dir)) {
        rmSync(dir, { recursive: true, force: true });
        purgedDirs.push(dir);
      }
    }
  }

  return {
    removed: Boolean(removed),
    path: vbsPath,
    lnkPath,
    petRemoved,
    petPath: petVbsPath,
    petLnkPath,
    removedFiles,
    stoppedPids,
    purgedDirs,
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const args = new Set(process.argv.slice(2));
  const purge = args.has('--purge');
  const stopProcesses = purge || args.has('--stop');
  const res = uninstallStartup(undefined, { stopProcesses, purge });
  if (res.removedFiles.length > 0) {
    for (const f of res.removedFiles) console.log(`Removed Windows Startup item: ${f}`);
  } else {
    console.log(`No Windows Startup scripts/shortcuts found at: ${res.path} / ${res.lnkPath}`);
  }
  if (res.stoppedPids.length > 0) {
    console.log(`Stopped background processes for: ${res.stoppedPids.join(', ')}`);
  }
  if (res.purgedDirs.length > 0) {
    console.log(`Purged plugin/data directories: ${res.purgedDirs.join(', ')}`);
  }
}
