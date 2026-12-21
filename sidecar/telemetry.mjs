import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';

export const PRICING_PRESETS = [
  {
    id: 'gemini-pro-demo',
    modelName: 'Gemini Pro (Demo Rate)',
    inputPer1kUsd: 0.000125,
    outputPer1kUsd: 0.000375,
    cacheReadPer1kUsd: 0.00003125,
  },
  {
    id: 'gemini-2.5-pro',
    modelName: 'Gemini 2.5 Pro',
    inputPer1kUsd: 0.00125,
    outputPer1kUsd: 0.01,
    cacheReadPer1kUsd: 0.0003125,
  },
  {
    id: 'gemini-2.5-flash',
    modelName: 'Gemini 2.5 Flash',
    inputPer1kUsd: 0.0003,
    outputPer1kUsd: 0.0025,
    cacheReadPer1kUsd: 0.000075,
  },
  {
    id: 'gemini-3-pro',
    modelName: 'Gemini 3 / Neon Pro',
    inputPer1kUsd: 0.002,
    outputPer1kUsd: 0.012,
    cacheReadPer1kUsd: 0.0002,
  },
  {
    id: 'claude-sonnet',
    modelName: 'Claude Sonnet 4',
    inputPer1kUsd: 0.003,
    outputPer1kUsd: 0.015,
    cacheReadPer1kUsd: 0.0003,
  },
  {
    id: 'claude-opus',
    modelName: 'Claude Opus 4',
    inputPer1kUsd: 0.005,
    outputPer1kUsd: 0.025,
    cacheReadPer1kUsd: 0.0005,
  },
];

export const DEFAULT_PRICING_PRESET =
  PRICING_PRESETS.find((p) => p.id === 'gemini-2.5-pro') || PRICING_PRESETS[1] || PRICING_PRESETS[0];

export function matchPricingForModel(modelName, fallbackPricing = DEFAULT_PRICING_PRESET) {
  const effectiveFallback = fallbackPricing || DEFAULT_PRICING_PRESET;
  const normalized = String(modelName || '').toLowerCase().trim();
  if (!normalized || normalized === 'auto') {
    return effectiveFallback;
  }
  if (normalized.includes('demo')) {
    return PRICING_PRESETS[0];
  }
  if (normalized.includes('opus')) {
    return PRICING_PRESETS.find((p) => p.id === 'claude-opus') || effectiveFallback;
  }
  if (normalized.includes('sonnet')) {
    return PRICING_PRESETS.find((p) => p.id === 'claude-sonnet') || effectiveFallback;
  }
  if (normalized.includes('flash')) {
    return PRICING_PRESETS.find((p) => p.id === 'gemini-2.5-flash') || effectiveFallback;
  }
  if (normalized.includes('neon') || normalized.includes('gemini-3') || normalized.includes('gemini-4')) {
    return PRICING_PRESETS.find((p) => p.id === 'gemini-3-pro') || effectiveFallback;
  }
  if (normalized.includes('2.5-pro') || normalized.includes('pro')) {
    return PRICING_PRESETS.find((p) => p.id === 'gemini-2.5-pro') || effectiveFallback;
  }
  return effectiveFallback;
}

export function calculateCostUsd(
  inputTokens,
  outputTokens,
  pricing = DEFAULT_PRICING_PRESET,
  cacheReadTokens = 0,
) {
  const safeIn = Math.max(0, Number(inputTokens) || 0);
  const safeOut = Math.max(0, Number(outputTokens) || 0);
  const safeCache = Math.max(0, Number(cacheReadTokens) || 0);
  const p = pricing || DEFAULT_PRICING_PRESET;
  const inRate = Math.max(0, Number(p.inputPer1kUsd) || 0);
  const outRate = Math.max(0, Number(p.outputPer1kUsd) || 0);
  const cacheRate = Number.isFinite(Number(p.cacheReadPer1kUsd))
    ? Math.max(0, Number(p.cacheReadPer1kUsd))
    : inRate * 0.25;

  const inputCostUsd = (safeIn / 1000) * inRate;
  const cacheReadCostUsd = (safeCache / 1000) * cacheRate;
  const outputCostUsd = (safeOut / 1000) * outRate;
  return {
    inputCostUsd,
    cacheReadCostUsd,
    outputCostUsd,
    totalCostUsd: inputCostUsd + cacheReadCostUsd + outputCostUsd,
  };
}

export function formatUsd(usd) {
  const val = Math.max(0, Number(usd) || 0);
  if (val === 0) return '$0.000';
  if (val < 0.001) return `$${val.toFixed(5)}`;
  if (val < 0.1) return `$${val.toFixed(4)}`;
  if (val < 1) return `$${val.toFixed(3)}`;
  return `$${val.toFixed(2)}`;
}

export function formatDurationMs(ms) {
  const safe = Math.max(0, Number(ms) || 0);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  const totalSec = safe / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.round(totalSec % 60);
  if (mins < 60) {
    if (secs === 60) return `${mins + 1}m 0s`;
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${String(remMins).padStart(2, '0')}m`;
}

export function formatCompactTokens(tokens) {
  const safe = Math.max(0, Math.round(Number(tokens) || 0));
  if (safe < 1000) return String(safe);
  if (safe < 1_000_000) return `${(safe / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${(safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

export function resolvePluginDataDir(customDir) {
  if (customDir) return customDir;
  if (process.env.PLUGIN_DATA) return process.env.PLUGIN_DATA;
  if (process.env.ANTIGRAVITY_PLUGIN_DATA_DIR) return process.env.ANTIGRAVITY_PLUGIN_DATA_DIR;
  const appData =
    process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'gemini-cat-powertools');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function readTranscriptHeadAndTailSteps(
  transcriptPath,
  { headBytes = 65536, maxHeadBytes = 262144, initialTailBytes = 262144 } = {},
) {
  const st = statSync(transcriptPath);
  const size = st.size;
  if (size <= initialTailBytes) {
    return parseJsonLines(readFileSync(transcriptPath, 'utf8'));
  }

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
    let tailWindow = Math.min(initialTailBytes, size);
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
      if (hasUserInTail || offset === 0 || tailWindow >= size) {
        break;
      }
      tailWindow = Math.min(size, tailWindow * 2);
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

const PENDING_WAIT_TOOLS = new Set([
  'schedule',
  'swarm_wait',
  'invoke_subagent',
  'run_workflow',
  'ask_question',
  'enter_plan_mode',
  'exit_plan_mode',
  'hand_back',
]);

const SUBAGENT_SPAWN_UUID_RE =
  /Created the following subagent:[\s\S]*?"(?:conversationId|conversation_id)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
const GENERIC_CONV_UUID_RE =
  /"(?:conversationId|conversation_id)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
const BG_TASK_START_RE = /running as a background task with task id:\s*([^\s"'<>]+)/gi;
const BG_TASK_FINISH_RE = /Task id\s+"([^"]+)"\s+finished/gi;
const MESSAGE_SENDER_UUID_RE =
  /\[Message\][^\n]*?\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/gi;

const SUBAGENT_ASSIGNMENT_RE =
  /(?:\bsender=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\[swarm\]\s+new board message|You have just started\.\s*Your assignment|recorded on the board as #\d+)/i;

const EXPLICIT_ERROR_RE = /(error|fail|failure|abort|exception)/i;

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

function parseToolArgs(rawArgs) {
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

function isPendingWaitToolCall(tc) {
  if (!tc || typeof tc !== 'object') return false;
  if (PENDING_WAIT_TOOLS.has(tc.name)) return true;
  if (tc.name === 'swarm') {
    return String(tc.args?.action || '').trim().toLowerCase() === 'add';
  }
  return false;
}

function isRealUserInputStep(step) {
  if (!step || step.type !== 'USER_INPUT') return false;
  return !/^Error: The stream was interrupted/i.test(extractStepText(step.content ?? step.text));
}

function extractTaskTitle(rawContent) {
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

export function parseLatestTurnFromTranscript(
  transcriptPath,
  { fallbackStartMs, nowMs, fallbackTitle } = {},
) {
  const empty = {
    taskTitle: extractTaskTitle(fallbackTitle || ''),
    modelName: '',
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    durationMs: Number.isFinite(fallbackStartMs)
      ? Math.max(100, (Number.isFinite(nowMs) ? nowMs : Date.now()) - fallbackStartMs)
      : 1000,
    startedAtMs: Number.isFinite(fallbackStartMs) ? fallbackStartMs : null,
    hasUserInput: false,
    isSubagentTranscript: false,
    userRequestedGoal: false,
    hasGoalComplete: false,
    endedWithPendingWait: false,
    hasActiveBackgroundWork: false,
  };
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return empty;
  }

  let lines = [];
  try {
    lines = readTranscriptHeadAndTailSteps(transcriptPath);
  } catch {
    return empty;
  }

  let firstUserIdx = -1;
  let turnStartIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (isRealUserInputStep(lines[i])) {
      if (firstUserIdx === -1) firstUserIdx = i;
      turnStartIdx = i;
    }
  }

  const hasUserInput = turnStartIdx !== -1;
  let hasEarlySubagentAssignment = false;
  if (firstUserIdx > 0) {
    for (let i = 0; i < firstUserIdx; i += 1) {
      const step = lines[i];
      if (!step || step.type !== 'SYSTEM_MESSAGE') continue;
      if (SUBAGENT_ASSIGNMENT_RE.test(extractStepText(step.content ?? step.text))) {
        hasEarlySubagentAssignment = true;
        break;
      }
    }
  }
  const isSubagentTranscript = !hasUserInput || hasEarlySubagentAssignment;

  if (!hasUserInput) {
    return {
      ...empty,
      hasUserInput: false,
      isSubagentTranscript: true,
    };
  }

  const userStep = lines[turnStartIdx];
  const userContentText = extractStepText(userStep.content ?? userStep.text);
  const userRequestedGoal = /(?:^|\s)\/goal(?:\s|$)/i.test(userContentText);
  const taskTitle = extractTaskTitle(userContentText || fallbackTitle || '');
  const transcriptStartMs = userStep.created_at ? Date.parse(userStep.created_at) : NaN;
  const startedAtMs = Number.isFinite(fallbackStartMs)
    ? Number.isFinite(transcriptStartMs)
      ? Math.min(fallbackStartMs, transcriptStartMs)
      : fallbackStartMs
    : Number.isFinite(transcriptStartMs)
      ? transcriptStartMs
      : null;

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let modelName = '';
  let latestStepMs = startedAtMs;
  let lastPlannerText = '';
  let lastPlannerToolCalls = [];
  let sawMessageAfterLastPlanner = false;
  const pendingSubagents = new Set();
  const pendingBgTasks = new Set();
  let unmatchedSubagentSpawns = 0;

  for (let i = turnStartIdx + 1; i < lines.length; i += 1) {
    const step = lines[i];
    if (!step) continue;
    const stepTs = step.created_at ? Date.parse(step.created_at) : NaN;
    if (Number.isFinite(stepTs) && (!Number.isFinite(latestStepMs) || stepTs > latestStepMs)) {
      latestStepMs = stepTs;
    }
    if (step.type === 'PLANNER_RESPONSE') {
      if (step.model) modelName = String(step.model);
      inputTokens += Math.max(0, Number(step.input_tokens) || 0);
      cacheReadTokens += Math.max(0, Number(step.cache_read_tokens) || 0);
      outputTokens += Math.max(0, Number(step.output_tokens) || 0);

      lastPlannerText = extractStepText(step.content ?? step.text);
      const rawToolCalls = Array.isArray(step.tool_calls)
        ? step.tool_calls
        : Array.isArray(step.toolCalls)
          ? step.toolCalls
          : [];
      lastPlannerToolCalls = rawToolCalls.map((tc) => ({
        name: String(tc?.name || tc?.tool_name || tc?.function?.name || '')
          .trim()
          .replace(/^default_api:/, ''),
        args: parseToolArgs(tc?.args ?? tc?.arguments ?? tc?.function?.arguments),
      }));
      for (const tc of lastPlannerToolCalls) {
        if (
          tc.name === 'invoke_subagent' ||
          tc.name === 'run_workflow' ||
          (tc.name === 'swarm' && String(tc.args?.action || '').trim().toLowerCase() === 'add')
        ) {
          unmatchedSubagentSpawns += 1;
        } else if (tc.name === 'manage_subagents') {
          const act = String(tc.args?.action || '').trim().toLowerCase();
          if (act === 'kill_all') {
            pendingSubagents.clear();
            unmatchedSubagentSpawns = 0;
          } else if (act === 'kill' && Array.isArray(tc.args?.ConversationIds)) {
            for (const cid of tc.args.ConversationIds) {
              pendingSubagents.delete(String(cid || '').trim());
            }
          }
        } else if (tc.name === 'manage_task') {
          const act = String(tc.args?.action || '').trim().toLowerCase();
          if (act === 'kill' && tc.args?.TaskId) {
            pendingBgTasks.delete(String(tc.args.TaskId).trim());
          }
        }
      }
      sawMessageAfterLastPlanner = false;
    } else if (step.type === 'SYSTEM_MESSAGE') {
      const sysTxt = extractStepText(step.content ?? step.text);
      if (/\[Message\]/i.test(sysTxt)) {
        sawMessageAfterLastPlanner = true;
        for (const m of sysTxt.matchAll(MESSAGE_SENDER_UUID_RE)) {
          const senderId = m[1];
          if (pendingSubagents.has(senderId)) {
            pendingSubagents.delete(senderId);
          } else if (unmatchedSubagentSpawns > 0) {
            unmatchedSubagentSpawns -= 1;
          }
        }
      }
      for (const m of sysTxt.matchAll(BG_TASK_FINISH_RE)) {
        pendingBgTasks.delete(m[1].trim());
      }
      if (/background tasks have been stopped due to server restart/i.test(sysTxt)) {
        pendingBgTasks.clear();
      }
    } else {
      const stepType = String(step.type || '').toUpperCase();
      if (
        stepType === 'GENERIC' ||
        stepType === 'TOOL_RESULT' ||
        stepType === 'TOOL_OUTPUT' ||
        stepType === 'COMMAND_OUTPUT'
      ) {
        const outTxt = extractStepText(step.content ?? step.text ?? step.output);
        if (outTxt) {
          let matchedSpawn = false;
          for (const m of outTxt.matchAll(SUBAGENT_SPAWN_UUID_RE)) {
            pendingSubagents.add(m[1]);
            unmatchedSubagentSpawns = Math.max(0, unmatchedSubagentSpawns - 1);
            matchedSpawn = true;
          }
          if (!matchedSpawn && unmatchedSubagentSpawns > 0) {
            for (const m of outTxt.matchAll(GENERIC_CONV_UUID_RE)) {
              pendingSubagents.add(m[1]);
              unmatchedSubagentSpawns = Math.max(0, unmatchedSubagentSpawns - 1);
            }
          }
          for (const m of outTxt.matchAll(BG_TASK_START_RE)) {
            pendingBgTasks.add(m[1].trim());
          }
        }
      }
    }
  }

  const hasGoalComplete = /<!--\s*GOAL_(?:COMPLETE|CANCELLED)\s*-->/i.test(lastPlannerText);
  const hasPendingWaitCall = lastPlannerToolCalls.some(isPendingWaitToolCall);
  const endedWithPendingWait =
    hasPendingWaitCall || (sawMessageAfterLastPlanner && !hasGoalComplete);
  const hasActiveBackgroundWork =
    pendingSubagents.size > 0 || pendingBgTasks.size > 0 || unmatchedSubagentSpawns > 0;

  const endMs = Number.isFinite(nowMs)
    ? nowMs
    : Number.isFinite(latestStepMs)
      ? latestStepMs
      : Date.now();
  const durationMs =
    Number.isFinite(startedAtMs) && endMs >= startedAtMs ? Math.max(100, endMs - startedAtMs) : 1000;

  return {
    taskTitle,
    modelName,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens: inputTokens + cacheReadTokens + outputTokens,
    durationMs,
    startedAtMs,
    hasUserInput,
    isSubagentTranscript,
    userRequestedGoal,
    hasGoalComplete,
    endedWithPendingWait,
    hasActiveBackgroundWork,
  };
}

function isExplicitErrorTermination(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.error) return true;
  for (const field of [payload.status, payload.outcome, payload.terminationReason]) {
    if (field && EXPLICIT_ERROR_RE.test(String(field))) {
      return true;
    }
  }
  return false;
}

export function shouldEmitTaskCompletion(payload, turn) {
  if (
    payload?.isSubagent ||
    payload?.parentConversationId ||
    payload?.subagentType ||
    payload?.agentRole ||
    !turn?.hasUserInput ||
    turn?.isSubagentTranscript
  ) {
    return { emit: false, reason: 'subagent-or-no-user-input' };
  }
  if (payload?.fullyIdle === false) {
    return { emit: false, reason: 'not-fully-idle' };
  }
  if (String(payload?.terminationReason || '').trim().toUpperCase() === 'TERMINAL_CUSTOM_HOOK') {
    return { emit: false, reason: 'terminal-custom-hook' };
  }
  if (turn?.endedWithPendingWait && !isExplicitErrorTermination(payload)) {
    return { emit: false, reason: 'pending-background-wait' };
  }
  if (turn?.hasActiveBackgroundWork && !isExplicitErrorTermination(payload)) {
    return { emit: false, reason: 'active-subagents-or-tasks' };
  }
  if (turn?.userRequestedGoal && !turn?.hasGoalComplete && !isExplicitErrorTermination(payload)) {
    return { emit: false, reason: 'goal-incomplete' };
  }
  return { emit: true, reason: 'completed' };
}

const ACTIVE_TURN_STALE_MS = 21_600_000;

function pruneStaleTurnsMap(map, nowMs = Date.now(), maxAgeMs = ACTIVE_TURN_STALE_MS) {
  const out = {};
  if (!map || typeof map !== 'object') return out;
  for (const [k, entry] of Object.entries(map)) {
    if (!entry || typeof entry !== 'object') continue;
    const ts = Number(entry.startedAtMs);
    if (Number.isFinite(ts) && nowMs - ts > maxAgeMs) continue;
    out[k] = entry;
  }
  return out;
}

export function recordTurnStart(dataDir, { conversationId, startedAtMs = Date.now(), lastUserInput } = {}) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, 'active-turns.json');
  return withFileLockSync(filePath, () => {
    const rawMap = readJsonSafe(filePath, {});
    const map = pruneStaleTurnsMap(rawMap, startedAtMs);
    const key = conversationId || '_default';
    const existing = map[key];
    if (existing && Number.isFinite(existing.startedAtMs) && startedAtMs - existing.startedAtMs < 7_200_000) {
      if (Object.keys(map).length !== Object.keys(rawMap || {}).length) {
        writeJsonAtomicSync(filePath, map);
      }
      return existing;
    }
    map[key] = {
      startedAtMs,
      lastUserInput: typeof lastUserInput === 'string' ? lastUserInput.slice(0, 200) : '',
    };
    writeJsonAtomicSync(filePath, map);
    return map[key];
  });
}

export function peekTurnStart(dataDir, conversationId) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, 'active-turns.json');
  const map = readJsonSafe(filePath, {});
  const key = conversationId || '_default';
  return map[key] || null;
}

export function consumeTurnStart(dataDir, conversationId) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, 'active-turns.json');
  return withFileLockSync(filePath, () => {
    const rawMap = readJsonSafe(filePath, {});
    const map = pruneStaleTurnsMap(rawMap, Date.now());
    const key = conversationId || '_default';
    const entry = map[key] || null;
    if (entry || Object.keys(map).length !== Object.keys(rawMap || {}).length) {
      if (entry) delete map[key];
      writeJsonAtomicSync(filePath, map);
    }
    return entry;
  });
}

export function readTaskEvents(dataDir) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, 'task-events.json');
  const data = readJsonSafe(filePath, { lastEvent: null, history: [] });
  return {
    lastEvent: data && typeof data === 'object' ? data.lastEvent || null : null,
    history: Array.isArray(data?.history) ? data.history : [],
  };
}

export function appendTaskEvent(dataDir, rawEvent) {
  const dir = resolvePluginDataDir(dataDir);
  const filePath = join(dir, 'task-events.json');
  return withFileLockSync(filePath, () => {
    const data = readJsonSafe(filePath, { lastEvent: null, history: [] });
    const prevHistory = Array.isArray(data?.history) ? data.history : [];
    const event = {
      eventId: rawEvent.eventId || randomUUID(),
      completedAtMs: Number(rawEvent.completedAtMs) || Date.now(),
      ...rawEvent,
    };
    const history = [event, ...prevHistory].slice(0, 20);
    writeJsonAtomicSync(filePath, {
      lastEvent: event,
      history,
    });
    return event;
  });
}

const TERMINAL_WORKFLOW_TOOLS = new Set(['run_command', 'fast_run_checks', 'manage_task']);
const SEARCH_ART_WORKFLOW_TOOLS = new Set(['search_web', 'search_marketplace', 'invoke_subagent']);
const EDITING_WORKFLOW_TOOLS = new Set([
  'apply_edits',
  'edit_file',
  'write_file',
  'replace_file_content',
  'multi_replace_file_content',
]);
const WORKFLOW_ERROR_RE =
  /(?:\berror\b|\bfail(?:ed|ure)?\b|\bexception\b|\btraceback\b|\bTOOL_ERROR\b|Command exited with code [1-9]\d*)/i;
const CHATTER_MARKER_RE = /(?:\[(?:swarm|board|Notice|quota)\]|\bsender=)/i;

function readTranscriptSlices(filePath, tailBytes = 65536) {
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

function parseJsonLines(text) {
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

function isSubagentHeadSteps(headSteps) {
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

function isWorkflowErrorSystemMessage(step) {
  if (!step || step.type !== 'SYSTEM_MESSAGE') return false;
  if (step.error || step.is_error) return true;
  const text = extractStepText(step.content ?? step.text);
  if (!text) return false;
  if (SUBAGENT_ASSIGNMENT_RE.test(text) || CHATTER_MARKER_RE.test(text)) return false;
  return WORKFLOW_ERROR_RE.test(text);
}

function classifyWorkflowTool(toolName) {
  if (TERMINAL_WORKFLOW_TOOLS.has(toolName)) return 'terminal';
  if (SEARCH_ART_WORKFLOW_TOOLS.has(toolName)) return 'search_art';
  if (EDITING_WORKFLOW_TOOLS.has(toolName)) return 'editing';
  return null;
}

export function inspectActiveWorkflowState(
  brainDir,
  { nowMs = Date.now(), activeWindowMs = 45000 } = {},
) {
  const resolvedBrainDir =
    brainDir ||
    join(
      process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity'),
      'brain',
    );
  const idleResult = {
    state: 'idle',
    tool: null,
    consecutiveErrors: 0,
    updatedAtMs: null,
    conversationId: null,
  };
  if (!resolvedBrainDir || !existsSync(resolvedBrainDir)) return idleResult;

  let candidates = [];
  try {
    for (const entry of readdirSync(resolvedBrainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const transcriptPath = join(resolvedBrainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(transcriptPath)) continue;
      try {
        const st = statSync(transcriptPath);
        candidates.push({ convId: entry.name, transcriptPath, mtimeMs: st.mtimeMs });
      } catch {}
    }
  } catch {
    return idleResult;
  }

  if (candidates.length === 0) return idleResult;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  let chosen = null;
  let chosenSlice = null;
  for (const cand of candidates.slice(0, 12)) {
    try {
      const slice = readTranscriptSlices(cand.transcriptPath);
      const headSteps = parseJsonLines(slice.headText);
      if (isSubagentHeadSteps(headSteps)) continue;
      chosen = cand;
      chosenSlice = slice;
      break;
    } catch {}
  }
  if (!chosen || !chosenSlice) return idleResult;

  const steps = parseJsonLines(chosenSlice.tailText);
  let consecutiveErrors = 0;
  let lastTool = null;
  let lastClassifiedTool = null;
  let latestMs = null;

  for (const step of steps) {
    const rawTs = step.created_at ? Date.parse(step.created_at) : NaN;
    const stepMs = Number.isFinite(rawTs) ? rawTs : chosenSlice.mtimeMs;
    if (nowMs - stepMs > activeWindowMs || stepMs - nowMs > 60_000) {
      continue;
    }
    if (latestMs === null || stepMs > latestMs) latestMs = stepMs;

    if (step.type === 'USER_INPUT' && isRealUserInputStep(step)) {
      consecutiveErrors = 0;
      continue;
    }

    if (step.type === 'SYSTEM_MESSAGE') {
      const text = extractStepText(step.content ?? step.text);
      if (isWorkflowErrorSystemMessage(step)) {
        consecutiveErrors += 1;
      } else if (!SUBAGENT_ASSIGNMENT_RE.test(text) && !CHATTER_MARKER_RE.test(text)) {
        consecutiveErrors = 0;
      }
      continue;
    }

    if (step.type === 'PLANNER_RESPONSE') {
      const rawToolCalls = Array.isArray(step.tool_calls)
        ? step.tool_calls
        : Array.isArray(step.toolCalls)
          ? step.toolCalls
          : [];
      if (rawToolCalls.length === 0) {
        consecutiveErrors = 0;
        continue;
      }
      for (const tc of rawToolCalls) {
        const name = String(tc?.name || tc?.tool_name || tc?.function?.name || '')
          .trim()
          .replace(/^default_api:/, '');
        if (!name) continue;
        lastTool = name;
        if (classifyWorkflowTool(name)) lastClassifiedTool = name;
      }
    }
  }

  const effectiveTool = lastClassifiedTool || lastTool;
  let state = 'idle';
  if (consecutiveErrors >= 2) state = 'error_comfort';
  else if (effectiveTool) state = classifyWorkflowTool(effectiveTool) || 'idle';

  return {
    state,
    tool: effectiveTool || null,
    consecutiveErrors,
    updatedAtMs: latestMs,
    conversationId: chosen.convId,
  };
}

const USER_APPROVAL_WAIT_TOOLS = new Set([
  'ask_question',
  'enter_plan_mode',
  'exit_plan_mode',
  'hand_back',
]);

export function deriveAgentState(
  brainDir,
  taskData = null,
  { nowMs = Date.now(), activeWindowMs = 60_000 } = {},
) {
  const wf = inspectActiveWorkflowState(brainDir, { nowMs, activeWindowMs });
  const resolvedBrainDir =
    brainDir ||
    join(
      process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity'),
      'brain',
    );
  const lastEvent = taskData && typeof taskData === 'object' ? taskData.lastEvent : null;
  const lastEventMs = Number(lastEvent?.completedAtMs) || 0;
  const lastEventIsErr = Boolean(
    lastEvent && (lastEvent.error || EXPLICIT_ERROR_RE.test(String(lastEvent.status || lastEvent.outcome || lastEvent.terminationReason || ''))),
  );

  let state = 'idle';
  let toolName = wf.tool || null;
  let detail = '';
  let conversationId = wf.conversationId || lastEvent?.conversationId || null;
  let updatedAtMs = wf.updatedAtMs || (lastEventMs > 0 ? lastEventMs : null);

  if (resolvedBrainDir && existsSync(resolvedBrainDir) && wf.conversationId) {
    const transcriptPath = join(resolvedBrainDir, wf.conversationId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(transcriptPath)) {
      try {
        const slice = readTranscriptSlices(transcriptPath);
        const steps = parseJsonLines(slice.tailText);
        let lastStep = null;
        let lastStepMs = 0;
        for (let i = steps.length - 1; i >= 0; i -= 1) {
          const st = steps[i];
          if (!st || typeof st !== 'object') continue;
          lastStep = st;
          const ts = st.created_at ? Date.parse(st.created_at) : NaN;
          lastStepMs = Number.isFinite(ts) ? ts : slice.mtimeMs;
          break;
        }
        const ageMs = lastStepMs > 0 ? nowMs - lastStepMs : Infinity;
        if (lastStep && ageMs <= activeWindowMs) {
          updatedAtMs = lastStepMs;
          conversationId = wf.conversationId;
          const stType = String(lastStep.type || '').toUpperCase();
          if (wf.consecutiveErrors >= 2) {
            state = 'error';
            detail = 'consecutive_errors';
          } else if (stType === 'PLANNER_RESPONSE') {
            const rawToolCalls = Array.isArray(lastStep.tool_calls)
              ? lastStep.tool_calls
              : Array.isArray(lastStep.toolCalls)
                ? lastStep.toolCalls
                : [];
            const calls = rawToolCalls.map((tc) =>
              String(tc?.name || tc?.tool_name || tc?.function?.name || '')
                .trim()
                .replace(/^default_api:/, ''),
            ).filter(Boolean);
            const approvalCall = calls.find((n) => USER_APPROVAL_WAIT_TOOLS.has(n));
            if (approvalCall) {
              state = 'waiting_approval';
              toolName = approvalCall;
              detail = approvalCall;
            } else if (calls.length > 0) {
              state = 'running_tool';
              toolName = calls[calls.length - 1];
              detail = toolName;
            } else if (lastEventMs >= lastStepMs - 5000 && nowMs - lastEventMs <= 45_000) {
              state = lastEventIsErr ? 'error' : 'done';
              detail = String(lastEvent?.taskTitle || '').slice(0, 48);
            } else {
              state = 'thinking';
            }
          } else if (stType === 'USER_INPUT' || stType === 'SYSTEM_MESSAGE') {
            state = isWorkflowErrorSystemMessage(lastStep) ? 'error' : 'thinking';
          } else if (stType === 'GENERIC' || stType === 'TOOL_RESULT' || stType === 'TOOL_OUTPUT' || stType === 'COMMAND_OUTPUT') {
            state = 'running_tool';
          }
        }
      } catch {}
    }
  }

  if (state === 'idle') {
    if (wf.consecutiveErrors >= 2) {
      state = 'error';
      detail = 'consecutive_errors';
    } else if (lastEventIsErr && lastEventMs > 0 && nowMs - lastEventMs <= 120_000) {
      state = 'error';
      detail = String(lastEvent?.terminationReason || lastEvent?.status || lastEvent?.taskTitle || '').slice(0, 48);
      conversationId = lastEvent?.conversationId || conversationId;
      updatedAtMs = lastEventMs;
    } else if (lastEventMs > 0 && nowMs - lastEventMs <= 45_000) {
      state = 'done';
      detail = String(lastEvent?.taskTitle || '').slice(0, 48);
      conversationId = lastEvent?.conversationId || conversationId;
      updatedAtMs = lastEventMs;
    }
  }

  return {
    state,
    conversationId,
    toolName,
    detail,
    workflowState: wf.state,
    updatedAtMs,
  };
}

const MAX_INCOMPLETE_TASKS = 12;
const INCOMPLETE_TASKS_FILENAME = 'incomplete-tasks.json';
const SECRET_KV_RE = /\b(api[_-]?key|token|secret|password)\s*([:=])\s*(['"]?)[^\s'"]+\3/gi;
const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bAIza[A-Za-z0-9_-]{10,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
];
const WIN_ABS_PATH_RE = /[A-Za-z]:\\(?:[^\\\s"'<>|]+[\\/])+([^\\\s"'<>|]+)/g;
const POSIX_ABS_PATH_RE = /(?:^|[\s"'(=])(\/(?:Users|home|var|opt|tmp|etc|mnt|srv)\/(?:[^/\s"']+\/)*([^/\s"']+))/g;
const PLANNER_BENIGN_FAIL_RE = /(?:\b0\s+failed\b|\b0\s+failures?\b|no\s+blocked|none\s+failed|without\s+fail|fixed\s+(?:the\s+)?failed|已修复|已解决|已完成|已通过|已清理|不再阻塞|无阻塞|没有未完成|全部通过|最高优先级红线|写入.*红线)/i;
const COMMAND_FAIL_SIGNAL_RE = /(?:\bEPERM\b|\bEACCES\b|\bENOENT\b|AssertionError|error TS\d+|SyntaxError|TypeError|ReferenceError|ModuleNotFoundError|ImportError|FileNotFoundError|Traceback \(most recent call last\)|\bERR!\b|\bnpm error\b|FAILED\s*\((?:failures|errors)=[1-9])/i;
const COMMAND_SEARCH_TOOL_RE = /^(?:rg|grep|findstr|select-string)\b/i;
const ADVICE_ONLY_USER_RE = /(?:只提建议|先不要.*实现|先不改|先别改|不要修改代码|只分析|只评估|仅做评估)/;
const CATEGORY_PRIORITY = {
  fix: 1,
  edit: 2,
  step: 3,
  blocked: 4,
};
const VALID_CATEGORIES = new Set(['fix', 'edit', 'step', 'blocked']);
const FILE_TARGET_RE = /\b([A-Za-z0-9_.-]+\.(?:tsx?|jsx?|mjs|cjs|py|css|html|json|md|yml|yaml|sql|sh|ps1)(?::\d+)?)\b/;
const READONLY_PROBE_PREFIX_RE = /^(?:get-childitem|gci|ls|dir|get-content|gc|cat|type|head|tail|test-path|select-string|get-item|get-itemproperty|get-process|get-service|where-object|where\.exe|where|which|find|findstr|rg|grep|stat|file|pwd|echo|write-output|write-host|set-location|cd|pushd|popd)\b/i;
const READONLY_GIT_RE = /^git\s+(?:status|diff|log|show|branch|rev-parse|ls-files)\b/i;
const INLINE_EVAL_CMD_RE = /^(?:python3?|py|node)\s+(?:-c|-e|--eval)\b/i;
const MUTATING_OR_TEST_VERB_RE = /\b(?:unittest|pytest|vitest|jest|mocha|assert|build|compile|deploy|migrate|write|unlink|remove|rm|mkdir|install|update|patch|save)\b/i;

function redactAndShorten(rawText) {
  let s = String(rawText || '').replace(/<!--[\s\S]*?-->/g, ' ');
  for (const re of SECRET_PATTERNS) {
    s = s.replace(re, '[REDACTED]');
  }
  s = s.replace(SECRET_KV_RE, (_m, key, sep) => `${key}${sep}[REDACTED]`);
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
    const parent = parts.length >= 2 ? parts[parts.length - 2] : '';
    const short = parent && !/^(?:Users|home|var|opt|tmp|etc|mnt|srv)$/i.test(parent)
      ? `${parent}/${base}`
      : base;
    return m.replace(full, short);
  });
  return s.replace(/\s+/g, ' ').trim();
}

function cleanMarkdownLine(rawText) {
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

function smartTruncate(rawText, maxLen) {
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

function extractTargetHint(rawText, fallback = '') {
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

function inferCategory(raw, textForGuess = '') {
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

function sanitizeTaskSummary(rawText) {
  const s = cleanMarkdownLine(rawText);
  if (!s) return '';
  return smartTruncate(s, 80);
}

function normalizeTaskFingerprint(text, source = '') {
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

function sortIncompleteItems(items) {
  return [...items].sort((a, b) => {
    const pa = Number(a.priority) || CATEGORY_PRIORITY[a.category] || 3;
    const pb = Number(b.priority) || CATEGORY_PRIORITY[b.category] || 3;
    if (pa !== pb) return pa - pb;
    return (Number(b.createdAtMs) || 0) - (Number(a.createdAtMs) || 0);
  });
}

function normalizeIncompleteItem(raw, nowMs = Date.now()) {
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

function normalizeCommandCheckKey(rawCmd) {
  let cmd = String(rawCmd || '')
    .replace(/^(?:cd|set-location)\s+[^;&\n]+[;&]+\s*/i, '')
    .trim();
  if (!cmd) return '';
  const firstSegment = cmd.split(/\s*(?:&&|;)\s*/)[0].trim();
  cmd = firstSegment || cmd;
  cmd = cmd
    .replace(/\bnpm\.cmd\b/gi, 'npm')
    .replace(/\bnpx\.cmd\b/gi, 'npx')
    .replace(/\s+-v\b/g, '')
    .replace(/["']/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  return cmd.slice(0, 96);
}

function splitCommandSegmentsOutsideQuotes(rawCmd) {
  const segments = [];
  let buf = '';
  let quote = '';
  const src = String(rawCmd || '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      buf += ch;
      if (ch === quote && src[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === ';' || ch === '|') {
      if (src[i + 1] === '|') i += 1;
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      continue;
    }
    if (ch === '&' && src[i + 1] === '&') {
      i += 1;
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments;
}

function isReadOnlyProbeCommand(rawCmd) {
  const segments = splitCommandSegmentsOutsideQuotes(rawCmd);
  if (segments.length === 0) return false;
  for (const seg of segments) {
    const cleaned = seg.replace(/^(?:&\s*)?/, '').trim();
    if (!cleaned) continue;
    if (READONLY_PROBE_PREFIX_RE.test(cleaned)) continue;
    if (READONLY_GIT_RE.test(cleaned)) continue;
    if (INLINE_EVAL_CMD_RE.test(cleaned) && !MUTATING_OR_TEST_VERB_RE.test(cleaned)) continue;
    return false;
  }
  return true;
}

function pickDecisiveErrorLine(outputTxt) {
  const lines = String(outputTxt || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Command exited with code \d+$/i.test(l) && !/^>\s+[^\s]+@\d+/.test(l));
  if (lines.length === 0) return '';
  const priorityRe =
    /(?:error TS\d+|AssertionError|SyntaxError|TypeError|ReferenceError|ModuleNotFoundError|ImportError|FileNotFoundError|\bEPERM\b|\bEACCES\b|\bENOENT\b|FAILED\s*\(|\bERR!\b|\bnpm error\b|✖\s+|Exception)/i;
  const hit = lines.find((l) => priorityRe.test(l));
  return redactAndShorten(hit || lines[0]);
}

function humanizeFailedCommand(rawCmd, outputTxt, explicitExit) {
  const cleanCmd = redactAndShorten(
    String(rawCmd || '').replace(/^(?:cd|set-location)\s+[^;&\n]+[;&]+\s*/i, ''),
  );
  const shortCmd = smartTruncate(cleanCmd, 54);
  const shortCmdName = (cleanCmd.split(/\s+/)[0] || '命令').replace(/\.cmd$/i, '');
  const decisive = pickDecisiveErrorLine(outputTxt);
  const target = extractTargetHint(`${decisive} ${cleanCmd}`);
  const combined = `${cleanCmd}\n${decisive}\n${outputTxt}`;

  let title = '';
  if (/error TS\d+|\btsc\b|\brun\s+compile\b/i.test(combined)) {
    title = target && /\.(?:tsx?|jsx?|mjs)$/i.test(target) ? `修复 ${target} 编译报错` : '修复 TypeScript 编译报错';
  } else if (/(?:\bnpm(?:\.cmd)?\s+test\b|\bnode\s+--test\b|\bpytest\b|\bunittest\b|\bvitest\b|\bjest\b|AssertionError|FAILED\s*\()/i.test(combined)) {
    title = target && /\.(?:test|spec)\.[A-Za-z0-9]+|\.(?:py|mjs|ts|js)$/i.test(target)
      ? `修复 ${target} 测试失败`
      : '修复单元测试未通过';
  } else if (/\bEPERM\b|\bEACCES\b|permission denied/i.test(combined)) {
    title = '排查文件占用或权限报错';
  } else if (/\bENOENT\b|Cannot find module|ModuleNotFoundError|ImportError|FileNotFoundError/i.test(combined)) {
    title = '补齐缺失文件或依赖模块';
  } else if (/\b(?:build|package|deploy|vite|webpack|esbuild)\b/i.test(cleanCmd)) {
    title = '修复构建或部署失败';
  } else {
    title = `修复 ${shortCmdName} 执行报错`;
  }

  const exitHint = explicitExit !== null && explicitExit !== 0 ? `退出码 ${explicitExit}` : '执行失败';
  const detailParts = [];
  if (decisive) detailParts.push(smartTruncate(decisive, 220));
  if (shortCmd) detailParts.push(`命令：${shortCmd}（${exitHint}）`);
  else detailParts.push(`结果：${exitHint}`);

  return {
    title: smartTruncate(title, 44),
    detail: smartTruncate(detailParts.join(' · '), 320),
    target: target || smartTruncate(shortCmd, 28),
    category: 'fix',
    priority: 1,
  };
}

function stripFencedCodeAndComments(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '\n');
}

function readOpenDeferredTodos(workspaceRoot, conversationId, nowMs) {
  if (!workspaceRoot) return [];
  const todoPath = join(workspaceRoot, '.deferred-todo.json');
  if (!existsSync(todoPath)) return [];
  const raw = readJsonSafe(todoPath, null);
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const status = String(entry.status || '').trim().toLowerCase();
    const isOpen = status ? status === 'open' || status === 'pending' || status === 'ready' : !entry.done && !entry.resolved;
    if (!isOpen) continue;
    const rawTitle = cleanMarkdownLine(entry.title || entry.text || entry.summary || '');
    if (!rawTitle) continue;
    const detailParts = [];
    const nextStep = cleanMarkdownLine(entry.nextStep || '');
    const blockedBy = cleanMarkdownLine(entry.blockedBy || '');
    const extraDetail = cleanMarkdownLine(entry.detail || '');
    if (nextStep) detailParts.push(`下一步：${nextStep}`);
    if (blockedBy && status !== 'ready') detailParts.push(`卡点：${blockedBy}`);
    if (extraDetail) detailParts.push(extraDetail);
    const title = smartTruncate(rawTitle, 44);
    out.push({
      id: entry.id ? `todo-${String(entry.id).trim()}` : undefined,
      text: title,
      title,
      detail: smartTruncate(detailParts.join('；'), 320),
      category: status === 'ready' ? 'edit' : 'blocked',
      priority: status === 'ready' ? 2 : 4,
      target: extractTargetHint(rawTitle, entry.project || ''),
      source: 'deferred-todo',
      createdAtMs: Number(entry.createdAtMs) > 0 ? Number(entry.createdAtMs) : nowMs,
      conversationId,
      fingerprint: normalizeTaskFingerprint(entry.id ? `${entry.id}-${title}` : title, 'deferred-todo'),
    });
  }
  return out;
}

const EXPLICIT_TAG_NOTE_RE =
  /^\s*(?:[-*•]|\d+[.)])?\s*(?:\*\*)?(TODO|FIXME|待修改|待修|还需修改|需修改|待确认|待处理|未完成|仍需修复|仍需修改|仍需处理|阻塞|硬阻塞|卡点|Blocked)(?:\*\*)?\s*[:：]\s*(.+)$/i;
const CHECKBOX_TODO_RE = /^\s*[-*•]\s*\[\s\]\s+(.+)$/;
const ACTIONABLE_BULLET_RE = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/;
const ACTIONABLE_PHRASE_RE =
  /(?:需要你(?:修改|确认|处理|手动|提供|授权)|请你手动|仍需(?:修复|修改|补齐|确认|处理|完成|验证)|还需(?:修改|修复|补齐|手动)|未能自动|\bEPERM\b|\bEACCES\b|blocked\s+by)/i;

function distillPlannerNote(rawBody, forcedCategory = '') {
  const cleaned = cleanMarkdownLine(rawBody);
  if (!cleaned || cleaned.length < 4) return null;
  if (PLANNER_BENIGN_FAIL_RE.test(cleaned)) return null;

  let body = cleaned.replace(/^(?:TODO|FIXME|待修改|待修|还需修改|需修改|待确认|待处理|未完成|仍需修复|仍需修改|仍需处理|阻塞|硬阻塞|卡点|Blocked)\s*[:：]\s*/i, '').trim();
  if (!body || body.length < 4) return null;

  const target = extractTargetHint(body);
  let title = body;
  const splitMatch = body.match(/^(.{6,38}?)(?:[。；;]|：\s*(?=.{6,})|——\s*(?=.{6,}))(.*)$/);
  if (splitMatch && body.length > 36) {
    title = splitMatch[1].trim();
  } else if (body.length > 38) {
    title = smartTruncate(body, 36);
  }

  const category = forcedCategory || inferCategory({}, body);
  return {
    title: smartTruncate(title, 44),
    detail: body.length > title.length ? smartTruncate(body, 320) : '',
    target,
    category,
    priority: CATEGORY_PRIORITY[category] || 2,
  };
}

function analyzeTurnExecution(transcriptPath) {
  const result = {
    hasUserInput: false,
    userRequestedGoal: false,
    adviceOnlyTurn: false,
    hasGoalComplete: false,
    taskTitle: '',
    lastPlannerText: '',
    latestSteps: null,
    failedChecks: new Map(),
    passedChecks: new Set(),
    plannerNotes: [],
  };
  if (!transcriptPath || !existsSync(transcriptPath)) return result;

  let lines = [];
  try {
    lines = readTranscriptHeadAndTailSteps(transcriptPath);
  } catch {
    return result;
  }

  let firstUserIdx = -1;
  let turnStartIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (isRealUserInputStep(lines[i])) {
      if (firstUserIdx === -1) firstUserIdx = i;
      turnStartIdx = i;
    }
  }
  if (turnStartIdx === -1) return result;
  if (firstUserIdx > 0 && isSubagentHeadSteps(lines.slice(0, firstUserIdx))) return result;

  result.hasUserInput = true;
  const userContentText = extractStepText(lines[turnStartIdx].content ?? lines[turnStartIdx].text);
  result.userRequestedGoal = /(?:^|\s)\/goal(?:\s|$)/i.test(userContentText);
  result.adviceOnlyTurn = ADVICE_ONLY_USER_RE.test(userContentText);
  result.taskTitle = extractTaskTitle(userContentText);

  const pendingQueue = [];
  const recordCmdOutcome = (cmdEntry, txt, explicitExit, isSuccess, isFailure, stepIdx) => {
    const cmdRaw = cmdEntry?.raw || '';
    const checkKey = cmdEntry?.key || normalizeCommandCheckKey(txt.split(/\r?\n/)[0]);
    if (isSuccess && checkKey) {
      result.failedChecks.delete(checkKey);
      result.passedChecks.add(checkKey);
      for (const prevKey of [...result.failedChecks.keys()]) {
        if (prevKey === checkKey || checkKey.includes(prevKey) || prevKey.includes(checkKey)) {
          result.failedChecks.delete(prevKey);
        }
      }
    } else if (isFailure) {
      if (cmdRaw && isReadOnlyProbeCommand(cmdRaw)) return;
      const key = checkKey || `cmd-${stepIdx}`;
      const humanized = humanizeFailedCommand(cmdRaw, txt, explicitExit);
      result.passedChecks.delete(key);
      result.failedChecks.set(key, {
        key,
        ...humanized,
        fingerprint: normalizeTaskFingerprint(key, 'failed-command'),
      });
    }
  };

  for (let i = turnStartIdx + 1; i < lines.length; i += 1) {
    const step = lines[i];
    if (!step) continue;

    if (step.type === 'PLANNER_RESPONSE') {
      result.lastPlannerText = extractStepText(step.content ?? step.text);
      const rawToolCalls = Array.isArray(step.tool_calls)
        ? step.tool_calls
        : Array.isArray(step.toolCalls)
          ? step.toolCalls
          : [];
      for (const tc of rawToolCalls) {
        const name = String(tc?.name || tc?.tool_name || tc?.function?.name || '')
          .trim()
          .replace(/^default_api:/, '');
        const args = parseToolArgs(tc?.args ?? tc?.arguments ?? tc?.function?.arguments);
        if (name === 'update_steps' && Array.isArray(args.steps)) {
          result.latestSteps = args.steps;
        } else if (name === 'run_command') {
          const cmd = String(args.CommandLine || args.command || args.cmd || '').trim();
          if (cmd) {
            pendingQueue.push({
              kind: 'single',
              entries: [{ raw: cmd, key: normalizeCommandCheckKey(cmd), name: '' }],
            });
          }
        } else if (
          name === 'run_checks' ||
          name === 'fast_run_checks' ||
          name === 'mcp_agy-fast_fast_run_checks'
        ) {
          const cmdList = Array.isArray(args.commands)
            ? args.commands
                .map((c) => {
                  const raw = typeof c === 'string' ? c.trim() : String(c?.command || c?.cmd || '').trim();
                  const label = typeof c === 'object' && c ? String(c.name || '').trim() : '';
                  return raw ? { raw, key: normalizeCommandCheckKey(raw), name: label } : null;
                })
                .filter(Boolean)
            : [];
          if (cmdList.length > 0) {
            pendingQueue.push({ kind: 'batch', entries: cmdList });
          } else {
            const cmd = String(args.CommandLine || args.command || args.cmd || '').trim();
            if (cmd) {
              pendingQueue.push({
                kind: 'single',
                entries: [{ raw: cmd, key: normalizeCommandCheckKey(cmd), name: '' }],
              });
            }
          }
        }
      }
      continue;
    }

    const stepType = String(step.type || '').toUpperCase();
    if (stepType === 'SYSTEM_MESSAGE' || stepType === 'TOOL_RESULT' || stepType === 'TOOL_OUTPUT' || stepType === 'COMMAND_OUTPUT') {
      const txt = extractStepText(step.content ?? step.text ?? step.output);
      if (!txt) continue;
      if (SUBAGENT_ASSIGNMENT_RE.test(txt) || CHATTER_MARKER_RE.test(txt)) continue;

      const batchItem = pendingQueue.shift();
      if (batchItem && batchItem.kind === 'batch') {
        const lineResults = [];
        for (const line of txt.split(/\r?\n/)) {
          const m = line.match(/^\s*\[(PASS|OK|FAIL|ERROR)\]\s+(.+?)(?:\s+\(|$)/i);
          if (m) lineResults.push({ status: m[1].toUpperCase(), label: m[2].trim(), line });
        }
        if (lineResults.length > 0) {
          batchItem.entries.forEach((entry, idx) => {
            const matched =
              lineResults.find(
                (r) =>
                  (entry.name && r.label.toLowerCase() === entry.name.toLowerCase()) ||
                  (entry.key && r.label.toLowerCase().includes(entry.key)),
              ) || lineResults[idx];
            if (!matched) return;
            const passed = matched.status === 'PASS' || matched.status === 'OK';
            recordCmdOutcome(entry, passed ? matched.line : txt, passed ? 0 : 1, passed, !passed, `${i}-${idx}`);
          });
          continue;
        }
      }

      const cmdEntry = batchItem?.entries?.[0] || { raw: '', key: '', name: '' };
      const exitMatch = txt.match(/Command exited with code (\d+)/i) || txt.match(/\bexit(?:ed)?(?:\s+with)?\s+code\s*[:=]?\s*(\d+)/i);
      const explicitExit = Number.isFinite(Number(step.exit_code ?? step.exitCode))
        ? Number(step.exit_code ?? step.exitCode)
        : exitMatch
          ? Number(exitMatch[1])
          : null;

      const hasFailSignal =
        (COMMAND_FAIL_SIGNAL_RE.test(txt) && !PLANNER_BENIGN_FAIL_RE.test(txt)) ||
        Boolean(step.error || step.is_error);
      const isSearchMiss =
        explicitExit === 1 &&
        COMMAND_SEARCH_TOOL_RE.test(cmdEntry.raw) &&
        !COMMAND_FAIL_SIGNAL_RE.test(txt);

      const isFailure = (explicitExit !== null && explicitExit !== 0 && !isSearchMiss) || hasFailSignal;
      const isSuccess =
        !isFailure &&
        (explicitExit === 0 || (cmdEntry.key && /\b(?:passed|ok)\b/i.test(txt) && !/fail/i.test(txt)));

      recordCmdOutcome(cmdEntry, txt, explicitExit, isSuccess, isFailure, String(i));
    }
  }

  result.hasGoalComplete = /<!--\s*GOAL_(?:COMPLETE|CANCELLED)\s*-->/i.test(result.lastPlannerText);

  const cleanPlanner = stripFencedCodeAndComments(result.lastPlannerText);
  for (const line of cleanPlanner.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s+/.test(trimmed) || /^\|/.test(trimmed) || /^[:|\-\s]{3,}$/.test(trimmed) || /^>/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      continue;
    }
    if (PLANNER_BENIGN_FAIL_RE.test(trimmed)) continue;

    let note = null;
    const checkboxMatch = trimmed.match(CHECKBOX_TODO_RE);
    if (checkboxMatch) {
      note = distillPlannerNote(checkboxMatch[1], 'edit');
    } else if (!result.adviceOnlyTurn) {
      const tagMatch = trimmed.match(EXPLICIT_TAG_NOTE_RE);
      if (tagMatch) {
        const tag = tagMatch[1].toLowerCase();
        const rawBody = tagMatch[2];
        const cat =
          tag === 'fixme' || tag === '待修' || tag === '仍需修复' || /\b(?:EPERM|EACCES|ENOENT)\b/i.test(rawBody)
            ? 'fix'
            : tag === '阻塞' || tag === '硬阻塞' || tag === '卡点' || tag === 'blocked'
              ? 'blocked'
              : 'edit';
        note = distillPlannerNote(rawBody, cat);
      } else {
        const bulletMatch = trimmed.match(ACTIONABLE_BULLET_RE);
        if (bulletMatch && ACTIONABLE_PHRASE_RE.test(bulletMatch[1])) {
          note = distillPlannerNote(bulletMatch[1]);
        }
      }
    }

    if (note && result.plannerNotes.length < 3) {
      result.plannerNotes.push(note);
    }
  }

  return result;
}

export function extractIncompleteTasksFromTurn(transcriptPath, payload = {}, workspaceRoot = '') {
  const nowMs = Date.now();
  const conversationId = String(payload?.conversationId || '');
  const wsRoot = String(workspaceRoot || payload?.workspaceRoot || payload?.cwd || '').trim();
  const analysis = analyzeTurnExecution(transcriptPath);
  const rawItems = [];

  if (analysis.hasUserInput) {
    for (const fc of analysis.failedChecks.values()) {
      rawItems.push({
        text: fc.title,
        title: fc.title,
        detail: fc.detail,
        category: fc.category,
        priority: fc.priority,
        target: fc.target,
        checkKey: fc.key,
        source: 'failed-command',
        createdAtMs: nowMs,
        conversationId,
        fingerprint: fc.fingerprint,
      });
    }

    if (Array.isArray(analysis.latestSteps)) {
      for (const st of analysis.latestSteps) {
        if (!st || typeof st !== 'object') continue;
        const status = String(st.status || '').trim().toLowerCase();
        if (status === 'pending' || status === 'in_progress' || status === 'failed') {
          const title = smartTruncate(cleanMarkdownLine(st.title || st.name || ''), 44);
          if (title) {
            const isFailed = status === 'failed';
            const taskCtx = analysis.taskTitle ? `（所属任务：${analysis.taskTitle}）` : '';
            const statusDesc = isFailed
              ? '上轮执行该步骤时出错，需要排查并重新验证'
              : status === 'in_progress'
                ? '上轮进度停在这一步，还需继续完成并验证'
                : '已列入执行清单，尚未开始处理';
            rawItems.push({
              text: title,
              title,
              detail: `${statusDesc}${taskCtx}`,
              category: isFailed ? 'fix' : 'step',
              priority: isFailed ? 1 : 3,
              target: extractTargetHint(title, analysis.taskTitle),
              source: 'pending-step',
              createdAtMs: nowMs,
              conversationId,
              fingerprint: normalizeTaskFingerprint(title, 'pending-step'),
            });
          }
        }
      }
    }

    if (analysis.userRequestedGoal && !analysis.hasGoalComplete) {
      const cleanGoal = cleanMarkdownLine(analysis.taskTitle || payload?.lastUserInput || '当前目标').replace(/^\/goal\s+/i, '').trim() || '当前目标';
      const title = smartTruncate(`继续完成目标：${cleanGoal}`, 44);
      rawItems.push({
        text: title,
        title,
        detail: `目标「${cleanGoal}」尚未完成收尾与验收，需要继续推进剩余步骤`,
        category: 'step',
        priority: 2,
        target: extractTargetHint(cleanGoal),
        source: 'incomplete-goal',
        createdAtMs: nowMs,
        conversationId,
        fingerprint: normalizeTaskFingerprint(cleanGoal, 'incomplete-goal'),
      });
    }

    for (const note of analysis.plannerNotes) {
      rawItems.push({
        text: note.title,
        title: note.title,
        detail: note.detail,
        category: note.category,
        priority: note.priority,
        target: note.target,
        source: 'planner-note',
        createdAtMs: nowMs,
        conversationId,
        fingerprint: normalizeTaskFingerprint(note.title, 'planner-note'),
      });
    }
  }

  if (wsRoot) {
    rawItems.push(...readOpenDeferredTodos(wsRoot, conversationId, nowMs));
  }

  const out = [];
  const seen = new Set();
  for (const item of rawItems) {
    const norm = normalizeIncompleteItem(item, nowMs);
    if (!norm || seen.has(norm.fingerprint)) continue;
    seen.add(norm.fingerprint);
    out.push(norm);
    if (out.length >= MAX_INCOMPLETE_TASKS) break;
  }
  return sortIncompleteItems(out);
}

function tokenizeKeywords(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((tok) => tok.length >= 2 && !['failed', 'error', 'exit', 'code', 'todo', 'blocked', 'cmd'].includes(tok)),
  );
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

export function autoResolveIncompleteTasks(
  dataDir,
  transcriptPath,
  turn,
  workspaceRoot = '',
  conversationId = '',
) {
  const dir = resolvePluginDataDir(dataDir);
  const current = readIncompleteTasks(dir);
  if (current.items.length === 0) {
    return { items: [], resolvedIds: [] };
  }

  const cid = String(conversationId || '').trim();
  const analysis = analyzeTurnExecution(transcriptPath);
  const goalComplete = Boolean(turn?.hasGoalComplete || analysis.hasGoalComplete);
  const passedList = [...analysis.passedChecks];
  const latestSteps = Array.isArray(analysis.latestSteps) ? analysis.latestSteps : null;
  const allStepsFinished = Boolean(
    latestSteps &&
      latestSteps.length > 0 &&
      latestSteps.every((st) => {
        const s = String(st?.status || '').trim().toLowerCase();
        return s === 'done' || s === 'skipped';
      }),
  );
  const resolvedStepSlugs = new Set(
    (latestSteps || [])
      .filter((st) => st && (st.status === 'done' || st.status === 'skipped'))
      .map((st) => normalizeTaskFingerprint(st.title || st.name || '')),
  );
  const plannerPositive =
    /(?:已修复|已完成|已解决|通过|passed|fixed|resolved|completed)/i.test(analysis.lastPlannerText) &&
    !/(?:仍未|仍然失败|still failing|not fixed)/i.test(analysis.lastPlannerText);
  const plannerTokens = plannerPositive ? tokenizeKeywords(analysis.lastPlannerText) : new Set();

  const openDeferredFps = workspaceRoot
    ? new Set(readOpenDeferredTodos(workspaceRoot, '', Date.now()).map((t) => t.fingerprint))
    : null;

  const resolvedIds = new Set();
  for (const item of current.items) {
    const sameConv = Boolean(cid && item.conversationId === cid);
    if (item.source === 'incomplete-goal' && goalComplete && (!cid || !item.conversationId || sameConv)) {
      resolvedIds.add(item.id);
      continue;
    }

    if (item.source === 'pending-step') {
      if (sameConv && (allStepsFinished || goalComplete)) {
        resolvedIds.add(item.id);
        continue;
      }
      const bareFp = normalizeTaskFingerprint(item.title || item.text);
      if (resolvedStepSlugs.has(bareFp) || resolvedStepSlugs.has(item.fingerprint)) {
        resolvedIds.add(item.id);
        continue;
      }
    }

    if (item.source === 'deferred-todo' && openDeferredFps && !openDeferredFps.has(item.fingerprint)) {
      resolvedIds.add(item.id);
      continue;
    }

    const itemTokens = tokenizeKeywords(`${item.title || item.text} ${item.detail || ''} ${item.target || ''}`);
    const matchedPassedCheck = passedList.some((cmdKey) => {
      if (item.checkKey && (cmdKey === item.checkKey || cmdKey.includes(item.checkKey) || item.checkKey.includes(cmdKey))) {
        return true;
      }
      if (item.fingerprint.includes(normalizeTaskFingerprint(cmdKey))) return true;
      const cmdTokens = tokenizeKeywords(cmdKey);
      if (cmdTokens.size === 0 || itemTokens.size === 0) return false;
      let overlap = 0;
      for (const tok of cmdTokens) {
        if (itemTokens.has(tok)) overlap += 1;
      }
      return overlap >= Math.min(2, cmdTokens.size);
    });
    if (matchedPassedCheck) {
      resolvedIds.add(item.id);
      continue;
    }

    if (plannerPositive && itemTokens.size > 0) {
      let overlap = 0;
      for (const tok of itemTokens) {
        if (plannerTokens.has(tok)) overlap += 1;
      }
      if (overlap >= Math.min(2, itemTokens.size)) {
        resolvedIds.add(item.id);
      }
    }
  }

  if (resolvedIds.size === 0) {
    return { items: current.items, resolvedIds: [] };
  }
  const { items } = resolveIncompleteTask(dir, (item) => resolvedIds.has(item.id));
  return { items, resolvedIds: [...resolvedIds] };
}
