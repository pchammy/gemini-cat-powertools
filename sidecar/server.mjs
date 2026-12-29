import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanupStaleTempFiles, flushCoalescedJsonWrites, readSecretJsonSync, writeJsonAtomicSync, writeJsonCoalesced, writeSecretJsonAtomicSync } from './atomicFs.mjs';
import { createKeyMonitor } from './keyMonitor.mjs';
import { startNativeOverlayHost } from './nativeOverlayHost.mjs';
import { isOwnerMachine as checkIsOwnerMachine } from './ownerMachine.mjs';
import { createPowertoolsUsageReader } from './powertoolsUsage.mjs';
import {
  DEFAULT_OWNER_STYLE_CONFIG,
  clearOwnerStyle,
  ensurePersonaMarkdownFile,
  getOwnerStylePayload,
  getPersonaMarkdownSignature,
  isAllowedEndpointUrl,
  maybeAutoDistillOwnerStyle,
  runAiDistill,
  scanBrainForOwnerStyle,
  updateOwnerStyleConfig,
} from './ownerStyle.mjs';
import {
  acquireDaemonLock,
  getDefaultQuotaSamplesPath,
  getDefaultWatcherStatePath,
  getQuotaSourceStatus,
  parseQuotaPools,
  pollQuotaStateShared,
  readQuotaSamples,
} from './quotaWatcher.mjs';
import {
  DEFAULT_PRICING_PRESET,
  PRICING_PRESETS,
  appendTaskEvent,
  calculateCostUsd,
  clearIncompleteTasks,
  deriveAgentState,
  deriveAgentStateAsync,
  filterIncompleteTasksForConversation,
  inspectActiveWorkflowState,
  inspectActiveWorkflowStateAsync,
  matchPricingForModel,
  readIncompleteTasks,
  readTaskEvents,
  resolveIncompleteTask,
  resolvePluginDataDir,
} from './telemetry.mjs';
import { loadTypingStats, mergeTypingDelta, resetTypingStats, updateTypingStatsAtomic } from './typingStats.mjs';
import {
  deleteRoadmapItem,
  exportRoadmapMarkdown,
  getRoadmapDigest,
  listRoadmaps,
  registerRoadmapRoot,
  setRoadmapItemStatus,
  upsertRoadmapItem,
} from './featureRoadmap.mjs';

export { PRICING_PRESETS, calculateCostUsd };

const __dirname = dirname(fileURLToPath(import.meta.url));

function resolveDefaultMediaDir() {
  const candidates = [
    resolve(__dirname, '..', 'media'),
    resolve(__dirname, '..', '..', 'media'),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, 'panel.html'))) {
      return dir;
    }
  }
  return candidates[0];
}

function loadPreloadJs(env = process.env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR &&
      join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ].filter(Boolean);
  for (const file of candidates) {
    if (existsSync(file)) {
      try {
        return readFileSync(file, 'utf8');
      } catch {}
    }
  }
  return '// sidecar_sdk preload not found\n';
}

function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let byteLen = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      byteLen += buf.length;
      if (byteLen > maxBytes) {
        settled = true;
        const err = new Error('Body too large');
        err.statusCode = 413;
        rejectBody(err);
        req.resume();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolveBody({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body must be an object');
          err.statusCode = 400;
          rejectBody(err);
          return;
        }
        resolveBody(parsed);
      } catch {
        const err = new Error('Invalid JSON');
        err.statusCode = 400;
        rejectBody(err);
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        rejectBody(err);
      }
    });
  });
}

function validateTypingDeltaPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Invalid typing delta payload'), { statusCode: 400 });
  }
  const delta = raw.delta && typeof raw.delta === 'object' && !Array.isArray(raw.delta) ? raw.delta : raw;
  if (delta.chars !== undefined && (!delta.chars || typeof delta.chars !== 'object' || Array.isArray(delta.chars))) {
    throw Object.assign(new Error('delta.chars must be an object'), { statusCode: 400 });
  }
  if (delta.keys !== undefined && (!delta.keys || typeof delta.keys !== 'object' || Array.isArray(delta.keys))) {
    throw Object.assign(new Error('delta.keys must be an object'), { statusCode: 400 });
  }
  if (delta.keyCount !== undefined && !Number.isFinite(Number(delta.keyCount))) {
    throw Object.assign(new Error('delta.keyCount must be a finite number'), { statusCode: 400 });
  }
  return delta;
}

function validateTaskCompletePayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Object.assign(new Error('Invalid task payload'), { statusCode: 400 });
  }
  for (const field of ['inputTokens', 'cacheReadTokens', 'outputTokens', 'durationMs']) {
    if (raw[field] !== undefined && !Number.isFinite(Number(raw[field]))) {
      throw Object.assign(new Error(`${field} must be a finite number`), { statusCode: 400 });
    }
  }
  if (raw.taskTitle !== undefined && typeof raw.taskTitle !== 'string') {
    throw Object.assign(new Error('taskTitle must be a string'), { statusCode: 400 });
  }
  return raw;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function startSidecarServer({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0),
  token = process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '',
  mediaDir = resolveDefaultMediaDir(),
  dataDir,
  brainDir,
  workspaceRoots = [],
  quotaSamplesPath,
  agyPowertoolsDataDir,
  enableGlobalKeyMonitor = false,
  enableTaskWatcher = false,
  enableOwnerStyleWatcher = false,
  enableNativeOverlay = false,
  isOwnerMachine: ownerMachineOverride,
} = {}) {
  const ownerMachineVerified =
    typeof ownerMachineOverride === 'boolean'
      ? ownerMachineOverride
      : typeof ownerMachineOverride === 'function'
        ? Boolean(ownerMachineOverride())
        : checkIsOwnerMachine();
  const cleanToken =
    (typeof token === 'string' ? token.trim() : '') || randomBytes(24).toString('hex');
  const preloadJs = loadPreloadJs();
  const resolvedDataDir = resolvePluginDataDir(dataDir);
  cleanupStaleTempFiles(resolvedDataDir);
  const authDiscoveryPath = join(resolvedDataDir, 'sidecar-auth.json');
  const resolvedSamplesPath = quotaSamplesPath || getDefaultQuotaSamplesPath();
  let ownerStyleScanIntervalMs = DEFAULT_OWNER_STYLE_CONFIG.scanIntervalMs;
  let ownerStyleMaxTraces = DEFAULT_OWNER_STYLE_CONFIG.maxTraces;
  let ownerStyleAutoMinTraces = DEFAULT_OWNER_STYLE_CONFIG.autoDistillMinNewTraces;
  let ownerStyleAutoCooldownMs = DEFAULT_OWNER_STYLE_CONFIG.autoDistillCooldownMs;
  try {
    const sharedRulesPath = join(mediaDir, 'sharedRules.json');
    if (existsSync(sharedRulesPath)) {
      const rules = JSON.parse(readFileSync(sharedRulesPath, 'utf8'));
      const osRules = rules?.ownerStyle;
      if (Number.isFinite(Number(osRules?.scanIntervalMs)) && Number(osRules.scanIntervalMs) >= 1000) {
        ownerStyleScanIntervalMs = Math.round(Number(osRules.scanIntervalMs));
      }
      if (Number.isFinite(Number(osRules?.maxTraces)) && Number(osRules.maxTraces) >= 20) {
        ownerStyleMaxTraces = Math.round(Number(osRules.maxTraces));
      }
      if (Number.isFinite(Number(osRules?.autoDistillMinNewTraces)) && Number(osRules.autoDistillMinNewTraces) >= 1) {
        ownerStyleAutoMinTraces = Math.round(Number(osRules.autoDistillMinNewTraces));
      }
      if (Number.isFinite(Number(osRules?.autoDistillCooldownMs)) && Number(osRules.autoDistillCooldownMs) >= 0) {
        ownerStyleAutoCooldownMs = Math.round(Number(osRules.autoDistillCooldownMs));
      }
    }
  } catch {}
  const getOwnerStyleSnapshot = () =>
    getOwnerStylePayload(resolvedDataDir, Date.now(), { maxTraces: ownerStyleMaxTraces });
  const roadmapOpts = { extraRoots: Array.isArray(workspaceRoots) ? workspaceRoots : [] };
  const getRoadmapSnapshot = () => listRoadmaps(resolvedDataDir, roadmapOpts);
  let lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
  const sseClients = new Set();
  const staticFileCache = new Map();
  const MAX_STATIC_CACHE_ENTRIES = 64;
  const MAX_STATIC_CACHE_BYTES = 1024 * 1024;
  function readCachedStatic(filePath, st = null) {
    try {
      const targetStat = st || statSync(filePath);
      if (!targetStat.isFile() || targetStat.size > MAX_STATIC_CACHE_BYTES) return null;
      const cached = staticFileCache.get(filePath);
      if (cached && cached.mtimeMs === targetStat.mtimeMs && cached.size === targetStat.size) {
        return cached;
      }
      const buf = readFileSync(filePath);
      const entry = { mtimeMs: targetStat.mtimeMs, size: targetStat.size, buf };
      if (staticFileCache.size >= MAX_STATIC_CACHE_ENTRIES) {
        const oldestKey = staticFileCache.keys().next().value;
        if (oldestKey !== undefined) staticFileCache.delete(oldestKey);
      }
      staticFileCache.set(filePath, entry);
      return entry;
    } catch {
      return null;
    }
  }
  let boundPort = 0;
  let lastAgentState = {
    state: 'idle',
    conversationId: null,
    toolName: null,
    detail: '',
    workflowState: 'idle',
    updatedAtMs: null,
  };
  let latestQuotaPools = parseQuotaPools(readQuotaSamples(resolvedSamplesPath));
  let lastQuotaPools = latestQuotaPools;
  const powertoolsUsage = createPowertoolsUsageReader({ dataDir: agyPowertoolsDataDir });
  let lastPowertoolsUsageSig = powertoolsUsage.getLastRunSignature();
  const agentStateFilePath = join(resolvedDataDir, 'agent-state.json');
  const jumpRequestFilePath = join(resolvedDataDir, 'jump-request.json');
  let lastJumpReqSeq = '';

  const logSidecar = (scope, err) => {
    if (process.env.GCP_DEBUG === '1') {
      console.debug(`[gemini-cat:sidecar:${scope}]`, err?.message || err);
    }
  };

  const overlayHost = enableNativeOverlay
    ? startNativeOverlayHost({
        mediaDir,
        dataDir: resolvedDataDir,
        workspaceRoots,
        autoStart: false,
        isOwnerMachine: ownerMachineVerified,
        onIncompleteTasksChanged: (items) =>
          broadcastSse('incomplete-tasks', { items }, { skipOverlayHost: true }),
        onRoadmapChanged: (payload) => {
          lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
          broadcastSse('roadmap-update', payload, { skipOverlayHost: true });
        },
        getApiConfig: () => ({
          sidecarPort: boundPort || undefined,
          apiBase: boundPort ? `http://127.0.0.1:${boundPort}` : '',
          apiToken: cleanToken,
        }),
        getAgentState: () => lastAgentState,
        getQuotaSnapshot: () => ({ pools: lastQuotaPools, updatedAt: Date.now() }),
        getLastRunUsage: () => powertoolsUsage.getSnapshot(),
        getOwnerStyle: getOwnerStyleSnapshot,
        getRoadmaps: getRoadmapSnapshot,
      })
    : null;

  function evictSseClient(res) {
    sseClients.delete(res);
    try {
      if (res && !res.destroyed) res.destroy();
    } catch {}
  }

  function sendSse(res, eventName, payload) {
    if (!res || res.destroyed || res.writableEnded) {
      evictSseClient(res);
      return;
    }
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      evictSseClient(res);
    }
  }

  function broadcastSse(eventName, payload, opts = {}) {
    for (const client of sseClients) {
      sendSse(client, eventName, payload);
    }
    if (overlayHost && !opts.skipOverlayHost) {
      if (eventName === 'key-state') {
        overlayHost.broadcast({ type: 'key-state', ...payload });
      } else if (eventName === 'task-complete' && payload?.event) {
        overlayHost.broadcast({ type: 'task-complete', event: payload.event });
      } else if (eventName === 'incomplete-tasks') {
        overlayHost.broadcast({
          type: 'incomplete-tasks',
          items: Array.isArray(payload?.items) ? payload.items : [],
        });
      } else if (eventName === 'workflow-state') {
        overlayHost.broadcast({ type: 'workflow-state', ...payload });
      } else if (eventName === 'agent-state') {
        overlayHost.broadcast({ type: 'agent-state', agentState: payload });
      } else if (eventName === 'quota-update') {
        overlayHost.broadcast({ type: 'quota-update', ...payload });
      } else if (eventName === 'quota-alert') {
        overlayHost.broadcast({ type: 'quota-alert', ...payload });
      } else if (eventName === 'powertools_usage') {
        overlayHost.broadcast({ type: 'powertools_usage', data: payload?.data ?? payload });
      } else if (eventName === 'owner-style') {
        overlayHost.broadcast({ type: 'owner-style', ...payload });
      } else if (eventName === 'roadmap-update') {
        overlayHost.broadcast({ type: 'roadmap-update', ...payload });
      } else if (eventName === 'debug_transition') {
        overlayHost.broadcast({ type: 'debug_transition', ...payload });
      } else if (eventName === 'debug_reset') {
        overlayHost.broadcast({ type: 'debug_reset', ...payload });
      }
    }
  }

  const keyMonitor = createKeyMonitor({
    enabled: Boolean(enableGlobalKeyMonitor),
    onChange: (payload) => {
      broadcastSse('key-state', payload);
    },
    onStatus: (status) => {
      broadcastSse('keymonitor-status', status);
    },
  });
  if (enableGlobalKeyMonitor) {
    keyMonitor.start();
  }

  const initialTasks = readTaskEvents(resolvedDataDir);
  let seenEventId = initialTasks.lastEvent ? initialTasks.lastEvent.eventId : null;
  const taskEventsFilePath = join(resolvedDataDir, 'task-events.json');
  let lastTaskStatKey = '';
  try {
    if (existsSync(taskEventsFilePath)) {
      const st = statSync(taskEventsFilePath);
      lastTaskStatKey = `${st.mtimeMs}:${st.size}`;
    }
  } catch {}

  let taskWatcherTimer = null;
  if (enableTaskWatcher) {
    taskWatcherTimer = setInterval(() => {
      try {
        if (!existsSync(taskEventsFilePath)) return;
        const st = statSync(taskEventsFilePath);
        const statKey = `${st.mtimeMs}:${st.size}`;
        if (statKey === lastTaskStatKey) return;
        lastTaskStatKey = statKey;
      } catch {
        return;
      }
      const { lastEvent } = readTaskEvents(resolvedDataDir);
      if (lastEvent && lastEvent.eventId && lastEvent.eventId !== seenEventId) {
        seenEventId = lastEvent.eventId;
        const incompleteTasks = Array.isArray(lastEvent.incompleteTasks)
          ? filterIncompleteTasksForConversation(lastEvent.incompleteTasks, lastEvent.conversationId || '')
          : filterIncompleteTasksForConversation(
              readIncompleteTasks(resolvedDataDir).items,
              lastEvent.conversationId || '',
            );
        broadcastSse('task-complete', { event: { ...lastEvent, incompleteTasks } });
      }
    }, 1200);
    taskWatcherTimer.unref?.();
  }

  const keepaliveTimer = setInterval(() => {
    for (const client of [...sseClients]) {
      if (!client || client.destroyed || client.writableEnded) {
        evictSseClient(client);
        continue;
      }
      try {
        client.write(': ping\n\n');
      } catch {
        evictSseClient(client);
      }
    }
  }, 20000);
  keepaliveTimer.unref?.();

  let lastWorkflowState = 'idle';
  let lastWorkflowSnapshot = {
    state: 'idle',
    tool: null,
    consecutiveErrors: 0,
    updatedAtMs: null,
    conversationId: null,
  };
  let lastAgentStateDigest = '';
  let workflowPollInFlight = false;
  let workflowPollTimer = null;
  let serverClosed = false;
  let idleWorkflowPolls = 0;

  const scheduleWorkflowPoll = (delayMs) => {
    if (serverClosed) return;
    if (workflowPollTimer) clearTimeout(workflowPollTimer);
    workflowPollTimer = setTimeout(() => {
      workflowPollTimer = null;
      void runWorkflowPoll();
    }, delayMs);
    workflowPollTimer.unref?.();
  };

  async function runWorkflowPoll() {
    if (serverClosed || workflowPollInFlight) return;
    workflowPollInFlight = true;
    let nextDelayMs = 2500;
    try {
      // Process cross-process click-to-jump requests written by the PyQt6 desktop pet.
      try {
        if (overlayHost && existsSync(jumpRequestFilePath)) {
          const jr = JSON.parse(readFileSync(jumpRequestFilePath, 'utf8'));
          const reqKey = String(jr?.reqId || jr?.requestedAtMs || '');
          if (reqKey && reqKey !== lastJumpReqSeq) {
            lastJumpReqSeq = reqKey;
            void overlayHost.focusConversation?.(jr?.conversationId || '');
          }
        }
      } catch (err) {
        logSidecar('jumpRequest', err);
      }
      const wf = await inspectActiveWorkflowStateAsync(brainDir);
      lastWorkflowSnapshot = wf;
      if (wf.state !== lastWorkflowState) {
        lastWorkflowState = wf.state;
        broadcastSse('workflow-state', {
          state: wf.state,
          workflowState: wf.state,
          tool: wf.tool,
          consecutiveErrors: wf.consecutiveErrors,
          updatedAtMs: wf.updatedAtMs,
        });
      }
      const taskData = readTaskEvents(resolvedDataDir);
      const nextAgent = await deriveAgentStateAsync(brainDir, taskData, { workflowState: wf });
      const digest = `${nextAgent.state}|${nextAgent.conversationId || ''}|${nextAgent.toolName || ''}|${nextAgent.detail || ''}`;
      if (digest !== lastAgentStateDigest) {
        lastAgentStateDigest = digest;
        lastAgentState = nextAgent;
        try {
          writeJsonCoalesced(agentStateFilePath, nextAgent, { minIntervalMs: 300 });
        } catch (err) {
          logSidecar('writeAgentState', err);
        }
        broadcastSse('agent-state', nextAgent);
      }
      if (nextAgent.state === 'idle' && wf.state === 'idle') {
        idleWorkflowPolls = Math.min(20, idleWorkflowPolls + 1);
        nextDelayMs = idleWorkflowPolls >= 6 ? 8000 : 4000;
      } else {
        idleWorkflowPolls = 0;
        nextDelayMs = 2500;
      }
    } catch (err) {
      logSidecar('workflowPoll', err);
      nextDelayMs = 5000;
    } finally {
      workflowPollInFlight = false;
      scheduleWorkflowPoll(nextDelayMs);
    }
  }
  scheduleWorkflowPoll(2500);

  const sharedQuotaStatePath = getDefaultWatcherStatePath(resolvedDataDir);
  try {
    const bootPoll = pollQuotaStateShared({
      samplesPath: resolvedSamplesPath,
      statePath: sharedQuotaStatePath,
      nowMs: Date.now(),
    });
    latestQuotaPools = bootPoll.pools;
    lastQuotaPools = bootPoll.pools;
  } catch (err) {
    logSidecar('bootQuotaPoll', err);
  }
  const quotaWatcherTimer = setInterval(() => {
    try {
      const { pools, alerts, changed } = pollQuotaStateShared({
        samplesPath: resolvedSamplesPath,
        statePath: sharedQuotaStatePath,
        nowMs: Date.now(),
      });
      latestQuotaPools = pools;
      lastQuotaPools = pools;
      if (changed) {
        broadcastSse('quota-update', { pools, updatedAt: Date.now() });
      }
      for (const alert of alerts) {
        broadcastSse('quota-alert', alert);
      }
    } catch (err) {
      logSidecar('quotaPoll', err);
    }
  }, 30000);
  quotaWatcherTimer.unref?.();

  const powertoolsUsageTimer = setInterval(() => {
    try {
      const nextSig = powertoolsUsage.getLastRunSignature();
      if (nextSig !== lastPowertoolsUsageSig) {
        lastPowertoolsUsageSig = nextSig;
        const snapshot = powertoolsUsage.getSnapshot();
        broadcastSse('powertools_usage', { type: 'powertools_usage', data: snapshot });
      }
    } catch (err) {
      logSidecar('powertoolsUsagePoll', err);
    }
  }, 5000);
  powertoolsUsageTimer.unref?.();

  const roadmapWatcherTimer = setInterval(() => {
    try {
      const nextDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
      if (nextDigest !== lastRoadmapDigest) {
        lastRoadmapDigest = nextDigest;
        broadcastSse('roadmap-update', getRoadmapSnapshot());
      }
    } catch (err) {
      logSidecar('roadmapWatcher', err);
    }
  }, 2500);
  roadmapWatcherTimer.unref?.();

  let ownerStyleWatcherTimer = null;
  let personaHotReloadTimer = null;
  let autoDistillInFlight = false;
  let lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
  const checkPersonaHotReload = () => {
    try {
      const nextSig = getPersonaMarkdownSignature(resolvedDataDir);
      if (nextSig !== lastPersonaSig) {
        lastPersonaSig = nextSig;
        broadcastSse('owner-style', getOwnerStyleSnapshot());
        return true;
      }
    } catch (err) {
      logSidecar('personaHotReload', err);
    }
    return false;
  };
  const runOwnerStyleScan = () => {
    try {
      const res = scanBrainForOwnerStyle({
        dataDir: resolvedDataDir,
        brainDir,
        maxTraces: ownerStyleMaxTraces,
      });
      if (res.changed) {
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', res.payload);
      }
      if (
        !autoDistillInFlight &&
        res.payload?.config?.enabled &&
        res.payload?.config?.aiDistillEnabled &&
        res.payload?.config?.autoDistillEnabled
      ) {
        autoDistillInFlight = true;
        void maybeAutoDistillOwnerStyle({
          dataDir: resolvedDataDir,
          minNewTraces: ownerStyleAutoMinTraces,
          cooldownMs: ownerStyleAutoCooldownMs,
        })
          .then((autoRes) => {
            if (autoRes?.triggered && autoRes.result?.ok) {
              lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
              broadcastSse('owner-style', autoRes.result);
            }
          })
          .catch((err) => logSidecar('autoDistill', err))
          .finally(() => { autoDistillInFlight = false; });
      }
      return res;
    } catch (err) {
      logSidecar('ownerStyleScan', err);
      return null;
    }
  };
  if (enableOwnerStyleWatcher) {
    runOwnerStyleScan();
    ownerStyleWatcherTimer = setInterval(runOwnerStyleScan, ownerStyleScanIntervalMs);
    ownerStyleWatcherTimer.unref?.();
    personaHotReloadTimer = setInterval(checkPersonaHotReload, 3500);
    personaHotReloadTimer.unref?.();
  }

  function isAuthorized(req) {
    const rawHeader = req.headers['x-sidecar-token'];
    const bearer = String(req.headers.authorization || '');
    const bearerToken = /^Bearer\s+(.+)$/i.test(bearer) ? bearer.replace(/^Bearer\s+/i, '').trim() : '';
    const provided = String(
      (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || bearerToken || '',
    );
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(cleanToken, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  function isAllowedHostHeader(req) {
    // S12: Strict Host header validation blocks DNS rebinding on ALL routes.
    const rawHost = String(req?.headers?.host || '').trim().toLowerCase();
    if (!rawHost || !boundPort) return false;
    return (
      rawHost === `127.0.0.1:${boundPort}` ||
      rawHost === `localhost:${boundPort}` ||
      rawHost === `[::1]:${boundPort}`
    );
  }

  function isLockTimeoutError(err) {
    return err?.code === 'ELOCKTIMEOUT' || /Timed out acquiring file lock/i.test(String(err?.message || ''));
  }

  function getLocalCorsHeaders(req) {
    const origin = String(req?.headers?.origin || '').trim();
    if (!origin) return {};
    try {
      const u = new URL(origin);
      const isLoopback = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
      if (!isLoopback || (u.protocol !== 'http:' && u.protocol !== 'https:')) return {};
      const reqPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
      const isOwnOrigin = Boolean(boundPort && reqPort === boundPort);
      const hubOrigins = overlayHost?.getAllowedOrigins?.() || [];
      if (!isOwnOrigin && !hubOrigins.includes(u.origin)) {
        return {};
      }
    } catch {
      return {};
    }
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Sidecar-Token',
      Vary: 'Origin',
    };
  }

  function sendJson(res, status, payload, req) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      ...getLocalCorsHeaders(req),
    });
    res.end(JSON.stringify(payload));
  }

  function sendBodyError(res, err, req) {
    if (res.headersSent) {
      try { res.end(); } catch {}
      return;
    }
    if (isLockTimeoutError(err)) {
      sendJson(res, 503, { ok: false, error: 'lock_timeout', message: err?.message || 'Resource temporarily locked, please retry.' }, req);
      return;
    }
    const code = Number(err?.statusCode) || 400;
    sendJson(res, code, { ok: false, error: err?.message || 'Bad request' }, req);
  }

  function createCompletedTaskEvent(raw) {
    const inTok = Math.max(0, Math.round(Number(raw.inputTokens) || 0));
    const cacheTok = Math.max(0, Math.round(Number(raw.cacheReadTokens) || 0));
    const outTok = Math.max(0, Math.round(Number(raw.outputTokens) || 0));
    const durationMs = Math.max(100, Math.round(Number(raw.durationMs) || 1200));
    const usedPricing = raw.modelName
      ? matchPricingForModel(raw.modelName, DEFAULT_PRICING_PRESET)
      : { ...DEFAULT_PRICING_PRESET, isFallback: true };
    const costs = calculateCostUsd(inTok, outTok, usedPricing, cacheTok);
    const incompleteTasks = Array.isArray(raw.incompleteTasks)
      ? raw.incompleteTasks
      : readIncompleteTasks(resolvedDataDir).items;
    const persisted = appendTaskEvent(resolvedDataDir, {
      source: raw.source || 'api',
      taskTitle: String(raw.taskTitle || '对话任务完成').slice(0, 60),
      modelName: String(raw.modelName || usedPricing.modelName),
      rawModelName: String(raw.rawModelName || raw.modelName || ''),
      pricingId: usedPricing.id,
      pricingModelName: usedPricing.modelName,
      pricingSource: usedPricing.isFallback ? 'fallback_default' : 'preset',
      pricingEstimated: true,
      inputTokens: inTok,
      cacheReadTokens: cacheTok,
      outputTokens: outTok,
      totalTokens: inTok + cacheTok + outTok,
      durationMs,
      inputCostUsd: costs.inputCostUsd,
      cacheReadCostUsd: costs.cacheReadCostUsd,
      outputCostUsd: costs.outputCostUsd,
      totalCostUsd: costs.totalCostUsd,
      incompleteTasks,
      completedAtMs: Date.now(),
    });
    seenEventId = persisted.eventId;
    return persisted;
  }

  const server = createServer(async (req, res) => {
    try {
      if (!isAllowedHostHeader(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'forbidden_host' }));
        return;
      }
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'OPTIONS' && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/media/'))) {
        res.writeHead(204, getLocalCorsHeaders(req));
        res.end();
        return;
      }

    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(preloadJs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/assets/icon-128.png') {
      const iconCandidates = [
        resolve(mediaDir, '..', 'assets', 'icon-128.png'),
        resolve(__dirname, '..', 'assets', 'icon-128.png'),
      ];
      const iconPath = iconCandidates.find((p) => existsSync(p));
      if (!iconPath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const cachedIcon = readCachedStatic(iconPath);
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300' });
      res.end(cachedIcon ? cachedIcon.buf : readFileSync(iconPath));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const panelPath = join(mediaDir, 'panel.html');
      const cachedPanel = readCachedStatic(panelPath);
      const rawPanel = cachedPanel ? cachedPanel.buf.toString('utf8') : readFileSync(panelPath, 'utf8');
      const nonce = randomBytes(16).toString('base64');
      const metaCsp = [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "connect-src 'self' http://127.0.0.1:*",
        "object-src 'none'",
        "base-uri 'self'",
      ].join('; ');
      const headerCsp = `${metaCsp}; frame-ancestors 'none'`;
      const html = rawPanel
        .replace('<!-- CSP_META -->', `<meta http-equiv="Content-Security-Policy" content="${metaCsp}">`)
        .replace(
          '<!-- SIDECAR_BOOT -->',
          '<script src="/preload.js"></script>\n  <script>window.__SIDECAR_MODE__ = true;</script>',
        )
        .replace('./gemini-cat-avatar.png', '/media/gemini-cat-avatar.png')
        .replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': headerCsp,
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(html);
      return;
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/media/')) {
      const relPath = url.pathname.slice('/media/'.length);
      if (!/^[a-zA-Z0-9._/-]+$/.test(relPath) || relPath.includes('..') || relPath.startsWith('/')) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const mediaRoot = resolve(mediaDir);
      const target = resolve(mediaRoot, relPath);
      if (!(target === mediaRoot || target.startsWith(mediaRoot + '\\') || target.startsWith(mediaRoot + '/')) || !existsSync(target)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      let realRoot;
      let realTarget;
      let targetStat;
      try {
        realRoot = realpathSync(mediaRoot);
        realTarget = realpathSync(target);
        targetStat = statSync(realTarget);
      } catch {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const insideReal =
        realTarget === realRoot ||
        realTarget.startsWith(realRoot + '\\') ||
        realTarget.startsWith(realRoot + '/');
      if (!insideReal || !targetStat.isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const etag = `W/"${targetStat.size.toString(16)}-${Math.round(targetStat.mtimeMs).toString(16)}"`;
      const corsHeaders = getLocalCorsHeaders(req);
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': 'public, max-age=300', ...corsHeaders });
        res.end();
        return;
      }
      const dotIdx = realTarget.lastIndexOf('.');
      const ext = dotIdx >= 0 ? realTarget.slice(dotIdx).toLowerCase() : '';
      const cacheCtrl = url.searchParams.has('v') ? 'public, max-age=3600, immutable' : 'public, max-age=300';
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': targetStat.size,
        'Cache-Control': cacheCtrl,
        ETag: etag,
        ...corsHeaders,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const cachedMedia = readCachedStatic(realTarget, targetStat);
      if (cachedMedia) {
        res.end(cachedMedia.buf);
        return;
      }
      const stream = createReadStream(realTarget);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      });
      stream.pipe(res);
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: 'unauthorized' }, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        ...getLocalCorsHeaders(req),
      });
      sseClients.add(res);
      const tasks = readTaskEvents(resolvedDataDir);
      const initIncomplete = filterIncompleteTasksForConversation(
        readIncompleteTasks(resolvedDataDir).items,
        tasks.lastEvent?.conversationId || '',
      );
      sendSse(res, 'init', {
        lastTaskEvent: tasks.lastEvent,
        recentTasks: tasks.history,
        incompleteTasks: initIncomplete,
        keyMonitor: keyMonitor.getStatus(),
        typingStats: overlayHost ? overlayHost.getTypingStats() : loadTypingStats(resolvedDataDir),
        lastRunUsage: powertoolsUsage.getSnapshot(),
        ownerStyle: getOwnerStyleSnapshot(),
      });
      req.on('close', () => {
        sseClients.delete(res);
      });
      res.on('close', () => {
        sseClients.delete(res);
      });
      res.on('error', () => {
        evictSseClient(res);
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const tasks = readTaskEvents(resolvedDataDir);
      const incomplete = readIncompleteTasks(resolvedDataDir);
      const scopedIncomplete = filterIncompleteTasksForConversation(
        incomplete.items,
        tasks.lastEvent?.conversationId || '',
      );
      sendJson(
        res,
        200,
        {
          ok: true,
          lastTaskEvent: tasks.lastEvent,
          recentTasks: tasks.history,
          incompleteTasks: scopedIncomplete,
          keyMonitor: keyMonitor.getStatus(),
          typingStats: overlayHost ? overlayHost.getTypingStats() : loadTypingStats(resolvedDataDir),
          quota: {
            pools: latestQuotaPools,
            samplesPath: resolvedSamplesPath,
            ...getQuotaSourceStatus(resolvedSamplesPath),
          },
          lastRunUsage: powertoolsUsage.getSnapshot(),
          workflow: lastWorkflowSnapshot,
          overlay: overlayHost ? overlayHost.getStatus() : { attachedCount: 0, mounted: false },
          agentState: lastAgentState,
          ownerStyle: getOwnerStyleSnapshot(),
          isOwnerMachine: ownerMachineVerified,
        },
        req,
      );
      return;
    }

    if (url.pathname.startsWith('/api/debug/')) {
      if (!ownerMachineVerified) {
        sendJson(res, 403, { ok: false, error: 'owner_machine_only' }, req);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/debug/actions') {
        const readJsonSafe = (name) => {
          try {
            const p = join(mediaDir, name);
            return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
          } catch {
            return null;
          }
        };
        const actionTransitions = readJsonSafe('actionTransitions.json');
        const outfitManifest = readJsonSafe('outfitManifest.json');
        const outfits = Array.isArray(outfitManifest?.outfits)
          ? outfitManifest.outfits.map((o) => ({
              id: o.id,
              labelZh: o.labelZh,
              labelEn: o.labelEn,
              seatedActions: Object.keys(o.seatedActions || {}),
              roamFrames: Object.keys(o.roamFrames || {}),
            }))
          : [];
        sendJson(
          res,
          200,
          {
            ok: true,
            isOwnerMachine: true,
            actionTransitions,
            outfits,
            overlay: overlayHost ? overlayHost.getStatus() : { attachedCount: 0, mounted: false },
            agentState: lastAgentState,
          },
          req,
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/debug/transition') {
        try {
          const body = await readJsonBody(req);
          const idRe = /^[a-zA-Z0-9_.:-]{1,80}$/;
          const from = typeof body?.from === 'string' ? body.from.trim() : '';
          const to = typeof body?.to === 'string' ? body.to.trim() : '';
          if (!idRe.test(from) || !idRe.test(to)) {
            sendJson(res, 400, { ok: false, error: 'invalid_transition_ids' }, req);
            return;
          }
          const rawDwell = body?.dwellMs === undefined ? 800 : Number(body.dwellMs);
          if (!Number.isFinite(rawDwell)) {
            sendJson(res, 400, { ok: false, error: 'invalid_dwell_ms' }, req);
            return;
          }
          const rawSpeed = body?.speed === undefined ? 1 : Number(body.speed);
          if (!Number.isFinite(rawSpeed)) {
            sendJson(res, 400, { ok: false, error: 'invalid_speed' }, req);
            return;
          }
          const transition = {
            from,
            to,
            dwellMs: Math.max(0, Math.min(10000, Math.round(rawDwell))),
            speed: Math.max(0.1, Math.min(2, rawSpeed)),
            ts: Date.now(),
          };
          broadcastSse('debug_transition', transition);
          sendJson(res, 200, { ok: true, transition }, req);
        } catch (err) {
          sendBodyError(res, err, req);
        }
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/debug/reset') {
        const ts = Date.now();
        broadcastSse('debug_reset', { ts });
        sendJson(res, 200, { ok: true, reset: true, ts }, req);
        return;
      }
      sendJson(res, 404, { ok: false, error: 'debug_route_not_found' }, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/owner-style') {
      lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
      sendJson(res, 200, getOwnerStyleSnapshot(), req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/owner-style/persona') {
      const info = ensurePersonaMarkdownFile(resolvedDataDir, null, { forceCreate: true });
      lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
      sendJson(
        res,
        200,
        {
          ok: true,
          path: info.personaPath,
          updatedAt: info.personaUpdatedAt,
          totalLines: info.personaTotalLines,
          customLines: info.customLines,
          ownerStyle: getOwnerStyleSnapshot(),
        },
        req,
      );
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/owner-style/open-md') {
      try {
        const info = ensurePersonaMarkdownFile(resolvedDataDir, null, { forceCreate: true });
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        let realRoot;
        let realMd;
        let mdStat;
        try {
          realRoot = realpathSync(resolve(resolvedDataDir));
          realMd = realpathSync(resolve(info.personaPath));
          mdStat = statSync(realMd);
        } catch {
          sendJson(res, 400, { ok: false, error: 'invalid_persona_path' }, req);
          return;
        }
        const normCase = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
        const rel = relative(normCase(realRoot), normCase(realMd));
        const isInsideData = Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
        if (!isInsideData || !mdStat.isFile() || !realMd.toLowerCase().endsWith('.md')) {
          sendJson(res, 400, { ok: false, error: 'invalid_persona_path' }, req);
          return;
        }
        const mdPath = realMd;
        if (process.platform === 'win32') {
          // Invoke explorer.exe directly with argv (no cmd.exe shell parsing) to prevent command injection.
          const child = spawn('explorer.exe', [mdPath], { detached: true, stdio: 'ignore', windowsHide: true });
          child.on('error', (err) => logSidecar('openMd', err));
          child.unref();
        } else if (process.platform === 'darwin') {
          const child = spawn('open', [mdPath], { detached: true, stdio: 'ignore' });
          child.on('error', (err) => logSidecar('openMd', err));
          child.unref();
        } else {
          const child = spawn('xdg-open', [mdPath], { detached: true, stdio: 'ignore' });
          child.on('error', (err) => logSidecar('openMd', err));
          child.unref();
        }
        sendJson(res, 200, { ok: true, path: mdPath, ownerStyle: getOwnerStyleSnapshot() }, req);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/owner-style/config') {
      try {
        const body = await readJsonBody(req);
        const blockedPorts = boundPort ? [boundPort] : [];
        const allowLoopback = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1';
        if (typeof body?.aiEndpoint === 'string' && body.aiEndpoint.trim() && !isAllowedEndpointUrl(body.aiEndpoint.trim(), { blockedPorts, allowLoopback })) {
          sendJson(res, 400, { ok: false, error: 'invalid_endpoint', message: 'Endpoint must use an allowlisted HTTPS provider (or loopback only when GCP_ALLOW_LOOPBACK_TEST_ENDPOINT=1).' }, req);
          return;
        }
        const prev = getOwnerStyleSnapshot();
        let next = updateOwnerStyleConfig(resolvedDataDir, body || {}, Date.now(), {
          maxTraces: ownerStyleMaxTraces,
          blockedPorts,
          allowLoopback,
        });
        if (!prev.config.enabled && next.config.enabled && (brainDir || enableOwnerStyleWatcher)) {
          const scanRes = runOwnerStyleScan();
          if (scanRes?.payload) next = scanRes.payload;
        }
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', next);
        sendJson(res, 200, next, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/owner-style/clear') {
      try {
        const body = await readJsonBody(req);
        const next = clearOwnerStyle(resolvedDataDir, {
          brainDir: brainDir ?? (enableOwnerStyleWatcher ? undefined : null),
          resetEnabled: Boolean(body?.resetEnabled),
          resetNotice: Boolean(body?.resetNotice),
          clearSecret: Boolean(body?.clearSecret),
          clearPersonaManual: Boolean(body?.clearPersonaManual),
          clearCursors: Boolean(body?.clearCursors),
        });
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', next);
        sendJson(res, 200, next, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/owner-style/distill') {
      try {
        const body = await readJsonBody(req);
        // S1: Never accept request-supplied endpoint overrides on /api/owner-style/distill.
        if (body?.endpoint !== undefined && String(body.endpoint || '').trim() !== '') {
          sendJson(
            res,
            400,
            {
              ok: false,
              error: 'endpoint_override_forbidden',
              message: 'Request-supplied endpoint overrides are rejected; configure an allowlisted provider endpoint via /api/owner-style/config.',
            },
            req,
          );
          return;
        }
        const result = await runAiDistill({
          dataDir: resolvedDataDir,
          confirmTokenCost: body?.confirmTokenCost === true,
          apiKey: typeof body?.apiKey === 'string' ? body.apiKey : undefined,
          model: typeof body?.model === 'string' ? body.model : undefined,
          protocol: typeof body?.protocol === 'string' ? body.protocol : undefined,
          selfPort: boundPort,
          allowLoopback: process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT === '1',
        });
        if (!result.ok) {
          const status =
            result.error === 'daily_cap_exceeded'
              ? 429
              : result.error === 'ai_request_failed' || result.error === 'ai_response_invalid'
                ? 502
                : 400;
          sendJson(res, status, result, req);
          return;
        }
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', result);
        sendJson(res, 200, result, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/incomplete-tasks') {
      const { items } = readIncompleteTasks(resolvedDataDir);
      sendJson(res, 200, { ok: true, items }, req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/incomplete-tasks/resolve') {
      try {
        const body = await readJsonBody(req);
        const matcher = body.id ?? body.fingerprint ?? '';
        const { items } = resolveIncompleteTask(resolvedDataDir, matcher);
        broadcastSse('incomplete-tasks', { items });
        sendJson(res, 200, { ok: true, items }, req);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/incomplete-tasks/clear') {
      const { items } = clearIncompleteTasks(resolvedDataDir);
      broadcastSse('incomplete-tasks', { items });
      sendJson(res, 200, { ok: true, items }, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/roadmap') {
      sendJson(res, 200, getRoadmapSnapshot(), req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/roadmap/register') {
      try {
        const body = await readJsonBody(req);
        const payload = registerRoadmapRoot(resolvedDataDir, body.path || '', { ...roadmapOpts, requireAllowlist: true });
        lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
        broadcastSse('roadmap-update', payload);
        sendJson(res, 200, payload, req);
      } catch (err) {
        if (isLockTimeoutError(err)) return sendBodyError(res, err, req);
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/roadmap/item/upsert') {
      try {
        const body = await readJsonBody(req);
        const payload = upsertRoadmapItem(resolvedDataDir, { projectId: body.projectId, item: body.item }, roadmapOpts);
        lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
        broadcastSse('roadmap-update', payload);
        sendJson(res, 200, payload, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/roadmap/item/status') {
      try {
        const body = await readJsonBody(req);
        const payload = setRoadmapItemStatus(resolvedDataDir, { projectId: body.projectId, id: body.id, status: body.status }, roadmapOpts);
        lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
        broadcastSse('roadmap-update', payload);
        sendJson(res, 200, payload, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/roadmap/item/delete') {
      try {
        const body = await readJsonBody(req);
        const payload = deleteRoadmapItem(resolvedDataDir, { projectId: body.projectId, id: body.id }, roadmapOpts);
        lastRoadmapDigest = getRoadmapDigest(resolvedDataDir, roadmapOpts);
        broadcastSse('roadmap-update', payload);
        sendJson(res, 200, payload, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/roadmap/export-md') {
      try {
        const body = await readJsonBody(req);
        const out = exportRoadmapMarkdown(resolvedDataDir, { projectId: body.projectId, outName: body.outName }, roadmapOpts);
        sendJson(res, 200, out, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/tasks') {
      const tasks = readTaskEvents(resolvedDataDir);
      sendJson(res, 200, {
        lastTaskEvent: tasks.lastEvent,
        recentTasks: tasks.history,
      }, req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/task/complete') {
      try {
        const body = validateTaskCompletePayload(await readJsonBody(req));
        const event = createCompletedTaskEvent(body);
        broadcastSse('task-complete', { event });
        sendJson(res, 200, { event }, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/typing-stats') {
      const stats = overlayHost ? overlayHost.getTypingStats() : loadTypingStats(resolvedDataDir);
      sendJson(res, 200, stats, req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/typing-stats/delta') {
      try {
        const body = await readJsonBody(req);
        const delta = validateTypingDeltaPayload(body);
        const stats = overlayHost?.applyTypingDelta
          ? overlayHost.applyTypingDelta(delta)
          : updateTypingStatsAtomic(resolvedDataDir, (cur) => mergeTypingDelta(cur, delta));
        broadcastSse('typing-stats-sync', { stats }, { skipOverlayHost: Boolean(overlayHost?.applyTypingDelta) });
        sendJson(res, 200, { ok: true, stats }, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/typing-stats/reset') {
      const stats = overlayHost ? overlayHost.resetTypingStats() : resetTypingStats(resolvedDataDir);
      broadcastSse('typing-stats-sync', { stats });
      sendJson(res, 200, stats, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/keymonitor') {
      sendJson(res, 200, keyMonitor.getStatus(), req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/overlay') {
      sendJson(res, 200, overlayHost ? overlayHost.getStatus() : { attachedCount: 0, mounted: false }, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/agent-state') {
      sendJson(res, 200, { ok: true, agentState: lastAgentState }, req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/jump-conversation') {
      try {
        const body = await readJsonBody(req);
        const focused = overlayHost ? await overlayHost.focusConversation?.(body?.conversationId || '') : false;
        sendJson(res, 200, { ok: true, focused: Boolean(focused) }, req);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, req);
      }
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/powertools-usage') {
      const snapshot = powertoolsUsage.getSnapshot();
      sendJson(res, 200, { ok: true, ...snapshot }, req);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/quota-status') {
      latestQuotaPools = parseQuotaPools(readQuotaSamples(resolvedSamplesPath));
      sendJson(res, 200, {
        pools: latestQuotaPools,
        samplesPath: resolvedSamplesPath,
        ...getQuotaSourceStatus(resolvedSamplesPath),
        updatedAt: Date.now(),
        workflow: lastWorkflowSnapshot,
      }, req);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/keymonitor') {
      try {
        const body = await readJsonBody(req);
        const wantsEnable = Boolean(body.enabled);
        // S4: Enforce explicit env-var opt-in server-side; disabling is always allowed.
        if (wantsEnable && process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR !== '1') {
          sendJson(
            res,
            403,
            {
              ok: false,
              error: 'global_key_monitor_disabled',
              message: 'Global key monitoring requires GCP_ENABLE_GLOBAL_KEY_MONITOR=1 on the server.',
            },
            req,
          );
          return;
        }
        const status = keyMonitor.setEnabled(wantsEnable);
        sendJson(res, 200, status, req);
      } catch (err) {
        sendBodyError(res, err, req);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    } catch (err) {
      logSidecar('routeHandler', err);
      if (isLockTimeoutError(err)) {
        sendBodyError(res, err, req);
      } else if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: 'internal_error' }, req);
      } else {
        try { res.end(); } catch {}
      }
    }
  });

  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : port;
      if (enableNativeOverlay) {
        try {
          writeSecretJsonAtomicSync(authDiscoveryPath, {
            pid: process.pid,
            port: boundPort,
            apiBase: `http://127.0.0.1:${boundPort}`,
            token: cleanToken,
            updatedAt: Date.now(),
          });
        } catch (err) {
          logSidecar('writeAuthDiscovery', err);
        }
        overlayHost?.start?.();
      }
      resolveListen({
        port: boundPort,
        token: cleanToken,
        close: () => {
          serverClosed = true;
          if (taskWatcherTimer) clearInterval(taskWatcherTimer);
          clearInterval(roadmapWatcherTimer);
          if (ownerStyleWatcherTimer) clearInterval(ownerStyleWatcherTimer);
          if (personaHotReloadTimer) clearInterval(personaHotReloadTimer);
          if (workflowPollTimer) clearTimeout(workflowPollTimer);
          clearInterval(quotaWatcherTimer);
          clearInterval(powertoolsUsageTimer);
          clearInterval(keepaliveTimer);
          keyMonitor.stop();
          flushCoalescedJsonWrites(agentStateFilePath);
          if (overlayHost) overlayHost.dispose();
          if (enableNativeOverlay) {
            try {
              if (existsSync(authDiscoveryPath)) {
                const disc = readSecretJsonSync(authDiscoveryPath, null, { migrate: false });
                if (disc?.pid === process.pid) rmSync(authDiscoveryPath, { force: true });
              }
            } catch {}
          }
          for (const client of sseClients) {
            try {
              client.end();
            } catch {}
          }
          sseClients.clear();
          return new Promise((done) => server.close(() => done()));
        },
      });
    });
  });
}

function watchOnDiskUpdate(mediaDir, instance) {
  const watched = [
    join(dirname(fileURLToPath(import.meta.url)), 'server.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'telemetry.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'telemetryShared.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'telemetryState.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'telemetryIncomplete.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'telemetryIncompleteAnalysis.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'nativeOverlayHost.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'featureRoadmap.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'typingStats.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'ownerStyle.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'atomicFs.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'keyMonitor.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'ownerMachine.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'powertoolsUsage.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'quotaWatcher.mjs'),
    join(mediaDir, 'panel.html'),
    join(mediaDir, 'floatingOverlayOwnerQuotaUi.js'),
    join(mediaDir, 'floatingOverlayTodoUi.js'),
    join(mediaDir, 'floatingOverlayRoadmapUi.js'),
    join(mediaDir, 'floatingOverlayRoam.js'),
    join(mediaDir, 'floatingOverlayHands.js'),
    join(mediaDir, 'floatingOverlayProps.js'),
    join(mediaDir, 'floatingOverlayPrismMenu.js'),
    join(mediaDir, 'floatingOverlayMenuUi.js'),
    join(mediaDir, 'floatingOverlayDebugUi.js'),
    join(mediaDir, 'floatingOverlay.js'),
    join(mediaDir, 'menuSpec.json'),
    join(mediaDir, 'sharedRules.json'),
    join(mediaDir, 'pricingTable.json'),
    join(mediaDir, 'actionTransitions.json'),
    join(mediaDir, 'i18n.json'),
    join(mediaDir, 'live2dRigCore.js'),
    join(mediaDir, 'live2dRigDeform.js'),
    join(mediaDir, 'live2dRigBackends.js'),
    join(mediaDir, 'live2dRig.js'),
    join(mediaDir, 'catRigManifest.json'),
    join(mediaDir, 'catRigManifestJk.json'),
    join(mediaDir, 'catRigManifest.js'),
    join(mediaDir, 'catRigManifestJk.js'),
    join(mediaDir, 'gemini-cat-atlas.webp'),
    join(mediaDir, 'gemini-cat-atlas-jk.webp'),
    join(mediaDir, 'outfitManifest.json'),
    join(mediaDir, 'outfit-starry-dress.webp'),
    join(mediaDir, 'outfit-starry-jk.webp'),
    join(mediaDir, 'prop-desk-table.webp'),
    join(mediaDir, 'prop-desk-table-dark.webp'),
    join(mediaDir, 'prop-desk-mouse.webp'),
    join(mediaDir, 'prop-bell-bow.webp'),
    join(mediaDir, 'prop-milk-tea.webp'),
    join(mediaDir, 'prop-star-fish.webp'),
    join(mediaDir, 'prop-bug-beetle.webp'),
    join(mediaDir, 'prop-sleep-cap.webp'),
    join(mediaDir, 'prop-star-hairpins.webp'),
    join(mediaDir, 'fx-pounce-paw.webp'),
    join(mediaDir, 'fx-heart.webp'),
    join(mediaDir, 'fx-sparkle.webp'),
    join(mediaDir, 'actions', 'starry-dress', 'roam_walk-a.webp'),
    join(mediaDir, 'actions', 'starry-dress', 'roam_walk-b.webp'),
    join(mediaDir, 'actions', 'starry-dress', 'roam_pickup.webp'),
    join(mediaDir, 'actions', 'starry-dress', 'roam_inspect.webp'),
  ];
  const mtimeOf = (p) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  };
  const actionsDigest = () => {
    const root = join(mediaDir, 'actions');
    if (!existsSync(root)) return '';
    const parts = [];
    const walk = (dir) => {
      try {
        for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = join(dir, ent.name);
          if (ent.isDirectory()) walk(full);
          else parts.push(`${full}:${mtimeOf(full)}`);
        }
      } catch {}
    };
    walk(root);
    return parts.join('|');
  };
  const baseline = watched.map(mtimeOf);
  const baselineActions = actionsDigest();
  let closing = false;
  const timer = setInterval(() => {
    if (closing) return;
    const changed = watched.some((p, i) => mtimeOf(p) > baseline[i]) || actionsDigest() !== baselineActions;
    if (changed) {
      closing = true;
      clearInterval(timer);
      Promise.resolve(instance.close()).finally(() => process.exit(0));
    }
  }, 2500);
  timer.unref?.();
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  const lockPath = join(resolvePluginDataDir(), 'sidecar.pid');
  const instanceLock = acquireDaemonLock(lockPath);
  if (!instanceLock.acquired) {
    console.error(`Gemini Cat Sidecar already running (pid ${instanceLock.existingPid}), exiting.`);
    process.exit(0);
  }
  process.once('exit', () => instanceLock.release());

  // T2: Bounded top-level crash/rejection handlers with safe lock cleanup.
  let fatalLogCount = 0;
  const logBoundedFatal = (label, err) => {
    fatalLogCount += 1;
    if (fatalLogCount > 20) return;
    const msg = String(err?.stack || err?.message || err || 'unknown error').slice(0, 1000);
    console.error(`[gemini-cat:sidecar:${label}] ${msg}`);
  };
  let activeInstance = null;
  let shuttingDown = false;
  const safeShutdown = (exitCode = 1) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const timer = setTimeout(() => {
      instanceLock.release();
      process.exit(exitCode);
    }, 2500);
    timer.unref?.();
    Promise.resolve(activeInstance?.close?.())
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        instanceLock.release();
        process.exit(exitCode);
      });
  };
  process.on('unhandledRejection', (reason) => {
    logBoundedFatal('unhandledRejection', reason);
  });
  process.on('uncaughtException', (err) => {
    logBoundedFatal('uncaughtException', err);
    if (err?.code === 'ELOCKTIMEOUT') return;
    safeShutdown(1);
  });

  const portIdx = process.argv.indexOf('--port');
  const cliPort = portIdx !== -1 ? Number(process.argv[portIdx + 1]) : undefined;
  const targetPort = Number.isInteger(cliPort)
    ? cliPort
    : Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const resolvedMedia = resolveDefaultMediaDir();

  const allowGlobalKeyMonitor =
    process.platform === 'win32' && process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR === '1';

  startSidecarServer({
    port: targetPort,
    mediaDir: resolvedMedia,
    enableGlobalKeyMonitor: allowGlobalKeyMonitor,
    enableTaskWatcher: true,
    enableOwnerStyleWatcher: true,
    enableNativeOverlay: true,
  })
    .then((instance) => {
      activeInstance = instance;
      console.log(`Gemini Cat Sidecar listening on http://127.0.0.1:${instance.port}`);
      if (process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN && process.env.GCP_DISABLE_HOT_RELOAD !== '1') {
        watchOnDiskUpdate(resolvedMedia, instance);
      }
      process.once('SIGINT', () => safeShutdown(0));
      process.once('SIGTERM', () => safeShutdown(0));
    })
    .catch((err) => {
      instanceLock.release();
      console.error(err);
      process.exit(1);
    });
}
