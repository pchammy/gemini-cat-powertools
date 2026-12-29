(function initGeminiCat_createRoadmapUi(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createRoadmapUi = function createRoadmapUi(ctx) {
    const STATUS_ORDER = ['todo', 'doing', 'blocked', 'done'];
    const SOURCE_META = {
      public: { zh: '公开数据', en: 'Public' },
      field: { zh: '实地踩点', en: 'Field' },
      design: { zh: '设计/研发', en: 'Design' },
    };
    const STATUS_META = {
      todo: { zh: '待做', en: 'Todo', icon: '○' },
      doing: { zh: '进行中', en: 'Doing', icon: '◐' },
      blocked: { zh: '阻塞', en: 'Blocked', icon: '!' },
      done: { zh: '已完成', en: 'Done', icon: '✓' },
    };

    let data = { ok: true, roots: [], projects: [], updatedAtMs: 0 };
    let selectedProjectId = '';
    let statusFilter = 'all';
    let layerFilter = 'all';
    let collapsedLayers = new Set();
    let expandedItemIds = new Set();
    let editingItem = null; // null | { mode: 'add'|'edit', id?, title, layer, status, priority, dataSource, target, detail }
    let confirmDeleteId = '';
    let feedback = { text: '', kind: 'ok', until: 0 };
    let feedbackTimer = null;
    let loading = false;
    let mutationSeq = 0;

    function isEn() {
      return ctx.getLocale() === 'en';
    }

    function tr(zh, en) {
      return isEn() ? en : zh;
    }

    function apiHeaders(withJson = false) {
      const h = {};
      if (withJson) h['Content-Type'] = 'application/json';
      if (ctx.API_TOKEN) h['X-Sidecar-Token'] = ctx.API_TOKEN;
      return h;
    }

    function hasSidecar() {
      if (typeof ctx.hasApiBridge === 'function') return ctx.hasApiBridge();
      return Boolean(ctx.API_BASE && typeof fetch === 'function');
    }

    function showFeedback(text, kind = 'ok', ms = 2200) {
      feedback = { text: String(text || ''), kind, until: Date.now() + ms };
      if (feedbackTimer) clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => {
        if (Date.now() >= feedback.until) {
          feedback = { text: '', kind: 'ok', until: 0 };
          if (ctx.roadmapOpen) renderRoadmapPanel();
        }
      }, ms + 60);
      if (ctx.roadmapOpen) renderRoadmapPanel();
    }

    function getActiveProject() {
      const list = Array.isArray(data.projects) ? data.projects : [];
      if (list.length === 0) return null;
      return list.find((p) => p.projectId === selectedProjectId) || list[0];
    }

    function getMenuCountSuffix() {
      const p = getActiveProject();
      if (!p || !p.summary || !p.summary.total) return '';
      return ` (${p.summary.done}/${p.summary.total})`;
    }

    function applyRoadmapPayload(payload) {
      if (!payload || typeof payload !== 'object') return;
      const projects = Array.isArray(payload.projects) ? payload.projects : [];
      data = {
        ok: payload.ok !== false,
        roots: Array.isArray(payload.roots) ? payload.roots : [],
        projects,
        updatedAtMs: Number(payload.updatedAtMs) || Date.now(),
      };
      if (projects.length > 0 && !projects.some((p) => p.projectId === selectedProjectId)) {
        selectedProjectId = projects[0].projectId;
      } else if (projects.length === 0) {
        selectedProjectId = '';
      }
      if (ctx.roadmapOpen) renderRoadmapPanel();
    }

    async function callApi(path, body = null) {
      if (typeof ctx.apiFetch === 'function') {
        const res = await ctx.apiFetch(path, {
          method: body === null ? 'GET' : 'POST',
          body: body === null ? undefined : body,
        });
        if (!res) return null;
        const json = await res.json().catch((err) => { ctx.logSwallowed?.('roadmapJson', err); return null; });
        if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`);
        return json;
      }
      if (!ctx.API_BASE || typeof fetch !== 'function') return null;
      const opts = {
        method: body === null ? 'GET' : 'POST',
        headers: apiHeaders(body !== null),
      };
      if (body !== null) opts.body = JSON.stringify(body);
      const res = await fetch(`${ctx.API_BASE}${path}`, opts);
      const json = await res.json().catch((err) => { ctx.logSwallowed?.('roadmapJson', err); return null; });
      if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`);
      return json;
    }

    function hydrateRoadmaps(opts = {}) {
      if (!hasSidecar()) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const seqAtStart = mutationSeq;
      loading = Boolean(opts.showLoading);
      if (loading && ctx.roadmapOpen) renderRoadmapPanel();
      callApi('/api/roadmap')
        .then((json) => {
          loading = false;
          if (seqAtStart !== mutationSeq) return;
          if (json && Array.isArray(json.projects)) applyRoadmapPayload(json);
          else if (ctx.roadmapOpen) renderRoadmapPanel();
        })
        .catch((err) => {
          loading = false;
          ctx.logSwallowed?.('hydrateRoadmaps', err);
          if (opts.showLoading) showFeedback(tr('无法连接 Sidecar 服务', 'Sidecar offline'), 'err');
        });
    }

    function runMutation(apiPath, body, wsType, successMsg) {
      mutationSeq += 1;
      confirmDeleteId = '';
      if (hasSidecar()) {
        callApi(apiPath, body)
          .then((json) => {
            if (json && Array.isArray(json.projects)) applyRoadmapPayload(json);
            if (successMsg) showFeedback(successMsg, 'ok');
          })
          .catch((err) => {
            showFeedback(err?.message || tr('保存失败', 'Save failed'), 'err', 3000);
          });
      } else {
        ctx.postToHost({ type: wsType, ...body });
        if (successMsg) showFeedback(successMsg, 'ok');
      }
    }

    function setRoadmapOpen(open) {
      const next = Boolean(open);
      ctx.roadmapOpen = next;
      if (next) {
        if (ctx.todoBubbleOpen) {
          ctx.todoBubbleOpen = false;
          ctx.renderTodoBubble();
        }
        hydrateRoadmaps({ showLoading: data.projects.length === 0 });
      }
      renderRoadmapPanel();
      if (typeof ctx.syncDialogFocus === 'function' && ctx.roadmapPanelEl) {
        ctx.syncDialogFocus(ctx.roadmapPanelEl, next);
      }
    }

    function toggleRoadmapPanel() {
      setRoadmapOpen(!ctx.roadmapOpen);
    }

    function nextCycleStatus(cur) {
      const idx = STATUS_ORDER.indexOf(cur);
      return STATUS_ORDER[(idx + 1) % STATUS_ORDER.length];
    }

    function layerLabel(layer) {
      if (!layer) return '';
      return isEn() ? (layer.labelEn || layer.label || layer.id) : (layer.label || layer.id);
    }

    function buildPrompt(item, proj) {
      if (item.prompt && !isEn()) return item.prompt;
      const pName = proj ? proj.project : '';
      const tgt = item.target ? ` (${item.target})` : '';
      if (isEn()) {
        return `Please implement this roadmap item for ${pName || 'the project'}: ${item.title}${tgt}.${item.detail ? ` Details: ${item.detail}` : ''}`;
      }
      return `请帮我推进 ${pName || '当前项目'} 功能清单中的这一项：${item.title}${tgt}。${item.detail ? `具体要求：${item.detail}` : ''}`;
    }

    function renderFormHtml(proj) {
      if (!editingItem || !proj) return '';
      const isEdit = editingItem.mode === 'edit';
      const layers = Array.isArray(proj.layers) ? proj.layers : [];
      const layerOpts = layers.map((l) =>
        `<option value="${ctx.escHtml(l.id)}"${editingItem.layer === l.id ? ' selected' : ''}>${ctx.escHtml(layerLabel(l))}</option>`,
      ).join('');
      const statusOpts = STATUS_ORDER.map((st) =>
        `<option value="${st}"${editingItem.status === st ? ' selected' : ''}>${ctx.escHtml(isEn() ? STATUS_META[st].en : STATUS_META[st].zh)}</option>`,
      ).join('');
      const prioOpts = [1, 2, 3].map((n) =>
        `<option value="${n}"${Number(editingItem.priority) === n ? ' selected' : ''}>P${n - 1}</option>`,
      ).join('');
      const srcOpts = ['', 'public', 'field', 'design'].map((s) => {
        const label = s ? (isEn() ? SOURCE_META[s].en : SOURCE_META[s].zh) : tr('无标签', 'None');
        return `<option value="${s}"${(editingItem.dataSource || '') === s ? ' selected' : ''}>${ctx.escHtml(label)}</option>`;
      }).join('');
      return (
        `<div class="gcp-rm-form">` +
          `<div class="gcp-rm-form-title">${ctx.escHtml(isEdit ? tr('编辑功能项', 'Edit Item') : tr('新增功能项', 'New Feature Item'))}</div>` +
          `<input type="text" class="gcp-rm-input" id="gcp-rm-f-title" placeholder="${ctx.escHtml(tr('功能标题（必填）', 'Title (required)'))}" value="${ctx.escHtml(editingItem.title || '')}" maxlength="80" />` +
          `<div class="gcp-rm-form-grid">` +
            `<select class="gcp-rm-select" id="gcp-rm-f-layer">${layerOpts}</select>` +
            `<select class="gcp-rm-select" id="gcp-rm-f-status">${statusOpts}</select>` +
            `<select class="gcp-rm-select" id="gcp-rm-f-prio">${prioOpts}</select>` +
            `<select class="gcp-rm-select" id="gcp-rm-f-source">${srcOpts}</select>` +
          `</div>` +
          `<input type="text" class="gcp-rm-input" id="gcp-rm-f-target" placeholder="${ctx.escHtml(tr('关联路径/模块（可选，如 src/ui/map/）', 'Target path (optional)'))}" value="${ctx.escHtml(editingItem.target || '')}" maxlength="64" />` +
          `<textarea class="gcp-rm-textarea" id="gcp-rm-f-detail" rows="2" placeholder="${ctx.escHtml(tr('验收标准或备注（可选）', 'Details / acceptance criteria'))}" maxlength="400">${ctx.escHtml(editingItem.detail || '')}</textarea>` +
          `<div class="gcp-rm-form-actions">` +
            `<button type="button" class="gcp-rm-btn" id="gcp-rm-f-cancel">${ctx.escHtml(tr('取消', 'Cancel'))}</button>` +
            `<button type="button" class="gcp-rm-btn is-primary" id="gcp-rm-f-save">${ctx.escHtml(tr('保存', 'Save'))}</button>` +
          `</div>` +
        `</div>`
      );
    }

    function renderRoadmapPanel() {
      const el = ctx.roadmapPanelEl;
      if (!el) return;
      const isStageVisible = !ctx.sim?.asleepInCorner && ctx.state.framing !== 'capsule' && !ctx.state.squeezed;
      const show = Boolean(isStageVisible && ctx.roadmapOpen);
      el.classList.toggle('is-on', show);
      if (!show) {
        ctx.positionFloatingOverlays();
        return;
      }

      const proj = getActiveProject();
      const todoCount = Array.isArray(ctx.state.incompleteTasks) ? ctx.state.incompleteTasks.length : 0;
      const sum = proj?.summary || { total: 0, todo: 0, doing: 0, blocked: 0, done: 0, pct: 0, byLayer: {} };
      const nowMs = Date.now();
      const hasFb = Boolean(feedback.text && nowMs < feedback.until);

      const tabsHtml =
        `<div class="gcp-rm-tabs">` +
          `<button type="button" class="gcp-rm-tab" id="gcp-rm-tab-todo">${ctx.escHtml(tr(`待改 (${todoCount})`, `Fixes (${todoCount})`))}</button>` +
          `<button type="button" class="gcp-rm-tab is-on">${ctx.escHtml(tr(`清单 (${sum.done}/${sum.total})`, `Roadmap (${sum.done}/${sum.total})`))}</button>` +
        `</div>`;

      const headHtml =
        `<div class="gcp-rm-head">` +
          `<div class="gcp-rm-title">${ctx.escHtml(tr('项目功能清单', 'Project Roadmap'))}</div>` +
          `<div class="gcp-rm-head-btns">` +
            `<button type="button" class="gcp-rm-icon-btn" id="gcp-rm-refresh" title="${ctx.escHtml(tr('刷新清单', 'Refresh'))}">↻</button>` +
            `<button type="button" class="gcp-rm-icon-btn" id="gcp-rm-close" title="${ctx.escHtml(tr('关闭', 'Close'))}">×</button>` +
          `</div>` +
        `</div>` +
        tabsHtml;

      let bodyHtml = '';
      if (!proj) {
        bodyHtml =
          `<div class="gcp-rm-empty">` +
            `<div class="gcp-rm-empty-title">${ctx.escHtml(loading ? tr('正在扫描项目清单…', 'Scanning roadmaps…') : tr('暂未发现 .feature-roadmap.json', 'No .feature-roadmap.json found'))}</div>` +
            `<div class="gcp-rm-empty-hint">${ctx.escHtml(tr('输入工作区或项目绝对路径即可注册并自动扫描：', 'Register a workspace or project directory to scan:'))}</div>` +
            `<div class="gcp-rm-reg-row">` +
              `<input type="text" class="gcp-rm-input" id="gcp-rm-reg-path" placeholder="${ctx.escHtml(tr('例如 d:\\claude vibe coding', 'e.g. D:\\projects'))}" />` +
              `<button type="button" class="gcp-rm-btn is-primary" id="gcp-rm-reg-btn">${ctx.escHtml(tr('注册', 'Add'))}</button>` +
            `</div>` +
          `</div>`;
      } else {
        const projOpts = data.projects.map((p) => {
          const ps = p.summary || { done: 0, total: 0 };
          const label = `${isEn() ? (p.nameEn || p.name) : p.name} (${ps.done}/${ps.total})`;
          return `<option value="${ctx.escHtml(p.projectId)}"${p.projectId === proj.projectId ? ' selected' : ''}>${ctx.escHtml(label)}</option>`;
        }).join('');
        const metaLines = [
          proj.storyline ? `<div class="gcp-rm-meta-line">${ctx.escHtml(proj.storyline)}</div>` : '',
          proj.uiDirection ? `<div class="gcp-rm-meta-line">${ctx.escHtml(proj.uiDirection)}</div>` : '',
        ].join('');
        const safePct = Math.max(0, Math.min(100, Number(sum.pct) || 0));
        const progressHtml =
          `<div class="gcp-rm-proj-bar">` +
            (data.projects.length > 1
              ? `<select class="gcp-rm-select gcp-rm-proj-sel" id="gcp-rm-proj-sel">${projOpts}</select>`
              : `<span class="gcp-rm-proj-name" title="${ctx.escHtml(proj.dirPath || '')}">${ctx.escHtml(isEn() ? (proj.nameEn || proj.name) : proj.name)}</span>`) +
            `<span class="gcp-rm-pct">${Math.max(0, Number(sum.done) || 0)}/${Math.max(0, Number(sum.total) || 0)} · ${safePct}%</span>` +
          `</div>` +
          `<div class="gcp-rm-progress"><div class="gcp-rm-progress-fill" style="width:${safePct}%"></div></div>` +
          metaLines;

        const statusCounts = { all: sum.total, todo: sum.todo, doing: sum.doing, blocked: sum.blocked, done: sum.done };
        const statusChips = ['all', 'todo', 'doing', 'blocked', 'done'].map((st) => {
          const label = st === 'all' ? tr('全部', 'All') : (isEn() ? STATUS_META[st].en : STATUS_META[st].zh);
          return `<button type="button" class="gcp-rm-chip${statusFilter === st ? ' is-on' : ''}" data-rm-status="${st}">${ctx.escHtml(label)} ${statusCounts[st]}</button>`;
        }).join('');

        const layers = Array.isArray(proj.layers) ? proj.layers : [];
        const layerChips = [
          `<button type="button" class="gcp-rm-chip is-layer${layerFilter === 'all' ? ' is-on' : ''}" data-rm-layer="all">${ctx.escHtml(tr('全部层', 'All layers'))}</button>`,
          ...layers.map((l) => `<button type="button" class="gcp-rm-chip is-layer${layerFilter === l.id ? ' is-on' : ''}" data-rm-layer="${ctx.escHtml(l.id)}">${ctx.escHtml(layerLabel(l))}</button>`),
        ].join('');

        const filteredItems = (proj.items || []).filter((it) => {
          if (statusFilter !== 'all' && it.status !== statusFilter) return false;
          if (layerFilter !== 'all' && it.layer !== layerFilter) return false;
          return true;
        });

        const groupsHtml = layers
          .filter((l) => layerFilter === 'all' || layerFilter === l.id)
          .map((l) => {
            const gItems = filteredItems.filter((it) => it.layer === l.id);
            if (gItems.length === 0 && (statusFilter !== 'all' || layerFilter !== 'all')) return '';
            const ls = sum.byLayer?.[l.id] || { done: 0, total: 0, pct: 0 };
            const collapsed = collapsedLayers.has(l.id);
            const itemsHtml = collapsed ? '' : gItems.map((it) => {
              const sm = STATUS_META[it.status] || STATUS_META.todo;
              const isExp = expandedItemIds.has(it.id);
              const srcMeta = it.dataSource && SOURCE_META[it.dataSource];
              const isDelConfirm = confirmDeleteId === it.id;
              const safePrio = Math.max(1, Math.min(3, Math.round(Number(it.priority) || 2)));
              return (
                `<div class="gcp-rm-item${it.status === 'done' ? ' is-done' : ''}${isExp ? ' is-exp' : ''}" data-st="${ctx.escHtml(it.status)}">` +
                  `<button type="button" class="gcp-rm-chk" data-rm-toggle="${ctx.escHtml(it.id)}" title="${ctx.escHtml(tr('切换已完成', 'Toggle done'))}">${it.status === 'done' ? '✓' : ''}</button>` +
                  `<div class="gcp-rm-ibody" data-rm-exp="${ctx.escHtml(it.id)}">` +
                    `<div class="gcp-rm-imeta">` +
                      `<button type="button" class="gcp-rm-st" data-st="${ctx.escHtml(it.status)}" data-rm-cycle="${ctx.escHtml(it.id)}" title="${ctx.escHtml(tr('点击切换状态', 'Cycle status'))}">${sm.icon} ${ctx.escHtml(isEn() ? sm.en : sm.zh)}</button>` +
                      `<span class="gcp-rm-prio" data-p="${safePrio}">P${safePrio - 1}</span>` +
                      (srcMeta ? `<span class="gcp-rm-src" data-src="${ctx.escHtml(it.dataSource)}">${ctx.escHtml(isEn() ? srcMeta.en : srcMeta.zh)}</span>` : '') +
                      (it.target ? `<span class="gcp-rm-target" title="${ctx.escHtml(it.target)}">${ctx.escHtml(it.target)}</span>` : '') +
                    `</div>` +
                    `<div class="gcp-rm-ititle">${ctx.escHtml(it.title)}</div>` +
                    (it.detail ? `<div class="gcp-rm-idetail">${ctx.escHtml(it.detail)}</div>` : '') +
                  `</div>` +
                  `<div class="gcp-rm-iacts">` +
                    `<button type="button" class="gcp-rm-mini is-fill" data-rm-fill="${ctx.escHtml(it.id)}" title="${ctx.escHtml(tr('填入对话框让 Agent 实现', 'Fill prompt into chat'))}">${ctx.escHtml(tr('填入', 'Fill'))}</button>` +
                    `<button type="button" class="gcp-rm-mini" data-rm-edit="${ctx.escHtml(it.id)}" title="${ctx.escHtml(tr('编辑', 'Edit'))}">${ctx.escHtml(tr('改', 'Edit'))}</button>` +
                    `<button type="button" class="gcp-rm-mini${isDelConfirm ? ' is-danger' : ''}" data-rm-del="${ctx.escHtml(it.id)}" title="${ctx.escHtml(tr('删除', 'Delete'))}">${ctx.escHtml(isDelConfirm ? tr('确认', 'Sure?') : tr('删', 'Del'))}</button>` +
                  `</div>` +
                `</div>`
              );
            }).join('');
            return (
              `<div class="gcp-rm-group">` +
                `<button type="button" class="gcp-rm-ghead" data-rm-fold="${ctx.escHtml(l.id)}">` +
                  `<span class="gcp-rm-gcaret">${collapsed ? '▸' : '▾'}</span>` +
                  `<span class="gcp-rm-glabel">${ctx.escHtml(layerLabel(l))}</span>` +
                  `<span class="gcp-rm-gbadge">${ls.done}/${ls.total}</span>` +
                `</button>` +
                `<div class="gcp-rm-gitems">${itemsHtml || (collapsed ? '' : `<div class="gcp-rm-gempty">${ctx.escHtml(tr('本层暂无匹配项', 'No items here'))}</div>`)}</div>` +
              `</div>`
            );
          }).join('');

        bodyHtml =
          progressHtml +
          `<div class="gcp-rm-filters">${statusChips}</div>` +
          `<div class="gcp-rm-filters">${layerChips}</div>` +
          `<div class="gcp-rm-list">${renderFormHtml(proj)}${groupsHtml || `<div class="gcp-rm-gempty">${ctx.escHtml(tr('当前筛选下没有功能项', 'No matching items'))}</div>`}</div>`;
      }

      const fbKind = feedback.kind === 'err' ? 'err' : 'ok';
      const footHtml = proj
        ? `<div class="gcp-rm-foot">` +
            `<button type="button" class="gcp-rm-btn is-primary" id="gcp-rm-add">${ctx.escHtml(tr('+ 新增功能', '+ Add Item'))}</button>` +
            `<button type="button" class="gcp-rm-btn" id="gcp-rm-export">${ctx.escHtml(tr('导出 MD', 'Export MD'))}</button>` +
            `<span class="gcp-rm-fb${hasFb ? ` is-${fbKind}` : ''}">${ctx.escHtml(hasFb ? feedback.text : '')}</span>` +
          `</div>`
        : (hasFb ? `<div class="gcp-rm-foot"><span class="gcp-rm-fb is-${fbKind}">${ctx.escHtml(feedback.text)}</span></div>` : '');

      el.innerHTML = headHtml + bodyHtml + footHtml;
      bindEvents(el, proj);
      ctx.positionFloatingOverlays(true);
    }

    function bindEvents(el, proj) {
      el.querySelector('#gcp-rm-close')?.addEventListener('click', (e) => {
        e.stopPropagation();
        setRoadmapOpen(false);
      });
      el.querySelector('#gcp-rm-refresh')?.addEventListener('click', (e) => {
        e.stopPropagation();
        hydrateRoadmaps({ showLoading: true });
        showFeedback(tr('已刷新', 'Refreshed'), 'ok', 1200);
      });
      el.querySelector('#gcp-rm-tab-todo')?.addEventListener('click', (e) => {
        e.stopPropagation();
        setRoadmapOpen(false);
        if (ctx.state.incompleteTasks.length > 0) {
          ctx.todoBubbleOpen = true;
          ctx.renderTodoBubble();
        } else {
          ctx.setWhisper(tr('当前没有待改的临时任务喵 ✨', 'No pending fixes right now nya ✨'), 2.6, 'happy');
        }
      });
      el.querySelector('#gcp-rm-reg-btn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const inp = el.querySelector('#gcp-rm-reg-path');
        const dirPath = String(inp?.value || '').trim();
        if (!dirPath) return;
        runMutation('/api/roadmap/register', { path: dirPath }, 'roadmap.register', tr('已注册目录', 'Directory added'));
      });
      if (!proj) return;

      el.querySelector('#gcp-rm-proj-sel')?.addEventListener('change', (e) => {
        selectedProjectId = e.target.value;
        editingItem = null;
        confirmDeleteId = '';
        renderRoadmapPanel();
      });
      for (const btn of el.querySelectorAll('[data-rm-status]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          statusFilter = btn.getAttribute('data-rm-status') || 'all';
          renderRoadmapPanel();
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-layer]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          layerFilter = btn.getAttribute('data-rm-layer') || 'all';
          renderRoadmapPanel();
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-fold]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lid = btn.getAttribute('data-rm-fold');
          if (!lid) return;
          if (collapsedLayers.has(lid)) collapsedLayers.delete(lid);
          else collapsedLayers.add(lid);
          renderRoadmapPanel();
        });
      }
      for (const body of el.querySelectorAll('[data-rm-exp]')) {
        body.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          e.stopPropagation();
          const id = body.getAttribute('data-rm-exp');
          if (!id) return;
          if (expandedItemIds.has(id)) expandedItemIds.delete(id);
          else expandedItemIds.add(id);
          renderRoadmapPanel();
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-toggle]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-rm-toggle');
          const it = (proj.items || []).find((x) => x.id === id);
          if (!it) return;
          const nextSt = it.status === 'done' ? 'todo' : 'done';
          runMutation(
            '/api/roadmap/item/status',
            { projectId: proj.projectId, id, status: nextSt },
            'roadmap.status',
            nextSt === 'done' ? tr('已完成 ✓', 'Done ✓') : tr('已重置为待做', 'Marked todo'),
          );
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-cycle]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-rm-cycle');
          const it = (proj.items || []).find((x) => x.id === id);
          if (!it) return;
          const nextSt = nextCycleStatus(it.status);
          runMutation(
            '/api/roadmap/item/status',
            { projectId: proj.projectId, id, status: nextSt },
            'roadmap.status',
            `${isEn() ? STATUS_META[nextSt].en : STATUS_META[nextSt].zh}`,
          );
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-fill]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-rm-fill');
          const it = (proj.items || []).find((x) => x.id === id);
          if (!it) return;
          const prompt = buildPrompt(it, proj);
          if (typeof ctx.insertPromptIntoComposer === 'function') {
            ctx.insertPromptIntoComposer(prompt, `rm-${it.id}`, {
              doneKey: 'todoSentDone',
              copiedKey: 'todoCopiedDone',
            });
          }
          showFeedback(tr('已填入对话框', 'Filled into chat'), 'ok', 1800);
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-edit]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-rm-edit');
          const it = (proj.items || []).find((x) => x.id === id);
          if (!it) return;
          editingItem = { mode: 'edit', ...it };
          renderRoadmapPanel();
        });
      }
      for (const btn of el.querySelectorAll('[data-rm-del]')) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const id = btn.getAttribute('data-rm-del');
          if (!id) return;
          if (confirmDeleteId !== id) {
            confirmDeleteId = id;
            renderRoadmapPanel();
            return;
          }
          runMutation(
            '/api/roadmap/item/delete',
            { projectId: proj.projectId, id },
            'roadmap.delete',
            tr('已删除', 'Deleted'),
          );
        });
      }
      el.querySelector('#gcp-rm-add')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const defLayer = layerFilter !== 'all' ? layerFilter : (proj.layers?.[0]?.id || 'feature');
        editingItem = { mode: 'add', title: '', layer: defLayer, status: 'todo', priority: 1, dataSource: 'design', target: '', detail: '' };
        renderRoadmapPanel();
      });
      el.querySelector('#gcp-rm-f-cancel')?.addEventListener('click', (e) => {
        e.stopPropagation();
        editingItem = null;
        renderRoadmapPanel();
      });
      el.querySelector('#gcp-rm-f-save')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const title = String(el.querySelector('#gcp-rm-f-title')?.value || '').trim();
        if (!title) {
          showFeedback(tr('请填写功能标题', 'Title is required'), 'err');
          return;
        }
        const item = {
          ...(editingItem?.mode === 'edit' && editingItem.id ? { id: editingItem.id } : {}),
          title,
          layer: el.querySelector('#gcp-rm-f-layer')?.value || 'feature',
          status: el.querySelector('#gcp-rm-f-status')?.value || 'todo',
          priority: Number(el.querySelector('#gcp-rm-f-prio')?.value) || 2,
          dataSource: el.querySelector('#gcp-rm-f-source')?.value || '',
          target: String(el.querySelector('#gcp-rm-f-target')?.value || '').trim(),
          detail: String(el.querySelector('#gcp-rm-f-detail')?.value || '').trim(),
        };
        editingItem = null;
        runMutation(
          '/api/roadmap/item/upsert',
          { projectId: proj.projectId, item },
          'roadmap.upsert',
          tr('已保存', 'Saved'),
        );
      });
      el.querySelector('#gcp-rm-export')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (hasSidecar()) {
          callApi('/api/roadmap/export-md', { projectId: proj.projectId })
            .then((json) => showFeedback(tr(`已导出 ${json?.filename || 'ROADMAP.md'}`, `Exported ${json?.filename || 'ROADMAP.md'}`), 'ok'))
            .catch((err) => showFeedback(err?.message || tr('导出失败', 'Export failed'), 'err'));
        } else {
          ctx.postToHost({ type: 'roadmap.exportMd', projectId: proj.projectId });
          showFeedback(tr('已请求导出 ROADMAP.md', 'Export requested'), 'ok');
        }
      });
    }

    return {
      applyRoadmapPayload,
      getActiveProject,
      getMenuCountSuffix,
      hydrateRoadmaps,
      renderRoadmapPanel,
      setRoadmapOpen,
      toggleRoadmapPanel,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
