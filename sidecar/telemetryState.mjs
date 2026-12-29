import { existsSync, readdirSync, statSync } from 'node:fs';
import { open as fsOpen, readdir as fsReaddir, stat as fsStat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  CHATTER_MARKER_RE,
  EXPLICIT_ERROR_RE,
  SUBAGENT_ASSIGNMENT_RE,
  extractStepText,
  isRealUserInputStep,
  isSubagentHeadSteps,
  parseJsonLines,
  readTranscriptSlices,
} from './telemetryShared.mjs';

// P9: Incremental transcript slice cache keyed by filePath so unchanged sessions
// are never re-read or re-parsed on periodic workflow polls.
const MAX_TRANSCRIPT_CACHE = 128;
const transcriptSliceCache = new Map();
const dirScanCache = new Map();
const DIR_SCAN_CACHE_TTL_MS = 4000;

function trimMapLimit(map, limit) {
  while (map.size > limit) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

async function readTranscriptSlicesCachedAsync(filePath, mtimeMs, size, tailBytes = 65536) {
  const key = filePath;
  const cached = transcriptSliceCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size && cached.tailBytes === tailBytes) {
    return cached;
  }
  let headText = '';
  let tailText = '';
  const fh = await fsOpen(filePath, 'r');
  try {
    if (size <= tailBytes) {
      const buf = Buffer.alloc(size);
      if (size > 0) await fh.read(buf, 0, size, 0);
      headText = buf.toString('utf8');
      tailText = headText;
    } else {
      let headLen = Math.min(65536, size);
      while (true) {
        const headBuf = Buffer.alloc(headLen);
        await fh.read(headBuf, 0, headLen, 0);
        headText = headBuf.toString('utf8');
        if (headText.includes('\n') || headLen >= 262144 || headLen >= size) break;
        headLen = Math.min(262144, size, headLen * 2);
      }
      const tailLen = Math.min(tailBytes, size);
      const tailBuf = Buffer.alloc(tailLen);
      await fh.read(tailBuf, 0, tailLen, size - tailLen);
      const rawTail = tailBuf.toString('utf8');
      const nlIdx = rawTail.indexOf('\n');
      tailText = nlIdx !== -1 ? rawTail.slice(nlIdx + 1) : rawTail;
    }
  } finally {
    await fh.close();
  }
  const headSteps = parseJsonLines(headText);
  const entry = {
    mtimeMs,
    size,
    tailBytes,
    isSubagent: isSubagentHeadSteps(headSteps),
    tailSteps: parseJsonLines(tailText),
  };
  transcriptSliceCache.delete(key);
  transcriptSliceCache.set(key, entry);
  trimMapLimit(transcriptSliceCache, MAX_TRANSCRIPT_CACHE);
  return entry;
}

async function listTranscriptCandidatesAsync(resolvedBrainDir, nowMs) {
  const prev = dirScanCache.get(resolvedBrainDir);
  if (prev && nowMs - prev.scannedAtMs < DIR_SCAN_CACHE_TTL_MS) {
    return prev.candidates;
  }
  let entries = [];
  try {
    entries = await fsReaddir(resolvedBrainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const transcriptPath = join(resolvedBrainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = await fsStat(transcriptPath);
      if (st.isFile()) {
        candidates.push({ convId: entry.name, transcriptPath, mtimeMs: st.mtimeMs, size: st.size });
      }
    } catch {}
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  dirScanCache.set(resolvedBrainDir, { scannedAtMs: nowMs, candidates });
  trimMapLimit(dirScanCache, 16);
  return candidates;
}

function computeWorkflowFromSteps(steps, chosen, { nowMs, activeWindowMs }) {
  let consecutiveErrors = 0;
  let lastTool = null;
  let lastClassifiedTool = null;
  let latestMs = null;

  for (const step of steps) {
    const rawTs = step.created_at ? Date.parse(step.created_at) : NaN;
    const stepMs = Number.isFinite(rawTs) ? rawTs : chosen.mtimeMs;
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

export async function inspectActiveWorkflowStateAsync(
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
  if (!resolvedBrainDir) return idleResult;
  const candidates = await listTranscriptCandidatesAsync(resolvedBrainDir, nowMs);
  if (candidates.length === 0) return idleResult;

  let chosen = null;
  let chosenEntry = null;
  for (const cand of candidates.slice(0, 64)) {
    try {
      // Re-stat the top candidate(s) so active writes are spotted before TTL expiry.
      const st = await fsStat(cand.transcriptPath);
      const entry = await readTranscriptSlicesCachedAsync(cand.transcriptPath, st.mtimeMs, st.size);
      if (entry.isSubagent) continue;
      chosen = { ...cand, mtimeMs: st.mtimeMs, size: st.size };
      chosenEntry = entry;
      break;
    } catch {}
  }
  if (!chosen || !chosenEntry) return idleResult;
  return computeWorkflowFromSteps(chosenEntry.tailSteps, chosen, { nowMs, activeWindowMs });
}

export async function deriveAgentStateAsync(
  brainDir,
  taskData = null,
  opts = {},
) {
  const nowMs = opts.nowMs ?? Date.now();
  const activeWindowMs = opts.activeWindowMs ?? 60_000;
  const wf = opts.workflowState && typeof opts.workflowState === 'object'
    ? opts.workflowState
    : await inspectActiveWorkflowStateAsync(brainDir, { nowMs, activeWindowMs });
  return deriveAgentState(brainDir, taskData, { ...opts, workflowState: wf, useAsyncPreloadedCache: true });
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
  for (const cand of candidates.slice(0, 64)) {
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

function isTaskEventError(ev) {
  return Boolean(
    ev && (ev.error || EXPLICIT_ERROR_RE.test(String(ev.status || ev.outcome || ev.terminationReason || ''))),
  );
}

function findTaskEventForConversation(taskData, convId) {
  if (!taskData || typeof taskData !== 'object' || !convId) return null;
  const candidates = [];
  if (taskData.lastEvent && typeof taskData.lastEvent === 'object') {
    candidates.push(taskData.lastEvent);
  }
  if (Array.isArray(taskData.history)) {
    for (const item of taskData.history) {
      if (item && typeof item === 'object') candidates.push(item);
    }
  }
  for (const ev of candidates) {
    if (String(ev.conversationId || '') === String(convId)) return ev;
  }
  return null;
}

export function deriveAgentState(
  brainDir,
  taskData = null,
  {
    nowMs = Date.now(),
    activeWindowMs = 60_000,
    thinkingWindowMs = 120_000,
    toolWindowMs = 15 * 60_000,
    approvalWindowMs = 24 * 60 * 60_000,
    conversationId: targetConversationId = null,
    workflowState: precomputedWorkflow = null,
  } = {},
) {
  const wf = precomputedWorkflow && typeof precomputedWorkflow === 'object'
    ? precomputedWorkflow
    : inspectActiveWorkflowState(brainDir, { nowMs, activeWindowMs });
  const resolvedBrainDir =
    brainDir ||
    join(
      process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity'),
      'brain',
    );
  const lastEvent = taskData && typeof taskData === 'object' ? taskData.lastEvent : null;
  const lastEventMs = Number(lastEvent?.completedAtMs) || 0;
  const lastEventIsErr = isTaskEventError(lastEvent);
  const effectiveConvId = targetConversationId ? String(targetConversationId) : wf.conversationId;
  const sameAsWfConv = Boolean(effectiveConvId && wf.conversationId && effectiveConvId === wf.conversationId);

  let state = 'idle';
  let toolName = sameAsWfConv ? (wf.tool || null) : null;
  let detail = '';
  let workflowState = sameAsWfConv ? wf.state : 'idle';
  let conversationId = effectiveConvId || lastEvent?.conversationId || null;
  let updatedAtMs = (sameAsWfConv ? wf.updatedAtMs : null) || (lastEventMs > 0 ? lastEventMs : null);

  if (resolvedBrainDir && existsSync(resolvedBrainDir) && effectiveConvId) {
    const transcriptPath = join(resolvedBrainDir, effectiveConvId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(transcriptPath)) {
      try {
        const st = statSync(transcriptPath);
        const cached = transcriptSliceCache.get(transcriptPath);
        const steps = cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size
          ? cached.tailSteps
          : parseJsonLines(readTranscriptSlices(transcriptPath).tailText);
        const fallbackMtimeMs = st.mtimeMs;
        let lastStep = null;
        let lastStepMs = 0;
        for (let i = steps.length - 1; i >= 0; i -= 1) {
          const stp = steps[i];
          if (!stp || typeof stp !== 'object') continue;
          lastStep = stp;
          const ts = stp.created_at ? Date.parse(stp.created_at) : NaN;
          lastStepMs = Number.isFinite(ts) ? ts : fallbackMtimeMs;
          break;
        }
        const ageMs = lastStepMs > 0 ? nowMs - lastStepMs : Infinity;
        if (lastStep) {
          const stType = String(lastStep.type || '').toUpperCase();
          if (sameAsWfConv && wf.consecutiveErrors >= 2 && ageMs <= activeWindowMs) {
            state = 'error';
            detail = 'consecutive_errors';
            updatedAtMs = lastStepMs;
            conversationId = effectiveConvId;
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
            if (approvalCall && ageMs <= approvalWindowMs) {
              state = 'waiting_approval';
              toolName = approvalCall;
              detail = approvalCall;
              updatedAtMs = lastStepMs;
              conversationId = effectiveConvId;
            } else if (calls.length > 0 && ageMs <= toolWindowMs) {
              state = 'running_tool';
              toolName = calls[calls.length - 1];
              detail = toolName;
              updatedAtMs = lastStepMs;
              conversationId = effectiveConvId;
            } else if (calls.length === 0) {
              // Strict per-session match: never mark session A done using session B's event.
              const matchedEv = findTaskEventForConversation(taskData, effectiveConvId);
              const matchedMs = Number(matchedEv?.completedAtMs) || 0;
              if (matchedEv && matchedMs >= lastStepMs - 5000 && nowMs - matchedMs <= 45_000) {
                state = isTaskEventError(matchedEv) ? 'error' : 'done';
                detail = String(matchedEv.taskTitle || '').slice(0, 48);
                updatedAtMs = matchedMs;
                conversationId = effectiveConvId;
              } else if (ageMs <= activeWindowMs) {
                state = 'thinking';
                updatedAtMs = lastStepMs;
                conversationId = effectiveConvId;
              }
            }
          } else if ((stType === 'USER_INPUT' || stType === 'SYSTEM_MESSAGE') && ageMs <= Math.max(activeWindowMs, thinkingWindowMs)) {
            state = isWorkflowErrorSystemMessage(lastStep) ? 'error' : 'thinking';
            updatedAtMs = lastStepMs;
            conversationId = effectiveConvId;
          } else if (
            (stType === 'GENERIC' || stType === 'TOOL_RESULT' || stType === 'TOOL_OUTPUT' || stType === 'COMMAND_OUTPUT') &&
            ageMs <= toolWindowMs
          ) {
            state = 'running_tool';
            updatedAtMs = lastStepMs;
            conversationId = effectiveConvId;
          }
        }
      } catch {}
    }
  }

  if (state === 'idle') {
    const scopedEvent = targetConversationId
      ? findTaskEventForConversation(taskData, targetConversationId)
      : lastEvent;
    const scopedMs = Number(scopedEvent?.completedAtMs) || 0;
    const scopedIsErr = isTaskEventError(scopedEvent);
    if (sameAsWfConv && wf.consecutiveErrors >= 2) {
      state = 'error';
      detail = 'consecutive_errors';
    } else if (scopedIsErr && scopedMs > 0 && nowMs - scopedMs <= 120_000) {
      const nextCid = scopedEvent?.conversationId || (targetConversationId ? String(targetConversationId) : conversationId);
      if (nextCid !== effectiveConvId) {
        toolName = null;
        workflowState = 'idle';
      }
      state = 'error';
      detail = String(scopedEvent?.terminationReason || scopedEvent?.status || scopedEvent?.taskTitle || '').slice(0, 48);
      conversationId = nextCid;
      updatedAtMs = scopedMs;
    } else if (scopedMs > 0 && nowMs - scopedMs <= 45_000) {
      const nextCid = scopedEvent?.conversationId || (targetConversationId ? String(targetConversationId) : conversationId);
      if (nextCid !== effectiveConvId) {
        toolName = null;
        workflowState = 'idle';
      }
      state = 'done';
      detail = String(scopedEvent?.taskTitle || '').slice(0, 48);
      conversationId = nextCid;
      updatedAtMs = scopedMs;
    }
  }

  return {
    state,
    conversationId,
    toolName,
    detail,
    workflowState,
    updatedAtMs,
  };
}
