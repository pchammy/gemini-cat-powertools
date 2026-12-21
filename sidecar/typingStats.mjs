import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';

export const TYPING_STATS_FILENAME = 'typing-stats.json';
export const DEFAULT_MAX_STAT_ENTRIES = 2000;

const SPECIAL_KEY_LABELS = {
  ' ': '空格',
  Space: '空格',
  '\n': '回车 ↵',
  '\r': '回车 ↵',
  Enter: '回车 ↵',
  Backspace: '退格 ⌫',
  Tab: 'Tab ⇥',
  Escape: 'Esc',
  ShiftLeft: 'Shift',
  ControlLeft: 'Ctrl',
  AltLeft: 'Alt',
  Slash: '/',
};

export function isEnglishLetter(ch) {
  return typeof ch === 'string' && /^[a-z]$/i.test(ch);
}

export function filterEnglishCharMap(map) {
  if (!map || typeof map !== 'object') return {};
  const out = {};
  for (const [k, rawVal] of Object.entries(map)) {
    if (!isEnglishLetter(k)) continue;
    const n = Math.max(0, Math.round(Number(rawVal) || 0));
    if (n <= 0) continue;
    const lower = k.toLowerCase();
    out[lower] = (out[lower] || 0) + n;
  }
  return out;
}

function sumCountMap(map) {
  let sum = 0;
  for (const v of Object.values(map || {})) {
    sum += Math.max(0, Math.round(Number(v) || 0));
  }
  return sum;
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
    updatedAt: Date.now(),
  };
}

export function ensureTodayBucket(stats, dateKey = getLocalDateKey()) {
  const base = createEmptyTypingStats(dateKey);
  if (!stats || typeof stats !== 'object') return base;
  const charCounts = filterEnglishCharMap(stats.charCounts);
  const todayCharCounts = filterEnglishCharMap(stats.todayCharCounts);
  const out = {
    version: 1,
    todayDate: typeof stats.todayDate === 'string' && stats.todayDate ? stats.todayDate : dateKey,
    totalChars: sumCountMap(charCounts),
    todayChars: sumCountMap(todayCharCounts),
    totalKeystrokes: Math.max(0, Math.round(Number(stats.totalKeystrokes) || 0)),
    todayKeystrokes: Math.max(0, Math.round(Number(stats.todayKeystrokes) || 0)),
    charCounts,
    todayCharCounts,
    keyCounts: stats.keyCounts && typeof stats.keyCounts === 'object' ? { ...stats.keyCounts } : {},
    todayKeyCounts:
      stats.todayKeyCounts && typeof stats.todayKeyCounts === 'object' ? { ...stats.todayKeyCounts } : {},
    updatedAt: Math.max(0, Math.round(Number(stats.updatedAt) || Date.now())),
  };
  if (out.todayDate !== dateKey) {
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
    .map((k) => [k, Math.max(0, Math.round(Number(map[k]) || 0))])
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
    const n = Math.max(0, Math.round(Number(rawVal) || 0));
    if (n <= 0) continue;
    target[normKey] = Math.max(0, Math.round(Number(target[normKey]) || 0)) + n;
    sum += n;
  }
  return sum;
}

const normalizeEnglishCharKey = (k) => (isEnglishLetter(k) ? k.toLowerCase() : '');

export function mergeTypingDelta(stats, delta, dateKey = getLocalDateKey()) {
  const s = ensureTodayBucket(stats, dateKey);
  if (!delta || typeof delta !== 'object') return s;

  const addedChars = addCountMap(s.charCounts, delta.chars, normalizeEnglishCharKey);
  addCountMap(s.todayCharCounts, delta.chars, normalizeEnglishCharKey);
  s.totalChars += addedChars;
  s.todayChars += addedChars;

  const addedKeys = addCountMap(s.keyCounts, delta.keys);
  addCountMap(s.todayKeyCounts, delta.keys);
  const explicitKeyInc = delta.keyCount != null ? Math.max(0, Math.round(Number(delta.keyCount) || 0)) : addedKeys;
  s.totalKeystrokes += explicitKeyInc;
  s.todayKeystrokes += explicitKeyInc;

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

function sanitizeCleanStats(stats) {
  const clean = ensureTodayBucket(stats);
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
    return createEmptyTypingStats(dateKey);
  }
}

export function saveTypingStats(dataDir, stats) {
  const filePath = join(dataDir, TYPING_STATS_FILENAME);
  return withFileLockSync(filePath, () => {
    const clean = sanitizeCleanStats(stats);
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
      } catch {}
    }
    const next = typeof updater === 'function' ? updater(current, dateKey) : current;
    const clean = sanitizeCleanStats(next);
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
