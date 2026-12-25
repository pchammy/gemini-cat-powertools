(function initGeminiCat_createMenuUi(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createMenuUi = function createMenuUi(ctx) {
    const root = ctx.root;
    let activeMenuFolder = '';
    let menuFolderItems = new Map();

    function closeContextMenu() {
      ctx.menuEl.classList.remove('is-open');
      ctx.submenuEl.classList.remove('is-open');
      ctx.subsubmenuEl.classList.remove('is-open');
      activeMenuFolder = '';
      for (const el of ctx.menuEl.querySelectorAll('.gcp-mi.is-active')) el.classList.remove('is-active');
      for (const el of ctx.submenuEl.querySelectorAll('.gcp-mi.is-active')) el.classList.remove('is-active');
    }

    const isMenuVisible = (e) => !e.only || e.only === 'overlay';
    function menuText(e, vars = {}) {
      const raw = (ctx.getLocale() === 'en' ? e.en : e.zh) || e.zh || e.en || '';
      return String(raw).replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
    }

    function fillMenuItem(d, text, checked, key) {
      const sp = document.createElement('span');
      sp.innerHTML = `<span class="gcp-chk">${checked ? '✓' : ''}</span> ` + ctx.escHtml(text);
      d.appendChild(sp);
      if (key) {
        const k = document.createElement('span');
        k.className = 'gcp-kbd';
        k.textContent = key;
        d.appendChild(k);
      }
    }

    function appendMenuEntries(targetEl, entries, onAfterClick) {
      targetEl.innerHTML = '';
      for (const entry of entries) {
        const kind = entry[0];
        if (kind === 'folder') {
          const [, text, subItems] = entry;
          const d = document.createElement('div');
          d.className = 'gcp-mi gcp-mfolder';
          fillMenuItem(d, text, null, null);
          const arr = document.createElement('span');
          arr.className = 'gcp-marrow';
          arr.innerHTML = '<svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M3 1.5L8 5L3 8.5Z" fill="currentColor"/></svg>';
          d.appendChild(arr);
          const openSubSub = () => {
            for (const el of targetEl.querySelectorAll('.gcp-mi.is-active')) el.classList.remove('is-active');
            d.classList.add('is-active');
            appendMenuEntries(ctx.subsubmenuEl, specToEntries(subItems, getMenuHandlers()), onAfterClick);
            ctx.subsubmenuEl.classList.add('is-open');
            const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
            const ar = d.getBoundingClientRect();
            const pr = targetEl.getBoundingClientRect();
            const w3 = ctx.subsubmenuEl.offsetWidth || 252, h3 = ctx.subsubmenuEl.offsetHeight || 220;
            let left = pr.right + 4;
            if (left + w3 > vw - 8) left = pr.left - w3 - 4;
            ctx.subsubmenuEl.style.left = `${Math.round(ctx.clamp(left, 8, Math.max(8, vw - w3 - 8)))}px`;
            ctx.subsubmenuEl.style.top = `${Math.round(ctx.clamp(ar.top - 4, 8, Math.max(8, vh - h3 - 8)))}px`;
          };
          d.addEventListener('mouseenter', openSubSub);
          d.addEventListener('click', (e) => { e.stopPropagation(); openSubSub(); });
          targetEl.appendChild(d);
          continue;
        }
        if (kind === 'sep') {
          const sep = document.createElement('div'); sep.className = 'gcp-msep'; targetEl.appendChild(sep);
          continue;
        }
        if (kind === 'label') {
          const lab = document.createElement('div'); lab.className = 'gcp-mlab'; lab.textContent = entry[1]; targetEl.appendChild(lab);
          continue;
        }
        if (kind === 'idleActionGrid') {
          const grid = document.createElement('div');
          grid.className = 'gcp-idle-grid';
          const loc = ctx.getLocale();
          const perch = ctx.isCompactPerchActive();
          for (const act of ctx.IDLE_MICRO_ACTIONS) {
            if (perch && !act.perchOk) continue;
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'gcp-idle-chip' + (ctx.sim.idleAction === act.id ? ' is-on' : '');
            b.textContent = loc === 'en' ? act.labelEn : act.labelZh;
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              if (onAfterClick) onAfterClick();
              ctx.triggerIdleAction(act.id, { fromPreview: true });
            });
            grid.appendChild(b);
          }
          targetEl.appendChild(grid);
          continue;
        }
        const [, text, fn, checked = null, key = null] = entry;
        const d = document.createElement('div');
        d.className = 'gcp-mi';
        fillMenuItem(d, text, checked, key);
        d.addEventListener('click', (e) => {
          e.stopPropagation();
          if (onAfterClick) onAfterClick();
          fn();
        });
        targetEl.appendChild(d);
      }
    }

    function getMenuHandlers() {
      const toggleLock = () => {
        const nextLock = !ctx.state.locked;
        ctx.saveState({ locked: nextLock });
        ctx.setWhisper(ctx.t(nextLock ? 'lockedWhisper' : 'unlockedWhisper'), 2.8, nextLock ? 'cozy' : 'happy', { force: true });
      };
      const toggleFocusMode = () => {
        const nextFocus = !ctx.state.focusMode;
        ctx.saveState({ focusMode: nextFocus });
        ctx.setWhisper(ctx.t(nextFocus ? 'focusOnWhisper' : 'focusOffWhisper'), 2.6, nextFocus ? 'cozy' : 'happy', { force: true });
      };
      const replayTodoOrTask = () => {
        if (ctx.state.incompleteTasks.length > 0) {
          ctx.todoBubbleOpen = true;
          ctx.renderTodoBubble();
        } else if (ctx.lastTaskEvent) {
          ctx.announceTaskComplete(ctx.lastTaskEvent);
        } else {
          ctx.setWhisper(ctx.t('noTaskRecordWhisper'), 3.0);
        }
      };
      return {
        lock: { run: toggleLock, checked: ctx.state.locked },
        focusMode: { run: toggleFocusMode, checked: Boolean(ctx.state.focusMode) },
        toggleCapsule: {
          run: () => {
            const next = ctx.state.framing === 'capsule' ? 'full' : 'capsule';
            ctx.saveState({ framing: next });
            if (next !== 'capsule') ctx.setCameraPreset(next);
            ctx.resizeCanvas();
          },
          checked: ctx.state.framing === 'capsule',
        },
        privacy: { run: () => ctx.showPrivacyNotice() },
        ownerStyleStatusLabel: { vars: { status: ctx.getOwnerStyleStatusText() } },
        ownerStyleOpen: { run: () => ctx.toggleOwnerMemCard(true) },
        ownerStyleOpenMd: { run: () => { void ctx.openOwnerStyleMd(); } },
        ownerStyleToggle: {
          run: () => {
            if (ctx.isOwnerStyleEnabled()) void ctx.updateOwnerStyleConfig({ enabled: false });
            else ctx.requestEnableOwnerStyle();
          },
          checked: ctx.isOwnerStyleEnabled(),
        },
        ownerStyleDistill: {
          run: () => {
            if (!ctx.isOwnerStyleEnabled()) {
              ctx.requestEnableOwnerStyle({ openCardAfter: true });
              return;
            }
            ctx.toggleOwnerMemCard(true);
            ctx.openAiDistillConfirmModal();
          },
        },
        ownerStyleClear: { run: () => { void ctx.clearOwnerStyleTraces(); } },
        taskBubble: { run: replayTodoOrTask },
        stats: { run: () => ctx.toggleStatsPopover(true) },
        framing: {
          select: (id) => { ctx.saveState({ framing: id }); if (id !== 'capsule') ctx.setCameraPreset(id); ctx.resizeCanvas(); },
          current: ctx.state.framing,
        },
        scalePreset: {
          select: (id) => {
            const next = ctx.SCALE_PRESETS[id] ?? ctx.DEFAULT_SCALE;
            ctx.state.scale = ctx.clamp(next, ctx.MIN_SCALE, ctx.MAX_SCALE);
            ctx.saveState({ scale: ctx.state.scale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale09Migrated: true, scale110Migrated: true });
            ctx.resizeCanvas();
            ctx.renderFrame();
            const pct = Math.round(ctx.state.scale * 100);
            ctx.setWhisper(ctx.t('scaleWhisper', { pct }), 2.0, 'happy');
          },
          current: ctx.scalePresetFromValue(ctx.state.scale),
        },
        hud: {
          select: (id) => { ctx.saveState({ keyHudMode: id }); ctx.resizeCanvas(); },
          current: ctx.state.keyHudMode,
        },
        keyBubbles: { run: () => { ctx.saveState({ showKeyBubbles: !ctx.state.showKeyBubbles }); ctx.resizeCanvas(); }, checked: ctx.state.showKeyBubbles },
        heatmap: { run: () => { ctx.saveState({ showKeyHeatmap: !ctx.state.showKeyHeatmap }); ctx.resizeCanvas(); }, checked: ctx.state.showKeyHeatmap },
        expression: {
          select: (id) => {
            const modeMap = { exp1: 'auto', exp2: 'happy', exp3: 'blink', exp4: 'cozy' };
            const mode = modeMap[id] || 'auto';
            if (ctx.sim) ctx.sim.expressionOverride = mode;
            ctx.saveState({ expressionOverride: mode });
            const wMap = { auto: 'expAutoWhisper', happy: 'expHappyWhisper', blink: 'expBlinkWhisper', cozy: 'expCozyWhisper' };
            if (wMap[mode]) ctx.setWhisper(ctx.t(wMap[mode]), 2.4, mode === 'cozy' ? 'cozy' : 'happy');
          },
          current: ({ auto: 'exp1', happy: 'exp2', blink: 'exp3', cozy: 'exp4' }[ctx.sim?.expressionOverride || ctx.state.expressionOverride] || 'exp1'),
        },
        mouseTrack: { run: () => { ctx.saveState({ mouseTracking: !ctx.state.mouseTracking }); ctx.resizeCanvas(); }, checked: ctx.state.mouseTracking },
        squeeze: { run: () => ctx.setSqueezed(!ctx.state.squeezed, true), checked: ctx.state.squeezed },
        autoSqueeze: { run: () => ctx.saveState({ autoSqueeze: !ctx.state.autoSqueeze }), checked: ctx.state.autoSqueeze },
        headpat: { run: () => ctx.triggerHeadpat() },
        bellyPet: { run: () => ctx.triggerBellyPet() },
        tailPet: { run: () => ctx.triggerTailPet() },
        cuteFists: { run: () => ctx.triggerCuteFistPose() },
        randomIdle: { run: () => ctx.triggerIdleAction(null, { fromPreview: true, cyclePreview: true }) },
        roamWord: { run: () => ctx.triggerComposerRoam(true) },
        autoRoam: { run: () => ctx.saveState({ autoComposerRoam: !ctx.state.autoComposerRoam }), checked: ctx.state.autoComposerRoam },
        goodnight: { run: () => ctx.startGoodnightRitual(ctx.sim.goodnightSummary) },
        scene: { select: (sid) => ctx.saveState({ sceneOverride: sid }), current: ctx.state.sceneOverride },
        pounce: { run: () => ctx.triggerCursorPounce('left') },
        dizzy: { run: () => ctx.triggerCursorDizzy() },
        bugSwat: { run: () => ctx.triggerBugSwat() },
        fishFeast: { run: () => ctx.triggerStarlightFishFeast(Math.max(10, (Math.floor(ctx.state.lifetimeTokens / 10_000_000) || 1) * 10)) },
        entrance: { run: () => ctx.startEntrance() },
        idleActions: (entry) => [['label', menuText(entry)], ['idleActionGrid']],
        language: {
          select: (id) => { ctx.saveState({ language: id }); ctx.detectAntigravityLocale(true); ctx.applyLocaleToStaticDom(); ctx.scanAndApplyWelcomeGreetings(); },
          current: ctx.state.language,
        },
        catgirlWelcome: {
          run: () => { ctx.saveState({ catgirlWelcome: !ctx.state.catgirlWelcome }); ctx.installWelcomeGreetingObserver(); },
          checked: ctx.state.catgirlWelcome !== false,
        },
        reset: { run: () => ctx.resetPosAndScale(true) },
      };
    }

    function specToEntries(list, handlers) {
      const out = [];
      for (const e of list || []) {
        if (!isMenuVisible(e)) continue;
        const kind = e.type || 'item';
        if (kind === 'sep') {
          out.push(['sep']);
        } else if (kind === 'folder') {
          out.push(['folder', menuText(e), e.items || []]);
        } else if (kind === 'label') {
          const lh = handlers[e.id] || {};
          out.push(['label', menuText(e, lh.vars)]);
        } else if (kind === 'dynamic') {
          const dyn = handlers[e.id];
          if (typeof dyn === 'function') out.push(...dyn(e));
        } else if (kind === 'group') {
          const h = handlers[e.id] || {};
          const hasCur = Object.prototype.hasOwnProperty.call(h, 'current');
          for (const opt of e.options || []) {
            if (!isMenuVisible(opt)) continue;
            out.push([
              'item',
              menuText(opt, h.vars),
              () => h.select && h.select(opt.id),
              hasCur ? h.current === opt.id : null,
              opt.key || null,
            ]);
          }
        } else {
          const h = handlers[e.id];
          if (!h) continue;
          const hasChk = Object.prototype.hasOwnProperty.call(h, 'checked');
          out.push([
            'item',
            menuText(e, h.vars),
            h.run,
            hasChk ? Boolean(h.checked) : null,
            e.key || null,
          ]);
        }
      }
      return out;
    }

    function findMenuFolderSpec(entries, folderId) {
      for (const e of entries || []) {
        if (e.type === 'folder' && isMenuVisible(e)) {
          if (e.id === folderId) return e;
          const hit = findMenuFolderSpec(e.items, folderId);
          if (hit) return hit;
        }
      }
      return null;
    }
    function openFolderSubmenu(folderId, anchorEl) {
      const folder = findMenuFolderSpec((ctx.MENU_SPEC && ctx.MENU_SPEC.root) || [], folderId);
      if (!folder || !anchorEl) return;
      ctx.subsubmenuEl.classList.remove('is-open');
      const list = specToEntries(folder.items, getMenuHandlers());
      activeMenuFolder = folderId;
      for (const el of ctx.menuEl.querySelectorAll('.gcp-mi.is-active')) el.classList.remove('is-active');
      anchorEl.classList.add('is-active');

      appendMenuEntries(ctx.submenuEl, list, closeContextMenu);
      ctx.submenuEl.classList.add('is-open');

      const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
      const ar = anchorEl.getBoundingClientRect();
      const mr = ctx.menuEl.getBoundingClientRect();
      const subW = ctx.submenuEl.offsetWidth || 256;
      const subH = ctx.submenuEl.offsetHeight || 260;

      let left = mr.right + 4;
      const opensLeft = left + subW > vw - 8;
      if (opensLeft) left = mr.left - subW - 4;
      left = ctx.clamp(left, 8, Math.max(8, vw - subW - 8));
      for (const [fId, el] of menuFolderItems.entries()) {
        const arrow = el.querySelector('.gcp-marrow');
        if (arrow) arrow.classList.toggle('is-left', fId === folderId && opensLeft);
      }
      const top = ctx.clamp(ar.top - 4, 8, Math.max(8, vh - subH - 8));
      ctx.submenuEl.style.left = `${Math.round(left)}px`;
      ctx.submenuEl.style.top = `${Math.round(top)}px`;
    }

    function openMenuFolder(folderId) {
      if (!ctx.menuEl.classList.contains('is-open')) {
        buildContextMenu();
        ctx.menuEl.classList.add('is-open');
        const r = ctx.stageWrap.getBoundingClientRect();
        const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
        const mw = ctx.menuEl.offsetWidth || 236, mh = ctx.menuEl.offsetHeight || 240;
        const anchorX = r.width > 0 ? r.left + 20 : vw - 260;
        const anchorY = r.height > 0 ? Math.max(8, r.top - 8) : vh - 280;
        ctx.menuEl.style.left = `${Math.round(ctx.clamp(anchorX, 8, Math.max(8, vw - mw - 8)))}px`;
        ctx.menuEl.style.top = `${Math.round(ctx.clamp(anchorY, 8, Math.max(8, vh - mh - 8)))}px`;
      }
      const item = menuFolderItems.get(folderId);
      if (item) { openFolderSubmenu(folderId, item); return; }
      const advEl = menuFolderItems.get('advanced');
      if (advEl) {
        openFolderSubmenu('advanced', advEl);
        const spec = findMenuFolderSpec((ctx.MENU_SPEC && ctx.MENU_SPEC.root) || [], folderId);
        if (spec) {
          appendMenuEntries(ctx.subsubmenuEl, specToEntries(spec.items, getMenuHandlers()), closeContextMenu);
          ctx.subsubmenuEl.classList.add('is-open');
          const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
          const sr = ctx.submenuEl.getBoundingClientRect();
          const w3 = ctx.subsubmenuEl.offsetWidth || 252, h3 = ctx.subsubmenuEl.offsetHeight || 220;
          let left = sr.right + 4;
          if (left + w3 > vw - 8) left = sr.left - w3 - 4;
          ctx.subsubmenuEl.style.left = `${Math.round(ctx.clamp(left, 8, Math.max(8, vw - w3 - 8)))}px`;
          ctx.subsubmenuEl.style.top = `${Math.round(ctx.clamp(sr.top, 8, Math.max(8, vh - h3 - 8)))}px`;
        }
      }
    }

    function buildContextMenu() {
      ctx.menuEl.innerHTML = '';
      ctx.submenuEl.classList.remove('is-open');
      activeMenuFolder = '';
      menuFolderItems = new Map();

      const addRootItem = (text, fn, opts = {}) => {
        const d = document.createElement('div');
        d.className = 'gcp-mi' + (opts.folderId ? ' gcp-mfolder' : '');
        if (opts.folderId) d.dataset.folder = opts.folderId;
        fillMenuItem(d, text, opts.checked ?? null, opts.key || null);
        if (opts.folderId) {
          const arr = document.createElement('span');
          arr.className = 'gcp-marrow';
          arr.innerHTML = '<svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M3 1.5L8 5L3 8.5Z" fill="currentColor"/></svg>';
          d.appendChild(arr);
          menuFolderItems.set(opts.folderId, d);
          d.addEventListener('mouseenter', () => openFolderSubmenu(opts.folderId, d));
          d.addEventListener('click', (e) => { e.stopPropagation(); openFolderSubmenu(opts.folderId, d); });
        } else {
          d.addEventListener('mouseenter', () => {
            ctx.submenuEl.classList.remove('is-open');
            ctx.subsubmenuEl.classList.remove('is-open');
            activeMenuFolder = '';
            for (const el of ctx.menuEl.querySelectorAll('.gcp-mi.is-active')) el.classList.remove('is-active');
            for (const el of ctx.menuEl.querySelectorAll('.gcp-marrow.is-left')) el.classList.remove('is-left');
          });
          d.addEventListener('click', (e) => { e.stopPropagation(); closeContextMenu(); fn(); });
        }
        ctx.menuEl.appendChild(d);
      };

      const handlers = getMenuHandlers();
      for (const e of (ctx.MENU_SPEC && ctx.MENU_SPEC.root) || []) {
        if (!isMenuVisible(e)) continue;
        if (e.type === 'sep') {
          const sep = document.createElement('div'); sep.className = 'gcp-msep'; ctx.menuEl.appendChild(sep);
        } else if (e.type === 'folder') {
          addRootItem(menuText(e), null, { folderId: e.id });
        } else {
          const h = handlers[e.id];
          if (!h) continue;
          const hasChk = Object.prototype.hasOwnProperty.call(h, 'checked');
          addRootItem(menuText(e, h.vars), h.run, { checked: hasChk ? Boolean(h.checked) : null, key: e.key || null });
        }
      }
    }
    return {
      get activeMenuFolder() { return activeMenuFolder; },
      buildContextMenu,
      closeContextMenu,
      openMenuFolder,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
