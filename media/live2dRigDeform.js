(function initGeminiCatRig_createRigDeformer(global) {
  'use strict';
  const parts = (global.__GeminiCatRigParts = global.__GeminiCatRigParts || {});
  parts.createRigDeformer = function createRigDeformer(ctx) {
    function computeDeformedState(timeSec, dt, reduceMotion) {
      const p = ctx.rigState.externalParams
        ? { ...ctx.rigState.externalParams, t: ctx.rigState.externalParams.t ?? timeSec, reduceMotion: Boolean(reduceMotion || ctx.rigState.externalParams.reduceMotion) }
        : ctx.buildInternalParams(timeSec, dt, reduceMotion);

      const t = Number(p.t) || 0;
      const rm = Boolean(p.reduceMotion);
      const compactPerch = Boolean(p.compactPerch);
      const simplifyProps = Boolean(p.simplifyProps);
      const hideDeskProps = compactPerch || simplifyProps;
      const lookX = ctx.clamp(Number(p.lookX ?? p.ParamEyeBallX ?? 0) || 0, -1.2, 1.2);
      const lookY = ctx.clamp(Number(p.lookY ?? p.ParamEyeBallY ?? 0) || 0, -1.2, 1.2);
      const hasHybridV6 = Boolean(
        ctx.isHybridV6Manifest(ctx.manifest) ||
        (ctx.meshes.head_base && !ctx.meshes.sclera_L && !ctx.meshes.eye_lids_mask)
      );

      const angleX = ctx.clamp(Number(p.ParamAngleX ?? lookX * 14) || 0, hasHybridV6 ? -18 : -30, hasHybridV6 ? 18 : 30);
      const angleY = ctx.clamp(Number(p.ParamAngleY ?? -lookY * 10) || 0, hasHybridV6 ? -14 : -30, hasHybridV6 ? 14 : 30);
      const angleZ = ctx.clamp(Number(p.ParamAngleZ ?? p.headRotDeg ?? 0) || 0, hasHybridV6 ? -9.5 : -30, hasHybridV6 ? 9.5 : 30);
      const yaw = angleX / 24;
      const pitch = -angleY / 24;
      const headRot = (angleZ * Math.PI) / 180;
      const cosH = Math.cos(headRot);
      const sinH = Math.sin(headRot);

      const breathWave = p.breathWave != null ? Number(p.breathWave) : ((Number(p.ParamBreath ?? 0.5) - 0.5) * 2);
      const breathPhase = Number(p.breathPhase ?? t * 1.85);
      const delayedHeadBreath = rm ? 0 : Math.sin(breathPhase - 0.55);
      const tapEnergy = Math.max(Number(p.leftTapPulse) || 0, Number(p.rightTapPulse) || 0);
      const chairBouncePos = Number(p.chairBouncePos) || 0;

      const bodyScale = Number(p.bodyScale) || 1;
      const headScale = Number(p.headScale) || 1;
      const geom = ctx.manifest.geometry || {};
      const hipAnchor = p.hipAnchor || geom.hipAnchor || [512, 745];
      const neckAnchor = p.neckAnchor || geom.neckAnchor || [512, 418];
      const deskCutY = Number(p.deskCutY ?? geom.deskCutY ?? 756);
      const torsoChestCenter = p.torsoChestCenter || geom.torsoChestCenter || null;
      const neckShiftY = (neckAnchor[1] - hipAnchor[1]) * (bodyScale - 1);

      const entX = Number(p.entranceOffsetX) || 0;
      const entY = Number(p.entranceHopY) || 0;
      const entTiltRad = ((Number(p.entranceTiltDeg) || 0) * Math.PI) / 180;
      const hipSway = Number(p.hipSway) || 0;

      const bodyTx = lookX * 1.8 + (Number(p.bodyTx) || 0) + hipSway;
      const bodyTy = lookY * 0.9 + breathWave * 1.35 + chairBouncePos * 0.35 + (Number(p.bodyTy) || 0);
      const shoulderLiftY = -breathWave * 1.65;

      const headPivot = ctx.pivots.head_base || [512, 408];
      const rawHeadRelX = p.headTx != null ? (Number(p.headTx) || 0) : lookX * 4.5;
      const rawHeadRelY = p.headTy != null ? (Number(p.headTy) || 0) : lookY * 2.6;
      const headTx = bodyTx + (hasHybridV6 ? ctx.clamp(rawHeadRelX, -7.5, 7.5) : rawHeadRelX);
      const headTy = bodyTy + (
        hasHybridV6
          ? ctx.clamp(rawHeadRelY + delayedHeadBreath * 0.9 + (Number(p.headpatNodY) || 0), -5.0, 7.0)
          : (rawHeadRelY + delayedHeadBreath * 1.15 + (Number(p.headpatNodY) || 0))
      );
      const dragVx = ctx.clamp(Number(p.dragVx) || 0, -2400, 2400);
      const dragVy = ctx.clamp(Number(p.dragVy) || 0, -2400, 2400);

      const squashX = ctx.clamp(Number(p.ParamSquashX ?? p.squashX ?? 1) || 1, 0.78, 1.32);
      const squashY = ctx.clamp(Number(p.ParamSquashY ?? p.squashY ?? 1) || 1, 0.78, 1.32);
      const squashAnchorY = compactPerch ? deskCutY : Number(geom.squashAnchorY ?? geom.squashBottomY ?? geom.deskCutY ?? 920);

      function applyBodyScaleAndSquash(x, y, mode) {
        let px = x;
        let py = y;
        if (mode === 'body' && Math.abs(bodyScale - 1) > 0.001) {
          px = hipAnchor[0] + (px - hipAnchor[0]) * bodyScale;
          py = hipAnchor[1] + (py - hipAnchor[1]) * bodyScale;
        } else if (mode === 'hair_back' && (Math.abs(headScale - 1) > 0.001 || Math.abs(bodyScale - 1) > 0.001)) {
          // Smoothly blend hair_back from headScale at neck top to bodyScale below shoulders to prevent horizontal hair tearing
          const blend = ctx.smoothStep(ctx.clamp((neckAnchor[1] + 55 - py) / 65, 0, 1));
          const sxH = neckAnchor[0] + (px - neckAnchor[0]) * headScale;
          const syH = neckAnchor[1] + (py - neckAnchor[1]) * headScale + neckShiftY;
          const sxB = hipAnchor[0] + (px - hipAnchor[0]) * bodyScale;
          const syB = hipAnchor[1] + (py - hipAnchor[1]) * bodyScale;
          px = ctx.lerp(sxB, sxH, blend);
          py = ctx.lerp(syB, syH, blend);
        } else if (mode === 'head') {
          if (Math.abs(headScale - 1) > 0.001) {
            px = neckAnchor[0] + (px - neckAnchor[0]) * headScale;
            py = neckAnchor[1] + (py - neckAnchor[1]) * headScale;
          }
          py += neckShiftY;
        }
        if (Math.abs(entTiltRad) > 1e-4) {
          const c = Math.cos(entTiltRad), s = Math.sin(entTiltRad);
          const dx = px - hipAnchor[0], dy = py - hipAnchor[1];
          px = hipAnchor[0] + dx * c - dy * s;
          py = hipAnchor[1] + dx * s + dy * c;
        }
        px += entX;
        py += entY;
        if (Math.abs(squashX - 1) > 1e-4 || Math.abs(squashY - 1) > 1e-4) {
          px = hipAnchor[0] + (px - hipAnchor[0]) * squashX;
          py = squashAnchorY + (py - squashAnchorY) * squashY;
        }
        return [px, py];
      }

      // 27-node coupled 2D spring-pendulum hair physics (10 chains: 3+2+2+2+1+1+4+4+4+4 = 27)
      const HAIR_CHAIN_SPECS = [
        { name: 'ahoge', n: 3, k: 155, zeta: 0.44, gainX: 0.048, gainY: 0.022, breezeAmp: 2.8, breezeFreq: 1.9, phase: 0.2, dragK: 0.22 },
        { name: 'bangsL', n: 2, k: 148, zeta: 0.52, gainX: 0.026, gainY: 0.012, breezeAmp: 1.1, breezeFreq: 1.65, phase: 0.8, dragK: 0.14 },
        { name: 'bangsC', n: 2, k: 152, zeta: 0.53, gainX: 0.024, gainY: 0.012, breezeAmp: 0.9, breezeFreq: 1.72, phase: 1.5, dragK: 0.12 },
        { name: 'bangsR', n: 2, k: 148, zeta: 0.52, gainX: 0.026, gainY: 0.012, breezeAmp: 1.1, breezeFreq: 1.62, phase: 2.2, dragK: 0.14 },
        { name: 'bunL', n: 1, k: 140, zeta: 0.50, gainX: 0.032, gainY: 0.018, breezeAmp: 1.2, breezeFreq: 1.4, phase: 0.5, dragK: 0.16 },
        { name: 'bunR', n: 1, k: 140, zeta: 0.50, gainX: 0.032, gainY: 0.018, breezeAmp: 1.2, breezeFreq: 1.42, phase: 3.1, dragK: 0.16 },
        { name: 'lockL', n: 4, k: 96, zeta: 0.46, gainX: 0.042, gainY: 0.018, breezeAmp: 2.4, breezeFreq: 1.45, phase: 0.4, dragK: 0.20 },
        { name: 'lockR', n: 4, k: 96, zeta: 0.46, gainX: 0.042, gainY: 0.018, breezeAmp: 2.4, breezeFreq: 1.48, phase: 2.7, dragK: 0.20 },
        { name: 'flowL', n: 4, k: 72, zeta: 0.43, gainX: 0.052, gainY: 0.022, breezeAmp: 3.2, breezeFreq: 1.28, phase: 0.9, dragK: 0.24 },
        { name: 'flowR', n: 4, k: 72, zeta: 0.43, gainX: 0.052, gainY: 0.022, breezeAmp: 3.2, breezeFreq: 1.32, phase: 3.5, dragK: 0.24 },
      ];
      if (!ctx.rigState.hairChains) {
        const hc = {};
        for (const sp of HAIR_CHAIN_SPECS) {
          hc[sp.name] = Array.from({ length: sp.n }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
        }
        ctx.rigState.hairChains = hc;
      }
      const typingMixForHair = ctx.clamp(Number(p.typingMix) || 0, 0, 1);
      const hairCalm = ctx.lerp(1.0, 0.34, typingMixForHair);
      const safeHairDt = ctx.clamp(Number(dt) || 0.016, 0, 0.04);
      const prevHP = ctx.rigState.prevHeadPose;
      let headVx = 0, headVy = 0, headVz = 0;
      if (prevHP && safeHairDt > 0.002) {
        headVx = ctx.clamp((headTx - prevHP.tx) / safeHairDt, -180, 180);
        headVy = ctx.clamp((headTy - prevHP.ty) / safeHairDt, -140, 140);
        headVz = ctx.clamp((headRot - prevHP.rot) / safeHairDt, -4.0, 4.0);
      }
      ctx.rigState.prevHeadPose = { tx: headTx, ty: headTy, rot: headRot };
      const hc = ctx.rigState.hairChains;
      if (rm || safeHairDt <= 0.0001) {
        if (rm) {
          for (const sp of HAIR_CHAIN_SPECS) {
            for (const nd of hc[sp.name]) { nd.x = 0; nd.y = 0; nd.vx = 0; nd.vy = 0; }
          }
        }
      } else {
        const subDt = safeHairDt * 0.5;
        const headpatOn = Boolean(p.headpatActive);
        for (let sub = 0; sub < 2; sub++) {
          for (const sp of HAIR_CHAIN_SPECS) {
            const nodes = hc[sp.name];
            const isLeft = sp.name.endsWith('L');
            const isRight = sp.name.endsWith('R');
            const sgn = isLeft ? -1 : isRight ? 1 : 0;
            const breezeX = (Math.sin(t * sp.breezeFreq + sp.phase) * 0.68 + Math.sin(t * sp.breezeFreq * 1.9 + sp.phase * 1.7) * 0.32) * sp.breezeAmp * hairCalm;
            const breezeY = Math.cos(t * sp.breezeFreq * 0.85 + sp.phase) * sp.breezeAmp * 0.24 * hairCalm;
            const patWave = headpatOn ? Math.sin(t * 11.0 + sp.phase) * 3.8 : 0;
            const driveX = (-headVx * sp.gainX - headVz * sgn * 2.4 - dragVx * 0.008 * sp.dragK + breezeX + patWave) * hairCalm;
            const driveY = (-headVy * sp.gainY + breathWave * 0.65 - dragVy * 0.006 * sp.dragK + breezeY) * hairCalm;
            for (let j = 0; j < nodes.length; j++) {
              const nd = nodes[j];
              const prog = nodes.length === 1 ? 1.0 : (0.18 + 0.82 * (j / (nodes.length - 1)));
              const kNode = sp.k * (1.12 - 0.28 * (j / Math.max(1, nodes.length)));
              const damp = 2.0 * sp.zeta * Math.sqrt(kNode);
              const parentX = j > 0 ? nodes[j - 1].x * 0.92 : 0;
              const parentY = j > 0 ? nodes[j - 1].y * 0.90 : 0;
              const maxX = (sp.name.startsWith('bangs') || sp.name.startsWith('bun')) ? 7.5 : 11.0;
              const maxY = (sp.name.startsWith('bangs') || sp.name.startsWith('bun')) ? 4.0 : 5.5;
              const tgtX = ctx.clamp(parentX + driveX * prog * 0.62, -maxX, maxX);
              const tgtY = ctx.clamp(parentY + driveY * prog * 0.54, -maxY, maxY);
              nd.vx += ((tgtX - nd.x) * kNode - nd.vx * damp) * subDt;
              nd.vy += ((tgtY - nd.y) * kNode - nd.vy * damp) * subDt;
              nd.x = ctx.clamp(nd.x + nd.vx * subDt, -maxX, maxX);
              nd.y = ctx.clamp(nd.y + nd.vy * subDt, -maxY, maxY);
            }
          }
        }
      }
      function sampleChain(chain, u) {
        const n = chain.length;
        if (n === 1) return [chain[0].x * u, chain[0].y * u];
        const f = ctx.clamp(u, 0, 1) * (n - 1);
        const i0 = Math.min(n - 2, Math.floor(f));
        const frac = ctx.smoothStep(f - i0);
        return [ctx.lerp(chain[i0].x, chain[i0 + 1].x, frac), ctx.lerp(chain[i0].y, chain[i0 + 1].y, frac)];
      }
      const eyeCyHair = (ctx.eyeL[1] + ctx.eyeR[1]) * 0.5;
      const eyeSpanHair = Math.max(40, Math.abs(ctx.eyeR[0] - ctx.eyeL[0]));
      const faceMidXHair = (ctx.eyeL[0] + ctx.eyeR[0]) * 0.5;
      // Continuous shared world-space flowL/flowR + lockL/lockR wave field (soft-saturated for zero triangle flips)
      function evalFlowHairOffset(bx, by) {
        const sideMix = ctx.smoothStep(ctx.clamp((bx - (faceMidXHair - 36)) / 72, 0, 1));
        const uFlow = ctx.clamp((by - (neckAnchor[1] - 46)) / 340, 0, 1);
        const flowGain = 0.14 + 0.76 * Math.pow(uFlow, 1.15);
        const [flx, fly] = sampleChain(hc.flowL, uFlow);
        const [frx, fry] = sampleChain(hc.flowR, uFlow);
        let dx = ctx.lerp(flx, frx, sideMix) * flowGain;
        let dy = ctx.lerp(fly, fry, sideMix) * flowGain;
        const uLock = ctx.clamp((by - (eyeCyHair + eyeSpanHair * 0.15)) / 240, 0, 1);
        if (uLock > 0.01) {
          const distFromMid = Math.abs(bx - faceMidXHair);
          const lockBand = ctx.smoothStep(ctx.clamp((distFromMid - eyeSpanHair * 0.48) / 28, 0, 1)) * (1 - ctx.smoothStep(ctx.clamp((distFromMid - eyeSpanHair * 1.48) / 38, 0, 1)));
          if (lockBand > 0.01) {
            const [llx, lly] = sampleChain(hc.lockL, uLock);
            const [lrx, lry] = sampleChain(hc.lockR, uLock);
            const lockGain = lockBand * (0.20 + 0.65 * Math.pow(uLock, 1.12)) * 0.42;
            dx += ctx.lerp(llx, lrx, sideMix) * lockGain;
            dy += ctx.lerp(lly, lry, sideMix) * lockGain;
          }
        }
        return [9.5 * Math.tanh(dx / 9.5), 5.0 * Math.tanh(dy / 5.0)];
      }
      function evalHeadTopHairOffset(bx, by) {
        let dx = 0, dy = 0;
        const bangsBand = 1 - ctx.smoothStep(ctx.clamp((by - (eyeCyHair - 6)) / 26, 0, 1));
        if (bangsBand > 0.01) {
          const uB = ctx.clamp((by - (eyeCyHair - eyeSpanHair * 1.15)) / Math.max(24, eyeSpanHair * 1.15), 0, 1);
          const nx = ctx.clamp((bx - faceMidXHair) / Math.max(24, eyeSpanHair * 0.75), -1.2, 1.2);
          const wL = Math.max(0, 1 - Math.abs(nx + 0.65) * 1.15);
          const wC = Math.max(0, 1 - Math.abs(nx) * 1.45);
          const wR = Math.max(0, 1 - Math.abs(nx - 0.65) * 1.15);
          const wSum = wL + wC + wR || 1;
          const [blx, bly] = sampleChain(hc.bangsL, uB);
          const [bcx, bcy] = sampleChain(hc.bangsC, uB);
          const [brx, bry] = sampleChain(hc.bangsR, uB);
          const gainB = bangsBand * (0.25 + 0.75 * uB);
          dx += ((blx * wL + bcx * wC + brx * wR) / wSum) * gainB;
          dy += ((bly * wL + bcy * wC + bry * wR) / wSum) * gainB;
        }
        const bunBand = 1 - ctx.smoothStep(ctx.clamp((by - (eyeCyHair + eyeSpanHair * 0.25)) / 36, 0, 1));
        if (bunBand > 0.01) {
          const distM = Math.abs(bx - faceMidXHair);
          const outer = ctx.smoothStep(ctx.clamp((distM - eyeSpanHair * 0.85) / 34, 0, 1)) * bunBand;
          if (outer > 0.01) {
            const c = bx < faceMidXHair ? hc.bunL[0] : hc.bunR[0];
            dx += c.x * outer;
            dy += c.y * outer;
          }
        }
        return [dx, dy];
      }

      // True Z-depth 2.5D spherical head deformation + smooth neck/hair seam blend (y: neckAnchor-20 .. neckAnchor+40)
      function warpHeadPoint(x, y, depthZ) {
        const z = depthZ != null ? depthZ : 0.24;
        const headBlend = hasHybridV6 ? ctx.smoothStep(ctx.clamp((neckAnchor[1] + 40 - y) / 60, 0, 1)) : 1;
        const nx = (x - ctx.faceCenter[0]) / 185;
        const ny = (y - ctx.faceCenter[1]) / 175;
        const r2 = Math.min(0.85, nx * nx * 0.55 + ny * ny * 0.55);
        const sphereZ = Math.sqrt(Math.max(0.05, 1 - r2)) * 0.16;
        const relZ = z - 0.24;
        const relYaw = yaw * headBlend;
        const relPitch = pitch * headBlend;
        const paraX = relYaw * (28.0 * relZ + 13.0 * sphereZ);
        const paraY = relPitch * (20.0 * relZ + 9.0 * sphereZ);
        const foreshortenX = 1 - Math.abs(relYaw) * 0.055 * (1 + (relYaw >= 0 ? nx : -nx) * 0.65);
        const foreshortenY = 1 - Math.abs(relPitch) * 0.038;

        const sx = ctx.faceCenter[0] + (x - ctx.faceCenter[0]) * foreshortenX + paraX;
        const sy = ctx.faceCenter[1] + (y - ctx.faceCenter[1]) * foreshortenY + paraY;
        const hAng = headRot * headBlend;
        const cH = Math.cos(hAng), sH = Math.sin(hAng);
        const dx = sx - headPivot[0];
        const dy = sy - headPivot[1];
        const effTx = ctx.lerp(bodyTx, headTx, headBlend);
        const effTy = ctx.lerp(bodyTy, headTy, headBlend);
        const rx = headPivot[0] + dx * cH - dy * sH + effTx;
        const ry = headPivot[1] + dx * sH + dy * cH + effTy;
        const [hpx, hpy] = applyBodyScaleAndSquash(rx, ry, 'head');
        if (!hasHybridV6 || headBlend >= 0.999) return [hpx, hpy];
        const [bpx, bpy] = applyBodyScaleAndSquash(rx, ry, 'body');
        return [ctx.lerp(bpx, hpx, headBlend), ctx.lerp(bpy, hpy, headBlend)];
      }

      // 0. Chair backrest (omitted in compactPerch or small-scale simplifyProps; keep native 1.0x width so armrests align cleanly)
      if (!hideDeskProps && ctx.meshes.chair_back) {
        const m = ctx.meshes.chair_back;
        const chairMidY = (ctx.pivots.chair_back && ctx.pivots.chair_back[1]) ? ctx.pivots.chair_back[1] + 90 : 550;
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const u = ctx.clamp((chairMidY - y) / 480, 0, 1);
          m.curPos[i * 2] = x - lookX * 1.5 * u + chairBouncePos * 0.22 * u;
          m.curPos[i * 2 + 1] = y - lookY * 0.8 * u + breathWave * 0.45 * u + chairBouncePos * 0.6;
        }
      }

      // 1. 5-Node Chain-Spring Curved Tail Mesh
      if (ctx.meshes.tail) {
        const m = ctx.meshes.tail;
        const tailFreq = p.happyMix > 0.5 ? 5.2 : 2.1;
        const tailAmp = p.happyMix > 0.5 ? 16.0 : 9.5;
        const chain = ctx.normalizeTailChain(p.tailChain, tailAmp, tailFreq, t, rm);
        const proj = m.spineProj;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const pr = proj ? proj[i] : { s: 0.5, sx: bx, sy: by };
          const sIdx = ctx.clamp(pr.s * 4, 0, 3.999);
          const k = Math.floor(sIdx);
          const f = ctx.smoothStep(sIdx - k);
          const n0 = chain[k] || { ang: 0, dx: 0, dy: 0 };
          const n1 = chain[Math.min(4, k + 1)] || n0;
          const rootWeight = Math.pow(ctx.clamp(pr.s, 0, 1), 1.45);
          const offX = (ctx.lerp(n0.dx, n1.dx, f) - dragVx * 0.008 * pr.s) * rootWeight;
          const offY = (ctx.lerp(n0.dy, n1.dy, f) - dragVy * 0.006 * pr.s) * rootWeight;
          const ang = ctx.lerp(n0.ang, n1.ang, f) * rootWeight;
          const nx = bx - pr.sx;
          const ny = by - pr.sy;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const wx = pr.sx + bodyTx * 0.12 * rootWeight + offX + nx * ca - ny * sa;
          const wy = pr.sy + bodyTy * 0.20 * rootWeight + offY + nx * sa + ny * ca;
          const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
          m.curPos[i * 2] = fx;
          m.curPos[i * 2 + 1] = fy;
        }
      }

      // 2. Back hair reverse Z-parallax + fluffy volume bloom + root-pinned flow sway (zero arm coupling)
      if (ctx.meshes.hair_back) {
        const m = ctx.meshes.hair_back;
        const hbSpring = Number(p.hairBackSpring) || 0;
        const hbDepth = ctx.layerDepths.hair_back ?? -0.18;
        const yRoot = hasHybridV6 ? 415 : 220;
        const ySpan = hasHybridV6 ? 265 : 420;
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const u = ctx.clamp((y - yRoot) / ySpan, 0, 1);
          const revX = yaw * (24.0 * (hbDepth - 0.24));
          const revY = pitch * (14.0 * (hbDepth - 0.24));
          const lockWave = rm ? 0 : Math.sin(t * 1.65 + y * 0.012 + x * 0.006) * 2.4 * u;
          const [fdx, fdy] = hasHybridV6 ? evalFlowHairOffset(x, y) : [0, 0];
          const fluffScale = 1 + (rm ? 0 : 0.018 * (0.5 + 0.5 * breathWave) * Math.sin(u * Math.PI));
          const bloomX = (x - faceMidXHair) * fluffScale + faceMidXHair;
          const swayX = 9.5 * Math.tanh((fdx + (hbSpring - dragVx * 0.006) * Math.pow(u, 1.25) + lockWave) / 9.5);
          const swayY = 5.0 * Math.tanh((fdy + breathWave * 0.85 * (1 - u * 0.45) - dragVy * 0.004 * u) / 5.0);
          const wx = bloomX + revX + headTx * (1 - u * 0.52) + swayX;
          const wy = y + revY + headTy * (1 - u * 0.55) + swayY;
          const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'hair_back');
          m.curPos[i * 2] = fx;
          m.curPos[i * 2 + 1] = fy;
        }
      }

      // 3. Torso body with composite radial chest breathing + shoulder lift
      if (ctx.meshes.torso_body) {
        const m = ctx.meshes.torso_body;
        const chestCx = torsoChestCenter ? torsoChestCenter[0] : 512;
        const chestCy = torsoChestCenter ? torsoChestCenter[1] : 560;
        const pinStartY = geom.deskCutY != null ? Number(geom.deskCutY) - 45 : 680;
        const bellySq = ctx.clamp(Number(p.bellySquish) || 0, -0.09, 0.09);
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const chestW = Math.exp(-((y - (chestCy - 20)) * (y - (chestCy - 20))) / (2 * 95 * 95));
          const shW = ctx.clamp((chestCy + 60 - y) / 220, 0, 1);
          const sx = 1 + breathWave * 0.012 * chestW + bellySq * (1 - shW * 0.4);
          const sy = 1 + breathWave * 0.008 * chestW - bellySq * 0.85;
          const upperPin = y > pinStartY ? ctx.clamp((pinStartY + 140 - y) / 140, 0, 1) : 1;
          let wx = chestCx + (x - chestCx) * sx + bodyTx * upperPin;
          let wy = chestCy + (y - chestCy) * sy + bodyTy * upperPin + shoulderLiftY * shW * 0.65;
          if (hasHybridV6 && m.hairWeight && m.hairWeight[i] > 0.01) {
            const hw = m.hairWeight[i];
            const [hdx, hdy] = evalFlowHairOffset(x, y);
            wx = ctx.lerp(wx, x + bodyTx + hdx, hw);
            wy = ctx.lerp(wy, y + bodyTy + hdy, hw);
          }
          const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
          m.curPos[i * 2] = fx;
          m.curPos[i * 2 + 1] = fy;
        }
      }

      // 4. Head base, expr_* (v6), blush, sclera, legacy lids/blink/happy share Z-depth head warp
      const rawOpenLPre = ctx.clamp(Number(p.ParamEyeLOpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const rawOpenRPre = ctx.clamp(Number(p.ParamEyeROpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const blinkMixVal = ctx.clamp(Number(p.blinkMix ?? (1 - Math.min(rawOpenLPre, rawOpenRPre))) || 0, 0, 1);
      const winkRVal = ctx.clamp(Number(p.winkR) || 0, 0, 1);
      const eyeBandBlinkActive = hasHybridV6 && !ctx.meshes.expr_blink && (blinkMixVal > 0.05 || winkRVal > 0.05);

      const simpleHeadLayers = ['head_base', ...ctx.EXPR_LAYERS, 'blush', 'sclera_L', 'sclera_R', 'eye_lids_mask', 'eyes_blink', 'face_happy'];
      for (const layerName of simpleHeadLayers) {
        const m = ctx.meshes[layerName];
        if (!m) continue;
        const z = ctx.layerDepths[layerName] ?? 0.24;
        for (let i = 0; i < m.vxCount; i++) {
          let bx = m.basePos[i * 2];
          let by = m.basePos[i * 2 + 1];
          if (layerName === 'head_base' && eyeBandBlinkActive) {
            for (const [side, closeAmt] of [['L', blinkMixVal], ['R', Math.max(blinkMixVal, winkRVal)]]) {
              if (closeAmt <= 0.05) continue;
              const ap = ctx.eyeAperture[side];
              if (!ap) continue;
              const wx = Math.exp(-((bx - ap.cx) * (bx - ap.cx)) / (2 * Math.pow(Math.max(12, ap.rx * 1.15), 2)));
              const wy = Math.exp(-((by - ap.cy) * (by - ap.cy)) / (2 * 16 * 16));
              const comp = ctx.clamp(closeAmt, 0, 1) * 0.55 * wx * wy;
              by = ctx.lerp(by, ap.cy, comp);
            }
          }
          const [wx0, wy0] = warpHeadPoint(bx, by, z);
          let wx = wx0, wy = wy0;
          if (hasHybridV6 && layerName === 'head_base' && m.hairWeight && m.hairWeight[i] > 0.01) {
            const hw = m.hairWeight[i];
            const [fdx, fdy] = evalFlowHairOffset(bx, by);
            const [tdx, tdy] = evalHeadTopHairOffset(bx, by);
            const capX = 9.2 * Math.tanh((fdx + tdx) / 9.2);
            const capY = 5.0 * Math.tanh((fdy + tdy) / 5.0);
            wx += capX * hw * headScale;
            wy += capY * hw * headScale;
          }
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 5. Irises & specular highlights with eye gaze travel
      const irisDx = ctx.clamp(Number(p.ParamEyeBallX ?? lookX) || 0, -1, 1) * ctx.irisTravel.maxX;
      const irisDy = ctx.clamp(Number(p.ParamEyeBallY ?? lookY) || 0, -1, 1) * ctx.irisTravel.maxY;
      for (const layerName of ['eye_iris_L', 'eye_iris_R', 'eye_highlight_L', 'eye_highlight_R']) {
        const m = ctx.meshes[layerName];
        if (!m) continue;
        const z = ctx.layerDepths[layerName] ?? 0.27;
        const hlFactor = layerName.startsWith('eye_highlight') ? 1.15 : 1.0;
        for (let i = 0; i < m.vxCount; i++) {
          const [wx, wy] = warpHeadPoint(m.basePos[i * 2] + irisDx * hlFactor, m.basePos[i * 2 + 1] + irisDy * hlFactor, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 6. Upper & lower eyelids deformed dynamically by ParamEyeLOpen / ParamEyeROpen
      const rawOpenL = ctx.clamp(Number(p.ParamEyeLOpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const rawOpenR = ctx.clamp(Number(p.ParamEyeROpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const happyMix = ctx.clamp(Number(p.happyMix ?? p.ParamSmile ?? 0) || 0, 0, 1);
      const squintMix = ctx.clamp(Number(p.squintMix) || 0, 0, 1);
      const openL = ctx.clamp(rawOpenL * (1 - happyMix * 0.85), 0, 1);
      const openR = ctx.clamp(rawOpenR * (1 - happyMix * 0.85), 0, 1);

      for (const [side, openVal] of [['L', openL], ['R', openR]]) {
        const closeVal = 1 - openVal;
        const ap = ctx.eyeAperture[side] || (side === 'L' ? { cx: 453.5, cy: 328.2, rx: 24.5, ry: 21.5 } : { cx: 568.5, cy: 328.2, rx: 24.5, ry: 21.5 });
        const upperM = ctx.meshes[`eyelid_upper_${side}`];
        if (upperM) {
          const z = ctx.layerDepths[`eyelid_upper_${side}`] ?? 0.29;
          const oy0 = upperM.orig[1], oh0 = upperM.orig[3];
          for (let i = 0; i < upperM.vxCount; i++) {
            const bx = upperM.basePos[i * 2];
            const by = upperM.basePos[i * 2 + 1];
            const rowU = ctx.clamp((by - oy0) / Math.max(1, oh0), 0, 1);
            const drop = 34.0 * closeVal * (0.25 + 0.75 * rowU) + squintMix * 4.5;
            const archFlatten = closeVal * (1 - Math.min(1, Math.abs(bx - ap.cx) / Math.max(8, ap.rx))) * 3.5;
            const [wx, wy] = warpHeadPoint(bx, by + drop + archFlatten, z);
            upperM.curPos[i * 2] = wx;
            upperM.curPos[i * 2 + 1] = wy;
          }
        }
        const lowerM = ctx.meshes[`eyelid_lower_${side}`];
        if (lowerM) {
          const z = ctx.layerDepths[`eyelid_lower_${side}`] ?? 0.29;
          const oy0 = lowerM.orig[1], oh0 = lowerM.orig[3];
          for (let i = 0; i < lowerM.vxCount; i++) {
            const bx = lowerM.basePos[i * 2];
            const by = lowerM.basePos[i * 2 + 1];
            const rowU = ctx.clamp((oy0 + oh0 - by) / Math.max(1, oh0), 0, 1);
            const lift = -9.0 * closeVal * (0.35 + 0.65 * rowU) - squintMix * 3.0;
            const [wx, wy] = warpHeadPoint(bx, by + lift, z);
            lowerM.curPos[i * 2] = wx;
            lowerM.curPos[i * 2 + 1] = wy;
          }
        }
      }

      // 7. Brows deformed by ParamBrowLY / ParamBrowRY
      const browLY = ctx.clamp(Number(p.ParamBrowLY ?? p.browY ?? 0) || 0, -1, 1);
      const browRY = ctx.clamp(Number(p.ParamBrowRY ?? p.browY ?? 0) || 0, -1, 1);
      for (const [bName, bVal, sgn] of [['brow_L', browLY, -1], ['brow_R', browRY, 1]]) {
        const m = ctx.meshes[bName];
        if (!m) continue;
        const z = ctx.layerDepths[bName] ?? 0.31;
        const pv = ctx.pivots[bName] || [bName === 'brow_L' ? 452 : 570, 286];
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const innerT = ctx.clamp((bx - pv[0]) / 28, -1, 1) * sgn;
          const lift = -bVal * 7.0 + squintMix * 3.5 - innerT * (bVal * 2.2 - squintMix * 2.0);
          const [wx, wy] = warpHeadPoint(bx, by + lift, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 8. 5-Viseme Mouth deformed gently by ParamMouthOpenY & ParamMouthForm
      const mouthOpenY = ctx.clamp(Number(p.ParamMouthOpenY ?? p.mouthOpenY ?? 0) || 0, 0, 1);
      const mouthForm = ctx.clamp(Number(p.ParamMouthForm ?? p.mouthForm ?? 0) || 0, -1, 1);
      for (const mName of ctx.MOUTH_VISEMES) {
        const m = ctx.meshes[mName];
        if (!m) continue;
        const z = ctx.layerDepths[mName] ?? 0.3;
        const pv = ctx.pivots[mName] || [511.5, 385.0];
        const sx = 1 + mouthForm * 0.11;
        const sy = mName === 'mouth_closed' ? 1 - mouthForm * 0.08 : 0.78 + mouthOpenY * 0.38;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = pv[0] + (m.basePos[i * 2] - pv[0]) * sx;
          const by = pv[1] + (m.basePos[i * 2 + 1] - pv[1]) * sy;
          const [wx, wy] = warpHeadPoint(bx, by, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 9. Ears (root locked to head, tip twitch + drag inertia)
      const earLRotDeg = Number(p.earLRotDeg) || 0;
      const earRRotDeg = Number(p.earRRotDeg) || 0;
      for (const [layerName, deg] of [['ear_left', earLRotDeg], ['ear_right', earRRotDeg]]) {
        const m = ctx.meshes[layerName];
        if (!m) continue;
        const z = ctx.layerDepths[layerName] ?? 0.22;
        const pv = ctx.pivots[layerName] || [512, 165];
        const [wpvX, wpvY] = warpHeadPoint(pv[0], pv[1], z);
        const rad = (deg * Math.PI) / 180;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = ctx.clamp((pv[1] - by) / 96, 0, 1);
          const ang = rad * Math.pow(u, 1.3);
          const dragLagX = -dragVx * 0.004 * u;
          if (Math.abs(ang) > 1e-4) {
            const c = Math.cos(ang), s = Math.sin(ang);
            const dx = wx - wpvX, dy = wy - wpvY;
            m.curPos[i * 2] = wpvX + dx * c - dy * s + dragLagX;
            m.curPos[i * 2 + 1] = wpvY + dx * s + dy * c;
          } else {
            m.curPos[i * 2] = wx + dragLagX;
            m.curPos[i * 2 + 1] = wy;
          }
        }
      }

      // 10. Front bangs (Z-depth 0.42 + subtle front hair spring sway)
      if (ctx.meshes.hair_bangs_front) {
        const m = ctx.meshes.hair_bangs_front;
        const z = ctx.layerDepths.hair_bangs_front ?? 0.42;
        const hfSpring = Number(p.hairFrontSpring) || 0;
        const pvY = (ctx.pivots.hair_bangs_front && ctx.pivots.hair_bangs_front[1]) || 175;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const u = ctx.clamp((by - pvY) / 195, 0, 1);
          const sway = (hfSpring - dragVx * 0.006) * Math.pow(u, 1.35);
          const [wx, wy] = warpHeadPoint(bx + sway, by - dragVy * 0.004 * u, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 11. Ahoge (crown locked + 3-node coupled spring chain + drag whip)
      if (ctx.meshes.ahoge) {
        const m = ctx.meshes.ahoge;
        const z = ctx.layerDepths.ahoge ?? 0.45;
        const pv = ctx.pivots.ahoge || [506, 106];
        const ahPos = Number(p.ahogeSpring) || 0;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = ctx.clamp((pv[1] - by) / 68, 0, 1);
          const [acx, acy] = sampleChain(hc.ahoge, u);
          const prog = Math.pow(u, 1.3);
          m.curPos[i * 2] = wx + (acx * 1.15 + (ahPos - dragVx * 0.008) * 0.25) * prog;
          m.curPos[i * 2 + 1] = wy + (acy + Math.abs(acx) * 0.12 - dragVy * 0.005) * prog;
        }
      }

      // 12. Side hair locks (pendulum spring swing + drag lag)
      for (const [layerName, pivotKey, springVal] of [
        ['hair_lock_left', 'hair_lock_left', Number(p.lockLSpring) || 0],
        ['hair_lock_right', 'hair_lock_right', Number(p.lockRSpring) || 0],
      ]) {
        const m = ctx.meshes[layerName];
        if (!m) continue;
        const z = ctx.layerDepths[layerName] ?? 0.34;
        const pv = ctx.pivots[pivotKey] || [500, 345];
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = ctx.clamp((by - pv[1]) / 260, 0, 1);
          const [bwx, bwy] = applyBodyScaleAndSquash(bx + bodyTx, by + bodyTy, 'body');
          m.curPos[i * 2] = ctx.lerp(wx, bwx, u * 0.45) + (springVal - dragVx * 0.01) * Math.pow(u, 1.45);
          m.curPos[i * 2 + 1] = ctx.lerp(wy, bwy, u * 0.45) - dragVy * 0.006 * u;
        }
      }

      // 13. Keyboard tray (omitted in compactPerch or small-scale simplifyProps)
      const kbDrop = (rm || hideDeskProps) ? 0 : tapEnergy * 1.65;
      if (!hideDeskProps && ctx.meshes.keyboard_fg) {
        const m = ctx.meshes.keyboard_fg;
        const kbPinStart = geom.deskCutY != null ? Number(geom.deskCutY) + 20 : 770;
        for (let i = 0; i < m.vxCount; i++) {
          const by = m.basePos[i * 2 + 1];
          const trayPin = by > kbPinStart ? ctx.clamp((1000 - by) / Math.max(80, 1000 - kbPinStart), 0, 1) : 1;
          m.curPos[i * 2] = m.basePos[i * 2];
          m.curPos[i * 2 + 1] = by + kbDrop * trayPin;
        }
      }

      // 13b. v6 Star-topology pose_* overlays + C1-smooth 2-bone sleeve IK skinning
      const has3Joint = !hasHybridV6 && Boolean(ctx.meshes.upper_arm_L && ctx.meshes.forearm_L && ctx.meshes.hand_L && ctx.meshes.upper_arm_R && ctx.meshes.forearm_R && ctx.meshes.hand_R);
      const armsSpec = p.arms || {};
      const armJoints = { L: null, R: null };
      const v6SleeveJoints = { L: null, R: null };
      ctx.rigState.lastBodyXform = { bodyScale, hipAnchor, entX, entY, entTiltRad, squashX, squashY, squashAnchorY };

      function wrapRad(r) {
        let x = (r + Math.PI) % (2 * Math.PI);
        if (x < 0) x += 2 * Math.PI;
        return x - Math.PI;
      }

      if (hasHybridV6) {
        const chestCx = torsoChestCenter ? torsoChestCenter[0] : 512;
        const chestCy = torsoChestCenter ? torsoChestCenter[1] : 560;
        const dualReachMix = ctx.clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0), 0, 1);
        const mouseGrabMix = ctx.clamp(Number(p.mouseGrabMix) || 0, 0, 1);
        const leftTypingBusy = Boolean(p.leftTypingBusy);
        const mouseWaveDx = ctx.clamp(Number(p.mouseWaveDx) || 0, -28, 30);
        const mouseWaveDy = ctx.clamp(Number(p.mouseWaveDy) || 0, -14, 14);
        const mouseWaveTilt = ctx.clamp(Number(p.mouseWaveTilt) || 0, -0.14, 0.14);
        const mouseClickPulse = ctx.clamp(Number(p.mouseClickPulse) || 0, 0, 1);
        const curBx = p.cursorTargetBx != null ? Number(p.cursorTargetBx) : 512;
        const curBy = p.cursorTargetBy != null ? Number(p.cursorTargetBy) : 360;
        const grabCurl = ctx.clamp(Number(p.reachGrabCurl) || 0, 0, 1);
        const shYAvg = ((ctx.armKinematics.L?.shoulder?.[1] ?? 468) + (ctx.armKinematics.R?.shoulder?.[1] ?? 468)) * 0.5;
        const rWrist = ctx.armKinematics.R?.wrist || [644, 718];
        for (const poseName of ctx.POSE_LAYERS) {
          const m = ctx.meshes[poseName];
          if (!m) continue;
          const isFists = poseName === 'pose_cute_fists';
          // Confirmed in atlas pixels: pose_left_tap = viewer-RIGHT arm + white mouse (mouse center ~753.4, 784.4);
          // pose_right_tap = viewer-LEFT poised arm.
          const isRightGrab = poseName === 'pose_left_tap';
          const isLeftPoised = poseName === 'pose_right_tap';
          const poseActiveMix = isRightGrab
            ? Math.max(dualReachMix, mouseGrabMix)
            : isLeftPoised
              ? (leftTypingBusy ? 0 : Math.max(dualReachMix, mouseGrabMix * 0.92))
              : 0;
          const activeMouseGrab = !compactPerch && poseActiveMix > 0.01 && (isRightGrab || isLeftPoised);
          let grabDx = 0, grabDy = 0, grabAng = 0;
          // Anchor rotation at shoulder [604, 468] for seamless continuous sweep across the full arm length (ZERO shear/kink!)
          const grabPivotX = isRightGrab ? 604.0 : (rWrist[0] + 28);
          const grabPivotY = isRightGrab ? 468.0 : (rWrist[1] + 28);
          const pinStartPoseY = isRightGrab ? 468.0 : Math.max(shYAvg + 8, m.orig[1] + 8);
          if (activeMouseGrab) {
            if (isRightGrab) {
              const reachAng = ctx.clamp(-((curBx - 512) / 340) * 0.045, -0.048, 0.048) * dualReachMix;
              const wMouse = ctx.clamp(mouseGrabMix, 0, 1);
              // Negative angle rotates vector (dx=149, dy=316) rightward (~+-16px X, +-7.5px Y)
              const waveAng = ctx.clamp(-(mouseWaveDx / 24) * 0.052 + mouseWaveTilt * 0.18, -0.058, 0.058);
              grabDx = 0;
              grabDy = 0;
              grabAng = ctx.lerp(reachAng, waveAng, wMouse);
            } else {
              grabDx = (rm ? 0 : Math.sin(t * 1.85) * 1.0) * poseActiveMix;
              grabDy = (rm ? 0 : Math.sin(t * 2.4 + 0.6) * 1.6) * poseActiveMix;
            }
          }
          const cG = Math.cos(grabAng), sG = Math.sin(grabAng);
          for (let i = 0; i < m.vxCount; i++) {
            const x = m.basePos[i * 2];
            const y = m.basePos[i * 2 + 1];
            const hw = (!ctx.meshes.hair_back && m.hairWeight) ? m.hairWeight[i] : 0;
            const armW = 1 - hw;
            const chestW = Math.exp(-((y - (chestCy - 20)) * (y - (chestCy - 20))) / (2 * 95 * 95));
            const sx = 1 + breathWave * 0.012 * chestW * armW;
            const sy = 1 + breathWave * 0.008 * chestW * armW;
            const upperPin = y > deskCutY ? ctx.clamp((deskCutY + 110 - y) / 110, 0, 1) : 1;
            let wx = chestCx + (x - chestCx) * sx + bodyTx * upperPin;
            let wy = chestCy + (y - chestCy) * sy + bodyTy * upperPin + (isFists ? 0 : kbDrop * (1 - upperPin * 0.6) * armW);
            if (activeMouseGrab && armW > 0.01) {
              const shoulderPin = isRightGrab ? ctx.smoothStep(ctx.clamp((y - pinStartPoseY) / 140, 0, 1)) : ctx.smoothStep(ctx.clamp((y - pinStartPoseY) / 56, 0, 1));
              const wM = armW * shoulderPin;
              let dxG = grabDx;
              let dyG = grabDy;
              if (isRightGrab) {
                if (Math.abs(grabAng) > 1e-4) {
                  const pxG = x - grabPivotX, pyG = y - grabPivotY;
                  dxG += pxG * cG - pyG * sG - pxG;
                  dyG += pxG * sG + pyG * cG - pyG;
                }
                const clickDip = mouseClickPulse * 2.8 * ctx.smoothStep(ctx.clamp((y - 620) / 100, 0, 1));
                dyG += clickDip;
              }
              wx += dxG * wM;
              wy += dyG * wM;
            }
            if (hw > 0.01) {
              const [hdx, hdy] = evalFlowHairOffset(x, y);
              wx = ctx.lerp(wx, x + bodyTx + hdx, hw);
              wy = ctx.lerp(wy, y + bodyTy + hdy, hw);
            }
            const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
            m.curPos[i * 2] = fx;
            m.curPos[i * 2 + 1] = fy;
          }
        }

        const midX = Number(ctx.pivots.torso_body?.[0] ?? geom.hipAnchor?.[0] ?? (ctx.BASE_W * 0.5));
        const isChibi = Boolean(ctx.manifest.skin === 'small-chibi' || (typeof ctx.manifest.rigRevision === 'string' && ctx.manifest.rigRevision.includes('chibi')));
        const typingPostureMix = ctx.clamp(Number(p.typingMix) || 0, 0, 1);

        function deformV6SleeveIK(sideKey, bendSign, spec) {
          const m = ctx.meshes[`idle_hand_${sideKey}`];
          const kin = ctx.armKinematics[sideKey] || ctx.armKinematics.L;
          if (!m || !kin) return;

          const sh0 = kin.shoulder;
          const el0 = kin.elbow;
          const wr0 = kin.wrist;
          const l1_rest = Math.max(20, Number(kin.upperArmLength) || Math.hypot(el0[0] - sh0[0], el0[1] - sh0[1]));
          const l2_rest = Math.max(20, Number(kin.forearmLength) || Math.hypot(wr0[0] - el0[0], wr0[1] - el0[1]));
          const l1_reach = Math.max(l1_rest, Number(kin.upperArmReach) || l1_rest);
          const l2_reach = Math.max(l2_rest, Number(kin.forearmReach) || l2_rest);
          const handLength = Math.max(12, Number(kin.handLength) || 48);

          const reachMix = ctx.clamp(Number(spec?.reachMix) || 0, 0, 1);
          const idleGestureEnv = ctx.clamp(Number(spec?.idleGestureEnv ?? p.idleGestureEnv) || 0, 0, 1);
          // Do NOT stretch upper/forearm lengths during typing or un-raised idle gestures; that shoves native hands below the keyboard.
          const reachBlend = ctx.clamp(reachMix, 0, 1);

          const defTarget = compactPerch ? [sideKey === 'L' ? 355 : 669, Math.min(710, deskCutY - 14)] : kin.idleTarget;
          const tx = spec && spec.targetX != null ? Number(spec.targetX) : defTarget[0];
          const ty = spec && spec.targetY != null ? Number(spec.targetY) : defTarget[1];

          const sideSign = sideKey === 'L' ? -1 : 1;
          const shNow = [
            sh0[0] + bodyTx + (tx - midX) * 0.04 * typingPostureMix,
            sh0[1] + bodyTy + shoulderLiftY + (isChibi ? 6.0 : 4.0) * typingPostureMix,
          ];
          const l1 = ctx.lerp(l1_rest, l1_reach, reachBlend);
          const l2 = ctx.lerp(l2_rest, l2_reach, reachBlend);

          const baseAng1 = Math.atan2(el0[1] - sh0[1], el0[0] - sh0[0]);
          const baseAng2 = Math.atan2(wr0[1] - el0[1], wr0[0] - el0[0]);

          const handTiltDeg = Number(spec?.wristDeg) || 0;
          const tiltRad = (handTiltDeg * Math.PI) / 180;
          const ax0 = sideSign * -0.10;
          const ay0 = 0.995;
          const aLen = Math.hypot(ax0, ay0) || 1;
          const ux0 = ax0 / aLen, uy0 = ay0 / aLen;
          const ct = Math.cos(tiltRad), st = Math.sin(tiltRad);
          const approachDir = [ux0 * ct - uy0 * st, ux0 * st + uy0 * ct];
          const wristAim = [
            tx - approachDir[0] * (handLength * 0.72),
            ty - approachDir[1] * (handLength * 0.72),
          ];

          const ik = ctx.solveTwoBoneIK(shNow, wristAim, l1, l2, bendSign);
          const elNow = ik.elbow;
          const wrNow = ik.wrist;

          const ang1 = Math.atan2(elNow[1] - shNow[1], elNow[0] - shNow[0]);
          const ang2 = Math.atan2(wrNow[1] - elNow[1], wrNow[0] - elNow[0]);
          let dAng1 = wrapRad(ang1 - baseAng1);
          let dAng2 = wrapRad(ang2 - baseAng2 - dAng1);
          // Keep draped v6 sleeves + hanging tassels from inverting while letting center keys (G/H/T/Y/B/N) reach visibly inward
          dAng1 = ctx.clamp(dAng1, -0.44, 0.44);
          dAng2 = ctx.clamp(dAng2, -0.48, 0.48);
          const totAng = dAng1 + dAng2;
          if (Math.abs(totAng) > 0.62) dAng2 = ctx.clamp(totAng, -0.62, 0.62) - dAng1;
          const tapP = ctx.clamp(Number(spec?.tapPulse) || 0, 0, 1);
          const centerReach = ctx.clamp(Number(sideKey === 'L' ? p.centerReachL : p.centerReachR) || 0, 0, 1);
          const keyDx = ctx.clamp(Number(sideKey === 'L' ? p.activeKeyDxL : p.activeKeyDxR) || 0, sideKey === 'L' ? -22 : -48, sideKey === 'L' ? 48 : 22);
          const tapTilt = tapP * (0.14 + centerReach * 0.14) * -bendSign;
          const dAng3 = tiltRad + tapTilt;
          const tapPushY = tapP * (p.useArticulatedHands ? 2.2 : (8.5 + centerReach * 2.8));
          const tapPushX = p.useArticulatedHands ? 0 : keyDx * (0.34 + tapP * 0.44);
          const tapScaleY = p.useArticulatedHands ? 1 : (1 - tapP * (0.036 + centerReach * 0.022));
          const wrWithTap = [wrNow[0] + tapPushX, wrNow[1] + tapPushY];

          const u1x = (el0[0] - sh0[0]) / Math.max(1, l1_rest);
          const u1y = (el0[1] - sh0[1]) / Math.max(1, l1_rest);
          const u2x = (wr0[0] - el0[0]) / Math.max(1, l2_rest);
          const u2y = (wr0[1] - el0[1]) / Math.max(1, l2_rest);
          let bxVec = u1x + u2x, byVec = u1y + u2y;
          const bLen = Math.hypot(bxVec, byVec) || 1;
          bxVec /= bLen;
          byVec /= bLen;

          const faCurDx = wrNow[0] - elNow[0], faCurDy = wrNow[1] - elNow[1];
          const faCurLen = Math.max(1, Math.hypot(faCurDx, faCurDy));
          const u2CurX = faCurDx / faCurLen, u2CurY = faCurDy / faCurLen;

          const c1 = Math.cos(dAng1), s1 = Math.sin(dAng1);
          const angTot = dAng1 + dAng2;
          const c2 = Math.cos(angTot), s2 = Math.sin(angTot);
          const band = 38.0;
          const stretchL2 = l2 - l2_rest;

          for (let i = 0; i < m.vxCount; i++) {
            const px0 = m.basePos[i * 2];
            const py0 = m.basePos[i * 2 + 1];
            const s = (px0 - el0[0]) * bxVec + (py0 - el0[1]) * byVec;
            const wFore = ctx.smoothStep(ctx.clamp((s + band) / (2.0 * band), 0.0, 1.0));
            const uFore = ctx.clamp(((px0 - el0[0]) * u2x + (py0 - el0[1]) * u2y) / Math.max(1.0, l2_rest), 0.0, 1.15);

            const dx1 = px0 - sh0[0], dy1 = py0 - sh0[1];
            const upX = shNow[0] + dx1 * c1 - dy1 * s1;
            const upY = shNow[1] + dx1 * s1 + dy1 * c1;

            const dx2 = px0 - el0[0], dy2 = (py0 - el0[1]) * (1 + (tapScaleY - 1) * uFore);
            const foX = elNow[0] + dx2 * c2 - dy2 * s2 + u2CurX * (stretchL2 * uFore) + tapPushX * Math.pow(uFore, 0.72);
            const foY = elNow[1] + dx2 * s2 + dy2 * c2 + u2CurY * (stretchL2 * uFore) + tapPushY * Math.pow(uFore, 0.8);

            let wx = ctx.lerp(upX, foX, wFore);
            let wy = ctx.lerp(upY, foY, wFore);
            const hw = (!ctx.meshes.hair_back && m.hairWeight) ? m.hairWeight[i] : 0;
            if (hw > 0.01) {
              const [hdx, hdy] = evalFlowHairOffset(px0, py0);
              wx = ctx.lerp(wx, px0 + bodyTx + hdx, hw);
              wy = ctx.lerp(wy, py0 + bodyTy + hdy, hw);
            }
            const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
            m.curPos[i * 2] = fx;
            m.curPos[i * 2 + 1] = fy;
          }

          const shWorld = applyBodyScaleAndSquash(shNow[0], shNow[1], 'body');
          const elWorld = applyBodyScaleAndSquash(elNow[0], elNow[1], 'body');
          const wrWorld = applyBodyScaleAndSquash(wrWithTap[0], wrWithTap[1], 'body');
          armJoints[sideKey] = {
            shoulder: shWorld,
            elbow: elWorld,
            wrist: wrWorld,
            forearmAngle: Math.atan2(wrWorld[1] - elWorld[1], wrWorld[0] - elWorld[0]),
            handAngle: Math.atan2(approachDir[1], approachDir[0]),
            wristDeg: (dAng3 * 180) / Math.PI,
            alpha: ctx.clamp(Number(spec?.alpha ?? 1), 0, 1),
          };
          v6SleeveJoints[sideKey] = {
            sh0, el0, wr0, shNow, elNow, wrWithTap,
            l1, l1_rest, l2, l2_rest,
            baseAng1, baseAng2, ang1,
            bisecAng: Math.atan2(byVec, bxVec),
          };
        }

        deformV6SleeveIK('L', 1, armsSpec.left);
        deformV6SleeveIK('R', -1, armsSpec.right);
      }
      ctx.rigState.lastV6SleeveJoints = v6SleeveJoints;

      // 14. 3-Joint Articulated Arm FK/IK (with legacy fallback; disabled on v6)

      function deform3JointArm(sideKey, bendSign, spec) {
        const kin = ctx.armKinematics[sideKey] || ctx.armKinematics.L;
        const uM = ctx.meshes[`upper_arm_${sideKey}`];
        const fM = ctx.meshes[`forearm_${sideKey}`];
        const hM = ctx.meshes[`hand_${sideKey}`];
        if (!uM || !fM || !hM || !kin) return;

        const sh0 = kin.shoulder;
        const el0 = kin.elbow;
        const wr0 = kin.wrist;
        const l1 = kin.upperArmLength || Math.hypot(el0[0] - sh0[0], el0[1] - sh0[1]);
        const l2 = kin.forearmLength || Math.hypot(wr0[0] - el0[0], wr0[1] - el0[1]);

        const baseAng1 = Math.atan2(el0[1] - sh0[1], el0[0] - sh0[0]);
        const baseAng2 = Math.atan2(wr0[1] - el0[1], wr0[0] - el0[0]);

        const shNow = [sh0[0] + bodyTx, sh0[1] + bodyTy + shoulderLiftY];
        let elNow, wrNow, dAng1, dAng2, dAng3;

        if (spec && spec.shoulderDeg != null && spec.targetX == null) {
          dAng1 = ((Number(spec.shoulderDeg) || 0) * Math.PI) / 180;
          dAng2 = ((Number(spec.elbowDeg) || 0) * Math.PI) / 180;
          dAng3 = ((Number(spec.wristDeg) || 0) * Math.PI) / 180;
          const ang1 = baseAng1 + dAng1;
          const ang2 = baseAng2 + dAng1 + dAng2;
          elNow = [shNow[0] + Math.cos(ang1) * l1, shNow[1] + Math.sin(ang1) * l1];
          wrNow = [elNow[0] + Math.cos(ang2) * l2, elNow[1] + Math.sin(ang2) * l2];
        } else {
          const defTarget = compactPerch ? [sideKey === 'L' ? 355 : 669, 710] : kin.idleTarget;
          const tx = spec && spec.targetX != null ? Number(spec.targetX) : defTarget[0];
          const ty = spec && spec.targetY != null ? Number(spec.targetY) : defTarget[1];
          // Map palm/key-zone target cleanly back to wrist cuff position
          const wristAim = [tx - bendSign * -12, ty - 42];
          const ik = ctx.solveTwoBoneIK(shNow, wristAim, l1, l2, bendSign);
          elNow = ik.elbow;
          wrNow = ik.wrist;
          const ang1 = Math.atan2(elNow[1] - shNow[1], elNow[0] - shNow[0]);
          const ang2 = Math.atan2(wrNow[1] - elNow[1], wrNow[0] - elNow[0]);
          dAng1 = ang1 - baseAng1;
          dAng2 = ang2 - baseAng2 - dAng1;
          const tapTilt = (Number(spec?.tapPulse) || 0) * 0.14 * -bendSign;
          dAng3 = (((Number(spec?.wristDeg) || 0) * Math.PI) / 180) + tapTilt;
        }

        const tapPushY = (Number(spec?.tapPulse) || 0) * (p.useArticulatedHands ? 2.2 : 0);
        const wrWithTap = [wrNow[0], wrNow[1] + tapPushY];
        const shWorld = applyBodyScaleAndSquash(shNow[0], shNow[1], 'body');
        const elWorld = applyBodyScaleAndSquash(elNow[0], elNow[1], 'body');
        const wrWorld = applyBodyScaleAndSquash(wrWithTap[0], wrWithTap[1], 'body');
        armJoints[sideKey] = {
          shoulder: shWorld,
          elbow: elWorld,
          wrist: wrWorld,
          forearmAngle: Math.atan2(wrWorld[1] - elWorld[1], wrWorld[0] - elWorld[0]),
          handAngle: baseAng2 + dAng1 + dAng2 + dAng3,
          wristDeg: (dAng3 * 180) / Math.PI,
          alpha: ctx.clamp(Number(spec?.alpha ?? 1), 0, 1) * (1 - ctx.clamp(Number(spec?.reachMix) || 0, 0, 1)),
        };

        function transformSegment(mesh, p0, pNow, rotRad, extraScaleY) {
          const c = Math.cos(rotRad), s = Math.sin(rotRad);
          for (let i = 0; i < mesh.vxCount; i++) {
            const dx = mesh.basePos[i * 2] - p0[0];
            const dy = (mesh.basePos[i * 2 + 1] - p0[1]) * (extraScaleY || 1);
            const wx = pNow[0] + dx * c - dy * s;
            const wy = pNow[1] + dx * s + dy * c;
            const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
            mesh.curPos[i * 2] = fx;
            mesh.curPos[i * 2 + 1] = fy;
          }
        }

        const tapSquash = 1 - (Number(spec?.tapPulse) || 0) * 0.08;
        transformSegment(uM, sh0, shNow, dAng1, 1);
        transformSegment(fM, el0, elNow, dAng1 + dAng2, 1);
        transformSegment(hM, wr0, wrWithTap, dAng1 + dAng2 + dAng3, tapSquash);
      }

      if (has3Joint) {
        deform3JointArm('L', 1, armsSpec.left);
        deform3JointArm('R', -1, armsSpec.right);
      }
      ctx.rigState.lastArmJoints = armJoints;

      function deformLegacyArm(layerName, isTap, pulse, sideSign, reachSpec) {
        const m = ctx.meshes[layerName];
        if (!m) return;
        const pv = ctx.pivots[layerName] || [sideSign < 0 ? 400 : 624, 526];
        const rotRad = reachSpec && reachSpec.reachDeg ? (reachSpec.reachDeg * Math.PI) / 180 : 0;
        const tx = Number(reachSpec?.tx) || 0;
        const ty = Number(reachSpec?.ty) || 0;
        const c = Math.cos(rotRad), s = Math.sin(rotRad);
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const u = ctx.clamp((by - 520) / 240, 0, 1);
          let wx = bx + tx + bodyTx * (1 - u * 0.45);
          let wy = by + ty + bodyTy * (1 - u * 0.45);
          if (isTap) {
            wy += rm ? 0 : pulse * 4.5 * Math.sin(u * Math.PI * 0.85);
            wx += rm ? 0 : pulse * 2.0 * sideSign * u;
          } else {
            wy += rm ? 0 : -breathWave * 1.4 * u;
          }
          if (Math.abs(rotRad) > 1e-4) {
            const dx = wx - pv[0], dy = wy - pv[1];
            wx = pv[0] + dx * c - dy * s;
            wy = pv[1] + dx * s + dy * c;
          }
          const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
          m.curPos[i * 2] = fx;
          m.curPos[i * 2 + 1] = fy;
        }
      }

      deformLegacyArm('arm_left_idle', false, Number(p.leftTapPulse) || 0, -1, armsSpec.left);
      deformLegacyArm('arm_left_tap', true, Number(p.leftTapPulse) || 0, -1, null);
      deformLegacyArm('arm_left_reach', false, 0, -1, armsSpec.left);
      deformLegacyArm('arm_right_idle', false, Number(p.rightTapPulse) || 0, 1, armsSpec.right);
      deformLegacyArm('arm_right_tap', true, Number(p.rightTapPulse) || 0, 1, null);
      deformLegacyArm('arm_right_reach', false, 0, 1, armsSpec.right);

      // Compute v6 active expressions & poses
      const activeExprs = [];
      const activePoses = [];
      if (hasHybridV6) {
        const ia = String(p.idleAction || 'none');
        const scMode = String(p.sceneMode || 'casual');
        const cozyMixVal = ctx.clamp(Number(p.cozyMix) || 0, 0, 1);
        const typingMixVal = ctx.clamp(Number(p.typingMix) || 0, 0, 1);
        const blinkAmt = ctx.clamp(Math.max(blinkMixVal, winkRVal), 0, 1);
        let baseExpr = null;
        if (ctx.meshes.expr_happy_purr && happyMix > 0.15) {
          baseExpr = ['expr_happy_purr', happyMix];
        } else if (ctx.meshes.expr_sleepy && (ia === 'desk_doze' || scMode === 'night' || cozyMixVal > 0.45)) {
          baseExpr = ['expr_sleepy', ia === 'desk_doze' ? 1 : Math.max(cozyMixVal, 0.85)];
        } else if (ctx.meshes.expr_comfort && (scMode === 'comfort' || ia === 'sip_milk_tea' || ia === 'warm_paws')) {
          baseExpr = ['expr_comfort', 0.92];
        } else if (ctx.meshes.expr_curious && (ia === 'ear_radar' || ia === 'look_around' || ia === 'count_stars' || p.chaseActive)) {
          baseExpr = ['expr_curious', 0.92];
        } else if (ctx.meshes.expr_focus && (typingMixVal > 0.35 || scMode === 'academic')) {
          baseExpr = ['expr_focus', Math.max(typingMixVal, scMode === 'academic' ? 0.85 : 0)];
        }
        if (ctx.meshes.expr_blink && blinkAmt > 0.05) {
          if (baseExpr && blinkAmt < 0.95) activeExprs.push([baseExpr[0], baseExpr[1] * (1 - blinkAmt)]);
          activeExprs.push(['expr_blink', blinkAmt]);
        } else if (baseExpr) {
          activeExprs.push(baseExpr);
        }

        const cuteFistsMix = ctx.clamp(Number(p.cuteFistsMix) || 0, 0, 1);
        const dualReachMix = ctx.clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0), 0, 1);
        const mouseGrabMix = ctx.clamp(Number(p.mouseGrabMix) || 0, 0, 1);
        const leftTypingBusy = Boolean(p.leftTypingBusy);
        const leftPoseMix = leftTypingBusy ? 0 : Math.max(dualReachMix, mouseGrabMix * 0.92);
        const rightPoseMix = Math.max(dualReachMix, mouseGrabMix);
        if (compactPerch) {
          if (cuteFistsMix > 0.01 && ctx.meshes.pose_cute_fists) {
            const pm = ctx.meshes.pose_cute_fists;
            const hy = Number(hipAnchor[1]) || 745;
            const preCutY = hy + (deskCutY - hy) / Math.max(0.25, bodyScale);
            const frac = ctx.clamp((preCutY - pm.orig[1]) / Math.max(1, pm.orig[3]), 0, 1);
            const clipMaxV = (pm.atlas[1] + frac * pm.atlas[3]) / Math.max(1, ctx.atlasSize[1]);
            activePoses.push(['pose_cute_fists', cuteFistsMix, clipMaxV, [0, 0, ctx.BASE_W, deskCutY]]);
          }
        } else if (cuteFistsMix > 0.01 && ctx.meshes.pose_cute_fists) {
          activePoses.push(['pose_cute_fists', cuteFistsMix, 2.0, null]);
        } else if (leftPoseMix > 0.01 || rightPoseMix > 0.01) {
          if (leftPoseMix > 0.01 && ctx.meshes.pose_right_tap) activePoses.push(['pose_right_tap', leftPoseMix, 2.0, null]);
          if (rightPoseMix > 0.01 && ctx.meshes.pose_left_tap) activePoses.push(['pose_left_tap', rightPoseMix, 2.0, null]);
        }
      }

      const hybridOverlay = ctx.manifest && ctx.manifest.posePatchMode === 'hybrid-overlay';
      const replaceTorsoSet = new Set(Array.isArray(ctx.manifest?.poseReplaceTorso) ? ctx.manifest.poseReplaceTorso : ['pose_cute_fists']);
      let maxPoseA = 0;
      let replacePoseA = 0;
      let hideIdleLA = 0;
      let hideIdleRA = 0;
      for (let i = 0; i < activePoses.length; i++) {
        const pname = activePoses[i][0];
        const rawA = activePoses[i][1];
        if (rawA > maxPoseA) maxPoseA = rawA;
        if (replaceTorsoSet.has(pname) && rawA > replacePoseA) replacePoseA = rawA;
        if ((pname === 'pose_right_tap' || pname === 'pose_both_tap' || pname === 'pose_knead_kb' || pname === 'pose_cute_fists') && rawA > hideIdleLA) {
          hideIdleLA = rawA;
        }
        if ((pname === 'pose_left_tap' || pname === 'pose_both_tap' || pname === 'pose_knead_kb' || pname === 'pose_cute_fists') && rawA > hideIdleRA) {
          hideIdleRA = rawA;
        }
        activePoses[i][1] = Math.min(1.0, rawA * 1.18);
      }
      const torsoDriverA = hybridOverlay ? replacePoseA : maxPoseA;
      const torsoAlpha = torsoDriverA < 0.35 ? 1.0 : Math.max(0.0, (0.85 - torsoDriverA) / 0.50);
      const isChibiRig = Boolean(ctx.manifest.skin === 'small-chibi' || (typeof ctx.manifest.rigRevision === 'string' && ctx.manifest.rigRevision.includes('chibi')));
      const dualReachForMask = (!compactPerch && hasHybridV6 && !isChibiRig)
        ? ctx.clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0, Number(p.mouseGrabMix) || 0), 0, 1)
        : 0;
      const cuteForMask = ctx.clamp(Number(p.cuteFistsMix) || 0, 0, 1);
      const useArmCurlMask = dualReachForMask > 0.01 && cuteForMask <= 0.01;
      // Preserve adult idle_hand_L/R outer hair curls + white shoulder ruffles (covers chair_back navy slabs) while crossfading lower sleeves.
      const idleCurlMaskL = useArmCurlMask ? ctx.clamp(hideIdleLA * 1.18, 0, 1) : 0;
      const idleCurlMaskR = useArmCurlMask ? ctx.clamp(hideIdleRA * 1.18, 0, 1) : 0;
      const mgFade = ctx.clamp(Number(p.mouseGrabMix) || 0, 0, 1);
      const idleHandLAlpha = useArmCurlMask ? 1.0 : (1.0 - ctx.smoothStep(ctx.clamp((hideIdleLA - 0.12) / 0.60, 0, 1)));
      // Fade idle_hand_R cleanly away when pose_left_tap grabs the mouse (zero double-forearm/elbow!)
      const idleHandRAlpha = (useArmCurlMask ? 1.0 : (1.0 - ctx.smoothStep(ctx.clamp((hideIdleRA - 0.12) / 0.60, 0, 1)))) * (1.0 - mgFade);
      // Fade torso_body baked outer sleeves whenever moving/pose sleeves replace them (eliminates double-elbow ghosting!)
      const activeDxL = Math.abs(Number(p.activeKeyDxL) || 0);
      const activeDxR = Math.abs(Number(p.activeKeyDxR) || 0);
      const torsoFadeL = hasHybridV6 && !compactPerch
        ? ctx.clamp(Math.max(hideIdleLA, Number(p.leftTapPulse) || 0, activeDxL > 8 ? (activeDxL - 8) / 20 : 0), 0, 1)
        : 0;
      const torsoFadeR = hasHybridV6 && !compactPerch
        ? ctx.clamp(Math.max(hideIdleRA, Number(p.mouseGrabMix) || 0, Number(p.rightTapPulse) || 0, activeDxR > 8 ? (activeDxR - 8) / 20 : 0), 0, 1)
        : 0;

      // Compute viseme weights
      const activeViseme = ctx.MOUTH_VISEMES.includes(p.mouthViseme)
        ? p.mouthViseme
        : mouthOpenY > 0.14
          ? (mouthForm > 0.35 ? 'mouth_i' : mouthForm < -0.35 ? 'mouth_u' : mouthOpenY > 0.5 ? 'mouth_a' : 'mouth_o')
          : 'mouth_closed';

      const frame = {
        t,
        reduceMotion: rm,
        compactPerch,
        hideDeskProps,
        hasHybridV6,
        hasV5Face: !hasHybridV6 && Boolean(ctx.meshes.sclera_L && ctx.meshes.eyelid_upper_L && ctx.meshes.hair_bangs_front),
        has3Joint,
        useArticulatedHands: Boolean(!hasHybridV6 && p.useArticulatedHands && has3Joint),
        activeExprs,
        activePoses,
        torsoAlpha,
        idleHandLAlpha,
        idleHandRAlpha,
        idleCurlMaskL,
        idleCurlMaskR,
        torsoFadeL,
        torsoFadeR,
        deskCutY,
        bodyScale,
        hipAnchorY: Number(hipAnchor[1]) || 745,
        openL,
        openR,
        rawOpenL,
        rawOpenR,
        blinkMix: ctx.clamp(Number(p.blinkMix ?? (1 - Math.min(rawOpenL, rawOpenR))) || 0, 0, 1),
        happyMix,
        blushMix: ctx.clamp(Number(p.ParamCheek ?? p.blushMix ?? 0.35) || 0, 0, 1),
        activeViseme,
        mouthOpenY,
        isSpeaking: Boolean(p.isSpeaking || (activeViseme !== 'mouth_closed' && mouthOpenY > 0.05)),
        leftDown: Boolean(p.leftDown),
        rightDown: Boolean(p.rightDown),
        leftArmMix: ctx.clamp(Number(armsSpec.left?.tapMix ?? (p.leftDown ? 1 : 0)) || 0, 0, 1),
        rightArmMix: ctx.clamp(Number(armsSpec.right?.tapMix ?? (p.rightDown ? 1 : 0)) || 0, 0, 1),
        leftReachMix: ctx.clamp(Number(armsSpec.left?.reachMix) || 0, 0, 1),
        rightReachMix: ctx.clamp(Number(armsSpec.right?.reachMix) || 0, 0, 1),
        leftAlpha: ctx.clamp(Number(armsSpec.left?.alpha ?? 1), 0, 1),
        rightAlpha: ctx.clamp(Number(armsSpec.right?.alpha ?? 1), 0, 1),
        headpatActive: Boolean(p.headpatActive),
        catAlpha: ctx.clamp(Number(p.catAlpha ?? 1), 0, 1),
        showOrbitStars: p.showOrbitStars !== false,
        warpHeadPoint,
        eyeAperture: ctx.eyeAperture,
        squintMix,
      };
      ctx.rigState.lastFrame = frame;
      return frame;
    }
    return { computeDeformedState };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
