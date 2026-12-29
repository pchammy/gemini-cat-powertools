import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';

/**
 * Cross-process sync contract (T3, mirrored by Python desktop/pet_platform.py):
 * - Lock file: `typing-stats.json.lock` created via `wx` / `O_CREAT|O_EXCL`
 * - Token: `<pid>:<timestampMs>:<rand>`; reclaimed only if owner PID is dead or ageMs > 15000ms
 *   (re-verified before unlink on steal and release).
 * - Mutation path always runs atomic read-modify-write merge inside `withFileLockSync`.
 */
export const TYPING_STATS_FILENAME = 'typing-stats.json';
export const TYPING_STATS_LOCK_FILENAME = 'typing-stats.json.lock';
export const DEFAULT_MAX_STAT_ENTRIES = 2000;
export const MAX_DELTA_COUNT_PER_CALL = 10_000;
export const MAX_DAILY_HISTORY_DAYS = 30;

const ALLOWED_KEY_CODES = new Set([
  'Escape', 'Backspace', 'Tab', 'Enter', 'Space', 'Slash', 'Backslash',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote',
  'Backquote', 'Comma', 'Period', 'CapsLock', 'Delete', 'Insert', 'Home',
  'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
  'MetaLeft', 'MetaRight', 'ContextMenu', 'ScrollLock', 'Pause', 'PrintScreen',
  'NumLock',
]);

export function isAllowedKeyCode(key) {
  if (typeof key !== 'string' || !key || key.length > 24) return false;
  if (ALLOWED_KEY_CODES.has(key)) return true;
  if (/^Key[A-Z]$/.test(key)) return true;
  if (/^Digit[0-9]$/.test(key)) return true;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
  if (/^Numpad([0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)$/.test(key)) return true;
  return false;
}

function toSafeCount(rawVal, maxCap = Number.MAX_SAFE_INTEGER) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(maxCap, Math.round(num));
}

const SPECIAL_KEY_LABELS = {
  ' ': '空格',
  Space: '空格',
  '\n': '回车 ↵',
  '\r': '回车 ↵',
  Enter: '回车 ↵',
  NumpadEnter: '小键盘↵',
  Backspace: '退格 ⌫',
  Tab: 'Tab ⇥',
  Escape: 'Esc',
  CapsLock: 'Caps',
  ShiftLeft: 'L-Shift',
  ShiftRight: 'R-Shift',
  ControlLeft: 'L-Ctrl',
  ControlRight: 'R-Ctrl',
  AltLeft: 'L-Alt',
  AltRight: 'R-Alt',
  MetaLeft: 'Win',
  MetaRight: 'R-Win',
  ContextMenu: 'Menu',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Insert: 'Ins',
  Delete: 'Del',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  NumLock: 'Num',
  NumpadDivide: 'Num/',
  NumpadMultiply: 'Num*',
  NumpadSubtract: 'Num-',
  NumpadAdd: 'Num+',
  NumpadDecimal: 'Num.',
  PrintScreen: 'PrtSc',
  ScrollLock: 'ScrLk',
  Pause: 'Pause',
};

export function isEnglishLetter(ch) {
  return typeof ch === 'string' && /^[a-z]$/i.test(ch);
}

export function filterEnglishCharMap(map) {
  if (!map || typeof map !== 'object') return {};
  const out = {};
  for (const [k, rawVal] of Object.entries(map)) {
    if (!isEnglishLetter(k)) continue;
    const n = toSafeCount(rawVal);
    if (n <= 0) continue;
    const lower = k.toLowerCase();
    out[lower] = Math.min(Number.MAX_SAFE_INTEGER, (out[lower] || 0) + n);
  }
  return out;
}

function sanitizeKeyCountMap(map) {
  if (!map || typeof map !== 'object') return {};
  const out = {};
  for (const [k, rawVal] of Object.entries(map)) {
    if (!isAllowedKeyCode(k)) continue;
    const n = toSafeCount(rawVal);
    if (n <= 0) continue;
    out[k] = Math.min(Number.MAX_SAFE_INTEGER, (out[k] || 0) + n);
  }
  return out;
}

function sanitizeDailyHistory(history) {
  if (!Array.isArray(history)) return [];
  const byDate = new Map();
  for (const entry of history) {
    if (!entry || typeof entry !== 'object') continue;
    const date = typeof entry.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : '';
    if (!date) continue;
    byDate.set(date, {
      date,
      chars: toSafeCount(entry.chars),
      keystrokes: toSafeCount(entry.keystrokes),
    });
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_DAILY_HISTORY_DAYS);
}

function sumCountMap(map) {
  let sum = 0;
  for (const v of Object.values(map || {})) {
    sum += toSafeCount(v);
  }
  return Math.min(Number.MAX_SAFE_INTEGER, sum);
}

export function getLocalDateKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function createEmptyTypingStats(dateKey = getLocalDateKey()) {
  return {
    version: 1,
    todayDate: dateKey,
    totalChars: 0,
    todayChars: 0,
    totalKeystrokes: 0,
    todayKeystrokes: 0,
    charCounts: {},
    todayCharCounts: {},
    keyCounts: {},
    todayKeyCounts: {},
    dailyHistory: [],
    updatedAt: Date.now(),
  };
}

export function ensureTodayBucket(stats, dateKey = getLocalDateKey()) {
  const base = createEmptyTypingStats(dateKey);
  if (!stats || typeof stats !== 'object') return base;
  const charCounts = filterEnglishCharMap(stats.charCounts);
  const todayCharCounts = filterEnglishCharMap(stats.todayCharCounts);
  const dailyHistory = sanitizeDailyHistory(stats.dailyHistory);
  const prevDate = typeof stats.todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stats.todayDate)
    ? stats.todayDate
    : dateKey;
  const out = {
    version: 1,
    todayDate: prevDate,
    totalChars: sumCountMap(charCounts),
    todayChars: sumCountMap(todayCharCounts),
    totalKeystrokes: toSafeCount(stats.totalKeystrokes),
    todayKeystrokes: toSafeCount(stats.todayKeystrokes),
    charCounts,
    todayCharCounts,
    keyCounts: sanitizeKeyCountMap(stats.keyCounts),
    todayKeyCounts: sanitizeKeyCountMap(stats.todayKeyCounts),
    dailyHistory,
    updatedAt: toSafeCount(stats.updatedAt) || Date.now(),
  };
  if (out.todayDate !== dateKey) {
    if (out.todayChars > 0 || out.todayKeystrokes > 0) {
      out.dailyHistory = sanitizeDailyHistory([
        ...out.dailyHistory,
        { date: out.todayDate, chars: out.todayChars, keystrokes: out.todayKeystrokes },
      ]);
    }
    out.todayDate = dateKey;
    out.todayChars = 0;
    out.todayKeystrokes = 0;
    out.todayCharCounts = {};
    out.todayKeyCounts = {};
  }
  return out;
}

export function pruneCountMap(map, maxEntries = DEFAULT_MAX_STAT_ENTRIES) {
  if (!map || typeof map !== 'object') return {};
  const keys = Object.keys(map);
  if (keys.length <= maxEntries + 200) return map;
  const kept = keys
    .map((k) => [k, toSafeCount(map[k])])
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxEntries);
  return Object.fromEntries(kept);
}

function addCountMap(target, deltaMap, normalizeKey = null) {
  if (!deltaMap || typeof deltaMap !== 'object') return 0;
  let sum = 0;
  for (const [k, rawVal] of Object.entries(deltaMap)) {
    if (typeof k !== 'string' || !k || k.length > 32) continue;
    const normKey = normalizeKey ? normalizeKey(k) : k;
    if (!normKey) continue;
    const n = toSafeCount(rawVal, MAX_DELTA_COUNT_PER_CALL);
    if (n <= 0) continue;
    target[normKey] = Math.min(Number.MAX_SAFE_INTEGER, toSafeCount(target[normKey]) + n);
    sum += n;
  }
  return Math.min(MAX_DELTA_COUNT_PER_CALL * 10, sum);
}

const normalizeEnglishCharKey = (k) => (isEnglishLetter(k) ? k.toLowerCase() : '');
const normalizeAllowedKeyCode = (k) => (isAllowedKeyCode(k) ? k : '');

export function mergeTypingDelta(stats, delta, dateKey = getLocalDateKey()) {
  const s = ensureTodayBucket(stats, dateKey);
  if (!delta || typeof delta !== 'object') return s;

  const addedChars = addCountMap(s.charCounts, delta.chars, normalizeEnglishCharKey);
  addCountMap(s.todayCharCounts, delta.chars, normalizeEnglishCharKey);
  s.totalChars = Math.min(Number.MAX_SAFE_INTEGER, s.totalChars + addedChars);
  s.todayChars = Math.min(Number.MAX_SAFE_INTEGER, s.todayChars + addedChars);

  const addedKeys = addCountMap(s.keyCounts, delta.keys, normalizeAllowedKeyCode);
  addCountMap(s.todayKeyCounts, delta.keys, normalizeAllowedKeyCode);
  const explicitKeyInc = delta.keyCount != null
    ? toSafeCount(delta.keyCount, MAX_DELTA_COUNT_PER_CALL)
    : addedKeys;
  s.totalKeystrokes = Math.min(Number.MAX_SAFE_INTEGER, s.totalKeystrokes + explicitKeyInc);
  s.todayKeystrokes = Math.min(Number.MAX_SAFE_INTEGER, s.todayKeystrokes + explicitKeyInc);

  s.charCounts = pruneCountMap(s.charCounts);
  s.todayCharCounts = pruneCountMap(s.todayCharCounts);
  s.keyCounts = pruneCountMap(s.keyCounts);
  s.todayKeyCounts = pruneCountMap(s.todayKeyCounts);
  s.updatedAt = Date.now();
  return s;
}

export function formatStatDisplayLabel(raw, kind = 'char') {
  if (typeof raw !== 'string' || !raw) return '';
  if (SPECIAL_KEY_LABELS[raw]) return SPECIAL_KEY_LABELS[raw];
  if (kind === 'char' && isEnglishLetter(raw)) return raw.toUpperCase();
  if (raw.startsWith('Key') && raw.length === 4) return raw.slice(3);
  if (raw.startsWith('Digit') && raw.length === 6) return raw.slice(5);
  if (kind === 'char' && raw === ' ') return '空格';
  return raw;
}

export function getTopFrequencies(stats, { scope = 'all', category = 'chars', limit = 10 } = {}) {
  const s = ensureTodayBucket(stats);
  const isToday = scope === 'today';
  const charMap = isToday ? s.todayCharCounts : s.charCounts;
  const keyMap = isToday ? s.todayKeyCounts : s.keyCounts;
  const maxItems = Math.max(1, Math.min(50, Math.round(Number(limit) || 10)));

  const items = [];
  if (category === 'chars' || category === 'all') {
    for (const [raw, rawVal] of Object.entries(charMap || {})) {
      const count = Math.max(0, Math.round(Number(rawVal) || 0));
      if (count > 0) {
        const display = category === 'chars' ? raw.toUpperCase() : formatStatDisplayLabel(raw, 'char');
        items.push({ raw, display, count, kind: 'char' });
      }
    }
  }
  if (category === 'keys' || category === 'all') {
    for (const [raw, rawVal] of Object.entries(keyMap || {})) {
      const count = Math.max(0, Math.round(Number(rawVal) || 0));
      if (count <= 0) continue;
      if (category === 'all') {
        const display = formatStatDisplayLabel(raw, 'key');
        const isLetterOrDigit = raw.startsWith('Key') || raw.startsWith('Digit') || raw === 'Slash' || raw === 'Space';
        if (isLetterOrDigit) continue;
        items.push({ raw, display, count, kind: 'key' });
      } else {
        items.push({ raw, display: formatStatDisplayLabel(raw, 'key'), count, kind: 'key' });
      }
    }
  }

  const totalBase = Math.max(
    1,
    items.reduce((acc, it) => acc + it.count, 0),
  );
  return items
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .slice(0, maxItems)
    .map((it) => ({
      ...it,
      pct: Number(((it.count / totalBase) * 100).toFixed(1)),
    }));
}

function backupCorruptTypingStats(filePath) {
  try {
    if (existsSync(filePath)) {
      copyFileSync(filePath, `${filePath}.corrupt.bak`);
    }
  } catch {}
}

function sanitizeCleanStats(stats, dateKey = getLocalDateKey()) {
  const clean = ensureTodayBucket(stats, dateKey);
  clean.charCounts = pruneCountMap(clean.charCounts);
  clean.todayCharCounts = pruneCountMap(clean.todayCharCounts);
  clean.keyCounts = pruneCountMap(clean.keyCounts);
  clean.todayKeyCounts = pruneCountMap(clean.todayKeyCounts);
  return clean;
}

export function loadTypingStats(dataDir, nowMs = Date.now()) {
  const dateKey = getLocalDateKey(nowMs);
  const filePath = join(dataDir, TYPING_STATS_FILENAME);
  if (!existsSync(filePath)) return createEmptyTypingStats(dateKey);
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return ensureTodayBucket(parsed, dateKey);
  } catch {
    backupCorruptTypingStats(filePath);
    return createEmptyTypingStats(dateKey);
  }
}

export function saveTypingStats(dataDir, stats, nowMs = Date.now()) {
  const filePath = join(dataDir, TYPING_STATS_FILENAME);
  const dateKey = getLocalDateKey(nowMs);
  return withFileLockSync(filePath, () => {
    const clean = sanitizeCleanStats(stats, dateKey);
    writeJsonAtomicSync(filePath, clean);
    return clean;
  });
}

export function updateTypingStatsAtomic(dataDir, updater, nowMs = Date.now()) {
  const filePath = join(dataDir, TYPING_STATS_FILENAME);
  const dateKey = getLocalDateKey(nowMs);
  return withFileLockSync(filePath, () => {
    let current = createEmptyTypingStats(dateKey);
    if (existsSync(filePath)) {
      try {
        current = ensureTodayBucket(JSON.parse(readFileSync(filePath, 'utf8')), dateKey);
      } catch {
        backupCorruptTypingStats(filePath);
      }
    }
    const next = typeof updater === 'function' ? updater(current, dateKey) : current;
    const clean = sanitizeCleanStats(next, dateKey);
    writeJsonAtomicSync(filePath, clean);
    return clean;
  });
}

export function resetTypingStats(dataDir, nowMs = Date.now()) {
  const filePath = join(dataDir, TYPING_STATS_FILENAME);
  return withFileLockSync(filePath, () => {
    const empty = createEmptyTypingStats(getLocalDateKey(nowMs));
    writeJsonAtomicSync(filePath, empty);
    return empty;
  });
}
