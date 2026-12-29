#!/usr/bin/env python3
"""Build standalone lazy-loaded action/roam WebP frames, outfit portraits, and the starry-jk atlas.

Design goals:
- Keep the primary 2048x1792 WebP atlas lean (<= 595 KB) by storing seated action overlays and
  full-body roam frames under media/actions/<outfit>/*.webp.
- Strictly calibrate per-frame shoeY / contentBox metrics from real alpha pixels so every roam
  sprite rests flush on the taskbar / viewport / composer baseline with zero floating or sinking.
- Reuse scripts/build_v6_rig.py primitives for extraction, alignment, and JK atlas packing.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import build_v6_rig as v6  # noqa: E402

REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_SOURCES_DIR = REPO_ROOT / "assets" / "rig-sources"
DEFAULT_MEDIA_DIR = REPO_ROOT / "media"

SEATED_ACTION_NAMES: Tuple[str, ...] = (
    "pose_stretch_yawn",
    "pose_desk_doze",
    "pose_sip_tea",
    "pose_chin_rest",
    "pose_wave_hi",
    "pose_groom_paw",
    "pose_warm_paws",
    "pose_tail_play",
)

ROAM_FRAME_NAMES: Tuple[str, ...] = (
    "roam_walk-a",
    "roam_walk-b",
    "roam_pickup",
    "roam_inspect",
    "roam_stretch",
    "roam_wave",
    "roam_sip_tea",
    "roam_sit_edge",
)

OUTFIT_SPECS: Tuple[Dict[str, Any], ...] = (
    {
        "id": "starry-dress",
        "dirName": "v6-adult",
        "labelZh": "星穹礼服",
        "labelEn": "Starry Dress",
        "descZh": "经典深藏青星空礼服与荷叶边星链（默认）",
        "descEn": "Signature starry navy dress with ruffled cuffs & star chains (default)",
        "atlasFile": "gemini-cat-atlas.webp",
        "manifestFile": "catRigManifest.js",
        "manifestVar": "GeminiCatRigManifest",
        "portraitFile": "outfit-starry-dress.webp",
        "isDefault": True,
    },
    {
        "id": "starry-jk",
        "dirName": "v6-adult-jk",
        "labelZh": "星穹 JK",
        "labelEn": "Starry JK",
        "descZh": "白色水手服上衣、藏青星形领结、藏青百褶裙、白色过膝长袜与深棕/藏青乐福鞋",
        "descEn": "White sailor top, navy star ribbon tie, navy pleated skirt, white over-the-knee socks & loafers",
        "atlasFile": "gemini-cat-atlas-jk.webp",
        "manifestFile": "catRigManifestJk.js",
        "manifestVar": "GeminiCatRigManifestJk",
        "portraitFile": "outfit-starry-jk.webp",
        "isDefault": False,
    },
)


def _find_source_file(folder: Path, stem: str) -> Optional[Path]:
    for ext in (".png", ".jpg", ".jpeg", ".webp"):
        p = folder / f"{stem}{ext}"
        if p.exists():
            return p
    return None


def _save_rgba_webp(rgba: np.ndarray, out_path: Path, size: Tuple[int, int], quality: int = 88) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.fromarray(rgba, mode="RGBA")
    if im.size != size:
        im = im.resize(size, Image.Resampling.LANCZOS)
    im.save(out_path, format="WEBP", quality=quality, method=6)
    return out_path.stat().st_size


def _measure_alpha_metrics(rgba: np.ndarray) -> Dict[str, Any]:
    h, w = rgba.shape[:2]
    alpha = rgba[:, :, 3]
    ys, xs = np.where(alpha > 40)
    if len(ys) == 0:
        return {"contentBox": [0.0, 0.0, 1.0, 1.0], "anchorX": 0.5, "shoeY": 0.95}
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    # Measure horizontal center of lower 12% pixels (feet contact) for grounded shadow alignment
    foot_band_y = max(y0, int(y1 - max(8, (y1 - y0) * 0.12)))
    fys, fxs = np.where(alpha[foot_band_y : y1 + 1, :] > 60)
    anchor_x = float(fxs.mean() / w) if len(fxs) > 0 else float((x0 + x1) * 0.5 / w)
    return {
        "contentBox": [round(x0 / w, 4), round(y0 / h, 4), round((x1 + 1) / w, 4), round((y1 + 1) / h, 4)],
        "anchorX": round(anchor_x, 4),
        "shoeY": round((y1 + 1) / h, 4),
    }


def _export_portrait_webp(source_rgba: np.ndarray, out_path: Path, target_w: int = 256, target_h: int = 320) -> int:
    alpha = source_rgba[:, :, 3]
    ys, xs = np.where(alpha > 40)
    if len(ys) == 0:
        return _save_rgba_webp(source_rgba, out_path, (target_w, target_h), quality=90)
    h, w = source_rgba.shape[:2]
    pad = 22
    x0 = max(0, int(xs.min()) - pad)
    x1 = min(w, int(xs.max()) + pad)
    y0 = max(0, int(ys.min()) - pad)
    y1 = min(h, int(ys.max()) + pad)
    crop = source_rgba[y0:y1, x0:x1]
    ch, cw = crop.shape[:2]
    scale = min((target_w - 16) / max(1, cw), (target_h - 16) / max(1, ch))
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = np.array(Image.fromarray(crop, mode="RGBA").resize((nw, nh), Image.Resampling.LANCZOS))
    canvas = np.zeros((target_h, target_w, 4), dtype=np.uint8)
    ox = (target_w - nw) // 2
    oy = target_h - nh - 6
    canvas[oy : oy + nh, ox : ox + nw] = resized
    return _save_rgba_webp(canvas, out_path, (target_w, target_h), quality=90)


def _strip_side_floating_stars_from_seated(rgba: np.ndarray) -> np.ndarray:
    """Drop detached side floating stars and faint horizontal desk-edge stray lines outside mat."""
    out = rgba.copy()
    # Erase faint thin horizontal desk-edge lines extending outside the desk mat (x<216 or x>808, y in [715..756])
    band = out[715:756, :, 3] > 18
    col_sums = band.sum(axis=0)
    for x in range(out.shape[1]):
        if (x < 216 or x > 808) and 0 < col_sums[x] <= 5:
            out[715:756, x, 3] = 0
    alpha = (out[:, :, 3] > 20).astype(np.uint8)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(alpha, connectivity=8)
    if num <= 2:
        return out
    main_idx = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    main_area = int(stats[main_idx, cv2.CC_STAT_AREA])
    for i in range(1, num):
        if i == main_idx:
            continue
        area = int(stats[i, cv2.CC_STAT_AREA])
        # Keep dangling sleeve tassels / earrings / chair armrests (y >= 520); drop isolated upper side stars
        x = int(stats[i, cv2.CC_STAT_LEFT])
        y = int(stats[i, cv2.CC_STAT_TOP])
        w = int(stats[i, cv2.CC_STAT_WIDTH])
        h = int(stats[i, cv2.CC_STAT_HEIGHT])
        cx = x + w * 0.5
        cy = y + h * 0.5
        if area < main_area * 0.025 and (cx < 295 or cx > 729) and cy < 520:
            out[labels == i, 3] = 0
    return out


def _punch_enclosed_white_bg_holes(rgba: np.ndarray, bgr: np.ndarray) -> np.ndarray:
    """Remove enclosed pure-white background gaps between raised sleeves/arms/chair while keeping cuffs, chest, and keyboard."""
    out = rgba.copy()
    hsv_sat = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)[:, :, 1]
    cand = (
        (out[:, :, 3] > 120)
        & (bgr.min(axis=2) >= 242)
        & (hsv_sat <= 12)
    ).astype(np.uint8)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(cand, connectivity=8)
    hole_mask = np.zeros(out.shape[:2], dtype=np.uint8)
    for i in range(1, num):
        x, y, w, h, area = [int(stats[i, k]) for k in range(5)]
        if area < 400:
            continue
        if y < 300 or (y + h) > 756:
            continue
        if not ((x + w) <= 405 or x >= 585):
            continue
        hole_mask[labels == i] = 255
    if hole_mask.any():
        # Dilate 1px to erase anti-aliased white rim next to dark sleeves/chair edges
        dilated = cv2.dilate(hole_mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)), iterations=1)
        out[dilated > 0, 3] = 0
    return out


def _build_seated_actions(
    outfit_id: str,
    form_dir: Path,
    master_bgr: np.ndarray,
    media_dir: Path,
    frame_size: int = 512,
) -> Dict[str, Any]:
    actions_dir = form_dir / "actions"
    out_dir = media_dir / "actions" / outfit_id
    out_dir.mkdir(parents=True, exist_ok=True)
    exported: Dict[str, Any] = {}
    if not actions_dir.is_dir():
        print(f"  [WARN] {outfit_id}: missing seated actions directory {actions_dir}")
        return exported
    missing_seated: List[str] = []
    for stem in SEATED_ACTION_NAMES:
        src = _find_source_file(actions_dir, stem)
        if src is None:
            missing_seated.append(stem)
            continue
        raw_bgr = v6.load_1024_bgr(src)
        aligned_bgr = v6.align_raw_to_master(raw_bgr, master_bgr)
        rgba = v6.extract_foreground_rgba(aligned_bgr, drop_small_islands=True)
        if stem == "pose_stretch_yawn":
            rgba = _punch_enclosed_white_bg_holes(rgba, aligned_bgr)
        rgba = _strip_side_floating_stars_from_seated(rgba)
        rgba = v6.apply_edge_color_bleed(rgba, radius=8, fringe_clean=True)
        out_path = out_dir / f"{stem}.webp"
        size_bytes = _save_rgba_webp(rgba, out_path, (frame_size, frame_size), quality=88)
        metrics = _measure_alpha_metrics(rgba)
        if stem == "pose_stretch_yawn" and outfit_id == "starry-dress":
            metrics["drawScale"] = 1.06
        exported[stem] = {
            "url": f"actions/{outfit_id}/{stem}.webp",
            "bytes": size_bytes,
            **metrics,
        }
        print(f"  [seated] {outfit_id}/{stem}.webp ({size_bytes} B, box={metrics['contentBox']})")
    if missing_seated:
        print(f"  [WARN] {outfit_id}: missing {len(missing_seated)} seated action source(s): {', '.join(missing_seated)}")
    return exported


def _build_roam_frames(
    outfit_id: str,
    form_dir: Path,
    media_dir: Path,
    portrait_out: Path,
    *,
    is_default: bool,
    frame_size: int = 512,
    legacy_root_roam: bool = True,
) -> Tuple[Dict[str, Any], Optional[str]]:
    _ = portrait_out
    roam_dir = form_dir / "roam"
    out_dir = media_dir / "actions" / outfit_id
    out_dir.mkdir(parents=True, exist_ok=True)
    exported: Dict[str, Any] = {}
    if not roam_dir.is_dir():
        print(f"  [WARN] {outfit_id}: missing roam frames directory {roam_dir}")
        return exported, None

    missing_roam: List[str] = []
    for stem in ROAM_FRAME_NAMES:
        src = _find_source_file(roam_dir, stem)
        if src is None:
            missing_roam.append(stem)
            continue
        raw_bgr = v6.load_1024_bgr(src)
        rgba = v6.extract_foreground_rgba(raw_bgr, drop_small_islands=True)
        rgba = v6.apply_edge_color_bleed(rgba, radius=8, fringe_clean=True)
        # Legacy mirror: media/roam-*.webp kept synced for default outfit until Wave 2.5 removes duplicates
        out_path = out_dir / f"{stem}.webp"
        size_bytes = _save_rgba_webp(rgba, out_path, (frame_size, frame_size), quality=88)
        if legacy_root_roam and is_default and stem in ("roam_walk-a", "roam_walk-b", "roam_pickup", "roam_inspect"):
            legacy_name = stem.replace("_", "-") + ".webp"
            _save_rgba_webp(rgba, media_dir / legacy_name, (frame_size, frame_size), quality=88)
        metrics = _measure_alpha_metrics(rgba)
        if outfit_id == "starry-dress" and stem == "roam_pickup":
            # Crouching frame fills a larger crop than walk-a; pin scale and real planted shoe line
            metrics["shoeY"] = 0.916
            metrics["drawScale"] = 0.74
        elif outfit_id == "starry-jk" and stem == "roam_pickup":
            # Measured via eye/ear-to-chin ruler vs starry-jk/roam_walk-a (~64/80 = 0.80 parity)
            metrics["drawScale"] = 0.80
        exported[stem] = {
            "url": f"actions/{outfit_id}/{stem}.webp",
            "bytes": size_bytes,
            **metrics,
        }
        print(f"  [roam]   {outfit_id}/{stem}.webp ({size_bytes} B, shoeY={metrics['shoeY']}, anchorX={metrics['anchorX']})")

    if missing_roam:
        print(f"  [WARN] {outfit_id}: missing {len(missing_roam)} roam frame source(s): {', '.join(missing_roam)}")
    # Always export consistent master_idle portrait cards so wardrobe thumbnails share uniform framing
    return exported, None


def _load_outfit_rig_overrides(form_dir: Path) -> Dict[str, Any]:
    cfg_path = form_dir / "outfit_rig.json"
    if not cfg_path.exists():
        return {}
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as exc:
        print(f"  [WARN] Failed to read {cfg_path}: {exc}")
        return {}


def _build_jk_atlas(form_dir: Path, media_dir: Path, spec: Dict[str, Any]) -> bool:
    master_path = _find_source_file(form_dir, "master_idle")
    if master_path is None:
        return False
    overrides = _load_outfit_rig_overrides(form_dir)
    master_bgr = v6.load_1024_bgr(master_path)
    fg_rgba = v6.extract_foreground_rgba(master_bgr, drop_small_islands=True)
    lm = v6.calibrate_landmarks(fg_rgba, form="adult")
    for cfg_key, lm_key in (("chinY", "chin_y"), ("neckY", "neck_y"), ("chestY", "chest_y"), ("hipY", "hip_y")):
        if isinstance(overrides.get(cfg_key), (int, float)):
            lm[lm_key] = int(round(overrides[cfg_key])) if lm_key == "chin_y" else float(overrides[cfg_key])
    v6._fill_kb_bbox_solid(fg_rgba, master_bgr, lm["kb_bbox"])
    clean_kb_bgr = None
    cute_raw = _find_source_file(form_dir / "raw", "pose_cute_fists")
    if cute_raw is not None:
        clean_kb_bgr = v6.align_raw_to_master(v6.load_1024_bgr(cute_raw), master_bgr)
    layers = v6.extract_v6_layers(fg_rgba, lm, form="adult", clean_kb_bgr=clean_kb_bgr, keep_hands=True)
    # JK-specific silhouette cleanup: slim sailor sleeves & tail root expose small chair-bolster chunks hidden by starry-dress
    yy_j, xx_j = np.mgrid[0:v6.H, 0:v6.W]
    if "chair_back" in layers:
        cb_arr = layers["chair_back"].copy()
        cb_arr[(yy_j < 645) & (xx_j > 730), 3] = 0
        layers["chair_back"] = cb_arr
    tail_root_jk: Optional[List[float]] = None
    if "tail" in layers:
        t_arr = layers["tail"].copy()
        n_tj, lbl_tj, st_tj, _ = cv2.connectedComponentsWithStats((t_arr[:, :, 3] > 20).astype(np.uint8), connectivity=8)
        if n_tj > 2:
            best_tj = 1 + int(np.argmax([st_tj[i, cv2.CC_STAT_AREA] for i in range(1, n_tj)]))
            t_arr[lbl_tj != best_tj, 3] = 0
            layers["tail"] = t_arr
        # Capture true tail fur bottom anchor; re-apply after extract_raw_overlays which mutates lm["tail_spine"][0]
        ys_tj, xs_tj = np.where(t_arr[:, :, 3] > 20)
        if len(ys_tj) > 20:
            y_bot_tj = max(int(ys_tj.min()), int(ys_tj.max()) - 10)
            sel_tj = ys_tj >= y_bot_tj
            tail_root_jk = [round(float(np.mean(xs_tj[sel_tj])), 1), round(float(np.mean(ys_tj[sel_tj])), 1)]
            lm["tail_spine"][0] = list(tail_root_jk)
    if "idle_hand_L" in layers:
        hl_arr = layers["idle_hand_L"].copy()
        hl_arr[(yy_j >= 590) & (yy_j <= 750) & (xx_j < 322), 3] = 0
        hl_arr[(yy_j >= 744) & (yy_j <= 764) & (xx_j < 324), 3] = 0
        layers["idle_hand_L"] = hl_arr
    if "idle_hand_R" in layers:
        hr_arr = layers["idle_hand_R"].copy()
        hr_arr[(yy_j >= 590) & (yy_j <= 750) & (xx_j > 668), 3] = 0
        hr_arr[(yy_j >= 744) & (yy_j <= 764) & (xx_j > 660), 3] = 0
        layers["idle_hand_R"] = hr_arr
    master_kb_mask = layers["keyboard_fg"][:, :, 3] > 20
    raw_dir = form_dir / "raw"
    if not raw_dir.is_dir():
        print(f"  [WARN] {spec['id']}: missing raw expressions/poses directory {raw_dir}")
    else:
        missing_raw = [
            stem for stem in (v6.RAW_EXPR_NAMES + v6.RAW_POSE_NAMES)
            if _find_source_file(raw_dir, stem) is None
        ]
        if missing_raw:
            print(f"  [WARN] {spec['id']}: missing {len(missing_raw)} raw frame(s): {', '.join(missing_raw)}")
    raw_overlays = v6.extract_raw_overlays(
        raw_dir,
        master_bgr,
        lm,
        strict=False,
        clean_kb_bgr=clean_kb_bgr,
        master_kb_mask=master_kb_mask,
    )
    layers.update(raw_overlays)
    # JK typing-pose cleanup: slim white sailor sleeves expose curved chair bolsters, gold arcs & bottom desk bars
    # trapped between purple hair and wrists (plus detached blue tail wedge on pose_knead_kb).
    for pk in ("pose_both_tap", "pose_left_tap", "pose_right_tap", "pose_knead_kb"):
        if pk not in layers:
            continue
        p_arr = layers[pk].copy()
        p_a = p_arr[:, :, 3] > 20
        p_rgb = p_arr[:, :, :3].astype(np.int16)
        p_hsv = cv2.cvtColor(p_arr[:, :, :3], cv2.COLOR_RGB2HSV)
        is_skin = (
            p_a
            & (p_rgb[:, :, 0] > 175)
            & (p_rgb[:, :, 1] > 125)
            & ((p_rgb[:, :, 0] - p_rgb[:, :, 2]) > 10)
            & (p_hsv[:, :, 1] < 135)
        )
        is_hair = (
            p_a
            & (p_hsv[:, :, 0] >= 108)
            & (p_hsv[:, :, 0] <= 179)
            & (p_hsv[:, :, 1] >= 58)
            & (p_hsv[:, :, 2] >= 115)
            & ~((p_hsv[:, :, 0] >= 95) & (p_hsv[:, :, 0] <= 126) & (p_hsv[:, :, 2] < 150))
            & ~is_skin
        )
        if pk == "pose_knead_kb":
            # Drop detached blue tail wedge on the far right (x>=685, y>=655)
            tail_wedge = p_a & (xx_j >= 685) & (yy_j >= 655) & (p_hsv[:, :, 0] >= 95) & (p_hsv[:, :, 0] <= 128) & ((p_rgb[:, :, 2] - p_rgb[:, :, 0]) >= 32)
            p_arr[tail_wedge, 3] = 0
            p_a = p_arr[:, :, 3] > 20
            is_hair &= ~tail_wedge
        # Outer flank chair bolsters, gold arcs & dark outlines outside slim sleeves (x<342 or x>654, y>=560)
        flank = p_a & (yy_j >= 560) & (yy_j <= 764) & ((xx_j < 342) | (xx_j > 654))
        drop_flank = flank & (~is_hair) & (~is_skin)
        p_arr[drop_flank, 3] = 0
        # Horizontal dark desk-top bar hugging the keyboard upper edge outside wrists (y=740..764)
        p_a2 = p_arr[:, :, 3] > 20
        desk_bar = (
            p_a2
            & (yy_j >= 740)
            & (yy_j <= 764)
            & (p_hsv[:, :, 2] < 145)
            & (p_hsv[:, :, 1] < 75)
            & (~is_skin)
            & ((xx_j < 348) | (xx_j > 642))
        )
        p_arr[desk_bar, 3] = 0
        # Keep main torso/hand components and prune tiny orphaned specks
        n_pk, lbl_pk, st_pk, _ = cv2.connectedComponentsWithStats((p_arr[:, :, 3] > 20).astype(np.uint8), connectivity=8)
        if n_pk > 2:
            best_pk = 1 + int(np.argmax([st_pk[i, cv2.CC_STAT_AREA] for i in range(1, n_pk)]))
            for ci in range(1, n_pk):
                if ci != best_pk and st_pk[ci, cv2.CC_STAT_AREA] < 1200:
                    p_arr[lbl_pk == ci, 3] = 0
        layers[pk] = p_arr
    if tail_root_jk is not None:
        lm["tail_spine"][0] = list(tail_root_jk)
    meta = v6.build_v6_manifest_meta(lm, form="adult")
    if tail_root_jk is not None:
        meta.setdefault("pivots", {})["tail"] = list(tail_root_jk)
        if isinstance(meta.get("tailSpine"), list) and meta["tailSpine"]:
            meta["tailSpine"][0] = list(tail_root_jk)
    meta["outfit"] = spec["id"]
    meta["rigRevision"] = "hybrid-master-v6-adult-jk"
    geom = meta.setdefault("geometry", {})
    # JK white sailor uniform uses dedicated cuff/sleeve colors and disables starry-dress bell bow
    geom["handStyle"] = {
        "skinStops": ["#fff5f2", "#fce7e0", "#f4d1c9"],
        "blushRgb": [244, 143, 177],
        "inkColor": "#5c3d5e",
        "cuffColor": "#f8fafc",
        "cuffInk": "#1e3a8a",
        "sleeveColor": "#f1f5f9",
        "fingerScale": 0.92,
        "wristOffset": 10.0,
    }
    if isinstance(overrides.get("geometry"), dict):
        geom.update(overrides["geometry"])
    if isinstance(overrides.get("armKinematics"), dict):
        meta["armKinematics"] = overrides["armKinematics"]
    if isinstance(overrides.get("neckAnchor"), list) and len(overrides["neckAnchor"]) == 2:
        meta.setdefault("pivots", {})["head_base"] = overrides["neckAnchor"]
        geom["neckAnchor"] = overrides["neckAnchor"]
    mat_profile = {"bellBowEnabled": False}
    if isinstance(overrides.get("materialProfile"), dict):
        mat_profile.update(overrides["materialProfile"])
    meta["materialProfile"] = mat_profile
    out_atlas = media_dir / spec["atlasFile"]
    out_manifest = media_dir / spec["manifestFile"]
    v6.pack_v6_atlas(
        layers=layers,
        out_atlas_webp=out_atlas,
        out_manifest_js=out_manifest,
        meta=meta,
        manifest_var=spec["manifestVar"],
    )
    return True


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Build action frames, roam frames, portraits & JK atlas")
    parser.add_argument("--sources", type=Path, default=DEFAULT_SOURCES_DIR)
    parser.add_argument("--media", type=Path, default=DEFAULT_MEDIA_DIR)
    parser.add_argument("--outfits", type=str, default="starry-dress,starry-jk")
    parser.add_argument("--skip-jk-atlas", action="store_true")
    parser.add_argument("--legacy-root-roam", action=argparse.BooleanOptionalAction, default=False, help="Mirror default roam frames to media/roam-*.webp for legacy callers")
    parser.add_argument("--frame-size", type=int, default=512)
    args = parser.parse_args(argv)

    want = {s.strip() for s in args.outfits.split(",") if s.strip()}
    manifest_outfits: List[Dict[str, Any]] = []

    for spec in OUTFIT_SPECS:
        oid = spec["id"]
        if oid not in want:
            continue
        form_dir = args.sources / spec["dirName"]
        master_path = _find_source_file(form_dir, "master_idle")
        if master_path is None:
            print(f"[skip] {oid}: missing {form_dir}/master_idle.*")
            continue
        print(f"=== Building outfit: {oid} ({form_dir}) ===")
        master_bgr = v6.load_1024_bgr(master_path)
        seated = _build_seated_actions(oid, form_dir, master_bgr, args.media, frame_size=args.frame_size)
        roam, portrait_rel = _build_roam_frames(
            oid,
            form_dir,
            args.media,
            args.media / spec["portraitFile"],
            is_default=bool(spec["isDefault"]),
            frame_size=args.frame_size,
            legacy_root_roam=bool(args.legacy_root_roam),
        )
        atlas_ready = bool(spec["isDefault"] and (args.media / spec["atlasFile"]).exists())
        if not spec["isDefault"] and not args.skip_jk_atlas:
            atlas_ready = _build_jk_atlas(form_dir, args.media, spec)
        elif not spec["isDefault"]:
            atlas_ready = (args.media / spec["atlasFile"]).exists()

        if portrait_rel is None:
            fg_rgba = v6.extract_foreground_rgba(master_bgr, drop_small_islands=True)
            fg_rgba = v6.apply_edge_color_bleed(fg_rgba, radius=8, fringe_clean=True)
            portrait_out = args.media / spec["portraitFile"]
            pb = _export_portrait_webp(fg_rgba, portrait_out)
            portrait_rel = portrait_out.name
            print(f"  [portr]  {portrait_rel} ({pb} B, master_idle fallback)")

        has_full_expr = bool(spec["isDefault"])
        if not spec["isDefault"] and atlas_ready:
            m_path = args.media / spec["manifestFile"]
            if m_path.exists():
                m_txt = m_path.read_text(encoding="utf-8")
                m_idx = m_txt.find("{", max(0, m_txt.find("=")))
                if m_idx >= 0:
                    try:
                        dec, _ = json.JSONDecoder().raw_decode(m_txt[m_idx:])
                        lkeys = (dec.get("layers") or {}).keys() if isinstance(dec, dict) else ()
                        has_full_expr = ("expr_blink" in lkeys and "pose_both_tap" in lkeys)
                    except Exception:
                        has_full_expr = False

        manifest_outfits.append({
            "id": oid,
            "labelZh": spec["labelZh"],
            "labelEn": spec["labelEn"],
            "descZh": spec["descZh"],
            "descEn": spec["descEn"],
            "isDefault": bool(spec["isDefault"]),
            "atlasBuilt": atlas_ready,
            "hasFullExpressions": has_full_expr,
            "atlasUrl": spec["atlasFile"] if atlas_ready else "",
            "manifestUrl": spec["manifestFile"] if atlas_ready else "",
            "manifestVar": spec["manifestVar"],
            "portraitUrl": portrait_rel or "",
            "seatedActions": seated,
            "roamFrames": roam,
        })

    out_manifest = args.media / "outfitManifest.json"
    if len(want) < len(OUTFIT_SPECS) and out_manifest.exists():
        try:
            existing = json.loads(out_manifest.read_text(encoding="utf-8"))
            by_id = {it["id"]: it for it in (existing.get("outfits") or []) if isinstance(it, dict) and it.get("id")}
            for item in manifest_outfits:
                by_id[item["id"]] = item
            manifest_outfits = [by_id[s["id"]] for s in OUTFIT_SPECS if s["id"] in by_id]
        except Exception:
            pass
    out_manifest.write_text(
        json.dumps({"version": 1, "defaultOutfit": "starry-dress", "outfits": manifest_outfits}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {out_manifest} ({len(manifest_outfits)} outfits)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
