// Gemini Cat PowerTools v1.0.1 — WebGL2 ArtMesh + Cubism-Param Antigravity In-Page Gemini Cat (Gemini 娘) Overlay
// Dual-canvas WebGL2/2D, 16 idle micro-actions, compact perch mode, lip-sync, drag inertia & squash-stretch, ZH/EN i18n.
(function (root) {
  'use strict';
  let _part_ownerQuota;

  const OVERLAY_VERSION = '1.0.1';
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
  const API_BASE = String(
    BOOT.apiBase ||
    BOOT.sidecarBaseUrl ||
    (BOOT.sidecarPort ? `http://127.0.0.1:${BOOT.sidecarPort}` : '') ||
    root.__GEMINI_CAT_API_BASE__ ||
    ''
  ).replace(/\/+$/, '');
  const API_TOKEN = String(BOOT.apiToken || BOOT.sidecarToken || '').trim();

  let _lastSwallowLogAt = 0;
  function logSwallowed(scope, err) {
    if (!root.__GCP_DEBUG__) return;
    const now = Date.now();
    if (now - _lastSwallowLogAt < 2000) return;
    _lastSwallowLogAt = now;
    try { console.debug(`[gemini-cat:${scope}]`, err); } catch (_ignored) {}
  }

  try { root.__geminiCatOverlay?.dispose?.(); } catch (err) { logSwallowed('disposePrev', err); }
  document.getElementById(HOST_ID)?.remove();

  const MANIFEST = BOOT.manifest || root.GeminiCatRigManifest;
  const postToHost = (payload) => { try { root.__geminiCatHost?.(JSON.stringify(payload)); } catch (err) { logSwallowed('postToHost', err); } };
  if (!MANIFEST) {
    postToHost({ type: 'overlay.status', mounted: false, error: 'Missing rig manifest' });
    return;
  }

  const ATLAS_SRC = BOOT.atlasDataUrl || './gemini-cat-atlas.webp';
  const PROPS = (BOOT.props && typeof BOOT.props === 'object') ? BOOT.props : {};
  const SKINS = (BOOT.skins && typeof BOOT.skins === 'object') ? BOOT.skins : {};
  const INITIAL_STATE = BOOT.initialState || {};
  const INITIAL_EVENT = BOOT.initialEvent || null;
  const INITIAL_SUMMARY = BOOT.todaySummary || { taskCount: 0, totalTokens: 0, totalCostUsd: 0 };
  const INITIAL_STATS = BOOT.initialTypingStats || null;
  const INITIAL_AGENT_STATE = BOOT.initialAgentState || { state: 'idle', conversationId: null, toolName: null, detail: '' };
  const INITIAL_QUOTA = BOOT.initialQuota || {};
  const INITIAL_OWNER_STYLE = BOOT.initialOwnerStyle || null;
  const SHARED_RULES = (BOOT.sharedRules && typeof BOOT.sharedRules === 'object') ? BOOT.sharedRules : {};
  const SKIP_ENTRANCE_BOOT = Boolean(BOOT.skipEntrance);
  const BUNDLE_HASH = BOOT.bundleHash || '';
  const MENU_SPEC = BOOT.menuSpec;
  try { delete root.__GEMINI_CAT_BOOTSTRAP__; } catch (err) { logSwallowed('clearBoot', err); }

  let activeManifest = MANIFEST;
  let activeLayers = MANIFEST.layers || {};
  let activeGeom = MANIFEST.geometry || {};
  let DESK_KB_QUAD = activeGeom.deskKbQuad || [[128, 576], [336, 678], [298, 706], [102, 608]];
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
      id: 4, age: '24', minTokens: 0,
      nameKey: 'stage4Name', headScale: 1.0, torsoScale: 1.0, bodyScale: 1.0, overallScale: 1.0,
      ornament: 'star_ring', poiseFactor: 0.74,
    },
  ];

  const COMPANION_RANKS = [
    { rank: 1, minScore: 0, badge: '✦', zh: '星尘初遇', en: 'Stardust Sprout', accent: '#60a5fa' },
    { rank: 2, minScore: 150_000, badge: '✧', zh: '星辉共振', en: 'Starlight Sync', accent: '#818cf8' },
    { rank: 3, minScore: 600_000, badge: '★', zh: '极光协奏', en: 'Aurora Ensemble', accent: '#a855f7' },
    { rank: 4, minScore: 2_000_000, badge: '❖', zh: '银河星咏', en: 'Galaxy Chanter', accent: '#ec4899' },
    { rank: 5, minScore: 8_000_000, badge: '♕', zh: '苍穹星神', en: 'Celestial Sovereign', accent: '#f59e0b' },
  ];

  function resolveCompanionRank(lifetimeTokens, totalKeystrokes = 0) {
    const tok = Math.max(0, Math.round(Number(lifetimeTokens) || 0));
    const keys = Math.max(0, Math.round(Number(totalKeystrokes) || 0));
    const score = tok + keys * 40;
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
      stage1Name: 'Lv.1 星尘幼猫 (9-10岁)',
      stage2Name: 'Lv.2 星穹少女 (16岁)',
      stage3Name: 'Lv.3 银河星咏 (24岁)',
      stage4Name: 'Lv.4 银河星咏 (成年满阶)',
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
      liveWpm: '⚡ 实时 WPM:',
      peakWpm: '🏆 峰值 WPM:',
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
      pillAsleep: '🌙 晚安休眠中 · 点我唤醒喵',
      pillBrand: '✦ Gemini 娘',
      pillReady: '待命中',
      pillExpand: '展开',
      bugAlert: '! Bug',
      bugBonk: '啪叽!',
      lockedWhisper: '已锁定 · 穿透开启 (Ctrl+Shift+T 解锁)',
      unlockedWhisper: '已解锁 · 可左键拖动，设置菜单或重置按钮可调大小',
      focusOnWhisper: '专注勿扰已开启 · 静默陪伴中 (Ctrl+Shift+D 退出)',
      focusOffWhisper: '专注勿扰已关闭 · 恢复日常互动喵 ✨',
      rankUpWhisper: '{badge} 羁绊晋升 Lv.{rank}「{title}」喵！无衰减永久累计 ✨',
      rankMaxLabel: '已满阶 · 永不衰减',
      rankNextFmt: '距下阶 {pct}% · 零衰减',
      scaleWhisper: '已切换尺寸为 {pct}% 喵 ✨',
      skinAutoWhisper: '已切换随成长切换形态（Lv.1-2 Q版 / Lv.3-4 成年）喵 ✨',
      skinAdultWhisper: '已固定为成年星穹形态喵 ✨ 今天也要优雅写代码~',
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
      stageGrowWhisper: '✨ 成长达成 {name}！本猫变得更可靠啦喵 ♡',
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
      scaleWhisperFmt: '缩放 {pct}% 喵',
    },
    en: {
      stage1Name: 'Lv.1 Stardust Kitten (Age 9-10)',
      stage2Name: 'Lv.2 Starlight Teen (Age 16)',
      stage3Name: 'Lv.3 Celestial Lady (Age 24)',
      stage4Name: 'Lv.4 Galaxy Star-Chanter',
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
      liveWpm: '⚡ Live WPM:',
      peakWpm: '🏆 Peak WPM:',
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
      pillAsleep: '🌙 Sleeping · Tap to wake',
      pillBrand: '✦ Gemini Cat',
      pillReady: 'Standby',
      pillExpand: 'Expand',
      bugAlert: '! Bug',
      bugBonk: 'Bonk!',
      lockedWhisper: 'Locked · Click-through active (Ctrl+Shift+T to unlock)',
      unlockedWhisper: 'Unlocked · Drag to move, resize in Settings or Reset button',
      focusOnWhisper: 'Focus Mode (DND) ON · Quietly keeping company (Ctrl+Shift+D to exit)',
      focusOffWhisper: 'Focus Mode OFF · Daily interactions restored ✨',
      rankUpWhisper: '{badge} Companion Rank Up: Lv.{rank} {title}! Permanent zero-decay progress ✨',
      rankMaxLabel: 'MAX · Zero decay',
      rankNextFmt: '{pct}% to next · Zero decay',
      scaleWhisper: 'Size set to {pct}% nya ✨',
      skinAutoWhisper: 'Switched to Auto form by level (Lv.1-2 Chibi / Lv.3-4 Adult) ✨',
      skinAdultWhisper: 'Locked to Adult form~ Elegant coding mode ✨',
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
      stageGrowWhisper: '✨ Evolved to {name}! Growing stronger beside you ♡',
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
      scaleWhisperFmt: 'Scale {pct}% nya',
    },
  };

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
      '9-10': {
        headpat: [
          '呜喵~ 主人摸头好舒服呀！头顶小呆毛都翘起来啦 ✨',
          '呼噜呼噜~ 被摸摸头感觉今天能多捉十只小鱼干喵 ♡',
          '再多揉两下嘛~ 小幼猫最喜欢主人的掌心温度啦 🐾',
        ],
        bellyPet: [
          '喵呀！！小肚肚超痒的啦… 幼猫肚皮只能轻点挠喵 ( >///< )',
          '呜哇~ 软绵绵的小肚子被发现了！要卷成星尘糯米团子啦 🐾',
          '呼噜~ 主人手好暖，摸着摸着小爪子都要缩起来睡着了喵 ♡',
        ],
        tailPet: [
          '喵呜！尾巴尖痒痒的，别偷偷揪幼猫的小毛球啦 ( >///< )',
          '尾巴摇成小陀螺啦喵~ 主人是不是很喜欢我呀 ✨',
          '呜喵~ 小尾巴自己缠住主人手指了，不许松开哦 🐾',
        ],
        typingBurst: [
          '哇啊！主人键盘哒哒哒飞起来啦，幼猫小爪差点跟不上咯 ✨',
          '好厉害好厉害！本小猫全力晃蝴蝶结给主人加油喵 🎀',
          '噼里啪啦好爽快！灵感星星都从键盘里蹦出来啦喵 🌟',
        ],
        cursorChase: [
          '盯——发光小箭头别跑！幼猫超级大飞扑来啦 🐾',
          '抓到你啦小光点！看我用星尘肉垫按住它喵 ✨',
          '咻咻咻~ 鼠标跑得越快本小猫越兴奋呀！',
        ],
        composerRoam: [
          '嘿咻！本小猫爬上来叼走这个词啦，看起来超厉害的喵 ✨',
          '哇~ 这句话写得亮晶晶的！捧在手里仔细瞧一瞧喵 🐾',
          '呜喵！幼猫巡逻队在输入框里发现一颗大星星词啦 ♡',
        ],
        cuteFists: [
          '喵呜~ 双拳举高高！这样是不是超级可爱呀 (^ω^)♡',
          '咕噜噜~ 握起小猫拳给主人发射十万伏特萌力喵 ✨',
          '看本幼猫的招牌双拳撒娇！主人今天也要元气满满哦 🐾',
        ],
        mouseReact: [
          '呀！桌上的小鼠标嗖一下飞过去啦，本猫手腕也跟着咻咻动 ✨',
          '点点点~ 看到主人鼠标闪闪发光，小爪子也想一起点喵 🐾',
          '哇哦，这记大甩尾好帅！小星鼠差点滑出星图垫啦~',
        ],
        taskComplete: [
          '耶！完成啦喵~ 本轮用了 {tokens} Token（{dur}），主人最棒了 ✨',
          '叮咚！{tokens} Token 顺利跑完（耗时 {dur}），快夸夸小幼猫嘛 ♡',
          '哇呼~ {dur} 就搞定啦（{tokens} Token），本猫鼓掌拍拍爪 🐾',
        ],
        idleStretch: [
          '哈欠~ 幼猫要伸个大大大懒腰，骨头咯吱咯吱变长啦 ☀️',
          '咪呜~ 举高前爪伸直直！充完电又是活力小星星 ✨',
          '呼噜~ 软乎乎地舒展一圈，小蝴蝶结都在晃呢 🎀',
        ],
        idleRadar: [
          '哔哔！小猫耳雷达转起来啦~ 侦测到主人周围有灵感电波 ✦',
          '左耳听听、右耳听听~ 附近好像藏着好玩的新想法喵！',
          '竖起毛茸茸小雷达！全频道接收主人的心愿中 ✨',
        ],
        idleDoze: [
          '呼… 趴在桌边眯一小会会儿… 绝对没有睡懒觉喵 🌙',
          '咪呜… 键盘边暖烘烘的，小幼猫先打个小呼噜 💤',
          'Zzz… 梦里全是会发光的星尘小鱼干喵… 🐟',
        ],
        incompleteLead: [
          '小本本记好啦，还剩这几处要改 🐾',
          '先把这几件改好就发小星星 ✨',
          '还有待改小任务亮着灯喵~',
        ],
      },
      '16': {
        headpat: [
          '嘿嘿~ 十六岁的星穹少女才没有特别期待摸头呢… 好吧多摸两下 ✨',
          '唔喵… 头发被揉乱啦，不过是主人的话就原谅你咯 ♡',
          '星晶发夹在跟着发光呢~ 谢谢主人的摸头能量补给 ✦',
        ],
        bellyPet: [
          '喂喂！突然摸肚皮太犯规了吧… 只准轻一点哦 ( >///< )',
          '呜喵~ 十六岁少女的制服腰线很敏感的啦，别闹~ ✨',
          '好、好吧… 看在你写代码这么认真的份上让你靠一会儿 ♡',
        ],
        tailPet: [
          '呀！尾巴尖不能随便乱抓啦，会炸成蒲公英的喵 ( >///< )',
          '哼~ 偷摸星穹尾巴是想转移注意力偷懒吗？本猫盯着你呢 ✨',
          '呼噜… 尾巴悄悄搭在手腕上，不算主动撒娇哦 🐾',
        ],
        typingBurst: [
          '哇哦~ 这手速可以啊！本少女也切换到高速伴奏模式 ✨',
          '哒哒哒节奏超带感！看我双爪跟上你的思路节拍 ✦',
          '火力全开喵~ 今天的灵感简直像流星雨一样停不下来！',
        ],
        cursorChase: [
          '盯上那个光标了！看我这记星穹瞬步飞扑 🐾',
          '别想从我眼皮底下溜走~ 抓到了算我赢哦 ✨',
          '晃来晃去好挑衅呀，本猫娘一定要按住这颗光点！',
        ],
        composerRoam: [
          '顺着输入框爬上来啦~ 这词写得挺有想法嘛，借我端详两秒 ✨',
          '看本猫精准锁定目标词！踩着字行稳稳把它捧起来咯 ✦',
          '嘿嘿，偷偷摘下你写的关键词欣赏一下~ 思路超清晰呢 ♡',
        ],
        cuteFists: [
          '才、才不是刻意卖萌呢！双拳握紧只是在给你加油啦 (^ω^)♡',
          '哼哼~ 十六岁限定双拳应援模式启动！心动了没呀 ✨',
          '看招！星光双拳蓄满元气，陪主人把今天的目标一口气拿下 🐾',
        ],
        mouseReact: [
          '鼠标滑得飞快呢~ 我的右手也跟着桌上的星鼠一起冲刺中 ✨',
          '咔哒咔哒~ 每次点击星鼠都在替你打节拍哦 ✦',
          '这波操作行云流水！桌角小鼠标都快冒出星火花啦~',
        ],
        taskComplete: [
          '完美收工~ 本轮消耗 {tokens} Token（耗时 {dur}），配合得超默契 ✨',
          '搞定啦！{tokens} Token 轻松拿下（{dur}），接下来继续冲吗？✦',
          '哒哒~ 历时 {dur}、{tokens} Token 达成目标，本猫娘给你打满分 ♡',
        ],
        idleStretch: [
          '呼~ 舒展一下肩颈！连少女猫猫也要保持体态舒畅呀 ☀️',
          '伸个星穹大懒腰~ 主人也顺便活动下肩膀嘛 ✨',
          '稍微拉开筋骨，下一波编码冲刺准备就绪！✦',
        ],
        idleRadar: [
          '星晶耳尖雷达扫描中~ 捕捉到前方有绝妙设计方案 ✦',
          '嘘… 听见了吗？代码里好像有灵感信号在闪烁哦 ✨',
          '左顾右盼侦察一圈，工作区一切风平浪静~',
        ],
        idleDoze: [
          '呼… 只是闭目养神三秒钟… 才没有真的打盹呢 🌙',
          '午后稍微靠在桌边充个电，叫我一声就立刻上线 💤',
          '唔… 星光有点暖，稍微小憩一下下就好…',
        ],
        incompleteLead: [
          '这几处还没改完，先顺手清掉吧 ✨',
          '重点待改清单在这，一项项来 ✦',
          '还差下面这几处收尾哦~',
        ],
      },
      '24': {
        headpat: [
          '呵呵，无论长多大，被你这样温柔摸头还是会觉得安心呢 ♡',
          '辛苦啦。慢慢顺着发丝休息一下吧，我会一直陪在你身旁的 ✨',
          '呼噜~ 连心跳都跟着你的掌心节奏平缓下来了呢 ✦',
        ],
        bellyPet: [
          '唔… 都二十四岁了还这样闹我，真是拿你没办法呀 ♡',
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
          '二十四岁的猫娘也是会用小拳拳给你打气的呀 (^ω^)✨',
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
      '9-10': {
        headpat: [
          'Meow~ Headpats feel super cozy! My little ahoge is bouncing with joy ✨',
          'Purr purr~ Getting patted gives me enough energy to catch ten starry fish ♡',
          'More pats please~ This little kitten loves how warm your hand feels 🐾',
        ],
        bellyPet: [
          'Mew!! My tummy is super ticklish... gentle scratches only please ( >///< )',
          'Whoa~ You found the fluffy belly zone! Turning into a stardust mochi ball 🐾',
          'Purr... Your hand is so warm my tiny paws want to curl right up ♡',
        ],
        tailPet: [
          'Nyaa! The tail tip is extra ticklish, don’t tease the kitten fluff ( >///< )',
          'My tail is spinning like a happy propeller~ Do you like me that much? ✨',
          'Mew~ My tail wrapped around your finger all by itself, no letting go 🐾',
        ],
        typingBurst: [
          'Whoa! Your keyboard is flying click-clack, my tiny paws can barely keep up ✨',
          'Awesome speed!! Waving my pastel bows as hard as I can to cheer you on 🎀',
          'Tap tap tap! Starlight sparks are popping straight out of the keycaps 🌟',
        ],
        cursorChase: [
          'Locked on! Glowing little arrow, watch out for the kitten pounce 🐾',
          'Gotcha, sparkly dot! Pinning it right down with my starry paw pads ✨',
          'Zoom zoom~ The faster that cursor darts, the more excited I get!',
        ],
        composerRoam: [
          'Hup! Climbed right up and plucked this shiny word from your box ✨',
          'Ooh~ Look how bright this word is! Holding it tight to admire it 🐾',
          'Mew! Kitten patrol spotted a super cool star-word in the prompt ♡',
        ],
        cuteFists: [
          'Meow~ Both paws up! Is this dual-fist pose super cute or what? (^ω^)♡',
          'Purr~ Charging 100% kitten-fist cuteness beam straight to you ✨',
          'Look at my signature kitty fists! Let us have a bright happy day 🐾',
        ],
        mouseReact: [
          'Zoom! Your pointer flew across the screen and my little desk mouse zipped too ✨',
          'Click click~ Every sparkle on your mouse makes my paws want to tap along 🐾',
          'Whoa, slick flick! My starry wireless mouse nearly skated off its constellation pad~',
        ],
        taskComplete: [
          'Yay! All done~ Used {tokens} Token in {dur}, you are amazing ✨',
          'Ding dong! {tokens} Token wrapped in {dur} — praise this helpful kitten ♡',
          'Woohoo~ Finished in {dur} ({tokens} Token)! Clapping both little paws 🐾',
        ],
        idleStretch: [
          'Yawn~ Big kitten stretch! Reaching paws high so I grow tall and strong ☀️',
          'Mew~ Stretching straight out to recharge all my stardust batteries ✨',
          'Purr~ Loosening up with a big cozy wiggle of my pastel ribbons 🎀',
        ],
        idleRadar: [
          'Beep beep! Kitten ear radar spinning—detecting bright idea waves nearby ✦',
          'Left ear listen, right ear listen~ Sounds like fun code is brewing!',
          'Fluffy radar ears upright! Tuning into every wish you type ✨',
        ],
        idleDoze: [
          'Mmf... Resting my eyes by the desk for one tiny second... totally awake 🌙',
          'Mew... Keyboard edge is so warm, drifting into a tiny kitten purr 💤',
          'Zzz... Dreaming of sparkling golden dried fishies... 🐟',
        ],
        incompleteLead: [
          'Still a few spots to tweak together 🐾',
          'Let us wrap these edits for a gold star ✨',
          'Keeping the next fixes pinned here~',
        ],
      },
      '16': {
        headpat: [
          'Hmph~ A sixteen-year-old starlight catgirl wasn’t waiting for pats... okay, two more ✨',
          'Mew... You’re ruffling my hair, though since it’s you I’ll allow it ♡',
          'My crystal star clips are glowing brighter from your headpat energy ✦',
        ],
        bellyPet: [
          'Hey! Sudden belly rubs are totally unfair... keep it gentle okay? ( >///< )',
          'Nyaa~ My ribbon waist is super sensitive, stop teasing~ ✨',
          'F-fine... Since you’ve been coding hard, you get a tiny pass ♡',
        ],
        tailPet: [
          'Eep! Don’t grab the tail tip out of nowhere, it’ll puff right up ( >///< )',
          'Trying to distract yourself with my starry tail? I’m still watching you code ✨',
          'Purr... My tail curling by your wrist is purely accidental, got it? 🐾',
        ],
        typingBurst: [
          'Whoa, nice cadence! Switching into high-tempo rhythm mode right beside you ✨',
          'That tap rhythm is crisp! Matching your momentum key for key ✦',
          'Full throttle~ Today’s ideas are pouring down like a meteor shower!',
        ],
        cursorChase: [
          'Target acquired! Watch this swift starlight dash pounce 🐾',
          'Not getting away under my watch~ Caught it fair and square ✨',
          'Zipping around like a challenge? Bet I can pin that pointer down!',
        ],
        composerRoam: [
          'Climbed up the prompt box~ Nice word choice, borrowing it for a quick look ✨',
          'Stepping right across the lines to pick up your key phrase cleanly ✦',
          'Heh, holding up your own word like a shiny clue — super clear direction ♡',
        ],
        cuteFists: [
          'I-I’m not trying to act cute on purpose! Just cheering with both fists (^ω^)♡',
          'Hmph~ Age-16 signature twin-fist cheer unlocked! Cute enough for you? ✨',
          'Dual fists charged with starlight — let’s crush today’s goals together 🐾',
        ],
        mouseReact: [
          'Quick cursor flick~ My right hand and starry desk mouse glided along too ✨',
          'Click click~ The desk mouse flashes a tiny star beat on every press ✦',
          'Smooth sweep! You nearly sent my constellation mouse gliding across the pad~',
        ],
        taskComplete: [
          'Clean finish~ {tokens} Token in {dur}, awesome teamwork today ✨',
          'Locked in! {tokens} Token wrapped in {dur} — ready for the next sprint? ✦',
          'Ta-da~ {dur} & {tokens} Token well spent. Giving you a solid 10/10 ♡',
        ],
        idleStretch: [
          'Phew~ Rolling my shoulders! Even teen catgirls need good posture ☀️',
          'Big starlight stretch~ Roll your shoulders back with me for a sec ✨',
          'Loosening up before our next coding sprint! ✦',
        ],
        idleRadar: [
          'Crystal ear radar sweeping~ Picking up a clever architecture idea ahead ✦',
          'Shh... Hear that? Feels like fresh inspiration humming in the air ✨',
          'Quick horizon scan complete — workspace is calm and clear~',
        ],
        idleDoze: [
          'Mmf... Just resting my eyes for three seconds... definitely not napping 🌙',
          'Recharging quietly by the desk edge — call me anytime and I’m right back 💤',
          'Mmm... Afternoon light feels cozy enough for a brief power-blink...',
        ],
        incompleteLead: [
          'Quick edits left — sorted by priority ✦',
          'Let us clear these tweaks next ✨',
          'A few open fixes waiting here~',
        ],
      },
      '24': {
        headpat: [
          'Hehe, no matter how grown up I get, your gentle headpats still bring calm ♡',
          'You’ve worked hard. Rest your hand here a moment — I’m right beside you ✨',
          'Purr... Even my breathing slows to match your quiet pace ✦',
        ],
        bellyPet: [
          'Mmf... Still teasing me like this at twenty-four? Truly helpless with you ♡',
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
          'Even at twenty-four, may I spoil you with a gentle twin-fist cheer? ♡',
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
    if (!force && now - cachedLocaleAt < 650) return cachedLocale;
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
        if (++scanned >= 96) break;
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
    const isAdultSkin = (activeManifest?.skin || state.skin) === 'grown-adult';
    const rawAge = (typeof sim !== 'undefined' && sim?.milestone?.age) || '9-10';
    const age = isAdultSkin && rawAge === '9-10' ? '16' : rawAge;
    const pool = AGE_ACTION_QUOTES[loc]?.[age]?.[action]
      || AGE_ACTION_QUOTES[loc]?.['9-10']?.[action]
      || AGE_ACTION_QUOTES.zh['9-10'][action]
      || [];
    const chosen = pickNextQuote(`${loc}:${age}:${action}`, pool);
    return String(chosen).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  }

  const KEY_ROWS_21 = [
    [['Escape', 'Esc', 1], ['KeyQ', 'Q', 1], ['KeyW', 'W', 1], ['KeyE', 'E', 1], ['KeyR', 'R', 1], ['Backspace', '⌫', 1, 'right']],
    [['Tab', 'Tab', 1], ['KeyA', 'A', 1], ['KeyS', 'S', 1], ['KeyD', 'D', 1], ['KeyF', 'F', 1], ['Enter', '↵', 1, 'right']],
    [['ShiftLeft', 'Shift', 1], ['KeyZ', 'Z', 1], ['KeyX', 'X', 1], ['KeyC', 'C', 1], ['KeyV', 'V', 1], ['Slash', '/', 1, 'right']],
    [['ControlLeft', 'Ctrl', 1.35], ['AltLeft', 'Alt', 1.1], ['Space', 'Space', 3.55, 'space']],
  ].map((row) => row.map(([code, label, span, side = 'left']) => ({ code, label, span, side })));

  const DESK_KEYS = [
    [0.072, 0.885, 0.02, 0.16, [['Escape', 'Esc', 1.0, 'left'], ['Digit1', '1', 1, 'left'], ['Digit2', '2', 1, 'left'], ['Digit3', '3', 1, 'left'], ['Digit4', '4', 1, 'left'], ['Digit5', '5', 1, 'left'], ['Digit6', '6', 1, 'right'], ['Digit7', '7', 1, 'right'], ['Digit8', '8', 1, 'right'], ['Digit9', '9', 1, 'right'], ['Digit0', '0', 1, 'right'], ['Backspace', '⌫', 1.5, 'right']]],
    [0.072, 0.895, 0.21, 0.16, [['Tab', 'Tab', 1.25, 'left'], ['KeyQ', 'Q', 1, 'left'], ['KeyW', 'W', 1, 'left'], ['KeyE', 'E', 1, 'left'], ['KeyR', 'R', 1, 'left'], ['KeyT', 'T', 1, 'left'], ['KeyY', 'Y', 1, 'right'], ['KeyU', 'U', 1, 'right'], ['KeyI', 'I', 1, 'right'], ['KeyO', 'O', 1, 'right'], ['KeyP', 'P', 1, 'right']]],
    [0.165, 0.805, 0.41, 0.16, [['KeyA', 'A', 1, 'left'], ['KeyS', 'S', 1, 'left'], ['KeyD', 'D', 1, 'left'], ['KeyF', 'F', 1, 'left'], ['KeyG', 'G', 1, 'left'], ['KeyH', 'H', 1, 'right'], ['KeyJ', 'J', 1, 'right'], ['KeyK', 'K', 1, 'right'], ['KeyL', 'L', 1, 'right'], ['Enter', '↵', 1.85, 'right']]],
    [0.072, 0.815, 0.61, 0.16, [['ShiftLeft', 'Shift', 1.8, 'left'], ['KeyZ', 'Z', 1, 'left'], ['KeyX', 'X', 1, 'left'], ['KeyC', 'C', 1, 'left'], ['KeyV', 'V', 1, 'left'], ['KeyB', 'B', 1, 'left'], ['KeyN', 'N', 1, 'right'], ['KeyM', 'M', 1, 'right'], ['Slash', '/', 1.1, 'right']]],
    [0.072, 0.635, 0.80, 0.16, [['ControlLeft', 'Ctrl', 1.25, 'left'], ['AltLeft', 'Alt', 1.75, 'left'], ['Space', 'Space', 4.1, 'space']]],
  ].flatMap(([uStart, uSpan, v, vh, items]) => {
    const scaleU = uSpan / items.reduce((acc, it) => acc + it[2], 0);
    let cursor = uStart;
    return items.map(([code, label, span, side]) => {
      const uw = span * scaleU;
      const item = { code, label, span, side, u: cursor, v, uw: uw * 0.88, vh };
      cursor += uw;
      return item;
    });
  });
  const DESK_KEY_BY_CODE = new Map(DESK_KEYS.map((k) => [k.code, k]));
  const KEY_FINGER_MAP = {
    Space: { side: 'space', finger: 0 },
    AltLeft: { side: 'left', finger: 0 },
    Digit4: { side: 'left', finger: 1 }, Digit5: { side: 'left', finger: 1 }, KeyR: { side: 'left', finger: 1 }, KeyT: { side: 'left', finger: 1 },
    KeyF: { side: 'left', finger: 1 }, KeyG: { side: 'left', finger: 1 }, KeyV: { side: 'left', finger: 1 }, KeyB: { side: 'left', finger: 1 },
    Digit3: { side: 'left', finger: 2 }, KeyE: { side: 'left', finger: 2 }, KeyD: { side: 'left', finger: 2 }, KeyC: { side: 'left', finger: 2 },
    Digit2: { side: 'left', finger: 3 }, KeyW: { side: 'left', finger: 3 }, KeyS: { side: 'left', finger: 3 }, KeyX: { side: 'left', finger: 3 },
    Escape: { side: 'left', finger: 4 }, Digit1: { side: 'left', finger: 4 }, Tab: { side: 'left', finger: 4 }, KeyQ: { side: 'left', finger: 4 },
    KeyA: { side: 'left', finger: 4 }, ShiftLeft: { side: 'left', finger: 4 }, KeyZ: { side: 'left', finger: 4 }, ControlLeft: { side: 'left', finger: 4 },
    Digit6: { side: 'right', finger: 1 }, Digit7: { side: 'right', finger: 1 }, KeyY: { side: 'right', finger: 1 }, KeyU: { side: 'right', finger: 1 },
    KeyH: { side: 'right', finger: 1 }, KeyJ: { side: 'right', finger: 1 }, KeyN: { side: 'right', finger: 1 }, KeyM: { side: 'right', finger: 1 },
    Digit8: { side: 'right', finger: 2 }, KeyI: { side: 'right', finger: 2 }, KeyK: { side: 'right', finger: 2 },
    Digit9: { side: 'right', finger: 3 }, KeyO: { side: 'right', finger: 3 }, KeyL: { side: 'right', finger: 3 },
    Digit0: { side: 'right', finger: 4 }, Backspace: { side: 'right', finger: 4 }, KeyP: { side: 'right', finger: 4 }, Enter: { side: 'right', finger: 4 }, Slash: { side: 'right', finger: 4 },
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
      ' ': '空格', Space: '空格', Enter: '回车 ↵', Backspace: '退格 ⌫',
      Tab: 'Tab ⇥', Escape: 'Esc', ShiftLeft: 'Shift', ControlLeft: 'Ctrl', AltLeft: 'Alt', Slash: '/',
    },
    en: {
      ' ': 'Space', Space: 'Space', Enter: 'Enter ↵', Backspace: 'Back ⌫',
      Tab: 'Tab ⇥', Escape: 'Esc', ShiftLeft: 'Shift', ControlLeft: 'Ctrl', AltLeft: 'Alt', Slash: '/',
    },
  };

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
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

  const IDLE_MICRO_ACTIONS = [
    { id: 'stretch_yawn', dur: 3.8, perchOk: true, labelZh: '伸懒腰打哈欠', labelEn: 'Stretch & Yawn', quoteKey: 'idleStretch', times: ['morning', 'afternoon'], scenes: ['casual', 'comfort'] },
    { id: 'ear_radar', dur: 3.4, perchOk: true, labelZh: '猫耳雷达扫描', labelEn: 'Ear Radar Scan', quoteKey: 'idleRadar', times: ['morning', 'afternoon', 'evening'], scenes: ['academic', 'turbo'] },
    { id: 'desk_doze', dur: 4.4, perchOk: true, labelZh: '桌边浅眠打盹', labelEn: 'Cozy Doze', quoteKey: 'idleDoze', times: ['afternoon', 'late_night'], scenes: ['night', 'comfort'] },
    { id: 'sip_milk_tea', dur: 4.2, perchOk: true, labelZh: '喝口星光奶茶', labelEn: 'Sip Milk Tea', zh: '咕嘟咕嘟~ 温热星光芋泥奶茶真好喝喵 🧋✨', en: 'Sip sip~ Warm starry taro milk tea tastes heavenly 🧋✨', times: ['afternoon', 'evening'], scenes: ['comfort', 'casual'] },
    { id: 'groom_paw', dur: 3.6, perchOk: true, labelZh: '舔舔小肉垫', labelEn: 'Groom Paw', zh: '舔舔爪背整理一下软毛~ 保持满分可爱度 🐾', en: 'Grooming my paw neatly—gotta stay spotless and cute 🐾', times: ['morning', 'afternoon'], scenes: ['casual'] },
    { id: 'play_tail', dur: 3.8, perchOk: true, labelZh: '逗逗自家尾巴', labelEn: 'Play With Tail', zh: '唔… 这条毛茸茸星空尾巴自己晃起来了喵！别跑~', en: 'Hup! My fluffy starry tail has a mind of its own—gotcha!', times: ['morning', 'evening'], scenes: ['casual', 'turbo'] },
    { id: 'catch_star', dur: 3.8, perchOk: true, labelZh: '扑抓流浪星晶', labelEn: 'Catch Crystal Star', zh: '咻——抓到一颗溜过桌面上的迷路小星星啦 ✦', en: 'Swish—caught a wandering star crystal mid-air ✦', times: ['evening', 'late_night'], scenes: ['casual', 'academic'] },
    { id: 'chin_rest', dur: 4.2, perchOk: true, labelZh: '单手托腮思考', labelEn: 'Chin Rest Think', zh: '嗯……单手托腮陪主人一起琢磨这段逻辑喵 ✦', en: 'Hmm... resting my chin while thinking through this with you ✦', times: ['morning', 'afternoon', 'evening'], scenes: ['academic', 'casual'] },
    { id: 'look_around', dur: 3.6, perchOk: true, labelZh: '好奇左顾右盼', labelEn: 'Curious Look Around', zh: '左瞧瞧、右看看~ 工作区今天也很安全宁静呢 ✨', en: 'Peeking left, peeking right~ Everything looks peaceful today ✨', times: ['morning', 'afternoon'], scenes: ['casual', 'academic'] },
    { id: 'shift_posture', dur: 2.8, perchOk: true, labelZh: '软乎扭扭换姿', labelEn: 'Shift Posture', zh: '扭扭身子换个舒服姿态~ 弹性满格准备就绪 🎀', en: 'Wiggling into a comfier perch—bouncy and ready 🎀', times: ['morning', 'afternoon', 'evening'], scenes: ['casual', 'turbo'] },
    { id: 'count_stars', dur: 4.0, perchOk: true, labelZh: '抬头数数星星', labelEn: 'Count Stars', zh: '一颗星、两颗星、三颗星… 主人的代码比星河还亮呢 🌟', en: 'One star, two stars, three stars... your code shines brighter 🌟', times: ['evening', 'late_night'], scenes: ['night', 'casual'] },
    { id: 'peek_master', dur: 3.6, perchOk: true, labelZh: '歪头眨眼偷瞄', labelEn: 'Playful Wink Peek', zh: '悄悄歪头眨眼偷瞄主人一眼~ 有没有认真写代码呀 (ゝ∀･)♡', en: 'Leaning in with a sneaky wink~ Staying focused over there? (ゝ∀･)♡', times: ['morning', 'afternoon', 'evening'], scenes: ['casual', 'comfort'] },
    { id: 'wipe_keyboard', dur: 3.6, perchOk: false, labelZh: '拂拭键盘灰尘', labelEn: 'Wipe Keyboard', zh: '沙沙沙~ 用软绵袖口替主人擦亮每颗星光键帽 ✨', en: 'Brush brush~ Polishing every starry keycap with my soft cuff ✨', times: ['morning', 'afternoon'], scenes: ['academic', 'casual'] },
    { id: 'warm_paws', dur: 3.8, perchOk: true, labelZh: '捧手哈气暖爪', labelEn: 'Warm Both Paws', zh: '呼——把双爪合在颊边暖烘烘地捂一捂好舒服 ♡', en: 'Puff~ Warming both little hands near my cheeks feels so cozy ♡', times: ['morning', 'late_night'], scenes: ['night', 'comfort'] },
    { id: 'music_bob', dur: 4.2, perchOk: true, labelZh: '轻快哼歌晃脑', labelEn: 'Music Rhythm Bob', zh: '啦啦啦~ 伴着敲键节拍晃起小脑袋和耳朵 ♪✨', en: 'La la la~ Bobbing my head and ears to a happy coding beat ♪✨', times: ['afternoon', 'evening'], scenes: ['turbo', 'casual'] },
    { id: 'double_blink_daze', dur: 3.2, perchOk: true, labelZh: '迷糊连眨发呆', labelEn: 'Double-Blink Daze', zh: '眨眨… 再眨眨… 突然在星光里发了一秒钟甜梦呆 💫', en: 'Blink blink... drifting in a tiny daydream for one cozy second 💫', times: ['afternoon', 'late_night'], scenes: ['night', 'comfort'] },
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
    const hr = Number.isFinite(o.localHour) ? o.localHour : new Date().getHours();
    if (ev && typeof ev === 'object') {
      const m = String(ev.rawModelName || ev.modelName || '').toLowerCase();
      const tot = Math.max(Number(ev.totalTokens) || 0, (Number(ev.inputTokens) || 0) + (Number(ev.cacheReadTokens) || 0) + (Number(ev.outputTokens) || 0));
      const dur = Number(ev.durationMs) || 0;
      if (o.recentCompleteSec != null && o.recentCompleteSec <= 25 && ((Number(ev.totalCostUsd) || 0) >= 0.15 || dur >= 120000)) return 'comfort';
      if (/(?<![a-z0-9])(xhigh|pro|opus|thinking|reason(?:ing|er)?)(?![a-z0-9])/.test(m) || tot >= 80000 || dur >= 45000) return 'academic';
      if ((o.keysPer5s || 0) >= 12 || /(?<![a-z0-9])(flash|mini)(?![a-z0-9])/.test(m)) return 'turbo';
    } else if ((o.keysPer5s || 0) >= 12) return 'turbo';
    return hr >= 23 || hr < 5 || (o.idleSec || 0) >= 28 ? 'night' : 'casual';
  }

  function bilerpQuad(q, u, v) {
    const tx = lerp(q[0][0], q[1][0], u), ty = lerp(q[0][1], q[1][1], u);
    const bx = lerp(q[3][0], q[2][0], u), by = lerp(q[3][1], q[2][1], u);
    return [lerp(tx, bx, v), lerp(ty, by, v)];
  }
  function normalizeEventCode(raw, key) {
    const alias = { ShiftRight: 'ShiftLeft', ControlRight: 'ControlLeft', AltRight: 'AltLeft', NumpadEnter: 'Enter' };
    if (DESK_KEY_BY_CODE.has(raw)) return raw;
    if (alias[raw]) return alias[raw];
    const k = String(key || '').toUpperCase();
    if (k.length === 1 && k >= 'A' && k <= 'Z') return 'Key' + k;
    if (k.length === 1 && k >= '0' && k <= '9') return 'Digit' + k;
    return key === ' ' ? 'Space' : key === '/' ? 'Slash' : '';
  }

  // Light Celestial Starry Shadow DOM UI
  hostEl = document.createElement('div');
  hostEl.id = HOST_ID;
  hostEl.style.cssText = 'position:fixed;right:16px;bottom:10px;z-index:2147483000;pointer-events:none;user-select:none;-webkit-user-select:none;background:transparent;';
  const shadow = hostEl.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    :host{all:initial;color-scheme:light;font-family:"Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif;--lg-sheen:radial-gradient(120% 58% at 50% -18%,rgba(255,255,255,.58) 0%,rgba(255,255,255,.16) 48%,rgba(255,255,255,0) 76%);--lg-bg:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.72),rgba(244,248,255,.52) 52%,rgba(255,250,255,.62));--lg-bg-strong:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.80),rgba(244,248,255,.62) 54%,rgba(255,250,255,.70));--lg-blur:blur(24px) saturate(200%) brightness(1.05);--lg-border:1px solid rgba(255,255,255,.78);--lg-shadow:0 14px 36px rgba(15,23,42,.18),0 2px 8px rgba(15,23,42,.08),0 0 0 0.5px rgba(15,23,42,.10),inset 0 1.5px 0 rgba(255,255,255,.95),inset 0 -1px 0 rgba(255,255,255,.42),inset 1px 0 0 rgba(255,255,255,.55);--lg-shadow-sm:0 6px 18px rgba(15,23,42,.13),0 1px 3px rgba(15,23,42,.07),0 0 0 0.5px rgba(15,23,42,.09),inset 0 1.25px 0 rgba(255,255,255,.92),inset 0 -0.8px 0 rgba(255,255,255,.38),inset 0.8px 0 0 rgba(255,255,255,.50);--lg-ink:#0f172a;--lg-ink-soft:rgba(15,23,42,.72);--lg-pill-hover:rgba(255,255,255,.64);--lg-divider:rgba(15,23,42,.09)}
    .gcp-root{position:relative;display:block;box-sizing:border-box;pointer-events:none;color:var(--lg-ink)}
    .gcp-stats-pop{position:absolute;right:calc(100% + 12px);bottom:0;width:min(296px,calc(100vw - 24px));max-width:calc(100vw - 24px);max-height:calc(100vh - 36px);overflow-y:auto;margin:0;z-index:26;pointer-events:auto;display:none}
    .gcp-stats-pop.is-above{right:0;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px))}
    .gcp-stats-pop.is-on{display:block}
    .gcp-scard{position:relative;background:var(--lg-bg-strong);border:var(--lg-border);border-radius:18px;color:var(--lg-ink);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);padding:11px 13px}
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
    .gcp-srank{display:flex;flex-direction:column;gap:4px;max-height:168px;overflow-y:auto;padding-right:2px}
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
    .gcp-gl-canvas{display:block;position:relative;z-index:1;background:transparent;pointer-events:none}
    .gcp-fx-canvas,.gcp-canvas{position:absolute;inset:0;z-index:2;display:block;background:transparent;cursor:grab;pointer-events:auto}.gcp-canvas.is-drag{cursor:grabbing}
    .gcp-reach-canvas{position:absolute;z-index:4;display:none;pointer-events:none;background:transparent}

    .gcp-top-rail{position:absolute;bottom:100%;padding-bottom:4px;left:auto;right:-8px;width:max(100%,min(344px,calc(100vw - 24px)));z-index:18;display:flex;flex-direction:column;align-items:stretch;justify-content:flex-end;gap:3px;pointer-events:none;min-height:26px}
    .gcp-top-rail.is-inside{width:auto;bottom:auto;top:4px;left:4px;right:4px;padding-bottom:0}
    .gcp-rail-row1{position:relative;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:3px 4px;min-height:24px;width:100%;pointer-events:none}
    .gcp-rail-left{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:3px 4px;min-width:0;max-width:100%;flex:0 1 auto;overflow:visible;pointer-events:none}
    .gcp-rail-right{position:relative;display:none;align-items:center;gap:3px;flex-shrink:0;opacity:0;pointer-events:none;transition:opacity 180ms ease}
    .gcp-rail-right::after{content:'';position:absolute;inset:-4px 0 -10px -4px;z-index:-1}
    .gcp-root:hover .gcp-rail-row1,.gcp-root:focus-within .gcp-rail-row1{justify-content:center}
    .gcp-root:hover .gcp-rail-right,.gcp-root:focus-within .gcp-rail-right,.gcp-rail-right.is-open{display:inline-flex;opacity:1;pointer-events:auto}
    .gcp-root.is-lock .gcp-rail-row1{justify-content:center!important}
    .gcp-root.is-lock .gcp-rail-right{display:none!important}
    .gcp-star-stats-btn,.gcp-reset-btn{width:24px;height:24px;padding:0;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:12.5px;line-height:1;display:inline-flex;align-items:center;justify-content:center;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);opacity:1;cursor:pointer;pointer-events:auto;transition:opacity 160ms ease,transform 160ms ease,background 160ms ease,color 160ms ease,box-shadow 160ms ease;font-family:inherit}
    .gcp-star-stats-btn:hover,.gcp-reset-btn:hover{opacity:1;transform:scale(1.06);background:var(--lg-sheen),rgba(255,255,255,.86);box-shadow:var(--lg-shadow)}
    .gcp-star-stats-btn.is-on{opacity:1;color:#b45309;border-color:rgba(255,255,255,.88);background:var(--lg-sheen),linear-gradient(145deg,rgba(255,251,235,.86),rgba(254,243,199,.68));box-shadow:var(--lg-shadow-sm)}
    .gcp-reset-btn{color:rgba(15,23,42,.86);font-weight:800}

    .gcp-wpm-pill{padding:3px 10px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11.5px;font-weight:800;letter-spacing:.2px;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);pointer-events:none;display:none;white-space:nowrap}
    .gcp-wpm-pill.is-on{display:inline-flex;align-items:center;gap:4px}
    .gcp-wpm-row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px;padding:5px 10px;border-radius:10px;background:rgba(255,255,255,.48);border:1px solid rgba(255,255,255,.68);font-size:11.5px;font-weight:600;color:var(--lg-ink-soft);box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.78)}
    .gcp-wpm-item strong{font-family:Consolas,ui-monospace,monospace;font-size:12.5px;font-weight:800;color:var(--lg-ink)}
    .gcp-rank-row{display:flex;flex-direction:column;gap:4px;margin-top:6px;padding:6px 10px;border-radius:10px;background:rgba(255,255,255,.52);border:1px solid rgba(255,255,255,.72);font-size:11.5px;color:var(--lg-ink);box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.80)}
    .gcp-rank-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
    .gcp-rank-title{font-weight:700}
    .gcp-rank-sub{font-size:10.5px;color:var(--lg-ink-soft);font-weight:600}
    .gcp-rank-track{height:5px;border-radius:999px;background:rgba(15,23,42,.08);overflow:hidden}
    .gcp-rank-fill{height:100%;border-radius:999px;transition:width 240ms ease}

    .gcp-whisper{position:absolute;bottom:calc(100% + var(--gcp-rail-h, 52px) + var(--gcp-above-hud, 0px));right:12px;margin:0;z-index:20;width:max-content;max-width:min(272px,calc(100vw - 36px));box-sizing:border-box;padding:8px 14px;border-radius:18px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:13px;font-weight:600;line-height:1.42;white-space:normal;word-break:break-word;text-wrap:pretty;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);pointer-events:none;display:none}
    .gcp-whisper.is-on{display:block}
    .gcp-whisper.is-side-right{bottom:auto;top:10px;left:calc(100% + 10px);right:auto}
    .gcp-whisper.is-side-left{bottom:auto;top:10px;right:calc(100% + 10px);left:auto}
    .gcp-whisper.is-below{bottom:auto;top:calc(100% + 8px);right:12px}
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

    .gcp-roam-wrap{position:fixed;left:0;top:0;width:${ROAM_BOX_SIZE}px;height:${ROAM_BOX_SIZE}px;z-index:2147483002;pointer-events:none;display:none;user-select:none;-webkit-user-select:none}
    .gcp-roam-canvas{display:block;width:${ROAM_BOX_SIZE}px;height:${ROAM_BOX_SIZE}px;background:transparent}
    .gcp-roam-bubble{position:absolute;bottom:calc(100% - 6px);left:50%;transform:translateX(-50%);width:max-content;max-width:276px;box-sizing:border-box;padding:7px 13px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:12.5px;font-weight:600;line-height:1.42;white-space:normal;word-break:break-word;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow)}
    .gcp-roam-bubble.is-below{bottom:auto;top:calc(100% + 10px)}
    .gcp-roam-word{position:absolute;left:50%;top:${Math.round(ROAM_BOX_SIZE * 0.375)}px;transform:translate(-50%,-50%);width:max-content;max-width:126px;box-sizing:border-box;padding:2.5px 8px;border-radius:999px;background:var(--lg-sheen),linear-gradient(145deg,rgba(255,251,235,.88),rgba(255,255,255,.74));border:var(--lg-border);color:var(--lg-ink);font-size:11.5px;font-weight:800;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);display:none;z-index:2}
    .gcp-roam-word.is-held{display:block}

    .gcp-squeeze-bubble{position:absolute;bottom:calc(100% + 6px);right:0;margin:0;z-index:22;appearance:none;max-width:320px;padding:7px 14px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-size:13px;font-weight:700;line-height:1.35;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);cursor:pointer;pointer-events:auto;display:none;font-family:inherit}
    .gcp-squeeze-bubble.is-on{display:block}

    .gcp-key-popups{display:none;flex-wrap:wrap;justify-content:center;gap:4px;width:100%;max-width:100%;overflow:visible;pointer-events:none;align-items:center;min-height:22px}
    .gcp-key-popups.is-on{display:flex}
    .gcp-kpop{padding:2px 8px;border-radius:999px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:800;flex-shrink:0;backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow-sm);transition:opacity 120ms linear}
    .gcp-kpop.center{color:#6d28d9;border-color:rgba(167,139,250,.85);background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.92),rgba(237,233,254,.82))}
    .gcp-kpop.right{color:#be185d;background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.78),rgba(253,242,248,.66))}
    .gcp-kpop.space{color:#0369a1;background:var(--lg-sheen),linear-gradient(155deg,rgba(255,255,255,.78),rgba(240,249,255,.66))}

    .gcp-zzz{position:absolute;inset:0;pointer-events:none;display:none}.gcp-zzz.is-on{display:block}
    .gcp-zchar{position:absolute;left:0;top:0;will-change:transform,opacity;font-size:14px;font-weight:800;color:#4f46e5;text-shadow:0 1px 4px #fff,0 0 8px #fff}

    .gcp-bug-badge{position:absolute;transform:translate(-50%,-50%);z-index:16;padding:2px 8px;border-radius:999px;background:#fef2f2;border:1.5px solid #ef4444;color:#b91c1c;font-size:12.5px;font-weight:800;box-shadow:0 4px 12px rgba(239,68,68,.20);pointer-events:none;display:none}
    .gcp-bug-badge.is-on{display:block}

    .gcp-goodnight-card{position:absolute;left:8px;bottom:10px;z-index:16;padding:8px 13px;border-radius:16px;background:var(--lg-bg-strong);border:var(--lg-border);color:var(--lg-ink);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);box-shadow:var(--lg-shadow);pointer-events:none;display:none}
    .gcp-goodnight-card.is-on{display:block}
    .gcp-gn-title{font-size:12.5px;font-weight:700;color:#b45309;margin-bottom:2px}
    .gcp-gn-sub{font-family:Consolas,ui-monospace,monospace;font-size:12px;font-weight:700;color:var(--lg-ink)}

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
    .gcp-pill-mode.asleep{background:var(--lg-sheen),linear-gradient(155deg,rgba(255,252,235,.86),rgba(254,243,199,.68));border-color:rgba(255,255,255,.88)}
    .gcp-pill-usd{font-family:Consolas,ui-monospace,monospace;color:#b45309;font-weight:700}

    .gcp-root.is-lock,.gcp-root.is-lock .gcp-canvas,.gcp-root.is-lock .gcp-gl-canvas,.gcp-root.is-lock .gcp-stats-pop,.gcp-root.is-lock .gcp-hud-card,.gcp-root.is-lock .gcp-star-stats-btn,.gcp-root.is-lock .gcp-reset-btn,.gcp-root.is-lock .gcp-todo-bubble,.gcp-root.is-lock .gcp-owner-mem{pointer-events:none!important}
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
    .gcp-quota-wrap{display:none;align-items:center;gap:4px;padding:2px 7px 2px 3px;border-radius:999px;background:rgba(255,255,255,.86);border:1px solid rgba(196,181,253,.7);color:var(--lg-ink);font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:700;pointer-events:auto;box-shadow:var(--lg-shadow-sm);flex-shrink:0}
    .gcp-quota-wrap.is-on{display:inline-flex}
    .gcp-privacy-modal{position:fixed;left:50%;top:28px;transform:translateX(-50%);z-index:2147483004;width:min(388px,calc(100vw - 28px));padding:14px 16px;border-radius:18px;background:rgba(255,255,255,.96);border:1px solid rgba(196,181,253,.85);box-shadow:0 16px 40px rgba(15,23,42,.18);color:#1e293b;font-family:"Microsoft YaHei UI",system-ui,sans-serif;display:none;pointer-events:auto}
    .gcp-privacy-modal.is-open{display:block}
    .gcp-privacy-title{font-size:13.5px;font-weight:700;color:#1e1b4b;margin-bottom:6px}
    .gcp-privacy-body{font-size:11.5px;line-height:1.5;color:#334155;margin-bottom:10px}
    .gcp-privacy-actions{display:flex;justify-content:flex-end;gap:8px}
    .gcp-owner-notice{position:fixed;left:50%;top:24px;transform:translateX(-50%);z-index:2147483005;width:min(404px,calc(100vw - 28px));padding:14px 16px;border-radius:18px;background:var(--lg-bg-strong);border:1px solid rgba(16,185,129,.45);box-shadow:var(--lg-shadow);backdrop-filter:var(--lg-blur);-webkit-backdrop-filter:var(--lg-blur);color:var(--lg-ink);display:none;pointer-events:auto}
    .gcp-owner-notice.is-open{display:block}
    .gcp-owner-notice.is-below-privacy{top:216px}
    .gcp-owner-notice-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
    .gcp-owner-notice-title{font-size:13px;font-weight:700;color:#065f46;display:flex;align-items:center;gap:6px}
    .gcp-owner-badge{padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:700;background:#ecfdf5;border:1px solid #6ee7b7;color:#047857;white-space:nowrap}
    .gcp-owner-badge.is-ai{background:#f5f3ff;border-color:#c4b5fd;color:#5b21b6}
    .gcp-owner-badge.is-off{background:#f1f5f9;border-color:#cbd5e1;color:#475569}
    .gcp-owner-mem{position:absolute;right:calc(100% + 12px);bottom:0;width:min(392px,calc(100vw - 24px));max-height:min(84vh,640px);overflow-y:auto;z-index:27;pointer-events:auto;display:none}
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
    .gcp-ai-confirm{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483006;width:min(372px,calc(100vw - 28px));padding:15px 16px;border-radius:18px;background:rgba(255,255,255,.99);border:1.5px solid rgba(139,92,246,.6);box-shadow:0 24px 56px rgba(15,23,42,.38);color:#0f172a;display:none;pointer-events:auto}
    .gcp-ai-confirm.is-open{display:block}
    .gcp-mi{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 11px;border-radius:11px;cursor:pointer;white-space:nowrap;font-weight:500;color:rgba(15,23,42,.90);transition:background 120ms ease,box-shadow 120ms ease}.gcp-mi:hover,.gcp-mi.is-active{background:var(--lg-pill-hover);color:var(--lg-ink);box-shadow:0 1px 4px rgba(15,23,42,.08),inset 0 1px 0 rgba(255,255,255,.88)}
    .gcp-marrow{display:inline-flex;align-items:center;justify-content:center;width:12px;height:12px;color:rgba(15,23,42,.56);margin-left:6px;transition:transform 120ms ease}
    .gcp-marrow.is-left{transform:rotate(180deg)}
    .gcp-chk{color:#0284c7;font-weight:800;width:14px;display:inline-block}
    .gcp-kbd{color:rgba(15,23,42,.48);font-size:11px;font-weight:500;margin-left:18px}
    .gcp-msep{height:1px;background:var(--lg-divider);margin:5px 8px}.gcp-mlab{padding:4px 11px 2px;font-size:11px;color:rgba(15,23,42,.56);font-weight:700;letter-spacing:.2px}
    .gcp-idle-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;padding:4px 6px}
    .gcp-idle-chip{appearance:none;border:1px solid rgba(255,255,255,.72);background:rgba(255,255,255,.46);color:var(--lg-ink);border-radius:10px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;box-shadow:0 0 0 0.5px rgba(15,23,42,.06),inset 0 1px 0 rgba(255,255,255,.80);transition:background 120ms ease,box-shadow 120ms ease}
    .gcp-idle-chip:hover,.gcp-idle-chip.is-on{background:rgba(255,255,255,.82);color:var(--lg-ink);box-shadow:var(--lg-shadow-sm)}
  `;

  const rootWrap = document.createElement('div');
  rootWrap.className = 'gcp-root';

  const statsPop = document.createElement('div');
  statsPop.className = 'gcp-stats-pop';
  statsPop.setAttribute('role', 'dialog');
  statsPop.setAttribute('aria-label', '✦ 星穹英文字母统计');
  statsPop.innerHTML = `<div class="gcp-scard"><div class="gcp-shead"><span class="gcp-stitle" id="gcp-stitle">✦ 星穹英文字母统计</span><div class="gcp-sctrls"><button type="button" class="gcp-btn" id="gcp-sc-today">今日</button><button type="button" class="gcp-btn is-on" id="gcp-sc-all">累计</button><button type="button" class="gcp-btn" id="gcp-sc-close" aria-label="关闭统计">×</button></div></div><div class="gcp-grid" style="margin-top:8px"><div class="gcp-mc"><span class="gcp-mlbl" id="gcp-slbl-chars">累计英文</span><span class="gcp-mval" id="gcp-sval-chars">0 字母</span><span class="gcp-msub" id="gcp-ssub-chars">今日 0 字母</span></div><div class="gcp-mc"><span class="gcp-mlbl" id="gcp-slbl-keys">总击键</span><span class="gcp-mval" id="gcp-sval-keys">0 击</span><span class="gcp-msub" id="gcp-ssub-keys">今日 0 次</span></div><div class="gcp-mc usd"><span class="gcp-mlbl" id="gcp-slbl-top">最常用</span><span class="gcp-mval" id="gcp-sval-top">-</span><span class="gcp-msub" id="gcp-ssub-top">0 次</span></div></div><div class="gcp-wpm-row"><span class="gcp-wpm-item"><span id="gcp-slbl-wpm">⚡ 实时 WPM:</span> <strong id="gcp-sval-wpm">0</strong></span><span class="gcp-wpm-item"><span id="gcp-slbl-peak-wpm">🏆 峰值 WPM:</span> <strong id="gcp-sval-peak-wpm">0</strong></span></div><div class="gcp-rank-row" id="gcp-rank-row"><div class="gcp-rank-head"><span class="gcp-rank-title" id="gcp-rank-title">✦ Lv.1 星尘初遇</span><span class="gcp-rank-sub" id="gcp-rank-sub">0%</span></div><div class="gcp-rank-track"><div class="gcp-rank-fill" id="gcp-rank-fill" style="width:0%"></div></div></div><div class="gcp-stabs"><button type="button" class="gcp-stab is-on" id="gcp-tab-chars">英文字母</button><button type="button" class="gcp-stab" id="gcp-tab-keys">物理按键</button></div><div class="gcp-srank" id="gcp-srank"></div><div class="gcp-sfoot"><span id="gcp-sfoot-note">仅统计英文字母 (含拼音打字) · 不统计中文</span><button type="button" class="gcp-btn danger" id="gcp-sc-reset">清空统计</button></div></div>`;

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
  const wpmPillEl = document.createElement('div');
  wpmPillEl.className = 'gcp-wpm-pill';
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
  goodnightCardEl.innerHTML = '<div class="gcp-gn-title" id="gcp-gn-title">🌙 今日战绩 · 晚安喵</div><div class="gcp-gn-sub" id="gcp-gn-sub"></div>';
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
  railLeftEl.append(agentBadgeEl, quotaWrapEl, wpmPillEl);
  railRightEl.append(resetBtn, starStatsBtn);
  railRow1El.append(railLeftEl, railRightEl);
  topRailEl.append(railRow1El, keyPopupsEl);
  stageWrap.append(glCanvas, fxCanvas, reachCanvas, topRailEl, zzzEl, bugBadgeEl, goodnightCardEl);
  if (typeof ResizeObserver === 'function') {
    try {
      const railRo = new ResizeObserver(() => { positionFloatingOverlays(); });
      railRo.observe(topRailEl);
    } catch (err) { logSwallowed('railResizeObserver', err); }
  }
  rootWrap.addEventListener('mouseenter', () => { positionFloatingOverlays(); });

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
  const aiBackdropEl = document.createElement('div');
  aiBackdropEl.className = 'gcp-ai-backdrop';
  const aiConfirmEl = document.createElement('div');
  aiConfirmEl.className = 'gcp-ai-confirm';
  aiConfirmEl.setAttribute('role', 'alertdialog');
  rootWrap.append(statsPop, ownerMemCardEl, squeezeBubble, whisperEl, todoBubbleEl, stageWrap, hudCardEl, pillModeBtn);
  shadow.append(styleEl, rootWrap, menuEl, submenuEl, subsubmenuEl, privacyModalEl, ownerNoticeEl, aiBackdropEl, aiConfirmEl, roamWrap);
  (document.body || document.documentElement).appendChild(hostEl);

  const ctx = fxCanvas.getContext('2d');
  const reachCtx = reachCanvas.getContext('2d');
  const kbOverlayCanvas = document.createElement('canvas');
  const kbOverlayCtx = kbOverlayCanvas.getContext('2d');
  let lastKbOverlaySig = '';
  let lastKbOverlayOn = false;
  let glRig = root.GeminiCatLive2DRig?.createLive2DRig
    ? root.GeminiCatLive2DRig.createLive2DRig(glCanvas, { manifest: activeManifest })
    : null;
  const atlasImg = new Image();
  let atlasLoaded = false;
  let currentAtlasSrc = ATLAS_SRC;
  atlasImg.onload = () => {
    atlasLoaded = true;
    if (glRig) {
      glRig.setAtlas(atlasImg, activeManifest);
      if (deskTableProp?.isLoaded() && glRig.setDeskTableImage) {
        glRig.setDeskTableImage(deskTableProp.img);
      }
    }
    if (sim) { reportOverlayStatus(); resizeCanvas(); renderFrame(); }
  };
  atlasImg.onerror = () => { atlasLoaded = false; if (sim) reportOverlayStatus(); };

  const propImages = [];
  function createOptionalPropLoader(propUrl, fallbackWebp) {
    const img = new Image();
    propImages.push(img);
    let loaded = false;
    img.onload = () => {
      loaded = img.naturalWidth > 0 && img.naturalHeight > 0;
      if (sim) renderFrame();
    };
    img.onerror = () => {
      loaded = false;
    };
    if (propUrl) img.src = propUrl;
    else if (!BOOT.atlasDataUrl && fallbackWebp) img.src = fallbackWebp;
    return { img, isLoaded: () => loaded };
  }
  const deskTableProp = createOptionalPropLoader(PROPS.deskTable, './prop-desk-table.webp');
  deskTableProp.img.addEventListener('load', () => {
    if (deskTableProp.isLoaded() && glRig && glRig.setDeskTableImage) {
      glRig.setDeskTableImage(deskTableProp.img);
    }
  });
  const deskMouseProp = createOptionalPropLoader(PROPS.deskMouse, './prop-desk-mouse.webp');
  const milkTeaProp = createOptionalPropLoader(PROPS.milkTea, './prop-milk-tea.webp');
  const starFishProp = createOptionalPropLoader(PROPS.starFish, './prop-star-fish.webp');
  const bugBeetleProp = createOptionalPropLoader(PROPS.bugBeetle, './prop-bug-beetle.webp');
  const sleepCapProp = createOptionalPropLoader(PROPS.sleepCap, './prop-sleep-cap.webp');
  const bellBowProp = createOptionalPropLoader(PROPS.bellBow, './prop-bell-bow.webp');
  const starHairpinsProp = createOptionalPropLoader(PROPS.starHairpins, './prop-star-hairpins.webp');
  const roamWalkAProp = createOptionalPropLoader(PROPS.roamWalkA, './roam-walk-a.webp');
  const roamWalkBProp = createOptionalPropLoader(PROPS.roamWalkB, './roam-walk-b.webp');
  const roamPickupProp = createOptionalPropLoader(PROPS.roamPickup, './roam-pickup.webp');
  const roamInspectProp = createOptionalPropLoader(PROPS.roamInspect, './roam-inspect.webp');
  const hasFullRoamSprites = () => roamWalkAProp.isLoaded() || roamWalkBProp.isLoaded() || roamPickupProp.isLoaded() || roamInspectProp.isLoaded();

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
    const blinkAmt = clamp(Math.max(Number(opts.blinkMix) || 0, Number(opts.winkR) || 0), 0, 1);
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
    DESK_KB_QUAD = g.deskKbQuad || [[128, 576], [336, 678], [298, 706], [102, 608]];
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
    framing: ['full', 'half', 'micro', 'capsule'].includes(INITIAL_STATE.framing) ? INITIAL_STATE.framing : 'full',
    keyHudMode: ['desk', 'compact', 'full', 'bubble', 'hidden'].includes(INITIAL_STATE.keyHudMode) ? INITIAL_STATE.keyHudMode : 'desk',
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
    language: ['auto', 'zh', 'en'].includes(INITIAL_STATE.language) ? INITIAL_STATE.language : 'auto',
    catgirlWelcome: INITIAL_STATE.catgirlWelcome !== false,
    incompleteTasks: initialIncompleteTasks,
    dismissedTodoFingerprints: initialDismissedTodoFps,
    privacyNoticeShown: Boolean(INITIAL_STATE.privacyNoticeShown),
    privacyNoticeVersion: Number(INITIAL_STATE.privacyNoticeVersion || 0),
  };

  let latestAgentState = INITIAL_AGENT_STATE;
  let latestQuotaSnapshot = INITIAL_QUOTA;
  const overlayUiCtx = {
    get root() { return root; },
    get ANCHOR_HEAD() { return ANCHOR_HEAD; },
    get API_BASE() { return API_BASE; },
    get API_TOKEN() { return API_TOKEN; },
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
    get isCompactPerchActive() { return isCompactPerchActive; },
    get isOwnerStyleEnabled() { return _part_ownerQuota.isOwnerStyleEnabled; },
    get lastComposerFillAt() { return lastComposerFillAt; },
    set lastComposerFillAt(v) { lastComposerFillAt = v; },
    get lastComposerFillSig() { return lastComposerFillSig; },
    set lastComposerFillSig(v) { lastComposerFillSig = v; },
    get lastTaskEvent() { return lastTaskEvent; },
    get latestAgentState() { return latestAgentState; },
    get latestQuotaSnapshot() { return latestQuotaSnapshot; },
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
    scalePresetFromValue: (...args) => scalePresetFromValue(...args),
    scanAndApplyWelcomeGreetings: (...args) => scanAndApplyWelcomeGreetings(...args),
    setCameraPreset: (...args) => setCameraPreset(...args),
    setSqueezed: (...args) => setSqueezed(...args),
    setWhisper: (...args) => setWhisper(...args),
    get showPrivacyNotice() { return _part_ownerQuota.showPrivacyNotice; },
    get sim() { return sim; },
    spawnSparkles: (...args) => spawnSparkles(...args),
    get stageWrap() { return stageWrap; },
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
  };
  _part_ownerQuota = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createOwnerQuotaUi)(overlayUiCtx);
  const { applyOwnerStyleMirror, applyOwnerStylePayload, closeAiDistillConfirmModal, fetchOwnerStyle, hideOwnerNotice, isOwnerStyleEnabled, isSmallScaleSimplified, openAiDistillConfirmModal, openOwnerStyleMd, renderAgentBadge, renderOwnerMemCard, renderQuotaRing, requestEnableOwnerStyle, showOwnerNotice, showPrivacyNotice, toggleOwnerMemCard } = _part_ownerQuota;

  let todoBubbleOpen = hasUnseenTodoItems(state.incompleteTasks, state.dismissedTodoFingerprints);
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
      glCanvas.style.display = 'none';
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
      const wKey = normId === 'grown-adult' ? 'skinAdultWhisper' : 'skinAutoWhisper';
      setWhisper(t(wKey), 2.8, 'happy');
    }
  }

  function syncAutoSkinForMilestone() {}

  applySkin(state.skin, { persist: false, announce: false, milestoneId: resolveMilestone(initialLifetimeTokens, migratedMilestoneOverride).id });

  function saveState(patch) {
    Object.assign(state, patch || {});
    if (patch && patch.locked === true && sim && sim.roamPhase !== 'none') {
      retreatComposerRoam();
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
        skin: state.skin, framing: state.framing,
        keyHudMode: state.keyHudMode, locked: state.locked, focusMode: state.focusMode,
        companionRankSeen: state.companionRankSeen, autoSqueeze: state.autoSqueeze,
        autoComposerRoam: state.autoComposerRoam,
        squeezed: state.manualSqueeze, expressionOverride: state.expressionOverride, sceneOverride: state.sceneOverride,
        milestoneOverride: state.milestoneOverride, showKeyBubbles: state.showKeyBubbles,
        showKeyHeatmap: state.showKeyHeatmap, lastFishMilestoneTier: state.lastFishMilestoneTier,
        mouseTracking: state.mouseTracking, language: state.language, catgirlWelcome: state.catgirlWelcome,
        dismissedTodoFingerprints: state.dismissedTodoFingerprints,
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
  let entranceRestoreFraming = state.framing && state.framing !== 'capsule' ? state.framing : 'half';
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

  const _part_todo = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createTodoUi)(overlayUiCtx);
  const { hydrateIncompleteTasks, renderTodoBubble, syncIncompleteTasks } = _part_todo;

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
    setTxt('gcp-slbl-wpm', 'liveWpm');
    setTxt('gcp-slbl-peak-wpm', 'peakWpm');
    tabCharsBtn.textContent = t('tabChars');
    tabKeysBtn.textContent = t('tabKeys');
    setTxt('gcp-sfoot-note', 'statsFoot');
    setTxt('gcp-gn-title', 'gnTitle');
    resetBtn.title = t('resetBtnTitle');
    resetBtn.setAttribute('aria-label', t('resetBtnTitle'));
    starStatsBtn.setAttribute('aria-label', t('statsAria'));
    statsDirty = true;
    domCache.starStatsTitle = '';
    domCache.pillHtml = '';
    domCache.gnKey = '';
    if (todoBubbleOpen) renderTodoBubble();
    if ((_part_ownerQuota ? typeof _part_ownerQuota.ownerMemOpen : 'undefined') !== 'undefined' && _part_ownerQuota.ownerMemOpen && typeof renderOwnerMemCard === 'function') renderOwnerMemCard();
  }

  const CENTER_KEY_CODES = new Set(['KeyG', 'KeyH', 'KeyT', 'KeyY', 'KeyB', 'KeyN', 'KeyF', 'KeyJ', 'KeyV', 'KeyM', 'Digit5', 'Digit6']);
  const PRIMARY_CENTER_KEYS = new Set(['KeyG', 'KeyH']);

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
      const idleX = kin.idleTarget?.[0] ?? (side === 'L' ? 366 : 634);
      const [kx] = getKeycapStagePos(code, side === 'L' ? 'left' : 'right');
      const rawDx = kx - idleX;
      const dx = side === 'L' ? clamp(rawDx * 0.65, -20, 48) : clamp(rawDx * 0.65, -48, 20);
      const reach = PRIMARY_CENTER_KEYS.has(code) ? 1.0 : CENTER_KEY_CODES.has(code) ? 0.72 : 0.16;
      return { dx, reach };
    };
    const L = calcSide(activeL, 'L');
    const R = calcSide(activeR, 'R');
    return { activeKeyDxL: L.dx, centerReachL: L.reach, activeKeyDxR: R.dx, centerReachR: R.reach };
  }

  function positionFloatingOverlays(forceLayout = false) {
    const railH = Math.max(36, (topRailEl.offsetHeight || 32) + 8);
    rootWrap.style.setProperty('--gcp-rail-h', `${railH}px`);
    const hasFloating = statsOpen || whisperEl.classList.contains('is-on') || todoBubbleEl.classList.contains('is-on') || hudCardEl.classList.contains('is-on');
    if (!forceLayout && !hasFloating) return;
    const r = hostEl.getBoundingClientRect();
    topRailEl.classList.toggle('is-inside', r.top < (railH + 14));
    if (!hasFloating) return;
    const vh = root.innerHeight || 800;
    const vw = root.innerWidth || 1280;
    const statsAbove = r.left < 312;
    statsPop.classList.toggle('is-above', statsAbove);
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
    if (statsTab !== 'keys') statsTab = 'chars';
    tabCharsBtn.classList.toggle('is-on', statsTab === 'chars');
    tabKeysBtn.classList.toggle('is-on', statsTab === 'keys');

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
    const wpmEl = shadow.getElementById('gcp-sval-wpm');
    const peakWpmEl = shadow.getElementById('gcp-sval-peak-wpm');
    if (wpmEl) wpmEl.textContent = `${sim.currentWpm} WPM`;
    if (peakWpmEl) peakWpmEl.textContent = `${sim.peakWpm} WPM`;
    domCache.renderedWpm = sim.currentWpm;
    domCache.renderedPeakWpm = sim.peakWpm;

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
    if (!ranked.length) {
      rankEl.innerHTML = `<div class="gcp-sempty">${escHtml(t('emptyStats'))}</div>`;
    } else {
      const maxCount = Math.max(1, ranked[0].count);
      rankEl.innerHTML = ranked.map((it, i) =>
        `<div class="gcp-srow"><span class="gcp-snum">#${i + 1}</span><span class="gcp-schar">${escHtml(it.display)}</span><div class="gcp-sbar-track"><div class="gcp-sbar-fill" style="width:${Math.max(8, Math.round((it.count / maxCount) * 100))}%"></div></div><span class="gcp-scnt">${it.count} · ${it.pct}%</span></div>`
      ).join('');
    }
    scResetBtn.textContent = Date.now() < resetArmedUntil ? t('confirmClear') : t('clearStats');
    statsDirty = false;
  }

  function resetPosAndScale(announce = true) {
    if (state.squeezed) setSqueezed(false, true);
    state.x = null;
    state.y = null;
    state.scale = DEFAULT_SCALE;
    saveState({ x: null, y: null, scale: DEFAULT_SCALE });
    resizeCanvas();
    if (announce && sim) {
      sim.sitBounceSpring.vel -= 90;
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 6, 42);
      setWhisper(t('resetDone'), 2.6, 'happy');
    }
  }

  function toggleStatsPopover(force) {
    statsOpen = typeof force === 'boolean' ? force : !statsOpen;
    if (statsOpen) flushStatsDelta();
    statsDirty = true;
    renderStatsPopover();
  }
  const isCompactPerchActive = () => false;
  resetBtn.addEventListener('click', (e) => { e.stopPropagation(); resetPosAndScale(true); });
  starStatsBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStatsPopover(); });
  scCloseBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleStatsPopover(false); });
  scTodayBtn.addEventListener('click', (e) => { e.stopPropagation(); statsScope = 'today'; renderStatsPopover(); });
  scAllBtn.addEventListener('click', (e) => { e.stopPropagation(); statsScope = 'all'; renderStatsPopover(); });
  tabCharsBtn.addEventListener('click', (e) => { e.stopPropagation(); statsTab = 'chars'; renderStatsPopover(); });
  tabKeysBtn.addEventListener('click', (e) => { e.stopPropagation(); statsTab = 'keys'; renderStatsPopover(); });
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
    recentKeySeq: [], wpmTimestamps: [], currentWpm: 0, peakWpm: 0,
    lastTypingAt: -10, lastTypedSide: 'left',
    lastTypedKeyBySide: { left: null, right: null },
    keyGlows: new Map(), keyPressAnim: new Map(), keyRipples: [],
    typingPostureMix: 0,
    fingers: {
      left: Array.from({ length: 5 }, (_, i) => ({ x: 400 + i * 16, y: 840, press: 0, lift: 0, code: null, active: false })),
      right: Array.from({ length: 5 }, (_, i) => ({ x: 600 + i * 16, y: 840, press: 0, lift: 0, code: null, active: false })),
    },
    leftDown: false, rightDown: false, leftTapPulse: 0, rightTapPulse: 0,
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
    fishPhase: 'none', fishElapsed: 0, fishTierM: 10, fishBiteTrig: 0, fishCrumbs: [],
    goodnightPhase: 'none', goodnightElapsed: 0, goodnightAlpha: 1,
    goodnightSummary: INITIAL_SUMMARY, goodnightWaveWhispered: false, asleepInCorner: false,
    roamPhase: 'none', roamElapsed: 0, roamWord: '', roamReply: '', roamTarget: null,
    roamStartCenter: [0, 0], roamPerchCenter: [0, 0], roamCurRect: null, roamLastAt: -9999,
    roamBurstKeys: 0, roamBurstWindowStart: -10,
    roamPlan: null, roamFootprints: [],
  };

  function stepSpring(sp, target, stiffness, damping, dt) {
    sp.vel += ((target - sp.pos) * stiffness - sp.vel * damping) * dt;
    sp.pos += sp.vel * dt;
    return sp.pos;
  }
  function spawnSparkles(x, y, count = 5, speed = 42, kindOverride = null) {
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
    entranceRestoreFraming = state.framing && state.framing !== 'capsule' ? state.framing : 'half';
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
    const endFraming = entranceRestoreFraming && entranceRestoreFraming !== 'capsule' ? entranceRestoreFraming : 'half';
    if (el < 0.42) {
      sim.entrancePhase = 'empty_chair'; sim.catVisible = false; sim.entranceAlpha = 0;
      sim.entranceOffsetX = 280; sim.entranceHopY = 0; sim.entranceTiltDeg = 0;
    } else if (el < 1.82) {
      if (trig && !sim.entTrigWalk) { sim.entTrigWalk = true; setWhisper(t('entranceWalkWhisper'), 2.4, 'happy'); }
      const p = (el - 0.42) / 1.40;
      const s = Math.sin(((p * 3) % 1) * Math.PI), env = Math.sin(p * Math.PI);
      sim.entrancePhase = 'walk_in'; sim.catVisible = true;
      sim.entranceOffsetX = 280 * (1 - easeOutCubic(p));
      sim.entranceAlpha = smoothStep(clamp(p / 0.22, 0, 1));
      sim.entranceHopY = -(s * s) * 18 * (0.35 + 0.65 * env);
      sim.entranceTiltDeg = -2.8 * env;
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 0.3);
    } else if (el < 2.38) {
      if (trig && !sim.entTrigSit) {
        sim.entTrigSit = true; sim.sitBounceSpring.vel -= 125; sim.ahogeSpring.vel -= 110;
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.0);
        spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1], 7, 46);
      }
      sim.entrancePhase = 'sit_bounce'; sim.catVisible = true; sim.entranceAlpha = 1;
      sim.entranceOffsetX = 0; sim.entranceHopY = 0; sim.entranceTiltDeg = 0;
    } else if (el < 3.20) {
      if (trig && !sim.entTrigZoom) {
        sim.entTrigZoom = true; sim.cameraPreset = endFraming;
        sim.targetCam = { ...(CAMERAS[endFraming] || CAMERAS.half || CAMERAS.full) };
      }
      const k = easeInOutCubic((el - 2.38) / 0.82);
      const cf = CAMERAS.full, ch = CAMERAS[endFraming] || CAMERAS.half || cf;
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

  function cancelIdleAction() {
    if (sim.idleAction !== 'none') sim.idleAction = 'none';
  }
  function triggerHeadpat() {
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.headpatUntil = sim.happyUntil = sim.t + 2.4;
    sim.ahogeSpring.vel -= 140; sim.lockLSpring.vel += 60; sim.lockRSpring.vel -= 60;
    triggerSquashImpulse(-1.15);
    spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] - 12, 7, 48);
    setWhisper(pickAgeQuote('headpat'), 2.8, 'happy');
  }
  function triggerBellyPet() {
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.bellyPetUntil = sim.t + 2.5;
    sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.2);
    sim.bellySpring.vel += 180;
    sim.sitBounceSpring.vel -= 75;
    sim.tailSpring.vel += 110;
    sim.ahogeSpring.vel -= 85;
    triggerSquashImpulse(-1.35);
    const [bx0, by0, bx1, by1] = BELLY_REGION;
    spawnSparkles(((bx0 + bx1) * 0.5) * 1024, ((by0 + by1) * 0.5) * 1024, 8, 44);
    setWhisper(pickAgeQuote('bellyPet'), 3.0, 'happy');
  }
  function triggerTailPet() {
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.tailSpring.vel += 220;
    sim.tailPetUntil = sim.t + 2.4;
    sim.happyUntil = Math.max(sim.happyUntil, sim.t + 1.8);
    sim.ahogeSpring.vel -= 95;
    sim.twitchStart = sim.t;
    sim.twitchSide = 'right';
    sim.nextTwitchAt = Math.max(sim.nextTwitchAt, sim.t + 1.5);
    triggerSquashImpulse(-0.95);
    spawnSparkles(ANCHOR_TAIL[0], ANCHOR_TAIL[1], 7, 44);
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
    const perch = isCompactPerchActive();
    const pool = IDLE_MICRO_ACTIONS.filter((a) => (!perch || a.perchOk));
    let spec = kind && IDLE_MICRO_ACTION_BY_ID.get(kind);
    if (spec && perch && !spec.perchOk) spec = null;
    if (!spec) {
      if (opts.cyclePreview) {
        spec = pool[sim.idlePreviewIdx % pool.length];
        sim.idlePreviewIdx += 1;
      } else {
        const tod = getTimeBucket();
        const sceneMode = state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene;
        const candidates = pool.filter((a) => a.id !== sim.lastIdleActionKind);
        const list = candidates.length ? candidates : pool;
        const weighted = list.map((a) => {
          let w = 1.0;
          if (a.times.includes(tod)) w += 1.8;
          if (a.scenes.includes(sceneMode)) w += 1.6;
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
    sim.idleAction = spec.id;
    sim.idleActionStart = sim.t;
    sim.idleActionDur = spec.dur || 3.6;
    sim.lastIdleActionKind = spec.id;
    sim.nextIdleActionAt = sim.t + sim.idleActionDur + 12 + Math.random() * 9;
    const canWhisper = opts.fromPreview || sim.t >= sim.whisperUntil;
    const loc = getLocale();
    if (spec.id === 'stretch_yawn' || spec.id === 'shift_posture') {
      sim.sitBounceSpring.vel -= 60;
      triggerSquashImpulse(-0.85);
    } else if (spec.id === 'ear_radar' || spec.id === 'look_around') {
      sim.ahogeSpring.vel -= 75;
      spawnSparkles(ANCHOR_HEAD[0] - 85, ANCHOR_HEAD[1] + 18, 4, 34);
    } else if (spec.id === 'play_tail') {
      sim.tailSpring.vel += 190;
    } else if (spec.id === 'catch_star' || spec.id === 'count_stars') {
      spawnSparkles(ANCHOR_HEAD[0] + 65, ANCHOR_HEAD[1] - 10, 5, 42);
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
    sim.lastActivityAt = sim.t; cancelIdleAction();
    sim.clawSlashStart = sim.t;
    sim.clawSlashSide = side === 'right' ? 'right' : 'left';
    sim.ahogeSpring.vel -= 110;
    if (isHybridV6Manifest(activeManifest)) {
      sim.lockLSpring.vel -= 45;
      sim.lockRSpring.vel += 45;
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 18, 4, 38);
      setWhisper(pickAgeQuote('cursorChase'), 2.4, 'happy');
      return;
    }
    sim.chaseUntil = Math.max(sim.chaseUntil, sim.t + 2.2);
    if (sim.t - sim.lastCursorMoveT > 1.2) {
      sim.cursorTargetBx = sim.clawSlashSide === 'right' ? 804 : 220;
      sim.cursorTargetBy = 320;
    }
    const sh = sim.clawSlashSide === 'right' ? (PIVOTS.arm_right_idle || [624, 526]) : (PIVOTS.arm_left_idle || [400, 526]);
    spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 20, 4, 42);
    spawnSparkles(sh[0], sh[1] - 40, 4, 44);
    setWhisper(pickAgeQuote('cursorChase'), 2.8, 'happy');
  }
  function triggerCursorDizzy() {
    sim.lastActivityAt = sim.t; cancelIdleAction();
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
    localKeyDownAt.clear();
    if (sim.pressedLocal.size > 0) {
      sim.pressedLocal.clear();
      syncPressedKeys(false, false);
    }
  }

  const isWpmKeyCode = (code) => /^Key[A-Z]$|^Digit[0-9]$|^Space$/.test(code);
  function updateWpmMetrics() {
    sim.wpmTimestamps = sim.wpmTimestamps.filter((ts) => ts >= sim.t - 12.0);
    sim.recentKeySeq = sim.recentKeySeq.filter((it) => it.t >= sim.t - 8.0);
    if (sim.wpmTimestamps.length === 0) {
      sim.currentWpm = 0;
    } else {
      const oldest = sim.wpmTimestamps[0];
      const newest = sim.wpmTimestamps[sim.wpmTimestamps.length - 1];
      const idleAfter = sim.t - newest;
      const spanSec = clamp(Math.max(sim.t - oldest, 2.5), 2.5, 12.0);
      const rawWpm = Math.round((sim.wpmTimestamps.length / 5) * (60 / spanSec));
      if (idleAfter <= 4.0) {
        sim.currentWpm = rawWpm;
      } else {
        const decay = clamp(1 - (idleAfter - 4.0) / 3.5, 0, 1);
        sim.currentWpm = Math.round(rawWpm * decay);
      }
      if (sim.currentWpm > sim.peakWpm) sim.peakWpm = sim.currentWpm;
    }
    if (sim.t - sim.lastKeyDownT > 2.5) sim.streakCount = 0;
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
      if (sim.roamPhase !== 'none' && sim.roamPhase !== 'return_chair') {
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
        sim.spaceHandToggle = !sim.spaceHandToggle;
        sim.spaceActiveSide = sim.spaceHandToggle ? 'right' : 'left';
        activeSide = sim.spaceActiveSide;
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
          if (isWpmKeyCode(c)) sim.wpmTimestamps.push(sim.t);
          sim.streakCount = sim.t - sim.lastKeyDownT <= 0.75 ? sim.streakCount + 1 : 1;
          sim.lastKeyDownT = sim.t;
          updateWpmMetrics();
          if (sim.recentKeySeq.length >= 16 && sim.currentWpm >= 55 && sim.t - sim.lastStreakWhisperT > 12) {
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
      const customErr = pickOwnerCustomLine('errorComfort', { tokens: formatCompactTokens(tot) });
      setWhisper(customErr || t('taskErrorWhisper', { tokens: formatCompactTokens(tot) }), 7.5, 'cozy');
    } else {
      sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2.6);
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
      if (applyingWelcomePatch || state.catgirlWelcome === false) return;
      const relevant = mutations.some((m) => m.target && !hostEl.contains(m.target));
      if (!relevant) return;
      if (welcomeTimer) clearTimeout(welcomeTimer);
      welcomeTimer = setTimeout(() => { welcomeTimer = 0; scanAndApplyWelcomeGreetings(); }, 60);
    });
    welcomeObserver.observe(targetRoot, { childList: true, subtree: true, characterData: true });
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
    get isCompactPerchActive() { return isCompactPerchActive; },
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
    get starFishProp() { return starFishProp; },
    get state() { return state; },
    get statsOpen() { return statsOpen; },
    toggleStatsPopover: (...args) => toggleStatsPopover(...args),
  };
  const _part_roam = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createRoamController)(overlayStageCtx);
  const { buildComposerWordReply, findAntigravityComposer, getRoamStateAtElapsed, readComposerText, retreatComposerRoam, triggerComposerRoam } = _part_roam;

  // Sizing, DPR<=3 & Auto-Squeeze
  let rightDrawerOffset = 0, lastDpr = 1, curFpsCap = 60, hiddenPaused = Boolean(document.hidden);
  function getCanvasDims() {
    const s = state.scale;
    if (sim.asleepInCorner || state.framing === 'capsule') return { w: Math.round(212 * s), h: 0, stageH: 0 };
    if (state.squeezed) return { w: Math.round(244 * s), h: Math.round(88 * s), stageH: Math.round(88 * s) };
    return { w: Math.round(250 * s), h: Math.round(224 * s), stageH: Math.round(224 * s) };
  }
  function applyHostPosition(dims, forcePos = false) {
    const vw = Math.max(320, root.innerWidth || 1200), vh = Math.max(240, root.innerHeight || 800);
    const isPill = sim.asleepInCorner || state.framing === 'capsule' || dims.h <= 0;
    const totalH = dims.h > 0 ? dims.h : Math.max(48, cachedPillH || 48);
    const showBottomHud = !isPill && !state.squeezed && !isCompactPerchActive() && (state.keyHudMode === 'full' || state.keyHudMode === 'compact');
    const hudReserve = showBottomHud ? Math.round((state.keyHudMode === 'full' ? 96 : 68) * state.scale) : 0;
    const posKey = `${state.locked ? 1 : 0}|${state.squeezed ? 1 : 0}|${state.x ?? 'auto'}|${state.y ?? 'auto'}|${dims.w}|${totalH}|${hudReserve}|${rightDrawerOffset}|${vw}|${vh}`;
    if (!forcePos && posKey === lastHostPosKey) return;
    lastHostPosKey = posKey;
    rootWrap.classList.toggle('is-lock', state.locked);
    if (state.squeezed) {
      hostEl.style.left = hostEl.style.top = '';
      hostEl.style.right = `${20 + rightDrawerOffset}px`; hostEl.style.bottom = '8px';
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
        glCanvas.style.display = 'none';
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
  function detectAntigravityRightDrawer() {
    if (!state.autoSqueeze) return { squeeze: false, offsetRight: 0 };
    const vw = root.innerWidth || 0, vh = root.innerHeight || 0;
    if (vw <= 0 || vh <= 0) return { squeeze: false, offsetRight: 0 };
    if (vw < 780) return { squeeze: true, offsetRight: 0 };
    const els = document.querySelectorAll('[data-testid="sidecar-iframe-slot"][data-visible="true"],aside,[role="complementary"],[class*="drawer"],[class*="Drawer"],[class*="sidebar"],[class*="Sidebar"]');
    let maxW = 0;
    for (const el of els) {
      if (!el || el.id === HOST_ID || hostEl.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 220 && r.width <= vw * 0.65 && r.right >= vw - 28 && r.bottom >= vh - 120 && r.height >= vh * 0.58) {
        if (r.width > maxW) maxW = r.width;
      }
    }
    return maxW > 0 ? { squeeze: true, offsetRight: Math.round(maxW) } : { squeeze: false, offsetRight: 0 };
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
    const zoomY = sim.curScale / (1 + growthExtra * 0.55);
    return { zoomY, zoomX: zoomY / Math.max(0.35, sw / Math.max(1, sh)), cx: sim.curCx, cy: sim.curCy - growthExtra * 145 };
  }
  function hitTestStage(lx, ly, dims) {
    const cam = getCameraProj(dims.w, Math.max(1, dims.stageH));
    const bx = (cam.cx + (((lx / Math.max(1, dims.w)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomX)) / 1024;
    const by = (cam.cy + (((ly / Math.max(1, dims.stageH)) * 2 - 1) * 512) / Math.max(0.01, cam.zoomY)) / 1024;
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
    const ir = r * 0.28, cosR = Math.cos(rot), sinR = Math.sin(rot);
    const rotPt = (x, y) => [cx + x * cosR - y * sinR, cy + x * sinR + y * cosR];
    const tips = [rotPt(0, -r), rotPt(r * 0.92, 0), rotPt(0, r), rotPt(-r * 0.92, 0)];
    const mids = [rotPt(ir, -ir), rotPt(ir, ir), rotPt(-ir, ir), rotPt(-ir, -ir)];
    const pal = STAR_PALETTES[palIdx % STAR_PALETTES.length];
    c.save(); c.globalAlpha *= alpha;
    for (let k = 0; k < 4; k++) {
      c.fillStyle = pal[k]; c.beginPath(); c.moveTo(cx, cy);
      c.lineTo(mids[(k + 3) % 4][0], mids[(k + 3) % 4][1]); c.lineTo(tips[k][0], tips[k][1]); c.lineTo(mids[k][0], mids[k][1]);
      c.closePath(); c.fill();
    }
    c.restore();
  }
  function drawHeartSparkle(c, cx, cy, r, rot, alpha) {
    if (r < 1.2 || alpha <= 0.02) return;
    c.save();
    c.translate(cx, cy);
    c.rotate(rot);
    c.globalAlpha *= alpha;
    c.fillStyle = '#f472b6';
    c.strokeStyle = '#be185d';
    c.lineWidth = Math.max(0.8, r * 0.14);
    c.beginPath();
    c.moveTo(0, r * 0.35);
    c.bezierCurveTo(-r * 0.95, -r * 0.28, -r * 0.55, -r * 0.95, 0, -r * 0.42);
    c.bezierCurveTo(r * 0.55, -r * 0.95, r * 0.95, -r * 0.28, 0, r * 0.35);
    c.closePath();
    c.fill(); c.stroke();
    c.restore();
  }

  // Dirty-checked Shadow DOM overlay updater (no DOM thrashing at 60fps)
  const domCache = {
    whisper: '', whisperKind: '', squeeze: '', starStatsTitle: '',
    hudMode: '', pillHtml: '', pillCls: '', kpopKey: '', sunOn: false, wpmText: '',
    renderedWpm: -1, renderedPeakWpm: -1, bugKey: '', gnKey: '',
    roamBubble: '', roamWord: '', roamShown: false, roamHeld: false, lastStaticLocale: '',
  };

  function syncRoamOverlay() {
    const active = sim.roamPhase !== 'none' && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule';
    if (!active) {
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
      domCache.roamShown = true;
    }
    const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
    const pose = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan);
    const [cx, cy] = pose.center;
    const half = ROAM_BOX_SIZE * 0.5;
    const left = Math.round(clamp(cx - half, 4, Math.max(4, vw - ROAM_BOX_SIZE - 4)));
    const top = Math.round(clamp(cy - half, 4, Math.max(4, vh - ROAM_BOX_SIZE - 4)));
    let alpha = 1;
    if (sim.roamPhase === 'stand_walk_out') alpha = smoothStep(clamp(pose.u / 0.22, 0, 1));
    else if (sim.roamPhase === 'return_chair' && pose.u > 0.72) {
      alpha = 1 - smoothStep(clamp((pose.u - 0.72) / 0.28, 0, 1));
    }
    roamWrap.style.left = `${left}px`;
    roamWrap.style.top = `${top}px`;
    roamWrap.style.opacity = alpha.toFixed(3);
    sim.roamCurRect = { left, top, width: ROAM_BOX_SIZE, height: ROAM_BOX_SIZE };

    const bubbleText = sim.roamReply || buildComposerWordReply(sim.roamWord);
    if (bubbleText !== domCache.roamBubble) {
      roamBubbleEl.textContent = bubbleText;
      domCache.roamBubble = bubbleText;
    }
    roamBubbleEl.classList.toggle('is-below', top < 84);
    const fullRoamOn = hasFullRoamSprites();
    roamBubbleEl.style.transform = (fullRoamOn && sim.roamPhase === 'reach_pickup') ? `translate(-50%, ${Math.round(ROAM_BOX_SIZE * 0.13)}px)` : '';

    // Word card anchors smoothly from crouched reach (41.4%, 89.8%) up to raised palms (50%, 37.5%)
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
      if (fullRoamOn && sim.roamPhase === 'reach_pickup') {
        const liftU = smoothStep(clamp((pose.u - 0.45) / 0.55, 0, 1));
        roamWordEl.style.left = `${lerp(41.4, 50.0, liftU).toFixed(1)}%`;
        roamWordEl.style.top = `${Math.round(ROAM_BOX_SIZE * lerp(0.898, 0.375, liftU))}px`;
      } else if (fullRoamOn) {
        const bobY = sim.roamPhase === 'inspect_hold' ? Math.sin(sim.t * 3.4) * 1.8 : (pose.dropU * 10);
        roamWordEl.style.left = '50%';
        roamWordEl.style.top = `${Math.round(ROAM_BOX_SIZE * 0.375 + bobY)}px`;
      } else {
        const bobY = sim.roamPhase === 'inspect_hold' ? Math.sin(sim.t * 3.4) * 2.2 : (pose.dropU * 10);
        roamWordEl.style.left = '50%';
        roamWordEl.style.top = `${Math.round(114 + bobY)}px`;
      }
      roamWordEl.style.transform = 'translate(-50%, -50%)';
    }
  }

  function syncDomOverlays(dims) {
    applyLocaleToStaticDom();
    const isStageVisible = !sim.asleepInCorner && state.framing !== 'capsule' && !state.squeezed;
    stageWrap.style.display = sim.asleepInCorner || state.framing === 'capsule' ? 'none' : 'block';
    stageWrap.classList.toggle('is-soft-bottom', isStageVisible && (state.framing === 'half' || state.framing === 'micro'));
    topRailEl.style.display = isStageVisible ? 'flex' : 'none';

    // 1. Pill mode (asleep / capsule)
    const pillOn = sim.asleepInCorner || state.framing === 'capsule';
    pillModeBtn.classList.toggle('is-on', pillOn);
    pillModeBtn.classList.toggle('asleep', sim.asleepInCorner);
    if (pillOn) {
      const tokLabel = lastTaskEvent ? `${formatCompactTokens(getEventTotalTokens(lastTaskEvent))} tok` : t('pillReady');
      const pHtml = sim.asleepInCorner
        ? escHtml(t('pillAsleep'))
        : `<span>${escHtml(t('pillBrand'))}</span><span class="gcp-pill-usd">${escHtml(tokLabel)}</span><span style="color:#64748b;font-size:11.5px">${escHtml(t('pillExpand'))}</span>`;
      if (pHtml !== domCache.pillHtml) { pillModeBtn.innerHTML = pHtml; domCache.pillHtml = pHtml; }
    }

    // 2. Squeezed Light Celestial Speech Bubble
    const sqList = SQUEEZE_QUOTES_BY_LOCALE[getLocale()] || SQUEEZE_QUOTES_BY_LOCALE.zh;
    const sqText = state.squeezed && !sim.asleepInCorner ? (sim.squeezeQuote || sqList[0]) : '';
    squeezeBubble.classList.toggle('is-on', Boolean(sqText));
    if (sqText && sqText !== domCache.squeeze) { squeezeBubble.textContent = sqText; domCache.squeeze = sqText; }

    // 3. Whisper Pill (anchored above topRail, suppressed while todoBubble is actively shown)
    const showTodo = isStageVisible && todoBubbleOpen && state.incompleteTasks.length > 0;
    const wText = isStageVisible && !showTodo && sim.roamPhase === 'none' && sim.whisperText && sim.t < sim.whisperUntil ? sim.whisperText : '';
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

    // 6. Floating Key Popups (Row 2 directly beneath Row 1, centered above head/halo, zero mid-pill clipping, 1.4s TTL fade)
    let kpHtml = '';
    const kpItems = [];
    if (isStageVisible && state.showKeyBubbles && (state.keyHudMode === 'desk' || state.keyHudMode === 'bubble')) {
      const seen = new Set();
      for (let i = sim.keyBubbles.length - 1; i >= 0; i--) {
        const b = sim.keyBubbles[i];
        if (!seen.has(b.label)) {
          seen.add(b.label);
          const rem = Math.max(0, b.dur - (sim.t - b.startT));
          const fade = rem < 0.35 ? clamp(rem / 0.35, 0, 1) : 1;
          kpItems.push({ label: b.label, side: b.side, isCenter: CENTER_KEY_CODES.has(b.code), op: fade });
        }
      }
      for (const c of sim.pressedExtended) {
        const m = DESK_KEY_BY_CODE.get(c);
        if (m && !seen.has(m.label)) {
          seen.add(m.label);
          kpItems.push({ label: m.label, side: m.side, isCenter: CENTER_KEY_CODES.has(c), op: 1 });
        }
      }
      const shown = kpItems.slice(0, 6);
      kpHtml = shown.map((it) => `<span class="gcp-kpop ${it.side}${it.isCenter ? ' center' : ''}">${escHtml(it.label)}</span>`).join('');
    }
    if (kpHtml !== domCache.kpopKey) {
      keyPopupsEl.innerHTML = kpHtml;
      keyPopupsEl.classList.toggle('is-on', Boolean(kpHtml));
      domCache.kpopKey = kpHtml;
      positionFloatingOverlays(true);
    }
    if (kpItems.length > 0 && keyPopupsEl.children.length > 0) {
      const shown = kpItems.slice(0, 6);
      for (let i = 0; i < Math.min(shown.length, keyPopupsEl.children.length); i++) {
        const el = keyPopupsEl.children[i];
        const opStr = shown[i].op.toFixed(2);
        if (el.style.opacity !== opStr) el.style.opacity = opStr;
      }
    }

    // 7. WPM Pill & Goodnight Card
    const wpmOn = isStageVisible && sim.currentWpm >= 10;
    const wpmText = wpmOn ? `⚡ ${sim.currentWpm} WPM` : '';
    if (wpmText !== domCache.wpmText) {
      wpmPillEl.classList.toggle('is-on', wpmOn);
      if (wpmOn) wpmPillEl.textContent = wpmText;
      domCache.wpmText = wpmText;
    }
    const gnOn = isStageVisible && sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done';
    const gnText = gnOn ? t('gnSubFmt', {
      tasks: sim.goodnightSummary.taskCount || 0,
      tok: formatCompactTokens(sim.goodnightSummary.totalTokens || 0),
      usd: formatUsd(sim.goodnightSummary.totalCostUsd || 0),
    }) : '';
    if (gnText !== domCache.gnKey) {
      goodnightCardEl.classList.toggle('is-on', gnOn);
      if (gnOn) shadow.getElementById('gcp-gn-sub').textContent = gnText;
      domCache.gnKey = gnText;
    }

    // 8. Night / Desk-Doze Zzz & Bug Badge
    const sceneMode = state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene;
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

    if (statsOpen && (sim.currentWpm !== domCache.renderedWpm || sim.peakWpm !== domCache.renderedPeakWpm)) statsDirty = true;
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
    const sceneMode = state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene;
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
    const breathPhase = t * breathFreq;
    const breathWave = Math.sin(breathPhase) * 0.8 + fbm1D(t * 0.35, 3.7, 2) * 0.25;
    const breath = breathWave * (ia === 'desk_doze' ? 1.35 : 1.0) * poise;

    const stretchOffsetY = ia === 'stretch_yawn' ? -12.0 * iaEnv : ia === 'shift_posture' ? -6.5 * Math.sin(iaP * Math.PI * 2) : 0;
    const dozeSnortBounce = ia === 'desk_doze' && iaP > 0.82 ? -Math.sin(((iaP - 0.82) / 0.18) * Math.PI) * 5.5 : 0;
    const dozeNodWave = ia === 'desk_doze' ? Math.sin(iaEl * 2.4) * 3.2 * iaEnv : 0;
    const dozeNodY = ia === 'desk_doze' ? (32.0 * smoothStep(Math.min(1, iaP * 3.0)) * smoothStep(Math.min(1, (1 - iaP) * 4.5)) + dozeNodWave + dozeSnortBounce) : 0;
    const radarTiltDeg = ia === 'ear_radar' ? Math.sin(iaP * Math.PI * 2.4) * 8.5 * smoothStep(Math.min(1, iaP * 4)) * smoothStep(Math.min(1, (1 - iaP) * 4))
      : ia === 'peek_master' ? 11.5 * iaEnv : ia === 'music_bob' ? Math.sin(iaEl * 7.2) * 5.8 * iaEnv : ia === 'chin_rest' ? -9.5 * iaEnv
      : ia === 'groom_paw' ? 9.5 * iaEnv : ia === 'play_tail' ? 6.5 * iaEnv : ia === 'count_stars' ? 6.0 * iaEnv : ia === 'double_blink_daze' ? 5.5 * iaEnv : 0;
    const isFishMunch = sim.fishPhase === 'munch';
    const munchBounce = isFishMunch ? Math.abs(Math.sin((sim.fishElapsed - 2.2) * 11.5)) * 4.5 : 0;

    const chairY = sim.sitBounceSpring.pos * 0.18 + breath * 1.4;
    const bodyX = ia === 'shift_posture' ? Math.sin(iaP * Math.PI * 2) * 11.0 * iaEnv : 0;
    const bodyY = breath * 2.2 + sim.sitBounceSpring.pos * 0.22 + stretchOffsetY * 0.85 - munchBounce * 0.4;
    const typingHeadTilt = clamp(sim.typingFocusMix * sim.typingGazeSmoothX * 2.0, -0.9, 0.9);
    const cuteHeadBob = sim.cuteFistMix * Math.sin(t * 7.2) * 2.4;
    const noiseTilt = fbm1D(t * 0.45, 7.1, 2) * 1.1 * poise;
    const headRotDeg = clamp(sim.lookX * 2.5 + Math.sin(t * 1.35) * 0.5 * poise + noiseTilt + typingHeadTilt + radarTiltDeg * 0.65 + cuteHeadBob + (t < sim.dizzyUntil ? Math.sin(t * 16) * 4.5 : 0), -8.5, 8.5);
    const headTx = clamp(sim.lookX * 4.8 + fbm1D(t * 0.4, 1.3, 2) * 1.4 * poise + (ia === 'chin_rest' ? 5.0 * iaEnv : ia === 'peek_master' ? -4.0 * iaEnv : bodyX * 0.35), -6.5, 6.5);
    const headTy = clamp(sim.lookY * 3.2 + bodyY * 0.65 + sim.typingFocusMix * 3.0 + stretchOffsetY * 0.2 + clamp(dozeNodY, -4.0, 10.0) + munchBounce * 0.5 + (ia === 'chin_rest' ? 3.0 * iaEnv : ia === 'peek_master' ? 3.5 * iaEnv : ia === 'music_bob' ? Math.abs(Math.sin(iaEl * 7.2)) * 2.4 : 0), -4.5, 7.0);

    const earBoost = (t < sim.chaseUntil || sim.bugPhase === 'spot') ? 5.5 : (sim.workflowState === 'terminal' ? 2.5 : 0);
    let earL = earBoost, earR = -earBoost;
    if (ia === 'stretch_yawn') { earL -= 11.5 * iaEnv; earR += 11.5 * iaEnv; }
    if (ia === 'ear_radar') {
      const rw = Math.sin(iaEl * 9.5);
      earL -= Math.max(0, rw) * 13.0 * iaEnv;
      earR += Math.max(0, -rw) * 13.0 * iaEnv;
    }
    if (ia === 'music_bob') {
      earL += Math.sin(iaEl * 7.2) * 5.8 * iaEnv;
      earR += Math.sin(iaEl * 7.2) * 5.8 * iaEnv;
    }
    if (sim.cuteFistMix > 0.05) {
      const cuteWig = Math.sin(t * 8.4) * 3.8 * sim.cuteFistMix;
      earL -= cuteWig; earR += cuteWig;
    }
    const twEl = t - sim.twitchStart;
    const earBounceMul = ornament === 'kitten_bows' ? 1.25 : poise;
    if (twEl >= 0 && twEl < 0.28) {
      const tw = Math.sin((twEl / 0.28) * Math.PI) * 6.2 * earBounceMul;
      if (sim.twitchSide === 'left') earL -= tw; else earR += tw;
    }
    const earDrift = fbm1D(t * 0.55, 11.4, 2) * 1.8;
    earL += earDrift;
    earR -= earDrift * 0.7;

    const squashY = clamp(1 + sim.squashSpring.pos, 0.86, 1.16);
    const squashX = 1 / Math.max(0.86, squashY);

    return {
      t, ov, bs, hs, poise, ornament, sceneMode, catAwayRoaming, walkingIn, entX, entY, entAlpha, neckShiftY,
      iaActive, iaEl, iaP, iaEnv, ia, breath, breathWave, breathPhase, stretchOffsetY, dozeNodY, munchBounce,
      chairY, bodyX, bodyY, headRotDeg, headTx, headTy, earL, earR, squashX, squashY,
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

  function getCatchStarStagePos(iaP) {
    const p = clamp(iaP, 0, 1);
    const arc = Math.sin(p * Math.PI);
    return [344 + Math.cos(p * Math.PI * 1.35) * 64, 232 - arc * 56];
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
    const isPerch = st.compactPerch != null ? Boolean(st.compactPerch) : isCompactPerchActive();
    if (!isPerch && sceneMode === 'comfort' && ia !== 'sip_milk_tea') {
      const basePos = activeGeom.milkTea || [168, 818];
      if (milkTeaProp.isLoaded()) {
        const img = milkTeaProp.img;
        const w = 52 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
        c.drawImage(img, px(basePos[0]) - w * 0.5, py(basePos[1] + bodyY * 0.3) - h * 0.5, w, h);
      } else {
        drawStarlightMilkTeaCup(c, px(basePos[0]), py(basePos[1] + bodyY * 0.3), sc * 1.15, t, { held: false });
      }
    }
    if (isHybridV6Manifest(activeManifest) && ia === 'warm_paws' && iaEnv > 0.02) {
      c.save();
      for (let bi = 0; bi < 3; bi++) {
        const bp = ((iaEl * 0.85 + bi * 0.33 + 0.12) % 1);
        const bx = px((activeGeom.neckAnchor?.[0] || 496) + Math.sin(t * 3 + bi * 2.1) * 11);
        const by = py((activeGeom.neckAnchor?.[1] || 408) - 8 - bp * 44);
        const ba = Math.sin(bp * Math.PI) * 0.86 * iaEnv;
        c.fillStyle = `rgba(255, 240, 248, ${ba.toFixed(3)})`;
        c.strokeStyle = `rgba(167, 139, 250, ${(ba * 0.92).toFixed(3)})`;
        c.lineWidth = Math.max(1.0, 1.35 * sc);
        c.beginPath(); c.ellipse(bx, by, (10.0 + bp * 6.0) * sc, (6.5 + bp * 4.2) * sc, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      }
      c.restore();
    }
    if (ia === 'chin_rest') {
      const sx0 = px(612 + Math.sin(iaEl * 2.8) * 6), sy0 = py(328 + Math.cos(iaEl * 2.2) * 5);
      drawCrystalStar(c, sx0, sy0, 9.5 * sc * (0.7 + 0.3 * iaEnv), iaEl * 2.1, 2, 0.92 * iaEnv);
    }
    if (ia === 'catch_star') {
      const [bx0, by0] = getCatchStarStagePos(iaP);
      const catchPulse = iaP > 0.42 && iaP < 0.72 ? Math.sin(((iaP - 0.42) / 0.30) * Math.PI) : 0;
      const sx0 = px(bx0), sy0 = py(by0);
      const rg = c.createRadialGradient(sx0, sy0, 2 * sc, sx0, sy0, (24 + catchPulse * 14) * sc);
      rg.addColorStop(0, `rgba(253, 224, 71, ${(0.58 * iaEnv).toFixed(3)})`);
      rg.addColorStop(0.55, `rgba(192, 132, 252, ${(0.28 * iaEnv).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(56, 189, 248, 0)');
      c.fillStyle = rg;
      c.beginPath(); c.arc(sx0, sy0, (24 + catchPulse * 14) * sc, 0, Math.PI * 2); c.fill();
      for (let ti = 1; ti <= 3; ti++) {
        const [tx0, ty0] = getCatchStarStagePos(Math.max(0, iaP - ti * 0.045));
        drawCrystalStar(c, px(tx0), py(ty0), (9 - ti * 1.7) * sc, iaEl * 3.0 + ti, ti % 3, iaEnv * (0.72 - ti * 0.16));
      }
      drawCrystalStar(c, sx0, sy0, (14 + catchPulse * 5) * sc, iaEl * 3.5, 2, 0.98 * iaEnv);
    }
    if (ia === 'count_stars') {
      const stars = [[646, 194, 0.10, 0], [704, 158, 0.35, 1], [758, 186, 0.58, 2]];
      for (const [bx, by, th, pal] of stars) {
        if (iaP < th) continue;
        const pop = smoothStep(clamp((iaP - th) / 0.16, 0, 1)) * iaEnv;
        drawCrystalStar(c, px(bx), py(by + Math.sin(t * 2.5 + pal) * 4), 19.5 * sc * pop, t * 1.4 + pal, pal, 0.98 * pop);
      }
    }
    if (ia === 'peek_master') {
      const hx = px(ANCHOR_HEAD[0] + 108), hy = py(ANCHOR_HEAD[1] - 12 - Math.sin(iaP * Math.PI) * 14);
      drawHeartSparkle(c, hx, hy, 12.5 * sc * iaEnv, Math.sin(iaEl * 4) * 0.18, 0.95 * iaEnv);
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
      const dpr = fxCanvas.width / Math.max(1, dims.w);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, dims.w, dims.h);
      ctx.save();
      ctx.globalAlpha = clamp(sim.goodnightAlpha, 0, 1);

      const compactPerch = isCompactPerchActive();
      const catAwayRoaming = sim.roamPhase !== 'none';
      const walkingIn = sim.catVisible && !catAwayRoaming && (Math.abs(sim.entranceOffsetX) > 1.5 || sim.entranceAlpha < 0.99);
      const useGlStage = Boolean(glRig && atlasLoaded && !state.squeezed && sim.catVisible && !walkingIn && !catAwayRoaming);

      if (state.squeezed) {
        glCanvas.style.display = 'none';
        reachCanvas.style.display = 'none';
        drawSqueezedPeek(ctx, dims);
      } else if (useGlStage) {
        glCanvas.style.display = 'block';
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
        const keyReachParams = getTypingCenterReachParams();
        const leftTypingBusy = sim.leftDown || (sim.t - sim.leftTypingBusyAt < 0.35);
        glRig.setExternalParams({
          t: st.t,
          reduceMotion: false,
          compactPerch,
          simplifyProps: isSmallScaleSimplified(),
          useArticulatedHands: !isV6 && !state.squeezed && !compactPerch && sim.cuteFistMix < 0.35,
          mouseGrabMix: isV6 ? clamp(sim.mouseGrabMix || 0, 0, 1) : 0,
          mouseWaveDx: sim.mouseWaveDx || 0,
          mouseWaveDy: sim.mouseWaveDy || 0,
          mouseWaveTilt: sim.mouseWaveTilt || 0,
          mouseClickPulse: sim.mouseClickPulse || 0,
          leftTypingBusy,
          activeKeyDxL: keyReachParams.activeKeyDxL,
          activeKeyDxR: keyReachParams.activeKeyDxR,
          centerReachL: keyReachParams.centerReachL,
          centerReachR: keyReachParams.centerReachR,
          camera: { cx: cam.cx, cy: cam.cy, normZoomX: cam.zoomX, normZoomY: cam.zoomY, scale: cam.zoomY },
          lookX: sim.lookX,
          lookY: sim.lookY,
          ParamAngleX: clamp(sim.lookX * 14 + (st.ia === 'look_around' ? Math.sin(st.iaP * Math.PI * 2) * 10 * st.iaEnv : 0) + reachLeanDx * 4.5, -18, 18),
          ParamAngleY: clamp(-sim.lookY * 10 - (st.ia === 'count_stars' ? -9 * st.iaEnv : 0) - reachLeanDy * 3.5, -14, 14),
          ParamAngleZ: clamp(st.headRotDeg + reachAngleZ, -9.5, 9.5),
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
          winkR: st.ia === 'peek_master' ? 0.90 * st.iaEnv : 0,
          cozyMix: sim.cozyMix,
          typingMix: sim.typingPostureMix,
          cuteFistsMix: sim.cuteFistMix,
          idleAction: st.ia,
          idleActionProgress: st.iaP,
          idleGestureEnv,
          sceneMode: st.sceneMode,
          chaseActive: st.t < sim.chaseUntil && st.t >= sim.dizzyUntil,
          reachMix: sim.reachArmMix,
          reachGrabCurl: sim.reachGrabCurl || 0,
          clawSlashSide: chaseSide,
          cursorTargetBx: sim.cursorTargetBx ?? 512,
          cursorTargetBy: sim.cursorTargetBy ?? 360,
          deskCutY: activeGeom.deskCutY,
          breathWave: st.breathWave,
          breathPhase: st.breathPhase,
          bodyScale: st.bs,
          headScale: st.hs,
          hipAnchor: HIP_ANCHOR,
          neckAnchor: NECK_ANCHOR,
          headTx: clamp(st.headTx + reachHeadTx, -7.5, 7.5),
          headTy: clamp(st.headTy + reachHeadTy, -5.0, 7.0),
          earLRotDeg: st.earL,
          earRRotDeg: st.earR,
          chairBouncePos: sim.sitBounceSpring.pos,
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
          arms: {
            left: { ...sim.arms.left, reachMix: leftReachW, idleGestureEnv, alpha: isV6 ? fistHide : fistHide * (1 - gMask.left), reachDeg: leftReachDeg },
            right: { ...sim.arms.right, reachMix: rightReachW, idleGestureEnv, alpha: isV6 ? fistHide : fistHide * (1 - gMask.right), reachDeg: rightReachDeg },
          },
          leftDown: sim.leftDown,
          rightDown: sim.rightDown,
          leftTapPulse: sim.leftTapPulse,
          rightTapPulse: sim.rightTapPulse,
          catAlpha: clamp(sim.goodnightAlpha, 0, 1),
          headpatActive: st.t < sim.headpatUntil,
          showOrbitStars: false,
        });
        const kbDrop = Math.max(sim.leftTapPulse, sim.rightTapPulse) * 1.65;
        if (isV6 && glRig.setKeyboardOverlay) {
          syncDeskKeyboardOverlayLayer(compactPerch, kbDrop);
        }
        glRig.render(st.t, sim.lastDt, false);

        const armJoints = glRig.getArmJoints ? glRig.getArmJoints() : null;
        if (compactPerch) {
          drawCompactPerchShadow(ctx, px, py, sc, st.squashX, st.t);
        } else {
          if (!isV6 && state.keyHudMode === 'desk') drawDeskKeyboardOverlay(ctx, px, py, sc, kbDrop);
          drawDeskMouseAccessory(ctx, px, py, sc, kbDrop, st.t);
        }
        const wipeHide = st.ia === 'wipe_keyboard' ? clamp(1 - activeGestureEnv, 0, 1) : 1;
        if (armJoints && !compactPerch && sim.cuteFistMix < 0.35) {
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
        if (hasIdleGestureHand && !compactPerch && sim.cuteFistMix < 0.35 && sim.reachArmMix < 0.15) {
          drawIdleGestureArms(ctx, px, py, sc, st, armJoints, gMask, activeGestureEnv);
        }
        if (!compactPerch && sim.reachArmMix > 0.01 && sim.cuteFistMix < 0.35 && (isV6 || armJoints)) {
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

        withBodyOverlay(() => drawAgeOrnamentBody(ctx, px, py, sc, state.scale, st.ornament, st.bodyY, st.t));
        if (st.ia === 'ear_radar') {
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
        if (st.sceneMode === 'turbo') {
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
        if (st.t < sim.chaseUntil && st.t >= sim.dizzyUntil) drawStarryChaseEyes(ctx, px, py, sx, sy, sc, st.t, projHead);
        if (st.t < sim.dizzyUntil) drawDizzySpirals(ctx, px, py, sx, sy, sc, st.t, projHead);
        drawAgeOrnamentHead(ctx, px, py, sc, st.ornament, st.t, projHead);

        const isNightSleepVisual = st.sceneMode === 'night' && st.t >= sim.dizzyUntil && st.t >= sim.chaseUntil && st.t >= sim.happyUntil && sim.cuteFistMix < 0.1 && sim.bugPhase === 'none' && sim.fishPhase === 'none' && st.t - sim.lastActivityAt >= 8;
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

        if (sim.cuteFistMix > 0.02) {
          withBodyOverlay(() => {
            if (!isV6) drawCuteFistHands(ctx, px, py, sc, st.bodyY, sim.cuteFistMix, st.t);
            for (const [hx0, hy0, off] of [[340, 376, 0], [652, 376, 1.8]]) {
              const floatUp = ((st.t * 0.8 + off) % 1) * 28;
              const ha = Math.sin(((st.t * 0.8 + off) % 1) * Math.PI) * sim.cuteFistMix * 0.92;
              drawHeartSparkle(ctx, px(hx0 + Math.sin(st.t * 3 + off) * 7), py(hy0 - floatUp), 9.5 * sc, Math.sin(st.t * 2 + off) * 0.2, ha);
            }
          });
        }

        drawIdleMicroActionProps(ctx, px, py, sc, state.scale, st);
        if (sim.bugPhase === 'spot' || sim.bugPhase === 'slap') drawBugSwatGraphic(ctx, px, py, state.scale, kbDrop, st.t);
        if (sim.fishPhase !== 'none') drawStarlightFishFeast(ctx, px, py, sx, sy, sc, st.t);
        drawOrbitStarsAndSparkles(ctx, px, py, sw, sh, sc, st.t);
        if (sim.goodnightPhase !== 'none' && sim.goodnightPhase !== 'done') drawGoodnightLantern(ctx, px, py, state.scale, st.t);
      } else if (atlasLoaded) {
        reachCanvas.style.display = 'none';
        glCanvas.style.display = 'none';
        drawCharacterStage(ctx, dims);
      } else {
        reachCanvas.style.display = 'none';
        glCanvas.style.display = 'none';
      }
      ctx.restore();
    } else {
      reachCanvas.style.display = 'none';
    }
    if (sim.roamPhase !== 'none' && !state.squeezed && !sim.asleepInCorner && state.framing !== 'capsule' && atlasLoaded) {
      drawRoamCat();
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
    const aura = c.createRadialGradient(0, 0, 2 * uSc, 0, 0, 62 * uSc);
    aura.addColorStop(0, 'rgba(253,230,138,0.28)');
    aura.addColorStop(0.42, 'rgba(167,139,250,0.20)');
    aura.addColorStop(0.75, 'rgba(56,189,248,0.12)');
    aura.addColorStop(1, 'rgba(244,114,182,0)');
    c.fillStyle = aura;
    c.beginPath();
    c.arc(0, 0, 62 * uSc, 0, Math.PI * 2);
    c.fill();

    c.rotate(rot - 0.08 + Math.sin(t * 1.1) * 0.04);
    const ringGrad = c.createLinearGradient(-rx, -ry, rx, ry);
    ringGrad.addColorStop(0, '#38bdf8');
    ringGrad.addColorStop(0.34, '#a78bfa');
    ringGrad.addColorStop(0.68, '#f472b6');
    ringGrad.addColorStop(1, '#fde68a');
    c.globalAlpha *= 0.86;
    c.strokeStyle = ringGrad;
    c.lineWidth = Math.max(1.5, 2.8 * uSc);
    c.beginPath();
    c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    c.stroke();

    c.strokeStyle = 'rgba(255,255,255,0.55)';
    c.lineWidth = Math.max(0.8, 1.1 * uSc);
    c.beginPath();
    c.ellipse(0, 0, rx * 0.94, ry * 0.88, 0, 0, Math.PI * 2);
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
    if (glStageActive && !isCompactPerchActive() && !sim.roamPhase?.startsWith?.('stand')) {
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
    const sceneMode = state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene;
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
    const compactPerch = isCompactPerchActive();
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
        if (deskTableProp.isLoaded()) {
          c.drawImage(deskTableProp.img, px(42), py(718), 940 * sx, 255 * sy);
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
    if (isV6) {
      const deskCutY = Number(activeGeom.deskCutY ?? 725);
      if (compactPerch) {
        if (sim.cuteFistMix > 0.02 && layers.pose_cute_fists) {
          v6Pose = ['pose_cute_fists', sim.cuteFistMix, [[0, 0], [1024, 0], [1024, deskCutY], [0, deskCutY]]];
        }
      } else if (!walkingIn) {
        if (sim.cuteFistMix > 0.02 && layers.pose_cute_fists) {
          v6Pose = ['pose_cute_fists', sim.cuteFistMix, null];
        }
      }
    }
    const maxPoseA = v6Pose ? v6Pose[1] : 0;
    const torsoAlpha = maxPoseA < 0.35 ? 1 : Math.max(0, (0.85 - maxPoseA) / 0.50);
    const poseAlpha = Math.min(1, maxPoseA * 1.18);
    if (torsoAlpha > 0.01) {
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
      const winkR = (iaActive && sim.idleAction === 'peek_master') ? 0.90 * iaEnv : 0;
      const v6Exprs = selectActiveV6Expr(layers, {
        blinkMix: sim.blinkSmoothMix,
        winkR,
        happyMix: sim.happyMix,
        cozyMix: sim.cozyMix,
        typingMix: sim.typingPostureMix,
        idleAction: iaActive ? sim.idleAction : 'none',
        sceneMode,
        chaseActive,
      });
      if (!dizzyActive) {
        for (const [eName, eAlpha] of v6Exprs) {
          drawSprite(eName, { alpha: eAlpha, headWarp: true, scaleMode: 'head' });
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

    const kbDrop = walkingIn ? 0 : Math.max(sim.leftTapPulse, sim.rightTapPulse) * 1.65;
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
      const idleSleeveAlpha = maxPoseA < 0.25 ? 1.0 : Math.max(0.0, (0.75 - maxPoseA) / 0.50);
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
      // Left arm smooth cross-fade: idle <-> tap, and idle -> reach (fades cleanly for idle gesture arm)
      if (layers.arm_left_reach) {
        const leftIdleA = clamp((1 - sim.leftArmMix) * (1 - leftReachW) * fistHide * (1 - gMask2d.left), 0, 1);
        const leftTapA = clamp(sim.leftArmMix * (1 - leftReachW) * fistHide * (1 - gMask2d.left), 0, 1);
        if (leftIdleA > 0.01) drawSprite('arm_left_idle', { alpha: leftIdleA, ty: lerp(-breath * 1.1, -6, sim.leftArmMix) + bodyY * 0.5, scaleMode: 'body' });
        if (leftTapA > 0.01) drawSprite('arm_left_tap', { alpha: leftTapA, tx: -sim.leftTapPulse * 1.5 * sim.leftArmMix, ty: lerp(-7, sim.leftTapPulse * 3.5, sim.leftArmMix) + bodyY * 0.5, scaleMode: 'body' });
        if (leftReachW > 0.01) drawSprite('arm_left_reach', { alpha: leftReachW * fistHide, ty: bodyY * 0.5, rotDeg: leftReachDeg, piv: leftPv, scaleMode: 'body' });
      } else {
        const leftTapA = clamp(sim.leftArmMix * (1 - leftReachW) * fistHide * (1 - gMask2d.left), 0, 1);
        const leftIdleA = clamp(((1 - sim.leftArmMix) * (1 - leftReachW) + leftReachW) * fistHide * (1 - gMask2d.left), 0, 1);
        const tiltL = leftReachW > 0.01 ? clamp(leftReachDeg + 4.5 * leftReachW, -9, 9) : 0;
        if (leftIdleA > 0.01) drawSprite('arm_left_idle', { alpha: leftIdleA, ty: lerp(-breath * 1.1, -6, sim.leftArmMix) + bodyY * 0.5, rotDeg: tiltL, piv: leftPv, scaleMode: 'body' });
        if (leftTapA > 0.01) drawSprite('arm_left_tap', { alpha: leftTapA, tx: -sim.leftTapPulse * 1.5 * sim.leftArmMix, ty: lerp(-7, sim.leftTapPulse * 3.5, sim.leftArmMix) + bodyY * 0.5, scaleMode: 'body' });
      }

      // Right arm smooth cross-fade + mouse accessory tracking
      if (layers.arm_right_reach) {
        const rightIdleA = clamp((1 - sim.rightArmMix) * (1 - rightReachW) * fistHide * (1 - gMask2d.right), 0, 1);
        const rightTapA = clamp(sim.rightArmMix * (1 - rightReachW) * fistHide * (1 - gMask2d.right), 0, 1);
        if (rightIdleA > 0.01) drawSprite('arm_right_idle', { alpha: rightIdleA, tx: rightMouseTx, ty: lerp(-breath * 1.1, -6, sim.rightArmMix) + bodyY * 0.5 + rightMouseTy, rotDeg: rightMouseRot, piv: rightPv, scaleMode: 'body' });
        if (rightTapA > 0.01) drawSprite('arm_right_tap', { alpha: rightTapA, tx: sim.rightTapPulse * 1.5 * sim.rightArmMix, ty: lerp(-7, sim.rightTapPulse * 3.5, sim.rightArmMix) + bodyY * 0.5, scaleMode: 'body' });
        if (rightReachW > 0.01) drawSprite('arm_right_reach', { alpha: rightReachW * fistHide, ty: bodyY * 0.5, rotDeg: rightReachDeg, piv: rightPv, scaleMode: 'body' });
      } else {
        const rightTapA = clamp(sim.rightArmMix * (1 - rightReachW) * fistHide * (1 - gMask2d.right), 0, 1);
        const rightIdleA = clamp(((1 - sim.rightArmMix) * (1 - rightReachW) + rightReachW) * fistHide * (1 - gMask2d.right), 0, 1);
        const tiltR = rightReachW > 0.01 ? clamp(rightReachDeg - 4.5 * rightReachW, -9, 9) : rightMouseRot;
        if (rightIdleA > 0.01) drawSprite('arm_right_idle', { alpha: rightIdleA, tx: rightMouseTx, ty: lerp(-breath * 1.1, -6, sim.rightArmMix) + bodyY * 0.5 + rightMouseTy, rotDeg: tiltR, piv: rightPv, scaleMode: 'body' });
        if (rightTapA > 0.01) drawSprite('arm_right_tap', { alpha: rightTapA, tx: sim.rightTapPulse * 1.5 * sim.rightArmMix, ty: lerp(-7, sim.rightTapPulse * 3.5, sim.rightArmMix) + bodyY * 0.5, scaleMode: 'body' });
      }
      if (gMask2d.left > 0.02 || gMask2d.right > 0.02) {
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
    if (sim.fishPhase !== 'none') drawStarlightFishFeast(c, px, py, sx, sy, sc, t);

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

  function drawRoamSolidHands(c, px, py, sc, pose, walkPhase, t) {
    if (isHybridV6Manifest(activeManifest)) return;
    const layers = activeLayers;
    const sleeveCol = '#2e2a5e';
    const cuffCol = '#ddd6fe';
    const isHoldingOrReaching = pose.phase === 'reach_pickup' || pose.phase === 'inspect_hold' || (pose.phase === 'return_chair' && pose.reachMix > 0.05);
    const drawRigArm = (name, piv, rotDeg, tx = 0, ty = 0) => {
      const meta = layers[name];
      if (!meta) return false;
      c.save();
      const rx = px(piv[0]), ry = py(piv[1]);
      c.translate(rx, ry);
      c.rotate((rotDeg * Math.PI) / 180);
      c.translate(-rx, -ry);
      c.drawImage(atlasImg, ...meta.atlas, px(meta.orig[0] + tx), py(meta.orig[1] + ty), meta.orig[2] * sc, meta.orig[3] * sc);
      c.restore();
      return true;
    };

    if (!isHoldingOrReaching) {
      const swing = Math.sin(walkPhase) * 16;
      drawRigArm('arm_left_idle', PIVOTS.arm_left_idle || [400, 526], -swing, 0, -18);
      drawRigArm('arm_right_idle', PIVOTS.arm_right_idle || [624, 526], swing, 0, -18);
      return;
    }

    const rMix = clamp(pose.reachMix, 0, 1);
    const reachDown = pose.phase === 'reach_pickup' ? rMix : (pose.phase === 'return_chair' ? rMix * 0.45 : 0);
    const leftPv = PIVOTS.arm_left_reach || PIVOTS.arm_left_idle || [400, 526];
    const rightPv = PIVOTS.arm_right_reach || PIVOTS.arm_right_idle || [624, 526];

    // Use real painted reach arms (or rotated real idle arms on Academy) + articulated skin-toned hands/fingers
    if (layers.arm_left_reach && layers.arm_right_reach) {
      const rotBase = pose.phase === 'inspect_hold' ? 32 : lerp(8, 52, reachDown);
      drawRigArm('arm_left_reach', leftPv, -rotBase, 42 * rMix, 78 * rMix);
      drawRigArm('arm_right_reach', rightPv, rotBase, -42 * rMix, 78 * rMix);
    } else {
      const rotBase = pose.phase === 'inspect_hold' ? -26 : lerp(-8, -42, reachDown);
      drawRigArm('arm_left_idle', leftPv, rotBase, 26 * rMix, -12 + 28 * reachDown);
      drawRigArm('arm_right_idle', rightPv, -rotBase, -26 * rMix, -12 + 28 * reachDown);
    }

    // Articulated solid human hands & fingers gripping/holding the word card directly between palms
    const palmSpan = pose.phase === 'inspect_hold' ? 185 : lerp(225, 190, reachDown);
    const palmYRig = pose.phase === 'inspect_hold' ? (612 + Math.sin(t * 3.4) * 10) : lerp(632, 702, reachDown);
    for (const sgn of [-1, 1]) {
      const hx = px(512 + sgn * palmSpan), hy = py(palmYRig);
      c.save();
      c.translate(hx, hy);
      c.rotate(sgn * (pose.phase === 'inspect_hold' ? -0.16 : -0.34));
      // Sleeve cuff bridge
      drawBox(c, sgn * 10 * sc - 14 * sc, -13 * sc, 28 * sc, 22 * sc, 6 * sc, sleeveCol, '#1c1836', Math.max(0.9, 1.3 * sc));
      drawBox(c, sgn * 4 * sc - 12 * sc, -11 * sc, 24 * sc, 9 * sc, 3 * sc, cuffCol, '#312e81', Math.max(0.8, 1.1 * sc));
      // Solid peach-ivory palm
      c.fillStyle = '#fde8dc';
      c.strokeStyle = '#4c1d95';
      c.lineWidth = Math.max(1.0, 1.4 * sc);
      c.beginPath(); c.ellipse(-sgn * 14 * sc, 2 * sc, 15 * sc, 12 * sc, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      // 4 articulated fingers cradling the word edge
      for (let fi = 0; fi < 4; fi++) {
        const fy = (-7 + fi * 5.2) * sc;
        const fx = (-sgn * (24 + (fi === 1 || fi === 2 ? 3 : 0))) * sc;
        c.fillStyle = '#fde2d4';
        c.beginPath(); c.ellipse(fx, fy, 7.2 * sc, 3.3 * sc, sgn * 0.1, 0, Math.PI * 2); c.fill(); c.stroke();
      }
      // Thumb on top edge
      c.fillStyle = '#fde8dc';
      c.beginPath(); c.ellipse(-sgn * 19 * sc, -10 * sc, 6.8 * sc, 3.8 * sc, -sgn * 0.35, 0, Math.PI * 2); c.fill(); c.stroke();
      c.restore();
    }
  }

  function drawRoamCloudCushion(c, cxPx, cyPx, sc, t, backOnly = false) {
    const rx = 250 * sc;
    const ry = 88 * sc;
    c.save();
    c.translate(cxPx, cyPx);
    if (!backOnly) {
      const aura = c.createRadialGradient(0, 6 * sc, rx * 0.2, 0, 6 * sc, rx * 1.25);
      aura.addColorStop(0, 'rgba(233, 213, 255, 0.38)');
      aura.addColorStop(0.65, 'rgba(196, 181, 253, 0.14)');
      aura.addColorStop(1, 'rgba(196, 181, 253, 0)');
      c.fillStyle = aura;
      c.beginPath(); c.ellipse(0, 8 * sc, rx * 1.25, ry * 1.45, 0, 0, Math.PI * 2); c.fill();
    }
    const grad = c.createLinearGradient(0, -ry * 0.9, 0, ry * 0.95);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.55, '#f5f3ff');
    grad.addColorStop(1, '#e9d5ff');
    c.fillStyle = grad;
    c.strokeStyle = '#c4b5fd';
    c.lineWidth = Math.max(1.2, 7.5 * sc);
    c.lineJoin = 'round';
    const puffs = backOnly
      ? [[0, -ry * 0.18, rx * 0.92, ry * 0.68], [-rx * 0.56, 0, rx * 0.48, ry * 0.58], [rx * 0.56, 0, rx * 0.48, ry * 0.58]]
      : [[-rx * 0.52, ry * 0.16, rx * 0.42, ry * 0.46], [rx * 0.52, ry * 0.16, rx * 0.42, ry * 0.46], [0, ry * 0.22, rx * 0.68, ry * 0.50]];
    for (const [ox, oy, prx, pry] of puffs) {
      c.beginPath(); c.ellipse(ox, oy, prx, pry, 0, 0, Math.PI * 2); c.fill(); c.stroke();
    }
    if (!backOnly) {
      drawCrystalStar(c, -rx * 0.84, ry * 0.05 + Math.sin(t * 4.1) * 14 * sc, 26 * sc, t * 1.8, 0, 0.90);
      drawCrystalStar(c, rx * 0.84, ry * 0.05 - Math.sin(t * 4.1) * 14 * sc, 24 * sc, -t * 1.8, 1, 0.90);
      drawCrystalStar(c, -rx * 0.22, ry * 0.54, 18 * sc, t * 2.2, 2, 0.84);
    }
    c.restore();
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
    const layers = activeLayers;
    const pose = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan);
    const isWalking = pose.phase === 'stand_walk_out' || pose.phase === 'walk_top' || pose.phase === 'step_on_words' || (pose.phase === 'return_chair' && pose.walkPhase > 0.01);
    const isJumping = pose.phase === 'jump_to_edge' || (pose.phase === 'return_chair' && pose.u >= 0.26 && pose.u < 0.62);
    const landingSquash = pose.phase === 'jump_to_edge' && pose.u > 0.84 ? Math.sin(((pose.u - 0.84) / 0.16) * Math.PI) * 0.09 : 0;

    // Use finalized 4-frame full-body roam sprites (512x512, shoe baseline y=486, facing left natively) when loaded
    let activeRoamProp = null;
    if (pose.phase === 'reach_pickup' && roamPickupProp.isLoaded()) activeRoamProp = roamPickupProp;
    else if (pose.phase === 'inspect_hold' && roamInspectProp.isLoaded()) activeRoamProp = roamInspectProp;
    else if (isJumping && roamWalkBProp.isLoaded()) activeRoamProp = roamWalkBProp;
    else if (isWalking) {
      const useB = (Math.floor(pose.walkPhase / Math.PI) % 2) === 1;
      activeRoamProp = useB
        ? (roamWalkBProp.isLoaded() ? roamWalkBProp : (roamWalkAProp.isLoaded() ? roamWalkAProp : null))
        : (roamWalkAProp.isLoaded() ? roamWalkAProp : (roamWalkBProp.isLoaded() ? roamWalkBProp : null));
    } else if (roamWalkAProp.isLoaded()) {
      activeRoamProp = roamWalkAProp;
    }
    if (activeRoamProp) {
      const half = ROAM_BOX_SIZE * 0.5;
      const shoeY = ROAM_BOX_SIZE * (486 / 512);
      const jumpFrac = pose.phase === 'jump_to_edge'
        ? Math.sin(pose.u * Math.PI)
        : (pose.phase === 'return_chair' && isJumping ? Math.sin(((pose.u - 0.26) / 0.36) * Math.PI) : 0);
      const shadowScale = 1 - jumpFrac * 0.42;
      const shadowAlpha = 0.28 * (1 - jumpFrac * 0.58);
      c.save();
      const sRad = Math.max(12, ROAM_BOX_SIZE * 0.22 * shadowScale);
      const sg = c.createRadialGradient(half, shoeY, 1, half, shoeY, sRad);
      sg.addColorStop(0, `rgba(49, 46, 129, ${shadowAlpha.toFixed(3)})`);
      sg.addColorStop(0.6, `rgba(79, 70, 229, ${(shadowAlpha * 0.42).toFixed(3)})`);
      sg.addColorStop(1, 'rgba(79, 70, 229, 0)');
      c.fillStyle = sg;
      c.beginPath();
      c.ellipse(half, shoeY, sRad, Math.max(4, sRad * 0.22), 0, 0, Math.PI * 2);
      c.fill();
      c.restore();

      const walkBounce = isWalking ? Math.abs(Math.sin(pose.walkPhase)) * -5 : 0;
      const tiltDeg = pose.phase === 'inspect_hold' ? Math.sin(t * 2.2) * 1.8 : pose.leanDeg;
      c.save();
      c.translate(half, shoeY + walkBounce);
      c.scale((pose.facingRight ? -1 : 1) * (1 + landingSquash), 1 - landingSquash * 0.85);
      c.rotate((tiltDeg * Math.PI) / 180);
      c.drawImage(activeRoamProp.img, -half, -shoeY, ROAM_BOX_SIZE, ROAM_BOX_SIZE);
      c.restore();

      if (pose.phase === 'inspect_hold' && pose.holdWord && sim.roamWord) {
        drawCrystalStar(c, ROAM_BOX_SIZE * 0.28, ROAM_BOX_SIZE * 0.37 + Math.sin(t * 4.5) * 2.2, 6.2, t * 2.2, 2, 0.92);
        drawCrystalStar(c, ROAM_BOX_SIZE * 0.72, ROAM_BOX_SIZE * 0.37 - Math.sin(t * 4.5) * 2.2, 6.2, -t * 2.2, 1, 0.92);
      }
      return;
    }

    const bobY = isWalking ? Math.abs(Math.sin(pose.walkPhase)) * -18 : isJumping ? -12 : Math.sin(t * 3.4) * 7;

    const ov = Number(sim.milestone.overallScale || 1);
    const bs = Number(sim.milestone.torsoScale || sim.milestone.bodyScale || 1) * ov;
    const hs = Number(sim.milestone.headScale || 1) * ov;
    const ornament = sim.milestone.ornament || 'kitten_bows';
    const span = 960;
    const sc = ROAM_BOX_SIZE / span;
    const half = ROAM_BOX_SIZE * 0.5;
    const cx = 512, cy = 468 + bobY;
    const px = (bx) => half + (bx - cx) * sc;
    const py = (by) => half + (by - cy) * sc;

    // Sparkling paw-star footprints during step_on_words
    if (pose.phase === 'step_on_words' || (pose.phase === 'reach_pickup' && pose.u < 0.5)) {
      const fpCount = pose.phase === 'step_on_words' ? (pose.stepIdx || 1) : 2;
      for (let i = 0; i < fpCount; i++) {
        const fx = px(445 + i * 72), fy = py(838 - i * 16);
        const fa = 0.55 + 0.35 * Math.sin(t * 8 - i);
        drawCrystalStar(c, fx, fy, 7.2 * sc * 3.8, t * 2 + i, i % 3, fa);
      }
    }

    const neckShiftY = (NECK_ANCHOR[1] - HIP_ANCHOR[1]) * (bs - 1);
    const drawPart = (name, o = {}) => {
      const meta = layers[name];
      if (!meta) return;
      c.save();
      const sm = o.scaleMode || 'none';
      if (sm === 'body' && Math.abs(bs - 1) > 0.001) {
        const ax = px(HIP_ANCHOR[0]), ay = py(HIP_ANCHOR[1]); c.translate(ax, ay); c.scale(bs, bs); c.translate(-ax, -ay);
      } else if (sm === 'head' && Math.abs(hs - 1) > 0.001) {
        c.translate(0, neckShiftY * sc);
        const ax = px(NECK_ANCHOR[0]), ay = py(NECK_ANCHOR[1]); c.translate(ax, ay); c.scale(hs, hs); c.translate(-ax, -ay);
      }
      if (o.rotDeg && o.piv) {
        const rx = px(o.piv[0]), ry = py(o.piv[1]);
        c.translate(rx, ry); c.rotate((o.rotDeg * Math.PI) / 180); c.translate(-rx, -ry);
      }
      if (o.clipPts) { polyPath(c, o.clipPts, px, py); c.clip(); }
      c.drawImage(atlasImg, ...meta.atlas, px(meta.orig[0] + (o.tx || 0)), py(meta.orig[1] + (o.ty || 0)), meta.orig[2] * sc, meta.orig[3] * sc);
      c.restore();
    };

    c.save();
    c.translate(half, 148);
    c.scale(1 + landingSquash, 1 - landingSquash * 0.85);
    c.rotate((pose.leanDeg * Math.PI) / 180);
    c.translate(-half, -148);

    const isV6 = isHybridV6Manifest(activeManifest);
    const deskCutY = Number(activeGeom.deskCutY ?? 724);
    const midXRoam = Number(PIVOTS.torso_body?.[0] ?? HIP_ANCHOR[0] ?? 500);
    // Subtle soft ground contact shadow replacing the flat procedural ring cloud cushion
    if (isV6) {
      c.save();
      const sg = c.createRadialGradient(px(midXRoam), py(deskCutY + 14), 2, px(midXRoam), py(deskCutY + 14), 190 * sc);
      sg.addColorStop(0, 'rgba(49, 46, 129, 0.24)');
      sg.addColorStop(0.55, 'rgba(99, 102, 241, 0.11)');
      sg.addColorStop(1, 'rgba(99, 102, 241, 0)');
      c.fillStyle = sg;
      c.beginPath(); c.ellipse(px(midXRoam), py(deskCutY + 14), 190 * sc, 42 * sc, 0, 0, Math.PI * 2); c.fill();
      c.restore();
    }
    drawPart('tail', { rotDeg: Math.sin(t * 9.5) * 7.5, piv: PIVOTS.tail || [798, 695], scaleMode: 'body' });
    if (!isV6) {
      drawRoamLegs(c, px, py, sc, pose.walkPhase, isWalking);
    }
    drawPart('hair_back', { tx: Math.sin(t * 2.5) * 3, scaleMode: 'body' });
    const roamTorsoClip = isV6
      ? [[260, 360], [760, 360], [760, deskCutY], [260, deskCutY]]
      : (activeGeom.torsoWalkClip || [[350, 380], [674, 380], [668, 565], [648, 700], [630, 745], [394, 745], [376, 700], [356, 565]]);
    drawPart('torso_body', { clipPts: roamTorsoClip, scaleMode: 'body' });
    drawAgeOrnamentBody(c, px, py, sc, sc, ornament, 0, t);

    const earLift = isJumping ? 7.5 : 0;
    const earW = Math.sin(t * 5.2) * 3.5;
    drawPart('ear_left', { rotDeg: -earW - earLift, piv: PIVOTS.ear_left || [418, 165], scaleMode: 'head' });
    drawPart('ear_right', { rotDeg: earW + earLift, piv: PIVOTS.ear_right || [606, 165], scaleMode: 'head' });
    drawPart('head_base', { scaleMode: 'head' });
    if (isV6) {
      const roamExprs = selectActiveV6Expr(layers, {
        happyMix: pose.phase === 'inspect_hold' ? 0.95 : 0,
        idleAction: pose.phase === 'reach_pickup' ? 'look_around' : 'none',
      });
      for (const [eName, eAlpha] of roamExprs) {
        drawPart(eName, { alpha: eAlpha, scaleMode: 'head' });
      }
    } else if (layers.sclera_L) {
      drawPart('blush', { scaleMode: 'head' });
      drawPart('face_happy', { scaleMode: 'head' });
      drawPart('brow_L', { scaleMode: 'head' });
      drawPart('brow_R', { scaleMode: 'head' });
      drawPart('hair_bangs_front', { scaleMode: 'head' });
    } else {
      drawPart('eye_iris_L', { tx: pose.phase === 'inspect_hold' ? 0 : 2.0, ty: pose.phase === 'reach_pickup' ? 3.2 : 1.5, scaleMode: 'head' });
      drawPart('eye_iris_R', { tx: pose.phase === 'inspect_hold' ? 0 : 2.0, ty: pose.phase === 'reach_pickup' ? 3.2 : 1.5, scaleMode: 'head' });
      drawPart('eye_lids_mask', { scaleMode: 'head' });
      drawPart('face_happy', { scaleMode: 'head' });
    }
    drawPart('ahoge', { rotDeg: Math.sin(t * 4.5) * 4.5, piv: PIVOTS.ahoge || [506, 106], scaleMode: 'head' });
    drawPart('hair_lock_left', { rotDeg: Math.sin(t * 2.2) * 2.0, piv: PIVOTS.hair_lock_left || [398, 345], scaleMode: 'head' });
    drawPart('hair_lock_right', { rotDeg: -Math.sin(t * 2.2) * 2.0, piv: PIVOTS.hair_lock_right || [624, 345], scaleMode: 'head' });
    c.save();
    if (Math.abs(hs - 1) > 0.001) {
      c.translate(0, neckShiftY * sc);
      const ax = px(NECK_ANCHOR[0]), ay = py(NECK_ANCHOR[1]); c.translate(ax, ay); c.scale(hs, hs); c.translate(-ax, -ay);
    }
    drawAgeOrnamentHead(c, px, py, sc, ornament, t);
    c.restore();

    if (isV6) {
      if ((pose.phase === 'inspect_hold' || pose.phase === 'reach_pickup') && layers.pose_cute_fists) {
        drawPart('pose_cute_fists', { clipPts: roamTorsoClip, scaleMode: 'body' });
      } else {
        const swing = isWalking ? Math.sin(pose.walkPhase) * 14 : (isJumping ? -18 : 0);
        const shL = ARM_KINEMATICS.L?.shoulder || [396, 468];
        const shR = ARM_KINEMATICS.R?.shoulder || [604, 468];
        drawPart('idle_hand_L', { rotDeg: -swing, piv: shL, clipPts: roamTorsoClip, scaleMode: 'body' });
        drawPart('idle_hand_R', { rotDeg: swing, piv: shR, clipPts: roamTorsoClip, scaleMode: 'body' });
      }
    } else {
      drawRoamSolidHands(c, px, py, sc, pose, pose.walkPhase, t);
    }
    c.restore();

    if (pose.holdWord && sim.roamWord) {
      drawCrystalStar(c, 34, 110 + Math.sin(t * 4.5) * 3, 6.2, t * 2.2, 2, 0.92);
      drawCrystalStar(c, 146, 110 - Math.sin(t * 4.5) * 3, 6.2, -t * 2.2, 1, 0.92);
    }
  }

  function drawDizzySpirals(c, px, py, sx, sy, sc, t, projHead = null) {
    for (const [ec, rad] of [[EYE_L, EYE_RAD_L], [EYE_R, EYE_RAD_R]]) {
      let cx, cy, rx, ry, rot = 0;
      if (projHead) {
        const [wcx, wcy] = projHead(ec[0], ec[1], 0.26);
        const [wrx, wry] = projHead(ec[0] + rad[0] * 0.90, ec[1], 0.26);
        const [wdx, wdy] = projHead(ec[0], ec[1] + rad[1] * 0.90, 0.26);
        cx = px(wcx); cy = py(wcy);
        rx = Math.max(2.5, Math.hypot(px(wrx) - cx, py(wry) - cy));
        ry = Math.max(2.2, Math.hypot(px(wdx) - cx, py(wdy) - cy));
        rot = Math.atan2(py(wry) - cy, px(wrx) - cx);
      } else {
        cx = px(ec[0]); cy = py(ec[1]);
        rx = Math.max(2.5, rad[0] * 0.90 * sx); ry = Math.max(2.2, rad[1] * 0.90 * sy);
      }
      c.save();
      c.translate(cx, cy);
      if (rot) c.rotate(rot);
      c.fillStyle = 'rgba(255,250,255,.96)'; c.strokeStyle = 'rgba(30,27,75,.92)'; c.lineWidth = Math.max(0.85, 2.2 * sc);
      c.beginPath(); c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      c.beginPath();
      for (let i = 0; i <= 30; i++) {
        const u = i / 30, ang = t * 11.5 + u * 3.3 * Math.PI;
        const x = Math.cos(ang) * rx * 0.78 * u, y = Math.sin(ang) * ry * 0.78 * u;
        if (i === 0) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.strokeStyle = '#4338ca'; c.lineWidth = Math.max(1.0, 3.6 * sc); c.lineCap = 'round'; c.stroke();
      c.restore();
    }
    const headTopY = Math.max(24, (activeManifest.headBounds?.[1] || 38) - 8);
    let hx, hy, starR = 13 * sc, orbitRx = 62 * sc, orbitRy = 16 * sc;
    if (projHead) {
      const [whx, why] = projHead(ANCHOR_HEAD[0], headTopY, 0.24);
      const [wrx, wry] = projHead(ANCHOR_HEAD[0] + 62, headTopY, 0.24);
      const [wdx, wdy] = projHead(ANCHOR_HEAD[0], headTopY + 16, 0.24);
      hx = px(whx); hy = py(why);
      orbitRx = Math.hypot(px(wrx) - hx, py(wry) - hy);
      orbitRy = Math.hypot(px(wdx) - hx, py(wdy) - hy);
      starR = Math.max(2.6, orbitRx * (13 / 62));
    } else {
      hx = px(ANCHOR_HEAD[0]); hy = py(headTopY);
    }
    for (let i = 0; i < 3; i++) {
      const ang = t * 4.5 + i * ((Math.PI * 2) / 3);
      drawCrystalStar(c, hx + Math.cos(ang) * orbitRx, hy + Math.sin(ang) * orbitRy, starR, ang, i, 0.95);
    }
  }

  const _part_props = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createPropsRenderer)(overlayStageCtx);
  const { drawBugSwatGraphic, drawDeskKeyboardOverlay, drawGoodnightLantern, drawSqueezedPeek, drawStarlightFishFeast, syncDeskKeyboardOverlayLayer } = _part_props;

  const _part_menu = (globalThis.__GeminiCatOverlayParts && globalThis.__GeminiCatOverlayParts.createMenuUi)(overlayUiCtx);
  const { buildContextMenu, closeContextMenu, openMenuFolder } = _part_menu;

  let dragging = false, dragMoved = false, pressGlobal = [0, 0], pressOffset = [0, 0], pressLocal = [0, 0];
  const onCanvasDown = (e) => {
    if (e.button === 2) {
      e.preventDefault(); buildContextMenu(); menuEl.classList.add('is-open');
      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      menuEl.style.left = `${clamp(e.clientX, 8, Math.max(8, vw - (menuEl.offsetWidth || 236) - 8))}px`;
      menuEl.style.top = `${clamp(e.clientY, 8, Math.max(8, vh - (menuEl.offsetHeight || 240) - 8))}px`;
      return;
    }
    if (e.button !== 0 || state.locked) return;
    closeContextMenu();
    const r = hostEl.getBoundingClientRect();
    dragging = true; dragMoved = false; pressGlobal = [e.clientX, e.clientY];
    pressOffset = [e.clientX - r.left, e.clientY - r.top]; pressLocal = [e.clientX - r.left, e.clientY - r.top];
    sim.dragPrevX = e.clientX; sim.dragPrevY = e.clientY; sim.dragPrevT = performance.now();
    canvas.classList.add('is-drag');
  };
  const onGlobalMouseDown = (e) => {
    if (state.mouseTracking === false) return;
    if (e.button === 0) sim.mouseLeftFlash = 1;
    else if (e.button === 2) sim.mouseRightFlash = 1;
    sim.mouseClickPulse = 1;
    sim.lastMouseWaveT = sim.t;
    const [mx0, my0] = activeGeom.deskMouse || [796, 814];
    if (sim.catVisible && !state.squeezed && !sim.asleepInCorner) {
      spawnSparkles(mx0 + sim.mouseSmoothX * 22, my0 - 10 + sim.mouseSmoothY * 10, 3, 28);
    }
  };
  const onDocMouseMove = (e) => {
    const vw = Math.max(320, root.innerWidth || 1200), vh = Math.max(240, root.innerHeight || 800);
    sim.mouseNormX = clamp((e.clientX / vw) * 2 - 1, -1, 1);
    sim.mouseNormY = clamp((e.clientY / vh) * 2 - 1, -1, 1);
    if (state.mouseTracking !== false) sim.lastMouseWaveT = sim.t;

    const r = canvas.getBoundingClientRect();
    const rx = e.clientX - (r.left + r.width * 0.5), ry = e.clientY - (r.top + r.height * 0.28);
    sim.targetLookX = clamp(rx / 380, -1, 1); sim.targetLookY = clamp(ry / 260, -1, 1);
    if (r.width > 0 && r.height > 0) {
      const cam = getCameraProj(r.width, Math.max(1, r.height));
      sim.cursorTargetBx = cam.cx + ((((e.clientX - r.left) / r.width) * 2 - 1) * 512) / Math.max(0.01, cam.zoomX);
      sim.cursorTargetBy = cam.cy + ((((e.clientY - r.top) / r.height) * 2 - 1) * 512) / Math.max(0.01, cam.zoomY);
      sim.lastCursorMoveT = sim.t;
    }
    if (Math.abs(sim.targetLookX - sim.lookX) > 0.08 || Math.abs(sim.targetLookY - sim.lookY) > 0.08) sim.lastActivityAt = sim.t;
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
    if (!dragging) return;
    dragging = false; canvas.classList.remove('is-drag');
    if (dragMoved) {
      triggerSquashImpulse(-1.85);
      spawnSparkles(ANCHOR_HEAD[0], ANCHOR_HEAD[1] + 60, 5, 38);
      saveState({ x: state.x, y: state.y });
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
    if (!path.includes(menuEl) && !path.includes(submenuEl) && !path.includes(subsubmenuEl)) closeContextMenu();
  };
  const onWindowResize = () => {
    if (sim.roamPhase !== 'none') retreatComposerRoam();
    applyHostPosition(getCanvasDims(), true);
  };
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
    if (e.ctrlKey && e.shiftKey) {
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
        else setWhisper(t('noTaskRecordWhisper'), 3.0);
        return;
      }
      if (k === 'K') { e.preventDefault(); const o = ['desk', 'compact', 'full', 'bubble', 'hidden']; saveState({ keyHudMode: o[(o.indexOf(state.keyHudMode) + 1) % o.length] }); resizeCanvas(); return; }
      if (k === 'F') { e.preventDefault(); const o = ['full', 'half', 'micro', 'capsule'], n = o[(o.indexOf(state.framing) + 1) % o.length]; saveState({ framing: n }); if (n !== 'capsule') setCameraPreset(n); resizeCanvas(); return; }
      if (k === 'S') { e.preventDefault(); setSqueezed(!state.squeezed, true); return; }
      if (k === 'G') { e.preventDefault(); startGoodnightRitual(sim.goodnightSummary); return; }
    }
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
  const statsFlushTimer = setInterval(flushStatsDelta, 1500);
  const onPageHide = () => flushStatsDelta();

  let rafId = 0, lastNow = performance.now(), lastRenderAt = 0, lastDomPoll = 0, lastIncompletePoll = 0;
  function getTargetFpsCap() {
    if (sim.asleepInCorner || state.framing === 'capsule') return 4;
    if (state.focusMode) {
      const focusActive = dragging || sim.pressedExtended.size > 0 || sim.t - sim.lastTypingAt < 1.0;
      return focusActive ? 60 : 12;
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
    const isActive = dragging || isBlending || sim.entranceActive || sim.roamPhase !== 'none' || sim.pressedExtended.size > 0 ||
      sim.sparkles.length > 0 || sim.keyGlows.size > 0 || sim.keyRipples.length > 0 ||
      sim.keyBubbles.length > 0 || sim.bugPhase !== 'none' || sim.goodnightPhase !== 'none' ||
      sim.idleAction !== 'none' || sim.fishPhase !== 'none' ||
      sim.t < sim.leftTapHoldUntil || sim.t < sim.rightTapHoldUntil || sim.t < sim.cuteFistsUntil ||
      sim.t < sim.tailPetUntil || sim.t < sim.bellyPetUntil ||
      (sim.speechDur > 0 && sim.t < sim.speechStartT + sim.speechDur) ||
      Math.abs(sim.squashSpring.pos) > 0.005 || Math.abs(sim.squashSpring.vel) > 0.02 ||
      sim.mouseLeftFlash > 0.02 || sim.mouseRightFlash > 0.02 ||
      Math.abs(sim.mouseSmoothX - sim.mouseNormX) > 0.02 || Math.abs(sim.mouseSmoothY - sim.mouseNormY) > 0.02 ||
      Math.abs(sim.tailSpring.pos) > 0.25 || Math.abs(sim.tailSpring.vel) > 1 ||
      Math.abs(sim.bellySpring.pos) > 0.25 || Math.abs(sim.bellySpring.vel) > 1 ||
      sim.t < sim.dizzyUntil || sim.t < sim.chaseUntil ||
      Math.abs(sim.targetCam.scale - sim.curScale) > 0.01 || sim.t - sim.lastActivityAt < 2.5;
    return isActive ? 60 : 24;
  }

  function reportOverlayStatus() {
    const r = canvas.getBoundingClientRect();
    postToHost({
      type: 'overlay.status', version: OVERLAY_VERSION, theme: OVERLAY_THEME,
      mounted: Boolean(document.getElementById(HOST_ID)), atlasLoaded,
      rendererType: glRig ? glRig.getRendererType() : '2d',
      compactPerch: isCompactPerchActive(),
      activeIdleAction: sim.idleAction,
      mouthViseme: sim.mouthViseme,
      happyMix: Number(sim.happyMix.toFixed(3)),
      blinkMix: Number(sim.blinkSmoothMix.toFixed(3)),
      skin: state.skin, scale: state.scale, language: state.language, locale: getLocale(),
      squeezed: state.squeezed, framing: state.framing, keyHudMode: state.keyHudMode, style: activeManifest.style || 'chibi-soft',
      rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      viewport: { width: root.innerWidth || 0, height: root.innerHeight || 0 },
    });
  }

  function computeV6TypingTarget(side, pts, kin, bs) {
    const idle = kin.idleTarget || (side === 'L' ? [366, 755] : [634, 755]);
    const handLen = Math.max(12, Number(kin.handLength) || 48);
    if (!pts.length) {
      return [idle[0] + (side === 'L' ? 6 : -6), idle[1]];
    }
    const avgX = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const avgY = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const restWorldX = HIP_ANCHOR[0] + (idle[0] - HIP_ANCHOR[0]) * bs;
    const restWorldY = HIP_ANCHOR[1] + (idle[1] + handLen * 0.38 - HIP_ANCHOR[1]) * bs;
    const worldDx = side === 'L'
      ? clamp((avgX - restWorldX) * 0.56, -20, 52)
      : clamp((avgX - restWorldX) * 0.56, -52, 20);
    const worldDy = clamp((avgY - restWorldY) * 0.62, -16, 16);
    return [idle[0] + worldDx / bs, idle[1] + worldDy / bs];
  }

  function tick(now) {
    if (document.hidden) { hiddenPaused = true; rafId = 0; return; }
    hiddenPaused = false;
    curFpsCap = getTargetFpsCap();
    const minIntervalMs = curFpsCap < 60 ? 1000 / curFpsCap : 0;
    if (minIntervalMs > 0 && now - lastRenderAt < minIntervalMs - 2) {
      rafId = root.requestAnimationFrame(tick); return;
    }

    const dt = Math.min(0.12, Math.max(0.004, (now - lastNow) / 1000));
    lastNow = lastRenderAt = now; sim.t += dt; sim.lastDt = dt;
    if (sim.pressedLocal.size > 0) {
      let expired = false;
      for (const code of Array.from(sim.pressedLocal)) {
        if (!sim.pressedRemote.has(code) && (sim.t - (localKeyDownAt.get(code) ?? sim.t)) > 0.55) {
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
      else if (el < 3.4) { if (!sim.bugWinTrig) { sim.bugWinTrig = true; sim.happyUntil = Math.max(sim.happyUntil, sim.t + 2); setWhisper(t('bugWinWhisper'), 3.2, 'happy'); } sim.bugPhase = 'victory'; sim.bugProgress = (el - 1.55) / 1.85; }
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
    if (sim.idleAction !== 'none' && (sim.t - sim.idleActionStart) >= sim.idleActionDur) {
      sim.idleAction = 'none';
    }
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
      const wp = clamp((sim.entranceElapsed - 0.42) / 1.40, 0, 1);
      sim.walkStridePhase = wp * Math.PI * 6;
      sim.hipSway = Math.sin(sim.walkStridePhase) * 4.2;
      sim.armSwing = Math.sin(sim.walkStridePhase) * 16;
    } else {
      sim.hipSway = lerp(sim.hipSway, 0, Math.min(1, dt * 12));
      sim.armSwing = lerp(sim.armSwing, 0, Math.min(1, dt * 12));
    }
    const cuteFistTarget = (!walkingNow && sim.t < sim.cuteFistsUntil && sim.t >= sim.dizzyUntil) ? 1 : 0;
    const leftTarget = (!walkingNow && cuteFistTarget < 0.5 && (sim.leftDown || sim.t < sim.leftTapHoldUntil)) ? 1 : 0;
    const rightTarget = (!walkingNow && cuteFistTarget < 0.5 && (sim.rightDown || sim.t < sim.rightTapHoldUntil || sim.bugPhase === 'slap')) ? 1 : 0;
    const dizzyNow = sim.t < sim.dizzyUntil;
    const menuOpenNow = menuEl.classList.contains('is-open');
    const proxReachOn = !dizzyNow && sim.t < sim.proximityChaseUntil && sim.t - sim.lastTypingAt >= 1.4 && state.mouseTracking !== false && !menuOpenNow && !statsOpen;
    const reachTarget = (!walkingNow && cuteFistTarget < 0.5 && !dizzyNow && (sim.t < sim.chaseUntil || proxReachOn)) ? 1 : 0;
    const iaP = sim.idleAction !== 'none' ? clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) : 0;
    const iaEnv = sim.idleAction !== 'none' ? Math.sin(iaP * Math.PI) : 0;
    const happyAction = ['catch_star', 'play_tail', 'music_bob', 'sip_milk_tea', 'groom_paw'].includes(sim.idleAction) && iaEnv > 0.15;
    const happyTarget = (reachTarget < 0.5 && !dizzyNow && (cuteFistTarget > 0.5 || happyAction || sim.t < sim.headpatUntil || sim.t < sim.bellyPetUntil || sim.t < sim.happyUntil || sim.expressionOverride === 'happy' || sim.bugPhase === 'victory' || sim.goodnightPhase === 'recap' || sim.goodnightPhase === 'lantern_wave' || sim.fishPhase === 'munch' || sim.fishPhase === 'bloom')) ? 1 : 0;
    const sceneNow = state.sceneOverride !== 'auto' ? state.sceneOverride : sim.activeScene;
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
    if (sim.expressionOverride === 'blink') blinkTarget = 1;
    if (sim.idleAction === 'stretch_yawn' && iaP > 0.16 && iaP < 0.84) blinkTarget = Math.max(blinkTarget, 0.94);
    if (sim.idleAction === 'desk_doze' && iaP < 0.84) blinkTarget = Math.max(blinkTarget, 0.95);
    const perchCheck = isCompactPerchActive();
    const typingPostureTarget = (!walkingNow && !perchCheck && cuteFistTarget < 0.5 && reachTarget < 0.5 && !dizzyNow && sim.idleAction === 'none' && sim.t - sim.lastTypingAt < 3.0) ? 1 : 0;
    const wfTarget = sim.workflowState !== 'idle' ? 1 : 0;

    const expMix = (cur, tgt, rate) => cur + (tgt - cur) * (1 - Math.exp(-dt * rate));
    sim.leftArmMix = expMix(sim.leftArmMix, leftTarget, leftTarget > sim.leftArmMix ? 24 : 14);
    sim.rightArmMix = expMix(sim.rightArmMix, rightTarget, rightTarget > sim.rightArmMix ? 24 : 14);
    sim.typingPostureMix = expMix(sim.typingPostureMix, typingPostureTarget, typingPostureTarget > sim.typingPostureMix ? 18 : 3.6);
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
    sim.cuteFistMix = expMix(sim.cuteFistMix, cuteFistTarget, 14);
    sim.happyMix = expMix(sim.happyMix, happyTarget, 9.5);
    sim.cozyMix = expMix(sim.cozyMix, cozyTarget, 6.5);
    sim.blushMix = expMix(sim.blushMix, blushTarget, 7.5);
    sim.squintMix = expMix(sim.squintMix, squintTarget, 9.0);
    sim.browY = expMix(sim.browY, browTarget, 8.5);
    sim.blinkSmoothMix = expMix(sim.blinkSmoothMix, blinkTarget, 24);
    const winkOffsetR = sim.idleAction === 'peek_master' ? 0.90 * iaEnv : 0;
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
      state.mouseTracking !== false && !walkingNow && !perchCheck && cuteFistTarget < 0.5 && !dizzyNow &&
      rightTypingFree && (sim.t - sim.lastMouseWaveT < 2.2) && sim.idleAction === 'none'
    ) ? 1 : 0;
    sim.mouseGrabMix = expMix(sim.mouseGrabMix || 0, mouseGrabTarget, mouseGrabTarget > sim.mouseGrabMix ? 14 : 6.5);
    sim.mouseWaveDx = expMix(sim.mouseWaveDx || 0, clamp(sim.mouseSmoothX * 24, -22, 26), 14);
    sim.mouseWaveDy = expMix(sim.mouseWaveDy || 0, clamp(sim.mouseSmoothY * 11, -10, 12), 14);
    sim.mouseWaveTilt = expMix(sim.mouseWaveTilt || 0, clamp(mouseVelX * 0.018, -0.10, 0.10), 12);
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
      aimLookX = lerp(aimLookX, Math.sin((sim.t - sim.idleActionStart) * 4.5) * 0.72, scanEnv);
      aimLookY = lerp(aimLookY, -0.25, scanEnv);
    } else if (sim.idleAction === 'look_around') {
      aimLookX = Math.sin(iaP * Math.PI * 2) * 0.88 * iaEnv;
      aimLookY = -0.14 * iaEnv;
    } else if (sim.idleAction === 'count_stars') {
      aimLookX = lerp(0.15, 0.58, iaP) * iaEnv;
      aimLookY = -0.82 * iaEnv;
    } else if (sim.idleAction === 'play_tail') {
      aimLookX = 0.86 * iaEnv;
      aimLookY = 0.34 * iaEnv;
    } else if (sim.idleAction === 'catch_star') {
      const [sx0, sy0] = getCatchStarStagePos(iaP);
      aimLookX = lerp(aimLookX, clamp((sx0 - 512) / 260, -1, 1), iaEnv);
      aimLookY = lerp(aimLookY, clamp((sy0 - 330) / 220, -1, 1), iaEnv);
    } else if (sim.idleAction === 'wipe_keyboard') {
      aimLookX = Math.sin((sim.t - sim.idleActionStart) * 5.2) * 0.45 * iaEnv;
      aimLookY = 0.68 * iaEnv;
    } else if (sim.idleAction === 'chin_rest') {
      aimLookX = lerp(aimLookX, -0.18, iaEnv);
      aimLookY = lerp(aimLookY, 0.14, iaEnv);
    } else if (sim.idleAction === 'peek_master') {
      aimLookX = lerp(aimLookX, -0.12, iaEnv);
      aimLookY = lerp(aimLookY, 0.04, iaEnv);
    }

    const lB = Math.min(1, dt * (sim.t < sim.chaseUntil ? 16 : 10.5));
    sim.prevLookX = sim.lookX; sim.prevLookY = sim.lookY;
    sim.lookX = lerp(sim.lookX, aimLookX, lB); sim.lookY = lerp(sim.lookY, aimLookY, lB);
    const nextHeadVx = clamp((sim.lookX - sim.prevLookX) / dt, -14, 14);
    const nextHeadVy = clamp((sim.lookY - sim.prevLookY) / dt, -14, 14);
    sim.headAx = clamp((nextHeadVx - sim.headVx) / dt, -90, 90);
    sim.headAy = clamp((nextHeadVy - sim.headVy) / dt, -90, 90);
    sim.headVx = nextHeadVx; sim.headVy = nextHeadVy;

    sim.leftTapPulse = Math.max(0, sim.leftTapPulse - dt * 6.5); sim.rightTapPulse = Math.max(0, sim.rightTapPulse - dt * 6.5);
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
    const tailFreq = (sim.happyMix > 0.45 || sim.t < sim.tailPetUntil || sim.idleAction === 'play_tail') ? 6.4 : 2.1;
    const tailAmp = sim.t < sim.tailPetUntil ? 18 : sim.idleAction === 'play_tail' ? 21 : sim.happyMix > 0.45 ? 14 : 7.5;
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
    const perchOn = isCompactPerchActive();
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
        const [mx0, my0] = activeGeom.deskMouse || [796, 814];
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
          [lGoalX, lGoalY] = computeV6TypingTarget('L', lPtsNow, kinL, bsArm);
          [rGoalX, rGoalY] = computeV6TypingTarget('R', rPtsNow, kinR, bsArm);
        } else {
          const lSumX = lPtsNow.reduce((s, p) => s + p[0], 0), lSumY = lPtsNow.reduce((s, p) => s + p[1], 0);
          const rSumX = rPtsNow.reduce((s, p) => s + p[0], 0), rSumY = rPtsNow.reduce((s, p) => s + p[1], 0);
          lGoalX = lPtsNow.length ? clamp(lSumX / lPtsNow.length - 4, 336, 466) : 398;
          lGoalY = lPtsNow.length ? clamp(lSumY / lPtsNow.length + 12, 816, 856) : 828;
          rGoalX = rPtsNow.length ? clamp(rSumX / rPtsNow.length + 4, 558, 688) : 626;
          rGoalY = rPtsNow.length ? clamp(rSumY / rPtsNow.length + 12, 816, 856) : 828;
        }
        aimLx = lerp(aimLx, lGoalX, sim.typingPostureMix);
        aimLy = lerp(aimLy, lGoalY + sim.leftTapPulse * (isV6Arm ? 9.5 : 4), sim.typingPostureMix);
        aimRx = lerp(restRx, rGoalX, sim.typingPostureMix);
        aimRy = lerp(restRy, rGoalY + sim.rightTapPulse * (isV6Arm ? 9.5 : 4), sim.typingPostureMix);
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
    sim.arms.left.targetX = expMix(sim.arms.left.targetX, aimLx, 18);
    sim.arms.left.targetY = expMix(sim.arms.left.targetY, aimLy, 18);
    sim.arms.left.wristDeg = expMix(sim.arms.left.wristDeg, wristL, 14);
    sim.arms.left.tapMix = sim.leftArmMix; sim.arms.left.tapPulse = sim.leftTapPulse;
    sim.arms.right.targetX = expMix(sim.arms.right.targetX, aimRx, 18);
    sim.arms.right.targetY = expMix(sim.arms.right.targetY, aimRy, 18);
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
    updateWpmMetrics();

    if (sim.t - sim.lastActivityAt < 60) sim.activeWorkSec += dt; else if (sim.t - sim.lastActivityAt >= 300) sim.activeWorkSec = 0;
    if (now - lastDomPoll >= 350) {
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
      if (!state.manualSqueeze && state.autoSqueeze && drawer.squeeze !== state.squeezed) setSqueezed(drawer.squeeze, false);
      else applyHostPosition(getCanvasDims());
      const hr = new Date().getHours();
      if (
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
      sim.activeScene = detectScenePersona(lastTaskEvent, { keysPer5s: sim.keyPressTimestamps.length, localHour: hr, idleSec: sim.t - sim.lastActivityAt, recentCompleteSec: lastTaskCompletedAt ? (now - lastTaskCompletedAt) / 1000 : null });
      if (API_BASE && now - lastIncompletePoll >= 15000) {
        lastIncompletePoll = now;
        hydrateIncompleteTasks();
      }
    }

    renderFrame();
    rafId = root.requestAnimationFrame(tick);
  }

  const onVisibilityChange = () => {
    if (document.hidden) clearLocalPressedKeys();
    if (!document.hidden && !rafId) { hiddenPaused = false; lastNow = performance.now(); rafId = root.requestAnimationFrame(tick); }
  };

  canvas.addEventListener('mousedown', onCanvasDown);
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
    if (msg.type === 'key-state') {
      const codes = Array.isArray(msg.extendedPressedCodes) ? msg.extendedPressedCodes : msg.pressedCodes || [];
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
          if (!sim.asleepInCorner && !state.squeezed && sim.t >= sim.whisperUntil) {
            setWhisper(pickOwnerCustomLine('errorComfort') || t('wfComfortWhisper'), 3.4, 'cozy');
          }
        }
      }
    } else if (msg.type === 'agent-state') {
      latestAgentState = msg.agentState || msg;
      renderAgentBadge();
    } else if (msg.type === 'quota-update') {
      latestQuotaSnapshot = msg.quota || msg.pools || {};
      renderQuotaRing();
    } else if (msg.type === 'owner-style') {
      applyOwnerStylePayload(msg);
    } else if (msg.type === 'quota-alert') {
      if (!sim.asleepInCorner && !state.squeezed) {
        const title = msg.title || t(msg.kind === 'bonus' ? 'quotaBonusTitle' : 'quotaNormalTitle');
        const body = msg.message || msg.text || t('quotaDefaultBody');
        sim.lastActivityAt = sim.t;
        sim.happyUntil = Math.max(sim.happyUntil, sim.t + 3.4);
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
    if (spec.skipEntrance) skipEntrance();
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
    if (typeof spec.scale === 'number') state.scale = clamp(spec.scale, MIN_SCALE, MAX_SCALE);
    if (spec.agentState && typeof spec.agentState === 'object') { latestAgentState = spec.agentState; renderAgentBadge(); }
    if (spec.quota && typeof spec.quota === 'object') { latestQuotaSnapshot = spec.quota; renderQuotaRing(); }
    if (spec.showPrivacy === true) showPrivacyNotice();
    else if (spec.showPrivacy === false) privacyModalEl.classList.remove('is-open');
    if (typeof spec.showKeyHeatmap === 'boolean') state.showKeyHeatmap = spec.showKeyHeatmap;
    if (typeof spec.mouseTracking === 'boolean') state.mouseTracking = spec.mouseTracking;
    if (spec.entrancePhase === 'walk_in') {
      sim.entranceActive = false; sim.entrancePhase = 'walk_in'; sim.catVisible = true;
      sim.entranceAlpha = 1; sim.entranceTiltDeg = -2.4; sim.entranceOffsetX = 95; sim.entranceHopY = -12;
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
      sim.chaseUntil = -10; sim.proximityChaseUntil = -10; sim.qaGrabPhase = null;
    } else if (spec.pounce) {
      triggerCursorPounce(spec.pounce === 'right' ? 'right' : 'left');
      if (typeof spec.reachTargetBx === 'number') sim.cursorTargetBx = spec.reachTargetBx;
      if (typeof spec.reachTargetBy === 'number') sim.cursorTargetBy = spec.reachTargetBy;
    }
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
    } else if (IDLE_MICRO_ACTION_BY_ID.has(spec.idleAction)) {
      triggerIdleAction(spec.idleAction, { fromPreview: true });
      if (!spec.showBubble) { sim.happyUntil = -10; sim.headpatUntil = -10; sim.bellyPetUntil = -10; }
      const p = typeof spec.idleActionProgress === 'number' ? clamp(spec.idleActionProgress, 0, 0.98) : 0.45;
      sim.idleActionStart = sim.t - sim.idleActionDur * p;
      const env = Math.sin(p * Math.PI);
      if (spec.idleAction === 'stretch_yawn' || spec.idleAction === 'desk_doze') sim.blinkSmoothMix = 0.95;
      if (spec.idleAction === 'stretch_yawn' && p > 0.2 && p < 0.8) { sim.mouthViseme = 'o'; sim.mouthOpenY = 0.82 * env; sim.mouthForm = -0.35; }
      else if (spec.idleAction === 'sip_milk_tea') { sim.mouthViseme = 'u'; sim.mouthOpenY = 0.38 * env; sim.mouthForm = -0.35; }
      else if (spec.idleAction === 'warm_paws') { sim.mouthViseme = 'u'; sim.mouthOpenY = 0.45 * env; sim.mouthForm = -0.45; }
      else if (spec.idleAction === 'ear_radar') { sim.lookX = Math.sin(sim.idleActionDur * p * 4.5) * 0.72; sim.lookY = -0.25; }
      else if (spec.idleAction === 'look_around') { sim.lookX = Math.sin(p * Math.PI * 2) * 0.88 * env; sim.lookY = -0.14; }
      else if (spec.idleAction === 'count_stars') { sim.lookX = lerp(0.15, 0.58, p); sim.lookY = -0.82; }
      else if (spec.idleAction === 'play_tail') { sim.lookX = 0.86 * env; sim.lookY = 0.34 * env; }
      else if (spec.idleAction === 'catch_star') { const [sx0, sy0] = getCatchStarStagePos(p); sim.lookX = clamp((sx0 - 512) / 260, -1, 1); sim.lookY = clamp((sy0 - 330) / 220, -1, 1); }
      else if (spec.idleAction === 'wipe_keyboard') { sim.lookX = Math.sin(sim.idleActionDur * p * 5.2) * 0.45; sim.lookY = 0.68; }
      else if (spec.idleAction === 'chin_rest') { sim.lookX = -0.18; sim.lookY = 0.14; }
      else if (spec.idleAction === 'peek_master') { sim.lookX = -0.12; sim.lookY = 0.04; }
      sim.squintMix = (spec.idleAction === 'peek_master' || spec.idleAction === 'chin_rest' || spec.idleAction === 'groom_paw') ? 0.65 * env : 0;
      const winkR = spec.idleAction === 'peek_master' ? 0.90 * env : 0;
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
          return_chair: p.t6 + 0.2,
        }[ph] ?? (p.t5 + 0.8);
        sim.roamElapsed = targetElapsed;
        sim.roamPhase = getRoamStateAtElapsed(sim.roamElapsed, sim.roamPlan).phase;
      }
    } else if (spec.roamComposer === false) {
      retreatComposerRoam(true);
    }
    if (spec.bugPhase) { sim.bugPhase = spec.bugPhase; const bh = activeGeom.bugHome || [232, 646]; sim.bugX = bh[0]; sim.bugY = bh[1]; sim.bugProgress = 0.35; if (spec.bugPhase === 'slap') setWhisper(t('bugBonk'), 4, 'happy'); }
    if (spec.goodnightWave) { sim.goodnightPhase = 'lantern_wave'; sim.goodnightWaveWhispered = true; sim.goodnightSummary = { taskCount: 7, totalTokens: 128400, totalCostUsd: 0.297 }; setWhisper(pickOwnerCustomLine('nightCompanion') || t('goodnightWaveWhisper'), 4, 'cozy'); }
    if (typeof spec.whisperText === 'string' && spec.whisperText) setWhisper(spec.whisperText, 6, 'happy');

    // Snap blend scalars cleanly when QA requests instant state poses
    sim.cuteFistMix = (sim.t < sim.cuteFistsUntil && sim.t >= sim.dizzyUntil) ? 1 : 0;
    sim.leftArmMix = (sim.cuteFistMix < 0.5 && (sim.leftDown || sim.t < sim.leftTapHoldUntil)) ? 1 : 0;
    sim.rightArmMix = (sim.cuteFistMix < 0.5 && (sim.rightDown || sim.t < sim.rightTapHoldUntil || sim.bugPhase === 'slap')) ? 1 : 0;
    const qaProxReach = sim.t >= sim.dizzyUntil && sim.t < sim.proximityChaseUntil && sim.t - sim.lastTypingAt >= 1.4;
    sim.reachArmMix = (sim.cuteFistMix < 0.5 && sim.t >= sim.dizzyUntil && (sim.t < sim.chaseUntil || qaProxReach)) ? 1 : 0;
    sim.typingPostureMix = (sim.cuteFistMix < 0.5 && sim.reachArmMix < 0.5 && sim.t >= sim.dizzyUntil && !isCompactPerchActive() && sim.idleAction === 'none' && sim.t - sim.lastTypingAt < 3.0) ? 1 : 0;
    sim.keyPressAnim.clear();
    for (const c of sim.pressedExtended) sim.keyPressAnim.set(c, 1);
    stepTenFingers(0.016, true);
    const isV6Qa = isHybridV6Manifest(activeManifest);
    const bsQa = Math.max(0.5, Number(sim.milestone?.torsoScale || sim.milestone?.bodyScale || 1) * Number(sim.milestone?.overallScale || 1));
    if (sim.typingPostureMix > 0.5 && !isCompactPerchActive()) {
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
    } else if (sim.idleAction === 'wipe_keyboard' && !isCompactPerchActive()) {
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
      const perchOn = isCompactPerchActive();
      const kl = ARM_KINEMATICS.L || {}, kr = ARM_KINEMATICS.R || {};
      const iaElQ = Math.max(0, sim.t - sim.idleActionStart);
      const iaEnvQ = Math.sin(clamp(iaElQ / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI);
      const bopL = Math.max(0, Math.sin(iaElQ * 7.2)) * (isV6Qa ? 11 : 20) * iaEnvQ;
      const bopR = Math.max(0, -Math.sin(iaElQ * 7.2)) * (isV6Qa ? 11 : 20) * iaEnvQ;
      sim.arms.left.targetX = perchOn ? 356 : (isV6Qa ? (kl.idleTarget?.[0] ?? 366) : 362); sim.arms.left.targetY = (perchOn ? 700 : (isV6Qa ? (kl.idleTarget?.[1] ?? 755) : 802)) - bopL;
      sim.arms.right.targetX = perchOn ? 668 : (isV6Qa ? (kr.idleTarget?.[0] ?? 634) : 662); sim.arms.right.targetY = (perchOn ? 700 : (isV6Qa ? (kr.idleTarget?.[1] ?? 755) : 802)) - bopR;
    } else if (!isCompactPerchActive()) {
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
    const qaHappyAction = ['catch_star', 'play_tail', 'music_bob', 'sip_milk_tea', 'groom_paw'].includes(sim.idleAction) && qaIaEnv > 0.15;
    sim.happyMix = (sim.reachArmMix < 0.5 && sim.t >= sim.dizzyUntil && (sim.cuteFistMix > 0.5 || qaHappyAction || sim.t < sim.headpatUntil || sim.t < sim.bellyPetUntil || sim.t < sim.happyUntil || sim.expressionOverride === 'happy' || sim.bugPhase === 'victory' || sim.goodnightPhase === 'recap' || sim.goodnightPhase === 'lantern_wave' || sim.fishPhase === 'munch' || sim.fishPhase === 'bloom')) ? 1 : 0;
    sim.cozyMix = (sim.expressionOverride === 'cozy' || (['desk_doze', 'warm_paws', 'double_blink_daze', 'sip_milk_tea'].includes(sim.idleAction) && qaIaEnv > 0.15)) ? 1 : sim.cozyMix;

    resizeCanvas(); renderFrame();
  }

  function dispose() {
    clearInterval(statsFlushTimer);
    if (welcomeTimer) clearTimeout(welcomeTimer);
    if (todoFeedbackTimer) { clearTimeout(todoFeedbackTimer); todoFeedbackTimer = null; }
    if (_part_ownerQuota.ownerToastTimer) { clearTimeout(_part_ownerQuota.ownerToastTimer); _part_ownerQuota.ownerToastTimer = null; }
    if (statusBootTimer) { clearTimeout(statusBootTimer); statusBootTimer = null; }
    if (welcomeObserver) { welcomeObserver.disconnect(); welcomeObserver = null; }
    restoreWelcomeGreetings();
    flushStatsDelta();
    if (rafId) root.cancelAnimationFrame(rafId);
    if (glRig) { try { glRig.destroy(); } catch (err) { logSwallowed('glDestroy', err); } glRig = null; }
    canvas.removeEventListener('mousedown', onCanvasDown);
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
        compactPerch: isCompactPerchActive(),
        activeIdleAction: sim.idleAction,
        mouthViseme: sim.mouthViseme,
        happyMix: Number(sim.happyMix.toFixed(3)),
        blinkMix: Number(sim.blinkSmoothMix.toFixed(3)),
        skin: state.skin, scale: state.scale, language: state.language, locale: getLocale(),
        ageTier: sim.milestone.id, ageLabel: sim.milestone.age,
        squeezed: state.squeezed, framing: state.framing, keyHudMode: state.keyHudMode,
        style: activeManifest.style || 'chibi-soft',
        leftOnKeyboard: Boolean(sim.leftDown || sim.t < sim.leftTapHoldUntil),
        rightOnKeyboard: Boolean(sim.rightDown || sim.t < sim.rightTapHoldUntil),
        typingPostureMix: Number(sim.typingPostureMix.toFixed(3)),
        reachArmMix: Number(sim.reachArmMix.toFixed(3)),
        reachGrabCurl: Number(sim.reachGrabCurl.toFixed(3)),
        reachCanvasActive: reachCanvas.style.display === 'block',
        deskMouseLoaded: deskMouseProp.isLoaded(),
        currentWpm: sim.currentWpm, peakWpm: sim.peakWpm,
        idleAction: sim.idleAction, fishPhase: sim.fishPhase,
        idleGestureL: Number(getIdleGestureArmMask(sim.idleAction, (sim.idleAction !== 'none' && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25) ? Math.sin(clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI) : 0, isCompactPerchActive()).left.toFixed(3)),
        idleGestureR: Number(getIdleGestureArmMask(sim.idleAction, (sim.idleAction !== 'none' && sim.reachArmMix < 0.15 && sim.cuteFistMix < 0.15 && sim.typingPostureMix < 0.25) ? Math.sin(clamp((sim.t - sim.idleActionStart) / Math.max(0.01, sim.idleActionDur), 0, 1) * Math.PI) : 0, isCompactPerchActive()).right.toFixed(3)),
        workflowState: sim.workflowState, showKeyHeatmap: state.showKeyHeatmap,
        mouseTracking: state.mouseTracking, cuteFistMix: sim.cuteFistMix,
        incompleteCount: state.incompleteTasks.length, todoBubbleOpen,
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
        dpr: lastDpr, currentFpsCap: curFpsCap, hiddenPaused, style: activeManifest.style || 'chibi-soft', theme: OVERLAY_THEME,
      };
    },
  };
  root.__geminiCatReceive = receive;

  root.__gcpDebug = {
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
          return_chair: p.t6 + 0.2,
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
      if (ok) { sim.cuteFistMix = 1; sim.happyMix = 1; renderFrame(); }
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
      else if (tierOrAge === '24' || Number(tierOrAge) === 3) id = 3;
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
      sim.mouseGrabMix = grab ? 1 : 0;
      sim.mouseWaveDx = grab ? clamp(sim.mouseSmoothX * 24, -22, 26) : 0;
      sim.mouseWaveDy = grab ? clamp(sim.mouseSmoothY * 11, -10, 12) : 0;
      sim.mouseWaveTilt = grab ? clamp(Number(opts.tilt ?? sim.mouseSmoothX * 0.06), -0.10, 0.10) : 0;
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
      const activeSide = m.side === 'right' ? 'right' : 'left';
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
      compactPerch: isCompactPerchActive(),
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
        currentWpm: sim.currentWpm,
        peakWpm: sim.peakWpm,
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
  if (state.incompleteTasks.length > 0) renderTodoBubble();
  renderAgentBadge();
  renderQuotaRing();
  if (INITIAL_OWNER_STYLE) applyOwnerStylePayload(INITIAL_OWNER_STYLE);
  else void fetchOwnerStyle();
  const _pver = Number(SHARED_RULES.privacyNoticeVersion || 1);
  if (!state.privacyNoticeShown || Number(state.privacyNoticeVersion || 0) < _pver) {
    showPrivacyNotice();
  }
  resizeCanvas(); renderFrame(); statusBootTimer = setTimeout(reportOverlayStatus, 180);
  if (!document.hidden) rafId = root.requestAnimationFrame(tick);
})(globalThis);
