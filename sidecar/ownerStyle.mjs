import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readSecretJsonSync, withFileLockSync, writeFileAtomicSync, writeJsonAtomicSync, writeSecretJsonAtomicSync } from './atomicFs.mjs';
import { resolvePluginDataDir } from './telemetry.mjs';
import { redactTextWithSharedRules } from './telemetryShared.mjs';

export const OWNER_STYLE_FILENAME = 'owner-style.json';
export const OWNER_STYLE_SECRET_FILENAME = 'owner-style-secret.json';
export const OWNER_STYLE_CURSOR_FILENAME = 'owner-style-cursors.json';
export const PERSONA_MD_FILENAME = 'catgirl-persona.md';
export const PERSONA_SCENES = Object.freeze([
  'headpat',
  'bellyPet',
  'tailPet',
  'typingBurst',
  'taskComplete',
  'errorComfort',
  'nightCompanion',
  'welcome',
]);

export const DEFAULT_OWNER_STYLE_CONFIG = Object.freeze({
  enabled: false,
  noticeDismissed: false,
  aiDistillEnabled: false,
  autoDistillEnabled: false,
  aiProtocol: 'auto',
  aiModel: 'gemini-2.5-flash',
  aiDailyCap: 5,
  aiEstimatedTokensPerRun: 1800,
  autoDistillMinNewTraces: 15,
  autoDistillCooldownMs: 1800000,
  maxTraces: 200,
  maxTopics: 12,
  scanIntervalMs: 15000,
});

const SUBAGENT_ASSIGNMENT_RE =
  /(?:\bsender=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\[swarm\]\s+new board message|You have just started\.\s*Your assignment|recorded on the board as #\d+)/i;

const BILINGUAL_FILLERS = [
  '哈哈哈',
  '哈哈',
  '嗯嗯',
  '卧槽',
  '我靠',
  '确实',
  '感觉',
  '行吧',
  '好吧',
  '可以',
  '算了',
  '顺便',
  '顺手',
  '稍微',
  '直接',
  '喵',
  '嗯',
  '嘛',
  '诶',
  '哎',
  '呀',
  '哦',
  '噢',
  '哇',
  '啊',
  'okay',
  'cool',
  'nice',
  'haha',
  'nope',
  'yep',
  'btw',
  'tbh',
  'hmm',
  'lol',
  'wow',
  'pls',
  'plz',
  'thx',
  'ok',
  'oh',
];

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'had', 'just',
  'please', 'help', 'make', 'want', 'need', 'can', 'could', 'would', 'should', 'will',
  'you', 'your', 'our', 'are', 'was', 'were', 'been', 'being', 'how', 'what', 'why',
  'when', 'where', 'which', 'who', 'into', 'about', 'also', 'only', 'more', 'most',
  'like', 'some', 'very', 'good', 'well', 'much', 'many', 'then', 'than', 'them',
  'they', 'their', 'there', 'here', 'not', 'but', 'all', 'any', 'out', 'off', 'one',
  'two', 'new', 'use', 'using', 'used', 'get', 'got', 'set', 'let', 'run', 'fix',
  'add', 'see', 'try', 'now', 'still', 'same', 'both', 'each', 'via', 'per', 'etc',
  'http', 'https', 'www', 'com', 'org', 'net', 'file', 'line', 'code', 'true', 'false',
  'null', 'undefined', 'redacted', 'yes', 'yeah', 'okay', 'nice', 'cool', 'haha',
  'lol', 'btw', 'tbh', 'hmm', 'wow', 'yep', 'nope', 'pls', 'plz', 'thx',
]);

const ZH_STOP_PHRASES = [
  '可以吗', '能不能', '为什么', '怎么样', '怎么弄', '是什么', '有没有', '是不是',
  '帮我把', '请帮我', '帮我看', '帮我改', '帮我写', '帮我做', '我想让', '我希望',
  '我觉得', '我认为', '我需要', '我想要', '现在就', '顺便把', '顺手把',
  '这个', '那个', '这些', '那些', '这里', '那里', '一下', '一点', '一些', '已经',
  '没有', '还是', '然后', '但是', '不过', '如果', '因为', '所以', '而且', '或者',
  '应该', '可能', '需要', '想要', '帮我', '请问', '麻烦', '谢谢', '我们', '你们',
  '他们', '它们', '自己', '什么', '怎么', '如何', '哪儿', '哪里', '多少', '现在',
  '刚才', '之前', '之后', '时候', '东西', '地方', '问题', '部分', '直接', '稍微',
  '顺便', '顺手', '感觉', '确实', '哈哈', '嗯嗯', '算了', '好吧', '行吧', '可以',
  '不要', '不用', '不能', '不会', '不是', '就是', '都是', '还要', '也要', '都在',
  '有点', '不错', '看看', '继续', '再帮', '一下下', '挺好',
];

const ZH_STOP_CHARS_RE = /^[的了呢吗啊吧嘛哦噢呀嗯诶哎哇哈和与在是有就也都还要能会给把被让对从到为这那我你他她它很太挺真再先别]+|[的了呢吗啊吧嘛哦噢呀嗯诶哎哇哈和与在是有就也都还要能会给把被让对从到为这那我你他她它很太挺真再先别]+$/g;

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|ftp(?:s)?|https?):\/\/)[^:\s/@"'`]+:[^@\s"'`]+@/gi,
  /\b(export\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/g,
  /(\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&|]+)/gi,
  /(^|[\r\n;&]\s*)(set\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s;&|\r\n]+)/gim,
  /AIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[0-9A-Za-z_-]{16,}/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}/g,
  /\bgithub_pat_[0-9A-Za-z_]{20,}/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bya29\.[0-9A-Za-z._-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  /(?<!\d)\d{17}[\dXx](?!\d)/g,
  /\b(?:\d{1,3}\.){3}\d{1,3}\b/g,
  /\/(?:home|Users)\/[^/\s"'`]+(?:\/[^\s"'`]+)*/g,
  /((?:密码|口令|密钥)\s*(?:是|为|:|：)\s*)[^\s，。；,;'"`]{4,}/g,
  /((?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|pwd|token)\s*[:=]\s*["']?)[^\s"'&,;}{)]{6,}/gi,
];

function getLocalDayKey(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function resolveDefaultBrainDir(brainDir) {
  if (brainDir) return brainDir;
  const appData = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'brain');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function extractStepText(rawContent) {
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

function isRealUserInputStep(step) {
  if (!step || typeof step !== 'object' || step.type !== 'USER_INPUT') return false;
  const txt = extractStepText(step.content ?? step.text);
  return Boolean(txt) && !/^Error: The stream was interrupted/i.test(txt.trim());
}

function isSubagentHeadSteps(steps) {
  for (let i = 0; i < Math.min(steps.length, 8); i += 1) {
    const step = steps[i];
    if (!step) continue;
    if (isRealUserInputStep(step)) return false;
    if (step.type === 'SYSTEM_MESSAGE') {
      const txt = extractStepText(step.content ?? step.text);
      if (SUBAGENT_ASSIGNMENT_RE.test(txt)) return true;
    }
  }
  return false;
}

export function redactSecrets(text) {
  return redactTextWithSharedRules(text, { token: '[redacted]' });
}

export function sanitizeUserMessage(rawContent) {
  let text = extractStepText(rawContent);
  if (!text) return '';

  // Prefer explicit <USER_REQUEST> wrapper body when present.
  const userReqMatches = [...text.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/gi)];
  if (userReqMatches.length > 0) {
    text = userReqMatches.map((m) => m[1]).join('\n');
  } else {
    // Strip known system/metadata wrapper blocks if not inside USER_REQUEST.
    text = text.replace(
      /<(SYSTEM_MESSAGE|ADDITIONAL_METADATA|RULE|IDENTITY|TOOL_OUTPUT|CONVERSATION_TRANSCRIPT|USER_INFORMATION|CONTEXT)[^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    );
  }

  // Strip fenced code blocks (closed or trailing unclosed).
  text = text.replace(/```[\s\S]*?```/g, ' ');
  text = text.replace(/```[\s\S]*$/g, ' ');

  // Strip inline backticks (often shell commands, file identifiers, or snippets).
  text = text.replace(/`[^`\r\n]*`/g, ' ');

  // Strip remaining XML/HTML-like wrapper tags.
  text = text.replace(/<\/?[A-Za-z_][A-Za-z0-9_.:-]*(\s[^<>]*)?\/?>/g, ' ');

  // Drop shell command lines and URLs/file paths.
  const keptLines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => {
      if (!line) return false;
      if (/^(?:\$\s+|PS\s+[A-Za-z]:\\|>\s+|#!\/)/.test(line)) return false;
      if (/^(?:npm|node|python|pip|git|cd|ls|dir|cat|echo|curl|powershell|cmd)\s+\S/i.test(line)) return false;
      return true;
    });
  text = keptLines.join(' ');

  text = text.replace(/https?:\/\/\S+/gi, ' ');
  text = text.replace(/file:\/\/\S+/gi, ' ');
  text = text.replace(/[A-Za-z]:\\[^\s"'`]+/g, ' ');
  text = redactSecrets(text);
  text = text.replace(/\s+/g, ' ').trim();
  return text;
}

export function measurePunctuation(text) {
  const s = String(text || '');
  const withoutEllipsis = s.replace(/\.{2,}|…+/g, ' ');
  return {
    tilde: /[~～]/.test(s),
    exclaim: /[!！]/.test(s),
    ellipsis: /\.{2,}|…/.test(s),
    question: /[?？]/.test(s),
    period: /[。.]/.test(withoutEllipsis),
  };
}

export function extractKeywordsFromText(text) {
  const clean = String(text || '').replace(/\[redacted\]/gi, ' ');
  const out = [];

  // English tokens (letters/digits/hyphen, starting with a letter).
  for (const m of clean.matchAll(/\b[A-Za-z][A-Za-z0-9_-]{2,22}\b/g)) {
    const token = m[0].toLowerCase();
    if (EN_STOPWORDS.has(token)) continue;
    if (/^(?:true|false|null|\d+)$/.test(token)) continue;
    if (token.includes('_') && token.length > 18) continue;
    out.push(token);
  }

  // Chinese contiguous segments stripped of filler stopwords.
  for (const m of clean.matchAll(/[\u4e00-\u9fff]{2,14}/g)) {
    let seg = m[0];
    for (const sw of ZH_STOP_PHRASES) {
      if (seg.includes(sw)) seg = seg.replaceAll(sw, ' ');
    }
    for (let part of seg.split(/\s+/)) {
      part = part.replace(ZH_STOP_CHARS_RE, '').trim();
      if (part.length < 2) continue;
      if (part.length <= 6) {
        out.push(part);
      } else {
        out.push(part.slice(0, 4));
      }
    }
  }

  return out;
}

export function extractConversationTopics(messages, maxTopics = 3) {
  const counts = new Map();
  const lastIdx = new Map();
  const isTech = (s) => /^[a-z][a-z0-9_-]*$/.test(s);
  messages.forEach((msg, idx) => {
    const seenInMsg = new Set();
    for (const kw of extractKeywordsFromText(msg)) {
      const label = kw.slice(0, 18);
      if (!label || seenInMsg.has(label)) continue;
      seenInMsg.add(label);
      counts.set(label, (counts.get(label) || 0) + 1);
      lastIdx.set(label, idx);
    }
  });
  return [...counts.entries()]
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      const techDiff = (isTech(b[0]) ? 1 : 0) - (isTech(a[0]) ? 1 : 0);
      if (techDiff !== 0) return techDiff;
      const lenDiff = (b[0].length >= 2 && b[0].length <= 6 ? 1 : 0) - (a[0].length >= 2 && a[0].length <= 6 ? 1 : 0);
      if (lenDiff !== 0) return lenDiff;
      return (lastIdx.get(b[0]) || 0) - (lastIdx.get(a[0]) || 0) || a[0].localeCompare(b[0]);
    })
    .slice(0, Math.max(1, maxTopics))
    .map(([label]) => label);
}

function createEmptyPunctuationProfile() {
  return {
    tildeRate: 0,
    exclaimRate: 0,
    ellipsisRate: 0,
    questionRate: 0,
    periodRate: 0,
  };
}

export function createEmptyOwnerStyleState(nowMs = Date.now(), defaults = {}) {
  const dayKey = getLocalDayKey(nowMs);
  return {
    version: 2,
    optInDefaultMigrated: true,
    enabled: typeof defaults.enabled === 'boolean' ? defaults.enabled : DEFAULT_OWNER_STYLE_CONFIG.enabled,
    noticeDismissed:
      typeof defaults.noticeDismissed === 'boolean'
        ? defaults.noticeDismissed
        : typeof defaults.noticeSeen === 'boolean'
          ? defaults.noticeSeen
          : DEFAULT_OWNER_STYLE_CONFIG.noticeDismissed,
    totalTraces: 0,
    lastUpdatedAt: null,
    lastDistilledTotalTraces: 0,
    lastAutoDistillAttemptAt: null,
    recentTraces: [],
    recentTopics: [],
    topPhrases: [],
    fillers: [],
    punctuationProfile: createEmptyPunctuationProfile(),
    avgLen: 0,
    activeHours: {},
    stylePromptHint: '',
    tokenMode: 'local_zero_token',
    aiDistillEnabled:
      typeof defaults.aiDistillEnabled === 'boolean'
        ? defaults.aiDistillEnabled
        : DEFAULT_OWNER_STYLE_CONFIG.aiDistillEnabled,
    autoDistillEnabled:
      typeof defaults.autoDistillEnabled === 'boolean'
        ? defaults.autoDistillEnabled
        : DEFAULT_OWNER_STYLE_CONFIG.autoDistillEnabled,
    aiProtocol: sanitizeAiProtocol(defaults.aiProtocol || DEFAULT_OWNER_STYLE_CONFIG.aiProtocol),
    aiModel: typeof defaults.aiModel === 'string' && defaults.aiModel.trim() ? defaults.aiModel.trim() : DEFAULT_OWNER_STYLE_CONFIG.aiModel,
    aiDailyCount: 0,
    aiDailyCap:
      Number.isInteger(Number(defaults.aiDailyCap)) && Number(defaults.aiDailyCap) >= 0
        ? Math.min(50, Number(defaults.aiDailyCap))
        : DEFAULT_OWNER_STYLE_CONFIG.aiDailyCap,
    aiDayKey: dayKey,
    aiEstimatedTokensPerRun: DEFAULT_OWNER_STYLE_CONFIG.aiEstimatedTokensPerRun,
    lastAiTokensUsed: 0,
    lastAiDistilledAt: null,
    aiProfileSummary: null,
  };
}

function rollDailyCounter(state, nowMs = Date.now()) {
  const today = getLocalDayKey(nowMs);
  if (state.aiDayKey !== today) {
    state.aiDayKey = today;
    state.aiDailyCount = 0;
  }
  return state;
}

function normalizeOwnerStyleState(raw, nowMs = Date.now()) {
  const base = createEmptyOwnerStyleState(nowMs);
  if (!raw || typeof raw !== 'object') return base;
  const noticeDismissed = typeof raw.noticeDismissed === 'boolean' ? raw.noticeDismissed : base.noticeDismissed;
  const alreadyMigrated = raw.optInDefaultMigrated === true;
  const enabled = alreadyMigrated
    ? (typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled)
    : (noticeDismissed && typeof raw.enabled === 'boolean' ? raw.enabled : false);
  const aiDistillEnabled = typeof raw.aiDistillEnabled === 'boolean' ? raw.aiDistillEnabled : false;
  const autoDistillEnabled = aiDistillEnabled && raw.autoDistillEnabled === true;
  const aiDailyCap = Number.isFinite(Number(raw.aiDailyCap))
    ? Math.max(0, Math.min(50, Math.round(Number(raw.aiDailyCap))))
    : base.aiDailyCap;
  const aiProtocol = sanitizeAiProtocol(raw.aiProtocol || base.aiProtocol);
  const aiModel = sanitizeModelName(raw.aiModel || base.aiModel);
  const state = {
    ...base,
    version: 2,
    optInDefaultMigrated: true,
    enabled,
    noticeDismissed,
    totalTraces: Math.max(0, Math.round(Number(raw.totalTraces) || 0)),
    lastUpdatedAt: Number.isFinite(Number(raw.lastUpdatedAt)) ? Number(raw.lastUpdatedAt) : null,
    lastDistilledTotalTraces: Math.max(0, Math.round(Number(raw.lastDistilledTotalTraces) || 0)),
    lastAutoDistillAttemptAt: Number.isFinite(Number(raw.lastAutoDistillAttemptAt)) ? Number(raw.lastAutoDistillAttemptAt) : null,
    recentTraces: Array.isArray(raw.recentTraces) ? raw.recentTraces.slice(-DEFAULT_OWNER_STYLE_CONFIG.maxTraces) : [],
    recentTopics: Array.isArray(raw.recentTopics)
      ? raw.recentTopics.filter((x) => typeof x === 'string' && x.trim()).slice(0, DEFAULT_OWNER_STYLE_CONFIG.maxTopics)
      : [],
    topPhrases: Array.isArray(raw.topPhrases) ? raw.topPhrases.slice(0, 12) : [],
    fillers: Array.isArray(raw.fillers) ? raw.fillers.slice(0, 10) : [],
    punctuationProfile: {
      ...createEmptyPunctuationProfile(),
      ...(raw.punctuationProfile && typeof raw.punctuationProfile === 'object' ? raw.punctuationProfile : {}),
    },
    avgLen: Math.max(0, Math.round(Number(raw.avgLen) || 0)),
    activeHours: raw.activeHours && typeof raw.activeHours === 'object' && !Array.isArray(raw.activeHours) ? { ...raw.activeHours } : {},
    stylePromptHint: typeof raw.stylePromptHint === 'string' ? raw.stylePromptHint : '',
    tokenMode: aiDistillEnabled ? (autoDistillEnabled ? 'ai_auto' : 'ai_manual') : 'local_zero_token',
    aiDistillEnabled,
    autoDistillEnabled,
    aiProtocol,
    aiModel,
    aiDailyCount: Math.max(0, Math.round(Number(raw.aiDailyCount) || 0)),
    aiDailyCap,
    aiDayKey: typeof raw.aiDayKey === 'string' && raw.aiDayKey ? raw.aiDayKey : base.aiDayKey,
    aiEstimatedTokensPerRun: DEFAULT_OWNER_STYLE_CONFIG.aiEstimatedTokensPerRun,
    lastAiTokensUsed: Math.max(0, Math.round(Number(raw.lastAiTokensUsed) || 0)),
    lastAiDistilledAt: Number.isFinite(Number(raw.lastAiDistilledAt)) ? Number(raw.lastAiDistilledAt) : null,
    aiProfileSummary:
      raw.aiProfileSummary && typeof raw.aiProfileSummary === 'object' && !Array.isArray(raw.aiProfileSummary)
        ? {
            tone: String(raw.aiProfileSummary.tone || '').slice(0, 160),
            catchphrases: Array.isArray(raw.aiProfileSummary.catchphrases)
              ? raw.aiProfileSummary.catchphrases.map((x) => String(x).slice(0, 32)).filter(Boolean).slice(0, 8)
              : [],
            sentenceStyle: String(raw.aiProfileSummary.sentenceStyle || '').slice(0, 200),
            topicNotes: String(raw.aiProfileSummary.topicNotes || '').slice(0, 240),
            personaNotes: String(raw.aiProfileSummary.personaNotes || '').slice(0, 240),
          }
        : null,
  };
  return rollDailyCounter(state, nowMs);
}

function sanitizeAiProtocol(rawProtocol) {
  const cleaned = String(rawProtocol || '').trim().toLowerCase();
  if (cleaned === 'gemini' || cleaned === 'openai' || cleaned === 'auto') {
    return cleaned;
  }
  return DEFAULT_OWNER_STYLE_CONFIG.aiProtocol;
}

function sanitizeModelName(rawModel) {
  const cleaned = String(rawModel || '').trim();
  if (!cleaned || cleaned.includes('..') || !/^[a-zA-Z0-9._:/-]+$/.test(cleaned)) {
    return DEFAULT_OWNER_STYLE_CONFIG.aiModel;
  }
  return cleaned.slice(0, 80);
}

function countFillersInText(text, counts) {
  const lower = String(text || '').toLowerCase();
  for (const token of BILINGUAL_FILLERS) {
    if (/^[a-z]+$/.test(token)) {
      const re = new RegExp(`\\b${token}\\b`, 'g');
      const matches = lower.match(re);
      if (matches) counts.set(token, (counts.get(token) || 0) + matches.length);
    } else {
      let idx = 0;
      while ((idx = lower.indexOf(token, idx)) !== -1) {
        counts.set(token, (counts.get(token) || 0) + 1);
        idx += token.length;
      }
    }
  }
}

function recomputeStatsFromTraces(state) {
  const traces = Array.isArray(state.recentTraces) ? state.recentTraces : [];
  if (traces.length === 0) {
    state.fillers = [];
    state.topPhrases = [];
    state.punctuationProfile = createEmptyPunctuationProfile();
    state.avgLen = 0;
    state.activeHours = {};
    state.stylePromptHint = '';
    return state;
  }

  let totalLen = 0;
  let tildeHits = 0;
  let exclaimHits = 0;
  let ellipsisHits = 0;
  let questionHits = 0;
  let periodHits = 0;
  const fillerCounts = new Map();
  const phraseCounts = new Map();
  const hourCounts = {};

  for (const tr of traces) {
    const snippet = String(tr?.text || '');
    const msgLen = Math.max(0, Math.round(Number(tr?.len) || snippet.length));
    totalLen += msgLen;

    const p = tr?.punct || measurePunctuation(snippet);
    if (p.tilde) tildeHits += 1;
    if (p.exclaim) exclaimHits += 1;
    if (p.ellipsis) ellipsisHits += 1;
    if (p.question) questionHits += 1;
    if (p.period) periodHits += 1;

    if (tr?.hour != null && Number.isInteger(Number(tr.hour)) && Number(tr.hour) >= 0 && Number(tr.hour) <= 23) {
      const hKey = String(Number(tr.hour)).padStart(2, '0');
      hourCounts[hKey] = (hourCounts[hKey] || 0) + 1;
    }

    countFillersInText(snippet, fillerCounts);
    const seenPhrase = new Set();
    for (const kw of extractKeywordsFromText(snippet)) {
      if (kw.length < 2 || kw.length > 12 || seenPhrase.has(kw)) continue;
      seenPhrase.add(kw);
      phraseCounts.set(kw, (phraseCounts.get(kw) || 0) + 1);
    }
  }

  const n = traces.length;
  const round3 = (v) => Number((v / n).toFixed(3));
  state.avgLen = Math.round(totalLen / n);
  state.punctuationProfile = {
    tildeRate: round3(tildeHits),
    exclaimRate: round3(exclaimHits),
    ellipsisRate: round3(ellipsisHits),
    questionRate: round3(questionHits),
    periodRate: round3(periodHits),
  };
  state.fillers = [...fillerCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([token, count]) => ({ token, count }));

  const repeatedPhrases = [...phraseCounts.entries()].filter(([, c]) => c >= 2);
  const phrasePool = repeatedPhrases.length > 0 ? repeatedPhrases : [...phraseCounts.entries()];
  state.topPhrases = phrasePool
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([phrase, count]) => ({ phrase, count }));
  state.activeHours = hourCounts;

  const parts = [];
  if (state.avgLen <= 24) parts.push('偏好简短直白');
  else if (state.avgLen >= 70) parts.push('表达偏细致完整');
  else parts.push('句长适中');
  if (state.fillers.length > 0) {
    parts.push(`常用语气词「${state.fillers.slice(0, 3).map((x) => x.token).join('/')}」`);
  }
  if (state.punctuationProfile.tildeRate >= 0.2) parts.push('爱带波浪号~');
  else if (state.punctuationProfile.exclaimRate >= 0.25) parts.push('爱用感叹号!');
  else if (state.punctuationProfile.ellipsisRate >= 0.2) parts.push('常用省略号…');
  if (state.punctuationProfile.questionRate >= 0.3) parts.push('提问偏多');

  const peakHour = Object.entries(hourCounts).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (peakHour != null) parts.push(`活跃于 ${Number(peakHour)} 点前后`);
  state.stylePromptHint = parts.join('，');
  return state;
}

function readSecret(dataDir) {
  const secretPath = join(resolvePluginDataDir(dataDir), OWNER_STYLE_SECRET_FILENAME);
  const raw = readSecretJsonSync(secretPath, {});
  return {
    aiApiKey: typeof raw?.aiApiKey === 'string' ? raw.aiApiKey.trim() : '',
    aiEndpoint: typeof raw?.aiEndpoint === 'string' ? raw.aiEndpoint.trim() : '',
  };
}

function writeSecret(dataDir, nextSecret) {
  const secretPath = join(resolvePluginDataDir(dataDir), OWNER_STYLE_SECRET_FILENAME);
  withFileLockSync(secretPath, () => {
    const clean = {
      aiApiKey: typeof nextSecret.aiApiKey === 'string' ? nextSecret.aiApiKey.trim() : '',
      aiEndpoint: typeof nextSecret.aiEndpoint === 'string' ? nextSecret.aiEndpoint.trim() : '',
    };
    writeSecretJsonAtomicSync(secretPath, clean);
  });
}

export function resolvePersonaMdPath(dataDir) {
  return join(resolvePluginDataDir(dataDir), PERSONA_MD_FILENAME);
}

const DEFAULT_PERSONA_RULES_BODY = [
  '> 可自由编辑本节内容；AI 刷新人设或台词时会自动保留你的设定与禁区。',
  '- 对用户的称呼偏好：主人',
  '- 猫娘回应风格：自然贴合用户当下状态与语气，不要生硬拼贴「刚才聊了xxx」',
  '- 禁区/雷区：避免过度刷屏与生硬模板套话',
].join('\n');

const DEFAULT_MILESTONES_BODY = [
  '> 纯本地 0 Token 记录；AI 刷新人设或台词时会自动保留本节手写条目。',
  '- 初遇日: -',
  '- 连续编码 Streak: 0 天',
  '- 累计修复 Bug: 0',
].join('\n');

function formatLocalTimestamp(ms) {
  if (!Number.isFinite(Number(ms)) || Number(ms) <= 0) return '-';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function buildHabitsBlockLines(state, aiResult = null) {
  const sum = aiResult || state?.aiProfileSummary;
  if (sum && typeof sum === 'object' && (sum.tone || sum.sentenceStyle || sum.personaNotes)) {
    const catches = Array.isArray(sum.catchphrases) && sum.catchphrases.length > 0 ? sum.catchphrases.join(' / ') : '-';
    return [
      `- 语气倾向：${String(sum.tone || '-').trim()}`,
      `- 句式节奏：${String(sum.sentenceStyle || '-').trim()}`,
      `- 口癖偏好：${catches}`,
      `- 互动提示：${String(sum.personaNotes || sum.topicNotes || '-').trim()}`,
    ];
  }
  const hint = String(state?.stylePromptHint || '').trim();
  const phrases = Array.isArray(state?.topPhrases) ? state.topPhrases.slice(0, 6).map((x) => x.phrase).filter(Boolean) : [];
  const topics = Array.isArray(state?.recentTopics) ? state.recentTopics.slice(0, 6).filter(Boolean) : [];
  return [
    `- 语气与习惯：${hint || '暂无（累积对话痕迹或提炼后自动更新）'}`,
    `- 常用词片段：${phrases.length ? phrases.join('、') : '-'}`,
    `- 近期关注领域：${topics.length ? topics.join('、') : '-'}`,
  ];
}

export function renderPersonaMarkdown(state = {}, { aiResult = null, personaRulesBody = null, milestonesBody = null, sceneLinesMap = null, nowMs = Date.now() } = {}) {
  const rulesText = typeof personaRulesBody === 'string' && personaRulesBody.trim()
    ? personaRulesBody.trim()
    : DEFAULT_PERSONA_RULES_BODY;
  const milestonesText = typeof milestonesBody === 'string' && milestonesBody.trim()
    ? milestonesBody.trim()
    : DEFAULT_MILESTONES_BODY;
  const habitsLines = buildHabitsBlockLines(state, aiResult);
  const sceneBlocks = [];
  for (const scene of PERSONA_SCENES) {
    sceneBlocks.push(`### ${scene}`);
    const entries = Array.isArray(sceneLinesMap?.[scene]) ? sceneLinesMap[scene] : [];
    for (const entry of entries) {
      const clean = typeof entry === 'string' ? entry.trim() : String(entry?.text || '').trim();
      if (!clean) continue;
      const isAi = Boolean(entry && typeof entry === 'object' && entry.isAi);
      sceneBlocks.push(`- ${clean}${isAi ? ' [AI]' : ''}`);
    }
    sceneBlocks.push('');
  }
  const statusTxt = state?.enabled ? '启用中' : '已关闭（使用猫娘默认台词）';
  return [
    '<!-- gemini-cat-powertools persona file',
    '  说明：开启「个性化记忆与风格」后，本文件在本机记录你的说话习惯、猫娘专属人设与分场景台词池。',
    '  规则：「## 专属猫娘互动人设与禁区」与不带 [AI] 标记的手写台词会在 AI 自动刷新时完整保留。',
    '  提示：若未配置外部 Gemini API Key，也可在 Antigravity 对话中让助手读取近期习惯并按下方格式更新本文件。',
    '-->',
    '',
    '# Gemini 娘 · 用户专属人设与台词档案',
    '',
    '- 档案版本: 1',
    `- 状态: ${statusTxt}`,
    `- 最近更新: ${formatLocalTimestamp(nowMs)}`,
    '',
    '## 用户画像与说话习惯',
    '<!-- AI_HABITS_START -->',
    ...habitsLines,
    '<!-- AI_HABITS_END -->',
    '',
    '## 专属猫娘互动人设与禁区',
    rulesText,
    '',
    '## 里程碑与默契记录',
    milestonesText,
    '',
    '## 分场景专属台词池',
    '<!-- 每个分类下 `- ...` 为一条可用台词；带 `[AI]` 的行会在下次 AI 刷新时更新，不带 `[AI]` 的为你手写永久保留台词 -->',
    '',
    ...sceneBlocks,
  ].join('\n');
}

export function parsePersonaMarkdown(mdText = '') {
  const raw = String(mdText || '');
  const emptyScenes = {};
  const manualScenes = {};
  const aiScenes = {};
  for (const s of PERSONA_SCENES) {
    emptyScenes[s] = [];
    manualScenes[s] = [];
    aiScenes[s] = [];
  }

  let personaRulesText = '';
  const rulesMatch = raw.match(/##\s*专属猫娘互动人设与禁区\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/);
  if (rulesMatch) {
    personaRulesText = rulesMatch[1].trim();
  }

  let milestonesText = '';
  const milestonesMatch = raw.match(/##\s*里程碑与默契记录\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/);
  if (milestonesMatch) {
    milestonesText = milestonesMatch[1].trim();
  }

  let habitsText = '';
  const habitsMatch = raw.match(/<!--\s*AI_HABITS_START\s*-->([\s\S]*?)<!--\s*AI_HABITS_END\s*-->/);
  if (habitsMatch) {
    habitsText = habitsMatch[1].trim();
  }

  const poolMatch = raw.match(/##\s*分场景专属台词池\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/);
  let curScene = '';
  let totalCustomLines = 0;
  if (poolMatch) {
    for (const rawLine of poolMatch[1].split(/\r?\n/)) {
      const heading = rawLine.match(/^###\s+([A-Za-z0-9_-]+)\s*$/);
      if (heading) {
        curScene = PERSONA_SCENES.includes(heading[1]) ? heading[1] : '';
        continue;
      }
      if (!curScene) continue;
      const bullet = rawLine.match(/^\s*-\s+(.+?)\s*$/);
      if (!bullet) continue;
      let text = bullet[1].trim();
      if (!text || text.startsWith('<!--')) continue;
      const isAi = /^\[AI\](?:\s+|$)/i.test(text) || /\[AI\]\s*$/i.test(text);
      if (isAi) text = text.replace(/^\[AI\]\s*|\s*\[AI\]\s*$/gi, '').trim();
      if (!text) continue;
      if (!emptyScenes[curScene].includes(text)) {
        emptyScenes[curScene].push(text);
        totalCustomLines += 1;
      }
      if (isAi) aiScenes[curScene].push(text);
      else manualScenes[curScene].push(text);
    }
  }

  const rulesSummary = personaRulesText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('>') && !l.startsWith('<!--'))
    .slice(0, 3)
    .join(' | ')
    .slice(0, 180);

  return {
    rawText: raw,
    habitsText,
    personaRulesText,
    personaRulesSummary: rulesSummary,
    milestonesText,
    customLines: emptyScenes,
    manualLines: manualScenes,
    aiLines: aiScenes,
    totalCustomLines,
  };
}

export function mergePersonaMarkdown(existingMd, { state = {}, aiResult = null, clearAi = false, nowMs = Date.now() } = {}) {
  const parsedExisting = existingMd ? parsePersonaMarkdown(existingMd) : null;
  const sceneLinesMap = {};
  for (const scene of PERSONA_SCENES) {
    const manual = parsedExisting?.manualLines?.[scene] || [];
    const seen = new Set(manual.map((x) => x.toLowerCase()));
    const combined = manual.map((text) => ({ text, isAi: false }));
    if (!clearAi) {
      const nextAi = Array.isArray(aiResult?.customLines?.[scene])
        ? aiResult.customLines[scene]
        : (parsedExisting?.aiLines?.[scene] || []);
      for (const line of nextAi) {
        const clean = String(line || '').trim().replace(/\s*\[AI\]\s*$/i, '').trim();
        if (!clean || clean.length > 90) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push({ text: clean, isAi: true });
      }
    }
    sceneLinesMap[scene] = combined;
  }
  return renderPersonaMarkdown(state, {
    aiResult: clearAi ? null : aiResult,
    personaRulesBody: parsedExisting?.personaRulesText || DEFAULT_PERSONA_RULES_BODY,
    milestonesBody: parsedExisting?.milestonesText || DEFAULT_MILESTONES_BODY,
    sceneLinesMap,
    nowMs,
  });
}

export function loadPersonaFromDisk(dataDir) {
  const personaPath = resolvePersonaMdPath(dataDir);
  if (!existsSync(personaPath)) {
    const empty = {};
    for (const s of PERSONA_SCENES) empty[s] = [];
    return {
      exists: false,
      personaPath,
      personaUpdatedAt: null,
      personaRulesSummary: '',
      personaTotalLines: 0,
      customLines: empty,
      personaRulesText: DEFAULT_PERSONA_RULES_BODY,
    };
  }
  try {
    const st = statSync(personaPath);
    const md = readFileSync(personaPath, 'utf8');
    const parsed = parsePersonaMarkdown(md);
    return {
      exists: true,
      personaPath,
      personaUpdatedAt: Math.round(st.mtimeMs),
      personaRulesSummary: parsed.personaRulesSummary,
      personaTotalLines: parsed.totalCustomLines,
      customLines: parsed.customLines,
      personaRulesText: parsed.personaRulesText || DEFAULT_PERSONA_RULES_BODY,
    };
  } catch {
    const empty = {};
    for (const s of PERSONA_SCENES) empty[s] = [];
    return {
      exists: false,
      personaPath,
      personaUpdatedAt: null,
      personaRulesSummary: '',
      personaTotalLines: 0,
      customLines: empty,
      personaRulesText: DEFAULT_PERSONA_RULES_BODY,
    };
  }
}

export function ensurePersonaMarkdownFile(dataDir, state = null, { forceCreate = false, nowMs = Date.now() } = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const personaPath = resolvePersonaMdPath(dir);
  const st = state || loadOwnerStyleState(dir, nowMs);
  if (!existsSync(personaPath) && (forceCreate || st.enabled)) {
    withFileLockSync(personaPath, () => {
      if (!existsSync(personaPath)) {
        const initial = renderPersonaMarkdown(st, { nowMs });
        writeFileAtomicSync(personaPath, initial, 'utf8');
      }
    });
  }
  return loadPersonaFromDisk(dir);
}

export function getPersonaMarkdownSignature(dataDir) {
  const personaPath = resolvePersonaMdPath(dataDir);
  if (!existsSync(personaPath)) return 'missing';
  try {
    const st = statSync(personaPath);
    return `${Math.round(st.mtimeMs)}:${st.size}`;
  } catch {
    return 'error';
  }
}

function buildPublicResponse(state, secret, maxTraces = DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dataDir = null) {
  const cleanState = normalizeOwnerStyleState(state);
  const personaInfo = dataDir ? loadPersonaFromDisk(dataDir) : {
    exists: false,
    personaPath: resolvePersonaMdPath(dataDir),
    personaUpdatedAt: null,
    personaRulesSummary: '',
    personaTotalLines: 0,
    customLines: Object.fromEntries(PERSONA_SCENES.map((s) => [s, []])),
  };
  const emptyLines = Object.fromEntries(PERSONA_SCENES.map((s) => [s, []]));
  const activeCustomLines = cleanState.enabled ? personaInfo.customLines : emptyLines;
  const enrichedProfile = {
    ...cleanState,
    customLines: activeCustomLines,
    personaPath: personaInfo.personaPath,
    personaExists: personaInfo.exists,
    personaUpdatedAt: personaInfo.personaUpdatedAt,
    personaRulesSummary: personaInfo.personaRulesSummary,
    personaTotalLines: personaInfo.personaTotalLines,
  };
  const config = {
    enabled: cleanState.enabled,
    noticeDismissed: cleanState.noticeDismissed,
    aiDistillEnabled: cleanState.aiDistillEnabled,
    autoDistillEnabled: cleanState.autoDistillEnabled,
    aiProtocol: cleanState.aiProtocol,
    aiModel: cleanState.aiModel,
    aiDailyCap: cleanState.aiDailyCap,
    aiDailyCount: cleanState.aiDailyCount,
    aiDayKey: cleanState.aiDayKey,
    aiEstimatedTokensPerRun: cleanState.aiEstimatedTokensPerRun,
    hasApiKey: Boolean(secret?.aiApiKey),
    hasCustomEndpoint: Boolean(secret?.aiEndpoint),
    maxTraces,
    lastDistilledTotalTraces: cleanState.lastDistilledTotalTraces,
  };
  return {
    ok: true,
    config,
    profile: enrichedProfile,
    noticeRequired: Boolean(cleanState.enabled && !cleanState.noticeDismissed),
    tokenMode: cleanState.tokenMode,
    estimatedTokensPerRun: cleanState.aiEstimatedTokensPerRun,
    personaPath: personaInfo.personaPath,
    personaExists: personaInfo.exists,
    personaTotalLines: personaInfo.personaTotalLines,
  };
}

export function loadOwnerStyleState(dataDir, nowMs = Date.now()) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, OWNER_STYLE_FILENAME);
  const raw = readJsonSafe(filePath, null);
  return normalizeOwnerStyleState(raw, nowMs);
}

export function getOwnerStylePayload(dataDir, nowMs = Date.now(), opts = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const maxTraces = Math.max(20, Math.min(500, Math.round(Number(opts.maxTraces) || DEFAULT_OWNER_STYLE_CONFIG.maxTraces)));
  const state = loadOwnerStyleState(dir, nowMs);
  const secret = readSecret(dir);
  return buildPublicResponse(state, secret, maxTraces, dir);
}

export function updateOwnerStyleConfig(dataDir, patch = {}, nowMs = Date.now(), opts = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, OWNER_STYLE_FILENAME);
  const maxTraces = Math.max(20, Math.min(500, Math.round(Number(opts.maxTraces) || DEFAULT_OWNER_STYLE_CONFIG.maxTraces)));

  const updatedState = withFileLockSync(filePath, () => {
    const state = loadOwnerStyleState(dir, nowMs);
    if (typeof patch.enabled === 'boolean') state.enabled = patch.enabled;
    if (typeof patch.noticeDismissed === 'boolean') state.noticeDismissed = patch.noticeDismissed;
    if (typeof patch.aiDistillEnabled === 'boolean') {
      state.aiDistillEnabled = patch.aiDistillEnabled;
      if (!state.aiDistillEnabled) state.autoDistillEnabled = false;
    }
    if (typeof patch.autoDistillEnabled === 'boolean') {
      state.autoDistillEnabled = Boolean(state.aiDistillEnabled && patch.autoDistillEnabled);
    }
    if (patch.aiDailyCap !== undefined && Number.isFinite(Number(patch.aiDailyCap))) {
      state.aiDailyCap = Math.max(0, Math.min(50, Math.round(Number(patch.aiDailyCap))));
    }
    if (typeof patch.aiProtocol === 'string' && patch.aiProtocol.trim()) {
      state.aiProtocol = sanitizeAiProtocol(patch.aiProtocol);
    }
    if (typeof patch.aiModel === 'string' && patch.aiModel.trim()) {
      state.aiModel = sanitizeModelName(patch.aiModel);
    }
    state.optInDefaultMigrated = true;
    state.tokenMode = state.aiDistillEnabled
      ? (state.autoDistillEnabled ? 'ai_auto' : 'ai_manual')
      : 'local_zero_token';
    rollDailyCounter(state, nowMs);
    writeJsonAtomicSync(filePath, state);
    return state;
  });

  let secret = readSecret(dir);
  let secretChanged = false;
  if (Object.hasOwn(patch, 'aiApiKey') && typeof patch.aiApiKey === 'string') {
    secret = { ...secret, aiApiKey: patch.aiApiKey.trim() };
    secretChanged = true;
  }
  if (Object.hasOwn(patch, 'aiEndpoint') && typeof patch.aiEndpoint === 'string') {
    const ep = patch.aiEndpoint.trim();
    const allowLoopback = opts.allowLoopback === true || process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1';
    if (!ep || isAllowedEndpointUrl(ep, { blockedPorts: opts.blockedPorts || [], allowLoopback })) {
      secret = { ...secret, aiEndpoint: ep };
      secretChanged = true;
    }
  }
  if (secretChanged) {
    writeSecret(dir, secret);
  }

  const personaPath = resolvePersonaMdPath(dir);
  if (updatedState.enabled) {
    ensurePersonaMarkdownFile(dir, updatedState, { forceCreate: true, nowMs });
  }
  if (existsSync(personaPath)) {
    withFileLockSync(personaPath, () => {
      const curMd = readFileSync(personaPath, 'utf8');
      const mergedMd = mergePersonaMarkdown(curMd, { state: updatedState, nowMs });
      writeFileAtomicSync(personaPath, mergedMd, 'utf8');
    });
  }

  return buildPublicResponse(updatedState, secret, maxTraces, dir);
}

function listTranscriptFiles(resolvedBrainDir) {
  const files = [];
  if (!resolvedBrainDir || !existsSync(resolvedBrainDir)) return files;
  let entries = [];
  try {
    entries = readdirSync(resolvedBrainDir, { withFileTypes: true });
  } catch {
    return files;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const convId = entry.name;
    const transcriptPath = join(resolvedBrainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!existsSync(transcriptPath)) continue;
    try {
      const st = statSync(transcriptPath);
      if (st.isFile()) {
        files.push({ convId, transcriptPath, size: st.size, mtimeMs: st.mtimeMs });
      }
    } catch {}
  }
  return files;
}

function fastForwardCursors(dataDir, brainDir) {
  const dir = resolvePluginDataDir(dataDir);
  const cursorPath = join(dir, OWNER_STYLE_CURSOR_FILENAME);
  const resolvedBrainDir = resolveDefaultBrainDir(brainDir);
  const files = listTranscriptFiles(resolvedBrainDir);
  const conversations = {};
  for (const f of files) {
    conversations[f.convId] = {
      offset: f.size,
      size: f.size,
      mtimeMs: f.mtimeMs,
      checkedHead: true,
      isSubagent: false,
    };
  }
  withFileLockSync(cursorPath, () => {
    writeJsonAtomicSync(cursorPath, { version: 1, conversations });
  });
}

export function clearOwnerStyle(
  dataDir,
  {
    brainDir,
    resetEnabled = false,
    resetNotice = false,
    clearSecret = false,
    clearPersonaManual = false,
    clearCursors = false,
    nowMs = Date.now(),
  } = {},
) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, OWNER_STYLE_FILENAME);
  const updatedState = withFileLockSync(filePath, () => {
    const prev = loadOwnerStyleState(dir, nowMs);
    const next = createEmptyOwnerStyleState(nowMs, {
      enabled: resetEnabled ? DEFAULT_OWNER_STYLE_CONFIG.enabled : prev.enabled,
      noticeDismissed: resetNotice ? DEFAULT_OWNER_STYLE_CONFIG.noticeDismissed : prev.noticeDismissed,
      aiDistillEnabled: clearSecret ? false : prev.aiDistillEnabled,
      autoDistillEnabled: false,
      aiProtocol: prev.aiProtocol,
      aiModel: prev.aiModel,
      aiDailyCap: prev.aiDailyCap,
    });
    next.aiDailyCount = prev.aiDailyCount;
    next.aiDayKey = prev.aiDayKey;
    next.tokenMode = next.aiDistillEnabled ? 'ai_manual' : 'local_zero_token';
    writeJsonAtomicSync(filePath, next);
    return next;
  });

  if (clearSecret) {
    const secretPath = join(dir, OWNER_STYLE_SECRET_FILENAME);
    try {
      rmSync(secretPath, { force: true });
    } catch {}
  }

  const personaPath = resolvePersonaMdPath(dir);
  if (clearPersonaManual) {
    try {
      rmSync(personaPath, { force: true });
    } catch {}
  } else if (existsSync(personaPath)) {
    withFileLockSync(personaPath, () => {
      const curMd = readFileSync(personaPath, 'utf8');
      const clearedMd = mergePersonaMarkdown(curMd, { state: updatedState, clearAi: true, nowMs });
      writeFileAtomicSync(personaPath, clearedMd, 'utf8');
    });
  }

  if (clearCursors) {
    const cursorPath = join(dir, OWNER_STYLE_CURSOR_FILENAME);
    try {
      rmSync(cursorPath, { force: true });
    } catch {}
  } else if (brainDir !== null) {
    // Fast-forward existing transcript cursors so cleared history isn't immediately re-ingested.
    fastForwardCursors(dir, brainDir);
  }
  return buildPublicResponse(updatedState, readSecret(dir), DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir);
}

export const MAX_OWNER_STYLE_READ_BYTES = 1024 * 1024;

function readNewCompleteLines(filePath, startOffset, fileSize, maxChunkBytes = MAX_OWNER_STYLE_READ_BYTES) {
  const rawBytesToRead = fileSize - startOffset;
  if (rawBytesToRead <= 0) return { lines: [], nextOffset: startOffset };
  const cappedBytes = Math.min(rawBytesToRead, Math.max(65536, maxChunkBytes));
  const hitChunkCap = cappedBytes < rawBytesToRead;
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(cappedBytes);
    const bytesRead = readSync(fd, buf, 0, cappedBytes, startOffset);
    if (bytesRead <= 0) return { lines: [], nextOffset: startOffset };
    const slice = buf.subarray(0, bytesRead);
    const lastNl = slice.lastIndexOf(0x0a); // '\n'
    let nextOffset;
    if (lastNl === -1) {
      if (hitChunkCap) {
        // Single oversized line (>1MB): advance past this chunk to prevent wedging.
        return { lines: [], nextOffset: startOffset + bytesRead };
      }
      // Check if file likely contains a single complete JSON line with no trailing newline.
      const candidate = slice.toString('utf8').trim();
      if (candidate.startsWith('{') && candidate.endsWith('}')) {
        try {
          JSON.parse(candidate);
          return { lines: [candidate], nextOffset: startOffset + bytesRead };
        } catch {}
      }
      return { lines: [], nextOffset: startOffset };
    }
    // Also include trailing segment if it parses as a complete JSON object.
    const headBuf = slice.subarray(0, lastNl + 1);
    const remBuf = slice.subarray(lastNl + 1);
    const lines = headBuf.toString('utf8').split(/\r?\n/).filter((l) => l.trim());
    nextOffset = startOffset + lastNl + 1;
    if (!hitChunkCap) {
      const remStr = remBuf.toString('utf8').trim();
      if (remStr.startsWith('{') && remStr.endsWith('}')) {
        try {
          JSON.parse(remStr);
          lines.push(remStr);
          nextOffset = startOffset + bytesRead;
        } catch {}
      }
    }
    return { lines, nextOffset };
  } finally {
    closeSync(fd);
  }
}

export function scanBrainForOwnerStyle({
  dataDir,
  brainDir,
  maxTraces = DEFAULT_OWNER_STYLE_CONFIG.maxTraces,
  maxTopics = DEFAULT_OWNER_STYLE_CONFIG.maxTopics,
  nowMs = Date.now(),
} = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const stylePath = join(dir, OWNER_STYLE_FILENAME);
  const cursorPath = join(dir, OWNER_STYLE_CURSOR_FILENAME);

  const initialState = loadOwnerStyleState(dir, nowMs);
  if (!initialState.enabled) {
    return { changed: false, skipped: true, reason: 'disabled', payload: buildPublicResponse(initialState, readSecret(dir), maxTraces, dir) };
  }

  const resolvedBrainDir = resolveDefaultBrainDir(brainDir);
  const files = listTranscriptFiles(resolvedBrainDir);
  if (files.length === 0) {
    return { changed: false, skipped: false, reason: 'empty', payload: buildPublicResponse(initialState, readSecret(dir), maxTraces, dir) };
  }

  const cursorData = readJsonSafe(cursorPath, { version: 1, conversations: {} });
  const conversations =
    cursorData.conversations && typeof cursorData.conversations === 'object' ? { ...cursorData.conversations } : {};

  const newTraces = [];
  const convTopics = [];
  let cursorsDirty = false;

  // Sort oldest-to-newest so recentTopics/recentTraces preserve natural recency order.
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);

  for (const f of files) {
    const prev = conversations[f.convId] || { offset: 0, size: 0, mtimeMs: 0, checkedHead: false, isSubagent: false };
    let offset = Math.max(0, Math.round(Number(prev.offset) || 0));
    if (f.size < offset) {
      // File truncated or replaced.
      offset = 0;
      prev.checkedHead = false;
      prev.isSubagent = false;
    }
    if (prev.mtimeMs === f.mtimeMs && prev.size === f.size && offset === f.size) {
      continue;
    }
    if (prev.isSubagent) {
      conversations[f.convId] = { ...prev, offset: f.size, size: f.size, mtimeMs: f.mtimeMs };
      cursorsDirty = true;
      continue;
    }

    let readResult;
    try {
      readResult = readNewCompleteLines(f.transcriptPath, offset, f.size);
    } catch {
      continue;
    }
    const { lines, nextOffset } = readResult;
    if (lines.length === 0 && nextOffset === offset) continue;

    const parsedSteps = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') parsedSteps.push(obj);
      } catch {
        // Safely skip malformed JSON lines.
      }
    }

    let isSubagent = Boolean(prev.isSubagent);
    let checkedHead = Boolean(prev.checkedHead);
    if (!checkedHead && parsedSteps.length > 0) {
      isSubagent = isSubagentHeadSteps(parsedSteps);
      checkedHead = true;
    }

    conversations[f.convId] = {
      offset: nextOffset,
      size: f.size,
      mtimeMs: f.mtimeMs,
      checkedHead,
      isSubagent,
    };
    cursorsDirty = true;

    if (isSubagent) continue;

    const convMessages = [];
    for (const step of parsedSteps) {
      if (!isRealUserInputStep(step)) continue;
      const cleaned = sanitizeUserMessage(step.content ?? step.text);
      if (!cleaned || cleaned.replace(/\[redacted\]/gi, '').trim().length < 2) continue;

      const tsMs = step.created_at ? Date.parse(step.created_at) : nowMs;
      const effectiveTs = Number.isFinite(tsMs) ? tsMs : nowMs;
      const hour = new Date(effectiveTs).getHours();
      const snippet = cleaned.length > 80 ? `${cleaned.slice(0, 79)}…` : cleaned;
      const digest = createHash('sha1')
        .update(`${f.convId}|${step.step_index ?? ''}|${cleaned.slice(0, 120)}`)
        .digest('hex')
        .slice(0, 12);

      newTraces.push({
        id: digest,
        convId: f.convId.slice(0, 8),
        text: snippet,
        len: cleaned.length,
        hour,
        ts: effectiveTs,
        punct: measurePunctuation(cleaned),
      });
      convMessages.push(cleaned);
    }

    if (convMessages.length > 0) {
      const topics = extractConversationTopics(convMessages, 3);
      if (topics.length > 0) {
        convTopics.push(...topics);
      }
    }
  }

  if (!cursorsDirty && newTraces.length === 0 && convTopics.length === 0) {
    return { changed: false, skipped: false, reason: 'unchanged', payload: buildPublicResponse(initialState, readSecret(dir), maxTraces, dir) };
  }

  let changed = false;
  const finalState = withFileLockSync(stylePath, () => {
    const state = loadOwnerStyleState(dir, nowMs);
    if (!state.enabled) return state;

    const existingIds = new Set(state.recentTraces.map((t) => t.id));
    let addedCount = 0;
    for (const tr of newTraces) {
      if (existingIds.has(tr.id)) continue;
      existingIds.add(tr.id);
      state.recentTraces.push(tr);
      addedCount += 1;
    }

    if (addedCount > 0) {
      state.totalTraces += addedCount;
      state.recentTraces = state.recentTraces.slice(-maxTraces);
      recomputeStatsFromTraces(state);
      changed = true;
    }

    if (convTopics.length > 0) {
      const merged = [];
      const seen = new Set();
      // Newest topics first, deduplicated case-insensitively.
      for (const topic of [...convTopics.reverse(), ...state.recentTopics]) {
        const cleanTopic = String(topic || '').trim();
        const key = cleanTopic.toLowerCase();
        if (!cleanTopic || seen.has(key)) continue;
        seen.add(key);
        merged.push(cleanTopic.slice(0, 18));
        if (merged.length >= maxTopics) break;
      }
      if (JSON.stringify(merged) !== JSON.stringify(state.recentTopics)) {
        state.recentTopics = merged;
        changed = true;
      }
    }

    if (changed) {
      state.lastUpdatedAt = nowMs;
      rollDailyCounter(state, nowMs);
      writeJsonAtomicSync(stylePath, state);
    }
    return state;
  });

  if (changed && finalState.enabled) {
    const personaPath = resolvePersonaMdPath(dir);
    ensurePersonaMarkdownFile(dir, finalState, { forceCreate: true, nowMs });
    if (existsSync(personaPath)) {
      withFileLockSync(personaPath, () => {
        const curMd = readFileSync(personaPath, 'utf8');
        const mergedMd = mergePersonaMarkdown(curMd, { state: finalState, nowMs });
        writeFileAtomicSync(personaPath, mergedMd, 'utf8');
      });
    }
  }

  if (cursorsDirty) {
    withFileLockSync(cursorPath, () => {
      writeJsonAtomicSync(cursorPath, { version: 1, conversations });
    });
  }

  return {
    changed,
    skipped: false,
    reason: changed ? 'updated' : 'no_new_user_traces',
    payload: buildPublicResponse(finalState, readSecret(dir), maxTraces, dir),
  };
}

/**
 * S1: Explicit HTTPS AI provider allowlist so saved API keys are never forwarded
 * to arbitrary attacker-supplied or untrusted external domains.
 */
export const ALLOWED_AI_PROVIDER_HOSTS = Object.freeze([
  'generativelanguage.googleapis.com',
  'aiplatform.googleapis.com',
  'api.openai.com',
  'api.anthropic.com',
  'openrouter.ai',
  'api.deepseek.com',
  'api.groq.com',
  'api.mistral.ai',
  'api.together.xyz',
  'api.fireworks.ai',
  'api.x.ai',
  'dashscope.aliyuncs.com',
  'ark.cn-beijing.volces.com',
  'api.siliconflow.cn',
  'api.moonshot.cn',
  'open.bigmodel.cn',
  'api.z.ai',
]);

const ALLOWED_AI_PROVIDER_SUFFIXES = Object.freeze([
  '.googleapis.com',
  '.openai.azure.com',
]);

export function isAllowlistedProviderHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (ALLOWED_AI_PROVIDER_HOSTS.includes(host)) return true;
  return ALLOWED_AI_PROVIDER_SUFFIXES.some((suf) => host.endsWith(suf) && host.length > suf.length);
}

export function isLoopbackEndpointUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = String(u.hostname || '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function isAllowedEndpointUrl(
  rawUrl,
  {
    blockedPorts = [],
    allowLoopback = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1',
  } = {},
) {
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) return false;
    const isLoop = isLoopbackEndpointUrl(rawUrl);
    if (isLoop) {
      if (!allowLoopback) return false;
      const portNum = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
      if (Array.isArray(blockedPorts) && blockedPorts.includes(portNum)) {
        return false;
      }
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    if (u.protocol !== 'https:') return false;
    return isAllowlistedProviderHost(u.hostname);
  } catch {
    return false;
  }
}

export function resolveAiProtocol(rawEndpoint, configuredProtocol = 'auto') {
  const explicit = sanitizeAiProtocol(configuredProtocol);
  if (explicit === 'gemini' || explicit === 'openai') return explicit;
  try {
    const u = new URL(String(rawEndpoint || ''));
    const path = String(u.pathname || '').toLowerCase();
    if (
      /\/chat\/completions\/?$/.test(path) ||
      /\/api\/chat\/?$/.test(path) ||
      /\/v1\/(?:chat|responses)(?:\/|$)/.test(path)
    ) {
      return 'openai';
    }
  } catch {
    // Fall back to Gemini when URL is omitted or unparseable.
  }
  return 'gemini';
}

function parseAiSummaryJson(rawText) {
  let cleaned = String(rawText || '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  const parsed = JSON.parse(cleaned);
  const rawCustomLines = parsed?.customLines && typeof parsed.customLines === 'object' ? parsed.customLines : {};
  const customLines = {};
  for (const scene of PERSONA_SCENES) {
    const arr = Array.isArray(rawCustomLines[scene]) ? rawCustomLines[scene] : [];
    customLines[scene] = arr
      .map((x) => String(x || '').trim().replace(/\r?\n/g, ' ').slice(0, 72))
      .filter(Boolean)
      .slice(0, 4);
  }
  return {
    tone: String(parsed?.tone || '').slice(0, 160),
    catchphrases: Array.isArray(parsed?.catchphrases)
      ? parsed.catchphrases.map((x) => String(x || '').trim().slice(0, 32)).filter(Boolean).slice(0, 8)
      : [],
    sentenceStyle: String(parsed?.sentenceStyle || '').slice(0, 200),
    topicNotes: String(parsed?.topicNotes || '').slice(0, 240),
    personaNotes: String(parsed?.personaNotes || parsed?.topicNotes || '').slice(0, 240),
    customLines,
  };
}

export async function runAiDistill({
  dataDir,
  confirmTokenCost = false,
  apiKey,
  model,
  endpoint,
  protocol,
  selfPort,
  allowLoopback = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1',
  fetchFn = globalThis.fetch,
  nowMs = Date.now(),
} = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const stylePath = join(dir, OWNER_STYLE_FILENAME);
  const state = loadOwnerStyleState(dir, nowMs);
  const secret = readSecret(dir);
  const estimatedTokens = state.aiEstimatedTokensPerRun;

  if (confirmTokenCost !== true) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'confirmation_required',
      message: 'AI deep distill requires explicit confirmTokenCost: true.',
      estimatedTokens,
    };
  }
  if (!state.enabled) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'owner_style_disabled',
      message: 'Personalized memory & persona is turned off. Enable it explicitly before distilling.',
      estimatedTokens,
    };
  }
  if (!state.noticeDismissed) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'notice_required',
      message: 'Please acknowledge the privacy notice before running AI deep distill.',
      estimatedTokens,
    };
  }
  if (!state.aiDistillEnabled) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'ai_distill_disabled',
      message: 'AI deep distill is turned off. Enable it explicitly before running.',
      estimatedTokens,
    };
  }
  if (state.aiDailyCount >= state.aiDailyCap) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'daily_cap_exceeded',
      message: `Daily AI distill cap reached (${state.aiDailyCount}/${state.aiDailyCap}).`,
      estimatedTokens,
    };
  }

  const resolvedModel = sanitizeModelName(model || state.aiModel);
  const resolvedEndpoint =
    (typeof endpoint === 'string' && endpoint.trim()) ||
    secret.aiEndpoint ||
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(resolvedModel)}:generateContent`;

  const blockedPorts = Number.isInteger(selfPort) && selfPort > 0 ? [selfPort] : [];
  if (!isAllowedEndpointUrl(resolvedEndpoint, { blockedPorts, allowLoopback })) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'invalid_endpoint',
      message: 'AI endpoint must use an allowlisted HTTPS provider (or loopback only when GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1).',
      estimatedTokens,
    };
  }

  const resolvedApiKey = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : secret.aiApiKey;
  const isLoopback = isLoopbackEndpointUrl(resolvedEndpoint);
  if (!resolvedApiKey && !isLoopback) {
    return {
      ...buildPublicResponse(state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'missing_api_key',
      message: 'No API key configured locally (only local loopback endpoints may omit API keys).',
      estimatedTokens,
    };
  }
  const resolvedProtocol = resolveAiProtocol(resolvedEndpoint, protocol || state.aiProtocol);

  const personaInfo = ensurePersonaMarkdownFile(dir, state, { forceCreate: true, nowMs });
  const manualRulesPreview = redactSecrets(String(personaInfo.personaRulesText || '')).slice(0, 480);
  const sampleSnippets = state.recentTraces.slice(-40).map((t) => t.text);
  const prompt = [
    'Analyze the following anonymized, redacted user message snippets and local stats.',
    'Write a cohesive catgirl desktop companion persona tailored naturally to this user.',
    'CRITICAL RULES:',
    '1. NEVER produce robotic template lines like "刚才聊「xxx」的时候，猫娘也在认真记着呢" or "still thinking about X".',
    '2. Respect all user restrictions/preferences listed below.',
    '3. Keep each custom line concise (<= 26 chars for Chinese or <= 65 chars for English), warm, natural, and in the user’s dominant language.',
    '4. For taskComplete lines, you may optionally include {tokens} or {dur}; for welcome lines optionally {name}.',
    'Return ONLY valid JSON with keys:',
    '- tone (string), catchphrases (string[]), sentenceStyle (string), topicNotes (string), personaNotes (string)',
    `- customLines (object with keys ${PERSONA_SCENES.join(', ')}, each mapping to an array of 1-3 short strings).`,
    `User restrictions & manual persona: ${JSON.stringify(manualRulesPreview)}`,
    `Topics: ${JSON.stringify(state.recentTopics)}`,
    `Local stats: ${JSON.stringify({
      avgLen: state.avgLen,
      fillers: state.fillers.slice(0, 6),
      punctuationProfile: state.punctuationProfile,
    })}`,
    `Snippets: ${JSON.stringify(sampleSnippets)}`,
  ].join('\n');

  let reqHeaders;
  let reqBody;
  if (resolvedProtocol === 'openai') {
    reqHeaders = { 'Content-Type': 'application/json' };
    if (resolvedApiKey) reqHeaders.Authorization = `Bearer ${resolvedApiKey}`;
    const isOllamaNativeChat = /\/api\/chat\/?$/i.test(new URL(resolvedEndpoint).pathname || '');
    reqBody = isOllamaNativeChat
      ? {
          model: resolvedModel,
          messages: [{ role: 'user', content: prompt }],
          stream: false,
          format: 'json',
          options: { temperature: 0.45 },
        }
      : {
          model: resolvedModel,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.45,
          max_tokens: 1200,
          stream: false,
          response_format: { type: 'json_object' },
        };
  } else {
    reqHeaders = { 'Content-Type': 'application/json' };
    if (resolvedApiKey) reqHeaders['x-goog-api-key'] = resolvedApiKey;
    reqBody = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.45,
        responseMimeType: 'application/json',
        maxOutputTokens: 1200,
      },
    };
  }

  // Reserve daily quota slot before issuing outbound network call so repeated
  // 4xx/5xx/invalid-JSON responses cannot bypass aiDailyCap.
  const reserved = withFileLockSync(stylePath, () => {
    const cur = loadOwnerStyleState(dir, nowMs);
    rollDailyCounter(cur, nowMs);
    if (cur.aiDailyCount >= cur.aiDailyCap) {
      return { ok: false, state: cur };
    }
    cur.aiDailyCount += 1;
    cur.lastAutoDistillAttemptAt = nowMs;
    writeJsonAtomicSync(stylePath, cur);
    return { ok: true, state: cur };
  });
  if (!reserved.ok) {
    return {
      ...buildPublicResponse(reserved.state, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
      ok: false,
      error: 'daily_cap_exceeded',
      message: `Daily AI distill cap reached (${reserved.state.aiDailyCount}/${reserved.state.aiDailyCap}).`,
      estimatedTokens,
    };
  }

  let res;
  try {
    res = await fetchFn(resolvedEndpoint, {
      method: 'POST',
      headers: reqHeaders,
      body: JSON.stringify(reqBody),
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    return {
      ok: false,
      error: 'ai_request_failed',
      message: err?.message || 'Network error while calling AI endpoint.',
      estimatedTokens,
    };
  }

  if (!res?.ok) {
    return {
      ok: false,
      error: 'ai_request_failed',
      message: `AI endpoint responded with HTTP ${res?.status || 'error'}.`,
      estimatedTokens,
    };
  }

  let parsedAi;
  let tokensUsed = estimatedTokens;
  try {
    const json = await res.json();
    const openAiContent = json?.choices?.[0]?.message?.content;
    const openAiText =
      typeof openAiContent === 'string'
        ? openAiContent
        : Array.isArray(openAiContent)
          ? openAiContent.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n')
          : '';
    const ollamaText = typeof json?.message?.content === 'string' ? json.message.content : '';
    const geminiText = json?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('\n') || '';
    const rawCandidate = geminiText || openAiText || ollamaText || json?.output_text || '';
    parsedAi = parseAiSummaryJson(rawCandidate);
    const meta = json?.usageMetadata;
    const totalTok = Number(meta?.totalTokenCount);
    const sumTok = (Number(meta?.promptTokenCount) || 0) + (Number(meta?.candidatesTokenCount) || 0);
    const openAiUsage = json?.usage;
    const openAiTotal = Number(openAiUsage?.total_tokens);
    const openAiSum = (Number(openAiUsage?.prompt_tokens) || 0) + (Number(openAiUsage?.completion_tokens) || 0);
    const ollamaSum = (Number(json?.prompt_eval_count) || 0) + (Number(json?.eval_count) || 0);
    if (Number.isFinite(totalTok) && totalTok > 0) tokensUsed = Math.round(totalTok);
    else if (sumTok > 0) tokensUsed = Math.round(sumTok);
    else if (Number.isFinite(openAiTotal) && openAiTotal > 0) tokensUsed = Math.round(openAiTotal);
    else if (openAiSum > 0) tokensUsed = Math.round(openAiSum);
    else if (ollamaSum > 0) tokensUsed = Math.round(ollamaSum);
  } catch (err) {
    return {
      ok: false,
      error: 'ai_response_invalid',
      message: err?.message || 'Failed to parse JSON style summary from AI endpoint.',
      estimatedTokens,
    };
  }

  const summaryForState = {
    tone: parsedAi.tone,
    catchphrases: parsedAi.catchphrases,
    sentenceStyle: parsedAi.sentenceStyle,
    topicNotes: parsedAi.topicNotes,
    personaNotes: parsedAi.personaNotes,
  };

  const updatedState = withFileLockSync(stylePath, () => {
    const cur = loadOwnerStyleState(dir, nowMs);
    rollDailyCounter(cur, nowMs);
    cur.aiModel = resolvedModel;
    cur.lastAiTokensUsed = tokensUsed;
    cur.lastAiDistilledAt = nowMs;
    cur.lastAutoDistillAttemptAt = nowMs;
    cur.lastDistilledTotalTraces = cur.totalTraces;
    cur.lastUpdatedAt = nowMs;
    cur.aiProfileSummary = summaryForState;
    cur.tokenMode = cur.aiDistillEnabled
      ? (cur.autoDistillEnabled ? 'ai_auto' : 'ai_manual')
      : 'local_zero_token';
    writeJsonAtomicSync(stylePath, cur);
    return cur;
  });

  const personaPath = resolvePersonaMdPath(dir);
  withFileLockSync(personaPath, () => {
    const existingMd = existsSync(personaPath) ? readFileSync(personaPath, 'utf8') : '';
    const nextMd = mergePersonaMarkdown(existingMd, { state: updatedState, aiResult: parsedAi, nowMs });
    writeFileAtomicSync(personaPath, nextMd, 'utf8');
  });

  return {
    ...buildPublicResponse(updatedState, secret, DEFAULT_OWNER_STYLE_CONFIG.maxTraces, dir),
    tokensUsed,
    estimatedTokens,
  };
}

export async function maybeAutoDistillOwnerStyle({
  dataDir,
  minNewTraces = DEFAULT_OWNER_STYLE_CONFIG.autoDistillMinNewTraces,
  cooldownMs = DEFAULT_OWNER_STYLE_CONFIG.autoDistillCooldownMs,
  allowLoopback = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1',
  fetchFn = globalThis.fetch,
  nowMs = Date.now(),
} = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const stylePath = join(dir, OWNER_STYLE_FILENAME);
  const state = loadOwnerStyleState(dir, nowMs);
  const secret = readSecret(dir);
  if (!state.enabled || !state.noticeDismissed || !state.aiDistillEnabled) {
    return { triggered: false, reason: 'disabled' };
  }
  if (!state.autoDistillEnabled) {
    return { triggered: false, reason: 'auto_disabled' };
  }
  const hasLoopbackEndpoint = Boolean(secret.aiEndpoint && isLoopbackEndpointUrl(secret.aiEndpoint));
  if (!secret.aiApiKey && !hasLoopbackEndpoint) {
    return { triggered: false, reason: 'missing_api_key' };
  }
  if (state.aiDailyCount >= state.aiDailyCap) {
    return { triggered: false, reason: 'daily_cap_exceeded' };
  }
  const threshold = Math.max(1, Math.round(Number(minNewTraces) || DEFAULT_OWNER_STYLE_CONFIG.autoDistillMinNewTraces));
  const deltaTraces = state.totalTraces - state.lastDistilledTotalTraces;
  if (deltaTraces < threshold) {
    return { triggered: false, reason: 'below_trace_threshold', deltaTraces, threshold };
  }
  const cool = Math.max(0, Math.round(Number(cooldownMs) ?? DEFAULT_OWNER_STYLE_CONFIG.autoDistillCooldownMs));
  const lastAttempt = Math.max(Number(state.lastAutoDistillAttemptAt) || 0, Number(state.lastAiDistilledAt) || 0);
  if (lastAttempt > 0 && (nowMs - lastAttempt) < cool) {
    return { triggered: false, reason: 'cooldown', remainingMs: cool - (nowMs - lastAttempt) };
  }
  withFileLockSync(stylePath, () => {
    const cur = loadOwnerStyleState(dir, nowMs);
    cur.lastAutoDistillAttemptAt = nowMs;
    writeJsonAtomicSync(stylePath, cur);
  });
  const res = await runAiDistill({
    dataDir: dir,
    confirmTokenCost: true,
    allowLoopback,
    fetchFn,
    nowMs,
  });
  return { triggered: Boolean(res?.ok), result: res };
}

export function formatOwnerMirrorSnippet(profile, kind = 'whisper', lang = 'zh') {
  if (!profile || typeof profile !== 'object' || !profile.enabled) return '';
  const customMap = profile.customLines && typeof profile.customLines === 'object' ? profile.customLines : null;
  const scenePool = customMap && Array.isArray(customMap[kind]) ? customMap[kind].filter(Boolean) : [];
  if (scenePool.length > 0) {
    return String(scenePool[0]);
  }
  const tilde = (profile.punctuationProfile?.tildeRate || 0) >= 0.25 ? '~' : '';
  const topFiller = profile.fillers?.[0]?.token || '';
  if (topFiller && kind === 'whisper') {
    return lang === 'en'
      ? `Right here with you (${topFiller}) nya${tilde}`
      : `${topFiller}，本猫一直陪着你呢喵${tilde}`;
  }
  return '';
}
