#!/usr/bin/env python3
"""Build hybrid-master-v6 WebP atlases and JS rig manifests for Gemini Cat PowerTools.

Phase A (default, no --strict):
  Reads ONLY assets/rig-sources/v6-adult/master_idle.png (plus any real raw/*.png
  under v6-adult/raw/ if present). NEVER opens, reads, or hashes v6-chibi/.
  Emits media/catRigManifest.js + media/gemini-cat-atlas.webp and removes retired
  legacy v4/v5 sailor-uniform & crown files from media/.

Phase B (--strict, implies --forms adult,chibi):
  Validates all 12 adult PNGs and all 12 chibi PNGs exist (>= 512x512) and ensures
  v6-chibi/master_idle.png does not match REJECTED_CHIBI_SHA256.
  Emits adult (catRigManifest.js + gemini-cat-atlas.webp) and chibi
  (catRigManifestChibi.js + gemini-cat-atlas-chibi.webp).
"""

from __future__ import annotations

import argparse
from collections import deque
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SOURCES_DIR = REPO_ROOT / "assets" / "rig-sources"
DEFAULT_MEDIA_DIR = REPO_ROOT / "media"

W, H = 1024, 1024
MAX_ATLAS_W = 2048
MAX_ATLAS_H = 2048
MAX_WEBP_BYTES = 595_000

# Pinned SHA-256 of rejected Phase A chibi draft; checked ONLY in --strict mode.
REJECTED_CHIBI_SHA256 = "b5bfa25d97c00360acb3517bb4b144cb524fb09f9f80daf1e87efa60c15dda0a"

RAW_EXPR_NAMES = (
    "expr_blink",
    "expr_happy_purr",
    "expr_focus",
    "expr_curious",
    "expr_comfort",
    "expr_sleepy",
)

RAW_POSE_NAMES = (
    "pose_left_tap",
    "pose_right_tap",
    "pose_both_tap",
    "pose_knead_kb",
    "pose_cute_fists",
)

RETIRED_MEDIA_FILES = (
    "catRigManifestAcademy.js",
    "gemini-cat-atlas-academy.webp",
    "gemini-cat-atlas-academy.png",
    "gemini-cat-atlas.png",
    "gemini-cat-sprite.png",
    "prop-star-crown.webp",
    "prop-star-crown.png",
)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def load_1024_bgr(path: Path) -> np.ndarray:
    img = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    if img is None:
        raise FileNotFoundError(f"Could not read image: {path}")
    if img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    elif img.shape[2] == 4:
        # Composite onto pure white if source already carries alpha.
        alpha = img[:, :, 3:4].astype(np.float32) / 255.0
        bgr = img[:, :, :3].astype(np.float32)
        img = np.clip(np.round(bgr * alpha + 255.0 * (1.0 - alpha)), 0, 255).astype(np.uint8)
    if img.shape[:2] != (H, W):
        img = cv2.resize(img, (W, H), interpolation=cv2.INTER_LANCZOS4)
    return img


def extract_foreground_rgba(bgr: np.ndarray, drop_small_islands: bool = True) -> np.ndarray:
    """Edge-connected #FFFFFF BFS flood-fill + soft AA fringe + #FFFFFF color decontamination."""
    h, w = bgr.shape[:2]
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.int16)
    c_min = rgb.min(axis=2)
    c_max = rgb.max(axis=2)
    near_white = (c_min >= 235) & ((c_max - c_min) <= 20)

    visited = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()

    for x in range(w):
        if near_white[0, x] and not visited[0, x]:
            visited[0, x] = True
            queue.append((0, x))
        if near_white[h - 1, x] and not visited[h - 1, x]:
            visited[h - 1, x] = True
            queue.append((h - 1, x))
    for y in range(h):
        if near_white[y, 0] and not visited[y, 0]:
            visited[y, 0] = True
            queue.append((y, 0))
        if near_white[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True
            queue.append((y, w - 1))

    while queue:
        cy, cx = queue.popleft()
        for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
            if 0 <= ny < h and 0 <= nx < w and not visited[ny, nx] and near_white[ny, nx]:
                visited[ny, nx] = True
                queue.append((ny, nx))

    alpha = np.where(visited, 0.0, 255.0).astype(np.float32)

    if drop_small_islands:
        fg_bin = (alpha > 12.0).astype(np.uint8)
        n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
        if n_lbl > 2:
            areas = [int(stats[i, cv2.CC_STAT_AREA]) for i in range(1, n_lbl)]
            if max(areas) >= 40000:
                for i in range(1, n_lbl):
                    if stats[i, cv2.CC_STAT_AREA] < 5000:
                        alpha[lbl == i] = 0.0
                        visited[lbl == i] = True

    # Soft 2px AA rim attenuation using nearest interior solid pixel luma
    k3 = np.ones((3, 3), dtype=np.uint8)
    vis_u8 = visited.astype(np.uint8)
    adj1 = cv2.dilate(vis_u8, k3, iterations=1) > 0
    adj2 = cv2.dilate(vis_u8, k3, iterations=2) > 0
    rim = adj2 & (~visited)
    inner_solid = (alpha > 128.0) & (~adj2)
    luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
    rgb_f = rgb.astype(np.float32)
    inner_rgb = rgb_f
    inner_luma = luma
    has_inner = bool(np.any(inner_solid))
    if has_inner:
        _, labels = cv2.distanceTransformWithLabels(
            (~inner_solid).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        sy, sx = np.where(inner_solid)
        lbl_idx = np.clip(labels.astype(np.int64) - 1, 0, len(sy) - 1)
        inner_rgb = rgb_f[sy[lbl_idx], sx[lbl_idx]]
        inner_luma = luma[sy[lbl_idx], sx[lbl_idx]]

        rim_hit = rim & ((c_max - c_min) <= 46) & (c_min >= 135) & (luma > inner_luma + 16.0)
        if np.any(rim_hit):
            a_est1 = np.clip((238.0 - luma) / np.maximum(36.0, 238.0 - inner_luma), 0.0, 0.92)
            a_est2 = np.clip((244.0 - luma) / np.maximum(32.0, 244.0 - inner_luma), 0.15, 0.98)
            a_est = np.where(adj1, a_est1, a_est2)
            alpha[rim_hit] = np.minimum(alpha[rim_hit], a_est[rim_hit] * 255.0)

    # RGB un-premultiply color decontamination against #FFFFFF
    a_norm = alpha / 255.0
    semi = (a_norm > 0.01) & (a_norm < 0.98)
    if np.any(semi):
        a_safe = np.maximum(a_norm[:, :, None], 0.08)
        decontam = np.clip((rgb_f - (1.0 - a_norm[:, :, None]) * 255.0) / a_safe, 0.0, 255.0)
        rgb_f[semi] = decontam[semi]

    if has_inner:
        decontam_luma = 0.299 * rgb_f[:, :, 0] + 0.587 * rgb_f[:, :, 1] + 0.114 * rgb_f[:, :, 2]
        over_bright = rim & (alpha > 2.0) & (decontam_luma > inner_luma + 28.0)
        if np.any(over_bright):
            t_clamp = np.clip(28.0 / np.maximum(1.0, decontam_luma - inner_luma), 0.0, 1.0)[:, :, None]
            clamped_rgb = inner_rgb + t_clamp * (rgb_f - inner_rgb)
            rgb_f[over_bright] = clamped_rgb[over_bright]

    out = np.dstack([
        np.clip(np.round(rgb_f), 0, 255),
        np.clip(np.round(alpha), 0, 255),
    ]).astype(np.uint8)
    return out


def tight_crop(rgba: np.ndarray, pad: int = 4) -> Tuple[np.ndarray, Tuple[int, int, int, int]]:
    ch_h, ch_w = rgba.shape[:2]
    ys, xs = np.where(rgba[:, :, 3] > 2)
    if len(xs) == 0:
        return rgba[:8, :8], (0, 0, 8, 8)
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(ch_w, int(xs.max()) + pad + 1)
    y1 = min(ch_h, int(ys.max()) + pad + 1)
    return rgba[y0:y1, x0:x1], (x0, y0, x1 - x0, y1 - y0)


def apply_edge_color_bleed(rgba: np.ndarray, radius: int = 8, fringe_clean: bool = True) -> np.ndarray:
    """Outward RGB dilation into transparent border pixels + dark-ink fringe cleanup."""
    out = rgba.copy()
    alpha_full = out[:, :, 3]
    ys_nz, xs_nz = np.where(alpha_full > 0)
    if len(xs_nz) == 0:
        return out

    h, w = out.shape[:2]
    pad = radius + 4
    y0, y1 = max(0, int(ys_nz.min()) - pad), min(h, int(ys_nz.max()) + pad + 1)
    x0, x1 = max(0, int(xs_nz.min()) - pad), min(w, int(xs_nz.max()) + pad + 1)
    sub = out[y0:y1, x0:x1]
    alpha = sub[:, :, 3]
    max_a = int(np.max(alpha))

    if y0 > 0:
        out[:y0, :, :3] = 0
    if y1 < h:
        out[y1:, :, :3] = 0
    if x0 > 0:
        out[y0:y1, :x0, :3] = 0
    if x1 < w:
        out[y0:y1, x1:, :3] = 0

    solid_thresh = min(180, max(16, int(max_a * 0.65)))
    solid_mask = alpha >= solid_thresh
    if not np.any(solid_mask):
        solid_mask = alpha > 0

    inv_solid = (~solid_mask).astype(np.uint8)
    dist, labels = cv2.distanceTransformWithLabels(
        inv_solid, cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
    )
    sy, sx = np.where(solid_mask)
    if len(sy) == 0:
        return out

    lbl_idx = np.clip(labels.astype(np.int64) - 1, 0, len(sy) - 1)
    nearest_rgb = sub[sy[lbl_idx], sx[lbl_idx], :3]

    if fringe_clean:
        semi = (alpha > 0) & (~solid_mask) & (dist <= 3.5)
        if np.any(semi):
            cur_rgb = sub[:, :, :3].astype(np.float32)
            nr_rgb = nearest_rgb.astype(np.float32)
            cur_min = np.min(cur_rgb, axis=2)
            nr_max = np.max(nr_rgb, axis=2)
            nr_luma = 0.299 * nr_rgb[:, :, 0] + 0.587 * nr_rgb[:, :, 1] + 0.114 * nr_rgb[:, :, 2]
            cur_luma = 0.299 * cur_rgb[:, :, 0] + 0.587 * cur_rgb[:, :, 1] + 0.114 * cur_rgb[:, :, 2]
            contaminated = semi & (nr_max < 175.0) & (cur_luma > nr_luma + 32.0) & (cur_min > 95.0)
            if np.any(contaminated):
                a_norm = (alpha.astype(np.float32) / 255.0)[:, :, None]
                pull = np.clip((1.0 - a_norm) * 0.92 + 0.25, 0.0, 1.0)
                blended = cur_rgb * (1.0 - pull) + nr_rgb * pull
                sub[contaminated, :3] = np.clip(blended[contaminated], 0, 255).astype(np.uint8)

    bleed_mask = (alpha <= 2) & (dist > 0.0) & (dist <= float(radius))
    if np.any(bleed_mask):
        sub[bleed_mask, :3] = nearest_rgb[bleed_mask]

    far_zero = (alpha == 0) & (dist > float(radius))
    if np.any(far_zero):
        sub[far_zero, :3] = 0
    return out


def _blur_mask(mask_f: np.ndarray, sigma: float = 2.0) -> np.ndarray:
    if sigma <= 0.1:
        return np.clip(mask_f, 0.0, 1.0)
    k = int(max(3, round(sigma * 3.0)) | 1)
    return np.clip(cv2.GaussianBlur(mask_f.astype(np.float32), (k, k), sigma), 0.0, 1.0)


def _feathered_bbox_mask(h: int, w: int, bbox: Tuple[int, int, int, int], feather: int = 14) -> np.ndarray:
    x0, y0, x1, y1 = [int(v) for v in bbox]
    x0 = max(0, x0)
    y0 = max(0, y0)
    x1 = min(w, x1)
    y1 = min(h, y1)
    m = np.zeros((h, w), dtype=np.float32)
    if x1 <= x0 or y1 <= y0:
        return m
    ix0 = min(x1 - 1, x0 + feather // 2)
    iy0 = min(y1 - 1, y0 + feather // 2)
    ix1 = max(ix0 + 1, x1 - feather // 2)
    iy1 = max(iy0 + 1, y1 - feather // 2)
    m[iy0:iy1, ix0:ix1] = 1.0
    k = int(max(3, feather * 2 + 1) | 1)
    m = cv2.GaussianBlur(m, (k, k), max(1.0, feather * 0.48))
    # Hard clamp outside outer bbox
    out = np.zeros((h, w), dtype=np.float32)
    out[y0:y1, x0:x1] = np.clip(m[y0:y1, x0:x1], 0.0, 1.0)
    return out


def calibrate_landmarks(fg_rgba: np.ndarray, form: str = "adult") -> Dict[str, Any]:
    """Measure pixel landmarks directly from the foreground-matted 1024x1024 master."""
    rgb = fg_rgba[:, :, :3]
    alpha = fg_rgba[:, :, 3]
    fg = alpha > 20
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    ys_fg, xs_fg = np.where(fg)
    fg_bbox = [int(xs_fg.min()), int(ys_fg.min()), int(xs_fg.max()), int(ys_fg.max())]

    # 1. Head / face midline & eye apertures
    # Detect face skin region in upper half (y in [220..410], x in [380..620])
    is_skin = (
        fg
        & (rgb[:, :, 0].astype(np.int16) > 208)
        & (rgb[:, :, 1].astype(np.int16) > 164)
        & (rgb[:, :, 2].astype(np.int16) > 140)
        & (rgb[:, :, 0].astype(np.int16) > rgb[:, :, 2].astype(np.int16) + 12)
    )
    face_skin = np.zeros_like(is_skin)
    face_skin[220:410, 380:620] = is_skin[220:410, 380:620]
    ys_fs, xs_fs = np.where(face_skin)
    mid_x = float(np.median(xs_fs)) if len(xs_fs) > 100 else 494.0

    # Find solid face span where center 60px is >= 50% skin
    mid_i = int(round(mid_x))
    skin_rows = [
        y for y in range(220, 405)
        if int(np.sum(face_skin[y, max(0, mid_i - 30):min(W, mid_i + 30)])) >= 26
    ]
    face_y_min = min(skin_rows) if skin_rows else 260
    face_y_max = max(skin_rows) if skin_rows else 366

    # Locate chin gap (row below face_y_max where skin drops to <= 6px)
    chin_y = face_y_max + 2
    for y in range(face_y_max, min(420, face_y_max + 30)):
        cnt = int(np.sum(face_skin[y, max(0, mid_i - 25):min(W, mid_i + 25)]))
        if cnt <= 6:
            chin_y = y
            break

    # Preserve body/keyboard/desk midline (500.0 adult / 497.0 chibi) — do NOT shift desk/arms/pivots
    body_mid_x = 500.0 if form == "adult" else 497.0
    mid_x = body_mid_x
    mid_i = int(round(body_mid_x))

    # Eye centers: real heterochromia iris detection (pink-magenta left, amber-gold right)
    # Use chin_y-relative window so bangs/shadows never clip the top half of the irises.
    eye_y0 = max(240, chin_y - (108 if form == "chibi" else 96))
    eye_y1 = min(408 if form == "chibi" else 340, chin_y - (16 if form == "chibi" else 24))
    eye_span = 92 if form == "chibi" else 76
    lx0, lx1 = max(340, mid_i - eye_span), mid_i - 18
    rx0, rx1 = mid_i + 18, min(660, mid_i + eye_span)

    def _largest_cc_bbox(mask: np.ndarray) -> Optional[Tuple[int, int, int, int]]:
        n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
        if n_c <= 1:
            return None
        best = 1 + int(np.argmax([st_c[i, cv2.CC_STAT_AREA] for i in range(1, n_c)]))
        if int(st_c[best, cv2.CC_STAT_AREA]) < 24:
            return None
        x = int(st_c[best, cv2.CC_STAT_LEFT])
        y = int(st_c[best, cv2.CC_STAT_TOP])
        return x, y, x + int(st_c[best, cv2.CC_STAT_WIDTH]) - 1, y + int(st_c[best, cv2.CC_STAT_HEIGHT]) - 1

    l_r = rgb[eye_y0:eye_y1, lx0:lx1].astype(np.int16)
    l_h = hsv[eye_y0:eye_y1, lx0:lx1]
    l_iris_m = ((l_h[:, :, 0] >= 140) | (l_h[:, :, 0] <= 4)) & (l_h[:, :, 1] >= 75) & (l_h[:, :, 2] >= 45) & (l_r[:, :, 0] >= 90)
    r_r = rgb[eye_y0:eye_y1, rx0:rx1].astype(np.int16)
    r_h = hsv[eye_y0:eye_y1, rx0:rx1]
    r_iris_m = (r_h[:, :, 0] >= 10) & (r_h[:, :, 0] <= 38) & (r_h[:, :, 1] >= 85) & (r_h[:, :, 2] >= 45) & (r_r[:, :, 0] > r_r[:, :, 2] + 35)

    lb = _largest_cc_bbox(l_iris_m)
    rb = _largest_cc_bbox(r_iris_m)
    if lb is not None and rb is not None:
        ilx0, ily0, ilx1, ily1 = lx0 + lb[0], eye_y0 + lb[1], lx0 + lb[2], eye_y0 + lb[3]
        irx0, iry0, irx1, iry1 = rx0 + rb[0], eye_y0 + rb[1], rx0 + rb[2], eye_y0 + rb[3]
        # Vertical aperture from pink iris (amber eye upper lid shadow is dark brown, same height as left eye)
        ey_top = ily0
        ey_bot = max(ily1, iry1)
        ey_cy = round((ey_top + ey_bot) * 0.5, 1)
        ey_ry = round(max(12.5, (ey_bot - ey_top) * 0.5 + (1.0 if form == "adult" else -1.5)), 1)
        if form == "adult":
            # Expand slightly into pure cool white sclera (adult irises sit inside a wider almond eye opening)
            rgb_i_eye = rgb.astype(np.int16)
            sy0_e, sy1_e = min(ey_bot - 2, ey_top + 4), max(ey_top + 5, ey_bot - 4)

            def _expand_sclera(ix0: int, ix1: int, bx0: int, bx1: int, max_step: int = 8) -> Tuple[int, int]:
                sub_e = rgb_i_eye[sy0_e:sy1_e, bx0:bx1]
                scl = (
                    (sub_e[:, :, 0] >= 210)
                    & (sub_e[:, :, 1] >= 202)
                    & (sub_e[:, :, 2] >= 208)
                    & (np.abs(sub_e[:, :, 0] - sub_e[:, :, 2]) <= 18)
                    & ((sub_e[:, :, 0] - sub_e[:, :, 1]) <= 14)
                )
                ex0, ex1 = ix0, ix1
                for x in range(ix0 - 1, max(bx0, ix0 - max_step) - 1, -1):
                    if np.sum(scl[:, x - bx0]) >= 2:
                        ex0 = x
                    else:
                        break
                for x in range(ix1 + 1, min(bx1, ix1 + max_step + 1)):
                    if np.sum(scl[:, x - bx0]) >= 2:
                        ex1 = x
                    else:
                        break
                return ex0, ex1

            elx0, elx1 = _expand_sclera(ilx0, ilx1, lx0, lx1, max_step=8)
            erx0, erx1 = _expand_sclera(irx0, irx1, rx0, rx1, max_step=8)
            rx_sym = round(max((elx1 - elx0) * 0.5, (erx1 - erx0) * 0.5, 16.5), 1)
            eye_l = {"cx": round((elx0 + elx1) * 0.5, 1), "cy": ey_cy, "rx": rx_sym, "ry": ey_ry}
            eye_r = {"cx": round((erx0 + erx1) * 0.5, 1), "cy": ey_cy, "rx": rx_sym, "ry": ey_ry}
        else:
            # Chibi huge round irises fill the aperture; center directly on iris centroids with slight symmetric pad
            rx_sym = round(max((ilx1 - ilx0) * 0.5, (irx1 - irx0) * 0.5) + 1.5, 1)
            eye_l = {"cx": round((ilx0 + ilx1) * 0.5, 1), "cy": ey_cy, "rx": rx_sym, "ry": ey_ry}
            eye_r = {"cx": round((irx0 + irx1) * 0.5, 1), "cy": ey_cy, "rx": rx_sym, "ry": ey_ry}
    else:
        fb_y = 296.0 if form == "adult" else 364.5
        fb_dx = 39.0 if form == "adult" else 50.5
        fb_rx, fb_ry = (16.5, 13.5) if form == "adult" else (20.5, 20.0)
        eye_l = {"cx": round(mid_x - fb_dx, 1), "cy": fb_y, "rx": fb_rx, "ry": fb_ry}
        eye_r = {"cx": round(mid_x + fb_dx, 1), "cy": fb_y, "rx": fb_rx, "ry": fb_ry}
    face_mid_x = round((eye_l["cx"] + eye_r["cx"]) * 0.5, 1)

    # 2. Ahoge & crown hair top (strictly high-value lavender hair, excluding dark chair sheen)
    rgb_i_cap = rgb.astype(np.int16)
    is_lav_hair = (
        fg
        & (rgb_i_cap[:, :, 2] >= 155)
        & ((rgb_i_cap[:, :, 2] - rgb_i_cap[:, :, 0]) >= 28)
        & ((rgb_i_cap[:, :, 2] - rgb_i_cap[:, :, 1]) >= 20)
    )
    # Crown solid hair top: row where >= 34px of center 60px is lavender hair
    crown_y = 160
    for y in range(138, 220):
        row_cnt = int(np.sum(is_lav_hair[y, int(mid_x - 30):int(mid_x + 30)]))
        if row_cnt >= 34:
            crown_y = y
            break

    ahoge_roi = is_lav_hair[max(40, crown_y - 46):crown_y, int(mid_x - 32):int(mid_x + 30)]
    ys_ah, xs_ah = np.where(ahoge_roi)
    ahoge_top_y = int(ys_ah.min()) + max(40, crown_y - 46) if len(ys_ah) else crown_y - 40
    ahoge_pivot_x = round(float(np.mean(xs_ah)) + (mid_x - 32), 1) if len(xs_ah) else mid_x

    # 3. Ears (left/right of crown)
    ear_outer_span = 188 if form == "chibi" else 135
    ear_inner_span = 58 if form == "chibi" else 42
    ear_piv_y_offset = 32 if form == "chibi" else 24

    def _measure_ear(x0: int, x1: int, fb_tip: Tuple[float, float], fb_piv: Tuple[float, float]) -> Tuple[List[float], List[float]]:
        y_base = max(40, ahoge_top_y - 10)
        sub_rgb = rgb[y_base:crown_y + 65, x0:x1].astype(np.int16)
        sub_pink = (sub_rgb[:, :, 0] > 180) & (sub_rgb[:, :, 0] > sub_rgb[:, :, 1] + 10)
        sub_fur = (sub_rgb[:, :, 2] > 145) & ((sub_rgb[:, :, 2] - sub_rgb[:, :, 0]) >= 25)
        sub_ear = sub_pink | sub_fur
        n_ec, lbl_ec, st_ec, _ = cv2.connectedComponentsWithStats(sub_ear.astype(np.uint8), connectivity=8)
        if n_ec > 1:
            best_ec = 1 + int(np.argmax([st_ec[i, cv2.CC_STAT_AREA] for i in range(1, n_ec)]))
            ys_e, xs_e = np.where(lbl_ec == best_ec)
        else:
            ys_e, xs_e = np.where(sub_ear)
        if len(ys_e) < 40:
            return list(fb_tip), list(fb_piv)
        tip_idx = int(np.argmin(ys_e))
        tip_y = float(ys_e[tip_idx] + y_base)
        tip_x = float(xs_e[tip_idx] + x0)
        piv_x = round(float(np.mean(xs_e) + x0), 1)
        piv_y = round(float(crown_y + ear_piv_y_offset), 1)
        return [round(tip_x, 1), round(tip_y, 1)], [piv_x, piv_y]

    ear_tip_l, ear_piv_l = _measure_ear(
        max(0, int(mid_x - ear_outer_span)),
        int(mid_x - ear_inner_span),
        (mid_x - 105, 128),
        (mid_x - 80, 184),
    )
    ear_tip_r, ear_piv_r = _measure_ear(
        int(mid_x + ear_inner_span),
        min(W, int(mid_x + ear_outer_span)),
        (mid_x + 105, 128),
        (mid_x + 80, 184),
    )

    # 4. Keyboard & desk pad bounds
    # Scan strict center strip (mid_x +- 70) below y=715 for solid bright keyboard key rows (>= 50 px)
    kb_bright = fg & (rgb[:, :, 0] > 188) & (rgb[:, :, 1] > 184) & (rgb[:, :, 2] > 202)
    row_sums = np.sum(kb_bright[715:875, max(0, int(mid_x - 70)):min(W, int(mid_x + 70))], axis=1)
    solid_rows = np.where(row_sums >= 50)[0]
    kb_top_scan = (int(solid_rows[0]) + 715) if len(solid_rows) else 758
    kb_sub = kb_bright[max(720, kb_top_scan - 4):912, 240:750]
    ys_kb, xs_kb = np.where(kb_sub)
    if len(xs_kb) > 200:
        kb_x0 = int(xs_kb.min()) + 240
        kb_x1 = int(xs_kb.max()) + 240
        kb_y0 = max(720, kb_top_scan - 4) + int(ys_kb.min())
        kb_y1 = max(720, kb_top_scan - 4) + int(ys_kb.max())
    else:
        kb_x0, kb_x1, kb_y0, kb_y1 = 250, 739, 756, 834
    # White keyboard chassis / keycap outer bounds (tighter than desk pad, avoiding chibi bottom truncation)
    kc_y_start = max(720, kb_top_scan + (6 if form == "chibi" else 0))
    kc_y_end = min(H - 8, kb_top_scan + (96 if form == "chibi" else 84))
    kc_dark = fg & (hsv[:, :, 2] < 162) & (hsv[:, :, 1] < 110)
    kc_row_cnt = np.sum(kc_dark[kc_y_start:kc_y_end, 275:715], axis=1)
    kc_rows = np.where(kc_row_cnt >= 35)[0]
    kc_col_cnt = np.sum(kc_dark[kc_y_start:kc_y_end, 275:715], axis=0)
    kc_cols = np.where(kc_col_cnt >= 6)[0]
    if len(kc_rows) >= 2 and len(kc_cols) >= 2:
        kc_x0 = 275 + int(kc_cols[0])
        kc_x1 = 275 + int(kc_cols[-1])
        kc_y0 = kc_y_start + int(kc_rows[0])
        kc_y1 = kc_y_start + int(kc_rows[-1])
    else:
        kc_x0, kc_y0, kc_x1, kc_y1 = (278, 753, 713, 834) if form != "chibi" else (275, 804, 714, 885)
    desk_cut_y = float(max(720, kb_top_scan - 33))
    pad_col = fg[kb_y1:min(H, kb_y1 + 45), int(mid_x - 40):int(mid_x + 40)]
    ys_pad = np.where(np.any(pad_col, axis=1))[0]
    desk_pad_bottom = (kb_y1 + int(ys_pad.max()) + 1) if len(ys_pad) else min(fg_bbox[3], kb_y1 + 16)

    # 5. Tail centerline & bounding box (right side of chair/torso)
    tail_x_thresh = int(mid_x + (235 if form == "adult" else 205))
    tail_y0 = max(320, chin_y + 35)
    tail_y1 = int(desk_cut_y - 40)
    tail_roi = fg[tail_y0:tail_y1, tail_x_thresh:].copy()
    arm_h = max(0, (tail_y1 - 24) - tail_y0)
    if arm_h < tail_roi.shape[0]:
        tail_roi[arm_h:, :] &= ~(hsv[tail_y0 + arm_h:tail_y1, tail_x_thresh:, 2] < 95)
    n_tr, lbl_tr, st_tr, _ = cv2.connectedComponentsWithStats(tail_roi.astype(np.uint8), connectivity=8)
    tail_comp = np.zeros_like(tail_roi)
    if n_tr > 1:
        best_tr = 1 + int(np.argmax([st_tr[i, cv2.CC_STAT_AREA] for i in range(1, n_tr)]))
        if st_tr[best_tr, cv2.CC_STAT_AREA] > 100:
            tail_comp = lbl_tr == best_tr
    ys_t, xs_t = np.where(tail_comp)
    if len(xs_t) > 100:
        t_x0 = int(xs_t.min()) + tail_x_thresh
        t_x1 = int(xs_t.max()) + tail_x_thresh
        t_y0 = int(ys_t.min()) + tail_y0
        t_y1 = int(ys_t.max()) + tail_y0
        # Sample 5 spine nodes bottom-to-top strictly on the largest connected tail component
        spine_ys = np.linspace(t_y1 - 8, t_y0 + 18, 5)
        tail_spine = []
        for sy in spine_ys:
            sy_i = int(round(sy))
            y_lo = max(0, sy_i - 4 - tail_y0)
            y_hi = min(tail_comp.shape[0], sy_i + 5 - tail_y0)
            row_xs = np.where(tail_comp[y_lo:y_hi, :])[1] + tail_x_thresh
            mx = float(np.mean(row_xs)) if len(row_xs) else float((t_x0 + t_x1) * 0.5)
            tail_spine.append([round(mx, 1), round(float(sy), 1)])
        # Anchor first node slightly inside behind chair/armrest
        tail_spine[0][0] = round(max(mid_x + 190, tail_spine[0][0] - 32.0), 1)
    else:
        t_x0, t_x1, t_y0, t_y1 = 740, 873, 428, 675
        tail_spine = [[735.0, 665.0], [768.0, 625.0], [785.0, 570.0], [790.0, 505.0], [824.0, 450.0]]

    # 6. Neck, chest, hip anchors
    neck_y = float(chin_y + 24)
    chest_y = float(neck_y + 98)
    hip_y = float(min(desk_cut_y - 25, chest_y + 196))

    # Head bounds (hair + face + ears + ahoge, excluding outer chair)
    head_y0 = max(40, min(ahoge_top_y, int(ear_tip_l[1]), int(ear_tip_r[1])) - 8)
    head_y1 = int(chin_y + 48)
    head_x0 = int(mid_x - 168)
    head_x1 = int(mid_x + 168)

    # Chair outer bounds above armrests
    chair_ys, chair_xs = np.where(fg[fg_bbox[1]:int(desk_cut_y), fg_bbox[0]:fg_bbox[2]])
    ch_x0 = int(chair_xs.min()) + fg_bbox[0] if len(chair_xs) else 152
    ch_x1 = int(chair_xs.max()) + fg_bbox[0] if len(chair_xs) else 835
    ch_y0 = fg_bbox[1]
    ch_y1 = int(desk_cut_y + 8)

    return {
        "form": form,
        "mid_x": mid_x,
        "face_mid_x": face_mid_x,
        "fg_bbox": fg_bbox,
        "crown_y": crown_y,
        "ahoge_top_y": ahoge_top_y,
        "ahoge_pivot_x": ahoge_pivot_x,
        "chin_y": chin_y,
        "neck_y": neck_y,
        "chest_y": chest_y,
        "hip_y": hip_y,
        "eye_l": eye_l,
        "eye_r": eye_r,
        "ear_tip_l": ear_tip_l,
        "ear_tip_r": ear_tip_r,
        "ear_piv_l": ear_piv_l,
        "ear_piv_r": ear_piv_r,
        "head_bounds": [head_x0, head_y0, head_x1, head_y1],
        "tail_bbox": [t_x0, t_y0, t_x1, t_y1],
        "tail_spine": tail_spine,
        "kb_bbox": [kb_x0, kb_y0, kb_x1, kb_y1],
        "keycap_bbox": [kc_x0, kc_y0, kc_x1, kc_y1],
        "desk_cut_y": desk_cut_y,
        "desk_pad_bottom": desk_pad_bottom,
        "chair_bbox": [ch_x0, ch_y0, ch_x1, ch_y1],
    }


def _clean_arm_overlay_artifacts(
    rgba: np.ndarray,
    lm: Dict[str, Any],
    *,
    protect_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Remove dangling thin desk-pad border curves, fuzzy pale chair-wing ghost slivers, and tiny dust specks."""
    out = rgba.copy()
    a = out[:, :, 3]
    a_bin = (a > 20).astype(np.uint8)
    if not np.any(a_bin):
        return out
    rgb = out[:, :, :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:H, 0:W]
    mid_x = float(lm["mid_x"])
    kb_x0, kb_y0, kb_x1, kb_y1 = lm["kb_bbox"]
    pad_bot = int(lm["desk_pad_bottom"])
    chin_y = int(lm["chin_y"])

    prot = protect_mask if protect_mask is not None else np.zeros((H, W), dtype=bool)
    # Also protect warm peach hand skin and gold star ornaments from thin-line erosion
    rgb_i = rgb.astype(np.int16)
    warm_skin = (
        (rgb_i[:, :, 0] > 165)
        & (rgb_i[:, :, 1] > 118)
        & (rgb_i[:, :, 2] > 94)
        & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 8)
        & (hsv[:, :, 1] < 130)
    )
    gold_keep = (rgb_i[:, :, 0] > 145) & (rgb_i[:, :, 1] > 118) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] - 4)
    keep_safe = prot | warm_skin | gold_keep

    # 1. Strip dangling 1-5 px desk-pad outer border curves below/beside keyboard (never touch outer tassels |x - mid_x| > 292)
    opened = cv2.morphologyEx(a_bin, cv2.MORPH_OPEN, np.ones((9, 9), np.uint8))
    thick_core = cv2.dilate(opened, np.ones((5, 5), np.uint8)) > 0
    in_pad_line_zone = (np.abs(xx - mid_x) <= 292) & (
        ((yy >= kb_y1 - 12) & (yy <= pad_bot + 42))
        | ((yy >= kb_y0 + 12) & (yy <= pad_bot + 42) & (np.abs(xx - mid_x) >= 200))
    )
    thin_pad_line = (a_bin > 0) & (~thick_core) & in_pad_line_zone & (hsv[:, :, 1] < 145) & (~keep_safe)

    # 2. Strip wispy/shadowed chair-wing ghost trim, chair gold border, dark bolster & detached outer wing ink
    #    peeking past outer hair locks (y in [chin_y+18..590], |x - mid_x| >= 165)
    #    Note: human shoulders end inside |x - mid_x| <= 172 and hands start below y=680, so skin-like gold trim
    #    in [y=chin_y+18..520, |x-mid_x|>=175] is strictly the chair wing border, never skin.
    is_vivid_hair = (
        (a_bin > 0)
        & (hsv[:, :, 0] >= 112)
        & (hsv[:, :, 0] <= 168)
        & (hsv[:, :, 1] >= 53)
        & (hsv[:, :, 2] >= 140)
    )
    hair_ink_keep = (cv2.dilate(is_vivid_hair.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (hsv[:, :, 2] < 135)
    in_upper_wing = (a_bin > 0) & (yy >= chin_y + 18) & (yy <= 590) & (np.abs(xx - mid_x) >= 165)
    wing_skin_guard = warm_skin & (yy >= 520)
    chair_gold_wing = (
        (a_bin > 0)
        & (yy >= chin_y + 18)
        & (yy <= 505)
        & (np.abs(xx - mid_x) >= 174)
        & (~is_vivid_hair)
        & (rgb_i[:, :, 0] > rgb_i[:, :, 2] - 2)
        & (rgb_i[:, :, 0] > 95)
    )
    upper_wing_ghost = (
        in_upper_wing
        & (~wing_skin_guard)
        & (~prot)
        & (~is_vivid_hair)
        & (
            ((hsv[:, :, 1] < 66) & (hsv[:, :, 2] > 140))
            | ((a < 232) & (hsv[:, :, 1] < 74))
            | ((yy <= 492) & (np.abs(xx - mid_x) >= 172) & (~hair_ink_keep) & (hsv[:, :, 2] < 165))
        )
    )
    # Strip any detached outer wing outline ring (thin dark ink curve right outside the stripped white wing)
    wing_outer_ink = (
        (a_bin > 0)
        & (yy >= chin_y + 18)
        & (yy <= 515)
        & (np.abs(xx - mid_x) >= 174)
        & (~wing_skin_guard)
        & (~prot)
        & (~is_vivid_hair)
        & (~hair_ink_keep)
        & (hsv[:, :, 2] < 115)
    )

    drop_mask = thin_pad_line | upper_wing_ghost | wing_outer_ink | chair_gold_wing
    if np.any(drop_mask):
        out[drop_mask, 3] = 0

    # 3. Drop tiny disconnected dust/shard specks (< 220 px at alpha > 8) across the entire layer
    #    (never drop hanging gold sleeve star pendants below y=540)
    rem_bin = (out[:, :, 3] > 8).astype(np.uint8)
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats(rem_bin, connectivity=8)
    for ci in range(1, n_c):
        area = int(st_c[ci, cv2.CC_STAT_AREA])
        if area < 220:
            comp = lbl_c == ci
            if not np.any(comp & gold_keep & (yy >= 540)):
                out[comp, 3] = 0
    return out


def _split_adult_hair_from_arm(
    arm_rgba: np.ndarray,
    side: str,
    mid_sx: float = 493.5,
) -> Tuple[np.ndarray, np.ndarray]:
    """Separate outer pink/lavender back-hair curls from adult arm/sleeve layer so hair stays detached from hands."""
    rgb = arm_rgba[:, :, :3].copy()
    a = arm_rgba[:, :, 3]
    fg = a > 12
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    rgb_i = rgb.astype(np.int16)
    yy, xx = np.mgrid[0:H, 0:W]
    lx = xx.astype(np.float32) if side == "L" else (2.0 * mid_sx - xx.astype(np.float32))

    # Exact symmetric sleeve + white ruffle + navy bow + bare upper arm + hand contour (measured on adult master_idle)
    pts_l = np.array([
        [362, 405], [426, 405], [426, 770], [330, 770],
        [304, 756], [268, 738], [240, 728], [248, 718],
        [268, 696], [289, 670], [308, 638], [320, 606],
        [326, 578], [322, 574], [315, 558], [324, 540],
        [342, 536], [346, 520], [349, 502], [344, 480],
        [356, 476], [362, 440],
    ], dtype=np.int32)
    pts = pts_l if side == "L" else np.array([[int(round(2.0 * mid_sx - p[0])), p[1]] for p in pts_l], dtype=np.int32)
    poly_mask = np.zeros((H, W), dtype=np.uint8)
    cv2.fillPoly(poly_mask, [pts], 1)
    in_arm_poly = poly_mask > 0

    is_skin = fg & (rgb_i[:, :, 0] > 165) & (rgb_i[:, :, 1] > 118) & (rgb_i[:, :, 2] > 94) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 10) & (hsv[:, :, 1] < 130)
    is_gold = fg & (rgb_i[:, :, 0] > 140) & (rgb_i[:, :, 1] > 110) & ((rgb_i[:, :, 0] - rgb_i[:, :, 2]) >= 14)
    is_white_ruffle = fg & (hsv[:, :, 1] < 44) & (hsv[:, :, 2] > 186) & (yy >= 460)
    sat = hsv[:, :, 1]
    val = hsv[:, :, 2]
    hue = hsv[:, :, 0]
    is_hair_hue = (
        ((hue >= 102) & (hue <= 140) & (sat >= 38) & (val >= 112))
        | ((hue >= 132) & (hue <= 179) & (sat >= 26) & (val >= 108))
        | ((rgb_i[:, :, 2] - rgb_i[:, :, 0] >= 18) & (sat >= 40) & (val >= 118))
        | ((rgb_i[:, :, 0] - rgb_i[:, :, 1] >= 18) & (rgb_i[:, :, 2] - rgb_i[:, :, 1] >= 18) & (val >= 118))
    )
    # Exclude grey/white chair bolster slivers (both lower armrest below y=575 and upper-outer wing triangles y=398..574)
    is_chair_sliver = (
        ((yy >= 575) & (~is_hair_hue) & ((sat < 48) | (val < 110)))
        | (
            (yy >= 398)
            & (yy < 575)
            & (lx < 332.0)
            & (~is_skin)
            & (~is_gold)
            & (
                ((sat < 46) & (val > 128))
                | ((hue >= 92) & (hue <= 126) & (sat < 64) & (val < 142))
            )
        )
    )
    outer_hair_color = fg & (~in_arm_poly) & (yy <= 680) & is_hair_hue & (~is_skin) & (~is_gold) & (~is_chair_sliver)
    hair_dil5 = cv2.dilate(outer_hair_color.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    arm_dil3 = cv2.dilate((fg & in_arm_poly).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    outer_hair_ink = fg & (~in_arm_poly) & (yy <= 680) & hair_dil5 & (~arm_dil3) & (val < 128) & (~is_chair_sliver)
    # Strip background pastel hair trapped inside in_arm_poly via outer-edge geodesic peel
    # (stops strictly at dark ink border, dark navy sleeve/bow, white puff ruffle, skin, or gold).
    is_dark_sleeve_core = fg & (hue >= 112) & (hue <= 154) & (sat >= 66) & (val < 142)
    is_hair_barrier = is_skin | is_gold | is_white_ruffle | is_dark_sleeve_core | (val < 92)
    is_pastel_hair_cand = fg & is_hair_hue & (~is_hair_barrier) & (yy >= 405) & (yy <= 665) & (
        (val >= 136) | ((hue >= 138) & (val >= 118))
    )
    # Seed from outer arm boundary & upper/outer hair margin so interior bow highlights stay untouched.
    hair_seed = (outer_hair_color | (is_pastel_hair_cand & (lx < 358.0) & (yy < 482)) | (is_pastel_hair_cand & (lx < 332.0) & (yy >= 482) & (yy <= 665)))
    # Keep ONLY pastel hair components connected to hair_seed (exact contour follow, zero stair-step).
    n_ph, lbl_ph, _, _ = cv2.connectedComponentsWithStats((is_pastel_hair_cand | outer_hair_color).astype(np.uint8), 8)
    seed_u8 = (cv2.dilate(hair_seed.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
    border_hair = np.zeros((H, W), dtype=bool)
    for pi in range(1, n_ph):
        comp_p = lbl_ph == pi
        if np.any(comp_p & seed_u8):
            border_hair |= comp_p & in_arm_poly
    # Also peel 1px soft hair fringe hugging border_hair (without touching dark sleeve ink, ruffle, skin, gold).
    bh_dil = cv2.dilate((outer_hair_color | border_hair).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    border_hair |= bh_dil & fg & in_arm_poly & (~is_hair_barrier) & (yy <= 665) & (lx < 362.0) & is_hair_hue
    # Strip pale gray/white chair-bolster slivers outside lower bell sleeves (y=585..735, lx<312).
    lower_chair_sliver = (
        fg
        & in_arm_poly
        & (yy >= 585)
        & (yy <= 735)
        & (lx < 312.0)
        & (~is_skin)
        & (~is_gold)
        & (~is_dark_sleeve_core)
        & (~is_hair_hue)
        & (sat < 46)
        & (val > 130)
    )
    hair_mask = (outer_hair_color | outer_hair_ink | border_hair) & (~is_skin) & (~is_gold)

    def _fill_local_holes(mask_bool: np.ndarray) -> np.ndarray:
        inv_m = (1 - mask_bool.astype(np.uint8)).astype(np.uint8)
        ff_m = np.zeros((inv_m.shape[0] + 2, inv_m.shape[1] + 2), dtype=np.uint8)
        cv2.floodFill(inv_m, ff_m, (0, 0), 2)
        return (inv_m != 2) | mask_bool

    n_h, lbl_h, st_h, _ = cv2.connectedComponentsWithStats(hair_mask.astype(np.uint8), 8)
    hm_clean = np.zeros((H, W), dtype=bool)
    for i in range(1, n_h):
        if int(st_h[i, cv2.CC_STAT_AREA]) >= 160:
            hm_clean |= (lbl_h == i)
    hm_clean = _fill_local_holes(hm_clean) & fg & ((~in_arm_poly) | border_hair) & (~is_chair_sliver)

    arm_clean = fg & in_arm_poly & (~border_hair) & (~lower_chair_sliver) & (yy <= 769)
    # Inpaint tiny isolated dark keyboard-gap dots stuck between fingers (e.g. R hand x=640..647, y=752..763)
    dark_dot = arm_clean & (yy >= 746) & (yy <= 768) & (val < 110) & (lx >= 325.0) & (lx <= 375.0)
    n_d, lbl_d, st_d, _ = cv2.connectedComponentsWithStats(dark_dot.astype(np.uint8), 8)
    for i in range(1, n_d):
        if int(st_d[i, cv2.CC_STAT_AREA]) <= 90:
            comp = lbl_d == i
            ring = (cv2.dilate(comp.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (~comp)
            skin_ring = ring & is_skin
            if np.any(ring) and float(np.mean(is_skin[ring])) > 0.25 and np.any(skin_ring):
                rgb[comp] = np.median(rgb[skin_ring], axis=0).astype(np.uint8)

    n_a, lbl_a, st_a, _ = cv2.connectedComponentsWithStats(arm_clean.astype(np.uint8), 8)
    ak_clean = np.zeros((H, W), dtype=bool)
    if n_a > 1:
        best_a = 1 + int(np.argmax([st_a[i, cv2.CC_STAT_AREA] for i in range(1, n_a)]))
        ak_clean = (lbl_a == best_a)
    ak_clean = _fill_local_holes(ak_clean) & fg & (yy <= 769)

    hair_rgba = np.zeros_like(arm_rgba)
    hm_f = _blur_mask(hm_clean.astype(np.float32), 0.5)
    hair_rgba[:, :, :3] = arm_rgba[:, :, :3]
    hair_rgba[:, :, 3] = np.clip(np.round(a.astype(np.float32) * hm_f), 0, 255).astype(np.uint8)
    hair_rgba = apply_edge_color_bleed(hair_rgba, radius=14, fringe_clean=True)

    arm_out = np.zeros_like(arm_rgba)
    ak_f = _blur_mask(ak_clean.astype(np.float32), 0.45)
    arm_out[:, :, :3] = rgb
    arm_out[:, :, 3] = np.clip(np.round(a.astype(np.float32) * ak_f), 0, 255).astype(np.uint8)
    return hair_rgba, arm_out


def _shorten_adult_draped_sleeves(rgba: np.ndarray, mid_sx: float = 493.5) -> np.ndarray:
    """Shorten adult outer sleeve tails cleanly into compact wrist-length curved gold-trimmed bell cuffs."""
    out = rgba.copy()
    ss = 4
    gold_col = np.array([222.0, 196.0, 154.0], dtype=np.float32)
    ink_col = np.array([34.0, 24.0, 68.0], dtype=np.float32)
    ctrl_pts = np.array([
        [244.0, 682.0],
        [250.0, 698.0],
        [260.0, 712.0],
        [274.0, 720.0],
        [288.0, 720.0],
        [302.0, 712.0],
        [314.0, 700.0],
    ], dtype=np.float64)
    pts = ctrl_pts
    for _ in range(4):
        nxt = [pts[0]]
        for i in range(len(pts) - 1):
            nxt.append(0.75 * pts[i] + 0.25 * pts[i + 1])
            nxt.append(0.25 * pts[i] + 0.75 * pts[i + 1])
        nxt.append(pts[-1])
        pts = np.array(nxt)
    order = np.argsort(pts[:, 0])
    xs_c, ys_c = pts[order, 0], pts[order, 1]

    for side in ("L", "R"):
        rx0, rx1 = (150, 326) if side == "L" else (661, 840)
        ry0, ry1 = 640, 825
        sub_a = out[ry0:ry1, rx0:rx1, 3]
        if not np.any(sub_a > 10):
            continue
        sub_h, sub_w = ry1 - ry0, rx1 - rx0
        sh_s, sw_s = sub_h * ss, sub_w * ss
        gy_s, gx_s = np.mgrid[0:sh_s, 0:sw_s].astype(np.float32)
        wx = rx0 + (gx_s + 0.5) / ss
        wy = ry0 + (gy_s + 0.5) / ss
        lx = wx if side == "L" else (2.0 * mid_sx - wx)

        sub_rgba_s = cv2.resize(out[ry0:ry1, rx0:rx1], (sw_s, sh_s), interpolation=cv2.INTER_LINEAR)
        rgb_s = sub_rgba_s[:, :, :3].astype(np.float32)
        a_s = sub_rgba_s[:, :, 3].astype(np.float32)
        orig_solid_s = a_s > 28
        sat_s = rgb_s.max(axis=2) - rgb_s.min(axis=2)
        is_white_or_skin_s = (
            ((sat_s < 46) & (rgb_s.min(axis=2) > 180) & (lx >= 282.0))
            | ((rgb_s[:, :, 0] > 175) & (rgb_s[:, :, 0] > rgb_s[:, :, 2] + 10) & (lx >= 295.0))
        )
        in_cut_x = (lx <= 306.0) & (~is_white_or_skin_s)
        y_cap = np.interp(lx, xs_c, ys_c, left=664.0, right=700.0)
        d_below = wy - y_cap
        cut_out_left = lx < 244.0
        fade = np.where(cut_out_left & (~is_white_or_skin_s), np.clip((lx - 241.0) * 1.1, 0.0, 1.0), 1.0)
        fade = np.where(in_cut_x, np.minimum(fade, np.clip(0.5 - d_below * 1.15, 0.0, 1.0)), fade)
        merge_w = np.clip((304.0 - lx) / 10.0, 0.0, 1.0) * np.clip((lx - 242.0) / 5.0, 0.0, 1.0)
        trim_zone = in_cut_x & orig_solid_s & (d_below <= 0.6) & (d_below >= -6.2)
        gold_w = np.clip((d_below + 5.8) / 0.9, 0.0, 1.0) * np.clip((-1.8 - d_below) / 0.9, 0.0, 1.0) * merge_w
        ink_w = np.clip((d_below + 2.2) / 0.8, 0.0, 1.0) * merge_w
        if np.any(trim_zone):
            gw = (gold_w * orig_solid_s.astype(np.float32))[:, :, None]
            iw = (ink_w * orig_solid_s.astype(np.float32))[:, :, None]
            rgb_s = rgb_s * (1.0 - gw) + gold_col[None, None, :] * gw
            rgb_s = rgb_s * (1.0 - iw) + ink_col[None, None, :] * iw
        a_s = a_s * fade
        out[ry0:ry1, rx0:rx1, :3] = cv2.resize(np.clip(np.round(rgb_s), 0, 255).astype(np.uint8), (sub_w, sub_h), interpolation=cv2.INTER_AREA)
        out[ry0:ry1, rx0:rx1, 3] = cv2.resize(np.clip(np.round(a_s), 0, 255).astype(np.uint8), (sub_w, sub_h), interpolation=cv2.INTER_AREA)

    yy, xx = np.mgrid[0:H, 0:W]
    out[(yy >= 728) & ((xx < 274) | (xx > 714)), 3] = 0
    return out


def extract_v6_layers(
    fg_rgba: np.ndarray,
    lm: Dict[str, Any],
    form: Optional[str] = None,
    clean_kb_bgr: Optional[np.ndarray] = None,
    split_idle_arms: bool = True,
    keep_hands: bool = False,
) -> Dict[str, np.ndarray]:
    """Separate structural layers with hidden roots and hole-free keyboard + split idle hands."""
    rgb = fg_rgba[:, :, :3]
    alpha = fg_rgba[:, :, 3].astype(np.float32)
    fg = alpha > 16.0
    rgb_i = rgb.astype(np.int16)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:H, 0:W]

    mid_x = float(lm["mid_x"])
    fg_bbox = lm["fg_bbox"]
    crown_y = int(lm["crown_y"])
    chin_y = int(lm["chin_y"])
    desk_cut_y = int(lm["desk_cut_y"])
    desk_pad_bottom = int(lm["desk_pad_bottom"])
    kb_x0, kb_y0, kb_x1, kb_y1 = lm["kb_bbox"]

    # Color classifiers
    is_lav_hair = (
        fg
        & (hsv[:, :, 1] >= 46)
        & (rgb_i[:, :, 2] >= 148)
        & ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) >= 26)
        & ((rgb_i[:, :, 2] - rgb_i[:, :, 1]) >= 16)
    )
    is_pink_hair = (
        fg
        & (hsv[:, :, 1] >= 42)
        & (rgb_i[:, :, 0] >= 172)
        & (rgb_i[:, :, 2] >= 178)
        & (((rgb_i[:, :, 2] - rgb_i[:, :, 1]) >= 18) | ((rgb_i[:, :, 0] - rgb_i[:, :, 1]) >= 18))
    )
    is_hair_tone = is_lav_hair | is_pink_hair
    is_pink_ear = fg & (rgb_i[:, :, 0] > 175) & (rgb_i[:, :, 0] > rgb_i[:, :, 1] + 8)
    is_skin = (
        fg
        & (rgb_i[:, :, 0] > 200)
        & (rgb_i[:, :, 1] > 152)
        & (rgb_i[:, :, 2] > 125)
        & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 10)
    )
    is_gold_star = fg & (rgb_i[:, :, 0] > 140) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] - 8) & (rgb_i[:, :, 1] > 115)
    is_white_trim = fg & (rgb_i.min(axis=2) > 188) & (hsv[:, :, 1] < 54)
    is_dark_chair_navy = fg & (hsv[:, :, 2] < 120) & (rgb_i[:, :, 2] > rgb_i[:, :, 0] + 6)

    is_chibi = (form or lm.get("form")) == "chibi"

    # ------------------------------------------------------------------
    # 1. AHOGE (crown tuft + 8px hidden stem into crown hair, zero chair rim)
    # ------------------------------------------------------------------
    ah_x0, ah_x1 = max(0, int(mid_x - 32)), min(W, int(mid_x + 28))
    ah_y0, ah_y1 = max(0, int(lm["ahoge_top_y"]) - 3), min(H, crown_y + 8)
    ah_roi = np.zeros((H, W), dtype=bool)
    ah_roi[ah_y0:ah_y1, ah_x0:ah_x1] = True
    ah_cand = ah_roi & (yy <= (crown_y - 1 if is_chibi else crown_y + 2)) & is_lav_hair & (~is_gold_star) & (~is_white_trim)
    n_ah, lbl_ah, st_ah, _ = cv2.connectedComponentsWithStats(ah_cand.astype(np.uint8), connectivity=8)
    ah_core = np.zeros((H, W), dtype=np.uint8)
    for i in range(1, n_ah):
        if st_ah[i, cv2.CC_STAT_AREA] >= 12:
            ah_core[lbl_ah == i] = 1
    ah_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3) if is_chibi else (5, 5))
    ah_outline = (cv2.dilate(ah_core, ah_k) > 0) & ah_roi
    if is_chibi:
        ah_ink_or_hair = (ah_core > 0) | (
            (hsv[:, :, 2] < 82)
            & ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) < 14)
            & (~is_gold_star)
            & (~is_white_trim)
        )
    else:
        ah_ink_or_hair = (ah_core > 0) | ((hsv[:, :, 2] < 125) & (~is_gold_star) & (~is_white_trim))
    ah_mask = ah_outline & ah_ink_or_hair & fg
    if is_chibi:
        dark_navy_arch = (rgb_i[:, :, 2] > rgb_i[:, :, 0] + 10) & (hsv[:, :, 2] < 122) & (yy < crown_y - 1)
        ah_mask &= (~dark_navy_arch)
        n_am, lbl_am, st_am, _ = cv2.connectedComponentsWithStats(ah_mask.astype(np.uint8), connectivity=8)
        if n_am > 1:
            best_am = 1 + int(np.argmax([st_am[i, cv2.CC_STAT_AREA] for i in range(1, n_am)]))
            ah_mask = lbl_am == best_am
    # Narrow stem down into crown hair (only below crown_y - 3)
    stem_half_w = 3 if is_chibi else 6
    stem_zone = (np.abs(xx - lm["ahoge_pivot_x"]) <= stem_half_w) & (yy >= crown_y - 3) & (yy <= crown_y + 7) & is_lav_hair
    ah_mask |= stem_zone
    ah_alpha = alpha * _blur_mask(ah_mask.astype(np.float32), 0.7)
    stem_fade = np.clip((crown_y + 7 - yy) / 7.0, 0.0, 1.0)
    in_stem = yy >= crown_y
    ah_alpha[in_stem] *= stem_fade[in_stem]
    ahoge_rgba = np.dstack([rgb, np.clip(np.round(ah_alpha), 0, 255).astype(np.uint8)])

    # ------------------------------------------------------------------
    # 2. EAR_LEFT & EAR_RIGHT (diagonal seam + 18px root tucked behind head_base)
    # ------------------------------------------------------------------
    ear_outer = 188 if is_chibi else 134
    outer_limit = 184 if is_chibi else 128
    seam_out_dx = 136.0 if is_chibi else 102.0
    seam_out_dy = 58.0 if is_chibi else 46.0

    warm_gold = (rgb_i[:, :, 0] > 145) & (rgb_i[:, :, 1] > 130) & (rgb_i[:, :, 2] < 145)

    def _extract_ear(is_left: bool) -> Tuple[np.ndarray, np.ndarray]:
        if is_left:
            x0 = max(0, int(mid_x - ear_outer))
            x1 = int(mid_x - (58 if is_chibi else 36))
            p_in = (mid_x - (68.0 if is_chibi else 40.0), float(crown_y + (10 if is_chibi else 6)))
            p_out = (mid_x - seam_out_dx, float(crown_y + seam_out_dy))
            tip_y_ear = float(lm["ear_tip_l"][1])
        else:
            x0 = int(mid_x + (58 if is_chibi else 36))
            x1 = min(W, int(mid_x + ear_outer))
            p_in = (mid_x + (68.0 if is_chibi else 40.0), float(crown_y + (10 if is_chibi else 6)))
            p_out = (mid_x + seam_out_dx, float(crown_y + seam_out_dy))
            tip_y_ear = float(lm["ear_tip_r"][1])

        y0 = max(0, int(round(tip_y_ear)) - 3)
        y1 = min(H, crown_y + (72 if is_chibi else 66))
        dx_s = p_out[0] - p_in[0]
        slope = (p_out[1] - p_in[1]) / (dx_s if abs(dx_s) > 1e-3 else 1.0)
        seam_y = p_in[1] + (xx - p_in[0]) * slope

        roi = np.zeros((H, W), dtype=bool)
        roi[y0:y1, x0:x1] = True
        above_seam = yy <= (seam_y + 18.0)
        strict_above = yy <= (seam_y + 2.0)

        ear_fur_pink = roi & above_seam & (is_lav_hair | is_pink_ear)
        if is_chibi:
            ear_fur_pink &= (~is_dark_chair_navy) & (~warm_gold)
        n_e, lbl_e, st_e, _ = cv2.connectedComponentsWithStats(ear_fur_pink.astype(np.uint8), connectivity=8)
        ear_core = np.zeros((H, W), dtype=np.uint8)
        if n_e > 1:
            # Keep largest ear component(s) >= 120 px (excludes stray chair trim specks)
            for i in range(1, n_e):
                if st_e[i, cv2.CC_STAT_AREA] >= 120:
                    ear_core[lbl_e == i] = 1

        # Fill enclosed white fluff ONLY inside ear_core convex/hole interior (connected holes inside ear_core)
        ear_closed = cv2.morphologyEx(ear_core, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
        # Flood-fill outside of ear_closed so only interior fluff holes get filled
        ear_inv = (1 - ear_closed).astype(np.uint8)
        ff_e = np.zeros((H + 2, W + 2), dtype=np.uint8)
        cv2.floodFill(ear_inv, ff_e, (0, 0), 2)
        ear_filled = (ear_inv != 2).astype(np.uint8) | ear_core
        ear_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3) if is_chibi else (5, 5))
        ear_dil = (cv2.dilate(ear_filled, ear_k) > 0) & roi & above_seam & fg
        outer_x_limit = (xx >= (mid_x - outer_limit)) if is_left else (xx <= (mid_x + outer_limit))
        if is_chibi:
            excl_halo = ((hsv[:, :, 2] < 118) | is_gold_star) & (ear_filled == 0)
            ear_mask = ear_dil & outer_x_limit & (~is_dark_chair_navy) & (~warm_gold) & (~excl_halo)
            n_em, lbl_em, st_em, _ = cv2.connectedComponentsWithStats(ear_mask.astype(np.uint8), connectivity=8)
            ear_clean = np.zeros((H, W), dtype=bool)
            if n_em > 1:
                best_em = 1 + int(np.argmax([st_em[i, cv2.CC_STAT_AREA] for i in range(1, n_em)]))
                if st_em[best_em, cv2.CC_STAT_AREA] >= 200:
                    ear_clean = lbl_em == best_em
            ear_mask = ear_clean
        else:
            ear_mask = ear_dil & outer_x_limit & (~((hsv[:, :, 2] < 105) & (ear_filled == 0)))

        ear_alpha = alpha * _blur_mask(ear_mask.astype(np.float32), 0.7)
        ear_rgba = np.dstack([rgb, np.clip(np.round(ear_alpha), 0, 255).astype(np.uint8)])
        visible_footprint = ear_mask & strict_above
        return ear_rgba, visible_footprint

    ear_left_rgba, ear_l_foot = _extract_ear(True)
    ear_right_rgba, ear_r_foot = _extract_ear(False)

    # ------------------------------------------------------------------
    # 3. TAIL (continuous right-side tail bridged smoothly behind armrest; zero flat purple slab)
    # ------------------------------------------------------------------
    t_x0, t_y0, t_x1, t_y1 = lm["tail_bbox"]

    # Detect actual left & right dark-slate armrest pads cleanly (excluding bright tail fur & true violet sleeve ribbons)
    not_bright_tail = ~((rgb_i[:, :, 2] >= 165) & (hsv[:, :, 1] >= 46))
    not_purple_ribbon = ~((hsv[:, :, 0] >= 123) & (hsv[:, :, 0] <= 160) & (hsv[:, :, 1] >= 100))
    arm_band = (
        fg
        & (yy >= desk_cut_y - 125)
        & (yy <= desk_cut_y + 12)
        & (hsv[:, :, 2] < 176)
        & ((hsv[:, :, 1] < 115) | (hsv[:, :, 2] < 92))
        & not_bright_tail
        & not_purple_ribbon
    )

    def _extract_armrest_pad(cand_mask: np.ndarray, outer_thresh: float, is_right: bool) -> np.ndarray:
        n_ar, lbl_ar, st_ar, _ = cv2.connectedComponentsWithStats(cand_mask.astype(np.uint8), connectivity=8)
        out_pad = np.zeros((H, W), dtype=bool)
        for i in range(1, n_ar):
            if st_ar[i, cv2.CC_STAT_AREA] < 150:
                continue
            comp = lbl_ar == i
            hits_outer = np.any(comp & ((xx > outer_thresh) if is_right else (xx < outer_thresh)))
            if hits_outer:
                out_pad |= comp
        rim = (
            (cv2.dilate(out_pad.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
            & fg
            & (hsv[:, :, 2] < 125)
            & not_bright_tail
            & not_purple_ribbon
        )
        return out_pad | rim

    is_left_armrest = _extract_armrest_pad(arm_band & (xx < mid_x - 205), mid_x - 235, False)
    is_right_armrest = _extract_armrest_pad(arm_band & (xx > mid_x + 205), mid_x + 235, True)

    # Smooth angled upper contour of right armrest (for clean upper/lower tail split & hidden bridge)
    arm_excl = np.zeros((H, W), dtype=bool)
    ry_ar, rx_ar = np.where(is_right_armrest)
    if len(rx_ar) > 20:
        ax_min, ax_max = int(rx_ar.min()), int(rx_ar.max())
        xs_u = np.arange(ax_min, ax_max + 1)
        top_ys = np.array([float(ry_ar[rx_ar == x].min()) if np.any(rx_ar == x) else np.nan for x in xs_u], dtype=np.float32)
        valid = ~np.isnan(top_ys)
        if np.sum(valid) >= 4:
            top_ys = np.interp(xs_u, xs_u[valid], top_ys[valid])
            k_s = np.ones(9, dtype=np.float32) / 9.0
            pad_y = np.pad(top_ys, 4, mode="edge")
            smooth_top = np.convolve(pad_y, k_s, mode="valid")
            slope_l = float(smooth_top[min(10, len(smooth_top) - 1)] - smooth_top[0]) / max(1.0, float(min(10, len(smooth_top) - 1)))
            slope_l = float(np.clip(slope_l, -0.35, 0.85))
            ext_x0 = max(int(mid_x + 185), ax_min - 16)
            for x in range(ext_x0, min(W, ax_max + 8)):
                if x < ax_min:
                    cy_top = smooth_top[0] - slope_l * float(ax_min - x)
                elif x <= ax_max:
                    cy_top = smooth_top[x - ax_min]
                else:
                    cy_top = smooth_top[-1]
                y_cut = max(0, int(round(cy_top)) + 1)
                arm_excl[y_cut:, x] = True
    arm_excl |= is_right_armrest

    tail_roi_box = np.zeros((H, W), dtype=bool)
    tail_roi_box[max(0, t_y0 - 8):min(H, desk_cut_y - 6), max(int(mid_x + 195), t_x0 - 24):min(W, t_x1 + 8)] = True
    tail_fur_raw = fg & tail_roi_box & (is_hair_tone | ((hsv[:, :, 1] >= 46) & (rgb_i[:, :, 2] >= 122)))
    white_chair_edge = (hsv[:, :, 1] < 42) & (hsv[:, :, 2] > 125)
    tail_fur_raw &= (~white_chair_edge) & (~arm_excl)
    tail_fur = (cv2.morphologyEx(tail_fur_raw.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0) & (~arm_excl) & (~white_chair_edge)
    tail_cand = (
        (cv2.dilate(tail_fur.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
        & fg
        & tail_roi_box
        & (is_hair_tone | ((hsv[:, :, 1] >= 46) & (rgb_i[:, :, 2] >= 122)) | (hsv[:, :, 2] < 72))
        & (~white_chair_edge)
        & (~arm_excl)
    )
    n_t, lbl_t, st_t, _ = cv2.connectedComponentsWithStats(tail_cand.astype(np.uint8), connectivity=8)
    tail_upper_mask = np.zeros((H, W), dtype=bool)
    if n_t > 1:
        best_t = 1 + int(np.argmax([st_t[i, cv2.CC_STAT_AREA] for i in range(1, n_t)]))
        tail_upper_mask = lbl_t == best_t

    # Also capture real lower tail fur re-emerging underneath the dark armrest (strictly disjoint from tail_upper_mask!)
    tail_lower_mask = np.zeros((H, W), dtype=bool)
    ys_tu_chk, _ = np.where(tail_upper_mask)
    if not is_chibi and len(ys_tu_chk) > 20:
        lower_y_min = max(0, int(ys_tu_chk.max()) - 2)
        lower_tail_roi = np.zeros((H, W), dtype=bool)
        lower_tail_roi[lower_y_min:min(H, desk_cut_y + 4), int(mid_x + 175):min(W, int(mid_x + 285))] = True
        lower_blue_lav = (
            fg
            & lower_tail_roi
            & (~tail_upper_mask)
            & (~is_right_armrest)
            & (~white_chair_edge)
            & not_purple_ribbon
            & (hsv[:, :, 0] >= 104)
            & (hsv[:, :, 0] <= 132)
            & (hsv[:, :, 1] >= 44)
            & (hsv[:, :, 1] <= 165)
            & (rgb_i[:, :, 2] >= 132)
            & ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) >= 14)
        )
        # Keep only largest connected lower blue-lavender fur segment underneath the armrest
        n_tl, lbl_tl, st_tl, _ = cv2.connectedComponentsWithStats(lower_blue_lav.astype(np.uint8), connectivity=8)
        if n_tl > 1:
            best_tl = 1 + int(np.argmax([st_tl[i, cv2.CC_STAT_AREA] for i in range(1, n_tl)]))
            if st_tl[best_tl, cv2.CC_STAT_AREA] >= 180:
                tail_lower_mask = lbl_tl == best_tl
                tail_lower_mask = (
                    (cv2.morphologyEx(tail_lower_mask.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0)
                    & (~is_right_armrest)
                    & (~white_chair_edge)
                )
                # Anchor tail_spine[0] directly at the real lower tail root tucked behind dress/bolster
                ys_tl_r, xs_tl_r = np.where(tail_lower_mask)
                if len(ys_tl_r) > 20:
                    y_bot_cut = max(int(ys_tl_r.min()), int(ys_tl_r.max()) - 10)
                    bot_sel = ys_tl_r >= y_bot_cut
                    lm["tail_spine"][0] = [
                        round(float(np.mean(xs_tl_r[bot_sel])), 1),
                        round(float(np.mean(ys_tl_r[bot_sel])), 1),
                    ]

    tail_mask = tail_upper_mask | tail_lower_mask
    tail_rgb = rgb.copy()
    tail_alpha = alpha * _blur_mask(tail_mask.astype(np.float32), 0.7)

    # Softly bridge ONLY behind the solid dark armrest between upper tail & lower tail (never sticking outside armrest!)
    ys_tu, xs_tu = np.where(tail_upper_mask)
    ys_tl, xs_tl = np.where(tail_lower_mask)
    if len(ys_tu) > 40 and len(ys_tl) > 40:
        u_y1 = int(ys_tu.max())
        u_band = tail_upper_mask & (yy >= max(0, u_y1 - 12)) & (yy <= u_y1)
        uy_b, ux_b = np.where(u_band)
        l_y0 = int(ys_tl.min())
        l_band = tail_lower_mask & (yy >= l_y0) & (yy <= min(H - 1, l_y0 + 18))
        ly_b, lx_b = np.where(l_band)
        if len(ux_b) >= 4 and len(lx_b) >= 4:
            u_xl, u_xr = float(ux_b.min()), float(ux_b.max())
            l_xl, l_xr = float(lx_b.min()), float(lx_b.max())
            u_col = np.median(rgb[uy_b, ux_b], axis=0).astype(np.float32)
            l_col = np.median(rgb[ly_b, lx_b], axis=0).astype(np.float32)
            bridge_mask = np.zeros((H, W), dtype=bool)
            y_start = max(0, u_y1 - 4)
            y_end = min(H - 1, max(int(ys_tl.max()), l_y0 + 10))
            span = max(1.0, float(y_end - y_start))
            for by in range(y_start, y_end + 1):
                bt = float(np.clip((by - y_start) / span, 0.0, 1.0))
                bt_s = bt * bt * (3.0 - 2.0 * bt)
                # Slightly round inward near bridge extremes so tail hides smoothly without hard angled notches
                taper = 4.0 * bt * (1.0 - bt)
                bx0 = int(round(u_xl + (l_xl - u_xl) * bt_s + 2.0 * taper))
                bx1 = int(round(u_xr + (l_xr - u_xr) * bt_s - 2.0 * taper))
                if bx1 > bx0:
                    fill_cols = np.arange(max(0, bx0), min(W, bx1 + 1))
                    hidden = is_right_armrest[by, fill_cols]
                    if np.any(hidden):
                        b_cols = fill_cols[hidden]
                        col_now = np.clip(np.round(u_col * (1.0 - bt_s) + l_col * bt_s), 0, 255).astype(np.uint8)
                        tail_rgb[by, b_cols] = col_now
                        # Soft vertical fade toward the very bottom edge to avoid hard polygonal cutoff
                        edge_a = 255.0 * min(1.0, max(0.0, (y_end - by + 1.0) / 14.0))
                        tail_alpha[by, b_cols] = np.maximum(tail_alpha[by, b_cols], edge_a)
                        bridge_mask[by, b_cols] = True
            # Tuck root smoothly behind the right chair bolster/dress (blur outer bridge alpha slightly)
            if np.any(bridge_mask):
                bm_soft = _blur_mask(bridge_mask.astype(np.float32), 1.4)
                b_edge = (bm_soft > 0.02) & (~tail_mask) & is_right_armrest
                tail_alpha[b_edge] = np.maximum(tail_alpha[b_edge], bm_soft[b_edge] * 255.0)
                tail_mask = tail_mask | bridge_mask
    elif len(ys_tu) > 40:
        # Chibi or fallback: gently extend bottom fur contour strictly down-left behind armrest (zero horizontal slab!)
        u_y1 = int(ys_tu.max())
        u_band = tail_upper_mask & (yy >= max(0, u_y1 - 10)) & (yy <= u_y1)
        uy_b, ux_b = np.where(u_band)
        if len(ux_b) >= 4:
            u_xl, u_xr = float(ux_b.min()), float(ux_b.max())
            u_col = np.median(rgb[uy_b, ux_b], axis=0).astype(np.float32)
            for dy in range(1, 22):
                by = min(H - 1, u_y1 + dy)
                bx0 = max(int(mid_x + 180), int(round(u_xl - dy * 0.85)))
                bx1 = min(W - 1, int(round(u_xr - dy * 0.65)))
                if bx1 > bx0:
                    cols = np.arange(bx0, bx1 + 1)
                    hidden = is_right_armrest[by, cols]
                    if np.any(hidden):
                        hc = cols[hidden]
                        tail_rgb[by, hc] = np.clip(np.round(u_col * (1.0 - dy * 0.01)), 0, 255).astype(np.uint8)
                        tail_alpha[by, hc] = 255.0 * max(0.0, 1.0 - dy / 24.0)
                        tail_mask[by, hc] = True

    tail_rgba = np.dstack([tail_rgb, np.clip(np.round(tail_alpha), 0, 255).astype(np.uint8)])

    # ------------------------------------------------------------------
    # 4. CHAIR_BACK vs CHARACTER (smooth sleeve protection & symmetric wing reconstruction)
    # ------------------------------------------------------------------
    # Explicit purple-sleeve tone protection + connected white lace cuffs (zero stepped y-row cutouts)
    # Require deeper saturation/value below kb_top_y so pale lavender desk pad is never matched
    kb_top_guard = max(desk_cut_y + 10, kb_y0 - (1 if is_chibi else 2))
    is_sleeve_tone = fg & (hsv[:, :, 0] >= 110) & (hsv[:, :, 0] <= 158) & (hsv[:, :, 1] >= 40) & (hsv[:, :, 2] < 220)
    sleeve_corridor_w = 198 if not is_chibi else 204
    sleeve_cand = (
        fg
        & (yy >= int(lm["neck_y"]) + 10)
        & is_sleeve_tone
        & ((yy < kb_top_guard) | ((hsv[:, :, 1] >= 92) & (hsv[:, :, 2] < 185)))
        & (
            ((np.abs(xx - mid_x) <= sleeve_corridor_w) & (hsv[:, :, 1] >= 85))
            | ((yy >= desk_cut_y - 52) & (hsv[:, :, 0] >= 120) & (hsv[:, :, 1] >= 106))
        )
        & (~is_left_armrest)
        & (~is_right_armrest)
    )
    # Exclude outer chair bolster corners above chest_y + 55 outside the arm corridor
    sleeve_cand &= ~((yy < int(lm["chest_y"]) + 55) & (np.abs(xx - mid_x) > 186))
    n_sl, lbl_sl, st_sl, _ = cv2.connectedComponentsWithStats(sleeve_cand.astype(np.uint8), connectivity=8)
    sleeve_protect = np.zeros((H, W), dtype=bool)
    for i in range(1, n_sl):
        if st_sl[i, cv2.CC_STAT_AREA] < 40:
            continue
        comp = lbl_sl == i
        if np.any(comp & ((np.abs(xx - mid_x) <= 186) & (yy >= int(lm["neck_y"]) + 14) & (yy <= desk_cut_y))):
            sleeve_protect |= comp
    # Protect connected white lace cuffs (wrist & shoulder puffs only — strictly inside chair wing inner margin!)
    cuff_zone_mask = (
        ((yy >= int(lm["neck_y"]) - 6) & (yy <= int(lm["chest_y"]) + 28) & (np.abs(xx - mid_x) <= 172))
        | ((yy >= kb_y0 - 75) & (yy <= kb_y0 + 20) & (np.abs(xx - mid_x) <= 194))
    )
    sleeve_cuffs = (
        (cv2.dilate(sleeve_protect.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0)
        & is_white_trim
        & cuff_zone_mask
    )
    sleeve_gold = (
        (cv2.dilate(sleeve_protect.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0)
        & is_gold_star
        & (yy >= int(lm["neck_y"]))
        & ((np.abs(xx - mid_x) <= 196) | (yy >= desk_cut_y - 40))
    )
    sleeve_protect = (
        (cv2.morphologyEx((sleeve_protect | sleeve_cuffs | sleeve_gold).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0)
        & fg
        & (~is_left_armrest)
        & (~is_right_armrest)
    )
    # Include hanging diamond star pendants attached below adult sleeve ribbons (exclude lavender desk pad & its ink rim!)
    if not is_chibi:
        pendant_cand = (
            fg
            & (yy >= desk_cut_y - 10)
            & (np.abs(xx - mid_x) >= 200)
            & (~is_left_armrest)
            & (~is_right_armrest)
            & (
                (yy > desk_pad_bottom + 2)
                | is_gold_star
                | ((hsv[:, :, 0] >= 118) & (hsv[:, :, 0] <= 158) & (hsv[:, :, 1] >= 84) & (hsv[:, :, 2] < 205))
            )
        )
        n_pd, lbl_pd, st_pd, _ = cv2.connectedComponentsWithStats(pendant_cand.astype(np.uint8), connectivity=8)
        sp_dil = cv2.dilate(sleeve_protect.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0
        for i in range(1, n_pd):
            comp = lbl_pd == i
            if np.any(comp & sp_dil):
                sleeve_protect |= comp
        # Include crisp 2px dark outline rim hugging ONLY solid purple ribbon & hanging star pendants
        ribbon_rim = (
            (cv2.dilate(sleeve_protect.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
            & fg
            & (hsv[:, :, 2] < 135)
            & (yy >= desk_cut_y - 25)
            & (~is_left_armrest)
            & (~is_right_armrest)
        )
        sleeve_protect |= ribbon_rim

    hair_core = (is_hair_tone & ((yy < 450) | (np.abs(xx - mid_x) <= 192))) if is_chibi else is_hair_tone
    # Include 3px dark outline rim around hair curls WITHOUT grabbing outer white chair wings or dark bolsters
    hair_rim = (
        (cv2.dilate(hair_core.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
        & fg
        & (~is_white_trim)
        & (~is_dark_chair_navy)
        & (~is_left_armrest)
        & (~is_right_armrest)
        & (np.abs(xx - mid_x) <= (186 if is_chibi else 198))
    )
    hair_protect = hair_core | hair_rim
    torso_core_protect = (np.abs(xx - mid_x) <= 118) & fg & (yy >= int(lm["neck_y"]))
    char_protect = hair_protect | is_skin | sleeve_protect | torso_core_protect | ear_l_foot | ear_r_foot | ah_mask
    # Only exempt outer white chair wings (|xx - mid_x| >= 158) from char_protect_dil; inner white dress/lace stays protected
    char_protect_dil = (
        (cv2.dilate(char_protect.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
        & fg
        & (~(is_white_trim & (np.abs(xx - mid_x) >= 158) & (yy <= int(lm["chest_y"]) + 10)))
        & (~is_left_armrest)
        & (~is_right_armrest)
    ) | char_protect

    chair_visible = np.zeros((H, W), dtype=bool)
    chair_visible |= fg & (yy < crown_y - 1)
    chair_visible |= fg & (is_left_armrest | is_right_armrest)

    chair_scan_y1 = min(H, desk_cut_y + 10)
    upper_split_y = int(lm["chest_y"]) + 10
    for y in range(crown_y - 1, chair_scan_y1):
        row_fg = fg[y]
        if not np.any(row_fg):
            continue
        if y <= upper_split_y:
            # Above chest: outer chair outside hair + shoulder puffs (preserves inner quilted pockets)
            env = (is_hair_tone[y] | is_skin[y] | sleeve_protect[y]) & (np.abs(xx[y] - mid_x) <= 178)
            hxs = np.where(env)[0]
            if len(hxs):
                hl, hr = int(hxs.min()), int(hxs.max())
                chair_visible[y, :max(0, hl - 1)] |= row_fg[:max(0, hl - 1)]
                chair_visible[y, min(W, hr + 2):] |= row_fg[min(W, hr + 2):]
        else:
            # Below chest: smooth contour-following subtraction of char_protect_dil (zero rectangular steps)
            chair_visible[y] |= row_fg & (~char_protect_dil[y])

    # Capture dark-navy chair pockets trapped between hair buns/locks in head_base zone
    dark_pock_cand = (
        fg
        & (yy >= crown_y)
        & (yy <= chin_y + 18)
        & (np.abs(xx - mid_x) >= 96)
        & is_dark_chair_navy
        & (~is_hair_tone)
        & (~is_skin)
    )
    n_dp, lbl_dp, st_dp, _ = cv2.connectedComponentsWithStats(dark_pock_cand.astype(np.uint8), connectivity=8)
    for i in range(1, n_dp):
        if st_dp[i, cv2.CC_STAT_AREA] >= 20:
            chair_visible |= (lbl_dp == i)

    # Also capture inner white & shadowed lavender-white chair wing pockets between hair locks and chair rim (y=260..545)
    is_shadowed_wing_trim = fg & (rgb_i.min(axis=2) > 152) & (hsv[:, :, 1] < 62) & (~is_hair_tone)
    chair_pockets = fg & (yy >= 260) & (yy <= 545) & (
        ((xx >= mid_x - 245) & (xx <= mid_x - 130))
        | ((xx >= mid_x + 132) & (xx <= mid_x + 248))
    ) & (is_white_trim | is_shadowed_wing_trim) & (~is_hair_tone) & (~sleeve_protect)
    chair_visible |= chair_pockets
    chair_visible &= (~(tail_mask & (~is_right_armrest))) & (~ah_mask) & (~ear_l_foot) & (~ear_r_foot) & (~char_protect)
    chair_visible &= ~((np.abs(xx - mid_x) < 105) & (yy >= crown_y))
    # Inside torso/skirt core below crown_y, never let stray white dress/lace specks into chair_visible
    chair_visible &= ~((np.abs(xx - mid_x) < 168) & (yy >= int(lm["chest_y"])) & is_white_trim)
    chair_visible = (
        (cv2.morphologyEx(chair_visible.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0)
        & fg
        & (~(tail_mask & (~is_right_armrest)))
        & (~ah_mask)
        & (~ear_l_foot)
        & (~ear_r_foot)
        & (~char_protect)
    )

    # ------------------------------------------------------------------
    # 5. KEYBOARD_FG vs TORSO_BODY & HEAD_BASE (clean_kb_bgr replacement + viewer-space sleeves)
    # ------------------------------------------------------------------
    char_mask = fg & (~chair_visible) & (~tail_mask)

    kb_top_y = max(desk_cut_y + 6, kb_y0 - (22 if is_chibi else 0))
    pad_x0 = max(0, kb_x0 - 44)
    pad_x1 = min(W, kb_x1 + 42)
    kb_region = np.zeros((H, W), dtype=bool)
    kb_region[kb_top_y:desk_pad_bottom + 2, pad_x0:pad_x1] = char_mask[kb_top_y:desk_pad_bottom + 2, pad_x0:pad_x1]

    hand_inner = 38 if not is_chibi else 40
    hand_skin_y1 = kb_y1 + 14
    l_hand_box = (xx >= mid_x - 212) & (xx <= mid_x - hand_inner) & is_skin & (yy >= kb_y0 - 56) & (yy <= hand_skin_y1)
    r_hand_box = (xx >= mid_x + hand_inner) & (xx <= mid_x + 212) & is_skin & (yy >= kb_y0 - 56) & (yy <= hand_skin_y1)
    hands_cut_raw = l_hand_box | r_hand_box
    hands_cut = cv2.dilate(hands_cut_raw.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0

    # Color-match clean_kb_bgr to master_bgr using median gain on unobstructed center-bottom keycaps
    clean_kb_matched_rgb: Optional[np.ndarray] = None
    clean_kb_fg_mask: Optional[np.ndarray] = None
    if clean_kb_bgr is not None:
        gain_y0 = max(kb_y0 + 10, kb_y1 - 24)
        gain_y1 = max(gain_y0 + 4, kb_y1 - 4)
        gain_x0 = max(0, int(mid_x - 65))
        gain_x1 = min(W, int(mid_x + 65))
        m_patch = cv2.cvtColor(rgb[gain_y0:gain_y1, gain_x0:gain_x1], cv2.COLOR_RGB2BGR).astype(np.float32)
        c_patch = clean_kb_bgr[gain_y0:gain_y1, gain_x0:gain_x1].astype(np.float32)
        valid_g = (~hands_cut[gain_y0:gain_y1, gain_x0:gain_x1]) & (np.min(c_patch, axis=2) > 40)
        if np.sum(valid_g) >= 80:
            m_med = np.median(m_patch[valid_g], axis=0)
            c_med = np.maximum(1.0, np.median(c_patch[valid_g], axis=0))
            gain = np.clip(m_med / c_med, 0.88, 1.12)
        else:
            gain = np.ones(3, dtype=np.float32)
        matched_bgr = np.clip(np.round(clean_kb_bgr.astype(np.float32) * gain[None, None, :]), 0, 255).astype(np.uint8)
        clean_kb_matched_rgb = cv2.cvtColor(matched_bgr, cv2.COLOR_BGR2RGB)
        ckb_rgba = extract_foreground_rgba(matched_bgr, drop_small_islands=False)
        _fill_kb_bbox_solid(ckb_rgba, matched_bgr, lm["kb_bbox"])
        clean_kb_fg_mask = ckb_rgba[:, :, 3] > 16

    # Build smooth desk-pad + keyboard polygon silhouette (no L-shaped step jump, no adult sleeve ribbons)
    if clean_kb_fg_mask is not None:
        ckb_hsv = cv2.cvtColor(clean_kb_matched_rgb, cv2.COLOR_RGB2HSV)
        kc_x0, kc_y0, kc_x1, kc_y1 = lm.get("keycap_bbox") or lm["kb_bbox"]
        # Pale lavender desk pad + white keyboard inside [kc_x0..kc_x1] or pale pastel pad (V in [176..243], S in [14..76]);
        # exclude dark saturated purple sleeve ribbons AND trapped pure-white bg pockets outside keycap_bbox
        in_kc_x = (xx >= kc_x0 - 8) & (xx <= kc_x1 + 8)
        in_kc_box = in_kc_x & (yy >= kc_y0 - 4) & (yy <= kc_y1 + 6)
        is_pale_pad = (ckb_hsv[:, :, 2] >= 176) & (ckb_hsv[:, :, 2] <= 243) & (ckb_hsv[:, :, 1] >= 14) & (ckb_hsv[:, :, 1] <= 76)
        is_trapped_white = (~in_kc_box) & (ckb_hsv[:, :, 2] >= 242) & (ckb_hsv[:, :, 1] <= 14)
        kb_pad_scan = (
            clean_kb_fg_mask
            & (~is_trapped_white)
            & (in_kc_x | is_pale_pad)
            & (yy >= kb_top_y if not is_chibi else (yy >= kb_top_y - 2))
            & (yy <= desk_pad_bottom + 4)
            & (xx >= max(0, pad_x0 - 44))
            & (xx <= min(W, pad_x1 + 44))
        )
        # Exclude torso dress/belt sitting above the desk pad's top horizontal rim (keep desk pad's own top ink rim intact)
        pad_top_row_y = kb_top_y
        side_pad = kb_pad_scan & is_pale_pad & (np.abs(xx - mid_x) >= 135) & (np.abs(xx - mid_x) <= 265)
        ys_sp, _ = np.where(side_pad)
        if len(ys_sp):
            pad_top_row_y = max(kb_top_y if not is_chibi else kb_top_y - 1, int(np.percentile(ys_sp, 2)) - (0 if not is_chibi else 2))
        kb_cand = kb_pad_scan & (yy >= pad_top_row_y)
    else:
        kb_cand = kb_region & (~hands_cut) & (~sleeve_protect)

    n_kb, lbl_kb, st_kb, _ = cv2.connectedComponentsWithStats(kb_cand.astype(np.uint8), connectivity=8)
    kb_mask = np.zeros((H, W), dtype=bool)
    if n_kb > 1:
        best_kb = 1 + int(np.argmax([st_kb[i, cv2.CC_STAT_AREA] for i in range(1, n_kb)]))
        kb_mask = lbl_kb == best_kb
    kb_mask = (cv2.morphologyEx(kb_mask.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)) > 0)
    # Include the 2px outer ink border of the lavender desk pad without grabbing outer dark sleeve ribbons
    kb_border_allow = (~((ckb_hsv[:, :, 0] >= 115) & (ckb_hsv[:, :, 0] <= 158) & (ckb_hsv[:, :, 1] >= 80) & (ckb_hsv[:, :, 2] < 175) & ((xx < kc_x0 - 8) | (xx > kc_x1 + 8)))) if clean_kb_fg_mask is not None else np.ones((H, W), dtype=bool)
    kb_mask = (cv2.dilate(kb_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & kb_border_allow & (yy >= (kb_top_y if not is_chibi else kb_top_y - 2)) & (yy <= desk_pad_bottom + 4)
    if clean_kb_fg_mask is not None:
        kb_mask &= clean_kb_fg_mask & (~is_trapped_white)
    else:
        kb_mask &= fg & (~hands_cut) & (~sleeve_protect)

    kb_rgb = rgb.copy()
    kb_alpha = alpha * _blur_mask(kb_mask.astype(np.float32), 0.6)
    if clean_kb_matched_rgb is not None:
        # Replace entire obstructed keyboard/desk-pad interior (hands, outlines, shadows, cuffs, overhanging ribbons)
        diff_kb = np.abs(rgb.astype(np.int16) - clean_kb_matched_rgb.astype(np.int16)).max(axis=2)
        hands_cut_dil = cv2.dilate(hands_cut.astype(np.uint8), np.ones((17, 17), np.uint8)) > 0
        in_kb_interior = (
            kb_mask
            & (xx >= kb_x0 - 14)
            & (xx <= kb_x1 + 14)
            & (yy >= kb_top_y - 1)
            & (yy <= kb_y1 + 16)
        )
        replace_zone = kb_mask & (
            (in_kb_interior & ((diff_kb > 12) | hands_cut_dil))
            | (sleeve_protect & (diff_kb > 12))
            | (hands_cut_dil & (yy >= kb_top_y - 1))
        )
        if np.any(replace_zone):
            kb_rgb[replace_zone] = clean_kb_matched_rgb[replace_zone]
        kb_alpha = np.where(kb_mask, np.maximum(kb_alpha, 255.0 * _blur_mask(kb_mask.astype(np.float32), 0.6)), 0.0)
    keyboard_fg_rgba = np.dstack([kb_rgb, np.clip(np.round(kb_alpha), 0, 255).astype(np.uint8)])

    # ------------------------------------------------------------------
    # 6. HEAD_BASE vs TORSO_BODY (prune stray chair bolsters back into chair_visible)
    # ------------------------------------------------------------------
    seam_center_y = float(chin_y + 22)
    side_drop = np.clip((np.abs(xx - mid_x) - 35.0) / 80.0, 0.0, 1.0) * 32.0
    head_cut_y = seam_center_y + side_drop

    head_mask_raw = char_mask & (~ah_mask) & (~ear_l_foot) & (~ear_r_foot) & (yy <= head_cut_y + 10)
    # Exclude left/right outer chair-wing shoulders stolen below the hair buns (adult: 340..660)
    head_half_w = 172 if is_chibi else 158
    head_outer_chair = (
        (np.abs(xx - mid_x) > head_half_w)
        | (
            (np.abs(xx - mid_x) > (152 if is_chibi else 146))
            & (yy <= chin_y + 62)
            & (~is_hair_tone)
            & (~is_skin)
            & (is_white_trim | is_dark_chair_navy | (hsv[:, :, 2] < 108))
        )
    )
    head_mask_raw &= (~head_outer_chair)
    n_hm, lbl_hm, st_hm, cent_hm = cv2.connectedComponentsWithStats(head_mask_raw.astype(np.uint8), connectivity=8)
    head_mask = np.zeros((H, W), dtype=bool)
    if n_hm > 1:
        best_hm = 1 + int(np.argmax([st_hm[i, cv2.CC_STAT_AREA] for i in range(1, n_hm)]))
        for i in range(1, n_hm):
            area = int(st_hm[i, cv2.CC_STAT_AREA])
            cx, cy = float(cent_hm[i, 0]), float(cent_hm[i, 1])
            # Keep only main head/hair component plus genuine skin/lavender hair accessories (drop stray chair-rim bars & dashed lines)
            comp_m = lbl_hm == i
            is_hair_or_skin_piece = bool(np.mean(is_hair_tone[comp_m] | is_skin[comp_m]) > 0.35)
            if i == best_hm or (area >= 85 and is_hair_or_skin_piece and (mid_x - head_half_w + 12 <= cx <= mid_x + head_half_w - 12) and cy >= float(crown_y) + 12.0):
                head_mask |= comp_m
    # Trim dark chair-back horizontal corner rectangles & upper vertical chair-rim slivers peeking behind hair on head_base
    if not is_chibi:
        hb_chair_bar = (
            (yy >= chin_y + 16)
            & (np.abs(xx - mid_x) > 105)
            & (hsv[:, :, 2] < 105)
            & (~is_hair_tone)
            & (~is_skin)
        )
        hb_upper_sliver = (
            (yy >= 145)
            & (yy <= 265)
            & (np.abs(xx - mid_x) >= 88)
            & (hsv[:, :, 2] < 128)
            & (~is_hair_tone)
            & (~is_skin)
        )
        head_mask &= (~(hb_chair_bar | hb_upper_sliver))
        # Drop any detached chair-rim slivers left behind after trimming
        n_hm2, lbl_hm2, st_hm2, _ = cv2.connectedComponentsWithStats(head_mask.astype(np.uint8), connectivity=8)
        if n_hm2 > 1:
            best_hm2 = 1 + int(np.argmax([st_hm2[i, cv2.CC_STAT_AREA] for i in range(1, n_hm2)]))
            head_mask = lbl_hm2 == best_hm2
    head_discarded = head_mask_raw & (~head_mask) & fg & (~tail_mask) & (~ah_mask) & (~ear_l_foot) & (~ear_r_foot)

    head_fade = np.clip((head_cut_y + 14.0 - yy) / 14.0, 0.0, 1.0)
    head_alpha = alpha * _blur_mask(head_mask.astype(np.float32), 0.7) * head_fade
    head_base_rgba = np.dstack([rgb, np.clip(np.round(head_alpha), 0, 255).astype(np.uint8)])

    # Exclude enclosed pure-white background pockets trapped between cuffs, ribbons, and desk pad
    # (never eat bright white lace cuffs or dress trim above keyboard rim!)
    cuff_white_protect = (
        is_white_trim
        & (yy >= kb_y0 - 68)
        & (yy <= kb_y0 + 18)
        & (np.abs(xx - mid_x) >= 62)
        & (np.abs(xx - mid_x) <= 215)
    )
    cuff_keep_rim = cv2.dilate(cuff_white_protect.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    pure_white_paper = (
        (rgb_i.min(axis=2) >= 240)
        & (hsv[:, :, 1] <= 14)
        & (~kb_mask)
        & (
            (yy >= kb_y0 + 2)
            | ((yy >= desk_cut_y - 2) & (np.abs(xx - mid_x) > 205))
        )
    )
    trapped_bg_lower = pure_white_paper | (
        (yy >= kb_y0 - 38)
        & (rgb_i.min(axis=2) >= 248)
        & (hsv[:, :, 1] <= 8)
        & (~cuff_white_protect)
        & (~(cv2.dilate(sleeve_protect.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0))
    )
    # Remove ONLY keyboard/desk-pad pixels NOT covered by protected ribbons/gold/cuffs (NO 7x7 dilation bite!)
    ribbon_solid_protect = sleeve_protect | cuff_white_protect | cuff_keep_rim
    ribbon_solid_closed = (cv2.morphologyEx(ribbon_solid_protect.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0) & fg
    # Strictly drop pale lavender desk pad rim scraps left outside ribbon_solid_protect
    kb_pad_exclude_torso = kb_mask & (~ribbon_solid_closed) & (yy >= kb_top_y)
    # Protect cuff lace & dark ink borders from hands_cut in torso_body too; keep hands when keep_hands=True
    hands_cut_clean = np.zeros((H, W), dtype=bool) if keep_hands else (
        hands_cut_raw | (hands_cut & (~cuff_white_protect) & (~cuff_keep_rim) & (~sleeve_protect))
    )
    armrest_exclude = is_left_armrest | is_right_armrest
    torso_mask_raw = (
        char_mask
        & (~kb_pad_exclude_torso)
        & (~hands_cut_clean)
        & (~trapped_bg_lower)
        & (~armrest_exclude)
        & (yy >= head_cut_y - 26)
    )
    n_tm, lbl_tm, st_tm, _ = cv2.connectedComponentsWithStats(torso_mask_raw.astype(np.uint8), connectivity=8)
    torso_mask = np.zeros((H, W), dtype=bool)
    if n_tm > 1:
        best_tm = 1 + int(np.argmax([st_tm[i, cv2.CC_STAT_AREA] for i in range(1, n_tm)]))
        torso_mask = lbl_tm == best_tm
    torso_discarded = torso_mask_raw & (~torso_mask) & fg & (yy <= desk_cut_y + 10) & (~tail_mask) & (~kb_mask)

    torso_fade = np.clip((yy - (head_cut_y - 26.0)) / 10.0, 0.0, 1.0)
    torso_rgb = rgb.copy()
    torso_alpha = alpha * _blur_mask(torso_mask.astype(np.float32), 0.7) * torso_fade

    # Hidden anatomical neck socket tucked behind head_base (100% invisible at idle; prevents gap on extreme tilt/nod)
    ns_y0 = max(0, chin_y - 14)
    ns_y1 = min(H, chin_y + 20)
    neck_samp = rgb[max(0, chin_y - 8):max(1, chin_y + 4), max(0, int(mid_x - 10)):min(W, int(mid_x + 10))]
    neck_col = np.median(neck_samp.reshape(-1, 3), axis=0).astype(np.uint8) if neck_samp.size else np.array([235, 200, 198], dtype=np.uint8)
    for ny in range(ns_y0, ns_y1):
        t_n = float(ny - ns_y0) / max(1.0, float(ns_y1 - ns_y0))
        half_w = int(round(18.0 + 10.0 * t_n))
        x0_n, x1_n = max(0, int(round(mid_x - half_w))), min(W, int(round(mid_x + half_w + 1)))
        fill_n = torso_alpha[ny, x0_n:x1_n] < 245.0
        if np.any(fill_n):
            torso_rgb[ny, x0_n:x1_n][fill_n] = neck_col
            torso_alpha[ny, x0_n:x1_n][fill_n] = 255.0

    # Strip peach skin hands only when keep_hands=False; when keep_hands=True preserve native illustrated hands on idle_hand_L/R
    if split_idle_arms:
        if keep_hands:
            strip_hand_mask = np.zeros((H, W), dtype=bool)
        else:
            hand_dil_tight = cv2.dilate(hands_cut_raw.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
            strip_hand_mask = hands_cut_raw | (hand_dil_tight & (~cuff_white_protect) & (~sleeve_protect) & (~cuff_keep_rim))

        # Feather torso_body smoothly along the real curved armhole/sleeve seam (no straight vertical knife cut or top flesh spike).
        arm_split_x = 104.0 if not is_chibi else 99.0
        if not is_chibi:
            # Adult bodice hourglass contour relative to mid_x: keeps full opaque bare shoulders / JK collar (zero dark chair bleed-through!).
            seam_half_w = np.interp(
                yy.astype(np.float32),
                [400.0, 425.0, 444.0, 464.0, 495.0, 530.0, 580.0, 640.0, 700.0, 748.0],
                [92.0,  118.0, 128.0, 128.0, 114.0, 96.0,  90.0,  94.0,  104.0, 116.0],
            )
            # Rounded shoulder caps overlapping cleanly on top of 100% opaque torso_body (zero double-fade holes!)
            cap_dx_l = (xx.astype(np.float32) - 386.0) / 36.0
            cap_dx_r = (xx.astype(np.float32) - 606.0) / 36.0
            cap_y_l = 446.0 + np.clip(cap_dx_l * cap_dx_l, 0.0, 2.2) * 10.0
            cap_y_r = 446.0 + np.clip(cap_dx_r * cap_dx_r, 0.0, 2.2) * 10.0
            arm_top_l = np.clip((yy.astype(np.float32) - cap_y_l) / 11.0, 0.0, 1.0)
            arm_top_r = np.clip((yy.astype(np.float32) - cap_y_r) / 11.0, 0.0, 1.0)
            # Contoured tuck overlap following bodice curve (no ruler-straight vertical seam)
            arm_w_l_char = arm_top_l * np.clip(((mid_x - seam_half_w + 4.0) - xx.astype(np.float32)) / 10.0, 0.0, 1.0)
            arm_w_r_char = arm_top_r * np.clip((xx.astype(np.float32) - (mid_x + seam_half_w - 4.0)) / 10.0, 0.0, 1.0)
        else:
            arm_top_w = np.clip((yy.astype(np.float32) - (head_cut_y - 4.0)) / 14.0, 0.0, 1.0)
            arm_w_l_char = arm_top_w * np.clip(((mid_x - arm_split_x + 8.0) - xx.astype(np.float32)) / 16.0, 0.0, 1.0)
            arm_w_r_char = arm_top_w * np.clip((xx.astype(np.float32) - (mid_x + arm_split_x - 8.0)) / 16.0, 0.0, 1.0)
        hand_ext_l = np.zeros((H, W), dtype=bool)
        hand_ext_r = np.zeros((H, W), dtype=bool)
        if keep_hands:
            # Keep ONLY solid hand components (area >= 450 px) per side so floating dress-chain squares are never pulled in
            def _keep_large_hand_cc(mask_in: np.ndarray) -> np.ndarray:
                n_h, lbl_h, st_h, _ = cv2.connectedComponentsWithStats(mask_in.astype(np.uint8), connectivity=8)
                res_h = np.zeros((H, W), dtype=bool)
                for hi in range(1, n_h):
                    if int(st_h[hi, cv2.CC_STAT_AREA]) >= 450:
                        res_h |= (lbl_h == hi)
                return res_h
            hand_l_core = _keep_large_hand_cc(hands_cut_raw & (yy >= kb_y0 - 58) & (yy <= kb_y1 + 16) & (xx <= mid_x - 16))
            hand_r_core = _keep_large_hand_cc(hands_cut_raw & (yy >= kb_y0 - 58) & (yy <= kb_y1 + 16) & (xx >= mid_x + 16))
            hand_ext_l = (cv2.dilate(hand_l_core.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & fg & (xx <= mid_x - 16)
            hand_ext_r = (cv2.dilate(hand_r_core.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & fg & (xx >= mid_x + 16)
            arm_w_l_char = np.maximum(arm_w_l_char, _blur_mask(hand_ext_l.astype(np.float32), 0.7))
            arm_w_r_char = np.maximum(arm_w_r_char, _blur_mask(hand_ext_r.astype(np.float32), 0.7))
        # Strip ONLY non-ribbon keyboard/desk-pad border pixels inside kb_mask (plus thin grey bottom pad arcs)
        is_ribbon_ink_or_fill = (
            is_gold_star
            | ((hsv[:, :, 0] >= 118) & (hsv[:, :, 0] <= 160) & (hsv[:, :, 1] >= 82) & (hsv[:, :, 2] < 210))
            | (yy > desk_pad_bottom + 1)
            | (yy < kb_top_y + 1)
        )
        if keep_hands:
            is_ribbon_ink_or_fill = is_ribbon_ink_or_fill | hand_ext_l | hand_ext_r
        strip_pad_arc = (
            (yy >= kb_y1 - 8)
            & (yy <= desk_pad_bottom + 1)
            & (hsv[:, :, 1] < 82)
            & (~is_gold_star)
        )
        strip_desk_border = (kb_mask & (~is_ribbon_ink_or_fill)) | strip_pad_arc
        clean_arm_alpha = torso_alpha * np.where(strip_hand_mask | strip_desk_border, 0.0, 1.0)
        if not is_chibi:
            # Also drop disconnected thin desk-pad corner rim outlines inside lower U-curve under ribbons
            n_ar2, lbl_ar2, st_ar2, _ = cv2.connectedComponentsWithStats((clean_arm_alpha > 20).astype(np.uint8), connectivity=8)
            for ai in range(1, n_ar2):
                comp_a = lbl_ar2 == ai
                if st_ar2[ai, cv2.CC_STAT_AREA] < 380 and np.all(yy[comp_a] >= kb_top_y) and not np.any(comp_a & (hand_ext_l | hand_ext_r)):
                    clean_arm_alpha[comp_a] = 0.0
        if is_chibi:
            clean_arm_alpha = np.where((yy >= desk_cut_y - 6) & (np.abs(xx - mid_x) > 195), 0.0, clean_arm_alpha)
        hand_l_alpha = clean_arm_alpha * arm_w_l_char
        hand_r_alpha = clean_arm_alpha * arm_w_r_char
        if not is_chibi:
            # Trim outer chair wings cleanly using smooth hourglass curve (ZERO horizontal wing bars at y=392..422!).
            seam_half_w_trim = np.interp(
                yy.astype(np.float32),
                [350.0, 385.0, 410.0, 428.0, 448.0, 468.0, 495.0, 530.0, 580.0, 640.0, 700.0, 748.0],
                [56.0,  70.0,  96.0,  118.0, 128.0, 128.0, 114.0, 96.0,  90.0,  94.0,  104.0, 116.0],
            )
            torso_cut_l = np.clip(((mid_x - seam_half_w_trim - 12.0) - xx.astype(np.float32)) / 8.0, 0.0, 1.0)
            torso_cut_r = np.clip((xx.astype(np.float32) - (mid_x + seam_half_w_trim + 12.0)) / 8.0, 0.0, 1.0)
        else:
            torso_cut_l = np.clip(((mid_x - arm_split_x - 8.0) - xx.astype(np.float32)) / 16.0, 0.0, 1.0)
            torso_cut_r = np.clip((xx.astype(np.float32) - (mid_x + arm_split_x + 8.0)) / 16.0, 0.0, 1.0)
        if keep_hands:
            torso_cut_l = np.maximum(torso_cut_l, _blur_mask(hand_ext_l.astype(np.float32), 0.7))
            torso_cut_r = np.maximum(torso_cut_r, _blur_mask(hand_ext_r.astype(np.float32), 0.7))
        torso_center_alpha = torso_alpha * np.clip(1.0 - np.maximum(torso_cut_l, torso_cut_r), 0.0, 1.0)
        if not is_chibi:
            torso_center_alpha = np.where(yy <= 758, torso_center_alpha, 0.0)
        n_tc, lbl_tc, st_tc, _ = cv2.connectedComponentsWithStats((torso_center_alpha > 20).astype(np.uint8), connectivity=8)
        if n_tc > 1:
            best_tc = 1 + int(np.argmax([st_tc[i, cv2.CC_STAT_AREA] for i in range(1, n_tc)]))
            torso_center_alpha = np.where(lbl_tc == best_tc, torso_center_alpha, 0.0)
        torso_body_rgba = np.dstack([torso_rgb, np.clip(np.round(torso_center_alpha), 0, 255).astype(np.uint8)])
        idle_hand_L_rgba = np.dstack([rgb, np.clip(np.round(hand_l_alpha), 0, 255).astype(np.uint8)])
        idle_hand_R_rgba = np.dstack([rgb, np.clip(np.round(hand_r_alpha), 0, 255).astype(np.uint8)])
        if not is_chibi:
            idle_hand_L_rgba = _clean_arm_overlay_artifacts(
                idle_hand_L_rgba, lm, protect_mask=(hand_ext_l | cuff_white_protect | is_gold_star)
            )
            idle_hand_R_rgba = _clean_arm_overlay_artifacts(
                idle_hand_R_rgba, lm, protect_mask=(hand_ext_r | cuff_white_protect | is_gold_star)
            )
        # Drop detached tail/chair scraps & tiny dust specks AFTER artifact cleanup on both arm layers (adult & chibi)
        def _drop_tiny_arm_specks(rgba_arr: np.ndarray, min_area: int = 1500) -> np.ndarray:
            a_arr = rgba_arr[:, :, 3]
            n_ha, lbl_ha, st_ha, _ = cv2.connectedComponentsWithStats((a_arr > 8).astype(np.uint8), connectivity=8)
            if n_ha <= 2:
                return rgba_arr
            best_hi = 1 + int(np.argmax([st_ha[i, cv2.CC_STAT_AREA] for i in range(1, n_ha)]))
            keep_ha = lbl_ha == best_hi
            for hi in range(1, n_ha):
                if int(st_ha[hi, cv2.CC_STAT_AREA]) >= min_area:
                    keep_ha |= (lbl_ha == hi)
            out_ha = rgba_arr.copy()
            out_ha[~keep_ha, 3] = 0
            return out_ha
        idle_hand_L_rgba = _drop_tiny_arm_specks(idle_hand_L_rgba)
        idle_hand_R_rgba = _drop_tiny_arm_specks(idle_hand_R_rgba)
        hair_back_rgba = np.zeros((H, W, 4), dtype=np.uint8)
        if not is_chibi:
            # Fold stripped upper-side hair (y=400..470) into hair_back via the hair splitter so zero hair locks vanish and zero chair wings leak.
            up_l_a = np.where(yy <= 470, torso_alpha * torso_cut_l, 0.0)
            up_r_a = np.where(yy <= 470, torso_alpha * torso_cut_r, 0.0)
            hl_up, _ = _split_adult_hair_from_arm(np.dstack([rgb, np.clip(np.round(up_l_a), 0, 255).astype(np.uint8)]), "L")
            hr_up, _ = _split_adult_hair_from_arm(np.dstack([rgb, np.clip(np.round(up_r_a), 0, 255).astype(np.uint8)]), "R")
            hl_rgba, idle_hand_L_rgba = _split_adult_hair_from_arm(idle_hand_L_rgba, "L")
            hr_rgba, idle_hand_R_rgba = _split_adult_hair_from_arm(idle_hand_R_rgba, "R")
            acc_rgb = np.zeros((H, W, 3), dtype=np.float32)
            acc_a = np.zeros((H, W, 1), dtype=np.float32)
            for layer_hb in (hl_up, hr_up, hl_rgba, hr_rgba):
                sa_hb = layer_hb[:, :, 3:4].astype(np.float32) / 255.0
                out_a_hb = sa_hb + acc_a * (1.0 - sa_hb)
                acc_rgb = (layer_hb[:, :, :3].astype(np.float32) * sa_hb + acc_rgb * acc_a * (1.0 - sa_hb)) / np.maximum(out_a_hb, 1e-6)
                acc_a = out_a_hb
            hair_back_rgba = np.dstack([np.clip(np.round(acc_rgb), 0, 255), np.clip(np.round(acc_a * 255.0), 0, 255)]).astype(np.uint8)
            idle_hand_L_rgba = _shorten_adult_draped_sleeves(idle_hand_L_rgba)
            idle_hand_R_rgba = _shorten_adult_draped_sleeves(idle_hand_R_rgba)
            # Re-run speck/island cleanup AFTER hair splitting so detached tail-root fragments are removed cleanly
            idle_hand_L_rgba = _drop_tiny_arm_specks(idle_hand_L_rgba)
            idle_hand_R_rgba = _drop_tiny_arm_specks(idle_hand_R_rgba)
    else:
        torso_body_rgba = np.dstack([torso_rgb, np.clip(np.round(torso_alpha), 0, 255).astype(np.uint8)])
        idle_hand_L_rgba = np.zeros((H, W, 4), dtype=np.uint8)
        idle_hand_R_rgba = np.zeros((H, W, 4), dtype=np.uint8)
        hair_back_rgba = np.zeros((H, W, 4), dtype=np.uint8)

    # Fold discarded chair-bolster / armrest fragments back into chair_visible (keep static lower tail OUT of chair_back!)
    chair_visible |= (head_discarded & (~torso_mask)) | (torso_discarded & (~head_mask))
    tail_dil_9 = cv2.dilate(tail_upper_mask.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    chair_visible &= (~(tail_dil_9 & (~is_right_armrest)))
    chair_visible &= (~(tail_lower_mask & (~is_right_armrest)))

    # Build chair_back RGBA with symmetric right-wing reconstruction behind tail_mask (no vertical truncation)
    chair_full_mask = np.zeros((H, W), dtype=bool)
    armrest_top_y = desk_cut_y - (115 if is_chibi else 75)

    # Measure chair symmetry axis from unobstructed upper chair rows above tail
    sym_mids: List[float] = []
    for y in range(crown_y + 10, max(crown_y + 20, t_y0 - 8)):
        if np.any(tail_mask[y]):
            continue
        cxs = np.where(chair_visible[y])[0]
        if len(cxs) >= 2 and cxs.min() < mid_x - 100 and cxs.max() > mid_x + 100:
            sym_mids.append(0.5 * (float(cxs.min()) + float(cxs.max())))
    chair_mid_x = float(np.median(sym_mids)) if sym_mids else (mid_x - 6.0)

    ears_dil = cv2.dilate((ear_l_foot | ear_r_foot).astype(np.uint8), np.ones((11, 11), np.uint8)) > 0 if is_chibi else (ear_l_foot | ear_r_foot)
    row_ys: List[int] = []
    row_lxs: List[float] = []
    row_rxs: List[float] = []
    ear_dome_y = crown_y + (42 if is_chibi else 12)
    for y in range(fg_bbox[1], min(H, desk_cut_y + 12)):
        if y < ear_dome_y:
            # Above ear base: keep only chair dome pixels inside ear inner span (never ear outer tips)
            dome_span = np.abs(xx[y] - mid_x) <= (95 if is_chibi else 158)
            row_cv = chair_visible[y] & (~ears_dil[y]) & dome_span
        else:
            row_cv = chair_visible[y]
        cxs = np.where(row_cv)[0]
        has_center_crown = (y < crown_y + 12) and bool(np.any(row_cv[max(0, int(mid_x - 45)):min(W, int(mid_x + 45))]))
        if len(cxs) >= 2 and (has_center_crown or (cxs.min() < mid_x - 100 and cxs.max() > mid_x + 100)):
            row_ys.append(y)
            row_lxs.append(float(cxs.min()))
            row_rxs.append(float(cxs.max()))

    if len(row_ys) >= 2:
        y_min_c, y_max_c = row_ys[0], row_ys[-1]
        all_ys = np.arange(y_min_c, y_max_c + 1)
        interp_lx = np.interp(all_ys, row_ys, row_lxs)
        interp_rx = np.interp(all_ys, row_ys, row_rxs)

        # Bridge hair-curl occlusions smoothly along outer wing between y=500 and armrest_top_y
        # so the outer chair wing curves smoothly behind hair curls without inward notches or spikes
        if not is_chibi:
            wing_gap_y0, wing_gap_y1 = 505, int(armrest_top_y) - 6
            in_gap = (all_ys >= wing_gap_y0) & (all_ys <= wing_gap_y1)
            above_gap = (all_ys >= wing_gap_y0 - 20) & (all_ys < wing_gap_y0)
            below_gap = (all_ys > wing_gap_y1) & (all_ys <= wing_gap_y1 + 18)
            if np.any(in_gap) and np.any(above_gap) and np.any(below_gap):
                lx_a = float(np.median(interp_lx[above_gap]))
                lx_b = float(np.median(interp_lx[below_gap]))
                # Monotonic smooth curve from wing tip down to lower bolster/armrest top
                t_g = (all_ys[in_gap] - wing_gap_y0) / max(1.0, float(wing_gap_y1 - wing_gap_y0))
                bridge_lx = lx_a + (lx_b - lx_a) * (t_g ** 0.85)
                interp_lx[in_gap] = np.minimum(interp_lx[in_gap], bridge_lx)

        # Smooth left outer wing curve (13 px Gaussian) and mirror STRICTLY across chair_mid_x on adult right wing
        # (prevents jagged +12px hair-tip spikes poking out past the right white chair wing!)
        smooth_lx = cv2.GaussianBlur(interp_lx.astype(np.float32).reshape(-1, 1), (1, 13), 3.0).ravel()
        raw_rx = interp_rx.copy()
        for idx_y, y in enumerate(all_ys):
            if y < armrest_top_y:
                mirror_rx = 2.0 * chair_mid_x - float(smooth_lx[idx_y])
                if not is_chibi and y >= 395:
                    raw_rx[idx_y] = mirror_rx
                elif y >= t_y0 - 12 or np.any(tail_dil_9[y, int(chair_mid_x + 170):]):
                    raw_rx[idx_y] = max(float(raw_rx[idx_y]), mirror_rx)
        smooth_rx = cv2.GaussianBlur(raw_rx.astype(np.float32).reshape(-1, 1), (1, 13), 3.0).ravel()

        for idx_y, y in enumerate(all_ys):
            lx = max(0, int(round(smooth_lx[idx_y])) if y < armrest_top_y else int(round(interp_lx[idx_y])))
            rx = min(W - 1, int(round(smooth_rx[idx_y])) if y < armrest_top_y else int(round(interp_rx[idx_y])))
            if rx >= lx:
                chair_full_mask[y, lx:rx + 1] = True
                if y < armrest_top_y:
                    chair_visible[y, :lx] = False
                    chair_visible[y, rx + 1:] = False
    chair_full_mask |= chair_visible
    chair_full_mask &= (yy <= desk_cut_y + 10)
    # Fill ALL enclosed interior pinholes in chair_full_mask (eliminates white specks inside dark navy backrest)
    cf_closed = cv2.morphologyEx(chair_full_mask.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    cf_inv = (1 - cf_closed).astype(np.uint8)
    ff_cf = np.zeros((H + 2, W + 2), dtype=np.uint8)
    cv2.floodFill(cf_inv, ff_cf, (0, 0), 2)
    chair_full_mask = ((cf_inv != 2) | chair_full_mask) & (yy <= desk_cut_y + 10)
    # Keep the open gaps between the lower chair wings and the left/right armrests transparent
    # so the real lower tail fur flows visibly behind the right armrest (zero flat navy slab!)
    if not is_chibi and len(row_ys) >= 2:
        ref_idx = int(np.clip((int(armrest_top_y) - 6) - y_min_c, 0, len(smooth_rx) - 1))
        wing_lx_ref = int(round(smooth_lx[ref_idx]))
        wing_rx_ref = int(round(smooth_rx[ref_idx]))
        for y in range(max(0, int(armrest_top_y) - 5), min(H, desk_cut_y + 10)):
            # Right gap above/beside armrest (reveal swaying lower tail cleanly)
            r_arm = np.where(is_right_armrest[y])[0]
            if len(r_arm):
                gx0 = wing_rx_ref + 1
                gx1 = int(r_arm.min())
                if gx1 > gx0:
                    chair_full_mask[y, gx0:gx1] = False
                # Clear stray navy above armrest pad edge before the pad actually begins
                chair_full_mask[y, int(r_arm.max()) + 1:] = False
            else:
                chair_full_mask[y, wing_rx_ref + 1:] = False
            # Left mirror gap above/beside left armrest
            l_arm = np.where(is_left_armrest[y])[0]
            if len(l_arm):
                lx0 = int(l_arm.max()) + 1
                lx1 = wing_lx_ref
                if lx1 > lx0:
                    chair_full_mask[y, lx0:lx1] = False
                chair_full_mask[y, :int(l_arm.min())] = False
            else:
                chair_full_mask[y, :wing_lx_ref] = False
        # Also punch real tail pixels out of chair_full_mask everywhere outside the solid armrest pad
        chair_full_mask &= (~((tail_upper_mask | tail_lower_mask) & (~is_right_armrest)))
    # Prune tiny isolated edge specks (< 100px) while keeping main backrest + armrests
    n_cf, lbl_cf, st_cf, _ = cv2.connectedComponentsWithStats(chair_full_mask.astype(np.uint8), connectivity=8)
    if n_cf > 1:
        keep_cf = np.zeros((H, W), dtype=bool)
        best_cf = 1 + int(np.argmax([st_cf[i, cv2.CC_STAT_AREA] for i in range(1, n_cf)]))
        for i in range(1, n_cf):
            if i == best_cf or st_cf[i, cv2.CC_STAT_AREA] >= 100:
                keep_cf |= (lbl_cf == i)
        chair_full_mask = keep_cf
        chair_visible &= chair_full_mask

    dark_chair_px = chair_visible & (hsv[:, :, 2] < 120) & (yy < 450)
    med_rgb = np.median(rgb[dark_chair_px], axis=0).astype(np.float32) if np.any(dark_chair_px) else np.array([71.0, 72.0, 118.0], dtype=np.float32)
    chair_rgb = rgb.astype(np.float32)
    occluded = chair_full_mask & (~chair_visible)
    if np.any(occluded):
        cb_y0 = float(lm["chair_bbox"][1])
        cb_y1 = float(desk_cut_y)
        gy = np.clip((yy.astype(np.float32) - cb_y0) / max(1.0, cb_y1 - cb_y0), 0.0, 1.0)
        gx = np.clip(np.abs(xx.astype(np.float32) - chair_mid_x) / 185.0, 0.0, 1.0)
        tuft = np.exp(-((xx.astype(np.float32) - chair_mid_x) ** 2) / (2.0 * 24.0 * 24.0))
        top_rgb = np.clip(med_rgb + np.array([13.0, 14.0, 18.0], dtype=np.float32), 0.0, 255.0)
        bot_rgb = np.clip(med_rgb - np.array([11.0, 10.0, 12.0], dtype=np.float32), 0.0, 255.0)
        grad_rgb = (
            top_rgb[None, None, :] * (1.0 - gy[:, :, None])
            + bot_rgb[None, None, :] * gy[:, :, None]
            - gx[:, :, None] * 14.0
            + tuft[:, :, None] * 6.0
        )
        grad_rgb = np.clip(grad_rgb, 0.0, 255.0)
        chair_rgb[occluded] = grad_rgb[occluded]

        # Reconstruct right outer wing (white trim + gold line + dark bolster) cleanly by mirroring left wing
        # AND avoid horizontal zebra striping by using a clean smooth profile across hair-curl occlusion zone
        mirror_x = np.clip(np.rint(2.0 * chair_mid_x - xx).astype(np.int32), 0, W - 1)
        wing_band_y = (yy >= crown_y + 30) & (yy < armrest_top_y + 8)
        wing_occluded = occluded & (xx > chair_mid_x + 150) & wing_band_y
        wing_valid = wing_occluded & chair_visible[yy, mirror_x]
        if np.any(wing_valid):
            chair_rgb[wing_valid] = rgb[yy[wing_valid], mirror_x[wing_valid]].astype(np.float32)

        # Build a clean smooth lower-wing band mask so wavy hair curls never leave alternating zebra stripes or dark smudges
        if not is_chibi and len(row_ys) >= 2:
            lower_wing_y0 = 385
            lower_wing_zone = (yy >= lower_wing_y0) & (yy < armrest_top_y + 4) & chair_full_mask
            row_off = np.clip(yy - y_min_c, 0, len(smooth_lx) - 1)
            dist_l = xx.astype(np.float32) - smooth_lx[row_off]
            dist_r = smooth_rx[row_off] - xx.astype(np.float32)
            in_wing_l = lower_wing_zone & (dist_l >= 0.0) & (dist_l <= 34.0)
            in_wing_r = lower_wing_zone & (dist_r >= 0.0) & (dist_r <= 34.0)
            # Sample clean white-trim -> gold -> bolster profile from unobstructed upper wing (y ~ 345..382)
            ref_prof = None
            for cand_y in range(382, max(crown_y + 40, 330), -2):
                if np.any(tail_dil_9[cand_y, int(chair_mid_x + 165):]):
                    continue
                lxs_ref = np.where(chair_visible[cand_y, :int(chair_mid_x - 165)])[0]
                if len(lxs_ref) >= 34:
                    rl0 = int(lxs_ref.min())
                    prof = rgb[cand_y, rl0:rl0 + 35].astype(np.float32)
                    # Verify clean white wing peak exists in profile (not dark bolster or hair)
                    if prof[4:16].mean() > 190.0 and prof[0].mean() < 125.0:
                        ref_prof = prof
                        break
            if ref_prof is not None:
                # Smoothly fill both outer wing strips using the clean reference profile (also replacing dark blue hair-bleed smudges on white trim)
                is_trim_smudge = (rgb.mean(axis=2) < 165.0)
                for side_mask, d_arr in ((in_wing_l, dist_l), (in_wing_r, dist_r)):
                    if not np.any(side_mask):
                        continue
                    s_ys, s_xs = np.where(side_mask)
                    d_idx = np.clip(np.rint(d_arr[s_ys, s_xs]).astype(np.int32), 0, 34)
                    replace_hard = occluded[s_ys, s_xs] | (is_trim_smudge[s_ys, s_xs] & (d_arr[s_ys, s_xs] >= 3.0) & (d_arr[s_ys, s_xs] <= 26.0))
                    w_blend = np.where(replace_hard, 1.0, 0.85)[:, None]
                    # Subtle downward shading toward armrest
                    shade = (1.0 - 0.14 * np.clip((s_ys - lower_wing_y0) / max(1.0, float(armrest_top_y - lower_wing_y0)), 0.0, 1.0))[:, None]
                    chair_rgb[s_ys, s_xs] = (ref_prof[d_idx] * shade) * w_blend + chair_rgb[s_ys, s_xs] * (1.0 - w_blend)
            # Clear any stray dark chair-visible specks poking just outside the clean smooth wing curve
            # and smoothly blend the dark interior adjacent to the white wing trim
            wing_inner_occ = lower_wing_zone & occluded & (~in_wing_l) & (~in_wing_r)
            if np.any(wing_inner_occ):
                chair_rgb[wing_inner_occ] = grad_rgb[wing_inner_occ]

        # Also replace tiny stray bright non-navy specks inside the solid dark quilted center backrest
        inner_bright_specks = (
            chair_full_mask
            & chair_visible
            & (yy >= 390)
            & (yy <= desk_cut_y - 4)
            & (np.abs(xx - chair_mid_x) < 175)
            & (rgb.min(axis=2) > 125)
        )
        if np.any(inner_bright_specks):
            chair_rgb[inner_bright_specks] = grad_rgb[inner_bright_specks]

        # Soft 10 px seam blending ONLY from visible chair pixels (never bleeding white hair/lace!)
        dist_vis = cv2.distanceTransform(occluded.astype(np.uint8), cv2.DIST_L2, 3)
        blend = np.clip((10.0 - dist_vis) / 10.0, 0.0, 1.0)
        edge_band = occluded & (dist_vis <= 10.0)
        if np.any(edge_band):
            vis_f = chair_visible.astype(np.float32)
            vis_sum = cv2.GaussianBlur(rgb.astype(np.float32) * vis_f[:, :, None], (13, 13), 3.2)
            vis_w = np.maximum(1e-4, cv2.GaussianBlur(vis_f, (13, 13), 3.2))
            blurred_chair = vis_sum / vis_w[:, :, None]
            b_w = blend[edge_band, None] * np.clip(vis_w[edge_band, None], 0.0, 1.0)
            chair_rgb[edge_band] = blurred_chair[edge_band] * b_w + chair_rgb[edge_band] * (1.0 - b_w)

    wing_aa = _blur_mask(chair_full_mask.astype(np.float32), 0.7) * 255.0
    chair_alpha = np.where(chair_full_mask, np.where(chair_visible, alpha, wing_aa), 0.0)
    chair_back_rgba = np.dstack([np.clip(np.round(chair_rgb), 0, 255).astype(np.uint8), np.clip(np.round(chair_alpha), 0, 255).astype(np.uint8)])

    result_layers = {
        "chair_back": chair_back_rgba,
        "tail": tail_rgba,
        "torso_body": torso_body_rgba,
        "ear_left": ear_left_rgba,
        "ear_right": ear_right_rgba,
        "head_base": head_base_rgba,
        "ahoge": ahoge_rgba,
        "keyboard_fg": keyboard_fg_rgba,
        "idle_hand_L": idle_hand_L_rgba,
        "idle_hand_R": idle_hand_R_rgba,
    }
    if (not is_chibi) and np.any(hair_back_rgba[:, :, 3] > 10):
        result_layers["hair_back"] = hair_back_rgba
    return result_layers


def align_raw_to_master(raw_bgr: np.ndarray, master_bgr: np.ndarray) -> np.ndarray:
    """Align raw single-hop frame to master_idle via cv2.findTransformECC (Euclidean -> Translation fallback)."""
    master_gray = cv2.cvtColor(master_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    raw_gray = cv2.cvtColor(raw_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-5)

    for motion_type in (cv2.MOTION_EUCLIDEAN, cv2.MOTION_TRANSLATION):
        warp = np.eye(2, 3, dtype=np.float32)
        try:
            _, warp = cv2.findTransformECC(master_gray, raw_gray, warp, motion_type, criteria)
            return cv2.warpAffine(
                raw_bgr,
                warp,
                (W, H),
                flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=(255, 255, 255),
            )
        except cv2.error:
            continue
    return raw_bgr


def _fill_kb_bbox_solid(rgba: np.ndarray, bgr: np.ndarray, kb_bbox: List[int]) -> None:
    """Restore white keycaps inside kb_bbox without resurrecting exterior white corners outside the trapezoid desk mat."""
    kx0, ky0, kx1, ky1 = [int(v) for v in kb_bbox]
    kx0, ky0 = max(0, kx0), max(0, ky0)
    kx1, ky1 = min(W - 1, kx1), min(H - 1, ky1)
    if kx1 < kx0 or ky1 < ky0:
        return
    sub_a = rgba[ky0:ky1 + 1, kx0:kx1 + 1, 3]
    bh, bw = sub_a.shape[:2]
    holes = (sub_a < 255).astype(np.uint8)
    if not np.any(holes):
        return
    # Only fill enclosed holes (white keycaps) that do NOT touch the left/right edges of the trapezoid crop
    num, labels = cv2.connectedComponents(holes, connectivity=4)
    ext_ids = set(np.unique(labels[:, 0]).tolist()) | set(np.unique(labels[:, bw - 1]).tolist())
    ext_ids.discard(0)
    if ext_ids:
        is_ext = np.isin(labels, list(ext_ids))
        fill = (holes > 0) & (~is_ext)
    else:
        fill = holes > 0
    if np.any(fill):
        sub_rgb = cv2.cvtColor(bgr[ky0:ky1 + 1, kx0:kx1 + 1], cv2.COLOR_BGR2RGB)
        rgba[ky0:ky1 + 1, kx0:kx1 + 1, :3][fill] = sub_rgb[fill]
        rgba[ky0:ky1 + 1, kx0:kx1 + 1, 3][fill] = 255


def _extract_mouse_grab_poses(mouse_bgr: np.ndarray, master_bgr: np.ndarray) -> Tuple[np.ndarray, np.ndarray, Tuple[float, float]]:
    """Slice aligned adult pose_mouse_grab_master.png into pose_left_tap (viewer-RIGHT + white mouse) & pose_right_tap (viewer-LEFT poised hand).

    Excludes hair above shoulder ruffles (y < 522), outer hair locks, bodice/skirt double-seams,
    chair armrests, keyboard outlines, and desk-pad shadow bleeds, then shortens both draped sleeves
    to match the neutral adult bell-cuff silhouette (y <= 808; intact mouse extends to y=826).
    """
    yy, xx = np.mgrid[0:H, 0:W]
    aligned_bgr = align_raw_to_master(mouse_bgr, master_bgr)
    p_rgba = extract_foreground_rgba(aligned_bgr, drop_small_islands=False)
    rgb = p_rgba[:, :, :3]
    alpha = p_rgba[:, :, 3].astype(np.float32)
    fg = alpha > 16.0
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    rgb_i = rgb.astype(np.int16)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)

    def _alpha_over_loc(dst: np.ndarray, src: np.ndarray) -> np.ndarray:
        sa = src[:, :, 3:4].astype(np.float32) / 255.0
        da = dst[:, :, 3:4].astype(np.float32) / 255.0
        oa = sa + da * (1.0 - sa)
        rgb_m = (src[:, :, :3].astype(np.float32) * sa + dst[:, :, :3].astype(np.float32) * da * (1.0 - sa)) / np.maximum(oa, 1e-6)
        return np.dstack([np.clip(np.round(rgb_m), 0, 255), np.clip(np.round(oa * 255.0), 0, 255)]).astype(np.uint8)

    is_skin_all = (
        fg
        & (rgb_i[:, :, 0] > 175)
        & (rgb_i[:, :, 1] > 128)
        & (rgb_i[:, :, 2] > 105)
        & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 6)
        & (hsv[:, :, 1] < 130)
    )
    # 1. Exact sleek white wireless gaming mouse cutout (stops cleanly at crisp dark ink line, zero purple shadow blob)
    mouse_box = np.zeros((H, W), dtype=np.uint8)
    m_poly = np.array([
        [707, 772], [728, 754], [768, 755], [795, 772],
        [806, 795], [803, 811], [792, 822], [774, 826],
        [752, 826], [734, 818], [718, 804], [708, 788],
    ], dtype=np.int32)
    cv2.fillPoly(mouse_box, [m_poly], 1)
    bx0, by0, bx1, by1 = 696, 742, 824, 838
    sub_g = gray[by0:by1, bx0:bx1]
    sub_skin = is_skin_all[by0:by1, bx0:bx1]
    barrier = ((sub_g < 128) | sub_skin).astype(np.uint8)
    barrier_c = cv2.morphologyEx(barrier, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    outside = (1 - barrier_c).astype(np.uint8)
    ff = np.zeros((by1 - by0 + 2, bx1 - bx0 + 2), dtype=np.uint8)
    for sx in range(0, bx1 - bx0):
        if outside[by1 - by0 - 1, sx] == 1:
            cv2.floodFill(outside, ff, (sx, by1 - by0 - 1), 2)
    for sy in range(48, by1 - by0):
        if outside[sy, bx1 - bx0 - 1] == 1:
            cv2.floodFill(outside, ff, (bx1 - bx0 - 1, sy), 2)
    mouse_keep = (mouse_box > 0) & fg
    mouse_keep[by0:by1, bx0:bx1] &= (outside != 2)
    mouse_ink = (cv2.dilate(mouse_keep.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (gray < 140) & (mouse_box > 0)
    mouse_mask = mouse_keep | mouse_ink
    nm, lm_cc, sm_cc, _ = cv2.connectedComponentsWithStats(mouse_mask.astype(np.uint8), 8)
    if nm > 1:
        bm = 1 + int(np.argmax([sm_cc[i, cv2.CC_STAT_AREA] for i in range(1, nm)]))
        mouse_mask = lm_cc == bm
    ys_m, xs_m = np.where(mouse_mask)
    mouse_center = (round(float(xs_m.mean()), 1), round(float(ys_m.mean()), 1)) if len(xs_m) else (755.5, 788.5)

    # Common sleeve / ruffle / hair classifiers
    is_rich_sleeve = fg & (hsv[:, :, 0] >= 110) & (hsv[:, :, 0] <= 162) & (hsv[:, :, 1] >= 78) & (hsv[:, :, 2] < 205)
    is_dark_navy_sleeve = fg & (hsv[:, :, 0] >= 110) & (hsv[:, :, 0] <= 145) & (hsv[:, :, 1] >= 55) & (hsv[:, :, 2] < 130)
    is_gold = fg & (rgb_i[:, :, 0] > 140) & (rgb_i[:, :, 1] > 110) & ((rgb_i[:, :, 0] - rgb_i[:, :, 2]) >= 14)
    is_white_cuff = fg & (rgb_i.min(axis=2) > 182) & (hsv[:, :, 1] < 52)
    is_not_hair = ~(
        ((hsv[:, :, 0] >= 130) & (hsv[:, :, 0] <= 170) & (hsv[:, :, 1] >= 44) & (hsv[:, :, 2] >= 152))
        | ((hsv[:, :, 0] >= 106) & (hsv[:, :, 0] <= 134) & (hsv[:, :, 1] >= 48) & (hsv[:, :, 2] >= 166) & (yy < 665))
    )

    # 2. Viewer-RIGHT arm + hand + sleek white mouse (`pose_left_tap`)
    #    Inner boundary hugs sleeve fold right of bodice/skirt/chain; outer boundary stays clear of armrest wire & hair curls!
    r_roi = np.zeros((H, W), dtype=np.uint8)
    r_poly = np.array([
        [604, 520], [664, 520], [674, 560], [684, 608],
        [704, 654], [736, 692], [776, 722], [830, 748],
        [886, 782], [892, 938], [648, 938], [644, 762],
        [634, 725], [612, 680], [602, 620],
    ], dtype=np.int32)
    cv2.fillPoly(r_roi, [r_poly], 1)
    # Tighten outer diagonal boundary strictly along the bell sleeve ink curve (clips periwinkle chair strut & dark armrest teeth).
    sleeve_outer_x = np.interp(
        yy.astype(np.float32),
        [520.0, 580.0, 608.0, 632.0, 668.0, 704.0, 732.0, 750.0, 775.0, 810.0],
        [664.0, 670.0, 672.0, 682.0, 706.0, 735.0, 768.0, 818.0, 862.0, 872.0],
    )
    outside_sleeve_edge = (yy >= 605) & (yy <= 762) & (xx.astype(np.float32) > sleeve_outer_x) & (~mouse_mask) & (~is_skin_all)
    # Exclude top-right dark armrest slab, outer black wire & periwinkle chair strut protruding behind sleeve
    r_armrest = (
        ((xx >= 704) & (yy >= 650) & (yy <= 758) & (hsv[:, :, 2] < 130) & (hsv[:, :, 1] < 125))
        | outside_sleeve_edge
    )
    r_core = (r_roi > 0) & fg & is_not_hair & (~r_armrest) & (
        is_rich_sleeve | is_dark_navy_sleeve | is_gold | is_white_cuff | is_skin_all
    )
    # Strip ALL keyboard/desk-pad pixels left of thumb (x<=706, y>=752) & below mouse (y>=827 outside tassel source)
    r_kb_strip = (
        ((yy >= 752) & (xx <= 706) & (~is_skin_all) & (~mouse_mask))
        | ((yy >= 746) & (xx <= 712) & (~is_skin_all) & (~mouse_mask) & (hsv[:, :, 1] < 65))
        | ((yy >= 752) & (yy < 845) & (~mouse_mask) & (~is_skin_all) & (~is_rich_sleeve) & (~is_gold))
        | ((yy >= 827) & (xx <= 830))
    )
    r_core &= (~r_kb_strip)
    # Add 2px crisp dark ink outline strictly around kept sleeve/hand/mouse (never grabbing keyboard or armrest!)
    # Seal internal star/sheen pinholes inside the dark-purple sleeves (never cross mouse/hand boundary)
    def _fill_internal_holes(mask_bool: np.ndarray) -> np.ndarray:
        m_u8 = mask_bool.astype(np.uint8)
        m_inv = (1 - m_u8).astype(np.uint8)
        ff_h = np.zeros((H + 2, W + 2), dtype=np.uint8)
        cv2.floodFill(m_inv, ff_h, (0, 0), 2)
        return (m_inv != 2) | mask_bool

    r_core = _fill_internal_holes(r_core)
    r_ink_allow = (r_roi > 0) & (~r_armrest) & (~r_kb_strip)
    r_mask = r_core | ((cv2.dilate(r_core.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (gray < 138) & r_ink_allow)
    r_mask |= mouse_mask
    nr, lr_cc, sr_cc, _ = cv2.connectedComponentsWithStats(r_mask.astype(np.uint8), 8)
    r_clean = np.zeros((H, W), dtype=bool)
    for i in range(1, nr):
        if int(sr_cc[i, cv2.CC_STAT_AREA]) >= 180:
            r_clean |= (lr_cc == i)
    r_rgba = np.dstack([rgb, np.clip(np.round(alpha * _blur_mask(r_clean.astype(np.float32), 0.5)), 0, 255).astype(np.uint8)])

    # Extract viewer-RIGHT native diamond tassel BEFORE shortening outer right sleeve tail!
    tas_r = None
    sub_tr = r_rgba[848:935, 835:890]
    ys_tr, xs_tr = np.where(sub_tr[:, :, 3] > 20)
    if len(xs_tr) > 150:
        tc = sub_tr[ys_tr.min():ys_tr.max() + 1, xs_tr.min():xs_tr.max() + 1].copy()
        sc_t = 28.0 / max(1.0, float(tc.shape[0]))
        tas_r = np.array(Image.fromarray(tc, mode="RGBA").resize((max(4, int(round(tc.shape[1] * sc_t))), 28), Image.Resampling.LANCZOS))

    # Shorten ONLY the outer right sleeve wing tail (x>=780, protecting white mouse & fingers intact!)
    ss = 4
    rx0, rx1, ry0, ry1 = 765, 896, 710, 945
    sub_h, sub_w = ry1 - ry0, rx1 - rx0
    sh_s, sw_s = sub_h * ss, sub_w * ss
    gy_s, gx_s = np.mgrid[0:sh_s, 0:sw_s].astype(np.float32)
    wx = rx0 + (gx_s + 0.5) / ss
    wy = ry0 + (gy_s + 0.5) / ss
    ctrl_r = np.array([
        [776.0, 752.0], [794.0, 766.0], [814.0, 779.0],
        [832.0, 778.0], [846.0, 768.0], [854.0, 754.0],
    ], dtype=np.float64)
    pts = ctrl_r
    for _ in range(4):
        nxt = [pts[0]]
        for i in range(len(pts) - 1):
            nxt.append(0.75 * pts[i] + 0.25 * pts[i + 1])
            nxt.append(0.25 * pts[i] + 0.75 * pts[i + 1])
        nxt.append(pts[-1])
        pts = np.array(nxt)
    y_cap_r = np.interp(wx, pts[:, 0], pts[:, 1], left=752.0, right=754.0)
    sub_rgba_s = cv2.resize(r_rgba[ry0:ry1, rx0:rx1], (sw_s, sh_s), interpolation=cv2.INTER_LINEAR)
    sub_prot_s = cv2.resize((mouse_mask | is_skin_all)[ry0:ry1, rx0:rx1].astype(np.uint8), (sw_s, sh_s), interpolation=cv2.INTER_NEAREST) > 0
    orig_solid_s = sub_rgba_s[:, :, 3] > 28
    d_below = wy - y_cap_r
    in_cut_x = (wx >= 780.0) & (~sub_prot_s)
    fade = np.where(in_cut_x, np.clip(0.5 - d_below * 1.15, 0.0, 1.0), 1.0)
    gold_col = np.array([216.0, 190.0, 154.0], dtype=np.float32)
    ink_col = np.array([34.0, 24.0, 68.0], dtype=np.float32)
    merge_w = np.clip((wx - 784.0) / 10.0, 0.0, 1.0) * np.clip((850.0 - wx) / 8.0, 0.0, 1.0)
    in_cut_f = in_cut_x.astype(np.float32)
    gw = (np.clip((d_below + 5.8) / 0.9, 0.0, 1.0) * np.clip((-1.8 - d_below) / 0.9, 0.0, 1.0) * merge_w * in_cut_f * orig_solid_s.astype(np.float32))[:, :, None]
    iw = (np.clip((d_below + 2.2) / 0.8, 0.0, 1.0) * merge_w * in_cut_f * orig_solid_s.astype(np.float32))[:, :, None]
    rgb_s = sub_rgba_s[:, :, :3].astype(np.float32)
    a_s = sub_rgba_s[:, :, 3].astype(np.float32)
    if np.any(in_cut_x & orig_solid_s & (wy >= 756.0) & (d_below <= 0.5) & (d_below >= -6.2)):
        rgb_s = rgb_s * (1.0 - gw) + gold_col[None, None, :] * gw
        rgb_s = rgb_s * (1.0 - iw) + ink_col[None, None, :] * iw
    a_s = a_s * fade * np.where((wy > 792.0) & (~sub_prot_s), 0.0, 1.0)
    a_s = np.where((wx >= 852.0) & (wy >= 740.0), 0.0, a_s)
    r_rgba[ry0:ry1, rx0:rx1, :3] = cv2.resize(np.clip(np.round(rgb_s), 0, 255).astype(np.uint8), (sub_w, sub_h), interpolation=cv2.INTER_AREA)
    r_rgba[ry0:ry1, rx0:rx1, 3] = cv2.resize(np.clip(np.round(a_s), 0, 255).astype(np.uint8), (sub_w, sub_h), interpolation=cv2.INTER_AREA)
    if tas_r is not None:
        th, tw = tas_r.shape[:2]
        tx0 = 823 - tw // 2
        patch = r_rgba[777:777 + th, tx0:tx0 + tw]
        r_rgba[777:777 + th, tx0:tx0 + tw] = _alpha_over_loc(patch, tas_r)

    top_fade = np.clip((yy.astype(np.float32) - 520.0) / 22.0, 0.0, 1.0)
    r_rgba[:, :, 3] = np.clip(np.round(r_rgba[:, :, 3].astype(np.float32) * top_fade), 0, 255).astype(np.uint8)
    # Final CC pass (alpha > 8) to drop any tiny disconnected speck
    nr_f, lr_f, sr_f, _ = cv2.connectedComponentsWithStats((r_rgba[:, :, 3] > 8).astype(np.uint8), 8)
    if nr_f > 2:
        keep_rf = np.zeros((H, W), dtype=bool)
        for i in range(1, nr_f):
            if int(sr_f[i, cv2.CC_STAT_AREA]) >= 220:
                keep_rf |= (lr_f == i)
        r_rgba[~keep_rf, 3] = 0

    # 3. Viewer-LEFT poised arm + hand (`pose_right_tap`) from same aligned image
    l_roi = np.zeros((H, W), dtype=np.uint8)
    l_poly = np.array([
        [324, 520], [392, 520], [390, 625], [386, 682],
        [414, 710], [450, 738], [450, 782], [295, 782],
        [250, 938], [140, 938], [140, 752], [218, 725],
        [274, 675], [308, 608], [320, 560],
    ], dtype=np.int32)
    cv2.fillPoly(l_roi, [l_poly], 1)
    l_armrest = (xx <= 268) & (yy >= 655) & (yy <= 740) & (hsv[:, :, 2] < 130) & (hsv[:, :, 1] < 125)
    l_core = (l_roi > 0) & fg & is_not_hair & (~l_armrest) & (
        is_rich_sleeve | is_dark_navy_sleeve | is_gold | is_white_cuff | is_skin_all
    )
    # Strip ALL keyboard keycap outlines between/below fingers (keep only skin below y=752 on x>=295!)
    l_kb_strip = (
        ((yy >= 752) & (xx >= 295) & (~is_skin_all))
        | ((yy >= 752) & (xx < 295) & (~is_skin_all) & (~is_rich_sleeve) & (~is_gold) & (~((yy <= 760) & (xx >= 245) & is_white_cuff)))
    )
    l_core &= (~l_kb_strip)
    l_core = _fill_internal_holes(l_core)
    l_ink_allow = (l_roi > 0) & (~l_armrest) & (~((yy >= 752) & (xx >= 295) & (~(cv2.dilate(is_skin_all.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0))))
    l_mask = l_core | ((cv2.dilate(l_core.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (gray < 138) & l_ink_allow)
    nl, ll_cc, sl_cc, _ = cv2.connectedComponentsWithStats(l_mask.astype(np.uint8), 8)
    l_clean = np.zeros((H, W), dtype=bool)
    for i in range(1, nl):
        if int(sl_cc[i, cv2.CC_STAT_AREA]) >= 180:
            l_clean |= (ll_cc == i)
    l_rgba = np.dstack([rgb, np.clip(np.round(alpha * _blur_mask(l_clean.astype(np.float32), 0.5)), 0, 255).astype(np.uint8)])
    l_rgba = _shorten_adult_draped_sleeves(l_rgba)
    l_rgba[:, :, 3] = np.clip(np.round(l_rgba[:, :, 3].astype(np.float32) * top_fade), 0, 255).astype(np.uint8)
    nl_f, ll_f, sl_f, _ = cv2.connectedComponentsWithStats((l_rgba[:, :, 3] > 8).astype(np.uint8), 8)
    if nl_f > 2:
        keep_lf = np.zeros((H, W), dtype=bool)
        for i in range(1, nl_f):
            if int(sl_f[i, cv2.CC_STAT_AREA]) >= 220:
                keep_lf |= (ll_f == i)
        l_rgba[~keep_lf, 3] = 0

    return r_rgba, l_rgba, mouse_center


def _clean_posed_torso_cutout(
    posed_rgba: np.ndarray,
    aligned_rgba: np.ndarray,
    lm: Dict[str, Any],
    *,
    is_cute_fists: bool = False,
) -> np.ndarray:
    """Restore punched-out inner bell-sleeve ruffles (cute_fists) and strip baked chair slabs/wings."""
    out = posed_rgba.copy()
    mid_x = float(lm["mid_x"])
    kb_y0 = int(lm["kb_bbox"][1])
    yy, xx = np.mgrid[0:H, 0:W]

    al_rgb = aligned_rgba[:, :, :3]
    al_rgb_i = al_rgb.astype(np.int16)
    al_hsv = cv2.cvtColor(al_rgb, cv2.COLOR_RGB2HSV)
    al_fg = aligned_rgba[:, :, 3] > 180

    is_purple_wall = al_fg & (al_hsv[:, :, 0] >= 123) & (al_hsv[:, :, 0] <= 165) & (al_hsv[:, :, 1] >= 62) & (al_hsv[:, :, 2] >= 42)
    is_gold = al_fg & (al_rgb_i[:, :, 0] > 140) & (al_rgb_i[:, :, 1] > 110) & ((al_rgb_i[:, :, 0] - al_rgb_i[:, :, 2]) >= 14)
    is_skin = al_fg & (al_rgb_i[:, :, 0] > 165) & (al_rgb_i[:, :, 1] > 118) & (al_rgb_i[:, :, 2] > 94) & (al_rgb_i[:, :, 0] > al_rgb_i[:, :, 2] + 8) & (al_hsv[:, :, 1] < 135)
    is_hair = al_fg & (
        ((al_hsv[:, :, 0] >= 104) & (al_hsv[:, :, 0] <= 179) & (al_hsv[:, :, 1] >= 36) & (al_hsv[:, :, 2] >= 132))
        & (~is_skin)
        & (~is_gold)
    )
    # 1. Restore punched-out cream/lavender inner bell-sleeve linings inside pose_cute_fists
    #    ONLY where enclosed on BOTH outer & inner sides by solid purple sleeve / dress pixels (0% chair leak!).
    restored_ruffle = np.zeros((H, W), dtype=bool)
    if is_cute_fists:
        sleeve_wall = is_purple_wall | is_gold | (al_fg & (al_hsv[:, :, 2] < 95) & (al_hsv[:, :, 0] >= 115) & (al_hsv[:, :, 0] <= 165))
        ruffle_cand = al_fg & (al_hsv[:, :, 1] < 72) & (al_hsv[:, :, 2] >= 138) & (yy >= 490) & (yy <= 725)
        for y in range(490, 725):
            sw_row = np.where(sleeve_wall[y])[0]
            if len(sw_row) < 4:
                continue
            # Left inner sleeve corridor: strictly between outer left sleeve wall and bodice left wall
            sw_l = sw_row[(sw_row >= 245) & (sw_row <= 430)]
            if len(sw_l) >= 2:
                xl0, xl1 = int(sw_l.min()), int(sw_l.max())
                if xl1 - xl0 >= 18:
                    # Restore light ruffle pixels strictly inside [xl0+2 .. xl1-2] that lie outside hair/chair
                    band_l = ruffle_cand[y, xl0 + 2:min(368, xl1 - 1)]
                    if np.any(band_l):
                        cols = np.arange(xl0 + 2, min(368, xl1 - 1))[band_l]
                        restored_ruffle[y, cols] = True
            # Right inner sleeve corridor: strictly between bodice right wall and outer right sleeve wall
            sw_r = sw_row[(sw_row >= 570) & (sw_row <= 755)]
            if len(sw_r) >= 2:
                xr0, xr1 = int(sw_r.min()), int(sw_r.max())
                if xr1 - xr0 >= 18:
                    band_r = ruffle_cand[y, max(632, xr0 + 1):xr1 - 1]
                    if np.any(band_r):
                        cols = np.arange(max(632, xr0 + 1), xr1 - 1)[band_r]
                        restored_ruffle[y, cols] = True
        # Also fill small interior 1-6px dark crease outlines directly touching restored_ruffle
        rf_ink = (cv2.dilate(restored_ruffle.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & al_fg & (al_hsv[:, :, 2] < 138) & (yy >= 490) & (yy <= 725) & ((xx >= 260) & (xx <= 372) | (xx >= 628) & (xx <= 740))
        rf_all = restored_ruffle | rf_ink
        if np.any(rf_all):
            out[rf_all, :3] = al_rgb[rf_all]
            out[rf_all, 3] = 255
            restored_ruffle = rf_all

    # 2. Strip baked dark-navy quilted chair slabs behind shoulders/fists (y=402..548, |x-mid_x|>=105)
    o_rgb = out[:, :, :3].astype(np.int16)
    o_hsv = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2HSV)
    o_a = out[:, :, 3] > 20
    is_char_prot = is_hair | is_skin | is_gold | is_purple_wall | restored_ruffle
    # White shoulder puffs & bodice chest remain protected (tightened so top-right chair wing is not masked)
    is_shoulder_puff = o_a & (o_hsv[:, :, 1] < 54) & (o_hsv[:, :, 2] > 175) & (
        ((yy >= 455) & (yy <= 525) & (np.abs(xx - mid_x) >= 92) & (np.abs(xx - mid_x) <= 156))
        | ((np.abs(xx - mid_x) < 110) & (yy >= 415) & (yy <= 560))
    )
    char_wall = is_char_prot | is_shoulder_puff
    chair_navy = (
        o_a
        & (yy >= 402)
        & (yy <= 548)
        & (np.abs(xx - mid_x) >= 105)
        & (o_hsv[:, :, 0] >= 96)
        & (o_hsv[:, :, 0] <= 126)
        & (o_hsv[:, :, 1] >= 28)
        & (o_hsv[:, :, 2] < 138)
        & (~char_wall)
    )
    # Include thin quilted stitch dark lines hugging chair_navy
    chair_navy_stitch = (
        (cv2.dilate(chair_navy.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
        & o_a
        & (yy >= 402)
        & (yy <= 548)
        & (np.abs(xx - mid_x) >= 105)
        & (o_hsv[:, :, 2] < 105)
        & (~char_wall)
    )
    drop_chair = chair_navy | chair_navy_stitch
    out[drop_chair, 3] = 0

    # 3. Strip outer white/gray curved chair side wings peeking outside hair & sleeves via edge flood-fill
    o_a2 = out[:, :, 3] > 20
    wing_bg_cand = (
        o_a2
        & (yy >= 400)
        & (yy <= 748)
        & (np.abs(xx - mid_x) >= 138)
        & (
            (
                (~char_wall)
                & (
                    ((o_hsv[:, :, 1] < 62) & (o_hsv[:, :, 2] > 120))
                    | ((o_hsv[:, :, 0] >= 96) & (o_hsv[:, :, 0] <= 126) & (o_hsv[:, :, 2] < 142))
                    | (o_hsv[:, :, 2] < 82)
                )
            )
            | (
                is_cute_fists
                & (yy <= 454)
                & (xx >= 650)
                & (~is_skin)
                & (~is_gold)
                & (
                    (o_hsv[:, :, 1] < 60)
                    | ((o_hsv[:, :, 0] >= 92) & (o_hsv[:, :, 0] <= 126) & (o_hsv[:, :, 2] < 148))
                )
            )
        )
    )
    # Flood from transparent pixels / outer border through wing_bg_cand so inner white dress/lace stays untouched
    seed_outside = (~o_a2) | (yy <= 406)
    n_wb, lbl_wb, _, _ = cv2.connectedComponentsWithStats((wing_bg_cand).astype(np.uint8), 8)
    seed_dil = cv2.dilate(seed_outside.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    drop_wing = np.zeros((H, W), dtype=bool)
    for wi in range(1, n_wb):
        comp_w = lbl_wb == wi
        if np.any(comp_w & seed_dil):
            drop_wing |= comp_w
    # Strip dangling pale gray wing rim directly left/right of outer hair curls (down to bottom sleeve cut)
    wing_outer_strip = (
        o_a2
        & (yy >= 400)
        & (yy <= 748)
        & (np.abs(xx - mid_x) >= 158)
        & (~char_wall)
        & (o_hsv[:, :, 1] < 62)
        & (o_hsv[:, :, 2] > 125)
    )
    desk_bottom_edge = (
        o_a2
        & (yy >= 734)
        & (o_hsv[:, :, 1] < 66)
        & (o_hsv[:, :, 2] > 92)
        & (~is_gold)
        & (~is_skin)
    )
    out[drop_wing | wing_outer_strip | desk_bottom_edge, 3] = 0

    # 4. Drop tiny detached dark/gray chair specks and bottom desk-rim wisps (preserve hanging gold sleeve pendants below y=540)
    rem = (out[:, :, 3] > 10).astype(np.uint8)
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats(rem, 8)
    if n_c > 2:
        for ci in range(1, n_c):
            area = int(st_c[ci, cv2.CC_STAT_AREA])
            comp = lbl_c == ci
            if area < 240 or (area < 420 and np.all(yy[comp] >= 732)) or (area < 1200 and np.all(np.abs(xx[comp] - mid_x) > 180) and np.all(yy[comp] > 600)):
                if not np.any(comp & (is_gold | is_skin) & (yy >= 540)):
                    out[comp, 3] = 0
    # Soften residual faint gray desk border strip below kb_y0-28 on non-cute poses
    if not is_cute_fists:
        desk_sliver = (out[:, :, 3] > 0) & (yy >= kb_y0 - 26) & (o_hsv[:, :, 1] < 42) & (o_hsv[:, :, 2] > 160) & (np.abs(xx - mid_x) > 195)
        out[desk_sliver, 3] = 0
    return out


def extract_raw_overlays(
    raw_dir: Path,
    master_bgr: np.ndarray,
    lm: Dict[str, Any],
    strict: bool = False,
    clean_kb_bgr: Optional[np.ndarray] = None,
    master_kb_mask: Optional[np.ndarray] = None,
) -> Dict[str, np.ndarray]:
    """Extract ECC-aligned feathered ROI overlays for any real PNGs under raw_dir."""
    out: Dict[str, np.ndarray] = {}
    if not raw_dir.exists():
        if strict:
            raise FileNotFoundError(f"Missing raw directory in --strict mode: {raw_dir}")
        return out

    hx0, hy0, hx1, hy1 = lm["head_bounds"]
    mid_x = float(lm["mid_x"])
    eye_l = lm["eye_l"]
    eye_r = lm["eye_r"]
    eye_cy = (eye_l["cy"] + eye_r["cy"]) * 0.5
    max_ry = max(float(eye_l["ry"]), float(eye_r["ry"]))
    chin_y = float(lm["chin_y"])

    expr_bbox = (
        max(0, int(round(mid_x - 86))),
        max(0, int(round(eye_cy - max_ry * 1.55 - 8))),
        min(W, int(round(mid_x + 86))),
        min(H, int(round(chin_y + 6))),
    )

    yy, xx = np.mgrid[0:H, 0:W]
    # Generous eye + brow + lash protection ellipses so expressions NEVER punch holes in irises or eyelids
    el_norm = ((xx - float(eye_l["cx"])) / (float(eye_l["rx"]) * 1.62)) ** 2 + ((yy - (float(eye_l["cy"]) - 2.0)) / (float(eye_l["ry"]) * 1.48)) ** 2
    er_norm = ((xx - float(eye_r["cx"])) / (float(eye_r["rx"]) * 1.62)) ** 2 + ((yy - (float(eye_r["cy"]) - 2.0)) / (float(eye_r["ry"]) * 1.48)) ** 2
    eye_protect = (el_norm <= 1.0) | (er_norm <= 1.0)
    eye_protect_f = _blur_mask(eye_protect.astype(np.float32), 2.5)

    # Outer face cheek/mouth envelope (feathered smoothly into jaw & side hair)
    expr_face_box = _feathered_bbox_mask(H, W, expr_bbox, feather=10)
    m_rgb_i = cv2.cvtColor(master_bgr, cv2.COLOR_BGR2RGB).astype(np.int16)
    m_hsv = cv2.cvtColor(master_bgr, cv2.COLOR_BGR2HSV)
    master_hair = (
        ((m_hsv[:, :, 1] >= 46) & (m_rgb_i[:, :, 2] >= 148) & ((m_rgb_i[:, :, 2] - m_rgb_i[:, :, 0]) >= 26) & ((m_rgb_i[:, :, 2] - m_rgb_i[:, :, 1]) >= 16))
        | ((m_hsv[:, :, 1] >= 42) & (m_rgb_i[:, :, 0] >= 172) & (m_rgb_i[:, :, 2] >= 178) & (((m_rgb_i[:, :, 2] - m_rgb_i[:, :, 1]) >= 18) | ((m_rgb_i[:, :, 0] - m_rgb_i[:, :, 1]) >= 18)))
    )
    # Suppress ONLY hair outside the protected eye/brow ellipses (forehead top & side locks)
    outer_hair_sup = _blur_mask((master_hair & ((yy < eye_cy - max_ry * 1.25) | (np.abs(xx - mid_x) > 74))).astype(np.float32), 2.5)
    outer_hair_sup *= (1.0 - eye_protect_f)
    expr_mask = np.maximum(eye_protect_f, expr_face_box * np.clip(1.0 - outer_hair_sup, 0.0, 1.0))

    form = lm.get("form", "adult")
    is_chibi = form == "chibi"
    kb_x0, kb_y0, kb_x1, kb_y1 = lm["kb_bbox"]
    desk_cut_y = int(lm["desk_cut_y"])
    chin_y_f = float(lm["chin_y"])
    pad_bot = int(lm["desk_pad_bottom"])
    kb_top_y = max(desk_cut_y + 10, kb_y0 - (22 if is_chibi else 2))
    arm_split_x = 112.0 if not is_chibi else 118.0
    pose_y0 = max(0, int(round(chin_y_f + 42)))
    kb_hand_max_y = kb_y0 + (58 if is_chibi else 68)
    in_kb_box = (yy >= kb_y0 - 4) & (yy <= kb_y1 + 6) & (xx >= kb_x0 - 4) & (xx <= kb_x1 + 4)

    pose_paw_l_win = (yy >= 515) & (yy <= 740) & (xx <= mid_x - 16)
    pose_paw_r_win = (yy >= 515) & (yy <= 740) & (xx >= mid_x + 16)
    pose_side_corridor = {
        "pose_left_tap": ((xx >= mid_x + arm_split_x - 36) & (yy >= pose_y0)) | pose_paw_r_win,
        "pose_right_tap": ((xx <= mid_x - arm_split_x + 36) & (yy >= pose_y0)) | pose_paw_l_win,
        "pose_both_tap": yy >= pose_y0,
        "pose_knead_kb": yy >= pose_y0,
    }

    mouse_grab_right_path = raw_dir / "pose_mouse_grab_right.png"
    mouse_grab_path = raw_dir / "pose_mouse_grab_master.png"
    use_mouse_grab = (not is_chibi) and mouse_grab_path.exists()
    if use_mouse_grab:
        mg_left_tap, mg_right_tap, mg_mouse_center = _extract_mouse_grab_poses(
            load_1024_bgr(mouse_grab_path), master_bgr
        )
        if mouse_grab_right_path.exists():
            mg_left_tap, mg_mouse_center = _extract_mouse_grab_right_arm(
                load_1024_bgr(mouse_grab_right_path), master_bgr, DESK_MOUSE_POS
            )
            print(f"Using pose_mouse_grab_right.png for adult pose_left_tap (shifted mouse_center={mg_mouse_center})")
        else:
            print(f"Using pose_mouse_grab_master.png for adult pose_left_tap/pose_right_tap (mouse_center={mg_mouse_center})")
        out["pose_left_tap"] = mg_left_tap
        out["pose_right_tap"] = mg_right_tap

    for name in RAW_EXPR_NAMES + RAW_POSE_NAMES:
        p = raw_dir / f"{name}.png"
        if not p.exists():
            if strict:
                raise FileNotFoundError(f"Missing required raw frame in --strict mode: {p}")
            continue
        if use_mouse_grab and name in ("pose_left_tap", "pose_right_tap"):
            continue
        raw_bgr = load_1024_bgr(p)
        aligned_bgr = align_raw_to_master(raw_bgr, master_bgr)
        aligned_rgba = extract_foreground_rgba(aligned_bgr, drop_small_islands=False)
        if name.startswith("expr_"):
            patch = aligned_rgba.copy()
            # Never erase pixels inside eye_protect (keeps closed lashes, winks, and magenta/gold irises 100% opaque)
            patch_a = np.where(eye_protect, 255.0, patch[:, :, 3].astype(np.float32))
            patch[:, :, 3] = np.clip(np.round(patch_a * expr_mask), 0, 255).astype(np.uint8)
            out[name] = patch
        else:
            _fill_kb_bbox_solid(aligned_rgba, aligned_bgr, lm["kb_bbox"])
            raw_layers = extract_v6_layers(aligned_rgba, lm, form=form, split_idle_arms=False, keep_hands=True)
            posed_torso = raw_layers["torso_body"].copy()
            if name == "pose_cute_fists":
                al_rgb_i = aligned_rgba[:, :, :3].astype(np.int16)
                al_hsv = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2HSV)
                clip_fade = np.clip((float(kb_top_y + 18) - yy.astype(np.float32)) / 12.0, 0.0, 1.0)
                # Strip horizontal dark armrest bars & stubs outside sleeve corridor
                armrest_stubs = (
                    (np.abs(xx - mid_x) > 186)
                    & (al_hsv[:, :, 1] < 135)
                    & (al_hsv[:, :, 2] < 145)
                    & (~((al_hsv[:, :, 0] >= 123) & (al_hsv[:, :, 0] <= 160) & (al_hsv[:, :, 1] >= 100)))
                    & (yy < kb_top_y - 10)
                )
                pure_white_pose = (al_rgb_i.min(axis=2) >= 240) & (al_hsv[:, :, 1] <= 14) & (np.abs(xx - mid_x) > 180) & (yy >= desk_cut_y - 8)
                posed_torso[:, :, 3] = np.clip(
                    np.round(posed_torso[:, :, 3].astype(np.float32) * clip_fade * (~(armrest_stubs | pure_white_pose)).astype(np.float32)),
                    0,
                    255,
                ).astype(np.uint8)
                if not is_chibi:
                    # Rescue raised cat-paw knuckles & ink outlines clipped above curved head_cut_y
                    fist_zone = (
                        (yy >= max(0, int(chin_y_f - 12)))
                        & (yy <= max(0, int(chin_y_f + 78)))
                        & (np.abs(xx - mid_x) >= 74)
                        & (np.abs(xx - mid_x) <= 228)
                    )
                    fist_skin = (
                        fist_zone
                        & (aligned_rgba[:, :, 3] > 120)
                        & (al_rgb_i[:, :, 0] > 215)
                        & (al_rgb_i[:, :, 1] > 168)
                        & (al_rgb_i[:, :, 2] > 142)
                        & (al_rgb_i[:, :, 0] > al_rgb_i[:, :, 2] + 12)
                        & (al_hsv[:, :, 1] < 110)
                    )
                    fist_ink = (
                        (cv2.dilate(fist_skin.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
                        & fist_zone
                        & (aligned_rgba[:, :, 3] > 120)
                        & (al_hsv[:, :, 2] < 120)
                    )
                    fist_keep = fist_skin | fist_ink
                    if np.any(fist_keep):
                        posed_torso[fist_keep, :3] = aligned_rgba[fist_keep, :3]
                        posed_torso[fist_keep, 3] = 255
                    # Also strip narrow detached chair gold-trim arcs flanking fists above y=456
                    gold_arc_mask = (
                        (yy >= max(0, int(chin_y_f - 18)))
                        & (yy <= max(0, int(chin_y_f + 92)))
                        & (np.abs(xx - mid_x) >= 184)
                        & (al_rgb_i[:, :, 0] < 215)
                        & (al_rgb_i[:, :, 0] - al_rgb_i[:, :, 2] >= 6)
                        & (al_hsv[:, :, 1] < 95)
                        & (~fist_keep)
                    )
                    posed_torso[gold_arc_mask, 3] = 0
                    posed_torso = _clean_posed_torso_cutout(posed_torso, aligned_rgba, lm, is_cute_fists=True)
                out[name] = posed_torso
            else:
                # Extract ONLY real hand/finger/cuff/sleeve foreground pixels (strip entire keyboard & pale lavender desk pad!)
                al_rgb_i = aligned_rgba[:, :, :3].astype(np.int16)
                al_hsv = cv2.cvtColor(aligned_bgr, cv2.COLOR_BGR2HSV)
                al_fg = aligned_rgba[:, :, 3] > 16
                # Strict rich purple sleeves/ribbons ONLY (never match pale lavender keycaps S=30..75, V=180..220!)
                al_sleeve = (
                    al_fg
                    & (al_hsv[:, :, 0] >= 112)
                    & (al_hsv[:, :, 0] <= 162)
                    & (al_hsv[:, :, 1] >= 78)
                    & (al_hsv[:, :, 2] < 205)
                )
                al_sleeve = (cv2.morphologyEx(al_sleeve.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0) & al_fg
                al_gold = al_fg & (al_rgb_i[:, :, 0] > 145) & (al_rgb_i[:, :, 1] > 115) & ((al_rgb_i[:, :, 0] - al_rgb_i[:, :, 2]) >= 18) & (al_hsv[:, :, 1] >= 48)
                al_white_cuff = (
                    al_fg
                    & (al_rgb_i.min(axis=2) > 188)
                    & (al_hsv[:, :, 1] < 54)
                    & (yy <= kb_y0 + 18)
                    & (cv2.dilate(al_sleeve.astype(np.uint8), np.ones((13, 13), np.uint8)) > 0)
                )
                # Broadened skin detector catches shaded knuckles/wrists & bright skin highlights inside typing overlays
                is_hand_skin = (
                    al_fg
                    & (al_rgb_i[:, :, 0] > 168)
                    & (al_rgb_i[:, :, 1] > 122)
                    & (al_rgb_i[:, :, 2] > 98)
                    & (al_rgb_i[:, :, 0] > al_rgb_i[:, :, 2] + 6)
                    & (al_hsv[:, :, 1] < 130)
                    & (yy >= kb_top_y - 26)
                    & (yy <= kb_hand_max_y)
                    & (np.abs(xx - mid_x) <= 212)
                )
                # Fill interior pinholes inside detected hands so no checkerboard squares appear inside wrists
                hand_skin_closed = cv2.morphologyEx(is_hand_skin.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
                hs_inv = (1 - hand_skin_closed).astype(np.uint8)
                ff_hs = np.zeros((H + 2, W + 2), dtype=np.uint8)
                cv2.floodFill(hs_inv, ff_hs, (0, 0), 2)
                is_hand_skin = (hs_inv != 2) | is_hand_skin
                hand_core = is_hand_skin | (al_white_cuff & (yy >= kb_top_y - 20) & (yy <= kb_hand_max_y))
                hand_outline = (
                    (cv2.dilate(hand_core.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
                    & al_fg
                    & (al_hsv[:, :, 2] < 155)
                    & (yy >= kb_top_y - 20)
                    & (yy <= kb_hand_max_y)
                )
                hand_clean_mask = hand_core | hand_outline
                kb_excl_zone = (master_kb_mask | in_kb_box) if master_kb_mask is not None else in_kb_box
                if clean_kb_bgr is not None:
                    g_y0, g_y1 = max(kb_y0 + 10, kb_y1 - 24), max(kb_y0 + 14, kb_y1 - 4)
                    g_x0, g_x1 = max(0, int(mid_x - 65)), min(W, int(mid_x + 65))
                    a_p = aligned_bgr[g_y0:g_y1, g_x0:g_x1].astype(np.float32)
                    c_p = clean_kb_bgr[g_y0:g_y1, g_x0:g_x1].astype(np.float32)
                    vg = np.min(c_p, axis=2) > 40
                    if np.sum(vg) >= 80:
                        gn = np.clip(np.median(a_p[vg], axis=0) / np.maximum(1.0, np.median(c_p[vg], axis=0)), 0.88, 1.12)
                    else:
                        gn = np.ones(3, dtype=np.float32)
                    ckb_m = np.clip(np.round(clean_kb_bgr.astype(np.float32) * gn[None, None, :]), 0, 255).astype(np.int16)
                    diff_kb_raw = np.abs(aligned_bgr.astype(np.int16) - ckb_m).max(axis=2)
                    kb_fg_diff = kb_excl_zone & (yy <= kb_hand_max_y) & hand_clean_mask & ((diff_kb_raw > 14) | is_hand_skin)
                    kb_hand_fg = (cv2.morphologyEx(kb_fg_diff.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0) & kb_excl_zone & al_fg
                else:
                    kb_hand_fg = kb_excl_zone & hand_clean_mask & al_fg

                # Protect hanging gold stars & purple ribbon rim outside keyboard interior
                al_ribbon_keep = (
                    (al_sleeve | al_gold)
                    | ((cv2.dilate((al_sleeve | al_gold).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & al_fg & (al_hsv[:, :, 2] < 135))
                    | (yy > pad_bot + 1)
                )
                pt_rgb = posed_torso[:, :, :3].copy()
                pt_a = posed_torso[:, :, 3].astype(np.float32)
                # Strip ENTIRE keyboard + pale lavender desk pad + desk-pad ink border + trapped pure white + outer armrest stubs
                al_pure_white = (
                    (al_rgb_i.min(axis=2) >= 240)
                    & (al_hsv[:, :, 1] <= 14)
                    & (~kb_excl_zone)
                    & ((yy >= kb_y0 + 2) | ((yy >= desk_cut_y - 2) & (np.abs(xx - mid_x) > 205)))
                )
                al_armrest_stub = (
                    (np.abs(xx - mid_x) > 215)
                    & (al_hsv[:, :, 2] < 135)
                    & (al_hsv[:, :, 0] >= 100)
                    & (al_hsv[:, :, 0] <= 122)
                    & (yy >= desk_cut_y - 45)
                    & (yy <= desk_cut_y + 12)
                )
                strip_kb = (kb_excl_zone & (~al_ribbon_keep) & (~kb_hand_fg)) | al_pure_white | al_armrest_stub
                pt_a[strip_kb] = 0.0
                if np.any(kb_hand_fg):
                    pt_rgb[kb_hand_fg] = aligned_rgba[kb_hand_fg, :3]
                    pt_a[kb_hand_fg] = 255.0
                posed_torso = np.dstack([pt_rgb, np.clip(np.round(pt_a), 0, 255).astype(np.uint8)])

                side_mask = pose_side_corridor[name]
                # Keep ALL solid posed_torso foreground (lavender hair, white ruffled cuffs, native curled paws, sleeves & ribbons!)
                # instead of filtering by high-saturation al_sleeve which punched holes through hair and cuffs.
                keep_contour = side_mask & ((posed_torso[:, :, 3] > 16) | kb_hand_fg)
                keep_feather = _blur_mask(keep_contour.astype(np.float32), 2.8)
                posed_torso[:, :, 3] = np.clip(
                    np.round(posed_torso[:, :, 3].astype(np.float32) * keep_feather),
                    0,
                    255,
                ).astype(np.uint8)
                if not is_chibi:
                    posed_torso = _clean_posed_torso_cutout(posed_torso, aligned_rgba, lm, is_cute_fists=False)
                    posed_torso = _clean_arm_overlay_artifacts(
                        posed_torso, lm, protect_mask=(kb_hand_fg | is_hand_skin | al_gold | al_white_cuff)
                    )
                    posed_torso = _shorten_adult_draped_sleeves(posed_torso)
                    # Drop detached tail-root/chair islands on pose overlays (keep main torso/arm CC + >=2000px regions)
                    pt_a_cc = posed_torso[:, :, 3]
                    n_pt, lbl_pt, st_pt, _ = cv2.connectedComponentsWithStats((pt_a_cc > 8).astype(np.uint8), connectivity=8)
                    if n_pt > 2:
                        best_pt = 1 + int(np.argmax([st_pt[i, cv2.CC_STAT_AREA] for i in range(1, n_pt)]))
                        keep_pt = lbl_pt == best_pt
                        for pti in range(1, n_pt):
                            if int(st_pt[pti, cv2.CC_STAT_AREA]) >= 2000:
                                keep_pt |= (lbl_pt == pti)
                        posed_torso[~keep_pt, 3] = 0
                else:
                    # Drop detached outer dark armrest stubs (y=760..812, |x-mid_x|>235) & tiny cuff/keycap scraps
                    ch_a = posed_torso[:, :, 3].copy()
                    ch_stub = (np.abs(xx - mid_x) > 235) & (yy >= 760) & (yy <= 812)
                    ch_a[ch_stub] = 0
                    n_cp, lbl_cp, st_cp, _ = cv2.connectedComponentsWithStats((ch_a > 8).astype(np.uint8), connectivity=8)
                    if n_cp > 2:
                        for cpi in range(1, n_cp):
                            c_area = int(st_cp[cpi, cv2.CC_STAT_AREA])
                            comp_cp = lbl_cp == cpi
                            if c_area < 200 or (c_area < 900 and np.all(yy[comp_cp] >= 804)):
                                ch_a[comp_cp] = 0
                    posed_torso[:, :, 3] = ch_a
                out[name] = posed_torso
    return out


def build_v6_manifest_meta(lm: Dict[str, Any], form: str = "adult") -> Dict[str, Any]:
    mid_x = float(lm["mid_x"])
    hb = lm["head_bounds"]
    tb = lm["tail_bbox"]
    cb = lm["chair_bbox"]
    kb = lm["kb_bbox"]
    desk_cut_y = float(lm["desk_cut_y"])
    chest_y = float(lm["chest_y"])
    neck_y = float(lm["neck_y"])
    hip_y = float(lm["hip_y"])

    def _norm_box(b: List[int]) -> List[float]:
        return [round(b[0] / W, 3), round(b[1] / H, 3), round(b[2] / W, 3), round(b[3] / H, 3)]

    head_region = _norm_box(hb)
    belly_region = [
        round((mid_x - 118) / W, 3),
        round((neck_y + 20) / H, 3),
        round((mid_x + 118) / W, 3),
        round((hip_y + 12) / H, 3),
    ]
    tail_region = _norm_box(tb)
    chair_region = _norm_box(cb)

    eye_l = lm["eye_l"]
    eye_r = lm["eye_r"]
    l_hand_x = round(mid_x - 102.0, 1)
    r_hand_x = round(mid_x + 102.0, 1)
    hand_y = round(desk_cut_y + 16.0, 1)

    kc = lm.get("keycap_bbox") or kb
    is_chibi = form == "chibi"
    style = "zipzippipe-chibi" if is_chibi else "zipzippipe-adult"
    rig_rev = "hybrid-master-v6-chibi" if is_chibi else "hybrid-master-v6-adult"
    skin = "small-chibi" if is_chibi else "grown-adult"

    if is_chibi:
        arm_kinematics = {
            "L": {
                "shoulder": [398.0, 504.0],
                "elbow": [312.0, 668.0],
                "wrist": [362.0, 776.0],
                "upperArmLength": 185.2,
                "forearmLength": 119.0,
                "upperArmReach": 196.0,
                "forearmReach": 158.0,
                "handLength": 44.0,
                "idleTarget": [380.0, 803.0],
                "keyboardHome": [388.0, 832.0],
            },
            "R": {
                "shoulder": [596.0, 504.0],
                "elbow": [682.0, 668.0],
                "wrist": [632.0, 776.0],
                "upperArmLength": 185.2,
                "forearmLength": 119.0,
                "upperArmReach": 196.0,
                "forearmReach": 158.0,
                "handLength": 44.0,
                "idleTarget": [614.0, 803.0],
                "keyboardHome": [606.0, 832.0],
            },
        }
        hand_style = {
            "skinStops": ["#fff7f6", "#fdeeea", "#f7d8d4"],
            "blushRgb": [244, 143, 177],
            "inkColor": "#634366",
            "cuffColor": "#faf7ff",
            "cuffInk": "#4c3566",
            "sleeveColor": "#6e52a4",
            "fingerScale": 0.84,
            "wristOffset": 8.5,
        }
    else:
        arm_kinematics = {
            "L": {
                "shoulder": [386.0, 454.0],
                "elbow": [356.0, 585.0],
                "wrist": [348.0, 715.0],
                "upperArmLength": 134.4,
                "forearmLength": 130.2,
                "upperArmReach": 152.0,
                "forearmReach": 168.0,
                "handLength": 48.0,
                "idleTarget": [366.0, 789.0],
                "keyboardHome": [392.0, 796.0],
                "tipRest": [366.0, 789.0],
            },
            "R": {
                "shoulder": [606.0, 454.0],
                "elbow": [636.0, 585.0],
                "wrist": [640.0, 715.0],
                "upperArmLength": 134.4,
                "forearmLength": 130.1,
                "upperArmReach": 152.0,
                "forearmReach": 168.0,
                "handLength": 48.0,
                "idleTarget": [620.0, 788.0],
                "keyboardHome": [608.0, 796.0],
                "tipRest": [620.0, 788.0],
            },
        }
        hand_style = {
            "skinStops": ["#fff5f2", "#fce7e0", "#f4d1c9"],
            "blushRgb": [244, 143, 177],
            "inkColor": "#5c3d5e",
            "cuffColor": "#f8f5ff",
            "cuffInk": "#4c3566",
            "sleeveColor": "#62498e",
            "fingerScale": 0.92,
            "wristOffset": 10.0,
        }

    layer_depths = {
        "chair_back": -0.35,
        "tail": -0.25,
        "hair_back": -0.18,
        "torso_body": 0.20,
        "ear_left": 0.22,
        "ear_right": 0.22,
        "head_base": 0.24,
        "expr_blink": 0.24,
        "expr_happy_purr": 0.24,
        "expr_focus": 0.24,
        "expr_curious": 0.24,
        "expr_comfort": 0.24,
        "expr_sleepy": 0.24,
        "ahoge": 0.45,
        "keyboard_fg": 0.52,
        "idle_hand_L": 0.54,
        "idle_hand_R": 0.54,
        "pose_left_tap": 0.56,
        "pose_right_tap": 0.56,
        "pose_both_tap": 0.56,
        "pose_knead_kb": 0.56,
        "pose_cute_fists": 0.56,
    }

    part_hit_zones = [
        ["ahoge", [round((mid_x - 54) / W, 3), round((hb[1] - 10) / H, 3), round((mid_x + 54) / W, 3), round((lm["crown_y"] + 8) / H, 3)], "head"],
        ["ear_left", [round((lm["ear_tip_l"][0] - 28) / W, 3), round((lm["ear_tip_l"][1] - 16) / H, 3), round((mid_x - 32) / W, 3), round((lm["ear_piv_l"][1] + 42) / H, 3)], "head"],
        ["ear_right", [round((mid_x + 32) / W, 3), round((lm["ear_tip_r"][1] - 16) / H, 3), round((lm["ear_tip_r"][0] + 28) / W, 3), round((lm["ear_piv_r"][1] + 42) / H, 3)], "head"],
        ["forehead_bangs", [round((mid_x - 110) / W, 3), round(lm["crown_y"] / H, 3), round((mid_x + 110) / W, 3), round((eye_l["cy"] - 16) / H, 3)], "head"],
        ["cheek_left", [round((eye_l["cx"] - 56) / W, 3), round((eye_l["cy"] - 12) / H, 3), round((mid_x - 18) / W, 3), round((lm["chin_y"] + 4) / H, 3)], "head"],
        ["cheek_right", [round((mid_x + 18) / W, 3), round((eye_r["cy"] - 12) / H, 3), round((eye_r["cx"] + 56) / W, 3), round((lm["chin_y"] + 4) / H, 3)], "head"],
        ["hair_lock_left", [round((hb[0] - 10) / W, 3), round((eye_l["cy"] - 40) / H, 3), round((eye_l["cx"] - 42) / W, 3), round((neck_y + 92) / H, 3)], "head"],
        ["hair_lock_right", [round((eye_r["cx"] + 42) / W, 3), round((eye_r["cy"] - 40) / H, 3), round((hb[2] + 10) / W, 3), round((neck_y + 92) / H, 3)], "head"],
        ["tail", tail_region, "body"],
        ["arm_left", [round((mid_x - 245) / W, 3), round((chest_y + 8) / H, 3), round((mid_x - 95) / W, 3), round((desk_cut_y + 52) / H, 3)], "body"],
        ["arm_right", [round((mid_x + 95) / W, 3), round((chest_y + 8) / H, 3), round((mid_x + 245) / W, 3), round((desk_cut_y + 52) / H, 3)], "body"],
        ["belly_torso", belly_region, "body"],
        ["keyboard_desk", [round((kb[0] - 80) / W, 3), round(desk_cut_y / H, 3), round((kb[2] + 80) / W, 3), round((lm["desk_pad_bottom"] + 20) / H, 3)], "stage"],
    ]

    return {
        "version": 6,
        "rigModel": "hybrid-master-v6",
        "poseMode": "front-desk",
        "posePatchMode": "hybrid-overlay",
        "poseReplaceTorso": ["pose_cute_fists"],
        "style": style,
        "rigRevision": rig_rev,
        "skin": skin,
        "idleHandsOffKeyboard": False,
        "armKinematics": arm_kinematics,
        "pivots": {
            "chair_back": [round(mid_x, 1), round((cb[1] + cb[3]) * 0.5, 1)],
            "tail": [round(lm["tail_spine"][0][0], 1), round(lm["tail_spine"][0][1], 1)],
            "torso_body": [round(mid_x, 1), round((chest_y + hip_y) * 0.5, 1)],
            "ear_left": lm["ear_piv_l"],
            "ear_right": lm["ear_piv_r"],
            "head_base": [round(mid_x, 1), round(neck_y, 1)],
            "ahoge": [round(lm["ahoge_pivot_x"], 1), round(float(lm["crown_y"]), 1)],
            "keyboard_fg": [round(mid_x, 1), round((kb[1] + kb[3]) * 0.5, 1)],
        },
        "irisTravel": {"maxX": 3.2, "maxY": 2.0},
        "headBounds": hb,
        "headRegion": head_region,
        "bellyRegion": belly_region,
        "tailRegion": tail_region,
        "chairRegion": chair_region,
        "cameras": {
            "full": {"scale": 1.06 if not is_chibi else 1.16, "centerX": round(mid_x + (8.0 if not is_chibi else 0.0), 1), "centerY": 532.0 if not is_chibi else round((lm["fg_bbox"][1] + lm["fg_bbox"][3]) * 0.505, 1)},
            "half": {"scale": 1.28 if not is_chibi else 1.22, "centerX": round(mid_x, 1), "centerY": round((hb[1] + desk_cut_y) * (0.53 if not is_chibi else 0.545), 1)},
            "micro": {"scale": 1.86 if not is_chibi else 1.78, "centerX": round(mid_x + 12.0, 1), "centerY": round((hb[1] + hb[3]) * 0.52, 1)},
            "compact_perch": {"scale": 1.30 if not is_chibi else 1.22, "centerX": round(mid_x, 1), "centerY": round(chest_y - (112.0 if not is_chibi else 126.0), 1)},
        },
        "tailSpine": lm["tail_spine"],
        "eyeAperture": {"L": eye_l, "R": eye_r},
        "sparkleAnchors": {
            "head": [round(mid_x, 1), round(float(lm["ahoge_top_y"]), 1)],
            "tail": [round(lm["tail_spine"][3][0], 1), round(lm["tail_spine"][3][1], 1)],
            "leftHand": [l_hand_x, hand_y],
            "rightHand": [r_hand_x, hand_y],
            "orbitStars": [
                {"x": 205, "y": 235, "r": 22, "speed": 1.4, "phase": 0.3, "pal": 0},
                {"x": 760, "y": 205, "r": 20, "speed": 1.7, "phase": 2.0, "pal": 1},
                {"x": 185, "y": 440, "r": 15, "speed": 2.1, "phase": 3.5, "pal": 2},
            ],
        },
        "geometry": {
            "deskKbQuad": [[286, 816], [695, 816], [714, 877], [266, 877]] if is_chibi else [[300, 763], [681, 763], [705, 815], [274, 815]],
            "handStyle": hand_style,
            "eyeLeftCenter": [eye_l["cx"], eye_l["cy"]],
            "eyeRightCenter": [eye_r["cx"], eye_r["cy"]],
            "eyeRadiiL": [eye_l["rx"], eye_l["ry"]],
            "eyeRadiiR": [eye_r["rx"], eye_r["ry"]],
            "hipAnchor": [round(mid_x, 1), round(hip_y, 1)],
            "neckAnchor": [round(mid_x, 1), round(neck_y, 1)],
            "torsoChestCenter": [round(mid_x, 1), round(chest_y, 1)],
            "squashAnchorY": round(desk_cut_y, 1),
            "bellyCenterY": round((chest_y + hip_y) * 0.5, 1),
            "bellBow": [round(mid_x, 1), round(neck_y + 44.0, 1)],
            "starRingCenter": [round(float(lm.get("face_mid_x", mid_x)), 1), round(float(lm["ahoge_top_y"]) - 10.0, 1)],
            "starRibbon": [[round(float(lm.get("face_mid_x", mid_x)) - 104, 1), round(float(lm["crown_y"]) + 15.0, 1)], [round(float(lm.get("face_mid_x", mid_x)) + 104, 1), round(float(lm["crown_y"]) + 15.0, 1)]],
            "orbitCenter": [round(mid_x, 1), round(chest_y - 26.0, 1)],
            "earTips": [lm["ear_tip_l"], lm["ear_tip_r"]],
            "sleepCap": [round(float(lm["ear_tip_r"][0]) - 8.0, 1), round(float(lm["ear_tip_r"][1]) + 8.0, 1)],
            "milkTea": [round(kb[0] - 42, 1), round(desk_cut_y + 22.0, 1)] if is_chibi else [124.0, 850.0],
            "deskMouse": [round(kb[2] + 34, 1), round(desk_cut_y + 44.0, 1)] if is_chibi else [796.0, 814.0],
            "runes": [[205, 260], [785, 260], [190, 430], [800, 430]],
            "zzzOrigin": [round(mid_x + 164, 1), round(float(lm["ahoge_top_y"]) + 6.0, 1)],
            "claws": [[l_hand_x, hand_y], [r_hand_x, hand_y]],
            "bugHome": [round(r_hand_x + 30, 1), round(hand_y + 14, 1)],
            "bugAlert": [round(mid_x - 150, 1), round(float(lm["ear_tip_l"][1]) + 22.0, 1)],
            "lantern": [205, round(desk_cut_y - 6, 1)],
            "recapCard": [round(mid_x, 1), round(kb[3] - 16, 1)],
            "pawWave": [round(mid_x + 168, 1), round(chest_y + 42, 1)],
            "keyPopupAnchor": [round(mid_x, 1), round(desk_cut_y - 12, 1)],
            "torsoWalkClip": [
                [int(mid_x - 154), int(neck_y - 16)],
                [int(mid_x + 154), int(neck_y - 16)],
                [int(mid_x + 160), int(chest_y + 64)],
                [int(mid_x + 142), int(hip_y)],
                [int(mid_x + 124), int(desk_cut_y + 28)],
                [int(mid_x - 124), int(desk_cut_y + 28)],
                [int(mid_x - 142), int(hip_y)],
                [int(mid_x - 160), int(chest_y + 64)],
            ],
            "torsoSitClip": [
                [int(mid_x - 164), int(neck_y - 16)],
                [int(mid_x + 164), int(neck_y - 16)],
                [int(mid_x + 164), int(desk_cut_y + 28)],
                [int(mid_x - 164), int(desk_cut_y + 28)],
            ],
            "deskEmptyClip": [
                [lm["fg_bbox"][0], int(desk_cut_y - 14)],
                [lm["fg_bbox"][2], int(desk_cut_y - 14)],
                [lm["fg_bbox"][2], lm["fg_bbox"][3]],
                [lm["fg_bbox"][0], lm["fg_bbox"][3]],
            ],
            "emptyChair": {
                "backPoly": [[int(mid_x - 186), int(neck_y + 8)], [int(mid_x + 186), int(neck_y + 8)], [int(mid_x + 206), int(hip_y + 4)], [int(mid_x - 206), int(hip_y + 4)]],
                "seatPoly": [[int(mid_x - 230), int(hip_y - 45)], [int(mid_x + 230), int(hip_y - 45)], [int(mid_x + 248), int(desk_cut_y)], [int(mid_x - 248), int(desk_cut_y)]],
                "trimPoly": [[int(mid_x - 176), int(hip_y - 16)], [int(mid_x + 176), int(hip_y - 16)], [int(mid_x + 189), int(hip_y + 4)], [int(mid_x - 189), int(hip_y + 4)]],
                "armrestPoly": [[int(mid_x - 160), int(desk_cut_y - 16)], [int(mid_x + 160), int(desk_cut_y - 16)], [int(mid_x + 160), int(desk_cut_y - 4)], [int(mid_x - 160), int(desk_cut_y - 4)]],
                "casterClip": [[0, 0], [1, 0], [1, 1], [0, 1]],
            },
            "peekCenterX": round(mid_x, 1),
            "peekOriginY": round(float(hb[1]) - 10.0, 1),
            "peekSpan": round(float(hb[3] - hb[1]) + 42.0, 1),
            "deskCutY": round(desk_cut_y, 1),
        },
        "partHitZones": part_hit_zones,
        "layerDepths": layer_depths,
    }


def _pack_rectangles(crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]], pad: int = 14) -> Tuple[int, Dict[str, Tuple[int, int, int, int]]]:
    sort_keys = [
        lambda k: (max(crops[k][0].shape[0], crops[k][0].shape[1]), crops[k][0].shape[0] * crops[k][0].shape[1]),
        lambda k: (crops[k][0].shape[0], crops[k][0].shape[1]),
        lambda k: (crops[k][0].shape[1], crops[k][0].shape[0]),
        lambda k: (crops[k][0].shape[0] * crops[k][0].shape[1], crops[k][0].shape[0]),
    ]

    def _skyline(order: List[str]) -> Tuple[int, Dict[str, Tuple[int, int, int, int]]]:
        placements: Dict[str, Tuple[int, int, int, int]] = {}
        skyline = [(pad, pad, MAX_ATLAS_W - pad * 2)]
        max_y = pad
        for name in order:
            c, _ = crops[name]
            ch, cw = c.shape[:2]
            rw, rh = cw + pad, ch + pad
            best = None
            for idx, (sx, _, _) in enumerate(skyline):
                if sx + rw > MAX_ATLAS_W - pad:
                    continue
                rem = rw
                j = idx
                top_y = 0
                while j < len(skyline) and rem > 0:
                    top_y = max(top_y, skyline[j][1])
                    rem -= skyline[j][2]
                    j += 1
                if rem <= 0:
                    score = (top_y + rh, top_y, sx)
                    if best is None or score < best[0]:
                        best = (score, idx, j, sx, top_y)
            if best is None:
                sx, top_y = pad, max_y
                placements[name] = (sx, top_y, cw, ch)
                max_y = max(max_y, top_y + rh)
                skyline = [(pad, max_y, MAX_ATLAS_W - pad * 2)]
            else:
                _, idx, j, sx, top_y = best
                placements[name] = (sx, top_y, cw, ch)
                max_y = max(max_y, top_y + rh)
                new_seg = (sx, top_y + rh, rw)
                tail_x = sx + rw
                j_last = j - 1
                last_end = skyline[j_last][0] + skyline[j_last][2]
                rem_seg = [(tail_x, skyline[j_last][1], last_end - tail_x)] if last_end > tail_x else []
                skyline[idx:j] = [new_seg] + rem_seg
        return max_y, placements

    candidates = [_skyline(sorted(crops.keys(), key=sk, reverse=True)) for sk in sort_keys]
    return min(candidates, key=lambda res: res[0])


def _scale_crop(rgba: np.ndarray, scale: float, bleed_px: int) -> np.ndarray:
    if abs(scale - 1.0) <= 1e-3:
        return apply_edge_color_bleed(rgba, radius=bleed_px, fringe_clean=True)
    pre = apply_edge_color_bleed(rgba, radius=bleed_px + 2, fringe_clean=True)
    nw = max(4, int(round(rgba.shape[1] * scale)))
    nh = max(4, int(round(rgba.shape[0] * scale)))
    rgb_im = Image.fromarray(pre[:, :, :3], mode="RGB").resize((nw, nh), Image.Resampling.LANCZOS)
    a_im = Image.fromarray(pre[:, :, 3], mode="L").resize((nw, nh), Image.Resampling.LANCZOS)
    out = np.dstack([np.array(rgb_im, dtype=np.uint8), np.array(a_im, dtype=np.uint8)])
    return apply_edge_color_bleed(out, radius=bleed_px, fringe_clean=True)


def pack_v6_atlas(
    layers: Dict[str, np.ndarray],
    out_atlas_webp: Path,
    out_manifest_js: Path,
    meta: Dict[str, Any],
    manifest_var: str = "GeminiCatRigManifest",
    force_atlas_h: Optional[int] = None,
) -> Dict[str, Any]:
    base_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
    for name, rgba in layers.items():
        c, rect = tight_crop(rgba, pad=2)
        base_crops[name] = (c, rect)

    pad = 14
    bleed_px = 6

    chosen_scale = 1.0
    chosen_atlas: Optional[np.ndarray] = None
    chosen_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
    chosen_placements: Dict[str, Tuple[int, int, int, int]] = {}
    chosen_h = 0

    face_hi_res = {"head_base", *RAW_EXPR_NAMES}
    for trial_scale in (1.5, 1.35, 1.2, 1.0, 0.85):
        trial_crops: Dict[str, Tuple[np.ndarray, Tuple[int, int, int, int]]] = {}
        for name, (c, rect) in base_crops.items():
            layer_scale = min(1.5, max(1.0, trial_scale * 1.25)) if name in face_hi_res else trial_scale
            trial_crops[name] = (_scale_crop(c, layer_scale, bleed_px), rect)
        max_y, placements = _pack_rectangles(trial_crops, pad=pad)
        atlas_h = int(np.ceil((max_y + pad) / 16.0) * 16)
        if force_atlas_h is not None:
            if atlas_h > force_atlas_h:
                continue
            atlas_h = int(force_atlas_h)
        if atlas_h > MAX_ATLAS_H:
            continue

        atlas = np.zeros((atlas_h, MAX_ATLAS_W, 4), dtype=np.uint8)
        for name in layers.keys():
            c, _ = trial_crops[name]
            ax, ay, cw, ch = placements[name]
            padded = np.zeros((ch + bleed_px * 2, cw + bleed_px * 2, 4), dtype=np.uint8)
            padded[bleed_px:bleed_px + ch, bleed_px:bleed_px + cw] = c
            padded = apply_edge_color_bleed(padded, radius=bleed_px, fringe_clean=False)
            y_a0, y_a1 = max(0, ay - bleed_px), min(atlas_h, ay + ch + bleed_px)
            x_a0, x_a1 = max(0, ax - bleed_px), min(MAX_ATLAS_W, ax + cw + bleed_px)
            sy0, sy1 = bleed_px - (ay - y_a0), bleed_px + ch + (y_a1 - (ay + ch))
            sx0, sx1 = bleed_px - (ax - x_a0), bleed_px + cw + (x_a1 - (ax + cw))
            existing = atlas[y_a0:y_a1, x_a0:x_a1]
            patch = padded[sy0:sy1, sx0:sx1]
            use_patch = existing[:, :, 3] == 0
            existing[use_patch] = patch[use_patch]
            atlas[y_a0:y_a1, x_a0:x_a1] = existing
            atlas[ay:ay + ch, ax:ax + cw] = c

        atlas_im = Image.fromarray(atlas, mode="RGBA")
        out_atlas_webp.parent.mkdir(parents=True, exist_ok=True)
        fits_bytes = False
        used_q = 90
        for q in (90, 86, 82, 78, 74, 70):
            atlas_im.save(out_atlas_webp, format="WEBP", quality=q, alpha_quality=96, method=6)
            used_q = q
            if out_atlas_webp.stat().st_size <= MAX_WEBP_BYTES:
                fits_bytes = True
                break
        if fits_bytes or trial_scale <= 0.86:
            chosen_scale = trial_scale
            chosen_atlas = atlas
            chosen_crops = trial_crops
            chosen_placements = placements
            chosen_h = atlas_h
            print(
                f"Packed {manifest_var}: {out_atlas_webp.name} ({MAX_ATLAS_W}x{atlas_h}, "
                f"scale={trial_scale}, q={used_q}, {out_atlas_webp.stat().st_size} bytes)"
            )
            break

    if chosen_atlas is None:
        raise RuntimeError("Failed to pack atlas within 2048x2048 and 600,000 bytes")

    layer_meta = {}
    for name in layers.keys():
        _, (ox, oy, ow, oh) = chosen_crops[name]
        ax, ay, cw, ch = chosen_placements[name]
        layer_meta[name] = {"atlas": [ax, ay, cw, ch], "orig": [ox, oy, ow, oh]}

    manifest = {
        "baseSize": [W, H],
        "atlasSize": [MAX_ATLAS_W, chosen_h],
        "atlasScale": chosen_scale,
        **meta,
        "layers": layer_meta,
    }
    js_text = (
        "// Auto-generated by scripts/build_v6_rig.py — do not edit by hand.\n"
        "(function (global) {\n"
        "  'use strict';\n"
        f"  global.{manifest_var} = {json.dumps(manifest, separators=(',', ':'))};\n"
        "})(window);\n"
    )
    out_manifest_js.write_text(js_text, encoding="utf-8")
    return manifest


def validate_strict_form(form_dir: Path, is_chibi: bool) -> None:
    master = form_dir / "master_idle.png"
    if not master.exists():
        raise FileNotFoundError(f"Strict mode missing master: {master}")
    with Image.open(master) as im:
        if im.width < 512 or im.height < 512:
            raise ValueError(f"Master resolution too small (<512): {master} ({im.size})")
    if is_chibi:
        digest = _sha256_file(master)
        if digest == REJECTED_CHIBI_SHA256:
            raise ValueError(
                f"Refusing rejected Phase A chibi draft ({digest}): {master}"
            )
    raw_dir = form_dir / "raw"
    for name in RAW_EXPR_NAMES + RAW_POSE_NAMES:
        rp = raw_dir / f"{name}.png"
        if not rp.exists():
            raise FileNotFoundError(f"Strict mode missing raw frame: {rp}")
        with Image.open(rp) as im:
            if im.width < 512 or im.height < 512:
                raise ValueError(f"Raw frame too small (<512): {rp} ({im.size})")


# ---------------------------------------------------------------------------
# V7 Lossless Raster Repair + 2x Supersampled Desk / 104-Key KB / Clean Chair
# ---------------------------------------------------------------------------
DESK_DRAW_X, DESK_DRAW_Y, DESK_DRAW_W, DESK_DRAW_H = 42.0, 718.0, 940.0, 255.0
DESK_W, DESK_H = 1024, 278
DESK_TOP_TL = (100.0, 723.0)
DESK_TOP_TR = (924.0, 723.0)
DESK_TOP_BR = (968.0, 916.0)
DESK_TOP_BL = (56.0, 916.0)
DESK_PAD_QUAD = [[152.0, 748.0], [900.0, 748.0], [922.0, 882.0], [130.0, 882.0]]
DESK_KB_QUAD = [[242.0, 748.0], [742.0, 748.0], [762.0, 832.0], [222.0, 832.0]]
DESK_MOUSE_POS = [878.0, 804.0]
TOTAL_U_W = 23.0
TOTAL_U_H = 6.45


def build_keys_104() -> List[List[Any]]:
    """Canonical ANSI 104-key full-size layout: [u, v, uw, vh, code, label, side, group]."""
    keys: List[List[Any]] = []
    gap_x, gap_y = 0.04, 0.05

    def add(x_u: float, y_u: float, w_u: float, h_u: float, code: str, label: str, side: str, group: str) -> None:
        keys.append([
            round((x_u + gap_x * 0.5) / TOTAL_U_W, 5),
            round((y_u + gap_y * 0.5) / TOTAL_U_H, 5),
            round((w_u - gap_x) / TOTAL_U_W, 5),
            round((h_u - gap_y) / TOTAL_U_H, 5),
            code, label, side, group,
        ])

    add(0.0, 0.0, 1.0, 1.0, "Escape", "ESC", "L", "accent")
    for i, x in enumerate((2.0, 3.0, 4.0, 5.0), 1):
        add(x, 0.0, 1.0, 1.0, f"F{i}", f"F{i}", "L", "mod")
    for i, x in enumerate((6.5, 7.5, 8.5, 9.5), 5):
        add(x, 0.0, 1.0, 1.0, f"F{i}", f"F{i}", "L" if i <= 6 else "R", "fn")
    for i, x in enumerate((11.0, 12.0, 13.0, 14.0), 9):
        add(x, 0.0, 1.0, 1.0, f"F{i}", f"F{i}", "R", "mod")
    add(15.5, 0.0, 1.0, 1.0, "PrintScreen", "PS", "R", "mod")
    add(16.5, 0.0, 1.0, 1.0, "ScrollLock", "SL", "R", "mod")
    add(17.5, 0.0, 1.0, 1.0, "Pause", "PB", "R", "mod")

    y1 = 1.45
    cx = 0.0
    for code, lbl, w, s, g in (
        ("Backquote", "`", 1.0, "L", "mod"), ("Digit1", "1", 1.0, "L", "alpha"),
        ("Digit2", "2", 1.0, "L", "alpha"), ("Digit3", "3", 1.0, "L", "alpha"),
        ("Digit4", "4", 1.0, "L", "alpha"), ("Digit5", "5", 1.0, "L", "alpha"),
        ("Digit6", "6", 1.0, "R", "alpha"), ("Digit7", "7", 1.0, "R", "alpha"),
        ("Digit8", "8", 1.0, "R", "alpha"), ("Digit9", "9", 1.0, "R", "alpha"),
        ("Digit0", "0", 1.0, "R", "alpha"), ("Minus", "-", 1.0, "R", "alpha"),
        ("Equal", "=", 1.0, "R", "alpha"), ("Backspace", "BK", 2.0, "R", "mod"),
    ):
        add(cx, y1, w, 1.0, code, lbl, s, g)
        cx += w
    add(15.5, y1, 1.0, 1.0, "Insert", "INS", "R", "nav")
    add(16.5, y1, 1.0, 1.0, "Home", "HM", "R", "nav")
    add(17.5, y1, 1.0, 1.0, "PageUp", "PU", "R", "nav")
    add(19.0, y1, 1.0, 1.0, "NumLock", "NL", "R", "mod")
    add(20.0, y1, 1.0, 1.0, "NumpadDivide", "/", "R", "mod")
    add(21.0, y1, 1.0, 1.0, "NumpadMultiply", "*", "R", "mod")
    add(22.0, y1, 1.0, 1.0, "NumpadSubtract", "-", "R", "mod")

    y2 = 2.45
    cx = 0.0
    for code, lbl, w, s, g in (
        ("Tab", "TAB", 1.5, "L", "mod"), ("KeyQ", "Q", 1.0, "L", "alpha"),
        ("KeyW", "W", 1.0, "L", "alpha"), ("KeyE", "E", 1.0, "L", "alpha"),
        ("KeyR", "R", 1.0, "L", "alpha"), ("KeyT", "T", 1.0, "L", "alpha"),
        ("KeyY", "Y", 1.0, "R", "alpha"), ("KeyU", "U", 1.0, "R", "alpha"),
        ("KeyI", "I", 1.0, "R", "alpha"), ("KeyO", "O", 1.0, "R", "alpha"),
        ("KeyP", "P", 1.0, "R", "alpha"), ("BracketLeft", "[", 1.0, "R", "alpha"),
        ("BracketRight", "]", 1.0, "R", "alpha"), ("Backslash", "\\", 1.5, "R", "mod"),
    ):
        add(cx, y2, w, 1.0, code, lbl, s, g)
        cx += w
    add(15.5, y2, 1.0, 1.0, "Delete", "DEL", "R", "nav")
    add(16.5, y2, 1.0, 1.0, "End", "END", "R", "nav")
    add(17.5, y2, 1.0, 1.0, "PageDown", "PD", "R", "nav")
    add(19.0, y2, 1.0, 1.0, "Numpad7", "7", "R", "num")
    add(20.0, y2, 1.0, 1.0, "Numpad8", "8", "R", "num")
    add(21.0, y2, 1.0, 1.0, "Numpad9", "9", "R", "num")
    add(22.0, y2, 1.0, 2.0, "NumpadAdd", "+", "R", "mod")

    y3 = 3.45
    cx = 0.0
    for code, lbl, w, s, g in (
        ("CapsLock", "CAP", 1.75, "L", "mod"), ("KeyA", "A", 1.0, "L", "alpha"),
        ("KeyS", "S", 1.0, "L", "alpha"), ("KeyD", "D", 1.0, "L", "alpha"),
        ("KeyF", "F", 1.0, "L", "alpha"), ("KeyG", "G", 1.0, "L", "alpha"),
        ("KeyH", "H", 1.0, "R", "alpha"), ("KeyJ", "J", 1.0, "R", "alpha"),
        ("KeyK", "K", 1.0, "R", "alpha"), ("KeyL", "L", 1.0, "R", "alpha"),
        ("Semicolon", ";", 1.0, "R", "alpha"), ("Quote", "'", 1.0, "R", "alpha"),
        ("Enter", "ENT", 2.25, "R", "mod"),
    ):
        add(cx, y3, w, 1.0, code, lbl, s, g)
        cx += w
    add(19.0, y3, 1.0, 1.0, "Numpad4", "4", "R", "num")
    add(20.0, y3, 1.0, 1.0, "Numpad5", "5", "R", "num")
    add(21.0, y3, 1.0, 1.0, "Numpad6", "6", "R", "num")

    y4 = 4.45
    cx = 0.0
    for code, lbl, w, s, g in (
        ("ShiftLeft", "SHF", 2.25, "L", "mod"), ("KeyZ", "Z", 1.0, "L", "alpha"),
        ("KeyX", "X", 1.0, "L", "alpha"), ("KeyC", "C", 1.0, "L", "alpha"),
        ("KeyV", "V", 1.0, "L", "alpha"), ("KeyB", "B", 1.0, "L", "alpha"),
        ("KeyN", "N", 1.0, "R", "alpha"), ("KeyM", "M", 1.0, "R", "alpha"),
        ("Comma", ",", 1.0, "R", "alpha"), ("Period", ".", 1.0, "R", "alpha"),
        ("Slash", "/", 1.0, "R", "alpha"), ("ShiftRight", "SHF", 2.75, "R", "mod"),
    ):
        add(cx, y4, w, 1.0, code, lbl, s, g)
        cx += w
    add(16.5, y4, 1.0, 1.0, "ArrowUp", "UP", "R", "nav")
    add(19.0, y4, 1.0, 1.0, "Numpad1", "1", "R", "num")
    add(20.0, y4, 1.0, 1.0, "Numpad2", "2", "R", "num")
    add(21.0, y4, 1.0, 1.0, "Numpad3", "3", "R", "num")
    add(22.0, y4, 1.0, 2.0, "NumpadEnter", "EN", "R", "accent")

    y5 = 5.45
    cx = 0.0
    for code, lbl, w, s, g in (
        ("ControlLeft", "CTL", 1.25, "L", "mod"), ("MetaLeft", "WIN", 1.25, "L", "mod"),
        ("AltLeft", "ALT", 1.25, "L", "mod"), ("Space", "", 6.25, "L", "alpha"),
        ("AltRight", "ALT", 1.25, "R", "mod"), ("MetaRight", "WIN", 1.25, "R", "mod"),
        ("ContextMenu", "MNU", 1.25, "R", "mod"), ("ControlRight", "CTL", 1.25, "R", "mod"),
    ):
        add(cx, y5, w, 1.0, code, lbl, s, g)
        cx += w
    add(15.5, y5, 1.0, 1.0, "ArrowLeft", "LT", "R", "nav")
    add(16.5, y5, 1.0, 1.0, "ArrowDown", "DN", "R", "nav")
    add(17.5, y5, 1.0, 1.0, "ArrowRight", "RT", "R", "nav")
    add(19.0, y5, 2.0, 1.0, "Numpad0", "0", "R", "num")
    add(21.0, y5, 1.0, 1.0, "NumpadDecimal", ".", "R", "num")

    assert len(keys) == 104, f"Expected 104 keys, got {len(keys)}"
    return keys


def _draw_four_point_star(
    draw: Any, cx: float, cy: float, rx: float, ry: float,
    fill: Tuple[int, int, int, int], outline: Optional[Tuple[int, int, int, int]] = None,
    width: int = 2, pinch: float = 0.24,
) -> None:
    import math
    pts = [
        (
            cx + math.cos(k * math.pi / 4.0 - math.pi / 2.0) * rx * (1.0 if k % 2 == 0 else pinch),
            cy + math.sin(k * math.pi / 4.0 - math.pi / 2.0) * ry * (1.0 if k % 2 == 0 else pinch),
        )
        for k in range(8)
    ]
    draw.polygon(pts, fill=fill)
    if outline is not None and width > 0:
        draw.line(pts + [pts[0]], fill=outline, width=width, joint="curve")


def _stage_to_desk(x: float, y: float, ss: float = 2.0) -> Tuple[float, float]:
    return (((x - DESK_DRAW_X) / DESK_DRAW_W) * DESK_W * ss, ((y - DESK_DRAW_Y) / DESK_DRAW_H) * DESK_H * ss)


def _lerp_quad_pt(tl, tr, br, bl, u: float, v: float) -> Tuple[float, float]:
    tx, ty = tl[0] + (tr[0] - tl[0]) * u, tl[1] + (tr[1] - tl[1]) * u
    bx, by = bl[0] + (br[0] - bl[0]) * u, bl[1] + (br[1] - bl[1]) * u
    return (tx + (bx - tx) * v, ty + (by - ty) * v)


def _build_desk_variant(dark: bool) -> np.ndarray:
    """2x-supersampled wide flat-perspective cel-shaded desk matching existing anime border & apron."""
    import math
    from PIL import ImageDraw, ImageFilter

    ss = 2
    cw, ch = DESK_W * ss, DESK_H * ss
    im = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)

    if dark:
        ink = (26, 22, 46, 255)
        top_hi, top_lo = (72, 76, 114), (56, 60, 94)
        rim_top, rim_front = (64, 68, 106, 255), (48, 52, 86, 255)
        gold_hi, gold_lo, gold_ink = (212, 178, 116, 255), (164, 132, 78, 255), (54, 42, 44, 255)
        apron_top, apron_bot, apron_line = (42, 45, 76), (29, 32, 58), (176, 146, 94, 200)
        star_fill = (212, 182, 124, 235)
        mat_hi, mat_lo = (48, 51, 84), (39, 41, 70)
        mat_border, mat_stitch, mat_shadow = (102, 100, 152, 230), (146, 138, 198, 115), (16, 18, 34, 88)
    else:
        ink = (70, 56, 98, 255)
        top_hi, top_lo = (247, 245, 255), (232, 227, 249)
        rim_top, rim_front = (210, 201, 236, 255), (186, 176, 222, 255)
        gold_hi, gold_lo, gold_ink = (242, 214, 162, 255), (210, 176, 118, 255), (128, 98, 76, 255)
        apron_top, apron_bot, apron_line = (66, 68, 114), (48, 50, 88), (218, 188, 132, 215)
        star_fill = (240, 210, 154, 250)
        mat_hi, mat_lo = (224, 216, 246), (206, 196, 236)
        mat_border, mat_stitch, mat_shadow = (158, 144, 206, 235), (250, 247, 255, 165), (98, 84, 146, 48)

    tl = _stage_to_desk(*DESK_TOP_TL, ss)
    tr = _stage_to_desk(*DESK_TOP_TR, ss)
    br = _stage_to_desk(*DESK_TOP_BR, ss)
    bl = _stage_to_desk(*DESK_TOP_BL, ss)

    def _rounded_trap(t_l, t_r, b_r, b_l, r_px: float, segs: int = 10):
        out = []
        for cur, prv, nxt in ((t_l, b_l, t_r), (t_r, t_l, b_r), (b_r, t_r, b_l), (b_l, b_r, t_l)):
            vp, vn = (prv[0] - cur[0], prv[1] - cur[1]), (nxt[0] - cur[0], nxt[1] - cur[1])
            lp, ln = max(1e-3, math.hypot(*vp)), max(1e-3, math.hypot(*vn))
            rp, rn = min(r_px, lp * 0.25), min(r_px, ln * 0.25)
            p1 = (cur[0] + vp[0] / lp * rp, cur[1] + vp[1] / lp * rp)
            p2 = (cur[0] + vn[0] / ln * rn, cur[1] + vn[1] / ln * rn)
            for s in range(segs + 1):
                t = s / segs
                u = 1.0 - t
                out.append((u * u * p1[0] + 2 * u * t * cur[0] + t * t * p2[0], u * u * p1[1] + 2 * u * t * cur[1] + t * t * p2[1]))
        return out

    ap_y0, ap_y1 = br[1] + 20 * ss, br[1] + 54 * ss
    ap_l0, ap_r0 = bl[0] + 18 * ss, br[0] - 18 * ss
    ap_poly = [
        (ap_l0, ap_y0), (ap_r0, ap_y0), (ap_r0 - 20 * ss, ap_y1), (ap_r0 - 44 * ss, ap_y1),
        (ap_r0 - 48 * ss, ap_y1 - 4 * ss), (ap_l0 + 48 * ss, ap_y1 - 4 * ss),
        (ap_l0 + 44 * ss, ap_y1), (ap_l0 + 20 * ss, ap_y1),
    ]
    ap_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(ap_mask).polygon(ap_poly, fill=255)
    ap_arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    y_idx = np.arange(ch, dtype=np.float32)
    gt = np.clip((y_idx - ap_y0) / max(1.0, ap_y1 - ap_y0), 0.0, 1.0)[:, None]
    for ci in range(3):
        ap_arr[:, :, ci] = np.clip(apron_top[ci] * (1.0 - gt) + apron_bot[ci] * gt, 0, 255).astype(np.uint8)
    ap_arr[:, :, 3] = 255
    im.paste(Image.fromarray(ap_arr, "RGBA"), (0, 0), ap_mask)
    draw.line(ap_poly + [ap_poly[0]], fill=ink, width=4, joint="curve")

    in_ap = [(ap_l0 + 42 * ss, ap_y0 + 10 * ss), (ap_r0 - 42 * ss, ap_y0 + 10 * ss), (ap_r0 - 52 * ss, ap_y1 - 8 * ss), (ap_l0 + 52 * ss, ap_y1 - 8 * ss)]
    draw.line(in_ap + [in_ap[0]], fill=apron_line, width=3, joint="curve")
    star_cy = ap_y0 + 20 * ss
    for sx, sr_x, sr_y, dy_s in (
        (ap_l0 + 68 * ss, 7, 8, 0), (ap_l0 + 92 * ss, 4, 4.5, -3), (ap_l0 + 108 * ss, 3.5, 4, 3),
        (ap_r0 - 68 * ss, 7, 8, 0), (ap_r0 - 92 * ss, 4, 4.5, -3), (ap_r0 - 108 * ss, 3.5, 4, 3),
    ):
        _draw_four_point_star(draw, sx, star_cy + dy_s * ss, sr_x * ss, sr_y * ss, star_fill)

    outer_pts = _rounded_trap(tl, tr, br, bl, 34 * ss)
    gold_lip_pts = [(p[0], p[1] + 22 * ss) for p in outer_pts]
    lav_lip_pts = [(p[0], p[1] + 13 * ss) for p in outer_pts]
    draw.polygon(gold_lip_pts, fill=gold_lo, outline=ink)
    draw.line(gold_lip_pts + [gold_lip_pts[0]], fill=ink, width=4, joint="curve")
    draw.polygon(lav_lip_pts, fill=rim_front)
    draw.rectangle([bl[0] + 18 * ss, br[1] + 13 * ss, br[0] - 18 * ss, br[1] + 18 * ss], fill=gold_hi)
    draw.line(lav_lip_pts + [lav_lip_pts[0]], fill=ink, width=3, joint="curve")

    top_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(top_mask).polygon(outer_pts, fill=255)
    top_arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    gt_top = np.clip((y_idx - tl[1]) / max(1.0, bl[1] - tl[1]), 0.0, 1.0)[:, None]
    for ci in range(3):
        top_arr[:, :, ci] = np.clip(top_hi[ci] * (1.0 - gt_top) + top_lo[ci] * gt_top, 0, 255).astype(np.uint8)
    top_arr[:, :, 3] = 255
    im.paste(Image.fromarray(top_arr, "RGBA"), (0, 0), top_mask)
    bevel_pts = _rounded_trap((tl[0] + 8 * ss, tl[1] + 5 * ss), (tr[0] - 8 * ss, tr[1] + 5 * ss), (br[0] - 10 * ss, br[1] - 6 * ss), (bl[0] + 10 * ss, bl[1] - 6 * ss), 28 * ss)
    draw.line(outer_pts + [outer_pts[0]], fill=ink, width=5, joint="curve")

    gtl, gtr = _lerp_quad_pt(tl, tr, br, bl, 0.026, 0.048), _lerp_quad_pt(tl, tr, br, bl, 0.974, 0.048)
    gbr, gbl = _lerp_quad_pt(tl, tr, br, bl, 0.974, 0.946), _lerp_quad_pt(tl, tr, br, bl, 0.026, 0.946)
    notch = 26 * ss
    frame_pts = []
    for cur, prv, nxt in ((gtl, gbl, gtr), (gtr, gtl, gbr), (gbr, gtr, gbl), (gbl, gbr, gtl)):
        vp, vn = (prv[0] - cur[0], prv[1] - cur[1]), (nxt[0] - cur[0], nxt[1] - cur[1])
        lp, ln = max(1e-3, math.hypot(*vp)), max(1e-3, math.hypot(*vn))
        p1 = (cur[0] + vp[0] / lp * notch * 1.15, cur[1] + vp[1] / lp * notch * 0.72)
        p2 = (cur[0] + vn[0] / ln * notch * 1.15, cur[1] + vn[1] / ln * notch * 0.72)
        mid_in = (cur[0] + (vp[0] / lp + vn[0] / ln) * notch * 0.56, cur[1] + (vp[1] / lp + vn[1] / ln) * notch * 0.36)
        for s in range(11):
            t = s / 10.0
            u = 1.0 - t
            frame_pts.append((u * u * p1[0] + 2 * u * t * mid_in[0] + t * t * p2[0], u * u * p1[1] + 2 * u * t * mid_in[1] + t * t * p2[1]))
    draw.line(frame_pts + [frame_pts[0]], fill=gold_ink, width=9, joint="curve")
    draw.line(frame_pts + [frame_pts[0]], fill=gold_hi, width=5, joint="curve")
    draw.line(bevel_pts + [bevel_pts[0]], fill=rim_top, width=3, joint="curve")
    for u_s, v_s, rx_s, ry_s in ((0.019, 0.072, 8.5, 5.5), (0.981, 0.072, 8.5, 5.5), (0.981, 0.916, 9.5, 6), (0.019, 0.916, 9.5, 6)):
        sx, sy = _lerp_quad_pt(tl, tr, br, bl, u_s, v_s)
        _draw_four_point_star(draw, sx, sy, rx_s * ss, ry_s * ss, gold_hi, gold_ink, 2)

    p_tl, p_tr, p_br, p_bl = [_stage_to_desk(px, py, ss) for px, py in DESK_PAD_QUAD]
    mat_pts = _rounded_trap(p_tl, p_tr, p_br, p_bl, 14 * ss)
    sh_layer = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    ImageDraw.Draw(sh_layer).polygon([(p[0], p[1] + 4 * ss) for p in mat_pts], fill=mat_shadow)
    im = Image.alpha_composite(im, sh_layer.filter(ImageFilter.GaussianBlur(radius=3 * ss)))
    mat_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(mat_mask).polygon(mat_pts, fill=255)
    mat_arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    gm = np.clip((y_idx - p_tl[1]) / max(1.0, p_bl[1] - p_tl[1]), 0.0, 1.0)[:, None]
    for ci in range(3):
        mat_arr[:, :, ci] = np.clip(mat_hi[ci] * (1.0 - gm) + mat_lo[ci] * gm, 0, 255).astype(np.uint8)
    mat_arr[:, :, 3] = 255
    im.paste(Image.fromarray(mat_arr, "RGBA"), (0, 0), mat_mask)
    draw = ImageDraw.Draw(im)
    draw.line(mat_pts + [mat_pts[0]], fill=mat_border, width=4, joint="curve")
    st_pts = _rounded_trap(
        _lerp_quad_pt(p_tl, p_tr, p_br, p_bl, 0.008, 0.042), _lerp_quad_pt(p_tl, p_tr, p_br, p_bl, 0.992, 0.042),
        _lerp_quad_pt(p_tl, p_tr, p_br, p_bl, 0.992, 0.958), _lerp_quad_pt(p_tl, p_tr, p_br, p_bl, 0.008, 0.958),
        10 * ss,
    )
    for i in range(0, len(st_pts), 2):
        draw.line([st_pts[i], st_pts[(i + 1) % len(st_pts)]], fill=mat_stitch, width=2)
    mx_s, my_s = _lerp_quad_pt(p_tl, p_tr, p_br, p_bl, 0.972, 0.87)
    _draw_four_point_star(draw, mx_s, my_s, 6 * ss, 4.5 * ss, star_fill)
    return np.array(im.resize((DESK_W, DESK_H), Image.Resampling.LANCZOS), dtype=np.uint8)


def _build_full104_keyboard_1024(keys104: List[List[Any]]) -> np.ndarray:
    """2x-supersampled dreamy anime 104-key full-size mechanical keyboard homography-warped to DESK_KB_QUAD."""
    from PIL import ImageDraw, ImageFilter, ImageFont

    dreamy_src = DEFAULT_SOURCES_DIR / "props" / "dreamy_104_kb.png"
    if dreamy_src.exists():
        rgba = np.array(Image.open(dreamy_src).convert("RGBA"), dtype=np.uint8)
        ch, cw = rgba.shape[:2]
        # Plate inner corners measured on dreamy_104_kb.png (1263x376 tight bezel crop; ANSI 104 grid verified <0.5px drift)
        ix0, ix1, iy0, iy1 = 18.0, float(cw) - 21.0, 20.0, float(ch) - 21.0
        ss = 2
        src_pts = np.array([[ix0, iy0], [ix1, iy0], [ix1, iy1], [ix0, iy1]], dtype=np.float32)
        dst_pts = np.array([[x * ss, y * ss] for x, y in DESK_KB_QUAD], dtype=np.float32)
        H_mat = cv2.getPerspectiveTransform(src_pts, dst_pts)
        warped_2x = cv2.warpPerspective(
            rgba, H_mat, (W * ss, H * ss),
            flags=cv2.INTER_LANCZOS4,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0, 0, 0, 0),
        )
        bezel_pts = np.array([[[0.0, 0.0], [cw - 1.0, 0.0], [cw - 1.0, ch - 1.0], [0.0, ch - 1.0]]], dtype=np.float32)
        ctl, ctr, cbr, cbl = cv2.perspectiveTransform(bezel_pts, H_mat)[0]
        base_2x = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
        sh_2x = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
        ImageDraw.Draw(sh_2x).polygon(
            [(ctl[0] - 2, ctl[1] + 20), (ctr[0] + 2, ctr[1] + 20), (cbr[0] + 6, cbr[1] + 30), (cbl[0] - 6, cbl[1] + 30)],
            fill=(96, 78, 146, 72),
        )
        base_2x = Image.alpha_composite(base_2x, sh_2x.filter(ImageFilter.GaussianBlur(radius=7)))
        bd = ImageDraw.Draw(base_2x)
        ink = (128, 112, 168, 255)
        lip_h = 15
        side_poly = [
            (cbl[0] + 5, cbl[1] - 10), (cbr[0] - 5, cbr[1] - 10),
            (cbr[0] - 5, cbr[1] + lip_h - 6), (cbr[0] - 15, cbr[1] + lip_h),
            (cbl[0] + 15, cbl[1] + lip_h), (cbl[0] + 5, cbl[1] + lip_h - 6),
        ]
        bd.polygon(side_poly, fill=(214, 206, 238, 255))
        bd.line(side_poly + [side_poly[0]], fill=ink, width=3, joint="curve")
        bd.line([(cbl[0] + 14, cbl[1] + 4), (cbr[0] - 14, cbr[1] + 4)], fill=(244, 240, 255, 235), width=3)
        return np.array(
            Image.alpha_composite(base_2x, Image.fromarray(warped_2x, "RGBA")).resize((W, H), Image.Resampling.LANCZOS),
            dtype=np.uint8,
        )

    u_px_w, u_px_h = 56.0, 38.0
    plate_w, plate_h = int(round(TOTAL_U_W * u_px_w)), int(round(TOTAL_U_H * u_px_h))
    pad_l, pad_r, pad_t, pad_b = 26, 26, 20, 22
    fw, fh = plate_w + pad_l + pad_r, plate_h + pad_t + pad_b

    flat = Image.new("RGBA", (fw, fh), (0, 0, 0, 0))
    d = ImageDraw.Draw(flat)
    ink = (68, 52, 98, 255)
    ch_arr = np.zeros((fh, fw, 4), dtype=np.uint8)
    gy = np.linspace(0.0, 1.0, fh, dtype=np.float32)[:, None]
    for ci in range(3):
        ch_arr[:, :, ci] = np.clip((252, 250, 255)[ci] * (1.0 - gy) + (232, 226, 248)[ci] * gy, 0, 255).astype(np.uint8)
    ch_arr[:, :, 3] = 255
    ch_mask = Image.new("L", (fw, fh), 0)
    ImageDraw.Draw(ch_mask).rounded_rectangle([2, 2, fw - 3, fh - 3], radius=18, fill=255)
    flat.paste(Image.fromarray(ch_arr, "RGBA"), (0, 0), ch_mask)
    d.rounded_rectangle([2, 2, fw - 3, fh - 3], radius=18, outline=ink, width=4)
    d.rounded_rectangle([pad_l - 8, pad_t - 7, pad_l + plate_w + 8, pad_t + plate_h + 7], radius=10, fill=(198, 190, 226, 255), outline=(176, 166, 212, 255), width=3)
    d.line([pad_l, pad_t + int(1.22 * u_px_h), pad_l + plate_w, pad_t + int(1.22 * u_px_h)], fill=(182, 173, 214, 220), width=2)
    for li, lx in enumerate((pad_l + int(19.6 * u_px_w), pad_l + int(20.6 * u_px_w), pad_l + int(21.6 * u_px_w))):
        d.ellipse([lx - 4, pad_t + int(0.45 * u_px_h) - 4, lx + 4, pad_t + int(0.45 * u_px_h) + 4], fill=(147, 197, 253, 255) if li == 0 else (214, 206, 238, 255), outline=ink, width=1)
    _draw_four_point_star(d, pad_l + int(18.85 * u_px_w), pad_t + int(0.46 * u_px_h), 7.5, 6.5, (238, 208, 148, 255), (146, 114, 80, 255), 1)

    pal = {
        "alpha":  ((255, 253, 255, 255), (240, 236, 250, 255), (200, 192, 228, 255), (96, 80, 134, 235)),
        "num":    ((253, 251, 255, 255), (236, 231, 249, 255), (194, 185, 226, 255), (92, 76, 130, 235)),
        "mod":    ((214, 206, 240, 255), (190, 178, 226, 255), (150, 136, 196, 255), (70, 54, 108, 245)),
        "fn":     ((232, 226, 248, 255), (210, 201, 238, 255), (168, 156, 208, 255), (78, 62, 118, 240)),
        "nav":    ((224, 214, 246, 255), (200, 188, 234, 255), (158, 144, 204, 255), (74, 58, 114, 240)),
        "accent": ((196, 224, 252, 255), (156, 196, 242, 255), (118, 154, 208, 255), (56, 70, 120, 250)),
    }
    try:
        font_sm = ImageFont.truetype(r"C:\Windows\Fonts\segoeuib.ttf", 14)
        font_xs = ImageFont.truetype(r"C:\Windows\Fonts\segoeuib.ttf", 11)
    except Exception:
        font_sm = font_xs = ImageFont.load_default()

    for (u0, v0, uw, vh, code, label, _side, group) in keys104:
        x0, y0 = pad_l + u0 * plate_w + 1.5, pad_t + v0 * plate_h + 1.2
        x1, y1 = pad_l + (u0 + uw) * plate_w - 1.5, pad_t + (v0 + vh) * plate_h - 1.2
        top_c, mid_c, skirt_c, txt_c = pal.get(group, pal["alpha"])
        if code == "Escape":
            top_c, mid_c, skirt_c, txt_c = (182, 222, 252, 255), (138, 190, 242, 255), (104, 148, 204, 255), (46, 58, 108, 255)
        elif code == "NumpadEnter":
            top_c, mid_c, skirt_c, txt_c = (212, 196, 246, 255), (182, 160, 228, 255), (142, 122, 188, 255), (66, 48, 106, 255)
        d.rounded_rectangle([x0, y0 + 3, x1, y1 + 1], radius=6, fill=skirt_c, outline=ink, width=2)
        d.rounded_rectangle([x0 + 1, y0, x1 - 1, y1 - 5], radius=5, fill=mid_c, outline=ink, width=2)
        d.rounded_rectangle([x0 + 4, y0 + 2, x1 - 4, y1 - 10], radius=3, fill=top_c)
        if code == "Space":
            cx_sp, cy_sp = (x0 + x1) * 0.5, (y0 + y1 - 8) * 0.5
            d.rounded_rectangle([cx_sp - 42, cy_sp - 2, cx_sp + 42, cy_sp + 2], radius=2, fill=(186, 174, 226, 220))
        elif label in ("UP", "DN", "LT", "RT"):
            cx_a, cy_a, r_a = (x0 + x1) * 0.5, (y0 + y1 - 8) * 0.5, 6.0
            tri = {
                "UP": [(cx_a, cy_a - r_a), (cx_a - r_a, cy_a + r_a * 0.8), (cx_a + r_a, cy_a + r_a * 0.8)],
                "DN": [(cx_a, cy_a + r_a), (cx_a - r_a, cy_a - r_a * 0.8), (cx_a + r_a, cy_a - r_a * 0.8)],
                "LT": [(cx_a - r_a, cy_a), (cx_a + r_a * 0.8, cy_a - r_a), (cx_a + r_a * 0.8, cy_a + r_a)],
                "RT": [(cx_a + r_a, cy_a), (cx_a - r_a * 0.8, cy_a - r_a), (cx_a - r_a * 0.8, cy_a + r_a)],
            }[label]
            d.polygon(tri, fill=txt_c)
        elif label:
            uf = font_xs if len(label) >= 3 else font_sm
            bb = d.textbbox((0, 0), label, font=uf)
            d.text(((x0 + x1 - (bb[2] - bb[0])) * 0.5 - bb[0], (y0 + y1 - 8 - (bb[3] - bb[1])) * 0.5 - bb[1]), label, font=uf, fill=txt_c)

    ss = 2
    src_pts = np.array([[pad_l, pad_t], [pad_l + plate_w, pad_t], [pad_l + plate_w, pad_t + plate_h], [pad_l, pad_t + plate_h]], dtype=np.float32)
    dst_pts = np.array([[x * ss, y * ss] for x, y in DESK_KB_QUAD], dtype=np.float32)
    H_mat = cv2.getPerspectiveTransform(src_pts, dst_pts)
    warped_2x = cv2.warpPerspective(np.array(flat, dtype=np.uint8), H_mat, (W * ss, H * ss), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
    ctl, ctr, cbr, cbl = cv2.perspectiveTransform(np.array([[[2, 2], [fw - 3, 2], [fw - 3, fh - 3], [2, fh - 3]]], dtype=np.float32), H_mat)[0]

    base_2x = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    sh_2x = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    ImageDraw.Draw(sh_2x).polygon([(ctl[0] - 2, ctl[1] + 22), (ctr[0] + 2, ctr[1] + 22), (cbr[0] + 4, cbr[1] + 34), (cbl[0] - 4, cbl[1] + 34)], fill=(68, 56, 114, 92))
    base_2x = Image.alpha_composite(base_2x, sh_2x.filter(ImageFilter.GaussianBlur(radius=6)))
    bd = ImageDraw.Draw(base_2x)
    lip_h = 18
    side_poly = [(cbl[0] + 6, cbl[1] - 10), (cbr[0] - 6, cbr[1] - 10), (cbr[0] - 6, cbr[1] + lip_h - 6), (cbr[0] - 16, cbr[1] + lip_h), (cbl[0] + 16, cbl[1] + lip_h), (cbl[0] + 6, cbl[1] + lip_h - 6)]
    bd.polygon(side_poly, fill=(196, 186, 226, 255), outline=ink)
    bd.line(side_poly + [side_poly[0]], fill=ink, width=4, joint="curve")
    bd.line([(cbl[0] + 14, cbl[1] + 4), (cbr[0] - 14, cbr[1] + 4)], fill=(242, 236, 255, 255), width=3)
    return np.array(Image.alpha_composite(base_2x, Image.fromarray(warped_2x, "RGBA")).resize((W, H), Image.Resampling.LANCZOS), dtype=np.uint8)


def _catmull_rom_chain(pts: List[Tuple[float, float]], samples_per_seg: int = 10) -> List[Tuple[float, float]]:
    if len(pts) < 2:
        return pts
    ext = [pts[0]] + pts + [pts[-1]]
    out: List[Tuple[float, float]] = []
    for i in range(1, len(ext) - 2):
        p0, p1, p2, p3 = ext[i - 1], ext[i], ext[i + 1], ext[i + 2]
        for s in range(samples_per_seg):
            t = s / float(samples_per_seg)
            t2, t3 = t * t, t * t * t
            x = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
            y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
            out.append((x, y))
    out.append(pts[-1])
    return out


def _build_clean_chair_back_1024(master_bgr: np.ndarray) -> np.ndarray:
    """2x-supersampled spotless diamond-quilted gaming chair + authentic lowered/tucked armrests."""
    import math
    from PIL import ImageDraw

    # Always source the clean dark-slate armrest pad from v6-adult master when available (identical shared chair!).
    adult_master_path = DEFAULT_SOURCES_DIR / "v6-adult" / "master_idle.png"
    arm_src_bgr = load_1024_bgr(adult_master_path) if adult_master_path.exists() else master_bgr
    master_rgb = cv2.cvtColor(arm_src_bgr, cv2.COLOR_BGR2RGB)
    ss = 2
    cw, ch = W * ss, H * ss
    im = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    chair_cx = 496.0 * ss

    outer_l_smooth = _catmull_rom_chain([
        (496.0, 92.0), (444.0, 95.0), (402.0, 109.0), (376.0, 142.0),
        (356.0, 200.0), (320.0, 258.0), (264.0, 310.0), (242.0, 358.0),
        (246.0, 408.0), (264.0, 468.0), (271.0, 535.0), (268.0, 610.0),
        (270.0, 678.0), (278.0, 728.0),
    ], 10)

    def _offset_inward(chain: List[Tuple[float, float]], is_left: bool):
        gold_pts, navy_pts = [], []
        for px, py in chain:
            if py < 238.0:
                w_b = w_g = 0.0
            else:
                tw = min(1.0, (py - 238.0) / 68.0)
                tw = tw * tw * (3.0 - 2.0 * tw)
                w_b, w_g = 31.0 * tw, 8.5 * tw
            sgn = 1.0 if is_left else -1.0
            extra = 3.0 * math.exp(-((py - 365.0) / 65.0) ** 2)
            gold_pts.append((px + sgn * (w_b + extra), py))
            navy_pts.append((px + sgn * (w_b + extra + w_g), py))
        return gold_pts, navy_pts

    outer_r_smooth = [(992.0 - px, py) for px, py in reversed(outer_l_smooth)]
    gold_l, navy_l = _offset_inward(outer_l_smooth, True)
    gold_r = [(992.0 - px, py) for px, py in reversed(gold_l)]
    navy_r = [(992.0 - px, py) for px, py in reversed(navy_l)]
    outer_poly = [(px * ss, py * ss) for px, py in (outer_l_smooth + outer_r_smooth)]
    bolster_poly = [(px * ss, py * ss) for px, py in (gold_l + gold_r)]
    navy_poly = [(px * ss, py * ss) for px, py in (navy_l + navy_r)]

    # Extract clean left armrest strictly keeping entire solid dark-slate pad + support post (zero scuff holes!)
    sub = master_rgb[620:736, 144:266].copy()
    hsv_a = cv2.cvtColor(sub, cv2.COLOR_RGB2HSV)
    hy_a, hx_a = np.mgrid[0:sub.shape[0], 0:sub.shape[1]]
    bg_a = (sub.min(axis=2) >= 232) & (hsv_a[:, :, 1] <= 24)
    # Exclude ONLY outer pink/lavender hair wisp at top-right (hy < 36) and lower-right dress ribbon (hy >= 72)
    hair_a = (hy_a < 36) & (hsv_a[:, :, 0] >= 120) & (hsv_a[:, :, 0] <= 178) & (hsv_a[:, :, 1] >= 48) & (hsv_a[:, :, 2] >= 145)
    rib_a = (hy_a >= 72) & (hsv_a[:, :, 0] >= 115) & (hsv_a[:, :, 0] <= 155) & (hsv_a[:, :, 1] >= 90) & (sub[:, :, 2] > sub[:, :, 0] + 32)
    fg_a = (~bg_a & ~hair_a & ~rib_a).astype(np.uint8)
    fg_a[(hy_a >= 72) & ((hx_a >= 92) | (hy_a >= 78 + (108 - hx_a) * 0.65)) & (hsv_a[:, :, 0] >= 112) & (hsv_a[:, :, 1] >= 75)] = 0
    fg_a[:16, :] = 0
    na, la, sa, _ = cv2.connectedComponentsWithStats(fg_a, 8)
    keep_a = (la == (1 + int(np.argmax([sa[i, cv2.CC_STAT_AREA] for i in range(1, na)])))).astype(np.uint8) if na > 1 else fg_a
    # Fill ALL enclosed interior holes so pad specular highlight stays 100% solid opaque!
    inv_a = 1 - keep_a
    cv2.floodFill(inv_a, np.zeros((inv_a.shape[0] + 2, inv_a.shape[1] + 2), dtype=np.uint8), (0, 0), 2)
    keep_a = (inv_a != 2) | (keep_a > 0)
    # Tightly defringe & decontaminate against #FFFFFF so dark backdrops (#0e1120) show ZERO pale 1px halo!
    keep_u8 = (keep_a > 0).astype(np.uint8)
    dist_in = cv2.distanceTransform(keep_u8, cv2.DIST_L2, 3)
    arm_alpha_f = np.clip((dist_in - 0.55) / 0.85, 0.0, 1.0) * 255.0
    arm_rgb_f = sub.astype(np.float32)
    # Pull bright outer fringe pixels toward nearest solid dark-slate interior RGB
    solid_in = dist_in >= 2.2
    if np.any(solid_in):
        _, lbl_in = cv2.distanceTransformWithLabels((~solid_in).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
        sy_in, sx_in = np.where(solid_in)
        n_idx = np.clip(lbl_in.astype(np.int64) - 1, 0, len(sy_in) - 1)
        near_rgb = arm_rgb_f[sy_in[n_idx], sx_in[n_idx]]
        rim_pale = (dist_in > 0.0) & (dist_in < 2.2) & (arm_rgb_f.mean(axis=2) > near_rgb.mean(axis=2) + 22.0)
        arm_rgb_f[rim_pale] = near_rgb[rim_pale]
    arm_l_rgba = np.dstack([np.clip(np.round(arm_rgb_f), 0, 255).astype(np.uint8), np.clip(np.round(arm_alpha_f), 0, 255).astype(np.uint8)])
    arm_l_rgba = apply_edge_color_bleed(arm_l_rgba, radius=6, fringe_clean=True)
    arm_2x = Image.fromarray(arm_l_rgba, "RGBA").resize((arm_l_rgba.shape[1] * ss, arm_l_rgba.shape[0] * ss), Image.Resampling.LANCZOS)
    ax_l, ay_l = int(146 * ss), int(622 * ss)
    d_arm = ImageDraw.Draw(im)
    d_arm.rounded_rectangle([208 * ss, 690 * ss, 240 * ss, 736 * ss], radius=6, fill=(44, 46, 78, 255), outline=(28, 22, 48, 255), width=3)
    im.alpha_composite(arm_2x, (ax_l, ay_l))
    arm_r_2x = arm_2x.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    d_arm.rounded_rectangle([992 * ss - 240 * ss, 690 * ss, 992 * ss - 208 * ss, 736 * ss], radius=6, fill=(44, 46, 78, 255), outline=(28, 22, 48, 255), width=3)
    im.alpha_composite(arm_r_2x, (int(992 * ss - ax_l - arm_r_2x.width), ay_l))

    yy_i = np.arange(ch, dtype=np.float32)[:, None]
    xx_i = np.arange(cw, dtype=np.float32)[None, :]
    vy = np.clip((yy_i - 220 * ss) / (510 * ss), 0.0, 1.0)
    hx = np.clip(np.abs(xx_i - chair_cx) / (260 * ss), 0.0, 1.0)

    outer_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(outer_mask).polygon(outer_poly, fill=255)
    bol_arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    hl_b = (1.0 - np.abs(hx - 0.88) * 3.0).clip(0.0, 1.0)
    bol_arr[:, :, 0] = np.clip(248 - 30 * vy + 10 * hl_b, 198, 255).astype(np.uint8)
    bol_arr[:, :, 1] = np.clip(246 - 30 * vy + 10 * hl_b, 196, 255).astype(np.uint8)
    bol_arr[:, :, 2] = np.clip(255 - 20 * vy, 220, 255).astype(np.uint8)
    bol_arr[:, :, 3] = 255
    im.paste(Image.fromarray(bol_arr, "RGBA"), (0, 0), outer_mask)

    gold_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(gold_mask).polygon(bolster_poly, fill=255)
    gold_arr = np.zeros((ch, cw, 4), dtype=np.uint8)
    gold_arr[:, :, 0] = np.clip(238 - 36 * vy, 178, 248).astype(np.uint8)
    gold_arr[:, :, 1] = np.clip(212 - 38 * vy, 152, 228).astype(np.uint8)
    gold_arr[:, :, 2] = np.clip(166 - 36 * vy, 114, 182).astype(np.uint8)
    gold_arr[:, :, 3] = 255
    im.paste(Image.fromarray(gold_arr, "RGBA"), (0, 0), gold_mask)

    navy_mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(navy_mask).polygon(navy_poly, fill=255)
    pitch = 58.0
    fu = np.abs((xx_i - chair_cx + yy_i) / pitch - np.round((xx_i - chair_cx + yy_i) / pitch)) * 2.0
    fv = np.abs((yy_i - (xx_i - chair_cx)) / pitch - np.round((yy_i - (xx_i - chair_cx)) / pitch)) * 2.0
    d_edge = np.minimum(fu, fv)
    puff = np.clip(d_edge / 0.28, 0.0, 1.0) ** 0.55
    stitch = np.exp(-((d_edge / 0.065) ** 2))
    hl_top = np.exp(-(((d_edge - 0.10) / 0.07) ** 2)) * 0.4
    quilt_vis = np.clip((yy_i - 165 * ss) / (95 * ss), 0.15, 1.0)
    v_grad = np.clip((yy_i - 92 * ss) / (630 * ss), 0.0, 1.0)
    h_vign = np.clip(np.abs(xx_i - chair_cx) / (205 * ss), 0.0, 1.0) ** 1.6
    shade = ((0.86 + 0.18 * puff + 0.10 * hl_top - 0.34 * stitch) * quilt_vis + (1.0 - quilt_vis)) * (1.08 - 0.24 * v_grad) * (1.0 - 0.18 * h_vign)
    navy_arr = np.dstack([
        np.clip(56.0 * shade + 6.0 * (1.0 - v_grad), 24, 92),
        np.clip(58.0 * shade + 6.0 * (1.0 - v_grad), 26, 96),
        np.clip(102.0 * shade + 10.0 * (1.0 - v_grad), 50, 148),
        np.full((ch, cw), 255.0),
    ]).astype(np.uint8)
    im.paste(Image.fromarray(navy_arr, "RGBA"), (0, 0), navy_mask)

    draw = ImageDraw.Draw(im)
    ink_chair = (36, 30, 62, 255)
    draw.line([(px * ss, py * ss) for px, py in gold_l if py >= 242], fill=(134, 108, 76, 255), width=3, joint="curve")
    draw.line([(px * ss, py * ss) for px, py in gold_r if py >= 242], fill=(134, 108, 76, 255), width=3, joint="curve")
    draw.line([(px * ss, py * ss) for px, py in navy_l if py >= 242], fill=ink_chair, width=4, joint="curve")
    draw.line([(px * ss, py * ss) for px, py in navy_r if py >= 242], fill=ink_chair, width=4, joint="curve")
    draw.line([(px * ss + 14 * ss, py * ss) for px, py in outer_l_smooth if 268 <= py <= 692], fill=(255, 255, 255, 200), width=9, joint="curve")
    draw.line([(px * ss - 14 * ss, py * ss) for px, py in outer_r_smooth if 268 <= py <= 692], fill=(255, 255, 255, 185), width=9, joint="curve")
    draw.line(outer_poly, fill=ink_chair, width=5, joint="curve")
    _draw_four_point_star(draw, chair_cx, 128 * ss, 8 * ss, 10 * ss, (238, 212, 162, 255))
    _draw_four_point_star(draw, chair_cx - 22 * ss, 134 * ss, 4.5 * ss, 5.5 * ss, (234, 206, 152, 235))
    _draw_four_point_star(draw, chair_cx + 22 * ss, 134 * ss, 4.5 * ss, 5.5 * ss, (234, 206, 152, 235))

    out = np.array(im.resize((W, H), Image.Resampling.LANCZOS), dtype=np.uint8)
    out[728:, :, 3] = 0
    return apply_edge_color_bleed(out, radius=6, fringe_clean=True)


def _clean_hair_back_and_tuck(
    hair_back_rgba: np.ndarray,
    master_rgba: np.ndarray,
    mid_x: float = 500.0,
) -> np.ndarray:
    """Strip dress triangles/chair splinters, tuck wispy outer tufts crisply off bolsters, and blend seamlessly behind head_base."""
    out = hair_back_rgba.copy()
    rgb = out[:, :, :3]
    a = out[:, :, 3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    rgb_i = rgb.astype(np.int16)
    yy, xx = np.mgrid[0:H, 0:W]

    # 1. Strip dark dress waist triangles (V < 146 & y>=585), gray/white chair wing splinters, right-bolster dark slivers, & gold trim
    is_dress_triangle = (yy >= 585) & (np.abs(xx - mid_x) <= 188) & (hsv[:, :, 2] < 146)
    is_chair_gray = (hsv[:, :, 1] < 48) & ((hsv[:, :, 2] > 116) | (np.abs(xx - mid_x) >= 184))
    is_bolster_sliver = (yy >= 468) & (yy <= 548) & (np.abs(xx - mid_x) >= 186) & (hsv[:, :, 1] < 54) & (hsv[:, :, 2] < 156)
    is_gold_splinter = (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 4) & (rgb_i[:, :, 0] > 105)
    is_hair_valid = (
        (a > 16)
        & (~is_dress_triangle)
        & (~is_chair_gray)
        & (~is_bolster_sliver)
        & (~is_gold_splinter)
        & (hsv[:, :, 2] >= 122)
        & (
            ((hsv[:, :, 0] >= 104) & (hsv[:, :, 0] <= 179) & (hsv[:, :, 1] >= 36))
            | ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) >= 18)
        )
    )
    hair_ink = (cv2.dilate(is_hair_valid.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (a > 16) & (hsv[:, :, 2] < 122) & (~is_dress_triangle) & (~is_bolster_sliver) & (~is_gold_splinter) & (np.abs(xx - mid_x) <= 204)
    keep_hb = is_hair_valid | hair_ink

    # 2. Extend clean pastel hair upward behind head_base (y=340..465) with smooth vertical feather (NO hard line at y=430!)
    m_rgb = master_rgba[:, :, :3]
    m_rgb_i = m_rgb.astype(np.int16)
    m_hsv = cv2.cvtColor(m_rgb, cv2.COLOR_RGB2HSV)
    m_fg = master_rgba[:, :, 3] > 20
    is_skin_m = (m_rgb_i[:, :, 0] > 195) & (m_rgb_i[:, :, 1] > 148) & (m_rgb_i[:, :, 0] > m_rgb_i[:, :, 2] + 10)
    is_m_hair = (
        m_fg
        & (~is_skin_m)
        & (yy >= 340) & (yy <= 468)
        & (np.abs(xx - mid_x) >= 62) & (np.abs(xx - mid_x) <= 198)
        & (m_hsv[:, :, 2] >= 134)
        & (
            ((m_hsv[:, :, 0] >= 106) & (m_hsv[:, :, 0] <= 176) & (m_hsv[:, :, 1] >= 40))
            | ((m_rgb_i[:, :, 2] - m_rgb_i[:, :, 0]) >= 22)
        )
    )
    m_hair_ink = (cv2.dilate(is_m_hair.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & m_fg & (yy >= 340) & (yy <= 468) & (m_hsv[:, :, 2] < 125) & (np.abs(xx - mid_x) >= 62) & (np.abs(xx - mid_x) <= 200)
    up_hair = is_m_hair | m_hair_ink
    up_v_fade = np.clip((468.0 - yy.astype(np.float32)) / 34.0, 0.0, 1.0)
    comb_rgb = rgb.copy()
    comb_a = np.where(keep_hb, a, 0).astype(np.float32)
    fill_up = up_hair & (comb_a < master_rgba[:, :, 3].astype(np.float32) * up_v_fade)
    comb_rgb[fill_up] = m_rgb[fill_up]
    comb_a[up_hair] = np.maximum(comb_a[up_hair], master_rgba[up_hair, 3].astype(np.float32) * up_v_fade[up_hair])

    # 3. Drop tiny disconnected stray wisps & detached bottom purple waist triangles (must connect above y=580!)
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats((comb_a > 20).astype(np.uint8), 8)
    for ci in range(1, n_c):
        area = int(st_c[ci, cv2.CC_STAT_AREA])
        top_y = int(st_c[ci, cv2.CC_STAT_TOP])
        if area < 300 or top_y >= 575:
            comb_a[lbl_c == ci] = 0.0

    # 4. Crisp tuck off outer white chair bolsters (tight 3px edge feather — zero foggy pink halo!)
    max_hw = np.interp(
        yy.astype(np.float32),
        [340.0, 420.0, 490.0, 560.0, 625.0, 685.0],
        [182.0, 192.0, 208.0, 214.0, 206.0, 192.0],
    )
    dx_abs = np.abs(xx.astype(np.float32) - (mid_x - 3.0))
    tuck_fade = np.clip((max_hw + 2.0 - dx_abs) / 4.0, 0.0, 1.0)
    comb_a = np.where(dx_abs > max_hw - 2.0, comb_a * tuck_fade, comb_a)
    comb_a[712:, :] = 0.0
    out_clean = np.dstack([comb_rgb, np.clip(np.round(comb_a), 0, 255).astype(np.uint8)])
    return apply_edge_color_bleed(out_clean, radius=8, fringe_clean=True)


def _clean_tail_wedge(tail_rgba: np.ndarray) -> np.ndarray:
    """Remove flat synthetic slab on tail and seamlessly curve lower fluffy fur behind the clean right bolster/armrest."""
    out = tail_rgba.copy()
    rgb = out[:, :, :3].copy()
    a = out[:, :, 3].astype(np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    # Keep real upper/mid tail cleanly above y=628 (zero flat polygonal bridge slab below y=628!)
    a = np.where(yy >= 630, 0.0, a)
    # Sample authentic lower tail cross-section around y=608..628
    band = (yy >= 608) & (yy <= 628) & (a > 120)
    bys, bxs = np.where(band)
    if len(bxs) >= 12:
        # Linear tangent from y=590..608 -> y=608..628 so curve continues seamlessly downward-left!
        b_top = (yy >= 586) & (yy <= 607) & (a > 120)
        _, txs = np.where(b_top)
        cx_bot = float(np.mean(bxs))
        cx_top = float(np.mean(txs)) if len(txs) >= 8 else cx_bot + 10.0
        hw_bot = float(np.percentile(bxs, 97) - np.percentile(bxs, 3)) * 0.5
        hw_bot = float(np.clip(hw_bot, 18.0, 32.0))
        # Sample real fur color gradient left-to-right across the tail cross-section
        col_base = np.median(rgb[bys, bxs], axis=0).astype(np.float32)
        col_hi = np.clip(col_base * 1.09, 0, 255).astype(np.float32)
        col_sh = np.clip(col_base * 0.80, 0, 255).astype(np.float32)
        # Smooth quadratic curve tucking gracefully behind lowered right bolster & armrest (ends at y=706 behind desk/armrest)
        p0 = (cx_bot, 622.0)
        p1 = (cx_bot + (cx_bot - cx_top) * 0.9, 660.0)
        p2 = (max(698.0, cx_bot - 48.0), 708.0)
        n_steps = 120
        for s in range(n_steps + 1):
            t = s / float(n_steps)
            mt = 1.0 - t
            cx_t = mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0]
            cy_t = mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1]
            ty = int(round(cy_t))
            if ty < 622 or ty >= 714:
                continue
            hw_t = hw_bot * (1.0 - 0.16 * t)
            x0_t = max(0, int(round(cx_t - hw_t - 1.5)))
            x1_t = min(W - 1, int(round(cx_t + hw_t + 1.5)))
            row_xs = np.arange(x0_t, x1_t + 1, dtype=np.float32)
            u_r = (row_xs - cx_t) / max(1.0, hw_t)
            abs_u = np.abs(u_r)
            edge_a = np.clip((1.03 - abs_u) * 8.0, 0.0, 1.0)
            # Softly tuck bottom 14px behind armrest/desk edge
            bot_a = np.clip((713.0 - ty) / 14.0, 0.0, 1.0)
            new_a = 255.0 * edge_a * bot_a
            # Subtle cel-shaded highlight on left-top edge + crisp dark-plum ink outline
            lit = np.clip(0.5 - 0.5 * u_r, 0.0, 1.0)[:, None]
            fur_col = col_sh[None, :] * (1.0 - lit) + col_hi[None, :] * lit
            fur_col = fur_col * (1.0 - 0.18 * t)
            ink_w = np.clip((abs_u - 0.87) / 0.10, 0.0, 1.0)[:, None]
            fur_col = fur_col * (1.0 - 0.68 * ink_w) + np.array([[50.0, 38.0, 88.0]]) * (0.68 * ink_w)
            blend_in = float(np.clip((ty - 622) / 10.0, 0.0, 1.0))
            dst_a = a[ty, x0_t:x1_t + 1]
            use = (new_a > dst_a) | (blend_in >= 0.75)
            mask_row = use & (new_a > 2.0)
            if np.any(mask_row):
                # Overwrite smoothly once below real cut y=628, blend across y=622..629
                w_m = blend_in if ty < 630 else 1.0
                if ty < 630:
                    w_eff = np.where(dst_a > 120, w_m, 1.0)[:, None]
                else:
                    w_eff = np.ones((len(row_xs), 1), dtype=np.float32)
                cur_rgb = rgb[ty, x0_t:x1_t + 1].astype(np.float32)
                blended = cur_rgb * (1.0 - w_eff) + fur_col * w_eff
                rgb[ty, x0_t:x1_t + 1][mask_row] = np.clip(np.round(blended[mask_row]), 0, 255).astype(np.uint8)
                a[ty, x0_t:x1_t + 1][mask_row] = np.maximum(dst_a[mask_row], new_a[mask_row])
    a[714:, :] = 0.0
    out[:, :, :3] = rgb
    out[:, :, 3] = np.clip(np.round(a), 0, 255).astype(np.uint8)
    n_t, lbl_t, st_t, _ = cv2.connectedComponentsWithStats((out[:, :, 3] > 18).astype(np.uint8), 8)
    if n_t > 2:
        best_t = 1 + int(np.argmax([st_t[i, cv2.CC_STAT_AREA] for i in range(1, n_t)]))
        out[lbl_t != best_t, 3] = 0
    return apply_edge_color_bleed(out, radius=8, fringe_clean=True)


def _clean_adult_idle_arm_wedges(arm_rgba: np.ndarray, side: str) -> np.ndarray:
    """Trim dangling diagonal dark outer sleeve tips behind hands on starry-dress idle_hand_L/R."""
    out = arm_rgba.copy()
    a = out[:, :, 3]
    rgb = out[:, :, :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    yy, xx = np.mgrid[0:H, 0:W]
    # Remove thin outer dark diagonal wedge tips right outside wrists (y>=696, low-brightness non-skin non-white!)
    is_skin = (rgb[:, :, 0].astype(np.int16) > 175) & (rgb[:, :, 0].astype(np.int16) > rgb[:, :, 2].astype(np.int16) + 8)
    is_white_cuff = (hsv[:, :, 1] < 48) & (hsv[:, :, 2] > 182)
    is_gold = (rgb[:, :, 0].astype(np.int16) > 155) & (rgb[:, :, 1].astype(np.int16) > 125) & (rgb[:, :, 0].astype(np.int16) > rgb[:, :, 2].astype(np.int16) + 12)
    if side == "L":
        wedge = (yy >= 700) & (xx <= 306) & (~is_skin) & (~is_white_cuff) & (~is_gold)
        out[wedge, 3] = 0
        # Also trim detached dark ink tips at y>=726 left of wrist x<314
        out[(yy >= 726) & (xx <= 314) & (~is_skin), 3] = 0
    else:
        wedge = (yy >= 700) & (xx >= 682) & (~is_skin) & (~is_white_cuff) & (~is_gold)
        out[wedge, 3] = 0
        out[(yy >= 726) & (xx >= 674) & (~is_skin), 3] = 0
    # Drop tiny orphaned slivers
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats((out[:, :, 3] > 16).astype(np.uint8), 8)
    if n_c > 2:
        best_c = 1 + int(np.argmax([st_c[i, cv2.CC_STAT_AREA] for i in range(1, n_c)]))
        for ci in range(1, n_c):
            if ci != best_c and int(st_c[ci, cv2.CC_STAT_AREA]) < 600:
                out[lbl_c == ci, 3] = 0
    return out


def _clean_jk_arm_and_cuff(arm_rgba: np.ndarray, master_rgba: np.ndarray, side: str) -> np.ndarray:
    """Restore intact JK double-striped navy sailor cuffs & strip skirt/chair slivers on idle_hand_L/R."""
    out = arm_rgba.copy()
    yy, xx = np.mgrid[0:H, 0:W]
    m_rgb = master_rgba[:, :, :3]
    m_hsv = cv2.cvtColor(m_rgb, cv2.COLOR_RGB2HSV)
    # Restore crisp white sailor cuff + dark navy stripes + wrist skin from master_idle right in sleeve wrist zone!
    if side == "L":
        drop_outer = (yy >= 585) & (xx < 322)
        cuff_zone = (yy >= 678) & (yy <= 769) & (xx >= 322) & (xx <= 416)
    else:
        drop_outer = (yy >= 585) & (xx > 668)
        cuff_zone = (yy >= 678) & (yy <= 769) & (xx >= 570) & (xx <= 664)
    # Strictly avoid copying white background, pale purple keyboard mat, OR dark pleated skirt next to wrists!
    is_bg_or_pad = (m_hsv[:, :, 2] >= 242) & (m_hsv[:, :, 1] <= 12)
    is_lav_pad = (yy >= 746) & (m_hsv[:, :, 0] >= 118) & (m_hsv[:, :, 0] <= 148) & (m_hsv[:, :, 1] >= 18) & (m_hsv[:, :, 1] <= 78) & (m_hsv[:, :, 2] >= 176)
    is_navy_stripe = (m_hsv[:, :, 2] < 120) & (m_rgb[:, :, 2].astype(np.int16) >= m_rgb[:, :, 0].astype(np.int16))
    restore = cuff_zone & (master_rgba[:, :, 3] > 180) & (~is_bg_or_pad) & (~is_lav_pad) & (is_navy_stripe | (yy <= 748))
    out[restore, :3] = m_rgb[restore]
    out[restore, 3] = 255
    out[drop_outer, 3] = 0
    # Strip pleated dark-navy skirt chunks trapped inside inner wrists below y=718 (leaves clean rounded hands/cuffs over desk!)
    cur_rgb = out[:, :, :3].astype(np.int16)
    cur_hsv = cv2.cvtColor(out[:, :, :3], cv2.COLOR_RGB2HSV)
    is_skin_c = (cur_rgb[:, :, 0] > 175) & (cur_rgb[:, :, 1] > 125) & (cur_rgb[:, :, 0] > cur_rgb[:, :, 2] + 6) & (cur_hsv[:, :, 1] < 130)
    if side == "L":
        skirt_in_wrist = (yy >= 716) & (xx >= 394) & (~is_skin_c)
        # Keep cuff dark ink only above y=716 or touching white cuff left of x=402
        out[skirt_in_wrist, 3] = 0
    else:
        skirt_in_wrist = (yy >= 716) & (xx <= 592) & (~is_skin_c)
        out[skirt_in_wrist, 3] = 0
    # Drop tiny specks
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats((out[:, :, 3] > 16).astype(np.uint8), 8)
    if n_c > 2:
        best_c = 1 + int(np.argmax([st_c[i, cv2.CC_STAT_AREA] for i in range(1, n_c)]))
        for ci in range(1, n_c):
            if ci != best_c and int(st_c[ci, cv2.CC_STAT_AREA]) < 800:
                out[lbl_c == ci, 3] = 0
    return out


def _restore_uncut_fingertips(arm_rgba: np.ndarray, master_rgba: np.ndarray, side: str) -> np.ndarray:
    """Restore peach-pink fingertips & tight dark ink outlines clipped below y=769 on idle hands."""
    out = arm_rgba.copy()
    rgb = master_rgba[:, :, :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    ri = rgb.astype(np.int16)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    yy, xx = np.mgrid[0:H, 0:W]
    x_win = (xx >= 306) & (xx <= 424) if side == "L" else (xx >= 566) & (xx <= 684)
    is_skin = (
        x_win & (yy >= 752) & (yy <= 796)
        & (ri[:, :, 0] > 180) & (ri[:, :, 1] > 128) & (ri[:, :, 2] > 105)
        & (ri[:, :, 0] - ri[:, :, 2] >= 12) & (ri[:, :, 0] - ri[:, :, 1] >= 8)
        & (hsv[:, :, 1] < 135)
    )
    skin_dil = cv2.dilate(is_skin.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    is_ink = x_win & (yy >= 752) & (yy <= 796) & skin_dil & (gray < 155)
    mask = is_skin | is_ink
    nc, lc, st, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    keep = np.zeros((H, W), dtype=bool)
    for i in range(1, nc):
        if int(st[i, cv2.CC_STAT_AREA]) >= 20:
            keep |= (lc == i)
    if np.any(keep):
        fa = _blur_mask(keep.astype(np.float32), 0.35)
        cur_a = out[:, :, 3].astype(np.float32) / 255.0
        add_a = np.where(keep, np.maximum(cur_a, fa), cur_a)
        use_src = keep & (fa > cur_a)
        out[use_src, :3] = rgb[use_src]
        out[:, :, 3] = np.clip(np.round(add_a * 255.0), 0, 255).astype(np.uint8)
    return out


def _extract_mouse_grab_right_arm(
    raw_bgr: np.ndarray,
    master_bgr: np.ndarray,
    target_mouse_pos: List[float],
) -> Tuple[np.ndarray, Tuple[float, float]]:
    """Extract clean viewer-RIGHT arm + hand + white mouse from pose_mouse_grab_right.png & shift mouse to target_mouse_pos."""
    aligned = align_raw_to_master(raw_bgr, master_bgr)
    rgba = extract_foreground_rgba(aligned, drop_small_islands=False)
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3].astype(np.float32)
    fg = alpha > 16.0
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    ri = rgb.astype(np.int16)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    yy, xx = np.mgrid[0:H, 0:W]

    is_skin = fg & (ri[:, :, 0] > 175) & (ri[:, :, 1] > 126) & (ri[:, :, 2] > 102) & (ri[:, :, 0] > ri[:, :, 2] + 8) & (hsv[:, :, 1] < 130)
    is_sleeve = fg & (hsv[:, :, 0] >= 110) & (hsv[:, :, 0] <= 162) & (hsv[:, :, 1] >= 72) & (hsv[:, :, 2] < 205)
    is_dark_sleeve = fg & (hsv[:, :, 0] >= 110) & (hsv[:, :, 0] <= 145) & (hsv[:, :, 1] >= 50) & (hsv[:, :, 2] < 132)
    is_gold = fg & (ri[:, :, 0] > 140) & (ri[:, :, 1] > 110) & ((ri[:, :, 0] - ri[:, :, 2]) >= 14)
    is_white_cuff = fg & (ri.min(axis=2) > 170) & (hsv[:, :, 1] < 68) & (yy < 756)
    is_not_hair = ~(
        ((hsv[:, :, 0] >= 130) & (hsv[:, :, 0] <= 170) & (hsv[:, :, 1] >= 44) & (hsv[:, :, 2] >= 152))
        | ((hsv[:, :, 0] >= 106) & (hsv[:, :, 0] <= 134) & (hsv[:, :, 1] >= 48) & (hsv[:, :, 2] >= 166) & (yy < 665))
    )

    # Exterior desk-mat flood-fill (stops at gray<155 dark ink outline so lavender mouse bevel & cuff shadow stay 100% intact)
    is_desk_lav = (
        (hsv[:, :, 0] >= 118) & (hsv[:, :, 0] <= 152)
        & (hsv[:, :, 1] >= 28) & (hsv[:, :, 1] <= 90)
        & (hsv[:, :, 2] >= 162) & (hsv[:, :, 2] <= 232)
        & (gray >= 155)
    )
    ext_lav = np.zeros((H, W), dtype=np.uint8)
    dl_u8 = is_desk_lav.astype(np.uint8)
    for sx, sy in ((840, 790), (835, 815), (710, 815), (702, 795), (825, 765), (695, 765)):
        if dl_u8[sy, sx] == 1 and ext_lav[sy, sx] == 0:
            tmp = dl_u8.copy()
            cv2.floodFill(tmp, np.zeros((H + 2, W + 2), dtype=np.uint8), (sx, sy), 2)
            ext_lav |= (tmp == 2).astype(np.uint8)
    ext_lav_bool = ext_lav > 0
    rim_above_mat = (
        (yy >= 750) & (yy <= 768) & (xx >= 778)
        & (~is_skin) & (gray < 170)
        & (cv2.dilate(ext_lav, np.ones((5, 5), np.uint8)) > 0)
        & ~((xx <= 804) & (yy >= 768))
    )

    # Mouse + hand polygon in pose_mouse_grab_right.png
    m_roi = np.zeros((H, W), dtype=np.uint8)
    m_poly = np.array([
        [702, 760], [722, 742], [768, 742], [800, 758],
        [812, 780], [810, 806], [796, 822], [768, 824],
        [738, 818], [714, 798], [704, 778],
    ], dtype=np.int32)
    cv2.fillPoly(m_roi, [m_poly], 1)

    pillar_cut = (xx >= 754) & (xx <= 795) & (yy >= 680) & (yy <= 758) & (hsv[:, :, 2] < 150) & (hsv[:, :, 1] < 120) & (~is_skin)
    sleeve_outer_x = np.interp(
        yy.astype(np.float32),
        [518, 570, 610, 648, 685, 705, 725, 738, 750],
        [662, 670, 682, 702, 732, 742, 754, 756, 756],
    )
    r_armrest = (
        ((xx >= 705) & (yy >= 640) & (yy <= 756) & (hsv[:, :, 2] < 135) & (hsv[:, :, 1] < 125) & (~is_skin))
        | ((yy >= 600) & (yy <= 754) & (xx > sleeve_outer_x) & (~is_skin) & (~is_white_cuff))
        | pillar_cut
    )
    cuff_box = (yy >= 688) & (yy <= 748) & (xx >= 680) & (xx <= 756) & fg & (~pillar_cut) & (~ext_lav_bool)

    mouse_mask = (m_roi > 0) & fg & (~ext_lav_bool) & (~rim_above_mat) & (~pillar_cut)
    mouse_mask &= ~((yy >= 752) & (yy <= 766) & (xx >= 782) & (~is_skin))
    nm, lm_c, sm_c, _ = cv2.connectedComponentsWithStats(mouse_mask.astype(np.uint8), 8)
    if nm > 1:
        bm = 1 + int(np.argmax([sm_c[i, cv2.CC_STAT_AREA] for i in range(1, nm)]))
        mouse_mask = lm_c == bm
    mh_inv = (1 - mouse_mask.astype(np.uint8)).astype(np.uint8)
    cv2.floodFill(mh_inv, np.zeros((H + 2, W + 2), dtype=np.uint8), (0, 0), 2)
    mouse_mask = ((mh_inv != 2) | mouse_mask) & (~ext_lav_bool) & (~pillar_cut) & (~rim_above_mat)

    r_roi = np.zeros((H, W), dtype=np.uint8)
    r_poly = np.array([
        [604, 518], [662, 518], [674, 575], [692, 635],
        [726, 682], [776, 718], [824, 742], [822, 830],
        [682, 830], [656, 760], [634, 715], [608, 665], [600, 600],
    ], dtype=np.int32)
    cv2.fillPoly(r_roi, [r_poly], 1)

    r_core = (
        ((r_roi > 0) & fg & is_not_hair & (~r_armrest) & (~ext_lav_bool) & (~rim_above_mat)
         & (is_sleeve | is_dark_sleeve | is_gold | is_white_cuff | is_skin))
        | cuff_box | mouse_mask
    )
    rc_inv = (1 - r_core.astype(np.uint8)).astype(np.uint8)
    cv2.floodFill(rc_inv, np.zeros((H + 2, W + 2), dtype=np.uint8), (0, 0), 2)
    r_core = ((rc_inv != 2) | r_core) & (~r_armrest) & (~ext_lav_bool) & (~rim_above_mat) & (~pillar_cut)
    r_ink = (
        (cv2.dilate(r_core.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
        & (gray < 155) & (r_roi > 0) & (~r_armrest) & (~ext_lav_bool) & (~rim_above_mat) & (~pillar_cut)
    )
    r_mask = r_core | r_ink | mouse_mask
    nr, lr, sr, _ = cv2.connectedComponentsWithStats(r_mask.astype(np.uint8), 8)
    r_clean = np.zeros((H, W), dtype=bool)
    for i in range(1, nr):
        if int(sr[i, cv2.CC_STAT_AREA]) >= 220:
            r_clean |= (lr == i)
    out = np.zeros((H, W, 4), dtype=np.uint8)
    out[:, :, :3] = rgb
    top_fade = np.clip((yy.astype(np.float32) - 518.0) / 22.0, 0.0, 1.0)
    out[:, :, 3] = np.clip(np.round(alpha * _blur_mask(r_clean.astype(np.float32), 0.45) * top_fade), 0, 255).astype(np.uint8)

    # Measure mouse centroid inside lower mouse region (exclude wrist skin above y=755)
    ym, xm = np.where(mouse_mask & r_clean & (~is_skin))
    mcx, mcy = (float(xm.mean()), float(ym.mean())) if len(xm) else (753.7, 773.9)
    tdx = float(target_mouse_pos[0]) - mcx
    tdy = float(target_mouse_pos[1]) - mcy
    y_grid, x_grid = np.mgrid[0:H, 0:W].astype(np.float32)
    t_w = np.clip((y_grid - 520.0) / max(1.0, float(target_mouse_pos[1]) - 54.0 - 520.0), 0.0, 1.0)
    w_s = t_w * t_w * (3.0 - 2.0 * t_w)
    shifted = cv2.remap(
        out,
        x_grid - tdx * w_s,
        y_grid - tdy * w_s,
        interpolation=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0, 0),
    )
    return shifted, (round(float(target_mouse_pos[0]), 1), round(float(target_mouse_pos[1]), 1))


def _extract_jk_clean_single_arm_pose(raw_bgr: np.ndarray, master_bgr: np.ndarray, side: str) -> np.ndarray:
    """Clean contour-following single-arm cutout for JK pose_left_tap (viewer R) / pose_right_tap (viewer L)."""
    aligned_bgr = align_raw_to_master(raw_bgr, master_bgr)
    rgba = extract_foreground_rgba(aligned_bgr, drop_small_islands=False)
    rgb = rgba[:, :, :3]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    rgb_i = rgb.astype(np.int16)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    yy, xx = np.mgrid[0:H, 0:W]

    # Smooth sleeve + cuff + uncut hand contour polygon (y down to 796 so fingertips stay intact!)
    if side == "R":
        pts = np.array([
            [598, 468], [634, 468], [648, 520], [662, 600],
            [666, 682], [662, 738], [658, 796], [564, 796],
            [562, 725], [578, 685], [608, 635], [600, 560],
        ], dtype=np.int32)
    else:
        pts = np.array([
            [356, 468], [394, 468], [396, 560], [386, 635],
            [416, 685], [430, 725], [428, 796], [328, 796],
            [328, 738], [322, 682], [326, 600], [340, 520],
        ], dtype=np.int32)
    poly_m = np.zeros((H, W), dtype=np.uint8)
    cv2.fillPoly(poly_m, [pts], 1)

    is_skin = (rgb_i[:, :, 0] > 168) & (rgb_i[:, :, 1] > 120) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 6) & (hsv[:, :, 1] < 130)
    skin_dil = cv2.dilate(is_skin.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    is_skin_or_ink = is_skin | (skin_dil & (gray < 155))
    is_lav_pad = (yy >= 746) & (hsv[:, :, 0] >= 115) & (hsv[:, :, 0] <= 150) & (hsv[:, :, 1] >= 18) & (hsv[:, :, 1] <= 80) & (hsv[:, :, 2] >= 174) & (~is_skin)
    is_hair_bg = (yy < 695) & (hsv[:, :, 0] >= 108) & (hsv[:, :, 0] <= 178) & (hsv[:, :, 1] >= 58) & (hsv[:, :, 2] >= 122) & (~is_skin)
    keep = (poly_m > 0) & (rgba[:, :, 3] > 20) & (~is_lav_pad) & (~is_hair_bg)
    # Trim pure keyboard top white/gray below y=752 outside hand skin & tight ink outline
    keep &= ~((yy >= 752) & (~is_skin_or_ink))
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats(keep.astype(np.uint8), 8)
    if n_c > 1:
        best_c = 1 + int(np.argmax([st_c[i, cv2.CC_STAT_AREA] for i in range(1, n_c)]))
        keep = lbl_c == best_c
    top_fade = np.clip((yy.astype(np.float32) - 468.0) / 22.0, 0.0, 1.0)
    out = np.zeros_like(rgba)
    out[:, :, :3] = rgb
    out[:, :, 3] = np.clip(np.round(rgba[:, :, 3].astype(np.float32) * _blur_mask(keep.astype(np.float32), 0.5) * top_fade), 0, 255).astype(np.uint8)
    return out


def _clean_pose_wings_and_tail(pose_rgba: np.ndarray, is_jk: bool = False) -> np.ndarray:
    """Strip white/gray chair-wing arcs, blue tail wedges, and dark desk lines from pose_both_tap/knead_kb/cute_fists."""
    out = pose_rgba.copy()
    rgb = out[:, :, :3]
    rgb_i = rgb.astype(np.int16)
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    a = out[:, :, 3] > 20
    yy, xx = np.mgrid[0:H, 0:W]

    is_skin = a & (rgb_i[:, :, 0] > 168) & (rgb_i[:, :, 1] > 120) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 6) & (hsv[:, :, 1] < 130)
    is_gold = a & (rgb_i[:, :, 0] > 145) & (rgb_i[:, :, 1] > 115) & (rgb_i[:, :, 0] > rgb_i[:, :, 2] + 8)
    is_hair = a & (hsv[:, :, 0] >= 108) & (hsv[:, :, 0] <= 179) & (hsv[:, :, 1] >= 52) & (hsv[:, :, 2] >= 122) & (~is_skin) & (~is_gold)
    # Remove outer chair bolsters/gold wings & dark slate armrests outside body/hair corridor
    flank_wing = a & (yy >= 440) & (np.abs(xx - 496) >= 170) & (~is_hair) & (~is_skin) & (~is_gold)
    # Remove dark navy rectangular chair-back slivers behind upper shoulders (y=390..468, |x-496|>=118)
    upper_chair_box = a & (yy >= 385) & (yy <= 468) & (np.abs(xx - 496) >= 118) & (hsv[:, :, 0] >= 94) & (hsv[:, :, 0] <= 128) & (hsv[:, :, 2] < 138) & (~is_hair) & (~is_skin)
    # Remove blue tail wedge peeking on far right (x>=685, y>=620)
    tail_wedge = a & (xx >= 685) & (yy >= 620) & (hsv[:, :, 0] >= 94) & (hsv[:, :, 0] <= 130) & ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) >= 28)
    # Remove residual bottom desk-top horizontal gray bar outside hands/wrists
    desk_bar = a & (yy >= 736) & (yy <= 764) & (hsv[:, :, 1] < 65) & (~is_skin) & ((xx < 340) | (xx > 650))
    if is_jk:
        # Remove inner white chair wing arcs peeking between lower skirt/sailor sleeves & hair (y>=590, x<340 or x>652)
        jk_wing = a & (yy >= 590) & ((xx < 340) | (xx > 652)) & (~is_hair) & (~is_skin)
        out[jk_wing | flank_wing | upper_chair_box | tail_wedge | desk_bar, 3] = 0
    else:
        out[flank_wing | upper_chair_box | tail_wedge | desk_bar, 3] = 0
    # Drop orphaned outer specks
    n_c, lbl_c, st_c, _ = cv2.connectedComponentsWithStats((out[:, :, 3] > 16).astype(np.uint8), 8)
    if n_c > 2:
        best_c = 1 + int(np.argmax([st_c[i, cv2.CC_STAT_AREA] for i in range(1, n_c)]))
        for ci in range(1, n_c):
            if ci != best_c and int(st_c[ci, cv2.CC_STAT_AREA]) < 1500:
                comp = lbl_c == ci
                if not np.any(comp & (is_gold | is_skin)):
                    out[comp, 3] = 0
    return out


def _compute_hair_geometry(head_rgba: np.ndarray, hair_back_rgba: np.ndarray, lm: Dict[str, Any]) -> Dict[str, Any]:
    """Measure continuous head+hair_back geometry metadata for unified multi-segment hair bone-spring sway."""
    mid_x = float(lm["mid_x"])
    hb_a = hair_back_rgba[:, :, 3] > 20
    hd_a = head_rgba[:, :, 3] > 20
    hy_hb, _ = np.where(hb_a)
    hy_hd, _ = np.where(hd_a)
    ov_top = int(hy_hb.min()) if len(hy_hb) else 340
    ov_bot = int(hy_hd.max()) if len(hy_hd) else 424
    tip_y = int(hy_hb.max()) if len(hy_hb) else 690
    crown_y = int(lm["crown_y"])
    neck_y = int(round(float(lm["neck_y"])))

    def _side_bounds(is_left: bool) -> Dict[str, Any]:
        def _span_at(y_target: int) -> Tuple[int, int]:
            y0, y1 = max(0, y_target - 8), min(H, y_target + 9)
            mask_band = (hb_a | hd_a)[y0:y1, :]
            xs_all = np.where(np.any(mask_band, axis=0))[0]
            xs = xs_all[xs_all < int(mid_x - 24)] if is_left else xs_all[xs_all > int(mid_x + 24)]
            if len(xs) == 0:
                return (int(mid_x - 160), int(mid_x - 80)) if is_left else (int(mid_x + 80), int(mid_x + 160))
            return int(xs.min()), int(xs.max())

        u_min, u_max = _span_at(290)
        m_min, m_max = _span_at(430)
        l_min, l_max = _span_at(560)
        t_min, t_max = _span_at(min(tip_y - 12, 665))
        return {
            "rootX": round(mid_x - 56.0 if is_left else mid_x + 56.0, 1),
            "outerUpperX": u_min if is_left else u_max,
            "outerMidX": m_min if is_left else m_max,
            "outerLowerX": l_min if is_left else l_max,
            "outerTipX": t_min if is_left else t_max,
            "innerX": u_max if is_left else u_min,
            "tipY": tip_y,
        }

    lb = _side_bounds(True)
    rb = _side_bounds(False)
    return {
        "crownPivot": [round(mid_x, 1), round(float(crown_y + 24), 1)],
        "neckPivot": [round(mid_x, 1), round(float(neck_y), 1)],
        "rootOverlapMargin": max(24, ov_bot - ov_top),
        "layerOverlapY": [ov_top, ov_bot],
        "yBands": {
            "crown": crown_y,
            "upper": 290,
            "mid": 430,
            "lower": 560,
            "tip": tip_y,
        },
        "leftBounds": lb,
        "rightBounds": rb,
        "spineL": [
            [lb["rootX"], float(crown_y + 24)],
            [round((lb["outerUpperX"] + lb["innerX"]) * 0.5, 1), 290.0],
            [round((lb["outerMidX"] + mid_x - 96.0) * 0.5, 1), 430.0],
            [round((lb["outerLowerX"] + mid_x - 108.0) * 0.5, 1), 560.0],
            [round((lb["outerTipX"] + mid_x - 118.0) * 0.5, 1), float(min(tip_y - 10, 668))],
        ],
        "spineR": [
            [rb["rootX"], float(crown_y + 24)],
            [round((rb["outerUpperX"] + rb["innerX"]) * 0.5, 1), 290.0],
            [round((rb["outerMidX"] + mid_x + 96.0) * 0.5, 1), 430.0],
            [round((rb["outerLowerX"] + mid_x + 108.0) * 0.5, 1), 560.0],
            [round((rb["outerTipX"] + mid_x + 118.0) * 0.5, 1), float(min(tip_y - 10, 668))],
        ],
        "tuckEnvelopeHalfW": [
            [crown_y, 128],
            [290, 158],
            [420, 190],
            [490, 206],
            [560, 212],
            [625, 204],
            [685, 190],
        ],
    }


def _apply_v7_geometry_and_meta(
    meta: Dict[str, Any],
    keys104: List[List[Any]],
    hair_geom: Dict[str, Any],
) -> None:
    geom = meta.setdefault("geometry", {})
    geom["deskKbLayout"] = "full104"
    geom["deskKbQuad"] = DESK_KB_QUAD
    geom["deskPadQuad"] = DESK_PAD_QUAD
    geom["deskMouse"] = DESK_MOUSE_POS
    geom["deskKeys104"] = keys104
    geom["deskEmptyClip"] = [[140, 720], [928, 720], [928, 900], [140, 900]]
    geom["hairGeometry"] = hair_geom
    meta["hairGeometry"] = hair_geom
    meta["deskKbLayout"] = "full104"


def _sync_outfit_manifest(media_dir: Path, keys104: List[List[Any]], hair_geoms: Dict[str, Dict[str, Any]]) -> None:
    mf_path = media_dir / "outfitManifest.json"
    if not mf_path.exists():
        return
    data = json.loads(mf_path.read_text(encoding="utf-8"))
    for entry in data.get("outfits") or []:
        oid = entry.get("id")
        entry["deskKbLayout"] = "full104"
        entry["deskKbQuad"] = DESK_KB_QUAD
        entry["deskPadQuad"] = DESK_PAD_QUAD
        entry["deskMouse"] = DESK_MOUSE_POS
        entry["deskKeys104"] = keys104
        if oid in hair_geoms:
            entry["hairGeometry"] = hair_geoms[oid]
    mf_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Synced {mf_path} with full104 deskKbQuad/deskPadQuad/deskKeys104 & hairGeometry")


def build_form(
    *,
    form: str,
    sources_dir: Path,
    media_dir: Path,
    strict: bool,
) -> Dict[str, Any]:
    is_jk = form == "jk"
    if form == "chibi":
        form_dir = sources_dir / "v6-chibi"
    elif is_jk:
        form_dir = sources_dir / "v6-adult-jk"
    else:
        form_dir = sources_dir / "v6-adult"
    if strict:
        validate_strict_form(form_dir, is_chibi=(form == "chibi"))

    master_path = form_dir / "master_idle.png"
    if not master_path.exists():
        raise FileNotFoundError(f"Missing master image: {master_path}")

    master_bgr = load_1024_bgr(master_path)
    fg_rgba = extract_foreground_rgba(master_bgr, drop_small_islands=True)
    lm_form = "chibi" if form == "chibi" else "adult"
    lm = calibrate_landmarks(fg_rgba, form=lm_form)
    if is_jk:
        cfg_path = form_dir / "outfit_rig.json"
        if cfg_path.exists():
            ov = json.loads(cfg_path.read_text(encoding="utf-8"))
            for ck, lk in (("chinY", "chin_y"), ("neckY", "neck_y"), ("chestY", "chest_y"), ("hipY", "hip_y")):
                if isinstance(ov.get(ck), (int, float)):
                    lm[lk] = int(round(ov[ck])) if lk == "chin_y" else float(ov[ck])
    _fill_kb_bbox_solid(fg_rgba, master_bgr, lm["kb_bbox"])
    clean_kb_bgr = None
    cute_raw = form_dir / "raw" / "pose_cute_fists.png"
    if cute_raw.exists():
        clean_kb_bgr = align_raw_to_master(load_1024_bgr(cute_raw), master_bgr)
    layers = extract_v6_layers(fg_rgba, lm, form=lm_form, clean_kb_bgr=clean_kb_bgr, keep_hands=True)
    master_kb_mask = layers["keyboard_fg"][:, :, 3] > 20

    raw_overlays = extract_raw_overlays(
        form_dir / "raw",
        master_bgr,
        lm,
        strict=strict,
        clean_kb_bgr=clean_kb_bgr,
        master_kb_mask=master_kb_mask,
    )
    layers.update(raw_overlays)

    # Apply V7 lossless raster repairs + 2x cel-shaded props for adult & jk
    keys104 = build_keys_104()
    hair_geom: Optional[Dict[str, Any]] = None
    if form in ("adult", "jk"):
        layers["chair_back"] = _build_clean_chair_back_1024(master_bgr)
        layers["keyboard_fg"] = _build_full104_keyboard_1024(keys104)
        layers["tail"] = _clean_tail_wedge(layers["tail"])
        # Re-anchor JK tail root cleanly at real bottom fur center
        if is_jk:
            ys_tj, xs_tj = np.where(layers["tail"][:, :, 3] > 20)
            if len(ys_tj) > 20:
                yb_tj = max(int(ys_tj.min()), int(ys_tj.max()) - 12)
                sel = ys_tj >= yb_tj
                lm["tail_spine"][0] = [round(float(np.mean(xs_tj[sel])), 1), round(float(np.mean(ys_tj[sel])), 1)]
        if "hair_back" in layers:
            layers["hair_back"] = _clean_hair_back_and_tuck(layers["hair_back"], fg_rgba, mid_x=float(lm["mid_x"]))
        if is_jk:
            layers["idle_hand_L"] = _restore_uncut_fingertips(_clean_jk_arm_and_cuff(layers["idle_hand_L"], fg_rgba, "L"), fg_rgba, "L")
            layers["idle_hand_R"] = _restore_uncut_fingertips(_clean_jk_arm_and_cuff(layers["idle_hand_R"], fg_rgba, "R"), fg_rgba, "R")
            # Extend JK dark navy pleated skirt bottom 6px behind the top keyboard bezel (eliminates bright thin desk sliver gap at y=754..760!)
            tb_jk = layers["torso_body"].copy()
            sk_ref = tb_jk[748:755, :, :]
            for dy_sk in range(1, 10):
                ty_sk = 754 + dy_sk
                src_sk = tb_jk[754 - (dy_sk % 3), :, :]
                fill_sk = (src_sk[:, 3] > 200) & (tb_jk[ty_sk, :, 3] < 200)
                if np.any(fill_sk):
                    tb_jk[ty_sk, fill_sk] = src_sk[fill_sk]
            layers["torso_body"] = tb_jk
            plt_path = form_dir / "raw" / "pose_left_tap.png"
            prt_path = form_dir / "raw" / "pose_right_tap.png"
            if plt_path.exists():
                layers["pose_left_tap"] = _extract_jk_clean_single_arm_pose(load_1024_bgr(plt_path), master_bgr, "R")
            if prt_path.exists():
                layers["pose_right_tap"] = _extract_jk_clean_single_arm_pose(load_1024_bgr(prt_path), master_bgr, "L")
        else:
            layers["idle_hand_L"] = _restore_uncut_fingertips(_clean_adult_idle_arm_wedges(layers["idle_hand_L"], "L"), fg_rgba, "L")
            layers["idle_hand_R"] = _restore_uncut_fingertips(_clean_adult_idle_arm_wedges(layers["idle_hand_R"], "R"), fg_rgba, "R")
        for pk in ("pose_both_tap", "pose_knead_kb", "pose_cute_fists"):
            if pk in layers:
                layers[pk] = _clean_pose_wings_and_tail(layers[pk], is_jk=is_jk)
        if "hair_back" in layers:
            hair_geom = _compute_hair_geometry(layers["head_base"], layers["hair_back"], lm)

    meta = build_v6_manifest_meta(lm, form=lm_form)
    if is_jk:
        meta["outfit"] = "starry-jk"
        meta["rigRevision"] = "hybrid-master-v6-adult-jk"
        meta["materialProfile"] = {"bellBowEnabled": False}
        meta.setdefault("geometry", {})["handStyle"] = {
            "skinStops": ["#fff5f2", "#fce7e0", "#f4d1c9"],
            "blushRgb": [244, 143, 177],
            "inkColor": "#5c3d5e",
            "cuffColor": "#f8fafc",
            "cuffInk": "#1e3a8a",
            "sleeveColor": "#f1f5f9",
            "fingerScale": 0.92,
            "wristOffset": 10.0,
        }
    if hair_geom is not None:
        _apply_v7_geometry_and_meta(meta, keys104, hair_geom)

    if form == "chibi":
        out_atlas = media_dir / "gemini-cat-atlas-chibi.webp"
        out_manifest = media_dir / "catRigManifestChibi.js"
        manifest_var = "GeminiCatRigManifestChibi"
        force_h = None
    elif is_jk:
        out_atlas = media_dir / "gemini-cat-atlas-jk.webp"
        out_manifest = media_dir / "catRigManifestJk.js"
        manifest_var = "GeminiCatRigManifestJk"
        force_h = 1776
    else:
        out_atlas = media_dir / "gemini-cat-atlas.webp"
        out_manifest = media_dir / "catRigManifest.js"
        manifest_var = "GeminiCatRigManifest"
        force_h = 1776

    return pack_v6_atlas(
        layers=layers,
        out_atlas_webp=out_atlas,
        out_manifest_js=out_manifest,
        meta=meta,
        manifest_var=manifest_var,
        force_atlas_h=force_h,
    )


def remove_retired_media(media_dir: Path) -> List[str]:
    removed: List[str] = []
    for fname in RETIRED_MEDIA_FILES:
        target = media_dir / fname
        if target.exists():
            target.unlink()
            removed.append(fname)
    return removed


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Build hybrid-master-v6 atlas and rig manifest")
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES_DIR)
    parser.add_argument("--media", type=Path, default=DEFAULT_MEDIA_DIR)
    parser.add_argument("--forms", type=str, default="adult", help="Comma-separated forms: adult, jk, or chibi")
    parser.add_argument("--strict", action="store_true", help="Phase B strict mode (validates all 12+12 PNGs)")
    parser.add_argument("--rebuild-desk", action="store_true", help="Rebuild wide light+dark cel-shaded desk WebPs")
    parser.add_argument("--sync-outfit-manifest", action="store_true", help="Sync full104 desk/hair metadata into outfitManifest.json")
    args = parser.parse_args(argv)

    if args.rebuild_desk:
        dl = _build_desk_variant(dark=False)
        dd = _build_desk_variant(dark=True)
        Image.fromarray(dl, "RGBA").save(args.media / "prop-desk-table.webp", format="WEBP", quality=92, method=6)
        Image.fromarray(dd, "RGBA").save(args.media / "prop-desk-table-dark.webp", format="WEBP", quality=92, method=6)
        print(f"Rebuilt prop-desk-table.webp ({(args.media / 'prop-desk-table.webp').stat().st_size} B) & dark ({(args.media / 'prop-desk-table-dark.webp').stat().st_size} B)")

    forms = ["adult", "chibi"] if args.strict else [f.strip().lower() for f in args.forms.split(",") if f.strip()]
    for f in forms:
        if f not in ("adult", "jk", "chibi"):
            raise ValueError(f"Unsupported form '{f}' (expected 'adult', 'jk', or 'chibi')")

    hair_geoms: Dict[str, Dict[str, Any]] = {}
    for f in forms:
        mf = build_form(form=f, sources_dir=args.sources, media_dir=args.media, strict=args.strict)
        if f == "adult" and "hairGeometry" in mf:
            hair_geoms["starry-dress"] = mf["hairGeometry"]
        elif f == "jk" and "hairGeometry" in mf:
            hair_geoms["starry-jk"] = mf["hairGeometry"]

    if args.sync_outfit_manifest:
        _sync_outfit_manifest(args.media, build_keys_104(), hair_geoms)

    removed = remove_retired_media(args.media)
    if removed:
        print(f"Removed retired legacy media: {', '.join(removed)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
