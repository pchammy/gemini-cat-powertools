(function initGeminiCat_createPrismMenu(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});

  const PRISM_CSS = `
    .gcp-prism{position:fixed;z-index:2147483004;width:min(388px,calc(100vw - 16px));max-height:min(620px,calc(100vh - 20px));box-sizing:border-box;display:none;flex-direction:column;border-radius:20px;background:rgba(255,255,255,.88);border:1px solid rgba(255,255,255,.92);color:#0f172a;box-shadow:0 22px 54px rgba(15,23,42,.22),0 4px 12px rgba(15,23,42,.08),0 0 0 0.5px rgba(15,23,42,.10),inset 0 1.5px 0 rgba(255,255,255,.98);backdrop-filter:blur(26px) saturate(190%);-webkit-backdrop-filter:blur(26px) saturate(190%);overflow:hidden;pointer-events:auto;font-family:"Microsoft YaHei UI","PingFang SC","Segoe UI",system-ui,sans-serif;user-select:none;-webkit-user-select:none}
    .gcp-prism.is-open{display:flex}
    .gcp-pm-head{display:flex;align-items:center;gap:7px;padding:10px 12px 9px;border-bottom:1px solid rgba(15,23,42,.07);flex-shrink:0}
    .gcp-pm-brand{display:inline-flex;align-items:center;gap:6px;font-size:13.5px;font-weight:800;color:#b45309;letter-spacing:-.1px;white-space:nowrap}
    .gcp-pm-dot{width:10px;height:10px;border-radius:999px;background:linear-gradient(135deg,#e06d53,#8b5cf6);box-shadow:0 0 0 2px rgba(224,109,83,.18);flex-shrink:0}
    .gcp-pm-state{appearance:none;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;border:1px solid rgba(15,23,42,.10);background:rgba(255,255,255,.78);color:#334155;font-size:11px;font-weight:700;cursor:default;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:132px;font-family:inherit}
    .gcp-pm-state.is-live{cursor:pointer}
    .gcp-pm-state-dot{width:6px;height:6px;border-radius:999px;background:#10b981;flex-shrink:0}
    .gcp-pm-state[data-st="thinking"] .gcp-pm-state-dot{background:#6366f1}
    .gcp-pm-state[data-st="running_tool"] .gcp-pm-state-dot{background:#0284c7}
    .gcp-pm-state[data-st="waiting_approval"] .gcp-pm-state-dot{background:#d97706}
    .gcp-pm-state[data-st="error"] .gcp-pm-state-dot{background:#e11d48}
    .gcp-pm-head-acts{display:inline-flex;align-items:center;gap:3px;margin-left:auto;flex-shrink:0}
    .gcp-pm-ico{appearance:none;min-width:25px;height:25px;padding:0 5px;border-radius:8px;border:1px solid transparent;background:transparent;color:#475569;font-size:11.5px;font-weight:800;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;font-family:inherit;transition:background 120ms ease,color 120ms ease,border-color 120ms ease}
    .gcp-pm-ico:hover{background:rgba(15,23,42,.07);color:#0f172a}
    .gcp-pm-ico.is-on{background:rgba(15,23,42,.10);border-color:rgba(15,23,42,.14);color:#0f172a}
    .gcp-pm-ico.is-warn{background:rgba(254,243,199,.9);border-color:rgba(245,158,11,.45);color:#b45309}
    .gcp-pm-ico.is-dbg{background:rgba(238,242,255,.92);border-color:rgba(99,102,241,.35);color:#4338ca;font-size:11px;padding:0 6px}
    .gcp-pm-ico.is-dbg:hover{background:#4f46e5;color:#fff;border-color:#4f46e5}
    .gcp-pm-ico:focus-visible,.gcp-pm-seg-btn:focus-visible,.gcp-pm-tab:focus-visible,.gcp-pm-chip:focus-visible,.gcp-pm-tile:focus-visible,.gcp-pm-outfit:focus-visible{outline:2px solid #4f46e5;outline-offset:1px}

    .gcp-pm-rows{display:flex;flex-direction:column;gap:7px;padding:9px 12px 8px;flex-shrink:0}
    .gcp-pm-row{display:flex;align-items:center;gap:8px}
    .gcp-pm-row-lbl{width:42px;flex-shrink:0;font-size:11px;font-weight:800;letter-spacing:.6px;color:#64748b;text-transform:uppercase}
    .gcp-pm-seg{flex:1;min-width:0;display:flex;align-items:center;gap:2px;padding:2.5px;border-radius:11px;background:rgba(15,23,42,.055);border:1px solid rgba(15,23,42,.06)}
    .gcp-pm-seg-btn{appearance:none;flex:1;min-width:0;height:24px;padding:0 4px;border:none;border-radius:8.5px;background:transparent;color:#475569;font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;transition:background 130ms ease,color 130ms ease,box-shadow 130ms ease}
    .gcp-pm-seg-btn:hover{color:#0f172a;background:rgba(255,255,255,.52)}
    .gcp-pm-seg-btn.is-on{background:#ffffff;color:#0f172a;font-weight:700;box-shadow:0 1.5px 5px rgba(15,23,42,.12),0 0 0 0.5px rgba(15,23,42,.07)}

    .gcp-pm-tabs{display:flex;gap:3px;margin:0 12px 8px;padding:3px;border-radius:13px;background:rgba(15,23,42,.065);border:1px solid rgba(15,23,42,.06);flex-shrink:0}
    .gcp-pm-tab{appearance:none;flex:1;height:29px;padding:0 6px;border:none;border-radius:10px;background:transparent;color:#475569;font-size:11.5px;font-weight:700;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:inherit;transition:background 140ms ease,color 140ms ease,box-shadow 140ms ease}
    .gcp-pm-tab:hover{color:#0f172a}
    .gcp-pm-tab.is-on{background:#ffffff;color:#0f172a;box-shadow:0 2px 7px rgba(15,23,42,.11),0 0 0 0.5px rgba(15,23,42,.06)}

    .gcp-pm-filters{display:flex;flex-wrap:wrap;gap:4px;padding:0 12px 7px;flex-shrink:0}
    .gcp-pm-chip{appearance:none;height:23px;padding:0 9px;border-radius:999px;border:1px solid rgba(15,23,42,.10);background:rgba(255,255,255,.68);color:#475569;font-size:11px;font-weight:600;cursor:pointer;font-family:inherit;white-space:nowrap;transition:background 120ms ease,color 120ms ease,border-color 120ms ease}
    .gcp-pm-chip:hover{background:rgba(255,255,255,.94);color:#0f172a}
    .gcp-pm-chip.is-on{background:#0f172a;border-color:#0f172a;color:#ffffff}

    .gcp-pm-body{flex:1 1 auto;min-height:120px;overflow-y:auto;padding:2px 12px 11px;display:flex;flex-direction:column;gap:9px}
    .gcp-pm-body::-webkit-scrollbar{width:5px}
    .gcp-pm-body::-webkit-scrollbar-track{background:transparent}
    .gcp-pm-body::-webkit-scrollbar-thumb{background:rgba(100,116,139,.34);border-radius:999px}

    .gcp-pm-sec-lbl{font-size:11px;font-weight:700;color:#64748b;margin:1px 2px -4px;display:flex;align-items:center;justify-content:space-between}
    .gcp-pm-outfits{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    .gcp-pm-outfit{appearance:none;position:relative;display:flex;flex-direction:column;align-items:center;gap:4px;padding:7px 7px 6px;border-radius:14px;border:1.5px solid rgba(15,23,42,.08);background:rgba(255,255,255,.80);cursor:pointer;color:#0f172a;font-family:inherit;transition:transform 130ms ease,border-color 130ms ease,box-shadow 130ms ease}
    .gcp-pm-outfit:hover{transform:translateY(-1px);border-color:rgba(99,102,241,.45);box-shadow:0 6px 16px rgba(15,23,42,.10)}
    .gcp-pm-outfit.is-on{border-color:#d95d43;background:rgba(255,250,248,.96);box-shadow:0 6px 18px rgba(217,93,67,.16)}
    .gcp-pm-outfit img{width:100%;height:96px;object-fit:contain;border-radius:9px;background:linear-gradient(180deg,rgba(241,245,249,.6),rgba(238,242,255,.35));pointer-events:none}
    .gcp-pm-outfit-name{font-size:11.5px;font-weight:700;color:#0f172a;line-height:1.2}
    .gcp-pm-chk-dot{position:absolute;top:6px;left:6px;width:18px;height:18px;border-radius:999px;background:#d95d43;color:#fff;font-size:11px;font-weight:900;display:none;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(217,93,67,.35)}
    .gcp-pm-outfit.is-on .gcp-pm-chk-dot{display:inline-flex}

    .gcp-pm-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}
    .gcp-pm-grid.is-2{grid-template-columns:repeat(2,minmax(0,1fr))}
    .gcp-pm-grid.is-4{grid-template-columns:repeat(4,minmax(0,1fr))}
    .gcp-pm-tile{appearance:none;position:relative;display:flex;align-items:center;justify-content:space-between;gap:4px;min-height:32px;padding:5px 8px;border-radius:11px;border:1px solid rgba(15,23,42,.08);background:rgba(255,255,255,.76);color:#1e293b;font-size:11px;font-weight:600;text-align:left;cursor:pointer;font-family:inherit;transition:background 120ms ease,border-color 120ms ease,box-shadow 120ms ease}
    .gcp-pm-tile:hover{background:rgba(255,255,255,.98);border-color:rgba(99,102,241,.38);box-shadow:0 3px 10px rgba(15,23,42,.07)}
    .gcp-pm-tile.is-on{background:rgba(238,242,255,.96);border-color:rgba(99,102,241,.68);color:#312e81;font-weight:700}
    .gcp-pm-tile.is-accent{background:linear-gradient(135deg,rgba(254,242,242,.92),rgba(255,247,237,.92));border-color:rgba(217,93,67,.35);color:#9a3412}
    .gcp-pm-tile-txt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-pm-tile-chk{width:15px;height:15px;border-radius:999px;background:transparent;color:transparent;font-size:11px;font-weight:900;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;border:1px solid rgba(15,23,42,.12)}
    .gcp-pm-tile.is-on .gcp-pm-tile-chk{background:#4f46e5;border-color:#4f46e5;color:#fff}

    .gcp-pm-usage{padding:9px 11px;border-radius:13px;background:rgba(255,255,255,.82);border:1px solid rgba(15,23,42,.08);display:flex;flex-direction:column;gap:6px}
    .gcp-pm-uhead{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
    .gcp-pm-utitle{font-size:11px;font-weight:800;color:#475569}
    .gcp-pm-uhero{font-family:Consolas,ui-monospace,monospace;font-size:13.5px;font-weight:800;color:#0f172a;font-variant-numeric:tabular-nums}
    .gcp-pm-umeta{font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-pm-ugrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
    .gcp-pm-ukv{padding:4px 6px;border-radius:8px;background:rgba(241,245,249,.78);display:flex;flex-direction:column;gap:1px}
    .gcp-pm-uk{font-size:11px;font-weight:600;color:#64748b}
    .gcp-pm-uv{font-family:Consolas,ui-monospace,monospace;font-size:11px;font-weight:800;color:#0f172a;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-pm-qbars{display:flex;flex-direction:column;gap:4px;margin-top:2px}
    .gcp-pm-qrow{display:flex;align-items:center;gap:6px;font-size:11px;color:#475569;font-variant-numeric:tabular-nums}
    .gcp-pm-qlbl{width:44px;flex-shrink:0;font-weight:700}
    .gcp-pm-qtrack{flex:1;height:5px;border-radius:999px;background:rgba(15,23,42,.08);overflow:hidden}
    .gcp-pm-qfill{height:100%;border-radius:999px;background:#0ea5e9}
    .gcp-pm-qval{width:38px;text-align:right;font-family:Consolas,ui-monospace,monospace;font-weight:700;color:#0f172a}

    .gcp-pm-note{font-size:11px;line-height:1.4;color:#64748b;padding:5px 8px;border-radius:9px;background:rgba(15,23,42,.035);border:1px dashed rgba(15,23,42,.12)}
    .gcp-pm-vol-row{display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:10px;background:rgba(255,255,255,.72);border:1px solid rgba(15,23,42,.08);font-size:11px;color:#334155}
    .gcp-pm-vol-row input[type="range"]{flex:1;min-width:0;accent-color:#6366f1;cursor:pointer}
    .gcp-pm-vol-val{width:34px;text-align:right;font-family:Consolas,ui-monospace,monospace;font-weight:700;font-variant-numeric:tabular-nums}
    :host([data-gcp-theme="dark"]) .gcp-pm-vol-row{background:rgba(30,41,59,.78);border-color:rgba(148,163,184,.22);color:#e2e8f0}
    .gcp-pm-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-top:1px solid rgba(15,23,42,.07);background:rgba(248,250,252,.65);font-size:11px;color:#475569;flex-shrink:0}
    .gcp-pm-foot-l{font-weight:700;color:#1e293b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .gcp-pm-foot-r{font-family:Consolas,ui-monospace,monospace;font-size:11px;color:#64748b;white-space:nowrap;flex-shrink:0}
    .gcp-pm-foot-btn{appearance:none;border:none;background:transparent;color:#4338ca;font-size:11px;font-weight:700;cursor:pointer;padding:1px 4px;border-radius:6px;font-family:inherit}
    .gcp-pm-foot-btn:hover{background:rgba(99,102,241,.12)}

    :host([data-gcp-theme="dark"]) .gcp-prism{background:rgba(22,26,42,.92);border-color:rgba(148,163,184,.24);color:#e2e8f0;box-shadow:0 24px 58px rgba(0,0,0,.55),0 0 0 0.5px rgba(165,180,252,.20),inset 0 1px 0 rgba(255,255,255,.10)}
    :host([data-gcp-theme="dark"]) .gcp-pm-head,:host([data-gcp-theme="dark"]) .gcp-pm-foot{border-color:rgba(148,163,184,.16)}
    :host([data-gcp-theme="dark"]) .gcp-pm-brand{color:#fbbf24}
    :host([data-gcp-theme="dark"]) .gcp-pm-state{background:rgba(30,41,59,.88);border-color:rgba(148,163,184,.25);color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-pm-ico{color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-pm-ico:hover{background:rgba(148,163,184,.18);color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-pm-ico.is-on{background:rgba(99,102,241,.28);border-color:rgba(129,140,248,.42);color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-pm-ico.is-dbg{background:rgba(79,70,229,.28);border-color:rgba(129,140,248,.45);color:#c7d2fe}
    :host([data-gcp-theme="dark"]) .gcp-pm-row-lbl,:host([data-gcp-theme="dark"]) .gcp-pm-sec-lbl,:host([data-gcp-theme="dark"]) .gcp-pm-umeta,:host([data-gcp-theme="dark"]) .gcp-pm-uk,:host([data-gcp-theme="dark"]) .gcp-pm-note,:host([data-gcp-theme="dark"]) .gcp-pm-foot-r{color:#94a3b8}
    :host([data-gcp-theme="dark"]) .gcp-pm-seg,:host([data-gcp-theme="dark"]) .gcp-pm-tabs{background:rgba(15,23,42,.55);border-color:rgba(148,163,184,.16)}
    :host([data-gcp-theme="dark"]) .gcp-pm-seg-btn,:host([data-gcp-theme="dark"]) .gcp-pm-tab{color:#94a3b8}
    :host([data-gcp-theme="dark"]) .gcp-pm-seg-btn:hover,:host([data-gcp-theme="dark"]) .gcp-pm-tab:hover{color:#f1f5f9;background:rgba(255,255,255,.06)}
    :host([data-gcp-theme="dark"]) .gcp-pm-seg-btn.is-on,:host([data-gcp-theme="dark"]) .gcp-pm-tab.is-on{background:rgba(51,65,85,.95);color:#f8fafc;box-shadow:0 2px 6px rgba(0,0,0,.35)}
    :host([data-gcp-theme="dark"]) .gcp-pm-chip{background:rgba(30,41,59,.78);border-color:rgba(148,163,184,.24);color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-pm-chip.is-on{background:#6366f1;border-color:#818cf8;color:#fff}
    :host([data-gcp-theme="dark"]) .gcp-pm-outfit,:host([data-gcp-theme="dark"]) .gcp-pm-tile,:host([data-gcp-theme="dark"]) .gcp-pm-usage{background:rgba(30,41,59,.78);border-color:rgba(148,163,184,.20);color:#e2e8f0}
    :host([data-gcp-theme="dark"]) .gcp-pm-outfit img{background:rgba(15,23,42,.45)}
    :host([data-gcp-theme="dark"]) .gcp-pm-outfit-name,:host([data-gcp-theme="dark"]) .gcp-pm-uhero,:host([data-gcp-theme="dark"]) .gcp-pm-uv,:host([data-gcp-theme="dark"]) .gcp-pm-qval,:host([data-gcp-theme="dark"]) .gcp-pm-foot-l{color:#f1f5f9}
    :host([data-gcp-theme="dark"]) .gcp-pm-outfit.is-on{border-color:#fb923c;background:rgba(67,38,34,.62)}
    :host([data-gcp-theme="dark"]) .gcp-pm-tile:hover{background:rgba(51,65,85,.92);border-color:rgba(129,140,248,.48)}
    :host([data-gcp-theme="dark"]) .gcp-pm-tile.is-on{background:rgba(67,56,202,.42);border-color:#818cf8;color:#e0e7ff}
    :host([data-gcp-theme="dark"]) .gcp-pm-tile-chk{border-color:rgba(148,163,184,.36)}
    :host([data-gcp-theme="dark"]) .gcp-pm-ukv{background:rgba(15,23,42,.62)}
    :host([data-gcp-theme="dark"]) .gcp-pm-qrow,:host([data-gcp-theme="dark"]) .gcp-pm-utitle{color:#cbd5e1}
    :host([data-gcp-theme="dark"]) .gcp-pm-qtrack{background:rgba(148,163,184,.18)}
    :host([data-gcp-theme="dark"]) .gcp-pm-note{background:rgba(15,23,42,.45);border-color:rgba(148,163,184,.22)}
    :host([data-gcp-theme="dark"]) .gcp-pm-foot{background:rgba(15,23,42,.62)}
    :host([data-gcp-theme="dark"]) .gcp-pm-foot-btn{color:#a5b4fc}
  `;

  const ROAM_PRESETS = [
    { id: 'roam_inspect', zh: '巡视页面', en: 'Inspect' },
    { id: 'roam_stretch', zh: '离座伸懒腰', en: 'Stretch' },
    { id: 'roam_wave', zh: '离座挥挥手', en: 'Wave' },
    { id: 'roam_sip_tea', zh: '离座喝奶茶', en: 'Milk Tea' },
    { id: 'roam_sit_edge', zh: '底边晃腿坐', en: 'Sit Edge' },
  ];

  const SEATED_POSES = [
    { id: 'stretch_yawn', zh: '伸懒腰', en: 'Stretch' },
    { id: 'desk_doze', zh: '桌边打盹', en: 'Doze' },
    { id: 'sip_milk_tea', zh: '喝奶茶', en: 'Milk Tea' },
    { id: 'chin_rest', zh: '托腮思考', en: 'Chin Rest' },
    { id: 'groom_paw', zh: '舔肉垫', en: 'Groom' },
    { id: 'warm_paws', zh: '哈气暖爪', en: 'Warm Paws' },
    { id: 'play_tail', zh: '逗尾巴', en: 'Play Tail' },
    { id: 'peek_master', zh: '歪头眨眼', en: 'Wink Peek' },
  ];

  parts.createPrismMenu = function createPrismMenu(ctx) {
    const root = ctx.root;
    const shadow = ctx.shadowRoot;
    if (!shadow) return null;

    const styleEl = document.createElement('style');
    styleEl.textContent = PRISM_CSS;
    shadow.appendChild(styleEl);

    const panelEl = document.createElement('div');
    panelEl.className = 'gcp-prism';
    panelEl.setAttribute('role', 'dialog');
    const panelLbl = ctx.BOOT_I18N?.a11y?.[ctx.getLocale()]?.panelLabel || 'Gemini Cat Control Panel';
    panelEl.setAttribute('aria-label', panelLbl);
    panelEl.tabIndex = -1;
    shadow.appendChild(panelEl);

    let isOpen = false;
    let activeTab = 'actions';
    let activeFilter = 'all';
    let lastAnchor = null;
    let lastFocusEl = null;

    function getActiveFocusEl() {
      let ae = document.activeElement;
      while (ae && ae.shadowRoot && ae.shadowRoot.activeElement) ae = ae.shadowRoot.activeElement;
      return ae || null;
    }

    function sanitizeMediaUrl(url) {
      const s = String(url || '').trim();
      if (!s) return '';
      if (/^(javascript|vbscript|data):/i.test(s)) return '';
      return s;
    }

    const en = () => ctx.getLocale() === 'en';
    const L = (zh, enTxt) => (en() ? enTxt : zh);
    const LI = (section, key, zh, enTxt) => {
      const loc = en() ? 'en' : 'zh';
      const val = ctx.BOOT_I18N?.[section]?.[loc]?.[key];
      return typeof val === 'string' && val.length > 0 ? val : L(zh, enTxt);
    };
    const readQFrac = (slot) => {
      if (!slot || typeof slot !== 'object') return null;
      const v = typeof slot.fraction === 'number' ? slot.fraction : (typeof slot.remainingFraction === 'number' ? slot.remainingFraction : null);
      return v != null && Number.isFinite(v) ? ctx.clamp(v, 0, 1) : null;
    };

    function fmtTok(n) {
      const v = Math.max(0, Math.round(Number(n) || 0));
      if (v < 1000) return String(v);
      if (v < 1_000_000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
      return (v / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M';
    }
    function fmtUsd(v) {
      if (v == null || !Number.isFinite(Number(v))) return '—';
      const n = Math.max(0, Number(v));
      return '$' + n.toFixed(n > 0 && n < 0.01 ? 4 : 2);
    }
    function fmtCny(v) {
      if (v == null || !Number.isFinite(Number(v))) return '—';
      const n = Math.max(0, Number(v));
      return '¥' + n.toFixed(n > 0 && n < 0.05 ? 3 : 2);
    }
    function qColor(frac) {
      if (frac <= 0.05) return '#e11d48';
      if (frac <= 0.20) return '#d97706';
      return '#0ea5e9';
    }

    function positionPanel(anchor) {
      const vw = root.innerWidth || 1280;
      const vh = root.innerHeight || 800;
      const w = panelEl.offsetWidth || 388;
      const h = panelEl.offsetHeight || 520;
      const sr = ctx.stageWrap && ctx.stageWrap.getBoundingClientRect ? ctx.stageWrap.getBoundingClientRect() : null;
      const tr = ctx.topRailEl && ctx.topRailEl.getBoundingClientRect ? ctx.topRailEl.getBoundingClientRect() : null;
      let left = 0;
      let top = 0;
      if (sr && sr.width > 20 && sr.height > 20) {
        const clearLeft = (tr && tr.width > 20 && tr.left < sr.left && tr.left - w - 14 >= 8)
          ? tr.left
          : sr.left;
        if (clearLeft - w - 14 >= 8) {
          left = clearLeft - w - 14;
          top = Math.min(vh - h - 10, Math.max(10, sr.bottom - h));
        } else if (sr.right + w + 14 <= vw - 8) {
          left = sr.right + 14;
          top = Math.min(vh - h - 10, Math.max(10, sr.bottom - h));
        } else {
          left = anchor && Number.isFinite(anchor.x) ? anchor.x - w : (vw - w) * 0.5;
          top = Math.max(10, sr.top - h - 10);
          if (top < 10) top = Math.min(vh - h - 10, 12);
        }
      } else if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y)) {
        left = anchor.x + w > vw - 10 ? anchor.x - w : anchor.x;
        top = anchor.y + h > vh - 10 ? vh - h - 10 : anchor.y;
      } else {
        left = vw - w - 20;
        top = vh - h - 20;
      }
      left = ctx.clamp(left, 8, Math.max(8, vw - w - 8));
      top = ctx.clamp(top, 8, Math.max(8, vh - h - 8));
      panelEl.style.left = `${Math.round(left)}px`;
      panelEl.style.top = `${Math.round(top)}px`;
      panelEl.style.right = 'auto';
      panelEl.style.bottom = 'auto';
    }

    function mkBtn(cls, text, onClick, opts = {}) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      if (opts.title) b.title = opts.title;
      if (opts.aria) b.setAttribute('aria-label', opts.aria);
      if (opts.dataset) {
        for (const [k, v] of Object.entries(opts.dataset)) b.dataset[k] = String(v);
      }
      b.textContent = text;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick(e);
      });
      return b;
    }

    function mkTile(label, active, onClick, opts = {}) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'gcp-pm-tile' + (active ? ' is-on' : '') + (opts.accent ? ' is-accent' : '');
      if (opts.title) b.title = opts.title;
      const txt = document.createElement('span');
      txt.className = 'gcp-pm-tile-txt';
      txt.textContent = label;
      b.appendChild(txt);
      if (opts.toggle !== false && active !== null) {
        const chk = document.createElement('span');
        chk.className = 'gcp-pm-tile-chk';
        chk.textContent = active ? '✓' : '';
        b.appendChild(chk);
      }
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick(e);
        if (opts.closeAfter) close();
        else if (isOpen) render();
      });
      return b;
    }

    function renderActionsTab(bodyEl) {
      const filters = [
        ['all', L('全部', 'All')],
        ['outfits', L('衣橱', 'Outfits')],
        ['poses', L('坐姿', 'Poses')],
        ['idle', L('微动', 'Idle')],
        ['roam', L('漫游', 'Roam')],
        ['expr', L('表情', 'Mood')],
        ['demos', L('彩蛋', 'Demos')],
      ];
      const fRow = document.createElement('div');
      fRow.className = 'gcp-pm-filters';
      for (const [fid, flbl] of filters) {
        fRow.appendChild(mkBtn('gcp-pm-chip' + (activeFilter === fid ? ' is-on' : ''), flbl, () => {
          activeFilter = fid;
          render();
        }));
      }
      bodyEl.appendChild(fRow);

      const show = (k) => activeFilter === 'all' || activeFilter === k;

      if (show('outfits')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('形象衣橱', 'Wardrobe');
        bodyEl.appendChild(sec);
        const grid = document.createElement('div');
        grid.className = 'gcp-pm-outfits';
        const curOutfit = ctx.state.outfit || 'starry-dress';
        const manifest = ctx.getOutfitManifest ? ctx.getOutfitManifest() : null;
        const items = (manifest && Array.isArray(manifest.outfits) && manifest.outfits.length > 0)
          ? manifest.outfits
          : [
              { id: 'starry-dress', labelZh: '星穹礼服', labelEn: 'Starry Dress', portraitUrl: 'outfit-starry-dress.webp' },
              { id: 'starry-jk', labelZh: '星穹 JK', labelEn: 'Starry JK', portraitUrl: 'outfit-starry-jk.webp' },
            ];
        for (const it of items) {
          const oid = String(it.id || '');
          if (!oid) continue;
          const active = oid === curOutfit;
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'gcp-pm-outfit' + (active ? ' is-on' : '');
          const chk = document.createElement('span');
          chk.className = 'gcp-pm-chk-dot';
          chk.textContent = '✓';
          const img = document.createElement('img');
          const rawPortSrc = ctx.resolveMediaUrl ? ctx.resolveMediaUrl(String(it.portraitUrl || `outfit-${oid}.webp`)) : `./outfit-${oid}.webp`;
          const safePortSrc = sanitizeMediaUrl(rawPortSrc);
          if (safePortSrc) img.src = safePortSrc;
          img.alt = en() ? String(it.labelEn || oid) : String(it.labelZh || oid);
          const nm = document.createElement('span');
          nm.className = 'gcp-pm-outfit-name';
          nm.textContent = en() ? String(it.labelEn || oid) : String(it.labelZh || oid);
          card.append(chk, img, nm);
          card.addEventListener('click', (e) => {
            e.stopPropagation();
            if (ctx.setOutfit) ctx.setOutfit(oid);
            setTimeout(() => { if (isOpen) render(); }, 220);
          });
          grid.appendChild(card);
        }
        bodyEl.appendChild(grid);
      }

      if (show('expr')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('表情与互动', 'Expression & Play');
        bodyEl.appendChild(sec);
        const exprGrid = document.createElement('div');
        exprGrid.className = 'gcp-pm-grid is-4';
        const curExpr = ctx.sim?.expressionOverride || ctx.state.expressionOverride || 'auto';
        for (const [eid, zh, enTxt] of [
          ['auto', '自然', 'Auto'],
          ['happy', '开心', 'Happy'],
          ['blink', '眯眼', 'Blink'],
          ['cozy', '慵懒', 'Cozy'],
        ]) {
          exprGrid.appendChild(mkTile(L(zh, enTxt), curExpr === eid, () => {
            if (ctx.sim) ctx.sim.expressionOverride = eid;
            ctx.saveState({ expressionOverride: eid });
            const wMap = { auto: 'expAutoWhisper', happy: 'expHappyWhisper', blink: 'expBlinkWhisper', cozy: 'expCozyWhisper' };
            if (wMap[eid]) ctx.setWhisper(ctx.t(wMap[eid]), 2.4, eid === 'cozy' ? 'cozy' : 'happy');
          }));
        }
        bodyEl.appendChild(exprGrid);

        const playGrid = document.createElement('div');
        playGrid.className = 'gcp-pm-grid is-2';
        playGrid.appendChild(mkTile(L('摸头', 'Headpat'), null, () => ctx.triggerHeadpat(), { toggle: false }));
        playGrid.appendChild(mkTile(L('揉肚子', 'Belly Rub'), null, () => ctx.triggerBellyPet(), { toggle: false }));
        playGrid.appendChild(mkTile(L('摸尾巴', 'Tail Pet'), null, () => ctx.triggerTailPet(), { toggle: false }));
        playGrid.appendChild(mkTile(L('双拳卖萌', 'Cute Fists'), Boolean(ctx.sim?.cuteFistsActive), () => ctx.triggerCuteFistPose()));
        bodyEl.appendChild(playGrid);
      }

      if (show('poses')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('8 组坐姿动作', '8 Seated Poses');
        bodyEl.appendChild(sec);
        const grid = document.createElement('div');
        grid.className = 'gcp-pm-grid is-2';
        for (const p of SEATED_POSES) {
          grid.appendChild(mkTile(L(p.zh, p.en), ctx.sim?.idleAction === p.id, () => {
            ctx.triggerIdleAction(p.id, { fromPreview: true });
          }));
        }
        bodyEl.appendChild(grid);
      }

      if (show('idle')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('全部待机微动', 'All Idle Actions');
        bodyEl.appendChild(sec);
        const grid = document.createElement('div');
        grid.className = 'gcp-pm-grid is-2';
        grid.appendChild(mkTile(L('随机待机', 'Random Idle'), null, () => ctx.triggerIdleAction(null, { fromPreview: true, cyclePreview: true }), { toggle: false, accent: true }));
        const perch = Boolean(ctx.isCompactPerchActive && ctx.isCompactPerchActive());
        for (const act of ctx.IDLE_MICRO_ACTIONS || []) {
          if (perch && !act.perchOk) continue;
          grid.appendChild(mkTile(en() ? act.labelEn : act.labelZh, ctx.sim?.idleAction === act.id, () => {
            ctx.triggerIdleAction(act.id, { fromPreview: true });
          }));
        }
        bodyEl.appendChild(grid);
      }

      if (show('roam')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('离座漫游与输入框', 'Roam & Composer');
        bodyEl.appendChild(sec);
        const grid = document.createElement('div');
        grid.className = 'gcp-pm-grid is-2';
        grid.appendChild(mkTile(L('去输入框玩', 'Visit Composer'), null, () => ctx.triggerComposerRoam(true), { toggle: false, accent: true, closeAfter: true }));
        grid.appendChild(mkTile(L('随机离座散步', 'Random Stroll'), null, () => ctx.triggerDeskIdleRoam && ctx.triggerDeskIdleRoam(null), { toggle: false, closeAfter: true }));
        for (const r of ROAM_PRESETS) {
          grid.appendChild(mkTile(L(r.zh, r.en), null, () => ctx.triggerDeskIdleRoam && ctx.triggerDeskIdleRoam(r.id), { toggle: false, closeAfter: true }));
        }
        grid.appendChild(mkTile(L('自动离座散步', 'Auto Stroll'), ctx.state.autoIdleRoam !== false, () => {
          ctx.saveState({ autoIdleRoam: !(ctx.state.autoIdleRoam !== false) });
        }));
        grid.appendChild(mkTile(L('空闲去输入框', 'Auto Composer'), Boolean(ctx.state.autoComposerRoam), () => {
          ctx.saveState({ autoComposerRoam: !ctx.state.autoComposerRoam });
        }));
        bodyEl.appendChild(grid);
      }

      if (show('demos')) {
        const sec = document.createElement('div');
        sec.className = 'gcp-pm-sec-lbl';
        sec.textContent = L('彩蛋与仪式', 'Demos & Rituals');
        bodyEl.appendChild(sec);
        const grid = document.createElement('div');
        grid.className = 'gcp-pm-grid is-2';
        grid.appendChild(mkTile(L('扑逗猫棒', 'Pounce'), null, () => ctx.triggerCursorPounce('left'), { toggle: false, closeAfter: true }));
        grid.appendChild(mkTile(L('转晕', 'Dizzy'), null, () => ctx.triggerCursorDizzy(), { toggle: false, closeAfter: true }));
        grid.appendChild(mkTile(L('拍 Bug', 'Bug Swat'), null, () => ctx.triggerBugSwat(), { toggle: false, closeAfter: true }));
        grid.appendChild(mkTile(L('星光小鱼干', 'Fish Feast'), null, () => ctx.triggerStarlightFishFeast(Math.max(10, (Math.floor((ctx.state.lifetimeTokens || 0) / 10_000_000) || 1) * 10)), { toggle: false, closeAfter: true }));
        grid.appendChild(mkTile(L('重播进场', 'Replay Entrance'), null, () => ctx.startEntrance(), { toggle: false, closeAfter: true }));
        grid.appendChild(mkTile(L('晚安仪式', 'Goodnight'), null, () => ctx.startGoodnightRitual(ctx.sim?.goodnightSummary), { toggle: false, closeAfter: true }));
        bodyEl.appendChild(grid);
      }
    }

    function renderKeyboardTab(bodyEl) {
      const usage = ctx.latestLastRunUsage || null;
      const lr = usage && usage.lastRun ? usage.lastRun : null;
      const todaySum = usage && usage.todaySummary ? usage.todaySummary : null;
      const uCard = document.createElement('div');
      uCard.className = 'gcp-pm-usage';
      const uHead = document.createElement('div');
      uHead.className = 'gcp-pm-uhead';
      const uTitle = document.createElement('span');
      uTitle.className = 'gcp-pm-utitle';
      uTitle.textContent = L('上次运行 · PowerTools', 'Last Run · PowerTools');
      const uHero = document.createElement('span');
      uHero.className = 'gcp-pm-uhero';
      uHero.textContent = lr ? `${fmtTok(lr.totalTokens)} · ${lr.pricingMatched === false ? '—' : fmtUsd(lr.usdCost)}` : '—';
      uHead.append(uTitle, uHero);
      uCard.appendChild(uHead);

      if (lr) {
        const meta = document.createElement('div');
        meta.className = 'gcp-pm-umeta';
        meta.textContent = `${lr.model || 'unknown'} · ${fmtCny(lr.cnyCost)} (fx ${Number(lr.fxRate || usage.fxRate || 0).toFixed(2)})`;
        uCard.appendChild(meta);
        const uGrid = document.createElement('div');
        uGrid.className = 'gcp-pm-ugrid';
        for (const [k, v] of [
          [L('输入', 'In'), fmtTok(lr.inputTokens)],
          [L('输出', 'Out'), fmtTok(lr.outputTokens)],
          [L('缓存读', 'CacheR'), fmtTok(lr.cacheReadTokens)],
          [L('缓存写', 'CacheW'), fmtTok(lr.cacheWriteTokens)],
          [L('思考(含出)', 'Think'), fmtTok(lr.thinkingTokens)],
          [L('今日', 'Today'), todaySum ? `${fmtTok(todaySum.totalTokens)} · ${fmtUsd(todaySum.usdCost)}` : '—'],
        ]) {
          const kv = document.createElement('div');
          kv.className = 'gcp-pm-ukv';
          const ke = document.createElement('span'); ke.className = 'gcp-pm-uk'; ke.textContent = k;
          const ve = document.createElement('span'); ve.className = 'gcp-pm-uv'; ve.textContent = v;
          kv.append(ke, ve);
          uGrid.appendChild(kv);
        }
        uCard.appendChild(uGrid);
      } else {
        const meta = document.createElement('div');
        meta.className = 'gcp-pm-umeta';
        meta.textContent = L('暂无可用运行记录（请确认 agy-powertools 缓存）', 'No run data available (agy-powertools cache)');
        uCard.appendChild(meta);
      }

      const rawQ = (usage && usage.quota && usage.quota.gemini)
        ? usage.quota.gemini
        : (ctx.latestQuotaSnapshot && ctx.latestQuotaSnapshot.pools
            ? (ctx.latestQuotaSnapshot.pools.gemini || ctx.latestQuotaSnapshot.pools)
            : (ctx.latestQuotaSnapshot?.gemini || ctx.latestQuotaSnapshot));
      if (rawQ && (readQFrac(rawQ['5h']) != null || readQFrac(rawQ.weekly) != null)) {
        const bars = document.createElement('div');
        bars.className = 'gcp-pm-qbars';
        for (const [lbl, slot] of [[LI('quota', 'fiveHour', '5 小时', '5h'), rawQ['5h']], [LI('quota', 'weekly', '周额度', 'Weekly'), rawQ.weekly]]) {
          const frac = readQFrac(slot);
          if (frac == null) continue;
          const row = document.createElement('div'); row.className = 'gcp-pm-qrow';
          const le = document.createElement('span'); le.className = 'gcp-pm-qlbl'; le.textContent = lbl;
          const tr = document.createElement('div'); tr.className = 'gcp-pm-qtrack';
          const fl = document.createElement('div'); fl.className = 'gcp-pm-qfill';
          fl.style.width = `${(frac * 100).toFixed(1)}%`;
          fl.style.background = qColor(frac);
          tr.appendChild(fl);
          const ve = document.createElement('span'); ve.className = 'gcp-pm-qval'; ve.textContent = `${Math.round(frac * 100)}%`;
          row.append(le, tr, ve);
          bars.appendChild(row);
        }
        uCard.appendChild(bars);
      }
      bodyEl.appendChild(uCard);

      const speedUnit = (typeof ctx.getSpeedUnit === 'function' ? ctx.getSpeedUnit() : (ctx.state?.speedUnit === 'cpm' ? 'cpm' : 'wpm'));
      const isWpm = speedUnit === 'wpm';
      const cpmRaw = Math.max(0, Math.round(Number(ctx.sim?.currentCpm) || 0));
      const peakCpmRaw = Math.max(0, Math.round(Number(ctx.sim?.peakCpm) || 0));
      const speedVal = isWpm ? Math.round(cpmRaw / 5) : cpmRaw;
      const peakSpeedVal = isWpm ? Math.round(peakCpmRaw / 5) : peakCpmRaw;
      const unitLabel = isWpm ? 'WPM' : 'CPM';
      const cpmCard = document.createElement('div');
      cpmCard.className = 'gcp-pm-usage';
      cpmCard.style.padding = '7px 11px';
      cpmCard.style.cursor = 'pointer';
      cpmCard.title = L('点击切换 WPM / CPM', 'Click to switch WPM / CPM');
      cpmCard.addEventListener('click', () => {
        if (typeof ctx.toggleSpeedUnit === 'function') ctx.toggleSpeedUnit();
      });
      const cpmRow = document.createElement('div');
      cpmRow.className = 'gcp-pm-uhead';
      const cpmLbl = document.createElement('span');
      cpmLbl.className = 'gcp-pm-utitle';
      cpmLbl.textContent = L(`⚡ 实时打字速度 (${unitLabel})`, `⚡ Live Typing Speed (${unitLabel})`);
      const cpmHero = document.createElement('span');
      cpmHero.className = 'gcp-pm-uhero';
      cpmHero.textContent = `${speedVal} ${unitLabel}`;
      cpmRow.append(cpmLbl, cpmHero);
      const cpmMeta = document.createElement('div');
      cpmMeta.className = 'gcp-pm-umeta';
      cpmMeta.textContent = L(
        `峰值 ${peakSpeedVal} ${unitLabel} · 点击切换 WPM/CPM`,
        `Peak ${peakSpeedVal} ${unitLabel} · Click to toggle WPM/CPM`
      );
      cpmCard.append(cpmRow, cpmMeta);
      bodyEl.appendChild(cpmCard);

      const tGrid = document.createElement('div');
      tGrid.className = 'gcp-pm-grid is-2';
      tGrid.appendChild(mkTile(L(`速度单位: ${unitLabel}`, `Speed Unit: ${unitLabel}`), isWpm, () => {
        if (typeof ctx.toggleSpeedUnit === 'function') ctx.toggleSpeedUnit();
      }));
      tGrid.appendChild(mkTile(L('按键气泡', 'Key Bubbles'), Boolean(ctx.state.showKeyBubbles), () => {
        ctx.saveState({ showKeyBubbles: !ctx.state.showKeyBubbles });
        ctx.resizeCanvas();
      }));
      tGrid.appendChild(mkTile(L('按键热力图', 'Key Heatmap'), Boolean(ctx.state.showKeyHeatmap), () => {
        ctx.saveState({ showKeyHeatmap: !ctx.state.showKeyHeatmap });
        ctx.resizeCanvas();
      }));
      tGrid.appendChild(mkTile(L('鼠标跟随', 'Mouse Track'), Boolean(ctx.state.mouseTracking), () => {
        ctx.saveState({ mouseTracking: !ctx.state.mouseTracking });
        ctx.resizeCanvas();
      }));
      tGrid.appendChild(mkTile(L('按键音效', 'Key Sound'), Boolean(ctx.state.sfxEnabled), () => {
        ctx.saveState({ sfxEnabled: !ctx.state.sfxEnabled });
      }));
      tGrid.appendChild(mkTile(L('打开打字统计面板', 'Typing Stats Card'), Boolean(ctx.statsOpen), () => {
        close();
        ctx.toggleStatsPopover(true);
      }, { toggle: false, accent: true }));
      tGrid.appendChild(mkTile(L('查看任务气泡', 'Task Bubble'), null, () => {
        close();
        if (ctx.state.incompleteTasks.length > 0) { ctx.todoBubbleOpen = true; ctx.renderTodoBubble(); }
        else if (ctx.lastTaskEvent) ctx.announceTaskComplete(ctx.lastTaskEvent);
        else ctx.setWhisper(ctx.t('noTaskRecordWhisper'), 3.0);
      }, { toggle: false }));
      bodyEl.appendChild(tGrid);

      const note = document.createElement('div');
      note.className = 'gcp-pm-note';
      note.textContent = L('提示：桌前模式下可直接用鼠标点击 104 键全尺寸机械键盘（含标点与小键盘 Numpad），不会误触拖动猫娘。', 'Tip: In Desk HUD mode, click any key directly on the full-size 104-key keyboard (incl. punctuation & Numpad) without dragging.');
      bodyEl.appendChild(note);
    }

    function renderSettingsTab(bodyEl) {
      const sSec = document.createElement('div');
      sSec.className = 'gcp-pm-sec-lbl';
      sSec.textContent = L('尺寸与取景', 'Scale & Framing');
      bodyEl.appendChild(sSec);

      const scaleGrid = document.createElement('div');
      scaleGrid.className = 'gcp-pm-grid';
      const curPreset = ctx.scalePresetFromValue(ctx.state.scale);
      for (const [id, lbl] of [['mini', L('迷你 75%', 'Mini 75%')], ['standard', L('标准 90%', 'Std 90%')], ['large', L('大号 110%', 'Large 110%')]]) {
        scaleGrid.appendChild(mkTile(lbl, curPreset === id, () => {
          const next = ctx.SCALE_PRESETS[id] ?? ctx.DEFAULT_SCALE;
          ctx.state.scale = ctx.clamp(next, ctx.MIN_SCALE, ctx.MAX_SCALE);
          ctx.saveState({ scale: ctx.state.scale, scaleCompactMigrated: true, scaleHalfMigrated: true, scale125Migrated: true, scale09Migrated: true, scale110Migrated: true });
          ctx.resizeCanvas();
          ctx.renderFrame();
          ctx.setWhisper(ctx.t('scaleWhisper', { pct: Math.round(ctx.state.scale * 100) }), 2.0, 'happy');
        }));
      }
      bodyEl.appendChild(scaleGrid);

      const frGrid = document.createElement('div');
      frGrid.className = 'gcp-pm-grid is-4';
      for (const [fid, zh, enTxt] of [['full', '全身', 'Full'], ['half', '半身', 'Half'], ['micro', '头像', 'Head'], ['capsule', '胶囊', 'Pill']]) {
        frGrid.appendChild(mkTile(L(zh, enTxt), ctx.state.framing === fid, () => {
          ctx.saveState({ framing: fid });
          if (fid !== 'capsule') ctx.setCameraPreset(fid);
          ctx.resizeCanvas();
        }));
      }
      bodyEl.appendChild(frGrid);

      const tSec = document.createElement('div');
      tSec.className = 'gcp-pm-sec-lbl';
      tSec.textContent = L('行为与偏好', 'Behavior & Prefs');
      bodyEl.appendChild(tSec);

      const pGrid = document.createElement('div');
      pGrid.className = 'gcp-pm-grid is-2';
      pGrid.appendChild(mkTile(L('锁定位置(穿透)', 'Lock Position'), Boolean(ctx.state.locked), () => {
        const nextLock = !ctx.state.locked;
        ctx.saveState({ locked: nextLock });
        ctx.setWhisper(ctx.t(nextLock ? 'lockedWhisper' : 'unlockedWhisper'), 2.8, nextLock ? 'cozy' : 'happy', { force: true });
        if (nextLock) close();
      }));
      pGrid.appendChild(mkTile(L('专注勿扰', 'Focus DND'), Boolean(ctx.state.focusMode), () => {
        const nextFocus = !ctx.state.focusMode;
        ctx.saveState({ focusMode: nextFocus });
        ctx.setWhisper(ctx.t(nextFocus ? 'focusOnWhisper' : 'focusOffWhisper'), 2.6, nextFocus ? 'cozy' : 'happy', { force: true });
      }));
      pGrid.appendChild(mkTile(L('挤到底边', 'Squeeze Edge'), Boolean(ctx.state.squeezed), () => ctx.setSqueezed(!ctx.state.squeezed, true)));
      pGrid.appendChild(mkTile(L('窄窗自动挤边', 'Auto Squeeze'), Boolean(ctx.state.autoSqueeze), () => ctx.saveState({ autoSqueeze: !ctx.state.autoSqueeze })));
      pGrid.appendChild(mkTile(L('猫娘欢迎语', 'Catgirl Greeting'), ctx.state.catgirlWelcome !== false, () => {
        ctx.saveState({ catgirlWelcome: !ctx.state.catgirlWelcome });
        ctx.installWelcomeGreetingObserver();
      }));
      pGrid.appendChild(mkTile(L('重置位置与大小', 'Reset Pos/Size'), null, () => ctx.resetPosAndScale(true), { toggle: false, accent: true }));
      bodyEl.appendChild(pGrid);

      const lSec = document.createElement('div');
      lSec.className = 'gcp-pm-sec-lbl';
      lSec.textContent = L('语言', 'Language');
      bodyEl.appendChild(lSec);
      const lGrid = document.createElement('div');
      lGrid.className = 'gcp-pm-grid';
      for (const [lid, lbl] of [['auto', L('自动', 'Auto')], ['zh', '中文'], ['en', 'English']]) {
        lGrid.appendChild(mkTile(lbl, ctx.state.language === lid, () => {
          ctx.saveState({ language: lid });
          ctx.detectAntigravityLocale(true);
          ctx.applyLocaleToStaticDom();
          ctx.scanAndApplyWelcomeGreetings();
        }));
      }
      bodyEl.appendChild(lGrid);

      const aSec = document.createElement('div');
      aSec.className = 'gcp-pm-sec-lbl';
      aSec.textContent = LI('audio', 'sectionTitle', '声音与动效', 'Audio & Motion');
      bodyEl.appendChild(aSec);
      const volRow = document.createElement('div');
      volRow.className = 'gcp-pm-vol-row';
      const volLbl = document.createElement('span');
      volLbl.textContent = LI('audio', 'sfxVolume', '音量', 'Volume');
      const volSlider = document.createElement('input');
      volSlider.type = 'range';
      volSlider.min = '0';
      volSlider.max = '100';
      volSlider.step = '5';
      const curVolPct = Math.round(ctx.clamp(Number(ctx.state.sfxVolume ?? 0.65), 0, 1) * 100);
      volSlider.value = String(curVolPct);
      volSlider.setAttribute('aria-label', LI('audio', 'sfxVolume', '音效音量', 'SFX volume'));
      const volVal = document.createElement('span');
      volVal.className = 'gcp-pm-vol-val';
      volVal.textContent = `${curVolPct}%`;
      volSlider.addEventListener('input', (e) => {
        e.stopPropagation();
        const pct = ctx.clamp(Math.round(Number(volSlider.value) || 0), 0, 100);
        volVal.textContent = `${pct}%`;
        ctx.saveState({ sfxVolume: pct / 100 });
      });
      volRow.append(volLbl, volSlider, volVal);
      bodyEl.appendChild(volRow);

      const sfxCh = { typing: true, purr: true, chime: true, ...(ctx.state.sfxChannels || {}) };
      const aGrid = document.createElement('div');
      aGrid.className = 'gcp-pm-grid is-2';
      aGrid.appendChild(mkTile(LI('audio', 'muteToggle', '静音所有音效', 'Mute All'), !ctx.state.sfxEnabled, () => {
        ctx.saveState({ sfxEnabled: !ctx.state.sfxEnabled });
      }));
      aGrid.appendChild(mkTile(LI('audio', 'reducedMotion', '减少动态效果', 'Reduce Motion'), Boolean(ctx.state.reducedMotion), () => {
        ctx.saveState({ reducedMotion: !ctx.state.reducedMotion });
      }));
      aGrid.appendChild(mkTile(LI('audio', 'typingSfx', '打字音效', 'Typing SFX'), sfxCh.typing !== false, () => {
        ctx.saveState({ sfxChannels: { ...sfxCh, typing: sfxCh.typing === false } });
      }));
      aGrid.appendChild(mkTile(LI('audio', 'purrSfx', '呼噜音效', 'Purr SFX'), sfxCh.purr !== false, () => {
        ctx.saveState({ sfxChannels: { ...sfxCh, purr: sfxCh.purr === false } });
      }));
      aGrid.appendChild(mkTile(LI('audio', 'chimeSfx', '提示音', 'Chime SFX'), sfxCh.chime !== false, () => {
        ctx.saveState({ sfxChannels: { ...sfxCh, chime: sfxCh.chime === false } });
      }));
      aGrid.appendChild(mkTile(L('快速引导', 'Quick Guide'), null, () => {
        close();
        if (typeof ctx.showOnboardingGuide === 'function') ctx.showOnboardingGuide();
      }, { toggle: false }));
      bodyEl.appendChild(aGrid);

      const fSec = document.createElement('div');
      fSec.className = 'gcp-pm-sec-lbl';
      fSec.textContent = L('高级工具与记忆', 'Tools & Memory');
      bodyEl.appendChild(fSec);
      const fGrid = document.createElement('div');
      fGrid.className = 'gcp-pm-grid is-2';
      const rmSuffix = ctx.getRoadmapMenuCount ? ctx.getRoadmapMenuCount() : '';
      fGrid.appendChild(mkTile(`${L('功能路线图', 'Roadmap')}${rmSuffix}`, null, () => {
        close();
        if (ctx.toggleRoadmapPanel) ctx.toggleRoadmapPanel();
      }, { toggle: false }));
      fGrid.appendChild(mkTile(L('记忆与人设卡片', 'Memory Card'), null, () => {
        close();
        ctx.toggleOwnerMemCard(true);
      }, { toggle: false }));
      fGrid.appendChild(mkTile(L('开启记忆学习', 'Memory Tracking'), ctx.isOwnerStyleEnabled(), () => {
        if (ctx.isOwnerStyleEnabled()) void ctx.updateOwnerStyleConfig({ enabled: false });
        else { close(); ctx.requestEnableOwnerStyle(); }
      }));
      fGrid.appendChild(mkTile(L('打开人设 .md', 'Open Persona .md'), null, () => {
        void ctx.openOwnerStyleMd();
      }, { toggle: false }));
      fGrid.appendChild(mkTile(L('AI 提炼台词', 'AI Distill'), null, () => {
        close();
        if (!ctx.isOwnerStyleEnabled()) { ctx.requestEnableOwnerStyle({ openCardAfter: true }); return; }
        ctx.toggleOwnerMemCard(true);
        ctx.openAiDistillConfirmModal();
      }, { toggle: false }));
      fGrid.appendChild(mkTile(L('关于与隐私说明', 'About & Privacy'), null, () => {
        close();
        ctx.showPrivacyNotice();
      }, { toggle: false }));
      if (ctx.isOwnerMachine && ctx.isOwnerMachine() === true) {
        fGrid.appendChild(mkTile(L('动作调试台 (本机)', 'Action Debug (Owner)'), null, () => {
          close();
          if (ctx.toggleDebugInspector) ctx.toggleDebugInspector();
        }, { toggle: false, accent: true }));
      }
      bodyEl.appendChild(fGrid);
    }

    function render() {
      const prevScroll = panelEl.querySelector('.gcp-pm-body')?.scrollTop || 0;
      panelEl.textContent = '';

      // 1. Header bar
      const head = document.createElement('div');
      head.className = 'gcp-pm-head';
      const brand = document.createElement('span');
      brand.className = 'gcp-pm-brand';
      const dot = document.createElement('span');
      dot.className = 'gcp-pm-dot';
      brand.append(dot, document.createTextNode(L('Gemini 娘', 'Gemini Cat')));

      const stRaw = String(ctx.latestAgentState?.state || 'idle');
      const stLabels = en()
        ? { idle: 'Ready · Idle', thinking: 'Live · Thinking', running_tool: 'Live · Tool', waiting_approval: 'Needs Approval', error: 'Error', done: 'Done' }
        : { idle: '已连接 · 待机', thinking: '已连接 · 思考', running_tool: '运行工具', waiting_approval: '待你拍板', error: '异常待查', done: '已完成' };
      const cid = String(ctx.latestAgentState?.conversationId || '').trim();
      const stBtn = document.createElement('button');
      stBtn.type = 'button';
      stBtn.className = 'gcp-pm-state' + (cid ? ' is-live' : '');
      stBtn.dataset.st = stRaw;
      const stDot = document.createElement('span');
      stDot.className = 'gcp-pm-state-dot';
      stBtn.append(stDot, document.createTextNode(stLabels[stRaw] || stRaw));
      if (cid && /^[a-zA-Z0-9_-]{6,128}$/.test(cid)) {
        stBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const link = document.querySelector(`a[href*="/c/${cid}"]`);
          if (link && typeof link.click === 'function') link.click();
        });
      }

      const acts = document.createElement('div');
      acts.className = 'gcp-pm-head-acts';
      acts.appendChild(mkBtn(
        'gcp-pm-ico' + (ctx.state.sfxEnabled ? ' is-on' : ''),
        ctx.state.sfxEnabled ? '♪' : '🔇',
        () => { ctx.saveState({ sfxEnabled: !ctx.state.sfxEnabled }); render(); },
        { title: ctx.state.sfxEnabled ? L('静音', 'Mute') : L('开启音效', 'Unmute'), aria: 'Toggle sound' }
      ));
      acts.appendChild(mkBtn(
        'gcp-pm-ico',
        en() ? 'EN' : 'ZH',
        () => {
          const nextLang = en() ? 'zh' : 'en';
          ctx.saveState({ language: nextLang });
          ctx.detectAntigravityLocale(true);
          ctx.applyLocaleToStaticDom();
          ctx.scanAndApplyWelcomeGreetings();
          render();
        },
        { title: L('切换中/英文', 'Switch ZH/EN'), aria: 'Toggle language' }
      ));
      acts.appendChild(mkBtn(
        'gcp-pm-ico' + (ctx.state.locked ? ' is-warn' : ''),
        ctx.state.locked ? '🔒' : '🔓',
        () => {
          const nextLock = !ctx.state.locked;
          ctx.saveState({ locked: nextLock });
          ctx.setWhisper(ctx.t(nextLock ? 'lockedWhisper' : 'unlockedWhisper'), 2.8, nextLock ? 'cozy' : 'happy', { force: true });
          if (nextLock) close(); else render();
        },
        { title: ctx.state.locked ? L('解锁', 'Unlock') : L('锁定穿透', 'Lock click-through'), aria: 'Toggle lock' }
      ));
      // Owner-only Debug button — strictly hidden unless isOwnerMachine() === true!
      if (ctx.isOwnerMachine && ctx.isOwnerMachine() === true) {
        acts.appendChild(mkBtn(
          'gcp-pm-ico is-dbg',
          L('调试', 'Dbg'),
          () => { close(); if (ctx.toggleDebugInspector) ctx.toggleDebugInspector(); },
          { title: L('动作调试台 (本机)', 'Action Debug Inspector'), aria: 'Debug inspector' }
        ));
      }
      acts.appendChild(mkBtn('gcp-pm-ico', '×', () => close(true), { title: L('关闭', 'Close'), aria: 'Close' }));

      head.append(brand, stBtn, acts);
      panelEl.appendChild(head);

      // 2. Labeled horizontal segmented pill rows: SCENE & HUD
      const rowsWrap = document.createElement('div');
      rowsWrap.className = 'gcp-pm-rows';

      const sceneRow = document.createElement('div');
      sceneRow.className = 'gcp-pm-row';
      const sceneLbl = document.createElement('span');
      sceneLbl.className = 'gcp-pm-row-lbl';
      sceneLbl.textContent = 'SCENE';
      const sceneSeg = document.createElement('div');
      sceneSeg.className = 'gcp-pm-seg';
      for (const [sid, zh, enTxt] of [
        ['auto', '自动', 'Auto'],
        ['academic', '学术', 'Focus'],
        ['turbo', '极速', 'Turbo'],
        ['night', '夜间', 'Night'],
        ['comfort', '治愈', 'Cozy'],
        ['casual', '休闲', 'Idle'],
      ]) {
        sceneSeg.appendChild(mkBtn('gcp-pm-seg-btn' + (ctx.state.sceneOverride === sid ? ' is-on' : ''), L(zh, enTxt), () => {
          ctx.saveState({ sceneOverride: sid });
          render();
        }));
      }
      sceneRow.append(sceneLbl, sceneSeg);

      const hudRow = document.createElement('div');
      hudRow.className = 'gcp-pm-row';
      const hudLbl = document.createElement('span');
      hudLbl.className = 'gcp-pm-row-lbl';
      hudLbl.textContent = 'HUD';
      const hudSeg = document.createElement('div');
      hudSeg.className = 'gcp-pm-seg';
      const curHud = ctx.state.keyHudMode;
      for (const [hid, zh, enTxt] of [
        ['desk', '桌前', 'Desk'],
        ['compact', '精简', 'Mini'],
        ['full', '完整', 'Full'],
        ['hidden', '关闭', 'Off'],
      ]) {
        hudSeg.appendChild(mkBtn('gcp-pm-seg-btn' + (curHud === hid || (hid === 'compact' && curHud === 'bubble') ? ' is-on' : ''), L(zh, enTxt), () => {
          ctx.saveState({ keyHudMode: hid });
          ctx.resizeCanvas();
          render();
        }));
      }
      hudRow.append(hudLbl, hudSeg);
      rowsWrap.append(sceneRow, hudRow);
      panelEl.appendChild(rowsWrap);

      // 3. Primary segmented tabs
      const tabsEl = document.createElement('div');
      tabsEl.className = 'gcp-pm-tabs';
      tabsEl.setAttribute('role', 'tablist');
      const tabIds = ['actions', 'keyboard', 'settings'];
      const tabButtons = [];
      for (const [tid, zh, enTxt] of [
        ['actions', '动作与换装', 'Actions & Outfits'],
        ['keyboard', '键盘与统计', 'Keyboard & Stats'],
        ['settings', '设置与高级', 'Settings & Advanced'],
      ]) {
        const tb = mkBtn('gcp-pm-tab' + (activeTab === tid ? ' is-on' : ''), L(zh, enTxt), () => {
          activeTab = tid;
          render();
          panelEl.querySelector(`.gcp-pm-tab[data-tab="${tid}"]`)?.focus?.();
        }, { dataset: { tab: tid } });
        tb.setAttribute('role', 'tab');
        tb.setAttribute('aria-selected', String(activeTab === tid));
        tb.tabIndex = activeTab === tid ? 0 : -1;
        tabButtons.push(tb);
        tabsEl.appendChild(tb);
      }
      tabsEl.addEventListener('keydown', (e) => {
        const curIdx = tabIds.indexOf(activeTab);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          const nextIdx = (curIdx + (e.key === 'ArrowRight' ? 1 : -1) + tabIds.length) % tabIds.length;
          activeTab = tabIds[nextIdx];
          render();
          panelEl.querySelector(`.gcp-pm-tab[data-tab="${activeTab}"]`)?.focus?.();
        }
      });
      panelEl.appendChild(tabsEl);

      // 4. Scrollable tab body
      const bodyEl = document.createElement('div');
      bodyEl.className = 'gcp-pm-body';
      if (activeTab === 'actions') renderActionsTab(bodyEl);
      else if (activeTab === 'keyboard') renderKeyboardTab(bodyEl);
      else renderSettingsTab(bodyEl);
      panelEl.appendChild(bodyEl);
      if (prevScroll > 0) bodyEl.scrollTop = prevScroll;

      // 5. Footer bar
      const foot = document.createElement('div');
      foot.className = 'gcp-pm-foot';
      const curOutfit = ctx.state.outfit === 'starry-jk' ? L('星穹 JK', 'Starry JK') : L('星穹礼服', 'Starry Dress');
      const pct = Math.round((Number(ctx.state.scale) || ctx.DEFAULT_SCALE) * 100);
      const footL = document.createElement('span');
      footL.className = 'gcp-pm-foot-l';
      footL.textContent = `${curOutfit} · ${pct}% · ${L('104键', '104-key')}`;
      foot.appendChild(footL);
      if (ctx.isOwnerMachine && ctx.isOwnerMachine() === true) {
        foot.appendChild(mkBtn('gcp-pm-foot-btn', L('动作调试台 ↗', 'Debug ↗'), () => {
          close();
          if (ctx.toggleDebugInspector) ctx.toggleDebugInspector();
        }));
      } else {
        const footR = document.createElement('span');
        footR.className = 'gcp-pm-foot-r';
        footR.textContent = 'Ctrl+Alt+Shift+T';
        foot.appendChild(footR);
      }
      panelEl.appendChild(foot);
    }

    function open(anchor = null, opts = {}) {
      if (!isOpen) lastFocusEl = getActiveFocusEl();
      if (opts.tab) activeTab = opts.tab;
      if (opts.filter) activeFilter = opts.filter;
      lastAnchor = anchor || lastAnchor;
      isOpen = true;
      render();
      panelEl.classList.add('is-open');
      positionPanel(lastAnchor);
      const firstFocus = panelEl.querySelector('button:not(:disabled),[tabindex="0"]');
      if (firstFocus && typeof firstFocus.focus === 'function') {
        try { firstFocus.focus(); } catch (_err) {}
      }
      return true;
    }

    function close(restoreFocus = false) {
      if (!isOpen) return false;
      isOpen = false;
      panelEl.classList.remove('is-open');
      if (restoreFocus && lastFocusEl && lastFocusEl.isConnected && typeof lastFocusEl.focus === 'function') {
        try { lastFocusEl.focus(); } catch (_err) {}
      }
      lastFocusEl = null;
      return false;
    }

    function toggle(anchor = null, opts = {}) {
      return isOpen ? close() : open(anchor, opts);
    }

    function refresh() {
      if (isOpen) render();
    }

    function containsEventPath(e) {
      const path = e && typeof e.composedPath === 'function' ? e.composedPath() : [];
      return path.includes(panelEl);
    }

    function dispose() {
      close();
      panelEl.remove();
      styleEl.remove();
    }

    panelEl.addEventListener('mousedown', (e) => e.stopPropagation());
    panelEl.addEventListener('click', (e) => e.stopPropagation());
    panelEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      if (e.key === 'Tab') {
        const focusables = Array.from(panelEl.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex]:not([tabindex="-1"])')).filter((el) => el.offsetParent !== null || el.getClientRects?.().length > 0);
        if (!focusables.length) return;
        const cur = getActiveFocusEl();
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

    return {
      panelEl,
      isOpen: () => isOpen,
      open,
      close,
      toggle,
      refresh,
      positionPanel,
      containsEventPath,
      dispose,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
