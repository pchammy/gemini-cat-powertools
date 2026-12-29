import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { PRICING_PRESETS, calculateCostUsd, startSidecarServer } from '../sidecar/server.mjs';
import {
  DEFAULT_ALLOWED_FOREGROUND_PROCESSES,
  EXTENDED_KEYS,
  MONITORED_KEYS,
  createKeyMonitor,
  decodeBitmaskToCodes,
  decodeExtendedBitmaskToCodes,
} from '../sidecar/keyMonitor.mjs';
import {
  OWNER_MACHINE_HASH,
  OWNER_MACHINE_SALT,
  computeOwnerFingerprint,
  isOwnerMachine,
  readWindowsMachineGuid,
} from '../sidecar/ownerMachine.mjs';
import { hostname as osHostname, userInfo as osUserInfo } from 'node:os';
import {
  extractBalancedJsonObject,
  withFileLockSync,
  writeFileAtomicSync,
  writeJsonAtomicSync,
} from '../sidecar/atomicFs.mjs';
import {
  buildOverlayBootstrapSource,
  isErrorTaskEvent,
  isHubTarget,
  loadOverlayAssets,
  normalizeSkinId,
  parseRigManifestSource,
  pickLatestMeaningfulEvent,
  sanitizeOverlayStatePatch,
  summarizeTodayTasks,
  syncLifetimeTokens,
} from '../sidecar/nativeOverlayHost.mjs';
import {
  DEFAULT_PRICING_PRESET,
  appendTaskEvent,
  autoResolveIncompleteTasks,
  clearIncompleteTasks,
  consumeTurnStart,
  extractIncompleteTasksFromTurn,
  filterIncompleteTasksForConversation,
  deriveAgentState,
  formatDurationMs,
  formatUsd,
  inspectActiveWorkflowState,
  matchPricingForModel,
  parseLatestTurnFromTranscript,
  peekTurnStart,
  readIncompleteTasks,
  readTaskEvents,
  recordTurnStart,
  resolveIncompleteTask,
  shouldEmitTaskCompletion,
  upsertIncompleteTasks,
} from '../sidecar/telemetry.mjs';
import {
  DEFAULT_POLL_INTERVAL_MS,
  acquireDaemonLock,
  detectLocale,
  evaluateQuotaTransitions,
  getQuotaSourceStatus,
  parseQuotaPools,
  pollQuotaStateShared,
  resolveLogoPath,
  startQuotaWatcherDaemon,
} from '../sidecar/quotaWatcher.mjs';
import {
  DEFAULT_STARTUP_INTERVAL_MS,
  buildStartupVbsContent,
  installStartup,
} from '../scripts/install-startup.mjs';
import {
  createEmptyTypingStats,
  ensureTodayBucket,
  filterEnglishCharMap,
  formatStatDisplayLabel,
  getLocalDateKey,
  getTopFrequencies,
  isAllowedKeyCode,
  isEnglishLetter,
  loadTypingStats,
  mergeTypingDelta,
  pruneCountMap,
  resetTypingStats,
  saveTypingStats,
} from '../sidecar/typingStats.mjs';
import {
  computeInvocationCost,
  createPowertoolsUsageReader,
  loadPowertoolsUsageSnapshot,
  resolvePricingRate,
} from '../sidecar/powertoolsUsage.mjs';

test('stripped BongoCat-only bundle, light SVG logo, avatar PNG, and v1.0.0 overlay invariants hold', () => {
  for (const removed of [
    'media/cheatSheet.js',
    'media/tokenTracker.js',
    'src/cheatSheet.ts',
    'src/tokenTracker.ts',
    'media/app.js',
    'media/catPet.js',
    'media/keyHud.js',
    'media/taskBubble.js',
    'media/layoutAdapter.js',
    'media/styles.css',
    'media/prop-bell-bow.png',
    'media/prop-bug-beetle.png',
    'media/prop-desk-mouse.png',
    'media/prop-milk-tea.png',
    'media/prop-sleep-cap.png',
    'media/prop-star-fish.png',
    'media/prop-star-hairpins.png',
  ]) {
    assert.equal(existsSync(join(process.cwd(), removed)), false, `${removed} should be removed`);
  }

  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.1.0');

  const avatarPath = join(process.cwd(), 'media', 'gemini-cat-avatar.png');
  assert.equal(existsSync(avatarPath), true, 'media/gemini-cat-avatar.png must exist');
  const avatarBytes = readFileSync(avatarPath);
  assert.ok(avatarBytes.length > 10000);
  assert.deepEqual([...avatarBytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const panelHtml = readFileSync(join(process.cwd(), 'media', 'panel.html'), 'utf8');
  assert.ok(!panelHtml.includes('cheat-sheet-root'));
  assert.ok(!panelHtml.includes('token-tracker-root'));
  assert.ok(!panelHtml.includes('id="cat-pet-root"'));
  assert.ok(!panelHtml.includes('id="typing-stats-card"'));
  assert.ok(!panelHtml.includes('app-header'));
  assert.ok(!panelHtml.includes('btn-test-bubble'));
  assert.equal(panelHtml.includes('<body></body>'), false, 'panel.html must render informative status body');
  assert.ok(panelHtml.includes('Gemini Cat PowerTools'));
  assert.ok(panelHtml.includes('./gemini-cat-avatar.png'));

  const deploySrc = readFileSync(join(process.cwd(), 'scripts', 'deploy-antigravity-plugin.mjs'), 'utf8');
  assert.ok(deploySrc.includes('has_web_ui: false'));
  assert.ok(!deploySrc.includes('SIDECAR_UI_ENTRYPOINT_AUX_PANE'));

  const overlaySrc = [
    'floatingOverlayOwnerQuotaUi.js',
    'floatingOverlayTodoUi.js',
    'floatingOverlayRoadmapUi.js',
    'floatingOverlayRoam.js',
    'floatingOverlayHands.js',
    'floatingOverlayProps.js',
    'floatingOverlayMenuUi.js',
    'floatingOverlay.js',
  ].map((f) => readFileSync(join(process.cwd(), 'media', f), 'utf8')).join('\n');
  assert.ok(overlaySrc.includes("OVERLAY_VERSION = '1.1.0'"));
  assert.ok(overlaySrc.includes("OVERLAY_THEME = 'light-starry'"));
  assert.ok(!overlaySrc.includes('.gcp-bwrap'));
  assert.ok(!overlaySrc.includes('.gcp-bcard'));
  assert.ok(!overlaySrc.includes('triggerChairBounce'), 'chair bounce should be removed');
  assert.ok(!overlaySrc.includes('drawCursorReachArm'), 'procedural reach arm should be removed');
  for (const sym of [
    'clearLocalPressedKeys',
    'blur',
    'leftTapHoldUntil',
    'leftOnKeyboard',
    'rightOnKeyboard',
    'triggerTailPet',
    'triggerComposerRoam',
    'extractComposerWord',
    'drawStarryChaseEyes',
    'keyGlows',
    'announceTaskComplete',
    'currentCpm',
    'drawStarlightFishFeast',
    'idleAction',
    'showKeyHeatmap',
    'applySkin',
    'detectAntigravityLocale',
    'incompleteTasks',
    'I18N',
    'AGE_ACTION_QUOTES',
    'triggerCuteFistPose',
    'installWelcomeGreetingObserver',
    'gcp-top-rail',
    'gcp-reset-btn',
    'gcp-todo-bubble',
    'gcp-todo-cat',
    'gcp-todo-title',
    'gcp-todo-detail',
    'gcp-todo-send',
    'gcp-todo-fill-all',
    'dismissedTodoFingerprints',
    'dismissTodoBubble',
    'fillComposerWithTodo',
    'fillComposerWithAllTodos',
    'stand_walk_out',
    'scalePreset',
    'scale09Migrated',
    'scale110Migrated',
    'deskMouse',
    // v1.0.0 ArtMesh / 16 Idle Actions / Lip-Sync / Drag Inertia / Telemetry
    '.gcp-gl-canvas',
    '.gcp-fx-canvas',
    'mouthViseme',
    'mouthOpenY',
    'mouthForm',
    'dragVx',
    'dragVy',
    'squashSpring',
    'rendererType',
    'compactPerch',
    'activeIdleAction',
    'happyMix',
    'blinkMix',
    'stretch_yawn',
    'ear_radar',
    'desk_doze',
    'sip_milk_tea',
    'groom_paw',
    'play_tail',
    'catch_star',
    'chin_rest',
    'look_around',
    'shift_posture',
    'count_stars',
    'peek_master',
    'wipe_keyboard',
    'warm_paws',
    'music_bob',
    'double_blink_daze',
  ]) {
    assert.ok(overlaySrc.includes(sym), `floatingOverlay.js should include ${sym}`);
  }
  assert.ok(overlaySrc.includes('onCanvasWheel'), 'wheel zoom handler must be wired');
  assert.ok(overlaySrc.includes("addEventListener('wheel'"), 'wheel zoom listener must be attached');
  assert.ok(!overlaySrc.includes('drawAcademicGlasses'));
  assert.ok(!overlaySrc.includes('.gcp-bar'));
  assert.ok(!overlaySrc.includes('.gcp-runes'));
  assert.ok(!overlaySrc.includes('recentTypedText'));
  assert.ok(!overlaySrc.includes('.fillText('), 'All text UI must render in crisp DOM elements');

  const icon128 = readFileSync(join(process.cwd(), 'assets', 'icon-128.png'));
  assert.ok(icon128.length > 1000 && icon128.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'assets/icon-128.png must be a valid PNG');
});

test('typingStats keeps English-only letters (a-z), merges key deltas, cleans legacy CJK, rolls days, prunes, ranks, and persists', () => {
  const todayMs = Date.now();
  const todayKey = getLocalDateKey(todayMs);
  const nextDayKey = getLocalDateKey(todayMs + 86_400_000 * 2);

  assert.equal(isEnglishLetter('A'), true);
  assert.equal(isEnglishLetter('z'), true);
  assert.equal(isEnglishLetter('猫'), false);
  assert.equal(isEnglishLetter('1'), false);
  assert.equal(isEnglishLetter(' '), false);
  assert.deepEqual(filterEnglishCharMap({ '猫': 4, A: 2, a: 4, e: 3, ' ': 2, '1': 1 }), { a: 6, e: 3 });

  let stats = createEmptyTypingStats(todayKey);
  stats = mergeTypingDelta(stats, {
    chars: { '猫': 4, '的': 5, 'A': 2, 'a': 4, 'e': 3, ' ': 2, '1': 1 },
    keys: { KeyA: 6, Space: 2, Enter: 5 },
    charCount: 21,
    keyCount: 13,
  }, todayKey);

  assert.deepEqual(stats.charCounts, { a: 6, e: 3 });
  assert.deepEqual(stats.todayCharCounts, { a: 6, e: 3 });
  assert.equal(stats.totalChars, 9);
  assert.equal(stats.todayChars, 9);
  assert.equal(stats.totalKeystrokes, 13);
  assert.equal(formatStatDisplayLabel('a', 'char'), 'A');
  assert.equal(formatStatDisplayLabel(' ', 'char'), '空格');
  assert.equal(formatStatDisplayLabel('Enter', 'key'), '回车 ↵');

  const topChars = getTopFrequencies(stats, { scope: 'today', category: 'chars', limit: 3 });
  assert.equal(topChars.length, 2);
  assert.deepEqual(
    { raw: topChars[0].raw, display: topChars[0].display, count: topChars[0].count },
    { raw: 'a', display: 'A', count: 6 },
  );
  assert.deepEqual(
    { raw: topChars[1].raw, display: topChars[1].display, count: topChars[1].count },
    { raw: 'e', display: 'E', count: 3 },
  );
  assert.ok(Math.abs(topChars[0].pct - 66.7) < 0.05);

  const topAll = getTopFrequencies(stats, { scope: 'all', category: 'all', limit: 5 });
  const rawsAll = topAll.map((x) => x.raw);
  assert.ok(rawsAll.includes('Enter'));
  assert.ok(!rawsAll.includes('KeyA'), 'all category must avoid double-counting letters');

  const legacyCleaned = ensureTodayBucket({
    todayDate: todayKey,
    totalChars: 25,
    todayChars: 14,
    totalKeystrokes: 30,
    todayKeystrokes: 15,
    charCounts: { '猫': 10, 'A': 2, 'a': 3, ' ': 4, '1': 6 },
    todayCharCounts: { '的': 7, 'e': 4, 'E': 3 },
    keyCounts: { KeyA: 30 },
    todayKeyCounts: { KeyE: 15 },
  }, todayKey);
  assert.deepEqual(legacyCleaned.charCounts, { a: 5 });
  assert.deepEqual(legacyCleaned.todayCharCounts, { e: 7 });
  assert.equal(legacyCleaned.totalChars, 5);
  assert.equal(legacyCleaned.todayChars, 7);

  const nextDay = ensureTodayBucket(stats, nextDayKey);
  assert.equal(nextDay.totalChars, 9);
  assert.equal(nextDay.todayChars, 0);
  assert.deepEqual(nextDay.todayCharCounts, {});

  const big = {};
  for (let i = 0; i < 2300; i++) big[`k${i}`] = i + 1;
  const pruned = pruneCountMap(big, 2000);
  assert.equal(Object.keys(pruned).length, 2000);
  assert.equal(pruned.k2299, 2300);

  const tmp = mkdtempSync(join(tmpdir(), 'gcp-tstats-'));
  try {
    saveTypingStats(tmp, stats);
    const loaded = loadTypingStats(tmp, todayMs);
    assert.equal(loaded.totalChars, 9);
    assert.equal(loaded.charCounts.a, 6);
    assert.equal(loaded.charCounts['猫'], undefined);
    const wiped = resetTypingStats(tmp, todayMs);
    assert.equal(wiped.totalChars, 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('calculateCostUsd computes exact rate ($0.000125/1k in, $0.000375/1k out)', () => {
  const res = calculateCostUsd(10000, 4000, PRICING_PRESETS[0]);
  assert.ok(Math.abs(res.inputCostUsd - 0.00125) < 1e-12);
  assert.ok(Math.abs(res.outputCostUsd - 0.0015) < 1e-12);
  assert.ok(Math.abs(res.totalCostUsd - 0.00275) < 1e-12);
});

test('telemetry helpers format USD, durations, and parse transcript turns accurately', () => {
  assert.equal(formatUsd(0.0444), '$0.0444');
  assert.equal(formatUsd(1.25), '$1.25');
  assert.equal(formatDurationMs(84200), '1m 24s');
  assert.equal(matchPricingForModel('gemini-4-neon-xhigh').id, 'gemini-4-neon');

  const tmp = mkdtempSync(join(tmpdir(), 'gcp-transcript-'));
  try {
    const transcriptFile = join(tmp, 'transcript.jsonl');
    const lines = [
      JSON.stringify({
        step_index: 2,
        type: 'USER_INPUT',
        created_at: '2026-11-30T10:05:00Z',
        content: '<USER_REQUEST>\nBuild BongoCat typing stats\n</USER_REQUEST>',
      }),
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-11-30T10:05:42Z',
        model: 'gemini-4-neon-xhigh',
        input_tokens: 8000,
        cache_read_tokens: 14000,
        output_tokens: 1500,
      }),
    ];
    writeFileSync(transcriptFile, lines.join('\n') + '\n', 'utf8');

    const turn = parseLatestTurnFromTranscript(transcriptFile, {
      nowMs: Date.parse('2026-11-30T10:05:45Z'),
    });
    assert.equal(turn.taskTitle, 'Build BongoCat typing stats');
    assert.equal(turn.totalTokens, 23500);
    assert.equal(turn.durationMs, 45000);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('shouldEmitTaskCompletion filters subagents, custom hooks, pending waits, and incomplete /goal turns', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-emit-filter-'));
  try {
    // a) Subagent transcript (no USER_INPUT, starts with SYSTEM_MESSAGE)
    const subFile = join(tmp, 'subagent.jsonl');
    writeFileSync(
      subFile,
      [
        JSON.stringify({
          step_index: 0,
          type: 'SYSTEM_MESSAGE',
          created_at: '2026-12-01T10:00:00Z',
          content: '[swarm] new board message #36\nsender=6ad660ee-e978-4319-828f-a42e6e2b4d73',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T10:00:10Z',
          model: 'gemini-2.5-pro',
          input_tokens: 3000,
          output_tokens: 500,
          content: 'Subagent finished slice.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const subTurn = parseLatestTurnFromTranscript(subFile);
    assert.equal(subTurn.hasUserInput, false);
    assert.equal(subTurn.isSubagentTranscript, true);
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL' }, subTurn), {
      emit: false,
      reason: 'subagent-or-no-user-input',
    });

    // b) TERMINAL_CUSTOM_HOOK on normal turn
    const cleanTurn = {
      hasUserInput: true,
      isSubagentTranscript: false,
      userRequestedGoal: false,
      hasGoalComplete: false,
      endedWithPendingWait: false,
    };
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'TERMINAL_CUSTOM_HOOK' }, cleanTurn), {
      emit: false,
      reason: 'terminal-custom-hook',
    });

    // c) /goal turn without <!-- GOAL_COMPLETE -->
    const goalIncompleteFile = join(tmp, 'goal-incomplete.jsonl');
    writeFileSync(
      goalIncompleteFile,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-01T10:01:00Z',
          content: '<USER_REQUEST>\n/goal Finish all tests\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T10:01:20Z',
          model: 'gemini-2.5-pro',
          input_tokens: 2000,
          output_tokens: 300,
          content: 'Working on step 1, continuing shortly.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const goalIncompleteTurn = parseLatestTurnFromTranscript(goalIncompleteFile);
    assert.equal(goalIncompleteTurn.userRequestedGoal, true);
    assert.equal(goalIncompleteTurn.hasGoalComplete, false);
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL' }, goalIncompleteTurn), {
      emit: false,
      reason: 'goal-incomplete',
    });

    // d) Pending background wait tools (schedule, invoke_subagent, swarm_wait)
    for (const toolName of ['schedule', 'invoke_subagent', 'swarm_wait']) {
      const waitFile = join(tmp, `wait-${toolName}.jsonl`);
      writeFileSync(
        waitFile,
        [
          JSON.stringify({
            step_index: 0,
            type: 'USER_INPUT',
            created_at: '2026-12-01T10:02:00Z',
            content: '<USER_REQUEST>\nDelegate work and wait\n</USER_REQUEST>',
          }),
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: '2026-12-01T10:02:15Z',
            model: 'gemini-2.5-pro',
            input_tokens: 2500,
            output_tokens: 400,
            content: `Calling ${toolName} now.`,
            tool_calls: [{ name: `default_api:${toolName}`, args: {} }],
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      const waitTurn = parseLatestTurnFromTranscript(waitFile);
      assert.equal(waitTurn.endedWithPendingWait, true, `${toolName} should mark endedWithPendingWait`);
      assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL' }, waitTurn), {
        emit: false,
        reason: 'pending-background-wait',
      });
    }

    // e) /goal turn with <!-- GOAL_COMPLETE -->
    const goalCompleteFile = join(tmp, 'goal-complete.jsonl');
    writeFileSync(
      goalCompleteFile,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-01T10:03:00Z',
          content: '<USER_REQUEST>\n/goal Ship v0.7.0\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-01T10:03:30Z',
          model: 'gemini-2.5-pro',
          input_tokens: 2000,
          output_tokens: 500,
          content: 'All done!\n<!-- GOAL_COMPLETE -->',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const goalDoneTurn = parseLatestTurnFromTranscript(goalCompleteFile);
    assert.equal(goalDoneTurn.userRequestedGoal, true);
    assert.equal(goalDoneTurn.hasGoalComplete, true);
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL' }, goalDoneTurn), {
      emit: true,
      reason: 'completed',
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('task-complete-hook CLI skips non-terminal/subagent stops, preserves earliest startedAtMs, and writes task-events.json on clean completion', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-hook-'));
  mkdirSync(join(tmp, 'brain'), { recursive: true });
  const runHook = (eventName, payload, dataDir) => {
    const res = spawnSync(process.execPath, ['hooks/task-complete-hook.mjs', eventName], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: tmp },
    });
    assert.equal(res.status, 0, `${eventName} stderr: ${res.stderr}`);
  };

  try {
    // a) Subagent transcript -> skipped, task-events.json NOT created/updated
    const subDataDir = join(tmp, 'subagent_data');
    const subTranscript = join(tmp, 'brain', 'subagent-cli.jsonl');
    writeFileSync(
      subTranscript,
      [
        JSON.stringify({
          step_index: 0,
          type: 'SYSTEM_MESSAGE',
          created_at: new Date(Date.now() - 4000).toISOString(),
          content: '[swarm] new board message #36\nsender=6ad660ee-e978-4319-828f-a42e6e2b4d73',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(Date.now() - 1000).toISOString(),
          model: 'gemini-2.5-pro',
          input_tokens: 4000,
          output_tokens: 1000,
          content: 'Subagent done',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    runHook('Stop', { conversationId: 'conv-sub', transcriptPath: subTranscript, terminationReason: 'NO_TOOL_CALL' }, subDataDir);
    assert.equal(existsSync(join(subDataDir, 'task-events.json')), false);

    // b, c, d, e) Main conversation preserving earliest startedAtMs across skipped Stops
    const dataDir = join(tmp, 'plugin_data');
    const cid = 'conv-hook-test';
    const earliestStart = Date.now() - 45_000;
    recordTurnStart(dataDir, { conversationId: cid, startedAtMs: earliestStart, lastUserInput: '/goal Verify hook gating' });

    const goalTranscript = join(tmp, 'brain', 'goal-turn.jsonl');
    const userStep = JSON.stringify({
      step_index: 0,
      type: 'USER_INPUT',
      created_at: new Date(earliestStart + 5000).toISOString(),
      content: '<USER_REQUEST>\n/goal Verify hook gating\n</USER_REQUEST>',
    });

    // Subsequent PreInvocation MUST preserve earliestStart
    runHook('PreInvocation', { conversationId: cid, transcriptPath: goalTranscript, modelName: 'auto' }, dataDir);
    assert.equal(peekTurnStart(dataDir, cid)?.startedAtMs, earliestStart);

    // b) TERMINAL_CUSTOM_HOOK -> skipped & active-turns.json preserved
    writeFileSync(
      goalTranscript,
      [
        userStep,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(earliestStart + 10_000).toISOString(),
          model: 'gemini-2.5-pro',
          input_tokens: 1000,
          output_tokens: 200,
          content: 'Paused for custom hook',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    runHook('Stop', { conversationId: cid, transcriptPath: goalTranscript, modelName: 'gemini-2.5-pro', terminationReason: 'TERMINAL_CUSTOM_HOOK' }, dataDir);
    assert.equal(existsSync(join(dataDir, 'task-events.json')), false);
    assert.equal(peekTurnStart(dataDir, cid)?.startedAtMs, earliestStart);

    // c) /goal without <!-- GOAL_COMPLETE --> -> skipped & active-turns.json preserved
    runHook('Stop', { conversationId: cid, transcriptPath: goalTranscript, modelName: 'gemini-2.5-pro', terminationReason: 'NO_TOOL_CALL' }, dataDir);
    assert.equal(existsSync(join(dataDir, 'task-events.json')), false);
    assert.equal(peekTurnStart(dataDir, cid)?.startedAtMs, earliestStart);

    // d) Pending wait tools (schedule, invoke_subagent, swarm_wait) -> skipped & active-turns.json preserved
    for (const toolName of ['schedule', 'invoke_subagent', 'swarm_wait']) {
      writeFileSync(
        goalTranscript,
        [
          userStep,
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            created_at: new Date(earliestStart + 15_000).toISOString(),
            model: 'gemini-2.5-pro',
            input_tokens: 1000,
            output_tokens: 200,
            content: `Waiting on ${toolName}`,
            tool_calls: [{ name: toolName, args: {} }],
          }),
        ].join('\n') + '\n',
        'utf8',
      );
      runHook('Stop', { conversationId: cid, transcriptPath: goalTranscript, modelName: 'gemini-2.5-pro', terminationReason: 'NO_TOOL_CALL' }, dataDir);
      assert.equal(existsSync(join(dataDir, 'task-events.json')), false);
      assert.equal(peekTurnStart(dataDir, cid)?.startedAtMs, earliestStart);
    }

    // e1) /goal containing <!-- GOAL_COMPLETE --> -> writes task-events.json with accurate tokens, cost, and earliest startedAtMs duration
    writeFileSync(
      goalTranscript,
      [
        userStep,
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(earliestStart + 20_000).toISOString(),
          model: 'gemini-2.5-pro',
          input_tokens: 4000,
          cache_read_tokens: 8000,
          output_tokens: 1000,
          content: 'Completed goal!\n<!-- GOAL_COMPLETE -->',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    runHook('Stop', { conversationId: cid, transcriptPath: goalTranscript, modelName: 'gemini-2.5-pro', terminationReason: 'NO_TOOL_CALL' }, dataDir);
    assert.equal(peekTurnStart(dataDir, cid), null);
    const savedGoal = readTaskEvents(dataDir);
    assert.equal(savedGoal.lastEvent.totalTokens, 13_000);
    assert.ok(Math.abs(savedGoal.lastEvent.totalCostUsd - 0.0175) < 1e-9);
    assert.ok(savedGoal.lastEvent.durationMs >= 44_000);

    // Subsequent subagent Stop must NOT overwrite/append to existing task-events.json
    const historyLenBeforeSub = savedGoal.history.length;
    const prevEventId = savedGoal.lastEvent.eventId;
    runHook('Stop', { conversationId: 'conv-sub-after', transcriptPath: subTranscript, terminationReason: 'NO_TOOL_CALL' }, dataDir);
    const afterSub = readTaskEvents(dataDir);
    assert.equal(afterSub.history.length, historyLenBeforeSub);
    assert.equal(afterSub.lastEvent.eventId, prevEventId);

    // e2) Normal NO_TOOL_CALL main conversation -> writes task-events.json accurately
    const normalCid = 'conv-normal-test';
    const normalStart = Date.now() - 12_000;
    recordTurnStart(dataDir, { conversationId: normalCid, startedAtMs: normalStart, lastUserInput: 'Verify hook token billing' });
    const normalTranscript = join(tmp, 'brain', 'normal-turn.jsonl');
    writeFileSync(
      normalTranscript,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: new Date(normalStart + 2000).toISOString(),
          content: '<USER_REQUEST>\nVerify hook token billing\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: new Date(normalStart + 8000).toISOString(),
          model: 'gemini-2.5-pro',
          input_tokens: 4000,
          cache_read_tokens: 0,
          output_tokens: 1000,
          content: 'Done.',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    runHook('Stop', { conversationId: normalCid, transcriptPath: normalTranscript, modelName: 'gemini-2.5-pro', terminationReason: 'NO_TOOL_CALL' }, dataDir);
    const savedNormal = readTaskEvents(dataDir);
    assert.equal(savedNormal.lastEvent.totalTokens, 5000);
    assert.ok(Math.abs(savedNormal.lastEvent.totalCostUsd - 0.015) < 1e-9);
    assert.ok(savedNormal.lastEvent.durationMs >= 11_000);
    assert.equal(savedNormal.history.length, 2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('sidecar HTTP server serves BongoCat-only light UI, SVG logo, typing-stats API, SSE, and auth', async () => {
  const token = 'test-secret-token';
  const tmpData = mkdtempSync(join(tmpdir(), 'gcp-sidecar-data-'));
  saveTypingStats(tmpData, mergeTypingDelta(createEmptyTypingStats(), { chars: { '喵': 3, 'm': 3 }, keys: { KeyM: 3 } }));
  const srv = await startSidecarServer({ port: 0, token, dataDir: tmpData });
  const abortCtrl = new AbortController();
  try {
    const base = `http://127.0.0.1:${srv.port}`;

    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(!html.includes('id="cat-pet-root"'));
    assert.ok(!html.includes('id="typing-stats-card"'));
    assert.ok(!html.includes('app-header'));
    assert.equal(html.includes('<body></body>'), false);
    assert.ok(html.includes('Gemini Cat PowerTools'));
    assert.ok(html.includes('/media/gemini-cat-avatar.png'));
    assert.ok(html.includes('window.__SIDECAR_MODE__ = true'));
    assert.ok(!html.includes('cheat-sheet-root'));
    assert.ok(!html.includes('token-tracker-root'));

    const logoRes = await fetch(`${base}/assets/icon-128.png`);
    assert.equal(logoRes.status, 200);
    assert.ok((logoRes.headers.get('content-type') || '').includes('image/png'));
    const logoBytes = Buffer.from(await logoRes.arrayBuffer());
    assert.ok(logoBytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])));

    for (const asset of [
      '/media/live2dRig.js',
      '/media/floatingOverlay.js',
      '/media/catRigManifest.js',
      '/media/menuSpec.json',
      '/media/gemini-cat-avatar.png',
    ]) {
      assert.equal((await fetch(`${base}${asset}`)).status, 200, `${asset} should return 200`);
    }
    for (const deadAsset of [
      '/media/app.js',
      '/media/catPet.js',
      '/media/keyHud.js',
      '/media/taskBubble.js',
      '/media/layoutAdapter.js',
      '/media/styles.css',
    ]) {
      assert.equal((await fetch(`${base}${deadAsset}`)).status, 404, `${deadAsset} should return 404`);
    }

    const atlasRes = await fetch(`${base}/media/gemini-cat-atlas.webp`);
    assert.equal(atlasRes.status, 200);
    const atlasBytes = new Uint8Array(await atlasRes.arrayBuffer());
    assert.ok(atlasBytes.length > 20000 && atlasBytes.length < 600000);

    const unauthStats = await fetch(`${base}/api/typing-stats`);
    assert.equal(unauthStats.status, 401);

    const statsRes = await fetch(`${base}/api/typing-stats`, { headers: { 'X-Sidecar-Token': token } });
    assert.equal(statsRes.status, 200);
    const statsJson = await statsRes.json();
    assert.equal(statsJson.charCounts.m, 3);
    assert.equal(statsJson.charCounts['喵'], undefined);

    const queryTokenSse = await fetch(`${base}/api/events?token=${token}`);
    assert.equal(queryTokenSse.status, 401, '?token= query authentication must be rejected');

    const sseRes = await fetch(`${base}/api/events`, {
      headers: { 'X-Sidecar-Token': token },
      signal: abortCtrl.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const firstChunk = new TextDecoder().decode((await reader.read()).value);
    assert.ok(firstChunk.includes('event: init'));
    assert.ok(firstChunk.includes('typingStats'));

    const completeRes = await fetch(`${base}/api/task/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
      body: JSON.stringify({ taskTitle: 'SSE Bubble Check', modelName: 'Gemini 4 Neon', inputTokens: 2000, cacheReadTokens: 1000, outputTokens: 500, durationMs: 12400 }),
    });
    assert.equal(completeRes.status, 200);
    assert.equal((await completeRes.json()).event.totalTokens, 3500);

    const secondChunk = new TextDecoder().decode((await reader.read()).value);
    assert.ok(secondChunk.includes('event: task-complete'));

    const resetStatsRes = await fetch(`${base}/api/typing-stats/reset`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': token },
    });
    assert.equal(resetStatsRes.status, 200);
    assert.equal((await resetStatsRes.json()).totalChars, 0);
  } finally {
    abortCtrl.abort();
    await srv.close();
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test('keyMonitor decodes 21-key and 103-key full-size extended bitmasks without 32-bit sign overflow', () => {
  assert.equal(MONITORED_KEYS.length, 21);
  assert.equal(EXTENDED_KEYS.length, 103);
  assert.equal(new Set(EXTENDED_KEYS.map((k) => k.code)).size, EXTENDED_KEYS.length);
  assert.equal(new Set(EXTENDED_KEYS.map((k) => k.vk)).size, EXTENDED_KEYS.length);
  assert.deepEqual(decodeBitmaskToCodes((1 << 2) | (1 << 20)), ['KeyW', 'Space']);

  const idxW = EXTENDED_KEYS.findIndex((k) => k.code === 'KeyW');
  const idxK = EXTENDED_KEYS.findIndex((k) => k.code === 'KeyK');
  const idx0 = EXTENDED_KEYS.findIndex((k) => k.code === 'Digit0');
  assert.deepEqual(decodeExtendedBitmaskToCodes(1 << idxW, (1 << (idxK - 30)) | (1 << (idx0 - 30))), ['KeyW', 'KeyK', 'Digit0']);

  const mustHave = [
    'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash',
    'Semicolon', 'Quote', 'Comma', 'Period', 'Slash',
    'CapsLock', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
    'MetaLeft', 'MetaRight', 'ContextMenu',
    'F1', 'F12', 'Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadDecimal', 'Numpad0', 'Numpad9',
  ];
  for (const code of mustHave) {
    assert.ok(EXTENDED_KEYS.some((k) => k.code === code), `EXTENDED_KEYS missing ${code}`);
    assert.equal(isAllowedKeyCode(code), true, `typingStats must allow ${code}`);
  }
  assert.equal(isAllowedKeyCode('NumpadEnter'), true, 'typingStats must allow DOM NumpadEnter');

  const idxSemi = EXTENDED_KEYS.findIndex((k) => k.code === 'Semicolon');
  const idxF12 = EXTENDED_KEYS.findIndex((k) => k.code === 'F12');
  const idxNum9 = EXTENDED_KEYS.findIndex((k) => k.code === 'Numpad9');
  const words = [0, 0, 0, 0];
  for (const idx of [idxW, idxSemi, idxF12, idxNum9]) {
    words[Math.floor(idx / 30)] |= 1 << (idx % 30);
  }
  assert.deepEqual(decodeExtendedBitmaskToCodes(...words), ['KeyW', 'Semicolon', 'F12', 'Numpad9']);
});

test('nativeOverlayHost targets Antigravity Hub pages, loads hybrid-master-v6 assets, migrates legacy skins, and injects typing stats', () => {
  assert.equal(isHubTarget({ type: 'page', url: 'https://127.0.0.1:59559/c/abc-123', title: 'Chat - Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1' }), true);
  assert.equal(isHubTarget({ type: 'iframe', url: 'plugin://gemini-cat-powertools--cat_panel-60177/', title: 'Gemini Cat', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/2' }), false);

  assert.equal(normalizeSkinId('starry-modest'), 'grown-adult');
  assert.equal(normalizeSkinId('starry-academy'), 'grown-adult');
  assert.equal(normalizeSkinId('unknown-skin'), 'grown-adult');
  assert.equal(normalizeSkinId('grown-adult'), 'grown-adult');
  assert.equal(normalizeSkinId('small-chibi'), 'grown-adult');

  const assets = loadOverlayAssets(join(process.cwd(), 'media'));
  assert.equal(assets.manifest.version, 6);
  assert.equal(assets.manifest.rigModel, 'hybrid-master-v6');
  assert.equal(assets.manifest.poseMode, 'front-desk');
  assert.equal(assets.manifest.style, 'zipzippipe-adult');
  assert.equal(assets.manifest.rigRevision, 'hybrid-master-v6-adult');
  assert.equal(assets.manifest.idleHandsOffKeyboard, false);
  assert.equal('glassesTempleR' in assets.manifest.geometry, false);
  assert.ok(assets.manifest.geometry.torsoSitClip[0][1] <= 440);
  assert.ok(Array.isArray(assets.manifest.bellyRegion) && assets.manifest.bellyRegion.length === 4);
  assert.ok(Array.isArray(assets.manifest.tailRegion) && assets.manifest.tailRegion.length === 4);
  assert.ok(Array.isArray(assets.manifest.sparkleAnchors?.tail));
  for (const layerName of ['chair_back', 'tail', 'torso_body', 'ear_left', 'ear_right', 'head_base', 'ahoge', 'keyboard_fg']) {
    assert.ok(Boolean(assets.manifest.layers?.[layerName]), `${layerName} layer must exist`);
  }
  assert.ok(assets.live2dRigSrc.length > 10_000, 'live2dRig.js must be loaded by nativeOverlayHost');
  assert.equal(assets.live2dRigBytes, Buffer.byteLength(assets.live2dRigSrc, 'utf8'));
  assert.ok(assets.atlasBytes > 20000 && assets.atlasBytes < 600000);
  assert.ok(assets.skins?.['grown-adult'], 'grown-adult skin should load');
  assert.equal(assets.skins['grown-adult'].manifest?.skin, 'grown-adult');
  assert.ok(assets.skins['grown-adult'].atlasDataUrl?.startsWith('data:image/webp;base64,'));
  assert.equal('small-chibi' in assets.skins, false);
  assert.equal('starry-modest' in assets.skins, false);
  assert.equal('starry-academy' in assets.skins, false);

  const parsed = parseRigManifestSource(readFileSync(join(process.cwd(), 'media', 'catRigManifest.js'), 'utf8'));
  assert.equal(parsed.style, 'zipzippipe-adult');
  assert.equal(parsed.rigModel, 'hybrid-master-v6');
  assert.equal(isErrorTaskEvent({ terminationReason: 'TIMEOUT' }), true);
  assert.equal(pickLatestMeaningfulEvent({ lastEvent: { totalTokens: 0 }, history: [{ eventId: 'ok', totalTokens: 500 }] }).eventId, 'ok');

  const st = { lifetimeTokens: 998_000, countedEventIds: ['e1'] };
  const res = syncLifetimeTokens({ lastEvent: { eventId: 'e2', totalTokens: 4_500 }, history: [{ eventId: 'e1', totalTokens: 9999 }, { eventId: 'e2', totalTokens: 4_500 }] }, st);
  assert.equal(res.lifetimeTokens, 1_002_500);

  const now = Date.now();
  assert.equal(summarizeTodayTasks({ history: [{ eventId: 't1', completedAtMs: now, totalTokens: 2000, totalCostUsd: 0.02 }] }, now).totalCostUsd, 0.02);

  const hashObj = createHash('sha1')
    .update(assets.overlaySrc)
    .update(readFileSync(join(process.cwd(), 'media', 'catRigManifest.json'), 'utf8'))
    .update(assets.live2dRigSrc)
    .update(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));
  for (const partFile of [
    'floatingOverlayOwnerQuotaUi.js',
    'floatingOverlayTodoUi.js',
    'floatingOverlayRoadmapUi.js',
    'floatingOverlayRoam.js',
    'floatingOverlayHands.js',
    'floatingOverlayProps.js',
    'floatingOverlayPrismMenu.js',
    'floatingOverlayMenuUi.js',
    'floatingOverlayDebugUi.js',
  ]) {
    const partPath = join(process.cwd(), 'media', partFile);
    if (existsSync(partPath)) hashObj.update(readFileSync(partPath, 'utf8'));
  }
  hashObj.update(readFileSync(join(process.cwd(), 'media', 'actionTransitions.json'), 'utf8'));
  for (const propName of [
    'prop-desk-table',
    'prop-desk-table-dark',
    'prop-desk-mouse',
    'prop-milk-tea',
    'prop-star-fish',
    'prop-bug-beetle',
    'prop-sleep-cap',
    'prop-bell-bow',
    'prop-star-hairpins',
    'prop-stray-star',
    'fx-pounce-paw',
    'fx-heart',
    'fx-sparkle',
    'actions/starry-dress/roam_walk-a',
    'actions/starry-dress/roam_walk-b',
    'actions/starry-dress/roam_pickup',
    'actions/starry-dress/roam_inspect',
    'actions/starry-dress/roam_crawl_back-a',
    'actions/starry-dress/roam_crawl_back-b',
    'actions/starry-dress/roam_turn_hold',
  ]) {
    for (const ext of ['.webp', '.png']) {
      const p = join(process.cwd(), 'media', `${propName}${ext}`);
      if (existsSync(p)) { hashObj.update(readFileSync(p)); break; }
    }
  }
  const expectedHash = hashObj.digest('hex').slice(0, 12);
  assert.equal(assets.bundleHash, expectedHash, 'bundleHash must match v6 manifest, menuSpec, and active 20 props/FX');
  assert.equal('starCrown' in (assets.props || {}), false, 'starCrown prop must be removed');
  for (const propKey of ['deskMouse', 'deskTable', 'deskTableDark', 'milkTea', 'starFish', 'bugBeetle', 'sleepCap', 'bellBow', 'starHairpins', 'strayStar', 'fxPouncePaw', 'fxHeart', 'fxSparkle', 'roamWalkA', 'roamWalkB', 'roamPickup', 'roamInspect', 'roamCrawlBackA', 'roamCrawlBackB', 'roamTurnHold']) {
    assert.ok(assets.props?.[propKey]?.startsWith('data:image/webp;base64,'), `props.${propKey} must load`);
  }

  const bootSrc = buildOverlayBootstrapSource(assets, { skipEntrance: true, initialTypingStats: createEmptyTypingStats() });
  assert.ok(bootSrc.includes('initialTypingStats'));
  assert.ok(bootSrc.includes('getPerfStats'));
  const rigIdx = bootSrc.indexOf('GeminiCatLive2DRig');
  const ovIdx = bootSrc.indexOf('OVERLAY_VERSION');
  assert.ok(rigIdx > 0 && ovIdx > rigIdx, 'buildOverlayBootstrapSource must prepend live2dRig.js before floatingOverlay.js');
});

test('quotaWatcher parses pools and enforces weekly-exhausted gate, scheduled vs early-bonus alerts, recovery, and dedup', () => {
  const baseNow = Date.parse('2026-12-02T12:00:00Z');
  const makeSamples = ({ g5h, g5hReset, gWeek, gWeekReset, c5h, c5hReset, cWeek, cWeekReset }) => [
    {
      id: 'acct-1::gemini-5h',
      resetTimeMs: g5hReset,
      lastAt: baseNow,
      checkpoints: [{ fraction: g5h, atMs: baseNow }],
    },
    {
      id: 'acct-1::gemini-weekly',
      resetTimeMs: gWeekReset,
      lastAt: baseNow,
      checkpoints: [{ fraction: gWeek, atMs: baseNow }],
    },
    {
      id: 'acct-1::3p-5h',
      resetTimeMs: c5hReset,
      lastAt: baseNow,
      checkpoints: [{ fraction: c5h, atMs: baseNow }],
    },
    {
      id: 'acct-1::3p-weekly',
      resetTimeMs: cWeekReset,
      lastAt: baseNow,
      checkpoints: [{ fraction: cWeek, atMs: baseNow }],
    },
    {
      id: 'acct-inactive::gemini-5h',
      active: false,
      resetTimeMs: g5hReset + 9999,
      lastAt: baseNow + 9999,
      checkpoints: [{ fraction: 0.01, atMs: baseNow + 9999 }],
    },
  ];

  const parsed = parseQuotaPools(
    makeSamples({
      g5h: 0.4,
      g5hReset: baseNow + 3_600_000,
      gWeek: 0.02,
      gWeekReset: baseNow + 86_400_000,
      c5h: 0.6,
      c5hReset: baseNow + 7_200_000,
      cWeek: 0.85,
      cWeekReset: baseNow + 172_800_000,
    }),
  );
  assert.equal(parsed.gemini['5h']?.fraction, 0.4);
  assert.equal(parsed.gemini.weekly?.fraction, 0.02);
  assert.equal(parsed.claude['5h']?.fraction, 0.6);
  assert.equal(parsed.claude.weekly?.fraction, 0.85);

  // a) 7d weekly <= 0.02 + 5h refreshes -> SUPPRESSED (alerts.length === 0)
  const aPrevState = {
    pools: {
      gemini: {
        '5h': { fraction: 0.2, resetTimeMs: baseNow - 1000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.02, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 60_000 },
      },
      claude: {
        '5h': { fraction: 0.9, resetTimeMs: baseNow + 3_600_000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.8, resetTimeMs: baseNow + 172_800_000, lastAt: baseNow - 60_000 },
      },
    },
    emittedKeys: [],
  };
  const aCurPools = parseQuotaPools(
    makeSamples({
      g5h: 1.0,
      g5hReset: baseNow + 5 * 3_600_000,
      gWeek: 0.02,
      gWeekReset: baseNow + 86_400_000,
      c5h: 0.9,
      c5hReset: baseNow + 3_600_000,
      cWeek: 0.8,
      cWeekReset: baseNow + 172_800_000,
    }),
  );
  const aRes = evaluateQuotaTransitions(aPrevState, aCurPools, baseNow);
  assert.equal(aRes.alerts.length, 0);

  // b) 7d weekly > 0.02 + 5h scheduled reset -> emits kind: 'normal'
  const bPrevState = {
    pools: {
      gemini: {
        '5h': { fraction: 0.25, resetTimeMs: baseNow - 2000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.72, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 60_000 },
      },
      claude: { '5h': null, weekly: null },
    },
    emittedKeys: [],
  };
  const bCurPools = {
    gemini: {
      '5h': { fraction: 1.0, resetTimeMs: baseNow + 5 * 3_600_000, lastAt: baseNow },
      weekly: { fraction: 0.72, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow },
    },
    claude: { '5h': null, weekly: null },
  };
  const bRes = evaluateQuotaTransitions(bPrevState, bCurPools, baseNow);
  assert.equal(bRes.alerts.length, 1);
  assert.equal(bRes.alerts[0].pool, 'gemini');
  assert.equal(bRes.alerts[0].kind, 'normal');

  // c) 7d weekly > 0.02 + 5h early refresh > 10 min before resetTimeMs -> emits kind: 'bonus' ("官方发福利")
  const cPrevState = {
    pools: {
      gemini: {
        '5h': { fraction: 0.3, resetTimeMs: baseNow + 45 * 60_000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.75, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 60_000 },
      },
      claude: { '5h': null, weekly: null },
    },
    emittedKeys: [],
  };
  const cRes = evaluateQuotaTransitions(cPrevState, bCurPools, baseNow, { locale: 'zh' });
  assert.equal(cRes.alerts.length, 1);
  assert.equal(cRes.alerts[0].pool, 'gemini');
  assert.equal(cRes.alerts[0].kind, 'bonus');
  assert.ok(cRes.alerts[0].title.includes('官方发福利'));

  // d) 7d weekly itself recovers from <= 0.02 -> emits kind: 'normal'
  const dPrevState = {
    pools: {
      gemini: {
        '5h': { fraction: 1.0, resetTimeMs: baseNow + 5 * 3_600_000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.01, resetTimeMs: baseNow - 5000, lastAt: baseNow - 60_000 },
      },
      claude: { '5h': null, weekly: null },
    },
    emittedKeys: [],
  };
  const dCurPools = {
    gemini: {
      '5h': { fraction: 1.0, resetTimeMs: baseNow + 5 * 3_600_000, lastAt: baseNow },
      weekly: { fraction: 1.0, resetTimeMs: baseNow + 7 * 86_400_000, lastAt: baseNow },
    },
    claude: { '5h': null, weekly: null },
  };
  const dRes = evaluateQuotaTransitions(dPrevState, dCurPools, baseNow);
  assert.equal(dRes.alerts.length, 1);
  assert.equal(dRes.alerts[0].pool, 'gemini');
  assert.equal(dRes.alerts[0].kind, 'normal');
  assert.ok(dRes.alerts[0].dedupKey.startsWith('gemini:weekly:'));

  // e) Independent Gemini & Claude (3p) pools + dedupKey suppression on repeat poll
  const ePrevState = {
    pools: {
      gemini: {
        '5h': { fraction: 0.1, resetTimeMs: baseNow - 1000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.01, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 60_000 },
      },
      claude: {
        '5h': { fraction: 0.15, resetTimeMs: baseNow - 1000, lastAt: baseNow - 60_000 },
        weekly: { fraction: 0.88, resetTimeMs: baseNow + 172_800_000, lastAt: baseNow - 60_000 },
      },
    },
    emittedKeys: [],
  };
  const eCurPools = parseQuotaPools(
    makeSamples({
      g5h: 1.0,
      g5hReset: baseNow + 5 * 3_600_000,
      gWeek: 0.01,
      gWeekReset: baseNow + 86_400_000,
      c5h: 1.0,
      c5hReset: baseNow + 5 * 3_600_000,
      cWeek: 0.88,
      cWeekReset: baseNow + 172_800_000,
    }),
  );
  const eRes1 = evaluateQuotaTransitions(ePrevState, eCurPools, baseNow);
  assert.equal(eRes1.alerts.length, 1);
  assert.equal(eRes1.alerts[0].pool, 'claude');
  assert.equal(eRes1.alerts[0].kind, 'normal');

  // Repeat poll with identical pools & updated state must suppress duplicate alert
  const eRes2 = evaluateQuotaTransitions(eRes1.nextState, eCurPools, baseNow + 30_000);
  assert.equal(eRes2.alerts.length, 0);
});

test('inspectActiveWorkflowState classifies terminal, search_art, error_comfort, and idle states', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-wf-'));
  const baseNow = Date.parse('2026-12-02T14:00:00Z');
  const writeConvTranscript = (brainDir, convId, steps) => {
    const logDir = join(brainDir, convId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, 'transcript.jsonl'), steps.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');
  };

  try {
    // 1. terminal
    const bTerm = join(tmp, 'b-term');
    writeConvTranscript(bTerm, 'conv-term', [
      { step_index: 0, type: 'USER_INPUT', created_at: new Date(baseNow - 10_000).toISOString(), content: '<USER_REQUEST>\nRun tests\n</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: new Date(baseNow - 4_000).toISOString(), tool_calls: [{ name: 'default_api:run_command', args: {} }] },
    ]);
    assert.equal(inspectActiveWorkflowState(bTerm, { nowMs: baseNow }).state, 'terminal');

    // 2. search_art
    const bSearch = join(tmp, 'b-search');
    writeConvTranscript(bSearch, 'conv-search', [
      { step_index: 0, type: 'USER_INPUT', created_at: new Date(baseNow - 10_000).toISOString(), content: '<USER_REQUEST>\nSearch docs\n</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: new Date(baseNow - 3_000).toISOString(), tool_calls: [{ name: 'search_web', args: {} }] },
    ]);
    assert.equal(inspectActiveWorkflowState(bSearch, { nowMs: baseNow }).state, 'search_art');

    // 3. error_comfort (>= 2 consecutive workflow error system messages)
    const bErr = join(tmp, 'b-err');
    writeConvTranscript(bErr, 'conv-err', [
      { step_index: 0, type: 'USER_INPUT', created_at: new Date(baseNow - 12_000).toISOString(), content: '<USER_REQUEST>\nFix bug\n</USER_REQUEST>' },
      { step_index: 1, type: 'SYSTEM_MESSAGE', created_at: new Date(baseNow - 8_000).toISOString(), content: 'Command exited with code 1' },
      { step_index: 2, type: 'SYSTEM_MESSAGE', created_at: new Date(baseNow - 3_000).toISOString(), content: 'TOOL_ERROR: test failed' },
    ]);
    const errRes = inspectActiveWorkflowState(bErr, { nowMs: baseNow });
    assert.equal(errRes.state, 'error_comfort');
    assert.equal(errRes.consecutiveErrors, 2);

    // 4. idle (stale steps outside activeWindowMs)
    const bIdle = join(tmp, 'b-idle');
    writeConvTranscript(bIdle, 'conv-idle', [
      { step_index: 0, type: 'USER_INPUT', created_at: new Date(baseNow - 120_000).toISOString(), content: '<USER_REQUEST>\nOld task\n</USER_REQUEST>' },
      { step_index: 1, type: 'PLANNER_RESPONSE', created_at: new Date(baseNow - 90_000).toISOString(), tool_calls: [{ name: 'run_command', args: {} }] },
    ]);
    assert.equal(inspectActiveWorkflowState(bIdle, { nowMs: baseNow, activeWindowMs: 45_000 }).state, 'idle');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('quotaWatcher defaults to 5m (T8), prioritizes avatar PNG, localizes EN/ZH, handles offline reset, and watches online updates', async () => {
  assert.equal(DEFAULT_POLL_INTERVAL_MS, 300_000);
  assert.equal(DEFAULT_STARTUP_INTERVAL_MS, 5_400_000);
  assert.ok(resolveLogoPath().endsWith('gemini-cat-avatar.png'));

  const vbsText = buildStartupVbsContent('C:\\path\\to\\quotaWatcher.mjs');
  assert.ok(vbsText.includes('--daemon --interval-ms 5400000'));

  const tmp = mkdtempSync(join(tmpdir(), 'gcp-qw-v9-'));
  try {
    const tempVbs = join(tmp, 'GeminiCatQuotaWatcher.vbs');
    const installRes = installStartup({ vbsPath: tempVbs, watcherScriptPath: join(tmp, 'quotaWatcher.mjs') });
    assert.equal(installRes.vbsPath, tempVbs);
    assert.ok(readFileSync(tempVbs, 'utf8').includes('--interval-ms 5400000'));

    assert.equal(detectLocale('en'), 'en');
    assert.equal(detectLocale('zh'), 'zh');
    assert.equal(detectLocale('', { GCP_LOCALE: 'en-US' }), 'en');
    assert.equal(detectLocale('', { LANG: 'zh_CN.UTF-8' }), 'zh');

    const baseNow = Date.parse('2026-12-03T08:00:00Z');
    const prevOffline = {
      pools: {
        gemini: {
          '5h': { fraction: 0.30, resetTimeMs: baseNow - 60_000, lastAt: baseNow - 3_600_000 },
          weekly: { fraction: 0.65, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 3_600_000 },
        },
        claude: { '5h': null, weekly: null },
      },
      emittedKeys: [],
    };
    const stalePools = {
      gemini: {
        '5h': { fraction: 0.30, resetTimeMs: baseNow - 60_000, lastAt: baseNow - 3_600_000 },
        weekly: { fraction: 0.65, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 3_600_000 },
      },
      claude: { '5h': null, weekly: null },
    };

    const enOffline = evaluateQuotaTransitions(prevOffline, stalePools, baseNow, { locale: 'en' });
    assert.equal(enOffline.alerts.length, 1);
    assert.equal(enOffline.alerts[0].kind, 'normal');
    assert.ok(enOffline.alerts[0].title.includes('5h Quota Refreshed'));

    // Coming back online later for that already-notified cycle must NOT double-alert
    const onlineCatchup = evaluateQuotaTransitions(
      enOffline.nextState,
      {
        gemini: {
          '5h': { fraction: 1.0, resetTimeMs: baseNow + 5 * 3_600_000, lastAt: baseNow + 5000 },
          weekly: { fraction: 0.65, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow + 5000 },
        },
        claude: { '5h': null, weekly: null },
      },
      baseNow + 5000,
      { locale: 'en' },
    );
    assert.equal(onlineCatchup.alerts.length, 0);

    // Offline 7d exhaustion gate must still suppress 5h alert even if samples file is empty
    const exOffline = evaluateQuotaTransitions(
      {
        pools: {
          gemini: {
            '5h': { fraction: 0.2, resetTimeMs: baseNow - 1000, lastAt: baseNow - 3_600_000 },
            weekly: { fraction: 0.01, resetTimeMs: baseNow + 86_400_000, lastAt: baseNow - 3_600_000 },
          },
          claude: { '5h': null, weekly: null },
        },
        emittedKeys: [],
      },
      { gemini: { '5h': null, weekly: null }, claude: { '5h': null, weekly: null } },
      baseNow,
      { locale: 'zh' },
    );
    assert.equal(exOffline.alerts.length, 0);

    // Daemon immediate boot poll (offline reset) + fs.watch bonus detection
    const missingQuotaSrc = getQuotaSourceStatus(join(tmp, 'missing-quota-samples.json'));
    assert.equal(missingQuotaSrc.available, false);
    assert.equal(missingQuotaSrc.source, 'agy-powertools');
    const samplesPath = join(tmp, 'quota-samples.json');
    const statePath = join(tmp, 'quota-watcher-state.json');
    const lockPath = join(tmp, 'quota-watcher.pid');
    const now = Date.now();

    writeFileSync(
      samplesPath,
      JSON.stringify([
        { id: 'u::gemini-5h', resetTimeMs: now - 10_000, lastAt: now - 3_600_000, checkpoints: [{ fraction: 0.25, atMs: now - 3_600_000 }] },
        { id: 'u::gemini-weekly', resetTimeMs: now + 86_400_000, lastAt: now - 3_600_000, checkpoints: [{ fraction: 0.80, atMs: now - 3_600_000 }] },
        { id: 'u::3p-5h', resetTimeMs: now + 3_600_000, lastAt: now - 120_000, checkpoints: [{ fraction: 0.35, atMs: now - 120_000 }] },
        { id: 'u::3p-weekly', resetTimeMs: now + 172_800_000, lastAt: now - 120_000, checkpoints: [{ fraction: 0.85, atMs: now - 120_000 }] },
      ]),
      'utf8',
    );
    writeFileSync(
      statePath,
      JSON.stringify({
        pools: {
          gemini: {
            '5h': { fraction: 0.25, resetTimeMs: now - 10_000, lastAt: now - 3_600_000 },
            weekly: { fraction: 0.80, resetTimeMs: now + 86_400_000, lastAt: now - 3_600_000 },
          },
          claude: {
            '5h': { fraction: 0.35, resetTimeMs: now + 3_600_000, lastAt: now - 120_000 },
            weekly: { fraction: 0.85, resetTimeMs: now + 172_800_000, lastAt: now - 120_000 },
          },
        },
        emittedKeys: [],
      }),
      'utf8',
    );

    const received = [];
    const daemon = startQuotaWatcherDaemon({
      samplesPath,
      statePath,
      lockPath,
      intervalMs: 5_400_000,
      watchDebounceMs: 60,
      locale: 'en',
      onAlert: async (alert) => {
        received.push(alert);
      },
    });
    assert.equal(daemon.alreadyRunning, false);
    assert.equal(daemon.intervalMs, 5_400_000);

    try {
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(received.length, 1);
      assert.equal(received[0].pool, 'gemini');
      assert.equal(received[0].kind, 'normal');

      // Online update triggers fs.watch -> detects early Claude bonus reset immediately!
      writeFileSync(
        samplesPath,
        JSON.stringify([
          { id: 'u::gemini-5h', resetTimeMs: now + 5 * 3_600_000, lastAt: now + 500, checkpoints: [{ fraction: 1.0, atMs: now + 500 }] },
          { id: 'u::gemini-weekly', resetTimeMs: now + 86_400_000, lastAt: now + 500, checkpoints: [{ fraction: 0.80, atMs: now + 500 }] },
          { id: 'u::3p-5h', resetTimeMs: now + 5 * 3_600_000, lastAt: now + 500, checkpoints: [{ fraction: 1.0, atMs: now + 500 }] },
          { id: 'u::3p-weekly', resetTimeMs: now + 172_800_000, lastAt: now + 500, checkpoints: [{ fraction: 0.85, atMs: now + 500 }] },
        ]),
        'utf8',
      );
      await new Promise((r) => setTimeout(r, 260));
      assert.equal(received.length, 2);
      assert.equal(received[1].pool, 'claude');
      assert.equal(received[1].kind, 'bonus');
      assert.ok(received[1].title.includes('Early Bonus'));
    } finally {
      daemon.stop();
    }
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('telemetry persistent incomplete-task ledger extracts, deduplicates, auto-resolves, and integrates with hook + HTTP APIs', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-incomplete-'));
  const dataDir = join(tmp, 'plugin_data');
  const wsRoot = join(tmp, 'workspace');
  mkdirSync(wsRoot, { recursive: true });
  mkdirSync(join(tmp, 'brain'), { recursive: true });

  try {
    writeFileSync(
      join(wsRoot, '.deferred-todo.json'),
      JSON.stringify({
        items: [
          { id: 'def-1', status: 'open', title: 'Run live startup install manually' },
          { id: 'def-2', status: 'done', title: 'Already completed item' },
        ],
      }),
      'utf8',
    );

    const tFail = join(tmp, 'brain', 'turn-fail.jsonl');
    writeFileSync(
      tFail,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: new Date(Date.now() - 15_000).toISOString(),
          content: '<USER_REQUEST>\n/goal Ship v0.9.0 release\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm.cmd run compile' } }],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 1\nerror TS2304: Cannot find name Foo',
        }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm.cmd run compile' } }],
        }),
        JSON.stringify({
          step_index: 4,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 0',
        }),
        JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: 'npm.cmd test' } },
            {
              name: 'update_steps',
              args: {
                steps: [
                  { title: 'Compile TypeScript', status: 'done' },
                  { title: 'Fix quota watcher unit test', status: 'in_progress' },
                ],
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 6,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 1\nAssertionError: expected 2 to equal 1',
        }),
        JSON.stringify({
          step_index: 7,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-pro',
          input_tokens: 1200,
          output_tokens: 300,
          content: [
            'Tests: 10 passed, 0 failed in helper check.',
            '- 阻塞: startup EPERM token sk-secret1234567890 at C:\\Users\\admin\\secret\\file.txt',
          ].join('\n'),
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const extracted = extractIncompleteTasksFromTurn(
      tFail,
      { conversationId: 'conv-inc-1' },
      wsRoot,
    );
    const sources = new Set(extracted.map((x) => x.source));
    assert.ok(sources.has('failed-command'), 'unsuperseded failed command captured');
    assert.ok(!extracted.some((x) => x.text.includes('compile')), 'superseded failing compile must not be included');
    assert.ok(sources.has('pending-step'), 'in_progress step captured');
    assert.ok(sources.has('incomplete-goal'), 'goal without GOAL_COMPLETE captured');
    assert.ok(sources.has('planner-note'), 'blocked planner note captured');
    assert.ok(sources.has('deferred-todo'), 'open deferred todo captured');

    const plannerNote = extracted.find((x) => x.source === 'planner-note');
    assert.ok(plannerNote.text.length <= 80);
    assert.ok(!plannerNote.text.includes('sk-secret1234567890'), 'secrets must be redacted');
    assert.ok(!plannerNote.text.includes('C:\\Users\\admin'), 'absolute home path must be shortened');
    assert.ok(!extracted.some((x) => x.text.includes('0 failed')), '0 failed must not trigger false positive');

    // Cap at 12 + fingerprint dedup
    const many = Array.from({ length: 15 }, (_, idx) => ({
      text: `Task item ${idx}`,
      source: 'planner-note',
      fingerprint: `fp-${idx}`,
    }));
    const upserted1 = upsertIncompleteTasks(dataDir, many);
    assert.equal(upserted1.items.length, 12);
    const upserted2 = upsertIncompleteTasks(dataDir, [
      { text: 'Task item 14 updated', source: 'planner-note', fingerprint: 'fp-14' },
    ]);
    assert.equal(upserted2.items.length, 12);
    assert.equal(upserted2.items.filter((x) => x.fingerprint === 'fp-14').length, 1);

    // Clear and test hook + auto-resolve + HTTP server endpoints
    clearIncompleteTasks(dataDir);
    assert.equal(readIncompleteTasks(dataDir).items.length, 0);

    const hookFailPayload = {
      conversationId: 'conv-hook-inc',
      transcriptPath: tFail,
      terminationReason: 'ERROR_ABORTED',
      workspaceRoot: wsRoot,
    };
    const resFail = spawnSync(process.execPath, ['hooks/task-complete-hook.mjs', 'Stop'], {
      input: JSON.stringify(hookFailPayload),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: tmp },
    });
    assert.equal(resFail.status, 0, resFail.stderr);

    const savedAfterFail = readIncompleteTasks(dataDir);
    assert.ok(savedAfterFail.items.length >= 4);
    const taskEventsAfterFail = readTaskEvents(dataDir);
    assert.ok(Array.isArray(taskEventsAfterFail.lastEvent?.incompleteTasks));
    assert.equal(taskEventsAfterFail.lastEvent.incompleteTasks.length, savedAfterFail.items.length);

    // Follow-up passing turn automatically resolves failed test, pending step, and goal
    const tPass = join(tmp, 'brain', 'turn-pass.jsonl');
    writeFileSync(
      tPass,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: new Date(Date.now() - 4_000).toISOString(),
          content: '<USER_REQUEST>\n/goal Finish quota watcher unit test\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            { name: 'run_command', args: { CommandLine: 'npm.cmd test' } },
            {
              name: 'update_steps',
              args: { steps: [{ title: 'Fix quota watcher unit test', status: 'done' }] },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 0',
        }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-pro',
          input_tokens: 900,
          output_tokens: 200,
          content: 'All tests passed!\n<!-- GOAL_COMPLETE -->',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const resPass = spawnSync(process.execPath, ['hooks/task-complete-hook.mjs', 'Stop'], {
      input: JSON.stringify({
        conversationId: 'conv-hook-inc',
        transcriptPath: tPass,
        terminationReason: 'NO_TOOL_CALL',
      }),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: tmp },
    });
    assert.equal(resPass.status, 0, resPass.stderr);

    const remainingAfterPass = readIncompleteTasks(dataDir);
    assert.ok(!remainingAfterPass.items.some((x) => x.source === 'failed-command'));
    assert.ok(!remainingAfterPass.items.some((x) => x.source === 'pending-step'));
    assert.ok(!remainingAfterPass.items.some((x) => x.source === 'incomplete-goal'));

    // Test direct autoResolveIncompleteTasks + resolveIncompleteTask + HTTP APIs
    const autoDirect = autoResolveIncompleteTasks(dataDir, tPass, { hasGoalComplete: true }, wsRoot);
    assert.ok(Array.isArray(autoDirect.items));

    upsertIncompleteTasks(dataDir, [
      { id: 'manual-1', text: 'Manual review item 1', source: 'planner-note', fingerprint: 'manual-1' },
      { id: 'manual-2', text: 'Manual review item 2', source: 'planner-note', fingerprint: 'manual-2' },
    ]);
    const manualRes = resolveIncompleteTask(dataDir, 'manual-1');
    assert.ok(!manualRes.items.some((x) => x.id === 'manual-1'));

    const token = 'inc-api-token';
    const srv = await startSidecarServer({ port: 0, token, dataDir });
    const abortCtrl = new AbortController();
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      assert.equal((await fetch(`${base}/api/state`)).status, 401);

      const stateRes = await fetch(`${base}/api/state`, { headers: { 'X-Sidecar-Token': token } });
      assert.equal(stateRes.status, 200);
      const stateJson = await stateRes.json();
      assert.equal(stateJson.ok, true);
      assert.ok(Array.isArray(stateJson.incompleteTasks));
      assert.ok(stateJson.incompleteTasks.some((x) => x.id === 'manual-2'));

      const listRes = await fetch(`${base}/api/incomplete-tasks`, { headers: { 'X-Sidecar-Token': token } });
      assert.equal(listRes.status, 200);
      const listJson = await listRes.json();
      assert.equal(listJson.ok, true);
      assert.ok(listJson.items.some((x) => x.id === 'manual-2'));

      assert.equal((await fetch(`${base}/api/events?token=${token}`)).status, 401);
      const sseRes = await fetch(`${base}/api/events`, {
        headers: { 'X-Sidecar-Token': token },
        signal: abortCtrl.signal,
      });
      const reader = sseRes.body.getReader();
      const initChunk = new TextDecoder().decode((await reader.read()).value);
      assert.ok(initChunk.includes('incompleteTasks'));

      const resolveRes = await fetch(`${base}/api/incomplete-tasks/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': token },
        body: JSON.stringify({ id: 'manual-2' }),
      });
      assert.equal(resolveRes.status, 200);
      const resolveJson = await resolveRes.json();
      assert.equal(resolveJson.ok, true);
      assert.ok(!resolveJson.items.some((x) => x.id === 'manual-2'));

      const sseResolveChunk = new TextDecoder().decode((await reader.read()).value);
      assert.ok(sseResolveChunk.includes('event: incomplete-tasks'));

      const clearRes = await fetch(`${base}/api/incomplete-tasks/clear`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': token },
      });
      assert.equal(clearRes.status, 200);
      assert.deepEqual((await clearRes.json()).items, []);
    } finally {
      abortCtrl.abort();
      await srv.close();
    }

    // Bootstrap payload preserves initialState.incompleteTasks
    const assets = loadOverlayAssets(join(process.cwd(), 'media'));
    const bootSrc = buildOverlayBootstrapSource(assets, {
      initialState: { incompleteTasks: [{ id: 'x1', text: 'Check build' }] },
      skipEntrance: true,
    });
    assert.ok(bootSrc.includes('"incompleteTasks":[{"id":"x1","text":"Check build"}]'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('catRigManifest hybrid-master-v6 structural layers and Cubism export spec hold', () => {
  const manifest = parseRigManifestSource(readFileSync(join(process.cwd(), 'media', 'catRigManifest.js'), 'utf8'));
  assert.equal(manifest.version, 6);
  assert.equal(manifest.rigModel, 'hybrid-master-v6');
  assert.ok(Object.keys(manifest.layers).length >= 8);

  for (const requiredLayer of [
    'chair_back', 'tail', 'torso_body', 'ear_left', 'ear_right', 'head_base', 'ahoge', 'keyboard_fg',
    'idle_hand_L', 'idle_hand_R',
  ]) {
    assert.ok(Boolean(manifest.layers[requiredLayer]), `catRigManifest should define ${requiredLayer}`);
  }

  assert.equal(manifest.posePatchMode, 'hybrid-overlay');
  assert.ok(manifest.cameras?.compact_perch, 'cameras.compact_perch must exist');
  assert.equal(typeof manifest.cameras.compact_perch.scale, 'number');
  assert.ok(manifest.eyeAperture?.L && manifest.eyeAperture?.R, 'eyeAperture L/R must exist');
  assert.ok(Array.isArray(manifest.tailSpine) && manifest.tailSpine.length === 5, 'tailSpine must have 5 nodes');
  assert.ok(manifest.layerDepths.tail > manifest.layerDepths.chair_back, 'tail z-depth must sit above chair_back');

  assert.equal(
    existsSync(join(process.cwd(), 'media', 'catRigManifestChibi.js')),
    false,
    'unused catRigManifestChibi.js must be deleted',
  );
  assert.equal(
    existsSync(join(process.cwd(), 'media', 'gemini-cat-atlas-chibi.webp')),
    false,
    'unused gemini-cat-atlas-chibi.webp must be deleted',
  );

  const cubismDir = join(process.cwd(), 'exports', 'cubism-layers');
  assert.equal(existsSync(cubismDir), false, 'stale exports/cubism-layers must be removed');

  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  assert.ok(overlaySrc.includes("const isAdultSkin = (activeManifest?.skin || state.skin) === 'grown-adult';"), 'grown-adult skin detection must exist');
  assert.ok(overlaySrc.includes("const age = isAdultSkin && rawAge === '9-10' ? '16' : rawAge;"), 'grown-adult quotes must avoid 小幼猫');
});

test('live2dRig runtime supports hybrid-master-v6 WebGL2 + Canvas2D, compactPerch, moc3 adapter, and inline legacy v4 fallback', () => {
  const rigSrc = [
    'live2dRigCore.js',
    'live2dRigDeform.js',
    'live2dRigBackends.js',
    'live2dRig.js',
  ].map((f) => readFileSync(join(process.cwd(), 'media', f), 'utf8')).join('\n');
  const manifestV6 = parseRigManifestSource(readFileSync(join(process.cwd(), 'media', 'catRigManifest.js'), 'utf8'));
  const manifestV4 = {
    version: 4,
    poseMode: 'front-desk',
    style: 'starry-academy',
    rigRevision: 'chibi-front-starry-academy-v4-fixture',
    baseSize: [1024, 1024],
    atlasSize: [1600, 1248],
    pivots: {
      chair_back: [512, 490],
      tail: [798, 695],
      torso_body: [512, 620],
      ear_left: [418, 165],
      ear_right: [606, 165],
      head_base: [512, 340],
      ahoge: [506, 106],
      keyboard_fg: [512, 820],
    },
    tailSpine: [[798, 695], [890, 710], [940, 620], [924, 535], [854, 492]],
    eyeAperture: { L: { cx: 453, cy: 328, rx: 24, ry: 21 }, R: { cx: 568, cy: 328, rx: 24, ry: 21 } },
    geometry: { hipAnchor: [512, 745], neckAnchor: [512, 418] },
    layers: {
      chair_back: { atlas: [0, 0, 200, 200], orig: [300, 300, 420, 420] },
      tail: { atlas: [0, 0, 100, 100], orig: [740, 500, 160, 180] },
      torso_body: { atlas: [0, 0, 200, 200], orig: [360, 420, 300, 320] },
      ear_left: { atlas: [0, 0, 80, 80], orig: [380, 100, 90, 90] },
      ear_right: { atlas: [0, 0, 80, 80], orig: [550, 100, 90, 90] },
      head_base: { atlas: [0, 0, 200, 200], orig: [350, 120, 320, 300] },
      ahoge: { atlas: [0, 0, 60, 60], orig: [480, 70, 60, 60] },
      keyboard_fg: { atlas: [0, 0, 200, 80], orig: [220, 760, 580, 120] },
    },
  };

  const sandbox = {
    window: {},
    Image: class MockImage { constructor() { this.complete = true; this.naturalWidth = 2048; this.naturalHeight = 1872; } },
    performance: { now: () => 1000 },
    Math, Number, Array, Object, Float32Array, Uint16Array, Map, Set, Error, Boolean, String, JSON,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(rigSrc, sandbox, { filename: 'media/live2dRig.js' });
  const { createLive2DRig, mapParamsToCubism } = sandbox.GeminiCatLive2DRig;
  assert.equal(typeof createLive2DRig, 'function');
  assert.equal(typeof mapParamsToCubism, 'function');

  // 1) Mock WebGL2 runtime test on hybrid-master-v6
  const glCalls = {
    stencilEnabled: 0,
    drawElementsCount: 0,
    drawArraysCount: 0,
    uniformOpCount: 0,
    uniformsByName: { u_clipMaxY: [], u_clipMaxV: [] },
    bufferUploads: [],
  };
  let nextBufId = 1;
  const mockGl = {
    VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30, COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82,
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88E4, DYNAMIC_DRAW: 0x88E8,
    TEXTURE_2D: 0x0DE1, TEXTURE0: 0x84C0, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, UNSIGNED_SHORT: 0x1403, FLOAT: 0x1406,
    TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812F, LINEAR: 0x2601, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    COLOR_BUFFER_BIT: 0x4000, STENCIL_BUFFER_BIT: 0x0400, BLEND: 0x0BE2, ONE: 1, ONE_MINUS_SRC_ALPHA: 0x0303,
    STENCIL_TEST: 0x0B90, ALWAYS: 0x0207, EQUAL: 0x0202, KEEP: 0x1E00, REPLACE: 0x1E01,
    TRIANGLES: 0x0004, TRIANGLE_FAN: 0x0006,
    getContextAttributes: () => ({ stencil: true, alpha: true }),
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {},
    getUniformLocation: (_p, name) => ({ name }),
    getAttribLocation: (_p, name) => (name === 'a_pos' ? 0 : 1),
    createBuffer: () => ({ id: nextBufId++ }),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: (_target, data) => { if (data && data.length) glCalls.bufferUploads.push(data.length); },
    createTexture: () => ({}),
    deleteTexture: () => {},
    bindTexture: () => {},
    pixelStorei: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    viewport: () => {},
    clearColor: () => {},
    clearStencil: () => {},
    clear: () => {},
    enable: (cap) => { if (cap === 0x0B90) glCalls.stencilEnabled += 1; },
    disable: () => {},
    blendFunc: () => {},
    useProgram: () => {},
    uniform4f: () => {},
    uniform1i: () => {},
    uniform1f: (loc, val) => {
      glCalls.uniformOpCount += 1;
      if (loc?.name && Array.isArray(glCalls.uniformsByName[loc.name])) {
        glCalls.uniformsByName[loc.name].push(val);
      }
    },
    activeTexture: () => {},
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    colorMask: () => {},
    stencilMask: () => {},
    stencilFunc: () => {},
    stencilOp: () => {},
    drawElements: () => { glCalls.drawElementsCount += 1; },
    drawArrays: () => { glCalls.drawArraysCount += 1; },
  };
  const glCanvas = {
    width: 640,
    height: 480,
    getContext: (kind) => (kind === 'webgl2' ? mockGl : null),
  };

  const rigGl = createLive2DRig(glCanvas, {
    manifest: manifestV6,
    atlasImage: { complete: true, naturalWidth: 2048, naturalHeight: 1872 },
  });
  assert.equal(rigGl.getRendererType(), 'webgl2');
  assert.equal(rigGl.isReady(), true);

  rigGl.setExternalParams({
    t: 1.2,
    compactPerch: false,
    lookX: 0.7,
    lookY: -0.3,
    ParamEyeLOpen: 0.85,
    ParamEyeROpen: 0.85,
    happyMix: 0,
    blinkMix: 0.15,
    tailChain: [[0.1, 2, 1], [0.18, 5, 2], [0.24, 9, 3], [0.28, 12, 2], [0.3, 14, 1]],
  });
  rigGl.render(1.2, 0.016, false);
  const fullDrawCount = glCalls.drawElementsCount;
  assert.ok(fullDrawCount >= 8, 'hybrid-master-v6 WebGL2 must draw base structural layers');

  // compactPerch omits chair_back & keyboard_fg (2 fewer mesh drawElements per frame!)
  // and enforces post-warp u_clipMaxY = deskCutY & u_clipMaxV < 1.0 even at Lv.4 bodyScale=1.254
  glCalls.drawElementsCount = 0;
  glCalls.uniformsByName.u_clipMaxY.length = 0;
  glCalls.uniformsByName.u_clipMaxV.length = 0;
  rigGl.setExternalParams({
    t: 1.5,
    compactPerch: true,
    bodyScale: 1.254,
    cuteFistsMix: 1.0,
    ParamEyeLOpen: 1,
    ParamEyeROpen: 1,
    happyMix: 0,
  });
  rigGl.render(1.5, 0.016, false);
  const perchDrawCount = glCalls.drawElementsCount;
  const expectedDeskCutY = manifestV6.geometry.deskCutY;
  assert.ok(
    glCalls.uniformsByName.u_clipMaxY.includes(expectedDeskCutY),
    `Lv.4 compactPerch must bind u_clipMaxY=${expectedDeskCutY}`,
  );
  assert.ok(
    glCalls.uniformsByName.u_clipMaxV.some((v) => v > 0 && v < 1.0),
    'Lv.4 compactPerch (bodyScale=1.254) must clamp u_clipMaxV < 1.0 for torso_body / pose_cute_fists',
  );

  glCalls.drawElementsCount = 0;
  rigGl.setExternalParams({
    t: 1.5,
    compactPerch: false,
    bodyScale: 1.254,
    cuteFistsMix: 1.0,
    ParamEyeLOpen: 1,
    ParamEyeROpen: 1,
    happyMix: 0,
  });
  rigGl.render(1.5, 0.016, false);
  const deskDrawCount = glCalls.drawElementsCount;
  assert.equal(deskDrawCount - perchDrawCount, 2, 'compactPerch must skip chair_back and keyboard_fg');

  // registerMoc3Adapter delegation test
  let moc3Calls = 0;
  let capturedCubism = null;
  rigGl.registerMoc3Adapter({
    isAvailable: () => true,
    render: (_gl, params) => {
      moc3Calls += 1;
      capturedCubism = params;
      return true;
    },
  });
  rigGl.render(1.8, 0.016, false);
  assert.equal(moc3Calls, 1);
  assert.ok('ParamAngleX' in capturedCubism && 'ParamMouthOpenY' in capturedCubism);
  rigGl.registerMoc3Adapter(null);
  rigGl.destroy();

  // 2) Canvas2D runtime on hybrid-master-v6 + inline legacy v4 fixture fallback
  const c2dCalls = { clip: 0, ellipse: 0, drawImage: 0 };
  const fakeGrad = { addColorStop: () => {} };
  const mockCtx2d = {
    save: () => {}, restore: () => {}, clearRect: () => {}, translate: () => {}, scale: () => {}, rotate: () => {},
    beginPath: () => {}, closePath: () => {}, rect: () => {}, moveTo: () => {}, quadraticCurveTo: () => {},
    arc: () => {}, createRadialGradient: () => fakeGrad, createLinearGradient: () => fakeGrad,
    ellipse: () => { c2dCalls.ellipse += 1; },
    clip: () => { c2dCalls.clip += 1; },
    fill: () => {}, stroke: () => {}, fillRect: () => {},
    drawImage: () => { c2dCalls.drawImage += 1; },
  };
  const c2dCanvas = {
    width: 640,
    height: 480,
    getContext: (kind) => (kind === '2d' ? mockCtx2d : null),
  };
  const rig2d = createLive2DRig(c2dCanvas, {
    manifest: manifestV6,
    atlasImage: { complete: true, naturalWidth: 2048, naturalHeight: 1872 },
  });
  assert.equal(rig2d.getRendererType(), '2d');
  rig2d.setExternalParams({ t: 0.5, compactPerch: false, ParamEyeLOpen: 0.9, ParamEyeROpen: 0.9, blinkMix: 0.4 });
  rig2d.render(0.5, 0.016, false);
  assert.ok(c2dCalls.drawImage >= 8, 'Canvas2D must draw all v6 structural layers cleanly');

  // Switch to inline legacy v4 fixture manifest without sclera_L/upper_arm_L
  c2dCalls.drawImage = 0;
  rig2d.setAtlas({ complete: true, naturalWidth: 1600, naturalHeight: 1248 }, manifestV4);
  rig2d.setExternalParams({ t: 0.7, compactPerch: false, happyMix: 0, blinkMix: 0.5 });
  rig2d.render(0.7, 0.016, false);
  assert.ok(c2dCalls.drawImage >= 8, 'Canvas2D must cleanly render inline legacy v4 manifest fixture');
  rig2d.destroy();
});

test('telemetry humanizes failed commands, suppresses headings/prose/read-only probes, and structures priority cards', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-human-todo-'));
  const dataDir = join(tmp, 'plugin_data');
  const wsRoot = join(tmp, 'workspace');
  mkdirSync(wsRoot, { recursive: true });
  mkdirSync(join(tmp, 'brain'), { recursive: true });

  try {
    writeFileSync(
      join(wsRoot, '.deferred-todo.json'),
      JSON.stringify({
        items: [
          {
            id: 'T100',
            status: 'ready',
            project: 'gemini-cat-powertools',
            title: '补充头像裁剪抗锯齿测试',
            nextStep: '运行 desktop_pet_test.py 并核查边缘输出',
          },
          {
            id: 'T101',
            status: 'blocked',
            project: 'stock-lab',
            title: '补齐历史退市行情快照',
            blockedBy: '外部数据源限流',
          },
        ],
      }),
      'utf8',
    );

    const tNoisy = join(tmp, 'turn-noisy.jsonl');
    writeFileSync(
      tNoisy,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: new Date(Date.now() - 12_000).toISOString(),
          content: '<USER_REQUEST>\n修复待办列表并检查环境\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          tool_calls: [
            {
              name: 'run_command',
              args: {
                CommandLine:
                  "Get-ChildItem 'C:\\Users\\admin\\.gemini\\antigravity\\brain\\abc\\scratch'; python -c \"import importlib.util; print('webengine')\"",
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 1\nModuleNotFoundError: No module named webengine',
        }),
        JSON.stringify({
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm.cmd test' } }],
        }),
        JSON.stringify({
          step_index: 4,
          type: 'SYSTEM_MESSAGE',
          content: 'Command exited with code 1\nAssertionError: expected core.test.mjs check to pass',
        }),
        JSON.stringify({
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-pro',
          input_tokens: 1500,
          output_tokens: 400,
          content: [
            '#### 5. 商业分发、安全与版权硬阻塞（目前无法直接售卖）',
            '将“完成度与全链路验证绝对优先于 Token 与耗时”写入最高优先级红线（与现有 Turbo 严格授权边界并列共存）：UI/美术/动效必须做真实视觉验证比对原画风，未完成前不放行。',
            '- [ ] 修改 floatingOverlay.js 的待办滚动条样式，去掉灰色粗轨道，改成柔和细滑块',
            '- 阻塞: startup EPERM token sk-secret1234567890 at C:\\Users\\admin\\secret\\file.txt',
          ].join('\n'),
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    const extracted = extractIncompleteTasksFromTurn(tNoisy, { conversationId: 'conv-human-1' }, wsRoot);
    // Must suppress markdown heading, prose redline, read-only probe, and archived 'blocked' item
    assert.ok(!extracted.some((x) => x.title.includes('商业分发') || x.text.includes('####')));
    assert.ok(!extracted.some((x) => x.title.includes('最高优先级红线') || x.detail.includes('最高优先级红线')));
    assert.ok(!extracted.some((x) => x.title.includes('Get-ChildItem') || x.detail.includes('Get-ChildItem')));
    assert.ok(!extracted.some((x) => x.id === 'todo-T101'), 'long-term blocked archive should stay out of active popup');

    const fixItem = extracted.find((x) => x.source === 'failed-command');
    assert.ok(fixItem, 'real test failure should be captured');
    assert.equal(fixItem.category, 'fix');
    assert.equal(fixItem.priority, 1);
    assert.ok(fixItem.title.includes('修复') && fixItem.title.includes('测试'), `expected humanized title, got: ${fixItem.title}`);
    assert.ok(fixItem.detail.includes('AssertionError'));
    assert.equal(fixItem.target, 'core.test.mjs');

    const editItem = extracted.find((x) => x.source === 'planner-note' && x.category === 'edit');
    assert.ok(editItem, 'explicit checkbox todo must be captured as edit');
    assert.equal(editItem.target, 'floatingOverlay.js');
    assert.ok(editItem.detail.includes('柔和细滑块') || editItem.title.includes('柔和细滑块'));
    assert.ok(editItem.prompt.includes('floatingOverlay.js'));

    const epermItem = extracted.find((x) => x.source === 'planner-note' && x.category === 'fix');
    assert.ok(epermItem, 'explicit EPERM note must be captured as fix');
    assert.ok(!epermItem.title.includes('sk-secret1234567890') && !epermItem.detail.includes('sk-secret1234567890'));
    assert.ok(!epermItem.title.includes('C:\\Users\\admin') && !epermItem.detail.includes('C:\\Users\\admin'));

    const readyTodo = extracted.find((x) => x.id === 'todo-T100');
    assert.ok(readyTodo, 'ready deferred todo must be surfaced as edit');
    assert.equal(readyTodo.category, 'edit');
    assert.equal(readyTodo.target, 'gemini-cat-powertools');
    assert.ok(readyTodo.detail.includes('desktop_pet_test.py'));

    // Priority ordering: priority 1 items precede priority 2 items
    const upserted = upsertIncompleteTasks(dataDir, extracted);
    assert.ok(upserted.items.length >= 4);
    for (let i = 1; i < upserted.items.length; i += 1) {
      assert.ok(upserted.items[i - 1].priority <= upserted.items[i].priority);
    }

    // Advice-only turn must NOT scrape heuristic prose lines
    const tAdvice = join(tmp, 'turn-advice.jsonl');
    writeFileSync(
      tAdvice,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: new Date().toISOString(),
          content: '<USER_REQUEST>\n只提建议，先不要进行任何的实现，帮我评估还差什么\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          content: [
            '### 评估报告',
            '- 阻塞：目前还缺少官网落地页与付费授权系统',
            '- 仍需完善新手引导动画',
          ].join('\n'),
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    const adviceExtracted = extractIncompleteTasksFromTurn(tAdvice, { conversationId: 'conv-advice' }, '');
    assert.equal(adviceExtracted.length, 0, 'advice-only turn should not emit heuristic planner todos');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Stop hook suppresses fullyIdle=false, mid-turn active subagents, and isolates incompleteTasks per conversation', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-subagent-gate-'));
  const dataDir = join(tmp, 'plugin_data');
  mkdirSync(join(tmp, 'brain'), { recursive: true });
  const runHook = (eventName, payload) => {
    const res = spawnSync(process.execPath, ['hooks/task-complete-hook.mjs', eventName], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir, ANTIGRAVITY_APP_DATA_DIR: tmp },
    });
    assert.equal(res.status, 0, `${eventName} stderr: ${res.stderr}`);
  };

  try {
    // 1) fullyIdle === false must NEVER emit even on a clean NO_TOOL_CALL response
    const cleanTurn = {
      hasUserInput: true,
      isSubagentTranscript: false,
      userRequestedGoal: false,
      hasGoalComplete: false,
      endedWithPendingWait: false,
      hasActiveBackgroundWork: false,
    };
    assert.deepEqual(
      shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL', fullyIdle: false }, cleanTurn),
      { emit: false, reason: 'not-fully-idle' },
    );

    // 2) Multi-subagent transcript (matching real 9ed59bde pattern):
    // 4 subagents spawned -> 1 replies -> main agent writes progress text with tools:[] -> Stop fires
    const sub1 = '11111111-1111-4111-8111-111111111111';
    const sub2 = '22222222-2222-4222-8222-222222222222';
    const sub3 = '33333333-3333-4333-8333-333333333333';
    const sub4 = '44444444-4444-4444-8444-444444444444';
    const multiSteps = [
      {
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-13T03:50:51Z',
        content: '<USER_REQUEST>\n核对全部 28 份试卷\n</USER_REQUEST>',
      },
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-13T03:51:40Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1000,
        output_tokens: 200,
        content: '启动 4 个子代理并行核对',
        tool_calls: [
          { name: 'invoke_subagent', args: { Role: 'Batch 1' } },
          { name: 'invoke_subagent', args: { Role: 'Batch 2' } },
          { name: 'invoke_subagent', args: { Role: 'Batch 3' } },
          { name: 'invoke_subagent', args: { Role: 'Batch 4' } },
        ],
      },
      ...[sub1, sub2, sub3, sub4].map((id, idx) => ({
        step_index: 2 + idx,
        type: 'GENERIC',
        created_at: '2026-12-13T03:52:10Z',
        content: `Created the following subagent:\n{\n  "conversationId": "${id}"\n}`,
      })),
      {
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-13T03:52:22Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1200,
        output_tokens: 120,
        content: '4 个子代理已并行启动，等待回报。',
      },
      {
        step_index: 7,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-13T04:01:29Z',
        content: `[Message] timestamp=2026-12-13T04:01:29Z sender=${sub1} priority=MESSAGE_PRIORITY_HIGH content=Batch 1 done`,
      },
      {
        step_index: 8,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-13T04:01:30Z',
        model: 'gemini-4-neon-medium',
        input_tokens: 1500,
        output_tokens: 180,
        content: 'Batch 1 已完成，继续等待其余 3 个子代理回报。',
      },
    ];
    const multiPath = join(tmp, 'multi-subagent.jsonl');
    writeFileSync(multiPath, multiSteps.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');

    const midTurn = parseLatestTurnFromTranscript(multiPath);
    assert.equal(midTurn.hasActiveBackgroundWork, true, '3 subagents still running must flag active background work');
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL' }, midTurn), {
      emit: false,
      reason: 'active-subagents-or-tasks',
    });

    // Once all remaining 3 subagents reply and main agent delivers final answer -> emit: true
    for (const [offset, id] of [sub2, sub3, sub4].entries()) {
      multiSteps.push({
        step_index: 9 + offset,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-13T04:10:00Z',
        content: `[Message] timestamp=2026-12-13T04:10:00Z sender=${id} priority=MESSAGE_PRIORITY_HIGH content=Done`,
      });
    }
    multiSteps.push({
      step_index: 12,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-13T04:10:30Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 2000,
      output_tokens: 400,
      content: '全部 28 份试卷已核对汇总完成！',
    });
    writeFileSync(multiPath, multiSteps.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');
    const doneTurn = parseLatestTurnFromTranscript(multiPath);
    assert.equal(doneTurn.hasActiveBackgroundWork, false);
    assert.deepEqual(shouldEmitTaskCompletion({ terminationReason: 'NO_TOOL_CALL', fullyIdle: true }, doneTurn), {
      emit: true,
      reason: 'completed',
    });

    // 3) Per-conversation todo isolation: Session A pending steps must NOT leak into Session B completion event
    upsertIncompleteTasks(dataDir, [
      {
        title: 'Implement M3 overlay parity',
        source: 'pending-step',
        conversationId: 'conv-A',
      },
      {
        title: 'Repair Session B CSS bug',
        source: 'planner-note',
        conversationId: 'conv-B',
      },
    ]);
    const filteredForB = filterIncompleteTasksForConversation(readIncompleteTasks(dataDir).items, 'conv-B');
    assert.equal(filteredForB.length, 1);
    assert.equal(filteredForB[0].conversationId, 'conv-B');

    const convBPath = join(tmp, 'brain', 'conv-b.jsonl');
    writeFileSync(
      convBPath,
      [
        JSON.stringify({
          step_index: 0,
          type: 'USER_INPUT',
          created_at: '2026-12-13T04:20:00Z',
          content: '<USER_REQUEST>\n检查 Session B 状态\n</USER_REQUEST>',
        }),
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-13T04:20:05Z',
          model: 'gemini-4-neon-medium',
          input_tokens: 800,
          output_tokens: 120,
          content: '检查完毕。',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    // Mid-turn fullyIdle=false must NOT write task-events.json
    runHook('Stop', {
      conversationId: 'conv-B',
      transcriptPath: convBPath,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: false,
    });
    assert.equal(existsSync(join(dataDir, 'task-events.json')), false);

    // Final fullyIdle=true writes event and isolates incompleteTasks to conv-B only
    runHook('Stop', {
      conversationId: 'conv-B',
      transcriptPath: convBPath,
      terminationReason: 'NO_TOOL_CALL',
      fullyIdle: true,
    });
    const ev = readTaskEvents(dataDir).lastEvent;
    assert.ok(ev, 'final idle Stop should emit task event');
    assert.equal(ev.conversationId, 'conv-B');
    assert.ok(
      ev.incompleteTasks.every((it) => !it.conversationId || it.conversationId === 'conv-B'),
      'Session A pending steps must not leak into Session B popup',
    );

    // 4) menuSpec.json must NOT contain sunbeam ("午后小憩")
    const menuRaw = readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8');
    assert.equal(/"id"\s*:\s*"sunbeam"/.test(menuRaw), false, 'sunbeam must be removed from menuSpec.json');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('menuSpec.json, floatingOverlay.js, and deploy-antigravity-plugin.mjs uphold hybrid-master-v6 contract', () => {
  const menuSpec = JSON.parse(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));
  const findFolder = (list, id) => {
    for (const item of list || []) {
      if (item.type === 'folder') {
        if (item.id === id) return item;
        const hit = findFolder(item.items, id);
        if (hit) return hit;
      }
    }
    return null;
  };
  const growthFolder = findFolder(menuSpec.root, 'growth');
  assert.ok(growthFolder, 'scene folder must exist in menuSpec.json');
  assert.equal(growthFolder.items.some((x) => x.id === 'skin'), false, 'skin switcher must be removed');
  assert.equal(growthFolder.items.some((x) => x.id === 'milestones'), false, 'milestones menu must be removed');
  assert.equal(growthFolder.items.some((x) => x.id === 'autoGrowth'), false, 'autoGrowth menu must be removed');
  assert.ok(growthFolder.items.some((x) => x.type === 'group' && x.id === 'scene'), 'scene group must remain');
  const menuRaw = JSON.stringify(menuSpec);
  assert.equal(menuRaw.includes('starry-modest'), false);
  assert.equal(menuRaw.includes('starry-academy'), false);
  assert.equal(menuRaw.includes('small-chibi'), false);

  const overlaySrc = [
    'floatingOverlayOwnerQuotaUi.js',
    'floatingOverlayTodoUi.js',
    'floatingOverlayRoadmapUi.js',
    'floatingOverlayRoam.js',
    'floatingOverlayHands.js',
    'floatingOverlayProps.js',
    'floatingOverlayMenuUi.js',
    'floatingOverlay.js',
  ].map((f) => readFileSync(join(process.cwd(), 'media', f), 'utf8')).join('\n');
  assert.ok(overlaySrc.includes('function isHybridV6Manifest('));
  assert.ok(overlaySrc.includes('function drawGeminiStarRing('));
  assert.ok(overlaySrc.includes("ornament: 'star_ring'"));
  assert.ok(overlaySrc.includes("const DEFAULT_SCALE = 0.9;"));
  assert.ok(overlaySrc.includes("SCALE_PRESETS = { mini: 0.75, standard: 0.9, large: 1.1 }"));
  assert.ok(overlaySrc.includes("scalePreset: {"));
  assert.equal(overlaySrc.includes('gcp-listener-pill'), false, 'top rail must not render 0T listener pill');
  assert.equal(overlaySrc.includes('刚才聊「'), false, 'robotic topic whisper must be removed');
  assert.equal(overlaySrc.includes('still thinking about'), false, 'robotic EN topic whisper must be removed');
  assert.ok(overlaySrc.includes('function requestEnableOwnerStyle('), 'opt-in confirmation flow required');
  assert.ok(overlaySrc.includes('catgirl-persona.md'), 'persona markdown filename reference required');
  assert.ok(overlaySrc.includes('ResizeObserver'), 'top rail resize observer required to avoid overlap');
  assert.ok(overlaySrc.includes("stage4Name: 'Lv.5 苍穹星神 (满阶)'"));
  assert.ok(overlaySrc.includes("stage4Name: 'Lv.5 Celestial Sovereign'"));
  assert.equal(overlaySrc.includes('starCrownProp'), false, 'starCrownProp must be removed');
  assert.equal(overlaySrc.includes('prop-star-crown'), false, 'prop-star-crown fetch must be removed');
  for (const fnName of ['drawCelAnimeArm', 'drawArticulatedAnimeHand', 'drawCuteFistHands', 'drawExtendedGraspArm']) {
    const fnIdx = overlaySrc.indexOf(`function ${fnName}(`);
    assert.ok(fnIdx > 0, `${fnName} declaration must exist`);
    const bodyHead = overlaySrc.slice(fnIdx, fnIdx + 220);
    assert.ok(
      /(?:ctx\.)?isHybridV6Manifest\((?:ctx\.)?activeManifest\)/.test(bodyHead),
      `${fnName} must return early when isHybridV6Manifest(activeManifest) is true`,
    );
  }
  assert.ok(overlaySrc.includes('const normId = normalizeSkinId(skinId)'));

  const deploySrc = readFileSync(join(process.cwd(), 'scripts', 'deploy-antigravity-plugin.mjs'), 'utf8');
  for (const excludedDir of ["'agents'", "'rig-sources'", "'exports'"]) {
    assert.ok(deploySrc.includes(excludedDir), `deploy-antigravity-plugin.mjs must exclude ${excludedDir}`);
  }
  assert.ok(deploySrc.includes('/academy/i'));
  assert.ok(deploySrc.includes('/^prop-star-crown\\./i'));
  const mediaArraysSection = deploySrc.slice(
    deploySrc.indexOf('const RUNTIME_MEDIA ='),
    deploySrc.indexOf('for (const file of RUNTIME_MEDIA)'),
  );
  assert.equal(mediaArraysSection.includes('catRigManifestAcademy'), false);
  assert.equal(mediaArraysSection.includes('catRigManifestChibi'), false);
  assert.equal(mediaArraysSection.includes('gemini-cat-atlas-chibi'), false);
  assert.equal(mediaArraysSection.includes('prop-star-crown'), false);
  assert.ok(mediaArraysSection.includes('sharedRules.json'), 'RUNTIME_MEDIA must include sharedRules.json');
  assert.ok(mediaArraysSection.includes('i18n.json'), 'RUNTIME_MEDIA must include i18n.json');
  assert.ok(deploySrc.includes('/chibi/i'), 'deploy script must exclude legacy chibi files');
  for (const activeProp of [
    'prop-bell-bow.webp',
    'prop-milk-tea.webp',
    'prop-star-fish.webp',
    'prop-bug-beetle.webp',
    'prop-sleep-cap.webp',
    'prop-desk-mouse.webp',
    'prop-star-hairpins.webp',
  ]) {
    assert.ok(mediaArraysSection.includes(activeProp), `OPTIONAL_MEDIA must include ${activeProp}`);
  }
  assert.ok(deploySrc.includes("'atomicFs.mjs'"), 'deploy script must bundle sidecar/atomicFs.mjs');
});

test('server auth hardening generates random token when omitted and blocks query token', async () => {
  const tmpData = mkdtempSync(join(tmpdir(), 'gcp-auth-rand-'));
  const srv = await startSidecarServer({
    port: 0,
    token: '',
    dataDir: tmpData,
    enableNativeOverlayHost: false,
    enableGlobalKeyMonitor: false,
  });
  try {
    assert.equal(typeof srv.token, 'string');
    assert.ok(srv.token.length >= 32, 'auto-generated token should be high entropy');
    const base = `http://127.0.0.1:${srv.port}`;
    assert.equal((await fetch(`${base}/api/state`)).status, 401);
    assert.equal((await fetch(`${base}/api/state?token=${srv.token}`)).status, 401);
    assert.equal(
      (await fetch(`${base}/api/state`, { headers: { 'X-Sidecar-Token': srv.token } })).status,
      200,
    );
  } finally {
    await srv.close();
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test('atomicFs writes cleanly without tmp leaks, serializes with lock, and parses manifests containing }; in strings', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-atomicfs-'));
  try {
    const jsonPath = join(tmp, 'data.json');
    writeJsonAtomicSync(jsonPath, { ok: true, count: 42 });
    assert.deepEqual(JSON.parse(readFileSync(jsonPath, 'utf8')), { ok: true, count: 42 });
    assert.deepEqual(readdirSync(tmp), ['data.json'], 'no leftover .tmp files');

    const lockRes = withFileLockSync(jsonPath, () => {
      assert.ok(existsSync(`${jsonPath}.lock`), '.lock must exist inside lock section');
      return 'locked-ok';
    });
    assert.equal(lockRes, 'locked-ok');
    assert.equal(existsSync(`${jsonPath}.lock`), false, '.lock must be removed on exit');

    const trickyJs = `window.GeminiCatRigManifest = {\n  "note": "keep }; inside string",\n  "geometry": { "squashAnchorY": 724 }\n};\n`;
    const parsed = extractBalancedJsonObject(trickyJs, 'GeminiCatRigManifest');
    assert.equal(parsed.note, 'keep }; inside string');
    assert.equal(parsed.geometry.squashAnchorY, 724);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('telemetry uses gemini-2.5-pro fallback pricing, prunes >6h turns, and handles parallel/run_checks failures', () => {
  assert.equal(DEFAULT_PRICING_PRESET.id, 'gemini-2.5-pro');
  assert.equal(matchPricingForModel('').id, 'gemini-2.5-pro');
  assert.equal(matchPricingForModel('').isFallback, true);
  assert.equal(matchPricingForModel('auto').id, 'gemini-2.5-pro');
  assert.equal(matchPricingForModel('auto').isFallback, true);
  assert.equal(matchPricingForModel('unknown-model-xyz').id, 'gemini-2.5-pro');
  assert.equal(matchPricingForModel('unknown-model-xyz').isFallback, true);
  assert.equal(matchPricingForModel('gemini-2.5-flash').isFallback, false);
  assert.equal(matchPricingForModel('gemini-4-neon-xhigh').isFallback, false);

  const tmp = mkdtempSync(join(tmpdir(), 'gcp-tel-fixes-'));
  try {
    const turnsFile = join(tmp, 'active-turns.json');
    const oldMs = Date.now() - 7 * 3600 * 1000;
    writeFileSync(
      turnsFile,
      JSON.stringify({ 'stale-conv': { startedAtMs: oldMs, lastUserInput: 'old' } }),
      'utf8',
    );
    recordTurnStart(tmp, { conversationId: 'fresh-conv', lastUserInput: 'new' });
    const turnsMap = JSON.parse(readFileSync(turnsFile, 'utf8'));
    assert.equal('stale-conv' in turnsMap, false, 'turns older than 6h must be pruned');
    assert.ok('fresh-conv' in turnsMap);

    const transcriptPath = join(tmp, 'parallel-checks.jsonl');
    const steps = [
      {
        step_index: 1,
        type: 'USER_INPUT',
        created_at: '2026-12-15T10:00:00Z',
        content: '<USER_REQUEST>\nVerify parallel checks\n</USER_REQUEST>',
      },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T10:00:05Z',
        model: 'gemini-2.5-pro',
        input_tokens: 1200,
        output_tokens: 200,
        tool_calls: [
          {
            name: 'default_api:mcp_agy-fast_fast_run_checks',
            args: {
              commands: [
                { name: 'Unit tests', command: 'npm test' },
                { name: 'Lint check', command: 'npm run lint' },
              ],
            },
          },
          {
            name: 'default_api:run_command',
            args: { CommandLine: 'npm run build' },
          },
        ],
      },
      {
        step_index: 3,
        type: 'TOOL_RESULT',
        created_at: '2026-12-15T10:00:10Z',
        content: '[PASS] Unit tests (1.2s)\n[FAIL] Lint check (0.8s)\nExit code 1',
      },
      {
        step_index: 4,
        type: 'COMMAND_OUTPUT',
        created_at: '2026-12-15T10:00:12Z',
        content: 'Command exited with code 0.\nBuild done',
      },
      {
        step_index: 5,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-15T10:00:15Z',
        model: 'gemini-2.5-pro',
        input_tokens: 400,
        output_tokens: 100,
        content: 'Finished',
      },
    ];
    writeFileSync(transcriptPath, steps.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');
    const items = extractIncompleteTasksFromTurn(
      transcriptPath,
      { conversationId: 'conv-checks', terminationReason: 'NO_TOOL_CALL' },
      tmp,
    );
    assert.ok(
      items.some((it) => /lint/i.test(`${it.title || ''} ${it.text || ''} ${it.detail || ''} ${it.target || ''}`)),
      'failed sub-command from run_checks must be recorded without being overwritten by passing sibling',
    );
    assert.equal(
      items.some((it) => /npm run build/i.test(`${it.title || ''} ${it.text || ''} ${it.detail || ''} ${it.target || ''}`)),
      false,
      'passing second command must not be flagged failed',
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('nativeOverlayHost filters hub targets, sanitizes state patches against prototype pollution, and excludes dateless tasks', () => {
  assert.equal(
    isHubTarget({
      type: 'page',
      url: 'http://127.0.0.1:18790/',
      title: 'Antigravity',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/1',
    }),
    true,
  );
  assert.equal(
    isHubTarget({
      type: 'page',
      url: 'http://127.0.0.1:49999/',
      title: 'Antigravity Sidecar Dashboard',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/2',
    }),
    false,
    'unrelated localhost sidecar containing Antigravity in title must not be targeted',
  );

  const evilPayload = JSON.parse(
    '{"x": 120, "squeezed": true, "lifetimeTokens": 999999, "countedEventIds": ["hack"], "__proto__": {"polluted": true}, "unknownField": 1}',
  );
  const clean = sanitizeOverlayStatePatch(evilPayload);
  assert.equal(clean.x, 120);
  assert.equal(clean.squeezed, true);
  assert.equal('lifetimeTokens' in clean, false);
  assert.equal('countedEventIds' in clean, false);
  assert.equal('unknownField' in clean, false);
  assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted');

  const now = Date.now();
  const sum = summarizeTodayTasks(
    {
      history: [
        { eventId: 'old-dateless', totalTokens: 5000, totalCostUsd: 0.5 },
        { eventId: 'zero-ts', completedAtMs: 0, totalTokens: 4000, totalCostUsd: 0.4 },
        { eventId: 'today-1', completedAtMs: now, totalTokens: 1000, totalCostUsd: 0.1 },
      ],
    },
    now,
  );
  assert.equal(sum.taskCount, 1);
  assert.equal(sum.totalTokens, 1000);
  assert.equal(sum.totalCostUsd, 0.1);
});

test('quotaWatcher locks exclusively, prevents time-only false resets, and startup quotes node binary', async () => {
  const { spawn } = await import('node:child_process');
  const tmp = mkdtempSync(join(tmpdir(), 'gcp-qw-lock-'));
  let holderProc = null;
  try {
    const lockPath = join(tmp, 'watcher.pid.lock');
    const first = acquireDaemonLock(lockPath);
    assert.equal(first.acquired, true);
    first.release();

    holderProc = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { windowsHide: true });
    writeFileSync(lockPath, String(holderProc.pid), 'utf8');
    const second = acquireDaemonLock(lockPath);
    assert.equal(second.acquired, false, 'lock held by live node pid must reject concurrent daemon');
    assert.equal(second.existingPid, holderProc.pid);
    holderProc.kill();
    await new Promise((r) => holderProc.once('exit', r));
    holderProc = null;

    const third = acquireDaemonLock(lockPath);
    assert.equal(third.acquired, true, 'dead holder lock must be reclaimed cleanly');
    third.release();

    const resetMs = Date.parse('2026-12-03T10:00:00Z');
    const prevLow = {
      pools: {
        gemini: {
          '5h': { fraction: 0.25, resetTimeMs: resetMs, lastAt: resetMs - 1_800_000 },
          weekly: { fraction: 0.8, resetTimeMs: resetMs + 86_400_000, lastAt: resetMs - 1_800_000 },
        },
        claude: { '5h': null, weekly: null },
      },
      emittedKeys: [],
    };
    const freshStillLow = {
      gemini: {
        '5h': { fraction: 0.25, resetTimeMs: resetMs, lastAt: resetMs + 60_000 },
        weekly: { fraction: 0.8, resetTimeMs: resetMs + 86_400_000, lastAt: resetMs + 60_000 },
      },
      claude: { '5h': null, weekly: null },
    };
    assert.equal(
      evaluateQuotaTransitions(prevLow, freshStillLow, resetMs + 120_000).alerts.length,
      0,
      'fresh post-reset sample still below 0.95 must not fire time-only false alert',
    );
    assert.equal(
      evaluateQuotaTransitions(prevLow, { gemini: { ...prevLow.pools.gemini }, claude: { '5h': null, weekly: null } }, resetMs + 13 * 3_600_000).alerts.length,
      0,
      'stale window >12h past resetTimeMs must not fire false offline alert',
    );

    const missingQuotaSrc = getQuotaSourceStatus(join(tmp, 'missing-quota-samples.json'));
    assert.equal(missingQuotaSrc.available, false);
    assert.equal(missingQuotaSrc.source, 'agy-powertools');
    const samplesPath = join(tmp, 'quota-samples.json');
    const statePath = join(tmp, 'quota-state.json');
    writeFileSync(samplesPath, JSON.stringify([
      { id: 'a::gemini-5h', resetTimeMs: resetMs, lastAt: resetMs - 60_000, checkpoints: [{ fraction: 0.25, atMs: resetMs - 60_000 }] },
      { id: 'a::gemini-weekly', resetTimeMs: resetMs + 86_400_000, lastAt: resetMs - 60_000, checkpoints: [{ fraction: 0.8, atMs: resetMs - 60_000 }] },
    ]));
    pollQuotaStateShared({ samplesPath, statePath, nowMs: resetMs - 30_000, locale: 'en' });
    writeFileSync(samplesPath, JSON.stringify([
      { id: 'a::gemini-5h', resetTimeMs: resetMs + 5 * 3_600_000, lastAt: resetMs + 10_000, checkpoints: [{ fraction: 1.0, atMs: resetMs + 10_000 }] },
      { id: 'a::gemini-weekly', resetTimeMs: resetMs + 86_400_000, lastAt: resetMs + 10_000, checkpoints: [{ fraction: 0.8, atMs: resetMs + 10_000 }] },
    ]));
    const firstPoll = pollQuotaStateShared({ samplesPath, statePath, nowMs: resetMs + 20_000, locale: 'en' });
    const secondPoll = pollQuotaStateShared({ samplesPath, statePath, nowMs: resetMs + 25_000, locale: 'en' });
    assert.equal(firstPoll.alerts.length, 1);
    assert.equal(secondPoll.alerts.length, 0, 'shared state lock must deduplicate across pollers');

    const vbs = buildStartupVbsContent('C:\\path\\to\\quotaWatcher.mjs');
    assert.ok(vbs.includes(`"${process.execPath}"`), 'startup VBS must quote absolute Node executable path');
  } finally {
    try { holderProc?.kill(); } catch {}
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('keyMonitor enforces foreground process allowlist and server disables global monitor by default', async () => {
  assert.ok(DEFAULT_ALLOWED_FOREGROUND_PROCESSES.includes('antigravity'));
  assert.ok(DEFAULT_ALLOWED_FOREGROUND_PROCESSES.includes('code'));
  const km = createKeyMonitor({ enabled: false });
  assert.equal(km.getStatus().enabled, false);
  assert.equal(km.getStatus().active, false);
  const kmSrc = readFileSync(join(process.cwd(), 'sidecar', 'keyMonitor.mjs'), 'utf8');
  assert.ok(kmSrc.includes('GetForegroundWindow'));
  assert.ok(kmSrc.includes('ProcessName'));

  const prevEnv = process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR;
  delete process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR;
  const tmpData = mkdtempSync(join(tmpdir(), 'gcp-km-def-'));
  try {
    const srv = await startSidecarServer({ port: 0, token: 'km-check', dataDir: tmpData, enableNativeOverlayHost: false });
    try {
      const serverSrc = readFileSync(join(process.cwd(), 'sidecar', 'server.mjs'), 'utf8');
      assert.ok(serverSrc.includes("GCP_ENABLE_GLOBAL_KEY_MONITOR === '1'"));
    } finally {
      await srv.close();
    }
  } finally {
    if (prevEnv !== undefined) process.env.GCP_ENABLE_GLOBAL_KEY_MONITOR = prevEnv;
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test('live2dRig prioritizes squashAnchorY, floatingOverlay & extension uphold cleanup contracts', () => {
  const rigSrc = [
    'live2dRigCore.js',
    'live2dRigDeform.js',
    'live2dRigBackends.js',
    'live2dRig.js',
  ].map((f) => readFileSync(join(process.cwd(), 'media', f), 'utf8')).join('\n');
  assert.ok(rigSrc.includes('geom.squashAnchorY ?? geom.squashBottomY ?? geom.deskCutY ?? 920'));

  const overlaySrc = [
    'floatingOverlayOwnerQuotaUi.js',
    'floatingOverlayTodoUi.js',
    'floatingOverlayRoadmapUi.js',
    'floatingOverlayRoam.js',
    'floatingOverlayHands.js',
    'floatingOverlayProps.js',
    'floatingOverlayMenuUi.js',
    'floatingOverlay.js',
  ].map((f) => readFileSync(join(process.cwd(), 'media', f), 'utf8')).join('\n');
  assert.ok(overlaySrc.includes('keyBubbles:'));
  assert.ok(overlaySrc.includes('expression:'));
  assert.ok(overlaySrc.includes('manualSqueeze: Boolean(INITIAL_STATE.squeezed)'));
  assert.equal(overlaySrc.includes('starry-academy'), false, 'dead starry-academy branches must be removed');
  assert.equal(overlaySrc.includes('zzzEl.innerHTML'), false, 'zzz must not rebuild innerHTML every frame');
  assert.ok(overlaySrc.includes('clearTimeout(todoFeedbackTimer)'));
  assert.ok(overlaySrc.includes('clearTimeout(statusBootTimer)'));

  const extSrc = readFileSync(join(process.cwd(), 'src', 'extension.ts'), 'utf8');
  assert.ok(extSrc.includes('connect-src http://127.0.0.1:*'));
  assert.ok(extSrc.includes("webview.postMessage({ type: 'init', version: 1 })"));
  assert.ok(extSrc.includes('event.reason !== undefined'));
});

test('bootstrap deduplicates atlas, guards hub path, and menuSpec v2 simplifies root', () => {
  const assets = loadOverlayAssets(join(process.cwd(), 'media'));
  const boot = buildOverlayBootstrapSource(assets, { skipEntrance: true });
  const jsonMatch = boot.match(/__GEMINI_CAT_BOOTSTRAP__\s*=\s*(\{[\s\S]*?\});\s*\n/);
  assert.ok(jsonMatch, 'bootstrap JSON assignment must exist');
  const payload = JSON.parse(jsonMatch[1]);
  assert.equal(payload.skins?.['grown-adult']?.atlasDataUrl, undefined, 'skins entry must not duplicate atlasDataUrl');
  assert.equal(payload.skins?.['grown-adult']?.manifest, undefined, 'skins entry must not duplicate manifest');
  assert.ok(payload.sharedRules?.hubPathPattern, 'sharedRules must be embedded in bootstrap');
  assert.ok(boot.includes('hubPathPattern'), 'bootstrap IIFE must guard injection with hubPathPattern');
  assert.equal(payload.menuSpec?.version, 2, 'menuSpec must be v2');
  const rootIds = (payload.menuSpec.root || []).map((e) => e.id).filter(Boolean);
  for (const id of ['scalePreset', 'lock', 'advanced', 'privacy']) {
    assert.ok(rootIds.includes(id), `menuSpec root must include ${id}`);
  }
});

test('deriveAgentState detects waiting_approval, running_tool, error, done, and idle', () => {
  const tmpBrain = mkdtempSync(join(tmpdir(), 'gcp-agent-state-'));
  const tmpEmpty = mkdtempSync(join(tmpdir(), 'gcp-agent-empty-'));
  try {
    const cid = 'conv-test-12345';
    const logsDir = join(tmpBrain, cid, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const transcriptPath = join(logsDir, 'transcript.jsonl');
    const nowMs = Date.now();
    const nowIso = new Date(nowMs - 1000).toISOString();

    writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, tool_calls: [{ name: 'ask_question', args: { question: 'Proceed?' } }] }) + '\n',
      'utf8',
    );
    const waitSt = deriveAgentState(tmpBrain, {}, { nowMs });
    assert.equal(waitSt.state, 'waiting_approval');
    assert.equal(waitSt.conversationId, cid);
    assert.equal(waitSt.toolName, 'ask_question');

    writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: nowIso, tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo hi' } }] }) + '\n',
      'utf8',
    );
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs }).state, 'running_tool');

    assert.equal(
      deriveAgentState(tmpEmpty, { lastEvent: { status: 'error', terminationReason: 'timeout', completedAtMs: nowMs - 1000, conversationId: cid } }, { nowMs }).state,
      'error',
    );
    assert.equal(
      deriveAgentState(tmpEmpty, { lastEvent: { status: 'ok', completedAtMs: nowMs - 1000, conversationId: cid } }, { nowMs }).state,
      'done',
    );
    assert.equal(deriveAgentState(tmpEmpty, {}, { nowMs }).state, 'idle');

    // Waiting approval and running tool must NOT decay to idle after 61s/120s.
    writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date(nowMs - 1_000).toISOString(), tool_calls: [{ name: 'ask_question', args: { question: 'Proceed?' } }] }) + '\n',
      'utf8',
    );
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs }).state, 'waiting_approval');
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs: nowMs + 60_000 }).state, 'waiting_approval');
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs: nowMs + 61_000 }).state, 'waiting_approval');
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs: nowMs + 120_000 }).state, 'waiting_approval');

    writeFileSync(
      transcriptPath,
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date(nowMs - 1_000).toISOString(), tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 120' } }] }) + '\n',
      'utf8',
    );
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs: nowMs + 61_000 }).state, 'running_tool');
    assert.equal(deriveAgentState(tmpBrain, {}, { nowMs: nowMs + 120_000 }).state, 'running_tool');

    // Concurrent sessions A and B: session A must never display session B's completion info.
    const cidA = 'conv-session-A';
    const cidB = 'conv-session-B';
    const logsA = join(tmpBrain, cidA, '.system_generated', 'logs');
    const logsB = join(tmpBrain, cidB, '.system_generated', 'logs');
    mkdirSync(logsA, { recursive: true });
    mkdirSync(logsB, { recursive: true });
    // Write B first so A deterministically has >= B mtimeMs across filesystems.
    writeFileSync(
      join(logsB, 'transcript.jsonl'),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date(nowMs - 5_000).toISOString(), content: 'Done with B' }) + '\n',
      'utf8',
    );
    writeFileSync(
      join(logsA, 'transcript.jsonl'),
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date(nowMs - 2_000).toISOString(), content: 'Working on A' }) + '\n',
      'utf8',
    );
    const taskDataB = {
      lastEvent: {
        conversationId: cidB,
        status: 'ok',
        taskTitle: 'Task from Session B',
        completedAtMs: nowMs - 1_000,
      },
      history: [],
    };
    const stateA = deriveAgentState(tmpBrain, taskDataB, { nowMs, conversationId: cidA });
    assert.notEqual(stateA.state, 'done');
    assert.equal(stateA.conversationId, cidA);
    assert.notEqual(stateA.detail, 'Task from Session B');

    // Without explicit conversationId, the latest active transcript (A) also must not adopt B's completion detail.
    const stateDefault = deriveAgentState(tmpBrain, taskDataB, { nowMs });
    assert.equal(stateDefault.conversationId, cidA);
    assert.notEqual(stateDefault.state, 'done');
    assert.notEqual(stateDefault.detail, 'Task from Session B');
  } finally {
    rmSync(tmpBrain, { recursive: true, force: true });
    rmSync(tmpEmpty, { recursive: true, force: true });
  }
});

test('Focus Mode, Companion Ranks, fullscreen menu entry, and desktop pet autostart option work end-to-end', async () => {
  // 1) menuSpec exposes focusMode (root) and autoHideFullscreen (desktop-only in advanced)
  const menuSpec = JSON.parse(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));
  const focusItem = menuSpec.root.find((x) => x.id === 'focusMode');
  assert.ok(focusItem, 'focusMode must be in menuSpec.root');
  assert.equal(focusItem.key, 'Ctrl+Alt+Shift+D');
  const advFolder = menuSpec.root.find((x) => x.id === 'advanced');
  const fsItem = advFolder.items.find((x) => x.id === 'autoHideFullscreen');
  assert.ok(fsItem, 'autoHideFullscreen must be in advanced folder');
  assert.equal(fsItem.only, 'desktop');

  // 2) sanitizeOverlayStatePatch preserves focusMode and companionRankSeen
  const clean = sanitizeOverlayStatePatch({
    focusMode: true,
    companionRankSeen: 3,
    locked: false,
    unknownKey: 'dropped',
  });
  assert.equal(clean.focusMode, true);
  assert.equal(clean.companionRankSeen, 3);
  assert.equal(clean.locked, false);
  assert.equal(Object.hasOwn(clean, 'unknownKey'), false);

  // 3) floatingOverlay.js includes COMPANION_RANKS (SSOT from sharedRules.json), resolveCompanionRank, and focusMode guards
  const overlayJs = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  assert.ok(overlayJs.includes('const COMPANION_RANKS =') && overlayJs.includes('_rankCfg.tiers'));
  assert.ok(overlayJs.includes('function resolveCompanionRank('));
  assert.ok(overlayJs.includes('if (state.focusMode && !(opts && opts.force)) return;'));
  assert.ok(overlayJs.includes("if (k === 'D')"));

  // 4) installStartup / uninstallStartup support optional desktop pet VBS without touching real Startup folder
  const { installStartup, buildPetStartupVbsContent } = await import('../scripts/install-startup.mjs');
  const { uninstallStartup } = await import('../scripts/uninstall-startup.mjs');
  const tmpStartup = mkdtempSync(join(tmpdir(), 'gcp-startup-test-'));
  try {
    const watcherVbs = join(tmpStartup, 'GeminiCatQuotaWatcher.vbs');
    const petVbs = join(tmpStartup, 'GeminiCatDesktopPet.vbs');
    const fakePetScript = join(tmpStartup, 'gemini_cat_pet.py');
    writeFileSync(fakePetScript, '# test stub\n', 'utf8');

    const installed = installStartup({
      vbsPath: watcherVbs,
      watcherScriptPath: join(tmpStartup, 'quotaWatcher.mjs'),
      includePet: true,
      petVbsPath: petVbs,
      petScriptPath: fakePetScript,
    });
    assert.equal(installed.watcherInstalled, true);
    assert.equal(installed.petInstalled, true);
    assert.equal(installed.petExists, true);
    assert.equal(existsSync(watcherVbs), true);
    assert.equal(existsSync(petVbs), true);
    const petVbsText = readFileSync(petVbs, 'utf8');
    assert.ok(petVbsText.includes('pythonw.exe'));
    assert.ok(petVbsText.includes('gemini_cat_pet.py'));
    assert.ok(buildPetStartupVbsContent(fakePetScript).includes('WshShell.Run'));

    const removed = uninstallStartup(watcherVbs, { includePet: true, petVbsPath: petVbs });
    assert.equal(removed.removed, true);
    assert.equal(removed.petRemoved, true);
    assert.equal(existsSync(watcherVbs), false);
    assert.equal(existsSync(petVbs), false);
  } finally {
    rmSync(tmpStartup, { recursive: true, force: true });
  }
});

test('Wardrobe outfit manifest, state sanitization, and nested /media/ route work safely', async () => {
  const cleanJk = sanitizeOverlayStatePatch({ outfit: 'starry-jk', autoIdleRoam: false, autoComposerRoam: true });
  assert.equal(cleanJk.outfit, 'starry-jk');
  assert.equal(cleanJk.autoIdleRoam, false);
  assert.equal(cleanJk.autoComposerRoam, true);
  const cleanBad = sanitizeOverlayStatePatch({ outfit: '../evil' });
  assert.equal(cleanBad.outfit, 'starry-dress');

  const assets = loadOverlayAssets(join(process.cwd(), 'media'));
  assert.ok(assets.outfitManifest && Array.isArray(assets.outfitManifest.outfits));
  const dress = assets.outfitManifest.outfits.find((o) => o.id === 'starry-dress');
  const jk = assets.outfitManifest.outfits.find((o) => o.id === 'starry-jk');
  assert.ok(dress && dress.portraitUrl, 'starry-dress portraitUrl must be set');
  assert.ok(jk && jk.portraitUrl, 'starry-jk portraitUrl must be set');
  assert.equal(Object.keys(dress.seatedActions || {}).length, 17);
  assert.ok(Object.keys(dress.roamFrames || {}).length >= 7);

  const tmpData = mkdtempSync(join(tmpdir(), 'gcp-media-srv-'));
  const srv = await startSidecarServer({
    port: 0,
    mediaDir: join(process.cwd(), 'media'),
    dataDir: tmpData,
    enableGlobalKeyMonitor: false,
    enableTaskWatcher: false,
    enableOwnerStyleWatcher: false,
    enableNativeOverlay: false,
    token: 'test-token',
  });
  try {
    const port = srv.port;
    const okRes = await fetch(`http://127.0.0.1:${port}/media/actions/starry-dress/pose_sip_tea.webp`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get('content-type'), 'image/webp');
    const buf = Buffer.from(await okRes.arrayBuffer());
    assert.ok(buf.length > 10_000);

    const travRes = await fetch(`http://127.0.0.1:${port}/media/actions/../server.mjs`);
    assert.equal(travRes.status, 404);
    const dirRes = await fetch(`http://127.0.0.1:${port}/media/actions`);
    assert.equal(dirRes.status, 404);
  } finally {
    await srv.close();
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test('floatingOverlayRoam enforces outfit guard, 4-step ground return, and distance-coupled stride', () => {
  const roamSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayRoam.js'), 'utf8');
  const g = { __GeminiCatOverlayParts: {} };
  vm.runInNewContext(roamSrc, { globalThis: g, window: g, document: { activeElement: null, querySelectorAll: () => [] }, NodeFilter: { SHOW_TEXT: 4 } });
  const createRoamController = g.__GeminiCatOverlayParts.createRoamController;
  assert.equal(typeof createRoamController, 'function');

  let fallbackWord = null;
  let hasFull = false;
  const sim = {
    t: 10, roamPhase: 'none', roamElapsed: 0, roamPlan: null, roamWord: '', roamReply: '',
    roamTarget: null, roamFootprints: [], roamStartCenter: null, roamPerchCenter: null,
    roamLastAt: 0, roamBurstKeys: 0, roamBurstWindowStart: 0, lastActivityAt: 0,
    asleepInCorner: false, entranceActive: false,
  };
  const ctx = {
    root: { innerWidth: 1280, innerHeight: 800, getComputedStyle: () => ({}) },
    HOST_ID: 'gcp-host',
    hostEl: { contains: () => false },
    stageWrap: { getBoundingClientRect: () => ({ left: 1000, top: 520, width: 250, height: 224 }) },
    roamWrap: { style: {} },
    state: { squeezed: false, framing: 'half', scale: 1, outfit: 'starry-jk' },
    sim,
    activeManifest: {},
    ROAM_BOX_SIZE: 252,
    STOP_WORDS: new Set(),
    ROAM_ACTION_SPECS: [{ id: 'roam_inspect', holdSec: 3, zh: 'ok', en: 'ok' }],
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    lerp: (a, b, t) => a + (b - a) * t,
    easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2),
    smoothStep: (t) => t * t * (3 - 2 * t),
    getLocale: () => 'zh',
    pickAgeQuote: () => 'hi',
    hasFullRoamSprites: () => hasFull,
    isHybridV6Manifest: () => true,
    canUseRoamFrame: () => hasFull,
    skipEntrance: () => {},
    toggleStatsPopover: () => {},
    logSwallowed: () => {},
    onNoRoamFallback: (w) => { fallbackWord = w; },
  };
  const ctrl = createRoamController(ctx);
  assert.equal(ctrl.triggerComposerRoam(true, '修复'), false);
  assert.equal(fallbackWord, '修复');
  assert.equal(sim.roamPhase, 'none');

  hasFull = true;
  ctx.state.outfit = 'starry-dress';
  assert.equal(ctrl.triggerComposerRoam(true, '修复'), true);
  const p = sim.roamPlan;
  assert.ok(p.t10 > p.t9 && p.t9 > p.t8 && p.t8 > p.t7 && p.t7 > p.t6);
  const crawl = ctrl.getRoamStateAtElapsed((p.t6 + p.t7) * 0.5, p);
  const turnHold = ctrl.getRoamStateAtElapsed((p.t7 + p.t8) * 0.5, p);
  const walkA = ctrl.getRoamStateAtElapsed(p.t8 + (p.t9 - p.t8) * 0.3, p);
  const walkB = ctrl.getRoamStateAtElapsed(p.t8 + (p.t9 - p.t8) * 0.7, p);
  const enter = ctrl.getRoamStateAtElapsed((p.t9 + p.t10) * 0.5, p);
  assert.equal(crawl.phase, 'return_crawl_down');
  assert.equal(crawl.center[0], p.wordPerchCenter[0], 'return_crawl_down must descend straight down');
  assert.equal(crawl.backFacing, true);
  assert.equal(turnHold.phase, 'return_turn_hold');
  assert.equal(turnHold.holdWord, true);
  assert.equal(walkA.phase, 'return_walk');
  assert.equal(walkA.center[1], p.groundY);
  assert.equal(walkB.center[1], p.groundY);
  assert.ok(Math.abs(walkA.walkPhase - (Math.abs(walkA.center[0] - p.wordPerchCenter[0]) / 66) * Math.PI) < 1e-6);
  assert.ok(walkB.walkPhase > walkA.walkPhase);
  assert.equal(enter.phase, 'return_enter');
});

test('privacy notice shows only on first install and persists across reloads without multi-tab clobber', () => {
  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  const petSrc = readFileSync(join(process.cwd(), 'desktop', 'gemini_cat_pet.py'), 'utf8');

  // Overlay & desktop boot guards must depend only on first-install shown flag (not version bumps).
  assert.ok(overlaySrc.includes('if ((!SKIP_ENTRANCE_BOOT || FORCE_ONBOARDING_BOOT) && !state.onboardingDismissed && !state.privacyNoticeShown) {\n    showOnboardingGuide();\n  }'));
  assert.ok(!overlaySrc.includes('Number(state.privacyNoticeVersion || 0) < _pver'));
  assert.ok(petSrc.includes('if self.enable_global_hooks and not st.get("privacy_notice_shown"):'));
  assert.ok(!petSrc.includes('privacy_notice_version") or 0) <'));

  // saveState must forward privacyNoticeShown/Version ONLY when explicitly patched (no multi-tab clobber).
  const fnStart = overlaySrc.indexOf('function saveState(patch) {');
  const fnEnd = overlaySrc.indexOf('\n  if (needsSkinMigration || needsScaleMigration)', fnStart);
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'saveState function bounds must be found');
  const posted = [];
  const state = {
    x: 0, y: 0, scale: 1, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true,
    scale09Migrated: true, scale110Migrated: true, skin: 'grown-adult', outfit: 'starry-dress',
    autoIdleRoam: true, framing: 'full', keyHudMode: 'desk', locked: false, focusMode: false,
    companionRankSeen: 1, autoSqueeze: true, autoComposerRoam: true, manualSqueeze: false,
    expressionOverride: 'auto', sceneOverride: 'auto', milestoneOverride: null, showKeyBubbles: true,
    showKeyHeatmap: true, lastFishMilestoneTier: 0, mouseTracking: true, sfxEnabled: false,
    language: 'zh', catgirlWelcome: true, dismissedTodoFingerprints: [],
    privacyNoticeShown: false, privacyNoticeVersion: 0,
  };
  const noop = () => {};
  assert.ok(overlaySrc.includes('function getSpeedUnit()'), 'getSpeedUnit must be hoisted to avoid TDZ when saveState runs at boot');
  const saveState = vm.runInNewContext(`(${overlaySrc.slice(fnStart, fnEnd)})`, {
    state,
    sim: null,
    getSpeedUnit: () => (state.speedUnit === 'cpm' ? 'cpm' : 'wpm'),
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    postToHost: (msg) => posted.push(msg),
    toggleStatsPopover: noop,
    renderTodoBubble: noop,
    syncModalScrim: noop,
    privacyModalEl: { classList: { remove: noop } },
    ownerNoticeEl: { classList: { remove: noop } },
    aiConfirmEl: { classList: { remove: noop } },
    aiBackdropEl: { classList: { remove: noop } },
  });

  saveState({ x: 42 });
  assert.equal(Object.hasOwn(posted[0].patch, 'privacyNoticeShown'), false, 'unrelated save must not clobber privacyNoticeShown');
  assert.equal(Object.hasOwn(posted[0].patch, 'privacyNoticeVersion'), false, 'unrelated save must not clobber privacyNoticeVersion');

  saveState({ privacyNoticeShown: true, privacyNoticeVersion: 1 });
  assert.equal(posted[1].patch.privacyNoticeShown, true);
  assert.equal(posted[1].patch.privacyNoticeVersion, 1);

  const sanitized = sanitizeOverlayStatePatch(posted[1].patch);
  assert.equal(sanitized.privacyNoticeShown, true);
  assert.equal(sanitized.privacyNoticeVersion, 1);

  // Scrim and Escape dismissal must also mark the notice as shown.
  assert.ok(overlaySrc.includes('if (privacyWasOpen) {\n      saveState({ privacyNoticeShown: true, privacyNoticeVersion: Number(SHARED_RULES.privacyNoticeVersion || 1) });\n    }'));
  assert.ok(overlaySrc.includes("privacyModalEl.classList.remove('is-open');\n        syncDialogFocus(privacyModalEl, false);\n        saveState({ privacyNoticeShown: true, privacyNoticeVersion: Number(SHARED_RULES.privacyNoticeVersion || 1) });"));
});

test('ownerMachine verifies exact normalized hash, fails closed, matches Python constants, and leaks zero plaintext IDs', () => {
  const sampleFp = computeOwnerFingerprint({
    platform: ' WIN32 ',
    machineGuid: ' ABC-123 ',
    hostname: ' TestHost ',
    username: ' TestUser ',
  });
  const expectedSample = createHash('sha256')
    .update([OWNER_MACHINE_SALT, 'win32', 'abc-123', 'testhost', 'testuser'].join('|'), 'utf8')
    .digest('hex');
  assert.equal(sampleFp, expectedSample);
  assert.equal(computeOwnerFingerprint({ platform: 'win32', machineGuid: '', hostname: 'h', username: 'u' }), null);

  assert.equal(isOwnerMachine({ platform: 'darwin', readMachineGuid: () => 'x', hostname: 'h', username: 'u' }), false);
  assert.equal(isOwnerMachine({ platform: 'win32', readMachineGuid: () => { throw new Error('boom'); }, hostname: 'h', username: 'u' }), false);
  assert.equal(isOwnerMachine({ platform: 'win32', readMachineGuid: () => 'wrong-guid', hostname: 'wrong-host', username: 'wrong-user' }), false);
  assert.equal(isOwnerMachine({ platform: 'win32', readMachineGuid: () => '', hostname: 'h', username: 'u' }), false);

  if (process.platform === 'win32' && isOwnerMachine()) {
    const liveGuid = readWindowsMachineGuid();
    const liveHost = osHostname();
    const liveUser = osUserInfo().username;
    assert.equal(
      isOwnerMachine({ platform: 'win32', readMachineGuid: () => liveGuid, hostname: liveHost, username: liveUser }),
      true,
    );
    assert.equal(
      isOwnerMachine({ platform: 'win32', readMachineGuid: () => '00000000-0000-0000-0000-000000000000', hostname: liveHost, username: liveUser }),
      false,
    );
    assert.equal(
      isOwnerMachine({ platform: 'win32', readMachineGuid: () => liveGuid, hostname: `${liveHost}-other`, username: liveUser }),
      false,
    );
    assert.equal(
      isOwnerMachine({ platform: 'win32', readMachineGuid: () => liveGuid, hostname: liveHost, username: `${liveUser}-other` }),
      false,
    );
    const ownerModSrc = readFileSync(join(process.cwd(), 'sidecar', 'ownerMachine.mjs'), 'utf8').toLowerCase();
    for (const secretId of [liveGuid, liveHost, liveUser]) {
      if (secretId && secretId.length >= 3) {
        assert.equal(ownerModSrc.includes(secretId.toLowerCase()), false, 'ownerMachine.mjs must not contain plaintext machine IDs');
      }
    }
  }

  const pyOwnerPath = join(process.cwd(), 'desktop', 'pet_owner_machine.py');
  if (existsSync(pyOwnerPath)) {
    const pySrc = readFileSync(pyOwnerPath, 'utf8');
    assert.ok(pySrc.includes(`OWNER_MACHINE_SALT = "${OWNER_MACHINE_SALT}"`));
    assert.ok(pySrc.includes(`OWNER_MACHINE_HASH = "${OWNER_MACHINE_HASH}"`));
  }
});

test('server gates /api/debug/* with 401/403 (fail-closed) and 200 for verified owner only', async () => {
  const tmpNonOwner = mkdtempSync(join(tmpdir(), 'gcp-dbg-no-'));
  const tmpOwner = mkdtempSync(join(tmpdir(), 'gcp-dbg-ok-'));
  const prevDebugEnv = process.env.GCP_OWNER_DEBUG;
  process.env.GCP_OWNER_DEBUG = '1';
  let srvNo;
  let srvOk;
  try {
    srvNo = await startSidecarServer({ port: 0, token: 'tok-no', dataDir: tmpNonOwner, enableNativeOverlay: false, isOwnerMachine: false });
    const baseNo = `http://127.0.0.1:${srvNo.port}`;

    // 401 without token
    assert.equal((await fetch(`${baseNo}/api/debug/actions`)).status, 401);
    assert.equal((await fetch(`${baseNo}/api/debug/transition`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${baseNo}/api/debug/reset`, { method: 'POST' })).status, 401);

    // Non-owner with valid token: /api/state reports false, /api/debug/* returns 403
    const stNo = await (await fetch(`${baseNo}/api/state`, { headers: { 'X-Sidecar-Token': 'tok-no' } })).json();
    assert.equal(stNo.isOwnerMachine, false);
    const dbgNo = await fetch(`${baseNo}/api/debug/actions`, { headers: { 'X-Sidecar-Token': 'tok-no' } });
    assert.equal(dbgNo.status, 403);
    assert.equal((await dbgNo.json()).error, 'owner_machine_only');
    assert.equal((await fetch(`${baseNo}/api/debug/transition`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'tok-no', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'idle', to: 'pose_wave_hi' }),
    })).status, 403);
    assert.equal((await fetch(`${baseNo}/api/debug/reset`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'tok-no' },
    })).status, 403);

    // Owner via factory injection (no env bypass)
    srvOk = await startSidecarServer({ port: 0, token: 'tok-ok', dataDir: tmpOwner, enableNativeOverlay: false, isOwnerMachine: true });
    const baseOk = `http://127.0.0.1:${srvOk.port}`;
    const stOk = await (await fetch(`${baseOk}/api/state`, { headers: { 'X-Sidecar-Token': 'tok-ok' } })).json();
    assert.equal(stOk.isOwnerMachine, true);

    const actionsRes = await fetch(`${baseOk}/api/debug/actions`, { headers: { 'X-Sidecar-Token': 'tok-ok' } });
    assert.equal(actionsRes.status, 200);
    const actionsBody = await actionsRes.json();
    assert.equal(actionsBody.ok, true);
    assert.equal(actionsBody.actionTransitions?.version, 1);

    const badRes = await fetch(`${baseOk}/api/debug/transition`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'tok-ok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'bad id with spaces!', to: 'pose_wave_hi' }),
    });
    assert.equal(badRes.status, 400);

    const trRes = await fetch(`${baseOk}/api/debug/transition`, {
      method: 'POST',
      headers: { 'X-Sidecar-Token': 'tok-ok', 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'idle', to: 'pose_wave_hi', dwellMs: 800, speed: 0.5 }),
    });
    assert.equal(trRes.status, 200);
    const trBody = await trRes.json();
    assert.equal(trBody.ok, true);
    assert.equal(trBody.transition.from, 'idle');
    assert.equal(trBody.transition.to, 'pose_wave_hi');
    assert.equal(trBody.transition.speed, 0.5);

    const rstRes = await fetch(`${baseOk}/api/debug/reset`, { method: 'POST', headers: { 'X-Sidecar-Token': 'tok-ok' } });
    assert.equal(rstRes.status, 200);
    assert.equal((await rstRes.json()).reset, true);
  } finally {
    if (srvNo) await srvNo.close();
    if (srvOk) await srvOk.close();
    if (prevDebugEnv === undefined) delete process.env.GCP_OWNER_DEBUG;
    else process.env.GCP_OWNER_DEBUG = prevDebugEnv;
    rmSync(tmpNonOwner, { recursive: true, force: true });
    rmSync(tmpOwner, { recursive: true, force: true });
  }
});

test('keyMonitor uses PS 5.1-safe clock, double-newline stdin flush, and emits READY live on Windows', async () => {
  const kmSrc = readFileSync(join(process.cwd(), 'sidecar', 'keyMonitor.mjs'), 'utf8');
  assert.equal(kmSrc.includes('TickCount64'), false, 'PowerShell 5.1 does not have [Environment]::TickCount64');
  assert.ok(kmSrc.includes('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'));
  assert.ok(kmSrc.includes('proc.stdin.end(`${script}\\n\\n`'), 'PS 5.1 -Command - requires trailing blank line');

  if (process.platform === 'win32') {
    await new Promise((resolveDone, rejectDone) => {
      let settled = false;
      const km = createKeyMonitor({
        enabled: true,
        onStatus: (s) => {
          if (!settled && s.active) {
            settled = true;
            clearTimeout(timer);
            km.stop();
            resolveDone();
          }
        },
      });
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          const st = km.getStatus();
          km.stop();
          rejectDone(new Error(`keyMonitor did not reach READY: ${JSON.stringify(st)}`));
        }
      }, 8000);
      km.start();
    });
  }
});

test('actionTransitions.json, sharedRules, outfitManifest, and menuSpec maintain single-source integrity', () => {
  const tr = JSON.parse(readFileSync(join(process.cwd(), 'media', 'actionTransitions.json'), 'utf8'));
  const shared = JSON.parse(readFileSync(join(process.cwd(), 'media', 'sharedRules.json'), 'utf8'));
  const manifest = JSON.parse(readFileSync(join(process.cwd(), 'media', 'outfitManifest.json'), 'utf8'));
  const menu = JSON.parse(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));

  assert.equal(tr.version, 1);
  assert.equal(tr.swapContract?.swapMode, 'binary_peak');
  assert.equal(tr.swapContract?.forbidAlphaCrossfade, true);
  assert.equal(tr.roamActions.length, 11);
  assert.ok(tr.roamActions.some((r) => r.id === 'roam_wave'));
  const poseKeys = Object.keys(tr.poseProfiles);
  assert.equal(poseKeys.length, 17);

  // Pending image-generator art blocked on HTTP 429 (#14; starry-dress 100% complete after #54 Final Batch-5)
  const pending429RoamByOutfit = {
    'starry-dress': new Set(),
    'starry-jk': new Set(['roam_crawl_back-a', 'roam_crawl_back-b', 'roam_turn_hold']),
  };
  const pending429PosesByOutfit = {
    'starry-dress': new Set(),
    'starry-jk': new Set([
      'pose_look_left', 'pose_look_right', 'pose_catch_star', 'pose_slouch',
      'pose_peek_tilt', 'pose_peek_wink', 'pose_ear_radar', 'pose_count_stars', 'pose_double_blink',
    ]),
  };
  assert.ok(existsSync(join(process.cwd(), 'media', 'prop-stray-star.webp')), 'missing media/prop-stray-star.webp');
  for (const outfit of ['starry-dress', 'starry-jk']) {
    const skipRoam = pending429RoamByOutfit[outfit];
    const skipPoses = pending429PosesByOutfit[outfit];
    for (const pk of poseKeys) {
      if (skipPoses.has(pk)) continue;
      assert.ok(existsSync(join(process.cwd(), 'media', 'actions', outfit, `${pk}.webp`)), `missing ${outfit}/${pk}.webp`);
    }
    for (const ra of tr.roamActions) {
      if (skipRoam.has(ra.id)) continue;
      assert.ok(existsSync(join(process.cwd(), 'media', 'actions', outfit, `${ra.id}.webp`)), `missing ${outfit}/${ra.id}.webp`);
    }
  }
  for (const [cls, spec] of Object.entries(tr.transitionClasses)) {
    assert.equal(spec.swapMode, 'binary_peak', `transitionClasses.${cls} must use binary_peak`);
  }
  assert.deepEqual(tr.transitionClasses.outfit_switch, {
    totalMs: 200,
    anticipationMs: 85,
    overshootMs: 115,
    blinkMask: true,
    curtainAlpha: 0,
    vfx: 'none',
    swapMode: 'binary_peak',
  });

  assert.deepEqual(shared.atlasExpectedSizesByOutfit?.['starry-jk'], [2048, 1776]);
  const jk = manifest.outfits.find((o) => o.id === 'starry-jk');
  assert.equal(jk?.seatedActions?.pose_stretch_yawn?.drawScale, 1.06);
  const adv = menu.root.find((e) => e.id === 'advanced');
  const dbg = adv?.items?.find((e) => e.id === 'debugInspector');
  assert.ok(dbg && dbg.ownerOnly === true, 'debugInspector must be ownerOnly inside advanced folder');
});

test('overlay typing filter, fail-closed debug gate, zero-crossfade contract, heatmap, and WPM pill hold', () => {
  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  const menuUiSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayMenuUi.js'), 'utf8');
  const debugUiSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayDebugUi.js'), 'utf8');
  const propsSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayProps.js'), 'utf8');
  const handsSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayHands.js'), 'utf8');
  const deformSrc = readFileSync(join(process.cwd(), 'media', 'live2dRigDeform.js'), 'utf8');

  // 1) isSensitiveInputTarget allows benign contenteditable composers while blocking password/secret inputs
  const fnStart = overlaySrc.indexOf('function isSensitiveInputTarget(e) {');
  const fnEnd = overlaySrc.indexOf('\n  pillModeBtn.addEventListener(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const makeEl = (tag, attrs = {}, extra = {}) => ({
    tagName: tag,
    type: attrs.type || '',
    name: attrs.name || '',
    id: attrs.id || '',
    isContentEditable: Boolean(extra.isContentEditable),
    getAttribute: (k) => (Object.hasOwn(attrs, k) ? attrs[k] : null),
  });
  const isSensitive = vm.runInNewContext(`(${overlaySrc.slice(fnStart, fnEnd)})`, { document: { activeElement: null } });
  assert.equal(isSensitive({ target: makeEl('DIV', { contenteditable: 'true', role: 'combobox', 'aria-label': '消息输入框' }, { isContentEditable: true }) }), false);
  assert.equal(isSensitive({ target: makeEl('DIV', { contenteditable: 'true', class: 'ProseMirror' }, { isContentEditable: true }) }), false);
  assert.equal(isSensitive({ target: makeEl('INPUT', { type: 'password' }) }), true);
  assert.equal(isSensitive({ target: makeEl('INPUT', { type: 'text', name: 'api_key' }) }), true);
  assert.equal(isSensitive({ target: makeEl('INPUT', { type: 'text', autocomplete: 'cc-number' }) }), true);
  assert.equal(isSensitive({ target: makeEl('INPUT', { type: 'text', placeholder: 'Enter OTP code' }) }), true);
  assert.equal(isSensitive({ target: makeEl('TEXTAREA', { 'aria-label': 'Paste secret token' }) }), true);
  assert.equal(isSensitive({ target: makeEl('DIV', { contenteditable: 'true', 'data-sensitive': 'true' }, { isContentEditable: true }) }), true);

  // 2) Fail-closed owner gate (BOOT.debug / __GCP_DEBUG__ never leak into isOwnerMachine)
  assert.ok(overlaySrc.includes('let isOwnerMachine = false;'));
  assert.ok(!overlaySrc.includes('isOwnerMachine = Boolean(GCP_DEBUG_ENABLED'));
  assert.ok(menuUiSrc.includes('ownerOnly'));
  const dbgParts = {};
  vm.runInNewContext(debugUiSrc, { window: { __GeminiCatOverlayParts: dbgParts }, globalThis: { __GeminiCatOverlayParts: dbgParts } });
  const noopDbg = dbgParts.createDebugUi({ isOwnerMachine: () => false });
  assert.equal(noopDbg.isOpen(), false);
  assert.equal(typeof noopDbg.toggle, 'function');

  // 3) Zero-crossfade contracts
  assert.equal(deformSrc.includes('rawA * 1.18'), false);
  assert.equal(deformSrc.includes('1 - mgFade'), false);
  assert.equal(handsSrc.includes('mouseFade = clamp(1 - grabMix'), false);
  assert.equal(overlaySrc.includes('roamWrap.style.opacity = alpha'), false);

  // 4) Heatmap + CPM pill >= 1 + rail-right resting visibility
  assert.ok(propsSrc.includes('sampleBlueVioletHeat'));
  assert.ok(overlaySrc.includes('sampleBlueVioletHeat'));
  assert.ok(overlaySrc.includes('sim.currentCpm >= 1'));
  assert.ok(overlaySrc.includes('display:inline-flex'));
});

test('powertoolsUsage reads pricing/fx/usage/quota read-only, caches by stat, strips PII, and serves /api/powertools-usage', async () => {
  const tmpPt = mkdtempSync(join(tmpdir(), 'gcp-pt-usage-'));
  const tmpData = mkdtempSync(join(tmpdir(), 'gcp-pt-srv-'));
  let srv = null;
  try {
    // Missing dir fails safe
    const missing = loadPowertoolsUsageSnapshot({ dataDir: join(tmpPt, 'does-not-exist') });
    assert.equal(missing.available, false);
    assert.equal(missing.lastRun, null);
    assert.ok(missing.error);

    const pricing = {
      status: 'live',
      checkedAt: '2026-12-20T00:00:00Z',
      rates: [
        { model: 'gemini-helium', input: 1.5, output: 7.5, cache: 0.075 },
        { model: 'gemini-4-neon', input: 3, output: 15, cache: 0.15 },
        { model: 'gemini-4-argon', input: 2, output: 10, cache: 0.1, until: '2026-12-01', next: { input: 4, output: 20, cache: 0.2 } },
      ],
    };
    writeFileSync(join(tmpPt, 'pricing.json'), JSON.stringify(pricing), 'utf8');
    writeFileSync(join(tmpPt, 'fx-rate.json'), JSON.stringify({ usdToCny: 7.0, updatedAt: 1796641271670 }), 'utf8');
    writeFileSync(join(tmpPt, 'quota-snapshots.json'), JSON.stringify({
      'secret@example.com': {
        email: 'secret@example.com',
        observedAt: 1798283216468,
        buckets: [
          { groupKey: 'gemini', bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.9, remainingPercent: 90, resetTimeMs: null },
          { groupKey: 'gemini', bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.35, remainingPercent: 35, resetTimeMs: 1798341154000 },
        ],
      },
    }), 'utf8');

    const nowMs = Date.parse('2026-12-26T12:00:00Z');
    const history = [
      {
        id: 'err-run',
        conversationId: 'conv-a',
        timestampMs: nowMs + 1000,
        model: 'Gemini Helium (XHigh)',
        responseModel: 'gemini-4-helium',
        inputTokens: 100,
        outputTokens: 50,
        cacheReadTokens: 0,
        status: 'error',
      },
      {
        id: 'ok-latest',
        conversationId: 'conv-a',
        stepIndex: 4,
        timestampMs: nowMs,
        model: 'Gemini Helium (XHigh)',
        responseModel: 'gemini-4-helium',
        inputTokens: 100000,
        cacheReadTokens: 1000000,
        outputTokens: 10000,
        thinkingTokens: 6000,
        responseTokens: 4000,
        status: 'success',
        source: 'app',
      },
      {
        id: 'ok-orch',
        conversationId: 'conv-a',
        stepIndex: 3,
        timestampMs: nowMs - 5000,
        model: 'Orchestrator (Neon)',
        responseModel: '',
        inputTokens: 10000,
        cacheReadTokens: 0,
        outputTokens: 1000,
        status: 'success',
        source: 'app',
      },
    ];
    writeFileSync(join(tmpPt, 'usage-history-cache.json'), JSON.stringify(history), 'utf8');

    // Date rollover check (argon after 2026-12-01 uses next rates)
    const argonAfter = resolvePricingRate(pricing, { responseModel: 'gemini-4-argon', timestampMs: nowMs });
    assert.equal(argonAfter?.input, 4);
    assert.equal(argonAfter?.output, 20);
    const orchRate = resolvePricingRate(pricing, { model: 'Orchestrator (Neon)', responseModel: '', timestampMs: nowMs });
    assert.equal(orchRate?.model, 'gemini-4-neon');

    // Direct cost math: thinkingTokens must NOT double-count into totalTokens/output cost
    const costCheck = computeInvocationCost(history[1], pricing, 7.0, nowMs);
    assert.equal(costCheck.totalTokens, 1_110_000);
    assert.equal(costCheck.thinkingTokens, 6000);
    assert.equal(costCheck.usdCost, 0.3); // 0.15 + 0.075 + 0.075
    assert.equal(costCheck.cnyCost, 2.1);

    let fakeNow = nowMs;
    const reader = createPowertoolsUsageReader({ dataDir: tmpPt, minReloadIntervalMs: 5000, now: () => fakeNow });
    const snap = reader.getSnapshot();
    assert.equal(snap.available, true);
    assert.equal(snap.lastRun.id, 'ok-latest');
    assert.equal(snap.lastRun.pricingModel, 'gemini-helium');
    assert.equal(snap.lastRun.usdCost, 0.3);
    assert.equal(snap.lastRun.cnyCost, 2.1);
    assert.equal(snap.todaySummary.runCount, 2);
    assert.equal(snap.quota?.gemini?.weekly?.percent, 35);
    assert.equal(/secret@example\.com/.test(JSON.stringify(snap)), false, 'must strip email PII');

    // Throttle check: mutating cache before 5s returns cached snapshot
    writeFileSync(join(tmpPt, 'usage-history-cache.json'), 'CORRUPT', 'utf8');
    fakeNow += 1000;
    assert.equal(reader.getSnapshot().lastRun.id, 'ok-latest');
    fakeNow += 5000;
    const corrupt = reader.getSnapshot();
    assert.equal(corrupt.available, false);
    assert.equal(corrupt.lastRun, null);

    // Restore valid cache and check HTTP endpoints
    writeFileSync(join(tmpPt, 'usage-history-cache.json'), JSON.stringify(history), 'utf8');
    srv = await startSidecarServer({ port: 0, token: 'tok-pt', dataDir: tmpData, agyPowertoolsDataDir: tmpPt });
    const base = `http://127.0.0.1:${srv.port}`;
    assert.equal((await fetch(`${base}/api/powertools-usage`)).status, 401);
    const ptRes = await fetch(`${base}/api/powertools-usage`, { headers: { 'X-Sidecar-Token': 'tok-pt' } });
    assert.equal(ptRes.status, 200);
    const ptJson = await ptRes.json();
    assert.equal(ptJson.ok, true);
    assert.equal(ptJson.lastRun?.id, 'ok-latest');
    const stJson = await (await fetch(`${base}/api/state`, { headers: { 'X-Sidecar-Token': 'tok-pt' } })).json();
    assert.equal(stJson.lastRunUsage?.lastRun?.id, 'ok-latest');
  } finally {
    if (srv) await srv.close();
    rmSync(tmpPt, { recursive: true, force: true });
    rmSync(tmpData, { recursive: true, force: true });
  }
});

test('overlay-r2 regressions: zero outfit curtain, Prism zero-SVG & owner gate, 103/104-key parity, 0.0px hair root seam, and .pools unwrap', () => {
  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  const prismSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayPrismMenu.js'), 'utf8');
  const quotaUiSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayOwnerQuotaUi.js'), 'utf8');
  const rigCoreSrc = readFileSync(join(process.cwd(), 'media', 'live2dRigCore.js'), 'utf8');
  const rigDeformSrc = readFileSync(join(process.cwd(), 'media', 'live2dRigDeform.js'), 'utf8');
  const qaSrc = readFileSync(join(process.cwd(), 'scripts', 'qa_capture_overlay.mjs'), 'utf8');

  // 1) Zero outfit-switch flash curtain + QA harness loads floatingOverlayPrismMenu.js
  assert.equal(overlaySrc.includes('gcp-outfit-curtain'), false);
  assert.equal(overlaySrc.includes('curtainAlpha'), false);
  assert.ok(qaSrc.includes('/media/floatingOverlayPrismMenu.js'), 'qa_capture_overlay.mjs must load floatingOverlayPrismMenu.js');

  // 2) Prism control panel has zero inline <svg> and gates Debug triggers on ctx.isOwnerMachine() === true
  assert.equal(/<svg/i.test(prismSrc), false, 'floatingOverlayPrismMenu.js must contain zero inline <svg>');
  const ownerGateCount = (prismSrc.match(/ctx\.isOwnerMachine\s*&&\s*ctx\.isOwnerMachine\(\)\s*===\s*true/g) || []).length;
  assert.ok(ownerGateCount >= 3, 'Prism header, tile, and footer Debug triggers must be owner-gated');
  for (const label of ['调试', '动作调试台']) {
    const idx = prismSrc.indexOf(label);
    assert.ok(idx > 0, `Prism must include ${label}`);
    const preceding = prismSrc.slice(Math.max(0, idx - 220), idx);
    assert.ok(preceding.includes('isOwnerMachine() === true'), `${label} must sit inside owner gate`);
  }

  // 3) EXTENDED_KEYS_103 matches sidecar/keyMonitor.mjs 1:1 & normalizeDeskKeysList handles real v3 manifests
  const extStart = overlaySrc.indexOf('const EXTENDED_KEYS_103 = [');
  const extEnd = overlaySrc.indexOf('];', extStart) + 2;
  assert.ok(extStart > 0 && extEnd > extStart);
  const overlayExtCodes = [...vm.runInNewContext(`${overlaySrc.slice(extStart, extEnd)}; EXTENDED_KEYS_103;`)];
  assert.deepEqual(overlayExtCodes, EXTENDED_KEYS.map((k) => k.code));

  const canonStart = overlaySrc.indexOf('const TOTAL_KB_UNITS =');
  const normEnd = overlaySrc.indexOf('\n  let DESK_KEYS =', canonStart);
  assert.ok(canonStart > 0 && normEnd > canonStart);
  const normalizeDeskKeysList = vm.runInNewContext(
    `${overlaySrc.slice(canonStart, normEnd)}; normalizeDeskKeysList;`,
  );
  for (const [file, globalName] of [
    ['catRigManifest.js', 'GeminiCatRigManifest'],
    ['catRigManifestJk.js', 'GeminiCatRigManifestJk'],
  ]) {
    const manifest = extractBalancedJsonObject(readFileSync(join(process.cwd(), 'media', file), 'utf8'), globalName);
    const keys = normalizeDeskKeysList(manifest.geometry?.deskKeys104);
    assert.equal(keys.length, 74, `${file} deskKeys104 must normalize to 74 compact keys`);
    const space = keys.find((k) => k.code === 'Space');
    assert.equal(space?.side, 'space');
    assert.equal(space?.label, 'Space');
    assert.ok(keys.some((k) => k.code === 'Enter') && keys.some((k) => k.code === 'Escape'));
  }

  // 4) Unified hair skeleton keeps 0.0px root seam between hair_back (-0.2) and head_base (0.24)
  const rigParts = {};
  const rigGlobal = { __GeminiCatRigParts: rigParts };
  vm.runInNewContext(rigCoreSrc, { globalThis: rigGlobal, window: rigGlobal, Math, Number, Array, Object, Boolean });
  vm.runInNewContext(rigDeformSrc, { globalThis: rigGlobal, window: rigGlobal, Math, Number, Array, Object, Boolean });
  const core = rigGlobal.__GeminiCatRigCore;
  const adultManifest = extractBalancedJsonObject(readFileSync(join(process.cwd(), 'media', 'catRigManifest.js'), 'utf8'), 'GeminiCatRigManifest');
  const hairGeom = adultManifest.geometry?.hairGeometry || adultManifest.hairGeometry;
  const rootX = Number(hairGeom?.crownPivot?.[0] ?? 500);
  const rootY = Number(hairGeom?.rootY ?? hairGeom?.yBands?.crown ?? 159);
  const mkMesh = () => ({ vxCount: 1, basePos: new Float32Array([rootX, rootY]), curPos: new Float32Array([0, 0]) });
  const hbMesh = mkMesh();
  const headMesh = mkMesh();
  const layerDepths = { ...core.DEFAULT_LAYER_DEPTHS, ...(adultManifest.layerDepths || {}) };
  const rigCtx = {
    BASE_W: 1024,
    EXPR_LAYERS: core.EXPR_LAYERS,
    MOUTH_VISEMES: core.MOUTH_VISEMES,
    POSE_LAYERS: core.POSE_LAYERS,
    clamp: core.clamp,
    lerp: core.lerp,
    smoothStep: core.smoothStep,
    isHybridV6Manifest: core.isHybridV6Manifest,
    normalizeTailChain: core.normalizeTailChain,
    solveTwoBoneIK: core.solveTwoBoneIK,
    layerDepths,
    irisTravel: { maxX: 8, maxY: 5 },
    eyeAperture: { L: 20, R: 20 },
    armKinematics: {},
    eyeL: adultManifest.geometry?.eyeL || [440, 290],
    eyeR: adultManifest.geometry?.eyeR || [560, 290],
    faceCenter: adultManifest.geometry?.faceCenter || [500, 300],
    manifest: adultManifest,
    meshes: { hair_back: hbMesh, head_base: headMesh },
    pivots: adultManifest.pivots || {},
    rigState: {
      externalParams: {
        t: 1.2,
        ParamAngleX: 16,
        ParamAngleY: -12,
        ParamAngleZ: 8,
        dragVx: 900,
        dragVy: -500,
        hairBackSpring: 12,
        hairBackChainX: [0, 6, 12, 18, 24],
        hairBackChainY: [0, 1, 2, 3, 4],
      },
    },
    buildInternalParams: () => ({}),
  };
  const deformer = rigParts.createRigDeformer(rigCtx);
  assert.ok(rigCtx.layerDepths.hair_back < 0, `expected negative hair_back depth, got ${rigCtx.layerDepths.hair_back}`);
  assert.equal(rigCtx.layerDepths.head_base, 0.24);
  deformer.computeDeformedState(1.2, 0.016, false);
  const seamPx = Math.hypot(hbMesh.curPos[0] - headMesh.curPos[0], hbMesh.curPos[1] - headMesh.curPos[1]);
  assert.ok(seamPx < 1e-6, `hair_back/head_base root seam must be 0.0px, got ${seamPx}`);

  // 5) floatingOverlayOwnerQuotaUi unwraps { pools } and displays '—' (never 'N/A') when unavailable
  const quotaParts = {};
  const quotaGlobal = { __GeminiCatOverlayParts: quotaParts };
  const makeEl = (tag = 'div') => {
    const attrs = {};
    const drawOps = [];
    let curStroke = '';
    let curDash = [];
    let lastArc = null;
    const fakeCtx2d = {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() { lastArc = null; },
      arc(cx, cy, r, s, e) { lastArc = { cx, cy, r, startAng: s, endAng: e }; },
      setLineDash(d) { curDash = Array.isArray(d) ? [...d] : []; },
      stroke() { if (lastArc) drawOps.push({ ...lastArc, strokeStyle: curStroke, lineDash: [...curDash] }); },
      get strokeStyle() { return curStroke; },
      set strokeStyle(v) { curStroke = String(v); },
      lineWidth: 0,
      lineCap: '',
    };
    return {
      tagName: tag,
      className: '',
      innerHTML: '',
      title: '',
      textContent: '',
      style: {},
      dataset: {},
      attrs,
      children: [],
      drawOps,
      getContext(kind) { return kind === '2d' ? fakeCtx2d : null; },
      append(...nodes) { this.children.push(...nodes); },
      appendChild(node) { this.children.push(node); return node; },
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        toggle(c, f) { if (f) this._set.add(c); else this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      addEventListener() {},
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return attrs[k]; },
      querySelector() { return null; },
      getRootNode() { return null; },
    };
  };
  const readNodeText = (node) => `${node.textContent || ''}${(node.children || []).map(readNodeText).join('')}`;
  const quotaWrapEl = makeEl();
  vm.runInNewContext(quotaUiSrc, {
    globalThis: quotaGlobal,
    window: quotaGlobal,
    document: { createElement: (t) => makeEl(t) },
    Math, Number, String, Array, Object, Boolean,
  });
  const qUi = quotaParts.createOwnerQuotaUi({
    root: { devicePixelRatio: 2 },
    quotaWrapEl,
    agentBadgeEl: makeEl(),
    privacyModalEl: makeEl(),
    ownerNoticeEl: makeEl(),
    aiBackdropEl: makeEl(),
    aiConfirmEl: makeEl(),
    ownerMemCardEl: makeEl(),
    SHARED_RULES: {},
    DEFAULT_SCALE: 0.9,
    state: { scale: 0.9, squeezed: false },
    latestLastRunUsage: { available: false, lastRun: null },
    latestQuotaSnapshot: { pools: { gemini: { '5h': { fraction: 0.8 }, weekly: { fraction: 0.5 } } } },
    getLocale: () => 'zh',
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    escHtml: (s) => String(s),
    logSwallowed() {},
  });
  qUi.renderQuotaRing();
  const ringText = readNodeText(quotaWrapEl);
  assert.ok(ringText.includes('—'), `unavailable usage must show —, got: ${ringText}`);
  assert.equal(ringText.includes('N/A'), false, 'must never show N/A');
  assert.equal(quotaWrapEl.innerHTML, '', 'renderQuotaRing must build DOM via createElement/textContent instead of innerHTML');
  assert.ok(quotaWrapEl.title.includes('80%') && quotaWrapEl.title.includes('50%'), `expected unwrapped pools 80%/50%, got: ${quotaWrapEl.title}`);
  assert.equal(quotaWrapEl.children.some((n) => n.tagName === 'svg'), false, 'quota ring must contain ZERO <svg> elements');
  const ringCanvas = quotaWrapEl.children.find((n) => n.tagName === 'canvas' && n.className === 'gcp-quota-ring');
  assert.ok(ringCanvas, 'must render DPR-scaled <canvas class="gcp-quota-ring">');
  assert.equal(ringCanvas.width, 40, 'canvas backing width must scale by dpr=2 (20*2)');
  assert.equal(ringCanvas.height, 40, 'canvas backing height must scale by dpr=2 (20*2)');
  assert.equal(ringCanvas.attrs['aria-hidden'], 'true');
  assert.equal(ringCanvas.attrs['data-ring-5h-pct'], '80');
  assert.equal(ringCanvas.attrs['data-ring-weekly-pct'], '50');
  assert.ok(ringCanvas.drawOps.some((op) => op.strokeStyle === '#6366f1' && op.r > 7), 'outer weekly ring must stroke #6366f1');
  assert.ok(ringCanvas.drawOps.some((op) => op.strokeStyle === '#0ea5e9' && op.r < 6), 'inner 5h ring must stroke #0ea5e9');
  assert.deepEqual(
    {
      a: qUi.unwrapQuotaPools({ pools: { '5h': { remainingFraction: 0.2 }, weekly: { remainingFraction: 0.05 } } }).gemini['5h'].fraction,
      b: qUi.unwrapQuotaPools({ pools: { '5h': { remainingFraction: 0.2 }, weekly: { remainingFraction: 0.05 } } }).gemini.weekly.fraction,
      c: qUi.unwrapQuotaPools({ gemini: { '5h': { fraction: 0.65 } } }).gemini['5h'].fraction,
      d: qUi.unwrapQuotaPools({ gemini: { '5h': { fraction: 0.65 } } }).gemini.weekly,
    },
    { a: 0.2, b: 0.05, c: 0.65, d: null },
    'unwrapQuotaPools must accept both {pools:{5h:{remainingFraction}}} and {gemini:{5h:{fraction}}}',
  );
  // Regression (#57): floatingOverlay.js calls unwrapQuotaPools(BOOT.initialQuota) at top level before L951
  const qStart = overlaySrc.indexOf('  function readQuotaFrac(');
  const qEnd = overlaySrc.indexOf('\n  // Semantic aliases', qStart);
  const cLine = overlaySrc.match(/^\s*function clamp\([^\n]+$/m);
  assert.ok(qStart > 0 && qEnd > qStart && cLine, 'floatingOverlay.js must hoist function clamp(...) so readQuotaFrac avoids TDZ');
  const tdzCtx = vm.createContext({ Number, Object, Math });
  const qOut = vm.runInContext(
    `${overlaySrc.slice(qStart, qEnd)}\n${cLine[0]}\n({ n: readQuotaFrac(1.4), o: readQuotaFrac({ remainingFraction: -0.2 }), g: unwrapQuotaPools({ pools: { '5h': { remainingFraction: 0.72 }, weekly: 0.45 } }) })`,
    tdzCtx,
  );
  assert.equal(qOut.n, 1);
  assert.equal(qOut.o, 0);
  assert.equal(qOut.g.gemini['5h'].fraction, 0.72);
  assert.equal(qOut.g.gemini.weekly.fraction, 0.45);
});

test('v6 typing comfort-zone bounds and zero twitch surge in overlay and rig deformer', () => {
  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  const rigDeformSrc = readFileSync(join(process.cwd(), 'media', 'live2dRigDeform.js'), 'utf8');

  const fnStart = overlaySrc.indexOf('function comfortZoneOffset(');
  const fnEnd = overlaySrc.indexOf('\n  function getTypingCenterReachParams()', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'comfortZoneOffset must exist in floatingOverlay.js');
  const comfortZoneOffset = vm.runInNewContext(
    `${overlaySrc.slice(fnStart, fnEnd)}; comfortZoneOffset;`,
    { Math },
  );

  // Direct 1:1 tracking inside ergonomic reach bounds + safe shoulder clamps on extreme out-of-range inputs
  const [lIn, lY] = comfortZoneOffset('L', 300, 120);
  const [lOut, lYMin] = comfortZoneOffset('L', -300, -120);
  const [rIn, rY] = comfortZoneOffset('R', -300, 120);
  const [rOut, rYMin] = comfortZoneOffset('R', 300, -120);
  assert.equal(lIn, 204.0, `L inward clamp failed: ${lIn}`);
  assert.equal(lOut, -128.0, `L outward clamp failed: ${lOut}`);
  assert.equal(rIn, -125.0, `R inward clamp failed: ${rIn}`);
  assert.equal(rOut, 128.0, `R outward clamp failed: ${rOut}`);
  assert.equal(lY, 74.0, `vertical max clamp failed: ${lY}`);
  assert.equal(lYMin, -14.0, `vertical min clamp failed: ${lYMin}`);
  assert.equal(rY, 74.0, `vertical max clamp failed: ${rY}`);
  assert.equal(rYMin, -14.0, `vertical min clamp failed: ${rYMin}`);
  // Exact 1:1 keycap landing for interior keys (zero tanh undershoot), including L reaching Y/H/J/6 across center
  assert.deepEqual(Array.from(comfortZoneOffset('L', -84, 38)), [-84, 38]);
  assert.deepEqual(Array.from(comfortZoneOffset('L', 197, 50)), [197, 50]);
  assert.deepEqual(Array.from(comfortZoneOffset('R', 52, 62)), [52, 62]);
  // Verify standard touch-typing split on flipped 104-key manifests (both dress & JK)
  for (const mfName of ['catRigManifest.json', 'catRigManifestJk.json']) {
    const mf = JSON.parse(readFileSync(join(process.cwd(), 'media', mfName), 'utf8'));
    const byCode = new Map(mf.geometry.deskKeys104.map((k) => [k[4], k[6]]));
    for (const c of ['Digit1','Digit2','Digit3','Digit4','Digit5','KeyQ','KeyW','KeyE','KeyR','KeyT','KeyA','KeyS','KeyD','KeyF','KeyG','KeyZ','KeyX','KeyC','KeyV','KeyB','F1','F2','F3','F4','F5','F6']) {
      assert.equal(byCode.get(c), 'R', `${mfName}: ${c} must use character-left hand (viewer R)`);
    }
    for (const c of ['Digit6','Digit7','Digit8','Digit9','Digit0','KeyY','KeyU','KeyI','KeyO','KeyP','KeyH','KeyJ','KeyK','KeyL','KeyN','KeyM','F7','F8','F9','F10','F11','F12','Enter','Backspace']) {
      assert.equal(byCode.get(c), 'L', `${mfName}: ${c} must use character-right hand (viewer L)`);
    }
  }
  assert.ok(overlaySrc.includes('function pickSpaceHandSide('), 'smart Space hand routing must exist');
  assert.ok(rigDeformSrc.includes('useHermiteDeskReach'), 'live2dRigDeform.js must use shoulder-pinned Hermite desk reach');

  // Verify smoothed cushion tap + zero double-shift surge + zero bone stretch during typing
  assert.ok(overlaySrc.includes('leftTapSmooth') && overlaySrc.includes('rightTapSmooth'));
  assert.ok(overlaySrc.includes('tapDepth: sim.leftTapSmooth'));
  assert.ok(overlaySrc.includes('tapDepth: sim.rightTapSmooth'));
  assert.ok(rigDeformSrc.includes('const tapPushX = 0;'), 'live2dRigDeform.js must not apply tapPushX surge');
  assert.ok(rigDeformSrc.includes('const reachBlend = reachMix;'), 'live2dRigDeform.js must not stretch bones while typing');
  assert.ok(rigDeformSrc.includes('const tapP = ctx.clamp(Number(spec?.tapDepth ?? spec?.tapPulse) || 0, 0, 1);'));
});

test('overlay upgrade contracts: dual-arc threshold colors, qaApply re-entry, atlasSize [2048,1776], Lv.5, dark pill, audio/motion, no MutationObserver Array.from', () => {
  const overlaySrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlay.js'), 'utf8');
  const rigSrc = readFileSync(join(process.cwd(), 'media', 'live2dRig.js'), 'utf8');
  const deformSrc = readFileSync(join(process.cwd(), 'media', 'live2dRigDeform.js'), 'utf8');
  const quotaUiSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayOwnerQuotaUi.js'), 'utf8');
  const prismSrc = readFileSync(join(process.cwd(), 'media', 'floatingOverlayPrismMenu.js'), 'utf8');
  const i18n = JSON.parse(readFileSync(join(process.cwd(), 'media', 'i18n.json'), 'utf8'));
  const menuSpec = JSON.parse(readFileSync(join(process.cwd(), 'media', 'menuSpec.json'), 'utf8'));

  // 1) Dual-arc quota ring threshold colors & missing dashed gray (Canvas 2D, zero SVG)
  const quotaParts = {};
  const quotaGlobal = { __GeminiCatOverlayParts: quotaParts };
  const mkNode = (tag = 'div') => {
    const attrs = {};
    const drawOps = [];
    let curStroke = '';
    let curDash = [];
    let lastArc = null;
    const fakeCtx2d = {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() { lastArc = null; },
      arc(cx, cy, r, s, e) { lastArc = { cx, cy, r, startAng: s, endAng: e }; },
      setLineDash(d) { curDash = Array.isArray(d) ? [...d] : []; },
      stroke() { if (lastArc) drawOps.push({ ...lastArc, strokeStyle: curStroke, lineDash: [...curDash] }); },
      get strokeStyle() { return curStroke; },
      set strokeStyle(v) { curStroke = String(v); },
      lineWidth: 0,
      lineCap: '',
    };
    return {
      tagName: tag, attrs, dataset: {}, style: {}, children: [], drawOps, textContent: '', title: '', className: '',
      getContext(kind) { return kind === '2d' ? fakeCtx2d : null; },
      append(...ns) { this.children.push(...ns); },
      appendChild(n) { this.children.push(n); return n; },
      setAttribute(k, v) { attrs[k] = String(v); },
      addEventListener() {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      getRootNode() { return null; },
    };
  };
  vm.runInNewContext(quotaUiSrc, {
    globalThis: quotaGlobal, window: quotaGlobal,
    document: { createElement: (t) => mkNode(t) },
    Math, Number, String, Array, Object, Boolean,
  });
  const qWrap = mkNode();
  const ui = quotaParts.createOwnerQuotaUi({
    root: { devicePixelRatio: 1 }, quotaWrapEl: qWrap, agentBadgeEl: mkNode(), privacyModalEl: mkNode(),
    ownerNoticeEl: mkNode(), aiBackdropEl: mkNode(), aiConfirmEl: mkNode(), ownerMemCardEl: mkNode(),
    SHARED_RULES: { quotaWarnFraction: 0.2, quotaCriticalFraction: 0.05 }, DEFAULT_SCALE: 0.9,
    state: { scale: 0.9, squeezed: false },
    latestLastRunUsage: null,
    latestQuotaSnapshot: { pools: { '5h': { remainingFraction: 0.04 } } }, // weekly missing
    getLocale: () => 'en', clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), escHtml: String, logSwallowed() {},
  });
  ui.renderQuotaRing();
  assert.equal(qWrap.children.some((n) => n.tagName === 'svg'), false, 'zero <svg> allowed in quota wrap');
  const ringCanvas = qWrap.children.find((n) => n.tagName === 'canvas' && n.className === 'gcp-quota-ring');
  assert.ok(ringCanvas, 'must render <canvas class="gcp-quota-ring">');
  assert.equal(ringCanvas.attrs['data-ring-5h-pct'], '4');
  assert.equal(ringCanvas.attrs['data-ring-weekly-missing'], 'true');
  assert.ok(ringCanvas.drawOps.some((op) => op.strokeStyle === '#e11d48' && op.r < 6), '5h <= 5% must be crimson');
  assert.ok(ringCanvas.drawOps.some((op) => op.strokeStyle === '#94a3b8' && op.lineDash.length === 2 && op.r > 7), 'missing weekly must be dashed gray');

  // 2) qaApply re-entry keys & #28 visual fixes
  for (const key of ['spec.wake === true', 'spec.goodnight === false', 'spec.expression', 'spec.focusMode', 'spec.headpat', "Object.hasOwn(spec, 'openMenu')", "statsTab !== 'keys' && statsTab !== 'heatmap'"]) {
    assert.ok(overlaySrc.includes(key), `missing qaApply/stats contract: ${key}`);
  }
  assert.ok(overlaySrc.includes("attributeFilter: ['data-theme', 'class']"), 'themeObserver must observe class toggles immediately');
  assert.ok(overlaySrc.includes('!showTodo && !gnOn'), 'whisper pill must defer when goodnight card is visible');
  assert.ok(overlaySrc.includes('.gcp-stage-wrap.is-small-simplified .gcp-gl-canvas'), 'small-scale mask must cleanly feather glCanvas only');

  // 3) atlasSize fallback [2048, 1776] & skirt/ribbon sway
  assert.equal(rigSrc.includes('[2048, 1920]'), false, 'live2dRig.js must not fall back to [2048, 1920]');
  assert.ok(rigSrc.includes('[2048, 1776]'));
  assert.ok(deformSrc.includes('skirtSway') && deformSrc.includes('sampleSkirtRibbonSway'));

  // 4) Lv.5, dark asleep pill, focus badge, drag-throw, onboarding, zero sub-11px fonts
  assert.equal(i18n.overlay.zh.stage4Name, 'Lv.5 苍穹星神 (满阶)');
  assert.equal(i18n.overlay.en.stage4Name, 'Lv.5 Celestial Sovereign');
  assert.equal(JSON.stringify(i18n).includes('制作中'), false, 'outdated JK WIP string must be removed');
  assert.ok(overlaySrc.includes('rgba(24,29,48,0.88)'));
  assert.ok(overlaySrc.includes('.gcp-focus-badge'));
  assert.ok(overlaySrc.includes('sim.throwing && !dragging'));
  assert.ok(overlaySrc.includes('function showOnboardingGuide(') || quotaUiSrc.includes('function showOnboardingGuide('));
  assert.equal(/font-size:\s*(?:[0-9]|10)(?:\.[0-9]+)?px/.test(overlaySrc), false, 'floatingOverlay.js min font size must be >= 11px');
  assert.equal(/font-size:\s*(?:[0-9]|10)(?:\.[0-9]+)?px/.test(prismSrc), false, 'floatingOverlayPrismMenu.js min font size must be >= 11px');

  // 5) menuSpec audio & reducedMotion & onboarding
  const adv = menuSpec.root.find((e) => e.id === 'advanced');
  const audioFolder = adv?.items?.find((e) => e.id === 'audio');
  assert.ok(audioFolder && ['sfxMute', 'sfxVolume', 'sfxTyping', 'sfxPurr', 'sfxChime', 'reducedMotion'].every((id) => audioFolder.items.some((x) => x.id === id)));
  assert.ok(adv?.items?.some((x) => x.id === 'onboarding'));

  // 6) Zero MutationObserver Array.from churn
  assert.equal(overlaySrc.includes('Array.from(m.addedNodes)'), false);
  assert.equal(overlaySrc.includes('Array.from(m.removedNodes)'), false);
});

test('v1.0.1 zero-SVG, 180-deg shifted desk keyboard, WPM default/toggle, FX sprites, tail z-order, mouse sweep, and finger deflection', () => {
  const mediaDir = join(process.cwd(), 'media');
  const overlaySrc = readFileSync(join(mediaDir, 'floatingOverlay.js'), 'utf8');
  const backendsSrc = readFileSync(join(mediaDir, 'live2dRigBackends.js'), 'utf8');
  const deformSrc = readFileSync(join(mediaDir, 'live2dRigDeform.js'), 'utf8');
  const handsSrc = readFileSync(join(mediaDir, 'floatingOverlayHands.js'), 'utf8');
  const coreSrc = readFileSync(join(mediaDir, 'live2dRigCore.js'), 'utf8');
  const sharedRules = JSON.parse(readFileSync(join(mediaDir, 'sharedRules.json'), 'utf8'));
  const i18n = JSON.parse(readFileSync(join(mediaDir, 'i18n.json'), 'utf8'));

  // 1) Zero runtime SVG across media/*.{js,html,css}
  for (const name of readdirSync(mediaDir)) {
    if (!/\.(js|html|css)$/i.test(name)) continue;
    const src = readFileSync(join(mediaDir, name), 'utf8');
    assert.equal(/<svg|createElementNS\s*\([^)]*svg|data:image\/svg|buildDualArcQuotaSvg/i.test(src), false, `media/${name} must have zero SVG graphics`);
  }

  // 2) Both manifests: 180-deg flipped compact74 deskKeys104 + centered-left deskKbQuad inside deskPadQuad + unified standalone mouse
  const dressM = JSON.parse(readFileSync(join(mediaDir, 'catRigManifest.json'), 'utf8'));
  const jkM = JSON.parse(readFileSync(join(mediaDir, 'catRigManifestJk.json'), 'utf8'));
  for (const [label, m] of [['starry-dress', dressM], ['starry-jk', jkM]]) {
    assert.equal(m.deskKbLayout, 'compact74', `${label} must use compact74 layout`);
    const keys = m.geometry?.deskKeys104 || [];
    assert.equal(keys.length, 74, `${label} must have 74 compact desk keys`);
    // deskKeys104 tuple format: [u, v, uw, vh, code, label, side, group]
    const findKey = (code) => keys.find((k) => k[4] === code);
    const space = findKey('Space');
    const keyA = findKey('KeyA');
    const backsp = findKey('Backspace');
    assert.equal(findKey('Numpad0'), undefined, `${label} compact74 must drop Numpad0`);
    assert.ok(backsp && backsp[0] < 0.05, `${label} Backspace must sit viewer-LEFT after 180-deg flip: ${JSON.stringify(backsp)}`);
    assert.ok(space && space[1] < 0.1, `${label} Space must sit TOP near cat: ${JSON.stringify(space)}`);
    assert.ok(keyA && keyA[6] === 'R', `${label} KeyA must be side 'R' after 180-deg flip: ${JSON.stringify(keyA)}`);
    const kbQuad = m.geometry?.deskKbQuad;
    const padQuad = m.geometry?.deskPadQuad;
    assert.ok(Array.isArray(kbQuad) && kbQuad.length === 4 && Array.isArray(padQuad) && padQuad.length === 4);
    const kbCenterTop = (kbQuad[0][0] + kbQuad[1][0]) * 0.5;
    assert.ok(kbCenterTop >= 480 && kbCenterTop <= 496, `${label} compact74 must sit centered slightly left of 496, got ${kbCenterTop}`);
    const dyTop = kbQuad[0][1] - 748;
    const dyBot = kbQuad[2][1] - 832;
    assert.ok(dyTop >= 32 && dyTop <= 40 && dyBot >= 32 && dyBot <= 40, `${label} deskKbQuad dy must be +32..40px, got ${dyTop}/${dyBot}`);
    assert.ok(kbQuad[2][1] < padQuad[2][1] && kbQuad[0][1] >= padQuad[0][1], `${label} deskKbQuad must sit inside deskPadQuad`);
    assert.equal(m.materialProfile?.paintedMouse, false, `${label} must use unified standalone mouse prop`);
    assert.ok(m.geometry?.deskMouse?.[0] <= 800, `${label} deskMouse must be shifted viewer-left (<=800), got ${JSON.stringify(m.geometry?.deskMouse)}`);
    assert.ok(m.layerDepths.chair_back < m.layerDepths.tail && m.layerDepths.tail < m.layerDepths.hair_back && m.layerDepths.hair_back < m.layerDepths.torso_body);
  }
  assert.deepEqual(jkM.geometry.deskKeys104, dressM.geometry.deskKeys104, 'starry-jk deskKeys104 must match starry-dress 180-deg map');

  // 3) Default speed unit WPM, formula Math.round(cpm/5), click toggle wpm <-> cpm
  assert.equal(sharedRules.defaultSpeedUnit, 'wpm');
  assert.equal(sharedRules.wpmCharsPerWord, 5);
  for (const loc of ['zh', 'en']) {
    for (const k of ['liveWpm', 'peakWpm', 'speedUnitWpm', 'speedUnitCpm', 'speedUnitToggleTip', 'gnHighlightWpmFmt']) {
      assert.ok(i18n.overlay?.[loc]?.[k], `i18n.overlay.${loc}.${k} missing`);
    }
  }
  assert.ok(overlaySrc.includes("SHARED_RULES.defaultSpeedUnit === 'cpm' ? 'cpm' : 'wpm'"));
  assert.ok(overlaySrc.includes('function cpmToWpm(cpm) {') && overlaySrc.includes('return Math.round(Math.max(0, Number(cpm) || 0) / Math.max(1, Number(SHARED_RULES.wpmCharsPerWord) || 5));'));
  assert.ok(overlaySrc.includes('function getSpeedUnit() {'));
  const wpmFnStart = overlaySrc.indexOf('function cpmToWpm(cpm) {');
  const wpmFnEnd = overlaySrc.indexOf('\n  function getSpeedUnit()', wpmFnStart);
  const cpmToWpm = vm.runInNewContext(`${overlaySrc.slice(wpmFnStart, wpmFnEnd)}; cpmToWpm;`, { SHARED_RULES: sharedRules, Math, Number });
  assert.equal(cpmToWpm(125), 25);
  assert.equal(cpmToWpm(570), 114);
  assert.ok(overlaySrc.includes('toggleSpeedUnit()'));
  assert.equal(sanitizeOverlayStatePatch({ speedUnit: 'cpm' }).speedUnit, 'cpm');
  assert.equal(sanitizeOverlayStatePatch({ speedUnit: 'wpm' }).speedUnit, 'wpm');
  assert.equal(sanitizeOverlayStatePatch({ speedUnit: 'bogus' }).speedUnit, 'wpm');
  const loadedAssets = loadOverlayAssets(mediaDir);
  for (const propKey of ['fxPouncePaw', 'fxHeart', 'fxSparkle']) {
    assert.ok(loadedAssets.props?.[propKey]?.startsWith('data:image/webp;base64,'), `loadOverlayAssets missing ${propKey}`);
  }

  // 4) FX WebP sprites exist & headpat/pounce use generated sprites with zero crude hand oval
  for (const fxFile of ['fx-pounce-paw.webp', 'fx-heart.webp', 'fx-sparkle.webp']) {
    const p = join(mediaDir, fxFile);
    assert.equal(existsSync(p), true, `media/${fxFile} must exist`);
    assert.ok(readFileSync(p).subarray(0, 4).toString('ascii') === 'RIFF', `media/${fxFile} must be valid WebP`);
  }
  const hpStart = overlaySrc.indexOf('function drawHeadpatFeedback(');
  const hpEnd = overlaySrc.indexOf('\n  function drawPounceTrail(', hpStart);
  assert.ok(hpStart > 0 && hpEnd > hpStart);
  const hpBody = overlaySrc.slice(hpStart, hpEnd);
  assert.equal(/\.ellipse\s*\(/.test(hpBody), false, 'drawHeadpatFeedback must draw zero oval hand silhouette');
  assert.ok(hpBody.includes('drawHeartSparkle') && hpBody.includes('drawCrystalStar'));
  const ptEnd = overlaySrc.indexOf('\n  function drawCrispStarFish(', hpEnd);
  const ptBody = overlaySrc.slice(hpEnd, ptEnd);
  assert.ok(ptBody.includes('fxPouncePawProp'), 'drawPounceTrail must render fx-pounce-paw.webp');
  assert.equal(/\.ellipse\s*\(/.test(ptBody), false, 'drawPounceTrail must contain zero crude ellipses');

  // 5) tail renders AFTER chair_back and BEFORE hair_back / torso_body in BOTH WebGL & 2D fallback v6 branches
  const glBlockStart = backendsSrc.indexOf('if (frame.hasHybridV6) {');
  const glBlockEnd = backendsSrc.indexOf("drawLayer('ear_left'", glBlockStart);
  assert.ok(glBlockStart > 0 && glBlockEnd > glBlockStart);
  const glBlock = backendsSrc.slice(glBlockStart, glBlockEnd);
  assert.ok(
    glBlock.indexOf("drawLayer('chair_back'") < glBlock.indexOf("drawLayer('tail'") &&
    glBlock.indexOf("drawLayer('tail'") < glBlock.indexOf("drawLayer('hair_back'") &&
    glBlock.indexOf("drawLayer('hair_back'") < glBlock.indexOf("drawLayer('torso_body'"),
    'WebGL v6 draw order must be chair_back -> tail -> hair_back -> torso_body',
  );
  const c2dBlockStart = backendsSrc.indexOf('if (frame.hasHybridV6) {', glBlockEnd);
  const c2dBlockEnd = backendsSrc.indexOf("drawLayer2D('ear_left'", c2dBlockStart);
  assert.ok(c2dBlockStart > 0 && c2dBlockEnd > c2dBlockStart);
  const c2dBlock = backendsSrc.slice(c2dBlockStart, c2dBlockEnd);
  assert.ok(
    c2dBlock.indexOf("drawLayer2D('chair_back'") < c2dBlock.indexOf("drawLayer2D('tail'") &&
    c2dBlock.indexOf("drawLayer2D('tail'") < c2dBlock.indexOf("drawLayer2D('hair_back'") &&
    c2dBlock.indexOf("drawLayer2D('hair_back'") < c2dBlock.indexOf("drawLayer2D('torso_body'"),
    '2D fallback v6 draw order must be chair_back -> tail -> hair_back -> torso_body',
  );

  // 6) Unified standalone mouse prop guard for both outfits & ±24-32px sweep + per-finger press deflection
  assert.ok(handsSrc.includes('function poseHasPaintedMouse(') && handsSrc.includes('paintedMouse === false'));
  assert.equal(dressM.materialProfile?.paintedMouse, false, 'Dress must disable baked painted mouse');
  assert.equal(jkM.materialProfile?.paintedMouse, false, 'JK must disable baked painted mouse');

  const rigParts = {};
  const rigGlobal = { __GeminiCatRigParts: rigParts };
  vm.runInNewContext(coreSrc, { globalThis: rigGlobal, window: rigGlobal, Math, Number, Array, Object, Boolean });
  vm.runInNewContext(deformSrc, { globalThis: rigGlobal, window: rigGlobal, Math, Number, Array, Object, Boolean });
  const core = rigGlobal.__GeminiCatRigCore;
  const origL = dressM.layers.idle_hand_L.orig;
  const mkHandMesh = (orig) => {
    const xs = [0.15, 0.32, 0.50, 0.68, 0.86].map((u) => orig[0] + orig[2] * u);
    const base = new Float32Array(xs.length * 2);
    xs.forEach((x, i) => { base[i * 2] = x; base[i * 2 + 1] = orig[1] + orig[3] - 4; });
    return { orig, vxCount: xs.length, basePos: base, curPos: new Float32Array(base.length) };
  };
  const handL = mkHandMesh(origL);
  const rigCtx = {
    BASE_W: 1024, EXPR_LAYERS: core.EXPR_LAYERS, MOUTH_VISEMES: core.MOUTH_VISEMES, POSE_LAYERS: core.POSE_LAYERS,
    clamp: core.clamp, lerp: core.lerp, smoothStep: core.smoothStep, isHybridV6Manifest: core.isHybridV6Manifest,
    normalizeTailChain: core.normalizeTailChain, solveTwoBoneIK: core.solveTwoBoneIK,
    layerDepths: { ...core.DEFAULT_LAYER_DEPTHS, ...dressM.layerDepths },
    irisTravel: { maxX: 8, maxY: 5 }, eyeAperture: { L: 20, R: 20 }, armKinematics: dressM.armKinematics,
    eyeL: dressM.geometry?.eyeL || [440, 290], eyeR: dressM.geometry?.eyeR || [560, 290], faceCenter: dressM.geometry?.faceCenter || [500, 300],
    manifest: dressM, meshes: { idle_hand_L: handL }, pivots: dressM.pivots,
    rigState: { externalParams: { t: 1.0, fingers: { left: [{ x: 380, y: 828, press: 0, impulse: 0, active: false }, { x: 396, y: 828, press: 0, impulse: 0, active: false }, { x: 412, y: 828, press: 0, impulse: 0, active: false }, { x: 428, y: 828, press: 0, impulse: 0, active: false }, { x: 444, y: 828, press: 0, impulse: 0, active: false }], right: [] } } },
    buildInternalParams: () => ({}),
  };
  const deformer = rigParts.createRigDeformer(rigCtx);
  deformer.computeDeformedState(1.0, 0.016, false);
  const idleYs = [...handL.curPos].filter((_, i) => i % 2 === 1);
  rigCtx.rigState.externalParams.fingers.left[2] = { x: 412, y: 828, press: 1.0, impulse: 0.9, active: true };
  deformer.computeDeformedState(1.02, 0.016, false);
  const pressYs = [...handL.curPos].filter((_, i) => i % 2 === 1);
  const maxDip = Math.max(...pressYs.map((y, i) => y - idleYs[i]));
  assert.ok(maxDip >= 4.0, `pressed finger column on idle_hand_L must dip >= 4px, got ${maxDip.toFixed(2)}px`);
});
