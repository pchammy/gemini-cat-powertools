import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const PLUGIN_DIR = join(homedir(), '.gemini', 'config', 'plugins', 'gemini-cat-powertools');
const MEDIA_DEST = join(PLUGIN_DIR, 'media');
const SIDECAR_DIR = join(PLUGIN_DIR, 'sidecars', 'cat_panel');
const HOOKS_DIR = join(PLUGIN_DIR, 'hooks');
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const pluginVersion = String(pkg?.version || '1.0.0');

// Strictly exclude non-runtime directories and retired v4/v5 Academy/Crown/PNG artifacts
const EXCLUDED_DIRS = ['agents', 'rig-sources', 'exports'];
const isExcludedLegacyFile = (name) =>
  /academy/i.test(name) ||
  /chibi/i.test(name) ||
  /^prop-star-crown\./i.test(name) ||
  name === 'gemini-cat-atlas.png' ||
  name === 'gemini-cat-sprite.png';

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
rmSync(MEDIA_DEST, { recursive: true, force: true });
mkdirSync(MEDIA_DEST, { recursive: true });
mkdirSync(SIDECAR_DIR, { recursive: true });
mkdirSync(HOOKS_DIR, { recursive: true });

// Strictly valid plugin.json fields only (no agents/ folder to avoid 4x quota!)
const pluginManifest = {
  name: 'gemini-cat-powertools',
  displayName: 'Gemini Cat PowerTools',
  version: pluginVersion,
  description:
    'Headless in-page floating Gemini 娘 (Gemini Cat) companion inside Antigravity with fused gaming-desk keyboard, agent state indicator, quota ring, typing statistics, and USD bubbles.',
  logo: 'assets/logo.svg',
};

const hooksManifest = {
  'gemini-cat-powertools-telemetry': {
    PreInvocation: [{ type: 'command', command: 'node ./hooks/task-complete-hook.mjs PreInvocation', timeout: 5 }],
    Stop: [{ type: 'command', command: 'node ./hooks/task-complete-hook.mjs Stop', timeout: 5 }],
  },
};

const sidecarManifest = {
  command: 'node',
  args: ['server.mjs'],
  env: { NODE_USE_ENV_PROXY: '0' },
  restart_policy: 'always',
  display_name: 'Gemini 娘伴侣',
  description: 'Headless background host for the Antigravity in-page floating Gemini Cat overlay, fused gaming-desk KeyViewer, typing frequency stats, and automatic USD cost bubbles.',
  has_web_ui: false,
  agent_permissions: { allows_user_interactions: false },
};

writeFileSync(join(PLUGIN_DIR, 'plugin.json'), JSON.stringify(pluginManifest, null, 2) + '\n', 'utf8');
writeFileSync(join(PLUGIN_DIR, 'hooks.json'), JSON.stringify(hooksManifest, null, 2) + '\n', 'utf8');
writeFileSync(join(SIDECAR_DIR, 'sidecar.json'), JSON.stringify(sidecarManifest, null, 2) + '\n', 'utf8');

cpSync(join(REPO_ROOT, 'assets', 'logo.svg'), join(PLUGIN_DIR, 'assets', 'logo.svg'));

// Copy ONLY lightweight runtime media files (WebP primary, omit multi-MB legacy PNG atlas & retired Academy/Crown assets)
const RUNTIME_MEDIA = [
  'panel.html',
  'catRigManifest.js',
  'gemini-cat-atlas.webp',
  'floatingOverlayOwnerQuotaUi.js',
  'floatingOverlayTodoUi.js',
  'floatingOverlayRoam.js',
  'floatingOverlayHands.js',
  'floatingOverlayProps.js',
  'floatingOverlayMenuUi.js',
  'floatingOverlay.js',
  'menuSpec.json',
  'sharedRules.json',
  'i18n.json',
  'live2dRigCore.js',
  'live2dRigDeform.js',
  'live2dRigBackends.js',
  'live2dRig.js',
];
const OPTIONAL_MEDIA = [
  'gemini-cat-avatar.png',
  'prop-desk-table.webp',
  'prop-bell-bow.webp',
  'prop-milk-tea.webp',
  'prop-star-fish.webp',
  'prop-bug-beetle.webp',
  'prop-sleep-cap.webp',
  'prop-desk-mouse.webp',
  'prop-star-hairpins.webp',
  'roam-walk-a.webp',
  'roam-walk-b.webp',
  'roam-pickup.webp',
  'roam-inspect.webp',
];
for (const file of RUNTIME_MEDIA) {
  cpSync(join(REPO_ROOT, 'media', file), join(MEDIA_DEST, file));
}
for (const optionalMedia of OPTIONAL_MEDIA) {
  if (isExcludedLegacyFile(optionalMedia)) continue;
  const src = join(REPO_ROOT, 'media', optionalMedia);
  if (existsSync(src)) {
    cpSync(src, join(MEDIA_DEST, optionalMedia));
  }
}

const avatarSrc = join(REPO_ROOT, 'media', 'gemini-cat-avatar.png');
if (existsSync(avatarSrc)) {
  cpSync(avatarSrc, join(SIDECAR_DIR, 'gemini-cat-avatar.png'));
}

cpSync(join(REPO_ROOT, 'hooks', 'task-complete-hook.mjs'), join(HOOKS_DIR, 'task-complete-hook.mjs'));
for (const f of [
  'atomicFs.mjs',
  'server.mjs',
  'telemetry.mjs',
  'telemetryShared.mjs',
  'telemetryState.mjs',
  'telemetryIncomplete.mjs',
  'telemetryIncompleteAnalysis.mjs',
  'keyMonitor.mjs',
  'nativeOverlayHost.mjs',
  'typingStats.mjs',
  'ownerStyle.mjs',
  'quotaWatcher.mjs',
]) {
  cpSync(join(REPO_ROOT, 'sidecar', f), join(SIDECAR_DIR, f));
}
const popupSrc = join(REPO_ROOT, 'desktop', 'quota_bubble_popup.py');
if (existsSync(popupSrc)) {
  cpSync(popupSrc, join(SIDECAR_DIR, 'quota_bubble_popup.py'));
}

console.log(`Deployed lean Antigravity plugin bundle to: ${PLUGIN_DIR}`);
