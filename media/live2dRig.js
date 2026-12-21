(function (global) {
  'use strict';

  /**
   * Gemini Cat v2 Live2D-style WebGL2/WebGL1 ArtMesh + Cubism-Param Engine
   * Zero-dependency, CSP-safe for VS Code Webview, Sidecar, and Antigravity Page Overlay.
   * Supports v5 precision layers (hardware stencil eye clipping, 5-viseme mouth,
   * 3-joint FK/IK arms, 5-node spline tail, 2.5D Z-depth head deformation)
   * with automatic v4 legacy fallback (starry-academy) and Canvas 2D fallback.
   */

  const TEX_VERT_SRC = `
    attribute vec2 a_pos;
    attribute vec2 a_uv;
    uniform vec4 u_cam;
    varying vec2 v_uv;
    varying float v_worldY;
    void main() {
      vec2 offset = a_pos - u_cam.xy;
      vec2 ndc = vec2(offset.x * u_cam.z, -offset.y * u_cam.w);
      gl_Position = vec4(ndc, 0.0, 1.0);
      v_uv = a_uv;
      v_worldY = a_pos.y;
    }
  `;

  const TEX_FRAG_SRC = `
    precision mediump float;
    uniform sampler2D u_tex;
    uniform float u_opacity;
    uniform float u_clipMaxV;
    uniform float u_clipMaxY;
    uniform vec4 u_armMask;
    uniform vec4 u_orig;
    uniform vec4 u_uvRect;
    varying vec2 v_uv;
    varying float v_worldY;
    void main() {
      if (v_uv.y > u_clipMaxV || v_worldY > u_clipMaxY) discard;
      float mAlpha = 1.0;
      if (u_armMask.z > 1.5 && u_armMask.z < 2.5) {
        vec2 base = u_orig.xy + ((v_uv - u_uvRect.xy) / max(u_uvRect.zw, vec2(0.0001))) * u_orig.zw;
        float bodyY = smoothstep(516.0, 536.0, base.y);
        float fadeLMask = smoothstep(392.0, 412.0, base.x);
        float fadeRMask = 1.0 - smoothstep(588.0, 608.0, base.x);
        float keepL = mix(1.0, fadeLMask, u_armMask.x * bodyY);
        float keepR = mix(1.0, fadeRMask, u_armMask.y * bodyY);
        mAlpha = keepL * keepR;
      } else if (u_armMask.z > 2.5) {
        vec2 base = u_orig.xy + ((v_uv - u_uvRect.xy) / max(u_uvRect.zw, vec2(0.0001))) * u_orig.zw;
        float topSoft = smoothstep(0.0, 16.0, base.y - u_orig.y);
        mAlpha = mix(1.0, topSoft, u_armMask.x);
      } else if (u_armMask.x > 0.001) {
        vec2 base = u_orig.xy + ((v_uv - u_uvRect.xy) / max(u_uvRect.zw, vec2(0.0001))) * u_orig.zw;
        float capY = clamp((524.0 - base.y) / 14.0, 0.0, 1.0);
        float outerEdge = u_armMask.y > 0.5
          ? (294.0 - max(0.0, base.y - 522.0) * 0.48)
          : (706.0 + max(0.0, base.y - 522.0) * 0.48);
        float outerX = u_armMask.y > 0.5
          ? clamp((outerEdge - base.x) / 14.0, 0.0, 1.0)
          : clamp((base.x - outerEdge) / 14.0, 0.0, 1.0);
        float curlY = clamp((665.0 - base.y) / 26.0, 0.0, 1.0);
        float keep = max(capY, outerX * curlY);
        mAlpha = mix(1.0, keep, u_armMask.x);
      }
      vec4 c = texture2D(u_tex, v_uv);
      gl_FragColor = c * (u_opacity * mAlpha);
    }
  `;

  const MASK_VERT_SRC = `
    attribute vec2 a_pos;
    uniform vec4 u_cam;
    void main() {
      vec2 offset = a_pos - u_cam.xy;
      vec2 ndc = vec2(offset.x * u_cam.z, -offset.y * u_cam.w);
      gl_Position = vec4(ndc, 0.0, 1.0);
    }
  `;

  const MASK_FRAG_SRC = `
    precision mediump float;
    void main() {
      gl_FragColor = vec4(0.0);
    }
  `;

  const FX_VERT_SRC = `
    attribute vec2 a_pos;
    attribute vec4 a_col;
    uniform vec4 u_cam;
    varying vec4 v_col;
    void main() {
      vec2 offset = a_pos - u_cam.xy;
      vec2 ndc = vec2(offset.x * u_cam.z, -offset.y * u_cam.w);
      gl_Position = vec4(ndc, 0.0, 1.0);
      v_col = a_col;
    }
  `;

  const FX_FRAG_SRC = `
    precision mediump float;
    varying vec4 v_col;
    void main() {
      gl_FragColor = vec4(v_col.rgb * v_col.a, v_col.a);
    }
  `;

  const MESH_RES = {
    chair_back: [8, 10],
    tail: [8, 16],
    hair_back: [12, 12],
    torso_body: [18, 22],
    head_base: [24, 24],
    expr_blink: [8, 8],
    expr_happy_purr: [8, 8],
    expr_focus: [8, 8],
    expr_curious: [8, 8],
    expr_comfort: [8, 8],
    expr_sleepy: [8, 8],
    sclera_L: [4, 4],
    sclera_R: [4, 4],
    eye_iris_L: [4, 4],
    eye_iris_R: [4, 4],
    eye_highlight_L: [2, 2],
    eye_highlight_R: [2, 2],
    eyelid_upper_L: [6, 4],
    eyelid_upper_R: [6, 4],
    eyelid_lower_L: [6, 3],
    eyelid_lower_R: [6, 3],
    brow_L: [4, 2],
    brow_R: [4, 2],
    blush: [6, 3],
    mouth_closed: [4, 2],
    mouth_a: [4, 4],
    mouth_i: [4, 3],
    mouth_u: [4, 4],
    mouth_o: [4, 4],
    hair_bangs_front: [10, 8],
    eye_lids_mask: [6, 6],
    eyes_blink: [6, 6],
    face_happy: [6, 8],
    ear_left: [5, 6],
    ear_right: [5, 6],
    ahoge: [6, 10],
    hair_lock_left: [4, 8],
    hair_lock_right: [4, 8],
    keyboard_fg: [6, 4],
    idle_hand_L: [16, 22],
    idle_hand_R: [16, 22],
    pose_left_tap: [18, 20],
    pose_right_tap: [18, 20],
    pose_both_tap: [18, 20],
    pose_knead_kb: [18, 20],
    pose_cute_fists: [18, 20],
    upper_arm_L: [4, 6],
    upper_arm_R: [4, 6],
    forearm_L: [4, 6],
    forearm_R: [4, 6],
    hand_L: [4, 4],
    hand_R: [4, 4],
    arm_left_idle: [5, 6],
    arm_left_tap: [5, 6],
    arm_left_reach: [5, 6],
    arm_right_idle: [5, 6],
    arm_right_tap: [5, 6],
    arm_right_reach: [5, 6],
    peek_hand_L: [4, 4],
    peek_hand_R: [4, 4],
  };

  const DEFAULT_LAYER_DEPTHS = {
    chair_back: -0.35,
    tail: -0.25,
    hair_back: -0.2,
    upper_arm_L: 0.16,
    upper_arm_R: 0.16,
    torso_body: 0.2,
    ear_left: 0.22,
    ear_right: 0.22,
    head_base: 0.24,
    expr_blink: 0.24,
    expr_happy_purr: 0.24,
    expr_focus: 0.24,
    expr_curious: 0.24,
    expr_comfort: 0.24,
    expr_sleepy: 0.24,
    blush: 0.25,
    sclera_L: 0.26,
    sclera_R: 0.26,
    eye_iris_L: 0.27,
    eye_iris_R: 0.27,
    eye_highlight_L: 0.28,
    eye_highlight_R: 0.28,
    eyelid_upper_L: 0.29,
    eyelid_upper_R: 0.29,
    eyelid_lower_L: 0.29,
    eyelid_lower_R: 0.29,
    eye_lids_mask: 0.29,
    eyes_blink: 0.3,
    face_happy: 0.3,
    mouth_closed: 0.3,
    mouth_a: 0.3,
    mouth_i: 0.3,
    mouth_u: 0.3,
    mouth_o: 0.3,
    brow_L: 0.31,
    brow_R: 0.31,
    hair_lock_left: 0.34,
    hair_lock_right: 0.34,
    hair_bangs_front: 0.42,
    ahoge: 0.45,
    keyboard_fg: 0.52,
    idle_hand_L: 0.54,
    idle_hand_R: 0.54,
    pose_left_tap: 0.56,
    pose_right_tap: 0.56,
    pose_both_tap: 0.56,
    pose_knead_kb: 0.56,
    pose_cute_fists: 0.56,
    forearm_L: 0.58,
    forearm_R: 0.58,
    hand_L: 0.6,
    hand_R: 0.6,
  };

  const MOUTH_VISEMES = ['mouth_closed', 'mouth_a', 'mouth_i', 'mouth_u', 'mouth_o'];
  const EXPR_LAYERS = ['expr_blink', 'expr_happy_purr', 'expr_focus', 'expr_curious', 'expr_comfort', 'expr_sleepy'];
  const POSE_LAYERS = ['pose_left_tap', 'pose_right_tap', 'pose_both_tap', 'pose_knead_kb', 'pose_cute_fists'];

  function isHybridV6Manifest(m) {
    if (!m || typeof m !== 'object') return false;
    if (m.rigModel === 'hybrid-master-v6') return true;
    return typeof m.rigRevision === 'string' && m.rigRevision.startsWith('hybrid-master-v6');
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothStep(t) {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
  }

  function stepSpring(spring, target, stiffness, damping, dt) {
    const force = (target - spring.pos) * stiffness;
    spring.vel = (spring.vel + force * dt) * Math.exp(-damping * dt);
    spring.pos += spring.vel * dt;
    return spring.pos;
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  function buildLayerMesh(name, meta, atlasSize) {
    const [cols, rows] = MESH_RES[name] || [4, 4];
    const [ax, ay, aw, ah] = meta.atlas;
    const [ox, oy, ow, oh] = meta.orig;
    const [AW, AH] = atlasSize;

    const u0 = ax / AW;
    const v0 = ay / AH;
    const u1 = (ax + aw) / AW;
    const v1 = (ay + ah) / AH;

    const vxCount = (cols + 1) * (rows + 1);
    const basePos = new Float32Array(vxCount * 2);
    const curPos = new Float32Array(vxCount * 2);
    const uvs = new Float32Array(vxCount * 2);

    let p = 0;
    for (let r = 0; r <= rows; r++) {
      const ty = r / rows;
      for (let c = 0; c <= cols; c++) {
        const tx = c / cols;
        const x = ox + tx * ow;
        const y = oy + ty * oh;
        basePos[p] = x;
        basePos[p + 1] = y;
        curPos[p] = x;
        curPos[p + 1] = y;
        uvs[p] = lerp(u0, u1, tx);
        uvs[p + 1] = lerp(v0, v1, ty);
        p += 2;
      }
    }

    const indices = new Uint16Array(cols * rows * 6);
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i0 = r * (cols + 1) + c;
        const i1 = i0 + 1;
        const i2 = i0 + (cols + 1);
        const i3 = i2 + 1;
        indices[idx++] = i0;
        indices[idx++] = i2;
        indices[idx++] = i1;
        indices[idx++] = i1;
        indices[idx++] = i2;
        indices[idx++] = i3;
      }
    }

    return {
      name,
      cols,
      rows,
      orig: meta.orig,
      atlas: meta.atlas,
      vxCount,
      basePos,
      curPos,
      uvs,
      indices,
      glPosBuf: null,
      glUvBuf: null,
      glIdxBuf: null,
    };
  }

  function solveTwoBoneIK(sh, target, l1, l2, bendSign) {
    let dx = target[0] - sh[0];
    let dy = target[1] - sh[1];
    let dist = Math.hypot(dx, dy);
    const minDist = Math.abs(l1 - l2) + 4;
    const maxDist = (l1 + l2) - 2;
    if (dist < 1e-4) {
      dx = 0;
      dy = 1;
      dist = minDist;
    }
    const clampedDist = clamp(dist, minDist, maxDist);
    const ux = dx / dist;
    const uy = dy / dist;
    const wx = sh[0] + ux * clampedDist;
    const wy = sh[1] + uy * clampedDist;
    const cosA = clamp((l1 * l1 + clampedDist * clampedDist - l2 * l2) / (2 * l1 * clampedDist), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA)) * bendSign;
    const ex = sh[0] + l1 * (ux * cosA - uy * sinA);
    const ey = sh[1] + l1 * (ux * sinA + uy * cosA);
    return { elbow: [ex, ey], wrist: [wx, wy] };
  }

  function buildPolylineMetrics(pts) {
    const segLen = [];
    const cumLen = [0];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const len = Math.max(1e-3, Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]));
      segLen.push(len);
      total += len;
      cumLen.push(total);
    }
    return { pts, segLen, cumLen, total: Math.max(1, total) };
  }

  function projectPointOntoSpine(x, y, metrics) {
    const { pts, segLen, cumLen, total } = metrics;
    let bestD2 = Infinity;
    let bestS = 0;
    let bestX = pts[0][0];
    let bestY = pts[0][1];
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0], ay = pts[i][1];
      const vx = pts[i + 1][0] - ax, vy = pts[i + 1][1] - ay;
      const l2 = segLen[i] * segLen[i];
      const u = clamp(((x - ax) * vx + (y - ay) * vy) / l2, 0, 1);
      const px = ax + vx * u, py = ay + vy * u;
      const d2 = (x - px) * (x - px) + (y - py) * (y - py);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestS = (cumLen[i] + segLen[i] * u) / total;
        bestX = px;
        bestY = py;
      }
    }
    return { s: bestS, sx: bestX, sy: bestY };
  }

  function normalizeTailChain(chain, tailAmp, tailFreq, t, reduceMotion) {
    if (Array.isArray(chain) && chain.length >= 2) {
      return chain.slice(0, 5).map((node, i) => {
        if (Array.isArray(node)) {
          return { ang: Number(node[0]) || 0, dx: Number(node[1]) || 0, dy: Number(node[2]) || 0 };
        }
        return {
          ang: Number(node?.angleRad ?? node?.ang ?? 0) || 0,
          dx: Number(node?.dx ?? node?.offX ?? 0) || 0,
          dy: Number(node?.dy ?? node?.offY ?? 0) || 0,
          index: i,
        };
      });
    }
    const out = [];
    for (let i = 0; i < 5; i++) {
      const u = i / 4;
      const w = reduceMotion ? 0 : Math.sin(t * tailFreq - u * 1.65) * tailAmp * Math.pow(u, 1.25);
      const fy = reduceMotion ? 0 : Math.cos(t * tailFreq * 0.92 - u * 1.1) * tailAmp * 0.42 * u;
      out.push({ ang: (w * 0.012) * u, dx: w, dy: fy });
    }
    return out;
  }

  function mapParamsToCubism(params) {
    const p = params || {};
    return {
      ParamAngleX: clamp(Number(p.ParamAngleX ?? (p.lookX || 0) * 18) || 0, -30, 30),
      ParamAngleY: clamp(Number(p.ParamAngleY ?? -(p.lookY || 0) * 14) || 0, -30, 30),
      ParamAngleZ: clamp(Number(p.ParamAngleZ ?? p.headRotDeg ?? 0) || 0, -30, 30),
      ParamEyeLOpen: clamp(Number(p.ParamEyeLOpen ?? (1 - (p.blinkMix || 0))) || 0, 0, 1),
      ParamEyeROpen: clamp(Number(p.ParamEyeROpen ?? (1 - (p.blinkMix || 0))) || 0, 0, 1),
      ParamEyeBallX: clamp(Number(p.ParamEyeBallX ?? p.lookX ?? 0) || 0, -1, 1),
      ParamEyeBallY: clamp(Number(p.ParamEyeBallY ?? p.lookY ?? 0) || 0, -1, 1),
      ParamBrowLY: clamp(Number(p.ParamBrowLY ?? p.browY ?? 0) || 0, -1, 1),
      ParamBrowRY: clamp(Number(p.ParamBrowRY ?? p.browY ?? 0) || 0, -1, 1),
      ParamMouthOpenY: clamp(Number(p.ParamMouthOpenY ?? p.mouthOpenY ?? 0) || 0, 0, 1),
      ParamMouthForm: clamp(Number(p.ParamMouthForm ?? p.mouthForm ?? 0) || 0, -1, 1),
      ParamCheek: clamp(Number(p.ParamCheek ?? p.blushMix ?? 0.35) || 0, 0, 1),
      ParamSmile: clamp(Number(p.ParamSmile ?? p.happyMix ?? 0) || 0, 0, 1),
      ParamBreath: clamp(Number(p.ParamBreath ?? 0.5) || 0, 0, 1),
      ParamBodyAngleX: clamp(Number(p.ParamBodyAngleX ?? 0) || 0, -10, 10),
      ParamBodyAngleY: clamp(Number(p.ParamBodyAngleY ?? 0) || 0, -10, 10),
      ParamBodyAngleZ: clamp(Number(p.ParamBodyAngleZ ?? 0) || 0, -10, 10),
      ParamSquashX: clamp(Number(p.ParamSquashX ?? p.squashX ?? 1) || 1, 0.75, 1.35),
      ParamSquashY: clamp(Number(p.ParamSquashY ?? p.squashY ?? 1) || 1, 0.75, 1.35),
      ParamHairFront: clamp(Number(p.ParamHairFront ?? 0) || 0, -1, 1),
      ParamHairSide: clamp(Number(p.ParamHairSide ?? 0) || 0, -1, 1),
      ParamHairBack: clamp(Number(p.ParamHairBack ?? 0) || 0, -1, 1),
      ParamTailWag: clamp(Number(p.ParamTailWag ?? 0) || 0, -1, 1),
    };
  }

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
    let atlasSize = [2048, 1920];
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
      atlasSize = manifest.atlasSize || [2048, 1920];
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

    function computeHairWeightsForMeshes(img) {
      if (!img || typeof document === 'undefined') return;
      const w = Number(img.naturalWidth || img.width) || 0;
      const h = Number(img.naturalHeight || img.height) || 0;
      if (w <= 0 || h <= 0) return;
      let pixels = null;
      try {
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const octx = off.getContext('2d');
        if (!octx) return;
        octx.drawImage(img, 0, 0, w, h);
        pixels = octx.getImageData(0, 0, w, h).data;
      } catch {
        return;
      }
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
      }
    }

    let gl = null;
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
    let ctx2d = null;
    let moc3Adapter = null;

    function initWebGL() {
      try {
        const glOpts = {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          stencil: true,
          preserveDrawingBuffer: true,
        };
        const gl2 = canvas.getContext('webgl2', glOpts);
        if (gl2) {
          gl = gl2;
          rendererType = 'webgl2';
        } else {
          gl = canvas.getContext('webgl', glOpts) || canvas.getContext('experimental-webgl', glOpts);
          if (!gl) return false;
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
      } catch {
        gl = null;
        return false;
      }
    }

    if (!initWebGL()) {
      ctx2d = canvas.getContext('2d');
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
      if (gl) {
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

    function computeDeformedState(timeSec, dt, reduceMotion) {
      const p = rigState.externalParams
        ? { ...rigState.externalParams, t: rigState.externalParams.t ?? timeSec, reduceMotion: Boolean(reduceMotion || rigState.externalParams.reduceMotion) }
        : buildInternalParams(timeSec, dt, reduceMotion);

      const t = Number(p.t) || 0;
      const rm = Boolean(p.reduceMotion);
      const compactPerch = Boolean(p.compactPerch);
      const simplifyProps = Boolean(p.simplifyProps);
      const hideDeskProps = compactPerch || simplifyProps;
      const lookX = clamp(Number(p.lookX ?? p.ParamEyeBallX ?? 0) || 0, -1.2, 1.2);
      const lookY = clamp(Number(p.lookY ?? p.ParamEyeBallY ?? 0) || 0, -1.2, 1.2);
      const hasHybridV6 = Boolean(
        isHybridV6Manifest(manifest) ||
        (meshes.head_base && !meshes.sclera_L && !meshes.eye_lids_mask)
      );

      const angleX = clamp(Number(p.ParamAngleX ?? lookX * 14) || 0, hasHybridV6 ? -18 : -30, hasHybridV6 ? 18 : 30);
      const angleY = clamp(Number(p.ParamAngleY ?? -lookY * 10) || 0, hasHybridV6 ? -14 : -30, hasHybridV6 ? 14 : 30);
      const angleZ = clamp(Number(p.ParamAngleZ ?? p.headRotDeg ?? 0) || 0, hasHybridV6 ? -9.5 : -30, hasHybridV6 ? 9.5 : 30);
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
      const geom = manifest.geometry || {};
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

      const headPivot = pivots.head_base || [512, 408];
      const rawHeadRelX = p.headTx != null ? (Number(p.headTx) || 0) : lookX * 4.5;
      const rawHeadRelY = p.headTy != null ? (Number(p.headTy) || 0) : lookY * 2.6;
      const headTx = bodyTx + (hasHybridV6 ? clamp(rawHeadRelX, -7.5, 7.5) : rawHeadRelX);
      const headTy = bodyTy + (
        hasHybridV6
          ? clamp(rawHeadRelY + delayedHeadBreath * 0.9 + (Number(p.headpatNodY) || 0), -5.0, 7.0)
          : (rawHeadRelY + delayedHeadBreath * 1.15 + (Number(p.headpatNodY) || 0))
      );
      const dragVx = clamp(Number(p.dragVx) || 0, -2400, 2400);
      const dragVy = clamp(Number(p.dragVy) || 0, -2400, 2400);

      const squashX = clamp(Number(p.ParamSquashX ?? p.squashX ?? 1) || 1, 0.78, 1.32);
      const squashY = clamp(Number(p.ParamSquashY ?? p.squashY ?? 1) || 1, 0.78, 1.32);
      const squashAnchorY = compactPerch ? deskCutY : Number(geom.squashAnchorY ?? geom.squashBottomY ?? geom.deskCutY ?? 920);

      function applyBodyScaleAndSquash(x, y, mode) {
        let px = x;
        let py = y;
        if (mode === 'body' && Math.abs(bodyScale - 1) > 0.001) {
          px = hipAnchor[0] + (px - hipAnchor[0]) * bodyScale;
          py = hipAnchor[1] + (py - hipAnchor[1]) * bodyScale;
        } else if (mode === 'hair_back' && (Math.abs(headScale - 1) > 0.001 || Math.abs(bodyScale - 1) > 0.001)) {
          // Smoothly blend hair_back from headScale at neck top to bodyScale below shoulders to prevent horizontal hair tearing
          const blend = smoothStep(clamp((neckAnchor[1] + 55 - py) / 65, 0, 1));
          const sxH = neckAnchor[0] + (px - neckAnchor[0]) * headScale;
          const syH = neckAnchor[1] + (py - neckAnchor[1]) * headScale + neckShiftY;
          const sxB = hipAnchor[0] + (px - hipAnchor[0]) * bodyScale;
          const syB = hipAnchor[1] + (py - hipAnchor[1]) * bodyScale;
          px = lerp(sxB, sxH, blend);
          py = lerp(syB, syH, blend);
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
      if (!rigState.hairChains) {
        const hc = {};
        for (const sp of HAIR_CHAIN_SPECS) {
          hc[sp.name] = Array.from({ length: sp.n }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
        }
        rigState.hairChains = hc;
      }
      const typingMixForHair = clamp(Number(p.typingMix) || 0, 0, 1);
      const hairCalm = lerp(1.0, 0.34, typingMixForHair);
      const safeHairDt = clamp(Number(dt) || 0.016, 0, 0.04);
      const prevHP = rigState.prevHeadPose;
      let headVx = 0, headVy = 0, headVz = 0;
      if (prevHP && safeHairDt > 0.002) {
        headVx = clamp((headTx - prevHP.tx) / safeHairDt, -180, 180);
        headVy = clamp((headTy - prevHP.ty) / safeHairDt, -140, 140);
        headVz = clamp((headRot - prevHP.rot) / safeHairDt, -4.0, 4.0);
      }
      rigState.prevHeadPose = { tx: headTx, ty: headTy, rot: headRot };
      const hc = rigState.hairChains;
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
              const tgtX = clamp(parentX + driveX * prog * 0.62, -maxX, maxX);
              const tgtY = clamp(parentY + driveY * prog * 0.54, -maxY, maxY);
              nd.vx += ((tgtX - nd.x) * kNode - nd.vx * damp) * subDt;
              nd.vy += ((tgtY - nd.y) * kNode - nd.vy * damp) * subDt;
              nd.x = clamp(nd.x + nd.vx * subDt, -maxX, maxX);
              nd.y = clamp(nd.y + nd.vy * subDt, -maxY, maxY);
            }
          }
        }
      }
      function sampleChain(chain, u) {
        const n = chain.length;
        if (n === 1) return [chain[0].x * u, chain[0].y * u];
        const f = clamp(u, 0, 1) * (n - 1);
        const i0 = Math.min(n - 2, Math.floor(f));
        const frac = smoothStep(f - i0);
        return [lerp(chain[i0].x, chain[i0 + 1].x, frac), lerp(chain[i0].y, chain[i0 + 1].y, frac)];
      }
      const eyeCyHair = (eyeL[1] + eyeR[1]) * 0.5;
      const eyeSpanHair = Math.max(40, Math.abs(eyeR[0] - eyeL[0]));
      const faceMidXHair = (eyeL[0] + eyeR[0]) * 0.5;
      // Continuous shared world-space flowL/flowR + lockL/lockR wave field (soft-saturated for zero triangle flips)
      function evalFlowHairOffset(bx, by) {
        const sideMix = smoothStep(clamp((bx - (faceMidXHair - 36)) / 72, 0, 1));
        const uFlow = clamp((by - (neckAnchor[1] - 46)) / 340, 0, 1);
        const flowGain = 0.14 + 0.76 * Math.pow(uFlow, 1.15);
        const [flx, fly] = sampleChain(hc.flowL, uFlow);
        const [frx, fry] = sampleChain(hc.flowR, uFlow);
        let dx = lerp(flx, frx, sideMix) * flowGain;
        let dy = lerp(fly, fry, sideMix) * flowGain;
        const uLock = clamp((by - (eyeCyHair + eyeSpanHair * 0.15)) / 240, 0, 1);
        if (uLock > 0.01) {
          const distFromMid = Math.abs(bx - faceMidXHair);
          const lockBand = smoothStep(clamp((distFromMid - eyeSpanHair * 0.48) / 28, 0, 1)) * (1 - smoothStep(clamp((distFromMid - eyeSpanHair * 1.48) / 38, 0, 1)));
          if (lockBand > 0.01) {
            const [llx, lly] = sampleChain(hc.lockL, uLock);
            const [lrx, lry] = sampleChain(hc.lockR, uLock);
            const lockGain = lockBand * (0.20 + 0.65 * Math.pow(uLock, 1.12)) * 0.42;
            dx += lerp(llx, lrx, sideMix) * lockGain;
            dy += lerp(lly, lry, sideMix) * lockGain;
          }
        }
        return [9.5 * Math.tanh(dx / 9.5), 5.0 * Math.tanh(dy / 5.0)];
      }
      function evalHeadTopHairOffset(bx, by) {
        let dx = 0, dy = 0;
        const bangsBand = 1 - smoothStep(clamp((by - (eyeCyHair - 6)) / 26, 0, 1));
        if (bangsBand > 0.01) {
          const uB = clamp((by - (eyeCyHair - eyeSpanHair * 1.15)) / Math.max(24, eyeSpanHair * 1.15), 0, 1);
          const nx = clamp((bx - faceMidXHair) / Math.max(24, eyeSpanHair * 0.75), -1.2, 1.2);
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
        const bunBand = 1 - smoothStep(clamp((by - (eyeCyHair + eyeSpanHair * 0.25)) / 36, 0, 1));
        if (bunBand > 0.01) {
          const distM = Math.abs(bx - faceMidXHair);
          const outer = smoothStep(clamp((distM - eyeSpanHair * 0.85) / 34, 0, 1)) * bunBand;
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
        const headBlend = hasHybridV6 ? smoothStep(clamp((neckAnchor[1] + 40 - y) / 60, 0, 1)) : 1;
        const nx = (x - faceCenter[0]) / 185;
        const ny = (y - faceCenter[1]) / 175;
        const r2 = Math.min(0.85, nx * nx * 0.55 + ny * ny * 0.55);
        const sphereZ = Math.sqrt(Math.max(0.05, 1 - r2)) * 0.16;
        const relZ = z - 0.24;
        const relYaw = yaw * headBlend;
        const relPitch = pitch * headBlend;
        const paraX = relYaw * (28.0 * relZ + 13.0 * sphereZ);
        const paraY = relPitch * (20.0 * relZ + 9.0 * sphereZ);
        const foreshortenX = 1 - Math.abs(relYaw) * 0.055 * (1 + (relYaw >= 0 ? nx : -nx) * 0.65);
        const foreshortenY = 1 - Math.abs(relPitch) * 0.038;

        const sx = faceCenter[0] + (x - faceCenter[0]) * foreshortenX + paraX;
        const sy = faceCenter[1] + (y - faceCenter[1]) * foreshortenY + paraY;
        const hAng = headRot * headBlend;
        const cH = Math.cos(hAng), sH = Math.sin(hAng);
        const dx = sx - headPivot[0];
        const dy = sy - headPivot[1];
        const effTx = lerp(bodyTx, headTx, headBlend);
        const effTy = lerp(bodyTy, headTy, headBlend);
        const rx = headPivot[0] + dx * cH - dy * sH + effTx;
        const ry = headPivot[1] + dx * sH + dy * cH + effTy;
        const [hpx, hpy] = applyBodyScaleAndSquash(rx, ry, 'head');
        if (!hasHybridV6 || headBlend >= 0.999) return [hpx, hpy];
        const [bpx, bpy] = applyBodyScaleAndSquash(rx, ry, 'body');
        return [lerp(bpx, hpx, headBlend), lerp(bpy, hpy, headBlend)];
      }

      // 0. Chair backrest (omitted in compactPerch or small-scale simplifyProps; keep native 1.0x width so armrests align cleanly)
      if (!hideDeskProps && meshes.chair_back) {
        const m = meshes.chair_back;
        const chairMidY = (pivots.chair_back && pivots.chair_back[1]) ? pivots.chair_back[1] + 90 : 550;
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const u = clamp((chairMidY - y) / 480, 0, 1);
          m.curPos[i * 2] = x - lookX * 1.5 * u + chairBouncePos * 0.22 * u;
          m.curPos[i * 2 + 1] = y - lookY * 0.8 * u + breathWave * 0.45 * u + chairBouncePos * 0.6;
        }
      }

      // 1. 5-Node Chain-Spring Curved Tail Mesh
      if (meshes.tail) {
        const m = meshes.tail;
        const tailFreq = p.happyMix > 0.5 ? 5.2 : 2.1;
        const tailAmp = p.happyMix > 0.5 ? 16.0 : 9.5;
        const chain = normalizeTailChain(p.tailChain, tailAmp, tailFreq, t, rm);
        const proj = m.spineProj;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const pr = proj ? proj[i] : { s: 0.5, sx: bx, sy: by };
          const sIdx = clamp(pr.s * 4, 0, 3.999);
          const k = Math.floor(sIdx);
          const f = smoothStep(sIdx - k);
          const n0 = chain[k] || { ang: 0, dx: 0, dy: 0 };
          const n1 = chain[Math.min(4, k + 1)] || n0;
          const rootWeight = Math.pow(clamp(pr.s, 0, 1), 1.45);
          const offX = (lerp(n0.dx, n1.dx, f) - dragVx * 0.008 * pr.s) * rootWeight;
          const offY = (lerp(n0.dy, n1.dy, f) - dragVy * 0.006 * pr.s) * rootWeight;
          const ang = lerp(n0.ang, n1.ang, f) * rootWeight;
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
      if (meshes.hair_back) {
        const m = meshes.hair_back;
        const hbSpring = Number(p.hairBackSpring) || 0;
        const hbDepth = layerDepths.hair_back ?? -0.18;
        const yRoot = hasHybridV6 ? 415 : 220;
        const ySpan = hasHybridV6 ? 265 : 420;
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const u = clamp((y - yRoot) / ySpan, 0, 1);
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
      if (meshes.torso_body) {
        const m = meshes.torso_body;
        const chestCx = torsoChestCenter ? torsoChestCenter[0] : 512;
        const chestCy = torsoChestCenter ? torsoChestCenter[1] : 560;
        const pinStartY = geom.deskCutY != null ? Number(geom.deskCutY) - 45 : 680;
        const bellySq = clamp(Number(p.bellySquish) || 0, -0.09, 0.09);
        for (let i = 0; i < m.vxCount; i++) {
          const x = m.basePos[i * 2];
          const y = m.basePos[i * 2 + 1];
          const chestW = Math.exp(-((y - (chestCy - 20)) * (y - (chestCy - 20))) / (2 * 95 * 95));
          const shW = clamp((chestCy + 60 - y) / 220, 0, 1);
          const sx = 1 + breathWave * 0.012 * chestW + bellySq * (1 - shW * 0.4);
          const sy = 1 + breathWave * 0.008 * chestW - bellySq * 0.85;
          const upperPin = y > pinStartY ? clamp((pinStartY + 140 - y) / 140, 0, 1) : 1;
          let wx = chestCx + (x - chestCx) * sx + bodyTx * upperPin;
          let wy = chestCy + (y - chestCy) * sy + bodyTy * upperPin + shoulderLiftY * shW * 0.65;
          if (hasHybridV6 && m.hairWeight && m.hairWeight[i] > 0.01) {
            const hw = m.hairWeight[i];
            const [hdx, hdy] = evalFlowHairOffset(x, y);
            wx = lerp(wx, x + bodyTx + hdx, hw);
            wy = lerp(wy, y + bodyTy + hdy, hw);
          }
          const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
          m.curPos[i * 2] = fx;
          m.curPos[i * 2 + 1] = fy;
        }
      }

      // 4. Head base, expr_* (v6), blush, sclera, legacy lids/blink/happy share Z-depth head warp
      const rawOpenLPre = clamp(Number(p.ParamEyeLOpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const rawOpenRPre = clamp(Number(p.ParamEyeROpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const blinkMixVal = clamp(Number(p.blinkMix ?? (1 - Math.min(rawOpenLPre, rawOpenRPre))) || 0, 0, 1);
      const winkRVal = clamp(Number(p.winkR) || 0, 0, 1);
      const eyeBandBlinkActive = hasHybridV6 && !meshes.expr_blink && (blinkMixVal > 0.05 || winkRVal > 0.05);

      const simpleHeadLayers = ['head_base', ...EXPR_LAYERS, 'blush', 'sclera_L', 'sclera_R', 'eye_lids_mask', 'eyes_blink', 'face_happy'];
      for (const layerName of simpleHeadLayers) {
        const m = meshes[layerName];
        if (!m) continue;
        const z = layerDepths[layerName] ?? 0.24;
        for (let i = 0; i < m.vxCount; i++) {
          let bx = m.basePos[i * 2];
          let by = m.basePos[i * 2 + 1];
          if (layerName === 'head_base' && eyeBandBlinkActive) {
            for (const [side, closeAmt] of [['L', blinkMixVal], ['R', Math.max(blinkMixVal, winkRVal)]]) {
              if (closeAmt <= 0.05) continue;
              const ap = eyeAperture[side];
              if (!ap) continue;
              const wx = Math.exp(-((bx - ap.cx) * (bx - ap.cx)) / (2 * Math.pow(Math.max(12, ap.rx * 1.15), 2)));
              const wy = Math.exp(-((by - ap.cy) * (by - ap.cy)) / (2 * 16 * 16));
              const comp = clamp(closeAmt, 0, 1) * 0.55 * wx * wy;
              by = lerp(by, ap.cy, comp);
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
      const irisDx = clamp(Number(p.ParamEyeBallX ?? lookX) || 0, -1, 1) * irisTravel.maxX;
      const irisDy = clamp(Number(p.ParamEyeBallY ?? lookY) || 0, -1, 1) * irisTravel.maxY;
      for (const layerName of ['eye_iris_L', 'eye_iris_R', 'eye_highlight_L', 'eye_highlight_R']) {
        const m = meshes[layerName];
        if (!m) continue;
        const z = layerDepths[layerName] ?? 0.27;
        const hlFactor = layerName.startsWith('eye_highlight') ? 1.15 : 1.0;
        for (let i = 0; i < m.vxCount; i++) {
          const [wx, wy] = warpHeadPoint(m.basePos[i * 2] + irisDx * hlFactor, m.basePos[i * 2 + 1] + irisDy * hlFactor, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 6. Upper & lower eyelids deformed dynamically by ParamEyeLOpen / ParamEyeROpen
      const rawOpenL = clamp(Number(p.ParamEyeLOpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const rawOpenR = clamp(Number(p.ParamEyeROpen ?? (1 - (Number(p.blinkMix) || 0))), 0, 1);
      const happyMix = clamp(Number(p.happyMix ?? p.ParamSmile ?? 0) || 0, 0, 1);
      const squintMix = clamp(Number(p.squintMix) || 0, 0, 1);
      const openL = clamp(rawOpenL * (1 - happyMix * 0.85), 0, 1);
      const openR = clamp(rawOpenR * (1 - happyMix * 0.85), 0, 1);

      for (const [side, openVal] of [['L', openL], ['R', openR]]) {
        const closeVal = 1 - openVal;
        const ap = eyeAperture[side] || (side === 'L' ? { cx: 453.5, cy: 328.2, rx: 24.5, ry: 21.5 } : { cx: 568.5, cy: 328.2, rx: 24.5, ry: 21.5 });
        const upperM = meshes[`eyelid_upper_${side}`];
        if (upperM) {
          const z = layerDepths[`eyelid_upper_${side}`] ?? 0.29;
          const oy0 = upperM.orig[1], oh0 = upperM.orig[3];
          for (let i = 0; i < upperM.vxCount; i++) {
            const bx = upperM.basePos[i * 2];
            const by = upperM.basePos[i * 2 + 1];
            const rowU = clamp((by - oy0) / Math.max(1, oh0), 0, 1);
            const drop = 34.0 * closeVal * (0.25 + 0.75 * rowU) + squintMix * 4.5;
            const archFlatten = closeVal * (1 - Math.min(1, Math.abs(bx - ap.cx) / Math.max(8, ap.rx))) * 3.5;
            const [wx, wy] = warpHeadPoint(bx, by + drop + archFlatten, z);
            upperM.curPos[i * 2] = wx;
            upperM.curPos[i * 2 + 1] = wy;
          }
        }
        const lowerM = meshes[`eyelid_lower_${side}`];
        if (lowerM) {
          const z = layerDepths[`eyelid_lower_${side}`] ?? 0.29;
          const oy0 = lowerM.orig[1], oh0 = lowerM.orig[3];
          for (let i = 0; i < lowerM.vxCount; i++) {
            const bx = lowerM.basePos[i * 2];
            const by = lowerM.basePos[i * 2 + 1];
            const rowU = clamp((oy0 + oh0 - by) / Math.max(1, oh0), 0, 1);
            const lift = -9.0 * closeVal * (0.35 + 0.65 * rowU) - squintMix * 3.0;
            const [wx, wy] = warpHeadPoint(bx, by + lift, z);
            lowerM.curPos[i * 2] = wx;
            lowerM.curPos[i * 2 + 1] = wy;
          }
        }
      }

      // 7. Brows deformed by ParamBrowLY / ParamBrowRY
      const browLY = clamp(Number(p.ParamBrowLY ?? p.browY ?? 0) || 0, -1, 1);
      const browRY = clamp(Number(p.ParamBrowRY ?? p.browY ?? 0) || 0, -1, 1);
      for (const [bName, bVal, sgn] of [['brow_L', browLY, -1], ['brow_R', browRY, 1]]) {
        const m = meshes[bName];
        if (!m) continue;
        const z = layerDepths[bName] ?? 0.31;
        const pv = pivots[bName] || [bName === 'brow_L' ? 452 : 570, 286];
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const innerT = clamp((bx - pv[0]) / 28, -1, 1) * sgn;
          const lift = -bVal * 7.0 + squintMix * 3.5 - innerT * (bVal * 2.2 - squintMix * 2.0);
          const [wx, wy] = warpHeadPoint(bx, by + lift, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 8. 5-Viseme Mouth deformed gently by ParamMouthOpenY & ParamMouthForm
      const mouthOpenY = clamp(Number(p.ParamMouthOpenY ?? p.mouthOpenY ?? 0) || 0, 0, 1);
      const mouthForm = clamp(Number(p.ParamMouthForm ?? p.mouthForm ?? 0) || 0, -1, 1);
      for (const mName of MOUTH_VISEMES) {
        const m = meshes[mName];
        if (!m) continue;
        const z = layerDepths[mName] ?? 0.3;
        const pv = pivots[mName] || [511.5, 385.0];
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
        const m = meshes[layerName];
        if (!m) continue;
        const z = layerDepths[layerName] ?? 0.22;
        const pv = pivots[layerName] || [512, 165];
        const [wpvX, wpvY] = warpHeadPoint(pv[0], pv[1], z);
        const rad = (deg * Math.PI) / 180;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = clamp((pv[1] - by) / 96, 0, 1);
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
      if (meshes.hair_bangs_front) {
        const m = meshes.hair_bangs_front;
        const z = layerDepths.hair_bangs_front ?? 0.42;
        const hfSpring = Number(p.hairFrontSpring) || 0;
        const pvY = (pivots.hair_bangs_front && pivots.hair_bangs_front[1]) || 175;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const u = clamp((by - pvY) / 195, 0, 1);
          const sway = (hfSpring - dragVx * 0.006) * Math.pow(u, 1.35);
          const [wx, wy] = warpHeadPoint(bx + sway, by - dragVy * 0.004 * u, z);
          m.curPos[i * 2] = wx;
          m.curPos[i * 2 + 1] = wy;
        }
      }

      // 11. Ahoge (crown locked + 3-node coupled spring chain + drag whip)
      if (meshes.ahoge) {
        const m = meshes.ahoge;
        const z = layerDepths.ahoge ?? 0.45;
        const pv = pivots.ahoge || [506, 106];
        const ahPos = Number(p.ahogeSpring) || 0;
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = clamp((pv[1] - by) / 68, 0, 1);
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
        const m = meshes[layerName];
        if (!m) continue;
        const z = layerDepths[layerName] ?? 0.34;
        const pv = pivots[pivotKey] || [500, 345];
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const [wx, wy] = warpHeadPoint(bx, by, z);
          const u = clamp((by - pv[1]) / 260, 0, 1);
          const [bwx, bwy] = applyBodyScaleAndSquash(bx + bodyTx, by + bodyTy, 'body');
          m.curPos[i * 2] = lerp(wx, bwx, u * 0.45) + (springVal - dragVx * 0.01) * Math.pow(u, 1.45);
          m.curPos[i * 2 + 1] = lerp(wy, bwy, u * 0.45) - dragVy * 0.006 * u;
        }
      }

      // 13. Keyboard tray (omitted in compactPerch or small-scale simplifyProps)
      const kbDrop = (rm || hideDeskProps) ? 0 : tapEnergy * 1.65;
      if (!hideDeskProps && meshes.keyboard_fg) {
        const m = meshes.keyboard_fg;
        const kbPinStart = geom.deskCutY != null ? Number(geom.deskCutY) + 20 : 770;
        for (let i = 0; i < m.vxCount; i++) {
          const by = m.basePos[i * 2 + 1];
          const trayPin = by > kbPinStart ? clamp((1000 - by) / Math.max(80, 1000 - kbPinStart), 0, 1) : 1;
          m.curPos[i * 2] = m.basePos[i * 2];
          m.curPos[i * 2 + 1] = by + kbDrop * trayPin;
        }
      }

      // 13b. v6 Star-topology pose_* overlays + C1-smooth 2-bone sleeve IK skinning
      const has3Joint = !hasHybridV6 && Boolean(meshes.upper_arm_L && meshes.forearm_L && meshes.hand_L && meshes.upper_arm_R && meshes.forearm_R && meshes.hand_R);
      const armsSpec = p.arms || {};
      const armJoints = { L: null, R: null };
      const v6SleeveJoints = { L: null, R: null };
      rigState.lastBodyXform = { bodyScale, hipAnchor, entX, entY, entTiltRad, squashX, squashY, squashAnchorY };

      function wrapRad(r) {
        let x = (r + Math.PI) % (2 * Math.PI);
        if (x < 0) x += 2 * Math.PI;
        return x - Math.PI;
      }

      if (hasHybridV6) {
        const chestCx = torsoChestCenter ? torsoChestCenter[0] : 512;
        const chestCy = torsoChestCenter ? torsoChestCenter[1] : 560;
        const dualReachMix = clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0), 0, 1);
        const mouseGrabMix = clamp(Number(p.mouseGrabMix) || 0, 0, 1);
        const leftTypingBusy = Boolean(p.leftTypingBusy);
        const mouseWaveDx = clamp(Number(p.mouseWaveDx) || 0, -28, 30);
        const mouseWaveDy = clamp(Number(p.mouseWaveDy) || 0, -14, 14);
        const mouseWaveTilt = clamp(Number(p.mouseWaveTilt) || 0, -0.14, 0.14);
        const mouseClickPulse = clamp(Number(p.mouseClickPulse) || 0, 0, 1);
        const curBx = p.cursorTargetBx != null ? Number(p.cursorTargetBx) : 512;
        const curBy = p.cursorTargetBy != null ? Number(p.cursorTargetBy) : 360;
        const grabCurl = clamp(Number(p.reachGrabCurl) || 0, 0, 1);
        const shYAvg = ((armKinematics.L?.shoulder?.[1] ?? 468) + (armKinematics.R?.shoulder?.[1] ?? 468)) * 0.5;
        const rWrist = armKinematics.R?.wrist || [644, 718];
        for (const poseName of POSE_LAYERS) {
          const m = meshes[poseName];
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
              const reachAng = clamp(-((curBx - 512) / 340) * 0.045, -0.048, 0.048) * dualReachMix;
              const wMouse = clamp(mouseGrabMix, 0, 1);
              // Negative angle rotates vector (dx=149, dy=316) rightward (~+-16px X, +-7.5px Y)
              const waveAng = clamp(-(mouseWaveDx / 24) * 0.052 + mouseWaveTilt * 0.18, -0.058, 0.058);
              grabDx = 0;
              grabDy = 0;
              grabAng = lerp(reachAng, waveAng, wMouse);
            } else {
              grabDx = (rm ? 0 : Math.sin(t * 1.85) * 1.0) * poseActiveMix;
              grabDy = (rm ? 0 : Math.sin(t * 2.4 + 0.6) * 1.6) * poseActiveMix;
            }
          }
          const cG = Math.cos(grabAng), sG = Math.sin(grabAng);
          for (let i = 0; i < m.vxCount; i++) {
            const x = m.basePos[i * 2];
            const y = m.basePos[i * 2 + 1];
            const hw = (!meshes.hair_back && m.hairWeight) ? m.hairWeight[i] : 0;
            const armW = 1 - hw;
            const chestW = Math.exp(-((y - (chestCy - 20)) * (y - (chestCy - 20))) / (2 * 95 * 95));
            const sx = 1 + breathWave * 0.012 * chestW * armW;
            const sy = 1 + breathWave * 0.008 * chestW * armW;
            const upperPin = y > deskCutY ? clamp((deskCutY + 110 - y) / 110, 0, 1) : 1;
            let wx = chestCx + (x - chestCx) * sx + bodyTx * upperPin;
            let wy = chestCy + (y - chestCy) * sy + bodyTy * upperPin + (isFists ? 0 : kbDrop * (1 - upperPin * 0.6) * armW);
            if (activeMouseGrab && armW > 0.01) {
              const shoulderPin = isRightGrab ? smoothStep(clamp((y - pinStartPoseY) / 140, 0, 1)) : smoothStep(clamp((y - pinStartPoseY) / 56, 0, 1));
              const wM = armW * shoulderPin;
              let dxG = grabDx;
              let dyG = grabDy;
              if (isRightGrab) {
                if (Math.abs(grabAng) > 1e-4) {
                  const pxG = x - grabPivotX, pyG = y - grabPivotY;
                  dxG += pxG * cG - pyG * sG - pxG;
                  dyG += pxG * sG + pyG * cG - pyG;
                }
                const clickDip = mouseClickPulse * 2.8 * smoothStep(clamp((y - 620) / 100, 0, 1));
                dyG += clickDip;
              }
              wx += dxG * wM;
              wy += dyG * wM;
            }
            if (hw > 0.01) {
              const [hdx, hdy] = evalFlowHairOffset(x, y);
              wx = lerp(wx, x + bodyTx + hdx, hw);
              wy = lerp(wy, y + bodyTy + hdy, hw);
            }
            const [fx, fy] = applyBodyScaleAndSquash(wx, wy, 'body');
            m.curPos[i * 2] = fx;
            m.curPos[i * 2 + 1] = fy;
          }
        }

        const midX = Number(pivots.torso_body?.[0] ?? geom.hipAnchor?.[0] ?? (BASE_W * 0.5));
        const isChibi = Boolean(manifest.skin === 'small-chibi' || (typeof manifest.rigRevision === 'string' && manifest.rigRevision.includes('chibi')));
        const typingPostureMix = clamp(Number(p.typingMix) || 0, 0, 1);

        function deformV6SleeveIK(sideKey, bendSign, spec) {
          const m = meshes[`idle_hand_${sideKey}`];
          const kin = armKinematics[sideKey] || armKinematics.L;
          if (!m || !kin) return;

          const sh0 = kin.shoulder;
          const el0 = kin.elbow;
          const wr0 = kin.wrist;
          const l1_rest = Math.max(20, Number(kin.upperArmLength) || Math.hypot(el0[0] - sh0[0], el0[1] - sh0[1]));
          const l2_rest = Math.max(20, Number(kin.forearmLength) || Math.hypot(wr0[0] - el0[0], wr0[1] - el0[1]));
          const l1_reach = Math.max(l1_rest, Number(kin.upperArmReach) || l1_rest);
          const l2_reach = Math.max(l2_rest, Number(kin.forearmReach) || l2_rest);
          const handLength = Math.max(12, Number(kin.handLength) || 48);

          const reachMix = clamp(Number(spec?.reachMix) || 0, 0, 1);
          const idleGestureEnv = clamp(Number(spec?.idleGestureEnv ?? p.idleGestureEnv) || 0, 0, 1);
          // Do NOT stretch upper/forearm lengths during typing or un-raised idle gestures; that shoves native hands below the keyboard.
          const reachBlend = clamp(reachMix, 0, 1);

          const defTarget = compactPerch ? [sideKey === 'L' ? 355 : 669, Math.min(710, deskCutY - 14)] : kin.idleTarget;
          const tx = spec && spec.targetX != null ? Number(spec.targetX) : defTarget[0];
          const ty = spec && spec.targetY != null ? Number(spec.targetY) : defTarget[1];

          const sideSign = sideKey === 'L' ? -1 : 1;
          const shNow = [
            sh0[0] + bodyTx + (tx - midX) * 0.04 * typingPostureMix,
            sh0[1] + bodyTy + shoulderLiftY + (isChibi ? 6.0 : 4.0) * typingPostureMix,
          ];
          const l1 = lerp(l1_rest, l1_reach, reachBlend);
          const l2 = lerp(l2_rest, l2_reach, reachBlend);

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

          const ik = solveTwoBoneIK(shNow, wristAim, l1, l2, bendSign);
          const elNow = ik.elbow;
          const wrNow = ik.wrist;

          const ang1 = Math.atan2(elNow[1] - shNow[1], elNow[0] - shNow[0]);
          const ang2 = Math.atan2(wrNow[1] - elNow[1], wrNow[0] - elNow[0]);
          let dAng1 = wrapRad(ang1 - baseAng1);
          let dAng2 = wrapRad(ang2 - baseAng2 - dAng1);
          // Keep draped v6 sleeves + hanging tassels from inverting while letting center keys (G/H/T/Y/B/N) reach visibly inward
          dAng1 = clamp(dAng1, -0.44, 0.44);
          dAng2 = clamp(dAng2, -0.48, 0.48);
          const totAng = dAng1 + dAng2;
          if (Math.abs(totAng) > 0.62) dAng2 = clamp(totAng, -0.62, 0.62) - dAng1;
          const tapP = clamp(Number(spec?.tapPulse) || 0, 0, 1);
          const centerReach = clamp(Number(sideKey === 'L' ? p.centerReachL : p.centerReachR) || 0, 0, 1);
          const keyDx = clamp(Number(sideKey === 'L' ? p.activeKeyDxL : p.activeKeyDxR) || 0, sideKey === 'L' ? -22 : -48, sideKey === 'L' ? 48 : 22);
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
            const wFore = smoothStep(clamp((s + band) / (2.0 * band), 0.0, 1.0));
            const uFore = clamp(((px0 - el0[0]) * u2x + (py0 - el0[1]) * u2y) / Math.max(1.0, l2_rest), 0.0, 1.15);

            const dx1 = px0 - sh0[0], dy1 = py0 - sh0[1];
            const upX = shNow[0] + dx1 * c1 - dy1 * s1;
            const upY = shNow[1] + dx1 * s1 + dy1 * c1;

            const dx2 = px0 - el0[0], dy2 = (py0 - el0[1]) * (1 + (tapScaleY - 1) * uFore);
            const foX = elNow[0] + dx2 * c2 - dy2 * s2 + u2CurX * (stretchL2 * uFore) + tapPushX * Math.pow(uFore, 0.72);
            const foY = elNow[1] + dx2 * s2 + dy2 * c2 + u2CurY * (stretchL2 * uFore) + tapPushY * Math.pow(uFore, 0.8);

            let wx = lerp(upX, foX, wFore);
            let wy = lerp(upY, foY, wFore);
            const hw = (!meshes.hair_back && m.hairWeight) ? m.hairWeight[i] : 0;
            if (hw > 0.01) {
              const [hdx, hdy] = evalFlowHairOffset(px0, py0);
              wx = lerp(wx, px0 + bodyTx + hdx, hw);
              wy = lerp(wy, py0 + bodyTy + hdy, hw);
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
            alpha: clamp(Number(spec?.alpha ?? 1), 0, 1),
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
      rigState.lastV6SleeveJoints = v6SleeveJoints;

      // 14. 3-Joint Articulated Arm FK/IK (with legacy fallback; disabled on v6)

      function deform3JointArm(sideKey, bendSign, spec) {
        const kin = armKinematics[sideKey] || armKinematics.L;
        const uM = meshes[`upper_arm_${sideKey}`];
        const fM = meshes[`forearm_${sideKey}`];
        const hM = meshes[`hand_${sideKey}`];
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
          const ik = solveTwoBoneIK(shNow, wristAim, l1, l2, bendSign);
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
          alpha: clamp(Number(spec?.alpha ?? 1), 0, 1) * (1 - clamp(Number(spec?.reachMix) || 0, 0, 1)),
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
      rigState.lastArmJoints = armJoints;

      function deformLegacyArm(layerName, isTap, pulse, sideSign, reachSpec) {
        const m = meshes[layerName];
        if (!m) return;
        const pv = pivots[layerName] || [sideSign < 0 ? 400 : 624, 526];
        const rotRad = reachSpec && reachSpec.reachDeg ? (reachSpec.reachDeg * Math.PI) / 180 : 0;
        const tx = Number(reachSpec?.tx) || 0;
        const ty = Number(reachSpec?.ty) || 0;
        const c = Math.cos(rotRad), s = Math.sin(rotRad);
        for (let i = 0; i < m.vxCount; i++) {
          const bx = m.basePos[i * 2];
          const by = m.basePos[i * 2 + 1];
          const u = clamp((by - 520) / 240, 0, 1);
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
        const cozyMixVal = clamp(Number(p.cozyMix) || 0, 0, 1);
        const typingMixVal = clamp(Number(p.typingMix) || 0, 0, 1);
        const blinkAmt = clamp(Math.max(blinkMixVal, winkRVal), 0, 1);
        let baseExpr = null;
        if (meshes.expr_happy_purr && happyMix > 0.15) {
          baseExpr = ['expr_happy_purr', happyMix];
        } else if (meshes.expr_sleepy && (ia === 'desk_doze' || scMode === 'night' || cozyMixVal > 0.45)) {
          baseExpr = ['expr_sleepy', ia === 'desk_doze' ? 1 : Math.max(cozyMixVal, 0.85)];
        } else if (meshes.expr_comfort && (scMode === 'comfort' || ia === 'sip_milk_tea' || ia === 'warm_paws')) {
          baseExpr = ['expr_comfort', 0.92];
        } else if (meshes.expr_curious && (ia === 'ear_radar' || ia === 'look_around' || ia === 'count_stars' || p.chaseActive)) {
          baseExpr = ['expr_curious', 0.92];
        } else if (meshes.expr_focus && (typingMixVal > 0.35 || scMode === 'academic')) {
          baseExpr = ['expr_focus', Math.max(typingMixVal, scMode === 'academic' ? 0.85 : 0)];
        }
        if (meshes.expr_blink && blinkAmt > 0.05) {
          if (baseExpr && blinkAmt < 0.95) activeExprs.push([baseExpr[0], baseExpr[1] * (1 - blinkAmt)]);
          activeExprs.push(['expr_blink', blinkAmt]);
        } else if (baseExpr) {
          activeExprs.push(baseExpr);
        }

        const cuteFistsMix = clamp(Number(p.cuteFistsMix) || 0, 0, 1);
        const dualReachMix = clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0), 0, 1);
        const mouseGrabMix = clamp(Number(p.mouseGrabMix) || 0, 0, 1);
        const leftTypingBusy = Boolean(p.leftTypingBusy);
        const leftPoseMix = leftTypingBusy ? 0 : Math.max(dualReachMix, mouseGrabMix * 0.92);
        const rightPoseMix = Math.max(dualReachMix, mouseGrabMix);
        if (compactPerch) {
          if (cuteFistsMix > 0.01 && meshes.pose_cute_fists) {
            const pm = meshes.pose_cute_fists;
            const hy = Number(hipAnchor[1]) || 745;
            const preCutY = hy + (deskCutY - hy) / Math.max(0.25, bodyScale);
            const frac = clamp((preCutY - pm.orig[1]) / Math.max(1, pm.orig[3]), 0, 1);
            const clipMaxV = (pm.atlas[1] + frac * pm.atlas[3]) / Math.max(1, atlasSize[1]);
            activePoses.push(['pose_cute_fists', cuteFistsMix, clipMaxV, [0, 0, BASE_W, deskCutY]]);
          }
        } else if (cuteFistsMix > 0.01 && meshes.pose_cute_fists) {
          activePoses.push(['pose_cute_fists', cuteFistsMix, 2.0, null]);
        } else if (leftPoseMix > 0.01 || rightPoseMix > 0.01) {
          if (leftPoseMix > 0.01 && meshes.pose_right_tap) activePoses.push(['pose_right_tap', leftPoseMix, 2.0, null]);
          if (rightPoseMix > 0.01 && meshes.pose_left_tap) activePoses.push(['pose_left_tap', rightPoseMix, 2.0, null]);
        }
      }

      const hybridOverlay = manifest && manifest.posePatchMode === 'hybrid-overlay';
      const replaceTorsoSet = new Set(Array.isArray(manifest?.poseReplaceTorso) ? manifest.poseReplaceTorso : ['pose_cute_fists']);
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
      const isChibiRig = Boolean(manifest.skin === 'small-chibi' || (typeof manifest.rigRevision === 'string' && manifest.rigRevision.includes('chibi')));
      const dualReachForMask = (!compactPerch && hasHybridV6 && !isChibiRig)
        ? clamp(Math.max(Number(armsSpec.left?.reachMix) || 0, Number(armsSpec.right?.reachMix) || 0, Number(p.reachMix) || 0, Number(p.mouseGrabMix) || 0), 0, 1)
        : 0;
      const cuteForMask = clamp(Number(p.cuteFistsMix) || 0, 0, 1);
      const useArmCurlMask = dualReachForMask > 0.01 && cuteForMask <= 0.01;
      // Preserve adult idle_hand_L/R outer hair curls + white shoulder ruffles (covers chair_back navy slabs) while crossfading lower sleeves.
      const idleCurlMaskL = useArmCurlMask ? clamp(hideIdleLA * 1.18, 0, 1) : 0;
      const idleCurlMaskR = useArmCurlMask ? clamp(hideIdleRA * 1.18, 0, 1) : 0;
      const mgFade = clamp(Number(p.mouseGrabMix) || 0, 0, 1);
      const idleHandLAlpha = useArmCurlMask ? 1.0 : (1.0 - smoothStep(clamp((hideIdleLA - 0.12) / 0.60, 0, 1)));
      // Fade idle_hand_R cleanly away when pose_left_tap grabs the mouse (zero double-forearm/elbow!)
      const idleHandRAlpha = (useArmCurlMask ? 1.0 : (1.0 - smoothStep(clamp((hideIdleRA - 0.12) / 0.60, 0, 1)))) * (1.0 - mgFade);
      // Fade torso_body baked outer sleeves whenever moving/pose sleeves replace them (eliminates double-elbow ghosting!)
      const activeDxL = Math.abs(Number(p.activeKeyDxL) || 0);
      const activeDxR = Math.abs(Number(p.activeKeyDxR) || 0);
      const torsoFadeL = hasHybridV6 && !compactPerch
        ? clamp(Math.max(hideIdleLA, Number(p.leftTapPulse) || 0, activeDxL > 8 ? (activeDxL - 8) / 20 : 0), 0, 1)
        : 0;
      const torsoFadeR = hasHybridV6 && !compactPerch
        ? clamp(Math.max(hideIdleRA, Number(p.mouseGrabMix) || 0, Number(p.rightTapPulse) || 0, activeDxR > 8 ? (activeDxR - 8) / 20 : 0), 0, 1)
        : 0;

      // Compute viseme weights
      const activeViseme = MOUTH_VISEMES.includes(p.mouthViseme)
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
        hasV5Face: !hasHybridV6 && Boolean(meshes.sclera_L && meshes.eyelid_upper_L && meshes.hair_bangs_front),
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
        blinkMix: clamp(Number(p.blinkMix ?? (1 - Math.min(rawOpenL, rawOpenR))) || 0, 0, 1),
        happyMix,
        blushMix: clamp(Number(p.ParamCheek ?? p.blushMix ?? 0.35) || 0, 0, 1),
        activeViseme,
        mouthOpenY,
        isSpeaking: Boolean(p.isSpeaking || (activeViseme !== 'mouth_closed' && mouthOpenY > 0.05)),
        leftDown: Boolean(p.leftDown),
        rightDown: Boolean(p.rightDown),
        leftArmMix: clamp(Number(armsSpec.left?.tapMix ?? (p.leftDown ? 1 : 0)) || 0, 0, 1),
        rightArmMix: clamp(Number(armsSpec.right?.tapMix ?? (p.rightDown ? 1 : 0)) || 0, 0, 1),
        leftReachMix: clamp(Number(armsSpec.left?.reachMix) || 0, 0, 1),
        rightReachMix: clamp(Number(armsSpec.right?.reachMix) || 0, 0, 1),
        leftAlpha: clamp(Number(armsSpec.left?.alpha ?? 1), 0, 1),
        rightAlpha: clamp(Number(armsSpec.right?.alpha ?? 1), 0, 1),
        headpatActive: Boolean(p.headpatActive),
        catAlpha: clamp(Number(p.catAlpha ?? 1), 0, 1),
        showOrbitStars: p.showOrbitStars !== false,
        warpHeadPoint,
        eyeAperture,
        squintMix,
      };
      rigState.lastFrame = frame;
      return frame;
    }

    function buildEyeStencilVerts(side, openVal, squintMix, warpFn) {
      const ap = eyeAperture[side] || { cx: side === 'L' ? 453.5 : 568.5, cy: 328.2, rx: 24.5, ry: 21.5 };
      const closeVal = clamp(1 - clamp(openVal, 0, 1), 0, 1);
      const sq = clamp(squintMix || 0, 0, 1);
      const openScale = Math.max(0.02, 1.0 - Math.pow(closeVal, 0.85) * 0.98) * (1.0 - sq * 0.28);
      const cy = ap.cy + closeVal * 3.5;
      const ry = Math.max(0.5, ap.ry * 1.03 * openScale);
      const rx = ap.rx * 1.04;
      const segs = 20;
      const verts = new Float32Array((segs + 2) * 2);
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
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.STENCIL_TEST);

      const cam = getCameraProjection();

      function setupTexPass() {
        gl.useProgram(texProg);
        gl.uniform4f(texLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        gl.uniform1i(texLocs.uTex, 0);
        gl.uniform1f(texLocs.uClipMaxV, 2.0);
        if (texLocs.uClipMaxY) gl.uniform1f(texLocs.uClipMaxY, 9999.0);
        if (texLocs.uArmMask) gl.uniform4f(texLocs.uArmMask, 0, 0, 0, 0);
      }

      function drawLayer(name, opacity, clipMaxV = 2.0, clipMaxY = 9999.0, armMaskStrength = 0, armMaskIsLeft = 0, armMaskMode = 0) {
        if (opacity <= 0.005) return;
        const m = meshes[name];
        if (!m) return;
        gl.uniform1f(texLocs.uOp, opacity * frame.catAlpha);
        gl.uniform1f(texLocs.uClipMaxV, clipMaxV);
        if (texLocs.uClipMaxY) gl.uniform1f(texLocs.uClipMaxY, clipMaxY);
        if (texLocs.uArmMask) {
          gl.uniform4f(texLocs.uArmMask, armMaskStrength, armMaskIsLeft, armMaskMode, 0);
          if ((armMaskStrength > 0.001 || (armMaskMode > 1.5 && armMaskIsLeft > 0.001)) && texLocs.uOrig && texLocs.uUvRect) {
            const [ox, oy, ow, oh] = m.orig;
            const [ax, ay, aw, ah] = m.atlas;
            const [AW, AH] = atlasSize;
            gl.uniform4f(texLocs.uOrig, ox, oy, ow, oh);
            gl.uniform4f(texLocs.uUvRect, ax / Math.max(1, AW), ay / Math.max(1, AH), aw / Math.max(1, AW), ah / Math.max(1, AH));
          }
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, m.glPosBuf);
        gl.bufferData(gl.ARRAY_BUFFER, m.curPos, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(texLocs.aPos);
        gl.vertexAttribPointer(texLocs.aPos, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, m.glUvBuf);
        gl.enableVertexAttribArray(texLocs.aUv);
        gl.vertexAttribPointer(texLocs.aUv, 2, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.glIdxBuf);
        gl.drawElements(gl.TRIANGLES, m.indices.length, gl.UNSIGNED_SHORT, 0);
      }

      function drawStencilEye(side, refVal, openVal, eyeFadeAlpha) {
        if (eyeFadeAlpha <= 0.01) return;
        if (hasStencil && openVal > 0.02) {
          const verts = buildEyeStencilVerts(side, openVal, frame.squintMix, frame.warpHeadPoint);
          gl.enable(gl.STENCIL_TEST);
          gl.colorMask(false, false, false, false);
          gl.stencilMask(0xFF);
          gl.stencilFunc(gl.ALWAYS, refVal, 0xFF);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);

          gl.useProgram(maskProg);
          gl.uniform4f(maskLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
          gl.bindBuffer(gl.ARRAY_BUFFER, maskBuf);
          gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
          gl.enableVertexAttribArray(maskLocs.aPos);
          gl.vertexAttribPointer(maskLocs.aPos, 2, gl.FLOAT, false, 0, 0);
          gl.drawArrays(gl.TRIANGLE_FAN, 0, verts.length / 2);

          gl.colorMask(true, true, true, true);
          gl.stencilMask(0x00);
          gl.stencilFunc(gl.EQUAL, refVal, 0xFF);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);

          setupTexPass();
          drawLayer(`sclera_${side}`, eyeFadeAlpha);
          drawLayer(`eye_iris_${side}`, eyeFadeAlpha);
          drawLayer(`eye_highlight_${side}`, eyeFadeAlpha);
          gl.disable(gl.STENCIL_TEST);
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
        const m = meshes[layerName];
        const hy = frame.hipAnchorY ?? 745;
        const bs = Math.max(0.25, frame.bodyScale ?? 1);
        const preCutY = hy + (cutY - hy) / bs;
        if (!m || m.orig[1] + m.orig[3] <= preCutY) return 2.0;
        if (m.orig[1] >= preCutY) return -1.0;
        const frac = clamp((preCutY - m.orig[1]) / Math.max(1, m.orig[3]), 0, 1);
        return (m.atlas[1] + frac * m.atlas[3]) / Math.max(1, atlasSize[1]);
      }

      setupTexPass();
      if (frame.hasHybridV6) {
        const perchClipY = frame.compactPerch ? frame.deskCutY : 9999.0;
        const tailClipV = frame.compactPerch ? clipMaxVForCutY('tail', frame.deskCutY) : 2.0;
        const torsoClipV = frame.compactPerch ? clipMaxVForCutY('torso_body', frame.deskCutY) : 2.0;
        drawLayer('tail', 1, tailClipV, perchClipY);
        if (!frame.hideDeskProps && deskTableTex && deskPosBuf && deskUvBuf && deskIdxBuf) {
          gl.bindTexture(gl.TEXTURE_2D, deskTableTex);
          gl.uniform1f(texLocs.uOp, frame.catAlpha);
          gl.uniform1f(texLocs.uClipMaxV, 2.0);
          if (texLocs.uClipMaxY) gl.uniform1f(texLocs.uClipMaxY, 9999.0);
          gl.bindBuffer(gl.ARRAY_BUFFER, deskPosBuf);
          gl.enableVertexAttribArray(texLocs.aPos);
          gl.vertexAttribPointer(texLocs.aPos, 2, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, deskUvBuf);
          gl.enableVertexAttribArray(texLocs.aUv);
          gl.vertexAttribPointer(texLocs.aUv, 2, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, deskIdxBuf);
          gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
          gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        }
        if (!frame.hideDeskProps) drawLayer('chair_back', 1);
        if (meshes.hair_back) drawLayer('hair_back', 1);
        if (frame.torsoAlpha > 0.01) drawLayer('torso_body', frame.torsoAlpha, torsoClipV, perchClipY, frame.torsoFadeL || 0, frame.torsoFadeR || 0, 2.0);
        drawLayer('ear_left', 1);
        drawLayer('ear_right', 1);
        drawLayer('head_base', 1);
        for (const [exprName, exprAlpha] of frame.activeExprs) {
          drawLayer(exprName, exprAlpha);
        }
        drawLayer('ahoge', 1);
        if (!frame.hideDeskProps) drawLayer('keyboard_fg', 1);
        if (!frame.hideDeskProps && rigState.kbOverlayImage && kbOverlayTex && kbOverlayPosBuf && deskUvBuf && deskIdxBuf) {
          gl.bindTexture(gl.TEXTURE_2D, kbOverlayTex);
          gl.uniform1f(texLocs.uOp, frame.catAlpha);
          gl.uniform1f(texLocs.uClipMaxV, 2.0);
          if (texLocs.uClipMaxY) gl.uniform1f(texLocs.uClipMaxY, 9999.0);
          gl.bindBuffer(gl.ARRAY_BUFFER, kbOverlayPosBuf);
          gl.enableVertexAttribArray(texLocs.aPos);
          gl.vertexAttribPointer(texLocs.aPos, 2, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, deskUvBuf);
          gl.enableVertexAttribArray(texLocs.aUv);
          gl.vertexAttribPointer(texLocs.aUv, 2, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, deskIdxBuf);
          gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
          gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        }
        if (meshes.idle_hand_L && frame.idleHandLAlpha > 0.01) {
          const idleLClipV = frame.compactPerch ? clipMaxVForCutY('idle_hand_L', frame.deskCutY) : 2.0;
          drawLayer('idle_hand_L', frame.idleHandLAlpha, idleLClipV, perchClipY, frame.idleCurlMaskL || 0, 1);
        }
        if (meshes.idle_hand_R && frame.idleHandRAlpha > 0.01) {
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
          const eyeFade = clamp(1 - frame.happyMix, 0, 1);
          const symClosed = Math.max(frame.openL, frame.openR) < 0.28;
          const blinkOverlayA = symClosed ? clamp((0.28 - Math.max(frame.openL, frame.openR)) / 0.28, 0, 1) * eyeFade : 0;
          if (blinkOverlayA < 0.98) {
            drawStencilEye('L', 1, frame.openL, eyeFade * (1 - blinkOverlayA));
            drawStencilEye('R', 2, frame.openR, eyeFade * (1 - blinkOverlayA));
          }
          if (blinkOverlayA > 0.01 && meshes.eyes_blink) {
            drawLayer('eyes_blink', blinkOverlayA);
          }
          if (frame.happyMix > 0.01 && meshes.face_happy) {
            const fh = meshes.face_happy;
            const clipV = frame.isSpeaking
              ? (fh.atlas[1] + ((365 - fh.orig[1]) / fh.orig[3]) * fh.atlas[3]) / atlasSize[1]
              : 2.0;
            drawLayer('face_happy', frame.happyMix, clipV);
          }
          drawLayer('brow_L', 1);
          drawLayer('brow_R', 1);
          if (frame.isSpeaking || frame.happyMix < 0.55) {
            const mAlpha = frame.isSpeaking ? 1 : clamp(1 - frame.happyMix * 1.4, 0, 1);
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
            drawLayer(meshes.arm_left_reach ? 'arm_left_reach' : 'arm_left_idle', frame.leftReachMix * frame.leftAlpha);
          }
          if (!frame.useArticulatedHands && frame.rightReachMix > 0.01) {
            drawLayer(meshes.arm_right_reach ? 'arm_right_reach' : 'arm_right_idle', frame.rightReachMix * frame.rightAlpha);
          }
        } else {
          const lIdleA = (1 - frame.leftArmMix) * (1 - frame.leftReachMix) * frame.leftAlpha;
          const lTapA = frame.leftArmMix * (1 - frame.leftReachMix) * frame.leftAlpha;
          drawLayer('arm_left_idle', lIdleA + (meshes.arm_left_reach ? 0 : frame.leftReachMix * frame.leftAlpha));
          drawLayer('arm_left_tap', lTapA);
          if (meshes.arm_left_reach && frame.leftReachMix > 0.01) drawLayer('arm_left_reach', frame.leftReachMix * frame.leftAlpha);

          const rIdleA = (1 - frame.rightArmMix) * (1 - frame.rightReachMix) * frame.rightAlpha;
          const rTapA = frame.rightArmMix * (1 - frame.rightReachMix) * frame.rightAlpha;
          drawLayer('arm_right_idle', rIdleA + (meshes.arm_right_reach ? 0 : frame.rightReachMix * frame.rightAlpha));
          drawLayer('arm_right_tap', rTapA);
          if (meshes.arm_right_reach && frame.rightReachMix > 0.01) drawLayer('arm_right_reach', frame.rightReachMix * frame.rightAlpha);
        }
      }

      if (!frame.showOrbitStars && rigState.sparkles.length === 0 && !frame.headpatActive) return;

      const fxVerts = [];
      if (frame.showOrbitStars) {
        for (const s of sparkleAnchors.orbitStars || []) {
          const bob = frame.reduceMotion ? 0 : Math.sin(frame.t * s.speed + s.phase) * 7;
          const pulse = frame.reduceMotion ? 1 : 0.88 + 0.14 * Math.sin(frame.t * 2.4 + s.phase);
          pushStarTriangles(fxVerts, s.x, s.y + bob, s.r * pulse, 0.05 * Math.sin(frame.t + s.phase), s.pal, 0.9);
        }
      }

      if (frame.headpatActive && frame.showOrbitStars) {
        const hpCenter = sparkleAnchors.head || [512, 118];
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

      for (let i = rigState.sparkles.length - 1; i >= 0; i--) {
        const sp = rigState.sparkles[i];
        sp.age += dt;
        if (sp.age >= sp.dur) {
          rigState.sparkles.splice(i, 1);
          continue;
        }
        const p = sp.age / sp.dur;
        pushStarTriangles(fxVerts, sp.x + sp.vx * sp.age, sp.y + sp.vy * sp.age, sp.size * (1 - p * 0.35), sp.rot + p * 0.6, sp.palette, 1 - p * p);
      }

      if (fxVerts.length > 0) {
        gl.useProgram(fxProg);
        gl.uniform4f(fxLocs.uCam, cam.cx, cam.cy, cam.zoomX, cam.zoomY);
        gl.bindBuffer(gl.ARRAY_BUFFER, fxBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(fxVerts), gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(fxLocs.aPos);
        gl.vertexAttribPointer(fxLocs.aPos, 2, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(fxLocs.aCol);
        gl.vertexAttribPointer(fxLocs.aCol, 4, gl.FLOAT, false, 24, 8);
        gl.drawArrays(gl.TRIANGLES, 0, fxVerts.length / 6);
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
      if (!ctx2d || !rigState.atlasImage) return;
      const cam = getCameraProjection();
      ctx2d.save();
      ctx2d.clearRect(0, 0, canvas.width, canvas.height);
      ctx2d.translate(canvas.width * 0.5, canvas.height * 0.5);
      ctx2d.scale(canvas.width * cam.zoomX * 0.5, canvas.height * cam.zoomY * 0.5);
      ctx2d.translate(-cam.cx, -cam.cy);
      ctx2d.imageSmoothingEnabled = true;
      ctx2d.imageSmoothingQuality = 'high';

      function drawLayer2D(name, opacity, clipBox) {
        if (opacity <= 0.005) return;
        const m = meshes[name];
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

        ctx2d.save();
        ctx2d.globalAlpha *= clamp(opacity * frame.catAlpha, 0, 1);
        if (clipBox) {
          ctx2d.beginPath();
          ctx2d.rect(clipBox[0], clipBox[1], clipBox[2], clipBox[3]);
          ctx2d.clip();
        }
        ctx2d.translate(cx1, cy1);
        ctx2d.rotate(ang);
        ctx2d.scale(scX, scY);
        ctx2d.drawImage(rigState.atlasImage, ax, ay, aw, ah, ox - cx0, oy - cy0, ow, oh);
        ctx2d.restore();
      }

      function drawV6Sleeve2D(sideKey, opacity, clipBox) {
        if (opacity <= 0.005) return;
        const name = `idle_hand_${sideKey}`;
        const m = meshes[name];
        const jInfo = rigState.lastV6SleeveJoints && rigState.lastV6SleeveJoints[sideKey];
        if (!m || !jInfo) {
          drawLayer2D(name, opacity, clipBox);
          return;
        }
        const [ax, ay, aw, ah] = m.atlas;
        const [ox, oy, ow, oh] = m.orig;
        const bx = rigState.lastBodyXform || { bodyScale: 1, hipAnchor: [500, 685], entX: 0, entY: 0, entTiltRad: 0, squashX: 1, squashY: 1, squashAnchorY: 724 };
        const { sh0, el0, shNow, elNow, wrWithTap, l1, l1_rest, l2_rest, baseAng1, baseAng2, ang1, bisecAng } = jInfo;

        ctx2d.save();
        ctx2d.globalAlpha *= clamp(opacity * frame.catAlpha, 0, 1);
        if (clipBox) {
          ctx2d.beginPath();
          ctx2d.rect(clipBox[0], clipBox[1], clipBox[2], clipBox[3]);
          ctx2d.clip();
        }
        if (Math.abs(bx.squashX - 1) > 1e-4 || Math.abs(bx.squashY - 1) > 1e-4) {
          ctx2d.translate(bx.hipAnchor[0], bx.squashAnchorY);
          ctx2d.scale(bx.squashX, bx.squashY);
          ctx2d.translate(-bx.hipAnchor[0], -bx.squashAnchorY);
        }
        ctx2d.translate(bx.entX, bx.entY);
        if (Math.abs(bx.entTiltRad) > 1e-4) {
          ctx2d.translate(bx.hipAnchor[0], bx.hipAnchor[1]);
          ctx2d.rotate(bx.entTiltRad);
          ctx2d.translate(-bx.hipAnchor[0], -bx.hipAnchor[1]);
        }
        if (Math.abs(bx.bodyScale - 1) > 1e-3) {
          ctx2d.translate(bx.hipAnchor[0], bx.hipAnchor[1]);
          ctx2d.scale(bx.bodyScale, bx.bodyScale);
          ctx2d.translate(-bx.hipAnchor[0], -bx.hipAnchor[1]);
        }

        // Upper arm sleeve piece (s <= 1.5 along elbow bisector)
        ctx2d.save();
        ctx2d.translate(shNow[0], shNow[1]);
        ctx2d.rotate(ang1);
        ctx2d.scale(l1 / Math.max(1, l1_rest), 1);
        ctx2d.rotate(-baseAng1);
        ctx2d.translate(-sh0[0], -sh0[1]);
        ctx2d.translate(el0[0], el0[1]);
        ctx2d.rotate(bisecAng);
        ctx2d.beginPath();
        ctx2d.rect(-2000, -2000, 2001.5, 4000);
        ctx2d.clip();
        ctx2d.rotate(-bisecAng);
        ctx2d.translate(-el0[0], -el0[1]);
        ctx2d.drawImage(rigState.atlasImage, ax, ay, aw, ah, ox, oy, ow, oh);
        ctx2d.restore();

        // Forearm sleeve piece (s >= -1.5 along elbow bisector)
        const faDx = wrWithTap[0] - elNow[0];
        const faDy = wrWithTap[1] - elNow[1];
        const faLen = Math.max(1, Math.hypot(faDx, faDy));
        const ang2Tap = Math.atan2(faDy, faDx);
        ctx2d.save();
        ctx2d.translate(elNow[0], elNow[1]);
        ctx2d.rotate(ang2Tap);
        ctx2d.scale(faLen / Math.max(1, l2_rest), 1);
        ctx2d.rotate(-baseAng2);
        ctx2d.translate(-el0[0], -el0[1]);
        ctx2d.translate(el0[0], el0[1]);
        ctx2d.rotate(bisecAng);
        ctx2d.beginPath();
        ctx2d.rect(-1.5, -2000, 4000, 4000);
        ctx2d.clip();
        ctx2d.rotate(-bisecAng);
        ctx2d.translate(-el0[0], -el0[1]);
        ctx2d.drawImage(rigState.atlasImage, ax, ay, aw, ah, ox, oy, ow, oh);
        ctx2d.restore();

        ctx2d.restore();
      }

      if (frame.hasHybridV6) {
        const perchClipBox = frame.compactPerch ? [0, 0, BASE_W, frame.deskCutY] : null;
        drawLayer2D('tail', 1, perchClipBox);
        if (!frame.hideDeskProps && rigState.deskTableImage) {
          ctx2d.save();
          ctx2d.globalAlpha *= clamp(frame.catAlpha, 0, 1);
          ctx2d.drawImage(rigState.deskTableImage, 42, 718, 940, 255);
          ctx2d.restore();
        }
        if (!frame.hideDeskProps) drawLayer2D('chair_back', 1);
        if (meshes.hair_back) drawLayer2D('hair_back', 1);
        if (frame.torsoAlpha > 0.01) drawLayer2D('torso_body', frame.torsoAlpha, perchClipBox);
        drawLayer2D('ear_left', 1);
        drawLayer2D('ear_right', 1);
        drawLayer2D('head_base', 1);
        for (const [exprName, exprAlpha] of frame.activeExprs) {
          drawLayer2D(exprName, exprAlpha);
        }
        drawLayer2D('ahoge', 1);
        if (!frame.hideDeskProps) drawLayer2D('keyboard_fg', 1);
        if (!frame.hideDeskProps && rigState.kbOverlayImage && rigState.kbOverlayRect) {
          const [kx0, ky0, kx1, ky1] = rigState.kbOverlayRect;
          ctx2d.save();
          ctx2d.globalAlpha *= clamp(frame.catAlpha, 0, 1);
          ctx2d.drawImage(rigState.kbOverlayImage, kx0, ky0, kx1 - kx0, ky1 - ky0);
          ctx2d.restore();
        }
        if (meshes.idle_hand_L && frame.idleHandLAlpha > 0.01) {
          drawV6Sleeve2D('L', frame.idleHandLAlpha, perchClipBox || ((frame.idleCurlMaskL || 0) > 0.01 ? [0, 0, BASE_W, 546] : null));
        }
        if (meshes.idle_hand_R && frame.idleHandRAlpha > 0.01) {
          drawV6Sleeve2D('R', frame.idleHandRAlpha, perchClipBox || ((frame.idleCurlMaskR || 0) > 0.01 ? [0, 0, BASE_W, 546] : null));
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
          const eyeFade = clamp(1 - frame.happyMix, 0, 1);
          for (const [side, openVal] of [['L', frame.openL], ['R', frame.openR]]) {
            if (eyeFade <= 0.01) continue;
            if (openVal > 0.03) {
              const ap = eyeAperture[side];
              const closeVal = clamp(1 - clamp(openVal, 0, 1), 0, 1);
              const openScale = Math.max(0.02, 1.0 - Math.pow(closeVal, 0.85) * 0.98) * (1.0 - (frame.squintMix || 0) * 0.28);
              const [wcx, wcy] = frame.warpHeadPoint(ap.cx, ap.cy + closeVal * 3.5, 0.26);
              ctx2d.save();
              ctx2d.beginPath();
              ctx2d.ellipse(wcx, wcy, ap.rx * 1.04, Math.max(0.5, ap.ry * 1.03 * openScale), 0, 0, Math.PI * 2);
              ctx2d.clip();
              drawLayer2D(`sclera_${side}`, eyeFade);
              drawLayer2D(`eye_iris_${side}`, eyeFade);
              drawLayer2D(`eye_highlight_${side}`, eyeFade);
              ctx2d.restore();
            }
            drawLayer2D(`eyelid_upper_${side}`, eyeFade);
            drawLayer2D(`eyelid_lower_${side}`, eyeFade);
          }
          if (frame.happyMix > 0.01 && meshes.face_happy) {
            drawLayer2D('face_happy', frame.happyMix, frame.isSpeaking ? [380, 270, 260, 96] : null);
          }
          drawLayer2D('brow_L', 1);
          drawLayer2D('brow_R', 1);
          if (frame.isSpeaking || frame.happyMix < 0.55) {
            drawLayer2D(frame.activeViseme, frame.isSpeaking ? 1 : clamp(1 - frame.happyMix * 1.4, 0, 1));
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
          if (!frame.useArticulatedHands && frame.leftReachMix > 0.01) drawLayer2D(meshes.arm_left_reach ? 'arm_left_reach' : 'arm_left_idle', frame.leftReachMix * frame.leftAlpha);
          if (!frame.useArticulatedHands && frame.rightReachMix > 0.01) drawLayer2D(meshes.arm_right_reach ? 'arm_right_reach' : 'arm_right_idle', frame.rightReachMix * frame.rightAlpha);
        } else {
          drawLayer2D('arm_left_idle', (1 - frame.leftArmMix) * (1 - frame.leftReachMix) * frame.leftAlpha + (meshes.arm_left_reach ? 0 : frame.leftReachMix * frame.leftAlpha));
          drawLayer2D('arm_left_tap', frame.leftArmMix * (1 - frame.leftReachMix) * frame.leftAlpha);
          if (meshes.arm_left_reach && frame.leftReachMix > 0.01) drawLayer2D('arm_left_reach', frame.leftReachMix * frame.leftAlpha);
          drawLayer2D('arm_right_idle', (1 - frame.rightArmMix) * (1 - frame.rightReachMix) * frame.rightAlpha + (meshes.arm_right_reach ? 0 : frame.rightReachMix * frame.rightAlpha));
          drawLayer2D('arm_right_tap', frame.rightArmMix * (1 - frame.rightReachMix) * frame.rightAlpha);
          if (meshes.arm_right_reach && frame.rightReachMix > 0.01) drawLayer2D('arm_right_reach', frame.rightReachMix * frame.rightAlpha);
        }
      }

      if (frame.showOrbitStars) {
        for (const s of sparkleAnchors.orbitStars || []) {
          const bob = frame.reduceMotion ? 0 : Math.sin(frame.t * s.speed + s.phase) * 7;
          drawStar2D(ctx2d, s.x, s.y + bob, s.r, 0.05 * Math.sin(frame.t + s.phase), s.pal, 0.9);
        }
      }
      if (frame.headpatActive && frame.showOrbitStars) {
        const hpCenter = sparkleAnchors.head || [512, 118];
        for (const [x, y, r, ph, pal] of [
          [hpCenter[0] - 92, hpCenter[1] - 26, 15, 0.4, 2],
          [hpCenter[0] + 6, hpCenter[1] - 58, 19, 1.8, 1],
          [hpCenter[0] + 96, hpCenter[1] - 24, 14, 3.1, 2],
        ]) {
          const fy = frame.reduceMotion ? 0 : Math.sin(frame.t * 4.2 + ph) * 7;
          const fx = frame.reduceMotion ? 0 : Math.cos(frame.t * 3.1 + ph) * 5;
          drawStar2D(ctx2d, x + fx, y + fy, r, 0.16 * Math.sin(frame.t * 2.5 + ph), pal, 0.95);
        }
      }
      for (let i = rigState.sparkles.length - 1; i >= 0; i--) {
        const sp = rigState.sparkles[i];
        sp.age += dt;
        if (sp.age >= sp.dur) {
          rigState.sparkles.splice(i, 1);
          continue;
        }
        const p = sp.age / sp.dur;
        drawStar2D(ctx2d, sp.x + sp.vx * sp.age, sp.y + sp.vy * sp.age, sp.size * (1 - p * 0.3), sp.rot + p * 0.6, sp.palette, 1 - p * p);
      }
      ctx2d.restore();
    }

    function render(timeSec, dt, reduceMotion) {
      if (!rigState.ready || rigState.destroyed) return;
      const safeDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      if (moc3Adapter && typeof moc3Adapter.isAvailable === 'function' && moc3Adapter.isAvailable()) {
        const cubismParams = mapParamsToCubism(rigState.externalParams || buildInternalParams(timeSec, safeDt, Boolean(reduceMotion)));
        if (typeof moc3Adapter.render === 'function' && moc3Adapter.render(gl || ctx2d, cubismParams, getCameraProjection(), safeDt)) {
          return;
        }
      }
      const frame = computeDeformedState(timeSec, safeDt, Boolean(reduceMotion));
      if (gl && atlasTex) {
        renderWebGL(frame, safeDt);
      } else {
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
      if (gl) {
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
        }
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
      isReady: () => rigState.ready,
      destroy,
    };
  }

  global.GeminiCatLive2DRig = { createLive2DRig, mapParamsToCubism, isHybridV6Manifest };
})(typeof window !== 'undefined' ? window : globalThis);
