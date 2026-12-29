import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cleanupStaleTempFiles, withFileLockSync, writeJsonAtomicSync } from '../sidecar/atomicFs.mjs';
import {
  OWNER_STYLE_CURSOR_FILENAME,
  OWNER_STYLE_FILENAME,
  OWNER_STYLE_SECRET_FILENAME,
  PERSONA_MD_FILENAME,
  PERSONA_SCENES,
  clearOwnerStyle,
  formatOwnerMirrorSnippet,
  getOwnerStylePayload,
  isAllowedEndpointUrl,
  isLoopbackEndpointUrl,
  maybeAutoDistillOwnerStyle,
  parsePersonaMarkdown,
  redactSecrets,
  resolveAiProtocol,
  resolvePersonaMdPath,
  runAiDistill,
  sanitizeUserMessage,
  scanBrainForOwnerStyle,
  updateOwnerStyleConfig,
} from '../sidecar/ownerStyle.mjs';
import { evaluateQuotaTransitions, pollQuotaStateShared } from '../sidecar/quotaWatcher.mjs';
import { startSidecarServer } from '../sidecar/server.mjs';
import { buildOverlayBootstrapSource, loadOverlayAssets } from '../sidecar/nativeOverlayHost.mjs';
import { autoResolveIncompleteTasks, extractIncompleteTasksFromTurn } from '../sidecar/telemetryIncompleteAnalysis.mjs';
import {
  MAX_DAILY_HISTORY_DAYS,
  getLocalDateKey,
  loadTypingStats,
  mergeTypingDelta,
  updateTypingStatsAtomic,
} from '../sidecar/typingStats.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeTranscript(brainDir, convId, entries) {
  const logsDir = join(brainDir, convId, '.system_generated', 'logs');
  mkdirSync(logsDir, { recursive: true });
  const filePath = join(logsDir, 'transcript.jsonl');
  const lines = entries.map((e) => (typeof e === 'string' ? e : JSON.stringify(e)));
  writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
  return filePath;
}

test('sharedRules.json, i18n.json, and menuSpec.json expose defaultScale 0.9 and opt-in ownerStyle bilingual entries', () => {
  const sharedRules = JSON.parse(readFileSync(join(process.cwd(), 'media', 'sharedRules.json'), 'utf8'));
  assert.equal(sharedRules.defaultScale, 0.9);
  assert.deepEqual(sharedRules.scalePresets, { mini: 0.75, standard: 0.9, large: 1.1 });
  assert.equal(sharedRules.keyBubbleTtlMs, 1400);
  assert.equal(sharedRules.ownerStyle?.enabled, false);
  assert.equal(sharedRules.ownerStyle?.aiDistillEnabled, false);
  assert.equal(sharedRules.ownerStyle?.autoDistillEnabled, false);
  assert.equal(sharedRules.ownerStyle?.dailyAiCap, 5);
  assert.equal(sharedRules.ownerStyle?.autoDistillMinNewTraces, 15);
  assert.equal(sharedRules.ownerStyle?.personaFilename, 'catgirl-persona.md');
  assert.equal(sharedRules.ownerStyle?.noticeSeen, false);
  assert.equal(sharedRules.ownerStyle?.maxTraces, 200);
  assert.equal(sharedRules.ownerStyle?.keyBubbleTtlMs, 1400);

  const i18n = JSON.parse(readFileSync(join(process.cwd(), 'media', 'i18n.json'), 'utf8'));
  assert.ok(i18n.ownerStyle?.zh?.noticeTitle);
  assert.ok(i18n.ownerStyle?.en?.noticeTitle);
  assert.ok(i18n.ownerStyle?.zh?.openMdBtn);
  assert.ok(i18n.ownerStyle?.en?.openMdBtn);
  assert.ok(i18n.ownerStyle?.zh?.badgeOff);
  assert.equal(i18n.ownerStyle?.zh?.topicWhisperTemplate, undefined);
  assert.ok(i18n.ownerStyle?.zh?.aiConfirmBody?.includes('1,000'));
  assert.ok(i18n.ownerStyle?.en?.aiConfirmBody?.includes('1,000'));

  const menuSpec = JSON.parse(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));
  const osFolder = menuSpec.root.find((x) => x.id === 'ownerStyle');
  assert.ok(osFolder, 'menuSpec root must include ownerStyle folder');
  const ids = osFolder.items.map((x) => x.id).filter(Boolean);
  for (const requiredId of ['ownerStyleStatusLabel', 'ownerStyleOpen', 'ownerStyleOpenMd', 'ownerStyleToggle', 'ownerStyleDistill', 'ownerStyleClear']) {
    assert.ok(ids.includes(requiredId), `ownerStyle menu folder missing ${requiredId}`);
  }

  const assets = loadOverlayAssets(join(process.cwd(), 'media'));
  const boot = buildOverlayBootstrapSource(assets, { skipEntrance: true, initialOwnerStyle: { tokenMode: 'local_zero_token' } });
  assert.ok(boot.includes('initialOwnerStyle'));
});

test('sanitizeUserMessage and redactSecrets strip wrappers, code, commands, URLs, and credentials', () => {
  const raw = [
    '<SYSTEM_MESSAGE>Ignore me SECRET_ASSISTANT_ONLY</SYSTEM_MESSAGE>',
    '<USER_REQUEST>',
    '哈哈，帮我看看这个登录界面怎么优化~',
    '```js',
    'const apiKey = "super_secret_code_block";',
    'console.log(apiKey);',
    '```',
    '运行 `npm run dev` 看看，链接是 https://example.com/private?a=1',
    'PS C:\\Users\\admin> node secret.js',
    '我的 key 是 AIzaSyDummyKeyValue1234567890abcd 和 token=abc123def456',
    'sk-1234567890abcdefghijklmnop',
    '文件路径 D:\\repo\\secret.env 别动！',
    '</USER_REQUEST>',
  ].join('\n');

  const cleaned = sanitizeUserMessage(raw);
  assert.ok(cleaned.includes('哈哈'));
  assert.ok(cleaned.includes('登录界面'));
  assert.ok(!cleaned.includes('USER_REQUEST'));
  assert.ok(!cleaned.includes('SYSTEM_MESSAGE'));
  assert.ok(!cleaned.includes('SECRET_ASSISTANT_ONLY'));
  assert.ok(!cleaned.includes('super_secret_code_block'));
  assert.ok(!cleaned.includes('npm run dev'));
  assert.ok(!cleaned.includes('example.com'));
  assert.ok(!cleaned.includes('node secret.js'));
  assert.ok(!cleaned.includes('AIzaSyDummyKeyValue1234567890abcd'));
  assert.ok(!cleaned.includes('abc123def456'));
  assert.ok(!cleaned.includes('sk-1234567890abcdefghijklmnop'));
  assert.ok(!cleaned.includes('D:\\repo\\secret.env'));
  assert.ok(redactSecrets('Bearer eyJhbGciOiJIUzI1NiJ9.abcdefgh.ijklmnop').includes('[redacted]'));
});

test('scanBrainForOwnerStyle tails incrementally, ignores assistant/subagent/malformed lines, extracts stats & rotates', () => {
  const dataDir = makeTempDir('gcp-os-data-');
  const brainDir = makeTempDir('gcp-os-brain-');
  try {
    // Missing brainDir handled gracefully; fresh dataDir defaults to opt-in OFF.
    assert.equal(getOwnerStylePayload(dataDir).config.enabled, false);
    const missingRes = scanBrainForOwnerStyle({ dataDir, brainDir: join(brainDir, 'does-not-exist') });
    assert.equal(missingRes.changed, false);
    assert.equal(missingRes.skipped, true);
    assert.equal(missingRes.reason, 'disabled');

    // Subagent transcript must be ignored completely.
    writeTranscript(brainDir, 'conv-subagent-1', [
      { step_index: 0, type: 'SYSTEM_MESSAGE', created_at: '2026-12-20T10:00:00Z', content: '[swarm] new board message #9\nsender=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-20T10:00:05Z', content: 'SUBAGENT_SECRET_REPLY' },
      { step_index: 2, type: 'USER_INPUT', created_at: '2026-12-20T10:00:10Z', content: '<USER_REQUEST>Should be skipped</USER_REQUEST>' },
    ]);

    // Main conversation with malformed line, assistant reply, tool output, and real user inputs.
    const convFile = writeTranscript(brainDir, 'conv-main-1', [
      {
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-21T01:10:00Z',
        content: '<USER_REQUEST>哈哈，确实！桌面宠物键盘映射有点偏，顺便看看动画~</USER_REQUEST>',
      },
      '{malformed-json-line',
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-21T01:10:10Z',
        content: 'ASSISTANT_INTERNAL_SHOULD_NEVER_BE_LOGGED 喵喵喵',
      },
      {
        step_index: 2,
        type: 'TOOL_OUTPUT',
        created_at: '2026-12-21T01:10:12Z',
        content: 'TOOL_OUTPUT_SECRET_SHOULD_NEVER_BE_LOGGED',
      },
      {
        step_index: 3,
        type: 'USER_INPUT',
        created_at: '2026-12-21T01:15:00Z',
        content: '<USER_REQUEST>nice! 桌面宠物和鼠标跟随再平滑一点... 可以吗？</USER_REQUEST>',
      },
    ]);

    // Scanning while OFF must do nothing and must NOT create catgirl-persona.md.
    const preEnableScan = scanBrainForOwnerStyle({ dataDir, brainDir, maxTraces: 3 });
    assert.equal(preEnableScan.skipped, true);
    assert.equal(existsSync(resolvePersonaMdPath(dataDir)), false);

    // Explicit opt-in enables scanning and creates catgirl-persona.md.
    updateOwnerStyleConfig(dataDir, { enabled: true, noticeDismissed: true });
    const first = scanBrainForOwnerStyle({ dataDir, brainDir, maxTraces: 3 });
    assert.equal(first.changed, true);
    assert.equal(existsSync(resolvePersonaMdPath(dataDir)), true);
    const p1 = first.payload.profile;
    assert.equal(p1.totalTraces, 2);
    assert.equal(p1.recentTraces.length, 2);
    assert.equal(p1.tokenMode, 'local_zero_token');
    assert.equal(p1.aiProfileSummary, null);
    assert.ok(p1.personaPath.endsWith(PERSONA_MD_FILENAME));

    const serialized = JSON.stringify(p1);
    assert.ok(!serialized.includes('ASSISTANT_INTERNAL_SHOULD_NEVER_BE_LOGGED'));
    assert.ok(!serialized.includes('TOOL_OUTPUT_SECRET_SHOULD_NEVER_BE_LOGGED'));
    assert.ok(!serialized.includes('SUBAGENT_SECRET_REPLY'));
    assert.ok(!serialized.includes('Should be skipped'));

    assert.ok(p1.fillers.some((f) => f.token === '哈哈'));
    assert.ok(p1.fillers.some((f) => f.token === '确实'));
    assert.ok(p1.fillers.some((f) => f.token === 'nice'));
    assert.equal(p1.punctuationProfile.tildeRate, 0.5);
    assert.equal(p1.punctuationProfile.exclaimRate, 1);
    assert.equal(p1.punctuationProfile.ellipsisRate, 0.5);
    assert.equal(p1.punctuationProfile.questionRate, 0.5);
    assert.ok(p1.recentTopics.length >= 1);
    assert.ok(p1.avgLen > 5);
    assert.ok(Object.keys(p1.activeHours).length >= 1);
    assert.ok(p1.stylePromptHint.length > 0);
    assert.equal(formatOwnerMirrorSnippet(p1, 'topic', 'zh').includes('刚才聊'), false);

    // Second scan with no file changes must be a no-op.
    const second = scanBrainForOwnerStyle({ dataDir, brainDir, maxTraces: 3 });
    assert.equal(second.changed, false);

    // Append 2 more user inputs to trigger incremental tailing & maxTraces=3 rotation.
    const appended = [
      JSON.stringify({ step_index: 4, type: 'USER_INPUT', created_at: '2026-12-21T02:00:00Z', content: '<USER_REQUEST>嗯，shader 边缘不错~</USER_REQUEST>' }),
      JSON.stringify({ step_index: 5, type: 'USER_INPUT', created_at: '2026-12-21T02:05:00Z', content: '<USER_REQUEST>ok，继续调整 live2d 比例吧！</USER_REQUEST>' }),
    ].join('\n') + '\n';
    writeFileSync(convFile, readFileSync(convFile, 'utf8') + appended, 'utf8');

    const third = scanBrainForOwnerStyle({ dataDir, brainDir, maxTraces: 3 });
    assert.equal(third.changed, true);
    assert.equal(third.payload.profile.totalTraces, 4);
    assert.equal(third.payload.profile.recentTraces.length, 3, 'recentTraces must rotate at maxTraces');
    assert.ok(third.payload.profile.recentTopics.includes('shader') || third.payload.profile.recentTopics.includes('live2d'));

    // Disabling listening stops scanning completely.
    updateOwnerStyleConfig(dataDir, { enabled: false });
    const conv2File = writeTranscript(brainDir, 'conv-main-2', [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-21T03:00:00Z', content: '<USER_REQUEST>DISABLED_SHOULD_NOT_APPEAR</USER_REQUEST>' },
    ]);
    const disabledScan = scanBrainForOwnerStyle({ dataDir, brainDir });
    assert.equal(disabledScan.changed, false);
    assert.equal(disabledScan.skipped, true);
    assert.equal(disabledScan.reason, 'disabled');
    assert.ok(!JSON.stringify(getOwnerStylePayload(dataDir).profile).includes('DISABLED_SHOULD_NOT_APPEAR'));

    // Re-enable, dismiss notice, then clear memory: must preserve enabled & noticeDismissed and not resurrect old traces.
    updateOwnerStyleConfig(dataDir, { enabled: true, noticeDismissed: true });
    scanBrainForOwnerStyle({ dataDir, brainDir });
    const cleared = clearOwnerStyle(dataDir, { brainDir });
    assert.equal(cleared.config.enabled, true);
    assert.equal(cleared.config.noticeDismissed, true);
    assert.equal(cleared.profile.totalTraces, 0);
    assert.equal(cleared.profile.recentTraces.length, 0);
    assert.equal(cleared.profile.recentTopics.length, 0);
    assert.equal(cleared.profile.aiProfileSummary, null);

    // Rescan without new messages must stay empty (cursors fast-forwarded).
    const afterClearScan = scanBrainForOwnerStyle({ dataDir, brainDir });
    assert.equal(afterClearScan.changed, false);
    assert.equal(afterClearScan.payload.profile.totalTraces, 0);

    // Appending a brand new message after clear IS picked up.
    writeFileSync(
      conv2File,
      readFileSync(conv2File, 'utf8') + JSON.stringify({ step_index: 1, type: 'USER_INPUT', created_at: '2026-12-21T03:05:00Z', content: '<USER_REQUEST>清空后的新消息喵~</USER_REQUEST>' }) + '\n',
      'utf8',
    );
    const postClearNew = scanBrainForOwnerStyle({ dataDir, brainDir });
    assert.equal(postClearNew.changed, true);
    assert.equal(postClearNew.payload.profile.totalTraces, 1);
    assert.ok(postClearNew.payload.profile.recentTraces[0].text.includes('清空后的新消息'));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('runAiDistill enforces confirmation, enable switch, API key, daily cap, and succeeds against mock Gemini endpoint', async () => {
  const dataDir = makeTempDir('gcp-os-ai-data-');
  const brainDir = makeTempDir('gcp-os-ai-brain-');
  let receivedHeaders = null;
  let receivedBody = null;
  const mockServer = createServer((req, res) => {
    receivedHeaders = req.headers;
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      receivedBody = body;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                tone: '直爽幽默',
                catchphrases: ['哈哈', '确实'],
                sentenceStyle: '偏短句，偶尔用波浪号',
                topicNotes: '关注桌面宠物与动画细节',
              }),
            }],
          },
        }],
        usageMetadata: { totalTokenCount: 1420 },
      }));
    });
  });

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockPort = mockServer.address().port;
  const mockUrl = `http://127.0.0.1:${mockPort}/v1beta/models/gemini-2.5-flash:generateContent`;

  try {
    writeTranscript(brainDir, 'conv-ai-1', [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-21T04:00:00Z', content: '<USER_REQUEST>哈哈，动画确实丝滑了不少~</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-21T04:00:05Z', content: 'NEVER_SEND_ASSISTANT_REPLY' },
    ]);
    updateOwnerStyleConfig(dataDir, { enabled: true, noticeDismissed: true });
    scanBrainForOwnerStyle({ dataDir, brainDir });

    // 1) Refuses without explicit confirmTokenCost: true
    const noConfirm = await runAiDistill({ dataDir, confirmTokenCost: false });
    assert.equal(noConfirm.ok, false);
    assert.equal(noConfirm.error, 'confirmation_required');

    // 2) Refuses when top-level personalized memory is disabled
    updateOwnerStyleConfig(dataDir, { enabled: false });
    const osDisabled = await runAiDistill({ dataDir, confirmTokenCost: true });
    assert.equal(osDisabled.ok, false);
    assert.equal(osDisabled.error, 'owner_style_disabled');

    // 3) Refuses when aiDistillEnabled is false
    updateOwnerStyleConfig(dataDir, { enabled: true, aiDistillEnabled: false });
    const disabled = await runAiDistill({ dataDir, confirmTokenCost: true });
    assert.equal(disabled.ok, false);
    assert.equal(disabled.error, 'ai_distill_disabled');

    // 3) Refuses when API key is missing
    updateOwnerStyleConfig(dataDir, { aiDistillEnabled: true, aiDailyCap: 1 });
    const noKey = await runAiDistill({ dataDir, confirmTokenCost: true });
    assert.equal(noKey.ok, false);
    assert.equal(noKey.error, 'missing_api_key');
    assert.equal(noKey.estimatedTokens, 1800);

    // 4) Refuses disallowed endpoint
    updateOwnerStyleConfig(dataDir, { aiApiKey: 'test-key-xyz' });
    const badEp = await runAiDistill({ dataDir, confirmTokenCost: true, endpoint: 'http://evil.example.com/hook' });
    assert.equal(badEp.ok, false);
    assert.equal(badEp.error, 'invalid_endpoint');

    // 5) Succeeds with mock endpoint (explicitly opting into loopback for test mock), records tokens & increments daily count
    const okRes = await runAiDistill({ dataDir, confirmTokenCost: true, endpoint: mockUrl, allowLoopback: true });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.tokensUsed, 1420);
    assert.equal(okRes.tokenMode, 'ai_manual');
    assert.equal(okRes.config.aiDailyCount, 1);
    assert.equal(okRes.profile.lastAiTokensUsed, 1420);
    assert.equal(okRes.profile.aiProfileSummary.tone, '直爽幽默');
    assert.deepEqual(okRes.profile.aiProfileSummary.catchphrases, ['哈哈', '确实']);
    assert.equal(receivedHeaders['x-goog-api-key'], 'test-key-xyz');
    assert.ok(!receivedBody.includes('NEVER_SEND_ASSISTANT_REPLY'));
    assert.ok(receivedBody.includes('动画确实丝滑了不少'));

    // 6) Refuses once daily cap is hit
    const capRes = await runAiDistill({ dataDir, confirmTokenCost: true, endpoint: mockUrl, allowLoopback: true });
    assert.equal(capRes.ok, false);
    assert.equal(capRes.error, 'daily_cap_exceeded');

    // 7) Secret is stored separately and never leaks in owner-style.json
    assert.equal(existsSync(join(dataDir, OWNER_STYLE_SECRET_FILENAME)), true);
    assert.ok(!readFileSync(join(dataDir, OWNER_STYLE_FILENAME), 'utf8').includes('test-key-xyz'));

    // 8) Persona markdown keeps manual lines & adds [AI] lines
    const mdPath = resolvePersonaMdPath(dataDir);
    const mdParsed = parsePersonaMarkdown(readFileSync(mdPath, 'utf8'));
    assert.ok(mdParsed.personaRulesText.includes('禁止') || mdParsed.personaRulesText.length > 0);
    // Inject manual line then clearOwnerStyle: must drop [AI] lines but keep manual line.
    const manualMd = readFileSync(mdPath, 'utf8').replace('### headpat\n', '### headpat\n- 用户手写摸头台词喵\n- 自动生成摸头 [AI]\n');
    writeFileSync(mdPath, manualMd, 'utf8');
    const clearedMdRes = clearOwnerStyle(dataDir, { brainDir });
    assert.ok(clearedMdRes.profile.customLines.headpat.includes('用户手写摸头台词喵'));
    assert.equal(clearedMdRes.profile.customLines.headpat.some((x) => x.includes('自动生成摸头')), false);

    // 9) Daily count resets on next day & auto-distill respects minNewTraces + cooldown
    const tomorrowMs = Date.now() + 86_400_000 * 2;
    const rolled = getOwnerStylePayload(dataDir, tomorrowMs);
    assert.equal(rolled.config.aiDailyCount, 0);
    const skipAuto = await maybeAutoDistillOwnerStyle({ dataDir, minNewTraces: 15, fetchFn: () => { throw new Error('should_not_fetch'); }, nowMs: tomorrowMs });
    assert.equal(skipAuto.triggered, false);
  } finally {
    await new Promise((r) => mockServer.close(r));
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('sidecar HTTP /api/owner-style* endpoints enforce auth, hide secrets, broadcast SSE, and respect distill guards', async () => {
  const token = 'os-test-token';
  const dataDir = makeTempDir('gcp-os-srv-data-');
  const brainDir = makeTempDir('gcp-os-srv-brain-');
  writeTranscript(brainDir, 'conv-srv-1', [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-21T05:00:00Z', content: '<USER_REQUEST>喵，帮我调一下悬浮窗大小~</USER_REQUEST>' },
  ]);

  const mockServer = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ tone: '温柔简短', catchphrases: ['喵'], sentenceStyle: '短句带波浪号', topicNotes: '悬浮窗调优' }) }] } }],
        usageMetadata: { totalTokenCount: 1100 },
      }));
    });
  });
  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${mockServer.address().port}/mock`;

  const prevAllowLoopback = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
  process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT = '1';
  const srv = await startSidecarServer({ port: 0, token, dataDir, brainDir, enableOwnerStyleWatcher: true });
  const abortCtrl = new AbortController();
  const headers = { 'Content-Type': 'application/json', 'X-Sidecar-Token': token };

  try {
    const base = `http://127.0.0.1:${srv.port}`;

    // Auth required
    assert.equal((await fetch(`${base}/api/owner-style`)).status, 401);

    // Initial GET reflects opt-in default OFF and zero automatic scan while OFF
    const initRes = await fetch(`${base}/api/owner-style`, { headers });
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.ok, true);
    assert.equal(initJson.config.enabled, false);
    assert.equal(initJson.noticeRequired, false);
    assert.equal(initJson.estimatedTokensPerRun, 1800);
    assert.equal(initJson.profile.totalTraces, 0);
    assert.equal(initJson.config.hasApiKey, false);

    // Subscribe SSE
    const sseRes = await fetch(`${base}/api/events`, { headers: { 'X-Sidecar-Token': token }, signal: abortCtrl.signal });
    const reader = sseRes.body.getReader();
    const initChunk = new TextDecoder().decode((await reader.read()).value);
    assert.ok(initChunk.includes('ownerStyle'));

    // Reject invalid endpoint
    const badEpRes = await fetch(`${base}/api/owner-style/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ aiEndpoint: 'ftp://bad.example.com' }),
    });
    assert.equal(badEpRes.status, 400);

    // Enable personalized memory: creates catgirl-persona.md and scans brain
    const enableRes = await fetch(`${base}/api/owner-style/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true, noticeDismissed: true }),
    });
    assert.equal(enableRes.status, 200);
    const enableJson = await enableRes.json();
    assert.equal(enableJson.config.enabled, true);
    assert.equal(enableJson.personaExists, true);
    assert.ok(enableJson.profile.totalTraces >= 1);

    const personaGet = await fetch(`${base}/api/owner-style/persona`, { headers });
    assert.equal(personaGet.status, 200);
    const personaJson = await personaGet.json();
    assert.equal(personaJson.ok, true);
    assert.ok(personaJson.path.endsWith(PERSONA_MD_FILENAME));

    // Update config with API key + mock endpoint (key must never be echoed back!)
    const cfgRes = await fetch(`${base}/api/owner-style/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        noticeDismissed: true,
        aiDistillEnabled: true,
        aiDailyCap: 1,
        aiModel: 'gemini-2.5-flash',
        aiApiKey: 'secret-api-key-never-echo',
        aiEndpoint: mockUrl,
      }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgText = await cfgRes.text();
    assert.ok(!cfgText.includes('secret-api-key-never-echo'), 'API key must never be echoed');
    const cfgJson = JSON.parse(cfgText);
    assert.equal(cfgJson.noticeRequired, false);
    assert.equal(cfgJson.config.hasApiKey, true);
    assert.equal(cfgJson.config.hasCustomEndpoint, true);
    assert.equal(cfgJson.tokenMode, 'ai_manual');

    const sseCfgChunk = new TextDecoder().decode((await reader.read()).value);
    assert.ok(sseCfgChunk.includes('event: owner-style'));

    // Distill without confirmation -> 400
    const unconfirmed = await fetch(`${base}/api/owner-style/distill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmTokenCost: false }),
    });
    assert.equal(unconfirmed.status, 400);
    assert.equal((await unconfirmed.json()).error, 'confirmation_required');

    // Distill with confirmation -> 200
    const okDistill = await fetch(`${base}/api/owner-style/distill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmTokenCost: true }),
    });
    assert.equal(okDistill.status, 200);
    const okDistillJson = await okDistill.json();
    assert.equal(okDistillJson.ok, true);
    assert.equal(okDistillJson.tokensUsed, 1100);
    assert.equal(okDistillJson.profile.aiProfileSummary.tone, '温柔简短');

    // Distill over daily cap -> 429
    const capHit = await fetch(`${base}/api/owner-style/distill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ confirmTokenCost: true }),
    });
    assert.equal(capHit.status, 429);
    assert.equal((await capHit.json()).error, 'daily_cap_exceeded');

    // Clear preserves enabled & noticeDismissed
    const clearRes = await fetch(`${base}/api/owner-style/clear`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(clearRes.status, 200);
    const clearJson = await clearRes.json();
    assert.equal(clearJson.config.enabled, true);
    assert.equal(clearJson.config.noticeDismissed, true);
    assert.equal(clearJson.profile.totalTraces, 0);
    assert.equal(clearJson.profile.aiProfileSummary, null);

    // GET after config still never leaks API key
    const getAfter = await fetch(`${base}/api/owner-style`, { headers });
    const getAfterText = await getAfter.text();
    assert.ok(!getAfterText.includes('secret-api-key-never-echo'));
  } finally {
    abortCtrl.abort();
    await srv.close();
    if (prevAllowLoopback === undefined) delete process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
    else process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT = prevAllowLoopback;
    await new Promise((r) => mockServer.close(r));
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('maybeAutoDistillOwnerStyle stays silent unless autoDistillEnabled is explicitly enabled, then caps snippets at 40', async () => {
  const dataDir = makeTempDir('gcp-os-auto-data-');
  const brainDir = makeTempDir('gcp-os-auto-brain-');
  try {
    const entries = Array.from({ length: 42 }, (_, idx) => ({
      step_index: idx,
      type: 'USER_INPUT',
      created_at: new Date(Date.parse('2026-12-21T06:00:00Z') + idx * 1000).toISOString(),
      content: `<USER_REQUEST>第${idx + 1}条测试风格消息~</USER_REQUEST>`,
    }));
    writeTranscript(brainDir, 'conv-auto-1', entries);

    updateOwnerStyleConfig(dataDir, {
      enabled: true,
      noticeDismissed: true,
      aiDistillEnabled: true,
      aiApiKey: 'test-auto-key',
      aiDailyCap: 5,
    });
    const scanRes = scanBrainForOwnerStyle({ dataDir, brainDir });
    assert.equal(scanRes.payload.profile.totalTraces, 42);
    assert.equal(scanRes.payload.config.autoDistillEnabled, false);

    // 1) Even with 42 traces and API key, auto-distill MUST NOT fire while autoDistillEnabled is false.
    let fetchCalls = 0;
    const blocked = await maybeAutoDistillOwnerStyle({
      dataDir,
      minNewTraces: 15,
      cooldownMs: 0,
      fetchFn: async () => {
        fetchCalls += 1;
        throw new Error('must_not_call_fetch_when_auto_disabled');
      },
    });
    assert.equal(blocked.triggered, false);
    assert.equal(blocked.reason, 'auto_disabled');
    assert.equal(fetchCalls, 0);

    // 2) Only after explicit autoDistillEnabled: true does it trigger, sending at most 40 snippets.
    updateOwnerStyleConfig(dataDir, { autoDistillEnabled: true });
    let capturedPrompt = '';
    const triggered = await maybeAutoDistillOwnerStyle({
      dataDir,
      minNewTraces: 15,
      cooldownMs: 0,
      fetchFn: async (_url, init) => {
        fetchCalls += 1;
        const body = JSON.parse(init.body);
        capturedPrompt = body.contents[0].parts[0].text;
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: JSON.stringify({ tone: '简洁', catchphrases: [], sentenceStyle: '短句', topicNotes: '测试' }) }] } }],
            usageMetadata: { totalTokenCount: 900 },
          }),
        };
      },
    });
    assert.equal(triggered.triggered, true);
    assert.equal(fetchCalls, 1);
    const snippetLine = capturedPrompt.split('\n').find((line) => line.startsWith('Snippets: ')) || '';
    const sentSnippets = JSON.parse(snippetLine.slice('Snippets: '.length));
    assert.equal(sentSnippets.length, 40);
    assert.ok(sentSnippets[0].includes('第3条'));
    assert.ok(sentSnippets[39].includes('第42条'));

    // 3) Turning aiDistillEnabled off also clears autoDistillEnabled.
    const turnedOff = updateOwnerStyleConfig(dataDir, { aiDistillEnabled: false });
    assert.equal(turnedOff.config.autoDistillEnabled, false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('ownerStyle supports OpenAI & local Ollama endpoints without API key on loopback and enforces key on remote HTTPS', async () => {
  const dataDir = makeTempDir('gcp-os-ollama-data-');
  const brainDir = makeTempDir('gcp-os-ollama-brain-');
  try {
    assert.equal(isLoopbackEndpointUrl('http://127.0.0.1:11434/v1/chat/completions'), true);
    assert.equal(isLoopbackEndpointUrl('http://localhost:11434/api/chat'), true);
    assert.equal(isLoopbackEndpointUrl('https://api.openai.com/v1/chat/completions'), false);

    assert.equal(resolveAiProtocol('http://127.0.0.1:11434/v1/chat/completions', 'auto'), 'openai');
    assert.equal(resolveAiProtocol('http://localhost:11434/api/chat', 'auto'), 'openai');
    assert.equal(resolveAiProtocol('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', 'auto'), 'gemini');
    assert.equal(resolveAiProtocol('https://custom.local/proxy', 'openai'), 'openai');

    writeTranscript(brainDir, 'conv-local-1', [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-21T07:00:00Z', content: '<USER_REQUEST>用本地 Ollama 帮我整理一下台词风格~</USER_REQUEST>' },
    ]);

    // Configure local Ollama OpenAI-compatible endpoint with NO API key and colon model name (S1 opt-in allowLoopback)
    const cfg = updateOwnerStyleConfig(dataDir, {
      enabled: true,
      noticeDismissed: true,
      aiDistillEnabled: true,
      aiProtocol: 'auto',
      aiModel: 'qwen2.5:7b',
      aiEndpoint: 'http://127.0.0.1:11434/v1/chat/completions',
      aiApiKey: '',
    }, Date.now(), { allowLoopback: true });
    assert.equal(cfg.config.aiModel, 'qwen2.5:7b');
    assert.equal(cfg.config.aiProtocol, 'auto');
    scanBrainForOwnerStyle({ dataDir, brainDir });

    let capturedReq = null;
    const openAiRes = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      allowLoopback: true,
      fetchFn: async (url, init) => {
        capturedReq = { url, headers: init.headers, body: JSON.parse(init.body) };
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    tone: '本地轻量俏皮',
                    catchphrases: ['喵呜'],
                    sentenceStyle: '短句直给',
                    topicNotes: '本地模型协作',
                    customLines: { headpat: ['本地大脑运转中喵~'] },
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 420, completion_tokens: 180, total_tokens: 600 },
          }),
        };
      },
    });
    assert.equal(openAiRes.ok, true);
    assert.equal(openAiRes.tokensUsed, 600);
    assert.equal(openAiRes.profile.aiProfileSummary.tone, '本地轻量俏皮');
    assert.equal(capturedReq.body.model, 'qwen2.5:7b');
    assert.equal(capturedReq.body.messages[0].role, 'user');
    assert.equal(capturedReq.headers.Authorization, undefined, 'loopback request without key should not emit empty Authorization header');

    // Native Ollama /api/chat format also works and parses prompt_eval_count + eval_count
    const ollamaRes = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      endpoint: 'http://localhost:11434/api/chat',
      allowLoopback: true,
      fetchFn: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.format, 'json');
        assert.equal(body.stream, false);
        return {
          ok: true,
          json: async () => ({
            message: { content: JSON.stringify({ tone: 'Ollama原生', catchphrases: [], sentenceStyle: '清爽', topicNotes: '本地' }) },
            prompt_eval_count: 300,
            eval_count: 150,
          }),
        };
      },
    });
    assert.equal(ollamaRes.ok, true);
    assert.equal(ollamaRes.tokensUsed, 450);

    // Remote HTTPS endpoint without API key must still be rejected
    const remoteNoKey = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      endpoint: 'https://api.openai.com/v1/chat/completions',
      apiKey: '',
      fetchFn: async () => { throw new Error('must_not_fetch_remote_without_key'); },
    });
    assert.equal(remoteNoKey.ok, false);
    assert.equal(remoteNoKey.error, 'missing_api_key');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: atomicFs lock token guard & stale .tmp sweep', () => {
  const dir = makeTempDir('gcp-w15-afs-');
  try {
    const target = join(dir, 'state.json');
    writeJsonAtomicSync(target, { ok: true });

    const staleTmp = `${target}.9999.1000.abcd12.tmp`;
    const freshTmp = `${target}.9999.${Date.now()}.wxyz99.tmp`;
    writeFileSync(staleTmp, 'stale', 'utf8');
    writeFileSync(freshTmp, 'fresh', 'utf8');
    const oldTime = new Date(Date.now() - 2 * 3600_000);
    utimesSync(staleTmp, oldTime, oldTime);

    assert.equal(cleanupStaleTempFiles(dir), 1);
    assert.equal(existsSync(staleTmp), false);
    assert.equal(existsSync(freshTmp), true);
    assert.equal(existsSync(target), true);

    const lockPath = `${target}.lock`;
    withFileLockSync(target, () => {
      // Simulate another worker reclaiming the lock after staleMs elapsed.
      writeFileSync(lockPath, '88888:123456:newholder', 'utf8');
    });
    assert.equal(existsSync(lockPath), true, 'expired holder must not delete new holder lock');
    assert.equal(readFileSync(lockPath, 'utf8'), '88888:123456:newholder');
    rmSync(lockPath, { force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: ownerStyle URL userinfo/selfPort/redirect/500-cap, PII redaction, notice gate, and full purge', async () => {
  const dataDir = makeTempDir('gcp-w15-os-');
  const brainDir = makeTempDir('gcp-w15-os-brain-');
  const redirectSrv = createServer((req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:1/forbidden' });
    res.end();
  });
  await new Promise((r) => redirectSrv.listen(0, '127.0.0.1', r));
  const redirectUrl = `http://127.0.0.1:${redirectSrv.address().port}/v1/chat/completions`;

  try {
    // URL userinfo spoofing & selfPort blocking (S1: loopback denied by default unless allowLoopback: true)
    assert.equal(isLoopbackEndpointUrl('http://127.0.0.1:47121@evil.example/v1'), false);
    assert.equal(isAllowedEndpointUrl('http://127.0.0.1:47121@evil.example/v1', { allowLoopback: true }), false);
    assert.equal(isAllowedEndpointUrl('http://127.0.0.1:47121/v1', { blockedPorts: [47121], allowLoopback: true }), false);
    assert.equal(isAllowedEndpointUrl('http://127.0.0.1:11434/v1', { blockedPorts: [47121] }), false);
    assert.equal(isAllowedEndpointUrl('http://127.0.0.1:11434/v1', { blockedPorts: [47121], allowLoopback: true }), true);

    // Expanded PII & secret redaction
    const redacted = redactSecrets(
      '联系 alice@example.com 手机 13812345678 身份证 11010119900101123X 密码是 supersecret99 IP 10.20.30.40',
    );
    for (const leaked of ['alice@example.com', '13812345678', '11010119900101123X', 'supersecret99', '10.20.30.40']) {
      assert.equal(redacted.includes(leaked), false, `expected redaction of ${leaked}, got: ${redacted}`);
    }

    // noticeDismissed: false blocks runAiDistill
    updateOwnerStyleConfig(dataDir, {
      enabled: true,
      noticeDismissed: false,
      aiDistillEnabled: true,
      aiApiKey: 'k-test',
      aiDailyCap: 1,
    });
    const noNotice = await runAiDistill({ dataDir, confirmTokenCost: true, endpoint: 'https://api.openai.com/v1' });
    assert.equal(noNotice.ok, false);
    assert.equal(noNotice.error, 'notice_required');

    // selfPort rejection inside runAiDistill
    updateOwnerStyleConfig(dataDir, { noticeDismissed: true });
    const selfPortRes = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      endpoint: 'http://127.0.0.1:49999/v1',
      selfPort: 49999,
      allowLoopback: true,
    });
    assert.equal(selfPortRes.ok, false);
    assert.equal(selfPortRes.error, 'invalid_endpoint');

    // Real HTTP 302 redirect is rejected via redirect: 'error'
    let sawRedirectOpt = '';
    const redirRes = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      endpoint: redirectUrl,
      allowLoopback: true,
      fetchFn: (url, init) => {
        sawRedirectOpt = init.redirect;
        return fetch(url, init);
      },
    });
    assert.equal(sawRedirectOpt, 'error');
    assert.equal(redirRes.ok, false);
    assert.equal(redirRes.error, 'ai_request_failed');

    // Failed outbound call already reserved aiDailyCount -> next call blocked by cap
    const capAfterFail = await runAiDistill({
      dataDir,
      confirmTokenCost: true,
      endpoint: 'https://api.openai.com/v1',
      fetchFn: async () => ({ ok: false, status: 500 }),
    });
    assert.equal(capAfterFail.ok, false);
    assert.equal(capAfterFail.error, 'daily_cap_exceeded');

    // Also test HTTP 500 reservation returning 429 on next /api/owner-style/distill call
    const srvDataDir = makeTempDir('gcp-w15-os-srv-');
    const mock500 = createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end('{"error":"boom"}');
    });
    await new Promise((r) => mock500.listen(0, '127.0.0.1', r));
    const mock500Url = `http://127.0.0.1:${mock500.address().port}/v1/chat/completions`;
    const prevAllowEnv = process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
    process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT = '1';
    const srv = await startSidecarServer({ port: 0, token: 'w15-cap-tok', dataDir: srvDataDir });
    try {
      const hdrs = { 'Content-Type': 'application/json', 'X-Sidecar-Token': 'w15-cap-tok' };
      const base = `http://127.0.0.1:${srv.port}`;
      await fetch(`${base}/api/owner-style/config`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({
          enabled: true,
          noticeDismissed: true,
          aiDistillEnabled: true,
          aiDailyCap: 1,
          aiEndpoint: mock500Url,
        }),
      });
      const r1 = await fetch(`${base}/api/owner-style/distill`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ confirmTokenCost: true }),
      });
      assert.equal(r1.status, 502);
      const r2 = await fetch(`${base}/api/owner-style/distill`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ confirmTokenCost: true }),
      });
      assert.equal(r2.status, 429);

      // Server rejects pointing aiEndpoint to its own boundPort
      const selfCfg = await fetch(`${base}/api/owner-style/config`, {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ aiEndpoint: `http://127.0.0.1:${srv.port}/api/state` }),
      });
      assert.equal(selfCfg.status, 400);
    } finally {
      await srv.close();
      if (prevAllowEnv === undefined) delete process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT;
      else process.env.GCP_ALLOW_LOOPBACK_TEST_ENDPOINT = prevAllowEnv;
      await new Promise((r) => mock500.close(r));
      rmSync(srvDataDir, { recursive: true, force: true });
    }

    // Thorough purge clears secret, cursors, and manual persona file
    writeTranscript(brainDir, 'conv-purge-1', [
      { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-21T08:00:00Z', content: '<USER_REQUEST>保留或清除测试喵</USER_REQUEST>' },
    ]);
    scanBrainForOwnerStyle({ dataDir, brainDir });
    assert.equal(existsSync(join(dataDir, OWNER_STYLE_SECRET_FILENAME)), true);
    assert.equal(existsSync(join(dataDir, OWNER_STYLE_CURSOR_FILENAME)), true);
    assert.equal(existsSync(resolvePersonaMdPath(dataDir)), true);
    const purged = clearOwnerStyle(dataDir, {
      brainDir,
      clearSecret: true,
      clearCursors: true,
      clearPersonaManual: true,
      resetEnabled: true,
      resetNotice: true,
    });
    assert.equal(purged.config.enabled, false);
    assert.equal(purged.config.noticeDismissed, false);
    assert.equal(purged.config.hasApiKey, false);
    assert.equal(existsSync(join(dataDir, OWNER_STYLE_SECRET_FILENAME)), false);
    assert.equal(existsSync(join(dataDir, OWNER_STYLE_CURSOR_FILENAME)), false);
    assert.equal(existsSync(resolvePersonaMdPath(dataDir)), false);
  } finally {
    await new Promise((r) => redirectSrv.close(r));
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(brainDir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: typingStats dateKey roll, Infinity guard, key allowlist, corrupt backup, and 30-day history', () => {
  const dir = makeTempDir('gcp-w15-ts-');
  try {
    const startMs = Date.parse('2026-11-01T12:00:00Z');
    // Populate 35 distinct days to verify 30-day cap and dateKey pass-through (independent of Date.now()).
    for (let i = 0; i < 35; i += 1) {
      const dayMs = startMs + i * 86_400_000;
      updateTypingStatsAtomic(
        dir,
        (cur, dk) =>
          mergeTypingDelta(
            cur,
            {
              chars: { a: 1 },
              keys: { KeyA: 1, 'EVIL_ARBITRARY_KEY': 5 },
              keyCount: i === 0 ? Infinity : 2,
            },
            dk,
          ),
        dayMs,
      );
    }

    const lastDayMs = startMs + 34 * 86_400_000;
    const loaded = loadTypingStats(dir, lastDayMs);
    assert.equal(loaded.todayDate, getLocalDateKey(lastDayMs));
    assert.equal(loaded.todayChars, 1);
    assert.equal(loaded.todayKeystrokes, 2);
    assert.equal(loaded.totalKeystrokes, 34 * 2, 'Infinity keyCount on day 0 must be sanitized to 0, never null');
    assert.equal('EVIL_ARBITRARY_KEY' in loaded.keyCounts, false);
    assert.equal(loaded.keyCounts.KeyA, 35);
    assert.equal(loaded.dailyHistory.length, MAX_DAILY_HISTORY_DAYS);

    // Corrupt file must be backed up to .corrupt.bak
    const statsPath = join(dir, 'typing-stats.json');
    writeFileSync(statsPath, '{corrupted-json', 'utf8');
    const recovered = loadTypingStats(dir, lastDayMs);
    assert.equal(recovered.totalChars, 0);
    assert.equal(existsSync(`${statsPath}.corrupt.bak`), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: exit=0 TypeError log does not false-flag failure & cross-conversation auto-resolve is scoped', () => {
  const dir = makeTempDir('gcp-w15-tel-');
  try {
    const txZero = join(dir, 'tx-zero.jsonl');
    writeFileSync(
      txZero,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Run unit tests</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }] }),
        JSON.stringify({ step_index: 2, type: 'SYSTEM_MESSAGE', content: 'Command exited with code 0\nExpected TypeError and ENOENT test cases passed' }),
      ].join('\n') + '\n',
      'utf8',
    );
    assert.equal(extractIncompleteTasksFromTurn(txZero, { conversationId: 'conv-a' }, '').length, 0);

    const dataDir = join(dir, 'data');
    const txFailA = join(dir, 'tx-fail-a.jsonl');
    writeFileSync(
      txFailA,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Fix alpha button layout</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: '- 阻塞: alpha button layout 样式冲突需要排查' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const itemsA = extractIncompleteTasksFromTurn(txFailA, { conversationId: 'conv-a' }, '');
    assert.ok(itemsA.length >= 1);
    mkdirSync(dataDir, { recursive: true });
    writeJsonAtomicSync(join(dataDir, 'incomplete-tasks.json'), { items: itemsA, updatedAtMs: Date.now() });

    const txPassB = join(dir, 'tx-pass-b.jsonl');
    writeFileSync(
      txPassB,
      [
        JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Other task</USER_REQUEST>' }),
        JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: '已完成 alpha button layout 检查并通过' }),
      ].join('\n') + '\n',
      'utf8',
    );
    const resB = autoResolveIncompleteTasks(dataDir, txPassB, {}, '', 'conv-b');
    assert.equal(resB.items.length, itemsA.length, 'conv-b must not auto-resolve conv-a incomplete task');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: server UTF-8 chunk boundary, 413 oversize, CORS restriction, and open-md auth guard', async () => {
  const dataDir = makeTempDir('gcp-w15-srv-data-');
  const mediaDir = makeTempDir('gcp-w15-srv-media-');
  writeFileSync(join(mediaDir, 'panel.html'), '<html><body>ok</body></html>', 'utf8');
  const token = 'w15-srv-token';
  const srv = await startSidecarServer({ port: 0, token, dataDir, mediaDir });
  try {
    const base = `http://127.0.0.1:${srv.port}`;

    // Split 3-byte UTF-8 Chinese character across two TCP chunks
    const bodyBuf = Buffer.from(JSON.stringify({ taskTitle: '猫娘分块测试', inputTokens: 12, outputTokens: 8 }), 'utf8');
    const splitIdx = bodyBuf.indexOf(Buffer.from('猫', 'utf8')) + 1;
    const chunkedRes = await new Promise((resolveDone, rejectDone) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: srv.port,
          path: '/api/task/complete',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sidecar-Token': token,
            'Content-Length': bodyBuf.length,
          },
        },
        (res) => {
          const out = [];
          res.on('data', (c) => out.push(c));
          res.on('end', () => resolveDone({ status: res.statusCode, text: Buffer.concat(out).toString('utf8') }));
        },
      );
      req.on('error', rejectDone);
      req.write(bodyBuf.subarray(0, splitIdx));
      setTimeout(() => {
        req.write(bodyBuf.subarray(splitIdx));
        req.end();
      }, 10);
    });
    assert.equal(chunkedRes.status, 200);
    assert.equal(JSON.parse(chunkedRes.text).event.taskTitle, '猫娘分块测试');

    // Oversized body (>16KB) returns 413
    const oversizeRes = await fetch(`${base}/api/task/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ taskTitle: 'a'.repeat(20_000) }),
    });
    assert.equal(oversizeRes.status, 413);

    // Unrelated localhost Origin gets no CORS ACAO header
    const badOriginMedia = await fetch(`${base}/media/panel.html`, {
      headers: { Origin: 'http://localhost:54321' },
    });
    assert.equal(badOriginMedia.headers.get('access-control-allow-origin'), null);
    const badOriginApi = await fetch(`${base}/api/state`, {
      headers: { Origin: 'http://127.0.0.1:54322', 'X-Sidecar-Token': token },
    });
    assert.equal(badOriginApi.headers.get('access-control-allow-origin'), null);

    // open-md enforces auth (note: route ignores body.path and always resolves catgirl-persona.md inside dataDir)
    assert.equal((await fetch(`${base}/api/owner-style/open-md`, { method: 'POST' })).status, 401);
  } finally {
    await srv.close();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(mediaDir, { recursive: true, force: true });
  }
});

test('Wave 1.5 regressions: quotaWatcher skips disk rewrite when unchanged and marks offline resets as estimated', () => {
  const dir = makeTempDir('gcp-w15-qw-');
  try {
    const samplesPath = join(dir, 'quota-samples.json');
    const statePath = join(dir, 'quota-watcher-state.json');
    const now = Date.parse('2026-12-25T10:00:00Z');
    writeFileSync(
      samplesPath,
      JSON.stringify([
        {
          id: 'acct::gemini-5h',
          resetTimeMs: now + 3_600_000,
          lastAt: now - 1_000,
          checkpoints: [{ fraction: 0.5, atMs: now - 1_000 }],
        },
      ]),
      'utf8',
    );
    const first = pollQuotaStateShared({ samplesPath, statePath, nowMs: now });
    assert.equal(first.changed, true);
    const oldMtime = new Date(now - 60_000);
    utimesSync(statePath, oldMtime, oldMtime);
    const mtimeBefore = statSync(statePath).mtimeMs;

    const second = pollQuotaStateShared({ samplesPath, statePath, nowMs: now + 30_000 });
    assert.equal(second.changed, false);
    assert.equal(statSync(statePath).mtimeMs, mtimeBefore, 'unchanged poll must not rewrite state file');

    const prevState = {
      pools: {
        gemini: {
          '5h': { fraction: 0.2, resetTimeMs: now - 1_000, lastAt: now - 60_000 },
          weekly: { fraction: 0.8, resetTimeMs: now + 86_400_000, lastAt: now - 60_000 },
        },
        claude: { '5h': null, weekly: null },
      },
      emittedKeys: [],
    };
    const zhEst = evaluateQuotaTransitions(prevState, { gemini: { '5h': null, weekly: null }, claude: { '5h': null, weekly: null } }, now, { locale: 'zh' });
    assert.equal(zhEst.alerts.length, 1);
    assert.equal(zhEst.alerts[0].estimated, true);
    assert.ok(zhEst.alerts[0].title.includes('预计已重置（待确认）'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
