(function initGeminiCat_createOwnerQuotaUi(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createOwnerQuotaUi = function createOwnerQuotaUi(ctx) {
    const root = ctx.root;
    function isSmallScaleSimplified() {
      const threshold = Number(ctx.SHARED_RULES.smallScaleSimplifyThreshold ?? 0.9);
      return Number(ctx.state.scale || ctx.DEFAULT_SCALE) < threshold;
    }
    function renderAgentBadge() {
      const st = String(ctx.latestAgentState?.state || 'idle');
      if (st === 'idle' || ctx.state.squeezed) {
        ctx.agentBadgeEl.classList.remove('is-on');
        return;
      }
      const en = ctx.getLocale() === 'en';
      const labels = {
        thinking: en ? 'Thinking' : '思考中',
        running_tool: en ? 'Running tool' : '调用工具',
        waiting_approval: en ? 'Needs approval' : '待你拍板',
        error: en ? 'Error' : '需要排查',
        done: en ? 'Done' : '已完成',
      };
      ctx.agentBadgeEl.dataset.state = st;
      ctx.agentBadgeEl.textContent = '';
      const dot = document.createElement('span');
      dot.className = 'gcp-agent-dot';
      const lbl = document.createElement('span');
      lbl.textContent = String(labels[st] || st);
      ctx.agentBadgeEl.append(dot, lbl);
      ctx.agentBadgeEl.title = ctx.latestAgentState?.detail || (ctx.latestAgentState?.conversationId ? `/c/${ctx.latestAgentState.conversationId}` : '');
      ctx.agentBadgeEl.classList.add('is-on');
    }
    ctx.agentBadgeEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const cid = String(ctx.latestAgentState?.conversationId || '').trim();
      if (!cid || !/^[a-zA-Z0-9_-]{6,128}$/.test(cid)) return;
      const link = document.querySelector(`a[href*="/c/${cid}"]`);
      if (link && typeof link.click === 'function') { link.click(); return; }
      try { root.location.assign(`/c/${cid}`); } catch (err) { ctx.logSwallowed('jumpConversation', err); }
    });
    function quotaColor(f, slot = '5h') {
      const warn = Number(ctx.SHARED_RULES.quotaWarnFraction ?? 0.2);
      const crit = Number(ctx.SHARED_RULES.quotaCriticalFraction ?? 0.05);
      if (f <= crit) return '#e11d48';
      if (f <= warn) return '#d97706';
      return slot === 'weekly' ? '#6366f1' : '#0ea5e9';
    }
    function readQuotaFraction(slot) {
      if (slot == null) return null;
      if (typeof slot === 'number' && Number.isFinite(slot)) return ctx.clamp(slot, 0, 1);
      if (typeof slot !== 'object') return null;
      const raw = typeof slot.fraction === 'number'
        ? slot.fraction
        : (typeof slot.remainingFraction === 'number' ? slot.remainingFraction : null);
      return raw != null && Number.isFinite(raw) ? ctx.clamp(raw, 0, 1) : null;
    }
    function normalizeGeminiPool(obj) {
      if (!obj || typeof obj !== 'object') return null;
      const s5 = readQuotaFraction(obj['5h']);
      const sw = readQuotaFraction(obj.weekly);
      if (s5 == null && sw == null) return null;
      return {
        '5h': s5 != null ? { ...(typeof obj['5h'] === 'object' ? obj['5h'] : {}), fraction: s5, remainingFraction: s5 } : null,
        weekly: sw != null ? { ...(typeof obj.weekly === 'object' ? obj.weekly : {}), fraction: sw, remainingFraction: sw } : null,
      };
    }
    function unwrapQuotaPools(raw) {
      if (!raw || typeof raw !== 'object') return {};
      const src = (raw.pools && typeof raw.pools === 'object') ? raw.pools : raw;
      const gem = normalizeGeminiPool(src.gemini) || normalizeGeminiPool(src) || null;
      return gem ? { ...src, gemini: gem } : { ...src };
    }
    function getQuotaStrings() {
      const loc = ctx.getLocale() === 'en' ? 'en' : 'zh';
      const qi = ctx.BOOT_I18N?.quota?.[loc] || {};
      const pi = ctx.BOOT_I18N?.prismPanel?.[loc] || {};
      const en = loc === 'en';
      return {
        en,
        lastRunTitle: pi.lastRun || (en ? 'Last Run' : '上次运行'),
        input: pi.input || (en ? 'Input' : '输入'),
        output: pi.output || (en ? 'Output' : '输出'),
        cacheRead: pi.cacheRead || (en ? 'Cache R' : '缓存读'),
        cacheWrite: en ? 'Cache W' : '缓存写',
        thinking: pi.thinking || (en ? 'Think*' : '思考*'),
        total: en ? 'Total' : '总计',
        today: pi.todayTotal || (en ? 'Today' : '今日累计'),
        unpriced: pi.unpriced || (en ? 'unpriced' : '待匹配费率'),
        noData: pi.noData || (en ? 'No run data in agy-powertools cache yet.' : '暂未读取到 agy-powertools 最近运行记录。'),
        fiveHour: qi.fiveHour || '5h',
        weekly: qi.weekly || (en ? 'wk' : '周'),
        quotaTitle: qi.title || (en ? 'Gemini Quota' : 'Gemini 配额'),
        noQuota: qi.noData || (en ? 'No quota sample' : '暂无额度样本'),
      };
    }
    function formatUsageTok(n) {
      const v = Math.max(0, Math.round(Number(n) || 0));
      if (v < 1000) return String(v);
      if (v < 1_000_000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
      return (v / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M';
    }
    function formatUsageUsd(v) {
      if (v == null || !Number.isFinite(Number(v))) return '—';
      const n = Math.max(0, Number(v));
      if (n === 0) return '$0.00';
      return '$' + n.toFixed(n < 0.01 ? 4 : 2);
    }
    function formatUsageCny(v) {
      if (v == null || !Number.isFinite(Number(v))) return '—';
      const n = Math.max(0, Number(v));
      if (n === 0) return '¥0.00';
      return '¥' + n.toFixed(n < 0.05 ? 3 : 2);
    }
    function getEffectiveGeminiQuota() {
      const snap = normalizeGeminiPool(ctx.latestLastRunUsage?.quota?.gemini);
      if (snap) return snap;
      const pools = unwrapQuotaPools(ctx.latestQuotaSnapshot);
      return normalizeGeminiPool(pools?.gemini) || normalizeGeminiPool(pools) || {};
    }
    let usagePopPinned = false;
    let usageCloseTimer = null;
    let usageOverPill = false;
    let usageOverPop = false;
    function clearUsageCloseTimer() {
      if (usageCloseTimer != null) {
        clearTimeout(usageCloseTimer);
        usageCloseTimer = null;
      }
    }
    function scheduleUsageHide() {
      clearUsageCloseTimer();
      usageCloseTimer = setTimeout(() => {
        usageCloseTimer = null;
        if (!usageOverPill && !usageOverPop && !usagePopPinned) {
          const pop = ctx.usagePopoverEl;
          if (pop) pop.classList.remove('is-on');
        }
      }, 160);
    }
    function ensureUsagePopoverEl() {
      let pop = ctx.usagePopoverEl;
      if (pop) return pop;
      const sr = ctx.quotaWrapEl.getRootNode ? ctx.quotaWrapEl.getRootNode() : null;
      if (!sr || !sr.appendChild) return null;
      pop = document.createElement('div');
      pop.className = 'gcp-usage-pop';
      pop.setAttribute('role', 'tooltip');
      pop.addEventListener('mouseenter', () => {
        usageOverPop = true;
        clearUsageCloseTimer();
      });
      pop.addEventListener('mouseleave', () => {
        usageOverPop = false;
        scheduleUsageHide();
      });
      sr.appendChild(pop);
      ctx.usagePopoverEl = pop;
      return pop;
    }
    function hideUsagePopover(force = false) {
      clearUsageCloseTimer();
      if (usagePopPinned && !force) return;
      usagePopPinned = false;
      const pop = ctx.usagePopoverEl;
      if (pop) pop.classList.remove('is-on');
    }
    function showUsagePopover(pin = false) {
      if (pin) usagePopPinned = !usagePopPinned;
      const pop = ensureUsagePopoverEl();
      if (!pop) return;
      if (pin && !usagePopPinned) { pop.classList.remove('is-on'); return; }
      const qs = getQuotaStrings();
      const en = qs.en;
      const usage = ctx.latestLastRunUsage || null;
      const lr = usage && usage.lastRun ? usage.lastRun : null;
      const today = usage && usage.todaySummary ? usage.todaySummary : null;
      const conv = usage && usage.conversationSummary ? usage.conversationSummary : null;
      const gem = getEffectiveGeminiQuota();
      const q5 = readQuotaFraction(gem?.['5h']);
      const qw = readQuotaFraction(gem?.weekly);
      const frag = document.createDocumentFragment();
      const mkDiv = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
      const mkSpan = (cls, txt) => { const s = document.createElement('span'); if (cls) s.className = cls; s.textContent = String(txt ?? ''); return s; };
      const mkStrong = (txt) => { const s = document.createElement('strong'); s.textContent = String(txt ?? ''); return s; };
      const mkB = (txt) => { const s = document.createElement('b'); s.textContent = String(txt ?? ''); return s; };
      const mkHead = (rightTxt) => {
        const d = mkDiv('gcp-up-head');
        d.append(mkSpan('', `${qs.lastRunTitle} · PowerTools`), mkStrong(rightTxt));
        return d;
      };
      const mkLine = (lblTxt, valTxt) => {
        const d = mkDiv('gcp-up-line');
        d.append(mkSpan('', lblTxt), mkB(valTxt));
        return d;
      };
      if (lr) {
        const tsStr = lr.timestamp ? new Date(lr.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
        const priceTxt = lr.pricingMatched === false ? qs.unpriced : `${formatUsageUsd(lr.usdCost)} · ${formatUsageCny(lr.cnyCost)}`;
        frag.appendChild(mkHead(`${formatUsageTok(lr.totalTokens)} · ${lr.pricingMatched === false ? '—' : formatUsageUsd(lr.usdCost)}`));
        const sub = mkDiv('gcp-up-sub');
        sub.textContent = `${lr.model || 'unknown'}${tsStr ? ` · ${tsStr}` : ''} · ${priceTxt}${usage.fxRate ? ` (fx ${Number(usage.fxRate).toFixed(2)})` : ''}`;
        frag.appendChild(sub);
        const grid = mkDiv('gcp-up-grid');
        for (const [k, v] of [
          [qs.input, formatUsageTok(lr.inputTokens)],
          [qs.output, formatUsageTok(lr.outputTokens)],
          [qs.cacheRead, formatUsageTok(lr.cacheReadTokens)],
          [qs.cacheWrite, formatUsageTok(lr.cacheWriteTokens)],
          [`${qs.thinking}*`, formatUsageTok(lr.thinkingTokens)],
          [qs.total, formatUsageTok(lr.totalTokens)],
        ]) {
          const cell = document.createElement('div');
          cell.append(mkSpan('', k), mkB(v));
          grid.appendChild(cell);
        }
        frag.appendChild(grid);
        const note = mkDiv('gcp-up-note');
        note.textContent = en ? '*Thinking tokens are included inside output tokens.' : '*思考 tokens 已包含在输出 tokens 内，不重复计费。';
        frag.appendChild(note);
      } else {
        frag.appendChild(mkHead('—'));
        const sub = mkDiv('gcp-up-sub');
        sub.textContent = qs.noData;
        frag.appendChild(sub);
      }
      if (today) {
        frag.appendChild(mkLine(`${qs.today} (${Math.max(0, Number(today.runCount) || 0)})`, `${formatUsageTok(today.totalTokens)} · ${formatUsageUsd(today.usdCost)} · ${formatUsageCny(today.cnyCost)}`));
      }
      if (conv && conv.conversationId) {
        frag.appendChild(mkLine(`${en ? 'Conversation' : '当前对话'} (${Math.max(0, Number(conv.runCount) || 0)})`, `${formatUsageTok(conv.totalTokens)} · ${formatUsageUsd(conv.usdCost)}`));
      }
      if (typeof q5 === 'number' || typeof qw === 'number') {
        const hTxt = typeof q5 === 'number' ? `${Math.round(q5 * 100)}%` : '—';
        const wTxt = typeof qw === 'number' ? `${Math.round(qw * 100)}%` : '—';
        frag.appendChild(mkLine(qs.quotaTitle, `${qs.fiveHour} ${hTxt} · ${qs.weekly} ${wTxt}`));
      }
      pop.textContent = '';
      pop.appendChild(frag);
      const r = ctx.quotaWrapEl.getBoundingClientRect();
      const vw = root.innerWidth || 1280;
      const vh = root.innerHeight || 800;
      pop.classList.add('is-on');
      const pw = pop.offsetWidth || 268;
      const ph = pop.offsetHeight || 150;
      const gap = 8;
      let left = ctx.clamp(r.right - pw, gap, Math.max(gap, vw - pw - gap));
      let top;
      if (r.top - ph - gap >= gap) {
        top = r.top - ph - gap;
      } else if (r.bottom + ph + gap <= vh - gap) {
        top = r.bottom + gap;
      } else if (r.left - pw - gap >= gap) {
        left = r.left - pw - gap;
        top = ctx.clamp(r.top, gap, Math.max(gap, vh - ph - gap));
      } else if (r.right + pw + gap <= vw - gap) {
        left = r.right + gap;
        top = ctx.clamp(r.top, gap, Math.max(gap, vh - ph - gap));
      } else {
        const spaceAbove = r.top - gap;
        const spaceBelow = vh - r.bottom - gap;
        top = spaceAbove >= spaceBelow
          ? gap
          : Math.max(gap, vh - ph - gap);
      }
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    }
    ctx.quotaWrapEl.addEventListener('mouseenter', () => {
      usageOverPill = true;
      clearUsageCloseTimer();
      showUsagePopover(false);
    });
    ctx.quotaWrapEl.addEventListener('mouseleave', () => {
      usageOverPill = false;
      scheduleUsageHide();
    });
    ctx.quotaWrapEl.addEventListener('click', (e) => {
      e.stopPropagation();
      clearUsageCloseTimer();
      showUsagePopover(true);
    });

    function buildDualArcQuotaCanvas(q5, qw) {
      const size = 20;
      const scale = size / 24;
      const dpr = Math.max(1, Math.min(3, Number(root.devicePixelRatio) || 1));
      const canvas = document.createElement('canvas');
      canvas.className = 'gcp-quota-ring';
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      canvas.setAttribute('aria-hidden', 'true');
      canvas.setAttribute('data-ring-5h-pct', typeof q5 === 'number' ? String(Math.round(ctx.clamp(q5, 0, 1) * 100)) : 'na');
      canvas.setAttribute('data-ring-weekly-pct', typeof qw === 'number' ? String(Math.round(ctx.clamp(qw, 0, 1) * 100)) : 'na');
      if (q5 == null) canvas.setAttribute('data-ring-5h-missing', 'true');
      if (qw == null) canvas.setAttribute('data-ring-weekly-missing', 'true');
      const g = canvas.getContext && canvas.getContext('2d');
      if (g) {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, size, size);
        const cx = size * 0.5;
        const cy = size * 0.5;
        const startAng = -Math.PI * 0.5;
        const drawRing = (rRaw, frac, slot) => {
          const r = rRaw * scale;
          const lw = 2.5 * scale;
          g.save();
          g.beginPath();
          g.arc(cx, cy, r, 0, Math.PI * 2);
          g.strokeStyle = 'rgba(148,163,184,0.28)';
          g.lineWidth = lw;
          g.setLineDash([]);
          g.stroke();
          if (frac == null) {
            g.beginPath();
            g.arc(cx, cy, r, 0, Math.PI * 2);
            g.strokeStyle = '#94a3b8';
            g.lineWidth = 2.1 * scale;
            g.lineCap = 'round';
            g.setLineDash([2.4 * scale, 2.4 * scale]);
            g.stroke();
          } else {
            const f = ctx.clamp(frac, 0, 1);
            if (f > 0) {
              const sweep = Math.max(0.08, f * Math.PI * 2);
              g.beginPath();
              g.arc(cx, cy, r, startAng, startAng + sweep);
              g.strokeStyle = quotaColor(f, slot);
              g.lineWidth = lw;
              g.lineCap = 'round';
              g.setLineDash([]);
              g.stroke();
            }
          }
          g.restore();
        };
        // Outer arc = weekly, inner arc = 5h
        drawRing(9.5, qw, 'weekly');
        drawRing(5.9, q5, '5h');
      }
      return canvas;
    }

    function renderQuotaRing() {
      const gem = getEffectiveGeminiQuota();
      const q5 = readQuotaFraction(gem?.['5h']);
      const qw = readQuotaFraction(gem?.weekly);
      const hasQuota = typeof q5 === 'number' || typeof qw === 'number';
      const usage = ctx.latestLastRunUsage || null;
      const lr = usage && usage.available !== false && usage.lastRun ? usage.lastRun : null;
      const qs = getQuotaStrings();
      const en = qs.en;
      const hTxt = typeof q5 === 'number' ? Math.round(q5 * 100) + '%' : '—';
      const wTxt = typeof qw === 'number' ? Math.round(qw * 100) + '%' : '—';
      let pillText = '—';
      if (lr) {
        const tokTxt = formatUsageTok(lr.totalTokens);
        const costTxt = lr.pricingMatched === false ? '—' : formatUsageUsd(lr.usdCost);
        pillText = `${tokTxt} · ${costTxt}`;
      }
      ctx.quotaWrapEl.textContent = '';
      const qRing = buildDualArcQuotaCanvas(q5, qw);
      const qTxt = document.createElement('span');
      qTxt.className = 'gcp-quota-txt';
      qTxt.textContent = pillText;
      ctx.quotaWrapEl.append(qRing, qTxt);
      ctx.quotaWrapEl.dataset.q5 = typeof q5 === 'number' ? String(Math.round(q5 * 100)) : 'na';
      ctx.quotaWrapEl.dataset.qw = typeof qw === 'number' ? String(Math.round(qw * 100)) : 'na';
      const titleStr = lr
        ? `${lr.model || 'Gemini'} · ${formatUsageTok(lr.totalTokens)} tok · ${lr.pricingMatched === false ? '—' : `${formatUsageUsd(lr.usdCost)} / ${formatUsageCny(lr.cnyCost)}`} · 5h ${hTxt} · ${qs.weekly} ${wTxt}`
        : (hasQuota
            ? (en ? `Gemini 5h: ${hTxt} · weekly: ${wTxt}` : `Gemini 5h: ${hTxt} · 周: ${wTxt}`)
            : qs.noQuota);
      ctx.quotaWrapEl.title = titleStr;
      ctx.quotaWrapEl.setAttribute('aria-label', titleStr);
      ctx.quotaWrapEl.classList.add('is-on');
      if (usagePopPinned && ctx.usagePopoverEl?.classList.contains('is-on')) showUsagePopover(false);
    }
    function showPrivacyNotice() {
      const loc = ctx.getLocale() === 'en' ? 'en' : 'zh';
      const en = loc === 'en';
      const pver = Number(ctx.SHARED_RULES.privacyNoticeVersion || 1);
      const privI18n = ctx.BOOT_I18N?.privacy?.[loc] || {};
      ctx.privacyModalEl.textContent = '';
      const titleEl = document.createElement('div');
      titleEl.className = 'gcp-privacy-title';
      titleEl.textContent = privI18n.title || (en ? 'About & Privacy · Gemini Cat' : '关于与隐私说明 · Gemini 娘');
      const bodyEl = document.createElement('div');
      bodyEl.className = 'gcp-privacy-body';
      const rawBody = typeof privI18n.body === 'string' && privI18n.body.trim()
        ? privI18n.body.trim().split('\n')
        : (en
            ? [
                '1. Keystrokes are counted locally for animation & typing stats only (never uploaded).',
                '2. Personalized memory & custom .md persona are OFF by default.',
                '3. In-page overlay uses local Chromium DevToolsActivePort (CDP) injection.',
                '4. Stats, memory, persona .md, agent status & quota rings stay local under plugin_data.',
              ]
            : [
                '1. 按键监听仅在本地驱动动画与统计次数，不上传明文内容、密码或剪贴板。',
                '2. 专属记忆与 .md 人设默认关闭，仅在你确认后启用。',
                '3. 页面内浮层通过本机 Chromium DevToolsActivePort (CDP) 注入。',
                '4. 所有统计、记忆、人设 .md、Agent 状态与配额环均仅保存在本机 plugin_data。',
              ]);
      rawBody.forEach((line, idx) => {
        if (idx > 0) bodyEl.appendChild(document.createElement('br'));
        bodyEl.appendChild(document.createTextNode(line));
      });
      const actionsEl = document.createElement('div');
      actionsEl.className = 'gcp-privacy-actions';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'gcp-btn is-on';
      okBtn.id = 'gcp-privacy-ok';
      okBtn.textContent = privI18n.okBtn || (en ? 'Got it' : '我知道了');
      actionsEl.appendChild(okBtn);
      ctx.privacyModalEl.append(titleEl, bodyEl, actionsEl);
      ctx.privacyModalEl.classList.add('is-open');
      ctx.ownerNoticeEl.classList.toggle('is-below-privacy', true);
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.privacyModalEl, true);
      okBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ctx.privacyModalEl.classList.remove('is-open');
        ctx.ownerNoticeEl.classList.toggle('is-below-privacy', false);
        if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.privacyModalEl, false);
        ctx.saveState({ privacyNoticeShown: true, privacyNoticeVersion: pver });
      });
    }
    function showOnboardingGuide() {
      const loc = ctx.getLocale() === 'en' ? 'en' : 'zh';
      const en = loc === 'en';
      const ob = ctx.BOOT_I18N?.onboarding?.[loc] || {};
      ctx.privacyModalEl.textContent = '';
      const titleEl = document.createElement('div');
      titleEl.className = 'gcp-privacy-title';
      titleEl.textContent = ob.title || (en ? 'Quick Guide · Gemini Cat' : '3 步快速上手 · Gemini 娘');
      const steps = Array.isArray(ob.steps) && ob.steps.length === 3
        ? ob.steps
        : (en
            ? [
                '1. Drag to reposition; click head, belly, or tail to pet.',
                '2. Right-click to open Control Panel (outfits, scenes, sound & motion).',
                '3. Check the top dual-arc quota ring & task bubble for live 5h/weekly quota.',
              ]
            : [
                '1. 左键拖动调整位置；点击头、肚子或尾巴触发互动反馈。',
                '2. 右键打开控制面板，随时切换衣橱、场景、音效与减少动态效果。',
                '3. 顶部双弧配额环（内 5h / 外周）与任务气泡实时展示额度与待办。',
              ]);
      const listEl = document.createElement('div');
      listEl.className = 'gcp-privacy-body';
      steps.forEach((line, idx) => {
        if (idx > 0) listEl.appendChild(document.createElement('br'));
        listEl.appendChild(document.createTextNode(line));
      });
      const detailsEl = document.createElement('details');
      detailsEl.className = 'gcp-ob-privacy';
      const sumEl = document.createElement('summary');
      sumEl.textContent = ob.privacySummary || (en ? 'About & Privacy (local-first)' : '关于与隐私说明（本地优先 · 点击展开）');
      const pText = document.createElement('div');
      pText.className = 'gcp-ob-privacy-note';
      pText.textContent = ob.privacyNote || (en
        ? 'Keystrokes stay local; personalized memory defaults OFF. View full notice anytime under Settings → About & Privacy.'
        : '按键仅在本地统计次数，专属记忆默认关闭。完整声明可随时在右键「关于与隐私说明」查看。');
      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.className = 'gcp-btn';
      fullBtn.textContent = ob.fullNoticeBtn || (en ? 'Open full notice' : '查看完整声明');
      fullBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        showPrivacyNotice();
      });
      detailsEl.append(sumEl, pText, fullBtn);
      const actionsEl = document.createElement('div');
      actionsEl.className = 'gcp-privacy-actions';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'gcp-btn is-on';
      okBtn.id = 'gcp-onboarding-ok';
      okBtn.textContent = ob.startBtn || (en ? 'Start Coding' : '开始陪伴');
      actionsEl.appendChild(okBtn);
      ctx.privacyModalEl.append(titleEl, listEl, detailsEl, actionsEl);
      ctx.privacyModalEl.classList.add('is-open');
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.privacyModalEl, true);
      okBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ctx.privacyModalEl.classList.remove('is-open');
        if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.privacyModalEl, false);
        ctx.saveState({ onboardingDismissed: true, privacyNoticeShown: true, privacyNoticeVersion: Number(ctx.SHARED_RULES.privacyNoticeVersion || 1) });
      });
    }

    // Owner Memory & Custom .md Persona (OFF by default; explicit opt-in declaration + .md hot-reload + optional AI distill)
    const OWNER_STYLE_DEFAULTS = (ctx.SHARED_RULES.ownerStyle && typeof ctx.SHARED_RULES.ownerStyle === 'object') ? ctx.SHARED_RULES.ownerStyle : {};
    let ownerStyleData = {
      config: {
        enabled: Boolean(OWNER_STYLE_DEFAULTS.enabled),
        noticeDismissed: Boolean(OWNER_STYLE_DEFAULTS.noticeSeen),
        aiDistillEnabled: Boolean(OWNER_STYLE_DEFAULTS.aiDistillEnabled),
        autoDistillEnabled: Boolean(OWNER_STYLE_DEFAULTS.autoDistillEnabled),
        aiModel: String(OWNER_STYLE_DEFAULTS.aiModel || 'gemini-2.5-flash'),
        aiDailyCap: Number(OWNER_STYLE_DEFAULTS.dailyAiCap ?? 5),
        aiDailyCount: 0,
        aiDayKey: '',
        aiEstimatedTokensPerRun: Number(OWNER_STYLE_DEFAULTS.aiEstimatedTokensPerRun ?? 1800),
        hasApiKey: false,
        hasCustomEndpoint: false,
        maxTraces: Number(OWNER_STYLE_DEFAULTS.maxTraces ?? 200),
      },
      profile: {
        version: 1,
        enabled: Boolean(OWNER_STYLE_DEFAULTS.enabled),
        noticeDismissed: Boolean(OWNER_STYLE_DEFAULTS.noticeSeen),
        totalTraces: 0,
        lastUpdatedAt: null,
        recentTraces: [],
        recentTopics: [],
        topPhrases: [],
        fillers: [],
        punctuationProfile: { tildeRate: 0, exclaimRate: 0, ellipsisRate: 0, questionRate: 0, periodRate: 0 },
        avgLen: 0,
        activeHours: {},
        stylePromptHint: '',
        tokenMode: 'off',
        aiProfileSummary: null,
        customLines: {},
        personaPath: '',
        personaExists: false,
        personaUpdatedAt: null,
        personaRulesSummary: '',
        personaTotalLines: 0,
      },
      noticeRequired: false,
      tokenMode: 'off',
      estimatedTokensPerRun: Number(OWNER_STYLE_DEFAULTS.aiEstimatedTokensPerRun ?? 1800),
      personaPath: '',
      personaExists: false,
      personaTotalLines: 0,
    };
    let ownerMemOpen = false;
    let ownerMemMsg = { text: '', kind: '' };
    let ownerToastTimer = null;
    let ownerDistillBusy = false;

    const isOwnerStyleEnabled = () => Boolean(ownerStyleData?.config?.enabled);

    function getOwnerPersonaLineCount() {
      const reported = Number(ownerStyleData?.personaTotalLines ?? ownerStyleData?.profile?.personaTotalLines ?? 0);
      if (reported > 0) return reported;
      const customMap = ownerStyleData?.profile?.customLines;
      if (!customMap || typeof customMap !== 'object') return 0;
      let sum = 0;
      for (const arr of Object.values(customMap)) {
        if (Array.isArray(arr)) sum += arr.filter(Boolean).length;
      }
      return sum;
    }

    function getOwnerStyleStatusText() {
      const en = ctx.getLocale() === 'en';
      const on = isOwnerStyleEnabled();
      const aiOn = on && Boolean(ownerStyleData?.config?.aiDistillEnabled);
      const autoOn = aiOn && Boolean(ownerStyleData?.config?.autoDistillEnabled);
      const lines = getOwnerPersonaLineCount();
      if (!on) return en ? 'OFF (Stock)' : '已关闭（原生台词）';
      if (autoOn) return en ? `ON · Auto AI (${lines} lines)` : `已开启 · 自动AI提炼（${lines} 条）`;
      if (aiOn) return en ? `ON · Manual AI (${lines} lines)` : `已开启 · 手动AI提炼（${lines} 条）`;
      return en ? `ON · Local (${lines} lines)` : `已开启 · 本地学习（${lines} 条）`;
    }

    function applyOwnerStylePayload(payload, opts = {}) {
      if (!payload || typeof payload !== 'object') return;
      if (payload.config && typeof payload.config === 'object') {
        ownerStyleData.config = { ...ownerStyleData.config, ...payload.config };
      }
      if (payload.profile && typeof payload.profile === 'object') {
        ownerStyleData.profile = { ...ownerStyleData.profile, ...payload.profile };
      }
      if (typeof payload.personaPath === 'string') {
        ownerStyleData.personaPath = payload.personaPath;
        ownerStyleData.profile.personaPath = payload.personaPath;
      } else if (typeof payload.profile?.personaPath === 'string') {
        ownerStyleData.personaPath = payload.profile.personaPath;
      }
      if (typeof payload.personaExists === 'boolean') {
        ownerStyleData.personaExists = payload.personaExists;
        ownerStyleData.profile.personaExists = payload.personaExists;
      } else if (typeof payload.profile?.personaExists === 'boolean') {
        ownerStyleData.personaExists = payload.profile.personaExists;
      }
      if (typeof payload.personaTotalLines === 'number') {
        ownerStyleData.personaTotalLines = payload.personaTotalLines;
        ownerStyleData.profile.personaTotalLines = payload.personaTotalLines;
      } else if (typeof payload.profile?.personaTotalLines === 'number') {
        ownerStyleData.personaTotalLines = payload.profile.personaTotalLines;
      }

      if (typeof payload.noticeRequired === 'boolean') {
        ownerStyleData.noticeRequired = payload.noticeRequired;
      } else if (payload.config) {
        ownerStyleData.noticeRequired = Boolean(ownerStyleData.config.enabled && !ownerStyleData.config.noticeDismissed);
      }
      if (typeof payload.tokenMode === 'string') ownerStyleData.tokenMode = payload.tokenMode;
      if (typeof payload.estimatedTokensPerRun === 'number') ownerStyleData.estimatedTokensPerRun = payload.estimatedTokensPerRun;
      if (ownerMemOpen) renderOwnerMemCard();
      if (opts.syncNotice !== false && ownerStyleData.noticeRequired && !opts.suppressNotice) showOwnerNotice();
      else if (!ownerStyleData.noticeRequired && opts.syncNotice !== false) hideOwnerNotice();
    }

    let ownerMemDomLocale = '';
    let ownerMemRefs = null;
    let ownerMemDraftApiKey = '';

    function updateOwnerMemMsgOnly() {
      if (!ownerMemRefs || !ownerMemRefs.msgEl) return;
      const msgCls = ownerMemMsg.text ? `is-on ${ownerMemMsg.kind === 'err' ? 'is-err' : 'is-ok'}` : '';
      ownerMemRefs.msgEl.className = `gcp-om-msg ${msgCls}`;
      ownerMemRefs.msgEl.textContent = ownerMemMsg.text;
    }

    function showOwnerMemMsg(text, kind = 'ok', autoHideMs = 4000) {
      ownerMemMsg = { text: String(text || ''), kind };
      if (ownerToastTimer) { clearTimeout(ownerToastTimer); ownerToastTimer = null; }
      if (ownerMemOpen) {
        if (ownerMemRefs) updateOwnerMemMsgOnly();
        else renderOwnerMemCard();
      }
      if (autoHideMs > 0 && ownerMemMsg.text) {
        ownerToastTimer = setTimeout(() => {
          ownerMemMsg = { text: '', kind: '' };
          if (ownerMemOpen) {
            if (ownerMemRefs) updateOwnerMemMsgOnly();
            else renderOwnerMemCard();
          }
        }, autoHideMs);
      }
    }

    function requestEnableOwnerStyle(opts = {}) {
      if (isOwnerStyleEnabled()) {
        void updateOwnerStyleConfig({ enabled: false });
        return;
      }
      showOwnerNotice({ pendingEnable: true, ...opts });
    }

    function showOwnerNotice(opts = {}) {
      const en = ctx.getLocale() === 'en';
      const pendingEnable = Boolean(opts && opts.pendingEnable);
      ctx.ownerNoticeEl.classList.toggle('is-below-privacy', ctx.privacyModalEl.classList.contains('is-open'));
      const title = en
        ? (pendingEnable ? 'Custom Catgirl Persona · Declaration' : 'Custom Persona Active · Notice')
        : (pendingEnable ? '开启专属猫娘定制与记忆 · 声明' : '专属猫娘定制已开启 · 说明');
      const badge = en
        ? (pendingEnable ? 'Opt-in · Token Notice' : 'Opt-in Active')
        : (pendingEnable ? '默认关闭 · 需确认' : '已开启定制');
      const body = en
        ? 'Enabling Custom Memory allows Gemini Cat to read redacted user messages locally (stripping code blocks, keys, and URLs — never assistant replies) and record speaking habits into local catgirl-persona.md. Default mode is 0-token local tracking. Enabling AI distill alone only runs on manual click + confirmation; ONLY if you also enable Auto-distill (autoDistillEnabled) with a local API key will it auto-trigger every 15 new user messages (with cooldown & daily cap), sending up to 40 redacted snippets (~1,000–2,500 tokens/run). Turn OFF anytime to stop scanning immediately and revert to stock catgirl lines.'
        : '开启后，猫娘会在本机读取你发出的脱敏用户消息（自动剔除代码块、命令行与密钥，绝不记录助手回复），总结说话习惯并写入本地专属人设文件（catgirl-persona.md）。默认仅 0 Token 本地记录；仅开启 AI 提炼时只会在手动点击并确认后调用；只有你额外开启「自动提炼」（autoDistillEnabled）并配置本地 API Key，才会在每累积满 15 条新用户消息（带冷却与每日上限）时携带最近最多 40 条脱敏短句自动调用（约 1,000–2,500 tokens/次）。随时关闭后将立即停止扫描并退回原生猫娘台词。';
      const cancelLabel = en ? (pendingEnable ? 'Keep OFF' : 'Disable') : (pendingEnable ? '暂不开启' : '关闭定制');
      const okLabel = en ? (pendingEnable ? 'Accept & Enable' : 'Got it') : (pendingEnable ? '我已了解并开启' : '我知道了');
      ctx.ownerNoticeEl.textContent = '';
      const headEl = document.createElement('div');
      headEl.className = 'gcp-owner-notice-head';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'gcp-owner-notice-title';
      titleSpan.textContent = title;
      const badgeSpan = document.createElement('span');
      badgeSpan.className = 'gcp-owner-badge';
      badgeSpan.textContent = badge;
      headEl.append(titleSpan, badgeSpan);
      const bodyEl = document.createElement('div');
      bodyEl.className = 'gcp-privacy-body';
      bodyEl.textContent = body;
      const actionsEl = document.createElement('div');
      actionsEl.className = 'gcp-privacy-actions';
      const disableBtn = document.createElement('button');
      disableBtn.type = 'button';
      disableBtn.className = 'gcp-btn danger';
      disableBtn.id = 'gcp-owner-notice-disable';
      disableBtn.textContent = cancelLabel;
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'gcp-btn is-on';
      okBtn.id = 'gcp-owner-notice-ok';
      okBtn.textContent = okLabel;
      actionsEl.append(disableBtn, okBtn);
      ctx.ownerNoticeEl.append(headEl, bodyEl, actionsEl);
      ctx.ownerNoticeEl.classList.add('is-open');
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.ownerNoticeEl, true);
      disableBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideOwnerNotice();
        void updateOwnerStyleConfig({ enabled: false, noticeDismissed: true });
      });
      okBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideOwnerNotice();
        const patch = pendingEnable ? { enabled: true, noticeDismissed: true } : { noticeDismissed: true };
        void updateOwnerStyleConfig(patch);
        if (pendingEnable) {
          if (opts.openCardAfter) toggleOwnerMemCard(true);
          showOwnerMemMsg(en ? 'Custom persona enabled and synced with catgirl-persona.md nya~' : '已开启专属定制，已同步加载本地 .md 人设喵~', 'ok', 4200);
        }
      });
    }

    function hideOwnerNotice() {
      ctx.ownerNoticeEl.classList.remove('is-open');
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.ownerNoticeEl, false);
    }

    function mapOwnerStyleError(errCode, en) {
      const map = {
        owner_style_disabled: en ? 'Enable Custom Persona & Memory before running AI distill.' : '请先开启「专属定制记忆」开关后再执行 AI 提炼。',
        missing_api_key: en ? 'Configure a local Gemini API Key before running manual AI distill.' : '请先配置本地 Gemini API Key 后再执行 AI 提炼。',
        daily_cap_exceeded: en ? 'Daily AI distill cap reached. Try again tomorrow or raise the cap.' : '已达到今日 AI 提炼次数上限，请明天再试或调高上限。',
        ai_distill_disabled: en ? 'AI persona distill is currently disabled.' : 'AI 风格提炼开关当前已关闭。',
        confirmation_required: en ? 'Explicit token cost confirmation is required.' : '需要明确确认 Token 消耗后才能执行。',
        invalid_endpoint: en ? 'Endpoint must be HTTPS or localhost.' : '自定义 Endpoint 必须是 HTTPS 或本机地址。',
      };
      return map[errCode] || (en ? 'AI distill request failed. Check network or API key.' : 'AI 提炼请求失败，请检查网络或 API Key。');
    }

    function formatOwnerUpdatedAt(ts) {
      if (!ts) return '-';
      const d = new Date(ts);
      if (Number.isNaN(d.getTime())) return String(ts).slice(0, 16);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function closeAiDistillConfirmModal() {
      ctx.aiBackdropEl.classList.remove('is-open');
      ctx.aiConfirmEl.classList.remove('is-open');
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.aiConfirmEl, false);
    }
    ctx.aiBackdropEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeAiDistillConfirmModal();
    });

    function openAiDistillConfirmModal() {
      const en = ctx.getLocale() === 'en';
      if (!isOwnerStyleEnabled()) {
        showOwnerMemMsg(mapOwnerStyleError('owner_style_disabled', en), 'err', 4500);
        return;
      }
      const cfg = ownerStyleData.config || {};
      if (!cfg.aiDistillEnabled) {
        showOwnerMemMsg(mapOwnerStyleError('ai_distill_disabled', en), 'err', 4500);
        return;
      }
      const model = cfg.aiModel || 'gemini-2.5-flash';
      const count = Number(cfg.aiDailyCount || 0);
      const cap = Number(cfg.aiDailyCap ?? 5);
      ctx.aiConfirmEl.textContent = '';
      const titleEl = document.createElement('div');
      titleEl.className = 'gcp-privacy-title';
      titleEl.style.color = '#5b21b6';
      titleEl.textContent = en ? 'Confirm Token Cost for AI Persona Distill?' : '确认消耗 Token 提炼专属人设与台词？';
      const bodyEl = document.createElement('div');
      bodyEl.className = 'gcp-privacy-body';
      [
        en ? `Model: ${model}` : `模型：${model}`,
        en ? 'Estimated cost: ~1,000–2,500 tokens / run' : '预估消耗：约 1,000–2,500 tokens / 次',
        en ? `Daily usage: ${count} / ${cap}` : `今日额度：${count} / ${cap}`,
        en ? 'Updates AI habits and custom lines inside catgirl-persona.md without overwriting your manual rules.' : '仅发送脱敏后的用户表达特征，生成/更新 catgirl-persona.md 中的专属人设与台词（保留你手动写的规则）。',
      ].forEach((ln, idx) => {
        if (idx > 0) bodyEl.appendChild(document.createElement('br'));
        bodyEl.appendChild(document.createTextNode(ln));
      });
      const actsEl = document.createElement('div');
      actsEl.className = 'gcp-privacy-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'gcp-btn';
      cancelBtn.id = 'gcp-aic-cancel';
      cancelBtn.textContent = en ? 'Cancel' : '取消';
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'gcp-btn is-on';
      okBtn.id = 'gcp-aic-ok';
      okBtn.style.background = '#7c3aed';
      okBtn.style.borderColor = '#7c3aed';
      okBtn.textContent = en ? 'Confirm & Run' : '确认提炼';
      actsEl.append(cancelBtn, okBtn);
      ctx.aiConfirmEl.append(titleEl, bodyEl, actsEl);
      ctx.aiBackdropEl.classList.add('is-open');
      ctx.aiConfirmEl.classList.add('is-open');
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.aiConfirmEl, true);
      cancelBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeAiDistillConfirmModal();
      });
      okBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeAiDistillConfirmModal();
        void executeOwnerAiDistill();
      });
    }

    function ensureOwnerMemCardDom(loc) {
      if (ownerMemRefs && ownerMemDomLocale === loc) return ownerMemRefs;
      const prevKeyVal = ownerMemRefs?.apiKeyInp ? String(ownerMemRefs.apiKeyInp.value || '') : ownerMemDraftApiKey;
      ownerMemDraftApiKey = prevKeyVal;
      const en = loc === 'en';
      const mdName = 'catgirl-persona.md';
      ctx.ownerMemCardEl.innerHTML =
        `<div class="gcp-scard">` +
          `<div class="gcp-shead">` +
            `<span class="gcp-stitle">${ctx.escHtml(en ? 'Memory & Persona' : '记忆与专属人设')}</span>` +
            `<div class="gcp-sctrls"><span class="gcp-owner-badge" id="gcp-om-badge"></span><button type="button" class="gcp-btn" id="gcp-om-close" aria-label="Close">×</button></div>` +
          `</div>` +
          `<div class="gcp-om-row">` +
            `<span class="gcp-om-lbl">${ctx.escHtml(en ? 'Custom Memory & Persona (.md)' : '专属记忆与人设定制（默认关闭）')}</span>` +
            `<button type="button" class="gcp-om-switch" id="gcp-om-toggle" role="switch" aria-checked="false"></button>` +
          `</div>` +
          `<div class="gcp-grid" style="margin-top:6px">` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? 'Traces' : '已学痕迹')}</span><span class="gcp-mval" id="gcp-om-traces">0</span></div>` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? '.md Lines' : '.md 台词行数')}</span><span class="gcp-mval" id="gcp-om-lines">0</span></div>` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? 'Updated' : '最近更新')}</span><span class="gcp-mval" id="gcp-om-updated" style="font-size:11.5px">-</span></div>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-om-btn-row" style="margin-top:0">` +
              `<span class="gcp-om-lbl">${ctx.escHtml(en ? `Persona File: ${mdName}` : `专属人设文件：${mdName}`)}</span>` +
              `<button type="button" class="gcp-btn is-on" id="gcp-om-open-md">${ctx.escHtml(en ? 'Open .md' : '打开专属人设 (.md)')}</button>` +
            `</div>` +
            `<div class="gcp-om-sub" id="gcp-om-rules" style="margin-top:4px;display:none"></div>` +
            `<div class="gcp-om-tip">${ctx.escHtml(en ? 'Tip: Edit catgirl-persona.md directly or ask Antigravity in chat to update your custom catgirl rules & lines — changes hot-reload automatically when ON.' : '💡 提示：除自动/AI提炼外，你还可以直接在 Antigravity 对话中让助手修改 catgirl-persona.md，开启定制后保存即热加载生效。关闭开关后会立刻退回原生猫娘台词。')}</div>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-mlbl">${ctx.escHtml(en ? 'Phrases & Fillers' : '高频用词与语气词')}</div>` +
            `<div id="gcp-om-phrases-wrap"></div>` +
            `<div class="gcp-mlbl" style="margin-top:7px">${ctx.escHtml(en ? 'Punctuation' : '标点习惯')}</div>` +
            `<div class="gcp-om-chips" id="gcp-om-punct-chips"></div>` +
          `</div>` +
          `<div class="gcp-om-row" style="margin-top:8px">` +
            `<span class="gcp-om-sub">${ctx.escHtml(en ? 'Manual .md rules kept on Clear' : '清空痕迹时保留你手写的人设与禁区')}</span>` +
            `<button type="button" class="gcp-btn danger" id="gcp-om-clear">${ctx.escHtml(en ? 'Clear Traces & AI Lines' : '清空痕迹与 AI 台词')}</button>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-om-row" style="margin-top:0">` +
              `<span class="gcp-om-lbl">${ctx.escHtml(en ? 'AI Persona Distill (OFF by default · Optional Auto)' : 'AI 风格与人设提炼（默认关闭 · 可选自动提炼）')}</span>` +
              `<button type="button" class="gcp-om-switch is-ai" id="gcp-om-ai-toggle" role="switch" aria-checked="false"></button>` +
            `</div>` +
            `<div class="gcp-om-row" style="margin-top:4px">` +
              `<span class="gcp-om-sub">${ctx.escHtml(en ? 'Auto-distill every 15 msgs (up to 40 redacted snippets, cooldown & daily cap)' : '允许满 15 条新消息自动提炼（最多 40 条脱敏片段，含冷却与上限）')}</span>` +
              `<button type="button" class="gcp-om-switch is-ai" id="gcp-om-ai-auto-toggle" role="switch" aria-checked="false"></button>` +
            `</div>` +
            `<div class="gcp-om-sub" id="gcp-om-model-sub"></div>` +
            `<div class="gcp-om-row">` +
              `<span class="gcp-om-sub" id="gcp-om-cap-lbl"></span>` +
              `<input type="number" min="0" max="50" class="gcp-om-num" id="gcp-om-cap" value="5" />` +
            `</div>` +
            `<div class="gcp-om-row" style="gap:5px">` +
              `<input type="password" class="gcp-om-input" id="gcp-om-apikey" autocomplete="off" />` +
              `<button type="button" class="gcp-btn" id="gcp-om-savekey">${ctx.escHtml(en ? 'Save' : '保存')}</button>` +
            `</div>` +
            `<div class="gcp-om-row" style="justify-content:space-between;margin-top:6px">` +
              `<span class="gcp-om-sub" id="gcp-om-key-status"></span>` +
              `<button type="button" class="gcp-btn" id="gcp-om-distill"></button>` +
            `</div>` +
            `<div class="gcp-om-ai-sum" id="gcp-om-ai-sum" style="display:none"></div>` +
          `</div>` +
          `<div class="gcp-om-msg" id="gcp-om-msg"></div>` +
        `</div>`;
      const q = (sel) => ctx.ownerMemCardEl.querySelector(sel);
      const refs = {
        badgeEl: q('#gcp-om-badge'),
        toggleBtn: q('#gcp-om-toggle'),
        tracesEl: q('#gcp-om-traces'),
        linesEl: q('#gcp-om-lines'),
        updatedEl: q('#gcp-om-updated'),
        rulesEl: q('#gcp-om-rules'),
        phrasesWrap: q('#gcp-om-phrases-wrap'),
        punctChips: q('#gcp-om-punct-chips'),
        aiToggleBtn: q('#gcp-om-ai-toggle'),
        aiAutoToggleBtn: q('#gcp-om-ai-auto-toggle'),
        modelSubEl: q('#gcp-om-model-sub'),
        capLblEl: q('#gcp-om-cap-lbl'),
        capInp: q('#gcp-om-cap'),
        apiKeyInp: q('#gcp-om-apikey'),
        keyStatusEl: q('#gcp-om-key-status'),
        distillBtn: q('#gcp-om-distill'),
        aiSumEl: q('#gcp-om-ai-sum'),
        msgEl: q('#gcp-om-msg'),
      };
      if (refs.apiKeyInp && ownerMemDraftApiKey) refs.apiKeyInp.value = ownerMemDraftApiKey;
      q('#gcp-om-close')?.addEventListener('click', (ev) => { ev.stopPropagation(); ownerMemOpen = false; renderOwnerMemCard(); });
      refs.toggleBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (isOwnerStyleEnabled()) void updateOwnerStyleConfig({ enabled: false });
        else requestEnableOwnerStyle({ openCardAfter: true });
      });
      q('#gcp-om-open-md')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void openOwnerStyleMd();
      });
      refs.aiToggleBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void updateOwnerStyleConfig({ aiDistillEnabled: !ownerStyleData.config.aiDistillEnabled });
      });
      refs.aiAutoToggleBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!ownerStyleData.config.aiDistillEnabled) return;
        void updateOwnerStyleConfig({ autoDistillEnabled: !ownerStyleData.config.autoDistillEnabled });
      });
      refs.capInp?.addEventListener('change', (ev) => {
        ev.stopPropagation();
        const cap = ctx.clamp(Math.round(Number(ev.target.value) || 0), 0, 50);
        void updateOwnerStyleConfig({ aiDailyCap: cap });
      });
      refs.apiKeyInp?.addEventListener('input', () => {
        ownerMemDraftApiKey = String(refs.apiKeyInp.value || '');
      });
      q('#gcp-om-savekey')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const inp = refs.apiKeyInp;
        const val = String(inp?.value || '').trim();
        if (!val) return;
        ownerMemDraftApiKey = '';
        if (inp) inp.value = '';
        void updateOwnerStyleConfig({ aiApiKey: val });
        const curEn = ctx.getLocale() === 'en';
        showOwnerMemMsg(curEn ? 'API key saved locally (never echoed).' : '本地 API Key 已保存（不回显）。', 'ok', 3200);
      });
      q('#gcp-om-clear')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void clearOwnerStyleTraces();
      });
      refs.distillBtn?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openAiDistillConfirmModal();
      });
      ownerMemRefs = refs;
      ownerMemDomLocale = loc;
      return refs;
    }

    function renderOwnerMemCard() {
      const loc = ctx.getLocale() === 'en' ? 'en' : 'zh';
      const en = loc === 'en';
      const r = ctx.hostEl.getBoundingClientRect();
      ctx.ownerMemCardEl.classList.toggle('is-above', r.left < 340);
      ctx.ownerMemCardEl.classList.toggle('is-open', ownerMemOpen);
      if (!ownerMemOpen) return;
      const refs = ensureOwnerMemCardDom(loc);
      const cfg = ownerStyleData.config || {};
      const pr = ownerStyleData.profile || {};
      const on = Boolean(cfg.enabled);
      const aiOn = Boolean(cfg.aiDistillEnabled);
      const autoAiOn = aiOn && Boolean(cfg.autoDistillEnabled);
      const lineCount = getOwnerPersonaLineCount();
      const badgeCls = !on ? 'is-off' : aiOn ? 'is-ai' : '';
      const badgeTxt = !on
        ? (en ? 'OFF · Stock' : '已关闭 · 原生台词')
        : autoAiOn
          ? (en ? 'ON · Auto AI' : '已开启 · 自动AI提炼')
          : aiOn
            ? (en ? 'ON · Manual AI' : '已开启 · 手动AI提炼')
            : (en ? 'ON · Local 0T' : '已开启 · 本地学习');
      refs.badgeEl.className = `gcp-owner-badge ${badgeCls}`;
      refs.badgeEl.textContent = badgeTxt;
      refs.toggleBtn.className = `gcp-om-switch${on ? ' is-on' : ''}`;
      refs.toggleBtn.setAttribute('aria-checked', String(on));
      refs.tracesEl.textContent = String(Number(pr.totalTraces || 0));
      refs.linesEl.textContent = String(lineCount);
      refs.updatedEl.textContent = formatOwnerUpdatedAt(pr.lastUpdatedAt);
      const rulesSum = String(pr.personaRulesSummary || '').trim();
      refs.rulesEl.textContent = rulesSum;
      refs.rulesEl.style.display = rulesSum ? '' : 'none';

      const phrases = [
        ...(Array.isArray(pr.fillers) ? pr.fillers.map((x) => `${x.token} ×${x.count}`) : []),
        ...(Array.isArray(pr.topPhrases) ? pr.topPhrases.map((x) => `${x.phrase} ×${x.count}`) : []),
      ].slice(0, 8);
      refs.phrasesWrap.textContent = '';
      if (phrases.length) {
        const chipsBox = document.createElement('div');
        chipsBox.className = 'gcp-om-chips';
        for (const pText of phrases) {
          const sp = document.createElement('span');
          sp.className = 'gcp-om-chip';
          sp.textContent = pText;
          chipsBox.appendChild(sp);
        }
        refs.phrasesWrap.appendChild(chipsBox);
      } else {
        const sub = document.createElement('div');
        sub.className = 'gcp-om-sub';
        sub.textContent = en ? 'No traces yet — enable custom memory to learn your style nya~' : '暂无本地痕迹，开启定制并聊天后会逐步提炼到 .md 喵~';
        refs.phrasesWrap.appendChild(sub);
      }

      const punct = pr.punctuationProfile || {};
      const punctItems = [
        `~ ${Math.round((Number(punct.tildeRate) || 0) * 100)}%`,
        `! ${Math.round((Number(punct.exclaimRate) || 0) * 100)}%`,
        `? ${Math.round((Number(punct.questionRate) || 0) * 100)}%`,
        `… ${Math.round((Number(punct.ellipsisRate) || 0) * 100)}%`,
      ];
      refs.punctChips.textContent = '';
      for (const item of punctItems) {
        const sp = document.createElement('span');
        sp.className = 'gcp-om-chip';
        sp.textContent = item;
        refs.punctChips.appendChild(sp);
      }

      refs.aiToggleBtn.className = `gcp-om-switch is-ai${aiOn ? ' is-on' : ''}`;
      refs.aiToggleBtn.setAttribute('aria-checked', String(aiOn));
      refs.aiAutoToggleBtn.className = `gcp-om-switch is-ai${autoAiOn ? ' is-on' : ''}`;
      refs.aiAutoToggleBtn.setAttribute('aria-checked', String(autoAiOn));
      refs.aiAutoToggleBtn.disabled = !aiOn;
      refs.modelSubEl.textContent = en
        ? `Model: ${cfg.aiModel || 'gemini-2.5-flash'} · Est. ~1,000–2,500 tokens / run`
        : `提炼模型：${cfg.aiModel || 'gemini-2.5-flash'} · 预估约 1,000–2,500 tokens / 次`;
      refs.capLblEl.textContent = en
        ? `Daily cap: ${cfg.aiDailyCount || 0} / ${cfg.aiDailyCap ?? 5}`
        : `今日次数：${cfg.aiDailyCount || 0} / ${cfg.aiDailyCap ?? 5}`;
      const sr = ctx.ownerMemCardEl.getRootNode ? ctx.ownerMemCardEl.getRootNode() : null;
      const capFocused = Boolean((sr && sr.activeElement === refs.capInp) || document.activeElement === refs.capInp);
      if (!capFocused) refs.capInp.value = String(Number(cfg.aiDailyCap ?? 5));
      refs.apiKeyInp.placeholder = cfg.hasApiKey
        ? (en ? 'Local key saved (enter to replace)' : '已保存本地 Key（输入可替换）')
        : (en ? 'Enter local Gemini API Key' : '输入本地 Gemini API Key（仅存本机）');
      refs.keyStatusEl.textContent = cfg.hasApiKey
        ? (en ? 'Key saved locally' : '已保存本地 Key')
        : (en ? 'No API key configured' : '未配置 API Key');
      refs.distillBtn.className = `gcp-btn${aiOn ? ' is-on' : ''}`;
      refs.distillBtn.disabled = ownerDistillBusy;
      refs.distillBtn.textContent = ownerDistillBusy
        ? (en ? 'Running…' : '提炼中…')
        : (en ? 'Run AI Distill' : '立即提炼专属人设（需确认）');

      const aiSum = pr.aiProfileSummary;
      refs.aiSumEl.textContent = '';
      if (aiSum) {
        const strong = document.createElement('strong');
        strong.textContent = String(aiSum.tone || '');
        refs.aiSumEl.appendChild(strong);
        if (aiSum.sentenceStyle) {
          refs.aiSumEl.appendChild(document.createTextNode(` · ${String(aiSum.sentenceStyle)}`));
        }
        if (Array.isArray(aiSum.catchphrases) && aiSum.catchphrases.length) {
          refs.aiSumEl.appendChild(document.createElement('br'));
          refs.aiSumEl.appendChild(document.createTextNode(aiSum.catchphrases.join(' / ')));
        }
        refs.aiSumEl.style.display = '';
      } else {
        refs.aiSumEl.style.display = 'none';
      }
      updateOwnerMemMsgOnly();
    }

    function toggleOwnerMemCard(forceState) {
      ownerMemOpen = typeof forceState === 'boolean' ? forceState : !ownerMemOpen;
      if (ownerMemOpen && ctx.statsOpen) ctx.toggleStatsPopover(false);
      renderOwnerMemCard();
      if (typeof ctx.syncDialogFocus === 'function') ctx.syncDialogFocus(ctx.ownerMemCardEl, ownerMemOpen);
      if (ownerMemOpen) void fetchOwnerStyle();
    }

    function callSidecar(path, opts = {}) {
      if (typeof ctx.apiFetch === 'function') return ctx.apiFetch(path, opts);
      if (!ctx.API_BASE || typeof fetch !== 'function') return Promise.resolve(null);
      const method = opts.method || 'GET';
      const fOpts = { method, headers: ctx.apiHeaders(opts.body != null) };
      if (opts.body != null) fOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      return fetch(`${ctx.API_BASE}${path}`, fOpts);
    }

    function hasSidecar() {
      if (typeof ctx.hasApiBridge === 'function') return ctx.hasApiBridge();
      return Boolean(ctx.API_BASE && typeof fetch === 'function');
    }

    async function fetchOwnerStyle() {
      if (!hasSidecar()) return;
      try {
        const res = await callSidecar('/api/owner-style', { method: 'GET' });
        if (!res || !res.ok) return;
        const data = await res.json();
        if (data && data.ok !== false) applyOwnerStylePayload(data);
      } catch (err) { ctx.logSwallowed('fetchOwnerStyle', err); }
    }

    async function openOwnerStyleMd() {
      const en = ctx.getLocale() === 'en';
      if (!hasSidecar()) {
        toggleOwnerMemCard(true);
        showOwnerMemMsg(en ? 'Sidecar API unavailable in preview mode.' : '预览模式下暂无法直接打开本地 .md 文件。', 'err', 3500);
        return;
      }
      try {
        const res = await callSidecar('/api/owner-style/open-md', { method: 'POST', body: {} });
        const data = res ? await res.json().catch(() => null) : null;
        if (res && res.ok && data) {
          if (data.path) ownerStyleData.personaPath = data.path;
          if (ownerMemOpen) showOwnerMemMsg(en ? `Opened ${data.path || 'catgirl-persona.md'}` : '已打开本地专属人设文件（catgirl-persona.md）喵~', 'ok', 4200);
          else ctx.setWhisper(en ? 'Opened catgirl-persona.md ✨' : '已打开本地专属人设文件（catgirl-persona.md）喵~ ✨', 3.0, 'happy');
        } else {
          showOwnerMemMsg(en ? 'Failed to open .md persona file.' : '打开专属人设文件失败，请检查 Sidecar 状态。', 'err', 4000);
        }
      } catch (err) {
        ctx.logSwallowed('openOwnerStyleMd', err);
      }
    }

    async function updateOwnerStyleConfig(patch) {
      const en = ctx.getLocale() === 'en';
      ownerStyleData.config = { ...ownerStyleData.config, ...patch };
      if (typeof patch.enabled === 'boolean') ownerStyleData.profile.enabled = patch.enabled;
      ownerStyleData.noticeRequired = Boolean(ownerStyleData.config.enabled && !ownerStyleData.config.noticeDismissed);
      if (ownerMemOpen) renderOwnerMemCard();
      if (!hasSidecar()) return;
      try {
        const res = await callSidecar('/api/owner-style/config', { method: 'POST', body: patch });
        const data = res ? await res.json().catch(() => null) : null;
        if (res && res.ok && data) applyOwnerStylePayload(data);
        else if (data?.error) showOwnerMemMsg(mapOwnerStyleError(data.error, en), 'err', 4000);
      } catch (err) { ctx.logSwallowed('updateOwnerStyleConfig', err); }
    }

    async function clearOwnerStyleTraces() {
      const en = ctx.getLocale() === 'en';
      if (!hasSidecar()) {
        ownerStyleData.profile.totalTraces = 0;
        ownerStyleData.profile.topPhrases = [];
        ownerStyleData.profile.fillers = [];
        ownerStyleData.profile.recentTopics = [];
        ownerStyleData.profile.aiProfileSummary = null;
        ownerStyleData.profile.customLines = {};
        ownerStyleData.personaTotalLines = 0;
        showOwnerMemMsg(en ? 'Traces and AI lines cleared (manual rules kept) ✨' : '已清空痕迹与 AI 生成台词（保留你手写的规则）喵 ✨', 'ok', 3500);
        return;
      }
      try {
        const res = await callSidecar('/api/owner-style/clear', { method: 'POST', body: { resetEnabled: false, resetNotice: false } });
        const data = res ? await res.json().catch(() => null) : null;
        if (res && res.ok && data) {
          applyOwnerStylePayload(data, { suppressNotice: true });
          showOwnerMemMsg(en ? 'Traces and AI lines cleared (manual rules kept) ✨' : '已清空痕迹与 AI 生成台词（保留你手写的规则）喵 ✨', 'ok', 3500);
        }
      } catch (err) { ctx.logSwallowed('clearOwnerStyleTraces', err); }
    }

    async function executeOwnerAiDistill() {
      const en = ctx.getLocale() === 'en';
      if (!hasSidecar()) {
        showOwnerMemMsg(mapOwnerStyleError('missing_api_key', en), 'err', 4500);
        return;
      }
      ownerDistillBusy = true;
      renderOwnerMemCard();
      try {
        const res = await callSidecar('/api/owner-style/distill', { method: 'POST', body: { confirmTokenCost: true } });
        const data = res ? await res.json().catch(() => null) : null;
        if (res && res.ok && data) {
          applyOwnerStylePayload(data, { suppressNotice: true });
          showOwnerMemMsg(en ? 'AI persona distill synced to catgirl-persona.md nya ✨' : 'AI 风格提炼已完成并写入 catgirl-persona.md 喵 ✨', 'ok', 4200);
        } else {
          showOwnerMemMsg(mapOwnerStyleError(data?.error, en), 'err', 5000);
        }
      } catch (err) {
        ctx.logSwallowed('executeOwnerAiDistill', err);
        showOwnerMemMsg(mapOwnerStyleError('ai_request_failed', en), 'err', 5000);
      } finally {
        ownerDistillBusy = false;
        if (ownerMemOpen) renderOwnerMemCard();
      }
    }

    function applyOwnerStyleMirror(rawText, _kind) {
      let out = String(rawText || '');
      if (!out || !isOwnerStyleEnabled()) return out;
      const pr = ownerStyleData.profile || {};
      if (Number(pr.totalTraces || 0) <= 0) return out;
      const punct = pr.punctuationProfile || {};
      if ((Number(punct.tildeRate) || 0) >= 0.25 && /[。]$/.test(out)) {
        out = out.slice(0, -1) + '~';
      } else if ((Number(punct.exclaimRate) || 0) >= 0.35 && /[。]$/.test(out)) {
        out = out.slice(0, -1) + '!';
      }
      return out;
    }
    return {
      applyOwnerStyleMirror,
      applyOwnerStylePayload,
      clearOwnerStyleTraces,
      closeAiDistillConfirmModal,
      fetchOwnerStyle,
      getOwnerStyleStatusText,
      hideOwnerNotice,
      isOwnerStyleEnabled,
      isSmallScaleSimplified,
      openAiDistillConfirmModal,
      openOwnerStyleMd,
      get ownerMemOpen() { return ownerMemOpen; },
      get ownerStyleData() { return ownerStyleData; },
      get ownerToastTimer() { return ownerToastTimer; },
      set ownerToastTimer(v) { ownerToastTimer = v; },
      renderAgentBadge,
      renderOwnerMemCard,
      renderQuotaRing,
      hideUsagePopover,
      requestEnableOwnerStyle,
      showOwnerNotice,
      showOnboardingGuide,
      showPrivacyNotice,
      toggleOwnerMemCard,
      unwrapQuotaPools,
      updateOwnerStyleConfig,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
