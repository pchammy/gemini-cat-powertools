import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';
import { resolvePluginDataDir } from './telemetry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_POLL_INTERVAL_MS = 300_000;
export const MISSING_DIR_RETRY_BASE_MS = 30_000;
export const MISSING_DIR_RETRY_MAX_MS = 300_000;
const EARLY_BONUS_WINDOW_MS = 10 * 60 * 1000;
const STALE_STARTUP_GRACE_MS = 5 * 60 * 1000;
const MAX_EMITTED_KEYS = 64;

export function detectLocale(explicitLocale, env = process.env) {
  const candidates = [explicitLocale, env?.GCP_LOCALE, env?.LANG, env?.LC_ALL];
  try {
    candidates.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {}
  for (const raw of candidates) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) continue;
    if (s.startsWith('zh')) return 'zh';
    if (s.startsWith('en')) return 'en';
  }
  return 'zh';
}

export function getDefaultQuotaSamplesPath(env = process.env) {
  if (env.AGY_QUOTA_SAMPLES_PATH) return env.AGY_QUOTA_SAMPLES_PATH;
  const appData = env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'agy-powertools', 'quota-samples.json');
}

export function getDefaultWatcherStatePath(dataDir) {
  return join(resolvePluginDataDir(dataDir), 'quota-watcher-state.json');
}

export function getDefaultWatcherLockPath(dataDir) {
  return join(resolvePluginDataDir(dataDir), 'quota-watcher.pid');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!filePath || !existsSync(filePath)) return fallback;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function readQuotaSamples(samplesPath = getDefaultQuotaSamplesPath()) {
  const data = readJsonSafe(samplesPath, []);
  return Array.isArray(data) ? data : [];
}

export function getQuotaSourceStatus(samplesPath = getDefaultQuotaSamplesPath()) {
  const resolved = samplesPath || '';
  return {
    available: Boolean(resolved && existsSync(resolved)),
    path: resolved,
    source: 'agy-powertools',
    envOverride: 'AGY_QUOTA_SAMPLES_PATH',
  };
}

function classifySampleId(rawId) {
  const lower = String(rawId || '').trim().toLowerCase();
  if (!lower) return null;
  const suffix = lower.includes('::') ? lower.split('::').pop() : lower;
  let pool = null;
  if (suffix.includes('gemini')) pool = 'gemini';
  else if (suffix.includes('3p') || suffix.includes('claude')) pool = 'claude';
  if (!pool) return null;

  let windowKey = null;
  if (suffix.endsWith('-5h') || suffix.includes('5h')) windowKey = '5h';
  else if (suffix.endsWith('-weekly') || suffix.includes('weekly')) windowKey = 'weekly';
  if (!windowKey) return null;
  return { pool, windowKey };
}

export function parseQuotaPools(samples) {
  const pools = {
    gemini: { '5h': null, weekly: null },
    claude: { '5h': null, weekly: null },
  };
  if (!Array.isArray(samples)) return pools;

  for (const item of samples) {
    if (!item || typeof item !== 'object') continue;
    if (item.active === false) continue;
    const classified = classifySampleId(item.id);
    if (!classified) continue;

    const checkpoints = Array.isArray(item.checkpoints) ? item.checkpoints : [];
    const lastCheckpoint = checkpoints.length > 0 ? checkpoints[checkpoints.length - 1] : null;
    if (!lastCheckpoint || typeof lastCheckpoint !== 'object') continue;
    const fraction = Number(lastCheckpoint.fraction);
    if (!Number.isFinite(fraction)) continue;

    const resetTimeMs = Number(item.resetTimeMs) || 0;
    const lastAt = Number(item.lastAt) || Number(lastCheckpoint.atMs) || 0;
    const prev = pools[classified.pool][classified.windowKey];
    if (!prev || lastAt > prev.lastAt || (lastAt === prev.lastAt && resetTimeMs > prev.resetTimeMs)) {
      pools[classified.pool][classified.windowKey] = {
        fraction,
        resetTimeMs,
        lastAt,
      };
    }
  }
  return pools;
}

function isBonusJump(prevWin, curWin, nowMs) {
  if (!prevWin || !curWin) return false;
  if (!(prevWin.resetTimeMs > 0) || nowMs >= prevWin.resetTimeMs - EARLY_BONUS_WINDOW_MS) {
    return false;
  }
  const jump = curWin.fraction - prevWin.fraction;
  return (prevWin.fraction < 0.85 && curWin.fraction >= 0.95) || (prevWin.fraction <= 0.90 && jump >= 0.15);
}

function buildBonusAlert(pool, resetTimeMs, locale = detectLocale()) {
  const lang = detectLocale(locale);
  if (lang === 'en') {
    return {
      pool,
      kind: 'bonus',
      dedupKey: `${pool}:bonus:${resetTimeMs}`,
      title: pool === 'gemini' ? '✨ Google / Gemini Early Bonus Refill!' : '✨ Claude Early Bonus Refill!',
      message: 'Your quota refilled ahead of schedule! Jump back into Vibe Coding right now~',
    };
  }
  return {
    pool,
    kind: 'bonus',
    dedupKey: `${pool}:bonus:${resetTimeMs}`,
    title: pool === 'gemini' ? '✨ Google / Gemini 官方发福利啦喵！' : '✨ Claude 官方发福利啦喵！',
    message: '原本还没到刷新时间额度就提前回满啦！主人快抓住官方福利去 Vibe Coding 喵~',
  };
}

function buildFiveHourAlert(pool, label, resetTimeMs, locale = detectLocale(), { isOfflineEstimate = false } = {}) {
  const lang = detectLocale(locale);
  if (lang === 'en') {
    return {
      pool,
      kind: 'normal',
      estimated: Boolean(isOfflineEstimate),
      dedupKey: `${pool}:5h:${resetTimeMs}`,
      title: isOfflineEstimate
        ? `✦ ${label} 5h Quota Refreshed? (Pending Confirm)`
        : `✦ ${label} 5h Quota Refreshed!`,
      message: isOfflineEstimate
        ? 'Reset window passed offline; actual refill is pending confirmation from the next sample.'
        : 'Your 7-day weekly pool is still healthy and your 5h quota is full again ✨',
    };
  }
  return {
    pool,
    kind: 'normal',
    estimated: Boolean(isOfflineEstimate),
    dedupKey: `${pool}:5h:${resetTimeMs}`,
    title: isOfflineEstimate
      ? `✦ ${label} 5小时额度预计已重置（待确认）`
      : `✦ ${label} 5小时额度刷新啦喵！`,
    message: isOfflineEstimate
      ? '已过预计刷新时间，但暂未收到新采样，待下次联网采样确认回满喵'
      : '7天大池子还很充足，5小时额度已经补满可以继续 Vibe Coding 啦喵 ✨',
  };
}

function buildWeeklyAlert(pool, label, resetTimeMs, locale = detectLocale(), { isOfflineEstimate = false } = {}) {
  const lang = detectLocale(locale);
  if (lang === 'en') {
    return {
      pool,
      kind: 'normal',
      estimated: Boolean(isOfflineEstimate),
      dedupKey: `${pool}:weekly:${resetTimeMs}`,
      title: isOfflineEstimate
        ? `✦ ${label} 7-Day Pool Restored? (Pending Confirm)`
        : `✦ ${label} 7-Day Pool Restored!`,
      message: isOfflineEstimate
        ? 'Weekly reset time passed offline; awaiting next sample to confirm refill.'
        : 'Your weekly quota pool has recovered—ready for full-speed Vibe Coding~',
    };
  }
  return {
    pool,
    kind: 'normal',
    estimated: Boolean(isOfflineEstimate),
    dedupKey: `${pool}:weekly:${resetTimeMs}`,
    title: isOfflineEstimate
      ? `✦ ${label} 7天总池子预计已重置（待确认）`
      : `✦ ${label} 7天总池子复活啦喵！`,
    message: isOfflineEstimate
      ? '已过周额度预计刷新时间，但暂未收到新采样，待下次联网采样确认喵'
      : '周额度已经解封回血，终于可以放开手脚继续 Vibe Coding 喵~',
  };
}

export function evaluateQuotaTransitions(prevState, curPools, nowMs = Date.now(), options = {}) {
  const locale = detectLocale(options?.locale);
  const emittedKeys = Array.isArray(prevState?.emittedKeys)
    ? prevState.emittedKeys.filter((k) => typeof k === 'string' && k)
    : [];
  const emittedSet = new Set(emittedKeys);
  const alerts = [];

  const nextPools = {
    gemini: { '5h': null, weekly: null },
    claude: { '5h': null, weekly: null },
  };

  const pushAlert = (alert) => {
    if (!alert || !alert.dedupKey || emittedSet.has(alert.dedupKey)) return false;
    emittedSet.add(alert.dedupKey);
    emittedKeys.push(alert.dedupKey);
    alerts.push(alert);
    return true;
  };

  for (const [pool, label] of [
    ['gemini', 'Gemini'],
    ['claude', 'Claude'],
  ]) {
    const prevPool = prevState?.pools?.[pool] || {};
    const curPool = curPools?.[pool] || {};
    const prevFiveH = prevPool['5h'] || null;
    const prevWeekly = prevPool.weekly || null;
    const curFiveH = curPool['5h'] || null;
    const curWeekly = curPool.weekly || null;

    nextPools[pool] = {
      '5h': curFiveH ? { ...curFiveH } : prevFiveH ? { ...prevFiveH } : null,
      weekly: curWeekly ? { ...curWeekly } : prevWeekly ? { ...prevWeekly } : null,
    };

    const effectiveWeekly = curWeekly || prevWeekly;
    const weeklyExhausted = Boolean(
      effectiveWeekly && effectiveWeekly.fraction <= 0.02 && nowMs < effectiveWeekly.resetTimeMs,
    );

    let triggeredBonus5h = false;
    let triggeredBonusWeekly = false;

    if (!weeklyExhausted) {
      if (isBonusJump(prevFiveH, curFiveH, nowMs)) {
        const keyTs = curFiveH.resetTimeMs || prevFiveH.resetTimeMs;
        pushAlert(buildBonusAlert(pool, keyTs, locale));
        triggeredBonus5h = true;
      } else if (isBonusJump(prevWeekly, curWeekly, nowMs)) {
        const keyTs = curWeekly.resetTimeMs || prevWeekly.resetTimeMs;
        pushAlert(buildBonusAlert(pool, keyTs, locale));
        triggeredBonusWeekly = true;
      }

      const alreadyNotifiedPrev5h = Boolean(
        prevFiveH &&
        prevFiveH.resetTimeMs > 0 &&
        nowMs >= prevFiveH.resetTimeMs &&
        emittedSet.has(`${pool}:5h:${prevFiveH.resetTimeMs}`),
      );
      const hasFreshFiveHSample = Boolean(
        curFiveH &&
        prevFiveH &&
        curFiveH.lastAt >= prevFiveH.resetTimeMs &&
        prevFiveH.resetTimeMs > 0,
      );
      const fiveHRecoveredInSample = Boolean(curFiveH && curFiveH.fraction >= 0.95);
      const fiveHOfflineReset = Boolean(
        prevFiveH &&
        prevFiveH.resetTimeMs > 0 &&
        !hasFreshFiveHSample &&
        nowMs >= prevFiveH.resetTimeMs &&
        nowMs - prevFiveH.resetTimeMs <= 12 * 3_600_000,
      );
      if (
        !triggeredBonus5h &&
        !alreadyNotifiedPrev5h &&
        prevFiveH &&
        prevFiveH.fraction < 0.85 &&
        (fiveHRecoveredInSample || fiveHOfflineReset)
      ) {
        const keyTs = fiveHOfflineReset
          ? prevFiveH.resetTimeMs
          : (curFiveH && curFiveH.resetTimeMs) || prevFiveH.resetTimeMs;
        pushAlert(buildFiveHourAlert(pool, label, keyTs, locale, { isOfflineEstimate: fiveHOfflineReset }));
      }
    }

    const alreadyNotifiedPrevWeekly = Boolean(
      prevWeekly &&
      prevWeekly.resetTimeMs > 0 &&
      nowMs >= prevWeekly.resetTimeMs &&
      emittedSet.has(`${pool}:weekly:${prevWeekly.resetTimeMs}`),
    );
    const hasFreshWeeklySample = Boolean(
      curWeekly &&
      prevWeekly &&
      curWeekly.lastAt >= prevWeekly.resetTimeMs &&
      prevWeekly.resetTimeMs > 0,
    );
    const weeklyRecoveredInSample = Boolean(curWeekly && curWeekly.fraction > 0.10);
    const weeklyOfflineReset = Boolean(
      prevWeekly &&
      prevWeekly.resetTimeMs > 0 &&
      !hasFreshWeeklySample &&
      nowMs >= prevWeekly.resetTimeMs &&
      nowMs - prevWeekly.resetTimeMs <= 24 * 3_600_000,
    );
    if (
      !triggeredBonusWeekly &&
      !alreadyNotifiedPrevWeekly &&
      prevWeekly &&
      prevWeekly.fraction <= 0.02 &&
      (weeklyRecoveredInSample || weeklyOfflineReset)
    ) {
      const keyTs = weeklyOfflineReset
        ? prevWeekly.resetTimeMs
        : (curWeekly && curWeekly.resetTimeMs) || prevWeekly.resetTimeMs;
      pushAlert(buildWeeklyAlert(pool, label, keyTs, locale, { isOfflineEstimate: weeklyOfflineReset }));
    }
  }

  return {
    alerts,
    nextState: {
      pools: nextPools,
      emittedKeys: emittedKeys.slice(-MAX_EMITTED_KEYS),
      updatedAt: nowMs,
    },
  };
}

export function seedInitialQuotaState(curPools, nowMs = Date.now()) {
  const { nextState } = evaluateQuotaTransitions(null, curPools, nowMs);
  const seededKeys = [...nextState.emittedKeys];
  for (const pool of ['gemini', 'claude']) {
    for (const win of ['5h', 'weekly']) {
      const rec = curPools?.[pool]?.[win];
      if (rec && rec.resetTimeMs > 0 && rec.resetTimeMs < nowMs - STALE_STARTUP_GRACE_MS) {
        seededKeys.push(`${pool}:${win}:${rec.resetTimeMs}`);
      }
    }
  }
  nextState.emittedKeys = seededKeys.slice(-MAX_EMITTED_KEYS);
  return nextState;
}

export function resolvePopupScriptPath() {
  const candidates = [
    join(__dirname, 'quota_bubble_popup.py'),
    resolve(__dirname, '..', 'desktop', 'quota_bubble_popup.py'),
  ];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

export function resolveLogoPath() {
  const candidates = [
    join(__dirname, 'gemini-cat-avatar.png'),
    resolve(__dirname, '..', 'media', 'gemini-cat-avatar.png'),
    resolve(__dirname, '..', '..', 'media', 'gemini-cat-avatar.png'),
    join(__dirname, 'icon-128.png'),
    resolve(__dirname, '..', 'assets', 'icon-128.png'),
    resolve(__dirname, '..', '..', 'assets', 'icon-128.png'),
  ];
  return candidates.find((p) => existsSync(p)) || '';
}

function showPowerShellBalloon(alert) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolveDone) => {
    const psScript = [
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '$n = New-Object System.Windows.Forms.NotifyIcon',
      '$n.Icon = [System.Drawing.SystemIcons]::Information',
      '$n.Visible = $true',
      '$n.ShowBalloonTip(8000, $env:GCP_NOTIFY_TITLE, $env:GCP_NOTIFY_MSG, [System.Windows.Forms.ToolTipIcon]::Info)',
      'Start-Sleep -Milliseconds 8500',
      '$n.Dispose()',
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psScript], {
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        GCP_NOTIFY_TITLE: String(alert.title || 'Gemini Cat Quota Alert'),
        GCP_NOTIFY_MSG: String(alert.message || ''),
      },
    });
    child.once('error', () => resolveDone(false));
    child.once('exit', (code) => resolveDone(code === 0));
  });
}

const pyQtProbeCache = new Map();

function hasPyQt6(pyExe) {
  if (pyQtProbeCache.has(pyExe)) return pyQtProbeCache.get(pyExe);
  let ok = false;
  try {
    const res = spawnSync(pyExe, ['-c', 'import PyQt6'], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 3000,
    });
    ok = res.status === 0;
  } catch {
    ok = false;
  }
  pyQtProbeCache.set(pyExe, ok);
  return ok;
}

export function showQuotaPopup(
  alert,
  { captureOut = '', duration = 12, wait = false, pythonBin } = {},
) {
  const scriptPath = resolvePopupScriptPath();
  if (!existsSync(scriptPath)) {
    return showPowerShellBalloon(alert).then((ok) => ({ ok, mode: 'powershell-fallback' }));
  }

  const pyExe = pythonBin || (process.platform === 'win32' ? 'python' : 'python3');
  if (!hasPyQt6(pyExe)) {
    return showPowerShellBalloon(alert).then((ok) => ({ ok, mode: 'powershell-fallback', reason: 'pyqt6-unavailable' }));
  }
  const args = [
    scriptPath,
    '--title',
    String(alert.title || ''),
    '--message',
    String(alert.message || ''),
    '--kind',
    alert.kind === 'bonus' ? 'bonus' : 'normal',
    '--duration',
    String(duration),
  ];
  const logoPath = resolveLogoPath();
  if (logoPath) args.push('--logo', logoPath);
  if (captureOut) args.push('--capture-out', captureOut);

  return new Promise((resolveDone) => {
    let settled = false;
    let launchError = false;
    const child = spawn(pyExe, args, {
      windowsHide: true,
      detached: !captureOut && !wait,
      stdio: captureOut || wait ? 'pipe' : 'ignore',
    });

    let stderrText = '';
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderrText += String(chunk);
      });
    }

    const fallbackAndResolve = async () => {
      if (settled) return;
      settled = true;
      const ok = await showPowerShellBalloon(alert);
      resolveDone({ ok, mode: 'powershell-fallback', stderr: stderrText.trim() });
    };

    child.once('error', () => {
      launchError = true;
      void fallbackAndResolve();
    });

    child.once('exit', (code) => {
      if (settled) return;
      if (code === 0) {
        settled = true;
        resolveDone({ ok: true, mode: 'pyqt6', captureOut: captureOut || null });
      } else {
        void fallbackAndResolve();
      }
    });

    if (!captureOut && !wait) {
      const aliveTimer = setTimeout(() => {
        if (settled || launchError) return;
        settled = true;
        try {
          child.unref();
        } catch {}
        resolveDone({ ok: true, mode: 'pyqt6-detached' });
      }, 2000);
      aliveTimer.unref?.();
    }
  });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
  }
  if (process.platform === 'win32') {
    try {
      const res = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf8',
        windowsHide: true,
      });
      const out = String(res.stdout || '').trim();
      if (!out || /^INFO:/i.test(out)) return false;
      const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const matched = lines.some((line) => line.toLowerCase().includes(`"${pid}"`));
      if (!matched) return false;
    } catch {}
  }
  return true;
}

export function acquireDaemonLock(lockPath) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx');
      try {
        writeFileSync(fd, token, 'utf8');
      } finally {
        closeSync(fd);
      }
      const release = () => {
        try {
          if (existsSync(lockPath) && readFileSync(lockPath, 'utf8').trim() === token) {
            unlinkSync(lockPath);
          }
        } catch {}
      };
      return { acquired: true, release };
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw err;
      }
      let existingRaw = '';
      let existingPid = NaN;
      try {
        existingRaw = readFileSync(lockPath, 'utf8').trim();
        existingPid = Number.parseInt(existingRaw.split(':')[0] || '', 10);
      } catch {}
      if (isPidAlive(existingPid)) {
        return { acquired: false, existingPid };
      }
      try {
        if (!existingRaw || readFileSync(lockPath, 'utf8').trim() === existingRaw) {
          unlinkSync(lockPath);
        }
      } catch {}
    }
  }
  return { acquired: false, existingPid: NaN };
}

export function pollQuotaStateShared({
  samplesPath = getDefaultQuotaSamplesPath(),
  statePath = getDefaultWatcherStatePath(),
  nowMs = Date.now(),
  locale,
} = {}) {
  const curPools = parseQuotaPools(readQuotaSamples(samplesPath));
  const result = withFileLockSync(statePath, () => {
    const prevState = readJsonSafe(statePath, null);
    if (!prevState || !prevState.pools) {
      const seeded = seedInitialQuotaState(curPools, nowMs);
      writeJsonAtomicSync(statePath, seeded);
      return { alerts: [], changed: true };
    }
    const { alerts: newAlerts, nextState } = evaluateQuotaTransitions(prevState, curPools, nowMs, { locale });
    const poolsChanged = JSON.stringify(prevState.pools) !== JSON.stringify(nextState.pools);
    const keysChanged = JSON.stringify(prevState.emittedKeys || []) !== JSON.stringify(nextState.emittedKeys || []);
    const changed = poolsChanged || keysChanged || newAlerts.length > 0;
    if (changed) {
      writeJsonAtomicSync(statePath, nextState);
    }
    return { alerts: newAlerts, changed };
  });
  return { pools: curPools, alerts: result.alerts, changed: result.changed };
}

export function startQuotaWatcherDaemon({
  samplesPath = getDefaultQuotaSamplesPath(),
  statePath = getDefaultWatcherStatePath(),
  lockPath = getDefaultWatcherLockPath(),
  intervalMs = DEFAULT_POLL_INTERVAL_MS,
  watchDebounceMs = 2000,
  locale,
  onAlert,
} = {}) {
  const lock = acquireDaemonLock(lockPath);
  if (!lock.acquired) {
    return { alreadyRunning: true, existingPid: lock.existingPid, stop: () => {} };
  }

  let stopped = false;
  let activePoll = null;
  let queuedPoll = false;
  const runPollCycle = async () => {
    if (stopped) return;
    const { alerts } = pollQuotaStateShared({ samplesPath, statePath, nowMs: Date.now(), locale });
    for (const alert of alerts) {
      if (onAlert) await onAlert(alert);
      else await showQuotaPopup(alert);
    }
  };

  const poll = () => {
    if (stopped) return Promise.resolve();
    if (activePoll) {
      queuedPoll = true;
      return activePoll;
    }
    activePoll = (async () => {
      try {
        do {
          queuedPoll = false;
          await runPollCycle();
        } while (queuedPoll && !stopped);
      } finally {
        activePoll = null;
      }
    })();
    return activePoll;
  };

  void poll();
  const safeInterval = Math.max(1000, Number(intervalMs) || DEFAULT_POLL_INTERVAL_MS);
  const timer = setInterval(() => void poll(), safeInterval);

  let watcher = null;
  let watchedDirPath = '';
  let debounceTimer = null;
  let missingDirRetryTimer = null;
  let missingDirRetryDelayMs = MISSING_DIR_RETRY_BASE_MS;
  const scheduleDebouncedPoll = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    const delay = Math.max(50, Number(watchDebounceMs) || 2000);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void poll();
    }, delay);
    debounceTimer.unref?.();
  };

  const samplesDir = resolve(dirname(samplesPath));
  const targetName = basename(samplesPath).toLowerCase();

  function findNearestExistingParent(dirPath) {
    let cur = resolve(dirPath);
    while (cur) {
      if (existsSync(cur)) return cur;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return '';
  }

  function closeWatcher() {
    try {
      watcher?.close();
    } catch {}
    watcher = null;
    watchedDirPath = '';
  }

  function clearMissingRetry() {
    if (missingDirRetryTimer) {
      clearTimeout(missingDirRetryTimer);
      missingDirRetryTimer = null;
    }
  }

  function ensureWatcher() {
    if (stopped) return;
    const targetExists = existsSync(samplesDir);
    const desiredDir = targetExists ? samplesDir : findNearestExistingParent(samplesDir);
    if (watcher && watchedDirPath === desiredDir) {
      if (targetExists) {
        clearMissingRetry();
        missingDirRetryDelayMs = MISSING_DIR_RETRY_BASE_MS;
      }
      return;
    }
    closeWatcher();
    if (desiredDir) {
      try {
        watcher = watch(desiredDir, { persistent: false }, (_eventType, filename) => {
          if (stopped) return;
          if (targetExists) {
            if (filename && String(filename).toLowerCase() !== targetName) return;
            scheduleDebouncedPoll();
          } else if (existsSync(samplesDir)) {
            clearMissingRetry();
            missingDirRetryDelayMs = MISSING_DIR_RETRY_BASE_MS;
            ensureWatcher();
            scheduleDebouncedPoll();
          }
        });
        watcher.on('error', () => {
          closeWatcher();
          scheduleMissingDirRetry();
        });
        watcher.unref?.();
        watchedDirPath = desiredDir;
      } catch {
        closeWatcher();
      }
    }
    if (targetExists) {
      clearMissingRetry();
      missingDirRetryDelayMs = MISSING_DIR_RETRY_BASE_MS;
    } else {
      scheduleMissingDirRetry();
    }
  }

  function scheduleMissingDirRetry() {
    if (stopped || missingDirRetryTimer) return;
    const delay = Math.min(MISSING_DIR_RETRY_MAX_MS, Math.max(1000, missingDirRetryDelayMs));
    missingDirRetryDelayMs = Math.min(MISSING_DIR_RETRY_MAX_MS, delay * 2);
    missingDirRetryTimer = setTimeout(() => {
      missingDirRetryTimer = null;
      if (stopped) return;
      if (existsSync(samplesDir)) {
        missingDirRetryDelayMs = MISSING_DIR_RETRY_BASE_MS;
        ensureWatcher();
        void poll();
      } else {
        ensureWatcher();
      }
    }, delay);
    missingDirRetryTimer.unref?.();
  }

  ensureWatcher();

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    clearMissingRetry();
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    closeWatcher();
    lock.release();
  };

  process.once('exit', () => lock.release());
  process.once('SIGINT', () => {
    stop();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    stop();
    process.exit(0);
  });

  return { alreadyRunning: false, pid: process.pid, intervalMs: safeInterval, stop, pollOnce: poll };
}

function getArgValue(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return '';
  return argv[idx + 1];
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const argv = process.argv.slice(2);
  const cliLocale = detectLocale(getArgValue(argv, '--locale'));
  if (argv.includes('--test-popup')) {
    const isBonus = argv.includes('--bonus');
    const captureOut = getArgValue(argv, '--capture-out');
    const durationRaw = getArgValue(argv, '--duration');
    const duration = durationRaw ? Number(durationRaw) || 12 : 12;
    const wait = argv.includes('--wait');
    const alert = isBonus
      ? buildBonusAlert('gemini', Date.now() + 3_600_000, cliLocale)
      : buildFiveHourAlert('gemini', 'Gemini', Date.now() + 5 * 3_600_000, cliLocale);
    showQuotaPopup(alert, { captureOut, duration, wait })
      .then((res) => {
        console.log(JSON.stringify(res));
        if (!res.ok) process.exitCode = 1;
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  } else if (argv.includes('--daemon')) {
    const intervalRaw = getArgValue(argv, '--interval-ms');
    const intervalMs = intervalRaw ? Number(intervalRaw) || DEFAULT_POLL_INTERVAL_MS : DEFAULT_POLL_INTERVAL_MS;
    const daemon = startQuotaWatcherDaemon({ intervalMs, locale: cliLocale });
    if (daemon.alreadyRunning) {
      console.log(`Quota watcher already running (pid ${daemon.existingPid}), exiting.`);
      process.exit(0);
    }
    console.log(`Gemini Cat Quota Watcher daemon started (pid ${daemon.pid}, interval ${intervalMs}ms, locale ${cliLocale})`);
  }
}
