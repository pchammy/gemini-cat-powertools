"""Build crisp 256x256 circular RGBA portrait avatar for Gemini Cat PowerTools."""

from __future__ import annotations

import argparse
from collections import deque
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MASTER_PATH = (
    REPO_ROOT / "assets" / "rig-sources" / "v6-adult" / "master_idle.png"
)
DEFAULT_ATLAS_PATH = REPO_ROOT / "media" / "gemini-cat-atlas.webp"
DEFAULT_MANIFEST_PATH = REPO_ROOT / "media" / "catRigManifest.js"
DEFAULT_OUT_PATH = REPO_ROOT / "media" / "gemini-cat-avatar.png"

V6_FALLBACK_LAYERS = (
    "torso_body",
    "ear_left",
    "ear_right",
    "head_base",
    "ahoge",
)

FALLBACK_LAYERS = (
    "ear_left",
    "ear_right",
    "head_base",
    "blush",
    "sclera_L",
    "sclera_R",
    "eye_iris_L",
    "eye_iris_R",
    "eye_highlight_L",
    "eye_highlight_R",
    "eyelid_upper_L",
    "eyelid_upper_R",
    "eyelid_lower_L",
    "eyelid_lower_R",
    "brow_L",
    "brow_R",
    "mouth_closed",
    "hair_bangs_front",
    "ahoge",
)


def parse_rig_manifest(manifest_path: Path) -> dict:
    raw = manifest_path.read_text(encoding="utf-8")
    idx = raw.find("GeminiCatRigManifest")
    start = raw.find("{", 0 if idx == -1 else idx)
    semi = raw.find("};", start)
    end = semi + 1 if semi != -1 else raw.rfind("}") + 1
    if start == -1 or end <= start:
        raise ValueError(f"Could not extract GeminiCatRigManifest JSON from {manifest_path}")
    return json.loads(raw[start:end])


def remove_outer_white_bg(rgba_img: Image.Image) -> Image.Image:
    """Flood-fill contiguous near-white exterior pixels from image edges to transparent."""
    arr = np.array(rgba_img.convert("RGBA"), dtype=np.uint8)
    h, w, _ = arr.shape
    rgb = arr[:, :, :3].astype(np.int16)
    c_min = rgb.min(axis=2)
    c_max = rgb.max(axis=2)
    near_white = (c_min >= 238) & ((c_max - c_min) <= 18)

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

    alpha = arr[:, :, 3].astype(np.float32)
    alpha[visited] = 0.0

    # Keep only main character connected component(s) if disconnected small background sparkles exist
    fg_bin = (alpha > 12.0).astype(np.uint8)
    n_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    if n_lbl > 2:
        areas = [int(stats[i, cv2.CC_STAT_AREA]) for i in range(1, n_lbl)]
        max_area = max(areas)
        if max_area >= 50000:
            for i in range(1, n_lbl):
                if stats[i, cv2.CC_STAT_AREA] < 5000:
                    alpha[lbl == i] = 0.0
                    visited[lbl == i] = True

    # Feather 1px fringe bordering the removed exterior and un-premultiply #FFFFFF halo.
    adj = np.zeros((h, w), dtype=bool)
    adj[1:, :] |= visited[:-1, :]
    adj[:-1, :] |= visited[1:, :]
    adj[:, 1:] |= visited[:, :-1]
    adj[:, :-1] |= visited[:, 1:]
    fringe = adj & (~visited) & (c_min >= 215) & ((c_max - c_min) <= 28)
    if np.any(fringe):
        luma = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]
        fade = np.clip((246.0 - luma[fringe]) / 31.0, 0.0, 1.0)
        alpha[fringe] = np.minimum(alpha[fringe], fade * 255.0)

    a_norm = alpha / 255.0
    semi = (a_norm > 0.01) & (a_norm < 0.96)
    if np.any(semi):
        rgb_f = arr[:, :, :3].astype(np.float32)
        a_safe = np.maximum(a_norm[:, :, None], 0.08)
        decontam = np.clip((rgb_f - (1.0 - a_norm[:, :, None]) * 255.0) / a_safe, 0.0, 255.0)
        rgb_f[semi] = decontam[semi]
        arr[:, :, :3] = np.round(rgb_f).astype(np.uint8)

    arr[:, :, 3] = np.clip(np.round(alpha), 0, 255).astype(np.uint8)
    return Image.fromarray(arr, mode="RGBA")


def compose_from_atlas(atlas_path: Path, manifest_path: Path) -> tuple[Image.Image, tuple[int, int, int] | None]:
    """Fallback portrait composition from rig atlas layers when master PNG is absent."""
    manifest = parse_rig_manifest(manifest_path)
    base_w, base_h = manifest.get("baseSize", [1024, 1024])
    canvas = Image.new("RGBA", (int(base_w), int(base_h)), (0, 0, 0, 0))
    atlas = Image.open(atlas_path).convert("RGBA")
    layers = manifest.get("layers", {})

    is_v6 = (
        manifest.get("rigModel") == "hybrid-master-v6"
        or str(manifest.get("rigRevision") or "").startswith("hybrid-master-v6")
        or ("sclera_L" not in layers)
    )
    if is_v6:
        for name in V6_FALLBACK_LAYERS:
            meta = layers.get(name)
            if not meta:
                continue
            ax, ay, aw, ah = [int(v) for v in meta["atlas"]]
            ox, oy, ow, oh = [int(v) for v in meta["orig"]]
            piece = atlas.crop((ax, ay, ax + aw, ay + ah))
            if piece.size != (ow, oh):
                piece = piece.resize((ow, oh), Image.Resampling.LANCZOS)
            canvas.alpha_composite(piece, (ox, oy))
        hb = manifest.get("headBounds")
        crop_box = None
        if isinstance(hb, (list, tuple)) and len(hb) == 4:
            hx0, hy0, hx1, hy1 = [float(v) for v in hb]
            cx = int(round((hx0 + hx1) * 0.5))
            cy = int(round(hy0 + (hy1 - hy0) * 0.53))
            half = max(210, min(320, int(round(max(hx1 - hx0, hy1 - hy0) * 0.72))))
            crop_box = (cx, cy, half)
        return canvas, crop_box

    sclera_masks: dict[str, Image.Image] = {}
    for side in ("L", "R"):
        s_meta = layers.get(f"sclera_{side}")
        if s_meta:
            sax, say, saw, sah = [int(v) for v in s_meta["atlas"]]
            sox, soy, sow, soh = [int(v) for v in s_meta["orig"]]
            s_piece = atlas.crop((sax, say, sax + saw, say + sah))
            if s_piece.size != (sow, soh):
                s_piece = s_piece.resize((sow, soh), Image.Resampling.LANCZOS)
            s_full = Image.new("L", (int(base_w), int(base_h)), 0)
            s_full.paste(s_piece.getchannel("A"), (sox, soy))
            sclera_masks[side] = s_full

    for name in FALLBACK_LAYERS:
        meta = layers.get(name)
        if not meta:
            continue
        ax, ay, aw, ah = [int(v) for v in meta["atlas"]]
        ox, oy, ow, oh = [int(v) for v in meta["orig"]]
        piece = atlas.crop((ax, ay, ax + aw, ay + ah))
        if piece.size != (ow, oh):
            piece = piece.resize((ow, oh), Image.Resampling.LANCZOS)
        if name in ("eye_iris_L", "eye_highlight_L") and "L" in sclera_masks:
            s_crop = sclera_masks["L"].crop((ox, oy, ox + ow, oy + oh))
            new_a = Image.fromarray(
                np.minimum(np.array(piece.getchannel("A")), np.array(s_crop)), mode="L"
            )
            piece.putalpha(new_a)
        elif name in ("eye_iris_R", "eye_highlight_R") and "R" in sclera_masks:
            s_crop = sclera_masks["R"].crop((ox, oy, ox + ow, oy + oh))
            new_a = Image.fromarray(
                np.minimum(np.array(piece.getchannel("A")), np.array(s_crop)), mode="L"
            )
            piece.putalpha(new_a)
        canvas.alpha_composite(piece, (ox, oy))
    return canvas, (512, 250, 264)


def crop_padded_square(img: Image.Image, cx: int, cy: int, half: int) -> Image.Image:
    size = half * 2
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    src_left = cx - half
    src_top = cy - half
    src_right = cx + half
    src_bottom = cy + half

    clip_l = max(0, src_left)
    clip_t = max(0, src_top)
    clip_r = min(img.width, src_right)
    clip_b = min(img.height, src_bottom)
    if clip_r > clip_l and clip_b > clip_t:
        patch = img.crop((clip_l, clip_t, clip_r, clip_b))
        out.paste(patch, (clip_l - src_left, clip_t - src_top))
    return out


def render_circular_avatar(
    source_1024: Image.Image,
    out_size: int = 256,
    crop_box: tuple[int, int, int] = (494, 272, 244),
) -> Image.Image:
    """Compose centered portrait onto a luminous pearl-lavender radial circle with clean AA alpha."""
    work_size = out_size * 4  # 1024x1024 supersampled composition
    cx, cy, half = crop_box
    cropped = crop_padded_square(source_1024, cx=cx, cy=cy, half=half).resize(
        (work_size, work_size), Image.Resampling.LANCZOS
    )

    yy, xx = np.mgrid[0:work_size, 0:work_size].astype(np.float32)
    center = (work_size - 1) * 0.5
    radius = work_size * 0.49  # ~501.8 in 1024 -> leaves ~2.5px transparent margin at 256
    dist = np.hypot(xx - center, yy - center)
    r_norm = np.clip(dist / radius, 0.0, 1.2)

    # Pearl-lavender radial gradient background
    # Stops: 0.0 -> (255,253,255), 0.52 -> (245,239,255), 0.85 -> (226,214,254), 1.0 -> (198,182,248)
    bg_rgb = np.zeros((work_size, work_size, 3), dtype=np.float32)
    stops = (
        (0.00, np.array([255.0, 253.0, 255.0])),
        (0.52, np.array([245.0, 239.0, 255.0])),
        (0.85, np.array([226.0, 214.0, 254.0])),
        (1.00, np.array([198.0, 182.0, 248.0])),
    )
    for idx in range(len(stops) - 1):
        s0, c0 = stops[idx]
        s1, c1 = stops[idx + 1]
        mask = (r_norm >= s0) & (r_norm <= s1 if idx == len(stops) - 2 else r_norm < s1)
        if np.any(mask):
            t = np.clip((r_norm[mask] - s0) / max(1e-5, s1 - s0), 0.0, 1.0)[:, None]
            bg_rgb[mask] = c0 * (1.0 - t) + c1 * t
    over = r_norm > 1.0
    if np.any(over):
        bg_rgb[over] = stops[-1][1]

    # Subtle top-left luminous pearl highlight
    hl_dist = np.hypot(xx - work_size * 0.34, yy - work_size * 0.28) / (work_size * 0.45)
    hl_boost = np.clip(1.0 - hl_dist, 0.0, 1.0) ** 2.0 * 14.0
    bg_rgb = np.clip(bg_rgb + hl_boost[:, :, None], 0.0, 255.0)

    circle_alpha = np.clip((radius - dist) / 3.0, 0.0, 1.0)

    bg_rgba = np.zeros((work_size, work_size, 4), dtype=np.uint8)
    bg_rgba[:, :, :3] = np.round(bg_rgb).astype(np.uint8)
    bg_rgba[:, :, 3] = np.round(circle_alpha * 255.0).astype(np.uint8)
    bg_img = Image.fromarray(bg_rgba, mode="RGBA")

    # Composite portrait inside circular clip
    fg_arr = np.array(cropped, dtype=np.float32)
    fg_arr[:, :, 3] *= circle_alpha
    fg_clipped = Image.fromarray(np.clip(np.round(fg_arr), 0, 255).astype(np.uint8), mode="RGBA")
    composed = Image.alpha_composite(bg_img, fg_clipped)

    # Subtle luminous inner ring border (pearl-lavender with warm top-right highlight)
    comp_arr = np.array(composed, dtype=np.float32)
    ring_r = radius - 4.0
    ring_w = 5.0
    ring_band = np.clip(1.0 - np.abs(dist - ring_r) / (ring_w * 0.5), 0.0, 1.0) * circle_alpha
    angle = np.arctan2(yy - center, xx - center)
    warm_mix = 0.5 + 0.5 * np.cos(angle + np.pi * 0.25)
    ring_col = (
        warm_mix[:, :, None] * np.array([253.0, 230.0, 138.0])  # soft gold #fde68a
        + (1.0 - warm_mix[:, :, None]) * np.array([196.0, 181.0, 253.0])  # lavender #c4b5fd
    )
    mix_a = (ring_band * 0.72)[:, :, None]
    comp_arr[:, :, :3] = comp_arr[:, :, :3] * (1.0 - mix_a) + ring_col * mix_a

    # Enforce crisp clean circular alpha edge
    comp_arr[:, :, 3] = np.round(circle_alpha * 255.0)
    final_hi = Image.fromarray(np.clip(np.round(comp_arr), 0, 255).astype(np.uint8), mode="RGBA")
    return final_hi.resize((out_size, out_size), Image.Resampling.LANCZOS)


def _crop_box_from_manifest(manifest_path: Path) -> tuple[int, int, int] | None:
    if not manifest_path.exists():
        return None
    try:
        manifest = parse_rig_manifest(manifest_path)
    except Exception:
        return None
    hb = manifest.get("headBounds")
    if isinstance(hb, (list, tuple)) and len(hb) == 4:
        hx0, hy0, hx1, hy1 = [float(v) for v in hb]
        cx = int(round((hx0 + hx1) * 0.5))
        cy = int(round(hy0 + (hy1 - hy0) * 0.53))
        half = max(210, min(320, int(round(max(hx1 - hx0, hy1 - hy0) * 0.72))))
        return (cx, cy, half)
    return None


def build_avatar(
    *,
    master_path: Path = DEFAULT_MASTER_PATH,
    atlas_path: Path = DEFAULT_ATLAS_PATH,
    manifest_path: Path = DEFAULT_MANIFEST_PATH,
    out_path: Path = DEFAULT_OUT_PATH,
    size: int = 256,
) -> tuple[Path, str]:
    if master_path.exists():
        master = Image.open(master_path)
        if master.size != (1024, 1024):
            master = master.resize((1024, 1024), Image.Resampling.LANCZOS)
        source_rgba = remove_outer_white_bg(master)
        crop_box = _crop_box_from_manifest(manifest_path) or (494, 272, 244)
        mode = "master-png"
    else:
        source_rgba, detected_box = compose_from_atlas(atlas_path, manifest_path)
        crop_box = detected_box or (494, 272, 244)
        mode = "atlas-fallback"

    avatar = render_circular_avatar(source_rgba, out_size=size, crop_box=crop_box)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    avatar.save(out_path, "PNG", optimize=True)
    return out_path, mode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build 256x256 circular RGBA Gemini Cat avatar PNG")
    parser.add_argument("--master", type=Path, default=DEFAULT_MASTER_PATH)
    parser.add_argument("--atlas", type=Path, default=DEFAULT_ATLAS_PATH)
    parser.add_argument("--manifest", type=Path, default=DEFAULT_MANIFEST_PATH)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH)
    parser.add_argument("--size", type=int, default=256)
    args = parser.parse_args(argv)

    out_path, mode = build_avatar(
        master_path=args.master,
        atlas_path=args.atlas,
        manifest_path=args.manifest,
        out_path=args.out,
        size=args.size,
    )
    print(f"Built {args.size}x{args.size} avatar ({mode}): {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
