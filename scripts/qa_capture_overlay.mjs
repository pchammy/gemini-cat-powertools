#!/usr/bin/env node
/**
 * Zero-dependency headless Chromium/Edge WebGL2 + CDP visual & delta QA capture harness
 * for Gemini Cat PowerTools Antigravity in-page overlay.
 *
 * Uses Node 22+ built-in WebSocket, fetch, http, child_process, fs, and zlib.
 */

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { extractBalancedJsonObject } from '../sidecar/atomicFs.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PLUGIN_ROOT = resolve(__dirname, '..');
const MEDIA_DIR = join(PLUGIN_ROOT, 'media');

const BROWSER_CANDIDATES = [
  process.env.QA_BROWSER_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

function printUsage() {
  console.log(`Usage: node scripts/qa_capture_overlay.mjs [options]

Options:
  --out, --out-dir <dir>  Output directory for captured PNGs & report JSON
  --mode <mode>           Capture mode: baseline | matrix | delta | phase2 | jk | fallback2d (default: baseline)
  --skin <skin>           Skin filter: auto | grown-adult (default: grown-adult)
  --viewport <WxH>        Viewport size, e.g. 1280x860 (default: 1280x860)
  -h, --help              Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    out: null,
    mode: 'baseline',
    skin: 'grown-adult',
    width: 1280,
    height: 860,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if ((arg === '--out' || arg === '--out-dir') && i + 1 < argv.length) {
      opts.out = resolve(argv[++i]);
    } else if (arg === '--mode' && i + 1 < argv.length) {
      opts.mode = String(argv[++i]).toLowerCase();
    } else if (arg === '--skin' && i + 1 < argv.length) {
      opts.skin = String(argv[++i]).toLowerCase();
    } else if (arg === '--viewport' && i + 1 < argv.length) {
      const m = /^(\d+)x(\d+)$/i.exec(String(argv[++i]));
      if (!m) throw new Error('Invalid --viewport format; expected WxH (e.g. 1280x860)');
      opts.width = Math.max(640, Number(m[1]));
      opts.height = Math.max(480, Number(m[2]));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!['baseline', 'matrix', 'delta', 'phase2', 'jk', 'fallback2d'].includes(opts.mode)) {
    throw new Error(`Invalid --mode "${opts.mode}"; expected baseline, matrix, delta, phase2, jk, or fallback2d`);
  }
  if (opts.skin === 'starry-modest' || opts.skin === 'starry-academy' || opts.skin === 'small-chibi' || opts.skin === 'both') {
    opts.skin = 'grown-adult';
  }
  if (!['auto', 'grown-adult'].includes(opts.skin)) {
    throw new Error(`Invalid --skin "${opts.skin}"; expected auto or grown-adult`);
  }
  if (!opts.out) {
    opts.out = join(tmpdir(), `gcp-qa-overlay-${Date.now()}`);
  }
  return opts;
}

function findBrowserExecutable() {
  for (const candidate of BROWSER_CANDIDATES) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    `No supported browser executable found. Checked: ${BROWSER_CANDIDATES.join(', ')}`,
  );
}

function parseManifestExport(rawSource, globalName) {
  return extractBalancedJsonObject(rawSource, globalName);
}

function fileToDataUrl(filePath) {
  const ext = extname(filePath).toLowerCase();
  const mime = ext === '.webp' ? 'image/webp' : ext === '.png' ? 'image/png' : 'application/octet-stream';
  return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`;
}

function toCamelPropKey(baseName) {
  return baseName
    .replace(/^prop-/, '')
    .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
}

function buildQaBootstrapPayload(apiBase) {
  const menuSpec = JSON.parse(readFileSync(join(MEDIA_DIR, 'menuSpec.json'), 'utf8'));
  const outfitManifest = existsSync(join(MEDIA_DIR, 'outfitManifest.json'))
    ? JSON.parse(readFileSync(join(MEDIA_DIR, 'outfitManifest.json'), 'utf8'))
    : null;
  const actionTransitions = existsSync(join(MEDIA_DIR, 'actionTransitions.json'))
    ? JSON.parse(readFileSync(join(MEDIA_DIR, 'actionTransitions.json'), 'utf8'))
    : null;
  const sharedRules = existsSync(join(MEDIA_DIR, 'sharedRules.json'))
    ? JSON.parse(readFileSync(join(MEDIA_DIR, 'sharedRules.json'), 'utf8'))
    : {};
  const i18n = existsSync(join(MEDIA_DIR, 'i18n.json'))
    ? JSON.parse(readFileSync(join(MEDIA_DIR, 'i18n.json'), 'utf8'))
    : {};
  const adultManifest = parseManifestExport(
    readFileSync(join(MEDIA_DIR, 'catRigManifest.js'), 'utf8'),
    'GeminiCatRigManifest',
  );
  const adultWebp = join(MEDIA_DIR, 'gemini-cat-atlas.webp');
  const adultAtlas = fileToDataUrl(adultWebp);

  const skins = {
    'grown-adult': {
      manifest: adultManifest,
      atlasDataUrl: adultAtlas,
    },
  };

  const props = {};
  for (const name of readdirSync(MEDIA_DIR)) {
    const m = /^((?:prop|roam)-[a-z0-9-]+)\.(webp|png)$/i.exec(name);
    if (!m) continue;
    const stem = m[1];
    if (/^prop-star-crown$/i.test(stem)) continue;
    const key = stem.startsWith('prop-')
      ? toCamelPropKey(stem)
      : stem.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
    if (props[key] && m[2].toLowerCase() === 'png') continue;
    props[key] = fileToDataUrl(join(MEDIA_DIR, name));
  }

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return {
    apiBase,
    apiToken: 'qa-offline-token',
    skipEntrance: true,
    bundleHash: 'qa-overlay-harness',
    manifest: adultManifest,
    atlasDataUrl: adultAtlas,
    skins,
    props,
    menuSpec,
    outfitManifest,
    actionTransitions,
    sharedRules,
    i18n,
    initialOwnerStyle: {
      ok: true,
      noticeRequired: false,
      tokenMode: 'local_zero_token',
      estimatedTokensPerRun: 1800,
      config: {
        enabled: true,
        noticeDismissed: true,
        aiDistillEnabled: false,
        aiModel: 'gemini-2.5-flash',
        aiDailyCap: 5,
        aiDailyCount: 0,
        aiDayKey: today,
        aiEstimatedTokensPerRun: 1800,
        hasApiKey: false,
        hasCustomEndpoint: false,
        maxTraces: 200,
      },
      profile: {
        version: 1,
        enabled: true,
        noticeDismissed: true,
        totalTraces: 24,
        lastUpdatedAt: new Date().toISOString(),
        recentTraces: [
          { id: 't1', convId: 'c1', text: '把肩宽改纤细一点啦~', len: 10, hour: 15, ts: Date.now() - 120000, punct: '~' },
          { id: 't2', convId: 'c1', text: 'G 和 H 键要能明显看出来喵', len: 14, hour: 15, ts: Date.now() - 60000, punct: '' },
        ],
        recentTopics: ['猫娘比例微调', '双行按键HUD', '鼠标同步挥动'],
        topPhrases: [
          { phrase: '猫娘', count: 5 },
          { phrase: '按键', count: 4 },
          { phrase: '明显一点', count: 3 },
        ],
        fillers: [
          { token: '喵', count: 6 },
          { token: '哈哈', count: 4 },
          { token: '啦', count: 3 },
        ],
        punctuationProfile: { tildeRate: 0.42, exclaimRate: 0.18, ellipsisRate: 0.08, questionRate: 0.12, periodRate: 0.2 },
        avgLen: 18,
        activeHours: { '15': 8 },
        stylePromptHint: '轻松口语，偏短句，常带 ~ 与喵',
      personaRulesSummary: '称呼：主人 | 禁止复读模板',
      personaTotalLines: 6,
      customLines: {
        headpat: ['摸摸头好舒服喵~', '再摸一下嘛主人~'],
        taskComplete: ['搞定啦 {tokens} tokens ✨', '这一步也收工了喵~'],
        idle: ['随时听主人吩咐喵~'],
        typing: ['手速稳稳的喵~'],
      },
        tokenMode: 'local_zero_token',
        aiDistillEnabled: false,
        aiModel: 'gemini-2.5-flash',
        aiDailyCount: 0,
        aiDailyCap: 5,
        aiDayKey: today,
        aiEstimatedTokensPerRun: 1800,
        lastAiTokensUsed: 0,
        lastAiDistilledAt: null,
        aiProfileSummary: null,
      },
    },
    initialState: {
      x: null,
      y: null,
      scale: 0.9,
      skin: 'grown-adult',
      framing: 'full',
      keyHudMode: 'desk',
      locked: false,
      autoSqueeze: false,
      squeezed: false,
      sceneOverride: 'casual',
      milestoneOverride: null,
      lifetimeTokens: 128450,
      countedEventIds: ['qa-seed-1'],
      showKeyBubbles: true,
      showKeyHeatmap: true,
      mouseTracking: true,
      language: 'zh',
      dismissedTodoFingerprints: [],
    },
    initialEvent: {
      eventId: 'qa-baseline-event',
      taskTitle: 'hybrid-master-v6 WebGL2 透明叠加与多形态基线验证',
      modelName: 'gemini-4-hydrogen-xhigh',
      inputTokens: 24800,
      cacheReadTokens: 98400,
      outputTokens: 5250,
      totalTokens: 128450,
      durationMs: 64200,
      totalCostUsd: 0.297194,
    },
    todaySummary: {
      taskCount: 3,
      totalTokens: 384200,
      totalCostUsd: 0.892,
    },
    initialTypingStats: {
      totalChars: 4280,
      charCounts: { E: 412, T: 385, A: 344, O: 298, I: 276, N: 260, S: 242, R: 215 },
      days: {
        [today]: {
          totalChars: 4280,
          charCounts: { E: 412, T: 385, A: 344, O: 298, I: 276, N: 260, S: 242, R: 215 },
        },
      },
    },
  };
}

function buildHostHtml(bootstrapJson) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Antigravity QA Host — Gemini Cat Overlay</title>
  <style>
    :root {
      --qa-bg: #f4f6fb;
      --qa-surface: #ffffff;
      --qa-user: #eef2ff;
      --qa-border: #d6ddea;
      --qa-text: #1e293b;
      --qa-muted: #64748b;
    }
    body[data-theme="dark"] {
      --qa-bg: #0e1120;
      --qa-surface: #181f34;
      --qa-user: rgba(56, 70, 110, 0.37);
      --qa-border: rgba(71, 85, 105, 0.48);
      --qa-text: #e2e8f0;
      --qa-muted: #94a3b8;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: var(--qa-bg);
      color: var(--qa-text);
      font-family: "Microsoft YaHei UI", "PingFang SC", "Segoe UI", system-ui, sans-serif;
    }
    .qa-shell {
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      padding: 20px 24px;
      display: grid;
      grid-template-columns: 1fr;
      gap: 16px;
    }
    .qa-shell.is-split {
      grid-template-columns: 1fr 1fr;
    }
    .qa-card {
      box-sizing: border-box;
      border-radius: 16px;
      border: 1.5px solid var(--qa-border);
      background: var(--qa-bg);
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 0;
    }
    .qa-card.is-light {
      background: #f4f6fb;
      border-color: #d6ddea;
      color: #1e293b;
    }
    .qa-card.is-dark {
      background: #0e1120;
      border-color: rgba(71, 85, 105, 0.52);
      color: #e2e8f0;
    }
    .qa-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 14px;
      font-weight: 700;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--qa-border);
    }
    .qa-msgs {
      display: flex;
      flex-direction: column;
      gap: 12px;
      margin: 16px 0 auto;
      max-width: 720px;
    }
    .qa-bubble {
      border-radius: 12px;
      border: 1px solid var(--qa-border);
      background: var(--qa-surface);
      padding: 11px 14px;
      font-size: 13px;
      line-height: 1.5;
    }
    .qa-card.is-dark .qa-bubble {
      background: #181f34;
      border-color: rgba(71, 85, 105, 0.45);
      color: #cbd5e1;
    }
    .qa-bubble.is-user {
      margin-left: 36px;
      background: var(--qa-user);
    }
    .qa-card.is-dark .qa-bubble.is-user {
      background: rgba(56, 70, 110, 0.37);
      color: #e2e8f0;
    }
    .qa-composer {
      border-radius: 14px;
      border: 1.5px solid var(--qa-border);
      background: var(--qa-surface);
      padding: 12px 16px;
      max-width: 720px;
    }
    .qa-card.is-dark .qa-composer {
      background: #181f34;
      border-color: rgba(71, 85, 105, 0.5);
    }
    .qa-composer-input {
      outline: none;
      min-height: 36px;
      font-size: 13px;
      color: var(--qa-muted);
    }
    .qa-card.is-dark .qa-composer-input {
      color: #94a3b8;
    }
  </style>
</head>
<body data-theme="light">
  <main id="qa-shell" class="qa-shell">
    <section id="qa-card-primary" class="qa-card is-light">
      <div>
        <div class="qa-head">
          <span id="qa-card-title">Antigravity Workspace — Light Host Card</span>
          <span id="qa-theme-badge">light</span>
        </div>
        <div class="qa-msgs">
          <div class="qa-bubble is-user">hybrid-master-v6 WebGL2 ArtMesh Overlay Verification</div>
          <div class="qa-bubble">Zero black GL frame, zero white halo fringe, crisp light-starry HUD &amp; bubbles.</div>
          <div class="qa-bubble is-user">Checking hybrid-master-v6 grown-adult skin offline via local CDP.</div>
        </div>
      </div>
      <div class="qa-composer">
        <div class="qa-composer-input" contenteditable="true" aria-label="Composer">输入消息，@ 引用，/ 选择操作</div>
      </div>
    </section>
    <section id="qa-card-secondary" class="qa-card is-dark" style="display:none;">
      <div>
        <div class="qa-head">
          <span>Antigravity Workspace — Dark #0e1120 Card</span>
          <span>dark</span>
        </div>
        <div class="qa-msgs">
          <div class="qa-bubble is-user">Dark #0e1120 Backdrop Alpha Verification</div>
          <div class="qa-bubble">Inspecting transparent WebGL2 compositing and feathering over dark surfaces.</div>
        </div>
      </div>
      <div class="qa-composer">
        <div class="qa-composer-input" contenteditable="true" aria-label="Dark Composer">输入消息，@ 引用，/ 选择操作</div>
      </div>
    </section>
  </main>

  <script>
    window.__qaSetHostTheme = function (mode) {
      const shell = document.getElementById('qa-shell');
      const primary = document.getElementById('qa-card-primary');
      const secondary = document.getElementById('qa-card-secondary');
      const title = document.getElementById('qa-card-title');
      const badge = document.getElementById('qa-theme-badge');
      if (mode === 'split') {
        document.body.setAttribute('data-theme', 'dark');
        shell.classList.add('is-split');
        primary.className = 'qa-card is-light';
        secondary.style.display = 'flex';
        title.textContent = 'Antigravity Workspace — Light Card';
        badge.textContent = 'light';
      } else if (mode === 'dark') {
        document.body.setAttribute('data-theme', 'dark');
        shell.classList.remove('is-split');
        primary.className = 'qa-card is-dark';
        secondary.style.display = 'none';
        title.textContent = 'Antigravity Workspace — Dark #0e1120 Host Card';
        badge.textContent = 'dark';
      } else {
        document.body.setAttribute('data-theme', 'light');
        shell.classList.remove('is-split');
        primary.className = 'qa-card is-light';
        secondary.style.display = 'none';
        title.textContent = 'Antigravity Workspace — Light Host Card';
        badge.textContent = 'light';
      }
    };
  </script>
  <script src="/media/catRigManifest.js"></script>
  <script src="/media/catRigManifestJk.js"></script>
  <script src="/media/live2dRigCore.js"></script>
  <script src="/media/live2dRigDeform.js"></script>
  <script src="/media/live2dRigBackends.js"></script>
  <script src="/media/live2dRig.js"></script>
  <script>
    window.__GEMINI_CAT_BOOTSTRAP__ = ${bootstrapJson};
  </script>
  <script src="/media/floatingOverlayOwnerQuotaUi.js"></script>
  <script src="/media/floatingOverlayTodoUi.js"></script>
  <script src="/media/floatingOverlayRoadmapUi.js"></script>
  <script src="/media/floatingOverlayRoam.js"></script>
  <script src="/media/floatingOverlayHands.js"></script>
  <script src="/media/floatingOverlayProps.js"></script>
  <script src="/media/floatingOverlayPrismMenu.js"></script>
  <script src="/media/floatingOverlayMenuUi.js"></script>
  <script src="/media/floatingOverlayDebugUi.js"></script>
  <script src="/media/floatingOverlay.js"></script>
</body>
</html>`;
}

function startQaHttpServer() {
  let typingStatsState = null;
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (pathname === '/' || pathname === '/index.html') {
      const apiBase = `http://127.0.0.1:${server.address().port}`;
      const boot = buildQaBootstrapPayload(apiBase);
      if (!typingStatsState) typingStatsState = boot.initialTypingStats;
      const html = buildHostHtml(JSON.stringify(boot));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    if (pathname.startsWith('/api/')) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
      });
      if (pathname === '/api/incomplete-tasks' || pathname === '/api/incomplete-tasks/resolve' || pathname === '/api/incomplete-tasks/clear') {
        res.end(JSON.stringify({ ok: true, items: [] }));
        return;
      }
      if (pathname === '/api/typing-stats') {
        res.end(JSON.stringify({ ok: true, stats: typingStatsState || { totalChars: 0, charCounts: {}, days: {} } }));
        return;
      }
      if (pathname === '/api/typing-stats/delta') {
        res.end(JSON.stringify({ ok: true, stats: typingStatsState || { totalChars: 0, charCounts: {}, days: {} } }));
        return;
      }
      if (pathname.startsWith('/api/owner-style')) {
        res.end(JSON.stringify({ ok: true, noticeRequired: false, tokenMode: 'local_zero_token', estimatedTokensPerRun: 1800, personaPath: 'catgirl-persona.md', personaExists: true, personaTotalLines: 6, config: { enabled: true, noticeDismissed: true, aiDistillEnabled: false, aiModel: 'gemini-2.5-flash', aiDailyCap: 5, aiDailyCount: 0, aiEstimatedTokensPerRun: 1800, hasApiKey: false, maxTraces: 200 }, profile: { totalTraces: 24, recentTopics: ['猫娘比例微调', '双行按键HUD'], topPhrases: [{ phrase: '猫娘', count: 5 }], fillers: [{ token: '喵', count: 6 }], punctuationProfile: { tildeRate: 0.42, exclaimRate: 0.18, ellipsisRate: 0.08, questionRate: 0.12, periodRate: 0.2 }, avgLen: 18, personaRulesSummary: '称呼：主人 | 禁止复读模板', personaTotalLines: 6 } }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    let relMedia = null;
    if (pathname.startsWith('/media/')) {
      relMedia = pathname.slice('/media/'.length);
    } else if (pathname.startsWith('/')) {
      relMedia = pathname.slice(1);
    }
    if (relMedia && !relMedia.includes('..')) {
      const target = join(MEDIA_DIR, relMedia);
      if (target.startsWith(MEDIA_DIR) && existsSync(target)) {
        const ext = extname(target).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(readFileSync(target));
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`Not Found: ${pathname}`);
  });

  return new Promise((resolvePromise, rejectPromise) => {
    server.on('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      resolvePromise({
        server,
        port: server.address().port,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function launchHeadlessBrowser(browserPath, width, height) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'gcp-qa-overlay-'));
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    '--enable-webgl',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    `--window-size=${width},${height}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ];

  const proc = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const portFile = join(userDataDir, 'DevToolsActivePort');
  let stderrBuf = '';
  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  const deadline = Date.now() + 15000;
  let debugPort = null;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Browser exited early (${proc.exitCode}): ${stderrBuf.slice(0, 600)}`);
    }
    const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//i.exec(stderrBuf);
    if (m) {
      debugPort = Number(m[1]);
      break;
    }
    if (existsSync(portFile)) {
      const firstLine = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0];
      const parsed = Number(firstLine);
      if (Number.isInteger(parsed) && parsed > 0) {
        debugPort = parsed;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  if (!debugPort) {
    try { proc.kill(); } catch {}
    throw new Error(`Timed out waiting for DevToolsActivePort. stderr=${stderrBuf.slice(0, 600)}`);
  }

  let pageTarget = null;
  const listDeadline = Date.now() + 8000;
  while (Date.now() < listDeadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const targets = await res.json();
        pageTarget = Array.isArray(targets)
          ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
          : null;
        if (pageTarget) break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  if (!pageTarget) {
    try { proc.kill(); } catch {}
    throw new Error('Could not locate page CDP target');
  }

  const cleanup = async () => {
    try {
      if (proc.exitCode === null) {
        proc.kill();
        await new Promise((r) => setTimeout(r, 200));
      }
    } catch {}
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };

  return { proc, debugPort, pageTarget, cleanup };
}

function connectCdp(wsUrl) {
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Set();
    let seq = 0;

    const timer = setTimeout(() => {
      try { socket.close(); } catch {}
      rejectPromise(new Error('CDP WebSocket open timeout'));
    }, 6000);

    socket.addEventListener('error', (err) => {
      clearTimeout(timer);
      rejectPromise(new Error(`CDP WebSocket error: ${err?.message || 'unknown'}`));
    });
    socket.addEventListener('close', () => {
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP WebSocket closed'));
      }
      pending.clear();
    });
    socket.addEventListener('message', (evt) => {
      let msg;
      try { msg = JSON.parse(evt.data); } catch { return; }
      if (msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      } else {
        for (const fn of listeners) fn(msg);
      }
    });
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      resolvePromise({
        onEvent: (fn) => listeners.add(fn),
        send: (method, params = {}) => {
          if (socket.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error('CDP socket is not open'));
          }
          const id = ++seq;
          return new Promise((res, rej) => {
            const cmdTimer = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP timeout: ${method}`));
            }, 15000);
            pending.set(id, { resolve: res, reject: rej, timer: cmdTimer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        close: () => {
          try { socket.close(); } catch {}
        },
      });
    });
  });
}

async function evalInPage(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res?.exceptionDetails) {
    const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Runtime evaluation error';
    throw new Error(desc);
  }
  return res?.result?.value;
}

/**
 * Minimal pure-Node PNG RGBA decoder (supports 8-bit RGBA colorType=6 and RGB colorType=2).
 * Used for counterfactual pixel-delta checks without any external npm dependencies.
 */
function decodePngRgba(pngBuffer) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (pngBuffer[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset < pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = pngBuffer.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const rgba = Buffer.alloc(width * height * 4);
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  };

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowStart + 1 + x];
      const left = x >= bpp ? curRow[x - bpp] : 0;
      const up = prevRow[x];
      const upLeft = x >= bpp ? prevRow[x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + left) & 0xff;
      else if (filter === 2) recon = (val + up) & 0xff;
      else if (filter === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(left, up, upLeft)) & 0xff;
      curRow[x] = recon;
    }
    for (let px = 0; px < width; px += 1) {
      const si = px * bpp;
      const di = (y * width + px) * 4;
      rgba[di] = curRow[si];
      rgba[di + 1] = curRow[si + 1];
      rgba[di + 2] = curRow[si + 2];
      rgba[di + 3] = bpp === 4 ? curRow[si + 3] : 255;
    }
    curRow.copy(prevRow);
  }
  return { width, height, rgba };
}

function computeImageDiffSummary(bufA, bufB, threshold = 6) {
  const a = decodePngRgba(bufA);
  const b = decodePngRgba(bufB);
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`Dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  let changedPixels = 0;
  let maxChannelDelta = 0;
  let minX = a.width;
  let minY = a.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < a.height; y += 1) {
    for (let x = 0; x < a.width; x += 1) {
      const i = (y * a.width + x) * 4;
      const d = Math.max(
        Math.abs(a.rgba[i] - b.rgba[i]),
        Math.abs(a.rgba[i + 1] - b.rgba[i + 1]),
        Math.abs(a.rgba[i + 2] - b.rgba[i + 2]),
        Math.abs(a.rgba[i + 3] - b.rgba[i + 3]),
      );
      if (d > maxChannelDelta) maxChannelDelta = d;
      if (d > threshold) {
        changedPixels += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return {
    width: a.width,
    height: a.height,
    changedPixels,
    maxChannelDelta,
    bbox: maxX >= minX ? [minX, minY, maxX, maxY] : null,
  };
}

function buildCaptureCases(mode, skinFilter) {
  const skins = [skinFilter === 'auto' ? 'grown-adult' : skinFilter];
  if (mode === 'baseline') {
    const cases = [];
    for (const skin of skins) {
      const slug = skin === 'grown-adult' ? 'adult' : skin;
      cases.push(
        {
          name: `baseline-light-${slug}.png`,
          theme: 'light',
          spec: {
            skipEntrance: true,
            skin,
            framing: 'full',
            keyHudMode: 'desk',
            scene: 'casual',
            squeezed: false,
            pressedCodes: [],
            showBubble: true,
            clearWhisper: true,
          },
        },
        {
          name: `baseline-dark-${slug}.png`,
          theme: 'dark',
          spec: {
            skipEntrance: true,
            skin,
            framing: 'full',
            keyHudMode: 'desk',
            scene: 'casual',
            milestoneId: 4,
            squeezed: false,
            pressedCodes: ['KeyW', 'KeyE', 'Space'],
            showBubble: false,
            whisperText: `hybrid-master-v6 (${skin}) · Lv.4 星环光效与按键手势验证喵~`,
          },
        },
      );
    }
    return cases;
  }

  if (mode === 'matrix') {
    const cases = [];
    for (const skin of skins) {
      cases.push(
        {
          name: `matrix-${skin}-full-light.png`,
          theme: 'light',
          spec: { skipEntrance: true, skin, framing: 'full', keyHudMode: 'desk', scene: 'casual', squeezed: false, showBubble: true, clearWhisper: true },
        },
        {
          name: `matrix-${skin}-half-dark.png`,
          theme: 'dark',
          spec: { skipEntrance: true, skin, framing: 'half', keyHudMode: 'compact', scene: 'casual', squeezed: false, showBubble: false, whisperText: `${skin} · half` },
        },
        {
          name: `matrix-${skin}-micro-light.png`,
          theme: 'light',
          spec: { skipEntrance: true, skin, framing: 'micro', keyHudMode: 'hidden', scene: 'night', squeezed: false, showBubble: false, whisperText: `${skin} · micro + night` },
        },
        {
          name: `matrix-${skin}-capsule-dark.png`,
          theme: 'dark',
          spec: { skipEntrance: true, skin, framing: 'capsule', keyHudMode: 'desk', scene: 'casual', squeezed: false, showBubble: true, clearWhisper: true },
        },
      );
    }
    return cases;
  }

  return [];
}

async function waitForOverlayReady(cdp) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const status = await evalInPage(
      cdp,
      `(() => {
        const api = window.__geminiCatOverlay;
        if (!api || typeof api.getStatus !== 'function') return null;
        return api.getStatus();
      })()`,
    );
    if (status && status.mounted && status.atlasLoaded) return status;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('Timed out waiting for __geminiCatOverlay mounted & atlasLoaded');
}

async function dismissPrivacyModal(cdp) {
  await evalInPage(
    cdp,
    `(() => {
      const host = Array.from(document.querySelectorAll('div')).find((el) => el.shadowRoot);
      const sr = host && host.shadowRoot;
      if (!sr) return;
      const btns = Array.from(sr.querySelectorAll('button'));
      const okBtn = btns.find((b) => (b.textContent || '').includes('我知道了'));
      if (okBtn) okBtn.click();
    })()`,
  );
}

async function applyCaseAndCapture(cdp, theme, spec, settleMs = 180) {
  await dismissPrivacyModal(cdp);
  await evalInPage(
    cdp,
    `(async () => {
      window.__qaSetHostTheme(${JSON.stringify(theme)});
      const api = window.__geminiCatOverlay;
      api.qaApply(${JSON.stringify(spec)});
      await new Promise((r) => setTimeout(r, ${Number(settleMs)}));
      api.qaApply(${JSON.stringify(spec)});
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`,
  );
  const status = await evalInPage(cdp, 'window.__geminiCatOverlay.getStatus()');
  const perf = await evalInPage(cdp, 'window.__geminiCatOverlay.getPerfStats()');
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const pngBuffer = Buffer.from(shot.data, 'base64');
  return { status, perf, pngBuffer };
}

async function runDeltaMode(cdp, outDir, skin) {
  const targetSkin = skin === 'both' ? 'grown-adult' : skin;
  const baseSpec = {
    skipEntrance: true,
    skin: targetSkin,
    framing: 'full',
    keyHudMode: 'desk',
    scene: 'casual',
    squeezed: false,
    pressedCodes: [],
    showBubble: false,
    clearWhisper: true,
  };
  const before = await applyCaseAndCapture(cdp, 'dark', baseSpec, 180);
  const after = await applyCaseAndCapture(
    cdp,
    'dark',
    { ...baseSpec, pressedCodes: ['KeyW', 'KeyE'], typingGaze: 'left' },
    180,
  );
  writeFileSync(join(outDir, 'delta-before.png'), before.pngBuffer);
  writeFileSync(join(outDir, 'delta-after-typing.png'), after.pngBuffer);
  const diff = computeImageDiffSummary(before.pngBuffer, after.pngBuffer, 6);
  if (diff.changedPixels <= 0) {
    throw new Error('Delta probe expected changedPixels > 0 between idle and typing states');
  }
  return {
    captures: [
      { name: 'delta-before.png', bytes: before.pngBuffer.length, status: before.status, perf: before.perf },
      { name: 'delta-after-typing.png', bytes: after.pngBuffer.length, status: after.status, perf: after.perf },
    ],
    diffs: [{ pair: ['delta-before.png', 'delta-after-typing.png'], ...diff }],
  };
}

async function runPhase2Mode(cdp, outDir, skin) {
  const targetSkin = skin === 'auto' ? 'grown-adult' : skin;
  const mock0T = {
    ok: true,
    noticeRequired: false,
    tokenMode: 'local_zero_token',
    estimatedTokensPerRun: 1800,
    personaPath: 'catgirl-persona.md',
    personaExists: true,
    personaTotalLines: 6,
    config: {
      enabled: true,
      noticeDismissed: true,
      aiDistillEnabled: false,
      aiModel: 'gemini-2.5-flash',
      aiDailyCap: 5,
      aiDailyCount: 0,
      aiDayKey: '2026-12-21',
      aiEstimatedTokensPerRun: 1800,
      hasApiKey: false,
      hasCustomEndpoint: false,
      maxTraces: 200,
    },
    profile: {
      version: 1,
      enabled: true,
      noticeDismissed: true,
      totalTraces: 24,
      lastUpdatedAt: new Date().toISOString(),
      recentTraces: [
        { id: 't1', convId: 'c1', text: '把肩宽改纤细一点啦~', len: 10, hour: 15, ts: Date.now() - 120000, punct: '~' },
        { id: 't2', convId: 'c1', text: 'G 和 H 键要能明显看出来喵', len: 14, hour: 15, ts: Date.now() - 60000, punct: '' },
      ],
      recentTopics: ['猫娘比例微调', '双行按键HUD', '鼠标同步挥动'],
      topPhrases: [
        { phrase: '猫娘', count: 5 },
        { phrase: '按键', count: 4 },
        { phrase: '明显一点', count: 3 },
      ],
      fillers: [
        { token: '喵', count: 6 },
        { token: '哈哈', count: 4 },
        { token: '啦', count: 3 },
      ],
      punctuationProfile: { tildeRate: 0.42, exclaimRate: 0.18, ellipsisRate: 0.08, questionRate: 0.12, periodRate: 0.2 },
      avgLen: 18,
      activeHours: { '15': 8 },
      stylePromptHint: '轻松口语，偏短句，常带 ~ 与喵',
      personaRulesSummary: '称呼：主人 | 禁止复读模板',
      personaTotalLines: 6,
      customLines: {
        headpat: ['摸摸头好舒服喵~', '再摸一下嘛主人~'],
        taskComplete: ['搞定啦 {tokens} tokens ✨', '这一步也收工了喵~'],
        idle: ['随时听主人吩咐喵~'],
        typing: ['手速稳稳的喵~'],
      },
      tokenMode: 'local_zero_token',
      aiDistillEnabled: false,
      aiModel: 'gemini-2.5-flash',
      aiDailyCount: 0,
      aiDailyCap: 5,
      aiDayKey: '2026-12-21',
      aiEstimatedTokensPerRun: 1800,
      lastAiTokensUsed: 0,
      lastAiDistilledAt: null,
      aiProfileSummary: null,
    },
  };
  const mockAi = {
    ...mock0T,
    tokenMode: 'ai_manual',
    config: { ...mock0T.config, aiDistillEnabled: true, hasApiKey: true, aiDailyCount: 1 },
    profile: { ...mock0T.profile, tokenMode: 'ai_manual', aiDistillEnabled: true, aiDailyCount: 1 },
  };
  const mockNotice = {
    ...mock0T,
    noticeRequired: true,
    config: { ...mock0T.config, noticeDismissed: false },
    profile: { ...mock0T.profile, noticeDismissed: false },
  };

  const inspectDomMetrics = () => evalInPage(
    cdp,
    `(() => {
      const host = document.querySelector('#gemini-cat-overlay-host') || document.querySelector('[data-gemini-cat-overlay]') || Array.from(document.querySelectorAll('div')).find((el) => el.shadowRoot);
      const sr = host && host.shadowRoot;
      if (!sr) return { found: false };
      const r = (el) => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right), bottom: Math.round(b.bottom) };
      };
      const rail = sr.querySelector('.gcp-top-rail');
      const row1 = sr.querySelector('.gcp-rail-row1');
      const railLeft = sr.querySelector('.gcp-rail-left');
      const railRight = sr.querySelector('.gcp-rail-right');
      const keyPop = sr.querySelector('.gcp-key-popups');
      const pills = Array.from(sr.querySelectorAll('.gcp-key-popups > *')).map((el) => ({ text: (el.textContent || '').trim(), rect: r(el) }));
      const canvas = sr.querySelector('canvas');
      const stage = sr.querySelector('.gcp-stage-wrap');
      const agent = sr.querySelector('.gcp-agent-badge');
      const quota = sr.querySelector('.gcp-quota-wrap');
      const cpm = sr.querySelector('.gcp-cpm-pill');
      const listener = sr.querySelector('.gcp-listener-pill');
      const mem = sr.querySelector('.gcp-owner-card, .gcp-owner-mem');
      const notice = sr.querySelector('.gcp-owner-notice');
      const aiModal = sr.querySelector('.gcp-ai-confirm');
      const lrA = r(railLeft);
      const lrB = r(railRight);
      const overlapLR = Boolean(lrA && lrB && lrA.w > 0 && lrB.w > 0 && lrA.x < lrB.right && lrB.x < lrA.right && lrA.y < lrB.bottom && lrB.y < lrA.bottom);
      return {
        found: true,
        canvas: r(canvas),
        stage: r(stage),
        rail: r(rail),
        row1: r(row1),
        railLeft: lrA,
        railRight: lrB,
        railLeftRightOverlap: overlapLR,
        row1ScrollW: row1 ? row1.scrollWidth : null,
        row1ClientW: row1 ? row1.clientWidth : null,
        row1Overflow: row1 ? (row1.scrollWidth > row1.clientWidth + 1) : null,
        keyPop: r(keyPop),
        keyPopStyle: keyPop ? getComputedStyle(keyPop).overflow : null,
        pills,
        agent: agent ? { text: agent.textContent.trim(), rect: r(agent) } : null,
        quota: quota ? { text: quota.textContent.trim(), rect: r(quota) } : null,
        cpm: cpm ? { text: cpm.textContent.trim(), rect: r(cpm) } : null,
        listener: listener ? { text: listener.textContent.trim(), rect: r(listener) } : null,
        memVisible: Boolean(mem && getComputedStyle(mem).display !== 'none' && mem.getBoundingClientRect().width > 0),
        memStats: mem ? Array.from(mem.querySelectorAll('.gcp-mc')).map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()) : [],
        noticeVisible: Boolean(notice && getComputedStyle(notice).display !== 'none' && notice.getBoundingClientRect().width > 0),
        aiModalVisible: Boolean(aiModal && getComputedStyle(aiModal).display !== 'none' && aiModal.getBoundingClientRect().width > 0),
        railChildClipped: (() => {
          if (!rail) return false;
          const rb = rail.getBoundingClientRect();
          return pills.some((p) => p.rect && (p.rect.right > rb.right + 2 || p.rect.left < rb.left - 2));
        })(),
      };
    })()`,
  );

  const dismissPrivacyAndReset = async () => evalInPage(
    cdp,
    `(() => {
      const host = Array.from(document.querySelectorAll('div')).find((el) => el.shadowRoot);
      const sr = host && host.shadowRoot;
      if (sr) {
        const btns = Array.from(sr.querySelectorAll('button'));
        const okBtn = btns.find((b) => (b.textContent || '').includes('我知道了'));
        if (okBtn) okBtn.click();
      }
      window.__gcpDebug.closeOwnerMemory();
      window.__gcpDebug.hideOwnerNotice();
      window.__gcpDebug.closeAiDistillConfirm();
      window.__gcpDebug.clearKeys();
      window.__gcpDebug.setOwnerStyleMock(${JSON.stringify(mock0T)});
      window.__geminiCatOverlay.receive({ type: 'agent-state', state: 'thinking', detail: 'Reading...', toolName: 'read_file' });
      window.__geminiCatOverlay.receive({ type: 'quota-update', quota: { gemini: { '5h': { fraction: 0.77 }, weekly: { fraction: 0.44 } } } });
      window.__geminiCatOverlay.qaApply({ skipEntrance: true, skin: ${JSON.stringify(targetSkin)}, framing: 'full', keyHudMode: 'desk', scene: 'casual', squeezed: false, pressedCodes: [], showBubble: false, clearWhisper: true, scale: 0.9 });
    })()`,
  );

  const waitFrames = async (ms = 220) => evalInPage(
    cdp,
    `new Promise((res) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(res)), ${ms}))`,
  );

  const shot = async (name, theme, fn) => {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8, button: 'none' });
    await evalInPage(cdp, `window.__qaSetHostTheme(${JSON.stringify(theme)})`);
    await dismissPrivacyAndReset();
    await fn();
    await waitFrames(180);
    const status = await evalInPage(cdp, 'window.__geminiCatOverlay.getStatus()');
    const dom = await inspectDomMetrics();
    const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(res.data, 'base64');
    writeFileSync(join(outDir, name), buf);
    return { name, bytes: buf.length, theme, buf, status, dom };
  };

  const results = [];
  results.push(await shot('p2-01-idle-light.png', 'light', () => evalInPage(cdp, `window.__gcpDebug.simulateMouseMove(0, 0, { grab: false })`)));
  results.push(await shot('p2-02-idle-dark.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.setAgeTier(4); window.__gcpDebug.simulateMouseMove(0, 0, { grab: false })`)));
  results.push(await shot('p2-03-hud-multirow-keys.png', 'dark', () => evalInPage(cdp, `(() => {
    for (let i = 0; i < 8; i++) {
      window.__geminiCatOverlay.receive({ type: 'key-event', code: 'KeyA', key: 'a', isDown: true });
    }
    window.__gcpDebug.triggerKey('ShiftLeft', { clearBubbles: true });
    window.__gcpDebug.triggerKey('KeyG');
    window.__gcpDebug.triggerKey('KeyH');
    window.__gcpDebug.triggerKey('KeyT');
    window.__gcpDebug.triggerKey('KeyY');
    window.__gcpDebug.triggerKey('KeyB');
  })()`)));
  results.push(await shot('p2-04-key-idle.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.simulateMouseMove(0, 0, { grab: false })`)));
  results.push(await shot('p2-05-key-G.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.triggerKey('KeyG', { clearBubbles: true })`)));
  results.push(await shot('p2-06-key-H.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.triggerKey('KeyH', { clearBubbles: true })`)));
  results.push(await shot('p2-07-mouse-left.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.simulateMouseMove(-1, -0.35, { grab: true })`)));
  results.push(await shot('p2-08-mouse-center.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.simulateMouseMove(0, 0, { grab: true })`)));
  results.push(await shot('p2-09-mouse-right-click.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.simulateMouseMove(1, 0.35, { grab: true, click: 'left', flick: true })`)));
  results.push(await shot('p2-10-owner-notice.png', 'light', () => evalInPage(cdp, `window.__gcpDebug.setOwnerStyleMock(${JSON.stringify(mockNotice)}); window.__gcpDebug.showOwnerNotice({ pendingEnable: true })`)));
  results.push(await shot('p2-11-owner-memory.png', 'dark', () => evalInPage(cdp, `window.__gcpDebug.openOwnerMemory()`)));
  results.push(await shot('p2-12-owner-ai-confirm.png', 'dark', async () => {
    await new Promise((r) => setTimeout(r, 150));
    await evalInPage(cdp, `window.__gcpDebug.setOwnerStyleMock(${JSON.stringify(mockAi)}); window.__gcpDebug.openOwnerMemory(); window.__gcpDebug.openAiDistillConfirm()`);
  }));
  results.push(await shot('p2-13-row1-hover-09x.png', 'light', async () => {
    await evalInPage(cdp, `(() => {
      const codes = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'KeyQ', 'KeyW', 'KeyE'];
      for (const code of codes) {
        const key = code.slice(3).toLowerCase();
        window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true }));
      }
    })()`);
    const pt = await evalInPage(cdp, `(() => {
      const host = document.querySelector('#gemini-cat-overlay-host') || Array.from(document.querySelectorAll('div')).find((el) => el.shadowRoot);
      const rootEl = host && host.shadowRoot && host.shadowRoot.querySelector('.gcp-root');
      const r = (rootEl || host).getBoundingClientRect();
      return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height * 0.5) };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y, button: 'none' });
  }));

  const byName = new Map(results.map((r) => [r.name, r.buf]));
  const diffPairs = [
    ['p2-04-key-idle.png', 'p2-05-key-G.png'],
    ['p2-04-key-idle.png', 'p2-06-key-H.png'],
    ['p2-05-key-G.png', 'p2-06-key-H.png'],
    ['p2-07-mouse-left.png', 'p2-08-mouse-center.png'],
    ['p2-08-mouse-center.png', 'p2-09-mouse-right-click.png'],
    ['p2-07-mouse-left.png', 'p2-09-mouse-right-click.png'],
  ];
  const diffs = diffPairs.map(([a, b]) => ({
    pair: [a, b],
    ...computeImageDiffSummary(byName.get(a), byName.get(b), 6),
  }));

  const ownerMemShot = results.find((r) => r.name === 'p2-11-owner-memory.png');
  if (!ownerMemShot?.dom?.memVisible || !ownerMemShot.dom.memStats.some((s) => s.includes('.md 台词行数') && s.includes('6'))) {
    throw new Error(`p2-11 must show .md 台词行数 6: stats=${JSON.stringify(ownerMemShot?.dom?.memStats)}`);
  }
  const row1Hover = results.find((r) => r.name === 'p2-13-row1-hover-09x.png');
  if (results.some((r) => r.dom?.listener != null)) {
    throw new Error('Top Row 1 listener pill (.gcp-listener-pill) must be completely removed');
  }
  if (row1Hover?.dom?.aiModalVisible) {
    throw new Error('p2-13 must not have leaked .gcp-ai-confirm modal open');
  }
  if (!row1Hover?.dom?.railRight || row1Hover.dom.railRight.w <= 0) {
    throw new Error(`Row 1 right action buttons must become visible on hover at 0.9x: right=${JSON.stringify(row1Hover?.dom?.railRight)}`);
  }
  if (!row1Hover?.dom?.cpm?.rect || row1Hover.dom.cpm.rect.w <= 0) {
    throw new Error(`Row 1 CPM pill must be visible in p2-13 hover stress check: cpm=${JSON.stringify(row1Hover?.dom?.cpm)}`);
  }
  if (row1Hover?.dom?.railRight?.right > 1280) {
    throw new Error(`Row 1 right action buttons overflow viewport right edge: right=${JSON.stringify(row1Hover?.dom?.railRight)}`);
  }
  if (row1Hover?.dom?.row1Overflow) {
    throw new Error(`Row 1 horizontal overflow detected at 0.9x: scrollW=${row1Hover.dom.row1ScrollW} clientW=${row1Hover.dom.row1ClientW}`);
  }
  if (row1Hover?.dom?.railLeftRightOverlap) {
    throw new Error(`Row 1 left/right overlap detected at 0.9x: left=${JSON.stringify(row1Hover.dom.railLeft)} right=${JSON.stringify(row1Hover.dom.railRight)}`);
  }

  return {
    captures: results.map(({ buf, ...rest }) => rest),
    diffs,
  };
}

async function runJkMode(cdp, outDir, skin) {
  const targetSkin = skin === 'auto' ? 'grown-adult' : skin;
  const baseSpec = {
    skipEntrance: true,
    skin: targetSkin,
    framing: 'full',
    keyHudMode: 'desk',
    scene: 'casual',
    squeezed: false,
    pressedCodes: [],
    showBubble: false,
    clearWhisper: true,
  };
  const dressShot = await applyCaseAndCapture(cdp, 'light', baseSpec, 220);
  await evalInPage(cdp, `window.__gcpDebug.setOutfit('starry-jk')`);
  await evalInPage(cdp, `new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 650))`);
  await waitForOverlayReady(cdp);
  const jkSpec = {
    skipEntrance: true,
    framing: 'full',
    keyHudMode: 'desk',
    scene: 'casual',
    squeezed: false,
    pressedCodes: [],
    showBubble: false,
    clearWhisper: false,
  };
  const jkLight = await applyCaseAndCapture(cdp, 'light', jkSpec, 220);
  const jkDark = await applyCaseAndCapture(cdp, 'dark', { ...jkSpec, clearWhisper: true, pressedCodes: ['KeyW', 'KeyE'] }, 220);
  const diff = computeImageDiffSummary(dressShot.pngBuffer, jkLight.pngBuffer, 6);
  if (jkLight.status?.outfit && jkLight.status.outfit !== 'starry-jk') {
    throw new Error(`jk mode did not switch outfit: got ${jkLight.status.outfit}`);
  }
  if (diff.diffRatio < 0.005) {
    throw new Error(`jk mode did not switch atlas visuals: diffRatio=${diff.diffRatio}, dress=${dressShot.perf?.atlasW}x${dressShot.perf?.atlasH}, jk=${jkLight.perf?.atlasW}x${jkLight.perf?.atlasH}`);
  }
  writeFileSync(join(outDir, 'jk-dress-ref.png'), dressShot.pngBuffer);
  writeFileSync(join(outDir, 'jk-light.png'), jkLight.pngBuffer);
  writeFileSync(join(outDir, 'jk-dark.png'), jkDark.pngBuffer);
  return {
    captures: [
      { name: 'jk-dress-ref.png', bytes: dressShot.pngBuffer.length, status: dressShot.status, perf: dressShot.perf },
      { name: 'jk-light.png', bytes: jkLight.pngBuffer.length, status: jkLight.status, perf: jkLight.perf },
      { name: 'jk-dark.png', bytes: jkDark.pngBuffer.length, status: jkDark.status, perf: jkDark.perf },
    ],
    diffs: [{ pair: ['jk-dress-ref.png', 'jk-light.png'], ...diff }],
  };
}

async function runFallback2dMode(cdp, outDir, skin) {
  const targetSkin = skin === 'auto' ? 'grown-adult' : skin;
  const spec = {
    skipEntrance: true,
    skin: targetSkin,
    framing: 'full',
    keyHudMode: 'desk',
    scene: 'casual',
    squeezed: false,
    pressedCodes: [],
    showBubble: true,
    clearWhisper: true,
  };
  const light = await applyCaseAndCapture(cdp, 'light', spec, 220);
  const dark = await applyCaseAndCapture(cdp, 'dark', { ...spec, showBubble: false, pressedCodes: ['KeyW', 'KeyE'] }, 220);
  if (light.status?.rendererType !== '2d') {
    throw new Error(`fallback2d mode expected rendererType="2d", got "${light.status?.rendererType}"`);
  }
  writeFileSync(join(outDir, 'fallback2d-light.png'), light.pngBuffer);
  writeFileSync(join(outDir, 'fallback2d-dark.png'), dark.pngBuffer);
  return {
    captures: [
      { name: 'fallback2d-light.png', bytes: light.pngBuffer.length, status: light.status, perf: light.perf },
      { name: 'fallback2d-dark.png', bytes: dark.pngBuffer.length, status: dark.status, perf: dark.perf },
    ],
    diffs: [],
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return 0;
  }

  const browserPath = findBrowserExecutable();
  mkdirSync(opts.out, { recursive: true });

  const httpSrv = await startQaHttpServer();
  let browser = null;
  let cdp = null;

  try {
    browser = await launchHeadlessBrowser(browserPath, opts.width, opts.height);
    cdp = await connectCdp(browser.pageTarget.webSocketDebuggerUrl);

    const consoleErrors = [];
    const pageExceptions = [];
    cdp.onEvent((evt) => {
      if (evt.method === 'Runtime.exceptionThrown') {
        const details = evt.params?.exceptionDetails;
        pageExceptions.push(details?.exception?.description || details?.text || 'Runtime.exceptionThrown');
      } else if (evt.method === 'Runtime.consoleAPICalled' && evt.params?.type === 'error') {
        const text = (evt.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    if (opts.mode === 'fallback2d') {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const orig = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (type, attrs) {
            if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null;
            return orig.call(this, type, attrs);
          };
        })();`,
      });
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: opts.width,
      height: opts.height,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const url = `http://127.0.0.1:${httpSrv.port}/`;
    await cdp.send('Page.navigate', { url });
    await evalInPage(
      cdp,
      `new Promise((resolve) => {
        if (document.readyState === 'complete') return resolve(true);
        window.addEventListener('load', () => resolve(true), { once: true });
      })`,
    );

    const readyStatus = await waitForOverlayReady(cdp);

    const captures = [];
    let diffs = [];
    if (opts.mode === 'delta') {
      const deltaRes = await runDeltaMode(cdp, opts.out, opts.skin);
      captures.push(...deltaRes.captures);
      diffs = deltaRes.diffs;
    } else if (opts.mode === 'phase2') {
      const p2Res = await runPhase2Mode(cdp, opts.out, opts.skin);
      captures.push(...p2Res.captures);
      diffs = p2Res.diffs;
    } else if (opts.mode === 'jk') {
      const jkRes = await runJkMode(cdp, opts.out, opts.skin);
      captures.push(...jkRes.captures);
      diffs = jkRes.diffs;
    } else if (opts.mode === 'fallback2d') {
      const fbRes = await runFallback2dMode(cdp, opts.out, opts.skin);
      captures.push(...fbRes.captures);
      diffs = fbRes.diffs;
    } else {
      const cases = buildCaptureCases(opts.mode, opts.skin);
      for (const item of cases) {
        const { status, perf, pngBuffer } = await applyCaseAndCapture(cdp, item.theme, item.spec);
        if (!status?.mounted || !status?.atlasLoaded) {
          throw new Error(`Overlay not healthy during ${item.name}: ${JSON.stringify(status)}`);
        }
        const outPath = join(opts.out, item.name);
        writeFileSync(outPath, pngBuffer);
        captures.push({
          name: item.name,
          path: outPath,
          bytes: pngBuffer.length,
          theme: item.theme,
          skin: status.skin,
          rendererType: status.rendererType,
          framing: status.framing,
          keyHudMode: status.keyHudMode,
          status,
          perf,
        });
      }
    }

    if (pageExceptions.length > 0) {
      throw new Error(`Page exceptions detected:\n${pageExceptions.join('\n')}`);
    }
    if (consoleErrors.length > 0) {
      throw new Error(`Console errors detected:\n${consoleErrors.join('\n')}`);
    }

    const report = {
      mode: opts.mode,
      skin: opts.skin,
      viewport: `${opts.width}x${opts.height}`,
      browserPath,
      initialRendererType: readyStatus.rendererType,
      capturesCount: captures.length,
      captures: captures.map((c) => ({
        name: c.name,
        bytes: c.bytes,
        theme: c.theme,
        skin: c.skin,
        rendererType: c.rendererType,
        framing: c.framing,
        keyHudMode: c.keyHudMode,
        atlasW: c.perf?.atlasW,
        atlasH: c.perf?.atlasH,
        dom: c.dom,
        canvasRect: c.status?.canvasRect,
        stageRect: c.status?.stageRect,
      })),
      diffs,
      pageExceptions,
      consoleErrors,
    };
    const reportPath = join(opts.out, 'overlay_qa_report.json');
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');

    console.log(
      `Captured ${captures.length} overlay screenshot(s) in mode=${opts.mode} (renderer=${readyStatus.rendererType}) -> ${opts.out}`,
    );
    return 0;
  } finally {
    if (cdp) cdp.close();
    if (browser) await browser.cleanup();
    await httpSrv.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[qa_capture_overlay] ERROR: ${err?.stack || err}`);
    process.exit(1);
  });
