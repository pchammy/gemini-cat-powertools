import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const PLUGIN_DIR = process.env.GCP_PLUGIN_DIR
  ? resolve(process.env.GCP_PLUGIN_DIR)
  : process.env.ANTIGRAVITY_CONFIG_DIR
    ? join(resolve(process.env.ANTIGRAVITY_CONFIG_DIR), 'plugins', 'gemini-cat-powertools')
    : join(homedir(), '.gemini', 'config', 'plugins', 'gemini-cat-powertools');
const MEDIA_DEST = join(PLUGIN_DIR, 'media');
const SIDECAR_DIR = join(PLUGIN_DIR, 'sidecars', 'cat_panel');
const HOOKS_DIR = join(PLUGIN_DIR, 'hooks');
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const pluginVersion = String(pkg?.version || '1.0.0');
const NODE_BIN = process.execPath;

// Strictly exclude non-runtime directories and retired v4/v5 Academy/Crown/PNG artifacts
const EXCLUDED_DIRS = ['agents', 'rig-sources', 'exports'];
const isExcludedLegacyFile = (name) =>
  /academy/i.test(name) ||
  /chibi/i.test(name) ||
  /^prop-star-crown\./i.test(name) ||
  name === 'gemini-cat-atlas.png' ||
  name === 'gemini-cat-sprite.png';

function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, targetPath);
}

function copyFileAtomic(srcPath, destPath) {
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.tmp`;
  cpSync(srcPath, tmpPath);
  renameSync(tmpPath, destPath);
}

// Copy ONLY lightweight runtime media files (WebP primary, omit multi-MB legacy PNG atlas & retired Academy/Crown assets)
const RUNTIME_MEDIA = [
  'panel.html',
  'catRigManifest.js',
  'catRigManifest.json',
  'gemini-cat-atlas.webp',
  'floatingOverlayOwnerQuotaUi.js',
  'floatingOverlayTodoUi.js',
  'floatingOverlayRoadmapUi.js',
  'floatingOverlayRoam.js',
  'floatingOverlayHands.js',
  'floatingOverlayProps.js',
  'floatingOverlayPrismMenu.js',
  'floatingOverlayMenuUi.js',
  'floatingOverlayDebugUi.js',
  'floatingOverlay.js',
  'menuSpec.json',
  'sharedRules.json',
  'pricingTable.json',
  'actionTransitions.json',
  'i18n.json',
  'live2dRigCore.js',
  'live2dRigDeform.js',
  'live2dRigBackends.js',
  'live2dRig.js',
];
const OPTIONAL_MEDIA = [
  'gemini-cat-avatar.png',
  'catRigManifestJk.js',
  'catRigManifestJk.json',
  'gemini-cat-atlas-jk.webp',
  'outfitManifest.json',
  'outfit-starry-dress.webp',
  'outfit-starry-jk.webp',
  'prop-desk-table.webp',
  'prop-desk-table-dark.webp',
  'prop-bell-bow.webp',
  'prop-milk-tea.webp',
  'prop-star-fish.webp',
  'prop-bug-beetle.webp',
  'prop-sleep-cap.webp',
  'prop-desk-mouse.webp',
  'prop-star-hairpins.webp',
  'prop-stray-star.webp',
  'fx-pounce-paw.webp',
  'fx-heart.webp',
  'fx-sparkle.webp',
];

const SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms) {
  try {
    Atomics.wait(SLEEP_ARR, 0, 0, Math.max(10, Math.min(500, ms)));
  } catch {
    const end = Date.now() + Math.max(10, Math.min(500, ms));
    while (Date.now() < end) {}
  }
}

export function removeDirBestEffort(dirPath, label = dirPath, { maxRetries = 3, delayMs = 60 } = {}) {
  if (!dirPath || !existsSync(dirPath)) return true;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      rmSync(dirPath, { recursive: true, force: true });
      return true;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'ENOTEMPTY')) {
        sleepSyncMs(delayMs * (attempt + 1));
        continue;
      }
      break;
    }
  }
  console.warn(`[deploy:agy] Warning: could not remove ${label} (${dirPath}): ${lastErr?.message || lastErr}`);
  return false;
}

export function buildHooksManifest(env = process.env) {
  const hookNodeBin = String(env.GCP_HOOK_NODE_BIN || '').trim() || 'node';
  const quotedHookNode =
    hookNodeBin.includes(' ') && !hookNodeBin.startsWith('"') ? `"${hookNodeBin}"` : hookNodeBin;
  // hooks.json runs via `cmd /c` (Windows) or `sh -c` (Unix) with cwd = plugin root,
  // so portable `node` avoids baking machine-specific absolute paths into hooks.json.
  // Set GCP_HOOK_NODE_BIN explicitly if `node` is not on the host shell PATH.
  return {
    'gemini-cat-powertools-telemetry': {
      PreInvocation: [{ type: 'command', command: `${quotedHookNode} ./hooks/task-complete-hook.mjs PreInvocation`, timeout: 8 }],
      Stop: [{ type: 'command', command: `${quotedHookNode} ./hooks/task-complete-hook.mjs Stop`, timeout: 8 }],
    },
  };
}

export function buildSidecarManifest(env = process.env, fallbackNodeBin = NODE_BIN) {
  // sidecar.json launches the daemon directly without a shell; GUI apps may launch
  // without the user's shell PATH, so default to process.execPath unless overridden.
  const sidecarNodeBin = String(env.GCP_SIDECAR_NODE_BIN || '').trim() || fallbackNodeBin;
  return {
    command: sidecarNodeBin,
    args: ['server.mjs'],
    env: { NODE_USE_ENV_PROXY: '0' },
    restart_policy: 'always',
    display_name: 'Gemini 娘伴侣',
    description: 'Headless background host for the Antigravity in-page floating Gemini Cat overlay, fused gaming-desk KeyViewer, typing frequency stats, and automatic USD cost bubbles.',
    has_web_ui: false,
    agent_permissions: { allows_user_interactions: false },
  };
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isDirectRun) {
  for (const excludedDir of EXCLUDED_DIRS) {
    rmSync(join(PLUGIN_DIR, excludedDir), { recursive: true, force: true });
  }
  if (existsSync(PLUGIN_DIR)) {
    for (const entry of readdirSync(PLUGIN_DIR)) {
      if (isExcludedLegacyFile(entry)) {
        rmSync(join(PLUGIN_DIR, entry), { recursive: true, force: true });
      }
    }
  }
  if (existsSync(SIDECAR_DIR)) {
    for (const entry of readdirSync(SIDECAR_DIR)) {
      if (isExcludedLegacyFile(entry)) {
        rmSync(join(SIDECAR_DIR, entry), { recursive: true, force: true });
      }
    }
  }

  mkdirSync(join(PLUGIN_DIR, 'assets'), { recursive: true });
  mkdirSync(SIDECAR_DIR, { recursive: true });
  mkdirSync(HOOKS_DIR, { recursive: true });

  // Strictly valid plugin.json fields only (no agents/ folder to avoid 4x quota!)
  const pluginManifest = {
    name: 'gemini-cat-powertools',
    displayName: 'Gemini Cat PowerTools',
    version: pluginVersion,
    description:
      'Headless in-page floating Gemini 娘 (Gemini Cat) companion inside Antigravity with fused gaming-desk keyboard, agent state indicator, quota ring, typing statistics, and USD bubbles.',
    logo: 'assets/icon-128.png',
  };

  writeFileAtomic(join(PLUGIN_DIR, 'plugin.json'), JSON.stringify(pluginManifest, null, 2) + '\n');
  writeFileAtomic(join(PLUGIN_DIR, 'hooks.json'), JSON.stringify(buildHooksManifest(), null, 2) + '\n');
  writeFileAtomic(join(SIDECAR_DIR, 'sidecar.json'), JSON.stringify(buildSidecarManifest(), null, 2) + '\n');

  const icon128Src = join(REPO_ROOT, 'assets', 'icon-128.png');
  if (existsSync(icon128Src)) {
    copyFileAtomic(icon128Src, join(PLUGIN_DIR, 'assets', 'icon-128.png'));
  }
  rmSync(join(PLUGIN_DIR, 'assets', 'logo.svg'), { force: true });

  // Stage media into a sibling temp directory, verify required files, then swap to avoid 404 windows.
  const stamp = `${process.pid}.${Date.now()}`;
  const mediaStage = join(PLUGIN_DIR, `media.__staging.${stamp}`);
  const mediaBackup = join(PLUGIN_DIR, `media.__backup.${stamp}`);
  removeDirBestEffort(mediaStage, 'stale media staging dir');
  mkdirSync(mediaStage, { recursive: true });
  let swapped = false;
  try {
    for (const file of RUNTIME_MEDIA) {
      cpSync(join(REPO_ROOT, 'media', file), join(mediaStage, file));
    }
    for (const optionalMedia of OPTIONAL_MEDIA) {
      if (isExcludedLegacyFile(optionalMedia)) continue;
      const src = join(REPO_ROOT, 'media', optionalMedia);
      if (existsSync(src)) {
        cpSync(src, join(mediaStage, optionalMedia));
      }
    }
    const actionsSrcDir = join(REPO_ROOT, 'media', 'actions');
    if (existsSync(actionsSrcDir)) {
      cpSync(actionsSrcDir, join(mediaStage, 'actions'), {
        recursive: true,
        filter: (src) => !/(?:\.tmp|\.bak|\.DS_Store|Thumbs\.db)$/i.test(basename(src)),
      });
    }
    for (const file of RUNTIME_MEDIA) {
      if (!existsSync(join(mediaStage, file))) {
        throw new Error(`Staging verification failed: missing ${file}`);
      }
    }
    const syncDirAtomic = (srcDir, dstDir) => {
      mkdirSync(dstDir, { recursive: true });
      for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
        const s = join(srcDir, entry.name);
        const d = join(dstDir, entry.name);
        if (entry.isDirectory()) {
          syncDirAtomic(s, d);
        } else {
          copyFileAtomic(s, d);
        }
      }
    };
    if (existsSync(MEDIA_DEST)) {
      try {
        renameSync(MEDIA_DEST, mediaBackup);
      } catch (swapErr) {
        if (swapErr && (swapErr.code === 'EPERM' || swapErr.code === 'EBUSY')) {
          syncDirAtomic(mediaStage, MEDIA_DEST);
          swapped = true;
        } else {
          throw swapErr;
        }
      }
    }
    if (!swapped) {
      try {
        renameSync(mediaStage, MEDIA_DEST);
      } catch (swapErr) {
        if (existsSync(mediaBackup) && !existsSync(MEDIA_DEST)) {
          renameSync(mediaBackup, MEDIA_DEST);
        }
        throw swapErr;
      }
      removeDirBestEffort(mediaBackup, 'media backup dir');
    }
    for (const staleRoam of ['roam-walk-a.webp', 'roam-walk-b.webp', 'roam-pickup.webp', 'roam-inspect.webp']) {
      rmSync(join(MEDIA_DEST, staleRoam), { force: true });
    }
  } finally {
    // Always remove staging dir (including when EPERM/EBUSY fell back to syncDirAtomic).
    removeDirBestEffort(mediaStage, 'media staging dir');
    if (swapped && existsSync(MEDIA_DEST) && existsSync(mediaBackup)) {
      removeDirBestEffort(mediaBackup, 'media backup dir');
    }
  }

  const avatarSrc = join(REPO_ROOT, 'media', 'gemini-cat-avatar.png');
  if (existsSync(avatarSrc)) {
    copyFileAtomic(avatarSrc, join(SIDECAR_DIR, 'gemini-cat-avatar.png'));
  }

  copyFileAtomic(join(REPO_ROOT, 'hooks', 'task-complete-hook.mjs'), join(HOOKS_DIR, 'task-complete-hook.mjs'));
  for (const f of [
    'atomicFs.mjs',
    'server.mjs',
    'telemetry.mjs',
    'telemetryShared.mjs',
    'telemetryState.mjs',
    'telemetryIncomplete.mjs',
    'telemetryIncompleteAnalysis.mjs',
    'featureRoadmap.mjs',
    'keyMonitor.mjs',
    'ownerMachine.mjs',
    'powertoolsUsage.mjs',
    'nativeOverlayHost.mjs',
    'typingStats.mjs',
    'ownerStyle.mjs',
    'quotaWatcher.mjs',
  ]) {
    copyFileAtomic(join(REPO_ROOT, 'sidecar', f), join(SIDECAR_DIR, f));
  }
  const popupSrc = join(REPO_ROOT, 'desktop', 'quota_bubble_popup.py');
  if (existsSync(popupSrc)) {
    copyFileAtomic(popupSrc, join(SIDECAR_DIR, 'quota_bubble_popup.py'));
  }

  console.log(`Deployed lean Antigravity plugin bundle to: ${PLUGIN_DIR}`);
}
