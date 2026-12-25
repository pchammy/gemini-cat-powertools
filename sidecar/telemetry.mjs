import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';
import {
  EXPLICIT_ERROR_RE,
  SUBAGENT_ASSIGNMENT_RE,
  extractStepText,
  extractTaskTitle,
  isRealUserInputStep,
  parseJsonLines,
  parseToolArgs,
  readJsonSafe,
  readTranscriptHeadAndTailSteps,
  resolvePluginDataDir,
} from './telemetryShared.mjs';

export { resolvePluginDataDir } from './telemetryShared.mjs';
export { deriveAgentState, inspectActiveWorkflowState } from './telemetryState.mjs';
export {
  clearIncompleteTasks,
  filterIncompleteTasksForConversation,
  readIncompleteTasks,
  resolveIncompleteTask,
  upsertIncompleteTasks,
} from './telemetryIncomplete.mjs';
export {
  autoResolveIncompleteTasks,
  extractIncompleteTasksFromTurn,
} from './telemetryIncompleteAnalysis.mjs';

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
    return { ...effectiveFallback, isFallback: true };
  }
  if (normalized.includes('demo')) {
    return { ...PRICING_PRESETS[0], isFallback: false };
  }
  if (normalized.includes('opus')) {
    const p = PRICING_PRESETS.find((x) => x.id === 'claude-opus');
    return p ? { ...p, isFallback: false } : { ...effectiveFallback, isFallback: true };
  }
  if (normalized.includes('sonnet')) {
    const p = PRICING_PRESETS.find((x) => x.id === 'claude-sonnet');
    return p ? { ...p, isFallback: false } : { ...effectiveFallback, isFallback: true };
  }
  if (normalized.includes('flash')) {
    const p = PRICING_PRESETS.find((x) => x.id === 'gemini-2.5-flash');
    return p ? { ...p, isFallback: false } : { ...effectiveFallback, isFallback: true };
  }
  if (normalized.includes('neon') || normalized.includes('gemini-3') || normalized.includes('gemini-4')) {
    const p = PRICING_PRESETS.find((x) => x.id === 'gemini-3-pro');
    return p ? { ...p, isFallback: false } : { ...effectiveFallback, isFallback: true };
  }
  if (normalized.includes('2.5-pro') || normalized.includes('pro')) {
    const p = PRICING_PRESETS.find((x) => x.id === 'gemini-2.5-pro');
    return p ? { ...p, isFallback: false } : { ...effectiveFallback, isFallback: true };
  }
  return { ...effectiveFallback, isFallback: true };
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

function isPendingWaitToolCall(tc) {
  if (!tc || typeof tc !== 'object') return false;
  if (PENDING_WAIT_TOOLS.has(tc.name)) return true;
  if (tc.name === 'swarm') {
    return String(tc.args?.action || '').trim().toLowerCase() === 'add';
  }
  return false;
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
