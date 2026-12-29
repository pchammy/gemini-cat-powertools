(function initGeminiCatRig_createRigBackends(global) {
  'use strict';
  const parts = (global.__GeminiCatRigParts = global.__GeminiCatRigParts || {});
  parts.createRigBackends = function createRigBackends(ctx) {
    const EYE_STENCIL_SEGS = 20;
    const eyeStencilVerts = new Float32Array((EYE_STENCIL_SEGS + 2) * 2);
    const fxVertsScratch = [];
    let fxFloatBuf = new Float32Array(1024);

    function buildEyeStencilVerts(side, openVal, squintMix, warpFn) {
      const ap = ctx.eyeAperture[side] || { cx: side === 'L' ? 453.5 : 568.5, cy: 328.2, rx: 24.5, ry: 21.5 };
      const closeVal = ctx.clamp(1 - ctx.clamp(openVal, 0, 1), 0, 1);
      const sq = ctx.clamp(squintMix || 0, 0, 1);
      const openScale = Math.max(0.02, 1.0 - Math.pow(closeVal, 0.85) * 0.98) * (1.0 - sq * 0.28);
      const cy = ap.cy + closeVal * 3.5;
      const ry = Math.max(0.5, ap.ry * 1.03 * openScale);
      const rx = ap.rx * 1.04;
      const segs = EYE_STENCIL_SEGS;
      const verts = eyeStencilVerts;
      const [cwx, cwy] = warpFn(ap.cx, cy, 0.26);
      verts[0] = cwx;
      verts[1] = cwy;
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const [wx, wy] = warpFn(ap.cx + Math.cos(a) * rx, cy + Math.sin(a) * ry, 0.26);
        verts[(i + 1) * 2] = wx;
        verts[(i + 1) * 2 + 1] = wy;
      }
      return verts;
    }

    function pushStarTriangles(verts, cx, cy, r, rotRad, paletteIdx, alpha) {
      const innerR = r * 0.28;
      const cosR = Math.cos(rotRad);
      const sinR = Math.sin(rotRad);
      const rotPt = (x, y) => [cx + x * cosR - y * sinR, cy + x * sinR + y * cosR];
      const tips = [rotPt(0, -r), rotPt(r * 0.92, 0), rotPt(0, r), rotPt(-r * 0.92, 0)];
      const mids = [rotPt(innerR, -innerR), rotPt(innerR, innerR), rotPt(-innerR, innerR), rotPt(-innerR, -innerR)];
      const center = [cx, cy];
      const palettes = [
        [[0.48, 0.87, 0.98], [0.75, 0.71, 0.99], [0.96, 0.68, 0.88], [0.99, 0.91, 0.65]],
        [[0.98, 0.65, 0.86], [0.82, 0.68, 0.99], [0.52, 0.85, 0.99], [0.99, 0.86, 0.72]],
        [[0.99, 0.91, 0.62], [0.98, 0.71, 0.88], [0.68, 0.73, 0.99], [0.49, 0.88, 0.99]],
      ][paletteIdx % 3];

      const pushTri = (p0, p1, p2, rgb, a) => {
        verts.push(p0[0], p0[1], rgb[0], rgb[1], rgb[2], a, p1[0], p1[1], rgb[0], rgb[1], rgb[2], a, p2[0], p2[1], rgb[0], rgb[1], rgb[2], a);
      };
      for (let k = 0; k < 4; k++) {
        const tPt = tips[k], mPrev = mids[(k + 3) % 4], mNext = mids[k], c1 = palettes[k];
        const c2 = [Math.min(1, c1[0] * 1.12 + 0.12), Math.min(1, c1[1] * 1.12 + 0.12), Math.min(1, c1[2] * 1.12 + 0.12)];
        pushTri(center, mPrev, tPt, c2, alpha * 0.95);
        pushTri(center, tPt, mNext, c1, alpha * 0.92);
      }
    }

    function renderWebGL(frame, dt) {
      ctx.gl.viewport(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.gl.clearColor(0, 0, 0, 0);
      ctx.gl.clearStencil(0);
      ctx.gl.clear(ctx.gl.COLOR_BUFFER_BIT | ctx.gl.STENCIL_BUFFER_BIT);
      ctx.gl.enable(ctx.gl.BLEND);
      ctx.gl.blendFunc(ctx.gl.ONE, ctx.gl.ONE_MINUS_SRC_ALPHA);
      ctx.gl.disable(ctx.gl.STENCIL_TEST);

      const cam = ctx.getCameraProjection();

      function setupTexPass() {
        ctx.gl.useProgram(ctx.texProg);
        ctx.gl.uniform4f(ctx.texLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
        ctx.gl.activeTexture(ctx.gl.TEXTURE0);
        ctx.gl.bindTexture(ctx.gl.TEXTURE_2D, ctx.atlasTex);
        ctx.gl.uniform1i(ctx.texLocs.uTex, 0);
        ctx.gl.uniform1f(ctx.texLocs.uClipMaxV, 2.0);
        if (ctx.texLocs.uClipMaxY) ctx.gl.uniform1f(ctx.texLocs.uClipMaxY, 9999.0);
        if (ctx.texLocs.uArmMask) ctx.gl.uniform4f(ctx.texLocs.uArmMask, 0, 0, 0, 0);
      }

      function drawLayer(name, opacity, clipMaxV = 2.0, clipMaxY = 9999.0, armMaskStrength = 0, armMaskIsLeft = 0, armMaskMode = 0) {
        if (opacity <= 0.005) return;
        const m = ctx.meshes[name];
        if (!m) return;
        ctx.gl.uniform1f(ctx.texLocs.uOp, opacity * frame.catAlpha);
        ctx.gl.uniform1f(ctx.texLocs.uClipMaxV, clipMaxV);
        if (ctx.texLocs.uClipMaxY) ctx.gl.uniform1f(ctx.texLocs.uClipMaxY, clipMaxY);
        if (ctx.texLocs.uArmMask) {
          ctx.gl.uniform4f(ctx.texLocs.uArmMask, armMaskStrength, armMaskIsLeft, armMaskMode, 0);
          if ((armMaskStrength > 0.001 || (armMaskMode > 1.5 && armMaskIsLeft > 0.001)) && ctx.texLocs.uOrig && ctx.texLocs.uUvRect) {
            const [ox, oy, ow, oh] = m.orig;
            const [ax, ay, aw, ah] = m.atlas;
            const [AW, AH] = ctx.atlasSize;
            ctx.gl.uniform4f(ctx.texLocs.uOrig, ox, oy, ow, oh);
            ctx.gl.uniform4f(ctx.texLocs.uUvRect, ax / Math.max(1, AW), ay / Math.max(1, AH), aw / Math.max(1, AW), ah / Math.max(1, AH));
          }
        }

        ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, m.glPosBuf);
        let posDirty = !m._lastPos || m._lastPos.length !== m.curPos.length;
        if (!posDirty) {
          for (let vi = 0; vi < m.curPos.length; vi++) {
            if (m._lastPos[vi] !== m.curPos[vi]) { posDirty = true; break; }
          }
        }
        if (posDirty) {
          if (!m._lastPos || m._lastPos.length !== m.curPos.length) m._lastPos = new Float32Array(m.curPos.length);
          m._lastPos.set(m.curPos);
          ctx.gl.bufferData(ctx.gl.ARRAY_BUFFER, m.curPos, ctx.gl.DYNAMIC_DRAW);
        }
        ctx.gl.enableVertexAttribArray(ctx.texLocs.aPos);
        ctx.gl.vertexAttribPointer(ctx.texLocs.aPos, 2, ctx.gl.FLOAT, false, 0, 0);

        ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, m.glUvBuf);
        ctx.gl.enableVertexAttribArray(ctx.texLocs.aUv);
        ctx.gl.vertexAttribPointer(ctx.texLocs.aUv, 2, ctx.gl.FLOAT, false, 0, 0);

        ctx.gl.bindBuffer(ctx.gl.ELEMENT_ARRAY_BUFFER, m.glIdxBuf);
        ctx.gl.drawElements(ctx.gl.TRIANGLES, m.indices.length, ctx.gl.UNSIGNED_SHORT, 0);
      }

      function drawStencilEye(side, refVal, openVal, eyeFadeAlpha) {
        if (eyeFadeAlpha <= 0.01) return;
        if (ctx.hasStencil && openVal > 0.02) {
          const verts = buildEyeStencilVerts(side, openVal, frame.squintMix, frame.warpHeadPoint);
          ctx.gl.enable(ctx.gl.STENCIL_TEST);
          ctx.gl.colorMask(false, false, false, false);
          ctx.gl.stencilMask(0xFF);
          ctx.gl.stencilFunc(ctx.gl.ALWAYS, refVal, 0xFF);
          ctx.gl.stencilOp(ctx.gl.KEEP, ctx.gl.KEEP, ctx.gl.REPLACE);

          ctx.gl.useProgram(ctx.maskProg);
          ctx.gl.uniform4f(ctx.maskLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.maskBuf);
          ctx.gl.bufferData(ctx.gl.ARRAY_BUFFER, verts, ctx.gl.DYNAMIC_DRAW);
          ctx.gl.enableVertexAttribArray(ctx.maskLocs.aPos);
          ctx.gl.vertexAttribPointer(ctx.maskLocs.aPos, 2, ctx.gl.FLOAT, false, 0, 0);
          ctx.gl.drawArrays(ctx.gl.TRIANGLE_FAN, 0, verts.length / 2);

          ctx.gl.colorMask(true, true, true, true);
          ctx.gl.stencilMask(0x00);
          ctx.gl.stencilFunc(ctx.gl.EQUAL, refVal, 0xFF);
          ctx.gl.stencilOp(ctx.gl.KEEP, ctx.gl.KEEP, ctx.gl.KEEP);

          setupTexPass();
          drawLayer(`sclera_${side}`, eyeFadeAlpha);
          drawLayer(`eye_iris_${side}`, eyeFadeAlpha);
          drawLayer(`eye_highlight_${side}`, eyeFadeAlpha);
          ctx.gl.disable(ctx.gl.STENCIL_TEST);
        } else if (openVal > 0.05) {
          setupTexPass();
          drawLayer(`sclera_${side}`, eyeFadeAlpha);
          drawLayer(`eye_iris_${side}`, eyeFadeAlpha);
          drawLayer(`eye_highlight_${side}`, eyeFadeAlpha);
        }
        setupTexPass();
        drawLayer(`eyelid_upper_${side}`, eyeFadeAlpha);
        drawLayer(`eyelid_lower_${side}`, eyeFadeAlpha);
      }

      function clipMaxVForCutY(layerName, cutY) {
        const m = ctx.meshes[layerName];
        const hy = frame.hipAnchorY ?? 745;
        const bs = Math.max(0.25, frame.bodyScale ?? 1);
        const preCutY = hy + (cutY - hy) / bs;
        if (!m || m.orig[1] + m.orig[3] <= preCutY) return 2.0;
        if (m.orig[1] >= preCutY) return -1.0;
        const frac = ctx.clamp((preCutY - m.orig[1]) / Math.max(1, m.orig[3]), 0, 1);
        return (m.atlas[1] + frac * m.atlas[3]) / Math.max(1, ctx.atlasSize[1]);
      }

      setupTexPass();
      if (frame.hasHybridV6) {
        const perchClipY = frame.compactPerch ? frame.deskCutY : 9999.0;
        const tailClipV = frame.compactPerch ? clipMaxVForCutY('tail', frame.deskCutY) : 2.0;
        const torsoClipV = frame.compactPerch ? clipMaxVForCutY('torso_body', frame.deskCutY) : 2.0;
        // Z-order: chair_back -> soft tail contact shadow -> tail -> hair_back -> torso_body -> head/ahoge -> deskTable -> keyboard/hands/arms
        if (!frame.hideDeskProps) drawLayer('chair_back', 1);
        if (!frame.hideDeskProps && ctx.meshes.tail && ctx.meshes.chair_back && ctx.fxProg && ctx.fxBuf) {
          const tm = ctx.meshes.tail;
          const scx = tm.orig[0] + tm.orig[2] * 0.36;
          const scy = tm.orig[1] + tm.orig[3] * 0.56;
          const srx = Math.max(24, tm.orig[2] * 0.36);
          const sry = Math.max(40, tm.orig[3] * 0.40);
          const segs = 16;
          const sv = [];
          const colR = 0.14, colG = 0.12, colB = 0.30, colA = 0.22 * frame.catAlpha;
          for (let i = 0; i < segs; i++) {
            const a0 = (i / segs) * Math.PI * 2;
            const a1 = ((i + 1) / segs) * Math.PI * 2;
            sv.push(
              scx, scy, colR, colG, colB, colA,
              scx + Math.cos(a0) * srx, scy + Math.sin(a0) * sry, colR, colG, colB, 0,
              scx + Math.cos(a1) * srx, scy + Math.sin(a1) * sry, colR, colG, colB, 0
            );
          }
          if (fxFloatBuf.length < sv.length) fxFloatBuf = new Float32Array(sv.length * 2);
          fxFloatBuf.set(sv, 0);
          ctx.gl.useProgram(ctx.fxProg);
          ctx.gl.uniform4f(ctx.fxLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.fxBuf);
          ctx.gl.bufferData(ctx.gl.ARRAY_BUFFER, fxFloatBuf.subarray(0, sv.length), ctx.gl.DYNAMIC_DRAW);
          ctx.gl.enableVertexAttribArray(ctx.fxLocs.aPos);
          ctx.gl.vertexAttribPointer(ctx.fxLocs.aPos, 2, ctx.gl.FLOAT, false, 24, 0);
          ctx.gl.enableVertexAttribArray(ctx.fxLocs.aCol);
          ctx.gl.vertexAttribPointer(ctx.fxLocs.aCol, 4, ctx.gl.FLOAT, false, 24, 8);
          ctx.gl.drawArrays(ctx.gl.TRIANGLES, 0, segs * 3);
          setupTexPass();
        }
        drawLayer('tail', 1, tailClipV, perchClipY);
        if (ctx.meshes.hair_back) drawLayer('hair_back', 1);
        if (frame.torsoAlpha > 0.01) drawLayer('torso_body', frame.torsoAlpha, torsoClipV, perchClipY, frame.torsoFadeL || 0, frame.torsoFadeR || 0, 2.0);
        drawLayer('ear_left', 1);
        drawLayer('ear_right', 1);
        drawLayer('head_base', 1);
        for (const [exprName, exprAlpha] of frame.activeExprs) {
          drawLayer(exprName, exprAlpha);
        }
        drawLayer('ahoge', 1);
        // Desk tabletop renders over chair base, tail root, and skirt hem for a natural flush edge (no floating clipped skirt cut above shifted keyboard)
        if (!frame.hideDeskProps && ctx.deskTableTex && ctx.deskPosBuf && ctx.deskUvBuf && ctx.deskIdxBuf) {
          ctx.gl.bindTexture(ctx.gl.TEXTURE_2D, ctx.deskTableTex);
          ctx.gl.uniform1f(ctx.texLocs.uOp, frame.catAlpha);
          ctx.gl.uniform1f(ctx.texLocs.uClipMaxV, 2.0);
          if (ctx.texLocs.uClipMaxY) ctx.gl.uniform1f(ctx.texLocs.uClipMaxY, 9999.0);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.deskPosBuf);
          ctx.gl.enableVertexAttribArray(ctx.texLocs.aPos);
          ctx.gl.vertexAttribPointer(ctx.texLocs.aPos, 2, ctx.gl.FLOAT, false, 0, 0);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.deskUvBuf);
          ctx.gl.enableVertexAttribArray(ctx.texLocs.aUv);
          ctx.gl.vertexAttribPointer(ctx.texLocs.aUv, 2, ctx.gl.FLOAT, false, 0, 0);
          ctx.gl.bindBuffer(ctx.gl.ELEMENT_ARRAY_BUFFER, ctx.deskIdxBuf);
          ctx.gl.drawElements(ctx.gl.TRIANGLES, 6, ctx.gl.UNSIGNED_SHORT, 0);
          ctx.gl.bindTexture(ctx.gl.TEXTURE_2D, ctx.atlasTex);
        }
        if (!frame.hideDeskProps) drawLayer('keyboard_fg', 1);
        if (!frame.hideDeskProps && ctx.rigState.kbOverlayImage && ctx.kbOverlayTex && ctx.kbOverlayPosBuf && ctx.deskUvBuf && ctx.deskIdxBuf) {
          ctx.gl.bindTexture(ctx.gl.TEXTURE_2D, ctx.kbOverlayTex);
          ctx.gl.uniform1f(ctx.texLocs.uOp, frame.catAlpha);
          ctx.gl.uniform1f(ctx.texLocs.uClipMaxV, 2.0);
          if (ctx.texLocs.uClipMaxY) ctx.gl.uniform1f(ctx.texLocs.uClipMaxY, 9999.0);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.kbOverlayPosBuf);
          ctx.gl.enableVertexAttribArray(ctx.texLocs.aPos);
          ctx.gl.vertexAttribPointer(ctx.texLocs.aPos, 2, ctx.gl.FLOAT, false, 0, 0);
          ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.deskUvBuf);
          ctx.gl.enableVertexAttribArray(ctx.texLocs.aUv);
          ctx.gl.vertexAttribPointer(ctx.texLocs.aUv, 2, ctx.gl.FLOAT, false, 0, 0);
          ctx.gl.bindBuffer(ctx.gl.ELEMENT_ARRAY_BUFFER, ctx.deskIdxBuf);
          ctx.gl.drawElements(ctx.gl.TRIANGLES, 6, ctx.gl.UNSIGNED_SHORT, 0);
          ctx.gl.bindTexture(ctx.gl.TEXTURE_2D, ctx.atlasTex);
        }
        if (ctx.meshes.idle_hand_L && frame.idleHandLAlpha > 0.01) {
          const idleLClipV = frame.compactPerch ? clipMaxVForCutY('idle_hand_L', frame.deskCutY) : 2.0;
          drawLayer('idle_hand_L', frame.idleHandLAlpha, idleLClipV, perchClipY, frame.idleCurlMaskL || 0, 1);
        }
        if (ctx.meshes.idle_hand_R && frame.idleHandRAlpha > 0.01) {
          const idleRClipV = frame.compactPerch ? clipMaxVForCutY('idle_hand_R', frame.deskCutY) : 2.0;
          drawLayer('idle_hand_R', frame.idleHandRAlpha, idleRClipV, perchClipY, frame.idleCurlMaskR || 0, 0);
        }
        for (const [poseName, poseAlpha, clipMaxV] of frame.activePoses) {
          const isTapPose = poseName === 'pose_left_tap' || poseName === 'pose_right_tap';
          drawLayer(poseName, poseAlpha, clipMaxV, perchClipY, isTapPose ? 1.0 : 0, 0, isTapPose ? 3.0 : 0);
        }
      } else {
        if (!frame.hideDeskProps) drawLayer('chair_back', 1);
        drawLayer('tail', 1);
        drawLayer('hair_back', 1);

        if (frame.has3Joint) {
          drawLayer('upper_arm_L', frame.leftAlpha * (1 - frame.leftReachMix));
          drawLayer('upper_arm_R', frame.rightAlpha * (1 - frame.rightReachMix));
        }
        drawLayer('torso_body', 1);
        drawLayer('ear_left', 1);
        drawLayer('ear_right', 1);
        drawLayer('head_base', 1);

        if (frame.hasV5Face) {
          drawLayer('blush', frame.blushMix);
          const eyeFade = ctx.clamp(1 - frame.happyMix, 0, 1);
          const symClosed = Math.max(frame.openL, frame.openR) < 0.28;
          const blinkOverlayA = symClosed ? ctx.clamp((0.28 - Math.max(frame.openL, frame.openR)) / 0.28, 0, 1) * eyeFade : 0;
          if (blinkOverlayA < 0.98) {
            drawStencilEye('L', 1, frame.openL, eyeFade * (1 - blinkOverlayA));
            drawStencilEye('R', 2, frame.openR, eyeFade * (1 - blinkOverlayA));
          }
          if (blinkOverlayA > 0.01 && ctx.meshes.eyes_blink) {
            drawLayer('eyes_blink', blinkOverlayA);
          }
          if (frame.happyMix > 0.01 && ctx.meshes.face_happy) {
            const fh = ctx.meshes.face_happy;
            const clipV = frame.isSpeaking
              ? (fh.atlas[1] + ((365 - fh.orig[1]) / fh.orig[3]) * fh.atlas[3]) / ctx.atlasSize[1]
              : 2.0;
            drawLayer('face_happy', frame.happyMix, clipV);
          }
          drawLayer('brow_L', 1);
          drawLayer('brow_R', 1);
          if (frame.isSpeaking || frame.happyMix < 0.55) {
            const mAlpha = frame.isSpeaking ? 1 : ctx.clamp(1 - frame.happyMix * 1.4, 0, 1);
            drawLayer(frame.activeViseme, mAlpha);
          }
          drawLayer('hair_bangs_front', 1);
        } else {
          drawLayer('eye_iris_L', 1);
          drawLayer('eye_iris_R', 1);
          drawLayer('eye_lids_mask', 1);
          if (frame.blinkMix > 0.01 && frame.happyMix < 0.98) {
            drawLayer('eyes_blink', frame.blinkMix * (1 - frame.happyMix));
          }
          if (frame.happyMix > 0.01) {
            drawLayer('face_happy', frame.happyMix);
          }
        }

        drawLayer('ahoge', 1);
        drawLayer('hair_lock_left', 1);
        drawLayer('hair_lock_right', 1);
        if (!frame.compactPerch) drawLayer('keyboard_fg', 1);

        if (frame.has3Joint) {
          drawLayer('forearm_L', frame.leftAlpha * (1 - frame.leftReachMix));
          if (!frame.useArticulatedHands) drawLayer('hand_L', frame.leftAlpha * (1 - frame.leftReachMix));
          drawLayer('forearm_R', frame.rightAlpha * (1 - frame.rightReachMix));
          if (!frame.useArticulatedHands) drawLayer('hand_R', frame.rightAlpha * (1 - frame.rightReachMix));
          if (!frame.useArticulatedHands && frame.leftReachMix > 0.01) {
            drawLayer(ctx.meshes.arm_left_reach ? 'arm_left_reach' : 'arm_left_idle', frame.leftReachMix * frame.leftAlpha);
          }
          if (!frame.useArticulatedHands && frame.rightReachMix > 0.01) {
            drawLayer(ctx.meshes.arm_right_reach ? 'arm_right_reach' : 'arm_right_idle', frame.rightReachMix * frame.rightAlpha);
          }
        } else {
          const lIdleA = (1 - frame.leftArmMix) * (1 - frame.leftReachMix) * frame.leftAlpha;
          const lTapA = frame.leftArmMix * (1 - frame.leftReachMix) * frame.leftAlpha;
          drawLayer('arm_left_idle', lIdleA + (ctx.meshes.arm_left_reach ? 0 : frame.leftReachMix * frame.leftAlpha));
          drawLayer('arm_left_tap', lTapA);
          if (ctx.meshes.arm_left_reach && frame.leftReachMix > 0.01) drawLayer('arm_left_reach', frame.leftReachMix * frame.leftAlpha);

          const rIdleA = (1 - frame.rightArmMix) * (1 - frame.rightReachMix) * frame.rightAlpha;
          const rTapA = frame.rightArmMix * (1 - frame.rightReachMix) * frame.rightAlpha;
          drawLayer('arm_right_idle', rIdleA + (ctx.meshes.arm_right_reach ? 0 : frame.rightReachMix * frame.rightAlpha));
          drawLayer('arm_right_tap', rTapA);
          if (ctx.meshes.arm_right_reach && frame.rightReachMix > 0.01) drawLayer('arm_right_reach', frame.rightReachMix * frame.rightAlpha);
        }
      }

      if (!frame.showOrbitStars && ctx.rigState.sparkles.length === 0 && !frame.headpatActive) return;

      const fxVerts = fxVertsScratch;
      fxVerts.length = 0;
      if (frame.showOrbitStars) {
        for (const s of ctx.sparkleAnchors.orbitStars || []) {
          const bob = frame.reduceMotion ? 0 : Math.sin(frame.t * s.speed + s.phase) * 7;
          const pulse = frame.reduceMotion ? 1 : 0.88 + 0.14 * Math.sin(frame.t * 2.4 + s.phase);
          pushStarTriangles(fxVerts, s.x, s.y + bob, s.r * pulse, 0.05 * Math.sin(frame.t + s.phase), s.pal, 0.9);
        }
      }

      if (frame.headpatActive && frame.showOrbitStars) {
        const hpCenter = ctx.sparkleAnchors.head || [512, 118];
        for (const [hx, hy, hr, hph, hpal] of [
          [hpCenter[0] - 92, hpCenter[1] - 26, 15, 0.4, 2],
          [hpCenter[0] + 6, hpCenter[1] - 58, 19, 1.8, 1],
          [hpCenter[0] + 96, hpCenter[1] - 24, 14, 3.1, 2],
        ]) {
          const floatY = frame.reduceMotion ? 0 : Math.sin(frame.t * 4.2 + hph) * 7;
          const swayX = frame.reduceMotion ? 0 : Math.cos(frame.t * 3.1 + hph) * 5;
          const sc = frame.reduceMotion ? 1 : 0.92 + 0.15 * Math.sin(frame.t * 5.0 + hph);
          pushStarTriangles(fxVerts, hx + swayX, hy + floatY, hr * sc, 0.18 * Math.sin(frame.t * 2.5 + hph), hpal, 0.95);
        }
      }

      for (let i = ctx.rigState.sparkles.length - 1; i >= 0; i--) {
        const sp = ctx.rigState.sparkles[i];
        sp.age += dt;
        if (sp.age >= sp.dur) {
          ctx.rigState.sparkles.splice(i, 1);
          continue;
        }
        const p = sp.age / sp.dur;
        pushStarTriangles(fxVerts, sp.x + sp.vx * sp.age, sp.y + sp.vy * sp.age, sp.size * (1 - p * 0.35), sp.rot + p * 0.6, sp.palette, 1 - p * p);
      }

      if (fxVerts.length > 0) {
        if (fxFloatBuf.length < fxVerts.length) {
          let nextCap = fxFloatBuf.length || 1024;
          while (nextCap < fxVerts.length) nextCap *= 2;
          fxFloatBuf = new Float32Array(nextCap);
        }
        fxFloatBuf.set(fxVerts, 0);
        const fxView = fxFloatBuf.subarray(0, fxVerts.length);
        ctx.gl.useProgram(ctx.fxProg);
        ctx.gl.uniform4f(ctx.fxLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
        ctx.gl.bindBuffer(ctx.gl.ARRAY_BUFFER, ctx.fxBuf);
        ctx.gl.bufferData(ctx.gl.ARRAY_BUFFER, fxView, ctx.gl.DYNAMIC_DRAW);
        ctx.gl.enableVertexAttribArray(ctx.fxLocs.aPos);
        ctx.gl.vertexAttribPointer(ctx.fxLocs.aPos, 2, ctx.gl.FLOAT, false, 24, 0);
        ctx.gl.enableVertexAttribArray(ctx.fxLocs.aCol);
        ctx.gl.vertexAttribPointer(ctx.fxLocs.aCol, 4, ctx.gl.FLOAT, false, 24, 8);
        ctx.gl.drawArrays(ctx.gl.TRIANGLES, 0, fxVerts.length / 6);
      }
    }

    function drawStar2D(ctx, cx, cy, r, rot, palIdx, alpha) {
      const fills = ['#7dd3fc', '#f472b6', '#fde68a'];
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(cx, cy);
      ctx.rotate(rot);
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.quadraticCurveTo(r * 0.18, -r * 0.18, r * 0.92, 0);
      ctx.quadraticCurveTo(r * 0.18, r * 0.18, 0, r);
      ctx.quadraticCurveTo(-r * 0.18, r * 0.18, -r * 0.92, 0);
      ctx.quadraticCurveTo(-r * 0.18, -r * 0.18, 0, -r);
      ctx.closePath();
      ctx.fillStyle = fills[palIdx % fills.length];
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    function renderCanvas2D(frame, dt) {
      const targetCanvas = ctx.activeCanvas2d || ctx.canvas;
      if (!ctx.ctx2d || !ctx.rigState.atlasImage || !targetCanvas) return;
      if ((targetCanvas.width || 0) <= 0 || (targetCanvas.height || 0) <= 0) return;
      const cam = ctx.getCameraProjection();
      if (!cam || !Number.isFinite(cam.zoomX) || !Number.isFinite(cam.zoomY) || Math.abs(cam.zoomX) < 1e-6 || Math.abs(cam.zoomY) < 1e-6) return;
      ctx.ctx2d.save();
      ctx.ctx2d.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      ctx.ctx2d.translate(targetCanvas.width * 0.5, targetCanvas.height * 0.5);
      ctx.ctx2d.scale(targetCanvas.width * cam.zoomX * 0.5, targetCanvas.height * cam.zoomY * 0.5);
      ctx.ctx2d.translate(-cam.cx, -cam.cy);
      ctx.ctx2d.imageSmoothingEnabled = true;
      ctx.ctx2d.imageSmoothingQuality = 'high';

      function drawLayer2D(name, opacity, clipBox) {
        if (opacity <= 0.005) return;
        const m = ctx.meshes[name];
        if (!m) return;
        const [ax, ay, aw, ah] = m.atlas;
        const [ox, oy, ow, oh] = m.orig;
        // Derive affine translation & rotation cleanly from deformed mesh corners
        const topLeftIdx = 0;
        const topRightIdx = m.cols;
        const botLeftIdx = m.rows * (m.cols + 1);
        const cx0 = m.basePos[topLeftIdx * 2], cy0 = m.basePos[topLeftIdx * 2 + 1];
        const cx1 = m.curPos[topLeftIdx * 2], cy1 = m.curPos[topLeftIdx * 2 + 1];
        const rx = m.curPos[topRightIdx * 2] - cx1, ry = m.curPos[topRightIdx * 2 + 1] - cy1;
        const bx = m.curPos[botLeftIdx * 2] - cx1, by = m.curPos[botLeftIdx * 2 + 1] - cy1;
        const scX = Math.hypot(rx, ry) / Math.max(1, ow);
        const scY = Math.hypot(bx, by) / Math.max(1, oh);
        const ang = Math.atan2(ry, rx);

        ctx.ctx2d.save();
        ctx.ctx2d.globalAlpha *= ctx.clamp(opacity * frame.catAlpha, 0, 1);
        if (clipBox) {
          ctx.ctx2d.beginPath();
          ctx.ctx2d.rect(clipBox[0], clipBox[1], clipBox[2], clipBox[3]);
          ctx.ctx2d.clip();
        }
        ctx.ctx2d.translate(cx1, cy1);
        ctx.ctx2d.rotate(ang);
        ctx.ctx2d.scale(scX, scY);
        ctx.ctx2d.drawImage(ctx.rigState.atlasImage, ax, ay, aw, ah, ox - cx0, oy - cy0, ow, oh);
        ctx.ctx2d.restore();
      }

      function drawV6Sleeve2D(sideKey, opacity, clipBox) {
        if (opacity <= 0.005) return;
        const name = `idle_hand_${sideKey}`;
        const m = ctx.meshes[name];
        const jInfo = ctx.rigState.lastV6SleeveJoints && ctx.rigState.lastV6SleeveJoints[sideKey];
        if (!m || !jInfo) {
          drawLayer2D(name, opacity, clipBox);
          return;
        }
        const [ax, ay, aw, ah] = m.atlas;
        const [ox, oy, ow, oh] = m.orig;
        const bx = ctx.rigState.lastBodyXform || { bodyScale: 1, hipAnchor: [500, 685], entX: 0, entY: 0, entTiltRad: 0, squashX: 1, squashY: 1, squashAnchorY: 724 };
        const { sh0, el0, shNow, elNow, wrWithTap, l1, l1_rest, l2_rest, baseAng1, baseAng2, ang1, bisecAng } = jInfo;

        ctx.ctx2d.save();
        ctx.ctx2d.globalAlpha *= ctx.clamp(opacity * frame.catAlpha, 0, 1);
        if (clipBox) {
          ctx.ctx2d.beginPath();
          ctx.ctx2d.rect(clipBox[0], clipBox[1], clipBox[2], clipBox[3]);
          ctx.ctx2d.clip();
        }
        if (Math.abs(bx.squashX - 1) > 1e-4 || Math.abs(bx.squashY - 1) > 1e-4) {
          ctx.ctx2d.translate(bx.hipAnchor[0], bx.squashAnchorY);
          ctx.ctx2d.scale(bx.squashX, bx.squashY);
          ctx.ctx2d.translate(-bx.hipAnchor[0], -bx.squashAnchorY);
        }
        ctx.ctx2d.translate(bx.entX, bx.entY);
        if (Math.abs(bx.entTiltRad) > 1e-4) {
          ctx.ctx2d.translate(bx.hipAnchor[0], bx.hipAnchor[1]);
          ctx.ctx2d.rotate(bx.entTiltRad);
          ctx.ctx2d.translate(-bx.hipAnchor[0], -bx.hipAnchor[1]);
        }
        if (Math.abs(bx.bodyScale - 1) > 1e-3) {
          ctx.ctx2d.translate(bx.hipAnchor[0], bx.hipAnchor[1]);
          ctx.ctx2d.scale(bx.bodyScale, bx.bodyScale);
          ctx.ctx2d.translate(-bx.hipAnchor[0], -bx.hipAnchor[1]);
        }

        // Upper arm sleeve piece (s <= 1.5 along elbow bisector)
        ctx.ctx2d.save();
        ctx.ctx2d.translate(shNow[0], shNow[1]);
        ctx.ctx2d.rotate(ang1);
        ctx.ctx2d.scale(l1 / Math.max(1, l1_rest), 1);
        ctx.ctx2d.rotate(-baseAng1);
        ctx.ctx2d.translate(-sh0[0], -sh0[1]);
        ctx.ctx2d.translate(el0[0], el0[1]);
        ctx.ctx2d.rotate(bisecAng);
        ctx.ctx2d.beginPath();
        ctx.ctx2d.rect(-2000, -2000, 2001.5, 4000);
        ctx.ctx2d.clip();
        ctx.ctx2d.rotate(-bisecAng);
        ctx.ctx2d.translate(-el0[0], -el0[1]);
        ctx.ctx2d.drawImage(ctx.rigState.atlasImage, ax, ay, aw, ah, ox, oy, ow, oh);
        ctx.ctx2d.restore();

        // Forearm sleeve piece (s >= -1.5 along elbow bisector)
        const faDx = wrWithTap[0] - elNow[0];
        const faDy = wrWithTap[1] - elNow[1];
        const faLen = Math.max(1, Math.hypot(faDx, faDy));
        const ang2Tap = Math.atan2(faDy, faDx);
        ctx.ctx2d.save();
        ctx.ctx2d.translate(elNow[0], elNow[1]);
        ctx.ctx2d.rotate(ang2Tap);
        ctx.ctx2d.scale(faLen / Math.max(1, l2_rest), 1);
        ctx.ctx2d.rotate(-baseAng2);
        ctx.ctx2d.translate(-el0[0], -el0[1]);
        ctx.ctx2d.translate(el0[0], el0[1]);
        ctx.ctx2d.rotate(bisecAng);
        ctx.ctx2d.beginPath();
        ctx.ctx2d.rect(-1.5, -2000, 4000, 4000);
        ctx.ctx2d.clip();
        ctx.ctx2d.rotate(-bisecAng);
        ctx.ctx2d.translate(-el0[0], -el0[1]);
        ctx.ctx2d.drawImage(ctx.rigState.atlasImage, ax, ay, aw, ah, ox, oy, ow, oh);
        ctx.ctx2d.restore();

        ctx.ctx2d.restore();
      }

      if (frame.hasHybridV6) {
        const perchClipBox = frame.compactPerch ? [0, 0, ctx.BASE_W, frame.deskCutY] : null;
        // Z-order: chair_back -> soft tail contact shadow -> tail -> hair_back -> torso_body -> head/ahoge -> deskTable -> keyboard/hands/arms
        if (!frame.hideDeskProps) drawLayer2D('chair_back', 1);
        if (!frame.hideDeskProps && ctx.meshes.tail && ctx.meshes.chair_back) {
          const tm = ctx.meshes.tail;
          const scx = tm.orig[0] + tm.orig[2] * 0.36;
          const scy = tm.orig[1] + tm.orig[3] * 0.56;
          const srx = Math.max(24, tm.orig[2] * 0.36);
          const sry = Math.max(40, tm.orig[3] * 0.40);
          ctx.ctx2d.save();
          ctx.ctx2d.translate(scx, scy);
          ctx.ctx2d.scale(1, sry / srx);
          const sg = ctx.ctx2d.createRadialGradient(0, 0, 0, 0, 0, srx);
          sg.addColorStop(0, `rgba(36, 30, 76, ${(0.22 * frame.catAlpha).toFixed(3)})`);
          sg.addColorStop(1, 'rgba(36, 30, 76, 0)');
          ctx.ctx2d.fillStyle = sg;
          ctx.ctx2d.beginPath();
          ctx.ctx2d.arc(0, 0, srx, 0, Math.PI * 2);
          ctx.ctx2d.fill();
          ctx.ctx2d.restore();
        }
        drawLayer2D('tail', 1, perchClipBox);
        if (ctx.meshes.hair_back) drawLayer2D('hair_back', 1);
        if (frame.torsoAlpha > 0.01) drawLayer2D('torso_body', frame.torsoAlpha, perchClipBox);
        drawLayer2D('ear_left', 1);
        drawLayer2D('ear_right', 1);
        drawLayer2D('head_base', 1);
        for (const [exprName, exprAlpha] of frame.activeExprs) {
          drawLayer2D(exprName, exprAlpha);
        }
        drawLayer2D('ahoge', 1);
        if (!frame.hideDeskProps && ctx.rigState.deskTableImage) {
          ctx.ctx2d.save();
          ctx.ctx2d.globalAlpha *= ctx.clamp(frame.catAlpha, 0, 1);
          ctx.ctx2d.drawImage(ctx.rigState.deskTableImage, 42, 718, 940, 255);
          ctx.ctx2d.restore();
        }
        if (!frame.hideDeskProps) drawLayer2D('keyboard_fg', 1);
        if (!frame.hideDeskProps && ctx.rigState.kbOverlayImage && ctx.rigState.kbOverlayRect) {
          const [kx0, ky0, kx1, ky1] = ctx.rigState.kbOverlayRect;
          ctx.ctx2d.save();
          ctx.ctx2d.globalAlpha *= ctx.clamp(frame.catAlpha, 0, 1);
          ctx.ctx2d.drawImage(ctx.rigState.kbOverlayImage, kx0, ky0, kx1 - kx0, ky1 - ky0);
          ctx.ctx2d.restore();
        }
        if (ctx.meshes.idle_hand_L && frame.idleHandLAlpha > 0.01) {
          drawV6Sleeve2D('L', frame.idleHandLAlpha, perchClipBox || ((frame.idleCurlMaskL || 0) > 0.01 ? [0, 0, ctx.BASE_W, 546] : null));
        }
        if (ctx.meshes.idle_hand_R && frame.idleHandRAlpha > 0.01) {
          drawV6Sleeve2D('R', frame.idleHandRAlpha, perchClipBox || ((frame.idleCurlMaskR || 0) > 0.01 ? [0, 0, ctx.BASE_W, 546] : null));
        }
        for (const [poseName, poseAlpha, _clipMaxV, clipBox] of frame.activePoses) {
          drawLayer2D(poseName, poseAlpha, clipBox);
        }
      } else {
        if (!frame.hideDeskProps) drawLayer2D('chair_back', 1);
        drawLayer2D('tail', 1);
        drawLayer2D('hair_back', 1);
        if (frame.has3Joint) {
          drawLayer2D('upper_arm_L', frame.leftAlpha * (1 - frame.leftReachMix));
          drawLayer2D('upper_arm_R', frame.rightAlpha * (1 - frame.rightReachMix));
        }
        drawLayer2D('torso_body', 1);
        drawLayer2D('ear_left', 1);
        drawLayer2D('ear_right', 1);
        drawLayer2D('head_base', 1);

        if (frame.hasV5Face) {
          drawLayer2D('blush', frame.blushMix);
          const eyeFade = ctx.clamp(1 - frame.happyMix, 0, 1);
          for (const [side, openVal] of [['L', frame.openL], ['R', frame.openR]]) {
            if (eyeFade <= 0.01) continue;
            if (openVal > 0.03) {
              const ap = ctx.eyeAperture[side];
              const closeVal = ctx.clamp(1 - ctx.clamp(openVal, 0, 1), 0, 1);
              const openScale = Math.max(0.02, 1.0 - Math.pow(closeVal, 0.85) * 0.98) * (1.0 - (frame.squintMix || 0) * 0.28);
              const [wcx, wcy] = frame.warpHeadPoint(ap.cx, ap.cy + closeVal * 3.5, 0.26);
              ctx.ctx2d.save();
              ctx.ctx2d.beginPath();
              ctx.ctx2d.ellipse(wcx, wcy, ap.rx * 1.04, Math.max(0.5, ap.ry * 1.03 * openScale), 0, 0, Math.PI * 2);
              ctx.ctx2d.clip();
              drawLayer2D(`sclera_${side}`, eyeFade);
              drawLayer2D(`eye_iris_${side}`, eyeFade);
              drawLayer2D(`eye_highlight_${side}`, eyeFade);
              ctx.ctx2d.restore();
            }
            drawLayer2D(`eyelid_upper_${side}`, eyeFade);
            drawLayer2D(`eyelid_lower_${side}`, eyeFade);
          }
          if (frame.happyMix > 0.01 && ctx.meshes.face_happy) {
            drawLayer2D('face_happy', frame.happyMix, frame.isSpeaking ? [380, 270, 260, 96] : null);
          }
          drawLayer2D('brow_L', 1);
          drawLayer2D('brow_R', 1);
          if (frame.isSpeaking || frame.happyMix < 0.55) {
            drawLayer2D(frame.activeViseme, frame.isSpeaking ? 1 : ctx.clamp(1 - frame.happyMix * 1.4, 0, 1));
          }
          drawLayer2D('hair_bangs_front', 1);
        } else {
          drawLayer2D('eye_iris_L', 1);
          drawLayer2D('eye_iris_R', 1);
          drawLayer2D('eye_lids_mask', 1);
          if (frame.blinkMix > 0.01 && frame.happyMix < 0.98) drawLayer2D('eyes_blink', frame.blinkMix * (1 - frame.happyMix));
          if (frame.happyMix > 0.01) drawLayer2D('face_happy', frame.happyMix);
        }

        drawLayer2D('ahoge', 1);
        drawLayer2D('hair_lock_left', 1);
        drawLayer2D('hair_lock_right', 1);
        if (!frame.compactPerch) drawLayer2D('keyboard_fg', 1);

        if (frame.has3Joint) {
          drawLayer2D('forearm_L', frame.leftAlpha * (1 - frame.leftReachMix));
          if (!frame.useArticulatedHands) drawLayer2D('hand_L', frame.leftAlpha * (1 - frame.leftReachMix));
          drawLayer2D('forearm_R', frame.rightAlpha * (1 - frame.rightReachMix));
          if (!frame.useArticulatedHands) drawLayer2D('hand_R', frame.rightAlpha * (1 - frame.rightReachMix));
          if (!frame.useArticulatedHands && frame.leftReachMix > 0.01) drawLayer2D(ctx.meshes.arm_left_reach ? 'arm_left_reach' : 'arm_left_idle', frame.leftReachMix * frame.leftAlpha);
          if (!frame.useArticulatedHands && frame.rightReachMix > 0.01) drawLayer2D(ctx.meshes.arm_right_reach ? 'arm_right_reach' : 'arm_right_idle', frame.rightReachMix * frame.rightAlpha);
        } else {
          drawLayer2D('arm_left_idle', (1 - frame.leftArmMix) * (1 - frame.leftReachMix) * frame.leftAlpha + (ctx.meshes.arm_left_reach ? 0 : frame.leftReachMix * frame.leftAlpha));
          drawLayer2D('arm_left_tap', frame.leftArmMix * (1 - frame.leftReachMix) * frame.leftAlpha);
          if (ctx.meshes.arm_left_reach && frame.leftReachMix > 0.01) drawLayer2D('arm_left_reach', frame.leftReachMix * frame.leftAlpha);
          drawLayer2D('arm_right_idle', (1 - frame.rightArmMix) * (1 - frame.rightReachMix) * frame.rightAlpha + (ctx.meshes.arm_right_reach ? 0 : frame.rightReachMix * frame.rightAlpha));
          drawLayer2D('arm_right_tap', frame.rightArmMix * (1 - frame.rightReachMix) * frame.rightAlpha);
          if (ctx.meshes.arm_right_reach && frame.rightReachMix > 0.01) drawLayer2D('arm_right_reach', frame.rightReachMix * frame.rightAlpha);
        }
      }

      if (frame.showOrbitStars) {
        for (const s of ctx.sparkleAnchors.orbitStars || []) {
          const bob = frame.reduceMotion ? 0 : Math.sin(frame.t * s.speed + s.phase) * 7;
          drawStar2D(ctx.ctx2d, s.x, s.y + bob, s.r, 0.05 * Math.sin(frame.t + s.phase), s.pal, 0.9);
        }
      }
      if (frame.headpatActive && frame.showOrbitStars) {
        const hpCenter = ctx.sparkleAnchors.head || [512, 118];
        for (const [x, y, r, ph, pal] of [
          [hpCenter[0] - 92, hpCenter[1] - 26, 15, 0.4, 2],
          [hpCenter[0] + 6, hpCenter[1] - 58, 19, 1.8, 1],
          [hpCenter[0] + 96, hpCenter[1] - 24, 14, 3.1, 2],
        ]) {
          const fy = frame.reduceMotion ? 0 : Math.sin(frame.t * 4.2 + ph) * 7;
          const fx = frame.reduceMotion ? 0 : Math.cos(frame.t * 3.1 + ph) * 5;
          drawStar2D(ctx.ctx2d, x + fx, y + fy, r, 0.16 * Math.sin(frame.t * 2.5 + ph), pal, 0.95);
        }
      }
      for (let i = ctx.rigState.sparkles.length - 1; i >= 0; i--) {
        const sp = ctx.rigState.sparkles[i];
        sp.age += dt;
        if (sp.age >= sp.dur) {
          ctx.rigState.sparkles.splice(i, 1);
          continue;
        }
        const p = sp.age / sp.dur;
        drawStar2D(ctx.ctx2d, sp.x + sp.vx * sp.age, sp.y + sp.vy * sp.age, sp.size * (1 - p * 0.3), sp.rot + p * 0.6, sp.palette, 1 - p * p);
      }
      ctx.ctx2d.restore();
    }
    return { renderCanvas2D, renderWebGL };
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
