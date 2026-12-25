import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBalancedJsonObject, withFileLockSync, writeJsonAtomicSync } from './atomicFs.mjs';
import {
  clearIncompleteTasks,
  filterIncompleteTasksForConversation,
  readIncompleteTasks,
  readTaskEvents,
  resolveIncompleteTask,
  resolvePluginDataDir,
} from './telemetry.mjs';
import { ensureTodayBucket, loadTypingStats, mergeTypingDelta, resetTypingStats, updateTypingStatsAtomic } from './typingStats.mjs';

const logSwallowed = (scope, err) => {
  if (process.env.GCP_DEBUG === '1') {
    console.debug(`[gemini-cat:overlayHost:${scope}]`, err?.message || err);
  }
};

const loadJsonIfPresent = (filePath, fallback) => {
  try {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (err) {
    logSwallowed(`loadJson:${filePath}`, err);
  }
  return fallback;
};

const PKG_VERSION = (() => {
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    for (const rel of [join(dir, '..', 'package.json'), join(dir, '..', '..', 'package.json')]) {
      if (existsSync(rel)) {
        const parsed = JSON.parse(readFileSync(rel, 'utf8'));
        if (parsed?.version) return String(parsed.version);
      }
    }
  } catch (err) {
    logSwallowed('pkgVersion', err);
  }
  return '1.0.1';
})();

const DEFAULT_HUB_PATH_PATTERN = '^/(?:c/[a-zA-Z0-9_-]+|customizations|automations|powertools)(?:/|$)';
const HUB_PATH_RE = new RegExp(DEFAULT_HUB_PATH_PATTERN);
const HUB_ROOT_TITLE_RE = /^(?:Antigravity|(?!.*\b(?:sidecar|plugin|market|prism|docs|devtools|swagger|storybook)\b).+\s[-–—|]\sAntigravity)$/i;
const ERROR_REASON_RE = /(error|fail|abort|timeout|cancel|exception)/i;

const WRITABLE_OVERLAY_STATE_KEYS = new Map([
  ['x', 'nullable-number'],
  ['y', 'nullable-number'],
  ['scale', 'number'],
  ['scaleCompactMigrated', 'boolean'],
  ['scaleHalfMigrated', 'boolean'],
  ['scale125Migrated', 'boolean'],
  ['scale100Migrated', 'boolean'],
  ['scale09Migrated', 'boolean'],
  ['scale110Migrated', 'boolean'],
  ['skin', 'skin'],
  ['framing', 'string'],
  ['keyHudMode', 'string'],
  ['locked', 'boolean'],
  ['focusMode', 'boolean'],
  ['companionRankSeen', 'number'],
  ['autoSqueeze', 'boolean'],
  ['squeezed', 'boolean'],
  ['sceneOverride', 'string'],
  ['milestoneOverride', 'nullable-number'],
  ['showKeyBubbles', 'boolean'],
  ['showKeyHeatmap', 'boolean'],
  ['mouseTracking', 'boolean'],
  ['language', 'string'],
  ['bubbleVisible', 'boolean'],
  ['privacyNoticeShown', 'boolean'],
  ['privacyNoticeVersion', 'number'],
  ['lastFishMilestoneTier', 'number'],
  ['expressionOverride', 'string'],
  ['dismissedTodoFingerprints', 'string-array'],
]);

export function sanitizeOverlayStatePatch(rawPatch) {
  const clean = {};
  if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) return clean;
  for (const [key, rule] of WRITABLE_OVERLAY_STATE_KEYS.entries()) {
    if (!Object.hasOwn(rawPatch, key)) continue;
    const val = rawPatch[key];
    if (rule === 'boolean' && typeof val === 'boolean') {
      clean[key] = val;
    } else if (rule === 'number' && typeof val === 'number' && Number.isFinite(val)) {
      clean[key] = val;
    } else if (rule === 'nullable-number' && (val === null || (typeof val === 'number' && Number.isFinite(val)))) {
      clean[key] = val;
    } else if (rule === 'string' && typeof val === 'string') {
      clean[key] = val.slice(0, 48);
    } else if (rule === 'skin') {
      clean[key] = normalizeSkinId(val);
    } else if (rule === 'string-array' && Array.isArray(val)) {
      clean[key] = val.filter((x) => typeof x === 'string').slice(0, 64);
    }
  }
  return clean;
}

export function isHubTarget(target) {
  if (!target || target.type !== 'page' || !target.webSocketDebuggerUrl) return false;
  try {
    const u = new URL(target.url || '');
    const isLocal = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
    if (!isLocal || (u.protocol !== 'https:' && u.protocol !== 'http:')) return false;
    if (HUB_PATH_RE.test(u.pathname)) return true;
    const isRootLike = u.pathname === '/' || u.pathname === '/index.html';
    return isRootLike && HUB_ROOT_TITLE_RE.test(String(target.title || '').trim());
  } catch {
    return false;
  }
}

export function parseRigManifestSource(rawSource) {
  return extractBalancedJsonObject(rawSource, 'GeminiCatRigManifest');
}

export function isErrorTaskEvent(ev) {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.error) return true;
  if (/^(error|fail|failure)$/i.test(String(ev.status || ev.outcome || ''))) return true;
  return ERROR_REASON_RE.test(String(ev.terminationReason || ''));
}

const getEventTokens = (ev) =>
  !ev || typeof ev !== 'object'
    ? 0
    : Math.max(0, Math.round(Number(ev.totalTokens) || (Number(ev.inputTokens) || 0) + (Number(ev.cacheReadTokens) || 0) + (Number(ev.outputTokens) || 0)));

const isMeaningful = (ev) => getEventTokens(ev) > 0 || (Number(ev?.totalCostUsd) || 0) > 0;

function collectTaskEvents(taskData) {
  const out = [];
  if (taskData && typeof taskData === 'object') {
    if (taskData.lastEvent && typeof taskData.lastEvent === 'object') out.push(taskData.lastEvent);
    if (Array.isArray(taskData.history)) out.push(...taskData.history);
  }
  return out;
}

export function pickLatestMeaningfulEvent(taskData) {
  return collectTaskEvents(taskData).find(isMeaningful) || null;
}

export function syncLifetimeTokens(taskData, state) {
  const prev = Math.max(0, Number(state.lifetimeTokens) || 0);
  const existing = Array.isArray(state.countedEventIds) ? state.countedEventIds.slice() : [];
  const prevLen = existing.length, seen = new Set(existing);
  let added = 0;
  for (const ev of collectTaskEvents(taskData)) {
    const eid = String(ev?.eventId || '').trim();
    if (!eid || seen.has(eid)) continue;
    seen.add(eid); existing.push(eid);
    added += getEventTokens(ev);
  }
  state.lifetimeTokens = prev + added;
  state.countedEventIds = existing.slice(-500);
  return { lifetimeTokens: state.lifetimeTokens, added, changed: added > 0 || existing.length !== prevLen };
}

export function summarizeTodayTasks(taskData, nowMs = Date.now()) {
  const out = { taskCount: 0, totalTokens: 0, totalCostUsd: 0 }, ref = new Date(nowMs), seen = new Set();
  for (const ev of collectTaskEvents(taskData)) {
    const key = String(ev?.eventId || `${ev?.completedAtMs}|${ev?.taskTitle}`);
    if (!ev || typeof ev !== 'object' || seen.has(key)) continue;
    seen.add(key);
    const ms = Number(ev.completedAtMs) || 0;
    if (!(ms > 0)) continue;
    const d = new Date(ms);
    if (d.getFullYear() !== ref.getFullYear() || d.getMonth() !== ref.getMonth() || d.getDate() !== ref.getDate()) continue;
    if (!isMeaningful(ev)) continue;
    out.taskCount += 1;
    out.totalTokens += getEventTokens(ev);
    out.totalCostUsd += Math.max(0, Number(ev.totalCostUsd) || 0);
  }
  out.totalCostUsd = Number(out.totalCostUsd.toFixed(6));
  return out;
}

export function getCandidatePortFiles(env = process.env) {
  const base = process.platform === 'win32'
    ? join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
      : join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'Antigravity', 'DevToolsActivePort');
  return [env.ANTIGRAVITY_CDP_PORT_FILE, base, join(homedir(), '.gemini', 'antigravity', 'DevToolsActivePort')].filter(Boolean);
}

export function normalizeSkinId(_skinId) {
  return 'grown-adult';
}

export const RIG_PART_FILES = [
  'live2dRigCore.js',
  'live2dRigDeform.js',
  'live2dRigBackends.js',
];

export const OVERLAY_PART_FILES = [
  'floatingOverlayOwnerQuotaUi.js',
  'floatingOverlayTodoUi.js',
  'floatingOverlayRoam.js',
  'floatingOverlayHands.js',
  'floatingOverlayProps.js',
  'floatingOverlayMenuUi.js',
];

export function loadOverlayAssets(mediaDir) {
  const manifestSrc = readFileSync(join(mediaDir, 'catRigManifest.js'), 'utf8');
  const rigPartSrcs = RIG_PART_FILES.map((file) => {
    const p = join(mediaDir, file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }).filter(Boolean);
  const live2dRigPath = join(mediaDir, 'live2dRig.js');
  const live2dRigMainSrc = existsSync(live2dRigPath) ? readFileSync(live2dRigPath, 'utf8') : '';
  const live2dRigSrc = live2dRigMainSrc ? [...rigPartSrcs, live2dRigMainSrc].join('\n') : '';
  const overlayParts = OVERLAY_PART_FILES.map((file) => {
    const p = join(mediaDir, file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  });
  const overlayPartsSrc = overlayParts.filter(Boolean).join('\n');
  const overlaySrc = readFileSync(join(mediaDir, 'floatingOverlay.js'), 'utf8');
  const menuSpecSrc = readFileSync(join(mediaDir, 'menuSpec.json'), 'utf8');
  const menuSpec = JSON.parse(menuSpecSrc);
  const sharedRulesPath = join(mediaDir, 'sharedRules.json');
  const i18nPath = join(mediaDir, 'i18n.json');
  const sharedRules = loadJsonIfPresent(sharedRulesPath, { defaultSkin: 'grown-adult', hubPathPattern: DEFAULT_HUB_PATH_PATTERN });
  const i18n = loadJsonIfPresent(i18nPath, {});
  const manifest = parseRigManifestSource(manifestSrc);
  const webpPath = join(mediaDir, 'gemini-cat-atlas.webp');
  const pngPath = join(mediaDir, 'gemini-cat-atlas.png');
  const atlasPath = existsSync(webpPath) ? webpPath : existsSync(pngPath) ? pngPath : '';
  const mime = atlasPath.endsWith('.webp') ? 'image/webp' : 'image/png';
  const rawAtlas = atlasPath ? readFileSync(atlasPath) : Buffer.alloc(0);
  const atlasDataUrl = rawAtlas.length ? `data:${mime};base64,${rawAtlas.toString('base64')}` : '';

  const skins = {
    'grown-adult': { manifest, atlasDataUrl },
  };
  const hash = createHash('sha1').update(overlaySrc).update(manifestSrc).update(live2dRigSrc).update(menuSpecSrc);
  for (const partSrc of overlayParts) {
    if (partSrc) hash.update(partSrc);
  }

  const loadOptionalPropUrl = (baseName) => {
    for (const [ext, mime] of [['.webp', 'image/webp'], ['.png', 'image/png']]) {
      const p = join(mediaDir, `${baseName}${ext}`);
      if (existsSync(p)) {
        try {
          const buf = readFileSync(p);
          if (buf.length > 0) {
            hash.update(buf);
            return `data:${mime};base64,${buf.toString('base64')}`;
          }
        } catch (err) {
          logSwallowed(`loadProp:${baseName}`, err);
        }
      }
    }
    return '';
  };
  const props = {
    deskTable: loadOptionalPropUrl('prop-desk-table'),
    deskMouse: loadOptionalPropUrl('prop-desk-mouse'),
    milkTea: loadOptionalPropUrl('prop-milk-tea'),
    starFish: loadOptionalPropUrl('prop-star-fish'),
    bugBeetle: loadOptionalPropUrl('prop-bug-beetle'),
    sleepCap: loadOptionalPropUrl('prop-sleep-cap'),
    bellBow: loadOptionalPropUrl('prop-bell-bow'),
    starHairpins: loadOptionalPropUrl('prop-star-hairpins'),
    roamWalkA: loadOptionalPropUrl('roam-walk-a'),
    roamWalkB: loadOptionalPropUrl('roam-walk-b'),
    roamPickup: loadOptionalPropUrl('roam-pickup'),
    roamInspect: loadOptionalPropUrl('roam-inspect'),
  };

  const bundleHash = hash.digest('hex').slice(0, 12);
  return {
    manifest, live2dRigSrc, overlayPartsSrc, overlaySrc, menuSpec, sharedRules, i18n, atlasDataUrl, skins, props, bundleHash,
    atlasBytes: rawAtlas.length,
    live2dRigBytes: Buffer.byteLength(live2dRigSrc, 'utf8'),
    overlayBytes: Buffer.byteLength(overlayPartsSrc, 'utf8') + Buffer.byteLength(overlaySrc, 'utf8'),
  };
}

export function buildOverlayBootstrapSource(assets, bootPayload) {
  // Deduplicate base64 atlas and manifest: top-level manifest/atlasDataUrl are canonical;
  // skins carries lightweight metadata only (floatingOverlay.js falls back cleanly).
  const dedupedSkins = {};
  for (const skinId of Object.keys(assets.skins || { 'grown-adult': {} })) {
    dedupedSkins[skinId] = {};
  }
  const hubPattern = String(assets.sharedRules?.hubPathPattern || DEFAULT_HUB_PATH_PATTERN);
  const bootstrapJson = JSON.stringify({
    ...bootPayload,
    manifest: assets.manifest,
    atlasDataUrl: assets.atlasDataUrl,
    skins: Object.keys(dedupedSkins).length ? dedupedSkins : { 'grown-adult': {} },
    props: assets.props || {
      deskMouse: '',
      roamWalkA: '',
      roamWalkB: '',
      roamPickup: '',
      roamInspect: '',
    },
    menuSpec: assets.menuSpec,
    sharedRules: assets.sharedRules || null,
    i18n: assets.i18n || null,
    bundleHash: assets.bundleHash,
  });
  return `(()=>{const p=String(globalThis.location?.pathname||'/');const isRoot=p==='/'||p==='/index.html';if(!new RegExp(${JSON.stringify(hubPattern)}).test(p)&&!isRoot)return;globalThis.__GEMINI_CAT_BOOTSTRAP__=${bootstrapJson};\n${assets.live2dRigSrc ? `${assets.live2dRigSrc}\n` : ''}${assets.overlayPartsSrc ? `${assets.overlayPartsSrc}\n` : ''}${assets.overlaySrc}\n})();`;
}

function connectCdpSocket(wsUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl), pending = new Map(), listeners = new Set();
    let seq = 0;
    const timeout = setTimeout(() => { try { socket.close(); } catch {} reject(new Error('CDP connect timeout')); }, 4000);
    const failAll = (msg) => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error(msg)); } pending.clear(); };
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('CDP socket error')); });
    socket.addEventListener('close', () => failAll('CDP socket closed'));
    socket.addEventListener('message', (evt) => {
      let msg; try { msg = JSON.parse(evt.data); } catch { return; }
      if (msg.id != null && pending.has(msg.id)) {
        const e = pending.get(msg.id); pending.delete(msg.id); clearTimeout(e.timer);
        if (msg.error) e.reject(new Error(msg.error.message || 'CDP error')); else e.resolve(msg.result);
      } else for (const fn of listeners) fn(msg);
    });
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolve({
        socket,
        onEvent: (fn) => listeners.add(fn),
        send: (method, params = {}) => socket.readyState !== WebSocket.OPEN
          ? Promise.reject(new Error('CDP closed'))
          : new Promise((res, rej) => {
              const id = ++seq;
              pending.set(id, { resolve: res, reject: rej, timer: setTimeout(() => { pending.delete(id); rej(new Error(`${method} timeout`)); }, 8000) });
              socket.send(JSON.stringify({ id, method, params }));
            }),
        close: () => { try { socket.close(); } catch {} },
      });
    });
  });
}

export function startNativeOverlayHost({
  mediaDir,
  dataDir = resolvePluginDataDir(),
  env = process.env,
  onIncompleteTasksChanged,
  getApiConfig,
  getAgentState,
  getQuotaSnapshot,
  getOwnerStyle,
} = {}) {
  const assets = loadOverlayAssets(mediaDir);
  const defaultScale =
    Number.isFinite(Number(assets.sharedRules?.defaultScale)) && Number(assets.sharedRules.defaultScale) > 0
      ? Number(assets.sharedRules.defaultScale)
      : 0.9;
  const statePath = join(dataDir, 'overlay-state.json'), statusPath = join(dataDir, 'overlay-status.json');
  const overlayState = {
    x: null, y: null, scale: defaultScale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale100Migrated: true, scale09Migrated: true, scale110Migrated: true, skin: 'grown-adult', framing: 'full', keyHudMode: 'desk', locked: false,
    autoSqueeze: true, squeezed: false, sceneOverride: 'auto', milestoneOverride: null,
    lifetimeTokens: 0, countedEventIds: [], showKeyBubbles: true, showKeyHeatmap: true,
    privacyNoticeShown: false, privacyNoticeVersion: 0,
    dismissedTodoFingerprints: [],
  };
  let migratedSavedState = false;
  try {
    if (existsSync(statePath)) {
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) || {};
      delete saved.incompleteTasks;
      const rawSavedSkin = saved.skin;
      const rawSavedMilestone = saved.milestoneOverride;
      Object.assign(overlayState, saved);
      if (overlayState.framing === 'compact_perch') {
        overlayState.framing = 'full';
        migratedSavedState = true;
      }
      if (saved.scale09Migrated !== true) {
        overlayState.scale = defaultScale;
        overlayState.x = null;
        overlayState.y = null;
        overlayState.scaleCompactMigrated = true;
        overlayState.scaleHalfMigrated = true;
        overlayState.scale125Migrated = true;
        overlayState.scale100Migrated = true;
        overlayState.scale09Migrated = true;
        overlayState.scale110Migrated = true;
        migratedSavedState = true;
      }
      if (overlayState.skin !== 'grown-adult' || (rawSavedSkin != null && rawSavedSkin !== 'grown-adult')) {
        overlayState.skin = 'grown-adult';
        migratedSavedState = true;
      }
      if (overlayState.milestoneOverride != null || rawSavedMilestone != null) {
        overlayState.milestoneOverride = null;
        migratedSavedState = true;
      }
    }
  } catch (err) {
    logSwallowed('loadState', err);
  }

  const clients = new Map();
  let stopped = false, polling = false, lastError = '', lastStatusDigest = '', timer = null;
  let latestClientStatus = { mounted: false, atlasLoaded: false, version: PKG_VERSION, theme: 'light-gemini' };
  let typingStats = loadTypingStats(dataDir);

  const persistState = () => {
    try {
      withFileLockSync(statePath, () => {
        let onDisk = {};
        try {
          if (existsSync(statePath)) onDisk = JSON.parse(readFileSync(statePath, 'utf8')) || {};
        } catch (err) {
          logSwallowed('readStateForMerge', err);
        }
        const merged = {
          ...onDisk,
          ...overlayState,
          lifetimeTokens: Math.max(Number(onDisk.lifetimeTokens) || 0, Number(overlayState.lifetimeTokens) || 0),
        };
        writeJsonAtomicSync(statePath, merged);
      });
    } catch (err) {
      logSwallowed('persistState', err);
    }
  };
  if (migratedSavedState) persistState();
  const applyDeltaAtomic = (delta) => {
    try {
      typingStats = updateTypingStatsAtomic(dataDir, (cur) => mergeTypingDelta(cur, delta));
    } catch (err) {
      logSwallowed('applyDeltaAtomic', err);
    }
    return typingStats;
  };
  const buildStatusPayload = () => ({
    attachedCount: clients.size,
    version: PKG_VERSION,
    theme: 'light-gemini',
    ...latestClientStatus,
    atlasSize: assets.manifest.atlasSize || null,
    atlasBytes: assets.atlasBytes,
    live2dRigBytes: assets.live2dRigBytes,
    overlayBytes: assets.overlayBytes,
    ...(lastError ? { lastError } : {}),
  });
  function flushStatusFile(force = false) {
    const core = buildStatusPayload();
    const digest = JSON.stringify(core);
    if (!force && digest === lastStatusDigest) return;
    lastStatusDigest = digest;
    try { writeJsonAtomicSync(statusPath, { ...core, updatedAt: Date.now() }); } catch (err) { logSwallowed('flushStatusFile', err); }
  }

  function refreshTelemetryState() {
    const taskData = readTaskEvents(dataDir);
    if (syncLifetimeTokens(taskData, overlayState).changed) persistState();
    return { initialEvent: pickLatestMeaningfulEvent(taskData), todaySummary: summarizeTodayTasks(taskData) };
  }

  async function attachTarget(target) {
    if (clients.has(target.id)) return;
    const client = await connectCdpSocket(target.webSocketDebuggerUrl);
    clients.set(target.id, { client, url: target.url, endpoint: target.webSocketDebuggerUrl });
    client.socket.addEventListener('close', () => { clients.delete(target.id); flushStatusFile(true); });
    client.onEvent((evt) => {
      if (evt.method !== 'Runtime.bindingCalled' || evt.params?.name !== '__geminiCatHost') return;
      try {
        const msg = JSON.parse(evt.params.payload || '{}');
        if (msg.type === 'state.save' && msg.patch) {
          const patch = sanitizeOverlayStatePatch(msg.patch);
          if (Object.keys(patch).length > 0) {
            Object.assign(overlayState, patch);
            persistState();
          }
        }
        else if (msg.type === 'stats.delta' && msg.delta) { applyDeltaAtomic(msg.delta); }
        else if (msg.type === 'stats.reset') { typingStats = resetTypingStats(dataDir); broadcast({ type: 'typing-stats-sync', stats: typingStats }); }
        else if (
          (msg.type === 'command' && msg.command === 'resolveIncompleteTask') ||
          msg.type === 'resolveIncompleteTask' ||
          msg.type === 'incomplete.resolve'
        ) {
          const id = msg.id ?? msg.payload?.id ?? '';
          const { items } = resolveIncompleteTask(dataDir, id);
          broadcast({ type: 'incomplete-tasks', items });
          onIncompleteTasksChanged?.(items);
        }
        else if (
          (msg.type === 'command' && msg.command === 'clearIncompleteTasks') ||
          msg.type === 'clearIncompleteTasks' ||
          msg.type === 'incomplete.clear'
        ) {
          const { items } = clearIncompleteTasks(dataDir);
          broadcast({ type: 'incomplete-tasks', items });
          onIncompleteTasksChanged?.(items);
        }
        else if (msg.type === 'overlay.status') { latestClientStatus = msg; flushStatusFile(); }
      } catch (err) {
        logSwallowed('bindingMessage', err);
      }
    });

    await client.send('Runtime.enable');
    await client.send('Page.enable');
    await client.send('Runtime.addBinding', { name: '__geminiCatHost' });
    const { initialEvent, todaySummary } = refreshTelemetryState();
    const initialIncomplete = filterIncompleteTasksForConversation(
      readIncompleteTasks(dataDir).items,
      initialEvent?.conversationId || '',
    );
    const apiCfg = typeof getApiConfig === 'function' ? getApiConfig() : {};
    const initialAgentState = typeof getAgentState === 'function' ? getAgentState() : null;
    const initialQuota = typeof getQuotaSnapshot === 'function' ? getQuotaSnapshot() : null;
    const initialOwnerStyle = typeof getOwnerStyle === 'function' ? getOwnerStyle() : null;
    const source = buildOverlayBootstrapSource(assets, {
      ...apiCfg,
      initialState: { ...overlayState, incompleteTasks: initialIncomplete },
      initialEvent,
      initialAgentState,
      initialQuota,
      initialOwnerStyle,
      todaySummary,
      initialTypingStats: ensureTodayBucket(typingStats),
      skipEntrance: false,
    });
    await client.send('Page.addScriptToEvaluateOnNewDocument', { source });
    const evalRes = await client.send('Runtime.evaluate', { expression: source });
    if (evalRes?.exceptionDetails) throw new Error(evalRes.exceptionDetails.text || 'Overlay evaluation exception');
    lastError = '';
    flushStatusFile(true);
  }

  async function pollOnce() {
    if (stopped || polling) return;
    polling = true;
    try {
      const portFile = getCandidatePortFiles(env).find((p) => existsSync(p));
      if (!portFile) { lastError = 'DevToolsActivePort not found'; flushStatusFile(); return; }
      const port = Number(readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) { lastError = 'Invalid CDP port'; flushStatusFile(); return; }
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw new Error(`CDP HTTP ${res.status}`);
      const targets = await res.json(), hubs = Array.isArray(targets) ? targets.filter(isHubTarget) : [], hubIds = new Set(hubs.map((h) => h.id));
      for (const [id, entry] of clients.entries()) {
        const m = hubs.find((h) => h.id === id);
        if (!hubIds.has(id) || (m && m.webSocketDebuggerUrl !== entry.endpoint)) { entry.client.close(); clients.delete(id); }
      }
      for (const hub of hubs) {
        if (!clients.has(hub.id)) await attachTarget(hub).catch((e) => { lastError = e?.message || String(e); });
      }
      flushStatusFile();
    } catch (err) {
      lastError = err?.message || String(err); flushStatusFile();
    } finally {
      polling = false;
      if (!stopped) { timer = setTimeout(() => void pollOnce(), clients.size > 0 ? 5000 : 2500); timer.unref?.(); }
    }
  }

  function broadcast(payload) {
    let enriched = payload;
    if (payload?.type === 'task-complete') {
      const taskData = readTaskEvents(dataDir);
      const { lifetimeTokens } = syncLifetimeTokens(taskData, overlayState);
      persistState();
      const evCid = payload.event?.conversationId || '';
      const incompleteTasks = Array.isArray(payload.event?.incompleteTasks)
        ? filterIncompleteTasksForConversation(payload.event.incompleteTasks, evCid)
        : filterIncompleteTasksForConversation(readIncompleteTasks(dataDir).items, evCid);
      enriched = {
        ...payload,
        event: { ...(payload.event || {}), incompleteTasks },
        incompleteTasks,
        lifetimeTokens,
        todaySummary: summarizeTodayTasks(taskData),
      };
    }
    const expr = `try{globalThis.__geminiCatReceive?.(${JSON.stringify(enriched)})}catch{}`;
    for (const entry of clients.values()) void entry.client.send('Runtime.evaluate', { expression: expr }).catch(() => {});
  }

  function dispose() {
    stopped = true;
    if (timer) clearTimeout(timer);
    for (const entry of clients.values()) {
      void entry.client.send('Runtime.evaluate', { expression: 'try{globalThis.__geminiCatOverlay?.dispose?.()}catch{}' }).catch(() => {});
      setTimeout(() => entry.client.close(), 40);
    }
    clients.clear();
  }

  async function focusConversation(conversationId) {
    const cid = String(conversationId || '').trim();
    const targetPath = cid && /^[a-zA-Z0-9_-]+$/.test(cid) ? `/c/${cid}` : '';
    let focused = false;
    for (const entry of clients.values()) {
      try {
        await entry.client.send('Page.bringToFront');
        if (targetPath) {
          await entry.client.send('Runtime.evaluate', {
            expression: `(()=>{const p=${JSON.stringify(targetPath)};if(location.pathname!==p){const a=document.querySelector('a[href*="'+p+'"]');if(a){a.click();}else{location.assign(p);}}})()`,
          });
        }
        focused = true;
        break;
      } catch (err) {
        logSwallowed('focusConversation', err);
      }
    }
    return focused;
  }

  refreshTelemetryState();
  void pollOnce();
  return {
    broadcast,
    focusConversation,
    dispose,
    getStatus: () => ({ ...buildStatusPayload(), lastError }),
    getTypingStats: () => {
      typingStats = loadTypingStats(dataDir);
      return ensureTodayBucket(typingStats);
    },
    applyTypingDelta: (delta) => {
      applyDeltaAtomic(delta);
      broadcast({ type: 'typing-stats-sync', stats: typingStats });
      return ensureTodayBucket(typingStats);
    },
    resetTypingStats: () => {
      typingStats = resetTypingStats(dataDir);
      broadcast({ type: 'typing-stats-sync', stats: typingStats });
      return typingStats;
    },
  };
}
