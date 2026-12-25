import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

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
  if (/gemini-3/i.test(s)) return 'Gemini 3 Pro';
  if (/gemini-2\.5-pro/i.test(s)) return 'Gemini 2.5 Pro';
  if (/gemini-2\.5-flash/i.test(s)) return 'Gemini 2.5 Flash';
  return s;
}

async function main() {
  const eventName = process.argv[2] || 'Stop';
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
  }

  const payload = JSON.parse(raw || '{}');
  const telemetry = await import(pathToFileURL(resolveTelemetryModulePath()).href);
  const dataDir = telemetry.resolvePluginDataDir(process.env.PLUGIN_DATA || '');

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
    const turn = telemetry.parseLatestTurnFromTranscript(payload.transcriptPath, {
      fallbackStartMs: turnStart ? turnStart.startedAtMs : undefined,
      nowMs,
      fallbackTitle: payload.lastUserInput || turnStart?.lastUserInput || '',
    });
    const decision = telemetry.shouldEmitTaskCompletion(payload, turn);
    if (!decision.emit) {
      return;
    }

    telemetry.consumeTurnStart(dataDir, cid);

    const workspaceRoot = payload.workspaceRoot || payload.cwd || '';
    telemetry.autoResolveIncompleteTasks(dataDir, payload.transcriptPath, turn, workspaceRoot, cid);
    const extractedIncomplete = telemetry.extractIncompleteTasksFromTurn(
      payload.transcriptPath,
      payload,
      workspaceRoot,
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
    process.stderr.write(`[gemini-cat-hook] ${err?.message || err}\n`);
  })
  .finally(() => {
    process.stdout.write('{}\n');
  });
