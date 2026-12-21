import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const TRANSIENT_FS_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));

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
 * Atomically write text/buffer content to filePath using a unique temp file
 * plus rename with Windows transient lock retries. Never falls back to direct overwrite.
 */
export function writeFileAtomicSync(
  filePath,
  content,
  encoding = 'utf8',
  { maxRetries = 8, baseDelayMs = 15 } = {},
) {
  mkdirSync(dirname(filePath), { recursive: true });
  const rand = Math.random().toString(36).slice(2, 8);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${rand}.tmp`;
  try {
    writeFileSync(tmpPath, content, encoding);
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
        sleepSyncMs(baseDelayMs * Math.min(6, attempt + 1));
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

/**
 * Execute fn while holding an exclusive `.lock` file created via `wx`.
 */
export function withFileLockSync(
  targetPath,
  fn,
  { timeoutMs = 2500, staleMs = 15000, retryDelayMs = 15 } = {},
) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const lockPath = `${targetPath}.lock`;
  const deadline = Date.now() + Math.max(100, Number(timeoutMs) || 2500);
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
          rmSync(lockPath, { force: true });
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
      rmSync(lockPath, { force: true });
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
