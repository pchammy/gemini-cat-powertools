import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function getStartupDir(env = process.env) {
  const appData = env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function getStartupVbsPath(env = process.env) {
  return join(getStartupDir(env), 'GeminiCatQuotaWatcher.vbs');
}

export function getPetStartupVbsPath(env = process.env) {
  return join(getStartupDir(env), 'GeminiCatDesktopPet.vbs');
}

export function getStartupLnkPath(env = process.env) {
  return join(getStartupDir(env), 'GeminiCatQuotaWatcher.lnk');
}

export function getPetStartupLnkPath(env = process.env) {
  return join(getStartupDir(env), 'GeminiCatDesktopPet.lnk');
}

export function resolveDesktopPetLauncherPath(repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  return join(repoRoot, 'desktop', 'gemini_cat_pet.py');
}

export function resolveDeployedWatcherPath(env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  return join(
    home,
    '.gemini',
    'config',
    'plugins',
    'gemini-cat-powertools',
    'sidecars',
    'cat_panel',
    'quotaWatcher.mjs',
  );
}

function normalizePathForCompare(p) {
  return resolve(String(p || '')).replace(/[\\/]+$/, '').toLowerCase();
}

function isInsideDir(filePath, dirPath) {
  if (!dirPath) return false;
  const f = normalizePathForCompare(filePath);
  const d = normalizePathForCompare(dirPath);
  return f === d || f.startsWith(`${d}\\`) || f.startsWith(`${d}/`);
}

function quoteWinArg(value) {
  const s = String(value || '');
  return `"${s.replace(/"/g, '')}"`;
}

export function isTrustedPythonwPath(
  candidate,
  { env = process.env, cwd = process.cwd(), allowRepoVenv = false } = {},
) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  if (!isAbsolute(candidate)) return false;
  const abs = resolve(candidate);
  if (basename(abs).toLowerCase() !== 'pythonw.exe') return false;
  if (/\\microsoft\\windowsapps\\pythonw\.exe$/i.test(abs)) return false;
  if (!existsSync(abs)) return false;
  try {
    if (!statSync(abs).isFile()) return false;
  } catch {
    return false;
  }
  const blockedDirs = [tmpdir(), env.TEMP, env.TMP, join(env.USERPROFILE || homedir(), 'Downloads'), join(env.USERPROFILE || homedir(), 'Desktop')].filter(Boolean);
  if (blockedDirs.some((dir) => isInsideDir(abs, dir))) return false;
  if (/\\users\\public\\/i.test(abs)) return false;
  if (!allowRepoVenv && isInsideDir(abs, cwd)) return false;
  return true;
}

function hasPyQt6(pythonwPath) {
  try {
    const pyExe = join(dirname(pythonwPath), 'python.exe');
    const probeExe = existsSync(pyExe) ? pyExe : pythonwPath;
    const res = spawnSync(probeExe, ['-c', 'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec("PyQt6") else 1)'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function detectPythonwExecutable(
  repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  { env = process.env, cwd = process.cwd() } = {},
) {
  const candidates = [
    join(repoRoot, '.venv', 'Scripts', 'pythonw.exe'),
    join(repoRoot, 'venv', 'Scripts', 'pythonw.exe'),
    join(repoRoot, 'desktop', '.venv', 'Scripts', 'pythonw.exe'),
  ];
  for (const cand of candidates) {
    if (isTrustedPythonwPath(cand, { env, cwd, allowRepoVenv: true })) return resolve(cand);
  }
  if (process.platform === 'win32') {
    const trustedHits = [];
    const seen = new Set();
    const recordHit = (p) => {
      const key = normalizePathForCompare(p);
      if (seen.has(key)) return;
      if (isTrustedPythonwPath(p, { env, cwd })) {
        seen.add(key);
        trustedHits.push(resolve(p));
      }
    };
    // 1. Prefer Windows Python Launcher (registry-backed, immune to PATH hijack)
    for (const selector of ['-3.12', '-3.13', '-3.11', '-3']) {
      try {
        const res = spawnSync('py', [selector, '-c', 'import sys; print(sys.executable)'], {
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5000,
        });
        if (res.status === 0) {
          const pyExe = String(res.stdout || '').trim().split(/\r?\n/)[0];
          if (pyExe) {
            recordHit(join(dirname(pyExe), 'pythonw.exe'));
          }
        }
      } catch {}
    }
    // 2. Fallback to PATH lookup strictly filtered against untrusted/temp/cwd dirs
    try {
      const res = spawnSync('where.exe', ['pythonw.exe'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (res.status === 0) {
        const lines = String(res.stdout || '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        for (const line of lines) recordHit(line);
      }
    } catch {}
    const withQt = trustedHits.find((p) => hasPyQt6(p));
    if (withQt) return withQt;
    if (trustedHits.length > 0) return trustedHits[0];
  }
  return '';
}

function createWindowsShortcut({ shortcutPath, targetPath, args = '', workingDir = '', description = '' }) {
  mkdirSync(dirname(shortcutPath), { recursive: true });
  // Pass all fields via environment variables (no string interpolation of paths in PS script).
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    '$ws = New-Object -ComObject WScript.Shell',
    '$sc = $ws.CreateShortcut($env:GCP_SC_PATH)',
    '$sc.TargetPath = $env:GCP_SC_TARGET',
    '$sc.Arguments = $env:GCP_SC_ARGS',
    'if ($env:GCP_SC_CWD) { $sc.WorkingDirectory = $env:GCP_SC_CWD }',
    'if ($env:GCP_SC_DESC) { $sc.Description = $env:GCP_SC_DESC }',
    '$sc.WindowStyle = 7',
    '$sc.Save()',
  ].join('; ');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript],
    {
      windowsHide: true,
      encoding: 'utf8',
      env: {
        ...process.env,
        GCP_SC_PATH: shortcutPath,
        GCP_SC_TARGET: targetPath,
        GCP_SC_ARGS: args,
        GCP_SC_CWD: workingDir,
        GCP_SC_DESC: description,
      },
    },
  );
  if (res.status !== 0) {
    throw new Error(`Failed to create startup shortcut (${shortcutPath}): ${String(res.stderr || res.stdout || '').trim()}`);
  }
}

export const DEFAULT_STARTUP_INTERVAL_MS = 5_400_000;

/**
 * @deprecated Legacy VBScript helper retained for backward compatibility with unit tests.
 * Prefer Windows `.lnk` shortcuts via installStartup({ useLegacyVbs: false }).
 */
export function buildStartupVbsContent(
  watcherScriptPath = resolveDeployedWatcherPath(),
  intervalMs = DEFAULT_STARTUP_INTERVAL_MS,
  { nodePath = process.execPath } = {},
) {
  const escapedNode = String(nodePath || process.execPath).replace(/"/g, '""');
  const escapedWatcher = String(watcherScriptPath).replace(/"/g, '""');
  const safeInterval = Math.max(1000, Math.round(Number(intervalMs) || DEFAULT_STARTUP_INTERVAL_MS));
  return [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${escapedNode}"" ""${escapedWatcher}"" --daemon --interval-ms ${safeInterval}", 0, False`,
    '',
  ].join('\r\n');
}

/**
 * @deprecated Legacy VBScript helper retained for backward compatibility.
 */
export function buildPetStartupVbsContent(
  petScriptPath = resolveDesktopPetLauncherPath(),
  { pythonwPath = 'pythonw.exe' } = {},
) {
  const escapedPy = String(pythonwPath || 'pythonw.exe').replace(/"/g, '""');
  const escapedScript = String(petScriptPath).replace(/"/g, '""');
  return [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${escapedPy}"" ""${escapedScript}""", 0, False`,
    '',
  ].join('\r\n');
}

export function installStartup({
  vbsPath,
  watcherScriptPath = resolveDeployedWatcherPath(),
  intervalMs = DEFAULT_STARTUP_INTERVAL_MS,
  nodePath = process.execPath,
  includePet = false,
  petOnly = false,
  petVbsPath,
  petScriptPath = resolveDesktopPetLauncherPath(),
  pythonwPath,
  useLegacyVbs = false,
} = {}) {
  const installWatcher = !petOnly;
  const installPet = Boolean(includePet || petOnly);
  const safeInterval = Math.max(1000, Math.round(Number(intervalMs) || DEFAULT_STARTUP_INTERVAL_MS));
  const useVbs = Boolean(useLegacyVbs || (typeof vbsPath === 'string' && vbsPath.toLowerCase().endsWith('.vbs')));
  const effectiveVbsPath = vbsPath || getStartupVbsPath();
  const effectivePetVbsPath = petVbsPath || getPetStartupVbsPath();
  const watcherLnkPath = getStartupLnkPath();
  const petLnkPath = getPetStartupLnkPath();
  const resolvedPythonw = pythonwPath ? resolve(pythonwPath) : detectPythonwExecutable();
  const resolvedNodePath = resolve(String(nodePath || process.execPath));
  const resolvedWatcherPath = resolve(String(watcherScriptPath));
  const resolvedPetPath = resolve(String(petScriptPath));

  if (installWatcher) {
    if (useVbs) {
      mkdirSync(dirname(effectiveVbsPath), { recursive: true });
      const content = buildStartupVbsContent(watcherScriptPath, safeInterval, { nodePath });
      writeFileSync(effectiveVbsPath, content, 'utf8');
    } else {
      createWindowsShortcut({
        shortcutPath: watcherLnkPath,
        targetPath: resolvedNodePath,
        args: `${quoteWinArg(resolvedWatcherPath)} --daemon --interval-ms ${safeInterval}`,
        workingDir: dirname(resolvedWatcherPath),
        description: 'Gemini Cat Quota Watcher',
      });
      if (existsSync(effectiveVbsPath)) rmSync(effectiveVbsPath, { force: true });
    }
  }
  if (installPet) {
    if (useVbs) {
      mkdirSync(dirname(effectivePetVbsPath), { recursive: true });
      const petContent = buildPetStartupVbsContent(petScriptPath, { pythonwPath: resolvedPythonw || 'pythonw.exe' });
      writeFileSync(effectivePetVbsPath, petContent, 'utf8');
    } else {
      if (!resolvedPythonw || !isTrustedPythonwPath(resolvedPythonw, { allowRepoVenv: true })) {
        throw new Error('Could not locate a trusted pythonw.exe (checked .venv/venv, py launcher, and filtered PATH). Install Python 3 + PyQt6 or pass --pythonw <path>.');
      }
      createWindowsShortcut({
        shortcutPath: petLnkPath,
        targetPath: resolvedPythonw,
        args: quoteWinArg(resolvedPetPath),
        workingDir: dirname(resolvedPetPath),
        description: 'Gemini Cat Desktop Pet',
      });
      if (existsSync(effectivePetVbsPath)) rmSync(effectivePetVbsPath, { force: true });
    }
  }
  return {
    mode: useVbs ? 'vbs' : 'lnk',
    vbsPath: useVbs ? effectiveVbsPath : watcherLnkPath,
    launcherPath: useVbs ? effectiveVbsPath : watcherLnkPath,
    watcherScriptPath,
    watcherExists: existsSync(watcherScriptPath),
    watcherInstalled: installWatcher,
    petInstalled: installPet,
    petVbsPath: useVbs ? effectivePetVbsPath : petLnkPath,
    petLauncherPath: useVbs ? effectivePetVbsPath : petLnkPath,
    petScriptPath,
    pythonwPath: resolvedPythonw || null,
    petExists: existsSync(petScriptPath),
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const args = process.argv.slice(2);
  const argSet = new Set(args);
  const includePet = argSet.has('--with-pet');
  const petOnly = argSet.has('--pet-only');
  const useLegacyVbs = argSet.has('--legacy-vbs');
  const pyIdx = args.indexOf('--pythonw');
  const pythonwPath = pyIdx !== -1 && args[pyIdx + 1] ? args[pyIdx + 1] : undefined;
  const res = installStartup({ includePet, petOnly, useLegacyVbs, pythonwPath });
  if (res.watcherInstalled) {
    console.log(`Installed Windows Startup (${res.mode}) launcher: ${res.launcherPath}`);
    console.log(`Target daemon script: ${res.watcherScriptPath}`);
    if (!res.watcherExists) {
      console.warn('Warning: deployed quotaWatcher.mjs not found yet. Run `npm.cmd run deploy:agy` first.');
    }
  }
  if (res.petInstalled) {
    console.log(`Installed Desktop Pet Startup (${res.mode}) launcher: ${res.petLauncherPath}`);
    console.log(`Target desktop pet script: ${res.petScriptPath}`);
    if (res.pythonwPath) console.log(`Detected pythonw.exe: ${res.pythonwPath}`);
    if (!res.petExists) {
      console.warn('Warning: desktop/gemini_cat_pet.py not found at expected path.');
    }
  }
}
