(function initGeminiCat_createRoamController(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createRoamController = function createRoamController(ctx) {
    const root = ctx.root;
    function isVisibleComposerEl(el) {
      if (!el || el.id === ctx.HOST_ID || ctx.hostEl.contains(el)) return false;
      const r = el.getBoundingClientRect();
      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      if (r.width < 120 || r.height < 22 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return false;
      try {
        const cs = root.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.05) return false;
      } catch (err) { ctx.logSwallowed('computedStyle', err); }
      return true;
    }
    function readComposerText(el) {
      if (!el) return '';
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
      const inner = el.querySelector?.('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], .ProseMirror, [data-lexical-editor]');
      if (inner && inner !== el) return readComposerText(inner);
      return String(el.innerText ?? el.textContent ?? '');
    }
    function findAntigravityComposer() {
      const vh = root.innerHeight || 800;
      const isEditable = (el) => Boolean(
        el && (
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable ||
          el.getAttribute?.('contenteditable') === 'true' ||
          el.getAttribute?.('role') === 'textbox' ||
          el.classList?.contains('ProseMirror') ||
          el.hasAttribute?.('data-lexical-editor') ||
          (el.tagName === 'INPUT' && /^(text|search|)$/i.test(el.type || ''))
        )
      );
      let ae = document.activeElement;
      while (ae && ae.shadowRoot && ae.shadowRoot.activeElement && ae !== ctx.hostEl) ae = ae.shadowRoot.activeElement;
      if (isEditable(ae) && isVisibleComposerEl(ae) && !ae.disabled && !ae.readOnly) {
        const r = ae.getBoundingClientRect();
        return { el: ae, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, text: readComposerText(ae) };
      }
      const editables = [];
      for (const el of document.querySelectorAll('[contenteditable="true"][role="textbox"], .ProseMirror, [data-lexical-editor], textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
        if (!isVisibleComposerEl(el) || el.disabled || el.readOnly) continue;
        const r = el.getBoundingClientRect();
        const txt = readComposerText(el);
        const score = (r.top >= vh * 0.40 ? 1000 : 0) + (txt.trim() ? 200 : 0) + Math.min(400, r.width) * 0.4 + r.bottom * 0.2;
        editables.push({ el, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, text: txt, inBottom: r.top >= vh * 0.40, score });
      }
      const bottomEditables = editables.filter((it) => it.inBottom);
      if (bottomEditables.length > 0) {
        bottomEditables.sort((a, b) => b.score - a.score);
        return bottomEditables[0];
      }
      const boxes = [];
      for (const el of document.querySelectorAll('.composer, [class*="composer"], [class*="chat-input"], [class*="ChatInput"]')) {
        if (!isVisibleComposerEl(el)) continue;
        const r = el.getBoundingClientRect();
        const txt = readComposerText(el);
        const score = (r.top >= vh * 0.40 ? 600 : 0) + (txt.trim() ? 140 : 0) + Math.min(400, r.width) * 0.3 + r.bottom * 0.2;
        boxes.push({ el, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, text: txt, score });
      }
      if (boxes.length > 0) {
        boxes.sort((a, b) => b.score - a.score);
        return boxes[0];
      }
      if (editables.length > 0) {
        editables.sort((a, b) => b.score - a.score);
        return editables[0];
      }
      return null;
    }
    function extractComposerWord(rawText) {
      if (typeof rawText !== 'string' || !rawText.trim()) return '';
      let cleaned = rawText
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[a-zA-Z]:\\[^\s"'`<>|]+/g, ' ')
        .replace(/(?:^|\s)(?:\/[\w.\-]+){2,}/g, ' ')
        .replace(/(?:^|\s)\/[a-zA-Z][\w-]*/g, ' ')
        .replace(/\b(?:sk-[a-zA-Z0-9_-]{6,}|AIza[0-9A-Za-z_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, ' ')
        .replace(/\bBearer\s+\S+/gi, ' ')
        .replace(/\b(?:token|api[_-]?key|secret|password|passwd|auth)\s*[:=]\s*\S+/gi, ' ')
        .replace(/[A-Za-z0-9_-]{20,}/g, ' ');
      const rawTokens = [];
      if (typeof Intl !== 'undefined' && Intl.Segmenter) {
        try {
          const seg = new Intl.Segmenter('zh-CN', { granularity: 'word' });
          for (const part of seg.segment(cleaned)) {
            if (part.isWordLike !== false) rawTokens.push(part.segment);
          }
        } catch (err) { ctx.logSwallowed('segmenter', err); }
      }
      if (rawTokens.length === 0) {
        const m = cleaned.match(/[\u4e00-\u9fff]{1,10}|[A-Za-z][A-Za-z0-9_-]{0,9}/g);
        if (m) rawTokens.push(...m);
      }
      const candidates = [];
      for (let i = 0; i < rawTokens.length; i++) {
        const tok = String(rawTokens[i] || '').trim();
        if (!tok || tok.length > 10 || /^\d+$/.test(tok)) continue;
        const isCjk = /^[\u4e00-\u9fff]+$/.test(tok);
        const isEng = /^[A-Za-z][A-Za-z0-9_-]*$/.test(tok);
        if (!isCjk && !isEng) continue;
        const lower = tok.toLowerCase();
        if (ctx.STOP_WORDS.has(lower)) continue;
        if (isEng && tok.length < 2) continue;
        let score = isCjk ? (tok.length >= 2 ? 5 : 2) : (tok.length >= 3 ? 4 : 2);
        if (tok.length >= 2 && tok.length <= 6) score += 2;
        if (/(bug|error|fix|test|code|refactor|cat|star|moon|gemini|猫|喵|星|虫|修|代码|重构|休息|累)/i.test(tok)) score += 3;
        score += (i / Math.max(1, rawTokens.length)) * 2.2;
        candidates.push({ tok, score });
      }
      if (candidates.length === 0) return '';
      candidates.sort((a, b) => b.score - a.score);
      return candidates[0].tok;
    }
    function buildComposerWordReply(word) {
      const loc = ctx.getLocale();
      if (!word) {
        return loc === 'en'
          ? 'The prompt box is empty~ Type a few words so I can pick one up ✨'
          : '主人输入框空空的喵~ 快敲几个字让本猫帮你想灵感 ✨';
      }
      if (/(bug|error|fix|crash|fail|报错|异常|修|排查|卡住|问题)/i.test(word)) {
        return loc === 'en'
          ? `Picked up "${word}"! Let us squash any sneaky bug together 🐾`
          : `叼走「${word}」喵！讨厌的 Bug 交给本猫一爪拍扁 🐾`;
      }
      if (/(code|func|class|api|test|type|lint|build|deploy|git|commit|refactor|代码|测试|重构|函数|接口|脚本|架构)/i.test(word)) {
        return loc === 'en'
          ? `"${word}" sparkles with sharp engineering energy ✨`
          : `「${word}」这个词闪闪发光喵~ 主人写代码超帅的 ✨`;
      }
      if (/(cat|kitty|meow|neko|猫|喵|尾巴|爪|可爱|摸)/i.test(word)) {
        return loc === 'en'
          ? `Meow♡ Thinking about "${word}"? I am right here beside you~`
          : `唔喵♡ 原来主人在念叨「${word}」呀，本猫就在这儿喵~`;
      }
      if (/(star|moon|galaxy|gemini|dream|宇宙|星|月|银河|星穹|光)/i.test(word)) {
        return loc === 'en'
          ? `"${word}" sounds straight out of the starry cosmos ✧`
          : `「${word}」听起来像星穹里的小星星一样浪漫喵 ✧`;
      }
      if (/(rest|sleep|tired|tea|coffee|nap|累|困|休息|喝水|奶茶|早安|晚安|睡)/i.test(word)) {
        return loc === 'en'
          ? `Spotted "${word}"! Stretch with me once this paragraph wraps ☕`
          : `看到「${word}」啦喵！忙完这句就和本猫伸个懒腰吧 ☕`;
      }
      return `${ctx.pickAgeQuote('composerRoam')} 「${word}」`;
    }
    function getStageHomeCenter() {
      const sr = ctx.stageWrap.getBoundingClientRect();
      if (sr.width > 10 && sr.height > 10) return [sr.left + sr.width * 0.5, sr.top + sr.height * 0.52];
      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      return [vw - 180, vh - 140];
    }
    function locateComposerWordTarget(comp, word) {
      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      const rect = (comp && comp.rect) || { left: Math.round(vw * 0.22), top: Math.round(vh - 130), right: Math.round(vw * 0.72), bottom: Math.round(vh - 28), width: Math.round(vw * 0.5), height: 102 };
      const el = comp?.el || null;
      let fontSize = 14, lineH = 22, padL = 12, padR = 12, padT = 8;
      if (el) {
        try {
          const cs = root.getComputedStyle(el);
          fontSize = parseFloat(cs.fontSize) || 14;
          const lh = parseFloat(cs.lineHeight);
          lineH = Number.isFinite(lh) && lh > 8 ? lh : Math.round(fontSize * 1.48);
          padL = parseFloat(cs.paddingLeft) || 10;
          padR = parseFloat(cs.paddingRight) || 10;
          padT = parseFloat(cs.paddingTop) || 8;
        } catch (err) { ctx.logSwallowed('composerMetrics', err); }
      }

      let wordX = rect.left + Math.min(rect.width * 0.45, 190);
      let wordTopY = rect.top + padT;
      let lineIndex = 0;

      if (el && word) {
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
          const raw = String(el.value || '');
          let idx = raw.indexOf(word);
          if (idx === -1) idx = raw.toLowerCase().indexOf(word.toLowerCase());
          if (idx >= 0) {
            const prefix = raw.slice(0, idx);
            const lines = prefix.split(/\r?\n/);
            const innerW = Math.max(80, rect.width - padL - padR);
            let visualLines = 0;
            let lastLinePx = 0;
            for (let li = 0; li < lines.length; li++) {
              let wPx = 0;
              for (const ch of lines[li]) wPx += ch.charCodeAt(0) > 255 ? fontSize * 0.96 : fontSize * 0.56;
              const wraps = Math.floor(wPx / innerW);
              if (li < lines.length - 1) visualLines += 1 + wraps;
              else { visualLines += wraps; lastLinePx = wPx % innerW; }
            }
            lineIndex = visualLines;
            wordX = ctx.clamp(rect.left + padL + lastLinePx + word.length * fontSize * 0.35, rect.left + 32, rect.right - 32);
            wordTopY = ctx.clamp(rect.top + padT + lineIndex * lineH, rect.top + 4, rect.bottom - 14);
          }
        } else {
          try {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              const val = String(node.nodeValue || '');
              let idx = val.indexOf(word);
              if (idx === -1) idx = val.toLowerCase().indexOf(word.toLowerCase());
              if (idx !== -1) {
                const range = document.createRange();
                range.setStart(node, idx);
                range.setEnd(node, Math.min(val.length, idx + word.length));
                const wr = range.getClientRects()[0] || range.getBoundingClientRect();
                if (wr && wr.width > 0 && wr.height > 0) {
                  wordX = ctx.clamp(wr.left + wr.width * 0.5, rect.left + 26, rect.right - 26);
                  wordTopY = ctx.clamp(wr.top, rect.top + 2, rect.bottom - 14);
                  lineIndex = Math.max(0, Math.round((wr.top - (rect.top + padT)) / Math.max(14, lineH)));
                }
                break;
              }
            }
          } catch (err) { ctx.logSwallowed('wordLocator', err); }
        }
      }

      const halfBox = ctx.ROAM_BOX_SIZE * 0.5;
      const footOffY = ctx.hasFullRoamSprites()
        ? Math.round(ctx.ROAM_BOX_SIZE * 0.449)
        : (ctx.isHybridV6Manifest(ctx.activeManifest) ? Math.round(48 * Math.min(1.3, ctx.state.scale)) : 58); // center -> shoes baseline inside scaled stage
      const edgePadX = halfBox + Math.max(12, Math.round(14 * ctx.state.scale));
      const edgePadB = halfBox + Math.max(12, Math.round(14 * ctx.state.scale));
      const groundY = ctx.clamp(vh - halfBox - Math.max(10, Math.round(10 * ctx.state.scale)), halfBox + 8, Math.max(halfBox + 8, vh - halfBox - 8));
      const clampPt = (x, y) => [ctx.clamp(x, edgePadX, Math.max(edgePadX, vw - edgePadX)), ctx.clamp(y, halfBox + 8, Math.max(halfBox + 8, vh - edgePadB))];
      const home = getStageHomeCenter();
      const edgeStageCenter = clampPt(Math.max(rect.right + 18, Math.min(home[0] - 42, rect.right + 54)), Math.max(rect.top + 18, home[1] - 10));
      const rightTopEdgeCenter = clampPt(rect.right - 36, rect.top - footOffY);
      const topColCenter = clampPt(wordX, rect.top - footOffY);
      const wordPerchCenter = clampPt(wordX, wordTopY - footOffY);
      const dropPoint = [wordPerchCenter[0], groundY];
      const edgeGroundCenter = [edgeStageCenter[0], groundY];

      const stepWaypoints = [];
      if (lineIndex >= 1) {
        const steps = ctx.clamp(lineIndex, 1, 3);
        for (let i = 1; i <= steps; i++) {
          const u = i / steps;
          stepWaypoints.push(clampPt(ctx.lerp(topColCenter[0], wordPerchCenter[0], u), ctx.lerp(topColCenter[1], wordPerchCenter[1], u)));
        }
      }
      return { rect, wordX, wordTopY, lineIndex, groundY, home, edgeStageCenter, edgeGroundCenter, dropPoint, rightTopEdgeCenter, topColCenter, stepWaypoints, wordPerchCenter };
    }
    function getRoamCfg() {
      const r = (ctx.SHARED_RULES && ctx.SHARED_RULES.roam && typeof ctx.SHARED_RULES.roam === 'object') ? ctx.SHARED_RULES.roam : {};
      const num = (k, fb) => (Number.isFinite(Number(r[k])) && Number(r[k]) > 0 ? Number(r[k]) : fb);
      return {
        walkSpeed: num('walkSpeedPxPerSec', 72),
        idleWalkSpeed: num('idleWalkSpeedPxPerSec', 74),
        strideHalfPx: num('strideHalfPx', 66),
        crawlSpeed: num('crawlSpeedPxPerSec', 68),
        crawlStrideHalfPx: num('crawlStrideHalfPx', 42),
        standWalkOutSec: num('standWalkOutSec', 0.90),
        idleStandWalkOutSec: num('idleStandWalkOutSec', 0.72),
        jumpToEdgeSec: num('jumpToEdgeSec', 0.68),
        walkTopSec: num('walkTopSec', 1.15),
        reachPickupSec: num('reachPickupSec', 0.78),
        inspectHoldSec: num('inspectHoldSec', 3.50),
        returnTurnHoldSec: num('returnTurnHoldSec', 1.35),
        returnTurnHoldCancelSec: num('returnTurnHoldCancelSec', 0.65),
        returnEnterSec: num('returnEnterSec', 0.75),
        idleReturnEnterSec: num('idleReturnEnterSec', 0.68),
        walkDurMin: num('walkDurMinSec', 1.6),
        walkDurMax: num('walkDurMaxSec', 5.5),
        idleWalkDurMin: num('idleWalkDurMinSec', 2.2),
        idleWalkDurMax: num('idleWalkDurMaxSec', 6.2),
        crawlDurMin: num('crawlDurMinSec', 0.9),
        crawlDurMax: num('crawlDurMaxSec', 2.8),
      };
    }
    let warnedMissingCrawl = false;
    function pickCrawlFrame(crawlPhase) {
      const useB = (Math.floor(crawlPhase / Math.PI) % 2) === 1;
      const want = useB ? 'roam_crawl_back-b' : 'roam_crawl_back-a';
      const alt = useB ? 'roam_crawl_back-a' : 'roam_crawl_back-b';
      if (!ctx.canUseRoamFrame || ctx.canUseRoamFrame(want)) return want;
      if (ctx.canUseRoamFrame(alt)) return alt;
      if (!warnedMissingCrawl) {
        warnedMissingCrawl = true;
        ctx.logSwallowed?.('roamCrawlMissing', new Error(`Missing ${want} in outfitManifest; falling back temporarily`));
      }
      return 'roam_pickup';
    }
    function pickTurnHoldFrame() {
      if (!ctx.canUseRoamFrame || ctx.canUseRoamFrame('roam_turn_hold')) return 'roam_turn_hold';
      if (!warnedMissingCrawl) {
        warnedMissingCrawl = true;
        ctx.logSwallowed?.('roamTurnHoldMissing', new Error('Missing roam_turn_hold in outfitManifest; falling back temporarily'));
      }
      return 'roam_inspect';
    }
    function buildRoamPlan(comp, word) {
      const cfg = getRoamCfg();
      const loc = locateComposerWordTarget(comp, word);
      const stepDur = loc.stepWaypoints.length > 0 ? ctx.clamp(0.75 + loc.stepWaypoints.length * 0.42, 0.95, 1.95) : 0;
      const crawlDist = Math.abs(loc.groundY - loc.wordPerchCenter[1]);
      const crawlDur = ctx.clamp(crawlDist / cfg.crawlSpeed, cfg.crawlDurMin, cfg.crawlDurMax);
      const walkBackDur = ctx.clamp(Math.abs(loc.edgeStageCenter[0] - loc.wordPerchCenter[0]) / cfg.walkSpeed, cfg.walkDurMin, cfg.walkDurMax);
      const t1 = cfg.standWalkOutSec;          // stand_walk_out
      const t2 = t1 + cfg.jumpToEdgeSec;       // jump_to_edge
      const t3 = t2 + cfg.walkTopSec;          // walk_top
      const t4 = t3 + stepDur;                 // step_on_words (0 if line 1)
      const t5 = t4 + cfg.reachPickupSec;      // reach_pickup
      const t6 = t5 + cfg.inspectHoldSec;      // inspect_hold
      const t7 = t6 + crawlDur;                // return_crawl_down (back-facing all-fours crawl)
      const t8 = t7 + cfg.returnTurnHoldSec;   // return_turn_hold (turn forward holding up picked word)
      const t9 = t8 + walkBackDur;             // return_walk (slow human walk horizontally along groundY)
      const t10 = t9 + cfg.returnEnterSec;     // return_enter (step into chair)
      return { ...loc, cfg, stepDur, crawlDur, walkBackDur, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10 };
    }
    function getRoamStateAtElapsed(rel, plan) {
      if (!plan) return { phase: 'none', center: getStageHomeCenter(), u: 0, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 0, facingRight: false, frameKey: null };
      const cfg = plan.cfg || getRoamCfg();
      if (plan.mode === 'idle') {
        const home = getStageHomeCenter();
        if (rel < plan.t1) {
          const u = ctx.clamp(rel / Math.max(0.01, plan.t1), 0, 1);
          const beat = u < 0.25 ? 'anticipation' : u < 0.62 ? 'hop_out' : 'overshoot';
          return { phase: 'stand_walk_out', center: plan.exitCenter, u, walkPhase: 0, leanDeg: u < 0.25 ? -3.0 * (u / 0.25) : 1.5 * (1 - u), reachMix: 0, holdWord: false, dropU: 0, facingRight: plan.destCenter[0] > plan.exitCenter[0], frameKey: 'roam_walk-a', transitionBeat: beat };
        }
        if (rel < plan.t2) {
          const u = ctx.clamp((rel - plan.t1) / Math.max(0.01, plan.t2 - plan.t1), 0, 1), k = ctx.easeInOutCubic(u);
          const rem = Math.max(0, plan.t2 - rel);
          const dx = plan.destCenter[0] - plan.exitCenter[0];
          const curX = ctx.lerp(plan.exitCenter[0], plan.destCenter[0], k);
          const distPx = Math.abs(curX - plan.exitCenter[0]);
          return {
            phase: 'walk_top',
            center: [curX, ctx.lerp(plan.exitCenter[1], plan.destCenter[1], k) - Math.sin(u * Math.PI) * Math.min(28, Math.abs(plan.destCenter[1] - plan.exitCenter[1]) * 0.45)],
            u, walkPhase: (distPx / cfg.strideHalfPx) * Math.PI,
            leanDeg: (dx < 0 ? -1.8 : 1.8) * Math.sin(u * Math.PI), reachMix: 0, holdWord: false, dropU: 0, facingRight: dx > 1, frameKey: null,
            transitionBeat: rem <= 0.12 ? 'crouch_enter' : 'steady',
            transitionU: rem <= 0.12 ? (1 - rem / 0.12) : 0,
          };
        }
        if (rel < plan.t3) {
          const u = ctx.clamp((rel - plan.t2) / Math.max(0.01, plan.t3 - plan.t2), 0, 1);
          const inEl = rel - plan.t2;
          const rem = Math.max(0, plan.t3 - rel);
          const beat = inEl <= 0.18 ? 'overshoot' : (rem <= 0.12 ? 'crouch_exit' : 'steady');
          const beatU = inEl <= 0.18 ? (inEl / 0.18) : (rem <= 0.12 ? (1 - rem / 0.12) : 0);
          return { phase: 'idle_dest_action', center: plan.destCenter, u, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 0, facingRight: false, frameKey: plan.destKey, transitionBeat: beat, transitionU: beatU };
        }
        if (rel < plan.t4) {
          const u = ctx.clamp((rel - plan.t3) / Math.max(0.01, plan.t4 - plan.t3), 0, 1), k = ctx.easeInOutCubic(u);
          const inEl = rel - plan.t3;
          const dx = plan.exitCenter[0] - plan.destCenter[0];
          const curX = ctx.lerp(plan.destCenter[0], plan.exitCenter[0], k);
          const distPx = Math.abs(curX - plan.destCenter[0]);
          return {
            phase: 'return_chair',
            center: [curX, ctx.lerp(plan.destCenter[1], plan.exitCenter[1], k) - Math.sin(u * Math.PI) * Math.min(28, Math.abs(plan.exitCenter[1] - plan.destCenter[1]) * 0.45)],
            u, walkPhase: (distPx / cfg.strideHalfPx) * Math.PI,
            leanDeg: (dx < 0 ? -1.8 : 1.8) * Math.sin(u * Math.PI), reachMix: 0, holdWord: false, dropU: 0, facingRight: dx > 1, frameKey: null,
            transitionBeat: inEl <= 0.18 ? 'overshoot' : 'steady',
            transitionU: inEl <= 0.18 ? (inEl / 0.18) : 0,
          };
        }
        if (rel < plan.t5) {
          const u = ctx.clamp((rel - plan.t4) / Math.max(0.01, plan.t5 - plan.t4), 0, 1);
          return { phase: 'return_chair', center: plan.exitCenter, u: 0.72 + u * 0.28, walkPhase: 0, leanDeg: u < 0.5 ? -2.5 * (u * 2) : 0, reachMix: 0, holdWord: false, dropU: 1, facingRight: false, frameKey: 'roam_walk-a', transitionBeat: u < 0.45 ? 'crouch_exit' : 'hop_in', transitionU: u };
        }
        return { phase: 'none', center: home, u: 1, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 1, facingRight: false, frameKey: null, transitionBeat: 'steady', transitionU: 1 };
      }
      const home = getStageHomeCenter();
      if (rel < plan.t1) {
        const u = ctx.clamp(rel / Math.max(0.01, plan.t1), 0, 1);
        return { phase: 'stand_walk_out', center: plan.edgeStageCenter, u, walkPhase: u * Math.PI * 2, leanDeg: -1.6, reachMix: 0, holdWord: false, dropU: 0, facingRight: (plan.rightTopEdgeCenter[0] - plan.edgeStageCenter[0]) > 1 };
      }
      if (rel < plan.t2) {
        const u = ctx.clamp((rel - plan.t1) / Math.max(0.01, plan.t2 - plan.t1), 0, 1), k = ctx.easeInOutCubic(u);
        return { phase: 'jump_to_edge', center: [ctx.lerp(plan.edgeStageCenter[0], plan.rightTopEdgeCenter[0], k), ctx.lerp(plan.edgeStageCenter[1], plan.rightTopEdgeCenter[1], k) - Math.sin(u * Math.PI) * 58], u, walkPhase: 0, leanDeg: ctx.lerp(-3.5, 1.8, u), reachMix: 0, holdWord: false, dropU: 0, facingRight: (plan.rightTopEdgeCenter[0] - plan.edgeStageCenter[0]) > 1 };
      }
      if (rel < plan.t3) {
        const u = ctx.clamp((rel - plan.t2) / Math.max(0.01, plan.t3 - plan.t2), 0, 1), k = ctx.easeInOutCubic(u);
        const dx = plan.topColCenter[0] - plan.rightTopEdgeCenter[0];
        const curX = ctx.lerp(plan.rightTopEdgeCenter[0], plan.topColCenter[0], k);
        const distPx = Math.abs(curX - plan.rightTopEdgeCenter[0]);
        const dir = dx < 0 ? -1 : 1;
        return { phase: 'walk_top', center: [curX, ctx.lerp(plan.rightTopEdgeCenter[1], plan.topColCenter[1], k)], u, walkPhase: (distPx / cfg.strideHalfPx) * Math.PI, leanDeg: dir * 1.8 * Math.sin(u * Math.PI), reachMix: 0, holdWord: false, dropU: 0, facingRight: dx > 1 };
      }
      if (plan.stepDur > 0 && rel < plan.t4) {
        const u = ctx.clamp((rel - plan.t3) / Math.max(0.01, plan.stepDur), 0, 1);
        const pts = [plan.topColCenter, ...plan.stepWaypoints];
        const segF = u * (pts.length - 1);
        const idx = Math.min(pts.length - 2, Math.floor(segF));
        const subU = segF - idx, sk = ctx.easeInOutCubic(subU);
        const cx = ctx.lerp(pts[idx][0], pts[idx + 1][0], sk);
        const cy = ctx.lerp(pts[idx][1], pts[idx + 1][1], sk) - Math.sin(subU * Math.PI) * 14;
        let distPx = Math.hypot(cx - pts[idx][0], ctx.lerp(pts[idx][1], pts[idx + 1][1], sk) - pts[idx][1]);
        for (let si = 0; si < idx; si++) distPx += Math.hypot(pts[si + 1][0] - pts[si][0], pts[si + 1][1] - pts[si][1]);
        return { phase: 'step_on_words', center: [cx, cy], u, walkPhase: (distPx / cfg.strideHalfPx) * Math.PI, leanDeg: 1.8 * Math.sin(subU * Math.PI), reachMix: 0, holdWord: false, dropU: 0, stepIdx: idx + 1, facingRight: (pts[idx + 1][0] - pts[idx][0]) > 1 };
      }
      if (rel < plan.t5) {
        const u = ctx.clamp((rel - plan.t4) / Math.max(0.01, plan.t5 - plan.t4), 0, 1);
        return { phase: 'reach_pickup', center: plan.wordPerchCenter, u, walkPhase: 0, leanDeg: ctx.smoothStep(u) * 2.5, reachMix: ctx.smoothStep(u), holdWord: u > 0.45, dropU: 0, facingRight: false };
      }
      if (rel < plan.t6) {
        const u = ctx.clamp((rel - plan.t5) / Math.max(0.01, plan.t6 - plan.t5), 0, 1);
        return { phase: 'inspect_hold', center: plan.wordPerchCenter, u, walkPhase: 0, leanDeg: Math.sin(ctx.sim.t * 2.2) * 1.8, reachMix: 1, holdWord: true, dropU: 0, facingRight: false };
      }
      if (rel < plan.t7) {
        const u = ctx.clamp((rel - plan.t6) / Math.max(0.01, plan.t7 - plan.t6), 0, 1);
        const k = ctx.easeInOutCubic(u);
        const curY = ctx.lerp(plan.wordPerchCenter[1], plan.groundY, k);
        const distY = Math.abs(curY - plan.wordPerchCenter[1]);
        const crawlPhase = (distY / cfg.crawlStrideHalfPx) * Math.PI + u * Math.PI * 1.5;
        return {
          phase: 'return_crawl_down',
          center: [plan.wordPerchCenter[0], curY],
          u,
          walkPhase: crawlPhase,
          leanDeg: Math.sin(crawlPhase) * 2.2,
          reachMix: 0,
          holdWord: false,
          dropU: k,
          facingRight: false,
          frameKey: pickCrawlFrame(crawlPhase),
          backFacing: true,
        };
      }
      if (rel < plan.t8) {
        const u = ctx.clamp((rel - plan.t7) / Math.max(0.01, plan.t8 - plan.t7), 0, 1);
        const beat = u < 0.24 ? 'overshoot' : 'steady';
        return {
          phase: 'return_turn_hold',
          center: [plan.wordPerchCenter[0], plan.groundY],
          u,
          walkPhase: 0,
          leanDeg: Math.sin(u * Math.PI * 2) * 1.6,
          reachMix: 1,
          holdWord: u >= 0.14,
          dropU: 1,
          facingRight: false,
          frameKey: pickTurnHoldFrame(),
          transitionBeat: beat,
          transitionU: u < 0.24 ? (u / 0.24) : 0,
        };
      }
      if (rel < plan.t9) {
        const u = ctx.clamp((rel - plan.t8) / Math.max(0.01, plan.t9 - plan.t8), 0, 1);
        const k = ctx.easeInOutCubic(u);
        const dropX = plan.wordPerchCenter[0];
        const dx = plan.edgeStageCenter[0] - dropX;
        const curX = ctx.lerp(dropX, plan.edgeStageCenter[0], k);
        const distPx = Math.abs(curX - dropX);
        return {
          phase: 'return_walk',
          center: [curX, plan.groundY],
          u, walkPhase: (distPx / cfg.strideHalfPx) * Math.PI,
          leanDeg: (dx < 0 ? -1.8 : 1.8) * Math.sin(u * Math.PI),
          reachMix: 0, holdWord: false, dropU: 1, facingRight: dx > 1,
        };
      }
      if (rel < plan.t10) {
        const u = ctx.clamp((rel - plan.t9) / Math.max(0.01, plan.t10 - plan.t9), 0, 1);
        const k = ctx.easeInOutCubic(u);
        return {
          phase: 'return_enter',
          center: [plan.edgeStageCenter[0], ctx.lerp(plan.groundY, plan.edgeStageCenter[1], k)],
          u, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 1, facingRight: false, frameKey: 'roam_walk-a',
        };
      }
      return { phase: 'none', center: home, u: 1, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 1, facingRight: false };
    }
    function triggerComposerRoam(forceManual = false, wordOverride = null) {
      if (ctx.state.squeezed || ctx.sim.asleepInCorner || ctx.state.framing === 'capsule') return false;
      if (ctx.sim.entranceActive) ctx.skipEntrance();
      const comp = findAntigravityComposer();
      const plucked = wordOverride != null ? String(wordOverride) : (comp ? extractComposerWord(comp.text) : '');
      if (!forceManual && (!comp || !plucked)) return false;
      if (!ctx.hasFullRoamSprites()) {
        ctx.onNoRoamFallback?.(plucked);
        return false;
      }
      const plan = buildRoamPlan(comp, plucked);
      ctx.sim.roamWord = plucked;
      ctx.sim.roamReply = buildComposerWordReply(plucked);
      ctx.sim.roamTarget = plan.rect;
      ctx.sim.roamPlan = plan;
      ctx.sim.roamFootprints = [];
      ctx.sim.roamStartCenter = plan.home;
      ctx.sim.roamPerchCenter = plan.wordPerchCenter;
      ctx.sim.roamPhase = 'stand_walk_out';
      ctx.sim.roamElapsed = 0;
      ctx.sim.roamLastAt = ctx.sim.t;
      ctx.sim.roamBurstKeys = 0;
      ctx.sim.roamBurstWindowStart = ctx.sim.t;
      ctx.sim.lastActivityAt = ctx.sim.t;
      if (ctx.statsOpen) ctx.toggleStatsPopover(false);
      if (typeof ctx.clearWhisper === 'function') ctx.clearWhisper();
      return true;
    }
    function buildIdleRoamPlan(actionId = null) {
      const cfg = getRoamCfg();
      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      const halfBox = ctx.ROAM_BOX_SIZE * 0.5;
      const home = getStageHomeCenter();
      const roamCfgList = (ctx.ACTION_TRANSITIONS && Array.isArray(ctx.ACTION_TRANSITIONS.roamActions))
        ? ctx.ACTION_TRANSITIONS.roamActions.filter((r) => r && r.strollPool)
        : [];
      const specs = roamCfgList.length
        ? roamCfgList
        : (Array.isArray(ctx.ROAM_ACTION_SPECS) && ctx.ROAM_ACTION_SPECS.length
          ? ctx.ROAM_ACTION_SPECS
          : [{ id: 'roam_inspect', holdSec: 3.4, zh: '出来巡视一下桌面喵 ✨', en: 'Patrolling the viewport nya ✨' }]);
      const availSpecs = ctx.canUseRoamFrame ? specs.filter((s) => ctx.canUseRoamFrame(s.id)) : specs;
      const pickPool = availSpecs.length ? availSpecs : specs;
      let spec = actionId ? specs.find((s) => s.id === actionId) : pickPool[Math.floor(Math.random() * pickPool.length)];
      if (!spec) spec = pickPool[0];
      let destKey = spec.id;
      if (ctx.canUseRoamFrame && !ctx.canUseRoamFrame(destKey)) {
        const fallback = pickPool.find((s) => s.id === 'roam_inspect') || pickPool[0];
        if (fallback && ctx.canUseRoamFrame(fallback.id)) {
          spec = fallback;
          destKey = fallback.id;
        } else {
          destKey = 'roam_walk-a';
        }
      }
      const sr = ctx.stageWrap.getBoundingClientRect();
      const preferLeft = home[0] >= vw * 0.45;
      const groundY = ctx.clamp(vh - halfBox - 10, halfBox + 8, Math.max(halfBox + 8, vh - halfBox - 8));
      const exitX = preferLeft
        ? ctx.clamp((sr.width > 10 ? sr.left - 18 : home[0] - 120), halfBox + 14, Math.max(halfBox + 14, vw - halfBox - 14))
        : ctx.clamp((sr.width > 10 ? sr.right + 18 : home[0] + 120), halfBox + 14, Math.max(halfBox + 14, vw - halfBox - 14));
      const exitCenter = [exitX, ctx.clamp(home[1] + 8, halfBox + 8, groundY)];
      const span = ctx.clamp(vw * 0.30, 150, 440);
      let rawDestX = preferLeft ? exitX - span - Math.random() * 80 : exitX + span + Math.random() * 80;
      const comp = findAntigravityComposer();
      if (comp && comp.rect && Math.abs(groundY - comp.rect.bottom) < halfBox * 1.45) {
        const compPad = halfBox + 14;
        if (rawDestX > comp.rect.left - halfBox * 0.6 && rawDestX < comp.rect.right + halfBox * 0.6) {
          const rightOption = comp.rect.right + compPad;
          const leftOption = comp.rect.left - compPad;
          if (rightOption <= vw - halfBox - 18 && Math.abs(rightOption - exitX) > 90) rawDestX = rightOption;
          else if (leftOption >= halfBox + 18) rawDestX = leftOption;
          else rawDestX = exitX;
        }
      }
      const destCenter = [ctx.clamp(rawDestX, halfBox + 18, Math.max(halfBox + 18, vw - halfBox - 18)), groundY];
      const walkDur = ctx.clamp(Math.abs(destCenter[0] - exitCenter[0]) / cfg.idleWalkSpeed, cfg.idleWalkDurMin, cfg.idleWalkDurMax);
      const holdDur = Number(spec.holdSec) || 3.4;
      const t1 = cfg.idleStandWalkOutSec, t2 = t1 + walkDur, t3 = t2 + holdDur, t4 = t3 + walkDur, t5 = t4 + cfg.idleReturnEnterSec;
      const loc = ctx.getLocale();
      return {
        mode: 'idle',
        cfg,
        destKey,
        reply: loc === 'en' ? spec.en : spec.zh,
        home,
        exitCenter,
        destCenter,
        wordPerchCenter: destCenter,
        t1, t2, t3, t4, t5, t6: t4, t7: t5,
      };
    }
    function triggerDeskIdleRoam(actionId = null) {
      if (ctx.state.squeezed || ctx.sim.asleepInCorner || ctx.state.framing === 'capsule') return false;
      if (!ctx.hasFullRoamSprites() || (ctx.canUseRoamFrame && !ctx.canUseRoamFrame('roam_walk-a'))) return false;
      if (ctx.sim.entranceActive) ctx.skipEntrance();
      const plan = buildIdleRoamPlan(actionId);
      ctx.sim.roamWord = '';
      ctx.sim.roamReply = plan.reply;
      ctx.sim.roamTarget = null;
      ctx.sim.roamPlan = plan;
      ctx.sim.roamFootprints = [];
      ctx.sim.roamStartCenter = plan.exitCenter;
      ctx.sim.roamPerchCenter = plan.destCenter;
      ctx.sim.roamPhase = 'stand_walk_out';
      ctx.sim.roamElapsed = 0;
      ctx.sim.roamLastAt = ctx.sim.t;
      ctx.sim.roamBurstKeys = 0;
      ctx.sim.roamBurstWindowStart = ctx.sim.t;
      ctx.sim.lastActivityAt = ctx.sim.t;
      if (ctx.statsOpen) ctx.toggleStatsPopover(false);
      if (typeof ctx.clearWhisper === 'function') ctx.clearWhisper();
      return true;
    }
    function retreatComposerRoam(immediate = false) {
      if (ctx.sim.roamPhase === 'none') return;
      if (immediate || !ctx.sim.roamPlan) {
        ctx.sim.roamPhase = 'none';
        ctx.sim.roamElapsed = 0;
        ctx.sim.roamCurRect = null;
        ctx.sim.roamPlan = null;
        ctx.sim.roamFootprints = [];
        ctx.roamWrap.style.display = 'none';
        return;
      }
      if (!['return_chair', 'return_crawl_down', 'return_turn_hold', 'return_walk', 'return_enter'].includes(ctx.sim.roamPhase)) {
        const cur = getRoamStateAtElapsed(ctx.sim.roamElapsed, ctx.sim.roamPlan);
        const cfg = ctx.sim.roamPlan.cfg || getRoamCfg();
        if (ctx.sim.roamPlan.mode === 'idle') {
          ctx.sim.roamPlan.destCenter = cur.center;
          ctx.sim.roamPlan.t3 = ctx.sim.roamElapsed;
          const backDur = ctx.clamp(Math.abs(ctx.sim.roamPlan.exitCenter[0] - cur.center[0]) / cfg.idleWalkSpeed, 1.4, cfg.idleWalkDurMax);
          ctx.sim.roamPlan.t4 = ctx.sim.roamElapsed + backDur;
          ctx.sim.roamPlan.t5 = ctx.sim.roamPlan.t4 + cfg.idleReturnEnterSec;
          ctx.sim.roamPhase = 'return_chair';
          return;
        }
        const plan = ctx.sim.roamPlan;
        plan.cfg = cfg;
        plan.wordPerchCenter = cur.center;
        plan.dropPoint = [cur.center[0], plan.groundY];
        const crawlDist = Math.abs(plan.groundY - cur.center[1]);
        const crawlDur = ctx.clamp(crawlDist / cfg.crawlSpeed, cfg.crawlDurMin, cfg.crawlDurMax);
        const walkBackDur = ctx.clamp(Math.abs(plan.edgeStageCenter[0] - cur.center[0]) / cfg.walkSpeed, cfg.walkDurMin, cfg.walkDurMax);
        plan.crawlDur = crawlDur;
        plan.walkBackDur = walkBackDur;
        plan.t7 = plan.t6 + crawlDur;
        plan.t8 = plan.t7 + cfg.returnTurnHoldCancelSec;
        plan.t9 = plan.t8 + walkBackDur;
        plan.t10 = plan.t9 + cfg.returnEnterSec;
        ctx.sim.roamPhase = 'return_crawl_down';
        ctx.sim.roamElapsed = plan.t6;
      }
    }
    return {
      buildComposerWordReply,
      findAntigravityComposer,
      getRoamStateAtElapsed,
      readComposerText,
      retreatComposerRoam,
      triggerComposerRoam,
      triggerDeskIdleRoam,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
