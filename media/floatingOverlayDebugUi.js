(function initGeminiCat_createDebugUi(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});

  function createNoopHandle() {
    return {
      isOpen: () => false,
      toggle: () => false,
      open: () => false,
      close: () => false,
      refreshTelemetry: () => {},
      handleServerMessage: () => false,
      dispose: () => {},
    };
  }

  parts.createDebugUi = function createDebugUi(ctx) {
    // Defense-in-depth fail-closed gate: never mount unless owner machine is verified by BOOT + /api/state.
    if (!ctx || typeof ctx.isOwnerMachine !== 'function' || ctx.isOwnerMachine() !== true) {
      return createNoopHandle();
    }

    const root = ctx.root;
    const shadow = ctx.shadowRoot;
    if (!shadow) return createNoopHandle();

    let isOpen = false;
    let disposed = false;
    let activeCat = 'all';
    let searchQuery = '';
    let selectedA = 'desk:idle';
    let selectedB = 'pose:pose_wave_hi';
    let selectedDwellMs = 800;
    let lastPair = null;
    let dragState = null;
    let customPos = null;
    let telTimer = 0;
    let lastRenderedLocale = '';

    const getLoc = () => (ctx.getLocale ? ctx.getLocale() : 'zh');
    const L = (zh, en) => (getLoc() === 'en' ? en : zh);

    function getDebugCatalog() {
      return (ctx.getDebugActionCatalog && ctx.getDebugActionCatalog()) || [];
    }

    const panelEl = document.createElement('div');
    panelEl.className = 'gcp-dbg-panel';
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-label', 'Action Debug Inspector');
    panelEl.tabIndex = -1;
    let lastFocusEl = null;

    // Header
    const headEl = document.createElement('div');
    headEl.className = 'gcp-dbg-head';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'gcp-dbg-title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'gcp-dbg-title';
    const outfitBadge = document.createElement('span');
    outfitBadge.className = 'gcp-dbg-badge';
    titleWrap.append(titleEl, outfitBadge);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'gcp-dbg-icon-btn';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close';
    headEl.append(titleWrap, closeBtn);

    // Live telemetry strip
    const statusEl = document.createElement('div');
    statusEl.className = 'gcp-dbg-status';
    const statusRow1 = document.createElement('div');
    statusRow1.className = 'gcp-dbg-status-row';
    const stMetaEl = document.createElement('span');
    stMetaEl.className = 'gcp-dbg-mono';
    const stPhaseEl = document.createElement('span');
    stPhaseEl.className = 'gcp-dbg-phase';
    statusRow1.append(stMetaEl, stPhaseEl);

    const statusRow2 = document.createElement('div');
    statusRow2.className = 'gcp-dbg-status-row';
    const stTransEl = document.createElement('span');
    stTransEl.className = 'gcp-dbg-mono';
    const stScaleEl = document.createElement('span');
    stScaleEl.className = 'gcp-dbg-badge is-scale';
    statusRow2.append(stTransEl, stScaleEl);

    const progTrack = document.createElement('div');
    progTrack.className = 'gcp-dbg-prog';
    const progFill = document.createElement('div');
    progFill.className = 'gcp-dbg-prog-fill';
    progTrack.appendChild(progFill);
    statusEl.append(statusRow1, statusRow2, progTrack);

    // Transition Lab (From A -> To B)
    const labEl = document.createElement('div');
    labEl.className = 'gcp-dbg-lab';
    const labTitle = document.createElement('div');
    labTitle.className = 'gcp-dbg-sec-title';
    const abGrid = document.createElement('div');
    abGrid.className = 'gcp-dbg-ab-grid';
    const selA = document.createElement('select');
    selA.className = 'gcp-dbg-select';
    selA.setAttribute('aria-label', 'From A');
    const swapMiniBtn = document.createElement('button');
    swapMiniBtn.type = 'button';
    swapMiniBtn.className = 'gcp-dbg-icon-btn';
    swapMiniBtn.textContent = '⇄';
    const selB = document.createElement('select');
    selB.className = 'gcp-dbg-select';
    selB.setAttribute('aria-label', 'To B');
    abGrid.append(selA, swapMiniBtn, selB);

    const labCtrlRow = document.createElement('div');
    labCtrlRow.className = 'gcp-dbg-ctrl-row';
    const dwellWrap = document.createElement('div');
    dwellWrap.className = 'gcp-dbg-pill-group';
    const dwellBtns = [400, 800, 1500].map((ms) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gcp-dbg-chip';
      b.textContent = `${(ms / 1000).toFixed(ms === 1500 ? 1 : 1)}s`;
      b.dataset.dwell = String(ms);
      b.addEventListener('click', () => {
        selectedDwellMs = ms;
        syncControlHighlights();
      });
      dwellWrap.appendChild(b);
      return b;
    });

    const speedWrap = document.createElement('div');
    speedWrap.className = 'gcp-dbg-pill-group';
    const speedBtns = [0.25, 0.5, 1].map((sp) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gcp-dbg-chip';
      b.textContent = `${sp}×`;
      b.dataset.speed = String(sp);
      b.addEventListener('click', () => {
        if (ctx.setDebugTimeScale) ctx.setDebugTimeScale(sp);
        syncControlHighlights();
        refreshTelemetry();
      });
      speedWrap.appendChild(b);
      return b;
    });
    labCtrlRow.append(dwellWrap, speedWrap);

    const labBtnRow = document.createElement('div');
    labBtnRow.className = 'gcp-dbg-btn-row';
    const playABBtn = document.createElement('button');
    playABBtn.type = 'button';
    playABBtn.className = 'gcp-dbg-btn is-primary';
    const replayBtn = document.createElement('button');
    replayBtn.type = 'button';
    replayBtn.className = 'gcp-dbg-btn';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'gcp-dbg-btn is-warn';
    labBtnRow.append(playABBtn, replayBtn, resetBtn);
    labEl.append(labTitle, abGrid, labCtrlRow, labBtnRow);

    // Search + Category pills
    const filterEl = document.createElement('div');
    filterEl.className = 'gcp-dbg-filter';
    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'gcp-dbg-search';
    const catRow = document.createElement('div');
    catRow.className = 'gcp-dbg-cats';
    const CATS = [
      ['all', '全部', 'All'],
      ['rig', '骨骼', 'Rig'],
      ['pose', '坐姿', 'Poses'],
      ['idle', '微动', 'Idle'],
      ['event', '事件', 'Events'],
      ['roam', '漫游', 'Roam'],
      ['meta', '表现/装', 'Meta'],
    ];
    const catBtns = CATS.map(([cid, zh, en]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gcp-dbg-chip';
      b.dataset.cat = cid;
      b.dataset.zh = zh;
      b.dataset.en = en;
      b.addEventListener('click', () => {
        activeCat = cid;
        syncControlHighlights();
        renderList();
      });
      catRow.appendChild(b);
      return b;
    });
    filterEl.append(searchInput, catRow);

    const listEl = document.createElement('div');
    listEl.className = 'gcp-dbg-list';

    panelEl.append(headEl, statusEl, labEl, filterEl, listEl);
    shadow.appendChild(panelEl);

    function syncStaticLabels() {
      titleEl.textContent = L('✦ 动作调试台 · 本机', '✦ Action Debug Inspector');
      labTitle.textContent = L('过渡实验 (A → B)', 'Transition Lab (A → B)');
      playABBtn.textContent = L('▶ 播放 A→B', '▶ Play A→B');
      replayBtn.textContent = L('↻ 重播', '↻ Replay');
      resetBtn.textContent = L('↺ 恢复自动', '↺ Reset Auto');
      swapMiniBtn.title = L('交换 A ↔ B', 'Swap A ↔ B');
      closeBtn.title = L('关闭', 'Close');
      searchInput.placeholder = L('筛选动作 ID / 名称...', 'Filter action id / label...');
      for (const b of catBtns) b.textContent = L(b.dataset.zh, b.dataset.en);
    }

    function syncControlHighlights() {
      for (const b of dwellBtns) b.classList.toggle('is-on', Number(b.dataset.dwell) === selectedDwellMs);
      const curSpeed = Number((ctx.getDebugTelemetry && ctx.getDebugTelemetry().timeScale) || 1);
      for (const b of speedBtns) b.classList.toggle('is-on', Math.abs(Number(b.dataset.speed) - curSpeed) < 0.01);
      for (const b of catBtns) b.classList.toggle('is-on', b.dataset.cat === activeCat);
    }

    function populateDropdowns() {
      const catalog = getDebugCatalog();
      const fill = (sel, curVal) => {
        sel.textContent = '';
        const groups = new Map();
        for (const item of catalog) {
          const gKey = item.group || item.category || 'other';
          if (!groups.has(gKey)) groups.set(gKey, []);
          groups.get(gKey).push(item);
        }
        for (const [gKey, items] of groups.entries()) {
          const og = document.createElement('optgroup');
          og.label = gKey.toUpperCase();
          for (const it of items) {
            const opt = document.createElement('option');
            opt.value = it.id;
            const label = L(it.labelZh || it.id, it.labelEn || it.id);
            opt.textContent = it.available === false ? `[N/A] ${label}` : label;
            if (it.id === curVal) opt.selected = true;
            og.appendChild(opt);
          }
          sel.appendChild(og);
        }
        if (sel.value !== curVal && catalog.length > 0) sel.value = catalog[0].id;
      };
      fill(selA, selectedA);
      fill(selB, selectedB);
      selectedA = selA.value || selectedA;
      selectedB = selB.value || selectedB;
    }

    function renderList() {
      const catalog = getDebugCatalog();
      const q = searchQuery.trim().toLowerCase();
      listEl.textContent = '';
      const grouped = new Map();
      for (const item of catalog) {
        if (activeCat !== 'all' && item.category !== activeCat) continue;
        if (q) {
          const hay = `${item.id} ${item.labelZh || ''} ${item.labelEn || ''} ${item.archetype || ''} ${item.note || ''}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        const gKey = item.groupLabelZh || item.category || 'other';
        if (!grouped.has(gKey)) grouped.set(gKey, { zh: item.groupLabelZh || gKey, en: item.groupLabelEn || gKey, items: [] });
        grouped.get(gKey).items.push(item);
      }
      if (grouped.size === 0) {
        const emp = document.createElement('div');
        emp.className = 'gcp-dbg-empty';
        emp.textContent = L('无匹配动作', 'No matching actions');
        listEl.appendChild(emp);
        return;
      }
      for (const grp of grouped.values()) {
        const sec = document.createElement('div');
        sec.className = 'gcp-dbg-group';
        const gHead = document.createElement('div');
        gHead.className = 'gcp-dbg-ghead';
        const gTitle = L(grp.zh, grp.en).replace(/\s*\(\d+\)\s*$/, '');
        gHead.textContent = `${gTitle} (${grp.items.length})`;
        sec.appendChild(gHead);
        for (const it of grp.items) {
          const row = document.createElement('div');
          row.className = 'gcp-dbg-row' + (it.available === false ? ' is-unavail' : '');
          const playBtn = document.createElement('button');
          playBtn.type = 'button';
          playBtn.className = 'gcp-dbg-row-play';
          playBtn.title = it.note || it.id;
          const dot = document.createElement('span');
          dot.className = 'gcp-dbg-dot' + (it.available === false ? ' is-off' : '');
          const nameWrap = document.createElement('span');
          nameWrap.className = 'gcp-dbg-row-name';
          nameWrap.textContent = L(it.labelZh || it.id, it.labelEn || it.id);
          const idTag = document.createElement('span');
          idTag.className = 'gcp-dbg-row-id';
          idTag.textContent = it.archetype || it.id.split(':')[1] || it.id;
          playBtn.append(dot, nameWrap, idTag);
          playBtn.addEventListener('click', () => {
            if (ctx.playDebugAction) ctx.playDebugAction(it.id);
            refreshTelemetry();
          });

          const btnA = document.createElement('button');
          btnA.type = 'button';
          btnA.className = 'gcp-dbg-ab-btn' + (selectedA === it.id ? ' is-a' : '');
          btnA.textContent = 'A';
          btnA.title = L('设为起点 A', 'Assign as From (A)');
          btnA.addEventListener('click', (e) => {
            e.stopPropagation();
            selectedA = it.id;
            selA.value = it.id;
            renderList();
          });

          const btnB = document.createElement('button');
          btnB.type = 'button';
          btnB.className = 'gcp-dbg-ab-btn' + (selectedB === it.id ? ' is-b' : '');
          btnB.textContent = 'B';
          btnB.title = L('设为终点 B', 'Assign as To (B)');
          btnB.addEventListener('click', (e) => {
            e.stopPropagation();
            selectedB = it.id;
            selB.value = it.id;
            renderList();
          });

          row.append(playBtn, btnA, btnB);
          sec.appendChild(row);
        }
        listEl.appendChild(sec);
      }
    }

    function clampPanelPos(left, top) {
      const vw = root.innerWidth || 1280;
      const vh = root.innerHeight || 800;
      const w = panelEl.offsetWidth || 360;
      const h = panelEl.offsetHeight || 480;
      return [
        Math.round(ctx.clamp(left, 8, Math.max(8, vw - w - 8))),
        Math.round(ctx.clamp(top, 8, Math.max(8, vh - h - 8))),
      ];
    }

    function applyPanelPos() {
      const vw = root.innerWidth || 1280;
      const vh = root.innerHeight || 800;
      const w = panelEl.offsetWidth || 368;
      const h = panelEl.offsetHeight || 560;
      let defLeft = vw >= 900 ? Math.max(16, vw - w - 310) : 16;
      const stageRect = ctx.stageWrap && typeof ctx.stageWrap.getBoundingClientRect === 'function'
        ? ctx.stageWrap.getBoundingClientRect()
        : null;
      if (stageRect && stageRect.width > 20) {
        if (stageRect.left - w - 16 >= 8) defLeft = stageRect.left - w - 16;
        else if (stageRect.right + 16 + w <= vw - 8) defLeft = stageRect.right + 16;
      }
      const [l, t] = customPos
        ? clampPanelPos(customPos[0], customPos[1])
        : clampPanelPos(defLeft, Math.max(16, Math.min(vh - h - 16, 48)));
      panelEl.style.left = `${l}px`;
      panelEl.style.top = `${t}px`;
      panelEl.style.right = 'auto';
      panelEl.style.bottom = 'auto';
    }

    function refreshTelemetry() {
      if (!isOpen || disposed || document.hidden || !ctx.getDebugTelemetry) return;
      const curLoc = getLoc();
      if (curLoc !== lastRenderedLocale) {
        lastRenderedLocale = curLoc;
        syncStaticLabels();
        populateDropdowns();
        syncControlHighlights();
        renderList();
      }
      const tel = ctx.getDebugTelemetry();
      outfitBadge.textContent = tel.outfit || 'starry-dress';
      stMetaEl.textContent = `${tel.framing || 'full'} · ${tel.activeAction || 'idle'}`;
      const phase = tel.transitionPhase || 'idle';
      stPhaseEl.textContent = phase;
      stPhaseEl.dataset.phase = phase;
      const fromTxt = tel.fromId || '-';
      const toTxt = tel.toId || '-';
      stTransEl.textContent = `${fromTxt} → ${toTxt}`;
      stScaleEl.textContent = `${Number(tel.timeScale || 1)}×`;
      const pct = Math.round(ctx.clamp(Number(tel.progress) || 0, 0, 1) * 100);
      progFill.style.width = `${pct}%`;
    }

    function startTelemetryLoop() {
      if (telTimer) return;
      telTimer = setInterval(refreshTelemetry, 66);
    }
    function stopTelemetryLoop() {
      if (telTimer) { clearInterval(telTimer); telTimer = 0; }
    }

    function playPair(fromId, toId, dwellMs, speed) {
      selectedA = fromId || selectedA;
      selectedB = toId || selectedB;
      if (Number.isFinite(Number(dwellMs))) selectedDwellMs = Math.max(100, Math.min(5000, Math.round(Number(dwellMs))));
      selA.value = selectedA;
      selB.value = selectedB;
      lastPair = { from: selectedA, to: selectedB, dwellMs: selectedDwellMs };
      if (Number.isFinite(Number(speed)) && ctx.setDebugTimeScale) ctx.setDebugTimeScale(Number(speed));
      syncControlHighlights();
      if (ctx.playDebugTransition) ctx.playDebugTransition(selectedA, selectedB, selectedDwellMs);
      refreshTelemetry();
      renderList();
    }

    function open() {
      if (disposed || !ctx.isOwnerMachine || ctx.isOwnerMachine() !== true) return false;
      let ae = document.activeElement;
      while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement;
      lastFocusEl = ae || null;
      isOpen = true;
      lastRenderedLocale = getLoc();
      syncStaticLabels();
      populateDropdowns();
      syncControlHighlights();
      renderList();
      panelEl.classList.add('is-on');
      applyPanelPos();
      refreshTelemetry();
      startTelemetryLoop();
      try { closeBtn.focus(); } catch (_err) {}
      return true;
    }

    function close() {
      const wasOpen = isOpen;
      isOpen = false;
      panelEl.classList.remove('is-on');
      stopTelemetryLoop();
      if (ctx.resetDebugPreview) ctx.resetDebugPreview();
      if (wasOpen && lastFocusEl && lastFocusEl.isConnected && typeof lastFocusEl.focus === 'function') {
        try { lastFocusEl.focus(); } catch (_err) {}
      }
      lastFocusEl = null;
      return false;
    }

    function toggle() {
      return isOpen ? close() : open();
    }

    function handleServerMessage(msg) {
      if (!msg || !ctx.isOwnerMachine || ctx.isOwnerMachine() !== true) return false;
      if (msg.type === 'debug_transition') {
        const fromId = String(msg.from || selectedA);
        const toId = String(msg.to || selectedB);
        const dwellMs = Number(msg.dwellMs) || selectedDwellMs;
        const speed = Number(msg.speed);
        if (!isOpen) open();
        playPair(fromId, toId, dwellMs, Number.isFinite(speed) && speed > 0 ? speed : undefined);
        return true;
      }
      if (msg.type === 'debug_reset') {
        if (ctx.resetDebugPreview) ctx.resetDebugPreview();
        syncControlHighlights();
        refreshTelemetry();
        return true;
      }
      return false;
    }

    // Events
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); close(); });
    selA.addEventListener('change', () => { selectedA = selA.value; renderList(); });
    selB.addEventListener('change', () => { selectedB = selB.value; renderList(); });
    swapMiniBtn.addEventListener('click', () => {
      const tmp = selectedA; selectedA = selectedB; selectedB = tmp;
      selA.value = selectedA; selB.value = selectedB;
      renderList();
    });
    playABBtn.addEventListener('click', () => playPair(selectedA, selectedB, selectedDwellMs));
    replayBtn.addEventListener('click', () => {
      const p = lastPair || { from: selectedA, to: selectedB, dwellMs: selectedDwellMs };
      playPair(p.from, p.to, p.dwellMs);
    });
    resetBtn.addEventListener('click', () => {
      if (ctx.resetDebugPreview) ctx.resetDebugPreview();
      syncControlHighlights();
      refreshTelemetry();
    });
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value || '';
      renderList();
    });
    panelEl.addEventListener('mousedown', (e) => e.stopPropagation());
    panelEl.addEventListener('click', (e) => e.stopPropagation());
    panelEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(panelEl.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null || el.getClientRects?.().length > 0);
        if (!focusables.length) return;
        let cur = document.activeElement;
        while (cur && cur.shadowRoot && cur.shadowRoot.activeElement) cur = cur.shadowRoot.activeElement;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && (cur === first || !panelEl.contains(cur))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && cur === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    const onHeadDown = (e) => {
      if (e.target === closeBtn) return;
      const r = panelEl.getBoundingClientRect();
      dragState = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top };
      e.preventDefault();
    };
    const onWinMove = (e) => {
      if (!dragState) return;
      const [nl, nt] = clampPanelPos(dragState.ox + (e.clientX - dragState.sx), dragState.oy + (e.clientY - dragState.sy));
      customPos = [nl, nt];
      panelEl.style.left = `${nl}px`;
      panelEl.style.top = `${nt}px`;
    };
    const onWinUp = () => { dragState = null; };
    const onWinResize = () => { if (isOpen) applyPanelPos(); };
    headEl.addEventListener('mousedown', onHeadDown);
    root.addEventListener('mousemove', onWinMove, true);
    root.addEventListener('mouseup', onWinUp, true);
    root.addEventListener('resize', onWinResize);

    function dispose() {
      disposed = true;
      stopTelemetryLoop();
      if (ctx.resetDebugPreview) ctx.resetDebugPreview();
      headEl.removeEventListener('mousedown', onHeadDown);
      root.removeEventListener('mousemove', onWinMove, true);
      root.removeEventListener('mouseup', onWinUp, true);
      root.removeEventListener('resize', onWinResize);
      panelEl.remove();
    }

    return {
      isOpen: () => isOpen,
      toggle,
      open,
      close,
      refreshTelemetry,
      handleServerMessage,
      dispose,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
