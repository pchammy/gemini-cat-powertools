"""Pure-NumPy ArtMesh deformation solver (no QtOpenGL dependency)."""

from __future__ import annotations

import logging
import math
from typing import Any

import numpy as np

_LOG = logging.getLogger("gemini_cat.renderer")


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
        self.material_profile: dict[str, Any] = self.manifest.get("materialProfile") or {}
        self.depths: dict[str, float] = self.manifest.get("layerDepths") or {}
        self._outfit_id = str(self.manifest.get("outfit") or "").strip().lower()
        self.bell_bow_enabled = bool(
            self.material_profile.get("bellBowEnabled")
            if "bellBowEnabled" in self.material_profile
            else (self._outfit_id != "starry-jk")
        )
        cheek_l_raw = self.geom.get("cheekL") or [418.0, 360.0]
        cheek_r_raw = self.geom.get("cheekR") or [606.0, 360.0]
        self.cheek_l = (float(cheek_l_raw[0]), float(cheek_l_raw[1]))
        self.cheek_r = (float(cheek_r_raw[0]), float(cheek_r_raw[1]))
        hairpin_raw = self.geom.get("hairpinR") or [646.0, 212.0]
        self.hairpin_r = (float(hairpin_raw[0]), float(hairpin_raw[1]))
        self.sleeve_y_top = float(self.geom.get("sleeveYTop", 548.0))
        self.sleeve_y_full = float(self.geom.get("sleeveYFull", 705.0))
        raw_tsf = self.geom.get("torsoSleeveFade") or {}
        self.torso_sleeve_fade = {
            "xL": float(raw_tsf.get("xL", 412.0)),
            "xR": float(raw_tsf.get("xR", 602.0 if self._outfit_id == "starry-jk" else 588.0)),
            "xRMg": float(raw_tsf.get("xRMg", 602.0)),
            "yStart": float(raw_tsf.get("yStart", 518.0)),
            "ySpan": max(1.0, float(raw_tsf.get("ySpan", 27.0))),
            "yMgStart": float(raw_tsf.get("yMgStart", 538.0)),
            "yMgSpan": max(1.0, float(raw_tsf.get("yMgSpan", 26.0))),
            "dxStart": float(raw_tsf.get("dxStart", 18.0)),
            "dxSpan": max(1.0, float(raw_tsf.get("dxSpan", 34.0))),
        }
        raw_puf = self.geom.get("poseUpperFade") or {}
        self.pose_upper_fade = {
            "yStart": float(raw_puf.get("yStart", 518.0)),
            "ySpan": max(1.0, float(raw_puf.get("ySpan", 40.0))),
        }
        self.is_hybrid_v6 = (
            self.manifest.get("rigModel") == "hybrid-master-v6"
            or str(self.manifest.get("rigRevision") or "").startswith("hybrid-master-v6")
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
        self.hair_geom = self._resolve_hair_geometry(self.geom)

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

    def _resolve_hair_geometry(self, geom: dict[str, Any]) -> dict[str, Any]:
        """Read continuous multi-segment hairGeometry exported by rig manifests, with safe defaults."""
        raw = geom.get("hairGeometry") if isinstance(geom.get("hairGeometry"), dict) else {}
        yb = raw.get("yBands") if isinstance(raw.get("yBands"), dict) else {}
        lo = raw.get("layerOverlapY") if isinstance(raw.get("layerOverlapY"), (list, tuple)) and len(raw.get("layerOverlapY")) >= 2 else None
        neck_pv = raw.get("neckPivot") if isinstance(raw.get("neckPivot"), (list, tuple)) and len(raw.get("neckPivot")) >= 2 else None
        neck_y = float(neck_pv[1]) if neck_pv is not None else float(self.neck_anchor[1])
        root_y = float(raw.get("rootY", yb.get("mid", raw.get("upperY", neck_y + 24.0))))
        tip_y = float(raw.get("tipY", yb.get("tip", raw.get("lowerY", root_y + 250.0))))
        span = max(80.0, tip_y - root_y)
        if lo is not None:
            ov_bot = float(lo[1])
            overlap_margin = float(ov_bot - neck_y)
            blend_span = max(24.0, float(lo[1]) - float(lo[0]))
        else:
            overlap_margin = float(raw.get("rootOverlapMargin", raw.get("overlapMargin", 40.0)))
            blend_span = max(24.0, float(raw.get("blendSpan", 56.0)))
        mid_x = float(neck_pv[0]) if neck_pv is not None else float(raw.get("centerX", self.head_pivot[0]))
        half_w = float(raw.get("maxHalfWidth", 210.0))
        bounds = raw.get("strandBounds") if isinstance(raw.get("strandBounds"), (list, tuple)) and len(raw.get("strandBounds")) >= 2 else None
        lb_obj = raw.get("leftBounds") if isinstance(raw.get("leftBounds"), dict) else {}
        rb_obj = raw.get("rightBounds") if isinstance(raw.get("rightBounds"), dict) else {}
        left_b = float(raw.get("leftBoundX", bounds[0] if bounds else lb_obj.get("outerLowerX", mid_x - half_w)))
        right_b = float(raw.get("rightBoundX", bounds[1] if bounds else rb_obj.get("outerLowerX", mid_x + half_w)))
        tuck = float(raw.get("tuckFactor", 0.0))
        env_raw = raw.get("tuckEnvelopeHalfW") if isinstance(raw.get("tuckEnvelopeHalfW"), (list, tuple)) else []
        env_pts = [(float(pt[0]), float(pt[1])) for pt in env_raw if isinstance(pt, (list, tuple)) and len(pt) >= 2]
        return {
            "root_y": root_y,
            "tip_y": root_y + span,
            "span_y": span,
            "overlap_margin": overlap_margin,
            "blend_span": blend_span,
            "center_x": mid_x,
            "left_bound": left_b,
            "right_bound": right_b,
            "tuck_factor": max(0.0, min(0.35, tuck)),
            "tuck_env": env_pts,
        }

    def _compute_head_blend(self, y_coords: np.ndarray) -> np.ndarray:
        """Shared smoothstep blend weight matching head_base & hair_back across neck_anchor (0px shear seam)."""
        hg = self.hair_geom
        neck_y = float(self.neck_anchor[1])
        raw = np.clip((neck_y + hg["overlap_margin"] - y_coords) / hg["blend_span"], 0.0, 1.0)
        return raw * raw * (3.0 - 2.0 * raw)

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
        mp = self.material_profile
        if mp.get("hairMaskEnabled") is False:
            return
        hair_bg = float(mp.get("hairBlueOverGreen", 10.0))
        hair_lum_lo = float(mp.get("hairLumMin", 72.0))
        hair_lum_hi = float(mp.get("hairLumMax", 238.0))
        hair_rg = float(mp.get("hairRMinusG", 4.0))
        hair_br = float(mp.get("hairBMinusR", 14.0))
        skin_rg = float(mp.get("skinRMinusG", 10.0))
        skin_gb = float(mp.get("skinGMinusB", 8.0))
        skin_rb = float(mp.get("skinRMinusB", 20.0))
        sleeve_cut_y = float(self.desk_cut_y) - float(
            self.geom.get("sleeveCutOffset", 145.0)
        )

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
                    is_hair = (b > g + hair_bg) & (lum > hair_lum_lo) & (lum < hair_lum_hi) & ((r > g + hair_rg) | (b > r + hair_br))
                    is_skin = (r > g + skin_rg) & (g > b + skin_gb) & (r > b + skin_rb)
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
                dx = out[:, 0] - self.cheek_l[0]
                dy = out[:, 1] - self.cheek_l[1]
                w = np.exp(-(dx * dx + dy * dy) / (2.0 * 38.0 * 38.0))
                out[:, 0] += w * cheek_l_indent * 0.25
                out[:, 1] -= w * cheek_l_indent * 0.22
            if abs(cheek_r_indent) > 1e-4:
                dx = out[:, 0] - self.cheek_r[0]
                dy = out[:, 1] - self.cheek_r[1]
                w = np.exp(-(dx * dx + dy * dy) / (2.0 * 38.0 * 38.0))
                out[:, 0] -= w * cheek_r_indent * 0.25
                out[:, 1] -= w * cheek_r_indent * 0.22

        hairpin_bump = float(frame.get("hairpin_bump", 0.0))
        if name == "hair_bangs_front" and abs(hairpin_bump) > 1e-4:
            dx = out[:, 0] - self.hairpin_r[0]
            dy = out[:, 1] - self.hairpin_r[1]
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
        # Fade smoothly to 0 past neck_anchor + overlapMargin using the SAME curve as hair_back (0px shear seam)
        head_blend = self._compute_head_blend(out[:, 1])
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

        # Composite breathing: radial chest expansion + subtle shoulder lift + 3 low-cost skirt/ribbon sway nodes
        if is_torso:
            chest_cx, chest_cy = self.torso_chest_center
            dist_y = np.exp(-((out[:, 1] - chest_cy) / 140.0) ** 2)
            expand = 1.0 + breath * 0.016
            out[:, 0] = chest_cx + (out[:, 0] - chest_cx) * (1.0 + (expand - 1.0) * dist_y)
            out[:, 1] = chest_cy + (out[:, 1] - chest_cy) * (1.0 + (expand - 1.0) * 0.65 * dist_y) - breath * 1.6 * dist_y
            if not bool(frame.get("reduced_motion", False)):
                t_sec = float(frame.get("t", 0.0))
                hip_sway = float(frame.get("hip_sway", 0.0))
                body_tx = float(frame.get("body_tx", 0.0))
                skirt_top_y = float(self.belly_center_y) + 18.0
                skirt_span = max(60.0, float(self.hip_anchor[1]) - skirt_top_y + 40.0)
                s_u = np.clip((out[:, 1] - skirt_top_y) / skirt_span, 0.0, 1.0)
                if np.any(s_u > 0.01):
                    # 3 coupled low-cost hem/ribbon sway nodes (left pleat, center sash ribbon, right pleat)
                    dx_norm = (out[:, 0] - chest_cx) / 110.0
                    node_l = np.exp(-((dx_norm + 0.72) / 0.58) ** 2)
                    node_c = np.exp(-(dx_norm / 0.42) ** 2)
                    node_r = np.exp(-((dx_norm - 0.72) / 0.58) ** 2)
                    drive = -hip_sway * 1.85 - body_tx * 0.22
                    sway_l = drive + math.sin(t_sec * 2.15 + 0.15) * 1.9 + breath * 0.65
                    sway_c = drive * 0.75 + math.sin(t_sec * 2.55 + 1.15) * 1.35
                    sway_r = drive + math.sin(t_sec * 2.15 + 0.65) * 1.9 - breath * 0.65
                    w_env = s_u * s_u * (3.0 - 2.0 * s_u)
                    out[:, 0] += w_env * (node_l * sway_l + node_c * sway_c + node_r * sway_r)
                    out[:, 1] += w_env * (
                        node_l * abs(sway_l) * 0.14
                        + node_c * math.sin(t_sec * 2.55 + 1.15) * 0.55
                        + node_r * abs(sway_r) * 0.14
                    )
            if abs(belly_squish) > 1e-3:
                belly_w = np.exp(-((out[:, 1] - self.belly_center_y) / 90.0) ** 2)
                out[:, 0] = chest_cx + (out[:, 0] - chest_cx) * (1.0 - belly_squish * 0.008 * belly_w)
                out[:, 1] += belly_squish * 0.14 * belly_w

        out[:, 0] += float(frame.get("body_tx", 0.0)) * 0.65
        out[:, 1] += float(frame.get("body_ty", 0.0)) * 0.70
        return self._apply_body_scale_and_squash(out, frame)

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
        # Match actual painted wrist->fingertip drop during typing (~55px)
        typing_back_off = 55.0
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

    def _pose_left_tap_covers_mouse(self) -> bool:
        if self.material_profile.get("paintedMouse") is False:
            return False
        p_orig = ((self.layers.get("pose_left_tap") or {}).get("orig")) or (0, 0, 0, 0)
        return (
            isinstance(p_orig, (list, tuple))
            and len(p_orig) >= 4
            and (float(p_orig[0]) + float(p_orig[2])) >= 800.0
        )

    def _standalone_mouse_target(self, frame: dict[str, Any]) -> tuple[float, float]:
        dm = self.geom.get("deskMouse") or [788.0, 804.0]
        mx0 = min(float(dm[0]), 788.0)
        my0 = float(dm[1])
        msw_x = float(frame.get("mouse_sweep_x", 0.0))
        msw_y = float(frame.get("mouse_sweep_y", 0.0))
        mclick = max(0.0, min(1.0, float(frame.get("mouse_click_flash", 0.0))))
        return (
            max(752.0, min(824.0, mx0 + msw_x)),
            max(770.0, min(842.0, my0 + msw_y + mclick * 3.0)),
        )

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
        kin = self.arm_kin[side]
        def_target = kin["idleTarget"]
        tx = float(arm_pose.get("target_x", def_target[0]))
        ty = float(arm_pose.get("target_y", def_target[1]))
        raw_tip_rest = kin.get("tipRest") or self.geom.get(f"sleeveTipRest{side}")
        if isinstance(raw_tip_rest, (list, tuple)) and len(raw_tip_rest) >= 2:
            tip_rest = (float(raw_tip_rest[0]), float(raw_tip_rest[1]))
        else:
            tip_rest = (366.0, 789.0) if side == "L" else (620.0, 788.0)
        btx = float(frame.get("body_tx", 0.0)) * 0.65
        bty = float(frame.get("body_ty", 0.0)) * 0.70

        # When pose_left_tap lacks a painted mouse arm (JK), smoothly bend idle_hand_R onto the mouse crown
        mg_now = _clamp(float(frame.get("mouse_grab_mix", 0.0)), 0.0, 1.0)
        if side == "R" and mg_now > 0.01 and not compact_perch and not self._pose_left_tap_covers_mouse():
            tmx, tmy = self._standalone_mouse_target(frame)
            px, py = 606.0, 470.0
            r_vx, r_vy = tip_rest[0] - px, tip_rest[1] - py
            len_r = max(1.0, math.hypot(r_vx, r_vy))
            ux, uy = r_vx / len_r, r_vy / len_r
            nx_u, ny_u = -uy, ux
            # Aim fingertips squarely onto the mouse buttons/crown so they rest cleanly on top
            t_vx, t_vy = (tmx - 2.0) - px, (tmy - 8.0) - py
            len_t = max(1.0, math.hypot(t_vx, t_vy))
            rot_full = (math.atan2(t_vy, t_vx) - math.atan2(r_vy, r_vx)) * mg_now
            ext_full = 1.0 + (_clamp(len_t / len_r, 0.9, 1.38) - 1.0) * mg_now
            # Pin upper shoulder (y<=510) snug inside blouse cut, curving smoothly past elbow onto mouse crown
            t_sh = np.clip((pts[:, 1] - 504.0) / 76.0, 0.0, 1.0)
            w_sh = t_sh * t_sh * (3.0 - 2.0 * t_sh)
            rot_v = rot_full * w_sh
            ext_v = 1.0 + (ext_full - 1.0) * w_sh
            t_arc = np.clip((pts[:, 1] - 504.0) / max(1.0, tip_rest[1] - 504.0), 0.0, 1.0)
            elbow_bulge = np.sin(t_arc * math.pi) * (14.0 * mg_now)
            dx_p = pts[:, 0] - px
            dy_p = pts[:, 1] - py
            proj_u = dx_p * ux + dy_p * uy
            proj_n = dx_p * nx_u + dy_p * ny_u + elbow_bulge
            su = np.where(proj_u > 0.0, proj_u * ext_v, proj_u)
            lx = su * ux + proj_n * nx_u
            ly = su * uy + proj_n * ny_u
            cr = np.cos(rot_v)
            sr = np.sin(rot_v)
            wx = px + lx * cr - ly * sr + btx
            wy = py + lx * sr + ly * cr + bty
            hw = self._get_hair_weights(layer_name, pts.shape[0]) if layer_name else None
            if hw is not None:
                wx = wx * (1.0 - hw) + (pts[:, 0] + btx) * hw
                wy = wy * (1.0 - hw) + (pts[:, 1] + bty) * hw
                chains = (frame.get("hair_physics") or {}).get("chains") or {}
                if chains:
                    fx_h, fy_h = self._sample_flow_field(pts, chains)
                    wx += fx_h * hw
                    wy += fy_h * hw
            return self._apply_body_scale_and_squash(np.column_stack([wx, wy]).astype(np.float32), frame)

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
        reach_ease = _clamp((abs(dx_goal) - 80.0) / 100.0, 0.0, 1.0)
        y_top = self.sleeve_y_top - reach_ease * 50.0
        y_full = self.sleeve_y_full
        t_y = np.clip((pts[:, 1] - y_top) / max(1.0, y_full - y_top), 0.0, 1.0)
        w_y = t_y * t_y * (3.0 - 2.0 * t_y)

        wx = pts[:, 0] + btx + dx_goal * w_y
        wy = pts[:, 1] + bty + dy_goal * w_y

        # Gentle cushion press squash & natural wrist angle driven by smoothed tap_depth (zero twitch/accordion)
        tap_depth = _clamp(float(arm_pose.get("tap_depth", 0.0)), 0.0, 1.0)
        if tap_depth > 0.02 and not compact_perch:
            t_sq = np.clip((pts[:, 1] - 640.0) / 90.0, 0.0, 1.0)
            w_sq = t_sq * t_sq * (3.0 - 2.0 * t_sq)
            sq_y = 1.0 - 0.018 * tap_depth
            tip_y_now = tip_rest[1] + bty + dy_goal
            wy = wy + ((tip_y_now + (wy - tip_y_now) * sq_y) - wy) * w_sq

        # Subtle wrist tilt pivoted around tip_rest so fingertip stays calm and steady
        tilt_deg = _clamp(-dx_goal * 0.032, -4.5, 4.5) if not compact_perch else 0.0
        if abs(tilt_deg) > 0.05:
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

        # Localized fingertip-zone downward mesh bend per active finger (visible individual key presses on v6 hands)
        if not compact_perch and pts.shape[0] > 0:
            side_key = "left" if side == "L" else "right"
            f_list = ((frame.get("fingers") or {}).get(side_key)) or []
            if f_list:
                hand_max_y = float(np.max(pts[:, 1]))
                band_h = 66.0
                t_fp = np.clip((pts[:, 1] - (hand_max_y - band_h)) / band_h, 0.0, 1.0)
                w_fp = t_fp * t_fp * (3.0 - 2.0 * t_fp)
                t_wr = np.clip((pts[:, 1] - (hand_max_y - 108.0)) / 42.0, 0.0, 1.0) * (1.0 - t_fp)
                bot_mask = pts[:, 1] >= (hand_max_y - 54.0)
                bot_xs = pts[bot_mask, 0] if np.any(bot_mask) else pts[:, 0]
                bx_min, bx_max = float(np.min(bot_xs)), float(np.max(bot_xs))
                bw = max(24.0, bx_max - bx_min)
                sigma = max(10.0, bw * 0.16)
                finger_dy = np.zeros(pts.shape[0], dtype=np.float32)
                finger_dx = np.zeros(pts.shape[0], dtype=np.float32)
                max_press = 0.0
                # Spread fingers cleanly across bottom hand width (viewer-facing: L thumb=right..pinky=left, R thumb=left..pinky=right)
                n_f = min(5, len(f_list))
                for fi in range(n_f):
                    fd = f_list[fi] or {}
                    pr = _clamp(float(fd.get("press", 0.0)), 0.0, 1.0)
                    imp = _clamp(float(fd.get("impulse", 0.0)), 0.0, 1.0)
                    strength = _clamp(pr * 0.85 + imp * 0.55, 0.0, 1.2)
                    if strength <= 0.015:
                        continue
                    max_press = max(max_press, min(1.0, strength))
                    norm_pos = (float(n_f - 1 - fi) / max(1.0, float(n_f - 1))) if side == "L" else (float(fi) / max(1.0, float(n_f - 1)))
                    col_x = bx_min + 0.12 * bw + norm_pos * 0.76 * bw
                    g_col = np.exp(-0.5 * ((pts[:, 0] - col_x) / sigma) ** 2)
                    finger_dy += g_col * (strength * 7.8)
                    finger_dx += g_col * ((norm_pos - 0.5) * 2.2 * strength)
                if max_press > 0.01:
                    wy = wy + finger_dy * w_fp - (max_press * 1.8) * t_wr
                    wx = wx + finger_dx * w_fp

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

        # Single-winner base expression (never stack multiple expr_* layers);
        # expression transitions are masked by a closed-eye blink in RigSimulation.
        picked_expr: list[tuple[str, float]] = []
        best_expr: str | None = None
        best_w = 0.0
        for ename in ("expr_happy_purr", "expr_sleepy", "expr_comfort", "expr_curious", "expr_focus"):
            w = _clamp(float(expr_weights.get(ename, 0.0)), 0.0, 1.0)
            if ename in available and w > best_w and w >= 0.5:
                best_expr = ename
                best_w = w
        if best_expr is not None:
            picked_expr.append((best_expr, 1.0))
        w_blink = _clamp(float(expr_weights.get("expr_blink", max(blink_mix, wink_r))), 0.0, 1.0)
        if "expr_blink" in available and w_blink >= 0.5:
            picked_expr.append(("expr_blink", 1.0))

        pose_weights = frame.get("pose_weights") or {}
        picked_pose: list[tuple[str, float]] = []
        if not walking_in:
            if not hide_desk_chair:
                for pname in ("pose_left_tap", "pose_right_tap", "pose_both_tap", "pose_knead_kb"):
                    w = _clamp(float(pose_weights.get(pname, 0.0)), 0.0, 1.0)
                    if pname == "pose_left_tap" and not self._pose_left_tap_covers_mouse():
                        continue
                    if pname in available and w >= 0.5:
                        picked_pose.append((pname, 1.0))
            w_cf = _clamp(float(pose_weights.get("pose_cute_fists", 0.0)), 0.0, 1.0)
            if "pose_cute_fists" in available and w_cf >= 0.5:
                picked_pose.append(("pose_cute_fists", 1.0))
        return picked_expr, picked_pose

    @staticmethod
    def resolve_v6_hybrid_alphas(
        manifest: dict[str, Any],
        active_poses: list[tuple[str, float]],
    ) -> tuple[float, float, float]:
        """Return binary (torso_alpha, idle_hand_L_alpha, idle_hand_R_alpha) with zero double-exposure."""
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
        torso_alpha = 0.0 if torso_driver >= 0.5 else 1.0
        idle_l_alpha = 0.0 if hide_l >= 0.5 else 1.0
        idle_r_alpha = 0.0 if hide_r >= 0.5 else 1.0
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
            if mg_early >= 0.5 and self._pose_left_tap_covers_mouse() and not compact_perch and not walking_in:
                # Binary midpoint swap so idle_hand_R and pose_left_tap never double-draw
                idle_r_alpha = 0.0
            # 1. Standalone anime desk tabletop behind chair armrests & character foreground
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

            # 2a. Tail in front of chair_back and behind hair_back/torso_body (A8 z-order)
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
                    hg = self.hair_geom
                    u_hb = np.clip((h_pts[:, 1] - hg["root_y"]) / hg["span_y"], 0.0, 1.0)
                    # Smooth multi-segment flow factor: upper (0..0.33) -> mid (0.33..0.67) -> lower/tips (0.67..1.0)
                    chains_hb = (frame.get("hair_physics") or {}).get("chains") or {}
                    fdx_hb, fdy_hb = self._sample_flow_field(h_pts, chains_hb) if chains_hb else (np.zeros(h_pts.shape[0], dtype=np.float32), np.zeros(h_pts.shape[0], dtype=np.float32))
                    breath_hb = float(frame.get("breath", 0.0))
                    t_hb = float(frame.get("t", 0.0))
                    hb_mid_x = hg["center_x"]
                    # Tuck outer stray flare slightly inward while preserving lush mid-band volume breathing
                    dx_from_mid = h_pts[:, 0] - hb_mid_x
                    fluff_s = 1.0 + 0.014 * (0.5 + 0.5 * breath_hb) * np.sin(u_hb * math.pi)
                    tuck_mul = 1.0 - hg["tuck_factor"] * (u_hb ** 1.15) * np.clip(np.abs(dx_from_mid) / max(1.0, (hg["right_bound"] - hg["left_bound"]) * 0.5), 0.0, 1.0)
                    hb_out[:, 0] = hb_mid_x + dx_from_mid * fluff_s * tuck_mul
                    tuck_env = hg.get("tuck_env") or []
                    if len(tuck_env) >= 2:
                        env_ys = np.array([p[0] for p in tuck_env], dtype=np.float32)
                        env_ws = np.array([p[1] for p in tuck_env], dtype=np.float32)
                        max_hw = np.interp(h_pts[:, 1], env_ys, env_ws)
                        hb_out[:, 0] = hb_mid_x + np.clip(hb_out[:, 0] - hb_mid_x, -max_hw, max_hw)
                    lock_wave = np.sin(t_hb * 1.60 + h_pts[:, 1] * 0.011 + h_pts[:, 0] * 0.005) * 2.1 * (u_hb ** 1.1)
                    hp_hb = frame.get("hair_physics") or {}
                    # Match _warp_head_pts rotation + translation smoothly across neck_anchor (0px shear discontinuity!)
                    hb_blend = self._compute_head_blend(h_pts[:, 1])
                    flow_w = np.clip((1.0 - hb_blend) * (0.35 + 0.65 * u_hb), 0.0, 1.0)
                    hb_dx = 9.0 * np.tanh((fdx_hb + float(hp_hb.get("back_x", 0.0)) * 0.42 * (u_hb ** 1.15) + lock_wave) / 9.0)
                    hb_dy = 4.6 * np.tanh((fdy_hb + breath_hb * 0.75 * (1.0 - u_hb * 0.45) + float(hp_hb.get("back_y", 0.0)) * 0.22 * u_hb) / 4.6)
                    cx_hb, cy_hb = self.head_pivot
                    look_x_hb = _clamp(float(frame.get("look_x", 0.0)), -1.2, 1.2)
                    look_y_hb = _clamp(float(frame.get("look_y", 0.0)), -1.2, 1.2)
                    yaw_hb = _clamp(look_x_hb * 0.16, -0.22, 0.22)
                    pitch_hb = _clamp(look_y_hb * 0.12, -0.16, 0.16)
                    fsx_hb = 1.0 + (math.cos(yaw_hb * 0.65) - 1.0) * hb_blend
                    fsy_hb = 1.0 + (math.cos(pitch_hb * 0.65) - 1.0) * hb_blend
                    hb_out[:, 0] = cx_hb + (hb_out[:, 0] - cx_hb) * fsx_hb
                    hb_out[:, 1] = cy_hb + (hb_out[:, 1] - cy_hb) * fsy_hb
                    rot_hb = np.radians(_clamp(float(frame.get("head_rot_deg", 0.0)), -9.5, 9.5) * hb_blend)
                    cr_hb, sr_hb = np.cos(rot_hb), np.sin(rot_hb)
                    rdx_hb, rdy_hb = hb_out[:, 0] - cx_hb, hb_out[:, 1] - cy_hb
                    hb_out[:, 0] = cx_hb + rdx_hb * cr_hb - rdy_hb * sr_hb
                    hb_out[:, 1] = cy_hb + rdx_hb * sr_hb + rdy_hb * cr_hb
                    btx_hb = float(frame.get("body_tx", 0.0)) * 0.65
                    bty_hb = float(frame.get("body_ty", 0.0)) * 0.70
                    hb_out[:, 0] += btx_hb + _clamp(float(frame.get("head_tx", 0.0)) - btx_hb, -7.5, 7.5) * hb_blend + hb_dx * flow_w
                    hb_out[:, 1] += bty_hb + _clamp(float(frame.get("head_ty", 0.0)) - bty_hb, -5.0, 7.0) * hb_blend + hb_dy * flow_w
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

            # 3. Torso body (+ optional Lv.1 bell_bow; clip waist/skirt cleanly behind desk tabletop back lip)
            back_v_alphas: dict[int, np.ndarray] = {}
            if "torso_body" in self._layer_grids:
                clip_torso_y = pre_cut_y if compact_perch else (hy + ((self.desk_cut_y + 2.0) - hy) / max(0.25, bs))
                grid = (
                    self._build_clipped_grid("torso_body", clip_torso_y)
                    if (compact_perch or not hide_desk_chair)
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
                    else:
                        if not hide_desk_chair:
                            w_pts[:, 1] = np.minimum(w_pts[:, 1], self.desk_cut_y + 2.0)
                        tsf = self.torso_sleeve_fade
                        lp = frame.get("left_arm_pose") or {}
                        rp = frame.get("right_arm_pose") or {}
                        def_lx = float((self.arm_kin.get("L") or {}).get("tipRest", [365.0])[0])
                        def_rx = float((self.arm_kin.get("R") or {}).get("tipRest", [621.0])[0])
                        dx_l = abs(float(lp.get("target_x", def_lx)) - def_lx)
                        dx_r = abs(float(rp.get("target_x", def_rx)) - def_rx)
                        hide_l = _clamp((dx_l - tsf["dxStart"]) / tsf["dxSpan"], 0.0, 1.0)
                        hide_r = _clamp((dx_r - tsf["dxStart"]) / tsf["dxSpan"], 0.0, 1.0)
                        # Fade torso right edge on starry-dress (painted sleeve edge) during mouse grab; keep JK sailor blouse opaque
                        mg_fade_r = 1.0 if (
                            float(frame.get("mouse_grab_mix", 0.0)) >= 0.5
                            and (self._pose_left_tap_covers_mouse() or self._outfit_id != "starry-jk")
                        ) else 0.0
                        if hide_l > 0.01 or hide_r > 0.01 or mg_fade_r > 0.01:
                            t_vy = np.clip((pts[:, 1] - tsf["yStart"]) / tsf["ySpan"], 0.0, 1.0)
                            vy_m = t_vy * t_vy * (3.0 - 2.0 * t_vy)
                            t_lx = np.clip((tsf["xL"] - pts[:, 0]) / 16.0, 0.0, 1.0)
                            t_rx = np.clip((pts[:, 0] - tsf["xR"]) / 16.0, 0.0, 1.0)
                            # Keep torso opaque up to x=xRMg during mouse grab so zero sliver opens beside pose_left_tap
                            t_rx_mg = np.clip((pts[:, 0] - tsf["xRMg"]) / 14.0, 0.0, 1.0)
                            lx_m = t_lx * t_lx * (3.0 - 2.0 * t_lx)
                            rx_m = t_rx * t_rx * (3.0 - 2.0 * t_rx)
                            rx_mg_m = t_rx_mg * t_rx_mg * (3.0 - 2.0 * t_rx_mg)
                            t_vy_mg = np.clip((pts[:, 1] - tsf["yMgStart"]) / tsf["yMgSpan"], 0.0, 1.0)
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
            if (not walking_in) and (not bool(frame.get("squeezed"))) and self.bell_bow_enabled and ornament in ("bell_bow", "kitten_bows"):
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
                grid = (
                    (self._build_clipped_grid(hname, pre_cut_y) if compact_perch else self._layer_grids[hname])
                    if (hname in self._layer_grids and ha > 0.01)
                    else None
                )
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
                pose_a = 1.0 if float(p_alpha) >= 0.5 else 0.0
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
                    # Soften upper crossfade across manifest poseUpperFade so zero horizontal tone step shows across chest bow
                    puf = self.pose_upper_fade
                    t_up = np.clip((pts[:, 1] - puf["yStart"]) / puf["ySpan"], 0.0, 1.0)
                    up_m = (t_up * t_up * (3.0 - 2.0 * t_up)).astype(np.float32)
                    if hw_p is not None:
                        up_m = np.maximum(up_m, np.clip(hw_p * 2.0, 0.0, 1.0).astype(np.float32))
                    if pname == "pose_left_tap" and not hide_desk_chair:
                        # Hide inner lower skirt corner (x<638, y>722) behind desk back rim so zero notch shows
                        sk_x = np.clip((638.0 - pts[:, 0]) / 10.0, 0.0, 1.0)
                        sk_y = np.clip((pts[:, 1] - (self.desk_cut_y - 3.0)) / 6.0, 0.0, 1.0)
                        up_m = (up_m * (1.0 - sk_x * sk_y)).astype(np.float32)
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

        return {
            "back_meshes": back_meshes,
            "eye_stencils": eye_stencils,
            "after_eyes_meshes": after_eyes_meshes,
        }
