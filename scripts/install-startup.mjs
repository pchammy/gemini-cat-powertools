import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function getStartupVbsPath(env = process.env) {
  const appData = env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    'GeminiCatQuotaWatcher.vbs',
  );
}

export function getPetStartupVbsPath(env = process.env) {
  const appData = env.APPDATA || join(homedir(), 'AppData', 'Roaming');
  return join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
    'GeminiCatDesktopPet.vbs',
  );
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

export const DEFAULT_STARTUP_INTERVAL_MS = 5_400_000;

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
  vbsPath = getStartupVbsPath(),
  watcherScriptPath = resolveDeployedWatcherPath(),
  intervalMs = DEFAULT_STARTUP_INTERVAL_MS,
  nodePath = process.execPath,
  includePet = false,
  petOnly = false,
  petVbsPath = getPetStartupVbsPath(),
  petScriptPath = resolveDesktopPetLauncherPath(),
  pythonwPath = 'pythonw.exe',
} = {}) {
  const installWatcher = !petOnly;
  const installPet = Boolean(includePet || petOnly);
  if (installWatcher) {
    mkdirSync(dirname(vbsPath), { recursive: true });
    const content = buildStartupVbsContent(watcherScriptPath, intervalMs, { nodePath });
    writeFileSync(vbsPath, content, 'utf8');
  }
  if (installPet) {
    mkdirSync(dirname(petVbsPath), { recursive: true });
    const petContent = buildPetStartupVbsContent(petScriptPath, { pythonwPath });
    writeFileSync(petVbsPath, petContent, 'utf8');
  }
  return {
    vbsPath,
    watcherScriptPath,
    watcherExists: existsSync(watcherScriptPath),
    watcherInstalled: installWatcher,
    petInstalled: installPet,
    petVbsPath,
    petScriptPath,
    petExists: existsSync(petScriptPath),
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const args = new Set(process.argv.slice(2));
  const includePet = args.has('--with-pet');
  const petOnly = args.has('--pet-only');
  const res = installStartup({ includePet, petOnly });
  if (res.watcherInstalled) {
    console.log(`Installed Windows Startup script: ${res.vbsPath}`);
    console.log(`Target daemon script: ${res.watcherScriptPath}`);
    if (!res.watcherExists) {
      console.warn('Warning: deployed quotaWatcher.mjs not found yet. Run `npm.cmd run deploy:agy` first.');
    }
  }
  if (res.petInstalled) {
    console.log(`Installed Desktop Pet Startup script: ${res.petVbsPath}`);
    console.log(`Target desktop pet script: ${res.petScriptPath}`);
    if (!res.petExists) {
      console.warn('Warning: desktop/gemini_cat_pet.py not found at expected path.');
    }
  }
}
