(function initGeminiCat_createPropsRenderer(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createPropsRenderer = function createPropsRenderer(ctx) {
    function syncDeskKeyboardOverlayLayer(compactPerch, kbDrop) {
      if (!ctx.glRig || !ctx.glRig.setKeyboardOverlay) return;
      if (compactPerch || ctx.isSmallScaleSimplified() || ctx.state.keyHudMode !== 'desk') {
        if (ctx.lastKbOverlayOn) {
          ctx.glRig.setKeyboardOverlay(null, null);
          ctx.lastKbOverlayOn = false;
          ctx.lastKbOverlaySig = '';
        }
        return;
      }
      const kbB = ctx.getKbBounds();
      const pad = 26;
      const x0 = kbB.minX - pad;
      const y0 = kbB.minY - pad;
      const x1 = kbB.maxX + pad;
      const y1 = kbB.maxY + pad;
      const heatOn = Boolean(ctx.state.showKeyHeatmap && ctx.typingStats && ctx.typingStats.keyCounts && typeof ctx.sampleBlueVioletHeat === 'function');
      let heatMax = 0;
      let heatSum = 0;
      if (heatOn) {
        const kcMap = ctx.typingStats.keyCounts;
        for (const k of ctx.DESK_KEYS) {
          const cnt = Number(kcMap[k.code] || 0);
          if (cnt > 0) {
            heatSum += cnt;
            if (cnt > heatMax) heatMax = cnt;
          }
        }
      }
      const hasHeat = heatOn && heatMax > 0;
      const hasFx = ctx.sim.pressedExtended.size > 0 || ctx.sim.keyGlows.size > 0 || ctx.sim.keyRipples.length > 0 || hasHeat;
      const qSig = Array.isArray(ctx.DESK_KB_QUAD) ? ctx.DESK_KB_QUAD.map((p) => `${Math.round(p[0])},${Math.round(p[1])}`).join(';') : '';
      const kCount = Array.isArray(ctx.DESK_KEYS) ? ctx.DESK_KEYS.length : 0;
      const hasBaked104 = Boolean(ctx.activeGeom && (ctx.activeGeom.deskKbLayout === 'full104' || ctx.activeGeom.deskKbLayout === 'compact74'));
      const sig = `base104:${hasBaked104 ? 'baked' : 'gen'}:${kCount}|${qSig}|${kbDrop.toFixed(2)}|h:${hasHeat ? `${heatMax}:${heatSum}` : '0'}`;
      if (!hasFx && ctx.lastKbOverlayOn && sig === ctx.lastKbOverlaySig) return;
      if (hasHeat && ctx.sim.pressedExtended.size === 0 && ctx.sim.keyGlows.size === 0 && ctx.sim.keyRipples.length === 0 && ctx.lastKbOverlayOn && sig === ctx.lastKbOverlaySig) return;
      const texScale = 2;
      const cw = Math.max(64, Math.round((x1 - x0) * texScale));
      const ch = Math.max(32, Math.round((y1 - y0) * texScale));
      if (ctx.kbOverlayCanvas.width !== cw || ctx.kbOverlayCanvas.height !== ch) {
        ctx.kbOverlayCanvas.width = cw;
        ctx.kbOverlayCanvas.height = ch;
      }
      const kc = ctx.kbOverlayCtx;
      kc.clearRect(0, 0, cw, ch);
      const kpx = (bx) => (bx - x0) * texScale;
      const kpy = (by) => (by - y0) * texScale;
      // Grounding shadow; draw procedural 2x chassis/keycaps only when manifest lacks baked full104 keyboard_fg
      if (Array.isArray(ctx.DESK_KB_QUAD) && ctx.DESK_KB_QUAD.length === 4) {
        kc.save();
        const bMidX = (ctx.DESK_KB_QUAD[3][0] + ctx.DESK_KB_QUAD[2][0]) * 0.5;
        const bMidY = (ctx.DESK_KB_QUAD[3][1] + ctx.DESK_KB_QUAD[2][1]) * 0.5 + kbDrop + 4.5;
        const shRx = Math.max(60, (ctx.DESK_KB_QUAD[2][0] - ctx.DESK_KB_QUAD[3][0]) * 0.52) * texScale;
        const shRy = 5.5 * texScale;
        const sg = kc.createRadialGradient(kpx(bMidX), kpy(bMidY), 0, kpx(bMidX), kpy(bMidY), shRx);
        sg.addColorStop(0, 'rgba(49, 46, 129, 0.16)');
        sg.addColorStop(0.76, 'rgba(49, 46, 129, 0.08)');
        sg.addColorStop(1, 'rgba(49, 46, 129, 0)');
        kc.save();
        kc.translate(kpx(bMidX), kpy(bMidY));
        kc.scale(1, shRy / shRx);
        kc.fillStyle = sg;
        kc.beginPath();
        kc.arc(0, 0, shRx, 0, Math.PI * 2);
        kc.fill();
        kc.restore();

        if (!hasBaked104) {
          // Outer pastel white chassis bezel with subtle bottom rim thickness
          const padU = 0.012, padV = 0.042;
          const chassisTop = [
            ctx.bilerpQuad(ctx.DESK_KB_QUAD, -padU, -padV),
            ctx.bilerpQuad(ctx.DESK_KB_QUAD, 1 + padU, -padV),
            ctx.bilerpQuad(ctx.DESK_KB_QUAD, 1 + padU, 1 + padV),
            ctx.bilerpQuad(ctx.DESK_KB_QUAD, -padU, 1 + padV),
          ];
          ctx.polyPath(kc, chassisTop, kpx, kpy, kbDrop + 3.2);
          kc.fillStyle = '#c8c1e3';
          kc.strokeStyle = 'rgba(59, 42, 82, 0.72)';
          kc.lineWidth = Math.max(1.0, 0.95 * texScale);
          kc.fill();
          kc.stroke();

          ctx.polyPath(kc, chassisTop, kpx, kpy, kbDrop);
          const cg = kc.createLinearGradient(0, kpy(y0), 0, kpy(y1));
          cg.addColorStop(0, '#fdfcff');
          cg.addColorStop(1, '#ece9f8');
          kc.fillStyle = cg;
          kc.strokeStyle = 'rgba(59, 42, 82, 0.78)';
          kc.lineWidth = Math.max(1.0, 0.95 * texScale);
          kc.fill();
          kc.stroke();

          // Recessed keyplate tray
          ctx.polyPath(kc, ctx.DESK_KB_QUAD, kpx, kpy, kbDrop);
          kc.fillStyle = 'rgba(139, 128, 184, 0.24)';
          kc.fill();
          kc.strokeStyle = 'rgba(67, 50, 104, 0.34)';
          kc.lineWidth = Math.max(0.7, 0.65 * texScale);
          kc.stroke();
        }
        kc.restore();
      }
      drawDeskKeyboardOverlay(kc, kpx, kpy, texScale, kbDrop);
      ctx.glRig.setKeyboardOverlay(ctx.kbOverlayCanvas, [x0, y0, x1, y1]);
      ctx.lastKbOverlayOn = true;
      ctx.lastKbOverlaySig = (ctx.sim.pressedExtended.size === 0 && ctx.sim.keyGlows.size === 0 && ctx.sim.keyRipples.length === 0) ? sig : '';
    }

    function classifyKeycapTone(k) {
      const c = k.code || '';
      if (c === 'Escape') return 'esc';
      if (c === 'Enter' || c === 'NumpadEnter') return 'enter';
      if (k.group === 'fn' || k.group === 'nav' || k.group === 'mod' || k.side === 'space') return 'mod';
      if (c === 'ArrowUp' || c === 'ArrowDown' || c === 'ArrowLeft' || c === 'ArrowRight') return 'accent';
      if (k.group === 'numop' || c === 'NumLock') return 'mod';
      return 'alpha';
    }

    function drawKeycapMicroGlyph(c, k, px, py, kbDrop, sc) {
      const cx0 = k.u + k.uw * 0.5;
      const cy0 = k.v + k.vh * 0.44;
      const [gx, gy] = ctx.bilerpQuad(ctx.DESK_KB_QUAD, cx0, cy0);
      const x = px(gx), y = py(gy + kbDrop);
      const code = k.code;
      c.save();
      c.strokeStyle = code === 'Escape' ? 'rgba(67,56,202,0.72)' : 'rgba(67,50,104,0.48)';
      c.fillStyle = code === 'Escape' ? 'rgba(67,56,202,0.68)' : 'rgba(67,50,104,0.44)';
      c.lineWidth = Math.max(0.65, 0.72 * sc);
      c.lineCap = 'round';
      c.lineJoin = 'round';
      if (code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
        const s = 2.0 * sc;
        c.beginPath();
        if (code === 'ArrowUp') { c.moveTo(x - s, y + s * 0.6); c.lineTo(x, y - s * 0.7); c.lineTo(x + s, y + s * 0.6); }
        else if (code === 'ArrowDown') { c.moveTo(x - s, y - s * 0.6); c.lineTo(x, y + s * 0.7); c.lineTo(x + s, y - s * 0.6); }
        else if (code === 'ArrowLeft') { c.moveTo(x + s * 0.6, y - s); c.lineTo(x - s * 0.7, y); c.lineTo(x + s * 0.6, y + s); }
        else { c.moveTo(x - s * 0.6, y - s); c.lineTo(x + s * 0.7, y); c.lineTo(x - s * 0.6, y + s); }
        c.stroke();
      } else if (code === 'KeyF' || code === 'KeyJ' || code === 'Numpad5') {
        const bw = 2.4 * sc;
        c.beginPath();
        c.moveTo(x - bw, y + 2.0 * sc);
        c.lineTo(x + bw, y + 2.0 * sc);
        c.stroke();
      } else if (code === 'Space') {
        c.beginPath();
        c.moveTo(x - 10 * sc, y);
        c.lineTo(x + 10 * sc, y);
        c.stroke();
      } else if (code === 'Enter' || code === 'NumpadEnter') {
        const s = 2.2 * sc;
        c.beginPath();
        c.moveTo(x + s, y - s * 0.7); c.lineTo(x + s, y + s * 0.4); c.lineTo(x - s, y + s * 0.4);
        c.moveTo(x - s * 0.35, y - s * 0.25); c.lineTo(x - s, y + s * 0.4); c.lineTo(x - s * 0.35, y + s * 1.0);
        c.stroke();
      } else if (code === 'Escape') {
        c.beginPath(); c.arc(x, y, 1.8 * sc, 0, Math.PI * 2); c.fill();
      }
      c.restore();
    }

    function drawDeskKeyboardOverlay(c, px, py, sc, kbDrop) {
      const heatMap = (ctx.state.showKeyHeatmap && ctx.typingStats && ctx.typingStats.keyCounts && typeof ctx.sampleBlueVioletHeat === 'function')
        ? ctx.typingStats.keyCounts
        : null;
      let heatMax = 0;
      if (heatMap) {
        for (const k of ctx.DESK_KEYS) {
          const cnt = Number(heatMap[k.code] || 0);
          if (cnt > heatMax) heatMax = cnt;
        }
      }
      const hasHeat = heatMax > 0;
      const hasBaked104 = Boolean(ctx.activeGeom && (ctx.activeGeom.deskKbLayout === 'full104' || ctx.activeGeom.deskKbLayout === 'compact74'));
      c.save();

      // Pass 1: Resting keycap grid only when not already baked into full104 keyboard_fg; always draw heatmap tints
      for (const k of ctx.DESK_KEYS) {
        const basePoly = [
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u, k.v),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u + k.uw, k.v),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u + k.uw, k.v + k.vh),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u, k.v + k.vh),
        ];
        if (!hasBaked104) {
          const tone = classifyKeycapTone(k);
          ctx.polyPath(c, basePoly, px, py, kbDrop + 1.15);
          c.fillStyle = tone === 'esc' ? '#93c5fd' : tone === 'enter' ? '#c4b5fd' : tone === 'accent' ? '#a5b4fc' : tone === 'mod' ? '#bdb7dd' : '#cbc7e2';
          c.fill();
          ctx.polyPath(c, basePoly, px, py, kbDrop);
          c.fillStyle = tone === 'esc' ? '#dbeafe' : tone === 'enter' ? '#ede9fe' : tone === 'accent' ? '#e0e7ff' : tone === 'mod' ? '#e6e2f6' : '#fbfaff';
          c.fill();
          c.strokeStyle = 'rgba(59, 42, 82, 0.62)';
          c.lineWidth = Math.max(0.55, 0.56 * sc);
          c.stroke();
          drawKeycapMicroGlyph(c, k, px, py, kbDrop, sc);
        }

        // Heatmap tint strictly inside keycap boundary
        if (hasHeat) {
          const cnt = Number(heatMap[k.code] || 0);
          if (cnt > 0) {
            const intensity = Math.log1p(cnt) / Math.log1p(heatMax);
            ctx.polyPath(c, basePoly, px, py, kbDrop);
            c.fillStyle = ctx.sampleBlueVioletHeat(intensity);
            c.fill();
          }
        }
      }

      // Pass 2: Recessed keycap depression + FLUSH clipped plane glow (ZERO floating stars or oversized halos!)
      for (const k of ctx.DESK_KEYS) {
        const on = ctx.sim.pressedExtended.has(k.code);
        const glow = on ? 1 : (ctx.sim.keyGlows.get(k.code) || 0);
        if (!on && glow <= 0.04) continue;
        const isCenter = ctx.CENTER_KEY_CODES.has(k.code);
        const isPrimaryCenter = ctx.PRIMARY_CENTER_KEYS.has(k.code);
        const dep = Math.max(ctx.sim.keyPressAnim.get(k.code) || 0, glow * 0.55);
        const pressShift = dep * 1.9;
        const basePoly = [
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u, k.v),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u + k.uw, k.v),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u + k.uw, k.v + k.vh),
          ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u, k.v + k.vh),
        ];

        c.save();
        ctx.polyPath(c, basePoly, px, py, kbDrop);
        c.clip();
        // Dark recessed socket shadow along top inside clip
        c.fillStyle = `rgba(30,27,75,${(0.32 + dep * 0.28).toFixed(3)})`;
        c.fill();

        // Depressed keycap surface shifted gently downward inside socket
        ctx.polyPath(c, basePoly, px, py, kbDrop + pressShift);
        const fa = (glow * (isPrimaryCenter ? 0.88 : isCenter ? 0.82 : 0.78)).toFixed(3);
        const rgb = isPrimaryCenter ? '245,158,11' : isCenter ? (k.side === 'right' ? '192,132,252' : '99,102,241') : k.side === 'right' ? '244,114,182' : k.side === 'space' ? '129,140,248' : '56,189,248';
        c.fillStyle = `rgba(${rgb},${fa})`;
        c.fill();

        // Flush keycap-plane edge highlight strictly clipped inside keycap quad
        const [kcx, kcy] = ctx.bilerpQuad(ctx.DESK_KB_QUAD, k.u + k.uw * 0.5, k.v + k.vh * 0.5);
        const hx = px(kcx), hy = py(kcy + kbDrop + pressShift);
        const inRad = Math.max(4, Math.min(18, (k.uw + k.vh) * 140) * sc);
        const rg = c.createRadialGradient(hx, hy, 0.5, hx, hy, inRad);
        rg.addColorStop(0, `rgba(255,255,255,${(0.46 * glow).toFixed(3)})`);
        rg.addColorStop(1, 'rgba(255,255,255,0)');
        c.fillStyle = rg;
        c.fillRect(hx - inRad, hy - inRad, inRad * 2, inRad * 2);

        c.strokeStyle = `rgba(255,255,255,${(0.62 * glow).toFixed(3)})`;
        c.lineWidth = Math.max(0.8, 1.0 * sc);
        ctx.polyPath(c, basePoly, px, py, kbDrop + pressShift);
        c.stroke();
        c.restore();
      }

      // Pass 3: Subtle keycap-plane ripple strictly clipped to DESK_KB_QUAD
      if (ctx.sim.keyRipples.length > 0) {
        c.save();
        ctx.polyPath(c, ctx.DESK_KB_QUAD, px, py, kbDrop);
        c.clip();
        for (const rp of ctx.sim.keyRipples) {
          const p = ctx.clamp(rp.age / Math.max(0.01, rp.dur), 0, 1);
          const [rx, ry] = ctx.bilerpQuad(ctx.DESK_KB_QUAD, rp.u, rp.v);
          const cx = px(rx), cy = py(ry + kbDrop);
          const rad = (8 + ctx.easeOutCubic(p) * 34) * sc;
          const alpha = (1 - p) * (1 - p) * 0.30;
          if (alpha <= 0.01) continue;
          const rg = c.createRadialGradient(cx, cy, 0, cx, cy, rad);
          const rgb = rp.side === 'right' ? '244,114,182' : rp.side === 'space' ? '129,140,248' : '56,189,248';
          rg.addColorStop(0, `rgba(${rgb},${alpha.toFixed(3)})`);
          rg.addColorStop(1, `rgba(${rgb},0)`);
          c.fillStyle = rg;
          c.beginPath(); c.arc(cx, cy, rad, 0, Math.PI * 2); c.fill();
        }
        c.restore();
      }
      c.restore();
    }

    function drawBugSwatGraphic(c, px, py, uiS, kbDrop, t) {
      const bx = px(ctx.sim.bugX), by = py(ctx.sim.bugY + kbDrop);
      c.save();
      if (ctx.sim.bugPhase === 'spot') {
        if (ctx.bugBeetleProp.isLoaded()) {
          const img = ctx.bugBeetleProp.img;
          const w = 32 * uiS, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
          c.translate(bx, by);
          c.rotate(Math.sin(t * 20) * 0.08);
          c.drawImage(img, -w * 0.5, -h * 0.5, w, h);
          c.restore();
          return;
        }
        const bw = 16 * uiS, bh = 11 * uiS; c.strokeStyle = '#1e1b4b'; c.lineWidth = 1.5 * uiS;
        for (let i = 0; i < 3; i++) {
          const lx = (-0.4 + i * 0.4) * bw, w = Math.sin(t * 28 + i) * 2.5 * uiS;
          c.beginPath(); c.moveTo(bx + lx, by - bh * 0.4); c.lineTo(bx + lx - 2 * uiS, by - bh * 0.85 - w);
          c.moveTo(bx + lx, by + bh * 0.4); c.lineTo(bx + lx + 2 * uiS, by + bh * 0.85 + w); c.stroke();
        }
        c.fillStyle = '#ef4444'; c.beginPath(); c.ellipse(bx, by, bw * 0.5, bh * 0.5, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      } else if (ctx.sim.bugPhase === 'slap') {
        const rad = (12 + ctx.sim.bugProgress * 22) * uiS;
        c.strokeStyle = 'rgba(245, 158, 11, 0.85)';
        c.lineWidth = 2.0 * uiS;
        c.beginPath(); c.ellipse(bx, by, rad, rad * 0.72, 0, 0, Math.PI * 2); c.stroke();
        if (ctx.fxPouncePawProp && ctx.fxPouncePawProp.isLoaded()) {
          const pImg = ctx.fxPouncePawProp.img;
          const pw = 48 * uiS;
          const ph = pw * (pImg.naturalHeight / Math.max(1, pImg.naturalWidth));
          c.save();
          c.translate(bx, by);
          c.rotate(-0.18);
          c.drawImage(pImg, -pw * 0.5, -ph * 0.5, pw, ph);
          c.restore();
        } else if (ctx.drawCrystalStar) {
          ctx.drawCrystalStar(c, bx, by, 14 * uiS, t * 6, 1, 0.92);
        }
      }
      c.restore();
    }

    function drawGoodnightLantern(c, px, py, uiS, t) {
      const [lx0, ly0] = ctx.activeGeom.lantern || [375, 558], [wx0, wy0] = ctx.activeGeom.pawWave || [644, 470];
      c.save();
      const lx = px(lx0), ly = py(ly0 + Math.sin(t * 2.5) * 4), lg = c.createRadialGradient(lx, ly, 2, lx, ly, 28 * uiS);
      lg.addColorStop(0, 'rgba(251,191,36,.62)'); lg.addColorStop(1, 'rgba(245,158,11,0)');
      c.fillStyle = lg; c.beginPath(); c.arc(lx, ly, 28 * uiS, 0, Math.PI * 2); c.fill();
      ctx.drawBox(c, lx - 6.5 * uiS, ly - 8.5 * uiS, 13 * uiS, 16 * uiS, 4 * uiS, '#fef08a', '#b45309', 1.4 * uiS);
      if (ctx.sim.goodnightPhase === 'lantern_wave' || ctx.sim.goodnightPhase === 'fade_out') {
        c.translate(px(wx0), py(wy0)); c.rotate((Math.sin(t * 8.5) * 12 * Math.PI) / 180);
        if (ctx.fxPouncePawProp && ctx.fxPouncePawProp.isLoaded()) {
          const pImg = ctx.fxPouncePawProp.img;
          const pw = 52 * uiS;
          const ph = pw * (pImg.naturalHeight / Math.max(1, pImg.naturalWidth));
          c.drawImage(pImg, -pw * 0.5, -ph * 0.5, pw, ph);
        } else if (ctx.drawCrystalStar) {
          ctx.drawCrystalStar(c, 0, 0, 14 * uiS, Math.sin(t * 4) * 0.3, 2, 0.92);
        }
      }
      c.restore();
    }

    function drawStarlightFishBody(c, fx, fy, fScale, fRot, biteCount, t) {
      c.save();
      c.translate(fx, fy);
      c.rotate(fRot);
      c.scale(fScale, fScale);

      // Rising warm aroma wisps
      c.save();
      c.strokeStyle = 'rgba(254,240,138,.64)';
      c.lineWidth = 1.8;
      c.lineCap = 'round';
      for (const ox of [-10, 8]) {
        const w = Math.sin(t * 4.5 + ox) * 4;
        c.beginPath();
        c.moveTo(ox, -20);
        c.quadraticCurveTo(ox + w, -32, ox - w * 0.6, -44);
        c.stroke();
      }
      c.restore();

      if (biteCount > 0) {
        c.beginPath();
        c.rect(-120, -90, 240, 180);
        const bites = [[-32, -2, 23], [-10, 3, 24], [14, -2, 25]];
        for (let b = 0; b < Math.min(3, biteCount); b++) {
          const [bx, by, br] = bites[b];
          c.moveTo(bx + br, by);
          c.arc(bx, by, br, 0, Math.PI * 2);
        }
        c.clip('evenodd');
      }

      // Dorsal & ventral fins with fin rays
      c.fillStyle = '#fde047';
      c.strokeStyle = '#312e81';
      c.lineWidth = 1.8;
      c.beginPath();
      c.moveTo(-12, -17);
      c.quadraticCurveTo(0, -34, 16, -24);
      c.lineTo(14, -14);
      c.closePath();
      c.fill(); c.stroke();
      c.beginPath();
      c.moveTo(-4, 16);
      c.quadraticCurveTo(4, 29, 14, 22);
      c.lineTo(12, 13);
      c.closePath();
      c.fill(); c.stroke();

      // Forked tail fin with lavender-amber shimmer & fin rays
      const tg = c.createLinearGradient(26, -22, 60, 22);
      tg.addColorStop(0, '#f59e0b');
      tg.addColorStop(0.55, '#f472b6');
      tg.addColorStop(1, '#a78bfa');
      c.fillStyle = tg;
      c.beginPath();
      c.moveTo(28, 0);
      c.quadraticCurveTo(44, -18, 58, -22);
      c.quadraticCurveTo(47, -4, 44, 0);
      c.quadraticCurveTo(47, 4, 58, 22);
      c.quadraticCurveTo(44, 18, 28, 0);
      c.closePath();
      c.fill(); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,.55)';
      c.lineWidth = 1.1;
      for (const ty of [-12, 0, 12]) {
        c.beginPath(); c.moveTo(31, 0); c.lineTo(50, ty); c.stroke();
      }

      // Main fusiform fish body with multi-stop golden-amber/lavender glaze
      const bg = c.createLinearGradient(-44, -22, 34, 22);
      bg.addColorStop(0, '#fef08a');
      bg.addColorStop(0.42, '#f59e0b');
      bg.addColorStop(0.75, '#f472b6');
      bg.addColorStop(1, '#818cf8');
      c.fillStyle = bg;
      c.strokeStyle = '#1e1b4b';
      c.lineWidth = 2.0;
      c.beginPath();
      c.moveTo(-44, 0);
      c.bezierCurveTo(-30, -24, 14, -24, 34, 0);
      c.bezierCurveTo(14, 24, -30, 24, -44, 0);
      c.closePath();
      c.fill(); c.stroke();

      // Diamond iridescent scales clipped inside fish body
      c.save();
      c.clip();
      c.strokeStyle = 'rgba(255,255,255,.52)';
      c.fillStyle = 'rgba(224,231,255,.28)';
      c.lineWidth = 1.0;
      for (const [sx0, sy0] of [[-12, -6], [-2, -6], [8, -6], [-7, 5], [3, 5], [13, 5]]) {
        c.beginPath();
        c.moveTo(sx0, sy0 - 5);
        c.lineTo(sx0 + 5, sy0);
        c.lineTo(sx0, sy0 + 5);
        c.lineTo(sx0 - 5, sy0);
        c.closePath();
        c.fill(); c.stroke();
      }
      c.restore();

      // Crisp gill arc & glossy eye glint
      c.strokeStyle = '#312e81';
      c.lineWidth = 1.5;
      c.beginPath();
      c.arc(-18, 0, 10, -Math.PI * 0.35, Math.PI * 0.35);
      c.stroke();
      c.fillStyle = '#1e1b4b';
      c.beginPath(); c.arc(-28, -3, 4.0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(-29.2, -4.4, 1.5, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(-26.8, -1.8, 0.8, 0, Math.PI * 2); c.fill();
      c.restore();
    }

    function drawStarlightFishFeast(c, px, py, sx, sy, sc, t) {
      const el = ctx.sim.fishElapsed;
      if (ctx.sim.fishPhase === 'none') return;
      const portalPos = [ctx.NECK_ANCHOR[0] + 150, ctx.NECK_ANCHOR[1] - 135];
      const mouthPos = [ctx.NECK_ANCHOR[0] + 4, ctx.NECK_ANCHOR[1] - 42];
      const portX = px(portalPos[0]), portY = py(portalPos[1]);

      // 1. Double rotating celestial portal rings + rune ticks + radial burst
      if (el < 2.15) {
        const portalIn = el < 0.45 ? ctx.easeOutCubic(el / 0.45) : el < 1.35 ? 1 : 1 - ctx.smoothStep((el - 1.35) / 0.8);
        if (portalIn > 0.02) {
          c.save();
          c.translate(portX, portY);
          const rad = 64 * sc * portalIn;
          const rg = c.createRadialGradient(0, 0, 2, 0, 0, rad * 1.25);
          rg.addColorStop(0, `rgba(255,253,240,${(0.9 * portalIn).toFixed(3)})`);
          rg.addColorStop(0.45, `rgba(196,181,253,${(0.55 * portalIn).toFixed(3)})`);
          rg.addColorStop(0.8, `rgba(99,102,241,${(0.22 * portalIn).toFixed(3)})`);
          rg.addColorStop(1, 'rgba(99,102,241,0)');
          c.fillStyle = rg;
          c.beginPath(); c.arc(0, 0, rad * 1.25, 0, Math.PI * 2); c.fill();

          c.save();
          c.rotate(t * 1.4);
          c.strokeStyle = `rgba(245,158,11,${(0.92 * portalIn).toFixed(3)})`;
          c.lineWidth = Math.max(1.4, 2.2 * sc);
          c.beginPath(); c.arc(0, 0, rad * 0.78, 0, Math.PI * 2); c.stroke();
          for (let i = 0; i < 12; i++) {
            const a = (i / 12) * Math.PI * 2;
            c.beginPath();
            c.moveTo(Math.cos(a) * rad * 0.68, Math.sin(a) * rad * 0.68);
            c.lineTo(Math.cos(a) * rad * 0.88, Math.sin(a) * rad * 0.88);
            c.stroke();
          }
          c.restore();

          c.save();
          c.rotate(-t * 2.2);
          c.strokeStyle = `rgba(99,102,241,${(0.85 * portalIn).toFixed(3)})`;
          c.lineWidth = Math.max(1.2, 1.8 * sc);
          c.setLineDash([7 * sc, 5 * sc]);
          c.beginPath(); c.arc(0, 0, rad * 0.54, 0, Math.PI * 2); c.stroke();
          c.setLineDash([]);
          c.restore();

          for (let i = 0; i < 4; i++) {
            const a = t * 1.6 + i * (Math.PI * 0.5);
            ctx.drawCrystalStar(c, Math.cos(a) * rad * 0.92, Math.sin(a) * rad * 0.92, 8.5 * sc * portalIn, a, i % 3, 0.92 * portalIn);
          }
          c.restore();
        }
      }

      // 2. Fish emergence -> glide -> munch with 3 progressive bite cutouts
      if (el >= 0.35 && el < 4.0) {
        let fx = portalPos[0], fy = portalPos[1], fScale = 1, fRot = -0.22, biteCount = 0;
        if (el < 1.2) {
          const u = ctx.smoothStep((el - 0.35) / 0.85);
          fScale = ctx.lerp(0.18, 1.05, u);
          fy += Math.sin(t * 4) * 5;
          fRot = -0.24 + Math.sin(t * 3) * 0.06;
        } else if (el < 2.2) {
          const u = ctx.easeInOutCubic((el - 1.2) / 1.0);
          fx = ctx.lerp(portalPos[0], mouthPos[0], u);
          fy = ctx.lerp(portalPos[1], mouthPos[1], u) - Math.sin(u * Math.PI) * 58;
          fScale = ctx.lerp(1.05, 1.12, u);
          fRot = ctx.lerp(-0.24, -0.14, u);
        } else {
          const mEl = el - 2.2;
          fx = mouthPos[0] + Math.sin(mEl * 10) * 4;
          fy = mouthPos[1] - Math.abs(Math.sin(mEl * 11.5)) * 7;
          fScale = 1.12 * (1 - ctx.clamp((el - 3.65) / 0.35, 0, 0.85));
          fRot = -0.14 + Math.sin(mEl * 13) * 0.12;
          biteCount = el < 2.55 ? 0 : el < 3.05 ? 1 : el < 3.55 ? 2 : 3;
        }
        if (ctx.starFishProp.isLoaded()) {
          c.save();
          c.translate(px(fx), py(fy));
          c.rotate(fRot);
          c.scale(fScale, fScale);
          if (biteCount > 0) {
            c.beginPath();
            c.rect(-120 * sc, -90 * sc, 240 * sc, 180 * sc);
            const bites = [[-32, -2, 23], [-10, 3, 24], [14, -2, 25]];
            for (let b = 0; b < Math.min(3, biteCount); b++) {
              const [bx0, by0, br0] = bites[b];
              c.moveTo((bx0 + br0) * sc, by0 * sc);
              c.arc(bx0 * sc, by0 * sc, br0 * sc, 0, Math.PI * 2);
            }
            c.clip('evenodd');
          }
          const img = ctx.starFishProp.img;
          const w = 96 * sc, h = w * (img.naturalHeight / Math.max(1, img.naturalWidth));
          c.drawImage(img, -w * 0.5, -h * 0.5, w, h);
          c.restore();
        } else {
          drawStarlightFishBody(c, px(fx), py(fy), sc * fScale, fRot, biteCount, t);
        }
      }

      // 3. Starburst golden-pink crumb particles
      for (const cr of ctx.sim.fishCrumbs) {
        const p = ctx.clamp(cr.age / Math.max(0.01, cr.dur), 0, 1);
        const al = (1 - p) * (1 - p) * 0.92;
        if (al <= 0.02) continue;
        const cxp = px(cr.x + cr.vx * cr.age);
        const cyp = py(cr.y + cr.vy * cr.age + 45 * cr.age * cr.age);
        if (cr.kind === 'star') {
          ctx.drawCrystalStar(c, cxp, cyp, cr.size * 1.45 * sc, cr.rot + cr.age * 4, cr.pal, al);
        } else {
          c.save();
          c.globalAlpha *= al;
          c.fillStyle = cr.pal === 0 ? '#fde047' : cr.pal === 1 ? '#f472b6' : '#f59e0b';
          c.beginPath(); c.arc(cxp, cyp, cr.size * sc, 0, Math.PI * 2); c.fill();
          c.restore();
        }
      }

      // 4. Bloom finale celestial ring & crystal blossom
      if (ctx.sim.fishPhase === 'bloom' && el >= 4.0) {
        const bp = ctx.clamp((el - 4.0) / 1.4, 0, 1);
        const bx = px(ctx.ANCHOR_HEAD[0]), by = py(ctx.ANCHOR_HEAD[1] + 95);
        const br = (28 + ctx.easeOutCubic(bp) * 145) * sc;
        const bal = (1 - bp) * 0.85;
        if (bal > 0.02) {
          c.save();
          c.strokeStyle = `rgba(251,191,36,${bal.toFixed(3)})`;
          c.lineWidth = Math.max(1.2, 2.5 * sc * (1 - bp * 0.5));
          c.beginPath(); c.arc(bx, by, br, 0, Math.PI * 2); c.stroke();
          for (let i = 0; i < 8; i++) {
            const a = (i / 8) * Math.PI * 2 + bp * 0.8;
            ctx.drawCrystalStar(c, bx + Math.cos(a) * br, by + Math.sin(a) * br * 0.85, (10 - bp * 4) * sc, a, i % 3, bal);
          }
          c.restore();
        }
      }
    }

    function drawSqueezedPeek(c, dims) {
      const s = ctx.state.scale, t = ctx.sim.t;
      if (!ctx.atlasLoaded || !ctx.activeLayers) return;
      const isV6 = ctx.isHybridV6Manifest(ctx.activeManifest);
      const ledgeY = dims.h - 2.5 * s;
      const cx = dims.w * 0.55, peekTop = 2 * s, ph = Math.max(20, ledgeY - peekTop);
      const peekCx = ctx.PEEK_CENTER_X, peekTopY = ctx.PEEK_ORIGIN_Y;
      // Stop v6 peek cleanly above the hollow neck arch (y=401+) in head_base so zero gray gap shows through chest/neck
      const effSpan = isV6 ? Math.min(ctx.PEEK_SPAN, Math.max(220, 396 - peekTopY)) : ctx.PEEK_SPAN;
      const scale = ph / Math.max(1, effSpan);
      const px = (kx) => cx + (kx - peekCx) * scale, py = (ky) => peekTop + (ky - peekTopY) * scale;
      const drawPeekLayer = (name, rotDeg = 0, piv = null, tx = 0, ty = 0, alpha = 1) => {
        const meta = ctx.activeLayers[name];
        if (!meta || alpha <= 0.01) return;
        c.save();
        if (alpha < 0.999) c.globalAlpha *= ctx.clamp(alpha, 0, 1);
        if (rotDeg && piv) { c.translate(px(piv[0]), py(piv[1])); c.rotate((rotDeg * Math.PI) / 180); c.translate(-px(piv[0]), -py(piv[1])); }
        c.drawImage(ctx.atlasImg, ...meta.atlas, px(meta.orig[0] + tx), py(meta.orig[1] + ty), meta.orig[2] * scale, meta.orig[3] * scale);
        c.restore();
      };
      const earWag = Math.sin(t * 4.5) * 4.2;
      c.save(); c.beginPath(); c.rect(0, peekTop, dims.w, ph); c.clip();
      if (isV6) drawPeekLayer('torso_body');
      drawPeekLayer('ear_left', -earWag, ctx.PIVOTS.ear_left || [412, 178]);
      drawPeekLayer('ear_right', earWag, ctx.PIVOTS.ear_right || [612, 176]);
      drawPeekLayer('head_base');
      if (isV6) {
        const peekExprs = ctx.selectActiveV6Expr(ctx.activeLayers, {
          blinkMix: ctx.sim.blinkSmoothMix,
          happyMix: ctx.sim.happyMix,
          idleAction: 'peek_master',
        });
        for (const [eName, eAlpha] of peekExprs) {
          drawPeekLayer(eName, 0, null, 0, 0, eAlpha);
        }
      } else if (ctx.activeLayers.sclera_L) {
        drawPeekLayer('blush');
        drawPeekLayer('sclera_L');
        drawPeekLayer('sclera_R');
        drawPeekLayer('eye_iris_L', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eye_iris_R', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eye_highlight_L', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eye_highlight_R', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eyelid_upper_L');
        drawPeekLayer('eyelid_upper_R');
        drawPeekLayer('eyelid_lower_L');
        drawPeekLayer('eyelid_lower_R');
        drawPeekLayer('brow_L');
        drawPeekLayer('brow_R');
        drawPeekLayer('mouth_closed');
        drawPeekLayer('hair_bangs_front');
      } else {
        drawPeekLayer('eye_iris_L', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eye_iris_R', 0, null, ctx.sim.lookX * ctx.IRIS_MAX.maxX * 0.7, ctx.sim.lookY * ctx.IRIS_MAX.maxY * 0.7);
        drawPeekLayer('eye_lids_mask');
      }
      drawPeekLayer('ahoge', Math.sin(t * 3.5) * 5, ctx.PIVOTS.ahoge || [510, 126]);
      if (ctx.activeLayers.peek_hand_L) {
        const mL = ctx.activeLayers.peek_hand_L;
        const pvL = ctx.PIVOTS.peek_hand_L || [mL.orig[0] + mL.orig[2] * 0.5, mL.orig[1] + mL.orig[3] * 0.6];
        drawPeekLayer('peek_hand_L', Math.sin(t * 3.8) * 2.5, pvL, Math.sin(t * 2.8) * 1.2, Math.sin(t * 4.2) * 3.0);
      }
      if (ctx.activeLayers.peek_hand_R) {
        const mR = ctx.activeLayers.peek_hand_R;
        const pvR = ctx.PIVOTS.peek_hand_R || [mR.orig[0] + mR.orig[2] * 0.5, mR.orig[1] + mR.orig[3] * 0.6];
        drawPeekLayer('peek_hand_R', -Math.cos(t * 3.8) * 2.5, pvR, -Math.sin(t * 2.8) * 1.2, Math.cos(t * 4.2) * 3.0);
      }
      c.restore();
      const lg = c.createLinearGradient(cx - 86 * s, ledgeY, cx + 86 * s, ledgeY);
      lg.addColorStop(0.0, 'rgba(129,140,248,0)');
      lg.addColorStop(0.2, 'rgba(129,140,248,.78)');
      lg.addColorStop(0.5, 'rgba(244,114,182,.88)');
      lg.addColorStop(0.8, 'rgba(56,189,248,.78)');
      lg.addColorStop(1.0, 'rgba(56,189,248,0)');
      c.save();
      c.strokeStyle = lg;
      c.lineWidth = Math.max(1.8, 2.6 * s);
      c.lineCap = 'round';
      c.beginPath(); c.moveTo(cx - 88 * s, ledgeY); c.lineTo(cx + 88 * s, ledgeY); c.stroke();
      c.restore();
    }
    return {
      drawBugSwatGraphic,
      drawDeskKeyboardOverlay,
      drawGoodnightLantern,
      drawSqueezedPeek,
      drawStarlightFishFeast,
      syncDeskKeyboardOverlayLayer,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
