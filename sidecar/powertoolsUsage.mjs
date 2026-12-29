import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { loadPricingTableJson } from './telemetryShared.mjs';

export const DEFAULT_MIN_RELOAD_INTERVAL_MS = 5000;

const USAGE_HISTORY_FILE = 'usage-history-cache.json';
const DB_EVENTS_FILE = 'db-events-cache.json';
const PRICING_FILE = 'pricing.json';
const FX_RATE_FILE = 'fx-rate.json';
const QUOTA_SNAPSHOTS_FILE = 'quota-snapshots.json';

const MODEL_ALIASES = new Map([
  ['gemini-4-helium', 'gemini-helium'],
  ['gemini-pro-orchestrator-neon', 'gemini-4-neon'],
  ['orchestrator-neon', 'gemini-4-neon'],
]);

export function getDefaultAgyPowertoolsDataDir(env = process.env) {
  if (env.AGY_POWERTOOLS_DATA_DIR) return env.AGY_POWERTOOLS_DATA_DIR;
  const appData = env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');
  return join(appData, 'plugin_data', 'agy-powertools');
}

function statKeyOf(filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return 'missing';
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

function readJsonFile(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  const raw = readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function toNonNegInt(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

function toRound6(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(6));
}

function getLocalDateKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getIsoDateKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function normalizeModelId(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s;
}

function buildModelCandidates(rawName) {
  const rawStr = String(rawName || '').trim();
  const base = normalizeModelId(rawStr);
  if (!base) return [];
  const out = [];
  const push = (v) => {
    if (v && !out.includes(v)) out.push(v);
  };
  push(base);
  if (MODEL_ALIASES.has(base)) push(MODEL_ALIASES.get(base));

  const parenMatch = rawStr.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const inner = normalizeModelId(parenMatch[1]);
    if (inner && !['xhigh', 'high', 'medium', 'low', 'orchestrator'].includes(inner)) {
      push(`${base}-${inner}`);
      if (MODEL_ALIASES.has(`${base}-${inner}`)) push(MODEL_ALIASES.get(`${base}-${inner}`));
      push(inner);
    }
  }

  const strippedTier = base.replace(/-(?:tiered-)?(?:xhigh|high|medium|low|orchestrator|preview|latest|exp|fast|[a-z])$/i, '');
  push(strippedTier);
  if (MODEL_ALIASES.has(strippedTier)) push(MODEL_ALIASES.get(strippedTier));

  const strippedTierTwice = strippedTier.replace(/-(?:xhigh|high|medium|low|orchestrator|[a-z])$/i, '');
  push(strippedTierTwice);
  return out;
}

function getSsotPricingAsRates() {
  const ssot = loadPricingTableJson();
  if (!ssot || !Array.isArray(ssot.presets)) return { rates: [] };
  return {
    rates: ssot.presets.map((p) => {
      const rate = {
        model: String(p.id || ''),
        input: Number(p.inputPer1M),
        output: Number(p.outputPer1M),
        cache: Number.isFinite(Number(p.cacheReadPer1M)) ? Number(p.cacheReadPer1M) : Number(p.inputPer1M),
        cacheWrite: Number.isFinite(Number(p.cacheWritePer1M)) ? Number(p.cacheWritePer1M) : Number(p.inputPer1M),
      };
      if (p.over200k && typeof p.over200k === 'object') {
        rate.over200k = {
          input: Number(p.over200k.inputPer1M),
          output: Number(p.over200k.outputPer1M),
          cache: Number(p.over200k.cacheReadPer1M),
          cacheWrite: Number(p.over200k.cacheWritePer1M),
        };
      }
      if (typeof p.until === 'string' && p.next && typeof p.next === 'object') {
        rate.until = p.until;
        rate.next = {
          input: Number(p.next.inputPer1M),
          output: Number(p.next.outputPer1M),
          cache: Number(p.next.cacheReadPer1M),
          cacheWrite: Number(p.next.cacheWritePer1M),
        };
      }
      return rate;
    }),
  };
}

function materializeRateForDate(rate, dateKey, promptTokens = 0) {
  if (!rate || typeof rate !== 'object') return null;
  let effective = rate;
  if (
    typeof rate.until === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(rate.until) &&
    dateKey &&
    dateKey >= rate.until &&
    rate.next &&
    typeof rate.next === 'object'
  ) {
    effective = { ...rate, ...rate.next };
  }
  const over200k = promptTokens > 200_000 && effective.over200k && typeof effective.over200k === 'object';
  const tier = over200k ? { ...effective, ...effective.over200k } : effective;
  const input = Number(tier.input);
  const output = Number(tier.output);
  if (!Number.isFinite(input) || !Number.isFinite(output)) return null;
  const cache = Number.isFinite(Number(tier.cache)) ? Number(tier.cache) : input;
  const cacheWrite = Number.isFinite(Number(tier.cacheWrite)) ? Number(tier.cacheWrite) : input;
  return {
    model: String(rate.model || ''),
    input,
    output,
    cache,
    cacheWrite,
    tier: over200k ? '>200k' : 'standard',
  };
}

export function resolvePricingRate(pricingData, { model = '', responseModel = '', timestampMs = Date.now(), promptTokens = 0 } = {}) {
  const rates = Array.isArray(pricingData?.rates) ? pricingData.rates : [];
  if (!rates.length) return null;
  const dateKey = getIsoDateKey(timestampMs);
  const indexed = rates
    .map((r) => ({ raw: r, norm: normalizeModelId(r?.model) }))
    .filter((x) => Boolean(x.norm));

  const candidates = [
    ...buildModelCandidates(responseModel),
    ...buildModelCandidates(model),
  ];
  const uniqueCands = [...new Set(candidates)];

  // 1) Exact match
  for (const cand of uniqueCands) {
    const hit = indexed.find((x) => x.norm === cand);
    if (hit) return materializeRateForDate(hit.raw, dateKey, promptTokens);
  }
  // 2) Longest prefix match (rate.model prefixes candidate on token boundary)
  const byLenDesc = [...indexed].sort((a, b) => b.norm.length - a.norm.length);
  for (const cand of uniqueCands) {
    const hit = byLenDesc.find((x) => cand === x.norm || cand.startsWith(`${x.norm}-`));
    if (hit) return materializeRateForDate(hit.raw, dateKey, promptTokens);
  }
  // 3) Gemini family keyword fallback (require gemini- prefix or exact token boundary)
  for (const cand of uniqueCands) {
    if (!cand.startsWith('gemini-') && !/^(?:helium|hydrogen|neon|carbon|argon)(?:-|$)/.test(cand)) continue;
    for (const kw of ['helium', 'hydrogen', 'neon', 'carbon', 'argon']) {
      const tokenRe = new RegExp(`(?:^|-)${kw}(?:-|$)`);
      if (tokenRe.test(cand)) {
        const hit = byLenDesc.find((x) => tokenRe.test(x.norm));
        if (hit) return materializeRateForDate(hit.raw, dateKey, promptTokens);
      }
    }
  }
  return null;
}

export function computeInvocationCost(entry, pricingData, fxRate = null, nowMs = Date.now()) {
  const inputTokens = toNonNegInt(entry?.inputTokens);
  const outputTokens = toNonNegInt(entry?.outputTokens);
  const cacheReadTokens = toNonNegInt(entry?.cacheReadTokens);
  const cacheWriteTokens = toNonNegInt(entry?.cacheWriteTokens);
  // In agy-powertools caches, thinkingTokens is a subset of outputTokens (thinking + response = output).
  const thinkingTokens = toNonNegInt(entry?.thinkingTokens);
  const responseTokens = entry?.responseTokens != null
    ? toNonNegInt(entry.responseTokens)
    : Math.max(0, outputTokens - thinkingTokens);
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;

  const tsMs = Number(entry?.timestampMs);
  const validTsMs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : nowMs;
  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  let matchedRate = resolvePricingRate(pricingData, {
    model: entry?.model || '',
    responseModel: entry?.responseModel || '',
    timestampMs: validTsMs,
    promptTokens,
  });
  let pricingSource = matchedRate ? 'agy-powertools-pricing' : 'unpriced';
  if (!matchedRate) {
    const ssotMatched = resolvePricingRate(getSsotPricingAsRates(), {
      model: entry?.model || '',
      responseModel: entry?.responseModel || '',
      timestampMs: validTsMs,
      promptTokens,
    });
    if (ssotMatched) {
      matchedRate = ssotMatched;
      pricingSource = 'ssot-pricing-table';
    }
  }

  let usdCost = null;
  let cnyCost = null;
  if (matchedRate) {
    const rawUsd =
      (inputTokens * matchedRate.input +
        outputTokens * matchedRate.output +
        cacheReadTokens * matchedRate.cache +
        cacheWriteTokens * matchedRate.cacheWrite) /
      1_000_000;
    usdCost = toRound6(rawUsd);
    if (Number.isFinite(fxRate) && fxRate > 0) {
      cnyCost = toRound6(rawUsd * fxRate);
    }
  }

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    thinkingTokens,
    responseTokens,
    totalTokens,
    usdCost,
    cnyCost,
    pricingModel: matchedRate ? matchedRate.model : null,
    pricingMatched: Boolean(matchedRate),
    pricingSource,
    ...(matchedRate ? {} : { pricingLabelZh: '估算 · 默认费率', pricingLabelEn: 'Est. default rate' }),
  };
}

function parseFxRate(fxData) {
  if (!fxData || typeof fxData !== 'object') return { fxRate: null, fxUpdatedAt: null };
  const raw = Number(fxData.usdToCny ?? fxData.rate ?? fxData.rates?.CNY);
  const fxRate = Number.isFinite(raw) && raw > 0 ? raw : null;
  const rawTs = Number(fxData.updatedAt);
  const fxUpdatedAt = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : null;
  return { fxRate, fxUpdatedAt };
}

function sanitizeQuotaBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const rawFrac = Number(bucket.remainingFraction);
  const fraction = Number.isFinite(rawFrac) ? Math.max(0, Math.min(1, rawFrac)) : null;
  if (fraction === null) return null;
  const rawPct = Number(bucket.remainingPercent);
  const percent = Number.isFinite(rawPct) ? Number(rawPct.toFixed(1)) : Number((fraction * 100).toFixed(1));
  const rawReset = Number(bucket.resetTimeMs ?? bucket.resetAt);
  const resetTimeMs = Number.isFinite(rawReset) && rawReset > 0 ? rawReset : null;
  return { fraction, percent, resetTimeMs };
}

export function readQuotaSnapshotSummary(dataDir) {
  try {
    const raw = readJsonFile(join(dataDir, QUOTA_SNAPSHOTS_FILE));
    if (!raw || typeof raw !== 'object') return null;
    // Select latest account entry without exposing email keys or PII.
    let newest = null;
    for (const entry of Object.values(raw)) {
      if (!entry || typeof entry !== 'object') continue;
      const obs = Number(entry.observedAt) || 0;
      if (!newest || obs > (Number(newest.observedAt) || 0)) newest = entry;
    }
    if (!newest) return null;
    const out = {
      observedAt: Number(newest.observedAt) || null,
      gemini: { '5h': null, weekly: null },
      claude: { '5h': null, weekly: null },
    };
    const buckets = Array.isArray(newest.buckets)
      ? newest.buckets
      : Array.isArray(newest.groups)
        ? newest.groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : []))
        : [];
    for (const b of buckets) {
      const id = String(b?.bucketId || '').toLowerCase();
      const win = String(b?.window || '').toLowerCase();
      let pool = null;
      if (id.includes('gemini') || String(b?.groupKey || '').toLowerCase() === 'gemini') pool = 'gemini';
      else if (id.includes('3p') || id.includes('claude') || String(b?.groupKey || '').toLowerCase() === 'claude') pool = 'claude';
      if (!pool) continue;
      let winKey = null;
      if (win === '5h' || id.endsWith('-5h')) winKey = '5h';
      else if (win === 'weekly' || id.endsWith('-weekly')) winKey = 'weekly';
      if (!winKey) continue;
      const clean = sanitizeQuotaBucket(b);
      if (clean) out[pool][winKey] = clean;
    }
    return out;
  } catch {
    return null;
  }
}

function isCompletedNonEmptyEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.status && String(entry.status).toLowerCase() === 'error') return false;
  const total =
    toNonNegInt(entry.inputTokens) +
    toNonNegInt(entry.outputTokens) +
    toNonNegInt(entry.cacheReadTokens) +
    toNonNegInt(entry.cacheWriteTokens);
  return total > 0;
}

function extractEntriesFromDbCache(dbData) {
  if (!dbData || typeof dbData !== 'object' || !dbData.files || typeof dbData.files !== 'object') return [];
  const out = [];
  for (const fileEntry of Object.values(dbData.files)) {
    if (Array.isArray(fileEntry?.events)) {
      for (const ev of fileEntry.events) {
        if (ev && typeof ev === 'object') out.push(ev);
      }
    }
  }
  return out;
}

function createEmptySummary(extra = {}) {
  return {
    ...extra,
    runCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    usdCost: 0,
    cnyCost: null,
    unpricedRuns: 0,
  };
}

function accumulateSummary(target, costInfo) {
  target.runCount += 1;
  target.inputTokens += costInfo.inputTokens;
  target.outputTokens += costInfo.outputTokens;
  target.cacheReadTokens += costInfo.cacheReadTokens;
  target.cacheWriteTokens += costInfo.cacheWriteTokens;
  target.thinkingTokens += costInfo.thinkingTokens;
  target.totalTokens += costInfo.totalTokens;
  if (costInfo.usdCost != null) {
    target.usdCost += costInfo.usdCost;
  } else {
    target.unpricedRuns += 1;
  }
  if (costInfo.cnyCost != null) {
    target.cnyCost = (target.cnyCost ?? 0) + costInfo.cnyCost;
  }
}

function finalizeSummary(target) {
  target.usdCost = toRound6(target.usdCost);
  if (target.cnyCost != null) target.cnyCost = toRound6(target.cnyCost);
  return target;
}

function makeUnavailableSnapshot(error, nowMs) {
  return {
    available: false,
    source: 'agy-powertools',
    error: String(error || 'agy-powertools usage data unavailable'),
    fxRate: null,
    fxUpdatedAt: null,
    pricingStatus: null,
    pricingCheckedAt: null,
    lastRun: null,
    todaySummary: null,
    conversationSummary: null,
    quota: null,
    updatedAt: nowMs,
  };
}

export function createPowertoolsUsageReader({
  dataDir = getDefaultAgyPowertoolsDataDir(),
  minReloadIntervalMs = DEFAULT_MIN_RELOAD_INTERVAL_MS,
  now = () => Date.now(),
} = {}) {
  const safeInterval = Math.max(0, Number(minReloadIntervalMs) || 0);
  let cachedSnapshot = null;
  let cachedStamp = '';
  let lastAttemptMs = -Infinity;

  function buildSnapshot(nowMs) {
    if (!dataDir || !existsSync(dataDir)) {
      return makeUnavailableSnapshot('agy-powertools data directory not found', nowMs);
    }

    const usagePath = join(dataDir, USAGE_HISTORY_FILE);
    const dbPath = join(dataDir, DB_EVENTS_FILE);
    const pricingPath = join(dataDir, PRICING_FILE);
    const fxPath = join(dataDir, FX_RATE_FILE);

    let pricingData = null;
    try {
      pricingData = readJsonFile(pricingPath);
    } catch {}
    let fxData = null;
    try {
      fxData = readJsonFile(fxPath);
    } catch {}
    const { fxRate, fxUpdatedAt } = parseFxRate(fxData);
    const quota = readQuotaSnapshotSummary(dataDir);

    let entries = null;
    let sourceFile = USAGE_HISTORY_FILE;
    try {
      const parsed = readJsonFile(usagePath);
      if (Array.isArray(parsed)) entries = parsed;
    } catch {
      entries = null;
    }
    if (!entries || !entries.length) {
      try {
        const dbParsed = readJsonFile(dbPath);
        const extracted = extractEntriesFromDbCache(dbParsed);
        if (extracted.length) {
          entries = extracted;
          sourceFile = DB_EVENTS_FILE;
        }
      } catch {
        entries = null;
      }
    }

    if (!entries || !entries.length) {
      const snap = makeUnavailableSnapshot('usage history cache missing, empty, or unreadable', nowMs);
      snap.fxRate = fxRate;
      snap.fxUpdatedAt = fxUpdatedAt;
      snap.pricingStatus = pricingData?.status || null;
      snap.pricingCheckedAt = pricingData?.checkedAt || null;
      snap.quota = quota;
      return snap;
    }

    let latestEntry = null;
    let latestTs = -Infinity;
    for (const entry of entries) {
      if (!isCompletedNonEmptyEntry(entry)) continue;
      const ts = Number(entry.timestampMs);
      const safeTs = Number.isFinite(ts) ? ts : 0;
      if (!latestEntry || safeTs > latestTs) {
        latestEntry = entry;
        latestTs = safeTs;
      }
    }

    if (!latestEntry) {
      const snap = makeUnavailableSnapshot('no completed invocations with tokens found', nowMs);
      snap.fxRate = fxRate;
      snap.fxUpdatedAt = fxUpdatedAt;
      snap.pricingStatus = pricingData?.status || null;
      snap.pricingCheckedAt = pricingData?.checkedAt || null;
      snap.quota = quota;
      return snap;
    }

    const lastCost = computeInvocationCost(latestEntry, pricingData, fxRate, nowMs);
    const lastTsMs = Number.isFinite(Number(latestEntry.timestampMs)) && Number(latestEntry.timestampMs) > 0
      ? Number(latestEntry.timestampMs)
      : nowMs;
    const targetConvId = String(latestEntry.conversationId || '').trim();
    const todayKey = getLocalDateKey(nowMs);
    const todaySummary = createEmptySummary({ date: todayKey });
    const conversationSummary = targetConvId ? createEmptySummary({ conversationId: targetConvId }) : null;

    for (const entry of entries) {
      if (!isCompletedNonEmptyEntry(entry)) continue;
      const ts = Number(entry.timestampMs);
      const isToday = Number.isFinite(ts) && ts > 0 && getLocalDateKey(ts) === todayKey;
      const inConv = Boolean(targetConvId && String(entry.conversationId || '').trim() === targetConvId);
      if (!isToday && !inConv) continue;
      const costInfo = computeInvocationCost(entry, pricingData, fxRate, nowMs);
      if (isToday) accumulateSummary(todaySummary, costInfo);
      if (inConv && conversationSummary) accumulateSummary(conversationSummary, costInfo);
    }

    return {
      available: true,
      source: 'agy-powertools',
      sourceFile,
      error: null,
      fxRate,
      fxUpdatedAt,
      pricingStatus: pricingData?.status || null,
      pricingCheckedAt: pricingData?.checkedAt || null,
      lastRun: {
        id: String(latestEntry.id || `${targetConvId}:${latestEntry.stepIndex ?? lastTsMs}`),
        conversationId: targetConvId || null,
        stepIndex: Number.isFinite(Number(latestEntry.stepIndex)) ? Number(latestEntry.stepIndex) : null,
        model: String(latestEntry.model || latestEntry.responseModel || 'unknown'),
        responseModel: String(latestEntry.responseModel || ''),
        pricingModel: lastCost.pricingModel,
        pricingMatched: lastCost.pricingMatched,
        pricingSource: lastCost.pricingSource,
        timestamp: new Date(lastTsMs).toISOString(),
        timestampMs: lastTsMs,
        inputTokens: lastCost.inputTokens,
        outputTokens: lastCost.outputTokens,
        cacheReadTokens: lastCost.cacheReadTokens,
        cacheWriteTokens: lastCost.cacheWriteTokens,
        thinkingTokens: lastCost.thinkingTokens,
        responseTokens: lastCost.responseTokens,
        totalTokens: lastCost.totalTokens,
        usdCost: lastCost.usdCost,
        cnyCost: lastCost.cnyCost,
        fxRate,
        durationMs: Number.isFinite(Number(latestEntry.durationMs)) ? Math.round(Number(latestEntry.durationMs)) : null,
        ttftMs: Number.isFinite(Number(latestEntry.ttftMs)) ? Math.round(Number(latestEntry.ttftMs)) : null,
        tps: Number.isFinite(Number(latestEntry.tps)) ? Number(latestEntry.tps) : null,
        cacheHitPercent: Number.isFinite(Number(latestEntry.cacheHitPercent)) ? Number(latestEntry.cacheHitPercent) : null,
        status: String(latestEntry.status || 'success'),
        source: String(latestEntry.source || 'agy-powertools'),
      },
      todaySummary: finalizeSummary(todaySummary),
      conversationSummary: conversationSummary ? finalizeSummary(conversationSummary) : null,
      quota,
      updatedAt: nowMs,
    };
  }

  function computeStamp() {
    if (!dataDir) return 'no-dir';
    const usageStamp = statKeyOf(join(dataDir, USAGE_HISTORY_FILE));
    const dbStamp = usageStamp === 'missing' ? statKeyOf(join(dataDir, DB_EVENTS_FILE)) : 'skipped';
    return [
      usageStamp,
      dbStamp,
      statKeyOf(join(dataDir, PRICING_FILE)),
      statKeyOf(join(dataDir, FX_RATE_FILE)),
      statKeyOf(join(dataDir, QUOTA_SNAPSHOTS_FILE)),
    ].join('|');
  }

  function getSnapshot({ force = false } = {}) {
    const nowMs = now();
    if (!force && cachedSnapshot && nowMs - lastAttemptMs < safeInterval) {
      return cachedSnapshot;
    }
    const stamp = computeStamp();
    if (!force && cachedSnapshot && stamp === cachedStamp) {
      lastAttemptMs = nowMs;
      return cachedSnapshot;
    }
    lastAttemptMs = nowMs;
    cachedStamp = stamp;
    try {
      cachedSnapshot = buildSnapshot(nowMs);
    } catch (err) {
      cachedSnapshot = makeUnavailableSnapshot(err?.message || String(err), nowMs);
    }
    return cachedSnapshot;
  }

  function getLastRunSignature() {
    const snap = getSnapshot();
    const lr = snap?.lastRun;
    if (!lr) return `none:${snap?.available ? 'ok' : 'na'}`;
    return `${lr.id}|${lr.timestampMs}|${lr.totalTokens}|${lr.usdCost ?? 'na'}|${lr.cnyCost ?? 'na'}`;
  }

  return {
    getSnapshot,
    getLastRunSignature,
  };
}

export function loadPowertoolsUsageSnapshot(options = {}) {
  return createPowertoolsUsageReader({ ...options, minReloadIntervalMs: 0 }).getSnapshot({ force: true });
}
