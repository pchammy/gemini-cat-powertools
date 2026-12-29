#!/usr/bin/env python3
"""Build crisp, alternating-stride 8-frame walk cycle WebPs from roam_walk-a.jpg.

Replaces the twitchy near-identical roam_walk-a/b pair with a smooth 8-frame
Richard Williams walk cycle (Contact -> Down -> Passing -> Up, alternating L/R)
articulated directly from the original 1024x1024 painted front leg cutout with:
- 2-bone smooth inverse LBS thigh/knee/calf deformation (zero knee crease/gap)
- rigid affine Mary-Jane shoe transform around ankle pivot (zero ghost toes/skew)
- clean skin-only thigh extrusion behind skirt hem (zero pleat/ruffle streaks)
- subtle cool depth shading on the far leg for immediate near/far readability
- constant torso-spine anchorX across all 8 frames (zero sideways head snap)
- auto-pinned ground baseline (shoeY flush at 489/512) so planted feet stay grounded

Outputs under media/actions/<outfit>/:
- roam_walk-0.webp .. roam_walk-7.webp (8-frame cycle)
- roam_walk-a.webp (= frame 0, Contact-L) and roam_walk-b.webp (= frame 4, Contact-R)
Updates ONLY roam_walk-* entries inside media/outfitManifest.json.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Dict, List, Tuple

import cv2
import numpy as np
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import build_v6_rig as v6  # noqa: E402

REPO_ROOT = SCRIPT_DIR.parent
SOURCES_DIR = REPO_ROOT / "assets" / "rig-sources"
MEDIA_DIR = REPO_ROOT / "media"

OUT_SIZE = 512
GROUND_Y_1024 = 978.0
WEBP_QUALITY = 84

# Shared 1024x1024 leg joint pivots measured on roam_walk-a (dress & JK share exact silhouette)
HIP_L_REST = np.array([494.0, 582.0], dtype=np.float32)
KNEE_REST = np.array([482.0, 725.0], dtype=np.float32)
ANKLE_REST = np.array([432.0, 922.0], dtype=np.float32)

OUTFITS: Tuple[Tuple[str, str], ...] = (
    ("starry-dress", "v6-adult"),
    ("starry-jk", "v6-adult-jk"),
)

# 8-frame alternating walk cycle facing viewer-LEFT:
# (L_thigh_deg, L_knee_bend_deg, L_ankle_world_deg,  R_thigh_deg, R_knee_bend_deg, R_ankle_world_deg, lean_deg)
WALK_CYCLE: Tuple[Tuple[float, float, float, float, float, float, float], ...] = (
    (22.0, 2.0, 9.0, -17.0, 18.0, -20.0, 1.8),    # 0: Contact L fwd, R back push-off
    (12.0, 13.0, 0.0, -19.0, 34.0, -24.0, 2.6),   # 1: Down L, R lift-off
    (1.0, 3.0, 0.0, -2.0, 40.0, -12.0, 1.1),      # 2: Passing L stance, R swinging bent
    (-10.0, 6.0, -14.0, 14.0, 20.0, 2.0, 0.9),    # 3: High L push-off, R reaching fwd
    (-17.0, 18.0, -20.0, 22.0, 2.0, 9.0, 1.8),    # 4: Contact R fwd, L back push-off
    (-19.0, 34.0, -24.0, 12.0, 13.0, 0.0, 2.6),   # 5: Down R, L lift-off
    (-2.0, 40.0, -12.0, 1.0, 3.0, 0.0, 1.1),      # 6: Passing R stance, L swinging bent
    (14.0, 20.0, 2.0, -10.0, 6.0, -14.0, 0.9),    # 7: High R push-off, L reaching fwd
)


def _rot_mat(deg: float) -> np.ndarray:
    """Screen coords (+x right, +y down): positive deg swings (0, +y) LEFT (forward)."""
    rad = math.radians(deg)
    c, s = math.cos(rad), math.sin(rad)
    return np.array([[c, -s], [s, c]], dtype=np.float32)


def _rest_angle_deg(p0: np.ndarray, p1: np.ndarray) -> float:
    return math.degrees(math.atan2(-float(p1[0] - p0[0]), float(p1[1] - p0[1])))


REST_THIGH_DEG = _rest_angle_deg(HIP_L_REST, KNEE_REST)
REST_SHIN_DEG = _rest_angle_deg(KNEE_REST, ANKLE_REST)


def _smoothstep(t: np.ndarray) -> np.ndarray:
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _skirt_hem_fn(oid: str):
    if oid == "starry-dress":
        pts = [(410, 606), (432, 610), (452, 612), (476, 610), (504, 606), (534, 605), (562, 606), (588, 600), (612, 594)]
    else:
        pts = [(410, 608), (432, 613), (452, 612), (476, 608), (504, 604), (534, 600), (562, 602), (588, 600), (612, 598)]
    xs_p = np.array([p[0] for p in pts], dtype=np.float32)
    ys_p = np.array([p[1] for p in pts], dtype=np.float32)
    return lambda x: np.interp(x, xs_p, ys_p)


def _keep_largest_component(rgba: np.ndarray, thresh: int = 24) -> np.ndarray:
    out = rgba.copy()
    mask = (out[:, :, 3] > thresh).astype(np.uint8)
    n, lbl, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    if n <= 2:
        return out
    best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    out[lbl != best, 3] = 0
    return out


def _bleed_rgb(rgba: np.ndarray, radius: int = 5) -> np.ndarray:
    a = rgba[:, :, 3]
    out = rgba.copy()
    valid = (a > 128).astype(np.uint8)
    if valid.all() or not valid.any():
        return out
    bgr = rgba[:, :, :3].copy()
    k = np.ones((3, 3), np.uint8)
    for _ in range(radius):
        dil = cv2.dilate(bgr, k)
        v_dil = cv2.dilate(valid, k)
        fill = (valid == 0) & (v_dil > 0)
        bgr[fill] = dil[fill]
        valid = v_dil
    out[a == 0, :3] = bgr[a == 0]
    return out


def _alpha_over(dst: np.ndarray, src: np.ndarray) -> np.ndarray:
    da = dst[:, :, 3:4].astype(np.float32) / 255.0
    sa = src[:, :, 3:4].astype(np.float32) / 255.0
    oa = sa + da * (1.0 - sa)
    out_rgb = np.where(
        oa > 1e-5,
        (src[:, :, :3].astype(np.float32) * sa + dst[:, :, :3].astype(np.float32) * da * (1.0 - sa))
        / np.maximum(oa, 1e-5),
        0.0,
    )
    out = np.zeros_like(dst)
    out[:, :, :3] = np.clip(out_rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(oa[:, :, 0] * 255.0, 0, 255).astype(np.uint8)
    return out


def _detect_front_thigh_right_edge(jk_rgba: np.ndarray) -> np.ndarray:
    edges = np.full(1024, 520.0, dtype=np.float32)
    lum = (
        0.299 * jk_rgba[:, :, 0].astype(np.float32)
        + 0.587 * jk_rgba[:, :, 1].astype(np.float32)
        + 0.114 * jk_rgba[:, :, 2].astype(np.float32)
    )
    a = jk_rgba[:, :, 3]
    pts = [(590, 518), (610, 515), (632, 512), (656, 509), (680, 507), (705, 505), (735, 505)]
    ys_p = np.array([p[0] for p in pts], dtype=np.float32)
    xs_p = np.array([p[1] for p in pts], dtype=np.float32)
    for y in range(590, 736):
        est_x = int(round(np.interp(y, ys_p, xs_p)))
        lo, hi = max(495, est_x - 5), min(535, est_x + 4)
        band = lum[y, lo : hi + 1]
        aband = a[y, lo : hi + 1]
        if (aband > 180).all() and band.min() < 150:
            edges[y] = float(lo + int(np.argmin(band)))
        else:
            edges[y] = float(est_x)
    edges[590:736] = np.convolve(np.pad(edges[590:736], 3, mode="edge"), np.ones(7) / 7.0, mode="valid")
    return edges


def _build_masks(rgba: np.ndarray, oid: str, front_right_edge: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    h, w = rgba.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    hem_y_map = _skirt_hem_fn(oid)(xx)

    top_right_pts = [[int(round(front_right_edge[y])), y] for y in range(606, 736, 8)]
    front_poly = np.array(
        [[474, 606]]
        + top_right_pts
        + [
            [510, 756],
            [500, 800],
            [480, 860],
            [460, 922],
            [456, 988],
            [330, 988],
            [330, 922],
            [388, 916],
            [414, 860],
            [430, 795],
            [446, 725],
            [452, 686],
            [458, 656],
            [466, 628],
        ],
        dtype=np.int32,
    )
    leg_mask = np.zeros((h, w), dtype=np.uint8)
    cv2.fillPoly(leg_mask, [front_poly], 255)
    leg_full = np.zeros_like(rgba)
    keep = (leg_mask > 127) & (rgba[:, :, 3] > 20)
    leg_full[keep] = rgba[keep]
    leg_full = _keep_largest_component(leg_full, thresh=24)

    # Skin-only thigh extrusion above skirt hem (prevents gaps at +-22 deg without pulling pleats/ruffles)
    ref_y = 626
    min_x = 468
    max_x = min(512, int(round(front_right_edge[ref_y])) - 2)
    row_a = leg_full[ref_y, min_x : max_x + 1, 3]
    valid_xs = np.where(row_a > 180)[0]
    if len(valid_xs) > 10:
        lx0 = min_x + int(valid_xs.min())
        lx1 = min_x + int(valid_xs.max())
        strip = leg_full[ref_y, lx0 + 2 : lx1 - 1, :].copy()
        for y in range(564, ref_y):
            t = (ref_y - y) / float(ref_y - 564)
            cur_w = max(20, int(round(strip.shape[0] * (1.0 - 0.04 * t))))
            cx = int(round((lx0 + lx1) * 0.5 + 4.0 * t))
            nx0 = max(0, cx - cur_w // 2)
            nx1 = min(w, nx0 + cur_w)
            resized = cv2.resize(strip[None, :, :], (nx1 - nx0, 1), interpolation=cv2.INTER_LINEAR)[0]
            resized[:, :3] = np.clip(resized[:, :3].astype(np.float32) * (1.0 - 0.18 * t), 0, 255).astype(np.uint8)
            resized[:, 3] = 255
            leg_full[y, nx0:nx1] = resized

    # Separate thigh+calf from rigid Mary-Jane shoe along ankle collar curve
    calf_rgba = leg_full.copy()
    shoe_rgba = np.zeros_like(leg_full)
    y_cut = 921.0 - 0.14 * (xx - 432.0)

    calf_erase = (yy > y_cut + 12.0) | ((xx < 400.0) & (yy > 900.0))
    calf_rgba[calf_erase, 3] = 0
    calf_fade = (yy > y_cut + 4.0) & (yy <= y_cut + 12.0) & (~calf_erase)
    calf_rgba[calf_fade, 3] = (
        calf_rgba[calf_fade, 3].astype(np.float32) * np.clip(1.0 - (yy[calf_fade] - (y_cut[calf_fade] + 4.0)) / 8.0, 0.0, 1.0)
    ).astype(np.uint8)

    shoe_keep = ((yy >= y_cut - 3.0) | ((xx < 406.0) & (yy >= 905.0))) & (leg_full[:, :, 3] > 20)
    shoe_rgba[shoe_keep] = leg_full[shoe_keep]
    collar_fade = shoe_keep & (xx >= 406.0) & (yy < y_cut + 1.0)
    shoe_rgba[collar_fade, 3] = (
        shoe_rgba[collar_fade, 3].astype(np.float32) * np.clip((yy[collar_fade] - (y_cut[collar_fade] - 3.0)) / 4.0, 0.0, 1.0)
    ).astype(np.uint8)

    calf_rgba = _bleed_rgb(calf_rgba, radius=5)
    shoe_rgba = _bleed_rgb(shoe_rgba, radius=5)

    # Remove original legs and shoe toe (extends left to x=341) from body while preserving dress ribbons
    body_rgba = rgba.copy()
    in_leg_x = (xx >= 412) & (xx <= 658)
    in_shoe_box = (xx >= 325) & (xx <= 665) & (yy >= 880)
    below_hem = yy > (hem_y_map + 1.0)
    if oid == "starry-dress":
        ribbon_keep = (xx > 648) | ((xx > 612) & (yy < 630)) | (xx < 414)
        erase = (in_leg_x & below_hem & (~ribbon_keep)) | in_shoe_box
    else:
        ribbon_keep = np.zeros_like(in_leg_x)
        erase = (in_leg_x & below_hem) | in_shoe_box
    body_rgba[erase, 3] = 0
    feather_band = in_leg_x & (~ribbon_keep) & (yy >= hem_y_map - 0.5) & (yy <= hem_y_map + 2.0)
    fade = np.clip(1.0 - (yy[feather_band] - (hem_y_map[feather_band] - 0.5)) / 2.5, 0.0, 1.0)
    body_rgba[feather_band, 3] = (body_rgba[feather_band, 3].astype(np.float32) * fade).astype(np.uint8)
    body_rgba = _keep_largest_component(body_rgba, thresh=24)

    return body_rgba, calf_rgba, shoe_rgba


def _warp_leg(
    calf_rgba: np.ndarray,
    shoe_rgba: np.ndarray,
    hip_dst: np.ndarray,
    thigh_deg: float,
    knee_bend_deg: float,
    ankle_world_deg: float,
    *,
    scale: float,
    darken: float,
) -> np.ndarray:
    h, w = calf_rgba.shape[:2]
    v_thigh_r = (KNEE_REST - HIP_L_REST) * scale
    v_shin_r = (ANKLE_REST - KNEE_REST) * scale

    d_thigh = thigh_deg - REST_THIGH_DEG
    d_shin = (thigh_deg - knee_bend_deg) - REST_SHIN_DEG

    R_t = _rot_mat(d_thigh)
    R_s = _rot_mat(d_shin)
    R_t_inv = _rot_mat(-d_thigh)
    R_s_inv = _rot_mat(-d_shin)

    knee_dst = hip_dst + R_t @ v_thigh_r
    ankle_dst = knee_dst + R_s @ v_shin_r

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    pts = np.stack([xx, yy], axis=-1)
    src_t = HIP_L_REST + ((pts - hip_dst) @ R_t_inv.T) / scale
    src_s = KNEE_REST + ((pts - knee_dst) @ R_s_inv.T) / scale

    u_t = R_t @ np.array([0.0, 1.0], dtype=np.float32)
    u_s = R_s @ np.array([0.0, 1.0], dtype=np.float32)
    u_mid = u_t + u_s
    u_mid /= max(1e-5, float(np.linalg.norm(u_mid)))

    p_rel_k = pts - knee_dst
    d_along_k = p_rel_k[..., 0] * u_mid[0] + p_rel_k[..., 1] * u_mid[1]
    w_knee = _smoothstep((d_along_k + 28.0) / 56.0)
    src = (1.0 - w_knee[..., None]) * src_t + w_knee[..., None] * src_s

    pre = calf_rgba.astype(np.float32)
    pre[:, :, :3] *= pre[:, :, 3:4] / 255.0
    rem = cv2.remap(
        pre, src[..., 0], src[..., 1], interpolation=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
    )
    ra = np.clip(rem[:, :, 3:4], 0.0, 255.0)
    calf_out = np.zeros((h, w, 4), dtype=np.uint8)
    valid = ra[:, :, 0] > 0.5
    calf_out[:, :, :3][valid] = np.clip(rem[:, :, :3][valid] / (ra[valid] / 255.0), 0, 255).astype(np.uint8)
    calf_out[:, :, 3] = np.round(ra[:, :, 0]).astype(np.uint8)

    # Rigid shoe transform (cv2 uses negative angle for toe-up in y-down screen coords)
    M_f = cv2.getRotationMatrix2D((float(ANKLE_REST[0]), float(ANKLE_REST[1])), float(-ankle_world_deg), float(scale))
    M_f[0, 2] += float(ankle_dst[0] - ANKLE_REST[0])
    M_f[1, 2] += float(ankle_dst[1] - ANKLE_REST[1])
    pre_s = shoe_rgba.astype(np.float32)
    pre_s[:, :, :3] *= pre_s[:, :, 3:4] / 255.0
    res_s = cv2.warpAffine(
        pre_s, M_f, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
    )
    rsa = np.clip(res_s[:, :, 3:4], 0.0, 255.0)
    shoe_out = np.zeros((h, w, 4), dtype=np.uint8)
    sval = rsa[:, :, 0] > 0.5
    shoe_out[:, :, :3][sval] = np.clip(res_s[:, :, :3][sval] / (rsa[sval] / 255.0), 0, 255).astype(np.uint8)
    shoe_out[:, :, 3] = np.round(rsa[:, :, 0]).astype(np.uint8)

    merged = _alpha_over(calf_out, shoe_out)
    if darken < 0.999:
        tint = np.array([darken * 0.95, darken * 0.96, min(1.0, darken * 1.03)], dtype=np.float32)
        merged[:, :, :3] = np.clip(merged[:, :, :3].astype(np.float32) * tint, 0, 255).astype(np.uint8)
    return merged


def _rotate_translate_body(body_rgba: np.ndarray, pivot: Tuple[float, float], dy: float, rot_deg: float) -> np.ndarray:
    M = cv2.getRotationMatrix2D((float(pivot[0]), float(pivot[1])), float(rot_deg), 1.0)
    M[1, 2] += float(dy)
    pre = body_rgba.astype(np.float32)
    pre[:, :, :3] *= pre[:, :, 3:4] / 255.0
    res = cv2.warpAffine(
        pre, M, (body_rgba.shape[1], body_rgba.shape[0]), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
    )
    ra = np.clip(res[:, :, 3:4], 0.0, 255.0)
    out = np.zeros_like(body_rgba)
    valid = ra[:, :, 0] > 0.5
    out[:, :, :3][valid] = np.clip(res[:, :, :3][valid] / (ra[valid] / 255.0), 0, 255).astype(np.uint8)
    out[:, :, 3] = np.round(ra[:, :, 0]).astype(np.uint8)
    return out


def _save_webp(im: Image.Image, out_path: Path, quality: int = WEBP_QUALITY) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    im.save(out_path, format="WEBP", quality=quality, method=6)
    return out_path.stat().st_size


def _measure_metrics(rgba_512: np.ndarray, spine_anchor_x: float) -> Dict[str, object]:
    h, w = rgba_512.shape[:2]
    ys, xs = np.where(rgba_512[:, :, 3] > 40)
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    return {
        "contentBox": [round(x0 / w, 4), round(y0 / h, 4), round((x1 + 1) / w, 4), round((y1 + 1) / h, 4)],
        "anchorX": round(spine_anchor_x, 4),
        "shoeY": round((y1 + 1) / h, 4),
    }


def main() -> int:
    jk_src = SOURCES_DIR / "v6-adult-jk" / "roam" / "roam_walk-a.jpg"
    jk_rgba = v6.apply_edge_color_bleed(v6.extract_foreground_rgba(v6.load_1024_bgr(jk_src), drop_small_islands=True), radius=8, fringe_clean=True)
    front_right_edge = _detect_front_thigh_right_edge(jk_rgba)

    manifest_path = MEDIA_DIR / "outfitManifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    by_id = {o["id"]: o for o in manifest.get("outfits", []) if isinstance(o, dict) and o.get("id")}

    hip_L = np.array([494.0, 582.0], dtype=np.float32)
    hip_R = np.array([512.0, 582.0], dtype=np.float32)

    for oid, dir_name in OUTFITS:
        src = SOURCES_DIR / dir_name / "roam" / "roam_walk-a.jpg"
        raw_rgba = v6.apply_edge_color_bleed(v6.extract_foreground_rgba(v6.load_1024_bgr(src), drop_small_islands=True), radius=8, fringe_clean=True)
        body_rgba, calf_rgba, shoe_rgba = _build_masks(raw_rgba, oid, front_right_edge)

        # Constant torso-spine anchorX across all 8 walk frames (prevents horizontal head jitter)
        torso_band = body_rgba[360:580, :, 3] > 80
        _, txs = np.where(torso_band)
        spine_anchor_x = float(txs.mean() / 1024.0) if len(txs) > 0 else 0.492
        out_dir = MEDIA_DIR / "actions" / oid
        entry = by_id.get(oid)
        roam_frames = entry.setdefault("roamFrames", {}) if entry is not None else {}

        print(f"=== {oid} (spine anchorX={spine_anchor_x:.4f}) ===")
        baked_frames: List[Tuple[Image.Image, Dict[str, object]]] = []
        for fi, (lt, lk, la, rt, rk, ra, lean) in enumerate(WALK_CYCLE):
            leg_l = _warp_leg(calf_rgba, shoe_rgba, hip_L, lt, lk, la, scale=1.00, darken=1.00)
            leg_r = _warp_leg(calf_rgba, shoe_rgba, hip_R, rt, rk, ra, scale=0.992, darken=0.87)
            comb_legs = _alpha_over(leg_r, leg_l)
            ys_l, _ = np.where(comb_legs[:, :, 3] > 60)
            shift_y = GROUND_Y_1024 - float(ys_l.max())
            M_sh = np.float32([[1, 0, 0], [0, 1, shift_y]])
            legs_shifted = cv2.warpAffine(
                comb_legs, M_sh, (1024, 1024), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0)
            )
            body_posed = _rotate_translate_body(body_rgba, (504.0, 560.0), shift_y, +lean)
            full = _alpha_over(legs_shifted, body_posed)
            im512 = Image.fromarray(full, "RGBA").resize((OUT_SIZE, OUT_SIZE), Image.Resampling.LANCZOS)
            key = f"roam_walk-{fi}"
            sz = _save_webp(im512, out_dir / f"{key}.webp")
            meta = {"url": f"actions/{oid}/{key}.webp", "bytes": sz, **_measure_metrics(np.array(im512), spine_anchor_x)}
            roam_frames[key] = meta
            baked_frames.append((im512, meta))
            print(f"  {key}.webp ({sz} B, shoeY={meta['shoeY']}, anchorX={meta['anchorX']})")

        # Keep roam_walk-a (= frame 0 Contact-L) and roam_walk-b (= frame 4 Contact-R) synced for 2-frame fallback!
        for alias_key, src_idx in (("roam_walk-a", 0), ("roam_walk-b", 4)):
            im_alias, base_meta = baked_frames[src_idx]
            sz = _save_webp(im_alias, out_dir / f"{alias_key}.webp")
            roam_frames[alias_key] = {
                "url": f"actions/{oid}/{alias_key}.webp",
                "bytes": sz,
                "contentBox": base_meta["contentBox"],
                "anchorX": base_meta["anchorX"],
                "shoeY": base_meta["shoeY"],
            }
            if oid == "starry-dress":
                legacy = MEDIA_DIR / (alias_key.replace("_", "-") + ".webp")
                if legacy.exists():
                    _save_webp(im_alias, legacy)
            print(f"  {alias_key}.webp ({sz} B, alias of frame {src_idx})")

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Updated {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
