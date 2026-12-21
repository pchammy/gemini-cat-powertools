"""Zero-dependency PyQt6.QtOpenGL offscreen ArtMesh renderer + software fallback for Gemini Cat."""

from __future__ import annotations

import logging
import math
import time
from pathlib import Path
from typing import Any

_LOG = logging.getLogger("gemini_cat.renderer")

import numpy as np
import PyQt6.sip as sip
from PyQt6.QtCore import QPointF, QRectF, QSize, Qt
from PyQt6.QtGui import (
    QImage,
    QOffscreenSurface,
    QOpenGLContext,
    QPainter,
    QPainterPath,
    QPixmap,
    QPolygonF,
    QSurfaceFormat,
)
from PyQt6.QtOpenGL import (
    QOpenGLBuffer,
    QOpenGLFramebufferObject,
    QOpenGLFramebufferObjectFormat,
    QOpenGLShader,
    QOpenGLShaderProgram,
    QOpenGLTexture,
    QOpenGLVersionFunctionsFactory,
    QOpenGLVersionProfile,
)

try:
    from pet_moc3_adapter import Moc3ModelAdapter
except ImportError:
    from .pet_moc3_adapter import Moc3ModelAdapter

GL_TRIANGLES = 0x0004
GL_TRIANGLE_FAN = 0x0006
GL_UNSIGNED_SHORT = 0x1403
GL_FLOAT = 0x1406
GL_BLEND = 0x0BE2
GL_STENCIL_TEST = 0x0B90
GL_COLOR_BUFFER_BIT = 0x4000
GL_DEPTH_BUFFER_BIT = 0x0100
GL_STENCIL_BUFFER_BIT = 0x0400
GL_ONE = 1
GL_ONE_MINUS_SRC_ALPHA = 0x0303
GL_ALWAYS = 0x0207
GL_EQUAL = 0x0202
GL_KEEP = 0x1E00
GL_REPLACE = 0x1E01

_VERT_SHADER = """
attribute vec2 a_pos;
attribute vec2 a_uv;
attribute float a_alpha;
varying vec2 v_uv;
varying float v_ndc_y;
varying float v_alpha;
void main() {
    v_uv = a_uv;
    v_ndc_y = a_pos.y;
    v_alpha = a_alpha;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
"""

_FRAG_SHADER = """
uniform sampler2D u_tex;
uniform float u_opacity;
uniform int u_mode;
uniform float u_clip_min_ndc_y;
varying vec2 v_uv;
varying float v_ndc_y;
varying float v_alpha;
void main() {
    if (u_mode == 1) {
        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    if (u_mode == 0 && v_ndc_y < u_clip_min_ndc_y) discard;
    vec4 c = texture2D(u_tex, v_uv);
    float a = c.a * u_opacity * v_alpha;
    gl_FragColor = vec4(c.rgb * a, a);
}
"""


def _clamp(val: float, lo: float, hi: float) -> float:
    return lo if val < lo else (hi if val > hi else val)


def _rot_pts_2d(pts: np.ndarray, pivot: tuple[float, float], deg: float) -> np.ndarray:
    if abs(deg) < 1e-4:
        return pts
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    dx = pts[:, 0] - pivot[0]
    dy = pts[:, 1] - pivot[1]
    out = np.empty_like(pts)
    out[:, 0] = pivot[0] + dx * c - dy * s
    out[:, 1] = pivot[1] + dx * s + dy * c
    return out


def _rot_point(pt: tuple[float, float], pivot: tuple[float, float], deg: float) -> tuple[float, float]:
    if abs(deg) < 1e-4:
        return pt
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    dx = pt[0] - pivot[0]
    dy = pt[1] - pivot[1]
    return (pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c)


class ArtMeshDeformer:
    """NumPy ArtMesh grid builder & 2.5D character deformer supporting v3/v5 and legacy v2 manifests."""

    _GRID_RES: dict[str, tuple[int, int]] = {
        "tail": (6, 14),
        "hair_back": (8, 8),
        "hair_bangs_front": (8, 8),
        "hair_lock_left": (5, 8),
        "hair_lock_right": (5, 8),
        "ahoge": (6, 10),
        "torso_body": (18, 22),
        "head_base": (24, 24),
        "blush": (10, 4),
        "ear_left": (5, 5),
        "ear_right": (5, 5),
        "expr_blink": (12, 10),
        "expr_happy_purr": (12, 10),
        "expr_focus": (12, 10),
        "expr_curious": (12, 10),
        "expr_comfort": (12, 10),
        "expr_sleepy": (12, 10),
        "pose_left_tap": (18, 20),
        "pose_right_tap": (18, 20),
        "pose_both_tap": (18, 20),
        "pose_knead_kb": (18, 20),
        "pose_cute_fists": (18, 20),
        "idle_hand_L": (16, 22),
        "idle_hand_R": (16, 22),
        "upper_arm_L": (4, 6),
        "upper_arm_R": (4, 6),
        "forearm_L": (4, 6),
        "forearm_R": (4, 6),
        "hand_L": (4, 5),
        "hand_R": (4, 5),
    }

    def __init__(self, manifest: dict[str, Any]) -> None:
        self.manifest = manifest or {}
        base = self.manifest.get("baseSize") or [1024, 1024]
        atlas_sz = self.manifest.get("atlasSize") or [2048, 2048]
        self.base_w = float(base[0])
        self.base_h = float(base[1])
        self.atlas_w = max(1.0, float(atlas_sz[0]))
        self.atlas_h = max(1.0, float(atlas_sz[1]))
        self.layers: dict[str, dict[str, Any]] = self.manifest.get("layers") or {}
        self.pivots: dict[str, list[float]] = self.manifest.get("pivots") or {}
        self.geom: dict[str, Any] = self.manifest.get("geometry") or {}
        self.depths: dict[str, float] = self.manifest.get("layerDepths") or {}
        self.is_hybrid_v6 = (
            self.manifest.get("rigModel") == "hybrid-master-v6"
            or str(self.manifest.get("rigRevision") or "").startswith("hybrid-master-v6")
        )
        self.is_v5 = (not self.is_hybrid_v6) and ("sclera_L" in self.layers and "eyelid_upper_L" in self.layers)
        self.has_3joint = (
            (not self.is_hybrid_v6)
            and "upper_arm_L" in self.layers
            and "forearm_L" in self.layers
            and "hand_L" in self.layers
        )

        self.hip_anchor = tuple(float(v) for v in self.geom.get("hipAnchor", [512.0, 745.0]))
        self.neck_anchor = tuple(float(v) for v in self.geom.get("neckAnchor", [512.0, 418.0]))
        chest_raw = self.geom.get("torsoChestCenter") or [self.hip_anchor[0], 520.0]
        self.torso_chest_center = (float(chest_raw[0]), float(chest_raw[1]))
        self.desk_cut_y = float(self.geom.get("deskCutY", 725.0))
        self.squash_anchor_y = float(self.geom.get("squashAnchorY", self.geom.get("deskCutY", 756.0)))
        self.belly_center_y = float(
            self.geom.get("bellyCenterY", (self.torso_chest_center[1] + self.hip_anchor[1]) * 0.5)
        )
        head_pv = self.pivots.get("head_base", [512.0, 408.0])
        self.head_pivot = (float(head_pv[0]), float(head_pv[1]))

        self.eye_aperture = self.manifest.get("eyeAperture") or {
            "L": {"cx": 453.5, "cy": 328.2, "rx": 24.5, "ry": 21.5},
            "R": {"cx": 568.5, "cy": 328.2, "rx": 24.5, "ry": 21.5},
        }
        raw_arms = self.manifest.get("armKinematics") or {}
        self.arm_kin = {
            "L": raw_arms.get("L") or {"shoulder": [398.0, 530.0], "elbow": [328.0, 646.0], "wrist": [356.0, 764.0]},
            "R": raw_arms.get("R") or {"shoulder": [626.0, 530.0], "elbow": [696.0, 646.0], "wrist": [668.0, 764.0]},
        }
        raw_spine = self.manifest.get("tailSpine") or [
            [798.0, 695.0],
            [890.0, 710.0],
            [940.0, 620.0],
            [924.0, 535.0],
            [854.0, 492.0],
        ]
        self.tail_spine = [(float(p[0]), float(p[1])) for p in raw_spine[:5]]
        while len(self.tail_spine) < 5:
            self.tail_spine.append(self.tail_spine[-1] if self.tail_spine else (850.0, 550.0))

        self._grid_cache: dict[tuple[int, int], tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
        self._layer_grids: dict[str, tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = {}
        self._layer_hair_weights: dict[str, np.ndarray] = {}
        self._layer_raw_hair_weights: dict[str, np.ndarray] = {}
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}
        for name, meta in self.layers.items():
            cols, rows = self._GRID_RES.get(name, (4, 4))
            self._layer_grids[name] = self._build_layer_grid(meta, cols, rows)

    def set_atlas_rgba(self, rgba: np.ndarray | None) -> None:
        """Sample per-vertex hair_weight (0..1, 1-pass smoothed) for continuous Live2D hair physics."""
        self._layer_hair_weights.clear()
        self._layer_raw_hair_weights.clear()
        if rgba is None or rgba.ndim != 3 or rgba.shape[2] < 4:
            return
        ah_img, aw_img = rgba.shape[0], rgba.shape[1]
        targets = (
            "head_base",
            "torso_body",
            "idle_hand_L",
            "idle_hand_R",
            "pose_left_tap",
            "pose_right_tap",
            "pose_both_tap",
            "pose_knead_kb",
            "pose_cute_fists",
            "ahoge",
        )
        eye_l = self.geom.get("eyeLeftCenter") or [457.5, 295.5]
        eye_r = self.geom.get("eyeRightCenter") or [531.5, 295.5]
        face_mx = (float(eye_l[0]) + float(eye_r[0])) * 0.5
        eye_cy = (float(eye_l[1]) + float(eye_r[1])) * 0.5
        eye_span = max(36.0, abs(float(eye_r[0]) - float(eye_l[0])))
        neck_y = float(self.neck_anchor[1])
        chest_cx, chest_cy = self.torso_chest_center
        hip_y = float(self.hip_anchor[1])
        is_chibi = self.manifest.get("skin") == "small-chibi"
        sleeve_cut_y = float(self.desk_cut_y) - (42.0 if is_chibi else 145.0)

        for name in targets:
            if name not in self._layer_grids or name not in self.layers:
                continue
            pts, uvs, _, _ = self._layer_grids[name]
            cols, rows = self._GRID_RES.get(name, (4, 4))
            if name == "ahoge":
                self._layer_hair_weights[name] = np.ones(pts.shape[0], dtype=np.float32)
                continue
            # Sample 3x3 RGBA window around each vertex UV
            px_c = np.clip((uvs[:, 0] * (aw_img - 1)).round().astype(np.int32), 0, aw_img - 1)
            py_c = np.clip((uvs[:, 1] * (ah_img - 1)).round().astype(np.int32), 0, ah_img - 1)
            acc = np.zeros(pts.shape[0], dtype=np.float32)
            cnt = np.zeros(pts.shape[0], dtype=np.float32)
            for oy in (-2, 0, 2):
                yy = np.clip(py_c + oy, 0, ah_img - 1)
                for ox in (-2, 0, 2):
                    xx = np.clip(px_c + ox, 0, aw_img - 1)
                    pix = rgba[yy, xx]
                    r = pix[:, 0].astype(np.float32)
                    g = pix[:, 1].astype(np.float32)
                    b = pix[:, 2].astype(np.float32)
                    a = pix[:, 3].astype(np.float32)
                    lum = 0.299 * r + 0.587 * g + 0.114 * b
                    is_opaque = a > 40.0
                    is_hair = (b > g + 10.0) & (lum > 72.0) & (lum < 238.0) & ((r > g + 4.0) | (b > r + 14.0))
                    is_skin = (r > g + 10.0) & (g > b + 8.0) & (r > b + 20.0)
                    is_gold = (r > 180.0) & (g > 145.0) & (b < 130.0)
                    sat = np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)
                    is_white = (lum > 224.0) & (sat < 30.0)
                    hit = is_opaque & is_hair & (~is_skin) & (~is_gold) & (~is_white)
                    acc += hit.astype(np.float32)
                    cnt += is_opaque.astype(np.float32)
            w = np.where(cnt > 0.0, acc / np.maximum(1.0, cnt), 0.0).astype(np.float32)

            # Preserve un-truncated outer hair mask for idle_hand_L/R mouse-grab crossfade
            w_raw_hair = w.copy()
            # Geometric landmark exclusions (derived from manifest so adult & chibi stay safe)
            vx, vy = pts[:, 0], pts[:, 1]
            # Face oval (wider silky feather ramp)
            fd = ((vx - face_mx) / (eye_span * 0.72)) ** 2 + ((vy - (eye_cy + 14.0)) / (eye_span * 0.78)) ** 2
            w *= np.clip((fd - 0.65) / 0.55, 0.0, 1.0)
            # Neck core
            in_neck = (np.abs(vx - face_mx) < 28.0) & (vy >= neck_y - 26.0) & (vy <= neck_y + 24.0)
            w[in_neck] = 0.0
            # Torso bodice & waist sash core
            if name in ("torso_body", "pose_cute_fists"):
                in_bodice = (np.abs(vx - chest_cx) < 88.0) & (vy >= chest_cy - 52.0) & (vy <= hip_y + 40.0)
                w[in_bodice] = 0.0
            # Lower sleeves / hands / ruffles on arm & pose layers
            if name.startswith("idle_hand_") or name.startswith("pose_"):
                w *= np.clip((sleeve_cut_y + 24.0 - vy) / 44.0, 0.0, 1.0)
                # Exclude inner chest/bodice overlap zone
                in_inner = (np.abs(vx - chest_cx) < 62.0) & (vy >= chest_cy - 10.0)
                w[in_inner] = 0.0

            # 2-pass grid neighbor smoothing to prevent deformation creases & triangle inversion
            if w.size == (rows + 1) * (cols + 1):
                for _p in range(2):
                    g2 = w.reshape(rows + 1, cols + 1)
                    padded = np.pad(g2, 1, mode="edge")
                    smooth = (
                        4.0 * g2
                        + padded[:-2, 1:-1]
                        + padded[2:, 1:-1]
                        + padded[1:-1, :-2]
                        + padded[1:-1, 2:]
                    ) * 0.125
                    w = np.clip(smooth.reshape(-1), 0.0, 1.0).astype(np.float32)
                gr2 = w_raw_hair.reshape(rows + 1, cols + 1)
                pr2 = np.pad(gr2, 1, mode="edge")
                sr2 = (
                    4.0 * gr2
                    + pr2[:-2, 1:-1]
                    + pr2[2:, 1:-1]
                    + pr2[1:-1, :-2]
                    + pr2[1:-1, 2:]
                ) * 0.125
                w_raw_hair = np.clip(sr2.reshape(-1), 0.0, 1.0).astype(np.float32)
            self._layer_hair_weights[name] = w
            if name.startswith("idle_hand_"):
                self._layer_raw_hair_weights[name] = w_raw_hair

    def _get_hair_weights(self, name: str, count: int) -> np.ndarray | None:
        if "hair_back" in self._layer_grids and (name.startswith("idle_hand_") or name.startswith("pose_")):
            return None
        hw = self._layer_hair_weights.get(name)
        if hw is not None and hw.shape[0] == count:
            return hw
        return None

    def _sample_flow_field(self, pts: np.ndarray, chains: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
        """Evaluate continuous world-space flowL/flowR wave field shared across head, torso, and arm layers."""
        fl = chains.get("flowL")
        fr = chains.get("flowR")
        n = pts.shape[0]
        if not (isinstance(fl, list) and len(fl) == 4 and isinstance(fr, list) and len(fr) == 4):
            return np.zeros(n, dtype=np.float32), np.zeros(n, dtype=np.float32)
        fl_arr = np.asarray(fl, dtype=np.float32)
        fr_arr = np.asarray(fr, dtype=np.float32)
        neck_y = float(self.neck_anchor[1])
        mid_x = float(self.head_pivot[0])
        # Continuous world-space Y progression across upper hair -> shoulder -> back hair (aligned with JS)
        u = np.clip((pts[:, 1] - (neck_y - 46.0)) / 340.0, 0.0, 1.0) * 3.0
        i0 = np.clip(np.floor(u).astype(np.int32), 0, 2)
        frac = u - i0
        side_t = np.clip((pts[:, 0] - (mid_x - 36.0)) / 72.0, 0.0, 1.0)
        gain = (0.14 + 0.25 * u)  # progressive root ~14% -> tip ~89%
        dx_l = fl_arr[i0, 0] * (1.0 - frac) + fl_arr[i0 + 1, 0] * frac
        dy_l = fl_arr[i0, 1] * (1.0 - frac) + fl_arr[i0 + 1, 1] * frac
        dx_r = fr_arr[i0, 0] * (1.0 - frac) + fr_arr[i0 + 1, 0] * frac
        dy_r = fr_arr[i0, 1] * (1.0 - frac) + fr_arr[i0 + 1, 1] * frac
        dx = (dx_l * (1.0 - side_t) + dx_r * side_t) * gain
        dy = (dy_l * (1.0 - side_t) + dy_r * side_t) * gain
        return (9.5 * np.tanh(dx / 9.5)).astype(np.float32), (5.0 * np.tanh(dy / 5.0)).astype(np.float32)

    def _apply_head_hair_chains(self, pts: np.ndarray, name: str, frame: dict[str, Any]) -> None:
        chains = (frame.get("hair_physics") or {}).get("chains") or {}
        if not chains:
            return
        hw = self._get_hair_weights(name, pts.shape[0])
        if name == "ahoge":
            ah = chains.get("ahoge")
            if isinstance(ah, list) and len(ah) == 3:
                arr = np.asarray(ah, dtype=np.float32)
                ymin, ymax = float(pts[:, 1].min()), float(pts[:, 1].max())
                u = np.clip((ymax - pts[:, 1]) / max(1.0, ymax - ymin), 0.0, 1.0) * 2.0
                i0 = np.clip(np.floor(u).astype(np.int32), 0, 1)
                frac = u - i0
                pts[:, 0] += (arr[i0, 0] * (1.0 - frac) + arr[i0 + 1, 0] * frac) * 0.65
                pts[:, 1] += (arr[i0, 1] * (1.0 - frac) + arr[i0 + 1, 1] * frac) * 0.55
            return
        if hw is None or name != "head_base":
            return
        fx, fy = self._sample_flow_field(pts, chains)
        dx_tot = fx.copy()
        dy_tot = fy.copy()
        eye_l = self.geom.get("eyeLeftCenter") or [457.5, 295.5]
        eye_r = self.geom.get("eyeRightCenter") or [531.5, 295.5]
        face_mx = (float(eye_l[0]) + float(eye_r[0])) * 0.5
        eye_cy = (float(eye_l[1]) + float(eye_r[1])) * 0.5
        eye_span = max(36.0, abs(float(eye_r[0]) - float(eye_l[0])))
        regions = (
            ("bangsL", face_mx - eye_span * 0.55, eye_cy - 52.0, 48.0, 0.55),
            ("bangsC", face_mx, eye_cy - 56.0, 44.0, 0.50),
            ("bangsR", face_mx + eye_span * 0.55, eye_cy - 52.0, 48.0, 0.55),
            ("bunL", face_mx - eye_span * 1.45, eye_cy - 44.0, 56.0, 0.65),
            ("bunR", face_mx + eye_span * 1.45, eye_cy - 44.0, 56.0, 0.65),
            ("lockL", face_mx - eye_span * 1.25, eye_cy + 58.0, 74.0, 0.72),
            ("lockR", face_mx + eye_span * 1.25, eye_cy + 58.0, 74.0, 0.72),
        )
        for cname, rx, ry, sig, scl in regions:
            cn = chains.get(cname)
            if not (isinstance(cn, list) and len(cn) >= 1):
                continue
            tip = cn[-1]
            ddx = pts[:, 0] - rx
            ddy = pts[:, 1] - ry
            g = np.exp(-(ddx * ddx + ddy * ddy) / (2.0 * sig * sig)) * scl
            dx_tot += float(tip[0]) * g
            dy_tot += float(tip[1]) * g
        cap_x = 9.2 * np.tanh(dx_tot / 9.2)
        cap_y = 5.0 * np.tanh(dy_tot / 5.0)
        pts[:, 0] += cap_x * hw
        pts[:, 1] += cap_y * hw

    def _get_unit_grid(self, cols: int, rows: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        key = (cols, rows)
        if key in self._grid_cache:
            return self._grid_cache[key]
        xs = np.linspace(0.0, 1.0, cols + 1, dtype=np.float32)
        ys = np.linspace(0.0, 1.0, rows + 1, dtype=np.float32)
        gx, gy = np.meshgrid(xs, ys)
        s_flat = gx.reshape(-1)
        t_flat = gy.reshape(-1)

        tris = np.empty((rows * cols * 2, 3), dtype=np.uint16)
        stride = cols + 1
        k = 0
        for r in range(rows):
            r0 = r * stride
            r1 = (r + 1) * stride
            for c in range(cols):
                i00 = r0 + c
                i10 = i00 + 1
                i01 = r1 + c
                i11 = i01 + 1
                tris[k] = (i00, i10, i11)
                tris[k + 1] = (i00, i11, i01)
                k += 2
        res = (s_flat, t_flat, tris.reshape(-1))
        self._grid_cache[key] = res
        return res

    def _build_clipped_grid(
        self, name: str, cut_y: float
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None:
        meta = self.layers.get(name) or {}
        if "orig" not in meta or "atlas" not in meta:
            return self._layer_grids.get(name)
        ox, oy, ow, oh = (float(v) for v in meta["orig"])
        ax, ay, aw, ah = (float(v) for v in meta["atlas"])
        if oy >= cut_y:
            return None
        if oy + oh <= cut_y:
            return self._layer_grids.get(name)
        cut_h = cut_y - oy
        if cut_h <= 0.5:
            return None
        keep = _clamp(cut_h / max(1.0, oh), 0.0, 1.0)
        clipped_meta = {
            "orig": [ox, oy, ow, cut_h],
            "atlas": [ax, ay, aw, ah * keep],
        }
        cols, rows = self._GRID_RES.get(name, (4, 4))
        return self._build_layer_grid(clipped_meta, cols, rows)

    def _build_layer_grid(
        self, meta: dict[str, Any], cols: int, rows: int
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        s_flat, t_flat, tris = self._get_unit_grid(cols, rows)
        ox, oy, ow, oh = (float(v) for v in meta["orig"])
        ax, ay, aw, ah = (float(v) for v in meta["atlas"])

        pts = np.empty((s_flat.shape[0], 2), dtype=np.float32)
        pts[:, 0] = ox + s_flat * ow
        pts[:, 1] = oy + t_flat * oh

        uvs = np.empty((s_flat.shape[0], 2), dtype=np.float32)
        uvs[:, 0] = (ax + s_flat * aw) / self.atlas_w
        uvs[:, 1] = (ay + t_flat * ah) / self.atlas_h
        return pts, uvs, tris, t_flat

    def _apply_squash_and_entrance(
        self,
        pts: np.ndarray,
        *,
        ent_x: float,
        ent_y: float,
        squash_x: float,
        squash_y: float,
        anchor_y: float | None = None,
    ) -> np.ndarray:
        out = pts.copy()
        ay = self.squash_anchor_y if anchor_y is None else float(anchor_y)
        if abs(squash_x - 1.0) > 1e-4 or abs(squash_y - 1.0) > 1e-4:
            ax = self.hip_anchor[0]
            out[:, 0] = ax + (out[:, 0] - ax) * squash_x
            out[:, 1] = ay + (out[:, 1] - ay) * squash_y
        if abs(ent_x) > 1e-4 or abs(ent_y) > 1e-4:
            out[:, 0] += ent_x
            out[:, 1] += ent_y
        return out

    def _warp_head_pts(
        self,
        pts: np.ndarray,
        name: str,
        frame: dict[str, Any],
        *,
        extra_tx: float = 0.0,
        extra_ty: float = 0.0,
        extra_rot: float = 0.0,
        extra_piv: tuple[float, float] | None = None,
        tip_sway_x: float = 0.0,
        tip_sway_y: float = 0.0,
        t_norm: np.ndarray | None = None,
        pin_bottom: bool = False,
    ) -> np.ndarray:
        ms = frame.get("milestone") or {}
        hs = float(ms.get("head_scale", 1.0))
        bs = float(ms.get("body_scale", 1.0))
        neck_shift_y = (self.neck_anchor[1] - self.hip_anchor[1]) * (bs - 1.0)

        out = pts.copy()
        if t_norm is not None and (abs(tip_sway_x) > 1e-4 or abs(tip_sway_y) > 1e-4):
            w = (1.0 - t_norm) ** 1.4 if pin_bottom else (t_norm ** 1.4)
            out[:, 0] += w * tip_sway_x
            out[:, 1] += w * tip_sway_y

        cheek_l_indent = float(frame.get("cheek_l_indent", 0.0))
        cheek_r_indent = float(frame.get("cheek_r_indent", 0.0))
        if name in ("head_base", "blush") and (abs(cheek_l_indent) > 1e-4 or abs(cheek_r_indent) > 1e-4):
            if abs(cheek_l_indent) > 1e-4:
                dx = out[:, 0] - 418.0
                dy = out[:, 1] - 360.0
                w = np.exp(-(dx * dx + dy * dy) / (2.0 * 38.0 * 38.0))
                out[:, 0] += w * cheek_l_indent * 0.25
                out[:, 1] -= w * cheek_l_indent * 0.22
            if abs(cheek_r_indent) > 1e-4:
                dx = out[:, 0] - 606.0
                dy = out[:, 1] - 360.0
                w = np.exp(-(dx * dx + dy * dy) / (2.0 * 38.0 * 38.0))
                out[:, 0] -= w * cheek_r_indent * 0.25
                out[:, 1] -= w * cheek_r_indent * 0.22

        hairpin_bump = float(frame.get("hairpin_bump", 0.0))
        if name == "hair_bangs_front" and abs(hairpin_bump) > 1e-4:
            dx = out[:, 0] - 646.0
            dy = out[:, 1] - 212.0
            w = np.exp(-(dx * dx + dy * dy) / (2.0 * 65.0 * 65.0))
            out[:, 1] += w * hairpin_bump * 0.20

        if abs(extra_tx) > 1e-4 or abs(extra_ty) > 1e-4:
            out[:, 0] += extra_tx
            out[:, 1] += extra_ty

        if abs(extra_rot) > 1e-4 and extra_piv is not None:
            out = _rot_pts_2d(out, extra_piv, extra_rot)

        # 2.5D Z-depth spherical parallax & subtle foreshortening + smooth headBlend seam fix across neck/shoulders
        look_x = _clamp(float(frame.get("look_x", 0.0)), -1.2, 1.2)
        look_y = _clamp(float(frame.get("look_y", 0.0)), -1.2, 1.2)
        z_depth = float(self.depths.get(name, 0.25))
        yaw_rad = _clamp(look_x * 0.16, -0.22, 0.22)
        pitch_rad = _clamp(look_y * 0.12, -0.16, 0.16)
        cx, cy = self.head_pivot
        neck_y = float(self.neck_anchor[1])
        collar_pin = np.clip((neck_y + 6.0 - out[:, 1]) / 48.0, 0.0, 1.0)
        # Fade smoothly to 0 by neck_y+40 (~431 adult) so bottom hair locks match torso/arms with zero shear
        hb_raw = np.clip((neck_y + 40.0 - out[:, 1]) / 56.0, 0.0, 1.0)
        head_blend = hb_raw * hb_raw * (3.0 - 2.0 * hb_raw)
        foreshorten_x = 1.0 + (math.cos(yaw_rad * 0.65) - 1.0) * head_blend
        foreshorten_y = 1.0 + (math.cos(pitch_rad * 0.65) - 1.0) * head_blend
        out[:, 0] = cx + (out[:, 0] - cx) * foreshorten_x + math.sin(yaw_rad) * z_depth * 30.0 * collar_pin
        out[:, 1] = cy + (out[:, 1] - cy) * foreshorten_y + math.sin(pitch_rad) * z_depth * 20.0 * collar_pin

        # Head rotation + clamped translation attenuated across neck boundary so upper/lower hair never shears
        head_rot = _clamp(float(frame.get("head_rot_deg", 0.0)), -9.5, 9.5)
        rot_rads = np.radians(head_rot * head_blend)
        cr, sr = np.cos(rot_rads), np.sin(rot_rads)
        rdx = out[:, 0] - cx
        rdy = out[:, 1] - cy
        out[:, 0] = cx + rdx * cr - rdy * sr
        out[:, 1] = cy + rdx * sr + rdy * cr

        btx = float(frame.get("body_tx", 0.0)) * 0.65
        bty = float(frame.get("body_ty", 0.0)) * 0.70
        out[:, 0] += btx + _clamp(float(frame.get("head_tx", 0.0)) - btx, -7.5, 7.5) * head_blend
        out[:, 1] += bty + _clamp(float(frame.get("head_ty", 0.0)) - bty, -5.0, 7.0) * head_blend

        if name in ("head_base", "ahoge"):
            self._apply_head_hair_chains(out, name, frame)

        # Milestone head scale around neck anchor
        if abs(hs - 1.0) > 1e-3:
            nx, ny = self.neck_anchor
            if name == "hair_back":
                sy = (hs + bs) * 0.5
                out[:, 0] = nx + (out[:, 0] - nx) * hs
                out[:, 1] = ny + (out[:, 1] - ny) * sy
            else:
                out[:, 0] = nx + (out[:, 0] - nx) * hs
                out[:, 1] = ny + (out[:, 1] - ny) * hs

        out[:, 1] += neck_shift_y
        return self._apply_squash_and_entrance(
            out,
            ent_x=float(frame.get("entrance_offset_x", 0.0)),
            ent_y=float(frame.get("entrance_hop_y", 0.0)),
            squash_x=float(frame.get("squash_x", 1.0)),
            squash_y=float(frame.get("squash_y", 1.0)),
        )

    def _warp_body_pts(self, pts: np.ndarray, frame: dict[str, Any], *, is_torso: bool = False) -> np.ndarray:
        out = pts.copy()
        breath = float(frame.get("breath", 0.0))
        belly_squish = float(frame.get("belly_squish", 0.0))

        # Composite breathing: radial chest expansion + subtle shoulder lift
        if is_torso:
            chest_cx, chest_cy = self.torso_chest_center
            dist_y = np.exp(-((out[:, 1] - chest_cy) / 140.0) ** 2)
            expand = 1.0 + breath * 0.016
            out[:, 0] = chest_cx + (out[:, 0] - chest_cx) * (1.0 + (expand - 1.0) * dist_y)
            out[:, 1] = chest_cy + (out[:, 1] - chest_cy) * (1.0 + (expand - 1.0) * 0.65 * dist_y) - breath * 1.6 * dist_y
            if abs(belly_squish) > 1e-3:
                belly_w = np.exp(-((out[:, 1] - self.belly_center_y) / 90.0) ** 2)
                out[:, 0] = chest_cx + (out[:, 0] - chest_cx) * (1.0 - belly_squish * 0.008 * belly_w)
                out[:, 1] += belly_squish * 0.14 * belly_w

        out[:, 0] += float(frame.get("body_tx", 0.0)) * 0.65
        out[:, 1] += float(frame.get("body_ty", 0.0)) * 0.70

        hip_sway = float(frame.get("hip_sway", 0.0))
        if abs(hip_sway) > 1e-3:
            out = _rot_pts_2d(out, self.hip_anchor, hip_sway * 0.45)

        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        if abs(bs - 1.0) > 1e-3:
            hx, hy = self.hip_anchor
            out[:, 0] = hx + (out[:, 0] - hx) * bs
            out[:, 1] = hy + (out[:, 1] - hy) * bs

        return self._apply_squash_and_entrance(
            out,
            ent_x=float(frame.get("entrance_offset_x", 0.0)),
            ent_y=float(frame.get("entrance_hop_y", 0.0)),
            squash_x=float(frame.get("squash_x", 1.0)),
            squash_y=float(frame.get("squash_y", 1.0)),
        )

    def _apply_body_scale_and_squash(self, pts: np.ndarray, frame: dict[str, Any]) -> np.ndarray:
        out = pts.copy()
        hip_sway = float(frame.get("hip_sway", 0.0))
        if abs(hip_sway) > 1e-3:
            out = _rot_pts_2d(out, self.hip_anchor, hip_sway * 0.45)

        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        if abs(bs - 1.0) > 1e-3:
            hx, hy = self.hip_anchor
            out[:, 0] = hx + (out[:, 0] - hx) * bs
            out[:, 1] = hy + (out[:, 1] - hy) * bs

        return self._apply_squash_and_entrance(
            out,
            ent_x=float(frame.get("entrance_offset_x", 0.0)),
            ent_y=float(frame.get("entrance_hop_y", 0.0)),
            squash_x=float(frame.get("squash_x", 1.0)),
            squash_y=float(frame.get("squash_y", 1.0)),
        )

    def _solve_v6_sleeve_ik(
        self,
        side: str,
        frame: dict[str, Any],
        *,
        compact_perch: bool = False,
        alpha: float = 1.0,
    ) -> dict[str, Any]:
        kin = self.arm_kin[side]
        sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
        el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
        wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))
        home = kin.get("keyboardHome") or ([392.0, 796.0] if side == "L" else [608.0, 796.0])

        l1_rest = max(20.0, float(kin.get("upperArmLength") or math.hypot(el0[0] - sh0[0], el0[1] - sh0[1])))
        l2_rest = max(20.0, float(kin.get("forearmLength") or math.hypot(wr0[0] - el0[0], wr0[1] - el0[1])))
        hand_len = max(12.0, float(kin.get("handLength") or 48.0))

        arm_pose = frame.get("left_arm_pose" if side == "L" else "right_arm_pose") or {}
        def_target = ([355.0, 710.0] if side == "L" else [669.0, 710.0]) if compact_perch else (
            kin.get("idleTarget") or ([366.0, 755.0] if side == "L" else [634.0, 755.0])
        )
        tx = float(arm_pose.get("target_x", def_target[0]))
        ty = float(arm_pose.get("target_y", def_target[1]))

        typing_posture_mix = _clamp(float(frame.get("typing_posture_mix", 0.0)), 0.0, 1.0)
        # Keep v6 painted sleeves unstretched during typing/idle so hands stay on the keycaps
        l1 = l1_rest
        l2 = l2_rest

        is_chibi = self.manifest.get("skin") == "small-chibi"
        mid_x = float((self.pivots.get("torso_body") or [self.hip_anchor[0]])[0])
        body_tx = float(frame.get("body_tx", 0.0)) * 0.65
        body_ty = float(frame.get("body_ty", 0.0)) * 0.70
        breath = float(frame.get("breath", 0.0))
        shoulder_lift_y = -breath * 1.6
        sh_now = (
            sh0[0] + body_tx + (tx - mid_x) * 0.07 * typing_posture_mix,
            sh0[1] + body_ty + shoulder_lift_y + 3.0 * typing_posture_mix,
        )

        bend_sign = 1.0 if side == "L" else -1.0
        side_sign = -1.0 if side == "L" else 1.0
        tap_depth = float(arm_pose.get("tap_depth", 0.0))
        hand_tilt_rad = math.radians(tap_depth * (-4.0 if side == "L" else 4.0))
        ax0, ay0 = side_sign * -0.10, 0.995
        alen = math.hypot(ax0, ay0) or 1.0
        ax0 /= alen
        ay0 /= alen
        ct, st = math.cos(hand_tilt_rad), math.sin(hand_tilt_rad)
        approach_x = ax0 * ct - ay0 * st
        approach_y = ax0 * st + ay0 * ct

        rest_back_off = hand_len * 0.72
        # Match actual painted wrist->fingertip drop during typing (adult ~55px, chibi ~40.5px)
        typing_back_off = 40.5 if is_chibi else 55.0
        back_off = rest_back_off + (typing_back_off - rest_back_off) * typing_posture_mix
        aim_x = tx - approach_x * back_off
        aim_y = ty - approach_y * back_off
        vx, vy = aim_x - sh_now[0], aim_y - sh_now[1]
        min_reach = abs(l1 - l2) + 8.0
        max_reach = l1 + l2 - 2.0
        dist = _clamp(math.hypot(vx, vy), min_reach, max_reach)
        base_ang = math.atan2(vy, vx)
        cos_a = _clamp((l1 * l1 + dist * dist - l2 * l2) / (2.0 * l1 * dist), -1.0, 1.0)
        ang_a = math.acos(cos_a)

        upper_ang = base_ang + bend_sign * ang_a
        el_now = (sh_now[0] + math.cos(upper_ang) * l1, sh_now[1] + math.sin(upper_ang) * l1)
        fore_ang = math.atan2(aim_y - el_now[1], aim_x - el_now[0])
        wr_now = (el_now[0] + math.cos(fore_ang) * l2, el_now[1] + math.sin(fore_ang) * l2)

        def _wrap_rad(rad: float) -> float:
            return (rad + math.pi) % (2.0 * math.pi) - math.pi

        base_ang1 = math.atan2(el0[1] - sh0[1], el0[0] - sh0[0])
        base_ang2 = math.atan2(wr0[1] - el0[1], wr0[0] - el0[0])
        rest_hand_ang = math.atan2(float(home[1]) - wr0[1], float(home[0]) - wr0[0])
        d_ang1 = _wrap_rad(upper_ang - base_ang1)
        d_ang2 = _wrap_rad(fore_ang - base_ang2 - d_ang1)
        # Keep draped v6 sleeves + hanging tassels from inverting upward into a diagonal pole
        d_ang1 = _clamp(d_ang1, -0.34, 0.34)
        d_ang2 = _clamp(d_ang2, -0.38, 0.38)
        tot_ang = d_ang1 + d_ang2
        if abs(tot_ang) > 0.50:
            d_ang2 = _clamp(tot_ang, -0.50, 0.50) - d_ang1
        # Recompute clamped elbow/wrist so elbow seam stays watertight and joints match rendered pose
        upper_ang_c = base_ang1 + d_ang1
        fore_ang_c = base_ang2 + d_ang1 + d_ang2
        el_now = (sh_now[0] + math.cos(upper_ang_c) * l1, sh_now[1] + math.sin(upper_ang_c) * l1)
        wr_now = (el_now[0] + math.cos(fore_ang_c) * l2, el_now[1] + math.sin(fore_ang_c) * l2)
        fore_ang = fore_ang_c

        tap_push_y = tap_depth * 2.2
        wr_with_tap = (wr_now[0], wr_now[1] + tap_push_y)

        u1x, u1y = el0[0] - sh0[0], el0[1] - sh0[1]
        u1l = math.hypot(u1x, u1y) or 1.0
        u1 = (u1x / u1l, u1y / u1l)
        u2x, u2y = wr0[0] - el0[0], wr0[1] - el0[1]
        u2l = math.hypot(u2x, u2y) or 1.0
        u2 = (u2x / u2l, u2y / u2l)
        bx, by = u1[0] + u2[0], u1[1] + u2[1]
        bl = math.hypot(bx, by) or 1.0
        bisec = (bx / bl, by / bl)

        j_pts = np.asarray(
            [[sh_now[0], sh_now[1]], [el_now[0], el_now[1]], [wr_with_tap[0], wr_with_tap[1]]],
            dtype=np.float32,
        )
        j_world = self._apply_body_scale_and_squash(j_pts, frame)
        sh_w = (float(j_world[0, 0]), float(j_world[0, 1]))
        el_w = (float(j_world[1, 0]), float(j_world[1, 1]))
        wr_w = (float(j_world[2, 0]), float(j_world[2, 1]))
        fore_w_ang = math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0])
        want_hand_ang = math.atan2(approach_y, approach_x)
        wr_deg = _clamp(
            math.degrees(_wrap_rad(want_hand_ang - rest_hand_ang)) - math.degrees(d_ang1 + d_ang2),
            -40.0,
            40.0,
        )
        joints = {
            "shoulder": sh_w,
            "elbow": el_w,
            "wrist": wr_w,
            "forearm_angle": fore_w_ang,
            "hand_angle": fore_w_ang + math.radians(wr_deg),
            "wrist_deg": round(wr_deg, 3),
            "alpha": float(alpha),
        }
        return {
            "sh0": sh0,
            "el0": el0,
            "wr0": wr0,
            "sh_now": sh_now,
            "el_now": el_now,
            "wr_now": wr_now,
            "wr_with_tap": wr_with_tap,
            "d_ang1": d_ang1,
            "d_ang2": d_ang2,
            "l2_rest": l2_rest,
            "l2": l2,
            "base_ang2": base_ang2,
            "fore_ang": fore_ang,
            "tap_push_y": tap_push_y,
            "u2": u2,
            "bisec": bisec,
            "joints": joints,
        }

    def _deform_v6_sleeve(
        self,
        side: str,
        pts: np.ndarray,
        frame: dict[str, Any],
        *,
        compact_perch: bool = False,
        alpha: float = 1.0,
        layer_name: str = "",
    ) -> np.ndarray:
        arm_pose = frame.get("left_arm_pose" if side == "L" else "right_arm_pose") or {}
        is_chibi = self.manifest.get("skin") == "small-chibi"
        kin = self.arm_kin[side]
        def_target = kin["idleTarget"]
        tx = float(arm_pose.get("target_x", def_target[0]))
        ty = float(arm_pose.get("target_y", def_target[1]))
        if not is_chibi:
            tip_rest = (365.0, 766.5) if side == "L" else (621.0, 767.0)
        else:
            tip_rest = (float(def_target[0]), float(def_target[1]))

        # Inverse-map stage target through body_scale/hip_sway/body_tx/ty so fingertips land accurately on unscaled deskKbQuad
        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        hx, hy = self.hip_anchor
        tx_l = hx + (tx - hx) / bs if abs(bs - 1.0) > 1e-3 else tx
        ty_l = hy + (ty - hy) / bs if abs(bs - 1.0) > 1e-3 else ty
        hip_sway = float(frame.get("hip_sway", 0.0))
        if abs(hip_sway) > 1e-3:
            tx_l, ty_l = _rot_point((tx_l, ty_l), self.hip_anchor, -hip_sway * 0.45)
        btx = float(frame.get("body_tx", 0.0)) * 0.65
        bty = float(frame.get("body_ty", 0.0)) * 0.70
        dx_goal = tx_l - tip_rest[0] - btx
        dy_goal = ty_l - tip_rest[1] - bty

        # Shoulder-pinned C2 Hermite vertical-weight sleeve reach (un-stretched lower sleeve & cuff)
        sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
        el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
        wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))
        y_top = 548.0 if not is_chibi else (sh0[1] + 24.0)
        y_full = 705.0 if not is_chibi else (wr0[1] - 12.0)
        t_y = np.clip((pts[:, 1] - y_top) / max(1.0, y_full - y_top), 0.0, 1.0)
        w_y = t_y * t_y * (3.0 - 2.0 * t_y)

        wx = pts[:, 0] + btx + dx_goal * w_y
        wy = pts[:, 1] + bty + dy_goal * w_y

        # Subtle press squash (scaleY 0.94..0.97) on forearm/cuff + inward tilt for center keys (G/H/T/Y/B/N)
        tap_pulse = float(frame.get("left_tap_pulse" if side == "L" else "right_tap_pulse", 0.0))
        ctr_reach = float(frame.get("center_reach_left" if side == "L" else "center_reach_right", 0.0))
        if (tap_pulse > 0.02 or ctr_reach > 0.05) and not compact_perch and not is_chibi:
            t_sq = np.clip((pts[:, 1] - 640.0) / 90.0, 0.0, 1.0)
            w_sq = t_sq * t_sq * (3.0 - 2.0 * t_sq)
            sq_y = 1.0 - 0.048 * _clamp(tap_pulse, 0.0, 1.0)
            tip_y_now = tip_rest[1] + bty + dy_goal
            wy = wy + ((tip_y_now + (wy - tip_y_now) * sq_y) - wy) * w_sq

        # Subtle wrist tilt pivoted around tip_rest so fingertip stays pinned onto the target keycap
        tilt_extra = (1.0 if side == "L" else -1.0) * (-3.2 * ctr_reach * max(tap_pulse, 0.5)) if not compact_perch else 0.0
        tilt_deg = _clamp(-dx_goal * 0.045 + tilt_extra, -11.0, 11.0) if not compact_perch else 0.0
        if abs(tilt_deg) > 0.05 and not is_chibi:
            t_hand = np.clip((pts[:, 1] - 690.0) / 45.0, 0.0, 1.0)
            w_hand = t_hand * t_hand * (3.0 - 2.0 * t_hand)
            cx_r, cy_r = tip_rest[0] + btx + dx_goal, tip_rest[1] + bty + dy_goal
            rad = math.radians(tilt_deg)
            cr, sr = math.cos(rad), math.sin(rad)
            rx_d = wx - cx_r
            ry_d = wy - cy_r
            rot_x = cx_r + rx_d * cr - ry_d * sr
            rot_y = cy_r + rx_d * sr + ry_d * cr
            wx = wx + (rot_x - wx) * w_hand
            wy = wy + (rot_y - wy) * w_hand

        # Mask arm displacement by (1 - hair_weight) so shoulder hair follows continuous flowL/R instead
        hw = self._get_hair_weights(layer_name, pts.shape[0]) if layer_name else None
        if hw is not None:
            hair_base_x = pts[:, 0] + btx
            hair_base_y = pts[:, 1] + bty
            wx = wx * (1.0 - hw) + hair_base_x * hw
            wy = wy * (1.0 - hw) + hair_base_y * hw
            chains = (frame.get("hair_physics") or {}).get("chains") or {}
            if chains:
                fx_h, fy_h = self._sample_flow_field(pts, chains)
                wx += fx_h * hw
                wy += fy_h * hw

        # Keep last_arm_joints aligned with deformed wrist/elbow
        el_wy = _clamp((el0[1] - y_top) / max(1.0, y_full - y_top), 0.0, 1.0)
        el_wy = el_wy * el_wy * (3.0 - 2.0 * el_wy)
        j_pts = np.asarray(
            [
                [sh0[0] + btx, sh0[1] + bty],
                [el0[0] + btx + dx_goal * el_wy * 0.7, el0[1] + bty + dy_goal * el_wy],
                [wr0[0] + btx + dx_goal, wr0[1] + bty + dy_goal],
            ],
            dtype=np.float32,
        )
        j_w = self._apply_body_scale_and_squash(j_pts, frame)
        sh_w, el_w, wr_w = (float(j_w[0, 0]), float(j_w[0, 1])), (float(j_w[1, 0]), float(j_w[1, 1])), (float(j_w[2, 0]), float(j_w[2, 1]))
        fore_w_ang = math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0])
        self.last_arm_joints[side] = {
            "shoulder": sh_w,
            "elbow": el_w,
            "wrist": wr_w,
            "forearm_angle": fore_w_ang,
            "hand_angle": fore_w_ang + math.radians(tilt_deg),
            "wrist_deg": round(tilt_deg, 3),
            "alpha": float(alpha),
        }
        return self._apply_body_scale_and_squash(np.column_stack([wx, wy]).astype(np.float32), frame)

    def _deform_tail(self, pts: np.ndarray, frame: dict[str, Any], walking_in: bool) -> np.ndarray:
        out = pts.copy()
        tail_chain = frame.get("tail_chain") or [[0.0, 0.0, 0.0]] * 5
        spine = np.asarray(self.tail_spine, dtype=np.float32)  # (5, 2)
        # Project each vertex onto closest spine segment parameter u in [0, 4]
        seg_vecs = spine[1:] - spine[:-1]
        seg_lens_sq = np.maximum(1.0, np.sum(seg_vecs * seg_vecs, axis=1))
        best_u = np.zeros(out.shape[0], dtype=np.float32)
        best_d2 = np.full(out.shape[0], 1e12, dtype=np.float32)
        for seg_idx in range(4):
            a = spine[seg_idx]
            ab = seg_vecs[seg_idx]
            proj = np.clip(((out[:, 0] - a[0]) * ab[0] + (out[:, 1] - a[1]) * ab[1]) / seg_lens_sq[seg_idx], 0.0, 1.0)
            cx = a[0] + proj * ab[0]
            cy = a[1] + proj * ab[1]
            d2 = (out[:, 0] - cx) ** 2 + (out[:, 1] - cy) ** 2
            mask = d2 < best_d2
            best_d2[mask] = d2[mask]
            best_u[mask] = seg_idx + proj[mask]

        idx0 = np.clip(np.floor(best_u).astype(np.int32), 0, 3)
        frac = np.clip(best_u - idx0, 0.0, 1.0)
        chain_arr = np.asarray(tail_chain[:5], dtype=np.float32)
        root_w = np.clip(best_u / 4.0, 0.0, 1.0) ** 1.45
        angs = (chain_arr[idx0, 0] * (1.0 - frac) + chain_arr[idx0 + 1, 0] * frac) * root_w
        offs_x = (chain_arr[idx0, 1] * (1.0 - frac) + chain_arr[idx0 + 1, 1] * frac) * root_w
        offs_y = (chain_arr[idx0, 2] * (1.0 - frac) + chain_arr[idx0 + 1, 2] * frac) * root_w

        if walking_in:
            angs += math.sin(float(frame.get("t", 0.0)) * 14.0) * 0.09 * root_w
            offs_x -= 40.0

        root = spine[0]
        dx = out[:, 0] - root[0]
        dy = out[:, 1] - root[1]
        ca = np.cos(angs)
        sa = np.sin(angs)
        out[:, 0] = root[0] + dx * ca - dy * sa + offs_x
        out[:, 1] = root[1] + dx * sa + dy * ca + offs_y
        return self._warp_body_pts(out, frame, is_torso=False)

    def _deform_arm_chain(
        self, side: str, arm_pose: dict[str, Any], frame: dict[str, Any]
    ) -> dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]:
        kin = self.arm_kin[side]
        sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
        el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
        wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))

        sh_deg = float(arm_pose.get("shoulder_deg", 0.0))
        el_deg = float(arm_pose.get("elbow_deg", 0.0))
        wr_deg = float(arm_pose.get("wrist_deg", 0.0))
        tap_depth = float(arm_pose.get("tap_depth", 0.0))

        el1 = _rot_point(el0, sh0, sh_deg)
        wr_after_sh = _rot_point(wr0, sh0, sh_deg)
        wr1 = _rot_point(wr_after_sh, el1, el_deg)

        result: dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]] = {}
        # Upper arm
        ua_name = f"upper_arm_{side}"
        if ua_name in self._layer_grids:
            pts, uvs, tris, _ = self._layer_grids[ua_name]
            ua_pts = _rot_pts_2d(pts, sh0, sh_deg)
            result[ua_name] = (self._warp_body_pts(ua_pts, frame), uvs, tris)

        # Forearm
        fa_name = f"forearm_{side}"
        if fa_name in self._layer_grids:
            pts, uvs, tris, _ = self._layer_grids[fa_name]
            fa_pts = _rot_pts_2d(pts, el0, sh_deg + el_deg)
            fa_pts[:, 0] += el1[0] - el0[0]
            fa_pts[:, 1] += (el1[1] - el0[1]) + tap_depth * 2.5
            result[fa_name] = (self._warp_body_pts(fa_pts, frame), uvs, tris)

        # Hand
        ha_name = f"hand_{side}"
        if ha_name in self._layer_grids and not bool(frame.get("use_articulated_hands", True)):
            pts, uvs, tris, _ = self._layer_grids[ha_name]
            ha_pts = _rot_pts_2d(pts, wr0, sh_deg + el_deg + wr_deg)
            ha_pts[:, 0] += wr1[0] - wr0[0]
            ha_pts[:, 1] += (wr1[1] - wr0[1]) + tap_depth * 4.5
            result[ha_name] = (self._warp_body_pts(ha_pts, frame), uvs, tris)

        j_pts = np.asarray(
            [
                [sh0[0], sh0[1]],
                [el1[0], el1[1]],
                [wr1[0], wr1[1] + tap_depth * 2.5],
            ],
            dtype=np.float32,
        )
        j_world = self._warp_body_pts(j_pts, frame)
        reach_mix = _clamp(float(frame.get("reach_mix", 0.0)), 0.0, 1.0)
        reach_side = "R" if str(frame.get("reach_side") or "left") == "right" else "L"
        idle_g = _clamp(float(frame.get("idle_gesture_l" if side == "L" else "idle_gesture_r", 0.0)), 0.0, 1.0)
        arm_alpha = 0.0 if (idle_g > 0.005 or (reach_mix > 0.005 and reach_side == side) or float(frame.get("cute_fists_mix", 0.0)) > 0.005) else 1.0
        sh_w = (float(j_world[0, 0]), float(j_world[0, 1]))
        el_w = (float(j_world[1, 0]), float(j_world[1, 1]))
        wr_w = (float(j_world[2, 0]), float(j_world[2, 1]))
        self.last_arm_joints[side] = {
            "shoulder": sh_w,
            "elbow": el_w,
            "wrist": wr_w,
            "forearm_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]),
            "hand_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]) + math.radians(wr_deg),
            "wrist_deg": wr_deg,
            "alpha": float(arm_alpha),
        }

        return result

    def _apply_v6_eye_band_blink(
        self, pts: np.ndarray, blink_mix: float, wink_r: float
    ) -> np.ndarray:
        """Non-destructive Phase A vertical eye-band compression when expr_blink raster is absent."""
        out = pts.copy()
        for side in ("L", "R"):
            b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
            if b_eye <= 0.05:
                continue
            ap = self.eye_aperture.get(side) or {}
            ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
            ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
            erx = max(18.0, float(ap.get("rx", 24.0)))
            sigma_x = erx * 1.35
            sigma_y = 16.0
            dx = out[:, 0] - ecx
            dy = out[:, 1] - ecy
            w = np.exp(-(dx * dx) / (2.0 * sigma_x * sigma_x) - (dy * dy) / (2.0 * sigma_y * sigma_y))
            out[:, 1] -= dy * (0.55 * b_eye) * w
        return out

    def _compute_v6_active_layers(
        self,
        frame: dict[str, Any],
        available: Any,
        *,
        hide_desk_chair: bool,
        walking_in: bool,
        compact_perch: bool,
    ) -> tuple[list[tuple[str, float]], list[tuple[str, float]]]:
        expr_weights = frame.get("expr_weights") or {}
        blink_mix = _clamp(float(frame.get("blink_mix", 0.0)), 0.0, 1.0)
        wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)

        picked_expr: list[tuple[str, float]] = []
        remaining = 1.0
        for ename in ("expr_happy_purr", "expr_sleepy", "expr_comfort", "expr_curious", "expr_focus"):
            w = _clamp(float(expr_weights.get(ename, 0.0)), 0.0, 1.0)
            if ename in available and w > 0.01 and remaining > 0.01:
                a = min(w, remaining)
                picked_expr.append((ename, a))
                remaining -= a
        picked_expr.reverse()
        w_blink = _clamp(float(expr_weights.get("expr_blink", max(blink_mix, wink_r))), 0.0, 1.0)
        if "expr_blink" in available and w_blink > 0.01:
            picked_expr.append(("expr_blink", w_blink))

        pose_weights = frame.get("pose_weights") or {}
        picked_pose: list[tuple[str, float]] = []
        if not walking_in:
            if not hide_desk_chair:
                for pname in ("pose_left_tap", "pose_right_tap", "pose_both_tap", "pose_knead_kb"):
                    w = _clamp(float(pose_weights.get(pname, 0.0)), 0.0, 1.0)
                    if pname in available and w > 0.01:
                        picked_pose.append((pname, w))
            w_cf = _clamp(float(pose_weights.get("pose_cute_fists", 0.0)), 0.0, 1.0)
            if "pose_cute_fists" in available and w_cf > 0.01:
                picked_pose.append(("pose_cute_fists", w_cf))
        return picked_expr, picked_pose

    @staticmethod
    def resolve_v6_hybrid_alphas(
        manifest: dict[str, Any],
        active_poses: list[tuple[str, float]],
    ) -> tuple[float, float, float]:
        """Return (torso_alpha, idle_hand_L_alpha, idle_hand_R_alpha) for v6 hybrid overlays."""
        hybrid_overlay = manifest.get("posePatchMode") == "hybrid-overlay"
        replace_set = set(manifest.get("poseReplaceTorso") or ["pose_cute_fists"])
        max_pa = max((pa for _, pa in active_poses), default=0.0)
        rep_pa = max((pa for pn, pa in active_poses if pn in replace_set), default=0.0)
        hide_l = max(
            (pa for pn, pa in active_poses if pn in ("pose_right_tap", "pose_both_tap", "pose_knead_kb", "pose_cute_fists")),
            default=0.0,
        )
        hide_r = max(
            (pa for pn, pa in active_poses if pn in ("pose_left_tap", "pose_both_tap", "pose_knead_kb", "pose_cute_fists")),
            default=0.0,
        )
        torso_driver = rep_pa if hybrid_overlay else max_pa
        torso_alpha = 1.0 if torso_driver < 0.35 else max(0.0, (0.85 - torso_driver) / 0.50)
        idle_l_alpha = 1.0 if hide_l < 0.25 else max(0.0, (0.75 - hide_l) / 0.50)
        idle_r_alpha = 1.0 if hide_r < 0.25 else max(0.0, (0.75 - hide_r) / 0.50)
        return torso_alpha, idle_l_alpha, idle_r_alpha

    def build_render_passes(
        self, frame: dict[str, Any], *, compact_perch: bool = False, simplify_props: bool = False
    ) -> dict[str, Any]:
        """Compute deformed mesh batches and hardware eye-stencil descriptors for one frame."""
        walking_in = bool(frame.get("cat_visible", True)) and abs(float(frame.get("entrance_offset_x", 0.0))) > 1.5
        hide_desk_chair = compact_perch or walking_in or simplify_props or bool(frame.get("simplify_props", False))

        hair_p = frame.get("hair_physics") or {}
        happy_mix = _clamp(float(frame.get("happy_mix", 0.0)), 0.0, 1.0)
        blink_mix = _clamp(float(frame.get("blink_mix", 0.0)), 0.0, 1.0)
        squint_mix = _clamp(float(frame.get("squint_mix", 0.0)), 0.0, 1.0)
        blush_mix = _clamp(float(frame.get("blush_mix", 0.35)), 0.0, 1.0)
        brow_y = _clamp(float(frame.get("brow_y", 0.0)), -1.0, 1.0)
        dizzy_active = bool(frame.get("dizzy_active", False))

        back_meshes: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, float]] = []
        after_eyes_meshes: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, float]] = []
        eye_stencils: list[tuple[str, np.ndarray, float, list[tuple[str, np.ndarray, np.ndarray, np.ndarray, float]]]] = []

        def add_layer(
            target: list,
            name: str,
            pts: np.ndarray,
            alpha: float = 1.0,
        ) -> None:
            if alpha <= 0.01 or name not in self._layer_grids:
                return
            _, uvs, tris, _ = self._layer_grids[name]
            target.append((name, pts, uvs, tris, float(alpha)))

        if self.is_hybrid_v6:
            self.last_arm_joints = {"L": None, "R": None}
            bs = float((frame.get("milestone") or {}).get("body_scale", 1.0))
            hy = float(self.hip_anchor[1])
            pre_cut_y = hy + (self.desk_cut_y - hy) / max(0.25, bs)
            active_exprs, active_poses = self._compute_v6_active_layers(
                frame,
                self._layer_grids,
                hide_desk_chair=hide_desk_chair,
                walking_in=walking_in,
                compact_perch=compact_perch,
            )
            torso_alpha, idle_l_alpha, idle_r_alpha = self.resolve_v6_hybrid_alphas(self.manifest, active_poses)
            mg_early = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            if mg_early > 0.05 and not compact_perch and not walking_in:
                # Quickly clear idle_hand_R underneath pose_left_tap so two forearms never double-draw
                idle_r_alpha = min(idle_r_alpha, max(0.0, 1.0 - mg_early * 2.5))
            # 1. Tail behind chair_back (hidden root tucked behind chair_back z-order)
            if "tail" in self._layer_grids:
                grid = (
                    self._build_clipped_grid("tail", pre_cut_y)
                    if compact_perch
                    else self._layer_grids["tail"]
                )
                if grid is not None:
                    pts, uvs, tris, _ = grid
                    w_pts = self._deform_tail(pts, frame, walking_in)
                    if compact_perch:
                        w_pts[:, 1] = np.minimum(w_pts[:, 1], self.desk_cut_y)
                    back_meshes.append(
                        ("tail", w_pts, uvs, tris, 1.0)
                    )

            # 1b. Standalone anime desk tabletop behind chair armrests & character foreground
            if not hide_desk_chair:
                d_pts = np.asarray(
                    [[42.0, 718.0], [982.0, 718.0], [982.0, 973.0], [42.0, 973.0]],
                    dtype=np.float32,
                )
                d_uvs = np.asarray([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=np.float32)
                d_tris = np.asarray([0, 1, 2, 0, 2, 3], dtype=np.uint16)
                back_meshes.append(("prop_desk_table", d_pts, d_uvs, d_tris, 1.0))

            # 2. Chair back (omitted in compact_perch or walk_in; un-squashed 1.0x for continuous armrests)
            if not hide_desk_chair and "chair_back" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["chair_back"]
                cb_pts = pts.copy()
                cb_pts[:, 0] += float(frame.get("chair_tx", 0.0))
                cb_pts[:, 1] += float(frame.get("chair_ty", 0.0))
                cb_pts = self._apply_squash_and_entrance(
                    cb_pts, ent_x=0.0, ent_y=0.0, squash_x=1.0, squash_y=1.0
                )
                add_layer(back_meshes, "chair_back", cb_pts, 1.0)

            # 2b. Detached adult back-hair layer (fluffy volume bloom + root-pinned flow sway behind arms/torso)
            if "hair_back" in self._layer_grids:
                hb_grid = (
                    self._build_clipped_grid("hair_back", pre_cut_y)
                    if compact_perch
                    else self._layer_grids["hair_back"]
                )
                if hb_grid is not None:
                    h_pts, h_uvs, h_tris, _ = hb_grid
                    hb_out = h_pts.copy()
                    u_hb = np.clip((h_pts[:, 1] - 415.0) / 265.0, 0.0, 1.0)
                    chains_hb = (frame.get("hair_physics") or {}).get("chains") or {}
                    fdx_hb, fdy_hb = self._sample_flow_field(h_pts, chains_hb) if chains_hb else (np.zeros(h_pts.shape[0], dtype=np.float32), np.zeros(h_pts.shape[0], dtype=np.float32))
                    breath_hb = float(frame.get("breath", 0.0))
                    t_hb = float(frame.get("t", 0.0))
                    hb_mid_x = float(self.head_pivot[0])
                    fluff_s = 1.0 + 0.018 * (0.5 + 0.5 * breath_hb) * np.sin(u_hb * math.pi)
                    hb_out[:, 0] = (h_pts[:, 0] - hb_mid_x) * fluff_s + hb_mid_x
                    lock_wave = np.sin(t_hb * 1.65 + h_pts[:, 1] * 0.012 + h_pts[:, 0] * 0.006) * 2.4 * u_hb
                    hp_hb = frame.get("hair_physics") or {}
                    hb_dx = 9.5 * np.tanh((fdx_hb + float(hp_hb.get("back_x", 0.0)) * 0.45 * (u_hb ** 1.2) + lock_wave) / 9.5)
                    hb_dy = 5.0 * np.tanh((fdy_hb + breath_hb * 0.85 * (1.0 - u_hb * 0.45) + float(hp_hb.get("back_y", 0.0)) * 0.25 * u_hb) / 5.0)
                    # Match _warp_head_pts head_blend at the neck/shoulder seam so turning head never shears hair_back
                    neck_y_hb = float(self.neck_anchor[1])
                    hb_raw_m = np.clip((neck_y_hb + 40.0 - h_pts[:, 1]) / 56.0, 0.0, 1.0)
                    hb_blend = hb_raw_m * hb_raw_m * (3.0 - 2.0 * hb_raw_m)
                    btx_hb = float(frame.get("body_tx", 0.0)) * 0.65
                    bty_hb = float(frame.get("body_ty", 0.0)) * 0.70
                    hb_out[:, 0] += btx_hb + _clamp(float(frame.get("head_tx", 0.0)) - btx_hb, -7.5, 7.5) * hb_blend + hb_dx * np.clip(u_hb * 2.2, 0.0, 1.0)
                    hb_out[:, 1] += bty_hb + _clamp(float(frame.get("head_ty", 0.0)) - bty_hb, -5.0, 7.0) * hb_blend + hb_dy * np.clip(u_hb * 2.2, 0.0, 1.0)
                    ms_hb = frame.get("milestone") or {}
                    hs_hb = float(ms_hb.get("head_scale", 1.0))
                    bs_hb = float(ms_hb.get("body_scale", 1.0))
                    if abs(hs_hb - 1.0) > 1e-3 or abs(bs_hb - 1.0) > 1e-3:
                        # Blend smoothly between neck-anchored head_scale and hip-anchored body_scale (0px tear)
                        hx_hb, hy_hb = self.hip_anchor
                        nx_hb, ny_hb = self.neck_anchor
                        neck_sy_hb = (ny_hb - hy_hb) * (bs_hb - 1.0)
                        hb_x_b = hx_hb + (hb_out[:, 0] - hx_hb) * bs_hb
                        hb_y_b = hy_hb + (hb_out[:, 1] - hy_hb) * bs_hb
                        hb_x_h = nx_hb + (hb_out[:, 0] - nx_hb) * hs_hb
                        hb_y_h = ny_hb + (hb_out[:, 1] - ny_hb) * hs_hb + neck_sy_hb
                        hb_out[:, 0] = hb_x_b + (hb_x_h - hb_x_b) * hb_blend
                        hb_out[:, 1] = hb_y_b + (hb_y_h - hb_y_b) * hb_blend
                        hb_out = self._apply_squash_and_entrance(
                            hb_out,
                            ent_x=float(frame.get("entrance_offset_x", 0.0)),
                            ent_y=float(frame.get("entrance_hop_y", 0.0)),
                            squash_x=float(frame.get("squash_x", 1.0)),
                            squash_y=float(frame.get("squash_y", 1.0)),
                        )
                    else:
                        hb_out = self._apply_body_scale_and_squash(hb_out, frame)
                    if compact_perch:
                        hb_out[:, 1] = np.minimum(hb_out[:, 1], self.desk_cut_y)
                    back_meshes.append(("hair_back", hb_out, h_uvs, h_tris, 1.0))

            # 3. Torso body (+ optional Lv.1 bell_bow; fade outer sleeves behind moving v6 arms)
            back_v_alphas: dict[int, np.ndarray] = {}
            is_chibi_v6 = self.manifest.get("skin") == "small-chibi"
            if "torso_body" in self._layer_grids:
                grid = (
                    self._build_clipped_grid("torso_body", pre_cut_y)
                    if compact_perch
                    else self._layer_grids["torso_body"]
                )
                if grid is not None:
                    pts, uvs, tris, _ = grid
                    pts_t = pts
                    hw_t = None if compact_perch else self._get_hair_weights("torso_body", pts.shape[0])
                    chains_t = (frame.get("hair_physics") or {}).get("chains") or {}
                    if hw_t is not None and chains_t:
                        fx_t, fy_t = self._sample_flow_field(pts, chains_t)
                        pts_t = pts.copy()
                        pts_t[:, 0] += fx_t * hw_t
                        pts_t[:, 1] += fy_t * hw_t
                    w_pts = self._warp_body_pts(pts_t, frame, is_torso=True)
                    if compact_perch:
                        w_pts[:, 1] = np.minimum(w_pts[:, 1], self.desk_cut_y)
                    elif not is_chibi_v6:
                        lp = frame.get("left_arm_pose") or {}
                        rp = frame.get("right_arm_pose") or {}
                        dx_l = abs(float(lp.get("target_x", 365.0)) - 365.0)
                        dx_r = abs(float(rp.get("target_x", 621.0)) - 621.0)
                        hide_l = _clamp((dx_l - 18.0) / 34.0, 0.0, 1.0)
                        hide_r = _clamp((dx_r - 18.0) / 34.0, 0.0, 1.0)
                        mg_fade_r = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
                        if hide_l > 0.01 or hide_r > 0.01 or mg_fade_r > 0.01:
                            t_vy = np.clip((pts[:, 1] - 518.0) / 27.0, 0.0, 1.0)
                            vy_m = t_vy * t_vy * (3.0 - 2.0 * t_vy)
                            t_lx = np.clip((412.0 - pts[:, 0]) / 16.0, 0.0, 1.0)
                            t_rx = np.clip((pts[:, 0] - 588.0) / 16.0, 0.0, 1.0)
                            # Keep torso opaque up to x=602 during mouse grab so zero sliver opens beside pose_left_tap (x=599)
                            t_rx_mg = np.clip((pts[:, 0] - 602.0) / 14.0, 0.0, 1.0)
                            lx_m = t_lx * t_lx * (3.0 - 2.0 * t_lx)
                            rx_m = t_rx * t_rx * (3.0 - 2.0 * t_rx)
                            rx_mg_m = t_rx_mg * t_rx_mg * (3.0 - 2.0 * t_rx_mg)
                            t_vy_mg = np.clip((pts[:, 1] - 538.0) / 26.0, 0.0, 1.0)
                            vy_mg = t_vy_mg * t_vy_mg * (3.0 - 2.0 * t_vy_mg)
                            fade = np.maximum(np.maximum(lx_m * hide_l, rx_m * hide_r) * vy_m, rx_mg_m * mg_fade_r * vy_mg)
                            if hw_t is not None:
                                fade = fade * (1.0 - np.clip(hw_t * 2.0, 0.0, 1.0))
                            back_v_alphas[len(back_meshes)] = np.clip(1.0 - fade, 0.0, 1.0).astype(np.float32)
                    back_meshes.append(
                        (
                            "torso_body",
                            w_pts,
                            uvs,
                            tris,
                            float(torso_alpha),
                        )
                    )

            ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
            if (not walking_in) and (not bool(frame.get("squeezed"))) and ornament in ("bell_bow", "kitten_bows"):
                bb = self.geom.get("bellBow") or [self.hip_anchor[0], self.neck_anchor[1] + 38.0]
                bx = float(bb[0]) + float(frame.get("body_tx", 0.0)) * 0.65
                by = float(bb[1]) + float(frame.get("body_ty", 0.0)) * 0.70
                hw, hh = 36.0, 27.0
                b_pts = np.asarray(
                    [[bx - hw, by - hh], [bx + hw, by - hh], [bx + hw, by + hh], [bx - hw, by + hh]],
                    dtype=np.float32,
                )
                b_pts = _rot_pts_2d(b_pts, (bx, by), math.sin(float(frame.get("t", 0.0)) * 3.1) * 1.6)
                b_pts = self._warp_body_pts(b_pts, frame, is_torso=False)
                b_uvs = np.asarray([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=np.float32)
                b_tris = np.asarray([0, 1, 2, 0, 2, 3], dtype=np.uint16)
                back_meshes.append(("prop_bell_bow", b_pts, b_uvs, b_tris, 1.0))

            # 4. Ears & Head base
            p_ear_l = tuple(float(v) for v in self.pivots.get("ear_left", [416.0, 178.0]))
            p_ear_r = tuple(float(v) for v in self.pivots.get("ear_right", [578.0, 178.0]))
            if "ear_left" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["ear_left"]
                add_layer(
                    back_meshes,
                    "ear_left",
                    self._warp_head_pts(pts, "ear_left", frame, extra_rot=float(frame.get("ear_l_deg", 0.0)), extra_piv=p_ear_l),
                )
            if "ear_right" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["ear_right"]
                add_layer(
                    back_meshes,
                    "ear_right",
                    self._warp_head_pts(pts, "ear_right", frame, extra_rot=float(frame.get("ear_r_deg", 0.0)), extra_piv=p_ear_r),
                )

            wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
            if "head_base" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["head_base"]
                hb_src = (
                    self._apply_v6_eye_band_blink(pts, blink_mix, wink_r)
                    if ("expr_blink" not in self._layer_grids and (blink_mix > 0.05 or wink_r > 0.05))
                    else pts
                )
                add_layer(back_meshes, "head_base", self._warp_head_pts(hb_src, "head_base", frame))

            # 5. Active star-topology expr_* overlays (identical _warp_head_pts & depth 0.24)
            for ename, e_alpha in active_exprs:
                pts, _, _, _ = self._layer_grids[ename]
                add_layer(back_meshes, ename, self._warp_head_pts(pts, ename, frame), alpha=e_alpha)

            # 6. Ahoge
            p_ahoge = tuple(float(v) for v in self.pivots.get("ahoge", [496.0, 128.0]))
            if "ahoge" in self._layer_grids:
                pts, _, _, t_norm = self._layer_grids["ahoge"]
                add_layer(
                    after_eyes_meshes,
                    "ahoge",
                    self._warp_head_pts(
                        pts,
                        "ahoge",
                        frame,
                        extra_rot=float(frame.get("ahoge_deg", 0.0)),
                        extra_piv=p_ahoge,
                        tip_sway_x=float(hair_p.get("ahoge_x", 0.0)) * 0.55,
                        tip_sway_y=float(hair_p.get("ahoge_y", 0.0)) * 0.55,
                        t_norm=t_norm,
                        pin_bottom=True,
                    ),
                )

            # 7. Keyboard foreground (omitted in compact_perch or walk_in)
            kb_drop = 0.0 if hide_desk_chair else (
                max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
                + float(frame.get("kb_tap_offset", 0.0))
            )
            if not hide_desk_chair and "keyboard_fg" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["keyboard_fg"]
                kb_pts = pts.copy()
                kb_pts[:, 1] += kb_drop
                add_layer(after_eyes_meshes, "keyboard_fg", kb_pts, 1.0)

            # 7b. Native idle sleeves (C2 shoulder-pinned reach across full keyboard width)
            chains_p = (frame.get("hair_physics") or {}).get("chains") or {}
            after_eyes_v_alphas: dict[int, np.ndarray] = {}
            for side, hname, ha in (("L", "idle_hand_L", idle_l_alpha), ("R", "idle_hand_R", idle_r_alpha)):
                if hname not in self._layer_grids:
                    self.last_arm_joints[side] = self._solve_v6_sleeve_ik(
                        side, frame, compact_perch=compact_perch, alpha=ha
                    )["joints"]
                    continue
                if ha <= 0.01:
                    self.last_arm_joints[side] = self._solve_v6_sleeve_ik(
                        side, frame, compact_perch=compact_perch, alpha=ha
                    )["joints"]
                    continue
                grid = self._build_clipped_grid(hname, pre_cut_y) if compact_perch else self._layer_grids[hname]
                if grid is None:
                    self.last_arm_joints[side] = self._solve_v6_sleeve_ik(
                        side, frame, compact_perch=compact_perch, alpha=ha
                    )["joints"]
                    continue
                pts, uvs, tris, _ = grid
                w_pts = self._deform_v6_sleeve(side, pts, frame, compact_perch=compact_perch, alpha=ha, layer_name=hname)
                if compact_perch:
                    w_pts[:, 1] = np.minimum(w_pts[:, 1], self.desk_cut_y)
                after_eyes_meshes.append((hname, w_pts, uvs, tris, float(ha)))

            # 8. Active star-topology pose_* overlays (continuous hair flow + mouse grab pad sweep on pose_left_tap)
            mouse_grab = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            msw_x = float(frame.get("mouse_sweep_x", 0.0))
            msw_y = float(frame.get("mouse_sweep_y", 0.0))
            mtilt = float(frame.get("mouse_tilt_deg", 0.0))
            mclick = float(frame.get("mouse_click_flash", 0.0))
            for pname, p_alpha in active_poses:
                pose_a = min(1.0, float(p_alpha) * 1.18)
                if pose_a <= 0.01 or pname not in self._layer_grids:
                    continue
                grid = (
                    self._build_clipped_grid(pname, pre_cut_y)
                    if compact_perch
                    else self._layer_grids[pname]
                )
                if grid is None:
                    continue
                pts, uvs, tris, _ = grid
                pts_in = pts
                hw_p = None if compact_perch else self._get_hair_weights(pname, pts.shape[0])
                if hw_p is not None and chains_p:
                    fx_p, fy_p = self._sample_flow_field(pts, chains_p)
                    pts_in = pts.copy()
                    pts_in[:, 0] += fx_p * hw_p
                    pts_in[:, 1] += fy_p * hw_p
                if pname == "pose_left_tap" and mouse_grab > 0.01 and not compact_perch:
                    # Pivot-rotate viewer-RIGHT arm + white mouse smoothly around shoulder (604, 468) at (0, 0) base
                    from pet_core import MOUSE_ARM_PIVOT, compute_mouse_arm_transform
                    rot_m, dy_m, _wx, _wy = compute_mouse_arm_transform(msw_x, msw_y, mclick)
                    pts_in = pts_in.copy()
                    t_my = np.clip((pts[:, 1] - 480.0) / 240.0, 0.0, 1.0)
                    w_my = t_my * t_my * (3.0 - 2.0 * t_my)
                    r_pts = _rot_pts_2d(pts_in, MOUSE_ARM_PIVOT, rot_m)
                    pts_in[:, 0] = r_pts[:, 0]
                    pts_in[:, 1] = r_pts[:, 1] + dy_m * w_my
                w_pts = self._warp_body_pts(pts_in, frame, is_torso=False)
                if compact_perch:
                    w_pts[:, 1] = np.minimum(w_pts[:, 1], self.desk_cut_y)
                elif pname in ("pose_left_tap", "pose_right_tap"):
                    # Soften upper crossfade across y=518..558 so zero horizontal tone step shows across the gold bow
                    t_up = np.clip((pts[:, 1] - 518.0) / 40.0, 0.0, 1.0)
                    up_m = (t_up * t_up * (3.0 - 2.0 * t_up)).astype(np.float32)
                    if hw_p is not None:
                        up_m = np.maximum(up_m, np.clip(hw_p * 2.0, 0.0, 1.0).astype(np.float32))
                    after_eyes_v_alphas[len(after_eyes_meshes)] = up_m
                after_eyes_meshes.append(
                    (
                        pname,
                        w_pts,
                        uvs,
                        tris,
                        float(pose_a),
                    )
                )

            return {
                "back_meshes": back_meshes,
                "back_v_alphas": back_v_alphas,
                "eye_stencils": [],
                "after_eyes_meshes": after_eyes_meshes,
                "after_eyes_v_alphas": after_eyes_v_alphas,
            }

        # 1. Chair back (omitted in compact_perch or walk_in)
        if not hide_desk_chair and "chair_back" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["chair_back"]
            cb_pts = pts.copy()
            cb_pts[:, 0] += float(frame.get("chair_tx", 0.0))
            cb_pts[:, 1] += float(frame.get("chair_ty", 0.0))
            cb_pts = self._apply_squash_and_entrance(
                cb_pts, ent_x=0.0, ent_y=0.0, squash_x=1.0, squash_y=1.0
            )
            add_layer(back_meshes, "chair_back", cb_pts, 1.0)

        # 2. 5-Node curved tail
        if "tail" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["tail"]
            add_layer(back_meshes, "tail", self._deform_tail(pts, frame, walking_in), 1.0)

        # 3. Back hair (2D head acceleration + drag inertia)
        if "hair_back" in self._layer_grids:
            pts, _, _, t_norm = self._layer_grids["hair_back"]
            hb_pts = self._warp_head_pts(
                pts,
                "hair_back",
                frame,
                extra_tx=-float(frame.get("look_x", 0.0)) * 2.2 + float(hair_p.get("back_x", frame.get("hair_back_dx", 0.0))) * 0.5,
                extra_ty=float(hair_p.get("back_y", 0.0)) * 0.5,
                tip_sway_x=float(hair_p.get("back_x", 0.0)) * 0.9,
                tip_sway_y=float(hair_p.get("back_y", 0.0)) * 0.8,
                t_norm=t_norm,
            )
            add_layer(back_meshes, "hair_back", hb_pts, 1.0)

        # 4. Upper arms (behind torso_body)
        reach_mix = _clamp(float(frame.get("reach_mix", 0.0)), 0.0, 1.0)
        reach_side = "R" if str(frame.get("reach_side") or "left") == "right" else "L"
        idle_gl = _clamp(float(frame.get("idle_gesture_l", 0.0)), 0.0, 1.0)
        idle_gr = _clamp(float(frame.get("idle_gesture_r", 0.0)), 0.0, 1.0)
        cute_fists_on = float(frame.get("cute_fists_mix", 0.0)) > 0.005
        arm_alpha_l = 0.0 if (idle_gl > 0.005 or (reach_mix > 0.005 and reach_side == "L") or cute_fists_on) else 1.0
        arm_alpha_r = 0.0 if (idle_gr > 0.005 or (reach_mix > 0.005 and reach_side == "R") or cute_fists_on) else 1.0
        arms_l = self._deform_arm_chain("L", frame.get("left_arm_pose") or {}, frame) if self.has_3joint else {}
        arms_r = self._deform_arm_chain("R", frame.get("right_arm_pose") or {}, frame) if self.has_3joint else {}
        for ua_name in ("upper_arm_L", "upper_arm_R"):
            is_l = ua_name.endswith("_L")
            src = arms_l if is_l else arms_r
            a_ua = arm_alpha_l if is_l else arm_alpha_r
            if ua_name in src and a_ua > 0.01:
                pts, uvs, tris = src[ua_name]
                back_meshes.append((ua_name, pts, uvs, tris, a_ua))

        # 5. Torso body (+ collar bell bow behind head/ears!)
        if "torso_body" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["torso_body"]
            add_layer(back_meshes, "torso_body", self._warp_body_pts(pts, frame, is_torso=True), 1.0)

        ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
        if (not walking_in) and (not bool(frame.get("squeezed"))) and ornament in ("bell_bow", "kitten_bows"):
            bb = self.geom.get("bellBow") or [512.0, 456.0]
            bx = float(bb[0]) + float(frame.get("body_tx", 0.0)) * 0.65
            by = float(bb[1]) + float(frame.get("body_ty", 0.0)) * 0.70
            hw, hh = 36.0, 27.0
            b_pts = np.asarray(
                [[bx - hw, by - hh], [bx + hw, by - hh], [bx + hw, by + hh], [bx - hw, by + hh]],
                dtype=np.float32,
            )
            b_pts = _rot_pts_2d(b_pts, (bx, by), math.sin(float(frame.get("t", 0.0)) * 3.1) * 1.6)
            b_pts = self._warp_body_pts(b_pts, frame, is_torso=False)
            b_uvs = np.asarray([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]], dtype=np.float32)
            b_tris = np.asarray([0, 1, 2, 0, 2, 3], dtype=np.uint16)
            back_meshes.append(("prop_bell_bow", b_pts, b_uvs, b_tris, 1.0))

        # 6. Ears & Head base
        p_ear_l = tuple(float(v) for v in self.pivots.get("ear_left", [418.0, 165.0]))
        p_ear_r = tuple(float(v) for v in self.pivots.get("ear_right", [606.0, 165.0]))
        if "ear_left" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["ear_left"]
            add_layer(
                back_meshes,
                "ear_left",
                self._warp_head_pts(pts, "ear_left", frame, extra_rot=float(frame.get("ear_l_deg", 0.0)), extra_piv=p_ear_l),
            )
        if "ear_right" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["ear_right"]
            add_layer(
                back_meshes,
                "ear_right",
                self._warp_head_pts(pts, "ear_right", frame, extra_rot=float(frame.get("ear_r_deg", 0.0)), extra_piv=p_ear_r),
            )
        if "head_base" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["head_base"]
            add_layer(back_meshes, "head_base", self._warp_head_pts(pts, "head_base", frame))

        # 7. Eyes (v5 stencil-clipped vs legacy v2 fallback)
        if self.is_v5:
            if "blush" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["blush"]
                add_layer(back_meshes, "blush", self._warp_head_pts(pts, "blush", frame), alpha=blush_mix)

            wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
            eye_open_alpha = (1.0 - happy_mix) if not dizzy_active else 0.0
            iris_dx = float(frame.get("iris_dx", 0.0))
            iris_dy = float(frame.get("iris_dy", 0.0))
            thetas = np.linspace(0.0, 2.0 * math.pi, 25, endpoint=True, dtype=np.float32)

            if eye_open_alpha > 0.01:
                for side in ("L", "R"):
                    b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                    ap = self.eye_aperture.get(side) or {"cx": 453.5, "cy": 328.2, "rx": 24.5, "ry": 21.5}
                    ap_cx = float(ap["cx"])
                    ap_cy = float(ap["cy"]) + b_eye * 3.5
                    ap_rx = float(ap["rx"]) * 1.04
                    open_scale = max(0.02, 1.0 - (b_eye ** 0.85) * 0.98) * (1.0 - squint_mix * 0.28)
                    ap_ry = float(ap["ry"]) * open_scale

                    ring = np.empty((1 + len(thetas), 2), dtype=np.float32)
                    ring[0] = (ap_cx, ap_cy)
                    ring[1:, 0] = ap_cx + np.cos(thetas) * ap_rx
                    ring[1:, 1] = ap_cy + np.sin(thetas) * ap_ry
                    warped_ap = self._warp_head_pts(ring, f"sclera_{side}", frame)

                    eye_layers: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, float]] = []
                    for lname, dx, dy in (
                        (f"sclera_{side}", 0.0, 0.0),
                        (f"eye_iris_{side}", iris_dx, iris_dy),
                        (f"eye_highlight_{side}", iris_dx * 1.15, iris_dy * 1.15),
                    ):
                        if lname in self._layer_grids:
                            pts, uvs, tris, _ = self._layer_grids[lname]
                            eye_layers.append(
                                (lname, self._warp_head_pts(pts, lname, frame, extra_tx=dx, extra_ty=dy), uvs, tris, eye_open_alpha)
                            )
                    eye_stencils.append((side, warped_ap, eye_open_alpha, eye_layers))

                # Eyelids on top of stencil-clipped eyes
                for side in ("L", "R"):
                    b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                    up_name = f"eyelid_upper_{side}"
                    lo_name = f"eyelid_lower_{side}"
                    if up_name in self._layer_grids:
                        pts, _, _, t_norm = self._layer_grids[up_name]
                        drop_y = b_eye * 34.0 + squint_mix * 7.0
                        pts_d = pts.copy()
                        pts_d[:, 1] += (0.25 + 0.75 * t_norm) * drop_y
                        add_layer(after_eyes_meshes, up_name, self._warp_head_pts(pts_d, up_name, frame), alpha=eye_open_alpha)
                    if lo_name in self._layer_grids:
                        pts, _, _, t_norm = self._layer_grids[lo_name]
                        lift_y = -(b_eye * 9.0 + squint_mix * 6.0)
                        pts_d = pts.copy()
                        pts_d[:, 1] += (0.30 + 0.70 * (1.0 - t_norm)) * lift_y
                        add_layer(after_eyes_meshes, lo_name, self._warp_head_pts(pts_d, lo_name, frame), alpha=eye_open_alpha)

                if min(blink_mix, max(blink_mix, wink_r)) > 0.72 and "eyes_blink" in self._layer_grids:
                    pts, _, _, _ = self._layer_grids["eyes_blink"]
                    bl_alpha = ((min(blink_mix, max(blink_mix, wink_r)) - 0.72) / 0.28) * eye_open_alpha
                    add_layer(after_eyes_meshes, "eyes_blink", self._warp_head_pts(pts, "eyes_blink", frame), alpha=bl_alpha)

            # Brows
            for b_name in ("brow_L", "brow_R"):
                if b_name in self._layer_grids:
                    pts, _, _, _ = self._layer_grids[b_name]
                    add_layer(
                        after_eyes_meshes,
                        b_name,
                        self._warp_head_pts(pts, b_name, frame, extra_ty=-brow_y * 5.0),
                        alpha=1.0,
                    )

            # Mouth + Happy face blend
            viseme = str(frame.get("mouth_viseme") or "closed")
            mouth_name = f"mouth_{viseme}"
            if mouth_name not in self._layer_grids:
                mouth_name = "mouth_closed"
            mouth_open = _clamp(float(frame.get("mouth_open_y", 0.0)), 0.0, 1.0)
            speaking = mouth_open > 0.14 and viseme != "closed"

            if happy_mix > 0.01 and not dizzy_active and "face_happy" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["face_happy"]
                add_layer(after_eyes_meshes, "face_happy", self._warp_head_pts(pts, "face_happy", frame), alpha=happy_mix)

            mouth_alpha = 1.0 if speaking else max(0.0, 1.0 - happy_mix * 0.85)
            if mouth_alpha > 0.02 and mouth_name in self._layer_grids:
                pts, _, _, t_norm = self._layer_grids[mouth_name]
                pts_m = pts.copy()
                if mouth_name != "mouth_closed":
                    mpiv = self.pivots.get(mouth_name, [511.5, 385.0])
                    pts_m[:, 1] = float(mpiv[1]) + (pts_m[:, 1] - float(mpiv[1])) * (0.82 + 0.36 * mouth_open)
                add_layer(after_eyes_meshes, mouth_name, self._warp_head_pts(pts_m, mouth_name, frame), alpha=mouth_alpha)
        else:
            # Legacy v2 fallback (e.g. starry-academy skin)
            iris_dx = float(frame.get("iris_dx", 0.0))
            iris_dy = float(frame.get("iris_dy", 0.0))
            for ir_name in ("eye_iris_L", "eye_iris_R"):
                if ir_name in self._layer_grids:
                    pts, _, _, _ = self._layer_grids[ir_name]
                    add_layer(back_meshes, ir_name, self._warp_head_pts(pts, ir_name, frame, extra_tx=iris_dx, extra_ty=iris_dy))
            if "eye_lids_mask" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["eye_lids_mask"]
                add_layer(after_eyes_meshes, "eye_lids_mask", self._warp_head_pts(pts, "eye_lids_mask", frame))
            if blink_mix > 0.01 and happy_mix < 0.98 and "eyes_blink" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["eyes_blink"]
                add_layer(after_eyes_meshes, "eyes_blink", self._warp_head_pts(pts, "eyes_blink", frame), alpha=blink_mix * (1.0 - happy_mix))
            if happy_mix > 0.01 and not dizzy_active and "face_happy" in self._layer_grids:
                pts, _, _, _ = self._layer_grids["face_happy"]
                add_layer(after_eyes_meshes, "face_happy", self._warp_head_pts(pts, "face_happy", frame), alpha=happy_mix)

        # 8. Side hair locks, front bangs (ON TOP of eyes/brows!), ahoge
        p_lock_l = tuple(float(v) for v in self.pivots.get("hair_lock_left", [398.0, 345.0]))
        p_lock_r = tuple(float(v) for v in self.pivots.get("hair_lock_right", [624.0, 345.0]))
        p_ahoge = tuple(float(v) for v in self.pivots.get("ahoge", [506.0, 106.0]))

        if "hair_lock_left" in self._layer_grids:
            pts, _, _, t_norm = self._layer_grids["hair_lock_left"]
            add_layer(
                after_eyes_meshes,
                "hair_lock_left",
                self._warp_head_pts(
                    pts,
                    "hair_lock_left",
                    frame,
                    extra_rot=float(frame.get("lock_l_deg", 0.0)),
                    extra_piv=p_lock_l,
                    tip_sway_x=float(hair_p.get("lock_l_x", 0.0)) * 0.45,
                    tip_sway_y=float(hair_p.get("lock_l_y", 0.0)) * 0.45,
                    t_norm=t_norm,
                ),
            )
        if "hair_lock_right" in self._layer_grids:
            pts, _, _, t_norm = self._layer_grids["hair_lock_right"]
            add_layer(
                after_eyes_meshes,
                "hair_lock_right",
                self._warp_head_pts(
                    pts,
                    "hair_lock_right",
                    frame,
                    extra_rot=float(frame.get("lock_r_deg", 0.0)),
                    extra_piv=p_lock_r,
                    tip_sway_x=float(hair_p.get("lock_r_x", 0.0)) * 0.45,
                    tip_sway_y=float(hair_p.get("lock_r_y", 0.0)) * 0.45,
                    t_norm=t_norm,
                ),
            )
        if "hair_bangs_front" in self._layer_grids:
            pts, _, _, t_norm = self._layer_grids["hair_bangs_front"]
            add_layer(
                after_eyes_meshes,
                "hair_bangs_front",
                self._warp_head_pts(
                    pts,
                    "hair_bangs_front",
                    frame,
                    tip_sway_x=float(hair_p.get("bangs_x", 0.0)) * 0.6,
                    tip_sway_y=float(hair_p.get("bangs_y", 0.0)) * 0.6,
                    t_norm=t_norm,
                ),
            )
        if "ahoge" in self._layer_grids:
            pts, _, _, t_norm = self._layer_grids["ahoge"]
            add_layer(
                after_eyes_meshes,
                "ahoge",
                self._warp_head_pts(
                    pts,
                    "ahoge",
                    frame,
                    extra_rot=float(frame.get("ahoge_deg", 0.0)),
                    extra_piv=p_ahoge,
                    tip_sway_x=float(hair_p.get("ahoge_x", 0.0)) * 0.55,
                    tip_sway_y=float(hair_p.get("ahoge_y", 0.0)) * 0.55,
                    t_norm=t_norm,
                    pin_bottom=True,
                ),
            )

        # 9. Keyboard foreground (omitted in compact_perch or walk_in)
        kb_drop = 0.0 if hide_desk_chair else (
            max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 1.65
            + float(frame.get("kb_tap_offset", 0.0))
        )
        if not hide_desk_chair and "keyboard_fg" in self._layer_grids:
            pts, _, _, _ = self._layer_grids["keyboard_fg"]
            kb_pts = pts.copy()
            kb_pts[:, 1] += kb_drop
            add_layer(after_eyes_meshes, "keyboard_fg", kb_pts, 1.0)

        # 10. Hands & Forearms IN FRONT OF keyboard_fg (hand first so cuff overlaps wrist cleanly!)
        if self.has_3joint:
            use_art = bool(frame.get("use_articulated_hands", True))
            for is_l, side_dict, a_arm in ((True, arms_l, arm_alpha_l), (False, arms_r, arm_alpha_r)):
                if a_arm <= 0.01:
                    continue
                parts = ("forearm_L",) if (is_l and use_art) else (("forearm_R",) if (not is_l and use_art) else ("hand_L", "hand_R", "forearm_L", "forearm_R"))
                for part in parts:
                    if part in side_dict:
                        pts, uvs, tris = side_dict[part]
                        after_eyes_meshes.append((part, pts, uvs, tris, a_arm))
        else:
            l_name = "arm_left_tap" if (not walking_in and frame.get("left_down")) else "arm_left_idle"
            r_name = "arm_right_tap" if (not walking_in and frame.get("right_down")) else "arm_right_idle"
            for aname, is_down, pulse, sign, a_arm in (
                (l_name, bool(frame.get("left_down")), float(frame.get("left_tap_pulse", 0.0)), -1.0, arm_alpha_l),
                (r_name, bool(frame.get("right_down")), float(frame.get("right_tap_pulse", 0.0)), 1.0, arm_alpha_r),
            ):
                if a_arm > 0.01 and aname in self._layer_grids:
                    pts, _, _, _ = self._layer_grids[aname]
                    ap = pts.copy()
                    if is_down and not walking_in:
                        ap[:, 0] += sign * pulse * 1.5
                        ap[:, 1] += pulse * 3.5 + float(frame.get("body_ty", 0.0)) * 0.5
                    else:
                        ap[:, 1] += -float(frame.get("breath", 0.0)) * 1.1 + float(frame.get("body_ty", 0.0)) * 0.5
                    add_layer(after_eyes_meshes, aname, self._warp_body_pts(ap, frame), alpha=a_arm)

        return {
            "back_meshes": back_meshes,
            "eye_stencils": eye_stencils,
            "after_eyes_meshes": after_eyes_meshes,
        }


class GpuOffscreenArtMeshRenderer:
    """Native PyQt6.QtOpenGL offscreen FBO renderer with hardware stencil eye clipping."""

    def __init__(self) -> None:
        self._surface: QOffscreenSurface | None = None
        self._ctx: QOpenGLContext | None = None
        self._gl: Any = None
        self._prog: QOpenGLShaderProgram | None = None
        self._vbo: QOpenGLBuffer | None = None
        self._ibo: QOpenGLBuffer | None = None
        self._vbo_capacity: int = 0
        self._ibo_capacity: int = 0
        self._tex: QOpenGLTexture | None = None
        self._fbo: QOpenGLFramebufferObject | None = None
        self._atlas_image: QImage | None = None
        self._desk_image: QImage | None = None
        self._desk_tex: QOpenGLTexture | None = None
        self._bell_image: QImage | None = None
        self._bell_tex: QOpenGLTexture | None = None
        self._bell_rendered_last: bool = False
        self._deformer: ArtMeshDeformer | None = None
        self._ready = False
        self._failed = False
        self._init_permanently_failed = False
        self._transient_failures = 0
        self._gpu_retry_after = 0.0
        self._last_error: str | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}
        self._pos_loc = -1
        self._uv_loc = -1
        self._alpha_loc = -1

    @property
    def is_ready(self) -> bool:
        return self._ready and not self._failed

    def set_atlas(self, atlas_path: Path, manifest: dict[str, Any]) -> None:
        self._deformer = ArtMeshDeformer(manifest)
        self._bell_rendered_last = False
        img = QImage(str(atlas_path))
        if img.isNull() and atlas_path.suffix.lower() == ".webp":
            png_path = atlas_path.with_suffix(".png")
            if png_path.exists():
                img = QImage(str(png_path))
        if img.isNull():
            self._failed = True
            self._last_error = f"Failed to load atlas: {atlas_path}"
            return
        if img.format() != QImage.Format.Format_RGBA8888:
            img = img.convertToFormat(QImage.Format.Format_RGBA8888)
        self._atlas_image = img
        if self._deformer is not None:
            try:
                ptr = img.constBits()
                ptr.setsize(img.sizeInBytes())
                bpl = img.bytesPerLine()
                raw_buf = np.frombuffer(ptr, dtype=np.uint8).reshape(img.height(), bpl)
                rgba_arr = raw_buf[:, : img.width() * 4].reshape(img.height(), img.width(), 4).copy()
                self._deformer.set_atlas_rgba(rgba_arr)
            except Exception as exc:
                _LOG.debug("GPU atlas RGBA extraction failed: %s", exc)
        self._bell_image = None
        self._desk_image = None
        for ext in (".webp", ".png"):
            dp = Path(atlas_path).parent / f"prop-desk-table{ext}"
            if dp.exists():
                dimg = QImage(str(dp))
                if not dimg.isNull():
                    if dimg.format() != QImage.Format.Format_RGBA8888:
                        dimg = dimg.convertToFormat(QImage.Format.Format_RGBA8888)
                    self._desk_image = dimg
                    break
        for ext in (".webp", ".png"):
            bp = Path(atlas_path).parent / f"prop-bell-bow{ext}"
            if bp.exists():
                bimg = QImage(str(bp))
                if not bimg.isNull():
                    if bimg.format() != QImage.Format.Format_RGBA8888:
                        bimg = bimg.convertToFormat(QImage.Format.Format_RGBA8888)
                    self._bell_image = bimg
                    break
        if self._ready and self._ctx is not None and self._surface is not None:
            if self._ctx.makeCurrent(self._surface):
                try:
                    self._upload_texture()
                finally:
                    self._ctx.doneCurrent()

    def _upload_texture(self) -> None:
        if self._atlas_image is None:
            return
        self._tex = None
        tex = QOpenGLTexture(self._atlas_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
        tex.setMinMagFilters(
            QOpenGLTexture.Filter.LinearMipMapLinear,
            QOpenGLTexture.Filter.Linear,
        )
        tex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
        self._tex = tex
        self._bell_tex = None
        self._desk_tex = None
        if self._desk_image is not None:
            dtex = QOpenGLTexture(self._desk_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
            dtex.setMinMagFilters(
                QOpenGLTexture.Filter.LinearMipMapLinear,
                QOpenGLTexture.Filter.Linear,
            )
            dtex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
            self._desk_tex = dtex
        if self._bell_image is not None:
            btex = QOpenGLTexture(self._bell_image, QOpenGLTexture.MipMapGeneration.GenerateMipMaps)
            btex.setMinMagFilters(
                QOpenGLTexture.Filter.LinearMipMapLinear,
                QOpenGLTexture.Filter.Linear,
            )
            btex.setWrapMode(QOpenGLTexture.WrapMode.ClampToEdge)
            self._bell_tex = btex

    def can_attempt(self) -> bool:
        return (not self._init_permanently_failed) and (not self._failed) and time.monotonic() >= self._gpu_retry_after

    def _ensure_init(self) -> bool:
        if self._init_permanently_failed or self._failed:
            return False
        if time.monotonic() < self._gpu_retry_after:
            return False
        if self._ready:
            return True
        ctx_bound = False
        ctx: QOpenGLContext | None = None
        surf: QOffscreenSurface | None = None
        try:
            fmt = QSurfaceFormat()
            fmt.setVersion(2, 0)
            fmt.setAlphaBufferSize(8)
            fmt.setStencilBufferSize(8)
            fmt.setDepthBufferSize(16)

            surf = QOffscreenSurface()
            surf.setFormat(fmt)
            surf.create()
            if not surf.isValid():
                self._init_permanently_failed = True
                self._failed = True
                return False

            ctx = QOpenGLContext()
            ctx.setFormat(fmt)
            if not ctx.create() or not ctx.makeCurrent(surf):
                self._init_permanently_failed = True
                self._failed = True
                return False
            ctx_bound = True

            gl = QOpenGLVersionFunctionsFactory.get(QOpenGLVersionProfile(fmt), ctx)
            if gl is None:
                self._init_permanently_failed = True
                self._failed = True
                return False

            prog = QOpenGLShaderProgram()
            if not prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Vertex, _VERT_SHADER):
                raise RuntimeError(prog.log())
            if not prog.addShaderFromSourceCode(QOpenGLShader.ShaderTypeBit.Fragment, _FRAG_SHADER):
                raise RuntimeError(prog.log())
            if not prog.link():
                raise RuntimeError(prog.log())

            vbo = QOpenGLBuffer(QOpenGLBuffer.Type.VertexBuffer)
            vbo.create()
            ibo = QOpenGLBuffer(QOpenGLBuffer.Type.IndexBuffer)
            ibo.create()

            self._surface = surf
            self._ctx = ctx
            self._gl = gl
            self._prog = prog
            self._vbo = vbo
            self._ibo = ibo
            self._vbo_capacity = 0
            self._ibo_capacity = 0
            self._pos_loc = prog.attributeLocation("a_pos")
            self._uv_loc = prog.attributeLocation("a_uv")
            self._alpha_loc = prog.attributeLocation("a_alpha")
            self._upload_texture()
            self._ready = True
            self._transient_failures = 0
            return True
        except Exception as exc:
            self._last_error = str(exc)
            self._transient_failures += 1
            if self._transient_failures >= 5:
                self._init_permanently_failed = True
                self._failed = True
            else:
                self._gpu_retry_after = time.monotonic() + 3.0
            self.cleanup()
            return False
        finally:
            if ctx_bound and ctx is not None:
                try:
                    ctx.doneCurrent()
                except Exception as exc:
                    _LOG.debug("GPU init doneCurrent failed: %s", exc)
            if not self._ready and self._surface is None and surf is not None:
                try:
                    surf.destroy()
                except Exception as exc:
                    _LOG.debug("GPU init surface destroy failed: %s", exc)

    def _draw_mesh(
        self,
        pts: np.ndarray,
        uvs: np.ndarray,
        tris: np.ndarray,
        opacity: float,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        clip_max_world_y: float | None = None,
        v_alphas: np.ndarray | None = None,
    ) -> None:
        gl = self._gl
        prog = self._prog
        vbo = self._vbo
        ibo = self._ibo
        if gl is None or prog is None or vbo is None or ibo is None:
            return

        # Convert 1024-base coords to GL NDC (flip Y so top of canvas maps to top of fbo.toImage())
        n = pts.shape[0]
        vdata = np.empty((n, 5), dtype=np.float32)
        vdata[:, 0] = ((pts[:, 0] - cx) / 512.0) * zoom_x
        vdata[:, 1] = -((pts[:, 1] - cy) / 512.0) * zoom_y
        vdata[:, 2] = uvs[:, 0]
        vdata[:, 3] = uvs[:, 1]
        vdata[:, 4] = v_alphas if (v_alphas is not None and v_alphas.shape[0] == n) else 1.0

        raw_v = vdata.tobytes()
        raw_i = tris.tobytes()
        vbo.bind()
        if len(raw_v) > self._vbo_capacity:
            new_vcap = max(4096, len(raw_v))
            pad_v = new_vcap - len(raw_v)
            vbo.allocate(raw_v if pad_v == 0 else raw_v + (b"\x00" * pad_v), new_vcap)
            self._vbo_capacity = new_vcap
        else:
            vbo.write(0, raw_v, len(raw_v))
        ibo.bind()
        if len(raw_i) > self._ibo_capacity:
            new_icap = max(4096, len(raw_i))
            pad_i = new_icap - len(raw_i)
            ibo.allocate(raw_i if pad_i == 0 else raw_i + (b"\x00" * pad_i), new_icap)
            self._ibo_capacity = new_icap
        else:
            ibo.write(0, raw_i, len(raw_i))

        clip_min_ndc_y = (
            -((float(clip_max_world_y) - cy) / 512.0) * zoom_y
            if clip_max_world_y is not None
            else -9.0
        )

        prog.enableAttributeArray(self._pos_loc)
        prog.enableAttributeArray(self._uv_loc)
        prog.enableAttributeArray(self._alpha_loc)
        prog.setAttributeBuffer(self._pos_loc, GL_FLOAT, 0, 2, 20)
        prog.setAttributeBuffer(self._uv_loc, GL_FLOAT, 8, 2, 20)
        prog.setAttributeBuffer(self._alpha_loc, GL_FLOAT, 16, 1, 20)
        prog.setUniformValue("u_mode", 0)
        prog.setUniformValue("u_opacity", float(opacity))
        prog.setUniformValue("u_clip_min_ndc_y", float(clip_min_ndc_y))
        gl.glDrawElements(
            GL_TRIANGLES,
            int(tris.size),
            GL_UNSIGNED_SHORT,
            sip.voidptr(0, int(tris.nbytes)),
        )

    def _draw_stencil_fan(
        self,
        ring_pts: np.ndarray,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
    ) -> None:
        gl = self._gl
        prog = self._prog
        vbo = self._vbo
        if gl is None or prog is None or vbo is None:
            return
        n = ring_pts.shape[0]
        vdata = np.zeros((n, 5), dtype=np.float32)
        vdata[:, 0] = ((ring_pts[:, 0] - cx) / 512.0) * zoom_x
        vdata[:, 1] = -((ring_pts[:, 1] - cy) / 512.0) * zoom_y
        vdata[:, 4] = 1.0
        raw_v = vdata.tobytes()
        vbo.bind()
        if len(raw_v) > self._vbo_capacity:
            new_vcap = max(4096, len(raw_v))
            pad_v = new_vcap - len(raw_v)
            vbo.allocate(raw_v if pad_v == 0 else raw_v + (b"\x00" * pad_v), new_vcap)
            self._vbo_capacity = new_vcap
        else:
            vbo.write(0, raw_v, len(raw_v))
        prog.enableAttributeArray(self._pos_loc)
        prog.enableAttributeArray(self._uv_loc)
        prog.enableAttributeArray(self._alpha_loc)
        prog.setAttributeBuffer(self._pos_loc, GL_FLOAT, 0, 2, 20)
        prog.setAttributeBuffer(self._uv_loc, GL_FLOAT, 8, 2, 20)
        prog.setAttributeBuffer(self._alpha_loc, GL_FLOAT, 16, 1, 20)
        prog.setUniformValue("u_mode", 1)
        prog.setUniformValue("u_opacity", 1.0)
        prog.setUniformValue("u_clip_min_ndc_y", -9.0)
        gl.glDrawArrays(GL_TRIANGLE_FAN, 0, n)

    def render_image(
        self,
        width: int,
        height: int,
        frame: dict[str, Any],
        *,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> QImage | None:
        """Render deformed character meshes into an offscreen premultiplied RGBA QImage."""
        if self._deformer is None or not self._ensure_init():
            return None
        if self._ctx is None or self._surface is None or self._tex is None or self._prog is None:
            return None

        w = max(16, int(width))
        h = max(16, int(height))
        ctx_bound = False
        try:
            if not self._ctx.makeCurrent(self._surface):
                return None
            ctx_bound = True

            if self._fbo is None or self._fbo.size() != QSize(w, h):
                fbo_fmt = QOpenGLFramebufferObjectFormat()
                fbo_fmt.setAttachment(QOpenGLFramebufferObject.Attachment.CombinedDepthStencil)
                self._fbo = QOpenGLFramebufferObject(w, h, fbo_fmt)
            if not self._fbo.isValid() or not self._fbo.bind():
                return None

            gl = self._gl
            gl.glViewport(0, 0, w, h)
            gl.glClearColor(0.0, 0.0, 0.0, 0.0)
            gl.glClearStencil(0)
            gl.glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT | GL_STENCIL_BUFFER_BIT)

            gl.glEnable(GL_BLEND)
            gl.glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA)

            self._prog.bind()
            self._tex.bind(0)
            self._prog.setUniformValue("u_tex", 0)

            passes = self._deformer.build_render_passes(frame, compact_perch=compact_perch)
            self.last_arm_joints = dict(self._deformer.last_arm_joints)

            perch_cut_y = (
                self._deformer.desk_cut_y
                if (compact_perch and self._deformer.is_hybrid_v6)
                else None
            )
            draw_back = pass_stage in ("all", "under_hands")
            if draw_back:
                bell_drawn = False
                back_va = passes.get("back_v_alphas") or {}
                for idx_b, (lname, pts, uvs, tris, alpha) in enumerate(passes["back_meshes"]):
                    if alpha <= 0.01:
                        continue
                    clip_y = perch_cut_y if lname in ("tail", "torso_body") else None
                    if lname == "prop_desk_table":
                        if self._desk_tex is not None:
                            self._desk_tex.bind(0)
                            self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=None)
                            self._tex.bind(0)
                        continue
                    if lname == "prop_bell_bow":
                        if self._bell_tex is not None:
                            self._bell_tex.bind(0)
                            self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=clip_y)
                            self._tex.bind(0)
                            bell_drawn = True
                        continue
                    self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy, clip_max_world_y=clip_y, v_alphas=back_va.get(idx_b))
                self._bell_rendered_last = bell_drawn

                # Hardware stencil clipping for eye apertures
                for _, ap_pts, _, eye_layers in passes["eye_stencils"]:
                    gl.glEnable(GL_STENCIL_TEST)
                    gl.glClearStencil(0)
                    gl.glClear(GL_STENCIL_BUFFER_BIT)
                    gl.glColorMask(False, False, False, False)
                    gl.glStencilFunc(GL_ALWAYS, 1, 0xFF)
                    gl.glStencilOp(GL_REPLACE, GL_REPLACE, GL_REPLACE)
                    self._draw_stencil_fan(ap_pts, zoom_x, zoom_y, cx, cy)

                    gl.glColorMask(True, True, True, True)
                    gl.glStencilFunc(GL_EQUAL, 1, 0xFF)
                    gl.glStencilOp(GL_KEEP, GL_KEEP, GL_KEEP)
                    for _, pts, uvs, tris, alpha in eye_layers:
                        self._draw_mesh(pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy)
                    gl.glDisable(GL_STENCIL_TEST)

            ae_va = passes.get("after_eyes_v_alphas") or {}
            for idx_ae, (lname, pts, uvs, tris, alpha) in enumerate(passes["after_eyes_meshes"]):
                if alpha <= 0.01:
                    continue
                is_hand_layer = lname in ("idle_hand_L", "idle_hand_R") or lname.startswith("pose_")
                if pass_stage == "under_hands" and is_hand_layer:
                    continue
                if pass_stage == "hands_only" and not is_hand_layer:
                    continue
                clip_y = perch_cut_y if lname.startswith("pose_") else None
                self._draw_mesh(
                    pts, uvs, tris, alpha, zoom_x, zoom_y, cx, cy,
                    clip_max_world_y=clip_y, v_alphas=ae_va.get(idx_ae),
                )

            if self._vbo is not None:
                self._vbo.release()
            if self._ibo is not None:
                self._ibo.release()
            self._tex.release()
            self._prog.release()
            self._fbo.release()

            img = self._fbo.toImage()
            self._transient_failures = 0

            # Preserve exact premultiplied alpha bytes if driver returns non-premultiplied enum
            if img.format() == QImage.Format.Format_ARGB32:
                img.reinterpretAsFormat(QImage.Format.Format_ARGB32_Premultiplied)
            elif img.format() == QImage.Format.Format_RGBA8888:
                img.reinterpretAsFormat(QImage.Format.Format_RGBA8888_Premultiplied)
            elif img.format() != QImage.Format.Format_ARGB32_Premultiplied:
                img = img.convertToFormat(QImage.Format.Format_ARGB32_Premultiplied)
            return img
        except Exception as exc:
            self._last_error = str(exc)
            self._transient_failures += 1
            if self._transient_failures >= 5:
                self._init_permanently_failed = True
                self._failed = True
            else:
                self._gpu_retry_after = time.monotonic() + 3.0
                if ctx_bound and self._ctx is not None:
                    try:
                        self._ctx.doneCurrent()
                        ctx_bound = False
                    except Exception as exc:
                        _LOG.debug("GPU recovery doneCurrent failed: %s", exc)
                self.cleanup()
            return None
        finally:
            if ctx_bound and self._ctx is not None:
                try:
                    self._ctx.doneCurrent()
                except Exception as exc:
                    _LOG.debug("GPU render doneCurrent failed: %s", exc)

    def cleanup(self) -> None:
        try:
            if self._ctx is not None and self._surface is not None:
                if self._ctx.makeCurrent(self._surface):
                    try:
                        if self._vbo is not None:
                            self._vbo.destroy()
                        if self._ibo is not None:
                            self._ibo.destroy()
                        self._tex = None
                        self._bell_tex = None
                        self._fbo = None
                        self._prog = None
                    finally:
                        self._ctx.doneCurrent()
        except Exception as exc:
            _LOG.debug("GPU cleanup error: %s", exc)
        self._vbo = None
        self._ibo = None
        self._vbo_capacity = 0
        self._ibo_capacity = 0
        self._tex = None
        self._bell_tex = None
        self._fbo = None
        self._prog = None
        self._gl = None
        if self._surface is not None:
            try:
                self._surface.destroy()
            except Exception as exc:
                _LOG.debug("GPU cleanup surface destroy failed: %s", exc)
        self._surface = None
        self._ctx = None
        self._ready = False


class SoftwareArtMeshRenderer:
    """Pure QPainter + QTransform + QPainterPath eye-aperture stencil fallback renderer."""

    def __init__(self) -> None:
        self.manifest: dict[str, Any] = {}
        self.layer_pixmaps: dict[str, tuple[QPixmap, tuple[int, int, int, int]]] = {}
        self._bell_pix: QPixmap | None = None
        self._desk_pix: QPixmap | None = None
        self._bell_rendered_last: bool = False
        self.deformer: ArtMeshDeformer | None = None
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    def set_atlas(self, atlas_path: Path, manifest: dict[str, Any]) -> None:
        self.manifest = manifest or {}
        self.deformer = ArtMeshDeformer(self.manifest)
        self._bell_pix = None
        self._desk_pix = None
        self._bell_rendered_last = False
        for ext in (".webp", ".png"):
            dp = Path(atlas_path).parent / f"prop-desk-table{ext}"
            if dp.exists():
                dpix = QPixmap(str(dp))
                if not dpix.isNull():
                    self._desk_pix = dpix
                    break
        for ext in (".webp", ".png"):
            bp = Path(atlas_path).parent / f"prop-bell-bow{ext}"
            if bp.exists():
                bpix = QPixmap(str(bp))
                if not bpix.isNull():
                    self._bell_pix = bpix
                    break
        pix = QPixmap(str(atlas_path))
        if pix.isNull() and atlas_path.suffix.lower() == ".webp":
            png_path = atlas_path.with_suffix(".png")
            if png_path.exists():
                pix = QPixmap(str(png_path))
        self.layer_pixmaps = {}
        if pix.isNull():
            return
        if self.deformer is not None:
            try:
                simg = pix.toImage()
                if simg.format() != QImage.Format.Format_RGBA8888:
                    simg = simg.convertToFormat(QImage.Format.Format_RGBA8888)
                ptr = simg.constBits()
                ptr.setsize(simg.sizeInBytes())
                bpl = simg.bytesPerLine()
                raw_buf = np.frombuffer(ptr, dtype=np.uint8).reshape(simg.height(), bpl)
                rgba_arr = raw_buf[:, : simg.width() * 4].reshape(simg.height(), simg.width(), 4).copy()
                self.deformer.set_atlas_rgba(rgba_arr)
            except Exception as exc:
                _LOG.debug("Software atlas RGBA extraction failed: %s", exc)
        for name, meta in (self.manifest.get("layers") or {}).items():
            ax, ay, aw, ah = (int(v) for v in meta["atlas"])
            ox, oy, ow, oh = (int(v) for v in meta["orig"])
            self.layer_pixmaps[name] = (pix.copy(ax, ay, aw, ah), (ox, oy, ow, oh))

    def render_to_painter(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        frame: dict[str, Any],
        *,
        zoom_x: float,
        zoom_y: float,
        cx: float,
        cy: float,
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> None:
        if self.deformer is None or not self.layer_pixmaps:
            return
        sw, sh = stage_rect.width(), stage_rect.height()
        if sw <= 1.0 or sh <= 1.0:
            return

        def to_px_x(bx: float) -> float:
            return ((((bx - cx) / 512.0) * zoom_x) * 0.5 + 0.5) * sw

        def to_px_y(by: float) -> float:
            return ((((by - cy) / 512.0) * zoom_y) * 0.5 + 0.5) * sh

        px_sx = (sw * 0.5 * zoom_x) / 512.0
        px_sy = (sh * 0.5 * zoom_y) / 512.0
        walking_in = bool(frame.get("cat_visible", True)) and abs(float(frame.get("entrance_offset_x", 0.0))) > 1.5
        hide_desk_chair = compact_perch or walking_in or bool(frame.get("simplify_props", False))

        painter.save()
        painter.translate(stage_rect.left(), stage_rect.top())
        painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform, True)

        ms = frame.get("milestone") or {}
        bs = float(ms.get("body_scale", 1.0))
        hs = float(ms.get("head_scale", 1.0))
        ent_x = float(frame.get("entrance_offset_x", 0.0))
        ent_y = float(frame.get("entrance_hop_y", 0.0))
        sq_x = float(frame.get("squash_x", 1.0))
        sq_y = float(frame.get("squash_y", 1.0))
        hip = self.deformer.hip_anchor
        neck = self.deformer.neck_anchor
        head_pv = self.deformer.head_pivot
        neck_shift_y = (neck[1] - hip[1]) * (bs - 1.0)

        def apply_xform(*, mode: str = "none", head_warp: bool = False, rot: float = 0.0, piv: tuple[float, float] | None = None) -> None:
            if abs(ent_x) > 1e-3 or abs(ent_y) > 1e-3:
                painter.translate(ent_x * px_sx, ent_y * px_sy)
            if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
                ax, ay = to_px_x(hip[0]), to_px_y(self.deformer.squash_anchor_y)
                painter.translate(ax, ay)
                painter.scale(sq_x, sq_y)
                painter.translate(-ax, -ay)
            if mode in ("hair_back", "head"):
                painter.translate(0.0, neck_shift_y * px_sy)
            if mode == "body" and abs(bs - 1.0) > 1e-3:
                ax, ay = to_px_x(hip[0]), to_px_y(hip[1])
                painter.translate(ax, ay)
                painter.scale(bs, bs)
                painter.translate(-ax, -ay)
            elif mode == "head" and abs(hs - 1.0) > 1e-3:
                ax, ay = to_px_x(neck[0]), to_px_y(neck[1])
                painter.translate(ax, ay)
                painter.scale(hs, hs)
                painter.translate(-ax, -ay)
            elif mode == "hair_back" and (abs(hs - 1.0) > 1e-3 or abs(bs - 1.0) > 1e-3):
                ax, ay = to_px_x(neck[0]), to_px_y(neck[1])
                painter.translate(ax, ay)
                painter.scale(hs, (hs + bs) * 0.5)
                painter.translate(-ax, -ay)
            if head_warp:
                hx, hy = to_px_x(head_pv[0] + float(frame.get("head_tx", 0.0))), to_px_y(head_pv[1] + float(frame.get("head_ty", 0.0)))
                painter.translate(hx, hy)
                painter.rotate(float(frame.get("head_rot_deg", 0.0)))
                painter.translate(-to_px_x(head_pv[0]), -to_px_y(head_pv[1]))
            if abs(rot) > 1e-3 and piv is not None:
                px, py = to_px_x(piv[0]), to_px_y(piv[1])
                painter.translate(px, py)
                painter.rotate(rot)
                painter.translate(-px, -py)

        def draw_sprite(
            name: str,
            *,
            tx: float = 0.0,
            ty: float = 0.0,
            rot: float = 0.0,
            piv: tuple[float, float] | None = None,
            alpha: float = 1.0,
            mode: str = "none",
            head_warp: bool = False,
        ) -> None:
            if alpha <= 0.01 or name not in self.layer_pixmaps:
                return
            pix, (ox, oy, ow, oh) = self.layer_pixmaps[name]
            painter.save()
            painter.setOpacity(painter.opacity() * _clamp(alpha, 0.0, 1.0))
            apply_xform(mode=mode, head_warp=head_warp, rot=rot, piv=piv)
            dest = QRectF(to_px_x(ox + tx), to_px_y(oy + ty), ow * px_sx, oh * px_sy)
            painter.drawPixmap(dest, pix, QRectF(0, 0, pix.width(), pix.height()))
            painter.restore()

        pivots = self.manifest.get("pivots") or {}
        hair_p = frame.get("hair_physics") or {}
        happy_mix = _clamp(float(frame.get("happy_mix", 0.0)), 0.0, 1.0)
        blink_mix = _clamp(float(frame.get("blink_mix", 0.0)), 0.0, 1.0)
        squint_mix = _clamp(float(frame.get("squint_mix", 0.0)), 0.0, 1.0)
        blush_mix = _clamp(float(frame.get("blush_mix", 0.35)), 0.0, 1.0)
        dizzy_active = bool(frame.get("dizzy_active", False))

        if self.deformer.is_hybrid_v6:
            self.last_arm_joints = {"L": None, "R": None}
            active_exprs, active_poses = self.deformer._compute_v6_active_layers(
                frame,
                self.layer_pixmaps,
                hide_desk_chair=hide_desk_chair,
                walking_in=walking_in,
                compact_perch=compact_perch,
            )
            torso_alpha, idle_l_alpha, idle_r_alpha = self.deformer.resolve_v6_hybrid_alphas(self.manifest, active_poses)
            mg_early_sw = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            if mg_early_sw > 0.05 and not compact_perch and not walking_in:
                idle_r_alpha = min(idle_r_alpha, max(0.0, 1.0 - mg_early_sw * 2.5))
            if pass_stage in ("all", "under_hands"):
                tail_chain = frame.get("tail_chain") or [[0.0, 0.0, 0.0]] * 5
                tail_ang = math.degrees(float(tail_chain[2][0])) if len(tail_chain) >= 3 else 0.0
                tail_ox = float(tail_chain[2][1]) if len(tail_chain) >= 3 else 0.0
                tail_oy = float(tail_chain[2][2]) if len(tail_chain) >= 3 else 0.0
                if compact_perch:
                    painter.save()
                    painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                draw_sprite(
                    "tail",
                    tx=tail_ox + (-40.0 if walking_in else 0.0),
                    ty=tail_oy,
                    rot=tail_ang,
                    piv=tuple(float(v) for v in pivots.get("tail", [742, 600])),
                    mode="body",
                )
                if compact_perch:
                    painter.restore()
                if not hide_desk_chair and self._desk_pix is not None and not self._desk_pix.isNull():
                    painter.drawPixmap(
                        QRectF(to_px_x(42.0), to_px_y(718.0), 940.0 * px_sx, 255.0 * px_sy),
                        self._desk_pix,
                        QRectF(0, 0, self._desk_pix.width(), self._desk_pix.height()),
                    )
                if not hide_desk_chair:
                    draw_sprite("chair_back", tx=float(frame.get("chair_tx", 0.0)), ty=float(frame.get("chair_ty", 0.0)))
                if "hair_back" in self.layer_pixmaps:
                    draw_sprite(
                        "hair_back",
                        tx=float(hair_p.get("back_x", 0.0)) * 0.45,
                        ty=float(hair_p.get("back_y", 0.0)) * 0.25,
                        mode="hair_back",
                    )

                if torso_alpha > 0.01:
                    if compact_perch:
                        painter.save()
                        painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                    draw_sprite("torso_body", tx=float(frame.get("body_tx", 0.0)) * 0.65, ty=float(frame.get("body_ty", 0.0)) * 0.7, alpha=torso_alpha, mode="body")
                    if compact_perch:
                        painter.restore()
                self._bell_rendered_last = False
                ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
                if (
                    (not walking_in)
                    and (not bool(frame.get("squeezed")))
                    and ornament in ("bell_bow", "kitten_bows")
                    and self._bell_pix is not None
                    and not self._bell_pix.isNull()
                ):
                    bb = self.deformer.geom.get("bellBow") or [self.deformer.hip_anchor[0], self.deformer.neck_anchor[1] + 38.0]
                    bx = float(bb[0]) + float(frame.get("body_tx", 0.0)) * 0.65
                    by = float(bb[1]) + float(frame.get("body_ty", 0.0)) * 0.70
                    painter.save()
                    apply_xform(mode="body")
                    painter.translate(to_px_x(bx), to_px_y(by))
                    painter.rotate(math.sin(float(frame.get("t", 0.0)) * 3.1) * 1.6)
                    bw, bh = 72.0 * px_sx, 54.0 * px_sy
                    painter.drawPixmap(QRectF(-bw * 0.5, -bh * 0.5, bw, bh), self._bell_pix, QRectF(0, 0, self._bell_pix.width(), self._bell_pix.height()))
                    painter.restore()
                    self._bell_rendered_last = True

                draw_sprite("ear_left", rot=float(frame.get("ear_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_left", [416, 178])), mode="head", head_warp=True)
                draw_sprite("ear_right", rot=float(frame.get("ear_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_right", [578, 178])), mode="head", head_warp=True)
                draw_sprite("head_base", mode="head", head_warp=True)

                wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
                if "expr_blink" not in self.layer_pixmaps and "head_base" in self.layer_pixmaps and (blink_mix > 0.05 or wink_r > 0.05):
                    hpix, (hox, hoy, how, hoh) = self.layer_pixmaps["head_base"]
                    for side in ("L", "R"):
                        b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                        if b_eye <= 0.05:
                            continue
                        ap = self.deformer.eye_aperture.get(side) or {}
                        ecx = float(ap.get("cx", 440.0 if side == "L" else 551.0))
                        ecy = float(ap.get("cy", 300.0 if side == "L" else 294.0))
                        erx = max(18.0, float(ap.get("rx", 24.0))) * 1.15
                        band_h = 32.0
                        sx0 = max(0.0, ecx - erx - hox)
                        sy0 = max(0.0, ecy - band_h * 0.5 - hoy)
                        sx1 = min(float(how), ecx + erx - hox)
                        sy1 = min(float(hoh), ecy + band_h * 0.5 - hoy)
                        if sx1 > sx0 and sy1 > sy0:
                            comp = 1.0 - 0.55 * b_eye
                            src_r = QRectF(
                                sx0 * (hpix.width() / max(1.0, float(how))),
                                sy0 * (hpix.height() / max(1.0, float(hoh))),
                                (sx1 - sx0) * (hpix.width() / max(1.0, float(how))),
                                (sy1 - sy0) * (hpix.height() / max(1.0, float(hoh))),
                            )
                            half_dh = (sy1 - sy0) * 0.5 * comp
                            dst_r = QRectF(to_px_x(hox + sx0), to_px_y(ecy - half_dh), (sx1 - sx0) * px_sx, half_dh * 2.0 * px_sy)
                            painter.save()
                            apply_xform(mode="head", head_warp=True)
                            painter.drawPixmap(dst_r, hpix, src_r)
                            painter.restore()

                for ename, e_alpha in active_exprs:
                    draw_sprite(ename, alpha=e_alpha, mode="head", head_warp=True)

                draw_sprite("ahoge", rot=float(frame.get("ahoge_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ahoge", [496, 128])), mode="head", head_warp=True)
                if not hide_desk_chair:
                    kb_drop = (
                        max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 0.55
                        + float(frame.get("kb_tap_offset", 0.0))
                    )
                    draw_sprite("keyboard_fg", ty=kb_drop)
            if pass_stage == "under_hands":
                painter.restore()
                return

            hip_sway = float(frame.get("hip_sway", 0.0))
            for side, hname, ha in (("L", "idle_hand_L", idle_l_alpha), ("R", "idle_hand_R", idle_r_alpha)):
                sol = self.deformer._solve_v6_sleeve_ik(side, frame, compact_perch=compact_perch, alpha=ha)
                self.last_arm_joints[side] = sol["joints"]
                if ha <= 0.01 or hname not in self.layer_pixmaps:
                    continue
                pix, (ox, oy, ow, oh) = self.layer_pixmaps[hname]
                sh0 = sol["sh0"]
                el0 = sol["el0"]
                sh_now = sol["sh_now"]
                el_now = sol["el_now"]
                wr_with_tap = sol["wr_with_tap"]
                d_ang1 = sol["d_ang1"]
                l2_rest = sol["l2_rest"]
                base_ang2 = sol["base_ang2"]
                bx_u, by_u = sol["bisec"]
                px_u, py_u = -by_u, bx_u

                def _draw_sleeve_piece(piece: str) -> None:
                    painter.save()
                    painter.setOpacity(painter.opacity() * _clamp(ha, 0.0, 1.0))
                    if compact_perch:
                        painter.setClipRect(
                            QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))),
                            Qt.ClipOperation.IntersectClip,
                        )
                    apply_xform(mode="body")
                    if abs(hip_sway) > 1e-3:
                        painter.translate(to_px_x(hip[0]), to_px_y(hip[1]))
                        painter.rotate(hip_sway * 0.45)
                        painter.translate(-to_px_x(hip[0]), -to_px_y(hip[1]))
                    if piece == "upper":
                        painter.translate(to_px_x(sh_now[0]), to_px_y(sh_now[1]))
                        painter.rotate(math.degrees(d_ang1))
                        painter.translate(-to_px_x(sh0[0]), -to_px_y(sh0[1]))
                        clip_pts = (
                            (el0[0] + bx_u * 4.0 - px_u * 1200.0, el0[1] + by_u * 4.0 - py_u * 1200.0),
                            (el0[0] + bx_u * 4.0 + px_u * 1200.0, el0[1] + by_u * 4.0 + py_u * 1200.0),
                            (el0[0] - bx_u * 1200.0 + px_u * 1200.0, el0[1] - by_u * 1200.0 + py_u * 1200.0),
                            (el0[0] - bx_u * 1200.0 - px_u * 1200.0, el0[1] - by_u * 1200.0 - py_u * 1200.0),
                        )
                    else:
                        fdx = wr_with_tap[0] - el_now[0]
                        fdy = wr_with_tap[1] - el_now[1]
                        l2_eff = max(1.0, math.hypot(fdx, fdy))
                        fore_tap_ang = math.atan2(fdy, fdx)
                        painter.translate(to_px_x(el_now[0]), to_px_y(el_now[1]))
                        painter.rotate(math.degrees(fore_tap_ang))
                        painter.scale(l2_eff / max(1.0, l2_rest), 1.0)
                        painter.rotate(-math.degrees(base_ang2))
                        painter.translate(-to_px_x(el0[0]), -to_px_y(el0[1]))
                        clip_pts = (
                            (el0[0] - bx_u * 4.0 - px_u * 1200.0, el0[1] - by_u * 4.0 - py_u * 1200.0),
                            (el0[0] - bx_u * 4.0 + px_u * 1200.0, el0[1] - by_u * 4.0 + py_u * 1200.0),
                            (el0[0] + bx_u * 1200.0 + px_u * 1200.0, el0[1] + by_u * 1200.0 + py_u * 1200.0),
                            (el0[0] + bx_u * 1200.0 - px_u * 1200.0, el0[1] + by_u * 1200.0 - py_u * 1200.0),
                        )
                    cpath = QPainterPath()
                    cpath.addPolygon(QPolygonF([QPointF(to_px_x(p[0]), to_px_y(p[1])) for p in clip_pts]))
                    painter.setClipPath(cpath, Qt.ClipOperation.IntersectClip)
                    painter.drawPixmap(
                        QRectF(to_px_x(ox), to_px_y(oy), ow * px_sx, oh * px_sy),
                        pix,
                        QRectF(0, 0, pix.width(), pix.height()),
                    )
                    painter.restore()

                _draw_sleeve_piece("upper")
                _draw_sleeve_piece("fore")

            mouse_grab_sw = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
            msw_x_sw = float(frame.get("mouse_sweep_x", 0.0))
            msw_y_sw = float(frame.get("mouse_sweep_y", 0.0))
            mtilt_sw = float(frame.get("mouse_tilt_deg", 0.0))
            mclick_sw = float(frame.get("mouse_click_flash", 0.0))
            for pname, p_alpha in active_poses:
                pose_a = min(1.0, float(p_alpha) * 1.18)
                if pose_a <= 0.01:
                    continue
                painter.save()
                if compact_perch:
                    painter.setClipRect(QRectF(0.0, 0.0, sw, max(0.0, to_px_y(self.deformer.desk_cut_y))), Qt.ClipOperation.IntersectClip)
                if pname == "pose_left_tap" and mouse_grab_sw > 0.01 and not compact_perch:
                    from pet_core import MOUSE_ARM_PIVOT, compute_mouse_arm_transform
                    rot_sw, dy_sw, _wx, _wy = compute_mouse_arm_transform(msw_x_sw, msw_y_sw, mclick_sw)
                    draw_sprite(pname, tx=0.0, ty=dy_sw * 0.5, rot=rot_sw, piv=MOUSE_ARM_PIVOT, alpha=pose_a, mode="body")
                else:
                    draw_sprite(pname, alpha=pose_a, mode="body")
                painter.restore()

            painter.restore()
            return

        if not hide_desk_chair:
            draw_sprite("chair_back", tx=float(frame.get("chair_tx", 0.0)), ty=float(frame.get("chair_ty", 0.0)))

        # Segmented tail rotation
        tail_chain = frame.get("tail_chain") or [[0.0, 0.0, 0.0]] * 5
        tail_ang = math.degrees(float(tail_chain[2][0])) if len(tail_chain) >= 3 else 0.0
        tail_ox = float(tail_chain[2][1]) if len(tail_chain) >= 3 else 0.0
        tail_oy = float(tail_chain[2][2]) if len(tail_chain) >= 3 else 0.0
        draw_sprite(
            "tail",
            tx=tail_ox + (-40.0 if walking_in else 0.0),
            ty=tail_oy,
            rot=tail_ang,
            piv=tuple(float(v) for v in pivots.get("tail", [798, 695])),
            mode="body",
        )
        draw_sprite("hair_back", tx=float(hair_p.get("back_x", frame.get("hair_back_dx", 0.0))), ty=float(hair_p.get("back_y", 0.0)), mode="hair_back")

        def draw_3joint(side: str, arm_pose: dict[str, Any], parts: tuple[str, ...], alpha_arm: float = 1.0) -> None:
            kin = self.deformer.arm_kin[side]
            sh0 = (float(kin["shoulder"][0]), float(kin["shoulder"][1]))
            el0 = (float(kin["elbow"][0]), float(kin["elbow"][1]))
            wr0 = (float(kin["wrist"][0]), float(kin["wrist"][1]))
            sh_deg = float(arm_pose.get("shoulder_deg", 0.0))
            el_deg = float(arm_pose.get("elbow_deg", 0.0))
            wr_deg = float(arm_pose.get("wrist_deg", 0.0))
            tap = float(arm_pose.get("tap_depth", 0.0))
            el1 = _rot_point(el0, sh0, sh_deg)
            wr1 = _rot_point(_rot_point(wr0, sh0, sh_deg), el1, el_deg)
            wr_tap = (wr1[0], wr1[1] + tap * 2.5)
            def _sw_body(pt: tuple[float, float]) -> tuple[float, float]:
                bx = pt[0] + float(frame.get("body_tx", 0.0)) * 0.65
                by = pt[1] + float(frame.get("body_ty", 0.0)) * 0.70
                if abs(bs - 1.0) > 1e-3:
                    bx = hip[0] + (bx - hip[0]) * bs
                    by = hip[1] + (by - hip[1]) * bs
                bx += ent_x
                by += ent_y
                if abs(sq_x - 1.0) > 1e-3 or abs(sq_y - 1.0) > 1e-3:
                    bx = hip[0] + (bx - hip[0]) * sq_x
                    by = self.deformer.squash_anchor_y + (by - self.deformer.squash_anchor_y) * sq_y
                return (bx, by)
            sh_w = _sw_body(sh0)
            el_w = _sw_body(el1)
            wr_w = _sw_body(wr_tap)
            self.last_arm_joints[side] = {
                "shoulder": sh_w,
                "elbow": el_w,
                "wrist": wr_w,
                "forearm_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]),
                "hand_angle": math.atan2(wr_w[1] - el_w[1], wr_w[0] - el_w[0]) + math.radians(wr_deg),
                "wrist_deg": wr_deg,
                "alpha": float(alpha_arm),
            }
            if alpha_arm <= 0.01:
                return
            for part in parts:
                if part.startswith("upper_arm"):
                    draw_sprite(part, rot=sh_deg, piv=sh0, alpha=alpha_arm, mode="body")
                elif part.startswith("forearm"):
                    draw_sprite(part, tx=el1[0] - el0[0], ty=el1[1] - el0[1] + tap * 2.5, rot=sh_deg + el_deg, piv=el1, alpha=alpha_arm, mode="body")
                elif part.startswith("hand") and not bool(frame.get("use_articulated_hands", True)):
                    draw_sprite(part, tx=wr1[0] - wr0[0], ty=wr1[1] - wr0[1] + tap * 4.5, rot=sh_deg + el_deg + wr_deg, piv=wr1, alpha=alpha_arm, mode="body")

        l_pose = frame.get("left_arm_pose") or {}
        r_pose = frame.get("right_arm_pose") or {}
        reach_mix = _clamp(float(frame.get("reach_mix", 0.0)), 0.0, 1.0)
        reach_side = "R" if str(frame.get("reach_side") or "left") == "right" else "L"
        idle_gl = _clamp(float(frame.get("idle_gesture_l", 0.0)), 0.0, 1.0)
        idle_gr = _clamp(float(frame.get("idle_gesture_r", 0.0)), 0.0, 1.0)
        cute_fists_on = float(frame.get("cute_fists_mix", 0.0)) > 0.005
        alpha_l = 0.0 if (idle_gl > 0.005 or (reach_mix > 0.005 and reach_side == "L") or cute_fists_on) else 1.0
        alpha_r = 0.0 if (idle_gr > 0.005 or (reach_mix > 0.005 and reach_side == "R") or cute_fists_on) else 1.0
        if self.deformer.has_3joint:
            draw_3joint("L", l_pose, ("upper_arm_L",), alpha_l)
            draw_3joint("R", r_pose, ("upper_arm_R",), alpha_r)

        draw_sprite("torso_body", tx=float(frame.get("body_tx", 0.0)) * 0.65, ty=float(frame.get("body_ty", 0.0)) * 0.7, mode="body")
        self._bell_rendered_last = False
        ornament = str((frame.get("milestone") or {}).get("ornament") or "bell_bow")
        if (
            (not walking_in)
            and (not bool(frame.get("squeezed")))
            and ornament in ("bell_bow", "kitten_bows")
            and self._bell_pix is not None
            and not self._bell_pix.isNull()
        ):
            bb = self.deformer.geom.get("bellBow") or [512.0, 456.0]
            bx = float(bb[0]) + float(frame.get("body_tx", 0.0)) * 0.65
            by = float(bb[1]) + float(frame.get("body_ty", 0.0)) * 0.70
            painter.save()
            apply_xform(mode="body")
            painter.translate(to_px_x(bx), to_px_y(by))
            painter.rotate(math.sin(float(frame.get("t", 0.0)) * 3.1) * 1.6)
            bw, bh = 72.0 * px_sx, 54.0 * px_sy
            painter.drawPixmap(QRectF(-bw * 0.5, -bh * 0.5, bw, bh), self._bell_pix, QRectF(0, 0, self._bell_pix.width(), self._bell_pix.height()))
            painter.restore()
            self._bell_rendered_last = True
        draw_sprite("ear_left", rot=float(frame.get("ear_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_left", [418, 165])), mode="head", head_warp=True)
        draw_sprite("ear_right", rot=float(frame.get("ear_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ear_right", [606, 165])), mode="head", head_warp=True)
        draw_sprite("head_base", mode="head", head_warp=True)

        if self.deformer.is_v5:
            draw_sprite("blush", alpha=blush_mix, mode="head", head_warp=True)
            wink_r = _clamp(float(frame.get("wink_r", 0.0)), 0.0, 1.0)
            eye_alpha = (1.0 - happy_mix) if not dizzy_active else 0.0
            if eye_alpha > 0.01:
                for side in ("L", "R"):
                    b_eye = blink_mix if side == "L" else max(blink_mix, wink_r)
                    ap = self.deformer.eye_aperture[side]
                    open_sc = max(0.02, 1.0 - (b_eye ** 0.85) * 0.98) * (1.0 - squint_mix * 0.28)
                    ap_cy = float(ap["cy"]) + b_eye * 3.5
                    for nm, dx, dy in (
                        (f"sclera_{side}", 0.0, 0.0),
                        (f"eye_iris_{side}", float(frame.get("iris_dx", 0.0)), float(frame.get("iris_dy", 0.0))),
                        (f"eye_highlight_{side}", float(frame.get("iris_dx", 0.0)) * 1.15, float(frame.get("iris_dy", 0.0)) * 1.15),
                    ):
                        if nm in self.layer_pixmaps:
                            pix, (ox, oy, ow, oh) = self.layer_pixmaps[nm]
                            painter.save()
                            painter.setOpacity(painter.opacity() * eye_alpha)
                            apply_xform(mode="head", head_warp=True)
                            ap_path = QPainterPath()
                            ap_path.addEllipse(QPointF(to_px_x(ap["cx"]), to_px_y(ap_cy)), ap["rx"] * 1.04 * px_sx, ap["ry"] * open_sc * px_sy)
                            painter.setClipPath(ap_path)
                            painter.drawPixmap(QRectF(to_px_x(ox + dx), to_px_y(oy + dy), ow * px_sx, oh * px_sy), pix, QRectF(0, 0, pix.width(), pix.height()))
                            painter.restore()
                    draw_sprite(f"eyelid_upper_{side}", ty=b_eye * 24.0 + squint_mix * 5.0, alpha=eye_alpha, mode="head", head_warp=True)
                    draw_sprite(f"eyelid_lower_{side}", ty=-(b_eye * 6.0 + squint_mix * 4.5), alpha=eye_alpha, mode="head", head_warp=True)
            for b_name in ("brow_L", "brow_R"):
                draw_sprite(b_name, ty=-float(frame.get("brow_y", 0.0)) * 5.0, mode="head", head_warp=True)
            if happy_mix > 0.01 and not dizzy_active:
                draw_sprite("face_happy", alpha=happy_mix, mode="head", head_warp=True)
            viseme = str(frame.get("mouth_viseme") or "closed")
            mouth_name = f"mouth_{viseme}" if f"mouth_{viseme}" in self.layer_pixmaps else "mouth_closed"
            speaking = float(frame.get("mouth_open_y", 0.0)) > 0.14 and viseme != "closed"
            mouth_alpha = 1.0 if speaking else max(0.0, 1.0 - happy_mix * 0.85)
            draw_sprite(mouth_name, alpha=mouth_alpha, mode="head", head_warp=True)
        else:
            draw_sprite("eye_iris_L", tx=float(frame.get("iris_dx", 0.0)), ty=float(frame.get("iris_dy", 0.0)), mode="head", head_warp=True)
            draw_sprite("eye_iris_R", tx=float(frame.get("iris_dx", 0.0)), ty=float(frame.get("iris_dy", 0.0)), mode="head", head_warp=True)
            draw_sprite("eye_lids_mask", mode="head", head_warp=True)
            if blink_mix > 0.01 and happy_mix < 0.98:
                draw_sprite("eyes_blink", alpha=blink_mix * (1.0 - happy_mix), mode="head", head_warp=True)
            if happy_mix > 0.01 and not dizzy_active:
                draw_sprite("face_happy", alpha=happy_mix, mode="head", head_warp=True)

        draw_sprite("hair_lock_left", rot=float(frame.get("lock_l_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("hair_lock_left", [398, 345])), mode="head", head_warp=True)
        draw_sprite("hair_lock_right", rot=float(frame.get("lock_r_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("hair_lock_right", [624, 345])), mode="head", head_warp=True)
        draw_sprite("hair_bangs_front", tx=float(hair_p.get("bangs_x", 0.0)) * 0.5, ty=float(hair_p.get("bangs_y", 0.0)) * 0.5, mode="head", head_warp=True)
        draw_sprite("ahoge", rot=float(frame.get("ahoge_deg", 0.0)), piv=tuple(float(v) for v in pivots.get("ahoge", [506, 106])), mode="head", head_warp=True)

        if not hide_desk_chair:
            kb_drop = (
                max(float(frame.get("left_tap_pulse", 0.0)), float(frame.get("right_tap_pulse", 0.0))) * 1.65
                + float(frame.get("kb_tap_offset", 0.0))
            )
            draw_sprite("keyboard_fg", ty=kb_drop)

        if self.deformer.has_3joint:
            l_parts = ("forearm_L",) if bool(frame.get("use_articulated_hands", True)) else ("hand_L", "forearm_L")
            r_parts = ("forearm_R",) if bool(frame.get("use_articulated_hands", True)) else ("hand_R", "forearm_R")
            draw_3joint("L", l_pose, l_parts, alpha_l)
            draw_3joint("R", r_pose, r_parts, alpha_r)
        else:
            l_arm = "arm_left_tap" if (not walking_in and frame.get("left_down")) else "arm_left_idle"
            r_arm = "arm_right_tap" if (not walking_in and frame.get("right_down")) else "arm_right_idle"
            if alpha_l > 0.01:
                draw_sprite(l_arm, ty=float(frame.get("body_ty", 0.0)) * 0.5, alpha=alpha_l, mode="body")
            if alpha_r > 0.01:
                draw_sprite(r_arm, ty=float(frame.get("body_ty", 0.0)) * 0.5, alpha=alpha_r, mode="body")

        painter.restore()


class CharacterStageRenderer:
    """Facade selecting moc3 -> native QtOpenGL offscreen ArtMesh -> pure QPainter fallback."""

    def __init__(self, parent: Any = None, plugin_root: Path | str | None = None) -> None:
        self._parent = parent
        self.plugin_root = (
            Path(plugin_root)
            if plugin_root is not None
            else Path(__file__).resolve().parent.parent
        )
        self.moc3 = Moc3ModelAdapter(self.plugin_root)
        self.gpu = GpuOffscreenArtMeshRenderer()
        self.software = SoftwareArtMeshRenderer()
        self.manifest: dict[str, Any] = {}
        self.atlas_path: Path | None = None
        self._active_kind: str = "moc3" if self.moc3.can_render() else "opengl"
        self.last_arm_joints: dict[str, dict[str, Any] | None] = {"L": None, "R": None}

    @property
    def renderer_kind(self) -> str:
        return self._active_kind

    def set_atlas(self, atlas_path: Path | str, manifest: dict[str, Any]) -> None:
        self.atlas_path = Path(atlas_path)
        self.manifest = manifest or {}
        self.gpu.set_atlas(self.atlas_path, self.manifest)
        self.software.set_atlas(self.atlas_path, self.manifest)
        if self.moc3.can_render():
            self._active_kind = "moc3"
        elif not self.gpu._failed:
            self._active_kind = "opengl"
        else:
            self._active_kind = "software"

    def _resolve_camera(
        self, stage_rect: QRectF, frame: dict[str, Any], compact_perch: bool
    ) -> tuple[float, float, float, float]:
        sw = max(1.0, float(stage_rect.width()))
        sh = max(1.0, float(stage_rect.height()))
        aspect = sw / sh
        if self._parent is not None and hasattr(self._parent, "sim") and hasattr(self._parent.sim, "get_camera_projection"):
            return self._parent.sim.get_camera_projection(sw, sh)
        cams = self.manifest.get("cameras") or {}
        cam_key = "compact_perch" if compact_perch else str(frame.get("camera_preset") or "full")
        cam = cams.get(cam_key) or cams.get("full") or {"scale": 1.0, "centerX": 512.0, "centerY": 512.0}
        zoom_y = float(frame.get("camera_scale", cam["scale"]))
        zoom_x = zoom_y / max(0.35, aspect)
        return zoom_x, zoom_y, float(cam["centerX"]), float(cam["centerY"])

    def render_to_painter(
        self,
        painter: QPainter,
        stage_rect: QRectF,
        frame: dict[str, Any],
        compact_perch: bool = False,
        pass_stage: str = "all",
    ) -> None:
        """Draw the character stage into painter; skips cleanly when cat_visible is False."""
        if not bool(frame.get("cat_visible", True)):
            return
        sw = stage_rect.width()
        sh = stage_rect.height()
        if sw <= 2.0 or sh <= 2.0:
            return

        dpr = 1.0
        try:
            dev = painter.device()
            if dev is not None and hasattr(dev, "devicePixelRatioF"):
                dpr = max(1.0, min(2.0, float(dev.devicePixelRatioF())))
        except Exception:
            dpr = 1.0
        fbo_w = max(32, min(1536, round(sw * dpr)))
        fbo_h = max(32, min(1536, round(sh * dpr)))

        if self.moc3.can_render():
            img_m = self.moc3.render_image(fbo_w, fbo_h, frame, compact_perch=compact_perch)
            if img_m is not None and not img_m.isNull():
                self._active_kind = "moc3"
                painter.drawImage(stage_rect, img_m)
                return

        zoom_x, zoom_y, cx, cy = self._resolve_camera(stage_rect, frame, compact_perch)
        if self.gpu.can_attempt():
            img = self.gpu.render_image(
                fbo_w,
                fbo_h,
                frame,
                zoom_x=zoom_x,
                zoom_y=zoom_y,
                cx=cx,
                cy=cy,
                compact_perch=compact_perch,
                pass_stage=pass_stage,
            )
            if img is not None and not img.isNull():
                self._active_kind = "opengl"
                self.last_arm_joints = dict(self.gpu.last_arm_joints)
                if pass_stage in ("all", "under_hands"):
                    frame["bell_bow_rendered_in_stage"] = bool(self.gpu._bell_rendered_last)
                painter.drawImage(stage_rect, img)
                return

        self._active_kind = "software"
        self.software.render_to_painter(
            painter,
            stage_rect,
            frame,
            zoom_x=zoom_x,
            zoom_y=zoom_y,
            cx=cx,
            cy=cy,
            compact_perch=compact_perch,
            pass_stage=pass_stage,
        )
        frame["bell_bow_rendered_in_stage"] = bool(self.software._bell_rendered_last)
        self.last_arm_joints = dict(self.software.last_arm_joints)

    def cleanup(self) -> None:
        """Release GL FBO, contexts, textures, and optional moc3 resources."""
        self.moc3.cleanup()
        self.gpu.cleanup()
