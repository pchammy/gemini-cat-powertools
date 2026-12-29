import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));

/**
 * Cross-process file lock protocol (T3, mirrored by Python desktop/pet_platform.py):
 * - Lock path: `<targetPath>.lock`, acquired via exclusive create (`wx` / `O_CREAT|O_EXCL`)
 * - Contents: `<pid>:<timestampMs>:<rand>` (UTF-8 single line)
 * - Stale recovery: reclaim if `ownerPid` is dead OR `ageMs > staleMs` (15000ms),
 *   re-reading token immediately before unlink to avoid deleting a newly acquired lock.
 * - Release: re-read token and unlink only when token matches.
 * - Defaults: timeoutMs=1800, staleMs=15000, retryDelayMs=12.
 * - Writes: atomic temp file + fsync + rename with retry.
 */
export const FILE_LOCK_DEFAULTS = Object.freeze({
  timeoutMs: 1800,
  staleMs: 15000,
  retryDelayMs: 12,
});

export const DPAPI_ENVELOPE_VERSION = 1;

function sleepSyncMs(ms) {
  const delay = Math.max(1, Math.min(500, Math.round(Number(ms) || 10)));
  try {
    Atomics.wait(SLEEP_ARR, 0, 0, delay);
  } catch {
    const end = Date.now() + delay;
    while (Date.now() < end) {
      // Fallback spin only if Atomics.wait is unavailable
    }
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Remove stale orphan `.tmp` files written by writeFileAtomicSync after hard crashes.
 */
export function cleanupStaleTempFiles(dirPath, { maxAgeMs = 60 * 60 * 1000, nowMs = Date.now() } = {}) {
  let removed = 0;
  if (!dirPath || !existsSync(dirPath)) return removed;
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.tmp')) continue;
      if (!/\.\d+\.\d+\.[a-z0-9]{4,8}\.tmp$/i.test(entry.name)) continue;
      const fullPath = join(dirPath, entry.name);
      try {
        const st = statSync(fullPath);
        if (nowMs - st.mtimeMs >= maxAgeMs) {
          rmSync(fullPath, { force: true });
          removed += 1;
        }
      } catch {}
    }
  } catch {}
  return removed;
}

/**
 * Atomically write text/buffer content to filePath using a unique temp file
 * plus fsync and rename with Windows transient lock retries. Never falls back to direct overwrite.
 */
export function writeFileAtomicSync(
  filePath,
  content,
  encoding = 'utf8',
  { maxRetries = 6, baseDelayMs = 12, mode } = {},
) {
  mkdirSync(dirname(filePath), { recursive: true });
  const rand = Math.random().toString(36).slice(2, 8);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), encoding);
    const fd = openSync(tmpPath, 'w', mode ?? 0o666);
    try {
      writeFileSync(fd, buf);
      try {
        fsyncSync(fd);
      } catch {}
    } finally {
      closeSync(fd);
    }
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (!TRANSIENT_FS_ERRORS.has(err?.code) || attempt >= maxRetries) {
          throw err;
        }
        sleepSyncMs(baseDelayMs * Math.min(4, attempt + 1));
      }
    }
    if (lastErr) throw lastErr;
  } finally {
    try {
      if (existsSync(tmpPath)) {
        rmSync(tmpPath, { force: true });
      }
    } catch {}
  }
}

export function writeJsonAtomicSync(filePath, data, opts = {}) {
  const json = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  writeFileAtomicSync(filePath, json, 'utf8', opts);
}

const _coalescedWrites = new Map();

/**
 * Coalesce/throttle high-frequency JSON writes per filePath while still guaranteeing
 * atomic temp-file + fsync + rename commits. Call flushCoalescedJsonWrites() on shutdown.
 */
export function writeJsonCoalesced(filePath, dataOrFactory, { minIntervalMs = 300, opts = {} } = {}) {
  const delay = Math.max(0, Math.round(Number(minIntervalMs) || 0));
  if (delay === 0) {
    const val = typeof dataOrFactory === 'function' ? dataOrFactory() : dataOrFactory;
    writeJsonAtomicSync(filePath, val, opts);
    return;
  }
  const now = Date.now();
  let entry = _coalescedWrites.get(filePath);
  if (!entry) {
    entry = { timer: null, lastWriteMs: 0, pending: null, opts };
    _coalescedWrites.set(filePath, entry);
  }
  entry.pending = dataOrFactory;
  entry.opts = opts;
  const elapsed = now - entry.lastWriteMs;
  if (elapsed >= delay && !entry.timer) {
    entry.lastWriteMs = now;
    const payload = entry.pending;
    entry.pending = null;
    const val = typeof payload === 'function' ? payload() : payload;
    writeJsonAtomicSync(filePath, val, entry.opts);
    return;
  }
  if (!entry.timer) {
    const waitMs = Math.max(16, delay - elapsed);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (entry.pending === null) return;
      const payload = entry.pending;
      entry.pending = null;
      entry.lastWriteMs = Date.now();
      try {
        const val = typeof payload === 'function' ? payload() : payload;
        writeJsonAtomicSync(filePath, val, entry.opts);
      } catch {}
    }, waitMs);
    entry.timer.unref?.();
  }
}

export function flushCoalescedJsonWrites(targetPath = null) {
  for (const [filePath, entry] of _coalescedWrites.entries()) {
    if (targetPath && filePath !== targetPath) continue;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (entry.pending !== null) {
      const payload = entry.pending;
      entry.pending = null;
      entry.lastWriteMs = Date.now();
      try {
        const val = typeof payload === 'function' ? payload() : payload;
        writeJsonAtomicSync(filePath, val, entry.opts);
      } catch {}
    }
    _coalescedWrites.delete(filePath);
  }
}

/**
 * Execute fn while holding an exclusive `.lock` file created via `wx`.
 * Verifies the lock owner token before unlinking in finally to prevent deleting a live stolen lock.
 */
export function withFileLockSync(
  targetPath,
  fn,
  { timeoutMs = 1800, staleMs = 15000, retryDelayMs = 12 } = {},
) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const lockPath = `${targetPath}.lock`;
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 1800);
  let acquired = false;
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  while (!acquired) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, token, 'utf8');
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw err;
      }
      try {
        const st = statSync(lockPath);
        const raw = readFileSync(lockPath, 'utf8').trim();
        const ownerPid = Number.parseInt(raw.split(':')[0] || '', 10);
        const ageMs = Date.now() - st.mtimeMs;
        const ownerDead = Number.isInteger(ownerPid) && ownerPid > 0 && !isProcessAlive(ownerPid);
        if (ownerDead || ageMs > staleMs) {
          // Confirm lock file content did not rotate between inspection and unlink.
          try {
            if (readFileSync(lockPath, 'utf8').trim() === raw) {
              rmSync(lockPath, { force: true });
            }
          } catch {}
          continue;
        }
      } catch {}

      if (Date.now() >= deadline) {
        const lockErr = new Error(`Timed out acquiring file lock: ${lockPath}`);
        lockErr.code = 'ELOCKTIMEOUT';
        throw lockErr;
      }
      sleepSyncMs(retryDelayMs);
    }
  }

  try {
    return fn();
  } finally {
    try {
      if (existsSync(lockPath) && readFileSync(lockPath, 'utf8').trim() === token) {
        rmSync(lockPath, { force: true });
      }
    } catch {}
  }
}

/**
 * Extract and JSON-parse the first balanced `{ ... }` object after optional anchorText,
 * properly ignoring braces inside quoted string literals.
 */
export function extractBalancedJsonObject(rawSource, anchorText = '') {
  const src = String(rawSource || '');
  const anchorIdx = anchorText ? src.indexOf(anchorText) : 0;
  const start = src.indexOf('{', anchorIdx === -1 ? 0 : anchorIdx);
  if (start === -1) {
    throw new Error(`Could not locate JSON object start${anchorText ? ` after ${anchorText}` : ''}`);
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(src.slice(start, i + 1));
      }
    }
  }

  throw new Error(`Unbalanced JSON object${anchorText ? ` after ${anchorText}` : ''}`);
}

/**
 * S9: Query process name / executable / command line for a PID so callers verify
 * identity before trusting or terminating a reused PID read from disk or cache.
 */
export function getProcessIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'win32') {
    const psCmd =
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; ` +
      `if ($p) { @{ name=[string]$p.Name; exe=[string]$p.ExecutablePath; cmd=[string]$p.CommandLine } | ConvertTo-Json -Compress }`;
    try {
      const res = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-WindowStyle', 'Hidden', '-Command', psCmd],
        { encoding: 'utf8', windowsHide: true, timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] },
      );
      if (res.status !== 0) return null;
      const line = String(res.stdout || '').trim();
      if (!line) return null;
      const parsed = JSON.parse(line);
      return {
        pid,
        name: String(parsed?.name || ''),
        exe: String(parsed?.exe || ''),
        cmd: String(parsed?.cmd || ''),
      };
    } catch {
      return null;
    }
  }
  try {
    const res = spawnSync('ps', ['-p', String(pid), '-o', 'comm=,args='], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (res.status !== 0) return null;
    const raw = String(res.stdout || '').trim();
    if (!raw) return null;
    const spaceIdx = raw.search(/\s/);
    const name = spaceIdx === -1 ? raw : raw.slice(0, spaceIdx);
    return { pid, name, exe: name, cmd: raw };
  } catch {
    return null;
  }
}

export function isProcessMatchingIdentity(pid, { namePattern, cmdPattern, exePattern } = {}) {
  const id = getProcessIdentity(pid);
  if (!id) return false;
  if (namePattern && !namePattern.test(id.name)) return false;
  if (exePattern && !exePattern.test(id.exe)) return false;
  if (cmdPattern && !cmdPattern.test(id.cmd)) return false;
  return Boolean(namePattern || exePattern || cmdPattern);
}

export function safeKillPid(pid, identityOpts, signal = 'SIGTERM') {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    return { killed: false, reason: 'invalid_pid' };
  }
  if (!identityOpts || (!identityOpts.namePattern && !identityOpts.cmdPattern && !identityOpts.exePattern)) {
    return { killed: false, reason: 'missing_identity_check' };
  }
  if (!isProcessMatchingIdentity(pid, identityOpts)) {
    return { killed: false, reason: 'identity_mismatch' };
  }
  try {
    process.kill(pid, signal);
    return { killed: true };
  } catch (err) {
    return { killed: false, reason: err?.code || 'kill_failed' };
  }
}

/**
 * S6: Windows DPAPI (CurrentUser, zero optional entropy) via PowerShell stdin.
 * Secrets are strictly piped via stdin (NEVER command-line args or env vars).
 * Envelope schema (mirrored by Python crypt32.CryptProtectData/CryptUnprotectData):
 *   { "dpapi": true, "v": 1, "cipher": "<standard base64>" }
 */
function runDpapiPowerShell(mode, stdinText) {
  const isProtect = mode === 'protect';
  const script = isProtect
    ? [
        "$ErrorActionPreference='Stop'",
        'Add-Type -AssemblyName System.Security',
        '$raw=[Console]::In.ReadToEnd()',
        '$bytes=[System.Text.Encoding]::UTF8.GetBytes($raw)',
        '$enc=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([Convert]::ToBase64String($enc))',
      ].join(';')
    : [
        "$ErrorActionPreference='Stop'",
        'Add-Type -AssemblyName System.Security',
        '$b64=[Console]::In.ReadToEnd().Trim()',
        '$enc=[Convert]::FromBase64String($b64)',
        '$dec=[System.Security.Cryptography.ProtectedData]::Unprotect($enc,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
        '[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($dec))',
      ].join(';');
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-WindowStyle', 'Hidden', '-Command', script],
    {
      input: String(stdinText ?? ''),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 8000,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  if (res.status !== 0) {
    throw new Error(`DPAPI ${mode} failed: ${String(res.stderr || res.error?.message || res.status).trim().slice(0, 160)}`);
  }
  return String(res.stdout || '');
}

export function isDpapiEnvelope(obj) {
  return Boolean(
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    obj.dpapi === true &&
    Number(obj.v) === DPAPI_ENVELOPE_VERSION &&
    typeof obj.cipher === 'string' &&
    obj.cipher.length > 0,
  );
}

export function encryptDpapiEnvelope(plainObj, { platform = process.platform, runner = runDpapiPowerShell } = {}) {
  if (platform !== 'win32') return null;
  const jsonText = typeof plainObj === 'string' ? plainObj : JSON.stringify(plainObj);
  const cipher = runner('protect', jsonText).trim();
  if (!cipher) throw new Error('DPAPI protect returned empty output');
  return {
    dpapi: true,
    v: DPAPI_ENVELOPE_VERSION,
    cipher,
  };
}

export function decryptDpapiEnvelope(envelope, { platform = process.platform, runner = runDpapiPowerShell } = {}) {
  if (!isDpapiEnvelope(envelope)) return envelope;
  if (platform !== 'win32') {
    throw new Error('Cannot decrypt DPAPI envelope on non-Windows platform');
  }
  const plainText = runner('unprotect', envelope.cipher);
  return JSON.parse(plainText);
}

export function writeSecretJsonAtomicSync(filePath, data, opts = {}) {
  const { platform = process.platform, runner = runDpapiPowerShell, ...atomicOpts } = opts || {};
  let payload = data;
  if (platform === 'win32') {
    const envelope = encryptDpapiEnvelope(data, { platform, runner });
    if (envelope) payload = envelope;
  }
  writeJsonAtomicSync(filePath, payload, { mode: 0o600, ...atomicOpts });
  try {
    chmodSync(filePath, 0o600);
  } catch {}
}

export function readSecretJsonSync(filePath, fallback = {}, opts = {}) {
  const { platform = process.platform, runner = runDpapiPowerShell, migrate = true } = opts || {};
  if (!filePath || !existsSync(filePath)) return fallback;
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fallback;
  }
  if (isDpapiEnvelope(parsed)) {
    try {
      const dec = decryptDpapiEnvelope(parsed, { platform, runner });
      return dec && typeof dec === 'object' && !Array.isArray(dec) ? dec : fallback;
    } catch {
      return fallback;
    }
  }
  // Transparently migrate existing plaintext secret JSON to DPAPI on Windows.
  if (platform === 'win32' && migrate) {
    try {
      withFileLockSync(filePath, () => {
        if (!existsSync(filePath)) return;
        const current = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!isDpapiEnvelope(current) && current && typeof current === 'object' && !Array.isArray(current)) {
          writeSecretJsonAtomicSync(filePath, current, { platform, runner });
        }
      });
    } catch {}
  }
  return parsed;
}
