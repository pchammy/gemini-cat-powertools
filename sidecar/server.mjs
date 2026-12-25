import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeJsonAtomicSync } from './atomicFs.mjs';
import { createKeyMonitor } from './keyMonitor.mjs';
import { startNativeOverlayHost } from './nativeOverlayHost.mjs';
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
  filterIncompleteTasksForConversation,
  inspectActiveWorkflowState,
  matchPricingForModel,
  readIncompleteTasks,
  readTaskEvents,
  resolveIncompleteTask,
  resolvePluginDataDir,
} from './telemetry.mjs';
import { loadTypingStats, mergeTypingDelta, resetTypingStats, updateTypingStatsAtomic } from './typingStats.mjs';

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
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        rejectBody(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolveBody({});
        return;
      }
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        rejectBody(new Error('Invalid JSON'));
      }
    });
    req.on('error', rejectBody);
  });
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
  quotaSamplesPath,
  enableGlobalKeyMonitor = false,
  enableTaskWatcher = false,
  enableOwnerStyleWatcher = false,
  enableNativeOverlay = false,
} = {}) {
  const cleanToken =
    (typeof token === 'string' ? token.trim() : '') || randomBytes(24).toString('hex');
  const preloadJs = loadPreloadJs();
  const resolvedDataDir = resolvePluginDataDir(dataDir);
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
  const sseClients = new Set();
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
        onIncompleteTasksChanged: (items) =>
          broadcastSse('incomplete-tasks', { items }, { skipOverlayHost: true }),
        getApiConfig: () => ({
          sidecarPort: boundPort || undefined,
          apiBase: boundPort ? `http://127.0.0.1:${boundPort}` : '',
          apiToken: cleanToken,
        }),
        getAgentState: () => lastAgentState,
        getQuotaSnapshot: () => ({ pools: lastQuotaPools, updatedAt: Date.now() }),
        getOwnerStyle: getOwnerStyleSnapshot,
      })
    : null;

  function sendSse(res, eventName, payload) {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {}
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
      } else if (eventName === 'owner-style') {
        overlayHost.broadcast({ type: 'owner-style', ...payload });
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
    for (const client of sseClients) {
      try {
        client.write(': ping\n\n');
      } catch {}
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
  const workflowWatcherTimer = setInterval(() => {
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
    const wf = inspectActiveWorkflowState(brainDir);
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
    const nextAgent = deriveAgentState(brainDir, taskData);
    const digest = `${nextAgent.state}|${nextAgent.conversationId || ''}|${nextAgent.toolName || ''}|${nextAgent.detail || ''}`;
    if (digest !== lastAgentStateDigest) {
      lastAgentStateDigest = digest;
      lastAgentState = nextAgent;
      try {
        writeJsonAtomicSync(agentStateFilePath, nextAgent);
      } catch (err) {
        logSidecar('writeAgentState', err);
      }
      broadcastSse('agent-state', nextAgent);
    }
  }, 2500);
  workflowWatcherTimer.unref?.();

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
      const { pools, alerts } = pollQuotaStateShared({
        samplesPath: resolvedSamplesPath,
        statePath: sharedQuotaStatePath,
        nowMs: Date.now(),
      });
      latestQuotaPools = pools;
      lastQuotaPools = pools;
      broadcastSse('quota-update', { pools, updatedAt: Date.now() });
      for (const alert of alerts) {
        broadcastSse('quota-alert', alert);
      }
    } catch (err) {
      logSidecar('quotaPoll', err);
    }
  }, 30000);
  quotaWatcherTimer.unref?.();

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

  function getLocalCorsHeaders(req) {
    const origin = String(req?.headers?.origin || '').trim();
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin)) {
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
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
      res.writeHead(204, getLocalCorsHeaders(req));
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/preload.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(preloadJs);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/assets/logo.svg') {
      const logoCandidates = [
        resolve(mediaDir, '..', 'assets', 'logo.svg'),
        resolve(__dirname, '..', 'assets', 'logo.svg'),
      ];
      const logoPath = logoCandidates.find((p) => existsSync(p));
      if (!logoPath) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(readFileSync(logoPath));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const html = readFileSync(join(mediaDir, 'panel.html'), 'utf8')
        .replace('<!-- CSP_META -->', '')
        .replace(
          '<!-- SIDECAR_BOOT -->',
          '<script src="/preload.js"></script>\n  <script>window.__SIDECAR_MODE__ = true;</script>',
        )
        .replace('./logo.svg', '/assets/logo.svg')
        .replace('./gemini-cat-avatar.png', '/media/gemini-cat-avatar.png');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/media/')) {
      const fileName = url.pathname.slice('/media/'.length);
      if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const target = join(mediaDir, fileName);
      if (!existsSync(target)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = fileName.slice(fileName.lastIndexOf('.'));
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(readFileSync(target));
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
        ownerStyle: getOwnerStyleSnapshot(),
      });
      req.on('close', () => {
        sseClients.delete(res);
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
          workflow: lastWorkflowSnapshot,
          overlay: overlayHost ? overlayHost.getStatus() : { attachedCount: 0, mounted: false },
          agentState: lastAgentState,
          ownerStyle: getOwnerStyleSnapshot(),
        },
        req,
      );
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
        const mdPath = info.personaPath;
        if (process.platform === 'win32') {
          const child = spawn('cmd.exe', ['/c', 'start', '', mdPath], { detached: true, stdio: 'ignore', windowsHide: true });
          child.unref();
        } else if (process.platform === 'darwin') {
          const child = spawn('open', [mdPath], { detached: true, stdio: 'ignore' });
          child.unref();
        } else {
          const child = spawn('xdg-open', [mdPath], { detached: true, stdio: 'ignore' });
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
        if (typeof body?.aiEndpoint === 'string' && body.aiEndpoint.trim() && !isAllowedEndpointUrl(body.aiEndpoint.trim())) {
          sendJson(res, 400, { ok: false, error: 'invalid_endpoint', message: 'Endpoint must use https:// or local http://127.0.0.1 / localhost.' }, req);
          return;
        }
        const prev = getOwnerStyleSnapshot();
        let next = updateOwnerStyleConfig(resolvedDataDir, body || {}, Date.now(), { maxTraces: ownerStyleMaxTraces });
        if (!prev.config.enabled && next.config.enabled && (brainDir || enableOwnerStyleWatcher)) {
          const scanRes = runOwnerStyleScan();
          if (scanRes?.payload) next = scanRes.payload;
        }
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', next);
        sendJson(res, 200, next, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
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
        });
        lastPersonaSig = getPersonaMarkdownSignature(resolvedDataDir);
        broadcastSse('owner-style', next);
        sendJson(res, 200, next, req);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err.message }, req);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/owner-style/distill') {
      try {
        const body = await readJsonBody(req);
        const result = await runAiDistill({
          dataDir: resolvedDataDir,
          confirmTokenCost: body?.confirmTokenCost === true,
          apiKey: typeof body?.apiKey === 'string' ? body.apiKey : undefined,
          model: typeof body?.model === 'string' ? body.model : undefined,
          endpoint: typeof body?.endpoint === 'string' ? body.endpoint : undefined,
          protocol: typeof body?.protocol === 'string' ? body.protocol : undefined,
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
        sendJson(res, 400, { ok: false, error: err.message }, req);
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
        const body = await readJsonBody(req);
        const event = createCompletedTaskEvent(body);
        broadcastSse('task-complete', { event });
        sendJson(res, 200, { event }, req);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, req);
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
        const delta = body && typeof body.delta === 'object' ? body.delta : body;
        const stats = overlayHost?.applyTypingDelta
          ? overlayHost.applyTypingDelta(delta)
          : updateTypingStatsAtomic(resolvedDataDir, (cur) => mergeTypingDelta(cur, delta));
        broadcastSse('typing-stats-sync', { stats }, { skipOverlayHost: Boolean(overlayHost?.applyTypingDelta) });
        sendJson(res, 200, { ok: true, stats }, req);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, req);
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
        const status = keyMonitor.setEnabled(Boolean(body.enabled));
        sendJson(res, 200, status, req);
      } catch (err) {
        sendJson(res, 400, { error: err.message }, req);
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  return new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : port;
      resolveListen({
        port: boundPort,
        token: cleanToken,
        close: () => {
          if (taskWatcherTimer) clearInterval(taskWatcherTimer);
          if (ownerStyleWatcherTimer) clearInterval(ownerStyleWatcherTimer);
          if (personaHotReloadTimer) clearInterval(personaHotReloadTimer);
          clearInterval(workflowWatcherTimer);
          clearInterval(quotaWatcherTimer);
          clearInterval(keepaliveTimer);
          keyMonitor.stop();
          if (overlayHost) overlayHost.dispose();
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
    join(dirname(fileURLToPath(import.meta.url)), 'typingStats.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'ownerStyle.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'atomicFs.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'keyMonitor.mjs'),
    join(dirname(fileURLToPath(import.meta.url)), 'quotaWatcher.mjs'),
    join(mediaDir, 'panel.html'),
    join(mediaDir, 'floatingOverlayOwnerQuotaUi.js'),
    join(mediaDir, 'floatingOverlayTodoUi.js'),
    join(mediaDir, 'floatingOverlayRoam.js'),
    join(mediaDir, 'floatingOverlayHands.js'),
    join(mediaDir, 'floatingOverlayProps.js'),
    join(mediaDir, 'floatingOverlayMenuUi.js'),
    join(mediaDir, 'floatingOverlay.js'),
    join(mediaDir, 'menuSpec.json'),
    join(mediaDir, 'sharedRules.json'),
    join(mediaDir, 'i18n.json'),
    join(mediaDir, 'live2dRigCore.js'),
    join(mediaDir, 'live2dRigDeform.js'),
    join(mediaDir, 'live2dRigBackends.js'),
    join(mediaDir, 'live2dRig.js'),
    join(mediaDir, 'catRigManifest.js'),
    join(mediaDir, 'gemini-cat-atlas.webp'),
  ];
  const mtimeOf = (p) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  };
  const baseline = watched.map(mtimeOf);
  let closing = false;
  const timer = setInterval(() => {
    if (closing) return;
    const changed = watched.some((p, i) => mtimeOf(p) > baseline[i]);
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
      console.log(`Gemini Cat Sidecar listening on http://127.0.0.1:${instance.port}`);
      if (process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN && process.env.GCP_DISABLE_HOT_RELOAD !== '1') {
        watchOnDiskUpdate(resolvedMedia, instance);
      }
      process.once('SIGINT', () => Promise.resolve(instance.close()).finally(() => process.exit(0)));
      process.once('SIGTERM', () => Promise.resolve(instance.close()).finally(() => process.exit(0)));
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
