import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBalancedJsonObject, flushCoalescedJsonWrites, withFileLockSync, writeJsonAtomicSync, writeJsonCoalesced } from './atomicFs.mjs';
import {
  clearIncompleteTasks,
  filterIncompleteTasksForConversation,
  readIncompleteTasks,
  readTaskEvents,
  resolveIncompleteTask,
  resolvePluginDataDir,
} from './telemetry.mjs';
import { ensureTodayBucket, loadTypingStats, mergeTypingDelta, resetTypingStats, updateTypingStatsAtomic } from './typingStats.mjs';
import {
  deleteRoadmapItem,
  exportRoadmapMarkdown,
  listRoadmaps,
  registerRoadmapRoot,
  setRoadmapItemStatus,
  upsertRoadmapItem,
} from './featureRoadmap.mjs';
import { isOwnerMachine as checkIsOwnerMachine } from './ownerMachine.mjs';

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
  return '1.1.0';
})();

export const ISOLATED_WORLD_NAME = 'gemini-cat-overlay';

const DEFAULT_HUB_PATH_PATTERN = '^/(?:c/[a-zA-Z0-9_-]+|customizations|automations|powertools)(?:/|$)';
export const DEFAULT_HUB_TARGET_RULES = Object.freeze({
  targetType: 'page',
  allowedProtocols: ['http:', 'https:'],
  allowedHostnames: ['127.0.0.1', 'localhost', '[::1]'],
  pathPattern: DEFAULT_HUB_PATH_PATTERN,
  rootPaths: ['/', '/index.html'],
  rootTitleExact: ['Antigravity'],
  rootTitleSuffixPattern: '\\s[-–—|]\\sAntigravity$',
  excludedTitleTokens: [
    'sidecar', 'plugin', 'market', 'prism', 'docs', 'devtools',
    'swagger', 'storybook', 'dashboard', 'vite', 'next.js',
  ],
  excludedUrlPathPrefixes: ['/api/', '/media/', '/devtools/', '/swagger', '/storybook'],
});
const ERROR_REASON_RE = /(error|fail|abort|timeout|cancel|exception)/i;
const RPC_API_PATH_RE = /^\/api\/[a-zA-Z0-9/_-]+(?:\?[a-zA-Z0-9_=&.%-]*)?$/;
const MAX_RPC_BODY_BYTES = 16384;
export const ISOLATED_WORLD_GRACE_MS = 1500;
export const TARGET_BACKOFF_SCHEDULE_MS = Object.freeze([2500, 5000, 10000, 30000]);
export const MAX_INITIAL_INJECTION_BYTES = 600 * 1024;
export const RPC_API_ALLOWLIST = Object.freeze({
  GET: Object.freeze([
    '/api/state',
    '/api/powertools-usage',
    '/api/quota-status',
    '/api/agent-state',
    '/api/overlay',
    '/api/tasks',
    '/api/typing-stats',
    '/api/incomplete-tasks',
    '/api/roadmap',
    '/api/owner-style',
  ]),
  POST: Object.freeze([
    '/api/incomplete-tasks/resolve',
    '/api/incomplete-tasks/clear',
    '/api/roadmap/item/status',
    '/api/roadmap/item/upsert',
    '/api/roadmap/item/delete',
    '/api/roadmap/export-md',
    '/api/jump-conversation',
  ]),
});
const RPC_GET_ALLOW_SET = new Set(RPC_API_ALLOWLIST.GET);
const RPC_POST_ALLOW_SET = new Set(RPC_API_ALLOWLIST.POST);

export function computeTargetBackoffMs(attempt) {
  const idx = Math.max(0, Math.min(TARGET_BACKOFF_SCHEDULE_MS.length - 1, (Math.floor(Number(attempt) || 1)) - 1));
  return TARGET_BACKOFF_SCHEDULE_MS[idx];
}

export function isRpcApiRequestAllowed(method, reqPath) {
  const m = String(method || '').toUpperCase();
  const rawPath = String(reqPath || '');
  if (!RPC_API_PATH_RE.test(rawPath) || rawPath.includes('..') || rawPath.includes('//') || rawPath.includes('\\')) {
    return false;
  }
  const pathname = rawPath.split('?')[0];
  if (m === 'GET') return RPC_GET_ALLOW_SET.has(pathname);
  if (m === 'POST') return RPC_POST_ALLOW_SET.has(pathname);
  return false;
}

const overlayAssetsCache = new Map();

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeHubTargetRules(rawRules, fallbackPathPattern = DEFAULT_HUB_PATH_PATTERN) {
  const src = rawRules && typeof rawRules === 'object' ? rawRules : {};
  const strArr = (val, fallback) =>
    Array.isArray(val) && val.length > 0
      ? val.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
      : fallback;
  return {
    targetType: typeof src.targetType === 'string' && src.targetType.trim() ? src.targetType.trim() : DEFAULT_HUB_TARGET_RULES.targetType,
    allowedProtocols: strArr(src.allowedProtocols, DEFAULT_HUB_TARGET_RULES.allowedProtocols).map((p) => p.toLowerCase()),
    allowedHostnames: strArr(src.allowedHostnames, DEFAULT_HUB_TARGET_RULES.allowedHostnames).map((h) => h.toLowerCase()),
    pathPattern: typeof src.pathPattern === 'string' && src.pathPattern.trim()
      ? src.pathPattern.trim()
      : (typeof fallbackPathPattern === 'string' && fallbackPathPattern.trim() ? fallbackPathPattern.trim() : DEFAULT_HUB_PATH_PATTERN),
    rootPaths: strArr(src.rootPaths, DEFAULT_HUB_TARGET_RULES.rootPaths),
    rootTitleExact: strArr(src.rootTitleExact, DEFAULT_HUB_TARGET_RULES.rootTitleExact).map((t) => t.toLowerCase()),
    rootTitleSuffixPattern: typeof src.rootTitleSuffixPattern === 'string' && src.rootTitleSuffixPattern.trim()
      ? src.rootTitleSuffixPattern.trim()
      : DEFAULT_HUB_TARGET_RULES.rootTitleSuffixPattern,
    excludedTitleTokens: strArr(src.excludedTitleTokens, DEFAULT_HUB_TARGET_RULES.excludedTitleTokens).map((t) => t.toLowerCase()),
    excludedUrlPathPrefixes: strArr(src.excludedUrlPathPrefixes, DEFAULT_HUB_TARGET_RULES.excludedUrlPathPrefixes).map((p) => p.toLowerCase()),
  };
}

export function loadHubTargetRules(mediaDir) {
  if (!mediaDir) return normalizeHubTargetRules(null);
  const shared = loadJsonIfPresent(join(mediaDir, 'sharedRules.json'), {});
  return normalizeHubTargetRules(shared?.hubTargets, shared?.hubPathPattern);
}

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
  ['outfit', 'outfit'],
  ['autoIdleRoam', 'boolean'],
  ['autoComposerRoam', 'boolean'],
  ['framing', 'string'],
  ['keyHudMode', 'string'],
  ['speedUnit', 'speed-unit'],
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
  ['sfxEnabled', 'boolean'],
  ['sfxVolume', 'number'],
  ['sfxChannels', 'sfx-channels'],
  ['reducedMotion', 'boolean'],
  ['onboardingDismissed', 'boolean'],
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
    } else if (rule === 'outfit') {
      clean[key] = val === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    } else if (rule === 'speed-unit') {
      clean[key] = val === 'cpm' ? 'cpm' : 'wpm';
    } else if (rule === 'string-array' && Array.isArray(val)) {
      clean[key] = val.filter((x) => typeof x === 'string').slice(0, 64);
    } else if (rule === 'sfx-channels' && val && typeof val === 'object' && !Array.isArray(val)) {
      const ch = {};
      for (const ck of ['typing', 'purr', 'chime']) {
        if (typeof val[ck] === 'boolean') ch[ck] = val[ck];
      }
      if (Object.keys(ch).length > 0) clean[key] = ch;
    }
  }
  return clean;
}

export function isHubTarget(target, rawRules = DEFAULT_HUB_TARGET_RULES) {
  const rules = rawRules && typeof rawRules === 'object' && Array.isArray(rawRules.allowedHostnames)
    ? rawRules
    : normalizeHubTargetRules(rawRules);
  if (!target || target.type !== rules.targetType || !target.webSocketDebuggerUrl) return false;
  try {
    const u = new URL(target.url || '');
    if (!rules.allowedProtocols.some((p) => p.toLowerCase() === u.protocol.toLowerCase())) return false;
    if (!rules.allowedHostnames.some((h) => h.toLowerCase() === u.hostname.toLowerCase())) return false;
    const pathnameLower = u.pathname.toLowerCase();
    if (rules.excludedUrlPathPrefixes.some((pfx) => pathnameLower.startsWith(pfx.toLowerCase()))) {
      return false;
    }
    let pathRe;
    try {
      pathRe = new RegExp(rules.pathPattern);
    } catch {
      pathRe = new RegExp(DEFAULT_HUB_PATH_PATTERN);
    }
    if (pathRe.test(u.pathname)) return true;
    const isRootLike = rules.rootPaths.includes(u.pathname);
    if (!isRootLike) return false;
    const title = String(target.title || '').trim();
    if (!title) return false;
    const titleLower = title.toLowerCase();
    if (
      rules.excludedTitleTokens.some((tok) => {
        const re = new RegExp(`(?:^|[\\s\\-–—|/().,:])${escapeRegExp(tok.toLowerCase())}(?:$|[\\s\\-–—|/().,:])`, 'i');
        return re.test(titleLower);
      })
    ) {
      return false;
    }
    if (rules.rootTitleExact.some((t) => t.toLowerCase() === titleLower)) return true;
    try {
      return new RegExp(rules.rootTitleSuffixPattern, 'i').test(title);
    } catch {
      return false;
    }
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
  'floatingOverlayRoadmapUi.js',
  'floatingOverlayRoam.js',
  'floatingOverlayHands.js',
  'floatingOverlayProps.js',
  'floatingOverlayPrismMenu.js',
  'floatingOverlayMenuUi.js',
  'floatingOverlayDebugUi.js',
];

function computeMediaAssetSignature(mediaDir) {
  const candidates = [
    'catRigManifest.json',
    'catRigManifest.js',
    ...RIG_PART_FILES,
    'live2dRig.js',
    ...OVERLAY_PART_FILES,
    'floatingOverlay.js',
    'menuSpec.json',
    'sharedRules.json',
    'outfitManifest.json',
    'actionTransitions.json',
    'i18n.json',
    'gemini-cat-atlas.webp',
    'gemini-cat-atlas.png',
    'prop-desk-table.webp',
    'prop-desk-table-dark.webp',
    'prop-desk-mouse.webp',
    'prop-milk-tea.webp',
    'prop-star-fish.webp',
    'prop-bug-beetle.webp',
    'prop-sleep-cap.webp',
    'prop-bell-bow.webp',
    'prop-star-hairpins.webp',
    'prop-stray-star.webp',
    'fx-pounce-paw.webp',
    'fx-heart.webp',
    'fx-sparkle.webp',
    'actions/starry-dress/roam_walk-a.webp',
    'actions/starry-dress/roam_walk-b.webp',
    'actions/starry-dress/roam_pickup.webp',
    'actions/starry-dress/roam_inspect.webp',
    'actions/starry-dress/roam_crawl_back-a.webp',
    'actions/starry-dress/roam_crawl_back-b.webp',
    'actions/starry-dress/roam_turn_hold.webp',
  ];
  return candidates
    .map((rel) => {
      const p = join(mediaDir, rel);
      try {
        if (!existsSync(p)) return `${rel}:missing`;
        const st = statSync(p);
        return `${rel}:${Math.round(st.mtimeMs)}:${st.size}`;
      } catch {
        return `${rel}:err`;
      }
    })
    .join('|');
}

export function loadOverlayAssets(mediaDir) {
  const resolvedDir = resolve(mediaDir);
  const sig = computeMediaAssetSignature(resolvedDir);
  const cached = overlayAssetsCache.get(resolvedDir);
  if (cached && cached.sig === sig) {
    return cached.assets;
  }

  const manifestJsonPath = join(resolvedDir, 'catRigManifest.json');
  const manifestJsPath = join(resolvedDir, 'catRigManifest.js');
  const manifestSrc = existsSync(manifestJsonPath)
    ? readFileSync(manifestJsonPath, 'utf8')
    : readFileSync(manifestJsPath, 'utf8');
  const manifest = existsSync(manifestJsonPath)
    ? JSON.parse(manifestSrc)
    : parseRigManifestSource(manifestSrc);
  const rigPartSrcs = RIG_PART_FILES.map((file) => {
    const p = join(resolvedDir, file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }).filter(Boolean);
  const live2dRigPath = join(resolvedDir, 'live2dRig.js');
  const live2dRigMainSrc = existsSync(live2dRigPath) ? readFileSync(live2dRigPath, 'utf8') : '';
  const live2dRigSrc = live2dRigMainSrc ? [...rigPartSrcs, live2dRigMainSrc].join('\n') : '';
  const overlayParts = OVERLAY_PART_FILES.map((file) => {
    const p = join(resolvedDir, file);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  });
  const overlayPartsSrc = overlayParts.filter(Boolean).join('\n');
  const overlaySrc = readFileSync(join(resolvedDir, 'floatingOverlay.js'), 'utf8');
  const menuSpecSrc = readFileSync(join(resolvedDir, 'menuSpec.json'), 'utf8');
  const menuSpec = JSON.parse(menuSpecSrc);
  const sharedRulesPath = join(resolvedDir, 'sharedRules.json');
  const i18nPath = join(resolvedDir, 'i18n.json');
  const sharedRules = loadJsonIfPresent(sharedRulesPath, { defaultSkin: 'grown-adult', hubPathPattern: DEFAULT_HUB_PATH_PATTERN });
  const hubRules = normalizeHubTargetRules(sharedRules?.hubTargets, sharedRules?.hubPathPattern);
  const outfitManifest = loadJsonIfPresent(join(resolvedDir, 'outfitManifest.json'), null);
  const actionTransitionsPath = join(resolvedDir, 'actionTransitions.json');
  const actionTransitionsSrc = existsSync(actionTransitionsPath) ? readFileSync(actionTransitionsPath, 'utf8') : '';
  const actionTransitions = actionTransitionsSrc ? (() => {
    try {
      const parsed = JSON.parse(actionTransitionsSrc);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
      logSwallowed('parseActionTransitions', err);
      return null;
    }
  })() : null;
  const i18n = loadJsonIfPresent(i18nPath, {});
  const webpPath = join(resolvedDir, 'gemini-cat-atlas.webp');
  const pngPath = join(resolvedDir, 'gemini-cat-atlas.png');
  const atlasRelPath = existsSync(webpPath) ? 'gemini-cat-atlas.webp' : existsSync(pngPath) ? 'gemini-cat-atlas.png' : '';
  const atlasPath = atlasRelPath ? join(resolvedDir, atlasRelPath) : '';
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
  if (actionTransitionsSrc) hash.update(actionTransitionsSrc);

  const propRelPaths = {};
  const loadOptionalProp = (propKey, baseName, fallbackNames = []) => {
    for (const candidate of [baseName, ...fallbackNames]) {
      for (const [ext, propMime] of [['.webp', 'image/webp'], ['.png', 'image/png']]) {
        const rel = `${candidate}${ext}`;
        const p = join(resolvedDir, rel);
        if (existsSync(p)) {
          try {
            const buf = readFileSync(p);
            if (buf.length > 0) {
              hash.update(buf);
              propRelPaths[propKey] = rel;
              return `data:${propMime};base64,${buf.toString('base64')}`;
            }
          } catch (err) {
            logSwallowed(`loadProp:${candidate}`, err);
          }
        }
      }
    }
    propRelPaths[propKey] = '';
    return '';
  };
  const props = {
    deskTable: loadOptionalProp('deskTable', 'prop-desk-table'),
    deskTableDark: loadOptionalProp('deskTableDark', 'prop-desk-table-dark'),
    deskMouse: loadOptionalProp('deskMouse', 'prop-desk-mouse'),
    milkTea: loadOptionalProp('milkTea', 'prop-milk-tea'),
    starFish: loadOptionalProp('starFish', 'prop-star-fish'),
    bugBeetle: loadOptionalProp('bugBeetle', 'prop-bug-beetle'),
    sleepCap: loadOptionalProp('sleepCap', 'prop-sleep-cap'),
    bellBow: loadOptionalProp('bellBow', 'prop-bell-bow'),
    starHairpins: loadOptionalProp('starHairpins', 'prop-star-hairpins'),
    strayStar: loadOptionalProp('strayStar', 'prop-stray-star'),
    fxPouncePaw: loadOptionalProp('fxPouncePaw', 'fx-pounce-paw'),
    fxHeart: loadOptionalProp('fxHeart', 'fx-heart'),
    fxSparkle: loadOptionalProp('fxSparkle', 'fx-sparkle'),
    roamWalkA: loadOptionalProp('roamWalkA', 'actions/starry-dress/roam_walk-a'),
    roamWalkB: loadOptionalProp('roamWalkB', 'actions/starry-dress/roam_walk-b'),
    roamPickup: loadOptionalProp('roamPickup', 'actions/starry-dress/roam_pickup'),
    roamInspect: loadOptionalProp('roamInspect', 'actions/starry-dress/roam_inspect'),
    roamCrawlBackA: loadOptionalProp('roamCrawlBackA', 'actions/starry-dress/roam_crawl_back-a'),
    roamCrawlBackB: loadOptionalProp('roamCrawlBackB', 'actions/starry-dress/roam_crawl_back-b'),
    roamTurnHold: loadOptionalProp('roamTurnHold', 'actions/starry-dress/roam_turn_hold'),
  };

  const bundleHash = hash.digest('hex').slice(0, 12);
  const assets = {
    manifest,
    live2dRigSrc,
    overlayPartsSrc,
    overlaySrc,
    menuSpec,
    sharedRules,
    hubRules,
    outfitManifest,
    actionTransitions,
    i18n,
    atlasDataUrl,
    atlasRelPath,
    propRelPaths,
    skins,
    props,
    bundleHash,
    atlasBytes: rawAtlas.length,
    live2dRigBytes: Buffer.byteLength(live2dRigSrc, 'utf8'),
    overlayBytes: Buffer.byteLength(overlayPartsSrc, 'utf8') + Buffer.byteLength(overlaySrc, 'utf8'),
  };
  overlayAssetsCache.set(resolvedDir, { sig, assets });
  return assets;
}

function buildSecurityGuardStmt(assets) {
  const rules = assets?.hubRules || normalizeHubTargetRules(assets?.sharedRules?.hubTargets, assets?.sharedRules?.hubPathPattern);
  const hubPattern = String(rules?.pathPattern || assets?.sharedRules?.hubPathPattern || DEFAULT_HUB_PATH_PATTERN);
  const allowedProtos = Array.isArray(rules?.allowedProtocols) && rules.allowedProtocols.length
    ? rules.allowedProtocols.map((x) => String(x).toLowerCase())
    : ['http:', 'https:'];
  const allowedHostSet = new Set(
    (Array.isArray(rules?.allowedHostnames) && rules.allowedHostnames.length
      ? rules.allowedHostnames
      : ['127.0.0.1', 'localhost', '[::1]']
    ).map((x) => String(x).toLowerCase()),
  );
  if (allowedHostSet.has('[::1]')) allowedHostSet.add('::1');
  const rootPaths = Array.isArray(rules?.rootPaths) && rules.rootPaths.length
    ? rules.rootPaths
    : ['/', '/index.html'];
  return `if(globalThis!==globalThis.top)return;const __gcpLoc=globalThis.location;if(!__gcpLoc)return;const __gcpProto=String(__gcpLoc.protocol||'').toLowerCase(),__gcpHost=String(__gcpLoc.hostname||'').toLowerCase();if(!${JSON.stringify(allowedProtos)}.includes(__gcpProto)||!${JSON.stringify([...allowedHostSet])}.includes(__gcpHost))return;const p=String(__gcpLoc.pathname||'/');const isRoot=${JSON.stringify(rootPaths)}.includes(p);if(!new RegExp(${JSON.stringify(hubPattern)}).test(p)&&!isRoot)return;`;
}

function buildSanitizedBootstrapPayload(assets, bootPayload = {}, { preferMediaUrls = false } = {}) {
  // S2: NEVER inject apiToken/sidecarToken into any browser execution context (main or isolated).
  const safePayload = { ...(bootPayload && typeof bootPayload === 'object' ? bootPayload : {}) };
  delete safePayload.apiToken;
  delete safePayload.sidecarToken;

  const rawApiBase = String(
    safePayload.apiBase ||
    (safePayload.sidecarPort ? `http://127.0.0.1:${safePayload.sidecarPort}` : ''),
  ).replace(/\/+$/, '');
  const safeApiBase = /^http:\/\/127\.0\.0\.1:\d+$/.test(rawApiBase) ? rawApiBase : '';
  const mediaBaseUrl = safeApiBase ? `${safeApiBase}/media` : '';
  const versionQs = assets.bundleHash ? `?v=${encodeURIComponent(assets.bundleHash)}` : '';
  const atlasUrl = mediaBaseUrl && assets.atlasRelPath ? `${mediaBaseUrl}/${assets.atlasRelPath}${versionQs}` : '';
  const propUrls = {};
  if (mediaBaseUrl && assets.propRelPaths && typeof assets.propRelPaths === 'object') {
    for (const [k, rel] of Object.entries(assets.propRelPaths)) {
      propUrls[k] = rel ? `${mediaBaseUrl}/${rel}${versionQs}` : '';
    }
  }
  const useMediaUrls = Boolean(preferMediaUrls && atlasUrl);

  // Deduplicate base64 atlas and manifest: top-level manifest/atlasDataUrl are canonical.
  const dedupedSkins = {};
  for (const skinId of Object.keys(assets.skins || { 'grown-adult': {} })) {
    dedupedSkins[skinId] = {};
  }
  const payload = {
    ...safePayload,
    ...(safeApiBase ? { apiBase: safeApiBase, mediaBaseUrl } : {}),
    ...(atlasUrl ? { atlasUrl, propUrls } : {}),
    manifest: assets.manifest,
    atlasDataUrl: useMediaUrls ? '' : assets.atlasDataUrl,
    skins: Object.keys(dedupedSkins).length ? dedupedSkins : { 'grown-adult': {} },
    props: useMediaUrls
      ? {}
      : (assets.props || {
          deskMouse: '',
          roamWalkA: '',
          roamWalkB: '',
          roamPickup: '',
          roamInspect: '',
        }),
    menuSpec: assets.menuSpec,
    sharedRules: assets.sharedRules || null,
    outfitManifest: assets.outfitManifest || null,
    actionTransitions: assets.actionTransitions || null,
    i18n: assets.i18n || null,
    isOwnerMachine: safePayload.isOwnerMachine === true,
    bundleHash: assets.bundleHash,
  };
  return { payload, useMediaUrls };
}

export function buildOverlayLoaderSource(assets) {
  const guard = buildSecurityGuardStmt(assets);
  return `(()=>{${guard}try{globalThis.__geminiCatHost?.(JSON.stringify({type:'overlay.requestBootstrap'}))}catch{}})();`;
}

export function buildOverlayBootstrapChunks(assets, bootPayload = {}, { preferMediaUrls = false } = {}) {
  const guard = buildSecurityGuardStmt(assets);
  const { payload, useMediaUrls } = buildSanitizedBootstrapPayload(assets, bootPayload, { preferMediaUrls });
  const chunks = [];
  if (useMediaUrls) {
    chunks.push({
      id: 'bootstrap',
      source: `(()=>{${guard}globalThis.__GEMINI_CAT_BOOTSTRAP__=${JSON.stringify(payload)};})();`,
    });
  } else {
    const inlineAtlas = payload.atlasDataUrl || '';
    const inlineProps = payload.props && typeof payload.props === 'object' ? payload.props : {};
    const leanPayload = { ...payload, atlasDataUrl: '', props: {} };
    chunks.push({
      id: 'bootstrap',
      source: `(()=>{${guard}globalThis.__GEMINI_CAT_BOOTSTRAP__=${JSON.stringify(leanPayload)};})();`,
    });
    if (inlineAtlas) {
      chunks.push({
        id: 'atlas',
        source: `(()=>{${guard}if(globalThis.__GEMINI_CAT_BOOTSTRAP__)globalThis.__GEMINI_CAT_BOOTSTRAP__.atlasDataUrl=${JSON.stringify(inlineAtlas)};})();`,
      });
    }
    const propEntries = Object.entries(inlineProps).filter(([, v]) => Boolean(v));
    if (propEntries.length > 0) {
      let cur = {};
      let curBytes = 0;
      let idx = 0;
      const flushProps = () => {
        if (Object.keys(cur).length === 0) return;
        chunks.push({
          id: `props-${++idx}`,
          source: `(()=>{${guard}if(globalThis.__GEMINI_CAT_BOOTSTRAP__)Object.assign(globalThis.__GEMINI_CAT_BOOTSTRAP__.props,${JSON.stringify(cur)});})();`,
        });
        cur = {};
        curBytes = 0;
      };
      for (const [k, v] of propEntries) {
        const entryBytes = Buffer.byteLength(String(v), 'utf8') + k.length + 8;
        if (curBytes > 0 && curBytes + entryBytes > 400 * 1024) flushProps();
        cur[k] = v;
        curBytes += entryBytes;
      }
      flushProps();
    }
  }
  if (assets.live2dRigSrc) {
    chunks.push({
      id: 'rig',
      source: `(()=>{${guard}${assets.live2dRigSrc}\n})();`,
    });
  }
  if (assets.overlayPartsSrc) {
    chunks.push({
      id: 'parts',
      source: `(()=>{${guard}${assets.overlayPartsSrc}\n})();`,
    });
  }
  chunks.push({
    id: 'overlay',
    source: `(()=>{${guard}${assets.overlaySrc}\n})();`,
  });
  const loaderSource = buildOverlayLoaderSource(assets);
  const sizes = chunks.map((c) => Buffer.byteLength(c.source, 'utf8'));
  return {
    loaderSource,
    loaderBytes: Buffer.byteLength(loaderSource, 'utf8'),
    chunks,
    useMediaUrls,
    maxChunkBytes: sizes.reduce((m, v) => Math.max(m, v), 0),
    totalBytes: sizes.reduce((s, v) => s + v, 0),
  };
}

export function buildOverlayBootstrapSource(assets, bootPayload = {}, { preferMediaUrls = false } = {}) {
  const guard = buildSecurityGuardStmt(assets);
  const { payload } = buildSanitizedBootstrapPayload(assets, bootPayload, { preferMediaUrls });
  const bootstrapJson = JSON.stringify(payload);
  return `(()=>{${guard}globalThis.__GEMINI_CAT_BOOTSTRAP__=${bootstrapJson};\n${assets.live2dRigSrc ? `${assets.live2dRigSrc}\n` : ''}${assets.overlayPartsSrc ? `${assets.overlayPartsSrc}\n` : ''}${assets.overlaySrc}\n})();`;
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
  workspaceRoots = [],
  env = process.env,
  autoStart = true,
  onIncompleteTasksChanged,
  onRoadmapChanged,
  getApiConfig,
  getAgentState,
  getQuotaSnapshot,
  getLastRunUsage,
  getOwnerStyle,
  getRoadmaps,
  isOwnerMachine: ownerMachineOverride,
} = {}) {
  const ownerMachineVerified =
    typeof ownerMachineOverride === 'boolean'
      ? ownerMachineOverride
      : typeof ownerMachineOverride === 'function'
        ? Boolean(ownerMachineOverride())
        : checkIsOwnerMachine();
  let assets = loadOverlayAssets(mediaDir);
  const roadmapOpts = { extraRoots: Array.isArray(workspaceRoots) ? workspaceRoots : [] };
  const defaultScale =
    Number.isFinite(Number(assets.sharedRules?.defaultScale)) && Number(assets.sharedRules.defaultScale) > 0
      ? Number(assets.sharedRules.defaultScale)
      : 0.9;
  const statePath = join(dataDir, 'overlay-state.json'), statusPath = join(dataDir, 'overlay-status.json');
  const overlayState = {
    x: null, y: null, scale: defaultScale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale100Migrated: true, scale09Migrated: true, scale110Migrated: true, skin: 'grown-adult', outfit: 'starry-dress', autoIdleRoam: true, autoComposerRoam: true, mouseTracking: true, language: 'auto', bubbleVisible: true, lastFishMilestoneTier: 0, expressionOverride: '', framing: 'full', keyHudMode: 'desk', speedUnit: 'wpm', locked: false,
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
      if (overlayState.speedUnit !== 'cpm' && overlayState.speedUnit !== 'wpm') {
        overlayState.speedUnit = 'wpm';
        migratedSavedState = true;
      }
    }
  } catch (err) {
    logSwallowed('loadState', err);
  }

  let started = false;
  const clients = new Map();
  const targetBackoff = new Map();
  let lastInjectMetrics = {
    loaderBytes: 0,
    maxChunkBytes: 0,
    totalInjectedBytes: 0,
    chunkCount: 0,
    preferMediaUrls: false,
    doubleSendEliminated: true,
  };
  let stopped = false, polling = false, lastError = '', lastStatusDigest = '', timer = null;
  let latestClientStatus = { mounted: false, atlasLoaded: false, version: PKG_VERSION, theme: 'light-gemini' };
  let typingStats = loadTypingStats(dataDir);

  const persistState = (patch = null) => {
    try {
      withFileLockSync(statePath, () => {
        let onDisk = {};
        try {
          if (existsSync(statePath)) onDisk = JSON.parse(readFileSync(statePath, 'utf8')) || {};
        } catch (err) {
          logSwallowed('readStateForMerge', err);
        }
        const delta = patch && typeof patch === 'object' ? patch : overlayState;
        const merged = {
          ...onDisk,
          ...delta,
          lifetimeTokens: Math.max(Number(onDisk.lifetimeTokens) || 0, Number(overlayState.lifetimeTokens) || 0),
        };
        if (delta !== overlayState && Array.isArray(overlayState.countedEventIds)) {
          const seen = new Set(Array.isArray(onDisk.countedEventIds) ? onDisk.countedEventIds : []);
          for (const eid of overlayState.countedEventIds) seen.add(eid);
          merged.countedEventIds = [...seen].slice(-500);
        }
        Object.assign(overlayState, merged);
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
  const buildStatusPayload = () => {
    const apiCfg = typeof getApiConfig === 'function' ? (getApiConfig() || {}) : {};
    const sidecarPort = Number.isInteger(Number(apiCfg.sidecarPort)) && Number(apiCfg.sidecarPort) > 0
      ? Number(apiCfg.sidecarPort)
      : undefined;
    const apiBase = typeof apiCfg.apiBase === 'string' && apiCfg.apiBase.startsWith('http://127.0.0.1:')
      ? apiCfg.apiBase
      : (sidecarPort ? `http://127.0.0.1:${sidecarPort}` : undefined);
    // Expose loopback port/base for desktop pet discovery, never write apiToken into overlay-status.json.
    return {
      attachedCount: clients.size,
      version: PKG_VERSION,
      theme: 'light-gemini',
      ...(sidecarPort ? { sidecarPort } : {}),
      ...(apiBase ? { apiBase } : {}),
      ...latestClientStatus,
      atlasSize: assets.manifest.atlasSize || null,
      atlasBytes: assets.atlasBytes,
      live2dRigBytes: assets.live2dRigBytes,
      overlayBytes: assets.overlayBytes,
      ...lastInjectMetrics,
      ...(lastError ? { lastError } : {}),
    };
  };
  function flushStatusFile(force = false) {
    const core = buildStatusPayload();
    const digest = JSON.stringify(core);
    if (!force && digest === lastStatusDigest) return;
    lastStatusDigest = digest;
    try {
      if (force) {
        writeJsonAtomicSync(statusPath, { ...core, updatedAt: Date.now() });
      } else {
        writeJsonCoalesced(statusPath, () => ({ ...core, updatedAt: Date.now() }), { minIntervalMs: 300 });
      }
    } catch (err) {
      logSwallowed('flushStatusFile', err);
    }
  }

  function refreshTelemetryState() {
    const taskData = readTaskEvents(dataDir);
    if (syncLifetimeTokens(taskData, overlayState).changed) {
      persistState({ lifetimeTokens: overlayState.lifetimeTokens, countedEventIds: overlayState.countedEventIds });
    }
    return { initialEvent: pickLatestMeaningfulEvent(taskData), todaySummary: summarizeTodayTasks(taskData) };
  }

  async function evalInIsolated(entry, expression, opts = {}) {
    if (!entry || !Number.isInteger(entry.isolatedContextId)) return null;
    return entry.client.send('Runtime.evaluate', {
      expression,
      contextId: entry.isolatedContextId,
      ...opts,
    });
  }

  async function probeLoopbackMediaAllowed(entry, apiBase, bundleHash) {
    if (!apiBase || !Number.isInteger(entry.isolatedContextId)) return false;
    const probeUrl = `${apiBase}/media/sharedRules.json?v=${encodeURIComponent(bundleHash || '1')}`;
    const expr = `(async () => {
      try {
        const baseOrigin = ${JSON.stringify(apiBase)};
        const metas = [...document.querySelectorAll('meta[http-equiv]')].filter((m) => String(m.getAttribute('http-equiv') || '').toLowerCase() === 'content-security-policy');
        const allowsSrc = (policy, directive) => {
          const parts = policy.split(';').map((s) => s.trim()).filter(Boolean);
          const find = (name) => parts.find((p) => p.toLowerCase().startsWith(name + ' ') || p.toLowerCase() === name);
          const raw = find(directive) || find('default-src');
          if (!raw) return true;
          const tokens = raw.split(/\\s+/).slice(1).map((t) => t.toLowerCase());
          return tokens.some((t) => t === '*' || t === 'http:' || t === baseOrigin.toLowerCase() || t === 'http://127.0.0.1:*');
        };
        for (const m of metas) {
          const c = String(m.getAttribute('content') || '');
          if (!allowsSrc(c, 'img-src') || !allowsSrc(c, 'connect-src')) return false;
        }
        const res = await fetch(${JSON.stringify(probeUrl)}, { method: 'HEAD', mode: 'cors' });
        return Boolean(res && res.ok);
      } catch {
        return false;
      }
    })()`;
    try {
      const res = await evalInIsolated(entry, expr, { awaitPromise: true, returnByValue: true });
      return res?.result?.value === true;
    } catch {
      return false;
    }
  }

  async function handleRpcApiRequest(entry, msg) {
    const reqId = typeof msg?.reqId === 'string' && msg.reqId.length > 0 && msg.reqId.length <= 64 ? msg.reqId : '';
    if (!reqId) return;
    const sendReply = (reply) => {
      const expr = `try{globalThis.__geminiCatReceive?.(${JSON.stringify({ type: 'api.response', reqId, ...reply })})}catch{}`;
      void evalInIsolated(entry, expr).catch(() => {});
    };
    const method = String(msg?.method || 'GET').toUpperCase();
    const reqPath = String(msg?.path || '');
    if (method !== 'GET' && method !== 'POST') {
      sendReply({ ok: false, status: 405, data: null, error: 'method_not_allowed' });
      return;
    }
    if (!RPC_API_PATH_RE.test(reqPath) || reqPath.includes('..') || reqPath.includes('//') || reqPath.includes('\\')) {
      sendReply({ ok: false, status: 400, data: null, error: 'invalid_api_path' });
      return;
    }
    if (!isRpcApiRequestAllowed(method, reqPath)) {
      sendReply({ ok: false, status: 403, data: null, error: 'rpc_route_forbidden' });
      return;
    }
    const apiCfg = typeof getApiConfig === 'function' ? (getApiConfig() || {}) : {};
    const apiBase = String(apiCfg.apiBase || '').replace(/\/+$/, '');
    const apiToken = String(apiCfg.apiToken || '');
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(apiBase) || !apiToken) {
      sendReply({ ok: false, status: 503, data: null, error: 'sidecar_unavailable' });
      return;
    }
    let bodyStr;
    if (method === 'POST' && msg.body !== undefined) {
      try {
        bodyStr = JSON.stringify(msg.body);
      } catch {
        sendReply({ ok: false, status: 400, data: null, error: 'invalid_body' });
        return;
      }
      if (Buffer.byteLength(bodyStr, 'utf8') > MAX_RPC_BODY_BYTES) {
        sendReply({ ok: false, status: 413, data: null, error: 'body_too_large' });
        return;
      }
    }
    try {
      const res = await fetch(`${apiBase}${reqPath}`, {
        method,
        headers: {
          'X-Sidecar-Token': apiToken,
          ...(bodyStr !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(bodyStr !== undefined ? { body: bodyStr } : {}),
        signal: AbortSignal.timeout(15000),
      });
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = text; }
      sendReply({ ok: res.ok, status: res.status, data, ...(res.ok ? {} : { error: data?.error || `HTTP ${res.status}` }) });
    } catch (err) {
      sendReply({ ok: false, status: 502, data: null, error: err?.message || 'rpc_fetch_failed' });
    }
  }

  async function injectOverlayIntoEntry(entry) {
    if (!entry || entry.bootstrapInFlight || !Number.isInteger(entry.isolatedContextId)) return;
    entry.bootstrapInFlight = true;
    try {
      assets = loadOverlayAssets(mediaDir);
      const { initialEvent, todaySummary } = refreshTelemetryState();
      const initialIncomplete = filterIncompleteTasksForConversation(
        readIncompleteTasks(dataDir).items,
        initialEvent?.conversationId || '',
      );
      const apiCfg = typeof getApiConfig === 'function' ? (getApiConfig() || {}) : {};
      const safeApiCfg = {
        ...(apiCfg.sidecarPort ? { sidecarPort: apiCfg.sidecarPort } : {}),
        ...(apiCfg.apiBase ? { apiBase: apiCfg.apiBase } : {}),
        rpcMode: 'isolated-bridge',
      };
      const preferMediaUrls = await probeLoopbackMediaAllowed(entry, safeApiCfg.apiBase, assets.bundleHash);
      const initialAgentState = typeof getAgentState === 'function' ? getAgentState() : null;
      const initialQuota = typeof getQuotaSnapshot === 'function' ? getQuotaSnapshot() : null;
      const initialLastRunUsage = typeof getLastRunUsage === 'function' ? getLastRunUsage() : null;
      const initialOwnerStyle = typeof getOwnerStyle === 'function' ? getOwnerStyle() : null;
      const initialRoadmaps = typeof getRoadmaps === 'function' ? getRoadmaps() : listRoadmaps(dataDir, roadmapOpts);
      const bundle = buildOverlayBootstrapChunks(
        assets,
        {
          ...safeApiCfg,
          initialState: { ...overlayState, incompleteTasks: initialIncomplete },
          initialEvent,
          initialAgentState,
          initialQuota,
          initialLastRunUsage,
          initialOwnerStyle,
          initialRoadmaps,
          todaySummary,
          initialTypingStats: ensureTodayBucket(typingStats),
          isOwnerMachine: ownerMachineVerified,
          skipEntrance: false,
        },
        { preferMediaUrls },
      );
      if (!entry.scriptIdentifier) {
        const added = await entry.client.send('Page.addScriptToEvaluateOnNewDocument', {
          source: bundle.loaderSource,
          worldName: ISOLATED_WORLD_NAME,
        });
        if (added?.identifier) entry.scriptIdentifier = String(added.identifier);
      }
      for (const chunk of bundle.chunks) {
        const evalRes = await evalInIsolated(entry, chunk.source);
        if (evalRes?.exceptionDetails) {
          throw new Error(evalRes.exceptionDetails.text || `Overlay chunk ${chunk.id} evaluation exception`);
        }
      }
      entry.injectedBundleHash = assets.bundleHash;
      entry.bootstrappedContextId = entry.isolatedContextId;
      lastInjectMetrics = {
        loaderBytes: bundle.loaderBytes,
        maxChunkBytes: bundle.maxChunkBytes,
        totalInjectedBytes: bundle.totalBytes,
        chunkCount: bundle.chunks.length,
        preferMediaUrls: bundle.useMediaUrls,
        doubleSendEliminated: true,
      };
      lastError = '';
      flushStatusFile(true);
    } finally {
      entry.bootstrapInFlight = false;
    }
  }

  async function recoverIsolatedWorld(targetId, entry) {
    if (!entry || entry.recovering) return;
    entry.recovering = true;
    try {
      const frameTree = await entry.client.send('Page.getFrameTree');
      const frameId = frameTree?.frameTree?.frame?.id || entry.frameId;
      if (!frameId) throw new Error('Main frameId unavailable during recovery');
      entry.frameId = frameId;
      const worldRes = await entry.client.send('Page.createIsolatedWorld', {
        frameId,
        worldName: ISOLATED_WORLD_NAME,
        grantUniveralAccess: false,
      });
      if (!Number.isInteger(worldRes?.executionContextId)) {
        throw new Error('Recovery failed to create isolated context');
      }
      entry.isolatedContextId = worldRes.executionContextId;
      entry.contextLostAt = null;
      entry.recoveryAttempts = 0;
      await injectOverlayIntoEntry(entry);
    } catch (err) {
      logSwallowed('recoverIsolatedWorld', err);
      entry.recoveryAttempts = (entry.recoveryAttempts || 0) + 1;
      if (entry.recoveryAttempts >= 2) {
        if (clients.get(targetId) === entry) clients.delete(targetId);
        entry.client.close();
        targetBackoff.set(targetId, {
          attempts: 1,
          nextRetryAt: Date.now() + computeTargetBackoffMs(1),
          lastError: err?.message || String(err),
        });
      }
    } finally {
      entry.recovering = false;
    }
  }

  async function attachTarget(target) {
    if (clients.has(target.id)) return;
    const client = await connectCdpSocket(target.webSocketDebuggerUrl);
    const entry = {
      client,
      url: target.url,
      endpoint: target.webSocketDebuggerUrl,
      scriptIdentifier: '',
      frameId: '',
      isolatedContextId: null,
      contextLostAt: null,
      recoveryAttempts: 0,
      recovering: false,
      bootstrappedContextId: null,
      bootstrapInFlight: false,
      injectedBundleHash: '',
    };
    clients.set(target.id, entry);
    client.socket.addEventListener('close', () => {
      if (clients.get(target.id) === entry) {
        clients.delete(target.id);
        flushStatusFile(true);
      }
    });
    client.onEvent((evt) => {
      if (evt.method === 'Runtime.executionContextCreated') {
        const ctx = evt.params?.context;
        if (
          ctx &&
          ctx.name === ISOLATED_WORLD_NAME &&
          ctx.auxData?.type === 'isolated' &&
          (!entry.frameId || !ctx.auxData?.frameId || ctx.auxData.frameId === entry.frameId)
        ) {
          entry.isolatedContextId = ctx.id;
          entry.contextLostAt = null;
          entry.recoveryAttempts = 0;
        }
        return;
      }
      if (evt.method === 'Runtime.executionContextDestroyed') {
        if (evt.params?.executionContextId === entry.isolatedContextId) {
          entry.isolatedContextId = null;
          entry.contextLostAt = Date.now();
          entry.bootstrappedContextId = null;
        }
        return;
      }
      if (evt.method === 'Runtime.executionContextsCleared') {
        entry.isolatedContextId = null;
        entry.contextLostAt = Date.now();
        entry.bootstrappedContextId = null;
        return;
      }
      if (evt.method !== 'Runtime.bindingCalled' || evt.params?.name !== '__geminiCatHost') return;
      if (entry.isolatedContextId != null && evt.params?.executionContextId !== undefined && evt.params.executionContextId !== entry.isolatedContextId) {
        return;
      }
      try {
        const msg = JSON.parse(evt.params.payload || '{}');
        if (msg.type === 'overlay.requestBootstrap') {
          if (Number.isInteger(evt.params?.executionContextId)) {
            entry.isolatedContextId = evt.params.executionContextId;
            entry.contextLostAt = null;
          }
          if (entry.bootstrappedContextId !== entry.isolatedContextId || entry.injectedBundleHash !== assets.bundleHash) {
            void injectOverlayIntoEntry(entry).catch((err) => {
              lastError = err?.message || String(err);
              logSwallowed('requestBootstrap', err);
            });
          }
          return;
        }
        if (msg.type === 'api.request') {
          void handleRpcApiRequest(entry, msg);
          return;
        }
        if (msg.type === 'state.save' && msg.patch) {
          const patch = sanitizeOverlayStatePatch(msg.patch);
          if (Object.keys(patch).length > 0) {
            Object.assign(overlayState, patch);
            persistState(patch);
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
        else if (msg.type === 'roadmap.refresh') {
          const payload = typeof getRoadmaps === 'function' ? getRoadmaps() : listRoadmaps(dataDir, roadmapOpts);
          broadcast({ type: 'roadmap-update', ...payload });
        }
        else if (msg.type === 'roadmap.upsert' && msg.projectId && msg.item) {
          const payload = upsertRoadmapItem(dataDir, { projectId: msg.projectId, item: msg.item }, roadmapOpts);
          broadcast({ type: 'roadmap-update', ...payload });
          onRoadmapChanged?.(payload);
        }
        else if (msg.type === 'roadmap.status' && msg.projectId && msg.id) {
          const payload = setRoadmapItemStatus(dataDir, { projectId: msg.projectId, id: msg.id, status: msg.status }, roadmapOpts);
          broadcast({ type: 'roadmap-update', ...payload });
          onRoadmapChanged?.(payload);
        }
        else if (msg.type === 'roadmap.delete' && msg.projectId && msg.id) {
          const payload = deleteRoadmapItem(dataDir, { projectId: msg.projectId, id: msg.id }, roadmapOpts);
          broadcast({ type: 'roadmap-update', ...payload });
          onRoadmapChanged?.(payload);
        }
        else if (msg.type === 'roadmap.register' && msg.path) {
          const payload = registerRoadmapRoot(dataDir, msg.path, { ...roadmapOpts, requireAllowlist: true });
          broadcast({ type: 'roadmap-update', ...payload });
          onRoadmapChanged?.(payload);
        }
        else if (msg.type === 'roadmap.exportMd' && msg.projectId) {
          exportRoadmapMarkdown(dataDir, { projectId: msg.projectId }, roadmapOpts);
        }
        else if (typeof msg.type === 'string' && msg.type.startsWith('debug.')) {
          if (!ownerMachineVerified) return;
          if (msg.type === 'debug.transition' && msg.from && msg.to) {
            broadcast({
              type: 'debug_transition',
              from: String(msg.from),
              to: String(msg.to),
              dwellMs: Number.isFinite(Number(msg.dwellMs)) ? Math.max(0, Math.min(10000, Math.round(Number(msg.dwellMs)))) : 800,
              speed: Number.isFinite(Number(msg.speed)) ? Math.max(0.1, Math.min(2, Number(msg.speed))) : 1,
              ts: Date.now(),
            });
          } else if (msg.type === 'debug.reset') {
            broadcast({ type: 'debug_reset', ts: Date.now() });
          }
        }
        else if (msg.type === 'overlay.status') { latestClientStatus = msg; flushStatusFile(); }
      } catch (err) {
        logSwallowed('bindingMessage', err);
      }
    });

    try {
      await client.send('Runtime.enable');
      await client.send('Page.enable');
      const frameTree = await client.send('Page.getFrameTree');
      const frameId = frameTree?.frameTree?.frame?.id;
      if (!frameId) throw new Error('Main frameId unavailable');
      entry.frameId = frameId;
      // S2: Create dedicated isolated world and scope binding + bootstrap strictly inside it.
      const worldRes = await client.send('Page.createIsolatedWorld', {
        frameId,
        worldName: ISOLATED_WORLD_NAME,
        grantUniveralAccess: false,
      });
      if (!Number.isInteger(worldRes?.executionContextId)) {
        throw new Error('Failed to create isolated overlay execution context');
      }
      entry.isolatedContextId = worldRes.executionContextId;
      await client.send('Runtime.addBinding', {
        name: '__geminiCatHost',
        executionContextName: ISOLATED_WORLD_NAME,
      });
      await injectOverlayIntoEntry(entry);
      targetBackoff.delete(target.id);
    } catch (err) {
      if (entry.scriptIdentifier) {
        void client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.scriptIdentifier }).catch(() => {});
      }
      void client.send('Runtime.removeBinding', { name: '__geminiCatHost' }).catch(() => {});
      if (clients.get(target.id) === entry) clients.delete(target.id);
      client.close();
      throw err;
    }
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
      const targets = await res.json();
      const hubs = Array.isArray(targets) ? targets.filter((t) => isHubTarget(t, assets.hubRules)) : [];
      const hubIds = new Set(hubs.map((h) => h.id));
      for (const id of [...targetBackoff.keys()]) {
        if (!hubIds.has(id)) targetBackoff.delete(id);
      }
      const nowMs = Date.now();
      for (const [id, entry] of clients.entries()) {
        const m = hubs.find((h) => h.id === id);
        if (!hubIds.has(id) || (m && m.webSocketDebuggerUrl !== entry.endpoint)) {
          entry.client.close();
          clients.delete(id);
          continue;
        }
        if (entry.isolatedContextId === null && entry.contextLostAt !== null && nowMs - entry.contextLostAt >= ISOLATED_WORLD_GRACE_MS) {
          await recoverIsolatedWorld(id, entry);
        }
      }
      for (const hub of hubs) {
        if (clients.has(hub.id)) continue;
        const bo = targetBackoff.get(hub.id);
        if (bo && nowMs < bo.nextRetryAt) continue;
        await attachTarget(hub).catch((e) => {
          const msg = e?.message || String(e);
          const attempts = (bo?.attempts || 0) + 1;
          targetBackoff.set(hub.id, {
            attempts,
            nextRetryAt: Date.now() + computeTargetBackoffMs(attempts),
            lastError: msg,
          });
          lastError = msg;
        });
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
      persistState({ lifetimeTokens: overlayState.lifetimeTokens, countedEventIds: overlayState.countedEventIds });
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
    for (const entry of clients.values()) {
      if (Number.isInteger(entry.isolatedContextId)) {
        void evalInIsolated(entry, expr).catch(() => {});
      }
    }
  }

  function dispose() {
    stopped = true;
    if (timer) clearTimeout(timer);
    flushCoalescedJsonWrites(statusPath);
    for (const entry of clients.values()) {
      if (entry.scriptIdentifier) {
        void entry.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.scriptIdentifier }).catch(() => {});
      }
      void entry.client.send('Runtime.removeBinding', { name: '__geminiCatHost' }).catch(() => {});
      if (Number.isInteger(entry.isolatedContextId)) {
        void evalInIsolated(entry, 'try{globalThis.__geminiCatOverlay?.dispose?.()}catch{}').catch(() => {});
      }
      setTimeout(() => entry.client.close(), 40);
    }
    clients.clear();
  }

  function start() {
    if (started || stopped) return;
    started = true;
    flushStatusFile(true);
    void pollOnce();
  }

  function getAllowedOrigins() {
    const out = new Set();
    for (const entry of clients.values()) {
      try {
        const u = new URL(entry.url || '');
        if ((u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) {
          out.add(u.origin);
        }
      } catch {}
    }
    return [...out];
  }

  async function focusConversation(conversationId) {
    const cid = String(conversationId || '').trim();
    const targetPath = cid && /^[a-zA-Z0-9_-]+$/.test(cid) ? `/c/${cid}` : '';
    let focused = false;
    for (const entry of clients.values()) {
      try {
        await entry.client.send('Page.bringToFront');
        if (targetPath) {
          await evalInIsolated(
            entry,
            `(()=>{const p=${JSON.stringify(targetPath)};if(location.pathname!==p){const a=document.querySelector('a[href*="'+p+'"]');if(a){a.click();}else{location.assign(p);}}})()`,
          );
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
  if (autoStart) start();
  return {
    start,
    broadcast,
    focusConversation,
    dispose,
    getAllowedOrigins,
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
