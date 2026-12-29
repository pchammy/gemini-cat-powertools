(function initGeminiCat_createTodoUi(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createTodoUi = function createTodoUi(ctx) {
    const root = ctx.root;
    function apiHeaders(withJson = false) {
      const h = {};
      if (withJson) h['Content-Type'] = 'application/json';
      if (ctx.API_TOKEN) h['X-Sidecar-Token'] = ctx.API_TOKEN;
      return h;
    }

    function callSidecar(path, opts = {}) {
      if (typeof ctx.apiFetch === 'function') return ctx.apiFetch(path, opts);
      if (!ctx.API_BASE || typeof fetch !== 'function') return Promise.resolve(null);
      const method = opts.method || 'GET';
      const fOpts = { method, headers: apiHeaders(opts.body != null) };
      if (opts.body != null) fOpts.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
      return fetch(`${ctx.API_BASE}${path}`, fOpts);
    }

    function hasSidecar() {
      if (typeof ctx.hasApiBridge === 'function') return ctx.hasApiBridge();
      return Boolean(ctx.API_BASE && typeof fetch === 'function');
    }

    function persistDismissedTodoFingerprints(list) {
      const clean = ctx.normalizeDismissedList(list);
      ctx.state.dismissedTodoFingerprints = clean;
      try {
        root.localStorage?.setItem(ctx.DISMISSED_TODO_STORAGE_KEY, JSON.stringify(clean));
      } catch (err) { ctx.logSwallowed('saveDismissed', err); }
      ctx.saveState({ dismissedTodoFingerprints: clean });
    }

    function dismissTodoBubble() {
      const merged = [
        ...(ctx.state.dismissedTodoFingerprints || []),
        ...ctx.state.incompleteTasks.map(ctx.getTodoDismissKey).filter(Boolean),
      ];
      persistDismissedTodoFingerprints(merged);
      ctx.todoBubbleOpen = false;
      renderTodoBubble();
    }

    function syncIncompleteTasks(items, opts = {}) {
      const nowMs = Date.now();
      for (const [rid, rTs] of ctx.locallyResolvedTodoIds.entries()) {
        if (nowMs - rTs > 25000) ctx.locallyResolvedTodoIds.delete(rid);
      }
      const nextItems = ctx.normalizeIncompleteTasks(items).filter(
        (it) => opts.forceFromComplete || !ctx.locallyResolvedTodoIds.has(it.id),
      );
      ctx.state.incompleteTasks = nextItems;
      const activeIds = new Set(nextItems.map((it) => it.id));
      for (const id of [...ctx.expandedTodoIds]) {
        if (!activeIds.has(id)) ctx.expandedTodoIds.delete(id);
      }
      const activeDismissKeys = new Set(nextItems.map(ctx.getTodoDismissKey).filter(Boolean));
      const curDismissed = Array.isArray(ctx.state.dismissedTodoFingerprints) ? ctx.state.dismissedTodoFingerprints : [];
      const prunedDismissed = curDismissed.filter((k) => activeDismissKeys.has(k));
      if (prunedDismissed.length !== curDismissed.length) {
        persistDismissedTodoFingerprints(prunedDismissed);
      }
      const hasNew = ctx.hasUnseenTodoItems(nextItems, ctx.state.dismissedTodoFingerprints);
      if (nextItems.length === 0) {
        ctx.todoBubbleOpen = false;
        ctx.todoLeadKey = '';
        ctx.todoLeadQuote = '';
      } else if (opts.manualOpen) {
        ctx.todoBubbleOpen = true;
      } else if (hasNew && opts.autoOpen !== false) {
        ctx.todoBubbleOpen = true;
      }
      renderTodoBubble();
    }

    function hydrateIncompleteTasks() {
      if (!hasSidecar()) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const seqAtStart = ctx.todoMutationSeq;
      callSidecar('/api/incomplete-tasks', { method: 'GET' })
        .then((res) => (res && res.ok ? res.json() : null))
        .then((data) => {
          if (seqAtStart !== ctx.todoMutationSeq) return;
          if (data && Array.isArray(data.items)) {
            syncIncompleteTasks(data.items, { autoOpen: false });
          }
        })
        .catch((err) => { ctx.logSwallowed('hydrateIncompleteTasks', err); });
    }

    function formatTodoAge(createdAtMs) {
      const ms = Math.max(0, Date.now() - (Number(createdAtMs) || Date.now()));
      const mins = Math.floor(ms / 60000);
      if (mins < 1) return ctx.t('todoJustNow');
      if (mins < 60) return ctx.t('todoMinAgoFmt', { n: mins });
      const hrs = Math.min(99, Math.floor(mins / 60));
      return ctx.t('todoHrAgoFmt', { n: hrs });
    }

    function todoCategoryLabel(category) {
      if (category === 'fix') return ctx.t('todoCatFix');
      if (category === 'edit') return ctx.t('todoCatEdit');
      if (category === 'blocked') return ctx.t('todoCatBlocked');
      return ctx.t('todoCatStep');
    }

    function buildTodoFollowUpPrompt(item) {
      const loc = ctx.getLocale();
      if (loc === 'zh' && item.prompt) return item.prompt;
      const tgt = item.target ? (loc === 'zh' ? `（涉及 ${item.target}）` : ` (${item.target})`) : '';
      const detailTxt = item.detail && item.detail !== item.title ? item.detail : '';
      if (loc === 'en') {
        const verb = item.category === 'fix'
          ? 'Please help fix this issue'
          : item.category === 'blocked'
            ? 'Please help unblock this item'
            : item.category === 'step'
              ? 'Please help continue this step'
              : 'Please make this change';
        return `${verb}: ${item.title}${tgt}.${detailTxt ? ` Details: ${detailTxt}` : ''}`;
      }
      if (item.prompt) return item.prompt;
      const verb = item.category === 'fix'
        ? '请帮我修复这个问题'
        : item.category === 'blocked'
          ? '请帮我排查并推进这个阻塞项'
          : item.category === 'step'
            ? '请帮我继续完成这一步'
            : '请帮我按这项需求修改';
      return `${verb}：${item.title}${tgt}。${detailTxt ? `具体情况：${detailTxt}` : ''}`;
    }

    function legacyCopyText(text) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
        ta.remove();
        return Boolean(ok);
      } catch (err) {
        ctx.logSwallowed('legacyCopy', err);
        return false;
      }
    }

    function copyTextFallback(text) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          void navigator.clipboard.writeText(text).catch(() => { legacyCopyText(text); });
          return true;
        }
      } catch (err) { ctx.logSwallowed('clipboardCopy', err); }
      return legacyCopyText(text);
    }

    function buildAllTodosFollowUpPrompt(items) {
      const list = Array.isArray(items) ? items : [];
      if (list.length === 0) return '';
      if (list.length === 1) return buildTodoFollowUpPrompt(list[0]);
      const loc = ctx.getLocale();
      const lines = list.map((it, idx) => {
        const cat = todoCategoryLabel(it.category || 'edit');
        const tgt = it.target ? `（${it.target}）` : '';
        const detailTxt = it.detail && it.detail !== it.title ? it.detail : '';
        if (loc === 'en') {
          const enTgt = it.target ? ` (${it.target})` : '';
          return `${idx + 1}. [${cat}] ${it.title || it.text}${enTgt}${detailTxt ? `: ${detailTxt}` : ''}`;
        }
        return `${idx + 1}. [${cat}] ${it.title || it.text}${tgt}${detailTxt ? `：${detailTxt}` : ''}`;
      });
      const header = loc === 'en'
        ? `Please help handle these ${list.length} items in priority order:`
        : `请帮我按优先级依次处理以下 ${list.length} 项待改内容：`;
      return `${header}\n${lines.join('\n')}`;
    }

    function insertPromptIntoComposer(prompt, feedbackId, { doneKey = 'todoSentDone', copiedKey = 'todoCopiedDone' } = {}) {
      const cleanPrompt = String(prompt || '').trim();
      if (!cleanPrompt) return;
      const nowMs = Date.now();
      const sig = `${feedbackId}:${cleanPrompt.slice(0, 64)}`;
      if (nowMs - ctx.lastComposerFillAt < 600 && ctx.lastComposerFillSig === sig) return;
      ctx.lastComposerFillAt = nowMs;
      ctx.lastComposerFillSig = sig;

      let inserted = false;
      try {
        const found = ctx.findAntigravityComposer();
        let el = found && found.el;
        if (el && el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT' && !el.isContentEditable) {
          const inner = el.querySelector?.('textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"], .ProseMirror, [data-lexical-editor]');
          if (inner) el = inner;
        }
        if (el) {
          el.focus();
          const beforeRaw = ctx.readComposerText(el);
          const hasExisting = beforeRaw.trim().length > 0;
          const toInsert = hasExisting ? `\n${cleanPrompt}` : cleanPrompt;
          if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
            const nextVal = `${String(el.value || '')}${toInsert}`;
            const proto = el.tagName === 'TEXTAREA' ? root.HTMLTextAreaElement?.prototype : root.HTMLInputElement?.prototype;
            const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && typeof desc.set === 'function') desc.set.call(el, nextVal);
            else el.value = nextVal;
            try { el.setSelectionRange(nextVal.length, nextVal.length); } catch (err) { ctx.logSwallowed('setSelection', err); }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            inserted = true;
          } else {
            try {
              const sel = root.getSelection?.();
              if (sel && document.createRange) {
                const range = document.createRange();
                range.selectNodeContents(el);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);
              }
            } catch (err) { ctx.logSwallowed('rangeCollapse', err); }
            let beforeInputPrevented = false;
            let sawInputEvent = false;
            const onBeforeInput = (ev) => {
              if (ev.defaultPrevented) beforeInputPrevented = true;
            };
            const onInput = () => {
              sawInputEvent = true;
            };
            // Listen on root bubble phase so framework listeners (React/Lexical on document) run first
            root.addEventListener('beforeinput', onBeforeInput, false);
            root.addEventListener('input', onInput, false);
            let cmdOk = false;
            try {
              cmdOk = Boolean(document.execCommand?.('insertText', false, toInsert));
            } catch (cmdErr) {
              ctx.logSwallowed('execCommandInsertText', cmdErr);
              cmdOk = false;
            } finally {
              root.removeEventListener('beforeinput', onBeforeInput, false);
              root.removeEventListener('input', onInput, false);
            }
            const changedSync = ctx.readComposerText(el).length > beforeRaw.length;
            if (cmdOk || beforeInputPrevented || sawInputEvent || changedSync) {
              inserted = true;
            } else {
              // T6-safe: NEVER overwrite textContent when editor already has content or uses a rich framework (Lexical/ProseMirror).
              const isRichEditor = Boolean(
                el.matches?.('.ProseMirror,[data-lexical-editor]') ||
                el.closest?.('.ProseMirror,[data-lexical-editor]') ||
                (el.children && el.children.length > 0)
              );
              if (!hasExisting && !isRichEditor && typeof document.createTextNode === 'function') {
                el.appendChild(document.createTextNode(toInsert));
                el.dispatchEvent(new Event('input', { bubbles: true }));
                inserted = ctx.readComposerText(el).length > beforeRaw.length;
              } else {
                inserted = false;
              }
            }
          }
        }
      } catch (err) { ctx.logSwallowed('fillComposer', err); }

      if (inserted) {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            void navigator.clipboard.writeText(cleanPrompt).catch((err) => { ctx.logSwallowed('fillClipboardAsync', err); });
          }
        } catch (err) { ctx.logSwallowed('fillClipboard', err); }
      } else {
        copyTextFallback(cleanPrompt);
      }

      ctx.todoFeedback = {
        id: feedbackId,
        label: ctx.t(inserted ? doneKey : copiedKey),
        until: Date.now() + 1800,
      };
      if (ctx.todoFeedbackTimer) clearTimeout(ctx.todoFeedbackTimer);
      ctx.todoFeedbackTimer = setTimeout(() => {
        if (Date.now() >= ctx.todoFeedback.until) {
          ctx.todoFeedback = { id: '', label: '', until: 0 };
          if (ctx.todoBubbleOpen) renderTodoBubble();
        }
      }, 1850);
      if (ctx.sim && inserted) {
        ctx.sim.happyUntil = Math.max(ctx.sim.happyUntil, ctx.sim.t + 1.4);
        ctx.spawnSparkles(ctx.ANCHOR_HEAD[0], ctx.ANCHOR_HEAD[1], 5, 36);
      }
      renderTodoBubble();
    }

    function fillComposerWithTodo(item) {
      if (!item) return;
      insertPromptIntoComposer(buildTodoFollowUpPrompt(item), item.id, {
        doneKey: 'todoSentDone',
        copiedKey: 'todoCopiedDone',
      });
    }

    function fillComposerWithAllTodos() {
      if (!ctx.state.incompleteTasks.length) return;
      insertPromptIntoComposer(buildAllTodosFollowUpPrompt(ctx.state.incompleteTasks), '__all__', {
        doneKey: 'todoFillAllDone',
        copiedKey: 'todoCopyAllDone',
      });
    }

    function resolveIncompleteTaskItem(id) {
      const targetId = String(id || '');
      if (!targetId) return;
      ctx.todoMutationSeq += 1;
      ctx.locallyResolvedTodoIds.set(targetId, Date.now());
      ctx.expandedTodoIds.delete(targetId);
      ctx.state.incompleteTasks = ctx.state.incompleteTasks.filter((it) => it.id !== targetId);
      if (ctx.state.incompleteTasks.length === 0) {
        ctx.todoBubbleOpen = false;
        if (ctx.sim) {
          ctx.sim.happyUntil = Math.max(ctx.sim.happyUntil, ctx.sim.t + 2.2);
          ctx.spawnSparkles(ctx.ANCHOR_HEAD[0], ctx.ANCHOR_HEAD[1], 7, 46);
          ctx.setWhisper(ctx.t('todoResolvedAllWhisper'), 3.2, 'happy');
        }
      }
      renderTodoBubble();
      ctx.postToHost({ type: 'command', command: 'resolveIncompleteTask', id: targetId });
      if (hasSidecar()) {
        callSidecar('/api/incomplete-tasks/resolve', {
          method: 'POST',
          body: { id: targetId },
        }).catch((err) => { ctx.logSwallowed('resolveIncompleteTask', err); });
      }
    }

    function renderTodoBubble() {
      const isStageVisible = !ctx.sim?.asleepInCorner && ctx.state.framing !== 'capsule' && !ctx.state.squeezed;
      const show = Boolean(isStageVisible && ctx.todoBubbleOpen && ctx.state.incompleteTasks.length > 0);
      ctx.todoBubbleEl.classList.toggle('is-on', show);
      if (!show) {
        if (ctx.state.incompleteTasks.length === 0) ctx.todoBubbleEl.textContent = '';
        ctx.positionFloatingOverlays();
        return;
      }
      const loc = ctx.getLocale();
      const age = (ctx.sim && ctx.sim.milestone && ctx.sim.milestone.age) || '9-10';
      const nextLeadKey = `${loc}:${age}`;
      if (nextLeadKey !== ctx.todoLeadKey || !ctx.todoLeadQuote) {
        ctx.todoLeadKey = nextLeadKey;
        ctx.todoLeadQuote = ctx.pickAgeQuote('incompleteLead');
      }
      const hasUrgentFix = ctx.state.incompleteTasks.some((it) => it.category === 'fix');
      const nowFeedback = Date.now();
      const rowsHtml = ctx.state.incompleteTasks.map((it) => {
        const cat = it.category || 'edit';
        const isExpanded = ctx.expandedTodoIds.has(it.id);
        const hasDetail = Boolean(it.detail && it.detail !== it.title);
        const showToggle = hasDetail && (isExpanded || it.detail.length > 52);
        const isDoneFeedback = ctx.todoFeedback.id === it.id && nowFeedback < ctx.todoFeedback.until;
        const sendLabel = isDoneFeedback ? ctx.todoFeedback.label : ctx.t('todoSendLabel');
        return (
          `<div class="gcp-todo-item${isExpanded ? ' is-expanded' : ''}" data-todo-id="${ctx.escHtml(it.id)}" data-cat="${ctx.escHtml(cat)}">` +
            `<div class="gcp-todo-body" data-toggle-id="${ctx.escHtml(it.id)}">` +
              `<div class="gcp-todo-top">` +
                `<span class="gcp-todo-cat" data-cat="${ctx.escHtml(cat)}">${ctx.escHtml(todoCategoryLabel(cat))}</span>` +
                (it.target ? `<span class="gcp-todo-target" title="${ctx.escHtml(it.target)}">${ctx.escHtml(it.target)}</span>` : '') +
                `<span class="gcp-todo-age">${ctx.escHtml(formatTodoAge(it.createdAtMs))}</span>` +
              `</div>` +
              `<div class="gcp-todo-title">${ctx.escHtml(it.title || it.text)}</div>` +
              (hasDetail ? `<div class="gcp-todo-detail">${ctx.escHtml(it.detail)}</div>` : '') +
              (showToggle ? `<span class="gcp-todo-toggle">${ctx.escHtml(ctx.t(isExpanded ? 'todoCollapseHint' : 'todoExpandHint'))}</span>` : '') +
            `</div>` +
            `<div class="gcp-todo-actions">` +
              `<button type="button" class="gcp-todo-resolve" data-resolve-id="${ctx.escHtml(it.id)}" title="${ctx.escHtml(ctx.t('todoResolveTitle'))}" aria-label="${ctx.escHtml(ctx.t('todoResolveTitle'))}">✓</button>` +
              `<button type="button" class="gcp-todo-send${isDoneFeedback ? ' is-done' : ''}" data-send-id="${ctx.escHtml(it.id)}" title="${ctx.escHtml(ctx.t('todoSendTitle'))}" aria-label="${ctx.escHtml(ctx.t('todoSendTitle'))}">${ctx.escHtml(sendLabel)}</button>` +
            `</div>` +
          `</div>`
        );
      }).join('');
      const allDoneFeedback = ctx.todoFeedback.id === '__all__' && nowFeedback < ctx.todoFeedback.until;
      const fillAllLabel = allDoneFeedback
        ? ctx.todoFeedback.label
        : ctx.state.incompleteTasks.length > 1
          ? `${ctx.t('todoFillAllLabel')} (${ctx.state.incompleteTasks.length})`
          : ctx.t('todoFillAllLabel');
      ctx.todoBubbleEl.innerHTML =
        `<div class="gcp-todo-head">` +
        `<span class="gcp-todo-lead" title="${ctx.escHtml(ctx.todoLeadQuote)}">${ctx.escHtml(ctx.todoLeadQuote)}</span>` +
        `<span class="gcp-todo-meta">` +
        `<span class="gcp-todo-badge${hasUrgentFix ? ' has-fix' : ''}">${ctx.escHtml(ctx.t('todoCountFmt', { n: ctx.state.incompleteTasks.length }))}</span>` +
        `<button type="button" class="gcp-todo-close" id="gcp-todo-close" title="${ctx.escHtml(ctx.t('todoCloseTitle'))}" aria-label="${ctx.escHtml(ctx.t('todoCloseTitle'))}">×</button>` +
        `</span></div>` +
        `<div class="gcp-todo-list">${rowsHtml}</div>` +
        `<div class="gcp-todo-foot">` +
        `<span class="gcp-todo-foot-hint">${ctx.escHtml(ctx.t('todoFootHint'))}</span>` +
        `<button type="button" class="gcp-todo-fill-all${allDoneFeedback ? ' is-done' : ''}" id="gcp-todo-fill-all" title="${ctx.escHtml(ctx.t('todoFillAllTitle'))}" aria-label="${ctx.escHtml(ctx.t('todoFillAllTitle'))}">${ctx.escHtml(fillAllLabel)}</button>` +
        `</div>`;
      const closeBtn = ctx.todoBubbleEl.querySelector('#gcp-todo-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          dismissTodoBubble();
        });
      }
      const fillAllBtn = ctx.todoBubbleEl.querySelector('#gcp-todo-fill-all');
      if (fillAllBtn) {
        fillAllBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          fillComposerWithAllTodos();
        });
      }
      for (const body of ctx.todoBubbleEl.querySelectorAll('.gcp-todo-body')) {
        body.addEventListener('click', (e) => {
          e.stopPropagation();
          const tid = body.getAttribute('data-toggle-id');
          if (!tid) return;
          const item = ctx.state.incompleteTasks.find((x) => x.id === tid);
          if (!item || !item.detail || item.detail.length <= 52) return;
          if (ctx.expandedTodoIds.has(tid)) ctx.expandedTodoIds.delete(tid);
          else ctx.expandedTodoIds.add(tid);
          renderTodoBubble();
        });
      }
      for (const btn of ctx.todoBubbleEl.querySelectorAll('.gcp-todo-send')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const tid = btn.getAttribute('data-send-id');
          const item = ctx.state.incompleteTasks.find((x) => x.id === tid);
          if (item) fillComposerWithTodo(item);
        });
      }
      for (const btn of ctx.todoBubbleEl.querySelectorAll('.gcp-todo-resolve')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          resolveIncompleteTaskItem(btn.getAttribute('data-resolve-id'));
        });
      }
      ctx.positionFloatingOverlays();
    }
    return {
      apiHeaders,
      hydrateIncompleteTasks,
      insertPromptIntoComposer,
      renderTodoBubble,
      syncIncompleteTasks,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
