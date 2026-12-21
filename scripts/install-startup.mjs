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

export function installStartup({
  vbsPath = getStartupVbsPath(),
  watcherScriptPath = resolveDeployedWatcherPath(),
  intervalMs = DEFAULT_STARTUP_INTERVAL_MS,
  nodePath = process.execPath,
} = {}) {
  mkdirSync(dirname(vbsPath), { recursive: true });
  const content = buildStartupVbsContent(watcherScriptPath, intervalMs, { nodePath });
  writeFileSync(vbsPath, content, 'utf8');
  return {
    vbsPath,
    watcherScriptPath,
    watcherExists: existsSync(watcherScriptPath),
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const res = installStartup();
  console.log(`Installed Windows Startup script: ${res.vbsPath}`);
  console.log(`Target daemon script: ${res.watcherScriptPath}`);
  if (!res.watcherExists) {
    console.warn('Warning: deployed quotaWatcher.mjs not found yet. Run `npm.cmd run deploy:agy` first.');
  }
}
