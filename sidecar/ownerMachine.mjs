import { execFileSync } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { hostname as osHostname, userInfo as osUserInfo } from 'node:os';

export const OWNER_MACHINE_SALT = 'gcp-owner-debug-v1-a8f4c2917b63e0d5';
export const OWNER_MACHINE_HASH =
  '716349a4127d3b8ac96c06a277821d251e8fce29dfef7c21921dd37ac4f583d6';

const REG_GUID_RE = /MachineGuid\s+REG_[A-Z0-9_]+\s+([0-9a-fA-F-]+)/i;

let cachedDefaultOwnerResult = null;

function normPart(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function readWindowsMachineGuid({ platform = process.platform, exec = execFileSync } = {}) {
  if (normPart(platform) !== 'win32') return '';
  try {
    const out = exec(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 2500,
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    const match = REG_GUID_RE.exec(String(out || ''));
    return match ? normPart(match[1]) : '';
  } catch {
    return '';
  }
}

export function computeOwnerFingerprint({ platform, machineGuid, hostname, username } = {}) {
  const parts = [
    normPart(OWNER_MACHINE_SALT),
    normPart(platform),
    normPart(machineGuid),
    normPart(hostname),
    normPart(username),
  ];
  if (parts.some((p) => !p)) return null;
  return createHash('sha256').update(parts.join('|'), 'utf8').digest('hex');
}

function hashesEqualHex(aHex, bHex) {
  if (typeof aHex !== 'string' || typeof bHex !== 'string') return false;
  if (aHex.length !== bHex.length || !aHex.length) return false;
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function isOwnerMachine(deps) {
  const useCache = deps === undefined;
  if (useCache && cachedDefaultOwnerResult !== null) {
    return cachedDefaultOwnerResult;
  }

  let matched = false;
  try {
    const opts = deps && typeof deps === 'object' ? deps : {};
    const platform = normPart(opts.platform !== undefined ? opts.platform : process.platform);
    if (platform === 'win32') {
      const readGuidFn =
        typeof opts.readMachineGuid === 'function' ? opts.readMachineGuid : readWindowsMachineGuid;
      const machineGuid = normPart(readGuidFn({ platform }));
      const hostname = normPart(
        opts.hostname !== undefined
          ? typeof opts.hostname === 'function'
            ? opts.hostname()
            : opts.hostname
          : osHostname(),
      );
      const username = normPart(
        opts.username !== undefined
          ? typeof opts.username === 'function'
            ? opts.username()
            : opts.username
          : osUserInfo().username,
      );
      const fp = computeOwnerFingerprint({ platform, machineGuid, hostname, username });
      matched = fp !== null && hashesEqualHex(fp, OWNER_MACHINE_HASH);
    }
  } catch {
    matched = false;
  }

  if (useCache) {
    cachedDefaultOwnerResult = matched;
  }
  return matched;
}
