import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPetStartupVbsPath, getStartupVbsPath } from './install-startup.mjs';

export function uninstallStartup(
  vbsPath = getStartupVbsPath(),
  { includePet = true, petVbsPath = getPetStartupVbsPath() } = {},
) {
  const existed = existsSync(vbsPath);
  if (existed) {
    rmSync(vbsPath, { force: true });
  }
  let petRemoved = false;
  if (includePet && petVbsPath) {
    const petExisted = existsSync(petVbsPath);
    if (petExisted) {
      rmSync(petVbsPath, { force: true });
      petRemoved = true;
    }
  }
  return { removed: existed, path: vbsPath, petRemoved, petPath: petVbsPath };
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
  if (res.petRemoved) {
    console.log(`Removed Desktop Pet Startup script: ${res.petPath}`);
  }
}
