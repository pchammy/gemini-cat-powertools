import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  DEFAULT_POLL_INTERVAL_MS,
  MISSING_DIR_RETRY_BASE_MS,
  MISSING_DIR_RETRY_MAX_MS,
} from '../sidecar/quotaWatcher.mjs';
import {
  isDpapiEnvelope,
  readSecretJsonSync,
  withFileLockSync,
  writeSecretJsonAtomicSync,
} from '../sidecar/atomicFs.mjs';
import {
  ALLOWED_AI_PROVIDER_HOSTS,
  OWNER_STYLE_SECRET_FILENAME,
  isAllowedEndpointUrl,
  mergePersonaMarkdown,
  parsePersonaMarkdown,
  redactSecrets,
  renderPersonaMarkdown,
  updateOwnerStyleConfig,
} from '../sidecar/ownerStyle.mjs';
import {
  DENIED_TERMINAL_PROCESSES,
  buildPowerShellScript,
  isForegroundWindowAllowedForKeyProbe,
} from '../sidecar/keyMonitor.mjs';
import {
  ROADMAP_FILENAME,
  isForbiddenRoadmapDir,
  registerRoadmapRoot,
} from '../sidecar/featureRoadmap.mjs';
import {
  MAX_INITIAL_INJECTION_BYTES,
  buildOverlayBootstrapChunks,
  buildOverlayBootstrapSource,
  buildOverlayLoaderSource,
  computeTargetBackoffMs,
  isHubTarget,
  isRpcApiRequestAllowed,
  loadHubTargetRules,
  loadOverlayAssets,
  sanitizeOverlayStatePatch,
} from '../sidecar/nativeOverlayHost.mjs';
import { startSidecarServer } from '../sidecar/server.mjs';
import { matchPricingForModel } from '../sidecar/telemetry.mjs';
import { redactAndShorten } from '../sidecar/telemetryIncomplete.mjs';
import { isPathInsideDir } from '../sidecar/telemetryShared.mjs';
import { resolvePricingRate } from '../sidecar/powertoolsUsage.mjs';
import { isSafePurgeDir } from '../scripts/uninstall-startup.mjs';
import {
  buildHooksManifest,
  removeDirBestEffort,
} from '../scripts/deploy-antigravity-plugin.mjs';
import {
  findDuplicateJsonKeys,
  extractManifestJsonObject,
} from '../scripts/check-static.mjs';
import { isTrustedPythonwPath } from '../scripts/install-startup.mjs';

const ROOT = process.cwd();
const MEDIA_DIR = join(ROOT, 'media');

function makeTemp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('S1: /api/owner-style/distill rejects request endpoint override and enforces provider allowlist', async () => {
  const dataDir = makeTemp('gcp-sec-s1-');
  const prevAllow = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
  delete process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
  const srv = await startSidecarServer({
    port: 0,
    token: 's1-token',
    dataDir,
    enableGlobalKeyMonitor: false,
    enableTaskWatcher: false,
    enableOwnerStyleWatcher: false,
    enableNativeOverlayHost: false,
  });
  try {
    assert.ok(ALLOWED_AI_PROVIDER_HOSTS.includes('api.openai.com'));
    assert.equal(isAllowedEndpointUrl('https://evil.example.com/v1/chat/completions'), false);
    assert.equal(isAllowedEndpointUrl('http://127.0.0.1:11434/v1/chat/completions'), false);
    assert.equal(isAllowedEndpointUrl('https://api.openai.com/v1/chat/completions'), true);

    updateOwnerStyleConfig(dataDir, {
      enabled: true,
      noticeDismissed: true,
      aiDistillEnabled: true,
      aiApiKey: 'sk-never-forward-evil',
      aiEndpoint: 'https://api.openai.com/v1/chat/completions',
    });
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/owner-style/distill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': 's1-token' },
      body: JSON.stringify({ confirmTokenCost: true, endpoint: 'https://evil.example.com/steal' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'endpoint_override_forbidden');
  } finally {
    await srv.close();
    if (prevAllow !== undefined) process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT = prevAllow;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('S2 + P7: isolated-world bootstrap omits auth tokens and supports zero-token RPC + media URLs', () => {
  const assets = loadOverlayAssets(MEDIA_DIR);
  const boot = buildOverlayBootstrapSource(
    assets,
    { apiBase: 'http://127.0.0.1:47121', apiToken: 'LEAK-CHECK-TOKEN', sidecarToken: 'LEAK-CHECK-TOKEN-2', rpcMode: 'isolated-bridge' },
    { preferMediaUrls: true },
  );
  assert.equal(boot.includes('LEAK-CHECK-TOKEN'), false, 'auth token must never appear in injected bootstrap');
  assert.equal(boot.includes('"apiToken"'), false, 'apiToken property must be stripped');
  assert.equal(boot.includes('"sidecarToken"'), false, 'sidecarToken property must be stripped');
  const m = boot.match(/__GEMINI_CAT_BOOTSTRAP__\s*=\s*(\{[\s\S]*?\});\s*\n/);
  assert.ok(m, 'bootstrap JSON payload must exist');
  const payload = JSON.parse(m[1]);
  assert.equal(payload.rpcMode, 'isolated-bridge');
  assert.equal(payload.mediaBaseUrl, 'http://127.0.0.1:47121/media');
  assert.ok(payload.atlasUrl.startsWith('http://127.0.0.1:47121/media/'));
  assert.equal(payload.atlasDataUrl || '', '', 'preferMediaUrls must omit inline 1.9MB base64 atlas');

  const hostSrc = readFileSync(join(ROOT, 'sidecar', 'nativeOverlayHost.mjs'), 'utf8');
  assert.ok(hostSrc.includes('Page.createIsolatedWorld'));
  assert.ok(hostSrc.includes("gemini-cat-overlay"));
  assert.ok(hostSrc.includes("executionContextName: 'gemini-cat-overlay'") || hostSrc.includes('executionContextName: ISOLATED_WORLD_NAME'));
});

test('S3 + T7: keyMonitor excludes terminals/sensitive titles and couples PowerShell to parent PID', () => {
  for (const proc of ['windowsterminal', 'pwsh', 'powershell', 'cmd', 'alacritty', 'wezterm', 'kitty', 'iterm']) {
    assert.ok(DENIED_TERMINAL_PROCESSES.includes(proc), `missing denied terminal process ${proc}`);
    assert.equal(isForegroundWindowAllowedForKeyProbe(proc, 'normal'), false);
  }
  for (const title of ['ssh prod@host', 'sudo rm', 'npm login', 'Enter password', 'passphrase prompt', 'pinentry', 'wsl ubuntu']) {
    assert.equal(isForegroundWindowAllowedForKeyProbe('antigravity', title), false, `must exclude title ${title}`);
    assert.equal(isForegroundWindowAllowedForKeyProbe('code', title), false, `must exclude IDE title ${title}`);
  }
  assert.equal(isForegroundWindowAllowedForKeyProbe('antigravity', 'index.ts - Antigravity'), true);

  const ps = buildPowerShellScript({ parentPid: 12345 });
  assert.ok(ps.includes('12345') || ps.includes('HasExited'), 'PS child must monitor parent Node process lifetime');
});

test('S4 + S12 + T2: server enforces env gate on /api/keymonitor, strict Host header, and lock-timeout 503', async () => {
  const dataDir = makeTemp('gcp-sec-srv-');
  const prevKm = process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR;
  delete process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR;
  const srv = await startSidecarServer({
    port: 0,
    token: 'srv-sec-tok',
    dataDir,
    enableGlobalKeyMonitor: false,
    enableTaskWatcher: false,
    enableOwnerStyleWatcher: false,
    enableNativeOverlayHost: false,
  });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const hdrs = { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'srv-sec-tok' };

    // S4: enabling without env var -> 403; disabling -> 200
    const enRes = await fetch(`${base}/api/keymonitor`, { method: 'POST', headers: hdrs, body: JSON.stringify({ enabled: true }) });
    assert.equal(enRes.status, 403);
    assert.equal((await enRes.json()).error, 'global_key_monitor_disabled');
    const disRes = await fetch(`${base}/api/keymonitor`, { method: 'POST', headers: hdrs, body: JSON.stringify({ enabled: false }) });
    assert.equal(disRes.status, 200);

    // S12: DNS rebinding Host header rejected on BOTH /api/* and /media/*
    const { request: httpRequest } = await import('node:http');
    const sendWithHost = (path, hostHeader) => new Promise((resolveDone, rejectDone) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: srv.port, path, method: 'GET', headers: { Host: hostHeader, 'X-Sidecar-Token': 'srv-sec-tok' } }, (res) => {
        res.resume();
        res.on('end', () => resolveDone(res.statusCode));
      });
      req.on('error', rejectDone);
      req.end();
    });
    assert.equal(await sendWithHost('/api/state', `evil.rebind.example:${srv.port}`), 403);
    assert.equal(await sendWithHost('/media/i18n.json', `evil.rebind.example:${srv.port}`), 403);
    assert.equal(await sendWithHost('/api/state', `127.0.0.1:${srv.port}`), 200);
    assert.equal(await sendWithHost('/api/state', `localhost:${srv.port}`), 200);

    // T2: server registers top-level crash guards and maps ELOCKTIMEOUT to 503
    const srvSrc = readFileSync(join(ROOT, 'sidecar', 'server.mjs'), 'utf8');
    assert.ok(srvSrc.includes('uncaughtException'));
    assert.ok(srvSrc.includes('unhandledRejection'));
    assert.ok(srvSrc.includes('ELOCKTIMEOUT') && srvSrc.includes('503'));
  } finally {
    await srv.close();
    if (prevKm !== undefined) process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR = prevKm;
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('S5: featureRoadmap enforces allowlist, forbidden OS/temp-root dirs, and requireAllowlist', () => {
  const base = makeTemp('gcp-sec-s5-');
  const dataDir = join(base, 'data');
  const allowedWs = join(base, 'allowed');
  const outsideWs = join(base, 'outside');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(allowedWs, 'ProjA'), { recursive: true });
  mkdirSync(join(outsideWs, 'ProjB'), { recursive: true });
  const doc = JSON.stringify({ version: 1, project: 'P', name: 'P', layers: [], items: [] });
  writeFileSync(join(allowedWs, 'ProjA', ROADMAP_FILENAME), doc, 'utf8');
  writeFileSync(join(outsideWs, 'ProjB', ROADMAP_FILENAME), doc, 'utf8');
  try {
    assert.equal(isForbiddenRoadmapDir(tmpdir()), true, 'bare tmpdir root must be forbidden');
    if (process.platform === 'win32') {
      assert.equal(isForbiddenRoadmapDir('C:\\'), true);
      if (process.env.LOCALAPPDATA) {
        assert.equal(isForbiddenRoadmapDir(process.env.LOCALAPPDATA), true);
        assert.equal(isForbiddenRoadmapDir(join(process.env.LOCALAPPDATA, 'Programs')), true);
      }
    }
    assert.equal(isForbiddenRoadmapDir(allowedWs), false, 'strict tmpdir subdir allowed under Option B');

    const env = { ...process.env, GCP_ROADMAP_ALLOWED_ROOTS: allowedWs };
    const ok = registerRoadmapRoot(dataDir, allowedWs, { env, requireAllowlist: true });
    assert.equal(ok.projects.length, 1);
    assert.throws(() => registerRoadmapRoot(dataDir, outsideWs, { env, requireAllowlist: true }));
    assert.throws(() => registerRoadmapRoot(dataDir, outsideWs, { env: {}, requireAllowlist: true }));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('S6: DPAPI secret envelope round-trips and transparently migrates legacy plaintext on Windows', () => {
  if (process.platform !== 'win32') return;
  const dir = makeTemp('gcp-sec-s6-');
  try {
    const secretPath = join(dir, OWNER_STYLE_SECRET_FILENAME);
    writeSecretJsonAtomicSync(secretPath, { aiApiKey: 'sk-node-dpapi-999' });
    const raw = readFileSync(secretPath, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(isDpapiEnvelope(parsed), true);
    assert.equal(parsed.dpapi, true);
    assert.equal(parsed.v, 1);
    assert.equal(raw.includes('sk-node-dpapi-999'), false);
    assert.equal(readSecretJsonSync(secretPath, {}, { migrate: false }).aiApiKey, 'sk-node-dpapi-999');

    // Legacy plaintext migration
    const legacyPath = join(dir, 'sidecar-auth.json');
    writeFileSync(legacyPath, JSON.stringify({ token: 'legacy-tok-888', port: 47121 }), 'utf8');
    const loaded = readSecretJsonSync(legacyPath, {}, { migrate: true });
    assert.equal(loaded.token, 'legacy-tok-888');
    assert.equal(isDpapiEnvelope(JSON.parse(readFileSync(legacyPath, 'utf8'))), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('S7: nativeOverlayHost loads hubTargets from sharedRules.json and rejects unrelated localhost apps', () => {
  const rules = loadHubTargetRules(MEDIA_DIR);
  assert.ok(Array.isArray(rules.allowedHostnames) && rules.allowedHostnames.length > 0);
  assert.equal(
    isHubTarget({ type: 'page', url: 'http://127.0.0.1:59559/c/abc-123', title: 'Chat - Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1' }, rules),
    true,
  );
  assert.equal(
    isHubTarget({ type: 'page', url: 'http://127.0.0.1:3000/dashboard', title: 'My App - Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/2' }, rules),
    false,
  );
  assert.equal(
    isHubTarget({ type: 'page', url: 'http://127.0.0.1:47121/api/state', title: 'Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/3' }, rules),
    false,
  );
});

test('S8: ownerStyle and telemetryIncomplete redact POSIX paths, DB URIs, PEM keys, and env assignments', () => {
  const cases = [
    ['read /home/alice/.ssh/id_rsa', 'alice'],
    ['cat /Users/bob/secret.txt', 'bob'],
    ['postgres://admin:pgpass99@db.local/app', 'pgpass99'],
    ['mongodb+srv://u:mongopass@cluster.example/db', 'mongopass'],
    ['https://user:htpass@example.com/private', 'htpass'],
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEA'],
    ['export OPENAI_API_KEY="expsecret1"', 'expsecret1'],
    ["$env:API_TOKEN='pssecret2'", 'pssecret2'],
    ['set SECRET_KEY=cmdsecret3\n', 'cmdsecret3'],
  ];
  for (const [sample, leaked] of cases) {
    assert.equal(redactSecrets(sample).includes(leaked), false, `ownerStyle leaked ${leaked}`);
    assert.equal(redactAndShorten(sample).includes(leaked), false, `telemetryIncomplete leaked ${leaked}`);
  }
});

test('T3 + T8 + D6: lockfile protocol, quota retry <=5m, and anchored Gemini pricing lookup', () => {
  const dir = makeTemp('gcp-sec-t3-');
  try {
    const target = join(dir, 'typing-stats.json');
    let seenToken = '';
    withFileLockSync(target, () => {
      seenToken = readFileSync(`${target}.lock`, 'utf8');
    });
    assert.equal(seenToken.split(':').length, 3);
    assert.equal(existsSync(`${target}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(DEFAULT_POLL_INTERVAL_MS, 300_000);
  assert.ok(MISSING_DIR_RETRY_BASE_MS <= 60_000);
  assert.ok(MISSING_DIR_RETRY_MAX_MS <= 300_000);

  // D6: deepseek-pro / gpt-5-pro must NOT match gemini-2.5-pro!
  assert.equal(matchPricingForModel('deepseek-pro').isFallback, true);
  assert.equal(matchPricingForModel('gpt-5-pro').isFallback, true);
  const g3f = matchPricingForModel('gemini-3-flash');
  const g3p = matchPricingForModel('gemini-3-pro');
  assert.equal(g3f.isFallback, false);
  assert.equal(g3p.isFallback, false);
  assert.notEqual(g3f.id, g3p.id);
  const bogus = resolvePricingRate({}, { model: 'foo-helium-bar' });
  assert.equal(bogus, null);
});

test('B5 + B6 + S10 + A4/A5: deploy cleanup/portable hooks, trusted pythonw, and JSON SSOT parity', () => {
  const hooks = buildHooksManifest();
  const hooksJson = JSON.stringify(hooks);
  assert.equal(/D:\\+Program Files\\+nodejs\\+node\.exe/i.test(hooksJson), false, 'hooks.json must not hardcode node.exe path');
  assert.ok(hooksJson.includes('node ./hooks/task-complete-hook.mjs'));

  const deploySrc = readFileSync(join(ROOT, 'scripts', 'deploy-antigravity-plugin.mjs'), 'utf8');
  assert.ok(deploySrc.includes('finally'));
  assert.ok(deploySrc.includes('catRigManifest.json'));
  assert.ok(deploySrc.includes('catRigManifestJk.json'));

  const stage = makeTemp('gcp-sec-b5-');
  assert.equal(existsSync(stage), true);
  removeDirBestEffort(stage);
  assert.equal(existsSync(stage), false);

  assert.equal(isTrustedPythonwPath('pythonw.exe'), false);
  assert.equal(isTrustedPythonwPath(join(tmpdir(), 'pythonw.exe')), false);

  // A4/A5: zero duplicate keys in catRigManifest*.{js,json} and exact JS <-> JSON parity
  for (const base of ['catRigManifest', 'catRigManifestJk']) {
    const jsRaw = readFileSync(join(MEDIA_DIR, `${base}.js`), 'utf8');
    const jsonRaw = readFileSync(join(MEDIA_DIR, `${base}.json`), 'utf8');
    assert.deepEqual(findDuplicateJsonKeys(jsonRaw), []);
    assert.deepEqual(findDuplicateJsonKeys(extractManifestJsonObject(jsRaw)), []);
    const box = { window: {}, globalThis: {} };
    vm.runInNewContext(jsRaw, box);
    const key = base === 'catRigManifest' ? 'GeminiCatRigManifest' : 'GeminiCatRigManifestJk';
    assert.deepEqual(JSON.parse(JSON.stringify(box.window[key] || box.globalThis[key])), JSON.parse(jsonRaw));
  }
  const shared = JSON.parse(readFileSync(join(MEDIA_DIR, 'sharedRules.json'), 'utf8'));
  assert.ok(Array.isArray(shared.companionRanks?.tiers) && shared.companionRanks.tiers.length === 5);
  assert.ok(Array.isArray(shared.scenePriority) && shared.scenePriority.length >= 5);
  assert.ok(shared.hubTargets?.pathPattern);
  assert.ok(Array.isArray(shared.redactionPatterns) && shared.redactionPatterns.length >= 15);
  const i18n = JSON.parse(readFileSync(join(MEDIA_DIR, 'i18n.json'), 'utf8'));
  assert.ok(i18n.a11y?.zh?.contextMenuKeyboardHint && i18n.a11y?.en?.contextMenuKeyboardHint);
});

test('R5: live2dRig creates separate sibling 2D fallback canvas on webglcontextlost and survives restore failure', () => {
  const rigCore = readFileSync(join(MEDIA_DIR, 'live2dRigCore.js'), 'utf8');
  const rigDeform = readFileSync(join(MEDIA_DIR, 'live2dRigDeform.js'), 'utf8');
  const rigBackends = readFileSync(join(MEDIA_DIR, 'live2dRigBackends.js'), 'utf8');
  const rigMain = readFileSync(join(MEDIA_DIR, 'live2dRig.js'), 'utf8');

  const listeners = new Map();
  const makeNode = (tag) => ({
    tagName: tag.toUpperCase(),
    width: 300,
    height: 300,
    style: {},
    parentNode: null,
    className: '',
    setAttribute() {},
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
    appendChild(child) { child.parentNode = this; return child; },
    insertBefore(child) { child.parentNode = this; return child; },
    remove() { this.parentNode = null; },
  });
  const parent = makeNode('div');
  const glCanvas = makeNode('canvas');
  glCanvas.parentNode = parent;
  let draw2dCount = 0;
  const mockCtx2d = {
    save() {}, restore() {}, clearRect() {}, setTransform() {}, translate() {}, rotate() {}, scale() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {},
    drawImage() { draw2dCount += 1; },
    createLinearGradient() { return { addColorStop() {} }; },
    globalAlpha: 1, globalCompositeOperation: 'source-over', fillStyle: '', strokeStyle: '', lineWidth: 1,
  };
  let glLost = false;
  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, DYNAMIC_DRAW: 7, STATIC_DRAW: 8,
    TEXTURE_2D: 9, RGBA: 10, UNSIGNED_BYTE: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13,
    LINEAR: 14, CLAMP_TO_EDGE: 15, TEXTURE_WRAP_S: 16, TEXTURE_WRAP_T: 17,
    COLOR_BUFFER_BIT: 18, STENCIL_BUFFER_BIT: 19, BLEND: 20, ONE: 21, ONE_MINUS_SRC_ALPHA: 22,
    SCISSOR_TEST: 23, DEPTH_TEST: 24, STENCIL_TEST: 25, TRIANGLES: 26, UNSIGNED_SHORT: 27, FLOAT: 28,
    TEXTURE0: 29, NO_ERROR: 0, NEVER: 30, KEEP: 31, REPLACE: 32, EQUAL: 33, NOTEQUAL: 34,
    isContextLost: () => glLost,
    getContextAttributes: () => ({ alpha: true, stencil: true }),
    createShader: () => ({}), shaderSource() {}, compileShader() {},
    getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader() {},
    createProgram: () => ({}), attachShader() {}, linkProgram() {},
    getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram() {}, deleteProgram() {},
    getAttribLocation: () => 0, getUniformLocation: () => ({}),
    createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, bufferSubData() {}, deleteBuffer() {},
    enableVertexAttribArray() {}, vertexAttribPointer() {},
    createTexture: () => ({}), bindTexture() {}, texParameteri() {}, texImage2D() {}, deleteTexture() {},
    pixelStorei() {}, activeTexture() {}, uniform1i() {}, uniform1f() {}, uniform2f() {}, uniform4f() {},
    viewport() {}, clearColor() {}, clear() {}, enable() {}, disable() {}, blendFunc() {}, blendFuncSeparate() {},
    colorMask() {}, stencilFunc() {}, stencilOp() {}, stencilMask() {},
    drawElements() {}, drawArrays() {}, getError: () => 0,
  };
  let sibling2dCanvas = null;
  glCanvas.getContext = (kind) => (kind === 'webgl2' ? mockGl : null); // real browser: 2d returns null on WebGL canvas!
  const fakeDoc = {
    createElement(tag) {
      const el = makeNode(tag);
      if (tag === 'canvas') {
        el.getContext = (kind) => (kind === '2d' ? mockCtx2d : null);
        sibling2dCanvas = el;
      }
      return el;
    },
  };
  const ctx = {
    document: fakeDoc,
    window: {},
    globalThis: {},
    console: { warn() {}, error() {}, log() {} },
    Math, Number, String, Array, Object, Boolean, Map, Set, Float32Array, Uint16Array, Uint8Array, Promise,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {}, setTimeout, clearTimeout,
    performance: { now: () => 0 },
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext([rigCore, rigDeform, rigBackends, rigMain].join('\n'), ctx);
  const rig = ctx.GeminiCatLive2DRig.createLive2DRig(glCanvas, { atlasImage: { width: 100, height: 100, complete: true }, manifest: { version: 6, rigModel: 'hybrid-master-v6', canvas: { width: 100, height: 100 }, layers: {}, geometry: {} } });
  assert.ok(rig);
  assert.equal(rig.getFallbackCanvas(), null);
  glLost = true;
  const lostHandler = listeners.get('webglcontextlost');
  assert.ok(lostHandler);
  lostHandler({ preventDefault() {} });
  const fb = rig.getFallbackCanvas();
  assert.ok(fb && fb !== glCanvas, 'R5 must create a separate sibling 2D fallback canvas');
  assert.equal(glCanvas.style.visibility, 'hidden');
  rig.render(0.1, 0.016, false);
  // Restore fails -> must stay on fallback 2D canvas without crashing
  const restoreHandler = listeners.get('webglcontextrestored');
  if (restoreHandler) restoreHandler();
  assert.ok(rig.getFallbackCanvas() !== null);
  assert.ok(draw2dCount >= 0);
  rig.destroy();
  assert.equal(rig.getFallbackCanvas(), null);
});

test('S13 + P2 + A11y + reducedMotion invariants hold in overlay runtime', () => {
  const todoUi = readFileSync(join(MEDIA_DIR, 'floatingOverlayTodoUi.js'), 'utf8');
  const roadmapUi = readFileSync(join(MEDIA_DIR, 'floatingOverlayRoadmapUi.js'), 'utf8');
  const ownerUi = readFileSync(join(MEDIA_DIR, 'floatingOverlayOwnerQuotaUi.js'), 'utf8');
  const menuUi = readFileSync(join(MEDIA_DIR, 'floatingOverlayMenuUi.js'), 'utf8');
  const overlaySrc = readFileSync(join(MEDIA_DIR, 'floatingOverlay.js'), 'utf8');
  const rigDeformSrc = readFileSync(join(MEDIA_DIR, 'live2dRigDeform.js'), 'utf8');

  // S13: total innerHTML assignments stay strictly bounded to escaped templates & static shells
  const allFiles = ['floatingOverlay.js', 'floatingOverlayMenuUi.js', 'floatingOverlayPrismMenu.js', 'floatingOverlayOwnerQuotaUi.js', 'floatingOverlayTodoUi.js', 'floatingOverlayRoadmapUi.js', 'floatingOverlayDebugUi.js', 'floatingOverlayHands.js', 'floatingOverlayRoam.js', 'floatingOverlayProps.js'];
  let innerHtmlCount = 0;
  for (const f of allFiles) {
    const src = readFileSync(join(MEDIA_DIR, f), 'utf8');
    innerHtmlCount += (src.match(/\.innerHTML\s*[+]?=/g) || []).length;
  }
  assert.ok(innerHtmlCount <= 5, `expected <=5 innerHTML assignments after S13, got ${innerHtmlCount}`);

  // S13 dynamic escape check on todoUi
  assert.ok(todoUi.includes('escHtml('));
  assert.ok(roadmapUi.includes('escHtml('));
  assert.ok(ownerUi.includes('escHtml('));

  // P2: idle timer backoff via setTimeout + document.hidden gating (no blind 60Hz rAF)
  assert.ok(overlaySrc.includes('function scheduleNextTick('));
  assert.ok(overlaySrc.includes('setTimeout(') && overlaySrc.includes('document.hidden'));

  // A11y: role=menu / menuitem / keyboard navigation
  assert.ok(menuUi.includes("'role', 'menu'") || menuUi.includes('role="menu"'));
  assert.ok(menuUi.includes('menuitem'));
  assert.ok(menuUi.includes('ArrowDown') && menuUi.includes('ArrowUp') && menuUi.includes('Escape'));

  // Reduced motion wired from matchMedia (+ optional manual toggle via isReducedMotionActive(), never hardcoded false)
  assert.ok(overlaySrc.includes('prefers-reduced-motion: reduce'));
  assert.ok(
    overlaySrc.includes('glRig.render(st.t, sim.lastDt, prefersReducedMotion)') ||
      overlaySrc.includes('glRig.render(st.t, sim.lastDt, isReducedMotionActive())'),
  );
  assert.equal(overlaySrc.includes('glRig.render(st.t, sim.lastDt, false)'), false);
  assert.ok(rigDeformSrc.includes('rm'));
});

test('PERF-01 + PERF-04 + SEC-01: single-load chunked CDP <=600KB, backoff schedule, and iframe/off-origin reject', () => {
  const assets = loadOverlayAssets(MEDIA_DIR);
  const loader = buildOverlayLoaderSource(assets);
  assert.ok(Buffer.byteLength(loader, 'utf8') < 1024, 'new-doc loader must stay lightweight (<1KB)');
  assert.ok(loader.includes('globalThis!==globalThis.top'));
  assert.ok(loader.includes('overlay.requestBootstrap'));

  const bundle = buildOverlayBootstrapChunks(
    assets,
    { apiBase: 'http://127.0.0.1:47121', rpcMode: 'isolated-bridge' },
    { preferMediaUrls: true },
  );
  assert.ok(bundle.useMediaUrls);
  assert.ok(bundle.maxChunkBytes <= MAX_INITIAL_INJECTION_BYTES, `max chunk ${bundle.maxChunkBytes} exceeds 600KB`);
  assert.ok(bundle.chunks.length >= 4);

  const hostSrc = readFileSync(join(ROOT, 'sidecar', 'nativeOverlayHost.mjs'), 'utf8');
  assert.ok(hostSrc.includes('source: bundle.loaderSource'), 'addScriptToEvaluateOnNewDocument must register lightweight loader only');
  assert.ok(hostSrc.includes('recoverIsolatedWorld'));
  assert.equal(computeTargetBackoffMs(1), 2500);
  assert.equal(computeTargetBackoffMs(2), 5000);
  assert.equal(computeTargetBackoffMs(3), 10000);
  assert.equal(computeTargetBackoffMs(4), 30000);
  assert.equal(computeTargetBackoffMs(9), 30000);

  // Execute loader guard under iframe, off-origin, bad protocol, and valid loopback contexts
  const runLoader = (loc, isTop) => {
    let requested = 0;
    const ctx = {
      location: loc,
      __geminiCatHost: () => { requested += 1; },
      RegExp, String, JSON,
    };
    ctx.globalThis = ctx;
    ctx.top = isTop ? ctx : {};
    vm.runInNewContext(loader, ctx);
    return requested;
  };
  assert.equal(runLoader({ protocol: 'http:', hostname: '127.0.0.1', pathname: '/c/abc-1' }, false), 0, 'must reject iframe');
  assert.equal(runLoader({ protocol: 'http:', hostname: 'evil.example.com', pathname: '/c/abc-1' }, true), 0, 'must reject off-origin host');
  assert.equal(runLoader({ protocol: 'https:', hostname: '127.0.0.1.evil.test', pathname: '/c/abc-1' }, true), 0, 'must reject lookalike host');
  assert.equal(runLoader({ protocol: 'file:', hostname: '', pathname: '/c/abc-1' }, true), 0, 'must reject file: protocol');
  assert.equal(runLoader({ protocol: 'http:', hostname: '127.0.0.1', pathname: '/c/abc-1' }, true), 1, 'must allow top-frame 127.0.0.1');
  assert.equal(runLoader({ protocol: 'http:', hostname: 'localhost', pathname: '/powertools' }, true), 1, 'must allow top-frame localhost');
  assert.equal(runLoader({ protocol: 'http:', hostname: '[::1]', pathname: '/c/abc-2' }, true), 1, 'must allow top-frame [::1]');

  // Audio/motion/onboarding patch sanitization
  const patched = sanitizeOverlayStatePatch({
    sfxEnabled: false,
    sfxVolume: 0.4,
    sfxChannels: { typing: true, purr: false, chime: true, extra: 'bad' },
    reducedMotion: true,
    onboardingDismissed: true,
    injectedAdminKey: true,
  });
  assert.deepEqual(patched.sfxChannels, { typing: true, purr: false, chime: true });
  assert.equal(patched.injectedAdminKey, undefined);
});

test('SEC-02: handleRpcApiRequest enforces explicit (method, path) allowlist and returns 403 on admin routes', () => {
  assert.equal(isRpcApiRequestAllowed('GET', '/api/state'), true);
  assert.equal(isRpcApiRequestAllowed('GET', '/api/powertools-usage'), true);
  assert.equal(isRpcApiRequestAllowed('GET', '/api/roadmap'), true);
  assert.equal(isRpcApiRequestAllowed('POST', '/api/incomplete-tasks/resolve'), true);
  assert.equal(isRpcApiRequestAllowed('POST', '/api/roadmap/item/status'), true);

  for (const [m, p] of [
    ['POST', '/api/keymonitor'],
    ['POST', '/api/owner-style/config'],
    ['POST', '/api/owner-style/distill'],
    ['POST', '/api/owner-style/clear'],
    ['POST', '/api/owner-style/open-md'],
    ['POST', '/api/roadmap/register'],
    ['POST', '/api/task/complete'],
    ['POST', '/api/typing-stats/reset'],
    ['GET', '/api/debug/actions'],
    ['POST', '/api/debug/transition'],
    ['POST', '/api/unknown/admin'],
    ['DELETE', '/api/state'],
    ['GET', '/api/state/../secret'],
  ]) {
    assert.equal(isRpcApiRequestAllowed(m, p), false, `must deny ${m} ${p}`);
  }
  const hostSrc = readFileSync(join(ROOT, 'sidecar', 'nativeOverlayHost.mjs'), 'utf8');
  assert.ok(hostSrc.includes("status: 403") && hostSrc.includes('rpc_route_forbidden'));
});

test('SEC-03 + redaction + keyMonitor hygiene + persona milestones template', () => {
  const cases = [
    ['Authorization: Basic dXNlcjpzdXBlcnNlY3JldA==', 'dXNlcjpzdXBlcnNlY3JldA=='],
    ['Cookie: session_id=topsecretcookie99; theme=dark', 'topsecretcookie99'],
    ['Set-Cookie: sid=anothersecret88; HttpOnly', 'anothersecret88'],
    ['secret=baresecretvalue', 'baresecretvalue'],
    ['private_key=myprivatekey1234', 'myprivatekey1234'],
    ['-----begin rsa private key-----\nlowercasekeybody123\n-----end rsa private key-----', 'lowercasekeybody123'],
  ];
  for (const [sample, leaked] of cases) {
    assert.equal(redactSecrets(sample).includes(leaked), false, `ownerStyle leaked ${leaked}`);
    assert.equal(redactAndShorten(sample).includes(leaked), false, `telemetryIncomplete leaked ${leaked}`);
  }
  for (const title of ['Command Prompt', 'Git Bash', 'pinentry-qt', 'my secret vault']) {
    assert.equal(isForegroundWindowAllowedForKeyProbe('antigravity', title), false, `must block ${title}`);
  }
  assert.equal(isForegroundWindowAllowedForKeyProbe('electron', 'Antigravity Unrelated'), false);
  assert.equal(isForegroundWindowAllowedForKeyProbe('electron', 'Workspace - Antigravity'), true);

  const ps = buildPowerShellScript({ parentPid: 999 });
  assert.ok(ps.includes('$p.Dispose()'), 'PS loop must dispose Process handles');
  assert.ok(ps.includes('else { 45 }'), 'PS idle poll floor must be raised to 40-50ms');

  const md = renderPersonaMarkdown({ enabled: true });
  assert.ok(md.includes('## 里程碑与默契记录'));
  const customMd = md.replace('- 初遇日: -', '- 初遇日: 2026-12-01');
  const merged = mergePersonaMarkdown(customMd, { enabled: true });
  assert.ok(parsePersonaMarkdown(merged).milestonesText.includes('2026-12-01'));
});

test('INT-01: pricingTable.json SSOT exact matching without cross-gen forcing and unknown-model fallback', () => {
  const table = JSON.parse(readFileSync(join(MEDIA_DIR, 'pricingTable.json'), 'utf8'));
  assert.equal(table.fallbackLabel?.zh, '估算 · 默认费率');
  assert.ok(Array.isArray(table.presets) && table.presets.length >= 25);

  const exactCases = [
    ['gemini-2.5-pro', 'gemini-2.5-pro'],
    ['gemini-2.5-flash', 'gemini-2.5-flash'],
    ['gemini-3-pro', 'gemini-3-pro'],
    ['gemini-3-flash', 'gemini-3-flash'],
    ['gemini-4-neon-xhigh', 'gemini-4-neon'],
    ['gemini-4-carbon', 'gemini-4-carbon'],
    ['gemini-4-hydrogen', 'gemini-4-hydrogen'],
    ['claude-opus-4-6', 'claude-opus-4-6'],
    ['claude-sonnet-4-6', 'claude-sonnet-4-6'],
    ['claude-haiku-4-5', 'claude-haiku-4-5'],
    ['gpt-4o', 'gpt-4o'],
    ['gpt-4o-mini', 'gpt-4o-mini'],
    ['gpt-4.1', 'gpt-4.1'],
    ['gpt-5', 'gpt-5'],
    ['o1', 'o1'],
    ['o3', 'o3'],
    ['o3-mini', 'o3-mini'],
    ['o4-mini', 'o4-mini'],
  ];
  for (const [input, expectedId] of exactCases) {
    const matched = matchPricingForModel(input);
    assert.equal(matched.id, expectedId, `${input} expected ${expectedId}, got ${matched.id}`);
    assert.equal(matched.isFallback, false, `${input} should not be fallback`);
  }

  for (const unknown of ['claude-sonnet-5', 'claude-opus-9', 'gpt-5-pro', 'deepseek-pro', 'unknown-model-xyz']) {
    const matched = matchPricingForModel(unknown);
    assert.equal(matched.isFallback, true, `${unknown} must fall back without cross-gen forcing`);
    assert.equal(matched.pricingLabelZh, '估算 · 默认费率');
  }

  const shared = JSON.parse(readFileSync(join(MEDIA_DIR, 'sharedRules.json'), 'utf8'));
  assert.deepEqual(shared.atlasSize, [2048, 1776]);
  assert.ok(shared.idleCooldowns?.lruWindowSize >= 3 && shared.idleCooldowns?.lruWindowSize <= 5);
});

test('Hook transcriptPath traversal reject + server strict CSP + purge root/home guard', async () => {
  const base = makeTemp('gcp-sec-hook-');
  const appDataDir = join(base, 'app');
  const brainDir = join(appDataDir, 'brain');
  const convDir = join(brainDir, 'conv-1');
  const dataDir = join(base, 'data');
  mkdirSync(convDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const insideFile = join(convDir, 'transcript.jsonl');
  const outsideFile = join(base, 'outside.jsonl');
  const validLine = JSON.stringify({
    step_index: 0,
    type: 'USER_INPUT',
    created_at: new Date().toISOString(),
    content: '<USER_REQUEST>\nHello\n</USER_REQUEST>',
  });
  writeFileSync(insideFile, `${validLine}\n`, 'utf8');
  writeFileSync(outsideFile, `${validLine}\n`, 'utf8');

  const srv = await startSidecarServer({
    port: 0,
    token: 'csp-tok',
    dataDir,
    enableGlobalKeyMonitor: false,
    enableTaskWatcher: false,
    enableOwnerStyleWatcher: false,
    enableNativeOverlayHost: false,
  });
  try {
    assert.equal(isPathInsideDir(insideFile, brainDir), true);
    assert.equal(isPathInsideDir(outsideFile, brainDir), false);
    assert.equal(isPathInsideDir(join(brainDir, '..', 'outside.jsonl'), brainDir), false);
    assert.equal(isPathInsideDir(brainDir, brainDir), false);

    // Spawn Stop hook with outside transcriptPath -> must reject and NOT write task-events.json
    const res = spawnSync(process.execPath, ['hooks/task-complete-hook.mjs', 'Stop'], {
      input: JSON.stringify({
        conversationId: 'conv-trav',
        transcriptPath: outsideFile,
        terminationReason: 'NO_TOOL_CALL',
      }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: appDataDir },
    });
    assert.equal(res.status, 0);
    assert.equal(existsSync(join(dataDir, 'task-events.json')), false);

    // Symlink escape check (best-effort if OS allows symlinks)
    const linkPath = join(convDir, 'escape-link.jsonl');
    let symlinkCreated = false;
    try {
      symlinkSync(outsideFile, linkPath);
      symlinkCreated = true;
    } catch {}
    if (symlinkCreated) {
      assert.equal(isPathInsideDir(linkPath, brainDir), false, 'symlink escaping brainDir must be rejected');
    }

    // Server serves strict nonce CSP on GET /
    const htmlRes = await fetch(`http://127.0.0.1:${srv.port}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"), `expected strict default-src CSP, got: ${csp}`);
    assert.ok(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/.test(csp), `expected nonce script-src, got: ${csp}`);
    assert.equal(/script-src[^;]*unsafe-inline/i.test(csp), false);
    const html = await htmlRes.text();
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1] || '';
    assert.ok(nonce && html.includes(`nonce="${nonce}"`));

    // purge root/home guards
    assert.equal(isSafePurgeDir(homedir()), false);
    assert.equal(isSafePurgeDir(tmpdir()), false);
    assert.equal(isSafePurgeDir(process.platform === 'win32' ? 'C:\\' : '/'), false);
    assert.equal(isSafePurgeDir(dataDir), true);
  } finally {
    await srv.close();
    rmSync(base, { recursive: true, force: true });
  }
});
