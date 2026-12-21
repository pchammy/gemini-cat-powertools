import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStartupVbsPath } from './install-startup.mjs';

export function uninstallStartup(vbsPath = getStartupVbsPath()) {
  const existed = existsSync(vbsPath);
  if (existed) {
    rmSync(vbsPath, { force: true });
  }
  return { removed: existed, path: vbsPath };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const res = uninstallStartup();
  if (res.removed) {
    console.log(`Removed Windows Startup script: ${res.path}`);
  } else {
    console.log(`No Windows Startup script found at: ${res.path}`);
  }
}
