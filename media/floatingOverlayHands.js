(function initGeminiCat_createHandsRenderer(global) {
  'use strict';
  const parts = (global.__GeminiCatOverlayParts = global.__GeminiCatOverlayParts || {});
  parts.createHandsRenderer = function createHandsRenderer(ctx) {
    function getKeycapStagePos(code, sideHint = 'left') {
      const m = ctx.DESK_KEY_BY_CODE.get(code) || ctx.DESK_KEY_BY_CODE.get(sideHint === 'right' ? 'KeyJ' : 'KeyF');
      const u = code === 'Space' ? m.u + m.uw * (sideHint === 'right' ? 0.68 : 0.32) : m.u + m.uw * 0.5;
      const v = m.v + m.vh * (code === 'Space' ? 0.44 : 0.52);
      return ctx.bilerpQuad(ctx.DESK_KB_QUAD, u, v);
    }

    function solveTwoBoneIK2D(sh, tgt, l1, l2, bendSign) {
      const dx = tgt[0] - sh[0];
      const dy = tgt[1] - sh[1];
      const dRaw = Math.hypot(dx, dy) || 1;
      const d = ctx.clamp(dRaw, Math.max(10, Math.abs(l1 - l2) + 4), Math.max(16, l1 + l2 - 3));
      const ux = dx / dRaw;
      const uy = dy / dRaw;
      const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
      const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
      const pxp = -uy * bendSign;
      const pyp = ux * bendSign;
      const el = [sh[0] + ux * a + pxp * h, sh[1] + uy * a + pyp * h];
      const wr = [sh[0] + ux * d, sh[1] + uy * d];
      return { elbow: el, wrist: wr };
    }

    function getKbBounds() {
      if (Array.isArray(ctx.DESK_KB_QUAD) && ctx.DESK_KB_QUAD.length === 4) {
        const xs = ctx.DESK_KB_QUAD.map((p) => Number(p[0]) || 0);
        const ys = ctx.DESK_KB_QUAD.map((p) => Number(p[1]) || 0);
        return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
      }
      return { minX: 268, maxX: 713, minY: 761, maxY: 828 };
    }

    function getActiveHandStyle() {
      const hs = ctx.activeGeom.handStyle || {};
      return {
        skinStops: Array.isArray(hs.skinStops) && hs.skinStops.length >= 3 ? hs.skinStops : ['#fff3ee', '#fde6dc', '#fad3c8'],
        blushRgb: Array.isArray(hs.blushRgb) && hs.blushRgb.length >= 3 ? hs.blushRgb : [244, 143, 177],
        inkColor: hs.inkColor || ctx.SKIN_INK,
        cuffColor: hs.cuffColor || '#f8f5ff',
        cuffInk: hs.cuffInk || '#4c3566',
        sleeveColor: hs.sleeveColor || '#62498e',
        fingerScale: Number(hs.fingerScale) || 1.0,
        wristOffset: Number(hs.wristOffset) || 10.0,
      };
    }

    function stepTenFingers(dt, snap = false) {
      const expRate = (cur, tgt, rate) => (snap ? tgt : cur + (tgt - cur) * (1 - Math.exp(-dt * rate)));
      const sides = ['left', 'right'];
      const kbB = getKbBounds();
      const midX = Number(ctx.PIVOTS.torso_body?.[0] ?? ctx.HIP_ANCHOR[0] ?? 500);
      const homeCenterY = (getKeycapStagePos('KeyF', 'left')[1] + getKeycapStagePos('KeyJ', 'right')[1]) * 0.5;
      for (const side of sides) {
        const activeByFinger = Array(5).fill(null);
        for (const c of ctx.sim.pressedExtended) {
          const km = ctx.KEY_FINGER_MAP[c];
          if (!km) continue;
          const resolvedSide = km.side === 'space' ? ctx.sim.spaceActiveSide : km.side;
          if (resolvedSide === side) activeByFinger[km.finger] = c;
        }
        const pulse = side === 'left' ? ctx.sim.leftTapPulse : ctx.sim.rightTapPulse;
        const lastCode = ctx.sim.lastTypedKeyBySide?.[side];
        if (!activeByFinger.some(Boolean) && pulse > 0.35 && lastCode) {
          const km = ctx.KEY_FINGER_MAP[lastCode];
          if (km && (km.side === side || (km.side === 'space' && ctx.sim.spaceActiveSide === side))) {
            activeByFinger[km.finger] = lastCode;
          }
        }
        // Compute compact palm anchor X near active key so idle fingers stay naturally clustered
        const fMapLocal = side === 'left' ? [15, 7.5, 0, -7.5, -14.5] : [-15, -7.5, 0, 7.5, 14.5];
        const sideKey = side === 'left' ? 'L' : 'R';
        let palmAnchorX = Number(ctx.ARM_KINEMATICS[sideKey]?.keyboardHome?.[0] ?? (side === 'left' ? 392 : 608));
        let palmAnchorY = homeCenterY;
        let actSumX = 0, actSumY = 0, actCnt = 0;
        for (let fi = 0; fi < 5; fi++) {
          if (!activeByFinger[fi]) continue;
          const [kx, ky] = getKeycapStagePos(activeByFinger[fi], side);
          actSumX += kx - fMapLocal[fi];
          actSumY += ky;
          actCnt += 1;
        }
        if (actCnt > 0) {
          palmAnchorX = ctx.clamp(actSumX / actCnt, side === 'left' ? kbB.minX - 8 : midX + 18, side === 'left' ? midX - 18 : kbB.maxX + 8);
          palmAnchorY = ctx.clamp(actSumY / actCnt, kbB.minY - 6, kbB.maxY + 12);
        }
        const anyActive = actCnt > 0;
        const list = ctx.sim.fingers[side];
        for (let fi = 0; fi < 5; fi++) {
          const f = list[fi];
          const actCode = activeByFinger[fi];
          const [defX, defY] = getKeycapStagePos(ctx.HOME_FINGER_KEYS[side][fi], side);
          const clusterX = palmAnchorX + fMapLocal[fi];
          const clusterY = palmAnchorY + ctx.PALM_LOCAL_REST_Y[fi];
          const [kx, ky] = actCode ? getKeycapStagePos(actCode, side) : [ctx.lerp(defX, clusterX, 0.86), ctx.lerp(defY, clusterY, 0.86)];
          const isPressing = Boolean(actCode);
          const liftTgt = !isPressing && anyActive ? 1 : 0;
          f.x = expRate(f.x, kx, 28);
          f.y = expRate(f.y, ky, 28);
          f.press = expRate(f.press, isPressing ? 1 : 0, isPressing ? 42 : 18);
          f.lift = expRate(f.lift, liftTgt, 20);
          f.code = actCode || ctx.HOME_FINGER_KEYS[side][fi];
          f.active = isPressing;
        }
      }
    }

    function strokeFingerCapsules(c, list, extraPadW, styleOrGradFn, inkMode = false, blushRgb = [244, 143, 177]) {
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (const f of list) {
        const col = typeof styleOrGradFn === 'function' ? styleOrGradFn(f) : styleOrGradFn;
        c.strokeStyle = col;
        c.lineWidth = Math.max(0.4, f.rBase * 2 + extraPadW);
        c.beginPath(); c.moveTo(f.kx, f.ky); c.lineTo(f.mx, f.my); c.stroke();
        c.lineWidth = Math.max(0.4, f.rTip * 2 + extraPadW);
        c.beginPath(); c.moveTo(f.mx, f.my); c.lineTo(f.tx, f.ty); c.stroke();
        if (!inkMode) {
          if (f.blush > 0.05) {
            c.save();
            c.fillStyle = `rgba(${blushRgb[0]}, ${blushRgb[1]}, ${blushRgb[2]}, ${(0.18 * f.blush).toFixed(3)})`;
            c.beginPath(); c.arc(f.tx, f.ty, f.rTip * 0.86, 0, Math.PI * 2); c.fill();
            c.restore();
          }
          if (f.nail !== false) {
            const dx2 = f.tx - f.mx, dy2 = f.ty - f.my;
            const nailX = ctx.lerp(f.mx, f.tx, 0.72), nailY = ctx.lerp(f.my, f.ty, 0.72);
            c.fillStyle = 'rgba(255, 255, 255, 0.82)';
            c.beginPath(); c.ellipse(nailX, nailY, f.rTip * 0.42, f.rTip * 0.28, Math.atan2(dy2, dx2), 0, Math.PI * 2); c.fill();
          }
        }
      }
    }

    function renderUnifiedHand(c, px, py, sc, palmPathFn, palmGradFn, fingersRaw, { palmBlush = null, inkScale = 1.0, handStyle = null } = {}) {
      const hs = handStyle || getActiveHandStyle();
      const fScale = hs.fingerScale || 1.0;
      const inkCol = hs.inkColor || ctx.SKIN_INK;
      const [stop0, stop1, stop2] = hs.skinStops;
      const inkW = ctx.clamp(1.28 * sc * inkScale, 0.50, 1.65);
      const sepW = ctx.clamp(0.56 * sc, 0.34, 0.82);
      const fingersPx = fingersRaw.map((f) => ({
        ...f,
        kx: px(f.kx), ky: py(f.ky), mx: px(f.mx), my: py(f.my), tx: px(f.tx), ty: py(f.ty),
        rBase: (f.rBase ?? ctx.FINGER_BASE_R[f.fi ?? 1]) * sc * fScale * (f.rMul ?? 1),
        rTip: (f.rTip ?? ctx.FINGER_TIP_R[f.fi ?? 1]) * sc * fScale * (f.rMul ?? 1),
        blush: f.blush ?? 0,
      }));
      const makeFingerGrad = (f) => {
        const g = c.createLinearGradient(f.kx, f.ky, f.tx, f.ty);
        g.addColorStop(0, stop0);
        g.addColorStop(0.56, stop1);
        g.addColorStop(1, f.blush > 0.28 ? '#f8bcc0' : stop2);
        return g;
      };

      // Pass 1: Unified outer silhouette contour (zero dark bleed into neighbor fingers)
      c.save();
      palmPathFn();
      c.fillStyle = inkCol;
      c.fill();
      c.strokeStyle = inkCol;
      c.lineWidth = inkW * 2;
      c.lineJoin = 'round';
      c.stroke();
      strokeFingerCapsules(c, fingersPx, inkW * 2, inkCol, true, hs.blushRgb);
      c.restore();

      // Pass 2: Luminous porcelain-peach palm interior fill + soft center warmth
      c.save();
      palmPathFn();
      c.fillStyle = palmGradFn();
      c.fill();
      if (palmBlush) palmBlush();
      c.restore();

      // Pass 3: Fingers ordered with delicate translucent separator line + bright peach fill
      c.save();
      c.lineCap = 'round';
      c.lineJoin = 'round';
      for (const f of fingersPx) {
        c.strokeStyle = 'rgba(116, 84, 116, 0.42)';
        c.lineWidth = f.rBase * 2 + sepW * 2;
        c.beginPath(); c.moveTo(f.kx, f.ky); c.lineTo(f.mx, f.my); c.stroke();
        c.lineWidth = f.rTip * 2 + sepW * 2;
        c.beginPath(); c.moveTo(f.mx, f.my); c.lineTo(f.tx, f.ty); c.stroke();
        strokeFingerCapsules(c, [f], 0, makeFingerGrad, false, hs.blushRgb);
      }
      c.restore();
    }

    function drawScallopedLaceCuff(c, px, py, sc, wx, wy, dirX, dirY, hs) {
      const fScale = hs.fingerScale || 1.0;
      const nx = -dirY, ny = dirX;
      c.save();
      c.fillStyle = hs.cuffColor || '#f8f5ff';
      c.strokeStyle = hs.cuffInk || '#4c3566';
      c.lineWidth = Math.max(0.7, 1.05 * sc);
      for (let li = -2; li <= 2; li++) {
        const lx = wx + nx * (li * 6.4 * fScale) - dirX * 1.5;
        const ly = wy + ny * (li * 6.4 * fScale) - dirY * 1.5;
        c.beginPath();
        c.arc(px(lx), py(ly), 4.1 * fScale * sc, 0, Math.PI * 2);
        c.fill();
        c.stroke();
      }
      c.restore();
    }

    function drawArticulatedAnimeHand(c, opts) {
      if (ctx.isHybridV6Manifest(ctx.activeManifest)) return;
      const { mode, sideSign, px, py, sc, alpha = 1 } = opts;
      if (alpha <= 0.02) return;
      const hs = getActiveHandStyle();
      const fScale = hs.fingerScale;
      const [stop0, stop1, stop2] = hs.skinStops;
      const [bR, bG, bB] = hs.blushRgb;
      c.save();
      c.globalAlpha *= alpha;

      if (mode === 'desk') {
        const { joint, fingers, postureMix = 0, kbDrop = 0, tapPulse = 0 } = opts;
        if (!joint || !joint.wrist || !fingers) { c.restore(); return; }
        const ang = joint.forearmAngle ?? Math.PI * 0.5;
        const fx = Math.cos(ang), fy = Math.sin(ang);
        const wx0 = joint.wrist[0] - fx * 3.5, wy0 = joint.wrist[1] - fy * 3.5;
        let fSumX = 0, fSumY = 0;
        for (let i = 0; i < 5; i++) { fSumX += fingers[i].x; fSumY += fingers[i].y; }
        const fCentX = fSumX / 5, fCentY = fSumY / 5;
        const idlePalmX = wx0 + fx * 15 * fScale, idlePalmY = wy0 + fy * 15 * fScale;
        const deskPalmX = ctx.lerp(wx0, fCentX, 0.56), deskPalmY = ctx.clamp(wy0 + 16, wy0 + 10, fCentY - 10);
        const palmX = ctx.lerp(idlePalmX, deskPalmX, postureMix);
        const palmY = ctx.lerp(idlePalmY, deskPalmY, postureMix);
        const tiltRad = ctx.lerp(ang - Math.PI * 0.5, ctx.clamp((fCentX - wx0) * 0.008, -0.20, 0.20), postureMix);
        const cR = Math.cos(tiltRad), sR = Math.sin(tiltRad);
        const rotPt = (lx, ly) => [palmX + (lx * cR - ly * sR) * fScale, palmY + (lx * sR + ly * cR) * fScale];

        if (postureMix > 0.15) {
          c.fillStyle = `rgba(79, 70, 229, ${(0.08 * postureMix).toFixed(3)})`;
          c.beginPath();
          c.ellipse(px(palmX), py(palmY + 14 + kbDrop), 24 * fScale * sc, 10 * fScale * sc, tiltRad, 0, Math.PI * 2);
          c.fill();
        }

        // Align wrist width strictly in palm local X frame (prevents bowtie crossing!)
        let wPerpX = -fy, wPerpY = fx;
        if (wPerpX * cR + wPerpY * sR < 0) { wPerpX = -wPerpX; wPerpY = -wPerpY; }
        const wLx = wx0 - wPerpX * 16.0 * fScale, wLy = wy0 - wPerpY * 16.0 * fScale;
        const wRx = wx0 + wPerpX * 16.0 * fScale, wRy = wy0 + wPerpY * 16.0 * fScale;
        const [pRimL0, pRimL1] = rotPt(-22.5, 2);
        const [pRimR0, pRimR1] = rotPt(22.5, 2);
        const [pBotL0, pBotL1] = rotPt(-20.0, 11);
        const [pBotR0, pBotR1] = rotPt(20.0, 11);
        const [pMidBot0, pMidBot1] = rotPt(0, 14);

        const palmPathFn = () => {
          c.beginPath();
          c.moveTo(px(wLx), py(wLy));
          c.quadraticCurveTo(px(pRimL0), py(pRimL1), px(pBotL0), py(pBotL1));
          c.quadraticCurveTo(px(pMidBot0), py(pMidBot1), px(pBotR0), py(pBotR1));
          c.quadraticCurveTo(px(pRimR0), py(pRimR1), px(wRx), py(wRy));
          c.closePath();
        };
        const palmGradFn = () => {
          const g = c.createLinearGradient(px(wx0), py(wy0), px(pMidBot0), py(pMidBot1));
          g.addColorStop(0, stop0);
          g.addColorStop(0.58, stop1);
          g.addColorStop(1, stop2);
          return g;
        };
        const palmBlush = () => {
          c.save();
          c.fillStyle = `rgba(${bR}, ${bG}, ${bB}, 0.14)`;
          c.beginPath(); c.ellipse(px(palmX), py(palmY + 6), 11 * fScale * sc, 5 * fScale * sc, tiltRad, 0, Math.PI * 2); c.fill();
          c.restore();
        };

        const kLayout = [
          [sideSign * -18.5, 2.0],
          [sideSign * -11.5, 7.2],
          [sideSign * -3.2, 8.8],
          [sideSign * 5.2, 8.0],
          [sideSign * 13.5, 5.4],
        ];
        const restOff = [
          [sideSign * -5.5, 13.5],
          [sideSign * -1.8, 19.0],
          [sideSign * 0.8, 20.5],
          [sideSign * 2.8, 19.0],
          [sideSign * 4.5, 15.5],
        ];
        const fingersRaw = [];
        for (let fi = 0; fi < 5; fi++) {
          const f = fingers[fi];
          const [kx, ky] = rotPt(kLayout[fi][0], kLayout[fi][1]);
          const [rx, ry] = rotPt(kLayout[fi][0] + restOff[fi][0], kLayout[fi][1] + restOff[fi][1]);
          const hoverLift = (1 - f.press) * 7.5 + f.lift * 3.0;
          const dx = f.x, dy = f.y + kbDrop - hoverLift;
          let tx = ctx.lerp(rx, dx, postureMix);
          let ty = ctx.lerp(ry, dy, postureMix);
          const vdx = tx - kx, vdy = ty - ky;
          const vLen = Math.hypot(vdx, vdy) || 1;
          const maxL = ctx.FINGER_MAX_LEN[fi] * fScale;
          if (vLen > maxL) {
            tx = kx + (vdx / vLen) * maxL;
            ty = ky + (vdy / vLen) * maxL;
          }
          const archUp = (1 - 0.58 * f.press) * (fi === 0 ? 4.0 : 6.8) * fScale;
          const mx = ctx.lerp(kx, tx, 0.52);
          const my = ctx.lerp(ky, ty, 0.52) - archUp;
          fingersRaw.push({ fi, press: f.press, kx, ky, mx, my, tx, ty, blush: Math.max(f.press, tapPulse * 0.45) });

          if (postureMix > 0.12) {
            const surfY = f.y + kbDrop;
            const shAlpha = (0.08 + f.press * 0.22) * postureMix;
            const shRx = ctx.lerp(7.8, 5.4, f.press) * fScale * sc;
            const shRy = ctx.lerp(3.4, 2.4, f.press) * fScale * sc;
            c.fillStyle = `rgba(49, 46, 129, ${shAlpha.toFixed(3)})`;
            c.beginPath();
            c.ellipse(px(tx), py(surfY + 1.5), shRx, shRy, 0, 0, Math.PI * 2);
            c.fill();
            if (f.press > 0.45) {
              c.strokeStyle = sideSign < 0
                ? `rgba(56, 189, 248, ${(f.press * 0.72).toFixed(3)})`
                : `rgba(244, 114, 182, ${(f.press * 0.72).toFixed(3)})`;
              c.lineWidth = Math.max(0.8, 1.2 * sc);
              c.beginPath(); c.ellipse(px(tx), py(surfY), 7.5 * fScale * sc, 3.6 * fScale * sc, 0, 0, Math.PI * 2); c.stroke();
            }
          }
        }
        fingersRaw.sort((a, b) => a.press - b.press);
        renderUnifiedHand(c, px, py, sc, palmPathFn, palmGradFn, fingersRaw, { palmBlush, handStyle: hs });
        if (isV6) drawScallopedLaceCuff(c, px, py, sc, wx0, wy0, fx, fy, hs);
      } else if (mode === 'grasp') {
        const { wristPt, aimAng, grabCurl = 0 } = opts;
        const wx = wristPt[0], wy = wristPt[1];
        const ux = Math.cos(aimAng), uy = Math.sin(aimAng);
        const nx = -uy * sideSign, ny = ux * sideSign;
        const palmLen = ctx.lerp(19, 15, grabCurl) * fScale;
        const px0 = wx + ux * palmLen, py0 = wy + uy * palmLen;

        const palmPathFn = () => {
          c.save();
          c.translate(px(px0), py(py0));
          c.rotate(aimAng);
          c.beginPath(); c.ellipse(0, 0, 19.0 * fScale * sc, 17.0 * fScale * sc, 0, 0, Math.PI * 2);
          c.restore();
        };
        const palmGradFn = () => {
          const g = c.createLinearGradient(px(wx), py(wy), px(px0), py(py0));
          g.addColorStop(0, stop0);
          g.addColorStop(0.65, stop1);
          g.addColorStop(1, stop2);
          return g;
        };
        const palmBlush = () => {
          c.save();
          c.translate(px(px0), py(py0));
          c.rotate(aimAng);
          c.fillStyle = `rgba(${bR}, ${bG}, ${bB}, 0.24)`;
          c.beginPath(); c.ellipse(3.5 * fScale * sc, 0, 10.5 * fScale * sc, 8.8 * fScale * sc, 0, 0, Math.PI * 2); c.fill();
          c.restore();
        };
        const splaySpecs = [
          { kU: 2, kN: -15.5, baseA: -0.92, splayA: -1.18, reach: 38, curlIn: 0.76 },
          { kU: 15, kN: -9.8, baseA: -0.26, splayA: -0.46, reach: 50, curlIn: 0.96 },
          { kU: 17, kN: -1.8, baseA: 0.02, splayA: -0.02, reach: 54, curlIn: 1.00 },
          { kU: 15, kN: 6.8, baseA: 0.28, splayA: 0.44, reach: 49, curlIn: 0.94 },
          { kU: 10, kN: 14.0, baseA: 0.56, splayA: 0.86, reach: 40, curlIn: 0.86 },
        ];
        const fingersRaw = [];
        for (let fi = 4; fi >= 0; fi--) {
          const sp = splaySpecs[fi];
          const kx = px0 + (ux * sp.kU + nx * sp.kN) * fScale;
          const ky = py0 + (uy * sp.kU + ny * sp.kN) * fScale;
          const fAng = aimAng + ctx.lerp(sp.splayA, sp.baseA * 0.45, grabCurl) * sideSign;
          const outLen = ctx.lerp(sp.reach, sp.reach * 0.54, grabCurl) * fScale;
          const mx = kx + Math.cos(fAng) * (outLen * 0.62);
          const my = ky + Math.sin(fAng) * (outLen * 0.62);
          const hookAng = fAng + (-0.18 + grabCurl * sp.curlIn * 1.15) * (fi === 0 ? -sideSign : sideSign);
          const seg2Len = ctx.lerp(sp.reach * 0.46, sp.reach * 0.36, grabCurl) * fScale;
          fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(hookAng) * seg2Len, ty: my + Math.sin(hookAng) * seg2Len, rMul: 1.08, blush: 0.68 });
        }
        renderUnifiedHand(c, px, py, sc, palmPathFn, palmGradFn, fingersRaw, { palmBlush, handStyle: hs });
        if (isV6) drawScallopedLaceCuff(c, px, py, sc, wx, wy, ux, uy, hs);
      } else if (mode === 'chin_cup' || mode === 'paw_curl' || mode === 'palm_warm' || mode === 'desk_fold' || mode === 'point_up') {
        const { wristPt, aimAng = -Math.PI * 0.5 } = opts;
        const wx = wristPt[0], wy = wristPt[1];
        const ux = Math.cos(aimAng), uy = Math.sin(aimAng);
        const nx = -uy * sideSign, ny = ux * sideSign;
        const palmDist = (mode === 'desk_fold' ? 14 : 16) * fScale;
        const px0 = wx + ux * palmDist, py0 = wy + uy * palmDist;
        const palmRx = (mode === 'paw_curl' ? 17.5 : mode === 'palm_warm' ? 16.5 : 18.0) * fScale;
        const palmRy = (mode === 'paw_curl' ? 16.0 : mode === 'desk_fold' ? 14.5 : 15.5) * fScale;

        const palmPathFn = () => {
          c.save();
          c.translate(px(px0), py(py0));
          c.rotate(aimAng);
          c.beginPath(); c.ellipse(0, 0, palmRx * sc, palmRy * sc, 0, 0, Math.PI * 2);
          c.restore();
        };
        const palmGradFn = () => {
          const g = c.createLinearGradient(px(wx), py(wy), px(px0), py(py0));
          g.addColorStop(0, stop0);
          g.addColorStop(0.6, stop1);
          g.addColorStop(1, stop2);
          return g;
        };
        const palmBlush = () => {
          c.save();
          c.translate(px(px0), py(py0));
          c.rotate(aimAng);
          c.fillStyle = mode === 'paw_curl' ? `rgba(${bR}, ${bG}, ${bB}, 0.34)` : `rgba(${bR}, ${bG}, ${bB}, 0.20)`;
          c.beginPath(); c.ellipse(2 * fScale * sc, 0, 9.5 * fScale * sc, 7.2 * fScale * sc, 0, 0, Math.PI * 2); c.fill();
          c.restore();
        };

        const fingersRaw = [];
        if (mode === 'chin_cup') {
          // Gentle cupped anime fingers cradling right jawline
          const specs = [
            [0, 1.5, -13.5, -0.55, -0.35, 19, 13],
            [1, 11.5, -8.5, -0.38, -0.62, 18, 13],
            [2, 13.5, -1.8, -0.32, -0.58, 19, 14],
            [3, 12.0, 5.0, -0.22, -0.52, 18, 13],
            [4, 8.5, 11.2, -0.10, -0.46, 15, 11],
          ];
          for (const [fi, ku, kn, a1, a2, l1, l2] of specs) {
            const kx = px0 + (ux * ku + nx * kn) * fScale, ky = py0 + (uy * ku + ny * kn) * fScale;
            const b1 = aimAng + a1 * sideSign;
            const mx = kx + Math.cos(b1) * l1 * fScale, my = ky + Math.sin(b1) * l1 * fScale;
            const b2 = b1 + a2 * sideSign;
            fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(b2) * l2 * fScale, ty: my + Math.sin(b2) * l2 * fScale, rMul: 1.06, blush: 0.55 });
          }
        } else if (mode === 'paw_curl') {
          const specs = [
            [0, 3, -12, -0.82, 0.52, 14, 10],
            [1, 11, -7.5, -0.28, 1.15, 13, 10],
            [2, 12.5, -1.5, -0.05, 1.18, 14, 11],
            [3, 11.5, 5.0, 0.16, 1.15, 13, 10],
            [4, 8.5, 10.8, 0.38, 1.10, 11, 9],
          ];
          for (const [fi, ku, kn, a1, curlA, l1, l2] of specs) {
            const kx = px0 + (ux * ku + nx * kn) * fScale, ky = py0 + (uy * ku + ny * kn) * fScale;
            const b1 = aimAng + a1 * sideSign;
            const mx = kx + Math.cos(b1) * l1 * fScale, my = ky + Math.sin(b1) * l1 * fScale;
            const b2 = b1 + curlA * (fi === 0 ? -sideSign : sideSign);
            fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(b2) * l2 * fScale, ty: my + Math.sin(b2) * l2 * fScale, rMul: 1.12, blush: 0.72, nail: false });
          }
        } else if (mode === 'palm_warm') {
          const specs = [
            [0, 3, -12.5, -0.52, 0.20, 17, 13],
            [1, 12, -7.5, -0.18, 0.28, 22, 16],
            [2, 13.5, -1.5, -0.04, 0.28, 24, 17],
            [3, 12.0, 5.0, 0.12, 0.28, 22, 16],
            [4, 9.0, 11.0, 0.28, 0.25, 18, 13],
          ];
          for (const [fi, ku, kn, a1, c2, l1, l2] of specs) {
            const kx = px0 + (ux * ku + nx * kn) * fScale, ky = py0 + (uy * ku + ny * kn) * fScale;
            const b1 = aimAng + a1 * sideSign;
            const mx = kx + Math.cos(b1) * l1 * fScale, my = ky + Math.sin(b1) * l1 * fScale;
            const b2 = b1 - c2 * sideSign;
            fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(b2) * l2 * fScale, ty: my + Math.sin(b2) * l2 * fScale, rMul: 1.05, blush: 0.80 });
          }
        } else if (mode === 'desk_fold') {
          const specs = [
            [0, 4, 11.5, 0.45, -0.15, 16, 12],
            [1, 12, -7.5, -0.12, 0.08, 21, 15],
            [2, 13.5, -2.0, 0.0, 0.08, 23, 16],
            [3, 12.5, 3.8, 0.10, 0.08, 21, 15],
            [4, 10.0, 9.2, 0.22, 0.08, 17, 12],
          ];
          for (const [fi, ku, kn, a1, a2, l1, l2] of specs) {
            const kx = px0 + (ux * ku + nx * kn) * fScale, ky = py0 + (uy * ku + ny * kn) * fScale;
            const b1 = aimAng + a1 * sideSign;
            const mx = kx + Math.cos(b1) * l1 * fScale, my = ky + Math.sin(b1) * l1 * fScale;
            const b2 = b1 + a2 * sideSign;
            fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(b2) * l2 * fScale, ty: my + Math.sin(b2) * l2 * fScale, rMul: 1.0, blush: 0.25 });
          }
        } else if (mode === 'point_up') {
          // Extended index finger (fi=1) pointing neatly up; others tucked
          const specs = [
            [0, 3, -11.5, -0.58, 0.48, 14, 10],
            [2, 10, 0.5, 0.22, 1.15, 12, 9],
            [3, 9, 6.2, 0.34, 1.15, 11, 8],
            [4, 7, 11.5, 0.45, 1.10, 9, 7],
            [1, 13, -7.0, -0.04, 0.04, 24, 18],
          ];
          for (const [fi, ku, kn, a1, c2, l1, l2] of specs) {
            const kx = px0 + (ux * ku + nx * kn) * fScale, ky = py0 + (uy * ku + ny * kn) * fScale;
            const b1 = aimAng + a1 * sideSign;
            const mx = kx + Math.cos(b1) * l1 * fScale, my = ky + Math.sin(b1) * l1 * fScale;
            const b2 = b1 + (fi === 1 ? a1 * 0.1 : c2 * (fi === 0 ? -sideSign : sideSign));
            fingersRaw.push({ fi, kx, ky, mx, my, tx: mx + Math.cos(b2) * l2 * fScale, ty: my + Math.sin(b2) * l2 * fScale, rMul: fi === 1 ? 1.06 : 1.0, blush: fi === 1 ? 0.65 : 0.35 });
          }
        }
        renderUnifiedHand(c, px, py, sc, palmPathFn, palmGradFn, fingersRaw, { palmBlush, handStyle: hs });
        if (isV6) drawScallopedLaceCuff(c, px, py, sc, wx, wy, ux, uy, hs);
      }
      c.restore();
    }

    function drawTaperedSleeveSeg(c, x0, y0, x1, y1, r0, r1, fillGrad, strokeCol, lineW) {
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.max(1e-3, Math.hypot(dx, dy));
      const nx = -dy / len, ny = dx / len;
      const ux = dx / len, uy = dy / len;
      c.beginPath();
      c.moveTo(x0 + nx * r0, y0 + ny * r0);
      c.lineTo(x1 + nx * r1, y1 + ny * r1);
      c.quadraticCurveTo(x1 + ux * r1 * 0.72, y1 + uy * r1 * 0.72, x1 - nx * r1, y1 - ny * r1);
      c.lineTo(x0 - nx * r0, y0 - ny * r0);
      c.quadraticCurveTo(x0 - ux * r0 * 0.72, y0 - uy * r0 * 0.72, x0 + nx * r0, y0 + ny * r0);
      c.closePath();
      c.fillStyle = fillGrad;
      c.fill();
      c.strokeStyle = strokeCol;
      c.lineWidth = lineW;
      c.lineJoin = 'round';
      c.stroke();
    }

    function drawCelAnimeArm(c, px, py, sc, skin, sh, el, wr, alpha = 1) {
      if (ctx.isHybridV6Manifest(ctx.activeManifest)) return;
      if (alpha <= 0.02) return;
      const inkW = Math.max(1.1, 1.9 * sc);
      const inkCol = '#352754';
      c.save();
      c.globalAlpha *= alpha;

      const upStart = [ctx.lerp(sh[0], el[0], 0.14), ctx.lerp(sh[1], el[1], 0.14)];
      const upGrad = c.createLinearGradient(px(upStart[0]), py(upStart[1]), px(el[0]), py(el[1]));
      upGrad.addColorStop(0, '#1e2246'); upGrad.addColorStop(0.55, '#31376e'); upGrad.addColorStop(1, '#232854');
      drawTaperedSleeveSeg(c, px(upStart[0]), py(upStart[1]), px(el[0]), py(el[1]), 10.5 * sc, 18.5 * sc, upGrad, inkCol, inkW);

      const faDirX = wr[0] - el[0], faDirY = wr[1] - el[1];
      const faLen = Math.max(1, Math.hypot(faDirX, faDirY));
      const cuffStart = [el[0] + faDirX * 0.62, el[1] + faDirY * 0.62];
      const faGrad = c.createLinearGradient(px(el[0]), py(el[1]), px(cuffStart[0]), py(cuffStart[1]));
      faGrad.addColorStop(0, '#31376e'); faGrad.addColorStop(1, '#242956');
      drawTaperedSleeveSeg(c, px(el[0]), py(el[1]), px(cuffStart[0]), py(cuffStart[1]), 18.5 * sc, 22.0 * sc, faGrad, inkCol, inkW);

      // Flared navy cuff with double gold bands + soft white scalloped lace
      const cux = faDirX / faLen, cuy = faDirY / faLen;
      const cnx = -cuy, cny = cux;
      c.fillStyle = '#ffffff';
      c.strokeStyle = '#56416c';
      c.lineWidth = Math.max(0.75, 1.15 * sc);
      for (let li = -2; li <= 2; li++) {
        const lx = wr[0] + cnx * (li * 7.8) + cux * 2.5;
        const ly = wr[1] + cny * (li * 7.8) + cuy * 2.5;
        c.beginPath(); c.arc(px(lx), py(ly), 4.6 * sc, 0, Math.PI * 2); c.fill(); c.stroke();
      }

      const cuffGrad = c.createLinearGradient(px(cuffStart[0]), py(cuffStart[1]), px(wr[0]), py(wr[1]));
      cuffGrad.addColorStop(0, '#232952'); cuffGrad.addColorStop(0.6, '#333b75'); cuffGrad.addColorStop(1, '#1e2246');
      drawTaperedSleeveSeg(c, px(cuffStart[0]), py(cuffStart[1]), px(wr[0]), py(wr[1]), 22.2 * sc, 25.0 * sc, cuffGrad, inkCol, inkW);

      for (const frac of [0.24, 0.45]) {
        const bx = ctx.lerp(cuffStart[0], wr[0], frac), by = ctx.lerp(cuffStart[1], wr[1], frac);
        c.strokeStyle = '#fbbf24';
        c.lineWidth = Math.max(1.1, 2.3 * sc);
        c.beginPath();
        c.moveTo(px(bx - cnx * 20), py(by - cny * 20));
        c.lineTo(px(bx + cnx * 20), py(by + cny * 20));
        c.stroke();
      }
      const aimAng = Math.atan2(cuy, cux);
      ctx.drawCrystalStar(c, px(ctx.lerp(cuffStart[0], wr[0], 0.70)), py(ctx.lerp(cuffStart[1], wr[1], 0.70)), 5.8 * sc, aimAng, 2, 0.92);
      c.restore();
    }

    function drawIdleGestureArms(c, px, py, sc, st, joints, gMask, activeGestureEnv = 0) {
      const isV6 = ctx.isHybridV6Manifest(ctx.activeManifest);
      const { ia, iaEl, iaP, t } = st;
      if (!ia || ia === 'none') return;
      const baseShL = joints?.L?.shoulder || [398, 530];
      const baseShR = joints?.R?.shoulder || [626, 530];
      const shL = [baseShL[0] - 4, baseShL[1] + 6];
      const shR = [baseShR[0] + 4, baseShR[1] + 6];
      const skin = ctx.state.skin;
      const wrJointL = joints?.L?.wrist;
      const wrJointR = joints?.R?.wrist;
      const hs = getActiveHandStyle();
      const [stop0, stop1, stop2] = hs.skinStops;

      if (ia === 'chin_rest' && gMask.right > 0.02) {
        const m = gMask.right;
        const el = [658, 762], wr = (isV6 && wrJointR) ? wrJointR : [568, 434];
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        drawArticulatedAnimeHand(c, {
          mode: 'chin_cup', sideSign: -1, wristPt: wr,
          aimAng: Math.atan2(396 - wr[1], 544 - wr[0]), alpha: m, px, py, sc,
        });
      } else if (ia === 'sip_milk_tea' && gMask.right > 0.02) {
        const m = gMask.right;
        const bobY = Math.sin(iaEl * 3.8) * 4.5;
        const el = [684, 650], wr = (isV6 && wrJointR) ? wrJointR : [576, 494 + bobY];
        const cupX = isV6 ? wr[0] - 32 : 542;
        const cupY = isV6 ? wr[1] - 30 : 462 + bobY;
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        c.save();
        c.globalAlpha *= m;
        if (!isV6) {
          renderUnifiedHand(c, px, py, sc,
            () => { c.beginPath(); c.ellipse(px(cupX + 12), py(cupY + 4), 14 * hs.fingerScale * sc, 15 * hs.fingerScale * sc, -0.24, 0, Math.PI * 2); },
            () => {
              const g = c.createLinearGradient(px(wr[0]), py(wr[1]), px(cupX), py(cupY));
              g.addColorStop(0, stop0); g.addColorStop(1, stop2);
              return g;
            },
            [{ fi: 0, kx: cupX + 4, ky: cupY - 8, mx: cupX - 6, my: cupY - 12, tx: cupX - 13, ty: cupY - 9, blush: 0.45 }],
            { handStyle: hs }
          );
        }
        ctx.drawStarlightMilkTeaCup(c, px(cupX), py(cupY), sc * 1.12, t, {
          held: true, tiltRad: -0.24, strawTipDx: -9, strawTipDy: -64,
        });
        if (!isV6) {
          const frontF = [
            [1, cupX + 18, cupY - 6, cupX + 5, cupY - 5, cupX - 7, cupY - 3],
            [2, cupX + 18, cupY + 1, cupX + 4, cupY + 2, cupX - 8, cupY + 4],
            [3, cupX + 17, cupY + 8, cupX + 4, cupY + 9, cupX - 7, cupY + 10],
            [4, cupX + 15, cupY + 14, cupX + 4, cupY + 15, cupX - 5, cupY + 15],
          ].map(([fi, kx, ky, mx, my, tx, ty]) => ({ fi, kx, ky, mx, my, tx, ty, blush: 0.6 }));
          renderUnifiedHand(c, px, py, sc,
            () => { c.beginPath(); c.arc(px(cupX + 17), py(cupY + 4), 4 * hs.fingerScale * sc, 0, Math.PI * 2); },
            () => stop1,
            frontF,
            { handStyle: hs }
          );
        }
        c.restore();
      } else if (ia === 'stretch_yawn') {
        const m = Math.max(gMask.left, gMask.right);
        if (m > 0.02) {
          const liftX = Math.sin(t * 2.5) * 4;
          const elL = [292 - liftX, 378], wrL = (isV6 && wrJointL) ? wrJointL : [238 - liftX, 218];
          const elR = [732 + liftX, 378], wrR = (isV6 && wrJointR) ? wrJointR : [786 + liftX, 218];
          const curl = 0.24 + 0.16 * (0.5 + 0.5 * Math.sin(iaEl * 3.5));
          if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shL, elL, wrL, m);
          drawArticulatedAnimeHand(c, { mode: 'grasp', sideSign: -1, wristPt: wrL, aimAng: -2.08, grabCurl: curl, alpha: m, px, py, sc });
          if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, elR, wrR, m);
          drawArticulatedAnimeHand(c, { mode: 'grasp', sideSign: 1, wristPt: wrR, aimAng: -1.06, grabCurl: curl, alpha: m, px, py, sc });
        }
      } else if (ia === 'groom_paw' && gMask.right > 0.02) {
        const m = gMask.right;
        const rubY = Math.sin(iaEl * 7.8) * 9, rubX = Math.cos(iaEl * 7.8) * 5;
        const el = [674, 628], wr = (isV6 && wrJointR) ? wrJointR : [566 + rubX, 444 + rubY];
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        drawArticulatedAnimeHand(c, {
          mode: 'paw_curl', sideSign: -1, wristPt: wr,
          aimAng: Math.atan2(395 - wr[1], 534 - wr[0]), alpha: m, px, py, sc,
        });
      } else if (ia === 'warm_paws') {
        const m = Math.max(gMask.left, gMask.right);
        if (m > 0.02) {
          const wig = Math.sin(iaEl * 5.6) * 4;
          const elL = [368, 668], wrL = (isV6 && wrJointL) ? wrJointL : [476, 444 + wig];
          const elR = [656, 668], wrR = (isV6 && wrJointR) ? wrJointR : [548, 444 - wig];
          if (!isV6) {
            drawCelAnimeArm(c, px, py, sc, skin, shL, elL, wrL, m);
            drawCelAnimeArm(c, px, py, sc, skin, shR, elR, wrR, m);
          }
          drawArticulatedAnimeHand(c, { mode: 'palm_warm', sideSign: 1, wristPt: wrL, aimAng: Math.atan2(392 - wrL[1], 494 - wrL[0]), alpha: m, px, py, sc });
          drawArticulatedAnimeHand(c, { mode: 'palm_warm', sideSign: -1, wristPt: wrR, aimAng: Math.atan2(392 - wrR[1], 530 - wrR[0]), alpha: m, px, py, sc });
          c.save();
          for (let bi = 0; bi < 3; bi++) {
            const bp = ((iaEl * 0.85 + bi * 0.33 + 0.12) % 1);
            const bx = px(512 + Math.sin(t * 3 + bi * 2.1) * 11);
            const by = py(402 - bp * 44);
            const ba = Math.sin(bp * Math.PI) * 0.86 * m;
            c.fillStyle = `rgba(255, 240, 248, ${ba.toFixed(3)})`;
            c.strokeStyle = `rgba(167, 139, 250, ${(ba * 0.92).toFixed(3)})`;
            c.lineWidth = Math.max(1.0, 1.35 * sc);
            c.beginPath(); c.ellipse(bx, by, (10.0 + bp * 6.0) * sc, (6.5 + bp * 4.2) * sc, 0, 0, Math.PI * 2); c.fill(); c.stroke();
          }
          c.restore();
        }
      } else if (ia === 'desk_doze' && !ctx.isCompactPerchActive()) {
        const m = Math.max(gMask.left, gMask.right);
        if (m > 0.02) {
          const elL = [306, 718], wrL = (isV6 && wrJointL) ? wrJointL : [438, 742];
          const elR = [718, 718], wrR = (isV6 && wrJointR) ? wrJointR : [586, 742];
          if (!isV6) {
            drawCelAnimeArm(c, px, py, sc, skin, shL, elL, wrL, m);
            drawCelAnimeArm(c, px, py, sc, skin, shR, elR, wrR, m);
          }
          drawArticulatedAnimeHand(c, { mode: 'desk_fold', sideSign: 1, wristPt: wrL, aimAng: 0.14, alpha: m, px, py, sc });
          drawArticulatedAnimeHand(c, { mode: 'desk_fold', sideSign: -1, wristPt: wrR, aimAng: Math.PI - 0.14, alpha: m, px, py, sc });
        }
      } else if (ia === 'wipe_keyboard' && isV6 && !ctx.isCompactPerchActive() && activeGestureEnv > 0.02) {
        const m = activeGestureEnv;
        const wrL = wrJointL || [385, 780];
        const wrR = wrJointR || [639, 780];
        drawArticulatedAnimeHand(c, { mode: 'desk_fold', sideSign: 1, wristPt: wrL, aimAng: Math.PI * 0.45, alpha: m, px, py, sc });
        drawArticulatedAnimeHand(c, { mode: 'desk_fold', sideSign: -1, wristPt: wrR, aimAng: Math.PI * 0.55, alpha: m, px, py, sc });
      } else if (ia === 'play_tail' && gMask.right > 0.02) {
        const m = gMask.right;
        const sw = Math.sin(iaEl * 6.8) * 18, swY = Math.cos(iaEl * 6.8) * 12;
        const el = [704, 658], wr = (isV6 && wrJointR) ? wrJointR : [776 + sw, 608 + swY];
        const aimAng = Math.atan2(592 - wr[1], 842 - wr[0]);
        const curl = 0.42 + 0.42 * (0.5 + 0.5 * Math.sin(iaEl * 8));
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        drawArticulatedAnimeHand(c, { mode: 'grasp', sideSign: 1, wristPt: wr, aimAng, grabCurl: curl, alpha: m, px, py, sc });
      } else if (ia === 'catch_star' && gMask.left > 0.02) {
        const m = gMask.left;
        const [starX, starY] = ctx.getCatchStarStagePos(iaP);
        let el = null, wr = (isV6 && wrJointL) ? wrJointL : null;
        if (!wr) {
          const dx = starX - shL[0], dy = starY - shL[1];
          const d = Math.hypot(dx, dy) || 1;
          const wrGoal = [starX - (dx / d) * 34, starY - (dy / d) * 34];
          const ik = solveTwoBoneIK2D(shL, wrGoal, 165, 148, 1);
          el = ik.elbow; wr = ik.wrist;
        }
        const catchOpen = ctx.smoothStep(ctx.clamp((iaP - 0.36) / 0.24, 0, 1)) * (1 - ctx.smoothStep(ctx.clamp((iaP - 0.72) / 0.24, 0, 1)) * 0.55);
        const aimAng = Math.atan2(starY - wr[1], starX - wr[0]);
        if (!isV6 && el) drawCelAnimeArm(c, px, py, sc, skin, shL, el, wr, m);
        drawArticulatedAnimeHand(c, { mode: 'grasp', sideSign: -1, wristPt: wr, aimAng, grabCurl: catchOpen * 0.92, alpha: m, px, py, sc });
      } else if (ia === 'peek_master' && gMask.right > 0.02) {
        const m = gMask.right;
        const el = [684, 656], wr = (isV6 && wrJointR) ? wrJointR : [616, 486 + Math.sin(iaEl * 6) * 5];
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        drawArticulatedAnimeHand(c, { mode: 'paw_curl', sideSign: 1, wristPt: wr, aimAng: -Math.PI * 0.44, alpha: m, px, py, sc });
      } else if (ia === 'count_stars' && gMask.right > 0.02) {
        const m = gMask.right;
        const tgtX = ctx.lerp(646, 758, iaP);
        const el = [684, 620], wr = (isV6 && wrJointR) ? wrJointR : [632, 452];
        if (!isV6) drawCelAnimeArm(c, px, py, sc, skin, shR, el, wr, m);
        drawArticulatedAnimeHand(c, { mode: 'point_up', sideSign: -1, wristPt: wr, aimAng: Math.atan2(176 - wr[1], tgtX - wr[0]), alpha: m, px, py, sc });
      }
    }

    function drawExtendedGraspArm(rc, dims, px, py, sc, st, joints, chaseSide) {
      if (!rc) return;
      const isV6 = ctx.isHybridV6Manifest(ctx.activeManifest);
      const dpr = ctx.reachCanvas.width / Math.max(1, dims.w + ctx.REACH_PAD_X * 2);
      rc.setTransform(dpr, 0, 0, dpr, 0, 0);
      rc.clearRect(0, 0, dims.w + ctx.REACH_PAD_X * 2, dims.stageH + ctx.REACH_PAD_TOP + ctx.REACH_PAD_BOT);
      const mix = ctx.easeOutCubic(ctx.clamp(ctx.sim.reachArmMix, 0, 1));
      if (mix <= 0.01) return;
      const rpx = (bx) => px(bx) + ctx.REACH_PAD_X;
      const rpy = (by) => py(by) + ctx.REACH_PAD_TOP;
      const isR = chaseSide === 'right';
      const sideSign = isR ? 1 : -1;
      const sideKey = isR ? 'R' : 'L';
      const shJoint = joints?.[sideKey]?.shoulder;
      const baseSh = shJoint ? [shJoint[0], shJoint[1]] : [isR ? 612 : 412, 514];
      const sh = [baseSh[0] + sideSign * 14, baseSh[1] + 18];
      const idleW = joints?.[sideKey]?.wrist || [isR ? 672 : 352, 764];

      const rawCx = ctx.sim.cursorTargetBx ?? (isR ? 804 : 220);
      const rawCy = ctx.sim.cursorTargetBy ?? 320;
      if (isV6) {
        // On hybrid-master-v6 both native raised curled cat paws live in WebGL2 (pose_right_tap + pose_left_tap).
        // Render only a subtle starlight prey aura around the cursor target; zero vector hands or rainbow sleeve arcs.
        rc.save();
        rc.globalAlpha = ctx.clamp(mix * 0.9, 0, 1) * ctx.clamp(ctx.sim.goodnightAlpha, 0, 1);
        const cpx = rpx(rawCx), cpy = rpy(rawCy);
        const tgGrad = rc.createRadialGradient(cpx, cpy, 2 * sc, cpx, cpy, 36 * sc);
        tgGrad.addColorStop(0, 'rgba(244,114,182,0.22)');
        tgGrad.addColorStop(0.55, 'rgba(125,211,252,0.12)');
        tgGrad.addColorStop(1, 'rgba(125,211,252,0)');
        rc.fillStyle = tgGrad;
        rc.beginPath(); rc.arc(cpx, cpy, 36 * sc, 0, Math.PI * 2); rc.fill();
        rc.restore();
        return;
      }
      let wr;
      {
        const cdx = rawCx - sh[0], cdy = rawCy - sh[1];
        const cDist = Math.hypot(cdx, cdy) || 1;
        const clampedDist = Math.min(cDist, 435);
        const ux = cdx / cDist, uy = cdy / cDist;
        const lungeBack = 34 + ctx.sim.reachGrabCurl * 26;
        const reachGoalDist = Math.max(120, Math.min(315, clampedDist - lungeBack));
        const reachWristGoal = [sh[0] + ux * reachGoalDist, sh[1] + uy * reachGoalDist];
        const wristTarget = [ctx.lerp(idleW[0], reachWristGoal[0], mix), ctx.lerp(idleW[1], reachWristGoal[1], mix)];

        const kinSide = ctx.ARM_KINEMATICS[sideKey] || {};
        const l1 = Math.max(150, Number(kinSide.upperArmLength) || 156);
        const l2 = Math.max(132, (Number(kinSide.forearmLength) || 124) + 22);
        const ik = solveTwoBoneIK2D(sh, wristTarget, l1, l2, isR ? -1 : 1);
        const el = ik.elbow;
        wr = ik.wrist;

        const inkW = Math.max(1.2, 2.0 * sc);
        const inkCol = '#352754';
        rc.save();
        rc.globalAlpha = ctx.clamp(mix * 1.15, 0, 1) * ctx.clamp(ctx.sim.goodnightAlpha, 0, 1);

        const upStart = [ctx.lerp(sh[0], el[0], 0.16), ctx.lerp(sh[1], el[1], 0.16)];
        const upGrad = rc.createLinearGradient(rpx(upStart[0]), rpy(upStart[1]), rpx(el[0]), rpy(el[1]));
        upGrad.addColorStop(0, '#1e2246'); upGrad.addColorStop(0.55, '#31376e'); upGrad.addColorStop(1, '#232854');
        drawTaperedSleeveSeg(rc, rpx(upStart[0]), rpy(upStart[1]), rpx(el[0]), rpy(el[1]), 10.0 * sc, 20.0 * sc, upGrad, inkCol, inkW);

        const faDirX = wr[0] - el[0], faDirY = wr[1] - el[1];
        const faLen = Math.max(1, Math.hypot(faDirX, faDirY));
        const cuffStart = [el[0] + faDirX * 0.62, el[1] + faDirY * 0.62];
        const faGrad = rc.createLinearGradient(rpx(el[0]), rpy(el[1]), rpx(cuffStart[0]), rpy(cuffStart[1]));
        faGrad.addColorStop(0, '#31376e'); faGrad.addColorStop(1, '#242956');
        drawTaperedSleeveSeg(rc, rpx(el[0]), rpy(el[1]), rpx(cuffStart[0]), rpy(cuffStart[1]), 20 * sc, 24 * sc, faGrad, inkCol, inkW);

        const cuffGrad = rc.createLinearGradient(rpx(cuffStart[0]), rpy(cuffStart[1]), rpx(wr[0]), rpy(wr[1]));
        cuffGrad.addColorStop(0, '#232952'); cuffGrad.addColorStop(0.6, '#333b75'); cuffGrad.addColorStop(1, '#1e2246');
        drawTaperedSleeveSeg(rc, rpx(cuffStart[0]), rpy(cuffStart[1]), rpx(wr[0]), rpy(wr[1]), 24.5 * sc, 28 * sc, cuffGrad, inkCol, inkW);

        const cux = faDirX / faLen, cuy = faDirY / faLen;
        const cnx = -cuy, cny = cux;
        for (const frac of [0.22, 0.42]) {
          const bx = ctx.lerp(cuffStart[0], wr[0], frac), by = ctx.lerp(cuffStart[1], wr[1], frac);
          rc.strokeStyle = '#fbbf24';
          rc.lineWidth = Math.max(1.2, 2.5 * sc);
          rc.beginPath();
          rc.moveTo(rpx(bx - cnx * 22), rpy(by - cny * 22));
          rc.lineTo(rpx(bx + cnx * 22), rpy(by + cny * 22));
          rc.stroke();
        }
        rc.fillStyle = '#e0e7ff';
        rc.strokeStyle = inkCol;
        rc.lineWidth = Math.max(0.9, 1.3 * sc);
        for (let li = -2; li <= 2; li++) {
          const lx = wr[0] + cnx * (li * 8.5) + cux * 3;
          const ly = wr[1] + cny * (li * 8.5) + cuy * 3;
          rc.beginPath(); rc.arc(rpx(lx), rpy(ly), 5.2 * sc, 0, Math.PI * 2); rc.fill(); rc.stroke();
        }
        const aimAngPre = Math.atan2(rawCy - wr[1], rawCx - wr[0]);
        ctx.drawCrystalStar(rc, rpx(ctx.lerp(cuffStart[0], wr[0], 0.68)), rpy(ctx.lerp(cuffStart[1], wr[1], 0.68)), 6.2 * sc, aimAngPre, 2, 0.92);
        rc.restore();
      }

      const aimAng = Math.atan2(rawCy - wr[1], rawCx - wr[0]);
      rc.save();
      rc.globalAlpha = ctx.clamp(mix * 1.15, 0, 1) * ctx.clamp(ctx.sim.goodnightAlpha, 0, 1);

      const cpx = rpx(rawCx), cpy = rpy(rawCy);
      const tgGrad = rc.createRadialGradient(cpx, cpy, 2 * sc, cpx, cpy, 44 * sc);
      tgGrad.addColorStop(0, isR ? 'rgba(244,114,182,0.28)' : 'rgba(56,189,248,0.28)');
      tgGrad.addColorStop(1, 'rgba(56,189,248,0)');
      rc.fillStyle = tgGrad;
      rc.beginPath(); rc.arc(cpx, cpy, 44 * sc, 0, Math.PI * 2); rc.fill();

      drawArticulatedAnimeHand(rc, {
        mode: 'grasp', sideSign, wristPt: wr, aimAng, grabCurl: ctx.sim.reachGrabCurl, alpha: 1, px: rpx, py: rpy, sc,
      });

      const swoopR = (42 + (1 - ctx.sim.reachGrabCurl) * 18) * sc;
      for (let ai = 0; ai < 3; ai++) {
        const a0 = aimAng - 0.65 + ai * 0.22;
        const a1 = a0 + 0.95;
        rc.strokeStyle = ai === 1 ? 'rgba(244,114,182,0.88)' : ai === 0 ? 'rgba(56,189,248,0.88)' : 'rgba(251,191,36,0.85)';
        rc.lineWidth = Math.max(1.2, (2.6 - ai * 0.5) * sc);
        rc.lineCap = 'round';
        rc.beginPath();
        rc.arc(rpx(wr[0] + Math.cos(aimAng) * 34), rpy(wr[1] + Math.sin(aimAng) * 34), swoopR + ai * 9 * sc, a0, a1);
        rc.stroke();
      }
      rc.restore();
    }

    function drawDeskMouseAccessory(c, px, py, sc, kbDrop, t) {
      if (ctx.isSmallScaleSimplified()) return;
      if (!ctx.state.mouseTracking && ctx.state.keyHudMode === 'hidden') return;
      const isV6AdultMouse = ctx.isHybridV6Manifest(ctx.activeManifest);
      const grabMix = isV6AdultMouse ? ctx.clamp(ctx.sim.mouseGrabMix || 0, 0, 1) : 0;
      const trackOn = ctx.state.mouseTracking !== false;
      // Click star sparks follow the shoulder-pivoted painted mouse inside pose_left_tap (pivot 604,468 -> mouse 753.4,784.4)
      if (isV6AdultMouse && grabMix > 0.25 && (ctx.sim.mouseLeftFlash > 0.12 || ctx.sim.mouseRightFlash > 0.12)) {
        const bs = Math.max(0.5, Number(ctx.sim.milestone?.torsoScale || ctx.sim.milestone?.bodyScale || 1) * Number(ctx.sim.milestone?.overallScale || 1));
        const waveAng = ctx.clamp(-((ctx.sim.mouseWaveDx || 0) / 24) * 0.052 + (ctx.sim.mouseWaveTilt || 0) * 0.18, -0.058, 0.058) * grabMix;
        const pvX = 604.0, pvY = 468.0;
        const rdx = 753.4 - pvX, rdy = 784.4 - pvY;
        const cA = Math.cos(waveAng), sA = Math.sin(waveAng);
        const baseMx = pvX + rdx * cA - rdy * sA;
        const baseMy = pvY + rdx * sA + rdy * cA + (ctx.sim.mouseClickPulse || 0) * 2.8;
        const wMx = ctx.HIP_ANCHOR[0] + (baseMx - ctx.HIP_ANCHOR[0]) * bs;
        const wMy = ctx.HIP_ANCHOR[1] + (baseMy - ctx.HIP_ANCHOR[1]) * bs;
        c.save();
        if (ctx.sim.mouseLeftFlash > 0.12) {
          ctx.drawCrystalStar(c, px(wMx - 8), py(wMy - 10), (7.0 + ctx.sim.mouseLeftFlash * 3.5) * sc, t * 6, 0, ctx.sim.mouseLeftFlash);
        }
        if (ctx.sim.mouseRightFlash > 0.12) {
          ctx.drawCrystalStar(c, px(wMx + 8), py(wMy - 10), (7.0 + ctx.sim.mouseRightFlash * 3.5) * sc, -t * 6, 1, ctx.sim.mouseRightFlash);
        }
        c.restore();
      }
      const mouseFade = ctx.clamp(1 - grabMix * 1.15, 0, 1);
      if (mouseFade <= 0.01) return;
      const [mx0, my0] = ctx.activeGeom.deskMouse || [796, 814];
      if (!ctx.deskMouseProp.isLoaded()) return;
      const img = ctx.deskMouseProp.img;
      const ox = trackOn ? ctx.clamp(ctx.sim.mouseSmoothX, -1, 1) * 14 * sc : 0;
      const oy = trackOn ? ctx.clamp(ctx.sim.mouseSmoothY, -1, 1) * 6 * sc : 0;
      const w = 56 * sc;
      const h = w * (img.naturalHeight / Math.max(1, img.naturalWidth)) * 0.92;
      c.save();
      c.globalAlpha *= mouseFade;
      c.translate(px(mx0) + ox, py(my0 + kbDrop) + oy);
      c.rotate(0.04 + (trackOn ? ctx.sim.mouseSmoothX * 0.08 : 0));
      c.fillStyle = 'rgba(49, 46, 129, 0.20)';
      c.beginPath(); c.ellipse(2 * sc, 4 * sc, w * 0.44, h * 0.42, 0, 0, Math.PI * 2); c.fill();
      c.drawImage(img, -w * 0.5, -h * 0.5, w, h);
      if (ctx.sim.mouseLeftFlash > 0.15) {
        ctx.drawCrystalStar(c, -6 * sc, -10 * sc, 6.4 * sc, t * 5, 0, ctx.sim.mouseLeftFlash);
      }
      if (ctx.sim.mouseRightFlash > 0.15) {
        ctx.drawCrystalStar(c, 6 * sc, -10 * sc, 6.4 * sc, -t * 5, 1, ctx.sim.mouseRightFlash);
      }
      c.restore();
    }

    function drawCuteFistHands(c, px, py, sc, bodyY, mix, t) {
      if (ctx.isHybridV6Manifest(ctx.activeManifest)) return;
      if (mix <= 0.02) return;
      const sleeveCol = '#2e2a5e';
      const cuffFill = '#ddd6fe';
      const trimCol = '#fbbf24';
      const bounce = Math.sin(t * 7.6) * 6.5 * mix;
      const sides = [
        { dir: -1, shX: 408, shY: 548, fistX: 424, fistY: 438 + bounce, tilt: -0.26 },
        { dir: 1, shX: 616, shY: 548, fistX: 600, fistY: 438 - bounce * 0.85, tilt: 0.26 },
      ];
      c.save();
      c.globalAlpha *= ctx.clamp(mix, 0, 1);
      for (const s of sides) {
        const sx0 = px(s.shX), sy0 = py(s.shY + bodyY * 0.5);
        const fx = px(s.fistX), fy = py(s.fistY + bodyY * 0.45);
        const ang = Math.atan2(fy - sy0, fx - sx0);
        const dist = Math.hypot(fx - sx0, fy - sy0);

        // Raised sleeve connecting shoulder smoothly to raised curled fist
        c.save();
        c.translate(sx0, sy0);
        c.rotate(ang);
        const slW = dist * 0.92;
        const slH = 34 * sc;
        c.fillStyle = sleeveCol;
        c.strokeStyle = '#1c1836';
        c.lineWidth = Math.max(1.2, 2.0 * sc);
        c.beginPath();
        c.moveTo(-6 * sc, -slH * 0.52);
        c.quadraticCurveTo(slW * 0.5, -slH * 0.58, slW, -slH * 0.44);
        c.lineTo(slW, slH * 0.44);
        c.quadraticCurveTo(slW * 0.5, slH * 0.58, -6 * sc, slH * 0.52);
        c.closePath();
        c.fill(); c.stroke();

        // Sleeve cuff + gold trim
        ctx.drawBox(c, slW - 11 * sc, -slH * 0.47, 13 * sc, slH * 0.94, 4 * sc, cuffFill, '#312e81', Math.max(1.0, 1.4 * sc));
        c.strokeStyle = trimCol;
        c.lineWidth = Math.max(1.0, 1.6 * sc);
        c.beginPath(); c.moveTo(slW - 8 * sc, -slH * 0.40); c.lineTo(slW - 8 * sc, slH * 0.40); c.stroke();
        c.restore();

        // Curled human-style cat fist held near cheek/chin
        c.save();
        c.translate(fx, fy);
        c.rotate(s.tilt + Math.sin(t * 6.8 + s.dir) * 0.08);
        // Warm skin palm/fist body
        c.fillStyle = '#fff3ee';
        c.strokeStyle = ctx.SKIN_INK;
        c.lineWidth = Math.max(1.0, 1.55 * sc);
        c.beginPath();
        c.ellipse(0, 0, 17 * sc, 15 * sc, 0, 0, Math.PI * 2);
        c.fill(); c.stroke();
        // Curled fingers silhouette along top-front edge
        for (let i = 0; i < 4; i++) {
          const cx0 = (-9.5 + i * 6.3) * sc;
          const cy0 = (-7.5 + Math.abs(i - 1.5) * 1.1) * sc;
          c.fillStyle = '#fde6dc';
          c.beginPath(); c.ellipse(cx0, cy0, 3.6 * sc, 5.2 * sc, 0, 0, Math.PI * 2); c.fill(); c.stroke();
        }
        // Tucked inner thumb
        c.fillStyle = '#fff3ee';
        c.beginPath(); c.ellipse(-s.dir * 10 * sc, 2.5 * sc, 6.0 * sc, 4.4 * sc, s.dir * 0.45, 0, Math.PI * 2); c.fill(); c.stroke();
        // Soft pink knuckle/cheek warmth
        c.fillStyle = 'rgba(244,114,182,0.34)';
        c.beginPath(); c.ellipse(0, -1 * sc, 9 * sc, 4 * sc, 0, 0, Math.PI * 2); c.fill();
        c.restore();
      }
      c.restore();
    }
    return {
      drawArticulatedAnimeHand,
      drawCuteFistHands,
      drawDeskMouseAccessory,
      drawExtendedGraspArm,
      drawIdleGestureArms,
      getKbBounds,
      getKeycapStagePos,
      solveTwoBoneIK2D,
      stepTenFingers,
    };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
