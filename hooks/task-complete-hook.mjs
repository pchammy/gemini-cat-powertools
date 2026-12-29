import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAX_STDIN_BYTES = 1024 * 1024;
const MAX_HOOK_LOG_BYTES = 128 * 1024;

function redactHookDiagnostic(text) {
  return String(text || '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi, '[REDACTED]')
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(/(\b(?:Set-)?Cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{16,})/g, '[REDACTED]')
    .replace(/(\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|private[_-]?key|token|secret|password)\s*[:=]\s*["']?)[^\s"',;}]+/gi, '$1[REDACTED]');
}

function appendHookDiagnostic(dataDir, eventName, err) {
  if (!dataDir) return;
  try {
    mkdirSync(dataDir, { recursive: true });
    const logPath = join(dataDir, 'hook-errors.log');
    const safeMsg = redactHookDiagnostic(err?.message || err).slice(0, 400);
    const line = `[${new Date().toISOString()}] [${eventName}] ${safeMsg}\n`;
    if (existsSync(logPath) && statSync(logPath).size >= MAX_HOOK_LOG_BYTES) {
      writeFileSync(logPath, line, 'utf8');
    } else {
      appendFileSync(logPath, line, 'utf8');
    }
  } catch {}
}

function resolveTelemetryModulePath() {
  const candidates = [
    join(__dirname, '..', 'sidecar', 'telemetry.mjs'),
    join(__dirname, '..', 'sidecars', 'cat_panel', 'telemetry.mjs'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function humanizeModelName(rawModel) {
  const s = String(rawModel || '').trim();
  if (!s || s === 'auto') return 'Gemini Auto';
  if (/gemini-4-neon/i.test(s)) return 'Gemini 4 Neon';
  if (/gemini-4-carbon/i.test(s)) return 'Gemini 4 Carbon';
  if (/gemini-4-argon/i.test(s)) return 'Gemini 4 Argon';
  if (/gemini-4-hydrogen/i.test(s)) return 'Gemini 4 Hydrogen';
  if (/gemini-3(?:\.\d+)?-flash/i.test(s)) return 'Gemini 3 Flash';
  if (/gemini-3(?:\.\d+)?-pro/i.test(s)) return 'Gemini 3 Pro';
  if (/gemini-2\.5-pro/i.test(s)) return 'Gemini 2.5 Pro';
  if (/gemini-2\.5-flash/i.test(s)) return 'Gemini 2.5 Flash';
  return s;
}

async function main() {
  const eventName = process.argv[2] || 'Stop';
  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_STDIN_BYTES) {
      throw new Error(`Hook stdin exceeded ${MAX_STDIN_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');

  const parsed = JSON.parse(raw.trim() || '{}');
  const payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  const telemetry = await import(pathToFileURL(resolveTelemetryModulePath()).href);
  const shared = await import(pathToFileURL(join(dirname(resolveTelemetryModulePath()), 'telemetryShared.mjs')).href);
  const dataDir = telemetry.resolvePluginDataDir(process.env.PLUGIN_DATA || '');
  globalThis.__gcpHookDataDir = dataDir;

  if (eventName === 'PreInvocation') {
    telemetry.recordTurnStart(dataDir, {
      conversationId: payload.conversationId || '',
      startedAtMs: Date.now(),
      lastUserInput: payload.lastUserInput || '',
    });
    return;
  }

  if (eventName === 'Stop') {
    const cid = payload.conversationId || '';
    const turnStart = telemetry.peekTurnStart(dataDir, cid);
    const nowMs = Date.now();
    // Enforce realpathSync boundary check against brainDir before reading any transcript file.
    const brainDir = shared.resolveDefaultBrainDir();
    const rawTranscriptPath = typeof payload.transcriptPath === 'string' ? payload.transcriptPath.trim() : '';
    const safeTranscriptPath =
      rawTranscriptPath &&
      !rawTranscriptPath.includes('\0') &&
      shared.isPathInsideDir(rawTranscriptPath, brainDir)
        ? rawTranscriptPath
        : '';
    if (rawTranscriptPath && !safeTranscriptPath) {
      appendHookDiagnostic(dataDir, eventName, new Error('Rejected transcriptPath outside brainDir'));
      return;
    }

    // Read transcript once and reuse parsed steps across turn summary, auto-resolve, and extraction.
    let preloadedSteps = null;
    if (safeTranscriptPath && existsSync(safeTranscriptPath)) {
      try {
        preloadedSteps = shared.readTranscriptHeadAndTailSteps(safeTranscriptPath);
      } catch {}
    }
    const turn = telemetry.parseLatestTurnFromTranscript(safeTranscriptPath, {
      fallbackStartMs: turnStart ? turnStart.startedAtMs : undefined,
      nowMs,
      fallbackTitle: payload.lastUserInput || turnStart?.lastUserInput || '',
      preloadedSteps,
    });
    const decision = telemetry.shouldEmitTaskCompletion(payload, turn);
    if (!decision.emit) {
      return;
    }

    telemetry.consumeTurnStart(dataDir, cid);

    const workspaceRoot = payload.workspaceRoot || payload.cwd || '';
    const preloadedAnalysis = telemetry.analyzeTurnExecution(safeTranscriptPath, { preloadedSteps });
    telemetry.autoResolveIncompleteTasks(dataDir, safeTranscriptPath, turn, workspaceRoot, cid, {
      preloadedAnalysis,
      preloadedSteps,
    });
    const extractedIncomplete = telemetry.extractIncompleteTasksFromTurn(
      safeTranscriptPath,
      payload,
      workspaceRoot,
      { preloadedAnalysis, preloadedSteps },
    );
    const incompleteLedger =
      extractedIncomplete.length > 0
        ? telemetry.upsertIncompleteTasks(dataDir, extractedIncomplete)
        : telemetry.readIncompleteTasks(dataDir);
    const currentItems = telemetry.filterIncompleteTasksForConversation(incompleteLedger.items, cid);

    const rawModel = turn.modelName || payload.modelName || '';
    const pricing = telemetry.matchPricingForModel(rawModel);
    const costs = telemetry.calculateCostUsd(
      turn.inputTokens,
      turn.outputTokens,
      pricing,
      turn.cacheReadTokens,
    );

    telemetry.appendTaskEvent(dataDir, {
      source: 'stop-hook',
      conversationId: cid,
      taskTitle: turn.taskTitle,
      modelName: humanizeModelName(rawModel || pricing.modelName),
      rawModelName: rawModel,
      pricingId: pricing.id,
      pricingModelName: pricing.modelName,
      pricingSource: pricing.isFallback ? 'fallback_default' : 'preset',
      ...(pricing.isFallback ? { pricingLabelZh: pricing.pricingLabelZh || '估算 · 默认费率', pricingLabelEn: pricing.pricingLabelEn || 'Est. default rate' } : {}),
      pricingEstimated: true,
      inputTokens: turn.inputTokens,
      cacheReadTokens: turn.cacheReadTokens,
      outputTokens: turn.outputTokens,
      totalTokens: turn.totalTokens,
      durationMs: turn.durationMs,
      inputCostUsd: costs.inputCostUsd,
      cacheReadCostUsd: costs.cacheReadCostUsd,
      outputCostUsd: costs.outputCostUsd,
      totalCostUsd: costs.totalCostUsd,
      incompleteTasks: currentItems,
      terminationReason: payload.terminationReason || 'NO_TOOL_CALL',
      completedAtMs: Date.now(),
    });
  }
}

main()
  .catch((err) => {
    appendHookDiagnostic(globalThis.__gcpHookDataDir || process.env.PLUGIN_DATA || '', process.argv[2] || 'Stop', err);
    process.stderr.write(`[gemini-cat-hook] ${redactHookDiagnostic(err?.message || err).slice(0, 400)}\n`);
  })
  .finally(() => {
    process.stdout.write('{}\n');
  });
