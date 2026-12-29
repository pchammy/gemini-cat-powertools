// Gemini Cat PowerTools v1.1.0 — WebGL2 ArtMesh + Cubism-Param Antigravity In-Page Gemini Cat (Gemini 娘) Overlay
// Dual-canvas WebGL2/2D, 16 idle micro-actions, compact perch mode, lip-sync, drag inertia & squash-stretch, ZH/EN i18n.
(function (root) {
  'use strict';
  let _part_ownerQuota;
  let overlayBooted = false;

  const OVERLAY_VERSION = '1.1.0';
  const OVERLAY_THEME = 'light-starry';
  const DEFAULT_SCALE = 0.9;
  const MIN_SCALE = 0.35;
  const MAX_SCALE = 2.0;
  const SCALE_PRESETS = { mini: 0.75, standard: 0.9, large: 1.1 };
  function scalePresetFromValue(s) {
    const v = Number(s) || DEFAULT_SCALE;
    if (Math.abs(v - 0.75) < 0.05) return 'mini';
    if (Math.abs(v - 0.9) < 0.05) return 'standard';
    if (Math.abs(v - 1.1) < 0.05) return 'large';
    return '';
  }
  const TAP_HOLD_SEC = 0.16;
  const ROAM_BOX_SIZE = 252;
  const HOST_ID = 'gemini-cat-floating-root';
  const BOOT = root.__GEMINI_CAT_BOOTSTRAP__ || {};
  const RPC_MODE = String(BOOT.rpcMode || '').trim();
  const API_BASE = String(
    BOOT.apiBase ||
    BOOT.sidecarBaseUrl ||
    (BOOT.sidecarPort ? `http://127.0.0.1:${BOOT.sidecarPort}` : '') ||
    root.__GEMINI_CAT_API_BASE__ ||
    ''
  ).replace(/\/+$/, '');
  const MEDIA_BASE = String(
    BOOT.mediaBaseUrl ||
    (API_BASE ? `${API_BASE}/media` : '')
  ).replace(/\/+$/, '');
  function resolveMediaUrl(rel) {
    const clean = String(rel || '').replace(/^\/+/, '');
    if (!clean) return '';
    if (MEDIA_BASE) return `${MEDIA_BASE}/${clean}`;
    return API_BASE ? `${API_BASE}/media/${clean}` : `./${clean}`;
  }
  // S2-client: never read/store sidecar auth tokens in isolated-bridge mode; host proxy attaches credentials server-side.
  const API_TOKEN = RPC_MODE === 'isolated-bridge' ? '' : String(BOOT.apiToken || BOOT.sidecarToken || '').trim();

  const _swallowLogAt = new Map();
  function logSwallowed(scope, err) {
    const key = String(scope || 'unknown');
    const now = Date.now();
    const prev = _swallowLogAt.get(key) || 0;
    const minGap = root.__GCP_DEBUG__ ? 2000 : 15000;
    if (now - prev < minGap) return;
    _swallowLogAt.set(key, now);
    try {
      if (root.__GCP_DEBUG__) {
        console.debug(`[gemini-cat:${key}]`, err);
      } else if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[GeminiCat]', `[${key}]`, err);
      }
    } catch (_ignored) {}
  }

  try { root.__geminiCatOverlay?.dispose?.(); } catch (err) { logSwallowed('disposePrev', err); }
  document.getElementById(HOST_ID)?.remove();

  const MANIFEST = BOOT.manifest || root.GeminiCatRigManifest;
  const postToHost = (payload) => { try { root.__geminiCatHost?.(JSON.stringify(payload)); } catch (err) { logSwallowed('postToHost', err); } };
  if (!MANIFEST) {
    postToHost({ type: 'overlay.status', mounted: false, error: 'Missing rig manifest' });
    return;
  }

  const pendingRpc = new Map();
  let rpcSeq = 0;
  function hasApiBridge() {
    return RPC_MODE === 'isolated-bridge' || Boolean(API_BASE && typeof fetch === 'function');
  }
  function apiFetch(apiPath, opts = {}) {
    const cleanPath = String(apiPath || '');
    if (!cleanPath.startsWith('/api/') || cleanPath.includes('..')) {
      return Promise.reject(new Error('Invalid API path'));
    }
    const method = String(opts.method || 'GET').toUpperCase();
    const hasBody = opts.body !== undefined && opts.body !== null;
    if (RPC_MODE === 'isolated-bridge') {
      const reqId = `gcp_${++rpcSeq}_${Date.now()}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pendingRpc.delete(reqId)) reject(new Error(`RPC timeout: ${cleanPath}`));
        }, 15000);
        pendingRpc.set(reqId, { resolve, reject, timer });
        const bodyObj = hasBody
          ? (typeof opts.body === 'string' ? (() => { try { return JSON.parse(opts.body); } catch (_err) { return undefined; } })() : opts.body)
          : undefined;
        postToHost({ type: 'api.request', reqId, method, path: cleanPath, ...(bodyObj !== undefined ? { body: bodyObj } : {}) });
      });
    }
    if (!API_BASE || typeof fetch !== 'function') {
      return Promise.reject(new Error('API bridge unavailable'));
    }
    const headers = {};
    if (hasBody) headers['Content-Type'] = 'application/json';
    if (API_TOKEN) headers['X-Sidecar-Token'] = API_TOKEN;
    const fOpts = { method, headers };
    if (hasBody) fOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    return fetch(`${API_BASE}${cleanPath}`, fOpts);
  }

  const ATLAS_SRC = BOOT.atlasUrl || BOOT.atlasDataUrl || './gemini-cat-atlas.webp';
  const PROPS = {
    ...((BOOT.props && typeof BOOT.props === 'object') ? BOOT.props : {}),
    ...((BOOT.propUrls && typeof BOOT.propUrls === 'object') ? BOOT.propUrls : {}),
  };
  const SKINS = (BOOT.skins && typeof BOOT.skins === 'object') ? BOOT.skins : {};
  const INITIAL_STATE = BOOT.initialState || {};
  const INITIAL_EVENT = BOOT.initialEvent || null;
  const INITIAL_SUMMARY = BOOT.todaySummary || { taskCount: 0, totalTokens: 0, totalCostUsd: 0 };
  const INITIAL_STATS = BOOT.initialTypingStats || null;
  const INITIAL_AGENT_STATE = BOOT.initialAgentState || { state: 'idle', conversationId: null, toolName: null, detail: '' };
  function readQuotaFrac(slot) {
    if (slot == null) return null;
    if (typeof slot === 'number' && Number.isFinite(slot)) return clamp(slot, 0, 1);
    if (typeof slot !== 'object') return null;
    const raw = typeof slot.fraction === 'number'
      ? slot.fraction
      : (typeof slot.remainingFraction === 'number' ? slot.remainingFraction : null);
    return raw != null && Number.isFinite(raw) ? clamp(raw, 0, 1) : null;
  }
  function unwrapQuotaPools(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const src = (raw.pools && typeof raw.pools === 'object') ? raw.pools : raw;
    const normGem = (obj) => {
      if (!obj || typeof obj !== 'object') return null;
      const f5 = readQuotaFrac(obj['5h']);
      const fw = readQuotaFrac(obj.weekly);
      if (f5 == null && fw == null) return null;
      return {
        '5h': f5 != null ? { ...(typeof obj['5h'] === 'object' ? obj['5h'] : {}), fraction: f5, remainingFraction: f5 } : null,
        weekly: fw != null ? { ...(typeof obj.weekly === 'object' ? obj.weekly : {}), fraction: fw, remainingFraction: fw } : null,
      };
    };
    const gem = normGem(src.gemini) || normGem(src);
    return gem ? { ...src, gemini: gem } : { ...src };
  }
  // Semantic aliases for legacy atlas layer names (pose_left_tap = viewer-RIGHT arm + mouse; pose_right_tap = viewer-LEFT poised arm)
  const POSE_SEMANTIC_ALIASES = Object.freeze({
    rightArmMouseGrab: 'pose_left_tap',
    leftArmPoised: 'pose_right_tap',
  });
  function resolvePoseSemanticName(name) {
    return POSE_SEMANTIC_ALIASES[name] || name;
  }
  const INITIAL_QUOTA = unwrapQuotaPools(BOOT.initialQuota);
  const INITIAL_LAST_RUN_USAGE = (BOOT.initialLastRunUsage && typeof BOOT.initialLastRunUsage === 'object') ? BOOT.initialLastRunUsage : null;
  const INITIAL_OWNER_STYLE = BOOT.initialOwnerStyle || null;
  const INITIAL_ROADMAPS = BOOT.initialRoadmaps || null;
  const SHARED_RULES = (BOOT.sharedRules && typeof BOOT.sharedRules === 'object') ? BOOT.sharedRules : {};
  const BOOT_I18N = (BOOT.i18n && typeof BOOT.i18n === 'object') ? BOOT.i18n : {};
  const SKIP_ENTRANCE_BOOT = Boolean(BOOT.skipEntrance);
  const FORCE_ONBOARDING_BOOT = Boolean(BOOT.forceOnboarding);
  const GCP_DEBUG_ENABLED = Boolean(BOOT.debug || BOOT.skipEntrance || root.__GCP_DEBUG__);
  // Strict owner-machine gate for Action Debug Inspector: NEVER reuse GCP_DEBUG_ENABLED / BOOT.debug / __GCP_DEBUG__!
  const BOOT_IS_OWNER_MACHINE = BOOT.isOwnerMachine === true;
  let isOwnerMachine = false;
  let _part_debug = null;
  const ACTION_TRANSITIONS = (BOOT.actionTransitions && typeof BOOT.actionTransitions === 'object') ? BOOT.actionTransitions : null;
  const BUNDLE_HASH = BOOT.bundleHash || '';
  const MENU_SPEC = BOOT.menuSpec;
  try { delete root.__GEMINI_CAT_BOOTSTRAP__; } catch (err) { logSwallowed('clearBoot', err); }

  let activeManifest = MANIFEST;
  let activeLayers = MANIFEST.layers || {};
  let activeGeom = MANIFEST.geometry || {};
  let DESK_KB_QUAD = activeGeom.deskKbQuad || [[318.0, 780.0], [654.0, 780.0], [667.0, 864.0], [305.0, 864.0]];
  let EYE_L = activeGeom.eyeLeftCenter || [423, 388];
  let EYE_R = activeGeom.eyeRightCenter || [570.5, 391];
  let EYE_RAD_L = activeGeom.eyeRadiiL || [32, 29];
  let EYE_RAD_R = activeGeom.eyeRadiiR || [34, 29.5];
  let HIP_ANCHOR = activeGeom.hipAnchor || [515, 705];
  let NECK_ANCHOR = activeGeom.neckAnchor || [502, 488];
  let EMPTY_CHAIR = activeGeom.emptyChair || {};
  let CAMERAS = MANIFEST.cameras || {
    full: { scale: 1.0, centerX: 506, centerY: 512 },
    half: { scale: 1.38, centerX: 462, centerY: 432 },
    micro: { scale: 2.08, centerX: 502, centerY: 318 },
  };
  let PIVOTS = MANIFEST.pivots || {};
  let IRIS_MAX = MANIFEST.irisTravel || { maxX: 4.4, maxY: 3.0 };
  let ANCHORS = MANIFEST.sparkleAnchors || {};
  let ANCHOR_HEAD = ANCHORS.head || [504, 152];
  let ANCHOR_LH = ANCHORS.leftHand || [275, 588];
  let ANCHOR_RH = ANCHORS.rightHand || [348, 636];
  let ANCHOR_TAIL = ANCHORS.tail || [885, 575];
  let ORBIT_STARS = ANCHORS.orbitStars || [];
  let HEAD_REGION = MANIFEST.headRegion || [0.28, 0.04, 0.68, 0.49];
  let BELLY_REGION = MANIFEST.bellyRegion || [0.37, 0.45, 0.63, 0.74];
  let TAIL_REGION = MANIFEST.tailRegion || [0.74, 0.43, 0.98, 0.75];
  let PEEK_CENTER_X = activeGeom.peekCenterX ?? 512;
  let PEEK_ORIGIN_Y = activeGeom.peekOriginY ?? 42;
  let PEEK_SPAN = activeGeom.peekSpan ?? 345;
  let ARM_KINEMATICS = MANIFEST.armKinematics || {
    L: { shoulder: [398, 530], elbow: [328, 646], wrist: [356, 764], upperArmLength: 135.5, forearmLength: 121.3, handLength: 62.8, idleTarget: [298, 796], keyboardHome: [380, 818] },
    R: { shoulder: [626, 530], elbow: [696, 646], wrist: [668, 764], upperArmLength: 135.5, forearmLength: 121.3, handLength: 62.8, idleTarget: [726, 796], keyboardHome: [644, 818] },
  };
  let TAIL_SPINE = MANIFEST.tailSpine || [[798, 695], [890, 710], [940, 620], [924, 535], [854, 492]];
  let EYE_APERTURE = MANIFEST.eyeAperture || { L: { cx: 453.5, cy: 328.2, rx: 24.5, ry: 21.5 }, R: { cx: 568.5, cy: 328.2, rx: 24.5, ry: 21.5 } };

  const MILESTONE_STAGES = [
    {
      id: 4, age: 'adult', minTokens: 0,
      nameKey: 'stage4Name', headScale: 1.0, torsoScale: 1.0, bodyScale: 1.0, overallScale: 1.0,
      ornament: 'star_ring', poiseFactor: 0.74,
    },
  ];

  const _rankCfg = (SHARED_RULES.companionRanks && typeof SHARED_RULES.companionRanks === 'object') ? SHARED_RULES.companionRanks : {};
  const COMPANION_RANKS = (Array.isArray(_rankCfg.tiers) && _rankCfg.tiers.length > 0)
    ? _rankCfg.tiers
    : [
        { rank: 1, minScore: 0, badge: '✦', zh: '星尘初遇', en: 'Stardust Sprout', accent: '#60a5fa' },
        { rank: 2, minScore: 150_000, badge: '✧', zh: '星辉共振', en: 'Starlight Sync', accent: '#818cf8' },
        { rank: 3, minScore: 600_000, badge: '★', zh: '极光协奏', en: 'Aurora Ensemble', accent: '#a855f7' },
        { rank: 4, minScore: 2_000_000, badge: '❖', zh: '银河星咏', en: 'Galaxy Chanter', accent: '#ec4899' },
        { rank: 5, minScore: 8_000_000, badge: '♕', zh: '苍穹星神', en: 'Celestial Sovereign', accent: '#f59e0b' },
      ];
  const RANK_TOKEN_WEIGHT = Number(_rankCfg.tokenWeight) > 0 ? Number(_rankCfg.tokenWeight) : 1;
  const RANK_KEYSTROKE_WEIGHT = Number(_rankCfg.keystrokeWeight) > 0 ? Number(_rankCfg.keystrokeWeight) : 40;

  function resolveCompanionRank(lifetimeTokens, totalKeystrokes = 0) {
    const tok = Math.max(0, Math.round(Number(lifetimeTokens) || 0));
    const keys = Math.max(0, Math.round(Number(totalKeystrokes) || 0));
    const score = tok * RANK_TOKEN_WEIGHT + keys * RANK_KEYSTROKE_WEIGHT;
    let curIdx = 0;
    for (let i = 0; i < COMPANION_RANKS.length; i++) {
      if (score >= COMPANION_RANKS[i].minScore) curIdx = i;
    }
    const cur = COMPANION_RANKS[curIdx];
    const isMax = curIdx >= COMPANION_RANKS.length - 1;
    const nextScore = isMax ? cur.minScore : COMPANION_RANKS[curIdx + 1].minScore;
    const progress = isMax ? 1 : clamp((score - cur.minScore) / Math.max(1, nextScore - cur.minScore), 0, 1);
    return { ...cur, score, nextRankScore: nextScore, progress, isMax };
  }

  const I18N = {
    zh: {
      stage4Name: 'Lv.5 苍穹星神 (满阶)',
      statsTitle: '✦ 星穹英文字母统计',
      statsAria: '打开星穹英文字母统计',
      statsTitleFmt: '✦ 星穹英文字母统计（累计 {total} 字母 / 今日 {today} 字母）',
      today: '今日',
      all: '累计',
      closeStats: '关闭统计',
      lblTotalChars: '累计英文',
      lblTodayChars: '今日英文',
      valCharsFmt: '{n} 字母',
      subTodayCharsFmt: '今日 {n} 字母',
      subTotalCharsFmt: '累计 {n} 字母',
      lblKeys: '总击键',
      valKeysFmt: '{n} 击',
      subTodayKeysFmt: '今日 {n} 次',
      subTotalKeysFmt: '累计 {n} 次',
      lblTop: '最常用',
      subTopFmt: '{n} 次 ({pct}%)',
      noData: '暂无数据',
      liveCpm: '⚡ 实时 CPM:',
      peakCpm: '🏆 峰值 CPM:',
      liveWpm: '⚡ 实时 WPM:',
      peakWpm: '🏆 峰值 WPM:',
      speedUnitToggleTip: '点击切换 WPM / CPM',
      tabChars: '英文字母',
      tabKeys: '物理按键',
      emptyStats: '输入英文或拼音打字即自动统计 A–Z ✨',
      statsFoot: '仅统计英文字母 (含拼音打字) · 不统计中文',
      clearStats: '清空统计',
      confirmClear: '确认清空?',
      resetBtnTitle: '重置位置',
      resetDone: '已重置回右下角默认位置啦喵 ✨',
      gnTitle: '🌙 今日战绩 · 晚安喵',
      gnSubFmt: '{tasks} 任务 · {tok} tok · {usd}',
      gnHighlightFocusFmt: '最长专注 {dur}',
      gnHighlightCpmFmt: '峰值 {cpm} CPM',
      gnHighlightWpmFmt: '峰值 {wpm} WPM',
      gnHighlightFixesFmt: '拍扁 {n} 只 Bug',
      focusBadge: '勿扰',
      pillAsleep: '🌙 晚安休眠中 · 点我唤醒喵',
      pillBrand: '✦ Gemini 娘',
      pillReady: '待命中',
      pillExpand: '展开',
      bugAlert: '! Bug',
      bugBonk: '啪叽!',
      lockedWhisper: '已锁定 · 穿透开启 (Ctrl+Alt+Shift+T 解锁)',
      unlockedWhisper: '已解锁 · 可左键拖动，右击打开菜单或重置按钮调大小',
      rightClickHint: '右击打开菜单喵 ✨',
      focusOnWhisper: '专注勿扰已开启 · 静默陪伴中 (Ctrl+Alt+Shift+D 退出)',
      focusOffWhisper: '专注勿扰已关闭 · 恢复日常互动喵 ✨',
      rankUpWhisper: '{badge} 羁绊晋升 Lv.{rank}「{title}」喵！无衰减永久累计 ✨',
      rankMaxLabel: '已满阶 · 永不衰减',
      rankNextFmt: '距下阶 {pct}% · 零衰减',
      scaleWhisper: '已切换尺寸为 {pct}% 喵 ✨',
      skinAdultWhisper: '已固定为成年星穹形态喵 ✨ 今天也要优雅写代码~',
      outfitDressWhisper: '已换回经典星穹礼服喵 ✨',
      outfitJkWhisper: '已换上星穹 JK 学院制服喵 ✨',
      outfitJkPendingWhisper: '已换上星穹 JK 学院制服喵 ✨',
      entranceWalkWhisper: '喵呜~ 主人回来啦！本猫坐上电竞椅开工喵 ✨',
      unsqueezedWhisper: '呼喵~ 终于回到电竞椅上啦！伸个懒腰继续陪主人喵 ✨',
      fishFeastWhisper: '✨ 达成 {tier}M Token 星穹馈赠！星尘小鱼干从传送门送达啦喵 🐟♡',
      dizzyWhisper: '呜喵…转晕啦，猫耳要变小风车了喵 💫',
      bugSpotWhisper: '嗅嗅…有讨厌的红虫子钻进代码里了喵！站住别跑！',
      bugWinWhisper: '啪叽！抓到一只偷溜出来的 Bug 喵 ✨ 主人别慌，我们一条一条收拾掉喵~',
      goodnightRecapWhisper: '今天主人超厉害的喵！一起拿下了 {tasks} 次任务喵 ✨ 剩下的明天再战喵~',
      goodnightWaveWhisper: '肉垫盖章！明天见，晚安好梦喵 🌙🐾',
      goodnightWakeWhisper: '早安喵！本猫精神满满回到电竞椅啦 ✨',
      taskErrorWhisper: '呜喵！任务遇到点状况（本轮 {tokens} Token），本猫帮你拍扁 Bug 喵 🐾',
      noTaskRecordWhisper: '暂无任务 Token 记录喵，完成一轮对话后会提醒 ✨',
      wfComfortWhisper: '呜喵~ 主人别着急，本猫在这儿陪你一起慢慢排查喵 ♡',
      quotaBonusTitle: '✨ 官方发福利啦喵！',
      quotaNormalTitle: '✦ 额度回血啦喵！',
      quotaDefaultBody: '额度已经补满可以继续 Vibe Coding 啦喵 ✨',
      todoCountFmt: '{n} 项待改',
      todoResolveTitle: '标记已改完',
      todoCloseTitle: '关闭（有新待办再提醒）',
      todoSendLabel: '填入',
      todoSendTitle: '一键填入对话输入框（同时复制指令）',
      todoFillAllLabel: '全部填入',
      todoFillAllTitle: '一次性将全部待改项整理成编号清单填入对话输入框',
      todoSentDone: '已填',
      todoCopiedDone: '已复制',
      todoFillAllDone: '已全部填入',
      todoCopyAllDone: '已全部复制',
      todoFootHint: '点卡片展开 · 关掉后仅新待办提醒',
      todoExpandHint: '展开详情 ▾',
      todoCollapseHint: '收起 ▴',
      todoCatFix: '报错待修',
      todoCatEdit: '待修改',
      todoCatStep: '未完步骤',
      todoCatBlocked: '待解阻塞',
      todoJustNow: '刚刚',
      todoMinAgoFmt: '{n}m前',
      todoHrAgoFmt: '{n}h前',
      todoResolvedAllWhisper: '太棒啦喵！待办全都清零收工咯 ✨',
      expAutoWhisper: '切回自然眼神啦喵 ✨',
      expHappyWhisper: '星星眼开心模式喵 ✨',
      expBlinkWhisper: '眯眼休息一下喵~',
      expCozyWhisper: '软乎乎小憩模式喵 🌙',
    },
    en: {
      stage4Name: 'Lv.5 Celestial Sovereign',
      statsTitle: '✦ Starry Typing Stats',
      statsAria: 'Open Starry Typing Stats',
      statsTitleFmt: '✦ Starry Typing Stats (Total {total} / Today {today} letters)',
      today: 'Today',
      all: 'Total',
      closeStats: 'Close stats',
      lblTotalChars: 'Total Letters',
      lblTodayChars: 'Today Letters',
      valCharsFmt: '{n} ltr',
      subTodayCharsFmt: 'Today {n} ltr',
      subTotalCharsFmt: 'Total {n} ltr',
      lblKeys: 'Keystrokes',
      valKeysFmt: '{n} keys',
      subTodayKeysFmt: 'Today {n} hits',
      subTotalKeysFmt: 'Total {n} hits',
      lblTop: 'Top Key',
      subTopFmt: '{n} hits ({pct}%)',
      noData: 'No data yet',
      liveCpm: '⚡ Live CPM:',
      peakCpm: '🏆 Peak CPM:',
      liveWpm: '⚡ Live WPM:',
      peakWpm: '🏆 Peak WPM:',
      speedUnitToggleTip: 'Click to switch WPM / CPM',
      tabChars: 'Letters A–Z',
      tabKeys: 'Physical Keys',
      emptyStats: 'Type English letters or Pinyin to track A–Z ✨',
      statsFoot: 'Counts A–Z letters & physical keys',
      clearStats: 'Clear Stats',
      confirmClear: 'Confirm Clear?',
      resetBtnTitle: 'Reset position',
      resetDone: 'Reset to default bottom-right position~ ✨',
      gnTitle: "🌙 Today's Recap · Goodnight",
      gnSubFmt: '{tasks} tasks · {tok} tok · {usd}',
      gnHighlightFocusFmt: 'Longest focus {dur}',
      gnHighlightCpmFmt: 'Peak {cpm} CPM',
      gnHighlightWpmFmt: 'Peak {wpm} WPM',
      gnHighlightFixesFmt: '{n} bugs swatted',
      focusBadge: 'DND',
      pillAsleep: '🌙 Sleeping · Tap to wake',
      pillBrand: '✦ Gemini Cat',
      pillReady: 'Standby',
      pillExpand: 'Expand',
      bugAlert: '! Bug',
      bugBonk: 'Bonk!',
      lockedWhisper: 'Locked · Click-through active (Ctrl+Alt+Shift+T to unlock)',
      unlockedWhisper: 'Unlocked · Drag to move, right-click for menu or use Reset',
      rightClickHint: 'Right-click for menu ✨',
      focusOnWhisper: 'Focus Mode (DND) ON · Quietly keeping company (Ctrl+Alt+Shift+D to exit)',
      focusOffWhisper: 'Focus Mode OFF · Daily interactions restored ✨',
      rankUpWhisper: '{badge} Companion Rank Up: Lv.{rank} {title}! Permanent zero-decay progress ✨',
      rankMaxLabel: 'MAX · Zero decay',
      rankNextFmt: '{pct}% to next · Zero decay',
      scaleWhisper: 'Size set to {pct}% nya ✨',
      skinAdultWhisper: 'Locked to Adult form~ Elegant coding mode ✨',
      outfitDressWhisper: 'Switched back to Starry Dress nya ✨',
      outfitJkWhisper: 'Switched to Starry JK uniform nya ✨',
      outfitJkPendingWhisper: 'Switched to Starry JK uniform nya ✨',
      entranceWalkWhisper: 'Meow~ You are back! Hopping onto the gaming chair to help ✨',
      unsqueezedWhisper: 'Phew~ Back in the gaming chair! Stretching paws and ready ✨',
      fishFeastWhisper: '✨ {tier}M Token Milestone Feast! A starry dried fish arrived via portal 🐟♡',
      dizzyWhisper: 'Nyaa~ So dizzy! My cat ears are spinning like pinwheels 💫',
      bugSpotWhisper: 'Sniff sniff... A sneaky red bug crept into the code! Hold it!',
      bugWinWhisper: 'Bonk! Squashed a runaway bug~ Let us clear them one by one ✨',
      goodnightRecapWhisper: 'Awesome work today! {tasks} tasks conquered together ✨ Rest well~',
      goodnightWaveWhisper: 'Paw-pad stamp! See you tomorrow, goodnight 🌙🐾',
      goodnightWakeWhisper: 'Morning! Back at the desk full of stardust energy ✨',
      taskErrorWhisper: 'Meow! Hit a snag ({tokens} Token this turn) — swatting the bug for you 🐾',
      noTaskRecordWhisper: 'No completed turn records yet — I will chime in after your next turn ✨',
      wfComfortWhisper: 'Take it steady~ I am right beside you while we debug this ♡',
      quotaBonusTitle: '✨ Bonus Quota Dropped!',
      quotaNormalTitle: '✦ Quota Restored!',
      quotaDefaultBody: 'Quota is topped up — ready to keep Vibe Coding ✨',
      todoCountFmt: '{n} to fix',
      todoResolveTitle: 'Mark done',
      todoCloseTitle: 'Dismiss until new items arrive',
      todoSendLabel: 'Fill',
      todoSendTitle: 'Insert edit prompt into chat box (also copies)',
      todoFillAllLabel: 'Fill all',
      todoFillAllTitle: 'Insert all items as a numbered checklist into chat',
      todoSentDone: 'Filled',
      todoCopiedDone: 'Copied',
      todoFillAllDone: 'Filled all',
      todoCopyAllDone: 'Copied all',
      todoFootHint: 'Tap card to expand · Reopens on new items',
      todoExpandHint: 'Details ▾',
      todoCollapseHint: 'Less ▴',
      todoCatFix: 'Fix Error',
      todoCatEdit: 'To Edit',
      todoCatStep: 'Next Step',
      todoCatBlocked: 'Blocked',
      todoJustNow: 'now',
      todoMinAgoFmt: '{n}m',
      todoHrAgoFmt: '{n}h',
      todoResolvedAllWhisper: 'All caught up! Zero unfinished items left ✨',
      expAutoWhisper: 'Natural gaze restored nya ✨',
      expHappyWhisper: 'Starry happy eyes nya ✨',
      expBlinkWhisper: 'Resting my eyes for a sec nya~',
      expCozyWhisper: 'Extra cozy loaf mode nya 🌙',
    },
  };
  for (const loc of ['zh', 'en']) {
    const ov = BOOT_I18N.overlay?.[loc];
    if (ov && typeof ov === 'object') {
      for (const [k, v] of Object.entries(ov)) {
        if (typeof v === 'string' && v.length > 0 && I18N[loc][k] === undefined) I18N[loc][k] = v;
        else if (typeof v === 'string' && v.length > 0) I18N[loc][k] = v;
      }
    }
    const a11y = BOOT_I18N.a11y?.[loc];
    if (a11y && typeof a11y === 'object') {
      if (a11y.menuLabel) I18N[loc].menuAriaLabel = a11y.menuLabel;
      if (a11y.panelLabel) I18N[loc].panelAriaLabel = a11y.panelLabel;
      if (a11y.statsOpenAria) I18N[loc].statsAria = a11y.statsOpenAria;
      if (a11y.statsCloseAria) I18N[loc].closeStats = a11y.statsCloseAria;
    }
    const wh = BOOT_I18N.whispers?.[loc];
    if (wh && typeof wh === 'object') {
      if (wh.adultSkin) I18N[loc].skinAdultWhisper = wh.adultSkin;
      if (wh.noTaskRecord) I18N[loc].noTaskRecordWhisper = wh.noTaskRecord;
      if (wh.resetPos) I18N[loc].resetDone = wh.resetPos;
      if (wh.locked) I18N[loc].lockedWhisper = wh.locked;
      if (wh.unlocked) I18N[loc].unlockedWhisper = wh.unlocked;
      if (wh.rightClickHint) I18N[loc].rightClickHint = wh.rightClickHint;
    }
    const of = BOOT_I18N.outfits?.[loc];
    if (of && of.starryJkPreviewNotice) I18N[loc].outfitJkPendingWhisper = of.starryJkPreviewNotice;
    if (BOOT_I18N.brand?.[loc]) I18N[loc].pillBrand = `✦ ${BOOT_I18N.brand[loc]}`;
  }

  const SQUEEZE_QUOTES_BY_LOCALE = {
    zh: [
      '被挤到桌底啦 (>_<)',
      '点我拉回椅子喵 🐾',
      '等主人关掉右侧栏喵！',
    ],
    en: [
      'Squeezed under desk (>_<)',
      'Click me back up 🐾',
      'Peeking until panel closes!',
    ],
  };

  const AGE_ACTION_QUOTES = {
    zh: {
      default: {
        headpat: [
          '呵呵，无论什么时候，被你这样温柔摸头还是会觉得安心呢 ♡',
          '辛苦啦。慢慢顺着发丝休息一下吧，我会一直陪在你身旁的 ✨',
          '呼噜~ 连心跳都跟着你的掌心节奏平缓下来了呢 ✦',
        ],
        bellyPet: [
          '唔… 还这样闹我，真是拿你没办法呀 ♡',
          '轻一点哦，工作累了的话，稍微靠一会儿也是可以的 ✨',
          '呵呵，只有对最信任的人才会敞开这里呢，别太欺负我啦~',
        ],
        tailPet: [
          '尾巴尖还是很敏感的… 既然你想碰，那就牵着一会儿吧 ♡',
          '别总盯着尾巴调皮啦，手心暖暖的倒是很让人放松呢 ✨',
          '长尾轻轻绕住你的手腕——今天也请稳稳向前吧 ✦',
        ],
        typingBurst: [
          '好漂亮的敲击节奏呢，我就安静稳稳地替你守住后援 ✨',
          '思路像银河流淌一样顺畅呀，尽管放手去写吧 ♡',
          '每一下击键都很有力量呢，这段代码一定能优雅落地 ✦',
        ],
        cursorChase: [
          '呵，偶尔陪你追一下飘忽的小光标，权当舒缓眼睛啦 ✨',
          '捕猎也是猫娘的本能呢——让我优雅地替你摁住它 🐾',
          '目光锁定，这一爪可是分毫不差哦 ✦',
        ],
        composerRoam: [
          '轻步走到你写下的句子旁，捧起这个词仔细体会你的构思 ♡',
          '字里行间透着认真呢，把这个关键词好好收进星光里吧 ✨',
          '让我拾起这一枚词句陪你端详片刻——方向很清晰呢 ✦',
        ],
        cuteFists: [
          '偶尔也想对你撒个娇呢… 双拳握在颊边，有没有为你驱散疲惫？♡',
          '本猫也是会用小拳拳给你打气的呀 (^ω^)✨',
          '把温柔的应援收在双拳里递给你——今天也要好好照顾自己 ✦',
        ],
        mouseReact: [
          '指针流转得很从容呢，桌上的星鼠也在安静回应你的每次点击 ✨',
          '看你果断滑动鼠标的样子，就知道这一步心里已经有数了吧 ♡',
          '每一次落点都很稳重呢，我就在右侧护航着你 ✦',
        ],
        taskComplete: [
          '辛苦了，这一轮顺利落幕（{tokens} Token · 耗时 {dur}），喝口水歇息一下吧 ♡',
          '全部收尾完毕呢 ✨ 共计 {tokens} Token、用时 {dur}，非常漂亮的推进。',
          '又一座里程碑稳稳落成（{tokens} Token · {dur}）。接下来我也继续陪着你 ✦',
        ],
        idleStretch: [
          '慢慢舒展一下脊背，记得和我一起把肩膀沉下来、深呼吸 ☀️',
          '忙碌之间也要留一段从容的呼吸呀，伸展完再继续吧 ✨',
          '静静舒展一轮，替你把焦虑的节拍抚平呢 ♡',
        ],
        idleRadar: [
          '耳尖轻轻转动，安静替你留意着每一处细节动向 ✦',
          '星光在静静流转呢，周边一切都很安稳，放心专注吧 ✨',
          '悄悄巡视了一遍环境，没有任何干扰接近你哦 ♡',
        ],
        idleDoze: [
          '趁着间隙安静闭目养神片刻… 你一呼唤我就会醒来 🌙',
          '灯影柔和，稍微小憩一下也是为了走更远的路呀 💤',
          '呼… 伴着你稳稳的工作气息，连浅眠都很安心呢 ♡',
        ],
        incompleteLead: [
          '还有几处待改，按重点排好啦 ♡',
          '先把这几项改完再收工吧 ✨',
          '替你理出了还需修改的地方 ✦',
        ],
      },
    },
    en: {
      default: {
        headpat: [
          'Hehe, your gentle headpats always bring a quiet calm ♡',
          'You’ve worked hard. Rest your hand here a moment — I’m right beside you ✨',
          'Purr... Even my breathing slows to match your quiet pace ✦',
        ],
        bellyPet: [
          'Mmf... Still teasing me like this? Truly helpless with you ♡',
          'Gentle now... If work feels heavy, leaning here a moment is okay ✨',
          'Only someone I trust completely gets anywhere near this spot, you know~',
        ],
        tailPet: [
          'The tail tip is still sensitive... Since it comforts you, hold it softly ♡',
          'Still sneaking touches to my tail? Your warm hand actually feels soothing ✨',
          'My tail resting gently across your wrist — steady forward together today ✦',
        ],
        typingBurst: [
          'Such a steady, graceful typing rhythm—I will hold the fort right beside you ✨',
          'Your thoughts are flowing like starlight across the night sky ♡',
          'Every keystroke carries quiet confidence. This piece will land cleanly ✦',
        ],
        cursorChase: [
          'Hehe, chasing a drifting cursor now and then keeps the eyes refreshed ✨',
          'Feline instinct never fades—let me pin that light down gracefully 🐾',
          'Poised focus, pinpoint strike—not a hair out of place ✦',
        ],
        composerRoam: [
          'Stepping softly beside your draft to cradle this word and read your intent ♡',
          'There is real care in what you wrote—holding this phrase up to the light ✨',
          'Let me examine this keyword with you for a quiet moment; the path looks clear ✦',
        ],
        cuteFists: [
          'May I spoil you with a gentle twin-fist cheer? ♡',
          'Curled paws by my cheeks—hoping this small gesture eases your fatigue (^ω^)✨',
          'Sending calm warmth from both hands—please take good care of yourself too ✦',
        ],
        mouseReact: [
          'Smooth, poised pointer glide—my desk mouse tracks every quiet turn with you ✨',
          'Watching how decisively you move the mouse, I know you have a clear plan ♡',
          'Steady clicks and composed motion; I’m keeping pace on your right ✦',
        ],
        taskComplete: [
          'Well done—another turn gracefully completed ({tokens} Token · {dur}). Take a sip of water ♡',
          'Everything wrapped cleanly ✨ {tokens} Token across {dur}; lovely progress.',
          'Another milestone laid down calmly ({tokens} Token · {dur}). Right here for the next step ✦',
        ],
        idleStretch: [
          'A slow, poised stretch—drop your shoulders and take one calm breath with me ☀️',
          'Even busy hours deserve a unhurried pause to stretch and reset ✨',
          'Unwinding gently so the next hour feels effortless ♡',
        ],
        idleRadar: [
          'Ears turning quietly, keeping watch over every subtle shift in the workspace ✦',
          'Starlight flows softly; everything around us is calm, so stay comfortably focused ✨',
          'A quiet sweep of the room—nothing will disturb your flow ♡',
        ],
        idleDoze: [
          'Resting my eyes quietly in the warm glow... call my name whenever you need me 🌙',
          'Even a brief stillness helps us walk farther together 💤',
          'Mmm... Your steady rhythm makes even a light rest feel peaceful ♡',
        ],
        incompleteLead: [
          'Sorted what still needs changing ♡',
          'A few edits left to wrap cleanly ✨',
          'Pinned the key fixes beside you ✦',
        ],
      },
    },
  };

  let state = null;
  let sim = null;
  let hostEl = null;
  let cachedLocale = 'zh';
  let cachedLocaleAt = 0;
  function detectAntigravityLocale(force = false) {
    if (state?.language === 'zh' || state?.language === 'en') {
      cachedLocale = state.language;
      return cachedLocale;
    }
    const now = Date.now();
    if (!force && now - cachedLocaleAt < 5000) return cachedLocale;
    cachedLocaleAt = now;

    let enScore = 0;
    let zhScore = 0;
    try {
      const nodes = document.querySelectorAll('h1,h2,h3,button,[role="tab"],[placeholder],[aria-label],[contenteditable="true"],textarea');
      let scanned = 0;
      const sampleChunks = [];
      for (const el of nodes) {
        if (!el || (hostEl && (el.id === HOST_ID || hostEl.contains(el)))) continue;
        const txt = String(el.getAttribute?.('placeholder') || el.getAttribute?.('aria-label') || el.textContent || '').trim();
        if (txt) sampleChunks.push(txt.slice(0, 120));
        if (++scanned >= 48) break;
      }
      const joined = sampleChunks.join(' \n ');
      const lower = joined.toLowerCase();
      for (const cue of ['what should we build today', 'ask anything', 'terminal', 'files', 'review']) {
        if (lower.includes(cue)) enScore += (cue.length > 10 ? 2 : 1);
      }
      for (const cue of ['输入消息', '文件', '终端', '审查', '今天想构建', '提问']) {
        if (joined.includes(cue)) zhScore += (cue.length >= 3 ? 2 : 1);
      }
    } catch (err) { logSwallowed('detectLocale', err); }

    if (zhScore > enScore) { cachedLocale = 'zh'; return 'zh'; }
    if (enScore > zhScore) { cachedLocale = 'en'; return 'en'; }
    const docLang = String(document.documentElement?.lang || '').toLowerCase();
    if (docLang.startsWith('zh')) { cachedLocale = 'zh'; return 'zh'; }
    if (docLang.startsWith('en')) { cachedLocale = 'en'; return 'en'; }
    const navLang = String((navigator.languages && navigator.languages[0]) || navigator.language || '').toLowerCase();
    cachedLocale = navLang.startsWith('zh') ? 'zh' : 'en';
    return cachedLocale;
  }
  const getLocale = () => detectAntigravityLocale(false);
  function t(key, vars = {}) {
    const loc = getLocale();
    const raw = (I18N[loc] && I18N[loc][key]) ?? I18N.zh[key] ?? key;
    return String(raw).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  }

  const quoteBags = new Map();
  function pickNextQuote(key, list) {
    if (!Array.isArray(list) || list.length === 0) return '';
    let entry = quoteBags.get(key);
    if (!entry) { entry = { bag: [], last: '' }; quoteBags.set(key, entry); }
    if (entry.bag.length === 0) {
      entry.bag = list.slice();
      for (let i = entry.bag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = entry.bag[i]; entry.bag[i] = entry.bag[j]; entry.bag[j] = tmp;
      }
      if (entry.bag.length > 1 && entry.bag[entry.bag.length - 1] === entry.last) {
        const swapIdx = Math.floor(Math.random() * (entry.bag.length - 1));
        const tmp = entry.bag[entry.bag.length - 1];
        entry.bag[entry.bag.length - 1] = entry.bag[swapIdx];
        entry.bag[swapIdx] = tmp;
      }
    }
    const next = entry.bag.pop();
    entry.last = next;
    return next;
  }
  function pickOwnerCustomLine(action, vars = {}) {
    if ((_part_ownerQuota ? typeof _part_ownerQuota.ownerStyleData : 'undefined') === 'undefined' || !(_part_ownerQuota?.ownerStyleData)?.config?.enabled) return '';
    const rawPool = (_part_ownerQuota?.ownerStyleData)?.profile?.customLines?.[action];
    if (!Array.isArray(rawPool) || rawPool.length === 0) return '';
    const pool = rawPool.map((x) => String(x || '').trim()).filter(Boolean);
    if (!pool.length) return '';
    const chosen = pickNextQuote(`custom:${getLocale()}:${action}`, pool);
    return String(chosen).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  }
  function pickAgeQuote(action, vars = {}) {
    const custom = pickOwnerCustomLine(action, vars);
    if (custom) return custom;
    const loc = getLocale();
    const pool = AGE_ACTION_QUOTES[loc]?.default?.[action]
      || AGE_ACTION_QUOTES.zh.default?.[action]
      || [];
    const chosen = pickNextQuote(`${loc}:default:${action}`, pool);
    return String(chosen).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  }

  const KEY_ROWS_21 = [
    [['Escape', 'Esc', 1], ['KeyQ', 'Q', 1], ['KeyW', 'W', 1], ['KeyE', 'E', 1], ['KeyR', 'R', 1], ['Backspace', '⌫', 1, 'right']],
    [['Tab', 'Tab', 1], ['KeyA', 'A', 1], ['KeyS', 'S', 1], ['KeyD', 'D', 1], ['KeyF', 'F', 1], ['Enter', '↵', 1, 'right']],
    [['ShiftLeft', 'Shift', 1.28], ['KeyZ', 'Z', 1], ['KeyX', 'X', 1], ['KeyC', 'C', 1], ['KeyV', 'V', 1], ['Slash', '/', 1, 'right']],
    [['ControlLeft', 'Ctrl', 1.35], ['AltLeft', 'Alt', 1.1], ['Space', 'Space', 3.55, 'space']],
  ].map((row) => row.map(([code, label, span, side = 'left']) => ({ code, label, span, side })));

  // Full-size 104-key ANSI layout (main block + F1-F12 + PrtSc/ScrLk/Pause + Nav/Arrows + full Numpad)
  // Coordinates normalized to [0..1] x [0..1] inside DESK_KB_QUAD; overridden automatically if manifest exports deskKeys104.
  const TOTAL_KB_UNITS = 22.5;
  function buildCanonicalDeskKeys104() {
    const out = [];
    const addRow = (uOff, v, vh, items, gapU = 0.08) => {
      let cur = uOff;
      for (const it of items) {
        if (it[0] === '_gap') { cur += it[1]; continue; }
        const [code, label, span, side = 'left', group = 'alpha', vSpan = 1] = it;
        const uw = (span - gapU) / TOTAL_KB_UNITS;
        out.push({
          code,
          label,
          span,
          side,
          group,
          u: cur / TOTAL_KB_UNITS,
          v,
          uw: Math.max(0.012, uw),
          vh: vSpan === 2 ? vh * 2 + 0.02 : vh,
        });
        cur += span;
      }
    };
    const rH = 0.14;
    // Row 0: Function row (16 keys)
    addRow(0, 0.02, rH, [
      ['Escape', 'Esc', 1.0, 'left', 'fn'], ['_gap', 1.0],
      ['F1', 'F1', 1, 'left', 'fn'], ['F2', 'F2', 1, 'left', 'fn'], ['F3', 'F3', 1, 'left', 'fn'], ['F4', 'F4', 1, 'left', 'fn'], ['_gap', 0.5],
      ['F5', 'F5', 1, 'left', 'fn'], ['F6', 'F6', 1, 'left', 'fn'], ['F7', 'F7', 1, 'right', 'fn'], ['F8', 'F8', 1, 'right', 'fn'], ['_gap', 0.5],
      ['F9', 'F9', 1, 'right', 'fn'], ['F10', 'F10', 1, 'right', 'fn'], ['F11', 'F11', 1, 'right', 'fn'], ['F12', 'F12', 1, 'right', 'fn'], ['_gap', 0.25],
      ['PrintScreen', 'PrtSc', 1, 'right', 'nav'], ['ScrollLock', 'ScrLk', 1, 'right', 'nav'], ['Pause', 'Pause', 1, 'right', 'nav'],
    ]);
    // Row 1: Number row + Nav top + Numpad top (21 keys)
    addRow(0, 0.20, rH, [
      ['Backquote', '`', 1, 'left', 'alpha'], ['Digit1', '1', 1, 'left', 'alpha'], ['Digit2', '2', 1, 'left', 'alpha'], ['Digit3', '3', 1, 'left', 'alpha'],
      ['Digit4', '4', 1, 'left', 'alpha'], ['Digit5', '5', 1, 'left', 'alpha'], ['Digit6', '6', 1, 'right', 'alpha'], ['Digit7', '7', 1, 'right', 'alpha'],
      ['Digit8', '8', 1, 'right', 'alpha'], ['Digit9', '9', 1, 'right', 'alpha'], ['Digit0', '0', 1, 'right', 'alpha'], ['Minus', '-', 1, 'right', 'alpha'],
      ['Equal', '=', 1, 'right', 'alpha'], ['Backspace', '⌫', 2, 'right', 'mod'], ['_gap', 0.25],
      ['Insert', 'Ins', 1, 'right', 'nav'], ['Home', 'Home', 1, 'right', 'nav'], ['PageUp', 'PgUp', 1, 'right', 'nav'], ['_gap', 0.25],
      ['NumLock', 'Num', 1, 'right', 'numop'], ['NumpadDivide', 'Num/', 1, 'right', 'numop'], ['NumpadMultiply', 'Num*', 1, 'right', 'numop'], ['NumpadSubtract', 'Num-', 1, 'right', 'numop'],
    ]);
    // Row 2: Tab/QWERTY + Nav bot + Numpad 7-9 & tall + (21 keys)
    addRow(0, 0.36, rH, [
      ['Tab', 'Tab', 1.5, 'left', 'mod'], ['KeyQ', 'Q', 1, 'left', 'alpha'], ['KeyW', 'W', 1, 'left', 'alpha'], ['KeyE', 'E', 1, 'left', 'alpha'],
      ['KeyR', 'R', 1, 'left', 'alpha'], ['KeyT', 'T', 1, 'left', 'alpha'], ['KeyY', 'Y', 1, 'right', 'alpha'], ['KeyU', 'U', 1, 'right', 'alpha'],
      ['KeyI', 'I', 1, 'right', 'alpha'], ['KeyO', 'O', 1, 'right', 'alpha'], ['KeyP', 'P', 1, 'right', 'alpha'], ['BracketLeft', '[', 1, 'right', 'alpha'],
      ['BracketRight', ']', 1, 'right', 'alpha'], ['Backslash', '\\', 1.5, 'right', 'alpha'], ['_gap', 0.25],
      ['Delete', 'Del', 1, 'right', 'nav'], ['End', 'End', 1, 'right', 'nav'], ['PageDown', 'PgDn', 1, 'right', 'nav'], ['_gap', 0.25],
      ['Numpad7', '7', 1, 'right', 'num'], ['Numpad8', '8', 1, 'right', 'num'], ['Numpad9', '9', 1, 'right', 'num'], ['NumpadAdd', 'Num+', 1, 'right', 'numop', 2],
    ]);
    // Row 3: Caps/ASDF + Numpad 4-6 (16 keys)
    addRow(0, 0.52, rH, [
      ['CapsLock', 'Caps', 1.75, 'left', 'mod'], ['KeyA', 'A', 1, 'left', 'alpha'], ['KeyS', 'S', 1, 'left', 'alpha'], ['KeyD', 'D', 1, 'left', 'alpha'],
      ['KeyF', 'F', 1, 'left', 'alpha'], ['KeyG', 'G', 1, 'left', 'alpha'], ['KeyH', 'H', 1, 'right', 'alpha'], ['KeyJ', 'J', 1, 'right', 'alpha'],
      ['KeyK', 'K', 1, 'right', 'alpha'], ['KeyL', 'L', 1, 'right', 'alpha'], ['Semicolon', ';', 1, 'right', 'alpha'], ['Quote', "'", 1, 'right', 'alpha'],
      ['Enter', '↵', 2.25, 'right', 'mod'], ['_gap', 3.5],
      ['Numpad4', '4', 1, 'right', 'num'], ['Numpad5', '5', 1, 'right', 'num'], ['Numpad6', '6', 1, 'right', 'num'],
    ]);
    // Row 4: Shift/ZXCV + ArrowUp + Numpad 1-3 & tall NumpadEnter (17 keys)
    addRow(0, 0.68, rH, [
      ['ShiftLeft', 'Shift', 2.25, 'left', 'mod'], ['KeyZ', 'Z', 1, 'left', 'alpha'], ['KeyX', 'X', 1, 'left', 'alpha'], ['KeyC', 'C', 1, 'left', 'alpha'],
      ['KeyV', 'V', 1, 'left', 'alpha'], ['KeyB', 'B', 1, 'left', 'alpha'], ['KeyN', 'N', 1, 'right', 'alpha'], ['KeyM', 'M', 1, 'right', 'alpha'],
      ['Comma', ',', 1, 'right', 'alpha'], ['Period', '.', 1, 'right', 'alpha'], ['Slash', '/', 1, 'right', 'alpha'], ['ShiftRight', 'RShift', 2.75, 'right', 'mod'], ['_gap', 1.25],
      ['ArrowUp', '↑', 1, 'right', 'arrow'], ['_gap', 1.25],
      ['Numpad1', '1', 1, 'right', 'num'], ['Numpad2', '2', 1, 'right', 'num'], ['Numpad3', '3', 1, 'right', 'num'], ['NumpadEnter', 'N↵', 1, 'right', 'numop', 2],
    ]);
    // Row 5: Bottom row + Arrows + Numpad0/Decimal (13 keys)
    addRow(0, 0.84, rH, [
      ['ControlLeft', 'Ctrl', 1.25, 'left', 'mod'], ['MetaLeft', 'Win', 1.25, 'left', 'mod'], ['AltLeft', 'Alt', 1.25, 'left', 'mod'],
      ['Space', 'Space', 6.25, 'space', 'space'],
      ['AltRight', 'RAlt', 1.25, 'right', 'mod'], ['MetaRight', 'RWin', 1.25, 'right', 'mod'], ['ContextMenu', 'Menu', 1.25, 'right', 'mod'], ['ControlRight', 'RCtrl', 1.25, 'right', 'mod'], ['_gap', 0.25],
      ['ArrowLeft', '←', 1, 'right', 'arrow'], ['ArrowDown', '↓', 1, 'right', 'arrow'], ['ArrowRight', '→', 1, 'right', 'arrow'], ['_gap', 0.25],
      ['Numpad0', '0', 2, 'right', 'num'], ['NumpadDecimal', '.', 1, 'right', 'num'],
    ]);
    return out.map((k) => ({
      ...k,
      u: Number((1 - (k.u + k.uw)).toFixed(5)),
      v: Number((1 - (k.v + k.vh)).toFixed(5)),
      side: k.side === 'left' ? 'right' : k.side === 'right' ? 'left' : k.side,
    }));
  }
  const CANONICAL_DESK_KEYS_104 = buildCanonicalDeskKeys104();
  function normalizeDeskKeysList(rawList) {
    if (!Array.isArray(rawList) || rawList.length < 40) return CANONICAL_DESK_KEYS_104;
    const normSide = (code, s) => {
      if (code === 'Space') return 'space';
      const v = String(s || '').trim().toLowerCase();
      if (v === 'l' || v === 'left') return 'left';
      if (v === 's' || v === 'space') return 'space';
      return 'right';
    };
    const fallbackLabel = (code, lbl) => {
      const s = String(lbl ?? '').trim();
      if (s) return s;
      if (code === 'Space') return 'Space';
      return String(code || '').replace(/^Key|^Digit|^Numpad/, '');
    };
    const out = [];
    for (const it of rawList) {
      if (Array.isArray(it) && it.length >= 6) {
        const code = String(it[4]);
        out.push({ u: Number(it[0]) || 0, v: Number(it[1]) || 0, uw: Number(it[2]) || 0.03, vh: Number(it[3]) || 0.14, code, label: fallbackLabel(code, it[5]), side: normSide(code, it[6]), group: String(it[7] || 'alpha') });
      } else if (it && typeof it === 'object' && it.code) {
        const code = String(it.code);
        out.push({ u: Number(it.u) || 0, v: Number(it.v) || 0, uw: Number(it.uw) || 0.03, vh: Number(it.vh) || 0.14, code, label: fallbackLabel(code, it.label), side: normSide(code, it.side), group: String(it.group || 'alpha') });
      }
    }
    return out.length >= 40 ? out : CANONICAL_DESK_KEYS_104;
  }
  let DESK_KEYS = normalizeDeskKeysList(activeGeom.deskKeys104);
  let DESK_KEY_BY_CODE = new Map(DESK_KEYS.map((k) => [k.code, k]));
  const EXTENDED_KEYS_103 = [
    'Escape', 'KeyQ', 'KeyW', 'KeyE', 'KeyR', 'Backspace', 'Tab', 'KeyA', 'KeyS', 'KeyD', 'KeyF', 'Enter',
    'ShiftLeft', 'KeyZ', 'KeyX', 'KeyC', 'KeyV', 'Slash', 'ControlLeft', 'AltLeft', 'Space',
    'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'KeyB', 'KeyN', 'KeyM',
    'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
    'Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period',
    'CapsLock', 'ShiftRight', 'ControlRight', 'AltRight', 'MetaLeft', 'MetaRight', 'ContextMenu',
    'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
    'PrintScreen', 'ScrollLock', 'Pause',
    'Insert', 'Home', 'PageUp', 'Delete', 'End', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'NumLock', 'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadDecimal',
    'Numpad0', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad4', 'Numpad5', 'Numpad6', 'Numpad7', 'Numpad8', 'Numpad9',
  ];
  function decodeExtendedMaskWords(raw) {
    let words = null;
    if (typeof raw === 'string' && raw.startsWith('MASK:')) {
      words = raw.slice(5).split(',').map((p) => Number.parseInt(p || '0', 10));
    } else if (Array.isArray(raw)) {
      words = raw.map((v) => Number(v) || 0);
    }
    if (!words || !words.length) return [];
    const out = [];
    for (let i = 0; i < EXTENDED_KEYS_103.length; i++) {
      const wi = Math.floor(i / 30);
      const bi = i % 30;
      if (((Number(words[wi]) || 0) & (1 << bi)) !== 0) out.push(EXTENDED_KEYS_103[i]);
    }
    return out;
  }
  const KEY_FINGER_MAP = {
    Space: { side: 'space', finger: 0 },
    AltLeft: { side: 'left', finger: 0 }, MetaLeft: { side: 'left', finger: 0 },
    Digit4: { side: 'left', finger: 1 }, Digit5: { side: 'left', finger: 1 }, KeyR: { side: 'left', finger: 1 }, KeyT: { side: 'left', finger: 1 },
    KeyF: { side: 'left', finger: 1 }, KeyG: { side: 'left', finger: 1 }, KeyV: { side: 'left', finger: 1 }, KeyB: { side: 'left', finger: 1 },
    F4: { side: 'left', finger: 1 }, F5: { side: 'left', finger: 1 }, F6: { side: 'left', finger: 1 },
    Digit3: { side: 'left', finger: 2 }, KeyE: { side: 'left', finger: 2 }, KeyD: { side: 'left', finger: 2 }, KeyC: { side: 'left', finger: 2 }, F3: { side: 'left', finger: 2 },
    Digit2: { side: 'left', finger: 3 }, KeyW: { side: 'left', finger: 3 }, KeyS: { side: 'left', finger: 3 }, KeyX: { side: 'left', finger: 3 }, F2: { side: 'left', finger: 3 },
    Escape: { side: 'left', finger: 4 }, Backquote: { side: 'left', finger: 4 }, Digit1: { side: 'left', finger: 4 }, Tab: { side: 'left', finger: 4 }, KeyQ: { side: 'left', finger: 4 },
    CapsLock: { side: 'left', finger: 4 }, KeyA: { side: 'left', finger: 4 }, ShiftLeft: { side: 'left', finger: 4 }, KeyZ: { side: 'left', finger: 4 }, ControlLeft: { side: 'left', finger: 4 }, F1: { side: 'left', finger: 4 },
    AltRight: { side: 'right', finger: 0 }, MetaRight: { side: 'right', finger: 0 }, ContextMenu: { side: 'right', finger: 0 },
    Digit6: { side: 'right', finger: 1 }, Digit7: { side: 'right', finger: 1 }, KeyY: { side: 'right', finger: 1 }, KeyU: { side: 'right', finger: 1 },
    KeyH: { side: 'right', finger: 1 }, KeyJ: { side: 'right', finger: 1 }, KeyN: { side: 'right', finger: 1 }, KeyM: { side: 'right', finger: 1 },
    F7: { side: 'right', finger: 1 }, F8: { side: 'right', finger: 1 },
    Digit8: { side: 'right', finger: 2 }, KeyI: { side: 'right', finger: 2 }, KeyK: { side: 'right', finger: 2 }, Comma: { side: 'right', finger: 2 }, F9: { side: 'right', finger: 2 },
    Digit9: { side: 'right', finger: 3 }, KeyO: { side: 'right', finger: 3 }, KeyL: { side: 'right', finger: 3 }, Period: { side: 'right', finger: 3 }, F10: { side: 'right', finger: 3 },
    Digit0: { side: 'right', finger: 4 }, Minus: { side: 'right', finger: 4 }, Equal: { side: 'right', finger: 4 }, Backspace: { side: 'right', finger: 4 },
    KeyP: { side: 'right', finger: 4 }, BracketLeft: { side: 'right', finger: 4 }, BracketRight: { side: 'right', finger: 4 }, Backslash: { side: 'right', finger: 4 },
    Semicolon: { side: 'right', finger: 4 }, Quote: { side: 'right', finger: 4 }, Enter: { side: 'right', finger: 4 },
    Slash: { side: 'right', finger: 4 }, ShiftRight: { side: 'right', finger: 4 }, ControlRight: { side: 'right', finger: 4 },
    F11: { side: 'right', finger: 4 }, F12: { side: 'right', finger: 4 },
    PrintScreen: { side: 'right', finger: 4 }, ScrollLock: { side: 'right', finger: 4 }, Pause: { side: 'right', finger: 4 },
    Insert: { side: 'right', finger: 2 }, Home: { side: 'right', finger: 3 }, PageUp: { side: 'right', finger: 4 },
    Delete: { side: 'right', finger: 2 }, End: { side: 'right', finger: 3 }, PageDown: { side: 'right', finger: 4 },
    ArrowUp: { side: 'right', finger: 2 }, ArrowDown: { side: 'right', finger: 2 }, ArrowLeft: { side: 'right', finger: 1 }, ArrowRight: { side: 'right', finger: 3 },
    NumLock: { side: 'right', finger: 1 }, NumpadDivide: { side: 'right', finger: 2 }, NumpadMultiply: { side: 'right', finger: 3 }, NumpadSubtract: { side: 'right', finger: 4 },
    Numpad7: { side: 'right', finger: 1 }, Numpad8: { side: 'right', finger: 2 }, Numpad9: { side: 'right', finger: 3 }, NumpadAdd: { side: 'right', finger: 4 },
    Numpad4: { side: 'right', finger: 1 }, Numpad5: { side: 'right', finger: 2 }, Numpad6: { side: 'right', finger: 3 },
    Numpad1: { side: 'right', finger: 1 }, Numpad2: { side: 'right', finger: 2 }, Numpad3: { side: 'right', finger: 3 }, NumpadEnter: { side: 'right', finger: 4 },
    Numpad0: { side: 'right', finger: 0 }, NumpadDecimal: { side: 'right', finger: 3 },
  };
  const HOME_FINGER_KEYS = {
    left: ['Space', 'KeyF', 'KeyD', 'KeyS', 'KeyA'],
    right: ['Space', 'KeyJ', 'KeyK', 'KeyL', 'Enter'],
  };
  const FINGER_MAX_LEN = [34, 40, 42, 40, 35];
  const FINGER_BASE_R = [5.1, 4.5, 4.6, 4.3, 3.9];
  const FINGER_TIP_R = [4.1, 3.7, 3.8, 3.5, 3.2];
  const SKIN_INK = '#6d4d6d';
  const PALM_LOCAL_REST_Y = [12, -2, -5, -1, 4];
  function getIdleGestureArmMask(ia, iaEnv, perch) {
    if (!ia || ia === 'none' || iaEnv <= 0.01) return { left: 0, right: 0 };
    const m = smoothStep(clamp(iaEnv, 0, 1));
    if (ia === 'stretch_yawn' || ia === 'warm_paws') return { left: m, right: m };
    if (ia === 'desk_doze') return perch ? { left: 0, right: 0 } : { left: m, right: m };
    if (ia === 'catch_star') return { left: m, right: 0 };
    if (['chin_rest', 'sip_milk_tea', 'groom_paw', 'play_tail', 'peek_master', 'count_stars'].includes(ia)) return { left: 0, right: m };
    return { left: 0, right: 0 };
  }
  const REACH_PAD_X = 160;
  const REACH_PAD_TOP = 130;
  const REACH_PAD_BOT = 90;
  const STAR_PALETTES = [
    ['#38bdf8', '#818cf8', '#f472b6', '#fbbf24'],
    ['#f472b6', '#a78bfa', '#38bdf8', '#f59e0b'],
    ['#fbbf24', '#f472b6', '#818cf8', '#38bdf8'],
  ];

  const SPECIAL_LABELS_BY_LOCALE = {
    zh: {
      ' ': '空格', Space: '空格', Enter: '回车 ↵', NumpadEnter: '小键盘↵', Backspace: '退格 ⌫',
      Tab: 'Tab ⇥', Escape: 'Esc', CapsLock: 'Caps', ShiftLeft: 'Shift', ShiftRight: 'RShift',
      ControlLeft: 'Ctrl', ControlRight: 'RCtrl', AltLeft: 'Alt', AltRight: 'RAlt',
      MetaLeft: 'Win', MetaRight: 'RWin', ContextMenu: '菜单',
      Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
      PrintScreen: 'PrtSc', ScrollLock: 'ScrLk', Pause: 'Pause', NumLock: 'Num',
      Insert: 'Ins', Home: 'Home', PageUp: 'PgUp', Delete: 'Del', End: 'End', PageDown: 'PgDn',
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      NumpadDivide: 'Num/', NumpadMultiply: 'Num*', NumpadSubtract: 'Num-', NumpadAdd: 'Num+', NumpadDecimal: 'Num.',
    },
    en: {
      ' ': 'Space', Space: 'Space', Enter: 'Enter ↵', NumpadEnter: 'Num ↵', Backspace: 'Back ⌫',
      Tab: 'Tab ⇥', Escape: 'Esc', CapsLock: 'Caps', ShiftLeft: 'Shift', ShiftRight: 'RShift',
      ControlLeft: 'Ctrl', ControlRight: 'RCtrl', AltLeft: 'Alt', AltRight: 'RAlt',
      MetaLeft: 'Win', MetaRight: 'RWin', ContextMenu: 'Menu',
      Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
      Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
      PrintScreen: 'PrtSc', ScrollLock: 'ScrLk', Pause: 'Pause', NumLock: 'Num',
      Insert: 'Ins', Home: 'Home', PageUp: 'PgUp', Delete: 'Del', End: 'End', PageDown: 'PgDn',
      ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
      NumpadDivide: 'Num/', NumpadMultiply: 'Num*', NumpadSubtract: 'Num-', NumpadAdd: 'Num+', NumpadDecimal: 'Num.',
    },
  };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
  const easeInOutCubic = (t) => { const x = clamp(t, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const smoothStep = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
  const hash1D = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123; return x - Math.floor(x); };
  const valueNoise1D = (x) => { const i = Math.floor(x); return lerp(hash1D(i), hash1D(i + 1), smoothStep(x - i)); };
  const fbm1D = (t, seed = 0, octaves = 3) => {
    let sum = 0, amp = 0.5, freq = 1, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += (valueNoise1D(t * freq + seed + i * 19.31) * 2 - 1) * amp;
      norm += amp; amp *= 0.5; freq *= 2.03;
    }
    return norm > 0 ? sum / norm : 0;
  };

  const _idleDurCfg = (SHARED_RULES.idleActionDurations && typeof SHARED_RULES.idleActionDurations === 'object') ? SHARED_RULES.idleActionDurations : {};
  const _idleDur = (id, fb) => (Number.isFinite(Number(_idleDurCfg[id])) && Number(_idleDurCfg[id]) > 0 ? Number(_idleDurCfg[id]) : fb);
  const IDLE_MICRO_ACTIONS = [
    { id: 'stretch_yawn', dur: _idleDur('stretch_yawn', 3.8), perchOk: true, labelZh: '伸懒腰打哈欠', labelEn: 'Stretch & Yawn', quoteKey: 'idleStretch', times: ['morning', 'afternoon'], scenes: ['casual', 'comfort'] },
    { id: 'ear_radar', dur: _idleDur('ear_radar', 3.2), perchOk: true, labelZh: '猫耳雷达扫描', labelEn: 'Ear Radar Scan', quoteKey: 'idleRadar', times: ['morning', 'afternoon', 'evening'], scenes: ['academic', 'turbo'] },
    { id: 'desk_doze', dur: _idleDur('desk_doze', 4.6), perchOk: true, labelZh: '桌边浅眠打盹', labelEn: 'Cozy Doze', quoteKey: 'idleDoze', times: ['afternoon', 'late_night'], scenes: ['night', 'comfort'] },
    { id: 'sip_milk_tea', dur: _idleDur('sip_milk_tea', 4.0), perchOk: true, labelZh: '喝口星光奶茶', labelEn: 'Sip Milk Tea', zh: '咕嘟咕嘟~ 温热星光芋泥奶茶真好喝喵 🧋✨', en: 'Sip sip~ Warm starry taro milk tea tastes heavenly 🧋✨', times: ['afternoon', 'evening'], scenes: ['comfort', 'casual'] },
    { id: 'groom_paw', dur: _idleDur('groom_paw', 3.4), perchOk: true, labelZh: '舔舔小肉垫', labelEn: 'Groom Paw', zh: '舔舔爪背整理一下软毛~ 保持满分可爱度 🐾', en: 'Grooming my paw neatly—gotta stay spotless and cute 🐾', times: ['morning', 'afternoon'], scenes: ['casual'] },
    { id: 'play_tail', dur: _idleDur('play_tail', 3.8), perchOk: true, labelZh: '逗逗自家尾巴', labelEn: 'Play With Tail', zh: '唔… 这条毛茸茸星空尾巴自己晃起来了喵！别跑~', en: 'Hup! My fluffy starry tail has a mind of its own—gotcha!', times: ['morning', 'evening'], scenes: ['casual', 'turbo'] },
    { id: 'catch_star', dur: _idleDur('catch_star', 3.8), perchOk: true, labelZh: '扑抓流浪星晶', labelEn: 'Catch Crystal Star', zh: '咻——抓到一颗溜过桌面上的迷路小星星啦 ✦', en: 'Swish—caught a wandering star crystal mid-air ✦', times: ['evening', 'late_night'], scenes: ['casual', 'academic'] },
    { id: 'chin_rest', dur: _idleDur('chin_rest', 3.8), perchOk: true, labelZh: '单手托腮思考', labelEn: 'Chin Rest Think', zh: '嗯……单手托腮陪主人一起琢磨这段逻辑喵 ✦', en: 'Hmm... resting my chin while thinking through this with you ✦', times: ['morning', 'afternoon', 'evening'], scenes: ['academic', 'casual'] },
    { id: 'look_around', dur: _idleDur('look_around', 3.6), perchOk: true, labelZh: '好奇左顾右盼', labelEn: 'Curious Look Around', zh: '左瞧瞧、右看看~ 工作区今天也很安全宁静呢 ✨', en: 'Peeking left, peeking right~ Everything looks peaceful today ✨', times: ['morning', 'afternoon'], scenes: ['casual', 'academic'] },
    { id: 'shift_posture', dur: _idleDur('shift_posture', 2.8), perchOk: true, labelZh: '软乎扭扭换姿', labelEn: 'Shift Posture', zh: '扭扭身子换个舒服姿态~ 弹性满格准备就绪 🎀', en: 'Wiggling into a comfier perch—bouncy and ready 🎀', times: ['morning', 'afternoon', 'evening'], scenes: ['casual', 'turbo'] },
    { id: 'count_stars', dur: _idleDur('count_stars', 3.8), perchOk: true, labelZh: '抬头数数星星', labelEn: 'Count Stars', zh: '一颗星、两颗星、三颗星… 主人的代码比星河还亮呢 🌟', en: 'One star, two stars, three stars... your code shines brighter 🌟', times: ['evening', 'late_night'], scenes: ['night', 'casual'] },
    { id: 'peek_master', dur: _idleDur('peek_master', 3.6), perchOk: true, labelZh: '歪头眨眼偷瞄', labelEn: 'Playful Wink Peek', zh: '悄悄歪头眨眼偷瞄主人一眼~ 有没有认真写代码呀 (ゝ∀･)♡', en: 'Leaning in with a sneaky wink~ Staying focused over there? (ゝ∀･)♡', times: ['morning', 'afternoon', 'evening'], scenes: ['casual', 'comfort'] },
    { id: 'wipe_keyboard', dur: _idleDur('wipe_keyboard', 3.6), perchOk: false, labelZh: '拂拭键盘灰尘', labelEn: 'Wipe Keyboard', zh: '沙沙沙~ 用软绵袖口替主人擦亮每颗星光键帽 ✨', en: 'Brush brush~ Polishing every starry keycap with my soft cuff ✨', times: ['morning', 'afternoon'], scenes: ['academic', 'casual'] },
    { id: 'warm_paws', dur: _idleDur('warm_paws', 3.6), perchOk: true, labelZh: '捧手哈气暖爪', labelEn: 'Warm Both Paws', zh: '呼——把双爪合在颊边暖烘烘地捂一捂好舒服 ♡', en: 'Puff~ Warming both little hands near my cheeks feels so cozy ♡', times: ['morning', 'late_night'], scenes: ['night', 'comfort'] },
    { id: 'music_bob', dur: _idleDur('music_bob', 3.8), perchOk: true, labelZh: '轻快哼歌晃脑', labelEn: 'Music Rhythm Bob', zh: '啦啦啦~ 伴着敲键节拍晃起小脑袋和耳朵 ♪✨', en: 'La la la~ Bobbing my head and ears to a happy coding beat ♪✨', times: ['afternoon', 'evening'], scenes: ['turbo', 'casual'] },
    { id: 'double_blink_daze', dur: _idleDur('double_blink_daze', 2.8), perchOk: true, labelZh: '迷糊连眨发呆', labelEn: 'Double-Blink Daze', zh: '眨眨… 再眨眨… 突然在星光里发了一秒钟甜梦呆 💫', en: 'Blink blink... drifting in a tiny daydream for one cozy second 💫', times: ['afternoon', 'late_night'], scenes: ['night', 'comfort'] },
  ];
  const IDLE_MICRO_ACTION_BY_ID = new Map(IDLE_MICRO_ACTIONS.map((a) => [a.id, a]));
  const localDateKey = (ms = Date.now()) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const escHtml = (s) => String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  function formatUsd(usd) {
    const v = Math.max(0, Number(usd) || 0);
    if (!v) return '$0.000';
    return '$' + v.toFixed(v < 0.001 ? 5 : v < 0.1 ? 4 : v < 1 ? 3 : 2);
  }
  function formatDurationMs(ms) {
    const s = Math.max(0, Number(ms) || 0) / 1000;
    if (s < 1) return Math.round(s * 1000) + 'ms';
    if (s < 60) return s.toFixed(1) + 's';
    const m = Math.floor(s / 60), rem = Math.round(s % 60);
    return m < 60 ? (rem === 60 ? `${m + 1}m 0s` : `${m}m ${rem}s`) : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }
  function formatCompactTokens(tokens) {
    const safe = Math.max(0, Math.round(Number(tokens) || 0));
    if (safe < 1000) return String(safe);
    if (safe < 1_000_000) return (safe / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return (safe / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  }
  const formatStatDisplay = (raw) => {
    if (!raw) return '';
    const labels = SPECIAL_LABELS_BY_LOCALE[getLocale()] || SPECIAL_LABELS_BY_LOCALE.zh;
    if (labels[raw]) return labels[raw];
    if (/^[a-z]$/i.test(raw)) return raw.toUpperCase();
    if (raw.startsWith('Key') && raw.length === 4) return raw.slice(3);
    if (raw.startsWith('Digit') && raw.length === 6) return raw.slice(5);
    return raw;
  };
  const resolveMilestone = (_tok, _overrideId) => MILESTONE_STAGES[0];
  const isErrorTaskEvent = (ev) =>
    Boolean(ev && (ev.error || /^(error|fail|failure)$/i.test(ev.status || ev.outcome || '') || /(error|fail|abort|timeout|cancel|exception)/i.test(ev.terminationReason || '')));

  function detectScenePersona(ev, o) {
    const scCfg = (SHARED_RULES.sceneDetection && typeof SHARED_RULES.sceneDetection === 'object') ? SHARED_RULES.sceneDetection : {};
    const hr = Number.isFinite(o.localHour) ? ((Math.floor(o.localHour) % 24) + 24) % 24 : new Date().getHours();
    const kps = Math.max(0, Number(o.keysPer5s) || 0);
    const idleSec = Math.max(0, Number(o.idleSec) || 0);
    const evObj = (ev && typeof ev === 'object') ? ev : null;
    const m = evObj ? String(evObj.rawModelName || evObj.modelName || '').toLowerCase() : '';
    const tot = evObj ? Math.max(Number(evObj.totalTokens) || 0, (Number(evObj.inputTokens) || 0) + (Number(evObj.cacheReadTokens) || 0) + (Number(evObj.outputTokens) || 0)) : 0;
    const dur = evObj ? Math.max(0, Number(evObj.durationMs) || 0) : 0;
    const costUsd = evObj ? Math.max(0, Number(evObj.totalCostUsd) || 0) : 0;
    const rcLimit = Number(scCfg.comfortRecentCompleteSec) || 25;
    const comfortWindowOk = o.recentCompleteSec == null
      ? true
      : (Number.isFinite(Number(o.recentCompleteSec)) && Number(o.recentCompleteSec) >= 0 && Number(o.recentCompleteSec) <= rcLimit);
    if (comfortWindowOk && (costUsd >= (Number(scCfg.comfortCostUsd) || 0.15) || dur >= (Number(scCfg.comfortDurationMs) || 120000))) return 'comfort';
    if (kps >= (Number(scCfg.turboKeysPer5s) || 12)) return 'turbo';
    if (hr >= (Number(scCfg.nightHourStart) || 23) || hr < (Number(scCfg.nightHourEnd) || 5) || idleSec >= (Number(scCfg.nightIdleSec) || 28)) return 'night';
    const titleLower = String(o.fgTitle || '').toLowerCase();
    const acadTitle = (Array.isArray(scCfg.academicTitleKeywords) ? scCfg.academicTitleKeywords : ['arxiv', 'scholar', 'paper', 'thesis', 'research'])
      .some((kw) => kw && titleLower.includes(String(kw).toLowerCase()));
    if (/(?<![a-z0-9])(xhigh|pro|opus|thinking|reason(?:ing|er)?)(?![a-z0-9])/.test(m) || tot >= (Number(scCfg.academicTokens) || 80000) || dur >= (Number(scCfg.academicDurationMs) || 45000) || acadTitle) return 'academic';
    if (/(?<![a-z0-9])(flash|mini)(?![a-z0-9])/.test(m)) return 'turbo';
    return 'casual';
  }

  function bilerpQuad(q, u, v) {
    const tx = lerp(q[0][0], q[1][0], u), ty = lerp(q[0][1], q[1][1], u);
    const bx = lerp(q[3][0], q[2][0], u), by = lerp(q[3][1], q[2][1], u);
    return [lerp(tx, bx, v), lerp(ty, by, v)];
  }
  function normalizeEventCode(raw, key) {
    if (DESK_KEY_BY_CODE.has(raw)) return raw;
    const keyMap = {
      ' ': 'Space', '/': 'Slash', ',': 'Comma', '.': 'Period', ';': 'Semicolon', "'": 'Quote',
      '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', '-': 'Minus', '=': 'Equal', '`': 'Backquote',
      Escape: 'Escape', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', CapsLock: 'CapsLock',
      ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight',
      Insert: 'Insert', Home: 'Home', PageUp: 'PageUp', Delete: 'Delete', End: 'End', PageDown: 'PageDown',
      PrintScreen: 'PrintScreen', ScrollLock: 'ScrollLock', Pause: 'Pause', NumLock: 'NumLock', ContextMenu: 'ContextMenu',
    };
    if (keyMap[key] && DESK_KEY_BY_CODE.has(keyMap[key])) return keyMap[key];
    const k = String(key || '').toUpperCase();
    if (k.length === 1 && k >= 'A' && k <= 'Z') return 'Key' + k;
    if (k.length === 1 && k >= '0' && k <= '9') return 'Digit' + k;
    if (/^F([1-9]|1[0-2])$/.test(k)) return k;
    return '';
  }

  // Light Celestial Starry Shadow DOM UI
  hostEl = document.createElement('div');
  hostEl.id = HOST_ID;
  hostEl.style.cssText = 'position:fixed;right:16px;bottom:10px;z-index:2147483000;pointer-events:none;user-select:none;-webkit-user-select:none;background:transparent;';
  const shadow = hostEl.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host{all:initial;color-scheme:light;font-family:"Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif;--lg-sheen:radial-gradient(120% 58% at 50% -18%,rgba(255,255,255,.58) 0%,rgba(255,255,255,.16) 48%,rgba(255,255,255,0) 76%);--lg-bg:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.72),rgba(244,248,255,.52) 52%,rgba(255,250,255,.62));--lg-bg-strong:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.80),rgba(244,248,255,.62) 54%,rgba(255,250,255,.70));--lg-blur:blur(24px) saturate(200%) brightness(1.05);--lg-border:1px solid rgba(255,255,255,.78);--lg-shadow:0 14px 36px rgba(15,23,42,.18),0 2px 8px rgba(15,23,42,.08),0 0 0 0.5px rgba(15,23,42,.10),inset 0 1.5px 0 rgba(255,255,255,.95),inset 0 -1px 0 rgba(255,255,255,.42),inset 1px 0 0 rgba(255,255,255,.55);--lg-shadow-sm:0 6px 18px rgba(15,23,42,.13),0 1px 3px rgba(15,23,42,.07),0 0 0 0.5px rgba(15,23,42,.09),inset 0 1.25px 0 rgba(255,255,255,.92),inset 0 -0.8px 0 rgba(255,255,255,.38),inset 0.8px 0 0 rgba(255,255,255,.50);--lg-ink:#0f172a;--lg-ink-soft:rgba(15,23,42,.72);--lg-pill-hover:rgba(255,255,255,.64);--lg-divider:rgba(15,23,42,.09);--lg-surface-soft:rgba(255,255,255,.52);--lg-modal-bg:rgba(255,255,255,.97);--lg-modal-border:rgba(196,181,253,.85);--lg-modal-ink:#1e293b;--lg-modal-title:#1e1b4b;--lg-modal-body:#334155}
    :host([data-gcp-theme="dark"]){color-scheme:dark;--lg-sheen:radial-gradient(120% 58% at 50% -18%,rgba(148,163,184,.22) 0%,rgba(99,102,241,.10) 48%,rgba(15,23,42,0) 76%);--lg-bg:var(--lg-sheen),linear-gradient(155deg,rgba(24,28,46,.82),rgba(17,24,39,.76) 54%,rgba(30,27,54,.80));--lg-bg-strong:var(--lg-sheen),linear-gradient(155deg,rgba(28,33,54,.92),rgba(19,25,42,.88) 54%,rgba(36,30,62,.90));--lg-blur:blur(24px) saturate(180%) brightness(1.02);--lg-border:1px solid rgba(165,180,252,.28);--lg-shadow:0 16px 40px rgba(0,0,0,.48),0 3px 10px rgba(0,0,0,.32),0 0 0 0.5px rgba(165,180,252,.18),inset 0 1px 0 rgba(255,255,255,.14);--lg-shadow-sm:0 6px 18px rgba(0,0,0,.38),0 1px 3px rgba(0,0,0,.26),0 0 0 0.5px rgba(165,180,252,.16),inset 0 1px 0 rgba(255,255,255,.12);--lg-ink:#e2e8f0;--lg-ink-soft:rgba(203,213,225,.78);--lg-pill-hover:rgba(99,102,241,.28);--lg-divider:rgba(148,163,184,.20);--lg-surface-soft:rgba(30,41,59,.68);--lg-modal-bg:rgba(19,24,42,.97);--lg-modal-border:rgba(129,140,248,.52);--lg-modal-ink:#e2e8f0;--lg-modal-title:#e0e7ff;--lg-modal-body:#cbd5e1}
    @media (prefers-color-scheme:dark){:host(:not([data-gcp-theme="light"])){color-scheme:dark;--lg-sheen:radial-gradient(120% 58% at 50% -18%,rgba(148,163,184,.22) 0%,rgba(99,102,241,.10) 48%,rgba(15,23,42,0) 76%);--lg-bg:var(--lg-sheen),linear-gradient(155deg,rgba(24,28,46,.82),rgba(17,24,39,.76) 54%,rgba(30,27,54,.80));--lg-bg-strong:var(--lg-sheen),linear-gradient(155deg,rgba(28,33,54,.92),rgba(19,25,42,.88) 54%,rgba(36,30,62,.90));--lg-blur:blur(24px) saturate(180%) brightness(1.02);--lg-border:1px solid rgba(165,180,252,.28);--lg-shadow:0 16px 40px rgba(0,0,0,.48),0 3px 10px rgba(0,0,0,.32),0 0 0 0.5px rgba(165,180,252,.18),inset 0 1px 0 rgba(255,255,255,.14);--lg-shadow-sm:0 6px 18px rgba(0,0,0,.38),0 1px 3px rgba(0,0,0,.26),0 0 0 0.5px rgba(165,180,252,.16),inset 0 1px 0 rgba(255,255,255,.12);--lg-ink:#e2e8f0;--lg-ink-soft:rgba(203,213,225,.78);--lg-pill-hover:rgba(99,102,241,.28);--lg-divider:rgba(148,163,184,.20);--lg-surface-soft:rgba(30,41,59,.68);--lg-modal-bg:rgba(19,24,42,.97);--lg-modal-border:rgba(129,140,248,.52);--lg-modal-ink:#e2e8f0;--lg-modal-title:#e0e7ff;--lg-modal-body:#cbd5e1}}
    .gcp-root{position:relative;display:block;box-sizing:border-box;pointer-events:none;color:var(--lg-ink)}
    .gcp-stats-pop{position:absolute;right:calc(100% + max(12px, var(--gcp-rail-ovf, 0px) + 12px));bottom:12px;width:min(352px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:calc(100vh - 36px);overflow-y:auto;margin:0;z-index:26;pointer-events:auto;display:none}
    .gcp-stats-pop.is-above{right:0;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px))}
    .gcp-stats-pop.is-on{display:block}
    .gcp-scard{position:relative;background:var(--lg-bg-strong);border:var(--lg-border);border-radius:18px;color:var(--lg-ink);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);padding:11px 13px 14px}
    .gcp-shead{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .gcp-btn{appearance:none;border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.56);color:var(--lg-ink);border-radius:999px;font-size:11.5px;font-weight:600;min-height:26px;padding:2px 9px;cursor:pointer;font-family:inherit;white-space:nowrap;flex-shrink:0;box-shadow:0 0 0 0.5px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.88)}
    .gcp-btn:hover{background:rgba(255,255,255,.82);color:#0f172a}
    .gcp-btn:focus-visible,.gcp-star-stats-btn:focus-visible,.gcp-reset-btn:focus-visible,.gcp-stab:focus-visible,.gcp-pill-mode:focus-visible,.gcp-squeeze-bubble:focus-visible{outline:2px solid #0284c7;outline-offset:2px}
    .gcp-btn.is-on{background:rgba(15,23,42,.86);border-color:rgba(15,23,42,.88);color:#ffffff;box-shadow:0 2px 8px rgba(15,23,42,.20),inset 0 1px 0 rgba(255,255,255,.18)}
    .gcp-btn.danger:hover{background:rgba(254,226,226,.88);border-color:rgba(248,113,113,.55);color:#b91c1c}
    .gcp-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}
    .gcp-mc{background:rgba(255,255,255,.52);border:1px solid rgba(255,255,255,.70);border-radius:12px;padding:7px 8px;display:flex;flex-direction:column;gap:2px;min-width:0;box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.85)}
    .gcp-mc.usd{background:linear-gradient(155deg,rgba(255,252,235,.78),rgba(254,243,199,.58));border-color:rgba(255,255,255,.80)}
    .gcp-mlbl{font-size:11.5px;font-weight:600;color:var(--lg-ink-soft)}
    .gcp-mval{font-family:Consolas,ui-monospace,monospace;font-size:15px;font-weight:700;color:var(--lg-ink);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-mc.usd .gcp-mval{color:#b45309;font-size:15.5px}
    .gcp-stats-pop .gcp-mval{font-size:13.5px}
    .gcp-msub{font-size:11px;color:rgba(15,23,42,.70);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

    .gcp-stitle{font-size:13.5px;font-weight:700;color:var(--lg-ink);display:flex;align-items:center;gap:6px}
    .gcp-sctrls{display:flex;align-items:center;gap:4px}
    .gcp-stabs{display:flex;gap:5px;margin:8px 0}
    .gcp-stab{appearance:none;flex:1;min-height:28px;border-radius:999px;border:1px solid rgba(255,255,255,.68);background:rgba(255,255,255,.46);color:var(--lg-ink-soft);font-size:12px;font-weight:600;cursor:pointer;font-family:inherit;box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.78)}
    .gcp-stab.is-on{background:rgba(255,255,255,.84);border-color:rgba(255,255,255,.92);color:var(--lg-ink);box-shadow:var(--lg-shadow-sm)}
    .gcp-srank{display:flex;flex-direction:column;gap:4px;max-height:208px;overflow-y:auto;padding:2px 2px 10px}
    .gcp-sheat-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;padding:4px 2px 10px}
    .gcp-sheat-cell{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;padding:4px 2px;border-radius:8px;border:1px solid rgba(148,163,184,.28);background:rgba(241,245,249,.6);font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:700;color:var(--lg-ink)}
    .gcp-sheat-cell small{font-size:11px;font-weight:600;opacity:.82}
    :host([data-gcp-theme="dark"]) .gcp-sheat-cell{border-color:rgba(148,163,184,.22);color:#f1f5f9}
    .gcp-srow{display:flex;align-items:center;gap:8px;font-size:12.5px}
    .gcp-snum{width:22px;font-size:11px;font-weight:700;color:rgba(15,23,42,.56);text-align:right;font-variant-numeric:tabular-nums}
    .gcp-schar{min-width:44px;max-width:68px;padding:2px 7px;border-radius:8px;background:rgba(255,255,255,.64);border:1px solid rgba(255,255,255,.80);font-size:13px;font-weight:700;color:var(--lg-ink);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;box-shadow:0 0 0 0.5px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.88)}
    .gcp-sbar-track{flex:1;height:9px;background:rgba(15,23,42,.07);border-radius:999px;overflow:hidden}
    .gcp-sbar-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#38bdf8,#6366f1,#ec4899)}
    .gcp-scnt{width:86px;text-align:right;font-size:11.5px;font-weight:600;color:rgba(15,23,42,.74);font-variant-numeric:tabular-nums;white-space:nowrap}
    .gcp-sempty{padding:16px 8px;text-align:center;font-size:12.5px;color:rgba(15,23,42,.56)}
    .gcp-sfoot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:9px;padding-top:8px;border-top:1px solid var(--lg-divider);font-size:11px;color:rgba(15,23,42,.58)}

    .gcp-stage-wrap{position:relative;display:inline-block;overflow:visible;pointer-events:none}
    .gcp-stage-wrap.is-soft-bottom .gcp-gl-canvas,.gcp-stage-wrap.is-soft-bottom .gcp-fx-canvas{-webkit-mask-image:linear-gradient(to bottom,#000 0%,#000 72%,rgba(0,0,0,.45) 88%,transparent 100%);mask-image:linear-gradient(to bottom,#000 0%,#000 72%,rgba(0,0,0,.45) 88%,transparent 100%)}
    .gcp-stage-wrap.is-small-simplified .gcp-gl-canvas{-webkit-mask-image:linear-gradient(to bottom,#000 0%,#000 46%,rgba(0,0,0,.72) 56%,rgba(0,0,0,.24) 65%,transparent 72%);mask-image:linear-gradient(to bottom,#000 0%,#000 46%,rgba(0,0,0,.72) 56%,rgba(0,0,0,.24) 65%,transparent 72%)}
    .gcp-gl-canvas{display:block;position:relative;z-index:1;background:transparent;pointer-events:none}
    .gcp-fx-canvas,.gcp-canvas{position:absolute;inset:0;z-index:2;display:block;background:transparent;cursor:grab;pointer-events:auto}.gcp-canvas.is-drag{cursor:grabbing}
    .gcp-reach-canvas{position:absolute;z-index:4;display:none;pointer-events:none;background:transparent}

    .gcp-top-rail{position:absolute;bottom:100%;padding-bottom:4px;left:auto;right:-8px;width:max(100%,min(344px,calc(100vw - 24px)));z-index:18;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-end;gap:3px;pointer-events:none;min-height:26px}
    .gcp-top-rail.is-inside{width:auto;bottom:auto;top:4px;left:4px;right:4px;padding-bottom:0}
    .gcp-rail-row1{position:relative;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:3px 4px;min-height:24px;width:100%;pointer-events:none}
    .gcp-rail-left{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:3px 4px;min-width:0;max-width:100%;flex:0 1 auto;overflow:visible;pointer-events:none}
    .gcp-rail-right{position:relative;display:inline-flex;align-items:center;gap:3px;flex-shrink:0;opacity:0.72;pointer-events:auto;transition:opacity 180ms ease}
    .gcp-rail-right::after{content:'';position:absolute;inset:-4px 0 -10px -4px;z-index:-1}
    .gcp-root:hover .gcp-rail-row1,.gcp-root:focus-within .gcp-rail-row1{justify-content:center}
    .gcp-root:hover .gcp-rail-right,.gcp-root:focus-within .gcp-rail-right,.gcp-rail-right.is-open{display:inline-flex;opacity:1;pointer-events:auto}
    .gcp-root.is-lock .gcp-rail-row1{justify-content:center!important}
    .gcp-root.is-lock .gcp-rail-right{display:none!important}
    .gcp-star-stats-btn,.gcp-reset-btn{width:24px;height:24px;padding:0;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:12.5px;line-height:1;display:inline-flex;align-items:center;justify-content:center;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);opacity:1;cursor:pointer;pointer-events:auto;transition:opacity 160ms ease,transform 160ms ease,background 160ms ease,color 160ms ease,box-shadow 160ms ease;font-family:inherit}
    .gcp-star-stats-btn:hover,.gcp-reset-btn:hover{opacity:1;transform:scale(1.06);background:var(--lg-sheen),rgba(255,255,255,.86);box-shadow:var(--lg-shadow)}
    .gcp-star-stats-btn.is-on{opacity:1;color:#b45309;border-color:rgba(255,255,255,.88);background:var(--lg-sheen),linear-gradient(145deg,rgba(255,251,235,.86),rgba(254,243,199,.68));box-shadow:var(--lg-shadow-sm)}
    .gcp-reset-btn{color:rgba(15,23,42,.86);font-weight:800}

    .gcp-cpm-pill{padding:3px 10px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11.5px;font-weight:800;letter-spacing:.2px;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);pointer-events:auto;cursor:pointer;user-select:none;display:none;white-space:nowrap;transition:transform 140ms ease,background 140ms ease,box-shadow 140ms ease}
    .gcp-cpm-pill:hover{transform:scale(1.04);background:var(--lg-sheen),rgba(255,255,255,.88);box-shadow:var(--lg-shadow)}
    .gcp-cpm-pill.is-on{display:inline-flex;align-items:center;gap:4px}
    .gcp-cpm-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;padding:5px 10px;border-radius:10px;background:rgba(255,255,255,.48);border:1px solid rgba(255,255,255,.68);font-size:11.5px;font-weight:600;color:var(--lg-ink-soft);box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.78);cursor:pointer;user-select:none}
    .gcp-cpm-item strong{font-family:Consolas,ui-monospace,monospace;font-size:12.5px;font-weight:800;color:var(--lg-ink)}
    .gcp-wink-layer{position:absolute;inset:0;pointer-events:none;overflow:visible;z-index:16}
    .gcp-wink-text{position:absolute;left:0;top:0;font-style:italic;font-weight:900;font-family:"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif;white-space:nowrap;pointer-events:none;line-height:1;letter-spacing:.5px;color:#e11d74;text-shadow:0 0 2px #fff,1px 1px 0 #fff,-1px -1px 0 #fff,1px -1px 0 #fff,-1px 1px 0 #fff,0 2px 6px rgba(168,85,247,.38);transform-origin:0 50%}
    .gcp-rank-row{display:flex;flex-direction:column;gap:4px;margin-top:6px;padding:6px 10px;border-radius:10px;background:rgba(255,255,255,.52);border:1px solid rgba(255,255,255,.72);font-size:11.5px;color:var(--lg-ink);box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.80)}
    .gcp-rank-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .gcp-rank-title{font-weight:700}
    .gcp-rank-sub{font-size:11px;color:var(--lg-ink-soft);font-weight:600}
    .gcp-rank-track{height:5px;border-radius:999px;background:rgba(15,23,42,.08);overflow:hidden}
    .gcp-rank-fill{height:100%;border-radius:999px;transition:width 240ms ease}

    .gcp-whisper{position:absolute;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px));right:12px;margin:0;z-index:20;width:max-content;max-width:min(272px,calc(100vw - 36px));box-sizing:border-box;padding:8px 14px;border-radius:18px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:13px;font-weight:600;line-height:1.42;white-space:normal;word-break:break-word;text-wrap:pretty;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);pointer-events:none;display:none}
    .gcp-whisper.is-on{display:block}
    .gcp-whisper.is-side-right{bottom:auto;top:10px;left:calc(100% + 10px);right:auto}
    .gcp-whisper.is-side-left{bottom:auto;top:10px;right:calc(100% + 10px);left:auto}
    .gcp-whisper.is-below{bottom:auto;top:calc(100% + 8px);right:12px}
    .gcp-whisper.is-popover-yield{opacity:0!important;pointer-events:none!important}
    .gcp-whisper[data-kind="happy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.78),rgba(255,244,249,.62) 55%,rgba(244,248,255,.64))}
    .gcp-whisper[data-kind="cozy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.80),rgba(255,251,235,.64) 60%,rgba(244,248,255,.62))}

    .gcp-todo-bubble{position:absolute;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px));right:6px;margin:0;z-index:23;width:min(320px,calc(100vw - 24px));max-width:calc(100vw - 24px);box-sizing:border-box;padding:11px 13px;border-radius:18px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);pointer-events:auto;display:none}
    .gcp-todo-bubble.is-on{display:block}
    .gcp-todo-bubble.is-below{bottom:auto;top:calc(100% + 8px)}
    .gcp-todo-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
    .gcp-todo-lead{flex:1;min-width:0;font-size:12px;font-weight:700;line-height:1.35;color:#312e81;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .gcp-todo-meta{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}
    .gcp-todo-badge{padding:1px 7px;border-radius:999px;background:#eef2ff;border:1px solid #c4b5fd;color:#4f46e5;font-size:11px;font-weight:700;white-space:nowrap}
    .gcp-todo-badge.has-fix{background:#fff1f2;border-color:#fda4af;color:#be123c}
    .gcp-todo-close{appearance:none;width:22px;height:22px;padding:0;border-radius:999px;border:1px solid #ddd6fe;background:rgba(255,255,255,.92);color:#475569;font-size:13px;font-weight:700;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .gcp-todo-close:hover{background:#eef2ff;color:#1e1b4b}
    .gcp-todo-list{display:flex;flex-direction:column;gap:6px;max-height:300px;overflow-y:auto;padding-right:3px}
    .gcp-todo-list::-webkit-scrollbar{width:5px}
    .gcp-todo-list::-webkit-scrollbar-button{display:none;width:0;height:0}
    .gcp-todo-list::-webkit-scrollbar-track{background:transparent}
    .gcp-todo-list::-webkit-scrollbar-thumb{background:rgba(167,139,250,.52);border-radius:999px}
    .gcp-todo-list::-webkit-scrollbar-thumb:hover{background:rgba(124,58,237,.72)}
    .gcp-todo-item{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:8px 9px 8px 10px;border-radius:11px;background:rgba(255,255,255,.94);border:1px solid #e2dcfb;border-left:3.5px solid #6366f1;color:#1e1b4b;transition:border-color 140ms ease,box-shadow 140ms ease,background 140ms ease}
    .gcp-todo-item:hover{background:#ffffff;box-shadow:0 3px 10px rgba(79,70,229,.09)}
    .gcp-todo-item[data-cat="fix"]{border-left-color:#f43f5e}
    .gcp-todo-item[data-cat="edit"]{border-left-color:#f59e0b}
    .gcp-todo-item[data-cat="step"]{border-left-color:#6366f1}
    .gcp-todo-item[data-cat="blocked"]{border-left-color:#94a3b8}
    .gcp-todo-body{flex:1;min-width:0;cursor:pointer}
    .gcp-todo-top{display:flex;align-items:center;flex-wrap:nowrap;gap:5px;margin-bottom:4px;min-width:0}
    .gcp-todo-cat{flex-shrink:0;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:700;line-height:1.3;white-space:nowrap}
    .gcp-todo-cat[data-cat="fix"]{background:#fff1f2;color:#be123c;border:1px solid #fecdd3}
    .gcp-todo-cat[data-cat="edit"]{background:#fffbeb;color:#b45309;border:1px solid #fde68a}
    .gcp-todo-cat[data-cat="step"]{background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe}
    .gcp-todo-cat[data-cat="blocked"]{background:#f1f5f9;color:#475569;border:1px solid #cbd5e1}
    .gcp-todo-target{flex:0 1 auto;min-width:0;font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:600;color:#4338ca;background:#eef2ff;border:1px solid #dbe4ff;padding:0 5px;border-radius:5px;max-width:146px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-todo-age{flex-shrink:0;font-size:11px;color:#64748b;margin-left:auto;white-space:nowrap}
    .gcp-todo-title{font-size:12.5px;font-weight:700;line-height:1.38;color:#1e1b4b;word-break:break-word}
    .gcp-todo-detail{margin-top:3px;font-size:11.5px;font-weight:400;line-height:1.44;color:#475569;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .gcp-todo-item.is-expanded .gcp-todo-detail{display:block;-webkit-line-clamp:unset;overflow:visible;color:#334155}
    .gcp-todo-toggle{display:inline-block;margin-top:3px;font-size:11px;font-weight:600;color:#4f46e5;user-select:none}
    .gcp-todo-actions{display:flex;flex-direction:column;align-items:flex-end;gap:5px;flex-shrink:0;padding-top:1px}
    .gcp-todo-resolve{appearance:none;flex-shrink:0;width:24px;height:24px;padding:0;border-radius:999px;border:1.5px solid #86efac;background:linear-gradient(145deg,#ecfdf5,#d1fae5);color:#047857;font-size:13px;font-weight:800;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .gcp-todo-resolve:hover{background:#10b981;border-color:#059669;color:#ffffff;transform:scale(1.06)}
    .gcp-todo-send{appearance:none;height:22px;padding:0 7px;border-radius:999px;border:1px solid #c4b5fd;background:#f5f3ff;color:#4f46e5;font-size:11px;font-weight:700;line-height:1;cursor:pointer;white-space:nowrap;font-family:inherit;transition:background 120ms ease,color 120ms ease,border-color 120ms ease}
    .gcp-todo-send:hover{background:#4f46e5;border-color:#4f46e5;color:#ffffff}
    .gcp-todo-send.is-done{background:#d1fae5;border-color:#34d399;color:#065f46}
    .gcp-todo-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;padding-top:7px;border-top:1px dashed #ddd6fe}
    .gcp-todo-foot-hint{flex:1;min-width:0;font-size:11px;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .gcp-todo-fill-all{appearance:none;flex-shrink:0;height:24px;padding:0 10px;border-radius:999px;border:1px solid #a78bfa;background:linear-gradient(145deg,#eef2ff,#f5f3ff);color:#4338ca;font-size:11px;font-weight:700;line-height:1;cursor:pointer;white-space:nowrap;font-family:inherit;transition:background 120ms ease,color 120ms ease,border-color 120ms ease,transform 120ms ease}
    .gcp-todo-fill-all:hover{background:#4f46e5;border-color:#4f46e5;color:#ffffff}
    .gcp-todo-fill-all.is-done{background:#d1fae5;border-color:#34d399;color:#065f46}

    .gcp-rm-panel{position:absolute;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px));right:6px;margin:0;z-index:24;width:min(380px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:min(620px,calc(100vh - 120px));overflow:hidden;box-sizing:border-box;padding:12px 13px;border-radius:18px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);pointer-events:auto;display:none}
    .gcp-rm-panel.is-on{display:flex;flex-direction:column}
    .gcp-rm-panel.is-below{bottom:auto;top:calc(100% + 8px)}
    .gcp-rm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;flex-shrink:0}
    .gcp-rm-title{font-size:13px;font-weight:800;color:#312e81}
    .gcp-rm-head-btns{display:inline-flex;align-items:center;gap:4px}
    .gcp-rm-icon-btn{appearance:none;width:24px;height:24px;padding:0;border-radius:999px;border:1px solid #ddd6fe;background:rgba(255,255,255,.92);color:#4338ca;font-size:13px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .gcp-rm-icon-btn:hover{background:#eef2ff}
    .gcp-rm-tabs{display:flex;gap:6px;margin-bottom:8px;flex-shrink:0}
    .gcp-rm-tab{flex:1;appearance:none;height:26px;border-radius:9px;border:1px solid #ddd6fe;background:rgba(245,243,255,.9);color:#4338ca;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit}
    .gcp-rm-tab.is-on{background:#4f46e5;border-color:#4338ca;color:#ffffff}
    .gcp-rm-proj-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;flex-shrink:0}
    .gcp-rm-proj-name{font-size:12px;font-weight:700;color:#1e1b4b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-rm-proj-sel{flex:1;min-width:0}
    .gcp-rm-pct{flex-shrink:0;font-size:11.5px;font-weight:800;color:#4f46e5;font-family:Consolas,ui-monospace,monospace}
    .gcp-rm-progress{height:6px;border-radius:999px;background:#e0e7ff;overflow:hidden;margin-bottom:6px;flex-shrink:0}
    .gcp-rm-progress-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#6366f1,#8b5cf6);transition:width 180ms ease}
    .gcp-rm-meta-line{font-size:11px;line-height:1.35;color:#475569;margin-bottom:3px;flex-shrink:0}
    .gcp-rm-filters{display:flex;flex-wrap:wrap;gap:4px;margin:5px 0;flex-shrink:0}
    .gcp-rm-chip{appearance:none;height:21px;padding:0 7px;border-radius:999px;border:1px solid #ddd6fe;background:rgba(255,255,255,.88);color:#475569;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit}
    .gcp-rm-chip.is-on{background:#4f46e5;border-color:#4338ca;color:#ffffff}
    .gcp-rm-chip.is-layer.is-on{background:#312e81;border-color:#312e81;color:#ffffff}
    .gcp-rm-list{display:flex;flex-direction:column;gap:7px;flex:1 1 auto;min-height:0;overflow-y:auto;padding-right:3px;margin-top:6px}
    .gcp-rm-list::-webkit-scrollbar,.gcp-rm-form::-webkit-scrollbar{width:5px}
    .gcp-rm-list::-webkit-scrollbar-thumb,.gcp-rm-form::-webkit-scrollbar-thumb{background:rgba(167,139,250,.55);border-radius:999px}
    .gcp-rm-group{display:flex;flex-direction:column;gap:4px}
    .gcp-rm-ghead{appearance:none;display:flex;align-items:center;gap:6px;width:100%;padding:4px 8px;border-radius:8px;border:1px solid #ddd6fe;background:rgba(238,242,255,.92);color:#312e81;font-size:11.5px;font-weight:700;cursor:pointer;font-family:inherit;text-align:left}
    .gcp-rm-glabel{flex:1}
    .gcp-rm-gbadge{font-family:Consolas,ui-monospace,monospace;font-size:11px;color:#4f46e5}
    .gcp-rm-gitems{display:flex;flex-direction:column;gap:4px}
    .gcp-rm-gempty{font-size:11px;color:#64748b;text-align:center;padding:8px 0}
    .gcp-rm-item{display:flex;align-items:flex-start;gap:7px;padding:7px 8px;border-radius:10px;background:rgba(255,255,255,.94);border:1px solid #e2dcfb;border-left:3px solid #a78bfa}
    .gcp-rm-item[data-st="doing"]{border-left-color:#6366f1}
    .gcp-rm-item[data-st="blocked"]{border-left-color:#f43f5e}
    .gcp-rm-item[data-st="done"]{border-left-color:#10b981;opacity:.86}
    .gcp-rm-chk{appearance:none;flex-shrink:0;width:19px;height:19px;margin-top:1px;padding:0;border-radius:999px;border:1.5px solid #a78bfa;background:#fff;color:#fff;font-size:11px;font-weight:800;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
    .gcp-rm-item.is-done .gcp-rm-chk{background:#10b981;border-color:#059669}
    .gcp-rm-ibody{flex:1;min-width:0;cursor:pointer}
    .gcp-rm-imeta{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin-bottom:3px}
    .gcp-rm-st{appearance:none;padding:0 5px;height:18px;border-radius:999px;border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit}
    .gcp-rm-st[data-st="done"]{background:#ecfdf5;border-color:#86efac;color:#047857}
    .gcp-rm-st[data-st="blocked"]{background:#fff1f2;border-color:#fda4af;color:#be123c}
    .gcp-rm-prio{font-size:11px;font-weight:800;color:#4f46e5}
    .gcp-rm-prio[data-p="1"]{color:#be123c}
    .gcp-rm-src{font-size:11px;font-weight:600;padding:0 5px;border-radius:5px;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0}
    .gcp-rm-src[data-src="public"]{background:#eff6ff;color:#1d4ed8;border-color:#bfdbfe}
    .gcp-rm-src[data-src="field"]{background:#fffbeb;color:#b45309;border-color:#fde68a}
    .gcp-rm-target{font-family:Consolas,ui-monospace,monospace;font-size:11px;color:#475569;background:#f1f5f9;padding:0 4px;border-radius:4px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-rm-ititle{font-size:11.5px;font-weight:700;line-height:1.35;color:#1e1b4b;word-break:break-word}
    .gcp-rm-item.is-done .gcp-rm-ititle{text-decoration:line-through;color:#64748b}
    .gcp-rm-idetail{margin-top:2px;font-size:11px;line-height:1.4;color:#475569;word-break:break-word;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .gcp-rm-item.is-exp .gcp-rm-idetail{display:block;-webkit-line-clamp:unset;overflow:visible}
    .gcp-rm-iacts{display:flex;flex-direction:column;gap:3px;flex-shrink:0}
    .gcp-rm-mini{appearance:none;height:20px;padding:0 6px;border-radius:6px;border:1px solid #d8cffc;background:#f5f3ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap}
    .gcp-rm-mini.is-fill{background:#eef2ff;border-color:#a5b4fc}
    .gcp-rm-mini.is-danger{background:#fff1f2;border-color:#fda4af;color:#be123c}
    .gcp-rm-mini:hover{background:#4f46e5;color:#fff;border-color:#4f46e5}
    .gcp-rm-mini.is-danger:hover{background:#e11d48;color:#fff;border-color:#be123c}
    .gcp-rm-form{margin:0;padding:8px;border-radius:11px;background:rgba(255,255,255,.95);border:1px solid #c4b5fd;display:flex;flex-direction:column;gap:5px;flex-shrink:0}
    .gcp-rm-form-title{font-size:11.5px;font-weight:700;color:#312e81}
    .gcp-rm-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
    .gcp-rm-input,.gcp-rm-select,.gcp-rm-textarea{box-sizing:border-box;width:100%;padding:4px 7px;border-radius:7px;border:1px solid #d8cffc;background:#fff;color:#1e1b4b;font-size:11px;font-family:inherit}
    .gcp-rm-textarea{resize:vertical;min-height:38px}
    .gcp-rm-form-actions{display:flex;justify-content:flex-end;gap:6px}
    .gcp-rm-empty{padding:10px 4px;display:flex;flex-direction:column;gap:6px;flex:1 1 auto;min-height:0;overflow-y:auto}
    .gcp-rm-empty-title{font-size:12px;font-weight:700;color:#312e81}
    .gcp-rm-empty-hint{font-size:11px;color:#475569}
    .gcp-rm-reg-row{display:flex;gap:6px}
    .gcp-rm-foot{display:flex;align-items:center;gap:6px;margin-top:8px;padding-top:7px;border-top:1px dashed #ddd6fe;flex-shrink:0}
    .gcp-rm-btn{appearance:none;height:25px;padding:0 10px;border-radius:999px;border:1px solid #c4b5fd;background:#eef2ff;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;font-family:inherit}
    .gcp-rm-btn.is-primary{background:#4f46e5;border-color:#4338ca;color:#fff}
    .gcp-rm-fb{flex:1;min-width:0;font-size:11px;font-weight:600;color:#047857;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-rm-fb.is-err{color:#be123c}

    .gcp-dbg-panel{position:fixed;z-index:2147483006;width:min(368px,calc(100vw - 16px));max-height:min(660px,calc(100vh - 24px));box-sizing:border-box;padding:11px 12px;border-radius:18px;background:linear-gradient(155deg,rgba(255,255,255,.95),rgba(244,246,255,.92));border:1px solid rgba(199,210,254,.92);color:#1e1b4b;box-shadow:0 18px 46px rgba(15,23,42,.26),inset 0 1px 0 rgba(255,255,255,.96);backdrop-filter:blur(18px) saturate(1.35);-webkit-backdrop-filter:blur(18px) saturate(1.35);pointer-events:auto;display:none;flex-direction:column;gap:7px;font-family:inherit;user-select:none;-webkit-user-select:none}
    .gcp-dbg-panel.is-on{display:flex}
    .gcp-dbg-head{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:move;flex-shrink:0}
    .gcp-dbg-title-wrap{display:flex;align-items:center;gap:6px;min-width:0}
    .gcp-dbg-title{font-size:12.5px;font-weight:800;color:#312e81;white-space:nowrap}
    .gcp-dbg-badge{font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:700;padding:1.5px 6px;border-radius:999px;background:rgba(238,242,255,.92);border:1px solid #c7d2fe;color:#4338ca;white-space:nowrap}
    .gcp-dbg-badge.is-scale{background:#fffbeb;border-color:#fde68a;color:#b45309}
    .gcp-dbg-icon-btn{appearance:none;width:23px;height:23px;padding:0;border-radius:999px;border:1px solid #ddd6fe;background:rgba(255,255,255,.92);color:#4338ca;font-size:13px;font-weight:800;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
    .gcp-dbg-icon-btn:hover{background:#4f46e5;color:#fff;border-color:#4f46e5}
    .gcp-dbg-status{padding:7px 9px;border-radius:11px;background:rgba(255,255,255,.78);border:1px solid #e0e7ff;display:flex;flex-direction:column;gap:4px;flex-shrink:0}
    .gcp-dbg-status-row{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .gcp-dbg-mono{font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:700;color:#1e1b4b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-dbg-phase{font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:800;padding:1px 6px;border-radius:999px;background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe;flex-shrink:0}
    .gcp-dbg-phase[data-phase="anticipation"],.gcp-dbg-phase[data-phase="closing"]{background:#fef3c7;border-color:#fcd34d;color:#92400e}
    .gcp-dbg-phase[data-phase="peak_swap"]{background:#fce7f3;border-color:#f472b6;color:#9d174d}
    .gcp-dbg-phase[data-phase="overshoot"],.gcp-dbg-phase[data-phase="opening"]{background:#d1fae5;border-color:#6ee7b7;color:#065f46}
    .gcp-dbg-prog{height:4px;border-radius:999px;background:#e0e7ff;overflow:hidden}
    .gcp-dbg-prog-fill{height:100%;width:0%;border-radius:999px;background:linear-gradient(90deg,#6366f1,#ec4899);transition:width 50ms linear}
    .gcp-dbg-lab{padding:7px 9px;border-radius:11px;background:rgba(245,243,255,.78);border:1px solid #ddd6fe;display:flex;flex-direction:column;gap:6px;flex-shrink:0}
    .gcp-dbg-sec-title{font-size:11px;font-weight:800;color:#312e81}
    .gcp-dbg-ab-grid{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:5px}
    .gcp-dbg-select,.gcp-dbg-search{box-sizing:border-box;width:100%;height:26px;padding:0 7px;border-radius:8px;border:1px solid #d8cffc;background:#fff;color:#1e1b4b;font-size:11px;font-family:inherit}
    .gcp-dbg-ctrl-row{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .gcp-dbg-pill-group{display:flex;gap:3px}
    .gcp-dbg-chip{appearance:none;height:21px;padding:0 7px;border-radius:999px;border:1px solid #ddd6fe;background:rgba(255,255,255,.9);color:#475569;font-size:11px;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap}
    .gcp-dbg-chip.is-on{background:#4f46e5;border-color:#4338ca;color:#fff}
    .gcp-dbg-btn-row{display:flex;gap:5px}
    .gcp-dbg-btn{flex:1;appearance:none;height:25px;padding:0 8px;border-radius:999px;border:1px solid #c4b5fd;background:#fff;color:#4338ca;font-size:11px;font-weight:800;cursor:pointer;font-family:inherit;white-space:nowrap}
    .gcp-dbg-btn.is-primary{background:#4f46e5;border-color:#4338ca;color:#fff}
    .gcp-dbg-btn.is-warn{background:#fff1f2;border-color:#fda4af;color:#be123c}
    .gcp-dbg-btn:hover{filter:brightness(0.96)}
    .gcp-dbg-filter{display:flex;flex-direction:column;gap:5px;flex-shrink:0}
    .gcp-dbg-cats{display:flex;flex-wrap:wrap;gap:3px}
    .gcp-dbg-list{flex:1 1 auto;min-height:110px;overflow-y:auto;display:flex;flex-direction:column;gap:7px;padding-right:2px}
    .gcp-dbg-list::-webkit-scrollbar{width:5px}
    .gcp-dbg-list::-webkit-scrollbar-thumb{background:rgba(167,139,250,.55);border-radius:999px}
    .gcp-dbg-group{display:flex;flex-direction:column;gap:3px}
    .gcp-dbg-ghead{font-size:11px;font-weight:800;color:#4338ca;padding:2px 4px;background:rgba(238,242,255,.88);border-radius:6px}
    .gcp-dbg-row{display:flex;align-items:center;gap:4px}
    .gcp-dbg-row-play{flex:1;min-width:0;appearance:none;display:flex;align-items:center;gap:5px;padding:4px 7px;border-radius:8px;border:1px solid #e2dcfb;background:rgba(255,255,255,.94);color:#1e1b4b;font-size:11px;font-weight:600;cursor:pointer;text-align:left;font-family:inherit}
    .gcp-dbg-row-play:hover{background:#eef2ff;border-color:#a5b4fc}
    .gcp-dbg-row.is-unavail .gcp-dbg-row-play{opacity:0.55}
    .gcp-dbg-dot{width:6px;height:6px;border-radius:999px;background:#10b981;flex-shrink:0}
    .gcp-dbg-dot.is-off{background:#cbd5e1}
    .gcp-dbg-row-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-dbg-row-id{font-family:Consolas,ui-monospace,monospace;font-size:11px;color:#64748b;flex-shrink:0}
    .gcp-dbg-ab-btn{appearance:none;width:21px;height:21px;padding:0;border-radius:6px;border:1px solid #ddd6fe;background:#fff;color:#475569;font-size:11px;font-weight:800;cursor:pointer;font-family:Consolas,ui-monospace,monospace;flex-shrink:0}
    .gcp-dbg-ab-btn.is-a{background:#4f46e5;border-color:#4338ca;color:#fff}
    .gcp-dbg-ab-btn.is-b{background:#db2777;border-color:#be185d;color:#fff}
    .gcp-dbg-empty{padding:14px;text-align:center;font-size:11px;color:#64748b}

    .gcp-roam-wrap{position:fixed;left:0;top:0;width:${ROAM_BOX_SIZE}px;height:${ROAM_BOX_SIZE}px;z-index:2147483002;pointer-events:none;display:none;user-select:none;-webkit-user-select:none;transition:transform 220ms cubic-bezier(.22,1,.36,1)}
    .gcp-roam-canvas{display:block;width:${ROAM_BOX_SIZE}px;height:${ROAM_BOX_SIZE}px;background:transparent}
    .gcp-roam-bubble{position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);width:max-content;max-width:276px;box-sizing:border-box;padding:7px 13px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:12.5px;font-weight:600;line-height:1.42;white-space:normal;word-break:break-word;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow)}
    .gcp-roam-bubble.is-below{bottom:auto;top:calc(100% + 10px)}
    .gcp-roam-word{position:absolute;left:39%;top:${Math.round(ROAM_BOX_SIZE * 0.365)}px;transform:translate(-92%,-100%);width:max-content;max-width:168px;box-sizing:border-box;padding:3px 10px;border-radius:999px;background:linear-gradient(145deg,rgba(255,253,245,.96),rgba(238,242,255,.94));border:1px solid rgba(99,102,241,.42);color:#1e1b4b;font-size:11.5px;font-weight:800;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:0 4px 12px rgba(49,46,129,.16);display:none;z-index:2}
    .gcp-roam-word.is-held{display:block}
    :host([data-gcp-theme="dark"]) .gcp-roam-word{background:linear-gradient(145deg,rgba(24,22,52,.94),rgba(42,36,80,.92));border-color:rgba(167,139,250,.62);color:#f8fafc;box-shadow:0 6px 16px rgba(0,0,0,.45)}

    .gcp-squeeze-bubble{position:absolute;bottom:calc(100% + 6px);right:0;margin:0;z-index:22;appearance:none;max-width:320px;padding:7px 14px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:13px;font-weight:700;line-height:1.35;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);cursor:pointer;pointer-events:auto;display:none;font-family:inherit}
    .gcp-squeeze-bubble.is-on{display:block}

    .gcp-key-popups{display:none;flex-wrap:wrap;justify-content:center;gap:5px;width:100%;max-width:100%;overflow:visible;pointer-events:none;align-items:center;min-height:24px;padding:1px 2px;box-sizing:border-box}
    .gcp-key-popups.is-on{display:flex}
    .gcp-kpop{padding:2.5px 9px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:800;line-height:1.25;letter-spacing:.2px;flex-shrink:0;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);transition:opacity 120ms linear}
    .gcp-kpop.center{color:#6d28d9;border-color:rgba(167,139,250,.85);background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.92),rgba(237,233,254,.82))}
    .gcp-kpop.right{color:#be185d;background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.78),rgba(253,242,248,.66))}
    .gcp-kpop.space{color:#0369a1;background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.78),rgba(240,249,255,.66))}

    .gcp-zzz{position:absolute;inset:0;pointer-events:none;display:none}.gcp-zzz.is-on{display:block}
    .gcp-zchar{position:absolute;left:0;top:0;will-change:transform,opacity;font-size:14px;font-weight:800;color:#4f46e5;text-shadow:0 1px 4px #fff,0 0 8px #fff}

    .gcp-bug-badge{position:absolute;transform:translate(-50%,-50%);z-index:16;padding:2px 8px;border-radius:999px;background:#fef2f2;border:1.5px solid #ef4444;color:#b91c1c;font-size:12.5px;font-weight:800;box-shadow:0 4px 12px rgba(239,68,68,.20);pointer-events:none;display:none}
    .gcp-bug-badge.is-on{display:block}

    .gcp-goodnight-card{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(100% + var(--gcp-rail-h, 52px) + 6px);width:max-content;max-width:min(300px,calc(100vw - 24px));z-index:21;padding:9px 14px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);pointer-events:none;display:none;text-align:center}
    .gcp-goodnight-card.is-on{display:block}
    .gcp-gn-title{font-size:12.5px;font-weight:700;color:#b45309;margin-bottom:2px}
    :host([data-gcp-theme="dark"]) .gcp-gn-title{color:#fcd34d}
    .gcp-gn-sub{font-family:Consolas,ui-monospace,monospace;font-size:12px;font-weight:700;color:var(--lg-ink)}
    .gcp-gn-highlights{margin-top:3px;font-size:11px;font-weight:600;color:var(--lg-ink-soft);white-space:normal}
    .gcp-focus-badge{display:none;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;border:1px solid rgba(139,92,246,.45);background:rgba(109,40,217,.12);color:#5b21b6;font-size:11px;font-weight:700;line-height:1.25;white-space:nowrap;flex-shrink:0;box-shadow:var(--lg-shadow-sm)}
    .gcp-focus-badge.is-on{display:inline-flex}
    :host([data-gcp-theme="dark"]) .gcp-focus-badge{background:rgba(88,28,135,.48);border-color:rgba(196,181,253,.52);color:#ede9fe}
    @media (prefers-color-scheme:dark){:host(:not([data-gcp-theme="light"])) .gcp-focus-badge{background:rgba(88,28,135,.48);border-color:rgba(196,181,253,.52);color:#ede9fe}}
    .gcp-ob-privacy{margin:6px 0 10px;padding:6px 9px;border-radius:10px;background:var(--lg-surface-soft);border:1px solid var(--lg-divider);font-size:11px;color:var(--lg-modal-body)}
    .gcp-ob-privacy summary{cursor:pointer;font-weight:700;color:var(--lg-modal-title)}
    .gcp-ob-privacy-note{margin:5px 0 6px;line-height:1.45}

    .gcp-hud-card{position:absolute;top:calc(100% - 2px);right:0;width:276px;box-sizing:border-box;margin:0;z-index:19;padding:8px 9px;border-radius:16px;background:var(--lg-bg);border:var(--lg-border);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);pointer-events:auto;display:none}
    .gcp-hud-card.is-above{top:auto;bottom:calc(100% + var(--gcp-rail-h, 52px))}
    .gcp-hud-card.is-on{display:block}
    .gcp-hud-rows{display:flex;flex-direction:column;gap:5px}
    .gcp-hud-row{display:flex;gap:5px}
    .gcp-cap{height:28px;min-width:0;border-radius:9px;background:var(--lg-sheen),rgba(255,255,255,.68);border:1px solid rgba(255,255,255,.78);box-shadow:0 2px 6px rgba(15,23,42,.08),0 0 0 0.5px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.92);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:12.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}
    .gcp-cap.is-down{transform:translateY(1.5px);box-shadow:0 1px 3px rgba(15,23,42,.18),inset 0 1px 0 rgba(255,255,255,.22);background:rgba(15,23,42,.86);border-color:rgba(15,23,42,.88);color:#ffffff}
    .gcp-cap.is-down.right{background:#db2777;border-color:#be185d}

    .gcp-pill-mode{appearance:none;min-height:38px;padding:6px 16px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:13px;font-weight:700;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);cursor:pointer;pointer-events:auto;display:none;align-items:center;gap:8px;font-family:inherit}
    .gcp-pill-mode.is-on{display:inline-flex}
    .gcp-pill-mode.asleep{background:var(--lg-sheen),linear-gradient(155deg,rgba(255,252,235,.94),rgba(254,243,199,.86));border-color:rgba(217,119,6,.38);color:#1e1b4b}
    :host([data-gcp-theme="dark"]) .gcp-pill-mode.asleep{background:rgba(24,29,48,0.88);border:1px solid rgba(167,139,250,0.48);color:#f1f5f9;box-shadow:0 12px 30px rgba(0,0,0,.5)}
    @media (prefers-color-scheme:dark){:host(:not([data-gcp-theme="light"])) .gcp-pill-mode.asleep{background:rgba(24,29,48,0.88);border:1px solid rgba(167,139,250,0.48);color:#f1f5f9;box-shadow:0 12px 30px rgba(0,0,0,.5)}}
    .gcp-pill-usd{font-family:Consolas,ui-monospace,monospace;color:#b45309;font-weight:700}

    .gcp-root.is-lock,.gcp-root.is-lock .gcp-canvas,.gcp-root.is-lock .gcp-gl-canvas,.gcp-root.is-lock .gcp-stats-pop,.gcp-root.is-lock .gcp-hud-card,.gcp-root.is-lock .gcp-star-stats-btn,.gcp-root.is-lock .gcp-reset-btn,.gcp-root.is-lock .gcp-todo-bubble,.gcp-root.is-lock .gcp-rm-panel,.gcp-root.is-lock .gcp-owner-mem,.gcp-root.is-lock .gcp-agent-badge,.gcp-root.is-lock .gcp-quota-wrap,.gcp-root.is-lock .gcp-pill-mode,.gcp-root.is-lock .gcp-squeeze-bubble{pointer-events:none!important}
    .gcp-root.is-lock .gcp-rail-right,.gcp-root.is-lock .gcp-rail-right::after{display:none!important;opacity:0!important;pointer-events:none!important}

    .gcp-menu,.gcp-submenu,.gcp-subsubmenu{position:fixed;z-index:2147483001;min-width:228px;max-width:300px;max-height:calc(100vh - 16px);overflow-y:auto;background:var(--lg-bg);border:var(--lg-border);border-radius:17px;padding:6px;box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);color:var(--lg-ink);font-size:13px;display:none;pointer-events:auto}
    .gcp-submenu{z-index:2147483002;min-width:248px}
    .gcp-subsubmenu{z-index:2147483003;min-width:252px}
    .gcp-menu.is-open,.gcp-submenu.is-open,.gcp-subsubmenu.is-open{display:block}
    .gcp-agent-badge{appearance:none;display:none;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;border:1.25px solid rgba(99,102,241,.55);background:rgba(255,255,255,.88);color:#312e81;font-size:11px;font-weight:700;line-height:1.2;white-space:nowrap;cursor:pointer;pointer-events:auto;box-shadow:var(--lg-shadow-sm);font-family:inherit;flex-shrink:0}
    .gcp-agent-badge.is-on{display:inline-flex}
    .gcp-agent-dot{width:7px;height:7px;border-radius:999px;background:currentColor;flex-shrink:0}
    .gcp-agent-badge[data-state="running_tool"]{border-color:rgba(8,145,178,.65);background:rgba(236,254,255,.92);color:#0e7490}
    .gcp-agent-badge[data-state="waiting_approval"]{border-color:rgba(217,119,6,.85);background:rgba(255,251,235,.95);color:#b45309;animation:gcpPulse 1.4s ease-in-out infinite}
    .gcp-agent-badge[data-state="error"]{border-color:rgba(225,29,72,.75);background:rgba(255,241,242,.95);color:#be123c}
    .gcp-agent-badge[data-state="done"]{border-color:rgba(5,150,105,.6);background:rgba(236,253,245,.92);color:#047857}
    @keyframes gcpPulse{0%,100%{box-shadow:0 0 0 0 rgba(217,119,6,.32)}50%{box-shadow:0 0 0 4px rgba(217,119,6,.08)}}
    .gcp-quota-wrap{display:none;align-items:center;gap:5px;padding:2px 9px 2px 5px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:800;font-variant-numeric:tabular-nums;pointer-events:auto;box-shadow:var(--lg-shadow-sm);flex-shrink:0;cursor:pointer;white-space:nowrap}
    .gcp-quota-wrap.is-on{display:inline-flex}
    .gcp-quota-ring{width:20px;height:20px;flex-shrink:0;display:block}
    .gcp-quota-dot{width:7px;height:7px;border-radius:999px;flex-shrink:0}
    .gcp-quota-txt{line-height:1}
    .gcp-usage-pop{position:fixed;z-index:2147483004;width:min(286px,calc(100vw - 20px));box-sizing:border-box;padding:10px 11px;border-radius:14px;background:var(--lg-modal-bg);border:1px solid var(--lg-modal-border);box-shadow:0 16px 38px rgba(15,23,42,.24);color:var(--lg-modal-ink);font-family:"Microsoft YaHei UI",system-ui,sans-serif;font-size:11px;display:none;pointer-events:auto;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur)}
    .gcp-usage-pop.is-on{display:flex;flex-direction:column;gap:5px}
    .gcp-up-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-weight:800;color:var(--lg-modal-title)}
    .gcp-up-head strong{font-family:Consolas,ui-monospace,monospace;font-size:12.5px;font-variant-numeric:tabular-nums}
    .gcp-up-sub{font-size:11px;color:var(--lg-ink-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-up-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
    .gcp-up-grid div{padding:4px 6px;border-radius:8px;background:var(--lg-surface-soft);border:1px solid var(--lg-divider);display:flex;flex-direction:column;gap:1px}
    .gcp-up-grid span{font-size:11px;color:var(--lg-ink-soft);font-weight:600}
    .gcp-up-grid b{font-family:Consolas,ui-monospace,monospace;font-size:11px;font-variant-numeric:tabular-nums;color:var(--lg-ink)}
    .gcp-up-note{font-size:11px;color:var(--lg-ink-soft)}
    .gcp-up-line{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:4px;border-top:1px solid var(--lg-divider);font-size:11px;color:var(--lg-ink-soft)}
    .gcp-up-line b{font-family:Consolas,ui-monospace,monospace;font-variant-numeric:tabular-nums;color:var(--lg-ink)}
    .gcp-modal-scrim{position:fixed;inset:0;z-index:2147483003;background:rgba(15,23,42,.44);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);display:none;pointer-events:auto}
    .gcp-modal-scrim.is-open{display:block}
    .gcp-privacy-modal{position:fixed;left:50%;top:28px;transform:translateX(-50%);z-index:2147483004;width:min(388px,calc(100vw - 28px));max-height:80vh;overflow-y:auto;box-sizing:border-box;padding:14px 16px;border-radius:18px;background:var(--lg-modal-bg);border:1px solid var(--lg-modal-border);box-shadow:0 18px 46px rgba(15,23,42,.28);color:var(--lg-modal-ink);font-family:"Microsoft YaHei UI",system-ui,sans-serif;display:none;pointer-events:auto}
    .gcp-privacy-modal.is-open{display:block}
    .gcp-privacy-title{font-size:13.5px;font-weight:700;color:var(--lg-modal-title);margin-bottom:6px}
    .gcp-privacy-body{font-size:11.5px;line-height:1.5;color:var(--lg-modal-body);margin-bottom:10px}
    .gcp-privacy-actions{display:flex;justify-content:flex-end;gap:8px}
    .gcp-owner-notice{position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483005;width:min(404px,calc(100vw - 28px));max-height:80vh;overflow-y:auto;box-sizing:border-box;padding:14px 16px;border-radius:18px;background:var(--lg-modal-bg);border:1px solid rgba(16,185,129,.45);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);color:var(--lg-modal-ink);display:none;pointer-events:auto}
    .gcp-owner-notice.is-open{display:block}
    .gcp-owner-notice.is-below-privacy{top:min(216px,calc(28vh))}
    .gcp-owner-notice-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
    .gcp-owner-notice-title{font-size:13px;font-weight:700;color:#065f46;display:flex;align-items:center;gap:6px}
    .gcp-owner-badge{padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:#ecfdf5;border:1px solid #6ee7b7;color:#047857;white-space:nowrap}
    .gcp-owner-badge.is-ai{background:#f5f3ff;border-color:#c4b5fd;color:#5b21b6}
    .gcp-owner-badge.is-off{background:#f1f5f9;border-color:#cbd5e1;color:#475569}
    .gcp-owner-mem{position:absolute;right:calc(100% + max(12px, var(--gcp-rail-ovf, 0px) + 12px));bottom:12px;width:min(392px,calc(100vw - 24px));max-height:min(84vh,640px);overflow-y:auto;z-index:27;pointer-events:auto;display:none}
    .gcp-owner-mem .gcp-scard{padding:11px 13px;background:linear-gradient(155deg,rgba(255,255,255,.95),rgba(246,249,255,.93) 55%,rgba(252,247,255,.94));border:1px solid rgba(255,255,255,.96);box-shadow:0 18px 42px rgba(15,23,42,.34),0 2px 10px rgba(15,23,42,.12),inset 0 1.5px 0 #fff}
    .gcp-owner-mem .gcp-stitle{white-space:nowrap;flex-shrink:0}
    .gcp-owner-mem .gcp-mlbl{color:#334155}
    .gcp-owner-mem .gcp-mc{background:rgba(255,255,255,.86);border-color:rgba(203,213,225,.78)}
    .gcp-owner-mem.is-above{right:0;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px))}
    .gcp-owner-mem.is-open{display:block}
    .gcp-om-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:5px 0;font-size:12px}
    .gcp-om-lbl{font-weight:600;color:#0f172a}
    .gcp-om-sub{font-size:11px;color:#334155;line-height:1.38}
    .gcp-om-switch{appearance:none;width:36px;height:20px;border-radius:999px;background:#cbd5e1;position:relative;cursor:pointer;border:none;flex-shrink:0;transition:background 150ms ease}
    .gcp-om-switch::after{content:'';position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;background:#fff;box-shadow:0 1px 3px rgba(15,23,42,.24);transition:transform 150ms ease}
    .gcp-om-switch.is-on{background:#10b981}
    .gcp-om-switch.is-on.is-ai{background:#8b5cf6}
    .gcp-om-switch.is-on::after{transform:translateX(16px)}
    .gcp-om-chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
    .gcp-om-chip{padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;background:rgba(255,255,255,.72);border:1px solid rgba(196,181,253,.65);color:#312e81}
    .gcp-om-chip.topic{background:#f0f9ff;border-color:#bae6fd;color:#0369a1}
    .gcp-om-sec{margin-top:7px;padding-top:7px;border-top:1px solid var(--lg-divider)}
    .gcp-om-input{width:100%;box-sizing:border-box;padding:5px 8px;border-radius:9px;border:1px solid rgba(148,163,184,.55);background:rgba(255,255,255,.9);color:var(--lg-ink);font-size:11.5px;font-family:inherit;outline:none}
    .gcp-om-input:focus{border-color:#7c3aed;box-shadow:0 0 0 2px rgba(124,58,237,.16)}
    .gcp-om-num{width:54px;padding:3px 6px;border-radius:8px;border:1px solid rgba(148,163,184,.55);background:#fff;color:var(--lg-ink);font-size:11.5px;font-family:Consolas,ui-monospace,monospace;text-align:center}
    .gcp-om-msg{margin-top:6px;padding:5px 8px;border-radius:9px;font-size:11px;line-height:1.4;background:#eef2ff;color:#312e81;display:none}
    .gcp-om-msg.is-on{display:block}
    .gcp-om-msg.is-err{background:#fff1f2;color:#be123c}
    .gcp-om-msg.is-ok{background:#ecfdf5;color:#065f46}
    .gcp-om-ai-sum{margin-top:6px;padding:6px 8px;border-radius:10px;background:#f5f3ff;border:1px solid #ddd6fe;font-size:11px;color:#3b0764;line-height:1.42}
    .gcp-om-tip{margin-top:5px;padding:5px 7px;border-radius:10px;background:rgba(248,250,252,.92);border:1px dashed rgba(148,163,184,.58);font-size:11px;color:#334155;line-height:1.38}
    .gcp-om-btn-row{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;margin-top:6px}
    .gcp-ai-backdrop{position:fixed;inset:0;z-index:2147483005;background:rgba(15,23,42,.44);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);display:none;pointer-events:auto}
    .gcp-ai-backdrop.is-open{display:block}
    .gcp-ai-confirm{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483006;width:min(372px,calc(100vw - 28px));max-height:80vh;overflow-y:auto;box-sizing:border-box;padding:15px 16px;border-radius:18px;background:var(--lg-modal-bg);border:1.5px solid rgba(139,92,246,.6);box-shadow:0 24px 56px rgba(15,23,42,.38);color:var(--lg-modal-ink);display:none;pointer-events:auto}
    .gcp-ai-confirm.is-open{display:block}
    .gcp-mi{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 11px;border-radius:11px;cursor:pointer;white-space:nowrap;font-weight:500;color:var(--lg-ink);transition:background 120ms ease,box-shadow 120ms ease}.gcp-mi:hover,.gcp-mi.is-active{background:var(--lg-pill-hover);color:var(--lg-ink);box-shadow:0 1px 4px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.24)}
    .gcp-marrow{display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;color:var(--lg-ink-soft);margin-left:6px;transition:transform 120ms ease}
    .gcp-marrow.is-left{transform:rotate(180deg)}
    .gcp-chk{color:#38bdf8;font-weight:800;width:14px;display:inline-block}
    .gcp-kbd{color:var(--lg-ink-soft);font-size:11px;font-weight:500;margin-left:18px}
    .gcp-msep{height:1px;background:var(--lg-divider);margin:5px 8px}.gcp-mlab{padding:4px 11px 2px;font-size:11px;color:var(--lg-ink-soft);font-weight:700;letter-spacing:.2px}
    .gcp-idle-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;padding:4px 6px}
    .gcp-idle-chip{appearance:none;border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.46);color:var(--lg-ink);border-radius:10px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.80);transition:background 120ms ease,box-shadow 120ms ease}
    .gcp-idle-chip:hover,.gcp-idle-chip.is-on{background:rgba(255,255,255,.82);color:var(--lg-ink);box-shadow:var(--lg-shadow-sm)}
    .gcp-wardrobe-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:6px}
    .gcp-outfit-card{appearance:none;display:flex;flex-direction:column;align-items:center;gap:4px;padding:8px 6px 7px;border-radius:14px;border:1.5px solid rgba(199,210,254,.72);background:rgba(255,255,255,.78);cursor:pointer;color:var(--lg-ink);font-family:inherit;width:118px;box-shadow:0 2px 8px rgba(49,46,129,.08),inset 0 1px 0 rgba(255,255,255,.92);transition:transform 140ms ease,border-color 140ms ease,background 140ms ease,box-shadow 140ms ease}
    .gcp-outfit-card:hover{transform:translateY(-1px);border-color:rgba(129,140,248,.92);background:rgba(245,243,255,.94);box-shadow:0 6px 16px rgba(79,70,229,.16)}
    .gcp-outfit-card.is-active{border-color:#6366f1;background:rgba(238,242,255,.96);box-shadow:0 4px 14px rgba(99,102,241,.24)}
    .gcp-outfit-card img{width:96px;height:112px;object-fit:contain;border-radius:8px;display:block;background:transparent;pointer-events:none}
    .gcp-outfit-title{font-size:11.5px;font-weight:700;color:#1e1b4b;line-height:1.2}
    .gcp-outfit-badge{font-size:11px;font-weight:600;padding:1.5px 7px;border-radius:999px;background:rgba(226,232,240,.78);color:#475569;line-height:1.25}
    .gcp-outfit-card.is-active .gcp-outfit-badge{background:#6366f1;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-btn{background:rgba(30,41,59,.78);border-color:rgba(148,163,184,.34);color:#e2e8f0;box-shadow:none}
    :host([data-gcp-theme="dark"]) .gcp-btn:hover{background:rgba(51,65,85,.92);color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-btn.is-on{background:#6366f1;border-color:#818cf8;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-mc,:host([data-gcp-theme="dark"]) .gcp-stab,:host([data-gcp-theme="dark"]) .gcp-schar,:host([data-gcp-theme="dark"]) .gcp-cpm-row,:host([data-gcp-theme="dark"]) .gcp-rank-row,:host([data-gcp-theme="dark"]) .gcp-idle-chip{background:rgba(30,41,59,.72);border-color:rgba(148,163,184,.28);color:#e2e8f0;box-shadow:none}
    :host([data-gcp-theme="dark"]) .gcp-stab.is-on{background:rgba(99,102,241,.42);border-color:#818cf8;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-msub,:host([data-gcp-theme="dark"]) .gcp-snum,:host([data-gcp-theme="dark"]) .gcp-scnt,:host([data-gcp-theme="dark"]) .gcp-sempty,:host([data-gcp-theme="dark"]) .gcp-sfoot{color:rgba(203,213,225,.76)}
    :host([data-gcp-theme="dark"]) .gcp-reset-btn{color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-cap{background:rgba(30,41,59,.86);border-color:rgba(148,163,184,.35);color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-kpop.center{color:#ddd6fe;background:linear-gradient(155deg,rgba(76,29,149,.78),rgba(49,46,129,.78));border-color:rgba(167,139,250,.65)}
    :host([data-gcp-theme="dark"]) .gcp-kpop.right{color:#fbcfe8;background:linear-gradient(155deg,rgba(131,24,67,.72),rgba(30,41,59,.78))}
    :host([data-gcp-theme="dark"]) .gcp-kpop.space{color:#bae6fd;background:linear-gradient(155deg,rgba(12,74,110,.76),rgba(30,41,59,.78))}
    :host([data-gcp-theme="dark"]) .gcp-whisper[data-kind="happy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(49,33,74,.94),rgba(30,27,58,.92) 55%,rgba(24,33,54,.92));border-color:rgba(244,114,182,.42);color:#f1f5f9}
    :host([data-gcp-theme="dark"]) .gcp-whisper[data-kind="cozy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(54,43,32,.94),rgba(33,30,52,.92) 60%,rgba(24,33,54,.92));border-color:rgba(251,191,36,.40);color:#f1f5f9}
    @media (prefers-color-scheme:dark){:host(:not([data-gcp-theme="light"])) .gcp-whisper[data-kind="happy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(49,33,74,.94),rgba(30,27,58,.92) 55%,rgba(24,33,54,.92));border-color:rgba(244,114,182,.42);color:#f1f5f9}:host(:not([data-gcp-theme="light"])) .gcp-whisper[data-kind="cozy"]{background:var(--lg-sheen),linear-gradient(155deg,rgba(54,43,32,.94),rgba(33,30,52,.92) 60%,rgba(24,33,54,.92));border-color:rgba(251,191,36,.40);color:#f1f5f9}}
    :host([data-gcp-theme="dark"]) .gcp-owner-mem .gcp-scard{background:linear-gradient(155deg,rgba(24,28,46,.96),rgba(17,24,39,.96));border-color:rgba(129,140,248,.42)}
    :host([data-gcp-theme="dark"]) .gcp-owner-mem .gcp-mlbl,:host([data-gcp-theme="dark"]) .gcp-om-sub,:host([data-gcp-theme="dark"]) .gcp-om-tip{color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-om-lbl{color:#f1f5f9}
    :host([data-gcp-theme="dark"]) .gcp-om-tip{background:rgba(15,23,42,.72);border-color:rgba(148,163,184,.32)}
    :host([data-gcp-theme="dark"]) .gcp-om-input,:host([data-gcp-theme="dark"]) .gcp-om-num{background:rgba(15,23,42,.88);border-color:rgba(148,163,184,.38);color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-outfit-card{background:rgba(30,41,59,.84);border-color:rgba(129,140,248,.4)}
    :host([data-gcp-theme="dark"]) .gcp-outfit-title{color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-mc.usd .gcp-mval{color:#fbbf24}
    :host([data-gcp-theme="dark"]) .gcp-rm-title,:host([data-gcp-theme="dark"]) .gcp-rm-proj-name,:host([data-gcp-theme="dark"]) .gcp-rm-ititle,:host([data-gcp-theme="dark"]) .gcp-rm-empty-title,:host([data-gcp-theme="dark"]) .gcp-rm-form-title{color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-rm-pct,:host([data-gcp-theme="dark"]) .gcp-rm-gbadge,:host([data-gcp-theme="dark"]) .gcp-rm-prio{color:#a5b4fc}
    :host([data-gcp-theme="dark"]) .gcp-rm-meta-line,:host([data-gcp-theme="dark"]) .gcp-rm-gempty,:host([data-gcp-theme="dark"]) .gcp-rm-idetail,:host([data-gcp-theme="dark"]) .gcp-rm-empty-hint{color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-rm-progress{background:rgba(51,65,85,.78)}
    :host([data-gcp-theme="dark"]) .gcp-rm-icon-btn,:host([data-gcp-theme="dark"]) .gcp-rm-tab,:host([data-gcp-theme="dark"]) .gcp-rm-chip,:host([data-gcp-theme="dark"]) .gcp-rm-ghead,:host([data-gcp-theme="dark"]) .gcp-rm-btn,:host([data-gcp-theme="dark"]) .gcp-rm-mini{background:rgba(30,41,59,.88);border-color:rgba(129,140,248,.42);color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-rm-icon-btn:hover,:host([data-gcp-theme="dark"]) .gcp-rm-chip:hover,:host([data-gcp-theme="dark"]) .gcp-rm-tab:hover,:host([data-gcp-theme="dark"]) .gcp-rm-btn:hover{background:rgba(51,65,85,.95);color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-rm-tab.is-on,:host([data-gcp-theme="dark"]) .gcp-rm-chip.is-on,:host([data-gcp-theme="dark"]) .gcp-rm-btn.is-primary{background:#4f46e5;border-color:#818cf8;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-rm-chip.is-layer.is-on{background:#3730a3;border-color:#a5b4fc;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-rm-item,:host([data-gcp-theme="dark"]) .gcp-rm-form{background:rgba(30,41,59,.86);border-color:rgba(129,140,248,.34)}
    :host([data-gcp-theme="dark"]) .gcp-rm-item.is-done .gcp-rm-ititle{color:#94a3b8}
    :host([data-gcp-theme="dark"]) .gcp-rm-chk{background:rgba(15,23,42,.8);border-color:#818cf8}
    :host([data-gcp-theme="dark"]) .gcp-rm-st{background:rgba(67,56,202,.38);border-color:rgba(129,140,248,.48);color:#c7d2fe}
    :host([data-gcp-theme="dark"]) .gcp-rm-st[data-st="done"],:host([data-gcp-theme="dark"]) .gcp-rm-src{background:rgba(6,95,70,.42);border-color:rgba(52,211,153,.45);color:#a7f3d0}
    :host([data-gcp-theme="dark"]) .gcp-rm-st[data-st="blocked"]{background:rgba(159,18,57,.42);border-color:rgba(251,113,133,.48);color:#fecdd3}
    :host([data-gcp-theme="dark"]) .gcp-rm-target{background:rgba(15,23,42,.78);color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-rm-input,:host([data-gcp-theme="dark"]) .gcp-rm-select,:host([data-gcp-theme="dark"]) .gcp-rm-textarea{background:rgba(15,23,42,.88);border-color:rgba(148,163,184,.38);color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-rm-foot{border-top-color:rgba(129,140,248,.34)}
    :host([data-gcp-theme="dark"]) .gcp-rm-fb{color:#6ee7b7}
    :host([data-gcp-theme="dark"]) .gcp-rm-fb.is-err{color:#fda4af}
    :host([data-gcp-theme="dark"]) .gcp-todo-item{background:rgba(30,41,59,.88);border-color:rgba(129,140,248,.36);color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-todo-lead,:host([data-gcp-theme="dark"]) .gcp-todo-title{color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-todo-detail,:host([data-gcp-theme="dark"]) .gcp-todo-foot-hint{color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-agent-badge{background:rgba(30,41,59,.92);color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-quota-wrap{background:rgba(30,41,59,.90);border-color:rgba(129,140,248,.48);color:#e2e8f0}
  `;

  const rootWrap = document.createElement('div');
  rootWrap.className = 'gcp-root';

  const statsPop = document.createElement('div');
  statsPop.className = 'gcp-stats-pop';
  statsPop.setAttribute('role', 'dialog');
  statsPop.setAttribute('aria-label', '✦ 星穹英文字母统计');
  statsPop.innerHTML = `<div class="gcp-scard"><div class="gcp-shead"><span class="gcp-stitle" id="gcp-stitle">✦ 星穹英文字母统计</span><div class="gcp-sctrls"><button type="button" class="gcp-btn" id="gcp-sc-today">今日</button><button type="button" class="gcp-btn is-on" id="gcp-sc-all">累计</button><button type="button" class="gcp-btn" id="gcp-sc-close" aria-label="关闭统计">×</button></div></div><div class="gcp-grid" style="margin-top:8px"><div class="gcp-mc"><span class="gcp-mlbl" id="gcp-slbl-chars">累计英文</span><span class="gcp-mval" id="gcp-sval-chars">0 字母</span><span class="gcp-msub" id="gcp-ssub-chars">今日 0 字母</span></div><div class="gcp-mc"><span class="gcp-mlbl" id="gcp-slbl-keys">总击键</span><span class="gcp-mval" id="gcp-sval-keys">0 击</span><span class="gcp-msub" id="gcp-ssub-keys">今日 0 次</span></div><div class="gcp-mc usd"><span class="gcp-mlbl" id="gcp-slbl-top">最常用</span><span class="gcp-mval" id="gcp-sval-top">-</span><span class="gcp-msub" id="gcp-ssub-top">0 次</span></div></div><div class="gcp-cpm-row"><span class="gcp-cpm-item"><span id="gcp-slbl-cpm">⚡ 实时 CPM:</span> <strong id="gcp-sval-cpm">0</strong></span><span class="gcp-cpm-item"><span id="gcp-slbl-peak-cpm">🏆 峰值 CPM:</span> <strong id="gcp-sval-peak-cpm">0</strong></span></div><div class="gcp-rank-row" id="gcp-rank-row"><div class="gcp-rank-head"><span class="gcp-rank-title" id="gcp-rank-title">✦ Lv.1 星尘初遇</span><span class="gcp-rank-sub" id="gcp-rank-sub">0%</span></div><div class="gcp-rank-track"><div class="gcp-rank-fill" id="gcp-rank-fill" style="width:0%"></div></div></div><div class="gcp-stabs"><button type="button" class="gcp-stab is-on" id="gcp-tab-chars">英文字母</button><button type="button" class="gcp-stab" id="gcp-tab-keys">物理按键</button><button type="button" class="gcp-stab" id="gcp-tab-heat">热力图</button></div><div class="gcp-srank" id="gcp-srank"></div><div class="gcp-sfoot"><span id="gcp-sfoot-note">仅统计英文字母 (含拼音打字) · 不统计中文</span><button type="button" class="gcp-btn danger" id="gcp-sc-reset">清空统计</button></div></div>`;

  const squeezeBubble = document.createElement('button');
  squeezeBubble.type = 'button';
  squeezeBubble.className = 'gcp-squeeze-bubble';

  const stageWrap = document.createElement('div');
  stageWrap.className = 'gcp-stage-wrap';
  const glCanvas = document.createElement('canvas');
  glCanvas.className = 'gcp-gl-canvas';
  const fxCanvas = document.createElement('canvas');
  fxCanvas.className = 'gcp-canvas gcp-fx-canvas';
  const reachCanvas = document.createElement('canvas');
  reachCanvas.className = 'gcp-reach-canvas';
  const canvas = fxCanvas;
  const whisperEl = document.createElement('div');
  whisperEl.className = 'gcp-whisper';
  const todoBubbleEl = document.createElement('div');
  todoBubbleEl.className = 'gcp-todo-bubble';
  const roadmapPanelEl = document.createElement('div');
  roadmapPanelEl.className = 'gcp-rm-panel';
  roadmapPanelEl.setAttribute('role', 'dialog');
  const topRailEl = document.createElement('div');
  topRailEl.className = 'gcp-top-rail';
  const railRow1El = document.createElement('div');
  railRow1El.className = 'gcp-rail-row1';
  const railLeftEl = document.createElement('div');
  railLeftEl.className = 'gcp-rail-left';
  const railRightEl = document.createElement('div');
  railRightEl.className = 'gcp-rail-right';
  const keyPopupsEl = document.createElement('div');
  keyPopupsEl.className = 'gcp-key-popups';
  const zzzEl = document.createElement('div');
  zzzEl.className = 'gcp-zzz';
  const zzzSpans = [0, 1, 2].map((i) => {
    const sp = document.createElement('span');
    sp.className = 'gcp-zchar';
    sp.textContent = i ? 'z' : 'Z';
    zzzEl.appendChild(sp);
    return sp;
  });
  const winkLayerEl = document.createElement('div');
  winkLayerEl.className = 'gcp-wink-layer';
  const cpmPillEl = document.createElement('button');
  cpmPillEl.type = 'button';
  cpmPillEl.className = 'gcp-cpm-pill';
  cpmPillEl.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleSpeedUnit();
  });
  const cpmStatsRowEl = statsPop.querySelector('.gcp-cpm-row');
  if (cpmStatsRowEl) {
    cpmStatsRowEl.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSpeedUnit();
    });
  }
  const focusBadgeEl = document.createElement('span');
  focusBadgeEl.className = 'gcp-focus-badge';
  focusBadgeEl.setAttribute('aria-label', 'Focus mode DND');
  focusBadgeEl.textContent = '☽ 勿扰';
  const agentBadgeEl = document.createElement('button');
  agentBadgeEl.type = 'button';
  agentBadgeEl.className = 'gcp-agent-badge';
  agentBadgeEl.setAttribute('aria-label', 'Agent state');
  const quotaWrapEl = document.createElement('div');
  quotaWrapEl.className = 'gcp-quota-wrap';
  const privacyModalEl = document.createElement('div');
  privacyModalEl.className = 'gcp-privacy-modal';
  privacyModalEl.setAttribute('role', 'dialog');
  const bugBadgeEl = document.createElement('div');
  bugBadgeEl.className = 'gcp-bug-badge';
  const goodnightCardEl = document.createElement('div');
  goodnightCardEl.className = 'gcp-goodnight-card';
  goodnightCardEl.innerHTML = '<div class="gcp-gn-title" id="gcp-gn-title">🌙 今日战绩 · 晚安喵</div><div class="gcp-gn-sub" id="gcp-gn-sub"></div><div class="gcp-gn-highlights" id="gcp-gn-highlights"></div>';
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'gcp-reset-btn';
  resetBtn.id = 'gcp-reset-pos-size';
  resetBtn.textContent = '↺';
  const starStatsBtn = document.createElement('button');
  starStatsBtn.type = 'button';
  starStatsBtn.className = 'gcp-star-stats-btn';
  starStatsBtn.id = 'gcp-star-stats';
  starStatsBtn.textContent = '✦';
  railLeftEl.append(focusBadgeEl, agentBadgeEl, quotaWrapEl, cpmPillEl);
  railRightEl.append(resetBtn, starStatsBtn);
  railRow1El.append(railLeftEl, railRightEl);
  topRailEl.append(railRow1El, keyPopupsEl);
  stageWrap.append(glCanvas, fxCanvas, reachCanvas, topRailEl, zzzEl, winkLayerEl, bugBadgeEl, goodnightCardEl);
  const RIGHT_CLICK_HINT_KEY = 'gcp_right_click_hint_seen_v1';
  let rightClickHintShown = false;
  try { rightClickHintShown = Boolean(root.localStorage?.getItem(RIGHT_CLICK_HINT_KEY)); } catch (err) { logSwallowed('loadRightClickHint', err); }
  let stageHovered = false;
  rootWrap.addEventListener('mouseenter', () => {
    stageHovered = true;
    if (overlayBooted) positionFloatingOverlays();
    if (!rightClickHintShown && sim && !state.locked && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' && sim.roamPhase === 'none' && sim.t >= sim.whisperUntil) {
      rightClickHintShown = true;
      try { root.localStorage?.setItem(RIGHT_CLICK_HINT_KEY, '1'); } catch (err) { logSwallowed('saveRightClickHint', err); }
      setWhisper(t('rightClickHint'), 3.2, 'happy');
    }
  });
  rootWrap.addEventListener('mouseleave', () => { stageHovered = false; });
  let railRo = null;
  if (typeof ResizeObserver === 'function') {
    try {
      railRo = new ResizeObserver(() => { if (overlayBooted) positionFloatingOverlays(); });
      railRo.observe(topRailEl);
    } catch (err) { logSwallowed('railResizeObserver', err); }
  }
  rootWrap.addEventListener('mouseenter', () => { if (overlayBooted) positionFloatingOverlays(); });

  const hudCardEl = document.createElement('div');
  hudCardEl.className = 'gcp-hud-card';
  const hudRowsEl = document.createElement('div');
  hudRowsEl.className = 'gcp-hud-rows';
  const hudCapEls = new Map();
  for (const row of KEY_ROWS_21) {
    const rDiv = document.createElement('div');
    rDiv.className = 'gcp-hud-row';
    for (const k of row) {
      const cap = document.createElement('span');
      cap.className = `gcp-cap ${k.side}`;
      cap.style.flex = String(k.span);
      if (k.code === 'ShiftLeft') { cap.style.minWidth = '48px'; cap.style.padding = '0 6px'; }
      cap.textContent = k.label;
      hudCapEls.set(k.code, cap);
      rDiv.appendChild(cap);
    }
    hudRowsEl.appendChild(rDiv);
  }
  hudCardEl.appendChild(hudRowsEl);

  const pillModeBtn = document.createElement('button');
  pillModeBtn.type = 'button';
  pillModeBtn.className = 'gcp-pill-mode';

  const roamWrap = document.createElement('div');
  roamWrap.className = 'gcp-roam-wrap';
  const roamBubbleEl = document.createElement('div');
  roamBubbleEl.className = 'gcp-roam-bubble';
  const roamWordEl = document.createElement('div');
  roamWordEl.className = 'gcp-roam-word';
  const roamCanvas = document.createElement('canvas');
  roamCanvas.className = 'gcp-roam-canvas';
  roamWrap.append(roamBubbleEl, roamWordEl, roamCanvas);
  const roamCtx = roamCanvas.getContext('2d');

  const menuEl = document.createElement('div');
  menuEl.className = 'gcp-menu';
  const submenuEl = document.createElement('div');
  submenuEl.className = 'gcp-submenu';
  const subsubmenuEl = document.createElement('div');
  subsubmenuEl.className = 'gcp-subsubmenu';
  const ownerNoticeEl = document.createElement('div');
  ownerNoticeEl.className = 'gcp-owner-notice';
  ownerNoticeEl.setAttribute('role', 'dialog');
  const ownerMemCardEl = document.createElement('div');
  ownerMemCardEl.className = 'gcp-owner-mem';
  ownerMemCardEl.setAttribute('role', 'dialog');
  const modalScrimEl = document.createElement('div');
  modalScrimEl.className = 'gcp-modal-scrim';
  const aiBackdropEl = document.createElement('div');
  aiBackdropEl.className = 'gcp-ai-backdrop';
  const aiConfirmEl = document.createElement('div');
  aiConfirmEl.className = 'gcp-ai-confirm';
  aiConfirmEl.setAttribute('role', 'alertdialog');
  rootWrap.append(statsPop, ownerMemCardEl, squeezeBubble, whisperEl, todoBubbleEl, roadmapPanelEl, stageWrap, hudCardEl, pillModeBtn);
  shadow.append(styleEl, rootWrap, menuEl, submenuEl, subsubmenuEl, modalScrimEl, privacyModalEl, ownerNoticeEl, aiBackdropEl, aiConfirmEl, roamWrap);
  let modalScrimObserver = null;
  function syncModalScrim() {
    const on = privacyModalEl.classList.contains('is-open') || ownerNoticeEl.classList.contains('is-open');
    modalScrimEl.classList.toggle('is-open', on);
  }
  if (typeof MutationObserver === 'function') {
    modalScrimObserver = new MutationObserver(syncModalScrim);
    modalScrimObserver.observe(privacyModalEl, { attributes: true, attributeFilter: ['class'] });
    modalScrimObserver.observe(ownerNoticeEl, { attributes: true, attributeFilter: ['class'] });
  }
  modalScrimEl.addEventListener('click', (e) => {
    e.stopPropagation();
    const privacyWasOpen = privacyModalEl.classList.contains('is-open');
    privacyModalEl.classList.remove('is-open');
    ownerNoticeEl.classList.remove('is-open');
    ownerNoticeEl.classList.remove('is-below-privacy');
    if (privacyWasOpen) {
      saveState({ privacyNoticeShown: true, privacyNoticeVersion: Number(SHARED_RULES.privacyNoticeVersion || 1) });
    }
    syncModalScrim();
  });
  (document.body || document.documentElement).appendChild(hostEl);

  const reducedMotionMq = typeof root.matchMedia === 'function' ? root.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let prefersReducedMotion = Boolean(reducedMotionMq?.matches);
  const darkSchemeMq = typeof root.matchMedia === 'function' ? root.matchMedia('(prefers-color-scheme: dark)') : null;
  let activeThemeMode = 'light';
  let lastThemeCheckAt = 0;
  function parseRgbLuminance(str) {
    const m = String(str || '').match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([0-9.]+))?\)/i);
    if (!m) return null;
    const alpha = m[4] != null ? Number(m[4]) : 1;
    if (alpha < 0.25) return null;
    return (0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3])) / 255;
  }
  function detectHostTheme(force = false) {
    const now = Date.now();
    if (!force && now - lastThemeCheckAt < 2000) return activeThemeMode;
    lastThemeCheckAt = now;
    let next = darkSchemeMq?.matches ? 'dark' : 'light';
    try {
      const rootEl = document.documentElement;
      const dt = String(rootEl?.getAttribute?.('data-theme') || document.body?.getAttribute?.('data-theme') || '').toLowerCase();
      const cls = `${rootEl?.className || ''} ${document.body?.className || ''}`.toLowerCase();
      if (dt.includes('dark') || /\b(vscode-dark|theme-dark|dark-theme|dark)\b/.test(cls)) next = 'dark';
      else if (dt.includes('light') || /\b(vscode-light|theme-light|light-theme)\b/.test(cls)) next = 'light';
      else {
        const lum = parseRgbLuminance(root.getComputedStyle?.(document.body)?.backgroundColor)
          ?? parseRgbLuminance(root.getComputedStyle?.(rootEl)?.backgroundColor);
        if (lum != null) next = lum < 0.45 ? 'dark' : 'light';
      }
    } catch (err) { logSwallowed('detectHostTheme', err); }
    if (next !== activeThemeMode || hostEl.dataset.gcpTheme !== next) {
      activeThemeMode = next;
      hostEl.dataset.gcpTheme = next;
      syncActiveDeskTableProp();
    }
    return activeThemeMode;
  }
  let lastFrameRenderSig = '';
  let frameDirty = true;
  function markFrameDirty() {
    frameDirty = true;
    lastFrameRenderSig = '';
  }
  const onReducedMotionChange = (ev) => {
    prefersReducedMotion = Boolean(ev?.matches);
    markFrameDirty();
    if (sim) renderFrame();
  };
  let themeRafId = 0;
  const onDarkSchemeChange = () => { detectHostTheme(true); markFrameDirty(); if (sim) renderFrame(); };
  let themeObserver = null;
  if (typeof MutationObserver === 'function') {
    try {
      themeObserver = new MutationObserver(() => {
        if (themeRafId || document.hidden) return;
        themeRafId = root.requestAnimationFrame(() => {
          themeRafId = 0;
          const prev = activeThemeMode;
          if (detectHostTheme(true) !== prev && sim) { markFrameDirty(); renderFrame(); }
        });
      });
      if (document.documentElement) themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
      if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    } catch (err) { logSwallowed('themeObserver', err); }
  }
  try { reducedMotionMq?.addEventListener?.('change', onReducedMotionChange); } catch (err) { logSwallowed('rmMq', err); }
  try { darkSchemeMq?.addEventListener?.('change', onDarkSchemeChange); } catch (err) { logSwallowed('dsMq', err); }

  function isReducedMotionActive() {
    return Boolean(prefersReducedMotion || state?.reducedMotion);
  }
  let sfxAudioCtx = null;
  function playSoftSfx(kind = 'tap') {
    if (!state?.sfxEnabled) return;
    const chKey = kind === 'purr' ? 'purr' : kind === 'chime' ? 'chime' : 'typing';
    if (state.sfxChannels && state.sfxChannels[chKey] === false) return;
    const vol = clamp(Number(state.sfxVolume ?? 0.65), 0, 1);
    if (vol <= 0.005) return;
    try {
      const Ctx = root.AudioContext || root.webkitAudioContext;
      if (!Ctx) return;
      if (!sfxAudioCtx) sfxAudioCtx = new Ctx();
      if (sfxAudioCtx.state === 'suspended') sfxAudioCtx.resume?.().catch(() => {});
      const nowA = sfxAudioCtx.currentTime;
      const osc = sfxAudioCtx.createOscillator();
      const gain = sfxAudioCtx.createGain();
      osc.type = chKey === 'purr' ? 'triangle' : 'sine';
      const f0 = chKey === 'purr' ? 112 : chKey === 'chime' ? 740 : 520;
      const f1 = chKey === 'purr' ? 88 : chKey === 'chime' ? 988 : 340;
      const dur = chKey === 'purr' ? 0.22 : chKey === 'chime' ? 0.16 : 0.075;
      const peak = (chKey === 'purr' ? 0.045 : chKey === 'chime' ? 0.036 : 0.032) * vol;
      osc.frequency.setValueAtTime(f0, nowA);
      osc.frequency.exponentialRampToValueAtTime(f1, nowA + dur * 0.8);
      gain.gain.setValueAtTime(0.0001, nowA);
      gain.gain.linearRampToValueAtTime(Math.max(0.0002, peak), nowA + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, nowA + dur);
      osc.connect(gain);
      gain.connect(sfxAudioCtx.destination);
      osc.start(nowA);
      osc.stop(nowA + dur + 0.015);
    } catch (err) { logSwallowed('playSoftSfx', err); }
  }

  const ctx = fxCanvas.getContext('2d');
  const reachCtx = reachCanvas.getContext('2d');
  const kbOverlayCanvas = document.createElement('canvas');
  const kbOverlayCtx = kbOverlayCanvas.getContext('2d');
  let lastKbOverlaySig = '';
  let lastKbOverlayOn = false;
  let glRig = root.GeminiCatLive2DRig?.createLive2DRig
    ? root.GeminiCatLive2DRig.createLive2DRig(glCanvas, { manifest: activeManifest })
    : null;
  function setGlCanvasDisplay(val) {
    glCanvas.style.display = val;
    const fb = glRig && typeof glRig.getFallbackCanvas === 'function' ? glRig.getFallbackCanvas() : null;
    if (fb) fb.style.display = (val === 'block' && glRig.isContextLost && glRig.isContextLost()) ? 'block' : 'none';
  }
  function syncGlFallbackStyle() {
    const fb = glRig && typeof glRig.getFallbackCanvas === 'function' ? glRig.getFallbackCanvas() : null;
    if (!fb) return;
    fb.style.opacity = glCanvas.style.opacity;
    fb.style.transformOrigin = glCanvas.style.transformOrigin;
    fb.style.transform = glCanvas.style.transform;
    if (glRig.isContextLost && glRig.isContextLost()) {
      fb.style.display = glCanvas.style.display === 'none' ? 'none' : 'block';
    }
  }
  let atlasImg = new Image();
  let atlasLoaded = false;
  let currentAtlasSrc = ATLAS_SRC;
  function attachAtlasHandlers(img) {
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (img !== atlasImg) return;
      atlasLoaded = true;
      if (glRig) {
        glRig.setAtlas(atlasImg, activeManifest);
        syncActiveDeskTableProp();
      }
      markFrameDirty();
      if (sim) { reportOverlayStatus(); resizeCanvas(); renderFrame(); }
    };
    img.onerror = () => {
      if (img !== atlasImg) return;
      atlasLoaded = false;
      logSwallowed('atlasLoad', new Error(`Failed to load atlas: ${currentAtlasSrc}`));
      if (sim) reportOverlayStatus();
    };
  }
  function swapAtlasImage(nextImg, nextManifest) {
    if (!nextImg || nextImg === atlasImg) {
      if (glRig && atlasImg.complete && atlasImg.naturalWidth > 0) glRig.setAtlas(atlasImg, nextManifest || activeManifest);
      return;
    }
    const prevImg = atlasImg;
    prevImg.onload = null;
    prevImg.onerror = null;
    prevImg.src = '';
    atlasImg = nextImg;
    attachAtlasHandlers(atlasImg);
    atlasLoaded = Boolean(atlasImg.complete && atlasImg.naturalWidth > 0);
    if (glRig && atlasLoaded) {
      glRig.setAtlas(atlasImg, nextManifest || activeManifest);
      syncActiveDeskTableProp();
    }
    markFrameDirty();
  }
  attachAtlasHandlers(atlasImg);

  const propImages = [];
  function createOptionalPropLoader(propUrl, fallbackWebp) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    propImages.push(img);
    let loaded = false;
    img.onload = () => {
      loaded = img.naturalWidth > 0 && img.naturalHeight > 0;
      markFrameDirty();
      if (sim) renderFrame();
    };
    img.onerror = () => {
      loaded = false;
    };
    if (propUrl) img.src = propUrl;
    else if (!BOOT.atlasDataUrl && !BOOT.atlasUrl && fallbackWebp) img.src = fallbackWebp;
    else if (fallbackWebp && MEDIA_BASE) img.src = resolveMediaUrl(fallbackWebp.replace(/^\.\//, ''));
    return { img, isLoaded: () => loaded };
  }
  const deskTableProp = createOptionalPropLoader(PROPS.deskTable, './prop-desk-table.webp');
  const deskTableDarkProp = createOptionalPropLoader(PROPS.deskTableDark, './prop-desk-table-dark.webp');
  function getActiveDeskTableProp() {
    if (activeThemeMode === 'dark' && deskTableDarkProp.isLoaded()) return deskTableDarkProp;
    return deskTableProp;
  }
  function syncActiveDeskTableProp() {
    if (!glRig || !glRig.setDeskTableImage) return;
    const active = getActiveDeskTableProp();
    if (active?.isLoaded()) glRig.setDeskTableImage(active.img);
  }
  deskTableProp.img.addEventListener('load', syncActiveDeskTableProp);
  deskTableDarkProp.img.addEventListener('load', syncActiveDeskTableProp);
  detectHostTheme(true);
  const deskMouseProp = createOptionalPropLoader(PROPS.deskMouse, './prop-desk-mouse.webp');
  const milkTeaProp = createOptionalPropLoader(PROPS.milkTea, './prop-milk-tea.webp');
  const starFishProp = createOptionalPropLoader(PROPS.starFish, './prop-star-fish.webp');
  const bugBeetleProp = createOptionalPropLoader(PROPS.bugBeetle, './prop-bug-beetle.webp');
  const sleepCapProp = createOptionalPropLoader(PROPS.sleepCap, './prop-sleep-cap.webp');
  const bellBowProp = createOptionalPropLoader(PROPS.bellBow, './prop-bell-bow.webp');
  const starHairpinsProp = createOptionalPropLoader(PROPS.starHairpins, './prop-star-hairpins.webp');
  const strayStarProp = createOptionalPropLoader(PROPS.strayStar, './prop-stray-star.webp');
  const fxPouncePawProp = createOptionalPropLoader(PROPS.fxPouncePaw, './fx-pounce-paw.webp');
  const fxHeartProp = createOptionalPropLoader(PROPS.fxHeart, './fx-heart.webp');
  const fxSparkleProp = createOptionalPropLoader(PROPS.fxSparkle, './fx-sparkle.webp');
  const roamWalkAProp = createOptionalPropLoader(PROPS.roamWalkA, './actions/starry-dress/roam_walk-a.webp');
  const roamWalkBProp = createOptionalPropLoader(PROPS.roamWalkB, './actions/starry-dress/roam_walk-b.webp');
  const roamPickupProp = createOptionalPropLoader(PROPS.roamPickup, './actions/starry-dress/roam_pickup.webp');
  const roamInspectProp = createOptionalPropLoader(PROPS.roamInspect, './actions/starry-dress/roam_inspect.webp');
  const roamCrawlBackAProp = createOptionalPropLoader(PROPS.roamCrawlBackA, './actions/starry-dress/roam_crawl_back-a.webp');
  const roamCrawlBackBProp = createOptionalPropLoader(PROPS.roamCrawlBackB, './actions/starry-dress/roam_crawl_back-b.webp');
  const roamTurnHoldProp = createOptionalPropLoader(PROPS.roamTurnHold, './actions/starry-dress/roam_turn_hold.webp');
  const hasFullRoamSprites = (outfitId = state?.outfit) => {
    const oid = outfitId === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const entry = getOutfitEntry(oid);
    if (entry?.roamFrames && (entry.roamFrames['roam_walk-a'] || entry.roamFrames['roam_walk-b'])) {
      return true;
    }
    if (oid === 'starry-dress') {
      return roamWalkAProp.isLoaded() || roamWalkBProp.isLoaded() || roamPickupProp.isLoaded() || roamInspectProp.isLoaded();
    }
    return false;
  };

  const ACTION_FRAME_FOR_IDLE_ACTION = (ACTION_TRANSITIONS && ACTION_TRANSITIONS.actionFrameForIdle && typeof ACTION_TRANSITIONS.actionFrameForIdle === 'object')
    ? { ...ACTION_TRANSITIONS.actionFrameForIdle }
    : {
        stretch_yawn: 'pose_stretch_yawn',
        ear_radar: 'pose_ear_radar',
        desk_doze: 'pose_desk_doze',
        sip_milk_tea: 'pose_sip_tea',
        groom_paw: 'pose_groom_paw',
        play_tail: 'pose_tail_play',
        catch_star: 'pose_catch_star',
        chin_rest: 'pose_chin_rest',
        look_around: 'pose_look_left',
        shift_posture: 'pose_slouch',
        count_stars: 'pose_count_stars',
        peek_master: 'pose_peek_tilt',
        warm_paws: 'pose_warm_paws',
        double_blink_daze: 'pose_double_blink',
      };
  function getMultiPhaseActionPose(ia, iaP) {
    if (!ia || ia === 'none') return null;
    const p = clamp(Number(iaP) || 0, 0, 1);
    const phases = ACTION_TRANSITIONS?.actionFramePhases?.[ia];
    if (Array.isArray(phases) && phases.length > 0) {
      for (const seg of phases) {
        if (p >= Number(seg.fromP) && p <= Number(seg.toP)) {
          return seg.pose || null;
        }
      }
    }
    if (ia === 'look_around') return p < 0.50 ? 'pose_look_left' : 'pose_look_right';
    if (ia === 'peek_master') return (p >= 0.45 && p <= 0.85) ? 'pose_peek_wink' : 'pose_peek_tilt';
    if (ia === 'shift_posture') return p < 0.52 ? 'pose_slouch' : null;
    if (ia === 'catch_star') return p >= 0.54 ? 'pose_catch_star' : null;
    return ACTION_FRAME_FOR_IDLE_ACTION[ia] || null;
  }
  const ACTION_FRAME_FOR_EVENT = (ACTION_TRANSITIONS && ACTION_TRANSITIONS.actionFrameForEvent && typeof ACTION_TRANSITIONS.actionFrameForEvent === 'object')
    ? { ...ACTION_TRANSITIONS.actionFrameForEvent }
    : {
        headpat: 'pose_groom_paw',
        belly_pet: 'pose_warm_paws',
        tail_pet: 'pose_tail_play',
        welcome: 'pose_wave_hi',
        entrance_wave: 'pose_wave_hi',
        unsqueezed: 'pose_stretch_yawn',
        error_comfort: 'pose_warm_paws',
        goodnight_wave: 'pose_wave_hi',
        goodnight_sleep: 'pose_desk_doze',
        goodnight_wake: 'pose_stretch_yawn',
        idle_lounge: 'pose_desk_doze',
        dizzy: 'pose_groom_paw',
        bug_spot: 'pose_chin_rest',
        fish_welcome: 'pose_wave_hi',
        focus_on: 'pose_desk_doze',
        focus_off: 'pose_wave_hi',
        outfit_switch: 'pose_wave_hi',
        locked: 'pose_chin_rest',
        unlocked: 'pose_wave_hi',
        exp3: 'pose_groom_paw',
        exp4: 'pose_desk_doze',
        rank_up: 'pose_wave_hi',
        task_complete: 'pose_sip_tea',
        reset_pos: 'pose_wave_hi',
        no_task_record: 'pose_chin_rest',
        scale_preset: 'pose_chin_rest',
        quota_alert: 'pose_wave_hi',
      };
  const ROAM_ACTION_SPECS = (ACTION_TRANSITIONS && Array.isArray(ACTION_TRANSITIONS.roamActions) && ACTION_TRANSITIONS.roamActions.some((r) => r && r.strollPool))
    ? ACTION_TRANSITIONS.roamActions.filter((r) => r && r.strollPool)
    : [
        { id: 'roam_stretch', holdSec: 3.4, zh: '离开椅子出来伸个大懒腰喵~ 主人也活动下肩膀吧 ☀️', en: 'Stepped away from the desk for a big stretch nya~ Roll your shoulders too ☀️' },
        { id: 'roam_wave', holdSec: 3.2, zh: '哒哒哒~ 溜达到屏幕这边跟主人挥挥手喵 ✨', en: 'Tip-tap~ Strolled over to wave hi nya ✨' },
        { id: 'roam_sip_tea', holdSec: 3.8, zh: '离开电竞桌摸鱼喝口星光奶茶，好幸福喵 🧋', en: 'Taking a tiny starry milk-tea break away from the desk nya 🧋' },
        { id: 'roam_sit_edge', holdSec: 4.2, zh: '坐在屏幕底边晃腿陪主人写代码喵~ ♡', en: 'Perching right along the bottom edge to keep you company nya~ ♡' },
        { id: 'roam_inspect', holdSec: 3.2, zh: '出来巡视一下页面~ 这边风平浪静没有 Bug 喵 ✨', en: 'Patrolling the viewport~ Calm skies and zero bugs over here nya ✨' },
      ];
  function getPoseProfile(poseKey) {
    const prof = poseKey && ACTION_TRANSITIONS?.poseProfiles?.[poseKey];
    if (prof && typeof prof === 'object') return prof;
    return {
      archetype: 'perk_pop',
      anticipationMs: 110,
      overshootMs: 195,
      exitAnticipationMs: 85,
      exitSettleMs: 165,
      squashIn: [1.05, 0.93],
      squashPeak: [0.96, 1.05],
      offsetIn: [0, 6],
      rotDegIn: -1.6,
      blinkMask: false,
      springImpulse: { ahoge: 0.6, hair: 0.5, tail: 0.5, sitBounce: 0.6, ear: 0.5 },
      vfx: 'sparkle',
    };
  }
  function getTransClass(clsName, fallback = {}) {
    const spec = clsName && ACTION_TRANSITIONS?.transitionClasses?.[clsName];
    return (spec && typeof spec === 'object') ? { ...fallback, ...spec } : fallback;
  }

  let outfitManifest = (BOOT.outfitManifest && typeof BOOT.outfitManifest === 'object') ? BOOT.outfitManifest : null;
  const actionImgCache = new Map();
  const outfitAtlasCache = new Map();
  const getOutfitEntry = (oid) => {
    const list = (outfitManifest && Array.isArray(outfitManifest.outfits)) ? outfitManifest.outfits : [];
    return list.find((it) => it && it.id === oid) || null;
  };
  const getActionFrameImg = (outfitId, key) => {
    if (!key) return null;
    const oid = outfitId === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const entry = getOutfitEntry(oid);
    const meta = (entry?.seatedActions && entry.seatedActions[key]) || (entry?.roamFrames && entry.roamFrames[key]) || null;
    if (outfitManifest && !meta) return null;
    const cacheId = `${oid}:${key}`;
    let rec = actionImgCache.get(cacheId);
    if (rec) return (rec.loaded && rec.img.naturalWidth > 0) ? rec : null;
    const rel = meta?.url || `actions/${oid}/${key}.webp`;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    rec = { img, loaded: false, failed: false, meta: meta || null };
    img.onload = () => { rec.loaded = true; };
    img.onerror = () => { rec.failed = true; };
    img.src = resolveMediaUrl(rel);
    actionImgCache.set(cacheId, rec);
    return null;
  };
  const canUseRoamFrame = (key) => {
    const oid = state?.outfit === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const entry = getOutfitEntry(oid);
    if (entry?.roamFrames && entry.roamFrames[key]) return true;
    if (oid === 'starry-dress' && key === 'roam_crawl_back-a') return roamCrawlBackAProp.isLoaded();
    if (oid === 'starry-dress' && key === 'roam_crawl_back-b') return roamCrawlBackBProp.isLoaded();
    if (oid === 'starry-dress' && key === 'roam_turn_hold') return roamTurnHoldProp.isLoaded();
    if (oid === 'starry-dress' && ['roam_walk-a', 'roam_walk-b', 'roam_pickup', 'roam_inspect'].includes(key)) {
      return hasFullRoamSprites();
    }
    return false;
  };
  const isBakedWalkKey = (key) => typeof key === 'string' && /^roam_walk-[0-7]$/.test(key);
  const resolveWalkFrame = (outfitId, walkPhase) => {
    const oid = outfitId === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const entry = getOutfitEntry(oid);
    const hasEight = Boolean(entry?.roamFrames && entry.roamFrames['roam_walk-0'] && entry.roamFrames['roam_walk-4']);
    if (hasEight) {
      // Preload all 8 stride frames once so walking never stalls or flashes
      for (let i = 0; i < 8; i++) getActionFrameImg(oid, `roam_walk-${i}`);
      const cyc = ((walkPhase * 0.78) / (Math.PI * 2)) * 8;
      const idx = ((Math.floor(cyc) % 8) + 8) % 8;
      const key = `roam_walk-${idx}`;
      const rec = getActionFrameImg(oid, key);
      if (rec) return { key, rec };
    }
    const useB = (Math.floor(walkPhase / Math.PI) % 2) === 1;
    const wantKey = useB ? 'roam_walk-b' : 'roam_walk-a';
    const altKey = useB ? 'roam_walk-a' : 'roam_walk-b';
    const rec = getActionFrameImg(oid, wantKey) || getActionFrameImg(oid, altKey);
    return { key: wantKey, rec };
  };
  function refreshOutfitManifest() {
    if ((!MEDIA_BASE && !API_BASE) || typeof fetch !== 'function') return;
    fetch(resolveMediaUrl('outfitManifest.json'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (data && Array.isArray(data.outfits)) outfitManifest = data; })
      .catch((err) => logSwallowed('outfitManifest', err));
  }
  refreshOutfitManifest();

  function isHybridV6Manifest(m) {
    if (!m || typeof m !== 'object') return false;
    if (m.rigModel === 'hybrid-master-v6') return true;
    if (typeof m.rigRevision === 'string' && m.rigRevision.startsWith('hybrid-master-v6')) return true;
    return Boolean(m.layers?.head_base && !m.layers?.sclera_L && !m.layers?.eye_lids_mask);
  }
  const VALID_SKINS = new Set(['grown-adult']);
  function normalizeSkinId(_skinId) {
    return 'grown-adult';
  }
  function resolveEffectiveSkinId(_skinPref, _milestoneId) {
    return 'grown-adult';
  }
  function selectActiveV6Expr(layers, opts = {}) {
    if (!layers) return [];
    const blinkAmt = clamp(Number(opts.blinkMix) || 0, 0, 1);
    const happyMix = clamp(Number(opts.happyMix) || 0, 0, 1);
    const cozyMix = clamp(Number(opts.cozyMix) || 0, 0, 1);
    const typingMix = clamp(Number(opts.typingMix) || 0, 0, 1);
    const ia = String(opts.idleAction || 'none');
    const scMode = String(opts.sceneMode || 'casual');
    let base = null;
    if (layers.expr_happy_purr && happyMix > 0.15) {
      base = ['expr_happy_purr', happyMix];
    } else if (layers.expr_sleepy && (ia === 'desk_doze' || scMode === 'night' || cozyMix > 0.45)) {
      base = ['expr_sleepy', ia === 'desk_doze' ? 1 : Math.max(cozyMix, 0.85)];
    } else if (layers.expr_comfort && (scMode === 'comfort' || ia === 'sip_milk_tea' || ia === 'warm_paws')) {
      base = ['expr_comfort', 0.92];
    } else if (layers.expr_curious && (ia === 'ear_radar' || ia === 'look_around' || ia === 'count_stars' || opts.chaseActive)) {
      base = ['expr_curious', 0.92];
    } else if (layers.expr_focus && (typingMix > 0.35 || scMode === 'academic')) {
      base = ['expr_focus', Math.max(typingMix, scMode === 'academic' ? 0.85 : 0)];
    }
    const out = [];
    if (layers.expr_blink && blinkAmt > 0.05) {
      if (base && blinkAmt < 0.95) out.push([base[0], base[1] * (1 - blinkAmt)]);
      out.push(['expr_blink', blinkAmt]);
    } else if (base) {
      out.push(base);
    }
    return out;
  }

  function syncActiveSkinGeometry(manifest) {
    const m = manifest || MANIFEST;
    const g = m.geometry || {};
    activeManifest = m;
    activeLayers = m.layers || {};
    activeGeom = g;
    DESK_KB_QUAD = g.deskKbQuad || [[318.0, 780.0], [654.0, 780.0], [667.0, 864.0], [305.0, 864.0]];
    if (Array.isArray(g.deskKeys104) && g.deskKeys104.length >= 40) {
      DESK_KEYS = normalizeDeskKeysList(g.deskKeys104);
      DESK_KEY_BY_CODE = new Map(DESK_KEYS.map((k) => [k.code, k]));
    }
    if (typeof lastKbOverlaySig !== 'undefined') lastKbOverlaySig = '';
    EYE_L = g.eyeLeftCenter || [423, 388];
    EYE_R = g.eyeRightCenter || [570.5, 391];
    EYE_RAD_L = g.eyeRadiiL || [32, 29];
    EYE_RAD_R = g.eyeRadiiR || [34, 29.5];
    HIP_ANCHOR = g.hipAnchor || [515, 705];
    NECK_ANCHOR = g.neckAnchor || [502, 488];
    EMPTY_CHAIR = g.emptyChair || {};
    CAMERAS = {
      full: { scale: 1.0, centerX: 506, centerY: 512 },
      half: { scale: 1.38, centerX: 462, centerY: 432 },
      micro: { scale: 2.08, centerX: 502, centerY: 318 },
      ...(m.cameras || {}),
    };
    if (isHybridV6Manifest(m)) {
      CAMERAS.full = { scale: 1.07, centerX: 506, centerY: 534 };
    }
    PIVOTS = m.pivots || {};
    IRIS_MAX = m.irisTravel || { maxX: 4.4, maxY: 3.0 };
    ANCHORS = m.sparkleAnchors || {};
    ANCHOR_HEAD = ANCHORS.head || [504, 152];
    ANCHOR_LH = ANCHORS.leftHand || [275, 588];
    ANCHOR_RH = ANCHORS.rightHand || [348, 636];
    ANCHOR_TAIL = ANCHORS.tail || [885, 575];
    ORBIT_STARS = ANCHORS.orbitStars || [];
    HEAD_REGION = m.headRegion || [0.28, 0.04, 0.68, 0.49];
    BELLY_REGION = m.bellyRegion || [0.37, 0.45, 0.63, 0.74];
    TAIL_REGION = m.tailRegion || [0.74, 0.43, 0.98, 0.75];
    PEEK_CENTER_X = g.peekCenterX ?? 512;
    PEEK_ORIGIN_Y = g.peekOriginY ?? 42;
    PEEK_SPAN = g.peekSpan ?? 345;
    ARM_KINEMATICS = m.armKinematics || ARM_KINEMATICS;
    TAIL_SPINE = m.tailSpine || TAIL_SPINE;
    EYE_APERTURE = m.eyeAperture || EYE_APERTURE;
  }

  function inferClientTodoCategory(item, title) {
    const rawCat = String(item?.category || '').trim().toLowerCase();
    if (rawCat === 'fix' || rawCat === 'edit' || rawCat === 'step' || rawCat === 'blocked') return rawCat;
    const src = String(item?.source || '').trim().toLowerCase();
    if (src === 'failed-command') return 'fix';
    if (src === 'pending-step' || src === 'incomplete-goal') {
      return /(?:失败|报错|failed|error)/i.test(title) ? 'fix' : 'step';
    }
    if (src === 'deferred-todo') return 'blocked';
    if (/(?:\bEPERM\b|\bEACCES\b|\bENOENT\b|error|failed|fixme|修复|报错|异常|失败)/i.test(title)) return 'fix';
    if (/(?:阻塞|卡点|blocked|等待|缺少|权限)/i.test(title)) return 'blocked';
    return 'edit';
  }

  function normalizeIncompleteTasks(rawItems) {
    if (!Array.isArray(rawItems)) return [];
    const prioMap = { fix: 1, edit: 2, step: 3, blocked: 4 };
    const seen = new Set();
    const out = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const rawTitle = String(item.title || item.text || '').trim();
      const text = String(item.text || rawTitle).trim();
      const id = String(item.id || item.fingerprint || text).trim();
      if (!id || !rawTitle) continue;
      const dedupKey = String(item.fingerprint || id);
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const title = rawTitle.length > 48 ? `${rawTitle.slice(0, 47)}…` : rawTitle;
      let detail = String(item.detail || '').trim();
      if (!detail && text.length > title.length) detail = text;
      if (detail === title) detail = '';
      const category = inferClientTodoCategory(item, `${title} ${detail}`);
      const priority = Number.isFinite(Number(item.priority))
        ? Math.max(1, Math.min(4, Math.round(Number(item.priority))))
        : (prioMap[category] || 3);
      out.push({
        id,
        text,
        title,
        detail,
        category,
        priority,
        target: String(item.target || '').trim(),
        prompt: String(item.prompt || '').trim(),
        source: String(item.source || 'turn'),
        createdAtMs: Number(item.createdAtMs) || Date.now(),
        conversationId: item.conversationId ? String(item.conversationId) : '',
        fingerprint: item.fingerprint ? String(item.fingerprint) : id,
      });
      if (out.length >= 12) break;
    }
    out.sort((a, b) => (a.priority - b.priority) || ((b.createdAtMs || 0) - (a.createdAtMs || 0)));
    return out;
  }

  const rawMilestoneOverride = INITIAL_STATE.milestoneOverride;
  const migratedMilestoneOverride = null;
  const rawInitialSkin = INITIAL_STATE.skin;
  const migratedInitialSkin = 'grown-adult';
  const needsSkinMigration = rawInitialSkin !== migratedInitialSkin || rawMilestoneOverride != null;
  let activeEffectiveSkinId = '';
  const initialLifetimeTokens = Math.max(0, Number(INITIAL_STATE.lifetimeTokens) || 0);
  const initialFishTier = Number.isFinite(Number(INITIAL_STATE.lastFishMilestoneTier))
    ? Math.max(0, Math.floor(Number(INITIAL_STATE.lastFishMilestoneTier)))
    : Math.floor(initialLifetimeTokens / 10_000_000);

  const DISMISSED_TODO_STORAGE_KEY = 'gcp_dismissed_todo_fps_v1';
  function normalizeDismissedList(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seen = new Set();
    const out = [];
    for (const v of rawList) {
      const s = String(v || '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
      if (out.length >= 48) break;
    }
    return out;
  }
  function loadInitialDismissedTodoFingerprints() {
    if (Array.isArray(INITIAL_STATE.dismissedTodoFingerprints)) {
      return normalizeDismissedList(INITIAL_STATE.dismissedTodoFingerprints);
    }
    try {
      const raw = root.localStorage?.getItem(DISMISSED_TODO_STORAGE_KEY);
      if (raw) return normalizeDismissedList(JSON.parse(raw));
    } catch (err) { logSwallowed('loadDismissed', err); }
    return [];
  }
  function getTodoDismissKey(item) {
    return String(item?.fingerprint || item?.id || '').trim();
  }
  function hasUnseenTodoItems(items, dismissedList) {
    const dismissedSet = new Set(Array.isArray(dismissedList) ? dismissedList : []);
    return (Array.isArray(items) ? items : []).some((it) => {
      const k = getTodoDismissKey(it);
      return Boolean(k && !dismissedSet.has(k));
    });
  }

  const initialIncompleteTasks = normalizeIncompleteTasks(INITIAL_STATE.incompleteTasks);
  const initialDismissedTodoFps = loadInitialDismissedTodoFingerprints();

  const rawScale = Number(INITIAL_STATE.scale);
  const needsScaleMigration = INITIAL_STATE.scale09Migrated !== true;
  const initialScale = needsScaleMigration
    ? DEFAULT_SCALE
    : Number.isFinite(rawScale)
      ? clamp(rawScale, MIN_SCALE, MAX_SCALE)
      : DEFAULT_SCALE;

  state = {
    x: needsScaleMigration ? null : (typeof INITIAL_STATE.x === 'number' ? INITIAL_STATE.x : null),
    y: needsScaleMigration ? null : (typeof INITIAL_STATE.y === 'number' ? INITIAL_STATE.y : null),
    scale: initialScale,
    scaleCompactMigrated: true,
    scaleHalfMigrated: true,
    scale125Migrated: true,
    scale09Migrated: true,
    scale110Migrated: true,
    skin: migratedInitialSkin,
    outfit: INITIAL_STATE.outfit === 'starry-jk' ? 'starry-jk' : 'starry-dress',
    autoIdleRoam: INITIAL_STATE.autoIdleRoam !== false,
    framing: ['full', 'half', 'micro', 'capsule'].includes(INITIAL_STATE.framing) ? INITIAL_STATE.framing : 'full',
    keyHudMode: ['desk', 'compact', 'full', 'bubble', 'hidden'].includes(INITIAL_STATE.keyHudMode) ? INITIAL_STATE.keyHudMode : 'desk',
    speedUnit: ['wpm', 'cpm'].includes(INITIAL_STATE.speedUnit)
      ? INITIAL_STATE.speedUnit
      : (SHARED_RULES.defaultSpeedUnit === 'cpm' ? 'cpm' : 'wpm'),
    locked: Boolean(INITIAL_STATE.locked),
    focusMode: Boolean(INITIAL_STATE.focusMode),
    companionRankSeen: Math.max(1, Math.round(Number(INITIAL_STATE.companionRankSeen) || 1)),
    autoSqueeze: INITIAL_STATE.autoSqueeze !== false,
    autoComposerRoam: INITIAL_STATE.autoComposerRoam !== false,
    squeezed: Boolean(INITIAL_STATE.squeezed),
    manualSqueeze: Boolean(INITIAL_STATE.squeezed),
    expressionOverride: ['auto', 'happy', 'blink', 'cozy'].includes(INITIAL_STATE.expressionOverride) ? INITIAL_STATE.expressionOverride : 'auto',
    sceneOverride: ['auto', 'casual', 'academic', 'turbo', 'night', 'comfort'].includes(INITIAL_STATE.sceneOverride) ? INITIAL_STATE.sceneOverride : 'auto',
    milestoneOverride: migratedMilestoneOverride,
    lifetimeTokens: initialLifetimeTokens,
    lastFishMilestoneTier: initialFishTier,
    showKeyBubbles: INITIAL_STATE.showKeyBubbles !== false,
    showKeyHeatmap: INITIAL_STATE.showKeyHeatmap !== false,
    mouseTracking: INITIAL_STATE.mouseTracking !== false,
    sfxEnabled: Boolean(INITIAL_STATE.sfxEnabled),
    sfxVolume: Number.isFinite(Number(INITIAL_STATE.sfxVolume)) ? clamp(Number(INITIAL_STATE.sfxVolume), 0, 1) : 0.65,
    sfxChannels: {
      typing: INITIAL_STATE.sfxChannels?.typing !== false,
      purr: INITIAL_STATE.sfxChannels?.purr !== false,
      chime: INITIAL_STATE.sfxChannels?.chime !== false,
    },
    reducedMotion: Boolean(INITIAL_STATE.reducedMotion),
    onboardingDismissed: Boolean(INITIAL_STATE.onboardingDismissed),
    language: ['auto', 'zh', 'en'].includes(INITIAL_STATE.language) ? INITIAL_STATE.language : 'auto',
    catgirlWelcome: INITIAL_STATE.catgirlWelcome !== false,
    incompleteTasks: initialIncompleteTasks,
    dismissedTodoFingerprints: initialDismissedTodoFps,
    privacyNoticeShown: Boolean(INITIAL_STATE.privacyNoticeShown),
    privacyNoticeVersion: Number(INITIAL_STATE.privacyNoticeVersion || 0),
  };

  let latestAgentState = INITIAL_AGENT_STATE;
  let latestQuotaSnapshot = INITIAL_QUOTA;
  let latestLastRunUsage = INITIAL_LAST_RUN_USAGE;
  let usagePopoverEl = null;
  let _part_prism = null;
  const dialogFocusReturnMap = new WeakMap();
  function getDeepActiveElement() {
    let ae = document.activeElement;
    while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement;
    return ae || null;
  }
  function getDialogFocusables(dialogEl) {
    if (!dialogEl) return [];
    return Array.from(dialogEl.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null || el.getClientRects?.().length > 0);
  }
  function syncDialogFocus(dialogEl, isOpen) {
    if (!dialogEl) return;
    if (isOpen) {
      if (!dialogFocusReturnMap.has(dialogEl)) {
        dialogFocusReturnMap.set(dialogEl, getDeepActiveElement());
      }
      if (!dialogEl.dataset.gcpTrapBound) {
        dialogEl.dataset.gcpTrapBound = '1';
        if (dialogEl.tabIndex < 0) dialogEl.tabIndex = -1;
        dialogEl.addEventListener('keydown', (e) => {
          if (e.key !== 'Tab') return;
          const focusables = getDialogFocusables(dialogEl);
          if (!focusables.length) return;
          const cur = getDeepActiveElement();
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && (cur === first || !dialogEl.contains(cur))) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && cur === last) {
            e.preventDefault();
            first.focus();
          }
        });
      }
      const focusables = getDialogFocusables(dialogEl);
      const tgt = focusables[0] || dialogEl;
      if (tgt && typeof tgt.focus === 'function') {
        try { tgt.focus(); } catch (_err) {}
      }
    } else {
      const ret = dialogFocusReturnMap.get(dialogEl);
      dialogFocusReturnMap.delete(dialogEl);
      if (ret && ret.isConnected && typeof ret.focus === 'function') {
        try { ret.focus(); } catch (_err) {}
      }
    }
  }

  const overlayUiCtx = {
    get root() { return root; },
    get ANCHOR_HEAD() { return ANCHOR_HEAD; },
    get API_BASE() { return API_BASE; },
    get API_TOKEN() { return API_TOKEN; },
    get BOOT_I18N() { return BOOT_I18N; },
    get DEFAULT_SCALE() { return DEFAULT_SCALE; },
    get DISMISSED_TODO_STORAGE_KEY() { return DISMISSED_TODO_STORAGE_KEY; },
    get IDLE_MICRO_ACTIONS() { return IDLE_MICRO_ACTIONS; },
    get MAX_SCALE() { return MAX_SCALE; },
    get MENU_SPEC() { return MENU_SPEC; },
    get MIN_SCALE() { return MIN_SCALE; },
    get SCALE_PRESETS() { return SCALE_PRESETS; },
    get SHARED_RULES() { return SHARED_RULES; },
    get agentBadgeEl() { return agentBadgeEl; },
    get aiBackdropEl() { return aiBackdropEl; },
    get aiConfirmEl() { return aiConfirmEl; },
    announceTaskComplete: (...args) => announceTaskComplete(...args),
    apiFetch: (...args) => apiFetch(...args),
    hasApiBridge: () => hasApiBridge(),
    syncDialogFocus: (...args) => syncDialogFocus(...args),
    get apiHeaders() { return _part_todo.apiHeaders; },
    applyLocaleToStaticDom: (...args) => applyLocaleToStaticDom(...args),
    get clamp() { return clamp; },
    get clearOwnerStyleTraces() { return _part_ownerQuota.clearOwnerStyleTraces; },
    detectAntigravityLocale: (...args) => detectAntigravityLocale(...args),
    get escHtml() { return escHtml; },
    get expandedTodoIds() { return expandedTodoIds; },
    findAntigravityComposer: (...args) => findAntigravityComposer(...args),
    get getLocale() { return getLocale; },
    get getOwnerStyleStatusText() { return _part_ownerQuota.getOwnerStyleStatusText; },
    getTodoDismissKey: (...args) => getTodoDismissKey(...args),
    hasUnseenTodoItems: (...args) => hasUnseenTodoItems(...args),
    get hostEl() { return hostEl; },
    installWelcomeGreetingObserver: (...args) => installWelcomeGreetingObserver(...args),
    get isCompactPerchActive() { return () => false; },
    get isOwnerStyleEnabled() { return _part_ownerQuota.isOwnerStyleEnabled; },
    get lastComposerFillAt() { return lastComposerFillAt; },
    set lastComposerFillAt(v) { lastComposerFillAt = v; },
    get lastComposerFillSig() { return lastComposerFillSig; },
    set lastComposerFillSig(v) { lastComposerFillSig = v; },
    get lastTaskEvent() { return lastTaskEvent; },
    get latestAgentState() { return latestAgentState; },
    get latestQuotaSnapshot() { return latestQuotaSnapshot; },
    get latestLastRunUsage() { return latestLastRunUsage; },
    get usagePopoverEl() { return usagePopoverEl; },
    set usagePopoverEl(v) { usagePopoverEl = v; },
    get prismMenu() { return _part_prism; },
    get hideUsagePopover() { return _part_ownerQuota?.hideUsagePopover; },
    get locallyResolvedTodoIds() { return locallyResolvedTodoIds; },
    logSwallowed: (...args) => logSwallowed(...args),
    get menuEl() { return menuEl; },
    normalizeDismissedList: (...args) => normalizeDismissedList(...args),
    normalizeIncompleteTasks: (...args) => normalizeIncompleteTasks(...args),
    get openAiDistillConfirmModal() { return _part_ownerQuota.openAiDistillConfirmModal; },
    get openOwnerStyleMd() { return _part_ownerQuota.openOwnerStyleMd; },
    get ownerMemCardEl() { return ownerMemCardEl; },
    get ownerNoticeEl() { return ownerNoticeEl; },
    pickAgeQuote: (...args) => pickAgeQuote(...args),
    positionFloatingOverlays: (...args) => positionFloatingOverlays(...args),
    get postToHost() { return postToHost; },
    get privacyModalEl() { return privacyModalEl; },
    get quotaWrapEl() { return quotaWrapEl; },
    readComposerText: (...args) => readComposerText(...args),
    renderFrame: (...args) => renderFrame(...args),
    get renderTodoBubble() { return _part_todo.renderTodoBubble; },
    get requestEnableOwnerStyle() { return _part_ownerQuota.requestEnableOwnerStyle; },
    resetPosAndScale: (...args) => resetPosAndScale(...args),
    resizeCanvas: (...args) => resizeCanvas(...args),
    saveState: (...args) => saveState(...args),
    getSpeedUnit: () => getSpeedUnit(),
    cpmToWpm: (v) => cpmToWpm(v),
    toggleSpeedUnit: () => toggleSpeedUnit(),
    scalePresetFromValue: (...args) => scalePresetFromValue(...args),
    scanAndApplyWelcomeGreetings: (...args) => scanAndApplyWelcomeGreetings(...args),
    setCameraPreset: (...args) => setCameraPreset(...args),
    setSqueezed: (...args) => setSqueezed(...args),
    setWhisper: (...args) => setWhisper(...args),
    get showPrivacyNotice() { return _part_ownerQuota.showPrivacyNotice; },
    get showOnboardingGuide() { return _part_ownerQuota.showOnboardingGuide; },
    clearWhisper: () => {
      if (!sim) return;
      sim.whisperText = '';
      sim.whisperUntil = -10;
      domCache.whisper = '';
      whisperEl.classList.remove('is-on');
    },
    get sim() { return sim; },
    spawnSparkles: (...args) => spawnSparkles(...args),
    get stageWrap() { return stageWrap; },
    get topRailEl() { return topRailEl; },
    startEntrance: (...args) => startEntrance(...args),
    startGoodnightRitual: (...args) => startGoodnightRitual(...args),
    get state() { return state; },
    get statsOpen() { return statsOpen; },
    get submenuEl() { return submenuEl; },
    get subsubmenuEl() { return subsubmenuEl; },
    t: (...args) => t(...args),
    get todoBubbleEl() { return todoBubbleEl; },
    get todoBubbleOpen() { return todoBubbleOpen; },
    set todoBubbleOpen(v) { todoBubbleOpen = v; },
    get roadmapPanelEl() { return roadmapPanelEl; },
    get roadmapOpen() { return roadmapOpen; },
    set roadmapOpen(v) { roadmapOpen = v; },
    get insertPromptIntoComposer() { return _part_todo.insertPromptIntoComposer; },
    get toggleRoadmapPanel() { return _part_roadmap?.toggleRoadmapPanel; },
    get getRoadmapMenuCount() { return _part_roadmap?.getMenuCountSuffix; },
    get todoFeedback() { return todoFeedback; },
    set todoFeedback(v) { todoFeedback = v; },
    get todoFeedbackTimer() { return todoFeedbackTimer; },
    set todoFeedbackTimer(v) { todoFeedbackTimer = v; },
    get todoLeadKey() { return todoLeadKey; },
    set todoLeadKey(v) { todoLeadKey = v; },
    get todoLeadQuote() { return todoLeadQuote; },
    set todoLeadQuote(v) { todoLeadQuote = v; },
    get todoMutationSeq() { return todoMutationSeq; },
    set todoMutationSeq(v) { todoMutationSeq = v; },
    get toggleOwnerMemCard() { return _part_ownerQuota.toggleOwnerMemCard; },
    toggleStatsPopover: (...args) => toggleStatsPopover(...args),
    triggerBellyPet: (...args) => triggerBellyPet(...args),
    triggerBugSwat: (...args) => triggerBugSwat(...args),
    triggerComposerRoam: (...args) => triggerComposerRoam(...args),
    triggerCursorDizzy: (...args) => triggerCursorDizzy(...args),
    triggerCursorPounce: (...args) => triggerCursorPounce(...args),
    triggerCuteFistPose: (...args) => triggerCuteFistPose(...args),
    triggerHeadpat: (...args) => triggerHeadpat(...args),
    triggerIdleAction: (...args) => triggerIdleAction(...args),
    triggerStarlightFishFeast: (...args) => triggerStarlightFishFeast(...args),
    triggerTailPet: (...args) => triggerTailPet(...args),
    get updateOwnerStyleConfig() { return _part_ownerQuota.updateOwnerStyleConfig; },
    getOutfitManifest: () => outfitManifest,
    resolveMediaUrl: (rel) => resolveMediaUrl(rel),
    setOutfit: (oid) => setOutfit(oid),
    triggerDeskIdleRoam: (aid) => triggerDeskIdleRoam(aid),
    get shadowRoot() { return shadow; },
    isOwnerMachine: () => isOwnerMachine === true,
    toggleDebugInspector: () => (isOwnerMachine === true && _part_debug ? _part_debug.toggle() : false),
    getDebugActionCatalog: () => (isOwnerMachine === true ? buildDebugActionCatalog() : []),
    playDebugAction: (id) => (isOwnerMachine === true ? playDebugAction(id) : false),
    playDebugTransition: (fromId, toId, dwellMs) => (isOwnerMachine === true ? playDebugTransition(fromId, toId, dwellMs) : false),
    setDebugTimeScale: (sp) => (isOwnerMachine === true ? setDebugTimeScale(sp) : 1),
    resetDebugPreview: () => resetDebugPreview(),
    getDebugTelemetry: () => getDebugTelemetry(),
  };
  _part_ownerQuota = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createOwnerQuotaUi)(overlayUiCtx);
  const { applyOwnerStyleMirror, applyOwnerStylePayload, closeAiDistillConfirmModal, fetchOwnerStyle, hideOwnerNotice, hideUsagePopover, isOwnerStyleEnabled, isSmallScaleSimplified, openAiDistillConfirmModal, openOwnerStyleMd, renderAgentBadge, renderOwnerMemCard, renderQuotaRing, requestEnableOwnerStyle, showOwnerNotice, showOnboardingGuide, showPrivacyNotice, toggleOwnerMemCard } = _part_ownerQuota;
  _part_prism = (globalThis.__GeminiCatOverlayParts && typeof globalThis.__GeminiCatOverlayParts.createPrismMenu === 'function')
    ? globalThis.__GeminiCatOverlayParts.createPrismMenu(overlayUiCtx)
    : null;

  let todoBubbleOpen = hasUnseenTodoItems(state.incompleteTasks, state.dismissedTodoFingerprints);
  let roadmapOpen = false;
  let _part_roadmap = null;
  let todoLeadQuote = '';
  let todoLeadKey = '';
  const expandedTodoIds = new Set();
  let todoFeedback = { id: '', label: '', until: 0 };
  let todoFeedbackTimer = null;
  let lastComposerFillAt = 0;
  let lastComposerFillSig = '';

  function applySkin(skinId, opts = {}) {
    const normId = normalizeSkinId(skinId);
    const mId = (opts.milestoneId != null ? Number(opts.milestoneId) : null)
      ?? sim?.milestone?.id
      ?? resolveMilestone(state.lifetimeTokens, state.milestoneOverride).id;
    const effId = resolveEffectiveSkinId(normId, mId);
    const skinEntry = SKINS[effId] || SKINS['grown-adult'] || Object.values(SKINS)[0] || null;
    const nextManifest = (skinEntry && skinEntry.manifest) || MANIFEST;
    const nextSrc = (skinEntry && skinEntry.atlasDataUrl) || ATLAS_SRC;
    activeEffectiveSkinId = effId;
    syncActiveSkinGeometry(nextManifest);
    state.skin = normId;
    if (sim) {
      const camKey = (sim.cameraPreset === 'half' || sim.cameraPreset === 'micro') ? sim.cameraPreset : 'full';
      sim.targetCam = { ...(CAMERAS[camKey] || CAMERAS.full) };
    }
    if (nextSrc && nextSrc !== currentAtlasSrc) {
      atlasLoaded = false;
      setGlCanvasDisplay('none');
      reachCanvas.style.display = 'none';
      currentAtlasSrc = nextSrc;
      atlasImg.src = nextSrc;
    } else if (glRig && atlasImg.complete && atlasImg.naturalWidth > 0) {
      glRig.setAtlas(atlasImg, nextManifest);
    }
    if (opts.persist !== false && typeof saveState === 'function') {
      saveState({ skin: normId });
    }
    if (opts.announce && typeof setWhisper === 'function') {
      setWhisper(t('skinAdultWhisper'), 2.8, 'happy');
    }
  }

  function syncAutoSkinForMilestone() {}

  let outfitSwapGen = 0;
  function parseRigManifestSafe(rawText) {
    const txt = String(rawText || '');
    const eqIdx = txt.indexOf('=');
    const firstBrace = eqIdx >= 0 ? txt.indexOf('{', eqIdx) : txt.indexOf('{');
    if (firstBrace < 0) return null;
    let depth = 0, inStr = false, escaped = false, lastBrace = -1;
    for (let i = firstBrace; i < txt.length; i++) {
      const ch = txt[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) { lastBrace = i; break; }
      }
    }
    if (lastBrace <= firstBrace) return null;
    const parsed = JSON.parse(txt.slice(firstBrace, lastBrace + 1));
    if (!parsed || typeof parsed !== 'object' || !parsed.layers || typeof parsed.layers !== 'object') return null;
    return parsed;
  }
  function preloadImage(src) {
    return new Promise((resolve) => {
      if (!src) { resolve({ ok: false, img: null }); return; }
      const probe = new Image();
      probe.crossOrigin = 'anonymous';
      let done = false;
      const finish = (ok) => { if (done) return; done = true; clearTimeout(tm); probe.onload = null; probe.onerror = null; resolve({ ok, img: ok ? probe : null }); };
      const tm = setTimeout(() => finish(false), 8000);
      probe.onload = () => finish(probe.naturalWidth > 0 && probe.naturalHeight > 0);
      probe.onerror = () => finish(false);
      probe.src = src;
    });
  }

  async function setOutfit(outfitId, opts = {}) {
    const oid = outfitId === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const gen = ++outfitSwapGen;
    if (typeof closeContextMenu === 'function' && menuEl && menuEl.classList.contains('is-open')) closeContextMenu();
    if (sim && sim.roamPhase !== 'none') retreatComposerRoam(true);
    let jkSwapped = false;
    let commitSwap = null;
    if (oid === 'starry-jk') {
      const entry = getOutfitEntry('starry-jk');
      const hasJkAtlas = Boolean(entry && entry.atlasBuilt !== false && entry.atlasUrl);
      if (hasJkAtlas) {
        try {
          let cached = outfitAtlasCache.get('starry-jk');
          if (!cached) {
            const jkSrc = resolveMediaUrl(entry.atlasUrl || 'gemini-cat-atlas-jk.webp');
            if (root.GeminiCatRigManifestJk && typeof root.GeminiCatRigManifestJk === 'object' && root.GeminiCatRigManifestJk.layers) {
              cached = { manifest: root.GeminiCatRigManifestJk, atlasSrc: jkSrc };
              outfitAtlasCache.set('starry-jk', cached);
            } else if ((MEDIA_BASE || API_BASE) && typeof fetch === 'function') {
              let jkManifest = null;
              const jsonUrl = resolveMediaUrl(entry.manifestJsonUrl || 'catRigManifestJk.json');
              try {
                const jRes = await fetch(jsonUrl);
                if (jRes.ok) {
                  const parsed = await jRes.json();
                  if (parsed && typeof parsed === 'object' && parsed.layers && typeof parsed.layers === 'object') {
                    jkManifest = parsed;
                  }
                }
              } catch (jsonErr) {
                logSwallowed('loadJkManifestJson', jsonErr);
              }
              if (!jkManifest) {
                const res = await fetch(resolveMediaUrl(entry.manifestUrl || 'catRigManifestJk.js'));
                if (res.ok) jkManifest = parseRigManifestSafe(await res.text());
              }
              if (jkManifest) {
                cached = { manifest: jkManifest, atlasSrc: jkSrc };
                outfitAtlasCache.set('starry-jk', cached);
              }
            }
          }
          if (gen !== outfitSwapGen) return;
          if (cached && cached.manifest && cached.atlasSrc) {
            const pre = (cached.atlasSrc === currentAtlasSrc && atlasLoaded) ? { ok: true, img: atlasImg } : await preloadImage(cached.atlasSrc);
            if (gen !== outfitSwapGen) return;
            if (pre.ok) {
              jkSwapped = true;
              commitSwap = () => {
                syncActiveSkinGeometry(cached.manifest);
                if (currentAtlasSrc !== cached.atlasSrc) {
                  currentAtlasSrc = cached.atlasSrc;
                  // P6: share single decoded Image instance between glRig & 2D fallback/peek.
                  swapAtlasImage(pre.img, cached.manifest);
                }
              };
            }
          }
        } catch (err) {
          logSwallowed('loadJkAtlas', err);
        }
      }
    } else {
      const baseEntry = SKINS['grown-adult'] || null;
      const baseManifest = (baseEntry && baseEntry.manifest) || MANIFEST;
      const baseSrc = (baseEntry && baseEntry.atlasDataUrl) || ATLAS_SRC;
      const pre = (baseSrc === currentAtlasSrc && atlasLoaded) ? { ok: true, img: atlasImg } : await preloadImage(baseSrc);
      if (gen !== outfitSwapGen) return;
      if (pre.ok) {
        commitSwap = () => {
          syncActiveSkinGeometry(baseManifest);
          if (baseSrc && currentAtlasSrc !== baseSrc) {
            currentAtlasSrc = baseSrc;
            swapAtlasImage(pre.img, baseManifest);
          }
        };
      }
    }
    if (gen !== outfitSwapGen) return;
    const finishFeedback = () => {
      if (typeof triggerEventPose === 'function') triggerEventPose('outfit_switch', 2.4);
      if (opts.announce !== false && typeof setWhisper === 'function') {
        const jkEntry = oid === 'starry-jk' ? getOutfitEntry('starry-jk') : null;
        const jkFull = Boolean(jkEntry && jkEntry.hasFullExpressions === true);
        const wKey = oid === 'starry-jk' ? (jkSwapped && jkFull ? 'outfitJkWhisper' : 'outfitJkPendingWhisper') : 'outfitDressWhisper';
        setWhisper(t(wKey), 2.8, 'happy', { force: true });
      }
      if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    };
    const useQuickSwap = !opts.instant && sim && sim.catVisible && !state.squeezed && !prefersReducedMotion;
    if (useQuickSwap) {
      // Q1: Clean ~200ms subtle squat + blink quick-swap (ZERO light/white/yellow/pink curtain flash!)
      const cfg = getTransClass('outfit_switch', { anticipationMs: 85, overshootMs: 115, totalMs: 200 });
      sim.outfitTrans = {
        phase: 'anticipation',
        targetOutfit: oid,
        elapsed: 0,
        antSec: (Number(cfg.anticipationMs) || 85) / 1000,
        overSec: (Number(cfg.overshootMs) || 115) / 1000,
        swapped: false,
        blinkReq: true,
        sqX: 1,
        sqY: 1,
        pendingSwap: () => {
          state.outfit = oid;
          if (opts.persist !== false && typeof saveState === 'function') saveState({ outfit: oid });
          if (commitSwap) commitSwap();
          finishFeedback();
        },
      };
    } else {
      state.outfit = oid;
      if (opts.persist !== false && typeof saveState === 'function') saveState({ outfit: oid });
      if (commitSwap) commitSwap();
      finishFeedback();
    }
  }

  applySkin(state.skin, { persist: false, announce: false, milestoneId: resolveMilestone(initialLifetimeTokens, migratedMilestoneOverride).id });
  if (state.outfit === 'starry-jk') { void setOutfit('starry-jk', { persist: false, announce: false, instant: true }); }

  function saveState(patch) {
    const prevLocked = state.locked;
    const prevFocus = state.focusMode;
    const prevHeat = state.showKeyHeatmap;
    Object.assign(state, patch || {});
    if (patch && typeof patch.showKeyHeatmap === 'boolean' && patch.showKeyHeatmap !== prevHeat) {
      lastKbOverlaySig = '';
    }
    if (patch && typeof patch.locked === 'boolean' && patch.locked !== prevLocked && typeof triggerEventPose === 'function') {
      triggerEventPose(patch.locked ? 'locked' : 'unlocked', 2.2);
    }
    if (patch && typeof patch.focusMode === 'boolean' && patch.focusMode !== prevFocus && typeof triggerEventPose === 'function') {
      triggerEventPose(patch.focusMode ? 'focus_on' : 'focus_off', 2.4);
    }
    if (patch && patch.expressionOverride === 'blink' && typeof triggerEventPose === 'function') {
      triggerEventPose('exp3', 3.4);
    } else if (patch && patch.expressionOverride === 'cozy' && typeof triggerEventPose === 'function') {
      triggerEventPose('exp4', 4.0);
    }
    if (patch && patch.locked === true) {
      if (sim && sim.roamPhase !== 'none') retreatComposerRoam();
      if (typeof closeContextMenu === 'function') closeContextMenu();
      if (typeof hideUsagePopover === 'function') hideUsagePopover(true);
      toggleStatsPopover(false);
      todoBubbleOpen = false;
      renderTodoBubble();
      if (typeof toggleOwnerMemCard === 'function') toggleOwnerMemCard(false);
      privacyModalEl.classList.remove('is-open');
      ownerNoticeEl.classList.remove('is-open', 'is-below-privacy');
      aiConfirmEl.classList.remove('is-open');
      aiBackdropEl.classList.remove('is-open');
      syncModalScrim();
    }
    if (patch && patch.focusMode === true && sim) {
      if (sim.roamPhase !== 'none') retreatComposerRoam(true);
      sim.idleAction = 'none';
      todoBubbleOpen = false;
      renderTodoBubble();
    }
    if (patch && patch.framing === 'capsule' && sim && sim.roamPhase !== 'none') {
      retreatComposerRoam(true);
    }
    postToHost({
      type: 'state.save',
      patch: {
        x: state.x, y: state.y, scale: state.scale, scaleCompactMigrated: state.scaleCompactMigrated, scaleHalfMigrated: state.scaleHalfMigrated, scale125Migrated: state.scale125Migrated, scale09Migrated: state.scale09Migrated, scale110Migrated: state.scale110Migrated,
        skin: state.skin, outfit: state.outfit, autoIdleRoam: state.autoIdleRoam, framing: state.framing,
        keyHudMode: state.keyHudMode, speedUnit: getSpeedUnit(), locked: state.locked, focusMode: state.focusMode,
        companionRankSeen: state.companionRankSeen, autoSqueeze: state.autoSqueeze,
        autoComposerRoam: state.autoComposerRoam,
        squeezed: state.manualSqueeze, expressionOverride: state.expressionOverride, sceneOverride: state.sceneOverride,
        milestoneOverride: state.milestoneOverride, showKeyBubbles: state.showKeyBubbles,
        showKeyHeatmap: state.showKeyHeatmap, lastFishMilestoneTier: state.lastFishMilestoneTier,
        mouseTracking: state.mouseTracking,
        sfxEnabled: Boolean(state.sfxEnabled),
        sfxVolume: clamp(Number(state.sfxVolume ?? 0.65), 0, 1),
        sfxChannels: { typing: state.sfxChannels?.typing !== false, purr: state.sfxChannels?.purr !== false, chime: state.sfxChannels?.chime !== false },
        reducedMotion: Boolean(state.reducedMotion),
        onboardingDismissed: Boolean(state.onboardingDismissed),
        language: state.language, catgirlWelcome: state.catgirlWelcome,
        dismissedTodoFingerprints: state.dismissedTodoFingerprints,
        ...(patch && Object.hasOwn(patch, 'privacyNoticeShown') ? { privacyNoticeShown: Boolean(state.privacyNoticeShown) } : {}),
        ...(patch && Object.hasOwn(patch, 'privacyNoticeVersion') ? { privacyNoticeVersion: Number(state.privacyNoticeVersion || 0) } : {}),
      },
    });
  }
  if (needsSkinMigration || needsScaleMigration) {
    saveState({ x: state.x, y: state.y, scale: state.scale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale09Migrated: true, scale110Migrated: true, milestoneOverride: null, skin: 'grown-adult' });
  }

  // Typing Statistics Store & Deduplication (English-only letters A-Z)
  const isEnglishLetter = (ch) => typeof ch === 'string' && /^[a-z]$/i.test(ch);
  function filterEnglishCharMap(map) {
    const out = {};
    let sum = 0;
    if (!map || typeof map !== 'object') return { map: out, sum };
    for (const [k, v] of Object.entries(map)) {
      if (!isEnglishLetter(k)) continue;
      const n = Math.max(0, Math.round(Number(v) || 0));
      if (n <= 0) continue;
      const lower = k.toLowerCase();
      out[lower] = (out[lower] || 0) + n;
      sum += n;
    }
    return { map: out, sum };
  }

  function normalizeTypingStats(raw) {
    const dk = localDateKey();
    const base = {
      version: 1, todayDate: dk, totalChars: 0, todayChars: 0, totalKeystrokes: 0, todayKeystrokes: 0,
      charCounts: {}, todayCharCounts: {}, keyCounts: {}, todayKeyCounts: {}, updatedAt: Date.now(),
    };
    if (!raw || typeof raw !== 'object') return base;
    const sanitizeCountMap = (rawMap) => {
      const out = {};
      if (!rawMap || typeof rawMap !== 'object') return out;
      for (const [k, v] of Object.entries(rawMap)) {
        const key = String(k || '');
        if (!key) continue;
        const n = Math.max(0, Math.round(Number(v) || 0));
        if (n > 0) out[key] = n;
      }
      return out;
    };
    const cleanAll = filterEnglishCharMap(raw.charCounts);
    const cleanToday = filterEnglishCharMap(raw.todayCharCounts);
    Object.assign(base, {
      todayDate: typeof raw.todayDate === 'string' && raw.todayDate ? raw.todayDate : dk,
      totalChars: cleanAll.sum,
      todayChars: cleanToday.sum,
      totalKeystrokes: Math.max(0, Math.round(Number(raw.totalKeystrokes) || 0)),
      todayKeystrokes: Math.max(0, Math.round(Number(raw.todayKeystrokes) || 0)),
      charCounts: cleanAll.map,
      todayCharCounts: cleanToday.map,
      keyCounts: sanitizeCountMap(raw.keyCounts),
      todayKeyCounts: sanitizeCountMap(raw.todayKeyCounts),
    });
    if (base.todayDate !== dk) {
      base.todayDate = dk; base.todayChars = 0; base.todayKeystrokes = 0; base.todayCharCounts = {}; base.todayKeyCounts = {};
    }
    return base;
  }

  let typingStats = normalizeTypingStats(INITIAL_STATS);
  let statsOpen = false, statsScope = 'all', statsTab = 'chars', statsDirty = true, resetArmedUntil = 0;
  let pendingStatsDelta = { chars: {}, keys: {}, charCount: 0, keyCount: 0 };
  const lastLocalKeyAt = new Map();
  const lastRemoteKeyAt = new Map();
  const localKeyDownAt = new Map();
  let entranceRestoreFraming = state.framing && state.framing !== 'capsule' ? state.framing : 'full';
  let cachedPillH = 48;
  let lastCanvasLayoutKey = '';
  let lastHostPosKey = '';
  let statusBootTimer = null;
  let todoMutationSeq = 0;
  const locallyResolvedTodoIds = new Map();

  function rollStatsDay() {
    const dk = localDateKey();
    if (typingStats.todayDate !== dk) {
      typingStats.todayDate = dk; typingStats.todayChars = 0; typingStats.todayKeystrokes = 0;
      typingStats.todayCharCounts = {}; typingStats.todayKeyCounts = {}; statsDirty = true;
    }
  }
  function recordTypedChar(ch) {
    if (!isEnglishLetter(ch)) return;
    rollStatsDay();
    const norm = ch.toLowerCase();
    typingStats.totalChars += 1; typingStats.todayChars += 1;
    typingStats.charCounts[norm] = (typingStats.charCounts[norm] || 0) + 1;
    typingStats.todayCharCounts[norm] = (typingStats.todayCharCounts[norm] || 0) + 1;
    pendingStatsDelta.charCount += 1;
    pendingStatsDelta.chars[norm] = (pendingStatsDelta.chars[norm] || 0) + 1;
    statsDirty = true;
  }
  function recordTypedKey(code) {
    if (!code) return;
    rollStatsDay();
    typingStats.totalKeystrokes += 1; typingStats.todayKeystrokes += 1;
    typingStats.keyCounts[code] = (typingStats.keyCounts[code] || 0) + 1;
    typingStats.todayKeyCounts[code] = (typingStats.todayKeyCounts[code] || 0) + 1;
    pendingStatsDelta.keyCount += 1;
    pendingStatsDelta.keys[code] = (pendingStatsDelta.keys[code] || 0) + 1;
    statsDirty = true;
  }
  function flushStatsDelta() {
    if (pendingStatsDelta.charCount <= 0 && pendingStatsDelta.keyCount <= 0) return;
    postToHost({ type: 'stats.delta', delta: pendingStatsDelta });
    pendingStatsDelta = { chars: {}, keys: {}, charCount: 0, keyCount: 0 };
  }

  function computeRankedStats() {
    rollStatsDay();
    const isToday = statsScope === 'today';
    const cMap = isToday ? typingStats.todayCharCounts : typingStats.charCounts;
    const kMap = isToday ? typingStats.todayKeyCounts : typingStats.keyCounts;
    const items = [];
    if (statsTab === 'keys') {
      for (const [raw, n] of Object.entries(kMap)) {
        if (n > 0) items.push({ raw, display: formatStatDisplay(raw), count: n });
      }
    } else {
      for (const [raw, n] of Object.entries(cMap)) {
        if (n > 0 && isEnglishLetter(raw)) items.push({ raw, display: formatStatDisplay(raw), count: n });
      }
    }
    const sum = Math.max(1, items.reduce((a, b) => a + b.count, 0));
    return items.sort((a, b) => b.count - a.count || a.display.localeCompare(b.display)).slice(0, 10).map((it) => ({
      ...it, pct: ((it.count / sum) * 100).toFixed(1),
    }));
  }

  const scTodayBtn = shadow.getElementById('gcp-sc-today');
  const scAllBtn = shadow.getElementById('gcp-sc-all');
  const scCloseBtn = shadow.getElementById('gcp-sc-close');
  const scResetBtn = shadow.getElementById('gcp-sc-reset');
  const tabCharsBtn = shadow.getElementById('gcp-tab-chars');
  const tabKeysBtn = shadow.getElementById('gcp-tab-keys');
  const tabHeatBtn = shadow.getElementById('gcp-tab-heat');

  const _part_todo = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createTodoUi)(overlayUiCtx);
  const { hydrateIncompleteTasks, renderTodoBubble, syncIncompleteTasks } = _part_todo;
  _part_roadmap = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createRoadmapUi)(overlayUiCtx);
  const { applyRoadmapPayload, hydrateRoadmaps, renderRoadmapPanel, setRoadmapOpen } = _part_roadmap;

  function applyLocaleToStaticDom() {
    const loc = getLocale();
    if (domCache.lastStaticLocale === loc) return;
    domCache.lastStaticLocale = loc;
    statsPop.setAttribute('aria-label', t('statsTitle'));
    const setTxt = (id, key) => { const el = shadow.getElementById(id); if (el) el.textContent = t(key); };
    setTxt('gcp-stitle', 'statsTitle');
    scTodayBtn.textContent = t('today');
    scAllBtn.textContent = t('all');
    scCloseBtn.setAttribute('aria-label', t('closeStats'));
    setTxt('gcp-slbl-keys', 'lblKeys');
    setTxt('gcp-slbl-top', 'lblTop');
    const useWpm = getSpeedUnit() === 'wpm';
    setTxt('gcp-slbl-cpm', useWpm ? 'liveWpm' : 'liveCpm');
    setTxt('gcp-slbl-peak-cpm', useWpm ? 'peakWpm' : 'peakCpm');
    const unitTip = t('speedUnitToggleTip');
    cpmPillEl.title = unitTip;
    cpmPillEl.setAttribute('aria-label', unitTip);
    if (cpmStatsRowEl) cpmStatsRowEl.title = unitTip;
    tabCharsBtn.textContent = t('tabChars');
    tabKeysBtn.textContent = t('tabKeys');
    if (tabHeatBtn) tabHeatBtn.textContent = loc === 'en' ? 'Heatmap' : '热力图';
    focusBadgeEl.textContent = `☽ ${t('focusBadge')}`;
    setTxt('gcp-sfoot-note', 'statsFoot');
    setTxt('gcp-gn-title', 'gnTitle');
    resetBtn.title = t('resetBtnTitle');
    resetBtn.setAttribute('aria-label', t('resetBtnTitle'));
    starStatsBtn.setAttribute('aria-label', t('statsAria'));
    if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    statsDirty = true;
    domCache.starStatsTitle = '';
    domCache.pillHtml = '';
    domCache.gnKey = '';
    if (isOwnerMachine === true && _part_debug && typeof _part_debug.refreshTelemetry === 'function') {
      _part_debug.refreshTelemetry();
    }
    if (todoBubbleOpen) renderTodoBubble();
    if (roadmapOpen) renderRoadmapPanel();
    if ((_part_ownerQuota ? typeof _part_ownerQuota.ownerMemOpen : 'undefined') !== 'undefined' && _part_ownerQuota.ownerMemOpen && typeof renderOwnerMemCard === 'function') renderOwnerMemCard();
  }

  const CENTER_KEY_CODES = new Set(['KeyG', 'KeyH', 'KeyT', 'KeyY', 'KeyB', 'KeyN', 'KeyF', 'KeyJ', 'KeyV', 'KeyM', 'Digit5', 'Digit6']);
  const PRIMARY_CENTER_KEYS = new Set(['KeyG', 'KeyH']);

  function comfortZoneOffset(sideKey, rawDx, rawDy) {
    const x = Number(rawDx) || 0;
    const y = Number(rawDy) || 0;
    const loX = sideKey === 'L' ? -128.0 : -125.0;
    const hiX = sideKey === 'L' ? 204.0 : 128.0;
    const dx = x < loX ? loX : x > hiX ? hiX : x;
    const dy = y < -14.0 ? -14.0 : y > 74.0 ? 74.0 : y;
    return [dx, dy];
  }

  function getTypingCenterReachParams() {
    let activeL = null, activeR = null;
    for (const c of sim.pressedExtended) {
      const km = DESK_KEY_BY_CODE.get(c);
      if (!km) continue;
      if (km.side === 'right' || (km.side === 'space' && sim.spaceActiveSide === 'right')) activeR = c;
      else activeL = c;
    }
    if (!activeL && sim.leftTapPulse > 0.05) activeL = sim.lastTypedKeyBySide.left;
    if (!activeR && sim.rightTapPulse > 0.05) activeR = sim.lastTypedKeyBySide.right;
    const calcSide = (code, side) => {
      if (!code || !DESK_KEY_BY_CODE.has(code)) return { dx: 0, reach: 0 };
      const kin = (side === 'L' ? ARM_KINEMATICS.L : ARM_KINEMATICS.R) || {};
      const restPt = kin.tipRest || kin.idleTarget || (side === 'L' ? [366, 789] : [620, 788]);
      const [kx, ky] = getKeycapStagePos(code, side === 'L' ? 'left' : 'right');
      const [dx] = comfortZoneOffset(side, kx - restPt[0], ky - restPt[1]);
      return { dx, reach: 0 };
    };
    const L = calcSide(activeL, 'L');
    const R = calcSide(activeR, 'R');
    return { activeKeyDxL: L.dx, centerReachL: L.reach, activeKeyDxR: R.dx, centerReachR: R.reach };
  }

  function positionFloatingOverlays(forceLayout = false) {
    if (!overlayBooted) return;
    const railH = Math.max(36, (topRailEl.offsetHeight || 32) + 8);
    rootWrap.style.setProperty('--gcp-rail-h', `${railH}px`);
    const hasFloating = statsOpen || ownerMemCardEl.classList.contains('is-open') || whisperEl.classList.contains('is-on') || todoBubbleEl.classList.contains('is-on') || roadmapPanelEl.classList.contains('is-on') || hudCardEl.classList.contains('is-on');
    if (!forceLayout && !hasFloating) return;
    const r = hostEl.getBoundingClientRect();
    const railRect = topRailEl.getBoundingClientRect();
    const railOvf = railRect.width > 0 ? Math.max(0, Math.round(r.left - railRect.left)) : 0;
    rootWrap.style.setProperty('--gcp-rail-ovf', `${railOvf}px`);
    ownerMemCardEl.classList.toggle('is-above', r.left - railOvf - 404 < 12);
    const wasInside = topRailEl.classList.contains('is-inside');
    topRailEl.classList.toggle('is-inside', wasInside ? (r.top < 62) : (r.top < 44));
    if (!hasFloating) return;
    const vh = root.innerHeight || 800;
    const vw = root.innerWidth || 1280;
    const compForAvoid = findAntigravityComposer();
    const compRect = (compForAvoid && compForAvoid.rect && compForAvoid.rect.top >= vh * 0.45) ? compForAvoid.rect : null;
    const sidePopupLeft = r.left - railOvf - 364;
    const overlapsComposerLeft = Boolean(compRect && sidePopupLeft < compRect.right + 8 && r.left > compRect.left - 8 && r.bottom > compRect.top - 8);
    const statsAbove = r.left < 312 || overlapsComposerLeft;
    statsPop.classList.toggle('is-above', statsAbove);
    const memOverlapsComp = Boolean(compRect && (r.left - railOvf - 404) < compRect.right + 8 && r.left > compRect.left - 8 && r.bottom > compRect.top - 8);
    if (memOverlapsComp) ownerMemCardEl.classList.add('is-above');
    const needSideRight = statsOpen && statsAbove;
    const hudOn = hudCardEl.classList.contains('is-on');
    const hudH = hudOn ? Math.max(82, hudCardEl.offsetHeight || 110) : 0;
    const hudAbove = hudOn && (r.bottom + hudH + 6 > vh);
    hudCardEl.classList.toggle('is-above', hudAbove);
    rootWrap.style.setProperty('--gcp-above-hud', hudAbove ? `${hudH + 10}px` : '0px');
    const wh = whisperEl.classList.contains('is-on') ? Math.max(48, whisperEl.offsetHeight || 56) : 56;
    const topClearance = (topRailEl.classList.contains('is-inside') ? 10 : railH + 8) + wh + (hudAbove ? (hudH + 10) : 0);
    const canGoBelow = r.bottom + wh + 14 <= vh;
    const canGoLeft = r.left >= 190;
    const canGoRight = r.right + 190 <= vw;
    const needBelow = !needSideRight && r.top < topClearance && (canGoBelow || (!canGoLeft && !canGoRight));
    const needSideLeft = !needSideRight && !needBelow && r.top < topClearance && canGoLeft;
    const needSideRightFallback = !needSideRight && !needBelow && !needSideLeft && r.top < topClearance && canGoRight;
    whisperEl.classList.toggle('is-side-right', needSideRight || needSideRightFallback);
    whisperEl.classList.toggle('is-side-left', needSideLeft);
    whisperEl.classList.toggle('is-below', needBelow);
    const todoH = todoBubbleEl.classList.contains('is-on') ? Math.min(340, Math.max(150, (todoBubbleEl.offsetHeight || 200) + 48)) : 248;
    todoBubbleEl.classList.toggle('is-below', r.top < todoH && r.bottom + todoH <= vh + 24);
    const rmH = roadmapPanelEl.classList.contains('is-on') ? Math.min(540, Math.max(220, (roadmapPanelEl.offsetHeight || 360) + 48)) : 360;
    const rmBelow = r.top < rmH && r.bottom + rmH <= vh + 24;
    roadmapPanelEl.classList.toggle('is-below', rmBelow);
    if (roadmapPanelEl.classList.contains('is-on')) {
      const availH = rmBelow ? Math.max(260, vh - r.bottom - 20) : Math.max(260, r.top - (railH + 22));
      roadmapPanelEl.style.maxHeight = `${Math.round(Math.min(620, availH))}px`;
    }
  }

  function renderStatsPopover() {
    applyLocaleToStaticDom();
    const showStats = statsOpen && !state.squeezed && !sim.asleepInCorner;
    statsPop.classList.toggle('is-on', showStats);
    starStatsBtn.classList.toggle('is-on', statsOpen);
    railRightEl.classList.toggle('is-open', showStats && !state.locked);
    positionFloatingOverlays(true);
    if (!showStats) return;
    rollStatsDay();
    const isToday = statsScope === 'today';
    scTodayBtn.classList.toggle('is-on', isToday);
    scAllBtn.classList.toggle('is-on', !isToday);
    if (statsTab !== 'keys' && statsTab !== 'heatmap') statsTab = 'chars';
    tabCharsBtn.classList.toggle('is-on', statsTab === 'chars');
    tabKeysBtn.classList.toggle('is-on', statsTab === 'keys');
    if (tabHeatBtn) tabHeatBtn.classList.toggle('is-on', statsTab === 'heatmap');

    const charTotal = isToday ? typingStats.todayChars : typingStats.totalChars;
    const keyTotal = isToday ? typingStats.todayKeystrokes : typingStats.totalKeystrokes;
    const ranked = computeRankedStats();
    const top = ranked[0] || null;
    shadow.getElementById('gcp-slbl-chars').textContent = t(isToday ? 'lblTodayChars' : 'lblTotalChars');
    shadow.getElementById('gcp-sval-chars').textContent = t('valCharsFmt', { n: charTotal.toLocaleString() });
    shadow.getElementById('gcp-ssub-chars').textContent = isToday
      ? t('subTotalCharsFmt', { n: typingStats.totalChars.toLocaleString() })
      : t('subTodayCharsFmt', { n: typingStats.todayChars.toLocaleString() });
    shadow.getElementById('gcp-sval-keys').textContent = t('valKeysFmt', { n: keyTotal.toLocaleString() });
    shadow.getElementById('gcp-ssub-keys').textContent = isToday
      ? t('subTotalKeysFmt', { n: typingStats.totalKeystrokes.toLocaleString() })
      : t('subTodayKeysFmt', { n: typingStats.todayKeystrokes.toLocaleString() });
    shadow.getElementById('gcp-sval-top').textContent = top ? top.display : '-';
    shadow.getElementById('gcp-ssub-top').textContent = top ? t('subTopFmt', { n: top.count, pct: top.pct }) : t('noData');
    const cpmEl = shadow.getElementById('gcp-sval-cpm');
    const peakCpmEl = shadow.getElementById('gcp-sval-peak-cpm');
    const curUnit = getSpeedUnit();
    if (cpmEl) cpmEl.textContent = formatSpeedValue(sim.currentCpm, curUnit);
    if (peakCpmEl) peakCpmEl.textContent = formatSpeedValue(sim.peakCpm, curUnit);
    domCache.renderedCpm = sim.currentCpm;
    domCache.renderedPeakCpm = sim.peakCpm;
    domCache.renderedSpeedUnit = curUnit;

    const rankInfo = resolveCompanionRank(state.lifetimeTokens, typingStats.totalKeystrokes);
    const rankTitleEl = shadow.getElementById('gcp-rank-title');
    const rankSubEl = shadow.getElementById('gcp-rank-sub');
    const rankFillEl = shadow.getElementById('gcp-rank-fill');
    const isEnRank = getLocale() === 'en';
    const rankTitle = isEnRank ? rankInfo.en : rankInfo.zh;
    const rankPct = Math.round(rankInfo.progress * 100);
    if (rankTitleEl) {
      rankTitleEl.textContent = `${rankInfo.badge} ${isEnRank ? 'Rank' : '羁绊'} Lv.${rankInfo.rank} ${rankTitle}`;
      rankTitleEl.style.color = rankInfo.accent;
    }
    if (rankSubEl) {
      rankSubEl.textContent = rankInfo.isMax ? t('rankMaxLabel') : t('rankNextFmt', { pct: rankPct });
    }
    if (rankFillEl) {
      rankFillEl.style.width = `${Math.max(4, rankPct)}%`;
      rankFillEl.style.background = rankInfo.accent;
    }

    const rankEl = shadow.getElementById('gcp-srank');
    rankEl.textContent = '';
    if (statsTab === 'heatmap') {
      const countsMap = isToday ? (typingStats.todayCharCounts || typingStats.charCounts || {}) : (typingStats.charCounts || {});
      const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
      let maxH = 0;
      for (const ch of letters) maxH = Math.max(maxH, Number(countsMap[ch] || 0));
      const grid = document.createElement('div');
      grid.className = 'gcp-sheat-grid';
      for (const ch of letters) {
        const cnt = Math.max(0, Number(countsMap[ch] || 0));
        const ratio = maxH > 0 ? Math.log1p(cnt) / Math.log1p(maxH) : 0;
        const cell = document.createElement('div');
        cell.className = 'gcp-sheat-cell';
        if (cnt > 0) {
          const alpha = (0.18 + ratio * 0.62).toFixed(2);
          cell.style.background = `rgba(99, 102, 241, ${alpha})`;
          if (ratio > 0.52) cell.style.color = '#ffffff';
        }
        const kLbl = document.createElement('span');
        kLbl.textContent = ch.toUpperCase();
        const kCnt = document.createElement('small');
        kCnt.textContent = String(cnt);
        cell.append(kLbl, kCnt);
        grid.appendChild(cell);
      }
      rankEl.appendChild(grid);
    } else if (!ranked.length) {
      const emp = document.createElement('div');
      emp.className = 'gcp-sempty';
      emp.textContent = t('emptyStats');
      rankEl.appendChild(emp);
    } else {
      const maxCount = Math.max(1, ranked[0].count);
      const frag = document.createDocumentFragment();
      ranked.forEach((it, i) => {
        const row = document.createElement('div');
        row.className = 'gcp-srow';
        const num = document.createElement('span');
        num.className = 'gcp-snum';
        num.textContent = `#${i + 1}`;
        const ch = document.createElement('span');
        ch.className = 'gcp-schar';
        ch.textContent = String(it.display ?? '');
        const track = document.createElement('div');
        track.className = 'gcp-sbar-track';
        const fill = document.createElement('div');
        fill.className = 'gcp-sbar-fill';
        fill.style.width = `${Math.max(8, Math.round((it.count / maxCount) * 100))}%`;
        track.appendChild(fill);
        const cnt = document.createElement('span');
        cnt.className = 'gcp-scnt';
        cnt.textContent = `${it.count} · ${it.pct}%`;
        row.append(num, ch, track, cnt);
        frag.appendChild(row);
      });
      rankEl.appendChild(frag);
    }
    scResetBtn.textContent = Date.now() < resetArmedUntil ? t('confirmClear') : t('clearStats');
    statsDirty = false;
  }

  function resetPosAndScale(announce = true) {
    if (state.squeezed) setSqueezed(false, true);
    state.x = null;
    state.y = null;
    state.scale = DEFAULT_SCALE;
    saveState({ x: null, y: null, scale: DEFAULT_SCALE, scale09Migrated: true, scale110Migrated: true });
    resizeCanvas();
    if (sim) renderFrame();
    if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    if (announce && sim) {
      sim.sitBounceSpring.vel -= 90;
      triggerEventPose('reset_pos', 2.4);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 6, 42);
      setWhisper(t('resetDone'), 2.6, 'happy');
    }
  }

  function toggleStatsPopover(force) {
    statsOpen = typeof force === 'boolean' ? force : !statsOpen;
    if (statsOpen) flushStatsDelta();
    statsDirty = true;
    renderStatsPopover();
    syncDialogFocus(statsPop, statsOpen);
  }
  resetBtn.addEventListener('click', (e) => { e.stopPropagation(); resetPosAndScale(true); });
  starStatsBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStatsPopover(); });
  scCloseBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStatsPopover(false); });
  scTodayBtn.addEventListener('click', (e) => { e.stopPropagation(); statsScope = 'today'; renderStatsPopover(); });
  scAllBtn.addEventListener('click', (e) => { e.stopPropagation(); statsScope = 'all'; renderStatsPopover(); });
  tabCharsBtn.addEventListener('click', (e) => { e.stopPropagation(); statsTab = 'chars'; renderStatsPopover(); });
  tabKeysBtn.addEventListener('click', (e) => { e.stopPropagation(); statsTab = 'keys'; renderStatsPopover(); });
  if (tabHeatBtn) tabHeatBtn.addEventListener('click', (e) => { e.stopPropagation(); statsTab = 'heatmap'; renderStatsPopover(); });
  scResetBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const now = Date.now();
    if (now >= resetArmedUntil) { resetArmedUntil = now + 3200; renderStatsPopover(); return; }
    resetArmedUntil = 0; pendingStatsDelta = { chars: {}, keys: {}, charCount: 0, keyCount: 0 };
    typingStats = normalizeTypingStats(null);
    postToHost({ type: 'stats.reset' });
    renderStatsPopover();
  });

  sim = {
    t: 0, lastActivityAt: 0, lastDt: 0.016,
    lookX: 0, lookY: 0, targetLookX: 0, targetLookY: 0, prevLookX: 0, prevLookY: 0,
    headVx: 0, headVy: 0, headAx: 0, headAy: 0,
    curScale: CAMERAS.full.scale, curCx: CAMERAS.full.centerX, curCy: CAMERAS.full.centerY,
    targetCam: { ...CAMERAS.full }, cameraPreset: 'full',
    pressedExtended: new Set(), pressedLocal: new Set(), pressedRemote: new Set(),
    totalPresses: 0, keyBubbles: [], keyPressTimestamps: [],
    recentKeySeq: [], cpmTimestamps: [], currentCpm: 0, peakCpm: 0,
    lastTypingAt: -10, lastTypedSide: 'left',
    lastTypedKeyBySide: { left: null, right: null },
    keyGlows: new Map(), keyPressAnim: new Map(), keyRipples: [],
    typingPostureMix: 0,
    fingers: {
      left: Array.from({ length: 5 }, (_, i) => ({ x: 400 + i * 16, y: 840, press: 0, lift: 0, code: null, active: false })),
      right: Array.from({ length: 5 }, (_, i) => ({ x: 600 + i * 16, y: 840, press: 0, lift: 0, code: null, active: false })),
    },
    leftDown: false, rightDown: false, leftTapPulse: 0, rightTapPulse: 0,
    leftTapSmooth: 0, rightTapSmooth: 0,
    leftTapHoldUntil: -10, rightTapHoldUntil: -10, spaceHandToggle: false, spaceActiveSide: 'left',
    leftArmMix: 0, rightArmMix: 0, reachArmMix: 0, cuteFistMix: 0, happyMix: 0, cozyMix: 0,
    blushMix: 0.32, squintMix: 0, browY: 0, eyeOpenL: 1, eyeOpenR: 1,
    blinkSmoothMix: 0, typingFocusMix: 0, typingGazeSmoothX: 0,
    streakCount: 0, lastKeyDownT: -10, lastStreakWhisperT: -20,
    expressionOverride: state.expressionOverride || 'auto', happyUntil: -10, headpatUntil: -10, bellyPetUntil: -10,
    tailPetUntil: -10, cuteFistsUntil: -10,
    whisperText: '', whisperKind: 'normal', whisperUntil: -10,
    speechText: '', speechStartT: -10, speechDur: 0,
    mouthViseme: 'closed', mouthOpenY: 0, mouthForm: 0,
    nextBlinkAt: 2.6, blinkStart: -10, doubleBlinkAt: -1, nextTwitchAt: 4.2, twitchSide: 'left', twitchStart: -10,
    hairBackSpring: { pos: 0, vel: 0 }, hairFrontSpring: { pos: 0, vel: 0 }, lockLSpring: { pos: 0, vel: 0 },
    lockRSpring: { pos: 0, vel: 0 }, ahogeSpring: { pos: 0, vel: 0 }, sitBounceSpring: { pos: 0, vel: 0 },
    bellySpring: { pos: 0, vel: 0 }, tailSpring: { pos: 0, vel: 0 }, squashSpring: { pos: 0, vel: 0 },
    dragVx: 0, dragVy: 0, dragPrevX: 0, dragPrevY: 0, dragPrevT: 0,
    throwVx: 0, throwVy: 0, throwing: false,
    headpatFxStart: -10, pounceFxStart: -10, pounceSide: 'left',
    idleHistory: [], idleLastUsedAt: {},
    errorsFixedCount: 0, focusStartAt: 0, longestFocusSec: 0,
    tailChain: Array.from({ length: 5 }, () => ({ ang: 0, dx: 0, dy: 0, vAng: 0, vx: 0, vy: 0 })),
    arms: {
      left: { targetX: 298, targetY: 796, wristDeg: 0, tapMix: 0, tapPulse: 0, reachMix: 0, alpha: 1 },
      right: { targetX: 726, targetY: 796, wristDeg: 0, tapMix: 0, tapPulse: 0, reachMix: 0, alpha: 1 },
    },
    walkStridePhase: 0, hipSway: 0, armSwing: 0,
    sparkles: [],
    entranceActive: false, entranceElapsed: 3.20, entrancePhase: 'live',
    catVisible: true, entranceAlpha: 1, entranceTiltDeg: 0, entranceOffsetX: 0, entranceHopY: 0,
    entTrigWalk: true, entTrigSit: true, entTrigZoom: true,
    milestone: resolveMilestone(state.lifetimeTokens, state.milestoneOverride),
    evolutionFlash: 0, activeScene: 'casual', workflowState: 'idle', workflowHaloMix: 0,
    squeezeQuote: '', squeezeQuoteIdx: 0,
    prevCursorPos: null, prevCursorAng: null, cursorFastSec: 0, cursorSpinRad: 0,
    cursorTargetBx: 220, cursorTargetBy: 320, lastCursorMoveT: -10,
    mouseNormX: 0, mouseNormY: 0, mouseSmoothX: 0, mouseSmoothY: 0,
    mouseLeftFlash: 0, mouseRightFlash: 0, lastMouseReactWhisperT: -30,
    mouseGrabMix: 0, mouseWaveDx: 0, mouseWaveDy: 0, mouseWaveTilt: 0, mouseClickPulse: 0, lastMouseWaveT: -10,
    rightTypingBusyAt: -10, leftTypingBusyAt: -10,
    chaseUntil: -10, proximityChaseUntil: -10, clawSlashStart: -10, clawSlashSide: 'left', dizzyUntil: -10,
    reachGrabPhase: 0, reachGrabCurl: 0, qaGrabPhase: null,
    bugPhase: 'none', bugElapsed: 0, bugX: (activeGeom.bugHome || [232, 646])[0], bugY: (activeGeom.bugHome || [232, 646])[1],
    bugProgress: 0, bugSlapTrig: false, bugWinTrig: false,
    activeWorkSec: 0,
    idleAction: 'none', idleActionStart: -10, idleActionDur: 0, nextIdleActionAt: 16, lastIdleActionKind: '', idlePreviewIdx: 0,
    eventPoseKey: null, eventPoseUntil: -10, actionPoseMix: 0, activeActionPoseKey: null, nextAutoIdleRoamAt: 42,
    poseTrans: { phase: 'idle', className: '', fromId: null, toId: null, elapsed: 0, antSec: 0.11, overSec: 0.195, swapped: false, profile: null, offsetX: 0, offsetY: 0, rotDeg: 0, sqX: 1, sqY: 1, blinkReq: false },
    cuteFistsActive: false,
    cuteFistsTrans: { phase: 'idle', target: false, elapsed: 0, antSec: 0.09, overSec: 0.19, swapped: false },
    mouseGrabActive: false,
    mouseGrabTrans: { phase: 'idle', target: false, elapsed: 0, antSec: 0.07, overSec: 0.12, swapped: false },
    currentV6BaseExpr: null,
    exprTrans: { phase: 'idle', target: null, elapsed: 0, closeSec: 0.05, openSec: 0.09, swapped: false },
    outfitTrans: { phase: 'idle', targetOutfit: null, elapsed: 0, antSec: 0.085, overSec: 0.115, swapped: false, blinkReq: false, sqX: 1, sqY: 1, pendingSwap: null },
    debugPreview: { active: false, timeScale: 1, forcePoseKey: null, forceRigPose: null, forceScene: null, abState: null },
    roamVisibleSwapped: false,
    fishPhase: 'none', fishElapsed: 0, fishTierM: 10, fishBiteTrig: 0, fishCrumbs: [],
    goodnightPhase: 'none', goodnightElapsed: 0, goodnightAlpha: 1,
    goodnightSummary: INITIAL_SUMMARY, goodnightWaveWhispered: false, asleepInCorner: false,
    roamPhase: 'none', roamElapsed: 0, roamWord: '', roamReply: '', roamTarget: null,
    roamStartCenter: [0, 0], roamPerchCenter: [0, 0], roamCurRect: null, roamLastAt: -9999,
    roamBurstKeys: 0, roamBurstWindowStart: -10,
    roamPlan: null, roamFootprints: [],
    idleSlouchSec: 0, slouchFactor: 0, shiftStartSlouch: 0,
    tailReleasedAt: -10, winkSpawnedForRun: -1, winkParticles: [], starCatchBurstAt: -10, lookSwapTrig: false, dazeSnapTrig: false,
  };

  function stepSpring(sp, target, stiffness, damping, dt) {
    sp.vel += ((target - sp.pos) * stiffness - sp.vel * damping) * dt;
    sp.pos += sp.vel * dt;
    return sp.pos;
  }
  function spawnSparkles(x, y, count = 5, speed = 42, kindOverride = null) {
    if (isReducedMotionActive()) return;
    const midX = Number(PIVOTS.torso_body?.[0] ?? HIP_ANCHOR[0] ?? 500);
    const crownY = Number(activeGeom.crownY || 160);
    const deskCutY = Number(activeGeom.deskCutY || 724);
    const inExcl = Math.abs(x - midX) < 145 && y > (crownY - 16) && y < (deskCutY - 10);
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * 0.5 + (i - (count - 1) * 0.5) * 0.58 + (Math.random() - 0.5) * 0.42;
      const s = speed * (0.45 + Math.random() * 0.55);
      const sideDir = (x < midX - 4 || (Math.abs(x - midX) <= 4 && i % 2 === 0)) ? -1 : 1;
      let px = x, py = y;
      if (inExcl) {
        if (y <= crownY + 48) {
          px = midX + sideDir * (40 + Math.random() * 120);
          py = crownY - 24 - Math.random() * 22;
        } else {
          px = midX + sideDir * (150 + Math.random() * 32);
          py = clamp(y + (Math.random() - 0.5) * 42, crownY - 10, deskCutY - 14);
        }
      }
      const outDir = px < midX ? -1 : 1;
      const vx = Math.abs(Math.cos(ang) * s) * outDir;
      let vy = Math.sin(ang) * s - 10;
      if (Math.abs(px - midX) < 145 && py <= crownY - 16 && vy > -4) {
        vy = -Math.abs(vy) - 10;
      }
      const kind = kindOverride || (Math.random() < 0.85 ? 'star' : 'heart');
      sim.sparkles.push({
        x: px, y: py,
        vx, vy,
        size: kind === 'star' ? (7.5 + Math.random() * 6.5) : (6.8 + Math.random() * 3.5),
        rot: Math.random() * Math.PI, pal: i % 3, kind,
        phase: Math.random() * Math.PI * 2, swayAmp: 6 + Math.random() * 9, swayFreq: 2.6 + Math.random() * 2.2,
        maxAlpha: 0.36 + Math.random() * 0.40, dur: 0.85 + Math.random() * 0.45, age: 0,
      });
    }
    if (sim.sparkles.length > 42) sim.sparkles.splice(0, sim.sparkles.length - 42);
  }
  function triggerSquashImpulse(vel = -1.25) {
    if (sim && sim.squashSpring) sim.squashSpring.vel += vel;
  }
  function setWhisper(text, durSec = 3.0, kind = 'normal', opts = {}) {
    if (state.focusMode && !(opts && opts.force)) return;
    const finalTxt = opts && opts.raw ? String(text || '') : applyOwnerStyleMirror(text, kind);
    sim.whisperText = finalTxt; sim.whisperKind = kind; sim.whisperUntil = sim.t + Math.max(0.5, durSec);
    sim.speechText = finalTxt;
    sim.speechStartT = sim.t;
    sim.speechDur = sim.speechText ? clamp(sim.speechText.length * 0.085 + 0.35, 0.85, Math.min(Math.max(1.2, durSec), 4.5)) : 0;
  }
  function checkCompanionRankUp(announce = true) {
    const rankInfo = resolveCompanionRank(state.lifetimeTokens, typingStats.totalKeystrokes);
    if (rankInfo.rank > (state.companionRankSeen || 1)) {
      saveState({ companionRankSeen: rankInfo.rank });
      if (announce && !state.focusMode && !sim.asleepInCorner && !state.squeezed) {
        const title = getLocale() === 'en' ? rankInfo.en : rankInfo.zh;
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 3.2);
        if (typeof triggerEventPose === 'function') triggerEventPose('rank_up', 3.0);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 10, 56);
        setWhisper(t('rankUpWhisper', { badge: rankInfo.badge, rank: rankInfo.rank, title }), 5.2, 'happy');
      }
    }
    return rankInfo;
  }
  function setCameraPreset(preset, instant = false) {
    const k = (preset === 'half' || preset === 'micro') ? preset : 'full';
    sim.cameraPreset = k;
    sim.targetCam = { ...(CAMERAS[k] || CAMERAS.full) };
    if (instant) { sim.curScale = sim.targetCam.scale; sim.curCx = sim.targetCam.centerX; sim.curCy = sim.targetCam.centerY; }
  }

  function startEntrance() {
    entranceRestoreFraming = state.framing && state.framing !== 'capsule' ? state.framing : 'full';
    sim.entranceActive = true; sim.entranceElapsed = 0;
    sim.entTrigWalk = sim.entTrigSit = sim.entTrigZoom = false;
    setCameraPreset('full', true); syncEntranceState(true);
  }
  function skipEntrance() {
    sim.entranceActive = false; sim.entranceElapsed = 3.20; sim.entrancePhase = 'live';
    sim.catVisible = true; sim.entranceAlpha = 1; sim.entranceTiltDeg = 0;
    sim.entranceOffsetX = 0; sim.entranceHopY = 0;
  }
  function syncEntranceState(trig) {
    const el = sim.entranceElapsed;
    const endFraming = entranceRestoreFraming && entranceRestoreFraming !== 'capsule' ? entranceRestoreFraming : 'full';
    if (el < 0.42) {
      sim.entrancePhase = 'empty_chair'; sim.catVisible = false; sim.entranceAlpha = 0;
      sim.entranceOffsetX = 280; sim.entranceHopY = 0; sim.entranceTiltDeg = 0;
    } else if (el < 1.82) {
      if (trig && !sim.entTrigWalk) { sim.entTrigWalk = true; setWhisper(t('entranceWalkWhisper'), 2.4, 'happy'); }
      const p = (el - 0.42) / 1.40;
      const eased = easeOutCubic(p);
      const distPx = 280 * eased;
      const strideRad = (distPx / 48) * Math.PI;
      const s = Math.sin(strideRad), env = Math.sin(p * Math.PI);
      sim.entrancePhase = 'walk_in'; sim.catVisible = true;
      sim.entranceOffsetX = 280 * (1 - eased);
      sim.entranceAlpha = smoothStep(clamp(p / 0.22, 0, 1));
      sim.walkStridePhase = strideRad;
      sim.entranceHopY = -(s * s) * 14 * (0.35 + 0.65 * env);
      sim.entranceTiltDeg = -2.2 * env;
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 0.3);
    } else if (el < 2.38) {
      if (trig && !sim.entTrigSit) {
        sim.entTrigSit = true; sim.sitBounceSpring.vel -= 125; sim.ahogeSpring.vel -= 110;
        triggerEventPose('entrance_wave', 2.4);
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.0);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 7, 46);
      }
      sim.entrancePhase = 'sit_bounce'; sim.catVisible = true; sim.entranceAlpha = 1;
      sim.entranceOffsetX = 0; sim.entranceHopY = 0; sim.entranceTiltDeg = 0;
    } else if (el < 3.20) {
      if (trig && !sim.entTrigZoom) {
        sim.entTrigZoom = true; sim.cameraPreset = endFraming;
        sim.targetCam = { ...(CAMERAS[endFraming] || CAMERAS.full) };
      }
      const k = easeInOutCubic((el - 2.38) / 0.82);
      const cf = CAMERAS.full, ch = CAMERAS[endFraming] || cf;
      sim.curScale = lerp(cf.scale, ch.scale, k);
      sim.curCx = lerp(cf.centerX, ch.centerX, k);
      sim.curCy = lerp(cf.centerY, ch.centerY, k);
      sim.entrancePhase = 'zoom_in'; sim.catVisible = true; sim.entranceAlpha = 1;
      sim.entranceOffsetX = 0; sim.entranceHopY = 0; sim.entranceTiltDeg = 0;
    } else {
      skipEntrance();
      setCameraPreset(endFraming, true);
    }
  }

  function spawnPoseVfx(profile, cx = ANCHOR_HEAD[0], cy = ANCHOR_HEAD[1]) {
    const vfx = String(profile?.vfx || 'sparkle');
    if (vfx === 'heart') {
      spawnSparkles(cx - 58, cy + 16, 4, 40, 'heart');
      spawnSparkles(cx + 58, cy + 16, 4, 40, 'heart');
    } else if (vfx === 'steam') {
      spawnSparkles(cx - 28, cy + 68, 5, 30, 'orb');
    } else if (vfx === 'dust') {
      spawnSparkles(HIP_ANCHOR[0] - 42, HIP_ANCHOR[1] + 55, 6, 46, 'orb');
      spawnSparkles(HIP_ANCHOR[0] + 42, HIP_ANCHOR[1] + 55, 6, 46, 'orb');
    } else if (vfx === 'zzz') {
      spawnSparkles(cx + 64, cy - 10, 3, 24, 'orb');
    } else if (vfx === 'paw') {
      spawnSparkles(cx + 34, cy + 36, 5, 36, 'heart');
    } else {
      spawnSparkles(cx - 48, cy - 6, 5, 44, 'star');
      spawnSparkles(cx + 48, cy - 6, 5, 44, 'star');
    }
  }
  function applyPoseSpringImpulse(imp, dir = 1) {
    if (!imp || typeof imp !== 'object') return;
    sim.ahogeSpring.vel -= (Number(imp.ahoge) || 0) * 120 * dir;
    sim.hairBackSpring.vel += (Number(imp.hair) || 0) * 65 * dir;
    sim.tailSpring.vel += (Number(imp.tail) || 0) * 135 * dir;
    sim.sitBounceSpring.vel -= (Number(imp.sitBounce) || 0) * 95;
    if (Math.abs(Number(imp.ear) || 0) > 0.25) {
      sim.twitchStart = sim.t;
      sim.twitchSide = dir >= 0 ? 'right' : 'left';
    }
  }
  function stepPoseTransition(wantPose, dt) {
    const pt = sim.poseTrans;
    const curPose = sim.activeActionPoseKey || null;
    if (!pt) return;
    if (pt.phase === 'idle') {
      pt.offsetX = 0; pt.offsetY = 0; pt.rotDeg = 0; pt.sqX = 1; pt.sqY = 1; pt.blinkReq = false;
      if (wantPose === curPose) return;
      if (prefersReducedMotion) {
        sim.activeActionPoseKey = wantPose;
        sim.actionPoseMix = wantPose ? 1 : 0;
        if (wantPose) spawnPoseVfx(getPoseProfile(wantPose));
        return;
      }
      const isDirect = Boolean(curPose && wantPose && curPose !== wantPose);
      const isEnter = Boolean(!curPose && wantPose);
      const profile = getPoseProfile(wantPose || curPose);
      const p2pCfg = getTransClass('pose_to_pose', { anticipationMs: 90, overshootMs: 160 });
      pt.className = isDirect ? 'pose_to_pose' : 'desk_to_pose';
      pt.fromId = curPose;
      pt.toId = wantPose;
      pt.profile = profile;
      pt.antSec = (isDirect ? (Number(p2pCfg.anticipationMs) || 90) : (isEnter ? (Number(profile.anticipationMs) || 110) : (Number(profile.exitAnticipationMs) || 85))) / 1000;
      pt.overSec = (isDirect ? (Number(p2pCfg.overshootMs) || 160) : (isEnter ? (Number(profile.overshootMs) || 195) : (Number(profile.exitSettleMs) || 165))) / 1000;
      pt.elapsed = 0;
      pt.swapped = false;
      pt.phase = 'anticipation';
      pt.blinkReq = Boolean(profile.blinkMask);
    }
    if (pt.phase === 'anticipation') {
      pt.elapsed += dt;
      const u = clamp(pt.elapsed / Math.max(0.02, pt.antSec), 0, 1);
      const k = smoothStep(u);
      const sqIn = Array.isArray(pt.profile?.squashIn) ? pt.profile.squashIn : [1.05, 0.93];
      const offIn = Array.isArray(pt.profile?.offsetIn) ? pt.profile.offsetIn : [0, 6];
      const rotIn = Number(pt.profile?.rotDegIn) || -1.6;
      pt.sqX = lerp(1, Number(sqIn[0]) || 1.05, k);
      pt.sqY = lerp(1, Number(sqIn[1]) || 0.93, k);
      pt.offsetX = (Number(offIn[0]) || 0) * k;
      pt.offsetY = (Number(offIn[1]) || 0) * k;
      pt.rotDeg = rotIn * k;
      if (u >= 1 && !pt.swapped) {
        pt.swapped = true;
        pt.phase = 'peak_swap';
        // Single-frame binary peak swap (zero double-exposure alpha crossfade; A->B bypasses desk rig!).
        sim.activeActionPoseKey = pt.toId || null;
        sim.actionPoseMix = pt.toId ? 1 : 0;
        applyPoseSpringImpulse(pt.profile?.springImpulse, pt.toId ? 1 : -1);
        if (pt.toId) spawnPoseVfx(pt.profile);
        else spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 20, 4, 34);
        pt.phase = 'overshoot';
        pt.elapsed = 0;
        pt.blinkReq = false;
      }
      return;
    }
    if (pt.phase === 'overshoot') {
      pt.elapsed += dt;
      const u = clamp(pt.elapsed / Math.max(0.02, pt.overSec), 0, 1);
      const decay = 1 - easeOutCubic(u);
      const sqPk = Array.isArray(pt.profile?.squashPeak) ? pt.profile.squashPeak : [0.96, 1.05];
      pt.sqX = lerp(1, Number(sqPk[0]) || 0.96, decay);
      pt.sqY = lerp(1, Number(sqPk[1]) || 1.05, decay);
      pt.offsetX = 0;
      pt.offsetY = -4.0 * decay;
      pt.rotDeg = (-(Number(pt.profile?.rotDegIn) || 0) * 0.35) * decay;
      if (u >= 1) {
        pt.phase = 'idle';
        pt.offsetX = 0; pt.offsetY = 0; pt.rotDeg = 0; pt.sqX = 1; pt.sqY = 1;
        pt.fromId = null; pt.toId = null; pt.className = '';
        // If target changed mid-flight, chain immediately into next 4-beat transition!
        if (wantPose !== sim.activeActionPoseKey) stepPoseTransition(wantPose, 0.004);
      }
    }
  }

  function buildDebugActionCatalog() {
    if (isOwnerMachine !== true) return [];
    const oid = state.outfit === 'starry-jk' ? 'starry-jk' : 'starry-dress';
    const entry = getOutfitEntry(oid);
    const out = [];
    const rigList = (ACTION_TRANSITIONS && Array.isArray(ACTION_TRANSITIONS.rigPoses))
      ? ACTION_TRANSITIONS.rigPoses
      : [
          { id: 'idle', labelZh: '桌前待机骨骼', labelEn: 'Desk Idle Rig', note: 'Baseline rig' },
          { id: 'pose_left_tap', labelZh: '右臂抓鼠标（原名左敲）', labelEn: 'Right Arm Mouse Grab (legacy pose_left_tap)', note: 'Reversed legacy name' },
          { id: 'pose_right_tap', labelZh: '左臂轻敲键盘（原名右敲）', labelEn: 'Left Arm Key Tap (legacy pose_right_tap)', note: 'Reversed legacy name' },
          { id: 'pose_cute_fists', labelZh: '双拳卖萌（替换躯干）', labelEn: 'Cute Fists (torso replace)', note: 'Replaces torso' },
        ];
    for (const r of rigList) {
      out.push({ id: `rig:${r.id}`, category: 'rig', group: 'rig', groupLabelZh: '骨骼姿态', groupLabelEn: 'Rig Poses', labelZh: r.labelZh || r.id, labelEn: r.labelEn || r.id, note: r.note || '', available: true });
    }
    const poseMap = ACTION_TRANSITIONS?.poseProfiles || {
      pose_stretch_yawn: { archetype: 'stretch_rise', labelZh: '伸懒腰打哈欠', labelEn: 'Stretch & Yawn' },
      pose_desk_doze: { archetype: 'dip_drop', labelZh: '桌边浅眠打盹', labelEn: 'Desk Doze' },
      pose_sip_tea: { archetype: 'cup_lift', labelZh: '喝口星光奶茶', labelEn: 'Sip Milk Tea' },
      pose_chin_rest: { archetype: 'lean_side', labelZh: '单手托腮思考', labelEn: 'Chin Rest' },
      pose_wave_hi: { archetype: 'perk_pop', labelZh: '元气挥挥手', labelEn: 'Wave Hi' },
      pose_groom_paw: { archetype: 'tuck_groom', labelZh: '舔舔小肉垫', labelEn: 'Groom Paw' },
      pose_warm_paws: { archetype: 'cup_lift', labelZh: '捧手哈气暖爪', labelEn: 'Warm Paws' },
      pose_tail_play: { archetype: 'lean_side', labelZh: '逗逗自家尾巴', labelEn: 'Tail Play' },
    };
    for (const [pk, prof] of Object.entries(poseMap)) {
      const avail = !entry?.seatedActions || Boolean(entry.seatedActions[pk]);
      out.push({ id: `pose:${pk}`, category: 'pose', group: 'poses', groupLabelZh: '坐姿动作卡', groupLabelEn: 'Seated Action Cards', labelZh: prof.labelZh || pk, labelEn: prof.labelEn || pk, archetype: prof.archetype || '', available: avail });
    }
    for (const a of IDLE_MICRO_ACTIONS) {
      out.push({ id: `idle:${a.id}`, category: 'idle', group: 'idle', groupLabelZh: '空闲微动作', groupLabelEn: 'Idle Micro-Actions', labelZh: a.labelZh, labelEn: a.labelEn, available: true });
    }
    const coreEvents = [
      ['headpat', '摸头杀', 'Headpat'],
      ['belly_pet', '摸肚皮', 'Belly Pet'],
      ['tail_pet', 'rua尾巴', 'Tail Pet'],
      ['cuteFists', '双拳卖萌事件', 'Cute Fists Event'],
      ['pounce', '扑鼠标', 'Cursor Pounce'],
      ['dizzy', '转晕晕', 'Dizzy'],
      ['bugSwat', '拍Bug', 'Bug Swat'],
      ['fishFeast', '星光鱼盛宴', 'Starlight Fish Feast'],
      ['entrance', '入场动画', 'Entrance'],
      ['goodnight', '晚安仪式', 'Goodnight Ritual'],
    ];
    const seenEv = new Set();
    for (const [ek, zh, en] of coreEvents) {
      seenEv.add(ek);
      out.push({ id: `event:${ek}`, category: 'event', group: 'events', groupLabelZh: '互动与事件', groupLabelEn: 'Events & Interactions', labelZh: zh, labelEn: en, available: true });
    }
    for (const ek of Object.keys(ACTION_FRAME_FOR_EVENT)) {
      if (seenEv.has(ek)) continue;
      out.push({ id: `event:${ek}`, category: 'event', group: 'events', groupLabelZh: '互动与事件', groupLabelEn: 'Events & Interactions', labelZh: ek, labelEn: ek, archetype: ACTION_FRAME_FOR_EVENT[ek], available: true });
    }
    const roamList = (ACTION_TRANSITIONS && Array.isArray(ACTION_TRANSITIONS.roamActions))
      ? ACTION_TRANSITIONS.roamActions
      : ROAM_ACTION_SPECS;
    for (const rm of roamList) {
      const avail = !entry?.roamFrames || Boolean(entry.roamFrames[rm.id]);
      out.push({ id: `roam:${rm.id}`, category: 'roam', group: 'roam', groupLabelZh: '漫游状态', groupLabelEn: 'Roam States', labelZh: rm.labelZh || rm.id, labelEn: rm.labelEn || rm.id, archetype: rm.category || '', available: avail });
    }
    for (const ex of ['auto', 'happy', 'blink', 'cozy']) {
      out.push({ id: `expr:${ex}`, category: 'meta', group: 'meta', groupLabelZh: '表情/场景/换装', groupLabelEn: 'Expr / Scene / Outfit', labelZh: `表情: ${ex}`, labelEn: `Expr: ${ex}`, available: true });
    }
    for (const sc of ['auto', 'academic', 'turbo', 'night', 'comfort', 'casual']) {
      out.push({ id: `scene:${sc}`, category: 'meta', group: 'meta', groupLabelZh: '表情/场景/换装', groupLabelEn: 'Expr / Scene / Outfit', labelZh: `场景: ${sc}`, labelEn: `Scene: ${sc}`, available: true });
    }
    for (const ofId of ['starry-dress', 'starry-jk']) {
      out.push({ id: `outfit:${ofId}`, category: 'meta', group: 'meta', groupLabelZh: '表情/场景/换装', groupLabelEn: 'Expr / Scene / Outfit', labelZh: `换装: ${ofId}`, labelEn: `Outfit: ${ofId}`, available: true });
    }
    return out;
  }

  function applyDebugSingleAction(fullId, opts = {}) {
    if (isOwnerMachine !== true) return false;
    const raw = String(fullId || '');
    const sepIdx = raw.indexOf(':');
    const kind = sepIdx >= 0 ? raw.slice(0, sepIdx) : 'pose';
    const id = sepIdx >= 0 ? raw.slice(sepIdx + 1) : raw;
    sim.debugPreview.active = true;
    if (!opts.fromAb) sim.debugPreview.abState = null;
    sim.lastActivityAt = sim.t;
    if (kind === 'rig' || kind === 'desk') {
      if (sim.roamPhase !== 'none') retreatComposerRoam(true);
      sim.debugPreview.forcePoseKey = null;
      sim.idleAction = 'none';
      sim.eventPoseUntil = -10;
      sim.debugPreview.forceRigPose = (id === 'idle') ? null : id;
      if (id === 'idle') {
        sim.cuteFistsUntil = -10;
        sim.lastMouseWaveT = -10;
      }
      return true;
    }
    if (kind === 'pose') {
      if (sim.roamPhase !== 'none') retreatComposerRoam(true);
      sim.debugPreview.forceRigPose = null;
      sim.debugPreview.forcePoseKey = id;
      return true;
    }
    if (kind === 'idle') {
      if (sim.roamPhase !== 'none') retreatComposerRoam(true);
      sim.debugPreview.forceRigPose = null;
      sim.debugPreview.forcePoseKey = null;
      triggerIdleAction(id, { fromPreview: true });
      return true;
    }
    if (kind === 'event') {
      if (sim.roamPhase !== 'none') retreatComposerRoam(true);
      sim.debugPreview.forceRigPose = null;
      sim.debugPreview.forcePoseKey = null;
      if (id === 'headpat') triggerHeadpat();
      else if (id === 'belly_pet') triggerBellyPet();
      else if (id === 'tail_pet') triggerTailPet();
      else if (id === 'cuteFists') triggerCuteFistPose(3.2);
      else if (id === 'pounce') triggerCursorPounce('left');
      else if (id === 'dizzy') triggerCursorDizzy();
      else if (id === 'bugSwat') triggerBugSwat();
      else if (id === 'fishFeast') triggerStarlightFishFeast(20);
      else if (id === 'entrance') startEntrance();
      else if (id === 'goodnight') startGoodnightRitual(sim.goodnightSummary);
      else triggerEventPose(id, 3.0);
      return true;
    }
    if (kind === 'roam') {
      sim.debugPreview.forceRigPose = null;
      sim.debugPreview.forcePoseKey = null;
      if (id === 'roam_pickup') {
        triggerComposerRoam(true, 'Starlight');
      } else if (id === 'roam_walk-a' || id === 'roam_walk-b') {
        triggerDeskIdleRoam('roam_inspect');
      } else {
        triggerDeskIdleRoam(id);
      }
      return true;
    }
    if (kind === 'expr') {
      // Purely in-memory during debug preview (never persisted!)
      sim.expressionOverride = id;
      return true;
    }
    if (kind === 'scene') {
      sim.debugPreview.forceScene = id === 'auto' ? null : id;
      sim.activeScene = id === 'auto' ? 'casual' : id;
      return true;
    }
    if (kind === 'outfit') {
      void setOutfit(id, { persist: false, announce: true });
      return true;
    }
    return false;
  }

  function playDebugAction(fullId) {
    return applyDebugSingleAction(fullId, { fromAb: false });
  }

  function playDebugTransition(fromId, toId, dwellMs = 800) {
    if (isOwnerMachine !== true) return false;
    sim.debugPreview.active = true;
    const dwellSec = clamp((Number(dwellMs) || 800) / 1000, 0.15, 5.0);
    sim.debugPreview.abState = { fromId, toId, dwellSec, elapsed: 0, stage: 'dwell_a' };
    applyDebugSingleAction(fromId, { fromAb: true });
    return true;
  }

  function setDebugTimeScale(sp) {
    if (isOwnerMachine !== true) return 1;
    const val = clamp(Number(sp) || 1, 0.25, 2.0);
    sim.debugPreview.active = true;
    sim.debugPreview.timeScale = val;
    return val;
  }

  function resetDebugPreview() {
    sim.debugPreview.active = false;
    sim.debugPreview.timeScale = 1;
    sim.debugPreview.forcePoseKey = null;
    sim.debugPreview.forceRigPose = null;
    sim.debugPreview.forceScene = null;
    sim.debugPreview.abState = null;
    sim.expressionOverride = state.expressionOverride || 'auto';
    sim.eventPoseUntil = -10;
    sim.idleAction = 'none';
    if (sim.roamPhase !== 'none') retreatComposerRoam(true);
    return true;
  }

  function getDebugTelemetry() {
    const pt = sim.poseTrans || {};
    const cft = sim.cuteFistsTrans || {};
    const et = sim.exprTrans || {};
    const ot = sim.outfitTrans || {};
    const ab = sim.debugPreview?.abState;
    let phase = 'idle';
    let fromId = pt.fromId || null;
    let toId = pt.toId || null;
    let progress = 0;
    if (ot.phase && ot.phase !== 'idle') {
      phase = `outfit:${ot.phase}`;
      fromId = state.outfit;
      toId = ot.targetOutfit;
      const tot = Math.max(0.02, (ot.antSec || 0.115) + (ot.overSec || 0.165));
      progress = ot.phase === 'anticipation' ? (ot.elapsed / tot) : (((ot.antSec || 0.115) + ot.elapsed) / tot);
    } else if (pt.phase && pt.phase !== 'idle') {
      phase = pt.phase;
      const tot = Math.max(0.02, (pt.antSec || 0.1) + (pt.overSec || 0.18));
      progress = pt.phase === 'anticipation' ? (pt.elapsed / tot) : (((pt.antSec || 0.1) + pt.elapsed) / tot);
    } else if (cft.phase && cft.phase !== 'idle') {
      phase = cft.phase;
      fromId = cft.target ? 'torso_body' : 'pose_cute_fists';
      toId = cft.target ? 'pose_cute_fists' : 'torso_body';
      const tot = Math.max(0.02, (cft.antSec || 0.09) + (cft.overSec || 0.19));
      progress = cft.phase === 'anticipation' ? (cft.elapsed / tot) : (((cft.antSec || 0.09) + cft.elapsed) / tot);
    } else if (et.phase && et.phase !== 'idle') {
      phase = et.phase;
      fromId = sim.currentV6BaseExpr || 'neutral';
      toId = et.target || 'neutral';
      const tot = Math.max(0.02, (et.closeSec || 0.05) + (et.openSec || 0.09));
      progress = et.phase === 'closing' ? (et.elapsed / tot) : (((et.closeSec || 0.05) + et.elapsed) / tot);
    } else if (ab && ab.stage === 'dwell_a') {
      phase = 'dwell';
      fromId = ab.fromId;
      toId = ab.toId;
      progress = clamp(ab.elapsed / Math.max(0.05, ab.dwellSec), 0, 1);
    }
    return {
      outfit: state.outfit,
      framing: state.framing,
      activeAction: sim.activeActionPoseKey || (sim.cuteFistsActive ? 'pose_cute_fists' : (sim.roamPhase !== 'none' ? sim.roamPhase : (sim.idleAction !== 'none' ? sim.idleAction : 'idle'))),
      transitionPhase: phase,
      fromId,
      toId,
      progress: clamp(progress, 0, 1),
      timeScale: (isOwnerMachine === true && sim.debugPreview?.active) ? Number(sim.debugPreview.timeScale || 1) : 1,
    };
  }

  async function hydrateLastRunUsage() {
    if (!hasApiBridge()) return;
    try {
      const res = await apiFetch('/api/powertools-usage', { method: 'GET' });
      if (!res || !res.ok) return;
      const data = await res.json();
      if (data && typeof data === 'object') {
        latestLastRunUsage = data;
        renderQuotaRing();
        if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
      }
    } catch (err) {
      logSwallowed('hydrateLastRunUsage', err);
    }
  }

  async function verifyOwnerMachine() {
    if (!BOOT_IS_OWNER_MACHINE || !hasApiBridge()) return false;
    try {
      const res = await apiFetch('/api/state', { method: 'GET' });
      if (!res || !res.ok) return false;
      const data = await res.json();
      if (data && data.lastRunUsage && typeof data.lastRunUsage === 'object') {
        latestLastRunUsage = data.lastRunUsage;
        renderQuotaRing();
      }
      if (data && data.isOwnerMachine === true) {
        isOwnerMachine = true;
        if (!_part_debug && globalThis.__GeminiCatOverlayParts && typeof globalThis.__GeminiCatOverlayParts.createDebugUi === 'function') {
          _part_debug = globalThis.__GeminiCatOverlayParts.createDebugUi(overlayUiCtx);
        }
        if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
        return true;
      }
    } catch (err) {
      logSwallowed('verifyOwnerMachine', err);
    }
    isOwnerMachine = false;
    return false;
  }

  function cancelIdleAction() {
    if (sim.idleAction !== 'none') sim.idleAction = 'none';
  }
  function triggerEventPose(eventKey, durSec = 2.6) {
    const pose = ACTION_FRAME_FOR_EVENT[String(eventKey || '')];
    if (!pose) return null;
    sim.eventPoseKey = pose;
    sim.eventPoseUntil = Math.max(sim.eventPoseUntil || -10, sim.t + Math.max(0.8, Number(durSec) || 2.6));
    return pose;
  }
  function triggerHeadpat() {
    sim.lastActivityAt = sim.t; cancelIdleAction(); triggerEventPose('headpat', 2.5);
    sim.headpatUntil = sim.happyUntil = sim.t + 2.4;
    sim.headpatFxStart = sim.t;
    sim.ahogeSpring.vel -= 140; sim.lockLSpring.vel += 60; sim.lockRSpring.vel -= 60;
    triggerSquashImpulse(-1.15);
    spawnSparkles(ANCHOR_HEAD[0] - 26, ANCHOR_HEAD[1] - 18, 4, 42, 'heart');
    spawnSparkles(ANCHOR_HEAD[0] + 26, ANCHOR_HEAD[1] - 18, 4, 42, 'heart');
    playSoftSfx('purr');
    setWhisper(pickAgeQuote('headpat'), 2.8, 'happy');
  }
  function triggerBellyPet() {
    sim.lastActivityAt = sim.t; cancelIdleAction(); triggerEventPose('belly_pet', 2.6);
    sim.bellyPetUntil = sim.t + 2.5;
    sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.2);
    sim.bellySpring.vel += 180;
    sim.sitBounceSpring.vel -= 75;
    sim.tailSpring.vel += 110;
    sim.ahogeSpring.vel -= 85;
    triggerSquashImpulse(-1.35);
    const [bx0, by0, bx1, by1] = BELLY_REGION;
    spawnSparkles(((bx0 + bx1) * 0.5) * 1024, ((by0 + by1) * 0.5) * 1024, 8, 44);
    playSoftSfx('purr');
    setWhisper(pickAgeQuote('bellyPet'), 3.0, 'happy');
  }
  function triggerTailPet() {
    sim.lastActivityAt = sim.t; cancelIdleAction(); triggerEventPose('tail_pet', 2.5);
    sim.tailSpring.vel += 220;
    sim.tailPetUntil = sim.t + 2.4;
    sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.8);
    sim.ahogeSpring.vel -= 95;
    sim.twitchStart = sim.t;
    sim.twitchSide = 'right';
    sim.nextTwitchAt = Math.max(sim.nextTwitchAt, sim.t + 1.5);
    triggerSquashImpulse(-0.95);
    spawnSparkles(ANCHOR_TAIL[0], ANCHOR_TAIL[1], 7, 44);
    playSoftSfx('purr');
    setWhisper(pickAgeQuote('tailPet'), 3.0, 'happy');
  }
  function triggerCuteFistPose(durSec = 3.2) {
    if (sim.asleepInCorner || state.squeezed) return false;
    if (sim.entranceActive) skipEntrance();
    if (sim.roamPhase !== 'none') retreatComposerRoam(true);
    sim.lastActivityAt = sim.t;
    cancelIdleAction();
    const dur = clamp(Number(durSec) || 3.2, 1.2, 6.0);
    sim.cuteFistsUntil = sim.t + dur;
    sim.happyUntil = Math.max(sim.happyUntil, sim.t + dur);
    sim.sitBounceSpring.vel -= 95;
    sim.ahogeSpring.vel -= 105;
    sim.tailSpring.vel += 120;
    triggerSquashImpulse(-1.25);
    spawnSparkles(NECK_ANCHOR[0] - 85, NECK_ANCHOR[1] - 30, 4, 34, 'heart');
    spawnSparkles(NECK_ANCHOR[0] + 85, NECK_ANCHOR[1] - 30, 4, 34, 'heart');
    setWhisper(pickAgeQuote('cuteFists'), Math.max(3.0, dur), 'happy');
    return true;
  }
  function getTimeBucket() {
    const hr = new Date().getHours();
    if (hr >= 6 && hr < 12) return 'morning';
    if (hr >= 12 && hr < 18) return 'afternoon';
    if (hr >= 18 && hr < 23) return 'evening';
    return 'late_night';
  }
  function triggerIdleAction(kind = null, opts = {}) {
    const pool = IDLE_MICRO_ACTIONS;
    const cdCfg = (SHARED_RULES.idleCooldowns && typeof SHARED_RULES.idleCooldowns === 'object') ? SHARED_RULES.idleCooldowns : {};
    const lruSize = clamp(Math.round(Number(cdCfg.lruWindowSize) || 4), 2, 6);
    const defCdSec = Math.max(0, Number(cdCfg.defaultCooldownSec) || 35);
    const perActCd = (cdCfg.perActionCooldownSec && typeof cdCfg.perActionCooldownSec === 'object') ? cdCfg.perActionCooldownSec : {};
    const moodWMap = (cdCfg.moodWeights && typeof cdCfg.moodWeights === 'object') ? cdCfg.moodWeights : {};
    const minGapSec = Math.max(4, Number(cdCfg.minGapSec) || 12);
    const maxGapSec = Math.max(minGapSec + 2, Number(cdCfg.maxGapSec) || 21);
    let spec = kind && IDLE_MICRO_ACTION_BY_ID.get(kind);
    if (!spec) {
      if (opts.cyclePreview) {
        spec = pool[sim.idlePreviewIdx % pool.length];
        sim.idlePreviewIdx += 1;
      } else {
        const tod = getTimeBucket();
        const sceneMode = (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
          ? sim.debugPreview.forceScene
          : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
        const hist = Array.isArray(sim.idleHistory) ? sim.idleHistory : [];
        const lruSet = new Set(hist.slice(-lruSize));
        const usedMap = sim.idleLastUsedAt && typeof sim.idleLastUsedAt === 'object' ? sim.idleLastUsedAt : {};
        const afterLru = pool.filter((a) => !lruSet.has(a.id));
        const afterCd = afterLru.filter((a) => {
          const cd = Number(perActCd[a.id] ?? defCdSec);
          const last = Number(usedMap[a.id]);
          return !Number.isFinite(last) || (sim.t - last) >= cd;
        });
        const list = afterCd.length ? afterCd : (afterLru.length ? afterLru : pool.filter((a) => a.id !== sim.lastIdleActionKind));
        const moodKey = sim.bugPhase !== 'none' || sceneMode === 'comfort'
          ? 'comfort'
          : (sim.slouchFactor >= 0.45 || sceneMode === 'night')
            ? 'tired'
            : (sim.t < sim.happyUntil || sim.fishPhase !== 'none')
              ? 'celebrate'
              : (sceneMode === 'academic' || state.focusMode)
                ? 'focus'
                : 'neutral';
        const mWeights = moodWMap[moodKey] || {};
        const weighted = list.map((a) => {
          let w = 1.0;
          if (a.times.includes(tod)) w += 1.8;
          if (a.scenes.includes(sceneMode)) w += 1.6;
          w *= Math.max(0.25, Number(mWeights[a.id]) || 1.0);
          return { a, w };
        });
        const totW = weighted.reduce((s, x) => s + x.w, 0);
        let r = Math.random() * Math.max(0.01, totW);
        spec = weighted[0].a;
        for (const it of weighted) {
          r -= it.w;
          if (r <= 0) { spec = it.a; break; }
        }
      }
    }
    // Always clear previous outfit/stretch whisper immediately before starting the new idle action
    sim.whisperText = '';
    sim.whisperUntil = -10;
    domCache.whisper = '';
    whisperEl.classList.remove('is-on');
    sim.idleAction = spec.id;
    sim.idleActionStart = sim.t;
    sim.idleActionDur = spec.dur || 3.6;
    sim.lastIdleActionKind = spec.id;
    if (!Array.isArray(sim.idleHistory)) sim.idleHistory = [];
    sim.idleHistory = sim.idleHistory.filter((id) => id !== spec.id);
    sim.idleHistory.push(spec.id);
    if (sim.idleHistory.length > lruSize) sim.idleHistory.splice(0, sim.idleHistory.length - lruSize);
    if (!sim.idleLastUsedAt || typeof sim.idleLastUsedAt !== 'object') sim.idleLastUsedAt = {};
    sim.idleLastUsedAt[spec.id] = sim.t;
    sim.nextIdleActionAt = sim.t + sim.idleActionDur + minGapSec + Math.random() * (maxGapSec - minGapSec);
    sim.tailReleasedAt = -10;
    sim.winkSpawnedForRun = -1;
    if (spec.id !== 'peek_master') sim.winkParticles = [];
    sim.starCatchBurstAt = -10;
    sim.lookSwapTrig = false;
    sim.dazeSnapTrig = false;
    if (spec.id === 'shift_posture') {
      sim.shiftStartSlouch = Math.max(0.65, sim.slouchFactor || 0);
    }
    const canWhisper = opts.fromPreview || sim.t >= sim.whisperUntil;
    const loc = getLocale();
    if (spec.id === 'stretch_yawn' || spec.id === 'shift_posture') {
      sim.sitBounceSpring.vel -= 60;
      triggerSquashImpulse(-0.85);
    } else if (spec.id === 'ear_radar' || spec.id === 'look_around') {
      sim.ahogeSpring.vel -= 75;
      spawnSparkles(ANCHOR_HEAD[0] - 85, ANCHOR_HEAD[1] + 18, 4, 34);
    } else if (spec.id === 'play_tail') {
      sim.tailSpring.vel += 65;
    } else if (spec.id === 'catch_star' || spec.id === 'count_stars') {
      spawnSparkles(ANCHOR_HEAD[0] - 110, 48, 5, 42);
    } else if (spec.id === 'double_blink_daze') {
      sim.blinkStart = sim.t;
      sim.doubleBlinkAt = sim.t + 0.34;
    }
    if (canWhisper) {
      const msg = spec.quoteKey ? pickAgeQuote(spec.quoteKey) : (loc === 'en' ? spec.en : spec.zh);
      const tone = (spec.id === 'desk_doze' || spec.id === 'sip_milk_tea' || spec.id === 'warm_paws' || spec.id === 'double_blink_daze') ? 'cozy' : 'normal';
      if (msg) setWhisper(msg, 3.0, tone);
    }
    return spec.id;
  }
  function spawnFishCrumbs(bx, by, count = 8) {
    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * 0.5 + (Math.random() - 0.5) * Math.PI * 1.4;
      const spd = 45 + Math.random() * 75;
      sim.fishCrumbs.push({
        x: bx, y: by, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 15,
        size: 3.2 + Math.random() * 3.8, kind: i % 3 === 0 ? 'star' : 'crumb',
        pal: i % 3, rot: Math.random() * Math.PI, age: 0, dur: 0.72 + Math.random() * 0.35,
      });
    }
    if (sim.fishCrumbs.length > 36) sim.fishCrumbs.splice(0, sim.fishCrumbs.length - 36);
  }
  function syncFishFeastState(trig = true) {
    const el = sim.fishElapsed;
    if (el < 1.2) {
      sim.fishPhase = 'portal';
    } else if (el < 2.2) {
      sim.fishPhase = 'glide';
    } else if (el < 4.0) {
      sim.fishPhase = 'munch';
      const mx = NECK_ANCHOR[0], my = NECK_ANCHOR[1] - 42;
      const biteStage = el < 2.65 ? 1 : el < 3.15 ? 2 : 3;
      if (trig && biteStage > sim.fishBiteTrig) {
        sim.fishBiteTrig = biteStage;
        sim.sitBounceSpring.vel -= 70;
        sim.ahogeSpring.vel -= 65;
        spawnFishCrumbs(mx, my, 9);
        spawnSparkles(mx, my, 5, 42);
      }
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 0.5);
    } else if (el < 5.4) {
      if (trig && sim.fishPhase !== 'bloom') {
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.2);
        sim.tailSpring.vel += 160;
        spawnFishCrumbs(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 40, 12);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 10, 52);
      }
      sim.fishPhase = 'bloom';
    } else {
      sim.fishPhase = 'none';
      sim.fishElapsed = 0;
      sim.fishCrumbs = [];
    }
  }
  function triggerStarlightFishFeast(tierM = 10) {
    if (sim.asleepInCorner || state.squeezed) return;
    cancelIdleAction();
    sim.lastActivityAt = sim.t;
    sim.fishTierM = Math.max(10, Number(tierM) || 10);
    sim.fishPhase = 'portal';
    sim.fishElapsed = 0;
    sim.fishBiteTrig = 0;
    sim.fishCrumbs = [];
    sim.ahogeSpring.vel -= 110;
    spawnSparkles(NECK_ANCHOR[0] + 150, NECK_ANCHOR[1] - 135, 8, 46);
    setWhisper(t('fishFeastWhisper', { tier: sim.fishTierM }), 5.4, 'happy');
  }
  function triggerCursorPounce(side = 'left') {
    const isRight = side === 'right';
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.cuteFistsUntil = -10;
    sim.cuteFistsActive = false;
    sim.clawSlashStart = sim.t;
    sim.clawSlashSide = isRight ? 'right' : 'left';
    sim.pounceFxStart = sim.t;
    sim.pounceSide = sim.clawSlashSide;
    sim.ahogeSpring.vel -= 120;
    sim.tailSpring.vel += isRight ? 130 : -130;
    sim.chaseUntil = Math.max(sim.chaseUntil, sim.t + 1.6);
    if (sim.t - sim.lastCursorMoveT > 1.2) {
      sim.cursorTargetBx = isRight ? 820 : 196;
      sim.cursorTargetBy = 340;
    }
    sim.lockLSpring.vel += isRight ? 40 : -95;
    sim.lockRSpring.vel += isRight ? 95 : -40;
    spawnSparkles(isRight ? 740 : 284, 340, 6, 48, 'star');
    setWhisper(pickAgeQuote('cursorChase'), 2.6, 'happy');
  }
  function triggerCursorDizzy() {
    sim.lastActivityAt = sim.t; cancelIdleAction(); triggerEventPose('dizzy', 2.8);
    sim.dizzyUntil = sim.t + 3.2; sim.cursorSpinRad = sim.cursorFastSec = 0;
    sim.ahogeSpring.vel += 140; sim.lockLSpring.vel -= 90; sim.lockRSpring.vel += 90;
    spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] - 18, 6, 44);
    setWhisper(t('dizzyWhisper'), 3.2, 'normal');
  }
  function triggerBugSwat() {
    const [bx, by] = activeGeom.bugHome || [232, 646];
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.bugPhase = 'spot'; sim.bugElapsed = sim.bugProgress = 0;
    sim.bugX = bx; sim.bugY = by; sim.bugSlapTrig = sim.bugWinTrig = false;
    sim.ahogeSpring.vel -= 120;
    setWhisper(t('bugSpotWhisper'), 2.2, 'normal');
  }
  function startGoodnightRitual(summary) {
    cancelIdleAction();
    if (sim.roamPhase !== 'none') retreatComposerRoam(true);
    if (sim.asleepInCorner) { sim.asleepInCorner = false; resizeCanvas(); }
    sim.goodnightSummary = summary || sim.goodnightSummary || { taskCount: 0, totalTokens: 0, totalCostUsd: 0 };
    sim.goodnightElapsed = 0; sim.goodnightPhase = 'recap'; sim.goodnightAlpha = 1; sim.goodnightWaveWhispered = false;
    toggleStatsPopover(false);
    setWhisper(t('goodnightRecapWhisper', { tasks: sim.goodnightSummary.taskCount || 0 }), 2.4, 'happy');
  }
  function wakeFromGoodnight() {
    sim.asleepInCorner = false; sim.goodnightPhase = 'none'; sim.goodnightAlpha = 1;
    triggerEventPose('goodnight_wake', 2.4);
    setWhisper(t('goodnightWakeWhisper'), 2.6, 'happy');
    resizeCanvas();
  }

  function triggerHandTap(side) {
    const isR = side === 'right';
    if (isR) {
      sim.rightTapPulse = 1;
      sim.rightTapHoldUntil = Math.max(sim.rightTapHoldUntil, sim.t + TAP_HOLD_SEC);
    } else {
      sim.leftTapPulse = 1;
      sim.leftTapHoldUntil = Math.max(sim.leftTapHoldUntil, sim.t + TAP_HOLD_SEC);
    }
    const ha = isR ? ANCHOR_RH : ANCHOR_LH;
    spawnSparkles(ha[0], ha[1], 3, 34);
  }

  function clearLocalPressedKeys() {
    mouseHeldDeskKey = null;
    localKeyDownAt.clear();
    if (sim.pressedLocal.size > 0) {
      sim.pressedLocal.clear();
      syncPressedKeys(false, false);
    }
  }

  const isCpmKeyCode = (code) => /^(?:Key[A-Z]|Digit[0-9]|Space)$/.test(code);
  function updateCpmMetrics() {
    const cpmCfg = (SHARED_RULES.cpm && typeof SHARED_RULES.cpm === 'object') ? SHARED_RULES.cpm : {};
    const winSec = Number(cpmCfg.windowSec) || 10.0;
    const minSpan = Number(cpmCfg.minSpanSec) || 2.0;
    const decayStart = Number(cpmCfg.decayStartSec) || 3.0;
    const decayDur = Number(cpmCfg.decayDurSec) || 3.5;
    sim.cpmTimestamps = sim.cpmTimestamps.filter((ts) => ts >= sim.t - winSec);
    sim.recentKeySeq = sim.recentKeySeq.filter((it) => it.t >= sim.t - 8.0);
    if (sim.cpmTimestamps.length === 0) {
      sim.currentCpm = 0;
    } else {
      const oldest = sim.cpmTimestamps[0];
      const newest = sim.cpmTimestamps[sim.cpmTimestamps.length - 1];
      const idleAfter = sim.t - newest;
      const spanSec = clamp(Math.max(sim.t - oldest, minSpan), minSpan, winSec);
      const rawCpm = Math.round(sim.cpmTimestamps.length * (60 / spanSec));
      if (idleAfter <= decayStart) {
        sim.currentCpm = rawCpm;
      } else {
        const decay = clamp(1 - (idleAfter - decayStart) / Math.max(0.1, decayDur), 0, 1);
        sim.currentCpm = Math.round(rawCpm * decay);
      }
      if (sim.currentCpm > sim.peakCpm) sim.peakCpm = sim.currentCpm;
    }
    if (sim.t - sim.lastKeyDownT > 2.5) sim.streakCount = 0;
  }
  function cpmToWpm(cpm) {
    return Math.round(Math.max(0, Number(cpm) || 0) / Math.max(1, Number(SHARED_RULES.wpmCharsPerWord) || 5));
  }
  function getSpeedUnit() {
    return state && state.speedUnit === 'cpm' ? 'cpm' : 'wpm';
  }
  function formatSpeedValue(cpm, unit = getSpeedUnit()) {
    const val = unit === 'cpm' ? Math.round(Math.max(0, Number(cpm) || 0)) : cpmToWpm(cpm);
    return `${val} ${unit.toUpperCase()}`;
  }
  function toggleSpeedUnit() {
    const next = getSpeedUnit() === 'wpm' ? 'cpm' : 'wpm';
    saveState({ speedUnit: next });
    domCache.cpmText = '';
    domCache.lastStaticLocale = '';
    domCache.gnKey = '';
    statsDirty = true;
    syncStaticLocale();
    if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    renderFrame();
    return next;
  }

  function pickSpaceHandSide(spaceCode = 'Space') {
    let hasLeftOther = false;
    let hasRightOther = false;
    for (const kc of sim.pressedExtended) {
      if (kc === spaceCode) continue;
      const km = DESK_KEY_BY_CODE.get(kc);
      if (!km) continue;
      if (km.side === 'left') hasLeftOther = true;
      else if (km.side === 'right') hasRightOther = true;
    }
    if (hasRightOther && !hasLeftOther) sim.spaceActiveSide = 'left';
    else if (hasLeftOther && !hasRightOther) sim.spaceActiveSide = 'right';
    else {
      sim.spaceHandToggle = !sim.spaceHandToggle;
      sim.spaceActiveSide = sim.spaceHandToggle ? 'right' : 'left';
    }
    return sim.spaceActiveSide;
  }

  function syncPressedKeys(fromRemote = false, allowStroke = true) {
    const merged = new Set([...sim.pressedLocal, ...sim.pressedRemote]);
    for (const c of sim.pressedExtended) {
      if (!merged.has(c)) sim.pressedExtended.delete(c);
    }
    for (const c of merged) {
      if (sim.pressedExtended.has(c)) continue;
      sim.pressedExtended.add(c);
      cancelIdleAction();
      const m = DESK_KEY_BY_CODE.get(c);
      if (!m) continue;
      if (fromRemote && document.hasFocus()) {
        const lastT = lastLocalKeyAt.get(c) || 0;
        if (performance.now() - lastT > 220) {
          lastRemoteKeyAt.set(c, performance.now());
          recordTypedKey(c);
          if (/^Key[A-Z]$/.test(c)) recordTypedChar(c.slice(3).toLowerCase());
        }
      }
      sim.totalPresses += 1; sim.lastActivityAt = sim.t;
      sim.keyGlows.set(c, 1);
      sim.keyRipples.push({ u: m.u + m.uw * 0.5, v: m.v + m.vh * 0.5, age: 0, dur: 0.46, side: m.side });
      if (sim.keyRipples.length > 18) sim.keyRipples.shift();
      if (sim.roamPhase !== 'none' && !['return_chair', 'return_crawl_down', 'return_turn_hold', 'return_walk', 'return_enter'].includes(sim.roamPhase)) {
        if (sim.t - sim.roamBurstWindowStart > 1.8) {
          sim.roamBurstWindowStart = sim.t;
          sim.roamBurstKeys = 1;
        } else {
          sim.roamBurstKeys += 1;
        }
        if (sim.roamBurstKeys >= 3) retreatComposerRoam();
      }
      let activeSide;
      if (m.side === 'space') {
        activeSide = pickSpaceHandSide(c);
      } else {
        activeSide = m.side === 'right' ? 'right' : 'left';
      }
      triggerHandTap(activeSide);
      sim.lastTypingAt = sim.t;
      sim.lastTypedSide = activeSide;
      sim.lastTypedKeyBySide[activeSide] = c;
      if (activeSide === 'right') sim.rightTypingBusyAt = sim.t;
      else sim.leftTypingBusyAt = sim.t;
      sim.proximityChaseUntil = -10;
      sim.keyBubbles.push({ code: c, label: m.label, side: m.side, startT: sim.t, dur: 1.4 });
      if (sim.keyBubbles.length > 6) sim.keyBubbles.shift();

      if (allowStroke) {
        const remoteCoveredByLocal = fromRemote && document.hasFocus() && (performance.now() - (lastLocalKeyAt.get(c) || 0) <= 220);
        if (!remoteCoveredByLocal) {
          sim.keyPressTimestamps.push(sim.t);
          sim.recentKeySeq.push({ code: c, t: sim.t });
          if (isCpmKeyCode(c)) sim.cpmTimestamps.push(sim.t);
          sim.streakCount = sim.t - sim.lastKeyDownT <= 0.75 ? sim.streakCount + 1 : 1;
          sim.lastKeyDownT = sim.t;
          sim.idleSlouchSec = 0;
          sim.slouchFactor = 0;
          updateCpmMetrics();
          const burstMinCpm = Number(SHARED_RULES.cpm?.burstThresholdCpm) || 275;
          if (sim.recentKeySeq.length >= 16 && sim.currentCpm >= burstMinCpm && sim.t - sim.lastStreakWhisperT > 12) {
            const counts = new Map();
            let maxFreq = 0;
            for (const it of sim.recentKeySeq) {
              const n = (counts.get(it.code) || 0) + 1;
              counts.set(it.code, n);
              if (n > maxFreq) maxFreq = n;
            }
            const distinctCount = counts.size;
            const maxCodeShare = maxFreq / sim.recentKeySeq.length;
            if (distinctCount >= 5 && maxCodeShare < 0.50) {
              sim.lastStreakWhisperT = sim.t;
              sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.8);
              setWhisper(pickAgeQuote('typingBurst'), 2.6, 'happy');
            }
          }
        }
      }
    }
    sim.leftDown = Array.from(sim.pressedExtended).some((c) => { const m = DESK_KEY_BY_CODE.get(c); return m && (m.side === 'left' || (m.side === 'space' && sim.spaceActiveSide === 'left')); });
    sim.rightDown = Array.from(sim.pressedExtended).some((c) => { const m = DESK_KEY_BY_CODE.get(c); return m && (m.side === 'right' || (m.side === 'space' && sim.spaceActiveSide === 'right')); });
  }

  // Persistent Todo Suppression + Lightweight Token Whisper (v0.9.0)
  let lastTaskEvent = INITIAL_EVENT, lastTaskCompletedAt = null;
  function getEventTotalTokens(ev) {
    if (!ev || typeof ev !== 'object') return 0;
    const explicit = Number(ev.totalTokens);
    if (explicit > 0) return explicit;
    return (Number(ev.inputTokens) || 0) + (Number(ev.cacheReadTokens) || 0) + (Number(ev.outputTokens) || 0);
  }
  function announceTaskComplete(ev) {
    if (!ev || typeof ev !== 'object') return;
    lastTaskEvent = ev;
    if (Array.isArray(ev.incompleteTasks)) {
      syncIncompleteTasks(ev.incompleteTasks, { autoOpen: !state.focusMode });
    }
    if (state.focusMode || sim.asleepInCorner || state.squeezed) return;
    if (todoBubbleOpen && state.incompleteTasks.length > 0) {
      sim.whisperText = '';
      sim.whisperUntil = -10;
      renderTodoBubble();
      return;
    }
    const tot = getEventTotalTokens(ev);
    const dur = formatDurationMs(ev.durationMs || 0).replace(/ /g, '\u00A0');
    if (isErrorTaskEvent(ev)) {
      triggerBugSwat();
      triggerEventPose('error_comfort', 5.2);
      const customErr = pickOwnerCustomLine('errorComfort', { tokens: formatCompactTokens(tot) });
      setWhisper(customErr || t('taskErrorWhisper', { tokens: formatCompactTokens(tot) }), 7.5, 'cozy');
    } else {
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.6);
      triggerEventPose('task_complete', 3.4);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 8, 50);
      setWhisper(pickAgeQuote('taskComplete', { tokens: formatCompactTokens(tot), dur }), 7.5, 'happy');
    }
  }

  // Antigravity Welcome Greeting Catgirl Override
  const WELCOME_HEY_RE = /^(?:Hey|Hi)\s+([^,\n!?]+?),\s*what should we build today\??$/i;
  const WELCOME_BACK_RE = /^Welcome(?:\s+back)?,\s*([^,\n!?]+?)[.!]*$/i;
  const WELCOME_ZH_RE = /^(?:嘿|你好)\s*([^，,\n！？!?]+?)[，,]\s*(?:今天想构建什么|今天我们做什么)[？?]?$/;
  let welcomeObserver = null;
  let applyingWelcomePatch = false;
  let welcomeTimer = 0;

  function formatCatgirlWelcome(userName) {
    const loc = getLocale();
    const isAdultSkin = (activeManifest?.skin || state.skin) === 'grown-adult';
    const rawAge = (sim && sim.milestone && sim.milestone.age) || '9-10';
    const age = isAdultSkin && rawAge === '9-10' ? '16' : rawAge;
    const name = String(userName || '').trim();
    const customWelcome = pickOwnerCustomLine('welcome', { name });
    if (customWelcome) {
      if (!name || customWelcome.includes(name)) return customWelcome;
      return loc === 'zh' ? `${name}，${customWelcome}` : `${customWelcome}`;
    }
    if (loc === 'zh') {
      if (age === '9-10') return `喵呜~ ${name} 主人回来啦！今天要一起造什么闪闪发光的东西呀？✨`;
      if (age === '16') return `嘿 ${name}，星穹猫娘待命完毕！今天我们一起构建什么好东西呢喵~ ✦`;
      return `欢迎回来，${name}。今天想一起构建什么作品呢？我会一直陪着你的喵 ♡`;
    }
    if (age === '9-10') return `Meow~ Welcome back, ${name}! What sparkly thing are we building today? ✨`;
    if (age === '16') return `Hey ${name}, Starlight Neko reporting in! What should we build together today? ✦`;
    return `Welcome back, ${name}. What shall we craft together today? I'm right by your side~ ♡`;
  }

  function restoreWelcomeGreetings() {
    applyingWelcomePatch = true;
    try {
      for (const el of document.querySelectorAll('[data-gcp-orig-welcome]')) {
        const orig = el.dataset.gcpOrigWelcome;
        if (typeof orig === 'string' && el.textContent !== orig) {
          el.textContent = orig;
        }
        delete el.dataset.gcpOrigWelcome;
        delete el.dataset.gcpCatgirlWelcome;
      }
    } finally {
      applyingWelcomePatch = false;
    }
  }

  function scanAndApplyWelcomeGreetings() {
    if (applyingWelcomePatch) return;
    if (state.catgirlWelcome === false) {
      restoreWelcomeGreetings();
      return;
    }
    applyingWelcomePatch = true;
    try {
      let checked = 0;
      let matchedAny = false;
      const tryMatchNodes = (selector, limit) => {
        const nodes = document.querySelectorAll(selector);
        for (const el of nodes) {
          if (!el || hostEl.contains(el) || el.children.length > 0) continue;
          if (++checked > limit) break;
          const orig = el.dataset.gcpOrigWelcome;
          const raw = typeof orig === 'string' ? orig : String(el.textContent || '').trim();
          if (!raw || raw.length > 140) continue;
          const m = raw.match(WELCOME_HEY_RE) || raw.match(WELCOME_BACK_RE) || raw.match(WELCOME_ZH_RE);
          if (!m) continue;
          matchedAny = true;
          if (!orig) el.dataset.gcpOrigWelcome = raw;
          el.dataset.gcpCatgirlWelcome = '1';
          const nextText = formatCatgirlWelcome(m[1]);
          if (el.textContent !== nextText) el.textContent = nextText;
        }
      };
      tryMatchNodes('h1,h2,h3,[role="heading"],[class*="welcome"],[class*="greeting"],[class*="hero"]', 160);
      if (!matchedAny) {
        tryMatchNodes('p,span,div', 220);
      }
    } catch (err) { logSwallowed('welcomePatch', err); } finally {
      applyingWelcomePatch = false;
    }
  }

  function installWelcomeGreetingObserver() {
    if (welcomeObserver) { welcomeObserver.disconnect(); welcomeObserver = null; }
    if (state.catgirlWelcome === false) {
      restoreWelcomeGreetings();
      return;
    }
    scanAndApplyWelcomeGreetings();
    if (typeof MutationObserver !== 'function') return;
    const targetRoot = document.body || document.documentElement;
    if (!targetRoot) return;
    welcomeObserver = new MutationObserver((mutations) => {
      if (applyingWelcomePatch || state.catgirlWelcome === false || document.hidden) return;
      let relevant = false;
      for (let mi = 0; mi < mutations.length; mi++) {
        const m = mutations[mi];
        if (!m.target || hostEl.contains(m.target) || !m.addedNodes || !m.addedNodes.length) continue;
        for (let ni = 0; ni < m.addedNodes.length; ni++) {
          const n = m.addedNodes[ni];
          if (n && n.nodeType === 1) { relevant = true; break; }
        }
        if (relevant) break;
      }
      if (!relevant) return;
      if (welcomeTimer) clearTimeout(welcomeTimer);
      welcomeTimer = setTimeout(() => { welcomeTimer = 0; if (!document.hidden) scanAndApplyWelcomeGreetings(); }, 1200);
    });
    welcomeObserver.observe(targetRoot, { childList: true, subtree: true });
  }

  // Composer Roaming & Plucked Word Play
  const STOP_WORDS = new Set([
    '的', '了', '是', '在', '我', '你', '他', '她', '它', '这', '那', '吗', '呢', '吧', '啊', '和', '与', '或',
    '把', '被', '给', '让', '就', '也', '都', '很', '不', '有', '没', '要', '会', '能', '去', '来', '做', '用',
    '从', '到', '对', '为', '以', '个', '中', '上', '下', '里',
    'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'have', 'has', 'had', 'not', 'but', 'are', 'was', 'were', 'you', 'your', 'can', 'will', 'just', 'use',
  ]);
  const overlayStageCtx = {
    get root() { return root; },
    get ANCHOR_HEAD() { return ANCHOR_HEAD; },
    get ARM_KINEMATICS() { return ARM_KINEMATICS; },
    get CENTER_KEY_CODES() { return CENTER_KEY_CODES; },
    get DESK_KB_QUAD() { return DESK_KB_QUAD; },
    get DESK_KEYS() { return DESK_KEYS; },
    get DESK_KEY_BY_CODE() { return DESK_KEY_BY_CODE; },
    get FINGER_BASE_R() { return FINGER_BASE_R; },
    get FINGER_MAX_LEN() { return FINGER_MAX_LEN; },
    get FINGER_TIP_R() { return FINGER_TIP_R; },
    get HIP_ANCHOR() { return HIP_ANCHOR; },
    get HOME_FINGER_KEYS() { return HOME_FINGER_KEYS; },
    get HOST_ID() { return HOST_ID; },
    get IRIS_MAX() { return IRIS_MAX; },
    get KEY_FINGER_MAP() { return KEY_FINGER_MAP; },
    get NECK_ANCHOR() { return NECK_ANCHOR; },
    get PALM_LOCAL_REST_Y() { return PALM_LOCAL_REST_Y; },
    get PEEK_CENTER_X() { return PEEK_CENTER_X; },
    get PEEK_ORIGIN_Y() { return PEEK_ORIGIN_Y; },
    get PEEK_SPAN() { return PEEK_SPAN; },
    get PIVOTS() { return PIVOTS; },
    get PRIMARY_CENTER_KEYS() { return PRIMARY_CENTER_KEYS; },
    get REACH_PAD_BOT() { return REACH_PAD_BOT; },
    get REACH_PAD_TOP() { return REACH_PAD_TOP; },
    get REACH_PAD_X() { return REACH_PAD_X; },
    get ROAM_BOX_SIZE() { return ROAM_BOX_SIZE; },
    get SKIN_INK() { return SKIN_INK; },
    get STOP_WORDS() { return STOP_WORDS; },
    get activeGeom() { return activeGeom; },
    get activeLayers() { return activeLayers; },
    get activeManifest() { return activeManifest; },
    get atlasImg() { return atlasImg; },
    get atlasLoaded() { return atlasLoaded; },
    bilerpQuad: (...args) => bilerpQuad(...args),
    get bugBeetleProp() { return bugBeetleProp; },
    get fxPouncePawProp() { return fxPouncePawProp; },
    get fxHeartProp() { return fxHeartProp; },
    get fxSparkleProp() { return fxSparkleProp; },
    get clamp() { return clamp; },
    get deskMouseProp() { return deskMouseProp; },
    drawBox: (...args) => drawBox(...args),
    drawCrystalStar: (...args) => drawCrystalStar(...args),
    drawStarlightMilkTeaCup: (...args) => drawStarlightMilkTeaCup(...args),
    get easeInOutCubic() { return easeInOutCubic; },
    get easeOutCubic() { return easeOutCubic; },
    getCatchStarStagePos: (...args) => getCatchStarStagePos(...args),
    get getKbBounds() { return _part_hands.getKbBounds; },
    get getLocale() { return getLocale; },
    get glRig() { return glRig; },
    get hasFullRoamSprites() { return hasFullRoamSprites; },
    get hostEl() { return hostEl; },
    get isCompactPerchActive() { return () => false; },
    isHybridV6Manifest: (...args) => isHybridV6Manifest(...args),
    get isSmallScaleSimplified() { return isSmallScaleSimplified; },
    get kbOverlayCanvas() { return kbOverlayCanvas; },
    get kbOverlayCtx() { return kbOverlayCtx; },
    get lastKbOverlayOn() { return lastKbOverlayOn; },
    set lastKbOverlayOn(v) { lastKbOverlayOn = v; },
    get lastKbOverlaySig() { return lastKbOverlaySig; },
    set lastKbOverlaySig(v) { lastKbOverlaySig = v; },
    get lerp() { return lerp; },
    logSwallowed: (...args) => logSwallowed(...args),
    pickAgeQuote: (...args) => pickAgeQuote(...args),
    polyPath: (...args) => polyPath(...args),
    get reachCanvas() { return reachCanvas; },
    get roamWrap() { return roamWrap; },
    selectActiveV6Expr: (...args) => selectActiveV6Expr(...args),
    get sim() { return sim; },
    skipEntrance: (...args) => skipEntrance(...args),
    get smoothStep() { return smoothStep; },
    get stageWrap() { return stageWrap; },
    get topRailEl() { return topRailEl; },
    get starFishProp() { return starFishProp; },
    get state() { return state; },
    get statsOpen() { return statsOpen; },
    toggleStatsPopover: (...args) => toggleStatsPopover(...args),
    ROAM_ACTION_SPECS,
    ACTION_TRANSITIONS,
    SHARED_RULES,
    get typingStats() { return typingStats; },
    sampleBlueVioletHeat: (...args) => sampleBlueVioletHeat(...args),
    canUseRoamFrame: (k) => canUseRoamFrame(k),
    onNoRoamFallback: (word) => {
      const reply = buildComposerWordReply(word);
      sim.lastActivityAt = sim.t;
      cancelIdleAction();
      triggerEventPose('welcome', 2.8);
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.6);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 6, 44);
      setWhisper(reply, 3.6, 'happy');
    },
  };
  const _part_roam = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createRoamController)(overlayStageCtx);
  const { buildComposerWordReply, findAntigravityComposer, getRoamStateAtElapsed, readComposerText, retreatComposerRoam, triggerComposerRoam, triggerDeskIdleRoam } = _part_roam;

  // Sizing, DPR<=3 & Auto-Squeeze
  let rightDrawerOffset = 0, lastDpr = 1, curFpsCap = 60, hiddenPaused = Boolean(document.hidden);
  function getCanvasDims() {
    const s = state.scale;
    if (sim.asleepInCorner || state.framing === 'capsule') return { w: Math.round(212 * s), h: 0, stageH: 0 };
    if (state.squeezed) return { w: Math.round(244 * s), h: Math.round(88 * s), stageH: Math.round(88 * s) };
    return { w: Math.round(268 * s), h: Math.round(224 * s), stageH: Math.round(224 * s) };
  }
  function applyHostPosition(dims, forcePos = false) {
    const vw = Math.max(320, root.innerWidth || 1200), vh = Math.max(240, root.innerHeight || 800);
    const isPill = sim.asleepInCorner || state.framing === 'capsule' || dims.h <= 0;
    const totalH = dims.h > 0 ? dims.h : Math.max(48, cachedPillH || 48);
    const showBottomHud = !isPill && !state.squeezed && (state.keyHudMode === 'full' || state.keyHudMode === 'compact');
    const hudReserve = showBottomHud ? Math.round((state.keyHudMode === 'full' ? 96 : 68) * state.scale) : 0;
    const posKey = `${state.locked ? 1 : 0}|${state.squeezed ? 1 : 0}|${state.x ?? 'auto'}|${state.y ?? 'auto'}|${dims.w}|${totalH}|${hudReserve}|${rightDrawerOffset}|${vw}|${vh}`;
    if (!forcePos && posKey === lastHostPosKey) return;
    lastHostPosKey = posKey;
    rootWrap.classList.toggle('is-lock', state.locked);
    if (state.squeezed) {
      hostEl.style.left = hostEl.style.top = '';
      hostEl.style.right = `${20 + rightDrawerOffset}px`; hostEl.style.bottom = '0px';
    } else if (state.x != null && state.y != null) {
      hostEl.style.right = hostEl.style.bottom = '';
      const safeR = Math.max(12, Math.round(14 * state.scale));
      const safeB = Math.max(12, Math.round(14 * state.scale));
      hostEl.style.left = `${clamp(state.x, 8, Math.max(8, vw - dims.w - safeR))}px`;
      hostEl.style.top = `${clamp(state.y, 8, Math.max(8, vh - totalH - safeB))}px`;
    } else {
      hostEl.style.left = hostEl.style.top = '';
      const safeR = Math.max(20, Math.round(18 * state.scale));
      let safeB = Math.max(14, Math.round(14 * state.scale)) + hudReserve;
      if (!isPill) {
        const comp = findAntigravityComposer();
        if (comp && comp.rect) {
          const hostLeft = vw - (safeR + rightDrawerOffset) - dims.w;
          const hostRight = hostLeft + dims.w;
          const hostBottom = vh - safeB;
          const hostTop = hostBottom - totalH;
          const overlapsX = hostLeft < comp.rect.right + 8 && hostRight > comp.rect.left - 8;
          const overlapsY = hostTop < comp.rect.bottom + 8 && hostBottom > comp.rect.top - 8;
          if (overlapsX && overlapsY) {
            safeB = Math.max(safeB, Math.min(vh - totalH - 12, Math.round(vh - comp.rect.top + 12)));
          }
        }
      }
      hostEl.style.right = `${safeR + rightDrawerOffset}px`; hostEl.style.bottom = `${safeB}px`;
    }
    positionFloatingOverlays(forcePos);
  }
  function resizeCanvas() {
    const dims = getCanvasDims();
    const isPill = sim.asleepInCorner || state.framing === 'capsule' || dims.h <= 0;
    lastDpr = Math.min(3, root.devicePixelRatio || 1);
    const canvasKey = `${dims.w}|${dims.h}|${dims.stageH}|${lastDpr}|${isPill ? 1 : 0}|${state.scale}`;
    if (canvasKey !== lastCanvasLayoutKey) {
      lastCanvasLayoutKey = canvasKey;
      const pw = Math.round(dims.w * lastDpr), ph = Math.round(dims.h * lastDpr);
      if (isPill) {
        setGlCanvasDisplay('none');
        fxCanvas.style.display = 'none';
        reachCanvas.style.display = 'none';
        if (fxCanvas.width !== 2 || fxCanvas.height !== 2) { fxCanvas.width = 2; fxCanvas.height = 2; }
        if (glCanvas.width !== 2 || glCanvas.height !== 2) { glCanvas.width = 2; glCanvas.height = 2; }
        hostEl.style.width = hostEl.style.height = 'auto';
        rootWrap.style.width = rootWrap.style.height = 'auto';
        stageWrap.style.width = stageWrap.style.height = '';
        cachedPillH = Math.max(48, pillModeBtn.offsetHeight || 48);
      } else {
        fxCanvas.style.display = 'block';
        if (fxCanvas.width !== pw || fxCanvas.height !== ph) {
          fxCanvas.width = pw; fxCanvas.height = ph;
          fxCanvas.style.width = `${dims.w}px`; fxCanvas.style.height = `${dims.h}px`;
        }
        if (glCanvas.width !== pw || glCanvas.height !== ph) {
          glCanvas.width = pw; glCanvas.height = ph;
          glCanvas.style.width = `${dims.w}px`; glCanvas.style.height = `${dims.h}px`;
        }
        const rCssW = dims.w + REACH_PAD_X * 2;
        const rCssH = dims.stageH + REACH_PAD_TOP + REACH_PAD_BOT;
        const rPw = Math.round(rCssW * lastDpr);
        const rPh = Math.round(rCssH * lastDpr);
        reachCanvas.style.left = `${-REACH_PAD_X}px`;
        reachCanvas.style.top = `${-REACH_PAD_TOP}px`;
        if (reachCanvas.width !== rPw || reachCanvas.height !== rPh) {
          reachCanvas.width = rPw; reachCanvas.height = rPh;
          reachCanvas.style.width = `${rCssW}px`; reachCanvas.style.height = `${rCssH}px`;
        }
        hostEl.style.width = rootWrap.style.width = stageWrap.style.width = `${dims.w}px`;
        hostEl.style.height = rootWrap.style.height = stageWrap.style.height = `${dims.stageH}px`;
      }
      hudCardEl.style.width = `${Math.max(220, Math.round(276 * state.scale))}px`;
    }
    applyHostPosition(dims);
    return dims;
  }
  let lastDrawerCheckAt = 0;
  let cachedDrawerResult = { squeeze: false, offsetRight: 0 };
  function detectAntigravityRightDrawer(force = false) {
    if (!state.autoSqueeze) return { squeeze: false, offsetRight: 0 };
    const now = Date.now();
    if (!force && now - lastDrawerCheckAt < 2000) return cachedDrawerResult;
    lastDrawerCheckAt = now;
    const vw = root.innerWidth || 0, vh = root.innerHeight || 0;
    if (vw <= 0 || vh <= 0) return (cachedDrawerResult = { squeeze: false, offsetRight: 0 });
    if (vw < 780) return (cachedDrawerResult = { squeeze: true, offsetRight: 0 });
    const els = document.querySelectorAll('[data-testid="sidecar-iframe-slot"][data-visible="true"],aside,[role="complementary"],[class*="drawer"],[class*="Drawer"],[class*="sidebar"],[class*="Sidebar"]');
    let maxW = 0;
    for (const el of els) {
      if (!el || el.id === HOST_ID || hostEl.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 220 && r.width <= vw * 0.65 && r.right >= vw - 28 && r.bottom >= vh - 120 && r.height >= vh * 0.58) {
        if (r.width > maxW) maxW = r.width;
      }
    }
    return (cachedDrawerResult = maxW > 0 ? { squeeze: true, offsetRight: Math.round(maxW) } : { squeeze: false, offsetRight: 0 });
  }
  function setSqueezed(flag, isManual = false, quoteOverride = null) {
    const next = Boolean(flag), was = state.squeezed;
    state.squeezed = next;
    if (isManual) state.manualSqueeze = next;
    const sqList = SQUEEZE_QUOTES_BY_LOCALE[getLocale()] || SQUEEZE_QUOTES_BY_LOCALE.zh;
    if (next) {
      retreatComposerRoam(true);
      toggleStatsPopover(false);
      todoBubbleOpen = false;
      renderTodoBubble();
      if (quoteOverride) sim.squeezeQuote = quoteOverride;
      else if (!was || !sim.squeezeQuote) sim.squeezeQuote = sqList[sim.squeezeQuoteIdx++ % sqList.length];
    } else if (was) {
      state.x = null;
      state.y = null;
      const drawer = detectAntigravityRightDrawer();
      rightDrawerOffset = drawer.squeeze ? drawer.offsetRight : 0;
      saveState({ x: null, y: null, squeezed: false });
      sim.sitBounceSpring.vel -= 110;
      triggerEventPose('unsqueezed', 2.8);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 6, 42);
      setWhisper(t('unsqueezedWhisper'), 2.8, 'happy');
    }
    resizeCanvas();
  }

  function getCameraProj(sw, sh) {
    const ov = Number(sim?.milestone?.overallScale || 1);
    const bs = Number(sim?.milestone?.torsoScale || sim?.milestone?.bodyScale || 1) * ov;
    if (sim?.cameraPreset === 'micro') {
      const neckShiftY = (NECK_ANCHOR[1] - HIP_ANCHOR[1]) * (bs - 1);
      return { zoomY: sim.curScale, zoomX: sim.curScale / Math.max(0.35, sw / Math.max(1, sh)), cx: sim.curCx, cy: sim.curCy + neckShiftY };
    }
    const growthExtra = Math.max(0, bs - 1.03);
    const smallCameo = isSmallScaleSimplified() && state.framing === 'full' && sim?.cameraPreset !== 'micro';
    const baseZoomY = smallCameo ? sim.curScale * 1.16 : sim.curScale;
    const baseCy = smallCameo ? Math.min(sim.curCy, 438) : sim.curCy;
    const zoomY = baseZoomY / (1 + growthExtra * 0.55);
    return { zoomY, zoomX: zoomY / Math.max(0.35, sw / Math.max(1, sh)), cx: sim.curCx, cy: baseCy - growthExtra * 145 };
  }
  function hitTestStage(lx, ly, dims) {
    const cam = getCameraProj(dims.w, Math.max(1, dims.stageH));
    const bx = (cam.cx + (((lx / Math.max(1, dims.w)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomX)) / 1024;
    const by = (cam.cy + (((ly / Math.max(1, dims.stageH)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomY)) / 1024;
    const zones = Array.isArray(activeManifest?.partHitZones) ? activeManifest.partHitZones : [];
    for (const entry of zones) {
      if (!Array.isArray(entry) || !Array.isArray(entry[1]) || entry[1].length < 4) continue;
      const [x0, y0, x1, y1] = entry[1];
      if (bx >= x0 && bx <= x1 && by >= y0 && by <= y1) {
        const part = String(entry[0] || '');
        const grp = String(entry[2] || 'body');
        if (part === 'tail' || grp === 'tail') return 'tail';
        if (part.includes('belly') || grp === 'belly') return 'belly';
        if (grp === 'head') return 'head';
        if (grp === 'body' || grp === 'stage') return 'body';
      }
    }
    if (bx >= HEAD_REGION[0] && bx <= HEAD_REGION[2] && by >= HEAD_REGION[1] && by <= HEAD_REGION[3]) return 'head';
    if (bx >= TAIL_REGION[0] && bx <= TAIL_REGION[2] && by >= TAIL_REGION[1] && by <= TAIL_REGION[3]) return 'tail';
    if (bx >= BELLY_REGION[0] && bx <= BELLY_REGION[2] && by >= BELLY_REGION[1] && by <= BELLY_REGION[3]) return 'belly';
    return 'body';
  }

  function sampleBlueVioletHeat(intensity) {
    const u = clamp(intensity, 0, 1);
    const stops = [
      [0.0, 165, 180, 252, 0.18],
      [0.38, 99, 102, 241, 0.48],
      [0.72, 67, 56, 202, 0.78],
      [1.0, 49, 46, 129, 0.88],
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (u <= b[0]) {
        const f = clamp((u - a[0]) / Math.max(0.0001, b[0] - a[0]), 0, 1);
        const r = Math.round(lerp(a[1], b[1], f));
        const g = Math.round(lerp(a[2], b[2], f));
        const bl = Math.round(lerp(a[3], b[3], f));
        const al = lerp(a[4], b[4], f);
        return `rgba(${r},${g},${bl},${al.toFixed(3)})`;
      }
    }
    return 'rgba(49,46,129,0.88)';
  }

  // Pure graphic Canvas2D helpers (zero fillText!)
  function rrect(c, x, y, w, h, r) {
    const rr = Math.min(r, w * 0.5, h * 0.5);
    c.beginPath(); c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr); c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr); c.arcTo(x, y, x + w, y, rr); c.closePath();
  }
  function drawBox(c, x, y, w, h, r, fill, stroke, lw = 1) {
    if (fill) c.fillStyle = fill;
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = lw; }
    rrect(c, x, y, w, h, r);
    if (fill) c.fill();
    if (stroke) c.stroke();
  }
  function polyPath(c, pts, px, py, dy = 0) {
    c.beginPath(); c.moveTo(px(pts[0][0]), py(pts[0][1] + dy));
    for (let i = 1; i < pts.length; i++) c.lineTo(px(pts[i][0]), py(pts[i][1] + dy));
    c.closePath();
  }
  function drawCrystalStar(c, cx, cy, r, rot, palIdx, alpha) {
    if (r < 1.2 || alpha <= 0.02) return;
    c.save();
    c.globalAlpha *= alpha;
    c.translate(cx, cy);
    c.rotate(rot);
    if (fxSparkleProp.isLoaded()) {
      const img = fxSparkleProp.img;
      const sz = r * 2.55;
      const h = sz * (img.naturalHeight / Math.max(1, img.naturalWidth));
      c.drawImage(img, -sz * 0.5, -h * 0.5, sz, h);
    } else {
      const pal = STAR_PALETTES[palIdx % STAR_PALETTES.length];
      const rg = c.createRadialGradient(0, 0, 0.2, 0, 0, r * 1.15);
      rg.addColorStop(0, 'rgba(255,255,255,0.95)');
      rg.addColorStop(0.42, pal[0] || 'rgba(125,211,252,0.72)');
      rg.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = rg;
      c.beginPath(); c.arc(0, 0, r * 1.15, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }
  function drawHeartSparkle(c, cx, cy, r, rot, alpha) {
    if (r < 1.2 || alpha <= 0.02) return;
    c.save();
    c.translate(cx, cy);
    c.rotate(rot);
    c.globalAlpha *= alpha;
    if (fxHeartProp.isLoaded()) {
      const img = fxHeartProp.img;
      const sz = r * 2.35;
      const h = sz * (img.naturalHeight / Math.max(1, img.naturalWidth));
      c.drawImage(img, -sz * 0.5, -h * 0.5, sz, h);
    } else {
      const rg = c.createRadialGradient(0, 0, 0.2, 0, 0, r * 1.1);
      rg.addColorStop(0, 'rgba(255,241,246,0.95)');
      rg.addColorStop(0.48, 'rgba(244,114,182,0.72)');
      rg.addColorStop(1, 'rgba(244,114,182,0)');
      c.fillStyle = rg;
      c.beginPath(); c.arc(0, 0, r * 1.1, 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  // Dirty-checked Shadow DOM overlay updater (no DOM thrashing at 60fps)
  const domCache = {
    whisper: '', whisperKind: '', squeeze: '', starStatsTitle: '',
    hudMode: '', pillHtml: '', pillCls: '', kpopKey: '', sunOn: false, cpmText: '',
    renderedCpm: -1, renderedPeakCpm: -1, renderedSpeedUnit: '', bugKey: '', gnKey: '',
    roamBubble: '', roamWord: '', roamShown: false, roamHeld: false, lastStaticLocale: '',
  };

  function syncRoamOverlay() {
    const active = sim.roamPhase !== 'none' && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule';
    if (!active) {
      if (domCache.roamShown) {
        roamWrap.style.display = 'none';
        roamWrap.style.opacity = '1';
        roamWordEl.classList.remove('is-held');
        domCache.roamShown = false;
        domCache.roamHeld = false;
      }
      sim.roamVisibleSwapped = false;
      sim.roamCurRect = null;
      return;
    }
    const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
    const pose = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan);
    // Strict binary peak swap: desk rig squats during anticipation (u < 0.25), then swaps in 1 frame to opaque roam sprite.
    const wantRoamSprite = !(
      (sim.roamPhase === 'stand_walk_out' && pose.u < 0.25) ||
      (sim.roamPhase === 'return_enter' && pose.u >= 0.55) ||
      (sim.roamPhase === 'return_chair' && pose.u >= 0.80)
    );
    if (wantRoamSprite !== sim.roamVisibleSwapped) {
      sim.roamVisibleSwapped = wantRoamSprite;
      if (wantRoamSprite) {
        spawnSparkles(HIP_ANCHOR[0] - 40, HIP_ANCHOR[1] + 40, 8, 52);
        sim.sitBounceSpring.vel -= 75;
      } else {
        sim.sitBounceSpring.vel -= 145;
        triggerSquashImpulse(-1.35);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 60, 7, 48);
      }
    }
    if (!wantRoamSprite) {
      if (domCache.roamShown) {
        roamWrap.style.display = 'none';
        roamWordEl.classList.remove('is-held');
        domCache.roamShown = false;
        domCache.roamHeld = false;
      }
      sim.roamCurRect = null;
      return;
    }
    if (!domCache.roamShown) {
      roamWrap.style.display = 'block';
      roamWrap.style.opacity = '1';
      domCache.roamShown = true;
    }
    const [cx, cy] = pose.center;
    const half = ROAM_BOX_SIZE * 0.5;
    const left = Math.round(clamp(cx - half, 4, Math.max(4, vw - ROAM_BOX_SIZE - 4)));
    const top = Math.round(clamp(cy - half, 4, Math.max(4, vh - ROAM_BOX_SIZE - 4)));
    roamWrap.style.left = `${left}px`;
    roamWrap.style.top = `${top}px`;
    roamWrap.style.opacity = '1';
    sim.roamCurRect = { left, top, width: ROAM_BOX_SIZE, height: ROAM_BOX_SIZE };

    const bubbleText = sim.roamReply || buildComposerWordReply(sim.roamWord);
    if (bubbleText !== domCache.roamBubble) {
      roamBubbleEl.textContent = bubbleText;
      domCache.roamBubble = bubbleText;
    }
    roamBubbleEl.classList.toggle('is-below', top < 84);
    const fullRoamOn = hasFullRoamSprites();
    const isCrouching = fullRoamOn && sim.roamPhase === 'reach_pickup' && pose.u >= 0.30 && pose.u < 0.78;
    roamBubbleEl.style.transform = isCrouching
      ? `translate(-50%, ${Math.round(ROAM_BOX_SIZE * 0.28)}px)`
      : ((fullRoamOn && sim.roamPhase === 'reach_pickup') ? `translate(-50%, ${Math.round(ROAM_BOX_SIZE * 0.12)}px)` : '');

    // Anchor word pill over 0.74x-scaled crouching hands (41.1%, 85.4%) then onto raised outer palm (39%/61%, 36.5%) clear of face
    const showHeldWord = Boolean(sim.roamWord) && Boolean(pose.holdWord);
    if (showHeldWord !== domCache.roamHeld) {
      roamWordEl.classList.toggle('is-held', showHeldWord);
      domCache.roamHeld = showHeldWord;
    }
    if (showHeldWord) {
      const wLabel = `✦ 「${sim.roamWord}」`;
      if (wLabel !== domCache.roamWord) {
        roamWordEl.textContent = wLabel;
        domCache.roamWord = wLabel;
      }
      const palmX = sim.roamPhase === 'return_turn_hold' ? 50.0 : (pose.facingRight ? 61.0 : 39.0);
      const palmTx = sim.roamPhase === 'return_turn_hold' ? -50.0 : (pose.facingRight ? -8.0 : -92.0);
      const crouchHandX = pose.facingRight ? 58.9 : 41.1;
      if (sim.roamPhase === 'reach_pickup') {
        const liftU = smoothStep(clamp((pose.u - 0.58) / 0.42, 0, 1));
        roamWordEl.style.left = `${lerp(crouchHandX, palmX, liftU).toFixed(1)}%`;
        roamWordEl.style.top = `${Math.round(ROAM_BOX_SIZE * lerp(0.854, 0.365, liftU))}px`;
        roamWordEl.style.transform = `translate(${lerp(-50.0, palmTx, liftU).toFixed(1)}%, -100%)`;
      } else {
        const bobY = (sim.roamPhase === 'inspect_hold' || sim.roamPhase === 'return_turn_hold') ? Math.sin(sim.t * 3.4) * 2.0 : (pose.dropU * 10);
        roamWordEl.style.left = `${palmX}%`;
        roamWordEl.style.top = `${Math.round(ROAM_BOX_SIZE * (sim.roamPhase === 'return_turn_hold' ? 0.145 : 0.365) + bobY)}px`;
        roamWordEl.style.transform = `translate(${palmTx}%, -100%)`;
      }
    }
  }

  function syncDomOverlays(dims) {
    applyLocaleToStaticDom();
    const isStageVisible = !sim.asleepInCorner && state.framing !== 'capsule' && !state.squeezed;
    stageWrap.style.display = sim.asleepInCorner || state.framing === 'capsule' ? 'none' : 'block';
    stageWrap.classList.toggle('is-soft-bottom', isStageVisible && (state.framing === 'half' || state.framing === 'micro'));
    stageWrap.classList.toggle('is-small-simplified', isStageVisible && isSmallScaleSimplified());
    focusBadgeEl.classList.toggle('is-on', isStageVisible && Boolean(state.focusMode));
    rootWrap.classList.toggle('is-focus', Boolean(state.focusMode));
    topRailEl.style.display = isStageVisible ? 'flex' : 'none';

    // 1. Pill mode (asleep / capsule)
    const pillOn = sim.asleepInCorner || state.framing === 'capsule';
    pillModeBtn.classList.toggle('is-on', pillOn);
    pillModeBtn.classList.toggle('asleep', sim.asleepInCorner);
    if (pillOn) {
      const tokLabel = lastTaskEvent ? `${formatCompactTokens(getEventTotalTokens(lastTaskEvent))} tok` : t('pillReady');
      const pKey = sim.asleepInCorner ? `asleep:${t('pillAsleep')}` : `cap:${t('pillBrand')}|${tokLabel}|${t('pillExpand')}`;
      if (pKey !== domCache.pillHtml) {
        pillModeBtn.textContent = '';
        if (sim.asleepInCorner) {
          pillModeBtn.textContent = t('pillAsleep');
        } else {
          const s1 = document.createElement('span');
          s1.textContent = t('pillBrand');
          const s2 = document.createElement('span');
          s2.className = 'gcp-pill-usd';
          s2.textContent = tokLabel;
          const s3 = document.createElement('span');
          s3.style.color = '#64748b';
          s3.style.fontSize = '11.5px';
          s3.textContent = t('pillExpand');
          pillModeBtn.append(s1, s2, s3);
        }
        domCache.pillHtml = pKey;
      }
    }

    // 2. Squeezed Light Celestial Speech Bubble
    const sqList = SQUEEZE_QUOTES_BY_LOCALE[getLocale()] || SQUEEZE_QUOTES_BY_LOCALE.zh;
    const sqText = state.squeezed && !sim.asleepInCorner ? (sim.squeezeQuote || sqList[0]) : '';
    squeezeBubble.classList.toggle('is-on', Boolean(sqText));
    if (sqText && sqText !== domCache.squeeze) { squeezeBubble.textContent = sqText; domCache.squeeze = sqText; }

    // 3. Whisper Pill (anchored above topRail, suppressed while todoBubble or goodnightCard is actively shown)
    const gnOn = isStageVisible && sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done';
    const showTodo = isStageVisible && todoBubbleOpen && state.incompleteTasks.length > 0;
    const wText = isStageVisible && !showTodo && !gnOn && sim.roamPhase === 'none' && sim.whisperText && sim.t < sim.whisperUntil ? sim.whisperText : '';
    whisperEl.classList.toggle('is-on', Boolean(wText));
    if (wText) {
      if (wText !== domCache.whisper) { whisperEl.textContent = wText; domCache.whisper = wText; }
      if (sim.whisperKind !== domCache.whisperKind) { whisperEl.dataset.kind = sim.whisperKind; domCache.whisperKind = sim.whisperKind; }
    }

    // 4. Dainty Star Stats Icon & Reset Shortcut inside topRailEl
    starStatsBtn.classList.toggle('is-on', statsOpen);
    const statsTitle = t('statsTitleFmt', { total: typingStats.totalChars, today: typingStats.todayChars });
    if (statsTitle !== domCache.starStatsTitle) {
      starStatsBtn.title = statsTitle;
      domCache.starStatsTitle = statsTitle;
    }

    // 5. Full/Compact HTML Key Grid
    const showGrid = isStageVisible && (state.keyHudMode === 'full' || state.keyHudMode === 'compact');
    hudCardEl.classList.toggle('is-on', showGrid);
    if (showGrid) {
      const rows = hudRowsEl.children;
      if (rows[0]) rows[0].style.display = state.keyHudMode === 'compact' ? 'none' : 'flex';
      if (rows[2]) rows[2].style.display = state.keyHudMode === 'compact' ? 'none' : 'flex';
      for (const [code, el] of hudCapEls.entries()) el.classList.toggle('is-down', sim.pressedExtended.has(code));
    }

    // 6. Floating Key Popups (Row 2 chronological left-to-right order, newest 6, tooltip per keycap, 1.4s TTL fade)
    let kpSig = '';
    const kpItems = [];
    if (isStageVisible && state.showKeyBubbles && (state.keyHudMode === 'desk' || state.keyHudMode === 'bubble')) {
      const ordered = new Map();
      for (let i = 0; i < sim.keyBubbles.length; i++) {
        const b = sim.keyBubbles[i];
        const rem = Math.max(0, b.dur - (sim.t - b.startT));
        const fade = rem < 0.35 ? clamp(rem / 0.35, 0, 1) : 1;
        ordered.delete(b.label);
        ordered.set(b.label, { label: b.label, side: b.side, isCenter: CENTER_KEY_CODES.has(b.code), op: fade, code: b.code });
      }
      for (const c of sim.pressedExtended) {
        const m = DESK_KEY_BY_CODE.get(c);
        if (m && !ordered.has(m.label)) {
          ordered.set(m.label, { label: m.label, side: m.side, isCenter: CENTER_KEY_CODES.has(c), op: 1, code: c });
        }
      }
      const all = Array.from(ordered.values());
      const shown = all.length > 6 ? all.slice(all.length - 6) : all;
      for (const it of shown) kpItems.push(it);
      kpSig = shown.map((it) => `${it.side}:${it.isCenter ? 1 : 0}:${it.label}`).join('|');
    }
    if (kpSig !== domCache.kpopKey) {
      keyPopupsEl.textContent = '';
      if (kpItems.length > 0) {
        const tipPrefix = getLocale() === 'en' ? 'Key: ' : '按键: ';
        const frag = document.createDocumentFragment();
        for (const it of kpItems) {
          const safeSide = it.side === 'right' || it.side === 'space' ? it.side : 'left';
          const sp = document.createElement('span');
          sp.className = `gcp-kpop ${safeSide}${it.isCenter ? ' center' : ''}`;
          sp.title = tipPrefix + String(it.label ?? '');
          sp.textContent = String(it.label ?? '');
          frag.appendChild(sp);
        }
        keyPopupsEl.appendChild(frag);
      }
      keyPopupsEl.classList.toggle('is-on', kpItems.length > 0);
      domCache.kpopKey = kpSig;
      positionFloatingOverlays(true);
    }
    if (kpItems.length > 0 && keyPopupsEl.children.length > 0) {
      for (let i = 0; i < Math.min(kpItems.length, keyPopupsEl.children.length); i++) {
        const el = keyPopupsEl.children[i];
        const opStr = kpItems[i].op.toFixed(2);
        if (el.style.opacity !== opStr) el.style.opacity = opStr;
      }
    }

    // 7. Live WPM/CPM Pill & Goodnight Card (default WPM; click pill to toggle WPM <-> CPM)
    const speedUnit = getSpeedUnit();
    const curSpeedVal = speedUnit === 'wpm' ? cpmToWpm(sim.currentCpm) : sim.currentCpm;
    const cpmOn = isStageVisible && (sim.currentCpm >= 1 || statsOpen);
    const cpmText = cpmOn ? `⚡ ${curSpeedVal} ${speedUnit.toUpperCase()}` : '';
    if (cpmText !== domCache.cpmText) {
      cpmPillEl.classList.toggle('is-on', cpmOn);
      if (cpmOn) cpmPillEl.textContent = cpmText;
      cpmPillEl.dataset.speedUnit = speedUnit;
      domCache.cpmText = cpmText;
    }
    const gnParts = [];
    if (gnOn) {
      if (sim.longestFocusSec >= 60) gnParts.push(t('gnHighlightFocusFmt', { dur: formatDurationMs(Math.round(sim.longestFocusSec * 1000)) }));
      if (sim.peakCpm >= 1) {
        gnParts.push(speedUnit === 'wpm'
          ? t('gnHighlightWpmFmt', { wpm: cpmToWpm(sim.peakCpm) })
          : t('gnHighlightCpmFmt', { cpm: sim.peakCpm }));
      }
      if (sim.errorsFixedCount > 0) gnParts.push(t('gnHighlightFixesFmt', { n: sim.errorsFixedCount }));
    }
    const gnHlText = gnParts.slice(0, 2).join(' · ');
    const gnText = gnOn ? t('gnSubFmt', {
      tasks: sim.goodnightSummary.taskCount || 0,
      tok: formatCompactTokens(sim.goodnightSummary.totalTokens || 0),
      usd: formatUsd(sim.goodnightSummary.totalCostUsd || 0),
    }) : '';
    const gnSig = `${gnText}|${gnHlText}`;
    if (gnSig !== domCache.gnKey) {
      goodnightCardEl.classList.toggle('is-on', gnOn);
      if (gnOn) {
        shadow.getElementById('gcp-gn-sub').textContent = gnText;
        const hlEl = shadow.getElementById('gcp-gn-highlights');
        if (hlEl) {
          hlEl.textContent = gnHlText;
          hlEl.style.display = gnHlText ? 'block' : 'none';
        }
      }
      domCache.gnKey = gnSig;
    }

    // 8. Night / Desk-Doze Zzz & Bug Badge
    const sceneMode = (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
      ? sim.debugPreview.forceScene
      : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
    const sw = dims.w, sh = dims.stageH, cam = getCameraProj(sw, Math.max(1, sh));
    const toPx = (bx) => (((bx - cam.cx) / 512) * cam.zoomX * 0.5 + 0.5) * sw;
    const toPy = (by) => (((by - cam.cy) / 512) * cam.zoomY * 0.5 + 0.5) * sh;

    const isPlayingInteractive = sim.roamPhase !== 'none' || sim.t < sim.dizzyUntil || sim.t < sim.chaseUntil || sim.t < sim.happyUntil || sim.cuteFistMix > 0.1 || sim.bugPhase !== 'none' || sim.fishPhase !== 'none' || sim.t - sim.lastActivityAt < 8;
    const showNightZzz = isStageVisible && sceneMode === 'night' && sim.catVisible && !isPlayingInteractive;
    const showDozeZzz = isStageVisible && sim.idleAction === 'desk_doze' && sim.catVisible;
    if (showNightZzz || showDozeZzz) {
      zzzEl.classList.add('is-on');
      const [zx0, zy0] = activeGeom.zzzOrigin || [708, 134];
      for (let i = 0; i < zzzSpans.length; i++) {
        const x = Math.round(toPx(zx0 + i * 16));
        const y = Math.round(toPy(zy0 - i * 18 - ((sim.t * 14 + i * 8) % 18)));
        const op = showDozeZzz ? (0.45 + 0.3 * Math.sin(sim.t * 2.5 - i)).toFixed(2) : '0.92';
        zzzSpans[i].style.transform = `translate3d(${x}px,${y}px,0) translate(-50%,-50%)`;
        zzzSpans[i].style.opacity = op;
      }
    } else zzzEl.classList.remove('is-on');

    if (isStageVisible && Array.isArray(sim.winkParticles) && sim.winkParticles.length > 0) {
      while (winkLayerEl.children.length > sim.winkParticles.length) winkLayerEl.lastChild.remove();
      while (winkLayerEl.children.length < sim.winkParticles.length) {
        const sp = document.createElement('span');
        sp.className = 'gcp-wink-text';
        sp.textContent = 'wink~~~';
        winkLayerEl.appendChild(sp);
      }
      for (let i = 0; i < sim.winkParticles.length; i++) {
        const wp = sim.winkParticles[i];
        const el = winkLayerEl.children[i];
        const u = clamp(wp.age / Math.max(0.05, wp.dur), 0, 1);
        const al = clamp(smoothStep(u / 0.14) * (1 - smoothStep((u - 0.55) / 0.45)), 0, 1);
        const wx = toPx(wp.x + wp.vx * wp.age);
        const wy = toPy(wp.y + wp.vy * wp.age + Math.sin(wp.age * 7.5) * 6.0);
        const scW = 0.88 + 0.24 * Math.sin(Math.min(1, u * 3) * Math.PI * 0.5);
        const rot = -8 + Math.sin(wp.age * 5.0) * 3.5;
        el.style.fontSize = `${Math.max(12, Math.round(16 * state.scale))}px`;
        el.style.opacity = al.toFixed(3);
        el.style.transform = `translate3d(${wx.toFixed(1)}px,${wy.toFixed(1)}px,0) translate(0,-50%) rotate(${rot.toFixed(1)}deg) scale(${scW.toFixed(3)})`;
      }
    } else if (winkLayerEl.children.length > 0) {
      winkLayerEl.textContent = '';
    }

    if (isStageVisible && (sim.bugPhase === 'spot' || sim.bugPhase === 'slap')) {
      bugBadgeEl.classList.add('is-on');
      if (sim.bugPhase === 'spot') {
        const [alx, aly] = activeGeom.bugAlert || [298, 154];
        bugBadgeEl.style.left = `${Math.round(toPx(alx))}px`;
        bugBadgeEl.style.top = `${Math.round(toPy(aly + Math.sin(sim.t * 14) * 3))}px`;
        bugBadgeEl.textContent = t('bugAlert');
      } else {
        bugBadgeEl.style.left = `${Math.round(toPx(sim.bugX))}px`;
        bugBadgeEl.style.top = `${Math.round(toPy(sim.bugY) - 24)}px`;
        bugBadgeEl.textContent = t('bugBonk');
      }
    } else bugBadgeEl.classList.remove('is-on');

    if (statsOpen && (sim.currentCpm !== domCache.renderedCpm || sim.peakCpm !== domCache.renderedPeakCpm || getSpeedUnit() !== domCache.renderedSpeedUnit)) statsDirty = true;
    syncRoamOverlay();
    const cardVisSig = `${statsOpen ? 1 : 0}|${whisperEl.classList.contains('is-on') ? 1 : 0}|${todoBubbleEl.classList.contains('is-on') ? 1 : 0}|${hudCardEl.classList.contains('is-on') ? 1 : 0}|${pillOn ? 1 : 0}`;
    const cardVisChanged = cardVisSig !== domCache.cardVisSig;
    if (cardVisChanged) domCache.cardVisSig = cardVisSig;
    if (statsDirty) renderStatsPopover();
    else if (cardVisChanged) positionFloatingOverlays(true);
  }

  function getStageRigScalars() {
    const t = sim.t;
    const ov = Number(sim.milestone.overallScale || 1);
    const bs = Number(sim.milestone.torsoScale || sim.milestone.bodyScale || 1) * ov;
    const hs = Number(sim.milestone.headScale || 1) * ov;
    const poise = Number(sim.milestone.poiseFactor || 1);
    const ornament = sim.milestone.ornament || 'kitten_bows';
    const sceneMode = (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
      ? sim.debugPreview.forceScene
      : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
    const catAwayRoaming = sim.roamPhase !== 'none';
    const entX = sim.entranceOffsetX, entY = sim.entranceHopY, entAlpha = clamp(sim.entranceAlpha, 0, 1);
    const walkingIn = sim.catVisible && !catAwayRoaming && (Math.abs(entX) > 1.5 || entAlpha < 0.99);
    const neckShiftY = (NECK_ANCHOR[1] - HIP_ANCHOR[1]) * (bs - 1);

    const iaActive = !walkingIn && !catAwayRoaming && sim.idleAction !== 'none' && (t - sim.idleActionStart) < sim.idleActionDur;
    const iaEl = iaActive ? Math.max(0, t - sim.idleActionStart) : 0;
    const iaP = iaActive ? clamp(iaEl / Math.max(0.01, sim.idleActionDur), 0, 1) : 0;
    const iaEnv = iaActive ? Math.sin(iaP * Math.PI) : 0;
    const ia = iaActive ? sim.idleAction : 'none';

    const breathFreq = ia === 'desk_doze' ? (1.15 * Math.PI * 2) : (2.05 * (0.85 + 0.15 * poise));
    const breathPhase = isReducedMotionActive() ? 0 : t * breathFreq;
    const breathWave = isReducedMotionActive() ? 0 : (Math.sin(breathPhase) * 0.8 + fbm1D(t * 0.35, 3.7, 2) * 0.25);
    const breath = isReducedMotionActive() ? 0 : breathWave * (ia === 'desk_doze' ? 1.35 : 1.0) * poise;

    const slouchF = clamp(Number(sim.slouchFactor) || 0, 0, 1);
    const slouchDropY = slouchF * 18.0;
    const slouchHeadDipY = slouchF * 8.5;
    const slouchTiltDeg = slouchF * 3.6;
    const shiftWiggleX = ia === 'shift_posture' && iaP >= 0.22 && iaP <= 0.72
      ? Math.sin(((iaP - 0.22) / 0.50) * Math.PI * 3.0) * 14.0 * Math.sin(((iaP - 0.22) / 0.50) * Math.PI)
      : 0;
    const shiftRiseY = ia === 'shift_posture'
      ? (iaP < 0.22 ? 6.0 * Math.sin((iaP / 0.22) * Math.PI * 0.5)
        : iaP < 0.72 ? lerp(6.0, -9.0, smoothStep((iaP - 0.22) / 0.50))
          : lerp(-9.0, 0.0, smoothStep((iaP - 0.72) / 0.28)))
      : 0;
    const stretchOffsetY = ia === 'stretch_yawn'
      ? (iaP < 0.20 ? 5.0 * (iaP / 0.20) : iaP < 0.72 ? -15.0 * Math.sin(((iaP - 0.20) / 0.52) * Math.PI) : 3.0 * Math.sin(((iaP - 0.72) / 0.28) * Math.PI))
      : shiftRiseY;
    const dozeSnortBounce = ia === 'desk_doze' && iaP > 0.80 ? -Math.sin(((iaP - 0.80) / 0.20) * Math.PI) * 8.5 : 0;
    const dozeNodWave = ia === 'desk_doze' ? Math.sin(iaEl * 2.4) * 4.2 * iaEnv : 0;
    const dozeNodY = ia === 'desk_doze' ? (30.0 * smoothStep(Math.min(1, iaP * 3.5)) * smoothStep(Math.min(1, (1 - iaP) * 4.8)) + dozeNodWave + dozeSnortBounce) : 0;
    const peekTiltEnv = ia === 'peek_master' ? smoothStep(clamp(iaP / 0.36, 0, 1)) * (1 - smoothStep(clamp((iaP - 0.85) / 0.15, 0, 1))) : 0;
    const lookSweepYaw = ia === 'look_around'
      ? (iaP < 0.18 ? lerp(0, -1, easeInOutCubic(iaP / 0.18))
        : iaP < 0.40 ? -1
          : iaP < 0.60 ? lerp(-1, 1, easeInOutCubic((iaP - 0.40) / 0.20))
            : iaP < 0.82 ? 1
              : lerp(1, 0, easeInOutCubic((iaP - 0.82) / 0.18)))
      : 0;
    const tailReleaseShock = ia === 'play_tail' && iaP >= 0.48 && iaP < 0.66
      ? Math.sin(((iaP - 0.48) / 0.18) * Math.PI)
      : 0;
    const dazeNod = ia === 'double_blink_daze' ? (iaP > 0.40 && iaP < 0.82 ? Math.sin(((iaP - 0.40) / 0.42) * Math.PI) * 5.0 : 0) : 0;
    const radarTiltDeg = ia === 'ear_radar' ? Math.sin(iaP * Math.PI * 2.6) * 9.5 * smoothStep(Math.min(1, iaP * 4)) * smoothStep(Math.min(1, (1 - iaP) * 4))
      : ia === 'peek_master' ? 12.8 * peekTiltEnv
      : ia === 'look_around' ? lookSweepYaw * 8.5
      : ia === 'shift_posture' ? (shiftWiggleX * 0.42)
      : ia === 'music_bob' ? Math.sin(iaEl * 7.6) * 6.8 * iaEnv
      : ia === 'chin_rest' ? -9.5 * iaEnv
      : ia === 'groom_paw' ? (8.5 + Math.sin(iaEl * 8.0) * 3.0) * iaEnv
      : ia === 'play_tail' ? (iaP < 0.48 ? 6.0 * smoothStep(iaP / 0.48) : 6.0 - tailReleaseShock * 8.0 + Math.sin(iaEl * 11) * 2.5)
      : ia === 'count_stars' ? (-5.5 * Math.sin(iaP * Math.PI))
      : ia === 'warm_paws' ? Math.sin(iaEl * 6.0) * 3.2 * iaEnv
      : ia === 'double_blink_daze' ? 5.5 * smoothStep(clamp((iaP - 0.32) / 0.25, 0, 1)) * (1 - smoothStep(clamp((iaP - 0.78) / 0.22, 0, 1)))
      : 0;
    const isFishMunch = sim.fishPhase === 'munch';
    const munchBounce = isFishMunch ? Math.abs(Math.sin((sim.fishElapsed - 2.2) * 11.5)) * 4.5 : 0;

    const chairY = sim.sitBounceSpring.pos * 0.18 + breath * 1.4;
    const bodyX = ia === 'shift_posture' ? shiftWiggleX : (ia === 'music_bob' ? Math.sin(iaEl * 3.8) * 6.5 * iaEnv : (ia === 'look_around' ? lookSweepYaw * 6.0 : 0));
    const bodyY = breath * 2.2 + sim.sitBounceSpring.pos * 0.22 + stretchOffsetY * 0.85 + slouchDropY - munchBounce * 0.4 - tailReleaseShock * 7.0;
    const typingHeadTilt = clamp(sim.typingFocusMix * sim.typingGazeSmoothX * 2.0, -0.9, 0.9);
    const cuteHeadBob = sim.cuteFistMix * Math.sin(t * 7.2) * 2.4;
    const noiseTilt = prefersReducedMotion ? 0 : fbm1D(t * 0.45, 7.1, 2) * 1.1 * poise;
    const headRotDeg = clamp(sim.lookX * 2.5 + (prefersReducedMotion ? 0 : Math.sin(t * 1.35) * 0.5 * poise) + noiseTilt + typingHeadTilt + radarTiltDeg * 0.72 + slouchTiltDeg + (prefersReducedMotion ? 0 : cuteHeadBob) + (!prefersReducedMotion && t < sim.dizzyUntil ? Math.sin(t * 16) * 4.5 : 0), -11.5, 11.5);
    const headTx = clamp(sim.lookX * 4.8 + (prefersReducedMotion ? 0 : fbm1D(t * 0.4, 1.3, 2) * 1.4 * poise) + (ia === 'chin_rest' ? 5.0 * iaEnv : ia === 'peek_master' ? -5.0 * peekTiltEnv : ia === 'look_around' ? lookSweepYaw * 5.8 : bodyX * 0.45), -7.5, 7.5);
    const headTy = clamp(sim.lookY * 3.2 + bodyY * 0.55 + sim.typingFocusMix * 3.0 + stretchOffsetY * 0.25 + clamp(dozeNodY, -5.0, 11.0) + slouchHeadDipY * 0.45 + dazeNod + munchBounce * 0.5 + (ia === 'chin_rest' ? 3.0 * iaEnv : ia === 'peek_master' ? 3.2 * peekTiltEnv : ia === 'music_bob' ? Math.abs(Math.sin(iaEl * 7.6)) * 3.2 : ia === 'catch_star' ? -3.2 * iaEnv : 0), -6.5, 9.5);

    const earBoost = (t < sim.chaseUntil || sim.bugPhase === 'spot') ? 5.5 : (sim.workflowState === 'terminal' ? 2.5 : 0);
    let earL = earBoost + slouchF * 4.8, earR = -earBoost - slouchF * 4.8;
    if (ia === 'stretch_yawn') { earL -= 12.5 * iaEnv; earR += 12.5 * iaEnv; }
    if (ia === 'play_tail' && tailReleaseShock > 0.02) { earL -= 13.0 * tailReleaseShock; earR += 13.0 * tailReleaseShock; }
    if (ia === 'desk_doze' && iaP > 0.80) { const snap = Math.sin(((iaP - 0.80) / 0.20) * Math.PI); earL -= 10 * snap; earR += 10 * snap; }
    if (ia === 'ear_radar') {
      const rw = Math.sin(iaEl * 9.5);
      earL -= Math.max(0, rw) * 14.0 * iaEnv;
      earR += Math.max(0, -rw) * 14.0 * iaEnv;
    }
    if (ia === 'music_bob') {
      earL += Math.sin(iaEl * 7.6) * 7.2 * iaEnv;
      earR += Math.sin(iaEl * 7.6) * 7.2 * iaEnv;
    }
    if (ia === 'look_around') {
      earL -= Math.max(0, -lookSweepYaw) * 6.5;
      earR += Math.max(0, lookSweepYaw) * 6.5;
    }
    if (sim.cuteFistMix > 0.05) {
      const cuteWig = Math.sin(t * 8.4) * 3.8 * sim.cuteFistMix;
      earL -= cuteWig; earR += cuteWig;
    }
    const twEl = t - sim.twitchStart;
    const earBounceMul = ornament === 'kitten_bows' ? 1.25 : poise;
    if (!prefersReducedMotion && twEl >= 0 && twEl < 0.28) {
      const tw = Math.sin((twEl / 0.28) * Math.PI) * 6.2 * earBounceMul;
      if (sim.twitchSide === 'left') earL -= tw; else earR += tw;
    }
    const earDrift = prefersReducedMotion ? 0 : fbm1D(t * 0.55, 11.4, 2) * 1.8;
    earL += earDrift;
    earR -= earDrift * 0.7;

    const slouchSqMod = slouchF * 0.045;
    const squashY = clamp(1 + sim.squashSpring.pos - slouchSqMod, 0.84, 1.16);
    const squashX = 1 / Math.max(0.84, squashY);

    return {
      t, ov, bs, hs, poise, ornament, sceneMode, catAwayRoaming, walkingIn, entX, entY, entAlpha, neckShiftY,
      iaActive, iaEl, iaP, iaEnv, ia, breath, breathWave, breathPhase, stretchOffsetY, dozeNodY, munchBounce,
      chairY, bodyX, bodyY, headRotDeg, headTx, headTy, earL, earR, squashX, squashY,
      slouchF, lookSweepYaw, peekTiltEnv, tailReleaseShock,
    };
  }

  function drawCompactPerchShadow(c, px, py, sc, squashX, t) {
    const cx = px(HIP_ANCHOR[0]), cy = py(752);
    const rx = 148 * sc * squashX, ry = 22 * sc;
    c.save();
    const rg = c.createRadialGradient(cx, cy, 4, cx, cy, rx);
    rg.addColorStop(0, 'rgba(67, 56, 202, 0.24)');
    rg.addColorStop(0.65, 'rgba(139, 92, 246, 0.11)');
    rg.addColorStop(1, 'rgba(139, 92, 246, 0)');
    c.fillStyle = rg;
    c.beginPath();
    c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    c.fill();
    drawCrystalStar(c, cx - 105 * sc, cy + 2 * sc, 5.5 * sc, t * 0.7, 0, 0.45);
    drawCrystalStar(c, cx + 105 * sc, cy - 1 * sc, 5.0 * sc, -t * 0.6, 2, 0.42);
    c.restore();
  }

  const CATCH_STAR_TARGET = [502.5, 148];
  function getCatchStarStagePos(iaP) {
    const p = clamp(iaP, 0, 1);
    const catchP = Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54;
    if (p < catchP) {
      const u = p / catchP;
      const bounce = Math.abs(Math.sin(u * Math.PI * 2.0)) * (1 - u) * 32;
      const x = lerp(246, CATCH_STAR_TARGET[0], easeInOutCubic(u)) + Math.sin(u * Math.PI * 1.6) * 20;
      const y = Math.max(24, lerp(26, CATCH_STAR_TARGET[1], easeInOutCubic(u)) - bounce);
      return [x, y];
    }
    const u = (p - catchP) / Math.max(0.01, 1 - catchP);
    const settle = Math.sin(Math.min(1, u * 2.4) * Math.PI) * 10 * (1 - u);
    return [CATCH_STAR_TARGET[0], CATCH_STAR_TARGET[1] - settle];
  }

  function drawStarlightMilkTeaCup(c, cx, cy, sc, t, opts = {}) {
    const tiltRad = opts.tiltRad || 0;
    const strawTargetX = opts.strawTipDx != null ? opts.strawTipDx : -10;
    const strawTargetY = opts.strawTipDy != null ? opts.strawTipDy : -36;
    const ink = '#4c1d95';
    c.save();
    c.translate(cx, cy);
    if (tiltRad) c.rotate(tiltRad);

    // Subtle ground shadow when resting on desk
    if (!opts.held) {
      c.fillStyle = 'rgba(76, 29, 149, 0.18)';
      c.beginPath(); c.ellipse(0, 22 * sc, 18 * sc, 5.5 * sc, 0, 0, Math.PI * 2); c.fill();
    }

    // Striped sky-blue / gold straw curving nicely toward mouth when held
    c.strokeStyle = '#38bdf8';
    c.lineWidth = Math.max(1.5, 4.2 * sc);
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(2 * sc, -14 * sc);
    c.quadraticCurveTo(2 * sc, -26 * sc, strawTargetX * sc, strawTargetY * sc);
    c.stroke();
    c.strokeStyle = 'rgba(255,255,255,0.68)';
    c.lineWidth = Math.max(0.7, 1.4 * sc);
    c.beginPath();
    c.moveTo(1.2 * sc, -16 * sc);
    c.quadraticCurveTo(1.2 * sc, -25 * sc, (strawTargetX + 0.5) * sc, (strawTargetY + 1) * sc);
    c.stroke();

    // Cup tapered silhouette with cel-shaded lavender taro milk tea gradient
    c.beginPath();
    c.moveTo(-15.5 * sc, -16 * sc);
    c.lineTo(15.5 * sc, -16 * sc);
    c.lineTo(12 * sc, 20 * sc);
    c.quadraticCurveTo(0, 24.5 * sc, -12 * sc, 20 * sc);
    c.closePath();
    const tGrad = c.createLinearGradient(0, -16 * sc, 0, 23 * sc);
    tGrad.addColorStop(0, '#fdf4ff');
    tGrad.addColorStop(0.32, '#e9d5ff');
    tGrad.addColorStop(0.78, '#c084fc');
    tGrad.addColorStop(1, '#9333ea');
    c.fillStyle = tGrad;
    c.fill();
    c.strokeStyle = ink;
    c.lineWidth = Math.max(1.0, 1.8 * sc);
    c.lineJoin = 'round';
    c.stroke();

    // Specular highlight & glossy tapioca boba pearls at base
    c.fillStyle = 'rgba(255, 255, 255, 0.42)';
    c.beginPath(); c.roundRect(-11.5 * sc, -11 * sc, 4.2 * sc, 24 * sc, 2 * sc); c.fill();
    c.fillStyle = '#3b0764';
    for (const [bx, by, br] of [[-5.8, 15.2, 3.2], [0.2, 16.8, 3.4], [6.2, 14.8, 3.1], [-2.8, 10.6, 2.7]]) {
      c.beginPath(); c.arc(bx * sc, by * sc, br * sc, 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.65)';
      c.beginPath(); c.arc((bx - 0.9) * sc, (by - 1.0) * sc, br * 0.34 * sc, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#3b0764';
    }

    // Domed translucent cream lid & tiny starry emblem
    c.beginPath();
    c.ellipse(0, -16 * sc, 16.5 * sc, 5.2 * sc, 0, Math.PI, Math.PI * 2);
    c.lineTo(16.5 * sc, -15 * sc);
    c.ellipse(0, -15 * sc, 16.5 * sc, 4.2 * sc, 0, 0, Math.PI);
    c.closePath();
    c.fillStyle = 'rgba(255, 252, 255, 0.96)';
    c.fill();
    c.strokeStyle = ink;
    c.lineWidth = Math.max(0.9, 1.4 * sc);
    c.stroke();

    drawCrystalStar(c, 0, 2 * sc, 6.2 * sc, t * 0.5, 2, 0.96);
    c.restore();
  }

  function drawIdleMicroActionProps(c, px, py, sc, uiS, st) {
    const { ia, iaEl, iaP, iaEnv, t, sceneMode, bodyY } = st;
    const isPerch = Boolean(st.compactPerch);
    const opaquePoseKey = st.showOpaqueAction ? (sim.activeActionPoseKey || '') : '';
    if (!isPerch && sceneMode === 'comfort' && ia !== 'sip_milk_tea' && !opaquePoseKey) {
      const basePos = activeGeom.milkTea || [168, 818];
      if (milkTeaProp.isLoaded()) {
        const img = milkTeaProp.img;
        const w = 52 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
        c.drawImage(img, px(basePos[0]) - w * 0.5, py(basePos[1] + bodyY * 0.3) - h * 0.5, w, h);
      } else {
        drawStarlightMilkTeaCup(c, px(basePos[0]), py(basePos[1] + bodyY * 0.3), sc * 1.15, t, { held: false });
      }
    }
    if (isHybridV6Manifest(activeManifest) && ia === 'warm_paws' && iaEnv > 0.02 && opaquePoseKey !== 'pose_warm_paws') {
      c.save();
      for (let bi = 0; bi < 3; bi++) {
        const bp = ((iaEl * 0.85 + bi * 0.33 + 0.12) % 1);
        const bx = px((activeGeom.neckAnchor?.[0] || 496) + 28 + Math.sin(t * 3 + bi * 2.1) * 9);
        const by = py((activeGeom.neckAnchor?.[1] || 408) - 52 - bp * 38);
        const ba = Math.sin(bp * Math.PI) * 0.62 * iaEnv;
        c.fillStyle = `rgba(255, 244, 250, ${ba.toFixed(3)})`;
        c.strokeStyle = `rgba(167, 139, 250, ${(ba * 0.72).toFixed(3)})`;
        c.lineWidth = Math.max(0.8, 1.1 * sc);
        c.beginPath(); c.ellipse(bx, by, (8.0 + bp * 4.5) * sc, (5.2 + bp * 3.0) * sc, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      }
      c.restore();
    } else if (opaquePoseKey === 'pose_warm_paws' && ia === 'warm_paws' && iaEnv > 0.02) {
      // Soft rising vapor wisps well clear of her mouth and folded paws
      c.save();
      c.lineCap = 'round';
      for (let bi = 0; bi < 2; bi++) {
        const bp = ((iaEl * 0.75 + bi * 0.5) % 1);
        const wx = px(572 + bi * 18 + Math.sin(t * 3.2 + bi * 2.0) * 6);
        const wy = py(296 - bp * 42);
        const ba = Math.sin(bp * Math.PI) * 0.58 * iaEnv;
        c.strokeStyle = `rgba(255, 240, 248, ${ba.toFixed(3)})`;
        c.lineWidth = Math.max(1.2, 2.1 * sc);
        c.beginPath();
        c.moveTo(wx, wy + 12 * sc);
        c.quadraticCurveTo(wx + 7 * sc, wy, wx - 4 * sc, wy - 14 * sc);
        c.stroke();
      }
      c.restore();
    }
    if (ia === 'chin_rest') {
      const sx0 = px(612 + Math.sin(iaEl * 2.8) * 6), sy0 = py(328 + Math.cos(iaEl * 2.2) * 5);
      drawCrystalStar(c, sx0, sy0, 9.5 * sc * (0.7 + 0.3 * iaEnv), iaEl * 2.1, 2, 0.92 * iaEnv);
    }
    if (ia === 'play_tail') {
      const relP = Number(SHARED_RULES.multiPhaseBeats?.play_tail?.releaseP) || 0.48;
      if (iaP < relP) {
        const hx = px(778 + Math.sin(iaEl * 3.0) * 8), hy = py(568 - Math.sin(iaP * Math.PI) * 14);
        drawHeartSparkle(c, hx, hy, 10.5 * sc * iaEnv, Math.sin(iaEl * 2.5) * 0.14, 0.88 * iaEnv);
      } else {
        const rp = clamp((iaP - relP) / Math.max(0.01, 1 - relP), 0, 1);
        const shock = Math.sin(Math.min(1, rp * 2.8) * Math.PI) * (1 - rp * 0.4);
        c.save();
        c.strokeStyle = `rgba(244,114,182,${(0.92 * shock).toFixed(3)})`;
        c.lineWidth = Math.max(1.8, 3.0 * sc);
        c.lineCap = 'round';
        // Cute startled '!' spark near right ear
        const ex = px(660), ey = py(146 - shock * 12);
        c.beginPath(); c.moveTo(ex, ey - 22 * sc); c.lineTo(ex, ey + 2 * sc); c.stroke();
        c.fillStyle = `rgba(251,191,36,${(0.95 * shock).toFixed(3)})`;
        c.beginPath(); c.arc(ex, ey + 11 * sc, 3.4 * sc, 0, Math.PI * 2); c.fill();
        // Energetic swoosh arcs around whipping tail
        c.strokeStyle = `rgba(129,140,248,${(0.72 * iaEnv).toFixed(3)})`;
        c.lineWidth = Math.max(1.4, 2.2 * sc);
        for (let ai = 0; ai < 2; ai++) {
          const angOff = Math.sin(iaEl * 12.0 + ai * 2.1) * 0.35;
          c.beginPath();
          c.arc(px(835), py(585), (42 + ai * 18) * sc, -0.7 + angOff, 0.6 + angOff);
          c.stroke();
        }
        c.restore();
        drawCrystalStar(c, px(866 + Math.sin(iaEl * 14) * 18), py(520 + Math.cos(iaEl * 11) * 16), 9.5 * sc, iaEl * 5.0, 1, 0.94 * iaEnv);
        drawHeartSparkle(c, px(815 + Math.cos(iaEl * 10) * 20), py(478 - rp * 32), 9.5 * sc, 0.15, 0.85 * (1 - rp * 0.5));
      }
    }
    if (ia === 'catch_star') {
      const catchP = Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54;
      const [bx0, by0] = getCatchStarStagePos(iaP);
      const caught = iaP >= catchP;
      const catchPulse = caught ? Math.sin(clamp((iaP - catchP) / 0.24, 0, 1) * Math.PI) : 0;
      const sx0 = px(bx0), sy0 = py(by0);
      if (by0 > -80) {
        const rg = c.createRadialGradient(sx0, sy0, 2 * sc, sx0, sy0, (28 + catchPulse * 20) * sc);
        rg.addColorStop(0, `rgba(253, 224, 71, ${(0.64 * Math.max(0.4, iaEnv)).toFixed(3)})`);
        rg.addColorStop(0.55, `rgba(192, 132, 252, ${(0.32 * Math.max(0.4, iaEnv)).toFixed(3)})`);
        rg.addColorStop(1, 'rgba(56, 189, 248, 0)');
        c.fillStyle = rg;
        c.beginPath(); c.arc(sx0, sy0, (28 + catchPulse * 20) * sc, 0, Math.PI * 2); c.fill();
        if (!caught) {
          for (let ti = 1; ti <= 5; ti++) {
            const [tx0, ty0] = getCatchStarStagePos(Math.max(0, iaP - ti * 0.042));
            drawCrystalStar(c, px(tx0), py(ty0), (10.5 - ti * 1.45) * sc, iaEl * 3.4 + ti, ti % 3, clamp(1 - ti * 0.16, 0.15, 0.9));
          }
        } else {
          const bp = clamp((iaP - catchP) / 0.34, 0, 1);
          if (bp < 1) {
            c.save();
            c.strokeStyle = `rgba(251,191,36,${((1 - bp) * 0.92).toFixed(3)})`;
            c.lineWidth = Math.max(1.4, 2.6 * sc * (1 - bp * 0.5));
            c.beginPath(); c.arc(sx0, sy0, (16 + easeOutCubic(bp) * 58) * sc, 0, Math.PI * 2); c.stroke();
            c.restore();
          }
        }
        if (strayStarProp.isLoaded()) {
          const img = strayStarProp.img;
          const sw0 = (44 + catchPulse * 14) * sc;
          const sh0 = sw0 * (img.naturalHeight / Math.max(1, img.naturalWidth));
          c.save();
          c.translate(sx0, sy0);
          c.rotate(caught ? Math.sin(iaEl * 5) * 0.12 : iaEl * 2.8);
          c.drawImage(img, -sw0 * 0.5, -sh0 * 0.5, sw0, sh0);
          c.restore();
        } else {
          drawCrystalStar(c, sx0, sy0, (24 + catchPulse * 7) * sc, caught ? Math.sin(iaEl * 4) * 0.25 : iaEl * 3.8, 2, 1.0);
        }
      }
    }
    if (ia === 'count_stars') {
      const stars = [[646, 194, 0.12, 0], [704, 152, 0.36, 1], [762, 188, 0.60, 2]];
      const shownPts = [];
      for (const [bx, by, th, pal] of stars) {
        if (iaP < th) continue;
        const pop = smoothStep(clamp((iaP - th) / 0.16, 0, 1)) * iaEnv;
        const fx0 = px(bx), fy0 = py(by + Math.sin(t * 2.5 + pal) * 4);
        shownPts.push([fx0, fy0, pop]);
        drawCrystalStar(c, fx0, fy0, 19.5 * sc * pop, t * 1.4 + pal, pal, 0.98 * pop);
      }
      if (shownPts.length >= 2) {
        c.save();
        c.setLineDash([5 * sc, 5 * sc]);
        c.strokeStyle = `rgba(196,181,253,${(0.75 * iaEnv).toFixed(3)})`;
        c.lineWidth = Math.max(1.0, 1.8 * sc);
        c.beginPath();
        c.moveTo(shownPts[0][0], shownPts[0][1]);
        for (let i = 1; i < shownPts.length; i++) c.lineTo(shownPts[i][0], shownPts[i][1]);
        c.stroke();
        c.restore();
      }
    }
    if (ia === 'ear_radar') {
      const tips = activeGeom.earTips || [[348, 66], [672, 66]];
      const activeIdx = Math.sin(iaEl * 9.5) >= 0 ? 0 : 1;
      const rx0 = px(tips[activeIdx][0]), ry0 = py(tips[activeIdx][1] - 10);
      c.save();
      c.lineCap = 'round';
      for (let ri = 0; ri < 3; ri++) {
        const rp = ((iaEl * 1.35 + ri * 0.33) % 1);
        const rad = (14 + rp * 44) * sc;
        const aAl = (1 - rp) * 0.88 * iaEnv;
        c.strokeStyle = ri % 2 === 0 ? `rgba(56,189,248,${aAl.toFixed(3)})` : `rgba(251,191,36,${aAl.toFixed(3)})`;
        c.lineWidth = Math.max(1.4, 2.2 * sc);
        c.beginPath();
        c.arc(rx0, ry0, rad, activeIdx === 0 ? Math.PI * 0.85 : -Math.PI * 0.35, activeIdx === 0 ? Math.PI * 1.35 : Math.PI * 0.15);
        c.stroke();
      }
      c.restore();
    }
    if (ia === 'peek_master' && iaP >= 0.45 && iaP <= 0.85) {
      if (isHybridV6Manifest(activeManifest) && !st.showOpaqueAction) {
        const er = activeGeom.eyeRightCenter || [531.5, 295.5];
        const rad = activeGeom.eyeRadiiR || [16.5, 13.5];
        const [wx0, wy0] = st.projHead ? st.projHead(er[0], er[1], 0.24) : er;
        const ecx = px(wx0), ecy = py(wy0);
        const rx = rad[0] * 1.18 * sc, ry = rad[1] * 1.24 * sc;
        c.save();
        c.translate(ecx, ecy);
        c.rotate(((st.headRotDeg || 0) * Math.PI) / 180);
        const lidGrad = c.createRadialGradient(0, -ry * 0.1, 1, 0, 0, rx * 1.1);
        lidGrad.addColorStop(0, '#fff2ee');
        lidGrad.addColorStop(0.75, '#fce5dd');
        lidGrad.addColorStop(1, 'rgba(252,229,221,0)');
        c.fillStyle = lidGrad;
        c.beginPath(); c.ellipse(0, 0, rx * 1.12, ry * 1.12, 0, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#3b2454';
        c.lineWidth = Math.max(1.8, 2.7 * sc);
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(-rx * 0.82, ry * 0.22);
        c.quadraticCurveTo(0, -ry * 0.56, rx * 0.86, ry * 0.12);
        c.stroke();
        c.lineWidth = Math.max(1.2, 1.9 * sc);
        c.beginPath();
        c.moveTo(rx * 0.72, -ry * 0.04);
        c.lineTo(rx * 1.02, -ry * 0.28);
        c.stroke();
        c.restore();
      }
      const hx = px(ANCHOR_HEAD[0] + 108), hy = py(ANCHOR_HEAD[1] - 12 - Math.sin(((iaP - 0.45) / 0.40) * Math.PI) * 14);
      drawHeartSparkle(c, hx, hy, 12.5 * sc, Math.sin(iaEl * 4) * 0.18, 0.95);
    }
    if (ia === 'music_bob') {
      c.save();
      const noteBase = [[314, 224], [714, 182], [758, 266]];
      for (let i = 0; i < 3; i++) {
        const u = ((iaEl * 0.65 + i * 0.33) % 1);
        const a = Math.sin(u * Math.PI) * 0.98 * iaEnv;
        const nx = px(noteBase[i][0] + Math.sin(t * 4.5 + i * 1.7) * 10);
        const ny = py(noteBase[i][1] - u * 44);
        const col = i === 1 ? `rgba(236,72,153,${a.toFixed(3)})` : i === 0 ? `rgba(2,132,199,${a.toFixed(3)})` : `rgba(124,58,237,${a.toFixed(3)})`;
        const s = 23.0 * sc;
        c.fillStyle = col;
        c.strokeStyle = col;
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.lineWidth = Math.max(1.8, 3.4 * sc);
        if (i === 1) {
          c.beginPath(); c.ellipse(nx - s * 0.48, ny + s * 0.35, s * 0.34, s * 0.24, -0.35, 0, Math.PI * 2); c.fill();
          c.beginPath(); c.ellipse(nx + s * 0.42, ny + s * 0.20, s * 0.34, s * 0.24, -0.35, 0, Math.PI * 2); c.fill();
          c.beginPath();
          c.moveTo(nx - s * 0.18, ny + s * 0.30); c.lineTo(nx - s * 0.18, ny - s * 0.72);
          c.lineTo(nx + s * 0.72, ny - s * 0.88); c.lineTo(nx + s * 0.72, ny + s * 0.14);
          c.stroke();
        } else {
          c.beginPath(); c.ellipse(nx, ny + s * 0.35, s * 0.36, s * 0.26, -0.35, 0, Math.PI * 2); c.fill();
          c.beginPath();
          c.moveTo(nx + s * 0.30, ny + s * 0.30); c.lineTo(nx + s * 0.30, ny - s * 0.75);
          c.quadraticCurveTo(nx + s * 0.92, ny - s * 0.52, nx + s * 0.78, ny - s * 0.12);
          c.stroke();
        }
      }
      c.restore();
    }
    if (ia === 'desk_doze') {
      c.save();
      c.lineCap = 'round';
      c.lineJoin = 'round';
      const zSpecs = [[696, 212, 26.0], [738, 160, 21.0], [774, 114, 16.5]];
      for (let zi = 0; zi < zSpecs.length; zi++) {
        const u = ((iaEl * 0.55 + zi * 0.26 + 0.18) % 1);
        const a = Math.sin(u * Math.PI) * 0.98 * iaEnv;
        if (a <= 0.03) continue;
        const zx = px(zSpecs[zi][0] + Math.sin(t * 2.1 + zi * 1.4) * 5);
        const zy = py(zSpecs[zi][1] - u * 26);
        const zs = zSpecs[zi][2] * sc;
        const drawZ = (w, strokeCol) => {
          c.strokeStyle = strokeCol;
          c.lineWidth = w;
          c.beginPath();
          c.moveTo(zx - zs * 0.45, zy - zs * 0.48);
          c.lineTo(zx + zs * 0.48, zy - zs * 0.48);
          c.lineTo(zx - zs * 0.48, zy + zs * 0.48);
          c.lineTo(zx + zs * 0.50, zy + zs * 0.48);
          c.stroke();
        };
        drawZ(Math.max(3.0, zs * 0.38), `rgba(255,255,255,${(a * 0.94).toFixed(3)})`);
        drawZ(Math.max(1.6, zs * 0.22), zi === 0 ? `rgba(79,70,229,${a.toFixed(3)})` : `rgba(124,58,237,${a.toFixed(3)})`);
      }
      c.restore();
    }
    if (ia === 'wipe_keyboard') {
      const sweep = Math.sin(iaEl * 5.2);
      for (let gi = -1; gi <= 1; gi++) {
        const u = 0.5 + clamp(sweep * 0.36 + gi * 0.18, -0.44, 0.44);
        const [gx, gy] = bilerpQuad(DESK_KB_QUAD, u, 0.45 + (gi % 2) * 0.16);
        const tw = Math.max(0, Math.sin(iaEl * 10 + gi * 2.1));
        drawCrystalStar(c, px(gx), py(gy), (10.5 + tw * 6.0) * sc, t * 3 + gi, (gi + 3) % 3, 0.94 * iaEnv);
      }
    }
    if (ia === 'double_blink_daze') {
      for (let i = 0; i < 3; i++) {
        const ang = t * 1.8 + (i * Math.PI * 2) / 3;
        drawCrystalStar(c, px(512 + Math.cos(ang) * 154), py(146 + Math.sin(ang) * 28), (12.0 + i * 1.8) * sc, t * 2 + i, i % 3, 0.95 * iaEnv);
      }
    }
  }

  function renderFrame() {
    const dims = resizeCanvas();
    syncDomOverlays(dims);
    if (dims.h > 0) {
      const quiescent = (isReducedMotionActive() || curFpsCap <= 5) &&
        !dragging && !sim.throwing && !sim.entranceActive &&
        sim.roamPhase === 'none' && sim.bugPhase === 'none' && sim.fishPhase === 'none' && sim.goodnightPhase === 'none' &&
        sim.idleAction === 'none' && (sim.t - (sim.headpatFxStart ?? -10) > 1.85) && (sim.t - (sim.pounceFxStart ?? -10) > 1.1) &&
        sim.sparkles.length === 0 && sim.keyRipples.length === 0 && sim.keyBubbles.length === 0 &&
        sim.keyGlows.size === 0 && sim.keyPressAnim.size === 0 && sim.pressedExtended.size === 0 &&
        (!sim.poseTrans || sim.poseTrans.phase === 'idle') &&
        (!sim.outfitTrans || sim.outfitTrans.phase === 'idle') &&
        (!sim.exprTrans || sim.exprTrans.phase === 'idle') &&
        sim.t >= sim.dizzyUntil && sim.t >= sim.chaseUntil && sim.t >= sim.headpatUntil &&
        sim.t >= sim.bellyPetUntil && sim.t >= sim.tailPetUntil &&
        Math.abs(sim.squashSpring.pos) <= 0.005 && Math.abs(sim.squashSpring.vel) <= 0.02;
      const renderSig = quiescent
        ? `${dims.w}x${dims.h}|${atlasLoaded ? 1 : 0}|${state.outfit}|${activeThemeMode}|${state.squeezed ? 1 : 0}|${state.framing}|${state.keyHudMode}|${state.showKeyHeatmap ? 1 : 0}|${isReducedMotionActive() ? 1 : 0}|${sim.currentV6BaseExpr || ''}|${Math.round(sim.lookX * 40)}:${Math.round(sim.lookY * 40)}|${sim.happyMix.toFixed(2)}:${sim.blinkSmoothMix.toFixed(2)}:${sim.cozyMix.toFixed(2)}|${sim.goodnightAlpha.toFixed(2)}|${sim.mouseGrabActive ? 1 : 0}|${stSceneSigSafe()}`
        : '';
      if (quiescent && !frameDirty && renderSig === lastFrameRenderSig) return;
      lastFrameRenderSig = renderSig;
      frameDirty = false;

      const dpr = fxCanvas.width / Math.max(1, dims.w);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, dims.w, dims.h);
      ctx.save();
      ctx.globalAlpha = clamp(sim.goodnightAlpha, 0, 1);

      const compactPerch = false;
      const catAwayRoaming = sim.roamPhase !== 'none' && sim.roamVisibleSwapped;
      const walkingIn = sim.catVisible && !catAwayRoaming && (Math.abs(sim.entranceOffsetX) > 1.5 || sim.entranceAlpha < 0.99);
      const useGlStage = Boolean(glRig && atlasLoaded && !state.squeezed && sim.catVisible && !walkingIn && !catAwayRoaming);

      if (state.squeezed) {
        setGlCanvasDisplay('none');
        reachCanvas.style.display = 'none';
        drawSqueezedPeek(ctx, dims);
      } else if (useGlStage) {
        setGlCanvasDisplay('block');
        const st = getStageRigScalars();
        const cam = getCameraProj(dims.w, dims.stageH);
        const sw = dims.w, sh = dims.stageH;
        const px = (bx) => (((bx - cam.cx) / 512) * cam.zoomX * 0.5 + 0.5) * sw;
        const py = (by) => (((by - cam.cy) / 512) * cam.zoomY * 0.5 + 0.5) * sh;
        const sx = (sw * 0.5 * cam.zoomX) / 512, sy = (sh * 0.5 * cam.zoomY) / 512, sc = Math.min(sx, sy);

        const isV6 = isHybridV6Manifest(activeManifest);
        const chaseSide = sim.clawSlashSide === 'right' ? 'right' : 'left';
        const leftReachW = isV6 ? sim.reachArmMix : (chaseSide === 'left' ? sim.reachArmMix : 0);
        const rightReachW = isV6 ? sim.reachArmMix : (chaseSide === 'right' ? sim.reachArmMix : 0);
        const fistHide = clamp(1 - sim.cuteFistMix, 0, 1);
        const leftPv = PIVOTS.arm_left_idle || [400, 526];
        const rightPv = PIVOTS.arm_right_idle || [624, 526];
        const leftReachDeg = clamp(clamp((leftPv[1] - (sim.cursorTargetBy ?? 320)) / 260, -1, 1) * 6.8 + Math.sin(st.t * 7.5) * 1.8, -9, 9) * leftReachW;
        const rightReachDeg = clamp(-clamp((rightPv[1] - (sim.cursorTargetBy ?? 320)) / 260, -1, 1) * 6.8 - Math.sin(st.t * 7.5) * 1.8, -9, 9) * rightReachW;
        const reachSideSign = chaseSide === 'right' ? 1 : -1;
        const reachLeanDx = clamp((sim.cursorTargetBx - 512) / 260, -1.2, 1.2) * sim.reachArmMix;
        const reachLeanDy = clamp((sim.cursorTargetBy - 360) / 260, -1.0, 0.8) * sim.reachArmMix;
        const reachAngleZ = clamp(reachLeanDx * 2.4 + reachSideSign * sim.reachArmMix * 1.4, -4.0, 4.0);
        const reachHeadTx = clamp(reachLeanDx * 3.6, -4.0, 4.0);
        const reachHeadTy = clamp(reachLeanDy * 2.4, -2.5, 2.5);
        const activeGestureEnv = (st.iaActive && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25) ? st.iaEnv : 0;
        const gMask = getIdleGestureArmMask(st.ia, activeGestureEnv, compactPerch);

        const idleGestureEnv = st.ia !== 'none' ? st.iaEnv : 0;
        const smallSimp = isSmallScaleSimplified();
        const floatBobY = (smallSimp && !isReducedMotionActive()) ? Math.sin(st.t * 1.8) * 3.5 : 0;
        const keyReachParams = smallSimp ? { activeKeyDxL: 0, centerReachL: 0, activeKeyDxR: 0, centerReachR: 0 } : getTypingCenterReachParams();
        const leftTypingBusy = smallSimp ? false : (sim.leftDown || (sim.t - sim.leftTypingBusyAt < 0.35));
        const pounceEl = st.t - (sim.pounceFxStart ?? -10);
        const pounceOn = pounceEl >= 0 && pounceEl < 1.05;
        const pounceDir = sim.pounceSide === 'right' ? 1 : -1;
        const pounceEnv = pounceOn ? Math.pow(Math.sin(clamp(pounceEl / 1.05, 0, 1) * Math.PI), 0.55) : 0;
        const pounceLeanDeg = pounceOn ? pounceDir * 9.5 * pounceEnv : 0;
        const pounceShiftX = pounceOn ? pounceDir * 68 * pounceEnv : 0;
        glRig.setExternalParams({
          t: st.t,
          reduceMotion: isReducedMotionActive(),
          compactPerch,
          simplifyProps: smallSimp,
          useArticulatedHands: !isV6 && !state.squeezed && !compactPerch && !smallSimp && !sim.cuteFistsActive,
          mouseGrabMix: (isV6 && !smallSimp && !pounceOn) ? clamp(sim.mouseGrabMix || 0, 0, 1) : 0,
          mouseGrabActive: (isV6 && !smallSimp && !pounceOn) ? Boolean(sim.mouseGrabActive) : false,
          mouseWaveDx: smallSimp ? 0 : (sim.mouseWaveDx || 0),
          mouseWaveDy: smallSimp ? 0 : (sim.mouseWaveDy || 0),
          mouseWaveTilt: smallSimp ? 0 : (sim.mouseWaveTilt || 0),
          mouseClickPulse: smallSimp ? 0 : (sim.mouseClickPulse || 0),
          leftTypingBusy,
          activeBaseExpr: isV6 ? sim.currentV6BaseExpr : undefined,
          activeKeyDxL: keyReachParams.activeKeyDxL,
          activeKeyDxR: keyReachParams.activeKeyDxR,
          centerReachL: keyReachParams.centerReachL,
          centerReachR: keyReachParams.centerReachR,
          camera: { cx: cam.cx, cy: cam.cy, normZoomX: cam.zoomX, normZoomY: cam.zoomY, scale: cam.zoomY },
          lookX: sim.lookX,
          lookY: sim.lookY,
          ParamAngleX: clamp(sim.lookX * 14 + (st.ia === 'look_around' ? (st.lookSweepYaw || 0) * 14 : 0) + reachLeanDx * 4.5 + pounceDir * pounceEnv * 18.0, -18, 18),
          ParamAngleY: clamp(-sim.lookY * 10 - (st.ia === 'count_stars' ? -9 * st.iaEnv : 0) - reachLeanDy * 3.5, -14, 14),
          ParamAngleZ: clamp(st.headRotDeg + reachAngleZ + pounceLeanDeg, -14.0, 14.0),
          ParamEyeLOpen: sim.eyeOpenL,
          ParamEyeROpen: sim.eyeOpenR,
          ParamEyeBallX: sim.lookX,
          ParamEyeBallY: sim.lookY,
          ParamBrowLY: sim.browY,
          ParamBrowRY: sim.browY,
          squintMix: sim.squintMix,
          ParamMouthOpenY: sim.mouthOpenY,
          ParamMouthForm: sim.mouthForm,
          mouthViseme: 'mouth_' + sim.mouthViseme,
          isSpeaking: sim.mouthViseme !== 'closed' && sim.mouthOpenY > 0.05,
          ParamCheek: sim.blushMix,
          ParamSmile: sim.happyMix,
          happyMix: sim.happyMix,
          blinkMix: sim.blinkSmoothMix,
          winkR: (st.ia === 'peek_master' && st.iaP >= 0.45 && st.iaP <= 0.85) ? 0.95 : 0,
          cozyMix: sim.cozyMix,
          typingMix: (smallSimp || pounceOn) ? 0 : sim.typingPostureMix,
          cuteFistsMix: sim.cuteFistMix,
          cuteFistsActive: Boolean(sim.cuteFistsActive),
          idleAction: st.ia,
          idleActionProgress: st.iaP,
          idleGestureEnv,
          sceneMode: st.sceneMode,
          chaseActive: (st.t < sim.chaseUntil && st.t >= sim.dizzyUntil) || pounceOn,
          reachMix: (smallSimp || pounceOn) ? 0 : sim.reachArmMix,
          reachGrabCurl: sim.reachGrabCurl || 0,
          clawSlashSide: chaseSide,
          cursorTargetBx: sim.cursorTargetBx ?? 512,
          cursorTargetBy: sim.cursorTargetBy ?? 360,
          deskCutY: activeGeom.deskCutY,
          hairGeometry: activeGeom.hairGeometry || null,
          breathWave: st.breathWave,
          breathPhase: st.breathPhase,
          bodyScale: st.bs,
          headScale: st.hs,
          hipAnchor: HIP_ANCHOR,
          neckAnchor: NECK_ANCHOR,
          bodyTx: pounceShiftX,
          bodyTy: floatBobY + (pounceOn ? -18 * pounceEnv : 0),
          headTx: clamp(st.headTx + reachHeadTx + pounceDir * pounceEnv * 7.5, -9.5, 9.5),
          headTy: clamp(st.headTy + reachHeadTy, -5.0, 7.0),
          earLRotDeg: st.earL,
          earRRotDeg: st.earR,
          chairBouncePos: smallSimp ? 0 : sim.sitBounceSpring.pos,
          hairBackSpring: sim.hairBackSpring.pos,
          hairFrontSpring: sim.hairFrontSpring.pos,
          lockLSpring: sim.lockLSpring.pos,
          lockRSpring: sim.lockRSpring.pos,
          ahogeSpring: sim.ahogeSpring.pos,
          dragVx: sim.dragVx,
          dragVy: sim.dragVy,
          bellySquish: sim.bellySpring.pos * 0.0028,
          squashX: st.squashX,
          squashY: st.squashY,
          tailChain: sim.tailChain,
          arms: smallSimp
            ? {
                left: { targetX: 342, targetY: 668, wristDeg: 0, tapMix: 0, tapPulse: 0, reachMix: 0, idleGestureEnv: 0, alpha: fistHide },
                right: { targetX: 682, targetY: 668, wristDeg: 0, tapMix: 0, tapPulse: 0, reachMix: 0, idleGestureEnv: 0, alpha: fistHide },
              }
            : {
                left: { ...sim.arms.left, tapDepth: sim.leftTapSmooth, reachMix: pounceOn ? 0 : leftReachW, idleGestureEnv, alpha: isV6 ? fistHide : fistHide * (1 - gMask.left), reachDeg: leftReachDeg },
                right: { ...sim.arms.right, tapDepth: sim.rightTapSmooth, reachMix: pounceOn ? 0 : rightReachW, idleGestureEnv, alpha: isV6 ? fistHide : fistHide * (1 - gMask.right), reachDeg: rightReachDeg },
              },
          leftDown: smallSimp ? false : sim.leftDown,
          rightDown: smallSimp ? false : sim.rightDown,
          leftTapPulse: smallSimp ? 0 : sim.leftTapPulse,
          rightTapPulse: smallSimp ? 0 : sim.rightTapPulse,
          fingers: smallSimp ? null : {
            left: sim.fingers.left.map((f) => ({ x: f.x, y: f.y, press: f.press, impulse: f.impulse, active: Boolean(f.active) })),
            right: sim.fingers.right.map((f) => ({ x: f.x, y: f.y, press: f.press, impulse: f.impulse, active: Boolean(f.active) })),
          },
          catAlpha: clamp(sim.goodnightAlpha, 0, 1),
          headpatActive: st.t < sim.headpatUntil,
          showOrbitStars: false,
        });
        const kbDrop = Math.max(sim.leftTapPulse, sim.rightTapPulse) * 0.65;
        if (isV6 && glRig.setKeyboardOverlay) {
          syncDeskKeyboardOverlayLayer(compactPerch, kbDrop);
        }
        glRig.render(st.t, sim.lastDt, isReducedMotionActive());

        const actionRec = (sim.activeActionPoseKey && sim.actionPoseMix >= 0.50 && !compactPerch && !smallSimp && !pounceOn)
          ? getActionFrameImg(state.outfit, sim.activeActionPoseKey)
          : null;
        const showOpaqueAction = Boolean(actionRec);
        const poseClear = !showOpaqueAction;
        const pt = sim.poseTrans || {};
        const ot = sim.outfitTrans || {};
        const roamAnt = (sim.roamPhase === 'stand_walk_out' && !sim.roamVisibleSwapped && sim.roamPlan)
          ? clamp((sim.roamElapsed / Math.max(0.01, sim.roamPlan.t1)) / 0.25, 0, 1)
          : 0;
        // Keep the rigid desk, keyboard, mouse, and chair strictly level (0°).
        // Head/body tilt, slouch droop, and wiggle animate inside Gemini-chan's ArtMesh rig only.
        const tDx = ((pt.offsetX || 0) + (pounceOn ? pounceDir * 14 * pounceEnv : 0)) * sx;
        const tDy = ((pt.offsetY || 0) + roamAnt * 6 + (pounceOn ? -6 * pounceEnv : 0)) * sy;
        const tRot = 0;
        const tSqX = (pt.sqX || 1) * (ot.sqX || 1) * (1 + roamAnt * 0.08);
        const tSqY = (pt.sqY || 1) * (ot.sqY || 1) * (1 - roamAnt * 0.10);
        if (showOpaqueAction) {
          if (glCanvas.style.opacity !== '0') glCanvas.style.opacity = '0';
          if (glCanvas.style.transform) glCanvas.style.transform = '';
          syncGlFallbackStyle();
        } else if (smallSimp) {
          // Soft floating ellipse shadow beneath desk-free small-scale bust cameo
          const shX = px(500), shY = py(612);
          const sg = ctx.createRadialGradient(shX, shY, 2, shX, shY, 158 * sc);
          sg.addColorStop(0, 'rgba(99, 102, 241, 0.14)');
          sg.addColorStop(0.55, 'rgba(139, 92, 246, 0.06)');
          sg.addColorStop(1, 'rgba(99, 102, 241, 0)');
          ctx.fillStyle = sg;
          ctx.beginPath(); ctx.ellipse(shX, shY, 158 * sc, 24 * sc, 0, 0, Math.PI * 2); ctx.fill();
        }
        if (showOpaqueAction) {
          const breathSq = 1 + Math.sin(st.breathPhase || 0) * 0.0025;
          const poseDrawScale = sim.activeActionPoseKey === 'pose_stretch_yawn'
            ? 0.90
            : (Number(actionRec.meta?.drawScale) || 1.0);
          const poseAnchorY = sim.activeActionPoseKey === 'pose_stretch_yawn' ? 842 : 770;
          ctx.save();
          const activeDeskProp = getActiveDeskTableProp();
          if (activeDeskProp?.isLoaded()) {
            ctx.drawImage(activeDeskProp.img, px(42), py(718), 940 * sx, 255 * sy);
          }
          if (deskMouseProp.isLoaded()) {
            const [mx0, my0] = activeGeom.deskMouse || [878, 804];
            const mImg = deskMouseProp.img;
            const mw = 60 * sc;
            const mh = mw * (mImg.naturalHeight / Math.max(1, mImg.naturalWidth)) * 0.92;
            ctx.save();
            ctx.translate(px(mx0), py(my0));
            ctx.rotate(0.04);
            ctx.fillStyle = 'rgba(49, 46, 129, 0.20)';
            ctx.beginPath(); ctx.ellipse(2 * sc, 4 * sc, mw * 0.44, mh * 0.42, 0, 0, Math.PI * 2); ctx.fill();
            ctx.drawImage(mImg, -mw * 0.5, -mh * 0.5, mw, mh);
            ctx.restore();
          }
          const ax = px(504), ay = py(poseAnchorY);
          ctx.translate(ax + tDx, ay + tDy);
          ctx.scale(st.squashX * breathSq * tSqX * poseDrawScale, (st.squashY / breathSq) * tSqY * poseDrawScale);
          ctx.translate(-ax, -ay);
          ctx.drawImage(actionRec.img, px(0), py(0), 1024 * sx, 1024 * sy);
          ctx.restore();
        } else {
          if (glCanvas.style.opacity !== '1') glCanvas.style.opacity = '1';
          const needsXf = Math.abs(tDx) > 0.1 || Math.abs(tDy) > 0.1 || Math.abs(tSqX - 1) > 0.002 || Math.abs(tSqY - 1) > 0.002;
          const nextXf = needsXf
            ? `translate(${tDx.toFixed(1)}px, ${tDy.toFixed(1)}px) scale(${tSqX.toFixed(3)}, ${tSqY.toFixed(3)})`
            : '';
          if (glCanvas.style.transformOrigin !== '50% 75%') glCanvas.style.transformOrigin = '50% 75%';
          if (glCanvas.style.transform !== nextXf) glCanvas.style.transform = nextXf;
          syncGlFallbackStyle();
        }

        const armJoints = glRig.getArmJoints ? glRig.getArmJoints() : null;
        if (compactPerch) {
          drawCompactPerchShadow(ctx, px, py, sc, st.squashX, st.t);
        } else if (poseClear) {
          if (!isV6 && !smallSimp && state.keyHudMode === 'desk') drawDeskKeyboardOverlay(ctx, px, py, sc, kbDrop);
          if (!smallSimp) drawDeskMouseAccessory(ctx, px, py, sc, kbDrop, st.t);
        }
        const wipeHide = st.ia === 'wipe_keyboard' ? clamp(1 - activeGestureEnv, 0, 1) : 1;
        if (armJoints && !compactPerch && !showOpaqueAction && sim.cuteFistMix < 0.35) {
          const lDeskA = armJoints.L ? armJoints.L.alpha * (isV6 ? (1 - gMask.left) * (1 - leftReachW) * wipeHide : 1) : 0;
          const rDeskA = armJoints.R ? armJoints.R.alpha * (isV6 ? (1 - gMask.right) * (1 - rightReachW) * wipeHide : 1) : 0;
          if (lDeskA > 0.03) {
            drawArticulatedAnimeHand(ctx, {
              mode: 'desk', sideSign: -1, joint: armJoints.L, fingers: sim.fingers.left,
              postureMix: compactPerch ? 0 : sim.typingPostureMix, kbDrop, tapPulse: sim.leftTapPulse,
              alpha: lDeskA, px, py, sc,
            });
          }
          if (rDeskA > 0.03) {
            drawArticulatedAnimeHand(ctx, {
              mode: 'desk', sideSign: 1, joint: armJoints.R, fingers: sim.fingers.right,
              postureMix: compactPerch ? 0 : sim.typingPostureMix, kbDrop, tapPulse: sim.rightTapPulse,
              alpha: rDeskA, px, py, sc,
            });
          }
        }
        const hasIdleGestureHand = gMask.left > 0.02 || gMask.right > 0.02 || (isV6 && st.ia === 'wipe_keyboard' && activeGestureEnv > 0.02);
        if (hasIdleGestureHand && !compactPerch && !showOpaqueAction && sim.cuteFistMix < 0.35 && sim.reachArmMix < 0.15) {
          drawIdleGestureArms(ctx, px, py, sc, st, armJoints, gMask, activeGestureEnv);
        }
        if (!compactPerch && !pounceOn && sim.reachArmMix > 0.01 && sim.cuteFistMix < 0.35 && (isV6 || armJoints)) {
          reachCanvas.style.display = 'block';
          drawExtendedGraspArm(reachCtx, dims, px, py, sc, st, armJoints, chaseSide);
        } else {
          reachCanvas.style.display = 'none';
        }

        const withBodyOverlay = (fn) => {
          ctx.save();
          if (Math.abs(st.bs - 1) > 0.001) {
            const ax = px(HIP_ANCHOR[0]), ay = py(HIP_ANCHOR[1]);
            ctx.translate(ax, ay); ctx.scale(st.bs, st.bs); ctx.translate(-ax, -ay);
          }
          fn();
          ctx.restore();
        };
        const projHead = glRig.projectHeadPoint
          ? (bx, by, z = 0.24) => glRig.projectHeadPoint(bx, by, z)
          : (bx, by) => [bx, by];

        if (poseClear) withBodyOverlay(() => drawAgeOrnamentBody(ctx, px, py, sc, state.scale, st.ornament, st.bodyY, st.t));
        if (poseClear && st.ia === 'ear_radar') {
          const tips = activeGeom.earTips || [[348, 66], [672, 66]];
          const activeIdx = Math.sin(st.iaEl * 9.5) >= 0 ? 0 : 1;
          const activeTip = tips[activeIdx];
          const [twx, twy] = projHead(activeTip[0], activeTip[1] - 8, 0.22);
          const [swx, swy] = projHead(activeTip[0], activeTip[1] - 14, 0.22);
          const tx0 = px(twx), ty0 = py(twy);
          const sign = activeIdx === 0 ? -1 : 1;
          drawCrystalStar(ctx, px(swx), py(swy), 11.5 * sc * (0.7 + 0.3 * st.iaEnv), st.iaEl * 3.5, 2, 0.94 * st.iaEnv);
          ctx.save();
          ctx.lineCap = 'round';
          for (let ri = 0; ri < 2; ri++) {
            const pArc = (st.iaEl * 1.8 + ri * 0.5) % 1;
            const aRad = (14 + pArc * 26) * sc;
            const aAl = Math.sin(pArc * Math.PI) * 0.86 * st.iaEnv;
            ctx.strokeStyle = ri === 0 ? `rgba(56,189,248,${aAl.toFixed(3)})` : `rgba(251,191,36,${aAl.toFixed(3)})`;
            ctx.lineWidth = Math.max(1.2, 2.2 * sc);
            ctx.beginPath();
            ctx.arc(tx0, ty0, aRad, sign < 0 ? Math.PI * 0.95 : -Math.PI * 0.45, sign < 0 ? Math.PI * 1.45 : Math.PI * 0.05);
            ctx.stroke();
          }
          ctx.restore();
        }
        if (poseClear && st.sceneMode === 'turbo') {
          const tips = activeGeom.earTips || [[395, 138], [593, 139]];
          for (const [idx, pt, col, pal] of [[0, tips[0], 'rgba(56,189,248,.32)', 0], [1, tips[1], 'rgba(244,114,182,.32)', 1]]) {
            const pulse = 0.78 + 0.22 * Math.sin(st.t * 7.2 + idx * 1.4);
            const [gwx, gwy] = projHead(pt[0], pt[1] + 10, 0.22);
            const gx = px(gwx), gy = py(gwy), r = 11.5 * sc * pulse, rg = ctx.createRadialGradient(gx, gy, 0.5, gx, gy, r);
            rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = rg;
            ctx.beginPath(); ctx.arc(gx, gy, r, 0, Math.PI * 2); ctx.fill();
            const [swx, swy] = projHead(pt[0] + (idx === 0 ? -10 : 10), pt[1] - 4 + Math.sin(st.t * 5.0 + idx * 1.6) * 2.5, 0.22);
            drawCrystalStar(ctx, px(swx), py(swy), 5.4 * sc * (0.85 + 0.15 * pulse), st.t * 1.4, pal, 0.76 * pulse);
          }
        }
        if (poseClear && st.t < sim.chaseUntil && st.t >= sim.dizzyUntil) drawStarryChaseEyes(ctx, px, py, sx, sy, sc, st.t, projHead);
        if (poseClear && st.t < sim.dizzyUntil) drawDizzySpirals(ctx, px, py, sx, sy, sc, st.t, projHead);
        if (poseClear) drawAgeOrnamentHead(ctx, px, py, sc, st.ornament, st.t, projHead);

        const isNightSleepVisual = poseClear && st.sceneMode === 'night' && st.t >= sim.dizzyUntil && st.t >= sim.chaseUntil && st.t >= sim.happyUntil && sim.cuteFistMix < 0.1 && sim.bugPhase === 'none' && sim.fishPhase === 'none' && st.t - sim.lastActivityAt >= 8;
        if (isNightSleepVisual) {
          const [sx0, sy0] = activeGeom.sleepCap || [595, 132];
          const [wcx, wcy] = projHead(sx0, sy0, 0.24);
          const [wrx, wry] = projHead(sx0 + 20, sy0, 0.24);
          const capX = px(wcx), capY = py(wcy);
          const capAng = Math.atan2(py(wry) - capY, px(wrx) - capX);
          const capScale = Math.hypot(wrx - wcx, wry - wcy) / 20;
          ctx.save();
          ctx.translate(capX, capY); ctx.rotate(capAng + 0.28); ctx.scale(capScale, capScale);
          if (sleepCapProp.isLoaded()) {
            const img = sleepCapProp.img;
            const w = 64 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
            ctx.drawImage(img, -w * 0.5, -h * 0.5, w, h);
          } else {
            ctx.fillStyle = '#4338ca'; ctx.strokeStyle = '#c4b5fd'; ctx.lineWidth = Math.max(1.1, 1.5 * state.scale);
            ctx.beginPath(); ctx.moveTo(-18 * state.scale, 8 * state.scale); ctx.quadraticCurveTo(2 * state.scale, -24 * state.scale, 24 * state.scale, 4 * state.scale); ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#fde68a'; ctx.beginPath(); ctx.arc(24 * state.scale, 4 * state.scale, 4.5 * state.scale, 0, Math.PI * 2); ctx.fill();
          }
          ctx.restore();
        }

        if (poseClear && sim.cuteFistMix > 0.02) {
          withBodyOverlay(() => {
            if (!isV6) drawCuteFistHands(ctx, px, py, sc, st.bodyY, sim.cuteFistMix, st.t);
            for (const [hx0, hy0, off] of [[340, 376, 0], [652, 376, 1.8]]) {
              const floatUp = ((st.t * 0.8 + off) % 1) * 28;
              const ha = Math.sin(((st.t * 0.8 + off) % 1) * Math.PI) * sim.cuteFistMix * 0.92;
              drawHeartSparkle(ctx, px(hx0 + Math.sin(st.t * 3 + off) * 7), py(hy0 - floatUp), 9.5 * sc, Math.sin(st.t * 2 + off) * 0.2, ha);
            }
          });
        }

        drawIdleMicroActionProps(ctx, px, py, sc, state.scale, { ...st, showOpaqueAction, projHead });
        drawSceneAmbience(ctx, px, py, sc, st.t, st.sceneMode, projHead);
        if (poseClear && (sim.bugPhase === 'spot' || sim.bugPhase === 'slap')) drawBugSwatGraphic(ctx, px, py, state.scale, kbDrop, st.t);
        if (sim.fishPhase !== 'none') {
          drawFishFeastEnhancer(ctx, px, py, sc, st.t);
        }
        drawHeadpatFeedback(ctx, px, py, sc, st.t, projHead);
        drawPounceTrail(ctx, px, py, sc, st.t);
        drawOrbitStarsAndSparkles(ctx, px, py, sw, sh, sc, st.t);
        if (sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done') drawGoodnightLantern(ctx, px, py, state.scale, st.t);
      } else if (atlasLoaded) {
        reachCanvas.style.display = 'none';
        setGlCanvasDisplay('none');
        drawCharacterStage(ctx, dims);
      } else {
        reachCanvas.style.display = 'none';
        setGlCanvasDisplay('none');
      }
      ctx.restore();
    } else {
      reachCanvas.style.display = 'none';
    }
    if (sim.roamPhase !== 'none' && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' && atlasLoaded) {
      drawRoamCat();
    }
  }

  function stSceneSigSafe() {
    return (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
      ? sim.debugPreview.forceScene
      : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
  }
  function drawSceneAmbience(c, px, py, sc, t, sceneMode, projHead = null) {
    c.save();
    if (sceneMode === 'academic') {
      // Subtle focus geometric ring & floating glass prism glint
      const ax = px(208), ay = py(212 + Math.sin(t * 1.4) * 5);
      c.strokeStyle = 'rgba(56, 189, 248, 0.56)';
      c.lineWidth = Math.max(1.2, 2.0 * sc);
      c.beginPath(); c.arc(ax, ay, 24 * sc, 0, Math.PI * 2); c.stroke();
      c.strokeStyle = 'rgba(99, 102, 241, 0.52)';
      c.setLineDash([4 * sc, 4 * sc]);
      c.beginPath(); c.arc(ax, ay, 31 * sc, t * 0.4, t * 0.4 + Math.PI * 1.4); c.stroke();
      c.setLineDash([]);
      // Crisp tiny diamond lens accent
      c.fillStyle = 'rgba(224, 242, 254, 0.72)';
      c.beginPath();
      c.moveTo(ax, ay - 12 * sc); c.lineTo(ax + 12 * sc, ay); c.lineTo(ax, ay + 12 * sc); c.lineTo(ax - 12 * sc, ay);
      c.closePath(); c.fill(); c.stroke();
    } else if (sceneMode === 'turbo') {
      // Soft drifting crystal-star speed glints framing both shoulders (no crude straight-line dashes)
      const off = (t * 2.2) % 1;
      for (const [bx, by, sgn, idx] of [[186, 260, -1, 0], [834, 250, 1, 1], [164, 340, -1, 2], [856, 330, 1, 0]]) {
        const p = (off + idx * 0.31) % 1;
        drawCrystalStar(c, px(bx + sgn * p * 26), py(by - p * 12), (9.0 + Math.sin(p * Math.PI) * 5.0) * sc, t * 2.2 + idx, idx, Math.sin(p * Math.PI) * 0.85);
      }
    } else if (sceneMode === 'night') {
      // Cozy crescent moon glow in upper-left sky corner
      const mx = px(208), my = py(174 + Math.sin(t * 1.1) * 4);
      const rg = c.createRadialGradient(mx, my, 2, mx, my, 42 * sc);
      rg.addColorStop(0, 'rgba(253, 224, 71, 0.42)');
      rg.addColorStop(0.6, 'rgba(129, 140, 248, 0.16)');
      rg.addColorStop(1, 'rgba(129, 140, 248, 0)');
      c.fillStyle = rg; c.beginPath(); c.arc(mx, my, 42 * sc, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fde68a'; c.strokeStyle = '#a78bfa'; c.lineWidth = Math.max(1.0, 1.5 * sc);
      c.beginPath(); c.arc(mx, my, 17 * sc, 0.25 * Math.PI, 1.75 * Math.PI, false);
      c.arc(mx + 8 * sc, my - 2 * sc, 13 * sc, 1.65 * Math.PI, 0.35 * Math.PI, true);
      c.closePath(); c.fill(); c.stroke();
      drawCrystalStar(c, px(244), py(146), 8 * sc, t * 0.8, 2, 0.9);
      drawCrystalStar(c, px(176), py(212), 6 * sc, -t * 0.6, 0, 0.82);
    } else if (sceneMode === 'comfort') {
      // Warm peach-amber comfort aura + rising steam wisps
      const cx0 = px(512), cy0 = py(450);
      const cg = c.createRadialGradient(cx0, cy0, 10 * sc, cx0, cy0, 280 * sc);
      cg.addColorStop(0, 'rgba(253, 230, 138, 0.14)');
      cg.addColorStop(0.6, 'rgba(251, 146, 60, 0.08)');
      cg.addColorStop(1, 'rgba(251, 146, 60, 0)');
      c.fillStyle = cg; c.beginPath(); c.arc(cx0, cy0, 280 * sc, 0, Math.PI * 2); c.fill();
      const basePos = activeGeom.milkTea || [168, 818];
      c.strokeStyle = 'rgba(255, 245, 235, 0.72)';
      c.lineWidth = Math.max(1.1, 1.8 * sc);
      c.lineCap = 'round';
      for (let i = 0; i < 2; i++) {
        const p = (t * 0.55 + i * 0.5) % 1;
        const sx0 = px(basePos[0] - 6 + i * 12 + Math.sin(t * 2.5 + i) * 5);
        const sy0 = py(basePos[1] - 42 - p * 36);
        c.globalAlpha = Math.sin(p * Math.PI) * 0.72;
        c.beginPath(); c.moveTo(sx0, sy0 + 8 * sc); c.quadraticCurveTo(sx0 + 6 * sc, sy0, sx0 - 4 * sc, sy0 - 10 * sc); c.stroke();
      }
    } else {
      // Casual: gentle pastel drifting starlight bubbles
      for (const [bx, by, br, ph] of [[218, 250, 9, 0.2], [798, 232, 7.5, 1.7], [826, 368, 5.5, 3.1]]) {
        const fx = px(bx + Math.sin(t * 1.1 + ph) * 6);
        const fy = py(by + Math.cos(t * 0.9 + ph) * 8);
        c.fillStyle = 'rgba(224, 231, 255, 0.34)';
        c.strokeStyle = 'rgba(167, 139, 250, 0.42)';
        c.lineWidth = Math.max(0.8, 1.2 * sc);
        c.beginPath(); c.arc(fx, fy, br * sc, 0, Math.PI * 2); c.fill(); c.stroke();
      }
    }
    c.restore();
  }
  function drawHeadpatFeedback(c, px, py, sc, t, projHead = null) {
    const el = t - (sim.headpatFxStart ?? -10);
    if (el < 0 || el >= 1.8) return;
    const u = clamp(el / 1.8, 0, 1);
    const al = Math.pow(Math.sin(u * Math.PI), 0.55) * 0.98;
    const hs = Math.max(0.75, state.scale || 1);
    const crown = activeGeom.starRingCenter || activeGeom.starCrown || [500, 126];
    const [wx, wy] = projHead ? projHead(crown[0] + 10, crown[1] + 18, 0.24) : [crown[0] + 10, crown[1] + 18];
    const hx = px(wx + Math.sin(el * 5.2) * 8);
    const hy = Math.max(22 * hs, py(wy));
    c.save();
    c.globalAlpha *= al;
    // Headpat feedback uses Q-elastic squash bounce + bangs/ahoge spring sway with generated fx-heart & fx-sparkle sprites (zero drawn hand silhouette).
    const heartSlots = [[-54 * hs, 14 * hs, 19], [0, -14 * hs, 24], [52 * hs, 12 * hs, 19]];
    for (let i = 0; i < heartSlots.length; i++) {
      const pu = clamp((el - i * 0.08) / 1.45, 0, 1);
      if (pu <= 0) continue;
      const hxH = hx + heartSlots[i][0] + Math.sin(el * 4.6 + i * 2.1) * 5.0 * hs;
      const hyH = Math.max(14 * hs, hy + heartSlots[i][1] - pu * 24 * hs);
      const pop = smoothStep(clamp(pu / 0.18, 0, 1));
      drawHeartSparkle(c, hxH, hyH, heartSlots[i][2] * sc * (0.78 + pop * 0.34), Math.sin(el * 4.2 + i) * 0.18, (1 - pu * 0.65) * 0.98);
    }
    const starSlots = [[-82 * hs, 4 * hs, 13, 0], [-28 * hs, -28 * hs, 11, 2], [32 * hs, -24 * hs, 12, 1], [80 * hs, 6 * hs, 13, 2]];
    for (let i = 0; i < starSlots.length; i++) {
      const pu = clamp((el - i * 0.06) / 1.3, 0, 1);
      if (pu <= 0) continue;
      const tw = 0.72 + 0.28 * Math.sin(t * 7.5 + i * 1.9);
      const sxH = hx + starSlots[i][0] + Math.cos(el * 3.4 + i) * 4 * hs;
      const syH = Math.max(12 * hs, hy + starSlots[i][1] - pu * 18 * hs);
      drawCrystalStar(c, sxH, syH, starSlots[i][2] * sc * tw, t * 2.2 + i, starSlots[i][3], (1 - pu * 0.7) * 0.96);
    }
    c.restore();
  }
  function drawPounceTrail(c, px, py, sc, t) {
    const el = t - (sim.pounceFxStart ?? -10);
    if (el < 0 || el >= 1.05) return;
    const u = clamp(el / 1.05, 0, 1);
    const al = Math.pow(1 - u, 0.65) * 0.96;
    const isRight = sim.pounceSide === 'right';
    const x0 = px(isRight ? 700 : 326), y0 = py(454);
    const x1 = px(isRight ? 906 : 112), y1 = py(298);
    const sampleArc = (p) => {
      const k = easeOutCubic(clamp(p, 0, 1));
      const cxM = (x0 + x1) * 0.5, cyM = (y0 + y1) * 0.5 - 46 * sc;
      const inv = 1 - k;
      return [
        inv * inv * x0 + 2 * inv * k * cxM + k * k * x1,
        inv * inv * y0 + 2 * inv * k * cyM + k * k * y1,
      ];
    };
    c.save();
    c.globalAlpha *= al;
    const leadP = clamp(u * 1.35, 0, 1);
    if (fxPouncePawProp.isLoaded()) {
      const pImg = fxPouncePawProp.img;
      const aspect = pImg.naturalHeight / Math.max(1, pImg.naturalWidth);
      // One subtle fading motion afterimage + crisp full-size fx-pounce-paw.webp slash wave (paw points top-right unflipped)
      for (const [lag, fade, mul] of [[0.16, 0.24, 0.90], [0, 1.0, 1.0]]) {
        const tp = clamp(leadP - lag, 0, 1);
        const [ax, ay] = sampleArc(tp);
        const pw = 196 * sc * mul * (1.08 - u * 0.14);
        const ph = pw * aspect;
        c.save();
        c.globalAlpha *= fade;
        c.translate(ax, ay);
        c.rotate(isRight ? 0.14 : -0.14);
        if (!isRight) c.scale(-1, 1);
        c.drawImage(pImg, -pw * 0.5, -ph * 0.5, pw, ph);
        c.restore();
      }
    } else {
      const [ax, ay] = sampleArc(leadP);
      const rg = c.createRadialGradient(ax, ay, 4 * sc, ax, ay, 54 * sc);
      rg.addColorStop(0, 'rgba(244, 114, 182, 0.65)');
      rg.addColorStop(0.55, 'rgba(129, 140, 248, 0.32)');
      rg.addColorStop(1, 'rgba(129, 140, 248, 0)');
      c.fillStyle = rg;
      c.beginPath(); c.arc(ax, ay, 54 * sc, 0, Math.PI * 2); c.fill();
    }
    const [ix, iy] = sampleArc(leadP);
    drawCrystalStar(c, ix + (isRight ? -28 : 28) * sc, iy - 34 * sc, 20 * sc * (1 - u * 0.22), t * 4.5, 1, al);
    drawCrystalStar(c, (x0 + x1) * 0.5, (y0 + y1) * 0.5 - 48 * sc, 14 * sc * (1 - u * 0.2), -t * 3.8, 2, al);
    c.restore();
  }
  function drawCrispStarFish(c, fx, fy, fScale, fRot, biteCount, t) {
    c.save();
    c.translate(fx, fy);
    c.rotate(fRot);
    c.scale(fScale, fScale);
    // Warm amber-rose halo so pale pastel fish pops clearly on both light & dark themes
    const hg = c.createRadialGradient(0, 0, 6, 0, 0, 92);
    hg.addColorStop(0, 'rgba(251, 191, 36, 0.72)');
    hg.addColorStop(0.5, 'rgba(244, 114, 182, 0.34)');
    hg.addColorStop(1, 'rgba(244, 114, 182, 0)');
    c.fillStyle = hg;
    c.beginPath(); c.arc(0, 0, 92, 0, Math.PI * 2); c.fill();
    // Small neat crescent bites on nose only so fish remains clearly recognizable
    if (biteCount > 0) {
      c.beginPath();
      c.rect(-140, -100, 280, 200);
      const bites = [[-52, -3, 14], [-40, 9, 13], [-36, -10, 12]];
      for (let b = 0; b < Math.min(3, biteCount); b++) {
        const [bx0, by0, br0] = bites[b];
        c.moveTo(bx0 + br0, by0);
        c.arc(bx0, by0, br0, 0, Math.PI * 2);
      }
      c.clip('evenodd');
    }
    c.save();
    c.shadowColor = 'rgba(30, 27, 75, 0.56)';
    c.shadowBlur = 10;
    if (starFishProp.isLoaded()) {
      const img = starFishProp.img;
      const w = 172, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
      c.drawImage(img, -w * 0.5, -h * 0.5, w, h);
    } else {
      const bg = c.createLinearGradient(-56, -26, 46, 26);
      bg.addColorStop(0, '#fef08a');
      bg.addColorStop(0.45, '#f59e0b');
      bg.addColorStop(0.8, '#f472b6');
      bg.addColorStop(1, '#818cf8');
      c.fillStyle = bg;
      c.strokeStyle = '#1e1b4b';
      c.lineWidth = 3.0;
      c.beginPath();
      c.moveTo(-56, 0); c.bezierCurveTo(-36, -32, 20, -32, 46, 0); c.bezierCurveTo(20, 32, -36, 32, -56, 0);
      c.closePath(); c.fill(); c.stroke();
      c.beginPath();
      c.moveTo(38, 0); c.quadraticCurveTo(56, -24, 74, -28); c.quadraticCurveTo(60, 0, 74, 28); c.quadraticCurveTo(56, 24, 38, 0);
      c.closePath(); c.fill(); c.stroke();
      c.fillStyle = '#1e1b4b';
      c.beginPath(); c.arc(-34, -5, 5.0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fff';
      c.beginPath(); c.arc(-35.4, -6.6, 1.8, 0, Math.PI * 2); c.fill();
    }
    c.restore();
    // Delicate rising steam curl
    c.strokeStyle = 'rgba(255, 251, 235, 0.90)';
    c.lineWidth = 2.4;
    c.lineCap = 'round';
    const wv = Math.sin(t * 5) * 4;
    c.beginPath(); c.moveTo(-8, -32); c.quadraticCurveTo(-8 + wv, -46, -6 - wv, -58); c.stroke();
    c.restore();
  }
  function drawFishFeastEnhancer(c, px, py, sc, t) {
    const ph = sim.fishPhase;
    const el = sim.fishElapsed || 0;
    const portalPt = [NECK_ANCHOR[0] + 225, NECK_ANCHOR[1] - 125];
    const eatPt = [NECK_ANCHOR[0] + 150, NECK_ANCHOR[1] - 14];
    if (el < 2.2) {
      const portalIn = el < 0.45 ? easeOutCubic(el / 0.45) : el < 1.35 ? 1 : 1 - smoothStep((el - 1.35) / 0.85);
      if (portalIn > 0.02) {
        const px0 = px(portalPt[0]), py0 = py(portalPt[1]), rad = 68 * sc * portalIn;
        c.save(); c.translate(px0, py0);
        const rg = c.createRadialGradient(0, 0, 2, 0, 0, rad * 1.3);
        rg.addColorStop(0, `rgba(255,253,240,${(0.95 * portalIn).toFixed(3)})`);
        rg.addColorStop(0.5, `rgba(196,181,253,${(0.62 * portalIn).toFixed(3)})`);
        rg.addColorStop(1, 'rgba(99,102,241,0)');
        c.fillStyle = rg; c.beginPath(); c.arc(0, 0, rad * 1.3, 0, Math.PI * 2); c.fill();
        c.rotate(t * 1.5);
        c.strokeStyle = `rgba(245,158,11,${(0.95 * portalIn).toFixed(3)})`;
        c.lineWidth = Math.max(2.0, 3.0 * sc);
        c.beginPath(); c.arc(0, 0, rad * 0.8, 0, Math.PI * 2); c.stroke();
        c.rotate(-t * 3.8);
        c.strokeStyle = `rgba(99,102,241,${(0.92 * portalIn).toFixed(3)})`;
        c.setLineDash([7 * sc, 5 * sc]);
        c.beginPath(); c.arc(0, 0, rad * 0.56, 0, Math.PI * 2); c.stroke();
        c.setLineDash([]);
        c.restore();
      }
    }
    if (el >= 0.35 && el < 4.0) {
      let fx = portalPt[0], fy = portalPt[1], fScale = 1.0, fRot = -0.2, biteCount = 0;
      if (el < 1.2) {
        const u = smoothStep((el - 0.35) / 0.85);
        fScale = lerp(0.28, 1.05, u);
        fy += Math.sin(t * 4) * 5;
      } else if (el < 2.2) {
        const u = easeInOutCubic((el - 1.2) / 1.0);
        fx = lerp(portalPt[0], eatPt[0], u);
        fy = lerp(portalPt[1], eatPt[1], u) - Math.sin(u * Math.PI) * 56;
        fScale = lerp(1.05, 1.12, u);
        fRot = lerp(-0.24, -0.1, u);
        for (let ti = 1; ti <= 3; ti++) {
          const tu = Math.max(0, u - ti * 0.09);
          drawCrystalStar(c, px(lerp(portalPt[0], eatPt[0], tu)), py(lerp(portalPt[1], eatPt[1], tu) - Math.sin(tu * Math.PI) * 56), (14 - ti * 2.5) * sc, t * 4 + ti, ti % 3, 0.92 - ti * 0.16);
        }
      } else {
        const mEl = el - 2.2;
        fx = eatPt[0] + Math.sin(mEl * 9) * 5;
        fy = eatPt[1] - Math.abs(Math.sin(mEl * 10)) * 8;
        fScale = 1.15;
        fRot = -0.1 + Math.sin(mEl * 11) * 0.1;
        biteCount = el < 2.75 ? 0 : el < 3.45 ? 1 : 2;
      }
      drawCrispStarFish(c, px(fx), py(fy), sc * fScale, fRot, biteCount, t);
    }
    if (ph === 'munch') {
      const mx = px(eatPt[0]), my = py(eatPt[1]);
      drawHeartSparkle(c, mx + 50 * sc, my - 34 * sc, 15 * sc, Math.sin(t * 7) * 0.2, 0.96);
      drawHeartSparkle(c, mx - 46 * sc, my - 46 * sc, 12.5 * sc, -Math.sin(t * 7) * 0.2, 0.92);
      drawCrystalStar(c, mx + 64 * sc, my + 12 * sc, 12 * sc, t * 3, 2, 0.94);
    }
    for (const cr of sim.fishCrumbs) {
      const p = clamp(cr.age / Math.max(0.01, cr.dur), 0, 1);
      const al = (1 - p) * (1 - p) * 0.95;
      if (al <= 0.02) continue;
      const cxp = px(eatPt[0] + (cr.x - NECK_ANCHOR[0]) + cr.vx * cr.age);
      const cyp = py(eatPt[1] + (cr.y - (NECK_ANCHOR[1] - 42)) + cr.vy * cr.age + 45 * cr.age * cr.age);
      if (cr.kind === 'star') drawCrystalStar(c, cxp, cyp, cr.size * 1.7 * sc, cr.rot + cr.age * 4, cr.pal, al);
      else {
        c.save(); c.globalAlpha *= al;
        c.fillStyle = cr.pal === 0 ? '#fde047' : cr.pal === 1 ? '#f472b6' : '#f59e0b';
        c.beginPath(); c.arc(cxp, cyp, cr.size * 1.25 * sc, 0, Math.PI * 2); c.fill();
        c.restore();
      }
    }
    if (ph === 'bloom') {
      const bp = clamp((el - 4.0) / 1.4, 0, 1);
      const bx = px(ANCHOR_HEAD[0]), by = py(ANCHOR_HEAD[1] + 220);
      const alB = Math.pow(1 - bp, 0.65);
      c.save();
      c.strokeStyle = `rgba(255, 255, 255, ${(alB * 0.72).toFixed(3)})`;
      c.lineWidth = Math.max(3.5, 6.5 * sc * (1 - bp * 0.35));
      c.beginPath(); c.arc(bx, by, (36 + easeOutCubic(bp) * 195) * sc, 0, Math.PI * 2); c.stroke();
      c.strokeStyle = `rgba(244, 114, 182, ${(alB * 0.96).toFixed(3)})`;
      c.lineWidth = Math.max(2.2, 4.0 * sc * (1 - bp * 0.35));
      c.beginPath(); c.arc(bx, by, (36 + easeOutCubic(bp) * 195) * sc, 0, Math.PI * 2); c.stroke();
      c.strokeStyle = `rgba(251, 191, 36, ${(alB * 0.96).toFixed(3)})`;
      c.lineWidth = Math.max(1.8, 3.2 * sc * (1 - bp * 0.4));
      c.beginPath(); c.arc(bx, by, (24 + easeOutCubic(bp) * 145) * sc, 0, Math.PI * 2); c.stroke();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + bp * 0.9;
        drawCrystalStar(c, bx + Math.cos(a) * (36 + bp * 175) * sc, by + Math.sin(a) * (30 + bp * 135) * sc, 15.5 * sc * (1 - bp * 0.25), a, i % 3, alB * 0.96);
      }
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - bp * 1.1;
        drawHeartSparkle(c, bx + Math.cos(a) * (42 + bp * 150) * sc, by + Math.sin(a) * (34 + bp * 118) * sc, 13.5 * sc * (1 - bp * 0.25), a, alB * 0.96);
      }
      c.restore();
    }
  }
  function drawOrbitStarsAndSparkles(c, px, py, sw, sh, sc, t) {
    for (const st of ORBIT_STARS) {
      const sxp = px(st.x), syp = py(st.y + Math.sin(t * st.speed + st.phase) * 7);
      const orbAlpha = 0.52 + 0.34 * (0.5 + 0.5 * Math.sin(t * 1.35 + st.phase));
      if (sxp >= 4 && sxp <= sw - 4 && syp >= 4 && syp <= sh - 4) {
        drawCrystalStar(c, sxp, syp, st.r * sc, 0.08 * Math.sin(t * 0.9 + st.phase), st.pal, orbAlpha);
      }
    }
    for (const sp of sim.sparkles) {
      const p = clamp(sp.age / Math.max(0.01, sp.dur), 0, 1);
      const lift = (1 - Math.exp(-sp.age * 2.4)) / 2.4;
      const sway = Math.sin(sp.age * sp.swayFreq + sp.phase) * sp.swayAmp * Math.min(1, sp.age * 2.2);
      const sxp = px(sp.x + sp.vx * lift + sway);
      const syp = py(sp.y + sp.vy * lift - 18 * lift);
      const fadeIn = smoothStep(clamp(sp.age / 0.14, 0, 1));
      const fadeOut = (1 - p) * Math.exp(-p * 1.35);
      const alpha = clamp(fadeIn * fadeOut * sp.maxAlpha, 0, 0.85);
      if (alpha <= 0.01) continue;
      if (sp.kind === 'heart') {
        drawHeartSparkle(c, sxp, syp, sp.size * (0.9 + 0.2 * Math.sin(sp.age * 6)) * sc, Math.sin(sp.age * 4 + sp.phase) * 0.22, alpha);
      } else if (sp.kind === 'orb') {
        const pal = STAR_PALETTES[sp.pal % STAR_PALETTES.length];
        const col = pal[(sp.pal + 1) % pal.length];
        const rad = sp.size * (0.85 + 0.25 * Math.sin(sp.age * 5 + sp.phase)) * sc;
        const rg = c.createRadialGradient(sxp, syp, 0.4, sxp, syp, rad);
        rg.addColorStop(0, `rgba(255,255,255,${(alpha * 1.05).toFixed(3)})`);
        rg.addColorStop(0.45, col);
        rg.addColorStop(1, 'rgba(255,255,255,0)');
        c.save(); c.globalAlpha *= alpha; c.fillStyle = rg;
        c.beginPath(); c.arc(sxp, syp, rad, 0, Math.PI * 2); c.fill();
        c.restore();
      } else {
        drawCrystalStar(c, sxp, syp, sp.size * (1 - p * 0.25) * sc, sp.rot + sp.age * 0.85, sp.pal, alpha);
      }
    }
  }

  const _part_hands = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createHandsRenderer)(overlayStageCtx);
  const { drawArticulatedAnimeHand, drawCuteFistHands, drawDeskMouseAccessory, drawExtendedGraspArm, drawIdleGestureArms, getKbBounds, getKeycapStagePos, solveTwoBoneIK2D, stepTenFingers } = _part_hands;

  function drawGeminiStarRing(c, px, py, sc, t, projHead = null) {
    const center = activeGeom.starRingCenter || activeGeom.starCrown || [496, 108];
    const bob = Math.sin(t * 1.5) * 2.0;
    let cx, cy, rx, ry, rot = 0, ringScale = 1;
    if (projHead) {
      const [wcx, wcy] = projHead(center[0], center[1] + bob, 0.24);
      const [wrx, wry] = projHead(center[0] + 52, center[1] + bob, 0.24);
      const [wdx, wdy] = projHead(center[0], center[1] + bob + 15, 0.24);
      cx = px(wcx); cy = py(wcy);
      rx = Math.max(4, Math.hypot(px(wrx) - cx, py(wry) - cy));
      ry = Math.max(2, Math.hypot(px(wdx) - cx, py(wdy) - cy));
      rot = Math.atan2(py(wry) - cy, px(wrx) - cx);
      ringScale = rx / Math.max(1, 52 * sc);
    } else {
      cx = px(center[0]);
      cy = py(center[1] + bob);
      rx = 52 * sc;
      ry = 15 * sc;
    }
    const uSc = sc * ringScale;
    c.save();
    c.translate(cx, cy);
    const aura = c.createRadialGradient(0, 0, 2 * uSc, 0, 0, 68 * uSc);
    aura.addColorStop(0, 'rgba(254,240,138,0.40)');
    aura.addColorStop(0.42, 'rgba(167,139,250,0.30)');
    aura.addColorStop(0.76, 'rgba(56,189,248,0.18)');
    aura.addColorStop(1, 'rgba(244,114,182,0)');
    c.fillStyle = aura;
    c.beginPath();
    c.arc(0, 0, 68 * uSc, 0, Math.PI * 2);
    c.fill();

    c.rotate(rot - 0.08 + Math.sin(t * 1.1) * 0.04);
    c.strokeStyle = 'rgba(30,27,75,0.28)';
    c.lineWidth = Math.max(2.6, 5.2 * uSc);
    c.beginPath();
    c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    c.stroke();

    const ringGrad = c.createLinearGradient(-rx, -ry, rx, ry);
    ringGrad.addColorStop(0, '#38bdf8');
    ringGrad.addColorStop(0.32, '#c084fc');
    ringGrad.addColorStop(0.66, '#f472b6');
    ringGrad.addColorStop(1, '#fef08a');
    c.globalAlpha *= 0.96;
    c.strokeStyle = ringGrad;
    c.lineWidth = Math.max(2.0, 3.4 * uSc);
    c.beginPath();
    c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    c.stroke();

    c.strokeStyle = 'rgba(255,255,255,0.82)';
    c.lineWidth = Math.max(0.9, 1.4 * uSc);
    c.beginPath();
    c.ellipse(0, 0, rx * 0.95, ry * 0.89, 0, 0, Math.PI * 2);
    c.stroke();

    const starCols = ['#38bdf8', '#a78bfa', '#f472b6', '#fde68a'];
    for (let i = 0; i < 4; i++) {
      const ang = t * 1.35 + (i * Math.PI) / 2;
      const sx0 = Math.cos(ang) * rx;
      const sy0 = Math.sin(ang) * ry;
      const sr = (6.2 + Math.sin(t * 3 + i) * 1.1) * uSc;
      c.save();
      c.translate(sx0, sy0);
      c.rotate(ang * 0.5);
      c.fillStyle = starCols[i];
      c.strokeStyle = 'rgba(255,255,255,0.88)';
      c.lineWidth = Math.max(0.7, 1.0 * sc);
      c.beginPath();
      c.moveTo(0, -sr);
      c.quadraticCurveTo(sr * 0.2, -sr * 0.2, sr * 0.9, 0);
      c.quadraticCurveTo(sr * 0.2, sr * 0.2, 0, sr);
      c.quadraticCurveTo(-sr * 0.2, sr * 0.2, -sr * 0.9, 0);
      c.quadraticCurveTo(-sr * 0.2, -sr * 0.2, 0, -sr);
      c.closePath();
      c.fill();
      c.stroke();
      c.restore();
    }
    c.restore();
  }

  function drawAgeOrnamentBody(c, px, py, sc, uiS, ornament, bodyY, t) {
    if (ornament === 'kitten_bows') {
      const bb = activeGeom.bellBow || [512, 460];
      const bx = px(bb[0] + sim.lookX * 2.1), by = py(bb[1] + bodyY * 0.7);
      if (bellBowProp.isLoaded()) {
        const img = bellBowProp.img;
        const w = 34 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
        c.drawImage(img, bx - w * 0.5, by - h * 0.5, w, h);
        return;
      }
      c.fillStyle = '#f9a8d4'; c.strokeStyle = '#312e81'; c.lineWidth = Math.max(1, 1.5 * sc);
      for (const [dx, rot] of [[-7.5, -0.28], [7.5, 0.28]]) {
        c.beginPath(); c.ellipse(bx + dx * sc, by, 7 * sc, 4.5 * sc, rot, 0, Math.PI * 2); c.fill(); c.stroke();
      }
      c.fillStyle = '#fde047'; c.beginPath(); c.arc(bx, by + 3.2 * sc, 4.4 * sc, 0, Math.PI * 2); c.fill(); c.stroke();
    }
  }

  function drawAgeOrnamentHead(c, px, py, sc, ornament, t, projHead = null) {
    if (ornament === 'kitten_bows') {
      // Pastel twin bow/ribbon accents near ear bases
      const [sr0, sr1] = activeGeom.starRibbon || [[376, 154], [648, 154]];
      for (const [pt, colA, colB, tilt] of [[sr0, '#f9a8d4', '#fbcfe8', -0.35], [sr1, '#c4b5fd', '#ddd6fe', 0.35]]) {
        const [wx, wy] = projHead ? projHead(pt[0], pt[1] + Math.sin(t * 3.8) * 2.2, 0.24) : [pt[0], pt[1] + Math.sin(t * 3.8) * 2.2];
        const bx = px(wx), by = py(wy);
        c.save();
        c.translate(bx, by);
        c.rotate(tilt);
        c.fillStyle = colA; c.strokeStyle = '#4c1d95'; c.lineWidth = Math.max(1, 1.4 * sc);
        for (const sgn of [-1, 1]) {
          c.beginPath(); c.ellipse(sgn * 8.5 * sc, 0, 8.5 * sc, 5.4 * sc, sgn * 0.25, 0, Math.PI * 2); c.fill(); c.stroke();
          c.fillStyle = colB;
          c.beginPath(); c.moveTo(sgn * 3 * sc, 3 * sc); c.lineTo(sgn * 9 * sc, 14 * sc); c.lineTo(sgn * 1 * sc, 13 * sc); c.closePath(); c.fill(); c.stroke();
          c.fillStyle = colA;
        }
        c.fillStyle = '#fef08a';
        c.beginPath(); c.arc(0, 0, 3.8 * sc, 0, Math.PI * 2); c.fill(); c.stroke();
        c.restore();
      }
    } else if (ornament === 'teen_clips' || ornament === 'star_hairpins') {
      // Glowing twin crystal star clips
      const [sr0, sr1] = activeGeom.starRibbon || [[376, 154], [648, 154]];
      for (const [idx, pt] of [[0, sr0], [1, sr1]]) {
        const [wx, wy] = projHead ? projHead(pt[0], pt[1], 0.24) : pt;
        const cx0 = px(wx), cy0 = py(wy);
        if (starHairpinsProp.isLoaded()) {
          const img = starHairpinsProp.img;
          const w = 26 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
          c.drawImage(img, cx0 - w * 0.5, cy0 - h * 0.5, w, h);
          continue;
        }
        drawCrystalStar(c, cx0, cy0, 13 * sc, (idx ? -0.18 : 0.18) + Math.sin(t * 2.2) * 0.08, idx, 0.98);
      }
    } else if (ornament === 'star_ring' || ornament === 'star_crown') {
      // Halo ring removed per Round-3 visual preference; keep drawGeminiStarRing definition & landmark intact.
    }
  }

  function drawRoamHomeTrail(c, px, py, sc, t) {
    const pts = [[520, 690, -0.25], [420, 715, -0.45], [310, 705, -0.58], [205, 670, -0.72]];
    c.save();
    for (let i = 0; i < pts.length; i++) {
      const [bx, by, rot] = pts[i];
      const pulse = 0.28 + 0.34 * (0.5 + 0.5 * Math.sin(t * 4.2 - i * 1.1));
      const x = px(bx), y = py(by);
      c.save();
      c.translate(x, y); c.rotate(rot); c.globalAlpha *= pulse;
      c.fillStyle = i % 2 === 0 ? '#f472b6' : '#a78bfa';
      c.beginPath(); c.ellipse(0, 2 * sc, 7 * sc, 5.5 * sc, 0, 0, Math.PI * 2); c.fill();
      for (const [dx, dy] of [[-7, -5], [-2.5, -8], [2.5, -8], [7, -5]]) {
        c.beginPath(); c.arc(dx * sc, dy * sc, 2.3 * sc, 0, Math.PI * 2); c.fill();
      }
      c.restore();
    }
    const glStageActive = Boolean(glRig && atlasLoaded && !state.squeezed && sim.catVisible && Math.abs(sim.entranceOffsetX) <= 1.5 && sim.entranceAlpha >= 0.99 && sim.roamPhase === 'none');
    if (glStageActive && !sim.roamPhase?.startsWith?.('stand')) {
      for (const hName of ['hand_L', 'hand_R']) {
        const hb = glRig.getLayerWorldBox(hName);
        if (!hb) continue;
        c.save();
        c.globalCompositeOperation = 'destination-out';
        c.fillStyle = 'rgba(0,0,0,0.88)';
        c.beginPath();
        c.ellipse(px(hb.cx), py(hb.cy), Math.max(8, hb.w * 0.44 * sc), Math.max(8, hb.h * 0.44 * sc), 0, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }
    }
    c.restore();
  }

  function drawCharacterStage(c, dims) {
    const sw = dims.w, sh = dims.stageH, cam = getCameraProj(sw, sh), t = sim.t, uiS = state.scale;
    const px = (bx) => (((bx - cam.cx) / 512) * cam.zoomX * 0.5 + 0.5) * sw;
    const py = (by) => (((by - cam.cy) / 512) * cam.zoomY * 0.5 + 0.5) * sh;
    const sx = (sw * 0.5 * cam.zoomX) / 512, sy = (sh * 0.5 * cam.zoomY) / 512, sc = Math.min(sx, sy);
    const layers = activeLayers;
    const ov = Number(sim.milestone.overallScale || 1);
    const bs = Number(sim.milestone.torsoScale || sim.milestone.bodyScale || 1) * ov;
    const hs = Number(sim.milestone.headScale || 1) * ov;
    const poise = Number(sim.milestone.poiseFactor || 1);
    const ornament = sim.milestone.ornament || 'kitten_bows';
    const sceneMode = (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
      ? sim.debugPreview.forceScene
      : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
    const catAwayRoaming = sim.roamPhase !== 'none';
    const entX = sim.entranceOffsetX, entY = sim.entranceHopY, entAlpha = clamp(sim.entranceAlpha, 0, 1);
    const walkingIn = sim.catVisible && !catAwayRoaming && (Math.abs(entX) > 1.5 || entAlpha < 0.99);
    const neckShiftY = (NECK_ANCHOR[1] - HIP_ANCHOR[1]) * (bs - 1), headPv = PIVOTS.head_base || [498, 468];

    const iaActive = !walkingIn && !catAwayRoaming && sim.idleAction !== 'none' && (t - sim.idleActionStart) < sim.idleActionDur;
    const iaEl = iaActive ? Math.max(0, t - sim.idleActionStart) : 0;
    const iaP = iaActive ? clamp(iaEl / Math.max(0.01, sim.idleActionDur), 0, 1) : 0;
    const iaEnv = iaActive ? Math.sin(iaP * Math.PI) : 0;
    const isStretchYawn = iaActive && sim.idleAction === 'stretch_yawn';
    const isEarRadar = iaActive && sim.idleAction === 'ear_radar';
    const isDeskDoze = iaActive && sim.idleAction === 'desk_doze';
    const isFishMunch = sim.fishPhase === 'munch';
    const munchBounce = isFishMunch ? Math.abs(Math.sin((sim.fishElapsed - 2.2) * 11.5)) * 4.5 : 0;

    const breathFreq = isDeskDoze ? (1.15 * Math.PI * 2) : (2.15 * (0.85 + 0.15 * poise));
    const breath = Math.sin(t * breathFreq) * (isDeskDoze ? 1.35 : 1.0) * poise;
    const stretchOffsetY = isStretchYawn ? -7.0 * iaEnv : 0;
    const dozeSnortBounce = isDeskDoze && iaP > 0.82 ? -Math.sin(((iaP - 0.82) / 0.18) * Math.PI) * 3.5 : 0;
    const dozeNodY = isDeskDoze ? (5.0 * smoothStep(Math.min(1, iaP * 3.2)) * smoothStep(Math.min(1, (1 - iaP) * 4.2)) + dozeSnortBounce) : 0;
    const radarTiltDeg = isEarRadar ? Math.sin(iaP * Math.PI * 2.4) * 7.0 * smoothStep(Math.min(1, iaP * 4)) * smoothStep(Math.min(1, (1 - iaP) * 4)) : 0;

    const chairY = sim.sitBounceSpring.pos * 0.18 + breath * 1.4;
    const bodyY = breath * 2.2 + sim.sitBounceSpring.pos * 0.22 + stretchOffsetY * 0.85 - munchBounce * 0.4;
    const typingHeadTilt = clamp(sim.typingFocusMix * sim.typingGazeSmoothX * 2.0, -0.9, 0.9);
    const cuteHeadBob = sim.cuteFistMix * Math.sin(t * 7.2) * 2.4;
    const headRotDeg = sim.lookX * 3.1 + Math.sin(t * 1.35) * 0.5 * poise + typingHeadTilt + radarTiltDeg + cuteHeadBob + (t < sim.dizzyUntil ? Math.sin(t * 16) * 6.5 : 0);
    const headTx = sim.lookX * 7.5;
    const headTy = sim.lookY * 4.5 + bodyY * 0.9 + sim.typingFocusMix * 3.0 + stretchOffsetY * 0.2 + dozeNodY + munchBounce;
    const bellySq = clamp(sim.bellySpring.pos * 0.0028, -0.08, 0.08);

    function applyTransform(o) {
      const sm = o.scaleMode || 'none';
      if (sm === 'body' || sm === 'hair_back' || sm === 'head') {
        c.translate(entX * sx, (entY + (sm !== 'body' ? neckShiftY : 0)) * sy);
        if (Math.abs(sim.entranceTiltDeg) > 0.01) {
          const tx0 = px(HIP_ANCHOR[0]), ty0 = py(HIP_ANCHOR[1]);
          c.translate(tx0, ty0); c.rotate((sim.entranceTiltDeg * Math.PI) / 180); c.translate(-tx0, -ty0);
        }
        if (sm === 'body' && Math.abs(bs - 1) > 0.001) {
          const ax = px(HIP_ANCHOR[0]), ay = py(HIP_ANCHOR[1]); c.translate(ax, ay); c.scale(bs, bs); c.translate(-ax, -ay);
        } else if (sm === 'hair_back' && (Math.abs(hs - 1) > 0.001 || Math.abs(bs - 1) > 0.001)) {
          const ax = px(NECK_ANCHOR[0]), ay = py(NECK_ANCHOR[1]); c.translate(ax, ay); c.scale(hs, (hs + bs) * 0.5); c.translate(-ax, -ay);
        } else if (sm === 'head' && Math.abs(hs - 1) > 0.001) {
          const ax = px(NECK_ANCHOR[0]), ay = py(NECK_ANCHOR[1]); c.translate(ax, ay); c.scale(hs, hs); c.translate(-ax, -ay);
        }
      }
      if (o.bellySquish && Math.abs(bellySq) > 0.001) {
        const bx = px(HIP_ANCHOR[0]), by = py((HIP_ANCHOR[1] + NECK_ANCHOR[1]) * 0.55);
        c.translate(bx, by); c.scale(1 + bellySq, 1 - bellySq * 0.85); c.translate(-bx, -by);
      }
      if (o.headWarp) {
        c.translate(px(headPv[0] + headTx), py(headPv[1] + headTy));
        c.rotate((headRotDeg * Math.PI) / 180);
        c.translate(-px(headPv[0]), -py(headPv[1]));
      }
      if (o.rotDeg && o.piv) {
        const rx = px(o.piv[0]), ry = py(o.piv[1]); c.translate(rx, ry); c.rotate((o.rotDeg * Math.PI) / 180); c.translate(-rx, -ry);
      }
    }
    function withRig(o, fn) { c.save(); applyTransform(o); fn(); c.restore(); }
    function drawSprite(name, o = {}) {
      const meta = layers[name];
      if (!meta || (o.alpha != null && o.alpha <= 0.01)) return;
      c.save();
      if (o.alpha != null) c.globalAlpha *= clamp(o.alpha, 0, 1);
      // Transform BEFORE clipPts so clip tracks scaled body/head coordinates and never exposes chin seam!
      applyTransform(o);
      if (o.clipPts) { polyPath(c, o.clipPts, px, py); c.clip(); }
      c.drawImage(atlasImg, ...meta.atlas, px(meta.orig[0] + (o.tx || 0)), py(meta.orig[1] + (o.ty || 0)), meta.orig[2] * sx, meta.orig[3] * sy);
      c.restore();
    }

    const isV6 = isHybridV6Manifest(activeManifest);
    const compactPerch = false;
    const tailDrawOpts = {
      tx: sim.lookX * 1.3 + Math.sin(t * 2.2) * 3.5 * poise,
      ty: bodyY * 0.5 + Math.cos(t * 1.9) * 2.2 * poise,
      rotDeg: sim.tailSpring.pos * 0.48 + Math.sin(t * (t < sim.tailPetUntil ? 11.5 : 2.2 * (0.85 + 0.15 * poise))) * ((t < sim.tailPetUntil ? 8.0 : 2.0) * poise),
      piv: PIVOTS.tail || [798, 695],
      scaleMode: 'body',
    };

    if (!sim.catVisible || walkingIn || catAwayRoaming) {
      if (!compactPerch) {
        drawSprite('chair_back', {});
        c.save();
        const grad = c.createLinearGradient(px(540), py(460), px(820), py(760));
        grad.addColorStop(0, '#363b64'); grad.addColorStop(1, '#1d2241');
        c.fillStyle = grad; c.strokeStyle = '#1c1836'; c.lineWidth = Math.max(1.2, 2.2 * sc);
        for (const p of [EMPTY_CHAIR.backPoly || [[675, 535], [790, 520], [830, 638], [712, 680], [646, 616]], EMPTY_CHAIR.seatPoly || [[542, 668], [740, 636], [826, 708], [740, 778], [556, 764], [506, 714]]]) {
          polyPath(c, p, px, py); c.fill(); c.stroke();
        }
        c.fillStyle = '#ddd6fe'; polyPath(c, EMPTY_CHAIR.trimPoly || [[574, 704], [710, 682], [724, 720], [590, 742]], px, py); c.fill();
        drawSprite('torso_body', { clipPts: EMPTY_CHAIR.casterClip || [[480, 845], [850, 845], [850, 990], [480, 990]] });
        c.fillStyle = '#e5dafc'; c.strokeStyle = '#30234e';
        polyPath(c, EMPTY_CHAIR.armrestPoly || [[638, 608], [768, 618], [770, 640], [636, 630]], px, py); c.fill(); c.stroke();
        c.restore();
        const activeDeskProp = getActiveDeskTableProp();
        if (activeDeskProp?.isLoaded()) {
          c.drawImage(activeDeskProp.img, px(42), py(718), 940 * sx, 255 * sy);
        }
        drawSprite('keyboard_fg', { clipPts: activeGeom.deskEmptyClip || [[44, 566], [204, 566], [448, 706], [448, 992], [44, 992]] });
      }
      if (catAwayRoaming) {
        if (!compactPerch && state.keyHudMode === 'desk') drawDeskKeyboardOverlay(c, px, py, sc, 0);
        if (!compactPerch) drawDeskMouseAccessory(c, px, py, sc, 0, t);
        drawRoamHomeTrail(c, px, py, sc, t);
        drawOrbitStarsAndSparkles(c, px, py, sw, sh, sc, t);
        return;
      }
    } else if (!compactPerch && !isV6) {
      drawSprite('chair_back', { tx: sim.lookX * 1.5, ty: chairY });
    }
    if (!sim.catVisible) return;

    if (walkingIn && hasFullRoamSprites()) {
      const wf = resolveWalkFrame(state.outfit, sim.walkStridePhase);
      const useB = (Math.floor(sim.walkStridePhase / Math.PI) % 2) === 1;
      const rec = wf.rec;
      const fallbackProp = useB ? (roamWalkBProp.isLoaded() ? roamWalkBProp : roamWalkAProp) : (roamWalkAProp.isLoaded() ? roamWalkAProp : roamWalkBProp);
      const walkImg = rec ? rec.img : (state.outfit !== 'starry-jk' && fallbackProp.isLoaded() ? fallbackProp.img : null);
      if (walkImg) {
        const shoeYNorm = Number(rec?.meta?.shoeY) || (486 / 512);
        const boxS = Math.min(sw, sh) * 0.56;
        // Ground walking sprite on the floor to the RIGHT of the empty chair (never on seat cushion/keyboard)
        const fx = px(665 + clamp(entX, 0, 260) * 0.72);
        const fy = py(948 + entY);
        c.save();
        if (entAlpha < 0.999) c.globalAlpha *= entAlpha;
        const sRad = Math.max(10, boxS * 0.22);
        const sg = c.createRadialGradient(fx, fy, 1, fx, fy, sRad);
        sg.addColorStop(0, 'rgba(49, 46, 129, 0.24)');
        sg.addColorStop(1, 'rgba(79, 70, 229, 0)');
        c.fillStyle = sg;
        c.beginPath(); c.ellipse(fx, fy, sRad, Math.max(4, sRad * 0.22), 0, 0, Math.PI * 2); c.fill();
        c.translate(fx, fy);
        c.rotate(((sim.entranceTiltDeg || 0) * Math.PI) / 180);
        c.drawImage(walkImg, -boxS * 0.5, -boxS * shoeYNorm, boxS, boxS);
        c.restore();
        return;
      }
    }

    c.save();
    if (entAlpha < 0.999) c.globalAlpha *= entAlpha;

    drawSprite('tail', tailDrawOpts);
    if (isV6 && !walkingIn && !compactPerch) {
      drawSprite('chair_back', { tx: sim.lookX * 1.5, ty: chairY });
    }
    if (walkingIn && !isV6) {
      withRig({ scaleMode: 'body' }, () => drawRoamLegs(c, px, py, sc, sim.walkStridePhase, true));
    }
    drawSprite('hair_back', { tx: -sim.lookX * 2.5 + sim.hairBackSpring.pos, ty: -sim.lookY * 1.1 + breath * 1.1 + stretchOffsetY * 0.4, scaleMode: 'hair_back' });
    let v6Pose = null;
    const cuteFistsBin2d = Boolean(sim.cuteFistsActive || sim.cuteFistMix >= 0.50);
    if (isV6) {
      const deskCutY = Number(activeGeom.deskCutY ?? 725);
      if (compactPerch) {
        if (cuteFistsBin2d && layers.pose_cute_fists) {
          v6Pose = ['pose_cute_fists', 1.0, [[0, 0], [1024, 0], [1024, deskCutY], [0, deskCutY]]];
        }
      } else if (!walkingIn) {
        if (cuteFistsBin2d && layers.pose_cute_fists) {
          v6Pose = ['pose_cute_fists', 1.0, null];
        }
      }
    }
    const torsoAlpha = v6Pose ? 0 : 1;
    const poseAlpha = v6Pose ? 1 : 0;
    if (torsoAlpha > 0) {
      drawSprite('torso_body', {
        alpha: torsoAlpha,
        tx: sim.lookX * 2.1 + sim.hipSway, ty: bodyY * 0.7, scaleMode: 'body', bellySquish: true,
        clipPts: walkingIn ? (activeGeom.torsoWalkClip || [[308, 435], [648, 435], [648, 690], [600, 750], [568, 920], [345, 920]]) : (activeGeom.torsoSitClip || [[260, 435], [860, 435], [860, 992], [260, 992]]),
      });
    }

    withRig({ scaleMode: 'body' }, () => drawAgeOrnamentBody(c, px, py, sc, uiS, ornament, bodyY, t));

    const earBoost = (t < sim.chaseUntil || sim.bugPhase === 'spot') ? 5.5 : (sim.workflowState === 'terminal' ? 2.5 : 0);
    let earL = earBoost, earR = -earBoost;
    if (isStretchYawn) { earL -= 9.5 * iaEnv; earR += 9.5 * iaEnv; }
    if (isEarRadar) {
      const rw = Math.sin(iaEl * 9.5);
      earL -= Math.max(0, rw) * 9.2 * iaEnv;
      earR += Math.max(0, -rw) * 9.2 * iaEnv;
    }
    if (sim.cuteFistMix > 0.05) {
      const cuteWig = Math.sin(t * 8.4) * 3.8 * sim.cuteFistMix;
      earL -= cuteWig; earR += cuteWig;
    }
    if (t >= sim.nextBlinkAt) { sim.blinkStart = t; sim.nextBlinkAt = t + 2.8 + Math.random() * 2.4; }
    if (t >= sim.nextTwitchAt) { sim.twitchStart = t; sim.twitchSide = Math.random() < 0.5 ? 'left' : 'right'; sim.nextTwitchAt = t + 3.4 + Math.random() * 3.0; }
    const twEl = t - sim.twitchStart;
    const earBounceMul = ornament === 'kitten_bows' ? 1.25 : poise;
    if (twEl >= 0 && twEl < 0.28) { const tw = Math.sin((twEl / 0.28) * Math.PI) * 6.2 * earBounceMul; if (sim.twitchSide === 'left') earL -= tw; else earR += tw; }
    drawSprite('ear_left', { rotDeg: earL, piv: PIVOTS.ear_left || [412, 178], headWarp: true, scaleMode: 'head' });
    drawSprite('ear_right', { rotDeg: earR, piv: PIVOTS.ear_right || [612, 176], headWarp: true, scaleMode: 'head' });

    if (isEarRadar) {
      const tips = activeGeom.earTips || [[348, 66], [672, 66]];
      const activeTip = Math.sin(iaEl * 9.5) >= 0 ? tips[0] : tips[1];
      withRig({ scaleMode: 'head', headWarp: true }, () => {
        drawCrystalStar(c, px(activeTip[0]), py(activeTip[1] - 12), 11 * sc * (0.7 + 0.3 * iaEnv), iaEl * 3.5, 2, 0.92 * iaEnv);
      });
    }

    if (sceneMode === 'turbo') {
      const tips = activeGeom.earTips || [[395, 138], [593, 139]];
      withRig({ scaleMode: 'head', headWarp: true }, () => {
        for (const [idx, pt, col, pal] of [[0, tips[0], 'rgba(56,189,248,.32)', 0], [1, tips[1], 'rgba(244,114,182,.32)', 1]]) {
          const pulse = 0.78 + 0.22 * Math.sin(t * 7.2 + idx * 1.4);
          const gx = px(pt[0]), gy = py(pt[1] + 10), r = 11.5 * sc * pulse, rg = c.createRadialGradient(gx, gy, 0.5, gx, gy, r);
          rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = rg;
          c.beginPath(); c.arc(gx, gy, r, 0, Math.PI * 2); c.fill();
          const sx0 = px(pt[0] + (idx === 0 ? -10 : 10)), sy0 = py(pt[1] - 4 + Math.sin(t * 5.0 + idx * 1.6) * 2.5);
          drawCrystalStar(c, sx0, sy0, 5.4 * sc * (0.85 + 0.15 * pulse), t * 1.4, pal, 0.76 * pulse);
        }
      });
    }

    const chaseActive = !walkingIn && t < sim.chaseUntil && t >= sim.dizzyUntil;
    const dizzyActive = t < sim.dizzyUntil;
    drawSprite('head_base', { headWarp: true, scaleMode: 'head' });
    if (isV6) {
      const winkR = (iaActive && sim.idleAction === 'peek_master' && iaP >= 0.45 && iaP <= 0.85) ? 0.95 : 0;
      const blinkAmt2d = clamp(Math.max(sim.blinkSmoothMix, winkR), 0, 1);
      if (!dizzyActive) {
        if (layers.expr_blink && blinkAmt2d >= 0.5) {
          drawSprite('expr_blink', { alpha: 1, headWarp: true, scaleMode: 'head' });
        } else if (sim.currentV6BaseExpr && layers[sim.currentV6BaseExpr]) {
          drawSprite(sim.currentV6BaseExpr, { alpha: 1, headWarp: true, scaleMode: 'head' });
        }
      }
      if (chaseActive) withRig({ scaleMode: 'head', headWarp: true }, () => drawStarryChaseEyes(c, px, py, sx, sy, sc, t));
      if (dizzyActive) withRig({ scaleMode: 'head', headWarp: true }, () => drawDizzySpirals(c, px, py, sx, sy, sc, t));
    } else {
      if (layers.sclera_L && layers.eyelid_upper_L) {
        drawSprite('blush', { alpha: sim.blushMix, headWarp: true, scaleMode: 'head' });
        drawSprite('sclera_L', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
        drawSprite('sclera_R', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_iris_L', { alpha: 1 - sim.happyMix, tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_iris_R', { alpha: 1 - sim.happyMix, tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_highlight_L', { alpha: 1 - sim.happyMix, tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_highlight_R', { alpha: 1 - sim.happyMix, tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eyelid_upper_L', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
        drawSprite('eyelid_upper_R', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
        drawSprite('eyelid_lower_L', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
        drawSprite('eyelid_lower_R', { alpha: 1 - sim.happyMix, headWarp: true, scaleMode: 'head' });
      } else {
        drawSprite('eye_iris_L', { tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_iris_R', { tx: sim.lookX * IRIS_MAX.maxX, ty: sim.lookY * IRIS_MAX.maxY, headWarp: true, scaleMode: 'head' });
        drawSprite('eye_lids_mask', { headWarp: true, scaleMode: 'head' });
      }

      const blushIntensity = Math.max(isStretchYawn ? 0.65 * iaEnv : 0, isFishMunch ? 0.72 : 0, t < sim.bellyPetUntil ? 0.55 : 0, sim.cuteFistMix * 0.85);
      if (!layers.blush && blushIntensity > 0.05) {
        withRig({ scaleMode: 'head', headWarp: true }, () => {
          c.fillStyle = `rgba(244,114,182,${(0.45 * blushIntensity).toFixed(3)})`;
          for (const [ex, ey] of [[EYE_L[0] - 8, EYE_L[1] + 24], [EYE_R[0] + 8, EYE_R[1] + 24]]) {
            c.beginPath(); c.ellipse(px(ex), py(ey), 15 * sc, 8 * sc, 0, 0, Math.PI * 2); c.fill();
          }
        });
      }
      if (chaseActive) withRig({ scaleMode: 'head', headWarp: true }, () => drawStarryChaseEyes(c, px, py, sx, sy, sc, t));
      const blinkAlpha = clamp(sim.blinkSmoothMix * (1 - sim.happyMix * 0.9), 0, 1);
      if (blinkAlpha > 0.01 && !dizzyActive && !chaseActive) {
        drawSprite('eyes_blink', { alpha: blinkAlpha, headWarp: true, scaleMode: 'head' });
      }
      if (sim.happyMix > 0.01 && !dizzyActive) {
        drawSprite('face_happy', { alpha: sim.happyMix, headWarp: true, scaleMode: 'head' });
      }
      if (layers.sclera_L) {
        drawSprite('brow_L', { ty: -sim.browY * 6, headWarp: true, scaleMode: 'head' });
        drawSprite('brow_R', { ty: -sim.browY * 6, headWarp: true, scaleMode: 'head' });
        if (sim.happyMix < 0.5 || sim.mouthViseme !== 'closed') drawSprite('mouth_' + sim.mouthViseme, { headWarp: true, scaleMode: 'head' });
        drawSprite('hair_bangs_front', { headWarp: true, scaleMode: 'head' });
      }
      if (sim.cuteFistMix > 0.25 && !dizzyActive) {
        withRig({ scaleMode: 'head', headWarp: true }, () => {
          const mx = px((EYE_L[0] + EYE_R[0]) * 0.5), my = py(EYE_L[1] + 54);
          c.save();
          c.globalAlpha *= clamp((sim.cuteFistMix - 0.25) / 0.75, 0, 1);
          c.strokeStyle = '#be185d';
          c.lineWidth = Math.max(1.2, 2.0 * sc);
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(mx - 10 * sc, my);
          c.quadraticCurveTo(mx - 5 * sc, my + 6.5 * sc, mx, my + 1 * sc);
          c.quadraticCurveTo(mx + 5 * sc, my + 6.5 * sc, mx + 10 * sc, my);
          c.stroke();
          c.restore();
        });
      }
      if (dizzyActive) withRig({ scaleMode: 'head', headWarp: true }, () => drawDizzySpirals(c, px, py, sx, sy, sc, t));
    }

    drawSprite('ahoge', { rotDeg: sim.ahogeSpring.pos * 0.45 + Math.sin(t * 2.6) * 2.2 * poise, piv: PIVOTS.ahoge || [510, 126], headWarp: true, scaleMode: 'head' });
    drawSprite('hair_lock_left', { rotDeg: sim.lockLSpring.pos * 0.32 + Math.sin(t * 1.8) * 1.4 * poise, piv: PIVOTS.hair_lock_left || [368, 436], headWarp: true, scaleMode: 'head' });
    drawSprite('hair_lock_right', { rotDeg: sim.lockRSpring.pos * 0.32 - Math.sin(t * 1.8 + 0.5) * 1.4 * poise, piv: PIVOTS.hair_lock_right || [615, 420], headWarp: true, scaleMode: 'head' });

    withRig({ scaleMode: 'head', headWarp: true }, () => drawAgeOrnamentHead(c, px, py, sc, ornament, t));

    const isNightSleepVisual = sceneMode === 'night' && t >= sim.dizzyUntil && t >= sim.chaseUntil && t >= sim.happyUntil && sim.cuteFistMix < 0.1 && sim.bugPhase === 'none' && sim.fishPhase === 'none' && t - sim.lastActivityAt >= 8;
    if (isNightSleepVisual) {
      withRig({ scaleMode: 'head', headWarp: true }, () => {
        const [sx0, sy0] = activeGeom.sleepCap || [595, 132];
        c.translate(px(sx0), py(sy0)); c.rotate(0.28);
        if (sleepCapProp.isLoaded()) {
          const img = sleepCapProp.img;
          const w = 64 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
          c.drawImage(img, -w * 0.5, -h * 0.5, w, h);
        } else {
          c.fillStyle = '#4338ca'; c.strokeStyle = '#c4b5fd'; c.lineWidth = Math.max(1.1, 1.5 * uiS);
          c.beginPath(); c.moveTo(-18 * uiS, 8 * uiS); c.quadraticCurveTo(2 * uiS, -24 * uiS, 24 * uiS, 4 * uiS); c.closePath(); c.fill(); c.stroke();
          c.fillStyle = '#fde68a'; c.beginPath(); c.arc(24 * uiS, 4 * uiS, 4.5 * uiS, 0, Math.PI * 2); c.fill();
        }
      });
    }
    c.restore();

    const kbDrop = walkingIn ? 0 : Math.max(sim.leftTapPulse, sim.rightTapPulse) * 0.65;
    if (!walkingIn && !compactPerch) {
      drawSprite('keyboard_fg', { ty: kbDrop });
      if (state.keyHudMode === 'desk') drawDeskKeyboardOverlay(c, px, py, sc, kbDrop);
      drawDeskMouseAccessory(c, px, py, sc, kbDrop, t);
    }

    const chaseSide = sim.clawSlashSide === 'right' ? 'right' : 'left';
    const leftReachW = !walkingIn && chaseSide === 'left' ? sim.reachArmMix : 0;
    const rightReachW = !walkingIn && chaseSide === 'right' ? sim.reachArmMix : 0;
    const fistHide = clamp(1 - sim.cuteFistMix, 0, 1);
    const leftPv = PIVOTS.arm_left_idle || [400, 526];
    const rightPv = PIVOTS.arm_right_idle || [624, 526];
    const leftDyNorm = clamp((leftPv[1] - (sim.cursorTargetBy ?? 320)) / 260, -1, 1);
    const rightDyNorm = clamp((rightPv[1] - (sim.cursorTargetBy ?? 320)) / 260, -1, 1);
    const leftReachDeg = clamp(leftDyNorm * 6.8 + Math.sin(t * 7.5) * 1.8, -9, 9) * leftReachW;
    const rightReachDeg = clamp(-rightDyNorm * 6.8 - Math.sin(t * 7.5) * 1.8, -9, 9) * rightReachW;

    const mouseTrackActive = state.mouseTracking !== false && !walkingIn && rightReachW < 0.05 && sim.rightArmMix < 0.25 && sim.cuteFistMix < 0.1;
    const rightMouseTx = mouseTrackActive ? sim.mouseSmoothX * 8.5 : 0;
    const rightMouseTy = mouseTrackActive ? sim.mouseSmoothY * 5.0 : 0;
    const rightMouseRot = mouseTrackActive ? sim.mouseSmoothX * 3.2 : 0;
    const st2d = { t, ia: iaActive ? sim.idleAction : 'none', iaEl, iaP, iaEnv };
    const gMask2d = (!walkingIn && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25)
      ? getIdleGestureArmMask(st2d.ia, iaEnv, compactPerch)
      : { left: 0, right: 0 };

    c.save();
    if (entAlpha < 0.999) c.globalAlpha *= entAlpha;

    if (isV6) {
      const deskCutY = Number(activeGeom.deskCutY ?? 724);
      const midX2d = Number(PIVOTS.torso_body?.[0] ?? HIP_ANCHOR[0] ?? 500);
      const isChibi2d = false;
      const bodyTx2d = sim.lookX * 1.8 + sim.hipSway;
      const bodyTy2d = sim.lookY * 0.9 + bodyY * 0.7;
      const shoulderLiftY2d = -breath * 1.65;
      const typingMix2d = clamp(sim.typingPostureMix, 0, 1);
      const idleEnv2d = iaActive ? iaEnv : 0;

      const wrapRad2d = (r) => {
        let x = (r + Math.PI) % (2 * Math.PI);
        if (x < 0) x += 2 * Math.PI;
        return x - Math.PI;
      };
      const applyBody2d = (bx, by) => {
        let x = bx, y = by;
        if (Math.abs(bs - 1) > 0.001) {
          x = HIP_ANCHOR[0] + (x - HIP_ANCHOR[0]) * bs;
          y = HIP_ANCHOR[1] + (y - HIP_ANCHOR[1]) * bs;
        }
        if (Math.abs(sim.entranceTiltDeg) > 0.01) {
          const rad = (sim.entranceTiltDeg * Math.PI) / 180;
          const cr = Math.cos(rad), sr = Math.sin(rad);
          const dx = x - HIP_ANCHOR[0], dy = y - HIP_ANCHOR[1];
          x = HIP_ANCHOR[0] + dx * cr - dy * sr;
          y = HIP_ANCHOR[1] + dx * sr + dy * cr;
        }
        return [x + entX, y + entY];
      };
      const solveV6Arm2d = (sideKey, bendSign, spec, reachW) => {
        const kin = ARM_KINEMATICS[sideKey] || ARM_KINEMATICS.L;
        const sh0 = kin.shoulder, el0 = kin.elbow, wr0 = kin.wrist;
        const l1Rest = Math.max(20, Number(kin.upperArmLength) || Math.hypot(el0[0] - sh0[0], el0[1] - sh0[1]));
        const l2Rest = Math.max(20, Number(kin.forearmLength) || Math.hypot(wr0[0] - el0[0], wr0[1] - el0[1]));
        const l1Reach = Math.max(l1Rest, Number(kin.upperArmReach) || l1Rest);
        const l2Reach = Math.max(l2Rest, Number(kin.forearmReach) || l2Rest);
        const handLen = Math.max(12, Number(kin.handLength) || 48);
        const reachBlend = clamp(Math.max(typingMix2d, reachW, idleEnv2d), 0, 1);
        const defTgt = compactPerch ? [sideKey === 'L' ? 355 : 669, Math.min(710, deskCutY - 14)] : kin.idleTarget;
        const tx = spec && spec.targetX != null ? Number(spec.targetX) : defTgt[0];
        const ty = spec && spec.targetY != null ? Number(spec.targetY) : defTgt[1];
        const sSign = sideKey === 'L' ? -1 : 1;
        const shNow = [
          sh0[0] + bodyTx2d + (tx - midX2d) * 0.07 * typingMix2d,
          sh0[1] + bodyTy2d + shoulderLiftY2d + (isChibi2d ? 24.0 : 20.0) * typingMix2d,
        ];
        const l1 = lerp(l1Rest, l1Reach, reachBlend);
        const l2 = lerp(l2Rest, l2Reach, reachBlend);
        const tiltRad = ((Number(spec?.wristDeg) || 0) * Math.PI) / 180;
        const ax0 = sSign * -0.10, ay0 = 0.995, aLen = Math.hypot(ax0, ay0) || 1;
        const ux0 = ax0 / aLen, uy0 = ay0 / aLen;
        const ct = Math.cos(tiltRad), st = Math.sin(tiltRad);
        const approachDir = [ux0 * ct - uy0 * st, ux0 * st + uy0 * ct];
        const wristAim = [tx - approachDir[0] * (handLen * 0.72), ty - approachDir[1] * (handLen * 0.72)];
        const ik = solveTwoBoneIK2D(shNow, wristAim, l1, l2, bendSign);
        const elNow = ik.elbow, wrNow = ik.wrist;
        const baseAng1 = Math.atan2(el0[1] - sh0[1], el0[0] - sh0[0]);
        const baseAng2 = Math.atan2(wr0[1] - el0[1], wr0[0] - el0[0]);
        const ang1 = Math.atan2(elNow[1] - shNow[1], elNow[0] - shNow[0]);
        const ang2 = Math.atan2(wrNow[1] - elNow[1], wrNow[0] - elNow[0]);
        const dAng1 = wrapRad2d(ang1 - baseAng1);
        const dAng2 = wrapRad2d(ang2 - baseAng2 - dAng1);
        const tapPushY = (Number(spec?.tapPulse) || 0) * (!compactPerch && sim.cuteFistMix < 0.35 ? 2.2 : 0);
        const wrWithTap = [wrNow[0], wrNow[1] + tapPushY];
        const u1x = (el0[0] - sh0[0]) / Math.max(1, l1Rest), u1y = (el0[1] - sh0[1]) / Math.max(1, l1Rest);
        const u2x = (wr0[0] - el0[0]) / Math.max(1, l2Rest), u2y = (wr0[1] - el0[1]) / Math.max(1, l2Rest);
        const bisecAng = Math.atan2(u1y + u2y, u1x + u2x);
        const shW = applyBody2d(shNow[0], shNow[1]);
        const elW = applyBody2d(elNow[0], elNow[1]);
        const wrW = applyBody2d(wrWithTap[0], wrWithTap[1]);
        return {
          joint: {
            shoulder: shW, elbow: elW, wrist: wrW,
            forearmAngle: Math.atan2(wrW[1] - elW[1], wrW[0] - elW[0]),
            handAngle: Math.atan2(approachDir[1], approachDir[0]),
            wristDeg: ((tiltRad + (Number(spec?.tapPulse) || 0) * 0.14 * -bendSign) * 180) / Math.PI,
            alpha: fistHide,
          },
          sleeve: { sh0, el0, shNow, elNow, wrWithTap, l1, l1Rest, l2Rest, baseAng1, baseAng2, ang1, bisecAng },
        };
      };
      const armL2d = solveV6Arm2d('L', 1, sim.arms.left, leftReachW);
      const armR2d = solveV6Arm2d('R', -1, sim.arms.right, rightReachW);
      const armJoints2d = { L: armL2d.joint, R: armR2d.joint };
      const idleSleeveAlpha = v6Pose ? 0.0 : 1.0;
      const drawV6Sleeve2dPiece = (layerName, sleeveInfo, alphaVal) => {
        const meta = layers[layerName];
        if (!meta || alphaVal <= 0.01 || !sleeveInfo) return;
        const [ox, oy, ow, oh] = meta.orig;
        const { sh0, el0, shNow, elNow, wrWithTap, l1, l1Rest, l2Rest, baseAng1, baseAng2, ang1, bisecAng } = sleeveInfo;
        c.save();
        c.globalAlpha *= clamp(alphaVal, 0, 1);
        applyTransform({ scaleMode: 'body' });
        if (compactPerch) {
          c.beginPath(); c.rect(px(0), py(0), sw, Math.max(0, py(deskCutY) - py(0))); c.clip();
        }
        // Upper piece (s <= 1.5)
        c.save();
        c.translate(px(shNow[0]), py(shNow[1]));
        c.rotate(ang1);
        c.scale(l1 / Math.max(1, l1Rest), 1);
        c.rotate(-baseAng1);
        c.translate(-px(sh0[0]), -py(sh0[1]));
        c.translate(px(el0[0]), py(el0[1]));
        c.rotate(bisecAng);
        c.beginPath(); c.rect(-2000 * sx, -2000 * sy, 2001.5 * sx, 4000 * sy); c.clip();
        c.rotate(-bisecAng);
        c.translate(-px(el0[0]), -py(el0[1]));
        c.drawImage(atlasImg, ...meta.atlas, px(ox), py(oy), ow * sx, oh * sy);
        c.restore();
        // Forearm piece (s >= -1.5)
        const faDx = wrWithTap[0] - elNow[0], faDy = wrWithTap[1] - elNow[1];
        const faLen = Math.max(1, Math.hypot(faDx, faDy));
        c.save();
        c.translate(px(elNow[0]), py(elNow[1]));
        c.rotate(Math.atan2(faDy, faDx));
        c.scale(faLen / Math.max(1, l2Rest), 1);
        c.rotate(-baseAng2);
        c.translate(-px(el0[0]), -py(el0[1]));
        c.translate(px(el0[0]), py(el0[1]));
        c.rotate(bisecAng);
        c.beginPath(); c.rect(-1.5 * sx, -2000 * sy, 4000 * sx, 4000 * sy); c.clip();
        c.rotate(-bisecAng);
        c.translate(-px(el0[0]), -py(el0[1]));
        c.drawImage(atlasImg, ...meta.atlas, px(ox), py(oy), ow * sx, oh * sy);
        c.restore();
        c.restore();
      };
      drawV6Sleeve2dPiece('idle_hand_L', armL2d.sleeve, idleSleeveAlpha);
      drawV6Sleeve2dPiece('idle_hand_R', armR2d.sleeve, idleSleeveAlpha);
      if (v6Pose) {
        const poseOpts = { alpha: poseAlpha, scaleMode: 'body' };
        if (v6Pose[2]) poseOpts.clipPts = v6Pose[2];
        drawSprite(v6Pose[0], poseOpts);
      }
      const wipeHide2d = st2d.ia === 'wipe_keyboard' ? clamp(1 - iaEnv, 0, 1) : 1;
      if (!compactPerch && sim.cuteFistMix < 0.35) {
        const lDeskA2d = armJoints2d.L.alpha * (1 - gMask2d.left) * (1 - leftReachW) * wipeHide2d;
        const rDeskA2d = armJoints2d.R.alpha * (1 - gMask2d.right) * (1 - rightReachW) * wipeHide2d;
        if (lDeskA2d > 0.03) {
          drawArticulatedAnimeHand(c, { mode: 'desk', sideSign: -1, joint: armJoints2d.L, fingers: sim.fingers.left, postureMix: sim.typingPostureMix, kbDrop, tapPulse: sim.leftTapPulse, alpha: lDeskA2d, px, py, sc });
        }
        if (rDeskA2d > 0.03) {
          drawArticulatedAnimeHand(c, { mode: 'desk', sideSign: 1, joint: armJoints2d.R, fingers: sim.fingers.right, postureMix: sim.typingPostureMix, kbDrop, tapPulse: sim.rightTapPulse, alpha: rDeskA2d, px, py, sc });
        }
      }
      const hasIdle2d = gMask2d.left > 0.02 || gMask2d.right > 0.02 || (st2d.ia === 'wipe_keyboard' && iaEnv > 0.02);
      if (hasIdle2d && !compactPerch && sim.cuteFistMix < 0.35 && sim.reachArmMix < 0.15) {
        drawIdleGestureArms(c, px, py, sc, st2d, armJoints2d, gMask2d, iaEnv);
      }
      if (!compactPerch && sim.reachArmMix > 0.01 && sim.cuteFistMix < 0.35) {
        reachCanvas.style.display = 'block';
        drawExtendedGraspArm(reachCtx, dims, px, py, sc, st2d, armJoints2d, chaseSide);
      } else {
        reachCanvas.style.display = 'none';
      }
    } else {
      // Single-winner binary arm state swaps (zero double-forearm alpha overlap!)
      const leftShow = fistHide > 0.5 && gMask2d.left < 0.5;
      const rightShow = fistHide > 0.5 && gMask2d.right < 0.5;
      if (leftShow) {
        if (leftReachW >= 0.5 && layers.arm_left_reach) {
          drawSprite('arm_left_reach', { alpha: 1, ty: bodyY * 0.5, rotDeg: leftReachDeg, piv: leftPv, scaleMode: 'body' });
        } else if (sim.leftArmMix >= 0.5) {
          drawSprite('arm_left_tap', { alpha: 1, tx: -sim.leftTapPulse * 1.5, ty: lerp(-7, sim.leftTapPulse * 3.5, sim.leftArmMix) + bodyY * 0.5, scaleMode: 'body' });
        } else {
          const tiltL = leftReachW >= 0.5 ? clamp(leftReachDeg + 4.5, -9, 9) : 0;
          drawSprite('arm_left_idle', { alpha: 1, ty: -breath * 1.1 + bodyY * 0.5, rotDeg: tiltL, piv: leftPv, scaleMode: 'body' });
        }
      }
      if (rightShow) {
        if (rightReachW >= 0.5 && layers.arm_right_reach) {
          drawSprite('arm_right_reach', { alpha: 1, ty: bodyY * 0.5, rotDeg: rightReachDeg, piv: rightPv, scaleMode: 'body' });
        } else if (sim.rightArmMix >= 0.5) {
          drawSprite('arm_right_tap', { alpha: 1, tx: sim.rightTapPulse * 1.5, ty: lerp(-7, sim.rightTapPulse * 3.5, sim.rightArmMix) + bodyY * 0.5, scaleMode: 'body' });
        } else {
          const tiltR = rightReachW >= 0.5 ? clamp(rightReachDeg - 4.5, -9, 9) : rightMouseRot;
          drawSprite('arm_right_idle', { alpha: 1, tx: rightMouseTx, ty: -breath * 1.1 + bodyY * 0.5 + rightMouseTy, rotDeg: tiltR, piv: rightPv, scaleMode: 'body' });
        }
      }
      if (gMask2d.left >= 0.5 || gMask2d.right >= 0.5) {
        drawIdleGestureArms(c, px, py, sc, st2d, null, gMask2d);
      }
    }
    drawIdleMicroActionProps(c, px, py, sc, uiS, { ...st2d, sceneMode, bodyY });

    if (sim.cuteFistMix > 0.02) {
      withRig({ scaleMode: 'body' }, () => {
        if (!isV6) drawCuteFistHands(c, px, py, sc, bodyY, sim.cuteFistMix, t);
        for (const [hx0, hy0, off] of [[340, 376, 0], [652, 376, 1.8]]) {
          const floatUp = ((t * 0.8 + off) % 1) * 28;
          const ha = Math.sin(((t * 0.8 + off) % 1) * Math.PI) * sim.cuteFistMix * 0.92;
          drawHeartSparkle(c, px(hx0 + Math.sin(t * 3 + off) * 7), py(hy0 - floatUp), 9.5 * sc, Math.sin(t * 2 + off) * 0.2, ha);
        }
      });
    }
    c.restore();

    if (sim.bugPhase === 'spot' || sim.bugPhase === 'slap') drawBugSwatGraphic(c, px, py, uiS, kbDrop, t);
    if (isDeskDoze) {
      for (let i = 0; i < 3; i++) {
        const du = ((iaEl * 0.55 + i * 0.33) % 1);
        const dx = px(ANCHOR_HEAD[0] + 95 + i * 18 + Math.sin(t * 2 + i) * 8);
        const dy = py(ANCHOR_HEAD[1] - 12 - du * 42);
        const da = Math.sin(du * Math.PI) * 0.65 * iaEnv;
        drawCrystalStar(c, dx, dy, (5.5 + i * 1.2) * sc, t + i, i % 3, da);
      }
    }
    if (sim.fishPhase !== 'none') drawFishFeastEnhancer(c, px, py, sc, t);

    drawOrbitStarsAndSparkles(c, px, py, sw, sh, sc, t);
    if (sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done') drawGoodnightLantern(c, px, py, uiS, t);
  }

  function drawStarryChaseEyes(c, px, py, sx, sy, sc, t, projHead = null) {
    const irisOx = sim.lookX * IRIS_MAX.maxX, irisOy = sim.lookY * IRIS_MAX.maxY;
    for (const [ec, rad] of [[EYE_L, EYE_RAD_L], [EYE_R, EYE_RAD_R]]) {
      let cx, cy, r;
      if (projHead) {
        const [wcx, wcy] = projHead(ec[0] + irisOx, ec[1] + irisOy, 0.26);
        const [wrx, wry] = projHead(ec[0] + irisOx + rad[0], ec[1] + irisOy, 0.26);
        const [wdx, wdy] = projHead(ec[0] + irisOx, ec[1] + irisOy + rad[1], 0.26);
        cx = px(wcx); cy = py(wcy);
        const rx = Math.hypot(px(wrx) - cx, py(wry) - cy);
        const ry = Math.hypot(px(wdx) - cx, py(wdy) - cy);
        r = Math.max(2, Math.min(rx, ry) * 0.88);
      } else {
        cx = px(ec[0] + irisOx); cy = py(ec[1] + irisOy);
        r = Math.min(rad[0] * sx, rad[1] * sy) * 0.88;
      }
      const rg = c.createRadialGradient(cx, cy, 0.4, cx, cy, r * 1.02);
      rg.addColorStop(0, 'rgba(255,253,240,.88)');
      rg.addColorStop(0.55, 'rgba(196,181,253,.42)');
      rg.addColorStop(1, 'rgba(56,189,248,0)');
      c.fillStyle = rg;
      c.beginPath(); c.arc(cx, cy, r * 1.02, 0, Math.PI * 2); c.fill();
      drawCrystalStar(c, cx, cy, r * (0.60 + 0.07 * Math.sin(t * 9)), t * 1.8, 2, 0.95);
      c.fillStyle = 'rgba(255,255,255,.96)';
      c.beginPath(); c.arc(cx, cy, Math.max(1.0, r * 0.16), 0, Math.PI * 2); c.fill();
      const tw = 0.65 + 0.35 * Math.sin(t * 11);
      c.fillStyle = `rgba(253,224,71,${tw.toFixed(2)})`;
      c.beginPath(); c.arc(cx - r * 0.36, cy - r * 0.34, Math.max(0.9, r * 0.15), 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(255,255,255,.94)';
      c.beginPath(); c.arc(cx + r * 0.34, cy + r * 0.32, Math.max(0.8, r * 0.12), 0, Math.PI * 2); c.fill();
    }
  }

  function drawRoamLegs(c, px, py, sc, walkPhase, isWalking) {
    if (isHybridV6Manifest(activeManifest)) return;
    const sockCol = '#2e2a5e';
    const sockTrim = '#c4b5fd';
    const shoeCol = '#1e1b4b';
    const shoeUpper = '#4338ca';
    const hipY = 724;
    const stride = isWalking ? Math.sin(walkPhase) : 0;
    const liftL = isWalking ? Math.max(0, Math.cos(walkPhase)) * 18 : 0;
    const liftR = isWalking ? Math.max(0, -Math.cos(walkPhase)) * 18 : 0;

    for (const [side, hipX, swing, lift] of [[-1, 472, stride, liftL], [1, 552, -stride, liftR]]) {
      const ang = swing * 0.34;
      const hx = px(hipX), hy = py(hipY - lift * 0.35);
      c.save();
      c.translate(hx, hy);
      c.rotate(ang);

      // Skin-toned thigh
      c.fillStyle = '#fde8dc';
      c.strokeStyle = '#4c1d95';
      c.lineWidth = Math.max(1.0, 1.5 * sc);
      drawBox(c, -18 * sc, 0, 36 * sc, 54 * sc, 14 * sc, '#fde8dc', '#4c1d95', Math.max(1.0, 1.5 * sc));

      // Knee-high starry sock
      drawBox(c, -16 * sc, 42 * sc, 32 * sc, 64 * sc, 10 * sc, sockCol, '#1c1836', Math.max(1.0, 1.5 * sc));
      drawBox(c, -16.5 * sc, 42 * sc, 33 * sc, 9 * sc, 4 * sc, sockTrim, '#312e81', Math.max(0.8, 1.1 * sc));
      c.strokeStyle = '#fbbf24';
      c.lineWidth = Math.max(0.8, 1.2 * sc);
      c.beginPath(); c.moveTo(-14 * sc, 54 * sc); c.lineTo(14 * sc, 54 * sc); c.stroke();

      // Chunky platform Mary-Jane shoe
      drawBox(c, -19 * sc, 98 * sc, 40 * sc, 24 * sc, 10 * sc, shoeUpper, '#1c1836', Math.max(1.0, 1.5 * sc));
      drawBox(c, -21 * sc, 114 * sc, 44 * sc, 11 * sc, 5 * sc, shoeCol, '#0f172a', Math.max(1.0, 1.4 * sc));
      c.fillStyle = '#fbbf24';
      c.beginPath(); c.arc(side * 4 * sc, 106 * sc, 3.2 * sc, 0, Math.PI * 2); c.fill();
      c.restore();
    }
  }

  function drawRoamCat() {
    const dpr = Math.min(3, root.devicePixelRatio || 1);
    const pw = Math.round(ROAM_BOX_SIZE * dpr), ph = Math.round(ROAM_BOX_SIZE * dpr);
    if (roamCanvas.width !== pw || roamCanvas.height !== ph) {
      roamCanvas.width = pw; roamCanvas.height = ph;
    }
    const c = roamCtx;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.clearRect(0, 0, ROAM_BOX_SIZE, ROAM_BOX_SIZE);

    const t = sim.t;
    const pose = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan);
    const isWalking = pose.phase === 'stand_walk_out' || pose.phase === 'walk_top' || pose.phase === 'step_on_words' || pose.phase === 'return_walk' || (pose.phase === 'return_chair' && pose.walkPhase > 0.01);
    const isCrawlingDown = pose.phase === 'return_crawl_down';
    const isJumping = pose.phase === 'jump_to_edge';
    let landingSquash = 0;
    if (pose.phase === 'jump_to_edge' && pose.u > 0.84) landingSquash = Math.sin(((pose.u - 0.84) / 0.16) * Math.PI) * 0.09;
    else if (pose.phase === 'return_turn_hold' && pose.u < 0.22) landingSquash = Math.sin((pose.u / 0.22) * Math.PI) * 0.06;
    else if (isWalking) landingSquash = Math.max(0, Math.cos(pose.walkPhase * 2)) * 0.025;

    // Render full-body roam sprites only (never fall back to a cropped half-body bust)
    let activeRoamImg = null;
    let activeRoamMeta = null;
    let activeRoamKey = null;
    if (pose.frameKey) {
      const rec = getActionFrameImg(state.outfit, pose.frameKey);
      if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = pose.frameKey; }
    }
    const isDressOutfit = state.outfit !== 'starry-jk';
    // Real proportional bend-down -> low-crouch pickup (0.74x matching walk-a head) -> stand-up transition
    let bendScaleX = 1, bendScaleY = 1, bendTiltDeg = 0, bendDropY = 0;
    if (!activeRoamImg && pose.phase === 'reach_pickup') {
      const dirSign = pose.facingRight ? -1 : 1;
      if (pose.u < 0.34) {
        const bu = smoothStep(clamp(pose.u / 0.34, 0, 1));
        bendScaleX = 1 + bu * 0.05;
        bendScaleY = 1 - bu * 0.14;
        bendTiltDeg = dirSign * bu * 14.0;
        bendDropY = bu * 6.0;
        const rec = getActionFrameImg(state.outfit, 'roam_walk-a');
        if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_walk-a'; }
        else if (isDressOutfit && roamWalkAProp.isLoaded()) { activeRoamImg = roamWalkAProp.img; activeRoamKey = 'roam_walk-a'; }
      } else if (pose.u < 0.72) {
        const su = Math.sin(clamp((pose.u - 0.34) / 0.38, 0, 1) * Math.PI);
        bendScaleX = 1 + su * 0.025;
        bendScaleY = 1 - su * 0.03;
        bendTiltDeg = dirSign * su * 2.5;
        const rec = getActionFrameImg(state.outfit, 'roam_pickup');
        if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_pickup'; }
        else if (isDressOutfit && roamPickupProp.isLoaded()) { activeRoamImg = roamPickupProp.img; activeRoamKey = 'roam_pickup'; }
      } else {
        const ru = smoothStep(clamp((pose.u - 0.72) / 0.28, 0, 1));
        bendScaleX = lerp(1.05, 1.0, ru);
        bendScaleY = lerp(0.86, 1.0, ru);
        bendTiltDeg = dirSign * lerp(10.0, 0.0, ru);
        const rec = getActionFrameImg(state.outfit, 'roam_inspect');
        if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_inspect'; }
        else if (isDressOutfit && roamInspectProp.isLoaded()) { activeRoamImg = roamInspectProp.img; activeRoamKey = 'roam_inspect'; }
      }
    }
    if (!activeRoamImg && pose.phase === 'return_turn_hold') {
      const thRec = getActionFrameImg(state.outfit, 'roam_turn_hold');
      if (thRec) { activeRoamImg = thRec.img; activeRoamMeta = thRec.meta; activeRoamKey = 'roam_turn_hold'; }
      else if (isDressOutfit && roamTurnHoldProp.isLoaded()) { activeRoamImg = roamTurnHoldProp.img; activeRoamKey = 'roam_turn_hold'; }
    }
    if (!activeRoamImg && (pose.phase === 'inspect_hold' || pose.phase === 'return_turn_hold' || pose.phase === 'idle_dest_action')) {
      const rec = getActionFrameImg(state.outfit, 'roam_inspect');
      if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_inspect'; }
      else if (isDressOutfit && roamInspectProp.isLoaded()) { activeRoamImg = roamInspectProp.img; activeRoamKey = 'roam_inspect'; }
    }
    if (!activeRoamImg && isCrawlingDown) {
      const wantKey = pose.frameKey === 'roam_crawl_back-b' ? 'roam_crawl_back-b' : 'roam_crawl_back-a';
      const altKey = wantKey === 'roam_crawl_back-b' ? 'roam_crawl_back-a' : 'roam_crawl_back-b';
      const wantProp = wantKey === 'roam_crawl_back-b' ? roamCrawlBackBProp : roamCrawlBackAProp;
      const altProp = altKey === 'roam_crawl_back-b' ? roamCrawlBackBProp : roamCrawlBackAProp;
      const wantRec = getActionFrameImg(state.outfit, wantKey);
      const altRec = wantRec ? null : getActionFrameImg(state.outfit, altKey);
      const crawlRec = wantRec || altRec;
      if (crawlRec) { activeRoamImg = crawlRec.img; activeRoamMeta = crawlRec.meta; activeRoamKey = wantRec ? wantKey : altKey; }
      else if (isDressOutfit && wantProp.isLoaded()) { activeRoamImg = wantProp.img; activeRoamKey = wantKey; }
      else if (isDressOutfit && altProp.isLoaded()) { activeRoamImg = altProp.img; activeRoamKey = altKey; }
      else {
        const rec = getActionFrameImg(state.outfit, 'roam_pickup');
        if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_pickup'; }
        else if (isDressOutfit && roamPickupProp.isLoaded()) { activeRoamImg = roamPickupProp.img; activeRoamKey = 'roam_pickup'; }
      }
    }
    if (!activeRoamImg && isJumping) {
      const rec = getActionFrameImg(state.outfit, 'roam_walk-b');
      if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_walk-b'; }
      else if (isDressOutfit && roamWalkBProp.isLoaded()) { activeRoamImg = roamWalkBProp.img; activeRoamKey = 'roam_walk-b'; }
    }
    if (!activeRoamImg && isWalking) {
      const wf = resolveWalkFrame(state.outfit, pose.walkPhase);
      if (wf.rec) { activeRoamImg = wf.rec.img; activeRoamMeta = wf.rec.meta; activeRoamKey = wf.key; }
      else if (isDressOutfit) {
        const useB = (Math.floor(pose.walkPhase / Math.PI) % 2) === 1;
        const fallbackProp = useB ? (roamWalkBProp.isLoaded() ? roamWalkBProp : roamWalkAProp) : (roamWalkAProp.isLoaded() ? roamWalkAProp : roamWalkBProp);
        if (fallbackProp.isLoaded()) { activeRoamImg = fallbackProp.img; activeRoamKey = wf.key; }
      }
    }
    if (!activeRoamImg) {
      const rec = getActionFrameImg(state.outfit, 'roam_walk-a');
      if (rec) { activeRoamImg = rec.img; activeRoamMeta = rec.meta; activeRoamKey = 'roam_walk-a'; }
      else if (isDressOutfit && roamWalkAProp.isLoaded()) { activeRoamImg = roamWalkAProp.img; activeRoamKey = 'roam_walk-a'; }
    }
    if (!activeRoamImg) return;

    const half = ROAM_BOX_SIZE * 0.5;
    if (!activeRoamMeta && activeRoamKey) {
      const ent = getOutfitEntry(state.outfit === 'starry-jk' ? 'starry-jk' : 'starry-dress');
      activeRoamMeta = (ent?.roamFrames && ent.roamFrames[activeRoamKey]) || null;
    }
    const shoeYNorm = Number(activeRoamMeta?.shoeY) || (activeRoamKey === 'roam_pickup' ? 0.916 : (486 / 512));
    const anchorXNorm = Number(activeRoamMeta?.anchorX) || 0.5;
    const frameDrawScale = Number(activeRoamMeta?.drawScale) || (activeRoamKey === 'roam_pickup' ? 0.74 : 1.0);
    const groundLineY = ROAM_BOX_SIZE * 0.962;
    const shoeY = ROAM_BOX_SIZE * shoeYNorm;
    // Normalize horizontal anchor to center spine (fixes JK roam_sit_edge anchorX 0.4146 vs Dress 0.4788 drift!)
    const drawOffsetX = (0.5 - anchorXNorm) * ROAM_BOX_SIZE;
    const shadowCx = half;
    const jumpFrac = pose.phase === 'jump_to_edge'
      ? Math.sin(pose.u * Math.PI)
      : (isCrawlingDown ? clamp(1 - pose.u, 0, 1) * 0.35 : 0);
    const shadowScale = 1 - jumpFrac * 0.42;
    const shadowAlpha = 0.28 * (1 - jumpFrac * 0.58);
    c.save();
    const sRad = Math.max(12, ROAM_BOX_SIZE * 0.22 * shadowScale);
    const sg = c.createRadialGradient(shadowCx, groundLineY, 1, shadowCx, groundLineY, sRad);
    sg.addColorStop(0, `rgba(49, 46, 129, ${shadowAlpha.toFixed(3)})`);
    sg.addColorStop(0.6, `rgba(79, 70, 229, ${(shadowAlpha * 0.42).toFixed(3)})`);
    sg.addColorStop(1, 'rgba(79, 70, 229, 0)');
    c.fillStyle = sg;
    c.beginPath();
    c.ellipse(shadowCx, groundLineY, sRad, Math.max(4, sRad * 0.22), 0, 0, Math.PI * 2);
    c.fill();
    c.restore();

    let beatSqX = 1, beatSqY = 1, beatDropY = 0;
    const bu = clamp(Number(pose.transitionU) || 0, 0, 1);
    if (pose.transitionBeat === 'crouch_enter' || pose.transitionBeat === 'crouch_exit') {
      beatSqX = lerp(1, 1.06, bu);
      beatSqY = lerp(1, 0.92, bu);
      beatDropY = bu * 4.5;
    } else if (pose.transitionBeat === 'overshoot') {
      const decay = 1 - easeOutCubic(bu);
      beatSqX = lerp(1, 0.96, decay);
      beatSqY = lerp(1, 1.05, decay);
    } else if (pose.transitionBeat === 'hop_out') {
      beatSqX = 1.10; beatSqY = 0.90;
    } else if (pose.phase === 'stand_walk_out' && sim.roamVisibleSwapped && pose.u < 0.55) {
      const lu = clamp((pose.u - 0.25) / 0.30, 0, 1);
      const decay = 1 - easeOutCubic(lu);
      beatSqX = lerp(1, 1.10, decay);
      beatSqY = lerp(1, 0.90, decay);
    }
    const bakedWalk = isWalking && isBakedWalkKey(activeRoamKey);
    if (bakedWalk) landingSquash = 0;
    const sWalk = Math.sin(pose.walkPhase);
    const walkBounce = (isWalking && !bakedWalk) ? -(sWalk * sWalk) * 6 : (isCrawlingDown ? Math.sin(pose.walkPhase * 2) * 3.0 : 0);
    const tiltDeg = (pose.phase === 'inspect_hold' || pose.phase === 'return_turn_hold') ? Math.sin(t * 2.2) * 1.8 : ((bakedWalk ? pose.leanDeg * 0.25 : pose.leanDeg) + bendTiltDeg);
    c.save();
    c.translate(half, groundLineY + walkBounce + bendDropY + beatDropY);
    c.scale(((pose.facingRight && !pose.backFacing) ? -1 : 1) * (1 + landingSquash) * bendScaleX * beatSqX * frameDrawScale, (1 - landingSquash * 0.85) * bendScaleY * beatSqY * frameDrawScale);
    c.rotate((tiltDeg * Math.PI) / 180);
    c.drawImage(activeRoamImg, drawOffsetX - half, -shoeY, ROAM_BOX_SIZE, ROAM_BOX_SIZE);
    c.restore();

    if ((pose.phase === 'inspect_hold' || pose.phase === 'return_turn_hold') && pose.holdWord && sim.roamWord) {
      const sx1 = pose.phase === 'return_turn_hold' ? 0.72 : (pose.facingRight ? 0.78 : 0.22);
      const sx2 = pose.phase === 'return_turn_hold' ? 0.28 : (pose.facingRight ? 0.65 : 0.35);
      drawCrystalStar(c, ROAM_BOX_SIZE * sx1, ROAM_BOX_SIZE * 0.365 + Math.sin(t * 4.5) * 2.2, 5.4, t * 2.2, 2, 0.92);
      drawCrystalStar(c, ROAM_BOX_SIZE * sx2, ROAM_BOX_SIZE * 0.295 - Math.sin(t * 4.5) * 2.2, 4.4, -t * 2.2, 1, 0.88);
    }
  }

  function drawDizzySpirals(c, px, py, sx, sy, sc, t, projHead = null) {
    for (const [ec, rad] of [[EYE_L, EYE_RAD_L], [EYE_R, EYE_RAD_R]]) {
      let cx, cy, rx, ry, rot = 0;
      if (projHead) {
        const [wcx, wcy] = projHead(ec[0], ec[1] + 1.5, 0.26);
        const [wrx, wry] = projHead(ec[0] + rad[0] * 0.78, ec[1] + 1.5, 0.26);
        const [wdx, wdy] = projHead(ec[0], ec[1] + 1.5 + rad[1] * 0.74, 0.26);
        cx = px(wcx); cy = py(wcy);
        rx = Math.max(2.2, Math.hypot(px(wrx) - cx, py(wry) - cy));
        ry = Math.max(2.0, Math.hypot(px(wdx) - cx, py(wdy) - cy));
        rot = Math.atan2(py(wry) - cy, px(wrx) - cx);
      } else {
        cx = px(ec[0]); cy = py(ec[1] + 1.5);
        rx = Math.max(2.2, rad[0] * 0.78 * sx); ry = Math.max(2.0, rad[1] * 0.74 * sy);
      }
      c.save();
      c.translate(cx, cy);
      if (rot) c.rotate(rot);
      c.beginPath(); c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); c.clip();
      const rg = c.createRadialGradient(0, 0, 0.5, 0, 0, Math.max(rx, ry));
      rg.addColorStop(0, 'rgba(245,243,255,.74)');
      rg.addColorStop(0.72, 'rgba(224,231,255,.58)');
      rg.addColorStop(1, 'rgba(199,210,254,.26)');
      c.fillStyle = rg;
      c.beginPath(); c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); c.fill();

      c.beginPath();
      for (let i = 0; i <= 34; i++) {
        const u = i / 34, ang = t * 10.5 + u * 3.7 * Math.PI;
        const x = Math.cos(ang) * rx * 0.86 * u, y = Math.sin(ang) * ry * 0.86 * u;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(167,139,250,.78)'; c.lineWidth = Math.max(1.5, 2.45 * sc); c.stroke();
      c.strokeStyle = 'rgba(79,70,229,.92)'; c.lineWidth = Math.max(0.95, 1.55 * sc); c.stroke();
      c.fillStyle = 'rgba(255,255,255,.88)';
      c.beginPath(); c.ellipse(-rx * 0.24, -ry * 0.26, Math.max(1.0, rx * 0.14), Math.max(0.9, ry * 0.14), 0, 0, Math.PI * 2); c.fill();
      c.restore();
    }
    const chairTopY = activeLayers?.chair_back?.orig?.[1] ?? 92;
    const headBoundY = activeManifest.headBounds?.[1] ?? 112;
    const haloY = Math.max(28, Math.min(headBoundY, chairTopY) - 24);
    let hx, hy, starR = 11.5 * sc, orbitRx = 72 * sc, orbitRy = 18 * sc;
    if (projHead) {
      const [whx, why] = projHead(ANCHOR_HEAD[0], haloY, 0.24);
      const [wrx, wry] = projHead(ANCHOR_HEAD[0] + 72, haloY, 0.24);
      const [wdx, wdy] = projHead(ANCHOR_HEAD[0], haloY + 18, 0.24);
      hx = px(whx); hy = py(why);
      orbitRx = Math.hypot(px(wrx) - hx, py(wry) - hy);
      orbitRy = Math.hypot(px(wdx) - hx, py(wdy) - hy);
      starR = Math.max(3.2, orbitRx * (11.5 / 72));
    } else {
      hx = px(ANCHOR_HEAD[0]); hy = py(haloY);
    }
    c.save();
    c.strokeStyle = 'rgba(165,180,252,.36)';
    c.lineWidth = Math.max(0.9, 1.3 * sc);
    c.setLineDash([4 * sc, 5 * sc]);
    c.beginPath(); c.ellipse(hx, hy, orbitRx, orbitRy, 0, 0, Math.PI * 2); c.stroke();
    c.restore();
    const orbitStars = [];
    for (let i = 0; i < 3; i++) {
      const ang = t * 4.2 + i * ((Math.PI * 2) / 3);
      orbitStars.push({ depth: Math.sin(ang), ang, idx: i });
    }
    orbitStars.sort((a, b) => a.depth - b.depth);
    for (const s of orbitStars) {
      const d01 = (s.depth + 1) * 0.5;
      drawCrystalStar(
        c,
        hx + Math.cos(s.ang) * orbitRx,
        hy + Math.sin(s.ang) * orbitRy,
        starR * (0.78 + 0.30 * d01),
        s.ang * 0.85,
        s.idx,
        0.62 + 0.36 * d01
      );
    }
  }

  const _part_props = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createPropsRenderer)(overlayStageCtx);
  const { drawBugSwatGraphic, drawDeskKeyboardOverlay, drawGoodnightLantern, drawSqueezedPeek, drawStarlightFishFeast, syncDeskKeyboardOverlayLayer } = _part_props;

  // Q5: Smart Yield for Bottom Popovers (Anti-Clipping / Image 4)
  const POPOVER_BASE_HOST_Z = 2147483000;
  let popoverYieldObserver = null;
  let popoverYieldTimer = 0;
  let lastPopoverScanAt = 0;
  let curRoamNudgeX = 0;
  const POPOVER_SELECTORS = '[role="menu"],[role="listbox"],[role="dialog"],[data-radix-popper-content-wrapper],[data-state="open"],[data-popover],[data-floating-ui-portal]';

  function getEffectiveStackZ(el) {
    let best = 0;
    let cur = el;
    for (let d = 0; cur && cur !== document.documentElement && d < 8; d++) {
      try {
        const cs = root.getComputedStyle(cur);
        const pos = cs.position;
        const zi = Number.parseInt(cs.zIndex, 10);
        if (Number.isFinite(zi) && zi > 0 && (pos === 'fixed' || pos === 'absolute' || pos === 'sticky' || pos === 'relative')) {
          best = zi;
          break;
        }
      } catch (err) {
        logSwallowed('stackZ', err);
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function rectsOverlap(a, b, pad = 4) {
    return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
  }

  function scanOpenPopovers() {
    if (document.hidden || state.framing === 'capsule') return [];
    const vw = root.innerWidth || 1280;
    const vh = root.innerHeight || 800;
    const seen = new Set();
    const out = [];
    let nodes = [];
    try { nodes = document.querySelectorAll(POPOVER_SELECTORS); } catch (err) { logSwallowed('popoverQuery', err); return out; }
    const consider = (el) => {
      if (!el || seen.has(el) || el.id === HOST_ID || (hostEl && hostEl.contains(el))) return;
      seen.add(el);
      if (el.getAttribute?.('aria-hidden') === 'true') return;
      const r = el.getBoundingClientRect();
      if (r.width < 96 || r.height < 48) return;
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return;
      // Ignore full-viewport backdrops / app shells
      if (r.width >= vw * 0.85 && r.height >= vh * 0.85) return;
      try {
        const cs = root.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) return;
      } catch (err) { logSwallowed('popoverStyle', err); return; }
      out.push({ rect: r, z: getEffectiveStackZ(el) });
    };
    let nodeCount = 0;
    for (const el of nodes) {
      if (++nodeCount > 40) break;
      consider(el);
    }
    // Also catch bottom-anchored high-z floating overlays without ARIA role (capped to avoid layout thrashing)
    try {
      const candidates = document.querySelectorAll('body > div, body > section, body > aside');
      let candCount = 0;
      for (const el of candidates) {
        if (++candCount > 40) break;
        if (!el || seen.has(el) || el.id === HOST_ID || (hostEl && hostEl.contains(el))) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 120 || r.height < 60 || r.bottom < vh * 0.55) continue;
        if (r.width >= vw * 0.85 && r.height >= vh * 0.85) continue;
        const cs = root.getComputedStyle(el);
        if (cs.position !== 'fixed' && cs.position !== 'absolute') continue;
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) continue;
        const zi = Number.parseInt(cs.zIndex, 10);
        if (Number.isFinite(zi) && zi >= 40) consider(el);
      }
    } catch (err) {
      logSwallowed('popoverScanFallback', err);
    }
    return out;
  }

  let popoverYieldDirty = true;
  function applyPopoverSmartYield(force = false) {
    if (!hostEl || document.hidden || state.framing === 'capsule') return;
    const now = Date.now();
    if (!force && !popoverYieldDirty && now - lastPopoverScanAt < 1500) return;
    if (!force && now - lastPopoverScanAt < 250) return;
    lastPopoverScanAt = now;
    popoverYieldDirty = false;
    const popovers = scanOpenPopovers();
    const usagePopOn = Boolean(usagePopoverEl && usagePopoverEl.classList.contains('is-on'));
    if (!popovers.length) {
      if (hostEl.style.zIndex !== String(POPOVER_BASE_HOST_Z)) hostEl.style.zIndex = String(POPOVER_BASE_HOST_Z);
      if (curRoamNudgeX !== 0) {
        curRoamNudgeX = 0;
        roamWrap.style.transform = '';
      }
      whisperEl.classList.toggle('is-popover-yield', usagePopOn);
      return;
    }
    const vw = root.innerWidth || 1280;
    const hostRect = hostEl.getBoundingClientRect();
    const whRect = whisperEl.classList.contains('is-on') ? whisperEl.getBoundingClientRect() : null;
    const roamOn = roamWrap.style.display === 'block';
    const roamRect = roamOn ? roamWrap.getBoundingClientRect() : null;
    // Un-nudged base rect of roamWrap so horizontal nudge doesn't oscillate
    const roamBaseRect = roamRect
      ? { left: roamRect.left - curRoamNudgeX, right: roamRect.right - curRoamNudgeX, top: roamRect.top, bottom: roamRect.bottom, width: roamRect.width, height: roamRect.height }
      : null;

    let minOverlapZ = Infinity;
    let whisperBlocked = false;
    let roamBlocker = null;
    for (const p of popovers) {
      const ovHost = hostRect.width > 0 && rectsOverlap(hostRect, p.rect, 6);
      const ovWh = whRect && whRect.width > 0 && rectsOverlap(whRect, p.rect, 6);
      const ovRoam = roamBaseRect && roamBaseRect.width > 0 && rectsOverlap(roamBaseRect, p.rect, 6);
      if (ovHost || ovWh || ovRoam) {
        if (p.z > 0 && p.z < minOverlapZ) minOverlapZ = p.z;
        else if (minOverlapZ === Infinity) minOverlapZ = 1;
      }
      if (ovWh) whisperBlocked = true;
      if (ovRoam && !roamBlocker) roamBlocker = p.rect;
    }

    if (minOverlapZ < Infinity) {
      const yieldZ = minOverlapZ >= 2 ? Math.min(POPOVER_BASE_HOST_Z - 1, minOverlapZ - 1) : 0;
      const zStr = String(yieldZ);
      if (hostEl.style.zIndex !== zStr) hostEl.style.zIndex = zStr;
    } else if (hostEl.style.zIndex !== String(POPOVER_BASE_HOST_Z)) {
      hostEl.style.zIndex = String(POPOVER_BASE_HOST_Z);
    }

    if (usagePopoverEl && usagePopoverEl.classList.contains('is-on')) {
      whisperBlocked = true;
    }
    whisperEl.classList.toggle('is-popover-yield', whisperBlocked);

    let nextNudgeX = 0;
    if (roamBlocker && roamBaseRect) {
      const margin = 12;
      const shiftLeft = (roamBlocker.left - margin) - roamBaseRect.right;
      const shiftRight = (roamBlocker.right + margin) - roamBaseRect.left;
      const canLeft = roamBaseRect.left + shiftLeft >= 4;
      const canRight = roamBaseRect.right + shiftRight <= vw - 4;
      if (canLeft && (!canRight || Math.abs(shiftLeft) <= Math.abs(shiftRight))) {
        nextNudgeX = Math.round(shiftLeft);
      } else if (canRight) {
        nextNudgeX = Math.round(shiftRight);
      }
    }
    if (nextNudgeX !== curRoamNudgeX) {
      curRoamNudgeX = nextNudgeX;
      roamWrap.style.transform = nextNudgeX !== 0 ? `translateX(${nextNudgeX}px)` : '';
    }
  }

  let popoverYieldRafId = 0;
  function schedulePopoverYieldScan() {
    popoverYieldDirty = true;
    if (popoverYieldTimer || document.hidden) return;
    popoverYieldTimer = setTimeout(() => {
      popoverYieldTimer = 0;
      if (document.hidden || popoverYieldRafId) return;
      popoverYieldRafId = root.requestAnimationFrame(() => {
        popoverYieldRafId = 0;
        applyPopoverSmartYield(true);
      });
    }, 250);
  }
  if (typeof MutationObserver === 'function' && document.body) {
    try {
      popoverYieldObserver = new MutationObserver((muts) => {
        if (document.hidden) return;
        for (const m of muts) {
          if (m.target && (m.target.id === HOST_ID || (hostEl && hostEl.contains(m.target)))) continue;
          // P3: only rescan popovers on structural childList changes or explicit open/visibility ARIA mutations.
          if (m.type === 'childList') {
            let hasEl = false;
            if (m.addedNodes) {
              for (let ni = 0; ni < m.addedNodes.length; ni++) {
                if (m.addedNodes[ni] && m.addedNodes[ni].nodeType === 1) { hasEl = true; break; }
              }
            }
            if (!hasEl && m.removedNodes) {
              for (let ni = 0; ni < m.removedNodes.length; ni++) {
                if (m.removedNodes[ni] && m.removedNodes[ni].nodeType === 1) { hasEl = true; break; }
              }
            }
            if (!hasEl) continue;
          }
          schedulePopoverYieldScan();
          break;
        }
      });
      popoverYieldObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-state', 'aria-hidden', 'open'],
      });
    } catch (err) { logSwallowed('popoverYieldObserver', err); }
  }

  const _part_menu = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createMenuUi)(overlayUiCtx);
  const { buildContextMenu, closeContextMenu, openMenuFolder, openPrismMenu, togglePrismMenu } = _part_menu;

  function isPointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      const dy = yj - yi;
      const denom = Math.abs(dy) < 1e-9 ? (dy < 0 ? -1e-9 : 1e-9) : dy;
      const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / denom + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }
  function hitTestDeskKey(lx, ly, dims) {
    if (state.keyHudMode !== 'desk' || state.squeezed || !Array.isArray(DESK_KB_QUAD) || DESK_KB_QUAD.length !== 4) return null;
    if (sim.activeActionPoseKey && sim.actionPoseMix >= 0.50) return null;
    const cam = getCameraProj(dims.w, Math.max(1, dims.stageH));
    const bx = cam.cx + (((lx / Math.max(1, dims.w)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomX);
    const by = cam.cy + (((ly / Math.max(1, dims.stageH)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomY);
    if (!isPointInPoly(bx, by, DESK_KB_QUAD)) return null;
    for (const k of DESK_KEYS) {
      const poly = [
        bilerpQuad(DESK_KB_QUAD, k.u, k.v),
        bilerpQuad(DESK_KB_QUAD, k.u + k.uw, k.v),
        bilerpQuad(DESK_KB_QUAD, k.u + k.uw, k.v + k.vh),
        bilerpQuad(DESK_KB_QUAD, k.u, k.v + k.vh),
      ];
      if (isPointInPoly(bx, by, poly)) return k;
    }
    return null;
  }

  let mouseHeldDeskKey = null;
  let dragging = false, dragMoved = false, pressGlobal = [0, 0], pressOffset = [0, 0], pressLocal = [0, 0];
  const onCanvasDown = (e) => {
    markFrameDirty();
    wakeLoop();
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
      openPrismMenu({ x: e.clientX, y: e.clientY });
      return;
    }
    if (e.button !== 0 || state.locked) return;
    closeContextMenu();
    if (typeof hideUsagePopover === 'function') hideUsagePopover(true);
    const r = hostEl.getBoundingClientRect();
    const lx = e.clientX - r.left;
    const ly = e.clientY - r.top;
    // Q2: Direct mouse click on the 104-key desk keyboard (incl. punctuation & Numpad) depresses key without dragging catgirl!
    const hitKey = hitTestDeskKey(lx, ly, getCanvasDims());
    if (hitKey) {
      e.preventDefault();
      e.stopPropagation();
      mouseHeldDeskKey = hitKey.code;
      sim.pressedLocal.add(hitKey.code);
      sim.keyPressAnim.set(hitKey.code, 1);
      localKeyDownAt.set(hitKey.code, sim.t);
      recordTypedKey(hitKey.code);
      if (/^Key[A-Z]$/.test(hitKey.code)) recordTypedChar(hitKey.code.slice(3).toLowerCase());
      playSoftSfx('tap');
      syncPressedKeys(false, true);
      return;
    }
    dragging = true; dragMoved = false; pressGlobal = [e.clientX, e.clientY];
    pressOffset = [lx, ly]; pressLocal = [lx, ly];
    sim.dragPrevX = e.clientX; sim.dragPrevY = e.clientY; sim.dragPrevT = performance.now();
    canvas.classList.add('is-drag');
  };
  const onGlobalMouseDown = (e) => {
    if (state.mouseTracking === false) return;
    if (e.button === 0) sim.mouseLeftFlash = 1;
    else if (e.button === 2) sim.mouseRightFlash = 1;
    sim.mouseClickPulse = 1;
    sim.lastMouseWaveT = sim.t;
    const [mx0, my0] = activeGeom.deskMouse || [878, 804];
    if (sim.catVisible && !state.squeezed && !sim.asleepInCorner) {
      spawnSparkles(mx0 + sim.mouseSmoothX * 22, my0 - 10 + sim.mouseSmoothY * 10, 3, 28);
    }
  };
  let lastMeaningfulMouseX = -9999;
  let lastMeaningfulMouseY = -9999;
  const onDocMouseMove = (e) => {
    const vw = Math.max(320, root.innerWidth || 1200), vh = Math.max(240, root.innerHeight || 800);
    sim.mouseNormX = clamp((e.clientX / vw) * 2 - 1, -1, 1);
    sim.mouseNormY = clamp((e.clientY / vh) * 2 - 1, -1, 1);
    const moveDist = Math.hypot(e.clientX - lastMeaningfulMouseX, e.clientY - lastMeaningfulMouseY);
    if (state.mouseTracking !== false && (dragging || moveDist >= 24)) {
      sim.lastMouseWaveT = sim.t;
    }

    const r = canvas.getBoundingClientRect();
    const rx = e.clientX - (r.left + r.width * 0.5), ry = e.clientY - (r.top + r.height * 0.28);
    sim.targetLookX = clamp(rx / 380, -1, 1); sim.targetLookY = clamp(ry / 260, -1, 1);
    if (r.width > 0 && r.height > 0) {
      const cam = getCameraProj(r.width, Math.max(1, r.height));
      sim.cursorTargetBx = cam.cx + ((((e.clientX - r.left) / r.width) * 2 - 1) * 512) / Math.max(0.01, cam.zoomX);
      sim.cursorTargetBy = cam.cy + ((((e.clientY - r.top) / r.height) * 2 - 1) * 512) / Math.max(0.01, cam.zoomY);
      sim.lastCursorMoveT = sim.t;
    }
    const haloDistNow = Math.hypot(e.clientX - (r.left + r.width * 0.5), e.clientY - (r.top + r.height * 0.36));
    const lookDelta = Math.max(Math.abs(sim.targetLookX - sim.lookX), Math.abs(sim.targetLookY - sim.lookY));
    // P2: do not spike idle 4-5fps sleep back to 60fps on tiny unrelated mouse moves far from the cat.
    if (dragging || (state.mouseTracking !== false && !state.focusMode && !sim.asleepInCorner && (haloDistNow <= 280 || (moveDist >= 42 && lookDelta > 0.14)))) {
      lastMeaningfulMouseX = e.clientX;
      lastMeaningfulMouseY = e.clientY;
      sim.lastActivityAt = sim.t;
      markFrameDirty();
      wakeLoop();
    }
    if (!state.squeezed && !sim.asleepInCorner && sim.goodnightPhase === 'none' && sim.roamPhase === 'none') {
      const dist = Math.hypot(rx, ry), nowMs = performance.now();
      const haloDist = Math.hypot(e.clientX - (r.left + r.width * 0.5), e.clientY - (r.top + r.height * 0.36));
      const menuOpenNow = menuEl.classList.contains('is-open');
      if (state.mouseTracking !== false && !dragging && !menuOpenNow && !statsOpen && sim.t >= sim.dizzyUntil && sim.t - sim.lastTypingAt >= 1.4 && haloDist >= 52 && haloDist <= 220) {
        sim.proximityChaseUntil = sim.t + 1.8;
        if (sim.cursorTargetBx > 544) sim.clawSlashSide = 'right';
        else if (sim.cursorTargetBx < 480) sim.clawSlashSide = 'left';
      } else if (haloDist > 250 || state.mouseTracking === false) {
        sim.proximityChaseUntil = Math.min(sim.proximityChaseUntil, sim.t);
      }
      if (sim.prevCursorPos) {
        const dt = Math.max(0.008, (nowMs - sim.prevCursorPos.t) / 1000);
        const spd = Math.hypot(rx - sim.prevCursorPos.x, ry - sim.prevCursorPos.y) / dt;
        if (
          state.mouseTracking !== false && spd >= 950 &&
          sim.t - sim.lastMouseReactWhisperT >= 25 && sim.t >= sim.whisperUntil &&
          sim.t >= sim.dizzyUntil && sim.t >= sim.chaseUntil
        ) {
          sim.lastMouseReactWhisperT = sim.t;
          setWhisper(pickAgeQuote('mouseReact'), 2.6, 'happy');
        }
        if (dist <= 320) {
          const ang = Math.atan2(ry, rx);
          sim.cursorFastSec = dist <= 270 && spd >= 540 ? sim.cursorFastSec + dt : Math.max(0, sim.cursorFastSec - dt * 1.4);
          if (dist <= 270 && spd >= 540 && sim.cursorFastSec >= 0.16 && sim.t - sim.clawSlashStart >= 0.55 && sim.t >= sim.dizzyUntil) {
            triggerCursorPounce(rx > 20 ? 'right' : 'left');
          }
          if (dist <= 280 && sim.prevCursorAng != null && spd >= 220) {
            let dA = ang - sim.prevCursorAng; while (dA > Math.PI) dA -= Math.PI * 2; while (dA < -Math.PI) dA += Math.PI * 2;
            sim.cursorSpinRad += dA;
            if (Math.abs(sim.cursorSpinRad) >= 4.2 * Math.PI && sim.t >= sim.dizzyUntil) triggerCursorDizzy();
          }
          sim.prevCursorAng = ang;
        } else { sim.prevCursorAng = null; sim.cursorFastSec = 0; sim.cursorSpinRad *= 0.85; }
      } else { sim.prevCursorAng = null; sim.cursorFastSec = 0; }
      sim.prevCursorPos = { x: rx, y: ry, t: nowMs };
    }
    if (dragging) {
      if (Math.hypot(e.clientX - pressGlobal[0], e.clientY - pressGlobal[1]) > 4) dragMoved = true;
      const nowMs = performance.now();
      const dtDrag = Math.max(0.008, (nowMs - (sim.dragPrevT || nowMs)) / 1000);
      const instVx = clamp((e.clientX - (sim.dragPrevX || e.clientX)) / dtDrag, -2200, 2200);
      const instVy = clamp((e.clientY - (sim.dragPrevY || e.clientY)) / dtDrag, -2200, 2200);
      sim.dragVx = lerp(sim.dragVx, instVx, 0.45);
      sim.dragVy = lerp(sim.dragVy, instVy, 0.45);
      sim.dragPrevX = e.clientX; sim.dragPrevY = e.clientY; sim.dragPrevT = nowMs;
      const dims = getCanvasDims(), totalH = dims.h;
      state.x = clamp(Math.round(e.clientX - pressOffset[0]), 4, Math.max(4, vw - dims.w - 4));
      state.y = clamp(Math.round(e.clientY - pressOffset[1]), 4, Math.max(4, vh - totalH - 4));
      hostEl.style.right = hostEl.style.bottom = ''; hostEl.style.left = `${state.x}px`; hostEl.style.top = `${state.y}px`;
      positionFloatingOverlays();
    }
  };
  const onDocMouseUp = () => {
    if (mouseHeldDeskKey) {
      const code = mouseHeldDeskKey;
      mouseHeldDeskKey = null;
      sim.pressedLocal.delete(code);
      localKeyDownAt.delete(code);
      syncPressedKeys(false, false);
      return;
    }
    if (!dragging) return;
    dragging = false; canvas.classList.remove('is-drag');
    if (dragMoved) {
      triggerSquashImpulse(-1.85);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 60, 5, 38);
      const speed = Math.hypot(sim.dragVx || 0, sim.dragVy || 0);
      if (speed > 180 && state.x != null && state.y != null) {
        sim.throwVx = clamp(sim.dragVx, -1600, 1600);
        sim.throwVy = clamp(sim.dragVy, -1600, 1600);
        sim.throwing = true;
      } else {
        sim.throwing = false;
        sim.throwVx = 0;
        sim.throwVy = 0;
        saveState({ x: state.x, y: state.y });
      }
      return;
    }
    if (state.squeezed) { setSqueezed(false, true); return; }
    if (sim.roamPhase !== 'none') { retreatComposerRoam(); return; }
    const reg = hitTestStage(pressLocal[0], pressLocal[1], getCanvasDims());
    if (reg === 'head') triggerHeadpat();
    else if (reg === 'tail') triggerTailPet();
    else if (reg === 'belly') triggerBellyPet();
    else spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 4, 36);
  };
  const onDocClick = (e) => {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    const inMenu = path.includes(menuEl) || path.includes(submenuEl) || path.includes(subsubmenuEl);
    const inPrism = Boolean(_part_prism && _part_prism.containsEventPath(e));
    if (!inMenu && !inPrism) closeContextMenu();
    if (!path.includes(quotaWrapEl) && (!usagePopoverEl || !path.includes(usagePopoverEl))) {
      if (typeof hideUsagePopover === 'function') hideUsagePopover(true);
    }
  };
  const onWindowResize = () => {
    lastDrawerCheckAt = 0;
    lastThemeCheckAt = 0;
    detectHostTheme(true);
    if (sim.roamPhase !== 'none') retreatComposerRoam();
    applyHostPosition(getCanvasDims(), true);
  };
  let lastWheelZoomSaveAt = 0;
  let lastWheelWhisperAt = 0;
  const onCanvasWheel = (e) => {
    if (state.locked || state.squeezed || state.framing === 'capsule') return;
    if (!e || Math.abs(e.deltaY || 0) < 1) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    const next = clamp(Math.round((state.scale + step) * 20) / 20, MIN_SCALE, MAX_SCALE);
    if (Math.abs(next - state.scale) < 0.001) return;
    state.scale = next;
    resizeCanvas();
    renderFrame();
    if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    const now = Date.now();
    if (now - lastWheelZoomSaveAt >= 180) {
      lastWheelZoomSaveAt = now;
      saveState({ scale: state.scale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale09Migrated: true, scale110Migrated: true });
    }
    if (now - lastWheelWhisperAt >= 650) {
      lastWheelWhisperAt = now;
      setWhisper(t('scaleWhisper', { pct: Math.round(state.scale * 100) }), 1.6, 'happy');
    }
  };
  function isSensitiveInputTarget(e) {
    const candidates = [];
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    if (path.length > 0) candidates.push(path[0]);
    if (e.target) candidates.push(e.target);
    let ae = document.activeElement;
    while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement;
    if (ae) candidates.push(ae);
    const sensitiveRe = /(password|passwd|secret|api[-_]?key|token|credit|cvv|ssn|otp|one-time-code|current-password|new-password|cc-)/i;
    for (const el of candidates) {
      if (!el || typeof el !== 'object') continue;
      const tag = String(el.tagName || '').toUpperCase();
      const getMeta = (node) => `${node.name || ''} ${node.id || ''} ${node.getAttribute?.('autocomplete') || ''} ${node.getAttribute?.('aria-label') || ''} ${node.getAttribute?.('placeholder') || ''} ${node.getAttribute?.('data-sensitive') || ''}`;
      const isFlaggedSensitive = (node) => {
        const ds = String(node.getAttribute?.('data-sensitive') || '').toLowerCase();
        return ds === 'true' || ds === '1' || node.getAttribute?.('data-type') === 'password' || sensitiveRe.test(getMeta(node));
      };
      if (tag === 'INPUT') {
        const typ = String(el.type || '').toLowerCase();
        if (typ === 'password' || isFlaggedSensitive(el)) return true;
      } else if (tag === 'TEXTAREA') {
        if (isFlaggedSensitive(el)) return true;
      } else if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true' || el.getAttribute?.('contenteditable') === '') {
        // Allow benign chat composers (e.g. Lexical/ProseMirror contenteditable); only block flagged sensitive editors.
        if (isFlaggedSensitive(el)) return true;
      }
    }
    return false;
  }
  pillModeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (sim.asleepInCorner) wakeFromGoodnight();
    else { saveState({ framing: 'full' }); setCameraPreset('full'); resizeCanvas(); }
  });
  squeezeBubble.addEventListener('click', (e) => { e.stopPropagation(); setSqueezed(false, true); });

  const onCompositionEnd = () => {
    sim.lastActivityAt = sim.t;
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      let closedAny = false;
      if (menuEl.classList.contains('is-open') || (_part_prism && _part_prism.isOpen())) { closeContextMenu(true); closedAny = true; }
      if (usagePopoverEl && usagePopoverEl.classList.contains('is-on')) { if (typeof hideUsagePopover === 'function') hideUsagePopover(true); closedAny = true; }
      if (aiConfirmEl.classList.contains('is-open')) { closeAiDistillConfirmModal(); closedAny = true; }
      if (privacyModalEl.classList.contains('is-open')) {
        privacyModalEl.classList.remove('is-open');
        syncDialogFocus(privacyModalEl, false);
        saveState({ privacyNoticeShown: true, privacyNoticeVersion: Number(SHARED_RULES.privacyNoticeVersion || 1) });
        closedAny = true;
      }
      if (ownerNoticeEl.classList.contains('is-open')) {
        ownerNoticeEl.classList.remove('is-open', 'is-below-privacy');
        syncDialogFocus(ownerNoticeEl, false);
        closedAny = true;
      }
      syncModalScrim();
      if (roadmapOpen && _part_roadmap?.setRoadmapOpen) { _part_roadmap.setRoadmapOpen(false); closedAny = true; }
      if (statsOpen) { toggleStatsPopover(false); closedAny = true; }
      if (_part_ownerQuota?.ownerMemOpen) { toggleOwnerMemCard(false); closedAny = true; }
      if (isOwnerMachine === true && _part_debug?.isOpen?.()) { _part_debug.close(); closedAny = true; }
      if (closedAny) return;
    }
    if (e.ctrlKey && e.altKey && e.shiftKey && !e.metaKey) {
      const k = String(e.key || '').toUpperCase();
      if (k === 'T') {
        e.preventDefault();
        const nextLock = !state.locked;
        saveState({ locked: nextLock });
        setWhisper(t(nextLock ? 'lockedWhisper' : 'unlockedWhisper'), 2.8, nextLock ? 'cozy' : 'happy', { force: true });
        return;
      }
      if (k === 'D') {
        e.preventDefault();
        const nextFocus = !state.focusMode;
        saveState({ focusMode: nextFocus });
        setWhisper(t(nextFocus ? 'focusOnWhisper' : 'focusOffWhisper'), 2.6, nextFocus ? 'cozy' : 'happy', { force: true });
        return;
      }
      if (k === 'B') {
        e.preventDefault();
        if (state.incompleteTasks.length > 0) { todoBubbleOpen = true; renderTodoBubble(); }
        else if (lastTaskEvent) announceTaskComplete(lastTaskEvent);
        else { triggerEventPose('no_task_record', 2.6); setWhisper(t('noTaskRecordWhisper'), 3.0); }
        return;
      }
      if (k === 'K') { e.preventDefault(); const o = ['desk', 'compact', 'full', 'bubble', 'hidden']; saveState({ keyHudMode: o[(o.indexOf(state.keyHudMode) + 1) % o.length] }); resizeCanvas(); return; }
      if (k === 'F') { e.preventDefault(); const o = ['full', 'half', 'micro', 'capsule'], n = o[(o.indexOf(state.framing) + 1) % o.length]; saveState({ framing: n }); if (n !== 'capsule') setCameraPreset(n); resizeCanvas(); return; }
      if (k === 'S') { e.preventDefault(); setSqueezed(!state.squeezed, true); return; }
      if (k === 'G') { e.preventDefault(); startGoodnightRitual(sim.goodnightSummary); return; }
    }
    if (e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
      const expMap = { Digit1: 'auto', Digit2: 'happy', Digit3: 'blink', Digit4: 'cozy', '1': 'auto', '2': 'happy', '3': 'blink', '4': 'cozy' };
      const expMode = expMap[e.code] || expMap[String(e.key || '')];
      if (expMode) {
        e.preventDefault();
        if (sim) sim.expressionOverride = expMode;
        saveState({ expressionOverride: expMode });
        const wMap = { auto: 'expAutoWhisper', happy: 'expHappyWhisper', blink: 'expBlinkWhisper', cozy: 'expCozyWhisper' };
        setWhisper(t(wMap[expMode]), 2.4, expMode === 'cozy' ? 'cozy' : 'happy', { force: true });
        return;
      }
    }
    if (isSensitiveInputTarget(e)) return;
    const code = normalizeEventCode(e.code, e.key);
    const isRepeat = Boolean(e.repeat);
    if (!isRepeat && code) {
      const nowPerf = performance.now();
      lastLocalKeyAt.set(code, nowPerf);
      if (nowPerf - (lastRemoteKeyAt.get(code) || 0) > 220) {
        recordTypedKey(code);
        if (/^Key[A-Z]$/.test(code) && !e.ctrlKey && !e.altKey && !e.metaKey) {
          recordTypedChar(code.slice(3).toLowerCase());
        }
      }
    }
    if (code) {
      sim.pressedLocal.add(code);
      localKeyDownAt.set(code, sim.t);
      syncPressedKeys(false, !isRepeat);
      markFrameDirty();
      wakeLoop();
    }
  };
  const onKeyUp = (e) => {
    const c = normalizeEventCode(e.code, e.key);
    if (c) {
      sim.pressedLocal.delete(c);
      localKeyDownAt.delete(c);
      syncPressedKeys(false, false);
    }
  };
  const onCtxMenu = (e) => e.preventDefault();
  let statsFlushTimer = null;
  function startStatsFlushTimer() {
    if (statsFlushTimer || document.hidden) return;
    statsFlushTimer = setInterval(flushStatsDelta, 1500);
  }
  function stopStatsFlushTimer() {
    if (statsFlushTimer) { clearInterval(statsFlushTimer); statsFlushTimer = null; }
  }
  startStatsFlushTimer();
  const onPageHide = () => flushStatsDelta();

  let rafId = 0, rafTimerId = 0, lastNow = performance.now(), lastRenderAt = 0, lastDomPoll = 0, lastIncompletePoll = 0;
  function scheduleNextTick(fpsCap) {
    if (rafId) { root.cancelAnimationFrame(rafId); rafId = 0; }
    if (rafTimerId) { clearTimeout(rafTimerId); rafTimerId = 0; }
    if (document.hidden) { hiddenPaused = true; return; }
    hiddenPaused = false;
    if (fpsCap >= 55) {
      rafId = root.requestAnimationFrame(tick);
      return;
    }
    // P2: use setTimeout backoff aligned to target FPS instead of burning 60Hz rAF callbacks while idle.
    const delayMs = Math.max(16, Math.round(1000 / Math.max(1, fpsCap)));
    rafTimerId = setTimeout(() => {
      rafTimerId = 0;
      if (document.hidden) { hiddenPaused = true; return; }
      rafId = root.requestAnimationFrame(tick);
    }, delayMs);
  }
  function wakeLoop() {
    if (document.hidden) return;
    if (rafTimerId) {
      clearTimeout(rafTimerId);
      rafTimerId = 0;
      if (!rafId) {
        lastNow = performance.now();
        rafId = root.requestAnimationFrame(tick);
      }
    } else if (!rafId) {
      hiddenPaused = false;
      lastNow = performance.now();
      rafId = root.requestAnimationFrame(tick);
    }
  }
  function getTargetFpsCap() {
    const fpsCfg = (SHARED_RULES.idleFps && typeof SHARED_RULES.idleFps === 'object') ? SHARED_RULES.idleFps : {};
    const fpsAsleep = Math.max(1, Number(fpsCfg.asleep) || 4);
    const fpsCalm = Math.max(2, Number(fpsCfg.calm) || 5);
    const fpsPulse = Math.max(6, Number(fpsCfg.pulse) || 16);
    const fpsActive = Math.max(30, Number(fpsCfg.active) || 60);
    if (sim.asleepInCorner || state.framing === 'capsule') return fpsAsleep;
    if (state.focusMode) {
      const focusActive = dragging || sim.pressedExtended.size > 0 || sim.t - sim.lastTypingAt < 1.0;
      return focusActive ? fpsPulse : fpsAsleep;
    }
    const isBlending = (sim.leftArmMix > 0.02 && sim.leftArmMix < 0.98) ||
      (sim.rightArmMix > 0.02 && sim.rightArmMix < 0.98) ||
      (sim.typingPostureMix > 0.02 && sim.typingPostureMix < 0.98) ||
      (sim.reachArmMix > 0.02) ||
      (sim.keyPressAnim.size > 0) ||
      (sim.cuteFistMix > 0.02 && sim.cuteFistMix < 0.98) ||
      (sim.happyMix > 0.02 && sim.happyMix < 0.98) ||
      (sim.cozyMix > 0.02 && sim.cozyMix < 0.98) ||
      (sim.typingFocusMix > 0.02 && sim.typingFocusMix < 0.98);
    const isTransActive = (sim.poseTrans && sim.poseTrans.phase !== 'idle') ||
      (sim.cuteFistsTrans && sim.cuteFistsTrans.phase !== 'idle') ||
      (sim.mouseGrabTrans && sim.mouseGrabTrans.phase !== 'idle') ||
      (sim.exprTrans && sim.exprTrans.phase !== 'idle') ||
      (sim.outfitTrans && sim.outfitTrans.phase !== 'idle') ||
      Boolean(isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview?.abState);
    const isActive = dragging || sim.throwing || isBlending || isTransActive || sim.entranceActive || sim.roamPhase !== 'none' || sim.pressedExtended.size > 0 ||
      sim.sparkles.length > 0 || sim.keyGlows.size > 0 || sim.keyRipples.length > 0 ||
      sim.keyBubbles.length > 0 || sim.bugPhase !== 'none' || sim.goodnightPhase !== 'none' ||
      sim.idleAction !== 'none' || sim.fishPhase !== 'none' ||
      (sim.t - (sim.headpatFxStart ?? -10) < 1.85) || (sim.t - (sim.pounceFxStart ?? -10) < 1.1) ||
      sim.t < sim.leftTapHoldUntil || sim.t < sim.rightTapHoldUntil || sim.t < sim.cuteFistsUntil ||
      sim.t < sim.tailPetUntil || sim.t < sim.bellyPetUntil ||
      (sim.speechDur > 0 && sim.t < sim.speechStartT + sim.speechDur) ||
      Math.abs(sim.squashSpring.pos) > 0.005 || Math.abs(sim.squashSpring.vel) > 0.02 ||
      sim.mouseLeftFlash > 0.02 || sim.mouseRightFlash > 0.02 ||
      (state.mouseTracking !== false && !state.focusMode && !sim.asleepInCorner && (Math.abs(sim.mouseSmoothX - sim.mouseNormX) > 0.06 || Math.abs(sim.mouseSmoothY - sim.mouseNormY) > 0.06)) ||
      Math.abs(sim.tailSpring.pos) > 0.25 || Math.abs(sim.tailSpring.vel) > 1 ||
      Math.abs(sim.bellySpring.pos) > 0.25 || Math.abs(sim.bellySpring.vel) > 1 ||
      sim.t < sim.dizzyUntil || sim.t < sim.chaseUntil ||
      Math.abs(sim.targetCam.scale - sim.curScale) > 0.01 || sim.t - sim.lastActivityAt < 2.5;
    return isActive ? fpsActive : fpsCalm;
  }

  function reportOverlayStatus() {
    const r = canvas.getBoundingClientRect();
    postToHost({
      type: 'overlay.status', version: OVERLAY_VERSION, theme: OVERLAY_THEME,
      mounted: Boolean(document.getElementById(HOST_ID)), atlasLoaded,
      rendererType: glRig ? glRig.getRendererType() : '2d',
      compactPerch: false,
      activeIdleAction: sim.idleAction,
      mouthViseme: sim.mouthViseme,
      happyMix: Number(sim.happyMix.toFixed(3)),
      blinkMix: Number(sim.blinkSmoothMix.toFixed(3)),
      skin: state.skin, scale: state.scale, language: state.language, locale: getLocale(),
      squeezed: state.squeezed, framing: state.framing, keyHudMode: state.keyHudMode, style: activeManifest.style || 'grown-adult',
      rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      viewport: { width: root.innerWidth || 0, height: root.innerHeight || 0 },
    });
  }

  function computeV6TypingTarget(side, pts, kin, bs) {
    const rest = kin.tipRest || kin.idleTarget || (side === 'L' ? [366, 789] : [620, 788]);
    if (!pts.length) {
      const home = kin.idleTarget || rest;
      return [home[0] + (side === 'L' ? 8 : -8), home[1]];
    }
    const avgX = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const avgY = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const restWorldX = HIP_ANCHOR[0] + (rest[0] - HIP_ANCHOR[0]) * bs;
    const restWorldY = HIP_ANCHOR[1] + (rest[1] - HIP_ANCHOR[1]) * bs;
    const [worldDx, worldDy] = comfortZoneOffset(side, avgX - restWorldX, avgY - restWorldY);
    return [rest[0] + worldDx / bs, rest[1] + worldDy / bs];
  }

  function tick(now) {
    rafId = 0;
    if (document.hidden) { hiddenPaused = true; return; }
    hiddenPaused = false;
    curFpsCap = getTargetFpsCap();
    const minIntervalMs = curFpsCap < 60 ? 1000 / curFpsCap : 0;
    if (minIntervalMs > 0 && now - lastRenderAt < minIntervalMs - 2) {
      scheduleNextTick(curFpsCap); return;
    }

    const rawDt = Math.min(0.12, Math.max(0.004, (now - lastNow) / 1000));
    const timeScale = (isOwnerMachine === true && sim.debugPreview && sim.debugPreview.active)
      ? clamp(Number(sim.debugPreview.timeScale) || 1, 0.1, 2)
      : 1;
    const dt = rawDt * timeScale;
    lastNow = lastRenderAt = now; sim.t += dt; sim.lastDt = dt;
    if (sim.throwing && !dragging && state.x != null && state.y != null) {
      const vwT = Math.max(320, root.innerWidth || 1200);
      const vhT = Math.max(240, root.innerHeight || 800);
      const dimsT = getCanvasDims();
      const maxXT = Math.max(4, vwT - dimsT.w - 4);
      const maxYT = Math.max(4, vhT - Math.max(48, dimsT.h) - 4);
      state.x += sim.throwVx * dt;
      state.y += sim.throwVy * dt;
      let bounced = false;
      if (state.x < 4) { state.x = 4; sim.throwVx = Math.abs(sim.throwVx) * 0.48; bounced = true; }
      else if (state.x > maxXT) { state.x = maxXT; sim.throwVx = -Math.abs(sim.throwVx) * 0.48; bounced = true; }
      if (state.y < 4) { state.y = 4; sim.throwVy = Math.abs(sim.throwVy) * 0.48; bounced = true; }
      else if (state.y > maxYT) { state.y = maxYT; sim.throwVy = -Math.abs(sim.throwVy) * 0.48; bounced = true; }
      if (bounced) triggerSquashImpulse(-0.9);
      const dampT = Math.exp(-dt * 4.2);
      sim.throwVx *= dampT;
      sim.throwVy *= dampT;
      hostEl.style.right = hostEl.style.bottom = '';
      hostEl.style.left = `${Math.round(state.x)}px`;
      hostEl.style.top = `${Math.round(state.y)}px`;
      positionFloatingOverlays();
      if (Math.hypot(sim.throwVx, sim.throwVy) < 22) {
        sim.throwing = false;
        sim.throwVx = 0;
        sim.throwVy = 0;
        state.x = Math.round(state.x);
        state.y = Math.round(state.y);
        saveState({ x: state.x, y: state.y });
      }
    }
    if (state.focusMode) {
      if (!sim.focusStartAt) sim.focusStartAt = sim.t;
      const fDur = sim.t - sim.focusStartAt;
      if (fDur > (sim.longestFocusSec || 0)) sim.longestFocusSec = fDur;
    } else if (sim.focusStartAt) {
      sim.focusStartAt = 0;
    }
    if (isOwnerMachine === true && sim.debugPreview && sim.debugPreview.active && sim.debugPreview.abState) {
      const ab = sim.debugPreview.abState;
      if (ab.stage === 'dwell_a') {
        ab.elapsed += dt;
        if (ab.elapsed >= ab.dwellSec) {
          ab.stage = 'to_b';
          ab.elapsed = 0;
          applyDebugSingleAction(ab.toId, { fromAb: true });
        }
      }
    }
    if (sim.outfitTrans && sim.outfitTrans.phase !== 'idle') {
      const ot = sim.outfitTrans;
      ot.elapsed += dt;
      if (ot.phase === 'anticipation') {
        const u = clamp(ot.elapsed / Math.max(0.02, ot.antSec), 0, 1);
        ot.sqX = lerp(1, 1.045, smoothStep(u));
        ot.sqY = lerp(1, 0.935, smoothStep(u));
        ot.blinkReq = true;
        if (u >= 1 && !ot.swapped) {
          ot.swapped = true;
          ot.phase = 'peak_swap';
          const fn = ot.pendingSwap;
          ot.pendingSwap = null;
          if (typeof fn === 'function') fn();
          ot.phase = 'overshoot';
          ot.elapsed = 0;
        }
      } else if (ot.phase === 'overshoot') {
        const u = clamp(ot.elapsed / Math.max(0.02, ot.overSec), 0, 1);
        const decay = 1 - easeOutCubic(u);
        ot.sqX = lerp(1, 0.98, decay);
        ot.sqY = lerp(1, 1.03, decay);
        ot.blinkReq = u < 0.25;
        if (u >= 1) {
          ot.phase = 'idle';
          ot.sqX = 1; ot.sqY = 1; ot.blinkReq = false;
        }
      }
    } else if (sim.outfitTrans) {
      sim.outfitTrans.sqX = 1; sim.outfitTrans.sqY = 1; sim.outfitTrans.blinkReq = false;
    }
    if (sim.pressedLocal.size > 0) {
      let expired = false;
      for (const code of Array.from(sim.pressedLocal)) {
        if (!sim.pressedRemote.has(code) && (sim.t - (localKeyDownAt.get(code) ?? sim.t)) > 1.2) {
          sim.pressedLocal.delete(code);
          localKeyDownAt.delete(code);
          expired = true;
        }
      }
      if (expired) syncPressedKeys(false, false);
    }
    if (sim.entranceActive) { sim.entranceElapsed += dt; syncEntranceState(true); }

    if (sim.roamPhase !== 'none') {
      sim.roamElapsed += dt;
      const prevPhase = sim.roamPhase;
      const pose = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan);
      sim.roamPhase = pose.phase;
      if (pose.phase === 'inspect_hold' && prevPhase === 'reach_pickup') {
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.5);
      }
      if (pose.phase === 'none') {
        sim.roamElapsed = 0;
        sim.roamCurRect = null;
        sim.roamPlan = null;
        sim.sitBounceSpring.vel -= 110;
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.2);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 5, 40);
      }
    }

    if (sim.bugPhase !== 'none') {
      sim.bugElapsed += dt; const el = sim.bugElapsed, [bx, by] = activeGeom.bugHome || [232, 646];
      if (el < 1.05) { sim.bugPhase = 'spot'; sim.bugProgress = el / 1.05; sim.bugX = bx + Math.sin(el * 9.5) * 42; sim.bugY = by + Math.cos(el * 6.8) * 9; }
      else if (el < 1.55) { if (!sim.bugSlapTrig) { sim.bugSlapTrig = true; sim.rightTapPulse = 1; sim.sitBounceSpring.vel -= 120; spawnSparkles(sim.bugX, sim.bugY, 7, 46); } sim.bugPhase = 'slap'; sim.bugProgress = (el - 1.05) / 0.5; }
      else if (el < 3.4) { if (!sim.bugWinTrig) { sim.bugWinTrig = true; sim.errorsFixedCount = (sim.errorsFixedCount || 0) + 1; sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2); playSoftSfx('chime'); setWhisper(t('bugWinWhisper'), 3.2, 'happy'); } sim.bugPhase = 'victory'; sim.bugProgress = (el - 1.55) / 1.85; }
      else sim.bugPhase = 'none';
    }
    if (sim.fishPhase !== 'none') {
      sim.fishElapsed += dt;
      syncFishFeastState(true);
      for (let i = sim.fishCrumbs.length - 1; i >= 0; i--) {
        sim.fishCrumbs[i].age += dt;
        if (sim.fishCrumbs[i].age >= sim.fishCrumbs[i].dur) sim.fishCrumbs.splice(i, 1);
      }
    }
    const slouchCfg = (SHARED_RULES.slouch && typeof SHARED_RULES.slouch === 'object') ? SHARED_RULES.slouch : {};
    const slouchStartSec = Number(slouchCfg.startSec) || 25.0;
    const slouchFullSec = Number(slouchCfg.fullSec) || 55.0;
    const slouchPoseThr = Number(slouchCfg.poseBlendThreshold) || 0.55;
    if (sim.idleAction === 'none' && sim.roamPhase === 'none' && !state.squeezed && !sim.asleepInCorner && sim.pressedExtended.size === 0 && (sim.t - sim.lastTypingAt) > 2.5 && sim.t >= sim.headpatUntil && sim.t >= sim.bellyPetUntil && sim.t >= sim.tailPetUntil && !sim.cuteFistsActive && sim.bugPhase === 'none' && sim.fishPhase === 'none') {
      sim.idleSlouchSec = (sim.idleSlouchSec || 0) + dt;
      sim.slouchFactor = sim.idleSlouchSec <= slouchStartSec
        ? 0
        : smoothStep(clamp((sim.idleSlouchSec - slouchStartSec) / Math.max(1, slouchFullSec - slouchStartSec), 0, 1));
    } else if (sim.idleAction === 'shift_posture') {
      const sp = clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1);
      const startSl = Number(sim.shiftStartSlouch) || 0.65;
      sim.slouchFactor = sp < 0.22
        ? startSl
        : sp < 0.72
          ? lerp(startSl, 0, smoothStep((sp - 0.22) / 0.50))
          : 0;
      if (sp >= 0.72) sim.idleSlouchSec = 0;
    } else {
      sim.idleSlouchSec = 0;
      sim.slouchFactor = Math.max(0, (sim.slouchFactor || 0) - dt * 2.5);
    }
    if (sim.idleAction !== 'none') {
      const actP = clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1);
      if (sim.idleAction === 'play_tail' && actP >= (Number(SHARED_RULES.multiPhaseBeats?.play_tail?.releaseP) || 0.48) && sim.tailReleasedAt < sim.idleActionStart) {
        sim.tailReleasedAt = sim.t;
        sim.tailSpring.vel += 260;
        sim.sitBounceSpring.vel -= 78;
        sim.ahogeSpring.vel -= 95;
        spawnSparkles(ANCHOR_TAIL[0], ANCHOR_TAIL[1] - 20, 7, 52);
      } else if (sim.idleAction === 'peek_master' && actP >= (Number(SHARED_RULES.multiPhaseBeats?.peek_master?.winkStartP) || 0.45) && sim.winkSpawnedForRun !== sim.idleActionStart) {
        sim.winkSpawnedForRun = sim.idleActionStart;
        const wDur = Number(SHARED_RULES.multiPhaseBeats?.peek_master?.winkParticleDurSec) || 1.85;
        const [wx0, wy0] = getOutfitEntry(state.outfit)?.seatedActions?.pose_peek_wink ? [556, 286] : [(EYE_R[0] || 570) + 18, (EYE_R[1] || 355) - 24];
        sim.winkParticles.push({ x: wx0, y: wy0, vx: 98, vy: -32, age: 0, dur: wDur });
        if (sim.winkParticles.length > 4) sim.winkParticles.shift();
        sim.ahogeSpring.vel -= 65;
      } else if (sim.idleAction === 'catch_star' && actP >= (Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54) && sim.starCatchBurstAt < sim.idleActionStart) {
        sim.starCatchBurstAt = sim.t;
        sim.sitBounceSpring.vel -= 95;
        sim.ahogeSpring.vel -= 85;
        spawnSparkles(CATCH_STAR_TARGET[0], CATCH_STAR_TARGET[1], 10, 58);
      } else if (sim.idleAction === 'look_around' && actP >= 0.50 && !sim.lookSwapTrig) {
        sim.lookSwapTrig = true;
        sim.ahogeSpring.vel += 65;
      } else if (sim.idleAction === 'double_blink_daze' && actP >= 0.82 && !sim.dazeSnapTrig) {
        sim.dazeSnapTrig = true;
        sim.blinkStart = sim.t;
        sim.ahogeSpring.vel -= 95;
      }
    }
    for (let i = sim.winkParticles.length - 1; i >= 0; i--) {
      sim.winkParticles[i].age += dt;
      if (sim.winkParticles[i].age >= sim.winkParticles[i].dur) sim.winkParticles.splice(i, 1);
    }
    if (sim.idleAction !== 'none' && (sim.t - sim.idleActionStart) >= sim.idleActionDur) {
      if (sim.idleAction === 'shift_posture') {
        sim.slouchFactor = 0;
        sim.idleSlouchSec = 0;
      }
      sim.idleAction = 'none';
    }
    let wantActionPose = null;
    const dbgForcePose = (isOwnerMachine === true && sim.debugPreview && sim.debugPreview.active) ? sim.debugPreview.forcePoseKey : null;
    const poseBlocked = !isHybridV6Manifest(activeManifest) || !sim.catVisible || sim.roamPhase !== 'none' ||
      state.squeezed || Math.abs(sim.entranceOffsetX) > 1.5 ||
      (!dbgForcePose && (
        sim.t < sim.dizzyUntil || sim.t < sim.chaseUntil ||
        sim.cuteFistsActive || sim.bugPhase !== 'none' || sim.fishPhase !== 'none' ||
        sim.pressedExtended.size > 0 || (sim.t - sim.lastTypingAt) < 0.75 || sim.mouseGrabActive
      ));
    if (!poseBlocked) {
      const oidNow = state.outfit === 'starry-jk' ? 'starry-jk' : 'starry-dress';
      const entryNow = getOutfitEntry(oidNow);
      const pickAvail = (pk) => (pk && (!outfitManifest || entryNow?.seatedActions?.[pk]) ? pk : null);
      if (dbgForcePose) wantActionPose = dbgForcePose;
      else if (sim.goodnightPhase === 'recap') wantActionPose = pickAvail(ACTION_FRAME_FOR_EVENT.goodnight_wave);
      else if (sim.goodnightPhase === 'lantern_wave') wantActionPose = pickAvail(ACTION_FRAME_FOR_EVENT.goodnight_sleep);
      else if (sim.idleAction !== 'none') {
        const curIaP = clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1);
        wantActionPose = pickAvail(getMultiPhaseActionPose(sim.idleAction, curIaP));
      } else if (sim.t < sim.eventPoseUntil && sim.eventPoseKey) wantActionPose = pickAvail(sim.eventPoseKey);
      else if ((sim.slouchFactor || 0) >= slouchPoseThr) wantActionPose = pickAvail('pose_slouch');
      else if (sim.t - sim.lastActivityAt >= 28) wantActionPose = pickAvail(ACTION_FRAME_FOR_EVENT.idle_lounge);
    }
    stepPoseTransition(wantActionPose, dt);
    const expMix = (cur, tgt, rate) => cur + (tgt - cur) * (1 - Math.exp(-dt * rate));
    if (sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done') {
      sim.goodnightElapsed += dt; const el = sim.goodnightElapsed;
      if (el < 1.8) { sim.goodnightPhase = 'recap'; sim.goodnightAlpha = 1; }
      else if (el < 3.3) { if (!sim.goodnightWaveWhispered) { sim.goodnightWaveWhispered = true; setWhisper(pickOwnerCustomLine('nightCompanion') || t('goodnightWaveWhisper'), 3.0, 'cozy'); } sim.goodnightPhase = 'lantern_wave'; }
      else if (el < 4.2) { sim.goodnightPhase = 'fade_out'; sim.goodnightAlpha = 1 - (el - 3.3) / 0.9; }
      else { sim.goodnightPhase = 'done'; sim.goodnightAlpha = 1; sim.asleepInCorner = true; resizeCanvas(); }
    }

    if (!sim.entranceActive || sim.entrancePhase !== 'zoom_in') {
      const cB = Math.min(1, dt * 7.5);
      sim.curScale = lerp(sim.curScale, sim.targetCam.scale, cB); sim.curCx = lerp(sim.curCx, sim.targetCam.centerX, cB); sim.curCy = lerp(sim.curCy, sim.targetCam.centerY, cB);
    }

    // Continuous smooth Live2D state machine + 150-300ms crossfade blending
    const walkingNow = sim.catVisible && sim.roamPhase === 'none' && (Math.abs(sim.entranceOffsetX) > 1.5 || sim.entranceAlpha < 0.99);
    if (walkingNow) {
      sim.hipSway = Math.sin(sim.walkStridePhase) * 4.2;
      sim.armSwing = Math.sin(sim.walkStridePhase) * 16;
    } else {
      sim.hipSway = lerp(sim.hipSway, 0, Math.min(1, dt * 12));
      sim.armSwing = lerp(sim.armSwing, 0, Math.min(1, dt * 12));
    }
    const dbgForceRig = (isOwnerMachine === true && sim.debugPreview && sim.debugPreview.active) ? sim.debugPreview.forceRigPose : null;
    const cuteFistTarget = (dbgForceRig === 'pose_cute_fists') || (!walkingNow && sim.t < sim.cuteFistsUntil && sim.t >= sim.dizzyUntil) ? 1 : 0;
    const leftTarget = (dbgForceRig === 'pose_right_tap') || (!walkingNow && cuteFistTarget < 0.5 && (sim.leftDown || sim.t < sim.leftTapHoldUntil)) ? 1 : 0;
    const rightTarget = (dbgForceRig === 'pose_left_tap') || (!walkingNow && cuteFistTarget < 0.5 && (sim.rightDown || sim.t < sim.rightTapHoldUntil || sim.bugPhase === 'slap')) ? 1 : 0;
    const dizzyNow = sim.t < sim.dizzyUntil;
    const menuOpenNow = menuEl.classList.contains('is-open');
    const proxReachOn = !dizzyNow && sim.t < sim.proximityChaseUntil && sim.t - sim.lastTypingAt >= 1.4 && state.mouseTracking !== false && !menuOpenNow && !statsOpen;
    const reachTarget = (!walkingNow && cuteFistTarget < 0.5 && !dizzyNow && (sim.t < sim.chaseUntil || proxReachOn)) ? 1 : 0;
    const iaP = sim.idleAction !== 'none' ? clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) : 0;
    const iaEnv = sim.idleAction !== 'none' ? Math.sin(iaP * Math.PI) : 0;
    const catchStarCaught = sim.idleAction === 'catch_star' && iaP >= (Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54);
    const happyAction = (['play_tail', 'music_bob', 'sip_milk_tea', 'groom_paw'].includes(sim.idleAction) && iaEnv > 0.15) || catchStarCaught;
    const happyTarget = (reachTarget < 0.5 && !dizzyNow && (cuteFistTarget > 0.5 || happyAction || sim.t < sim.headpatUntil || sim.t < sim.bellyPetUntil || sim.t < sim.happyUntil || sim.expressionOverride === 'happy' || sim.bugPhase === 'victory' || sim.goodnightPhase === 'recap' || sim.goodnightPhase === 'lantern_wave' || sim.fishPhase === 'munch' || sim.fishPhase === 'bloom')) ? 1 : 0;
    const sceneNow = (isOwnerMachine === true && sim.debugPreview?.active && sim.debugPreview.forceScene)
      ? sim.debugPreview.forceScene
      : (state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene);
    const cozyTarget = (sim.expressionOverride === 'cozy' || sceneNow === 'night' || sceneNow === 'comfort' || ['desk_doze', 'warm_paws', 'double_blink_daze', 'sip_milk_tea'].includes(sim.idleAction)) ? 1 : 0;
    const blushTarget = clamp((sim.t < sim.headpatUntil || sim.t < sim.bellyPetUntil || cuteFistTarget > 0.5 || sim.fishPhase === 'munch' || sim.idleAction === 'stretch_yawn' || sim.idleAction === 'warm_paws' ? 0.88 : 0.30) + happyTarget * 0.18, 0, 1);
    const typingTarget = (sim.t - sim.lastTypingAt < 1.35 && reachTarget < 0.5 && cuteFistTarget < 0.5 && !dizzyNow) ? 1 : 0;
    const squintAction = (sim.idleAction === 'peek_master' || sim.idleAction === 'chin_rest' || sim.idleAction === 'groom_paw') ? 0.65 * iaEnv : 0;
    const squintTarget = Math.max(squintAction, sim.typingFocusMix * 0.18);
    const browTarget = (sim.idleAction === 'ear_radar' || sim.idleAction === 'look_around' || sim.idleAction === 'count_stars') ? 0.45 * iaEnv : happyTarget > 0.5 ? 0.25 : cozyTarget > 0.5 ? -0.18 : 0;

    // Asymmetric Blink (55ms close, 32ms hold, 115ms open) + ~18% double-blink (slower/gentler while actively typing)
    if (sim.t >= sim.nextBlinkAt) {
      sim.blinkStart = sim.t;
      if (typingTarget < 0.5 && Math.random() < 0.18 && sim.doubleBlinkAt < sim.t) {
        sim.doubleBlinkAt = sim.t + 0.34;
      }
      const blinkBase = typingTarget > 0.5 ? 4.4 : sim.cozyMix > 0.4 ? 3.2 : 2.6;
      sim.nextBlinkAt = sim.t + blinkBase + Math.random() * 2.5;
    } else if (sim.doubleBlinkAt > 0 && sim.t >= sim.doubleBlinkAt) {
      sim.blinkStart = sim.t;
      sim.doubleBlinkAt = -1;
    }
    const blinkEl = sim.t - sim.blinkStart;
    const bClose = 0.055;
    const bHold = sim.cozyMix > 0.4 ? 0.062 : 0.032;
    const bOpen = sim.cozyMix > 0.4 ? 0.165 : 0.115;
    const bTotal = bClose + bHold + bOpen;
    let blinkTarget = 0;
    if (blinkEl >= 0 && blinkEl < bTotal) {
      if (blinkEl < bClose) blinkTarget = smoothStep(blinkEl / bClose);
      else if (blinkEl < bClose + bHold) blinkTarget = 1;
      else blinkTarget = 1 - smoothStep((blinkEl - bClose - bHold) / bOpen);
    }
    if (sim.idleAction === 'peek_master' && iaP >= 0.45 && iaP <= 0.85) blinkTarget = 0;
    if (sim.idleAction === 'catch_star' && iaP < (Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54)) blinkTarget = 0;
    if (sim.expressionOverride === 'blink') blinkTarget = 1;
    if (sim.idleAction === 'stretch_yawn' && iaP > 0.16 && iaP < 0.84) blinkTarget = Math.max(blinkTarget, 0.94);
    if (sim.idleAction === 'desk_doze' && iaP < 0.84) blinkTarget = Math.max(blinkTarget, 0.95);
    if (sim.poseTrans?.blinkReq || sim.outfitTrans?.blinkReq) blinkTarget = 1;
    // Blink-masked base expression swap (50ms close -> binary swap base expr at closed eye -> 90ms open)
    if (isHybridV6Manifest(activeManifest)) {
      const wantBaseExpr = (activeLayers.expr_happy_purr && happyTarget > 0.5)
        ? 'expr_happy_purr'
        : (activeLayers.expr_sleepy && (sim.idleAction === 'desk_doze' || sceneNow === 'night' || cozyTarget > 0.5))
          ? 'expr_sleepy'
          : (activeLayers.expr_comfort && (sceneNow === 'comfort' || sim.idleAction === 'sip_milk_tea' || sim.idleAction === 'warm_paws'))
            ? 'expr_comfort'
            : (activeLayers.expr_curious && (sim.idleAction === 'ear_radar' || sim.idleAction === 'look_around' || sim.idleAction === 'count_stars' || reachTarget > 0.5))
              ? 'expr_curious'
              : (activeLayers.expr_focus && (typingTarget > 0.5 || sceneNow === 'academic'))
                ? 'expr_focus'
                : null;
      const exprCfg = getTransClass('expression_blink', { closeMs: 50, openMs: 90 });
      const et = sim.exprTrans;
      if (et.phase === 'idle' && wantBaseExpr !== sim.currentV6BaseExpr) {
        if (prefersReducedMotion) {
          sim.currentV6BaseExpr = wantBaseExpr;
        } else {
          et.phase = 'closing';
          et.target = wantBaseExpr;
          et.elapsed = 0;
          et.closeSec = (Number(exprCfg.closeMs) || 50) / 1000;
          et.openSec = (Number(exprCfg.openMs) || 90) / 1000;
          et.swapped = false;
        }
      }
      if (et.phase === 'closing') {
        et.elapsed += dt;
        const cu = clamp(et.elapsed / Math.max(0.015, et.closeSec), 0, 1);
        blinkTarget = Math.max(blinkTarget, smoothStep(cu));
        if (cu >= 1) {
          sim.currentV6BaseExpr = et.target;
          et.swapped = true;
          et.phase = 'opening';
          et.elapsed = 0;
        }
      } else if (et.phase === 'opening') {
        et.elapsed += dt;
        const ou = clamp(et.elapsed / Math.max(0.02, et.openSec), 0, 1);
        blinkTarget = Math.max(blinkTarget, 1 - smoothStep(ou));
        if (ou >= 1) {
          et.phase = 'idle';
          et.target = null;
        }
      }
    }
    const perchCheck = false;
    const typingPostureTarget = (!walkingNow && !perchCheck && cuteFistTarget < 0.5 && reachTarget < 0.5 && !dizzyNow && sim.idleAction === 'none' && sim.t - sim.lastTypingAt < 3.0) ? 1 : 0;
    const wfTarget = sim.workflowState !== 'idle' ? 1 : 0;

    sim.leftArmMix = expMix(sim.leftArmMix, leftTarget, leftTarget > sim.leftArmMix ? 24 : 14);
    sim.rightArmMix = expMix(sim.rightArmMix, rightTarget, rightTarget > sim.rightArmMix ? 24 : 14);
    sim.typingPostureMix = expMix(sim.typingPostureMix, typingPostureTarget, typingPostureTarget > sim.typingPostureMix ? 10.5 : 3.6);
    sim.reachArmMix = expMix(sim.reachArmMix, reachTarget, reachTarget > sim.reachArmMix ? 15 : 11);
    if (sim.reachArmMix > 0.01) {
      sim.reachGrabPhase += dt * 3.2;
      const gPhase = sim.qaGrabPhase != null ? sim.qaGrabPhase : (sim.reachGrabPhase % 1);
      sim.reachGrabCurl = 0.5 - 0.5 * Math.cos(gPhase * Math.PI * 2);
    } else {
      sim.reachGrabCurl = expMix(sim.reachGrabCurl, 0, 12);
    }
    for (const k of DESK_KEYS) {
      const active = sim.pressedExtended.has(k.code);
      const prev = sim.keyPressAnim.get(k.code) || 0;
      if (!active && prev < 0.005) {
        if (sim.keyPressAnim.has(k.code)) sim.keyPressAnim.delete(k.code);
        continue;
      }
      const nextVal = active ? expMix(prev, 1, 36) : expMix(prev, 0, 18);
      if (nextVal < 0.005) sim.keyPressAnim.delete(k.code);
      else sim.keyPressAnim.set(k.code, nextVal);
    }
    stepTenFingers(dt, false);
    // 4-beat binary swap for torso_body <-> pose_cute_fists (90ms tuck -> peak swap -> 190ms overshoot)
    const wantCuteFists = cuteFistTarget > 0.5;
    const cft = sim.cuteFistsTrans;
    if (wantCuteFists !== sim.cuteFistsActive && cft.phase === 'idle') {
      const r2r = getTransClass('rig_to_rig', { anticipationMs: 90, overshootMs: 190 });
      cft.phase = 'anticipation';
      cft.target = wantCuteFists;
      cft.elapsed = 0;
      cft.antSec = prefersReducedMotion ? 0.01 : (Number(r2r.anticipationMs) || 90) / 1000;
      cft.overSec = prefersReducedMotion ? 0.01 : (Number(r2r.overshootMs) || 190) / 1000;
      cft.swapped = false;
    }
    if (cft.phase === 'anticipation') {
      cft.elapsed += dt;
      const u = clamp(cft.elapsed / Math.max(0.01, cft.antSec), 0, 1);
      if (sim.poseTrans.phase === 'idle') {
        sim.poseTrans.sqX = lerp(1, 1.05, smoothStep(u));
        sim.poseTrans.sqY = lerp(1, 0.93, smoothStep(u));
      }
      if (u >= 1) {
        sim.cuteFistsActive = Boolean(cft.target);
        sim.cuteFistMix = sim.cuteFistsActive ? 1 : 0;
        cft.swapped = true;
        cft.phase = 'overshoot';
        cft.elapsed = 0;
        sim.sitBounceSpring.vel -= sim.cuteFistsActive ? 95 : 65;
        sim.ahogeSpring.vel -= sim.cuteFistsActive ? 105 : 70;
        if (sim.cuteFistsActive) {
          spawnSparkles(NECK_ANCHOR[0] - 85, NECK_ANCHOR[1] - 30, 4, 38, 'heart');
          spawnSparkles(NECK_ANCHOR[0] + 85, NECK_ANCHOR[1] - 30, 4, 38, 'heart');
        }
      }
    } else if (cft.phase === 'overshoot') {
      cft.elapsed += dt;
      const u = clamp(cft.elapsed / Math.max(0.01, cft.overSec), 0, 1);
      if (sim.poseTrans.phase === 'idle') {
        const decay = 1 - easeOutCubic(u);
        sim.poseTrans.sqX = lerp(1, 0.96, decay);
        sim.poseTrans.sqY = lerp(1, 1.05, decay);
      }
      if (u >= 1) {
        cft.phase = 'idle';
        if (sim.poseTrans.phase === 'idle') { sim.poseTrans.sqX = 1; sim.poseTrans.sqY = 1; }
      }
    } else {
      sim.cuteFistMix = sim.cuteFistsActive ? 1 : 0;
    }
    sim.happyMix = expMix(sim.happyMix, happyTarget, 9.5);
    sim.cozyMix = expMix(sim.cozyMix, cozyTarget, 6.5);
    sim.blushMix = expMix(sim.blushMix, blushTarget, 7.5);
    sim.squintMix = expMix(sim.squintMix, squintTarget, 9.0);
    sim.browY = expMix(sim.browY, browTarget, 8.5);
    sim.blinkSmoothMix = expMix(sim.blinkSmoothMix, blinkTarget, 24);
    const winkOffsetR = (sim.idleAction === 'peek_master' && iaP >= 0.45 && iaP <= 0.85) ? 0.95 : 0;
    if (sim.idleAction === 'peek_master' && iaP >= 0.45 && iaP <= 0.85) sim.blinkSmoothMix = 0;
    sim.eyeOpenL = clamp(1 - sim.blinkSmoothMix - sim.squintMix * 0.25, 0, 1);
    sim.eyeOpenR = clamp(1 - Math.max(sim.blinkSmoothMix, winkOffsetR) - sim.squintMix * 0.25, 0, 1);
    sim.typingFocusMix = expMix(sim.typingFocusMix, typingTarget, typingTarget > 0.5 ? 9.5 : 4.5);
    sim.typingGazeSmoothX = expMix(sim.typingGazeSmoothX, typingTarget > 0.5 ? (sim.lastTypedSide === 'right' ? 0.08 : -0.08) : 0, 2.2);
    sim.workflowHaloMix = expMix(sim.workflowHaloMix, wfTarget, 4.5);
    const prevMouseSx = sim.mouseSmoothX;
    sim.mouseSmoothX = expMix(sim.mouseSmoothX, sim.mouseNormX, 11);
    sim.mouseSmoothY = expMix(sim.mouseSmoothY, sim.mouseNormY, 11);
    const mouseVelX = (sim.mouseSmoothX - prevMouseSx) / Math.max(0.008, dt);
    const rightTypingFree = !sim.rightDown && (sim.t - sim.rightTypingBusyAt >= 0.35);
    const mouseGrabTarget = (
      dbgForceRig === 'pose_left_tap' ||
      (state.mouseTracking !== false && !walkingNow && !perchCheck && cuteFistTarget < 0.5 && !dizzyNow &&
        rightTypingFree && (sim.t - sim.lastMouseWaveT < 2.2) && sim.idleAction === 'none')
    ) ? 1 : 0;
    // Lean/reach anticipation -> midpoint binary swap for idle_hand_R + desk mouse <-> pose_left_tap
    const wantMouseGrab = mouseGrabTarget > 0.5;
    const mgt = sim.mouseGrabTrans;
    if (wantMouseGrab !== sim.mouseGrabActive && mgt.phase === 'idle') {
      mgt.phase = 'anticipation';
      mgt.target = wantMouseGrab;
      mgt.elapsed = 0;
      mgt.antSec = prefersReducedMotion ? 0.01 : 0.07;
      mgt.overSec = prefersReducedMotion ? 0.01 : 0.12;
      mgt.swapped = false;
    }
    if (mgt.phase === 'anticipation') {
      mgt.elapsed += dt;
      if (mgt.elapsed >= mgt.antSec) {
        sim.mouseGrabActive = Boolean(mgt.target);
        sim.mouseGrabMix = sim.mouseGrabActive ? 1 : 0;
        mgt.swapped = true;
        mgt.phase = 'overshoot';
        mgt.elapsed = 0;
      }
    } else if (mgt.phase === 'overshoot') {
      mgt.elapsed += dt;
      if (mgt.elapsed >= mgt.overSec) mgt.phase = 'idle';
    } else {
      sim.mouseGrabMix = sim.mouseGrabActive ? 1 : 0;
    }
    const idleWaveActive = (
      state.mouseTracking !== false && !walkingNow && !perchCheck && !dizzyNow &&
      rightTypingFree && !prefersReducedMotion && sim.idleAction === 'none' &&
      (sim.t - sim.lastMouseWaveT >= 2.2) && (sim.t - sim.lastTypingAt >= 1.8) &&
      Math.abs(sim.mouseNormX) < 0.04
    );
    const effMouseX = idleWaveActive ? Math.sin(sim.t * 1.15) * 0.65 : sim.mouseSmoothX;
    const effMouseY = idleWaveActive ? Math.sin(sim.t * 0.85 + 0.6) * 0.40 : sim.mouseSmoothY;
    const effTiltSrc = idleWaveActive ? Math.cos(sim.t * 1.15) * 0.08 : clamp(mouseVelX * 0.022, -0.14, 0.14);
    sim.mouseWaveDx = expMix(sim.mouseWaveDx || 0, clamp(effMouseX * 30, -28, 30), 14);
    sim.mouseWaveDy = expMix(sim.mouseWaveDy || 0, clamp(effMouseY * 14, -12, 14), 14);
    sim.mouseWaveTilt = expMix(sim.mouseWaveTilt || 0, clamp(effTiltSrc, -0.14, 0.14), 12);
    sim.mouseClickPulse = Math.max(0, (sim.mouseClickPulse || 0) - dt * 6.5);
    sim.mouseLeftFlash = Math.max(0, sim.mouseLeftFlash - dt * 5.2);
    sim.mouseRightFlash = Math.max(0, sim.mouseRightFlash - dt * 5.2);
    if (!dragging) {
      const dragDecay = Math.exp(-dt * 10);
      sim.dragVx *= dragDecay;
      sim.dragVy *= dragDecay;
    }

    const typingGazeX = sim.typingGazeSmoothX;
    const typingGazeY = 0.72;
    let aimLookX = lerp(sim.targetLookX + fbm1D(sim.t * 0.3, 4.2, 2) * 0.14, typingGazeX, sim.typingFocusMix);
    let aimLookY = lerp(sim.targetLookY + fbm1D(sim.t * 0.27, 9.5, 2) * 0.1, typingGazeY, sim.typingFocusMix);
    if (sim.reachArmMix > 0.02) {
      aimLookX = lerp(aimLookX, clamp((sim.cursorTargetBx - 512) / 340, -1, 1), sim.reachArmMix);
      aimLookY = lerp(aimLookY, clamp((sim.cursorTargetBy - 310) / 260, -1, 1), sim.reachArmMix);
    }
    if (sim.idleAction === 'ear_radar') {
      const scanEnv = Math.sin(iaP * Math.PI);
      aimLookX = lerp(aimLookX, Math.sin((sim.t - sim.idleActionStart) * 4.5) * 0.78, scanEnv);
      aimLookY = lerp(aimLookY, -0.25, scanEnv);
    } else if (sim.idleAction === 'look_around') {
      const yaw = iaP < 0.18 ? lerp(0, -1, easeInOutCubic(iaP / 0.18))
        : iaP < 0.40 ? -1
          : iaP < 0.60 ? lerp(-1, 1, easeInOutCubic((iaP - 0.40) / 0.20))
            : iaP < 0.82 ? 1
              : lerp(1, 0, easeInOutCubic((iaP - 0.82) / 0.18));
      aimLookX = yaw * 0.96;
      aimLookY = -0.10 * iaEnv;
    } else if (sim.idleAction === 'count_stars') {
      aimLookX = lerp(0.15, 0.62, iaP) * iaEnv;
      aimLookY = -0.82 * iaEnv;
    } else if (sim.idleAction === 'play_tail') {
      const relP = Number(SHARED_RULES.multiPhaseBeats?.play_tail?.releaseP) || 0.48;
      aimLookX = (iaP < relP ? 0.84 : 0.96) * iaEnv;
      aimLookY = (iaP < relP ? 0.34 : 0.12) * iaEnv;
    } else if (sim.idleAction === 'catch_star') {
      const [sx0, sy0] = getCatchStarStagePos(iaP);
      aimLookX = lerp(aimLookX, clamp((sx0 - 512) / 260, -1, 1), Math.max(0.55, iaEnv));
      aimLookY = lerp(aimLookY, clamp((sy0 - 330) / 220, -1, 1), Math.max(0.55, iaEnv));
    } else if (sim.idleAction === 'wipe_keyboard') {
      aimLookX = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 0.52 * iaEnv;
      aimLookY = 0.70 * iaEnv;
    } else if (sim.idleAction === 'chin_rest') {
      aimLookX = lerp(aimLookX, -0.18, iaEnv);
      aimLookY = lerp(aimLookY, 0.14, iaEnv);
    } else if (sim.idleAction === 'peek_master') {
      aimLookX = lerp(aimLookX, -0.06, iaEnv);
      aimLookY = lerp(aimLookY, 0.02, iaEnv);
    }

    const lB = Math.min(1, dt * (sim.t < sim.chaseUntil ? 16 : 10.5));
    sim.prevLookX = sim.lookX; sim.prevLookY = sim.lookY;
    sim.lookX = lerp(sim.lookX, aimLookX, lB); sim.lookY = lerp(sim.lookY, aimLookY, lB);
    const nextHeadVx = clamp((sim.lookX - sim.prevLookX) / dt, -14, 14);
    const nextHeadVy = clamp((sim.lookY - sim.prevLookY) / dt, -14, 14);
    sim.headAx = clamp((nextHeadVx - sim.headVx) / dt, -90, 90);
    sim.headAy = clamp((nextHeadVy - sim.headVy) / dt, -90, 90);
    sim.headVx = nextHeadVx; sim.headVy = nextHeadVy;

    sim.leftTapPulse = Math.max(0, sim.leftTapPulse - dt * 5.0); sim.rightTapPulse = Math.max(0, sim.rightTapPulse - dt * 5.0);
    const effTapL = (sim.leftDown || sim.t < sim.leftTapHoldUntil) ? 1 : 0;
    const effTapR = (sim.rightDown || sim.t < sim.rightTapHoldUntil) ? 1 : 0;
    sim.leftTapSmooth = expMix(sim.leftTapSmooth || 0, effTapL, effTapL > (sim.leftTapSmooth || 0) ? 35 : 13);
    sim.rightTapSmooth = expMix(sim.rightTapSmooth || 0, effTapR, effTapR > (sim.rightTapSmooth || 0) ? 35 : 13);
    sim.evolutionFlash = Math.max(0, sim.evolutionFlash - dt * 1.15);

    const breeze = fbm1D(sim.t * 0.85, 2.1, 3) * 3.4;
    stepSpring(sim.hairBackSpring, -sim.lookX * 6 - sim.headAx * 0.14 - sim.dragVx * 0.012 + breeze, 95, 8.8, dt);
    stepSpring(sim.hairFrontSpring, -sim.headAx * 0.09 - sim.dragVx * 0.008 + breeze * 0.5, 130, 8.5, dt);
    stepSpring(sim.lockLSpring, -sim.lookX * 4.5 - sim.headAx * 0.08 - sim.dragVx * 0.01 + breeze * 0.7, 130, 9.5, dt);
    stepSpring(sim.lockRSpring, -sim.lookX * 4.5 - sim.headAx * 0.08 - sim.dragVx * 0.01 + breeze * 0.7, 130, 9.5, dt);
    stepSpring(sim.ahogeSpring, -sim.lookX * 5 - sim.headAx * 0.16 - sim.dragVx * 0.014, 165, 8.5, dt);
    stepSpring(sim.sitBounceSpring, 0, 115, 8.2, dt);
    stepSpring(sim.bellySpring, 0, 145, 7.8, dt); stepSpring(sim.tailSpring, 0, 120, 7.5, dt);
    stepSpring(sim.squashSpring, 0, 195, 10.5, dt);

    // 5-node coupled spring tail chain
    const playTailReleased = sim.idleAction === 'play_tail' && iaP >= (Number(SHARED_RULES.multiPhaseBeats?.play_tail?.releaseP) || 0.48);
    const tailFreq = playTailReleased ? 10.5 : sim.idleAction === 'play_tail' ? 2.2 : (sim.happyMix > 0.45 || sim.t < sim.tailPetUntil) ? 6.4 : 2.1;
    const tailAmp = playTailReleased ? 30 : sim.idleAction === 'play_tail' ? 7 : sim.t < sim.tailPetUntil ? 18 : sim.happyMix > 0.45 ? 14 : 7.5;
    for (let ni = 0; ni < 5; ni++) {
      const node = sim.tailChain[ni];
      const u = ni / 4;
      const prevNode = ni > 0 ? sim.tailChain[ni - 1] : { dx: 0, dy: 0, ang: 0 };
      const waveX = Math.sin(sim.t * tailFreq - u * 1.55) * tailAmp * Math.pow(u, 1.2) + fbm1D(sim.t * 0.65, 15 + ni * 3.1, 2) * 3.5 * u;
      const waveY = Math.cos(sim.t * tailFreq * 0.9 - u * 1.1) * tailAmp * 0.4 * u;
      const tgtX = lerp(waveX, prevNode.dx * 1.18 + waveX * 0.65, 0.35) + sim.tailSpring.pos * 0.32 * u - sim.dragVx * 0.01 * u;
      const tgtY = lerp(waveY, prevNode.dy * 1.12 + waveY * 0.65, 0.35) - sim.dragVy * 0.008 * u;
      const tgtAng = (tgtX * 0.011) * u;
      const kSp = 110 - ni * 10, damp = 7.4 - ni * 0.35;
      node.vx += ((tgtX - node.dx) * kSp - node.vx * damp) * dt;
      node.vy += ((tgtY - node.dy) * kSp - node.vy * damp) * dt;
      node.vAng += ((tgtAng - node.ang) * kSp - node.vAng * damp) * dt;
      node.dx += node.vx * dt; node.dy += node.vy * dt; node.ang += node.vAng * dt;
    }

    // 3-joint articulated arm FK/IK targets
    const perchOn = false;
    const kinL = ARM_KINEMATICS.L || { idleTarget: [298, 796], keyboardHome: [380, 818] };
    const kinR = ARM_KINEMATICS.R || { idleTarget: [726, 796], keyboardHome: [644, 818] };
    let aimLx = perchOn ? 350 : kinL.idleTarget[0], aimLy = perchOn ? 708 : kinL.idleTarget[1];
    let aimRx = perchOn ? 674 : kinR.idleTarget[0], aimRy = perchOn ? 708 : kinR.idleTarget[1];
    let wristL = 0, wristR = 0;

    const lPtsNow = [], rPtsNow = [];
    for (const c of sim.pressedExtended) {
      const km = DESK_KEY_BY_CODE.get(c);
      if (!km) continue;
      if (km.side === 'right' || (km.side === 'space' && sim.spaceActiveSide === 'right')) {
        rPtsNow.push(getKeycapStagePos(km.code, 'right'));
      } else {
        lPtsNow.push(getKeycapStagePos(km.code, 'left'));
      }
    }
    const isV6Arm = isHybridV6Manifest(activeManifest);
    const bsArm = Math.max(0.5, Number(sim.milestone?.torsoScale || sim.milestone?.bodyScale || 1) * Number(sim.milestone?.overallScale || 1));
    if (!perchOn) {
      let restRx = kinR.idleTarget[0], restRy = kinR.idleTarget[1];
      if (!isV6Arm && state.mouseTracking !== false && sim.reachArmMix < 0.1) {
        const [mx0, my0] = activeGeom.deskMouse || [878, 804];
        restRx = clamp(mx0 - 70 + sim.mouseSmoothX * 22, 650, 790);
        restRy = clamp(my0 - 28 + sim.mouseSmoothY * 14, 760, 850);
      } else if (isV6Arm && state.mouseTracking !== false && sim.reachArmMix < 0.1) {
        // Sync subtle idle wrist lean with mouse sweep while pose_left_tap handles full white-mouse waving
        restRx = kinR.idleTarget[0] + clamp(sim.mouseSmoothX * 14, -14, 18);
        restRy = kinR.idleTarget[1] + clamp(sim.mouseSmoothY * 8, -8, 9);
      }
      if (sim.typingPostureMix > 0.01) {
        let lGoalX, lGoalY, rGoalX, rGoalY;
        if (isV6Arm) {
          const lEffPts = lPtsNow.length ? lPtsNow : ((sim.lastTypedKeyBySide.left && (sim.t < sim.leftTapHoldUntil || sim.t - sim.leftTypingBusyAt < 0.55)) ? [getKeycapStagePos(sim.lastTypedKeyBySide.left, 'left')] : []);
          const rEffPts = rPtsNow.length ? rPtsNow : ((sim.lastTypedKeyBySide.right && (sim.t < sim.rightTapHoldUntil || sim.t - sim.rightTypingBusyAt < 0.55)) ? [getKeycapStagePos(sim.lastTypedKeyBySide.right, 'right')] : []);
          [lGoalX, lGoalY] = computeV6TypingTarget('L', lEffPts, kinL, bsArm);
          [rGoalX, rGoalY] = computeV6TypingTarget('R', rEffPts, kinR, bsArm);
        } else {
          const lSumX = lPtsNow.reduce((s, p) => s + p[0], 0), lSumY = lPtsNow.reduce((s, p) => s + p[1], 0);
          const rSumX = rPtsNow.reduce((s, p) => s + p[0], 0), rSumY = rPtsNow.reduce((s, p) => s + p[1], 0);
          lGoalX = lPtsNow.length ? clamp(lSumX / lPtsNow.length - 4, 336, 466) : 398;
          lGoalY = lPtsNow.length ? clamp(lSumY / lPtsNow.length + 12, 816, 856) : 828;
          rGoalX = rPtsNow.length ? clamp(rSumX / rPtsNow.length + 4, 558, 688) : 626;
          rGoalY = rPtsNow.length ? clamp(rSumY / rPtsNow.length + 12, 816, 856) : 828;
        }
        aimLx = lerp(aimLx, lGoalX, sim.typingPostureMix);
        aimLy = lerp(aimLy, isV6Arm ? (lGoalY - 3.5 + (sim.leftTapSmooth || 0) * 6.5) : (lGoalY + sim.leftTapPulse * 4), sim.typingPostureMix);
        aimRx = lerp(restRx, rGoalX, sim.typingPostureMix);
        aimRy = lerp(restRy, isV6Arm ? (rGoalY - 3.5 + (sim.rightTapSmooth || 0) * 6.5) : (rGoalY + sim.rightTapPulse * 4), sim.typingPostureMix);
      } else if (isV6Arm) {
        aimLx = kinL.idleTarget[0] + clamp(sim.mouseSmoothX * 2, -3, 3);
        aimLy = kinL.idleTarget[1] + clamp(sim.mouseSmoothY * 2, -3, 3);
        aimRx = restRx;
        aimRy = restRy;
      } else {
        aimRx = restRx;
        aimRy = restRy;
      }
    } else {
      if (sim.leftArmMix > 0.05) { aimLx = 392; aimLy = 695 + sim.leftTapPulse * 10; }
      if (sim.rightArmMix > 0.05) { aimRx = 632; aimRy = 695 + sim.rightTapPulse * 10; }
    }
    if (sim.idleAction !== 'none' && iaEnv > 0.02) {
      if (sim.idleAction === 'wipe_keyboard' && !perchOn) {
        if (isV6Arm) {
          const swp = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 26;
          aimLx = lerp(aimLx, kinL.idleTarget[0] + 18 + swp, iaEnv); aimLy = lerp(aimLy, kinL.idleTarget[1], iaEnv);
          aimRx = lerp(aimRx, kinR.idleTarget[0] - 18 - swp, iaEnv); aimRy = lerp(aimRy, kinR.idleTarget[1], iaEnv);
        } else {
          const swp = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 78;
          aimLx = lerp(aimLx, 385 + swp, iaEnv); aimLy = lerp(aimLy, 816, iaEnv);
          aimRx = lerp(aimRx, 639 - swp, iaEnv); aimRy = lerp(aimRy, 816, iaEnv);
        }
      } else if (sim.idleAction === 'music_bob') {
        const bopL = Math.max(0, Math.sin((sim.t - sim.idleActionStart) * 7.2)) * (isV6Arm ? 11 : 20) * iaEnv;
        const bopR = Math.max(0, -Math.sin((sim.t - sim.idleActionStart) * 7.2)) * (isV6Arm ? 11 : 20) * iaEnv;
        const baseY = perchOn ? 700 : (isV6Arm ? kinL.idleTarget[1] : 802);
        const baseRy = perchOn ? 700 : (isV6Arm ? kinR.idleTarget[1] : 802);
        aimLx = lerp(aimLx, perchOn ? 356 : (isV6Arm ? kinL.idleTarget[0] : 362), iaEnv); aimLy = lerp(aimLy, baseY - bopL, iaEnv);
        aimRx = lerp(aimRx, perchOn ? 668 : (isV6Arm ? kinR.idleTarget[0] : 662), iaEnv); aimRy = lerp(aimRy, baseRy - bopR, iaEnv);
      }
    }
    const lArmRate = (isV6Arm ? ((sim.leftDown || sim.t < sim.leftTapHoldUntil) ? 18.0 : 6.2) : 18);
    const rArmRate = (isV6Arm ? ((sim.rightDown || sim.t < sim.rightTapHoldUntil) ? 18.0 : 6.2) : 18);
    sim.arms.left.targetX = expMix(sim.arms.left.targetX, aimLx, lArmRate);
    sim.arms.left.targetY = expMix(sim.arms.left.targetY, aimLy, lArmRate);
    sim.arms.left.wristDeg = expMix(sim.arms.left.wristDeg, wristL, 14);
    sim.arms.left.tapMix = sim.leftArmMix; sim.arms.left.tapPulse = sim.leftTapPulse;
    sim.arms.right.targetX = expMix(sim.arms.right.targetX, aimRx, rArmRate);
    sim.arms.right.targetY = expMix(sim.arms.right.targetY, aimRy, rArmRate);
    sim.arms.right.wristDeg = expMix(sim.arms.right.wristDeg, wristR, 14);
    sim.arms.right.tapMix = sim.rightArmMix; sim.arms.right.tapPulse = sim.rightTapPulse;

    // Bubble Text Lip-Sync cadence (with explicit action overrides when sipping/yawning/blowing)
    if (sim.idleAction === 'stretch_yawn' && iaP > 0.20 && iaP < 0.80) {
      sim.mouthViseme = 'o';
      sim.mouthOpenY = expMix(sim.mouthOpenY, 0.84 * iaEnv, 14);
      sim.mouthForm = expMix(sim.mouthForm, -0.35, 12);
    } else if (sim.speechText && sim.speechDur > 0 && sim.t >= sim.speechStartT && sim.t < sim.speechStartT + sim.speechDur) {
      const spEl = sim.t - sim.speechStartT;
      const charIdx = Math.min(sim.speechText.length - 1, Math.floor((spEl / sim.speechDur) * sim.speechText.length));
      const ch = sim.speechText[charIdx] || '';
      if (/[\s，。！？、,.!?…~·]/.test(ch)) {
        sim.mouthViseme = 'closed';
        sim.mouthOpenY = expMix(sim.mouthOpenY, 0.04, 24);
        sim.mouthForm = expMix(sim.mouthForm, 0.25, 14);
      } else {
        const lowerCh = ch.toLowerCase();
        let v = 'a';
        if (lowerCh === 'i' || lowerCh === 'e' || lowerCh === 'y') v = 'i';
        else if (lowerCh === 'u' || lowerCh === 'w') v = 'u';
        else if (lowerCh === 'o') v = 'o';
        else if (ch.charCodeAt(0) > 127) {
          v = ['a', 'i', 'o', 'u', 'a'][ch.charCodeAt(0) % 5];
        }
        const syllPulse = 0.45 + 0.55 * Math.abs(Math.sin(spEl * 16.5));
        sim.mouthViseme = v;
        sim.mouthOpenY = expMix(sim.mouthOpenY, syllPulse * (v === 'i' ? 0.55 : v === 'u' ? 0.48 : 0.85), 26);
        sim.mouthForm = expMix(sim.mouthForm, v === 'i' ? 0.6 : v === 'u' ? -0.4 : 0.2, 18);
      }
    } else if (sim.idleAction === 'sip_milk_tea' && iaEnv > 0.15) {
      const sip = 0.30 + 0.35 * Math.sin(sim.t * 6.5);
      sim.mouthViseme = sip > 0.42 ? 'u' : 'o';
      sim.mouthOpenY = expMix(sim.mouthOpenY, sip * iaEnv, 18);
      sim.mouthForm = expMix(sim.mouthForm, -0.35, 14);
    } else if (sim.idleAction === 'groom_paw' && iaEnv > 0.15) {
      const lick = 0.5 + 0.5 * Math.sin(sim.t * 8.2);
      sim.mouthViseme = lick > 0.55 ? 'a' : 'u';
      sim.mouthOpenY = expMix(sim.mouthOpenY, 0.42 * lick * iaEnv, 18);
      sim.mouthForm = expMix(sim.mouthForm, 0.35, 14);
    } else if (sim.idleAction === 'warm_paws' && iaEnv > 0.15) {
      sim.mouthViseme = 'u';
      sim.mouthOpenY = expMix(sim.mouthOpenY, 0.46 * iaEnv, 16);
      sim.mouthForm = expMix(sim.mouthForm, -0.45, 14);
    } else if (sim.fishPhase === 'munch') {
      const chew = Math.abs(Math.sin((sim.fishElapsed - 2.2) * 11.5));
      sim.mouthViseme = chew > 0.45 ? 'a' : 'o';
      sim.mouthOpenY = expMix(sim.mouthOpenY, chew * 0.85, 22);
      sim.mouthForm = expMix(sim.mouthForm, 0.4, 14);
    } else {
      sim.mouthViseme = 'closed';
      sim.mouthOpenY = expMix(sim.mouthOpenY, 0, 18);
      sim.mouthForm = expMix(sim.mouthForm, sim.happyMix * 0.65, 12);
    }

    const glowDecay = Math.exp(-dt * 4.8);
    for (const [code, energy] of Array.from(sim.keyGlows.entries())) {
      if (sim.pressedExtended.has(code)) sim.keyGlows.set(code, 1);
      else {
        const nextE = energy * glowDecay;
        if (nextE < 0.015) sim.keyGlows.delete(code);
        else sim.keyGlows.set(code, nextE);
      }
    }
    for (let i = sim.keyRipples.length - 1; i >= 0; i--) {
      sim.keyRipples[i].age += dt;
      if (sim.keyRipples[i].age >= sim.keyRipples[i].dur) sim.keyRipples.splice(i, 1);
    }

    for (let i = sim.sparkles.length - 1; i >= 0; i--) { sim.sparkles[i].age += dt; if (sim.sparkles[i].age >= sim.sparkles[i].dur) sim.sparkles.splice(i, 1); }
    sim.keyBubbles = sim.keyBubbles.filter((b) => sim.t - b.startT < b.dur);
    sim.keyPressTimestamps = sim.keyPressTimestamps.filter((ts) => ts >= sim.t - 5);
    updateCpmMetrics();

    if (sim.t - sim.lastActivityAt < 60) sim.activeWorkSec += dt; else if (sim.t - sim.lastActivityAt >= 300) sim.activeWorkSec = 0;
    if (now - lastDomPoll >= 1000) {
      lastDomPoll = now;
      if (state.language === 'auto') {
        const prevLoc = cachedLocale;
        const curLoc = detectAntigravityLocale(false);
        if (curLoc !== prevLoc) {
          applyLocaleToStaticDom();
          scanAndApplyWelcomeGreetings();
        }
      }
      const drawer = detectAntigravityRightDrawer(); rightDrawerOffset = drawer.offsetRight;
      detectHostTheme(false);
      applyPopoverSmartYield(false);
      if (!state.manualSqueeze && state.autoSqueeze && drawer.squeeze !== state.squeezed) setSqueezed(drawer.squeeze, false);
      else applyHostPosition(getCanvasDims());
      const hr = new Date().getHours();
      if (
        !state.focusMode && (state.autoIdleRoam !== false) && !state.locked && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' &&
        !sim.entranceActive && sim.roamPhase === 'none' && sim.bugPhase === 'none' && sim.goodnightPhase === 'none' &&
        sim.fishPhase === 'none' && sim.t >= sim.cuteFistsUntil && sim.t >= sim.dizzyUntil && sim.t >= sim.chaseUntil &&
        sim.t - sim.lastActivityAt >= 26 && sim.t >= (sim.nextAutoIdleRoamAt || 42)
      ) {
        sim.nextAutoIdleRoamAt = sim.t + 54;
        if (!triggerDeskIdleRoam(null) && state.autoComposerRoam) triggerComposerRoam(false);
      } else if (
        !state.focusMode && state.autoComposerRoam && !state.locked && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' &&
        !sim.entranceActive && sim.roamPhase === 'none' && sim.bugPhase === 'none' && sim.goodnightPhase === 'none' &&
        sim.fishPhase === 'none' && sim.t >= sim.cuteFistsUntil && sim.t >= sim.dizzyUntil && sim.t >= sim.chaseUntil &&
        sim.t - sim.lastActivityAt >= 12 && sim.t - sim.roamLastAt >= 45
      ) {
        triggerComposerRoam(false);
      }
      if (
        !state.focusMode && sim.idleAction === 'none' && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' &&
        !sim.entranceActive && sim.roamPhase === 'none' && sim.bugPhase === 'none' && sim.goodnightPhase === 'none' &&
        sim.fishPhase === 'none' && sim.pressedExtended.size === 0 &&
        sim.t >= sim.cuteFistsUntil && sim.t >= sim.dizzyUntil && sim.t >= sim.chaseUntil &&
        sim.t >= sim.headpatUntil && sim.t >= sim.bellyPetUntil && sim.t >= sim.tailPetUntil &&
        sim.t - sim.lastActivityAt >= 14 && sim.t >= sim.nextIdleActionAt
      ) {
        triggerIdleAction();
      }
      sim.activeScene = detectScenePersona(lastTaskEvent, { keysPer5s: sim.keyPressTimestamps.length, localHour: hr, idleSec: sim.t - sim.lastActivityAt, recentCompleteSec: lastTaskCompletedAt ? (now - lastTaskCompletedAt) / 1000 : null, fgTitle: document.title || '' });
      if (hasApiBridge() && now - lastIncompletePoll >= 15000) {
        lastIncompletePoll = now;
        hydrateIncompleteTasks();
      }
    }

    renderFrame();
    scheduleNextTick(getTargetFpsCap());
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      clearLocalPressedKeys();
      stopStatsFlushTimer();
      flushStatsDelta();
      if (rafId) { root.cancelAnimationFrame(rafId); rafId = 0; }
      if (rafTimerId) { clearTimeout(rafTimerId); rafTimerId = 0; }
      hiddenPaused = true;
    } else {
      startStatsFlushTimer();
      detectHostTheme(true);
      markFrameDirty();
      wakeLoop();
    }
  };

  canvas.addEventListener('mousedown', onCanvasDown);
  canvas.addEventListener('wheel', onCanvasWheel, { passive: false });
  canvas.addEventListener('contextmenu', onCtxMenu);
  document.addEventListener('mousedown', onGlobalMouseDown, true);
  document.addEventListener('mousemove', onDocMouseMove, true);
  document.addEventListener('mouseup', onDocMouseUp, true);
  document.addEventListener('click', onDocClick, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('compositionend', onCompositionEnd, true);
  root.addEventListener('keydown', onKeyDown, true);
  root.addEventListener('keyup', onKeyUp, true);
  root.addEventListener('blur', clearLocalPressedKeys);
  root.addEventListener('resize', onWindowResize);
  root.addEventListener('pagehide', onPageHide, true);

  function receive(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'api.response') {
      const reqId = String(msg.reqId || '');
      const rec = pendingRpc.get(reqId);
      if (rec) {
        pendingRpc.delete(reqId);
        clearTimeout(rec.timer);
        const ok = Boolean(msg.ok);
        const status = Number(msg.status) || (ok ? 200 : 500);
        const data = msg.data !== undefined ? msg.data : (msg.error ? { error: msg.error } : null);
        rec.resolve({
          ok,
          status,
          json: async () => data,
          text: async () => (typeof data === 'string' ? data : JSON.stringify(data)),
        });
      }
      return;
    }
    markFrameDirty();
    wakeLoop();
    if (msg.type === 'key-state') {
      const codes = Array.isArray(msg.extendedPressedCodes)
        ? msg.extendedPressedCodes
        : (msg.mask || msg.maskWords)
          ? decodeExtendedMaskWords(msg.mask || msg.maskWords)
          : (msg.pressedCodes || []);
      sim.pressedRemote = new Set(codes.filter((c) => DESK_KEY_BY_CODE.has(c)));
      syncPressedKeys(true, true);
    } else if (msg.type === 'typing-stats-sync' && msg.stats) {
      typingStats = normalizeTypingStats(msg.stats);
      if (pendingStatsDelta.charCount > 0 || pendingStatsDelta.keyCount > 0) {
        rollStatsDay();
        typingStats.totalChars += pendingStatsDelta.charCount;
        typingStats.todayChars += pendingStatsDelta.charCount;
        typingStats.totalKeystrokes += pendingStatsDelta.keyCount;
        typingStats.todayKeystrokes += pendingStatsDelta.keyCount;
        for (const [ch, cnt] of Object.entries(pendingStatsDelta.chars)) {
          const n = Math.max(0, Math.round(Number(cnt) || 0));
          if (n > 0) {
            typingStats.charCounts[ch] = (typingStats.charCounts[ch] || 0) + n;
            typingStats.todayCharCounts[ch] = (typingStats.todayCharCounts[ch] || 0) + n;
          }
        }
        for (const [kCode, cnt] of Object.entries(pendingStatsDelta.keys)) {
          const n = Math.max(0, Math.round(Number(cnt) || 0));
          if (n > 0) {
            typingStats.keyCounts[kCode] = (typingStats.keyCounts[kCode] || 0) + n;
            typingStats.todayKeyCounts[kCode] = (typingStats.todayKeyCounts[kCode] || 0) + n;
          }
        }
      }
      statsDirty = true;
      if (statsOpen) renderStatsPopover();
    } else if (msg.type === 'incomplete-tasks') {
      const items = Array.isArray(msg.items) ? msg.items : [];
      syncIncompleteTasks(items, { autoOpen: !state.focusMode && items.length > 0 });
    } else if (msg.type === 'task-complete' && msg.event) {
      if (Array.isArray(msg.incompleteTasks) && !Array.isArray(msg.event.incompleteTasks)) {
        msg.event = { ...msg.event, incompleteTasks: msg.incompleteTasks };
      }
      if (typeof msg.lifetimeTokens === 'number') {
        state.lifetimeTokens = msg.lifetimeTokens;
        sim.milestone = resolveMilestone(msg.lifetimeTokens, null);
        checkCompanionRankUp(true);
        const nextFishTier = Math.floor(Math.max(0, msg.lifetimeTokens) / 10_000_000);
        if (nextFishTier > state.lastFishMilestoneTier) {
          saveState({ lastFishMilestoneTier: nextFishTier });
          if (!state.focusMode) triggerStarlightFishFeast(nextFishTier * 10);
        }
      }
      if (msg.todaySummary) sim.goodnightSummary = msg.todaySummary;
      lastTaskCompletedAt = performance.now();
      if (sim.fishPhase === 'none') announceTaskComplete(msg.event);
      else {
        lastTaskEvent = msg.event;
        if (Array.isArray(msg.event.incompleteTasks)) {
          syncIncompleteTasks(msg.event.incompleteTasks, { autoOpen: msg.event.incompleteTasks.length > 0 });
        }
      }
    } else if (msg.type === 'workflow-state') {
      const rawWf = msg.state || msg.workflowState;
      const wf = ['terminal', 'search_art', 'editing', 'error_comfort', 'idle'].includes(rawWf) ? rawWf : 'idle';
      const prevWf = sim.workflowState;
      sim.workflowState = wf;
      if (wf !== 'idle' && wf !== prevWf) {
        if (wf === 'terminal') {
          sim.ahogeSpring.vel -= 45;
          spawnSparkles(ANCHOR_LH[0], ANCHOR_LH[1], 3, 30);
        } else if (wf === 'search_art') {
          sim.twitchStart = sim.t; sim.twitchSide = 'right';
          spawnSparkles(ANCHOR_HEAD[0] + 60, ANCHOR_HEAD[1], 4, 36);
        } else if (wf === 'error_comfort') {
          sim.tailSpring.vel += 95;
          if (typeof triggerEventPose === 'function') triggerEventPose('error_comfort', 3.2);
          if (!sim.asleepInCorner && !state.squeezed && sim.t >= sim.whisperUntil) {
            setWhisper(pickOwnerCustomLine('errorComfort') || t('wfComfortWhisper'), 3.4, 'cozy');
          }
        }
      }
    } else if (msg.type === 'agent-state') {
      latestAgentState = msg.agentState || msg;
      renderAgentBadge();
    } else if (msg.type === 'quota-update') {
      latestQuotaSnapshot = unwrapQuotaPools(msg.quota || msg.pools || {});
      renderQuotaRing();
    } else if (msg.type === 'powertools_usage') {
      const snap = (msg.data && typeof msg.data === 'object') ? msg.data : (msg.lastRunUsage && typeof msg.lastRunUsage === 'object' ? msg.lastRunUsage : null);
      if (snap) {
        latestLastRunUsage = snap;
        renderQuotaRing();
        if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
      }
    } else if (msg.type === 'owner-style') {
      applyOwnerStylePayload(msg);
    } else if (msg.type === 'roadmap-update') {
      applyRoadmapPayload(msg);
    } else if ((msg.type === 'debug_transition' || msg.type === 'debug_reset') && isOwnerMachine === true && _part_debug) {
      _part_debug.handleServerMessage(msg);
    } else if (msg.type === 'quota-alert') {
      if (!sim.asleepInCorner && !state.squeezed) {
        const title = msg.title || t(msg.kind === 'bonus' ? 'quotaBonusTitle' : 'quotaNormalTitle');
        const body = msg.message || msg.text || t('quotaDefaultBody');
        sim.lastActivityAt = sim.t;
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 3.4);
        triggerEventPose('quota_alert', 3.4);
        sim.sitBounceSpring.vel -= 115;
        sim.tailSpring.vel += 180;
        sim.ahogeSpring.vel -= 120;
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] - 10, 10, 54);
        spawnSparkles(ANCHOR_TAIL[0], ANCHOR_TAIL[1], 6, 44);
        setWhisper(`${title} ${body}`.trim(), 5.5, 'happy');
      }
    }
  }

  function qaApply(spec) {
    if (!spec || typeof spec !== 'object') return;
    markFrameDirty();
    wakeLoop();
    if (spec.skipEntrance) skipEntrance();
    if (spec.wake === true || spec.goodnight === false) {
      if (spec.wake === true) wakeFromGoodnight();
      else {
        sim.asleepInCorner = false;
        sim.goodnightPhase = 'none';
        sim.goodnightAlpha = 1;
        resizeCanvas();
      }
    }
    if (typeof spec.focusMode === 'boolean') {
      state.focusMode = spec.focusMode;
      if (state.focusMode) {
        if (sim.roamPhase !== 'none') retreatComposerRoam(true);
        sim.idleAction = 'none';
        todoBubbleOpen = false;
        renderTodoBubble();
      }
    }
    if (spec.expression && ['auto', 'happy', 'blink', 'cozy'].includes(spec.expression)) {
      sim.expressionOverride = spec.expression;
      state.expressionOverride = spec.expression;
      if (spec.expression === 'happy') { sim.happyMix = 1; sim.blinkSmoothMix = 0; sim.cozyMix = 0; }
      else if (spec.expression === 'blink') { sim.blinkSmoothMix = 1; sim.happyMix = 0; }
      else if (spec.expression === 'cozy') { sim.cozyMix = 1; sim.happyMix = 0; sim.blinkSmoothMix = 0.25; }
      else { sim.happyMix = 0; sim.blinkSmoothMix = 0; sim.cozyMix = 0; }
    }
    if (Object.hasOwn(spec, 'openMenu')) {
      if (spec.openMenu === null || spec.openMenu === false) {
        closeContextMenu(false);
      } else if (spec.openMenu === 'root') {
        openPrismMenu(null, { tab: 'actions', filter: 'all' });
      } else if (spec.openMenu === 'wardrobe') {
        openPrismMenu(null, { tab: 'actions', filter: 'outfits' });
      } else if (spec.openMenu === 'interact') {
        openPrismMenu(null, { tab: 'actions', filter: 'expr' });
      }
    }
    if (spec.language === 'auto' || spec.language === 'zh' || spec.language === 'en') {
      state.language = spec.language;
      detectAntigravityLocale(true);
      applyLocaleToStaticDom();
    }
    if (typeof spec.catgirlWelcome === 'boolean') {
      state.catgirlWelcome = spec.catgirlWelcome;
      installWelcomeGreetingObserver();
    }
    if (typeof spec.skin === 'string' && spec.skin) {
      applySkin(normalizeSkinId(spec.skin), { persist: false, announce: false });
    }
    if (typeof spec.scale === 'number') {
      state.scale = clamp(spec.scale, MIN_SCALE, MAX_SCALE);
      if (_part_prism && _part_prism.isOpen()) _part_prism.refresh();
    }
    if (typeof spec.slouchFactor === 'number') {
      sim.slouchFactor = clamp(spec.slouchFactor, 0, 1);
      sim.idleSlouchSec = sim.slouchFactor > 0 ? lerp(25, 55, sim.slouchFactor) : 0;
    }
    if (spec.agentState && typeof spec.agentState === 'object') { latestAgentState = spec.agentState; renderAgentBadge(); }
    if (spec.quota && typeof spec.quota === 'object') { latestQuotaSnapshot = unwrapQuotaPools(spec.quota); renderQuotaRing(); }
    if (spec.lastRunUsage && typeof spec.lastRunUsage === 'object') { latestLastRunUsage = spec.lastRunUsage; renderQuotaRing(); }
    if (spec.showPrivacy === true) showPrivacyNotice();
    else if (spec.showPrivacy === false) { privacyModalEl.classList.remove('is-open'); syncDialogFocus(privacyModalEl, false); syncModalScrim(); }
    if (spec.onboarding === true) showOnboardingGuide();
    else if (spec.onboarding === false) { privacyModalEl.classList.remove('is-open'); syncDialogFocus(privacyModalEl, false); syncModalScrim(); }
    if (typeof spec.showKeyHeatmap === 'boolean') { state.showKeyHeatmap = spec.showKeyHeatmap; lastKbOverlaySig = ''; }
    if (typeof spec.mouseTracking === 'boolean') state.mouseTracking = spec.mouseTracking;
    if (spec.entrancePhase === 'walk_in') {
      sim.entranceActive = false; sim.entrancePhase = 'walk_in'; sim.catVisible = true;
      sim.entranceAlpha = 1; sim.entranceTiltDeg = -2.0; sim.entranceOffsetX = 165; sim.entranceHopY = 0;
      setCameraPreset('full', true);
      setWhisper(t('entranceWalkWhisper'), 4, 'happy');
    }
    if (spec.framing) { state.framing = spec.framing; if (spec.framing !== 'capsule') setCameraPreset(spec.framing, true); }
    if (spec.setPosition && typeof spec.setPosition === 'object') {
      state.x = spec.setPosition.x === null ? null : (typeof spec.setPosition.x === 'number' ? spec.setPosition.x : state.x);
      state.y = spec.setPosition.y === null ? null : (typeof spec.setPosition.y === 'number' ? spec.setPosition.y : state.y);
      applyHostPosition(getCanvasDims());
    }
    if (spec.keyHudMode) state.keyHudMode = spec.keyHudMode;
    if (spec.milestoneId !== undefined) {
      const rawM = spec.milestoneId == null ? null : Number(spec.milestoneId);
      const mId = (rawM != null && rawM >= 1 && rawM <= 4) ? rawM : null;
      state.milestoneOverride = mId;
      sim.milestone = resolveMilestone(state.lifetimeTokens, mId);
      syncAutoSkinForMilestone();
    }
    if (spec.scene) state.sceneOverride = spec.scene;
    if (typeof spec.autoSqueeze === 'boolean') state.autoSqueeze = spec.autoSqueeze;
    if (typeof spec.autoComposerRoam === 'boolean') state.autoComposerRoam = spec.autoComposerRoam;
    if (typeof spec.squeezed === 'boolean') setSqueezed(spec.squeezed, true, spec.squeezeQuote || null);
    if (Array.isArray(spec.incompleteTasks)) syncIncompleteTasks(spec.incompleteTasks, { autoOpen: spec.incompleteTasks.length > 0 });
    if (spec.pressedCodes) {
      sim.pressedLocal.clear();
      localKeyDownAt.clear();
      sim.pressedRemote = new Set(spec.pressedCodes);
      if (spec.pressedCodes.length === 0) {
        sim.leftTapHoldUntil = -10; sim.rightTapHoldUntil = -10;
        sim.leftTapPulse = 0; sim.rightTapPulse = 0;
        sim.clawSlashStart = -10; sim.bugPhase = 'none';
      }
      syncPressedKeys(true, true);
    }
    if (spec.seedTypingStats) { typingStats = normalizeTypingStats(spec.seedTypingStats); statsDirty = true; }
    if (spec.statsScope) statsScope = spec.statsScope;
    if (spec.statsTab) statsTab = spec.statsTab;
    if (typeof spec.openStats === 'boolean') toggleStatsPopover(spec.openStats);
    if (spec.clearWhisper || spec.whisper === null || spec.whisper === '' || spec.showBubble === false) {
      sim.whisperText = '';
      sim.whisperUntil = -10;
      domCache.whisper = '';
      whisperEl.classList.remove('is-on');
    }
    if (typeof spec.whisper === 'string' && spec.whisper.length > 0) {
      setWhisper(spec.whisper, Number(spec.whisperDuration) || 4.0, spec.whisperKind || 'normal');
    }
    if (spec.showBubble) announceTaskComplete(spec.event || lastTaskEvent || { modelName: 'gemini-4-hydrogen-xhigh', taskTitle: '完成本轮工作', totalTokens: 16_630_000, inputTokens: 1_560_000, outputTokens: 157_100, durationMs: 4_920_000, totalCostUsd: 7.98 });
    if (spec.dizzy) triggerCursorDizzy();
    if (typeof spec.reachTargetBx === 'number') sim.cursorTargetBx = spec.reachTargetBx;
    if (typeof spec.reachTargetBy === 'number') sim.cursorTargetBy = spec.reachTargetBy;
    if (typeof spec.grabPhase === 'number') {
      sim.qaGrabPhase = clamp(spec.grabPhase, 0, 1);
      sim.reachGrabCurl = 0.5 - 0.5 * Math.cos(sim.qaGrabPhase * Math.PI * 2);
    } else if (spec.grabPhase === null) {
      sim.qaGrabPhase = null;
    }
    if (spec.pounce === false) {
      sim.chaseUntil = -10; sim.proximityChaseUntil = -10; sim.pounceFxStart = -10; sim.qaGrabPhase = null;
    } else if (spec.pounce) {
      triggerCursorPounce(spec.pounce === 'right' ? 'right' : 'left');
      sim.mouseGrabActive = false; sim.mouseGrabMix = 0;
      sim.pounceFxStart = sim.t - 0.14;
      if (typeof spec.reachTargetBx === 'number') sim.cursorTargetBx = spec.reachTargetBx;
      if (typeof spec.reachTargetBy === 'number') sim.cursorTargetBy = spec.reachTargetBy;
    }
    if (spec.headpat === true || spec.headpat) triggerHeadpat();
    if (typeof spec.idleTypingSec === 'number') {
      sim.lastTypingAt = sim.t - spec.idleTypingSec;
    }
    if (spec.tailPet) triggerTailPet();
    if (spec.bellyPet) triggerBellyPet();
    if (spec.cuteFists) triggerCuteFistPose(typeof spec.cuteFists === 'number' ? spec.cuteFists : 3.2);
    if (spec.typingGaze === true || spec.typingGaze === 'left' || spec.typingGaze === 'right') {
      sim.lastTypingAt = sim.t;
      sim.lastTypedSide = spec.typingGaze === 'right' ? 'right' : 'left';
      sim.typingFocusMix = 1;
      sim.typingGazeSmoothX = spec.typingGaze === 'right' ? 0.08 : spec.typingGaze === 'left' ? -0.08 : 0;
      sim.lookX = sim.typingGazeSmoothX;
      sim.lookY = 0.72;
      sim.squintMix = 0.18;
      sim.lastActivityAt = sim.t;
    } else if (spec.typingGaze === false) {
      if (typeof spec.idleTypingSec !== 'number') sim.lastTypingAt = -10;
      sim.typingFocusMix = 0;
      sim.typingGazeSmoothX = 0;
    }
    if (spec.idleAction === 'none') {
      sim.idleAction = 'none';
      sim.winkParticles = [];
    } else if (IDLE_MICRO_ACTION_BY_ID.has(spec.idleAction)) {
      triggerIdleAction(spec.idleAction, { fromPreview: true });
      if (spec.idleAction !== 'peek_master') sim.winkParticles = [];
      if (!spec.showBubble) { sim.happyUntil = -10; sim.headpatUntil = -10; sim.bellyPetUntil = -10; }
      const p = typeof spec.idleActionProgress === 'number' ? clamp(spec.idleActionProgress, 0, 0.98) : 0.45;
      sim.idleActionStart = sim.t - sim.idleActionDur * p;
      const env = Math.sin(p * Math.PI);
      if (spec.idleAction === 'stretch_yawn' || spec.idleAction === 'desk_doze') sim.blinkSmoothMix = 0.95;
      else if (spec.idleAction === 'peek_master' || (spec.idleAction === 'catch_star' && p < (Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54))) sim.blinkSmoothMix = 0;
      if (spec.idleAction === 'stretch_yawn' && p > 0.2 && p < 0.8) { sim.mouthViseme = 'o'; sim.mouthOpenY = 0.82 * env; sim.mouthForm = -0.35; }
      else if (spec.idleAction === 'sip_milk_tea') { sim.mouthViseme = 'u'; sim.mouthOpenY = 0.38 * env; sim.mouthForm = -0.35; }
      else if (spec.idleAction === 'warm_paws') { sim.mouthViseme = 'u'; sim.mouthOpenY = 0.45 * env; sim.mouthForm = -0.45; }
      else if (spec.idleAction === 'ear_radar') { sim.lookX = Math.sin(sim.idleActionDur * p * 4.5) * 0.72; sim.lookY = -0.25; }
      else if (spec.idleAction === 'look_around') {
        const yaw = p < 0.18 ? lerp(0, -1, easeInOutCubic(p / 0.18))
          : p < 0.40 ? -1
            : p < 0.60 ? lerp(-1, 1, easeInOutCubic((p - 0.40) / 0.20))
              : p < 0.82 ? 1
                : lerp(1, 0, easeInOutCubic((p - 0.82) / 0.18));
        sim.lookX = yaw * 0.96;
        sim.lookY = -0.10 * env;
      }
      else if (spec.idleAction === 'count_stars') { sim.lookX = lerp(0.15, 0.62, p); sim.lookY = -0.82; }
      else if (spec.idleAction === 'play_tail') {
        const relP = Number(SHARED_RULES.multiPhaseBeats?.play_tail?.releaseP) || 0.48;
        sim.lookX = p < relP ? 0.84 : 0.96;
        sim.lookY = p < relP ? 0.34 : 0.12;
        if (p >= relP) sim.tailReleasedAt = sim.t - 0.1;
      }
      else if (spec.idleAction === 'catch_star') { const [sx0, sy0] = getCatchStarStagePos(p); sim.lookX = clamp((sx0 - 512) / 260, -1, 1); sim.lookY = clamp((sy0 - 330) / 220, -1, 1); }
      else if (spec.idleAction === 'wipe_keyboard') { sim.lookX = Math.sin(sim.idleActionDur * p * 5.2) * 0.52; sim.lookY = 0.70; }
      else if (spec.idleAction === 'chin_rest') { sim.lookX = -0.18; sim.lookY = 0.14; }
      else if (spec.idleAction === 'peek_master') {
        sim.lookX = -0.06; sim.lookY = 0.02;
        if (p >= 0.45 && p <= 0.85) {
          sim.winkSpawnedForRun = sim.idleActionStart;
          const [wx0, wy0] = getOutfitEntry(state.outfit)?.seatedActions?.pose_peek_wink ? [556, 286] : [(EYE_R[0] || 570) + 18, (EYE_R[1] || 355) - 24];
          sim.winkParticles = [{ x: wx0, y: wy0, vx: 98, vy: -32, age: clamp((p - 0.45) * 2.2, 0.08, 1.1), dur: 1.85 }];
        } else {
          sim.winkParticles = [];
        }
      }
      else if (spec.idleAction === 'shift_posture') {
        sim.shiftStartSlouch = 1.0;
        sim.slouchFactor = p < 0.22 ? 1.0 : p < 0.72 ? lerp(1.0, 0, smoothStep((p - 0.22) / 0.50)) : 0;
        sim.idleSlouchSec = sim.slouchFactor > 0 ? lerp(25, 55, sim.slouchFactor) : 0;
      }
      sim.squintMix = (spec.idleAction === 'chin_rest' || spec.idleAction === 'groom_paw') ? 0.65 * env : 0;
      const winkR = (spec.idleAction === 'peek_master' && p >= 0.45 && p <= 0.85) ? 0.95 : 0;
      sim.eyeOpenL = clamp(1 - sim.blinkSmoothMix - sim.squintMix * 0.25, 0, 1);
      sim.eyeOpenR = clamp(1 - Math.max(sim.blinkSmoothMix, winkR) - sim.squintMix * 0.25, 0, 1);
    }
    if (spec.fishPhase === 'none' || spec.fishFeast === false) {
      sim.fishPhase = 'none'; sim.fishElapsed = 0; sim.fishCrumbs = [];
    } else if (spec.fishFeast || ['portal', 'glide', 'munch', 'bloom'].includes(spec.fishPhase)) {
      triggerStarlightFishFeast(Number(spec.fishTierM) || 10);
      if (['portal', 'glide', 'munch', 'bloom'].includes(spec.fishPhase)) {
        sim.fishElapsed = { portal: 0.65, glide: 1.70, munch: 3.05, bloom: 4.65 }[spec.fishPhase];
        syncFishFeastState(true);
        if (spec.fishPhase === 'munch' || spec.fishPhase === 'bloom') {
          for (const cr of sim.fishCrumbs) cr.age = 0.14;
        }
      }
    }
    if (['terminal', 'search_art', 'editing', 'error_comfort', 'idle'].includes(spec.workflowState)) {
      receive({ type: 'workflow-state', state: spec.workflowState });
      sim.workflowHaloMix = spec.workflowState === 'idle' ? 0 : 1;
    }
    if (spec.quotaAlert) receive({ type: 'quota-alert', ...(typeof spec.quotaAlert === 'object' ? spec.quotaAlert : {}) });
    if (spec.roamComposer) {
      triggerComposerRoam(true, typeof spec.roamWord === 'string' ? spec.roamWord : null);
      if (sim.roamPlan) {
        const ph = spec.roamPhase || 'inspect_hold';
        const p = sim.roamPlan;
        const targetElapsed = {
          stand_walk_out: p.t1 * 0.5,
          jump_to_edge: (p.t1 + p.t2) * 0.5,
          walk_top: (p.t2 + p.t3) * 0.5,
          step_on_words: p.stepDur > 0 ? (p.t3 + p.t4) * 0.5 : (p.t2 + p.t3) * 0.5,
          reach_pickup: (p.t4 + p.t5) * 0.5,
          inspect_hold: p.t5 + 0.8,
          return_crawl_down: (p.t6 + p.t7) * 0.5,
          return_turn_hold: (p.t7 + p.t8) * 0.5,
          return_walk: (p.t8 + p.t9) * 0.5,
          return_enter: (p.t9 + p.t10) * 0.5,
          return_chair: (p.t8 + p.t9) * 0.5,
        }[ph] ?? (p.t5 + 0.8);
        sim.roamElapsed = targetElapsed;
        sim.roamPhase = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan).phase;
      }
    } else if (spec.roamComposer === false) {
      retreatComposerRoam(true);
    }
    if (spec.bugPhase) { sim.bugPhase = spec.bugPhase; const bh = activeGeom.bugHome || [232, 646]; sim.bugX = bh[0]; sim.bugY = bh[1]; sim.bugProgress = 0.35; if (spec.bugPhase === 'slap') setWhisper(t('bugBonk'), 4, 'happy'); }
    if (spec.goodnightWave) {
      sim.goodnightPhase = 'lantern_wave'; sim.goodnightWaveWhispered = true;
      sim.goodnightSummary = { taskCount: 7, totalTokens: 128400, totalCostUsd: 0.297 };
      if ((sim.longestFocusSec || 0) < 60 && spec.longestFocusSec == null) sim.longestFocusSec = 2700;
      if ((sim.peakCpm || 0) < 1 && spec.peakCpm == null) sim.peakCpm = 84;
      if (!(sim.errorsFixedCount > 0) && spec.errorsFixedCount == null) sim.errorsFixedCount = 3;
      setWhisper(pickOwnerCustomLine('nightCompanion') || t('goodnightWaveWhisper'), 4, 'cozy');
    }
    if (typeof spec.whisperText === 'string' && spec.whisperText) setWhisper(spec.whisperText, 6, 'happy');

    // Snap blend scalars cleanly when QA requests instant state poses
    sim.cuteFistMix = (sim.t < sim.cuteFistsUntil && sim.t >= sim.dizzyUntil) ? 1 : 0;
    sim.leftArmMix = (sim.cuteFistMix < 0.5 && (sim.leftDown || sim.t < sim.leftTapHoldUntil)) ? 1 : 0;
    sim.rightArmMix = (sim.cuteFistMix < 0.5 && (sim.rightDown || sim.t < sim.rightTapHoldUntil || sim.bugPhase === 'slap')) ? 1 : 0;
    sim.leftTapSmooth = sim.leftArmMix;
    sim.rightTapSmooth = sim.rightArmMix;
    const qaProxReach = sim.t >= sim.dizzyUntil && sim.t < sim.proximityChaseUntil && sim.t - sim.lastTypingAt >= 1.4;
    sim.reachArmMix = (sim.cuteFistMix < 0.5 && sim.t >= sim.dizzyUntil && (sim.t < sim.chaseUntil || qaProxReach)) ? 1 : 0;
    sim.typingPostureMix = (sim.cuteFistMix < 0.5 && sim.reachArmMix < 0.5 && sim.t >= sim.dizzyUntil && sim.idleAction === 'none' && sim.t - sim.lastTypingAt < 3.0) ? 1 : 0;
    sim.keyPressAnim.clear();
    for (const c of sim.pressedExtended) sim.keyPressAnim.set(c, 1);
    stepTenFingers(0.016, true);
    const isV6Qa = isHybridV6Manifest(activeManifest);
    const bsQa = Math.max(0.5, Number(sim.milestone?.torsoScale || sim.milestone?.bodyScale || 1) * Number(sim.milestone?.overallScale || 1));
    if (sim.typingPostureMix > 0.5) {
      const lP = [], rP = [];
      for (const c of sim.pressedExtended) {
        const km = DESK_KEY_BY_CODE.get(c);
        if (!km) continue;
        if (km.side === 'right' || (km.side === 'space' && sim.spaceActiveSide === 'right')) rP.push(getKeycapStagePos(km.code, 'right'));
        else lP.push(getKeycapStagePos(km.code, 'left'));
      }
      const kl = ARM_KINEMATICS.L || {}, kr = ARM_KINEMATICS.R || {};
      if (isV6Qa) {
        [sim.arms.left.targetX, sim.arms.left.targetY] = computeV6TypingTarget('L', lP, kl, bsQa);
        [sim.arms.right.targetX, sim.arms.right.targetY] = computeV6TypingTarget('R', rP, kr, bsQa);
      } else {
        const avg = (pts, fb) => (pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : fb);
        const [lx, ly] = avg(lP, kl.keyboardHome || [382, 818]);
        const [rx, ry] = avg(rP, kr.keyboardHome || [642, 818]);
        sim.arms.left.targetX = lP.length ? clamp(lx - 4, 336, 466) : 398;
        sim.arms.left.targetY = lP.length ? clamp(ly + 12, 816, 856) : 828;
        sim.arms.right.targetX = rP.length ? clamp(rx + 4, 558, 688) : 626;
        sim.arms.right.targetY = rP.length ? clamp(ry + 12, 816, 856) : 828;
      }
    } else if (sim.idleAction === 'wipe_keyboard') {
      const kl = ARM_KINEMATICS.L || {}, kr = ARM_KINEMATICS.R || {};
      if (isV6Qa) {
        const swp = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 26;
        sim.arms.left.targetX = (kl.idleTarget?.[0] ?? 366) + 18 + swp; sim.arms.left.targetY = kl.idleTarget?.[1] ?? 755;
        sim.arms.right.targetX = (kr.idleTarget?.[0] ?? 634) - 18 - swp; sim.arms.right.targetY = kr.idleTarget?.[1] ?? 755;
      } else {
        const swp = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 78;
        sim.arms.left.targetX = 385 + swp; sim.arms.left.targetY = 816;
        sim.arms.right.targetX = 639 - swp; sim.arms.right.targetY = 816;
      }
    } else if (sim.idleAction === 'music_bob') {
      const kl = ARM_KINEMATICS.L || {}, kr = ARM_KINEMATICS.R || {};
      const iaElQ = Math.max(0, sim.t - sim.idleActionStart);
      const iaEnvQ = Math.sin(clamp(iaElQ / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI);
      const bopL = Math.max(0, Math.sin(iaElQ * 7.2)) * (isV6Qa ? 11 : 20) * iaEnvQ;
      const bopR = Math.max(0, -Math.sin(iaElQ * 7.2)) * (isV6Qa ? 11 : 20) * iaEnvQ;
      sim.arms.left.targetX = isV6Qa ? (kl.idleTarget?.[0] ?? 366) : 362; sim.arms.left.targetY = (isV6Qa ? (kl.idleTarget?.[1] ?? 755) : 802) - bopL;
      sim.arms.right.targetX = isV6Qa ? (kr.idleTarget?.[0] ?? 634) : 662; sim.arms.right.targetY = (isV6Qa ? (kr.idleTarget?.[1] ?? 755) : 802) - bopR;
    } else {
      const kl = ARM_KINEMATICS.L || {}, kr = ARM_KINEMATICS.R || {};
      sim.arms.left.targetX = kl.idleTarget?.[0] ?? 298; sim.arms.left.targetY = kl.idleTarget?.[1] ?? 796;
      sim.arms.right.targetX = kr.idleTarget?.[0] ?? 726; sim.arms.right.targetY = kr.idleTarget?.[1] ?? 796;
    }
    if (sim.reachArmMix > 0.5) {
      sim.lookX = clamp((sim.cursorTargetBx - 512) / 340, -1, 1);
      sim.lookY = clamp((sim.cursorTargetBy - 310) / 260, -1, 1);
    }
    const qaIaP = sim.idleAction !== 'none' ? clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) : 0;
    const qaIaEnv = sim.idleAction !== 'none' ? Math.sin(qaIaP * Math.PI) : 0;
    const qaCatchStarCaught = sim.idleAction === 'catch_star' && qaIaP >= (Number(SHARED_RULES.multiPhaseBeats?.catch_star?.catchP) || 0.54);
    const qaHappyAction = (['play_tail', 'music_bob', 'sip_milk_tea', 'groom_paw'].includes(sim.idleAction) && qaIaEnv > 0.15) || qaCatchStarCaught;
    sim.happyMix = (sim.reachArmMix < 0.5 && sim.t >= sim.dizzyUntil && (sim.cuteFistMix > 0.5 || qaHappyAction || sim.t < sim.headpatUntil || sim.t < sim.bellyPetUntil || sim.t < sim.happyUntil || sim.expressionOverride === 'happy' || sim.bugPhase === 'victory' || sim.goodnightPhase === 'recap' || sim.goodnightPhase === 'lantern_wave' || sim.fishPhase === 'munch' || sim.fishPhase === 'bloom')) ? 1 : 0;
    sim.cozyMix = (sim.expressionOverride === 'cozy' || (['desk_doze', 'warm_paws', 'double_blink_daze', 'sip_milk_tea'].includes(sim.idleAction) && qaIaEnv > 0.15)) ? 1 : sim.cozyMix;

    resizeCanvas(); renderFrame();
  }

  function dispose() {
    stopStatsFlushTimer();
    if (welcomeTimer) clearTimeout(welcomeTimer);
    if (todoFeedbackTimer) { clearTimeout(todoFeedbackTimer); todoFeedbackTimer = null; }
    if (_part_ownerQuota.ownerToastTimer) { clearTimeout(_part_ownerQuota.ownerToastTimer); _part_ownerQuota.ownerToastTimer = null; }
    if (statusBootTimer) { clearTimeout(statusBootTimer); statusBootTimer = null; }
    if (welcomeObserver) { welcomeObserver.disconnect(); welcomeObserver = null; }
    if (railRo) { railRo.disconnect(); railRo = null; }
    if (modalScrimObserver) { modalScrimObserver.disconnect(); modalScrimObserver = null; }
    if (popoverYieldObserver) { popoverYieldObserver.disconnect(); popoverYieldObserver = null; }
    if (popoverYieldTimer) { clearTimeout(popoverYieldTimer); popoverYieldTimer = 0; }
    if (popoverYieldRafId) { root.cancelAnimationFrame(popoverYieldRafId); popoverYieldRafId = 0; }
    if (themeRafId) { root.cancelAnimationFrame(themeRafId); themeRafId = 0; }
    if (themeObserver) { themeObserver.disconnect(); themeObserver = null; }
    if (_part_prism) { try { _part_prism.dispose(); } catch (err) { logSwallowed('prismDispose', err); } _part_prism = null; }
    if (usagePopoverEl) { try { usagePopoverEl.remove(); } catch (err) { logSwallowed('usagePopRemove', err); } usagePopoverEl = null; }
    for (const [, rec] of pendingRpc.entries()) {
      clearTimeout(rec.timer);
      try { rec.reject(new Error('Overlay disposed')); } catch (_err) {}
    }
    pendingRpc.clear();
    try { reducedMotionMq?.removeEventListener?.('change', onReducedMotionChange); } catch (err) { logSwallowed('rmMqOff', err); }
    try { darkSchemeMq?.removeEventListener?.('change', onDarkSchemeChange); } catch (err) { logSwallowed('dsMqOff', err); }
    if (sfxAudioCtx) { try { sfxAudioCtx.close?.(); } catch (err) { logSwallowed('sfxClose', err); } sfxAudioCtx = null; }
    restoreWelcomeGreetings();
    flushStatsDelta();
    if (_part_debug) { try { _part_debug.dispose(); } catch (err) { logSwallowed('debugDispose', err); } _part_debug = null; }
    if (rafId) { root.cancelAnimationFrame(rafId); rafId = 0; }
    if (rafTimerId) { clearTimeout(rafTimerId); rafTimerId = 0; }
    if (glRig) { try { glRig.destroy(); } catch (err) { logSwallowed('glDestroy', err); } glRig = null; }
    canvas.removeEventListener('mousedown', onCanvasDown);
    canvas.removeEventListener('wheel', onCanvasWheel);
    canvas.removeEventListener('contextmenu', onCtxMenu);
    document.removeEventListener('mousedown', onGlobalMouseDown, true);
    document.removeEventListener('mousemove', onDocMouseMove, true);
    document.removeEventListener('mouseup', onDocMouseUp, true);
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('compositionend', onCompositionEnd, true);
    root.removeEventListener('keydown', onKeyDown, true);
    root.removeEventListener('keyup', onKeyUp, true);
    root.removeEventListener('blur', clearLocalPressedKeys);
    root.removeEventListener('resize', onWindowResize);
    root.removeEventListener('pagehide', onPageHide, true);
    atlasImg.onload = null;
    atlasImg.onerror = null;
    atlasImg.src = '';
    for (const img of propImages) {
      img.onload = null;
      img.onerror = null;
      img.src = '';
    }
    for (const rec of actionImgCache.values()) {
      if (rec && rec.img) {
        rec.img.onload = null;
        rec.img.onerror = null;
        rec.img.src = '';
      }
    }
    actionImgCache.clear();
    outfitAtlasCache.clear();
    kbOverlayCanvas.width = 0;
    kbOverlayCanvas.height = 0;
    roamCanvas.width = 0;
    roamCanvas.height = 0;
    delete root.__geminiCatReceive;
    delete root.__gcpDebug;
    delete root.__geminiCatOverlay;
    hostEl.remove();
  }

  root.__geminiCatOverlay = {
    version: OVERLAY_VERSION, theme: OVERLAY_THEME, bundleHash: BUNDLE_HASH, active: true, dispose, receive, qaApply,
    getStatus: () => {
      const r = canvas.getBoundingClientRect();
      const sr = stageWrap.getBoundingClientRect();
      return {
        version: OVERLAY_VERSION, theme: OVERLAY_THEME,
        mounted: Boolean(document.getElementById(HOST_ID)), atlasLoaded,
        rendererType: glRig ? glRig.getRendererType() : '2d',
        compactPerch: false,
        activeIdleAction: sim.idleAction,
        activeActionPoseKey: sim.activeActionPoseKey,
        transitionPhase: sim.poseTrans?.phase || 'idle',
        cuteFistsActive: Boolean(sim.cuteFistsActive),
        mouseGrabActive: Boolean(sim.mouseGrabActive),
        mouthViseme: sim.mouthViseme,
        happyMix: Number(sim.happyMix.toFixed(3)),
        blinkMix: Number(sim.blinkSmoothMix.toFixed(3)),
        skin: state.skin, scale: state.scale, language: state.language, locale: getLocale(),
        ageTier: sim.milestone.id, ageLabel: sim.milestone.age,
        squeezed: state.squeezed, framing: state.framing, keyHudMode: state.keyHudMode,
        style: activeManifest.style || 'grown-adult',
        leftOnKeyboard: Boolean(sim.leftDown || sim.t < sim.leftTapHoldUntil),
        rightOnKeyboard: Boolean(sim.rightDown || sim.t < sim.rightTapHoldUntil),
        typingPostureMix: Number(sim.typingPostureMix.toFixed(3)),
        reachArmMix: Number(sim.reachArmMix.toFixed(3)),
        reachGrabCurl: Number(sim.reachGrabCurl.toFixed(3)),
        reachCanvasActive: reachCanvas.style.display === 'block',
        deskMouseLoaded: deskMouseProp.isLoaded(),
        currentCpm: sim.currentCpm, peakCpm: sim.peakCpm,
        currentWpm: cpmToWpm(sim.currentCpm), peakWpm: cpmToWpm(sim.peakCpm),
        speedUnit: getSpeedUnit(),
        slouchFactor: Number((sim.slouchFactor || 0).toFixed(3)),
        idleSlouchSec: Number((sim.idleSlouchSec || 0).toFixed(2)),
        winkParticles: Array.isArray(sim.winkParticles) ? sim.winkParticles.length : 0,
        idleAction: sim.idleAction, fishPhase: sim.fishPhase,
        idleGestureL: Number(getIdleGestureArmMask(sim.idleAction, (sim.idleAction !== 'none' && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25) ? Math.sin(clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI) : 0, false).left.toFixed(3)),
        idleGestureR: Number(getIdleGestureArmMask(sim.idleAction, (sim.idleAction !== 'none' && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25) ? Math.sin(clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI) : 0, false).right.toFixed(3)),
        workflowState: sim.workflowState, showKeyHeatmap: state.showKeyHeatmap,
        mouseTracking: state.mouseTracking, cuteFistMix: sim.cuteFistMix,
        incompleteCount: state.incompleteTasks.length, todoBubbleOpen, roadmapOpen,
        streakCount: sim.streakCount,
        statsOpen, totalChars: typingStats.totalChars,
        charCounts: { ...typingStats.charCounts },
        roamPhase: sim.roamPhase,
        roamWord: sim.roamWord,
        roamReply: sim.roamReply,
        roamRect: sim.roamCurRect ? { ...sim.roamCurRect } : null,
        rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
        stageRect: { left: Math.round(sr.left), top: Math.round(sr.top), width: Math.round(sr.width), height: Math.round(sr.height) },
      };
    },
    getPerfStats: () => {
      const [aw, ah] = activeManifest.atlasSize || [atlasImg.naturalWidth || 0, atlasImg.naturalHeight || 0];
      return {
        atlasW: aw, atlasH: ah, atlasVramMB: Number(((aw * ah * 4) / (1024 * 1024)).toFixed(2)),
        canvasW: canvas.width, canvasH: canvas.height, canvasVramMB: Number(((canvas.width * canvas.height * 4) / (1024 * 1024)).toFixed(2)),
        dpr: lastDpr, currentFpsCap: curFpsCap, hiddenPaused, style: activeManifest.style || 'grown-adult', theme: OVERLAY_THEME,
      };
    },
  };
  root.__geminiCatReceive = receive;

  if (GCP_DEBUG_ENABLED) root.__gcpDebug = {
    setOutfit: (oid) => setOutfit(oid),
    triggerDeskIdleRoam: (opts) => {
      const aid = typeof opts === 'string' ? opts : (opts?.actionId || null);
      const ok = triggerDeskIdleRoam(aid);
      if (ok && opts && opts.phase && sim.roamPlan) {
        const p = sim.roamPlan;
        const tMap = {
          stand_walk_out: p.t1 * 0.5,
          walk_top: (p.t1 + p.t2) * 0.5,
          idle_dest_action: (p.t2 + p.t3) * 0.5,
          return_chair: (p.t3 + p.t4) * 0.5,
        };
        sim.roamElapsed = tMap[opts.phase] ?? ((p.t2 + p.t3) * 0.5);
        sim.roamPhase = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan).phase;
      }
      renderFrame();
      return ok;
    },
    triggerComposerRoam: (opts) => {
      if (typeof opts === 'string') return triggerComposerRoam(true, opts);
      const word = opts && typeof opts.word === 'string' ? opts.word : null;
      const ok = triggerComposerRoam(true, word);
      if (ok && opts && opts.phase && sim.roamPlan) {
        const p = sim.roamPlan;
        const tMap = {
          stand_walk_out: p.t1 * 0.5,
          jump_to_edge: (p.t1 + p.t2) * 0.5,
          walk_top: (p.t2 + p.t3) * 0.5,
          step_on_words: p.stepDur > 0 ? (p.t3 + p.t4) * 0.5 : (p.t2 + p.t3) * 0.5,
          reach_pickup: (p.t4 + p.t5) * 0.5,
          inspect_hold: p.t5 + 0.8,
          return_crawl_down: (p.t6 + p.t7) * 0.5,
          return_turn_hold: (p.t7 + p.t8) * 0.5,
          return_walk: (p.t8 + p.t9) * 0.5,
          return_enter: (p.t9 + p.t10) * 0.5,
          return_chair: (p.t8 + p.t9) * 0.5,
        };
        if (tMap[opts.phase] != null) {
          sim.roamElapsed = tMap[opts.phase];
          sim.roamPhase = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan).phase;
        }
      }
      renderFrame();
      return ok;
    },
    triggerCuteFistPose: (durSec = 3.2) => {
      const ok = triggerCuteFistPose(durSec);
      if (ok) { sim.cuteFistsActive = true; sim.cuteFistMix = 1; sim.happyMix = 1; sim.currentV6BaseExpr = activeLayers.expr_happy_purr ? 'expr_happy_purr' : sim.currentV6BaseExpr; renderFrame(); }
      return ok;
    },
    openMenuFolder: (folderId) => {
      openMenuFolder(folderId || 'interact');
      return _part_menu.activeMenuFolder;
    },
    setAgeTier: (tierOrAge) => {
      let id = null;
      if (tierOrAge === '9-10' || Number(tierOrAge) === 1) id = 1;
      else if (tierOrAge === '16' || Number(tierOrAge) === 2) id = 2;
      else if (Number(tierOrAge) === 3) id = 3;
      else if (Number(tierOrAge) === 4) id = 4;
      saveState({ milestoneOverride: id });
      sim.milestone = resolveMilestone(state.lifetimeTokens, id);
      syncAutoSkinForMilestone();
      scanAndApplyWelcomeGreetings();
      renderFrame();
      return sim.milestone;
    },
    setLocale: (lang) => {
      const next = ['auto', 'zh', 'en'].includes(lang) ? lang : 'auto';
      saveState({ language: next });
      detectAntigravityLocale(true);
      applyLocaleToStaticDom();
      scanAndApplyWelcomeGreetings();
      renderFrame();
      return getLocale();
    },
    setIncompleteTasks: (items) => {
      syncIncompleteTasks(items || [], { autoOpen: Array.isArray(items) && items.length > 0 });
      renderFrame();
      return state.incompleteTasks;
    },
    resetPosScale: () => {
      resetPosAndScale(true);
      renderFrame();
      return { x: state.x, y: state.y, scale: state.scale };
    },
    simulateMouseMove: (nx = 0, ny = 0, opts = {}) => {
      sim.mouseNormX = clamp(Number(nx) || 0, -1, 1);
      sim.mouseNormY = clamp(Number(ny) || 0, -1, 1);
      sim.mouseSmoothX = sim.mouseNormX;
      sim.mouseSmoothY = sim.mouseNormY;
      sim.targetLookX = clamp(sim.mouseNormX * 0.85, -1, 1);
      sim.targetLookY = clamp(sim.mouseNormY * 0.65, -1, 1);
      sim.lookX = sim.targetLookX;
      sim.lookY = sim.targetLookY;
      sim.lastMouseWaveT = sim.t;
      const grab = opts.grab !== false && state.mouseTracking !== false;
      sim.mouseGrabActive = grab;
      sim.mouseGrabMix = grab ? 1 : 0;
      sim.mouseWaveDx = grab ? clamp(sim.mouseSmoothX * 30, -28, 30) : 0;
      sim.mouseWaveDy = grab ? clamp(sim.mouseSmoothY * 14, -12, 14) : 0;
      sim.mouseWaveTilt = grab ? clamp(Number(opts.tilt ?? sim.mouseSmoothX * 0.09), -0.14, 0.14) : 0;
      if (opts.click === 'left') { sim.mouseLeftFlash = 1; sim.mouseClickPulse = 1; }
      else if (opts.click === 'right') { sim.mouseRightFlash = 1; sim.mouseClickPulse = 1; }
      if (opts.flick) setWhisper(pickAgeQuote('mouseReact'), 2.6, 'happy');
      renderFrame();
      return { mouseNormX: sim.mouseNormX, mouseNormY: sim.mouseNormY, mouseGrabMix: sim.mouseGrabMix, mouseWaveDx: sim.mouseWaveDx, mouseWaveDy: sim.mouseWaveDy };
    },
    triggerKey: (code, opts = {}) => {
      const c = String(code || 'KeyG');
      const m = DESK_KEY_BY_CODE.get(c);
      if (!m) return { ok: false, error: 'unknown_key' };
      sim.mouseGrabMix = 0;
      sim.lastMouseWaveT = -10;
      sim.pressedLocal.add(c);
      sim.pressedExtended.add(c);
      localKeyDownAt.set(c, sim.t);
      sim.keyGlows.set(c, 1);
      sim.keyPressAnim.set(c, 1);
      sim.keyRipples.push({ u: m.u + m.uw * 0.5, v: m.v + m.vh * 0.5, age: 0.04, dur: 0.46, side: m.side });
      const activeSide = m.side === 'space' ? pickSpaceHandSide(c) : (m.side === 'right' ? 'right' : 'left');
      sim.lastTypingAt = sim.t;
      sim.lastTypedSide = activeSide;
      sim.lastTypedKeyBySide[activeSide] = c;
      if (activeSide === 'right') { sim.rightTapPulse = 1; sim.rightDown = true; sim.rightTypingBusyAt = sim.t; }
      else { sim.leftTapPulse = 1; sim.leftDown = true; sim.leftTypingBusyAt = sim.t; }
      sim.typingPostureMix = 1;
      if (opts.clearBubbles) sim.keyBubbles = [];
      sim.keyBubbles.push({ code: c, label: m.label, side: m.side, startT: sim.t, dur: 1.4 });
      if (sim.keyBubbles.length > 6) sim.keyBubbles.shift();
      renderFrame();
      return { ok: true, code: c, activeSide, keyBubbles: sim.keyBubbles.length, reach: getTypingCenterReachParams() };
    },
    clearKeys: () => {
      sim.pressedLocal.clear();
      sim.pressedRemote.clear();
      sim.pressedExtended.clear();
      sim.keyGlows.clear();
      sim.keyPressAnim.clear();
      sim.keyRipples = [];
      sim.keyBubbles = [];
      sim.leftDown = false; sim.rightDown = false;
      sim.leftTapPulse = 0; sim.rightTapPulse = 0;
      sim.typingPostureMix = 0;
      renderFrame();
      return true;
    },
    openOwnerMemory: () => { toggleOwnerMemCard(true); renderFrame(); return _part_ownerQuota.ownerMemOpen; },
    openRoadmap: () => { setRoadmapOpen(true); renderFrame(); return roadmapOpen; },
    closeRoadmap: () => { setRoadmapOpen(false); renderFrame(); return roadmapOpen; },
    setRoadmapMock: (payload) => { applyRoadmapPayload(payload); renderFrame(); return _part_roadmap.getActiveProject(); },
    closeOwnerMemory: () => { toggleOwnerMemCard(false); renderFrame(); return _part_ownerQuota.ownerMemOpen; },
    requestEnableOwnerStyle: (opts = {}) => { requestEnableOwnerStyle(opts); renderFrame(); return true; },
    openOwnerStyleMd: () => openOwnerStyleMd(),
    isOwnerStyleEnabled: () => isOwnerStyleEnabled(),
    showOwnerNotice: (opts = {}) => { showOwnerNotice(opts); renderFrame(); return true; },
    hideOwnerNotice: () => { hideOwnerNotice(); renderFrame(); return true; },
    openAiDistillConfirm: () => { openAiDistillConfirmModal(); renderFrame(); return true; },
    closeAiDistillConfirm: () => { closeAiDistillConfirmModal(); renderFrame(); return true; },
    setOwnerStyleMock: (payload) => {
      applyOwnerStylePayload(payload, { syncNotice: payload && typeof payload.noticeRequired === 'boolean', suppressNotice: payload && payload.suppressNotice === true });
      renderFrame();
      return _part_ownerQuota.ownerStyleData;
    },
    setScene: (sceneId) => {
      const next = ['auto', 'casual', 'academic', 'turbo', 'night', 'comfort'].includes(sceneId) ? sceneId : 'auto';
      saveState({ sceneOverride: next });
      renderFrame();
      return state.sceneOverride;
    },
    triggerIdleAction: (kind) => {
      const id = triggerIdleAction(kind || null, { fromPreview: true });
      renderFrame();
      return id;
    },
    getState: () => ({
      version: OVERLAY_VERSION,
      rendererType: glRig ? glRig.getRendererType() : '2d',
      compactPerch: false,
      activeIdleAction: sim.idleAction,
      mouthViseme: sim.mouthViseme,
      happyMix: Number(sim.happyMix.toFixed(3)),
      blinkMix: Number(sim.blinkSmoothMix.toFixed(3)),
      state: { ...state, incompleteTasks: state.incompleteTasks.slice() },
      locale: getLocale(),
      milestone: { ...sim.milestone },
      sim: {
        roamPhase: sim.roamPhase,
        roamWord: sim.roamWord,
        roamReply: sim.roamReply,
        cuteFistMix: sim.cuteFistMix,
        mouseNormX: sim.mouseNormX,
        mouseNormY: sim.mouseNormY,
        activeScene: sim.activeScene,
        currentCpm: sim.currentCpm,
        peakCpm: sim.peakCpm,
        slouchFactor: Number((sim.slouchFactor || 0).toFixed(3)),
        idleSlouchSec: Number((sim.idleSlouchSec || 0).toFixed(2)),
        whisperText: sim.whisperText,
        idleAction: sim.idleAction,
        mouthViseme: sim.mouthViseme,
        happyMix: sim.happyMix,
        blinkMix: sim.blinkSmoothMix,
        todoBubbleOpen,
      },
    }),
  };

  if (!atlasImg.src) atlasImg.src = currentAtlasSrc;
  if (!SKIP_ENTRANCE_BOOT && state.framing !== 'capsule' && !state.squeezed) startEntrance();
  else { skipEntrance(); if (state.framing !== 'capsule') setCameraPreset(state.framing, true); }
  applyLocaleToStaticDom();
  installWelcomeGreetingObserver();
  hydrateIncompleteTasks();
  if (INITIAL_ROADMAPS && Array.isArray(INITIAL_ROADMAPS.projects)) applyRoadmapPayload(INITIAL_ROADMAPS);
  else hydrateRoadmaps();
  if (state.incompleteTasks.length > 0) renderTodoBubble();
  renderAgentBadge();
  renderQuotaRing();
  if (INITIAL_OWNER_STYLE) applyOwnerStylePayload(INITIAL_OWNER_STYLE);
  else void fetchOwnerStyle();
  if (!latestLastRunUsage) void hydrateLastRunUsage();
  if (BOOT_IS_OWNER_MACHINE) void verifyOwnerMachine();
  if ((!SKIP_ENTRANCE_BOOT || FORCE_ONBOARDING_BOOT) && !state.onboardingDismissed && !state.privacyNoticeShown) {
    showOnboardingGuide();
  }
  overlayBooted = true;
  resizeCanvas(); renderFrame(); statusBootTimer = setTimeout(reportOverlayStatus, 180);
  if (!document.hidden) scheduleNextTick(getTargetFpsCap());
})(globalThis);
