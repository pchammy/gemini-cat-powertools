import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function resolveDefaultBrainDir(customBrainDir) {
  if (customBrainDir) return resolve(customBrainDir);
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(resolve(appData), 'brain');
}

export function isPathInsideDir(targetPath, rootDir) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  if (typeof rootDir !== 'string' || !rootDir.trim()) return false;
  try {
    const realRoot = realpathSync(resolve(rootDir));
    const realTarget = realpathSync(resolve(targetPath));
    const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const rel = relative(norm(realRoot), norm(realTarget));
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

const __sharedModuleDir = dirname(fileURLToPath(import.meta.url));
const _mediaJsonCache = new Map();

export function resolveMediaJsonPath(filename) {
  for (const candidate of [
    resolve(__sharedModuleDir, '..', 'media', filename),
    resolve(__sharedModuleDir, '..', '..', 'media', filename),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return resolve(__sharedModuleDir, '..', 'media', filename);
}

export function loadMediaJsonCached(filename, fallback = null) {
  const filePath = resolveMediaJsonPath(filename);
  try {
    if (!existsSync(filePath)) return fallback;
    const st = statSync(filePath);
    const sig = `${Math.round(st.mtimeMs)}:${st.size}`;
    const cached = _mediaJsonCache.get(filePath);
    if (cached && cached.sig === sig) return cached.data;
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    _mediaJsonCache.set(filePath, { sig, data: parsed });
    return parsed;
  } catch {
    return fallback;
  }
}

export function loadSharedRulesJson() {
  const data = loadMediaJsonCached('sharedRules.json', null);
  return data && typeof data === 'object' ? data : {};
}

export function loadPricingTableJson() {
  const data = loadMediaJsonCached('pricingTable.json', null);
  return data && typeof data === 'object' ? data : null;
}

const FALLBACK_REDACTION_PATTERNS = [
  { id: 'pem_private_key', pattern: '-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)', flags: 'gi', mode: 'replace', replacement: '[redacted]' },
  { id: 'bearer_token', pattern: '\\bBearer\\s+[A-Za-z0-9._~+/=-]{12,}', flags: 'gi', mode: 'replace', replacement: '[redacted]' },
  { id: 'basic_auth', pattern: '\\bBasic\\s+[A-Za-z0-9+/=]{8,}', flags: 'gi', mode: 'replace', replacement: '[redacted]' },
  { id: 'cookie_header', pattern: '(\\b(?:Set-)?Cookie\\s*:\\s*)[^\\r\\n]+', flags: 'gi', mode: 'preserve_group1', replacement: '$1[redacted]' },
  { id: 'kv_secret', pattern: '(\\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|secret|password|passwd|pwd|token)\\s*[:=]\\s*["\']?)[^\\s"\'&,;}{)]{4,}', flags: 'gi', mode: 'preserve_group1', replacement: '$1[redacted]' },
];

const _compiledRedactionCache = new WeakMap();

function getCompiledRedactionEntries() {
  const rules = loadSharedRulesJson();
  const cached = _compiledRedactionCache.get(rules);
  if (cached) return cached;
  const rawList = Array.isArray(rules?.redactionPatterns) && rules.redactionPatterns.length > 0
    ? rules.redactionPatterns
    : FALLBACK_REDACTION_PATTERNS;
  const compiled = [];
  for (const item of rawList) {
    if (!item || typeof item.pattern !== 'string' || !item.pattern) continue;
    try {
      const flags = typeof item.flags === 'string' && item.flags ? item.flags : 'g';
      const normalizedFlags = flags.includes('g') ? flags : `${flags}g`;
      compiled.push({
        id: String(item.id || ''),
        re: new RegExp(item.pattern, normalizedFlags),
        mode: String(item.mode || 'replace'),
      });
    } catch {}
  }
  _compiledRedactionCache.set(rules, compiled);
  return compiled;
}

export function redactTextWithSharedRules(text, { token = '[redacted]', skipIds = [] } = {}) {
  let out = String(text || '');
  const skip = skipIds.length > 0 ? new Set(skipIds) : null;
  for (const entry of getCompiledRedactionEntries()) {
    if (skip && skip.has(entry.id)) continue;
    entry.re.lastIndex = 0;
    if (entry.mode === 'preserve_group1_suffix') {
      out = out.replace(entry.re, `$1${token}@`);
    } else if (entry.mode === 'preserve_group1') {
      out = out.replace(entry.re, `$1${token}`);
    } else {
      out = out.replace(entry.re, token);
    }
  }
  return out;
}

export function resolvePluginDataDir(customDir) {
  if (customDir) return customDir;
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  if (process.env.ANTIGRAVITY_PLUGIN_DATA_DIR) return process.env.ANTIGRAVITY_PLUGIN_DATA_DIR;
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'gemini-cat-powertools');
}

export function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export const MAX_TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;

export function readTranscriptHeadAndTailSteps(
  transcriptPath,
  {
    headBytes = 65536,
    maxHeadBytes = 262144,
    initialTailBytes = 262144,
    maxTailBytes = MAX_TRANSCRIPT_TAIL_BYTES,
  } = {},
) {
  const st = statSync(transcriptPath);
  const size = st.size;
  if (size <= initialTailBytes) {
    return parseJsonLines(readFileSync(transcriptPath, 'utf8'));
  }

  const effectiveMaxTail = Math.max(initialTailBytes, Math.min(size, maxTailBytes));
  const fd = openSync(transcriptPath, 'r');
  try {
    let curHeadBytes = Math.min(headBytes, size);
    let headSteps = [];
    while (true) {
      const hBuf = Buffer.alloc(curHeadBytes);
      readSync(fd, hBuf, 0, curHeadBytes, 0);
      headSteps = parseJsonLines(hBuf.toString('utf8'));
      if (headSteps.length >= 2 || curHeadBytes >= maxHeadBytes || curHeadBytes >= size) {
        break;
      }
      curHeadBytes = Math.min(maxHeadBytes, size, curHeadBytes * 2);
    }

    let tailSteps = [];
    let tailWindow = Math.min(initialTailBytes, effectiveMaxTail);
    while (true) {
      const offset = Math.max(0, size - tailWindow);
      const len = size - offset;
      const tBuf = Buffer.alloc(len);
      readSync(fd, tBuf, 0, len, offset);
      let rawTail = tBuf.toString('utf8');
      if (offset > 0) {
        const nlIdx = rawTail.indexOf('\n');
        rawTail = nlIdx !== -1 ? rawTail.slice(nlIdx + 1) : '';
      }
      tailSteps = parseJsonLines(rawTail);
      const hasUserInTail = tailSteps.some(isRealUserInputStep);
      if (hasUserInTail || offset === 0 || tailWindow >= effectiveMaxTail) {
        break;
      }
      tailWindow = Math.min(effectiveMaxTail, tailWindow * 2);
    }

    if (tailWindow >= size) {
      return tailSteps;
    }

    const seenIdx = new Set();
    const merged = [];
    for (const s of headSteps.slice(0, 8)) {
      const k = s?.step_index != null ? `si:${s.step_index}` : `raw:${JSON.stringify(s).slice(0, 120)}`;
      if (!seenIdx.has(k)) {
        seenIdx.add(k);
        merged.push(s);
      }
    }
    for (const s of tailSteps) {
      const k = s?.step_index != null ? `si:${s.step_index}` : `raw:${JSON.stringify(s).slice(0, 120)}`;
      if (!seenIdx.has(k)) {
        seenIdx.add(k);
        merged.push(s);
      }
    }
    return merged;
  } finally {
    closeSync(fd);
  }
}

export const SUBAGENT_ASSIGNMENT_RE =
  /(?:\bsender=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\[swarm\]\s+new board message|You have just started\.\s*Your assignment|recorded on the board as #\d+)/i;

export const EXPLICIT_ERROR_RE = /(error|fail|failure|abort|exception)/i;

export function extractStepText(rawContent) {
  if (typeof rawContent === 'string') return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if (typeof part.text === 'string') return part.text;
          if (typeof part.content === 'string') return part.content;
        }
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (rawContent && typeof rawContent === 'object') {
    if (typeof rawContent.text === 'string') return rawContent.text;
    if (typeof rawContent.content === 'string') return rawContent.content;
  }
  return '';
}

export function parseToolArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs;
  }
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function isRealUserInputStep(step) {
  if (!step || step.type !== 'USER_INPUT') return false;
  return !/^Error: The stream was interrupted/i.test(extractStepText(step.content ?? step.text));
}

export function extractTaskTitle(rawContent) {
  const content = typeof rawContent === 'string' ? rawContent : '';
  const match = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  const body = (match ? match[1] : content).trim();
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^<[^>]+>$/.test(line));
  const title = lines[0] || '完成一轮对话任务';
  return title.length > 44 ? `${title.slice(0, 43)}…` : title;
}

export const CHATTER_MARKER_RE = /(?:\[(?:swarm|board|Notice|quota)\]|\bsender=)/i;

export function readTranscriptSlices(filePath, tailBytes = 65536) {
  const st = statSync(filePath);
  const size = st.size;
  if (size <= tailBytes) {
    const text = readFileSync(filePath, 'utf8');
    return { headText: text, tailText: text, mtimeMs: st.mtimeMs };
  }
  const fd = openSync(filePath, 'r');
  try {
    let headLen = Math.min(65536, size);
    let headText = '';
    while (true) {
      const headBuf = Buffer.alloc(headLen);
      readSync(fd, headBuf, 0, headLen, 0);
      headText = headBuf.toString('utf8');
      if (headText.includes('\n') || headLen >= 262144 || headLen >= size) {
        break;
      }
      headLen = Math.min(262144, size, headLen * 2);
    }

    const tailLen = Math.min(tailBytes, size);
    const tailBuf = Buffer.alloc(tailLen);
    readSync(fd, tailBuf, 0, tailLen, size - tailLen);
    const rawTail = tailBuf.toString('utf8');
    const nlIdx = rawTail.indexOf('\n');
    return {
      headText,
      tailText: nlIdx !== -1 ? rawTail.slice(nlIdx + 1) : rawTail,
      mtimeMs: st.mtimeMs,
    };
  } finally {
    closeSync(fd);
  }
}

export function parseJsonLines(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object') out.push(obj);
    } catch {}
  }
  return out;
}

export function isSubagentHeadSteps(headSteps) {
  for (let i = 0; i < Math.min(headSteps.length, 8); i += 1) {
    const step = headSteps[i];
    if (!step) continue;
    if (isRealUserInputStep(step)) return false;
    if (step.type === 'SYSTEM_MESSAGE') {
      const text = extractStepText(step.content ?? step.text);
      if (SUBAGENT_ASSIGNMENT_RE.test(text)) return true;
    }
  }
  return false;
}
