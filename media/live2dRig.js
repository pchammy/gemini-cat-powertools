(function (global) {
  'use strict';

  /**
   * Gemini Cat v2 Live2D-style WebGL2/WebGL1 ArtMesh + Cubism-Param Engine
   * Zero-dependency, CSP-safe for VS Code Webview, Sidecar, and Antigravity Page Overlay.
   * Supports v5 precision layers (hardware stencil eye clipping, 5-viseme mouth,
   * 3-joint FK/IK arms, 5-node spline tail, 2.5D Z-depth head deformation)
   * with automatic v4 legacy fallback (starry-academy) and Canvas 2D fallback.
   */

  const { TEX_VERT_SRC, TEX_FRAG_SRC, MASK_VERT_SRC, MASK_FRAG_SRC, FX_VERT_SRC, FX_FRAG_SRC, MESH_RES, DEFAULT_LAYER_DEPTHS, MOUTH_VISEMES, EXPR_LAYERS, POSE_LAYERS, isHybridV6Manifest, clamp, lerp, smoothStep, stepSpring, compileShader, createProgram, buildLayerMesh, solveTwoBoneIK, buildPolylineMetrics, projectPointOntoSpine, normalizeTailChain, mapParamsToCubism } = (globalThis.__GeminiCatRigCore || {});

  function createLive2DRig(canvas, options) {
    const opts = options || {};
    let manifest = opts.manifest;
    const atlasUrl = opts.atlasUrl;
    if (!canvas || !manifest) {
      if (opts.onError) opts.onError(new Error('Missing rig configuration'));
      return null;
    }

    let BASE_W = 1024;
    let BASE_H = 1024;
    let atlasSize = [2048, 1776];
    let pivots = {};
    let irisTravel = { maxX: 3.8, maxY: 2.4 };
    let cameras = {};
    let eyeAperture = {};
    let armKinematics = {};
    let tailSpine = [];
    let tailMetrics = null;
    let layerDepths = {};
    let eyeL = [453.5, 328.2];
    let lastAtlasImg = null;
    let eyeR = [568.5, 328.2];
    let faceCenter = [511, 328.2];
    let sparkleAnchors = {};
    let meshes = {};

    function applyManifest(nextManifest) {
      manifest = nextManifest || manifest;
      [BASE_W, BASE_H] = manifest.baseSize || [1024, 1024];
      atlasSize = manifest.atlasSize || [2048, 1776];
      pivots = manifest.pivots || {};
      irisTravel = manifest.irisTravel || { maxX: 3.8, maxY: 2.4 };
      cameras = manifest.cameras || {
        full: { scale: 1.0, centerX: BASE_W * 0.5, centerY: BASE_H * 0.5 },
        half: { scale: 1.04, centerX: BASE_W * 0.5, centerY: BASE_H * 0.5 },
        micro: { scale: 1.98, centerX: BASE_W * 0.5, centerY: BASE_H * 0.27 },
        compact_perch: { scale: 1.38, centerX: BASE_W * 0.5, centerY: 372 },
      };
      eyeAperture = manifest.eyeAperture || {
        L: { cx: (pivots.eye_iris_L && pivots.eye_iris_L[0]) || 453.5, cy: (pivots.eye_iris_L && pivots.eye_iris_L[1]) || 328.2, rx: 24.5, ry: 21.5 },
        R: { cx: (pivots.eye_iris_R && pivots.eye_iris_R[0]) || 568.5, cy: (pivots.eye_iris_R && pivots.eye_iris_R[1]) || 328.2, rx: 24.5, ry: 21.5 },
      };
      armKinematics = manifest.armKinematics || {
        L: { shoulder: [398, 530], elbow: [328, 646], wrist: [356, 764], upperArmLength: 135.5, forearmLength: 121.3, handLength: 62.8, idleTarget: [298, 796], keyboardHome: [380, 818] },
        R: { shoulder: [626, 530], elbow: [696, 646], wrist: [668, 764], upperArmLength: 135.5, forearmLength: 121.3, handLength: 62.8, idleTarget: [726, 796], keyboardHome: [644, 818] },
      };
      tailSpine = manifest.tailSpine || [[798, 695], [890, 710], [940, 620], [924, 535], [854, 492]];
      tailMetrics = buildPolylineMetrics(tailSpine);
      layerDepths = { ...DEFAULT_LAYER_DEPTHS, ...(manifest.layerDepths || {}) };
      eyeL = pivots.eye_iris_L || (eyeAperture.L ? [eyeAperture.L.cx, eyeAperture.L.cy] : [453.5, 328.2]);
      eyeR = pivots.eye_iris_R || (eyeAperture.R ? [eyeAperture.R.cx, eyeAperture.R.cy] : [568.5, 328.2]);
      faceCenter = [(eyeL[0] + eyeR[0]) * 0.5, (eyeL[1] + eyeR[1]) * 0.5];
      sparkleAnchors = manifest.sparkleAnchors || {
        head: [512, 118],
        leftHand: [365, 815],
        rightHand: [660, 815],
        orbitStars: [
          { x: 165, y: 210, r: 25, speed: 1.4, phase: 0.3, pal: 0 },
          { x: 860, y: 195, r: 22, speed: 1.7, phase: 2.0, pal: 1 },
          { x: 145, y: 440, r: 16, speed: 2.1, phase: 3.5, pal: 2 },
        ],
      };
    }

    function rebuildMeshes() {
      if (gl) {
        for (const m of Object.values(meshes)) {
          if (m.glPosBuf) gl.deleteBuffer(m.glPosBuf);
          if (m.glUvBuf) gl.deleteBuffer(m.glUvBuf);
          if (m.glIdxBuf) gl.deleteBuffer(m.glIdxBuf);
        }
      }
      meshes = {};
      for (const [name, meta] of Object.entries(manifest.layers || {})) {
        const m = buildLayerMesh(name, meta, atlasSize);
        if (gl) {
          m.glPosBuf = gl.createBuffer();
          m.glUvBuf = gl.createBuffer();
          m.glIdxBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, m.glUvBuf);
          gl.bufferData(gl.ARRAY_BUFFER, m.uvs, gl.STATIC_DRAW);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.glIdxBuf);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
        }
        meshes[name] = m;
      }
      // Pre-compute tail spine projection weights for fast per-frame spline bend
      if (meshes.tail && tailMetrics) {
        const tm = meshes.tail;
        const proj = new Array(tm.vxCount);
        for (let i = 0; i < tm.vxCount; i++) {
          proj[i] = projectPointOntoSpine(tm.basePos[i * 2], tm.basePos[i * 2 + 1], tailMetrics);
        }
        tm.spineProj = proj;
      }
      if (lastAtlasImg) {
        computeHairWeightsForMeshes(lastAtlasImg);
      }
    }

    const HAIR_WEIGHT_LAYERS = ['head_base', 'torso_body', 'idle_hand_L', 'idle_hand_R', 'pose_left_tap', 'pose_right_tap', 'pose_both_tap', 'pose_knead_kb', 'pose_cute_fists'];
    const hairWeightImgCache = new WeakMap();
    const hairWeightSrcCache = new Map();

    function getHairWeightCacheKey(w, h) {
      const mKey = String(manifest?.rigRevision || manifest?.outfit || manifest?.style || 'default');
      return `${mKey}|${atlasSize[0]}x${atlasSize[1]}|${w}x${h}`;
    }

    function getHairWeightSrcSig(img, cacheKey) {
      const src = typeof img?.src === 'string' ? img.src : '';
      if (!src) return '';
      const tail = src.length > 64 ? src.slice(-64) : '';
      return `${cacheKey}|${src.length}|${src.slice(0, 64)}|${tail}`;
    }

    function applyCachedHairWeights(cached) {
      if (!cached) return false;
      for (const name of HAIR_WEIGHT_LAYERS) {
        if (meshes[name]) meshes[name].hairWeight = cached[name] || null;
      }
      return true;
    }

    function computeHairWeightsForMeshes(img) {
      if (!img || typeof document === 'undefined') return;
      const w = Number(img.naturalWidth || img.width) || 0;
      const h = Number(img.naturalHeight || img.height) || 0;
      if (w <= 0 || h <= 0) return;
      const cacheKey = getHairWeightCacheKey(w, h);
      const imgMap = hairWeightImgCache.get(img);
      if (imgMap && imgMap.has(cacheKey)) {
        applyCachedHairWeights(imgMap.get(cacheKey));
        return;
      }
      const srcSig = getHairWeightSrcSig(img, cacheKey);
      if (srcSig && hairWeightSrcCache.has(srcSig)) {
        applyCachedHairWeights(hairWeightSrcCache.get(srcSig));
        return;
      }
      let off = null;
      let pixels = null;
      try {
        off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        if (!octx) return;
        octx.drawImage(img, 0, 0, w, h);
        pixels = octx.getImageData(0, 0, w, h).data;
      } catch (err) {
        warnRig('hairWeightReadback', err);
        if (off) { off.width = 0; off.height = 0; }
        return;
      }
      const computedMap = {};
      try {
      const geom = manifest.geometry || {};
      const eyeL0 = eyeAperture.L || { cx: eyeL[0], cy: eyeL[1], rx: 16.5, ry: 13.5 };
      const eyeR0 = eyeAperture.R || { cx: eyeR[0], cy: eyeR[1], rx: 16.5, ry: 13.5 };
      const fCx = (eyeL0.cx + eyeR0.cx) * 0.5;
      const fCy = (eyeL0.cy + eyeR0.cy) * 0.5;
      const eyeSpan = Math.max(40, Math.abs(eyeR0.cx - eyeL0.cx));
      const neckY = Number((geom.neckAnchor || [fCx, 391])[1]) || 391;
      const chestCx = Number((geom.torsoChestCenter || [500, 489])[0]) || 500;
      const chestCy = Number((geom.torsoChestCenter || [500, 489])[1]) || 489;
      const shLY = Number(armKinematics.L?.shoulder?.[1] ?? 468);
      const shRY = Number(armKinematics.R?.shoulder?.[1] ?? 468);
      const shLX = Number(armKinematics.L?.shoulder?.[0] ?? 396);
      const shRX = Number(armKinematics.R?.shoulder?.[0] ?? 604);
      const shAvgY = (shLY + shRY) * 0.5;
      const sxAtlas = w / Math.max(1, atlasSize[0]);
      const syAtlas = h / Math.max(1, atlasSize[1]);
      const deskCut = Number(geom.deskCutY ?? 724);

      for (const name of HAIR_WEIGHT_LAYERS) {
        const m = meshes[name];
        if (!m) continue;
        const [ax, ay, aw, ah] = m.atlas;
        const cols = m.cols;
        const rows = m.rows;
        const raw = new Float32Array(m.vxCount);
        const isHead = name === 'head_base';
        const isTorso = name === 'torso_body';
        const isArm = !isHead && !isTorso;
        const rad = isHead ? 3 : 4;

        for (let r = 0; r <= rows; r++) {
          const ty = r / rows;
          for (let c = 0; c <= cols; c++) {
            const tx = c / cols;
            const i = r * (cols + 1) + c;
            const bx = m.basePos[i * 2];
            const by = m.basePos[i * 2 + 1];

            let guard = 1.0;
            if (isHead) {
              const fnx = (bx - fCx) / Math.max(16, eyeSpan * 0.60);
              const fny = (by - (fCy + eyeSpan * 0.18)) / Math.max(16, eyeSpan * 0.64);
              const fd = fnx * fnx + fny * fny;
              if (by > fCy - eyeSpan * 0.24 && fd < 1.15) {
                guard = Math.min(guard, smoothStep(clamp((fd - 0.65) / 0.55, 0, 1)));
              }
              if (Math.abs(bx - fCx) < eyeSpan * 0.34 && by > neckY - 22 && by < neckY + 34) {
                guard = 0;
              }
            } else if (isTorso) {
              if (by > neckY + 34 && Math.abs(bx - chestCx) < eyeSpan * 1.12) guard = 0;
              if (by > chestCy + 78) guard = 0;
              else if (by > chestCy + 42) guard = Math.min(guard, clamp((chestCy + 78 - by) / 36, 0, 1));
            } else {
              // Exclude lower sleeves, cuffs, hands, gold trims, white ruffles, and mouse
              const yMaxHair = Math.min(deskCut - 122, shAvgY + 132);
              if (by >= yMaxHair) guard = 0;
              else if (by > yMaxHair - 36) guard = Math.min(guard, clamp((yMaxHair - by) / 36, 0, 1));
              if (by > shAvgY + 46 && (Math.abs(bx - shLX) < 40 || Math.abs(bx - shRX) < 40)) guard = 0;
              if (by > neckY + 42 && Math.abs(bx - chestCx) < eyeSpan * 1.05) guard = 0;
            }
            if (guard <= 0.01) {
              raw[i] = 0;
              continue;
            }

            const cxPx = Math.round((ax + tx * aw) * sxAtlas);
            const cyPx = Math.round((ay + ty * ah) * syAtlas);
            let hairHits = 0;
            let opHits = 0;
            for (let oy = -rad; oy <= rad; oy++) {
              const py = cyPx + oy;
              if (py < 0 || py >= h) continue;
              const rowOff = py * w * 4;
              for (let ox = -rad; ox <= rad; ox++) {
                const px = cxPx + ox;
                if (px < 0 || px >= w) continue;
                const off = rowOff + px * 4;
                const a = pixels[off + 3];
                if (a < 40) continue;
                opHits++;
                const pr = pixels[off], pg = pixels[off + 1], pb = pixels[off + 2];
                const lum = 0.299 * pr + 0.587 * pg + 0.114 * pb;
                const isPeach = pr > pg + 10 && pg > pb + 8 && pr > pb + 20;
                if (!isPeach && pb > pg + 10 && lum > 72 && lum < 238 && (pr > pg + 4 || pb > pr + 14)) {
                  hairHits++;
                }
              }
            }
            raw[i] = opHits > 0 ? (hairHits / opHits) * guard : 0;
          }
        }

        // 2-pass 3x3 smoothing for silky mesh boundaries (prevents triangle inversion creases)
        let srcW = raw;
        let smoothed = new Float32Array(m.vxCount);
        for (let pass = 0; pass < 2; pass++) {
          const dstW = pass === 1 ? smoothed : new Float32Array(m.vxCount);
          for (let r = 0; r <= rows; r++) {
            for (let c = 0; c <= cols; c++) {
              let sum = 0, cnt = 0;
              for (let dr = -1; dr <= 1; dr++) {
                const rr = r + dr;
                if (rr < 0 || rr > rows) continue;
                for (let dc = -1; dc <= 1; dc++) {
                  const cc = c + dc;
                  if (cc < 0 || cc > cols) continue;
                  sum += srcW[rr * (cols + 1) + cc];
                  cnt++;
                }
              }
              const v = cnt > 0 ? sum / cnt : 0;
              dstW[r * (cols + 1) + c] = v < 0.03 ? 0 : clamp(v * (pass === 1 ? 1.08 : 1.0), 0, 1);
            }
          }
          srcW = dstW;
        }
        m.hairWeight = smoothed;
        computedMap[name] = smoothed;
      }
      if (typeof img === 'object') {
        let mapForImg = hairWeightImgCache.get(img);
        if (!mapForImg) {
          mapForImg = new Map();
          hairWeightImgCache.set(img, mapForImg);
        }
        mapForImg.set(cacheKey, computedMap);
      }
      if (srcSig) {
        if (hairWeightSrcCache.size >= 4) {
          const oldest = hairWeightSrcCache.keys().next().value;
          if (oldest !== undefined) hairWeightSrcCache.delete(oldest);
        }
        hairWeightSrcCache.set(srcSig, computedMap);
      }
      } finally {
        if (off) {
          off.width = 0;
          off.height = 0;
          off = null;
        }
        pixels = null;
      }
    }

    let _lastRigWarnByScope = new Map();
    function warnRig(scope, err) {
      const now = Date.now();
      const prev = _lastRigWarnByScope.get(scope) || 0;
      if (now - prev < 10000) return;
      _lastRigWarnByScope.set(scope, now);
      try {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[GeminiCat]', `[rig:${scope}]`, err);
        }
      } catch (_ignored) {}
    }

    let gl = null;
    let glAcquired = false;
    let hasStencil = false;
    let texProg = null;
    let maskProg = null;
    let fxProg = null;
    let texLocs = null;
    let maskLocs = null;
    let fxLocs = null;
    let atlasTex = null;
    let deskTableTex = null;
    let deskPosBuf = null;
    let deskUvBuf = null;
    let deskIdxBuf = null;
    let kbOverlayTex = null;
    let kbOverlayPosBuf = null;
    let kbOverlayRectKey = '';
    let maskBuf = null;
    let fxBuf = null;
    let rendererType = '2d';
    let fallbackCanvas = null;
    let ctx2d = null;
    let moc3Adapter = null;
    let contextLost = false;
    let lastRenderSig = '';
    let atlasVersion = 0;

    function ensureFallbackCanvas2d() {
      if (ctx2d && fallbackCanvas) return fallbackCanvas;
      if (!glAcquired && canvas && typeof canvas.getContext === 'function') {
        try {
          const direct = canvas.getContext('2d');
          if (direct) {
            ctx2d = direct;
            return canvas;
          }
        } catch (err) {
          warnRig('direct2d', err);
        }
      }
      if (!fallbackCanvas && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        fallbackCanvas = document.createElement('canvas');
        fallbackCanvas.className = `${canvas.className || ''} gcp-gl-fallback-2d`.trim();
        fallbackCanvas.setAttribute('aria-hidden', 'true');
        fallbackCanvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:none';
        if (canvas.parentNode && typeof canvas.parentNode.insertBefore === 'function') {
          canvas.parentNode.insertBefore(fallbackCanvas, canvas.nextSibling);
        }
      }
      if (fallbackCanvas && !ctx2d) {
        try {
          ctx2d = fallbackCanvas.getContext('2d');
        } catch (err) {
          warnRig('fallback2d', err);
        }
      }
      return fallbackCanvas || canvas;
    }

    function syncFallbackCanvasLayout(showFallback) {
      if (!fallbackCanvas) return;
      if (showFallback) {
        const w = Math.max(1, canvas.width || BASE_W);
        const h = Math.max(1, canvas.height || BASE_H);
        if (fallbackCanvas.width !== w) fallbackCanvas.width = w;
        if (fallbackCanvas.height !== h) fallbackCanvas.height = h;
        if (canvas.style) {
          if (canvas.style.width) fallbackCanvas.style.width = canvas.style.width;
          if (canvas.style.height) fallbackCanvas.style.height = canvas.style.height;
          fallbackCanvas.style.opacity = canvas.style.opacity || '';
          fallbackCanvas.style.transform = canvas.style.transform || '';
          fallbackCanvas.style.display = canvas.style.display === 'none' ? 'none' : 'block';
          canvas.style.visibility = 'hidden';
        }
      } else {
        fallbackCanvas.style.display = 'none';
        if (canvas.style) canvas.style.visibility = '';
      }
    }

    function initWebGL() {
      try {
        const glOpts = {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          stencil: true,
          preserveDrawingBuffer: Boolean(opts.preserveDrawingBuffer),
        };
        const gl2 = canvas.getContext('webgl2', glOpts);
        if (gl2) {
          gl = gl2;
          glAcquired = true;
          rendererType = 'webgl2';
        } else {
          gl = canvas.getContext('webgl', glOpts) || canvas.getContext('experimental-webgl', glOpts);
          if (!gl) return false;
          glAcquired = true;
          rendererType = 'webgl';
        }
        hasStencil = Boolean(gl.getContextAttributes && gl.getContextAttributes().stencil);
        texProg = createProgram(gl, TEX_VERT_SRC, TEX_FRAG_SRC);
        maskProg = createProgram(gl, MASK_VERT_SRC, MASK_FRAG_SRC);
        fxProg = createProgram(gl, FX_VERT_SRC, FX_FRAG_SRC);
        if (!texProg || !maskProg || !fxProg) {
          gl = null;
          return false;
        }
        texLocs = {
          uCam: gl.getUniformLocation(texProg, 'u_cam'),
          uOp: gl.getUniformLocation(texProg, 'u_opacity'),
          uClipMaxV: gl.getUniformLocation(texProg, 'u_clipMaxV'),
          uClipMaxY: gl.getUniformLocation(texProg, 'u_clipMaxY'),
          uArmMask: gl.getUniformLocation(texProg, 'u_armMask'),
          uOrig: gl.getUniformLocation(texProg, 'u_orig'),
          uUvRect: gl.getUniformLocation(texProg, 'u_uvRect'),
          uTex: gl.getUniformLocation(texProg, 'u_tex'),
          aPos: gl.getAttribLocation(texProg, 'a_pos'),
          aUv: gl.getAttribLocation(texProg, 'a_uv'),
        };
        maskLocs = {
          uCam: gl.getUniformLocation(maskProg, 'u_cam'),
          aPos: gl.getAttribLocation(maskProg, 'a_pos'),
        };
        fxLocs = {
          uCam: gl.getUniformLocation(fxProg, 'u_cam'),
          aPos: gl.getAttribLocation(fxProg, 'a_pos'),
          aCol: gl.getAttribLocation(fxProg, 'a_col'),
        };
        maskBuf = gl.createBuffer();
        fxBuf = gl.createBuffer();
        return true;
      } catch (err) {
        warnRig('initWebGL', err);
        gl = null;
        return false;
      }
    }

    const onContextLost = (ev) => {
      if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
      contextLost = true;
      lastRenderSig = '';
      ensureFallbackCanvas2d();
      syncFallbackCanvasLayout(true);
      rendererType = '2d';
      warnRig('webglcontextlost', 'WebGL context lost; switched to sibling 2D fallback canvas');
    };
    const onContextRestored = () => {
      if (rigState.destroyed) return;
      contextLost = false;
      lastRenderSig = '';
      atlasTex = null;
      deskTableTex = null;
      deskPosBuf = null;
      deskUvBuf = null;
      deskIdxBuf = null;
      kbOverlayTex = null;
      kbOverlayPosBuf = null;
      kbOverlayRectKey = '';
      maskBuf = null;
      fxBuf = null;
      texProg = null;
      maskProg = null;
      fxProg = null;
      for (const m of Object.values(meshes)) {
        m.glPosBuf = null;
        m.glUvBuf = null;
        m.glIdxBuf = null;
        m._lastPos = null;
      }
      if (!initWebGL()) {
        contextLost = true;
        ensureFallbackCanvas2d();
        syncFallbackCanvasLayout(true);
        rendererType = '2d';
        warnRig('webglcontextrestored', 'WebGL restore failed; staying on sibling 2D fallback canvas');
        return;
      }
      syncFallbackCanvasLayout(false);
      rebuildMeshes();
      if (lastAtlasImg && lastAtlasImg.complete && (lastAtlasImg.naturalWidth || lastAtlasImg.width) > 0) {
        uploadAtlasTexture(lastAtlasImg);
      }
      if (rigState.deskTableImage && rigState.deskTableImage.complete && rigState.deskTableImage.naturalWidth > 0) {
        uploadDeskTableTexture(rigState.deskTableImage);
      }
      if (rigState.kbOverlayImage && rigState.kbOverlayRect) {
        setKeyboardOverlay(rigState.kbOverlayImage, rigState.kbOverlayRect);
      }
    };
    if (typeof canvas.addEventListener === 'function') {
      canvas.addEventListener('webglcontextlost', onContextLost, false);
      canvas.addEventListener('webglcontextrestored', onContextRestored, false);
    }

    if (!initWebGL()) {
      ensureFallbackCanvas2d();
      syncFallbackCanvasLayout(true);
      rendererType = '2d';
    }

    applyManifest(manifest);
    rebuildMeshes();

    const defaultCam = cameras.full || { scale: 1.0, centerX: 512, centerY: 512 };
    const rigState = {
      ready: false,
      destroyed: false,
      lookX: 0,
      lookY: 0,
      targetLookX: 0,
      targetLookY: 0,
      prevLookX: 0,
      prevLookY: 0,
      leftDown: false,
      rightDown: false,
      t: 0,
      leftTapHoldUntil: -10,
      rightTapHoldUntil: -10,
      happy: false,
      mood: 'normal',
      headpatUntil: 0,
      chairBounceUntil: 0,
      leftTapPulse: 0,
      rightTapPulse: 0,
      nextBlinkAt: 2.6,
      blinkStart: -10,
      doubleBlinkPendingAt: -1,
      nextTwitchAt: 4.5,
      twitchSide: 'left',
      twitchStart: -10,
      hairBackSpring: { pos: 0, vel: 0 },
      hairFrontSpring: { pos: 0, vel: 0 },
      lockLSpring: { pos: 0, vel: 0 },
      lockRSpring: { pos: 0, vel: 0 },
      ahogeSpring: { pos: 0, vel: 0 },
      chairBounceSpring: { pos: 0, vel: 0 },
      hairChains: null,
      hairCurtain: null,
      prevHeadPose: null,
      happyMix: 0,
      blinkMix: 0,
      cameraPreset: 'full',
      curCam: { scale: defaultCam.scale, cx: defaultCam.centerX, cy: defaultCam.centerY },
      targetCam: { scale: defaultCam.scale, cx: defaultCam.centerX, cy: defaultCam.centerY },
      sparkles: [],
      debugOverride: null,
      externalParams: null,
      atlasImage: null,
      deskTableImage: null,
      kbOverlayImage: null,
      kbOverlayRect: null,
      lastFrame: null,
      lastArmJoints: null,
      lastV6SleeveJoints: null,
      lastBodyXform: null,
    };

    function uploadAtlasTexture(img) {
      if (!img || rigState.destroyed) return;
      lastAtlasImg = img;
      rigState.atlasImage = img;
      atlasVersion += 1;
      lastRenderSig = '';
      if (gl && !contextLost) {
        if (!atlasTex) atlasTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      }
      computeHairWeightsForMeshes(img);
      rigState.ready = true;
    }

    function uploadDeskTableTexture(img) {
      if (!img || rigState.destroyed) return;
      rigState.deskTableImage = img;
      if (gl) {
        if (!deskTableTex) deskTableTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, deskTableTex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        if (!deskPosBuf) {
          deskPosBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, deskPosBuf);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([42, 718, 982, 718, 982, 973, 42, 973]), gl.STATIC_DRAW);
        }
        if (!deskUvBuf) {
          deskUvBuf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, deskUvBuf);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
        }
        if (!deskIdxBuf) {
          deskIdxBuf = gl.createBuffer();
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, deskIdxBuf);
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
        }
      }
    }

    function setDeskTableImage(img) {
      if (!img) {
        rigState.deskTableImage = null;
        return;
      }
      if (img.complete && img.naturalWidth > 0) {
        uploadDeskTableTexture(img);
      } else {
        img.addEventListener('load', () => uploadDeskTableTexture(img), { once: true });
      }
    }

    function setKeyboardOverlay(imgOrCanvas, rect) {
      if (!imgOrCanvas || !Array.isArray(rect) || rect.length < 4) {
        rigState.kbOverlayImage = null;
        rigState.kbOverlayRect = null;
        return;
      }
      const x0 = Number(rect[0]), y0 = Number(rect[1]), x1 = Number(rect[2]), y1 = Number(rect[3]);
      if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1) || x1 <= x0 || y1 <= y0) {
        rigState.kbOverlayImage = null;
        rigState.kbOverlayRect = null;
        return;
      }
      rigState.kbOverlayImage = imgOrCanvas;
      rigState.kbOverlayRect = [x0, y0, x1, y1];
      if (!gl || rigState.destroyed) return;
      if (!kbOverlayTex) kbOverlayTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, kbOverlayTex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, imgOrCanvas);
      if (!kbOverlayPosBuf) kbOverlayPosBuf = gl.createBuffer();
      const rk = `${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)}`;
      if (rk !== kbOverlayRectKey) {
        kbOverlayRectKey = rk;
        gl.bindBuffer(gl.ARRAY_BUFFER, kbOverlayPosBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x1, y1, x0, y1]), gl.DYNAMIC_DRAW);
      }
      if (!deskUvBuf) {
        deskUvBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, deskUvBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
      }
      if (!deskIdxBuf) {
        deskIdxBuf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, deskIdxBuf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
      }
    }

    function setAtlas(img, nextManifest) {
      if (nextManifest) {
        applyManifest(nextManifest);
        rebuildMeshes();
      }
      lastRenderSig = '';
      if (img) {
        if (img.complete && img.naturalWidth > 0) {
          uploadAtlasTexture(img);
        } else {
          const prevOnload = img.onload;
          img.onload = () => {
            if (typeof prevOnload === 'function') prevOnload();
            uploadAtlasTexture(img);
          };
        }
      }
    }

    if (opts.atlasImage) {
      setAtlas(opts.atlasImage, null);
    } else if (atlasUrl) {
      const atlasImg = new Image();
      atlasImg.onload = () => {
        uploadAtlasTexture(atlasImg);
        if (opts.onReady) opts.onReady(rendererType);
      };
      atlasImg.onerror = (err) => {
        if (opts.onError) opts.onError(err || new Error('Failed to load Live2D atlas'));
      };
      atlasImg.src = atlasUrl;
    }

    function spawnBurstSparkles(side, kind) {
      const isHeadpat = kind === true || kind === 'headpat';
      const isChair = kind === 'chair';
      const count = isHeadpat ? 4 : isChair ? 3 : 2;
      const headPt = sparkleAnchors.head || [512, 118];
      const leftPt = sparkleAnchors.leftHand || [365, 815];
      const rightPt = sparkleAnchors.rightHand || [660, 815];
      for (let i = 0; i < count; i++) {
        let baseX = 720, baseY = 300, palette = 0;
        if (isHeadpat) {
          baseX = headPt[0] + (Math.random() - 0.5) * 140;
          baseY = headPt[1] - 10 + Math.random() * 55;
          palette = 2;
        } else if (isChair) {
          baseX = 740 + (Math.random() - 0.5) * 110;
          baseY = 260 + Math.random() * 140;
          palette = 1;
        } else if (side === 'left') {
          baseX = leftPt[0] + (Math.random() - 0.5) * 56;
          baseY = leftPt[1] + (Math.random() - 0.5) * 28;
          palette = 0;
        } else {
          baseX = rightPt[0] + (Math.random() - 0.5) * 60;
          baseY = rightPt[1] + (Math.random() - 0.5) * 28;
          palette = 1;
        }
        rigState.sparkles.push({
          x: baseX,
          y: baseY,
          vx: (Math.random() - 0.5) * 42,
          vy: -56 - Math.random() * 52,
          rot: (Math.random() - 0.5) * 0.4,
          size: 11 + Math.random() * 9,
          age: 0,
          dur: 0.62 + Math.random() * 0.24,
          palette,
        });
      }
      if (rigState.sparkles.length > 24) {
        rigState.sparkles.splice(0, rigState.sparkles.length - 24);
      }
    }

    function getCameraProjection() {
      const ext = rigState.externalParams;
      if (ext && ext.camera) {
        const cw = Math.max(1, canvas.width || BASE_W);
        const ch = Math.max(1, canvas.height || BASE_H);
        const aspect = clamp(cw / ch, 0.35, 3.0);
        const fitY = aspect < 0.9 ? aspect / 0.9 : 1.0;
        const sc = ext.camera.scale || 1.0;
        const halfBaseH = BASE_H * 0.5;
        const halfBaseW = BASE_W * 0.5;
        const zoomY = ext.camera.normZoomY != null
          ? ext.camera.normZoomY / halfBaseH
          : ext.camera.zoomY != null
            ? ext.camera.zoomY
            : (2.0 * sc * fitY) / BASE_H;
        const zoomX = ext.camera.normZoomX != null
          ? ext.camera.normZoomX / halfBaseW
          : ext.camera.zoomX != null
            ? ext.camera.zoomX
            : zoomY / aspect;
        return { cx: ext.camera.cx ?? 512, cy: ext.camera.cy ?? 512, zoomX, zoomY, scale: sc };
      }
      const dbgCam = rigState.debugOverride && rigState.debugOverride.camera ? cameras[rigState.debugOverride.camera] : null;
      const cx = dbgCam ? dbgCam.centerX : rigState.curCam.cx;
      const cy = dbgCam ? dbgCam.centerY : rigState.curCam.cy;
      const sc = dbgCam ? dbgCam.scale : rigState.curCam.scale;
      const cw = Math.max(1, canvas.width || BASE_W);
      const ch = Math.max(1, canvas.height || BASE_H);
      const aspect = clamp(cw / ch, 0.35, 3.0);
      const fitY = aspect < 0.9 ? aspect / 0.9 : 1.0;
      const zoomY = (2.0 * sc * fitY) / BASE_H;
      const zoomX = zoomY / aspect;
      return { cx, cy, zoomX, zoomY, scale: sc };
    }

    function buildInternalParams(timeSec, dt, reduceMotion) {
      const dbg = rigState.debugOverride;
      const t = dbg && typeof dbg.timeSec === 'number' ? dbg.timeSec : timeSec;
      rigState.t = t;

      if (dbg) {
        if (typeof dbg.lookX === 'number') rigState.lookX = dbg.lookX;
        if (typeof dbg.lookY === 'number') rigState.lookY = dbg.lookY;
        if (dbg.camera && cameras[dbg.camera]) {
          const c = cameras[dbg.camera];
          rigState.curCam = { scale: c.scale, cx: c.centerX, cy: c.centerY };
          rigState.targetCam = { scale: c.scale, cx: c.centerX, cy: c.centerY };
        }
      } else {
        const smooth = 1 - Math.exp(-12 * dt);
        rigState.lookX = lerp(rigState.lookX, rigState.targetLookX, smooth);
        rigState.lookY = lerp(rigState.lookY, rigState.targetLookY, smooth);
        const camSmooth = reduceMotion ? 1 : 1 - Math.exp(-9 * dt);
        rigState.curCam.scale = lerp(rigState.curCam.scale, rigState.targetCam.scale, camSmooth);
        rigState.curCam.cx = lerp(rigState.curCam.cx, rigState.targetCam.cx, camSmooth);
        rigState.curCam.cy = lerp(rigState.curCam.cy, rigState.targetCam.cy, camSmooth);
      }

      const lookX = clamp(rigState.lookX, -1, 1);
      const lookY = clamp(rigState.lookY, -1, 1);
      const lookVelX = clamp((lookX - rigState.prevLookX) / Math.max(dt, 0.004), -12, 12);
      const lookVelY = clamp((lookY - rigState.prevLookY) / Math.max(dt, 0.004), -12, 12);
      rigState.prevLookX = lookX;
      rigState.prevLookY = lookY;

      const leftActive = rigState.leftDown || rigState.t < rigState.leftTapHoldUntil;
      const rightActive = rigState.rightDown || rigState.t < rigState.rightTapHoldUntil;
      const leftDown = dbg && typeof dbg.leftDown === 'boolean' ? dbg.leftDown : leftActive;
      const rightDown = dbg && typeof dbg.rightDown === 'boolean' ? dbg.rightDown : rightActive;
      const headpatActive = dbg && typeof dbg.headpat === 'boolean' ? dbg.headpat : t < rigState.headpatUntil;
      const chairActive = dbg && typeof dbg.chairBounce === 'boolean' ? dbg.chairBounce : t < rigState.chairBounceUntil;
      const moodVal = dbg && dbg.mood ? dbg.mood : rigState.mood;
      const cozyActive = moodVal === 'cozy';
      const happyActive = dbg && typeof dbg.happy === 'boolean' ? dbg.happy : rigState.happy || headpatActive || moodVal === 'excited';

      rigState.leftTapPulse = leftDown ? Math.max(rigState.leftTapPulse, 0.72) : Math.max(0, rigState.leftTapPulse - dt * 6.5);
      rigState.rightTapPulse = rightDown ? Math.max(rigState.rightTapPulse, 0.72) : Math.max(0, rigState.rightTapPulse - dt * 6.5);
      const tapEnergy = Math.max(rigState.leftTapPulse, rigState.rightTapPulse);

      // Asymmetric blink + ~18% double-blink (55ms close, 32ms hold, 115ms open)
      let blinkMix = 0;
      if (dbg && typeof dbg.blink === 'boolean') {
        blinkMix = dbg.blink ? 1 : 0;
      } else if (!reduceMotion) {
        if (t >= rigState.nextBlinkAt) {
          rigState.blinkStart = t;
          if (Math.random() < 0.18 && rigState.doubleBlinkPendingAt < t) {
            rigState.doubleBlinkPendingAt = t + 0.24;
          }
          rigState.nextBlinkAt = t + (cozyActive ? 3.2 : 2.6) + Math.random() * 2.5;
        } else if (rigState.doubleBlinkPendingAt > 0 && t >= rigState.doubleBlinkPendingAt) {
          rigState.blinkStart = t;
          rigState.doubleBlinkPendingAt = -1;
        }
        const elapsed = t - rigState.blinkStart;
        const closeDur = 0.055;
        const holdDur = cozyActive ? 0.065 : 0.032;
        const openDur = cozyActive ? 0.165 : 0.115;
        const blinkDur = closeDur + holdDur + openDur;
        if (elapsed >= 0 && elapsed < blinkDur) {
          if (elapsed < closeDur) blinkMix = smoothStep(elapsed / closeDur);
          else if (elapsed < closeDur + holdDur) blinkMix = 1;
          else blinkMix = 1 - smoothStep((elapsed - closeDur - holdDur) / openDur);
        }
      }

      if (dbg && typeof dbg.happy === 'boolean') {
        rigState.happyMix = dbg.happy ? 1 : 0;
      } else {
        rigState.happyMix = lerp(rigState.happyMix, happyActive ? 1 : 0, 1 - Math.exp(-11 * dt));
      }

      // Ear twitch
      let earLTwitch = 0;
      let earRTwitch = 0;
      if (!reduceMotion) {
        if (t >= rigState.nextTwitchAt) {
          rigState.twitchStart = t;
          rigState.twitchSide = Math.random() < 0.5 ? 'left' : 'right';
          rigState.nextTwitchAt = t + 4.8 + Math.random() * 4.5;
        }
        const te = t - rigState.twitchStart;
        if (te >= 0 && te < 0.28) {
          const w = Math.sin((te / 0.28) * Math.PI * 2) * (1 - te / 0.28) * 0.14;
          if (rigState.twitchSide === 'left') earLTwitch = -w;
          else earRTwitch = w;
        }
        if (headpatActive) {
          earLTwitch += Math.sin(t * 14) * 0.08;
          earRTwitch += Math.sin(t * 14 + 1.1) * 0.08;
        }
      }

      const breeze = reduceMotion ? 0 : Math.sin(t * 1.4) * 2.6 + Math.sin(t * 2.9 + 0.7) * 0.9;
      const hbPos = reduceMotion ? 0 : stepSpring(rigState.hairBackSpring, -lookX * 3.8 + breeze - lookVelX * 0.4, 78, 5.2, dt);
      const hfPos = reduceMotion ? 0 : stepSpring(rigState.hairFrontSpring, -lookVelX * 0.55 + breeze * 0.45, 118, 6.4, dt);
      const llPos = reduceMotion ? 0 : stepSpring(rigState.lockLSpring, -lookX * 3.2 + breeze * 0.7, 92, 5.8, dt);
      const lrPos = reduceMotion ? 0 : stepSpring(rigState.lockRSpring, -lookX * 3.2 + breeze * 0.7, 92, 5.8, dt);
      const ahPos = reduceMotion ? 0 : stepSpring(rigState.ahogeSpring, -lookVelX * 0.95 + (headpatActive ? Math.sin(t * 12) * 6.8 : 0), 140, 6.2, dt);
      const chairBouncePos = reduceMotion ? 0 : stepSpring(rigState.chairBounceSpring, chairActive ? Math.sin(t * 13) * 4.5 + 3.2 : 0, 110, 6.8, dt);

      const breathPhase = t * (cozyActive ? 1.25 : 1.85);
      const breathWave = reduceMotion ? 0 : (Math.sin(breathPhase) * 0.8 + Math.sin(breathPhase * 0.47 + 1.1) * 0.2);
      const eyeOpen = clamp(1 - blinkMix, 0, 1);

      return {
        t,
        reduceMotion,
        compactPerch: rigState.cameraPreset === 'compact_perch',
        lookX,
        lookY,
        lookVelX,
        lookVelY,
        ParamAngleX: lookX * 18,
        ParamAngleY: -lookY * 14,
        ParamAngleZ: lookX * 2.6 + (headpatActive && !reduceMotion ? Math.sin(t * 6.5) * 3.0 : 0) + (cozyActive ? -1.4 : 0),
        ParamEyeLOpen: eyeOpen,
        ParamEyeROpen: eyeOpen,
        ParamEyeBallX: lookX,
        ParamEyeBallY: lookY,
        ParamBrowLY: headpatActive ? 0.35 : cozyActive ? -0.15 : 0,
        ParamBrowRY: headpatActive ? 0.35 : cozyActive ? -0.15 : 0,
        ParamMouthOpenY: happyActive ? 0.45 : 0,
        ParamMouthForm: happyActive ? 0.85 : 0,
        ParamCheek: clamp(0.28 + rigState.happyMix * 0.45 + (headpatActive ? 0.25 : 0), 0, 1),
        ParamBreath: 0.5 + 0.5 * breathWave,
        breathWave,
        breathPhase,
        happyMix: rigState.happyMix,
        blinkMix,
        winkR: 0,
        cozyMix: cozyActive ? 0.85 : 0,
        typingMix: tapEnergy > 0.1 ? 0.8 : 0,
        cuteFistsMix: 0,
        idleAction: 'none',
        idleActionProgress: 0,
        sceneMode: cozyActive ? 'comfort' : 'casual',
        chaseActive: false,
        useArticulatedHands: false,
        mouthViseme: happyActive ? 'mouth_a' : 'mouth_closed',
        isSpeaking: false,
        leftDown,
        rightDown,
        leftTapPulse: rigState.leftTapPulse,
        rightTapPulse: rigState.rightTapPulse,
        headpatActive,
        chairActive,
        chairBouncePos,
        headpatNodY: headpatActive && !reduceMotion ? Math.sin(t * 9.5) * 2.6 + 2.0 : 0,
        earLRotDeg: (earLTwitch * 180) / Math.PI,
        earRRotDeg: (earRTwitch * 180) / Math.PI,
        hairBackSpring: hbPos,
        hairFrontSpring: hfPos,
        lockLSpring: llPos,
        lockRSpring: lrPos,
        ahogeSpring: ahPos,
        squashX: 1,
        squashY: 1,
        arms: {
          left: {
            onKeyboard: leftDown,
            tapPulse: rigState.leftTapPulse,
            tapMix: leftDown ? 1 : rigState.leftTapPulse,
            targetX: leftDown ? armKinematics.L.keyboardHome[0] : armKinematics.L.idleTarget[0],
            targetY: leftDown ? armKinematics.L.keyboardHome[1] + rigState.leftTapPulse * 5 : armKinematics.L.idleTarget[1],
            alpha: 1,
          },
          right: {
            onKeyboard: rightDown,
            tapPulse: rigState.rightTapPulse,
            tapMix: rightDown ? 1 : rigState.rightTapPulse,
            targetX: rightDown ? armKinematics.R.keyboardHome[0] : armKinematics.R.idleTarget[0],
            targetY: rightDown ? armKinematics.R.keyboardHome[1] + rigState.rightTapPulse * 5 : armKinematics.R.idleTarget[1],
            alpha: 1,
          },
        },
        showOrbitStars: true,
      };
    }

    const rigPartCtx = {
      get BASE_W() { return BASE_W; },
      get EXPR_LAYERS() { return EXPR_LAYERS; },
      get MOUTH_VISEMES() { return MOUTH_VISEMES; },
      get POSE_LAYERS() { return POSE_LAYERS; },
      get armKinematics() { return armKinematics; },
      get atlasSize() { return atlasSize; },
      get atlasTex() { return atlasTex; },
      buildInternalParams: (...args) => buildInternalParams(...args),
      get canvas() { return canvas; },
      get activeCanvas2d() { return fallbackCanvas || canvas; },
      get clamp() { return clamp; },
      get ctx2d() { return ctx2d; },
      get deskIdxBuf() { return deskIdxBuf; },
      get deskPosBuf() { return deskPosBuf; },
      get deskTableTex() { return deskTableTex; },
      get deskUvBuf() { return deskUvBuf; },
      get eyeAperture() { return eyeAperture; },
      get eyeL() { return eyeL; },
      get eyeR() { return eyeR; },
      get faceCenter() { return faceCenter; },
      get fxBuf() { return fxBuf; },
      get fxLocs() { return fxLocs; },
      get fxProg() { return fxProg; },
      getCameraProjection: (...args) => getCameraProjection(...args),
      get gl() { return gl; },
      get hasStencil() { return hasStencil; },
      get irisTravel() { return irisTravel; },
      get isHybridV6Manifest() { return isHybridV6Manifest; },
      get kbOverlayPosBuf() { return kbOverlayPosBuf; },
      get kbOverlayTex() { return kbOverlayTex; },
      get layerDepths() { return layerDepths; },
      get lerp() { return lerp; },
      get manifest() { return manifest; },
      get maskBuf() { return maskBuf; },
      get maskLocs() { return maskLocs; },
      get maskProg() { return maskProg; },
      get meshes() { return meshes; },
      get normalizeTailChain() { return normalizeTailChain; },
      get pivots() { return pivots; },
      get rigState() { return rigState; },
      get smoothStep() { return smoothStep; },
      get solveTwoBoneIK() { return solveTwoBoneIK; },
      get sparkleAnchors() { return sparkleAnchors; },
      get texLocs() { return texLocs; },
      get texProg() { return texProg; },
    };
    const _rigPart_deform = (globalThis.__GeminiCatRigParts && globalThis.__GeminiCatRigParts.createRigDeformer)(rigPartCtx);
    const { computeDeformedState } = _rigPart_deform;

    const _rigPart_backends = (globalThis.__GeminiCatRigParts && globalThis.__GeminiCatRigParts.createRigBackends)(rigPartCtx);
    const { renderCanvas2D, renderWebGL } = _rigPart_backends;

    function render(timeSec, dt, reduceMotion) {
      if (!rigState.ready || rigState.destroyed) return;
      const safeDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      const rm = Boolean(reduceMotion || (rigState.externalParams && rigState.externalParams.reduceMotion));
      const glLostNow = Boolean(gl && (contextLost || (typeof gl.isContextLost === 'function' && gl.isContextLost())));
      if (glLostNow && !contextLost) {
        contextLost = true;
        rendererType = '2d';
        lastRenderSig = '';
      }
      if (glLostNow) {
        ensureFallbackCanvas2d();
        syncFallbackCanvasLayout(true);
        if (ctx2d) {
          const frame2d = computeDeformedState(timeSec, safeDt, rm);
          renderCanvas2D(frame2d, safeDt);
        }
        return;
      }
      if (rm && rigState.sparkles.length === 0 && !rigState.debugOverride) {
        const ext = rigState.externalParams;
        const sig = `${rendererType}|${atlasVersion}|${canvas.width}x${canvas.height}|${ext ? (ext.activeBaseExpr || '') + ':' + (ext.idleAction || '') + ':' + Math.round((ext.lookX || 0) * 50) + ':' + Math.round((ext.lookY || 0) * 50) + ':' + (ext.leftDown ? 1 : 0) + (ext.rightDown ? 1 : 0) + ':' + (ext.mouseGrabActive ? 1 : 0) + ':' + (ext.catAlpha ?? 1) + ':' + (ext.camera?.scale ?? 1) : Math.round((rigState.lookX || 0) * 50) + ':' + Math.round((rigState.lookY || 0) * 50)}`;
        if (sig === lastRenderSig && rigState.lastFrame) return;
        lastRenderSig = sig;
      } else {
        lastRenderSig = '';
      }
      if (moc3Adapter && typeof moc3Adapter.isAvailable === 'function' && moc3Adapter.isAvailable()) {
        const cubismParams = mapParamsToCubism(rigState.externalParams || buildInternalParams(timeSec, safeDt, rm));
        if (typeof moc3Adapter.render === 'function' && moc3Adapter.render(gl || ctx2d, cubismParams, getCameraProjection(), safeDt)) {
          return;
        }
      }
      const frame = computeDeformedState(timeSec, safeDt, rm);
      if (gl && atlasTex && !contextLost) {
        syncFallbackCanvasLayout(false);
        renderWebGL(frame, safeDt);
      } else {
        ensureFallbackCanvas2d();
        syncFallbackCanvasLayout(true);
        renderCanvas2D(frame, safeDt);
      }
    }

    function projectHeadPoint(bx, by, z = 0.24) {
      const fn = rigState.lastFrame && rigState.lastFrame.warpHeadPoint;
      if (typeof fn === 'function') return fn(bx, by, z);
      return [bx, by];
    }

    function getLayerWorldBox(name) {
      const m = meshes[name];
      if (!m) return null;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i < m.vxCount; i++) {
        const x = m.curPos[i * 2], y = m.curPos[i * 2 + 1];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, minX, minY, maxX, maxY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5 };
    }

    function setLook(x, y) {
      rigState.targetLookX = clamp(Number(x) || 0, -1, 1);
      rigState.targetLookY = clamp(Number(y) || 0, -1, 1);
    }

    function setTapState(leftDown, rightDown, happy) {
      const nextLeft = Boolean(leftDown);
      const nextRight = Boolean(rightDown);
      if (nextLeft && !rigState.leftDown) rigState.leftTapHoldUntil = rigState.t + 0.16;
      if (nextRight && !rigState.rightDown) rigState.rightTapHoldUntil = rigState.t + 0.16;
      rigState.leftDown = nextLeft;
      rigState.rightDown = nextRight;
      rigState.happy = Boolean(happy);
    }

    function triggerTap(side) {
      if (side === 'left') rigState.leftTapPulse = 1.0;
      else if (side === 'right') rigState.rightTapPulse = 1.0;
      spawnBurstSparkles(side, false);
    }

    function triggerHeadpat(timeSec) {
      const t = typeof timeSec === 'number' ? timeSec : performance.now() * 0.001;
      rigState.headpatUntil = t + 1.45;
      spawnBurstSparkles('head', 'headpat');
    }

    function triggerChairBounce(timeSec) {
      const t = typeof timeSec === 'number' ? timeSec : performance.now() * 0.001;
      rigState.chairBounceUntil = t + 1.1;
      spawnBurstSparkles('chair', 'chair');
    }

    function setMood(mood) {
      rigState.mood = mood || 'normal';
    }

    function setCameraPreset(preset, immediate) {
      const key = cameras[preset] ? preset : 'full';
      rigState.cameraPreset = key;
      const c = cameras[key];
      rigState.targetCam = { scale: c.scale, cx: c.centerX, cy: c.centerY };
      if (immediate) rigState.curCam = { scale: c.scale, cx: c.centerX, cy: c.centerY };
    }

    function canvasNormToIllustrationNorm(normX, normY) {
      const cam = getCameraProjection();
      const ndcX = normX * 2 - 1;
      const ndcY = normY * 2 - 1;
      const wx = cam.cx + ndcX / cam.zoomX;
      const wy = cam.cy + ndcY / cam.zoomY;
      return [wx / BASE_W, wy / BASE_H];
    }

    function setDebugState(override) {
      rigState.debugOverride = override || null;
    }

    function setExternalParams(params) {
      rigState.externalParams = params || null;
    }

    function registerMoc3Adapter(adapter) {
      moc3Adapter = adapter || null;
    }

    function isHeadRegion(normX, normY) {
      const [ix, iy] = canvasNormToIllustrationNorm(normX, normY);
      const box = manifest.headRegion || [0.3, 0.04, 0.69, 0.41];
      return ix >= box[0] && ix <= box[2] && iy >= box[1] && iy <= box[3];
    }

    function isChairRegion(normX, normY) {
      const [ix, iy] = canvasNormToIllustrationNorm(normX, normY);
      const box = manifest.chairRegion || [0.2, 0.24, 0.82, 0.74];
      return ix >= box[0] && ix <= box[2] && iy >= box[1] && iy <= box[3];
    }

    function destroy() {
      rigState.destroyed = true;
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('webglcontextlost', onContextLost, false);
        canvas.removeEventListener('webglcontextrestored', onContextRestored, false);
      }
      hairWeightSrcCache.clear();
      _lastRigWarnByScope.clear();
      lastAtlasImg = null;
      rigState.atlasImage = null;
      rigState.deskTableImage = null;
      rigState.kbOverlayImage = null;
      rigState.kbOverlayRect = null;
      lastRenderSig = '';
      if (fallbackCanvas) {
        try { fallbackCanvas.remove(); } catch (_err) {}
        fallbackCanvas.width = 0;
        fallbackCanvas.height = 0;
        fallbackCanvas = null;
      }
      ctx2d = null;
      if (gl) {
        try {
          if (atlasTex) gl.deleteTexture(atlasTex);
          if (deskTableTex) gl.deleteTexture(deskTableTex);
          if (kbOverlayTex) gl.deleteTexture(kbOverlayTex);
          if (kbOverlayPosBuf) gl.deleteBuffer(kbOverlayPosBuf);
          if (deskPosBuf) gl.deleteBuffer(deskPosBuf);
          if (deskUvBuf) gl.deleteBuffer(deskUvBuf);
          if (deskIdxBuf) gl.deleteBuffer(deskIdxBuf);
          if (maskBuf) gl.deleteBuffer(maskBuf);
          if (fxBuf) gl.deleteBuffer(fxBuf);
          if (texProg) gl.deleteProgram(texProg);
          if (maskProg) gl.deleteProgram(maskProg);
          if (fxProg) gl.deleteProgram(fxProg);
          for (const m of Object.values(meshes)) {
            if (m.glPosBuf) gl.deleteBuffer(m.glPosBuf);
            if (m.glUvBuf) gl.deleteBuffer(m.glUvBuf);
            if (m.glIdxBuf) gl.deleteBuffer(m.glIdxBuf);
            m.glPosBuf = null;
            m.glUvBuf = null;
            m.glIdxBuf = null;
            m._lastPos = null;
          }
        } catch (err) {
          warnRig('destroyGl', err);
        }
        atlasTex = deskTableTex = kbOverlayTex = null;
        kbOverlayPosBuf = deskPosBuf = deskUvBuf = deskIdxBuf = maskBuf = fxBuf = null;
        texProg = maskProg = fxProg = null;
        gl = null;
      }
    }

    return {
      render,
      setAtlas,
      setDeskTableImage,
      setKeyboardOverlay,
      setExternalParams,
      getLayerWorldBox,
      projectHeadPoint,
      getArmJoints: () => rigState.lastArmJoints,
      registerMoc3Adapter,
      setLook,
      setTapState,
      triggerTap,
      triggerHeadpat,
      triggerChairBounce,
      setMood,
      setCameraPreset,
      getCameraPreset: () => rigState.cameraPreset,
      setDebugState,
      isHeadRegion,
      isChairRegion,
      getRendererType: () => rendererType,
      isContextLost: () => contextLost,
      getFallbackCanvas: () => fallbackCanvas,
      isReady: () => rigState.ready,
      destroy,
    };
  }

  global.GeminiCatLive2DRig = { createLive2DRig, mapParamsToCubism, isHybridV6Manifest };
})(typeof window !== 'undefined' ? window : globalThis);
