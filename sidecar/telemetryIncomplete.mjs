import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';
import { readJsonSafe, redactTextWithSharedRules, resolvePluginDataDir } from './telemetryShared.mjs';

export const MAX_INCOMPLETE_TASKS = 12;
export const INCOMPLETE_TASKS_FILENAME = 'incomplete-tasks.json';
export const SECRET_KV_RE = /\b(api[_-]?key|token|secret|password)\s*([:=])\s*(['"]?)[^\s'"]+\3/gi;
export const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[A-Za-z0-9_-]{10,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}/gi,
];
export const URI_CRED_RE =
  /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|ftp(?:s)?|https?):\/\/)[^:\s/@"'`]+:[^@\s"'`]+@/gi;
export const ENV_EXPORT_RE =
  /\b(export\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g;
export const PS_ENV_RE =
  /(\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi;
export const CMD_SET_RE =
  /(^|[\r\n;&]\s*)(set\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;&|\r\n]+)/gim;
export const WIN_ABS_PATH_RE = /[A-Za-z]:\\(?:[^\\\s"'<>|]+[\\/])+([^\\\s"'<>|]+)/g;
export const POSIX_ABS_PATH_RE = /(?:^|[\s"'(=])(\/(?:Users|home|var|opt|tmp|etc|mnt|srv)\/(?:[^/\s"']+\/)*([^/\s"']+))/g;
export const PLANNER_BENIGN_FAIL_RE = /(?:\b0\s+failed\b|\b0\s+failures?\b|no\s+blocked|none\s+failed|without\s+fail|fixed\s+(?:the\s+)?failed|已修复|已解决|已完成|已通过|已清理|不再阻塞|无阻塞|没有未完成|全部通过|最高优先级红线|写入.*红线)/i;
export const COMMAND_FAIL_SIGNAL_RE = /(?:\bEPERM\b|\bEACCES\b|\bENOENT\b|AssertionError|error TS\d+|SyntaxError|TypeError|ReferenceError|ModuleNotFoundError|ImportError|FileNotFoundError|Traceback \(most recent call last\)|\bERR!\b|\bnpm error\b|FAILED\s*\((?:failures|errors)=[1-9])/i;
export const COMMAND_SEARCH_TOOL_RE = /^(?:rg|grep|findstr|select-string)\b/i;
export const ADVICE_ONLY_USER_RE = /(?:只提建议|先不要.*实现|先不改|先别改|不要修改代码|只分析|只评估|仅做评估)/;
export const CATEGORY_PRIORITY = {
  fix: 1,
  edit: 2,
  step: 3,
  blocked: 4,
};
export const VALID_CATEGORIES = new Set(['fix', 'edit', 'step', 'blocked']);
export const FILE_TARGET_RE = /\b([A-Za-z0-9_.-]+\.(?:tsx?|jsx?|mjs|cjs|py|css|html|json|md|yml|yaml|sql|sh|ps1)(?::\d+)?)\b/;
export const READONLY_PROBE_PREFIX_RE = /^(?:get-childitem|gci|ls|dir|get-content|gc|cat|type|head|tail|test-path|select-string|get-item|get-itemproperty|get-process|get-service|where-object|where\.exe|where|which|find|findstr|rg|grep|stat|file|pwd|echo|write-output|write-host|set-location|cd|pushd|popd)\b/i;
export const READONLY_GIT_RE = /^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i;
export const INLINE_EVAL_CMD_RE = /^(?:python3?|py|node)\s+(?:-c|-e|--eval)\b/i;
export const MUTATING_OR_TEST_VERB_RE = /\b(?:unittest|pytest|vitest|jest|mocha|assert|build|compile|deploy|migrate|write|unlink|remove|rm|mkdir|install|update|patch|save)\b/i;

export function redactAndShorten(rawText) {
  let s = String(rawText || '').replace(/<!--[\s\S]*?-->/g, ' ');
  s = redactTextWithSharedRules(s, { token: '[REDACTED]', skipIds: ['posix_home_path'] });
  s = s.replace(WIN_ABS_PATH_RE, (full) => {
    const parts = full.replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts.length >= 2) {
      const parent = parts[parts.length - 2];
      const base = parts[parts.length - 1];
      if (!/^[A-Za-z]:$/.test(parent) && !/^(?:Users|admin|home)$/i.test(parent)) {
        return `${parent}/${base}`;
      }
      return base;
    }
    return parts[parts.length - 1] || full;
  });
  s = s.replace(POSIX_ABS_PATH_RE, (m, full, base) => {
    const parts = full.split('/').filter(Boolean);
    if (parts.length >= 2 && /^(?:home|Users)$/i.test(parts[0])) {
      // S8: Never leak POSIX/macOS username segment (/home/<user>, /Users/<user>).
      if (parts.length === 2) return m.replace(full, '[REDACTED]');
      if (parts.length === 3) return m.replace(full, base);
      const parent = parts[parts.length - 2];
      return m.replace(full, `${parent}/${base}`);
    }
    const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
    const short = parent && !/^(?:Users|home|var|opt|tmp|etc|mnt|srv)$/i.test(parent)
      ? `${parent}/${base}`
      : base;
    return m.replace(full, short);
  });
  return s.replace(/\s+/g, ' ').trim();
}

export function cleanMarkdownLine(rawText) {
  let s = String(rawText || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/^\s*>\s*/, '')
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '')
    .replace(/^\[\s*[xX ]?\s*\]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(^|\s)__([^_]+)__(?=\s|$)/g, '$1$2')
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
    .replace(/[`*~]/g, '');
  return redactAndShorten(s);
}

export function smartTruncate(rawText, maxLen) {
  const s = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxLen) return s;
  const slice = s.slice(0, maxLen - 1);
  const minCut = Math.floor(maxLen * 0.62);
  let cutIdx = -1;
  for (const ch of ['。', '；', '！', '？', ';', '，', ',', '：', ':', ' ']) {
    const idx = slice.lastIndexOf(ch);
    if (idx >= minCut && idx > cutIdx) {
      cutIdx = idx;
    }
  }
  const head = (cutIdx >= minCut ? slice.slice(0, cutIdx) : slice).replace(/[，,;；：:\s]+$/, '').trim();
  return `${head || slice}…`;
}

export function extractTargetHint(rawText, fallback = '') {
  const cleaned = redactAndShorten(rawText);
  const fileMatch = cleaned.match(FILE_TARGET_RE);
  if (fileMatch) {
    return smartTruncate(fileMatch[1], 28);
  }
  const pathMatch = cleaned.match(/\b([A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+)\b/);
  if (pathMatch && !/^(?:api|http|https)\//i.test(pathMatch[1])) {
    return smartTruncate(pathMatch[1], 28);
  }
  const fb = cleanMarkdownLine(fallback);
  return fb ? smartTruncate(fb, 28) : '';
}

export function inferCategory(raw, textForGuess = '') {
  const explicit = String(raw?.category || '').trim().toLowerCase();
  if (VALID_CATEGORIES.has(explicit)) return explicit;
  const source = String(raw?.source || '').trim().toLowerCase();
  if (source === 'failed-command') return 'fix';
  if (source === 'pending-step' || source === 'incomplete-goal') {
    return /(?:失败|报错|failed|error)/i.test(textForGuess) ? 'fix' : 'step';
  }
  if (source === 'deferred-todo') {
    return String(raw?.status || '').toLowerCase() === 'ready' ? 'edit' : 'blocked';
  }
  if (/(?:\bEPERM\b|\bEACCES\b|\bENOENT\b|error|failed|fixme|修复|报错|异常|失败)/i.test(textForGuess)) {
    return 'fix';
  }
  if (/(?:阻塞|卡点|blocked|等待|缺少|权限)/i.test(textForGuess)) {
    return 'blocked';
  }
  return 'edit';
}

function buildDefaultFollowUpPrompt({ category, title, detail, target }) {
  const tgt = target ? `（涉及 ${target}）` : '';
  const tail = detail && detail !== title ? `具体情况：${smartTruncate(detail, 180)}` : '';
  if (category === 'fix') {
    return [`请帮我修复这个问题：${title}${tgt}。`, tail].filter(Boolean).join('');
  }
  if (category === 'blocked') {
    return [`请帮我排查并推进这个阻塞项：${title}${tgt}。`, tail].filter(Boolean).join('');
  }
  if (category === 'step') {
    return [`请帮我继续完成这一步：${title}${tgt}。`, tail].filter(Boolean).join('');
  }
  return [`请帮我按这项需求修改：${title}${tgt}。`, tail].filter(Boolean).join('');
}

export function normalizeTaskFingerprint(text, source = '') {
  const slug = String(text || '')
    .toLowerCase()
    .replace(/\b(?:exit\s*code|code)\s*\d+\b/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const prefix = String(source || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const combined = prefix && slug && !slug.startsWith(`${prefix}:`) ? `${prefix}:${slug}` : slug || prefix;
  return combined.slice(0, 96);
}

export function sortIncompleteItems(items) {
  return [...items].sort((a, b) => {
    const pa = Number(a.priority) || CATEGORY_PRIORITY[a.category] || 3;
    const pb = Number(b.priority) || CATEGORY_PRIORITY[b.category] || 3;
    if (pa !== pb) return pa - pb;
    return (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0);
  });
}

export function normalizeIncompleteItem(raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const rawTitle = cleanMarkdownLine(raw.title ?? raw.text ?? raw.summary ?? '');
  if (!rawTitle) return null;
  const title = smartTruncate(rawTitle, 44);
  const text = smartTruncate(cleanMarkdownLine(raw.text ?? raw.title ?? raw.summary ?? ''), 80) || title;
  let detail = raw.detail != null ? cleanMarkdownLine(raw.detail) : '';
  if (!detail && rawTitle.length > title.length) {
    detail = smartTruncate(rawTitle, 320);
  } else if (detail) {
    detail = smartTruncate(detail, 320);
  }
  if (detail === title) detail = '';

  const source = String(raw.source || 'planner-note').trim() || 'planner-note';
  const category = inferCategory(raw, `${title} ${detail}`);
  const priority = Number.isFinite(Number(raw.priority))
    ? Math.max(1, Math.min(4, Math.round(Number(raw.priority))))
    : CATEGORY_PRIORITY[category] || 3;
  const target = raw.target ? smartTruncate(cleanMarkdownLine(raw.target), 28) : extractTargetHint(`${title} ${detail}`);
  const prompt = raw.prompt
    ? smartTruncate(redactAndShorten(raw.prompt), 280)
    : buildDefaultFollowUpPrompt({ category, title, detail, target });
  const checkKey = raw.checkKey ? String(raw.checkKey).trim() : '';

  const fingerprint = raw.fingerprint
    ? normalizeTaskFingerprint(raw.fingerprint)
    : normalizeTaskFingerprint(title, source);
  if (!fingerprint) return null;
  const id =
    String(raw.id || '').trim() ||
    `it-${createHash('sha1').update(fingerprint).digest('hex').slice(0, 10)}`;
  return {
    id,
    text,
    title,
    detail,
    category,
    priority,
    target,
    prompt,
    ...(checkKey ? { checkKey } : {}),
    source,
    createdAtMs: Number(raw.createdAtMs) > 0 ? Number(raw.createdAtMs) : nowMs,
    conversationId: String(raw.conversationId || ''),
    fingerprint,
  };
}

function readIncompleteTasksUnlocked(filePath) {
  const raw = readJsonSafe(filePath, { items: [], updatedAtMs: null });
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const seen = new Set();
  const items = [];
  for (const entry of rawItems) {
    const norm = normalizeIncompleteItem(entry);
    if (!norm || seen.has(norm.fingerprint)) continue;
    seen.add(norm.fingerprint);
    items.push(norm);
    if (items.length >= MAX_INCOMPLETE_TASKS) break;
  }
  return {
    items: sortIncompleteItems(items),
    updatedAtMs: Number(raw?.updatedAtMs) > 0 ? Number(raw.updatedAtMs) : null,
  };
}

function resolveIncompleteTaskUnlocked(filePath, idOrMatcher) {
  const current = readIncompleteTasksUnlocked(filePath);
  const matcher =
    typeof idOrMatcher === 'function'
      ? idOrMatcher
      : typeof idOrMatcher === 'string'
        ? (item) => {
            const needle = idOrMatcher.trim();
            if (!needle) return false;
            return (
              item.id === needle ||
              item.fingerprint === needle ||
              item.fingerprint === normalizeTaskFingerprint(needle)
            );
          }
        : idOrMatcher && typeof idOrMatcher === 'object'
          ? (item) =>
              (Boolean(idOrMatcher.id) && item.id === idOrMatcher.id) ||
              (Boolean(idOrMatcher.fingerprint) && item.fingerprint === idOrMatcher.fingerprint)
          : () => false;

  const remaining = current.items.filter((item) => !matcher(item));
  const removedCount = current.items.length - remaining.length;
  const updatedAtMs = Date.now();
  if (removedCount > 0 || !existsSync(filePath)) {
    writeJsonAtomicSync(filePath, { items: remaining, updatedAtMs });
  }
  return { items: remaining, updatedAtMs, removedCount };
}

export function readIncompleteTasks(dataDir) {
  const dir = resolvePluginDataDir(dataDir);
  return readIncompleteTasksUnlocked(join(dir, INCOMPLETE_TASKS_FILENAME));
}

export function upsertIncompleteTasks(dataDir, newItems) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, INCOMPLETE_TASKS_FILENAME);
  return withFileLockSync(filePath, () => {
    const current = readIncompleteTasksUnlocked(filePath);
    const byFp = new Map();
    const ordered = [];
    for (const item of current.items) {
      byFp.set(item.fingerprint, item);
      ordered.push(item);
    }

    const nowMs = Date.now();
    const incoming = Array.isArray(newItems) ? newItems : [];
    const touched = [];
    for (const raw of incoming) {
      const norm = normalizeIncompleteItem(raw, nowMs);
      if (!norm) continue;
      const existing = byFp.get(norm.fingerprint);
      if (existing) {
        const updated = {
          ...existing,
          text: norm.text,
          title: norm.title,
          detail: norm.detail,
          category: norm.category,
          priority: norm.priority,
          target: norm.target,
          prompt: norm.prompt,
          ...(norm.checkKey ? { checkKey: norm.checkKey } : {}),
          source: norm.source,
          conversationId: norm.conversationId || existing.conversationId,
        };
        byFp.set(norm.fingerprint, updated);
      } else {
        byFp.set(norm.fingerprint, norm);
        touched.push(norm);
      }
    }

    const existingUpdated = ordered.map((it) => byFp.get(it.fingerprint)).filter(Boolean);
    const merged = sortIncompleteItems([...touched, ...existingUpdated]).slice(0, MAX_INCOMPLETE_TASKS);
    const updatedAtMs = nowMs;
    writeJsonAtomicSync(filePath, { items: merged, updatedAtMs });
    return { items: merged, updatedAtMs };
  });
}

export function resolveIncompleteTask(dataDir, idOrMatcher) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, INCOMPLETE_TASKS_FILENAME);
  return withFileLockSync(filePath, () => resolveIncompleteTaskUnlocked(filePath, idOrMatcher));
}

export function clearIncompleteTasks(dataDir) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, INCOMPLETE_TASKS_FILENAME);
  return withFileLockSync(filePath, () => {
    const updatedAtMs = Date.now();
    writeJsonAtomicSync(filePath, { items: [], updatedAtMs });
    return { items: [], updatedAtMs };
  });
}

export function filterIncompleteTasksForConversation(items, conversationId = '') {
  if (!Array.isArray(items)) return [];
  const cid = String(conversationId || '').trim();
  if (!cid) return items;
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const itemCid = String(item.conversationId || '').trim();
    return !itemCid || itemCid === cid;
  });
}
