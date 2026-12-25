(function initGeminiCatRigCore(global) {
  'use strict';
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
  global.__GeminiCatRigCore = {
    TEX_VERT_SRC,
    TEX_FRAG_SRC,
    MASK_VERT_SRC,
    MASK_FRAG_SRC,
    FX_VERT_SRC,
    FX_FRAG_SRC,
    MESH_RES,
    DEFAULT_LAYER_DEPTHS,
    MOUTH_VISEMES,
    EXPR_LAYERS,
    POSE_LAYERS,
    isHybridV6Manifest,
    clamp,
    lerp,
    smoothStep,
    stepSpring,
    compileShader,
    createProgram,
    buildLayerMesh,
    solveTwoBoneIK,
    buildPolylineMetrics,
    projectPointOntoSpine,
    normalizeTailChain,
    mapParamsToCubism,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
