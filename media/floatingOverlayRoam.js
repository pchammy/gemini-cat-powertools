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
      const clampPt = (x, y) => [ctx.clamp(x, edgePadX, Math.max(edgePadX, vw - edgePadX)), ctx.clamp(y, halfBox + 8, Math.max(halfBox + 8, vh - edgePadB))];
      const home = getStageHomeCenter();
      const edgeStageCenter = clampPt(Math.max(rect.right + 18, Math.min(home[0] - 42, rect.right + 54)), Math.max(rect.top + 18, home[1] - 10));
      const rightTopEdgeCenter = clampPt(rect.right - 36, rect.top - footOffY);
      const topColCenter = clampPt(wordX, rect.top - footOffY);
      const wordPerchCenter = clampPt(wordX, wordTopY - footOffY);

      const stepWaypoints = [];
      if (lineIndex >= 1) {
        const steps = ctx.clamp(lineIndex, 1, 3);
        for (let i = 1; i <= steps; i++) {
          const u = i / steps;
          stepWaypoints.push(clampPt(ctx.lerp(topColCenter[0], wordPerchCenter[0], u), ctx.lerp(topColCenter[1], wordPerchCenter[1], u)));
        }
      }
      return { rect, wordX, wordTopY, lineIndex, home, edgeStageCenter, rightTopEdgeCenter, topColCenter, stepWaypoints, wordPerchCenter };
    }
    function buildRoamPlan(comp, word) {
      const loc = locateComposerWordTarget(comp, word);
      const stepDur = loc.stepWaypoints.length > 0 ? ctx.clamp(0.45 + loc.stepWaypoints.length * 0.26, 0.60, 1.15) : 0;
      const t1 = 0.65;              // stand_walk_out
      const t2 = t1 + 0.50;         // jump_to_edge
      const t3 = t2 + 0.65;         // walk_top
      const t4 = t3 + stepDur;      // step_on_words (0 if line 1)
      const t5 = t4 + 0.55;         // reach_pickup
      const t6 = t5 + 3.50;         // inspect_hold
      const t7 = t6 + 0.85;         // return_chair
      return { ...loc, stepDur, t1, t2, t3, t4, t5, t6, t7 };
    }
    function getRoamStateAtElapsed(rel, plan) {
      if (!plan) return { phase: 'none', center: getStageHomeCenter(), u: 0, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 0, facingRight: false };
      const home = getStageHomeCenter();
      if (rel < plan.t1) {
        const u = ctx.clamp(rel / 0.65, 0, 1), k = ctx.easeInOutCubic(u);
        return { phase: 'stand_walk_out', center: [ctx.lerp(plan.home[0], plan.edgeStageCenter[0], k), ctx.lerp(plan.home[1], plan.edgeStageCenter[1], k)], u, walkPhase: u * Math.PI * 4, leanDeg: -2.4, reachMix: 0, holdWord: false, dropU: 0, facingRight: (plan.edgeStageCenter[0] - plan.home[0]) > 1 };
      }
      if (rel < plan.t2) {
        const u = ctx.clamp((rel - plan.t1) / 0.50, 0, 1), k = ctx.easeInOutCubic(u);
        return { phase: 'jump_to_edge', center: [ctx.lerp(plan.edgeStageCenter[0], plan.rightTopEdgeCenter[0], k), ctx.lerp(plan.edgeStageCenter[1], plan.rightTopEdgeCenter[1], k) - Math.sin(u * Math.PI) * 58], u, walkPhase: 0, leanDeg: ctx.lerp(-4, 2, u), reachMix: 0, holdWord: false, dropU: 0, facingRight: (plan.rightTopEdgeCenter[0] - plan.edgeStageCenter[0]) > 1 };
      }
      if (rel < plan.t3) {
        const u = ctx.clamp((rel - plan.t2) / 0.65, 0, 1), k = ctx.easeInOutCubic(u);
        const dx = plan.topColCenter[0] - plan.rightTopEdgeCenter[0];
        const dir = dx < 0 ? -1 : 1;
        return { phase: 'walk_top', center: [ctx.lerp(plan.rightTopEdgeCenter[0], plan.topColCenter[0], k), ctx.lerp(plan.rightTopEdgeCenter[1], plan.topColCenter[1], k)], u, walkPhase: u * Math.PI * 4, leanDeg: dir * 2.2, reachMix: 0, holdWord: false, dropU: 0, facingRight: dx > 1 };
      }
      if (plan.stepDur > 0 && rel < plan.t4) {
        const u = ctx.clamp((rel - plan.t3) / plan.stepDur, 0, 1);
        const pts = [plan.topColCenter, ...plan.stepWaypoints];
        const segF = u * (pts.length - 1);
        const idx = Math.min(pts.length - 2, Math.floor(segF));
        const subU = segF - idx, sk = ctx.easeInOutCubic(subU);
        const cx = ctx.lerp(pts[idx][0], pts[idx + 1][0], sk);
        const cy = ctx.lerp(pts[idx][1], pts[idx + 1][1], sk) - Math.sin(subU * Math.PI) * 14;
        return { phase: 'step_on_words', center: [cx, cy], u, walkPhase: u * Math.PI * 2 * (pts.length - 1), leanDeg: 2.5, reachMix: 0, holdWord: false, dropU: 0, stepIdx: idx + 1, facingRight: (pts[idx + 1][0] - pts[idx][0]) > 1 };
      }
      if (rel < plan.t5) {
        const u = ctx.clamp((rel - plan.t4) / 0.55, 0, 1);
        return { phase: 'reach_pickup', center: plan.wordPerchCenter, u, walkPhase: 0, leanDeg: ctx.smoothStep(u) * 3.0, reachMix: ctx.smoothStep(u), holdWord: u > 0.45, dropU: 0, facingRight: false };
      }
      if (rel < plan.t6) {
        const u = ctx.clamp((rel - plan.t5) / 3.50, 0, 1);
        return { phase: 'inspect_hold', center: plan.wordPerchCenter, u, walkPhase: 0, leanDeg: Math.sin(ctx.sim.t * 2.2) * 1.8, reachMix: 1, holdWord: true, dropU: 0, facingRight: false };
      }
      if (rel < plan.t7) {
        const u = ctx.clamp((rel - plan.t6) / 0.85, 0, 1);
        if (u < 0.26) {
          const su = u / 0.26;
          return { phase: 'return_chair', center: plan.wordPerchCenter, u, walkPhase: 0, leanDeg: (1 - su) * 3.0, reachMix: 1 - su, holdWord: su < 0.55, dropU: su, facingRight: false };
        }
        if (u < 0.62) {
          const ju = (u - 0.26) / 0.36, jk = ctx.easeInOutCubic(ju);
          return { phase: 'return_chair', center: [ctx.lerp(plan.wordPerchCenter[0], plan.edgeStageCenter[0], jk), ctx.lerp(plan.wordPerchCenter[1], plan.edgeStageCenter[1], jk) - Math.sin(ju * Math.PI) * 54], u, walkPhase: 0, leanDeg: 3.0, reachMix: 0, holdWord: false, dropU: 1, facingRight: (plan.edgeStageCenter[0] - plan.wordPerchCenter[0]) > 1 };
        }
        const wu = (u - 0.62) / 0.38, wk = ctx.easeInOutCubic(wu);
        return { phase: 'return_chair', center: [ctx.lerp(plan.edgeStageCenter[0], home[0], wk), ctx.lerp(plan.edgeStageCenter[1], home[1], wk)], u, walkPhase: wu * Math.PI * 3, leanDeg: 2.2, reachMix: 0, holdWord: false, dropU: 1, facingRight: (home[0] - plan.edgeStageCenter[0]) > 1 };
      }
      return { phase: 'none', center: home, u: 1, walkPhase: 0, leanDeg: 0, reachMix: 0, holdWord: false, dropU: 1, facingRight: false };
    }
    function triggerComposerRoam(forceManual = false, wordOverride = null) {
      if (ctx.state.squeezed || ctx.sim.asleepInCorner || ctx.state.framing === 'capsule') return false;
      if (ctx.sim.entranceActive) ctx.skipEntrance();
      const comp = findAntigravityComposer();
      const plucked = wordOverride != null ? String(wordOverride) : (comp ? extractComposerWord(comp.text) : '');
      if (!forceManual && (!comp || !plucked)) return false;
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
      if (ctx.sim.roamPhase !== 'return_chair') {
        const cur = getRoamStateAtElapsed(ctx.sim.roamElapsed, ctx.sim.roamPlan);
        ctx.sim.roamPlan.wordPerchCenter = cur.center;
        ctx.sim.roamPhase = 'return_chair';
        ctx.sim.roamElapsed = ctx.sim.roamPlan.t6;
      }
    }
    return {
      buildComposerWordReply,
      findAntigravityComposer,
      getRoamStateAtElapsed,
      readComposerText,
      retreatComposerRoam,
      triggerComposerRoam,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
