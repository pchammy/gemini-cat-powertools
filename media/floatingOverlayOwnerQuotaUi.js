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
        running_tool: en ? 'Tool' : '调用工具',
        waiting_approval: en ? 'Approve' : '待你审批',
        error: en ? 'Error' : '任务报错',
        done: en ? 'Done' : '已完成',
      };
      ctx.agentBadgeEl.dataset.state = st;
      ctx.agentBadgeEl.innerHTML = `<span class="gcp-agent-dot"></span><span>${ctx.escHtml(labels[st] || st)}</span>`;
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
    function quotaColor(f) {
      const warn = Number(ctx.SHARED_RULES.quotaWarnFraction ?? 0.2);
      const crit = Number(ctx.SHARED_RULES.quotaCriticalFraction ?? 0.05);
      if (f <= crit) return '#e11d48';
      if (f <= warn) return '#d97706';
      return '#0ea5e9';
    }
    function renderQuotaRing() {
      const gem = ctx.latestQuotaSnapshot?.gemini || {};
      const q5 = gem['5h']?.fraction;
      const qw = gem.weekly?.fraction;
      const hasQuota = typeof q5 === 'number' || typeof qw === 'number';
      const usdVal = Number(ctx.lastTaskEvent?.totalCostUsd || 0);
      const isFallbackPrice = ctx.lastTaskEvent?.pricingSource === 'fallback_default';
      if (!hasQuota && !(usdVal > 0)) {
        ctx.quotaWrapEl.classList.remove('is-on');
        return;
      }
      const cOut = 2 * Math.PI * 8.5, cIn = 2 * Math.PI * 5.2;
      const wFrac = typeof qw === 'number' ? ctx.clamp(qw, 0, 1) : 0;
      const hFrac = typeof q5 === 'number' ? ctx.clamp(q5, 0, 1) : 0;
      const pct = hasQuota ? `${Math.round((typeof q5 === 'number' ? hFrac : wFrac) * 100)}%` : 'N/A';
      const usdPart = usdVal > 0 ? `~$${usdVal.toFixed(usdVal < 0.1 ? 3 : 2)}·` : '';
      const svg = `<svg width="20" height="20" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="8.5" fill="none" stroke="rgba(148,163,184,.35)" stroke-width="2.2"/>${hasQuota ? `<circle cx="11" cy="11" r="8.5" fill="none" stroke="${quotaColor(wFrac)}" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="${(wFrac * cOut).toFixed(1)} ${cOut.toFixed(1)}" transform="rotate(-90 11 11)"/>` : ''}<circle cx="11" cy="11" r="5.2" fill="none" stroke="rgba(148,163,184,.3)" stroke-width="2"/>${hasQuota ? `<circle cx="11" cy="11" r="5.2" fill="none" stroke="${quotaColor(hFrac)}" stroke-width="2" stroke-linecap="round" stroke-dasharray="${(hFrac * cIn).toFixed(1)} ${cIn.toFixed(1)}" transform="rotate(-90 11 11)"/>` : ''}</svg>`;
      const priceTip = usdVal > 0
        ? (isFallbackPrice ? ' · USD est. (default Gemini 2.5 Pro preset, non-billing)' : ' · USD est. (preset rate, non-billing)')
        : '';
      ctx.quotaWrapEl.innerHTML = `${svg}<span>${ctx.escHtml(usdPart + pct)}</span>`;
      ctx.quotaWrapEl.title = hasQuota
        ? `5h: ${typeof q5 === 'number' ? Math.round(hFrac * 100) + '%' : '-'} · weekly: ${typeof qw === 'number' ? Math.round(wFrac * 100) + '%' : '-'}${priceTip}`
        : `Quota N/A (requires agy-powertools quota-samples.json)${priceTip}`;
      ctx.quotaWrapEl.classList.add('is-on');
    }
    function showPrivacyNotice() {
      const en = ctx.getLocale() === 'en';
      const pver = Number(ctx.SHARED_RULES.privacyNoticeVersion || 1);
      ctx.privacyModalEl.innerHTML = `<div class="gcp-privacy-title">${en ? 'About & Privacy · Gemini Cat' : '关于与隐私说明 · Gemini 娘'}</div><div class="gcp-privacy-body">${en ? '1. Keystrokes are counted locally for animation & typing stats only (never uploaded).<br>2. Personalized memory & custom .md persona are OFF by default; turning them ON requires an explicit declaration and may consume Antigravity / Gemini AI tokens when AI distill is enabled. You can turn it OFF anytime to revert to stock lines.<br>3. This in-page overlay uses Chromium CDP injection scoped to main hub pages (advanced feature; disable anytime if policy forbids CDP).<br>4. Agent status & quota rings read local plugin files only.' : '1. 按键监听仅在本地驱动动画与统计次数，不上传明文内容。<br>2. 专属记忆与 .md 人设默认关闭；开启前需先同意声明，开启后可在本地记录说话习惯并在开启 AI 提炼时消耗 Antigravity / Gemini Token，随时关闭即立刻退回原生台词。<br>3. 页面内浮层通过 Chromium CDP 注入，仅作用域为主站对话页（属高级机制；如受策略限制请关闭）。<br>4. Agent 状态徽章与配额环仅读取本机插件状态文件。'}</div><div class="gcp-privacy-actions"><button type="button" class="gcp-btn is-on" id="gcp-privacy-ok">${en ? 'Got it' : '我知道了'}</button></div>`;
      ctx.privacyModalEl.classList.add('is-open');
      ctx.ownerNoticeEl.classList.toggle('is-below-privacy', true);
      ctx.privacyModalEl.querySelector('#gcp-privacy-ok')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        ctx.privacyModalEl.classList.remove('is-open');
        ctx.ownerNoticeEl.classList.toggle('is-below-privacy', false);
        ctx.saveState({ privacyNoticeShown: true, privacyNoticeVersion: pver });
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

    function showOwnerMemMsg(text, kind = 'ok', autoHideMs = 4000) {
      ownerMemMsg = { text: String(text || ''), kind };
      if (ownerToastTimer) { clearTimeout(ownerToastTimer); ownerToastTimer = null; }
      if (ownerMemOpen) renderOwnerMemCard();
      if (autoHideMs > 0 && ownerMemMsg.text) {
        ownerToastTimer = setTimeout(() => {
          ownerMemMsg = { text: '', kind: '' };
          if (ownerMemOpen) renderOwnerMemCard();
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
        ? 'Enabling Custom Memory allows Gemini Cat to read redacted user messages locally (stripping code blocks, keys, and URLs — never assistant replies), record your speaking habits into local catgirl-persona.md, and optionally consume Antigravity / Gemini AI tokens when AI distill is active. Turn OFF anytime to stop scanning immediately and revert to stock catgirl lines.'
        : '开启后，猫娘会在本机读取你发出的用户消息（自动脱敏剔除代码块、命令行与密钥，绝不记录助手回复），总结你的说话习惯与偏好并写入本地专属人设文件（catgirl-persona.md）；如同时开启 AI 提炼并配置 API Key，提炼专属风格与台词时会消耗 Antigravity / Gemini Token。你也可以直接在 Antigravity 对话中让助手调整该 .md 文件。随时关闭后将立即停止扫描并退回原生猫娘台词。';
      const cancelLabel = en ? (pendingEnable ? 'Keep OFF' : 'Disable') : (pendingEnable ? '暂不开启' : '关闭定制');
      const okLabel = en ? (pendingEnable ? 'Accept & Enable' : 'Got it') : (pendingEnable ? '我已了解并开启' : '我知道了');
      ctx.ownerNoticeEl.innerHTML =
        `<div class="gcp-owner-notice-head">` +
          `<span class="gcp-owner-notice-title">${ctx.escHtml(title)}</span>` +
          `<span class="gcp-owner-badge">${ctx.escHtml(badge)}</span>` +
        `</div>` +
        `<div class="gcp-privacy-body">${ctx.escHtml(body)}</div>` +
        `<div class="gcp-privacy-actions">` +
          `<button type="button" class="gcp-btn danger" id="gcp-owner-notice-disable">${ctx.escHtml(cancelLabel)}</button>` +
          `<button type="button" class="gcp-btn is-on" id="gcp-owner-notice-ok">${ctx.escHtml(okLabel)}</button>` +
        `</div>`;
      ctx.ownerNoticeEl.classList.add('is-open');
      ctx.ownerNoticeEl.querySelector('#gcp-owner-notice-disable')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        hideOwnerNotice();
        void updateOwnerStyleConfig({ enabled: false, noticeDismissed: true });
      });
      ctx.ownerNoticeEl.querySelector('#gcp-owner-notice-ok')?.addEventListener('click', (ev) => {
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
      ctx.aiConfirmEl.innerHTML =
        `<div class="gcp-privacy-title" style="color:#5b21b6">${ctx.escHtml(en ? 'Confirm Token Cost for AI Persona Distill?' : '确认消耗 Token 提炼专属人设与台词？')}</div>` +
        `<div class="gcp-privacy-body">${ctx.escHtml(en ? `Model: ${model}` : `模型：${model}`)}<br>` +
        `${ctx.escHtml(en ? 'Estimated cost: ~1,000–2,500 tokens / run' : '预估消耗：约 1,000–2,500 tokens / 次')}<br>` +
        `${ctx.escHtml(en ? `Daily usage: ${count} / ${cap}` : `今日额度：${count} / ${cap}`)}<br>` +
        `${ctx.escHtml(en ? 'Updates AI habits and custom lines inside catgirl-persona.md without overwriting your manual rules.' : '仅发送脱敏后的用户表达特征，生成/更新 catgirl-persona.md 中的专属人设与台词（保留你手动写的规则）。')}</div>` +
        `<div class="gcp-privacy-actions">` +
          `<button type="button" class="gcp-btn" id="gcp-aic-cancel">${ctx.escHtml(en ? 'Cancel' : '取消')}</button>` +
          `<button type="button" class="gcp-btn is-on" id="gcp-aic-ok" style="background:#7c3aed;border-color:#7c3aed">${ctx.escHtml(en ? 'Confirm & Run' : '确认提炼')}</button>` +
        `</div>`;
      ctx.aiBackdropEl.classList.add('is-open');
      ctx.aiConfirmEl.classList.add('is-open');
      ctx.aiConfirmEl.querySelector('#gcp-aic-cancel')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeAiDistillConfirmModal();
      });
      ctx.aiConfirmEl.querySelector('#gcp-aic-ok')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeAiDistillConfirmModal();
        void executeOwnerAiDistill();
      });
    }

    function renderOwnerMemCard() {
      const en = ctx.getLocale() === 'en';
      const r = ctx.hostEl.getBoundingClientRect();
      ctx.ownerMemCardEl.classList.toggle('is-above', r.left < 340);
      ctx.ownerMemCardEl.classList.toggle('is-open', ownerMemOpen);
      if (!ownerMemOpen) return;
      const cfg = ownerStyleData.config || {};
      const pr = ownerStyleData.profile || {};
      const on = Boolean(cfg.enabled);
      const aiOn = Boolean(cfg.aiDistillEnabled);
      const autoAiOn = aiOn && Boolean(cfg.autoDistillEnabled);
      const lineCount = getOwnerPersonaLineCount();
      const badgeCls = !on ? 'is-off' : aiOn ? 'is-ai' : '';
      const badgeTxt = !on
        ? (en ? 'OFF · Stock' : '已关闭 · 原生台词')
        : aiOn
          ? (en ? 'ON · AI Distill' : '已开启 · AI 提炼')
          : (en ? 'ON · Local 0T' : '已开启 · 本地学习');
      const phrases = [
        ...(Array.isArray(pr.fillers) ? pr.fillers.map((x) => `${x.token} ×${x.count}`) : []),
        ...(Array.isArray(pr.topPhrases) ? pr.topPhrases.map((x) => `${x.phrase} ×${x.count}`) : []),
      ].slice(0, 8);
      const punct = pr.punctuationProfile || {};
      const punctItems = [
        `~ ${Math.round((Number(punct.tildeRate) || 0) * 100)}%`,
        `! ${Math.round((Number(punct.exclaimRate) || 0) * 100)}%`,
        `? ${Math.round((Number(punct.questionRate) || 0) * 100)}%`,
        `… ${Math.round((Number(punct.ellipsisRate) || 0) * 100)}%`,
      ];
      const aiSum = pr.aiProfileSummary;
      const mdName = 'catgirl-persona.md';
      const rulesSum = String(pr.personaRulesSummary || '').trim();
      const msgCls = ownerMemMsg.text ? `is-on ${ownerMemMsg.kind === 'err' ? 'is-err' : 'is-ok'}` : '';
      ctx.ownerMemCardEl.innerHTML =
        `<div class="gcp-scard">` +
          `<div class="gcp-shead">` +
            `<span class="gcp-stitle">${ctx.escHtml(en ? 'Memory & Persona' : '记忆与专属人设')}</span>` +
            `<div class="gcp-sctrls"><span class="gcp-owner-badge ${badgeCls}">${ctx.escHtml(badgeTxt)}</span><button type="button" class="gcp-btn" id="gcp-om-close" aria-label="Close">×</button></div>` +
          `</div>` +
          `<div class="gcp-om-row">` +
            `<span class="gcp-om-lbl">${ctx.escHtml(en ? 'Custom Memory & Persona (.md)' : '专属记忆与人设定制（默认关闭）')}</span>` +
            `<button type="button" class="gcp-om-switch${on ? ' is-on' : ''}" id="gcp-om-toggle" role="switch" aria-checked="${on}"></button>` +
          `</div>` +
          `<div class="gcp-grid" style="margin-top:6px">` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? 'Traces' : '已学痕迹')}</span><span class="gcp-mval">${Number(pr.totalTraces || 0)}</span></div>` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? '.md Lines' : '.md 台词行数')}</span><span class="gcp-mval">${lineCount}</span></div>` +
            `<div class="gcp-mc"><span class="gcp-mlbl">${ctx.escHtml(en ? 'Updated' : '最近更新')}</span><span class="gcp-mval" style="font-size:11.5px">${ctx.escHtml(formatOwnerUpdatedAt(pr.lastUpdatedAt))}</span></div>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-om-btn-row" style="margin-top:0">` +
              `<span class="gcp-om-lbl">${ctx.escHtml(en ? `Persona File: ${mdName}` : `专属人设文件：${mdName}`)}</span>` +
              `<button type="button" class="gcp-btn is-on" id="gcp-om-open-md">${ctx.escHtml(en ? 'Open .md' : '打开专属人设 (.md)')}</button>` +
            `</div>` +
            (rulesSum ? `<div class="gcp-om-sub" style="margin-top:4px">${ctx.escHtml(rulesSum)}</div>` : '') +
            `<div class="gcp-om-tip">${ctx.escHtml(en ? 'Tip: Edit catgirl-persona.md directly or ask Antigravity in chat to update your custom catgirl rules & lines — changes hot-reload automatically when ON.' : '💡 提示：除自动/AI提炼外，你还可以直接在 Antigravity 对话中让助手修改 catgirl-persona.md，开启定制后保存即热加载生效。关闭开关后会立刻退回原生猫娘台词。')}</div>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-mlbl">${ctx.escHtml(en ? 'Phrases & Fillers' : '高频用词与语气词')}</div>` +
            (phrases.length
              ? `<div class="gcp-om-chips">${phrases.map((x) => `<span class="gcp-om-chip">${ctx.escHtml(x)}</span>`).join('')}</div>`
              : `<div class="gcp-om-sub">${ctx.escHtml(en ? 'No traces yet — enable custom memory to learn your style nya~' : '暂无本地痕迹，开启定制并聊天后会逐步提炼到 .md 喵~')}</div>`) +
            `<div class="gcp-mlbl" style="margin-top:7px">${ctx.escHtml(en ? 'Punctuation' : '标点习惯')}</div>` +
            `<div class="gcp-om-chips">${punctItems.map((x) => `<span class="gcp-om-chip">${ctx.escHtml(x)}</span>`).join('')}</div>` +
          `</div>` +
          `<div class="gcp-om-row" style="margin-top:8px">` +
            `<span class="gcp-om-sub">${ctx.escHtml(en ? 'Manual .md rules kept on Clear' : '清空痕迹时保留你手写的人设与禁区')}</span>` +
            `<button type="button" class="gcp-btn danger" id="gcp-om-clear">${ctx.escHtml(en ? 'Clear Traces & AI Lines' : '清空痕迹与 AI 台词')}</button>` +
          `</div>` +
          `<div class="gcp-om-sec">` +
            `<div class="gcp-om-row" style="margin-top:0">` +
              `<span class="gcp-om-lbl">${ctx.escHtml(en ? 'AI Distill (manual confirm only)' : 'AI 风格提炼（消耗 Token · 仅手动确认）')}</span>` +
              `<button type="button" class="gcp-om-switch is-ai${aiOn ? ' is-on' : ''}" id="gcp-om-ai-toggle" role="switch" aria-checked="${aiOn}"></button>` +
            `</div>` +
            `<div class="gcp-om-row" style="margin-top:4px">` +
              `<span class="gcp-om-sub">${ctx.escHtml(en ? 'Auto-distill every 15 msgs (sends up to 40 redacted snippets)' : '允许满15句自动提炼（携带最近最多40条脱敏片段）')}</span>` +
              `<button type="button" class="gcp-om-switch is-ai${autoAiOn ? ' is-on' : ''}" id="gcp-om-ai-auto-toggle" role="switch" aria-checked="${autoAiOn}"${aiOn ? '' : ' disabled'}></button>` +
            `</div>` +
            `<div class="gcp-om-sub">${ctx.escHtml(en ? `Model: ${cfg.aiModel || 'gemini-2.5-flash'} · Est. ~1,000–2,500 tokens / run` : `提炼模型：${cfg.aiModel || 'gemini-2.5-flash'} · 预估约 1,000–2,500 tokens / 次`)}</div>` +
            `<div class="gcp-om-row">` +
              `<span class="gcp-om-sub">${ctx.escHtml(en ? `Daily cap: ${cfg.aiDailyCount || 0} / ${cfg.aiDailyCap ?? 5}` : `今日次数：${cfg.aiDailyCount || 0} / ${cfg.aiDailyCap ?? 5}`)}</span>` +
              `<input type="number" min="0" max="50" class="gcp-om-num" id="gcp-om-cap" value="${Number(cfg.aiDailyCap ?? 5)}" />` +
            `</div>` +
            `<div class="gcp-om-row" style="gap:5px">` +
              `<input type="password" class="gcp-om-input" id="gcp-om-apikey" autocomplete="off" placeholder="${ctx.escHtml(cfg.hasApiKey ? (en ? 'Local key saved (enter to replace)' : '已保存本地 Key（输入可替换）') : (en ? 'Enter local Gemini API Key' : '输入本地 Gemini API Key（仅存本机）'))}" />` +
              `<button type="button" class="gcp-btn" id="gcp-om-savekey">${ctx.escHtml(en ? 'Save' : '保存')}</button>` +
            `</div>` +
            `<div class="gcp-om-row" style="justify-content:space-between;margin-top:6px">` +
              `<span class="gcp-om-sub">${ctx.escHtml(cfg.hasApiKey ? (en ? 'Key saved locally' : '已保存本地 Key') : (en ? 'No API key configured' : '未配置 API Key'))}</span>` +
              `<button type="button" class="gcp-btn${aiOn ? ' is-on' : ''}" id="gcp-om-distill"${ownerDistillBusy ? ' disabled' : ''}>${ctx.escHtml(ownerDistillBusy ? (en ? 'Running…' : '提炼中…') : (en ? 'Run AI Distill' : '立即提炼专属人设（需确认）'))}</button>` +
            `</div>` +
            (aiSum ? `<div class="gcp-om-ai-sum"><strong>${ctx.escHtml(aiSum.tone || '')}</strong>${aiSum.sentenceStyle ? ` · ${ctx.escHtml(aiSum.sentenceStyle)}` : ''}${Array.isArray(aiSum.catchphrases) && aiSum.catchphrases.length ? `<br>${ctx.escHtml(aiSum.catchphrases.join(' / '))}` : ''}</div>` : '') +
          `</div>` +
          `<div class="gcp-om-msg ${msgCls}">${ctx.escHtml(ownerMemMsg.text)}</div>` +
        `</div>`;
      ctx.ownerMemCardEl.querySelector('#gcp-om-close')?.addEventListener('click', (ev) => { ev.stopPropagation(); ownerMemOpen = false; renderOwnerMemCard(); });
      ctx.ownerMemCardEl.querySelector('#gcp-om-toggle')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (isOwnerStyleEnabled()) void updateOwnerStyleConfig({ enabled: false });
        else requestEnableOwnerStyle({ openCardAfter: true });
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-open-md')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void openOwnerStyleMd();
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-ai-toggle')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void updateOwnerStyleConfig({ aiDistillEnabled: !ownerStyleData.config.aiDistillEnabled });
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-ai-auto-toggle')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (!ownerStyleData.config.aiDistillEnabled) return;
        void updateOwnerStyleConfig({ autoDistillEnabled: !ownerStyleData.config.autoDistillEnabled });
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-cap')?.addEventListener('change', (ev) => {
        ev.stopPropagation();
        const cap = ctx.clamp(Math.round(Number(ev.target.value) || 0), 0, 50);
        void updateOwnerStyleConfig({ aiDailyCap: cap });
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-savekey')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const inp = ctx.ownerMemCardEl.querySelector('#gcp-om-apikey');
        const val = String(inp?.value || '').trim();
        if (!val) return;
        if (inp) inp.value = '';
        void updateOwnerStyleConfig({ aiApiKey: val });
        showOwnerMemMsg(en ? 'API key saved locally (never echoed).' : '本地 API Key 已保存（不回显）。', 'ok', 3200);
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-clear')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void clearOwnerStyleTraces();
      });
      ctx.ownerMemCardEl.querySelector('#gcp-om-distill')?.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openAiDistillConfirmModal();
      });
    }

    function toggleOwnerMemCard(forceState) {
      ownerMemOpen = typeof forceState === 'boolean' ? forceState : !ownerMemOpen;
      if (ownerMemOpen && ctx.statsOpen) ctx.toggleStatsPopover(false);
      renderOwnerMemCard();
      if (ownerMemOpen) void fetchOwnerStyle();
    }

    async function fetchOwnerStyle() {
      if (!ctx.API_BASE || typeof fetch !== 'function') return;
      try {
        const res = await fetch(`${ctx.API_BASE}/api/owner-style`, { headers: ctx.apiHeaders(false) });
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.ok !== false) applyOwnerStylePayload(data);
      } catch (err) { ctx.logSwallowed('fetchOwnerStyle', err); }
    }

    async function openOwnerStyleMd() {
      const en = ctx.getLocale() === 'en';
      if (!ctx.API_BASE || typeof fetch !== 'function') {
        toggleOwnerMemCard(true);
        showOwnerMemMsg(en ? 'Sidecar API unavailable in preview mode.' : '预览模式下暂无法直接打开本地 .md 文件。', 'err', 3500);
        return;
      }
      try {
        const res = await fetch(`${ctx.API_BASE}/api/owner-style/open-md`, {
          method: 'POST',
          headers: ctx.apiHeaders(true),
          body: JSON.stringify({}),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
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
      if (!ctx.API_BASE || typeof fetch !== 'function') return;
      try {
        const res = await fetch(`${ctx.API_BASE}/api/owner-style/config`, {
          method: 'POST',
          headers: ctx.apiHeaders(true),
          body: JSON.stringify(patch),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) applyOwnerStylePayload(data);
        else if (data?.error) showOwnerMemMsg(mapOwnerStyleError(data.error, en), 'err', 4000);
      } catch (err) { ctx.logSwallowed('updateOwnerStyleConfig', err); }
    }

    async function clearOwnerStyleTraces() {
      const en = ctx.getLocale() === 'en';
      if (!ctx.API_BASE || typeof fetch !== 'function') {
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
        const res = await fetch(`${ctx.API_BASE}/api/owner-style/clear`, {
          method: 'POST',
          headers: ctx.apiHeaders(true),
          body: JSON.stringify({ resetEnabled: false, resetNotice: false }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
          applyOwnerStylePayload(data, { suppressNotice: true });
          showOwnerMemMsg(en ? 'Traces and AI lines cleared (manual rules kept) ✨' : '已清空痕迹与 AI 生成台词（保留你手写的规则）喵 ✨', 'ok', 3500);
        }
      } catch (err) { ctx.logSwallowed('clearOwnerStyleTraces', err); }
    }

    async function executeOwnerAiDistill() {
      const en = ctx.getLocale() === 'en';
      if (!ctx.API_BASE || typeof fetch !== 'function') {
        showOwnerMemMsg(mapOwnerStyleError('missing_api_key', en), 'err', 4500);
        return;
      }
      ownerDistillBusy = true;
      renderOwnerMemCard();
      try {
        const res = await fetch(`${ctx.API_BASE}/api/owner-style/distill`, {
          method: 'POST',
          headers: ctx.apiHeaders(true),
          body: JSON.stringify({ confirmTokenCost: true }),
        });
        const data = await res.json().catch(() => null);
        if (res.ok && data) {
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
      requestEnableOwnerStyle,
      showOwnerNotice,
      showPrivacyNotice,
      toggleOwnerMemCard,
      updateOwnerStyleConfig,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
