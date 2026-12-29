import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHATTER_MARKER_RE,
  SUBAGENT_ASSIGNMENT_RE,
  extractStepText,
  extractTaskTitle,
  isRealUserInputStep,
  isSubagentHeadSteps,
  parseToolArgs,
  readJsonSafe,
  readTranscriptHeadAndTailSteps,
  resolvePluginDataDir,
} from './telemetryShared.mjs';
import {
  ADVICE_ONLY_USER_RE,
  CATEGORY_PRIORITY,
  COMMAND_FAIL_SIGNAL_RE,
  COMMAND_SEARCH_TOOL_RE,
  INLINE_EVAL_CMD_RE,
  MAX_INCOMPLETE_TASKS,
  MUTATING_OR_TEST_VERB_RE,
  PLANNER_BENIGN_FAIL_RE,
  READONLY_GIT_RE,
  READONLY_PROBE_PREFIX_RE,
  cleanMarkdownLine,
  extractTargetHint,
  inferCategory,
  normalizeIncompleteItem,
  normalizeTaskFingerprint,
  readIncompleteTasks,
  redactAndShorten,
  resolveIncompleteTask,
  smartTruncate,
  sortIncompleteItems,
} from './telemetryIncomplete.mjs';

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

export function analyzeTurnExecution(transcriptPath, { preloadedSteps } = {}) {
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
  if (!Array.isArray(preloadedSteps) && (!transcriptPath || !existsSync(transcriptPath))) return result;

  let lines = [];
  try {
    lines = Array.isArray(preloadedSteps) ? preloadedSteps : readTranscriptHeadAndTailSteps(transcriptPath);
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

      const hasErrorFlag = Boolean(step.error || step.is_error);
      const hasFailSignal =
        hasErrorFlag ||
        (explicitExit !== 0 && COMMAND_FAIL_SIGNAL_RE.test(txt) && !PLANNER_BENIGN_FAIL_RE.test(txt));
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

export function extractIncompleteTasksFromTurn(
  transcriptPath,
  payload = {},
  workspaceRoot = '',
  { preloadedAnalysis = null, preloadedSteps = null } = {},
) {
  const nowMs = Date.now();
  const conversationId = String(payload?.conversationId || '');
  const wsRoot = String(workspaceRoot || payload?.workspaceRoot || payload?.cwd || '').trim();
  const analysis = preloadedAnalysis || analyzeTurnExecution(transcriptPath, { preloadedSteps });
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

export function autoResolveIncompleteTasks(
  dataDir,
  transcriptPath,
  turn,
  workspaceRoot = '',
  conversationId = '',
  { preloadedAnalysis = null, preloadedSteps = null } = {},
) {
  const dir = resolvePluginDataDir(dataDir);
  const current = readIncompleteTasks(dir);
  if (current.items.length === 0) {
    return { items: [], resolvedIds: [] };
  }

  const cid = String(conversationId || '').trim();
  const analysis = preloadedAnalysis || analyzeTurnExecution(transcriptPath, { preloadedSteps });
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

  const hasWorkspaceTodoFile = Boolean(workspaceRoot && existsSync(join(workspaceRoot, '.deferred-todo.json')));
  const openDeferredFps = hasWorkspaceTodoFile
    ? new Set(readOpenDeferredTodos(workspaceRoot, '', Date.now()).map((t) => t.fingerprint))
    : null;

  const resolvedIds = new Set();
  for (const item of current.items) {
    const sameConv = Boolean(cid && item.conversationId === cid);
    const convScopedMatch = !cid || !item.conversationId || sameConv;
    if (item.source === 'incomplete-goal' && goalComplete && convScopedMatch) {
      resolvedIds.add(item.id);
      continue;
    }

    if (item.source === 'pending-step') {
      if (sameConv && (allStepsFinished || goalComplete)) {
        resolvedIds.add(item.id);
        continue;
      }
      if (convScopedMatch) {
        const bareFp = normalizeTaskFingerprint(item.title || item.text);
        if (resolvedStepSlugs.has(bareFp) || resolvedStepSlugs.has(item.fingerprint)) {
          resolvedIds.add(item.id);
          continue;
        }
      }
    }

    if (item.source === 'deferred-todo' && openDeferredFps && convScopedMatch && !openDeferredFps.has(item.fingerprint)) {
      resolvedIds.add(item.id);
      continue;
    }

    if (!convScopedMatch) {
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

    if (sameConv && plannerPositive && itemTokens.size > 0) {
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
